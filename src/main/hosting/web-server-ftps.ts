/**
 * The explicit FTPS connection of a web server upload (#2658), through basic-ftp. The connection is made encrypted
 * (AUTH TLS) and its certificate checked before the username and password are sent, so a server that offers only plain
 * FTP is refused without them ever leaving the app. A certificate that doesn't verify (self-signed, or made for the
 * hosting company's own name, as shared hosting often has) goes back to the author to accept by its fingerprint; once
 * accepted, that certificate and no other is accepted for the server, on the file transfers' connections as well.
 * Files are sent only over encrypted transfers (PROT P), and a server that won't encrypt them is refused.
 */
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { Readable, Writable } from 'node:stream';
import type { ConnectionOptions, PeerCertificate, TLSSocket } from 'node:tls';
import type { Client } from 'basic-ftp';
import { basicFtp } from '../lazy-packages';
import { ConnectionLost, credentialSecrets, reasonOf, WebServerError, type RemoteEntry, type RemoteFolder, type WebServerConnector } from './web-server';

const TIMEOUT_MS = 30_000;
const CONNECT_TIMEOUT_MS = 60_000;
/** Replies that mean the connection is going or gone (service closing, no data connection, transfer aborted). */
const DROPPED = new Set([421, 425, 426]);
/** Certificate checks the author can't accept away: a certificate past its dates is refused whatever its fingerprint. */
const OUT_OF_DATE = new Set(['CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID']);

/** A certificate's fingerprint, written as a host key's is: `SHA256:` and the unpadded base64 digest of its DER bytes. */
export const certificateFingerprint = (der: Buffer): string => `SHA256:${createHash('sha256').update(der).digest('base64').replace(/=+$/, '')}`;

const pemOf = (der: Buffer) => `-----BEGIN CERTIFICATE-----\n${der.toString('base64').replace(/(.{64})/g, '$1\n').replace(/\n$/, '')}\n-----END CERTIFICATE-----\n`;

