/**
 * Test and connect for the author's own web server (#3161), against local SFTP and FTPS servers: it signs in, checks
 * the folder is there, puts a small file in it and deletes it again, and says what shows a website already there. A
 * refused password, a missing folder and a folder that takes no files are said as such, and the folder is left as it
 * was found.
 */
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ConnectionLost,
  MissingFolderError,
  testWebServer,
  WRITE_TEST_PREFIX,
  WebServerError,
  type WebServerTarget
} from '../../src/main/hosting/web-server';
import { connectWebServer } from '../../src/main/hosting/web-server-connect';
import { FTPS_HOST_AVAILABLE, startFtpsHost, type FtpsHost } from './ftps-test-server';
import { startSftpHost, type SftpHost } from './sftp-test-server';

type Host = (SftpHost | FtpsHost) & { protocol: 'sftp' | 'ftps' };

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
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(hosts.map((h) => h.close()));
  hosts = [];
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** Whether permissions on disk hold for this process: root writes to any folder. */
const permissionsHold = process.platform !== 'win32' && process.getuid?.() !== 0;

describe.each(protocols)('Test and connect, over $server', ({ protocol, start }) => {
  const open = async () => {
    const host = (await start()) as Host;
    hosts.push(host);
    return host;
  };
  const served = (host: Host, folder = 'public_html') => join(host.root, folder);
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
  const test = (host: Host, extra: Partial<WebServerTarget> = {}, opts: Parameters<typeof testWebServer>[3] = {}) =>
    testWebServer(targetOf(host, extra), connectWebServer, new AbortController().signal, opts);
  const failure = (p: Promise<unknown>) =>
    p.then(
      () => null,
      (e: unknown) => e as WebServerError
    );
  /** Passed, with what the server can run (#3336): neither server here runs commands, so that is unknown. */
  const passed = (found: string[] = []) => ({
    found,
    host: expect.objectContaining({
      status: 'unknown',
      reason: 'no-commands',
      text: expect.stringContaining(`Protocol: ${protocol.toUpperCase()}`)
    })
  });

  it('signs in, puts a file in the folder and deletes it again, leaving the folder as it was', async () => {
    const host = await open();
    mkdirSync(served(host), { recursive: true });
    writeFileSync(join(served(host), 'robots.txt'), 'User-agent: *');
    expect(await test(host)).toEqual(passed());
    expect(readdirSync(served(host))).toEqual(['robots.txt']);
    // It did write there: a file under the test's own name, put and deleted.
    if (protocol === 'sftp') {
      const requests = (host as SftpHost).requests;
      expect(requests.some((r) => r.startsWith('OPEN ') && r.includes(`/public_html/${WRITE_TEST_PREFIX}`))).toBe(true);
      expect(requests.some((r) => r.startsWith('REMOVE ') && r.includes(`/public_html/${WRITE_TEST_PREFIX}`))).toBe(true);
    } else {
      const commands = (host as FtpsHost).commands;
      expect(commands.some((c) => c.startsWith('STOR ') && c.includes(WRITE_TEST_PREFIX))).toBe(true);
      expect(commands.some((c) => c.startsWith('DELE ') && c.includes(WRITE_TEST_PREFIX))).toBe(true);
    }
  });

  it('tests the account’s home folder', async () => {
    const host = await open();
    expect(await test(host, { folder: '.' })).toEqual(passed());
    expect(readdirSync(host.root).filter((n) => n.startsWith(WRITE_TEST_PREFIX))).toEqual([]);
  });

  it('says a refused password as such, and writes nothing', async () => {
    const host = await open();
    mkdirSync(served(host), { recursive: true });
    const e = await failure(test(host, { password: 'not-the-password' }));
    expect(e).toBeInstanceOf(WebServerError);
    expect(e!.code).toBe('auth-rejected');
    expect(e!.message).not.toContain('not-the-password');
    expect(readdirSync(served(host))).toEqual([]);
  });

  it('says a folder that isn’t there, and makes nothing', async () => {
    const host = await open();
    const e = await failure(test(host, { folder: 'pubic_html' }));
    expect(e!.code).toBe('not-found');
    expect(e!.message).toContain('pubic_html');
    expect(readdirSync(host.root)).toEqual([]);
  });

  it('offers to make a folder that isn’t there when the folder it goes in is, and else names the part that is missing (#3293)', async () => {
    const host = await open();
    mkdirSync(served(host), { recursive: true });
    const offered = await failure(test(host, { folder: 'public_html/ftps-test' }));
    expect(offered).toBeInstanceOf(MissingFolderError);
    expect(offered!.message).toBe(
      'public_html/ftps-test isn’t on the server yet. If the name is right, SiteOrigin Builder can make the folder.'
    );
    // The part missing is the first one, however much of the path is below it; nothing is offered, or made.
    for (const makeFolder of [false, true]) {
      const deeper = await failure(test(host, { folder: 'public_html/clients/books/new' }, { makeFolder }));
      expect(deeper).not.toBeInstanceOf(MissingFolderError);
      expect(deeper!.code).toBe('not-found');
      expect(deeper!.message).toBe(
        'public_html/clients isn’t on the server, so public_html/clients/books/new can’t be made in it. Check its name, or choose a folder with Browse….'
      );
    }
    // A file with the folder's name is there: it isn't offered to be made.
    writeFileSync(join(served(host), 'notes'), 'a file');
    const file = await failure(test(host, { folder: 'public_html/notes' }, { makeFolder: true }));
    expect(file).not.toBeInstanceOf(MissingFolderError);
    expect(file!.message).toContain('public_html/notes on the server is a file');
    // Nor is a folder below that file, which a server may list as the file itself.
    const below = await failure(test(host, { folder: 'public_html/notes/new' }, { makeFolder: true }));
    expect(below).not.toBeInstanceOf(MissingFolderError);
    // (The SFTP test server answers a path below a file with a general failure, where OpenSSH says it isn't there.)
    if (protocol === 'ftps') expect(below!.message).toContain('public_html/notes on the server is a file');
    // None of them says the server's own reply, or an FTP code.
    for (const e of [offered, file]) expect(e!.message).not.toMatch(/\b5\d\d\b|reply/);
    expect(readdirSync(served(host))).toEqual(['notes']);
  });

  it('makes a folder whose name has spaces and brackets', async () => {
    const host = await open();
    mkdirSync(served(host), { recursive: true });
    expect(await test(host, { folder: 'public_html/new site [ab]' }, { makeFolder: true })).toEqual(passed());
    expect(readdirSync(served(host))).toEqual(['new site [ab]']);
  });

  it('makes a new subfolder when asked, only where its parent is there', async () => {
    const host = await open();
    mkdirSync(served(host), { recursive: true });
    expect(await test(host, { folder: 'public_html/new-site' }, { makeFolder: true })).toEqual(passed());
    expect(readdirSync(served(host))).toEqual(['new-site']);
    expect(readdirSync(served(host, 'public_html/new-site'))).toEqual([]);
    const e = await failure(test(host, { folder: 'nowhere/new-site' }, { makeFolder: true }));
    expect(e!.code).toBe('not-found');
    expect(readdirSync(host.root)).toEqual(['public_html']);
  });

  it('says what shows a website already in the folder, changing none of it', async () => {
    const host = await open();
    mkdirSync(served(host), { recursive: true });
    writeFileSync(join(served(host), 'index.php'), '<?php // WordPress');
    writeFileSync(join(served(host), '.htaccess'), '# BEGIN WordPress');
    expect((await test(host)).found.sort()).toEqual(['.htaccess', 'index.php']);
    expect(readdirSync(served(host)).sort()).toEqual(['.htaccess', 'index.php']);
  });

  it.runIf(permissionsHold)('says a folder that takes no files', async () => {
    const host = await open();
    mkdirSync(served(host), { recursive: true });
    chmodSync(served(host), 0o555);
    try {
      const e = await failure(test(host));
      expect(e!.code).toBe('failed');
      expect(e!.message).toContain('can’t put files in the folder public_html');
      expect(e!.message).not.toContain(host.password);
      // What to do comes first, and the server's own reply last, for support.
      expect(e!.message).toMatch(/Check the folder’s permissions, or choose another folder\. The server’s reply: .+\.$/);
    } finally {
      chmodSync(served(host), 0o755);
    }
    expect(readdirSync(served(host))).toEqual([]);
  });

  it('asks for the server’s identity before signing in, when none was accepted', async () => {
    const host = await open();
    mkdirSync(served(host), { recursive: true });
    const e = await failure(test(host, { trustedFingerprint: undefined }));
    expect(e!.code).toBe('untrusted-server');
    expect(e!.identity?.fingerprint).toBeTruthy();
    expect(readdirSync(served(host))).toEqual([]);
  });
});

