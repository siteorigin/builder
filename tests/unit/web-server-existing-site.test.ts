/**
 * A web server folder that already holds a website (#2659), against local SFTP and FTPS servers: the first upload to
 * a folder with an old WordPress site or an index.html Builder didn't upload stops and changes nothing; at the
 * author's word it backs up the files it replaces and the folder's .htaccess first, leaving the rest of the old site
 * (index.php, wp-config.php, .well-known) where it is; a folder Builder has published to, or an empty subfolder, asks
 * nothing; and a file of someone else's that a later build would replace is backed up too.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DeployFile } from '../../src/main/hosting/provider';
import {
  ExistingSiteError,
  inspectWebServer,
  PUBLISH_RECORD,
  PUBLISH_RECORD_TEMP,
  privateKeyLines,
  reasonOf,
  credentialSecrets,
  uploadToWebServer,
  type WebServerTarget,
  type WebServerUploadRequest
} from '../../src/main/hosting/web-server';
import { connectWebServer } from '../../src/main/hosting/web-server-connect';
import { backupName, writeWebServerBackup } from '../../src/main/hosting/web-server-backup';
import { FTPS_HOST_AVAILABLE, startFtpsHost, type FtpsHost } from './ftps-test-server';
import { startSftpHost, type SftpHost } from './sftp-test-server';

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

function build(site: Record<string, string>): DeployFile[] {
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

type Host = (SftpHost | FtpsHost) & { protocol: 'sftp' | 'ftps' };

const protocols = [
  { protocol: 'sftp' as const, start: async () => Object.assign(await startSftpHost(), { protocol: 'sftp' as const }) },
  ...(FTPS_HOST_AVAILABLE
    ? [{ protocol: 'ftps' as const, start: async () => Object.assign(await startFtpsHost(), { protocol: 'ftps' as const }) }]
    : [])
];

let hosts: Host[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(hosts.map((h) => h.close()));
  hosts = [];
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'so-web-server-backup-'));
  dirs.push(d);
  return d;
};

/** An old WordPress site in public_html, with the host's own .well-known beside it. */
const wordpress = {
  'index.php': '<?php require "wp-blog-header.php";',
  'wp-config.php': '<?php define("DB_PASSWORD", "hunter2");',
  '.htaccess': '# BEGIN WordPress\nRewriteRule . /index.php [L]\n# END WordPress\n',
  'about/index.html': '<h1>Old about</h1>',
  '.well-known/acme-challenge/token': 'challenge'
};
const v1 = {
  'index.html': '<h1>Home</h1>',
  'about/index.html': '<h1>About</h1>',
  '.htaccess': 'DirectoryIndex index.html index.php\n',
  '404.html': '<h1>Not found</h1>'
};

