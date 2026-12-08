/**
 * Setting up a project's website tools says whether it downloads before it does, using the same check as the New
 * project dialog: offline when the caches hold everything (so it cannot download), straight to a download otherwise.
 * Covers a development build (no shipped tools) and a packaged one (the starter's tools shipped installed, #3828).
 */
import { createRequire } from 'node:module';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  promises as fsp,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ packaged: false, userData: '' }));
vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return env.packaged;
    },
    getPath: () => env.userData,
    getVersion: () => '1.0.0'
  },
  utilityProcess: {}
}));

/**
 * npm, as far as setup can tell. Each run is recorded in `trace` beside setup's own progress lines, and ends as the
 * test says (exit 0 unless given). A run that succeeds puts the packages it was asked for into the project, except
 * those in `skip` (npm leaves out an optional package it could not fetch, and still succeeds).
 */
/**
 * A stand-in for the process that loads native modules: what it was told, the signals it was sent, whether it ended.
 * `npm.warmMode` sets how it ends: `stuck` is one waiting inside a native load, which ignores SIGTERM and its input
 * ending and goes only on SIGKILL; `termFails` cannot be sent SIGTERM (the process emits 'error') and goes on SIGKILL;
 * `unkillable` never goes; `spawnFails` never starts; `spawnThrows` cannot even be asked to (spawn throws).
 */
type WarmMode = 'normal' | 'stuck' | 'termFails' | 'unkillable' | 'spawnFails' | 'spawnThrows';
const warmProcess = vi.hoisted(() => (mode: WarmMode) => {
  const { EventEmitter } = require('node:events') as typeof import('node:events');
  const record = {
    args: [] as string[],
    messages: [] as Array<{ root: string; files?: string[] }>,
    signals: [] as string[],
    killed: false,
    exited: false
  };
  const child = new EventEmitter() as InstanceType<typeof EventEmitter> & { pid?: number; kill(signal?: string): boolean; stdin: unknown };
  if (mode !== 'spawnFails') child.pid = 1_000_000 + Math.floor(Math.random() * 1000);
  const exit = () =>
    setTimeout(() => {
      if (record.exited) return;
      record.exited = true;
      child.emit('exit', 0);
    }, 20);
  if (mode === 'spawnFails') setTimeout(() => child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })), 0);
  // Every signal asked for is recorded, even to one that has gone (where a real kill would do nothing): none should be.
  child.kill = (signal = 'SIGTERM') => {
    record.signals.push(signal);
    if (record.exited || mode === 'spawnFails') return false;
    record.killed = true;
    if (signal === 'SIGTERM' && mode === 'termFails') {
      setTimeout(() => child.emit('error', Object.assign(new Error('kill EPERM'), { code: 'EPERM' })), 0);
      return false;
    }
    if (mode === 'normal' || (signal === 'SIGKILL' && mode !== 'unkillable')) exit();
    return true;
  };
  child.stdin = Object.assign(new EventEmitter(), {
    write: (chunk: string) => {
      for (const line of chunk.split('\n').filter(Boolean)) record.messages.push(JSON.parse(line));
      return true;
    },
    end: () => {
      if (mode === 'normal') exit();
    }
  });
  return { child, record };
});

const npm = vi.hoisted(() => ({
  runs: [] as string[][],
  cwds: [] as string[],
  envs: [] as Array<Record<string, string> | undefined>,
  warmers: [] as Array<{
    args: string[];
    messages: Array<{ root: string; files?: string[] }>;
    signals: string[];
    killed: boolean;
    exited: boolean;
  }>,
  /** How the next warming processes end (warmProcess). */
  warmMode: 'normal' as 'normal' | 'stuck' | 'termFails' | 'unkillable' | 'spawnFails' | 'spawnThrows',
  trace: [] as string[],
  results: [] as Array<{ code: number; stderr?: string }>,
  /** How the next of npm's checks of a lock that write nothing (`--dry-run=true`) end: each passes by default. */
  dryRuns: [] as Array<{ code: number; stderr?: string }>,
  skip: [] as string[],
  install: null as null | ((dir: string) => void),
  atSpawn: null as null | ((args: string[]) => void),
  /** Holds the next run open until it settles: npm part way through, until it ends or is killed. */
  hold: null as null | Promise<void>
}));
vi.mock('node:child_process', async (importOriginal) => {
  const { EventEmitter } = await import('node:events');
  return {
    ...(await importOriginal<typeof import('node:child_process')>()),
    spawn: (_cmd: string, args: string[], opts: { cwd: string; env?: Record<string, string> }) => {
      // The process that loads a new project's native modules once (macOS): it reads what to load, line by line, and
      // ends when its input does, or a moment after it is killed.
      if (args[0] === '-e') {
        if (npm.warmMode === 'spawnThrows') throw Object.assign(new Error('spawn EAGAIN'), { code: 'EAGAIN' });
        const warm: ReturnType<typeof warmProcess> = warmProcess(npm.warmMode);
        warm.record.args = args;
        npm.warmers.push(warm.record);
        return warm.child;
      }
      npm.runs.push(args);
      npm.cwds.push(opts.cwd);
      npm.envs.push(opts.env);
      npm.trace.push(`npm ${args.find((a) => a === '--offline' || a === '--prefer-offline')}`);
      npm.atSpawn?.(args);
      const result = (args.includes('--dry-run=true') ? npm.dryRuns : npm.results).shift() ?? { code: 0 };
      const held = npm.hold;
      npm.hold = null;
      let ended = false;
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        // Killed, it ends without finishing.
        kill: () => {
          if (!ended)
            setTimeout(() => {
              ended = true;
              child.emit('exit', null);
              child.emit('close', null);
            }, 0);
          return true;
        }
      });
      void (held ?? Promise.resolve()).then(() =>
        setTimeout(() => {
          if (ended) return;
          ended = true;
          // A dry run only works out what it would do.
          if (result.code === 0 && !args.includes('--dry-run=true')) npm.install?.(opts.cwd);
          // The process ends before the last of its output has been read, as a real one can.
          child.emit('exit', result.code);
          if (result.stderr) child.stderr.emit('data', result.stderr);
          child.emit('close', result.code);
        }, 0)
      );
      return child;
    }
  };
});

const {
  EXTERNAL_TOOLS_UNSET,
  PACKAGES_MOVED,
  WARMER_LIMITS,
  copyServed,
  dependenciesReady,
  endToolsSeeds,
  prepareDependencies,
  prepareSharedTools,
  resumeToolsSeeds,
  retireStoreTools,
  seedUnderWay,
  setToolsCheck,
  setToolsStore,
  stageDependencies,
  starterTools,
  stopWarmers,
  sweepToolsStore,
  toolsSeeding,
  unmarkTools
} = await import('../../src/main/runtime/manager');
const { placeTools, toolsLocation } = await import('../../src/main/runtime/project-tools');
const { ToolsDownloadError, cacheCoverage, lockedPackages } = await import('../../src/main/runtime/availability');
const { NPM_LIMITS, NPM_STALLED } = await import('../../src/main/runtime/npm-run');
const { darwinCloudFiles, makeLocalFolder, markMadeFolder, setCloudFiles, SYNC_IGNORE_ATTRIBUTE } =
  await import('../../src/main/runtime/cloud-files');

const require = createRequire(import.meta.url);
const npmDir = dirname(require.resolve('npm/package.json'));
/** npm's own cache layout, so the fixtures do not lean on the code under test. */
const cacachePath: (cache: string, integrity: string) => string = require(
  join(npmDir, 'node_modules', 'cacache', 'lib', 'content', 'path.js')
);
const starter = join(__dirname, '../../templates/sveltekit-brochure/files');
/** The native build tool this computer needs: optional in the lock, and what a skipped fetch leaves out. */
const binding = `node_modules/@rolldown/binding-${process.platform}-${process.arch}${process.platform === 'linux' ? '-gnu' : process.platform === 'win32' ? '-msvc' : ''}`;

let needed: Array<{ location: string; integrity?: string; native?: boolean }> = [];
beforeAll(async () => {
  needed = await lockedPackages(npmDir, starter);
});

let root = '';
let project = '';
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'so-tools-setup-'));
  env.userData = join(root, 'userData');
  env.packaged = false;
  mkdirSync(env.userData);
  project = join(root, 'meadow-studio');
  mkdirSync(project);
  for (const f of ['package.json', 'package-lock.json']) copyFileSync(join(starter, f), join(project, f));
  npm.install = installer(needed);
});
/**
 * npm installing `packages` into a folder, as far as setup can tell. Done (`whole`), it writes its record of what it
 * installed last, from the folder's lock, as npm does (`node_modules/.package-lock.json`).
 */
const installer =
  (packages: typeof needed, whole = true) =>
  (dir: string) => {
    const installed: string[] = [];
    const lock = existsSync(join(dir, 'package-lock.json')) ? JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8')) : null;
    for (const p of packages)
      if (!npm.skip.includes(p.location)) {
        mkdirSync(join(dir, p.location), { recursive: true });
        writeFileSync(join(dir, p.location, 'package.json'), JSON.stringify({ version: lock?.packages[p.location]?.version }));
        installed.push(p.location);
        if (p.native) writeFileSync(join(dir, p.location, 'binding.node'), 'native code');
        if (p.location === 'node_modules/svelte') {
          // A native module in a package npm does not count as a native tool (as fsevents, made only for macOS, is not).
          mkdirSync(join(dir, p.location, 'build', 'Release'), { recursive: true });
          writeFileSync(join(dir, p.location, 'build', 'Release', 'watcher.node'), 'native code');
        }
      }
    if (!whole || !lock) return;
    const record = {
      name: lock.name,
      version: lock.version,
      lockfileVersion: 3,
      requires: true,
      packages: Object.fromEntries(installed.map((l) => [l, lock.packages[l]]))
    };
    mkdirSync(join(dir, 'node_modules'), { recursive: true });
    writeFileSync(join(dir, 'node_modules', '.package-lock.json'), JSON.stringify(record, null, 2));
  };
afterEach(() => {
  vi.restoreAllMocks();
  npm.runs.splice(0);
  npm.cwds.splice(0);
  npm.envs.splice(0);
  npm.warmers.splice(0);
  npm.trace.splice(0);
  npm.results.splice(0);
  npm.dryRuns.splice(0);
  npm.skip.splice(0);
  npm.atSpawn = null;
  npm.hold = null;
  npm.warmMode = 'normal';
  rmSync(root, { recursive: true, force: true });
});

/** Every package this computer installs, put in the npm cache at `cache` (as `npm ci --cache` leaves it). */
const fill = (cache: string, packages = needed) =>
  packages.map((p) => {
    const path = cacachePath(join(cache, '_cacache'), p.integrity!);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, 'tarball');
    return path;
  });
const userCache = () => join(env.userData, 'npm-cache');
const marker = () => join(project, '.siteorigin', 'cache', 'deps.json');
const install = (signal?: AbortSignal) => prepareDependencies(project, (l) => npm.trace.push(l), signal);
const modes = () => npm.runs.map((args) => args.filter((a) => a === '--offline' || a === '--prefer-offline'));

/**
 * A cloud drive standing in for iCloud (#3437): each mark it was asked to make, with how many entries the folder held
 * then and whether it carried the mark already, and the folders with files it evicted. A mark belongs to the folder,
 * not its path: it moves with a rename, and a folder made again in its place has none.
 */
const drive = {
  marks: [] as Array<{ dir: string; entries: number; again: boolean }>,
  /** Marks asked for while it refuses them, with how many entries the folder held then. */
  refused: [] as Array<{ dir: string; entries: number }>,
  carried: new Set<string>(),
  evicted: new Set<string>(),
  /** Folders whose attributes cannot be read (a look that stalled). */
  unreadable: new Set<string>(),
  /** Holds the next read of a mark until it settles. */
  holdRead: null as null | Promise<void>,
  looks: 0,
  refuses: false
};
const folderId = (dir: string) => {
  const st = lstatSync(dir);
  return `${st.ino}:${st.birthtimeMs}`;
};
const isMarked = (dir: string) => existsSync(dir) && drive.carried.has(folderId(dir));
/** What the tools' marker records for a folder that carries the mark: which folder it is. */
const inode = (dir: string) => {
  const st = lstatSync(dir, { bigint: true });
  return `${st.ino}:${st.birthtimeNs}`;
};
/** Stand the drive in for the platform's checks for each test of the describe it is called in. */
const useDrive = () => {
  beforeEach(() => {
    drive.marks.splice(0);
    drive.refused.splice(0);
    drive.carried.clear();
    drive.evicted.clear();
    drive.unreadable.clear();
    drive.holdRead = null;
    drive.looks = 0;
    drive.refuses = false;
    setCloudFiles({
      cloudOnly: async (dir) => (drive.looks++, drive.evicted.has(dir) && !isMarked(dir)),
      keepLocal: async (...dirs) => {
        if (drive.refuses) return (dirs.forEach((dir) => drive.refused.push({ dir, entries: readdirSync(dir).length })), false);
        for (const dir of dirs) {
          drive.marks.push({ dir, entries: readdirSync(dir).length, again: isMarked(dir) });
          drive.carried.add(folderId(dir));
        }
        return true;
      },
      marked: async (dir) => {
        const held = drive.holdRead;
        drive.holdRead = null;
        await held;
        return existsSync(dir) && !drive.unreadable.has(dir) ? isMarked(dir) : null;
      },
      cloudOnlyFiles: async () => [],
      download: async () => true
    });
  });
  afterEach(() => setCloudFiles(null));
};

