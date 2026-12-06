/**
 * What a web server can run (#3336), found out over the SSH session of Test and connect against a local SFTP server
 * that answers the probe's two commands with recorded output: a host whose CloudLinux Node.js selector runs apps, one
 * without the selector, one with only old Node.js versions, and accounts whose shell refuses commands. The answer comes
 * to a verdict in #3335's shape, and goes out as a host report to copy and in the log, with no password, key, app
 * secret or private path in either. A probe refused or never answered leaves Test and connect passing.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { connectWebServer } from '../../src/main/hosting/web-server-connect';
import { openWebServerLog, type WebServerLog, type WebServerLogWrite } from '../../src/main/hosting/web-server-log';
import { testWebServer, type RemoteFolder, type RemoteRun, type WebServerTarget } from '../../src/main/hosting/web-server';
import {
  folderPlace,
  hostReportText,
  logHostReport,
  probeWebServer,
  readSelectorAnswer,
  softwareOf,
  type HostProbe
} from '../../src/main/hosting/web-server-probe';
import { createMainLog } from '../../src/main/main-log';
import { webServerNodeReport, webServerNodeReportOk } from '@shared/web-server-app';
import {
  ACCOUNT,
  answers,
  APP_SECRETS,
  READ_AS,
  SELECTOR_APPS,
  SELECTOR_COMMAND,
  SELECTOR_FAILED,
  SELECTOR_OFF,
  SELECTOR_ONLY_OLD,
  SELECTOR_WITH_APPS,
  SHELL_COMMAND,
  shellSays
} from './fixtures/cloudlinux-selector';
import { NODE_REPORTS, nodeVersion, serverFacts } from './fixtures/web-server-node';
import { FTPS_HOST_AVAILABLE, startFtpsHost } from './ftps-test-server';
import { startSftpHost, type ExecAnswer, type SftpHost } from './sftp-test-server';

const closing: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});

const PASSWORD = 'probe-password-for-tests';
const signal = () => new AbortController().signal;
/** Short deadlines, so a command that never answers is given up on in a test's time. */
const QUICK = { shell: 300, folders: 300, selector: 300 };

/**
 * A cPanel account over SFTP: `books`, whose session starts in /home/books (`start`), with its public_html, answering
 * commands as `exec` says, and REALPATH naming folders through `links`.
 */
async function account(exec: SftpHost['exec'], opts: { start?: string; links?: Record<string, string> } = {}) {
  const host = await startSftpHost({ username: ACCOUNT.username, password: PASSWORD, ident: 'OpenSSH_8.0' });
  closing.push(() => host.close());
  host.home = opts.start ?? ACCOUNT.home;
  host.links = opts.links ?? {};
  mkdirSync(join(host.root, 'home/books/public_html/site'), { recursive: true });
  host.exec = exec;
  const target: WebServerTarget = {
    protocol: 'sftp',
    host: '127.0.0.1',
    port: host.port,
    username: host.username,
    password: PASSWORD,
    folder: 'public_html',
    trustedFingerprint: host.fingerprint
  };
  return { host, target };
}

/** Signed in to `target`, and closed once the test is done. */
async function connected(target: WebServerTarget): Promise<RemoteFolder> {
  const remote = await connectWebServer(target, signal());
  closing.push(() => remote.close());
  return remote;
}

/** What the probe of `exec`'s account finds. */
async function probed(exec: SftpHost['exec'], opts: { start?: string; folder?: string; links?: Record<string, string> } = {}) {
  const { host, target } = await account(exec, opts);
  const at = { ...target, folder: opts.folder ?? target.folder };
  const remote = await connected(at);
  return { host, remote, probe: await probeWebServer(remote, at, { timeouts: QUICK }) };
}

/** A real log file, and what is in it. */
function logFile() {
  const dir = mkdtempSync(join(tmpdir(), 'web-server-probe-log-'));
  closing.push(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'main.log');
  const log = createMainLog({ file });
  log.ensure();
  return { write: ((entry) => log.write('web-server', entry)) as WebServerLogWrite, text: () => readFileSync(file, 'utf8') };
}

const ran = (stdout: string, code: number | null = 0, extra: Partial<RemoteRun> = {}): RemoteRun => ({
  code,
  stdout,
  stderr: '',
  truncated: false,
  ...extra
});
/** What the selector's answer listing `listed` is read as. */
const listing = (listed: Record<string, unknown>) =>
  readSelectorAnswer(ran(JSON.stringify({ result: 'success', available_versions: listed })), READ_AS);
/** The host with apps, as the probe finds it: SELECTOR_WITH_APPS's apps at the releases it lists them under. */
const AVAILABLE = webServerNodeReport(serverFacts({ apps: SELECTOR_APPS }));

