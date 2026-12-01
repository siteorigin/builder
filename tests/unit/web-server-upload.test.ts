/**
 * Uploading a built site to the author's own web server (#2658), against local SFTP and FTPS servers: the first upload,
 * a changed one sending only what changed, resuming after a dropped connection, deletion limited to Builder's record,
 * the host key and certificate checks, and plain FTP refused.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DeployFile } from '../../src/main/hosting/provider';
import { PUBLISH_RECORD, uploadToWebServer, WebServerError, type WebServerProgress, type WebServerTarget, type WebServerUploadRequest } from '../../src/main/hosting/web-server';
import { connectWebServer } from '../../src/main/hosting/web-server-connect';
import { FTPS_HOST_AVAILABLE, startFtpsHost, type FtpsHost } from './ftps-test-server';
import { startSftpHost, type SftpHost } from './sftp-test-server';

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

function build(site: Record<string, string | Buffer>): DeployFile[] {
  return Object.entries(site)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([path, text]) => {
      const bytes = Buffer.from(text);
      return { path, size: bytes.length, sha1: createHash('sha1').update(bytes).digest('hex'), sha256: sha256(bytes), read: async () => bytes };
    });
}

type Host = (SftpHost | FtpsHost) & { protocol: 'sftp' | 'ftps' };

/** Each file the server was sent (as a temporary file, by the path it was for), its record left out. */
function sent(host: Host): string[] {
  const lines = host.protocol === 'sftp' ? (host as SftpHost).requests.filter((r) => r.startsWith('OPEN w ')) : (host as FtpsHost).commands.filter((c) => c.startsWith('STOR '));
  return lines
    .map((l) => l.replace(/^(OPEN w|STOR) \/?(public_html|site)\//, ''))
    .filter((p) => p !== `${PUBLISH_RECORD}.part`)
    .map((p) => p.replace(/(^|\/)\.([^/]+)\.[0-9a-f]{16}\.so-part$/, '$1$2'));
}

/** Bytes the server took in for the temporary files of `name` (a file's last path part), over every connection. */
function bytesFor(host: Host, name: string): number {
  const counts = host.protocol === 'sftp' ? (host as SftpHost).written : (host as FtpsHost).received;
  let total = 0;
  for (const [path, n] of counts) if (path.includes(`/.${name}.`)) total += n;
  return total;
}

/** Every file below `dir`, by relative path. */
function tree(dir: string, rel = ''): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...tree(dir, r));
    else out.push(r);
  }
  return out.sort();
}

const protocols = [
  { protocol: 'sftp' as const, start: async () => Object.assign(await startSftpHost(), { protocol: 'sftp' as const }) },
  ...(FTPS_HOST_AVAILABLE ? [{ protocol: 'ftps' as const, start: async () => Object.assign(await startFtpsHost(), { protocol: 'ftps' as const }) }] : [])
];

let hosts: Host[] = [];
afterEach(async () => {
  await Promise.all(hosts.map((h) => h.close()));
  hosts = [];
});

