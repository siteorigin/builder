/**
 * What the app does at the author's own web server, in the main process's log (#3334), against local SFTP and FTPS
 * servers and a real log file: each operation's server, folder, stages, counts and times; what the server replied when
 * something failed, told apart as a connection, a permission or a timeout; and never the credential, whatever form a
 * server repeats it in, nor a file's contents.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { connectWebServer } from '../../src/main/hosting/web-server-connect';
import { failureKind, openWebServerLog, type WebServerLogWrite } from '../../src/main/hosting/web-server-log';
import {
  ConnectionLost,
  inspectWebServer,
  listWebServerFolders,
  testWebServer,
  uploadToWebServer,
  type RemoteFolder,
  type WebServerTarget
} from '../../src/main/hosting/web-server';
import type { DeployFile } from '../../src/main/hosting/provider';
import { createMainLog } from '../../src/main/main-log';
import { FTPS_HOST_AVAILABLE, startFtpsHost } from './ftps-test-server';
import { startSftpHost } from './sftp-test-server';

const closing: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

/** A real log file, what is in it, and what writes to it. */
function logFile() {
  const dir = mkdtempSync(join(tmpdir(), 'web-server-log-'));
  closing.push(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'main.log');
  const log = createMainLog({ file });
  log.ensure();
  return { write: ((entry) => log.write('web-server', entry)) as WebServerLogWrite, text: () => readFileSync(file, 'utf8') };
}
const sftp = async (opts?: Parameters<typeof startSftpHost>[0]) => {
  const host = await startSftpHost(opts);
  closing.push(() => host.close());
  mkdirSync(join(host.root, 'public_html'));
  return host;
};
const ftps = async (opts?: Parameters<typeof startFtpsHost>[0]) => {
  const host = await startFtpsHost(opts);
  closing.push(() => host.close());
  mkdirSync(join(host.root, 'public_html'));
  return host;
};
const targetOf = (
  protocol: 'sftp' | 'ftps',
  host: { port: number; username: string; password: string; fingerprint: string },
  extra: Partial<WebServerTarget> = {}
): WebServerTarget => ({
  protocol,
  host: '127.0.0.1',
  port: host.port,
  username: host.username,
  password: host.password,
  folder: 'public_html',
  trustedFingerprint: host.fingerprint,
  ...extra
});
const build = (files: Record<string, string>): DeployFile[] =>
  Object.entries(files).map(([path, text]) => {
    const bytes = Buffer.from(text);
    return {
      path,
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      read: async () => bytes
    } as unknown as DeployFile;
  });
const signal = () => new AbortController().signal;
const upload = (write: WebServerLogWrite, target: WebServerTarget, files: DeployFile[], connect = connectWebServer, abort = signal()) =>
  uploadToWebServer({ target, files, signal: abort, log: openWebServerLog(write, 'publish', target) }, connect);

