/**
 * The application menu, the Dock's, and what they open: Open Recent, About, the log and the licenses.
 */
import { Menu, BrowserWindow, app, clipboard, dialog, nativeImage, shell } from 'electron';
import type { MenuItem, BaseWindow, KeyboardEvent } from 'electron';
import { release } from 'node:os';
import { externalLink } from '@shared/links';
import { menuKeyCopy, commandMenuKeyCopy } from '../history-keys';
import {
  menuCommandsOffered,
  viewMenuItems,
  viewMenuAiAvailable,
  offersDeveloperItems,
  appMenuTemplate,
  recentMenuItems,
  noticesFile
} from '../app-menu';
import { type RecentMenuEntry, recentMenuEntries } from '@shared/recent-places';
import type { GuestRole } from '@shared/live/limits';
import {
  type EditorViewMenuSnapshot,
  type MenuDialogState,
  type EditorViewMenuState,
  type ViewMenuAction,
  CANVAS_VIEW_ACTIONS
} from '@shared/view-menu';
import { createMenuPopups } from '../app-menu-popup';
import { windowChrome, popupPoint } from '@shared/window-chrome';
import { buildDetailsText, buildVersion } from '../build-info';
import { recentChoices } from '../settings';
import { aboutIcon } from '../window-icon';
import { nativeText } from '../i18n';
import { errorText } from '../main-errors';
import { reportMainError } from './early';
import { win, aiFeaturesOn, developerModeOn, askAiShortcut, updates } from './state';
import { BUILD, here, headless, automated, desktop } from './launch';
import { controller } from './services';
import { logging, mainLog } from './log';
import { chooseCommand } from './commands';

/** The projects File → Open Recent lists (#4146), in Welcome's order, as last read. */
export let menuRecents: RecentMenuEntry[] = [];
export function setMenuRecents(next: RecentMenuEntry[]): void {
  menuRecents = next;
}
/** Counts readings of the list, so a slow one never puts back what a newer one has left out. */
let recentReads = 0;
/** The folders onRecentFound has offered again since the latest reading of the list began. */
export const foundDuringRead = new Set<string>();

/** Reads the recent list again for Open Recent and the Dock menu, and builds the menu again when it has changed. */
export function refreshRecentMenu() {
  const read = ++recentReads;
  foundDuringRead.clear();
  void recentChoices().then(
    (list) => {
      if (read !== recentReads) return;
      // A folder found after its wait ran out, while this read was under way, is there: the read's answer is older.
      const next = recentMenuEntries(list.map((c) => (foundDuringRead.has(c.dir) ? { ...c, missing: false } : c)));
      if (JSON.stringify(next) === JSON.stringify(menuRecents)) return;
      menuRecents = next;
      buildMenu();
    },
    (e: unknown) => console.warn('The recent projects could not be read for the menu:', errorText(e))
  );
}

/** The folder of the project open now, whose Open Recent entry is not offered, or null. */
function openProjectDir(): string | null {
  return controller.openingKey !== null && !controller.remote.active ? (controller.session?.dir ?? null) : null;
}

/** The Dock menu's Open Recent items (macOS), kept so their states change with the File menu's. */
let dockMenu: Menu | null = null;

/**
 * Publish, Export, Duplicate Project and Close Project act on the open project, so the menu offers them only while one is open
 * (Duplicate Project not in another computer's live session); Join Live Session
 * only while this app is not already in one.
 */
export function updateProjectMenu() {
  // Export and Close Project with a project open; nothing of this computer's own while it is in another computer's live
  // session, or asking to join one; no command at all while a dialog is open over the window's screen (#4119).
  const offered = menuCommandsOffered({
    projectOpen: controller.openingKey !== null,
    remoteActive: controller.remote.active,
    dialogOpen: dialogOpen(),
    recentsListed: menuRecents.length > 0
  });
  for (const [id, enabled] of Object.entries(offered)) {
    const item = Menu.getApplicationMenu()?.getMenuItemById(id);
    if (item) item.enabled = enabled;
  }
  // The project open now is not offered again; the Dock's items are offered only when Open Recent is.
  const current = openProjectDir();
  menuRecents.forEach((r, i) => {
    const enabled = !r.missing && r.dir !== current;
    const item = Menu.getApplicationMenu()?.getMenuItemById(`open-recent:${i}`);
    if (item) item.enabled = enabled;
    const dockItem = dockMenu?.getMenuItemById(`open-recent:${i}`);
    if (dockItem) dockItem.enabled = enabled && offered['open-recent'];
  });
  updateViewMenu();
}
/** The mounted editor window's latest View menu state, keyed to the window and opening it came from (#2889). */
export let cachedViewState: { win: BrowserWindow; state: EditorViewMenuSnapshot } | null = null;
export function setCachedViewState(next: { win: BrowserWindow; state: EditorViewMenuSnapshot } | null): void {
  cachedViewState = next;
}
/** The editor window whose page last said a dialog is open over its screen (#4119), and which, until it says none is or
 *  the page goes: the menu offers none of the commands that screen would drop meanwhile. */
