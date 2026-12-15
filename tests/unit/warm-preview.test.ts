/**
 * A recent project pointed at on Welcome has its preview started before its card is clicked (#1767): only one at a
 * time, only for a project whose open would start its preview without asking, holding its lock while it runs and
 * changing nothing else in it. Opening that project takes the server over when it is still valid for what the opening
 * publishes; anything else stops it and opens as before.
 */
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises as fsp,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { editorView } from './editor-feed';
import { partOf } from './controller-parts';

/** A stand-in for Electron's utility process that starts at once and exits when asked to stop. */
class FakeWorker extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exited = false;
  constructor(public cwd: string) {
    super();
  }
  postMessage(m: { type: string }) {
    if (m.type === 'start')
      queueMicrotask(() => this.emit('message', { type: 'ready', url: `http://127.0.0.1:${workers.indexOf(this) + 1}` }));
    if (m.type === 'stop') this.kill();
  }
  kill() {
    if (this.exited || this.exiting) return true;
    this.exiting = true;
    // A process slow to go (a plugin still shutting down) exits once the test lets it.
    void (env.exitGate ?? Promise.resolve()).then(() => {
      this.exited = true;
      this.emit('exit', 0);
    });
    return true;
  }
  exiting = false;
}

const env = vi.hoisted(() => ({
  userData: '',
  onFork: null as null | ((cwd: string) => void),
  exitGate: null as Promise<void> | null,
  stuck: [] as string[],
  /** Every folder whose website tools were looked at (dependenciesReady), as each look finished. */
  toolsLooked: [] as string[],
  /** Run as each look at a folder's website tools finishes, before it answers. */
  onToolsLooked: null as null | ((dir: string) => void),
  /** What every look at a folder's website tools answers instead of its own finding, when set. */
  toolsReady: null as null | boolean
}));
const workers: FakeWorker[] = [];
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  utilityProcess: {
    fork: (_path: string, _args: string[], opts: { cwd: string }) => {
      const w = new FakeWorker(opts.cwd);
      workers.push(w);
      env.onFork?.(opts.cwd);
      return w;
    }
  }
}));
// A hover never installs anything: an install here fails the test.
vi.mock('../../src/main/runtime/manager', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/runtime/manager')>();
  return {
    ...real,
    prepareDependencies: async () => {
      throw new Error('An install was started');
    },
    // The projects macOS's security check was stuck on a native binary of (#3439).
    nativeCheckStuck: (dir: string) => env.stuck.includes(dir),
    dependenciesReady: async (...args: Parameters<typeof real.dependenciesReady>) => {
      const ready = await real.dependenciesReady(...args);
      env.toolsLooked.push(args[0]);
      env.onToolsLooked?.(args[0]);
      return env.toolsReady ?? ready;
    }
  };
});

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { KeptScan } = await import('../../src/main/project/settled-scan');
const { createStarterState } = await import('@catalogue/starters');
const { sha } = await import('../../src/main/project/fsutil');
const { earlyTakeable, warmForOpen } = await import('../../src/main/runtime/warm-preview');
const { STOP_LIMITS } = await import('../../src/main/runtime/manager');
const { removeRecent, trust, untrust } = await import('../../src/main/settings');
const { configHash, TRUST_CHANGED } = await import('../../src/main/controller/shared');
const { markMadeFolder, setCloudFiles } = await import('../../src/main/runtime/cloud-files');
const { EARLY_FORK_LIMITS } = await import('../../src/main/controller/lifecycle');
const { ISOLATED_DIR } = await import('../../src/shared/component-preview');
const { startTrace, stopTrace } = await import('../../src/main/trace');

