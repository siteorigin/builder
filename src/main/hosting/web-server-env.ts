/**
 * A full site's environment variables on the Node.js app it is published to on the author's own web server (#3342).
 * Where Builder sets the app up itself through CloudLinux's Node.js selector over SSH (#3341), the selector keeps the
 * app's variables: they are read from its list of apps (`cloudlinux-selector get`), and set or removed with one `set
 * --env-vars` that sends the app's whole set, as the selector takes it, then read back to check the set is just as sent,
 * values and all, and the app restarted so it runs with them. Only this project's app (ownApp) is changed. Anywhere
 * else (FTPS, an account that can't run commands, no selector, an app's folder the selector can't be asked about) the
 * author adds them under the app in cPanel's Setup Node.js App (`setup: 'cpanel'`); an app the site hasn't been
 * published to yet has its variables set once the first publish has set it up (`setup: 'publish-first'`).
 *
 * The values are the account's secrets, the app's other variables' as much as the one changed: none reaches the log,
 * an error's message or anything returned. The connection is never one the log watches, as a refused command would be
 * written there whole, and the log is told what happens in Builder's own words only. The selector is never trusted to
 * replace the set rather than add to it (CloudLinux doesn't say which), nor to restart the app: what it lists after a
 * change is what happened.
 */
import type { HostingEnvSetup } from '@shared/hosting';
import { HostingError } from './provider';
import {
  CommandRefused,
  CommandTimedOut,
  ConnectionLost,
  WebServerError,
  type RemoteFolder,
  type RemoteRun,
  type WebServerConnector,
  type WebServerTarget
} from './web-server';
import type { WebServerLog } from './web-server-log';
import {
  nodeAppHost,
  nodeAppWanted,
  ownApp,
  readSelectorReply,
  restartCommand,
  runChange,
  SELECTOR_CHANGE_TIMEOUT,
  selectorCommand,
  type SelectorReply
} from './web-server-node-app';
import {
  absoluteFolder,
  jsonIn,
  PROBE_TIMEOUTS,
  probeWebServer,
  SELECTOR_CHECK,
  SELECTOR_MAX_BYTES,
  selectorAppRoot
} from './web-server-probe';

/** The app whose variables are read or changed, and how to reach it. */
export interface WebServerEnvAt {
  /** The full site's target, signed in to with the credential kept for it, its identity pinned. */
  target: WebServerTarget;
  /** The app's folder as cPanel names it (WebServerNodeApp's `root`). */
  root: string;
  /** The address the app is reached at (the target's Public URL). */
  publicUrl: string;
  /** The project (its ID), whose app alone is changed. */
  owner: string;
  connect: WebServerConnector;
  /** Stops it at once: the connection is closed under whatever is under way. */
  signal: AbortSignal;
  log?: WebServerLog;
  timeouts?: Partial<typeof PROBE_TIMEOUTS> & { change?: number };
}

/** The longest `set --env-vars` command sent, in bytes: a shell's command line holds far more, a server's may not. */
export const ENV_COMMAND_MAX_BYTES = 64 * 1024;

/**
 * A JSON string the account's shell takes as it is in single quotes, whichever it is (sh, bash, csh, tcsh, fish): each
 * character outside printable ASCII, and `"`, `'`, `!` and `\`, written as `\uXXXX` (each half of a pair apart), so the
 * only backslash in it is one before a `u`, which none of those shells changes in single quotes.
 */
function jsonText(text: string): string {
  let out = '"';
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    out +=
      c >= 0x20 && c < 0x7f && c !== 0x22 && c !== 0x27 && c !== 0x21 && c !== 0x5c ? text[i] : `\\u${c.toString(16).padStart(4, '0')}`;
  }
  return `${out}"`;
}

/** The app's whole set of variables as `--env-vars` takes it: a JSON object, written as jsonText writes each string. */
export const envVarsJson = (vars: ReadonlyMap<string, string>): string =>
  `{${[...vars].map(([name, value]) => `${jsonText(name)}:${jsonText(value)}`).join(',')}}`;

/**
 * The selector's change of the app in `root` to have `vars` as its variables: one word in single quotes, checked to
 * hold nothing a shell would change rather than taken to. Throws HostingError for a set too long to send.
 */
