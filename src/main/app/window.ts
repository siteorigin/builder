/**
 * The editor window: made, guarded, brought back after a crash, and cleared up after when it closes.
 */
import { BrowserWindow, app, shell, dialog, webFrameMain, Menu, screen as displays } from 'electron';
import type { WebContents } from 'electron';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { perf } from '../perf';
import { PERF_ARG } from '@shared/perf';
import { APP_NAME } from '@shared/app-name';
import { externalLink } from '@shared/links';
import { isCommandMenuKey, canvasKeyRoute, forwardsCursorChatKey, forwardsKey } from '../history-keys';
import { DEFAULT_WINDOW, minimumWindowSize, windowChromeOptions, opensMenuKey } from '@shared/window-chrome';
import { trace, traced } from '../trace';
import { writingMenuTemplate } from '../writing-menu';
import { loadSettings, currentShortcuts } from '../settings';
import {
  canvasPreviewUrl,
  previewNavigationAllowed as navigationAllowed,
  leavesComponentPreview,
  playerFrameAllowed
} from '../player-frames';
import { blockWebviews } from '../editor-security';
import { chromePlatformArgs } from '@shared/chrome-platform';
import { windowIcon } from '../window-icon';
import { type V8CachePolicy, pruneMainCodeCache, keepsMainCode, mainCodeCacheDir, mainCodeBuild } from '../code-cache';
import { createWindowHealth } from '../window-health';
import { RECOVERY_CSP, recoveryPage, recoveryReloadUrl, recoveryPageUrl, crashQuestion } from '../recovery-page';
import { svelteCompiler } from '../lazy-packages';
import {
  installingUpdate,
  win,
  setAppearance,
  setWin,
  windowScheme,
  windowBackground,
  updates,
  motionPreviews,
  aiFeaturesOn,
  recordingShortcut,
  quitState,
  healths,
  quitAccepted,
  setRecordingShortcut,
  setCanvasScheme
} from './state';
import { here, editorCodeCache, headless, automated, isEditorUrl, desktop, editorUrl } from './launch';
import { controller, helpRequests, pastedImages, stockPhotos } from './services';
import { launchLine, logging, crashLog } from './log';
import { menuCommands, leaveGate, opensWindowWith } from './commands';
import { hideMenuBar, setCommandMenuKeyAt, refreshRecentMenu, clearViewState } from './menu';
import { themeCatalogue, packs } from './themes';
import {
  thumbCapturer,
  keptCamera,
  motionChecker,
  reviewShooter,
  pageChecker,
  websiteInspector,
  layoutInspector,
  componentInspector
} from './inspection';
import { startupChat } from './providers';
import { responsiveChecks } from './assistant';
import { dictationService } from './dictation';
import { deepLinks } from './links';

/** Load the Svelte compiler ahead of the first open; a failure here is left for the check that needs it to report. */
const warmSvelteCompiler = () => {
  try {
    svelteCompiler();
  } catch {
    // Reported by whatever asks for it next.
  }
};