const dirs: string[] = [];
const controllers: InstanceType<typeof Controller>[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-warm-${name}-`)));
  dirs.push(d);
  return d;
};

beforeEach(() => {
  env.userData = temp('userdata');
  env.onFork = null;
  env.exitGate = null;
  env.stuck = [];
  env.toolsLooked = [];
  env.onToolsLooked = null;
  env.toolsReady = null;
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const c of controllers.splice(0)) {
    c.quitting = true;
    await c.close();
  }
  workers.splice(0);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 400 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  if (!check()) throw new Error(`Timed out waiting for ${what}`);
}

/** A project with its website tools in place, as the app leaves it once the preview has run. */
async function makeProject(name: string): Promise<string> {
  const dir = temp(name);
  const created = await ProjectSession.create(dir, createStarterState('blank', name, false));
  await created.close();
  const pkg = '{"name":"site","type":"module"}';
  writeFileSync(join(dir, 'package.json'), pkg);
  writeFileSync(join(dir, 'vite.config.js'), 'export default {};');
  mkdirSync(join(dir, 'node_modules/@sveltejs/kit'), { recursive: true });
  writeFileSync(join(dir, 'node_modules/@sveltejs/kit/package.json'), '{"name":"@sveltejs/kit"}');
  mkdirSync(join(dir, 'node_modules/.bin'));
  symlinkSync('../@sveltejs/kit/package.json', join(dir, 'node_modules/.bin/kit'));
  writeFileSync(
    join(dir, '.siteorigin/cache/deps.json'),
    JSON.stringify({ lockHash: sha('' + pkg), preparedAt: '2026-01-01T00:00:00.000Z' })
  );
  return dir;
}

function controller() {
  const c = new Controller(() => null);
  const view = editorView();
  c.send = (channel: string, payload?: unknown) => void view(channel, payload);
  controllers.push(c);
  return c;
}

/** A project in Recent projects, trusted, opened once and closed again: Welcome is shown with its card on it. */
async function recentProject(c: InstanceType<typeof Controller>, name: string): Promise<string> {
  const dir = await makeProject(name);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
  expect((await c.closeProject()).ok).toBe(true);
  await until(() => workers.every((w) => w.exited), 'the preview to stop');
  return dir;
}

const lockPath = (dir: string) => join(dir, '.siteorigin/lock.json');
const forkedIn = (dir: string) => workers.filter((w) => w.cwd === dir);
const running = () => workers.filter((w) => !w.exited);
const serving = (c: InstanceType<typeof Controller>) => c.dev?.url ?? null;

/** Every file in the project with its bytes and time, node_modules aside: what "left as it was" compares. */
function files(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (at: string) => {
    for (const e of readdirSync(at, { withFileTypes: true })) {
      const p = join(at, e.name);
      if (e.name === 'node_modules') continue;
      if (e.isDirectory()) walk(p);
      else out[relative(dir, p)] = `${statSync(p).mtimeMs} ${readFileSync(p, 'utf8')}`;
    }
  };
  walk(dir);
  return out;
}

describe('pointing at a recent project on Welcome', () => {
  it('starts its preview under its lock, and opening it takes that same server over', async () => {
    const c = controller();
    const dir = await recentProject(c, 'warm');
    const before = workers.length;
    c.warm(dir);
    await until(() => forkedIn(dir).length === 2, 'the warm start to fork');
    const warm = workers.at(-1)!;
    // Its lock is this app's while it runs, so no other app can open the folder meanwhile.
    expect(existsSync(lockPath(dir))).toBe(true);
    expect((await c.open(dir)).ok).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
    // No other server was started: the one forked when it was pointed at is the one serving.
    expect(workers.length).toBe(before + 1);
    expect(warm.exited).toBe(false);
    expect(serving(c)).toBe(`http://127.0.0.1:${workers.indexOf(warm) + 1}`);
    // Pointing at a card while a project is open starts nothing.
    c.warm(dir);
    await new Promise((r) => setTimeout(r, 50));
    expect(workers.length).toBe(before + 1);
    expect(c.isWarm).toBe(false);
  });

  it('starts afresh when the opening’s publication changes the files the warm server read', async () => {
    const c = controller();
    const dir = await recentProject(c, 'changed');
    // A generated file gone from the folder: the opening writes it again, after the warm server has started.
    const manifest = JSON.parse(readFileSync(join(dir, 'siteorigin/generated-manifest.json'), 'utf8')) as { files: Record<string, string> };
    const gone = Object.keys(manifest.files).find((f) => f.startsWith('src/routes/'))!;
    rmSync(join(dir, gone));
    c.warm(dir);
    await until(() => forkedIn(dir).length === 2, 'the warm start to fork');
    const warm = workers.at(-1)!;
    expect((await c.open(dir)).ok).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'ready' && warm.exited, 'the preview');
    expect(existsSync(join(dir, gone))).toBe(true);
    // Stopped and replaced by one started after the files landed.
    expect(forkedIn(dir)).toHaveLength(3);
    expect(workers.at(-1)!.exited).toBe(false);
    expect(serving(c)).toBe(`http://127.0.0.1:${workers.length}`);
  });

  it('runs one at a time: another card replaces it once its process has exited and its lock gone, and leaving stops it', async () => {
    const c = controller();
    const a = await recentProject(c, 'a');
    const b = await recentProject(c, 'b');
    const lockGoneWhenForked: boolean[] = [];
    env.onFork = (cwd) => void (cwd === b && lockGoneWhenForked.push(!existsSync(lockPath(a)) && running().length === 1));
    c.warm(a);
    await until(() => forkedIn(a).length === 2, 'the warm start of a');
    c.warm(b);
    await until(() => forkedIn(b).length === 2, 'the warm start of b');
    expect(lockGoneWhenForked).toEqual([true]);
    expect(forkedIn(a).every((w) => w.exited)).toBe(true);
    expect(running()).toHaveLength(1);
    // The same card again changes nothing.
    c.warm(b);
    await new Promise((r) => setTimeout(r, 30));
    expect(forkedIn(b)).toHaveLength(2);
    c.warm(null);
    await until(() => !c.isWarm, 'the warm start to end');
    expect(running()).toHaveLength(0);
    expect(existsSync(lockPath(b))).toBe(false);
  });

  it('leaves a project pointed at but never opened as it was', async () => {
    const c = controller();
    const dir = await recentProject(c, 'untouched');
    // Its files settle, so a write in the same millisecond would still show in their times.
    await new Promise((r) => setTimeout(r, 20));
    const before = files(dir);
    c.warm(dir);
    await until(() => forkedIn(dir).length === 2, 'the warm start to fork');
    c.warm(null);
    await until(() => !c.isWarm, 'the warm start to end');
    expect(files(dir)).toEqual(before);
  });

  it('stops when a different project is opened, which opens as before', async () => {
    const c = controller();
    const a = await recentProject(c, 'pointed');
    const b = await recentProject(c, 'clicked');
    c.warm(a);
    await until(() => forkedIn(a).length === 2, 'the warm start to fork');
    expect((await c.open(b)).ok).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
    await until(() => forkedIn(a).every((w) => w.exited) && !existsSync(lockPath(a)), 'the warm start to stop');
    expect(c.session?.dir).toBe(b);
    expect(forkedIn(b).at(-1)!.exited).toBe(false);
  });

  it('stops when its folder is moved before the click, which says the project is not there, as before', async () => {
    const c = controller();
    const dir = await recentProject(c, 'moved');
    c.warm(dir);
    await until(() => forkedIn(dir).length === 2, 'the warm start to fork');
    const moved = `${dir}-moved`;
    dirs.push(moved);
    renameSync(dir, moved);
    const r = await c.open(dir);
    expect(r.ok).toBe(false);
    await until(() => !c.isWarm, 'the warm start to end');
    expect(running()).toHaveLength(0);
    expect(c.session).toBeNull();
  });

  it('is missed, never waited for, by an open that comes while its checks are still running', async () => {
    const c = controller();
    const dir = await recentProject(c, 'early-click');
    c.warm(dir);
    expect((await c.open(dir)).ok).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
    await until(() => !c.isWarm, 'the warm start to end');
    // Only the opening's own server runs, under the opening's lock.
    expect(running()).toHaveLength(1);
    expect(serving(c)).toBe(`http://127.0.0.1:${workers.indexOf(running()[0]) + 1}`);
    expect(await c.session!.stillOwner()).toBe(true);
  });

  it('stops at once when another app takes its lock', async () => {
    const c = controller();
    const dir = await recentProject(c, 'taken');
    c.warm(dir);
    await until(() => forkedIn(dir).length === 2, 'the warm start to fork');
    partOf<{ warmed: { lease: InstanceType<typeof ProjectSession> } | null }>(c, 'earlyStarts').warmed!.lease.emit('lock-lost');
    await until(() => !c.isWarm, 'the warm start to end');
    expect(running()).toHaveLength(0);
  });

  it('stops, and lets its lock go, when the app quits', async () => {
    const c = controller();
    const dir = await recentProject(c, 'quit');
    c.warm(dir);
    await until(() => forkedIn(dir).length === 2, 'the warm start to fork');
    expect(c.isWarm).toBe(true);
    c.quitting = true;
    await c.close();
    expect(running()).toHaveLength(0);
    expect(existsSync(lockPath(dir))).toBe(false);
    expect(c.isWarm).toBe(false);
  });

  describe('the texts its format scan read (#4400)', () => {
    /** Every scan a warm start makes, made to keep what it reads from files changed before it (settleMs 0). */
    function keptScans(): InstanceType<typeof KeptScan>[] {
      const scans: InstanceType<typeof KeptScan>[] = [];
      const real = ProjectSession.previewBeforeOpen.bind(ProjectSession);
      vi.spyOn(ProjectSession, 'previewBeforeOpen').mockImplementation(async (d: string, keep?: InstanceType<typeof KeptScan>) => {
        if (keep) {
          keep.settleMs = 0;
          scans.push(keep);
        }
        return real(d, keep);
      });
      return scans;
    }

    it('are handed to the open that takes it over, once, and none are held after', async () => {
      const c = controller();
      const dir = await recentProject(c, 'scan-taken');
      await new Promise((r) => setTimeout(r, 20));
      const scans = keptScans();
      // What each open was handed, as it was handed (the open lets the texts go once its scan is done).
      const opened: Array<string[] | null> = [];
      const open = ProjectSession.open.bind(ProjectSession);
      vi.spyOn(ProjectSession, 'open').mockImplementation((d, id, opts) => {
        opened.push(opts?.scanned ? [...opts.scanned.keys()] : null);
        return open(d, id, opts);
      });
      c.warm(dir);
      await until(() => forkedIn(dir).length === 2, 'the warm start to fork');
      expect(scans).toHaveLength(1);
      const kept = scans[0].size;
      expect(kept).toBeGreaterThan(4);
      expect((await c.open(dir)).ok).toBe(true);
      // The open had its scan's texts, every page among them.
      expect(opened).toHaveLength(1);
      const handed = opened[0]!;
      // Every one of them, the pages among them.
      expect(handed).toHaveLength(kept);
      expect(handed.some((rel) => rel.startsWith('siteorigin/pages/'))).toBe(true);
      expect(scans[0].size).toBe(0);
      expect(scans[0].take()).toBeNull();
    });

    it('are let go when the pointer leaves, another card replaces it, or it ends any other way', async () => {
      const c = controller();
      const a = await recentProject(c, 'scan-left');
      const b = await recentProject(c, 'scan-next');
      await new Promise((r) => setTimeout(r, 20));
      const scans = keptScans();
      c.warm(a);
      await until(() => forkedIn(a).length === 2, 'the warm start of a');
      expect(scans[0].size).toBeGreaterThan(0);
      // Another card: the first one's texts go at once.
      c.warm(b);
      expect(scans[0].size).toBe(0);
      await until(() => forkedIn(b).length === 2, 'the warm start of b');
      expect(scans[1].size).toBeGreaterThan(0);
      // The pointer leaves the cards (Welcome's LEAVE_MS): nothing is held.
      c.warm(null);
      expect(scans[1].size).toBe(0);
      await until(() => !c.isWarm, 'the warm start to end');
      // Its lock taken by another app.
      c.warm(a);
      await until(() => forkedIn(a).length === 3, 'the warm start of a again');
      expect(scans[2].size).toBeGreaterThan(0);
      partOf<{ warmed: { lease: InstanceType<typeof ProjectSession> } | null }>(c, 'earlyStarts').warmed!.lease.emit('lock-lost');
      expect(scans[2].size).toBe(0);
      await until(() => !c.isWarm, 'the warm start to end');
    });

    it('are let go when another project is opened', async () => {
      const c = controller();
      const a = await recentProject(c, 'scan-pointed');
      const b = await recentProject(c, 'scan-clicked');
      await new Promise((r) => setTimeout(r, 20));
      const scans = keptScans();
      c.warm(a);
      await until(() => forkedIn(a).length === 2, 'the warm start to fork');
      expect(scans[0].size).toBeGreaterThan(0);
      expect((await c.open(b)).ok).toBe(true);
      expect(scans[0].size).toBe(0);
      expect(scans[0].take()).toBeNull();
    });
  });

  it('stops when the window closes, and starts nothing while there is none', async () => {
    const c = controller();
    const dir = await recentProject(c, 'windowless');
    c.warm(dir);
    await until(() => forkedIn(dir).length === 2, 'the warm start to fork');
    c.windowClosed();
    await until(() => !c.isWarm, 'the warm start to end');
    expect(running()).toHaveLength(0);
    c.warm(`${dir}/`);
    c.warm(dir);
    await new Promise((r) => setTimeout(r, 50));
    expect(forkedIn(dir)).toHaveLength(2);
  });
});