describe('what CloudLinux’s Node.js selector says (#3336)', () => {
  it('reads its versions and the account’s own apps, at their releases, and never their environment variables or a neighbour’s apps', () => {
    const answer = readSelectorAnswer(ran(SELECTOR_WITH_APPS), READ_AS);
    expect(answer).toEqual({ selector: 'on', versions: serverFacts().versions, apps: SELECTOR_APPS, appsLeftOut: 0, unread: null });
    expect(JSON.stringify(answer)).not.toMatch(/neighbour|private|sk_live|hunter2|passenger|alt-nodejs/);
  });

  it('takes versions named by their major with their release beside them, after a warning printed first', () => {
    const answer = readSelectorAnswer(ran(`WARNING: the selector's cache is being rebuilt\n${SELECTOR_ONLY_OLD}`), READ_AS);
    expect(answer).toEqual({
      selector: 'on',
      versions: NODE_REPORTS.onlyOldVersions.facts.versions,
      apps: [],
      appsLeftOut: 0,
      unread: null
    });
    // A login script's line that never ended, before it.
    expect(readSelectorAnswer(ran(`Welcome back${SELECTOR_ONLY_OLD}`), READ_AS)).toEqual(answer);
  });

  it('names a major listed twice by the newest release an app may use, and by its major alone where that may be newer', () => {
    const versions = (listed: Record<string, unknown>) => listing(listed).versions;
    // An enabled 22 beside a disabled 22.18.0 says nothing of which 22 an app gets.
    expect(versions({ '22': { status: 'enabled' }, '22.18.0': { status: 'disabled' } })).toEqual([nodeVersion('22', null, true)]);
    expect(versions({ '22.16.0': { status: 'enabled' }, '22.18.0': { status: 'enabled' } })).toEqual([nodeVersion('22', '22.18.0')]);
    expect(versions({ '22.18.0': { status: 'enabled' }, '22.16.0': { status: 'enabled' } })).toEqual([nodeVersion('22', '22.18.0')]);
    expect(versions({ '22.16.0': { status: 'not_installed' }, '22.18.0': { status: 'installing' } })).toEqual([
      nodeVersion('22', '22.18.0', false)
    ]);
    expect(versions({ '20.19.0': { status: 'enabled' }, '18': { status: 'removing' } })).toEqual([
      nodeVersion('18', null, false),
      nodeVersion('20', '20.19.0')
    ]);
    // An enabled 22 beside an enabled 22.16.0 may be a newer 22; beside an enabled 22.18.0, 22.18.0 is new enough.
    expect(versions({ '22': { status: 'enabled' }, '22.16.0': { status: 'enabled' } })).toEqual([nodeVersion('22')]);
    expect(versions({ '22': { status: 'enabled' }, '22.18.0': { status: 'enabled' } })).toEqual([nodeVersion('22', '22.18.0')]);
  });

  it('leaves what it offers unsettled when a version it lists can’t be read, unless one it lists is new enough anyway', () => {
    const partial = { versions: null, apps: null, unread: 'it listed a version in a way that could not be read' };
    expect(listing({ '24.stale': { status: 'enabled' }, '22.16.0': { status: 'enabled' } })).toMatchObject(partial);
    expect(listing({ '22.18.0': {} })).toMatchObject(partial);
    expect(listing({ '22.18.0': { status: 'paused' }, '20.19.0': { status: 'enabled' } })).toMatchObject(partial);
    // Not a release: never Node.js 24 on the strength of it.
    expect(listing({ '24.01.0': { status: 'enabled' } })).toMatchObject(partial);
    expect(listing({ 'nodejs-latest': { status: 'enabled' }, '22.18.0': { status: 'enabled' } })).toMatchObject({
      versions: [nodeVersion('22', '22.18.0')],
      unread: null
    });
  });

  it('says a selector the host switched off is off, by its switch or in words naming it', () => {
    const off = { selector: 'off', versions: null, apps: null, appsLeftOut: 0, unread: null };
    expect(readSelectorAnswer(ran(SELECTOR_OFF), READ_AS)).toEqual(off);
    expect(
      readSelectorAnswer(ran(JSON.stringify({ result: 'Node.js selector is disabled for this account', timestamp: 1 }), 1), READ_AS)
    ).toEqual(off);
    expect(readSelectorAnswer(ran('', 1, { stderr: 'ERROR: Node.js Selector is disabled\n' }), READ_AS)).toEqual(off);
    expect(readSelectorAnswer(ran(JSON.stringify({ result: 'Node.js selector disabled for this account' }), 1), READ_AS)).toEqual(off);
    expect(readSelectorAnswer(ran(JSON.stringify({ result: 'Node.js selector not enabled for this account' }), 1), READ_AS)).toEqual(off);
    expect(readSelectorAnswer(ran('Node.js selector disabled (contact support)\n', 1), READ_AS)).toEqual(off);
    expect(readSelectorAnswer(ran('ERROR: Node.js selector disabled\nSee the host’s help pages.\n', 1), READ_AS)).toEqual(off);
    expect(readSelectorAnswer(ran('ERROR: Node.js selector is switched\noff for this account\n', 1), READ_AS)).toEqual(off);
    expect(readSelectorAnswer(ran('Node.js selector disabled—contact support\n', 1), READ_AS)).toEqual(off);
    expect(readSelectorAnswer(ran('Node.js selector is\u00a0disabled\n', 1), READ_AS)).toEqual(off);
    // A long answer is read in its whole first and last lines, wherever they meet the cut.
    expect(readSelectorAnswer(ran(`${'x\n'.repeat(1987)} Node.js selector disabled\n${'y'.repeat(5000)}`, 1), READ_AS)).toEqual(off);
    expect(readSelectorAnswer(ran(`${'x'.repeat(5000)}\nNode.js is disabled.${' y'.repeat(1990)}`, 1), READ_AS)).toEqual(off);
    // Said on its error output, after a login script's long banner.
    expect(
      readSelectorAnswer(
        ran(`${'Welcome to Books Hosting. '.repeat(400)}\n`, 1, { stderr: 'ERROR: Node.js Selector is disabled\n' }),
        READ_AS
      )
    ).toEqual(off);
  });

  it('never takes another thing switched off, or a folder named so, for the selector off', () => {
    const notOff = (r: RemoteRun) => expect(readSelectorAnswer(r, READ_AS)).toMatchObject({ selector: 'on', versions: null });
    notOff(ran(JSON.stringify({ result: 'Cannot read cache: file locking is disabled' }), 1));
    notOff(ran(JSON.stringify({ result: 'Cannot read /var/cpanel/disabled/nodejs.json: Permission denied' }), 1));
    notOff(ran(JSON.stringify({ selector_enabled: true, result: 'Node.js selector is disabled for this domain' }), 1));
    notOff(ran('', 1, { stderr: 'WARNING: certificate checks are disabled\n' }));
    notOff(ran(JSON.stringify({ result: 'Node.js selector cache refresh is disabled' }), 1));
    notOff(ran(JSON.stringify({ result: 'Node.js selector is not disabled' }), 1));
    notOff(ran(JSON.stringify({ result: 'Node.js selector disabled cache refresh after a permissions error' }), 1));
    // The start and the end of a long answer are read apart, never as one sentence.
    notOff(ran(`${' '.repeat(3984)}Node.js selector${'x '.repeat(1000)}${'is disabled for caching. '.repeat(160)}`, 1));
    // Nor is where the start is cut taken for the end of what was said.
    notOff(ran(`${'x\n'.repeat(1987)}zNode.js selector disabled${' cache refresh'.repeat(400)}`, 1));
    notOff(ran(JSON.stringify({ result: 'Node.js selector disabled-cache refresh failed' }), 1));
    notOff(ran('Node.js selector was switched\n\nOff-site backups are enabled.\n', 1));
    // Nor is a quote the cut opens, or a line too long to read whole.
    notOff(ran(`Log matched "Node.js selector is disabled for ${'x'.repeat(9000)}"\n`, 1));
    notOff(ran(`ERROR: Node.js selector is disabled. ${'x'.repeat(9000)}`, 1));
    notOff(ran(JSON.stringify({ result: 'Cannot read "/var/lib/selector is disabled/config.json"' }), 1));
  });

  it('leaves what it can’t read unsettled, saying why in its own words and never the selector’s', () => {
    const failed = readSelectorAnswer(ran(SELECTOR_FAILED, 1), READ_AS);
    expect(failed).toEqual({
      selector: 'on',
      versions: null,
      apps: null,
      appsLeftOut: 0,
      unread: 'it answered with an error: permission denied'
    });
    expect(
      readSelectorAnswer(
        ran(JSON.stringify({ result: 'Cannot read /srv/customer ledger/config.json for books at sftp.internal.example' }), 1),
        READ_AS
      )
    ).toMatchObject({ unread: 'it answered with an error (exit status 1)' });
    // An answer cut short is never read, even where what was kept parses.
    expect(readSelectorAnswer(ran(SELECTOR_WITH_APPS, 0, { truncated: true }), READ_AS)).toMatchObject({
      versions: null,
      unread: 'its answer was too long to read'
    });
    expect(readSelectorAnswer(ran('Traceback (most recent call last):', 1), READ_AS)).toMatchObject({
      versions: null,
      unread: 'it stopped with exit status 1'
    });
    expect(readSelectorAnswer(ran(JSON.stringify({ result: 'success' })), READ_AS)).toMatchObject({
      versions: null,
      unread: 'its answer listed no versions'
    });
  });

  it('reads an answer as long as the most it keeps in time, whatever it holds', () => {
    // As long as SELECTOR_MAX_BYTES allows, and shaped to make a careless pattern go back over it again and again.
    const slashes = { domain: 'books.example', app_uri: `a${'/'.repeat(1_500_000)}b`, startup_file: 'app.cjs' };
    const app = JSON.stringify({
      result: 'success',
      available_versions: {
        '22.18.0': {
          status: 'enabled',
          users: { books: { applications: { [`apps/${'/'.repeat(900_000)}x`]: slashes, 'apps/shop': slashes } } }
        }
      }
    });
    expect(app.length).toBeLessThan(4 * 1024 * 1024);
    for (const [r, versions] of [
      [ran(JSON.stringify({ result: 'x'.repeat(3_000_000) }), 1), null],
      [ran('x'.repeat(4_000_000), 1), null],
      [ran(`${'\n'.repeat(2_000_000)}x`, 1), null],
      [ran(`${' '.repeat(2_000_000)}x`, 1), null],
      [ran(app), [{ full: '22.18.0', enabled: true }]]
    ] as const) {
      const started = performance.now();
      expect(readSelectorAnswer(r, READ_AS)).toMatchObject({ selector: 'on', versions });
      expect(performance.now() - started).toBeLessThan(1000);
    }
    // A path padded with slashes is still its path.
    expect(
      listing({
        '22.18.0': {
          status: 'enabled',
          users: { books: { applications: { 'apps/shop': { domain: 'books.example', app_uri: `${'/'.repeat(1001)}shop/` } } } }
        }
      }).apps?.[0]
    ).toMatchObject({ path: 'shop' });
  });

  it('takes the apps of the user signed in as, wherever the selector puts its home folder, and no other user’s', () => {
    const app = { domain: 'books.example', app_uri: 'shop', app_mode: 'production', startup_file: 'app.cjs', app_status: 'started' };
    const answer = listing({
      '22.18.0': {
        status: 'enabled',
        users: {
          books: { homedir: '/home2/books', applications: { '/home2/books/apps/shop': app } },
          // Another user, though its home folder is the one the account's shell names.
          deploy: { homedir: '/home/books', applications: { 'apps/deploy': app } }
        }
      }
    });
    expect(answer.apps?.map((a) => a.root)).toEqual(['apps/shop']);
    // As the selector lists them to the account itself: under the version, with no user named.
    expect(listing({ '22.18.0': { status: 'enabled', applications: { 'apps/direct': app } } }).apps?.map((a) => a.root)).toEqual([
      'apps/direct'
    ]);
    // An app listed under its major and under its release runs that release.
    const both = { status: 'enabled', users: { books: { applications: { 'apps/shop': app } } } };
    expect(listing({ '22': both, '22.18.0': both }).apps).toMatchObject([{ root: 'apps/shop', version: '22.18.0' }]);
    // Named as a folder of the home folder the account's shell or SFTP gives, too.
    expect(
      readSelectorAnswer(
        ran(
          JSON.stringify({
            result: 'success',
            available_versions: { '22.18.0': { status: 'enabled', users: { books: { applications: { '/home2/books/apps/shop': app } } } } }
          })
        ),
        { username: 'books', homes: ['/home/books', '/home2/books'] }
      ).apps?.map((a) => a.root)
    ).toEqual(['apps/shop']);
  });

  it('leaves out an app whose folder can’t be read, and counts it; what it can’t read of an app is null', () => {
    const odd = { domain: 'not a domain', app_uri: '../up', app_mode: 'staging', startup_file: 'a\u0000.js', app_status: 'crashed' };
    const listed = {
      '22.18.0': {
        status: 'enabled',
        users: {
          books: {
            applications: {
              '../etc': {},
              '/home/other/app': {},
              '': {},
              '\u202e/srv/private/app': odd,
              'apps/odd': odd,
              'apps/away': { ...odd, startup_file: '/srv/private/start.cjs' },
              'apps/up': { ...odd, startup_file: '../up.js' },
              'apps/c1': { ...odd, startup_file: 'app\u0085.cjs' },
              'apps/dot': { ...odd, startup_file: './app.cjs' }
            }
          }
        }
      }
    };
    const app = { domain: null, path: null, version: '22.18.0', startupFile: null, mode: null, running: null };
    expect(listing(listed)).toMatchObject({
      apps: [
        { ...app, root: 'apps/away' },
        { ...app, root: 'apps/c1' },
        { ...app, root: 'apps/dot', startupFile: './app.cjs' },
        { ...app, root: 'apps/odd' },
        { ...app, root: 'apps/up' }
      ],
      appsLeftOut: 4
    });
  });
});

