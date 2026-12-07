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
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { chmod, copyFile, mkdtemp, realpath, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';

/** Whether this launch checks for updates: only a packaged app a person launched. */
export function updatesEnabled({ packaged, automated }: { packaged: boolean; automated: boolean }): boolean {
  return packaged && !automated;
}

/** The first background check waits this long after launch, so it never competes with opening a project. */
export const FIRST_CHECK_MS = 30_000;
/** Then the feed is checked again this long after each check ends, while the app runs and no update is waiting. */
export const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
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
  /** The downloaded files: the installer (on macOS, none: Squirrel.Mac holds it). */
  downloadUpdate(): Promise<string[]>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(event: 'download-progress', listener: Listener<{ percent: number }>): unknown;
  on(event: 'error', listener: Listener<Error>): unknown;
  removeListener(event: 'download-progress', listener: Listener<{ percent: number }>): unknown;
  removeListener(event: 'error', listener: Listener<Error>): unknown;
}

/** Electron's own `autoUpdater` (Squirrel.Mac), as far as waiting for it to stage an update goes. */
export interface NativeUpdater {
  once(event: 'update-downloaded' | 'update-not-available', listener: () => void): unknown;
  once(event: 'error', listener: Listener<Error>): unknown;
  removeListener(event: 'update-downloaded' | 'update-not-available', listener: () => void): unknown;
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
  /** Start `file` once this process has gone (startAfterExit): how a replaced AppImage starts again. Settles once
   *  the process that will start it is running. */
  relaunch?: (file: string) => void | Promise<void>;
  /** Linux: put the downloaded AppImage in place of the running one (replaceAppImage), resolving to where it now is.
   *  Once `signal` is aborted (the install gave up waiting, or the app is going), the running one is left as it is. */
  installAppImage?: (downloaded: string, signal: AbortSignal) => Promise<string>;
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
  /**
   * Linux: the new AppImage is being put in place, or the process that starts it once this one has gone is starting.
   * Any other quit meanwhile (a second Quit, the last window closed) waits: the install quits the app itself once it
   * can, or puts it back to running when it fails or takes too long.
   */
  holdsQuit(): boolean;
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
  if (/read-only volume|translocat/i.test(text))
    return 'Move SiteOrigin Builder to your Applications folder, open it from there, and check for updates again.';
  const first = text.split('\n')[0]?.trim() ?? '';
  return first.length > 300 ? `${first.slice(0, 299)}…` : first || 'Unknown error';
}

/**
 * Listen for Squirrel.Mac staging the update it is about to be handed, from before the download so an early event is
 * never missed. `result` settles when it has staged it or failed; `stop` lets go without settling (the app quitting).
 */