describe('what the warm start guards against', () => {
  it('forks only once every one it replaced has exited, however many cards came between', async () => {
    const c = controller();
    const a = await recentProject(c, 'first');
    const b = await recentProject(c, 'second');
    const third = await recentProject(c, 'third');
    c.warm(a);
    await until(() => forkedIn(a).length === 2, 'the warm start of the first');
    let letGo!: () => void;
    env.exitGate = new Promise((r) => (letGo = r));
    const aliveWhenForked: number[] = [];
    env.onFork = (cwd) => void (cwd === third && aliveWhenForked.push(running().length));
    c.warm(b);
    await new Promise((r) => setTimeout(r, 20));
    c.warm(third);
    await new Promise((r) => setTimeout(r, 100));
    // The first is still going: nothing else has forked.
    expect(forkedIn(b)).toHaveLength(1);
    expect(forkedIn(third)).toHaveLength(1);
    letGo();
    await until(() => forkedIn(third).length === 2, 'the warm start of the third');
    expect(aliveWhenForked).toEqual([1]);
    expect(forkedIn(b)).toHaveLength(1);
    expect(existsSync(lockPath(a))).toBe(false);
    expect(existsSync(lockPath(b))).toBe(false);
  });

  it('stops within a moment when another app unlocks the project, leaving that app’s lock', async () => {
    const c = controller();
    const dir = await recentProject(c, 'unlocked');
    c.warm(dir);
    await until(() => forkedIn(dir).length === 2, 'the warm start to fork');
    // Another app's Unlock replaces the lock: no heartbeat is due for a while yet.
    const theirs = JSON.stringify({
      pid: process.pid,
      host: 'elsewhere',
      instance: 'another',
      token: 'beef',
      started: new Date().toISOString()
    });
    writeFileSync(lockPath(dir), theirs);
    await until(() => !c.isWarm, 'the warm start to notice');
    expect(running()).toHaveLength(0);
    expect(readFileSync(lockPath(dir), 'utf8')).toBe(theirs);
  });

  it('forks nothing when another app unlocks the project between taking its lock and the fork', async () => {
    const c = controller();
    const dir = await recentProject(c, 'unlocked-early');
    const theirs = JSON.stringify({
      pid: process.pid,
      host: 'elsewhere',
      instance: 'another',
      token: 'cafe',
      started: new Date().toISOString()
    });
    const real = ProjectSession.lease.bind(ProjectSession);
    vi.spyOn(ProjectSession, 'lease').mockImplementation(async (d: string, id: string) => {
      const lease = await real(d, id);
      writeFileSync(lockPath(d), theirs);
      return lease;
    });
    c.warm(dir);
    await until(() => !c.isWarm, 'the warm start to give up');
    expect(forkedIn(dir)).toHaveLength(1);
    expect(readFileSync(lockPath(dir), 'utf8')).toBe(theirs);
  });

  it('lets an open of a folder wait for a lock still being written there by a warm start called off, so it opens writable', async () => {
    const c = controller();
    const a = await recentProject(c, 'half-written');
    const b = await recentProject(c, 'replacing');
    let write!: () => void;
    const gate = new Promise<void>((r) => (write = r));
    let held = false;
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, 'open').mockImplementation(async (...args: Parameters<typeof fsp.open>) => {
      const handle = await open(...args);
      // The warm start's lock in the first folder is made, and its body written only once the test lets it.
      if (!held && args[1] === 'wx' && String(args[0]) === lockPath(a)) {
        held = true;
        const writeFile = handle.writeFile.bind(handle);
        handle.writeFile = (async (data: string) => {
          await gate;
          return writeFile(data);
        }) as typeof handle.writeFile;
      }
      return handle;
    });
    c.warm(a);
    await until(() => held, 'the warm start to make its lock');
    // Another card replaces it, and the first is clicked while its lock is still empty.
    c.warm(b);
    const opening = c.open(a);
    await new Promise((r) => setTimeout(r, 50));
    write();
    expect((await opening).ok).toBe(true);
    expect(c.session?.dir).toBe(a);
    expect(c.session?.readOnly).toBeFalsy();
    await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
  });

  it('keeps an open waiting for a lock still being written when the same card is pointed at again meanwhile', async () => {
    const c = controller();
    const a = await recentProject(c, 'again');
    const b = await recentProject(c, 'between');
    let write!: () => void;
    const gate = new Promise<void>((r) => (write = r));
    let held = false;
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, 'open').mockImplementation(async (...args: Parameters<typeof fsp.open>) => {
      const handle = await open(...args);
      if (!held && args[1] === 'wx' && String(args[0]) === lockPath(a)) {
        held = true;
        const writeFile = handle.writeFile.bind(handle);
        handle.writeFile = (async (data: string) => {
          await gate;
          return writeFile(data);
        }) as typeof handle.writeFile;
      }
      return handle;
    });
    c.warm(a);
    await until(() => held, 'the warm start to make its lock');
    c.warm(b);
    await new Promise((r) => setTimeout(r, 20));
    c.warm(a);
    await new Promise((r) => setTimeout(r, 20));
    const opening = c.open(a);
    await new Promise((r) => setTimeout(r, 50));
    write();
    expect((await opening).ok).toBe(true);
    expect(c.session?.dir).toBe(a);
    expect(c.session?.readOnly).toBeFalsy();
  });

  it('starts nothing for a project a CLI change was cut short in after the checks, before the lock was taken (#4576)', async () => {
    const c = controller();
    const dir = await recentProject(c, 'cli-cut-short');
    const real = ProjectSession.lease.bind(ProjectSession);
    vi.spyOn(ProjectSession, 'lease').mockImplementation(async (d: string, id: string) => {
      // A siteorigin command ran between the checks and the lease, and was stopped part way: its record is left.
      mkdirSync(join(d, '.siteorigin', 'cli-journal'), { recursive: true });
      writeFileSync(
        join(d, '.siteorigin', 'cli-journal', 'pending.json'),
        JSON.stringify({ schemaVersion: 1, id: 'cafe', action: 'apply', files: [] })
      );
      return real(d, id);
    });
    c.warm(dir);
    await until(() => !c.isWarm, 'the warm start to give up');
    expect(forkedIn(dir)).toHaveLength(1);
    expect(existsSync(lockPath(dir))).toBe(false);
  });

  it('never runs a configuration changed while its checks were running', async () => {
    const c = controller();
    const dir = await recentProject(c, 'edited');
    const real = ProjectSession.previewBeforeOpen.bind(ProjectSession);
    vi.spyOn(ProjectSession, 'previewBeforeOpen').mockImplementation(async (d: string, keep?: InstanceType<typeof KeptScan>) => {
      // An editor saves the configuration after it was found trusted.
      writeFileSync(join(d, 'vite.config.js'), 'export default { plugins: [] };');
      return real(d, keep);
    });
    c.warm(dir);
    await until(() => !c.isWarm, 'the warm start to give up');
    expect(forkedIn(dir)).toHaveLength(1);
    expect(existsSync(lockPath(dir))).toBe(false);
  });

  it('is not taken over when an environment file changed after it started, and one of the open’s own serves', async () => {
    const c = controller();
    const dir = await recentProject(c, 'env');
    c.warm(dir);
    await until(() => forkedIn(dir).length === 2, 'the warm start to fork');
    const warm = workers.at(-1)!;
    writeFileSync(join(dir, '.env.local'), 'PUBLIC_GREETING=hello\n');
    expect((await c.open(dir)).ok).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'ready' && warm.exited && forkedIn(dir).length === 3, 'the preview');
    expect(serving(c)).toBe(`http://127.0.0.1:${workers.length}`);
  });

  it('counts as running while an open has taken it, and stops if let go before the open gives it its server', async () => {
    const c = controller();
    const dir = await recentProject(c, 'handover');
    c.warm(dir);
    await until(() => forkedIn(dir).length === 2, 'the warm start to fork');
    const warm = workers.at(-1)!;
    let reading!: () => void;
    let reached = false;
    const gate = new Promise<void>((r) => (reading = r));
    const proto = ProjectSession.prototype as unknown as { loadSavedCopies(): Promise<void> };
    const real = proto.loadSavedCopies;
    vi.spyOn(proto, 'loadSavedCopies').mockImplementation(async function (this: unknown) {
      reached = true;
      await gate;
      return real.call(this);
    });
    const opening = c.open(dir);
    await until(() => reached, 'the open to be reading the project');
    // A quit now waits for it (the quick way out is only for an app with nothing running).
    expect(c.isWarm).toBe(true);
    await c.dropWarm();
    expect(warm.exited).toBe(true);
    reading();
    expect((await opening).ok).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
    expect(c.isWarm).toBe(false);
    expect(running()).toHaveLength(1);
    expect(running()[0]).not.toBe(warm);
  });

  it('warms a project whose component previews were all removed again', async () => {
    const c = controller();
    const dir = await recentProject(c, 'previews-gone');
    // Removing each preview leaves their folder behind, empty.
    mkdirSync(join(dir, '.siteorigin/cache/dev/isolated'), { recursive: true });
    c.warm(dir);
    await until(() => forkedIn(dir).length === 2, 'the warm start to fork');
  });
});

