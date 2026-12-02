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
import { testWebServer, WRITE_TEST_PREFIX, WebServerError, type WebServerTarget } from '../../src/main/hosting/web-server';
import { connectWebServer } from '../../src/main/hosting/web-server-connect';
import { FTPS_HOST_AVAILABLE, startFtpsHost, type FtpsHost } from './ftps-test-server';
import { startSftpHost, type SftpHost } from './sftp-test-server';

type Host = (SftpHost | FtpsHost) & { protocol: 'sftp' | 'ftps' };

const protocols = [
  { protocol: 'sftp' as const, start: async () => Object.assign(await startSftpHost(), { protocol: 'sftp' as const }) },
  ...(FTPS_HOST_AVAILABLE ? [{ protocol: 'ftps' as const, start: async () => Object.assign(await startFtpsHost(), { protocol: 'ftps' as const }) }] : [])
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

describe.each(protocols)('Test and connect, over $protocol', ({ protocol, start }) => {
  const open = async () => {
    const host = (await start()) as Host;
    hosts.push(host);
    return host;
  };
  const served = (host: Host, folder = 'public_html') => join(host.root, folder);
  const targetOf = (host: Host, extra: Partial<WebServerTarget> = {}): WebServerTarget => ({ protocol, host: '127.0.0.1', port: host.port, username: host.username, password: host.password, folder: 'public_html', trustedFingerprint: host.fingerprint, ...extra });
  const test = (host: Host, extra: Partial<WebServerTarget> = {}, opts: Parameters<typeof testWebServer>[3] = {}) => testWebServer(targetOf(host, extra), connectWebServer, new AbortController().signal, opts);
  const failure = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as WebServerError);

  it('signs in, puts a file in the folder and deletes it again, leaving the folder as it was', async () => {
    const host = await open();
    mkdirSync(served(host), { recursive: true });
    writeFileSync(join(served(host), 'robots.txt'), 'User-agent: *');
    expect(await test(host)).toEqual({ found: [] });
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
    expect(await test(host, { folder: '.' })).toEqual({ found: [] });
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

  it('makes a new subfolder when asked, only where its parent is there', async () => {
    const host = await open();
    mkdirSync(served(host), { recursive: true });
    expect(await test(host, { folder: 'public_html/new-site' }, { makeFolder: true })).toEqual({ found: [] });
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
