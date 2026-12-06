import { EventEmitter } from 'node:events';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createAppUpdates, updateErrorText, updatesEnabled, type AppUpdatesOptions, type UpdateCheck, type UpdateState } from '../../src/main/app-updates';
import { launchMode } from '../../src/main/headless-desktop';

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
  downloads: ReturnType<typeof deferred<unknown>>[] = [];
  installs: [boolean | undefined, boolean | undefined][] = [];
  onInstall: (() => void) | null = null;
  checkForUpdates() {
    const d = deferred<UpdateCheck | null>();
    this.checks.push(d);
    return d.promise;
  }
  downloadUpdate() {
    const d = deferred<unknown>();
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
    pending: () => [...timers.values()].map((t) => t.at - now),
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

function setup(extra: Partial<AppUpdatesOptions> = {}, restartAnswer = true) {
  const updater = new FakeUpdater();
  const time = clock();
  const states: UpdateState[] = [];
  const progress: (number | null)[] = [];
  const logs: string[] = [];
  const prompts = {
    upToDate: vi.fn(async () => undefined),
    downloading: vi.fn(async () => undefined),
    failed: vi.fn(async () => undefined),
    unsupported: vi.fn(async () => undefined),
    restart: vi.fn(async () => restartAnswer)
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

describe('whether a launch checks for updates (#3870)', () => {
  it('checks only in a packaged app a person launched', () => {
    expect(updatesEnabled({ packaged: true, automated: false })).toBe(true);
    // A build run from the source.
    expect(updatesEnabled({ packaged: false, automated: false })).toBe(false);
  });

  it('never checks in an automated launch: Playwright, SITEORIGIN_HEADLESS, or one shown with SITEORIGIN_HEADED', () => {
    const playwright = { __playwright_run: () => undefined };
    for (const [env, global] of [
      [{}, playwright],
      [{ SITEORIGIN_HEADLESS: '1' }, {}],
      [{ SITEORIGIN_HEADLESS: '1', SITEORIGIN_HEADED: '1' }, {}],
      [{ SITEORIGIN_HEADED: '1' }, playwright]
    ] as const) {
      const { automated } = launchMode(env, global);
      expect(updatesEnabled({ packaged: true, automated }), JSON.stringify(env)).toBe(false);
    }
  });

  it('loads electron-updater only through the lazy loader index.ts calls once updates are enabled', () => {
    // A static import would load it (and its update config) in every launch, the automated ones too.
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|tsx|mts)$/.test(name)) files.push(path);
      }
    };
    walk('src');
    const users = files.filter((f) => /['"]electron-updater['"]/.test(readFileSync(f, 'utf8')));
    expect(users).toEqual([join('src', 'main', 'lazy-packages.ts')]);
    expect(readFileSync('src/main/lazy-packages.ts', 'utf8')).toMatch(/onFirstUse<typeof import\('electron-updater'\)>\('electron-updater'\)/);
    // And the one call is behind updatesEnabled.
    const index = readFileSync('src/main/index.ts', 'utf8');
    const start = index.slice(index.indexOf('function startUpdates()'));
    expect(start.indexOf('updatesEnabled(')).toBeGreaterThan(-1);
    expect(start.indexOf('updatesEnabled(')).toBeLessThan(start.indexOf('electronUpdater()'));
  });
});

describe('in-app updates (#3870)', () => {
  it('takes over downloading and installing at quit from the updater', () => {
    const { updater } = setup();
    expect(updater.autoDownload).toBe(false);
    expect(updater.autoInstallOnAppQuit).toBe(true);
    expect(updater.autoRunAppAfterInstall).toBe(true);
  });

  it('checks in the background after a delay and then on an interval, saying nothing when there is no update', async () => {
    const { updater, time, states, prompts, updates } = setup();
    updates.start();
    await time.advance(999);
    expect(updater.checks).toHaveLength(0);
    await time.advance(1);
    expect(updater.checks).toHaveLength(1);
    expect(updates.state()).toEqual({ stage: 'checking' });
    updater.checks[0]!.resolve(none);
    await flush();
    expect(updates.state()).toEqual({ stage: 'idle' });
    expect(states.map((s) => s.stage)).toEqual(['checking', 'idle']);
    expect(Object.values(prompts).every((p) => p.mock.calls.length === 0)).toBe(true);
    // The next one is an interval after this one ended.
    expect(time.pending()).toEqual([60_000]);
    await time.advance(60_000);
    expect(updater.checks).toHaveLength(2);
  });

  it('downloads an update it finds with progress, then asks once to restart', async () => {
    const { updater, time, states, progress, prompts, quit, updates } = setup({}, false);
    updates.start();
    await time.advance(1000);
    updater.checks[0]!.resolve(available('1.1.0'));
    await flush();
    expect(updates.state()).toEqual({ stage: 'downloading', version: '1.1.0', percent: 0 });
    // A background check found it: nothing is said until it is ready.
    expect(prompts.downloading).not.toHaveBeenCalled();
    for (const percent of [1.5, 4.9, 5.2, 37, 99.9, 100]) updater.emit('download-progress', { percent });
    expect(states.filter((s) => s.stage === 'downloading').map((s) => (s.stage === 'downloading' ? s.percent : -1))).toEqual([0, 5, 35, 95, 100]);
    expect(progress.map((f) => (f === null ? f : Math.round(f * 1000) / 1000))).toEqual([0, 0.015, 0.049, 0.052, 0.37, 0.999, 1]);
    updater.downloads[0]!.resolve([]);
    await flush();
    expect(progress.at(-1)).toBeNull();
    expect(updates.state()).toEqual({ stage: 'ready', version: '1.1.0' });
    expect(prompts.restart).toHaveBeenCalledOnce();
    expect(prompts.restart).toHaveBeenCalledWith('1.1.0');
    // Later: nothing restarts, and the background checks stop asking the feed or the author.
    expect(quit).not.toHaveBeenCalled();
    await time.advance(60_000);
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
    // Asked again while it downloads: it says so again rather than checking twice.
    await updates.check(true);
    expect(prompts.downloading).toHaveBeenCalledTimes(2);
    expect(updater.checks).toHaveLength(3);
    updater.downloads[0]!.resolve([]);
    await third;
    expect(prompts.restart).toHaveBeenCalledWith('2.0.0');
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
  });

  it('goes back to checking after a failed download, clearing the progress', async () => {
    const { updater, progress, prompts, updates } = setup();
    const manual = updates.check(true);
    updater.checks[0]!.resolve(available('1.1.0'));
    await flush();
    updater.emit('download-progress', { percent: 40 });
    updater.downloads[0]!.reject(new Error('sha512 checksum mismatch'));
    await manual;
    expect(updates.state()).toEqual({ stage: 'idle' });
    expect(progress.at(-1)).toBeNull();
    expect(prompts.failed).toHaveBeenCalledWith('sha512 checksum mismatch');
    expect(prompts.restart).not.toHaveBeenCalled();
    const again = updates.check(false);
    expect(updater.checks).toHaveLength(2);
    updater.checks[1]!.resolve(none);
    await again;
  });

  it('reports a background check to the author who asks while it runs', async () => {
    const { updater, prompts, updates } = setup();
    const background = updates.check(false);
    await updates.check(true);
    // Joined, not a second request to the feed.
    expect(updater.checks).toHaveLength(1);
    updater.checks[0]!.resolve(none);
    await background;
    expect(prompts.upToDate).toHaveBeenCalledOnce();
  });

  it('restarts through the app’s own quit, which hands over to the installer once, and asks again after Later', async () => {
    const { updater, prompts, quit, updates } = setup({}, false);
    const found = updates.check(false);
    updater.checks[0]!.resolve(available('1.1.0'));
    await flush();
    updater.downloads[0]!.resolve([]);
    await found;
    expect(quit).not.toHaveBeenCalled();
    // Nothing chose to restart: an ordinary quit is not taken over.
    expect(updates.takeInstall()).toBe(false);

    // Restart to Install Update… asks again; Restart Now quits.
    prompts.restart.mockResolvedValueOnce(true);
    await updates.check(true);
    expect(prompts.restart).toHaveBeenCalledTimes(2);
    expect(updater.checks).toHaveLength(1);
    expect(quit).toHaveBeenCalledOnce();
    expect(updates.takeInstall()).toBe(true);
    // The installer's own quit passes.
    expect(updates.takeInstall()).toBe(false);

    // Keep editing at the quit calls the restart off.
    prompts.restart.mockResolvedValueOnce(true);
    await updates.check(true);
    updates.cancelInstall();
    expect(updates.takeInstall()).toBe(false);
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
    updates.dispose();
    answer.resolve(true);
    await found;
    expect(quit).not.toHaveBeenCalled();
    expect(updates.takeInstall()).toBe(false);
  });

  it('starts no download and asks nothing when a check ends after the app began quitting', async () => {
    const { updater, time, prompts, updates } = setup();
    const manual = updates.check(true);
    updates.dispose();
    updater.checks[0]!.resolve(available('1.1.0'));
    await manual;
    expect(updater.downloads).toHaveLength(0);
    expect(Object.values(prompts).every((p) => p.mock.calls.length === 0)).toBe(true);
    expect(time.pending()).toEqual([]);
    // Progress the updater still sends goes nowhere.
    expect(updater.listenerCount('download-progress')).toBe(0);
    // An error now has a listener, so it never throws.
    expect(() => updater.emit('error', new Error('late'))).not.toThrow();
  });

  it('on macOS, offers the restart only once Squirrel.Mac has staged the download', async () => {
    const native = new EventEmitter();
    const { updater, prompts, updates } = setup({ platform: 'darwin', native: native as never });
    const found = updates.check(false);
    updater.checks[0]!.resolve(available('1.1.0'));
    await flush();
    updater.downloads[0]!.resolve([]);
    await flush();
    // The download is handed to Squirrel.Mac, which has yet to check and stage it.
    expect(updates.state().stage).toBe('downloading');
    expect(prompts.restart).not.toHaveBeenCalled();
    native.emit('update-downloaded');
    await found;
    expect(updates.state()).toEqual({ stage: 'ready', version: '1.1.0' });
    expect(prompts.restart).toHaveBeenCalledOnce();
    expect(native.listenerCount('update-downloaded') + native.listenerCount('error')).toBe(0);
  });

  it('on macOS, reports staging that fails or never finishes, with what to do about a read-only volume', async () => {
    const native = new EventEmitter();
    const { updater, time, prompts, updates } = setup({ platform: 'darwin', native: native as never, stagingTimeoutMs: 5000 });
    const first = updates.check(true);
    updater.checks[0]!.resolve(available('1.1.0'));
    await flush();
    updater.downloads[0]!.resolve([]);
    await flush();
    native.emit('error', new Error('Cannot update while running on a read-only volume.'));
    await first;
    expect(updates.state()).toEqual({ stage: 'idle' });
    expect(prompts.failed).toHaveBeenLastCalledWith('Move SiteOrigin Builder to your Applications folder, open it from there, and check for updates again.');

    const second = updates.check(true);
    updater.checks[1]!.resolve(available('1.1.0'));
    await flush();
    updater.downloads[1]!.resolve([]);
    await flush();
    await time.advance(5000);
    await second;
    expect(prompts.failed).toHaveBeenLastCalledWith('The downloaded update was not ready to install in time.');
    expect(native.listenerCount('update-downloaded') + native.listenerCount('error')).toBe(0);
  });

  async function ready(extra: Partial<AppUpdatesOptions> = {}) {
    const s = setup(extra, false);
    const found = s.updates.check(false);
    s.updater.checks[0]!.resolve(available('1.1.0'));
    await flush();
    s.updater.downloads[0]!.resolve([]);
    await found;
    return s;
  }

  it('hands over to the installer on Windows and macOS, starting the new version after', async () => {
    const { updater, time, prompts, updates } = await ready();
    const failed = vi.fn();
    updates.install(failed);
    expect(updater.installs).toEqual([[false, true]]);
    // The app quits; the watchdog goes with it.
    updates.dispose();
    await time.advance(60_000);
    expect(failed).not.toHaveBeenCalled();
    expect(prompts.failed).not.toHaveBeenCalled();
  });

  it('puts the app back to running when the installer fails at once or never takes over', async () => {
    const first = await ready();
    first.updater.onInstall = () => first.updater.emit('error', new Error('No update filepath provided'));
    const failed = vi.fn();
    first.updates.install(failed);
    expect(failed).toHaveBeenCalledWith('No update filepath provided');
    expect(first.prompts.failed).toHaveBeenCalledWith('No update filepath provided');
    expect(first.time.pending()).toEqual([]);

    const second = await ready({ installTimeoutMs: 15_000 });
    const failedLater = vi.fn();
    second.updates.install(failedLater);
    await second.time.advance(14_999);
    expect(failedLater).not.toHaveBeenCalled();
    await second.time.advance(1);
    expect(failedLater).toHaveBeenCalledWith('The installer did not start.');
    // An error after that says nothing more.
    second.updater.emit('error', new Error('late'));
    expect(failedLater).toHaveBeenCalledOnce();

    const third = await ready();
    third.updater.onInstall = () => {
      throw new Error('spawn EACCES');
    };
    const failedThrow = vi.fn();
    third.updates.install(failedThrow);
    expect(failedThrow).toHaveBeenCalledWith('spawn EACCES');
  });

  it('on Linux, swaps the AppImage without starting it, then starts the new one once the app has gone', async () => {
    const { updater, relaunch, updates } = await ready({ platform: 'linux' });
    updater.onInstall = () => updater.emit('appimage-filename-updated', '/home/a/Apps/siteorigin-builder-1.1.0-linux-x86_64.AppImage');
    updates.install(vi.fn());
    expect(updater.installs).toEqual([[true, false]]);
    expect(relaunch).toHaveBeenCalledWith('/home/a/Apps/siteorigin-builder-1.1.0-linux-x86_64.AppImage');

    const failing = await ready({ platform: 'linux' });
    failing.updater.onInstall = () => failing.updater.emit('error', new Error('APPIMAGE env is not defined'));
    const failed = vi.fn();
    failing.updates.install(failed);
    expect(failing.relaunch).not.toHaveBeenCalled();
    expect(failed).toHaveBeenCalledWith('APPIMAGE env is not defined');
  });

  it('installs nothing without a downloaded update', () => {
    const { updater, updates } = setup();
    const failed = vi.fn();
    updates.install(failed);
    expect(updater.installs).toEqual([]);
    expect(failed).toHaveBeenCalledWith('There is no downloaded update to install.');
  });
});

describe('update error text', () => {
  it('keeps the first line, cut to a length a dialog can show', () => {
    expect(updateErrorText(new Error('Cannot find latest-mac.yml\n  at stack'))).toBe('Cannot find latest-mac.yml');
    expect(updateErrorText('x'.repeat(400))).toHaveLength(300);
    expect(updateErrorText(new Error(''))).toBe('Unknown error');
  });
});