describe.runIf(FTPS_HOST_AVAILABLE)('folders over FTPS (#3293)', () => {
  const connected = async (extra: Partial<FtpsHost> = {}) => {
    const host = await startFtpsHost();
    hosts.push(Object.assign(host, { protocol: 'ftps' as const }, extra));
    mkdirSync(join(host.root, 'public_html'));
    const target: WebServerTarget = {
      protocol: 'ftps',
      host: '127.0.0.1',
      port: host.port,
      username: host.username,
      password: host.password,
      folder: 'public_html',
      trustedFingerprint: host.fingerprint
    };
    return { host, remote: await connectWebServer(target, new AbortController().signal) };
  };

  it('goes by MLSD where the server has it, and never by the empty LIST of a folder that isn’t there', async () => {
    const { host, remote } = await connected({ listsMissingAsEmpty: true });
    expect(await remote.list('public_html/gone')).toBeNull();
    // Still MLSD for the next folder, which a LIST asked once would have ended.
    expect(await remote.list('public_html')).toEqual(new Map());
    expect(host.commands.filter((c) => /^(MLSD|LIST)/.test(c))).toEqual(['MLSD public_html/gone', 'MLSD public_html']);
    remote.close();
  });

  it('asks a server without MLSD for a bare LIST from inside the folder, and goes on from the home folder', async () => {
    const { host, remote } = await connected({ listsMissingAsEmpty: true, noMlsd: true, home: '/account' });
    mkdirSync(join(host.root, 'account/site[12]'), { recursive: true });
    writeFileSync(join(host.root, 'account/site[12]/index.html'), 'old');
    expect(await remote.list('gone')).toBeNull();
    expect(await remote.list('~')).toBeNull();
    expect([...(await remote.list('site[12]'))!.keys()]).toEqual(['index.html']);
    // No path is ever LIST's own argument, which a server may read as a pattern.
    expect(host.commands.filter((c) => /^(LIST|CWD)/.test(c))).toEqual([
      'CWD /account/gone',
      'CWD /account/~',
      'CWD /account/site[12]',
      'LIST -a',
      'CWD /account'
    ]);
    await remote.write('home.txt', Buffer.from('home'));
    expect(readdirSync(join(host.root, 'account')).sort()).toEqual(['home.txt', 'site[12]']);
    remote.close();
  });

  it('guesses at no folder by LIST’s own argument when the server won’t say where home is', async () => {
    const { host, remote } = await connected({ listsMissingAsEmpty: true, noMlsd: true, refusePwd: true });
    await expect(remote.list('public_html')).rejects.toThrow('which folder the account is in');
    expect(host.commands.filter((c) => c.startsWith('LIST'))).toEqual([]);
    remote.close();
  });

  it('refuses a folder that takes files and won’t list them, as a site there would be replaced unasked', async () => {
    const { host, remote } = await connected({ listsMissingAsEmpty: true, noMlsd: true, unlistable: ['/public_html'] });
    remote.close();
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
    const e = await testWebServer(target, connectWebServer, new AbortController().signal).then(
      () => null,
      (x: unknown) => x as WebServerError
    );
    expect(e?.message).toContain('takes files, but the server doesn’t list them');
    expect(readdirSync(join(host.root, 'public_html'))).toEqual(['index.html']);
  });

  it('closes the connection when the server won’t change back to the home folder, rather than write somewhere else', async () => {
    const { host, remote } = await connected({ refuseCwdTo: '/' });
    await expect(remote.list('public_html')).rejects.toBeInstanceOf(ConnectionLost);
    await expect(remote.write('index.html', Buffer.from('home'))).rejects.toBeInstanceOf(ConnectionLost);
    expect(host.commands.filter((c) => c.startsWith('STOR '))).toEqual([]);
  });
});