describe('a project whose open would not start its preview without asking', () => {
  type Spoil = (dir: string) => void;
  const cases: Array<[string, Spoil]> = [
    [
      'its configuration changed since it was trusted',
      (dir) => writeFileSync(join(dir, 'vite.config.js'), 'export default { plugins: [] };')
    ],
    ['its website tools need setting up', (dir) => rmSync(join(dir, '.siteorigin/cache/deps.json'))],
    [
      'it is open in another app',
      (dir) =>
        writeFileSync(
          lockPath(dir),
          JSON.stringify({ pid: process.pid, host: 'elsewhere', instance: 'another', token: 'abc', started: new Date().toISOString() })
        )
    ],
    [
      'it is from a newer version',
      (dir) => {
        const m = JSON.parse(readFileSync(join(dir, 'siteorigin.project.json'), 'utf8')) as { schemaVersion: number };
        writeFileSync(join(dir, 'siteorigin.project.json'), JSON.stringify({ ...m, schemaVersion: m.schemaVersion + 100 }));
      }
    ],
    [
      'a page is from a newer version',
      (dir) => {
        const page = readdirSync(join(dir, 'siteorigin/pages')).find((f) => f.endsWith('.json'))!;
        const doc = JSON.parse(readFileSync(join(dir, 'siteorigin/pages', page), 'utf8')) as { schemaVersion: number };
        writeFileSync(join(dir, 'siteorigin/pages', page), JSON.stringify({ ...doc, schemaVersion: doc.schemaVersion + 100 }));
      }
    ],
    ['its manifest cannot be read', (dir) => writeFileSync(join(dir, 'siteorigin.project.json'), '{"schemaVersion": 1, "name": "Half')],
    ['a document its open needs is missing', (dir) => rmSync(join(dir, 'siteorigin/tokens.json'))],
    [
      'a document its open needs is a link out of the project',
      (dir) => {
        const outside = join(dir, '..', `${relative(join(dir, '..'), dir)}-tokens.json`);
        dirs.push(outside);
        renameSync(join(dir, 'siteorigin/tokens.json'), outside);
        symlinkSync(outside, join(dir, 'siteorigin/tokens.json'));
      }
    ],
    [
      'its theme is not installed',
      (dir) => {
        const site = JSON.parse(readFileSync(join(dir, 'siteorigin/site.json'), 'utf8')) as Record<string, unknown>;
        writeFileSync(join(dir, 'siteorigin/site.json'), JSON.stringify({ ...site, themeId: 'no-such-theme' }));
      }
    ],
    ['it has an interrupted save to finish', (dir) => writeFileSync(join(dir, '.siteorigin/journal.json'), '{}')],
    [
      'it has an interrupted assistant run to finish',
      (dir) => {
        mkdirSync(join(dir, '.siteorigin/sessions'), { recursive: true });
        writeFileSync(join(dir, '.siteorigin/sessions/active-run.json'), '{}');
      }
    ],
    ['library files are kept aside for drafts', (dir) => mkdirSync(join(dir, 'siteorigin/draft-assets/photos'), { recursive: true })],
    ['its own code’s markers are held for its opening', (dir) => writeFileSync(join(dir, 'siteorigin/code-markers.json'), '{}')],
    [
      'component previews an earlier run left are there',
      (dir) => mkdirSync(join(dir, '.siteorigin/cache/dev/isolated/x'), { recursive: true })
    ],
    ['its folder is gone', (dir) => rmSync(dir, { recursive: true, force: true })]
  ];
  for (const [why, spoil] of cases)
    it(`is never warmed when ${why}`, async () => {
      const c = controller();
      const dir = await recentProject(c, 'spoiled');
      spoil(dir);
      await new Promise((r) => setTimeout(r, 20));
      const before = existsSync(dir) ? files(dir) : null;
      c.warm(dir);
      await until(() => !c.isWarm, 'the warm start to give up');
      expect(forkedIn(dir)).toHaveLength(1);
      expect(running()).toHaveLength(0);
      if (before) expect(files(dir)).toEqual(before);
    });

  // #3413: its files are downloaded by the open, many at once, never read one after another for a card pointed at.
  it('is never warmed when a cloud drive left some of its files in the cloud only, and reads none of them', async () => {
    const c = controller();
    const dir = await recentProject(c, 'offloaded');
    const looked: string[] = [];
    const downloaded: string[] = [];
    // Some of its files in the cloud only, then a folder whose look stalls (null), as a drive that cannot be reached.
    let answer: string[] | null = [join(dir, 'vite.config.js')];
    setCloudFiles({
      cloudOnly: async () => false,
      keepLocal: async () => true,
      marked: async () => false,
      cloudOnlyFiles: async (at, opts) => (looked.push(`${at}${opts?.first ? ' first' : ''}`), answer),
      download: async (file) => (downloaded.push(file), true)
    });
    const read = vi.spyOn(fsp, 'readFile');
    try {
      c.warm(dir);
      await until(() => !c.isWarm, 'the warm start to give up');
      answer = null;
      c.warm(null);
      c.warm(dir);
      await until(() => looked.length === 2 && !c.isWarm, 'the second warm start to give up');
      expect(looked).toEqual([`${dir} first`, `${dir} first`]);
      expect(downloaded).toEqual([]);
      expect(forkedIn(dir)).toHaveLength(1);
      expect(existsSync(lockPath(dir))).toBe(false);
      // Its configuration (trust) was never read.
      expect(read.mock.calls.filter(([p]) => typeof p === 'string' && p.startsWith(dir))).toEqual([]);
    } finally {
      read.mockRestore();
      setCloudFiles(null);
    }
  });

  it('has its preview’s output folder made and marked while empty before any server is forked into it, opened or pointed at (#3437)', async () => {
    const marks: Array<{ dir: string; entries: number; forked: number }> = [];
    /** Holds the next mark of the output folder until it is let go: a mark still being made. */
    let gate: Promise<void> | null = null;
    setCloudFiles({
      cloudOnly: async () => false,
      keepLocal: async (...found) => {
        found.forEach((d) => marks.push({ dir: d, entries: readdirSync(d).length, forked: workers.length }));
        if (found.some((d) => d.endsWith('.svelte-kit'))) await gate;
        return true;
      },
      marked: async () => null,
      cloudOnlyFiles: async () => [],
      download: async () => true
    });
    try {
      const c = controller();
      const dir = await makeProject('output');
      const output = join(dir, '.svelte-kit');
      expect(existsSync(output)).toBe(false);
      let release!: () => void;
      gate = new Promise<void>((r) => (release = r));
      const opened = c.trustAndOpen(dir);
      await until(() => marks.some((m) => m.dir === output), 'the mark to be asked for');
      await new Promise((r) => setTimeout(r, 50));
      expect(forkedIn(dir)).toHaveLength(0);
      release();
      gate = null;
      expect((await opened).ok).toBe(true);
      await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
      expect(marks.filter((m) => m.dir === output)).toEqual([{ dir: output, entries: 0, forked: 0 }]);
      expect((await c.closeProject()).ok).toBe(true);
      await until(() => workers.every((w) => w.exited), 'the preview to stop');
      // Gone since: pointed at on Welcome, it is made and marked again before the warm server is forked, which waits
      // for the mark.
      rmSync(output, { recursive: true });
      const before = workers.length;
      gate = new Promise<void>((r) => (release = r));
      c.warm(dir);
      await until(() => marks.filter((m) => m.dir === output).length === 2, 'the mark to be asked for');
      await new Promise((r) => setTimeout(r, 50));
      expect(forkedIn(dir)).toHaveLength(1);
      release();
      gate = null;
      await until(() => forkedIn(dir).length === 2, 'the warm start to fork');
      expect(marks.filter((m) => m.dir === output)).toEqual([
        { dir: output, entries: 0, forked: 0 },
        { dir: output, entries: 0, forked: before }
      ]);
      // There already, it is never marked again.
      expect((await c.open(dir)).ok).toBe(true);
      await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
      expect(marks.filter((m) => m.dir === output)).toHaveLength(2);
    } finally {
      setCloudFiles(null);
    }
  });

  it('is never warmed, nor started early as it opens, while macOS’s check was stuck on its native binaries; the open starts it once (#3439)', async () => {
    const c = controller();
    const held = await recentProject(c, 'held');
    const fine = await recentProject(c, 'fine');
    env.stuck = [held];
    const file = startTrace(temp('trace'));
    try {
      c.warm(held);
      await until(() => !c.isWarm, 'the warm start to give up');
      expect(forkedIn(held)).toHaveLength(1);
      expect(existsSync(lockPath(held))).toBe(false);
      // Another project is warmed as usual.
      c.warm(fine);
      await until(() => forkedIn(fine).length === 2, 'the other project to warm');
      c.warm(null);
      await until(() => !c.isWarm, 'the other project’s warm start to stop');
      // Opened, its one start is the open's own, after the opening's checks, not one forked while it opens.
      expect((await c.open(held)).ok).toBe(true);
      await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
      expect(forkedIn(held)).toHaveLength(2);
      const said = readFileSync(file, 'utf8');
      expect(said).toContain('warm start skipped: macOS’s check of its native binaries was stuck');
      expect(said).toContain('early start skipped: macOS’s check of its native binaries was stuck');
    } finally {
      stopTrace();
    }
  });

  it('is never warmed when it is not in Recent projects', async () => {
    const c = controller();
    await recentProject(c, 'listed');
    // Trusted and set up, but taken off the list.
    const other = await recentProject(c, 'unlisted');
    await removeRecent(other);
    c.warm(other);
    await until(() => !c.isWarm, 'the warm start to give up');
    expect(forkedIn(other)).toHaveLength(1);
    expect(existsSync(lockPath(other))).toBe(false);
  });
});

