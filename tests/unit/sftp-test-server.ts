/**
 * A disposable SFTP server for the web server upload tests (#2658): ssh2's own server, with a host key made for the
 * run, serving one folder on disk as `/`. It takes one username and password, records the requests it was sent, and
 * can be told to drop the connection once a number of files have been renamed into place (a connection lost
 * mid-upload), to refuse a rename over an existing file (as plain SFTP version 3 servers do), or to change its host key.
 * Like OpenSSH's sftp-server, it answers each connection's requests one at a time, in the order they came, however
 * many the client sends without waiting (#3290): `waiting` records the most that were waiting at once. Commands run
 * over SSH (#3336) are refused unless `exec` says how to answer them, as a server whose accounts have no shell does.
 */
import { createHash } from 'node:crypto';
import { promises as fs, mkdtempSync, rmSync, type Stats } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import type { AddressInfo } from 'node:net';
import ssh2, { type Connection } from 'ssh2';

const { Server, utils } = ssh2;
const { STATUS_CODE } = utils.sftp;

/**
 * How the server answers a command run over SSH: what it prints and its exit status (none with `code: null`); taking it
 * and never answering (`hang`); never saying whether it takes it (`withhold`); or dropping the connection.
 */
export type ExecAnswer = { stdout?: string; stderr?: string; code?: number | null } | 'hang' | 'withhold' | 'drop';

export interface SftpHost {
  port: number;
  /** The folder on disk the server serves as `/`. */
  root: string;
  username: string;
  password: string;
  /** Its host key's fingerprint, as OpenSSH prints it (`SHA256:...`). */
  fingerprint: string;
  /** Each request after signing in, as `OP path` (`RENAME from -> to`). */
  requests: string[];
  /** Each way a client tried to sign in that carried a secret (`password`, `publickey`, `keyboard-interactive`). */
  signIns: string[];
  /** Drop the connection as soon as this many more files have been renamed into place, answering nothing more. */
  dropAfterRenames: number | null;
  /** Drop the connection once this many more bytes of uploaded (`.so-part`) files have been written, keeping them. */
  dropAfterBytes: number | null;
  /**
   * End the SFTP channel (an EOF, without closing it) once this many more bytes of uploaded files have been written:
   * nothing more is answered on it, and the connection itself stays up.
   */
  endChannelAfterBytes: number | null;
  /** Bytes written to each file, by its path. */
  written: Map<string, number>;
  /** The most requests of each kind (`OPEN`, `WRITE`, `RENAME`, ...) waiting for their answer at once, and of all kinds (`all`). */
  waiting: Map<string, number>;
  /** The most files open at once. */
  peakHandles: number;
  /** Refuse the write at this offset into the temporary file of the file named `name` (its last path part), once. */
  failWriteAt: { name: string; offset: number } | null;
  /** Refuse closing the temporary file of the file named this (its last path part), once. */
  failCloseOf: string | null;
  /** Drop the connection when a file is next cut to a size (FSETSTAT), answering nothing more. */
  dropOnTruncate: boolean;
  /** Whether a rename replaces an existing file (as OpenSSH's does) or is refused (plain SFTP version 3). */
  renameOverwrites: boolean;
  /** Refuse the next rename to this path (`/folder/file`), once. */
  failRenameTo: string | null;
  /** How each command run over SSH is answered, by the command: null (or an answer of null) refuses it. */
  exec: ((command: string) => ExecAnswer | null) | null;
  /** Each command a client asked to run, refused or not. */
  commands: string[];
  /** The folder relative paths are taken from, as a server starts a session in the account's home folder: `/` unless set. */
  home: string;
  /** Folders REALPATH names by another path, as a link makes them (`/home/books` → `/home2/books`), and what is below them. */
  links: Record<string, string>;
  /** How many clients are connected now. */
  connections(): number;
  /** Serve a new host key from the next connection on, at the same port; resolves to its fingerprint. */
  changeHostKey(): Promise<string>;
  close(): Promise<void>;
}

const fingerprintOf = (privateKey: string): string => {
  const parsed = utils.parseKey(privateKey);
  if (parsed instanceof Error) throw parsed;
  const key = Array.isArray(parsed) ? parsed[0] : parsed;
  return `SHA256:${createHash('sha256').update(key.getPublicSSH()).digest('base64').replace(/=+$/, '')}`;
};

const newHostKey = () => utils.generateKeyPairSync('ecdsa', { bits: 256 }).private;

type Handle = { kind: 'file'; fd: fs.FileHandle; path: string } | { kind: 'dir'; path: string; sent: boolean };

