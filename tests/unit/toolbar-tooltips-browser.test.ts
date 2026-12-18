/**
 * The toolbar's controls are named by the app's tooltip (#2961), not a native `title` (#2967): the shortcut as keycaps
 * where the action has one, a name that follows what the control would do now (Undo Delete section, the AI's run), and
 * a reason on a control that cannot be used, such as Undo with nothing to undo. The real toolbar and store run in a
 * real browser.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { hoverTip } from './app-tip';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://toolbar-tooltips.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Toolbar } from ${renderer('panels/Toolbar')};`,
  `import { setState, useStore } from ${renderer('store')};`,
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', leftTab: 'layers', pageId: state.site.homePageId, snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], history: { canUndo: false, canRedo: false } }, selection: null }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Toolbar)));",
  'window.__store = useStore;',
  // As the editor's own panels change it, so the panel before the SEO view is remembered.
  'window.storeSet = (patch) => flushSync(() => setState(patch));',
  'window.set = (patch) => flushSync(() => useStore.setState(patch));',
  'window.current = () => useStore.getState().snapshot;'
].join('\n');

/** The preload bridge: every call answers nothing, and is recorded. */
const BRIDGE = `
  window.calls = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (window.calls.push([path, ...args]), any(''))
  });
  window.builder = any('');
`;

