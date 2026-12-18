import { describe, expect, it, vi } from 'vitest';
import type { MenuItemConstructorOptions } from 'electron';
import {
  appMenuTemplate,
  menuCommandsOffered,
  offersDeveloperItems,
  recentMenuItems,
  viewMenuAiAvailable,
  viewMenuItems,
  type AppMenuActions,
  type AppMenuOptions
} from '../../src/main/app-menu';
import type { ViewMenuAction } from '../../src/shared/view-menu';
import { recentMenuEntries } from '../../src/shared/recent-places';

const PLATFORMS = ['darwin', 'win32', 'linux'] as const;
type Mock = ReturnType<typeof vi.fn>;
const actions = (): AppMenuActions & {
  command: Mock;
  openRecent: Mock;
  viewClick: Mock;
  openLink: Mock;
  about: Mock;
  copyBuildDetails: Mock;
  showLog: Mock;
} => {
  const viewClick = vi.fn();
  return {
    command: vi.fn(),
    openRecent: vi.fn(),
    history: () => () => undefined,
    view: (action: ViewMenuAction) => () => viewClick(action),
    viewClick,
    pastePlain: () => undefined,
    openLink: vi.fn(),
    about: vi.fn(),
    copyBuildDetails: vi.fn(),
    showLog: vi.fn(),
    openNotices: vi.fn()
  } as never;
};
const menu = (p: NodeJS.Platform, label: string, developer = false, a = actions(), extra: Partial<AppMenuOptions> = {}) =>
  appMenuTemplate(p, { projectOpen: true, developer, ...extra }, a).find((m) => m.label === label)?.submenu as
    MenuItemConstructorOptions[] | undefined;
const click = (item: MenuItemConstructorOptions | undefined) => (item!.click as () => void)();

