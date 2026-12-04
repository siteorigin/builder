/**
 * What a cPanel account's SSH session prints for the host report's two commands (#3336): the shell check, and
 * `cloudlinux-selector get --json --interpreter nodejs`, on the hosts a report meets. The selector's answers follow the
 * JSON CloudLinux documents for its Node.js selector (docs.cloudlinux.com, Command-line tools › Node.js Selector): its
 * versions keyed as full releases, or by their major with the release beside it as newer selectors write them, and
 * each version's apps by user. The account is `books`, at /home/books, as fixtures/web-server-node.ts has it. Its apps
 * carry environment variables, which are the account's secrets and must reach no report or log.
 */
import type { WebServerExistingApp } from '@shared/web-server-app';
import type { ExecAnswer } from '../sftp-test-server';
import { EXISTING_APPS } from './web-server-node';

export const ACCOUNT = { username: 'books', home: '/home/books' } as const;
/** The account as the selector's answer is read for it: its user name, and its home folder as the shell names it. */
export const READ_AS = { username: ACCOUNT.username, homes: [ACCOUNT.home] };

/** The two commands the probe runs, written out here rather than taken from the code, so a change to either is seen. */
export const SHELL_COMMAND = `/bin/sh -c 'echo; echo siteorigin-builder-probe; echo "home=$HOME"; if command -v cloudlinux-selector >/dev/null 2>&1; then echo selector=found; else echo selector=missing; fi'`;
export const SELECTOR_COMMAND = 'cloudlinux-selector get --json --interpreter nodejs';

/** Values of the account's apps' environment variables: in no report, and in no log. */
export const APP_SECRETS = ['sk_live_books_4242', 'postgres://books:hunter2@db.internal/books'];

/** What the shell check prints where commands run, after a login script's own line. */
export const shellSays = (selector: 'found' | 'missing', home: string = ACCOUNT.home): string => `Welcome back to Books Hosting\nsiteorigin-builder-probe\nhome=${home}\nselector=${selector}\n`;

const app = (domain: string, uri: string, mode: string, startup: string, status: string, env: Record<string, string>) => ({
  domain,
  app_uri: uri,
  app_mode: mode,
  startup_file: startup,
  app_status: status,
  config_files: ['package.json'],
  env_vars: env,
  passenger_log_file: '/home/books/logs/passenger.log'
});

/**
 * Three apps on the account, on Node.js 18 and 22 (fixtures' EXISTING_APPS, at the releases SELECTOR_APPS names), with
 * 24 installed and not enabled: as serverFacts() has it. A neighbour's app rides along, as only a hoster's answer would
 * have it: never the account's, though the neighbour shares its home folder.
 */
export const SELECTOR_WITH_APPS = JSON.stringify(
  {
    selector_enabled: true,
    default_version: '22.18.0',
    result: 'success',
    timestamp: 1764748800.123,
    cache_status: 'ready',
    available_versions: {
      '18.20.8': {
        name_modifier: '',
        status: 'enabled',
        base_dir: '/opt/alt/alt-nodejs18',
        users: { books: { homedir: '/home/books', applications: { 'old-api': app('api.books.example', 'v1/', 'development', 'server.mjs', 'stopped', { API_KEY: APP_SECRETS[0] }) } } }
      },
      '22.18.0': {
        name_modifier: '',
        status: 'enabled',
        base_dir: '/opt/alt/alt-nodejs22',
        users: {
          books: {
            homedir: '/home/books',
            applications: {
              '/home/books/apps/books': app('books.example', '', 'production', 'app.cjs', 'started', { DATABASE_URL: APP_SECRETS[1] }),
              'apps/shop': app('books.example', '/shop', 'production', 'app.cjs', 'started', {})
            }
          },
          neighbour: { homedir: '/home/books', applications: { 'apps/private': app('neighbour.example', '', 'production', 'app.js', 'started', { TOKEN: 'neighbour-token' }) } }
        }
      },
      '24.5.0': { name_modifier: '', status: 'disabled', base_dir: '/opt/alt/alt-nodejs24', users: {} }
    }
  },
  null,
  2
);

/** Node.js 18, 20 and 22.16.0 only, keyed by their major as newer selectors do, and no apps yet. */
export const SELECTOR_ONLY_OLD = JSON.stringify({
  selector_enabled: true,
  result: 'success',
  timestamp: 1764748800.5,
  available_versions: {
    '18': { status: 'enabled', full_version: '18.20.8', base_dir: '/opt/alt/alt-nodejs18', users: {} },
    '20': { status: 'enabled', base_dir: '/opt/alt/alt-nodejs20' },
    '22': { status: 'enabled', full_version: '22.16.0', base_dir: '/opt/alt/alt-nodejs22', users: { books: { homedir: '/home/books', applications: {} } } }
  }
});

/** The host has switched Node.js apps off for the account. */
export const SELECTOR_OFF = JSON.stringify({ selector_enabled: false, result: 'success', timestamp: 1764748801, available_versions: { '22.18.0': { status: 'enabled', users: {} } } });

/** A failure, in the selector's JSON: its message names a path of the account's. */
export const SELECTOR_FAILED = JSON.stringify({ result: 'Cannot read /home/books/.cl.selector/selector.json: Permission denied', timestamp: 1764748802 });

/** SELECTOR_WITH_APPS's apps as the probe reads them: EXISTING_APPS, each at the release its version is listed as. */
export const SELECTOR_APPS: WebServerExistingApp[] = EXISTING_APPS.map((a) => ({ ...a, version: a.version === '18' ? '18.20.8' : '22.18.0' }));

