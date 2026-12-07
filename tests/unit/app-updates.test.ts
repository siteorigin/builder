import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { constants, lstatSync, realpathSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
const realpathSyncNative = realpathSync;
import { basename, dirname, join } from 'node:path';
import { describe, expect, it, vi, type Mock } from 'vitest';
import {
  createAppUpdates,
  RELAUNCH_SCRIPT,
  replaceAppImage,
  startAfterExit,
  startAppUpdates,
  updateErrorText,
  updatesEnabled,
  type AppUpdatesOptions,
  type UpdateCheck,
  type UpdateState
} from '../../src/main/app-updates';
import { launchMode } from '../../src/main/headless-desktop';

/** The filesystem calls replaceAppImage makes: the real ones, unless a test holds or fails one (#4294). */
type FsStep = 'copyFile' | 'chmod' | 'rename';
const realFs = vi.hoisted(() => ({}) as Record<FsStep, (...args: unknown[]) => Promise<void>>);
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  Object.assign(realFs, { copyFile: fs.copyFile, chmod: fs.chmod, rename: fs.rename });
  const steps = { copyFile: vi.fn(fs.copyFile), chmod: vi.fn(fs.chmod), rename: vi.fn(fs.rename) };
  return { ...fs, ...steps, default: { ...fs, ...steps } };
});
const fsStep = (step: FsStep) => fsp[step] as unknown as Mock<(...args: unknown[]) => Promise<void>>;
const clearFs = () => (['copyFile', 'chmod', 'rename'] as const).forEach((step) => fsStep(step).mockClear());
/** Hold the next `step` until released, then run it for real: `called` settles with its arguments once it is made. */
function hold(step: FsStep) {
  const gate = deferred<void>();
  const called = deferred<unknown[]>();
  fsStep(step).mockImplementationOnce(async (...args: unknown[]) => {
    called.resolve(args);
    await gate.promise;
    return realFs[step](...args);
  });
  return { called: called.promise, release: () => gate.resolve() };
}

/** A promise to settle by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** electron-updater's AppUpdater, as far as app-updates.ts uses it: each check and download waits to be settled. */
class FakeUpdater extends EventEmitter {
  autoDownload = true;
  autoInstallOnAppQuit = false;
  autoRunAppAfterInstall = false;
  checks: ReturnType<typeof deferred<UpdateCheck | null>>[] = [];
  downloads: ReturnType<typeof deferred<string[]>>[] = [];
  installs: [boolean | undefined, boolean | undefined][] = [];
  /** The flags as they were when the feed was first asked. */
  flagsAtCheck: [boolean, boolean, boolean] | null = null;
  onInstall: (() => void) | null = null;
  checkForUpdates() {
    this.flagsAtCheck ??= [this.autoDownload, this.autoInstallOnAppQuit, this.autoRunAppAfterInstall];
    const d = deferred<UpdateCheck | null>();
    this.checks.push(d);
    return d.promise;
  }
  downloadUpdate() {
    const d = deferred<string[]>();
    this.downloads.push(d);
    return d.promise;
  }
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean) {
    this.installs.push([isSilent, isForceRunAfter]);
    this.onInstall?.();
  }
}

/** Timers run by hand, in order of when they are due. */
function clock() {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimeout: (fn: () => void, ms: number) => {
      const id = next++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (id: unknown) => void timers.delete(id as number),
    pending: () => [...timers.values()].map((t) => t.at - now).sort((a, b) => a - b),
    async advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
        await flush();
      }
      now = until;
    }
  };
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));
const available = (version: string): UpdateCheck => ({ isUpdateAvailable: true, updateInfo: { version } });
const none: UpdateCheck = { isUpdateAvailable: false, updateInfo: { version: '1.0.0' } };

function setup(extra: Partial<AppUpdatesOptions> = {}, restartAnswer: boolean | null = true) {
  const updater = new FakeUpdater();
  const time = clock();
  const states: UpdateState[] = [];
  const progress: (number | null)[] = [];
  const logs: string[] = [];
  const prompts = {
    upToDate: vi.fn(async (_version: string) => undefined),
    downloading: vi.fn(async (_version: string) => undefined),
    failed: vi.fn(async (_message: string) => undefined),
    unsupported: vi.fn(async () => undefined),
    restart: vi.fn(async (_version: string, _manual: boolean): Promise<boolean | null> => restartAnswer)
  };
  const quit = vi.fn();
  const relaunch = vi.fn();
  const updates = createAppUpdates({
    updater,
    currentVersion: '1.0.0',
    platform: 'win32',
    prompts,
    quit,
    relaunch,
    onChange: (s) => states.push(s),
    onProgress: (f) => progress.push(f),
    log: (m) => logs.push(m),
    setTimeout: time.setTimeout,
    clearTimeout: time.clearTimeout,
    firstCheckMs: 1000,
    intervalMs: 60_000,
    ...extra
  });
  return { updater, time, states, progress, logs, prompts, quit, relaunch, updates };
}

/** An update found and downloaded by a background check (Later answered unless `answer` says otherwise). */
async function ready(extra: Partial<AppUpdatesOptions> = {}, answer: boolean | null = false) {
  const s = setup(extra, answer);
  const found = s.updates.check(false);
  s.updater.checks[0]!.resolve(available('1.1.0'));
  await flush();
  s.updater.downloads[0]!.resolve(['/cache/pending/siteorigin-builder-1.1.0-linux-x86_64.AppImage']);
  await found;
  await flush();
  return s;
}

