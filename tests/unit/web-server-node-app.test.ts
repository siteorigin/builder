/**
 * Setting up and keeping the Node.js app a full site is published to through CloudLinux's Node.js selector over SSH
 * (#3341), against a local SFTP server whose account answers the selector's commands as a stateful fake
 * (fixtures/cloudlinux-selector.ts, recorded output): the first publish makes the app's folder and creates the app,
 * later ones change what the build needs changed and restart it through the selector, another app at the address is
 * never taken over, an app that isn't this project's is changed only at the author's word, a create whose answer was
 * lost is found rather than made twice, and every command and how it went is in the log, with no secret in it.
 */
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DeployFile } from '../../src/main/hosting/provider';
import {
  appFolderMissingMessage,
  ExistingSiteError,
  inspectWebServer,
  testWebServer,
  uploadToWebServer,
  WebServerError,
  type RemoteRun,
  type WebServerTarget,
  type WebServerUploadRequest
} from '../../src/main/hosting/web-server';
import { connectWebServer } from '../../src/main/hosting/web-server-connect';
import { openWebServerLog } from '../../src/main/hosting/web-server-log';
import {
  createCommand,
  newestUsable,
  nodeAppHost,
  nodeAppWanted,
  planNodeApp,
  readSelectorReply,
  restartCommand,
  selectorCommand,
  setCommand,
  type NodeAppWanted
} from '../../src/main/hosting/web-server-node-app';
import type { HostProbe } from '../../src/main/hosting/web-server-probe';
import { NODE_APP_RESTART_FILE, WEB_SERVER_STARTUP_FILE, webServerNodeReport, type WebServerExistingApp } from '@shared/web-server-app';
import { NODE_SERVER_MIN_VERSION } from '@shared/deploy-target';
import { ACCOUNT, APP_SECRETS, fakeSelector, SELECTOR_COMMAND, type FakeApp } from './fixtures/cloudlinux-selector';
import { serverFacts } from './fixtures/web-server-node';
import { startSftpHost, type SftpHost } from './sftp-test-server';

const PASSWORD = 'node-app-password-for-tests';
const APP = 'apps/books';
/** Short deadlines, so a command that never answers is given up on in a test's time. */
const QUICK = { shell: 2000, folders: 2000, selector: 2000, change: 400 };

const closing: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

function build(site: Record<string, string>): DeployFile[] {
  return Object.entries(site).map(([path, text]) => {
    const bytes = Buffer.from(text);
    return {
      path,
      size: bytes.length,
      sha1: createHash('sha1').update(bytes).digest('hex'),
      sha256: createHash('sha256').update(bytes).digest('hex'),
      read: async () => bytes
    };
  });
}

/** A full site's build, as it is laid out in the app's folder. */
const SITE = build({
  [WEB_SERVER_STARTUP_FILE]: "import('./index.js');\n",
  'package.json': '{"type":"module"}\n',
  'index.js': 'export {};\n',
  'prerendered/index.html': '<h1>Books</h1>'
});

/**
 * The cPanel account `books` over SFTP, its sessions starting in /home/books, whose selector is `selector`: each command
 * it is asked to run is in the server's requests too, in order with the files.
 */
async function account(selector = fakeSelector(), opts: { start?: string } = {}) {
  const host = await startSftpHost({ username: ACCOUNT.username, password: PASSWORD, ident: 'OpenSSH_8.0' });
  closing.push(() => host.close());
  host.home = opts.start ?? ACCOUNT.home;
  mkdirSync(join(host.root, 'home/books/public_html'), { recursive: true });
  host.exec = (command) => {
    host.requests.push(`EXEC ${command}`);
    return selector.exec(command);
  };
  const target: WebServerTarget = {
    protocol: 'sftp',
    host: '127.0.0.1',
    port: host.port,
    username: host.username,
    password: PASSWORD,
    folder: APP,
    trustedFingerprint: host.fingerprint
  };
  const wanted = nodeAppWanted(APP, 'https://books.example')!;
  const log: string[] = [];
  const publish = (extra: Partial<WebServerUploadRequest> & { approved?: string | null; wanted?: NodeAppWanted; sure?: boolean } = {}) => {
    const { approved = null, wanted: want = wanted, sure = true, ...rest } = extra;
    return uploadToWebServer(
      {
        target,
        files: SITE,
        signal: new AbortController().signal,
        app: true,
        nodeApp: { wanted: want, owner: 'project-1', approved, sure },
        existingSite: { owner: 'project-1', replace: approved !== null, backup: async () => {} },
        selectorTimeouts: QUICK,
        log: openWebServerLog((entry) => void log.push(entry), 'publish', target),
        ...rest
      },
      connectWebServer
    );
  };
  const folder = join(host.root, 'home/books', APP);
  return { host, selector, target, wanted, publish, folder, log };
}

const failure = async (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error('it went ahead');
    },
    (e: unknown) => e as WebServerError
  );

/** The server's requests that sent a file into place or ran one of the selector's changes, in order. */
const steps = (host: SftpHost) =>
  host.requests
    .filter((r) => /^EXEC cloudlinux-selector (create|set|restart) /.test(r) || (/^RENAME /.test(r) && !r.includes('.siteorigin-publish')))
    .map((r) => (r.startsWith('EXEC') ? r.split(' ')[2] : 'file'));

const fakeApp = (extra: Partial<FakeApp> = {}): FakeApp => ({
  domain: 'books.example',
  uri: '',
  version: '22.18.0',
  startup: WEB_SERVER_STARTUP_FILE,
  mode: 'production',
  status: 'started',
  ...extra
});

/** The startup file cPanel's Setup Node.js App writes when it creates an app. */
const CPANEL_STUB = "require('http').createServer((q, r) => r.end('It works!')).listen(process.env.PORT);\n";
/** The record of the app's folder, as the server has it. */
const recordOf = (folder: string) =>
  JSON.parse(readFileSync(join(folder, '.siteorigin-publish.json'), 'utf8')) as {
    owner?: string;
    app?: true;
    files: Record<string, unknown>;
  };
const unconfirmed =
  'SiteOrigin Builder asked the server’s Node.js selector to set up the app, but had no answer it could read, so nothing was published. Publish again: SiteOrigin Builder looks for the app first, and goes on with it if it was set up.';

