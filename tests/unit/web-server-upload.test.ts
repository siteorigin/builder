/**
 * Uploading a built site to the author's own web server (#2658), against local SFTP and FTPS servers: the first upload,
 * a changed one sending only what changed, resuming after a dropped connection, deletion limited to Builder's record,
 * the host key and certificate checks, and plain FTP refused.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Client } from 'basic-ftp';
import type { DeployFile } from '../../src/main/hosting/provider';
import {
  appFolderMissingMessage,
  ConnectionLost,
  ExistingSiteError,
  FolderRefused,
  inParallel,
  inspectWebServer,
  PUBLISH_RECORD,
  PUBLISH_RECORD_ASIDE,
  restartWebServerApp,
  testWebServer,
  uploadToWebServer,
  WebServerError,
  type RemoteEntry,
  type RemoteFolder,
  type WebServerProgress,
  type WebServerTarget,
  type WebServerUploadRequest
} from '../../src/main/hosting/web-server';
import { NODE_APP_RELEASE_FILE, NODE_APP_RESTART_FILE } from '@shared/web-server-app';
import { newRelease, readReleaseFile } from '../../src/main/hosting/web-server-release';
import { connectWebServer } from '../../src/main/hosting/web-server-connect';
import { ftpsFolder } from '../../src/main/hosting/web-server-ftps';
import { sftpParallel } from '../../src/main/hosting/web-server-sftp';
import { FTPS_HOST_AVAILABLE, startFtpsHost, type FtpsHost } from './ftps-test-server';
import { startSftpHost, type SftpHost } from './sftp-test-server';

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

function build(site: Record<string, string | Buffer>): DeployFile[] {
  return Object.entries(site)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([path, text]) => {
      const bytes = Buffer.from(text);
      return {
        path,
        size: bytes.length,
        sha1: createHash('sha1').update(bytes).digest('hex'),
        sha256: sha256(bytes),
        read: async () => bytes
      };
    });
}

type Host = (SftpHost | FtpsHost) & { protocol: 'sftp' | 'ftps' };

/** Each file the server was sent (as a temporary file, by the path it was for), its record left out. */
function sent(host: Host): string[] {
  const lines =
    host.protocol === 'sftp'
      ? (host as SftpHost).requests.filter((r) => r.startsWith('OPEN w '))
      : (host as FtpsHost).commands.filter((c) => c.startsWith('STOR '));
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

/** A site of `pages` pages, each in a folder of its own (as a blog's posts are), with a stylesheet. */
const blog = (pages: number, text = 'post') =>
  build(
    Object.fromEntries([
      ['assets/site.css', `body{} /* ${text} */`],
      ...Array.from({ length: pages }, (_, i) => [`blog/post-${i}/index.html`, `<h1>${text} ${i}</h1>`])
    ])
  );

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
  { server: 'SFTP', protocol: 'sftp' as const, start: async () => Object.assign(await startSftpHost(), { protocol: 'sftp' as const }) },
  ...(FTPS_HOST_AVAILABLE
    ? [
        {
          server: 'FTPS',
          protocol: 'ftps' as const,
          start: async () => Object.assign(await startFtpsHost(), { protocol: 'ftps' as const })
        },
        // As cPanel's FTP server answers (#3293): a folder that isn't there is listed as an empty one.
        {
          server: 'FTPS on Pure-FTPd',
          protocol: 'ftps' as const,
          start: async () => Object.assign(await startFtpsHost(), { protocol: 'ftps' as const, listsMissingAsEmpty: true })
        },
        {
          server: 'FTPS with only LIST',
          protocol: 'ftps' as const,
          start: async () => Object.assign(await startFtpsHost(), { protocol: 'ftps' as const, listsMissingAsEmpty: true, noMlsd: true })
        }
      ]
    : [])
];

let hosts: Host[] = [];
afterEach(async () => {
  await Promise.all(hosts.map((h) => h.close()));
  hosts = [];
});

