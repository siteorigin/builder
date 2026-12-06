/**
 * What the author's own web server can run (#3336), found out over the connection Test and connect already made, and
 * the host report that says so: plain text the author can copy, and the log file gets (#3334). Over SFTP the
 * connection is an SSH session, so two commands that change nothing are run: one that shows whether commands run at
 * all, the home folder, and whether CloudLinux's Node.js selector is there; then, where it is, the selector's own list
 * of the Node.js versions it offers and the apps already set up (`cloudlinux-selector get`). Where the connected folder
 * sits in the home folder is asked of SFTP itself, which names both paths as it takes them. FTPS runs no commands,
 * and neither does an SFTP-only account: both are *unknown*.
 *
 * Nothing here throws. A command refused, timed out or cut off leaves what it would have found unsettled (null), and
 * the facts come to a verdict in the shape shared/web-server-app.ts defines. The selector's answer also carries each
 * app's environment variables, which are the account's secrets: only the fields a report keeps are read, and the
 * answer itself is never logged.
 */
import { NODE_SERVER_MIN_VERSION } from '@shared/deploy-target';
import { hostingDomainName, webServerFolder } from '@shared/hosting';
import {
  nodeVersionMeets,
  nodeVersionOk,
  WEB_SERVER_REPORT_APPS,
  WEB_SERVER_REPORT_VERSIONS,
  webServerAppRoot,
  webServerExistingAppOk,
  webServerFactsOk,
  webServerNodeReport,
  webServerNodeVersionOk,
  type WebServerExistingApp,
  type WebServerFacts,
  type WebServerNodeReport,
  type WebServerNodeVersion
} from '@shared/web-server-app';
import {
  CommandRefused,
  CommandTimedOut,
  ConnectionLost,
  normalizeFolder,
  type RemoteFolder,
  type RemoteRun,
  type WebServerTarget
} from './web-server';
import { credentialRedactor, type WebServerLog } from './web-server-log';

/** The line the shell check prints first: seen, commands run. */
const MARKER = 'siteorigin-builder-probe';

/**
 * The shell check, run by /bin/sh whatever the account's own shell is or its PATH holds (csh and fish take a
 * single-quoted argument as it is, so it has no single quote and no `!`): each answer on a line of its own after the
 * marker, which starts a line of its own too, as a login script may print something first without ending its line.
 */
export const SHELL_CHECK = `/bin/sh -c 'echo; echo ${MARKER}; echo "home=$HOME"; if command -v cloudlinux-selector >/dev/null 2>&1; then echo selector=found; else echo selector=missing; fi'`;

/** CloudLinux's Node.js selector, asked for its Node.js versions and the account's apps, in JSON. It changes nothing. */
export const SELECTOR_CHECK = 'cloudlinux-selector get --json --interpreter nodejs';

/** How long each step may take: the selector is a Python program that reads every app's settings. */
export const PROBE_TIMEOUTS = { shell: 10_000, folders: 10_000, selector: 15_000 };
/** The most of a command's output kept: the selector's lists every app with its settings. */
const SHELL_MAX_BYTES = 16 * 1024;
export const SELECTOR_MAX_BYTES = 4 * 1024 * 1024;

/** What one check came to, as the report says it. */
export interface HostCheck {
  name: string;
  outcome: string;
}

/** What the probe found: the facts and the verdict they come to, and what the report says beside them. */
export interface HostProbe {
  report: WebServerNodeReport;
  /** The server software as it named itself, when the name is one of a server Builder knows. */
  software: string | null;
  checks: HostCheck[];
  /** Apps the selector listed that could not be read, and those past the most a report keeps. */
  appsLeftOut: number;
  /**
   * Where SFTP takes the home folder to be, and the folder a session starts in (`.`), links followed: whether a path the
   * upload names below its start is the one the selector names below the home folder (#3341). Null where not found out.
   */
  homeReal: string | null;
  startReal: string | null;
}