describe('the selector’s commands and answers', () => {
  it('gives every value of the app’s as a single-quoted --flag=value word, and refuses one the shell would change', () => {
    const wanted = nodeAppWanted('apps/my books', 'https://books.example/shop')!;
    expect(createCommand(wanted, '24')).toBe(
      "cloudlinux-selector create --json --interpreter nodejs --app-root='apps/my books' --domain='books.example' --app-uri='shop' --version='24' --app-mode='production' --startup-file='app.cjs'"
    );
    expect(createCommand(nodeAppWanted(APP, 'https://books.example')!, '22')).toContain("--app-uri=''");
    expect(setCommand(APP, { version: '24', startupFile: null, address: null })).toBe(
      "cloudlinux-selector set --json --interpreter nodejs --app-root='apps/books' --new-version='24'"
    );
    expect(setCommand(APP, { version: null, startupFile: 'app.cjs', address: { domain: 'books.example', path: 'v2' } })).toBe(
      "cloudlinux-selector set --json --interpreter nodejs --app-root='apps/books' --startup-file='app.cjs' --new-domain='books.example' --new-app-uri='v2'"
    );
    expect(restartCommand('-books')).toBe("cloudlinux-selector restart --json --interpreter nodejs --app-root='-books'");
    for (const root of ["it's", 'books!', 'a\\b']) expect(() => selectorCommand('restart', root)).toThrow();
  });

  it('takes success only as the selector says it, and says a failure in its own few words, never the selector’s', () => {
    const run = (stdout: string, code: number | null = 0, truncated = false): RemoteRun => ({ stdout, stderr: '', code, truncated });
    expect(readSelectorReply(run('Last login: today\n{"result": "success", "timestamp": 1508666792.86}\n'))).toEqual({ ok: true });
    expect(readSelectorReply(run('{"result": "success"}', 1))).toMatchObject({ ok: false });
    expect(readSelectorReply(run('{"result": "success"}', 0, true))).toEqual({
      ok: false,
      why: 'its answer was too long to read',
      sure: false
    });
    expect(readSelectorReply(run('Traceback (most recent call last):', 1))).toEqual({
      ok: false,
      why: 'it stopped with exit status 1',
      sure: true
    });
    expect(readSelectorReply(run('', 0))).toEqual({ ok: false, why: 'its answer wasn’t one it gives', sure: false });
    expect(readSelectorReply(run('{"result": "Error: something went wrong"}', 0))).toEqual({
      ok: false,
      why: 'it answered with an error (exit status 0)',
      sure: false
    });
    expect(readSelectorReply(run('{"result": "Stopped"}', null))).toEqual({
      ok: false,
      why: 'it answered with an error (exit status unknown)',
      sure: false
    });
    const said = readSelectorReply(
      run(JSON.stringify({ result: `Permission denied: /home/books/.env holds ${APP_SECRETS[1]}`, context: { secret: APP_SECRETS[0] } }), 1)
    );
    expect(said).toEqual({ ok: false, why: 'it answered with an error: permission denied (exit status 1)', sure: true });
    expect(readSelectorReply(run('{"result": "Domain shop.example is not owned by user books"}', 1))).toMatchObject({
      why: 'it answered with an error: the domain isn’t one of this account’s (exit status 1)'
    });
    expect(readSelectorReply(run('{"result": "Something else at /home/books/private"}', 1))).toMatchObject({
      why: 'it answered with an error (exit status 1)'
    });
  });
});

describe('what a publish does about the app', () => {
  const host = (apps: WebServerExistingApp[], versions = serverFacts().versions!) => ({
    managed: true as const,
    apps,
    version: newestUsable(versions, NODE_SERVER_MIN_VERSION)!,
    homes: [ACCOUNT.home]
  });
  const existing = (extra: Partial<WebServerExistingApp> = {}): WebServerExistingApp => ({
    root: APP,
    domain: 'books.example',
    path: '',
    version: '22.18.0',
    startupFile: 'app.cjs',
    mode: 'production',
    running: true,
    ...extra
  });
  const wanted = nodeAppWanted(APP, 'https://books.example')!;

  it('creates the app on the newest Node.js the host offers that the build surely runs on', () => {
    // 24 is installed but not enabled, so 22.18.0 is the newest an app may use.
    expect(planNodeApp(host([]), wanted)).toEqual({ do: 'create', version: '22' });
    const versions = [
      { name: '22', full: null, enabled: true },
      { name: '20', full: '20.19.0', enabled: true },
      { name: '24', full: '24.5.0', enabled: true },
      { name: '26', full: null, enabled: false }
    ];
    expect(newestUsable(versions, NODE_SERVER_MIN_VERSION)).toMatchObject({ name: '24' });
    // A 22 that doesn't say which release it is may be older than the build needs.
    expect(newestUsable(versions.slice(0, 2), NODE_SERVER_MIN_VERSION)).toBeNull();
  });

  it('never takes over another app at the address, and changes only what the build needs of the one in the folder', () => {
    const other = existing({ root: 'apps/old', version: '18.20.8', startupFile: 'server.mjs' });
    const refused = planNodeApp(host([other]), wanted);
    expect(refused).toMatchObject({ do: 'refuse' });
    expect(refused.do === 'refuse' && refused.message).toBe(
      'books.example is already the address of another app on the server, in the folder apps/old (Node.js 18.20.8, starting from server.mjs, at books.example, production), so nothing was published. Choose another address, set the App folder to apps/old to publish to that app instead (SiteOrigin Builder asks before changing it), or remove that app in cPanel’s Setup Node.js App first.'
    );
    // The same address on another domain, or a path below it, is another address.
    expect(
      planNodeApp(host([existing({ root: 'apps/old', domain: 'shop.example' }), existing({ root: 'apps/v1', path: 'v1' })]), wanted)
    ).toMatchObject({ do: 'create' });
    expect(planNodeApp(host([existing()]), wanted)).toMatchObject({ do: 'keep', changes: null });
    expect(planNodeApp(host([existing({ domain: 'BOOKS.example' })]), wanted)).toMatchObject({ do: 'keep', changes: null });
    expect(planNodeApp(host([existing({ version: '20.19.0', startupFile: 'server.js', path: 'old' })]), wanted)).toMatchObject({
      do: 'keep',
      changes: { version: '22', startupFile: 'app.cjs', address: { domain: 'books.example', path: '' } }
    });
    // A version that may be older than the build needs is changed, and one the selector doesn't say is too.
    expect(planNodeApp(host([existing({ version: '22' })]), wanted)).toMatchObject({
      changes: { version: '22', startupFile: null, address: null }
    });
    expect(planNodeApp(host([existing({ version: null })]), wanted)).toMatchObject({ changes: { version: '22' } });
  });

  it('sets the app up itself only where the selector is usable and the upload’s folder is the app’s folder below the home folder', () => {
    const probe = (extra: Partial<HostProbe> = {}, facts = serverFacts()): HostProbe => ({
      report: webServerNodeReport(facts),
      software: null,
      checks: [],
      appsLeftOut: 0,
      homeReal: ACCOUNT.home,
      startReal: ACCOUNT.home,
      ...extra
    });
    expect(nodeAppHost(probe(), APP, wanted)).toMatchObject({ managed: true, version: { name: '22' }, homes: [ACCOUNT.home] });
    expect(nodeAppHost(probe(), `${ACCOUNT.home}/${APP}`, wanted)).toMatchObject({ managed: true });
    // The home folder reached through a link is the same home.
    expect(nodeAppHost(probe({ homeReal: '/home2/books', startReal: '/home2/books' }), `/home2/books/${APP}`, wanted)).toMatchObject({
      managed: true,
      homes: [ACCOUNT.home, '/home2/books']
    });
    // A session that starts somewhere else names another folder by the same path; so does another path.
    expect(nodeAppHost(probe({ startReal: `${ACCOUNT.home}/public_html` }), APP, wanted)).toEqual({ managed: false, why: null });
    expect(nodeAppHost(probe(), 'apps/other', wanted)).toEqual({ managed: false, why: null });
    expect(nodeAppHost(probe({ startReal: null }), APP, wanted)).toEqual({ managed: false, why: null });
    // No commands, or no Node.js the build runs on: cPanel's own setup.
    expect(
      nodeAppHost(
        probe({}, serverFacts({ commands: false, selector: null, versions: null, apps: null, home: null, folder: null })),
        APP,
        wanted
      )
    ).toEqual({ managed: false, why: null });
    expect(nodeAppHost(probe({}, serverFacts({ versions: [{ name: '20', full: '20.19.0', enabled: true }] })), APP, wanted)).toEqual({
      managed: false,
      why: null
    });
    // A folder whose name the shell would change: said, as it is the one thing the author can change.
    const quoted = nodeAppWanted("apps/bob's", 'https://books.example')!;
    expect(nodeAppHost(probe(), "apps/bob's", quoted)).toMatchObject({ managed: false, why: expect.stringContaining("a ' or ! in it") });
  });
});

