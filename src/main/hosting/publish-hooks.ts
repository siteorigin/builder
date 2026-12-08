/**
 * A publish's own scripts (#4560): the package.json scripts a target's publish runs, chosen in Developer mode, each
 * through the app's npm as the project's tests are run (runtime/project-tests.ts), one after another, in the staging
 * copy the website was built in. The project's folder is never their working folder, so what they write stays in the
 * copy, which goes with the publish.
 *
 * Each runs with no input, a deadline, and its output kept to a bounded tail. Its environment is the plain one the
 * preview's server gets, less anything holding a secret the app keeps, with two variables saying what is being
 * published: SITEORIGIN_PUBLISH_ENV (`production`, or `preview` for a preview, #3882) and SITEORIGIN_PUBLISH_DESTINATION
 * (the host and the site's name there, such as `netlify:bookshop`), and once the host has it, SITEORIGIN_PUBLISH_URL.
 *
 * The scripts run are the ones the staged package.json declared as the first of them began: one that a script before it
 * removed or rewrote is not run.
 */
import { promises as fs, type Dirent } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { holdsSecretValue } from '@shared/sources';
import { durationText, type ProjectTestOptions, type TestOutcome } from '../runtime/project-tests';

/** How long each script may run before it is stopped, with everything it started. */
export const PUBLISH_HOOK_TIMEOUT_MS = 2 * 60_000;
/** How many of a script's last lines of output a failure says. */
const SAID_LINES = 4;
/** The longest of those lines said. */
const SAID_LINE = 300;
/** Larger than any package.json a project has: one larger is not read. */
const MAX_PACKAGE_JSON = 1024 * 1024;

export type PublishHookPhase = 'beforePublish' | 'afterPublish';

/** What runs a script: runProjectTests, or a stand-in in tests. */
export type PublishScriptRunner = (opts: ProjectTestOptions) => Promise<TestOutcome>;

/** The scripts a package.json's text declares, by name: only those with a command. None for a file that isn't one. */
export function declaredScripts(text: string | null): Record<string, string> {
  if (text === null) return {};
  try {
    const scripts = (JSON.parse(text) as { scripts?: unknown } | null)?.scripts;
    if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) return {};
    return Object.fromEntries(
      Object.entries(scripts as Record<string, unknown>).filter(
        (e): e is [string, string] => typeof e[1] === 'string' && e[1].trim() !== ''
      )
    );
  } catch {
    return {};
  }
}

/** The package.json in `dir`, when it is a plain file of a size a package.json has; null otherwise. */
export async function readPackageJson(dir: string): Promise<string | null> {
  const path = join(dir, 'package.json');
  const st = await fs.lstat(path).catch(() => null);
  if (!st?.isFile() || st.size > MAX_PACKAGE_JSON) return null;
  return fs.readFile(path, 'utf8').catch(() => null);
}

/** An address with credentials in it (a proxy's): a user name, with or without a password. */
const CREDENTIALS_IN_URL = /:\/\/[^/\s]*@/;

/**
 * Empty settings for npm, for its user and global settings, made for one script in a new folder of the system's
 * temporary folder (outside the staged copy and its staging folder): npm then reads neither the user's ~/.npmrc nor the
 * global npmrc, where registry tokens are kept, nor anything a script before it wrote. The project's own .npmrc is the
 * project's. Returns the variables that tell npm so, and the folder, to remove once the script has run.
 */
export async function emptyNpmConfig(): Promise<{ env: Record<string, string>; dir: string }> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'siteorigin-npm-'));
  const user = join(dir, 'user.npmrc');
  const global = join(dir, 'global.npmrc');
  try {
    await fs.writeFile(user, '', { flag: 'wx' });
    await fs.writeFile(global, '', { flag: 'wx' });
  } catch (e) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    throw e;
  }
  return { env: { npm_config_userconfig: user, npm_config_globalconfig: global }, dir };
}

/**
 * The environment a publish script runs with: `base` (the preview's: projectEnv) less any variable holding one of
 * `secrets`, an address with credentials (a proxy's) or a setting of npm's (each script is given its own: emptyNpmConfig),
 * with what is being published.
 */
export function publishHookEnv(
  base: Record<string, string>,
  context: { publishEnv: 'production' | 'preview'; destination: string; url?: string },
  secrets: readonly string[]
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (CREDENTIALS_IN_URL.test(v) || holdsSecretValue(v, secrets) || /^npm_config_/i.test(k)) continue;
    env[k] = v;
  }
  env.SITEORIGIN_PUBLISH_ENV = context.publishEnv;
  env.SITEORIGIN_PUBLISH_DESTINATION = context.destination;
  if (context.url) env.SITEORIGIN_PUBLISH_URL = context.url;
  return env;
}