export let dialogWindow: { win: BrowserWindow; state: Exclude<MenuDialogState, 'none'> } | null = null;
export function setDialogWindow(next: { win: BrowserWindow; state: Exclude<MenuDialogState, 'none'> } | null): void {
  dialogWindow = next;
}
/** What is open over the editor window's screen, Welcome's or the editor's (#4119, #4195). */
export const windowDialogState = (): MenuDialogState =>
  win && !win.isDestroyed() && dialogWindow?.win === win ? dialogWindow.state : 'none';
/** When Cmd/Ctrl+K was last pressed in the editor window (performance.now()), which View > Command Menu leaves alone. */
export let commandMenuKeyAt = -Infinity;
export function setCommandMenuKeyAt(next: typeof commandMenuKeyAt): void {
  commandMenuKeyAt = next;
}
/** Whether a dialog is open over the editor window's screen, the Command menu included (#4119). */
const dialogOpen = () => windowDialogState() !== 'none';
/** Whether the dialog open over the editor window's screen is the Command menu alone, which View > Command Menu closes. */
const commandMenuOpen = () => windowDialogState() === 'command-menu';
/** The project opening captured when the Windows/Linux application popup menu opened; undefined when no popup is open. */
let activePopupTarget: string | null | undefined = undefined;

/** The open project or admitted live session that View menu items may act on right now, if any. */
function activeViewTarget(): { target: string; guestRole: GuestRole | null } | null {
  const remote = controller.remote.state;
  if (remote.phase === 'admitted') return { target: `remote:${remote.joinId}`, guestRole: remote.role };
  if (controller.remote.active) return null;
  if (controller.openingKey !== null) return { target: controller.openingKey, guestRole: null };
  return null;
}

/** The View menu state for the currently mounted editor, or null when no matching editor is showing a project. */
function currentViewMenuState(): { view: EditorViewMenuState | null; target: string | null; guestRole: GuestRole | null } {
  const active = activeViewTarget();
  if (!active || !win || win.isDestroyed()) return { view: null, target: null, guestRole: active?.guestRole ?? null };
  if (!cachedViewState || cachedViewState.win !== win || cachedViewState.state.target !== active.target) {
    return { view: null, target: null, guestRole: active.guestRole };
  }
  const { sidebar, rightPanel, ai, mode, findBlocked, commandMenuBlocked } = cachedViewState.state;
  return { view: { sidebar, rightPanel, ai, mode, findBlocked, commandMenuBlocked }, target: active.target, guestRole: active.guestRole };
}

/** Sync the View menu's panel and mode items to the mounted editor's state and active project or guest role. */
export function updateViewMenu() {
  const appMenu = Menu.getApplicationMenu();
  if (!appMenu) return;
  const { view, guestRole } = currentViewMenuState();
  // A live session's guest has no preview of their own to open: Open in Browser answers only the editor's window (#3775).
  for (const [id, { enabled, checked }] of Object.entries(
    viewMenuItems(view, { aiFeatures: aiFeaturesOn, guestRole, dialogOpen: dialogOpen(), commandMenuOpen: commandMenuOpen() })
  )) {
    const item = appMenu.getMenuItemById(id);
    if (!item) continue;
    item.enabled = enabled;
    item.checked = checked;
  }
}

/** The page in `w` has gone (it crashed, was replaced or its window closed): what it said about its View menu state and
 *  its dialogs goes with it. */
export function clearViewState(w: BrowserWindow) {
  const hadDialog = dialogWindow?.win === w;
  if (hadDialog) dialogWindow = null;
  const hadView = cachedViewState?.win === w;
  if (hadView) cachedViewState = null;
  if (hadDialog) updateProjectMenu();
  else if (hadView) updateViewMenu();
}

