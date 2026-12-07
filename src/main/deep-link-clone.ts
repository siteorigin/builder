/**
 * Cloning the repository a confirmed `siteorigin://open?repo=…` link names (#4578), with the computer's own Git: the
 * bundled one speaks HTTPS only and has no clone, and a team's repository is as often reached over SSH. The address,
 * branch and folder are the ones the parser took (shared/deep-link.ts), passed to Git as arguments of their own after
 * `--`, never through a shell.
 *
 * The person's own Git and SSH settings stay in force, since a team's repository is usually private: its credential
 * helper, its SSH keys and hosts, its proxy. Only what would let the repository run something of its own while it is
 * cloned, before the project is ever trusted, is turned off on the command line, which takes precedence over every
 * setting: hooks (looked for in an empty folder of the app's own, since a hooks folder named relative to the work tree
 * would be the clone's), the file system monitor, submodules, Git LFS's download filter, and every transport but HTTPS
 * and SSH. What is fetched over Git's own protocol is checked as it arrives (fetch.fsckObjects), so a malformed object
 * never reaches the rest of Git. Only a Git with the fixes for repositories that attack the clone itself is used
 * (gitIsPatched). Nothing is asked for (no password prompt, no SSH passphrase window), and a clone that takes longer than
 * CLONE_TIMEOUT_MS is stopped.
 *
 * The clone goes into a new folder made for it, and a clone that fails, is canceled or times out leaves nothing:
 * the folder is removed once Git has ended. A clone that worked stays, whatever happens to the project's opening.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import type { DeepLinkOutcome } from '@shared/deep-link';
import type { RepoLink } from './deep-links';
import { endTree, type SpawnFn } from './runtime/process-tree';

/** The longest a clone may take. */
export const CLONE_TIMEOUT_MS = 10 * 60_000;
/** The most of Git's error output kept, to say why a clone failed. */
const MAX_STDERR = 16 * 1024;
/** How long a stopped Git has to end before the clone stops waiting for it: its helpers may outlive it. */
export const KILL_GRACE_MS = 10_000;
/** The largest project file read before the project is trusted that a project opened from a link may have. */
const MAX_PRE_TRUST_BYTES = 64 * 1024 * 1024;

/** What a link's clone starts its repository with: no filter at all is run as files are checked out (CLONE_ATTRIBUTES). */
export const CLONE_ATTRIBUTES = '* -filter\n';

/**
 * Every event Git runs hooks for (githooks(5)). Each is turned off for the clone (`hook.<event>.enabled`, Git 2.55 and
 * later), so a hook the person set in their Git configuration rather than in a hooks folder, which `core.hooksPath`
 * doesn't reach, never runs in the new checkout either. An older Git has no such hooks and ignores the settings.
 */
export const HOOK_EVENTS = [
  'applypatch-msg',
  'pre-applypatch',
  'post-applypatch',
  'pre-commit',
  'pre-merge-commit',
  'prepare-commit-msg',
  'commit-msg',
  'post-commit',
  'pre-rebase',
  'post-checkout',
  'post-merge',
  'pre-push',
  'pre-receive',
  'update',
  'proc-receive',
  'post-receive',
  'post-update',
  'reference-transaction',
  'push-to-checkout',
  'pre-auto-gc',
  'post-rewrite',
  'sendemail-validate',
  'fsmonitor-watchman',
  'p4-changelist',
  'p4-prepare-changelist',
  'p4-post-changelist',
  'p4-pre-submit',
  'post-index-change'
] as const;

/**
 * The Git arguments for a clone of `link` into `destination`: hooks looked for in `hooksPath` (an empty folder), and the
 * new repository started from `templatePath`, which holds only CLONE_ATTRIBUTES as `info/attributes`. Those attributes
 * come before the repository's own, so a filter of the person's (git-crypt, say, or one named by a path inside the
 * checkout) is never run on the repository's files before it is trusted. They are removed once the clone is done.
 */