/** Said when a preview built with scripts run before publishing builds differently for the live site. */
export const PREVIEW_SCRIPTS_DIFFER =
  'A script run before publishing may make something different when SITEORIGIN_PUBLISH_ENV is production than it did for the preview.';

/**
 * The staged copy `project` as the scripts found it: the folder itself and the two it is in (each by its identity on
 * disk), and every link in it outside node_modules, with where it points. Taken before they run and again after, a
 * difference is a link a script put in the way of what is checked and sent: read, or written, somewhere else.
 */
export interface StagedLinks {
  folders: string[];
  links: Map<string, string>;
  /** A folder in it that could not be read, or past the most entries looked at (STAGED_ENTRIES_MAX): the first. */
  unread: string | null;
}

const SKIP_LINKS = new Set(['node_modules', '.git']);

/** The most entries of the staged copy looked at for links: a copy with more is not published with scripts. */
export const STAGED_ENTRIES_MAX = 200_000;

export async function stagedLinks(project: string, signal?: AbortSignal, max = STAGED_ENTRIES_MAX): Promise<StagedLinks> {
  const folders: string[] = [];
  for (const at of [project, dirname(project), dirname(dirname(project))]) {
    const st = await fs.lstat(at).catch(() => null);
    folders.push(st?.isDirectory() ? `${st.dev}:${st.ino}` : 'gone');
  }
  const links = new Map<string, string>();
  let unread: string | null = null;
  let seen = 0;
  const walk = async (dir: string, rel: string): Promise<void> => {
    if (unread || signal?.aborted) return;
    let entries: Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      unread = rel || '.';
      return;
    }
    for (const e of entries) {
      if (unread || signal?.aborted) return;
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (++seen > max) return void (unread = path);
      if (e.isSymbolicLink()) links.set(path, await fs.readlink(join(dir, e.name)).catch(() => ''));
      else if (e.isDirectory() && !SKIP_LINKS.has(e.name)) await walk(join(dir, e.name), path);
    }
  };
  if (folders[0] !== 'gone') await walk(project, '');
  return { folders, links, unread };
}

/**
 * What changed between `before` and `after` (stagedLinks): the first link added or moved, '.' for the folders, or null.
 * A copy not read whole (`unread`) says nothing of its links: that is said instead, as `{ unread }`.
 */
export function linkChanged(before: StagedLinks, after: StagedLinks): string | { unread: string } | null {
  if (before.folders.some((f, i) => f !== after.folders[i])) return '.';
  const unread = after.unread ?? before.unread;
  if (unread) return { unread };
  for (const [path, target] of after.links) if (before.links.get(path) !== target) return path;
  return null;
}

/** The most output a publish script may write before it is stopped as failed. */
export const PUBLISH_HOOK_MAX_OUTPUT = 1024 * 1024;

export interface PublishHooksRun {
  /** The staged copy of the project, which the scripts run in. */
  dir: string;
  /** The scripts the staged package.json declared before any of them ran (`declaredScripts`). */
  pinned: Record<string, string>;
  /** Their environment (publishHookEnv). */
  env: Record<string, string>;
  npmCli: string;
  execPath: string;
  toolsBin?: string;
  signal: AbortSignal;
  run: PublishScriptRunner;
  /** Masks the app's secrets in what a script wrote, before any of it is said. */
  redact: (text: string) => string;
  /** Told before each script starts: how many have finished, of how many. */
  onScript?: (done: number, total: number) => void;
  /**
   * Go on to the next script once one fails (those run after publishing: each is its own follow-up, and a failed one is
   * no reason to skip a purge after it). Otherwise the first that fails ends the list.
   */
  keepGoing?: boolean;
  timeoutMs?: number;
  maxOutputBytes?: number;
}

/**
 * How a list of scripts ended: every one passed, or what didn't, said in sentences (`name`: the first that didn't).
 * `cancelled`: the publish was stopped while they ran.
 */
export type PublishHooksOutcome = { ok: true } | { ok: false; name: string; cancelled: boolean; message: string };

/** The script `name` in words, with when it runs. */
const named = (phase: PublishHookPhase, name: string) =>
  `the ${name} script, run ${phase === 'beforePublish' ? 'before' : 'after'} publishing,`;

