/**
 * A new project from a theme that isn't installed yet (#4991): projects.create installs the catalogue release first
 * (its `theme` step, with the download's progress), then makes the project from it, as one attempt with one Cancel. The
 * installer here stands in for the app's (index.ts: installInTurn and installCatalogueRelease, tested against a fixture
 * catalogue in install-catalogue.test.ts): it reports each phase, lets a test press Cancel or fail it at any of them,
 * and registers the second theme once it is in place. Then the same flow for a redesigned copy, and an installed
 * theme, which is never downloaded again.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findTheme } from '@catalogue/index';
import type { ThemeInstallProgress, ThemeInstallResult } from '@catalogue/theme-catalogue';
import type { ProgressEvent } from '@shared/api';
import { SECOND_THEME_ID, registerSecondTheme } from './second-theme';
import { restorePacks } from './fixtures/packs';

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd(), getPath: () => tmpdir(), getVersion: () => '0.0.0' },
  BrowserWindow: class {},
  dialog: {},
  shell: {}
}));
vi.mock('../../src/main/settings', () => ({
  addRecent: async () => undefined,
  renameRecent: async () => undefined,
  isTrusted: async () => true,
  trust: async () => undefined,
  loadSettings: async () => ({ settings: { developerMode: false } })
}));
// The website tools stand in for npm and finish at once; the preview starts and does nothing.
vi.mock('../../src/main/runtime/manager', () => ({
  nativeCheckStuck: () => false,
  dependenciesReady: async () => true,
  prepareDependencies: async () => undefined,
  previewOutputReady: async () => {},
  seedUnderWay: () => false,
  starterTools: async () => 'local',
  stageDependencies: () => ({ adopt: async () => undefined, discard: async () => undefined }),
  buildProject: async () => ({ ok: true, logs: [] }),
  DevServer: class {
    status = { state: 'idle' };
    onStatus() {}
    onPublished() {}
    onGone() {}
    notifyRevision() {}
    async start() {}
    async stop() {}
  }
}));

const { Controller } = await import('../../src/main/controller');

type Phase = 'queued' | 'downloading' | 'installing' | 'placed';
const SIZE = 4 * 1024 * 1024;
const RELEASE = { version: '0.1.0', digest: 'b'.repeat(64) };
const INSTALLED: ThemeInstallResult = { ok: true, id: SECOND_THEME_ID, name: 'Modern', version: '0.1.0', replaced: null };

const dirs: string[] = [];
const controllers: InstanceType<typeof Controller>[] = [];

afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  // Only Foundation is installed again: the next test's theme is not.
  await restorePacks();
});

const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-create-catalogue-')));
  dirs.push(d);
  return d;
};

/**
 * A controller whose app installs the second theme from the catalogue, and whose window hears creation progress.
 * `at`: runs at each phase of the install, and at each step of the creation, with Cancel to press.
 */
function setup() {
  const parent = temp();
  const sent: ProgressEvent[] = [];
  const hooks = {
    at: null as null | ((where: Phase | ProgressEvent['step']) => void | Promise<void>),
    /** What the download ends with instead of the release, when set. */
    fail: null as ThemeInstallResult | null
  };
  const asked: Array<{ theme: string; version: string; digest: string; starter: string; variation?: string | null }> = [];
  const win = {
    isDestroyed: () => false,
    webContents: {
      send: (channel: string, p: ProgressEvent) => {
        if (channel !== 'create:progress') return;
        sent.push(p);
        if (p.step !== 'theme') void hooks.at?.(p.step);
      }
    }
  };
  const c = new Controller(() => win as never);
  controllers.push(c);
  const canceled: ThemeInstallResult = { ok: false, canceled: true, message: 'Canceled.' };
  // As the app's does: a cancel before the release is in place removes what was downloaded and answers canceled; once
  // it is in place and registered, it stays.
  c.installCatalogueTheme = async (want, { signal, onProgress }) => {
    asked.push(want);
    const phase = async (p: Pick<ThemeInstallProgress, 'phase' | 'received' | 'total'> | null, at: Phase) => {
      if (p) onProgress(p);
      await hooks.at?.(at);
      return signal.aborted;
    };
    if (await phase({ phase: 'queued', received: 0, total: 0 }, 'queued')) return canceled;
    onProgress({ phase: 'downloading', received: 0, total: SIZE });
    if (await phase({ phase: 'downloading', received: SIZE / 2, total: SIZE }, 'downloading')) return canceled;
    if (hooks.fail) return hooks.fail;
    if (await phase({ phase: 'installing', received: SIZE, total: SIZE }, 'installing')) return canceled;
    await registerSecondTheme();
    await phase(null, 'placed');
    return INSTALLED;
  };
  const opts = (over: Record<string, unknown> = {}) => ({
    name: 'Meadow Studio',
    parentDir: parent,
    starter: 'business',
    sampleImages: false,
    themeId: SECOND_THEME_ID,
    install: RELEASE,
    attempt: 'a1',
    ...over
  });
  return { c, parent, sent, hooks, asked, opts };
}

