/**
 * The notice that a newer release of the project's theme exists (#5460), in a real browser beside Project health: it
 * names the release, leads into Project health's release update (#5353), and once dismissed stays away for that
 * release while Project health keeps listing it. A release only the theme catalogue offers is downloaded from the
 * notice first, and Project health opens at it once the project hears of it.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { listThemes, registerPacks, type ThemePack } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import type { ThemeCatalogueView } from '@catalogue/theme-catalogue';
import { themeUpdates, type ThemeUpdates } from '@engine/theme-updates';
import { applyOperations } from '@pipeline/apply';
import type { ProjectState } from '@shared/types';
import { loadPackDir } from '../../src/main/packs/loader';
import { trustPackKeyForTests } from '../../src/main/packs/signing';
import { TEST_KEY_ID, TEST_KEYS, writeSignedRelease } from './fixtures/installed-release';
import { restorePacks } from './fixtures/packs';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://theme-release-notice.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h, Fragment } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  `import { HealthModal } from ${renderer('panels/StatusBar')};`,
  `import { ThemeReleaseNotice } from ${renderer('components/ThemeReleaseNotice')};`,
  `import { useStore } from ${renderer('store')};`,
  'window.__registerPacks = registerPacks;',
  'window.__store = useStore;',
  // The themes as the editor has them registered: the one loaded under each ID, and the releases kept for projects.
  'registerPacks(window.__packs, window.__kept);',
  'const snapshot = { state: window.__project, revision: 1, workspaceKey: "w1", conflicts: [], recentExports: [], savedCopies: [], assetUsage: {}, diagnostics: [], themeUpdates: window.__updates };',
  "flushSync(() => useStore.setState({ screen: 'editor', modal: null, keptSampleContent: [], heldEdits: [], packs: { ready: true, refused: [], userDir: '', devDirs: [] }, snapshot }));",
  'function App() {',
  '  const modal = useStore((s) => s.modal);',
  "  return h(Fragment, null, h(ThemeReleaseNotice), modal?.kind === 'health' ? h(HealthModal) : null);",
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(App)));"
].join('\n');

/**
 * The preload bridge: the theme catalogue as the test sets it, catalogue installs that wait for the test to answer them
 * (each recorded), progress it sends, and nothing from any other call.
 */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  const listeners = new Map();
  window.__emit = (channel, payload) => (listeners.get(channel) || []).forEach((cb) => cb(payload));
  window.__installs = [];
  window.__viewReads = 0;
  const app = {
    themeCatalogue: async () => (window.__viewReads++, window.__view),
    checkThemeCatalogue: async () => window.__view,
    installCatalogueTheme: (request) => new Promise((answer) => window.__installs.push({ request, answer })),
    cancelCatalogueThemeInstall: async () => undefined
  };
  const on = (channel, cb) => {
    listeners.set(channel, [...(listeners.get(channel) || []), cb]);
    return () => listeners.set(channel, (listeners.get(channel) || []).filter((c) => c !== cb));
  };
  const project = new Proxy({}, { get: (_, key) => (key === 'snapshot' ? async () => null : any('project.' + String(key))) });
  window.builder = new Proxy({}, {
    get: (_, key) =>
      key === 'project' ? project : key === 'app' ? new Proxy(app, { get: (t, k) => (k in t ? t[k] : any('app.' + String(k))) }) : key === 'on' ? on : key === 'then' ? undefined : any(String(key))
  });
