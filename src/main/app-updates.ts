/**
 * In-app updates (#3870): a packaged app checks the release feed the release workflows publish (electron-builder.yml's
 * `publish`, bundled as resources/app-update.yml), downloads a newer version, and asks to restart to install it.
 * electron-updater fetches the feed and the installer and checks every download against the SHA-512 the feed lists
 * (on macOS, Squirrel.Mac also checks the new app's signature before staging it); this module decides when to check,
 * what the author is told, and when to hand over to the installer.
 *
 * A build run from the source and every automated launch never check: `startAppUpdates` never even loads
 * electron-updater for them, so nothing reaches the network and nothing is asked. No Electron import, so the flow can
 * be driven with a fake updater and fake timers in a test.
 */

/** Whether this launch checks for updates: only a packaged app a person launched. */
export function updatesEnabled({ packaged, automated }: { packaged: boolean; automated: boolean }): boolean {
  return packaged && !automated;
}

/** The first background check waits this long after launch, so it never competes with opening a project. */
export const FIRST_CHECK_MS = 30_000;
/** Then the feed is checked again this long after each check ends, while the app runs and no update is waiting. */
export const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
/** A check of the feed that has not answered by now has failed. */
export const CHECK_TIMEOUT_MS = 60_000;
/** A download that has made no progress for this long has failed. */
export const DOWNLOAD_STALL_MS = 2 * 60 * 1000;
/** Squirrel.Mac checks and stages a downloaded update once it has it; past this, staging has failed. */
export const STAGING_TIMEOUT_MS = 5 * 60 * 1000;
/** After handing over to the installer, the app should be gone by now; if it is not, the install failed. */
export const INSTALL_TIMEOUT_MS = 30_000;
/** The menu's progress moves in steps this size, so the menu is not rebuilt on every progress event. */
export const PROGRESS_STEP = 5;

/** What electron-updater's check answers with, as far as this module reads it. */
export interface UpdateCheck {
  isUpdateAvailable: boolean;
  updateInfo: { version: string };
}

type Listener<T> = (value: T) => void;

/** The part of electron-updater's `AppUpdater` this module uses (a fake stands in for it in tests). */
export interface Updater {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  autoRunAppAfterInstall: boolean;
  /** Null when this installation cannot update itself (an AppImage run without its launcher, say). */
  checkForUpdates(): Promise<UpdateCheck | null>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(event: 'download-progress', listener: Listener<{ percent: number }>): unknown;
  on(event: 'error', listener: Listener<Error>): unknown;
  on(event: 'appimage-filename-updated', listener: Listener<string>): unknown;
  removeListener(event: 'download-progress', listener: Listener<{ percent: number }>): unknown;
  removeListener(event: 'error', listener: Listener<Error>): unknown;
  removeListener(event: 'appimage-filename-updated', listener: Listener<string>): unknown;
}

/** Electron's own `autoUpdater` (Squirrel.Mac), as far as waiting for it to stage an update goes. */
export interface NativeUpdater {
  once(event: 'update-downloaded', listener: () => void): unknown;
  once(event: 'error', listener: Listener<Error>): unknown;
  removeListener(event: 'update-downloaded', listener: () => void): unknown;
  removeListener(event: 'error', listener: Listener<Error>): unknown;
}

/**
 * Where updating is: nothing under way, asking the feed, downloading a newer version (`percent` from 0 to 100, in
 * PROGRESS_STEP steps), or a downloaded version waiting for the app to restart.
 */
export type UpdateState =
  | { stage: 'idle' }
  | { stage: 'checking' }
  | { stage: 'downloading'; version: string; percent: number }
  | { stage: 'ready'; version: string };

/** What the author is told, as native dialogs in index.ts. Each resolves once the dialog is closed; one shows at a time. */
export interface UpdatePrompts {
  /** A check the author asked for found nothing newer than `version`, the one running. */
  upToDate(version: string): Promise<void>;
  /** A check the author asked for found `version`, now downloading. */
  downloading(version: string): Promise<void>;
  /** A check, download or install the author asked for failed. */
  failed(message: string): Promise<void>;
  /** A check the author asked for, on an installation that cannot update itself. */
  unsupported(): Promise<void>;
  /**
   * `version` is downloaded: true to restart and install it now, false for later. `manual` when the author asked
   * (Restart to Install Update…, or a check they asked for); null when it could not be asked now (no editor window to
   * ask over), so it is asked when one opens (`remind`).
   */
  restart(version: string, manual: boolean): Promise<boolean | null>;
}