/** How the local SFTP server answers the probe's commands: the shell check with `shell`, the selector with `selector`, anything else refused. */
export const answers =
  (shell: ExecAnswer | null, selector: ExecAnswer | null = null) =>
  (command: string): ExecAnswer | null =>
    command === SHELL_COMMAND ? shell : command === SELECTOR_COMMAND ? selector : null;

/** A Node.js app as the fake selector keeps it: its address, the release it runs on (as `get` keys it), and its settings. */
export interface FakeApp {
  domain: string;
  uri: string;
  version: string;
  startup: string;
  mode: 'production' | 'development';
  status: 'started' | 'stopped';
  env?: Record<string, string>;
}

/** The selector's commands that change an app (#3341), as the fake parses them. */
type Change = 'create' | 'set' | 'restart';

/**
 * The account's `cloudlinux-selector` as a stateful fake (#3341): `get` lists its versions and apps as SELECTOR_WITH_APPS
 * does (by release, apps by user), and create, set and restart change them as the selector does, each answered with
 * its JSON. `next[action]` changes how the next such command goes, once: `after`, done and then answered so (a reply
 * lost once it was done, `drop` or `hang`); `instead`, answered so without being done. Every command is in `calls`.
 * A `set` with `--env-vars` (#3342) gives the app the variables it names: in place of those it had, or, as `envVars:
 * 'merge'` has it (CloudLinux doesn't say which its selector does), added to them.
 */
export function fakeSelector(opts: { versions?: Record<string, 'enabled' | 'disabled'>; apps?: Record<string, FakeApp>; home?: string; username?: string; envVars?: 'replace' | 'merge' } = {}) {
  const versions = opts.versions ?? { '20.19.0': 'enabled', '22.18.0': 'enabled', '24.5.0': 'enabled' };
  const home = opts.home ?? ACCOUNT.home;
  const apps = new Map(Object.entries(opts.apps ?? {}));
  const calls: string[] = [];
  const next: Partial<Record<Change, { after?: ExecAnswer; instead?: ExecAnswer }>> = {};
  const answer = (result: string, code: number): ExecAnswer => ({ stdout: `Welcome back to Books Hosting\n${JSON.stringify({ result, timestamp: 1764748900.25 })}\n`, code });
  const release = (major: string) => Object.keys(versions).find((v) => v.split('.')[0] === major && versions[v] === 'enabled');
  const get = () =>
    JSON.stringify({
      selector_enabled: true,
      default_version: Object.keys(versions).at(-1),
      result: 'success',
      timestamp: 1764748800.5,
      cache_status: 'ready',
      available_versions: Object.fromEntries(
        Object.entries(versions).map(([v, status]) => [
          v,
          { name_modifier: '', status, base_dir: `/opt/alt/alt-nodejs${v.split('.')[0]}`, users: { [opts.username ?? ACCOUNT.username]: { homedir: home, applications: Object.fromEntries([...apps].filter(([, a]) => a.version === v).map(([root, a]) => [root, app(a.domain, a.uri, a.mode, a.startup, a.status, a.env ?? {})])) } } }
        ])
      )
    });
  const exec = (command: string): ExecAnswer | null => {
    calls.push(command);
    if (command === SHELL_COMMAND) return { stdout: shellSays('found', home) };
    if (command === SELECTOR_COMMAND) return { stdout: get() };
    const m = /^cloudlinux-selector (create|set|restart) --json --interpreter nodejs((?: --[a-z-]+='[^']*')+)$/.exec(command);
    if (!m) return null;
    const action = m[1] as Change;
    const flags = Object.fromEntries([...m[2].matchAll(/--([a-z-]+)='([^']*)'/g)].map((x) => [x[1], x[2]]));
    const how = next[action];
    delete next[action];
    if (how?.instead) return how.instead;
    const root = flags['app-root'];
    const had = apps.get(root);
    if (action === 'create') {
      if (had || [...apps.values()].some((a) => a.domain === flags.domain && a.uri === flags['app-uri'])) return answer(`Application ${root} already exists`, 1);
      const version = release(flags.version);
      if (!version) return answer(`Version ${flags.version} is not installed`, 1);
      apps.set(root, { domain: flags.domain, uri: flags['app-uri'], version, startup: flags['startup-file'], mode: flags['app-mode'] as FakeApp['mode'], status: 'started' });
    } else if (!had) return answer(`No application ${root}`, 1);
    else if (action === 'set') {
      const version = flags['new-version'] === undefined ? had.version : release(flags['new-version']);
      if (!version) return answer(`Version ${flags['new-version']} is not installed`, 1);
      const sent = flags['env-vars'] === undefined ? undefined : (JSON.parse(flags['env-vars']) as Record<string, string>);
      const env = !sent ? had.env : opts.envVars === 'merge' ? { ...had.env, ...sent } : sent;
      apps.set(root, { ...had, version, startup: flags['startup-file'] ?? had.startup, domain: flags['new-domain'] ?? had.domain, uri: flags['new-app-uri'] ?? had.uri, ...(env ? { env } : {}) });
    } else apps.set(root, { ...had, status: 'started' });
    return how?.after ?? answer('success', 0);
  };
  /** The selector's commands that changed an app, or were asked to, by action. */
  const changes = (action?: Change) => calls.filter((c) => (action ? c.startsWith(`cloudlinux-selector ${action} `) : /^cloudlinux-selector (create|set|restart) /.test(c)));
  return { versions, apps, calls, next, exec, changes };
}
