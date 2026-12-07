/**
 * The explicit FTPS connection of a web server upload (#2658), through basic-ftp. The connection is made encrypted
 * (AUTH TLS) and its certificate checked before the username and password are sent, so a server that offers only plain
 * FTP is refused without them ever leaving the app. A certificate that doesn't verify (self-signed, or made for the
 * hosting company's own name, as shared hosting often has) goes back to the author to accept by its fingerprint; once
 * accepted, that certificate and no other is accepted for the server, on the file transfers' connections as well.
 * Files are sent only over encrypted transfers (PROT P), and a server that won't encrypt them is refused.
 *
 * A connection takes one command at a time, so an upload that has several files under way (#3290) opens a few more,
 * one at a time while those open keep working, each checked against the same certificate before it signs in.
 */
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { posix } from 'node:path';
import { Readable, Writable } from 'node:stream';
import type { ConnectionOptions, PeerCertificate, TLSSocket } from 'node:tls';
import type { Client, FileInfo } from 'basic-ftp';
import { basicFtp } from '../lazy-packages';
import {
  ConnectionLost,
  credentialSecrets,
  reasonOf,
  WebServerError,
  type RemoteEntry,
  type RemoteFolder,
  type WebServerConnector,
  type WebServerTarget
} from './web-server';
import type { WebServerLog } from './web-server-log';

const TIMEOUT_MS = 30_000;
const CONNECT_TIMEOUT_MS = 60_000;
/** Connections an upload keeps to the server at once (#3290), the first included: well under the few per address shared hosting allows. */
const FTPS_CONNECTIONS = 4;
/** Replies that mean the connection is going or gone (service closing, no data connection, transfer aborted). */
const DROPPED = new Set([421, 425, 426]);
/** Certificate checks the author can't accept away: a certificate past its dates is refused whatever its fingerprint. */
const OUT_OF_DATE = new Set(['CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID']);

/** The reason Node gives when a certificate is valid but names other hosts than the one connected to. */
const WRONG_NAME = 'ERR_TLS_CERT_ALTNAME_INVALID';

/** A hostname the certificate names, if one can be read from it and is not a wildcard, for the author to try instead. */
export function certificateHostName(cert: Pick<PeerCertificate, 'subjectaltname' | 'subject'>, entered = ''): string | undefined {
  const names = (cert.subjectaltname ?? '')
    .split(',')
    .map((n) => n.trim())
    .filter((n) => n.startsWith('DNS:'))
    .map((n) => n.slice(4));
  // The common name only counts for a certificate with no alternative names, as in Node's own check.
  if (!names.length) {
    const cn: unknown = cert.subject?.CN;
    for (const n of Array.isArray(cn) ? cn : [cn]) if (typeof n === 'string') names.push(n);
  }
  return names.find((n) => n.toLowerCase() !== entered.toLowerCase() && /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(n) && n.includes('.'));
}

/** The message for a certificate that does not verify, which for one issued to another name says what to enter instead. */
export function untrustedCertificateMessage(
  where: string,
  host: string,
  reason: string,
  cert: Pick<PeerCertificate, 'subjectaltname' | 'subject'>
): string {
  if (reason !== WRONG_NAME) return `The certificate of the server at ${where} does not verify (${reason}).`;
  const name = certificateHostName(cert, host);
  return (
    `The certificate of the server at ${where} was not issued for ${host}, so it does not verify (${reason}). ` +
    `On shared hosting the certificate is usually issued for the hosting server's own hostname, which your host gives you or cPanel shows, so enter that as the FTPS host instead of your domain.` +
    (name ? ` This certificate names ${name}, which may be the one to try.` : '')
  );
}

/** Replies that mean the server doesn't take a command, or not as it was written, rather than refuse what it asks. */
const NOT_TAKEN = new Set([500, 501, 502, 504]);

/** A certificate's fingerprint, written as a host key's is: `SHA256:` and the unpadded base64 digest of its DER bytes. */
export const certificateFingerprint = (der: Buffer): string =>
  `SHA256:${createHash('sha256').update(der).digest('base64').replace(/=+$/, '')}`;

const pemOf = (der: Buffer) =>
  `-----BEGIN CERTIFICATE-----\n${der
    .toString('base64')
    .replace(/(.{64})/g, '$1\n')
    .replace(/\n$/, '')}\n-----END CERTIFICATE-----\n`;