async function bundle(): Promise<string> {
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
        name: 'toolbar-tooltips',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The toolbar did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('Toolbar tooltips (#2967)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Test Studio', false);
  const project = JSON.stringify(state).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  const open = async (width: number) => {
    page = await (await browser.newContext({ viewport: { width, height: 800 } })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('.toolbar-page').waitFor();
  };
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const set = (patch: Record<string, unknown>) =>
    page.evaluate((p) => (globalThis as unknown as { set: (p: unknown) => void }).set(p), patch);
  const history = (h: Record<string, unknown>) =>
    page.evaluate(
      (h) =>
        (globalThis as unknown as { set: (p: unknown) => void; current: () => Record<string, unknown> }).set({
          snapshot: { ...(globalThis as unknown as { current: () => Record<string, unknown> }).current(), history: h }
        }),
      h
    );
  const toolbar = () => page.locator('.toolbar');

  it('shows Undo and Redo with their keys, follows what they would do, and says why they are unavailable', async () => {
    await open(1440);
    const undo = toolbar().getByRole('button', { name: 'Undo', exact: true });
    expect(await undo.getAttribute('aria-disabled')).toBe('true');
    expect(await hoverTip(page, undo)).toEqual({ name: 'Undo', keys: ['⌘Z'], state: 'Nothing to undo' });
    expect(await hoverTip(page, toolbar().getByRole('button', { name: 'Redo', exact: true }))).toEqual({
      name: 'Redo',
      keys: ['⇧⌘Z'],
      state: 'Nothing to redo'
    });

    await history({ canUndo: true, canRedo: true, undoLabel: 'Delete section', redoLabel: 'Rename page' });
    const named = toolbar().getByRole('button', { name: 'Undo Delete section' });
    expect(await named.getAttribute('aria-disabled')).toBeNull();
    expect(await hoverTip(page, named)).toEqual({ name: 'Undo Delete section', keys: ['⌘Z'], state: null });
    expect(await hoverTip(page, toolbar().getByRole('button', { name: 'Redo Rename page' }))).toEqual({
      name: 'Redo Rename page',
      keys: ['⇧⌘Z'],
      state: null
    });
  });

  it('has no panel toggle or AI button: the rails name those with their keys (#2966)', async () => {
    await open(1440);
    for (const name of ['Sidebar', 'Right panel', 'AI'])
      expect(await toolbar().getByRole('button', { name, exact: true }).count(), name).toBe(0);
    // A run's state is carried by the right rail's AI button, and the save state in the bar still says it in words.
    await set({ aiOpen: true, runStatus: 'running' });
    expect(await toolbar().getByRole('button', { name: 'AI', exact: true }).count()).toBe(0);
    expect(await toolbar().locator('.ai-run-mark').count()).toBe(0);
  });

  it('names the preview widths, and the two modes with the key that switches to the other (#4198)', async () => {
    await open(1440);
    // A preset's tooltip names its width and what choosing it styles (#4139).
    expect(await hoverTip(page, page.getByRole('radio', { name: 'Tablet' }))).toEqual({
      name: 'Tablet',
      // One press from Desktop: the narrower size's key (#6985).
      keys: ['⇧⌘H'],
      state: '834 px. Choosing it styles tablets only'
    });
    const edit = page.getByRole('radio', { name: 'Edit', exact: true });
    const preview = page.getByRole('radio', { name: 'Preview', exact: true });
    // In Edit, the key goes to Preview, so Preview names it; Edit, already chosen, names none.
    expect(await hoverTip(page, preview)).toEqual({ name: null, keys: ['⇧⌘P'], state: 'Use the site as a visitor would' });
    expect(await preview.getAttribute('aria-keyshortcuts')).toBe('Meta+Shift+P');
    expect(await hoverTip(page, edit)).toEqual({ name: null, keys: [], state: 'Click things on the page to select and change them' });
    expect(await edit.getAttribute('aria-keyshortcuts')).toBeNull();
    await set({ mode: 'preview' });
    expect(await hoverTip(page, edit)).toEqual({
      name: null,
      keys: ['⇧⌘P'],
      state: 'Click things on the page to select and change them'
    });
    expect(await edit.getAttribute('aria-keyshortcuts')).toBe('Meta+Shift+P');
    expect(await preview.getAttribute('aria-keyshortcuts')).toBeNull();
    await set({ mode: 'edit' });
    expect(await hoverTip(page, page.getByLabel('Preview width in pixels'))).toEqual({
      name: 'Preview width, from 240 to 2560 px',
      keys: [],
      state: null
    });
  });

  it('offers Wide desktop before Desktop, Tablet and Phone, styling Wide alone (#4730, #5384)', async () => {
    await open(1440);
    const group = page.getByRole('radiogroup', { name: 'Preview width', exact: true });
    expect(
      await page.evaluate(
        `[...document.querySelectorAll('[aria-label="Preview width"] [role="radio"]')].map((el) => el.getAttribute('aria-label'))`
      )
    ).toEqual(['Wide desktop', 'Desktop', 'Tablet', 'Phone']);
    const wide = group.getByRole('radio', { name: 'Wide desktop', exact: true });
    const desktop = group.getByRole('radio', { name: 'Desktop', exact: true });
    // Its glyph is its own, not Desktop's monitor.
    expect(await wide.locator('svg').first().getAttribute('class')).toContain('lucide-wide-monitor');
    // Choosing it styles Wide alone, as Tablet and Phone style theirs.
    expect(await hoverTip(page, wide)).toEqual({
      name: 'Wide desktop',
      keys: ['⇧⌘O'],
      state: '1920 px. Choosing it styles wide screens only'
    });
    // A click shows the canvas at its width and styles Wide alone, from another size styled alone too.
    await set({ viewport: 834, styleScope: 'tablet' });
    await wide.click();
    expect(await page.evaluate(`(({ viewport, styleScope }) => [viewport, styleScope])(window.__store.getState())`)).toEqual([
      1920,
      'wide'
    ]);
    expect([await wide.getAttribute('aria-checked'), await desktop.getAttribute('aria-checked')]).toEqual(['true', 'false']);
    expect(await hoverTip(page, wide)).toEqual({ name: 'Wide desktop', keys: [], state: '1920 px. Style changes go to wide screens only' });
    // Wide alone at its width: Wide desktop is marked narrowed and carries the pencil.
    // Marked as a size tray too, which its look hangs on (#7030).
    expect((await group.getAttribute('class'))?.split(' ')).toEqual(['segmented', 'sizes', 'narrowed']);
    expect([await wide.locator('.narrowed-pencil').count(), await desktop.locator('.narrowed-pencil').count()]).toEqual([2, 0]);
    expect(await hoverTip(page, desktop)).toEqual({ name: 'Desktop', keys: ['⇧⌘H'], state: '1280 px. Choosing it styles all sizes' });
    // Desktop alone at its width: Desktop carries them.
    await set({ viewport: 1280, styleScope: 'desktop' });
    expect([await wide.locator('.narrowed-pencil').count(), await desktop.locator('.narrowed-pencil').count()]).toEqual([0, 2]);
    expect(await hoverTip(page, wide)).toEqual({
      name: 'Wide desktop',
      keys: ['⇧⌘O'],
      state: '1920 px. Choosing it styles wide screens only'
    });
    expect(await hoverTip(page, desktop)).toEqual({ name: 'Desktop', keys: [], state: '1280 px. Style changes go to desktops only' });
    // A pixel past it is no preset: none is chosen, and the width field carries the pencil, with its accent.
    await set({ viewport: 1921 });
    expect(await group.locator('[aria-checked="true"]').count()).toBe(0);
    expect(await page.locator('.width-field.narrowed').count()).toBe(1);
  });

  it('says no size is styled alone while Site styles shows, and says it again with the Inspector back (#5909)', async () => {
    await open(1440);
    const group = page.getByRole('radiogroup', { name: 'Preview width', exact: true });
    const said = page.locator('#preview-styled');
    for (const [name, viewport, styleScope, words] of [
      ['Phone', 390, 'phone', 'phones only'],
      ['Tablet', 834, 'tablet', 'tablets only'],
      ['Wide desktop', 1920, 'wide', 'wide screens only']
    ] as const) {
      const preset = group.getByRole('radio', { name, exact: true });
      const local = { name, keys: [], state: `${viewport} px. Style changes go to ${words}` };
      await set({ viewport, styleScope, dockOpen: true, rightTab: 'inspect' });
      expect(await hoverTip(page, preset)).toEqual(local);
      expect(await said.textContent()).toBe(`Style changes go to ${words}`);
      await set({ rightTab: 'styles' });
      expect(await hoverTip(page, preset)).toEqual({ name, keys: [], state: `${viewport} px. Site styles change every screen size` });
      // A size not shown, too: choosing it changes nothing about where Site styles go.
      expect(await hoverTip(page, group.getByRole('radio', { name: 'Desktop', exact: true }))).toEqual({
        name: 'Desktop',
        // Its key shows only when it is one press from the width (#6985).
        keys: viewport === 834 ? ['⇧⌘O'] : viewport === 1920 ? ['⇧⌘H'] : [],
        state: '1280 px. Site styles change every screen size'
      });
      expect([await said.count(), await group.locator('.narrowed-pencil').count()]).toEqual([0, 0]);
      expect(await group.getAttribute('class')).not.toContain('narrowed');
      // Site styles the panel would open on, with the panel hidden: the canvas's own changes go to that size again.
      await set({ dockOpen: false });
      expect(await hoverTip(page, preset)).toEqual(local);
      await set({ dockOpen: true, rightTab: 'inspect' });
      expect(await group.locator('.narrowed-pencil').count()).toBe(2);
    }
    // A width no preset names marks the width field instead, under the same rule.
    await set({ viewport: 500, styleScope: 'phone' });
    expect(await page.locator('.width-field.narrowed').count()).toBe(1);
    await set({ rightTab: 'styles' });
    expect([await page.locator('.width-field.narrowed').count(), await said.count()]).toEqual([0, 0]);
  });

  it('leaves Escape to the width field: it takes a typed width back instead of closing a hint over it', async () => {
    await open(1440);
    const field = page.getByLabel('Preview width in pixels');
    const before = await field.inputValue();
    // From the keyboard the hint shows with focus; typing ends it, so the next Escape is the field's.
    await page.keyboard.press('Tab');
    await field.focus();
    await page.locator('.tip').waitFor();
    await field.fill('900');
    expect(await page.locator('.tip').count()).toBe(0);
    await page.keyboard.press('Escape');
    await expect.poll(() => field.inputValue()).toBe(before);
  });

  it('says Escape goes back to the page from the SEO view, and from Content with no entry open (#5233)', async () => {
    await open(1440);
    const place = () => toolbar().locator('span.toolbar-page');
    const storeSet = (patch: Record<string, unknown>) =>
      page.evaluate((p) => (globalThis as unknown as { storeSet: (p: unknown) => void }).storeSet(p), patch);
    await storeSet({ leftTab: 'seo' });
    expect((await hoverTip(page, place())).state).toBe('Esc goes back to the page');
    // A blog with one entry.
    await page.evaluate(() => {
      const g = globalThis as unknown as {
        set: (p: unknown) => void;
        current: () => { state: { collections: Record<string, unknown> } } & Record<string, unknown>;
      };
      const snap = g.current();
      const settings = { id: 'posts', name: 'Posts', kind: 'blog' };
      const entries = { en_one: { id: 'en_one', title: 'Opening the kiln', slug: 'opening-the-kiln', body: [] } };
      g.set({ snapshot: { ...snap, state: { ...snap.state, collections: { ...snap.state.collections, posts: { settings, entries } } } } });
    });
    await storeSet({ leftTab: 'posts', contentCollection: 'posts', post: null, postView: 'write' });
    expect((await hoverTip(page, place())).state).toBe('Esc goes back to the page');
    // Nor while a new entry is on its way, which Escape waits for.
    await storeSet({ postOpening: { label: 'New post' } });
    expect((await hoverTip(page, place())).state).toBeNull();
    await storeSet({ postOpening: null });
    // An entry open in the writer is closed by Escape, not left for the page.
    await storeSet({ post: { collectionId: 'posts', entryId: 'en_one' } });
    expect((await hoverTip(page, place())).state).toBeNull();
  });

  it.each([1440, 640])(
    "leaves no native title on a toolbar control at %ipx, and names Zoom's combined menu when the window is narrow",
    async (width) => {
      await open(width);
      expect(await toolbar().locator('[title]').count()).toBe(0);
      if (width < 1000) {
        // A site with one palette has Zoom alone in the bar (#3113).
        expect(await toolbar().locator('.toolbar-more').count()).toBe(0);
        expect(await toolbar().locator('.zoom-btn').count()).toBe(1);
        // With a dark palette too, Zoom's menu takes Preview colors, and its trigger, still saying the scale, names both.
        await page.evaluate(() => {
          const g = globalThis as unknown as { set: (p: unknown) => void; current: () => { state: { tokens: Record<string, unknown> } } };
          const snap = g.current();
          g.set({ snapshot: { ...snap, state: { ...snap.state, tokens: { ...snap.state.tokens, colorSchemeMode: 'toggle' } } } });
        });
        expect(await toolbar().locator('[title]').count()).toBe(0);
        const more = toolbar().getByRole('button', { name: /^Zoom: .*; preview colors: / });
        expect(await more.innerText()).toMatch(/^(\d+%|Fit)/);
        const tip = await hoverTip(page, more);
        expect(tip.name).toBe('Zoom and preview colors');
        expect(tip.state).toMatch(/preview colors: /i);
      }
    }
  );
});