describe('whether a launch checks for updates (#3870)', () => {
  it('checks only in a packaged app a person launched', () => {
    expect(updatesEnabled({ packaged: true, automated: false })).toBe(true);
    // A build run from the source, a packaged automated run, and an automated one from the source.
    expect(updatesEnabled({ packaged: false, automated: false })).toBe(false);
    expect(updatesEnabled({ packaged: true, automated: true })).toBe(false);
    expect(updatesEnabled({ packaged: false, automated: true })).toBe(false);
  });

  it('never loads the updater in an automated launch: Playwright, SITEORIGIN_HEADLESS, or one shown with SITEORIGIN_HEADED', () => {
    const playwright = { __playwright_run: () => undefined };
    const prompts = { upToDate: vi.fn(), downloading: vi.fn(), failed: vi.fn(), unsupported: vi.fn(), restart: vi.fn() };
    for (const [env, global, headless] of [
      [{}, playwright, true],
      [{ SITEORIGIN_HEADLESS: '1' }, {}, true],
      [{ SITEORIGIN_HEADLESS: '1', SITEORIGIN_HEADED: '1' }, {}, false],
      [{ SITEORIGIN_HEADED: '1' }, playwright, false]
    ] as const) {
      const mode = launchMode(env, global);
      expect(mode, JSON.stringify(env)).toEqual({ automated: true, headless });
      const load = vi.fn(() => new FakeUpdater());
      const time = clock();
      expect(
        startAppUpdates({ packaged: true, automated: mode.automated }, load, {
          currentVersion: '1.0.0',
          platform: 'darwin',
          prompts,
          quit: vi.fn(),
          setTimeout: time.setTimeout,
          clearTimeout: time.clearTimeout
        })
      ).toBeNull();
      expect(load, JSON.stringify(env)).not.toHaveBeenCalled();
      expect(time.pending()).toEqual([]);
    }
    // A person's launch of a build run from the source: no updater either.
    const load = vi.fn(() => new FakeUpdater());
    expect(
      startAppUpdates({ packaged: false, ...launchMode({}, {}) }, load, {
        currentVersion: '1.0.0',
        platform: 'darwin',
        prompts,
        quit: vi.fn()
      })
    ).toBeNull();
    expect(load).not.toHaveBeenCalled();
    expect(Object.values(prompts).every((p) => p.mock.calls.length === 0)).toBe(true);
  });

  it('loads the updater and starts checking in a packaged app a person launched, and runs on without it when it will not load', async () => {
    const updater = new FakeUpdater();
    const time = clock();
    const options = {
      currentVersion: '1.0.0',
      platform: 'win32' as const,
      prompts: setup().prompts,
      quit: vi.fn(),
      setTimeout: time.setTimeout,
      clearTimeout: time.clearTimeout,
      firstCheckMs: 1000
    };
    const updates = startAppUpdates({ packaged: true, ...launchMode({}, {}) }, () => updater, options);
    expect(updates).not.toBeNull();
    await time.advance(1000);
    expect(updater.checks).toHaveLength(1);
    const logs: string[] = [];
    const broken = startAppUpdates(
      { packaged: true, automated: false },
      () => {
        throw new Error('Cannot find module electron-updater');
      },
      { ...options, log: (m) => logs.push(m) }
    );
    expect(broken).toBeNull();
    expect(logs).toEqual(['In-app updates are unavailable: Cannot find module electron-updater']);
  });

  it('reaches electron-updater only through the lazy loader, and index.ts reaches that only through startAppUpdates', () => {
    // A static import would load it (and its update config) in every launch, the automated ones too.
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|tsx|mts|js|mjs)$/.test(name)) files.push(path);
      }
    };
    walk('src');
    const users = files.filter((f) => /electron-updater/.test(readFileSync(f, 'utf8').replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '')));
    expect(users).toEqual([join('src', 'main', 'lazy-packages.ts')]);
    const index = readFileSync('src/main/index.ts', 'utf8');
    // One call of the loader, inside the `load` startAppUpdates is given, and the launch it is given is this one's.
    expect(index.match(/electronUpdater\(\)/g)).toHaveLength(1);
    expect(index).toMatch(/startAppUpdates\(\s*\{ packaged: app\.isPackaged, automated \},\s*\(\) => electronUpdater\(\)\.autoUpdater/);
  });
});