type Opening = InstanceType<typeof ProjectSession>;
const opening = ProjectSession.prototype as unknown as {
  publishGenerated(this: Opening, initial: boolean, ...rest: unknown[]): Promise<string[]>;
  recoverRestore(this: Opening): Promise<void>;
  reconcileHolds(this: Opening, ...rest: unknown[]): Promise<boolean>;
};

/** Run `begun` as the first publication of the project in `dir` being opened (never its creation's) begins, then hold it until `gate` settles. */
function atOpeningPublication(dir: string, begun: () => void, gate: Promise<void> = Promise.resolve()) {
  const real = opening.publishGenerated;
  let first = true;
  vi.spyOn(opening, 'publishGenerated').mockImplementation(async function (this: Opening, initial: boolean, ...rest: unknown[]) {
    if (!initial && first && this.dir === dir) {
      first = false;
      begun();
      await gate;
    }
    return real.call(this, initial, ...rest);
  });
}

type EarlyPreviews = {
  earlyChecks(dir: string, off: () => boolean): Promise<unknown>;
  checkRuntime(...args: unknown[]): void;
  prepareRuntime(...args: unknown[]): unknown;
};
const earlyStartsOf = (c: InstanceType<typeof Controller>) => partOf<EarlyPreviews>(c, 'earlyStarts');

/**
 * Run `then` once the open of the project in `dir` has found its documents sound, and the checks made for the preview
 * started while it opens have finished with something found (`found`, false when they never did): after those checks,
 * before that start's last look.
 */
function onceChecked(c: InstanceType<typeof Controller>, dir: string, then: () => unknown) {
  const earlyStarts = earlyStartsOf(c);
  const checks = earlyStarts.earlyChecks.bind(earlyStarts);
  const seen = { found: false };
  let found = false;
  vi.spyOn(earlyStarts, 'earlyChecks').mockImplementation(async (at, off) => {
    const result = await checks(at, off);
    if (at === dir && result) found = true;
    return result;
  });
  const real = opening.reconcileHolds;
  let first = true;
  vi.spyOn(opening, 'reconcileHolds').mockImplementation(async function (this: Opening, ...rest: unknown[]) {
    if (first && this.dir === dir) {
      first = false;
      for (let i = 0; i < 200 && !found; i++) await new Promise((r) => setTimeout(r, 10));
      seen.found = found;
      await then();
    }
    return real.apply(this, rest);
  });
  return seen;
}