/** Why a step gave no answer, in a few words; never the server's own, which may quote anything. */
const failed = (e: unknown): string =>
  e instanceof CommandTimedOut
    ? 'no answer in time'
    : e instanceof ConnectionLost
      ? 'the connection closed'
      : e instanceof CommandRefused
        ? 'the server refused to run it'
        : 'it failed';

/** `work`, or CommandTimedOut after `ms`: a request with no deadline of its own still gives way. */
function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new CommandTimedOut(`no answer within ${ms}ms`)), ms)))
  ]).finally(() => clearTimeout(timer));
}

/** FTP servers as their welcome names them, with the version when it follows. */
const FTP_SERVERS =
  /\b(?:Pure-FTPd|ProFTPD|vsFTPd|FileZilla Server|Microsoft FTP Service|Serv-U(?: FTP Server)?|glFTPd|wu-ftpd|Gene6 FTP Server|Cerberus FTP Server|CrushFTP|Titan FTP Server|WS_FTP Server|Xlight FTP Server|Wing FTP Server)(?:[ /]v?\d+(?:\.\d+){0,3}[a-z]?)?/i;

/** An SSH server's software as it names itself: a product, then its version (`OpenSSH_9.6p1`, `dropbear_2022.83`). */
const SSH_SERVER = /^[A-Za-z]+(?:[_-][A-Za-z]+)*[_-]v?\d{1,4}(?:\.\d{1,4}){0,3}(?:p\d{1,3})?$/;

/**
 * The server software as the report names it: an SSH server's product and version as it sent them (`OpenSSH_8.0`), or
 * the FTP server an FTPS welcome names. Nothing else, which a host may fill with its own name and address.
 */
export function softwareOf(protocol: WebServerTarget['protocol'], said: string | undefined): string | null {
  if (!said) return null;
  if (protocol === 'sftp') return said.length <= 60 && SSH_SERVER.test(said) ? `SSH server ${said}` : null;
  const name = FTP_SERVERS.exec(said)?.[0];
  return name ? `FTP server ${name}` : null;
}

/** Characters that could break a line of the report, or turn its text around; a value of the server's with one is never read. */
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

/** An absolute folder as a target writes one (webServerFolder), or null. */
export const absoluteFolder = (v: unknown): string | null => {
  const f = typeof v === 'string' && !UNPRINTABLE.test(v) ? webServerFolder(v.trim()) : null;
  return f && f.startsWith('/') ? f : null;
};

/** `path` below `dir` on whole path parts, without `dir` (`.` for `dir` itself); null when it isn't below it. */
const below = (dir: string, path: string): string | null =>
  path === dir ? '.' : path.startsWith(dir === '/' ? '/' : `${dir}/`) ? path.slice(dir === '/' ? 1 : dir.length + 1) : null;

/**
 * Where the connected folder is, as WebServerFacts says it, from the paths the server takes `home` and the folder to
 * be (links followed, so a home folder under another name is still found): below the home folder, or absolute when
 * it is outside it. Null when either can't be read.
 */
export function folderPlace(homeReal: string, folderReal: string): string | null {
  const home = absoluteFolder(homeReal);
  const folder = absoluteFolder(folderReal);
  if (!home || !folder) return null;
  return below(home, folder) ?? folder;
}