export interface AppUpdatesOptions {
  updater: Updater;
  /** The version running. */
  currentVersion: string;
  platform: NodeJS.Platform;
  prompts: UpdatePrompts;
  /** Quit the app through its own quit, which saves and closes the project before it asks `takeInstall()`. */
  quit: () => void;
  /** Start `execPath` once this process has quit (Electron's app.relaunch): how a replaced AppImage starts again. */
  relaunch?: (execPath: string) => void;
  /** Why the downloaded update cannot be installed here (not enough room beside an AppImage, say), or null. Asked
   *  before the app quits for a restart. */
  installProblem?: () => string | null;
  /** macOS: Electron's autoUpdater, which must have staged a download before a restart can install it. */
  native?: NativeUpdater | null;
  /** The running AppImage, which the installer replaces: APPIMAGE in its launcher's environment. */
  appImage?: string;
  /** The state changed (the menu shows it). */
  onChange?: (state: UpdateState) => void;
  /** Download progress for the window's progress bar: 0 to 1, or null when no download is under way. */
  onProgress?: (fraction: number | null) => void;
  /** A line for the main log. */
  log?: (message: string) => void;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
  firstCheckMs?: number;
  intervalMs?: number;
  checkTimeoutMs?: number;
  downloadStallMs?: number;
  stagingTimeoutMs?: number;
  installTimeoutMs?: number;
}

export interface AppUpdates {
  state(): UpdateState;
  /** Start the background checks: the first after `firstCheckMs`, then `intervalMs` after each check ends. */
  start(): void;
  /**
   * Check the feed now. `manual` is a check the author asked for (Check for Updates…), which reports what it found and
   * resolves once that is said; a background one speaks up only once an update is downloaded. Asked while a check or
   * download is under way, it joins it. With an update downloaded, a manual check asks about the restart again.
   */
  check(manual: boolean): Promise<void>;
  /** An editor window opened: ask about a downloaded update that could not be asked about before. */
  remind(): void;
  /**
   * Asked by the app's quit at the moment it would go ahead, with the project saved and closed: true when the author
   * chose to restart into a downloaded update, which the quit then hands to `install()` instead of quitting. Once.
   */
  takeInstall(): boolean;
  /** The author kept editing when the quit for a restart asked: the update stays downloaded, and nothing restarts. */
  cancelInstall(): void;
  /**
   * Hand over to the installer, which quits the app and starts the new version. When that fails (at once, or the app
   * is still running INSTALL_TIMEOUT_MS later), `failed` is told why, and then the author.
   */
  install(failed: (message: string) => void): void;
  /** Stop the timers and listeners and say nothing more: the app is quitting. */
  dispose(): void;
}

/** What to tell the author about an error: its first line, or what to do about one that has a known cause. */
export function updateErrorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  // Squirrel.Mac cannot replace an app run from the disk image or from a folder macOS keeps it apart in (translocation).
  if (/read-only volume|translocat/i.test(text)) return 'Move SiteOrigin Builder to your Applications folder, open it from there, and check for updates again.';
  const first = text.split('\n')[0]?.trim() ?? '';
  return first.length > 300 ? `${first.slice(0, 299)}…` : first || 'Unknown error';
}

/**
 * Listen for Squirrel.Mac staging the update it is about to be handed (from before the download, so an early event is
 * never missed). `wait` arms the deadline once the download is done: the time a slow download takes never counts.
 */