describe.each(protocols)('a website already in the folder, over $protocol', ({ protocol, start }) => {
  const open = async () => {
    const host = (await start()) as Host;
    hosts.push(host);
    return host;
  };
  const served = (host: Host, folder = 'public_html') => join(host.root, folder);
  const seed = (host: Host, files: Record<string, string>, folder = 'public_html') => {
    for (const [path, text] of Object.entries(files)) {
      const at = join(served(host, folder), path);
      mkdirSync(dirname(at), { recursive: true });
      writeFileSync(at, text);
    }
  };
  const targetOf = (host: Host, folder = 'public_html'): WebServerTarget => ({
    protocol,
    host: '127.0.0.1',
    port: host.port,
    username: host.username,
    password: host.password,
    folder,
    trustedFingerprint: host.fingerprint
  });
  const upload = (host: Host, files: DeployFile[], existingSite: WebServerUploadRequest['existingSite'], folder?: string) =>
    uploadToWebServer({ target: targetOf(host, folder), files, signal: new AbortController().signal, existingSite }, connectWebServer);
  const backups: { path: string; bytes: string }[][] = [];
  const keep = (replace: boolean): WebServerUploadRequest['existingSite'] => ({
    replace,
    backup: async (files) => void backups.push(files.map((f) => ({ path: f.path, bytes: f.bytes.toString('utf8') })))
  });
  afterEach(() => void backups.splice(0));

  it('stops before the first upload to an old WordPress site, changing nothing, and says what it found', async () => {
    const host = await open();
    seed(host, wordpress);
    const before = tree(served(host));
    const e = await upload(host, build(v1), keep(false)).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ExistingSiteError);
    expect((e as ExistingSiteError).code).toBe('existing-site');
    expect((e as ExistingSiteError).step).toBe('folder');
    expect((e as ExistingSiteError).found.sort()).toEqual(['.htaccess', 'index.php', 'wp-config.php']);
    expect((e as ExistingSiteError).message).toContain('WordPress');
    expect((e as ExistingSiteError).message).toContain('subfolder');
    // Nothing written, renamed or backed up: not even the record.
    expect(tree(served(host))).toEqual(before);
    expect(backups).toEqual([]);
    // Looking before the build says the same, and changes nothing either.
    expect((await inspectWebServer(targetOf(host), connectWebServer, new AbortController().signal)).found.sort()).toEqual([
      '.htaccess',
      'index.php',
      'wp-config.php'
    ]);
    expect(tree(served(host))).toEqual(before);
  });

  it('stops for an index.html Builder did not upload, and for a wp-config.php on its own', async () => {
    const host = await open();
    seed(host, { 'index.html': '<h1>Hand-made</h1>' });
    const e = await upload(host, build(v1), keep(false)).catch((x: unknown) => x);
    expect((e as ExistingSiteError).code).toBe('existing-site');
    expect((e as ExistingSiteError).found).toEqual(['index.html']);
    // A plain HTML site is not called WordPress.
    expect((e as ExistingSiteError).message).not.toContain('WordPress');
    expect(readFileSync(join(served(host), 'index.html'), 'utf8')).toBe('<h1>Hand-made</h1>');
    const other = await open();
    seed(other, { 'wp-config.php': '<?php // only the config' });
    const before = tree(served(other));
    expect(((await upload(other, build(v1), keep(false)).catch((x: unknown) => x)) as ExistingSiteError).found).toEqual(['wp-config.php']);
    expect(tree(served(other))).toEqual(before);
  });

  it('is not talked out of asking by a record that was only being written', async () => {
    const host = await open();
    seed(host, { ...wordpress, [PUBLISH_RECORD_TEMP]: '{"cut off' });
    expect((await inspectWebServer(targetOf(host), connectWebServer, new AbortController().signal)).found.sort()).toEqual([
      '.htaccess',
      'index.php',
      'wp-config.php'
    ]);
    const e = await upload(host, build(v1), keep(false)).catch((x: unknown) => x);
    expect((e as ExistingSiteError).found.sort()).toEqual(['.htaccess', 'index.php', 'wp-config.php']);
    expect(readFileSync(join(served(host), '.htaccess'), 'utf8')).toBe(wordpress['.htaccess']);
  });

  it('changes nothing on the server until the backup is kept', async () => {
    const host = await open();
    seed(host, wordpress);
    let release!: () => void;
    let held!: () => void;
    const holding = new Promise<void>((r) => (held = r));
    const uploading = upload(host, build(v1), {
      replace: true,
      backup: () => {
        held();
        return new Promise<void>((r) => (release = r));
      }
    });
    await holding;
    // Asked for the backup: the old site is still whole, and nothing of Builder's is there yet.
    expect(readFileSync(join(served(host), '.htaccess'), 'utf8')).toBe(wordpress['.htaccess']);
    expect(readFileSync(join(served(host), 'about/index.html'), 'utf8')).toBe(wordpress['about/index.html']);
    expect(tree(served(host)).some((p) => p.includes(PUBLISH_RECORD) || p.includes('.so-part'))).toBe(false);
    release();
    await uploading;
    expect(readFileSync(join(served(host), '.htaccess'), 'utf8')).toBe(v1['.htaccess']);
  });

  it('backs up a file of its own that was changed on the server since, before replacing it', async () => {
    const host = await open();
    const own = (replace: boolean): WebServerUploadRequest['existingSite'] => ({ ...keep(replace)!, owner: 'project' });
    await upload(host, build(v1), own(false));
    // The .htaccess edited in cPanel (a line added), then a build with new rules: asked about first, since its rules
    // end with it, and backed up when the author says replace.
    writeFileSync(join(served(host), '.htaccess'), `${v1['.htaccess']}# PHP version set by cPanel\n`);
    const next = build({ ...v1, '.htaccess': 'DirectoryIndex index.html index.php\nErrorDocument 404 /404.html\n' });
    expect((await inspectWebServer(targetOf(host), connectWebServer, new AbortController().signal, 'project')).found).toEqual([
      '.htaccess'
    ]);
    const e = await upload(host, next, own(false)).catch((x: unknown) => x);
    expect((e as ExistingSiteError).found).toEqual(['.htaccess']);
    expect((e as ExistingSiteError).message).toContain('password protection');
    expect(readFileSync(join(served(host), '.htaccess'), 'utf8')).toContain('# PHP version set by cPanel');
    await upload(host, next, own(true));
    expect(backups).toEqual([[{ path: '.htaccess', bytes: `${v1['.htaccess']}# PHP version set by cPanel\n` }]]);
    // The same build again, after the file in place was changed on the server: sent again, and so backed up again.
    writeFileSync(join(served(host), 'about/index.html'), '<h1>About, edited on the server</h1>');
    await upload(host, next, own(false));
    expect(backups[1]).toEqual([{ path: 'about/index.html', bytes: '<h1>About, edited on the server</h1>' }]);
    expect(readFileSync(join(served(host), 'about/index.html'), 'utf8')).toBe(v1['about/index.html']);
    backups.splice(1);
    // One that wasn't changed there is not.
    await upload(host, build({ ...v1, '.htaccess': 'DirectoryIndex index.html\n' }), own(false));
    expect(backups).toHaveLength(1);
  });

  it('replaces it at the author’s word: the files it replaces and the .htaccess are backed up first, and the rest of the old site stays', async () => {
    const host = await open();
    seed(host, wordpress);
    const result = await upload(host, build(v1), keep(true));
    expect(result.uploaded).toBe(4);
    // Backed up once, before anything changed: the old About page and the WordPress .htaccess, never index.php or
    // wp-config.php (not replaced), nor the host's .well-known.
    expect(backups).toHaveLength(1);
    expect(backups[0].sort((a, b) => (a.path < b.path ? -1 : 1))).toEqual([
      { path: '.htaccess', bytes: wordpress['.htaccess'] },
      { path: 'about/index.html', bytes: wordpress['about/index.html'] }
    ]);
    expect(readFileSync(join(served(host), 'index.html'), 'utf8')).toBe('<h1>Home</h1>');
    expect(readFileSync(join(served(host), '.htaccess'), 'utf8')).toBe(v1['.htaccess']);
    expect(readFileSync(join(served(host), 'index.php'), 'utf8')).toBe(wordpress['index.php']);
    expect(readFileSync(join(served(host), 'wp-config.php'), 'utf8')).toBe(wordpress['wp-config.php']);
    expect(readFileSync(join(served(host), '.well-known/acme-challenge/token'), 'utf8')).toBe('challenge');
    // The folder is Builder's now: the next publish asks nothing, though index.php is still there, and backs up nothing.
    await upload(host, build({ ...v1, 'index.html': '<h1>Home, again</h1>' }), keep(false));
    expect(backups).toHaveLength(1);
    expect((await inspectWebServer(targetOf(host), connectWebServer, new AbortController().signal)).found).toEqual([]);
  });

  it('replaces an .htaccess edited on the server to the same size, once the author says so, though the build’s is unchanged', async () => {
    const host = await open();
    const own = (replace: boolean): WebServerUploadRequest['existingSite'] => ({ ...keep(replace)!, owner: 'project' });
    await upload(host, build(v1), own(false));
    const edited = v1['.htaccess'].replace('index.php', 'index.PHP');
    writeFileSync(join(served(host), '.htaccess'), edited);
    expect((await inspectWebServer(targetOf(host), connectWebServer, new AbortController().signal, 'project')).found).toEqual([
      '.htaccess'
    ]);
    expect(((await upload(host, build(v1), own(false)).catch((x: unknown) => x)) as ExistingSiteError).found).toEqual(['.htaccess']);
    await upload(host, build(v1), own(true));
    expect(readFileSync(join(served(host), '.htaccess'), 'utf8')).toBe(v1['.htaccess']);
    expect(backups).toEqual([[{ path: '.htaccess', bytes: edited }]]);
    // Builder's again: the next publish asks nothing.
    expect((await inspectWebServer(targetOf(host), connectWebServer, new AbortController().signal, 'project')).found).toEqual([]);
    await upload(host, build(v1), own(false));
  });

  it('asks before replacing an .htaccess of the host’s own, as cPanel leaves in public_html', async () => {
    const host = await open();
    seed(host, { '.htaccess': '# php -- BEGIN cPanel-generated handler, do not edit\n' });
    expect((await inspectWebServer(targetOf(host), connectWebServer, new AbortController().signal)).found).toEqual(['.htaccess']);
    const e = await upload(host, build(v1), keep(false)).catch((x: unknown) => x);
    expect((e as ExistingSiteError).found).toEqual(['.htaccess']);
    expect(tree(served(host))).toEqual(['.htaccess']);
    await upload(host, build(v1), keep(true));
    expect(backups).toEqual([[{ path: '.htaccess', bytes: '# php -- BEGIN cPanel-generated handler, do not edit\n' }]]);
  });

  it('asks nothing of an empty subfolder beside the old site, which stays as it was', async () => {
    const host = await open();
    seed(host, wordpress);
    const before = tree(served(host));
    expect((await inspectWebServer(targetOf(host, 'public_html/new-site'), connectWebServer, new AbortController().signal)).found).toEqual(
      []
    );
    await upload(host, build(v1), keep(false), 'public_html/new-site');
    expect(backups).toEqual([]);
    expect(tree(served(host, 'public_html/new-site'))).toEqual([
      '.htaccess',
      '.siteorigin-publish.json',
      '404.html',
      'about/index.html',
      'index.html'
    ]);
    expect(tree(served(host)).filter((p) => !p.startsWith('new-site/'))).toEqual(before);
  });

  it('changes nothing when the backup can’t be written', async () => {
    const host = await open();
    seed(host, wordpress);
    const before = tree(served(host));
    const e = await upload(host, build(v1), {
      replace: true,
      backup: () => Promise.reject(new Error('disk full'))
    }).catch((x: unknown) => x);
    expect((e as Error).message).toContain('could not be backed up');
    expect(tree(served(host))).toEqual(before);
    expect(readFileSync(join(served(host), '.htaccess'), 'utf8')).toBe(wordpress['.htaccess']);
  });

  it('takes a folder another project published to as another website: asked about, backed up, and nothing of it deleted', async () => {
    const host = await open();
    const as = (owner: string, replace: boolean): WebServerUploadRequest['existingSite'] => ({ ...keep(replace)!, owner });
    await upload(host, build({ ...v1, 'team.html': '<h1>Team</h1>' }), as('project-a', false));
    // Project A publishes again as its own: nothing asked.
    await upload(host, build({ ...v1, 'team.html': '<h1>Team!</h1>' }), as('project-a', false));
    expect(backups).toEqual([]);
    const before = tree(served(host));
    const e = await upload(host, build({ ...v1, 'index.html': '<h1>B</h1>' }), as('project-b', false)).catch((x: unknown) => x);
    expect((e as ExistingSiteError).found).toEqual([PUBLISH_RECORD]);
    expect((e as ExistingSiteError).message).toContain('another SiteOrigin Builder project');
    expect(tree(served(host))).toEqual(before);
    expect((await inspectWebServer(targetOf(host), connectWebServer, new AbortController().signal, 'project-b')).found).toEqual([
      PUBLISH_RECORD
    ]);
    expect((await inspectWebServer(targetOf(host), connectWebServer, new AbortController().signal, 'project-a')).found).toEqual([]);
    await upload(host, build({ ...v1, 'index.html': '<h1>B</h1>' }), as('project-b', true));
    // A's page B's build doesn't have is left; every file B replaced was A's, so it is backed up first.
    expect(readFileSync(join(served(host), 'team.html'), 'utf8')).toBe('<h1>Team!</h1>');
    expect(backups).toHaveLength(1);
    expect(backups[0].map((f) => f.path).sort()).toEqual(['.htaccess', '404.html', 'about/index.html', 'index.html']);
    expect(JSON.parse(readFileSync(join(served(host), PUBLISH_RECORD), 'utf8')).owner).toBe('project-b');
  });

  it('backs up a file someone else put at a path a later build uploads to', async () => {
    const host = await open();
    await upload(host, build(v1), keep(false));
    seed(host, { 'pricing.html': '<h1>Hand-made pricing</h1>' });
    seed(host, { 'assets/logo.svg': '<svg>hand-made</svg>' });
    await upload(host, build({ ...v1, 'pricing.html': '<h1>Pricing</h1>', 'assets/logo.svg': '<svg>built</svg>' }), keep(false));
    expect(backups.map((b) => b.sort((x, y) => (x.path < y.path ? -1 : 1)))).toEqual([
      [
        { path: 'assets/logo.svg', bytes: '<svg>hand-made</svg>' },
        { path: 'pricing.html', bytes: '<h1>Hand-made pricing</h1>' }
      ]
    ]);
    expect(readFileSync(join(served(host), 'pricing.html'), 'utf8')).toBe('<h1>Pricing</h1>');
  });
});