describe('the application menu (#810)', () => {
  it('offers Settings… on Cmd/Ctrl+, in the app menu on macOS and the File menu elsewhere, sending the settings command', () => {
    for (const p of PLATFORMS) {
      const a = actions();
      const where = p === 'darwin' ? 'SiteOrigin Studio' : 'File';
      const item = menu(p, where, false, a)?.find((i) => i.label === 'Settings…');
      expect(item?.accelerator, p).toBe('CmdOrCtrl+,');
      click(item);
      expect(a.command).toHaveBeenCalledWith('settings');
      // Only one Settings… per platform.
      const all = appMenuTemplate(p, { projectOpen: false, developer: false }, a)
        .flatMap((m) => (Array.isArray(m.submenu) ? m.submenu : []))
        .filter((i) => i.label === 'Settings…');
      expect(all, p).toHaveLength(1);
    }
    // macOS keeps its own app menu items around Settings….
    expect(menu('darwin', 'SiteOrigin Studio')!.map((i) => i.role ?? i.label ?? i.type)).toEqual([
      'about',
      'separator',
      'Settings…',
      'separator',
      'services',
      'separator',
      'hide',
      'hideOthers',
      'unhide',
      'separator',
      'quit'
    ]);
    expect(appMenuTemplate('win32', { projectOpen: true, developer: false }, actions()).some((m) => m.label === 'SiteOrigin Studio')).toBe(
      false
    );
  });

  it('has a Help menu on every platform that links to the website, and About with the version off macOS', () => {
    for (const p of PLATFORMS) {
      const a = actions();
      const help = menu(p, 'Help', false, a)!;
      expect(help, p).toBeDefined();
      click(help.find((i) => i.label === 'SiteOrigin Website'));
      expect(a.openLink).toHaveBeenCalledWith('https://siteorigin.com');
      const about = help.find((i) => i.label === 'About SiteOrigin Studio');
      if (p === 'darwin') expect(about).toBeUndefined();
      else {
        click(about);
        expect(a.about).toHaveBeenCalledOnce();
      }
    }
  });

  it('lets a person report a problem, copy the build details and find the log file from Help on every platform (#887)', () => {
    for (const p of PLATFORMS) {
      const a = actions();
      const help = menu(p, 'Help', false, a)!;
      const labels = help.map((i) => i.label ?? i.type);
      const after = p === 'darwin' ? [] : ['separator', 'About SiteOrigin Studio'];
      expect(labels, p).toEqual([
        'Studio Help',
        'Keyboard Shortcuts',
        'separator',
        'SiteOrigin Website',
        'separator',
        'Report a Problem…',
        'Copy Build Details',
        'Show Log File',
        'separator',
        'Third-Party Notices',
        ...after
      ]);
      // The report opens the repository's new-issue form in the browser, with nothing filled in or sent for the person.
      click(help.find((i) => i.label === 'Report a Problem…'));
      expect(a.openLink).toHaveBeenCalledWith('https://github.com/siteorigin/studio/issues/new');
      click(help.find((i) => i.label === 'Copy Build Details'));
      expect(a.copyBuildDetails).toHaveBeenCalledOnce();
      click(help.find((i) => i.label === 'Show Log File'));
      expect(a.showLog).toHaveBeenCalledOnce();
    }
  });

  it('leads Help with Studio Help on every platform, with or without a project, and not under a dialog (#5809)', () => {
    for (const p of PLATFORMS)
      for (const options of [
        { projectOpen: true },
        { projectOpen: false },
        { projectOpen: true, remoteActive: true },
        { projectOpen: false, remoteActive: true }
      ]) {
        const a = actions();
        const item = menu(p, 'Help', false, a, options)?.[0];
        expect(item, p).toMatchObject({ id: 'studio-help', label: 'Studio Help', enabled: true });
        click(item);
        expect(a.command.mock.calls, p).toEqual([['studio-help']]);
        expect(menu(p, 'Help', false, a, { ...options, dialogOpen: true })?.[0], p).toMatchObject({ id: 'studio-help', enabled: false });
      }
  });

  it('opens the keyboard shortcuts reference from Help on every platform, showing Cmd/Ctrl+/ without taking the key (#4154)', () => {
    for (const p of PLATFORMS)
      for (const projectOpen of [true, false]) {
        const a = actions();
        const item = menu(p, 'Help', false, a, { projectOpen })?.find((i) => i.label === 'Keyboard Shortcuts');
        expect(item?.id, p).toBe('keyboard-shortcuts');
        expect(item?.accelerator, p).toBe('CmdOrCtrl+/');
        // The editor hears the key itself, and the code editor keeps it for commenting lines.
        expect(item?.registerAccelerator, p).toBe(false);
        expect(item?.enabled, p).toBe(true);
        // macOS still runs the item for Cmd+/ when the page left the key alone (the code editor with nothing to comment):
        // that press is the page's. Choosing the item, with the pointer or Return, opens the reference.
        const fire = (event?: object) => (item!.click as (i: unknown, w: unknown, e: unknown) => void)(undefined, undefined, event);
        const sent = (event?: object) => {
          a.command.mockClear();
          fire(event);
          return a.command.mock.calls;
        };
        // The key itself: Cmd on macOS, Ctrl elsewhere.
        const key = p === 'darwin' ? 'metaKey' : 'ctrlKey';
        const other = p === 'darwin' ? 'ctrlKey' : 'metaKey';
        expect(sent({ triggeredByAccelerator: true, [key]: true }), p).toEqual([]);
        // Return in the open menu, a click, and a click with a modifier held all choose it.
        for (const event of [
          { triggeredByAccelerator: true },
          { triggeredByAccelerator: true, [other]: true },
          { triggeredByAccelerator: false },
          { triggeredByAccelerator: false, [key]: true },
          undefined
        ])
          expect(sent(event), `${p} ${JSON.stringify(event)}`).toEqual([['keyboard-shortcuts']]);
        // Settings opens over a dialog no more than Settings… does (#4119).
        expect(menu(p, 'Help', false, a, { projectOpen, dialogOpen: true })?.find((i) => i.label === 'Keyboard Shortcuts')?.enabled).toBe(
          false
        );
      }
  });

  it('opens the Command menu from the top of View on every platform, showing Cmd/Ctrl+K without taking the key (#4195)', () => {
    const open = { sidebar: false, rightPanel: false, ai: false, mode: 'edit' as const };
    for (const p of PLATFORMS) {
      const a = actions();
      const items = menu(p, 'View', false, a, { view: open })!;
      // First in View, apart from the panels.
      expect(items[0]?.id, p).toBe('view-command-menu');
      expect(items[1]?.type, p).toBe('separator');
      const item = items[0];
      expect(item).toMatchObject({ label: 'Command Menu', accelerator: 'CmdOrCtrl+K', enabled: true });
      // The editor hears the key itself, and rich text on the canvas and in the post writer keeps it for Link.
      expect(item.registerAccelerator, p).toBe(false);
      expect(item.type, p).toBeUndefined();
      click(item);
      expect(a.viewClick.mock.calls).toEqual([['command-menu']]);
      expect(a.command).not.toHaveBeenCalled();
      const commandMenu = (extra: Partial<AppMenuOptions>) => menu(p, 'View', false, a, extra)?.find((i) => i.id === 'view-command-menu');
      // Any editor showing a project has it, a covered canvas and every guest's included, with AI features off too.
      expect(commandMenu({ view: { ...open, mode: 'other' } })?.enabled, p).toBe(true);
      for (const guestRole of ['viewer', 'copy-editor', 'collaborator'] as const)
        expect(commandMenu({ view: open, guestRole, remoteActive: true, projectOpen: false })?.enabled, `${p} ${guestRole}`).toBe(true);
      expect(commandMenu({ view: open, aiFeatures: false })?.enabled, p).toBe(true);
      // Shown but unavailable on Welcome, with no editor showing the project, and under another dialog (#4119).
      expect(appMenuTemplate(p, { projectOpen: false, developer: false }, a).find((m) => m.label === 'View')!.submenu, p).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: 'view-command-menu', enabled: false })])
      );
      expect(commandMenu({ view: null })?.enabled, p).toBe(false);
      // Nor where the key would not reach it: a menu or the screenshot selector holds the keyboard, or leaving.
      expect(commandMenu({ view: { ...open, commandMenuBlocked: true } })?.enabled, p).toBe(false);
      expect(commandMenu({ view: { ...open, findBlocked: true } })?.enabled, p).toBe(true);
      // The Command menu open alone does not lift that: the selector or menu still has the key.
      expect(commandMenu({ view: { ...open, commandMenuBlocked: true }, dialogOpen: true, commandMenuOpen: true })?.enabled, p).toBe(false);
      expect(commandMenu({ view: open, dialogOpen: true })?.enabled, p).toBe(false);
      // The Command menu open alone: choosing the item closes it, as the key does. Nothing else in View is offered.
      const over = menu(p, 'View', false, a, { view: open, dialogOpen: true, commandMenuOpen: true })!;
      expect(over.find((i) => i.id === 'view-command-menu')?.enabled, p).toBe(true);
      for (const i of over) if (i.id && i.id !== 'view-command-menu') expect(i.enabled, `${p} ${i.id}`).toBe(false);
      // Nor is anything in File.
      const file = menu(p, 'File', false, a, { dialogOpen: true, commandMenuOpen: true })!;
      for (const i of file) if (i.id) expect(i.enabled, `${p} ${i.id}`).toBe(false);
      // With no editor showing a project, the Command menu's being open changes nothing.
      expect(commandMenu({ view: null, dialogOpen: true, commandMenuOpen: true })?.enabled, p).toBe(false);
    }
  });

  it('offers Check for Updates… beside About only in a launch that updates itself, showing each stage (#3870)', () => {
    for (const p of PLATFORMS) {
      const where = p === 'darwin' ? 'SiteOrigin Studio' : 'Help';
      // A development build or an automated run has no update item anywhere.
      const none = appMenuTemplate(p, { projectOpen: true, developer: false }, actions()).flatMap((m) =>
        Array.isArray(m.submenu) ? m.submenu : []
      );
      expect(
        none.some((i) => i.id === 'check-for-updates'),
        p
      ).toBe(false);
      const a = { ...actions(), updates: vi.fn() };
      const items = menu(p, where, false, a, { updates: { stage: 'idle' } })!;
      const at = items.findIndex((i) => i.id === 'check-for-updates');
      const item = items[at]!;
      expect(item, p).toMatchObject({ label: 'Check for Updates…' });
      expect(item.enabled, p).not.toBe(false);
      // Right after the macOS About, right before About elsewhere.
      if (p === 'darwin') expect(items[at - 1]?.role).toBe('about');
      else expect(items[at + 1]?.label).toBe('About SiteOrigin Studio');
      click(item);
      expect(a.updates).toHaveBeenCalledOnce();
      const at2 = (updates: AppMenuOptions['updates']) => menu(p, where, false, a, { updates })!.find((i) => i.id === 'check-for-updates')!;
      // Every stage can be chosen: during a check or download, choosing it asks to hear how that ends.
      const stages: [AppMenuOptions['updates'], string][] = [
        [{ stage: 'checking' }, 'Checking for Updates…'],
        [{ stage: 'downloading', version: '1.2.0', percent: 45 }, 'Downloading Update… 45%'],
        [{ stage: 'downloading', version: '1.2.0', percent: 90 }, 'Downloading Update… 90%'],
        [{ stage: 'ready', version: '1.2.0' }, 'Restart to Install Update…']
      ];
      for (const [state, label] of stages) {
        const it = at2(state);
        expect(it.label, p).toBe(label);
        expect(it.enabled, p).not.toBe(false);
        click(it);
      }
      expect(a.updates).toHaveBeenCalledTimes(1 + stages.length);
    }
  });

  it('offers Duplicate Project… in File while a project is open, sending the duplicate-project command (#2133)', () => {
    for (const p of PLATFORMS) {
      const a = actions();
      const file = menu(p, 'File', false, a)!;
      const ids = file.map((i) => i.id).filter(Boolean);
      expect(ids.indexOf('duplicate-project'), p).toBe(ids.indexOf('import') + 1);
      const item = file.find((i) => i.id === 'duplicate-project');
      expect(item, p).toMatchObject({ label: 'Duplicate Project…', enabled: true });
      click(item);
      expect(a.command).toHaveBeenCalledWith('duplicate-project');
      const closed = (
        appMenuTemplate(p, { projectOpen: false, developer: false }, a).find((m) => m.label === 'File')!
          .submenu as MenuItemConstructorOptions[]
      ).find((i) => i.id === 'duplicate-project');
      expect(closed?.enabled, p).toBe(false);
    }
  });

  it('offers Import… in File after Export while a project is open (#3776, #3697)', () => {
    for (const p of PLATFORMS) {
      const a = actions();
      const file = menu(p, 'File', false, a)!;
      const ids = file.map((i) => i.id).filter(Boolean);
      expect(ids.indexOf('import'), p).toBe(ids.indexOf('export') + 1);
      const item = file.find((i) => i.id === 'import');
      expect(item, p).toMatchObject({ label: 'Import…', enabled: true });
      click(item);
      expect(a.command).toHaveBeenCalledWith('import');
      const closed = (
        appMenuTemplate(p, { projectOpen: false, developer: false }, a).find((m) => m.label === 'File')!
          .submenu as MenuItemConstructorOptions[]
      ).find((i) => i.id === 'import');
      expect(closed?.enabled, p).toBe(false);
      // Not offered while this app is in another computer's live session, whose files are not its own (#3697).
      const remote = (
        appMenuTemplate(p, { projectOpen: true, remoteActive: true, developer: false }, a).find((m) => m.label === 'File')!
          .submenu as MenuItemConstructorOptions[]
      ).find((i) => i.id === 'import');
      expect(remote?.enabled, p).toBe(false);
    }
  });

  it('offers a new project from a WordPress site, or a website folder, only while no project is open (#4201, #4562)', () => {
    for (const [id, label] of [
      ['start-from-wordpress', 'New Project from WordPress Site…'],
      ['start-from-website-folder', 'New Project from Website Folder…']
    ])
      for (const p of PLATFORMS) {
        const a = actions();
        const find = (state: { projectOpen: boolean; remoteActive?: boolean }) =>
          (
            appMenuTemplate(p, { ...state, developer: false }, a).find((m) => m.label === 'File')!.submenu as MenuItemConstructorOptions[]
          ).find((i) => i.id === id);
        expect(find({ projectOpen: false }), p).toMatchObject({ label, enabled: true });
        click(find({ projectOpen: false }));
        expect(a.command).toHaveBeenCalledWith(id);
        expect(find({ projectOpen: true })?.enabled, p).toBe(false);
        expect(find({ projectOpen: false, remoteActive: true })?.enabled, p).toBe(false);
      }
  });

  it('offers File → Browse Themes on Welcome and over a project, not in another computer’s live session (#5145)', () => {
    for (const p of PLATFORMS) {
      const a = actions();
      const file = (state: { projectOpen: boolean; remoteActive?: boolean; dialogOpen?: boolean }) =>
        appMenuTemplate(p, { ...state, developer: false }, a).find((m) => m.label === 'File')!.submenu as MenuItemConstructorOptions[];
      const find = (state: Parameters<typeof file>[0]) => file(state).find((i) => i.id === 'browse-themes');
      for (const projectOpen of [false, true])
        expect(find({ projectOpen }), `${p} ${projectOpen}`).toMatchObject({ label: 'Browse Themes', enabled: true });
      // Right after New Project…, which it ends in.
      const ids = file({ projectOpen: false }).map((i) => i.id);
      expect(ids.indexOf('browse-themes'), p).toBe(ids.indexOf('new-project') + 1);
      for (const projectOpen of [false, true]) {
        a.command.mockClear();
        click(find({ projectOpen }));
        expect(a.command, `${p} ${projectOpen}`).toHaveBeenCalledWith('browse-themes');
      }
      // Not in another computer's live session, with its project shown or as a viewer with none.
      for (const projectOpen of [true, false])
        expect(find({ projectOpen, remoteActive: true })?.enabled, `${p} ${projectOpen}`).toBe(false);
      expect(find({ projectOpen: false, dialogOpen: true })?.enabled, p).toBe(false);
    }
  });

  it('lists Welcome’s projects in File → Open Recent, in its order, each opening its own folder (#4146)', () => {
    // Welcome's order: the newest alone, then the pinned, then the rest; two projects named alike say where each is.
    const recents = recentMenuEntries([
      { dir: '/Users/ana/Sites/bloom', name: 'Bloom & Co & Sons', missing: false },
      { dir: '/Users/ana/Sites/old', name: 'Old site', missing: false },
      { dir: '/Users/ana/Sites/studio', name: 'Studio', pinned: true, missing: false },
      { dir: '/Users/ana/Work/studio', name: 'Studio', missing: true }
    ]);
    for (const p of PLATFORMS) {
      const a = actions();
      const file = menu(p, 'File', false, a, { recents, currentDir: '/Users/ana/Sites/old' })!;
      const ids = file.map((i) => i.id).filter(Boolean);
      expect(ids.indexOf('open-recent'), p).toBe(ids.indexOf('open-project') + 1);
      const parent = file.find((i) => i.id === 'open-recent')!;
      expect(parent, p).toMatchObject({ label: 'Open Recent', enabled: true });
      const items = parent.submenu as MenuItemConstructorOptions[];
      // An "&" would mark an access key (macOS drops it): each is doubled so it shows as it is.
      expect(
        items.map((i) => i.label),
        p
      ).toEqual(['Bloom && Co && Sons', 'Studio (~/Sites/studio)', 'Old site', 'Studio (~/Work/studio)']);
      // The open project, and one whose folder has gone, are shown but not offered. No Clear Recent.
      expect(items.map((i) => i.enabled)).toEqual([true, true, false, false]);
      expect(items.some((i) => /clear/i.test(i.label ?? ''))).toBe(false);
      click(items[0]);
      click(items[1]);
      expect(a.openRecent.mock.calls).toEqual([['/Users/ana/Sites/bloom'], ['/Users/ana/Sites/studio']]);
      expect(a.command).not.toHaveBeenCalled();
    }
  });

  it('offers Open Recent only with projects listed, and never in another computer’s live session or under a dialog (#4146)', () => {
    const recents = recentMenuEntries([{ dir: '/sites/a', name: 'A', missing: false }]);
    for (const p of PLATFORMS) {
      const find = (extra: Partial<AppMenuOptions>) => menu(p, 'File', false, actions(), extra)!.find((i) => i.id === 'open-recent');
      expect(find({ recents })?.enabled, p).toBe(true);
      expect(find({ recents, projectOpen: false })?.enabled, p).toBe(true);
      expect(find({ recents: [] })?.enabled, p).toBe(false);
      expect(find({ recents, remoteActive: true })?.enabled, p).toBe(false);
      expect(find({ recents, dialogOpen: true })?.enabled, p).toBe(false);
      expect(menuCommandsOffered({ projectOpen: true, recentsListed: true })['open-recent']).toBe(true);
      expect(menuCommandsOffered({ projectOpen: true, recentsListed: true, remoteActive: true })['open-recent']).toBe(false);
    }
    // With no project open, a missing project is still not offered.
    const welcome = recentMenuItems('linux', recentMenuEntries([{ dir: '/sites/gone', name: 'Gone', missing: true }]), null, actions());
    expect(welcome.map((i) => i.enabled)).toEqual([false]);
    // The Dock menu's items are the same, by the same ids, so the in-place update reaches both.
    const a = actions();
    const dock = recentMenuItems('darwin', recents, null, a);
    expect(dock).toMatchObject([{ id: 'open-recent:0', label: 'A', enabled: true }]);
    click(dock[0]);
    expect(a.openRecent).toHaveBeenCalledWith('/sites/a');
  });

  it('offers Reload and the developer tools only to developers', () => {
    const dev = ['reload', 'forceReload', 'toggleDevTools'];
    for (const p of PLATFORMS) {
      const roles = (developer: boolean) =>
        menu(p, 'View', developer)!
          .map((i) => i.role)
          .filter(Boolean);
      expect(roles(false), p).toEqual(['resetZoom', 'zoomIn', 'zoomOut', 'togglefullscreen']);
      expect(roles(true), p).toEqual([...dev, 'resetZoom', 'zoomIn', 'zoomOut', 'togglefullscreen']);
      // Nothing else in the menu offers them, nor the stock View menu that would.
      const everywhere = JSON.stringify(appMenuTemplate(p, { projectOpen: true, developer: false }, actions()));
      for (const r of [...dev, 'viewMenu']) expect(everywhere, `${p} ${r}`).not.toContain(`"${r}"`);
    }
  });

  it('counts a development build run by a person, or Developer mode, as a developer; an automated run as an author', () => {
    const cases = [
      [{ packaged: false, automated: false, developerMode: false }, true],
      [{ packaged: false, automated: true, developerMode: false }, false],
      [{ packaged: true, automated: false, developerMode: false }, false],
      [{ packaged: true, automated: false, developerMode: true }, true],
      [{ packaged: false, automated: true, developerMode: true }, true]
    ] as const;
    for (const [launch, developer] of cases) expect(offersDeveloperItems(launch), JSON.stringify(launch)).toBe(developer);
  });

  it('routes Paste and Match Style on macOS through the app, so the Posts writer keeps Markdown marks as written (#2220)', () => {
    const pastePlain = vi.fn();
    const item = menu('darwin', 'Edit', false, { ...actions(), pastePlain })?.find((i) => i.id === 'edit-paste-plain');
    expect(item).toMatchObject({ label: 'Paste and Match Style', accelerator: 'Option+Shift+Command+V' });
    expect(item?.role).toBeUndefined();
    click(item);
    expect(pastePlain).toHaveBeenCalledTimes(1);
    for (const p of ['win32', 'linux'] as const)
      expect(
        menu(p, 'Edit')?.some((i) => i.id === 'edit-paste-plain' || i.role === 'pasteAndMatchStyle'),
        p
      ).toBe(false);
  });

  it('lists Sidebar, Right Panel, AI Assistant, Edit and Preview in View with state check marks, shortcuts and app zoom labels (#2889)', () => {
    const viewIds = ['view-sidebar', 'view-right-panel', 'view-ai', 'view-edit', 'view-preview'] as const;
    const byId = (items: MenuItemConstructorOptions[], id: string) => items.find((i) => i.id === id)!;
    for (const p of PLATFORMS) {
      const a = actions();
      const items = menu(p, 'View', false, a, {
        askAiShortcut: 'Mod+Shift+L',
        view: { sidebar: true, rightPanel: true, ai: true, mode: 'edit' }
      })!;
      expect(byId(items, 'view-sidebar'), p).toMatchObject({
        label: 'Sidebar',
        type: 'checkbox',
        enabled: true,
        checked: true,
        accelerator: 'CmdOrCtrl+\\',
        registerAccelerator: false
      });
      expect(byId(items, 'view-right-panel'), p).toMatchObject({
        label: 'Right Panel',
        type: 'checkbox',
        enabled: true,
        checked: true,
        accelerator: 'Shift+CmdOrCtrl+\\',
        registerAccelerator: false
      });
      expect(byId(items, 'view-ai'), p).toMatchObject({
        label: 'AI Assistant',
        type: 'checkbox',
        enabled: true,
        checked: true,
        accelerator: 'CmdOrCtrl+Shift+L',
        registerAccelerator: false
      });
      expect(byId(items, 'view-edit'), p).toMatchObject({ label: 'Edit', type: 'checkbox', enabled: true, checked: true });
      expect(byId(items, 'view-preview'), p).toMatchObject({ label: 'Preview', type: 'checkbox', enabled: true, checked: false });
      // Default AI shortcut is CmdOrCtrl+J, and invalid bindings fall back to it; unshifted custom bindings also map cleanly.
      const defaultItems = menu(p, 'View', false, a, { view: { sidebar: false, rightPanel: true, ai: false, mode: 'preview' } })!;
      expect(byId(defaultItems, 'view-ai').accelerator, p).toBe('CmdOrCtrl+J');
      expect(
        viewIds.map((id) => byId(defaultItems, id).checked),
        p
      ).toEqual([false, true, false, false, true]);
      const invalidBindingItems = menu(p, 'View', false, a, {
        askAiShortcut: 'Mod+Banana',
        view: { sidebar: false, rightPanel: false, ai: false, mode: 'edit' }
      })!;
      expect(byId(invalidBindingItems, 'view-ai').accelerator, p).toBe('CmdOrCtrl+J');
      const unshiftedBindingItems = menu(p, 'View', false, a, {
        askAiShortcut: 'Mod+L',
        view: { sidebar: false, rightPanel: false, ai: false, mode: 'edit' }
      })!;
      expect(byId(unshiftedBindingItems, 'view-ai').accelerator, p).toBe('CmdOrCtrl+L');
      // Omitting `view` while a project is open enables the items with Edit selected.
      const omittedViewItems = menu(p, 'View', false, a)!;
      expect(
        viewIds.map((id) => [byId(omittedViewItems, id).enabled, byId(omittedViewItems, id).checked]),
        p
      ).toEqual([
        [true, false],
        [true, false],
        [true, false],
        [true, true],
        [true, false]
      ]);
      // While another workspace such as SEO or the post writer covers the canvas, Edit and Preview are disabled and unchecked.
      const coveredItems = menu(p, 'View', false, a, { view: { sidebar: true, rightPanel: false, ai: false, mode: 'other' } })!;
      expect(
        viewIds.map((id) => [byId(coveredItems, id).enabled, byId(coveredItems, id).checked]),
        p
      ).toEqual([
        [true, true],
        [true, false],
        [true, false],
        [false, false],
        [false, false]
      ]);
      // Clicking each item dispatches its View action exactly once.
      a.viewClick.mockClear();
      for (const id of viewIds) click(byId(items, id));
      expect(a.viewClick.mock.calls, p).toEqual([['sidebar'], ['right-panel'], ['ai'], ['edit'], ['preview']]);
      // Window zoom items keep Electron's roles while clearly naming app zoom apart from preview zoom.
      expect(
        items.filter((i) => i.role === 'resetZoom' || i.role === 'zoomIn' || i.role === 'zoomOut').map((i) => [i.role, i.label]),
        p
      ).toEqual([
        ['resetZoom', 'Reset App Zoom'],
        ['zoomIn', 'Increase App Zoom'],
        ['zoomOut', 'Decrease App Zoom']
      ]);
    }
  });

  it('offers Edit > Find and Replace… on Shift+Cmd/Ctrl+F wherever an editor shows a project (#4141)', () => {
    const find = (items: MenuItemConstructorOptions[]) => items.find((i) => i.id === 'edit-find-replace')!;
    const view = { sidebar: false, rightPanel: false, ai: false, mode: 'edit' as const };
    for (const p of PLATFORMS) {
      const a = actions();
      const item = find(menu(p, 'Edit', false, a, { view })!);
      // The editor hears the key itself, from the page too: the menu shows it without taking it.
      expect(item, p).toMatchObject({
        label: 'Find and Replace…',
        accelerator: 'Shift+CmdOrCtrl+F',
        registerAccelerator: false,
        enabled: true
      });
      click(item);
      expect(a.viewClick.mock.calls, p).toEqual([['find-replace']]);
      // The SEO view or the post writer over the canvas, and a live session's guest in the host's project, whose
      // shortcut opens it too.
      expect(find(menu(p, 'Edit', false, a, { view: { ...view, mode: 'other' } })!).enabled, p).toBe(true);
      expect(find(menu(p, 'Edit', false, a, { projectOpen: false, view, guestRole: 'copy-editor' })!).enabled, p).toBe(true);
      expect(find(menu(p, 'Edit', false, a, { projectOpen: false })!).enabled, p).toBe(false);
      expect(find(menu(p, 'Edit', false, a, { view: null })!).enabled, p).toBe(false);
      expect(find(menu(p, 'Edit', false, a, { view, dialogOpen: true })!).enabled, p).toBe(false);
      // Where the editor says the shortcut would not open it.
      expect(find(menu(p, 'Edit', false, a, { view: { ...view, findBlocked: true } })!).enabled, p).toBe(false);
    }
  });

  it('offers View > Open in Browser for the live preview, enabled with a mode available and dispatching its action (#3775)', () => {
    const byId = (items: MenuItemConstructorOptions[], id: string) => items.find((i) => i.id === id)!;
    for (const p of PLATFORMS) {
      const a = actions();
      const on = menu(p, 'View', false, a, { view: { sidebar: false, rightPanel: false, ai: false, mode: 'preview' } })!;
      expect(byId(on, 'view-open-in-browser'), p).toMatchObject({ label: 'Open in Browser', enabled: true });
      click(byId(on, 'view-open-in-browser'));
      expect(a.viewClick.mock.calls, p).toEqual([['open-in-browser']]);
      const covered = menu(p, 'View', false, a, { view: { sidebar: true, rightPanel: false, ai: false, mode: 'other' } })!;
      expect(byId(covered, 'view-open-in-browser').enabled, p).toBe(false);
      const guest = menu(p, 'View', false, a, {
        guestRole: 'collaborator',
        view: { sidebar: false, rightPanel: false, ai: false, mode: 'edit' }
      })!;
      expect(byId(guest, 'view-open-in-browser').enabled, p).toBe(false);
      expect(byId(menu(p, 'View', false, a, { view: null })!, 'view-open-in-browser').enabled, p).toBe(false);
    }
  });

  it('offers the canvas’s zoom in View, and shows the keys for it and for switching between Edit and Preview (#4198)', () => {
    const byId = (items: MenuItemConstructorOptions[], id: string) => items.find((i) => i.id === id)!;
    const zoomIds = ['view-zoom-in', 'view-zoom-out', 'view-zoom-fit', 'view-zoom-100'] as const;
    for (const p of PLATFORMS) {
      const a = actions();
      const items = menu(p, 'View', false, a, { view: { sidebar: false, rightPanel: false, ai: false, mode: 'edit' } })!;
      // The editor runs each key, from the page too: the menu shows it without taking it.
      expect(
        zoomIds.map((id) => byId(items, id)).map((i) => [i.label, i.accelerator, i.registerAccelerator, i.enabled]),
        p
      ).toEqual([
        ['Zoom In', 'CmdOrCtrl+Shift+9', false, true],
        ['Zoom Out', 'CmdOrCtrl+Shift+8', false, true],
        ['Fit to Window', 'CmdOrCtrl+Shift+1', false, true],
        ['Zoom to 100%', 'CmdOrCtrl+Shift+0', false, true]
      ]);
      for (const id of ['view-edit', 'view-preview'])
        expect(byId(items, id), `${p} ${id}`).toMatchObject({ accelerator: 'CmdOrCtrl+Shift+P', registerAccelerator: false });
      // Each dispatches its own action once.
      a.viewClick.mockClear();
      for (const id of zoomIds) click(byId(items, id));
      expect(a.viewClick.mock.calls, p).toEqual([['zoom-in'], ['zoom-out'], ['zoom-fit'], ['zoom-100']]);
      // The preview size's two (#6985), shown with their keys the same way.
      const sizeItems = ['view-size-narrower', 'view-size-wider'].map((id) => byId(items, id));
      expect(
        sizeItems.map((i) => [i.label, i.accelerator, i.registerAccelerator, i.enabled]),
        p
      ).toEqual([
        ['Narrower Preview Size', 'CmdOrCtrl+Shift+H', false, true],
        ['Wider Preview Size', 'CmdOrCtrl+Shift+O', false, true]
      ]);
      a.viewClick.mockClear();
      for (const item of sizeItems) click(item);
      expect(a.viewClick.mock.calls, p).toEqual([['size-narrower'], ['size-wider']]);
      // Between Open in Browser and app zoom, which keeps Electron’s roles and keys apart from them.
      const order = items.map((i) => i.id ?? i.role ?? i.type);
      expect(order.indexOf('view-zoom-in'), p).toBeGreaterThan(order.indexOf('view-open-in-browser'));
      expect(order.indexOf('view-zoom-100'), p).toBeLessThan(order.indexOf('resetZoom'));
      for (const role of ['resetZoom', 'zoomIn', 'zoomOut'])
        expect(items.find((i) => i.role === role)?.accelerator, `${p} ${role}`).toBeUndefined();
      // As the toolbar's Zoom, only while the canvas shows, and as the other editor items, not with no editor or under a dialog.
      const covered = menu(p, 'View', false, a, { view: { sidebar: true, rightPanel: false, ai: false, mode: 'other' } })!;
      for (const id of zoomIds) expect(byId(covered, id).enabled, `${p} covered ${id}`).toBe(false);
      const none = menu(p, 'View', false, a, { view: null })!;
      for (const id of zoomIds) expect(byId(none, id).enabled, `${p} no editor ${id}`).toBe(false);
      const welcome = appMenuTemplate(p, { projectOpen: false, developer: false }, a).find((m) => m.label === 'View')!
        .submenu as MenuItemConstructorOptions[];
      for (const id of zoomIds) expect(byId(welcome, id).enabled, `${p} Welcome ${id}`).toBe(false);
      // A live session's guest zooms their own view of the canvas.
      const guest = menu(p, 'View', false, a, {
        projectOpen: false,
        remoteActive: true,
        guestRole: 'viewer',
        view: { sidebar: false, rightPanel: false, ai: false, mode: 'preview' }
      })!;
      for (const id of zoomIds) expect(byId(guest, id).enabled, `${p} guest ${id}`).toBe(true);
    }
  });

  it('disables View panel and mode items when no project is open, while joining, or with no mounted editor window (#2889)', () => {
    const viewIds = ['view-sidebar', 'view-right-panel', 'view-ai', 'view-edit', 'view-preview'] as const;
    const cases: Array<[string, AppMenuOptions]> = [
      ['welcome', { projectOpen: false, developer: false }],
      ['joining/waiting', { projectOpen: false, remoteActive: true, developer: false, view: null }],
      ['admitted before snapshot', { projectOpen: false, remoteActive: true, guestRole: 'collaborator', developer: false, view: null }],
      ['local project with no window (macOS)', { projectOpen: true, developer: false, view: null }]
    ];
    for (const p of PLATFORMS) {
      for (const [name, opts] of cases) {
        const items = appMenuTemplate(p, opts, actions()).find((m) => m.label === 'View')!.submenu as MenuItemConstructorOptions[];
        for (const id of viewIds) {
          expect(
            items.find((i) => i.id === id),
            `${p} ${name} ${id}`
          ).toMatchObject({ enabled: false, checked: false });
        }
      }
    }
  });

  it('enables View items for live-session guests according to their role (#2889)', () => {
    expect(viewMenuAiAvailable(null)).toBe(true);
    expect(viewMenuAiAvailable(undefined)).toBe(true);
    expect(viewMenuAiAvailable('collaborator')).toBe(true);
    expect(viewMenuAiAvailable('viewer')).toBe(false);
    expect(viewMenuAiAvailable('copy-editor')).toBe(false);
    const openView = { sidebar: true, rightPanel: true, ai: true, mode: 'edit' as const };
    for (const p of PLATFORMS) {
      for (const role of ['viewer', 'copy-editor'] as const) {
        const items = menu(p, 'View', false, actions(), { projectOpen: false, remoteActive: true, guestRole: role, view: openView })!;
        expect(
          items.find((i) => i.id === 'view-sidebar'),
          `${p} ${role}`
        ).toMatchObject({ enabled: true, checked: true });
        expect(
          items.find((i) => i.id === 'view-right-panel'),
          `${p} ${role}`
        ).toMatchObject({ enabled: true, checked: true });
        expect(
          items.find((i) => i.id === 'view-edit'),
          `${p} ${role}`
        ).toMatchObject({ enabled: true, checked: true });
        expect(
          items.find((i) => i.id === 'view-preview'),
          `${p} ${role}`
        ).toMatchObject({ enabled: true, checked: false });
        // Viewers and copy editors have no AI view, so AI Assistant is disabled and unchecked.
        expect(
          items.find((i) => i.id === 'view-ai'),
          `${p} ${role}`
        ).toMatchObject({ enabled: false, checked: false });
      }
      const collab = menu(p, 'View', false, actions(), {
        projectOpen: false,
        remoteActive: true,
        guestRole: 'collaborator',
        view: openView
      })!;
      expect(
        collab.find((i) => i.id === 'view-ai'),
        `${p} collaborator`
      ).toMatchObject({ enabled: true, checked: true });
    }
  });
});