export function cloneArgs(link: Pick<RepoLink, 'repo' | 'branch'>, destination: string, hooksPath: string, templatePath: string): string[] {
  return [
    '-c',
    'core.fsmonitor=false',
    '-c',
    `core.hooksPath=${hooksPath}`,
    '-c',
    'submodule.recurse=false',
    '-c',
    'core.protectNTFS=true',
    '-c',
    'core.protectHFS=true',
    '-c',
    'fetch.fsckObjects=true',
    ...HOOK_EVENTS.flatMap((event) => ['-c', `hook.${event}.enabled=false`]),
    'clone',
    '--no-recurse-submodules',
    // Not the person's own template folder, so none of its hooks are copied in either.
    `--template=${templatePath}`,
    ...(link.branch ? ['--branch', link.branch, '--single-branch'] : []),
    '--',
    link.repo.url,
    destination
  ];
}

/**
 * The environment Git runs in: this process's, for the person's own settings, keys and proxy, without any `GIT_`
 * variable that would point Git at another repository or configuration, and with nothing asked for.
 */
export function cloneEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue;
    // GIT_DIR, GIT_CONFIG_PARAMETERS and the like would change what is cloned and how; SSH's own command is kept.
    if (/^GIT_/i.test(k) && !/^GIT_SSH(_COMMAND|_VARIANT)?$/i.test(k)) continue;
    if (/^SSH_ASKPASS$/i.test(k)) continue;
    env[k] = v;
  }
  return {
    ...env,
    GIT_ALLOW_PROTOCOL: 'https:ssh',
    GIT_TERMINAL_PROMPT: '0',
    // Empty, so Git asks no password program either (core.askPass included): a saved credential, or nothing.
    GIT_ASKPASS: '',
    GIT_LFS_SKIP_SMUDGE: '1',
    // No passphrase or password window from SSH or Git Credential Manager: a key in the agent, or nothing.
    SSH_ASKPASS_REQUIRE: 'never',
    GCM_INTERACTIVE: 'never'
  };
}

/** A new folder in `parent` for a clone of `name`: `name`, then `name-2` and on, the first that is not there. */
export async function cloneDestination(
  parent: string,
  name: string,
  exists: (path: string) => boolean | Promise<boolean> = pathExists
): Promise<string> {
  for (let i = 1; i < 100; i++) {
    const candidate = join(parent, i === 1 ? name : `${name}-${i}`);
    if (!(await exists(candidate))) return candidate;
  }
  return join(parent, `${name}-${randomUUID().slice(0, 8)}`);
}