/** The JSON object in a command's output, after anything a login script may have printed first. */
export function jsonIn(text: string): Record<string, unknown> | null {
  const end = text.lastIndexOf('}');
  // From the first line that starts with it, or else from the first one at all: a login script's line may not end.
  for (const start of new Set([text.search(/^[ \t]*\{/m), text.indexOf('{')])) {
    if (start < 0 || end < start) continue;
    try {
      const json = objectOf(JSON.parse(text.slice(start, end + 1)));
      if (json) return json;
    } catch {
      // Not the object: the next place it may start.
    }
  }
  return null;
}

const objectOf = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** What the selector said, as the report keeps it. */
export interface SelectorAnswer {
  selector: 'on' | 'off';
  versions: WebServerNodeVersion[] | null;
  apps: WebServerExistingApp[] | null;
  appsLeftOut: number;
  /** Why its versions and apps could not be read, when they couldn't. */
  unread: string | null;
}

/**
 * Words that say the host switched the Node.js selector off, outright: the selector, Node.js or its apps *is disabled*
 * (or switched off, turned off, not enabled). Read with quoted text and paths taken out, so a folder named so, or
 * another thing of the selector's switched off (its cache), never reads as the selector off.
 */
/** Room between two words of one phrase: spaces, or the end of a line it wraps at, never a blank line. */
const GAP = String.raw`(?:[ \t]+|[ \t]*\n[ \t]*)`;
const OFF = String.raw`(?:disabled|switched${GAP}off|turned${GAP}off|not${GAP}enabled)`;
const SWITCHED_OFF = new RegExp(
  String.raw`\b(?:node\.?js(?: selector| apps?)?|selector)${GAP}(?:(?:is|are|was|were|has${GAP}been|have${GAP}been)${GAP}${OFF}(?![\w-])|${OFF}(?=[ \t]*(?:$|[.!,;:()[\]–—]|(?:for|on|in|by|at)\b)|[ \t]+-))`,
  'im'
);
/** Whether `sample` says so, outside quotes and paths, line by line. */
const saysOff = (sample: string) =>
  SWITCHED_OFF.test(
    sample
      .replace(/(["'`])[^"'`\n]*\1/g, ' ')
      .split('\n')
      .map((line) =>
        line
          .split(/[ \t\r\f\v\u00a0]+/)
          .filter((word) => !/[/\\]/.test(word))
          .join(' ')
      )
      .join('\n')
  );
/**
 * Whether `text` says so: in its first or its last lines, each on its own, as such a message is short and an answer may
 * be megabytes long. Only whole lines are read, so a cut never ends a sentence or opens a quote; one long line is not.
 */
const switchedOffSaid = (text: string) => {
  if (text.length <= 8000) return saysOff(text);
  const end = text.slice(-4001);
  return saysOff(text.slice(0, text.lastIndexOf('\n', 4000) + 1)) || (end.includes('\n') && saysOff(end.slice(end.indexOf('\n') + 1)));
};

/** The statuses the selector gives a version, as CloudLinux documents them: only `enabled` is one an app may use. */
const STATUSES = new Set(['enabled', 'disabled', 'not_installed', 'installing', 'removing']);
/** A version as the selector keys it: its major (`22`), or its full release (`22.18.0`). */
const VERSION_KEY = /^(\d{1,4})(?:\.\d{1,4}\.\d{1,4})?$/;

/** A Node.js version as the report names it: its release when the host says, else its major. */
const versionName = (v: WebServerNodeVersion) => v.full ?? v.name;

/** An app's folder as the selector names it: below the home folder, or absolute inside it (as any of `homes` spells it). */
export function selectorAppRoot(key: string, homes: readonly string[]): string | null {
  if (key.length > 1000 || UNPRINTABLE.test(key)) return null;
  const root = key.trim();
  const inside = root.startsWith('/') ? (homes.map((h) => below(h, root)).find((r) => r !== null) ?? null) : root;
  const r = inside === null ? null : webServerAppRoot(inside);
  return r !== null && r === inside ? r : null;
}

/** The file an app starts from, below its folder; null for one anywhere else (an absolute path is the account's private one). */
function startupFile(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const f = v.trim();
  return f.length > 0 &&
    f.length <= 255 &&
    !/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\\]/.test(f) &&
    !/^[/~]/.test(f) &&
    f.split('/').every((p) => p !== '' && p !== '..')
    ? f
    : null;
}

/** A path an app is mounted at below its domain, without slashes at either end; null when it can't be one. */
function mountPath(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  // Its slashes trimmed by hand: a pattern for them at the end goes back over a long run of them from each place in it.
  const text = v.trim();
  let from = 0;
  let to = text.length;
  while (from < to && text[from] === '/') from++;
  while (to > from && text[to - 1] === '/') to--;
  const path = text.slice(from, to);
  return path === '' || (path.length <= 255 && !UNPRINTABLE.test(path) && path.split('/').every((p) => p !== '' && p !== '.' && p !== '..'))
    ? path
    : null;
}

/**
 * What `cloudlinux-selector get --json --interpreter nodejs` said, read as leniently as CloudLinux has written it: its
 * versions keyed by their major (`22`) or as full versions (`22.18.0`), and the apps under each version, listed by
 * user (`users.<name>.applications`, only the account signed in to, `username`) or directly (`applications`, as the
 * selector lists them to the account itself). An app's folder is the key it is listed by, below the home folder or
 * absolute in it (`homes`: the home folder as the shell and SFTP name it, and as the selector does). What can't be read
 * of an app is left null; an app whose folder can't be read is left out and counted. Its environment variables are
 * never read. A version listed in a way that can't be read leaves what it offers unsettled, unless one it lists is
 * new enough anyway. The selector's own words are never repeated: they may name any path of the account's.
 */
export function readSelectorAnswer(run: RemoteRun, account: { username: string; homes: readonly (string | null)[] }): SelectorAnswer {
  const unread = (why: string): SelectorAnswer => ({ selector: 'on', versions: null, apps: null, appsLeftOut: 0, unread: why });
  const switchedOff: SelectorAnswer = { selector: 'off', versions: null, apps: null, appsLeftOut: 0, unread: null };
  if (run.truncated) return unread('its answer was too long to read');
  const json = jsonIn(run.stdout);
  if (!json) {
    // Without JSON, only its words: a selector the host switched off says so.
    if (switchedOffSaid(run.stdout) || switchedOffSaid(run.stderr)) return switchedOff;
    return unread(run.code === 0 ? 'its answer was not JSON' : `it stopped with exit status ${run.code ?? 'unknown'}`);
  }
  const result = typeof json.result === 'string' ? json.result : null;
  // Switched off, what it lists is of no use: no app runs. Its own switch says so first; its words only without one.
  if (json.selector_enabled === false) return switchedOff;
  if (result !== 'success') {
    if (json.selector_enabled !== true && result !== null && switchedOffSaid(result)) return switchedOff;
    return unread(
      result === null
        ? 'its answer had no result'
        : /permission denied/i.test(result)
          ? 'it answered with an error: permission denied'
          : `it answered with an error (exit status ${run.code ?? 'unknown'})`
    );
  }
  const listed = objectOf(json.available_versions);
  if (!listed) return unread('its answer listed no versions');

  /** Each major's releases as listed: the full release (when said) and whether an app may use it. */
  const releases = new Map<string, { full: string | null; enabled: boolean }[]>();
  /** A version listed in a way that can't be read, so what is offered isn't known whole. */
  let partial = false;
  const apps = new Map<string, WebServerExistingApp>();
  let appsLeftOut = 0;
  for (const [key, value] of Object.entries(listed)) {
    const entry = objectOf(value);
    const keyed = VERSION_KEY.exec(key.trim());
    const status = entry?.status;
    if (!entry || !keyed || !nodeVersionOk(key.trim()) || typeof status !== 'string' || !STATUSES.has(status)) {
      partial = true;
      continue;
    }
    const name = keyed[1];
    const fullOf = (v: unknown) =>
      typeof v === 'string' && nodeVersionOk(v.trim()) && v.trim().split('.').length === 3 && v.trim().startsWith(`${name}.`)
        ? v.trim()
        : null;
    const full = fullOf(key) ?? fullOf(entry.full_version) ?? fullOf(entry.version);
    const rows = releases.get(name) ?? [];
    if (!rows.length) releases.set(name, rows);
    rows.push({ full, enabled: status === 'enabled' });

    const users = objectOf(entry.users);
    const own = users && Object.hasOwn(users, account.username) ? objectOf(users[account.username]) : null;
    const homes = [...account.homes, own?.homedir].map(absoluteFolder).filter((h): h is string => h !== null);
    const lists = [objectOf(entry.applications), objectOf(own?.applications)].filter((x): x is Record<string, unknown> => !!x);
    for (const list of lists)
      for (const [key, value] of Object.entries(list)) {
        const a = objectOf(value) ?? {};
        const root = selectorAppRoot(key, homes);
        const had = root === null ? undefined : apps.get(root);
        if (had) {
          // Listed under its major and under its release: the release is what it runs.
          if (full && had.version === name) apps.set(root!, { ...had, version: full });
          continue;
        }
        const app: WebServerExistingApp = {
          root: root ?? '',
          domain: hostingDomainName(a.domain),
          path: mountPath(a.app_uri),
          version: full ?? name,
          startupFile: startupFile(a.startup_file),
          mode: a.app_mode === 'production' || a.app_mode === 'development' ? a.app_mode : null,
          running: a.app_status === 'started' ? true : a.app_status === 'stopped' ? false : null
        };
        if (root !== null && webServerExistingAppOk(app)) apps.set(root, app);
        else appsLeftOut++;
      }
  }
  const newest = (fulls: (string | null)[]) =>
    fulls.reduce<string | null>((best, f) => (f && (!best || nodeVersionMeets(f, best)) ? f : best), null);
  // A major listed twice (two of its releases) is one version, enabled when either is. It is named by the newest release
  // an app may use: an enabled `22` beside a disabled `22.18.0` says nothing of which 22 an app gets, and an enabled
  // `22` beside an enabled `22.16.0` may be a newer one, so 22 is named by its release only when that is new enough.
  const versions = [...releases].map(([name, rows]): WebServerNodeVersion => {
    const enabled = rows.some((r) => r.enabled);
    const same = rows.filter((r) => r.enabled === enabled);
    const full = newest(same.map((r) => r.full));
    return {
      name,
      full: full && same.some((r) => r.full === null) && nodeVersionMeets(full, NODE_SERVER_MIN_VERSION) !== true ? null : full,
      enabled
    };
  });
  const versionList = versions.filter(webServerNodeVersionOk).sort((a, b) => Number(a.name) - Number(b.name));
  if (partial && !versionList.some((v) => v.enabled && nodeVersionMeets(versionName(v), NODE_SERVER_MIN_VERSION) === true))
    return unread('it listed a version in a way that could not be read');
  const appList = [...apps.values()].sort((a, b) => a.root.localeCompare(b.root));
  return {
    selector: 'on',
    versions: versionList.slice(0, WEB_SERVER_REPORT_VERSIONS),
    apps: appList.slice(0, WEB_SERVER_REPORT_APPS),
    appsLeftOut: appsLeftOut + Math.max(0, appList.length - WEB_SERVER_REPORT_APPS),
    unread: null
  };
}

/** The most of the report one log entry holds: the log keeps 6000 characters of server text in one. */
const LOG_PART = 5000;

/** The host report in the log (#3334), whole: in parts on whole lines when it is longer than one entry holds. */
export function logHostReport(log: WebServerLog, text: string): void {
  const parts: string[] = [];
  let part = '';
  for (const whole of text.replace(/\n$/, '').split('\n')) {
    const line = whole.slice(0, LOG_PART);
    if (part && part.length + 1 + line.length > LOG_PART) {
      parts.push(part);
      part = '';
    }
    part = part ? `${part}\n${line}` : line;
  }
  if (part) parts.push(part);
  parts.forEach((p, i) => log.output(parts.length === 1 ? 'host report' : `host report, part ${i + 1} of ${parts.length}`, p));
}

/** What a run of the shell check that printed no marker means: an account that can't run commands, unless the shell itself was missing. */
const noShell = (ran: RemoteRun): boolean => ran.code !== null && ran.code !== 126 && ran.code !== 127;

/**
 * Find out what the server behind `remote` can run (#3336), changing nothing there. Never throws, and gives up on a
 * step that hangs; `signal` stops it at once (the caller closes the connection, which fails what is under way). With
 * `lost: 'throw'`, a connection lost under it throws ConnectionLost instead, for a caller that connects again (#3341).
 */
export async function probeWebServer(
  remote: RemoteFolder,
  target: Pick<WebServerTarget, 'protocol' | 'username' | 'folder'>,
  opts: { log?: WebServerLog; timeouts?: Partial<typeof PROBE_TIMEOUTS>; lost?: 'throw' } = {}
): Promise<HostProbe> {
  const { log } = opts;
  const timeouts = { ...PROBE_TIMEOUTS, ...opts.timeouts };
  const { protocol } = target;
  let software: string | null = null;
  const checks: HostCheck[] = [];
  const facts: WebServerFacts = {
    protocol,
    commands: protocol === 'ftps' ? false : null,
    selector: null,
    versions: null,
    apps: null,
    home: null,
    folder: null
  };
  let appsLeftOut = 0;
  let homeReal: string | null = null;
  let startReal: string | null = null;
  /** A lost connection, for a caller that asked to be told. */
  const lostThrown = (e: unknown) => {
    if (opts.lost === 'throw' && e instanceof ConnectionLost) throw e;
  };
  const done = (): HostProbe => {
    // Facts that can't all be true together are the probe's mistake: what it found is dropped, never a verdict made up.
    const fallback = { ...facts, selector: null, versions: null, apps: null, home: null, folder: null };
    const ok = [facts, { ...facts, folder: null }, { ...facts, versions: null, apps: null }, fallback].find(webServerFactsOk) ?? {
      ...fallback,
      commands: protocol === 'ftps' ? false : null
    };
    return {
      report: webServerNodeReport(ok, NODE_SERVER_MIN_VERSION),
      software,
      checks,
      appsLeftOut,
      homeReal: ok.home ? homeReal : null,
      startReal: ok.home ? startReal : null
    };
  };
  try {
    software = softwareOf(protocol, remote.software);
    await look();
  } catch (e) {
    lostThrown(e);
    // A mistake of the probe's own: what it found so far stands, and the test it follows still passes.
    log?.note(`probe stopped: ${e instanceof Error ? e.name : 'error'}`);
    checks.push({ name: 'The other checks', outcome: 'not found out: the probe stopped' });
  }
  return done();

  async function look(): Promise<void> {
    const SHELL = 'Shell commands';
    const SELECTOR = 'CloudLinux Node.js selector (cloudlinux-selector)';
    const run = remote.run?.bind(remote);
    const realpath = remote.realpath?.bind(remote);

    if (protocol === 'ftps' || !run) {
      checks.push({
        name: SHELL,
        outcome: protocol === 'ftps' ? 'not run: FTPS can’t run commands' : 'not tried: this connection can’t run them'
      });
      return;
    }

    const shell = log?.stage('check shell commands');
    let said: Map<string, string>;
    try {
      const ran = await run(SHELL_CHECK, { timeoutMs: timeouts.shell, maxBytes: SHELL_MAX_BYTES });
      const lines = ran.stdout.split(/\r?\n/);
      const at = lines.indexOf(MARKER);
      if (at < 0) {
        // It ran something else, which an account without a shell does: nologin, cPanel's "Shell access is not enabled",
        // OpenSSH's "This service allows sftp connections only". A shell that couldn't be started says nothing either way.
        facts.commands = noShell(ran) ? false : null;
        shell?.(`no answer of its own, exit status ${ran.code ?? 'none'}`);
        checks.push({
          name: SHELL,
          outcome:
            facts.commands === false
              ? 'refused: this account can’t run commands over SSH'
              : `not found out: the check could not start (exit status ${ran.code ?? 'none'})`
        });
        return;
      }
      said = new Map(
        lines
          .slice(at + 1)
          .flatMap((l): [string, string][] =>
            /^(?:home|selector)=/.test(l) ? [[l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]] : []
          )
      );
      facts.commands = true;
      shell?.('commands run');
    } catch (e) {
      lostThrown(e);
      const refused = e instanceof CommandRefused;
      facts.commands = refused ? false : null;
      shell?.(refused ? 'refused' : `not settled: ${failed(e)}`);
      checks.push({ name: SHELL, outcome: refused ? 'refused: this account can’t run commands over SSH' : `not found out: ${failed(e)}` });
      return;
    }
    checks.push({ name: SHELL, outcome: 'run' });

    facts.home = absoluteFolder(said.get('home'));
    // homeReal: the home folder as SFTP takes it, links followed: the selector may name it so (/home2/books for /home/books).
    if (facts.home && realpath) {
      // The home folder and the connected one as SFTP takes them, which may start a session elsewhere than the home folder.
      const placed = log?.stage('find the folder in the home folder');
      // Each kept on its own: the home folder as SFTP names it still reads the selector's apps when the other isn't found.
      const why: string[] = [];
      const read = (path: string, noted = true) =>
        within(realpath(path), timeouts.folders).catch((e: unknown) => {
          lostThrown(e);
          if (noted) why.push(failed(e));
          return null;
        });
      // Where a session starts as well (#3341), which a folder that isn't there yet is named below: not found, it is no failure of this step's.
      const [home, folderReal, start] = await Promise.all([read(facts.home), read(normalizeFolder(target.folder)), read('.', false)]);
      homeReal = absoluteFolder(home);
      startReal = absoluteFolder(start);
      facts.folder = home && folderReal ? folderPlace(home, folderReal) : null;
      placed?.(why.length ? `not settled: ${why[0]}` : facts.folder === null ? 'not read' : undefined);
    }

    const found = said.get('selector');
    if (found !== 'found') {
      facts.selector = found === 'missing' ? 'missing' : null;
      checks.push({ name: SELECTOR, outcome: found === 'missing' ? 'not found' : 'not found out: the check gave no answer' });
      return;
    }
    checks.push({ name: SELECTOR, outcome: 'found' });
    const asked = log?.stage('ask the Node.js selector', SELECTOR_CHECK);
    try {
      const ran = await run(SELECTOR_CHECK, { timeoutMs: timeouts.selector, maxBytes: SELECTOR_MAX_BYTES });
      const answer = readSelectorAnswer(ran, { username: target.username, homes: [facts.home, homeReal] });
      Object.assign(facts, { selector: answer.selector, versions: answer.versions, apps: answer.apps });
      appsLeftOut = answer.appsLeftOut;
      asked?.(
        `exit status ${ran.code ?? 'none'}, ${answer.unread ? `not read: ${answer.unread}` : `${answer.selector === 'off' ? 'switched off' : 'on'}, ${answer.versions?.length ?? 0} versions, ${answer.apps?.length ?? 0} apps`}`
      );
      if (answer.selector === 'off') checks.push({ name: 'Node.js apps switched on', outcome: 'no: the host has switched them off' });
      if (answer.unread) checks.push({ name: 'What the selector offers', outcome: `not found out: ${answer.unread}` });
    } catch (e) {
      lostThrown(e);
      // There, and what it offers not found out.
      facts.selector = 'on';
      asked?.(`not settled: ${failed(e)}`);
      checks.push({ name: 'What the selector offers', outcome: `not found out: ${failed(e)}` });
    }
  }
}

/** The verdict and why, in plain words. */
function verdictSaid({ report }: HostProbe, said: (text: string) => string): string {
  const { facts, minNode } = report;
  const offered = (facts.versions ?? []).filter((v) => v.enabled);
  switch (report.reason) {
    case null:
      return `available. The host offers Node.js ${said(
        offered
          .filter((v) => nodeVersionMeets(versionName(v), minNode) === true)
          .map(versionName)
          .at(-1)!
      )}`;
    case 'no-selector':
      return 'unavailable. The server has no CloudLinux Node.js selector (cloudlinux-selector), which cPanel hosting runs Node.js apps with';
    case 'selector-off':
      return 'unavailable. The host has switched Node.js apps off';
    case 'no-versions':
      return 'unavailable. The Node.js selector offers no Node.js version an app can use';
    case 'old-node':
      return `unavailable. The newest Node.js the host offers is ${said(versionName(offered.at(-1)!))}, older than the build needs`;
    case 'no-commands':
      return facts.protocol === 'ftps'
        ? 'unknown. FTPS can’t run commands, so nothing could be looked at'
        : 'unknown. This account can’t run commands over SSH, so nothing could be looked at';
    case 'version-unclear':
      return `unknown. The host doesn’t say which release of Node.js ${offered
        .filter((v) => nodeVersionMeets(versionName(v), minNode) === null)
        .map((v) => said(v.name))
        .join(' or ')} it offers, so whether it is ${minNode} or newer can’t be told`;
    default:
      return 'unknown. Not everything could be found out: see the checks below';
  }
}

/**
 * The host report (#3336): plain text for the author to copy and send, naming the protocol, the server software, the
 * verdict and why, each check and its outcome, and the Node.js versions and apps found. Never the server's address or
 * user name, a folder of the account's other than the home folder itself and what is below it, or the password, key
 * or passphrase signed in with (`credential`): a server could name an app or file for one, so what it named is taken
 * out of each of its fields in every form the log takes it out of (#3334), and the report's own words are left as they are.
 */
export function hostReportText(
  probe: HostProbe,
  made: {
    builder: string;
    at: Date;
    credential?: Pick<WebServerTarget, 'password' | 'privateKey' | 'passphrase'>;
    /** The app's folder isn't there yet, and the first publish sets the app up with it (#3341): no file was put there. */
    appToMake?: boolean;
    /** False when Test and connect stopped before writing to the folder (#3343). */
    wrote?: boolean;
  }
): string {
  const { facts, minNode } = probe.report;
  const own = made.credential ? credentialRedactor(made.credential) : (text: string) => text;
  /** What the server named: without a credential, and nothing that can turn the text around or break a line. */
  const said = (text: string) => own(own(text).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ''));
  const out = [
    'SiteOrigin Builder host report',
    `Builder: ${made.builder}`,
    `Made: ${made.at.toISOString().replace(/\.\d+Z$/, 'Z')}`,
    `Protocol: ${facts.protocol.toUpperCase()}`,
    `Server software: ${probe.software ? said(probe.software) : 'not recognized'}`,
    '',
    `Node.js apps: ${verdictSaid(probe, said)}.`,
    `The build needs Node.js ${minNode} or newer.`,
    '',
    'Checks',
    made.appToMake
      ? '- Sign in: done. The app’s folder isn’t there yet: the first publish sets up the app, and makes its folder'
      : made.wrote === false
        ? '- Sign in: done'
        : '- Sign in, and put a file in the folder and delete it: done'
  ];
  // An outcome may carry what the server said (an exit status), so it goes as the server's.
  for (const check of probe.checks) out.push(`- ${check.name}: ${said(check.outcome)}`);
  if (facts.versions)
    out.push(
      `- Node.js versions offered: ${facts.versions.length ? facts.versions.map((v) => `${said(versionName(v))}${v.enabled ? '' : ' (not enabled)'}`).join(', ') : 'none'}`
    );
  if (facts.apps) {
    out.push(
      `- Node.js apps on the account: ${facts.apps.length || 'none'}${probe.appsLeftOut ? ` (and ${probe.appsLeftOut} more that could not be read)` : ''}`
    );
    for (const a of facts.apps) {
      const details = [
        a.domain ? said(`${a.domain}${a.path ? `/${a.path}` : ''}`) : 'no address said',
        a.version && `Node.js ${said(a.version)}`,
        a.startupFile && `startup file ${said(a.startupFile)}`,
        a.mode && said(a.mode),
        a.running === null ? null : a.running ? 'running' : 'stopped'
      ];
      out.push(`  - ${said(a.root)}: ${details.filter(Boolean).join(', ')}`);
    }
  } else if (probe.appsLeftOut) out.push(`- Node.js apps on the account: ${probe.appsLeftOut} that could not be read`);
  if (facts.commands === true) {
    out.push(`- Home folder: ${facts.home ? said(facts.home) : 'not found out'}`);
    const f = facts.folder;
    out.push(
      `- Connected folder: ${f === null ? 'not found out' : f === '.' ? 'the home folder itself' : f.startsWith('/') ? 'outside the home folder' : `${said(f)}, in the home folder`}`
    );
  }
  return `${out.join('\n')}\n`;
}