describe('probing a server over SFTP (#3336)', () => {
  it('finds a host whose Node.js selector runs apps can run the build, from what it recorded', async () => {
    const { host, probe } = await probed(answers({ stdout: shellSays('found') }, { stdout: SELECTOR_WITH_APPS }));
    expect(probe.report).toEqual(AVAILABLE);
    expect(probe.report).toMatchObject({ status: 'available', reason: null });
    expect(probe.software).toBe('SSH server OpenSSH_8.0');
    expect(host.commands).toEqual([SHELL_COMMAND, SELECTOR_COMMAND]);
    // Nothing on the server changed: no request but reads.
    expect(host.requests.filter((r) => !/^(?:REALPATH|STAT|LSTAT|OPENDIR|READDIR)\b/.test(r))).toEqual([]);
  });

  it('says a host without the selector can’t run Node.js apps, and asks nothing more', async () => {
    const { host, probe } = await probed(answers({ stdout: shellSays('missing') }));
    expect(probe.report).toEqual(NODE_REPORTS.noSelector);
    expect(probe.report).toMatchObject({ status: 'unavailable', reason: 'no-selector' });
    expect(host.commands).toEqual([SHELL_COMMAND]);
  });

  it('says a host offering only Node.js older than the build needs can’t run it', async () => {
    const { probe } = await probed(answers({ stdout: shellSays('found') }, { stdout: SELECTOR_ONLY_OLD }));
    expect(probe.report).toEqual(NODE_REPORTS.onlyOldVersions);
    expect(probe.report).toMatchObject({ status: 'unavailable', reason: 'old-node' });
  });

  it('says a host that switched Node.js apps off can’t run the build', async () => {
    const { probe } = await probed(answers({ stdout: shellSays('found') }, { stdout: SELECTOR_OFF }));
    expect(probe.report).toEqual(NODE_REPORTS.selectorOff);
  });

  it.each<[string, ExecAnswer | null]>([
    ['refuses to run a command at all', null],
    ['is forced to SFTP (OpenSSH’s internal-sftp)', { stderr: 'This service allows sftp connections only.\n', code: 1 }],
    ['has no shell on cPanel', { stdout: 'Shell access is not enabled on your account!\n', code: 1 }],
    ['has the nologin shell', { stdout: 'This account is currently not available.\n', code: 1 }],
    ['is forced to a program of the host’s own, which ends as if all went well', { stdout: 'Uploads only. Goodbye.\n', code: 0 }]
  ])('reports unknown for an account that %s, as commands can’t be run there', async (_, shell) => {
    const { host, probe } = await probed(answers(shell));
    expect(probe.report).toEqual(NODE_REPORTS.sftpOnly);
    expect(probe.checks).toEqual([{ name: 'Shell commands', outcome: 'refused: this account can’t run commands over SSH' }]);
    expect(host.commands).toEqual([SHELL_COMMAND]);
  });

  it('leaves whether commands run unsettled when the shell itself couldn’t start, or nothing came back', async () => {
    for (const shell of [
      { stderr: '/bin/sh: No such file or directory\n', code: 127 },
      { code: null },
      'hang',
      'withhold',
      'drop'
    ] as ExecAnswer[]) {
      const started = Date.now();
      const { probe } = await probed(answers(shell));
      expect(probe.report).toEqual(NODE_REPORTS.timedOut);
      expect(Date.now() - started).toBeLessThan(5000);
    }
  });

  it('leaves what the selector offers unsettled when it never answers, keeping what the shell found', async () => {
    const { probe } = await probed(answers({ stdout: shellSays('found') }, 'hang'));
    expect(probe.report).toEqual(NODE_REPORTS.unreadSelector);
    expect(probe.checks.at(-1)).toEqual({ name: 'What the selector offers', outcome: 'not found out: no answer in time' });
  });

  it('finds the connected folder where SFTP starts its session elsewhere than the home folder', async () => {
    // As OpenSSH's `internal-sftp -d %d/public_html` does: the folder `site` is public_html/site in the home folder.
    const { probe } = await probed(answers({ stdout: shellSays('missing') }), { start: '/home/books/public_html', folder: 'site' });
    expect(probe.report.facts).toMatchObject({ home: '/home/books', folder: 'public_html/site' });
  });

  it('reads apps the selector names under the home folder as SFTP takes it, through a link', async () => {
    // /home/books is a link to /home2/books, which is how the selector names the account's apps.
    const selector = SELECTOR_WITH_APPS.replace('"/home/books/apps/books"', '"/home2/books/apps/books"');
    const { probe } = await probed(answers({ stdout: shellSays('found') }, { stdout: selector }), {
      links: { '/home/books': '/home2/books' }
    });
    expect(probe.report).toEqual(AVAILABLE);
    expect(probe.report.facts).toMatchObject({ home: '/home/books', folder: 'public_html' });
  });

  it('places the connected folder against the home folder on whole path parts', () => {
    expect(folderPlace('/home/books', '/home/books')).toBe('.');
    expect(folderPlace('/home/books', '/home/books/public_html')).toBe('public_html');
    expect(folderPlace('/home/books', '/home/booksellers/public_html')).toBe('/home/booksellers/public_html');
    expect(folderPlace('/', '/srv/www')).toBe('srv/www');
    expect(folderPlace('/home/books', 'relative')).toBeNull();
  });

  it('names an SSH server or FTP server as it named itself, and nothing else of a welcome', () => {
    expect(softwareOf('sftp', 'OpenSSH_9.6p1')).toBe('SSH server OpenSSH_9.6p1');
    expect(softwareOf('sftp', 'dropbear_2022.83')).toBe('SSH server dropbear_2022.83');
    expect(softwareOf('sftp', 'OpenSSH_for_Windows_8.1')).toBe('SSH server OpenSSH_for_Windows_8.1');
    expect(softwareOf('sftp', 'Example Hosting at 203.0.113.9')).toBeNull();
    // A server's own name or address in the place of its software is never repeated.
    expect(softwareOf('sftp', '203.0.113.9')).toBeNull();
    expect(softwareOf('sftp', 'books.ssh.example')).toBeNull();
    expect(softwareOf('ftps', '---------- Welcome to Pure-FTPd [privsep] [TLS] ----------\nYou are user number 1 of 50 allowed.')).toBe(
      'FTP server Pure-FTPd'
    );
    expect(softwareOf('ftps', 'ProFTPD 1.3.8b Server (books.example) [203.0.113.9]')).toBe('FTP server ProFTPD 1.3.8b');
    expect(softwareOf('ftps', 'Books Hosting FTP')).toBeNull();
    expect(softwareOf('ftps', undefined)).toBeNull();
  });
});