describe.each(protocols)('uploading a site over $protocol', ({ protocol, start }) => {
  const open = async () => {
    const host = (await start()) as Host;
    hosts.push(host);
    return host;
  };
  const targetOf = (host: Host, extra: Partial<WebServerTarget> = {}): WebServerTarget => ({
    protocol,
    host: '127.0.0.1',
    port: host.port,
    username: host.username,
    password: host.password,
    folder: 'public_html',
    trustedFingerprint: host.fingerprint,
    ...extra
  });
  const upload = (host: Host, files: DeployFile[], extra: Partial<WebServerUploadRequest> & { target?: Partial<WebServerTarget> } = {}) =>
    uploadToWebServer({ files, signal: new AbortController().signal, ...extra, target: targetOf(host, extra.target) }, connectWebServer);
  const failure = async (p: Promise<unknown>) => {
    const e = await p.then(
      () => null,
      (x: unknown) => x
    );
    expect(e).toBeInstanceOf(WebServerError);
    return e as WebServerError;
  };
  const served = (host: Host) => join(host.root, 'public_html');
  const record = (host: Host) => JSON.parse(readFileSync(join(served(host), PUBLISH_RECORD), 'utf8')) as { files: Record<string, { sha256: string }>; pending?: unknown };
  const v1 = { 'index.html': '<h1>Home</h1>', 'about/index.html': '<h1>About</h1>', 'assets/site.css': 'body{color:red}' };

  it('uploads a first site into a new folder, with its record, and leaves no temporary file', async () => {
    const host = await open();
    const progress: WebServerProgress[] = [];
    const result = await upload(host, build(v1), { onProgress: (p) => progress.push(p) });
    expect(result).toEqual({ uploaded: 3, unchanged: 0, deleted: 0, kept: [] });
    expect(tree(served(host))).toEqual([PUBLISH_RECORD, 'about/index.html', 'assets/site.css', 'index.html']);
    expect(readFileSync(join(served(host), 'about/index.html'), 'utf8')).toBe('<h1>About</h1>');
    expect(Object.keys(record(host).files).sort()).toEqual(['about/index.html', 'assets/site.css', 'index.html']);
    expect(record(host).pending).toBeUndefined();
    expect(progress.map((p) => p.step)).toEqual(expect.arrayContaining(['connect', 'folder', 'upload']));
    expect(progress.at(-1)).toEqual({ step: 'upload', done: 3, total: 3 });
  });

  it('sends only the files that changed, and nothing at all when nothing did', async () => {
    const host = await open();
    await upload(host, build(v1));
    const before = sent(host).length;
    const result = await upload(host, build({ ...v1, 'index.html': '<h1>Home, again</h1>' }));
    expect(result).toEqual({ uploaded: 1, unchanged: 2, deleted: 0, kept: [] });
    expect(sent(host).slice(before)).toEqual(['index.html']);
    expect(readFileSync(join(served(host), 'index.html'), 'utf8')).toBe('<h1>Home, again</h1>');

    const after = sent(host).length;
    expect(await upload(host, build({ ...v1, 'index.html': '<h1>Home, again</h1>' }))).toEqual({ uploaded: 0, unchanged: 3, deleted: 0, kept: [] });
    expect(sent(host).length).toBe(after);
  });

  it('keeps every old page whole and in place until all the new files are uploaded', async () => {
    const host = await open();
    await upload(host, build(v1));
    const seen: string[] = [];
    const files = build({ 'index.html': '<h1>Home v2</h1>', 'about/index.html': '<h1>About v2</h1>', 'assets/site.css': 'body{color:blue}' }).map((f) => ({
      ...f,
      read: async () => {
        seen.push(readFileSync(join(served(host), 'index.html'), 'utf8'));
        return f.read();
      }
    }));
    await upload(host, files);
    expect(seen).toEqual(['<h1>Home</h1>', '<h1>Home</h1>', '<h1>Home</h1>']);
    expect(readFileSync(join(served(host), 'index.html'), 'utf8')).toBe('<h1>Home v2</h1>');
  });

  it('sends a file again that has gone from the server or changed size there', async () => {
    const host = await open();
    await upload(host, build(v1));
    const before = sent(host).length;
    writeFileSync(join(served(host), 'index.html'), 'edited on the server');
    expect(await upload(host, build(v1))).toEqual({ uploaded: 1, unchanged: 2, deleted: 0, kept: [] });
    expect(sent(host).slice(before)).toEqual(['index.html']);
    expect(readFileSync(join(served(host), 'index.html'), 'utf8')).toBe('<h1>Home</h1>');
  });

  it('deletes only the files of its last publish that the build no longer has, never ones it did not upload', async () => {
    const host = await open();
    const others = ['.well-known/security.txt', 'cgi-bin/script.cgi', 'other-app/index.php', '.htaccess', 'about/notes.txt'];
    mkdirSync(served(host), { recursive: true });
    for (const p of others) {
      mkdirSync(join(served(host), p, '..'), { recursive: true });
      writeFileSync(join(served(host), p), `not Builder's: ${p}`);
    }
    await upload(host, build(v1));
    const { 'about/index.html': _gone, ...v2 } = v1;
    const result = await upload(host, build(v2));
    expect(result).toEqual({ uploaded: 0, unchanged: 2, deleted: 1, kept: [] });
    expect(existsSync(join(served(host), 'about/index.html'))).toBe(false);
    for (const p of others) expect(readFileSync(join(served(host), p), 'utf8')).toBe(`not Builder's: ${p}`);
    expect(Object.keys(record(host).files).sort()).toEqual(['assets/site.css', 'index.html']);
  });

  it('replaces a file through a rename on a server that will not rename over one', async () => {
    const host = await open();
    host.renameOverwrites = false;
    await upload(host, build(v1));
    await upload(host, build({ ...v1, 'index.html': '<h1>New home</h1>' }));
    expect(readFileSync(join(served(host), 'index.html'), 'utf8')).toBe('<h1>New home</h1>');
    expect(record(host).files['index.html'].sha256).toBe(sha256(Buffer.from('<h1>New home</h1>')));
    expect(tree(served(host)).filter((p) => p.includes('.so-') || p.includes('.json.'))).toEqual([]);
  });

  it('puts the old file back when the server refuses the new one in its place, and finishes on the next publish', async () => {
    const host = await open();
    host.renameOverwrites = false;
    await upload(host, build(v1));
    host.failRenameTo = protocol === 'sftp' ? '/public_html/index.html' : 'public_html/index.html';
    const e = await failure(upload(host, build({ ...v1, 'index.html': '<h1>New home</h1>' }), { reconnects: 0 }));
    expect(e.step).toBe('upload');
    expect(e.message).toContain('index.html');
    expect(readFileSync(join(served(host), 'index.html'), 'utf8')).toBe('<h1>Home</h1>');

    await upload(host, build({ ...v1, 'index.html': '<h1>New home</h1>' }));
    expect(readFileSync(join(served(host), 'index.html'), 'utf8')).toBe('<h1>New home</h1>');
    expect(tree(served(host))).toEqual([PUBLISH_RECORD, 'about/index.html', 'assets/site.css', 'index.html']);
  });

  it('picks a large file up where a dropped connection cut it, sending only the rest', async () => {
    const host = await open();
    const clip = Buffer.alloc(512 * 1024);
    for (let i = 0; i < clip.length; i++) clip[i] = (i * 31 + (i >> 9)) & 255;
    host.dropAfterBytes = 200 * 1024;
    expect(await upload(host, build({ ...v1, 'media/clip.mp4': clip }))).toEqual({ uploaded: 4, unchanged: 0, deleted: 0, kept: [] });
    expect(readFileSync(join(served(host), 'media/clip.mp4')).equals(clip)).toBe(true);
    // The 200 KiB that arrived before the drop were not sent again.
    expect(bytesFor(host, 'clip.mp4')).toBe(clip.length);
    if (protocol === 'ftps') expect((host as FtpsHost).commands.some((c) => c.startsWith('APPE '))).toBe(true);
  });

  it('leaves a file of its last publish that was changed on the server since, even at the same size', async () => {
    const host = await open();
    await upload(host, build(v1));
    writeFileSync(join(served(host), 'about/index.html'), '<h1>ABOUT</h1>');
    const { 'about/index.html': _gone, ...v2 } = v1;
    expect(await upload(host, build(v2))).toEqual({ uploaded: 0, unchanged: 2, deleted: 0, kept: ['about/index.html'] });
    expect(readFileSync(join(served(host), 'about/index.html'), 'utf8')).toBe('<h1>ABOUT</h1>');
    expect(Object.keys(record(host).files).sort()).toEqual(['assets/site.css', 'index.html']);
  });

  it('resumes after the connection drops with every file uploaded, sending none of them again', async () => {
    const host = await open();
    // The record is renamed into place before the files are uploaded, then again once they all are: the drop comes
    // right after the second, with every file waiting under its temporary name.
    host.dropAfterRenames = 2;
    const e = await failure(upload(host, build(v1), { reconnects: 0 }));
    expect(e.step).toBe('upload');
    // The record had just said the files were going into place, so the client can't tell that none had.
    expect(e.code).toBe('outcome-unknown');
    expect(sent(host).sort()).toEqual(['about/index.html', 'assets/site.css', 'index.html']);
    expect(existsSync(join(served(host), 'index.html'))).toBe(false);

    expect(await upload(host, build(v1))).toEqual({ uploaded: 3, unchanged: 0, deleted: 0, kept: [] });
    expect(sent(host).sort()).toEqual(['about/index.html', 'assets/site.css', 'index.html']);
    expect(tree(served(host))).toEqual([PUBLISH_RECORD, 'about/index.html', 'assets/site.css', 'index.html']);
  });

  it('reconnects by itself once when the connection drops, and still sends each file once', async () => {
    const host = await open();
    host.dropAfterRenames = 3;
    expect(await upload(host, build(v1))).toEqual({ uploaded: 3, unchanged: 0, deleted: 0, kept: [] });
    expect(sent(host).sort()).toEqual(['about/index.html', 'assets/site.css', 'index.html']);
    expect(record(host).pending).toBeUndefined();
  });

  it('keeps a file it put in place before the drop as its own, so a later build without it deletes it', async () => {
    const host = await open();
    // Dropped right after the first file (about/index.html) was put in place, before the record says so.
    host.dropAfterRenames = 3;
    const e = await failure(upload(host, build(v1), { reconnects: 0 }));
    expect(e.code).toBe('outcome-unknown');
    expect(existsSync(join(served(host), 'about/index.html'))).toBe(true);

    const { 'about/index.html': _gone, ...v2 } = v1;
    const result = await upload(host, build(v2));
    expect(result.deleted).toBe(1);
    expect(tree(served(host))).toEqual([PUBLISH_RECORD, 'assets/site.css', 'index.html']);
    // The two files still waiting were put in place without being sent again.
    expect(sent(host).sort()).toEqual(['about/index.html', 'assets/site.css', 'index.html']);
  });

  it('removes the temporary files of an interrupted upload whose build changed since', async () => {
    const host = await open();
    host.dropAfterRenames = 2;
    await failure(upload(host, build(v1), { reconnects: 0 }));
    await upload(host, build({ 'index.html': '<h1>Only a home page</h1>' }));
    expect(tree(served(host))).toEqual([PUBLISH_RECORD, 'index.html']);
    expect(record(host).pending).toBeUndefined();
  });

  it('is canceled before anything goes live, leaving the site as it was and the next publish able to finish', async () => {
    const host = await open();
    await upload(host, build(v1));
    const controller = new AbortController();
    const e = await failure(
      upload(host, build({ ...v1, 'index.html': 'v2 home', 'about/index.html': 'v2 about' }), {
        signal: controller.signal,
        onProgress: (p) => {
          if (p.step === 'upload' && p.done === 1) controller.abort();
        }
      })
    );
    expect(e.code).toBe('cancelled');
    expect(readFileSync(join(served(host), 'index.html'), 'utf8')).toBe('<h1>Home</h1>');
    expect(readFileSync(join(served(host), 'about/index.html'), 'utf8')).toBe('<h1>About</h1>');

    await upload(host, build({ ...v1, 'index.html': 'v2 home', 'about/index.html': 'v2 about' }));
    expect(readFileSync(join(served(host), 'index.html'), 'utf8')).toBe('v2 home');
    expect(tree(served(host)).filter((p) => p.includes('.so-part'))).toEqual([]);
  });

  it('refuses a wrong password at the authenticate step', async () => {
    const host = await open();
    const e = await failure(upload(host, build(v1), { target: { password: 'wrong' } }));
    expect(e.code).toBe('auth-rejected');
    expect(e.step).toBe('authenticate');
    expect(e.message).not.toContain('wrong');
  });

  it('names the folder step when the folder cannot be made', async () => {
    const host = await open();
    writeFileSync(join(host.root, 'taken'), 'a file');
    const e = await failure(upload(host, build(v1), { target: { folder: 'taken/site' } }));
    expect(e.step).toBe('folder');
  });

  it('changes nothing when the record in the folder cannot be read', async () => {
    const host = await open();
    mkdirSync(served(host), { recursive: true });
    writeFileSync(join(served(host), PUBLISH_RECORD), '{ not json');
    writeFileSync(join(served(host), 'index.html'), 'old');
    const e = await failure(upload(host, build(v1)));
    expect(e.step).toBe('folder');
    expect(readFileSync(join(served(host), 'index.html'), 'utf8')).toBe('old');
    expect(sent(host)).toEqual([]);
  });

  it('names the connect step when nothing answers', async () => {
    const free = createServer();
    await new Promise<void>((resolve) => free.listen(0, '127.0.0.1', resolve));
    const port = (free.address() as { port: number }).port;
    await new Promise<void>((resolve) => free.close(() => resolve()));
    const host = await open();
    const e = await failure(upload(host, build(v1), { target: { port } }));
    expect(e.step).toBe('connect');
  });
});