describe('publishing to an app the selector sets up (#3341)', () => {
  it('makes the folder, creates the app, uploads, and restarts it through the selector, with no restart file', async () => {
    const { host, selector, publish, folder } = await account();
    expect(await publish()).toMatchObject({ uploaded: SITE.length });
    expect(selector.changes()).toEqual([
      "cloudlinux-selector create --json --interpreter nodejs --app-root='apps/books' --domain='books.example' --app-uri='' --version='24' --app-mode='production' --startup-file='app.cjs'",
      "cloudlinux-selector restart --json --interpreter nodejs --app-root='apps/books'"
    ]);
    expect(selector.apps.get(APP)).toEqual(fakeApp({ version: '24.5.0' }));
    // The folder made a part at a time below the home folder, before the app was created in it.
    expect(host.requests.filter((r) => r.startsWith('MKDIR') && !r.startsWith('MKDIR /home/books/apps/books/'))).toEqual([
      'MKDIR /home/books/apps',
      'MKDIR /home/books/apps/books'
    ]);
    expect(host.requests.findIndex((r) => r.startsWith('MKDIR /home/books/apps/books'))).toBeLessThan(
      host.requests.findIndex((r) => r.includes('selector create'))
    );
    expect(readFileSync(join(folder, WEB_SERVER_STARTUP_FILE), 'utf8')).toBe("import('./index.js');\n");
    // Restarted once the record of the files was final, and never by a restart file.
    expect(steps(host).at(-1)).toBe('restart');
    expect(host.requests.findLastIndex((r) => r.startsWith('RENAME') && r.endsWith('/.siteorigin-publish.json'))).toBeLessThan(
      host.requests.findIndex((r) => r.includes('selector restart'))
    );
    expect(existsSync(join(folder, NODE_APP_RESTART_FILE))).toBe(false);

    // Again: the app found as the build needs it, nothing changed, and restarted again.
    expect(await publish()).toMatchObject({ uploaded: 0, unchanged: SITE.length });
    expect(selector.changes('create')).toHaveLength(1);
    expect(selector.changes('set')).toEqual([]);
    expect(selector.changes('restart')).toHaveLength(2);
  });

  it('creates the app at a path below the domain', async () => {
    const { selector, publish } = await account();
    await publish({ wanted: nodeAppWanted(APP, 'https://books.example/shop')! });
    expect(selector.apps.get(APP)).toMatchObject({ domain: 'books.example', uri: 'shop' });
  });

  it('changes this project’s app as a later build needs: its Node.js before the files go up, its startup file and address after', async () => {
    const { host, selector, publish, wanted } = await account(fakeSelector({ versions: { '22.18.0': 'enabled', '24.5.0': 'disabled' } }));
    await publish();
    expect(selector.apps.get(APP)).toMatchObject({ version: '22.18.0' });
    // The host enables Node.js 24, and a later Builder's build needs it, starts from another file, and answers at another path.
    selector.versions['24.5.0'] = 'enabled';
    const later = { ...wanted, minNode: '24.0.0', startupFile: 'start.cjs', path: 'v2' };
    const before = host.requests.length;
    const changed = selector.changes().length;
    const files = [...SITE, ...build({ 'start.cjs': "import('./index.js');\n" })];
    expect(await publish({ wanted: later, files })).toMatchObject({ uploaded: 1 });
    expect(selector.changes().slice(changed)).toEqual([
      "cloudlinux-selector set --json --interpreter nodejs --app-root='apps/books' --new-version='24'",
      "cloudlinux-selector set --json --interpreter nodejs --app-root='apps/books' --startup-file='start.cjs' --new-domain='books.example' --new-app-uri='v2'",
      "cloudlinux-selector restart --json --interpreter nodejs --app-root='apps/books'"
    ]);
    expect(steps({ ...host, requests: host.requests.slice(before) } as SftpHost)).toEqual(['set', 'file', 'set', 'restart']);
    expect(selector.apps.get(APP)).toEqual(fakeApp({ version: '24.5.0', startup: 'start.cjs', uri: 'v2' }));
  });

  it('never takes over another app at the address: nothing is made, created or sent', async () => {
    const { host, selector, publish } = await account(
      fakeSelector({ apps: { 'apps/old': fakeApp({ version: '20.19.0', startup: 'server.js', mode: 'development' }) } })
    );
    const e = await failure(publish());
    expect(e).toBeInstanceOf(WebServerError);
    expect(e).toMatchObject({ code: 'invalid', step: 'app' });
    expect(e.message).toMatch(
      /^books\.example is already the address of another app on the server, in the folder apps\/old \(Node\.js 20\.19\.0, starting from server\.js, at books\.example, development\)/
    );
    expect(selector.changes()).toEqual([]);
    expect(host.requests.filter((r) => /^(MKDIR|OPEN w|RENAME)/.test(r))).toEqual([]);
  });

  it('changes an app that isn’t this project’s only at the author’s word, for the app as they were shown it', async () => {
    const theirs = fakeApp({ version: '20.19.0', startup: 'server.js', mode: 'development' });
    const { host, selector, publish, folder } = await account(fakeSelector({ apps: { [APP]: theirs } }));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'server.js'), 'their own app');
    const asked = await failure(publish());
    expect(asked).toBeInstanceOf(ExistingSiteError);
    expect(asked.message).toBe(
      'The folder apps/books on the server is already an app in cPanel’s Setup Node.js App (Node.js 20.19.0, starting from server.js, at books.example, development), so nothing was published. Replace it to publish there: SiteOrigin Builder changes the app to Node.js 24, starting from app.cjs, publishes the site into it and restarts it, and backs up the files it replaces first.'
    );
    expect(selector.changes()).toEqual([]);
    expect(host.requests.filter((r) => /^(OPEN w|RENAME)/.test(r))).toEqual([]);
    const seen = (asked as ExistingSiteError).app!;
    // The author's word for another app than this one is no word for it.
    expect(await failure(publish({ approved: seen.replace('20.19.0', '18.20.8') }))).toBeInstanceOf(ExistingSiteError);
    await publish({ approved: seen });
    expect(selector.apps.get(APP)).toEqual({ ...theirs, version: '24.5.0', startup: WEB_SERVER_STARTUP_FILE });
    // Its mode is the author's: only what the build needs is changed. Their own file is left where it is.
    expect(readFileSync(join(folder, 'server.js'), 'utf8')).toBe('their own app');
  });

  it('asks before the first publish to an app set up by hand, though it is as the build needs, then keeps it as this project’s', async () => {
    const { host, selector, publish, folder } = await account(fakeSelector({ apps: { [APP]: fakeApp({ version: '22.18.0' }) } }));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, WEB_SERVER_STARTUP_FILE), CPANEL_STUB);
    const asked = await failure(publish());
    expect(asked).toBeInstanceOf(ExistingSiteError);
    expect(asked.message).toBe(
      'The folder apps/books on the server is already an app in cPanel’s Setup Node.js App (Node.js 22.18.0, starting from app.cjs, at books.example, production), so nothing was published. Replace it to publish there: SiteOrigin Builder publishes the site into it and restarts it, and backs up the files it replaces first.'
    );
    expect(selector.changes()).toEqual([]);
    expect(host.requests.filter((r) => /^(OPEN w|RENAME)/.test(r))).toEqual([]);
    expect(readFileSync(join(folder, WEB_SERVER_STARTUP_FILE), 'utf8')).toBe(CPANEL_STUB);
    // At the author's word: published to, nothing changed.
    await publish({ approved: (asked as ExistingSiteError).app! });
    expect(selector.changes()).toEqual(["cloudlinux-selector restart --json --interpreter nodejs --app-root='apps/books'"]);
    expect(recordOf(folder)).toMatchObject({ owner: 'project-1', app: true });
    // A later build needs Node.js 24: the app is this project's now, its record holding the file it starts from.
    await publish({ wanted: { ...nodeAppWanted(APP, 'https://books.example')!, minNode: '24.0.0' } });
    expect(selector.changes('set')).toEqual([
      "cloudlinux-selector set --json --interpreter nodejs --app-root='apps/books' --new-version='24'"
    ]);
  });

  it('takes a static site’s record of this project as no word for an app put in its folder', async () => {
    const { selector, publish, folder } = await account(
      fakeSelector({ apps: { [APP]: fakeApp({ version: '20.19.0', startup: 'server.cjs' }) } })
    );
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'server.cjs'), 'listen();');
    writeFileSync(
      join(folder, '.siteorigin-publish.json'),
      JSON.stringify({ version: 1, owner: 'project-1', files: { 'server.cjs': { sha256: 'a'.repeat(64), size: 9 } } })
    );
    expect(await failure(publish())).toBeInstanceOf(ExistingSiteError);
    expect(selector.changes()).toEqual([]);
  });

  it('goes on with the app the author agreed to when the connection drops once its Node.js is changed, never asking again', async () => {
    const theirs = fakeApp({ version: '20.19.0', startup: 'server.js' });
    const selector = fakeSelector({ apps: { [APP]: theirs } });
    const { publish } = await account(selector);
    const seen = ((await failure(publish())) as ExistingSiteError).app!;
    // Changed to Node.js 24, then the connection dropped before the answer: the app found again is the one agreed to, as changed.
    selector.next.set = { after: 'drop' };
    expect(await publish({ approved: seen, reconnects: 1 })).toMatchObject({ uploaded: SITE.length });
    expect(selector.changes('set')).toEqual([
      "cloudlinux-selector set --json --interpreter nodejs --app-root='apps/books' --new-version='24'",
      "cloudlinux-selector set --json --interpreter nodejs --app-root='apps/books' --startup-file='app.cjs'"
    ]);
    expect(selector.apps.get(APP)).toEqual({ ...theirs, version: '24.5.0', startup: WEB_SERVER_STARTUP_FILE });
  });

  it('asks again about an app put in the folder in place of the one agreed to while the connection was down', async () => {
    const theirs = fakeApp({ version: '20.19.0', startup: 'server.js' });
    const selector = fakeSelector({ apps: { [APP]: theirs } });
    const { host, publish } = await account(selector);
    const seen = ((await failure(publish())) as ExistingSiteError).app!;
    // Changed to Node.js 24, then, with the connection down, another app set up there on 22 starting from app.cjs.
    host.exec = (command) => {
      host.requests.push(`EXEC ${command}`);
      if (!command.startsWith('cloudlinux-selector set ')) return selector.exec(command);
      selector.exec(command);
      selector.apps.set(APP, fakeApp({ version: '22.18.0' }));
      return 'drop';
    };
    expect(await failure(publish({ approved: seen, reconnects: 1 }))).toBeInstanceOf(ExistingSiteError);
    expect(selector.changes('restart')).toEqual([]);
  });

  it('knows its own app by a record an upload left under its temporary name or moved aside', async () => {
    const selector = fakeSelector({ versions: { '22.18.0': 'enabled', '24.5.0': 'disabled' } });
    const { publish, folder } = await account(selector);
    await publish();
    renameSync(join(folder, '.siteorigin-publish.json'), join(folder, '.siteorigin-publish.json.old'));
    selector.versions['24.5.0'] = 'enabled';
    await publish({ wanted: { ...nodeAppWanted(APP, 'https://books.example')!, minNode: '24.0.0' } });
    expect(selector.apps.get(APP)).toMatchObject({ version: '24.5.0' });
    expect(recordOf(folder)).toMatchObject({ owner: 'project-1', app: true });
  });

  it('keeps the file the app starts from until the selector starts it from the build’s new one, and finishes the change on the next publish without asking', async () => {
    const selector = fakeSelector();
    const { publish, folder } = await account(selector);
    await publish();
    const later = { ...nodeAppWanted(APP, 'https://books.example')!, startupFile: 'start.cjs' };
    const files = [...SITE.filter((f) => f.path !== WEB_SERVER_STARTUP_FILE), ...build({ 'start.cjs': "import('./index.js');\n" })];
    selector.next.set = { instead: { stdout: '{"result": "Permission denied"}', code: 1 } };
    expect(await failure(publish({ wanted: later, files }))).toMatchObject({ step: 'restart', live: true });
    // Still started from app.cjs, which is still there, and still this project's by its record.
    expect(selector.apps.get(APP)).toMatchObject({ startup: WEB_SERVER_STARTUP_FILE });
    expect(readFileSync(join(folder, WEB_SERVER_STARTUP_FILE), 'utf8')).toBe("import('./index.js');\n");
    expect(Object.keys(recordOf(folder).files)).toContain(WEB_SERVER_STARTUP_FILE);
    await publish({ wanted: later, files });
    expect(selector.apps.get(APP)).toMatchObject({ startup: 'start.cjs' });
    expect(existsSync(join(folder, WEB_SERVER_STARTUP_FILE))).toBe(true);
    // Started from the new file now: the old one goes with the next publish.
    await publish({ wanted: later, files });
    expect(existsSync(join(folder, WEB_SERVER_STARTUP_FILE))).toBe(false);
    expect(Object.keys(recordOf(folder).files)).not.toContain(WEB_SERVER_STARTUP_FILE);
  });

  it('says a Node.js change the selector refused as nothing published, and goes on with one whose answer was lost', async () => {
    const selector = fakeSelector({ versions: { '22.18.0': 'enabled', '24.5.0': 'disabled' } });
    const { host, publish } = await account(selector);
    await publish();
    selector.versions['24.5.0'] = 'enabled';
    const later = { ...nodeAppWanted(APP, 'https://books.example')!, minNode: '24.0.0' };
    const files = [...SITE.filter((f) => f.path !== 'index.js'), ...build({ 'index.js': 'export const v = 2;\n' })];
    selector.next.set = { instead: { stdout: '{"result": "Version 24 is not enabled for this user"}', code: 1 } };
    const before = host.requests.length;
    const e = await failure(publish({ wanted: later, files }));
    expect(e).toMatchObject({ code: 'failed', step: 'app' });
    expect(e.message).toBe(
      'The server’s Node.js selector couldn’t change the app to Node.js 24 (it answered with an error: that Node.js version can’t be used (exit status 1)), so nothing was published. Publish again, or change the app’s Node.js version in cPanel’s Setup Node.js App.'
    );
    expect(host.requests.slice(before).filter((r) => /^(OPEN w|RENAME)/.test(r))).toEqual([]);
    // Changed, though its answer never came: found changed, and the publish goes on.
    selector.next.set = { after: 'hang' };
    expect(await publish({ wanted: later, files })).toMatchObject({ uploaded: 1 });
    expect(selector.apps.get(APP)).toMatchObject({ version: '24.5.0' });
  });

  it('says a failed create in its own words, with nothing uploaded and no secret repeated', async () => {
    const selector = fakeSelector();
    const { host, publish, log } = await account(selector);
    selector.next.create = {
      instead: {
        stdout: JSON.stringify({ result: `Domain books.example is not owned by user books; DATABASE_URL=${APP_SECRETS[1]}`, timestamp: 1 }),
        code: 1
      }
    };
    const e = await failure(publish());
    expect(e).toMatchObject({ code: 'failed', step: 'app' });
    expect(e.message).toBe(
      'The server’s Node.js selector couldn’t set up the app (it answered with an error: the domain isn’t one of this account’s (exit status 1)), so nothing was published. Check the app’s folder and address, or set up the app in cPanel’s Setup Node.js App first.'
    );
    expect(selector.changes('restart')).toEqual([]);
    // Nothing of the site sent: the folder was claimed for this project before the create, and the claim taken back.
    expect(host.requests.filter((r) => /^(OPEN w|RENAME)/.test(r))).toEqual([
      `OPEN w /home/books/${APP}/.siteorigin-publish.json.part`,
      `RENAME /home/books/${APP}/.siteorigin-publish.json.part -> /home/books/${APP}/.siteorigin-publish.json`
    ]);
    expect(existsSync(join(host.root, 'home/books', APP, '.siteorigin-publish.json'))).toBe(false);
    expect(log.join('\n')).not.toContain(APP_SECRETS[1]);
  });

  it('never goes on with an app listed at the folder after the selector refused to create it, and asks about it on the next publish', async () => {
    const selector = fakeSelector();
    const { host, publish, folder } = await account(selector);
    // Refused, as an app was set up there by hand in the meantime.
    host.exec = (command) => {
      host.requests.push(`EXEC ${command}`);
      if (!command.startsWith('cloudlinux-selector create ')) return selector.exec(command);
      selector.apps.set(APP, fakeApp({ version: '24.5.0' }));
      return { stdout: '{"result": "Application apps/books already exists"}', code: 1 };
    };
    const e = await failure(publish());
    expect(e).toMatchObject({ code: 'failed', step: 'app' });
    expect(e.message).toMatch(
      /^The server’s Node\.js selector couldn’t set up the app \(it answered with an error: something already has that folder or address/
    );
    expect(selector.changes('restart')).toEqual([]);
    expect(host.requests.filter((r) => /^(OPEN w|RENAME)/.test(r) && !r.includes('.siteorigin-publish'))).toEqual([]);
    // The claim of an empty folder is no word for it, the app being there all the same.
    expect(await failure(publish())).toBeInstanceOf(ExistingSiteError);
    expect(existsSync(join(folder, '.siteorigin-publish.json'))).toBe(false);
  });

  it('finds an app whose create answer was lost and carries on with it, never creating a second', async () => {
    const selector = fakeSelector();
    const { publish } = await account(selector);
    // Created, then the connection dropped before the answer: the next connection finds it.
    selector.next.create = { after: 'drop' };
    expect(await publish({ reconnects: 1 })).toMatchObject({ uploaded: SITE.length });
    expect(selector.changes('create')).toHaveLength(1);
    expect(selector.changes('restart')).toHaveLength(1);
    expect(selector.apps.get(APP)).toEqual(fakeApp({ version: '24.5.0' }));
  });

  it('finds the app its create made on the next publish, though the publish that created it ended without the answer', async () => {
    const selector = fakeSelector();
    const { publish, folder } = await account(selector);
    selector.next.create = { after: 'drop' };
    expect(await failure(publish({ reconnects: 0 }))).toMatchObject({ code: 'failed' });
    // The folder was claimed for this project before the create: the app found there is the one asked for.
    expect(recordOf(folder)).toEqual({ version: 1, owner: 'project-1', app: true, files: {} });
    expect(await publish()).toMatchObject({ uploaded: SITE.length });
    expect(selector.changes('create')).toHaveLength(1);
    expect(selector.changes('restart')).toHaveLength(1);
  });

  it('never asks for a second create on a connection made again, when the first isn’t listed', async () => {
    const selector = fakeSelector();
    const { publish } = await account(selector);
    // The connection dropped as the create was asked for, before it was done.
    selector.next.create = { instead: 'drop' };
    const e = await failure(publish({ reconnects: 1 }));
    expect(e).toMatchObject({ code: 'failed', step: 'app', message: unconfirmed });
    expect(selector.changes('create')).toHaveLength(1);
  });

  it('carries on with an app created though its answer never came, and stops when the selector doesn’t list one', async () => {
    const done = fakeSelector();
    const at = await account(done);
    done.next.create = { after: 'hang' };
    expect(await at.publish()).toMatchObject({ uploaded: SITE.length });
    expect(done.changes('create')).toHaveLength(1);

    // Another app listed, at another address, is no sign the create was done.
    const lost = fakeSelector({ apps: { 'apps/shop': fakeApp({ uri: 'shop' }) } });
    const other = await account(lost);
    lost.next.create = { instead: 'hang' };
    const e = await failure(other.publish());
    expect(e).toMatchObject({ code: 'failed', step: 'app' });
    expect(e.message).toBe(unconfirmed);
    expect(other.host.requests.filter((r) => /^(OPEN w|RENAME)/.test(r) && !r.includes('.siteorigin-publish'))).toEqual([]);
    expect(recordOf(other.folder)).toEqual({ version: 1, owner: 'project-1', app: true, files: {} });
    // The next publish looks first, and creates it then.
    expect(await other.publish()).toMatchObject({ uploaded: SITE.length });
    expect(lost.changes('create')).toHaveLength(2);
  });

  it('says a restart the selector refused, or a change once the files are in place, as the new version being on the server', async () => {
    const selector = fakeSelector();
    const { publish } = await account(selector);
    selector.next.restart = { instead: { stdout: '{"result": "Error restarting /home/books/apps/books"}', code: 1 } };
    const e = await failure(publish());
    expect(e).toMatchObject({ code: 'failed', step: 'restart', live: true });
    expect(e.message).toBe(
      'The new version is on the server, but SiteOrigin Builder couldn’t ask the app to restart (the server’s Node.js selector: it answered with an error (exit status 1)), so it may still be running the old one. Publish again to restart it, or restart the app in cPanel’s Setup Node.js App.'
    );

    selector.next.set = { instead: { stdout: '{"result": "Permission denied"}', code: 1 } };
    const moved = await failure(publish({ wanted: nodeAppWanted(APP, 'https://books.example/v2')! }));
    expect(moved).toMatchObject({ code: 'failed', step: 'restart', live: true });
    expect(moved.message).toMatch(
      /^The new version is on the server, but the server’s Node.js selector couldn’t change the app to at books\.example\/v2 \(it answered with an error: permission denied \(exit status 1\)\)/
    );
    // A change whose answer was lost after it was made is found, and the app restarted on the next connection.
    selector.next.set = { after: 'drop' };
    await publish({ wanted: nodeAppWanted(APP, 'https://books.example/v2')!, reconnects: 1 });
    expect(selector.apps.get(APP)).toMatchObject({ uri: 'v2' });
  });

  it('takes back a claim an earlier publish left when the selector refuses the create, and asks about the app set up there instead', async () => {
    const selector = fakeSelector();
    const { host, publish, folder } = await account(selector);
    // No answer, and none listed: the claim stays for the next publish to look for.
    selector.next.create = { instead: 'hang' };
    expect(await failure(publish())).toMatchObject({ message: unconfirmed });
    expect(recordOf(folder)).toEqual({ version: 1, owner: 'project-1', app: true, files: {} });
    // Refused, as an app was set up there by hand in the meantime.
    const exec = host.exec!;
    host.exec = (command) => {
      if (!command.startsWith('cloudlinux-selector create ')) return exec(command);
      host.requests.push(`EXEC ${command}`);
      selector.calls.push(command);
      selector.apps.set(APP, fakeApp({ version: '24.5.0' }));
      return { stdout: '{"result": "Application apps/books already exists"}', code: 1 };
    };
    expect(await failure(publish())).toMatchObject({ code: 'failed', step: 'app' });
    expect(existsSync(join(folder, '.siteorigin-publish.json'))).toBe(false);
    expect(await failure(publish())).toBeInstanceOf(ExistingSiteError);
    expect(selector.changes('restart')).toEqual([]);
  });

  it('never goes on with an app put in the folder as the create’s connection dropped, unless it is just as Builder creates it', async () => {
    const selector = fakeSelector();
    const { host, publish } = await account(selector);
    // The connection dropped before the create was done; meanwhile an app was set up there by hand on Node.js 22, in development.
    const exec = host.exec!;
    host.exec = (command) => {
      if (!command.startsWith('cloudlinux-selector create ')) return exec(command);
      host.requests.push(`EXEC ${command}`);
      selector.calls.push(command);
      selector.apps.set(APP, fakeApp({ version: '22.18.0', mode: 'development' }));
      return 'drop';
    };
    expect(await failure(publish({ reconnects: 1 }))).toBeInstanceOf(ExistingSiteError);
    expect(selector.changes('restart')).toEqual([]);
    // Nor on the next publish, by the folder's claim: Builder would have created it on Node.js 24, in production.
    host.exec = exec;
    expect(await failure(publish())).toBeInstanceOf(ExistingSiteError);
  });

  it('stops where the app found after a lost Node.js change is another than the one gone on with', async () => {
    const theirs = fakeApp({ version: '20.19.0', startup: 'server.js' });
    const selector = fakeSelector({ apps: { [APP]: theirs } });
    const { host, publish } = await account(selector);
    const seen = ((await failure(publish())) as ExistingSiteError).app!;
    // No answer to the change, and meanwhile another app set up there on Node.js 22 at another address.
    host.exec = (command) => {
      host.requests.push(`EXEC ${command}`);
      if (!command.startsWith('cloudlinux-selector set ')) return selector.exec(command);
      selector.calls.push(command);
      selector.apps.set(APP, fakeApp({ version: '22.18.0', uri: 'shop' }));
      return 'hang';
    };
    const e = await failure(publish({ approved: seen }));
    expect(e).toMatchObject({ code: 'failed', step: 'app' });
    expect(e.message).toMatch(
      /^The server’s Node\.js selector couldn’t change the app to Node\.js 24 \(no answer in time\), so nothing was published\./
    );
    expect(selector.changes('restart')).toEqual([]);
  });

  it('knows its own app by the file it starts from, as this project put it there, not by its name alone', async () => {
    const selector = fakeSelector();
    const { publish, folder } = await account(selector);
    await publish();
    // The app set up again by hand, starting from a file of the same name with other contents, at another address.
    writeFileSync(join(folder, WEB_SERVER_STARTUP_FILE), "require('./their-server.js');\n");
    selector.apps.set(APP, fakeApp({ version: '24.5.0', uri: 'shop', mode: 'development' }));
    expect(await failure(publish())).toBeInstanceOf(ExistingSiteError);
    expect(selector.changes('set')).toEqual([]);
  });

  it('takes a record in place that doesn’t read as no word for the app, as the upload takes it', async () => {
    const selector = fakeSelector({ versions: { '22.18.0': 'enabled', '24.5.0': 'disabled' } });
    const { publish, folder } = await account(selector);
    await publish();
    writeFileSync(join(folder, '.siteorigin-publish.json.old'), readFileSync(join(folder, '.siteorigin-publish.json')));
    writeFileSync(join(folder, '.siteorigin-publish.json'), '{"version": 1, "files"');
    selector.versions['24.5.0'] = 'enabled';
    expect(await failure(publish({ wanted: { ...nodeAppWanted(APP, 'https://books.example')!, minNode: '24.0.0' } }))).toBeInstanceOf(
      ExistingSiteError
    );
    expect(selector.changes('set')).toEqual([]);
  });

  it('never publishes an app the selector keeps for this project as cPanel’s own setup when the selector can’t be read', async () => {
    const selector = fakeSelector();
    const { host, publish, folder } = await account(selector);
    await publish();
    const exec = host.exec!;
    host.exec = (command) => (command === SELECTOR_COMMAND ? { stdout: 'The selector is busy, try again later\n' } : exec(command));
    const e = await failure(publish({ sure: false }));
    expect(e).toMatchObject({ code: 'failed', step: 'app' });
    expect(e.message).toMatch(
      /^SiteOrigin Builder couldn’t set up the app this time: its Node\.js selector gave no answer it could read\./
    );
    expect(existsSync(join(folder, NODE_APP_RESTART_FILE))).toBe(false);
    expect(readFileSync(join(folder, WEB_SERVER_STARTUP_FILE), 'utf8')).toBe("import('./index.js');\n");
  });

  it('claims a folder holding only a claim’s write cut short, and finds its app by it on the next publish', async () => {
    const selector = fakeSelector();
    const { publish, folder } = await account(selector);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, '.siteorigin-publish.json.part'), '');
    selector.next.create = { after: 'drop' };
    expect(await failure(publish({ reconnects: 0 }))).toMatchObject({ code: 'failed' });
    expect(recordOf(folder)).toEqual({ version: 1, owner: 'project-1', app: true, files: {} });
    expect(await publish()).toMatchObject({ uploaded: SITE.length });
    expect(selector.changes('create')).toHaveLength(1);
  });

  it('never claims a folder over another upload’s record under its temporary name, nor takes an upload under way for a claim', async () => {
    const selector = fakeSelector();
    const { publish, folder } = await account(selector);
    mkdirSync(folder, { recursive: true });
    const theirs = JSON.stringify({ version: 1, owner: 'project-2', files: {}, pending: { phase: 'staging', puts: {} } });
    writeFileSync(join(folder, '.siteorigin-publish.json.part'), theirs);
    selector.next.create = { instead: { stdout: '{"result": "Application apps/books already exists"}', code: 1 } };
    expect(await failure(publish())).toMatchObject({ code: 'failed', step: 'app' });
    expect(readFileSync(join(folder, '.siteorigin-publish.json.part'), 'utf8')).toBe(theirs);
    expect(existsSync(join(folder, '.siteorigin-publish.json'))).toBe(false);
    // This project's own upload under way, its files not yet listed, is kept through a refused create.
    const ours = JSON.stringify({ version: 1, owner: 'project-1', app: true, files: {}, pending: { phase: 'applying', puts: {} } });
    writeFileSync(join(folder, '.siteorigin-publish.json'), ours);
    selector.next.create = { instead: { stdout: '{"result": "Application apps/books already exists"}', code: 1 } };
    expect(await failure(publish())).toMatchObject({ code: 'failed', step: 'app' });
    expect(readFileSync(join(folder, '.siteorigin-publish.json'), 'utf8')).toBe(ours);
  });

  it('writes each command and how it went to the log, never the password, the selector’s answers or an app’s secrets', async () => {
    const selector = fakeSelector({ apps: { 'apps/shop': fakeApp({ uri: 'shop', env: { DATABASE_URL: APP_SECRETS[1] } }) } });
    const { publish, log } = await account(selector);
    await publish();
    const text = log.join('\n');
    expect(text).toContain(
      "Node.js selector: create the app: cloudlinux-selector create --json --interpreter nodejs --app-root='apps/books'"
    );
    expect(text).toMatch(/Node\.js selector: create the app: done in \d+ms, success/);
    expect(text).toMatch(/Node\.js selector: restart the app: done in \d+ms, success/);
    expect(text).toContain(`ask the Node.js selector: ${SELECTOR_COMMAND}`);
    // Every command that changed the app, as the server was asked it, a change of its address too.
    await publish({ wanted: nodeAppWanted(APP, 'https://books.example/v2')! });
    const all = log.join('\n');
    expect(selector.changes()).toHaveLength(4);
    for (const command of selector.changes()) expect(all).toContain(command);
    expect(all).toMatch(/Node\.js selector: change the app to at books\.example\/v2: done in \d+ms, success/);
    for (const secret of [PASSWORD, ...APP_SECRETS, 'Welcome back']) expect(all).not.toContain(secret);
    for (const secret of [PASSWORD, ...APP_SECRETS, 'Welcome back']) expect(text).not.toContain(secret);
  });
});