describe.each(protocols)('uploading a site over $server', ({ protocol, start }) => {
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
  const upload = (
    host: Host,
    files: DeployFile[],
    extra: Omit<Partial<WebServerUploadRequest>, 'target'> & { target?: Partial<WebServerTarget> } = {}
  ) => uploadToWebServer({ files, signal: new AbortController().signal, ...extra, target: targetOf(host, extra.target) }, connectWebServer);
  const failure = async (p: Promise<unknown>) => {
    const e = await p.then(
      () => null,
      (x: unknown) => x
    );
    expect(e).toBeInstanceOf(WebServerError);
    return e as WebServerError;
  };
  const served = (host: Host) => join(host.root, 'public_html');
  const record = (host: Host) =>
    JSON.parse(readFileSync(join(served(host), PUBLISH_RECORD), 'utf8')) as {
      files: Record<string, { sha256: string }>;
      pending?: unknown;
    };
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
    expect(await upload(host, build({ ...v1, 'index.html': '<h1>Home, again</h1>' }))).toEqual({
      uploaded: 0,
      unchanged: 3,
      deleted: 0,
      kept: []
    });
    expect(sent(host).length).toBe(after);
  });

  it('keeps every old page whole and in place until all the new files are uploaded', async () => {
    const host = await open();
    await upload(host, build(v1));
    const seen: string[] = [];
    const files = build({
      'index.html': '<h1>Home v2</h1>',
      'about/index.html': '<h1>About v2</h1>',
      'assets/site.css': 'body{color:blue}'
    }).map((f) => ({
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

  it('sends a partly uploaded file again whole when what reached the server is not the start of it', async () => {
    const host = await open();
    const clip = Buffer.alloc(256 * 1024, 9);
    host.dropAfterBytes = 100 * 1024;
    await failure(upload(host, build({ 'media/clip.mp4': clip }), { reconnects: 0 }));
    const media = join(served(host), 'media');
    const part = readdirSync(media).find((n) => n.endsWith('.so-part'))!;
    const cut = readFileSync(join(media, part));
    expect(cut.length).toBe(100 * 1024);
    writeFileSync(join(media, part), Buffer.alloc(cut.length, 1));
    await upload(host, build({ 'media/clip.mp4': clip }));
    expect(readFileSync(join(media, 'clip.mp4')).equals(clip)).toBe(true);
    expect(bytesFor(host, 'clip.mp4')).toBe(cut.length + clip.length);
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
    // Dropped right after the first file was put in place, before the record says so. Files go in place several at a
    // time (#3290), so which one landed first is the server's to say.
    host.dropAfterRenames = 3;
    const e = await failure(upload(host, build(v1), { reconnects: 0 }));
    expect(e.code).toBe('outcome-unknown');
    const landed = Object.keys(v1).filter((p) => existsSync(join(served(host), p)));
    expect(landed).toHaveLength(1);

    const v2 = Object.fromEntries(Object.entries(v1).filter(([p]) => p !== landed[0]));
    const result = await upload(host, build(v2));
    expect(result.deleted).toBe(1);
    expect(tree(served(host))).toEqual([PUBLISH_RECORD, ...Object.keys(v2)].sort());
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

describe.runIf(FTPS_HOST_AVAILABLE)('a first publish into folders that aren’t there, over FTPS (#3293)', () => {
  it('makes each one, below a folder that is there and can’t be listed', async () => {
    const host = await startFtpsHost();
    hosts.push(Object.assign(host, { protocol: 'ftps' as const, listsMissingAsEmpty: true, unlistable: ['/account'] }));
    mkdirSync(join(host.root, 'account'));
    const target: WebServerTarget = {
      protocol: 'ftps',
      host: '127.0.0.1',
      port: host.port,
      username: host.username,
      password: host.password,
      folder: '/account/clients/site',
      trustedFingerprint: host.fingerprint
    };
    const result = await uploadToWebServer(
      { target, files: build({ 'index.html': '<h1>Home</h1>' }), signal: new AbortController().signal },
      connectWebServer
    );
    expect(result.uploaded).toBe(1);
    expect(readFileSync(join(host.root, 'account/clients/site/index.html'), 'utf8')).toBe('<h1>Home</h1>');
  });

  it('stops before it replaces a site in a folder that takes files and won’t list them', async () => {
    const host = await startFtpsHost();
    hosts.push(Object.assign(host, { protocol: 'ftps' as const, listsMissingAsEmpty: true, noMlsd: true, unlistable: ['/public_html'] }));
    mkdirSync(join(host.root, 'public_html'));
    writeFileSync(join(host.root, 'public_html/index.html'), 'old');
    const target: WebServerTarget = {
      protocol: 'ftps',
      host: '127.0.0.1',
      port: host.port,
      username: host.username,
      password: host.password,
      folder: 'public_html',
      trustedFingerprint: host.fingerprint
    };
    const publish = () =>
      uploadToWebServer(
        {
          target,
          files: build({ 'index.html': '<h1>Home</h1>' }),
          signal: new AbortController().signal,
          existingSite: { replace: false, backup: async () => {} }
        },
        connectWebServer
      );
    await expect(publish()).rejects.toThrow('takes files, but the server doesn’t list them');
    expect(readdirSync(join(host.root, 'public_html'))).toEqual(['index.html']);
    expect(readFileSync(join(host.root, 'public_html/index.html'), 'utf8')).toBe('old');
    // One that is empty and lists what it takes is published to.
    host.unlistable = [];
    rmSync(join(host.root, 'public_html/index.html'));
    expect((await publish()).uploaded).toBe(1);
    expect(readdirSync(join(host.root, 'public_html')).filter((n) => n.startsWith('siteorigin-write-test-'))).toEqual([]);
    // A test file a dropped connection left there goes with the next publish.
    writeFileSync(join(host.root, 'public_html/siteorigin-write-test-0123456789abcdef'), 'SiteOrigin Builder checked');
    // One with other bytes is not Builder's, whatever its name.
    writeFileSync(join(host.root, 'public_html/siteorigin-write-test-fedcba9876543210'), 'mine');
    await publish();
    expect(readdirSync(join(host.root, 'public_html')).sort()).toEqual([
      PUBLISH_RECORD,
      'index.html',
      'siteorigin-write-test-fedcba9876543210'
    ]);
  });
});

describe('the server identity', () => {
  it('asks the author to accept an SFTP host key on first use, then refuses a changed one', async () => {
    const host = Object.assign(await startSftpHost(), { protocol: 'sftp' as const });
    hosts.push(host);
    const target = (trustedFingerprint?: string): WebServerTarget => ({
      protocol: 'sftp',
      host: '127.0.0.1',
      port: host.port,
      username: host.username,
      password: host.password,
      folder: 'site',
      trustedFingerprint
    });
    const run = (t: WebServerTarget) =>
      uploadToWebServer({ target: t, files: build({ 'index.html': 'hi' }), signal: new AbortController().signal }, connectWebServer);

    const first = (await run(target()).catch((e: unknown) => e)) as WebServerError;
    expect(first.code).toBe('untrusted-server');
    expect(first.step).toBe('connect');
    expect(first.identity).toEqual({ kind: 'host-key', fingerprint: host.fingerprint, changed: false });
    expect(host.signIns).toEqual([]);
    expect(host.requests).toEqual([]);

    await run(target(first.identity!.fingerprint));
    expect(readFileSync(join(host.root, 'site/index.html'), 'utf8')).toBe('hi');

    const accepted = host.fingerprint;
    const now = await host.changeHostKey();
    const requests = host.requests.length;
    const signIns = host.signIns.length;
    const changed = (await run(target(accepted)).catch((e: unknown) => e)) as WebServerError;
    expect(changed.code).toBe('untrusted-server');
    expect(changed.identity).toEqual({ kind: 'host-key', fingerprint: now, changed: true });
    expect(host.requests.length).toBe(requests);
    expect(host.signIns.length).toBe(signIns);
  });

  it.skipIf(!FTPS_HOST_AVAILABLE)(
    'asks the author to accept an FTPS certificate that does not verify, then refuses another one',
    async () => {
      const host = Object.assign(await startFtpsHost(), { protocol: 'ftps' as const });
      hosts.push(host);
      const target = (trustedFingerprint?: string): WebServerTarget => ({
        protocol: 'ftps',
        host: '127.0.0.1',
        port: host.port,
        username: host.username,
        password: host.password,
        folder: 'site',
        trustedFingerprint
      });
      const run = (t: WebServerTarget) =>
        uploadToWebServer({ target: t, files: build({ 'index.html': 'hi' }), signal: new AbortController().signal }, connectWebServer);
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
    }
  );

  it.skipIf(!FTPS_HOST_AVAILABLE)('refuses a plain FTP server without sending the username or password', async () => {
    const host = Object.assign(await startFtpsHost(), { protocol: 'ftps' as const });
    hosts.push(host);
    host.plainOnly = true;
    const e = (await uploadToWebServer(
      {
        target: { protocol: 'ftps', host: '127.0.0.1', port: host.port, username: host.username, password: host.password, folder: 'site' },
        files: build({ 'index.html': 'hi' }),
        signal: new AbortController().signal
      },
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
      {
        target: {
          protocol: 'ftps',
          host: '127.0.0.1',
          port: host.port,
          username: host.username,
          password: host.password,
          folder: 'site',
          trustedFingerprint: host.fingerprint
        },
        files: build({ 'index.html': 'hi' }),
        signal: new AbortController().signal
      },
      connectWebServer
    ).catch((x: unknown) => x)) as WebServerError;
    expect(e.code).toBe('unsupported-target');
    expect(host.commands.some((c) => c.startsWith('STOR'))).toBe(false);
  });
});

/**
 * A folder on a server, in memory, for the cases a real server can't easily be made to show. With `far`, each request
 * waits a moment before it is answered, as a far server's do, so requests the upload sends together are seen together:
 * `peak` has the most under way at once, of each kind and in all. `far.parallel` is how many the folder says it takes.
 * `requests` has each request, as `kind path`.
 */
function memoryFolder(
  opts: {
    ignoreCase?: boolean;
    unreadable?: Set<string>;
    unlistable?: Set<string>;
    links?: Set<string>;
    noOverwrite?: boolean;
    noRenameInto?: Set<string>;
    far?: { parallel?: number };
  } = {}
) {
  const key = (p: string) => (opts.ignoreCase ? p.toLowerCase() : p);
  const files = new Map<string, { path: string; bytes: Buffer }>();
  const dirs = new Map<string, string>([['.', '.']]);
  const removed: string[] = [];
  const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '.');
  const underWay = new Map<string, number>();
  const peak = new Map<string, number>();
  const requests: string[] = [];
  /** Count a request of `kind` as under way while it waits its moment, on a far folder. */
  const roundTrip = async (kind: string, path: string) => {
    requests.push(`${kind} ${path}`);
    if (!opts.far) return;
    for (const k of [kind, 'all']) {
      underWay.set(k, (underWay.get(k) ?? 0) + 1);
      peak.set(k, Math.max(peak.get(k) ?? 0, underWay.get(k)!));
    }
    await new Promise((resolve) => setTimeout(resolve, 1));
    for (const k of [kind, 'all']) underWay.set(k, underWay.get(k)! - 1);
  };
  const timed = (folder: RemoteFolder): RemoteFolder => ({
    ...(opts.far?.parallel !== undefined ? { parallel: opts.far.parallel } : {}),
    list: async (dir) => (await roundTrip('list', dir), folder.list(dir)),
    read: async (path) => (await roundTrip('read', path), folder.read(path)),
    write: async (path, bytes) => (await roundTrip('write', path), folder.write(path, bytes)),
    append: async (path, bytes, offset) => (await roundTrip('append', path), folder.append(path, bytes, offset)),
    mkdir: async (path) => (await roundTrip('mkdir', path), folder.mkdir(path)),
    rename: async (from, to) => (await roundTrip('rename', to), folder.rename(from, to)),
    remove: async (path) => (await roundTrip('remove', path), folder.remove(path)),
    close: () => folder.close()
  });
  const remote: RemoteFolder = timed({
    async list(dir) {
      if (!dirs.has(key(dir)) || opts.unlistable?.has(dir)) return null;
      const out = new Map<string, RemoteEntry>();
      for (const f of files.values())
        if (key(parentOf(f.path)) === key(dir)) out.set(f.path.split('/').pop()!, { type: 'file', size: f.bytes.length });
      for (const d of dirs.values())
        if (d !== '.' && key(parentOf(d)) === key(dir))
          out.set(d.split('/').pop()!, { type: opts.links?.has(d) ? 'other' : 'dir', size: 0 });
      return out;
    },
    async read(path) {
      if (opts.unreadable?.has(path)) return null;
      return files.get(key(path))?.bytes ?? null;
    },
    async write(path, bytes) {
      files.set(key(path), { path, bytes });
    },
    async append(path, bytes) {
      const f = files.get(key(path))!;
      f.bytes = Buffer.concat([f.bytes, bytes]);
    },
    async mkdir(path) {
      dirs.set(key(path), path);
    },
    async rename(from, to) {
      const f = files.get(key(from));
      if (!f) throw new Error('no such file');
      if (opts.noRenameInto?.has(to)) throw new Error('not allowed');
      if (opts.noOverwrite && files.has(key(to))) throw new Error('exists');
      files.delete(key(from));
      files.set(key(to), { path: to, bytes: f.bytes });
    },
    async remove(path) {
      removed.push(path);
      files.delete(key(path));
    },
    close() {}
  });
  return {
    remote,
    files,
    dirs,
    removed,
    peak,
    requests,
    seed: (path: string, text: string) => files.set(key(path), { path, bytes: Buffer.from(text) })
  };
}

describe('the upload against a folder in memory', () => {
  const target: WebServerTarget = { protocol: 'sftp', host: 'example.test', username: 'u', password: 'p', folder: '.' };
  const run = (remote: RemoteFolder, files: DeployFile[]) =>
    uploadToWebServer({ target, files, signal: new AbortController().signal }, async () => remote);

  it('changes nothing when the record is listed but the server will not hand it over', async () => {
    const m = memoryFolder({ unreadable: new Set([PUBLISH_RECORD]) });
    await run(m.remote, build({ 'a.html': 'a' }));
    m.seed('a.html', 'edited');
    const e = (await run(m.remote, build({ 'b.html': 'b' })).catch((x: unknown) => x)) as WebServerError;
    expect(e).toBeInstanceOf(WebServerError);
    expect(e.step).toBe('folder');
    expect(m.files.has('b.html')).toBe(false);
  });

  it('does not delete a page renamed only in case on a server that ignores case', async () => {
    const m = memoryFolder({ ignoreCase: true });
    await run(m.remote, build({ 'About.html': 'about' }));
    const result = await run(m.remote, build({ 'about.html': 'about' }));
    expect(result.deleted).toBe(0);
    expect(m.files.get('about.html')?.bytes.toString()).toBe('about');
  });

  it('deletes the old spelling of a page renamed only in case on a server that heeds case', async () => {
    const m = memoryFolder();
    await run(m.remote, build({ 'About.html': 'about' }));
    const result = await run(m.remote, build({ 'about.html': 'about' }));
    expect(result.deleted).toBe(1);
    expect([...m.files.keys()].sort()).toEqual([PUBLISH_RECORD, 'about.html']);
  });

  it('tells a folder renamed only in case apart on servers that ignore or heed case', async () => {
    const insensitive = memoryFolder({ ignoreCase: true });
    await run(insensitive.remote, build({ 'Docs/index.html': 'guide' }));
    expect(await run(insensitive.remote, build({ 'docs/index.html': 'guide' }))).toMatchObject({ deleted: 0 });
    expect(insensitive.files.get('docs/index.html')?.bytes.toString()).toBe('guide');

    const sensitive = memoryFolder();
    await run(sensitive.remote, build({ 'Docs/index.html': 'guide' }));
    expect(await run(sensitive.remote, build({ 'docs/index.html': 'guide' }))).toMatchObject({ deleted: 1 });
    expect([...sensitive.files.keys()].sort()).toEqual([PUBLISH_RECORD, 'docs/index.html']);
  });

  it('writes the old page back when the server will rename it away but not back into its name', async () => {
    const m = memoryFolder({ noOverwrite: true });
    await run(m.remote, build({ 'index.html': 'old home' }));
    const refusing = memoryFolder({ noOverwrite: true, noRenameInto: new Set(['index.html']) });
    for (const [k, v] of m.files) refusing.files.set(k, v);
    const e = (await run(refusing.remote, build({ 'index.html': 'new home' })).catch((x: unknown) => x)) as WebServerError;
    expect(e.step).toBe('upload');
    expect(refusing.files.get('index.html')?.bytes.toString()).toBe('old home');
    expect([...refusing.files.keys()].filter((k) => k.includes('.so-old'))).toEqual([]);
  });

  it('keeps a file moved aside while the file in place is not yet the new one', async () => {
    const m = memoryFolder();
    await run(m.remote, build({ 'index.html': 'old home' }));
    const record = JSON.parse(m.files.get(PUBLISH_RECORD)!.bytes.toString());
    const temp = '.index.html.0123456789abcdef.so-part';
    record.pending = { phase: 'applying', puts: { 'index.html': { sha256: sha256(Buffer.from('new home')), size: 8, temp } } };
    m.seed(PUBLISH_RECORD, JSON.stringify(record));
    // Dropped while the old page was being written back: what is in place is cut short, and the copy aside is whole.
    m.seed('index.html', 'old h');
    m.seed('.index.html.0123456789abcdef.so-old', 'old home');
    await run(m.remote, build({ 'index.html': 'old home' }));
    expect(m.files.get('.index.html.0123456789abcdef.so-old')?.bytes.toString()).toBe('old home');
  });

  it('takes the record moved aside when the drop left no other, and refuses one it cannot read', async () => {
    const m = memoryFolder();
    await run(m.remote, build({ 'a.html': 'a', 'b.html': 'b' }));
    // Dropped after the record was moved aside and before its new one, half written, was renamed into place.
    m.files.set(PUBLISH_RECORD_ASIDE, { path: PUBLISH_RECORD_ASIDE, bytes: m.files.get(PUBLISH_RECORD)!.bytes });
    m.files.delete(PUBLISH_RECORD);
    m.seed(`${PUBLISH_RECORD}.part`, '{"version":1,"fi');
    expect(await run(m.remote, build({ 'b.html': 'b' }))).toMatchObject({ deleted: 1 });
    expect(m.files.has('a.html')).toBe(false);

    const n = memoryFolder({ unreadable: new Set([`${PUBLISH_RECORD}.part`]) });
    await run(n.remote, build({ 'a.html': 'a' }));
    n.files.set(`${PUBLISH_RECORD}.part`, { path: `${PUBLISH_RECORD}.part`, bytes: n.files.get(PUBLISH_RECORD)!.bytes });
    n.files.delete(PUBLISH_RECORD);
    const e = (await run(n.remote, build({ 'b.html': 'b' })).catch((x: unknown) => x)) as WebServerError;
    expect(e.step).toBe('folder');
    expect(n.files.has('b.html')).toBe(false);
  });

  it('uploads nothing through a folder that is a link', async () => {
    const m = memoryFolder({ links: new Set(['docs']) });
    m.dirs.set('docs', 'docs');
    const e = (await run(m.remote, build({ 'docs/guide.html': 'guide' })).catch((x: unknown) => x)) as WebServerError;
    expect(e).toBeInstanceOf(WebServerError);
    expect(e.step).toBe('upload');
    expect([...m.files.keys()].filter((k) => k.startsWith('docs/'))).toEqual([]);
  });

  it('does not delete through a folder that has become a link', async () => {
    const m = memoryFolder({ links: new Set(['docs']) });
    await run(m.remote, build({ 'docs/guide.html': 'guide', 'index.html': 'home' }));
    const result = await run(m.remote, build({ 'index.html': 'home' }));
    expect(result).toMatchObject({ deleted: 0, kept: ['docs/guide.html'] });
    expect(m.removed).not.toContain('docs/guide.html');
  });

  it('refuses a build that uses a name Builder keeps for itself anywhere in a path', async () => {
    const m = memoryFolder();
    for (const path of [`${PUBLISH_RECORD}.part/page.html`, 'about/.index.html.0123456789abcdef.so-part', PUBLISH_RECORD]) {
      const e = (await run(m.remote, build({ [path]: 'x' })).catch((x: unknown) => x)) as WebServerError;
      expect(e.code).toBe('invalid');
    }
  });

  it('uploads a file named __proto__ like any other', async () => {
    const m = memoryFolder();
    expect(
      await run(
        m.remote,
        build(
          Object.fromEntries([
            ['__proto__', 'odd but fine'],
            ['index.html', 'home']
          ])
        )
      )
    ).toMatchObject({ uploaded: 2 });
    expect(m.files.get('__proto__')?.bytes.toString()).toBe('odd but fine');
  });

  it('claims a file left in place by a dropped upload only when it has the new bytes', async () => {
    const m = memoryFolder();
    await run(m.remote, build({ 'a.html': 'aaaa', 'b.html': 'bbbb' }));
    // An earlier attempt said a.html was going into place, but its temporary file was swept away before it moved.
    const record = JSON.parse(m.files.get(PUBLISH_RECORD)!.bytes.toString());
    record.pending = {
      phase: 'applying',
      puts: { 'a.html': { sha256: sha256(Buffer.from('AAAA')), size: 4, temp: '.a.html.0123456789abcdef.so-part' } }
    };
    m.seed(PUBLISH_RECORD, JSON.stringify(record));
    const result = await run(m.remote, build({ 'b.html': 'bbbb' }));
    expect(result.deleted).toBe(1);
    expect(m.files.has('a.html')).toBe(false);
  });

  it('sends files and puts them in place several at a time on a far server, never more than it takes (#3290)', async () => {
    const m = memoryFolder({ far: { parallel: 6 } });
    const files = blog(30);
    expect(await run(m.remote, files)).toEqual({ uploaded: 31, unchanged: 0, deleted: 0, kept: [] });
    for (const f of files) expect(m.files.get(f.path)?.bytes.equals(await f.read())).toBe(true);
    expect([...m.files.keys()].filter((k) => k.includes('.so-'))).toEqual([]);
    const record = JSON.parse(m.files.get(PUBLISH_RECORD)!.bytes.toString());
    expect(Object.keys(record.files).sort()).toEqual(files.map((f) => f.path).sort());
    expect(record.pending).toBeUndefined();
    // Each kind of request the upload makes per file or folder is sent several at a time, and never more than 6 at once.
    for (const kind of ['mkdir', 'write', 'rename']) expect(m.peak.get(kind), kind).toBeGreaterThan(1);
    expect(m.peak.get('all')).toBeLessThanOrEqual(6);
    // The target folder is listed once, and no folder it doesn't have; each folder is made once, before its files.
    expect(m.requests.filter((r) => r.startsWith('list '))).toEqual(['list .']);
    const made = m.requests.filter((r) => r.startsWith('mkdir ')).map((r) => r.slice(6));
    expect(made.sort()).toEqual(['assets', 'blog', ...Array.from({ length: 30 }, (_, i) => `blog/post-${i}`)].sort());
    for (const dir of made)
      expect(m.requests.indexOf(`mkdir ${dir}`)).toBeLessThan(m.requests.findIndex((r) => r.startsWith(`write ${dir}/`)));
  });

  it('reads the folders of an earlier publish several at a time, and changes them so (#3290)', async () => {
    const m = memoryFolder({ far: { parallel: 6 } });
    await run(m.remote, blog(20));
    m.peak.clear();
    expect(await run(m.remote, blog(20, 'edited'))).toEqual({ uploaded: 21, unchanged: 0, deleted: 0, kept: [] });
    for (const kind of ['list', 'write', 'rename']) expect(m.peak.get(kind), kind).toBeGreaterThan(1);
    expect(m.peak.get('all')).toBeLessThanOrEqual(6);
    expect(m.files.get('blog/post-3/index.html')?.bytes.toString()).toBe('<h1>edited 3</h1>');
  });

  it('sends two files whose names differ only in case one after the other (#3290)', async () => {
    const m = memoryFolder({ far: { parallel: 6 } });
    let written: string[] | null = null;
    const files = build({ 'About.html': 'upper', 'about.html': 'lower', 'index.html': 'home' }).map((f) => ({
      ...f,
      read: async () => {
        // On a server that ignores case the two temporary files are one: the first is whole before the second is read.
        if (f.path === 'about.html')
          written = [...m.files.values()]
            .filter((v) => /^\.About\.html\.[0-9a-f]{16}\.so-part$/.test(v.path))
            .map((v) => v.bytes.toString());
        return f.read();
      }
    }));
    // Nor are they put in place together.
    let placing = 0;
    let most = 0;
    const remote: RemoteFolder = {
      ...m.remote,
      rename: async (from, to) => {
        const mine = to.toLowerCase() === 'about.html';
        if (mine) most = Math.max(most, ++placing);
        try {
          return await m.remote.rename(from, to);
        } finally {
          if (mine) placing--;
        }
      }
    };
    expect(await run(remote, files)).toMatchObject({ uploaded: 3 });
    expect(written).toEqual(['upper']);
    expect(most).toBe(1);
    expect(m.files.get('about.html')?.bytes.toString()).toBe('lower');
    expect(m.files.get('About.html')?.bytes.toString()).toBe('upper');
  });

  it('deletes the files a build no longer has several at a time on a far server, as many as it takes (#3290)', async () => {
    const m = memoryFolder({ far: { parallel: 3 } });
    await run(m.remote, blog(20));
    m.peak.clear();
    expect(await run(m.remote, build({ 'index.html': 'home' }))).toEqual({ uploaded: 1, unchanged: 0, deleted: 21, kept: [] });
    expect([...m.files.keys()].sort()).toEqual([PUBLISH_RECORD, 'index.html']);
    expect(m.peak.get('remove')).toBe(3);
    expect(m.peak.get('all')).toBe(3);
  });

  it('deletes a file of its last publish below a folder the server will not list (#3290)', async () => {
    const unlistable = new Set<string>();
    const m = memoryFolder({ far: { parallel: 6 }, unlistable });
    await run(m.remote, build({ 'index.html': 'home', 'private/docs/a.html': 'a' }));
    // The folder above can't be listed, but the one the file is in can: what the first can't show is asked of the second.
    unlistable.add('private');
    expect(await run(m.remote, build({ 'index.html': 'home' }))).toMatchObject({ deleted: 1, kept: [] });
    expect(m.files.has('private/docs/a.html')).toBe(false);
  });

  it('puts no more of a group of same-case files in place once another file was refused (#3290)', async () => {
    const m = memoryFolder({ far: { parallel: 2 }, noRenameInto: new Set(['B.html']) });
    let refused!: () => void;
    const refusal = new Promise<void>((resolve) => (refused = resolve));
    const renamed: string[] = [];
    const remote: RemoteFolder = {
      ...m.remote,
      rename: async (from, to) => {
        // A.html goes in place only once B.html has been refused, beside it.
        if (to === 'A.html') await refusal;
        try {
          await m.remote.rename(from, to);
          renamed.push(to);
        } catch (e) {
          if (to === 'B.html') setTimeout(refused, 5);
          throw e;
        }
      }
    };
    const e = (await run(remote, build({ 'A.html': 'A', 'B.html': 'B', 'a.html': 'a' })).catch((x: unknown) => x)) as WebServerError;
    expect(e).toBeInstanceOf(WebServerError);
    expect(e.message).toContain('B.html');
    expect(renamed).toContain('A.html');
    expect(renamed).not.toContain('a.html');
  });

  it('can be canceled while files go into place several at a time, and the next publish finishes (#3290)', async () => {
    const m = memoryFolder({ far: { parallel: 6 } });
    await run(m.remote, blog(12));
    const controller = new AbortController();
    const rename = m.remote.rename;
    let closed = 0;
    let closedOnAbort = 0;
    let startedAfter = 0;
    const canceling: RemoteFolder = {
      ...m.remote,
      rename: async (from, to) => {
        if (controller.signal.aborted) startedAfter++;
        // Called off as the third page goes into place, with others under way beside it.
        if (to.startsWith('blog/post-2/')) {
          controller.abort();
          closedOnAbort = closed;
        }
        return rename(from, to);
      },
      close: () => void closed++
    };
    const e = (await uploadToWebServer({ target, files: blog(12, 'edited'), signal: controller.signal }, async () => canceling).catch(
      (x: unknown) => x
    )) as WebServerError;
    expect(e.code).toBe('outcome-unknown');
    // The connection is closed at once, and nothing more is put in place after it.
    expect(closedOnAbort).toBeGreaterThan(0);
    expect(startedAfter).toBe(0);
    const before = m.requests.length;
    const result = await run(m.remote, blog(12, 'edited'));
    // Those already in place are found so by their bytes; the rest go in place without being sent again.
    expect(result).toMatchObject({ deleted: 0, kept: [] });
    expect(result.uploaded + result.unchanged).toBe(13);
    expect(result.unchanged).toBeGreaterThan(0);
    expect(m.requests.slice(before).filter((r) => r.startsWith('write ') && !r.includes(PUBLISH_RECORD))).toEqual([]);
    for (const f of blog(12, 'edited')) expect(m.files.get(f.path)?.bytes.equals(await f.read())).toBe(true);
    expect([...m.files.keys()].filter((k) => k.includes('.so-'))).toEqual([]);
    expect(JSON.parse(m.files.get(PUBLISH_RECORD)!.bytes.toString()).pending).toBeUndefined();
  });

  it('sends one request at a time to a server that does not say it takes more', async () => {
    const m = memoryFolder({ far: {} });
    await run(m.remote, blog(10));
    await run(m.remote, blog(4, 'edited'));
    expect(m.peak.get('all')).toBe(1);
  });
});

describe('sending several files at a time (#3290)', () => {
  const targetOf = (host: SftpHost | FtpsHost, protocol: 'sftp' | 'ftps'): WebServerTarget => ({
    protocol,
    host: '127.0.0.1',
    port: host.port,
    username: host.username,
    password: host.password,
    folder: 'site',
    trustedFingerprint: host.fingerprint
  });
  const publish = (host: SftpHost | FtpsHost, protocol: 'sftp' | 'ftps', files: DeployFile[]) =>
    uploadToWebServer({ target: targetOf(host, protocol), files, signal: new AbortController().signal }, connectWebServer);
  const intact = async (host: SftpHost | FtpsHost, files: DeployFile[]) => {
    for (const f of files) expect(readFileSync(join(host.root, 'site', f.path)).equals(await f.read()), f.path).toBe(true);
    expect(tree(join(host.root, 'site')).filter((p) => p.includes('.so-'))).toEqual([]);
  };
  const clip = () => {
    const bytes = Buffer.alloc(600 * 1024);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 7 + (i >> 11)) & 255;
    return bytes;
  };

  it('keeps several files under way at once over one SFTP connection, below the handles it takes', async () => {
    const host = Object.assign(await startSftpHost(), { protocol: 'sftp' as const });
    hosts.push(host);
    const files = blog(24);
    expect(await publish(host, 'sftp', files)).toMatchObject({ uploaded: 25 });
    await intact(host, files);
    expect(host.signIns).toEqual(['password']);
    for (const kind of ['OPEN', 'RENAME']) expect(host.waiting.get(kind), kind).toBeGreaterThan(1);
    // Each file being sent holds one handle, closed once it is written: never more than 16 open at once.
    expect(host.peakHandles).toBeGreaterThan(1);
    expect(host.peakHandles).toBeLessThanOrEqual(16);
  });

  it('cuts a file back to its whole part when a piece of it is refused over SFTP, and the next publish finishes it', async () => {
    const host = Object.assign(await startSftpHost(), { protocol: 'sftp' as const });
    hosts.push(host);
    const bytes = clip();
    const files = build({ 'media/clip.mp4': bytes });
    const media = join(host.root, 'site', 'media');
    const part = () =>
      join(
        media,
        readdirSync(media).find((n) => n.endsWith('.so-part'))!
      );
    const piece = 31 * 1024;
    // The fourth piece is refused while the pieces after it, already sent, are written.
    host.failWriteAt = { name: 'clip.mp4', offset: 3 * piece };
    const e = (await publish(host, 'sftp', files).catch((x: unknown) => x)) as WebServerError;
    expect(e).toBeInstanceOf(WebServerError);
    expect(e.step).toBe('upload');
    // Never its full size with a gap in it: only the three pieces before the refused one, as sent.
    expect(readFileSync(part()).equals(bytes.subarray(0, 3 * piece))).toBe(true);

    // Picked up there, the third piece of the rest is refused: cut back at its place in the file, after which the
    // file is sent whole.
    host.failWriteAt = { name: 'clip.mp4', offset: 5 * piece };
    await publish(host, 'sftp', files);
    const writes = host.requests
      .filter((r) => /^(OPEN|TRUNCATE) /.test(r) && r.includes('/.clip.mp4.'))
      .map((r) => r.split(' ').slice(0, 2).join(' '));
    expect(writes).toEqual(['OPEN w', `TRUNCATE ${3 * piece}`, 'OPEN r', 'OPEN r+', `TRUNCATE ${5 * piece}`, 'OPEN w']);
    await intact(host, files);
  });

  it('reconnects when the SFTP server ends the channel without closing it, rather than waiting on it', async () => {
    const host = Object.assign(await startSftpHost(), { protocol: 'sftp' as const });
    hosts.push(host);
    const files = build({ 'media/clip.mp4': clip(), 'index.html': 'home' });
    host.endChannelAfterBytes = 200 * 1024;
    expect(await publish(host, 'sftp', files)).toMatchObject({ uploaded: 2 });
    await intact(host, files);
    expect(host.signIns).toEqual(['password', 'password']);
  }, 15_000);

  it('reconnects when the SFTP connection drops while a refused file is cut back, and finishes', async () => {
    const host = Object.assign(await startSftpHost(), { protocol: 'sftp' as const });
    hosts.push(host);
    const files = build({ 'media/clip.mp4': clip(), 'index.html': 'home' });
    host.failWriteAt = { name: 'clip.mp4', offset: 3 * 31 * 1024 };
    host.dropOnTruncate = true;
    // The drop, not the refusal before it, is what the upload hears: it reconnects and sends the file again.
    expect(await publish(host, 'sftp', files)).toMatchObject({ uploaded: 2 });
    await intact(host, files);
    expect(host.signIns).toEqual(['password', 'password']);
  });

  it('starts no request on an FTPS connection handed over just as another is found gone', async () => {
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
    const sent: string[] = [];
    const done: string[] = [];
    const fake = (name: string) => {
      const c = {
        closed: false,
        close: () => void (c.closed = true),
        send: async (command: string) => {
          sent.push(`${name} ${command}`);
          await tick();
          done.push(name);
          return { code: 257, message: 'made' };
        }
      };
      return c;
    };
    const clients = { a: fake('a'), b: fake('b') };
    const folder = ftpsFolder(clients.a as unknown as Client, [], async () => clients.b as unknown as Client);
    // Both connections opened and idle again, the one done last handed over first.
    await Promise.all([folder.mkdir('one'), folder.mkdir('two')]);
    expect([...done].sort()).toEqual(['a', 'b']);
    clients[done[0] as 'a' | 'b'].closed = true;
    sent.length = 0;
    // The first request is handed the open connection; the second finds the other gone before the first can start.
    const results = await Promise.allSettled([folder.mkdir('three'), folder.mkdir('four')]);
    for (const r of results) expect(r.status === 'rejected' && r.reason).toBeInstanceOf(ConnectionLost);
    expect(sent).toEqual([]);
    expect(clients.a.closed && clients.b.closed).toBe(true);
  });

  it('fails a file whose close the SFTP server refuses, naming it', async () => {
    const host = Object.assign(await startSftpHost(), { protocol: 'sftp' as const });
    hosts.push(host);
    host.failCloseOf = 'site.css';
    const e = (await publish(host, 'sftp', blog(3)).catch((x: unknown) => x)) as WebServerError;
    expect(e).toBeInstanceOf(WebServerError);
    expect(e.step).toBe('upload');
    expect(e.message).toContain('assets/site.css');
  });

  it('sends the pieces of a large file together over SFTP, a few at a time', async () => {
    const host = Object.assign(await startSftpHost(), { protocol: 'sftp' as const });
    hosts.push(host);
    const files = build({ 'media/clip.mp4': clip() });
    await publish(host, 'sftp', files);
    await intact(host, files);
    expect(host.waiting.get('WRITE')).toBeGreaterThan(1);
    expect(host.waiting.get('WRITE')).toBeLessThanOrEqual(8);
  });

  it('keeps below half the open handles an SFTP server says it takes', () => {
    expect(sftpParallel(undefined)).toBe(16);
    expect(sftpParallel(Infinity)).toBe(16);
    expect(sftpParallel(100)).toBe(16);
    expect(sftpParallel(10)).toBe(5);
    expect(sftpParallel(1)).toBe(1);
  });

  it.skipIf(!FTPS_HOST_AVAILABLE)('sends several files at once over a few FTPS connections, never more than four', async () => {
    const host = Object.assign(await startFtpsHost(), { protocol: 'ftps' as const });
    hosts.push(host);
    // Files this small finish in well under a millisecond: the server holds each answer for another to begin, so two
    // overlap whenever the client sends them at once, on a fast machine or a slow one.
    host.overlapWaitMs = 500;
    const files = build({ ...Object.fromEntries(blog(24).map((f) => [f.path, `${f.path} `.repeat(40)])), 'media/clip.mp4': clip() });
    expect(await publish(host, 'ftps', files)).toMatchObject({ uploaded: 26 });
    await intact(host, files);
    expect(host.signIns).toBeGreaterThan(1);
    expect(host.signIns).toBeLessThanOrEqual(4);
    expect(host.peakTransfers).toBeGreaterThan(1);
  });

  it.skipIf(!FTPS_HOST_AVAILABLE)('finishes over the FTPS connections it has when the server turns more away', async () => {
    const host = Object.assign(await startFtpsHost(), { protocol: 'ftps' as const });
    hosts.push(host);
    host.maxConnections = 2;
    const files = blog(16);
    expect(await publish(host, 'ftps', files)).toMatchObject({ uploaded: 17 });
    await intact(host, files);
    expect(host.signIns).toBe(2);
    // Turned away once, it asks for no more.
    expect(host.turnedAway).toBe(1);
  });

  it.skipIf(!FTPS_HOST_AVAILABLE)(
    'finishes the files under way on its other FTPS connections when one drops, and picks the cut one up where it stopped',
    async () => {
      const host = Object.assign(await startFtpsHost(), { protocol: 'ftps' as const });
      hosts.push(host);
      // One connection drops part way through a clip while another is receiving one too.
      host.dropOneConnection = true;
      host.dropAfterBytes = 200 * 1024;
      const clips = Object.fromEntries(['a', 'b', 'c', 'd'].map((n, i) => [`media/${n}.mp4`, clip().map((b) => b ^ i)]));
      const files = build({ ...clips, 'index.html': 'home' });
      expect(await publish(host, 'ftps', files)).toMatchObject({ uploaded: 5 });
      await intact(host, files);
      // Only the clip the drop cut is picked up where it stopped: every other went on to the end on its own connection.
      expect(host.commands.filter((c) => c.startsWith('APPE '))).toHaveLength(1);
      const sends = sent(host);
      expect(new Set(sends).size).toBe(sends.length);
      for (const n of ['a', 'b', 'c', 'd']) expect(bytesFor(host, `${n}.mp4`), n).toBe(600 * 1024);
    }
  );
});

describe('inParallel (#3290)', () => {
  /** A task the test settles by hand. */
  const gate = () => {
    let open!: () => void;
    let shut!: (e: Error) => void;
    const done = new Promise<void>((resolve, reject) => ((open = resolve), (shut = reject)));
    return { done, open, shut };
  };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('runs at most `limit` at once and gives the results in order', async () => {
    const gates = Array.from({ length: 5 }, gate);
    const started: number[] = [];
    const all = inParallel([0, 1, 2, 3, 4], 2, async (i) => {
      started.push(i);
      await gates[i].done;
      return i * 10;
    });
    await tick();
    expect(started).toEqual([0, 1]);
    gates[1].open();
    await tick();
    expect(started).toEqual([0, 1, 2]);
    for (const g of gates) g.open();
    expect(await all).toEqual([0, 10, 20, 30, 40]);
  });

  it('holds no more weight under way than its budget, and runs one item over it alone', async () => {
    const gates = Array.from({ length: 5 }, gate);
    const started: number[] = [];
    const weights = [10, 10, 10, 50, 10];
    const all = inParallel(
      [0, 1, 2, 3, 4],
      8,
      async (i) => {
        started.push(i);
        await gates[i].done;
      },
      { weight: (i) => weights[i], max: 25 }
    );
    await tick();
    // Two of 10 fit in 25; a third waits for one of them.
    expect(started).toEqual([0, 1]);
    gates[0].open();
    await tick();
    expect(started).toEqual([0, 1, 2]);
    gates[1].open();
    await tick();
    // The 50 waits for every other to finish, and nothing starts beside it.
    expect(started).toEqual([0, 1, 2]);
    gates[2].open();
    await tick();
    expect(started).toEqual([0, 1, 2, 3]);
    gates[3].open();
    await tick();
    expect(started).toEqual([0, 1, 2, 3, 4]);
    gates[4].open();
    await all;
  });

  it('starts nothing more after a failure, and throws the first once those under way have settled', async () => {
    const gates = Array.from({ length: 4 }, gate);
    const started: number[] = [];
    let settled = false;
    const all = inParallel([0, 1, 2, 3], 2, async (i) => {
      started.push(i);
      await gates[i].done;
    }).catch((e: unknown) => ((settled = true), e));
    await tick();
    // The second item fails first: its failure is the one thrown.
    gates[1].shut(new Error('first'));
    await tick();
    expect(settled).toBe(false);
    gates[0].shut(new Error('second'));
    expect(((await all) as Error).message).toBe('first');
    expect(started).toEqual([0, 1]);
  });

  it('throws a lost connection in place of another failure, so the upload reconnects', async () => {
    const gates = Array.from({ length: 2 }, gate);
    const all = inParallel([0, 1], 2, (i) => gates[i].done).catch((e: unknown) => e);
    await tick();
    gates[0].shut(new Error('refused'));
    await tick();
    gates[1].shut(new ConnectionLost('the connection was closed'));
    expect(await all).toBeInstanceOf(ConnectionLost);
  });

  it('starts nothing more after an item throws before it is awaited, and throws that', async () => {
    const started: number[] = [];
    const e = await inParallel([0, 1, 2], 2, (i) => {
      started.push(i);
      if (i === 0) throw new Error('at once');
      return tick();
    }).catch((x: unknown) => x);
    expect((e as Error).message).toBe('at once');
    expect(started).toEqual([0]);
  });

  it('runs nothing for no items, and one at a time for a limit below one', async () => {
    expect(await inParallel([], 4, async () => 1)).toEqual([]);
    let underWay = 0;
    let peak = 0;
    expect(
      await inParallel([1, 2, 3], 0, async (n) => {
        peak = Math.max(peak, ++underWay);
        await tick();
        underWay--;
        return n;
      })
    ).toEqual([1, 2, 3]);
    expect(peak).toBe(1);
  });
});

/**
 * A full site's build going to a Node.js app already set up in cPanel's Setup Node.js App (#3339): into the app's folder
 * as any upload goes, never making that folder, then the app asked to restart by its restart file, once Builder's
 * record of the files is final. What cPanel keeps in the folder is left alone.
 */
describe('a Node.js app’s folder', () => {
  const APP = 'apps/books';
  const target: WebServerTarget = { protocol: 'sftp', host: 'example.test', username: 'books', password: 'p', folder: APP };
  /** adapter-node's build as an app's folder (node-server-layout.ts), with the page's text. */
  const appBuild = (home = 'Home') =>
    build({
      'app.cjs': "import('./index.js');\n",
      'package.json': '{"type":"module"}\n',
      'index.js': 'export {};\n',
      'server/index.js': 'export {};\n',
      'client/_app/app.js': 'start();\n',
      'prerendered/index.html': `<h1>${home}</h1>`
    });
  /** A folder in memory with the app's folder made, as cPanel makes it with the app. */
  const appFolder = () => {
    const m = memoryFolder();
    m.dirs.set('apps', 'apps');
    m.dirs.set(APP, APP);
    return m;
  };
  const backups: Array<Array<{ path: string; bytes: Buffer }>> = [];
  const send = (remote: RemoteFolder | (() => RemoteFolder), files: DeployFile[], extra: Partial<WebServerUploadRequest> = {}) =>
    uploadToWebServer(
      {
        target,
        files,
        signal: new AbortController().signal,
        app: true,
        existingSite: { owner: 'project-1', replace: false, backup: async (kept) => void backups.push(kept) },
        ...extra
      },
      async () => (typeof remote === 'function' ? remote() : remote)
    );
  const at = (path: string) => `${APP}/${path}`;
  const restartFile = at(NODE_APP_RESTART_FILE);
  afterEach(() => void backups.splice(0));

  it('puts the build in the app’s folder, then asks the app to restart, after its record is final', async () => {
    const m = appFolder();
    // Builder's record as it is when the restart file is written: every file of the build, and no upload under way.
    let recordAtRestart: { files: Record<string, unknown>; pending?: unknown } | null = null;
    await send(
      {
        ...m.remote,
        write: async (path, bytes) => (
          path === restartFile && (recordAtRestart = JSON.parse(m.files.get(at(PUBLISH_RECORD))!.bytes.toString())),
          m.remote.write(path, bytes)
        )
      },
      appBuild()
    );
    expect(Object.keys(recordAtRestart!.files).sort()).toEqual(
      appBuild()
        .map((f) => f.path)
        .sort()
    );
    expect(recordAtRestart!.pending).toBeUndefined();
    expect([...m.files.keys()].filter((k) => k.startsWith(`${APP}/`) && !k.includes(PUBLISH_RECORD)).sort()).toEqual(
      [
        at('app.cjs'),
        at('client/_app/app.js'),
        at('index.js'),
        at('package.json'),
        at('prerendered/index.html'),
        at('server/index.js'),
        restartFile
      ].sort()
    );
    // tmp/ is made for it, and the restart file written last of all: after every file is in place and the record says so.
    const restart = m.requests.indexOf(`write ${restartFile}`);
    expect(m.requests.indexOf(`mkdir ${at('tmp')}`)).toBeGreaterThan(-1);
    expect(restart).toBe(m.requests.length - 1);
    expect(m.requests.lastIndexOf(`rename ${at(PUBLISH_RECORD)}`)).toBeLessThan(restart);
    expect(m.requests.findLastIndex((r) => r.startsWith('rename ') && !r.endsWith(PUBLISH_RECORD))).toBeLessThan(restart);
    // Never Builder's: its record lists the build alone.
    expect(Object.keys(JSON.parse(m.files.get(at(PUBLISH_RECORD))!.bytes.toString()).files)).not.toContain(NODE_APP_RESTART_FILE);
  });

  it('asks the app to restart on a publish that changed nothing, in the tmp folder already there', async () => {
    const m = appFolder();
    await send(m.remote, appBuild());
    const first = m.files.get(restartFile)!.bytes.toString();
    m.requests.splice(0);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await send(m.remote, appBuild())).toMatchObject({ uploaded: 0, deleted: 0 });
    expect(m.requests.filter((r) => /^(write|mkdir|rename|remove) /.test(r))).toEqual([`write ${restartFile}`]);
    expect(m.files.get(restartFile)!.bytes.toString()).not.toBe(first);
  });

  it('names the publish’s release in the app’s folder once its record is final, just before the restart, with the key the folder keeps (#3340)', async () => {
    const m = appFolder();
    const releaseFile = at(NODE_APP_RELEASE_FILE);
    const first = { release: newRelease(), deployId: 'ws_00000000000000a1' };
    const done = await send(m.remote, appBuild(), { release: first });
    const named = readReleaseFile(m.files.get(releaseFile)!.bytes);
    expect(named).toEqual({ key: expect.stringMatching(/^[0-9a-f]{64}$/), ...first });
    expect(done.release).toEqual({ key: named!.key, release: first.release });
    // After the record names this publish, and before the app is asked to restart.
    expect(JSON.parse(m.files.get(at(PUBLISH_RECORD))!.bytes.toString())).toMatchObject({ deployId: first.deployId });
    const wrote = m.requests.indexOf(`write ${releaseFile}`);
    expect(wrote).toBeGreaterThan(m.requests.lastIndexOf(`rename ${at(PUBLISH_RECORD)}`));
    expect(m.requests.indexOf(`write ${restartFile}`)).toBe(wrote + 1);
    // Never Builder's file of the build: its record lists the build alone.
    expect(Object.keys(JSON.parse(m.files.get(at(PUBLISH_RECORD))!.bytes.toString()).files)).not.toContain(NODE_APP_RELEASE_FILE);

    // Again with nothing changed: the record names the new publish, then its release, with the same key.
    m.requests.splice(0);
    const second = { release: newRelease(), deployId: 'ws_00000000000000a2' };
    const again = await send(m.remote, appBuild(), { release: second });
    expect(again).toMatchObject({ uploaded: 0, deleted: 0, release: { key: named!.key, release: second.release } });
    expect(readReleaseFile(m.files.get(releaseFile)!.bytes)).toEqual({ key: named!.key, ...second });
    expect(JSON.parse(m.files.get(at(PUBLISH_RECORD))!.bytes.toString())).toMatchObject({ deployId: second.deployId });
    const writes = m.requests.filter((r) => /^(write|rename) /.test(r) && !r.includes(PUBLISH_RECORD));
    expect(writes).toEqual([`write ${releaseFile}`, `write ${restartFile}`]);

    // A release file that isn't a publish's is replaced, under a key of its own.
    m.seed(releaseFile, '{"key":"mine"}');
    const third = await send(m.remote, appBuild(), { release: { release: newRelease(), deployId: 'ws_00000000000000a3' } });
    expect(third.release?.key).toMatch(/^[0-9a-f]{64}$/);
    expect(third.release?.key).not.toBe(named!.key);
    expect(readReleaseFile(m.files.get(releaseFile)!.bytes)).toMatchObject({ key: third.release!.key, release: third.release!.release });
    // With nothing to name, as before: only the restart file.
    m.requests.splice(0);
    expect((await send(m.remote, appBuild())).release).toBeUndefined();
    expect(m.requests.filter((r) => r.startsWith('write ') && !r.includes(PUBLISH_RECORD))).toEqual([`write ${restartFile}`]);
  });

  it('names the release with the key it chose when the connection drops as the release file is written (#3340)', async () => {
    const m = appFolder();
    const releaseFile = at(NODE_APP_RELEASE_FILE);
    let dropped = '';
    const dropping = (): RemoteFolder => ({
      ...m.remote,
      write: async (path, bytes) => {
        if (path !== releaseFile || dropped) return m.remote.write(path, bytes);
        // Half of it written, then the connection lost.
        // Up to the end of the key.
        dropped = bytes.toString().slice(0, 8 + 64);
        m.seed(path, dropped);
        throw new ConnectionLost('the connection was closed');
      }
    });
    const done = await send(dropping, appBuild(), { release: { release: newRelease(), deployId: 'ws_00000000000000d1' } });
    expect(dropped).toMatch(/^\{"key":"[0-9a-f]{64}$/);
    // The key it began to write, not one made again from the unfinished file.
    expect(dropped).toContain(done.release!.key);
    expect(readReleaseFile(m.files.get(releaseFile)!.bytes)).toMatchObject({ key: done.release!.key });
  });

  it('never writes the release through a link, and asks no restart then', async () => {
    const link = memoryFolder({ links: new Set([at(NODE_APP_RELEASE_FILE)]) });
    for (const dir of ['apps', APP, at('tmp'), at(NODE_APP_RELEASE_FILE)]) link.dirs.set(dir, dir);
    const e = (await send(link.remote, appBuild(), { release: { release: newRelease(), deployId: 'ws_00000000000000b1' } }).catch(
      (x: unknown) => x
    )) as WebServerError;
    expect(e).toMatchObject({
      code: 'failed',
      step: 'restart',
      live: true,
      message: expect.stringContaining(`(${NODE_APP_RELEASE_FILE} in the app’s folder is not a plain file)`)
    });
    expect(link.requests.filter((r) => r.startsWith(`write ${at('tmp/')}`))).toEqual([]);
  });

  it('restarts the app again for the publish waiting on it alone, writing nothing but its restart file (#3340)', async () => {
    const m = appFolder();
    const published = { release: newRelease(), deployId: 'ws_00000000000000c1' };
    const done = await send(m.remote, appBuild(), { release: published });
    const restartAgain = (deployId: string, remote: RemoteFolder = m.remote) =>
      restartWebServerApp({ target, deployId, signal: new AbortController().signal }, async () => remote);
    m.requests.splice(0);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const before = m.files.get(restartFile)!.bytes.toString();
    expect(await restartAgain(published.deployId)).toEqual(done.release);
    expect(m.requests.filter((r) => /^(write|append|mkdir|rename|remove) /.test(r))).toEqual([`write ${restartFile}`]);
    expect(m.files.get(restartFile)!.bytes.toString()).not.toBe(before);

    // Not for another publish's, nor once another has named its release or begun its upload there since.
    const refusals: Array<[string, () => void]> = [
      ['another publish', () => undefined],
      [
        'another release',
        () =>
          m.seed(
            at(NODE_APP_RELEASE_FILE),
            m.files.get(at(NODE_APP_RELEASE_FILE))!.bytes.toString().replace(published.deployId, 'ws_00000000000000c2')
          )
      ],
      ['no release', () => m.files.delete(at(NODE_APP_RELEASE_FILE))],
      [
        'an upload under way',
        () =>
          m.seed(
            at(PUBLISH_RECORD),
            JSON.stringify({ ...JSON.parse(m.files.get(at(PUBLISH_RECORD))!.bytes.toString()), pending: { phase: 'staging', puts: {} } })
          )
      ],
      // The record of the files another publish's, though the release file still names this one.
      [
        'another record',
        () =>
          m.seed(
            at(PUBLISH_RECORD),
            JSON.stringify({ ...JSON.parse(m.files.get(at(PUBLISH_RECORD))!.bytes.toString()), deployId: 'ws_00000000000000c3' })
          )
      ],
      // A second release file the server would take for the same one, in another case.
      [
        'a second release file',
        () =>
          m.seed(at(NODE_APP_RELEASE_FILE.toUpperCase().replace('TMP/', 'tmp/')), m.files.get(at(NODE_APP_RELEASE_FILE))!.bytes.toString())
      ]
    ];
    const kept = new Map([...m.files].map(([k, v]) => [k, v.bytes]));
    for (const [what, change] of refusals) {
      for (const [k, bytes] of kept) m.seed(k, bytes.toString());
      change();
      m.requests.splice(0);
      const e = (await restartAgain(what === 'another publish' ? 'ws_00000000000000c9' : published.deployId).catch(
        (x: unknown) => x
      )) as WebServerError;
      expect(e, what).toMatchObject({
        code: 'failed',
        step: 'folder',
        message: `The app’s folder ${APP} no longer holds just what this publish put there, so the app wasn’t asked to restart. Publish again to put the website there and restart it.`
      });
      expect(
        m.requests.filter((r) => /^(write|append|mkdir|rename|remove) /.test(r)),
        what
      ).toEqual([]);
    }
    // Nor through a link where the release file is: it names whatever it points at.
    const link = memoryFolder({ links: new Set([at(NODE_APP_RELEASE_FILE)]) });
    for (const [k, bytes] of kept) link.seed(k, bytes.toString());
    // Listed as a link, while what it points at reads as this very publish's release.
    for (const dir of ['apps', APP, at('tmp'), at(NODE_APP_RELEASE_FILE)]) link.dirs.set(dir, dir);
    expect(readReleaseFile(Buffer.from((await link.remote.read(at(NODE_APP_RELEASE_FILE))) ?? ''))).toMatchObject({
      deployId: published.deployId
    });
    expect(await restartAgain(published.deployId, link.remote).catch((x: unknown) => x)).toMatchObject({ code: 'failed', step: 'folder' });
    expect(link.requests.filter((r) => /^(write|append|mkdir|rename|remove) /.test(r))).toEqual([]);
    // Nor an app folder gone since.
    const gone = memoryFolder();
    gone.dirs.set('apps', 'apps');
    expect(await restartAgain(published.deployId, gone.remote).catch((x: unknown) => x)).toMatchObject({
      code: 'not-found',
      message: appFolderMissingMessage(APP)
    });
  });

  it('asks again on the connection made again when it drops as the app is asked to restart, sending no file twice', async () => {
    const m = appFolder();
    let dropped = false;
    let connections = 0;
    let second = -1;
    const dropping = (): RemoteFolder => {
      if (++connections === 2) second = m.requests.length;
      return {
        ...m.remote,
        write: async (path, bytes) => {
          if (path === restartFile && !dropped) {
            dropped = true;
            throw new ConnectionLost('the connection was closed');
          }
          return m.remote.write(path, bytes);
        }
      };
    };
    expect(await send(dropping, appBuild())).toMatchObject({ uploaded: 6 });
    expect([dropped, connections]).toEqual([true, 2]);
    // On the second connection: the folder looked at again, nothing of the build sent, and the restart file written.
    expect(m.requests.slice(second).filter((r) => /^(write|append|mkdir|rename|remove) /.test(r))).toEqual([`write ${restartFile}`]);
  });

  it('says the new version is on the server when publishing is canceled as the app is asked to restart', async () => {
    const m = appFolder();
    const stop = new AbortController();
    const canceling: RemoteFolder = {
      ...m.remote,
      write: async (path, bytes) => {
        if (path !== restartFile) return m.remote.write(path, bytes);
        stop.abort();
        throw new ConnectionLost('the connection was closed');
      }
    };
    const e = (await send(canceling, appBuild(), { signal: stop.signal }).catch((x: unknown) => x)) as WebServerError;
    expect(e).toMatchObject({ code: 'failed', step: 'restart', live: true });
    expect(e.message).toMatch(/^Publishing was canceled as the app was being asked to restart: the new version is on the server/);

    // Canceled before any file was in place: nothing changed, and nothing is said of a restart.
    const early = appFolder();
    const before = new AbortController();
    const first: RemoteFolder = {
      ...early.remote,
      write: async (path, bytes) =>
        path.includes('.so-part')
          ? (before.abort(), Promise.reject(new ConnectionLost('the connection was closed')))
          : early.remote.write(path, bytes)
    };
    expect(await send(first, appBuild(), { signal: before.signal }).catch((x: unknown) => x)).toMatchObject({ code: 'cancelled' });
  });

  it('says a failure on the connection made again as the restart’s, once the files were in place', async () => {
    const m = appFolder();
    let connections = 0;
    const failing = (): RemoteFolder => {
      const second = ++connections === 2;
      return {
        ...m.remote,
        list: async (dir) => (second && dir === APP ? Promise.reject(new Error('Failure')) : m.remote.list(dir)),
        write: async (path, bytes) =>
          path === restartFile && !second ? Promise.reject(new ConnectionLost('the connection was closed')) : m.remote.write(path, bytes)
      };
    };
    const e = (await send(failing, appBuild()).catch((x: unknown) => x)) as WebServerError;
    expect(connections).toBe(2);
    expect(e).toMatchObject({ code: 'failed', step: 'restart', live: true });
    expect(e.message).toMatch(/^The new version is on the server, but SiteOrigin Builder couldn’t ask the app to restart \(.*Failure/);
  });

  it('says the new version is on the server when the app can’t be asked to restart', async () => {
    const m = appFolder();
    m.seed(at('tmp'), 'a file where cPanel keeps a folder');
    const e = (await send(m.remote, appBuild()).catch((x: unknown) => x)) as WebServerError;
    expect(e).toBeInstanceOf(WebServerError);
    expect(e).toMatchObject({ code: 'failed', step: 'restart', live: true });
    expect(e.message).toMatch(
      /^The new version is on the server, but SiteOrigin Builder couldn’t ask the app to restart \(tmp in the app’s folder is not a plain folder\).*restart the app in cPanel’s Setup Node\.js App\.$/
    );
    expect(m.files.get(at('prerendered/index.html'))?.bytes.toString()).toBe('<h1>Home</h1>');

    // A restart file that is a link is never written through.
    const link = memoryFolder({ links: new Set([at(NODE_APP_RESTART_FILE)]) });
    for (const dir of ['apps', APP, at('tmp'), at(NODE_APP_RESTART_FILE)]) link.dirs.set(dir, dir);
    const linked = (await send(link.remote, appBuild()).catch((x: unknown) => x)) as WebServerError;
    expect(linked).toMatchObject({ code: 'failed', step: 'restart', live: true });
    expect(linked.message).toContain(`(${NODE_APP_RESTART_FILE} in the app’s folder is not a plain file)`);
    expect(link.requests.filter((r) => r === `write ${restartFile}`)).toEqual([]);
    // In another case, as a server that ignores case would follow it; and in a tmp folder that won't list what is in it.
    const cased = memoryFolder({ links: new Set([at('tmp/Restart.txt')]) });
    for (const dir of ['apps', APP, at('tmp'), at('tmp/Restart.txt')]) cased.dirs.set(dir, dir);
    expect(await send(cased.remote, appBuild()).catch((x: unknown) => x)).toMatchObject({
      code: 'failed',
      step: 'restart',
      message: expect.stringContaining('is not a plain file')
    });
    const hidden = memoryFolder({ unlistable: new Set([at('tmp')]) });
    for (const dir of ['apps', APP, at('tmp')]) hidden.dirs.set(dir, dir);
    expect(await send(hidden.remote, appBuild()).catch((x: unknown) => x)).toMatchObject({
      code: 'failed',
      step: 'restart',
      message: expect.stringContaining('(tmp in the app’s folder can’t be listed)')
    });
    expect([...cased.requests, ...hidden.requests].filter((r) => r.startsWith(`write ${at('tmp/')}`))).toEqual([]);
  });

  it('never makes the app’s folder, and says plainly that the connection can’t open it', async () => {
    // As an FTP account limited to public_html sees the account: no apps/ in it.
    const m = memoryFolder();
    const e = (await send(m.remote, appBuild()).catch((x: unknown) => x)) as WebServerError;
    expect(e).toBeInstanceOf(WebServerError);
    expect(e).toMatchObject({ code: 'not-found', step: 'folder', message: appFolderMissingMessage(APP) });
    expect(e.message).toContain('FTP account limited to one folder');
    expect(m.requests.filter((r) => /^(write|mkdir|rename|remove) /.test(r))).toEqual([]);
    // Test and connect, and the look before a publish is built, say the same, and make nothing either.
    const test = (await testWebServer(target, async () => m.remote, new AbortController().signal, { app: true, makeFolder: true }).catch(
      (x: unknown) => x
    )) as WebServerError;
    expect(test).toMatchObject({ code: 'not-found', message: appFolderMissingMessage(APP) });
    expect(test.constructor).toBe(WebServerError);
    const looked = (await inspectWebServer(target, async () => m.remote, new AbortController().signal, 'project-1', undefined, true).catch(
      (x: unknown) => x
    )) as WebServerError;
    expect(looked).toMatchObject({ code: 'not-found', message: appFolderMissingMessage(APP) });
    expect(m.requests.filter((r) => /^(write|mkdir|rename|remove) /.test(r))).toEqual([]);
    expect(looked.message).toBe(
      'SiteOrigin Builder can’t open the app’s folder apps/books with this connection. Check it is the Application root cPanel’s Setup Node.js App shows for the app. An FTP account limited to one folder can’t reach an app outside that folder: sign in with your cPanel account’s own user name instead.'
    );

    // Not made either below a folder that is there, where a static site's folder would be.
    const parent = memoryFolder();
    parent.dirs.set('apps', 'apps');
    expect(await send(parent.remote, appBuild()).catch((x: unknown) => x)).toMatchObject({
      code: 'not-found',
      message: appFolderMissingMessage(APP)
    });
    expect(parent.requests.filter((r) => /^(write|mkdir|rename|remove) /.test(r))).toEqual([]);

    // A folder the server refuses this account (SFTP's permission denied) is said the same way, not as the server's reply.
    const refusing = appFolder();
    const refused: RemoteFolder = {
      ...refusing.remote,
      list: async (dir) =>
        dir === APP ? Promise.reject(Object.assign(new FolderRefused('Permission denied'), { code: 3 })) : refusing.remote.list(dir)
    };
    for (const attempt of [
      send(refused, appBuild()),
      testWebServer(target, async () => refused, new AbortController().signal, { app: true }),
      inspectWebServer(target, async () => refused, new AbortController().signal, 'project-1', undefined, true)
    ]) {
      const e = (await attempt.catch((x: unknown) => x)) as WebServerError;
      expect(e).toMatchObject({ code: 'not-found', message: appFolderMissingMessage(APP) });
    }
    expect(refusing.requests.filter((r) => /^(write|mkdir|rename|remove) /.test(r))).toEqual([]);
  });

  it('leaves alone what cPanel keeps there, even what an earlier static publish to the folder put there', async () => {
    const m = appFolder();
    // A static site published there first, by the same project: its public/health.txt is Passenger's to serve now.
    await uploadToWebServer(
      {
        target,
        files: build({ 'index.html': 'old', 'public/health.txt': 'ok\n' }),
        signal: new AbortController().signal,
        existingSite: { owner: 'project-1', replace: false, backup: async () => undefined }
      },
      async () => m.remote
    );
    m.dirs.set(at('node_modules'), at('node_modules'));
    m.seed(at('stderr.log'), 'App started');
    m.seed(at('.htaccess'), 'PassengerAppRoot /home/books/apps/books\n');
    await send(m.remote, appBuild());
    expect(m.files.get(at('public/health.txt'))?.bytes.toString()).toBe('ok\n');
    expect(m.files.get(at('stderr.log'))?.bytes.toString()).toBe('App started');
    expect(m.files.get(at('.htaccess'))?.bytes.toString()).toContain('PassengerAppRoot');
    expect(m.files.has(at('index.html'))).toBe(false);
    expect(m.removed.filter((p) => !p.includes('.so-') && !p.includes(PUBLISH_RECORD) && !p.includes('siteorigin-write-test-'))).toEqual([
      at('index.html')
    ]);
    // Let go of: the next build without it never deletes it either.
    expect(Object.keys(JSON.parse(m.files.get(at(PUBLISH_RECORD))!.bytes.toString()).files)).not.toContain('public/health.txt');
    expect(backups.flat().map((f) => f.path)).toEqual([]);
    expect(m.dirs.has(at('node_modules'))).toBe(true);
  });

  it('puts back a file of the host’s that an interrupted static publish moved aside, then lets go of it', async () => {
    const m = appFolder();
    await uploadToWebServer(
      {
        target,
        files: build({ 'index.html': 'old', 'public/health.txt': 'ok\n' }),
        signal: new AbortController().signal,
        existingSite: { owner: 'project-1', replace: false, backup: async () => undefined }
      },
      async () => m.remote
    );
    // Dropped while public/health.txt was being replaced, on a server that won't rename over a file: the old one moved
    // aside, the new one whole beside it, and nothing in its place.
    const temp = 'public/.health.txt.0123456789abcdef.so-part';
    const record = JSON.parse(m.files.get(at(PUBLISH_RECORD))!.bytes.toString());
    record.pending = { phase: 'applying', puts: { 'public/health.txt': { sha256: sha256(Buffer.from('new\n')), size: 4, temp } } };
    m.seed(at(PUBLISH_RECORD), JSON.stringify(record));
    m.seed(at(temp), 'new\n');
    m.files.delete(at('public/health.txt'));
    m.seed(at('public/.health.txt.0123456789abcdef.so-old'), 'ok\n');
    await send(m.remote, appBuild());
    expect(m.files.get(at('public/health.txt'))?.bytes.toString()).toBe('ok\n');
    expect([...m.files.keys()].filter((k) => k.includes('.so-'))).toEqual([]);
    const after = JSON.parse(m.files.get(at(PUBLISH_RECORD))!.bytes.toString());
    expect(Object.keys(after.files)).not.toContain('public/health.txt');
    expect(after.pending).toBeUndefined();
  });

  it('never deletes a file of the host’s that an interrupted static publish had already put in place', async () => {
    const m = appFolder();
    await uploadToWebServer(
      {
        target,
        files: build({ 'index.html': 'old', 'public/health.txt': 'ok\n' }),
        signal: new AbortController().signal,
        existingSite: { owner: 'project-1', replace: false, backup: async () => undefined }
      },
      async () => m.remote
    );
    // Dropped once the new public/health.txt was renamed into place, before the record said so.
    const record = JSON.parse(m.files.get(at(PUBLISH_RECORD))!.bytes.toString());
    record.pending = {
      phase: 'applying',
      puts: { 'public/health.txt': { sha256: sha256(Buffer.from('new\n')), size: 4, temp: 'public/.health.txt.0123456789abcdef.so-part' } }
    };
    m.seed(at(PUBLISH_RECORD), JSON.stringify(record));
    m.seed(at('public/health.txt'), 'new\n');
    await send(m.remote, appBuild());
    expect(m.files.get(at('public/health.txt'))?.bytes.toString()).toBe('new\n');
    expect(Object.keys(JSON.parse(m.files.get(at(PUBLISH_RECORD))!.bytes.toString()).files)).not.toContain('public/health.txt');
  });

  it('backs up and replaces the startup file cPanel wrote without asking, but asks before replacing an app of the author’s own', async () => {
    const stub = appFolder();
    stub.seed(at('app.cjs'), "require('http').createServer((q, r) => r.end('It works!')).listen();\n");
    await send(stub.remote, appBuild());
    expect(backups.flat().map((f) => [f.path, f.bytes.toString()])).toEqual([['app.cjs', expect.stringContaining('It works!')]]);
    expect(stub.files.get(at('app.cjs'))?.bytes.toString()).toBe("import('./index.js');\n");

    const own = appFolder();
    own.seed(at('package.json'), '{"name":"my-api"}');
    own.seed(at('server.js'), 'listen();');
    const e = (await send(own.remote, appBuild()).catch((x: unknown) => x)) as ExistingSiteError;
    expect(e).toBeInstanceOf(ExistingSiteError);
    expect(e.found).toEqual(['package.json']);
    expect(e.message).toBe(
      'The app’s folder apps/books on the server already holds an app of its own (package.json), so nothing was uploaded. Replace it to publish there: Builder backs up the files it replaces first, and leaves the rest of the folder as it is.'
    );
    expect(own.files.has(restartFile)).toBe(false);
    // At the author's word: its package.json backed up and replaced, its own files left as they are.
    await send(own.remote, appBuild(), {
      existingSite: { owner: 'project-1', replace: true, backup: async (kept) => void backups.push(kept) }
    });
    expect(own.files.get(at('server.js'))?.bytes.toString()).toBe('listen();');
    expect(backups.flat().map((f) => f.path)).toContain('package.json');
    expect(own.files.has(restartFile)).toBe(true);
  });

  it('asks before replacing a startup file of the author’s own, an app with no package.json', async () => {
    const own = appFolder();
    own.seed(at('app.cjs'), "require('node:http').createServer((q, r) => r.end('Bookings')).listen(process.env.PORT);\n");
    const e = (await send(own.remote, appBuild()).catch((x: unknown) => x)) as ExistingSiteError;
    expect(e).toBeInstanceOf(ExistingSiteError);
    expect(e.found).toEqual(['app.cjs']);
    expect(own.requests.filter((r) => /^(write|append|mkdir|rename|remove) /.test(r) && !r.includes('siteorigin-write-test-'))).toEqual([]);
    expect(
      (await inspectWebServer(target, async () => own.remote, new AbortController().signal, 'project-1', undefined, true)).found
    ).toEqual(['app.cjs']);
  });

  it('asks about an app set up where this project published a static site before', async () => {
    const m = appFolder();
    await uploadToWebServer(
      {
        target,
        files: build({ 'index.html': 'old' }),
        signal: new AbortController().signal,
        existingSite: { owner: 'project-1', replace: false, backup: async () => undefined }
      },
      async () => m.remote
    );
    m.seed(at('package.json'), '{"name":"my-api"}');
    expect(
      (await inspectWebServer(target, async () => m.remote, new AbortController().signal, 'project-1', undefined, true)).found
    ).toEqual(['package.json']);
    const e = (await send(m.remote, appBuild()).catch((x: unknown) => x)) as ExistingSiteError;
    expect(e).toBeInstanceOf(ExistingSiteError);
    expect(e.found).toEqual(['package.json']);
    expect(m.files.get(at('package.json'))?.bytes.toString()).toBe('{"name":"my-api"}');
  });
});