function watchStaging(native: NativeUpdater, later: (fn: () => void, ms: number) => unknown, cancel: (handle: unknown) => void) {
  let over = false;
  let timer: unknown = null;
  let settle!: (error: Error | null) => void;
  const result = new Promise<void>((resolve, reject) => {
    settle = (error) => (error ? reject(error) : resolve());
  });
  result.catch(() => undefined);
  const stop = () => {
    over = true;
    if (timer !== null) cancel(timer);
    timer = null;
    native.removeListener('update-downloaded', done);
    native.removeListener('error', failed);
  };
  const done = () => {
    stop();
    settle(null);
  };
  const failed = (error: Error) => {
    stop();
    settle(error);
  };
  native.once('update-downloaded', done);
  native.once('error', failed);
  return {
    wait(ms: number): Promise<void> {
      if (!over) timer = later(() => failed(new Error('The downloaded update was not ready to install in time.')), ms);
      return result;
    },
    stop
  };
}

/**
 * Updates for a launch that has them: none (and electron-updater never loaded, `load` never called) in a build run
 * from the source or an automated launch. The checks start at once (the first after `firstCheckMs`).
 */
export function startAppUpdates(launch: { packaged: boolean; automated: boolean }, load: () => Updater, options: Omit<AppUpdatesOptions, 'updater'>): AppUpdates | null {
  if (!updatesEnabled(launch)) return null;
  let updater: Updater;
  try {
    updater = load();
  } catch (error) {
    options.log?.(`In-app updates are unavailable: ${updateErrorText(error)}`);
    return null;
  }
  const updates = createAppUpdates({ ...options, updater });
  updates.start();
  return updates;
}