function watchStaging(native: NativeUpdater) {
  let settle!: (error: Error | null) => void;
  const result = new Promise<void>((resolve, reject) => {
    settle = (error) => (error ? reject(error) : resolve());
  });
  result.catch(() => undefined);
  const stop = () => {
    native.removeListener('update-downloaded', done);
    native.removeListener('update-not-available', refused);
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
  // Its other way of ending: it found nothing to install in what it was handed.
  const refused = () => failed(new Error('The downloaded update could not be prepared for installing.'));
  native.once('update-downloaded', done);
  native.once('update-not-available', refused);
  native.once('error', failed);
  return { result, stop };
}

/**
 * Put a downloaded AppImage in place of the running one, `image`, and return the file now holding the new version.
 * electron-updater's own install deletes the running image before it moves the new one in, which leaves neither when
 * the move (a copy, from another disk) fails. Here the new image is copied into a private folder beside the real file
 * (through any symlink to it) and renamed over it in one step, so a failure leaves the old one as it was. It keeps the
 * old file's name, so shortcuts and the AppImage's own .home and .config folders still find it, and its permissions,
 * runnable by its owner. Every step is asynchronous: the copy (100 MiB and more) runs on libuv's thread pool, so the
 * editor window stays responsive while it is made.
 */
export async function replaceAppImage(image: string, downloaded: string, signal?: AbortSignal): Promise<string> {
  if (!isAbsolute(image)) throw new Error(`The running AppImage is not at a full path: ${image}`);
  const target = await realpath(image);
  const folder = await mkdtemp(join(dirname(target), '.siteorigin-update-'));
  try {
    const staged = join(folder, basename(target));
    signal?.throwIfAborted();
    await copyFile(downloaded, staged, constants.COPYFILE_EXCL);
    // A copy can't be stopped once started; given up on meanwhile, it is removed instead of put in place.
    signal?.throwIfAborted();
    await chmod(staged, ((await stat(target)).mode & 0o777) | 0o100);
    signal?.throwIfAborted();
    await rename(staged, target);
  } finally {
    // A leftover empty folder is all a failure here leaves; the replacement (or the error that stopped it) is what counts.
    await rm(folder, { recursive: true, force: true }).catch(() => undefined);
  }
  return target;
}

/** `value`, a list of paths, without those inside `dir` (the old AppImage's mount, about to go). */
function withoutPathsIn(value: string | undefined, dir: string | undefined, separator = ':'): string | undefined {
  if (value === undefined || !dir) return value;
  const prefix = dir.endsWith('/') ? dir : `${dir}/`;
  return value
    .split(separator)
    .filter((entry) => entry !== dir && !entry.startsWith(prefix))
    .join(separator);
}

/**
 * The waiter: closes every descriptor above stdio it was handed (an AppImage's runtime leaves its mount's keep-alive
 * pipe open in the app, and whatever holds it keeps the old image mounted), says it is ready, waits for process $1 to
 * exit, then runs the rest of its arguments. Bash, which an AppImage's own AppRun already needs, run with -p so no
 * startup file (BASH_ENV) runs first or prints something that would pass for its signal.
 */
const RELAUNCH_READY = 'siteorigin-relaunch-ready';

export const RELAUNCH_SCRIPT = [
  'for f in /proc/$$/fd/*; do n=${f##*/}; [[ $n =~ ^[0-9]+$ ]] && (( n > 2 )) && eval "exec $n>&-"; done',
  'printf %s "$RELAUNCH_READY"; exec >/dev/null',
  'while kill -0 "$1" 2>/dev/null; do sleep 0.2; done',
  'shift; exec "$@"'
].join('\n');

/**
 * Start `file` with `args` once process `pid` (this one) has exited, from a shell of its own that outlives it: the new
 * version then finds no running copy holding the single-instance lock. Started straight from this process, as a plain
 * child, so it can gain privileges as this one can (an AppImage mounts itself through the setuid fusermount). The old
 * mount's paths are left out of its environment. Resolves once the waiter is running and has let go of the old
 * descriptors; rejects if it never gets that far.
 */
export function startAfterExit(
  file: string,
  args: string[],
  pid: number = process.pid,
  run: typeof spawn = spawn,
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  const old = env.APPDIR;
  const cleaned: NodeJS.ProcessEnv = { ...env };
  for (const name of ['LD_LIBRARY_PATH', 'PATH', 'XDG_DATA_DIRS', 'GSETTINGS_SCHEMA_DIR']) {
    const value = withoutPathsIn(env[name], old);
    if (value) cleaned[name] = value;
    else delete cleaned[name];
  }
  // A launch whose only search path was the old mount's still needs bash, sleep and the new AppRun's env.
  cleaned.PATH ??= '/usr/local/bin:/usr/bin:/bin';
  delete cleaned.BASH_ENV;
  delete cleaned.ENV;
  cleaned.RELAUNCH_READY = RELAUNCH_READY;
  return new Promise<void>((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = run('/usr/bin/env', ['bash', '-p', '-c', RELAUNCH_SCRIPT, 'siteorigin-relaunch', String(pid), file, ...args], {
        detached: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: cleaned
      });
    } catch (error) {
      reject(error);
      return;
    }
    let ready = false;
    let said = '';
    const heard = (data: Buffer | string) => {
      said += String(data);
      if (!said.includes(RELAUNCH_READY)) return;
      ready = true;
      child.stdout?.off('data', heard);
      child.stdout?.destroy();
      child.unref();
      resolve();
    };
    child.stdout?.on('data', heard);
    child.once('error', (error) => {
      if (!ready) reject(error);
    });
    child.once('exit', (code) => {
      if (!ready) reject(new Error(`The new version could not be set to start (exit ${code ?? 'signal'}).`));
    });
  });
}