/** The window's pages and frames in the trace: their loads, failures, console output and crashes. */
function traceWindow(self: BrowserWindow) {
  const contents = self.webContents;
  // An address without its query or fragment, which can carry what a page was given.
  const where = (url: string) => {
    const bare = url.replace(/[?#].*$/s, '');
    return bare.length > 200 ? `${bare.slice(0, 200)}…` : bare;
  };
  // Warnings and errors only: what a page logs as it works (a component's own console.log) is its business, not the trace's.
  contents.on('console-message', (e) => {
    if (e.level !== 'warning' && e.level !== 'error') return;
    const frame = (() => {
      try {
        return e.frame && e.frame !== contents.mainFrame ? ` (frame ${where(e.frame.url)})` : '';
      } catch {
        return ' (frame gone)';
      }
    })();
    trace('console', `${e.level}${frame}: ${e.message.slice(0, 400)} at ${where(e.sourceId)}:${e.lineNumber}`);
  });
  contents.on('did-start-navigation', (d) => {
    if (!d.isSameDocument) trace('window', `${d.isMainFrame ? 'page' : 'frame'} navigating to ${where(d.url)}`);
  });
  contents.on('did-frame-navigate', (_e, url, code, status, isMainFrame) =>
    trace('window', `${isMainFrame ? 'page' : 'frame'} at ${where(url)}: ${code} ${status}`)
  );
  contents.on('did-frame-finish-load', (_e, isMainFrame) => trace('window', `${isMainFrame ? 'page' : 'a frame'} finished loading`));
  contents.on('did-fail-load', (_e, code, description, url, isMainFrame) =>
    trace('window', `${isMainFrame ? 'page' : 'frame'} failed to load ${where(url)}: ${code} ${description}`)
  );
  contents.on('preload-error', (_e, path, error) => trace('window', `preload ${path} failed: ${traced(error)}`));
  contents.on('render-process-gone', (_e, d) => trace('window', `the editor's page ended: ${d.reason} (exit code ${d.exitCode})`));
  self.on('unresponsive', () => trace('window', 'the editor stopped responding'));
  self.on('responsive', () => trace('window', 'the editor responds again'));
  self.on('show', () => trace('window', 'shown'));
  self.on('hide', () => trace('window', 'hidden'));
  self.on('focus', () => trace('window', 'focused'));
  self.on('blur', () => trace('window', 'lost focus'));
  self.on('minimize', () => trace('window', 'minimized'));
  self.on('restore', () => trace('window', 'restored'));
}

export function rendererRoot() {
  return join(here, '../renderer');
}

/** The recovery screen the editor window shows (recovery-page.ts), served at app://recovery/ only while it is shown. */
let recoveryScreen: { token: string; html: string } | null = null;

/** The recovery screen's page, for the app:// protocol: only the one being shown, by its token. */
export function recoveryResponse(url: URL): Response {
  const screen = recoveryScreen;
  if (!screen || url.pathname !== '/index.html' || url.searchParams.get('t') !== screen.token)
    return new Response('Not found', { status: 404 });
  return new Response(screen.html, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': RECOVERY_CSP, 'cache-control': 'no-store' }
  });
}

/** Where the editor's window, and the frames in it, may go. */
function restrictNavigation(editorContents: WebContents) {
  // Restrict navigation and new windows from the editor.
  editorContents.on('will-navigate', (e, url) => {
    if (!isEditorUrl(url)) e.preventDefault();
  });
  editorContents.setWindowOpenHandler(({ url }) => {
    const link = externalLink(url);
    // An automated run records the link instead of opening it (headless-desktop.ts).
    if (link) void shell.openExternal(link.href);
    return { action: 'deny' };
  });
  // The editor never hosts a <webview>: one is refused before it attaches.
  blockWebviews(editorContents);
  // The open project's preview server, or, in a live session this app is a guest in, the host's preview as this
  // computer's loopback server shows it (#766).
  const previewUrl = () => canvasPreviewUrl(controller.dev as { status: { state: string; url?: string } } | null, controller.remote);
  const previewNavigationAllowed = (target: string) => navigationAllowed(target, previewUrl());
  editorContents.on('will-frame-navigate', (e) => {
    if (e.isMainFrame) return;
    // Component Studio's frame stays on its component: a link or form its code follows would replace it.
    if (leavesComponentPreview(e.url, e.frame, e.initiator, editorContents.mainFrame, previewUrl())) return e.preventDefault();
    // A video section's player or a map, which a press of Play or Show map in Preview adds to the previewed page. Its
    // redirects are not.
    if (playerFrameAllowed(e.url, e.frame, editorContents.mainFrame, previewUrl())) return;
    if (!previewNavigationAllowed(e.url)) e.preventDefault();
  });
  // A server-side redirect is a navigation too: the preview cannot bounce a frame to another origin.
  editorContents.on('will-redirect', (e) => {
    if (e.isMainFrame ? !isEditorUrl(e.url) : !previewNavigationAllowed(e.url)) e.preventDefault();
  });
}

/** The editor's shortcuts, heard from its window whatever in it has focus. */
function hearShortcuts(editorContents: WebContents) {
  // Editor shortcuts come from real keyboard input (including while the preview frame has focus),
  // so content inside the previewed site cannot fake them.
  editorContents.on('before-input-event', (e, input) => {
    // Escape let go of in a frame on the page: Design Variations steps out of an artboard's page on it (#5175), once the
    // page has had the press.
    if (
      input.type === 'keyUp' &&
      input.key === 'Escape' &&
      !input.meta &&
      !input.control &&
      !input.alt &&
      !!editorContents.focusedFrame?.parent
    )
      controller.send('input:escape-up');
    if (input.type !== 'keyDown') return;
    const chord = { key: input.key, code: input.code, meta: input.meta, ctrl: input.control, shift: input.shift, alt: input.alt };
    // Cmd/Ctrl+K is the editor's to hear (#4195): View > Command Menu run for it soon after is that press, not a choice.
    if (isCommandMenuKey(chord, process.platform === 'darwin')) setCommandMenuKeyAt(performance.now());
    // The canvas's zoom and Edit and Preview keys (#4198): from a frame on the page, the editor's alone.
    const canvasRoute = canvasKeyRoute(chord, process.platform === 'darwin', !!editorContents.focusedFrame?.parent);
    if (canvasRoute) {
      if (canvasRoute === 'forward') {
        e.preventDefault();
        controller.send('input:key', { ...chord, repeat: input.isAutoRepeat });
      }
      return;
    }
    // Cursor chat's `/` from the page (#4646): the editor hears the real press, and the page keeps it too.
    if (forwardsCursorChatKey(chord, input, !!editorContents.focusedFrame?.parent)) {
      controller.send('input:key', { ...chord, repeat: false });
      return;
    }
    // Edit with AI's key is no editor shortcut while AI features are off (#3385): it goes where it was pressed.
    // With whether the key is held down repeating: a held Undo's repeats are dropped while a step is on its way, where
    // separate presses each take one (#4058).
    if (forwardsKey(chord, aiFeaturesOn ? currentShortcuts().askAi : '', process.platform === 'darwin'))
      controller.send('input:key', { ...chord, repeat: input.isAutoRepeat });
    // F10 opens the application menu where the menu button stands in for a menu bar, as it opens a menu bar, from
    // the editor or the preview alike: the button opens it (WindowMenuButton.tsx), so Edit acts on the field that had
    // focus, as a press of the button does. Not while a shortcut is recorded.
    else if (!recordingShortcut && opensMenuKey(process.platform, { ...chord, isAutoRepeat: input.isAutoRepeat })) {
      e.preventDefault();
      if (!editorContents.isDestroyed()) editorContents.send('menu:open');
    }
  });
}

/** The native menu a right-click in text opens. */
function offerWritingMenu(self: BrowserWindow) {
  // A right-click in text that takes typing offers its spelling suggestions and the editing actions, natively:
  // a native menu leaves focus where it is, so a word being edited on the canvas stays in its edit. The canvas
  // leaves only that right-click to the page; elsewhere it shows its element actions instead.
  self.webContents.on('context-menu', (_e, params) => {
    const contents = self.webContents;
    const live = () => !self.isDestroyed() && !contents.isDestroyed();
    const template = writingMenuTemplate(params, {
      // The page replaces the misspelling in its focused frame: only while the frame clicked in is still there
      // and nothing else has focus.
      replaceMisspelling: (s) => {
        if (!live() || !params.frame || params.frame.detached) return;
        const focused = contents.focusedFrame;
        if (focused && focused !== params.frame) return;
        contents.replaceMisspelling(s);
      },
      cut: () => live() && contents.cut(),
      copy: () => live() && contents.copy(),
      paste: () => live() && contents.paste(),
      selectAll: () => live() && contents.selectAll()
    });
    if (!template) return;
    const menu = Menu.buildFromTemplate(template);
    // Nothing pops up during automated runs: the menu goes to the test, which chooses from it.
    if (headless) return void app.emit('test:writing-menu', menu, params);
    // From the keyboard (Shift+F10, the Menu key) it opens at the caret, not wherever the pointer was left.
    const at = params.menuSourceType === 'keyboard' ? { x: params.x, y: params.y, sourceType: 'keyboard' as const } : {};
    menu.popup({ window: self, frame: params.frame ?? undefined, ...at });
  });
}

/** Set while a window is being created but does not exist yet, so activation, a second launch or a menu command
 *  arriving meanwhile joins it instead of opening another. */
let windowComing = false;

export async function createWindow() {
  if (installingUpdate) return;
  if ((win && !win.isDestroyed()) || windowComing) return;
  windowComing = true;
  let settings: Awaited<ReturnType<typeof loadSettings>>['settings'];
  let v8CacheOptions: V8CachePolicy;
  try {
    [{ settings }, v8CacheOptions] = await Promise.all([loadSettings(), editorCodeCache.policy()]);
  } finally {
    // Cleared in the same step the window is created in, so nothing can slip in between.
    windowComing = false;
  }
  // The installer may have been handed the app while the settings were read.
  if (installingUpdate) return;
  setAppearance(settings.appearance);
  perf.mark('launch.windowCreating');
  let minimum = minimumWindowSize(process.platform, displays.getPrimaryDisplay().workAreaSize);
  const self = new BrowserWindow({
    // The editor opens both side panels at this width and wider (#3765, lib/layout dockWaitsAtOpening).
    width: DEFAULT_WINDOW.width,
    height: DEFAULT_WINDOW.height,
    ...minimum,
    show: false,
    title: APP_NAME,
    icon: windowIcon({ platform: process.platform, packaged: app.isPackaged, here, resourcesPath: process.resourcesPath }),
    // macOS's traffic lights over the top bar; Windows's caption buttons over it in the editor's colors; Linux's own
    // frame. Off macOS no menu bar shows: the menu button opens the menu (#1355).
    ...windowChromeOptions(process.platform, windowScheme()),
    // The app's --bg (styles.css), so the window never flashes a different color before the editor paints.
    backgroundColor: windowBackground(),
    webPreferences: {
      preload: join(here, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: true,
      backgroundThrottling: !headless,
      // Until this build's editor has run once, Chromium keeps a script's compiled code from its first run, so the
      // second launch after an update reuses it (code-cache.ts).
      v8CacheOptions,
      // Its preload offers the editor a way to send timing marks only while they are on (src/shared/perf.ts).
      // A test may ask for another platform's chrome (shared/chrome-platform.ts).
      additionalArguments: [...(perf.on ? [PERF_ARG] : []), ...chromePlatformArgs(process.env, automated)]
    }
  });
  setWin(self);
  // Recheck on the window's own display, when it moves between displays and when the scale changes.
  const fitMinimum = () => {
    if (self.isDestroyed()) return;
    const next = minimumWindowSize(process.platform, displays.getDisplayMatching(self.getBounds()).workAreaSize);
    if (next.minWidth === minimum.minWidth && next.minHeight === minimum.minHeight) return;
    minimum = next;
    self.setMinimumSize(next.minWidth, next.minHeight);
  };
  fitMinimum();
  self.on('move', fitMinimum);
  displays.on('display-metrics-changed', fitMinimum);
  self.once('closed', () => displays.off('display-metrics-changed', fitMinimum));
  perf.mark('launch.windowCreated', { window: self.id });
  hideMenuBar();
  // A preview stopped while no window was open starts again now, while the editor loads (#1036).
  controller.windowOpened();
  // A frame inside the editor (the canvas's preview, a page being measured) means the editor's own code has run here.
  if (v8CacheOptions !== 'code') {
    const contents = self.webContents;
    const editorRan = (_e: unknown, isMainFrame: boolean) => {
      if (isMainFrame) return;
      contents.off('did-frame-finish-load', editorRan);
      void editorCodeCache.ran();
    };
    contents.on('did-frame-finish-load', editorRan);
  }
  // Open maximized: the editor is used with as much room for the site preview as the screen allows.
  self.once('ready-to-show', () => {
    // A headless launch never shows its window, so this is as far as launch timing goes in main.
    perf.mark('launch.readyToShow');
    if (headless) return;
    win?.maximize();
    win?.show();
    // An update downloaded while there was no window to ask over is asked about now.
    updates?.remind();
  });
  // An editor page loaded afresh (a navigation of the window's own page that went ahead) starts with the computer's own
  // setting, as its toolbar does (#3491).
  const motionContents = self.webContents;
  motionContents.on('did-navigate', () => void motionPreviews.get(motionContents)?.set(false));
  // DevTools, closing, drops every page's media override: the canvas is told again.
  motionContents.on('devtools-closed', () => void motionPreviews.get(motionContents)?.refresh());
  restrictNavigation(self.webContents);
  hearShortcuts(self.webContents);
  // Closing the window first saves what is being typed. On macOS the project stays open without a window,
  // as before; elsewhere the last window closing quits, which then closes the project.
  const selfId = self.id;
  desktop?.windows.opened(selfId);
  // An automated run's chooser answers belong to the editor they were set for, and expire with it: when it closes, or
  // a page that has loaded is replaced or crashes. The page a crash brings back is a first load again.
  let committed = false;
  let closeApproved = false;
  /** From the first close of the window until the editor lets it go or keeps it: a crash meanwhile is not asked about. */
  let closing = false;
  self.on('close', (e) => {
    closing = true;
    if (
      closeApproved ||
      quitState === 'closing' ||
      quitState === 'done' ||
      (!controller.session && !controller.remote.active) ||
      self.webContents.isCrashed() ||
      healths.get(self)?.halted
    )
      return;
    e.preventDefault();
    void controller.mayLeave().then((ok) => {
      if (!ok || self.isDestroyed()) {
        closing = false;
        return;
      }
      closeApproved = true;
      self.close();
    });
  });
  // A crashed, hung or unloadable editor is loaded again on its own, up to an allowance; past it, a crash loop, the
  // window shows the recovery screen with Reload (window-health.ts). The project is still open here, and the reloaded
  // editor returns to it. Not while the window is closing or the app quitting.
  /** The native question, asked only when the recovery screen itself could not be shown; withdrawn when the editor is back. */
  let fallbackQuestion: AbortController | null = null;
  const withdrawFallback = () => {
    fallbackQuestion?.abort();
    fallbackQuestion = null;
  };
  /** Counts the window's own page loads, the address of the latest, and the last one that reported a load failure. */
  let loads = 0;
  let loadingUrl = '';
  let failedLoad = -1;
  const sameUrl = (a: string, b: string) => {
    try {
      return new URL(a).href === new URL(b).href;
    } catch {
      return a === b;
    }
  };
  /**
   * Load the window's page. A load that fails without a load failure being reported (a response Chromium discards) is
   * dealt with as one, unless another load has replaced it or it was reported already.
   */
  const load = (url: string, what: string): Promise<void> => {
    const n = ++loads;
    loadingUrl = url;
    return self.webContents.loadURL(url).catch((e: unknown) => {
      console.error(what, e);
      const errno = (e as { errno?: unknown }).errno;
      if (n !== loads || failedLoad === n || typeof errno !== 'number' || self.isDestroyed() || self.webContents.isCrashed()) return;
      const code = (e as { code?: unknown }).code;
      health.loadFailed({ code: errno, description: typeof code === 'string' ? code : '', url, editor: isEditorUrl(url) });
    });
  };
  const health = createWindowHealth({
    mayRecover: () => !self.isDestroyed() && !closing && !closeApproved && quitState === 'idle' && !quitAccepted,
    // Loaded at the editor's own address: a page that crashed before its first load finished has nothing to reload.
    reload: () => {
      withdrawFallback();
      if (self.isDestroyed()) return;
      void load(editorUrl(), 'The editor could not be loaded again:');
    },
    // A hung page is ended, and its end reported as any other (render-process-gone).
    kill: () => {
      if (self.isDestroyed() || self.webContents.isDestroyed()) return;
      // A File command chosen meanwhile waits for the editor that replaces it, never for the page being ended.
      menuCommands.unready(self);
      deepLinks.unready(self);
      self.webContents.forcefullyCrashRenderer();
    },
    // The window says it stopped responding for a hung frame of another process too (the preview): the editor's own
    // page is hung only if it cannot run a line in 2 seconds.
    confirmHang: () =>
      new Promise<boolean>((resolve) => {
        if (self.isDestroyed() || self.webContents.isDestroyed()) return resolve(false);
        const late = setTimeout(() => resolve(true), 2000);
        self.webContents.mainFrame.executeJavaScript('0').then(
          () => {
            clearTimeout(late);
            resolve(false);
          },
          () => {
            clearTimeout(late);
            resolve(true);
          }
        );
      }),
    showRecovery: (failure, recent) => {
      if (self.isDestroyed()) return;
      const token = randomUUID();
      recoveryScreen = {
        token,
        html: recoveryPage({
          failure,
          recent,
          projectOpen: !!controller.session,
          reloadHref: recoveryReloadUrl(token),
          build: launchLine()
        })
      };
      // A page that failed before its first paint left the window hidden: the screen is shown in it, so it shows.
      if (!headless && !self.isVisible()) self.show();
      void load(recoveryPageUrl(token), 'The recovery screen could not be loaded:');
    },
    fallback: (failure) => {
      if (self.isDestroyed()) return;
      withdrawFallback();
      const q = new AbortController();
      fallbackQuestion = q;
      if (!headless && !self.isVisible()) self.show();
      void dialog.showMessageBox(self, { ...crashQuestion(!!controller.session, failure), signal: q.signal }).then(
        (r) => {
          if (fallbackQuestion === q) fallbackQuestion = null;
          if (q.signal.aborted || self.isDestroyed() || !health.halted) return;
          if (r.response === 1) self.close();
          else health.manualReload();
        },
        () => {
          if (fallbackQuestion === q) fallbackQuestion = null;
        }
      );
    },
    log: (entry) => {
      if (logging) crashLog.write('health', JSON.stringify(entry));
    }
  });
  healths.set(self, health);
  // The recovery screen's Reload is a link the window never follows: the screen being shown, by its token, loads the
  // editor again, once the refused navigation has unwound. Its token holds until an editor page commits, so a Reload
  // whose load was called off can be pressed again.
  self.webContents.on('will-navigate', (e, url) => {
    const screen = recoveryScreen;
    if (!screen || url !== recoveryReloadUrl(screen.token)) return;
    e.preventDefault();
    if (self.webContents.getURL() !== recoveryPageUrl(screen.token)) return;
    setImmediate(() => {
      if (!self.isDestroyed()) health.manualReload();
    });
  });
  // A page that is replaced or crashes mid-recording leaves no one to hand the menus' keys back.
  self.webContents.on('did-navigate', () => {
    setRecordingShortcut(false);
    self.webContents.setIgnoreMenuShortcuts(false);
  });
  // A page load that another replaced (-3) is reported only as provisional: recorded, never a failure.
  self.webContents.on('did-fail-provisional-load', (_event, code, description, url, isMainFrame) => {
    if (isMainFrame && code === -3) health.loadFailed({ code, description, url, editor: isEditorUrl(url) });
  });
  self.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame, frameProcessId, frameRoutingId) => {
    // The editor's own page failing to load is loaded again (window-health.ts); a crash it failed in is taken up as the
    // crash (render-process-gone), so it counts once.
    if (isMainFrame) {
      if (sameUrl(url, loadingUrl)) failedLoad = loads;
      return health.loadFailed({ code, description, url, editor: isEditorUrl(url), crashed: self.webContents.isCrashed() });
    }
    if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) return;
    // Which frame it was, by its name, so a failure in one frame (the code workspace's preview) is never taken for
    // another's showing the same page (the canvas).
    let frame: string | undefined;
    try {
      frame = webFrameMain.fromId(frameProcessId, frameRoutingId)?.name;
    } catch {
      frame = undefined;
    }
    self.webContents.send('preview:load-failed', { url, ...(frame ? { frame } : {}) });
  });
  // What the window and the frames in it do, for the trace (trace.ts): the editor's and the preview's console output,
  // every page and frame load, and a page that stops answering.
  traceWindow(self);
  // Back in front after another program: a generated file edited there is named in Project health now (#2237).
  self.on('focus', () => {
    controller.windowFocused();
    // A project folder moved or deleted while the app was in the background is shown unavailable in Open Recent.
    refreshRecentMenu();
    // A theme published while the app was in the background (#5138): checked when the last check is a few minutes old.
    if (!controller.quitting) void themeCatalogue?.checkIfDue();
  });
  self.webContents.on('render-process-gone', (_e, details) => {
    if (details.reason !== 'clean-exit') console.error(`The editor stopped working (${details.reason}, exit code ${details.exitCode}).`);
    setRecordingShortcut(false);
    // Nobody is left to see or stop the code workspace's checks, nor a website export (#1891), nor to use a backup's
    // password (#3709).
    void controller.stopProjectChecks();
    controller.cancelSiteExports();
    controller.dropBackupPasswords();
    // A dictation it started ends, and the microphone is no longer granted (#4535).
    dictationService?.release();
    // Nor is anyone left to stop the startup chat's run, which would keep asking its model (#5337).
    startupChat.stop();
    // So do its Help searches (#5805).
    helpRequests.releaseAll();
    // So does the New project form's hold on the website tools set up while it was open (#4393).
    controller.releaseWebsiteTools();
    if (!self.webContents.isDestroyed()) self.webContents.setIgnoreMenuShortcuts(false);
    desktop?.windows.gone(selfId, { closed: false });
    committed = false;
    menuCommands.unready(self);
    deepLinks.unready(self);
    clearViewState(self);
    leaveGate.editorGone();
    // A project ZIP file being unpacked for this editor is called off: no one is left to answer its trust prompt.
    controller.cancelOpen();
    // Nor is anyone left to say the pointer left a project it started the preview of (#1767).
    void controller.dropWarm();
    // Nor is anyone left to release the images it pasted (#1410).
    pastedImages.releaseAll();
    stockPhotos.releaseAll();
    // Last, once all of that is settled: a page that ended normally (the window closing) has nothing to come back from.
    health.gone({ reason: details.reason, exitCode: details.exitCode });
  });
  offerWritingMenu(self);
  // A page still not responding after the hang threshold is ended and loaded again (window-health.ts).
  self.on('unresponsive', () => {
    leaveGate.editorUnresponsive();
    health.unresponsive();
  });
  self.on('responsive', () => {
    leaveGate.editorResponsive();
    health.responsive();
  });
  self.webContents.on('did-start-navigation', (details) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    leaveGate.editorReplaced();
  });
  // A new page has replaced the editor (it committed): only it may say it is ready for menu commands from here on.
  // A navigation the editor refuses never commits, so it leaves the editor ready.
  // A project ZIP file being opened for the replaced editor is called off too: its trust prompt has no one to answer it.
  self.webContents.on('did-navigate', () => {
    // The replaced page took its dictation with it: the new one is never granted the microphone it held (#4535).
    dictationService?.release();
    // And the startup chat's run it could stop: the new page reads the conversation as it was left (#5337).
    startupChat.stop();
    // And its Help searches: none holds up the new page's (#5805).
    helpRequests.releaseAll();
    // And its New project form, which never closed as such (#4393): the website tools set up for it stop.
    controller.releaseWebsiteTools();
    // A new page is the editor again, however it was loaded: any failure before it is over. The recovery screen is not.
    const page = self.webContents.getURL();
    const editorPage = isEditorUrl(page);
    if (editorPage) {
      withdrawFallback();
      recoveryScreen = null;
      health.editorLoaded();
    } else if (recoveryScreen && page === recoveryPageUrl(recoveryScreen.token)) health.recoveryShown();
    menuCommands.unready(self);
    deepLinks.unready(self);
    clearViewState(self);
    controller.cancelOpen();
    // A website export the replaced editor started is called off: nobody can see it or stop it now (#1891). A backup's
    // password it gave goes too (#3709).
    controller.cancelSiteExports();
    controller.dropBackupPasswords();
    // The Welcome that pointed at a project is gone with the old page: its preview stops.
    void controller.dropWarm();
    pastedImages.releaseAll();
    stockPhotos.releaseAll();
    if (committed) desktop?.windows.gone(selfId, { closed: false });
    // The recovery screen is no editor: chooser answers set while it shows are for the editor its Reload brings back.
    committed = editorPage;
  });
  self.on('closed', () => {
    withdrawFallback();
    health.dispose();
    recoveryScreen = null;
    // A dictation the closed editor started ends with it (#4535).
    dictationService?.release();
    // So does the startup chat's run, which nobody is left to stop, also while macOS keeps the app open (#5337).
    startupChat.stop();
    // So do its Help searches (#5805).
    helpRequests.releaseAll();
    // So does the New project form's hold on the website tools set up while it was open (#4393).
    controller.releaseWebsiteTools();
    // Nobody is left to release the images it pasted or was downloading.
    pastedImages.releaseAll();
    stockPhotos.releaseAll();
    if (win === self) setWin(null);
    // Its page held the editor's copy of the project: the next window is sent it whole.
    controller.forgetEditorCopy();
    desktop?.windows.gone(selfId, { closed: true });
    // The thumbnails' hidden window goes with the editor: it must never keep the app running, or stand in for the
    // editor when macOS asks whether a window is left to show.
    thumbCapturer.dispose();
    // So does the window kept between pictures of the page (#1766): a closed editor takes no more of them.
    keptCamera.dispose();
    motionChecker.dispose();
    // A review edition being captured is called off first: pictures the closed editor could not take are not kept.
    controller.cancelReviewCapture();
    // So is a website export not yet being saved (#1891): nobody is left to see where it went.
    controller.cancelSiteExports();
    reviewShooter.dispose();
    pageChecker.dispose();
    websiteInspector.dispose();
    // Project health's layout check is for the editor that asked: with no window, no one will read it.
    responsiveChecks.cancelAll();
    // The AI's layout checks and component inspections belong to the project, which stays open without a window on
    // macOS; elsewhere the app is about to quit, and no window of theirs may keep it running.
    if (process.platform !== 'darwin') {
      layoutInspector.dispose();
      componentInspector.dispose();
    }
    // A window opened again says its own palette.
    if (win === null) setCanvasScheme('system');
    menuCommands.closed(self);
    deepLinks.closed(self);
    clearViewState(self);
    leaveGate.editorGone();
    controller.cancelOpen();
    // Nobody is left to see the host's project: this app's place in another computer's live session is given up (#766).
    // The project stays open (macOS), its lock held and its folder watched; its preview stops until a window shows it
    // again, unless a live session's guests are being shown it (#1036).
    if (win === null) {
      controller.remote.leave();
      // Elsewhere the last window closing quits, which closes the project.
      if (process.platform === 'darwin') controller.windowClosed();
    }
  });
  // A first load that fails is the window's health's to deal with (window-health.ts): loaded again, then the recovery
  // screen.
  const loading = load(editorUrl(), 'The editor did not finish its first load:');
  // The theme packs are verified while the editor loads, once per run: it renders nothing until it has their
  // catalogue. A failure is logged by the verification and given to every request that waits for it.
  // Then the Svelte compiler, which a project's checks need as it opens (lazy-packages.ts): loaded once the editor has
  // its catalogue, so it costs neither the window nor the first open, which is never sooner than a click on Welcome.
  void packs
    .verify()
    .then(() =>
      setImmediate(() => {
        warmSvelteCompiler();
        // The compiled scripts other builds kept (boot.ts), which this one never reads.
        const userData = app.getPath('userData');
        void pruneMainCodeCache(userData, keepsMainCode(process.env) ? mainCodeCacheDir(userData, mainCodeBuild(app.getVersion())) : '');
      })
    )
    .catch(() => undefined);
  await loading;
}
opensWindowWith(createWindow);