/** Whether anything is at `path`: a link that leads nowhere counts. */
async function pathExists(path: string): Promise<boolean> {
  try {
    await fs.lstat(path);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

export interface CloneOptions {
  /** The computer's Git, by its full path. */
  git: string;
  link: RepoLink;
  destination: string;
  signal: AbortSignal;
  timeoutMs?: number;
  /** KILL_GRACE_MS, shorter in tests. */
  killGraceMs?: number;
  /** Called once the clone's folder is made, before Git runs: what throws here stops the clone and removes the folder. */
  beforeClone?: (destination: string) => Promise<void>;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  spawn?: SpawnFn;
}

/** Clone `link` into `destination`, a folder that must not be there yet, and say which folder to open. */
export async function cloneRepository(opts: CloneOptions): Promise<DeepLinkOutcome> {
  const platform = opts.platform ?? process.platform;
  const spawn = opts.spawn ?? (nodeSpawn as SpawnFn);
  const { destination, link, signal } = opts;
  if (signal.aborted) return { ok: false, canceled: true };
  let step: 'parent' | 'own' = 'parent';
  try {
    await fs.mkdir(dirname(destination), { recursive: true });
    // Made here, alone: a folder that appeared since the author was asked is never cloned into or removed.
    step = 'own';
    await fs.mkdir(destination);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return {
      ok: false,
      message:
        step === 'own' && code === 'EEXIST'
          ? `${destination} was made while you were asked, so the repository was not cloned. Open the link again.`
          : `The folder for the repository could not be made: ${(e as Error).message}`
    };
  }
  let result: GitResult;
  try {
    await opts.beforeClone?.(destination);
    result = await runGit(opts, platform, spawn);
  } catch (e) {
    result = { ok: false, message: `The repository could not be cloned: ${(e as Error).message}` };
  }
  if (!result.ok) {
    const removed = await fs.rm(destination, { recursive: true, force: true, maxRetries: 3 }).then(
      () => true,
      () => false
    );
    if (removed) return result;
    const left = `What it had cloned, in ${destination}, could not be removed.`;
    return { ...result, kept: destination, message: result.message ? `${result.message} ${left}` : left };
  }
  // The clone's own start, done with: the repository's filters run again from here, once the author has trusted it.
  try {
    await fs.rm(join(destination, '.git', 'info', 'attributes'), { force: true });
  } catch (e) {
    return {
      ok: false,
      message: `The repository was cloned into ${destination}, but it couldn’t be finished: ${(e as Error).message}`,
      kept: destination
    };
  }
  const dir = await projectFolder(destination, link.path);
  if (!dir)
    return {
      ok: false,
      message: `The repository was cloned into ${destination}, but it has no folder ${link.path} to open.`,
      kept: destination
    };
  return { ok: true, dir, ...(link.page ? { page: link.page } : {}) };
}

type GitResult = { ok: true } | { ok: false; message: string; canceled?: boolean };

/**
 * The Git releases a link's clone may use: the first patch of each line with the fixes for a repository that attacks the
 * clone itself (CVE-2026-111760). Not 2.54: it runs hooks set in the configuration but has no switch to turn them off
 * for each event (HOOK_EVENTS), which came in 2.55.
 */
const FIRST_FIXED: Record<number, number> = { 50: 2, 51: 3, 52: 1, 53: 1, 55: 1, 56: 1 };

/** Whether Git `version` (`2.47.1`) can clone a repository from a link safely. */
export function gitIsPatched(version: string): boolean {
  const [major = 0, minor = 0, patch = 0] = version.split('.').map((n) => Number.parseInt(n, 10) || 0);
  if (major !== 2) return major > 2;
  if (minor > 56) return true;
  const fixed = FIRST_FIXED[minor];
  return fixed !== undefined && patch >= fixed;
}

async function runGit(opts: CloneOptions, platform: NodeJS.Platform, spawn: SpawnFn): Promise<GitResult> {
  // Made here and the app's own (mkdtemp makes it for this user alone): an empty hooks folder, so no hook can be found
  // in it, and the template the repository starts from.
  let scratch: string;
  try {
    scratch = await fs.mkdtemp(join(tmpdir(), 'siteorigin-clone-'));
  } catch (e) {
    return { ok: false, message: `The repository could not be cloned: ${(e as Error).message}` };
  }
  try {
    const hooksPath = join(scratch, 'hooks');
    const templatePath = join(scratch, 'template');
    await fs.mkdir(hooksPath);
    await fs.mkdir(join(templatePath, 'info'), { recursive: true });
    await fs.writeFile(join(templatePath, 'info', 'attributes'), CLONE_ATTRIBUTES);
    // Canceled while those were made: nothing is started.
    if (opts.signal.aborted) return { ok: false, canceled: true, message: 'The clone was canceled.' };
    return await runGitWith(opts, platform, spawn, hooksPath, templatePath);
  } catch (e) {
    return { ok: false, message: `The repository could not be cloned: ${(e as Error).message}` };
  } finally {
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
}

function runGitWith(
  opts: CloneOptions,
  platform: NodeJS.Platform,
  spawn: SpawnFn,
  hooksPath: string,
  templatePath: string
): Promise<GitResult> {
  return new Promise((resolve) => {
    let stderr = '';
    let ended: 'canceled' | 'timeout' | null = null;
    let child: ReturnType<SpawnFn>;
    try {
      child = spawn(opts.git, cloneArgs(opts.link, opts.destination, hooksPath, templatePath), {
        cwd: dirname(opts.destination),
        env: cloneEnv(opts.env ?? process.env),
        stdio: ['ignore', 'ignore', 'pipe'],
        shell: false,
        windowsHide: true,
        // Its own process group, so SSH and Git's helpers end with it (endTree).
        detached: platform !== 'win32'
      });
    } catch (e) {
      resolve({ ok: false, message: gitMissing(e) });
      return;
    }
    let grace: ReturnType<typeof setTimeout> | undefined;
    const stop = (why: 'canceled' | 'timeout') => {
      if (ended) return;
      ended = why;
      endTree(child, platform, 'SIGKILL', spawn);
      // A helper that outlived Git and kept its output open would hold the clone, and quitting, without end.
      grace = setTimeout(() => settle(), opts.killGraceMs ?? KILL_GRACE_MS);
    };
    const onAbort = () => stop('canceled');
    opts.signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => stop('timeout'), opts.timeoutMs ?? CLONE_TIMEOUT_MS);
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-MAX_STDERR);
    });
    let settled = false;
    const finish = (r: GitResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      opts.signal.removeEventListener('abort', onAbort);
      resolve(r);
    };
    child.on('error', (e) => {
      // Never started: no process to wait for.
      if (child.pid === undefined) finish({ ok: false, message: gitMissing(e) });
    });
    /** Once Git and everything it started have let go of the folder (`code`), or a stopped one is given up on. */
    const settle = (code?: number | null) => {
      if (ended === 'canceled') return finish({ ok: false, canceled: true, message: 'The clone was canceled.' });
      if (ended === 'timeout')
        return finish({ ok: false, message: 'Cloning the repository took longer than 10 minutes, so it was stopped.' });
      if (code === 0) return finish({ ok: true });
      finish({ ok: false, message: failure(stderr) });
    };
    child.on('close', (code) => settle(code));
    if (opts.signal.aborted) stop('canceled');
  });
}

