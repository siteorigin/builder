import { join } from 'node:path';
import type { MenuItemConstructorOptions } from 'electron';
import type { UpdateState } from './app-updates';
import type { MenuCommand } from './menu-commands';
import { menuKeyCopy } from './history-keys';
import { APP_NAME } from '@shared/app-name';
import { REPORT_URL } from '@shared/links';
import type { GuestRole } from '@shared/live/limits';
import { CANVAS_SHORTCUTS, DEFAULT_SHORTCUTS, shortcutAccelerator, type CanvasCommand } from '@shared/shortcuts';
import type { EditorViewMenuState, ViewMenuAction } from '@shared/view-menu';
import type { RecentMenuEntry } from '@shared/recent-places';
import { nativeLocale, nativeText as t } from './i18n';

/** What the application menu's own items do: hand a command to the editor, route Undo and Redo through it, open a
 *  link outside the app, show the app's name and build (Windows and Linux, which have no About panel), copy the build
 *  details, reveal the main process's log file, or open the third-party notices. */
export interface AppMenuActions {
  command: (cmd: MenuCommand) => void;
  /** File → Open Recent: open the listed project in `dir`, as its card on Welcome would (#4146). */
  openRecent: (dir: string) => void;
  history: (action: 'undo' | 'redo') => NonNullable<MenuItemConstructorOptions['click']>;
  /** View menu panel and mode toggles, handled by the mounted editor (#2889). */
  view: (action: ViewMenuAction) => NonNullable<MenuItemConstructorOptions['click']>;
  /** Edit → Paste and Match Style: the Posts writer's own when it has the focus, the browser's anywhere else. */
  pastePlain: NonNullable<MenuItemConstructorOptions['click']>;
  openLink: (url: string) => void;
  about: () => void;
  /** Put the build details (buildDetailsText) on the clipboard, to paste into a report. */
  copyBuildDetails: () => void;
  /** Reveal the main process's log file (main-log.ts) in the file manager. */
  showLog: () => void;
  /** Open the third-party notices file (noticesFile) with the desktop's text viewer. */
  openNotices: () => void;
  /** Check for Updates…, or Restart to Install Update… once one is downloaded (app-updates.ts). */
  updates?: () => void;
}

/** The notices file the build writes (build/notices.cjs): beside LICENSE.txt in a packaged app's resources, under .tmp/notices after `npm run build`. */
export const NOTICES_FILE = 'THIRD_PARTY_NOTICES.txt';

/** Where the third-party notices are, for a packaged app (its resources folder) or a development one (the repository). */
export function noticesFile(packaged: boolean, resourcesPath: string, appPath: string): string {
  return packaged ? join(resourcesPath, NOTICES_FILE) : join(appPath, '.tmp', 'notices', NOTICES_FILE);
}

export interface AppMenuOptions {
  /** A project is open: Export and Close Project are offered. */
  projectOpen: boolean;
  /** This app is in another computer's live session, or asking to join one: no project of its own is offered, nor Join again. */
  remoteActive?: boolean;
  /** Reload and the developer tools are offered: a development build, or Developer mode on. */
  developer: boolean;
  /** Edit with AI's shortcut binding (`Mod+J`, `Mod+Shift+L`, ...); defaults to `DEFAULT_SHORTCUTS.askAi`. */
  askAiShortcut?: string;
  /** Whether AI features are on (#3385): off, View has no AI Assistant. Defaults to on. */
  aiFeatures?: boolean;
  /** Live-session guest role when showing the host's project, or null/omitted on a local project. Viewers and copy editors have no AI view. */
  guestRole?: GuestRole | null;
  /**
   * The mounted editor's panel and mode state, or `null` when no editor is showing a project (Welcome, waiting to join
   * a live session, admitted before the host's snapshot arrives, or macOS with no window). When omitted, defaults to
   * active while `projectOpen` is true.
   */
  view?: EditorViewMenuState | null;
  /** Where in-app updating is (app-updates.ts), or null/omitted when this launch never updates (a development build,
   *  an automated run): then the menu offers no update item. */
  updates?: UpdateState | null;
  /** A dialog is open over Welcome or the editor, which acts on no menu command until it closes (#4119): the commands
   *  it would drop are shown unavailable, as are the View menu's panels and modes. */
  dialogOpen?: boolean;
  /** The dialog open is the Command menu alone (#4195): View > Command Menu stays available, and closes it. */
  commandMenuOpen?: boolean;
  /** The projects File → Open Recent lists, in Welcome's order (recentMenuEntries), or none. */
  recents?: readonly RecentMenuEntry[];
  /** The folder of the project open now, whose entry is shown but not offered: it is open already. */
  currentDir?: string | null;
}