const site = (dir: string) => JSON.parse(readFileSync(join(dir, 'siteorigin', 'site.json'), 'utf8'));

describe('a new project from a catalogue theme (#4991)', () => {
  it('installs the theme, then makes the project from the chosen kit and style, with the download’s progress first', async () => {
    const { c, parent, sent, asked, opts } = setup();
    expect(findTheme(SECOND_THEME_ID)).toBeUndefined();
    const variation = findTheme('foundation')!.styleVariations?.[0]?.id ?? null;
    // A field the request has no use for names no other theme to download.
    const install = { ...RELEASE, theme: 'foundation' };
    expect(await c.create(opts({ variation, install }))).toEqual({ ok: true, workspaceKey: expect.any(String) });
    // The release asked for, with the kit and style, which the app checks the release offers before downloading.
    expect(asked).toEqual([{ theme: SECOND_THEME_ID, ...RELEASE, starter: 'business', variation }]);
    const dir = join(parent, 'meadow-studio');
    expect(c.session!.dir).toBe(dir);
    expect(site(dir).themeId).toBe(SECOND_THEME_ID);
    expect(JSON.parse(readFileSync(join(dir, 'siteorigin', 'theme-lock.json'), 'utf8')).theme).toEqual({
      id: SECOND_THEME_ID,
      version: '0.1.0'
    });
    expect(variation).toBeTruthy();
    expect(c.session!.state.tokens.variation?.id).toBe(variation);
    // One attempt: the theme's step, its bytes as they arrive, then the project's own steps, every one named for it.
    const steps = sent.map((p) => p.step);
    expect(steps.slice(0, steps.indexOf('files'))).toEqual(['theme', 'theme', 'theme', 'theme', 'theme']);
    expect(steps).toContain('preview');
    expect(sent.every((p) => p.attempt === 'a1')).toBe(true);
    const theme = sent.filter((p) => p.step === 'theme');
    expect(theme.map((p) => p.download?.phase)).toEqual(['queued', 'queued', 'downloading', 'downloading', 'installing']);
    expect(theme[3]).toMatchObject({ detail: 'Downloaded 2.0 MB of 4.0 MB', download: { received: SIZE / 2, total: SIZE } });
    expect(theme[4].detail).toBe('Checking the theme and installing it');
  });

  for (const at of ['queued', 'downloading', 'installing'] as const)
    it(`leaves no project and no theme when canceled while the theme is ${at}`, async () => {
      const { c, parent, hooks, opts } = setup();
      hooks.at = (where) => void (where === at && c.cancelCreate());
      expect(await c.create(opts())).toEqual({ ok: false, message: 'Canceled.' });
      expect(readdirSync(parent)).toEqual([]);
      expect(findTheme(SECOND_THEME_ID)).toBeUndefined();
      expect(c.session).toBeNull();
    });

  for (const at of ['placed', 'files'] as const)
    it(`keeps the theme that finished installing, and makes no project, when canceled ${at === 'placed' ? 'as it goes in place' : 'while the project’s files are written'}`, async () => {
      const { c, parent, hooks, opts, sent } = setup();
      hooks.at = (where) => void (where === at && c.cancelCreate());
      expect(await c.create(opts())).toEqual({ ok: false, message: 'Canceled. The Modern theme stays installed.' });
      expect(readdirSync(parent)).toEqual([]);
      expect(findTheme(SECOND_THEME_ID)).toBeDefined();
      expect(c.session).toBeNull();
      // Canceled as the theme went in place: the project's own steps never began.
      if (at === 'placed') expect(sent.every((p) => p.step === 'theme')).toBe(true);
      // Made again, it is not downloaded again: the theme is installed.
      hooks.at = null;
      const again = setup();
      const before = again.asked.length;
      expect(await again.c.create(again.opts())).toEqual({ ok: true, workspaceKey: expect.any(String) });
      expect(again.asked.length).toBe(before);
      expect(again.sent.some((p) => p.step === 'theme')).toBe(false);
    });

  it('answers a cancel at once while the theme waits for the open project’s writes, and its turn then does nothing', async () => {
    const { c, opts } = setup();
    expect(await c.create(opts({ themeId: 'foundation', install: undefined }))).toMatchObject({ ok: true });
    const session = c.session!;
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => (finish = resolve));
    // A long write of the open project under way, which the swap of the theme waits for.
    const writing = session.exclusive(() => gate);
    const abort = new AbortController();
    let swapped = 0;
    const waiting = c.whileProjectQuiet(async () => void swapped++, abort.signal);
    const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
    // Queued behind the write by now.
    await tick();
    abort.abort();
    await expect(waiting).rejects.toThrow('Canceled');
    // Not called off, the next one waits its turn behind the same write, then runs; the one called off never does.
    const next = c.whileProjectQuiet(async () => ++swapped, new AbortController().signal);
    await tick();
    expect(swapped).toBe(0);
    finish();
    await writing;
    expect(await next).toBe(1);
    expect(swapped).toBe(1);
  });

  it('answers a cancel at once while the theme waits for a project still closing', async () => {
    const { c, opts } = setup();
    expect(await c.create(opts({ themeId: 'foundation', install: undefined }))).toMatchObject({ ok: true });
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => (finish = resolve));
    // The project is closing behind a long write, whose end the swap waits for.
    void c.session!.exclusive(() => gate);
    const closing = c.close();
    const abort = new AbortController();
    let swapped = 0;
    let settled = false;
    const waiting = c.whileProjectQuiet(async () => void swapped++, abort.signal).finally(() => (settled = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    abort.abort();
    await expect(waiting).rejects.toThrow('Canceled');
    finish();
    await closing;
    expect(swapped).toBe(0);
  });

  it('says why a failed download made nothing, and leaves nothing behind', async () => {
    const { c, parent, hooks, opts } = setup();
    hooks.fail = { ok: false, reason: 'download', message: 'The theme could not be downloaded. The server could not be reached.' };
    expect(await c.create(opts())).toEqual({ ok: false, message: 'The theme could not be downloaded. The server could not be reached.' });
    expect(readdirSync(parent)).toEqual([]);
    expect(findTheme(SECOND_THEME_ID)).toBeUndefined();
    // A theme the open project holds is refused the same way.
    hooks.fail = { ok: false, reason: 'in-use', message: 'The open project uses this theme. Open another project first, then install it.' };
    expect(await c.create(opts())).toMatchObject({ ok: false, message: /open project uses this theme/ });
    expect(readdirSync(parent)).toEqual([]);
  });

  it('downloads nothing for a theme that is installed, at any version, and needs no installer for it', async () => {
    const { c, parent, asked, sent, opts } = setup();
    await registerSecondTheme();
    c.installCatalogueTheme = null;
    expect(await c.create(opts({ install: { version: '9.9.9', digest: 'c'.repeat(64) } }))).toEqual({
      ok: true,
      workspaceKey: expect.any(String)
    });
    expect(asked).toEqual([]);
    expect(sent.some((p) => p.step === 'theme')).toBe(false);
    expect(site(join(parent, 'meadow-studio')).themeId).toBe(SECOND_THEME_ID);
  });

  it('downloads nothing until the destination is known to be good and the open project may be left', async () => {
    const { c, parent, asked, opts } = setup();
    expect(await c.create(opts({ starter: 'business', install: undefined, themeId: 'foundation' }))).toMatchObject({ ok: true });
    // Keep editing: the open project stays, and nothing is downloaded.
    c.beforeLeave = async () => false;
    expect(await c.create(opts({ name: 'Second' }))).toEqual({ ok: false });
    // A folder that is taken is said before anything is downloaded, too.
    c.beforeLeave = null;
    expect(await c.create(opts())).toMatchObject({ ok: false, message: /already exists and is not empty/ });
    expect(asked).toEqual([]);
    expect(readdirSync(parent)).toEqual(['meadow-studio']);
  });

  it('refuses a theme it can’t download here, and a starter the installed release turns out not to have', async () => {
    const { c, parent, opts } = setup();
    const installer = c.installCatalogueTheme;
    c.installCatalogueTheme = null;
    expect(await c.create(opts())).toEqual({ ok: false, message: 'Themes can’t be downloaded here. Choose an installed theme.' });
    c.installCatalogueTheme = installer;
    expect(await c.create(opts({ starter: 'no-such-kit' }))).toEqual({
      ok: false,
      message: 'The Modern theme has no starting point "no-such-kit". Choose another.'
    });
    expect(readdirSync(parent)).toEqual([]);
  });

  it('refuses a style the installed release turns out not to have, before writing anything, for an installed theme too', async () => {
    const { c, parent, sent, opts } = setup();
    expect(await c.create(opts({ variation: 'no-such-style' }))).toEqual({
      ok: false,
      message: 'The Modern theme has no style "no-such-style". Choose another.'
    });
    expect(findTheme(SECOND_THEME_ID)).toBeDefined();
    expect(await c.create(opts({ variation: 'no-such-style', themeId: 'foundation', install: undefined }))).toMatchObject({
      ok: false,
      message: /theme has no style "no-such-style"\. Choose another\.$/
    });
    expect(readdirSync(parent)).toEqual([]);
    expect(sent.some((p) => p.step === 'files')).toBe(false);
    // No style at all is the theme's own look, as before.
    expect(await c.create(opts({ variation: '', themeId: 'foundation', install: undefined }))).toMatchObject({ ok: true });
  });

  it('makes nothing when a project was closed while its theme downloaded, and leaves the one opened since open', async () => {
    const { c, parent, asked, hooks, opts } = setup();
    expect(await c.create(opts({ themeId: 'foundation', install: undefined }))).toMatchObject({ ok: true });
    const first = c.session!.dir;
    // Closed and opened again while the theme downloads, as a window closed and reopened on macOS can.
    hooks.at = async (where) => {
      if (where !== 'downloading') return;
      await c.close();
      expect(await c.open(first)).toEqual({ ok: true });
    };
    expect(await c.create(opts({ name: 'Second Studio' }))).toEqual({
      ok: false,
      message: 'A project was opened or closed while the Modern theme downloaded, so nothing was made.'
    });
    expect(asked).toHaveLength(1);
    expect(c.session!.dir).toBe(first);
    expect(readdirSync(parent)).toEqual(['meadow-studio']);
    expect(findTheme(SECOND_THEME_ID)).toBeDefined();
  });

  it('makes nothing when a project was opened from Welcome while its theme downloaded, and leaves that one open', async () => {
    const { c, parent, hooks, opts } = setup();
    expect(await c.create(opts({ themeId: 'foundation', install: undefined }))).toMatchObject({ ok: true });
    const first = c.session!.dir;
    await c.close();
    // Created from Welcome; a project opened meanwhile closes nothing, so only the open project says it.
    hooks.at = async (where) => {
      if (where === 'downloading') expect(await c.open(first)).toEqual({ ok: true });
    };
    expect(await c.create(opts({ name: 'Second Studio' }))).toEqual({
      ok: false,
      message: 'A project was opened or closed while the Modern theme downloaded, so nothing was made.'
    });
    expect(c.session!.dir).toBe(first);
    expect(readdirSync(parent)).toEqual(['meadow-studio']);
  });
});