describe('in-app updates (#3870)', () => {
  it('drives downloads itself, and installs at a plain quit only on macOS', () => {
    const win = setup();
    void win.updates.check(false);
    expect(win.updater.flagsAtCheck).toEqual([false, false, true]);
    const mac = setup({ platform: 'darwin', native: new EventEmitter() as never });
    void mac.updates.check(false);
    expect(mac.updater.flagsAtCheck).toEqual([false, true, true]);
    const linux = setup({ platform: 'linux' });
    void linux.updates.check(false);
    expect(linux.updater.flagsAtCheck).toEqual([false, false, true]);
  });

  it('checks in the background after a delay and then an interval after each check ends, saying nothing when there is no update', async () => {
    const { updater, time, states, prompts, updates } = setup();
    updates.start();
    await time.advance(999);
    expect(updater.checks).toHaveLength(0);
    await time.advance(1);
    expect(updater.checks).toHaveLength(1);
    expect(updates.state()).toEqual({ stage: 'checking' });
    // A slow answer: the next check is timed from when this one ends, not from when it began.
    await time.advance(30_000);
    updater.checks[0]!.resolve(none);
    await flush();
    expect(updates.state()).toEqual({ stage: 'idle' });
    expect(states.map((s) => s.stage)).toEqual(['checking', 'idle']);
    expect(Object.values(prompts).every((p) => p.mock.calls.length === 0)).toBe(true);
    expect(time.pending()).toEqual([60_000]);
    await time.advance(60_000);
    expect(updater.checks).toHaveLength(2);
  });

  it('times a manual check’s next background check from its end too', async () => {
    const { updater, time, updates } = setup();
    updates.start();
    await time.advance(500);
    const manual = updates.check(true);
    updater.checks[0]!.resolve(none);
    await manual;
    expect(time.pending()).toEqual([60_000]);
  });

  it('downloads an update it finds with progress, asks once to restart, and stops checking while it waits', async () => {
    const { updater, time, states, progress, prompts, quit, updates } = setup({}, false);
    updates.start();
    await time.advance(1000);
    updater.checks[0]!.resolve(available('1.1.0'));
    await flush();
    expect(updates.state()).toEqual({ stage: 'downloading', version: '1.1.0', percent: 0 });
    // A background check found it: nothing is said until it is ready.
    expect(prompts.downloading).not.toHaveBeenCalled();
    for (const percent of [1.5, 4.9, 5.2, Number.NaN, 37, Number.POSITIVE_INFINITY, 99.9, 100])
      updater.emit('download-progress', { percent });
    expect(states.filter((s) => s.stage === 'downloading').map((s) => (s.stage === 'downloading' ? s.percent : -1))).toEqual([
      0, 5, 35, 95, 100
    ]);
    expect(progress.map((f) => (f === null ? f : Math.round(f * 1000) / 1000))).toEqual([0, 0.015, 0.049, 0.052, 0.37, 0.999, 1]);
    updater.downloads[0]!.resolve([]);
    await flush();
    await flush();
    expect(progress.at(-1)).toBeNull();
    expect(updates.state()).toEqual({ stage: 'ready', version: '1.1.0' });
    expect(prompts.restart).toHaveBeenCalledOnce();
    expect(prompts.restart).toHaveBeenCalledWith('1.1.0', false);
    expect(quit).not.toHaveBeenCalled();
    // Later: nothing restarts, and the feed is not asked again while the update waits.
    expect(time.pending()).toEqual([]);
    await updates.check(false);
    expect(updater.checks).toHaveLength(1);
    expect(prompts.restart).toHaveBeenCalledOnce();
  });

  it('answers a check the author asked for: up to date, cannot update itself, or found and downloading', async () => {
    const { updater, prompts, updates } = setup();
    const first = updates.check(true);
    updater.checks[0]!.resolve(none);
    await first;
    expect(prompts.upToDate).toHaveBeenCalledWith('1.0.0');

    const second = updates.check(true);
    updater.checks[1]!.resolve(null);
    await second;
    expect(prompts.unsupported).toHaveBeenCalledOnce();
    expect(updates.state()).toEqual({ stage: 'idle' });

    const third = updates.check(true);
    updater.checks[2]!.resolve(available('2.0.0'));
    await flush();
    expect(prompts.downloading).toHaveBeenCalledWith('2.0.0');
    // Asked again while it downloads: it says so again, and joins the download rather than checking twice.
    const again = updates.check(true);
    await flush();
    expect(prompts.downloading).toHaveBeenCalledTimes(2);
    expect(prompts.downloading).toHaveBeenLastCalledWith('2.0.0');
    expect(updater.checks).toHaveLength(3);
    updater.downloads[0]!.resolve([]);
    await third;
    await again;
    expect(prompts.restart).toHaveBeenCalledOnce();
    expect(prompts.restart).toHaveBeenCalledWith('2.0.0', true);
  });

  it('shows one dialog at a time: the restart question waits for the one before to close', async () => {
    const { updater, prompts, updates } = setup({}, false);
    const open = deferred<undefined>();
    prompts.downloading.mockReturnValueOnce(open.promise);
    const manual = updates.check(true);
    updater.checks[0]!.resolve(available('1.1.0'));
    await flush();
    updater.downloads[0]!.resolve([]);
    await flush();
    await flush();
    expect(updates.state().stage).toBe('ready');
    expect(prompts.restart).not.toHaveBeenCalled();
    open.resolve(undefined);
    await manual;
    expect(prompts.restart).toHaveBeenCalledOnce();
  });

  it('survives a dialog that fails, logging it', async () => {
    const { updater, prompts, logs, updates } = setup();
    prompts.upToDate.mockRejectedValueOnce(new Error('no display'));
    const manual = updates.check(true);
    updater.checks[0]!.resolve(none);
    await manual;
    expect(logs).toContain('An update dialog failed: no display');
    const next = updates.check(true);
    updater.checks[1]!.resolve(none);
    await next;
    expect(prompts.upToDate).toHaveBeenCalledTimes(2);
  });

  it('reports a failed check once to the author who asked, and only logs one in the background', async () => {
    const { updater, time, logs, prompts, updates } = setup();
    updates.start();
    await time.advance(1000);
    // electron-updater emits `error` and rejects the check for the same failure.
    updater.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED'));
    updater.checks[0]!.reject(new Error('net::ERR_INTERNET_DISCONNECTED'));
    await flush();
    expect(prompts.failed).not.toHaveBeenCalled();
    expect(updates.state()).toEqual({ stage: 'idle' });
    expect(logs.filter((l) => l.includes('ERR_INTERNET_DISCONNECTED'))).toEqual(['Update check failed: net::ERR_INTERNET_DISCONNECTED']);
    // The background checks carry on.
    expect(time.pending()).toEqual([60_000]);

    const manual = updates.check(true);
    updater.emit('error', new Error('HttpError: 404\nstack'));
    updater.checks[1]!.reject(new Error('HttpError: 404\nstack'));
    await manual;
    expect(prompts.failed).toHaveBeenCalledOnce();
    expect(prompts.failed).toHaveBeenCalledWith('HttpError: 404');
    // An error with nothing under way (Squirrel.Mac's own) is logged once, and nobody is asked anything.
    updater.emit('error', new Error('Squirrel went away'));
    expect(logs.filter((l) => l.includes('Squirrel went away'))).toEqual(['Update error: Squirrel went away']);
    expect(prompts.failed).toHaveBeenCalledOnce();
  });

  it('goes back to checking after a failed download, clearing the progress, and reports it once', async () => {
    const { updater, progress, prompts, updates } = setup();
    const manual = updates.check(true);
    updater.checks[0]!.resolve(available('1.1.0'));
    await flush();
    updater.emit('download-progress', { percent: 40 });
    updater.downloads[0]!.reject(new Error('sha512 checksum mismatch'));
    await manual;
    expect(updates.state()).toEqual({ stage: 'idle' });
    expect(progress.at(-1)).toBeNull();
    expect(prompts.failed).toHaveBeenCalledOnce();
    expect(prompts.failed).toHaveBeenCalledWith('sha512 checksum mismatch');
    expect(prompts.restart).not.toHaveBeenCalled();
    const again = updates.check(false);
    expect(updater.checks).toHaveLength(2);
    updater.checks[1]!.resolve(none);
    await again;
  });

  it('reports a background check to the author who asks while it runs, and not to another background check', async () => {
    const { updater, prompts, updates } = setup();
    const background = updates.check(false);
    const joinedQuietly = updates.check(false);
    updater.checks[0]!.resolve(none);
    await background;
    await joinedQuietly;
    expect(prompts.upToDate).not.toHaveBeenCalled();

    const second = updates.check(false);
    const asked = updates.check(true);
    // Joined, not a second request to the feed.
    expect(updater.checks).toHaveLength(2);
    updater.checks[1]!.resolve(none);
    await second;
    await asked;
    expect(prompts.upToDate).toHaveBeenCalledOnce();
  });

  it('restarts through the app’s own quit, which hands over to the installer once, and asks again after Later', async () => {
    const { updater, prompts, quit, updates } = await ready();
    expect(quit).not.toHaveBeenCalled();
    // Nothing chose to restart: an ordinary quit is not taken over.
    expect(updates.takeInstall()).toBe(false);

    // Restart to Install Update… asks again; Keep editing at the quit calls the restart off, keeping the update.
    prompts.restart.mockResolvedValueOnce(true);
    await updates.check(true);
    expect(prompts.restart).toHaveBeenCalledTimes(2);
    expect(prompts.restart).toHaveBeenLastCalledWith('1.1.0', true);
    expect(quit).toHaveBeenCalledOnce();
    updates.cancelInstall();
    expect(updates.takeInstall()).toBe(false);
    expect(updates.state()).toEqual({ stage: 'ready', version: '1.1.0' });

    // Restart Now again: the quit takes it; while it is on its way, no second restart is asked or started.
    prompts.restart.mockResolvedValueOnce(true);
    await updates.check(true);
    expect(quit).toHaveBeenCalledTimes(2);
    await updates.check(true);
    expect(prompts.restart).toHaveBeenCalledTimes(3);
    expect(updates.takeInstall()).toBe(true);
    // Once: a second quit before the hand-off is not another install, and Keep editing cannot call it off now.
    expect(updates.takeInstall()).toBe(false);
    updates.cancelInstall();
    updates.install(vi.fn());
    expect(updater.installs).toEqual([[false, true]]);
    // The installer's own quit passes, and a second hand-off does nothing.
    expect(updates.takeInstall()).toBe(false);
    updates.install(vi.fn());
    expect(updater.installs).toHaveLength(1);
  });

  it('asks about an update downloaded with no window to ask over once a window opens', async () => {
    const { prompts, updates } = await ready({}, null);
    expect(prompts.restart).toHaveBeenCalledOnce();
    prompts.restart.mockResolvedValueOnce(false);
    updates.remind();
    await flush();
    expect(prompts.restart).toHaveBeenCalledTimes(2);
    // Still unasked for: a background question, not one the author asked.
    expect(prompts.restart).toHaveBeenLastCalledWith('1.1.0', false);
    // Asked: another window does not ask again.
    updates.remind();
    await flush();
    expect(prompts.restart).toHaveBeenCalledTimes(2);
  });

  it('ignores a restart answered after the app began quitting', async () => {
    const { updater, prompts, quit, updates } = setup();
    const answer = deferred<boolean>();
    prompts.restart.mockReturnValueOnce(answer.promise);
    const found = updates.check(false);
    updater.checks[0]!.resolve(available('1.1.0'));
    await flush();
    updater.downloads[0]!.resolve([]);
    await flush();
    await flush();
    expect(prompts.restart).toHaveBeenCalledOnce();
    // Asked again while that question is open: still one question.
    await updates.check(true);
    expect(prompts.restart).toHaveBeenCalledOnce();
    updates.dispose();
    answer.resolve(true);
    await found;
    await flush();
    expect(quit).not.toHaveBeenCalled();
    expect(updates.takeInstall()).toBe(false);
  });

  it('starts no download, asks nothing and leaves no timer when a check ends after the app began quitting', async () => {
    const { updater, time, prompts, states, updates } = setup();
    updates.start();
    expect(time.pending()).toEqual([1000]);
    const manual = updates.check(true);
    const seen = states.length;
    updates.dispose();
    updater.checks[0]!.resolve(available('1.1.0'));
    await manual;
    expect(updater.downloads).toHaveLength(0);
    expect(states).toHaveLength(seen);
    expect(Object.values(prompts).every((p) => p.mock.calls.length === 0)).toBe(true);
    expect(time.pending()).toEqual([]);
    // Progress the updater still sends goes nowhere.
    expect(updater.listenerCount('download-progress')).toBe(0);
    // An error now has a listener, so it never throws.
    expect(() => updater.emit('error', new Error('late'))).not.toThrow();
  });

  it('changes nothing when a download fails after the app began quitting', async () => {
    const native = new EventEmitter();
    const { updater, states, progress, prompts, updates } = setup({ platform: 'darwin', native: native as never });
    const manual = updates.check(true);
    updater.checks[0]!.resolve(available('1.1.0'));
    await flush();
    const seen = [states.length, progress.length];
    updates.dispose();
    expect(native.listenerCount('update-downloaded') + native.listenerCount('error')).toBe(0);
    updater.downloads[0]!.reject(new Error('aborted'));
    await manual;
    expect([states.length, progress.length]).toEqual(seen);
    expect(prompts.failed).not.toHaveBeenCalled();
  });

  it('on macOS, offers the restart only once Squirrel.Mac has staged the download, however long the download took', async () => {
    const native = new EventEmitter();
    const { updater, time, prompts, updates } = setup({ platform: 'darwin', native: native as never });
    const found = updates.check(false);
    updater.checks[0]!.resolve(available('1.1.0'));
    await flush();
    await time.advance(10 * 60_000);
    updater.downloads[0]!.resolve([]);
    await flush();
    // The download is handed to Squirrel.Mac, which has yet to check and stage it; no new check starts meanwhile.
    expect(updates.state().stage).toBe('downloading');
    expect(prompts.restart).not.toHaveBeenCalled();
    const joined = updates.check(false);
    await flush();
    expect(updater.checks).toHaveLength(1);
    await time.advance(10 * 60_000);
    native.emit('update-downloaded');
    await found;
    await joined;
    await flush();
    expect(updates.state()).toEqual({ stage: 'ready', version: '1.1.0' });
    expect(prompts.restart).toHaveBeenCalledOnce();
    expect(native.listenerCount('update-downloaded') + native.listenerCount('error')).toBe(0);
  });

  it('on macOS, counts a staging Squirrel.Mac finished before the download promise settled', async () => {
    const native = new EventEmitter();
    const { updater, updates } = setup({ platform: 'darwin', native: native as never });
    const found = updates.check(false);
    updater.checks[0]!.resolve(available('1.1.0'));
    await flush();
    native.emit('update-downloaded');
    await flush();
    expect(updates.state().stage).toBe('downloading');
    updater.downloads[0]!.resolve([]);
    await found;
    expect(updates.state()).toEqual({ stage: 'ready', version: '1.1.0' });
  });

  it('on macOS, reports staging that fails, with what to do about a read-only volume', async () => {
    const native = new EventEmitter();
    const { updater, time, prompts, updates } = setup({ platform: 'darwin', native: native as never });
    const first = updates.check(true);
    updater.checks[0]!.resolve(available('1.1.0'));
    await flush();
    updater.downloads[0]!.resolve([]);
    await flush();
    native.emit('error', new Error('Cannot update while running on a read-only volume.'));
    await first;
    expect(native.listenerCount('update-not-available')).toBe(0);
    expect(updates.state()).toEqual({ stage: 'idle' });
    expect(prompts.failed).toHaveBeenLastCalledWith(
      'Move SiteOrigin Builder to your Applications folder, open it from there, and check for updates again.'
    );
    // Nothing of that wait is left: no listener, and only the next background check's timer.
    expect(native.listenerCount('update-downloaded') + native.listenerCount('error')).toBe(0);
    expect(time.pending()).toEqual([60_000]);

    // Squirrel.Mac's other ending, finding nothing to install in what it was handed, fails it too.
    const second = updates.check(true);
    updater.checks[1]!.resolve(available('1.1.0'));
    await flush();
    updater.downloads[1]!.resolve([]);
    await flush();
    native.emit('update-not-available');
    await second;
    expect(updates.state()).toEqual({ stage: 'idle' });
    expect(prompts.failed).toHaveBeenLastCalledWith('The downloaded update could not be prepared for installing.');
    expect(native.listenerCount('update-downloaded') + native.listenerCount('update-not-available') + native.listenerCount('error')).toBe(
      0
    );
  });

  it('hands over to the installer on Windows and macOS, starting the new version after', async () => {
    for (const platform of ['win32', 'darwin'] as const) {
      const native = new EventEmitter();
      const s = setup({ platform, native: platform === 'darwin' ? (native as never) : null }, false);
      const found = s.updates.check(false);
      s.updater.checks[0]!.resolve(available('1.1.0'));
      await flush();
      s.updater.downloads[0]!.resolve([]);
      await flush();
      native.emit('update-downloaded');
      await found;
      const failed = vi.fn();
      const errorListeners = s.updater.listenerCount('error');
      // The installer's own quit is never held.
      const heldAtInstall: boolean[] = [];
      s.updater.onInstall = () => void heldAtInstall.push(s.updates.holdsQuit());
      s.updates.install(failed);
      expect(s.updater.installs, platform).toEqual([[false, true]]);
      expect(heldAtInstall, platform).toEqual([false]);
      expect(s.relaunch).not.toHaveBeenCalled();
      expect(s.updates.holdsQuit(), platform).toBe(false);
      // The app quits; the watchdog goes with it.
      s.updates.dispose();
      await s.time.advance(60_000);
      expect(failed).not.toHaveBeenCalled();
      expect(s.prompts.failed).not.toHaveBeenCalled();
      expect(s.updater.listenerCount('error')).toBe(errorListeners + 1);
    }
  });

  it('puts the app back to running when the installer fails at once or never takes over', async () => {
    const first = await ready();
    const baseline = first.updater.listenerCount('error');
    first.updater.onInstall = () => first.updater.emit('error', new Error('No update filepath provided'));
    const failed = vi.fn();
    first.updates.install(failed);
    expect(failed).toHaveBeenCalledWith('No update filepath provided');
    await flush();
    expect(first.prompts.failed).toHaveBeenCalledWith('No update filepath provided');
    expect(first.time.pending()).toEqual([]);
    expect(first.updater.listenerCount('error')).toBe(baseline);

    const second = await ready({ installTimeoutMs: 30_000 });
    const failedLater = vi.fn();
    second.updates.install(failedLater);
    await second.time.advance(29_999);
    expect(failedLater).not.toHaveBeenCalled();
    await second.time.advance(1);
    expect(failedLater).toHaveBeenCalledWith('The installer did not start.');
    expect(second.updater.listenerCount('error')).toBe(baseline);
    // An error after that says nothing more, and the update can be installed again.
    second.updater.emit('error', new Error('late'));
    expect(failedLater).toHaveBeenCalledOnce();
    second.updates.install(vi.fn());
    expect(second.updater.installs).toHaveLength(2);

    const third = await ready();
    third.updater.onInstall = () => {
      throw new Error('spawn EACCES');
    };
    const failedThrow = vi.fn();
    third.updates.install(failedThrow);
    expect(failedThrow).toHaveBeenCalledWith('spawn EACCES');
  });

  it('on Linux, puts the new AppImage in place itself, then starts it once the app has gone', async () => {
    const install = vi.fn(async (downloaded: string, _signal: AbortSignal) => `/home/a/Apps/${downloaded.split('/').pop()}`);
    const s = await ready({ platform: 'linux', installAppImage: install });
    s.updates.install(vi.fn());
    // electron-updater's own AppImage install (which deletes the running image first) is never used.
    expect(s.updater.installs).toEqual([]);
    // Put in place off the main thread: nothing starts or quits until it is.
    expect(s.relaunch).not.toHaveBeenCalled();
    expect(s.quit).not.toHaveBeenCalled();
    await flush();
    expect(install).toHaveBeenCalledWith('/cache/pending/siteorigin-builder-1.1.0-linux-x86_64.AppImage', expect.any(AbortSignal));
    expect(s.relaunch).toHaveBeenCalledWith('/home/a/Apps/siteorigin-builder-1.1.0-linux-x86_64.AppImage');
    expect(s.quit).toHaveBeenCalledOnce();
    expect(s.relaunch.mock.invocationCallOrder[0]).toBeLessThan(s.quit.mock.invocationCallOrder[0]!);

    const failing = await ready({
      platform: 'linux',
      installAppImage: async () => {
        throw new Error('ENOSPC: no space left on device');
      }
    });
    // The app is put back to running with its quit no longer held, so it can be quit while the author reads why.
    const heldAtFailure: boolean[] = [];
    const failed = vi.fn(() => void heldAtFailure.push(failing.updates.holdsQuit()));
    failing.updates.install(failed);
    await flush();
    expect(failing.relaunch).not.toHaveBeenCalled();
    expect(failing.quit).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledWith('ENOSPC: no space left on device');
    expect(failing.prompts.failed).toHaveBeenCalledWith('ENOSPC: no space left on device');
    expect(heldAtFailure).toEqual([false]);
    expect(failing.time.pending()).toEqual([]);

    // An AppImage run without its launcher cannot be replaced.
    const unsupported = await ready({ platform: 'linux' });
    const failedToo = vi.fn();
    unsupported.updates.install(failedToo);
    expect(failedToo).toHaveBeenCalledWith('This copy of SiteOrigin Builder cannot update itself.');
    expect(unsupported.updates.holdsQuit()).toBe(false);

    // Nor can a download that named no file.
    const unnamedInstall = vi.fn(async (d: string, _signal: AbortSignal) => d);
    const unnamed = setup({ platform: 'linux', installAppImage: unnamedInstall }, false);
    const found = unnamed.updates.check(false);
    unnamed.updater.checks[0]!.resolve(available('1.1.0'));
    await flush();
    unnamed.updater.downloads[0]!.resolve([]);
    await found;
    await flush();
    const failedUnnamed = vi.fn();
    unnamed.updates.install(failedUnnamed);
    await flush();
    expect(failedUnnamed).toHaveBeenCalledWith('This copy of SiteOrigin Builder cannot update itself.');
    expect(unnamedInstall).not.toHaveBeenCalled();
    expect(unnamed.updates.holdsQuit()).toBe(false);
    expect(unnamed.time.pending()).toEqual([]);

    // Nothing could be started to bring the new version up: the app stays open and says why.
    const stranded = await ready({ platform: 'linux', installAppImage: async (d: string) => d });
    stranded.relaunch.mockRejectedValueOnce(new Error('spawn /bin/sh EAGAIN'));
    const failedThird = vi.fn();
    stranded.updates.install(failedThird);
    await flush();
    expect(stranded.quit).not.toHaveBeenCalled();
    expect(failedThird).toHaveBeenCalledWith('spawn /bin/sh EAGAIN');
    expect(stranded.updates.holdsQuit()).toBe(false);
    expect(stranded.time.pending()).toEqual([]);
  });

  it('on Linux, holds every other quit while the new AppImage is put in place and set to start, never its own (#4294)', async () => {
    const copy = deferred<string>();
    const heldWhileCopying: boolean[] = [];
    const install = vi.fn((_downloaded: string, _signal: AbortSignal) => {
      heldWhileCopying.push(s.updates.holdsQuit());
      return copy.promise;
    });
    const s = await ready({ platform: 'linux', installAppImage: install });
    const waiter = deferred<void>();
    s.relaunch.mockReturnValueOnce(waiter.promise);
    // Restart Now: the app's quit closes the project and hands the quit over.
    s.prompts.restart.mockResolvedValueOnce(true);
    await s.updates.check(true);
    expect(s.quit).toHaveBeenCalledOnce();
    expect(s.updates.holdsQuit()).toBe(false);
    expect(s.updates.takeInstall()).toBe(true);
    // What index.ts's before-quit would see when the install itself quits.
    const heldAtOwnQuit: boolean[] = [];
    s.quit.mockImplementation(() => heldAtOwnQuit.push(s.updates.holdsQuit()));

    const failed = vi.fn();
    s.updates.install(failed);
    // A second Quit, or the last window closed, meanwhile: held, and not another hand-over or install.
    expect(s.updates.holdsQuit()).toBe(true);
    expect(s.updates.takeInstall()).toBe(false);
    s.updates.install(failed);
    await flush();
    expect(install).toHaveBeenCalledOnce();
    expect(heldWhileCopying).toEqual([true]);
    expect(s.updates.holdsQuit()).toBe(true);
    expect(s.relaunch).not.toHaveBeenCalled();

    // In place: still held while the process that starts the new version gets going.
    copy.resolve('/home/a/Apps/SiteOrigin.AppImage');
    await flush();
    expect(s.relaunch).toHaveBeenCalledWith('/home/a/Apps/SiteOrigin.AppImage');
    expect(s.updates.holdsQuit()).toBe(true);
    expect(s.quit).toHaveBeenCalledOnce();

    // It is running: the install's own quit goes through, held no longer.
    waiter.resolve();
    await flush();
    expect(s.quit).toHaveBeenCalledTimes(2);
    expect(heldAtOwnQuit).toEqual([false]);
    expect(s.updates.holdsQuit()).toBe(false);
    expect(failed).not.toHaveBeenCalled();
    expect(install.mock.calls[0]![1].aborted).toBe(false);
    // The app quits; the watchdog goes with it.
    s.updates.dispose();
    await s.time.advance(60_000);
    expect(failed).not.toHaveBeenCalled();
  });

  it('on Linux, lets go of the quit when putting the AppImage in place or starting it takes too long, and ignores either ending late (#4294)', async () => {
    const copy = deferred<string>();
    const install = vi.fn((_downloaded: string, _signal: AbortSignal) => copy.promise);
    const s = await ready({ platform: 'linux', installAppImage: install, installTimeoutMs: 10_000 });
    const failed = vi.fn();
    s.updates.install(failed);
    await flush();
    expect(install).toHaveBeenCalledOnce();
    expect(s.time.pending()).toEqual([10_000]);
    await s.time.advance(9_999);
    expect(failed).not.toHaveBeenCalled();
    expect(s.updates.holdsQuit()).toBe(true);
    await s.time.advance(1);
    expect(failed).toHaveBeenCalledWith('The new version took too long to put in place.');
    expect(s.prompts.failed).toHaveBeenCalledWith('The new version took too long to put in place.');
    // The app can quit again, and the copy still under way is told not to put the new version in place.
    expect(s.updates.holdsQuit()).toBe(false);
    expect(install.mock.calls[0]![1].aborted).toBe(true);

    // Restarting again while that copy still runs: the new one waits for it to end, so two never run at once.
    const again = deferred<string>();
    install.mockReturnValueOnce(again.promise);
    const waiter = deferred<void>();
    s.relaunch.mockReturnValueOnce(waiter.promise);
    s.updates.install(failed);
    expect(s.updates.holdsQuit()).toBe(true);
    await flush();
    expect(install).toHaveBeenCalledOnce();
    // The old copy fails late: nothing more is said about it, and the new attempt goes on.
    copy.reject(new Error('ENOSPC: no space left on device'));
    await flush();
    expect(failed).toHaveBeenCalledOnce();
    expect(s.prompts.failed).toHaveBeenCalledOnce();
    expect(install).toHaveBeenCalledTimes(2);
    expect(install.mock.calls[1]![1].aborted).toBe(false);
    expect(s.updates.holdsQuit()).toBe(true);
    await s.time.advance(5_000);
    again.resolve('/home/a/Apps/SiteOrigin.AppImage');
    await flush();
    expect(s.relaunch).toHaveBeenCalledOnce();
    // The copy took 5 s of its time: starting the new version gets a full INSTALL_TIMEOUT_MS of its own.
    expect(s.time.pending()).toEqual([10_000]);
    await s.time.advance(9_999);
    expect(failed).toHaveBeenCalledOnce();
    await s.time.advance(1);
    expect(failed).toHaveBeenLastCalledWith('The installer did not start.');
    expect(s.updates.holdsQuit()).toBe(false);
    waiter.resolve();
    await flush();
    expect(s.quit).not.toHaveBeenCalled();

    // A copy given up on that then ends well: nothing is started and nothing quits.
    const third = deferred<string>();
    install.mockReturnValueOnce(third.promise);
    s.updates.install(failed);
    await flush();
    await s.time.advance(10_000);
    expect(failed).toHaveBeenCalledTimes(3);
    third.resolve('/home/a/Apps/SiteOrigin.AppImage');
    await flush();
    expect(s.relaunch).toHaveBeenCalledOnce();
    expect(s.quit).not.toHaveBeenCalled();
    expect(s.time.pending()).toEqual([]);

    // A retry that times out while still waiting for a copy given up on never starts one of its own.
    const stuck = deferred<string>();
    install.mockReturnValueOnce(stuck.promise);
    s.updates.install(failed);
    await flush();
    await s.time.advance(10_000);
    expect(install).toHaveBeenCalledTimes(4);
    s.updates.install(failed);
    await flush();
    await s.time.advance(10_000);
    expect(failed).toHaveBeenCalledTimes(5);
    expect(s.updates.holdsQuit()).toBe(false);
    stuck.resolve('/home/a/Apps/SiteOrigin.AppImage');
    await flush();
    expect(install).toHaveBeenCalledTimes(4);
    expect(s.relaunch).toHaveBeenCalledOnce();
    expect(s.time.pending()).toEqual([]);
  });

  it('on Linux, says nothing and starts nothing once the app is going, mid-copy or mid-start (#4294)', async () => {
    for (const ending of ['resolves', 'rejects'] as const) {
      const copy = deferred<string>();
      const install = vi.fn((_downloaded: string, _signal: AbortSignal) => copy.promise);
      const s = await ready({ platform: 'linux', installAppImage: install });
      const failed = vi.fn();
      s.updates.install(failed);
      await flush();
      expect(s.updates.holdsQuit(), ending).toBe(true);
      s.updates.dispose();
      expect(s.updates.holdsQuit(), ending).toBe(false);
      expect(install.mock.calls[0]![1].aborted, ending).toBe(true);
      if (ending === 'resolves') copy.resolve('/home/a/Apps/SiteOrigin.AppImage');
      else copy.reject(new Error('ENOSPC: no space left on device'));
      await flush();
      expect(s.relaunch, ending).not.toHaveBeenCalled();
      expect(s.quit, ending).not.toHaveBeenCalled();
      expect(failed, ending).not.toHaveBeenCalled();
      expect(s.prompts.failed, ending).not.toHaveBeenCalled();
      expect(s.time.pending(), ending).toEqual([]);
    }

    const starting = await ready({ platform: 'linux', installAppImage: async (d: string) => d });
    const waiter = deferred<void>();
    starting.relaunch.mockReturnValueOnce(waiter.promise);
    const failed = vi.fn();
    starting.updates.install(failed);
    await flush();
    expect(starting.relaunch).toHaveBeenCalledOnce();
    starting.updates.dispose();
    waiter.resolve();
    await flush();
    expect(starting.quit).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
    expect(starting.time.pending()).toEqual([]);
  });

  it('on Linux, index.ts hands replaceAppImage the install’s signal and holds every other quit while it is held (#4294)', () => {
    const index = readFileSync('src/main/index.ts', 'utf8');
    expect(index).toMatch(/installAppImage: appImage \? \(downloaded, signal\) => replaceAppImage\(appImage, downloaded, signal\)/);
    // First in before-quit, and noted, so a quit the install held goes ahead if the install fails. Only the one-shot
    // pass a wait for links' clones gave (#4578) is taken before it, so a held quit uses it up too.
    expect(index).toMatch(
      /app\.on\('before-quit', \(e\) => \{\s*(?:\/\/.*\n\s*)*const waited = linkWaitOver;\s*linkWaitOver = false;\s*if \(handingOver \|\| updates\?\.holdsQuit\(\)\) \{\s*e\.preventDefault\(\);\s*quitHeld = true;\s*return;/
    );
    expect(index).toMatch(/function updateInstallFailed\(\) \{[^}]*if \(quitHeld\) \{\s*quitHeld = false;\s*app\.quit\(\);\s*return;/);
    // No project opens, and no live session is joined, while the install has the app: its quit would end the app
    // under it without asking.
    expect(index).toMatch(/if \(updates\?\.takeInstall\(\)\) \{[^}]*controller\.quitting = true;/);
    expect(index).toMatch(
      /handle\('remote:join', \(opts: unknown\) => \{\n(?:.*\n){0,3}?\s*if \(controller\.quitting\) return \{ ok: false/
    );
  });

  it('installs nothing without a downloaded update', async () => {
    const { updater, updates } = setup();
    const failed = vi.fn();
    updates.install(failed);
    void updates.check(false);
    updates.install(failed);
    updater.checks[0]!.resolve(available('1.1.0'));
    await flush();
    expect(updates.state().stage).toBe('downloading');
    updates.install(failed);
    expect(updater.installs).toEqual([]);
    expect(failed).toHaveBeenCalledTimes(3);
    expect(failed).toHaveBeenCalledWith('There is no downloaded update to install.');
  });
});

describe('update error text', () => {
  it('keeps the first line, cut to a length a dialog can show', () => {
    expect(updateErrorText(new Error('Cannot find latest-mac.yml\n  at stack'))).toBe('Cannot find latest-mac.yml');
    expect(updateErrorText('x'.repeat(400))).toBe(`${'x'.repeat(299)}…`);
    expect(updateErrorText(new Error(''))).toBe('Unknown error');
  });
});

describe('replacing an AppImage (#3870)', () => {
  const folder = () => {
    const dir = mkdtempSync(join(tmpdir(), 'appimage-'));
    mkdirSync(join(dir, 'Apps'));
    mkdirSync(join(dir, 'cache'));
    return dir;
  };

  // An AppImage is Linux's own, and these ask what only a POSIX file system keeps: Windows has no execute bit.
  it.skipIf(process.platform === 'win32')(
    'copies the new image beside the old one and renames it in under the old name, keeping its permissions',
    async () => {
      const dir = folder();
      clearFs();
      const copy = hold('copyFile');
      let replacing: Promise<string> | null = null;
      try {
        const old = join(dir, 'Apps', 'siteorigin-builder-1.0.0-linux-x86_64.AppImage');
        const downloaded = join(dir, 'cache', 'siteorigin-builder-1.1.0-linux-x86_64.AppImage');
        writeFileSync(old, 'old');
        chmodSync(old, 0o700);
        writeFileSync(downloaded, 'new');
        replacing = replaceAppImage(old, downloaded);
        // Off the main thread (#4294): the copy is handed to the thread pool, exclusively, into a private folder beside
        // the old image, and nothing is replaced while it runs.
        const [from, to, mode] = await copy.called;
        expect(from).toBe(downloaded);
        expect(basename(String(to))).toBe('siteorigin-builder-1.0.0-linux-x86_64.AppImage');
        expect(basename(dirname(String(to)))).toMatch(/^\.siteorigin-update-/);
        expect(dirname(dirname(String(to)))).toBe(realpathOf(join(dir, 'Apps')));
        expect(mode).toBe(constants.COPYFILE_EXCL);
        await flush();
        expect(readFileSync(old, 'utf8')).toBe('old');
        expect(fsStep('rename')).not.toHaveBeenCalled();
        copy.release();
        const at = await replacing;
        // Shortcuts to it, and its .home and .config folders, still find it.
        expect(at).toBe(realpathOf(old));
        expect(readFileSync(old, 'utf8')).toBe('new');
        // Not opened up to others, and runnable by its owner.
        expect(statSync(old).mode & 0o777).toBe(0o700);
        // Nothing staged is left behind, and the download is untouched.
        expect(readdirSync(join(dir, 'Apps'))).toEqual(['siteorigin-builder-1.0.0-linux-x86_64.AppImage']);
        expect(readFileSync(downloaded, 'utf8')).toBe('new');
      } finally {
        copy.release();
        await replacing?.catch(() => undefined);
        rmSync(dir, { recursive: true, force: true });
      }
    }
  );

  it.skipIf(process.platform === 'win32')('makes a file only its owner could read runnable by its owner', async () => {
    const dir = folder();
    try {
      const old = join(dir, 'Apps', 'SiteOrigin.AppImage');
      const downloaded = join(dir, 'cache', 'new.AppImage');
      writeFileSync(downloaded, 'new');
      for (const [before, after] of [
        [0o640, 0o740],
        [0o600, 0o700]
      ] as const) {
        writeFileSync(old, 'old');
        chmodSync(old, before);
        await replaceAppImage(old, downloaded);
        expect(statSync(old).mode & 0o777, before.toString(8)).toBe(after);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('replaces the real file behind a symlink, leaving the symlink to it', async () => {
    const dir = folder();
    try {
      const real = join(dir, 'Apps', 'SiteOrigin.AppImage');
      const link = join(dir, 'cache', 'builder');
      const downloaded = join(dir, 'cache', 'new.AppImage');
      writeFileSync(real, 'old');
      symlinkSync(real, link);
      writeFileSync(downloaded, 'new');
      expect(await replaceAppImage(link, downloaded)).toBe(realpathOf(real));
      expect(lstatSync(link).isSymbolicLink()).toBe(true);
      expect(readFileSync(real, 'utf8')).toBe('new');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('leaves the running image as it was when the new one cannot be copied in, or its path is not a full one', async () => {
    const dir = folder();
    try {
      const old = join(dir, 'Apps', 'siteorigin-builder-1.0.0-linux-x86_64.AppImage');
      writeFileSync(old, 'old');
      await expect(replaceAppImage(old, join(dir, 'cache', 'missing.AppImage'))).rejects.toThrow(/ENOENT/);
      expect(readFileSync(old, 'utf8')).toBe('old');
      expect(readdirSync(join(dir, 'Apps'))).toEqual(['siteorigin-builder-1.0.0-linux-x86_64.AppImage']);
      await expect(replaceAppImage('Apps/x.AppImage', old)).rejects.toThrow(/full path/);

      // A disk that fills partway through the copy: the part written is removed with its folder.
      const downloaded = join(dir, 'cache', 'new.AppImage');
      writeFileSync(downloaded, 'new');
      clearFs();
      fsStep('copyFile').mockImplementationOnce(async (_from: unknown, to: unknown) => {
        writeFileSync(String(to), 'ne');
        throw Object.assign(new Error('ENOSPC: no space left on device, copyfile'), { code: 'ENOSPC' });
      });
      await expect(replaceAppImage(old, downloaded)).rejects.toMatchObject({ code: 'ENOSPC' });
      expect(fsStep('rename')).not.toHaveBeenCalled();
      expect(readFileSync(old, 'utf8')).toBe('old');
      expect(readdirSync(join(dir, 'Apps'))).toEqual(['siteorigin-builder-1.0.0-linux-x86_64.AppImage']);
      expect(readFileSync(downloaded, 'utf8')).toBe('new');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('puts nothing in place once the install has given up on it, removing what it copied (#4294)', async () => {
    const dir = folder();
    try {
      const old = join(dir, 'Apps', 'SiteOrigin.AppImage');
      const downloaded = join(dir, 'cache', 'new.AppImage');
      writeFileSync(old, 'old');
      writeFileSync(downloaded, 'new');
      clearFs();
      const before = new AbortController();
      before.abort();
      await expect(replaceAppImage(old, downloaded, before.signal)).rejects.toThrow(/abort/i);
      expect(fsStep('copyFile')).not.toHaveBeenCalled();
      expect(readdirSync(join(dir, 'Apps'))).toEqual(['SiteOrigin.AppImage']);

      // Given up on while the copy or its permissions are being made (neither can be stopped): it ends, and is removed
      // instead of put in place.
      for (const step of ['copyFile', 'chmod'] as const) {
        clearFs();
        const held = hold(step);
        const during = new AbortController();
        const replacing = replaceAppImage(old, downloaded, during.signal);
        await held.called;
        during.abort();
        held.release();
        await expect(replacing, step).rejects.toThrow(/abort/i);
        if (step === 'copyFile') expect(fsStep('chmod')).not.toHaveBeenCalled();
        expect(fsStep('rename'), step).not.toHaveBeenCalled();
        expect(readFileSync(old, 'utf8'), step).toBe('old');
        expect(readdirSync(join(dir, 'Apps')), step).toEqual(['SiteOrigin.AppImage']);
        expect(readFileSync(downloaded, 'utf8'), step).toBe('new');
      }

      // Not given up on: put in place.
      await replaceAppImage(old, downloaded, new AbortController().signal);
      expect(readFileSync(old, 'utf8')).toBe('new');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('removes the staged copy when it cannot be renamed into place', async () => {
    const dir = folder();
    try {
      // A folder where the image should be: the copy is staged beside it, and the rename over it is refused.
      const occupied = join(dir, 'Apps', 'SiteOrigin.AppImage');
      mkdirSync(occupied);
      writeFileSync(join(occupied, 'kept'), 'kept');
      const downloaded = join(dir, 'cache', 'new.AppImage');
      writeFileSync(downloaded, 'new');
      await expect(replaceAppImage(occupied, downloaded)).rejects.toMatchObject({
        syscall: 'rename',
        code: expect.stringMatching(/EISDIR|ENOTEMPTY|EEXIST/)
      });
      expect(readdirSync(join(dir, 'Apps'))).toEqual(['SiteOrigin.AppImage']);
      expect(readdirSync(occupied)).toEqual(['kept']);
      expect(readFileSync(downloaded, 'utf8')).toBe('new');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('starting the new version once this one has gone (#3870)', () => {
  // The waiter is a shell script, which only a POSIX system runs.
  it.skipIf(process.platform === 'win32')(
    'waits for the process to exit, then runs the file with the arguments, from a detached shell',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'relaunch-'));
      try {
        const marker = join(dir, 'started');
        const script = join(dir, 'app');
        writeFileSync(script, `#!/bin/sh\nprintf '[%s]' "$@" > "${marker}"\n`);
        chmodSync(script, 0o755);
        const running = spawn('sleep', ['0.6']);
        const exited = new Promise((r) => running.on('exit', r));
        await startAfterExit(script, ['--flag', 'two words', ''], running.pid!, spawn, process.env);
        await new Promise((r) => setTimeout(r, 300));
        expect(existsSync(marker)).toBe(false);
        await exited;
        for (let i = 0; i < 50 && !existsSync(marker); i++) await new Promise((r) => setTimeout(r, 100));
        // Each argument arrives whole.
        expect(readFileSync(marker, 'utf8')).toBe('[--flag][two words][]');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  );

  const fakeChild = () => {
    const child = new EventEmitter() as EventEmitter & {
      unref: ReturnType<typeof vi.fn>;
      stdout: EventEmitter & { destroy: ReturnType<typeof vi.fn> };
    };
    child.unref = vi.fn();
    child.stdout = Object.assign(new EventEmitter(), { destroy: vi.fn() });
    return child;
  };

  it('starts the waiter as a detached plain child, never Electron’s relauncher, and settles once it says it is ready', async () => {
    const child = fakeChild();
    const run = vi.fn(() => child);
    let started = false;
    const starting = startAfterExit('/home/a/SiteOrigin.AppImage', ['--x'], 42, run as never, { HOME: '/home/a', PATH: '/usr/bin' }).then(
      () => (started = true)
    );
    expect(run).toHaveBeenCalledWith(
      '/usr/bin/env',
      ['bash', '-p', '-c', RELAUNCH_SCRIPT, 'siteorigin-relaunch', '42', '/home/a/SiteOrigin.AppImage', '--x'],
      {
        detached: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { HOME: '/home/a', PATH: '/usr/bin', RELAUNCH_READY: 'siteorigin-relaunch-ready' }
      }
    );
    child.emit('spawn');
    await flush();
    // Running is not ready: it has yet to let go of the old descriptors. Nor is other output, in pieces or not.
    child.stdout.emit('data', Buffer.from('r'));
    child.stdout.emit('data', Buffer.from('siteorigin-relaunch-'));
    await flush();
    expect(started).toBe(false);
    child.stdout.emit('data', Buffer.from('ready'));
    await starting;
    expect(child.stdout.destroy).toHaveBeenCalled();
    expect(child.unref).toHaveBeenCalled();
    // A late exit after that changes nothing.
    child.emit('exit', 0);

    const refused = fakeChild();
    const failing = startAfterExit('/x', [], 42, (() => refused) as never, {});
    refused.emit('error', new Error('spawn /usr/bin/env EAGAIN'));
    await expect(failing).rejects.toThrow('EAGAIN');

    // No bash: env starts, then exits without the waiter ever running.
    const noBash = fakeChild();
    const stranded = startAfterExit('/x', [], 42, (() => noBash) as never, {});
    noBash.emit('spawn');
    noBash.emit('exit', 127);
    await expect(stranded).rejects.toThrow('exit 127');

    const thrown = startAfterExit(
      '/x',
      [],
      42,
      (() => {
        throw new Error('EMFILE');
      }) as never,
      {}
    );
    await expect(thrown).rejects.toThrow('EMFILE');
  });

  it('hands the waiter none of the old AppImage’s mount paths, with a search path still to run in', async () => {
    const run = vi.fn((..._args: unknown[]) => {
      const child = fakeChild();
      queueMicrotask(() => child.stdout.emit('data', Buffer.from('siteorigin-relaunch-ready')));
      return child;
    });
    const env = {
      APPDIR: '/tmp/.mount_SiteOrabc',
      LD_LIBRARY_PATH: '/tmp/.mount_SiteOrabc/usr/lib:/opt/lib',
      PATH: '/tmp/.mount_SiteOrabc:/tmp/.mount_SiteOrabc/usr/bin:/usr/bin:/tmp/.mount_SiteOrabcdef/bin',
      XDG_DATA_DIRS: '/tmp/.mount_SiteOrabc/usr/share',
      GSETTINGS_SCHEMA_DIR: '/tmp/.mount_SiteOrabc/usr/share/glib-2.0/schemas',
      BASH_ENV: '/home/a/.bashenv',
      ENV: '/home/a/.shinit',
      HOME: '/home/a'
    };
    await startAfterExit('/home/a/SiteOrigin.AppImage', [], 42, run as never, env);
    expect((run.mock.calls[0]![2] as { env: unknown }).env).toEqual({
      APPDIR: '/tmp/.mount_SiteOrabc',
      LD_LIBRARY_PATH: '/opt/lib',
      PATH: '/usr/bin:/tmp/.mount_SiteOrabcdef/bin',
      HOME: '/home/a',
      RELAUNCH_READY: 'siteorigin-relaunch-ready'
    });
    // Launched with only the mount on its search path (PATH unset, AppRun found through env's default).
    await startAfterExit('/x', [], 42, run as never, { APPDIR: '/m', PATH: '/m:/m/usr/bin' });
    expect((run.mock.calls[1]![2] as { env: { PATH: string } }).env.PATH).toBe('/usr/local/bin:/usr/bin:/bin');
  });

  it.runIf(process.platform === 'linux')('lets go of every inherited descriptor before it waits, so the old mount can go', async () => {
    // The app it waits for is still running for the first 2 s.
    const app = spawn('sleep', ['2']);
    // The waiter runs RELAUNCH_SCRIPT with fd 3 an inheritable pipe, as an AppImage's keep-alive pipe is.
    const child = spawn('/usr/bin/env', ['bash', '-p', '-c', RELAUNCH_SCRIPT, 'siteorigin-relaunch', String(app.pid), 'sleep', '3'], {
      stdio: ['ignore', 'pipe', 'ignore', 'pipe'],
      env: { ...process.env, RELAUNCH_READY: 'ready' }
    });
    const ready = new Promise((r) => child.stdout!.once('data', r));
    const keepAlive = child.stdio[3] as NodeJS.ReadableStream;
    const released = new Promise<number>((r) => {
      const t0 = Date.now();
      keepAlive.on('data', () => undefined);
      keepAlive.on('end', () => r(Date.now() - t0));
      keepAlive.on('close', () => r(Date.now() - t0));
    });
    await ready;
    // Let go while the app still runs: not after the wait, and not held by the new version's sleep 3.
    expect(await released).toBeLessThan(1000);
    child.kill();
    app.kill();
  });
});

function realpathOf(path: string): string {
  return realpathSyncNative(path);
}