/** What the app has traced since this was called: read again with each call of the function it returns. */
function traced(): () => string {
  const file = startTrace(temp('trace'));
  return () => readFileSync(file, 'utf8');
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cleanRecord = (dir: string) => join(dir, '.siteorigin/cache/dev/.clean-hashes.json');
const theirLock = () =>
  JSON.stringify({ pid: 1, host: 'other.local', instance: 'other', token: 'theirs', started: new Date().toISOString() });

describe('the preview started while a project opens (#4396)', () => {
  afterEach(() => stopTrace());

  it('is forked before the opening’s publication begins, and the start takes that same server over', async () => {
    const c = controller();
    const dir = await makeProject('early');
    // Previewed before: its output folder is there, so the start has nothing to write first.
    mkdirSync(join(dir, '.svelte-kit'));
    const events: string[] = [];
    env.onFork = (cwd) => void (cwd === dir && events.push('fork'));
    const checks = onceChecked(c, dir, () => events.push('sound'));
    atOpeningPublication(dir, () => events.push('publish'));
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
    expect(checks.found).toBe(true);
    expect(events).toEqual(['sound', 'fork', 'publish']);
    expect(forkedIn(dir)).toHaveLength(1);
    expect(forkedIn(dir)[0].exited).toBe(false);
    expect(serving(c)).toBe(`http://127.0.0.1:${workers.indexOf(forkedIn(dir)[0]) + 1}`);
  });

  it('is forked before the publication of a project opened in place of another, which waits for it, and is taken over', async () => {
    const c = controller();
    const before = await makeProject('before');
    expect((await c.trustAndOpen(before)).ok).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'ready', 'the first project’s preview');
    const dir = await makeProject('switched');
    mkdirSync(join(dir, '.svelte-kit'));
    const said = traced();
    const events: string[] = [];
    env.onFork = (cwd) => void (cwd === dir && events.push('fork'));
    const checks = onceChecked(c, dir, () => events.push('sound'));
    atOpeningPublication(dir, () => events.push('publish'));
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    await until(
      () => forkedIn(dir).length > 0 && serving(c) === `http://127.0.0.1:${workers.indexOf(forkedIn(dir)[0]) + 1}`,
      'its preview'
    );
    expect(checks.found).toBe(true);
    expect(events, said()).toEqual(['sound', 'fork', 'publish']);
    expect(forkedIn(dir)).toHaveLength(1);
  });

  it('looks at the configuration and website tools while the documents are read, before the open has found them sound', async () => {
    const c = controller();
    const dir = await makeProject('overlap');
    const seen: boolean[] = [];
    const real = opening.recoverRestore;
    vi.spyOn(opening, 'recoverRestore').mockImplementation(async function (this: Opening) {
      // Given every chance to: checks that begin only once the open's own are done never come.
      for (let i = 0; i < 50 && !env.toolsLooked.includes(dir); i++) await sleep(10);
      seen.push(env.toolsLooked.includes(dir));
      return real.call(this);
    });
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
    expect(seen[0]).toBe(true);
    expect(forkedIn(dir)).toHaveLength(1);
  });

  it('is not taken over when an environment file changed after it was forked, and one of the open’s own serves', async () => {
    const c = controller();
    const dir = await makeProject('early-env');
    mkdirSync(join(dir, '.svelte-kit'));
    let release!: () => void;
    let early = -1;
    atOpeningPublication(dir, () => (early = forkedIn(dir).length), new Promise<void>((r) => (release = r)));
    try {
      const opened = c.trustAndOpen(dir);
      await until(() => early === 1, 'the early start to fork before the publication');
      writeFileSync(join(dir, '.env.local'), 'PUBLIC_GREETING=hello\n');
      release();
      expect((await opened).ok).toBe(true);
      await until(() => c.snapshot()?.runtime.state === 'ready' && forkedIn(dir)[0].exited && forkedIn(dir).length === 2, 'the preview');
      expect(serving(c)).toBe(`http://127.0.0.1:${workers.length}`);
    } finally {
      release();
    }
  });

  it('is not taken over when an environment file changes while its takeover is checked', async () => {
    const c = controller();
    const dir = await makeProject('early-env-late');
    mkdirSync(join(dir, '.svelte-kit'));
    // The look at the tools the takeover makes once the publication is done: after the server was forked.
    env.onToolsLooked = (at) => {
      if (at !== dir || forkedIn(dir).length !== 1) return;
      env.onToolsLooked = null;
      writeFileSync(join(dir, '.env.local'), 'PUBLIC_GREETING=hello\n');
    };
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'ready' && forkedIn(dir).length === 2, 'the preview');
    expect(forkedIn(dir)[0].exited).toBe(true);
    expect(serving(c)).toBe(`http://127.0.0.1:${workers.length}`);
  });

  it('is replaced by nothing when its configuration changes while its takeover is checked, and the start says it changed', async () => {
    const c = controller();
    const dir = await makeProject('early-config-late');
    mkdirSync(join(dir, '.svelte-kit'));
    // The look at the tools the takeover makes once the publication is done: after the server was forked, and after
    // the takeover looked at the configuration's trust.
    env.onToolsLooked = (at) => {
      if (at !== dir || forkedIn(dir).length !== 1) return;
      env.onToolsLooked = null;
      writeFileSync(join(dir, 'vite.config.js'), 'export default { plugins: [] };');
    };
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'error' && forkedIn(dir)[0]?.exited, 'the preview to stop');
    expect(c.snapshot()?.runtime).toMatchObject({ state: 'error', message: TRUST_CHANGED });
    await sleep(100);
    expect(forkedIn(dir)).toHaveLength(1);
  });

  it('forks nothing when the configuration changes after its checks, and the start says it changed', async () => {
    const c = controller();
    const dir = await makeProject('early-config');
    const said = traced();
    const checks = onceChecked(c, dir, () => writeFileSync(join(dir, 'vite.config.js'), 'export default { plugins: [] };'));
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'error', 'the preview to stop');
    expect(c.snapshot()?.runtime).toMatchObject({ state: 'error', message: TRUST_CHANGED });
    expect(checks.found).toBe(true);
    expect(forkedIn(dir)).toHaveLength(0);
    expect(said()).toContain('early start skipped: its configuration changed since it was checked');
  });

  it('forks nothing when the configuration changes after its checks to one trusted too, and the start forks for it', async () => {
    const c = controller();
    const dir = await makeProject('early-config-trusted');
    mkdirSync(join(dir, '.svelte-kit'));
    const said = traced();
    const checks = onceChecked(c, dir, async () => {
      writeFileSync(join(dir, 'vite.config.js'), 'export default { plugins: [] };');
      await trust(dir, await configHash(dir));
    });
    let early = -1;
    atOpeningPublication(dir, () => (early = forkedIn(dir).length));
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
    expect(checks.found).toBe(true);
    expect(early).toBe(0);
    expect(forkedIn(dir)).toHaveLength(1);
    expect(said()).toContain('early start skipped: its configuration changed since it was checked');
  });

  it('forks nothing when its configuration stops being trusted after its checks', async () => {
    const c = controller();
    const dir = await makeProject('early-untrusted');
    mkdirSync(join(dir, '.svelte-kit'));
    const said = traced();
    const checks = onceChecked(c, dir, () => untrust(dir));
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'error', 'the preview to stop');
    expect(checks.found).toBe(true);
    expect(forkedIn(dir)).toHaveLength(0);
    expect(said()).toContain('early start skipped: its configuration changed since it was checked');
  });

  it('gives up before the publication, writing nothing, when the website tools found ready have no SvelteKit', async () => {
    const c = controller();
    const dir = await makeProject('early-no-kit');
    // Said to be set up, with no SvelteKit where the server loads it from.
    env.toolsReady = true;
    rmSync(join(dir, 'node_modules/@sveltejs/kit/package.json'));
    const said = traced();
    let output: boolean | null = null;
    atOpeningPublication(dir, () => (output = existsSync(join(dir, '.svelte-kit'))));
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    await until(() => output !== null, 'the opening’s publication');
    expect(output).toBe(false);
    expect(said()).toContain('early start skipped: the website tools have no SvelteKit');
    expect(said()).not.toContain('early start: forking');
  });

  it('forks nothing when the website tools go after its checks, and the start says they need setting up', async () => {
    const c = controller();
    const dir = await makeProject('early-tools');
    const said = traced();
    const checks = onceChecked(c, dir, () => rmSync(join(dir, 'node_modules/@sveltejs/kit/package.json')));
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    // The start's own setup is what runs instead (an install, which these tests refuse).
    await until(() => c.snapshot()?.runtime.state === 'error', 'the preview to stop');
    expect(checks.found).toBe(true);
    expect(forkedIn(dir)).toHaveLength(0);
    expect(said()).toContain('early start skipped: its website tools changed since they were checked');
  });

  it('forks nothing when its record of the generated files goes after its checks, and the start forks once it is written', async () => {
    const c = controller();
    const dir = await makeProject('early-record');
    mkdirSync(join(dir, '.svelte-kit'));
    const said = traced();
    const checks = onceChecked(c, dir, () => rmSync(cleanRecord(dir)));
    let early = -1;
    atOpeningPublication(dir, () => (early = forkedIn(dir).length));
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
    expect(checks.found).toBe(true);
    expect(early).toBe(0);
    expect(forkedIn(dir)).toHaveLength(1);
    expect(existsSync(cleanRecord(dir))).toBe(true);
    expect(said()).toContain('early start skipped: its output folder or its record of generated files is missing');
  });

  it('is not taken over when the opening’s publication writes another record of the generated files than it read', async () => {
    const c = controller();
    const dir = await makeProject('early-stale-record');
    mkdirSync(join(dir, '.svelte-kit'));
    // A record naming none of the project's files: a page the server compiled from it lacks the editor's marks.
    writeFileSync(cleanRecord(dir), '{}');
    let early = -1;
    atOpeningPublication(dir, () => (early = forkedIn(dir).length));
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'ready' && forkedIn(dir).length === 2, 'the preview');
    expect(early).toBe(1);
    expect(forkedIn(dir)[0].exited).toBe(true);
    expect(serving(c)).toBe(`http://127.0.0.1:${workers.length}`);
    expect(readFileSync(cleanRecord(dir), 'utf8')).not.toBe('{}');
  });

  it('forks nothing when its record of the generated files is reached through a link, which its server would not read', async () => {
    const c = controller();
    const dir = await makeProject('early-record-link');
    mkdirSync(join(dir, '.svelte-kit'));
    // The same bytes the publication writes, kept outside the project.
    const outside = join(temp('outside'), 'record.json');
    writeFileSync(outside, readFileSync(cleanRecord(dir)));
    rmSync(cleanRecord(dir));
    symlinkSync(outside, cleanRecord(dir));
    const said = traced();
    let early = -1;
    atOpeningPublication(dir, () => (early = forkedIn(dir).length));
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
    expect(early).toBe(0);
    expect(forkedIn(dir)).toHaveLength(1);
    expect(said()).toContain('early start skipped: its output folder or its record of generated files is missing');
  });

  it('is not taken over when the opening’s publication fails part way, with nothing landed', async () => {
    const c = controller();
    const dir = await makeProject('early-failed');
    mkdirSync(join(dir, '.svelte-kit'));
    // A generated file gone: the publication writes it, after its record of the app's own files and the manifest.
    const route = Object.keys(
      (JSON.parse(readFileSync(join(dir, 'siteorigin/generated-manifest.json'), 'utf8')) as { files: Record<string, string> }).files
    ).find((f) => f.startsWith('src/routes/') && f.endsWith('.svelte'))!;
    rmSync(join(dir, route));
    // It fails claiming that file in the manifest (a full disk, say): the record is written as it was, nothing has landed.
    const target = ProjectSession.prototype as unknown as { writeManifest(this: Opening, ...args: unknown[]): Promise<void> };
    const real = target.writeManifest;
    let failed = -1;
    vi.spyOn(target, 'writeManifest').mockImplementation(async function (this: Opening, ...args: unknown[]) {
      if (failed < 0 && this.dir === dir) {
        failed = forkedIn(dir).length;
        throw new Error('There is no space left on the disk.');
      }
      return real.apply(this, args);
    });
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    await until(() => c.snapshot()?.runtime.state === 'ready' && forkedIn(dir).length === 2, 'the preview');
    expect(failed).toBe(1);
    expect(c.session?.saveUnfinished).toBe(true);
    expect(forkedIn(dir)[0].exited).toBe(true);
    expect(serving(c)).toBe(`http://127.0.0.1:${workers.length}`);
  });

  it('forks nothing when the window closes while it is checked, and starts once a window shows the project', async () => {
    const c = controller();
    const dir = await makeProject('early-window');
    mkdirSync(join(dir, '.svelte-kit'));
    const said = traced();
    const checks = onceChecked(c, dir, () => c.windowClosed());
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    await sleep(100);
    expect(checks.found).toBe(true);
    expect(forkedIn(dir)).toHaveLength(0);
    expect(said()).toContain('early start skipped: no window, or the project is closing');
    c.windowOpened();
    await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
    expect(forkedIn(dir)).toHaveLength(1);
  });

  it('is never started for a project opened read-only, whose preview runs from a copy', async () => {
    const c = controller();
    const dir = await makeProject('early-locked');
    const earlyStarts = earlyStartsOf(c);
    const checkRuntime = vi.spyOn(earlyStarts, 'checkRuntime');
    const prepareRuntime = vi.spyOn(earlyStarts, 'prepareRuntime');
    writeFileSync(
      lockPath(dir),
      JSON.stringify({ pid: process.pid, host: 'elsewhere', instance: 'another', token: 'abc', started: new Date().toISOString() })
    );
    const before = files(dir);
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect(c.session?.readOnly).toBeTruthy();
    await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview of its copy');
    expect(workers).toHaveLength(1);
    expect(forkedIn(dir)).toHaveLength(0);
    expect(checkRuntime).not.toHaveBeenCalled();
    expect(prepareRuntime).not.toHaveBeenCalled();
    expect(files(dir)).toEqual(before);
    expect(JSON.parse(readFileSync(lockPath(dir), 'utf8')).token).toBe('abc');
  });

  it('writes and forks nothing when another app takes the project after its checks', async () => {
    const c = controller();
    const dir = await makeProject('early-taken');
    // A preview an earlier run left, and no output folder yet: both are written to only while the lock is this app's.
    const left = join(dir, '.siteorigin/cache/dev', ISOLATED_DIR, 'left');
    mkdirSync(left, { recursive: true });
    const said = traced();
    const checks = onceChecked(c, dir, () => writeFileSync(lockPath(dir), theirLock()));
    await c.trustAndOpen(dir);
    await until(() => said().includes("early start skipped: the lock is not this app's"), 'the early start to give up');
    await sleep(100);
    expect(checks.found).toBe(true);
    expect(forkedIn(dir)).toHaveLength(0);
    expect(existsSync(left)).toBe(true);
    expect(existsSync(join(dir, '.svelte-kit'))).toBe(false);
    expect(JSON.parse(readFileSync(lockPath(dir), 'utf8')).token).toBe('theirs');
  });

  it('forks nothing when another app takes the project after its checks, with nothing to write first', async () => {
    const c = controller();
    const dir = await makeProject('early-taken-last');
    mkdirSync(join(dir, '.svelte-kit'));
    const said = traced();
    const checks = onceChecked(c, dir, () => writeFileSync(lockPath(dir), theirLock()));
    await c.trustAndOpen(dir);
    await until(() => said().includes("early start skipped: the lock is not this app's"), 'the early start to give up');
    await sleep(100);
    expect(checks.found).toBe(true);
    expect(forkedIn(dir)).toHaveLength(0);
    expect(JSON.parse(readFileSync(lockPath(dir), 'utf8')).token).toBe('theirs');
  });

  it('does not hold the publication up while its checks are still running, and is forked and taken over once they finish', async () => {
    const c = controller();
    const dir = await makeProject('early-slow');
    mkdirSync(join(dir, '.svelte-kit'));
    const earlyStarts = earlyStartsOf(c);
    const checks = earlyStarts.earlyChecks.bind(earlyStarts);
    let letChecks!: () => void;
    const checksHeld = new Promise<void>((r) => (letChecks = r));
    vi.spyOn(earlyStarts, 'earlyChecks').mockImplementation(async (at, off) => {
      const found = await checks(at, off);
      await checksHeld;
      return found;
    });
    let release!: () => void;
    let early = -1;
    // Let go only once the publication has begun: one that waited for them would never begin.
    atOpeningPublication(
      dir,
      () => {
        early = forkedIn(dir).length;
        letChecks();
      },
      new Promise<void>((r) => (release = r))
    );
    try {
      const opened = c.trustAndOpen(dir);
      await until(() => forkedIn(dir).length === 1, 'the early start to fork while the publication is held');
      expect(early).toBe(0);
      release();
      expect((await opened).ok).toBe(true);
      await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
      expect(forkedIn(dir)).toHaveLength(1);
      expect(serving(c)).toBe(`http://127.0.0.1:${workers.indexOf(forkedIn(dir)[0]) + 1}`);
    } finally {
      letChecks();
      release();
    }
  });

  describe('with its output folder’s mark still being made (#3437)', () => {
    let letMark!: () => void;
    beforeEach(() => {
      const held = new Promise<void>((r) => (letMark = r));
      setCloudFiles({
        cloudOnly: async () => false,
        // Only the output folder's: the open's own folders are marked as they always are.
        keepLocal: async (...found) => {
          if (found.some((d) => d.endsWith('.svelte-kit'))) await held;
          return true;
        },
        marked: async () => null,
        cloudOnlyFiles: async () => [],
        download: async () => true
      });
    });
    afterEach(() => {
      letMark();
      setCloudFiles(null);
    });

    it('waits for the mark before it forks, and the publication waits for the fork', async () => {
      const c = controller();
      const dir = await makeProject('early-marking');
      mkdirSync(join(dir, '.svelte-kit'));
      void markMadeFolder(dir, '.svelte-kit');
      const events: string[] = [];
      env.onFork = (cwd) => void (cwd === dir && events.push('fork'));
      const checks = onceChecked(c, dir, () =>
        setTimeout(() => {
          events.push('marked');
          letMark();
        }, 50)
      );
      atOpeningPublication(dir, () => events.push('publish'));
      expect((await c.trustAndOpen(dir)).ok).toBe(true);
      await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
      expect(checks.found).toBe(true);
      expect(events).toEqual(['marked', 'fork', 'publish']);
      expect(forkedIn(dir)).toHaveLength(1);
    });

    it('forks nothing for a project closed while its last look is made', async () => {
      const waitMs = EARLY_FORK_LIMITS.waitMs;
      EARLY_FORK_LIMITS.waitMs = 5000;
      try {
        const c = controller();
        const dir = await makeProject('early-closed');
        mkdirSync(join(dir, '.svelte-kit'));
        void markMadeFolder(dir, '.svelte-kit');
        const checks = onceChecked(c, dir, () => undefined);
        const opened = c.trustAndOpen(dir);
        // Shown before its publication, which waits on the fork, which waits on the mark.
        await until(() => c.session?.dir === dir, 'the project to be shown');
        const closed = c.closeProject();
        await until(() => c.isClosing, 'the close to begin');
        letMark();
        expect((await closed).ok).toBe(true);
        await opened;
        await sleep(100);
        expect(checks.found).toBe(true);
        expect(forkedIn(dir)).toHaveLength(0);
        expect(existsSync(lockPath(dir))).toBe(false);
      } finally {
        EARLY_FORK_LIMITS.waitMs = waitMs;
      }
    });

    it('holds the publication up no longer than its wait when its last look is slow, and is forked and taken over after', async () => {
      const waitMs = EARLY_FORK_LIMITS.waitMs;
      EARLY_FORK_LIMITS.waitMs = 30;
      try {
        const c = controller();
        const dir = await makeProject('early-mark-slow');
        mkdirSync(join(dir, '.svelte-kit'));
        void markMadeFolder(dir, '.svelte-kit');
        const checks = onceChecked(c, dir, () => undefined);
        let early = -1;
        // The mark is let go only once the publication has begun: one that waited for it would never begin.
        atOpeningPublication(dir, () => {
          early = forkedIn(dir).length;
          letMark();
        });
        expect((await c.trustAndOpen(dir)).ok).toBe(true);
        await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
        expect(checks.found).toBe(true);
        expect(early).toBe(0);
        expect(forkedIn(dir)).toHaveLength(1);
        expect(serving(c)).toBe(`http://127.0.0.1:${workers.indexOf(forkedIn(dir)[0]) + 1}`);
      } finally {
        EARLY_FORK_LIMITS.waitMs = waitMs;
      }
    });
  });

  it('is waited for until its process has exited, however long after its stop gives up, before the server replacing it forks', async () => {
    const c = controller();
    const dir = await makeProject('early-exit');
    // The opening's publication writes a file the server started while it opened could have read: it is not taken.
    const route = Object.keys(
      (JSON.parse(readFileSync(join(dir, 'siteorigin/generated-manifest.json'), 'utf8')) as { files: Record<string, string> }).files
    ).find((f) => f.startsWith('src/routes/') && f.endsWith('.svelte'))!;
    rmSync(join(dir, route));
    let release!: () => void;
    let publishing = false;
    atOpeningPublication(dir, () => (publishing = true), new Promise<void>((r) => (release = r)));
    let exit!: () => void;
    env.exitGate = new Promise<void>((r) => (exit = r));
    const giveUp = STOP_LIMITS.giveUpMs;
    STOP_LIMITS.giveUpMs = 20;
    try {
      const opened = c.trustAndOpen(dir);
      await until(() => publishing && forkedIn(dir).length === 1, 'the early start to fork');
      const early = forkedIn(dir)[0];
      release();
      expect((await opened).ok).toBe(true);
      await until(() => early.exiting, 'the early server to be stopped');
      // Long past its stop giving up, and long enough for a start of its own to make its checks.
      for (let i = 0; i < 100 && forkedIn(dir).length === 1; i++) await sleep(20);
      // Still exiting: nothing else is forked in its folder.
      expect(early.exited).toBe(false);
      expect(forkedIn(dir)).toHaveLength(1);
      exit();
      await until(() => c.snapshot()?.runtime.state === 'ready' && forkedIn(dir).length === 2, 'the preview');
      expect(early.exited).toBe(true);
      expect(existsSync(join(dir, route))).toBe(true);
    } finally {
      STOP_LIMITS.giveUpMs = giveUp;
      release();
      exit();
    }
  });

  it('forks nothing for a project whose open fails after its checks began, and lets its lock go', async () => {
    const c = controller();
    const dir = await makeProject('early-theme');
    const earlyStarts = earlyStartsOf(c);
    const checkRuntime = vi.spyOn(earlyStarts, 'checkRuntime');
    const prepareRuntime = vi.spyOn(earlyStarts, 'prepareRuntime');
    const site = JSON.parse(readFileSync(join(dir, 'siteorigin/site.json'), 'utf8')) as Record<string, unknown>;
    writeFileSync(join(dir, 'siteorigin/site.json'), JSON.stringify({ ...site, themeId: 'no-such-theme' }));
    // Opened for inspection instead, with no preview.
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect(c.session?.readOnly).toBeTruthy();
    await sleep(100);
    expect(checkRuntime).toHaveBeenCalled();
    expect(prepareRuntime).not.toHaveBeenCalled();
    expect(workers).toHaveLength(0);
    expect(existsSync(lockPath(dir))).toBe(false);
  });
});