describe('a development build, with no tools shipped', () => {
  it('says a download is needed before Create, and setup says so first and downloads once, without an offline attempt', async () => {
    expect(await starterTools(starter)).toBe('download');
    await install();
    expect(modes()).toEqual([['--prefer-offline']]);
    expect(npm.trace[0]).toMatch(/^Downloading the website tools/);
    expect(npm.trace[1]).toBe('npm --prefer-offline');
    // The platform and packages npm installs are the ones the check counted, whatever the author's npm settings say.
    expect(npm.runs[0]).toEqual(
      expect.arrayContaining([
        'ci',
        `--cache=${userCache()}`,
        `--os=${process.platform}`,
        `--cpu=${process.arch}`,
        '--include=dev',
        '--include=optional',
        '--include=peer',
        '--install-strategy=hoisted',
        '--color=false',
        '--heading=npm',
        '--dry-run=false',
        '--package-lock-only=false'
      ])
    );
    // The C library too, on Linux, where the author's npm settings could name another.
    if (process.platform !== 'linux') expect(npm.runs[0].some((a) => a.startsWith('--libc'))).toBe(false);
    else expect(npm.runs[0].some((a) => /^--libc=(glibc|musl)$/.test(a))).toBe(true);
    expect(existsSync(marker())).toBe(true);
  });

  it('passes proxy and CA environment variables to the npm subprocess while stripping secrets (#2918)', async () => {
    fill(userCache());
    npm.results.push({ code: 1, stderr: 'npm error code ENOTCACHED\nnpm error the cached copy could not be used\n' });
    vi.stubEnv('HTTP_PROXY', 'http://proxy.example:8080');
    vi.stubEnv('HTTPS_PROXY', 'http://secure-proxy.example:8443');
    vi.stubEnv('NO_PROXY', 'localhost,127.0.0.1');
    vi.stubEnv('NODE_EXTRA_CA_CERTS', '/certs/corp-root.pem');
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-openai-secret');
    vi.stubEnv('VERCEL_TOKEN', 'vercel-test-token');
    try {
      await install();
      expect(modes()).toEqual([['--offline'], ['--prefer-offline']]);
      for (const spawned of npm.envs) {
        expect(spawned).toMatchObject({
          ELECTRON_RUN_AS_NODE: '1',
          npm_config_update_notifier: 'false',
          HTTP_PROXY: 'http://proxy.example:8080',
          HTTPS_PROXY: 'http://secure-proxy.example:8443',
          NO_PROXY: 'localhost,127.0.0.1',
          NODE_EXTRA_CA_CERTS: '/certs/corp-root.pem'
        });
        expect(spawned).not.toHaveProperty('OPENAI_API_KEY');
        expect(spawned).not.toHaveProperty('VERCEL_TOKEN');
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('never marks package files changed while npm ran as set up (#1480)', async () => {
    // The lock is installed as it was when npm began: package.json edited meanwhile is not what the tools are for.
    const install0 = npm.install!;
    npm.install = (dir) => {
      install0(dir);
      writeFileSync(
        join(dir, 'package.json'),
        readFileSync(join(dir, 'package.json'), 'utf8').replace('"private": true', '"private": true, "dependencies": { "zod": "4.1.0" }')
      );
    };
    await install();
    expect(existsSync(marker())).toBe(false);
    // npm's own record of the install goes too, so it cannot pass for them either (#3434).
    expect(existsSync(join(project, 'node_modules', '.package-lock.json'))).toBe(false);
    expect(await dependenciesReady(project)).toBe(false);
    // Unchanged, they are set up.
    npm.install = install0;
    await install();
    expect(await dependenciesReady(project)).toBe(true);
  });

  it('installs offline, and says nothing was downloaded, once an earlier download left everything in the cache', async () => {
    fill(userCache());
    expect(await starterTools(starter)).toBe('local');
    await install();
    expect(modes()).toEqual([['--offline']]);
    expect(npm.runs[0]).toContain(`--cache=${userCache()}`);
    expect(npm.trace.at(-1)).toMatch(/Nothing was downloaded/);
    expect(npm.trace.join('\n')).not.toMatch(/[Dd]ownload(ing|ed again)/);
  });

  for (const code of ['EINTEGRITY', 'ENOTCACHED']) {
    it(`downloads once, saying why, a copy the cache could not supply (${code})`, async () => {
      fill(userCache());
      npm.results.push({ code: 1, stderr: `npm error code ${code}\nnpm error the cached copy could not be used\n` });
      await install();
      expect(modes()).toEqual([['--offline'], ['--prefer-offline']]);
      const explained = npm.trace.indexOf('A saved copy of the website tools could not be used, so it is being downloaded again…');
      expect(explained).toBeGreaterThan(npm.trace.indexOf('npm --offline'));
      expect(explained).toBeLessThan(npm.trace.indexOf('npm --prefer-offline'));
      expect(existsSync(marker())).toBe(true);
    });
  }

  it('downloads the native tool an offline install left out without failing', async () => {
    expect(needed.map((p) => p.location)).toContain(binding);
    fill(userCache());
    npm.skip.push(binding);
    npm.results.push({ code: 0 });
    // The second run (the download) puts it in place, with npm's record of the first gone before it starts.
    const records: boolean[] = [];
    npm.atSpawn = (args) => {
      records.push(existsSync(join(project, 'node_modules', '.package-lock.json')));
      if (args.includes('--prefer-offline')) npm.skip.splice(0);
    };
    await install();
    expect(modes()).toEqual([['--offline'], ['--prefer-offline']]);
    expect(records).toEqual([false, false]);
    expect(existsSync(join(project, binding, 'package.json'))).toBe(true);
  });

  it('does not go online for a failure a download cannot fix', async () => {
    fill(userCache());
    npm.results.push({ code: 1, stderr: 'npm error code ENOSPC\nnpm error nospc no space left on device\n' });
    const error = await install().catch((e) => e);
    expect(error).not.toBeInstanceOf(ToolsDownloadError);
    expect(error.message).toMatch(/ENOSPC/);
    expect(modes()).toEqual([['--offline']]);
  });

  for (const code of ['ENOTFOUND', 'EIDLETIMEOUT', 'FETCH_ERROR']) {
    it(`reports a registry it could not reach as a failed download (${code})`, async () => {
      npm.results.push({ code: 1, stderr: `npm error code ${code}\nnpm error request to https://registry.npmjs.org/x failed\n` });
      const error = await install().catch((e) => e);
      expect(error).toBeInstanceOf(ToolsDownloadError);
      expect(error.code).toBe(code);
      expect(existsSync(marker())).toBe(false);
    });
  }

  it('reports a native tool the download could not fetch as a failed download, so Try again installs it later', async () => {
    npm.skip.push(binding);
    const error = await install().catch((e) => e);
    expect(error).toBeInstanceOf(ToolsDownloadError);
    expect(error.code).toBe('EMISSING');
    expect(error.message).toContain(binding.replace('node_modules/', ''));
    // No marker: the next preview start installs again.
    expect(existsSync(marker())).toBe(false);
  });

  it('leaves it to npm whether an optional package that is not a native tool is needed', async () => {
    const plain = needed.find((p) => !p.native)!;
    npm.skip.push(plain.location);
    await install();
    expect(existsSync(marker())).toBe(true);
  });

  it.runIf(process.platform === 'darwin')(
    'does not hold the tools up for macOS’s optional file watcher, which they work without',
    async () => {
      npm.skip.push('node_modules/fsevents');
      await install();
      expect(existsSync(marker())).toBe(true);
    }
  );

  it('leaves tools an install stopped part way through never marked as set up, even ones that were set up before (#1395)', async () => {
    await install();
    expect(await dependenciesReady(project)).toBe(true);
    // Installed again (the tools changed since, say), npm fails part way, leaving what it had installed.
    npm.results.push({ code: 1, stderr: 'npm error code ENOSPC\nnpm error nospc no space left on device\n' });
    await expect(install()).rejects.toThrow(/ENOSPC/);
    expect(existsSync(marker())).toBe(false);
    expect(await dependenciesReady(project)).toBe(false);
  });

  describe('tools found installed (#3435)', () => {
    /** npm's record that an install finished in the project, which npm writes as it ends. */
    const record = () => join(project, 'node_modules', '.package-lock.json');
    const commands = () => npm.runs.map((args) => args.filter((a) => a === 'ci' || a === 'install' || a.startsWith('--dry-run')));
    const inPlace = [
      ['ci', '--dry-run=true'],
      ['install', '--dry-run=false']
    ];
    let cached: string[] = [];
    /** A patch npm applies to svelte, as its record of the install would say, when set. */
    let patch: object | null = null;
    beforeEach(async () => {
      patch = null;
      const install0 = npm.install!;
      npm.install = (dir) => {
        install0(dir);
        if (!patch) return;
        const written = JSON.parse(readFileSync(join(dir, 'node_modules', '.package-lock.json'), 'utf8'));
        written.packages['node_modules/svelte'] = { ...written.packages['node_modules/svelte'], patched: patch };
        writeFileSync(join(dir, 'node_modules', '.package-lock.json'), JSON.stringify(written, null, 2));
      };
      cached = fill(userCache());
      // Set up from nothing, the record and the app's note of it in place.
      await install();
      expect(existsSync(record())).toBe(true);
      npm.runs.splice(0);
      npm.trace.splice(0);
    });

    it('are repaired in place when found without their marker: npm ci checks the lock, writing nothing, then npm install, never saving, changes what differs', async () => {
      // A cloud drive renamed the folder the marker was in (#3433).
      rmSync(marker());
      npm.atSpawn = () =>
        npm.trace.push(
          `record ${existsSync(record()) ? 'kept' : 'gone'}`,
          `svelte ${existsSync(join(project, 'node_modules', 'svelte')) ? 'kept' : 'gone'}`
        );
      await install();
      expect(commands()).toEqual(inPlace);
      // Installed as the lock says, it is left to npm, which keeps it.
      expect(npm.trace.filter((l) => l.startsWith('svelte'))).toEqual(['svelte kept', 'svelte kept']);
      const [check, repair] = npm.runs;
      expect(check).toEqual(expect.arrayContaining(['--offline', `--cache=${userCache()}`]));
      expect(repair).toEqual(
        expect.arrayContaining([
          '--save=false',
          '--package-lock=true',
          '--package-lock-only=false',
          '--offline',
          '--install-strategy=hoisted',
          `--os=${process.platform}`,
          `--cache=${userCache()}`
        ])
      );
      // Offline, as an install from nothing would be: the cache holds everything, so nothing is downloaded.
      expect(npm.trace.at(-1)).toMatch(/Nothing was downloaded/);
      // npm compares the packages themselves with the lock, not its record of them, which it writes again once done.
      expect(npm.trace.filter((l) => l.startsWith('record'))).toEqual(['record gone', 'record gone']);
      expect(existsSync(marker())).toBe(true);
    });

    it('are installed from nothing when npm patched a package the lock no longer patches, which npm’s comparison would keep', async () => {
      patch = { path: 'patches/svelte.patch', integrity: 'sha512-patched' };
      rmSync(marker());
      await install();
      patch = null;
      rmSync(marker());
      npm.runs.splice(0);
      await install();
      expect(commands()).toEqual([['ci', '--dry-run=false']]);
    });

    it('are repaired in place when set up for this lock but missing the tools the preview looks for', async () => {
      rmSync(join(project, 'node_modules', '@sveltejs', 'kit'), { recursive: true });
      expect(await dependenciesReady(project)).toBe(false);
      await install();
      expect(commands()).toEqual(inPlace);
      expect(await dependenciesReady(project)).toBe(true);
    });

    it('say a download may be needed, and download, when the cache lacks a package, which may be installed already', async () => {
      rmSync(marker());
      rmSync(cached[0]);
      await install();
      expect(commands()).toEqual(inPlace);
      expect(modes()).toEqual([['--offline'], ['--prefer-offline']]);
      // Said before the download, never that what is missing is being downloaded.
      expect(npm.trace).toContain('Setting up the website tools. Some may need to be downloaded…');
      expect(npm.trace.indexOf('Setting up the website tools. Some may need to be downloaded…')).toBeLessThan(
        npm.trace.indexOf('npm --prefer-offline')
      );
      expect(npm.trace.join('\n')).not.toMatch(/Downloading the website tools/);
    });

    it('are installed from nothing when npm has no record of an install finishing there', async () => {
      rmSync(marker());
      rmSync(record());
      await install();
      expect(commands()).toEqual([['ci', '--dry-run=false']]);
    });

    it('are installed from nothing when the app has no note of npm’s record, without looking for cloud-only files first', async () => {
      rmSync(marker());
      rmSync(join(project, 'node_modules', '.siteorigin-tools.json'));
      let looked = 0;
      setCloudFiles({
        cloudOnly: async () => (looked++, false),
        keepLocal: async () => false,
        marked: async () => null,
        cloudOnlyFiles: async () => [],
        download: async () => true
      });
      try {
        await install();
      } finally {
        setCloudFiles(null);
      }
      // Looking can take seconds on a slow drive, for an install from nothing either way.
      expect(looked).toBe(0);
      expect(commands()).toEqual([['ci', '--dry-run=false']]);
    });

    it('are installed from nothing when npm’s record changed since the app noted it (npm run in the project)', async () => {
      rmSync(marker());
      writeFileSync(record(), `${readFileSync(record(), 'utf8')}\n`);
      await install();
      expect(commands()).toEqual([['ci', '--dry-run=false']]);
    });

    it('are installed from nothing in a project of workspaces, whose own node_modules npm ci clears too', async () => {
      rmSync(marker());
      const pkg = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8'));
      writeFileSync(join(project, 'package.json'), JSON.stringify({ ...pkg, workspaces: ['packages/*'] }));
      await install();
      expect(commands()).toEqual([['ci', '--dry-run=false']]);
    });

    it('are left to npm ci, as before, when npm ci would not install the lock as it is', async () => {
      rmSync(marker());
      const refused = {
        code: 1,
        stderr:
          'npm error code EUSAGE\nnpm error `npm ci` can only install packages when your package.json and package-lock.json are in sync.\n'
      };
      npm.dryRuns.push(refused);
      npm.results.push(refused);
      const error = await install().catch((e) => e);
      expect(error.code).toBe('EUSAGE');
      expect(commands()).toEqual([
        ['ci', '--dry-run=true'],
        ['ci', '--dry-run=false']
      ]);
      expect(existsSync(marker())).toBe(false);
    });

    it('are left to npm ci when npm’s check of the lock could not finish for another reason', async () => {
      rmSync(marker());
      npm.dryRuns.push({ code: 1, stderr: 'npm error code ENOENT\n' });
      await install();
      expect(commands()).toEqual([
        ['ci', '--dry-run=true'],
        ['ci', '--dry-run=false']
      ]);
      expect(existsSync(marker())).toBe(true);
    });

    it('stop at a check of the lock that makes no progress, and never run npm again for as long (#3835)', async () => {
      rmSync(marker());
      const limits = { ...NPM_LIMITS };
      Object.assign(NPM_LIMITS, { stallMs: 50, graceMs: 10 });
      try {
        npm.hold = new Promise(() => undefined);
        const error = await install().catch((e) => e);
        expect(error.code).toBe(NPM_STALLED);
        expect(commands()).toEqual([['ci', '--dry-run=true']]);
        expect(existsSync(marker())).toBe(false);
      } finally {
        Object.assign(NPM_LIMITS, limits);
      }
    });

    it('are installed from nothing when a cloud drive left files of theirs in the cloud only', async () => {
      rmSync(marker());
      const asked: string[] = [];
      setCloudFiles({
        cloudOnly: async (dir) => (asked.push(dir), true),
        keepLocal: async () => false,
        marked: async () => null,
        cloudOnlyFiles: async () => [],
        download: async () => true
      });
      try {
        await install();
      } finally {
        setCloudFiles(null);
      }
      expect(asked[0]).toBe(join(project, 'node_modules'));
      expect(commands()).toEqual([['ci', '--dry-run=false']]);
    });

    it('stop while npm checks the lock when cancelled, running nothing more', async () => {
      rmSync(marker());
      const abort = new AbortController();
      let checking!: () => void;
      npm.hold = new Promise<void>((resolve) => (checking = resolve));
      const done = install(abort.signal);
      await vi.waitFor(() => expect(npm.runs).toHaveLength(1));
      abort.abort();
      checking();
      await expect(done).rejects.toThrow('Canceled');
      expect(commands()).toEqual([['ci', '--dry-run=true']]);
      expect(existsSync(marker())).toBe(false);
    });

    it('install nothing once the project stops being this app’s after npm checked the lock', async () => {
      rmSync(marker());
      let asked = 0;
      // Asked before each of the marker, the note and npm's record is removed, then again before npm installs (first as
      // the tools' folder is made ready).
      const done = prepareDependencies(
        project,
        () => undefined,
        undefined,
        async () => ++asked <= 3
      );
      await expect(done).rejects.toThrow('Canceled');
      expect(asked).toBe(4);
      expect(commands()).toEqual([['ci', '--dry-run=true']]);
    });

    it('are never found set up by npm’s record when a repair in place stops once npm has finished', async () => {
      rmSync(marker());
      let asked = 0;
      // Asked before each of three removals, before and after the tools' folder is made ready, right before npm installs,
      // then before the tools are marked: taken over there.
      const done = prepareDependencies(
        project,
        () => undefined,
        undefined,
        async () => ++asked <= 5
      );
      await expect(done).rejects.toThrow('Canceled');
      expect(commands()).toEqual(inPlace);
      // npm wrote its record as it ended, but the app never noted it: what an install in place leaves is not trusted.
      expect(existsSync(record())).toBe(true);
      expect(existsSync(marker())).toBe(false);
      expect(await dependenciesReady(project)).toBe(false);
    });

    it('remove nothing more of what marks the tools once the project stops being this app’s', async () => {
      const note = join(project, 'node_modules', '.siteorigin-tools.json');
      let asked = 0;
      // Taken over once the marker has gone: the note and npm's record are the new owner's to change.
      const done = prepareDependencies(
        project,
        () => undefined,
        undefined,
        async () => ++asked === 1
      );
      await expect(done).rejects.toThrow('Canceled');
      expect([existsSync(marker()), existsSync(note), existsSync(record())]).toEqual([false, true, true]);
      expect(npm.runs).toEqual([]);
    });
  });

  it('keeps a download that failed for another reason a plain failure', async () => {
    npm.results.push({ code: 1, stderr: 'npm error code ENOSPC\nnpm error nospc no space left on device\n' });
    const error = await install().catch((e) => e);
    expect(error).not.toBeInstanceOf(ToolsDownloadError);
    expect(error.message).toMatch(/ENOSPC/);
  });

  it('stops a download that makes no progress and reports it as a failed download, so Try again sets the tools up later (#3835)', async () => {
    const limits = { ...NPM_LIMITS };
    Object.assign(NPM_LIMITS, { stallMs: 50, graceMs: 10 });
    try {
      // npm hangs (a proxy that never answers, say), writing nothing, until it is stopped.
      npm.hold = new Promise(() => undefined);
      const error = await install().catch((e) => e);
      expect(error).toBeInstanceOf(ToolsDownloadError);
      expect(error.code).toBe(NPM_STALLED);
      expect(error.message).toMatch(/npm made no progress/);
      expect(modes()).toEqual([['--prefer-offline']]);
      expect(npm.runs[0]).toContain('--loglevel=http');
      expect(existsSync(marker())).toBe(false);
    } finally {
      Object.assign(NPM_LIMITS, limits);
    }
  });

  it('cannot promise anything without a lock, and says a download may happen', async () => {
    unlinkSync(join(project, 'package-lock.json'));
    expect(await starterTools(project)).toBe('unknown');
    await install();
    expect(modes()).toEqual([['--prefer-offline']]);
    expect(npm.runs[0]).toContain('install');
    expect(npm.runs[0]).toContain('--package-lock-only=false');
    expect(npm.trace[0]).toMatch(/may need to be downloaded/);
  });

  it('runs nothing when cancelled while it checks', async () => {
    const abort = new AbortController();
    const done = install(abort.signal);
    abort.abort();
    await expect(done).rejects.toThrow('Canceled');
    expect(npm.runs).toEqual([]);
  });
});

describe('tools whose record in .siteorigin/cache was lost (#3434)', () => {
  const cache = () => join(project, '.siteorigin', 'cache');
  const lockFile = () => join(project, 'package-lock.json');
  const editLock = (edit: (lock: { packages: Record<string, Record<string, unknown>> }) => void) => {
    const lock = JSON.parse(readFileSync(lockFile(), 'utf8'));
    edit(lock);
    writeFileSync(lockFile(), JSON.stringify(lock, null, 2));
  };

  for (const [what, lose] of [
    ['missing', () => rmSync(cache(), { recursive: true, force: true })],
    ['renamed by iCloud', () => renameSync(cache(), `${cache()} 2`)],
    ['emptied', () => rmSync(marker())],
    [
      'recreated',
      () => (
        rmSync(cache(), { recursive: true, force: true }),
        mkdirSync(cache(), { recursive: true }),
        writeFileSync(join(cache(), 'routes.json'), '{}')
      )
    ]
  ] as const) {
    it(`finds tools installed for the current lock set up, with nothing installed, when the cache is ${what}`, async () => {
      await install();
      const runs = npm.runs.length;
      lose();
      expect(existsSync(marker())).toBe(false);
      expect(await dependenciesReady(project)).toBe(true);
      expect(npm.runs).toHaveLength(runs);
    });
  }

  it('sets up again tools installed for a lock that has changed since', async () => {
    await install();
    rmSync(cache(), { recursive: true, force: true });
    editLock((lock) => {
      const svelte = lock.packages['node_modules/svelte'];
      lock.packages['node_modules/svelte'] = {
        ...svelte,
        version: '5.59.2',
        resolved: String(svelte.resolved).replace('5.59.1', '5.59.2'),
        integrity: 'sha512-changed'
      };
    });
    expect(await dependenciesReady(project)).toBe(false);
  });

  it('sets up again tools whose package the lock now names by another digest at the same version', async () => {
    await install();
    rmSync(cache(), { recursive: true, force: true });
    editLock((lock) => {
      lock.packages['node_modules/svelte'] = { ...lock.packages['node_modules/svelte'], integrity: 'sha512-changed' };
    });
    expect(await dependenciesReady(project)).toBe(false);
  });

  it('finds tools set up whose lock now fetches the same packages from another address (a registry mirror)', async () => {
    await install();
    rmSync(cache(), { recursive: true, force: true });
    editLock((lock) => {
      for (const entry of Object.values(lock.packages))
        if (typeof entry.resolved === 'string')
          entry.resolved = entry.resolved.replace('https://registry.npmjs.org/', 'https://mirror.example/npm/');
    });
    expect(await dependenciesReady(project)).toBe(true);
  });

  it('sets up again tools with a package in place at another version than npm installed', async () => {
    await install();
    rmSync(cache(), { recursive: true, force: true });
    writeFileSync(join(project, 'node_modules', 'svelte', 'package.json'), JSON.stringify({ version: '5.0.0' }));
    expect(await dependenciesReady(project)).toBe(false);
  });

  it('sets up again tools whose lock requires a package they lack', async () => {
    await install();
    rmSync(cache(), { recursive: true, force: true });
    editLock((lock) => {
      lock.packages['node_modules/zod'] = {
        version: '4.1.0',
        resolved: 'https://registry.npmjs.org/zod/-/zod-4.1.0.tgz',
        integrity: 'sha512-zod',
        dev: true,
        license: 'MIT'
      };
    });
    expect(await dependenciesReady(project)).toBe(false);
  });

  it('sets up again tools whose package.json names packages the lock does not', async () => {
    await install();
    rmSync(cache(), { recursive: true, force: true });
    writeFileSync(
      join(project, 'package.json'),
      readFileSync(join(project, 'package.json'), 'utf8').replace('"private": true', '"private": true, "dependencies": { "zod": "4.1.0" }')
    );
    expect(await dependenciesReady(project)).toBe(false);
  });

  it('sets up again tools with a package missing', async () => {
    await install();
    rmSync(cache(), { recursive: true, force: true });
    rmSync(join(project, 'node_modules', 'svelte'), { recursive: true, force: true });
    expect(await dependenciesReady(project)).toBe(false);
  });

  it('sets up again tools missing the native build tool this computer needs', async () => {
    expect(needed.map((p) => p.location)).toContain(binding);
    await install();
    rmSync(cache(), { recursive: true, force: true });
    rmSync(join(project, binding), { recursive: true, force: true });
    // Gone from npm's record too, as when npm could not fetch it and skipped it.
    const record = join(project, 'node_modules', '.package-lock.json');
    const hidden = JSON.parse(readFileSync(record, 'utf8'));
    delete hidden.packages[binding];
    writeFileSync(record, JSON.stringify(hidden));
    expect(await dependenciesReady(project)).toBe(false);
  });

  it('never tells tools behind a linked node_modules set up by the record, nor removes that record', async () => {
    await install();
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(elsewhere);
    renameSync(join(project, 'node_modules'), join(elsewhere, 'node_modules'));
    symlinkSync(join(elsewhere, 'node_modules'), join(project, 'node_modules'), 'junction');
    rmSync(cache(), { recursive: true, force: true });
    expect(await dependenciesReady(project)).toBe(false);
    await unmarkTools(project, async () => {});
    expect(existsSync(join(elsewhere, 'node_modules', '.package-lock.json'))).toBe(true);
  });

  it('never finds an install stopped part way set up, whatever happened to the cache (#1395)', async () => {
    await install();
    // Neither record is left by the time npm runs, which empties node_modules first, then installs some of the packages
    // (SvelteKit among them) before it fails.
    const atSpawn: Array<{ marker: boolean; record: boolean }> = [];
    npm.atSpawn = (args) => {
      // npm's check of the lock, before tools found installed are repaired in place, writes nothing.
      if (args.includes('--dry-run=true')) return;
      atSpawn.push({ marker: existsSync(marker()), record: existsSync(join(project, 'node_modules', '.package-lock.json')) });
      for (const entry of readdirSync(join(project, 'node_modules')))
        rmSync(join(project, 'node_modules', entry), { recursive: true, force: true });
      installer([...needed.slice(0, 5), needed.find((p) => p.location === 'node_modules/@sveltejs/kit')!], false)(project);
    };
    npm.results.push({ code: 1, stderr: 'npm error code ENOSPC\nnpm error nospc no space left on device\n' });
    await expect(install()).rejects.toThrow(/ENOSPC/);
    expect(atSpawn).toEqual([{ marker: false, record: false }]);
    expect(existsSync(join(project, 'node_modules', '@sveltejs', 'kit', 'package.json'))).toBe(true);
    rmSync(cache(), { recursive: true, force: true });
    expect(await dependenciesReady(project)).toBe(false);
  });
});

describe('tools a cloud drive left in the cloud only (macOS)', () => {
  useDrive();
  const modules = () => join(project, 'node_modules');
  const cache = () => join(project, '.siteorigin', 'cache');
  const readMarker = () => JSON.parse(readFileSync(marker(), 'utf8'));
  /** The tools' folder and the marker's, each marked once, as it was made. */
  const madeMarked = () => [
    { dir: modules(), entries: 0, again: false },
    { dir: cache(), entries: 0, again: false }
  ];

  it('marks the tools’ folder while it is empty, before npm writes into it, and never again (#3437)', async () => {
    const atNpm: Array<{ marked: boolean; entries: number }> = [];
    npm.atSpawn = () => atNpm.push({ marked: isMarked(modules()), entries: readdirSync(modules()).length });
    await install();
    expect(atNpm).toEqual([{ marked: true, entries: 0 }]);
    expect(drive.marks).toEqual(madeMarked());
    expect(readMarker().local).toBe(inode(modules()));
    // Set up again (a changed lock, a repair), they keep the folder and its mark, and nothing is marked again.
    await install();
    expect(drive.marks).toEqual(madeMarked());
    expect(isMarked(modules())).toBe(true);
    expect(readMarker().local).toBe(inode(modules()));
  });

  it('never marks tools there without the mark where they are: a drive let some go, the folder is made again, marked while empty (#3437)', async () => {
    // Installed outside the app, held by the drive, and some of it in the cloud only by now.
    mkdirSync(join(modules(), 'left-over'), { recursive: true });
    writeFileSync(join(modules(), 'left-over', 'package.json'), '{}');
    drive.evicted.add(modules());
    await install();
    expect(drive.marks).toEqual(madeMarked());
    expect(existsSync(join(modules(), 'left-over'))).toBe(false);
    for (const p of needed) expect(existsSync(join(project, p.location, 'package.json'))).toBe(true);
    expect(readMarker().local).toBe(inode(modules()));
  });

  it('leaves tools there without the mark, whole on this computer, to npm, which keeps them should it refuse the lock (#3437)', async () => {
    mkdirSync(join(modules(), 'left-over'), { recursive: true });
    await install();
    expect(npm.runs[0]).toContain('ci');
    // The stand-in npm does not empty the folder as `npm ci` does: what was there is still there, so it was never removed.
    expect(existsSync(join(modules(), 'left-over'))).toBe(true);
    expect(drive.marks.map((m) => m.dir)).toEqual([cache()]);
    expect(isMarked(modules())).toBe(false);
    expect(readMarker().local).toBeUndefined();
  });

  it('leaves tools there without the mark to an install without a lock, which adds to them, and marks nothing full', async () => {
    unlinkSync(join(project, 'package-lock.json'));
    mkdirSync(join(modules(), 'left-over'), { recursive: true });
    drive.evicted.add(modules());
    await install();
    expect(npm.runs[0]).toContain('install');
    expect(existsSync(join(modules(), 'left-over'))).toBe(true);
    expect(drive.marks.map((m) => m.dir)).toEqual([cache()]);
    expect(readMarker().local).toBeUndefined();
  });

  it('leaves tools whose mark cannot be read as they are, and records none', async () => {
    mkdirSync(join(modules(), 'left-over'), { recursive: true });
    drive.evicted.add(modules());
    drive.unreadable.add(modules());
    await install();
    expect(existsSync(join(modules(), 'left-over'))).toBe(true);
    expect(drive.marks.map((m) => m.dir)).toEqual([cache()]);
    expect(readMarker().local).toBeUndefined();
  });

  it('removes nothing when the install is called off while the tools are looked at', async () => {
    mkdirSync(join(modules(), 'left-over'), { recursive: true });
    drive.evicted.add(modules());
    let release!: () => void;
    drive.holdRead = new Promise<void>((r) => (release = r));
    const abort = new AbortController();
    const done = install(abort.signal);
    await vi.waitFor(() => expect(drive.holdRead).toBeNull());
    abort.abort();
    release();
    await expect(done).rejects.toThrow('Canceled');
    expect(existsSync(join(modules(), 'left-over'))).toBe(true);
    expect(npm.runs).toEqual([]);
  });

  it('sets up again tools that could not be marked whose files are now in the cloud only, marked from the start', async () => {
    // Set up where they could not be marked then (the stall a reopened project hit: the preview's start waited on a
    // download for every file it loaded).
    drive.refuses = true;
    await install();
    expect(readMarker().local).toBeUndefined();
    // Asked for as each folder was made, while it was empty, and never again once it was full.
    expect(drive.refused).toEqual(madeMarked().map(({ dir, entries }) => ({ dir, entries })));
    expect(await dependenciesReady(project)).toBe(true);
    // Never marked where they are, however often they are found set up.
    expect(await dependenciesReady(project)).toBe(true);
    expect(drive.looks).toBe(2);
    expect(isMarked(modules())).toBe(false);
    drive.evicted.add(modules());
    expect(await dependenciesReady(project)).toBe(false);
    // Set up again, in a folder marked never to be synced while it was empty, and they need no look after.
    drive.refuses = false;
    await install();
    // Only the tools' folder: the marker's was made the first time, when it could not be marked, and is left as it is.
    expect(drive.marks).toEqual([{ dir: modules(), entries: 0, again: false }]);
    expect(readMarker().local).toBe(inode(modules()));
    drive.looks = 0;
    expect(await dependenciesReady(project)).toBe(true);
    expect(drive.looks).toBe(0);
  });

  it("still looks for files in the cloud only in tools found set up by npm's record, with the marker lost (#3434)", async () => {
    await install();
    expect(readMarker().local).toBe(inode(modules()));
    rmSync(join(project, '.siteorigin', 'cache'), { recursive: true, force: true });
    drive.looks = 0;
    expect(await dependenciesReady(project)).toBe(true);
    expect(drive.looks).toBe(1);
    // Left in the cloud only since (the mark that kept them local lost with them, say): set up again, without reading
    // npm's record, which would download it.
    drive.carried.clear();
    drive.evicted.add(modules());
    const reads = vi.spyOn(fsp, 'readFile');
    expect(await dependenciesReady(project)).toBe(false);
    expect(reads.mock.calls.map(([path]) => String(path)).filter((path) => path.startsWith(modules()))).toEqual([]);
  });

  it('looks again at tools whose marked folder was made again in its place outside the app, and never marks the new one', async () => {
    await install();
    drive.looks = 0;
    expect(await dependenciesReady(project)).toBe(true);
    expect(drive.looks).toBe(0);
    // The author's own `rm -rf node_modules && npm install`: the package files and the marker are as they were. (The
    // old folder is kept under another name, so the new one cannot be given its inode.)
    renameSync(modules(), join(root, 'old-modules'));
    for (const p of needed) {
      mkdirSync(join(project, p.location), { recursive: true });
      writeFileSync(join(project, p.location, 'package.json'), '{}');
    }
    expect(await dependenciesReady(project)).toBe(true);
    expect(drive.looks).toBe(1);
    drive.evicted.add(modules());
    expect(await dependenciesReady(project)).toBe(false);
    expect(drive.marks).toEqual(madeMarked());
    expect(isMarked(modules())).toBe(false);
  });

  it('makes a folder marked while it is empty, and never marks one already there, full or not (#3437)', async () => {
    await makeLocalFolder(project, '.siteorigin/cache');
    expect(drive.marks).toEqual([{ dir: cache(), entries: 0, again: false }]);
    writeFileSync(join(cache(), 'deps.json'), '{}');
    await makeLocalFolder(project, '.siteorigin/cache');
    // Made by the author's own tools, and synced by now: left as they are.
    for (const d of ['.svelte-kit', 'build']) {
      mkdirSync(join(project, d, 'output'), { recursive: true });
      await makeLocalFolder(project, d);
    }
    mkdirSync(join(project, 'node_modules'));
    await makeLocalFolder(project, 'node_modules');
    expect(drive.marks).toHaveLength(1);
    for (const d of ['.svelte-kit', 'build', 'node_modules']) expect(isMarked(join(project, d))).toBe(false);
  });

  it('marks nothing reached through a link, nor a file where the folder goes', async () => {
    const outside = join(root, 'outside');
    mkdirSync(outside);
    symlinkSync(outside, join(project, '.siteorigin'), 'junction');
    await makeLocalFolder(project, '.siteorigin/cache');
    expect(existsSync(join(outside, 'cache'))).toBe(true);
    expect(await markMadeFolder(project, '.siteorigin/cache')).toBe(false);
    writeFileSync(join(project, '.svelte-kit'), 'a file, not a folder');
    await makeLocalFolder(project, '.svelte-kit');
    expect(drive.marks).toEqual([]);
  });

  it.runIf(process.platform === 'darwin')(
    'marks a folder with the attribute macOS leaves unsynced, reads it back, and finds no file in the cloud only in a local one',
    async () => {
      const dir = join(root, 'node_modules');
      mkdirSync(join(dir, 'vite'), { recursive: true });
      writeFileSync(join(dir, 'vite', 'package.json'), '{}');
      expect(await darwinCloudFiles.cloudOnly(dir)).toBe(false);
      const other = join(root, '.svelte-kit');
      mkdirSync(other);
      expect(await darwinCloudFiles.marked(dir)).toBe(false);
      expect(await darwinCloudFiles.keepLocal(dir, other)).toBe(true);
      const { execFileSync } = await import('node:child_process');
      for (const d of [dir, other]) {
        expect(execFileSync('/usr/bin/xattr', ['-p', SYNC_IGNORE_ATTRIBUTE, d], { encoding: 'utf8' }).trim()).toBe('1');
        expect(await darwinCloudFiles.marked(d)).toBe(true);
      }
      // A link is read as itself, never as what it points at; what is not there cannot be told.
      symlinkSync(dir, join(root, 'linked'));
      expect(await darwinCloudFiles.marked(join(root, 'linked'))).toBe(false);
      expect(await darwinCloudFiles.marked(join(root, 'missing'))).toBeNull();
    }
  );
});

describe('a packaged build, with the starter’s tools shipped installed (#3828)', () => {
  let resources = '';
  const store = () => join(env.userData, 'website-tools');
  const entries = () => (existsSync(join(store(), 'entries')) ? readdirSync(join(store(), 'entries')) : []);
  const shippedTree = () => join(resources, 'starter-toolchain');
  const kit = (dir: string) => realpathSync(join(dir, 'node_modules', '@sveltejs', 'kit'));
  const read = (dir: string) => ({
    'package.json': readFileSync(join(dir, 'package.json'), 'utf8'),
    'package-lock.json': readFileSync(join(dir, 'package-lock.json'), 'utf8')
  });
  const owner = { mayWrite: async () => true, whileOwner: async (fn: () => Promise<unknown>) => (await fn(), true) };
  const note = (entry: string) => JSON.parse(readFileSync(join(entry, 'node_modules', '.siteorigin-tools.json'), 'utf8'));
  const version = (dir: string, name: string) => JSON.parse(readFileSync(join(dir, 'node_modules', name, 'package.json'), 'utf8')).version;
  const edit = (
    dir: string,
    change: (pkg: Record<string, Record<string, string>>, lock: { packages: Record<string, Record<string, unknown>> }) => void
  ) => {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const lock = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8'));
    change(pkg, lock);
    writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, 2));
    writeFileSync(join(dir, 'package-lock.json'), JSON.stringify(lock, null, 2));
  };
  /** The author added a package npm installs as it does the rest: a lock other than the shipped starter's. */
  const zod = { location: 'node_modules/zod', integrity: 'sha512-zod' };
  const addZod = (dir: string) =>
    edit(dir, (pkg, lock) => {
      pkg.dependencies = { ...pkg.dependencies, zod: '4.0.0' };
      lock.packages[''].dependencies = { ...(lock.packages[''].dependencies as Record<string, string>), zod: '4.0.0' };
      lock.packages['node_modules/zod'] = {
        version: '4.0.0',
        resolved: 'https://registry.npmjs.org/zod/-/zod-4.0.0.tgz',
        integrity: zod.integrity
      };
    });
  /** A later starter: another Vite. */
  const nextVite = '99.0.0';
  const bumpVite = (dir: string) =>
    edit(dir, (pkg, lock) => {
      pkg.devDependencies.vite = nextVite;
      (lock.packages[''].devDependencies as Record<string, string>).vite = nextVite;
      lock.packages['node_modules/vite'] = {
        ...lock.packages['node_modules/vite'],
        version: nextVite,
        resolved: `https://registry.npmjs.org/vite/-/vite-${nextVite}.tgz`,
        integrity: 'sha512-next-vite'
      };
    });
  /** A project made from the starter as Create makes one: its package files named after it, written with tabs. */
  const made = (name: string, change?: (dir: string) => void) => {
    const dir = join(root, name);
    mkdirSync(dir);
    for (const f of ['package.json', 'package-lock.json']) copyFileSync(join(starter, f), join(dir, f));
    change?.(dir);
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const lock = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8'));
    pkg.name = lock.name = lock.packages[''].name = name;
    writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, '\t') + '\n');
    writeFileSync(join(dir, 'package-lock.json'), JSON.stringify(lock, null, '\t') + '\n');
    return dir;
  };
  /** The commands the fixture's tools declare: Vite's, and SvelteKit's. */
  const commands = [
    { location: 'node_modules/vite', name: 'vite', file: join('bin', 'vite.js') },
    { location: 'node_modules/@sveltejs/kit', name: 'svelte-kit', file: 'svelte-kit.js' }
  ];
  /**
   * The tools a packaged app ships (build/starter-toolchain.cjs): the starter's package files (`change`d, for an app
   * with another starter) installed for this computer, each native binding with its native file, and the commands
   * declared, not linked (`--no-bin-links`), their scripts not executable.
   */
  const ship = (change?: (dir: string) => void, packages = needed) => {
    const tree = shippedTree();
    rmSync(tree, { recursive: true, force: true });
    mkdirSync(tree, { recursive: true });
    for (const f of ['package.json', 'package-lock.json']) copyFileSync(join(starter, f), join(tree, f));
    change?.(tree);
    installer(packages)(tree);
    const record = JSON.parse(readFileSync(join(tree, 'node_modules', '.package-lock.json'), 'utf8'));
    for (const [at, entry] of Object.entries(record.packages as Record<string, { os?: unknown; cpu?: unknown; libc?: unknown }>))
      if ((entry.os || entry.cpu || entry.libc) && !readdirSync(join(tree, at)).some((n) => n.endsWith('.node')))
        writeFileSync(join(tree, at, 'binding.node'), 'native code');
    for (const c of commands) {
      const at = join(tree, c.location);
      writeFileSync(
        join(at, 'package.json'),
        JSON.stringify({
          name: c.location.slice('node_modules/'.length),
          version: record.packages[c.location].version,
          bin: { [c.name]: c.file.split(sep).join('/') }
        })
      );
      mkdirSync(dirname(join(at, c.file)), { recursive: true });
      writeFileSync(join(at, c.file), '#!/usr/bin/env node\n', { mode: 0o644 });
    }
    expect(existsSync(join(tree, 'node_modules', '.bin'))).toBe(false);
    return tree;
  };
  /** A launch of the app: the store kept in the app's data folder, the shipped tools looked at anew. */
  const launch = () => setToolsStore(store());
  /** The folders each check of what the tools need was asked about. */
  let checks: string[] = [];
  let realCp: typeof fsp.cp;
  const spyCp = () => vi.spyOn(fsp, 'cp');
  let cp: ReturnType<typeof spyCp>;
  /** How many times the shipped tools were copied. */
  const copies = () => cp.mock.calls.filter(([from]) => String(from).startsWith(shippedTree())).length;
  beforeEach(() => {
    env.packaged = true;
    resources = join(root, 'Resources');
    mkdirSync(resources);
    symlinkSync(npmDir, join(resources, 'npm'), process.platform === 'win32' ? 'junction' : 'dir');
    Object.defineProperty(process, 'resourcesPath', { value: resources, configurable: true });
    checks = [];
    setToolsCheck(async (req) => {
      checks.push(req.dir);
      const packages = await lockedPackages(req.npmDir, req.dir, {}, req.cache);
      return { ...cacheCoverage(packages, req.caches), packages };
    });
    realCp = fsp.cp.bind(fsp);
    cp = spyCp();
    ship();
    launch();
  });
  afterEach(() => {
    setToolsStore(null);
    setToolsCheck(null);
    Object.defineProperty(process, 'resourcesPath', { value: undefined, configurable: true });
  });

  it('counts the shipped tools before Create, and sets a first project up from them with no npm, no check and nothing downloaded', async () => {
    // A fresh profile: no npm cache, no store.
    expect(existsSync(userCache())).toBe(false);
    expect(await starterTools(starter)).toBe('local');
    const dir = made('harbour-cafe');
    const lines: string[] = [];
    const staged = stageDependencies(dir, read(dir));
    await staged.adopt((l) => lines.push(l), owner);
    expect(npm.runs).toEqual([]);
    expect(checks).toEqual([]);
    expect(copies()).toBe(1);
    expect(lines).toContain('Set up the website tools shipped with the app. Nothing was downloaded.');
    expect(await dependenciesReady(dir)).toBe(true);
    const [key] = entries();
    expect(entries()).toHaveLength(1);
    const entry = join(store(), 'entries', key);
    expect(toolsLocation(dir)).toMatchObject({ root: entry, placement: 'external' });
    // The store's own copy, never the app's files, which an update replaces.
    expect(kit(dir).startsWith(realpathSync(entry))).toBe(true);
    expect(note(entry)).toMatchObject({ shipped: true });
    // Each command linked as npm links it, for the project's own scripts; the app's own files left as they were.
    const bin = join(entry, 'node_modules', '.bin');
    for (const c of commands) {
      if (process.platform === 'win32')
        expect(readFileSync(join(bin, `${c.name}.cmd`), 'utf8')).toContain(join(c.location.slice('node_modules/'.length), c.file));
      else {
        expect(readlinkSync(join(bin, c.name))).toBe(join('..', c.location.slice('node_modules/'.length), c.file));
        expect(statSync(join(entry, c.location, c.file)).mode & 0o111).not.toBe(0);
        expect(statSync(join(shippedTree(), c.location, c.file)).mode & 0o111).toBe(0);
      }
    }
    expect(existsSync(join(shippedTree(), 'node_modules', '.bin'))).toBe(false);
    // Project health reads the versions the shipped tools have.
    const { listPackages } = await import('../../src/main/runtime/packages');
    const lock = JSON.parse(readFileSync(join(starter, 'package-lock.json'), 'utf8'));
    const listed = await listPackages(dir, readFileSync(join(dir, 'package.json'), 'utf8'));
    expect(listed.length).toBeGreaterThan(0);
    for (const p of listed) expect(p.installed).toBe(lock.packages[`node_modules/${p.name}`].version);
    // Natives are loaded once, for the project whose creation set them up, only on macOS.
    expect(npm.warmers.length).toBe(process.platform === 'darwin' ? 1 : 0);
    // A second project, and the next launch, find the entry there: nothing is copied again.
    const second = made('river-books');
    await prepareDependencies(second, () => undefined);
    expect(kit(second)).toBe(kit(dir));
    launch();
    expect(await dependenciesReady(dir)).toBe(true);
    expect(await dependenciesReady(second)).toBe(true);
    expect(npm.runs).toEqual([]);
    expect(checks).toEqual([]);
    expect(copies()).toBe(1);
  });

  it('sets a project opened with the starter’s lock up from the shipped tools, and a read-only one without writing into it', async () => {
    const dir = made('harbour-cafe');
    expect(await dependenciesReady(dir)).toBe(false);
    await prepareDependencies(dir, () => undefined);
    expect(npm.runs).toEqual([]);
    expect(await dependenciesReady(dir)).toBe(true);
    // Another profile, read-only: the store's entry is set up for a private copy, and the project gets nothing.
    env.userData = join(root, 'other-profile');
    mkdirSync(env.userData);
    launch();
    const readOnly = made('river-books');
    const files = read(readOnly);
    expect(await prepareSharedTools(readOnly, () => undefined)).toBe(true);
    expect(npm.runs).toEqual([]);
    expect(checks).toEqual([]);
    expect(readdirSync(readOnly).sort()).toEqual(['package-lock.json', 'package.json']);
    expect(read(readOnly)).toEqual(files);
    expect(await dependenciesReady(readOnly, { copy: true })).toBe(true);
    expect(entries()).toHaveLength(1);
    expect(note(join(store(), 'entries', entries()[0]))).toMatchObject({ shipped: true });
  });

  it('installs a lock other than the shipped starter’s with the shipped npm, as before, copying nothing', async () => {
    const dir = made('harbour-cafe', addZod);
    npm.install = installer([...needed, zod]);
    expect(await starterTools(dir)).toBe('download');
    await prepareDependencies(dir, () => undefined);
    expect(npm.runs).toHaveLength(1);
    expect(copies()).toBe(0);
    // The system's certificate authorities for Node (a packaged app ignores NODE_EXTRA_CA_CERTS), then the shipped npm.
    expect(npm.runs[0].slice(0, 2)).toEqual(['--use-system-ca', join(resources, 'npm', 'bin', 'npm-cli.js')]);
    expect(npm.runs[0]).toContain(`--cache=${userCache()}`);
    expect(note(join(store(), 'entries', entries()[0])).shipped).toBeUndefined();
    expect(await dependenciesReady(dir)).toBe(true);
  });

  it('leaves shipped tools that are not a whole install for this computer to npm, copying nothing', async () => {
    const binding = needed.find((p) => p.native)!;
    const unrecord = (location: string) => {
      const path = join(shippedTree(), 'node_modules', '.package-lock.json');
      const record = JSON.parse(readFileSync(path, 'utf8'));
      delete record.packages[location];
      writeFileSync(path, JSON.stringify(record, null, 2));
    };
    const spoils = [
      // A binding whose native file is gone, its manifest still there.
      () => rmSync(join(shippedTree(), binding.location, 'binding.node')),
      // No record of the install (a universal Mac app's).
      () => rmSync(join(shippedTree(), 'node_modules', '.package-lock.json')),
      // Made for another computer: this one's binding not installed at all.
      () => (rmSync(join(shippedTree(), binding.location), { recursive: true }), unrecord(binding.location))
    ];
    for (const [i, spoil] of spoils.entries()) {
      ship();
      spoil();
      env.userData = join(root, `profile-${i}`);
      mkdirSync(env.userData);
      launch();
      npm.runs.splice(0);
      // A fresh profile, its cache empty: the tools would be downloaded.
      expect(await starterTools(starter)).toBe('download');
      fill(userCache());
      const dir = made(`site-${i}`);
      await prepareDependencies(dir, () => undefined);
      expect(npm.runs).toHaveLength(1);
      expect(copies()).toBe(0);
      expect(note(join(store(), 'entries', entries()[0])).shipped).toBeUndefined();
    }
  });

  it('removes what a copy that failed part way left before npm installs in a clean folder', async () => {
    cp.mockImplementationOnce(async (_from, to) => {
      mkdirSync(join(String(to), 'vite'), { recursive: true });
      writeFileSync(join(String(to), 'vite', 'part.js'), 'part');
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
    });
    // What npm finds in the folder it installs into: nothing the copy left (setup makes it, empty, before npm runs).
    const atSpawn: string[][] = [];
    npm.atSpawn = () =>
      atSpawn.push(existsSync(join(npm.cwds.at(-1)!, 'node_modules')) ? readdirSync(join(npm.cwds.at(-1)!, 'node_modules')) : []);
    const dir = made('harbour-cafe');
    await prepareDependencies(dir, () => undefined);
    expect(atSpawn).toEqual([[]]);
    expect(npm.runs).toHaveLength(1);
    expect(await dependenciesReady(dir)).toBe(true);
    expect(note(join(store(), 'entries', entries()[0])).shipped).toBeUndefined();
  });

  it('never publishes a copy that is not a whole install of its lock: npm installs in a clean folder instead', async () => {
    // The copy ends, but Svelte (a package with no command, so its linking never looks at it) did not come through whole.
    cp.mockImplementationOnce(async (...args: Parameters<typeof fsp.cp>) => {
      await realCp(...args);
      rmSync(join(String(args[1]), 'svelte', 'package.json'));
    });
    // What npm finds in the folder it installs into: nothing the copy left (setup makes it, empty, before npm runs).
    const atSpawn: string[][] = [];
    npm.atSpawn = () =>
      atSpawn.push(existsSync(join(npm.cwds.at(-1)!, 'node_modules')) ? readdirSync(join(npm.cwds.at(-1)!, 'node_modules')) : []);
    const dir = made('harbour-cafe');
    await prepareDependencies(dir, () => undefined);
    expect(atSpawn).toEqual([[]]);
    expect(npm.runs).toHaveLength(1);
    expect(await dependenciesReady(dir)).toBe(true);
    expect(note(join(store(), 'entries', entries()[0])).shipped).toBeUndefined();
  });

  it('stops a copy part way when the new project is discarded, publishes nothing, and sets the next up whole', async () => {
    let release: () => void = () => undefined;
    const copying = new Promise<void>((resolve) => (release = resolve));
    let began: () => void = () => undefined;
    const started = new Promise<void>((resolve) => (began = resolve));
    let filtered = 0;
    let stopped = false;
    // The real copy, held at its third file until the project is discarded.
    cp.mockImplementationOnce(async (from, to, opts) =>
      realCp(from, to, {
        ...opts,
        filter: async (src, dest) => {
          if (++filtered === 3) {
            began();
            await copying;
          }
          try {
            return await opts!.filter!(src, dest);
          } catch (e) {
            stopped = true;
            throw e;
          }
        }
      })
    );
    const dir = made('harbour-cafe');
    const staged = stageDependencies(dir, read(dir));
    await started;
    const discarding = staged.discard();
    release();
    await discarding;
    await vi.waitFor(() => expect(existsSync(join(store(), 'staging')) ? readdirSync(join(store(), 'staging')) : []).toEqual([]));
    // Stopped at the next file, never copied on to the end.
    expect(stopped).toBe(true);
    expect(filtered).toBe(3);
    expect(entries()).toEqual([]);
    expect(npm.runs).toEqual([]);
    const again = stageDependencies(dir, read(dir));
    await again.adopt(() => undefined, owner);
    expect(npm.runs).toEqual([]);
    expect(await dependenciesReady(dir)).toBe(true);
    expect(note(join(store(), 'entries', entries()[0]))).toMatchObject({ shipped: true });
  });

  it('after an update that ships another lock, keeps an existing project on its entry and sets new ones up from the new tools', async () => {
    const oldVite = JSON.parse(readFileSync(join(starter, 'package-lock.json'), 'utf8')).packages['node_modules/vite'].version;
    const before = made('harbour-cafe');
    await prepareDependencies(before, () => undefined);
    const [old] = entries();
    // The update: the app's tools are those of a later starter, another Vite among them, the old ones gone with the old app.
    const later = (dir: string) => (addZod(dir), bumpVite(dir));
    ship(later, [...needed, zod]);
    launch();
    expect(await dependenciesReady(before)).toBe(true);
    expect(kit(before).startsWith(realpathSync(join(store(), 'entries', old)))).toBe(true);
    const after = made('river-books', later);
    const staged = stageDependencies(after, read(after));
    await staged.adopt(() => undefined, owner);
    expect(npm.runs).toEqual([]);
    expect(entries()).toHaveLength(2);
    const fresh = entries().find((k) => k !== old)!;
    expect(toolsLocation(after).root).toBe(join(store(), 'entries', fresh));
    expect(note(join(store(), 'entries', fresh))).toMatchObject({ shipped: true });
    expect(existsSync(join(after, 'node_modules', 'zod', 'package.json'))).toBe(true);
    // Each project's Vite is its own lock's, in Project health too.
    expect(version(before, 'vite')).toBe(oldVite);
    expect(version(after, 'vite')).toBe(nextVite);
    const { listPackages } = await import('../../src/main/runtime/packages');
    expect((await listPackages(before, readFileSync(join(before, 'package.json'), 'utf8'))).find((p) => p.name === 'vite')?.installed).toBe(
      oldVite
    );
    expect((await listPackages(after, readFileSync(join(after, 'package.json'), 'utf8'))).find((p) => p.name === 'vite')?.installed).toBe(
      nextVite
    );
  });

  describe('set up while New project is open (#4393)', () => {
    const staging = () => (existsSync(join(store(), 'staging')) ? readdirSync(join(store(), 'staging')) : []);
    /** Until `check` passes: the real copy of the shipped tools takes seconds on a busy machine. */
    const until = (check: () => void) => vi.waitFor(check, { timeout: 15_000 });
    /** The real copy of the shipped tools, held at its third file until released. */
    const holdCopy = () => {
      let release: () => void = () => undefined;
      const copying = new Promise<void>((resolve) => (release = resolve));
      let began: () => void = () => undefined;
      const started = new Promise<void>((resolve) => (began = resolve));
      let filtered = 0;
      cp.mockImplementationOnce(async (from, to, opts) =>
        realCp(from, to, {
          ...opts,
          filter: async (src, dest) => {
            if (++filtered === 3) {
              began();
              await copying;
            }
            return opts!.filter!(src, dest);
          }
        })
      );
      return { started, release: () => release() };
    };
    /** A copy of the shipped tools that fails part way, as a full disk fails it. */
    const failedCopy = async (_from: unknown, to: unknown) => {
      mkdirSync(join(String(to), 'vite'), { recursive: true });
      writeFileSync(join(String(to), 'vite', 'part.js'), 'part');
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
    };
    // Nothing of a seed runs on into the next test, nor into the folder removed after this one.
    afterEach(async () => {
      await endToolsSeeds(5000);
      resumeToolsSeeds();
    });

    it('answers at once while it copies the shipped tools, and a Create pressed meanwhile joins that copy', async () => {
      const copy = holdCopy();
      const hold = new AbortController();
      // Answered while the copy is still held: the form never waits for it.
      expect(await starterTools(starter, hold.signal)).toBe('local');
      await copy.started;
      expect(entries()).toEqual([]);
      expect(toolsSeeding()).toBe(true);
      const dir = made('harbour-cafe');
      expect(seedUnderWay(read(dir))).toBe(true);
      const staged = stageDependencies(dir, read(dir));
      // The form closes as the editor opens: the copy goes on for the Create waiting on it.
      hold.abort();
      expect(seedUnderWay(read(dir))).toBe(true);
      const lines: string[] = [];
      const adopting = staged.adopt((l) => lines.push(l), owner);
      copy.release();
      await adopting;
      expect(copies()).toBe(1);
      expect(npm.runs).toEqual([]);
      expect(checks).toEqual([]);
      expect(lines).toContain('Set up the website tools shipped with the app. Nothing was downloaded.');
      expect(await dependenciesReady(dir)).toBe(true);
      expect(entries()).toHaveLength(1);
      expect(note(join(store(), 'entries', entries()[0]))).toMatchObject({ shipped: true });
      // Its native modules loaded once, as the entry went in place, only on macOS.
      expect(npm.warmers.length).toBe(process.platform === 'darwin' ? 1 : 0);
      expect(toolsSeeding()).toBe(false);
      expect(staging()).toEqual([]);
    });

    it('leaves a Create after it has finished nothing to copy or load, its commands linked as npm links them', async () => {
      expect(await starterTools(starter, new AbortController().signal)).toBe('local');
      await until(() => expect(entries()).toHaveLength(1));
      await until(() => expect(toolsSeeding()).toBe(false));
      const entry = join(store(), 'entries', entries()[0]);
      const bin = readdirSync(join(entry, 'node_modules', '.bin'));
      for (const c of commands) expect(bin).toContain(process.platform === 'win32' ? `${c.name}.cmd` : c.name);
      expect(npm.warmers.length).toBe(process.platform === 'darwin' ? 1 : 0);
      const dir = made('harbour-cafe');
      expect(seedUnderWay(read(dir))).toBe(false);
      await stageDependencies(dir, read(dir)).adopt(() => undefined, owner);
      expect(copies()).toBe(1);
      expect(npm.runs).toEqual([]);
      expect(npm.warmers.length).toBe(process.platform === 'darwin' ? 1 : 0);
      expect(await dependenciesReady(dir)).toBe(true);
      expect(toolsLocation(dir).root).toBe(entry);
      // Opened again: the entry is there, and nothing is copied.
      expect(await starterTools(starter, new AbortController().signal)).toBe('local');
      expect(toolsSeeding()).toBe(false);
      expect(copies()).toBe(1);
    });

    it('stops a copy no Create joined as the form closes, removes what it staged, and starts anew next time', async () => {
      const copy = holdCopy();
      const hold = new AbortController();
      expect(await starterTools(starter, hold.signal)).toBe('local');
      await copy.started;
      hold.abort();
      copy.release();
      await until(() => expect(toolsSeeding()).toBe(false));
      expect(staging()).toEqual([]);
      expect(entries()).toEqual([]);
      expect(npm.runs).toEqual([]);
      expect(npm.warmers).toEqual([]);
      expect(await starterTools(starter, new AbortController().signal)).toBe('local');
      await until(() => expect(entries()).toHaveLength(1));
      expect(copies()).toBe(2);
      expect(npm.runs).toEqual([]);
    });

    it('never falls back to npm ahead of Create, whether the shipped tools are missing, not whole here, or fail to copy', async () => {
      // A development build ships none.
      env.packaged = false;
      launch();
      expect(await starterTools(starter, new AbortController().signal)).toBe('download');
      // A universal Mac app's carry no record of their install.
      env.packaged = true;
      rmSync(join(shippedTree(), 'node_modules', '.package-lock.json'));
      launch();
      expect(await starterTools(starter, new AbortController().signal)).toBe('download');
      expect(toolsSeeding()).toBe(false);
      expect(copies()).toBe(0);
      // Whole, but the copy fails: the seed stops there, and leaves nothing.
      ship();
      launch();
      checks.splice(0);
      cp.mockImplementationOnce(failedCopy);
      expect(await starterTools(starter, new AbortController().signal)).toBe('local');
      await until(() => expect(toolsSeeding()).toBe(false));
      expect(copies()).toBe(1);
      expect(staging()).toEqual([]);
      expect(entries()).toEqual([]);
      expect(npm.runs).toEqual([]);
      expect(checks).toEqual([]);
      // Not tried again ahead of Create, which sets the tools up as it always has: from the shipped tools here.
      expect(await starterTools(starter, new AbortController().signal)).toBe('local');
      expect(toolsSeeding()).toBe(false);
      expect(copies()).toBe(1);
      const dir = made('harbour-cafe');
      await prepareDependencies(dir, () => undefined);
      expect(copies()).toBe(2);
      expect(npm.runs).toEqual([]);
      expect(await dependenciesReady(dir)).toBe(true);
    });

    it('sets a Create that joined a copy that failed up as before, with npm once its own copy fails too', async () => {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let began: () => void = () => undefined;
      const started = new Promise<void>((resolve) => (began = resolve));
      cp.mockImplementationOnce(async (from, to) => {
        began();
        await gate;
        return failedCopy(from, to);
      }).mockImplementationOnce(failedCopy);
      const hold = new AbortController();
      expect(await starterTools(starter, hold.signal)).toBe('local');
      await started;
      const dir = made('harbour-cafe');
      const staged = stageDependencies(dir, read(dir));
      hold.abort();
      // Joined: the form's going left the copy to the Create.
      expect(seedUnderWay(read(dir))).toBe(true);
      const adopting = staged.adopt(() => undefined, owner);
      release();
      await adopting;
      // The seed's copy, then the Create's own, then npm, for the Create alone.
      expect(copies()).toBe(2);
      expect(npm.runs).toHaveLength(1);
      expect(await dependenciesReady(dir)).toBe(true);
      expect(note(join(store(), 'entries', entries()[0])).shipped).toBeUndefined();
      expect(staging()).toEqual([]);
    });

    it('stops a copy under way as the app quits with no project open, removes what it staged, and starts none after', async () => {
      const copy = holdCopy();
      expect(await starterTools(starter, new AbortController().signal)).toBe('local');
      await copy.started;
      const ending = endToolsSeeds(5000);
      copy.release();
      await ending;
      expect(toolsSeeding()).toBe(false);
      expect(staging()).toEqual([]);
      expect(entries()).toEqual([]);
      expect(npm.runs).toEqual([]);
      expect(npm.warmers).toEqual([]);
      // None starts while the app quits; a quit that did not go ahead after all lets them start again.
      expect(await starterTools(starter, new AbortController().signal)).toBe('local');
      expect(toolsSeeding()).toBe(false);
      expect(copies()).toBe(1);
      resumeToolsSeeds();
      expect(await starterTools(starter, new AbortController().signal)).toBe('local');
      await until(() => expect(entries()).toHaveLength(1));
      expect(copies()).toBe(2);
    });
  });
});