/**
 * Whether each menu command (File's, and Settings…) is offered now. Export, Publish and Close Project need a project
 * open; nothing of this computer's own opens while it is in another computer's live session. None is offered while a
 * dialog is open, since the screen under it would drop the command (#4119): the dialog is closed first, through its own
 * question about unsaved work. Close Window and Quit stay, since leaving the project settles what a dialog holds.
 * The template and the main process's in-place update (app/menu.ts) both read it, so they never disagree.
 */
export function menuCommandsOffered({
  projectOpen,
  remoteActive = false,
  dialogOpen = false,
  recentsListed = false
}: Pick<AppMenuOptions, 'projectOpen' | 'remoteActive' | 'dialogOpen'> & {
  /** Any project is on the recent list: Open Recent has something to offer. */
  recentsListed?: boolean;
}): Record<MenuCommand, boolean> {
  const free = !dialogOpen;
  const local = free && !remoteActive;
  const project = free && projectOpen;
  return {
    'new-project': local,
    // The Themes view (#5145) starts a project of this computer's, as New project does.
    'browse-themes': local,
    // Starting from a WordPress site is Welcome's: offered only while no project is open (#4201).
    'start-from-wordpress': local && !projectOpen,
    // So is starting from a website folder (#4562).
    'start-from-website-folder': local && !projectOpen,
    'open-project': local,
    'open-project-folder': local,
    // Open Recent is Open Project's, with the project chosen (#4146).
    'open-recent': local && recentsListed,
    'join-live': local,
    publish: project,
    'publish-changes': project,
    export: project,
    import: project && !remoteActive,
    'duplicate-project': project && !remoteActive,
    // The saved versions are the host's in another computer's live session.
    'version-history': project && !remoteActive,
    'save-version': project && !remoteActive,
    'close-project': project,
    settings: free,
    'keyboard-shortcuts': free,
    // Studio Help (#5809) is this computer's own and reads nothing of a project: offered everywhere Settings… is.
    'studio-help': free
  };
}

/** The menu items that the mounted editor acts on: View's (#2889) and Edit's Find and Replace… (#4141). */
export type ViewMenuItemId =
  | 'edit-find-replace'
  | 'view-command-menu'
  | 'view-sidebar'
  | 'view-right-panel'
  | 'view-ai'
  | 'view-edit'
  | 'view-preview'
  | 'view-open-in-browser'
  | 'view-zoom-in'
  | 'view-zoom-out'
  | 'view-zoom-fit'
  | 'view-zoom-100'
  | 'view-size-narrower'
  | 'view-size-wider';

/**
 * Whether each of the menu's editor items is offered, and checked, for the mounted editor's state (`null`: no
 * editor shows a project). A check mark stays while a dialog is open, which only makes the item unavailable (#4119).
 * The template and the main process's in-place update (app/menu.ts) both read it, so they never disagree.
 */
