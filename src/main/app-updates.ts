/**
 * In-app updates (#3870): a packaged app checks the release feed the release workflows publish (electron-builder.yml's
 * `publish`, bundled as resources/app-update.yml), downloads a newer version, and asks to restart to install it.
 * electron-updater fetches the feed and the installer and checks every download against the SHA-512 the feed lists
 * (on macOS, Squirrel.Mac also checks the new app's signature before staging it); this module decides when to check,
 * what the author is told, and when to hand over to the installer.
 *
 * A build run from the source and every automated launch never check: `updatesEnabled` says no, and index.ts then
 * never loads electron-updater at all, so nothing reaches the network and nothing is asked. No Electron import, so the
 * flow can be driven with a fake updater and fake timers in a test.
 */

/** Whether this launch checks for updates: only a packaged app a person launched. */
export function updatesEnabled({ packaged, automated }: { packaged: boolean; automated: boolean }): boolean {
  return packaged && !automated;
}

/** The first background check waits this long after launch, so it never competes with opening a project. */
export const FIRST_CHECK_MS = 30_000;
/** Then the feed is checked again this long after each check ends, while the app runs. */
export const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
/** Squirrel.Mac checks and stages a downloaded update; past this, staging is taken to have failed. */
export const STAGING_TIMEOUT_MS = 5 * 60 * 1000;
/** After handing over to the installer, the app should be gone by now; if it is not, the install failed. */
export const INSTALL_TIMEOUT_MS = 15_000;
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

/** What the author is told, as native dialogs in index.ts. Each resolves once the dialog is closed. */
export interface UpdatePrompts {
  /** A check the author asked for found nothing newer than `version`, the one running. */
  upToDate(version: string): Promise<void>;
  /** A check the author asked for found `version`, now downloading. */
  downloading(version: string): Promise<void>;
  /** A check or download the author asked for failed, or an install did. */
  failed(message: string): Promise<void>;
  /** A check the author asked for, on an installation that cannot update itself. */
  unsupported(): Promise<void>;
  /** `version` is downloaded: true to restart and install it now, false for later (it installs when the app quits). */
  restart(version: string): Promise<boolean>;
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
  /** macOS: Electron's autoUpdater, which must have staged a download before a restart can install it. */
  native?: NativeUpdater | null;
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
  stagingTimeoutMs?: number;
  installTimeoutMs?: number;
}

export interface AppUpdates {
  state(): UpdateState;
  /** Start the background checks: the first after `firstCheckMs`, then `intervalMs` after each ends. */
  start(): void;
  /**
   * Check the feed now. `manual` is a check the author asked for (Check for Updates…), which reports what it found; a
   * background one speaks up only once an update is downloaded. With an update downloaded, a manual check asks about
   * the restart again instead.
   */
  check(manual: boolean): Promise<void>;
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
  /** Stop the timers and the progress listener: the app is quitting. */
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

/** A promise that settles when Squirrel.Mac has staged the update it was handed, fails, or takes too long. */
function staged(native: NativeUpdater, timeoutMs: number, later: (fn: () => void, ms: number) => unknown, cancel: (handle: unknown) => void): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const off = () => {
      cancel(timer);
      native.removeListener('update-downloaded', done);
      native.removeListener('error', failed);
    };
    const done = () => {
      off();
      resolve();
    };
    const failed = (error: Error) => {
      off();
      reject(error);
    };
    const timer = later(() => failed(new Error('The downloaded update was not ready to install in time.')), timeoutMs);
    native.once('update-downloaded', done);
    native.once('error', failed);
  });
}

