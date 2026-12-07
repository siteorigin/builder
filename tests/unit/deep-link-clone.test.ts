import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseDeepLink } from '../../src/shared/deep-link';
import type { RepoLink } from '../../src/main/deep-links';
import { cloneArgs, cloneDestination, cloneEnv, cloneRepository, failure, projectFolder } from '../../src/main/deep-link-clone';

const dirs: string[] = [];
const tmp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-clone-')));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

function repoLink(extra = ''): RepoLink {
  const r = parseDeepLink(`siteorigin://open?repo=${encodeURIComponent('https://github.com/siteorigin/bakery.git')}${extra}`, {
    platform: 'darwin'
  });
  if (!r.ok || r.link.kind !== 'repo') throw new Error('not a repository link');
  return r.link;
}

interface Run {
  file: string;
  args: string[];
  opts: SpawnOptions;
  child: EventEmitter & { stderr: PassThrough; kill: ReturnType<typeof vi.fn> };
}

/**
 * A stand-in for Git: `act` decides what each run does (write files, print, exit). Killing it ends it as a signal
 * would, once its stream has closed.
 */
function fakeGit(act: (run: Run) => void) {
  const runs: Run[] = [];
  const spawn = (file: string, args: string[], opts: SpawnOptions) => {
    const child = Object.assign(new EventEmitter(), {
      stderr: new PassThrough(),
      pid: undefined,
      kill: vi.fn(() => {
        setImmediate(() => child.emit('close', null, 'SIGKILL'));
        return true;
      })
    });
    const run = { file, args, opts, child };
    runs.push(run);
    setImmediate(() => act(run));
    return child as unknown as ChildProcess;
  };
  return { spawn, runs };
}
/** Git ends: its output closes first, then the process, as a real one's does. */
const exit = (run: Run, code: number) => {
  run.child.stderr.end();
  setImmediate(() => run.child.emit('close', code, null));
};

describe('the clone a link asks for: Git’s arguments and environment', () => {
  it('turns off hooks, the file system monitor and submodules, and passes the address after --', () => {
    expect(cloneArgs(repoLink('&branch=release%2F2'), '/Users/sam/SiteOrigin/bakery', '/tmp/no-hooks')).toEqual([
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.hooksPath=/tmp/no-hooks',
      '-c',
      'submodule.recurse=false',
      '-c',
      'core.protectNTFS=true',
      '-c',
      'core.protectHFS=true',
      'clone',
      '--no-recurse-submodules',
      '--template=',
      '--branch',
      'release/2',
      '--single-branch',
      '--',
      'https://github.com/siteorigin/bakery.git',
      '/Users/sam/SiteOrigin/bakery'
    ]);
    expect(cloneArgs(repoLink(), '/d', '/h')).not.toContain('--branch');
  });

  it('allows HTTPS and SSH only, asks for nothing, skips Git LFS downloads, and drops Git variables that would redirect it', () => {
    const env = cloneEnv({
      HOME: '/Users/sam',
      PATH: '/usr/bin',
      SSH_AUTH_SOCK: '/tmp/agent',
      GIT_DIR: '/elsewhere/.git',
      GIT_CONFIG_PARAMETERS: "'core.fsmonitor=evil'",
      GIT_CONFIG_COUNT: '1',
      GIT_ALLOW_PROTOCOL: 'file:ext',
      GIT_TERMINAL_PROMPT: '1',
      GIT_SSH_COMMAND: 'ssh -i ~/.ssh/work'
    });
    expect(env).toEqual({
      HOME: '/Users/sam',
      PATH: '/usr/bin',
      SSH_AUTH_SOCK: '/tmp/agent',
      GIT_SSH_COMMAND: 'ssh -i ~/.ssh/work',
      GIT_ALLOW_PROTOCOL: 'https:ssh',
      GIT_TERMINAL_PROMPT: '0',
      GIT_LFS_SKIP_SMUDGE: '1',
      SSH_ASKPASS_REQUIRE: 'never',
      GCM_INTERACTIVE: 'never'
    });
  });

  it('chooses a new folder named after the repository', () => {
    const taken = new Set(['/p/bakery', '/p/bakery-2']);
    expect(cloneDestination('/p', 'bakery', (p) => taken.has(p))).toBe('/p/bakery-3');
    expect(cloneDestination('/p', 'cafe', (p) => taken.has(p))).toBe('/p/cafe');
  });

  it('says why Git failed in its own words, plain text only', () => {
    expect(failure("Cloning into 'x'...\nremote: Repository not found.\nfatal: repository 'https://github.com/o/r/' not found\n")).toBe(
      "The repository could not be cloned: repository 'https://github.com/o/r/' not found"
    );
    expect(failure('fatal: bad \u001b[31mthing‮\n')).toBe('The repository could not be cloned: bad [31mthing');
    expect(failure('')).toBe('The repository could not be cloned.');
  });
});

