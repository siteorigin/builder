import { execFileSync, spawn as nodeSpawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseDeepLink } from '../../src/shared/deep-link';
import type { RepoLink } from '../../src/main/deep-links';
import type { SpawnFn } from '../../src/main/runtime/process-tree';
import {
  CLONE_ATTRIBUTES,
  HOOK_EVENTS,
  cloneArgs,
  cloneDestination,
  cloneEnv,
  cloneRepository,
  failure,
  gitIsPatched,
  preTrustProblem,
  projectFolder
} from '../../src/main/deep-link-clone';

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
function fakeGit(act: (run: Run) => void, { closeOnKill = true } = {}) {
  const runs: Run[] = [];
  const spawn = (file: string, args: string[], opts: SpawnOptions) => {
    const child = Object.assign(new EventEmitter(), {
      stderr: new PassThrough(),
      pid: undefined,
      kill: vi.fn(() => {
        if (closeOnKill) setImmediate(() => child.emit('close', null, 'SIGKILL'));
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

/** Every hook event turned off, as the clone's arguments give it. */
const hooksOff = HOOK_EVENTS.flatMap((event) => ['-c', `hook.${event}.enabled=false`]);

describe('the clone a link asks for: Git’s arguments and environment', () => {
  it('turns off every hook event a clone fires, set in a hooks folder or in the person’s configuration', () => {
    for (const event of ['post-checkout', 'post-index-change', 'reference-transaction', 'pre-auto-gc'])
      expect(HOOK_EVENTS).toContain(event);
  });

  it('turns off hooks, the file system monitor and submodules, and passes the address after --', () => {
    expect(cloneArgs(repoLink('&branch=release%2F2'), '/Users/sam/SiteOrigin/bakery', '/tmp/no-hooks', '/tmp/template')).toEqual([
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
      '-c',
      'fetch.fsckObjects=true',
      ...hooksOff,
      'clone',
      '--no-recurse-submodules',
      '--template=/tmp/template',
      '--branch',
      'release/2',
      '--single-branch',
      '--',
      'https://github.com/siteorigin/bakery.git',
      '/Users/sam/SiteOrigin/bakery'
    ]);
    expect(cloneArgs(repoLink(), '/d', '/h', '/t')).toEqual([
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.hooksPath=/h',
      '-c',
      'submodule.recurse=false',
      '-c',
      'core.protectNTFS=true',
      '-c',
      'core.protectHFS=true',
      '-c',
      'fetch.fsckObjects=true',
      ...hooksOff,
      'clone',
      '--no-recurse-submodules',
      '--template=/t',
      '--',
      'https://github.com/siteorigin/bakery.git',
      '/d'
    ]);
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
      GIT_ASKPASS: '/usr/local/bin/ask',
      GIT_CONFIG_SYSTEM: '/tmp/evil-system-config',
      SSH_ASKPASS: '/usr/local/bin/ssh-ask',
      // Windows keeps the case a variable was set in.
      Git_Config_Global: 'C:\\evil\\gitconfig',
      GIT_SSH_COMMAND: 'ssh -i ~/.ssh/work'
    });
    expect(env).toEqual({
      HOME: '/Users/sam',
      PATH: '/usr/bin',
      SSH_AUTH_SOCK: '/tmp/agent',
      GIT_SSH_COMMAND: 'ssh -i ~/.ssh/work',
      GIT_ALLOW_PROTOCOL: 'https:ssh',
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: '',
      GIT_LFS_SKIP_SMUDGE: '1',
      SSH_ASKPASS_REQUIRE: 'never',
      GCM_INTERACTIVE: 'never'
    });
  });

  it('chooses a new folder named after the repository', async () => {
    const taken = new Set(['/p/bakery', '/p/bakery-2']);
    expect(await cloneDestination('/p', 'bakery', (p) => taken.has(p))).toBe('/p/bakery-3');
    expect(await cloneDestination('/p', 'cafe', (p) => taken.has(p))).toBe('/p/cafe');
  });

  it.skipIf(process.platform === 'win32')('counts a link that leads nowhere as taken', async () => {
    const parent = tmp();
    symlinkSync(join(parent, 'gone'), join(parent, 'bakery'));
    expect(await cloneDestination(parent, 'bakery')).toBe(join(parent, 'bakery-2'));
  });

  it('says why Git failed in its own words, plain text only', () => {
    expect(failure("Cloning into 'x'...\nremote: Repository not found.\nfatal: repository 'https://github.com/o/r/' not found\n")).toBe(
      "The repository could not be cloned: repository 'https://github.com/o/r/' not found"
    );
    expect(failure('fatal: bad \u001b[31mthing\u202e\n')).toBe('The repository could not be cloned: bad [31mthing');
    expect(failure('error: first\nfatal: last\n')).toBe('The repository could not be cloned: last');
    expect(failure('')).toBe('The repository could not be cloned.');
  });
});

describe('the Git a link’s clone may use', () => {
  // 2.54 runs hooks set in the configuration with no switch to turn them off for each event, so none of it will do.
  it('has the fixes for a repository that attacks the clone itself, in whichever release line it is', () => {
    for (const v of ['2.50.2', '2.51.3', '2.52.1', '2.53.1', '2.55.1', '2.56.1', '2.56.2', '2.57.0', '2.60.0', '3.0.0'])
      expect(gitIsPatched(v), v).toBe(true);
    for (const v of [
      '2.39.5',
      '2.47.1',
      '2.50.1',
      '2.51.0',
      '2.51.2',
      '2.52.0',
      '2.53.0',
      '2.54.0',
      '2.54.1',
      '2.54.2',
      '2.55.0',
      '2.56.0',
      '2',
      '',
      'x.y'
    ])
      expect(gitIsPatched(v), v).toBe(false);
  });
});

describe('the clone a link asks for: running it', () => {
  it('forgets what was trusted in its folder once the folder is made, before Git writes anything', async () => {
    const destination = join(tmp(), 'bakery');
    const order: string[] = [];
    const git = fakeGit((run) => {
      order.push('git');
      exit(run, 0);
    });
    const r = await cloneRepository({
      git: 'git',
      link: repoLink(),
      destination,
      signal: new AbortController().signal,
      spawn: git.spawn,
      // Waited for: Git starts only once it has finished.
      beforeClone: async (dir) => {
        const made = existsSync(dir);
        await new Promise((r) => setTimeout(r, 20));
        order.push(`before ${dir} ${made ? 'made' : 'missing'}`);
      }
    });
    expect(r).toEqual({ ok: true, dir: destination });
    expect(order).toEqual([`before ${destination} made`, 'git']);
  });

  it('starts no Git when that fails, or when canceled meanwhile, and removes the folder', async () => {
    const destination = join(tmp(), 'bakery');
    const git = fakeGit((run) => exit(run, 0));
    const failed = await cloneRepository({
      git: 'git',
      link: repoLink(),
      destination,
      signal: new AbortController().signal,
      spawn: git.spawn,
      beforeClone: async () => {
        throw new Error('the settings could not be read');
      }
    });
    expect(failed).toEqual({ ok: false, message: 'The repository could not be cloned: the settings could not be read' });
    expect(existsSync(destination)).toBe(false);
    const abort = new AbortController();
    const canceled = await cloneRepository({
      git: 'git',
      link: repoLink(),
      destination,
      signal: abort.signal,
      spawn: git.spawn,
      beforeClone: async () => abort.abort()
    });
    expect(canceled).toMatchObject({ ok: false, canceled: true });
    expect(git.runs).toEqual([]);
    expect(existsSync(destination)).toBe(false);
  });

  it('runs the computer’s Git with no shell and no input, and opens the clone, or the project folder in it', async () => {
    const parent = tmp();
    const destination = join(parent, 'bakery');
    let hooksDuring: string[] | null = null;
    let templateDuring: string | null = null;
    const git = fakeGit((run) => {
      const at = run.args.find((a) => a.startsWith('core.hooksPath='))!.slice('core.hooksPath='.length);
      hooksDuring = existsSync(at) ? readdirSync(at) : null;
      const template = run.args.find((a) => a.startsWith('--template='))!.slice('--template='.length);
      templateDuring = readdirSync(template, { recursive: true }).map(String).sort().join(',');
      templateDuring += `:${readFileSync(join(template, 'info', 'attributes'), 'utf8')}`;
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
    // Hooks are looked for in an empty folder of the app's own, and the repository starts from a template of the app's
    // own holding only the attributes that turn filters off: both there while Git runs and removed after.
    expect(run.args.slice(2, 4)).toEqual(['-c', expect.stringMatching(/^core\.hooksPath=.*siteorigin-clone-/)]);
    const hooks = run.args[3].slice('core.hooksPath='.length);
    expect(isAbsolute(hooks)).toBe(true);
    expect(hooksDuring).toEqual([]);
    expect(existsSync(hooks)).toBe(false);
    expect(templateDuring).toBe(`info,info/attributes:${CLONE_ATTRIBUTES}`);
    expect(existsSync(run.args.find((a) => a.startsWith('--template='))!.slice('--template='.length))).toBe(false);
  });

  it('removes the folder it made when Git fails, and says why', async () => {
    const destination = join(tmp(), 'bakery');
    const git = fakeGit((run) => {
      writeFileSync(join(destination, 'half'), 'x');
      run.child.stderr.write("fatal: could not read Username for 'https://github.com': terminal prompts disabled\n");
      // Output that follows, in a chunk of its own, keeps what was said before it.
      run.child.stderr.write('Receiving objects: 100%\r\n');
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
    const git = fakeGit(
      () => {
        writeFileSync(join(destination, 'half'), 'x');
        abort.abort();
      },
      { closeOnKill: false }
    );
    let done = false;
    const cloning = cloneRepository({
      git: 'git',
      link: repoLink(),
      destination,
      signal: abort.signal,
      spawn: git.spawn,
      platform: 'darwin'
    }).then((r) => ((done = true), r));
    await vi.waitFor(() => expect(git.runs[0]?.child.kill).toHaveBeenCalledWith('SIGKILL'));
    // Told to stop, but not ended yet: nothing is removed under it.
    await new Promise((r) => setTimeout(r, 20));
    expect(done).toBe(false);
    expect(existsSync(join(destination, 'half'))).toBe(true);
    git.runs[0].child.emit('close', null, 'SIGKILL');
    expect(await cloning).toMatchObject({ ok: false, canceled: true });
    expect(existsSync(destination)).toBe(false);
  });

  it('stops waiting for a stopped Git that never ends, and still removes what it made', async () => {
    const destination = join(tmp(), 'bakery');
    const abort = new AbortController();
    const git = fakeGit(() => abort.abort(), { closeOnKill: false });
    const r = await cloneRepository({
      git: 'git',
      link: repoLink(),
      destination,
      signal: abort.signal,
      spawn: git.spawn,
      platform: 'darwin',
      killGraceMs: 20
    });
    expect(r).toMatchObject({ ok: false, canceled: true });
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

  it('says why when the folder can’t be made, and starts nothing', async () => {
    const parent = join(tmp(), 'projects');
    writeFileSync(parent, 'a file where the folder would be');
    const git = fakeGit((run) => exit(run, 0));
    const r = await cloneRepository({
      git: 'git',
      link: repoLink(),
      destination: join(parent, 'bakery'),
      signal: new AbortController().signal,
      spawn: git.spawn
    });
    expect(r).toEqual({ ok: false, message: expect.stringMatching(/^The folder for the repository could not be made: /) });
    expect(git.runs).toEqual([]);
  });

  it('starts nothing, and makes no folder, when cancelled before it begins', async () => {
    const destination = join(tmp(), 'missing-parent', 'bakery');
    const abort = new AbortController();
    abort.abort();
    const git = fakeGit((run) => exit(run, 0));
    const r = await cloneRepository({ git: 'git', link: repoLink(), destination, signal: abort.signal, spawn: git.spawn });
    expect(r).toEqual({ ok: false, canceled: true });
    expect(git.runs).toEqual([]);
    expect(existsSync(dirname(destination))).toBe(false);
  });

  it('says so when Git can’t be started, leaving nothing', async () => {
    const destination = join(tmp(), 'bakery');
    const spawn = () => {
      throw Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' });
    };
    const r = await cloneRepository({ git: 'git', link: repoLink(), destination, signal: new AbortController().signal, spawn });
    expect(r).toEqual({ ok: false, message: 'Git could not be started, so the repository was not cloned.' });
    expect(existsSync(destination)).toBe(false);
    // Or says so as it fails to start, as Node usually does.
    const late = fakeGit((run) => run.child.emit('error', Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' })));
    const again = await cloneRepository({
      git: 'git',
      link: repoLink(),
      destination,
      signal: new AbortController().signal,
      spawn: late.spawn
    });
    expect(again).toEqual({ ok: false, message: 'Git could not be started, so the repository was not cloned.' });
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
    mkdirSync(join(clone, 'real', 'nested'), { recursive: true });
    symlinkSync(join(clone, 'real'), join(clone, 'alias'));
    expect(await projectFolder(clone, 'alias')).toBeNull();
    // Nor through a link part of the way there.
    expect(await projectFolder(clone, 'alias/nested')).toBeNull();
    expect(await projectFolder(clone, 'real/nested')).toBe(join(clone, 'real', 'nested'));
  });

  it('keeps a clone whose own start can’t be removed, and says where it is', async () => {
    const destination = join(tmp(), 'bakery');
    const git = fakeGit((run) => {
      // Something stands where the clone's attributes would be removed from, and can't go.
      mkdirSync(join(destination, '.git', 'info', 'attributes', 'held'), { recursive: true });
      exit(run, 0);
    });
    const r = await cloneRepository({ git: 'git', link: repoLink(), destination, signal: new AbortController().signal, spawn: git.spawn });
    expect(r).toMatchObject({ ok: false, kept: destination });
    expect(!r.ok && r.message).toContain(`The repository was cloned into ${destination}, but it couldn’t be finished: `);
    expect(existsSync(join(destination, '.git', 'info', 'attributes', 'held'))).toBe(true);
  });

  it('keeps a clone that worked when the folder asked for is not in it, and says where it is', async () => {
    const destination = join(tmp(), 'bakery');
    const git = fakeGit((run) => {
      writeFileSync(join(destination, 'README.md'), 'cloned');
      exit(run, 0);
    });
    const r = await cloneRepository({
      git: 'git',
      link: repoLink('&path=sites%2Fmain'),
      destination,
      signal: new AbortController().signal,
      spawn: git.spawn
    });
    expect(r).toEqual({
      ok: false,
      message: `The repository was cloned into ${destination}, but it has no folder sites/main to open.`,
      kept: destination
    });
    expect(readFileSync(join(destination, 'README.md'), 'utf8')).toBe('cloned');
  });
});

describe('the files a project opened from a link has read before it is trusted', () => {
  const FILES = ['package.json', 'siteorigin.project.json'];

  it('may be absent or plain files', async () => {
    const dir = tmp();
    expect(await preTrustProblem(dir, FILES)).toBeNull();
    writeFileSync(join(dir, 'package.json'), '{}');
    expect(await preTrustProblem(dir, FILES)).toBeNull();
  });

  it('may not be something other than a file', async () => {
    const dir = tmp();
    mkdirSync(join(dir, 'siteorigin.project.json'));
    expect(await preTrustProblem(dir, FILES)).toBe('its siteorigin.project.json is not a file');
  });

  it.skipIf(process.platform === 'win32')('may not be links, which would be followed to anything on this computer', async () => {
    const dir = tmp();
    symlinkSync('/dev/zero', join(dir, 'package.json'));
    expect(await preTrustProblem(dir, FILES)).toBe('its package.json is a link');
  });
});

/** The computer's own Git's major and minor version, if it has one. */
const gitVersion = (() => {
  try {
    const m = /(\d+)\.(\d+)/.exec(execFileSync('git', ['--version'], { encoding: 'utf8' }));
    return m ? [Number(m[1]), Number(m[2])] : null;
  } catch {
    return null;
  }
})();
// 2.54 can't be kept from running hooks set in the configuration, and a link's clone refuses it (gitIsPatched).
const usableGit = !!gitVersion && !(gitVersion[0] === 2 && gitVersion[1] === 54);

describe.skipIf(!usableGit || process.platform === 'win32')('the clone a link asks for: with the computer’s own Git', () => {
  it('runs no filter or hook of the person’s while it is checked out, and leaves the repository’s filters on after', async () => {
    const root = tmp();
    const src = join(root, 'src');
    mkdirSync(join(src, 'kitchen'), { recursive: true });
    const inSrc = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=Sam', '-c', 'user.email=sam@example.com', '-c', 'init.defaultBranch=main', ...args], {
        cwd: src,
        stdio: 'ignore'
      });
    inSrc('init', '-q');
    // Filters named at the top and in a folder of the repository's own.
    writeFileSync(join(src, '.gitattributes'), '*.txt filter=probe\n');
    writeFileSync(join(src, 'kitchen', '.gitattributes'), '*.md filter=probe2\n');
    writeFileSync(join(src, 'menu.txt'), 'bread\n');
    writeFileSync(join(src, 'kitchen', 'oven.md'), 'hot\n');
    inSrc('add', '.');
    inSrc('commit', '-qm', 'menu');
    // What the person's settings would name, each run in the checkout and leaving a mark: two filters, and (Git 2.54 and
    // later) a hook set in the configuration for each event a clone fires.
    const mark = (name: string) => join(root, `ran-${name}`);
    const person = [
      '-c',
      `filter.probe.smudge=touch '${mark('smudge')}'; cat`,
      '-c',
      `filter.probe2.smudge=touch '${mark('smudge2')}'; cat`,
      ...['post-checkout', 'post-index-change', 'reference-transaction'].flatMap((event) => [
        '-c',
        // Git adds the event's own arguments after the command: `:` takes them, so they make no files.
        `hook.mark-${event}.command=touch '${mark(event)}'; :`,
        '-c',
        `hook.mark-${event}.event=${event}`
      ])
    ];
    const marks = () =>
      readdirSync(root)
        .filter((f) => f.startsWith('ran-'))
        .sort();
    const configHooks = gitVersion![0] > 2 || gitVersion![1] >= 55;
    // They work: a plain clone runs them.
    execFileSync('git', [...person, 'clone', '-q', src, join(root, 'plain')], { cwd: root, stdio: 'ignore' });
    expect(marks()).toEqual(
      [
        'ran-smudge',
        'ran-smudge2',
        ...(configHooks ? ['ran-post-checkout', 'ran-post-index-change', 'ran-reference-transaction'] : [])
      ].sort()
    );
    for (const f of marks()) rmSync(join(root, f));

    const destination = join(root, 'bakery');
    const link = repoLink();
    const spawn: SpawnFn = (file, args, opts) =>
      nodeSpawn(file, [...person, ...args.map((a) => (a === link.repo.url ? src : a))], {
        ...opts,
        // The address is this computer's own repository.
        env: { ...opts.env, GIT_ALLOW_PROTOCOL: 'file' }
      });
    const r = await cloneRepository({ git: 'git', link, destination, signal: new AbortController().signal, spawn });
    expect(r).toEqual({ ok: true, dir: destination });
    expect(marks()).toEqual([]);
    expect(readFileSync(join(destination, 'menu.txt'), 'utf8')).toBe('bread\n');
    expect(readFileSync(join(destination, 'kitchen', 'oven.md'), 'utf8')).toBe('hot\n');
    expect(existsSync(join(destination, '.git', 'info', 'attributes'))).toBe(false);
    // Once the author has it, the repository's own filter runs again.
    rmSync(join(destination, 'menu.txt'));
    execFileSync('git', ['-c', `filter.probe.smudge=touch '${mark('smudge')}'; cat`, 'checkout', '--', 'menu.txt'], {
      cwd: destination,
      stdio: 'ignore'
    });
    expect(marks()).toEqual(['ran-smudge']);
  });
});
