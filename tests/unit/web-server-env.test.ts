/**
 * A full site's environment variables on the Node.js app the selector keeps for it (#3342), against a local SFTP server
 * whose account answers the selector's commands as a stateful fake (fixtures/cloudlinux-selector.ts, recorded output):
 * names are listed and never values, a variable is set, changed and removed by sending the app's whole set and reading
 * it back, the app is restarted once it is so, and what can't be confirmed is said so. Where Builder can't run the
 * selector, or hasn't published the app yet, only where the author sets them is said. No value reaches the log.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DeployFile } from '../../src/main/hosting/provider';
import { HostingError } from '../../src/main/hosting/provider';
import {
  uploadToWebServer,
  WebServerError,
  type RemoteRun,
  type WebServerConnector,
  type WebServerTarget
} from '../../src/main/hosting/web-server';
import { connectWebServer } from '../../src/main/hosting/web-server-connect';
import {
  changeWebServerEnv,
  ENV_COMMAND_MAX_BYTES,
  envCommand,
  envVarsJson,
  listWebServerEnv,
  readAppEnv,
  type WebServerEnvAt
} from '../../src/main/hosting/web-server-env';
import { openWebServerLog } from '../../src/main/hosting/web-server-log';
import { nodeAppWanted } from '../../src/main/hosting/web-server-node-app';
import { WEB_SERVER_STARTUP_FILE } from '@shared/web-server-app';
import {
  ACCOUNT,
  APP_SECRETS,
  fakeSelector,
  READ_AS,
  SELECTOR_COMMAND,
  SELECTOR_WITH_APPS,
  shellSays,
  type FakeApp
} from './fixtures/cloudlinux-selector';
import { startSftpHost } from './sftp-test-server';

const PASSWORD = 'env-app-password-for-tests';
const APP = 'apps/books';
const OWNER = 'project-1';
/** Short deadlines, so a command that never answers is given up on in a test's time. */
const QUICK = { shell: 2000, folders: 2000, selector: 2000, change: 400 };
/** A value no shell may change on its way to the selector: quotes of every kind, `!`, a backslash, `$`, and letters outside ASCII. */
const AWKWARD = 'it’s "sk_live" \'x\' \\n $HOME `id` !! ünï 🙂 {"a":1}';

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

const SITE = build({
  [WEB_SERVER_STARTUP_FILE]: "import('./index.js');\n",
  'package.json': '{"type":"module"}\n',
  'index.js': 'export {};\n'
});

/**
 * The cPanel account `books` over SFTP, whose selector is `selector`, its sessions starting in /home/books; `published`:
 * this project's site published to the app first, as the first publish sets it up (#3341). The selector's calls are
 * counted from once that is done.
 */
async function account(selector = fakeSelector(), opts: { published?: boolean } = {}) {
  const host = await startSftpHost({ username: ACCOUNT.username, password: PASSWORD, ident: 'OpenSSH_8.0' });
  closing.push(() => host.close());
  host.home = ACCOUNT.home;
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
  if (opts.published !== false)
    await uploadToWebServer(
      {
        target,
        files: SITE,
        signal: new AbortController().signal,
        app: true,
        nodeApp: { wanted: nodeAppWanted(APP, 'https://books.example')!, owner: OWNER, approved: null, sure: true },
        existingSite: { owner: OWNER, replace: false, backup: async () => {} },
        selectorTimeouts: QUICK
      },
      connectWebServer
    );
  // Only what the variables ask of the selector from here.
  selector.calls.splice(0);
  const log: string[] = [];
  let connections = 0;
  const connect: WebServerConnector = (t, signal, l) => (connections++, connectWebServer(t, signal, l));
  const at = (extra: Partial<WebServerEnvAt> = {}): WebServerEnvAt => ({
    target,
    root: APP,
    publicUrl: 'https://books.example',
    owner: OWNER,
    connect,
    signal: new AbortController().signal,
    log: openWebServerLog((entry) => void log.push(entry), 'variables', target),
    timeouts: QUICK,
    ...extra
  });
  return { host, selector, target, at, log, connections: () => connections, app: () => selector.apps.get(APP) };
}