/** What a bug report quotes to say which build it was. */
export const buildDetails = () =>
  buildDetailsText({
    name: app.name,
    version: app.getVersion(),
    ...BUILD,
    electron: process.versions.electron,
    platform: process.platform,
    arch: process.arch,
    osRelease: release()
  });

/** Help > Copy Build Details, and About's Copy: the build details on the clipboard. */
function copyBuildDetails() {
  clipboard.writeText(buildDetails()).catch(reportMainError);
}

/** Help > About on Windows and Linux, which have no About panel: the app's name and build, to quote in a report. */
function showAbout() {
  const options = {
    type: 'info' as const,
    icon: aboutPicture(),
    title: nativeText('dialogs.about.title', { app: app.name }),
    message: app.name,
    detail: nativeText('dialogs.about.version', { version: buildVersion(app.getVersion(), BUILD) }),
    buttons: [nativeText('dialogs.ok'), nativeText('dialogs.about.copy')],
    defaultId: 0,
    cancelId: 0
  };
  void (win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options)).then(({ response }) => {
    if (response === 1) copyBuildDetails();
  });
}

/** The app's icon for About (aboutIcon), or none, leaving the platform's information sign, when it cannot be read. */
export function aboutPicture(): Electron.NativeImage | undefined {
  const file = aboutIcon({ platform: process.platform, packaged: app.isPackaged, here, resourcesPath: process.resourcesPath });
  const image = file ? nativeImage.createFromPath(file) : undefined;
  return image && !image.isEmpty() ? image : undefined;
}

/** Help > Show Log File: the main process's log, revealed in the file manager (recorded instead in an automated run). */
function showLog() {
  if (logging && !mainLog.ensure()) {
    void dialog.showMessageBox({ type: 'warning', message: nativeText('dialogs.log.failed'), detail: mainLog.file });
    return;
  }
  shell.showItemInFolder(mainLog.file);
}

/** Help menu links open in the browser, checked like every other link the app hands to the desktop. */
function openMenuLink(url: string) {
  const link = externalLink(url);
  // An automated run records the link instead of opening it (headless-desktop.ts).
  if (link) void shell.openExternal(link.href);
}

export function buildMenu() {
  // Undo and Redo belong to whatever has focus, which only the editor knows: a text field (a visitor's in
  // Preview, too) keeps its own history and authoring surfaces undo the project. So these are not the
  // stock roles (text history only); the editor routes them. Their keys arrive here only when the page left
  // the key alone. They act on the editor window only while it has focus (never, say, while it is minimized);
  // a headless window never has focus.
  const history = (action: 'undo' | 'redo') => (_item: MenuItem, focused: BaseWindow | undefined, event: KeyboardEvent) => {
    if (!headless && (!win || focused !== win)) return;
    controller.send('menu:history', { action, fromKey: menuKeyCopy(event, process.platform === 'darwin') });
  };
  const pastePlain = (_item: MenuItem, focused: BaseWindow | undefined) => {
    if (headless || (win && focused === win)) controller.send('menu:paste-plain');
    else BrowserWindow.getFocusedWindow()?.webContents.pasteAndMatchStyle();
  };
  const view = (action: ViewMenuAction) => (_item: MenuItem, focused: BaseWindow | undefined, event: KeyboardEvent) => {
    // Electron toggles checkbox items before calling click: restore the editor's truth immediately
    // so rejected, no-op or accelerator-sourced callbacks never leave a stale check mark.
    updateViewMenu();
    if (menuKeyCopy(event, process.platform === 'darwin')) return;
    if (action === 'command-menu' && commandMenuKeyCopy(event, process.platform === 'darwin', performance.now() - commandMenuKeyAt)) return;
    if (!headless && (!win || focused !== win)) return;
    const current = currentViewMenuState();
    if (!current.view || !current.target || !win || win.isDestroyed()) return;
    if (activePopupTarget !== undefined && current.target !== activePopupTarget) return;
    if (action === 'ai' && (!aiFeaturesOn || !viewMenuAiAvailable(current.guestRole))) return;
    const canvasAction =
      action === 'edit' ||
      action === 'preview' ||
      action === 'open-in-browser' ||
      (CANVAS_VIEW_ACTIONS as readonly string[]).includes(action);
    if (canvasAction && current.view.mode === 'other') return;
    if (action === 'open-in-browser' && current.guestRole) return;
    if (action === 'find-replace' && current.view.findBlocked) return;
    if (action === 'command-menu' && current.view.commandMenuBlocked) return;
    win.webContents.send('menu:view-command', { action, target: current.target });
  };
  const { view: currentView, guestRole } = currentViewMenuState();
  const options = {
    projectOpen: controller.openingKey !== null,
    remoteActive: controller.remote.active,
    developer: offersDeveloperItems({ packaged: app.isPackaged, automated, developerMode: developerModeOn }),
    askAiShortcut,
    aiFeatures: aiFeaturesOn,
    guestRole,
    view: currentView,
    updates: updates?.state() ?? null,
    dialogOpen: dialogOpen(),
    commandMenuOpen: commandMenuOpen(),
    recents: menuRecents,
    currentDir: openProjectDir()
  };
  const openRecent = (dir: string) => chooseCommand('open-recent', dir);
  const checkForUpdates = () => void updates?.check(true);
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      appMenuTemplate(process.platform, options, {
        command: chooseCommand,
        openRecent,
        history,
        view,
        pastePlain,
        openLink: openMenuLink,
        about: showAbout,
        copyBuildDetails,
        showLog,
        openNotices,
        updates: checkForUpdates
      })
    )
  );
  hideMenuBar();
  // The Dock icon's menu offers the same projects on macOS (#4146), unavailable while Open Recent is.
  if (process.platform === 'darwin' && app.dock) {
    const offeredNow = menuCommandsOffered({ ...options, recentsListed: menuRecents.length > 0 })['open-recent'];
    dockMenu = Menu.buildFromTemplate(
      recentMenuItems(process.platform, menuRecents, options.currentDir, { openRecent }).map((item) => ({
        ...item,
        enabled: item.enabled !== false && offeredNow
      }))
    );
    app.dock.setMenu(dockMenu);
  }
}