describe('the backup on this computer', () => {
  it('keeps each file at its path, readable by the user alone, and lists a backup only once it is whole', async () => {
    const root = join(temp(), 'web-server-backups');
    const b = await writeWebServerBackup(root, 'FTP.Example.com', [
      { path: '.htaccess', bytes: Buffer.from('old rules') },
      { path: 'about/index.html', bytes: Buffer.from('old about') }
    ]);
    expect(b.files).toBe(2);
    expect(dirname(b.path)).toBe(root);
    expect(basename(b.path)).toMatch(/^ftp\.example\.com-\d{8}-\d{6}Z-[0-9a-f]{6}$/);
    expect(tree(b.path)).toEqual(['.htaccess', 'about/index.html']);
    expect(readFileSync(join(b.path, 'about/index.html'), 'utf8')).toBe('old about');
    if (process.platform !== 'win32') {
      expect(statSync(join(b.path, '.htaccess')).mode & 0o777).toBe(0o600);
      expect(statSync(b.path).mode & 0o777).toBe(0o700);
    }
    // More files for the same publish go beside them, never over one kept already.
    const more = await writeWebServerBackup(
      root,
      'ftp.example.com',
      [
        { path: '.htaccess', bytes: Buffer.from('newer') },
        { path: 'pricing.html', bytes: Buffer.from('p') }
      ],
      new Date(),
      b
    );
    expect(more).toEqual({ path: b.path, files: 4 });
    expect(readFileSync(join(b.path, '.htaccess'), 'utf8')).toBe('old rules');
    expect(readFileSync(join(b.path, '.htaccess (2)'), 'utf8')).toBe('newer');
    expect(readdirSync(root)).toEqual([basename(b.path)]);
  });

  it('keeps two names a case-insensitive disk takes as one, side by side', async () => {
    const root = join(temp(), 'web-server-backups');
    const b = await writeWebServerBackup(root, 'host', [
      { path: '.htaccess', bytes: Buffer.from('lower') },
      { path: '.HTACCESS', bytes: Buffer.from('upper') }
    ]);
    const kept = tree(b.path)
      .map((p) => readFileSync(join(b.path, p), 'utf8'))
      .sort();
    expect(kept).toEqual(['lower', 'upper']);
  });

  it('keeps a server file whose name Windows cannot hold, under a name it can, on Windows alone', async () => {
    expect(backupName('what?.html', 'win32')).toBe('what%3F.html');
    expect(backupName('a:b', 'win32')).toBe('a%3Ab');
    expect(backupName('100%.txt', 'win32')).toBe('100%25.txt');
    expect(backupName('star*|"<>', 'win32')).toBe('star%2A%7C%22%3C%3E');
    expect(backupName('trailing. ', 'win32')).toBe('trailing%2E%20');
    expect(backupName('nul', 'win32')).toBe('nul%');
    expect(backupName('CON.txt', 'win32')).toBe('CON%.txt');
    expect(backupName('console.txt', 'win32')).toBe('console.txt');
    expect(backupName('com1', 'win32')).toBe('com1%');
    expect(backupName('Lpt9.log', 'win32')).toBe('Lpt9%.log');
    expect(backupName('CONIN$', 'win32')).toBe('CONIN$%');
    expect(backupName('conout$.txt', 'win32')).toBe('conout$%.txt');
    expect(backupName('tab\there', 'win32')).toBe('tab%09here');
    expect(backupName('index.html', 'win32')).toBe('index.html');
    expect(backupName('what?.html', 'linux')).toBe('what?.html');
    // Written through the same naming: a `:` makes a file of its own, not a hidden stream of another.
    const root = join(temp(), 'web-server-backups');
    // Each folder of the path too, not only the file's name.
    const b = await writeWebServerBackup(
      root,
      'host',
      [
        { path: 'docs/a:b.txt', bytes: Buffer.from('colon') },
        { path: 'docs/a', bytes: Buffer.from('plain') },
        { path: 'aux/what?.html', bytes: Buffer.from('q') }
      ],
      new Date(),
      undefined,
      'win32'
    );
    expect(tree(b.path).sort()).toEqual(['aux%/what%3F.html', 'docs/a', 'docs/a%3Ab.txt']);
    expect(readFileSync(join(b.path, 'docs', 'a%3Ab.txt'), 'utf8')).toBe('colon');
  });

  it('leaves nothing behind when a file can’t be kept, and refuses a path out of the backup', async () => {
    const root = join(temp(), 'web-server-backups');
    await expect(writeWebServerBackup(root, 'host', [{ path: '../escape', bytes: Buffer.from('x') }])).rejects.toThrow('not a path');
    await expect(writeWebServerBackup(root, 'host', [{ path: 'a//b', bytes: Buffer.from('x') }])).rejects.toThrow('not a path');
    await expect(
      writeWebServerBackup(root, 'host', [
        { path: 'a', bytes: Buffer.from('file') },
        { path: 'a/b', bytes: Buffer.from('under a file') }
      ])
    ).rejects.toThrow();
    expect(existsSync(root) ? readdirSync(root) : []).toEqual([]);
  });
});