describe('the host report (#3336)', () => {
  const at = { builder: '1.4.0', at: new Date('2026-12-03T09:30:00.250Z') };

  it('names the protocol, server software, verdict, each check, and the Node.js versions and apps found', async () => {
    const { probe } = await probed(answers({ stdout: shellSays('found') }, { stdout: SELECTOR_WITH_APPS }));
    expect(hostReportText(probe, at)).toBe(
      [
        'SiteOrigin Builder host report',
        'Builder: 1.4.0',
        'Made: 2026-12-03T09:30:00Z',
        'Protocol: SFTP',
        'Server software: SSH server OpenSSH_8.0',
        '',
        'Node.js apps: available. The host offers Node.js 22.18.0.',
        'The build needs Node.js 22.17.0 or newer.',
        '',
        'Checks',
        '- Sign in, and put a file in the folder and delete it: done',
        '- Shell commands: run',
        '- CloudLinux Node.js selector (cloudlinux-selector): found',
        '- Node.js versions offered: 18.20.8, 22.18.0, 24.5.0 (not enabled)',
        '- Node.js apps on the account: 3',
        '  - apps/books: books.example, Node.js 22.18.0, startup file app.cjs, production, running',
        '  - apps/shop: books.example/shop, Node.js 22.18.0, startup file app.cjs, production, running',
        '  - old-api: api.books.example/v1, Node.js 18.20.8, startup file server.mjs, development, stopped',
        '- Home folder: /home/books',
        '- Connected folder: public_html, in the home folder',
        ''
      ].join('\n')
    );
  });

  /** The report of `facts`' verdict, without checks. */
  const verdictOf = (report: (typeof NODE_REPORTS)[keyof typeof NODE_REPORTS]) =>
    hostReportText({ report, software: null, checks: [], appsLeftOut: 0, homeReal: null, startReal: null }, at).split('\n')[6];

  it('says why a host can’t run the build, or why that isn’t known, in plain words', () => {
    expect(verdictOf(NODE_REPORTS.onlyOldVersions)).toBe(
      'Node.js apps: unavailable. The newest Node.js the host offers is 22.16.0, older than the build needs.'
    );
    expect(verdictOf(NODE_REPORTS.noSelector)).toBe(
      'Node.js apps: unavailable. The server has no CloudLinux Node.js selector (cloudlinux-selector), which cPanel hosting runs Node.js apps with.'
    );
    expect(verdictOf(NODE_REPORTS.selectorOff)).toBe('Node.js apps: unavailable. The host has switched Node.js apps off.');
    expect(verdictOf(NODE_REPORTS.noVersions)).toBe(
      'Node.js apps: unavailable. The Node.js selector offers no Node.js version an app can use.'
    );
    expect(verdictOf(NODE_REPORTS.ftps)).toBe('Node.js apps: unknown. FTPS can’t run commands, so nothing could be looked at.');
    expect(verdictOf(NODE_REPORTS.sftpOnly)).toBe(
      'Node.js apps: unknown. This account can’t run commands over SSH, so nothing could be looked at.'
    );
    expect(verdictOf(NODE_REPORTS.unclearVersion)).toBe(
      'Node.js apps: unknown. The host doesn’t say which release of Node.js 22 it offers, so whether it is 22.17.0 or newer can’t be told.'
    );
    expect(verdictOf(NODE_REPORTS.timedOut)).toBe('Node.js apps: unknown. Not everything could be found out: see the checks below.');
  });

  it('takes the credential out of what the server named, in every form the log does, and leaves the report’s own words alone', () => {
    const body = 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ';
    const credential = {
      password: 'horse+pond/42',
      passphrase: 'correct horse battery staple',
      privateKey: `-----BEGIN OPENSSH PRIVATE KEY-----\n${body}\n-----END OPENSSH PRIVATE KEY-----\n`
    };
    const base64 = Buffer.from(credential.passphrase).toString('base64').replace(/=+$/, '');
    const shop = {
      root: 'apps/shop',
      domain: 'books.example',
      path: encodeURIComponent(credential.password),
      version: '22.18.0',
      startupFile: `start-${base64}.cjs`,
      mode: 'production' as const,
      running: true
    };
    const apps = [
      shop,
      { ...shop, root: `apps/${body}`, path: 'horse%2bpond%2f42', startupFile: 'app.cjs' },
      { ...shop, root: 'apps/mixed', path: 'horse%2Bpond%2f42', startupFile: 'app.cjs' }
    ];
    const probe: HostProbe = {
      report: webServerNodeReport(serverFacts({ apps })),
      software: `OpenSSH_${credential.password}`,
      checks: [],
      appsLeftOut: 0,
      homeReal: null,
      startReal: null
    };
    const text = hostReportText(probe, { ...at, credential });
    expect(text).toContain(
      '  - apps/shop: books.example/[secret], Node.js 22.18.0, startup file start-[secret].cjs, production, running\n'
    );
    expect(text).toContain('  - apps/[secret]: books.example/[secret], Node.js 22.18.0, startup file app.cjs, production, running\n');
    expect(text).toContain('  - apps/mixed: books.example/[secret], Node.js 22.18.0, startup file app.cjs, production, running\n');
    for (const leak of [
      credential.password,
      encodeURIComponent(credential.password),
      'horse%2bpond%2f42',
      'horse%2Bpond%2f42',
      base64,
      body
    ])
      expect(text).not.toContain(leak);
    // A password that is a word of the report's own leaves that word be; one a server names as a version is taken out.
    expect(hostReportText(probe, { ...at, credential: { password: 'SFTP' } })).toContain('Protocol: SFTP\n');
    expect(hostReportText(probe, { ...at, credential: { password: '22.18.0' } })).not.toContain('22.18.0');
    expect(hostReportText(probe, { ...at, credential: { password: 'production' } })).not.toContain('production');
    // A password with an escape of its own in it, as the server names it in either case.
    const escaped: HostProbe = {
      ...probe,
      report: webServerNodeReport(
        serverFacts({
          apps: [
            { ...shop, path: 'a%2fbcd' },
            { ...shop, root: 'apps/upper', path: 'a%2Fbcd' }
          ]
        })
      )
    };
    expect(hostReportText(escaped, { ...at, credential: { password: 'a%2fbcd' } })).not.toMatch(/a%2fbcd/i);
    const exited: HostProbe = {
      ...probe,
      checks: [{ name: 'Shell commands', outcome: 'not found out: the check could not start (exit status 4242)' }]
    };
    expect(hostReportText(exited, { ...at, credential: { password: '4242' } })).not.toContain('4242');
    // A character that is taken out of the report can't hide a password.
    const split: HostProbe = {
      ...probe,
      report: webServerNodeReport(serverFacts({ apps: [{ ...shop, startupFile: 'pond\u008542.cjs' }] }))
    };
    expect(hostReportText(split, { ...at, credential: { password: 'pond42' } })).not.toContain('pond42');
  });

  it('says a folder outside the home folder is outside it, without naming it', async () => {
    const { probe } = await probed(answers({ stdout: shellSays('missing') }), { folder: '/srv/www' });
    expect(probe.report.facts.folder).toBe('/srv/www');
    const text = hostReportText(probe, at);
    expect(text).toContain('- Connected folder: outside the home folder\n');
    expect(text).not.toContain('/srv');
  });

  it('goes to the log whole, in parts on whole lines when it is longer than one entry holds', () => {
    const outputs: [string, string][] = [];
    const log = { output: (what: string, text: string) => outputs.push([what, text]) } as unknown as WebServerLog;
    const long = `${Array.from({ length: 400 }, (_, i) => `  - apps/app-${i}: books.example/app-${i}, Node.js 22, startup file app.cjs, production, running`).join('\n')}\n`;
    logHostReport(log, long);
    expect(outputs.length).toBeGreaterThan(1);
    expect(outputs.map(([what]) => what)).toEqual(outputs.map((_, i) => `host report, part ${i + 1} of ${outputs.length}`));
    expect(outputs.every(([, part]) => part.length <= 5000)).toBe(true);
    expect(`${outputs.map(([, part]) => part).join('\n')}\n`).toBe(long);
    outputs.length = 0;
    logHostReport(log, 'one\ntwo\n');
    expect(outputs).toEqual([['host report', 'one\ntwo']]);
  });
});