export function envCommand(root: string, vars: ReadonlyMap<string, string>): string {
  const json = envVarsJson(vars);
  if (/['!\u0000-\u001f\u007f-￿]/.test(json) || /\\(?!u[0-9a-f]{4})/.test(json))
    throw new Error('a value the shell can’t be given as it is');
  const command = `${selectorCommand('set', root)} --env-vars='${json}'`;
  if (Buffer.byteLength(command) > ENV_COMMAND_MAX_BYTES)
    throw new HostingError(
      'failed',
      `The app’s variables together are too long to send through the server’s Node.js selector, so nothing was changed. Set them under the app in cPanel’s Setup Node.js App instead.`,
      { remedy: true }
    );
  return command;
}

const objectOf = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** An app's `env_vars` as the selector lists them: each a string, or null when one isn't (what it has isn't known whole). */
function varsOf(v: unknown): Map<string, string> | null {
  const listed = objectOf(v);
  if (!listed) return null;
  const vars = new Map<string, string>();
  for (const [name, value] of Object.entries(listed)) {
    if (typeof value !== 'string') return null;
    vars.set(name, value);
  }
  return vars;
}

const sameVars = (a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean =>
  a.size === b.size && [...a].every(([name, value]) => b.has(name) && b.get(name) === value);

/**
 * The variables of the app in `root`, as `cloudlinux-selector get --json --interpreter nodejs` lists them (read as
 * readSelectorAnswer reads the apps: by user, `account.username` alone, or directly, by a folder below the home folder
 * or absolute in it): null when it lists no app there, `unread` when its answer, or the app's variables in it, can't be
 * read whole. An app listed twice (under its major and its release) must list the same variables both times.
 */
export function readAppEnv(
  run: RemoteRun,
  account: { username: string; homes: readonly (string | null)[] },
  root: string
): Map<string, string> | null | 'unread' {
  if (run.truncated) return 'unread';
  const json = jsonIn(run.stdout);
  const listed = objectOf(json?.available_versions);
  if (!json || json.result !== 'success' || json.selector_enabled === false || !listed) return 'unread';
  let found: Map<string, string> | null = null;
  for (const value of Object.values(listed)) {
    const entry = objectOf(value);
    if (!entry) continue;
    const users = objectOf(entry.users);
    const own = users && Object.hasOwn(users, account.username) ? objectOf(users[account.username]) : null;
    const homes = [...account.homes, own?.homedir].map(absoluteFolder).filter((h): h is string => h !== null);
    for (const list of [objectOf(entry.applications), objectOf(own?.applications)])
      for (const [key, app] of Object.entries(list ?? {})) {
        if (selectorAppRoot(key, homes) !== root) continue;
        const vars = varsOf(objectOf(app)?.env_vars);
        if (!vars || (found && !sameVars(found, vars))) return 'unread';
        found = vars;
      }
  }
  return found;
}

/** Why a command gave no answer, in a few words of Builder's own. */
const unanswered = (e: unknown): string =>
  e instanceof CommandTimedOut ? 'no answer in time' : e instanceof CommandRefused ? 'the server refused to run it' : 'it failed';

/**
 * What signing in to the server for its app's variables came to, in Builder's own words alone: the connector's words
 * can carry what the server said as it closed the connection, which may be anything, a value it holds included.
 */
function signInFailed(e: unknown): HostingError {
  if (e instanceof WebServerError && e.code === 'untrusted-server')
    return new HostingError(
      'failed',
      'The web server showed a different identity from the one accepted for it, so nothing was sent. Check it under Web server with Test and connect, then try again.',
      { remedy: true }
    );
  if (e instanceof WebServerError && e.code === 'auth-rejected')
    return new HostingError(
      'failed',
      'The web server refused the saved password or key. Enter it again under Web server, then try again.',
      { remedy: true }
    );
  return new HostingError(
    'failed',
    'SiteOrigin Builder couldn’t sign in to the web server. Try again, or check it under Web server with Test and connect.',
    { remedy: true }
  );
}

/** Sign in for `work`, and close the connection once it is done, or as `at.signal` stops it. Signing in is said in the log in Builder's own words. */
async function connected<T>(at: WebServerEnvAt, work: (remote: RemoteFolder) => Promise<T>): Promise<T> {
  if (at.signal.aborted) throw new HostingError('cancelled', 'Canceled.');
  const signIn = at.log?.stage('sign in');
  let remote: RemoteFolder;
  try {
    // The connection's own log is left out: what it says of a connection that fails could repeat a command sent on it.
    remote = await at.connect(at.target, at.signal);
  } catch (e) {
    const failed = at.signal.aborted ? new HostingError('cancelled', 'Canceled.') : signInFailed(e);
    signIn?.(`not done: ${failed.message}`);
    throw failed;
  }
  signIn?.();
  const onAbort = () => remote.close();
  at.signal.addEventListener('abort', onAbort, { once: true });
  try {
    if (at.signal.aborted) throw new HostingError('cancelled', 'Canceled.');
    return await work(remote);
  } finally {
    at.signal.removeEventListener('abort', onAbort);
    remote.close();
  }
}

/** The app's variables as the selector lists them now, on the connection open: null for no app in its folder, `unread` when they can't be read whole. */
async function varsNow(remote: RemoteFolder, at: WebServerEnvAt, homes: readonly string[]): Promise<Map<string, string> | null | 'unread'> {
  const said = at.log?.stage('ask the Node.js selector for the app’s variables');
  try {
    const vars = readAppEnv(
      await remote.run!(SELECTOR_CHECK, { timeoutMs: at.timeouts?.selector ?? PROBE_TIMEOUTS.selector, maxBytes: SELECTOR_MAX_BYTES }),
      { username: at.target.username, homes },
      at.root
    );
    said?.(vars === 'unread' ? 'not read' : vars ? `${vars.size} variables` : 'no app in its folder');
    return vars;
  } catch (e) {
    if (e instanceof ConnectionLost) throw e;
    said?.(`not read: ${unanswered(e)}`);
    return 'unread';
  }
}

/** What couldn't be read of the app's variables, said for `doing`. */
const unreadVars = (doing: string) =>
  new HostingError(
    'failed',
    `The server’s Node.js selector didn’t list the app’s variables in a way SiteOrigin Builder could read, so ${doing}. Try again, or see them under the app in cPanel’s Setup Node.js App.`,
    { remedy: true }
  );

/**
 * The app, found as a publish finds it (#3341): where the selector sets it up, in its folder, this project's; with its
 * variables as listed now and the home folder by each name the selector may give it. Else where the author sets them.
 */
async function appFound(
  remote: RemoteFolder,
  at: WebServerEnvAt,
  doing: string
): Promise<{ setup: HostingEnvSetup } | { vars: Map<string, string>; homes: string[] }> {
  const wanted = nodeAppWanted(at.root, at.publicUrl);
  if (!wanted || !remote.run) return { setup: 'cpanel' };
  const host = nodeAppHost(
    await probeWebServer(remote, at.target, { log: at.log, timeouts: at.timeouts, lost: 'throw' }),
    at.target.folder,
    wanted
  );
  if (!host.managed) {
    if (host.unsure)
      throw new HostingError('failed', `SiteOrigin Builder couldn’t find out what the web server runs this time, so ${doing}. Try again.`, {
        remedy: true
      });
    return { setup: 'cpanel' };
  }
  const app = host.apps.find((a) => a.root === at.root);
  // An app put there by hand, or another project's, is changed only once a publish of this project's has taken it on.
  if (!app || !(await ownApp(remote, at.target.folder, at.owner, app, wanted, { major: host.version.name, claims: true })))
    return { setup: 'publish-first' };
  const vars = await varsNow(remote, at, host.homes);
  // The selector listed the app a moment ago: one it now lists nowhere is an answer that can't be read, not no app.
  if (vars === 'unread' || vars === null) throw unreadVars(doing);
  return { vars, homes: host.homes };
}

/** Whether something gave out under it rather than the server's own answer: the connection, or the call being stopped. */
const gaveOut = (e: unknown): boolean => e instanceof ConnectionLost || !(e instanceof HostingError);

/**
 * Which of `names` the app has (#3342): only names, never a value. Where Builder can't read them, where the author
 * sets them. Throws HostingError: `cancelled` once stopped, else `failed` in words the editor may show.
 */
export async function listWebServerEnv(
  at: WebServerEnvAt,
  names: readonly string[]
): Promise<{ setup: HostingEnvSetup } | { set: string[] }> {
  if (at.target.protocol === 'ftps') return { setup: 'cpanel' };
  const doing = 'its variables couldn’t be read';
  try {
    return await connected(at, async (remote) => {
      const found = await appFound(remote, at, doing);
      return 'setup' in found ? found : { set: names.filter((n) => found.vars.has(n)) };
    });
  } catch (e) {
    if (e instanceof HostingError) throw e;
    if (at.signal.aborted) throw new HostingError('cancelled', 'Canceled.');
    throw new HostingError('failed', `The connection to the web server closed, so ${doing}. Try again.`, { remedy: true });
  }
}

/**
 * What a change to the app's variables came to: done and the app restarted, or done and its restart not confirmed;
 * `othersChanged`, done but with the app's other variables not as sent (changed meanwhile), so the app wasn't
 * restarted with a set no one checked. Else where the author makes it.
 */
export type WebServerEnvChange = { setup: HostingEnvSetup } | { restarted: boolean; othersChanged?: true };

/**
 * Set `name` on the app to `value`, or remove it (`value` null), then restart the app (#3342): the app's whole set is
 * sent, every other variable as it was, and read back to check it is just as sent. One already as asked is not sent
 * again, but the app is still restarted, as an earlier change's restart may not have been. Throws HostingError: `failed`
 * in words the editor may show, `cancelled` with nothing sent, and `outcome-unknown` when what was sent may or may not
 * have been done; never with a value in it.
 */
export async function changeWebServerEnv(at: WebServerEnvAt, name: string, value: string | null): Promise<WebServerEnvChange> {
  if (at.target.protocol === 'ftps') return { setup: 'cpanel' };
  const removing = value === null;
  const doing = `${name} wasn’t ${removing ? 'removed' : 'set'}`;
  const changeMs = at.timeouts?.change ?? SELECTOR_CHANGE_TIMEOUT;
  /** The set sent, once it has been: what the selector lists afterwards decides what came of it. */
  let sent: { want: Map<string, string>; homes: string[] } | null = null;
  /** The app's variables are as asked: once restarted (or not), it is done whatever else happens. */
  let landed = false;

  /** Restart the app once its variables are as asked: whether it was. A connection lost on the way is a restart not confirmed. */
  const restart = async (remote: RemoteFolder): Promise<WebServerEnvChange> => {
    landed = true;
    try {
      const reply = await runChange(remote, restartCommand(at.root), 'restart the app', at.log, changeMs);
      return { restarted: reply.ok };
    } catch (e) {
      if (e instanceof ConnectionLost) return { restarted: false };
      throw e;
    }
  };

  /** What the selector lists after the set, once it is done or gave no answer: the set as sent, else why not. */
  const settle = async (remote: RemoteFolder, reply: SelectorReply | null): Promise<WebServerEnvChange> => {
    const now = await varsNow(remote, at, sent!.homes);
    if (now instanceof Map && sameVars(now, sent!.want)) return restart(remote);
    // The one asked for is as asked, but the app's others aren't as sent (changed meanwhile, in cPanel say): done, and
    // the app isn't restarted with a set no one checked.
    if (now instanceof Map && (removing ? !now.has(name) : now.get(name) === value)) return { restarted: false, othersChanged: true };
    // The selector said it was done, or ended in failure, and lists the app otherwise: it didn't make the change.
    // Listed in a way that can't be read, it may have made it.
    if (reply && now instanceof Map && (reply.ok || reply.sure)) {
      if (removing && now instanceof Map && now.has(name))
        throw new HostingError(
          'failed',
          `The server’s Node.js selector kept ${name}, so it wasn’t removed. Remove it under the app in cPanel’s Setup Node.js App.`,
          { remedy: true }
        );
      throw new HostingError(
        'failed',
        `The server’s Node.js selector didn’t ${removing ? 'remove' : 'set'} ${name} (${reply.ok ? 'it said it had, but doesn’t list it so' : reply.why}). Try again, or ${removing ? 'remove' : 'set'} it under the app in cPanel’s Setup Node.js App.`,
        { remedy: true }
      );
    }
    throw new HostingError('outcome-unknown', 'The server’s Node.js selector may or may not have made the change.');
  };

  try {
    return await connected(at, async (remote) => {
      const found = await appFound(remote, at, doing);
      if ('setup' in found) return found;
      const want = new Map(found.vars);
      if (removing) want.delete(name);
      else want.set(name, value);
      if (sameVars(found.vars, want)) return restart(remote);
      const command = envCommand(at.root, want);
      if (at.signal.aborted) throw new HostingError('cancelled', 'Canceled.');
      const said = at.log?.stage('Node.js selector: set the app’s variables', `${name} ${removing ? 'removed' : 'set'}`);
      sent = { want, homes: found.homes };
      let reply: SelectorReply;
      try {
        reply = readSelectorReply(await remote.run!(command, { timeoutMs: changeMs, maxBytes: 64 * 1024 }));
      } catch (e) {
        if (e instanceof ConnectionLost) {
          said?.('not settled: the connection closed');
          throw e;
        }
        // Refused, it never ran; with no answer in time, it may still be at work.
        reply = { ok: false, why: unanswered(e), sure: e instanceof CommandRefused };
      }
      said?.(reply.ok ? 'success' : `not done: ${reply.why}`);
      return settle(remote, reply);
    });
  } catch (e) {
    if (landed && gaveOut(e)) return { restarted: false };
    if (!sent) {
      if (e instanceof HostingError) throw e;
      if (at.signal.aborted) throw new HostingError('cancelled', 'Canceled.');
      throw new HostingError(
        'failed',
        e instanceof ConnectionLost ? `The connection to the web server closed, so ${doing}. Try again.` : `${doing}. Try again.`,
        { remedy: true }
      );
    }
    if (!gaveOut(e) || at.signal.aborted)
      throw e instanceof HostingError && e.code !== 'cancelled'
        ? e
        : new HostingError('outcome-unknown', 'Stopped after the change was sent.');
  }
  // The connection gave out once the set was sent: what the selector lists on a new one decides, once.
  at.log?.note('the connection closed after the change was sent: looking again on a new one');
  try {
    return await connected(at, (remote) => settle(remote, null));
  } catch (e) {
    if (landed && gaveOut(e)) return { restarted: false };
    if (e instanceof HostingError && e.code !== 'cancelled' && e.code !== 'failed') throw e;
    throw new HostingError('outcome-unknown', 'The server’s Node.js selector may or may not have made the change.');
  }
}