export function viewMenuItems(
  view: EditorViewMenuState | null,
  {
    aiFeatures = true,
    guestRole = null,
    dialogOpen = false,
    commandMenuOpen = false
  }: Pick<AppMenuOptions, 'aiFeatures' | 'guestRole' | 'dialogOpen' | 'commandMenuOpen'> = {}
): Record<ViewMenuItemId, { enabled: boolean; checked: boolean }> {
  const active = view !== null;
  const modeAvailable = active && view.mode !== 'other';
  const aiAvailable = active && aiFeatures && viewMenuAiAvailable(guestRole);
  const item = (offered: boolean, checked: boolean) => ({ enabled: offered && !dialogOpen, checked: offered && checked });
  return {
    // Wherever Cmd/Ctrl+Shift+F would open it, a live session's guest included (#4141).
    'edit-find-replace': item(active && !view.findBlocked, false),
    // Wherever Cmd/Ctrl+K opens it (#4195): any editor showing a project, a guest's too, over no dialog; and while it is
    // the one dialog open, which choosing it closes. Not while a menu, the screenshot selector or leaving holds the key.
    'view-command-menu': { enabled: active && !view.commandMenuBlocked && (!dialogOpen || commandMenuOpen), checked: false },
    'view-sidebar': item(active, !!view?.sidebar),
    'view-right-panel': item(active, !!view?.rightPanel),
    'view-ai': item(aiAvailable, !!view?.ai),
    'view-edit': item(modeAvailable, view?.mode === 'edit'),
    'view-preview': item(modeAvailable, view?.mode === 'preview'),
    // A live session's guest has no preview of their own to open (#3775).
    'view-open-in-browser': item(modeAvailable && !guestRole, false),
    // The canvas's zoom (#4198), offered wherever the toolbar's Zoom is: a step past the last level does nothing.
    'view-zoom-in': item(modeAvailable, false),
    'view-zoom-out': item(modeAvailable, false),
    'view-zoom-fit': item(modeAvailable, false),
    'view-zoom-100': item(modeAvailable, false),
    // The preview's size (#6985), a guest's too: a step past the narrowest or widest does nothing.
    'view-size-narrower': item(modeAvailable, false),
    'view-size-wider': item(modeAvailable, false)
  };
}

/** The update item's label for each stage of updating. It can always be chosen: during a check or download it says how
 *  that ends (app-updates.ts). */
export function updateMenuLabel(state: UpdateState): string {
  switch (state.stage) {
    case 'checking':
      return t('menu.updates.checking');
    case 'downloading':
      return t('menu.updates.downloading', { percent: state.percent });
    case 'ready':
      return t('menu.updates.restart');
    default:
      return t('menu.updates.check');
  }
}

/** Whether View > AI Assistant is offered for `guestRole`: local projects and live-session collaborators have AI; viewers and copy editors do not. */
export function viewMenuAiAvailable(guestRole: GuestRole | null | undefined): boolean {
  return guestRole !== 'viewer' && guestRole !== 'copy-editor';
}

/** Whether the menu offers Reload and the developer tools: in a development build run by a person (an automated run
 *  gets the menu an author has, so a test sees it), or with Developer mode on. */
export function offersDeveloperItems({
  packaged,
  automated,
  developerMode
}: {
  packaged: boolean;
  automated: boolean;
  developerMode: boolean;
}): boolean {
  return (!packaged && !automated) || developerMode;
}

/**
 * File → Open Recent's items, one per listed project (the Dock menu offers the same on macOS). An item names its
 * project in words Electron shows as they are: an "&" would otherwise mark the next letter as an access key (and macOS
 * would drop it).
 */
export function recentMenuItems(
  platform: NodeJS.Platform,
  recents: readonly RecentMenuEntry[],
  currentDir: string | null,
  actions: Pick<AppMenuActions, 'openRecent'>
): MenuItemConstructorOptions[] {
  return recents.map((r, i) => ({
    id: `open-recent:${i}`,
    label: r.label.replace(/&/g, '&&'),
    enabled: !r.missing && r.dir !== currentDir,
    click: () => actions.openRecent(r.dir)
  }));
}

/** The Help menu's link. */
export const WEBSITE_URL = 'https://siteorigin.com';

/**
 * A label for one of Electron's own roles: none in English, where Electron's words stand, and the role's words in the
 * editor's locale otherwise, since Electron says them in English whatever the locale (#4565).
 */
const roleLabel = (label: () => string): { label?: string } => (nativeLocale() === 'en' ? {} : { label: label() });

/**
 * The application menu bar for a platform, as data: the app menu (macOS, with Settings…), File (with Open Project
 * Folder… where the pickers cannot take a file or a folder at once, and Settings… off macOS), Edit (Undo and Redo
 * routed through the editor, then Electron's text roles and Find and Replace…), View, Window and Help (the website, reporting a problem,
 * copying the build details, the log file, the third-party notices, and About off macOS), with Check for Updates… beside
 * About in a launch that updates itself. Export and Close Project are offered only while a project is open; Reload and the developer
 * tools only to developers. No Electron import, so the menu can be listed for every platform in a test
 * (tests/coverage/surfaces.ts).
 */
