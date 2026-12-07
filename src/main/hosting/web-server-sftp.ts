/**
 * The SFTP connection of a web server upload (#2658), through ssh2. The server's host key is checked before the
 * password or key is sent: on first use its fingerprint goes back to the author to accept, and once accepted any other
 * key is refused. A file is put in place with OpenSSH's posix-rename where the server has it (an atomic replace), and
 * otherwise with a plain rename, after deleting the file it replaces when the server won't rename over one.
 */
import { createHash } from 'node:crypto';
import type { Client, ClientChannel, SFTPWrapper } from 'ssh2';
import { ssh2 } from '../lazy-packages';
import {
  CommandRefused,
  CommandTimedOut,
  ConnectionLost,
  credentialSecrets,
  FolderRefused,
  inParallel,
  reasonOf,
  WebServerError,
  type RemoteEntry,
  type RemoteFolder,
  type RemoteRun,
  type WebServerConnector,
  type WebServerIdentity
} from './web-server';

/** SFTP's status for a path that isn't there. */
const NO_SUCH_FILE = 2;
/** SFTP's status for a request the server refused this account (SSH_FX_PERMISSION_DENIED). */
const PERMISSION_DENIED = 3;
/** SFTP's status for a request the server doesn't take. */
const OP_UNSUPPORTED = 8;
const CONNECT_TIMEOUT_MS = 20_000;
/**
 * A piece of a file sent as one write: within the largest write ssh2 sends whole to any server (34000 bytes less its
 * 2 KiB allowance, when the server is not OpenSSH and doesn't say), since it splits a bigger one and sends the rest only
 * once the first part is answered.
 */
const WRITE_CHUNK = 31 * 1024;
/**
 * Writes of one file under way at once (#3290), so a far server's round trip is paid once for a few pieces rather than
 * for each: with every file's under way, the channel holds at most 128 writes, about 4 MiB.
 */
const WRITES_PER_FILE = 8;
/** Requests under way at once over the channel (#3290): files sent, renamed or read together, each holding at most one handle. */
const SFTP_PARALLEL = 16;

/** How many requests to keep under way, below the open handles the server takes (`limits@openssh.com`; unknown or unlimited: undefined or Infinity). */
export const sftpParallel = (maxOpenHandles: number | undefined): number =>
  maxOpenHandles === undefined || !Number.isFinite(maxOpenHandles)
    ? SFTP_PARALLEL
    : Math.max(1, Math.min(SFTP_PARALLEL, Math.floor(maxOpenHandles / 2)));