export function createAppUpdates(options: AppUpdatesOptions): AppUpdates {
  const { updater, currentVersion, platform, prompts, quit } = options;
  const relaunch = options.relaunch ?? (() => undefined);
  const native = options.native ?? null;
  const onChange = options.onChange ?? (() => undefined);
  const onProgress = options.onProgress ?? (() => undefined);
  const log = options.log ?? (() => undefined);
  const later = options.setTimeout ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const cancel = options.clearTimeout ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const firstCheckMs = options.firstCheckMs ?? FIRST_CHECK_MS;
  const intervalMs = options.intervalMs ?? CHECK_INTERVAL_MS;
  const stagingTimeoutMs = options.stagingTimeoutMs ?? STAGING_TIMEOUT_MS;
  const installTimeoutMs = options.installTimeoutMs ?? INSTALL_TIMEOUT_MS;

  // Checks and downloads are driven by their promises, one at a time, so each failure is reported once, by the
  // operation that met it.
  updater.autoDownload = false;
  // A downloaded update the author put off installs when the app next quits (on macOS, Squirrel.Mac stages it then).
  updater.autoInstallOnAppQuit = true;
  // Windows: the installer starts the new version once it has installed it.
  updater.autoRunAppAfterInstall = true;

  let state: UpdateState = { stage: 'idle' };
  let timer: unknown = null;
  let disposed = false;
  /** A check or download is under way: the updater's `error` event belongs to it, which reports it. */
  let busy = false;
  /** Report what the check under way finds: the author asked, or joined a background check by asking. */
  let report = false;
  /** The version the author was already asked about unprompted: a background check never asks twice. */
  let asked: string | null = null;
  /** A restart question is open: never two at once. */
  let asking = false;
  /** The version the author chose to restart into, until the quit takes it or is called off. */
  let intent: string | null = null;
  /** Waiting for the installer to end the app; past INSTALL_TIMEOUT_MS the install failed. */
  let watchdog: unknown = null;

  const set = (next: UpdateState) => {
    state = next;
    onChange(state);
  };

  const progress = ({ percent }: { percent: number }) => {
    if (state.stage !== 'downloading' || !Number.isFinite(percent)) return;
    const clamped = Math.max(0, Math.min(100, percent));
    onProgress(clamped / 100);
    const step = Math.floor(clamped / PROGRESS_STEP) * PROGRESS_STEP;
    if (step !== state.percent) set({ ...state, percent: step });
  };
  // An EventEmitter `error` with no listener throws, so there is always one. Errors met by a check or download are
  // reported by its promise; any other (Squirrel.Mac's own, say) is only logged.
  const errored = (error: Error) => {
    if (!busy) log(`Update error: ${updateErrorText(error)}`);
  };
  updater.on('download-progress', progress);
  updater.on('error', errored);

  const schedule = (ms: number) => {
    if (disposed) return;
    if (timer !== null) cancel(timer);
    timer = later(() => {
      timer = null;
      void check(false).finally(() => schedule(intervalMs));
    }, ms);
  };

  const askRestart = async (version: string) => {
    if (asking || disposed) return;
    asking = true;
    asked = version;
    try {
      const now = await prompts.restart(version);
      // The answer counts only for the update still waiting: never one replaced, or an app already going.
      if (now && !disposed && state.stage === 'ready' && state.version === version) {
        intent = version;
        quit();
      }
    } finally {
      asking = false;
    }
  };

  const fail = async (what: string, error: unknown) => {
    const message = updateErrorText(error);
    log(`${what}: ${message}`);
    onProgress(null);
    set({ stage: 'idle' });
    if (report && !disposed) await prompts.failed(message);
  };

  async function check(manual: boolean): Promise<void> {
    if (disposed) return;
    if (state.stage === 'ready') {
      if (manual) await askRestart(state.version);
      return;
    }
    if (state.stage === 'downloading') {
      if (manual) await prompts.downloading(state.version);
      return;
    }
    if (state.stage === 'checking') {
      // A background check is under way: the author who asked hears what it finds.
      if (manual) report = true;
      return;
    }
    report = manual;
    busy = true;
    set({ stage: 'checking' });
    try {
      let found: UpdateCheck | null;
      try {
        found = await updater.checkForUpdates();
      } catch (error) {
        await fail('Update check failed', error);
        return;
      }
      if (disposed) return;
      if (!found) {
        log('Update check skipped: this installation cannot update itself.');
        set({ stage: 'idle' });
        if (report) await prompts.unsupported();
        return;
      }
      if (!found.isUpdateAvailable) {
        set({ stage: 'idle' });
        if (report) await prompts.upToDate(currentVersion);
        return;
      }
      const version = found.updateInfo.version;
      log(`Update ${version} found; downloading.`);
      set({ stage: 'downloading', version, percent: 0 });
      onProgress(0);
      // Said while it downloads, not after: the dialog never holds the download up.
      if (report) void prompts.downloading(version);
      // Squirrel.Mac is handed the download at its end and stages it on its own: listen before it can finish.
      const ready = native ? staged(native, stagingTimeoutMs, later, cancel) : null;
      ready?.catch(() => undefined);
      try {
        await updater.downloadUpdate();
        await ready;
      } catch (error) {
        await fail('Update download failed', error);
        return;
      }
      onProgress(null);
      if (disposed) return;
      log(`Update ${version} downloaded.`);
      set({ stage: 'ready', version });
    } finally {
      busy = false;
    }
    // Read afresh: `set` changed it from the callbacks above, which narrowing cannot see.
    const now = state as UpdateState;
    if (now.stage === 'ready' && (report || asked !== now.version)) await askRestart(now.version);
  }

  return {
    state: () => state,
    start: () => schedule(firstCheckMs),
    check,
    takeInstall: () => {
      const take = intent !== null && state.stage === 'ready' && state.version === intent;
      intent = null;
      return take;
    },
    cancelInstall: () => {
      intent = null;
    },
    install: (failed) => {
      if (state.stage !== 'ready') {
        failed('There is no downloaded update to install.');
        return;
      }
      log(`Installing update ${state.version}.`);
      let settled = false;
      let handedOver = false;
      let appImage: string | null = null;
      const renamed = (file: string) => {
        appImage = file;
      };
      const finish = (error: unknown) => {
        if (settled) return;
        settled = true;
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
        void prompts.failed(message);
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
          const file = appImage ?? process.env.APPIMAGE;
          if (!settled && file) relaunch(file);
        } else {
          // Not silent, so Windows shows the installer's progress; the new version starts once it is in.
          updater.quitAndInstall(false, true);
        }
        handedOver = true;
      } catch (error) {
        finish(error);
      }
      if (!handedOver || settled) return;
      watchdog = later(() => {
        watchdog = null;
        finish(new Error('The installer did not start.'));
      }, installTimeoutMs);
    },
    dispose: () => {
      disposed = true;
      if (timer !== null) cancel(timer);
      timer = null;
      // The app got as far as quitting: the installer has it.
      if (watchdog !== null) cancel(watchdog);
      watchdog = null;
      updater.removeListener('download-progress', progress);
    }
  };
}