export function appMenuTemplate(
  platform: NodeJS.Platform,
  {
    projectOpen,
    remoteActive = false,
    developer,
    askAiShortcut,
    aiFeatures = true,
    guestRole = null,
    view,
    updates = null,
    dialogOpen = false,
    commandMenuOpen = false,
    recents = [],
    currentDir = null
  }: AppMenuOptions,
  actions: AppMenuActions
): MenuItemConstructorOptions[] {
  const isMac = platform === 'darwin';
  // After About in the macOS app menu, before About in Help elsewhere; none in a launch that never updates.
  const updateItems: MenuItemConstructorOptions[] = updates
    ? [{ id: 'check-for-updates', label: updateMenuLabel(updates), click: () => actions.updates?.() }]
    : [];
  const offered = menuCommandsOffered({ projectOpen, remoteActive, dialogOpen, recentsListed: recents.length > 0 });
  const settings: MenuItemConstructorOptions = {
    id: 'settings',
    label: t('menu.settings'),
    accelerator: 'CmdOrCtrl+,',
    enabled: offered.settings,
    click: () => actions.command('settings')
  };
  const send = (cmd: MenuCommand) => () => actions.command(cmd);
  const editorView =
    view !== undefined ? view : projectOpen ? { sidebar: false, rightPanel: false, ai: false, mode: 'edit' as const } : null;
  const viewItems = viewMenuItems(editorView, { aiFeatures, guestRole, dialogOpen, commandMenuOpen });
  // With AI features off (#3385), View has no AI Assistant at all.
  const aiShown = aiFeatures;
  const aiAccelerator = shortcutAccelerator(askAiShortcut ?? DEFAULT_SHORTCUTS.askAi);
  // The canvas's keys (#4198) are the editor's, which runs them from the page too: the menu shows them.
  const canvasKey = (command: CanvasCommand) => ({
    accelerator: shortcutAccelerator(CANVAS_SHORTCUTS[command].binding),
    registerAccelerator: false
  });
  // Find and replace in the site's content (#4141). Its key is the editor's own, heard from the page too.
  const findReplace: MenuItemConstructorOptions = {
    id: 'edit-find-replace',
    label: t('menu.edit.findReplace'),
    accelerator: 'Shift+CmdOrCtrl+F',
    registerAccelerator: false,
    enabled: viewItems['edit-find-replace'].enabled,
    click: actions.view('find-replace')
  };
  // Electron's own Edit menu, with Undo and Redo routed through the editor, and Find and Replace….
  const editMenu: MenuItemConstructorOptions = {
    label: t('menu.edit'),
    submenu: [
      { id: 'edit-undo', label: t('menu.edit.undo'), accelerator: 'CommandOrControl+Z', click: actions.history('undo') },
      {
        id: 'edit-redo',
        label: t('menu.edit.redo'),
        accelerator: platform === 'win32' ? 'Control+Y' : 'Shift+CommandOrControl+Z',
        click: actions.history('redo')
      },
      { type: 'separator' },
      { role: 'cut', ...roleLabel(() => t('menu.role.cut')) },
      { role: 'copy', ...roleLabel(() => t('menu.role.copy')) },
      { role: 'paste', ...roleLabel(() => t('menu.role.paste')) },
      ...(isMac
        ? ([
            {
              id: 'edit-paste-plain',
              label: t('menu.edit.pastePlain'),
              accelerator: 'Option+Shift+Command+V',
              click: actions.pastePlain
            },
            { role: 'delete', ...roleLabel(() => t('menu.role.delete')) },
            { role: 'selectAll', ...roleLabel(() => t('menu.role.selectAll')) },
            { type: 'separator' },
            findReplace,
            { type: 'separator' },
            {
              label: t('menu.edit.substitutions'),
              submenu: [
                { role: 'showSubstitutions', ...roleLabel(() => t('menu.role.showSubstitutions')) },
                { type: 'separator' },
                { role: 'toggleSmartQuotes', ...roleLabel(() => t('menu.role.smartQuotes')) },
                { role: 'toggleSmartDashes', ...roleLabel(() => t('menu.role.smartDashes')) },
                { role: 'toggleTextReplacement', ...roleLabel(() => t('menu.role.textReplacement')) }
              ]
            },
            {
              label: t('menu.edit.speech'),
              submenu: [
                { role: 'startSpeaking', ...roleLabel(() => t('menu.role.startSpeaking')) },
                { role: 'stopSpeaking', ...roleLabel(() => t('menu.role.stopSpeaking')) }
              ]
            }
          ] satisfies MenuItemConstructorOptions[])
        : ([
            { role: 'delete', ...roleLabel(() => t('menu.role.delete')) },
            { type: 'separator' },
            { role: 'selectAll', ...roleLabel(() => t('menu.role.selectAll')) },
            { type: 'separator' },
            findReplace
          ] satisfies MenuItemConstructorOptions[]))
    ]
  };
  // The editor's panels and modes, the canvas's zoom, developer tools for developers, app zoom (named apart from the
  // canvas's zoom, and on keys of its own), and full screen.
  const viewMenu: MenuItemConstructorOptions = {
    label: t('menu.view'),
    submenu: [
      // The Command menu (#4195), as Cmd/Ctrl+K opens and closes it. Its key is shown and never taken: the editor hears it
      // itself, and rich text on the canvas and in the post writer keeps it for Link. Windows and Linux never register
      // it; macOS still runs the item for the key when the page leaves it alone, and that press is the page's
      // (actions.view drops it), so only choosing the item opens the menu.
      {
        id: 'view-command-menu',
        label: t('menu.view.commandMenu'),
        enabled: viewItems['view-command-menu'].enabled,
        accelerator: 'CmdOrCtrl+K',
        registerAccelerator: false,
        click: actions.view('command-menu')
      },
      { type: 'separator' },
      {
        id: 'view-sidebar',
        label: t('menu.view.sidebar'),
        type: 'checkbox',
        ...viewItems['view-sidebar'],
        accelerator: 'CmdOrCtrl+\\',
        registerAccelerator: false,
        click: actions.view('sidebar')
      },
      {
        id: 'view-right-panel',
        label: t('menu.view.rightPanel'),
        type: 'checkbox',
        ...viewItems['view-right-panel'],
        accelerator: 'Shift+CmdOrCtrl+\\',
        registerAccelerator: false,
        click: actions.view('right-panel')
      },
      // Left out altogether while AI features are off (#3385): a hidden item would still answer its key on macOS.
      ...(aiShown
        ? ([
            {
              id: 'view-ai',
              label: t('menu.view.ai'),
              type: 'checkbox',
              ...viewItems['view-ai'],
              accelerator: aiAccelerator,
              registerAccelerator: false,
              click: actions.view('ai')
            }
          ] satisfies MenuItemConstructorOptions[])
        : []),
      { type: 'separator' },
      {
        id: 'view-edit',
        label: t('menu.view.edit'),
        type: 'checkbox',
        ...viewItems['view-edit'],
        // One key switches between the two (#4198), so each shows it.
        ...canvasKey('switch-mode'),
        click: actions.view('edit')
      },
      {
        id: 'view-preview',
        label: t('menu.view.preview'),
        type: 'checkbox',
        ...viewItems['view-preview'],
        ...canvasKey('switch-mode'),
        click: actions.view('preview')
      },
      // The live local preview in the default browser, with no export first (#3775).
      {
        id: 'view-open-in-browser',
        label: t('menu.view.openInBrowser'),
        enabled: viewItems['view-open-in-browser'].enabled,
        click: actions.view('open-in-browser')
      },
      { type: 'separator' },
      // The canvas's zoom, as the toolbar's Zoom menu sets it (#4198).
      {
        id: 'view-zoom-in',
        label: t('menu.view.zoomIn'),
        enabled: viewItems['view-zoom-in'].enabled,
        ...canvasKey('zoom-in'),
        click: actions.view('zoom-in')
      },
      {
        id: 'view-zoom-out',
        label: t('menu.view.zoomOut'),
        enabled: viewItems['view-zoom-out'].enabled,
        ...canvasKey('zoom-out'),
        click: actions.view('zoom-out')
      },
      {
        id: 'view-zoom-fit',
        label: t('menu.view.zoomFit'),
        enabled: viewItems['view-zoom-fit'].enabled,
        ...canvasKey('zoom-fit'),
        click: actions.view('zoom-fit')
      },
      {
        id: 'view-zoom-100',
        label: t('menu.view.zoom100'),
        enabled: viewItems['view-zoom-100'].enabled,
        ...canvasKey('zoom-100'),
        click: actions.view('zoom-100')
      },
      { type: 'separator' },
      {
        id: 'view-size-narrower',
        label: t('menu.view.sizeNarrower'),
        enabled: viewItems['view-size-narrower'].enabled,
        ...canvasKey('size-narrower'),
        click: actions.view('size-narrower')
      },
      {
        id: 'view-size-wider',
        label: t('menu.view.sizeWider'),
        enabled: viewItems['view-size-wider'].enabled,
        ...canvasKey('size-wider'),
        click: actions.view('size-wider')
      },
      { type: 'separator' },
      ...(developer
        ? ([
            { role: 'reload', ...roleLabel(() => t('menu.role.reload')) },
            { role: 'forceReload', ...roleLabel(() => t('menu.role.forceReload')) },
            { role: 'toggleDevTools', ...roleLabel(() => t('menu.role.devTools')) },
            { type: 'separator' }
          ] satisfies MenuItemConstructorOptions[])
        : []),
      { role: 'resetZoom', label: t('menu.view.appZoomReset') },
      { role: 'zoomIn', label: t('menu.view.appZoomIn') },
      { role: 'zoomOut', label: t('menu.view.appZoomOut') },
      { type: 'separator' },
      { role: 'togglefullscreen', ...roleLabel(() => t('menu.role.fullScreen')) }
    ]
  };
  return [
    ...(isMac
      ? [
          {
            // macOS names the first menu after the app whatever its label says; the label names it for the tests.
            label: APP_NAME,
            submenu: [
              { role: 'about', ...roleLabel(() => t('menu.role.about', { app: APP_NAME })) },
              ...updateItems,
              { type: 'separator' },
              settings,
              { type: 'separator' },
              { role: 'services', ...roleLabel(() => t('menu.role.services')) },
              { type: 'separator' },
              { role: 'hide', ...roleLabel(() => t('menu.role.hide', { app: APP_NAME })) },
              { role: 'hideOthers', ...roleLabel(() => t('menu.role.hideOthers')) },
              { role: 'unhide', ...roleLabel(() => t('menu.role.unhide')) },
              { type: 'separator' },
              { role: 'quit', ...roleLabel(() => t('menu.role.quit', { app: APP_NAME })) }
            ] satisfies MenuItemConstructorOptions[]
          }
        ]
      : []),
    {
      label: t('menu.file'),
      submenu: [
        {
          id: 'new-project',
          label: t('menu.file.new'),
          accelerator: 'CmdOrCtrl+Shift+N',
          enabled: offered['new-project'],
          click: send('new-project')
        },
        // Every design to browse, installed and from the theme catalogue, in a view of its own (#5145).
        {
          id: 'browse-themes',
          label: t('menu.file.browseThemes'),
          enabled: offered['browse-themes'],
          click: send('browse-themes')
        },
        // Welcome's Start from a WordPress site… (#3698), offered while no project is open (#4201).
        {
          id: 'start-from-wordpress',
          label: t('menu.file.newFromWordPress'),
          enabled: offered['start-from-wordpress'],
          click: send('start-from-wordpress')
        },
        // Welcome's Start from a website folder… (#4562), offered while no project is open.
        {
          id: 'start-from-website-folder',
          label: t('menu.file.newFromWebsite'),
          enabled: offered['start-from-website-folder'],
          click: send('start-from-website-folder')
        },
        {
          id: 'open-project',
          label: t('menu.file.open'),
          accelerator: 'CmdOrCtrl+O',
          enabled: offered['open-project'],
          click: send('open-project')
        },
        // Welcome's projects, pinned and recent, in its order (#4146); a missing one, and the one open now, unavailable.
        // No Clear Recent: this is Welcome's only list of projects too.
        {
          id: 'open-recent',
          label: t('menu.file.openRecent'),
          enabled: offered['open-recent'],
          submenu: recentMenuItems(platform, recents, currentDir, actions)
        },
        // Open Project's picker takes a file or ZIP file here; a project folder has its own.
        ...(isMac
          ? []
          : [
              {
                id: 'open-project-folder',
                label: t('menu.file.openFolder'),
                enabled: offered['open-project-folder'],
                click: send('open-project-folder')
              }
            ]),
        { type: 'separator' },
        { id: 'join-live', label: t('menu.file.joinLive'), enabled: offered['join-live'], click: send('join-live') },
        { type: 'separator' },
        // Publish opens the Publish dialog as the toolbar's Publish does, on its shortcut; Export opens it on Export files (#2497).
        { id: 'publish', label: t('menu.file.publish'), accelerator: 'CmdOrCtrl+E', enabled: offered.publish, click: send('publish') },
        // Publish Changes publishes to the project's host in one click, as the toolbar's Publish changes does (#2650).
        {
          id: 'publish-changes',
          label: t('menu.file.publishChanges'),
          accelerator: 'CmdOrCtrl+Shift+E',
          enabled: offered['publish-changes'],
          click: send('publish-changes')
        },
        { id: 'export', label: t('menu.file.export'), enabled: offered.export, click: send('export') },
        // Opens the one Import dialog (#3695, #3697) with no destination chosen: a WordPress export, a folder of Markdown posts or a file of records.
        { id: 'import', label: t('menu.file.import'), enabled: offered.import, click: send('import') },
        // A copy is of this computer's own project, never of the host's in another's live session.
        {
          id: 'duplicate-project',
          label: t('menu.file.duplicate'),
          enabled: offered['duplicate-project'],
          click: send('duplicate-project')
        },
        // Both open History at Saved versions, as the toolbar's project menu and the Command Menu do (#4217).
        {
          id: 'version-history',
          label: t('menu.file.versionHistory'),
          enabled: offered['version-history'],
          click: send('version-history')
        },
        { id: 'save-version', label: t('menu.file.saveVersion'), enabled: offered['save-version'], click: send('save-version') },
        { type: 'separator' },
        {
          id: 'close-project',
          label: t('menu.file.close'),
          accelerator: 'CmdOrCtrl+Shift+W',
          enabled: offered['close-project'],
          click: send('close-project')
        },
        // macOS keeps Settings in the app menu; Windows and Linux have none.
        ...(isMac ? [] : [{ type: 'separator' as const }, settings, { type: 'separator' as const }]),
        isMac
          ? { role: 'close' as const, ...roleLabel(() => t('menu.role.closeWindow')) }
          : {
              role: 'quit' as const,
              ...roleLabel(() => (platform === 'win32' ? t('menu.role.exit') : t('menu.role.quit', { app: APP_NAME })))
            }
      ]
    },
    editMenu,
    viewMenu,
    { role: 'windowMenu', ...roleLabel(() => t('menu.role.window')) },
    {
      label: t('menu.help'),
      role: 'help',
      submenu: [
        // Studio Help (#5809), the installed manual, over Welcome or the project: first, as it is what Help is for.
        { id: 'studio-help', label: t('menu.help.studio'), enabled: offered['studio-help'], click: send('studio-help') },
        // The keyboard shortcuts reference in Settings (#4154), where people look for it. Its key is shown and never taken:
        // the editor hears Cmd/Ctrl+/ itself (Editor's handleShortcut), and the code editor keeps it for commenting lines.
        // Windows and Linux never register it; macOS still runs the item for the key when the page leaves it alone (the
        // code editor with nothing to comment), and that press is the page's, so only choosing the item opens it.
        {
          id: 'keyboard-shortcuts',
          label: t('menu.help.shortcuts'),
          accelerator: 'CmdOrCtrl+/',
          registerAccelerator: false,
          enabled: offered['keyboard-shortcuts'],
          click: (_item, _window, event) => {
            if (!menuKeyCopy(event, isMac)) actions.command('keyboard-shortcuts');
          }
        },
        { type: 'separator' },
        { label: t('menu.help.website'), click: () => actions.openLink(WEBSITE_URL) },
        { type: 'separator' },
        { id: 'report-problem', label: t('menu.help.report'), click: () => actions.openLink(REPORT_URL) },
        { id: 'copy-build-details', label: t('menu.help.copyBuild'), click: () => actions.copyBuildDetails() },
        { id: 'show-log', label: t('menu.help.showLog'), click: () => actions.showLog() },
        { type: 'separator' },
        { id: 'third-party-notices', label: t('menu.help.notices'), click: () => actions.openNotices() },
        // macOS shows the version in the app menu's About panel.
        ...(isMac
          ? []
          : [{ type: 'separator' as const }, ...updateItems, { label: t('menu.help.about', { app: APP_NAME }), click: actions.about }])
      ]
    }
  ];
}
