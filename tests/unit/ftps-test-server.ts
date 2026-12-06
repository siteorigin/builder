/**
 * A disposable explicit FTPS server for the web server upload tests (#2658): just the commands the upload sends, over
 * Node's own sockets, serving one folder on disk as `/`, with a certificate made for the run (self-signed, so the
 * client must be told to accept it). It records each command it was sent, and can be told to offer only plain FTP
 * (refusing AUTH TLS), to drop the connection once a number of files have been renamed into place, to refuse a rename
 * over an existing file, to list a missing folder as an empty one (as Pure-FTPd does), or to serve a new certificate. Like a single-threaded server, it takes one command at a time,
 * in the order they came, across all its connections; a drop is the network going, which ends every connection open
 * then (#3290).
 */
import { spawnSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { promises as fs, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { createSecureContext, TLSSocket, type SecureContext } from 'node:tls';

/** Whether a certificate can be made here: openssl, which CI always has. */
export const FTPS_HOST_AVAILABLE = spawnSync('openssl', ['version'], { encoding: 'utf8' }).status === 0;

export interface FtpsHost {
  port: number;
  root: string;
  username: string;
  password: string;
  /** The certificate's fingerprint, as the upload writes one (`SHA256:...`). */
  fingerprint: string;
  /** Each command as sent (PASS with its argument hidden). */
  commands: string[];
  /** Refuse AUTH TLS, as a plain FTP server does. */
  plainOnly: boolean;
  /** What a refused sign-in is answered, from the password sent: a server that repeats it (#3334). */
  refuseSignIn: (password: string) => string;
  /** Refuse a file sent with this reply, from its path as sent and its bytes; null takes it (#3334). */
  refuseStore: ((path: string, bytes: Buffer) => string | null) | null;
  /** Refuse PROT P. */
  refuseProtP: boolean;
  /** Drop the connection as soon as this many more files have been renamed into place. */
  dropAfterRenames: number | null;
  renameOverwrites: boolean;
  /** Refuse MLSD of a folder that isn't there but answer its LIST with nothing, as Pure-FTPd (cPanel's FTP server) does, and LIST a file as itself. */
  listsMissingAsEmpty: boolean;
  /** Folders (absolute) that refuse to be listed; their LIST is empty with listsMissingAsEmpty. */
  unlistable: string[];
  /** The folder (absolute) an account signs in to. */
  home: string;
  /** Refuse PWD. */
  refusePwd: boolean;
  /** Have no MLSD, as vsftpd doesn't: only LIST. */
  noMlsd: boolean;
  /** Refuse to change to this folder (absolute). */
  refuseCwdTo: string | null;
  /** Refuse the next rename to this path (as sent, `folder/file`), once. */
  failRenameTo: string | null;
  /** Drop the connection once this many more bytes of uploaded (`.so-part`) files have been received, keeping them. */
  dropAfterBytes: number | null;
  /** Bytes received for each file, by its path as sent. */
  received: Map<string, number>;
  /** Control connections that signed in. */
  signIns: number;
  /** Turn away a control connection beyond this many open at once, as shared hosting limits each address. */
  maxConnections: number | null;
  /** Control connections turned away for being beyond maxConnections. */
  turnedAway: number;
  /**
   * A drop ends only the connection it happens on, the others going on as they were. dropAfterBytes then lands while
   * another file is part way through: the first file to get that far waits there until a second gets as far and drops,
   * and goes on a moment after the drop has landed, once the client has seen it.
   */
  dropOneConnection: boolean;
  /** The most files being received at once, over every connection: from its STOR until the server's answer to it. */
  peakTransfers: number;
  /**
   * When set, a file stored while no other is being received has its answer held up to this many milliseconds, and sent
   * as soon as another file's transfer begins. Small files then overlap whenever the client really sends them at once,
   * however fast or slow the machine, and a client that sends them one at a time still never has two open.
   */
  overlapWaitMs: number;
  /** Serve a new certificate from the next connection on; returns its fingerprint. */
  changeCertificate(): string;
  close(): Promise<void>;
}

function certificate(dir: string): { key: string; cert: string } {
  const key = join(dir, `key-${Date.now()}-${Math.random()}.pem`);
  const cert = `${key}.crt`;
  // LibreSSL defaults to explicit curve parameters, which Electron's BoringSSL rejects.
  const r = spawnSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-pkeyopt',
      'ec_param_enc:named_curve',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '2',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost,IP:127.0.0.1'
    ],
    { encoding: 'utf8' }
  );
  if (r.status !== 0) throw new Error(`openssl could not make a certificate: ${r.stderr}`);
  return { key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') };
}

const fingerprintOf = (pem: string) =>
  `SHA256:${createHash('sha256').update(new X509Certificate(pem).raw).digest('base64').replace(/=+$/, '')}`;

export async function startFtpsHost(opts: { username?: string; password?: string; welcome?: string } = {}): Promise<FtpsHost> {
  const dir = mkdtempSync(join(tmpdir(), 'so-ftps-host-'));
  const root = join(dir, 'root');
  await fs.mkdir(root);
  let pair = certificate(dir);
  let context: SecureContext = createSecureContext(pair);
  const sockets = new Set<Socket>();
  const servers = new Set<Server>();

  const host: FtpsHost = {
    port: 0,
    root,
    username: opts.username ?? 'author',
    password: opts.password ?? 'correct horse',
    fingerprint: fingerprintOf(pair.cert),
    commands: [],
    plainOnly: false,
    refuseSignIn: () => '530 Login incorrect',
    refuseStore: null,
    refuseProtP: false,
    dropAfterRenames: null,
    renameOverwrites: true,
    listsMissingAsEmpty: false,
    unlistable: [],
    home: '/',
    refusePwd: false,
    noMlsd: false,
    refuseCwdTo: null,
    failRenameTo: null,
    dropAfterBytes: null,
    received: new Map(),
    signIns: 0,
    peakTransfers: 0,
    overlapWaitMs: 0,
    maxConnections: null,
    turnedAway: 0,
    dropOneConnection: false,
    changeCertificate() {
      pair = certificate(dir);
      context = createSecureContext(pair);
      host.fingerprint = fingerprintOf(pair.cert);
      return host.fingerprint;
    },
    async close() {
      for (const s of sockets) s.destroy();
      await Promise.all([...servers].map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
      rmSync(dir, { recursive: true, force: true });
    }
  };

  const track = (s: Socket) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
    s.on('error', () => {});
  };
  const onDisk = (cwd: string, path: string) => join(root, ...posix.normalize(posix.resolve(cwd, path)).split('/').filter(Boolean));
  // One command at a time, in order, across every connection, as a single-threaded server takes them.
  let queue = Promise.resolve();
  /** How each open connection is cut off, for a drop that ends them all. */
  const cuts = new Set<() => void>();
  const outage = () => {
    for (const cut of [...cuts]) cut();
  };
  let transfers = 0;
  /** Answers held for another transfer to begin (overlapWaitMs), each sent as soon as one does. */
  const awaitingOverlap = new Set<() => void>();
  /** Files waiting part way through for another to drop beside them (dropOneConnection). */
  const held = new Set<Socket>();
  let connections = 0;

  const control = createServer((raw) => {
    track(raw);
    if (host.maxConnections !== null && connections >= host.maxConnections) {
      host.turnedAway++;
      raw.end('421 Too many connections from your address\r\n');
      return;
    }
    connections++;
    raw.on('close', () => connections--);
    let socket: Socket = raw;
    let authed = false;
    let user = '';
    let tls = false;
    let prot = false;
    let renameFrom: string | null = null;
    let dropped = false;
    let cwd = host.home;
    const cut = () => {
      cuts.delete(cut);
      dropped = true;
      passive?.server.close();
      // Ended rather than destroyed, so a reply already written still goes out.
      socket.end();
      raw.end();
    };
    cuts.add(cut);
    raw.on('close', () => cuts.delete(cut));
    let passive: { server: Server; data: Promise<Socket | null> } | null = null;
    const reply = (line: string) => socket.write(`${line}\r\n`);

    /** Open a passive data port; the data connection is wrapped in TLS when PROT P was asked for. */
    const openPassive = async (): Promise<number> => {
      passive?.server.close();
      const server = createServer();
      servers.add(server);
      const data = new Promise<Socket | null>((resolve) => {
        // A port closed, or a connection gone before its handshake finished, brings no data connection.
        server.once('close', () => resolve(null));
        server.once('connection', (d) => {
          track(d);
          server.close();
          servers.delete(server);
          d.once('close', () => resolve(null));
          if (!prot) return resolve(d);
          const secure = new TLSSocket(d, { isServer: true, secureContext: context });
          secure.on('error', () => {});
          secure.once('secure', () => resolve(secure));
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      passive = { server, data };
      return (server.address() as AddressInfo).port;
    };
    const takeData = async (): Promise<Socket | null> => {
      if (!passive) {
        reply('425 Use PASV or EPSV first');
        return null;
      }
      const p = passive;
      passive = null;
      const data = await p.data;
      if (dropped) return null;
      if (!data) reply('425 No data connection');
      return data;
    };

    const handle = async (line: string) => {
      if (dropped) return;
      const sp = line.indexOf(' ');
      const cmd = (sp < 0 ? line : line.slice(0, sp)).toUpperCase();
      const arg = sp < 0 ? '' : line.slice(sp + 1);
      host.commands.push(cmd === 'PASS' ? 'PASS ***' : line);
      if (cmd === 'AUTH') {
        if (host.plainOnly || tls) return reply('502 AUTH not supported');
        reply('234 Proceed with negotiation');
        tls = true;
        raw.removeAllListeners('data');
        const secure = new TLSSocket(raw, { isServer: true, secureContext: context });
        secure.on('error', () => {});
        socket = secure;
        listen(secure);
        return;
      }
      if (cmd === 'USER') {
        user = arg;
        return reply('331 Password please');
      }
      if (cmd === 'PASS') {
        if (user === host.username && arg === host.password) {
          authed = true;
          host.signIns++;
          return reply('230 Signed in');
        }
        return reply(host.refuseSignIn(arg));
      }
      if (cmd === 'QUIT') {
        reply('221 Bye');
        return void socket.end();
      }
      if (cmd === 'FEAT') return reply(`211-Features:\r\n${host.noMlsd ? '' : ' MLST type*;size*;\r\n'} UTF8\r\n211 End`);
      if (cmd === 'MLSD' && host.noMlsd) return reply('500 Unknown command');
      if (cmd === 'OPTS' || cmd === 'TYPE' || cmd === 'STRU') return reply('200 OK');
      if (cmd === 'PBSZ') return reply(tls ? '200 PBSZ=0' : '503 AUTH first');
      if (cmd === 'PROT') {
        if (host.refuseProtP || arg.toUpperCase() !== 'P' || !tls) return reply('536 Not supported');
        prot = true;
        return reply('200 Protection level set');
      }
      if (!authed) return reply('530 Please sign in');
      if (cmd === 'PWD') return reply(host.refusePwd ? '550 Refused' : `257 "${cwd}"`);
      if (cmd === 'CWD') {
        const to = posix.resolve(cwd, arg);
        const st = await fs.stat(onDisk('/', to)).catch(() => null);
        if (!st?.isDirectory() || host.refuseCwdTo === to) return reply(`550 Can't change directory to ${arg}: No such file or directory`);
        cwd = to;
        return reply(`250 OK. Current directory is ${cwd}`);
      }
      if (cmd === 'EPSV') return reply(`229 Entering Extended Passive Mode (|||${await openPassive()}|)`);
      if (cmd === 'PASV') {
        const port = await openPassive();
        return reply(`227 Entering Passive Mode (127,0,0,1,${port >> 8},${port & 255})`);
      }
      if (cmd === 'MLSD' || cmd === 'LIST') {
        const path = onDisk(cwd, arg.replace(/^-a\s*/, '') || '.');
        const hidden = host.unlistable.some((dir) => onDisk('/', dir) === path);
        const st = hidden ? null : await fs.stat(path).catch(() => null);
        if (!st?.isDirectory() && !(host.listsMissingAsEmpty && cmd === 'LIST')) return reply('550 No such folder');
        const data = await takeData();
        if (!data) return;
        reply('150 Listing');
        const lines: string[] = [];
        for (const name of st?.isDirectory() ? await fs.readdir(path) : st ? [posix.basename(arg)] : []) {
          const s = await fs.lstat(st?.isDirectory() ? join(path, name) : path);
          lines.push(`type=${s.isDirectory() ? 'dir' : 'file'};size=${s.size}; ${name}`);
        }
        data.end(lines.map((l) => `${l}\r\n`).join(''));
        return void data.once('close', () => reply('226 Done'));
      }
      if (cmd === 'RETR') {
        const bytes = await fs.readFile(onDisk(cwd, arg)).catch(() => null);
        if (!bytes) return reply('550 No such file');
        const data = await takeData();
        if (!data) return;
        reply('150 Sending');
        data.end(bytes);
        return void data.once('close', () => reply('226 Done'));
      }
      if (cmd === 'STOR' || cmd === 'APPE') {
        const data = await takeData();
        if (!data) return;
        reply('150 Ready');
        const chunks: Buffer[] = [];
        const limit = arg.endsWith('.so-part') ? host.dropAfterBytes : null;
        let got = 0;
        host.peakTransfers = Math.max(host.peakTransfers, ++transfers);
        for (const release of [...awaitingOverlap]) release();
        // Over when the server answers (overlapWaitMs), or else when the data connection closes.
        let open = true;
        const over = () => {
          if (open) transfers--;
          open = false;
        };
        data.once('close', () => {
          if (!host.overlapWaitMs || dropped) over();
        });
        const answer = (line: string) => {
          if (!host.overlapWaitMs || transfers > 1) {
            over();
            return reply(line);
          }
          const release = () => {
            clearTimeout(timer);
            awaitingOverlap.delete(release);
            over();
            reply(line);
          };
          const timer = setTimeout(release, host.overlapWaitMs);
          awaitingOverlap.add(release);
        };
        const store = () => {
          const bytes = Buffer.concat(chunks);
          host.received.set(arg, (host.received.get(arg) ?? 0) + bytes.length);
          return cmd === 'STOR' ? fs.writeFile(onDisk(cwd, arg), bytes) : fs.appendFile(onDisk(cwd, arg), bytes);
        };
        data.on('data', (c: Buffer) => {
          if (dropped) return;
          // One drop only: a file whose transfer began before it doesn't drop again.
          if (limit !== null && host.dropAfterBytes !== null && got + c.length >= limit) {
            if (host.dropOneConnection && !held.size) {
              got += c.length;
              chunks.push(c);
              held.add(data);
              data.pause();
              return;
            }
            chunks.push(c.subarray(0, limit - got));
            host.dropAfterBytes = null;
            dropped = true;
            const waited = [...held];
            held.clear();
            // What came before the drop is kept, as a server keeps a partly uploaded file.
            void store().then(() => {
              data.destroy();
              socket.destroy();
              raw.destroy();
              if (!host.dropOneConnection) outage();
              setTimeout(() => {
                for (const d of waited) d.resume();
              }, 200);
            });
            return;
          }
          got += c.length;
          chunks.push(c);
        });
        data.once('end', () => {
          if (dropped) return;
          const refusal = host.refuseStore?.(arg, Buffer.concat(chunks));
          if (refusal) return answer(refusal);
          void store().then(
            () => answer('226 Stored'),
            () => answer('553 Could not store')
          );
        });
        return;
      }
      if (cmd === 'MKD') {
        return fs.mkdir(onDisk(cwd, arg)).then(
          () => reply(`257 "${arg}" made`),
          () => reply('550 Could not make it')
        );
      }
      if (cmd === 'DELE') {
        const st = await fs.lstat(onDisk(cwd, arg)).catch(() => null);
        if (!st?.isFile()) return reply('550 No such file');
        await fs.unlink(onDisk(cwd, arg));
        return reply('250 Deleted');
      }
      if (cmd === 'RNFR') {
        const st = await fs.lstat(onDisk(cwd, arg)).catch(() => null);
        if (!st) return reply('550 No such file');
        renameFrom = arg;
        return reply('350 Ready for RNTO');
      }
      if (cmd === 'RNTO') {
        const from = renameFrom;
        renameFrom = null;
        if (!from) return reply('503 RNFR first');
        if (!host.renameOverwrites && (await fs.lstat(onDisk(cwd, arg)).catch(() => null))) return reply('553 File exists');
        if (host.failRenameTo === arg) {
          host.failRenameTo = null;
          return reply('550 Refused');
        }
        await fs.rename(onDisk(cwd, from), onDisk(cwd, arg));
        reply('250 Renamed');
        if (host.dropAfterRenames !== null && --host.dropAfterRenames <= 0) {
          host.dropAfterRenames = null;
          // The rename landed and its reply went out; nothing after it is answered, on any connection.
          if (host.dropOneConnection) cut();
          else outage();
        }
        return;
      }
      if (cmd === 'SIZE') {
        const st = await fs.stat(onDisk(cwd, arg)).catch(() => null);
        return st ? reply(`213 ${st.size}`) : reply('550 No such file');
      }
      reply('502 Not implemented');
    };

    const listen = (s: Socket) => {
      let buffered = '';
      s.on('data', (chunk: Buffer) => {
        buffered += chunk.toString('utf8');
        let i: number;
        while ((i = buffered.indexOf('\r\n')) >= 0) {
          const line = buffered.slice(0, i);
          buffered = buffered.slice(i + 2);
          queue = queue
            .then(() => handle(line))
            .then(
              () => {},
              () => void reply('451 Failed')
            );
        }
      });
    };
    listen(raw);
    reply(`220 ${opts.welcome ?? 'Test FTPS server'}`);
  });
  servers.add(control);
  await new Promise<void>((resolve) => control.listen(0, '127.0.0.1', resolve));
  host.port = (control.address() as AddressInfo).port;
  return host;
}