function gitMissing(e: unknown): string {
  return (e as NodeJS.ErrnoException)?.code === 'ENOENT'
    ? 'Git could not be started, so the repository was not cloned.'
    : `Git could not be started: ${(e as Error)?.message ?? String(e)}`;
}

/** Why Git said it failed: its last `fatal:` or `error:` line, with anything that is not plain text taken out. */
export function failure(stderr: string): string {
  const lines = stderr
    .split(/\r?\n|\r/)
    .map((l) => l.replace(/[\p{Cc}\p{Cf}]/gu, '').trim())
    .filter(Boolean);
  const said = [...lines].reverse().find((l) => /^(fatal|error):/i.test(l));
  const why = said?.replace(/^(fatal|error):\s*/i, '').slice(0, 300);
  return why ? `The repository could not be cloned: ${why}` : 'The repository could not be cloned.';
}

/**
 * The project's folder in the clone: `sub` walked one folder at a time, none of them a link, and its real path inside
 * the clone's, so a link in the repository can't lead the opening to a folder elsewhere on this computer.
 */
export async function projectFolder(destination: string, sub: string | undefined): Promise<string | null> {
  if (!sub) return destination;
  let at = destination;
  for (const part of sub.split('/')) {
    at = join(at, part);
    const st = await fs.lstat(at).catch(() => null);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return null;
  }
  const [real, root] = await Promise.all([fs.realpath(at).catch(() => null), fs.realpath(destination).catch(() => null)]);
  return real && root && real.startsWith(root.endsWith(sep) ? root : root + sep) ? at : null;
}

/**
 * Why the project folder `dir` of a clone can't be opened from a link, or null when it can: one of `files`, the ones
 * the open reads before the project is trusted (its build configuration and its manifest), is a link, something other
 * than a file, or too large to read. Those reads follow links, so a repository could otherwise point one at a device or
 * a file elsewhere on this computer.
 */
export async function preTrustProblem(dir: string, files: readonly string[]): Promise<string | null> {
  for (const file of files) {
    const st = await fs.lstat(join(dir, file)).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : e));
    if (st === null) continue;
    if (st instanceof Error) return `its ${file} could not be read`;
    if (st.isSymbolicLink()) return `its ${file} is a link`;
    if (!st.isFile()) return `its ${file} is not a file`;
    if (st.size > MAX_PRE_TRUST_BYTES) return `its ${file} is too large to read`;
  }
  return null;
}