/**
 * Updates for a launch that has them: none (and electron-updater never loaded, `load` never called) in a build run
 * from the source or an automated launch. The checks start at once (the first after `firstCheckMs`).
 */
export function startAppUpdates(
  launch: { packaged: boolean; automated: boolean },
  load: () => Updater,
  options: Omit<AppUpdatesOptions, 'updater'>
): AppUpdates | null {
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
  const native = options.native ?? null;
  const onChange = options.onChange ?? (() => undefined);
  const onProgress = options.onProgress ?? (() => undefined);
  const log = options.log ?? (() => undefined);
  const later = options.setTimeout ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const cancel = options.clearTimeout ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const firstCheckMs = options.firstCheckMs ?? FIRST_CHECK_MS;
  const intervalMs = options.intervalMs ?? CHECK_INTERVAL_MS;
  const installTimeoutMs = options.installTimeoutMs ?? INSTALL_TIMEOUT_MS;

  // Checks and downloads are driven by their promises, one at a time, so each failure is reported once, by the
  // operation that met it.
  updater.autoDownload = false;
  // A downloaded update installs only when the author restarts for it, except on macOS, where Squirrel.Mac is handed
  // it only with this on and installs it whenever the app next quits. On Windows the installer run at a plain quit is
  // silent, and a shutdown can cut it off halfway; on Linux, replaceAppImage does the install instead.
  updater.autoInstallOnAppQuit = platform === 'darwin';
  // Windows: the installer starts the new version once it has installed it.
  updater.autoRunAppAfterInstall = true;

  let state: UpdateState = { stage: 'idle' };
  let timer: unknown = null;
  let disposed = false;
  /** The check (and download, and macOS staging) under way, until it has really ended: the next starts only then, since
   *  electron-updater hands a second caller the same request while the first is still out. */
  let running: Promise<void> | null = null;
  /** Report what the check under way finds: the author asked, or joined a background check by asking. */
  let report = false;
  let staging: ReturnType<typeof watchStaging> | null = null;
  /** The downloaded installer (Linux installs it itself). */
  let downloaded: string | null = null;
  /** The version the author was asked about: a background check never asks twice. */
  let asked: string | null = null;
  /** A restart question is open or waiting its turn: never two. */
  let asking = false;
  /** The version the author chose to restart into, from Restart Now until the installer has the app, Keep editing,
   *  or the install fails. */
  let restarting: string | null = null;
  /** The quit for the restart has been taken over: `takeInstall` answers yes once. */
  let claimed = false;
  let installing = false;
  /** Waiting for the installer to end the app; past INSTALL_TIMEOUT_MS the install failed. */
  let watchdog: unknown = null;
  /** Linux: from the start of putting the new AppImage in place until the install quits the app or fails. Aborting it
   *  leaves the running AppImage as it is; while it is set, any other quit waits (holdsQuit). */
  let placing: AbortController | null = null;
  /** Linux: the last copy into place, until it has ended and been cleaned up. One given up on runs on to its end, and
   *  the next waits for it, so two never fill the disk at once or one outlives the other's quit. */
  let copied: Promise<unknown> = Promise.resolve();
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
      restarting = version;
      claimed = false;
      quit();
    } finally {
      asking = false;
    }
  };

  /** One check, and the download of what it finds. */
  async function run(): Promise<void> {
    const fail = (what: string, error: unknown) => {
      if (disposed) return;
      const message = updateErrorText(error);
      log(`${what}: ${message}`);
      progressBar(null);
      set({ stage: 'idle' });
      if (report) void say(() => prompts.failed(message));
    };
    set({ stage: 'checking' });
    let found: UpdateCheck | null;
    try {
      found = await updater.checkForUpdates();
    } catch (error) {
      fail('Update check failed', error);
      return;
    }
    if (disposed) return;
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
    const watching = native ? watchStaging(native) : null;
    staging = watching;
    let files: string[];
    try {
      files = await updater.downloadUpdate();
      if (watching) await watching.result;
    } catch (error) {
      watching?.stop();
      fail('Update download failed', error);
      return;
    } finally {
      if (staging === watching) staging = null;
    }
    if (disposed) return;
    downloaded = Array.isArray(files) && typeof files[0] === 'string' ? files[0] : null;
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
      const op = run().finally(() => {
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
      const take = restarting !== null && !claimed && !installing && state.stage === 'ready' && state.version === restarting;
      // Taken, it stays chosen until the installer has the app or fails: no second Restart Now meanwhile.
      if (take) claimed = true;
      else if (!claimed) restarting = null;
      return take;
    },
    holdsQuit: () => placing !== null,
    cancelInstall: () => {
      if (!installing && !claimed) restarting = null;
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
      const finish = (error: unknown) => {
        if (settled) return;
        settled = true;
        installing = false;
        restarting = null;
        claimed = false;
        if (watchdog !== null) cancel(watchdog);
        watchdog = null;
        // A copy still under way is left to end on its own, and removed rather than put in place.
        placing?.abort();
        placing = null;
        updater.removeListener('error', caught);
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
      const watch = (message: string) => {
        if (watchdog !== null) cancel(watchdog);
        watchdog = later(() => {
          watchdog = null;
          finish(new Error(message));
        }, installTimeoutMs);
      };
      if (platform === 'linux') {
        // The new AppImage replaces this one without being started: started now, it would meet this one's
        // single-instance lock and quit. It starts once this process has gone.
        const installAppImage = options.installAppImage;
        const file = downloaded;
        if (!file || !installAppImage) {
          finish(new Error('This copy of SiteOrigin Builder cannot update itself.'));
          return;
        }
        const ours = new AbortController();
        placing = ours;
        // The copy runs off the main thread, so the app could quit under it: other quits wait until it ends (holdsQuit),
        // and no longer than this, so a copy that never ends can't keep the app from quitting.
        watch('The new version took too long to put in place.');
        const before = copied;
        void (async () => {
          await before;
          if (settled || disposed) return;
          const copying = installAppImage(file, ours.signal);
          copied = copying.catch(() => undefined);
          const placed = await copying;
          if (settled || disposed) return;
          watch('The installer did not start.');
          // Quit only once something is there to start the new version: else the app would close and stay closed.
          await relaunch(placed);
          if (settled || disposed) return;
          placing = null;
          quit();
        })().catch((error: unknown) => finish(error));
        return;
      }
      try {
        // Not silent, so Windows shows the installer's progress; the new version starts once it is in.
        updater.quitAndInstall(false, true);
      } catch (error) {
        finish(error);
      }
      if (settled) return;
      watch('The installer did not start.');
    },
    dispose: () => {
      disposed = true;
      if (timer !== null) cancel(timer);
      timer = null;
      // The app got as far as quitting: the installer, if any, has it.
      if (watchdog !== null) cancel(watchdog);
      watchdog = null;
      placing?.abort();
      placing = null;
      staging?.stop();
      staging = null;
      updater.removeListener('download-progress', progress);
      // The `error` listener stays: an install handed over while the app quits can still fail, and an EventEmitter
      // `error` with no listener throws.
    }
  };
}