describe('Test and connect, with what the server can run (#3336)', () => {
  it('gives the host report with the test, and the same report goes to the log, with no secret or private path in either', async () => {
    // An app named for the password, as a server could echo anything back.
    const selector = SELECTOR_WITH_APPS.replace('"server.mjs"', JSON.stringify(PASSWORD));
    const { host, target } = await account(answers({ stdout: shellSays('found') }, { stdout: selector }));
    const log = logFile();
    const result = await testWebServer(target, connectWebServer, signal(), {
      log: openWebServerLog(log.write, 'Test and connect', target),
      builder: '1.4.0',
      probeTimeouts: QUICK
    });
    expect(result).toMatchObject({ found: [], host: { status: 'available', reason: null } });
    expect(result.host.text).toContain('- Node.js apps on the account: 3\n');
    expect(result.host.text).toContain('startup file [secret]');
    const written = log.text();
    // Each line of the report, marked as the server's text, in the log.
    for (const line of result.host.text.trimEnd().split('\n')) if (line) expect(written).toContain(`  | ${line}\n`);
    for (const text of [result.host.text, written])
      for (const secret of [
        PASSWORD,
        ...APP_SECRETS,
        'neighbour',
        'apps/private',
        '/opt/alt',
        '/home/books/logs',
        'API_KEY',
        'DATABASE_URL'
      ])
        expect(text).not.toContain(secret);
    // The log names the server it is about (#3334); the report, which is sent on, doesn't.
    expect(result.host.text).not.toMatch(/127\.0\.0\.1|books@|:\d{4,5}\b/);
    // The selector's own answer is never written: only what the report kept of it.
    expect(written).not.toContain('available_versions');
    expect(readdirSync(join(host.root, 'home/books/public_html'))).toEqual(['site']);
  });

  it('still passes when the probe is held back or refused, saying so in the report', async () => {
    for (const shell of ['withhold', null] as (ExecAnswer | null)[]) {
      const { host, target } = await account(answers(shell));
      const started = Date.now();
      const result = await testWebServer(target, connectWebServer, signal(), { probeTimeouts: QUICK });
      expect(Date.now() - started).toBeLessThan(5000);
      expect(result).toMatchObject({ found: [], host: { status: 'unknown', reason: shell ? 'unsettled' : 'no-commands' } });
      expect(result.host.text).toContain(shell ? '- Shell commands: not found out: no answer in time' : '- Shell commands: refused');
      expect(readdirSync(join(host.root, 'home/books/public_html'))).toEqual(['site']);
      await expect.poll(() => host.connections()).toBe(0);
    }
  });

  it('stops when canceled while the probe waits on the server, as Test and connect always has', async () => {
    const { host, target } = await account(answers('withhold'));
    const abort = new AbortController();
    // The probe's own deadlines (10 s and more) are far longer than the stop takes.
    const testing = testWebServer(target, connectWebServer, abort.signal);
    await expect.poll(() => host.commands.length).toBe(1);
    const stopped = Date.now();
    abort.abort();
    await expect(testing).rejects.toMatchObject({ code: 'cancelled' });
    await expect.poll(() => host.connections(), { timeout: 2000 }).toBe(0);
    expect(Date.now() - stopped).toBeLessThan(2000);
  });

  it.runIf(FTPS_HOST_AVAILABLE)('reports unknown over FTPS, as commands can’t be run there, naming the FTP server', async () => {
    const host = await startFtpsHost({ welcome: '---------- Welcome to Pure-FTPd [privsep] [TLS] ----------' });
    closing.push(() => host.close());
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
    const result = await testWebServer(target, connectWebServer, signal());
    expect(result.host).toMatchObject({ status: 'unknown', reason: 'no-commands' });
    expect(result.host.text).toContain('Protocol: FTPS\nServer software: FTP server Pure-FTPd\n');
    expect(result.host.text).toContain('- Shell commands: not run: FTPS can’t run commands\n');
    expect(result.host.text).not.toContain('Home folder');
  });

  it('keeps every report it writes to #3335’s shape', async () => {
    const probes: HostProbe[] = [];
    for (const [shell, selector] of [
      [{ stdout: shellSays('found') }, { stdout: SELECTOR_WITH_APPS }],
      [{ stdout: shellSays('found', 'not a folder') }, { stdout: SELECTOR_ONLY_OLD }],
      [{ stdout: shellSays('found') }, { stdout: SELECTOR_FAILED, code: 1 }]
    ] as [ExecAnswer, ExecAnswer][])
      probes.push((await probed(answers(shell, selector))).probe);
    for (const p of probes) expect(webServerNodeReportOk(p.report)).toBe(true);
    expect(probes[1].report.facts).toMatchObject({ home: null, folder: null });
    expect(probes[2].report).toEqual(webServerNodeReport(serverFacts({ versions: null, apps: null })));
    expect(probes[0].report).toEqual(AVAILABLE);
  });
});