export function createAppUpdates(options: AppUpdatesOptions): AppUpdates {
  const { updater, currentVersion, platform, prompts, quit } = options;
  const relaunch = options.relaunch ?? (() => undefined);
  const installProblem = options.installProblem ?? (() => null);
  const native = options.native ?? null;
  const onChange = options.onChange ?? (() => undefined);
  const onProgress = options.onProgress ?? (() => undefined);
  const log = options.log ?? (() => undefined);
  const later = options.setTimeout ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const cancel = options.clearTimeout ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const firstCheckMs = options.firstCheckMs ?? FIRST_CHECK_MS;
  const intervalMs = options.intervalMs ?? CHECK_INTERVAL_MS;
  const checkTimeoutMs = options.checkTimeoutMs ?? CHECK_TIMEOUT_MS;
  const downloadStallMs = options.downloadStallMs ?? DOWNLOAD_STALL_MS;
  const stagingTimeoutMs = options.stagingTimeoutMs ?? STAGING_TIMEOUT_MS;
  const installTimeoutMs = options.installTimeoutMs ?? INSTALL_TIMEOUT_MS;

  // Checks and downloads are driven by their promises, one at a time, so each failure is reported once, by the
  // operation that met it.
  updater.autoDownload = false;
  // A downloaded update installs only when the author restarts for it, except on macOS, where Squirrel.Mac is handed
  // it only with this on and installs it whenever the app next quits. On Windows the installer run at a plain quit is
  // silent, and a shutdown can cut it off halfway; an AppImage is swapped out before its replacement is in place.
  updater.autoInstallOnAppQuit = platform === 'darwin';
  // Windows: the installer starts the new version once it has installed it.
  updater.autoRunAppAfterInstall = true;

  let state: UpdateState = { stage: 'idle' };
  let timer: unknown = null;
  let disposed = false;
  /** The check (and download) under way, until it ends. */
  let running: Promise<void> | null = null;
  /** Bumped by each check: a check's late answer counts only while it is still the latest. */
  let attempt = 0;
  /** Report what the check under way finds: the author asked, or joined a background check by asking. */
  let report = false;
  /** Kept alive while a download makes progress; fails the download when it stalls. */
  let kick: (() => void) | null = null;
  let staging: ReturnType<typeof watchStaging> | null = null;
  /** The version the author was asked about: a background check never asks twice. */
  let asked: string | null = null;
  /** A restart question is open or waiting its turn: never two. */
  let asking = false;
  /** The version the author chose to restart into, from Restart Now until the installer has the app, Keep editing,
   *  or the install fails. */
  let restarting: string | null = null;
  let installing = false;
  /** Waiting for the installer to end the app; past INSTALL_TIMEOUT_MS the install failed. */
  let watchdog: unknown = null;
  /** The dialogs, one after another: a new one waits for the one before to close. */
  let dialogs: Promise<unknown> = Promise.resolve();

  const set = (next: UpdateState) => {
    state = next;
    if (!disposed) onChange(state);
  };
  const progressBar = (fraction: number | null) => {
    if (!disposed) onProgress(fraction);
  };
  function say<T>(show: () => Promise<T>): Promise<T | undefined> {
    const next = dialogs.then(
      () => (disposed ? undefined : show()),
      () => undefined
    );
    dialogs = next.catch((error: unknown) => log(`An update dialog failed: ${updateErrorText(error)}`));
    return next.catch(() => undefined);
  }

  const progress = ({ percent }: { percent: number }) => {
    if (state.stage !== 'downloading' || !Number.isFinite(percent)) return;
    kick?.();
    const clamped = Math.max(0, Math.min(100, percent));
    progressBar(clamped / 100);
    const step = Math.floor(clamped / PROGRESS_STEP) * PROGRESS_STEP;
    if (step !== state.percent) set({ ...state, percent: step });
  };
  // An EventEmitter `error` with no listener throws, so there is always one. Errors met by a check, download or install
  // are reported by it; any other (Squirrel.Mac's own, say) is only logged.
  const errored = (error: Error) => {
    if (!running && !installing) log(`Update error: ${updateErrorText(error)}`);
  };
  updater.on('download-progress', progress);
  updater.on('error', errored);

  const schedule = (ms: number) => {
    if (timer !== null) cancel(timer);
    timer = null;
    // Nothing to look for while an update waits to be installed.
    if (disposed || state.stage === 'ready') return;
    timer = later(() => {
      timer = null;
      void check(false);
    }, ms);
  };

  /** `promise`, failing with `message` once `ms` pass without it settling (or, with `kicked`, without a kick). */
  function deadline<T>(promise: Promise<T>, ms: number, message: string, kicked = false): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let handle: unknown = null;
      const arm = () => {
        if (handle !== null) cancel(handle);
        handle = later(() => {
          handle = null;
          if (kicked) kick = null;
          reject(new Error(message));
        }, ms);
      };
      const end = () => {
        if (handle !== null) cancel(handle);
        handle = null;
        if (kicked) kick = null;
      };
      if (kicked) kick = arm;
      arm();
      promise.then(
        (value) => {
          end();
          resolve(value);
        },
        (error: unknown) => {
          end();
          reject(error);
        }
      );
    });
  }

  const askRestart = async (version: string, manual: boolean) => {
    if (asking || restarting !== null || disposed) return;
    asking = true;
    try {
      const answer = await say(() => prompts.restart(version, manual));
      // Not asked (no window to ask over): asked again when one opens.
      if (answer === null) return;
      asked = version;
      // The answer counts only for the update still waiting, and never once the app is going.
      if (answer !== true || disposed || state.stage !== 'ready' || state.version !== version) return;
      const problem = installProblem();
      if (problem) {
        log(`Update ${version} cannot be installed: ${problem}`);
        void say(() => prompts.failed(problem));
        return;
      }
      restarting = version;
      quit();
    } finally {
      asking = false;
    }
  };

  /** One check, and the download of what it finds; `id` is its attempt. */
  async function run(id: number): Promise<void> {
    const current = () => id === attempt && !disposed;
    const fail = (what: string, error: unknown) => {
      if (!current()) return;
      const message = updateErrorText(error);
      log(`${what}: ${message}`);
      progressBar(null);
      set({ stage: 'idle' });
      if (report) void say(() => prompts.failed(message));
    };
    set({ stage: 'checking' });
    let found: UpdateCheck | null;
    try {
      found = await deadline(updater.checkForUpdates(), checkTimeoutMs, 'The update server did not answer.');
    } catch (error) {
      fail('Update check failed', error);
      return;
    }
    if (!current()) return;
    if (!found) {
      log('Update check skipped: this installation cannot update itself.');
      set({ stage: 'idle' });
      if (report) void say(() => prompts.unsupported());
      return;
    }
    if (!found.isUpdateAvailable) {
      set({ stage: 'idle' });
      if (report) void say(() => prompts.upToDate(currentVersion));
      return;
    }
    const version = found.updateInfo.version;
    log(`Update ${version} found; downloading.`);
    set({ stage: 'downloading', version, percent: 0 });
    progressBar(0);
    // Said while it downloads, not after: the dialog never holds the download up.
    if (report) void say(() => prompts.downloading(version));
    // Squirrel.Mac is handed the download at its end and stages it on its own.
    const watching = native ? watchStaging(native, later, cancel) : null;
    staging = watching;
    try {
      await deadline(updater.downloadUpdate(), downloadStallMs, 'The download stopped.', true);
      if (watching) await watching.wait(stagingTimeoutMs);
    } catch (error) {
      watching?.stop();
      fail('Update download failed', error);
      return;
    } finally {
      if (staging === watching) staging = null;
    }
    if (!current()) return;
    progressBar(null);
    log(`Update ${version} downloaded.`);
    set({ stage: 'ready', version });
    if (report || asked !== version) void askRestart(version, report);
  }

  async function check(manual: boolean): Promise<void> {
    if (disposed) return;
    if (state.stage === 'ready') {
      if (manual) await askRestart(state.version, true);
      return;
    }
    if (running) {
      // A check or download is under way: the author who asks hears how it ends.
      if (manual) {
        report = true;
        if (state.stage === 'downloading') {
          const version = state.version;
          void say(() => prompts.downloading(version));
        }
      }
      await running;
    } else {
      report = manual;
      const id = ++attempt;
      const op = run(id).finally(() => {
        if (running === op) running = null;
        schedule(intervalMs);
      });
      running = op;
      await op;
    }
    if (manual) await dialogs;
  }

  return {
    state: () => state,
    start: () => schedule(firstCheckMs),
    check,
    remind: () => {
      if (state.stage === 'ready' && asked !== state.version) void askRestart(state.version, false);
    },
    takeInstall: () => {
      const take = restarting !== null && !installing && state.stage === 'ready' && state.version === restarting;
      // Taken, it stays chosen until the installer has the app or fails: no second Restart Now meanwhile.
      if (!take) restarting = null;
      return take;
    },
    cancelInstall: () => {
      if (!installing) restarting = null;
    },
    install: (failed) => {
      if (installing || disposed) return;
      if (state.stage !== 'ready') {
        restarting = null;
        failed('There is no downloaded update to install.');
        return;
      }
      log(`Installing update ${state.version}.`);
      installing = true;
      let settled = false;
      let appImage: string | null = null;
      const renamed = (file: string) => {
        appImage = file;
      };
      const finish = (error: unknown) => {
        if (settled) return;
        settled = true;
        installing = false;
        restarting = null;
        if (watchdog !== null) cancel(watchdog);
        watchdog = null;
        updater.removeListener('error', caught);
        updater.removeListener('appimage-filename-updated', renamed);
        // The app is quitting after all: nothing to say.
        if (disposed) return;
        const message = updateErrorText(error);
        log(`Update install failed: ${message}`);
        // The app is put back to running first, so it can be used (and quit) while the author reads why.
        failed(message);
        void say(() => prompts.failed(message));
      };
      // Every updater reports a failed install as an `error`, and some (Windows, Linux) only that way.
      const caught = (error: Error) => finish(error);
      updater.on('error', caught);
      updater.on('appimage-filename-updated', renamed);
      try {
        if (platform === 'linux') {
          // Swap the AppImage in place without starting it: started now, the new version would meet this one's
          // single-instance lock and quit. It starts once this process has gone.
          updater.quitAndInstall(true, false);
          const file = appImage ?? options.appImage;
          if (!settled && file) relaunch(file);
        } else {
          // Not silent, so Windows shows the installer's progress; the new version starts once it is in.
          updater.quitAndInstall(false, true);
        }
      } catch (error) {
        finish(error);
      }
      if (settled) return;
      watchdog = later(() => {
        watchdog = null;
        finish(new Error('The installer did not start.'));
      }, installTimeoutMs);
    },
    dispose: () => {
      disposed = true;
      if (timer !== null) cancel(timer);
      timer = null;
      // The app got as far as quitting: the installer, if any, has it.
      if (watchdog !== null) cancel(watchdog);
      watchdog = null;
      staging?.stop();
      staging = null;
      updater.removeListener('download-progress', progress);
      // The `error` listener stays: an install handed over while the app quits can still fail, and an EventEmitter
      // `error` with no listener throws.
    }
  };
}