describe('a new project’s tools, installed beside it while it is made', () => {
  const platform = process.platform;
  const stages = () => join(env.userData, 'tools-staging');
  const left = () => (existsSync(stages()) ? readdirSync(stages()) : []);
  /** The project's checks of its lock, as its session makes them: `mine` says whether this app still owns it. */
  const owner = (mine: () => boolean = () => true) => {
    const o = {
      claims: 0,
      mayWrite: async () => mine(),
      whileOwner: async (fn: () => Promise<unknown>) => {
        o.claims++;
        if (!mine()) return false;
        await fn();
        return true;
      }
    };
    return o;
  };
  /** The package files as the app wrote them into the project. */
  const written = () => ({
    'package.json': readFileSync(join(project, 'package.json'), 'utf8'),
    'package-lock.json': readFileSync(join(project, 'package-lock.json'), 'utf8')
  });
  const stage = (signal?: AbortSignal) => stageDependencies(project, written(), signal);
  const lockHash = () =>
    createHash('sha256')
      .update(readFileSync(join(project, 'package-lock.json'), 'utf8') + readFileSync(join(project, 'package.json'), 'utf8'))
      .digest('hex');
  /** Until npm has run in the stage, and the stage holds what it installed. */
  const installed = () =>
    vi.waitFor(() => expect(npm.runs.length > 0 && existsSync(join(npm.cwds[0], needed[0].location, 'package.json'))).toBe(true));
  beforeEach(() => fill(userCache()));

  it('runs npm outside the project, in a folder of its name, and moves what it installed in, marked set up, once adopted', async () => {
    const before = written();
    const staged = stage();
    await installed();
    expect(npm.cwds[0]).not.toBe(project);
    expect(npm.cwds[0].startsWith(stages())).toBe(true);
    expect(basename(npm.cwds[0])).toBe(basename(project));
    // npm installs from the package files the app wrote, not from what the project folder holds by then.
    expect(readFileSync(join(npm.cwds[0], 'package-lock.json'), 'utf8')).toBe(before['package-lock.json']);
    // Nothing is in the project until it is adopted, when the project is this app's for certain.
    expect(readdirSync(project).sort()).toEqual(['package-lock.json', 'package.json']);
    expect(await dependenciesReady(project)).toBe(false);
    const lines: string[] = [];
    const mine = owner();
    await staged.adopt((l) => lines.push(l), mine);
    for (const p of needed) expect(existsSync(join(project, p.location, 'package.json'))).toBe(true);
    expect(JSON.parse(readFileSync(marker(), 'utf8')).lockHash).toBe(lockHash());
    expect(await dependenciesReady(project)).toBe(true);
    expect(written()).toEqual(before);
    // Moved in under one claim on the lock; npm ran once, and what it said before the dialog reached this step is told then.
    expect(mine.claims).toBe(1);
    expect(npm.runs).toHaveLength(1);
    expect(lines).toEqual([
      'Setting up the website tools from copies on this computer…',
      'Installed the website tools from this computer. Nothing was downloaded.'
    ]);
    expect(left()).toEqual([]);
  });

  describe('with a cloud drive (#3437)', () => {
    useDrive();
    it('marks the tools’ folder in the stage while it is empty, and moves it in marked, marking nothing in the project', async () => {
      const staged = stage();
      await installed();
      const stagedModules = join(npm.cwds[0], 'node_modules');
      expect(drive.marks).toEqual([{ dir: stagedModules, entries: 0, again: false }]);
      await staged.adopt(() => undefined, owner());
      expect(isMarked(join(project, 'node_modules'))).toBe(true);
      expect(JSON.parse(readFileSync(marker(), 'utf8')).local).toBe(inode(join(project, 'node_modules')));
      // Nothing in the project was marked but the marker's folder, made for it and marked while empty.
      const cache = join(project, '.siteorigin', 'cache');
      expect(drive.marks).toEqual([
        { dir: stagedModules, entries: 0, again: false },
        { dir: cache, entries: 0, again: false }
      ]);
    });

    it('marks the stage once npm has filled it when the mark did not take as it was made, so the tools never move in unmarked', async () => {
      drive.refuses = true;
      npm.atSpawn = () => (drive.refuses = false);
      const staged = stage();
      await installed();
      await staged.adopt(() => undefined, owner());
      const modules = join(project, 'node_modules');
      expect(isMarked(modules)).toBe(true);
      expect(JSON.parse(readFileSync(marker(), 'utf8')).local).toBe(inode(modules));
      // Marked full only where no drive holds it: in the stage, before the move.
      expect(drive.marks.filter((m) => m.entries > 0).map((m) => m.dir.startsWith(stages()))).toEqual([true]);
      expect(drive.marks.filter((m) => m.dir.startsWith(project)).every((m) => m.entries === 0)).toBe(true);
    });
  });

  it('moves nothing in, and leaves nothing beside it, when the project is no longer this app’s', async () => {
    const staged = stage();
    await installed();
    await expect(
      staged.adopt(
        () => undefined,
        owner(() => false)
      )
    ).rejects.toThrow('Canceled');
    expect(existsSync(join(project, 'node_modules'))).toBe(false);
    expect(existsSync(marker())).toBe(false);
    expect(left()).toEqual([]);
  });

  it('installs in the project instead when its package files changed after the install began, and marks that install', async () => {
    const staged = stage();
    await installed();
    const lock = JSON.parse(readFileSync(join(project, 'package-lock.json'), 'utf8'));
    writeFileSync(join(project, 'package-lock.json'), JSON.stringify({ ...lock, name: 'renamed-meanwhile' }, null, 2));
    await staged.adopt(() => undefined, owner());
    expect(npm.cwds).toEqual([npm.cwds[0], project]);
    expect(JSON.parse(readFileSync(marker(), 'utf8')).lockHash).toBe(lockHash());
    expect(left()).toEqual([]);
  });

  it('installs in the project instead when the project has npm settings of its own by then', async () => {
    const staged = stage();
    await installed();
    writeFileSync(join(project, '.npmrc'), 'bin-links=false\n');
    await staged.adopt(() => undefined, owner());
    expect(npm.cwds).toEqual([npm.cwds[0], project]);
    expect(existsSync(marker())).toBe(true);
  });

  it('installs in the project instead when something is already where its node_modules go', async () => {
    const staged = stage();
    await installed();
    mkdirSync(join(project, 'node_modules', 'left-here'), { recursive: true });
    await staged.adopt(() => undefined, owner());
    expect(npm.cwds.at(-1)).toBe(project);
    expect(existsSync(marker())).toBe(true);
    expect(left()).toEqual([]);
  });

  it('installs in the project when no folder of its own can be made for the install', async () => {
    mkdirSync(env.userData, { recursive: true });
    writeFileSync(stages(), 'not a folder');
    await stage().adopt(() => undefined, owner());
    expect(npm.cwds).toEqual([project]);
    expect(existsSync(marker())).toBe(true);
  });

  it('leaves a folder already where its own would go, and installs in the project', async () => {
    const mkdir = fsp.mkdir.bind(fsp);
    let theirs = '';
    vi.spyOn(fsp, 'mkdir').mockImplementation(async (path, opts) => {
      if (!theirs && /tools-\d+-[0-9a-f]{12}$/.test(String(path))) {
        theirs = String(path);
        await mkdir(join(theirs, 'kept'), { recursive: true });
        throw Object.assign(new Error('EEXIST: file already exists, mkdir'), { code: 'EEXIST' });
      }
      return mkdir(path, opts);
    });
    await stage().adopt(() => undefined, owner());
    expect(npm.cwds).toEqual([project]);
    expect(existsSync(join(theirs, 'kept'))).toBe(true);
  });

  it('never installs, or clears anything, through a link where its folder goes', async () => {
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(join(elsewhere, 'tools-999999-0123456789ab'), { recursive: true });
    writeFileSync(join(elsewhere, 'tools-999999-0123456789ab', '.siteorigin-tools-stage'), '{}');
    symlinkSync(elsewhere, stages(), 'dir');
    await stage().adopt(() => undefined, owner());
    expect(npm.cwds).toEqual([project]);
    expect(readdirSync(elsewhere)).toEqual(['tools-999999-0123456789ab']);
  });

  it('tries a move the system refuses for a moment again, each time under a claim of its own and checked again (Windows)', async () => {
    const rename = fsp.rename.bind(fsp);
    let refusals = 0;
    vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith('node_modules') && refusals++ < 2)
        throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
      return rename(from, to);
    });
    const mine = owner();
    await stage().adopt(() => undefined, mine);
    expect(refusals).toBe(3);
    expect(mine.claims).toBe(3);
    expect(npm.cwds).toHaveLength(1);
    expect(existsSync(join(project, needed[0].location, 'package.json'))).toBe(true);
  });

  it('moves nothing when the project stops being this app’s between two refused moves', async () => {
    vi.spyOn(fsp, 'rename').mockImplementation(async () => {
      throw Object.assign(new Error('EBUSY: resource busy or locked, rename'), { code: 'EBUSY' });
    });
    let claims = 0;
    const mine = owner(() => ++claims < 2);
    await expect(stage().adopt(() => undefined, mine)).rejects.toThrow('Canceled');
    expect(existsSync(join(project, 'node_modules'))).toBe(false);
    expect(existsSync(marker())).toBe(false);
  });

  it('installs in the project when it cannot be moved in at all', async () => {
    const rename = fsp.rename.bind(fsp);
    vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith('node_modules'))
        throw Object.assign(new Error('EXDEV: cross-device link not permitted, rename'), { code: 'EXDEV' });
      return rename(from, to);
    });
    await stage().adopt(() => undefined, owner());
    expect(npm.cwds.at(-1)).toBe(project);
    expect(existsSync(marker())).toBe(true);
    expect(left()).toEqual([]);
  });

  it('stops before npm runs and removes its folder when discarded, writing nothing into the project', async () => {
    await stage().discard();
    expect(npm.runs).toEqual([]);
    expect(readdirSync(project).sort()).toEqual(['package-lock.json', 'package.json']);
    expect(left()).toEqual([]);
  });

  it('stops when the creation is cancelled, and says so when adopted', async () => {
    const abort = new AbortController();
    const staged = stage(abort.signal);
    abort.abort();
    await expect(staged.adopt(() => undefined, owner())).rejects.toThrow('Canceled');
    expect(existsSync(join(project, 'node_modules'))).toBe(false);
    expect(left()).toEqual([]);
  });

  it('reports a download that failed as it would in the project, and leaves the project without tools to try again', async () => {
    rmSync(userCache(), { recursive: true, force: true });
    npm.results.push({ code: 1, stderr: 'npm error code ENOTFOUND\nnpm error network request failed\n' });
    const error = await stage()
      .adopt(() => undefined, owner())
      .catch((e) => e);
    expect(error).toBeInstanceOf(ToolsDownloadError);
    expect(existsSync(join(project, 'node_modules'))).toBe(false);
    expect(existsSync(marker())).toBe(false);
    expect(left()).toEqual([]);
  });

  describe('stopped part way (the app quit or crashed)', () => {
    it('while npm installs: the project has no tools, so opening it sets them up; what was left is marked as this app’s', async () => {
      let release!: () => void;
      npm.hold = new Promise<void>((r) => (release = r));
      const staged = stage();
      await vi.waitFor(() => expect(npm.runs).toHaveLength(1));
      // npm part way through when the app stopped: nothing was moved in, and its folder is one the next creation clears
      // once this app is gone (below).
      installer(needed.slice(0, 3), false)(npm.cwds[0]);
      expect(existsSync(join(project, 'node_modules'))).toBe(false);
      expect(await dependenciesReady(project)).toBe(false);
      expect(left()).toEqual([expect.stringMatching(new RegExp(`^tools-${process.pid}-[0-9a-f]{12}$`))]);
      expect(existsSync(join(stages(), left()[0], '.siteorigin-tools-stage'))).toBe(true);
      await prepareDependencies(project, () => undefined);
      expect(npm.cwds.at(-1)).toBe(project);
      expect(await dependenciesReady(project)).toBe(true);
      await staged.discard();
      release();
      expect(left()).toEqual([]);
    });

    it('between moving the tools in and marking them: the whole install moved in is found set up, with nothing installed (#3434)', async () => {
      const writes = fsp.writeFile.bind(fsp);
      // Stopped as the tools moved in: nothing of the project's marks them, but npm's record and the app's note of it,
      // written as the install ended, moved in with them.
      const tried: string[] = [];
      vi.spyOn(fsp, 'writeFile').mockImplementation(async (path, ...rest) => {
        if (String(path).startsWith(project) && /(deps|\.siteorigin-tools)\.json$/.test(String(path))) {
          tried.push(basename(String(path)));
          throw new Error('The app stopped.');
        }
        return writes(path, ...rest);
      });
      await expect(stage().adopt(() => undefined, owner())).rejects.toThrow('The app stopped.');
      vi.restoreAllMocks();
      // The note that moved in is never written again, so a stop part way through writing it cannot spoil it.
      expect(tried).toEqual(['deps.json']);
      expect(existsSync(join(project, needed[0].location, 'package.json'))).toBe(true);
      expect(existsSync(marker())).toBe(false);
      const runs = npm.runs.length;
      expect(await dependenciesReady(project)).toBe(true);
      expect(npm.runs).toHaveLength(runs);
    });
  });

  describe('on macOS, which checks a native binary the first time it is loaded', () => {
    // What npm installs on a Mac of this computer's CPU, in the cache and installed as npm would there.
    let mac: typeof needed = [];
    beforeEach(async () => {
      Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
      mac = await lockedPackages(npmDir, starter);
      fill(userCache(), mac);
      npm.install = installer(mac);
    });
    afterEach(() => Object.defineProperty(process, 'platform', { value: platform, configurable: true }));
    const natives = () =>
      [
        ...mac.filter((p) => p.native).map((p) => join(p.location, 'binding.node')),
        join('node_modules', 'svelte', 'build', 'Release', 'watcher.node')
      ].sort();

    it('loads the native modules npm installed once in a process of their own, from the project only once it moved them there', async () => {
      await stage().adopt(() => undefined, owner());
      // Started with the install, so its own start is not waited for, and given the list once npm is done.
      expect(npm.warmers).toHaveLength(1);
      const [warm] = npm.warmers;
      expect(natives().length).toBeGreaterThan(1);
      expect(warm.messages).toEqual([{ root: npm.cwds[0], files: natives() }, { root: project }]);
      expect(warm.killed).toBe(false);
      // Told the app's pid, so it stops loading once the app has gone without ending it (a crash).
      expect(warm.args.at(-1)).toBe(String(process.pid));
    });

    it('never points it at the project when the install was not moved in, and ends it', async () => {
      const staged = stage();
      await installed();
      mkdirSync(join(project, 'node_modules', 'left-here'), { recursive: true });
      await staged.adopt(() => undefined, owner());
      const [warm, inPlace] = npm.warmers;
      expect(warm.messages).toEqual([{ root: npm.cwds[0], files: natives() }]);
      expect(warm.killed).toBe(true);
      // The install made in the project instead has a process of its own, started once it is done, loading from there.
      expect(inPlace.messages).toEqual([{ root: project, files: natives() }]);
      await vi.waitFor(() => expect(inPlace.exited).toBe(true));
      expect(inPlace.killed).toBe(false);
    });

    it('ends it, and waits for it to go, when the install fails as the project is set up', async () => {
      rmSync(userCache(), { recursive: true, force: true });
      npm.results.push({ code: 1, stderr: 'npm error code ENOTFOUND\nnpm error network request failed\n' });
      const error = await stage()
        .adopt(() => undefined, owner())
        .catch((e) => e);
      expect(error).toBeInstanceOf(ToolsDownloadError);
      expect(npm.warmers[0].killed).toBe(true);
      expect(npm.warmers[0].exited).toBe(true);
    });

    it('ends it, and waits for it to go, when the install is discarded', async () => {
      const staged = stage();
      await installed();
      await vi.waitFor(() => expect(npm.warmers[0]?.messages).toHaveLength(1));
      await staged.discard();
      expect(npm.warmers[0].killed).toBe(true);
      expect(npm.warmers[0].exited).toBe(true);
    });

    describe('when it does not go when asked', () => {
      const limits = { ...WARMER_LIMITS };
      let release: () => void = () => undefined;
      beforeEach(() => {
        npm.warmMode = 'stuck';
        Object.assign(WARMER_LIMITS, { timeoutMs: 60_000, killMs: 50, giveUpMs: 1_000 });
      });
      afterEach(() => {
        release();
        Object.assign(WARMER_LIMITS, limits);
      });
      /** A stage whose npm is still running, with its warming process started. */
      const holding = async (signal?: AbortSignal) => {
        npm.hold = new Promise<void>((r) => (release = r));
        const staged = stage(signal);
        await vi.waitFor(() => expect(npm.warmers).toHaveLength(1));
        await vi.waitFor(() => expect(npm.runs).toHaveLength(1));
        return staged;
      };
      /** A stage whose install is done and whose warming process has its list. */
      const loading = async () => {
        const staged = stage();
        await installed();
        await vi.waitFor(() => expect(npm.warmers[0]?.messages).toHaveLength(1));
        return staged;
      };
      /** How long `work` takes, in ms. */
      const timed = async (work: Promise<unknown>) => {
        const start = Date.now();
        await work;
        return Date.now() - start;
      };

      it('kills it outright when the install is discarded, and the discard waits only until it has gone', async () => {
        const staged = await loading();
        expect(await timed(staged.discard())).toBeLessThan(WARMER_LIMITS.killMs + WARMER_LIMITS.giveUpMs);
        expect(npm.warmers[0].signals).toEqual(['SIGTERM', 'SIGKILL']);
        expect(npm.warmers[0].exited).toBe(true);
      });

      it('kills it outright when it has not finished in time, and gives it nothing more to load', async () => {
        Object.assign(WARMER_LIMITS, { timeoutMs: 100 });
        const staged = await holding();
        await vi.waitFor(() => expect(npm.warmers[0].exited).toBe(true));
        expect(npm.warmers[0].signals).toEqual(['SIGTERM', 'SIGKILL']);
        // The install goes on, and moves in, without it.
        release();
        await staged.adopt(() => undefined, owner());
        expect(existsSync(join(project, 'node_modules'))).toBe(true);
        expect(npm.warmers[0].messages).toEqual([]);
        expect(npm.warmers[0].signals).toEqual(['SIGTERM', 'SIGKILL']);
      });

      it('asks first and kills it outright only once it has had its moment, when the creation is called off', async () => {
        Object.assign(WARMER_LIMITS, { killMs: 300 });
        const abort = new AbortController();
        const staged = await holding(abort.signal);
        abort.abort();
        expect(npm.warmers[0].signals).toEqual(['SIGTERM']);
        await new Promise((r) => setTimeout(r, 150));
        expect(npm.warmers[0].signals).toEqual(['SIGTERM']);
        await vi.waitFor(() => expect(npm.warmers[0].exited).toBe(true));
        expect(npm.warmers[0].signals).toEqual(['SIGTERM', 'SIGKILL']);
        release();
        await expect(staged.adopt(() => undefined, owner())).rejects.toThrow();
      });

      it('still kills it outright when SIGTERM could not be sent', async () => {
        npm.warmMode = 'termFails';
        const staged = await loading();
        await staged.discard();
        expect(npm.warmers[0].signals).toEqual(['SIGTERM', 'SIGKILL']);
        expect(npm.warmers[0].exited).toBe(true);
      });

      it('gives up waiting for one that outlives SIGKILL once, however often it is ended, and kills it again when the app quits', async () => {
        Object.assign(WARMER_LIMITS, { giveUpMs: 200 });
        npm.warmMode = 'unkillable';
        const staged = await loading();
        const waited = await timed(staged.discard());
        expect(waited).toBeGreaterThanOrEqual(WARMER_LIMITS.killMs + WARMER_LIMITS.giveUpMs - 20);
        expect(npm.warmers[0].signals).toEqual(['SIGTERM', 'SIGKILL']);
        expect(npm.warmers[0].exited).toBe(false);
        // Ended again (a cancel after the discard): no second wait.
        expect(await timed(staged.discard())).toBeLessThan(WARMER_LIMITS.giveUpMs);
        stopWarmers();
        expect(npm.warmers[0].signals).toEqual(['SIGTERM', 'SIGKILL', 'SIGKILL']);
      });

      it('kills it at once when the app quits, gives it nothing more to load, and does not signal it once gone', async () => {
        const staged = await holding();
        stopWarmers();
        expect(npm.warmers[0].signals).toEqual(['SIGKILL']);
        await vi.waitFor(() => expect(npm.warmers[0].exited).toBe(true));
        stopWarmers();
        release();
        await staged.adopt(() => undefined, owner());
        expect(npm.warmers[0].messages).toEqual([]);
        expect(npm.warmers[0].signals).toEqual(['SIGKILL']);
      });
    });

    it('does not kill one that goes when asked, nor signal it again', async () => {
      const limits = { ...WARMER_LIMITS };
      Object.assign(WARMER_LIMITS, { killMs: 50 });
      try {
        const staged = stage();
        await installed();
        await vi.waitFor(() => expect(npm.warmers[0]?.messages).toHaveLength(1));
        await staged.discard();
        await new Promise((r) => setTimeout(r, 150));
        stopWarmers();
        expect(npm.warmers[0].signals).toEqual(['SIGTERM']);
      } finally {
        Object.assign(WARMER_LIMITS, limits);
      }
    });

    it('still installs beside the project when it cannot be started at all, as on every other system', async () => {
      npm.warmMode = 'spawnThrows';
      const staged = stage();
      await installed();
      expect(npm.cwds[0].startsWith(stages())).toBe(true);
      await staged.adopt(() => undefined, owner());
      expect(npm.runs).toHaveLength(1);
      expect(npm.cwds).toEqual([npm.cwds[0]]);
      expect(npm.cwds[0]).not.toBe(project);
      expect(await dependenciesReady(project)).toBe(true);
      expect(npm.warmers).toEqual([]);
    });

    it('sets the tools up without it when it cannot be started, and has nothing of it to end or wait for', async () => {
      const limits = { ...WARMER_LIMITS };
      Object.assign(WARMER_LIMITS, { killMs: 5_000, giveUpMs: 5_000 });
      npm.warmMode = 'spawnFails';
      try {
        await stage().adopt(() => undefined, owner());
        expect(npm.warmers).toHaveLength(1);
        expect(existsSync(join(project, 'node_modules'))).toBe(true);
        rmSync(join(project, 'node_modules'), { recursive: true, force: true });
        const staged = stage();
        await vi.waitFor(() => expect(npm.warmers).toHaveLength(2));
        await vi.waitFor(() => expect(npm.runs).toHaveLength(2));
        const start = Date.now();
        await staged.discard();
        expect(Date.now() - start).toBeLessThan(2_000);
        stopWarmers();
        expect(npm.warmers.flatMap((w) => w.signals)).toEqual([]);
      } finally {
        Object.assign(WARMER_LIMITS, limits);
      }
    });

    describe('sharing each native module with every project on this Mac (#3436)', () => {
      /** npm installing the Mac's packages, each named and versioned, as `npm ci` does: what was there goes first. */
      const named =
        (version: (name: string) => string = () => '1.0.0') =>
        (dir: string) => {
          rmSync(join(dir, 'node_modules'), { recursive: true, force: true });
          for (const p of mac) {
            const name = p.location.replace(/^.*node_modules\//, '');
            mkdirSync(join(dir, p.location), { recursive: true });
            writeFileSync(join(dir, p.location, 'package.json'), JSON.stringify({ name, version: version(name) }));
            if (p.native) writeFileSync(join(dir, p.location, 'binding.node'), `${name}@${version(name)} native code`);
          }
        };
      const bindings = () =>
        mac
          .filter((p) => p.native)
          .map((p) => join(p.location, 'binding.node'))
          .sort();
      const store = () => join(env.userData, 'native-binaries');
      const ino = (dir: string, file: string) => statSync(join(dir, file)).ino;
      /** Set up in place at open, its package files the ones the user trusted unless `trusted` says otherwise. */
      const setUp = (dir: string, trusted = async () => true) => prepareDependencies(dir, () => undefined, undefined, undefined, trusted);
      /** Another project made from the same starter, beside the first. */
      const second = () => {
        const dir = join(root, 'harbour-cafe');
        mkdirSync(dir);
        for (const f of ['package.json', 'package-lock.json']) copyFileSync(join(starter, f), join(dir, f));
        return dir;
      };
      beforeEach(() => {
        npm.install = named();
        expect(bindings().length).toBeGreaterThan(0);
      });

      it('links two projects set up from the same lock to one stored copy of each, and loads each project’s once', async () => {
        await setUp(project);
        const other = second();
        await setUp(other);
        for (const f of bindings()) {
          expect(ino(other, f)).toBe(ino(project, f));
          expect(statSync(join(project, f)).nlink).toBe(3);
          expect(readFileSync(join(other, f), 'utf8')).toMatch(/@1\.0\.0 native code$/);
        }
        expect(readdirSync(store())).toHaveLength(bindings().length);
        expect(await dependenciesReady(project)).toBe(true);
        expect(await dependenciesReady(other)).toBe(true);
        // Each set up in place: a process of its own loads its native modules from there once npm is done, and ends
        // with its list.
        expect(npm.warmers.map((w) => w.messages)).toEqual([[{ root: project, files: bindings() }], [{ root: other, files: bindings() }]]);
        await vi.waitFor(() => expect(npm.warmers.every((w) => w.exited)).toBe(true));
        expect(npm.warmers.some((w) => w.killed)).toBe(false);
      });

      it('links a new project’s staged install, a reinstall and a repair of another to the same stored copy', async () => {
        await stage().adopt(() => undefined, owner());
        const shared = bindings().map((f) => ino(project, f));
        // Linked in the stage, and moved in with the rest: the process loading them loads the stored copies.
        expect(npm.warmers[0].messages).toEqual([{ root: npm.cwds[0], files: bindings() }, { root: project }]);
        const other = second();
        await setUp(other);
        expect(bindings().map((f) => ino(other, f))).toEqual(shared);
        // Set up again (a reinstall, or a repair, which removes the tools first): npm writes every file anew.
        await setUp(project);
        rmSync(join(other, 'node_modules'), { recursive: true, force: true });
        await setUp(other);
        expect(bindings().map((f) => ino(project, f))).toEqual(shared);
        expect(bindings().map((f) => ino(other, f))).toEqual(shared);
        expect(readdirSync(store())).toHaveLength(bindings().length);
      });

      it('gives a project with another version of a native package its own stored copy', async () => {
        await setUp(project);
        const [bumped] = mac.filter((p) => p.native).map((p) => p.location.replace(/^.*node_modules\//, ''));
        // The package's folder as this system writes it: a scoped name is two folders.
        const inBumped = (f: string) => f.includes(join(bumped));
        npm.install = named((name) => (name === bumped ? '1.0.1' : '1.0.0'));
        const other = second();
        await setUp(other);
        for (const f of bindings()) {
          if (inBumped(f)) expect(ino(other, f)).not.toBe(ino(project, f));
          else expect(ino(other, f)).toBe(ino(project, f));
        }
        expect(readFileSync(join(other, bindings().find(inBumped)!), 'utf8')).toBe(`${bumped}@1.0.1 native code`);
        expect(readdirSync(store())).toHaveLength(bindings().length + 1);
      });

      it('leaves a project where no link can be made its own copies, and still sets it up', async () => {
        await setUp(project);
        const other = second();
        vi.spyOn(fsp, 'link').mockRejectedValue(Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' }));
        await setUp(other);
        for (const f of bindings()) {
          expect(ino(other, f)).not.toBe(ino(project, f));
          expect(statSync(join(other, f)).nlink).toBe(1);
        }
        expect(await dependenciesReady(other)).toBe(true);
        expect(npm.warmers[1].messages).toEqual([{ root: other, files: bindings() }]);
      });

      it('starts no process to load them when the install fails, and sets the tools up when one cannot be started', async () => {
        rmSync(userCache(), { recursive: true, force: true });
        npm.results.push({ code: 1, stderr: 'npm error code ENOTFOUND\nnpm error network request failed\n' });
        await expect(install()).rejects.toBeInstanceOf(ToolsDownloadError);
        expect(npm.warmers).toEqual([]);
        fill(userCache(), mac);
        npm.warmMode = 'spawnFails';
        await setUp(project);
        expect(await dependenciesReady(project)).toBe(true);
        expect(npm.warmers).toHaveLength(1);
        // Once its failure to start is known (an error event, a moment later), nothing of it is left to kill.
        await new Promise((r) => setTimeout(r, 20));
        stopWarmers();
        expect(npm.warmers[0].signals).toEqual([]);
      });

      it('loads nothing set up in place unless its package files are the ones the user trusted, and only once marked', async () => {
        // Loading a native module runs its code. By default, nothing is loaded.
        await prepareDependencies(project, () => undefined);
        expect(npm.warmers).toEqual([]);
        // Not trusted (changed since they were): linked, marked set up, and not loaded.
        await setUp(second(), async () => false);
        expect(npm.warmers).toEqual([]);
        // Asked only once the tools are marked set up.
        let marked: boolean | null = null;
        await setUp(project, async () => ((marked = await dependenciesReady(project)), true));
        expect(marked).toBe(true);
        expect(npm.warmers.map((w) => w.messages)).toEqual([[{ root: project, files: bindings() }]]);
      });

      it('loads nothing when the package files changed while npm ran', async () => {
        const install0 = npm.install!;
        npm.install = (dir) => {
          install0(dir);
          writeFileSync(
            join(dir, 'package-lock.json'),
            readFileSync(join(dir, 'package-lock.json'), 'utf8').replace('"lockfileVersion"', '"name2": "x",\n  "lockfileVersion"')
          );
        };
        let asked = false;
        await setUp(project, async () => (asked = true));
        expect(existsSync(marker())).toBe(false);
        expect(asked).toBe(false);
        expect(npm.warmers).toEqual([]);
      });

      it('loads nothing a new project set up in place instead was not made with, when its package files changed', async () => {
        const staged = stage();
        await installed();
        // The package files the app wrote are changed before the install moves in: it is made in place, from them.
        writeFileSync(
          join(project, 'package.json'),
          readFileSync(join(project, 'package.json'), 'utf8').replace('"private": true', '"private": true, "description": "changed"')
        );
        await staged.adopt(() => undefined, owner());
        expect(npm.cwds.at(-1)).toBe(project);
        expect(npm.warmers).toHaveLength(1);
        expect(npm.warmers[0].messages).toEqual([{ root: npm.cwds[0], files: bindings() }]);
        // Its native modules are still shared.
        for (const f of bindings()) expect(statSync(join(project, f)).nlink).toBe(2);
      });

      it('shares nothing more once the project is no longer this app’s', async () => {
        await setUp(project);
        const other = second();
        let mine = true;
        // Taken over as npm finished: nothing is put in its tools after that.
        const install0 = npm.install!;
        npm.install = (dir) => {
          install0(dir);
          mine = false;
        };
        await expect(
          prepareDependencies(
            other,
            () => undefined,
            undefined,
            async () => mine,
            async () => true
          )
        ).rejects.toThrow('Canceled');
        for (const f of bindings()) expect(statSync(join(other, f)).nlink).toBe(1);
      });
    });
  });

  it('clears only what a creation that never finished left: its own marked folders, of an app no longer running', async () => {
    const make = (name: string, mark = true) => {
      mkdirSync(join(stages(), name, 'old-project', 'node_modules'), { recursive: true });
      if (mark) writeFileSync(join(stages(), name, '.siteorigin-tools-stage'), '{}');
    };
    make('tools-999999-0123456789ab');
    make(`tools-${process.pid}-0123456789ab`);
    make(`tools-${process.ppid}-0123456789ab`);
    make('tools-999998-0123456789ab', false);
    make('a-project-saved-here', false);
    // A link named like a stage, to a marked folder elsewhere: neither is touched.
    const elsewhere = join(root, 'elsewhere', 'tools-999997-0123456789ab');
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(join(elsewhere, '.siteorigin-tools-stage'), '{}');
    symlinkSync(elsewhere, join(stages(), 'tools-999997-0123456789ab'), 'dir');
    await stage().adopt(() => undefined, owner());
    await vi.waitFor(() =>
      expect(left().sort()).toEqual(
        [`tools-${process.ppid}-0123456789ab`, 'a-project-saved-here', 'tools-999997-0123456789ab', 'tools-999998-0123456789ab'].sort()
      )
    );
    expect(existsSync(join(elsewhere, '.siteorigin-tools-stage'))).toBe(true);
  });

  it('moves nothing in when the project is served by tools kept outside it, links them, and leaves no stage (#3824)', async () => {
    const tools = join(root, 'Website Tools', 'install b');
    mkdirSync(tools, { recursive: true });
    for (const f of ['package.json', 'package-lock.json']) copyFileSync(join(project, f), join(tools, f));
    await prepareDependencies(tools, () => undefined);
    const record = readFileSync(join(tools, 'node_modules', '.package-lock.json'), 'utf8');
    const note = readFileSync(join(tools, 'node_modules', '.siteorigin-tools.json'), 'utf8');
    const ranBefore = npm.cwds.length;
    // The staged install never finishes on its own: adoption stops it, rather than waiting for it.
    npm.hold = new Promise(() => undefined);
    const staged = stage();
    await vi.waitFor(() => expect(npm.cwds.length).toBe(ranBefore + 1));
    const release = placeTools(project, tools);
    try {
      await staged.adopt(() => undefined, owner());
      // The project holds its view of the install, no packages of its own, and no marker: the install serves it.
      expect(lstatSync(join(project, 'node_modules', 'vite')).isSymbolicLink()).toBe(true);
      expect(existsSync(marker())).toBe(false);
      expect(await dependenciesReady(project)).toBe(true);
      expect(npm.cwds.slice(ranBefore).filter((cwd) => cwd === tools || cwd === project)).toEqual([]);
      expect(readFileSync(join(tools, 'node_modules', '.package-lock.json'), 'utf8')).toBe(record);
      expect(readFileSync(join(tools, 'node_modules', '.siteorigin-tools.json'), 'utf8')).toBe(note);
      await vi.waitFor(() => expect(left()).toEqual([]));
    } finally {
      release();
    }
  });
});

describe('website tools kept outside the project (#3824)', () => {
  /** An install the app finished outside the project, made from the starter's package files as setup makes one. */
  let tools = '';
  let release: () => void = () => undefined;
  /** Every file under `dir` with its contents, links as where they lead: what nothing the project does may change. */
  const contents = (dir: string): Record<string, string> => {
    const out: Record<string, string> = {};
    const walk = (at: string) => {
      for (const e of readdirSync(at, { withFileTypes: true })) {
        const p = join(at, e.name);
        if (e.isDirectory()) walk(p);
        else out[p.slice(dir.length)] = e.isSymbolicLink() ? `-> ${readlinkSync(p)}` : readFileSync(p, 'utf8');
      }
    };
    walk(dir);
    return out;
  };
  const editPackages = (
    dir: string,
    edit: (pkg: Record<string, Record<string, string>>, lock: { packages: Record<string, Record<string, unknown>> }) => void
  ) => {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const lock = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8'));
    edit(pkg, lock);
    writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, 2));
    writeFileSync(join(dir, 'package-lock.json'), JSON.stringify(lock, null, 2));
  };
  beforeEach(async () => {
    tools = join(root, 'Website Tools', 'install a');
    mkdirSync(tools, { recursive: true });
    for (const f of ['package.json', 'package-lock.json']) copyFileSync(join(starter, f), join(tools, f));
    await prepareDependencies(tools, () => undefined);
    // The project is named after its folder: the same lock otherwise.
    editPackages(project, (pkg, lock) => {
      (pkg as Record<string, unknown>).name = 'meadow-studio';
      (lock as Record<string, unknown>).name = 'meadow-studio';
      lock.packages[''].name = 'meadow-studio';
    });
    npm.runs.splice(0);
    release = placeTools(project, tools);
  });
  afterEach(() => release());

  it('is named by the contract as outside the project, never the project’s to change', () => {
    expect(toolsLocation(project)).toMatchObject({
      root: tools,
      modules: join(tools, 'node_modules'),
      bin: join(tools, 'node_modules', '.bin'),
      placement: 'external',
      owner: 'external',
      view: join(project, 'node_modules')
    });
    release();
    expect(toolsLocation(project)).toMatchObject({ root: project, placement: 'project', owner: 'project' });
  });

  it('serves a project of the same lock once its view links to them, set up without running npm or changing the install', async () => {
    const before = contents(tools);
    expect(await dependenciesReady(project)).toBe(false);
    await install();
    expect(npm.runs).toHaveLength(0);
    expect(lstatSync(join(project, 'node_modules')).isSymbolicLink()).toBe(false);
    expect(lstatSync(join(project, 'node_modules', '@sveltejs', 'kit')).isSymbolicLink()).toBe(true);
    expect(realpathSync(join(project, 'node_modules', '@sveltejs', 'kit'))).toBe(
      realpathSync(join(tools, 'node_modules', '@sveltejs', 'kit'))
    );
    expect(existsSync(join(project, 'node_modules', '.package-lock.json'))).toBe(false);
    expect(await dependenciesReady(project)).toBe(true);
    // Unmarked as a project's tools are before a change: the install's record and the app's note of it stay.
    await unmarkTools(project, async () => undefined);
    expect(contents(tools)).toEqual(before);
    expect(await dependenciesReady(project)).toBe(true);
    // A link gone from the view is made again by the next setup.
    unlinkSync(join(project, 'node_modules', 'vite'));
    expect(await dependenciesReady(project)).toBe(false);
    await install();
    expect(await dependenciesReady(project)).toBe(true);
    expect(npm.runs).toHaveLength(0);
    expect(contents(tools)).toEqual(before);
  });

  it('serves a read-only project’s private copy without the project’s own view, which it cannot make', async () => {
    expect(await dependenciesReady(project)).toBe(false);
    expect(await dependenciesReady(project, { copy: true })).toBe(true);
    expect(existsSync(join(project, 'node_modules'))).toBe(false);
    rmSync(join(tools, 'node_modules', '.siteorigin-tools.json'));
    expect(await dependenciesReady(project, { copy: true })).toBe(false);
  });

  it('never serves a project whose packages differ, and never installs them into the install', async () => {
    const before = contents(tools);
    editPackages(project, (pkg, lock) => {
      pkg.dependencies = { ...pkg.dependencies, zod: '4.0.0' };
      lock.packages[''].dependencies = { zod: '4.0.0' };
      lock.packages['node_modules/zod'] = {
        version: '4.0.0',
        resolved: 'https://registry.npmjs.org/zod/-/zod-4.0.0.tgz',
        integrity: 'sha512-zod'
      };
    });
    expect(await dependenciesReady(project, { copy: true })).toBe(false);
    await expect(install()).rejects.toThrow(EXTERNAL_TOOLS_UNSET);
    expect(npm.runs).toHaveLength(0);
    expect(existsSync(join(project, 'node_modules'))).toBe(false);
    expect(contents(tools)).toEqual(before);
  });

  it('never serves a project from an install that is not of its lock, even with the same lock files and the app’s note', async () => {
    // Both locks gain a package the install never had: the same lock for both, the install's record and note unchanged.
    for (const dir of [project, tools])
      editPackages(dir, (_pkg, lock) => {
        lock.packages['node_modules/zod'] = {
          version: '4.0.0',
          resolved: 'https://registry.npmjs.org/zod/-/zod-4.0.0.tgz',
          integrity: 'sha512-zod'
        };
      });
    expect(await dependenciesReady(project, { copy: true })).toBe(false);
    await expect(install()).rejects.toThrow(EXTERNAL_TOOLS_UNSET);
    expect(npm.runs).toHaveLength(0);
  });

  it('takes the lock npm installs from, a shrinkwrap before a package lock', async () => {
    // The same shrinkwrap for both, asking for a package the install never had; their package locks still match it.
    for (const dir of [project, tools]) {
      const lock = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8'));
      lock.packages['node_modules/zod'] = {
        version: '4.0.0',
        resolved: 'https://registry.npmjs.org/zod/-/zod-4.0.0.tgz',
        integrity: 'sha512-zod'
      };
      writeFileSync(join(dir, 'npm-shrinkwrap.json'), JSON.stringify(lock, null, 2));
    }
    expect(await dependenciesReady(project, { copy: true })).toBe(false);
    await expect(install()).rejects.toThrow(EXTERNAL_TOOLS_UNSET);
  });

  it('never notes the project’s own install in tools it was placed on while that install ran', async () => {
    release();
    const before = contents(tools);
    const ran = npm.cwds.length;
    npm.atSpawn = () => {
      npm.atSpawn = null;
      release = placeTools(project, tools);
    };
    await install();
    expect(npm.cwds.slice(ran)).toEqual([project]);
    expect(contents(tools)).toEqual(before);
  });

  it('never serves a project whose package.json asks for other packages than its lock, nor one that must keep its own install', async () => {
    editPackages(project, (pkg) => {
      pkg.dependencies = { ...pkg.dependencies, zod: '4.0.0' };
    });
    await expect(install()).rejects.toThrow(EXTERNAL_TOOLS_UNSET);
    expect(await dependenciesReady(project, { copy: true })).toBe(false);
    editPackages(project, (pkg, lock) => {
      delete pkg.dependencies.zod;
      pkg.dependencies.lib = 'file:../lib';
      lock.packages[''].dependencies = { lib: 'file:../lib' };
      editPackages(tools, (toolsPkg, toolsLock) => {
        toolsPkg.dependencies = { ...toolsPkg.dependencies, lib: 'file:../lib' };
        toolsLock.packages[''].dependencies = { lib: 'file:../lib' };
      });
    });
    await expect(install()).rejects.toThrow(EXTERNAL_TOOLS_UNSET);
    expect(await dependenciesReady(project, { copy: true })).toBe(false);
    expect(npm.runs).toHaveLength(0);
  });

  it('never takes an install the app did not finish for set up', async () => {
    rmSync(join(tools, 'node_modules', '.siteorigin-tools.json'));
    await expect(install()).rejects.toThrow(EXTERNAL_TOOLS_UNSET);
    expect(await dependenciesReady(project)).toBe(false);
    expect(existsSync(join(tools, 'node_modules', '.package-lock.json'))).toBe(true);
  });

  describe('with a cloud drive', () => {
    useDrive();
    it('marks the project’s view never to be synced as it is made, empty, so the drive never follows its links', async () => {
      await install();
      const view = join(project, 'node_modules');
      expect(drive.marks).toContainEqual({ dir: view, entries: 0, again: false });
      expect(isMarked(view)).toBe(true);
      expect(lstatSync(join(view, 'vite')).isSymbolicLink()).toBe(true);
    });
  });

  it('leaves a package the project installed itself in its node_modules, and says why the tools cannot be used', async () => {
    mkdirSync(join(project, 'node_modules', 'vite'), { recursive: true });
    writeFileSync(join(project, 'node_modules', 'vite', 'package.json'), '{"name":"vite"}');
    await expect(install()).rejects.toThrow(/own copy of vite/);
    expect(readFileSync(join(project, 'node_modules', 'vite', 'package.json'), 'utf8')).toBe('{"name":"vite"}');
    expect(await dependenciesReady(project)).toBe(false);
    // The install itself still serves it: only the project's own package is in the way.
    expect(await dependenciesReady(project, { copy: true })).toBe(true);
  });
});