describe('looking at an app the selector sets up, before anything is built (#3341)', () => {
  it('saves a target whose app’s folder isn’t there yet, the host report saying the first publish sets it up', async () => {
    const { target, wanted, host } = await account();
    const tested = await testWebServer(target, connectWebServer, new AbortController().signal, {
      app: true,
      nodeApp: wanted,
      builder: '1.4.0'
    });
    expect(tested.found).toEqual([]);
    expect(tested.host).toMatchObject({ status: 'available' });
    expect(tested.host.text).toContain(
      '- Sign in: done. The app’s folder isn’t there yet: the first publish sets up the app, and makes its folder\n'
    );
    // Nothing made, created or written by the test.
    expect(host.requests.filter((r) => /^(MKDIR|OPEN w)/.test(r) || r.includes('selector create'))).toEqual([]);
    // Without the selector, an app's folder that isn't there is cPanel's to make, as before.
    const plain = await account(fakeSelector());
    plain.host.exec = null;
    expect(
      await failure(testWebServer(plain.target, connectWebServer, new AbortController().signal, { app: true, nodeApp: plain.wanted }))
    ).toMatchObject({ code: 'not-found' });
    // Another app at the address is said at once, whether the app's folder is there yet or not.
    const taken = await account(fakeSelector({ apps: { 'apps/old': fakeApp() } }));
    expect(
      await failure(testWebServer(taken.target, connectWebServer, new AbortController().signal, { app: true, nodeApp: taken.wanted }))
    ).toMatchObject({ code: 'invalid', step: 'app' });
    mkdirSync(taken.folder, { recursive: true });
    expect(
      await failure(testWebServer(taken.target, connectWebServer, new AbortController().signal, { app: true, nodeApp: taken.wanted }))
    ).toMatchObject({ code: 'invalid', step: 'app' });
    expect(taken.selector.changes()).toEqual([]);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'says an app’s folder it can’t open or make before the selector is asked anything',
    async () => {
      const { host, selector, publish, folder, target, wanted } = await account();
      const home = join(host.root, 'home/books');
      chmodSync(home, 0o555);
      try {
        const e = await failure(publish());
        expect(e).toMatchObject({ code: 'failed', step: 'app' });
        expect(e.message).toMatch(
          /^SiteOrigin Builder couldn’t make the app’s folder apps on the server \(.+\), so nothing was published\./
        );
        expect(e.message).not.toContain(PASSWORD);
      } finally {
        chmodSync(home, 0o755);
      }
      mkdirSync(folder, { recursive: true });
      chmodSync(folder, 0o000);
      try {
        expect(await failure(publish())).toMatchObject({ code: 'not-found', step: 'folder', message: appFolderMissingMessage(APP) });
        // Refused is not missing: Test and connect never says the first publish makes it.
        expect(
          await failure(testWebServer(target, connectWebServer, new AbortController().signal, { app: true, nodeApp: wanted }))
        ).toMatchObject({ code: 'not-found', step: 'folder', message: appFolderMissingMessage(APP) });
        expect(
          await failure(inspectWebServer(target, connectWebServer, new AbortController().signal, 'project-1', undefined, true, wanted))
        ).toMatchObject({ code: 'not-found', step: 'folder' });
      } finally {
        chmodSync(folder, 0o755);
      }
      expect(selector.changes()).toEqual([]);
    }
  );

  it('looks again at publish where what the server runs couldn’t be found out before the build, and publishes as to an app set up in cPanel where it still can’t', async () => {
    const unread = fakeSelector();
    const at = await account(unread);
    mkdirSync(at.folder, { recursive: true });
    const exec = at.host.exec!;
    at.host.exec = (command) => (command === SELECTOR_COMMAND ? { stdout: 'The selector is busy, try again later\n' } : exec(command));
    expect(
      await inspectWebServer(at.target, connectWebServer, new AbortController().signal, 'project-1', undefined, true, at.wanted)
    ).toEqual({ found: [], managed: 'unsure' });
    // Still unread at publish: the app as cPanel sets it up, restarted by its restart file.
    expect(await at.publish({ sure: false })).toMatchObject({ uploaded: SITE.length });
    expect(unread.changes()).toEqual([]);
    expect(existsSync(join(at.folder, NODE_APP_RESTART_FILE))).toBe(true);
    // Published as cPanel's own setup: no word that the selector keeps the app for this project.
    expect(recordOf(at.folder)).not.toHaveProperty('app');
    // With no folder yet, what couldn't be found out is said, not a folder to make in cPanel.
    const missing = await account(fakeSelector());
    const missingExec = missing.host.exec!;
    missing.host.exec = (command) =>
      command === SELECTOR_COMMAND ? { stdout: 'The selector is busy, try again later\n' } : missingExec(command);
    expect(
      await failure(
        inspectWebServer(missing.target, connectWebServer, new AbortController().signal, 'project-1', undefined, true, missing.wanted)
      )
    ).toMatchObject({
      code: 'failed',
      step: 'app',
      message: expect.stringMatching(/^The app’s folder isn’t there yet, and SiteOrigin Builder couldn’t find out this time whether/)
    });
    // Read at publish: set up through the selector.
    const read = fakeSelector();
    const later = await account(read);
    expect(await later.publish({ sure: false })).toMatchObject({ uploaded: SITE.length });
    expect(read.changes('create')).toHaveLength(1);
    expect(read.changes('restart')).toHaveLength(1);
  });

  it('says whether the publish sets the app up, and what of an app that isn’t this project’s it would change', async () => {
    const { target, wanted } = await account();
    expect(await inspectWebServer(target, connectWebServer, new AbortController().signal, 'project-1', undefined, true, wanted)).toEqual({
      found: [],
      managed: true
    });
    const theirs = await account(fakeSelector({ apps: { [APP]: fakeApp({ version: '20.19.0' }) } }));
    const looked = await inspectWebServer(
      theirs.target,
      connectWebServer,
      new AbortController().signal,
      'project-1',
      undefined,
      true,
      theirs.wanted
    );
    expect(looked).toMatchObject({
      found: [],
      managed: true,
      change: { message: expect.stringContaining('changes the app to Node.js 24') }
    });
    // One set up by hand as the build needs it is asked about too, as it is.
    const matching = await account(fakeSelector({ apps: { [APP]: fakeApp() } }));
    const asked = await inspectWebServer(
      matching.target,
      connectWebServer,
      new AbortController().signal,
      'project-1',
      undefined,
      true,
      matching.wanted
    );
    expect(asked.change?.message).toMatch(/Replace it to publish there: SiteOrigin Builder publishes the site into it and restarts it/);
    expect(asked.change?.app).toBe(JSON.stringify([APP, 'books.example', '', '22.18.0', WEB_SERVER_STARTUP_FILE, 'production']));
    expect(matching.selector.changes()).toEqual([]);
    // Elsewhere than the home folder: cPanel's own setup, and its folder must be there.
    const elsewhere = await account(fakeSelector(), { start: `${ACCOUNT.home}/public_html` });
    mkdirSync(join(elsewhere.host.root, 'home/books/public_html', APP), { recursive: true });
    expect(
      await inspectWebServer(
        elsewhere.target,
        connectWebServer,
        new AbortController().signal,
        'project-1',
        undefined,
        true,
        elsewhere.wanted
      )
    ).toEqual({ found: [] });
  });
});