describe('the menu while a dialog is open (#4119)', () => {
  /** Every item of every menu, flattened. */
  const all = (p: NodeJS.Platform, opts: Partial<AppMenuOptions>) =>
    appMenuTemplate(p, { projectOpen: true, developer: false, ...opts }, actions()).flatMap((m) =>
      Array.isArray(m.submenu) ? m.submenu : []
    );
  it('offers Version History… and Save Version… in File, unavailable rather than hidden without a project (#4217)', () => {
    for (const p of PLATFORMS) {
      const a = actions();
      const file = (options: Partial<AppMenuOptions>) =>
        appMenuTemplate(p, { projectOpen: true, developer: false, ...options }, a).find((m) => m.label === 'File')!
          .submenu as MenuItemConstructorOptions[];
      for (const [id, label] of [
        ['version-history', 'Version History…'],
        ['save-version', 'Save Version…']
      ]) {
        const item = file({}).find((i) => i.id === id);
        expect(item, p).toMatchObject({ label, enabled: true });
        click(item);
        expect(a.command).toHaveBeenLastCalledWith(id);
        expect(file({ projectOpen: false }).find((i) => i.id === id)?.visible, p).not.toBe(false);
        // Shown but unavailable with no project, and in another computer's live session, whose versions are the host's.
        for (const options of [{ projectOpen: false }, { remoteActive: true }, { dialogOpen: true }])
          expect(
            file(options).find((i) => i.id === id),
            `${p} ${JSON.stringify(options)}`
          ).toMatchObject({ label, enabled: false });
      }
    }
  });

  const byId = (items: MenuItemConstructorOptions[], id: string) => items.find((i) => i.id === id);
  const COMMANDS = [
    'new-project',
    'browse-themes',
    'start-from-wordpress',
    'start-from-website-folder',
    'open-project',
    'open-project-folder',
    'open-recent',
    'join-live',
    'publish',
    'publish-changes',
    'export',
    'import',
    'duplicate-project',
    'version-history',
    'save-version',
    'close-project',
    'settings',
    'keyboard-shortcuts',
    'studio-help'
  ];
  const VIEW_ITEMS = [
    'view-command-menu',
    'view-sidebar',
    'view-right-panel',
    'view-ai',
    'view-edit',
    'view-preview',
    'view-open-in-browser',
    'view-zoom-in',
    'view-zoom-out',
    'view-zoom-fit',
    'view-zoom-100',
    'view-size-narrower',
    'view-size-wider',
    'edit-find-replace'
  ];
  const shown = { sidebar: true, rightPanel: false, ai: true, mode: 'edit' as const };

  it('offers none of the commands Welcome or the editor would drop, nor the View menu’s, keeping their check marks', () => {
    for (const p of PLATFORMS) {
      for (const projectOpen of [true, false]) {
        const where = `${p} ${projectOpen ? 'editor' : 'Welcome'}`;
        const view = projectOpen ? shown : null;
        const free = all(p, { projectOpen, view });
        const covered = all(p, { projectOpen, view, dialogOpen: true });
        for (const id of COMMANDS) {
          // macOS's Open Project… takes a folder too, so it has no Open Project Folder….
          if (id === 'open-project-folder' && p === 'darwin') {
            expect(byId(covered, id), where).toBeUndefined();
            continue;
          }
          expect(byId(covered, id)?.enabled, `${where} ${id} under a dialog`).toBe(false);
        }
        // With no dialog, as before: starting or choosing a project, joining and Settings always; the rest with a project.
        for (const id of ['new-project', 'browse-themes', 'open-project', 'join-live', 'settings', 'keyboard-shortcuts', 'studio-help'])
          expect(byId(free, id)?.enabled, `${where} ${id}`).toBe(true);
        for (const id of [
          'publish',
          'publish-changes',
          'export',
          'import',
          'duplicate-project',
          'version-history',
          'save-version',
          'close-project'
        ])
          expect(byId(free, id)?.enabled, `${where} ${id}`).toBe(projectOpen);
        for (const id of VIEW_ITEMS) expect(byId(covered, id)?.enabled, `${where} ${id} under a dialog`).toBe(false);
        // The editor's panels and mode still show as they are.
        expect(byId(covered, 'view-sidebar')?.checked, where).toBe(projectOpen);
        expect(byId(covered, 'view-ai')?.checked, where).toBe(projectOpen);
        expect(byId(covered, 'view-edit')?.checked, where).toBe(projectOpen);
        if (projectOpen) for (const id of VIEW_ITEMS) expect(byId(free, id)?.enabled, `${where} ${id}`).toBe(true);
        // Leaving stays (it settles what the dialog holds), and so do Undo and Redo, which a dialog's fields use, and Help.
        const leave = covered.filter((i) => i.role === 'close' || i.role === 'quit');
        expect(leave.length, where).toBeGreaterThan(0);
        for (const i of leave) expect(i.enabled, `${where} ${i.role}`).not.toBe(false);
        for (const id of ['edit-undo', 'edit-redo', 'report-problem', 'show-log']) {
          expect(byId(covered, id), `${where} ${id}`).toBeDefined();
          expect(byId(covered, id)?.enabled, `${where} ${id}`).not.toBe(false);
        }
      }
    }
  });

  it('gives the main process’s in-place update the same File commands as the template, in every state', () => {
    for (const p of PLATFORMS)
      for (const projectOpen of [true, false])
        for (const remoteActive of [true, false])
          for (const dialogOpen of [true, false]) {
            const offered = menuCommandsOffered({ projectOpen, remoteActive, dialogOpen });
            expect(Object.keys(offered).sort()).toEqual([...COMMANDS].sort());
            const items = all(p, { projectOpen, remoteActive, dialogOpen });
            for (const [id, enabled] of Object.entries(offered)) {
              const item = byId(items, id);
              if (!item) {
                expect(`${p} ${id}`).toBe('darwin open-project-folder');
                continue;
              }
              expect(item.enabled, `${p} ${id} open=${projectOpen} remote=${remoteActive} dialog=${dialogOpen}`).toBe(enabled);
            }
          }
  });

  it('gives the main process’s in-place update the same View items as the template, in every state', () => {
    const views = [
      null,
      shown,
      { ...shown, mode: 'other' as const },
      { sidebar: false, rightPanel: true, ai: false, mode: 'preview' as const },
      { ...shown, findBlocked: true }
    ];
    for (const p of PLATFORMS)
      for (const view of views)
        for (const guestRole of [null, 'viewer', 'collaborator'] as const)
          for (const aiFeatures of [true, false])
            for (const [dialogOpen, commandMenuOpen] of [
              [true, false],
              [true, true],
              [false, false]
            ]) {
              const states = viewMenuItems(view, { aiFeatures, guestRole, dialogOpen, commandMenuOpen });
              const items = all(p, { view, guestRole, aiFeatures, dialogOpen, commandMenuOpen });
              const where = `${p} ${JSON.stringify({ view, guestRole, aiFeatures, dialogOpen, commandMenuOpen })}`;
              for (const [id, { enabled, checked }] of Object.entries(states)) {
                const item = byId(items, id);
                if (!item) {
                  // AI Assistant is left out altogether while AI features are off (#3385).
                  expect(`${id} ${aiFeatures}`, where).toBe('view-ai false');
                  continue;
                }
                expect(item.enabled, `${where} ${id}`).toBe(enabled);
                if (item.type === 'checkbox') expect(item.checked, `${where} ${id}`).toBe(checked);
                // Under a dialog nothing is offered but Command Menu over the Command menu alone, which closes it (#4195).
                if (dialogOpen) expect(enabled, `${where} ${id}`).toBe(id === 'view-command-menu' && commandMenuOpen && view !== null);
              }
            }
  });
});