describe('one store of website tools shared by every project (#3826)', () => {
  const store = () => join(env.userData, 'website-tools');
  const entries = () => (existsSync(join(store(), 'entries')) ? readdirSync(join(store(), 'entries')) : []);
  const kit = (dir: string) => realpathSync(join(dir, 'node_modules', '@sveltejs', 'kit'));
  const read = (dir: string) => ({
    'package.json': readFileSync(join(dir, 'package.json'), 'utf8'),
    'package-lock.json': readFileSync(join(dir, 'package-lock.json'), 'utf8')
  });
  const editPackages = (
    dir: string,
    edit: (pkg: Record<string, Record<string, string>>, lock: { packages: Record<string, Record<string, unknown>> }) => void
  ) => {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const lock = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8'));
    edit(pkg, lock);
    writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, 2));
    writeFileSync(join(dir, 'package-lock.json'), JSON.stringify(lock, null, 2));
  };
  /** Another project made from the starter, named after its folder as every new project is: the same lock otherwise. */
  const another = (name: string) => {
    const dir = join(root, name);
    mkdirSync(dir);
    for (const f of ['package.json', 'package-lock.json']) copyFileSync(join(starter, f), join(dir, f));
    editPackages(dir, (pkg, lock) => {
      (pkg as Record<string, unknown>).name = name;
      (lock as Record<string, unknown>).name = name;
      lock.packages[''].name = name;
    });
    return dir;
  };
  /** The author added a package (one npm installs as it does the rest). */
  const zod = { location: 'node_modules/zod', integrity: 'sha512-zod' };
  const addZod = (dir: string) =>
    editPackages(dir, (pkg, lock) => {
      pkg.dependencies = { ...pkg.dependencies, zod: '4.0.0' };
      lock.packages[''].dependencies = { ...(lock.packages[''].dependencies as Record<string, string>), zod: '4.0.0' };
      lock.packages['node_modules/zod'] = {
        version: '4.0.0',
        resolved: 'https://registry.npmjs.org/zod/-/zod-4.0.0.tgz',
        integrity: zod.integrity
      };
    });
  const owner = { mayWrite: async () => true, whileOwner: async (fn: () => Promise<unknown>) => (await fn(), true) };
  /** The projects open now: their entries are never removed from under them. */
  let open: string[] = [];
  beforeEach(() => {
    fill(userCache());
    open = [];
    setToolsStore(store(), () => open);
  });
  afterEach(() => setToolsStore(null));

  it('installs a lock once, in the store, and links a second project with it to that install without running npm', async () => {
    await install();
    expect(npm.runs).toHaveLength(1);
    expect(npm.cwds[0].startsWith(join(store(), 'staging'))).toBe(true);
    const [key] = entries();
    expect(entries()).toHaveLength(1);
    const entry = join(store(), 'entries', key);
    expect(toolsLocation(project)).toMatchObject({ root: entry, placement: 'external', owner: 'external' });
    // The project holds a view of links, never packages, npm's record, a marker or a command folder of its own.
    expect(lstatSync(join(project, 'node_modules', '@sveltejs', 'kit')).isSymbolicLink()).toBe(true);
    expect(readdirSync(join(project, 'node_modules')).filter((n) => n.startsWith('.'))).toEqual([]);
    expect(existsSync(marker())).toBe(false);
    expect(await dependenciesReady(project)).toBe(true);
    const second = another('harbour-cafe');
    expect(await dependenciesReady(second)).toBe(false);
    await prepareDependencies(second, () => undefined);
    expect(npm.runs).toHaveLength(1);
    expect(kit(second)).toBe(kit(project));
    expect(kit(second).startsWith(realpathSync(entry))).toBe(true);
    expect(await dependenciesReady(second)).toBe(true);
    // Each keeps its package files, so a copy of it installs with plain npm anywhere.
    expect(readdirSync(second).sort()).toEqual(['node_modules', 'package-lock.json', 'package.json']);
    // The next launch finds both set up, and runs no npm for either.
    setToolsStore(store());
    expect(await dependenciesReady(project)).toBe(true);
    expect(await dependenciesReady(second)).toBe(true);
    expect(npm.runs).toHaveLength(1);
  });

  it('makes a second new project from the starter with no npm at all, and writes nothing into it until adopted', async () => {
    const first = stageDependencies(project, read(project));
    await vi.waitFor(() => expect(npm.runs).toHaveLength(1));
    // Installed in the store as the project is made, never beside it or in it.
    expect(npm.cwds[0].startsWith(join(store(), 'staging'))).toBe(true);
    await first.adopt(() => undefined, owner);
    expect(await dependenciesReady(project)).toBe(true);
    const second = another('harbour-cafe');
    const staged = stageDependencies(second, read(second));
    expect(readdirSync(second).sort()).toEqual(['package-lock.json', 'package.json']);
    await staged.adopt(() => undefined, owner);
    expect(npm.runs).toHaveLength(1);
    expect(kit(second)).toBe(kit(project));
    expect(await dependenciesReady(second)).toBe(true);
    expect(existsSync(join(env.userData, 'tools-staging')) ? readdirSync(join(env.userData, 'tools-staging')) : []).toEqual([]);
    // Natives are loaded once, for the project whose creation installed them, only on macOS.
    expect(npm.warmers.length).toBe(process.platform === 'darwin' ? 1 : 0);
  });

  it('stops a new project’s install in the store when it is discarded, and publishes nothing', async () => {
    npm.hold = new Promise(() => undefined);
    const staged = stageDependencies(project, read(project));
    await vi.waitFor(() => expect(npm.runs).toHaveLength(1));
    await staged.discard();
    expect(entries()).toEqual([]);
    await vi.waitFor(() => expect(readdirSync(join(store(), 'staging'))).toEqual([]));
    expect(readdirSync(project).sort()).toEqual(['package-lock.json', 'package.json']);
  });

  it('gives a project whose author added a package an entry of its own, installed once, leaving the starter’s as it was', async () => {
    await install();
    const [starterKey] = entries();
    const starterKit = kit(project);
    const second = another('harbour-cafe');
    addZod(second);
    npm.install = installer([...needed, zod]);
    await prepareDependencies(second, () => undefined);
    expect(npm.runs).toHaveLength(2);
    expect(entries().sort()).toEqual([starterKey, entries().find((k) => k !== starterKey)].sort());
    expect(existsSync(join(second, 'node_modules', 'zod', 'package.json'))).toBe(true);
    expect(existsSync(join(project, 'node_modules', 'zod'))).toBe(false);
    expect(kit(project)).toBe(starterKit);
    expect(await dependenciesReady(project)).toBe(true);
    expect(await dependenciesReady(second)).toBe(true);
    // A third with the same added package shares that one; removing the package takes the project back to the starter's.
    const third = another('river-books');
    addZod(third);
    await prepareDependencies(third, () => undefined);
    expect(npm.runs).toHaveLength(2);
    copyFileSync(join(starter, 'package-lock.json'), join(second, 'package-lock.json'));
    copyFileSync(join(starter, 'package.json'), join(second, 'package.json'));
    expect(await dependenciesReady(second)).toBe(false);
    await prepareDependencies(second, () => undefined);
    expect(npm.runs).toHaveLength(2);
    expect(existsSync(join(second, 'node_modules', 'zod'))).toBe(false);
    expect(kit(second)).toBe(starterKit);
  });

  it('replaces an install the app made in the project with the view, and leaves one of the author’s own to the project', async () => {
    setToolsStore(null);
    await install();
    expect(npm.cwds).toEqual([project]);
    expect(lstatSync(join(project, 'node_modules', '@sveltejs', 'kit')).isSymbolicLink()).toBe(false);
    setToolsStore(store());
    expect(await dependenciesReady(project)).toBe(false);
    await install();
    expect(npm.cwds[1].startsWith(join(store(), 'staging'))).toBe(true);
    expect(lstatSync(join(project, 'node_modules', '@sveltejs', 'kit')).isSymbolicLink()).toBe(true);
    expect(existsSync(join(project, 'node_modules', '.package-lock.json')) || existsSync(marker())).toBe(false);
    expect(await dependenciesReady(project)).toBe(true);
    // Packages the author put there, with no note of the app's: never removed, and set up in the project as before.
    const theirs = another('harbour-cafe');
    mkdirSync(join(theirs, 'node_modules', 'left-pad'), { recursive: true });
    writeFileSync(join(theirs, 'node_modules', 'left-pad', 'package.json'), '{"name":"left-pad"}');
    await prepareDependencies(theirs, () => undefined);
    expect(npm.cwds[2]).toBe(theirs);
    expect(toolsLocation(theirs).placement).toBe('project');
    expect(existsSync(join(theirs, 'node_modules', 'left-pad', 'package.json'))).toBe(true);
  });

  it('keeps a project with npm settings of its own, or that must keep its own install, to an install in it', async () => {
    writeFileSync(join(project, '.npmrc'), 'registry=https://npm.example.com/\n');
    await install();
    expect(npm.cwds).toEqual([project]);
    expect(toolsLocation(project).placement).toBe('project');
    expect(entries()).toEqual([]);
    // A shrinkwrap is what npm installs from, and no part of what the author trusts: never a store's entry.
    const shrinkwrapped = another('shrinkwrapped');
    copyFileSync(join(shrinkwrapped, 'package-lock.json'), join(shrinkwrapped, 'npm-shrinkwrap.json'));
    await prepareDependencies(shrinkwrapped, () => undefined);
    expect(npm.cwds[1]).toBe(shrinkwrapped);
    expect(toolsLocation(shrinkwrapped).placement).toBe('project');
    expect(entries()).toEqual([]);
    // Nor one that patches a package from a file of its own (npm reads it from the project), or overrides one.
    for (const [name, field] of [
      ['patched', 'patchedDependencies'],
      ['overridden', 'overrides']
    ]) {
      const dir = another(name);
      editPackages(dir, (pkg) => (pkg[field] = { svelte: field === 'overrides' ? '5.0.0' : 'patches/svelte.patch' }));
      await dependenciesReady(dir);
      expect(toolsLocation(dir).placement).toBe('project');
    }
    // A lock that records a patch applied to a package, whatever the manifest says.
    const lockPatched = another('lock-patched');
    editPackages(
      lockPatched,
      (_pkg, lock) =>
        (lock.packages['node_modules/svelte'] = {
          ...lock.packages['node_modules/svelte'],
          patched: { path: 'patches/svelte.patch', integrity: 'sha512-patch' }
        })
    );
    await dependenciesReady(lockPatched);
    expect(toolsLocation(lockPatched).placement).toBe('project');
    const linked = another('harbour-cafe');
    editPackages(linked, (pkg, lock) => {
      pkg.dependencies = { ...pkg.dependencies, lib: 'file:../lib' };
      lock.packages[''].dependencies = { ...(lock.packages[''].dependencies as Record<string, string>), lib: 'file:../lib' };
    });
    await prepareDependencies(linked, () => undefined).catch(() => undefined);
    expect(npm.cwds[2]).toBe(linked);
    expect(entries()).toEqual([]);
  });

  it('never takes an install the app made in the project for its own once the author has added a package to it', async () => {
    setToolsStore(null);
    await install();
    setToolsStore(store(), () => open);
    mkdirSync(join(project, 'node_modules', 'my-helpers'));
    writeFileSync(join(project, 'node_modules', 'my-helpers', 'package.json'), '{"name":"my-helpers"}');
    // Still the project's own install, set up as it was: nothing of it is removed for the store's.
    expect(await dependenciesReady(project)).toBe(true);
    expect(toolsLocation(project).placement).toBe('project');
    expect(existsSync(join(project, 'node_modules', 'my-helpers', 'package.json'))).toBe(true);
    expect(entries()).toEqual([]);
  });

  it('never takes another package manager’s links in node_modules for a view of the store', async () => {
    const pnpm = another('pnpm-site');
    const real = join(pnpm, 'node_modules', '.pnpm', 'kit@2', 'node_modules', '@sveltejs', 'kit');
    mkdirSync(real, { recursive: true });
    writeFileSync(join(real, 'package.json'), '{"name":"@sveltejs/kit"}');
    mkdirSync(join(pnpm, 'node_modules', '@sveltejs'));
    symlinkSync(real, join(pnpm, 'node_modules', '@sveltejs', 'kit'), process.platform === 'win32' ? 'junction' : 'dir');
    await dependenciesReady(pnpm);
    expect(toolsLocation(pnpm).placement).toBe('project');
    expect(realpathSync(join(pnpm, 'node_modules', '@sveltejs', 'kit'))).toBe(realpathSync(real));
    // A view of another profile's store (or of this one before it moved) is the app's own, linked to this store anew.
    const moved = another('moved-site');
    const elsewhere = join(root, 'old-profile', 'website-tools', 'entries', 'f'.repeat(64), 'node_modules', '@sveltejs', 'kit');
    mkdirSync(elsewhere, { recursive: true });
    mkdirSync(join(moved, 'node_modules', '@sveltejs'), { recursive: true });
    symlinkSync(elsewhere, join(moved, 'node_modules', '@sveltejs', 'kit'), process.platform === 'win32' ? 'junction' : 'dir');
    await prepareDependencies(moved, () => undefined);
    expect(toolsLocation(moved).placement).toBe('external');
    expect(kit(moved).startsWith(realpathSync(store()))).toBe(true);
  });

  it('knows its own view when the store’s folder is a link to a folder of another name', async () => {
    const real = join(root, 'shared-deps');
    mkdirSync(real);
    symlinkSync(real, join(root, 'tools-link'), process.platform === 'win32' ? 'junction' : 'dir');
    setToolsStore(join(root, 'tools-link'), () => open);
    await install();
    expect(toolsLocation(project).placement).toBe('external');
    expect(await dependenciesReady(project)).toBe(true);
    expect(toolsLocation(project).placement).toBe('external');
    expect(npm.runs).toHaveLength(1);
  });

  it('links nothing, and says so, when a project’s package files change while the store installs for them', async () => {
    let release!: () => void;
    npm.hold = new Promise<void>((r) => (release = r));
    const setting = prepareDependencies(project, () => undefined);
    await vi.waitFor(() => expect(npm.runs).toHaveLength(1));
    addZod(project);
    release();
    // Never set up for the changed files in the same start: those may not be trusted yet.
    await expect(setting).rejects.toThrow(PACKAGES_MOVED);
    expect(npm.runs).toHaveLength(1);
    expect(existsSync(join(project, 'node_modules'))).toBe(false);
    expect(await dependenciesReady(project)).toBe(false);
    // The next start sets it up for them.
    npm.install = installer([...needed, zod]);
    await prepareDependencies(project, () => undefined);
    expect(existsSync(join(project, 'node_modules', 'zod', 'package.json'))).toBe(true);
    expect(await dependenciesReady(project)).toBe(true);
  });

  it('says a new project needs no download once the store has its lock, even with the npm cache emptied', async () => {
    rmSync(userCache(), { recursive: true, force: true });
    expect(await starterTools(starter)).toBe('download');
    fill(userCache());
    await install();
    rmSync(userCache(), { recursive: true, force: true });
    expect(await starterTools(starter)).toBe('local');
  });

  it('installs the entry again on repair unless a copy is built from it, whatever closed projects were linked to it', async () => {
    open = [project];
    await install();
    const [key] = entries();
    // Another project with the lock was opened and closed since: it holds nothing.
    const closed = another('harbour-cafe');
    await prepareDependencies(closed, () => undefined);
    expect(await retireStoreTools(project)).toBe(true);
    expect(entries()).toEqual([]);
    expect(await dependenciesReady(project)).toBe(false);
    await install();
    expect(npm.runs).toHaveLength(2);
    expect(entries()).toEqual([key]);
    // A build's copy is.
    const copy = another('build-copy');
    const release = placeTools(copy, toolsLocation(project).root);
    try {
      expect(await retireStoreTools(project)).toBe(false);
      expect(entries()).toEqual([key]);
    } finally {
      release();
    }
    // The closed project is set up again at its next opening, from the entry installed again.
    expect(await dependenciesReady(closed)).toBe(true);
  });

  it('removes only entries no project has used for the grace period, never the open project’s', async () => {
    open = [project];
    await install();
    const second = another('harbour-cafe');
    addZod(second);
    npm.install = installer([...needed, zod]);
    await prepareDependencies(second, () => undefined);
    expect(entries()).toHaveLength(2);
    const zodKey = basename(toolsLocation(second).root);
    // The project moves back to the starter's lock: the entry it used stays until unused for a month.
    copyFileSync(join(starter, 'package-lock.json'), join(second, 'package-lock.json'));
    copyFileSync(join(starter, 'package.json'), join(second, 'package.json'));
    await prepareDependencies(second, () => undefined);
    expect(await sweepToolsStore()).toEqual([]);
    const then = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
    for (const key of entries()) utimesSync(join(store(), 'entries', key, '.siteorigin-store-entry'), then, then);
    expect(await sweepToolsStore()).toEqual([zodKey]);
    expect(entries()).toHaveLength(1);
    expect(await dependenciesReady(project)).toBe(true);
    // Closed, the project holds its entry no longer: the app may run for a month after.
    const [starterKey] = entries();
    open = [];
    utimesSync(join(store(), 'entries', starterKey, '.siteorigin-store-entry'), then, then);
    expect(await sweepToolsStore()).toEqual([starterKey]);
    expect(await dependenciesReady(project)).toBe(false);
  });

  it('sets up a read-only project’s copy from the store, writing nothing into the project', async () => {
    expect(await dependenciesReady(project, { copy: true })).toBe(false);
    expect(await prepareSharedTools(project, () => undefined)).toBe(true);
    expect(npm.runs).toHaveLength(1);
    expect(readdirSync(project).sort()).toEqual(['package-lock.json', 'package.json']);
    expect(await dependenciesReady(project, { copy: true })).toBe(true);
  });

  it('builds a copy only from the install of the lock the copy holds', async () => {
    await install();
    const copy = another('build-copy');
    const release = placeTools(copy, toolsLocation(project).root);
    try {
      expect(await copyServed(copy)).toBe(true);
      addZod(copy);
      expect(await copyServed(copy)).toBe(false);
    } finally {
      release();
    }
  });
});