export async function startSftpHost(opts: { username?: string; password?: string; ident?: string } = {}): Promise<SftpHost> {
  const dir = mkdtempSync(join(tmpdir(), 'so-sftp-host-'));
  const root = join(dir, 'root');
  await fs.mkdir(root);
  let hostKey = newHostKey();
  const clients = new Set<Connection>();

  /** The file on disk a path the client names leads to, kept inside the served folder. */
  /** A path as the server takes it: a relative one is below the account's home folder (`home`, `/` unless a test sets it). */
  const virtual = (path: string) => posix.normalize(posix.join('/', path.startsWith('/') ? '' : host.home, path));
  const onDisk = (path: string) => join(root, ...virtual(path).split('/').filter(Boolean));
  const attrsOf = (st: Stats) => ({
    mode: st.mode,
    uid: 0,
    gid: 0,
    size: st.size,
    atime: Math.floor(st.atimeMs / 1000),
    mtime: Math.floor(st.mtimeMs / 1000)
  });
  /** Cut a client off at once, as a dropped connection does. */
  const drop = (client: Connection) => (client as unknown as { _sock?: { end(): void } })._sock?.end();

  const serve = () => {
    const server = new Server({ hostKeys: [hostKey], ...(opts.ident ? { ident: opts.ident } : {}) }, (client) => {
      clients.add(client);
      client.on('close', () => clients.delete(client));
      client.on('error', () => {});
      client.on('authentication', (ctx) => {
        if (ctx.method !== 'none') host.signIns.push(ctx.method);
        if (ctx.method === 'password' && ctx.username === host.username && ctx.password === host.password) ctx.accept();
        else ctx.reject(['password']);
      });
      client.on('ready', () => {
        client.on('session', (accept) => {
          const session = accept();
          session.on('exec', (acceptExec, rejectExec, info) => {
            host.commands.push(info.command);
            const answer = host.exec?.(info.command) ?? null;
            if (!answer) return rejectExec?.();
            if (answer === 'drop') return drop(client);
            if (answer === 'withhold') return;
            const stream = acceptExec();
            if (answer === 'hang') return;
            if (answer.stdout) stream.write(answer.stdout);
            if (answer.stderr) stream.stderr.write(answer.stderr);
            if (answer.code !== null) stream.exit(answer.code ?? 0);
            stream.end();
          });
          session.on('sftp', (acceptSftp) => {
            const sftp = acceptSftp();
            const handles = new Map<string, Handle>();
            let next = 0;
            let dropped = false;
            // Requests are answered one at a time, in the order they came.
            let queue = Promise.resolve();
            const unanswered = new Map<string, number>();
            // A dropped connection never closes its files: they are closed here, once the request under way is done.
            client.once('close', () => {
              void queue.then(() => {
                for (const h of handles.values()) if (h.kind === 'file') void h.fd.close().catch(() => {});
                handles.clear();
              });
            });
            const newHandle = (h: Handle) => {
              const id = Buffer.alloc(4);
              id.writeUInt32BE(next++);
              handles.set(id.toString('hex'), h);
              host.peakHandles = Math.max(host.peakHandles, [...handles.values()].filter((x) => x.kind === 'file').length);
              return id;
            };
            /** Whether `path` is a temporary file of the file named `name`. */
            const tempOf = (path: string, name: string) => path.includes(`/.${name}.`) && path.endsWith('.so-part');
            const fail = (reqid: number, e: unknown) => {
              const code = (e as NodeJS.ErrnoException)?.code;
              sftp.status(
                reqid,
                code === 'ENOENT'
                  ? STATUS_CODE.NO_SUCH_FILE
                  : code === 'EACCES' || code === 'EPERM'
                    ? STATUS_CODE.PERMISSION_DENIED
                    : STATUS_CODE.FAILURE
              );
            };
            /** Answer one request once those before it are answered; once the connection is dropped, nothing more is done or answered. */
            const run = (reqid: number, work: () => Promise<void>, kind = 'other') => {
              if (dropped) return;
              for (const k of [kind, 'all']) {
                unanswered.set(k, (unanswered.get(k) ?? 0) + 1);
                host.waiting.set(k, Math.max(host.waiting.get(k) ?? 0, unanswered.get(k)!));
              }
              queue = queue.then(async () => {
                try {
                  if (!dropped) await work();
                } catch (e) {
                  if (!dropped) fail(reqid, e);
                } finally {
                  for (const k of [kind, 'all']) unanswered.set(k, unanswered.get(k)! - 1);
                }
              });
            };
            const fileOf = (handle: Buffer) => {
              const h = handles.get(handle.toString('hex'));
              if (h?.kind !== 'file') throw new Error('bad handle');
              return h;
            };

            /** A path as REALPATH names it: through the first of `links` it is in. */
            const real = (path: string) => {
              const at = virtual(path);
              for (const [from, to] of Object.entries(host.links))
                if (at === from || at.startsWith(`${from}/`)) return `${to}${at.slice(from.length)}`;
              return at;
            };
            sftp.on('REALPATH', (reqid, path) =>
              run(reqid, async () => void sftp.name(reqid, [{ filename: real(path), longname: real(path), attrs: {} as never }]))
            );
            sftp.on('STAT', (reqid, path) =>
              run(reqid, async () => {
                host.requests.push(`STAT ${virtual(path)}`);
                sftp.attrs(reqid, attrsOf(await fs.stat(onDisk(path))));
              })
            );
            sftp.on('LSTAT', (reqid, path) =>
              run(reqid, async () => {
                host.requests.push(`LSTAT ${virtual(path)}`);
                sftp.attrs(reqid, attrsOf(await fs.lstat(onDisk(path))));
              })
            );
            sftp.on('MKDIR', (reqid, path) =>
              run(
                reqid,
                async () => {
                  host.requests.push(`MKDIR ${virtual(path)}`);
                  await fs.mkdir(onDisk(path));
                  sftp.status(reqid, STATUS_CODE.OK);
                },
                'MKDIR'
              )
            );
            sftp.on('REMOVE', (reqid, path) =>
              run(
                reqid,
                async () => {
                  host.requests.push(`REMOVE ${virtual(path)}`);
                  const st = await fs.lstat(onDisk(path));
                  if (st.isDirectory()) throw Object.assign(new Error('is a folder'), { code: 'EPERM' });
                  await fs.unlink(onDisk(path));
                  sftp.status(reqid, STATUS_CODE.OK);
                },
                'REMOVE'
              )
            );
            sftp.on('RENAME', (reqid, from, to) =>
              run(
                reqid,
                async () => {
                  host.requests.push(`RENAME ${virtual(from)} -> ${virtual(to)}`);
                  if (
                    !host.renameOverwrites &&
                    (await fs.lstat(onDisk(to)).then(
                      () => true,
                      () => false
                    ))
                  )
                    throw new Error('exists');
                  if (host.failRenameTo === virtual(to)) {
                    host.failRenameTo = null;
                    throw Object.assign(new Error('refused'), { code: 'EPERM' });
                  }
                  await fs.rename(onDisk(from), onDisk(to));
                  sftp.status(reqid, STATUS_CODE.OK);
                  if (host.dropAfterRenames !== null && --host.dropAfterRenames <= 0) {
                    host.dropAfterRenames = null;
                    // The rename landed and its reply went out; nothing after it is answered.
                    dropped = true;
                    drop(client);
                  }
                },
                'RENAME'
              )
            );
            sftp.on('OPEN', (reqid, path, flags) =>
              run(
                reqid,
                async () => {
                  const mode = utils.sftp.flagsToString(flags);
                  if (!mode) throw new Error('bad flags');
                  host.requests.push(`OPEN ${mode} ${virtual(path)}`);
                  const fd = await fs.open(onDisk(path), mode);
                  sftp.handle(reqid, newHandle({ kind: 'file', fd, path: virtual(path) }));
                },
                'OPEN'
              )
            );
            sftp.on('WRITE', (reqid, handle, offset, data) =>
              run(
                reqid,
                async () => {
                  const h = fileOf(handle);
                  if (host.failWriteAt && tempOf(h.path, host.failWriteAt.name) && offset === host.failWriteAt.offset) {
                    host.failWriteAt = null;
                    throw Object.assign(new Error('refused'), { code: 'EPERM' });
                  }
                  let chunk = data;
                  let dropNow = false;
                  if (
                    host.endChannelAfterBytes !== null &&
                    h.path.endsWith('.so-part') &&
                    (host.endChannelAfterBytes -= data.length) <= 0
                  ) {
                    host.endChannelAfterBytes = null;
                    dropped = true;
                    const channel = sftp as unknown as {
                      outgoing: { id: number; state: string };
                      _protocol: { channelEOF(id: number): void };
                    };
                    channel.outgoing.state = 'eof';
                    channel._protocol.channelEOF(channel.outgoing.id);
                    return;
                  }
                  if (host.dropAfterBytes !== null && h.path.endsWith('.so-part')) {
                    if (data.length >= host.dropAfterBytes) {
                      chunk = data.subarray(0, host.dropAfterBytes);
                      host.dropAfterBytes = null;
                      dropped = dropNow = true;
                    } else host.dropAfterBytes -= data.length;
                  }
                  host.written.set(h.path, (host.written.get(h.path) ?? 0) + chunk.length);
                  // Writes land in the order they came, so a drop leaves exactly what came before it.
                  await h.fd.write(chunk, 0, chunk.length, offset);
                  // Nothing is owed a reply here, so the connection is cut outright.
                  if (dropNow) (client as unknown as { _sock?: { destroy(): void } })._sock?.destroy();
                  else sftp.status(reqid, STATUS_CODE.OK);
                },
                'WRITE'
              )
            );
            sftp.on('READ', (reqid, handle, offset, len) =>
              run(reqid, async () => {
                const buf = Buffer.alloc(len);
                const { bytesRead } = await fileOf(handle).fd.read(buf, 0, len, offset);
                if (bytesRead === 0) sftp.status(reqid, STATUS_CODE.EOF);
                else sftp.data(reqid, buf.subarray(0, bytesRead));
              })
            );
            sftp.on('FSTAT', (reqid, handle) => run(reqid, async () => void sftp.attrs(reqid, attrsOf(await fileOf(handle).fd.stat()))));
            sftp.on('FSETSTAT', (reqid, handle, attrs) =>
              run(
                reqid,
                async () => {
                  // A size cuts the file to it (ftruncate); the rest is taken as said.
                  if (typeof attrs.size === 'number' && host.dropOnTruncate) {
                    host.dropOnTruncate = false;
                    dropped = true;
                    return void drop(client);
                  }
                  if (typeof attrs.size === 'number') {
                    const h = fileOf(handle);
                    host.requests.push(`TRUNCATE ${attrs.size} ${h.path}`);
                    await h.fd.truncate(attrs.size);
                  }
                  sftp.status(reqid, STATUS_CODE.OK);
                },
                'FSETSTAT'
              )
            );
            sftp.on('SETSTAT', (reqid) => run(reqid, async () => void sftp.status(reqid, STATUS_CODE.OK)));
            sftp.on('CLOSE', (reqid, handle) =>
              run(
                reqid,
                async () => {
                  const key = handle.toString('hex');
                  const h = handles.get(key);
                  if (!h) throw new Error('bad handle');
                  handles.delete(key);
                  if (h.kind === 'file') await h.fd.close();
                  if (h.kind === 'file' && host.failCloseOf && tempOf(h.path, host.failCloseOf)) {
                    host.failCloseOf = null;
                    throw Object.assign(new Error('refused'), { code: 'EPERM' });
                  }
                  sftp.status(reqid, STATUS_CODE.OK);
                },
                'CLOSE'
              )
            );
            sftp.on('OPENDIR', (reqid, path) =>
              run(reqid, async () => {
                host.requests.push(`OPENDIR ${virtual(path)}`);
                const st = await fs.stat(onDisk(path));
                if (!st.isDirectory()) throw Object.assign(new Error('not a folder'), { code: 'ENOENT' });
                sftp.handle(reqid, newHandle({ kind: 'dir', path: virtual(path), sent: false }));
              })
            );
            sftp.on('READDIR', (reqid, handle) =>
              run(reqid, async () => {
                const h = handles.get(handle.toString('hex'));
                if (h?.kind !== 'dir') throw new Error('bad handle');
                if (h.sent) return void sftp.status(reqid, STATUS_CODE.EOF);
                h.sent = true;
                const names = [];
                for (const name of await fs.readdir(onDisk(h.path))) {
                  const st = await fs.lstat(join(onDisk(h.path), name));
                  names.push({
                    filename: name,
                    longname: `${st.isDirectory() ? 'd' : '-'}rw-r--r-- 1 0 0 ${st.size} Jan 1 00:00 ${name}`,
                    attrs: attrsOf(st)
                  });
                }
                if (names.length === 0) sftp.status(reqid, STATUS_CODE.EOF);
                else sftp.name(reqid, names);
              })
            );
          });
        });
      });
    });
    return server;
  };

  let server = serve();
  const stop = async () => {
    for (const c of clients) (c as unknown as { _sock?: { destroy(): void } })._sock?.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  const host: SftpHost = {
    port: 0,
    root,
    username: opts.username ?? 'author',
    password: opts.password ?? 'correct horse',
    fingerprint: fingerprintOf(hostKey),
    requests: [],
    signIns: [],
    dropAfterRenames: null,
    dropAfterBytes: null,
    endChannelAfterBytes: null,
    written: new Map(),
    waiting: new Map(),
    peakHandles: 0,
    failWriteAt: null,
    failCloseOf: null,
    dropOnTruncate: false,
    renameOverwrites: true,
    failRenameTo: null,
    exec: null,
    commands: [],
    home: '/',
    links: {},
    connections: () => clients.size,
    async changeHostKey() {
      await stop();
      hostKey = newHostKey();
      host.fingerprint = fingerprintOf(hostKey);
      server = serve();
      await new Promise<void>((resolve) => server.listen(host.port, '127.0.0.1', resolve));
      return host.fingerprint;
    },
    async close() {
      await stop();
      rmSync(dir, { recursive: true, force: true });
    }
  };
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  host.port = (server.address() as AddressInfo).port;
  return host;
}