`;

async function bundle(): Promise<{ script: string; styles: string }> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'theme-release-notice',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The notice did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

/** The theme catalogue, freshly checked, listing `releases` of Studio, the newest first. */
const catalogue = (releases: ThemePack[]): ThemeCatalogueView =>
  ({
    state: 'fresh',
    checkedAt: '2026-12-09T09:05:00Z',
    index: null,
    themes: [
      {
        id: 'studio',
        name: 'Studio',
        description: 'A studio site.',
        author: 'SiteOrigin',
        license: 'GPL-3.0-or-later',
        tags: [],
        releases: releases.map((r) => ({
          version: r.version,
          digest: r.digest!,
          publishedAt: '2026-11-01T00:00:00.000Z',
          size: 3 * 1024 * 1024,
          offers: { siteKits: [], styleVariations: [], fonts: [], covers: [] }
        })),
        installed: { state: 'update-available', version: '1.0.0', source: 'user' }
      }
    ],
    revoked: [],
    featured: [],
    canCheck: false
  }) as unknown as ThemeCatalogueView;

describe.skipIf(!browserInstalled)('the notice of a newer theme release (#5460)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const root = mkdtempSync(join(tmpdir(), 'so-release-notice-'));
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
  /** Studio 1.0.0 and 1.1.0, signed as SiteOrigin's, the themes registered beside them, and a site made with 1.0.0. */
  let older: ThemePack;
  let newer: ThemePack;
  let others: ThemePack[];
  let project: ProjectState;
  /** What Project health offers the site once 1.1.0 is installed beside its own release, and with 1.0.0 alone. */
  let offered: ThemeUpdates;
  let alone: ThemeUpdates;

  beforeAll(async () => {
    const load = async (version: string) => {
      const untrust = trustPackKeyForTests(TEST_KEY_ID, TEST_KEYS.publicKey);
      try {
        const dir = writeSignedRelease(mkdtempSync(join(root, 'r-')), 'studio', version).dir;
        return (await loadPackDir(dir, { dir: join(dir, '..'), source: 'user' }, new Set())).pack;
      } finally {
        untrust();
      }
    };
    [built, browser, older, newer] = await Promise.all([bundle(), chromium.launch({ headless: true }), load('1.0.0'), load('1.1.0')]);
    others = listThemes().filter((p) => p.id !== 'studio');
    try {
      registerPacks([...others, older]);
      project = applyOperations(createStarterState('business', 'Harbour', false), [{ type: 'theme.apply', themeId: 'studio' }]).state;
      alone = themeUpdates(project);
      registerPacks([...others, newer], [older]);
      offered = themeUpdates(project);
    } finally {
      await restorePacks();
    }
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
    await restorePacks();
    rmSync(root, { recursive: true, force: true });
  }, 60_000);
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  /** A new page with the project open, `packs` loaded and `kept` kept, Project health's offer, and `view` from the catalogue. */
  const open = async (packs: ThemePack[], kept: ThemePack[], updates: ThemeUpdates, view: ThemeCatalogueView) => {
    page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(project)}; window.__packs = ${json(packs)}; window.__kept = ${json(kept)}; window.__updates = ${json(updates)}; window.__view = ${json(view)};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
  };

  const notice = () => page.locator('.theme-release-notice');
  const updatesGroup = () => page.locator('[data-group="updates"]');
  /** The page's store, registry and bridge, as the entry and bridge expose them. */
  type Win = {
    __store: { setState(s: object): void; getState(): { modal: object | null; snapshot: { state: ProjectState } & object } };
    __registerPacks(p: unknown[], k: unknown[]): void;
    __installs: Array<{ request: { requestId: string } & object; answer(r: object): void }>;
    __emit(c: string, p: object): void;
    __viewReads: number;
  };
  const setStore = (state: object) => page.evaluate((s) => (globalThis as unknown as Win).__store.setState(s), state);
  const focusInUpdates = () => page.evaluate('!!document.activeElement?.closest(\'[data-group="updates"]\')');
  /** Once the catalogue has been read and the notice has drawn what it says of it. */
  const catalogueRead = async () => {
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as Win).__viewReads)).toBeGreaterThan(0);
    await page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
  };
  /** A later release the catalogue lists, which is nowhere on this computer. */
  const later = () => ({ ...newer, version: '1.2.0', digest: 'f'.repeat(64) });

  it('names a release installed here, follows it into the update, and stays away once dismissed while Project health lists it', async () => {
    expect(project.themeLock.theme.digest).toBe(older.digest);
    expect(offered.release).toMatchObject({ version: '1.1.0', from: '1.0.0' });
    await open([...others, newer], [older], offered, catalogue([newer, older]));
    await notice().waitFor();
    expect(await notice().innerText()).toContain('Studio 1.1.0 is available.');
    expect(await notice().innerText()).toContain('This site uses 1.0.0, and keeps its look until you update it.');
    expect(await notice().innerText()).not.toMatch(/[·•|]/);
    // It says itself, never taking focus from the editor.
    expect(await page.evaluate('document.activeElement === document.body')).toBe(true);

    // Into Project health, at the release's update: what moves is a click away.
    await notice().getByRole('button', { name: 'Review the update' }).click();
    const release = updatesGroup().locator('[data-item="release"]');
    await release.waitFor();
    await expect.poll(focusInUpdates).toBe(true);
    expect(await release.innerText()).toContain('Studio 1.1.0 is available.');
    await release.getByRole('button', { name: 'Update to Studio 1.1.0' }).waitFor();
    await release.getByText('What updating to 1.1.0 changes').click();
    await setStore({ modal: null });

    // Dismissed, it goes, and stays gone once the project is opened again and the catalogue read.
    await notice().getByRole('button', { name: 'Dismiss the notice about Studio 1.1.0' }).click();
    await expect.poll(() => notice().count()).toBe(0);
    await page.reload();
    await catalogueRead();
    expect(await notice().count()).toBe(0);
    // Project health still lists the update.
    await setStore({ modal: { kind: 'health', section: 'updates' } });
    await updatesGroup().locator('[data-item="release"]').waitFor();
  });

  it('downloads a release only the theme catalogue offers beside the project’s own, then opens Project health at it', async () => {
    expect(alone.release).toBeUndefined();
    await open([...others, older], [], alone, catalogue([newer, older]));
    await notice().waitFor();
    expect(await notice().innerText()).toContain('Studio 1.1.0 is available.');
    expect(await notice().innerText()).toContain('It’s a 3.0 MB download from the theme catalog.');
    await notice().getByRole('button', { name: 'Download and review' }).click();
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as Win).__installs.length)).toBe(1);
    const asked = await page.evaluate(() => (globalThis as unknown as Win).__installs[0].request);
    expect(asked).toMatchObject({ theme: 'studio', version: '1.1.0', digest: newer.digest, update: true });
    // Its progress, with Cancel where Download was, and focus still on it.
    await page.evaluate(
      (requestId) =>
        (globalThis as unknown as Win).__emit('packs:installProgress', {
          requestId,
          phase: 'downloading',
          received: 1024 * 1024,
          total: 3 * 1024 * 1024
        }),
      asked.requestId
    );
    await notice()
      .getByText(/^Downloading 1(\.0)? MB of 3(\.0)? MB…$/)
      .waitFor();
    await notice().getByRole('button', { name: 'Cancel' }).waitFor();
    expect(await page.evaluate("document.activeElement?.textContent === 'Cancel'")).toBe(true);
    // In place, the release loaded under the ID and the project's own kept beside it: until the project offers it,
    // the notice waits and Project health stays shut.
    await page.evaluate(
      ({ packs, kept }) => {
        const w = globalThis as unknown as Win;
        w.__registerPacks(packs, kept);
        w.__store.setState({ packs: { ready: true, refused: [], userDir: '', devDirs: [] } });
        w.__installs[0].answer({ ok: true, id: 'studio', name: 'Studio', version: '1.1.0', replaced: '1.0.0' });
      },
      { packs: [...others, newer], kept: [older] }
    );
    await notice().getByText('Getting the update ready…').waitFor();
    expect(await page.evaluate(() => (globalThis as unknown as Win).__store.getState().modal)).toBeNull();
    // The project, as it stands with the release: Project health opens at its update by itself.
    await page.evaluate((updates) => {
      const w = globalThis as unknown as Win;
      w.__store.setState({ snapshot: { ...w.__store.getState().snapshot, revision: 2, themeUpdates: updates } });
    }, offered);
    const release = updatesGroup().locator('[data-item="release"]');
    await release.waitFor();
    await release.getByRole('button', { name: 'Update to Studio 1.1.0' }).waitFor();
    await expect.poll(focusInUpdates).toBe(true);
    // The project is still on the release it adopted until its author takes the update.
    const lock = await page.evaluate(() => (globalThis as unknown as Win).__store.getState().snapshot.state.themeLock.theme);
    expect(lock).toMatchObject({ version: '1.0.0', digest: older.digest });
  });

  it('never opens Project health over another dialog when the download lands', async () => {
    await open([...others, older], [], alone, catalogue([newer, older]));
    await notice().getByRole('button', { name: 'Download and review' }).click();
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as Win).__installs.length)).toBe(1);
    await setStore({ modal: { kind: 'settings', tab: 'themes' } });
    await page.evaluate(
      ({ packs, kept, updates }) => {
        const w = globalThis as unknown as Win;
        w.__registerPacks(packs, kept);
        w.__store.setState({ packs: { ready: true, refused: [], userDir: '', devDirs: [] } });
        w.__store.setState({ snapshot: { ...w.__store.getState().snapshot, revision: 2, themeUpdates: updates } });
        w.__installs[0].answer({ ok: true, id: 'studio', name: 'Studio', version: '1.1.0', replaced: '1.0.0' });
      },
      { packs: [...others, newer], kept: [older], updates: offered }
    );
    // The notice offers the update instead, for when the author is ready.
    await notice().getByRole('button', { name: 'Review the update' }).waitFor();
    expect(await page.evaluate(() => (globalThis as unknown as Win).__store.getState().modal)).toEqual({ kind: 'settings', tab: 'themes' });
  });

  it('keeps a download’s progress on the notice when the catalogue lists a later release meanwhile', async () => {
    await open([...others, older], [], alone, catalogue([newer, older]));
    await notice().getByRole('button', { name: 'Download and review' }).click();
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as Win).__installs.length)).toBe(1);
    await notice().getByRole('button', { name: 'Cancel' }).waitFor();
    await page.evaluate((view) => (globalThis as unknown as Win).__emit('theme-catalog:changed', view), catalogue([later(), newer, older]));
    await notice().getByText('Studio 1.2.0 is available.').waitFor();
    // Still the download under way, named as 1.1.0's, which its Cancel stops: never a Download that would do nothing,
    // nor 1.1.0's progress said as 1.2.0's.
    await notice().getByText('Downloading Studio 1.1.0 first…').waitFor();
    await notice().getByRole('button', { name: 'Cancel the download of Studio 1.1.0' }).waitFor();
    expect(await notice().getByRole('button', { name: 'Download and review' }).count()).toBe(0);
  });

  it('hands Project health’s focus to the downloaded release’s update, never an older one listed meanwhile', async () => {
    // 1.1.0 installed and listed, 1.2.0 in the catalogue: downloaded from Project health, and answered before the project
    // offers it.
    await open([...others, newer], [older], offered, catalogue([later(), newer, older]));
    await setStore({ modal: { kind: 'health', section: 'updates' } });
    await updatesGroup().locator('[data-item="release"]').getByRole('button', { name: 'Update to Studio 1.1.0' }).waitFor();
    const row = updatesGroup().locator('[data-item="catalogue-release"]');
    await row.getByRole('button', { name: 'Download 1.2.0' }).click();
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as Win).__installs.length)).toBe(1);
    await page.evaluate(
      ({ packs, kept }) => {
        const w = globalThis as unknown as Win;
        w.__registerPacks(packs, kept);
        w.__store.setState({ packs: { ready: true, refused: [], userDir: '', devDirs: [] } });
        w.__installs[0].answer({ ok: true, id: 'studio', name: 'Studio', version: '1.2.0', replaced: '1.1.0' });
      },
      { packs: [...others, later()], kept: [older] }
    );
    await expect.poll(() => updatesGroup().locator('[data-item="catalogue-release"]').count()).toBe(0);
    // Not to 1.1.0's update, still listed until the project hears of 1.2.0.
    await page.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
    expect(await page.evaluate("document.activeElement?.textContent?.trim() ?? ''")).not.toBe('Update to Studio 1.1.0');
    const at12 = { ...offered, release: { ...offered.release!, version: '1.2.0', digest: later().digest } };
    await page.evaluate((updates) => {
      const w = globalThis as unknown as Win;
      w.__store.setState({ snapshot: { ...w.__store.getState().snapshot, revision: 2, themeUpdates: updates } });
    }, at12);
    await expect.poll(() => page.evaluate("document.activeElement?.textContent?.trim() ?? ''")).toBe('Update to Studio 1.2.0');
  });

  it('names the installed release before a later one in the catalogue, and Project health lists both', async () => {
    await open([...others, newer], [older], offered, catalogue([later(), newer, older]));
    await notice().waitFor();
    expect(await notice().innerText()).toContain('Studio 1.1.0 is available.');
    await notice().getByRole('button', { name: 'Review the update' }).waitFor();
    await setStore({ modal: { kind: 'health', section: 'updates' } });
    await updatesGroup().locator('[data-item="release"]').waitFor();
    const row = updatesGroup().locator('[data-item="catalogue-release"]');
    expect(await row.innerText()).toContain('Studio 1.2.0 is in the theme catalog.');
    // 1.2.0 downloading from Project health is not the notice's: it still offers 1.1.0's update, not 1.2.0's Cancel.
    await row.getByRole('button', { name: 'Download 1.2.0' }).click();
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as Win).__installs.length)).toBe(1);
    await row.getByRole('button', { name: 'Cancel' }).waitFor();
    await setStore({ modal: null });
    await notice().getByRole('button', { name: 'Review the update' }).waitFor();
    expect(await notice().getByRole('button', { name: 'Cancel' }).count()).toBe(0);
    // Dismissed at 1.1.0, the later release in the catalogue is said, with its download's Cancel.
    await notice().getByRole('button', { name: 'Dismiss the notice about Studio 1.1.0' }).click();
    await notice().getByText('Studio 1.2.0 is available.').waitFor();
    await notice().getByRole('button', { name: 'Cancel' }).waitFor();
  });

  it('lists a release only the catalogue offers in Project health after the notice is dismissed, and says nothing with none newer', async () => {
    await open([...others, older], [], alone, catalogue([newer, older]));
    await notice().getByRole('button', { name: 'Dismiss the notice about Studio 1.1.0' }).click();
    await expect.poll(() => notice().count()).toBe(0);
    await setStore({ modal: { kind: 'health', section: 'updates' } });
    const row = updatesGroup().locator('[data-item="catalogue-release"]');
    await row.waitFor();
    expect(await row.innerText()).toContain('Studio 1.1.0 is in the theme catalog.');
    // Downloaded from here, the release's own update takes the row's place and the focus, however the project hears of
    // it: here the project offers it before the download answers.
    await row.getByRole('button', { name: 'Download 1.1.0' }).click();
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as Win).__installs.length)).toBe(1);
    await page.evaluate(
      ({ packs, kept, updates }) => {
        const w = globalThis as unknown as Win;
        w.__registerPacks(packs, kept);
        w.__store.setState({ packs: { ready: true, refused: [], userDir: '', devDirs: [] } });
        w.__store.setState({ snapshot: { ...w.__store.getState().snapshot, revision: 2, themeUpdates: updates } });
      },
      { packs: [...others, newer], kept: [older], updates: offered }
    );
    await updatesGroup().locator('[data-item="release"]').waitFor();
    await page.evaluate(() =>
      (globalThis as unknown as Win).__installs[0].answer({ ok: true, id: 'studio', name: 'Studio', version: '1.1.0', replaced: '1.0.0' })
    );
    await expect.poll(() => page.evaluate("document.activeElement?.textContent?.trim() ?? ''")).toBe('Update to Studio 1.1.0');
    expect(await updatesGroup().locator('[data-item="catalogue-release"]').count()).toBe(0);
    await page.context().close();

    // Nothing newer anywhere: no notice, and nothing for Project health to list.
    await open([...others, older], [], alone, catalogue([older]));
    await catalogueRead();
    expect(await notice().count()).toBe(0);
    await setStore({ modal: { kind: 'health' } });
    await page.locator('.health-row').first().waitFor();
    expect(await updatesGroup().count()).toBe(0);
  });
});