/** A key's fingerprint as OpenSSH prints it: `SHA256:` and the unpadded base64 digest of its wire form. */
export const sshFingerprint = (key: Buffer): string => `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;

export const connectSftp: WebServerConnector = (target, signal, log) =>
  new Promise<RemoteFolder>((resolve, reject) => {
    const conn = new (ssh2().Client)();
    const port = target.port ?? 22;
    let identity: WebServerIdentity | null = null;
    let verified = false;
    let settled = false;
    let opening: ReturnType<typeof setTimeout> | undefined;
    let gone = false;
    const secrets = credentialSecrets(target);
    /** The stage under way, in the log. */
    let staged = log?.stage('connect');
    const next = (stage: string, outcome?: string) => {
      staged?.(outcome);
      staged = log?.stage(stage);
    };
    const settle = (e: WebServerError | null, folder?: RemoteFolder) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      clearTimeout(opening);
      if (e) {
        // destroy, not end: ssh2 skips destroying a socket end() has already made unwritable.
        conn.destroy();
        reject(e);
      } else resolve(folder!);
    };
    const onAbort = () => settle(new WebServerError('cancelled', 'Connecting to the server was canceled.', 'connect'));
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });

    conn.on('close', () => {
      gone = true;
      if (!settled) log?.note('connection failed: the server closed it before signing in');
      settle(
        new WebServerError(
          'failed',
          `The server at ${target.host}:${port} closed the connection before signing in.`,
          verified ? 'authenticate' : 'connect'
        )
      );
    });
    conn.on('error', (e: Error & { level?: string }) => {
      // Also one after signing in (no answer to a keepalive, say), which is all that tells why the connection went.
      if (!identity) log?.reply('connection', 'connection', e);
      if (identity) {
        const { fingerprint, changed } = identity;
        return settle(
          new WebServerError(
            'untrusted-server',
            changed
              ? `The server at ${target.host}:${port} shows a different host key from the one accepted for it. It may have been reinstalled, or someone may be standing in between, so nothing was sent to it.`
              : `The server at ${target.host}:${port} is new to Builder.`,
            'connect',
            identity
          )
        );
      }
      if (e.level === 'client-authentication')
        return settle(
          new WebServerError('auth-rejected', `The server at ${target.host}:${port} refused the username, password or key.`, 'authenticate')
        );
      settle(
        new WebServerError(
          'failed',
          `Builder could not connect to ${target.host}:${port}: ${reasonOf(e, secrets)}.`,
          verified ? 'authenticate' : 'connect'
        )
      );
    });
    conn.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
      log?.note(`the server asks for ${prompts.length} answers (keyboard-interactive)`);
      // A password asked for as a single hidden prompt (as many servers ask it) gets the password; anything else, nothing.
      finish(prompts.length === 1 && !prompts[0].echo && target.password ? [target.password] : []);
    });
    conn.on('ready', () => {
      next('open SFTP', 'signed in');
      // A server that signs in but never opens SFTP would otherwise be waited on for ever.
      opening = setTimeout(() => {
        log?.note(`timeout: SFTP not opened within ${CONNECT_TIMEOUT_MS}ms`);
        settle(new WebServerError('failed', `The server at ${target.host}:${port} did not open SFTP.`, 'connect'));
      }, CONNECT_TIMEOUT_MS);
      conn.sftp((e, sftp) => {
        if (e) log?.reply('connection', 'open SFTP', e);
        if (e)
          return settle(
            new WebServerError('failed', `The server at ${target.host}:${port} has no SFTP: ${reasonOf(e, secrets)}.`, 'connect')
          );
        if (settled) return void conn.end();
        staged?.();
        settle(
          null,
          sftpFolder(conn, sftp, () => gone, secrets)
        );
      });
    });

    try {
      conn.connect({
        host: target.host,
        port,
        username: target.username,
        ...(target.password ? { password: target.password } : {}),
        ...(target.privateKey ? { privateKey: target.privateKey, ...(target.passphrase ? { passphrase: target.passphrase } : {}) } : {}),
        tryKeyboard: !!target.password,
        readyTimeout: CONNECT_TIMEOUT_MS,
        keepaliveInterval: 15_000,
        hostVerifier: (key: Buffer) => {
          const fingerprint = sshFingerprint(key);
          if (target.trustedFingerprint === fingerprint) {
            // Asked again whenever the connection changes its keys, long after signing in.
            if (!verified) next('sign in', `host key ${fingerprint} is the one accepted`);
            verified = true;
            return true;
          }
          identity = { kind: 'host-key', fingerprint, changed: !!target.trustedFingerprint };
          log?.note(`host key ${fingerprint} is ${identity.changed ? 'not the one accepted' : 'new, and not accepted yet'}: nothing sent`);
          return false;
        }
      });
    } catch (e) {
      // Settings ssh2 refuses outright, a private key it can't read (or a wrong passphrase) among them.
      const key = !!target.privateKey && /key|passphrase/i.test((e as Error).message ?? '');
      settle(
        new WebServerError(
          'invalid',
          key
            ? `The private key could not be used: ${reasonOf(e, secrets)}.`
            : `Builder could not connect to ${target.host}:${port}: ${reasonOf(e, secrets)}.`,
          key ? 'authenticate' : 'connect'
        )
      );
    }
  });

/** Close a command's channel, which may already be gone with its connection. */
function closeQuietly(channel: ClientChannel): void {
  try {
    channel.close();
  } catch {
    // Gone already.
  }
}

/** The SSH server's software as it named itself (`OpenSSH_8.0`): what ssh2 keeps of its version line, when it kept it. */
function remoteSoftware(conn: Client): string | undefined {
  const said = (conn as unknown as { _remoteVer?: unknown })._remoteVer;
  return typeof said === 'string' && said ? said : undefined;
}

function sftpFolder(conn: Client, sftp: SFTPWrapper, gone: () => boolean, secrets: readonly (string | undefined)[]): RemoteFolder {
  let closed = false;
  // ssh2 leaves some requests (a file being written) unanswered when the connection goes: every one still waiting
  // fails then, so nothing waits on a connection that is gone.
  const waiting = new Set<(e: Error) => void>();
  const lost = () => {
    closed = true;
    for (const fail of waiting) fail(new ConnectionLost('the connection was closed'));
    waiting.clear();
  };
  conn.on('close', lost);
  sftp.on('close', lost);
  // The server ended the channel: nothing more sent on it is answered.
  sftp.on('end', lost);
  /** Run one SFTP request: a connection that is gone becomes ConnectionLost, and so does any request once it is. */
  const call = <T>(run: (cb: (e: (Error & { code?: number }) | null | undefined, v?: T) => void) => void) =>
    new Promise<T>((resolve, reject) => {
      if (closed || gone()) return reject(new ConnectionLost('the connection was closed'));
      const settle = (e: unknown, v?: T) => {
        if (!waiting.delete(fail)) return;
        // ssh2 answers requests still waiting when only the SFTP channel closes with this, before its close event.
        if (e)
          reject(
            closed || gone() || /no response from server/i.test((e as Error).message ?? '') ? new ConnectionLost(reasonOf(e, secrets)) : e
          );
        else resolve(v as T);
      };
      const fail = (e: Error) => settle(e);
      waiting.add(fail);
      try {
        run((e, v) => settle(e, v));
      } catch (e) {
        settle(e);
      }
    });
  const missing = (e: unknown) => (e as { code?: unknown })?.code === NO_SUCH_FILE;
  /**
   * Write `bytes` into the file at `path` from `offset`, through a handle of its own opened with `flags`: its pieces all
   * under way together, then the handle closed, also after a failure (once every write has settled). After a failure
   * the file is cut back to where the first piece that failed began, so it holds only what was written whole, as
   * writing the pieces in turn would leave it: never its full size with a gap in it. A connection lost meanwhile is
   * what is thrown, so the upload reconnects.
   */
  const writeThrough = async (path: string, flags: 'w' | 'r+', bytes: Buffer, offset: number) => {
    // Opened as writeFile opens one (mode 0666, less the server's umask); a file that is there keeps its own.
    const handle = await call<Buffer>((cb) =>
      flags === 'w' ? sftp.open(path, flags, 0o666, cb as never) : sftp.open(path, flags, cb as never)
    );
    // Smaller still on a server that said its largest write is smaller (`limits@openssh.com`), down to 1 KiB: ssh2 splits
    // a piece over a smaller limit itself, and the list of pieces stays short.
    const said = (sftp as unknown as { _maxWriteLen?: unknown })._maxWriteLen;
    const piece = Number.isSafeInteger(said) && (said as number) > 0 ? Math.max(1024, Math.min(WRITE_CHUNK, said as number)) : WRITE_CHUNK;
    const pieces: number[] = [];
    for (let at = 0; at < bytes.length; at += piece) pieces.push(at);
    // Where the first piece that failed begins: every piece before it was written whole.
    let cut = Infinity;
    try {
      await inParallel(pieces, WRITES_PER_FILE, async (at) => {
        try {
          await call<void>((cb) => sftp.write(handle, bytes, at, Math.min(piece, bytes.length - at), offset + at, cb as never));
        } catch (e) {
          cut = Math.min(cut, at);
          throw e;
        }
      });
    } catch (e) {
      let lost: unknown = e instanceof ConnectionLost ? e : null;
      const tidy = (run: Promise<void>) =>
        run.catch((x: unknown) => {
          if (x instanceof ConnectionLost) lost ??= x;
        });
      if (Number.isFinite(cut)) await tidy(call<void>((cb) => sftp.fsetstat(handle, { size: offset + cut }, cb as never)));
      await tidy(call<void>((cb) => sftp.close(handle, cb as never)));
      throw lost ?? e;
    }
    // A server may report a write it couldn't finish only when the file is closed.
    await call<void>((cb) => sftp.close(handle, cb as never));
  };

  const folder: RemoteFolder = {
    parallel: sftpParallel((sftp as unknown as { maxOpenHandles?: number }).maxOpenHandles),
    async list(dir) {
      try {
        const entries = await call<{ filename: string; attrs: { isDirectory(): boolean; isFile(): boolean; size: number } }[]>((cb) =>
          sftp.readdir(dir, cb as never)
        );
        const out = new Map<string, RemoteEntry>();
        for (const e of entries) {
          if (e.filename === '.' || e.filename === '..') continue;
          out.set(e.filename, { type: e.attrs.isDirectory() ? 'dir' : e.attrs.isFile() ? 'file' : 'other', size: e.attrs.size });
        }
        return out;
      } catch (e) {
        if (missing(e)) return null;
        // Refused: told apart, for a Node.js app's folder the connection can't open (#3339). Its reply is said as before.
        if ((e as { code?: unknown })?.code === PERMISSION_DENIED)
          throw Object.assign(new FolderRefused((e as Error).message), { code: PERMISSION_DENIED });
        throw e;
      }
    },
    async read(path) {
      try {
        return await call<Buffer>((cb) => sftp.readFile(path, cb as never));
      } catch (e) {
        if (missing(e)) return null;
        throw e;
      }
    },
    async write(path, bytes) {
      await writeThrough(path, 'w', bytes, 0);
    },
    async mkdir(path) {
      await call<void>((cb) => sftp.mkdir(path, cb as never));
    },
    async rename(from, to) {
      // OpenSSH's posix-rename replaces a file in one step; plain SFTP renames refuse to, which the caller handles.
      try {
        await call<void>((cb) => sftp.ext_openssh_rename(from, to, cb as never));
        return;
      } catch (e) {
        if (
          e instanceof ConnectionLost ||
          !((e as { code?: unknown }).code === OP_UNSUPPORTED || /does not support|unsupported/i.test((e as Error).message))
        )
          throw e;
      }
      await call<void>((cb) => sftp.rename(from, to, cb as never));
    },
    async append(path, bytes, offset) {
      // Written at the offset through a handle of its own: a write stream would also reset the file's mode.
      await writeThrough(path, 'r+', bytes, offset);
    },
    async remove(path) {
      await call<void>((cb) => sftp.unlink(path, cb as never));
    },
    run: (command, { timeoutMs, maxBytes }) =>
      new Promise<RemoteRun>((resolve, reject) => {
        if (closed || gone()) return reject(new ConnectionLost('the connection was closed'));
        let channel: ClientChannel | null = null;
        let done = false;
        /** What it printed, stdout then stderr, up to `maxBytes` of both together. */
        const out: [Buffer[], Buffer[]] = [[], []];
        let kept = 0;
        let truncated = false;
        const finish = (e: Error | null, code?: unknown) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          waiting.delete(fail);
          if (channel) {
            channel.removeAllListeners('data');
            channel.stderr.removeAllListeners('data');
            // A command stopped or cut short: its channel is closed, so nothing more of it is waited on.
            if (e || truncated) closeQuietly(channel);
          }
          if (e) reject(e);
          else
            resolve({
              code: typeof code === 'number' ? code : null,
              stdout: Buffer.concat(out[0]).toString('utf8'),
              stderr: Buffer.concat(out[1]).toString('utf8'),
              truncated
            });
        };
        const fail = (e: Error) => finish(e);
        waiting.add(fail);
        // Started before the request, so a server that never answers it is given up on too.
        const timer = setTimeout(() => finish(new CommandTimedOut(`no answer within ${timeoutMs}ms`)), timeoutMs);
        const keep = (into: Buffer[]) => (chunk: Buffer) => {
          if (done) return;
          const room = maxBytes - kept;
          into.push(chunk.subarray(0, Math.max(room, 0)));
          kept += Math.min(chunk.length, Math.max(room, 0));
          if (chunk.length > room) {
            truncated = true;
            finish(null, null);
          }
        };
        try {
          conn.exec(command, (e, stream) => {
            // An answer after the command was given up on: its channel goes at once.
            if (done) return void (stream && closeQuietly(stream));
            if (e) {
              if (closed || gone()) return finish(new ConnectionLost(reasonOf(e, secrets)));
              // The server refused to run it, which an account with no shell does; a session it couldn't open (too many at
              // once, say) is no answer either way.
              return finish(
                'reason' in e || !/unable to exec/i.test(e.message)
                  ? new Error(reasonOf(e, secrets))
                  : new CommandRefused(reasonOf(e, secrets))
              );
            }
            channel = stream;
            stream.on('data', keep(out[0]));
            stream.stderr.on('data', keep(out[1]));
            // Its exit status comes with the channel's close, once everything it printed has been read.
            stream.on('close', (code: unknown) => finish(null, code));
            stream.on('error', (x: Error) => finish(closed || gone() ? new ConnectionLost(reasonOf(x, secrets)) : x));
            // Its error output is a stream of its own, which a server sending more after the end of it can fail: never unheard.
            stream.stderr.on('error', (x: Error) => finish(closed || gone() ? new ConnectionLost(reasonOf(x, secrets)) : x));
            // Nothing is sent: a shell, or an SFTP server forced in its place, sees the end of its input at once.
            stream.end();
          });
        } catch (e) {
          // Not connected any more.
          finish(new ConnectionLost(reasonOf(e, secrets)));
        }
      }),
    realpath: (path) => call<string>((cb) => sftp.realpath(path, cb as never)),
    software: remoteSoftware(conn),
    close() {
      lost();
      conn.destroy();
    }
  };
  return folder;
}