describe('the log of a web server’s operations (#3334)', () => {
  it('says each operation’s server, folder, stages, sign-in and times, and what an upload sent and skipped', async () => {
    const host = await sftp();
    const log = logFile();
    const target = targetOf('sftp', host);
    const open = (name: string) => openWebServerLog(log.write, name, target);
    await testWebServer(target, connectWebServer, signal(), { log: open('Test and connect') });
    await listWebServerFolders(target, connectWebServer, '.', signal(), undefined, open('browse folders'));
    await inspectWebServer(target, connectWebServer, signal(), undefined, open('publish'));
    const first = build({ 'index.html': 'home', 'about/index.html': 'about us', 'old.html': 'old' });
    await upload(log.write, target, first);
    await upload(log.write, target, build({ 'index.html': 'home page', 'about/index.html': 'about us' }));
    const text = log.text();
    for (const name of ['Test and connect', 'browse folders', 'publish'])
      expect(text).toMatch(
        new RegExp(
          `\\[web-server\\] ${name} #\\d+ \\+\\d+ms sftp://127\\.0\\.0\\.1:${host.port}, folder public_html, signing in with a password, accepted identity SHA256:`
        )
      );
    expect(text).toMatch(/connect: done in \d+ms, host key SHA256:\S+ is the one accepted/);
    expect(text).toMatch(/sign in: done in \d+ms, signed in/);
    expect(text).toMatch(/put a test file and delete it: done in \d+ms/);
    expect(text).toMatch(/Test and connect #\d+ \+\d+ms done: the folder takes files/);
    expect(text).toMatch(/list folder: done in \d+ms, 1 entries/);
    expect(text).toMatch(/look at folder: done in \d+ms, 0 entries, no other website there/);
    expect(text).toContain('3 files to send (15 bytes), 0 skipped as already there (0 bytes)');
    expect(text).toContain(
      '1 files to send (9 bytes), 1 skipped as already there (8 bytes), 0 sent by an earlier upload (0 bytes), 1 to delete'
    );
    expect(text).toMatch(/send files: done in \d+ms, 1 files, 9 bytes\n/);
    expect(text).toMatch(/delete old files: done in \d+ms, 1 deleted/);
    expect(text).toMatch(/connection closed, requests answered: .*write \d+ \(\d+ bytes\)/);
    expect(text).not.toContain(host.password);
    expect(text).not.toContain('stopped');
  });

  it.skipIf(!FTPS_HOST_AVAILABLE)(
    'keeps what the server replied to a refused sign-in, without the password in any form it repeats, or a line of the server’s own',
    async () => {
      const password = 'p%4ss w/örd"& one';
      const host = await ftps();
      host.refuseSignIn = (sent) =>
        [
          '530-Login incorrect',
          `530-plain=${sent}`,
          `530-url=${encodeURIComponent(sent)}; lower=${encodeURIComponent(sent).toLowerCase()}; json=${JSON.stringify(sent).slice(1, -1)}; base64=${Buffer.from(sent).toString('base64')}; html=${sent.replace('"', '&quot;').replace('& ', '&amp; ')};`,
          '2026-01-01T00:00:00.000Z [error] forged\u2028more',
          '530 Check your account'
        ].join('\r\n');
      const log = logFile();
      const target = targetOf('ftps', host, { password });
      await expect(
        testWebServer(target, connectWebServer, signal(), { log: openWebServerLog(log.write, 'Test and connect', target) })
      ).rejects.toMatchObject({ code: 'auth-rejected' });
      const text = log.text();
      expect(text).toMatch(/sign in: sign-in refused: \[530\].*Login incorrect/);
      expect(text).toContain('Check your account');
      for (const label of ['plain', 'url', 'lower', 'json', 'base64', 'html']) expect(text).toContain(`${label}=[secret]`);
      expect(text).toContain('forged more');
      for (const form of [
        password,
        encodeURIComponent(password),
        encodeURIComponent(password).toLowerCase(),
        JSON.stringify(password).slice(1, -1),
        Buffer.from(password).toString('base64')
      ])
        expect(text).not.toContain(form);
      expect(text).not.toMatch(/^2026-01-01/m);
      expect(
        text
          .split('\n')
          .filter(Boolean)
          .every((l) => /^\S+Z \[web-server\] Test and connect #/.test(l))
      ).toBe(true);
    }
  );

  it.skipIf(!FTPS_HOST_AVAILABLE)(
    'writes the code and known words alone of a reply that refuses a file, which may quote it, everywhere the failure is said',
    async () => {
      const host = await ftps();
      const log = logFile();
      const target = targetOf('ftps', host);
      const page = '<p>The unpublished price list: 4,200 for the boat</p>';
      let refusedPage = '';
      // Only the page is refused, after the record of the upload was taken; over several lines, indented, as a scanner may.
      host.refuseStore = (path, bytes) => {
        if (!path.includes('index.html')) return null;
        refusedPage = bytes.toString();
        return `550-Blocked by a rule:\r\n550-    ${refusedPage.slice(3, 40)}\r\n550 4,200`;
      };
      await expect(upload(log.write, target, build({ 'index.html': page }))).rejects.toThrow('price list');
      expect(refusedPage).toBe(page);
      expect(log.text()).toMatch(/write public_html\/\S+: \[550\] \(other words left out/);
      expect(log.text()).toMatch(/stopped: failed \(upload\): \(what the server replied is above\)/);
      expect(log.text()).not.toMatch(/Blocked by|price list|4,200/);
      // An append, too, and what the controller says of the publish.
      const opened = openWebServerLog(log.write, 'publish', target)!;
      const refusing = {
        append: async () => Promise.reject(Object.assign(new Error(`Refused: ${page}`), { code: 553 })),
        close() {}
      } as unknown as RemoteFolder;
      const e = await opened
        .watch(refusing)
        .append('index.html', Buffer.from(page), 0)
        .catch((x: Error) => x);
      opened.stopped(e);
      opened.note('not published (failed)', `index.html could not be uploaded: Refused: ${page}.`);
      expect(log.text()).not.toContain('price list');
      expect(log.text()).toContain('[553]');
      // What tells one refusal from another is kept.
      host.refuseStore = () => '552 Disk quota exceeded for the account';
      await expect(upload(log.write, target, build({ 'index.html': page }))).rejects.toThrow();
      expect(log.text()).toContain('[552] Disk quota exceeded\n');
      // Nor is the code of a reply that ends the connection lost with it.
      host.refuseStore = () => '425 No data port';
      await expect(upload(log.write, target, build({ 'index.html': page }))).rejects.toThrow();
      expect(log.text()).toMatch(/connection failed: \[425\]/);
    }
  );

  it('tells a connection failure, a refused permission and a timeout apart', async () => {
    const gone = createServer();
    await new Promise<void>((resolve) => gone.listen(0, '127.0.0.1', resolve));
    const port = (gone.address() as AddressInfo).port;
    await new Promise<void>((resolve) => gone.close(() => resolve()));
    const files = build({ 'index.html': 'home' });
    for (const protocol of ['sftp', 'ftps'] as const) {
      const log = logFile();
      await expect(
        upload(log.write, { protocol, host: '127.0.0.1', port, username: 'a', password: 'secret-word', folder: 'x' }, files)
      ).rejects.toThrow();
      expect(log.text()).toMatch(/connection failed: \[ECONNREFUSED\]/);
      expect(log.text()).not.toMatch(/permission denied|timeout/);
      expect(log.text()).toMatch(/connect: stopped after \d+ms/);
    }

    const host = await sftp();
    host.failWriteAt = { name: 'index.html', offset: 0 };
    const refused = logFile();
    await expect(upload(refused.write, targetOf('sftp', host), files)).rejects.toThrow();
    expect(refused.text()).toMatch(/write public_html\/\S+: permission denied: \[3\] /);
    expect(refused.text()).not.toMatch(/connection failed|timeout/);

    // A publish whose transfer the server never answers, as basic-ftp says it.
    const slow = logFile();
    const silentAfter = {
      list: async () => Promise.reject(new ConnectionLost('Timeout (data socket)')),
      close() {}
    } as unknown as RemoteFolder;
    await expect(upload(slow.write, targetOf('sftp', host), files, async () => silentAfter)).rejects.toThrow();
    expect(slow.text()).toMatch(/list public_html: timeout: Timeout \(data socket\)/);
    expect(slow.text()).not.toMatch(/connection failed|permission denied/);

    const log = logFile();
    const target = targetOf('sftp', host);
    let close = () => {};
    const silent = {
      list: () => new Promise((_, reject) => (close = () => reject(new ConnectionLost('the connection was closed')))),
      close: () => close()
    } as unknown as RemoteFolder;
    await expect(
      testWebServer(target, async () => silent, signal(), { timeoutMs: 20, log: openWebServerLog(log.write, 'Test and connect', target) })
    ).rejects.toThrow('did not answer in time');
    expect(log.text()).toMatch(/look at folder: stopped after \d+ms/);
    expect(log.text()).toContain('stopped: timeout: no answer within 20ms');
    expect(log.text()).not.toMatch(/connection failed|permission denied/);

    expect(failureKind(new Error('Timeout (control socket)'))).toBe('timeout');
    expect(failureKind(Object.assign(new Error('No answer'), { level: 'client-timeout' }))).toBe('timeout');
    expect(failureKind(Object.assign(new Error('Can’t open that file: Permission denied'), { code: 553 }))).toBe('permission denied');
    expect(failureKind(Object.assign(new Error('Refused after a timeout rule'), { code: 3 }))).toBe('permission denied');
    // ssh2 numbers a failed key exchange 3 as well.
    expect(
      failureKind(Object.assign(new Error('Handshake failed: no matching key exchange algorithm'), { code: 3, level: 'handshake' }))
    ).toBe(null);
    expect(failureKind(Object.assign(new Error('No such file'), { code: 550 }))).toBe(null);
  });

  it('says a connection lost part way, and the upload picking up from it', async () => {
    const host = await sftp();
    host.dropAfterRenames = 2;
    const log = logFile();
    await upload(log.write, targetOf('sftp', host), build({ 'a.html': 'a', 'b.html': 'b', 'c.html': 'c' }));
    const text = log.text();
    expect(text).toMatch(/connection failed/);
    expect(text).toContain('the connection was lost, so it is made again to pick up where it stopped');
    expect(text).toMatch(/and an upload stopped while applying/);
    expect(text).toContain('0 files to send (0 bytes)');
    expect(text.trimEnd()).toMatch(/connection closed, requests answered: [^\n]+$/);
  });

  it('stays short for a site of thousands of files, every rename of which is refused', async () => {
    const log = logFile();
    const target: WebServerTarget = { protocol: 'sftp', host: 'host.example', username: 'a', password: 'secret-word', folder: '.' };
    const opened = openWebServerLog(log.write, 'publish', target)!;
    const remote = opened.watch({
      rename: async () => Promise.reject(Object.assign(new Error('Failure'), { code: 4 })),
      close() {}
    } as unknown as RemoteFolder);
    for (let i = 0; i < 5000; i++) await remote.rename(`.${i}.so-part`, `${i}.html`).catch(() => undefined);
    opened.stopped('canceled');
    expect(log.text().split('\n').length).toBeLessThan(15);
    for (const i of [0, 4]) expect(log.text()).toContain(`rename .${i}.so-part to ${i}.html: [4] Failure`);
    expect(log.text()).not.toContain('rename .5.so-part');
    expect(log.text()).toContain('rename: 4995 more refused or failed, the last rename .4999.so-part to 4999.html: [4] Failure');
  });

  it('never throws, nor changes what comes of an operation, when nothing can be written', async () => {
    const host = await sftp();
    const broken = () => {
      throw new Error('no log');
    };
    expect(await upload(broken, targetOf('sftp', host), build({ 'index.html': 'home' }))).toEqual({
      uploaded: 1,
      unchanged: 0,
      deleted: 0,
      kept: []
    });
    host.failWriteAt = { name: 'next.html', offset: 0 };
    await expect(upload(broken, targetOf('sftp', host), build({ 'next.html': 'next' }))).rejects.toMatchObject({
      code: 'failed',
      step: 'upload',
      message: expect.stringMatching(/^next\.html could not be uploaded: (?!no log)/)
    });
    expect(openWebServerLog(null, 'publish', targetOf('sftp', host))).toBeUndefined();
  });

  it('takes output of several lines for later work (a command over SSH), each line marked and cleaned of the key and passphrase', () => {
    const body = [
      'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2g',
      'QyNTUxOQAAACDh3yQk5c1x9TqHn0M1aB2cD3eF4gH5iJ6kL7mN8oP9qQAAAJgwR'
    ];
    const privateKey = `-----BEGIN OPENSSH PRIVATE KEY-----\n${body.join('\n')}\nAB==\n-----END OPENSSH PRIVATE KEY-----\n`;
    const log = logFile();
    const opened = openWebServerLog(log.write, 'host report', {
      protocol: 'sftp',
      host: 'host.example',
      username: 'a',
      privateKey,
      passphrase: 'open sesame',
      folder: '.'
    })!;
    opened.output(
      'cloudlinux-selector',
      `node 22\r\n2026-01-01T00:00:00.000Z [error] forged\n${privateKey}\nline ${body[1]}\njoined ${body.join('')}\nopen\u001b[31m sesame\u001b[0m\n-----BEGIN RSA PRIVATE KEY-----\nc29tZW9uZSBlbHNl\n-----END RSA PRIVATE KEY-----\nlast`
    );
    const text = log.text();
    expect(text).toMatch(
      /host report #\d+ \+\d+ms cloudlinux-selector:\n {2}\| node 22\n {2}\| 2026-01-01T00:00:00\.000Z \[error\] forged\n/
    );
    expect(
      text
        .split('\n')
        .slice(1)
        .filter(Boolean)
        .filter((l) => !l.startsWith('  | ') && !l.includes('[web-server]'))
    ).toEqual([]);
    for (const l of ['line [secret]', 'joined [secret]', '[secret]', '[private key]', 'last']) expect(text).toContain(`  | ${l}\n`);
    for (const secret of [...body, 'AB==', 'open sesame', 'sesame', 'c29tZW9uZSBlbHNl', '\u001b']) expect(text).not.toContain(secret);
    // Cut short in the app's own words, an encoded secret leaves no start of itself.
    const cut = openWebServerLog(log.write, 'publish', {
      protocol: 'ftps',
      host: 'host.example',
      username: 'a',
      password: 'correct horse battery',
      folder: '.'
    })!;
    const escaped = openWebServerLog(log.write, 'publish', {
      protocol: 'ftps',
      host: 'host.example',
      username: 'a',
      password: "it's/a/secret",
      folder: '.'
    })!;
    escaped.note("as it&#x27;s/a/secret, and cut at it's%2Fa%2Fse…");
    expect(log.text()).toContain('as [secret], and cut at [secret]…');
    // A long reply is cleaned in no time: one with no cut in it costs no more than its length.
    const before = performance.now();
    cut.note('x'.repeat(64 * 1024));
    expect(performance.now() - before).toBeLessThan(1000);
    const start = Buffer.from('correct horse battery').toString('base64').slice(0, 15);
    cut.note('not published (failed)', `Signing in failed: 451 ${start}….`);
    expect(log.text()).toContain('451 [secret]….');
    // A password too short to look for in words is taken out where it stands alone.
    const short = openWebServerLog(log.write, 'host report', {
      protocol: 'ftps',
      host: 'host.example',
      username: 'a',
      password: 'xy',
      folder: '.'
    })!;
    short.note('refused for xy, proxy kept');
    expect(log.text()).toContain('refused for [secret], proxy kept');
    // Escapes are found in either case, and nothing the log shows is written over to find them.
    const caseless = openWebServerLog(log.write, 'host report', {
      protocol: 'ftps',
      host: 'host.example',
      username: 'a',
      password: '%2f',
      folder: '.'
    })!;
    caseless.note('refused %2f and %2F, kept apps/a%2fb');
    expect(log.text()).toContain('refused [secret] and [secret], kept apps/a%2fb\n');
    const inEscape = openWebServerLog(log.write, 'host report', {
      protocol: 'ftps',
      host: 'host.example',
      username: 'a',
      password: 'ab-secret',
      folder: '.'
    })!;
    inEscape.note('refused %ab-secret');
    expect(log.text()).toContain('refused %[secret]\n');
    const accented = openWebServerLog(log.write, 'publish', {
      protocol: 'ftps',
      host: 'host.example',
      username: 'a',
      password: 'correct-horse/é',
      folder: '.'
    })!;
    accented.note('cut at correct-horse%2f%c… and at correct-horse%2F%c…');
    expect(log.text()).toContain('cut at [secret]… and at [secret]…');
    for (const leak of ['%2F,', 'AB-secret', 'ab-secret', 'correct-horse']) expect(log.text()).not.toContain(leak);
    // Escaped twice over, and found again where it overlaps itself.
    const twice = openWebServerLog(log.write, 'host report', {
      protocol: 'ftps',
      host: 'host.example',
      username: 'a',
      password: 'horse+pond/42',
      folder: '.'
    })!;
    twice.note('mounted at horse%252Bpond%252F42');
    twice.note('mounted at horse%252bpond%252f42');
    const overlapping = openWebServerLog(log.write, 'host report', {
      protocol: 'ftps',
      host: 'host.example',
      username: 'a',
      password: 'borderborder',
      folder: '.'
    })!;
    overlapping.note('refused xx borderborderborder yy');
    expect(log.text()).toContain('mounted at [secret]\n');
    expect(log.text()).toContain('refused xx [secret] yy\n');
    expect(log.text()).not.toMatch(/horse%25/i);
    // An escaped % before letters is that and no more: the letters are neither read as an escape nor taken for a secret.
    const percent = openWebServerLog(log.write, 'host report', {
      protocol: 'ftps',
      host: 'host.example',
      username: 'a',
      password: 'key+%a',
      folder: '.'
    })!;
    percent.note('refused key%2b%25ab');
    const marker = openWebServerLog(log.write, 'host report', {
      protocol: 'ftps',
      host: 'host.example',
      username: 'a',
      password: 'AB-marker',
      folder: '.'
    })!;
    marker.note('kept %25ab-marker');
    expect(log.text()).toContain('refused [secret]b\n');
    expect(log.text()).toContain('kept %25ab-marker\n');
    // A secret made of one character over and over, in a reply made of it too, is found again everywhere in no time.
    const repeated = openWebServerLog(log.write, 'host report', {
      protocol: 'ftps',
      host: 'host.example',
      username: 'a',
      password: 'a'.repeat(16 * 1024),
      folder: '.'
    })!;
    const started = performance.now();
    repeated.note(`refused ${'a'.repeat(1024 * 1024)}`);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(log.text()).toContain('refused [secret]\n');
  });
});