describe('the server identity', () => {
  it('asks the author to accept an SFTP host key on first use, then refuses a changed one', async () => {
    const host = Object.assign(await startSftpHost(), { protocol: 'sftp' as const });
    hosts.push(host);
    const target = (trustedFingerprint?: string): WebServerTarget => ({ protocol: 'sftp', host: '127.0.0.1', port: host.port, username: host.username, password: host.password, folder: 'site', trustedFingerprint });
    const run = (t: WebServerTarget) => uploadToWebServer({ target: t, files: build({ 'index.html': 'hi' }), signal: new AbortController().signal }, connectWebServer);

    const first = (await run(target()).catch((e: unknown) => e)) as WebServerError;
    expect(first.code).toBe('untrusted-server');
    expect(first.step).toBe('connect');
    expect(first.identity).toEqual({ kind: 'host-key', fingerprint: host.fingerprint, changed: false });
    expect(host.requests).toEqual([]);

    await run(target(first.identity!.fingerprint));
    expect(readFileSync(join(host.root, 'site/index.html'), 'utf8')).toBe('hi');

    const accepted = host.fingerprint;
    const now = await host.changeHostKey();
    const requests = host.requests.length;
    const changed = (await run(target(accepted)).catch((e: unknown) => e)) as WebServerError;
    expect(changed.code).toBe('untrusted-server');
    expect(changed.identity).toEqual({ kind: 'host-key', fingerprint: now, changed: true });
    expect(host.requests.length).toBe(requests);
  });

  it.skipIf(!FTPS_HOST_AVAILABLE)('asks the author to accept an FTPS certificate that does not verify, then refuses another one', async () => {
    const host = Object.assign(await startFtpsHost(), { protocol: 'ftps' as const });
    hosts.push(host);
    const target = (trustedFingerprint?: string): WebServerTarget => ({ protocol: 'ftps', host: '127.0.0.1', port: host.port, username: host.username, password: host.password, folder: 'site', trustedFingerprint });
    const run = (t: WebServerTarget) => uploadToWebServer({ target: t, files: build({ 'index.html': 'hi' }), signal: new AbortController().signal }, connectWebServer);
    const signedIn = () => host.commands.filter((c) => c.startsWith('USER') || c.startsWith('PASS'));

    const first = (await run(target()).catch((e: unknown) => e)) as WebServerError;
    expect(first.code).toBe('untrusted-server');
    expect(first.step).toBe('connect');
    expect(first.identity).toMatchObject({ kind: 'certificate', fingerprint: host.fingerprint, changed: false });
    expect(first.identity!.reason).toMatch(/SELF_SIGNED/);
    expect(signedIn()).toEqual([]);

    await run(target(first.identity!.fingerprint));
    expect(readFileSync(join(host.root, 'site/index.html'), 'utf8')).toBe('hi');

    const accepted = host.fingerprint;
    const now = host.changeCertificate();
    const before = signedIn().length;
    const changed = (await run(target(accepted)).catch((e: unknown) => e)) as WebServerError;
    expect(changed.code).toBe('untrusted-server');
    expect(changed.identity).toMatchObject({ kind: 'certificate', fingerprint: now, changed: true });
    expect(signedIn().length).toBe(before);
  });

  it.skipIf(!FTPS_HOST_AVAILABLE)('refuses a plain FTP server without sending the username or password', async () => {
    const host = Object.assign(await startFtpsHost(), { protocol: 'ftps' as const });
    hosts.push(host);
    host.plainOnly = true;
    const e = (await uploadToWebServer(
      { target: { protocol: 'ftps', host: '127.0.0.1', port: host.port, username: host.username, password: host.password, folder: 'site' }, files: build({ 'index.html': 'hi' }), signal: new AbortController().signal },
      connectWebServer
    ).catch((x: unknown) => x)) as WebServerError;
    expect(e).toBeInstanceOf(WebServerError);
    expect(e.code).toBe('unsupported-target');
    expect(e.step).toBe('connect');
    expect(host.commands.filter((c) => c.startsWith('USER') || c.startsWith('PASS'))).toEqual([]);
  });

  it.skipIf(!FTPS_HOST_AVAILABLE)('refuses an FTPS server that will not encrypt the files sent to it', async () => {
    const host = Object.assign(await startFtpsHost(), { protocol: 'ftps' as const });
    hosts.push(host);
    host.refuseProtP = true;
    const e = (await uploadToWebServer(
      { target: { protocol: 'ftps', host: '127.0.0.1', port: host.port, username: host.username, password: host.password, folder: 'site', trustedFingerprint: host.fingerprint }, files: build({ 'index.html': 'hi' }), signal: new AbortController().signal },
      connectWebServer
    ).catch((x: unknown) => x)) as WebServerError;
    expect(e.code).toBe('unsupported-target');
    expect(host.commands.some((c) => c.startsWith('STOR'))).toBe(false);
  });
});