/** What a script that did not pass is said to have done, or null when it passed. */
async function runOne(phase: PublishHookPhase, name: string, o: PublishHooksRun): Promise<{ cancelled: boolean; message: string } | null> {
  // Still the very script it was as the first began: one a script before it took out or rewrote is not run.
  const own = (scripts: Record<string, string>) => (Object.hasOwn(scripts, name) ? scripts[name] : undefined);
  const pinned = own(o.pinned);
  const now = own(declaredScripts(await readPackageJson(o.dir)));
  if (pinned === undefined) return { cancelled: false, message: `The project’s package.json has no ${name} script, so it was not run.` };
  if (now !== pinned)
    return { cancelled: false, message: `${capital(named(phase, name))} was changed by a script that ran before it, so it was not run.` };
  // npm's own settings, empty and its own: nothing a script before it wrote there.
  let npm: Awaited<ReturnType<typeof emptyNpmConfig>>;
  try {
    npm = await emptyNpmConfig();
  } catch (e) {
    return { cancelled: false, message: `${capital(named(phase, name))} could not be started: ${o.redact((e as Error).message)}` };
  }
  let lines: string[] = [];
  const timeoutMs = o.timeoutMs ?? PUBLISH_HOOK_TIMEOUT_MS;
  const outcome = await o
    .run({
      dir: o.dir,
      npmCli: o.npmCli,
      execPath: o.execPath,
      env: { ...o.env, ...npm.env },
      ...(o.toolsBin ? { toolsBin: o.toolsBin } : {}),
      script: name,
      signal: o.signal,
      timeoutMs,
      maxOutputBytes: o.maxOutputBytes ?? PUBLISH_HOOK_MAX_OUTPUT,
      // Only the last of it is kept: the runner holds it to a bounded tail as it arrives.
      updateMs: 60_000,
      onOutput: (l) => (lines = l)
    })
    // oxlint-disable-next-line typescript/no-misused-promises -- finally waits for the promise its callback returns
    .finally(() => fs.rm(npm.dir, { recursive: true, force: true }).catch(() => undefined));
  if (outcome.status === 'passed') return null;
  if (outcome.status === 'cancelled') return { cancelled: true, message: `${capital(named(phase, name))} was stopped.` };
  const last = lines
    .map((l) => l.trim())
    // Not npm's own lines naming what it runs (`> check`, `npm notice run check`), nor where output was left out.
    .filter((l) => l && !/^>\s/.test(l) && !/^npm notice run\b/.test(l) && !/lines? omitted/.test(l))
    .slice(-SAID_LINES)
    .map((l) => (l.length > SAID_LINE ? `${l.slice(0, SAID_LINE)}…` : l))
    .join(' ');
  const output = last ? ` Its last output: ${o.redact(last)}` : '';
  const how =
    outcome.status === 'timed-out'
      ? `was still running after ${durationText(timeoutMs)}, so it was stopped.`
      : outcome.status === 'not-started'
        ? `could not be started. ${o.redact(outcome.summary)}`
        : outcome.exitCode === null
          ? o.redact(outcome.summary).replace(/^The script /, '')
          : `failed (exit code ${outcome.exitCode}).`;
  return { cancelled: false, message: `${capital(named(phase, name))} ${how}${output}` };
}

/**
 * Run `names` one after another: the first that doesn't pass ends the list, unless `keepGoing`, when every one runs
 * and each that didn't pass is said. A stop ends it either way. What it says ends a sentence the caller begins: the site
 * was not published (before), or was (after).
 */
export async function runPublishHooks(phase: PublishHookPhase, names: readonly string[], o: PublishHooksRun): Promise<PublishHooksOutcome> {
  const said: string[] = [];
  let first: string | null = null;
  const notRun = (from: number) => {
    const rest = names.length - from;
    return rest ? `${rest === 1 ? 'The script after it was' : `The ${rest} scripts after it were`} not run.` : '';
  };
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    if (o.signal.aborted) {
      said.push(`${capital(named(phase, name))} was not run: the publish was stopped.`);
      return { ok: false, name: first ?? name, cancelled: true, message: said.join(' ') };
    }
    o.onScript?.(i, names.length);
    const failed = await runOne(phase, name, o);
    if (!failed) continue;
    first ??= name;
    said.push(failed.message);
    if (failed.cancelled || o.signal.aborted)
      return { ok: false, name: first, cancelled: true, message: [...said, notRun(i + 1)].filter(Boolean).join(' ') };
    if (!o.keepGoing) return { ok: false, name, cancelled: false, message: [...said, notRun(i + 1)].filter(Boolean).join(' ') };
  }
  return first === null ? { ok: true } : { ok: false, name: first, cancelled: false, message: said.join(' ') };
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
