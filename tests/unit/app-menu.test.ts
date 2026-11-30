import { describe, expect, it, vi } from 'vitest';
import type { MenuItemConstructorOptions } from 'electron';
import { appMenuTemplate, offersDeveloperItems, type AppMenuActions } from '../../src/main/app-menu';

const PLATFORMS = ['darwin', 'win32', 'linux'] as const;
type Mock = ReturnType<typeof vi.fn>;
const actions = (): AppMenuActions & { command: Mock; openLink: Mock; about: Mock; copyBuildDetails: Mock; showLog: Mock } =>
  ({ command: vi.fn(), history: () => () => undefined, pastePlain: () => undefined, openLink: vi.fn(), about: vi.fn(), copyBuildDetails: vi.fn(), showLog: vi.fn(), openNotices: vi.fn() }) as never;
const menu = (p: NodeJS.Platform, label: string, developer = false, a = actions()) =>
  appMenuTemplate(p, { projectOpen: true, developer }, a).find((m) => m.label === label)?.submenu as MenuItemConstructorOptions[] | undefined;
const click = (item: MenuItemConstructorOptions | undefined) => (item!.click as () => void)();

describe('the application menu (#810)', () => {
  it('offers Settings… on Cmd/Ctrl+, in the app menu on macOS and the File menu elsewhere, sending the settings command', () => {
    for (const p of PLATFORMS) {
      const a = actions();
      const where = p === 'darwin' ? 'SiteOrigin Builder' : 'File';
      const item = menu(p, where, false, a)?.find((i) => i.label === 'Settings…');
      expect(item?.accelerator, p).toBe('CmdOrCtrl+,');
      click(item);
      expect(a.command).toHaveBeenCalledWith('settings');
      // Only one Settings… per platform.
      const all = appMenuTemplate(p, { projectOpen: false, developer: false }, a).flatMap((m) => (Array.isArray(m.submenu) ? m.submenu : [])).filter((i) => i.label === 'Settings…');
      expect(all, p).toHaveLength(1);
    }
    // macOS keeps its own app menu items around Settings….
    expect(menu('darwin', 'SiteOrigin Builder')!.map((i) => i.role ?? i.label ?? i.type)).toEqual(['about', 'separator', 'Settings…', 'separator', 'services', 'separator', 'hide', 'hideOthers', 'unhide', 'separator', 'quit']);
    expect(appMenuTemplate('win32', { projectOpen: true, developer: false }, actions()).some((m) => m.label === 'SiteOrigin Builder')).toBe(false);
  });

  it('has a Help menu on every platform that links to the website, and About with the version off macOS', () => {
    for (const p of PLATFORMS) {
      const a = actions();
      const help = menu(p, 'Help', false, a)!;
      expect(help, p).toBeDefined();
      click(help.find((i) => i.label === 'SiteOrigin Website'));
      expect(a.openLink).toHaveBeenCalledWith('https://siteorigin.com');
      const about = help.find((i) => i.label === 'About SiteOrigin Builder');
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
      const after = p === 'darwin' ? [] : ['separator', 'About SiteOrigin Builder'];
      expect(labels, p).toEqual(['SiteOrigin Website', 'separator', 'Report a Problem…', 'Copy Build Details', 'Show Log File', 'separator', 'Third-Party Notices', ...after]);
      // The report opens the repository's new-issue form in the browser, with nothing filled in or sent for the person.
      click(help.find((i) => i.label === 'Report a Problem…'));
      expect(a.openLink).toHaveBeenCalledWith('https://github.com/siteorigin/builder/issues/new');
      click(help.find((i) => i.label === 'Copy Build Details'));
      expect(a.copyBuildDetails).toHaveBeenCalledOnce();
      click(help.find((i) => i.label === 'Show Log File'));
      expect(a.showLog).toHaveBeenCalledOnce();
    }
  });

  it('offers Duplicate Project… in File while a project is open, sending the duplicate-project command (#2133)', () => {
    for (const p of PLATFORMS) {
      const a = actions();
      const file = menu(p, 'File', false, a)!;
      const ids = file.map((i) => i.id).filter(Boolean);
      expect(ids.indexOf('duplicate-project'), p).toBe(ids.indexOf('export') + 1);
      const item = file.find((i) => i.id === 'duplicate-project');
      expect(item, p).toMatchObject({ label: 'Duplicate Project…', enabled: true });
      click(item);
      expect(a.command).toHaveBeenCalledWith('duplicate-project');
      const closed = (appMenuTemplate(p, { projectOpen: false, developer: false }, a).find((m) => m.label === 'File')!.submenu as MenuItemConstructorOptions[]).find((i) => i.id === 'duplicate-project');
      expect(closed?.enabled, p).toBe(false);
    }
  });

  it('offers Reload and the developer tools only to developers', () => {
    const dev = ['reload', 'forceReload', 'toggleDevTools'];
    for (const p of PLATFORMS) {
      const roles = (developer: boolean) => menu(p, 'View', developer)!.map((i) => i.role).filter(Boolean);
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
    for (const p of ['win32', 'linux'] as const) expect(menu(p, 'Edit')?.some((i) => i.id === 'edit-paste-plain' || i.role === 'pasteAndMatchStyle'), p).toBe(false);
  });
});