export const connectFtps: WebServerConnector = async (target, signal) => {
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
    client.close();
    stop(new WebServerError('failed', `The server at ${where} took too long to answer.`, 'connect'));
  }, CONNECT_TIMEOUT_MS);
  const race = <T>(p: Promise<T>) => Promise.race([p, stopped]);
  signal.addEventListener('abort', onAbort, { once: true });

  /** A new control connection, made encrypted (AUTH TLS) with `options` before anything else is sent on it. */
  const encrypted = async (options: ConnectionOptions) => {
    client.close();
    client = new (basicFtp().Client)(TIMEOUT_MS);
    if (signal.aborted) throw new WebServerError('cancelled', 'Connecting to the server was canceled.', 'connect');
    try {
      await race(client.connect(target.host, port));
    } catch (e) {
      throw new WebServerError('failed', `Builder could not connect to ${where}: ${reasonOf(e, secrets)}.`, 'connect');
    }
    try {
      await race(client.useTLS(options));
    } catch (e) {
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

  try {
    // The certificate is first checked here rather than by the handshake, so that one that fails can be shown to the
    // author; nothing is sent on a connection that fails the check.
    const base: ConnectionOptions = { host: target.host, ...(isIP(target.host) ? {} : { servername: target.host }) };
    const socket = await encrypted({ ...base, rejectUnauthorized: false });
    const cert: PeerCertificate | undefined = socket.getPeerCertificate();
    if (!cert?.raw) throw new WebServerError('failed', `The server at ${where} sent no certificate, so Builder did not sign in.`, 'connect');
    const fingerprint = certificateFingerprint(cert.raw);
    let verified: ConnectionOptions;
    if (socket.authorized) verified = { ...base, rejectUnauthorized: true };
    else {
      const reason = String(socket.authorizationError ?? 'UNABLE_TO_VERIFY');
      if (OUT_OF_DATE.has(reason)) {
        throw new WebServerError('failed', `The certificate of the server at ${where} is ${reason === 'CERT_HAS_EXPIRED' ? 'out of date' : 'not valid yet'}, so Builder did not sign in. Ask your host to renew it.`, 'connect');
      }
      if (target.trustedFingerprint !== fingerprint) {
        const changed = !!target.trustedFingerprint;
        throw new WebServerError(
          'untrusted-server',
          changed
            ? `The server at ${where} shows a different certificate (${fingerprint}) from the one accepted for it, and it does not verify, so Builder did not sign in.`
            : `The certificate of the server at ${where} does not verify (${reason}). Check with your host that its fingerprint is ${fingerprint} before accepting it.`,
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
        checkServerIdentity: (_host, c) => (c.raw && certificateFingerprint(c.raw) === fingerprint ? undefined : new Error('The server showed a different certificate.'))
      };
      await encrypted(verified);
    }
    // The file transfers' connections are made with the same options, and refuse what the control connection would.
    client.ftp.tlsOptions = verified;

    try {
      await race(client.login(target.username, target.password ?? ''));
    } catch (e) {
      if (e instanceof basicFtp().FTPError && (e.code === 530 || e.code === 430)) throw new WebServerError('auth-rejected', `The server at ${where} refused the username or password.`, 'authenticate');
      throw new WebServerError('failed', `Signing in to ${where} failed: ${reasonOf(e, secrets)}.`, 'authenticate');
    }
    try {
      await race(client.send('PBSZ 0'));
      await race(client.send('PROT P'));
    } catch (e) {
      if (e instanceof basicFtp().FTPError && !DROPPED.has(e.code)) throw new WebServerError('unsupported-target', `The server at ${where} won't encrypt the files sent to it, so nothing was sent.`, 'connect');
      throw e;
    }
    try {
      await race(client.useDefaultSettings());
    } catch (e) {
      throw new WebServerError('failed', `The server at ${where} did not take Builder's settings: ${reasonOf(e, secrets)}.`, 'connect');
    }
    return ftpsFolder(client, secrets);
  } catch (e) {
    client.close();
    if (signal.aborted) throw new WebServerError('cancelled', 'Connecting to the server was canceled.', 'connect');
    if (e instanceof WebServerError) throw e;
    throw new WebServerError('failed', `Builder could not connect to ${where}: ${reasonOf(e, secrets)}.`, 'connect');
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener('abort', onAbort);
  }
};

function ftpsFolder(client: Client, secrets: readonly (string | undefined)[]): RemoteFolder {
  /** Run one command: a reply refusing it is the server's answer; anything else means the connection is gone. */
  const call = async <T>(run: () => Promise<T>): Promise<T> => {
    if (client.closed) throw new ConnectionLost('the connection was closed');
    try {
      return await run();
    } catch (e) {
      if (e instanceof basicFtp().FTPError && !client.closed && !DROPPED.has(e.code)) throw e;
      client.close();
      throw new ConnectionLost(reasonOf(e, secrets));
    }
  };
  const refused = (e: unknown) => e instanceof basicFtp().FTPError && e.code >= 400;

  return {
    async list(dir) {
      try {
        const entries = await call(() => client.list(dir));
        const out = new Map<string, RemoteEntry>();
        for (const e of entries) {
          if (e.name === '.' || e.name === '..') continue;
          out.set(e.name, { type: e.type === basicFtp().FileType.Directory ? 'dir' : e.type === basicFtp().FileType.File ? 'file' : 'other', size: e.size });
        }
        return out;
      } catch (e) {
        if (refused(e)) return null;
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
        await call(() => client.downloadTo(sink, path));
      } catch (e) {
        if (refused(e)) return null;
        throw e;
      }
      return Buffer.concat(chunks);
    },
    async write(path, bytes) {
      await call(() => client.uploadFrom(Readable.from([bytes]), path));
    },
    async mkdir(path) {
      await call(() => client.send(`MKD ${path}`));
    },
    async rename(from, to) {
      await call(() => client.send(`RNFR ${from}`));
      await call(() => client.send(`RNTO ${to}`));
    },
    async append(path, bytes) {
      await call(() => client.appendFrom(Readable.from([bytes]), path));
    },
    async remove(path) {
      await call(() => client.send(`DELE ${path}`));
    },
    close() {
      client.close();
    }
  };
}