describe('the clone a link asks for: running it', () => {
  it('runs the computer’s Git with no shell and no input, and opens the clone, or the project folder in it', async () => {
    const parent = tmp();
    const destination = join(parent, 'bakery');
    const git = fakeGit((run) => {
      mkdirSync(join(destination, 'sites', 'main'), { recursive: true });
      exit(run, 0);
    });
    const r = await cloneRepository({
      git: '/usr/bin/git',
      link: repoLink('&path=sites%2Fmain&page=%2Fabout'),
      destination,
      signal: new AbortController().signal,
      spawn: git.spawn,
      platform: 'darwin',
      env: { PATH: '/usr/bin' }
    });
    expect(r).toEqual({ ok: true, dir: join(destination, 'sites', 'main'), page: '/about/' });
    expect(git.runs).toHaveLength(1);
    const [run] = git.runs;
    expect(run.file).toBe('/usr/bin/git');
    expect(run.opts).toMatchObject({ shell: false, stdio: ['ignore', 'ignore', 'pipe'], cwd: parent, detached: true });
    expect(run.opts.env).toMatchObject({ GIT_ALLOW_PROTOCOL: 'https:ssh', GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1' });
    // Hooks are looked for in a folder that is never made.
    const hooks = run.args[run.args.indexOf('-c', 2) + 1].replace('core.hooksPath=', '');
    expect(existsSync(hooks)).toBe(false);
  });

  it('removes the folder it made when Git fails, and says why', async () => {
    const destination = join(tmp(), 'bakery');
    const git = fakeGit((run) => {
      writeFileSync(join(destination, 'half'), 'x');
      run.child.stderr.write("fatal: could not read Username for 'https://github.com': terminal prompts disabled\n");
      exit(run, 128);
    });
    const r = await cloneRepository({ git: 'git', link: repoLink(), destination, signal: new AbortController().signal, spawn: git.spawn });
    expect(r).toEqual({
      ok: false,
      message: "The repository could not be cloned: could not read Username for 'https://github.com': terminal prompts disabled"
    });
    expect(existsSync(destination)).toBe(false);
  });

  it('stops Git on Cancel, waits for it to end, then removes what it made', async () => {
    const destination = join(tmp(), 'bakery');
    const abort = new AbortController();
    const git = fakeGit(() => {
      writeFileSync(join(destination, 'half'), 'x');
      abort.abort();
    });
    const r = await cloneRepository({
      git: 'git',
      link: repoLink(),
      destination,
      signal: abort.signal,
      spawn: git.spawn,
      platform: 'darwin'
    });
    expect(r).toMatchObject({ ok: false, canceled: true });
    expect(git.runs[0].child.kill).toHaveBeenCalledWith('SIGKILL');
    expect(existsSync(destination)).toBe(false);
  });

  it('stops a clone that takes too long', async () => {
    const destination = join(tmp(), 'bakery');
    const git = fakeGit(() => undefined);
    const r = await cloneRepository({
      git: 'git',
      link: repoLink(),
      destination,
      signal: new AbortController().signal,
      spawn: git.spawn,
      platform: 'darwin',
      timeoutMs: 20
    });
    expect(r).toEqual({ ok: false, message: expect.stringContaining('longer than 10 minutes') });
    expect(git.runs[0].child.kill).toHaveBeenCalledWith('SIGKILL');
    expect(existsSync(destination)).toBe(false);
  });

  it('never clones into, or removes, a folder that appeared after the author was asked', async () => {
    const destination = join(tmp(), 'bakery');
    mkdirSync(destination);
    writeFileSync(join(destination, 'mine.txt'), 'keep me');
    const git = fakeGit((run) => exit(run, 0));
    const r = await cloneRepository({ git: 'git', link: repoLink(), destination, signal: new AbortController().signal, spawn: git.spawn });
    expect(r).toEqual({ ok: false, message: expect.stringContaining('was made while you were asked') });
    expect(git.runs).toEqual([]);
    expect(existsSync(join(destination, 'mine.txt'))).toBe(true);
  });

  it('starts nothing, and makes no folder, when cancelled before it begins', async () => {
    const destination = join(tmp(), 'bakery');
    const abort = new AbortController();
    abort.abort();
    const git = fakeGit((run) => exit(run, 0));
    const r = await cloneRepository({ git: 'git', link: repoLink(), destination, signal: abort.signal, spawn: git.spawn });
    expect(r).toEqual({ ok: false, canceled: true });
    expect(git.runs).toEqual([]);
    expect(existsSync(destination)).toBe(false);
  });

  it('says so when Git can’t be started, leaving nothing', async () => {
    const destination = join(tmp(), 'bakery');
    const spawn = () => {
      throw Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' });
    };
    const r = await cloneRepository({ git: 'git', link: repoLink(), destination, signal: new AbortController().signal, spawn });
    expect(r).toEqual({ ok: false, message: 'Git could not be started, so the repository was not cloned.' });
    expect(existsSync(destination)).toBe(false);
  });
});

describe('the project folder in a clone', () => {
  it('is a folder inside the clone, reached through no link', async () => {
    const clone = tmp();
    mkdirSync(join(clone, 'sites', 'main'), { recursive: true });
    expect(await projectFolder(clone, undefined)).toBe(clone);
    expect(await projectFolder(clone, 'sites/main')).toBe(join(clone, 'sites', 'main'));
    expect(await projectFolder(clone, 'sites/other')).toBeNull();
    writeFileSync(join(clone, 'sites', 'file'), '');
    expect(await projectFolder(clone, 'sites/file')).toBeNull();
  });

  it.skipIf(process.platform === 'win32')('refuses a link in the repository that leads elsewhere on this computer', async () => {
    const clone = tmp();
    const elsewhere = tmp();
    mkdirSync(join(clone, 'sites'));
    symlinkSync(elsewhere, join(clone, 'sites', 'main'));
    expect(await projectFolder(clone, 'sites/main')).toBeNull();
    // A link inside the clone too: the folder shown is never reached through one.
    mkdirSync(join(clone, 'real'));
    symlinkSync(join(clone, 'real'), join(clone, 'alias'));
    expect(await projectFolder(clone, 'alias')).toBeNull();
  });

  it('keeps a clone that worked when the folder asked for is not in it, and says where it is', async () => {
    const destination = join(tmp(), 'bakery');
    const git = fakeGit((run) => exit(run, 0));
    const r = await cloneRepository({
      git: 'git',
      link: repoLink('&path=sites%2Fmain'),
      destination,
      signal: new AbortController().signal,
      spawn: git.spawn
    });
    expect(r).toEqual({ ok: false, message: `The repository was cloned into ${destination}, but it has no folder sites/main to open.` });
    expect(existsSync(destination)).toBe(true);
  });
});