describe('the decisions', () => {
  const warm = { asked: '/p/a', forked: true, ended: false };
  it('reserves the preview pointed at only for an open of that same card, once forked', () => {
    expect(warmForOpen(warm, { dir: '/p/a', folder: false })).toBe('reserve');
    expect(warmForOpen(warm, { dir: '/p/b', folder: false })).toBe('drop');
    // The Open dialog, Open project folder and Find folder… choose a project of their own.
    expect(warmForOpen(warm, { folder: false })).toBe('drop');
    expect(warmForOpen(warm, { dir: '/p/a', folder: true })).toBe('drop');
    expect(warmForOpen(warm, { dir: '/p/a', folder: false, replaces: '/p/a' })).toBe('drop');
    // Still checking, or let go: a miss, never a wait.
    expect(warmForOpen({ ...warm, forked: false }, { dir: '/p/a', folder: false })).toBe('drop');
    expect(warmForOpen({ ...warm, ended: true }, { dir: '/p/a', folder: false })).toBe('drop');
  });

  it('takes over a server only while it is valid for what the opening published', () => {
    const ok = { forked: true, state: 'ready' as const, held: true, landed: 0, readOnly: false };
    expect(earlyTakeable(ok)).toBe(true);
    expect(earlyTakeable({ ...ok, state: 'starting' })).toBe(true);
    // The publication changed files it may have read, was never seen, or the project opened read-only.
    expect(earlyTakeable({ ...ok, landed: 1 })).toBe(false);
    expect(earlyTakeable({ ...ok, held: false })).toBe(false);
    expect(earlyTakeable({ ...ok, readOnly: true })).toBe(false);
    // It failed, stopped, or never started.
    expect(earlyTakeable({ ...ok, state: 'error' })).toBe(false);
    expect(earlyTakeable({ ...ok, state: 'idle' })).toBe(false);
    expect(earlyTakeable({ ...ok, forked: false, state: undefined })).toBe(false);
  });
});