describe('what a failure says', () => {
  it('never holds the password, the private key, a line of it, or the passphrase, however the message spreads them', () => {
    const privateKey =
      '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ\nAAAAAAAAAAEAAAAzAAAAC3NzaC1lZDI1NTE5AAAAIA\n-----END OPENSSH PRIVATE KEY-----\n';
    const secrets = credentialSecrets({ privateKey, passphrase: 'open sesame' });
    const said = reasonOf(
      new Error(
        `bad key ${privateKey} and line AAAAAAAAAAEAAAAzAAAAC3NzaC1lZDI1NTE5AAAAIA alone, folded ${privateKey.replace(/\n/g, ' ')} with open sesame`
      ),
      secrets
    );
    expect(said).not.toContain('b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ');
    expect(said).not.toContain('AAAAAAAAAAEAAAAzAAAAC3NzaC1lZDI1NTE5AAAAIA');
    expect(said).not.toContain('open sesame');
    expect(reasonOf(new Error('530 Login incorrect for hunter2-password'), credentialSecrets({ password: 'hunter2-password' }))).toBe(
      '530 Login incorrect for ***'
    );
    // A key's armour lines are not secrets: a page about SSH may quote them.
    expect(privateKeyLines(privateKey)).toEqual([
      'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ',
      'AAAAAAAAAAEAAAAzAAAAC3NzaC1lZDI1NTE5AAAAIA'
    ]);
  });
});