const failure = async (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error('it went ahead');
    },
    (e: unknown) => e as HostingError
  );

/** The selector's `set` commands that sent variables, and its restarts, in order. */
const envSteps = (calls: readonly string[]) =>
  calls.filter((c) => / --env-vars=|^cloudlinux-selector restart /.test(c)).map((c) => (c.includes('--env-vars=') ? 'set' : 'restart'));

describe('a full site’s variables on the app the selector keeps (#3342)', () => {
  it('lists only the names asked about, and sets, changes and removes one, sending the app’s whole set and restarting it each time', async () => {
    const { selector, at, app } = await account();
    app()!.env = { DATABASE_URL: APP_SECRETS[1] };
    expect(await listWebServerEnv(at(), ['API_KEY', 'DATABASE_URL', 'MAIL_KEY'])).toEqual({ set: ['DATABASE_URL'] });

    expect(await changeWebServerEnv(at(), 'API_KEY', AWKWARD)).toEqual({ restarted: true });
    expect(app()!.env).toEqual({ DATABASE_URL: APP_SECRETS[1], API_KEY: AWKWARD });
    // The whole set in one word the shell takes as it is: no quote, `!` or backslash but those before a `u`.
    const sent = selector.changes('set').at(-1)!;
    expect(sent).toMatch(/^cloudlinux-selector set --json --interpreter nodejs --app-root='apps\/books' --env-vars='\{[^'!]*\}'$/);
    expect(sent).not.toMatch(/\\(?!u[0-9a-f]{4})/);
    expect(envSteps(selector.calls)).toEqual(['set', 'restart']);
    expect(await listWebServerEnv(at(), ['API_KEY', 'DATABASE_URL', 'MAIL_KEY'])).toEqual({ set: ['API_KEY', 'DATABASE_URL'] });

    // Changed: the other variable as it was.
    expect(await changeWebServerEnv(at(), 'API_KEY', 'sk_live_second')).toEqual({ restarted: true });
    expect(app()!.env).toEqual({ DATABASE_URL: APP_SECRETS[1], API_KEY: 'sk_live_second' });
    // Removed, then the last one removed too: an empty set.
    expect(await changeWebServerEnv(at(), 'API_KEY', null)).toEqual({ restarted: true });
    expect(app()!.env).toEqual({ DATABASE_URL: APP_SECRETS[1] });
    expect(await changeWebServerEnv(at(), 'DATABASE_URL', null)).toEqual({ restarted: true });
    expect(app()!.env).toEqual({});
    expect(selector.changes('set').at(-1)).toBe(
      "cloudlinux-selector set --json --interpreter nodejs --app-root='apps/books' --env-vars='{}'"
    );
    expect(envSteps(selector.calls)).toEqual(['set', 'restart', 'set', 'restart', 'set', 'restart', 'set', 'restart']);
  });

  it('sends nothing for a variable already as asked, but still restarts the app, as an earlier change’s restart may not have been', async () => {
    const { selector, at, app } = await account();
    app()!.env = { API_KEY: 'sk_live_same' };
    expect(await changeWebServerEnv(at(), 'API_KEY', 'sk_live_same')).toEqual({ restarted: true });
    expect(await changeWebServerEnv(at(), 'MAIL_KEY', null)).toEqual({ restarted: true });
    expect(envSteps(selector.calls)).toEqual(['restart', 'restart']);
  });

  it('says a change saved but a restart the selector refused, so the author restarts the app', async () => {
    const { selector, at, app } = await account();
    selector.next.restart = { instead: { stdout: JSON.stringify({ result: 'Cannot restart: Passenger is busy' }), code: 1 } };
    expect(await changeWebServerEnv(at(), 'API_KEY', 'sk_live_new')).toEqual({ restarted: false });
    expect(app()!.env).toEqual({ API_KEY: 'sk_live_new' });
  });

  it('never writes a value to the log, the variable changed or any other, even when the selector repeats the command in its error', async () => {
    const { selector, at, log, app } = await account();
    app()!.env = { DATABASE_URL: APP_SECRETS[1] };
    const echoed = envCommand(
      APP,
      new Map([
        ['DATABASE_URL', APP_SECRETS[1]],
        ['API_KEY', AWKWARD]
      ])
    );
    selector.next.set = {
      instead: {
        stdout: JSON.stringify({ result: `Error: bad arguments ${echoed} ${AWKWARD} ${APP_SECRETS[1]}` }),
        stderr: `usage: ${echoed}`,
        code: 2
      }
    };
    const refused = await failure(changeWebServerEnv(at(), 'API_KEY', AWKWARD));
    expect(refused).toBeInstanceOf(HostingError);
    expect(refused).toMatchObject({
      code: 'failed',
      remedy: true,
      message:
        'The server’s Node.js selector didn’t set API_KEY (it answered with an error (exit status 2)). Try again, or set it under the app in cPanel’s Setup Node.js App.'
    });
    expect(app()!.env).toEqual({ DATABASE_URL: APP_SECRETS[1] });
    await changeWebServerEnv(at(), 'API_KEY', AWKWARD);
    await changeWebServerEnv(at(), 'DATABASE_URL', null);
    const text = log.join('\n');
    expect(text).toContain('Node.js selector: set the app’s variables: API_KEY set');
    expect(text).toContain('Node.js selector: set the app’s variables: DATABASE_URL removed');
    expect(text).toMatch(/Node\.js selector: restart the app: done in \d+ms, success/);
    for (const secret of [
      PASSWORD,
      AWKWARD,
      envVarsJson(new Map([['API_KEY', AWKWARD]])).slice(12, -2),
      APP_SECRETS[1],
      'sk_live',
      '--env-vars'
    ])
      expect(text).not.toContain(secret);
  });

  it('reads the set back after a change that gave no answer: restarted when it is as sent, else it may or may not have been made', async () => {
    const lost = await account();
    lost.selector.next.set = { after: 'hang' };
    expect(await changeWebServerEnv(lost.at(), 'API_KEY', 'sk_live_lost')).toEqual({ restarted: true });
    expect(envSteps(lost.selector.calls)).toEqual(['set', 'restart']);

    const never = await account();
    never.selector.next.set = { instead: 'hang' };
    expect(await failure(changeWebServerEnv(never.at(), 'API_KEY', 'sk_live_never'))).toMatchObject({ code: 'outcome-unknown' });
    expect(never.app()!.env ?? {}).toEqual({});
    expect(envSteps(never.selector.calls)).toEqual(['set']);
  });

  it('looks again on a new connection when the connection closes once the change was sent, and restarts the app it finds as sent', async () => {
    const { selector, at, connections } = await account();
    selector.next.set = { after: 'drop' };
    expect(await changeWebServerEnv(at(), 'API_KEY', 'sk_live_dropped')).toEqual({ restarted: true });
    expect(connections()).toBe(2);
    expect(envSteps(selector.calls)).toEqual(['set', 'restart']);

    // Dropped before it was done: it may or may not have been, and nothing is sent again.
    const before = await account();
    before.selector.next.set = { instead: 'drop' };
    expect(await failure(changeWebServerEnv(before.at(), 'API_KEY', 'sk_live_gone'))).toMatchObject({ code: 'outcome-unknown' });
    expect(before.connections()).toBe(2);
    expect(envSteps(before.selector.calls)).toEqual(['set']);
  });

  it('says a selector that adds to the set rather than replacing it couldn’t remove a variable, for the author to remove it in cPanel', async () => {
    const { at, app, selector } = await account(fakeSelector({ envVars: 'merge' }));
    app()!.env = { API_KEY: 'sk_live_kept', MAIL_KEY: 'mail' };
    expect(await failure(changeWebServerEnv(at(), 'API_KEY', null))).toMatchObject({
      code: 'failed',
      remedy: true,
      message: 'The server’s Node.js selector kept API_KEY, so it wasn’t removed. Remove it under the app in cPanel’s Setup Node.js App.'
    });
    // Not restarted with a set other than the one sent.
    expect(envSteps(selector.calls)).toEqual(['set']);
    // Setting one still works where it adds.
    expect(await changeWebServerEnv(at(), 'SEARCH_KEY', 'search')).toEqual({ restarted: true });
    expect(app()!.env).toEqual({ API_KEY: 'sk_live_kept', MAIL_KEY: 'mail', SEARCH_KEY: 'search' });
  });

  it('says it may or may not have been done when the selector ended in failure and its set can’t be read back', async () => {
    const { host, selector, at } = await account();
    let sent = false;
    host.exec = (command) => {
      if (sent && command === SELECTOR_COMMAND) return { stdout: 'Welcome back', code: 0 };
      if (command.includes('--env-vars=')) sent = true;
      return selector.exec(command);
    };
    // Done, then a later step of its own failed: whether it was done is known only from what it lists.
    selector.next.set = { after: { stdout: JSON.stringify({ result: 'Error: could not reload' }), code: 1 } };
    expect(await failure(changeWebServerEnv(at(), 'API_KEY', 'sk_live_maybe'))).toMatchObject({ code: 'outcome-unknown' });
    expect(envSteps(selector.calls)).toEqual(['set']);
  });

  it('restarts nothing when the variable is set or removed as asked but the app’s others changed meanwhile, and says so, over a new connection too', async () => {
    for (const removing of [false, true])
      for (const lost of [false, true]) {
        const { host, selector, at, app, connections } = await account();
        app()!.env = removing ? { MAIL_KEY: 'mail', API_KEY: 'sk_live_old' } : { MAIL_KEY: 'mail' };
        host.exec = (command) => {
          const answer = selector.exec(command);
          // Changed in cPanel while the selector was at work.
          if (command.includes('--env-vars=')) app()!.env = { ...app()!.env, MAIL_KEY: 'changed in cPanel' };
          return answer;
        };
        if (lost) selector.next.set = { after: 'drop' };
        expect(await changeWebServerEnv(at(), 'API_KEY', removing ? null : 'sk_live_new'), `removing ${removing}, lost ${lost}`).toEqual({
          restarted: false,
          othersChanged: true
        });
        expect(app()!.env).toEqual(
          removing ? { MAIL_KEY: 'changed in cPanel' } : { MAIL_KEY: 'changed in cPanel', API_KEY: 'sk_live_new' }
        );
        expect(envSteps(selector.calls)).toEqual(['set']);
        expect(connections()).toBe(lost ? 2 : 1);
      }
  });

  it('never says to publish first of an app the selector listed a moment before: its answer is one it can’t read', async () => {
    const { host, selector, at } = await account();
    let gets = 0;
    host.exec = (command) =>
      command === SELECTOR_COMMAND && ++gets === 2
        ? { stdout: JSON.stringify({ result: 'success', available_versions: {} }), code: 0 }
        : selector.exec(command);
    expect(await failure(listWebServerEnv(at(), ['API_KEY']))).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('didn’t list the app’s variables in a way SiteOrigin Builder could read')
    });
    expect(gets).toBe(2);
  });

  it('says why it couldn’t sign in in its own words alone, never the server’s, which may hold a value', async () => {
    const { selector, at, log } = await account();
    const said = `Builder could not connect to 127.0.0.1:22: Disconnected by server: ${APP_SECRETS[0]} ${AWKWARD}.`;
    const refusing: WebServerConnector = () => Promise.reject(new WebServerError('failed', said, 'connect'));
    const message = 'SiteOrigin Builder couldn’t sign in to the web server. Try again, or check it under Web server with Test and connect.';
    expect(await failure(listWebServerEnv(at({ connect: refusing }), ['API_KEY']))).toMatchObject({
      code: 'failed',
      remedy: true,
      message
    });
    expect(await failure(changeWebServerEnv(at({ connect: refusing }), 'API_KEY', 'x'))).toMatchObject({
      code: 'failed',
      remedy: true,
      message
    });

    // Nor when signing in again to look, once the connection closed after the set was sent.
    let n = 0;
    const once: WebServerConnector = (t, signal) =>
      ++n === 1 ? connectWebServer(t, signal) : Promise.reject(new WebServerError('failed', said, 'connect'));
    selector.next.set = { instead: 'drop' };
    const lost = await failure(changeWebServerEnv(at({ connect: once }), 'API_KEY', APP_SECRETS[1]));
    expect(lost).toMatchObject({ code: 'outcome-unknown' });
    expect(n).toBe(2);
    const text = [log.join('\n'), lost.message].join('\n');
    expect(text).toContain(message);
    for (const secret of [APP_SECRETS[0], APP_SECRETS[1], AWKWARD, 'Disconnected by server']) expect(text).not.toContain(secret);
  });

  it('refuses a set too long to send before anything is sent, and reads none it can’t read whole', async () => {
    const { selector, at, app } = await account();
    app()!.env = { BIG: '!'.repeat(ENV_COMMAND_MAX_BYTES / 6) };
    expect(await failure(changeWebServerEnv(at(), 'API_KEY', 'sk_live'))).toMatchObject({
      code: 'failed',
      remedy: true,
      message: expect.stringContaining('too long to send')
    });
    expect(selector.changes('set')).toEqual([]);

    // A variable the selector lists as anything but text: what the app has isn't known whole, so nothing is sent.
    app()!.env = { COUNT: 3 as unknown as string };
    expect(await failure(changeWebServerEnv(at(), 'API_KEY', 'sk_live'))).toMatchObject({
      code: 'failed',
      message: expect.stringContaining('didn’t list the app’s variables in a way SiteOrigin Builder could read')
    });
    expect(await failure(listWebServerEnv(at(), ['API_KEY']))).toMatchObject({ code: 'failed' });
    expect(selector.changes()).toEqual([]);
  });

  it('says where the author sets them where Builder can’t run the selector: over FTPS, with no commands, or no selector', async () => {
    let tried = 0;
    const ftps: WebServerEnvAt = {
      target: { protocol: 'ftps', host: 'ftp.books.example', username: 'books', password: PASSWORD, folder: APP },
      root: APP,
      publicUrl: 'https://books.example',
      owner: OWNER,
      connect: () => (tried++, Promise.reject(new Error('never connected'))),
      signal: new AbortController().signal
    };
    expect(await listWebServerEnv(ftps, ['API_KEY'])).toEqual({ setup: 'cpanel' });
    expect(await changeWebServerEnv(ftps, 'API_KEY', 'x')).toEqual({ setup: 'cpanel' });
    // FTPS runs no commands: nothing is signed in to.
    expect(tried).toBe(0);

    const sftpOnly = await account(fakeSelector(), { published: false });
    mkdirSync(join(sftpOnly.host.root, 'home/books', APP), { recursive: true });
    sftpOnly.host.exec = null;
    expect(await listWebServerEnv(sftpOnly.at(), ['API_KEY'])).toEqual({ setup: 'cpanel' });
    expect(await changeWebServerEnv(sftpOnly.at(), 'API_KEY', 'x')).toEqual({ setup: 'cpanel' });

    const noSelector = await account(fakeSelector(), { published: false });
    noSelector.host.exec = (command) => (command.startsWith('/bin/sh') ? { stdout: shellSays('missing') } : null);
    expect(await listWebServerEnv(noSelector.at(), ['API_KEY'])).toEqual({ setup: 'cpanel' });
  });

  it('sets nothing on an app this project hasn’t published to: none there yet, or one set up by hand', async () => {
    const none = await account(fakeSelector(), { published: false });
    expect(await listWebServerEnv(none.at(), ['API_KEY'])).toEqual({ setup: 'publish-first' });
    expect(await changeWebServerEnv(none.at(), 'API_KEY', 'x')).toEqual({ setup: 'publish-first' });

    const hand: FakeApp = {
      domain: 'books.example',
      uri: '',
      version: '22.18.0',
      startup: 'server.js',
      mode: 'production',
      status: 'started',
      env: { TOKEN: 'theirs' }
    };
    const theirs = await account(fakeSelector({ apps: { [APP]: hand } }), { published: false });
    mkdirSync(join(theirs.host.root, 'home/books', APP), { recursive: true });
    expect(await listWebServerEnv(theirs.at(), ['TOKEN'])).toEqual({ setup: 'publish-first' });
    expect(await changeWebServerEnv(theirs.at(), 'TOKEN', 'mine')).toEqual({ setup: 'publish-first' });
    expect(theirs.app()!.env).toEqual({ TOKEN: 'theirs' });
    expect(theirs.selector.changes()).toEqual([]);
  });

  it('says a changed server identity or a refused password in its own words, with nothing sent', async () => {
    const { selector, at, target } = await account();
    const sets = selector.changes().length;
    expect(
      await failure(
        changeWebServerEnv(
          at({ target: { ...target, trustedFingerprint: 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } }),
          'API_KEY',
          'x'
        )
      )
    ).toMatchObject({ code: 'failed', remedy: true, message: expect.stringContaining('showed a different identity') });
    expect(await failure(listWebServerEnv(at({ target: { ...target, password: 'wrong-password' } }), ['API_KEY']))).toMatchObject({
      code: 'failed',
      remedy: true,
      message: 'The web server refused the saved password or key. Enter it again under Web server, then try again.'
    });
    expect(selector.changes()).toHaveLength(sets);
  });

  it('is called off at once, sending nothing', async () => {
    const { selector, at } = await account();
    const stop = new AbortController();
    stop.abort();
    const sets = selector.changes().length;
    expect(await failure(changeWebServerEnv(at({ signal: stop.signal }), 'API_KEY', 'x'))).toMatchObject({ code: 'cancelled' });
    expect(selector.changes()).toHaveLength(sets);
  });
});

