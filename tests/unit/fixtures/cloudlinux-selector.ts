/**
 * What a cPanel account's SSH session prints for the host report's two commands (#3336): the shell check, and
 * `cloudlinux-selector get --json --interpreter nodejs`, on the hosts a report meets. The selector's answers follow the
 * JSON CloudLinux documents for its Node.js selector (docs.cloudlinux.com, Command-line tools › Node.js Selector): its
 * versions keyed as full releases, or by their major with the release beside it as newer selectors write them, and
 * each version's apps by user. The account is `books`, at /home/books, as fixtures/web-server-node.ts has it. Its apps
 * carry environment variables, which are the account's secrets and must reach no report or log.
 */
import type { ExecAnswer } from '../sftp-test-server';

export const ACCOUNT = { username: 'books', home: '/home/books' } as const;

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
 * Three apps on the account, on Node.js 18 and 22 (fixtures' EXISTING_APPS), with 24 installed and not enabled: as
 * serverFacts() has it. A neighbour's app rides along, as only a hoster's answer would have it: never the account's.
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
          neighbour: { homedir: '/home/neighbour', applications: { 'apps/private': app('neighbour.example', '', 'production', 'app.js', 'started', { TOKEN: 'neighbour-token' }) } }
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

/** How the local SFTP server answers the probe's commands: the shell check with `shell`, the selector with `selector`, anything else refused. */
export const answers =
  (shell: ExecAnswer | null, selector: ExecAnswer | null = null) =>
  (command: string): ExecAnswer | null =>
    command.startsWith('/bin/sh -c ') ? shell : command.startsWith('cloudlinux-selector ') ? selector : null;