/**
 * Off macOS the window shows no menu bar, though its menu is installed, so its accelerators still work (#1355). Hidden
 * outright rather than auto-hidden, so Alt never brings the bar back.
 */
export function hideMenuBar() {
  if (!windowChrome(process.platform).menuButton || !win || win.isDestroyed()) return;
  win.setAutoHideMenuBar(false);
  win.setMenuBarVisibility(false);
}

const menuPopups = createMenuPopups();

/**
 * The installed application menu, popped up over the editor window at a point in its page (under the menu button, which
 * F10 presses too), so
 * it is the very menu the menu bar would show, with the same enabled states. Read when asked, so a menu built again
 * since (Developer mode) is the one shown. An automated run records it instead of showing it (headless-desktop.ts).
 * Resolves once the menu has closed.
 */
export function popupApplicationMenu(at: unknown): Promise<void> {
  const w = win && !win.isDestroyed() ? win : null;
  updateViewMenu();
  const menu = Menu.getApplicationMenu();
  if (!w || !menu || !windowChrome(process.platform).menuButton) return Promise.resolve();
  const [width, height] = w.getContentSize();
  const point = popupPoint(at, w.webContents.getZoomFactor(), { width, height });
  if (!point) return Promise.resolve();
  if (desktop) {
    desktop.menuPopup(point);
    return Promise.resolve();
  }
  const contents = w.webContents;
  const popupTarget = currentViewMenuState().target;
  return menuPopups.open(
    (closed) => {
      activePopupTarget = popupTarget;
      try {
        menu.popup({
          window: w,
          x: point.x,
          y: point.y,
          callback: () => {
            activePopupTarget = undefined;
            closed();
          }
        });
      } catch (err) {
        activePopupTarget = undefined;
        throw err;
      }
    },
    (gone) => {
      const cleanup = () => {
        activePopupTarget = undefined;
        gone();
      };
      w.once('closed', cleanup);
      contents.once('render-process-gone', cleanup);
      return () => {
        w.off('closed', cleanup);
        if (!contents.isDestroyed()) contents.off('render-process-gone', cleanup);
      };
    }
  );
}

/** Help > Third-Party Notices: the notices file, in the desktop's own viewer (recorded instead in an automated run). */
function openNotices() {
  const file = noticesFile(app.isPackaged, process.resourcesPath, app.getAppPath());
  void shell.openPath(file).then((problem) => {
    if (!problem) return;
    const detail = app.isPackaged
      ? `${file}\n\n${problem}`
      : `${file}\n\n${problem}\n\nnpm run build writes the notices for a development build.`;
    void dialog.showMessageBox({ type: 'warning', message: nativeText('dialogs.notices.failed'), detail });
  });
}