describe('the app’s whole set, as the selector takes and lists it (#3342)', () => {
  it('is one word every shell an account may have gives the selector as it is', () => {
    const vars = new Map([
      ['API_KEY', AWKWARD],
      ['__proto__', 'kept as a name'],
      ['EMPTY', ''],
      ['TAB', 'a\tb']
    ]);
    const json = envVarsJson(vars);
    expect(new Map(Object.entries(JSON.parse(json) as Record<string, string>))).toEqual(vars);
    const command = envCommand(APP, vars);
    // The shells are a web server account's own: Windows has none of them to run the command in.
    if (process.platform === 'win32') return;
    // Each shell present here runs it with printf in the selector's place: the last word it prints is the set as sent.
    const shells = [
      '/bin/sh',
      '/bin/bash',
      '/bin/zsh',
      '/bin/csh',
      '/bin/tcsh',
      '/usr/bin/fish',
      '/opt/homebrew/bin/fish',
      '/usr/local/bin/fish'
    ].filter((s) => existsSync(s));
    expect(shells.length).toBeGreaterThan(0);
    // macOS has the csh family and zsh as its own: none is left out there.
    if (process.platform === 'darwin')
      expect(shells).toEqual(expect.arrayContaining(['/bin/sh', '/bin/bash', '/bin/zsh', '/bin/csh', '/bin/tcsh']));
    for (const shell of shells) {
      const ran = spawnSync(shell, ['-c', command.replace(/^cloudlinux-selector /, "/usr/bin/printf '%s\\n' ")], { encoding: 'utf8' });
      expect({ shell, status: ran.status }).toEqual({ shell, status: 0 });
      const words = ran.stdout.trimEnd().split('\n');
      expect(words.slice(0, -1)).toEqual(['set', '--json', '--interpreter', 'nodejs', `--app-root=${APP}`]);
      const word = words.at(-1)!;
      expect(word.startsWith('--env-vars=')).toBe(true);
      expect(new Map(Object.entries(JSON.parse(word.slice('--env-vars='.length)) as Record<string, string>))).toEqual(vars);
    }
  });

  it('sends a set up to the longest command a server is sent, counted in bytes, and none longer', () => {
    const one = (n: number) => new Map([['API_KEY', 'a'.repeat(n)]]);
    const room = ENV_COMMAND_MAX_BYTES - Buffer.byteLength(envCommand(APP, one(0)));
    expect(Buffer.byteLength(envCommand(APP, one(room)))).toBe(ENV_COMMAND_MAX_BYTES);
    expect(() => envCommand(APP, one(room + 1))).toThrow(HostingError);
  });

  it('reads one app’s variables whole, the account’s alone, and none it can’t', () => {
    const run = (stdout: string): RemoteRun => ({ code: 0, stdout, stderr: '', truncated: false });
    expect(readAppEnv(run(SELECTOR_WITH_APPS), READ_AS, 'apps/books')).toEqual(new Map([['DATABASE_URL', APP_SECRETS[1]]]));
    expect(readAppEnv(run(SELECTOR_WITH_APPS), READ_AS, 'old-api')).toEqual(new Map([['API_KEY', APP_SECRETS[0]]]));
    expect(readAppEnv(run(SELECTOR_WITH_APPS), READ_AS, 'apps/shop')).toEqual(new Map());
    // A neighbour's app sharing the home folder is never the account's; no app there is none.
    expect(readAppEnv(run(SELECTOR_WITH_APPS), READ_AS, 'apps/private')).toBeNull();
    expect(readAppEnv(run(SELECTOR_WITH_APPS), READ_AS, 'apps/none')).toBeNull();

    const listed = JSON.parse(SELECTOR_WITH_APPS) as {
      available_versions: Record<string, { users: Record<string, { applications: Record<string, { env_vars?: unknown }> }> }>;
    };
    const books = () => listed.available_versions['22.18.0'].users.books.applications['/home/books/apps/books'];
    books().env_vars = { DATABASE_URL: 7 };
    expect(readAppEnv(run(JSON.stringify(listed)), READ_AS, 'apps/books')).toBe('unread');
    delete books().env_vars;
    expect(readAppEnv(run(JSON.stringify(listed)), READ_AS, 'apps/books')).toBe('unread');
    // Listed under two versions with two sets: which it has isn't known.
    books().env_vars = { DATABASE_URL: 'one' };
    listed.available_versions['18.20.8'].users.books.applications['apps/books'] = { ...books(), env_vars: { DATABASE_URL: 'two' } };
    expect(readAppEnv(run(JSON.stringify(listed)), READ_AS, 'apps/books')).toBe('unread');
    expect(readAppEnv({ ...run(SELECTOR_WITH_APPS), truncated: true }, READ_AS, 'apps/books')).toBe('unread');
    expect(readAppEnv(run(JSON.stringify({ result: 'Permission denied' })), READ_AS, 'apps/books')).toBe('unread');
    // A selector the host switched off lists nothing an app runs with.
    expect(
      readAppEnv(run(JSON.stringify({ ...(JSON.parse(SELECTOR_WITH_APPS) as object), selector_enabled: false })), READ_AS, 'apps/books')
    ).toBe('unread');
    expect(SELECTOR_COMMAND).toBe('cloudlinux-selector get --json --interpreter nodejs');
  });
});