describe('a redesigned copy from a catalogue theme (#4991)', () => {
  it('installs the theme, then makes the copy from the project as it was when Create was pressed', async () => {
    const { c, parent, asked, opts } = setup();
    expect(await c.create(opts({ name: 'Meadow Studio', themeId: 'foundation', install: undefined }))).toMatchObject({ ok: true });
    const from = c.session!;
    // What was being typed is saved as Create is pressed, and the copy has it.
    c.beforeLeave = async () => {
      from.state = { ...from.state, site: { ...from.state.site, description: 'Hand-thrown pottery from the hills.' } };
      return true;
    };
    const r = await c.create(opts({ name: 'Meadow Redesign', redesign: true }));
    expect(r).toEqual({ ok: true, workspaceKey: expect.any(String) });
    expect(asked).toHaveLength(1);
    const dir = join(parent, 'meadow-redesign');
    expect(c.session!.dir).toBe(dir);
    expect(site(dir).themeId).toBe(SECOND_THEME_ID);
    // What the site is comes across; the old project stays as it was, on its own theme.
    expect(site(dir).description).toBe('Hand-thrown pottery from the hills.');
    expect(site(from.dir).themeId).toBe('foundation');
    expect(existsSync(join(parent, 'meadow-studio', 'siteorigin.project.json'))).toBe(true);
  });

  it('copies what was saved as Create was pressed for an installed theme too, and nothing once the project was switched away', async () => {
    const { c, parent, opts } = setup();
    expect(await c.create(opts({ name: 'Meadow Studio', themeId: 'foundation', install: undefined }))).toMatchObject({ ok: true });
    const from = c.session!;
    c.beforeLeave = async () => {
      from.state = { ...from.state, site: { ...from.state.site, description: 'Saved as Create was pressed.' } };
      return true;
    };
    const redesign = (name: string) => c.create(opts({ name, redesign: true, themeId: 'foundation', install: undefined }));
    expect(await redesign('Meadow Redesign')).toMatchObject({ ok: true });
    expect(site(join(parent, 'meadow-redesign')).description).toBe('Saved as Create was pressed.');
    // A switch under way as Create is pressed closes the project to redesign before it is read.
    c.beforeLeave = async () => {
      c.beforeLeave = null;
      await c.close();
      return true;
    };
    expect(await redesign('Third Redesign')).toEqual({ ok: false, message: 'The project to redesign was closed, so nothing was made.' });
    expect(existsSync(join(parent, 'third-redesign'))).toBe(false);
  });

  it('makes nothing when the project to redesign changed while its theme downloaded, and makes it at once when asked again', async () => {
    const { c, parent, asked, hooks, opts } = setup();
    expect(await c.create(opts({ name: 'Meadow Studio', themeId: 'foundation', install: undefined }))).toMatchObject({ ok: true });
    const from = c.session!;
    // A change made while the theme downloads (an AI run the switch would stop and roll back).
    hooks.at = (where) => {
      if (where === 'downloading')
        from.state = { ...from.state, site: { ...from.state.site, description: 'Written while the theme downloaded.' } };
    };
    expect(await c.create(opts({ name: 'Meadow Redesign', redesign: true }))).toEqual({
      ok: false,
      message: 'The project to redesign changed while the Modern theme downloaded, so nothing was made. Try again.'
    });
    expect(readdirSync(parent)).toEqual(['meadow-studio']);
    expect(c.session).toBe(from);
    // The theme is installed now: asked again, nothing is downloaded, and the copy is of the project as it is.
    hooks.at = null;
    expect(await c.create(opts({ name: 'Meadow Redesign', redesign: true }))).toMatchObject({ ok: true });
    expect(asked).toHaveLength(1);
    expect(site(join(parent, 'meadow-redesign')).description).toBe('Written while the theme downloaded.');
  });

  it('makes nothing when the project to redesign was closed while its theme downloaded, and keeps the theme', async () => {
    const { c, parent, hooks, opts } = setup();
    expect(await c.create(opts({ themeId: 'foundation', install: undefined }))).toMatchObject({ ok: true });
    hooks.at = async (where) => {
      if (where === 'downloading') await c.close();
    };
    expect(await c.create(opts({ name: 'Meadow Redesign', redesign: true }))).toEqual({
      ok: false,
      message: 'The project to redesign was closed while its new theme was downloaded, so nothing was made.'
    });
    expect(readdirSync(parent)).toEqual(['meadow-studio']);
    expect(findTheme(SECOND_THEME_ID)).toBeDefined();
  });
});