export const connectFtps: WebServerConnector = async (target, signal, log) => {
  const { client, verified, welcome } = await signIn(target, signal, null, log);
  const folder = ftpsFolder(
    client,
    credentialSecrets(target),
    async (spare) => {
      const another = await signIn(target, spare, verified, log);
      log?.note('another connection: signed in');
      return another.client;
    },
    log
  );
  // The server as its welcome names it (#3336), on the connection that signed in.
  return welcome ? Object.assign(folder, { software: welcome }) : folder;
};

/**
 * One signed-in control connection, and the TLS options its file transfers (and any more connections) are made with.
 * With `known`, those options of a connection already made: the server must show the same certificate, and nothing is
 * asked of the author.
 */
async function signIn(
  target: WebServerTarget,
  signal: AbortSignal,
  known: ConnectionOptions | null,
  log?: WebServerLog
): Promise<{ client: Client; verified: ConnectionOptions; welcome: string | null }> {
  /** Which connection it is, in the log: they open while requests run on the first. */
  const which = known ? 'another connection: ' : '';
  const port = target.port ?? 21;
  const where = `${target.host}:${port}`;
  const secrets = credentialSecrets(target);
  let client = new (basicFtp().Client)(TIMEOUT_MS);
  if (signal.aborted) throw new WebServerError('cancelled', 'Connecting to the server was canceled.', 'connect');
  // Every step of connecting gives way to cancelling and to a deadline: a TLS handshake the server leaves unfinished
  // has no timeout of basic-ftp's, and closing the client under it doesn't settle it.
  let stop: (e: WebServerError) => void = () => {};
  const stopped = new Promise<never>((_, reject) => (stop = reject));
  stopped.catch(() => {});
  const onAbort = () => {
    client.close();
    stop(new WebServerError('cancelled', 'Connecting to the server was canceled.', 'connect'));
  };
  const deadline = setTimeout(() => {
    log?.note(`${which}timeout: not signed in within ${CONNECT_TIMEOUT_MS}ms`);
    client.close();
    stop(new WebServerError('failed', `The server at ${where} took too long to answer.`, 'connect'));
  }, CONNECT_TIMEOUT_MS);
  const race = <T>(p: Promise<T>) => Promise.race([p, stopped]);
  /** What the server answered, or how the connection failed, before it is said in the app's own words. */
  const heard = (what: string, e: unknown) => {
    if (!signal.aborted && !(e instanceof WebServerError)) log?.reply('connection', `${which}${what}`, e);
  };
  signal.addEventListener('abort', onAbort, { once: true });

  /** What the server said on the connection last made (its 220 welcome). */
  let welcome: string | null = null;
  /** A new control connection, made encrypted (AUTH TLS) with `options` before anything else is sent on it. */
  const encrypted = async (options: ConnectionOptions) => {
    client.close();
    client = new (basicFtp().Client)(TIMEOUT_MS);
    if (signal.aborted) throw new WebServerError('cancelled', 'Connecting to the server was canceled.', 'connect');
    try {
      const said = await race(client.connect(target.host, port));
      welcome = typeof said?.message === 'string' ? said.message : null;
    } catch (e) {
      heard('connect', e);
      throw new WebServerError('failed', `Builder could not connect to ${where}: ${reasonOf(e, secrets)}.`, 'connect');
    }
    try {
      await race(client.useTLS(options));
    } catch (e) {
      heard('AUTH TLS', e);
      if (e instanceof basicFtp().FTPError && !DROPPED.has(e.code)) {
        throw new WebServerError(
          'unsupported-target',
          `The server at ${where} offers only plain FTP, which sends the password unencrypted, so Builder did not sign in. Turn on FTPS (FTP over TLS) or SFTP for the account at your host.`,
          'connect'
        );
      }
      throw new WebServerError('failed', `Builder could not make an encrypted connection to ${where}: ${reasonOf(e, secrets)}.`, 'connect');
    }
    return client.ftp.socket as TLSSocket;
  };

  // Only of the first connection, which is all there is to do meanwhile.
  const stage = (name: string) => (known ? undefined : log?.stage(name));
  let staged = stage('connect');
  try {
    let verified: ConnectionOptions;
    if (known) {
      // Another connection to a server already checked: the handshake refuses any other certificate.
      verified = known;
      await encrypted(verified);
    } else {
      // The certificate is first checked here rather than by the handshake, so that one that fails can be shown to the
      // author; nothing is sent on a connection that fails the check.
      const base: ConnectionOptions = { host: target.host, ...(isIP(target.host) ? {} : { servername: target.host }) };
      const socket = await encrypted({ ...base, rejectUnauthorized: false });
      const cert: PeerCertificate | undefined = socket.getPeerCertificate();
      if (!cert?.raw)
        throw new WebServerError('failed', `The server at ${where} sent no certificate, so Builder did not sign in.`, 'connect');
      const fingerprint = certificateFingerprint(cert.raw);
      log?.note(
        `certificate ${fingerprint} ${socket.authorized ? 'verifies' : `does not verify (${String(socket.authorizationError ?? 'UNABLE_TO_VERIFY')}), and is ${target.trustedFingerprint === fingerprint ? 'the one accepted' : target.trustedFingerprint ? 'not the one accepted' : 'not accepted yet'}`}`
      );
      if (socket.authorized) verified = { ...base, rejectUnauthorized: true };
      else {
        const reason = String(socket.authorizationError ?? 'UNABLE_TO_VERIFY');
        if (OUT_OF_DATE.has(reason)) {
          throw new WebServerError(
            'failed',
            `The certificate of the server at ${where} is ${reason === 'CERT_HAS_EXPIRED' ? 'out of date' : 'not valid yet'}, so Builder did not sign in. Ask your host to renew it.`,
            'connect'
          );
        }
        if (target.trustedFingerprint !== fingerprint) {
          const changed = !!target.trustedFingerprint;
          throw new WebServerError(
            'untrusted-server',
            changed
              ? `The server at ${where} shows a different certificate from the one accepted for it, and it does not verify, so Builder did not sign in.`
              : untrustedCertificateMessage(where, target.host, reason, cert),
            'connect',
            { kind: 'certificate', fingerprint, changed, reason }
          );
        }
        // The accepted certificate becomes the one trust anchor, and the handshake must show that same certificate. The
        // connection is made again with it, because the file transfers' connections resume its TLS session and with it
        // the session's verdict on the certificate: a session first checked without it would fail every one of them.
        verified = {
          ...base,
          ca: [pemOf(cert.raw)],
          allowPartialTrustChain: true,
          rejectUnauthorized: true,
          checkServerIdentity: (_host, c) =>
            c.raw && certificateFingerprint(c.raw) === fingerprint ? undefined : new Error('The server showed a different certificate.')
        };
        await encrypted(verified);
      }
    }
    // The file transfers' connections are made with the same options, and refuse what the control connection would.
    client.ftp.tlsOptions = verified;
    staged?.('encrypted');
    staged = stage('sign in');

    try {
      await race(client.login(target.username, target.password ?? ''));
    } catch (e) {
      heard('sign in', e);
      if (e instanceof basicFtp().FTPError && (e.code === 530 || e.code === 430))
        throw new WebServerError('auth-rejected', `The server at ${where} refused the username or password.`, 'authenticate');
      throw new WebServerError('failed', `Signing in to ${where} failed: ${reasonOf(e, secrets)}.`, 'authenticate');
    }
    staged?.('signed in');
    staged = stage('encrypt file transfers');
    try {
      await race(client.send('PBSZ 0'));
      await race(client.send('PROT P'));
    } catch (e) {
      heard('PROT P', e);
      if (e instanceof basicFtp().FTPError && !DROPPED.has(e.code))
        throw new WebServerError(
          'unsupported-target',
          `The server at ${where} won't encrypt the files sent to it, so nothing was sent.`,
          'connect'
        );
      throw e;
    }
    try {
      await race(client.useDefaultSettings());
    } catch (e) {
      heard('settings', e);
      throw new WebServerError('failed', `The server at ${where} did not take Builder's settings: ${reasonOf(e, secrets)}.`, 'connect');
    }
    staged?.();
    return { client, verified, welcome };
  } catch (e) {
    client.close();
    if (signal.aborted) throw new WebServerError('cancelled', 'Connecting to the server was canceled.', 'connect');
    if (e instanceof WebServerError) throw e;
    throw new WebServerError('failed', `Builder could not connect to ${where}: ${reasonOf(e, secrets)}.`, 'connect');
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * The folder over `first` and, once requests wait for a connection, up to FTPS_CONNECTIONS in all: `openSpare` signs
 * one more in. Each request has a connection to itself from its first command to its last (a rename's RNFR and RNTO
 * together). A spare that can't be opened (the server allows no more, say) leaves the upload to those it has. Any
 * connection found gone ends the folder, as the one connection going did before, and the upload picks up from its
 * record: no request starts after it, and every one waiting is told, but those already under way on other connections
 * finish first, so none of their files is cut off part way by Builder itself. Closing the folder ends them all at once.
 */
export function ftpsFolder(
  first: Client,
  secrets: readonly (string | undefined)[],
  openSpare: (signal: AbortSignal) => Promise<Client>,
  log?: WebServerLog
): RemoteFolder {
  let closed = false;
  /** A connection was found gone: no request starts any more, and each connection closes once its request is done. */
  let ending = false;
  const idle: Client[] = [first];
  const busy = new Set<Client>();
  let opening: AbortController | null = null;
  let mayOpen = true;
  const waiting: { take: (client: Client) => void; fail: (e: Error) => void }[] = [];

  const gone = () => new ConnectionLost('the connection was closed');
  /** No request starts any more: those waiting are told, idle connections and any being opened go. */
  const end = () => {
    if (ending) return;
    ending = true;
    opening?.abort();
    for (const client of idle.splice(0)) client.close();
    for (const w of waiting.splice(0)) w.fail(gone());
  };
  /** Every connection closed at once, those under way included. */
  const shut = () => {
    end();
    if (closed) return;
    closed = true;
    for (const client of busy) client.close();
    busy.clear();
  };
  /** A connection free again: to the request waiting longest, else kept for the next. */
  const release = (client: Client) => {
    busy.delete(client);
    if (ending) return void client.close();
    if (client.closed) return end();
    const next = waiting.shift();
    if (next) {
      busy.add(client);
      next.take(client);
    } else idle.push(client);
  };
  /** One more connection, one at a time, while requests wait for one. */
  const grow = () => {
    if (!mayOpen || opening || ending || !waiting.length || idle.length + busy.size >= FTPS_CONNECTIONS) return;
    const controller = new AbortController();
    opening = controller;
    openSpare(controller.signal).then(
      (client) => {
        opening = null;
        release(client);
        grow();
      },
      () => {
        if (!ending) log?.note(`no more connections could be opened: the upload goes on with ${idle.length + busy.size}`);
        opening = null;
        mayOpen = false;
      }
    );
  };
  const lease = (): Promise<Client> => {
    if (ending) return Promise.reject(gone());
    const client = idle.pop();
    if (!client) {
      return new Promise<Client>((take, fail) => {
        waiting.push({ take, fail });
        grow();
      });
    }
    if (client.closed) {
      end();
      return Promise.reject(gone());
    }
    busy.add(client);
    return Promise.resolve(client);
  };
  /** Run one request with a connection to itself; the connection goes back for the next once it is done. */
  const using = async <T>(run: (client: Client) => Promise<T>): Promise<T> => {
    const client = await lease();
    // Another connection may have been found gone while this one was handed over: nothing starts after that.
    if (ending) {
      release(client);
      throw gone();
    }
    try {
      const result = await run(client);
      release(client);
      return result;
    } catch (e) {
      if (e instanceof ConnectionLost) {
        busy.delete(client);
        client.close();
        end();
      } else release(client);
      throw e;
    }
  };
  /** Run one command: a reply refusing it is the server's answer; anything else means the connection is gone. */
  const call = async <T>(client: Client, run: () => Promise<T>): Promise<T> => {
    if (client.closed) throw gone();
    try {
      return await run();
    } catch (e) {
      if (e instanceof basicFtp().FTPError && !client.closed && !DROPPED.has(e.code)) throw e;
      client.close();
      const lost = new ConnectionLost(reasonOf(e, secrets));
      if (e instanceof basicFtp().FTPError) lost.code = e.code;
      throw lost;
    }
  };
  const refused = (e: unknown) => e instanceof basicFtp().FTPError && e.code >= 400;
  /** The same, its reply kept in the log, as what is then said is only that there is nothing there. */
  const refusedAs = (kind: string, path: string, e: unknown) => {
    if (!refused(e)) return false;
    log?.reply(kind, `${kind} ${path}`, e);
    return true;
  };

  /** The folder each connection signed in to, which its relative paths are read from: null when the server won't say. */
  const homes = new WeakMap<Client, string | null>();
  const homeFolder = async (client: Client): Promise<string | null> => {
    const known = homes.get(client);
    if (known !== undefined) return known;
    let home: string | null = null;
    try {
      const m = /"((?:[^"]|"")+)"/.exec((await call(client, () => client.send('PWD'))).message);
      home = m ? m[1].replace(/""/g, '"') : null;
    } catch (e) {
      if (!refused(e)) throw e;
    }
    homes.set(client, home);
    return home;
  };
  const goBack = async (client: Client, back: string): Promise<void> => {
    try {
      await call(client, () => client.send(`CWD ${back}`));
    } catch (e) {
      client.close();
      throw e instanceof ConnectionLost ? e : new ConnectionLost(reasonOf(e, secrets));
    }
  };
  /**
   * Run `run` from inside folder `dir`, or null when the server won't change to it. The connection is back in its home
   * folder (`back`) afterwards, or it is closed, as every relative path would then name another place.
   */
  const inside = async <T>(client: Client, dir: string, back: string, run: () => Promise<T>): Promise<T | null> => {
    try {
      // Whole, so that no server reads a name starting with ~ as an account's home.
      await call(client, () => client.send(`CWD ${posix.resolve('/', back, dir)}`));
    } catch (e) {
      if (refusedAs('list', dir, e)) return null;
      throw e;
    }
    const value = await run().catch(async (e: unknown) => {
      // The connection is gone with it, or the server refused: then it still goes back, and the refusal is the answer.
      if (!(e instanceof ConnectionLost)) await goBack(client, back);
      throw e;
    });
    await goBack(client, back);
    return value;
  };
  /** Whether the server has MLSD, told by what the first connection found; each connection is set to one way of listing. */
  let mlsd = first.availableListCommands?.includes('MLSD') ?? false;
  /**
   * The entries of folder `dir`, or null when it isn't there (#3293). MLSD, where the server has it, is the only listing
   * asked for: it takes the path as it is and refuses a folder that isn't there or can't be read, where basic-ftp would
   * then ask LIST, which Pure-FTPd (as cPanel runs) answers with an empty listing. LIST, on a server without MLSD, is
   * asked from inside the folder, as it may read a path as a pattern, and lists a file or a folder that isn't there. The
   * connection is this request's alone throughout, so no other one runs while it is in another folder.
   */
  const entriesOf = async (client: Client, dir: string): Promise<FileInfo[] | null> => {
    const named = dir !== '.' && dir !== '/';
    if (mlsd) {
      client.availableListCommands = ['MLSD'];
      try {
        const entries = await call(client, () => client.list(dir));
        if (entries.length || !named) return entries;
        const back = await homeFolder(client);
        return back === null ? entries : await inside(client, dir, back, async () => entries);
      } catch (e) {
        if (!(e instanceof basicFtp().FTPError && NOT_TAKEN.has(e.code))) throw e;
        mlsd = false;
      }
    }
    if (client.availableListCommands?.includes('MLSD')) client.availableListCommands = ['LIST -a', 'LIST'];
    if (!named) return call(client, () => client.list(dir));
    const back = await homeFolder(client);
    // Never guessed at by LIST's own argument: what it left out could be a site there.
    if (back === null) throw new Error('it does not say which folder the account is in');
    return inside(client, dir, back, () => call(client, () => client.list()));
  };

  return {
    parallel: FTPS_CONNECTIONS,
    async list(dir) {
      try {
        const entries = await using((client) => entriesOf(client, dir));
        if (!entries) return null;
        const out = new Map<string, RemoteEntry>();
        for (const e of entries) {
          if (e.name === '.' || e.name === '..') continue;
          out.set(e.name, {
            type: e.type === basicFtp().FileType.Directory ? 'dir' : e.type === basicFtp().FileType.File ? 'file' : 'other',
            size: e.size
          });
        }
        return out;
      } catch (e) {
        if (refusedAs('list', dir, e)) return null;
        throw e;
      }
    },
    async read(path) {
      const chunks: Buffer[] = [];
      const sink = new Writable({
        write(chunk: Buffer, _enc, done) {
          chunks.push(chunk);
          done();
        }
      });
      try {
        await using((client) => call(client, () => client.downloadTo(sink, path)));
      } catch (e) {
        if (refusedAs('read', path, e)) return null;
        throw e;
      }
      return Buffer.concat(chunks);
    },
    async write(path, bytes) {
      await using((client) => call(client, () => client.uploadFrom(Readable.from([bytes]), path)));
    },
    async mkdir(path) {
      await using((client) => call(client, () => client.send(`MKD ${path}`)));
    },
    async rename(from, to) {
      await using(async (client) => {
        await call(client, () => client.send(`RNFR ${from}`));
        await call(client, () => client.send(`RNTO ${to}`));
      });
    },
    async append(path, bytes) {
      await using((client) => call(client, () => client.appendFrom(Readable.from([bytes]), path)));
    },
    async remove(path) {
      await using((client) => call(client, () => client.send(`DELE ${path}`)));
    },
    close() {
      shut();
    }
  };
}
