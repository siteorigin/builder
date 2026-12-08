/**
 * Issue #4636 in a real browser: Select mode in Assets acts on several images at once. Space on an image starts it,
 * with a Select all checkbox (mixed while some are selected, off above 100 images shown), an "X of Y selected" count
 * and a cap of 100. Convert… converts the images that can be, one after another, says how many it skips, drops each
 * one converted from the selection, stops at the first refusal and stops quietly when the project changes. Remove takes
 * out the selected images nothing uses in one step, keeping the ones in use. The real panel and store run in Chromium;
 * what Assets sends to main is recorded and answered as main would.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, ProjectState } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://asset-batch.test';
const DEV = 'http://preview.asset-batch.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const CSS = ['styles/tokens.css', 'styles/reset.css', 'styles/primitives.css', 'styles/layout.css', 'panels/AssetsPanel.css']
  .map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
  .join('\n');
const THEME = JSON.stringify(findTheme(createStarterState('business', 'Batch', false).site.themeId)).replace(/</g, '\\u003c');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { AssetsPanel } from ${src('renderer/src/panels/AssetsPanel')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  "import { applyOperations } from '@pipeline/apply';",
  "import { registerPacks } from '@catalogue/index';",
  'registerPacks([window.__theme]);',
  'let revision = 1;',
  'window.usage = {};',
  "window.opening = 'w';",
  "const snapshot = (state) => ({ workspaceKey: window.opening, dir: '/project', state, revision, history: { canUndo: false, canRedo: false, entries: [] }, diagnostics: [], recoveryNotes: [], aiBusy: false, assetUsage: window.usage, missingAssets: [], conflicts: [], localState: {}, recentExports: [], runtime: { state: 'ready', url: " +
    JSON.stringify(DEV) +
    ' } });',
  'const set = (state) => flushSync(() => useStore.setState({ screen: "editor", snapshot: snapshot(state), pageId: state.site.homePageId, leftTab: "assets", runtime: { state: "ready", url: ' +
    JSON.stringify(DEV) +
    ' } }));',
  'let root;',
  "window.assets = (state) => { set(state); root = createRoot(document.getElementById('root')); flushSync(() => root.render(h(AssetsPanel, { narrow: false }))); };",
  'window.unmount = () => flushSync(() => root.unmount());',
  // Another project opened in the same window: the same images, another opening.
  "window.reopen = () => { window.opening = 'w2'; set(useStore.getState().snapshot.state); };",
  'window.sent = [];',
  // Each conversion asked for, waiting for the test to answer it.
  'window.converts = [];',
  'window.answer = (reply) => window.converts.find((c) => !c.done).reply(reply);',
  'window.overrides = {',
  "  'project.apply': async (batch) => {",
  '    window.sent.push(batch);',
  '    const snap = useStore.getState().snapshot;',
  '    const next = applyOperations(snap.state, batch.operations).state;',
  '    revision++;',
  '    useStore.setState({ snapshot: { ...snapshot(next) } });',
  '    return { ok: true, revision, entryId: "e" + revision, results: batch.operations.map(() => ({})) };',
  '  },',
  "  'project.convertImage': (id, opts) => new Promise((done) => {",
  '    const c = { id, target: opts.target, opening: opts.opening, done: false };',
  '    c.reply = (r) => { c.done = true; done(r); };',
  '    window.converts.push(c);',
  '  })',
  '};',
  'window.toasts = () => useStore.getState().toasts.map((t) => t.text);'
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'on' ? () => {} : window.overrides?.[path] ? window.overrides[path](...args) : Promise.resolve(undefined))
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
        name: 'asset-batch',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The panel did not bundle');
  return chunk.code;
}

type Photo = [name: string, mime: string, ext: string, animated?: boolean];

/** A library of these images, the first the newest. */
function library(photos: Photo[]): ProjectState {
  const state = createStarterState('business', 'Batch', false);
  for (const id of Object.keys(state.assets.assets)) delete state.assets.assets[id];
  photos.forEach(([name, mime, ext, animated], i) => {
    const id = `img-${name.toLowerCase().replace(/\s+/g, '-')}`;
    state.assets.assets[id] = {
      id,
      name,
      file: `static/assets/${id}.${ext}`,
      mime,
      bytes: 2000,
      width: 96,
      height: 72,
      hash: id,
      kind: 'image',
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, photos.length - i)).toISOString(),
      ...(animated ? { animated: true } : {})
    } as AssetRecord;
  });
  return state;
}

/** Two photos that convert, one already AVIF and one drawing that can't be converted. */
const MIXED: Photo[] = [
  ['Kitchen', 'image/png', 'png'],
  ['Lounge', 'image/jpeg', 'jpg'],
  ['Garden', 'image/avif', 'avif'],
  ['Logo', 'image/svg+xml', 'svg']
];

describe.skipIf(!browserInstalled)('Selecting several images in Assets to convert or remove them (#4636)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${DEV}/**`, (route) => route.fulfill({ contentType: 'image/png', body: PNG }));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>@layer tokens, reset, base, primitives, layout, components;\n${CSS}</style><body><aside class="side-panel dock" style="width: 340px; height: 760px; display: flex; flex-direction: column"><div id="dock-panel-inspect" style="display: contents"><div id="root" style="display: contents"></div></div></aside><script>${BRIDGE}window.__theme = ${THEME};</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const open = async (photos: Photo[], usage: Record<string, number> = {}) => {
    await page.evaluate(
      ([s, u]) => {
        const w = globalThis as unknown as { usage: unknown; assets(s: unknown): void };
        w.usage = u;
        w.assets(s);
      },
      [library(photos), usage] as const
    );
    await page.locator('[data-asset]').first().waitFor();
  };
  const count = () => page.locator('.asset-group-foot .asset-choose-sum').textContent();
  const selectAll = () => page.getByRole('checkbox', { name: 'Select all' });
  const pressed = () =>
    page.evaluate<string[]>(
      "[...document.querySelectorAll('[data-asset][aria-pressed=\"true\"]')].map((e) => e.getAttribute('data-asset')).sort()"
    );
  const converts = () => page.evaluate<Array<{ id: string; target: string; opening: string; done: boolean }>>('window.converts');
  const answer = (reply: Record<string, unknown>) =>
    page.evaluate((r) => (globalThis as unknown as { answer(r: unknown): void }).answer(r), reply);
  const toasts = () => page.evaluate<string[]>('window.toasts()');
  const sent = () => page.evaluate<Array<{ operations: EditOperation[] }>>('window.sent');

  it('starts selecting with Space on an image, with a Select all that is mixed while some are selected', async () => {
    await open(MIXED);
    await page.locator('[data-asset="img-lounge"]').focus();
    await page.keyboard.press('Space');
    // Space selects the image rather than opening it.
    await expect.poll(pressed).toEqual(['img-lounge']);
    expect(await page.locator('.asset-detail').count()).toBe(0);
    await expect.poll(count).toBe('1 of 4 selected');
    expect(await selectAll().evaluate((e: unknown) => (e as { indeterminate: boolean }).indeterminate)).toBe(true);
    // Space again, now in Select mode, takes it out again.
    await page.keyboard.press('Space');
    await expect.poll(pressed).toEqual([]);
    await expect.poll(count).toBe('0 of 4 selected');
    expect(await selectAll().evaluate((e: unknown) => (e as { indeterminate: boolean }).indeterminate)).toBe(false);
    await selectAll().check();
    await expect.poll(pressed).toHaveLength(4);
    await expect.poll(count).toBe('4 of 4 selected');
    // Unchecked, it clears them all again.
    await selectAll().uncheck();
    await expect.poll(pressed).toEqual([]);
    await selectAll().check();
    await expect.poll(count).toBe('4 of 4 selected');
    // Only the images shown are selected: a search leaves the others out of the count and of every action.
    await page.getByRole('searchbox', { name: 'Search images' }).fill('kit');
    await expect.poll(count).toBe('1 of 1 selected');
    await page.getByRole('searchbox', { name: 'Search images' }).fill('');
    // Escape leaves Select mode, and focus goes back to the toggle.
    await page.locator('[data-asset="img-kitchen"]').focus();
    await page.keyboard.press('Escape');
    await expect.poll(() => page.locator('.asset-group-foot').count()).toBe(0);
    await expect.poll(() => page.evaluate("document.activeElement?.getAttribute('aria-label')")).toBe('Select images');
    // Enter, outside Select mode, still opens an image.
    await page.locator('[data-asset="img-kitchen"]').focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => page.locator('.asset-detail').count()).toBe(1);
  });

  it('selects up to 100 images, with Select all off while more are shown', async () => {
    const photos: Photo[] = [
      ['Other', 'image/png', 'png'],
      ...Array.from({ length: 100 }, (_, i): Photo => [`Photo ${i + 1}`, 'image/png', 'png'])
    ];
    await open(photos);
    await page.getByRole('button', { name: 'Select images' }).click();
    await expect.poll(count).toBe('0 of 101 selected');
    expect(await selectAll().isDisabled()).toBe(true);
    await page.getByRole('searchbox', { name: 'Search images' }).fill('photo');
    await expect.poll(count).toBe('0 of 100 selected');
    await selectAll().check();
    await expect.poll(count).toBe('100 of 100 selected');
    await page.getByRole('searchbox', { name: 'Search images' }).fill('');
    await expect.poll(count).toBe('100 of 101 selected');
    // The 101st is refused, and says why.
    await page.locator('[data-asset="img-other"]').click();
    await expect.poll(count).toBe('Up to 100 images can be selected at a time.');
    expect(await page.locator('[data-asset="img-other"]').getAttribute('aria-pressed')).toBe('false');
  });

  it('converts the selected images that can be, one after another, and drops each from the selection', async () => {
    await open(MIXED);
    await page.getByRole('button', { name: 'Select images' }).click();
    await selectAll().check();
    await page.getByTestId('asset-batch-convert').click();
    await expect
      .poll(() => page.getByTestId('asset-convert-plan').textContent())
      .toBe('2 images are converted to AVIF. 2 are skipped: 1 is already AVIF, and 1 can’t be converted now.');
    // WebP skips only the drawing.
    await page.getByRole('radio', { name: /WebP/ }).click();
    await expect
      .poll(() => page.getByTestId('asset-convert-plan').textContent())
      .toBe('3 images are converted to WebP. 1 is skipped: 1 can’t be converted now.');
    await page.getByRole('radio', { name: /AVIF/ }).click();
    await page.getByTestId('asset-convert-go').click();
    // One at a time, in the order shown.
    await expect.poll(converts).toEqual([{ id: 'img-kitchen', target: 'image/avif', opening: 'w', done: false }]);
    await expect.poll(() => page.getByTestId('asset-convert-go').textContent()).toContain('Converting 1 of 2…');
    await answer({ ok: true, entryId: 'e1', revision: 2, before: 2000, after: 800 });
    await expect
      .poll(async () => (await converts()).map((c) => [c.id, c.done]))
      .toEqual([
        ['img-kitchen', true],
        ['img-lounge', false]
      ]);
    await expect.poll(() => page.getByTestId('asset-convert-go').textContent()).toContain('Converting 2 of 2…');
    await expect.poll(pressed).toEqual(['img-garden', 'img-logo', 'img-lounge']);
    await answer({ ok: true, entryId: 'e2', revision: 3, before: 2000, after: 1000 });
    await expect.poll(() => page.getByTestId('asset-convert-dialog').count()).toBe(0);
    await expect
      .poll(toasts)
      .toContain('Converted 2 images to AVIF, everywhere they’re used. They’re 2 KB lighter in all. Each can be undone in History.');
    // The images it skipped stay selected.
    await expect.poll(count).toBe('2 of 4 selected');
  });

  it('skips a picture that moves, and plans a selection of one image as it plans several', async () => {
    await open([
      ['Spinner', 'image/png', 'png', true],
      ['Kitchen', 'image/png', 'png']
    ]);
    await page.getByRole('button', { name: 'Select images' }).click();
    await page.locator('[data-asset="img-spinner"]').click();
    await page.getByTestId('asset-batch-convert').click();
    await expect
      .poll(() => page.getByTestId('asset-convert-plan').textContent())
      .toBe(
        'None of the 1 selected image can be converted now: each is already a modern format, moves, has a missing file, or is a kind of file that can’t be.'
      );
    expect(await page.getByTestId('asset-convert-go').isDisabled()).toBe(true);
    await page.getByRole('button', { name: 'Cancel', exact: true }).last().click();
    await page.locator('[data-asset="img-kitchen"]').click();
    await page.getByTestId('asset-batch-convert').click();
    await expect
      .poll(() => page.getByTestId('asset-convert-plan').textContent())
      .toBe('1 image is converted to AVIF. 1 is skipped: 1 can’t be converted now.');
    await page.getByTestId('asset-convert-go').click();
    // Only the still picture is sent, so the one that moves never stops the run.
    await expect.poll(converts).toEqual([{ id: 'img-kitchen', target: 'image/avif', opening: 'w', done: false }]);
    await expect.poll(() => page.getByTestId('asset-convert-progress').textContent()).toBe('Converting 1 of 1…');
    await answer({ ok: true, entryId: 'e1', revision: 2 });
    await expect.poll(toasts).toContain('Converted 1 image to AVIF, everywhere it’s used. Each can be undone in History.');
  });

  it('stops at the first image refused, keeping the ones converted and the rest selected', async () => {
    await open([...MIXED, ['Porch', 'image/png', 'png']]);
    await page.getByRole('button', { name: 'Select images' }).click();
    await selectAll().check();
    await page.getByTestId('asset-batch-convert').click();
    await page.getByTestId('asset-convert-go').click();
    await expect.poll(async () => (await converts()).length).toBe(1);
    await answer({ ok: true, entryId: 'e1', revision: 2 });
    await expect.poll(async () => (await converts()).length).toBe(2);
    await answer({ ok: false, message: 'Lounge would not be any lighter as AVIF.' });
    await expect.poll(toasts).toContain('Converted 1 image to AVIF, then stopped at Lounge: Lounge would not be any lighter as AVIF.');
    await page.waitForTimeout(100);
    // Porch is never asked for.
    expect((await converts()).map((c) => c.id)).toEqual(['img-kitchen', 'img-lounge']);
    await expect.poll(pressed).toEqual(['img-garden', 'img-logo', 'img-lounge', 'img-porch']);
    expect(await page.getByTestId('asset-batch-convert').isDisabled()).toBe(false);
  });

  it('stops quietly when another project opens, or the panel goes, with an image on its way', async () => {
    await open([...MIXED, ['Porch', 'image/png', 'png']]);
    await page.getByRole('button', { name: 'Select images' }).click();
    await selectAll().check();
    await page.getByTestId('asset-batch-convert').click();
    await page.getByTestId('asset-convert-go').click();
    await expect.poll(async () => (await converts()).length).toBe(1);
    await page.evaluate('window.reopen()');
    await answer({ ok: true, entryId: 'e1', revision: 2 });
    await page.waitForTimeout(150);
    expect((await converts()).map((c) => c.id)).toEqual(['img-kitchen']);
    expect(await toasts()).toEqual([]);
    expect(await page.getByTestId('asset-convert-dialog').count()).toBe(0);

    // The panel closing does the same.
    await page.getByRole('button', { name: 'Select images' }).click();
    await selectAll().check();
    await page.getByTestId('asset-batch-convert').click();
    await page.getByTestId('asset-convert-go').click();
    await expect.poll(async () => (await converts()).length).toBe(2);
    await page.evaluate('window.unmount()');
    await answer({ ok: true, entryId: 'e2', revision: 3 });
    await page.waitForTimeout(150);
    expect((await converts()).map((c) => c.id)).toEqual(['img-kitchen', 'img-kitchen']);
    expect(await toasts()).toEqual([]);
  });

  it('stops after the image on its way when Stop is pressed', async () => {
    await open([...MIXED, ['Porch', 'image/png', 'png']]);
    await page.getByRole('button', { name: 'Select images' }).click();
    await selectAll().check();
    await page.getByTestId('asset-batch-convert').click();
    await page.getByTestId('asset-convert-go').click();
    await expect.poll(async () => (await converts()).length).toBe(1);
    await page.getByTestId('asset-convert-stop').click();
    await answer({ ok: true, entryId: 'e1', revision: 2 });
    await expect.poll(() => page.getByTestId('asset-convert-dialog').count()).toBe(0);
    expect((await converts()).map((c) => c.id)).toEqual(['img-kitchen']);
    await expect.poll(toasts).toContain('Converted 1 image to AVIF, everywhere it’s used. Each can be undone in History.');
    await expect.poll(pressed).toEqual(['img-garden', 'img-logo', 'img-lounge', 'img-porch']);
  });

  it('removes the selected images nothing uses in one step, keeping the ones in use', async () => {
    await open(MIXED, { 'img-lounge': 2 });
    await page.getByRole('button', { name: 'Select images' }).click();
    await page.locator('[data-asset="img-kitchen"]').click();
    await page.locator('[data-asset="img-lounge"]').click();
    await page.locator('[data-asset="img-logo"]').click();
    await expect.poll(() => page.locator('.asset-select-note').textContent()).toBe('1 selected image is in use, so Remove keeps it.');
    await page.getByTestId('asset-batch-remove').click();
    await expect.poll(async () => (await sent()).length).toBe(1);
    expect((await sent())[0].operations).toEqual([
      { type: 'asset.remove', assetId: 'img-kitchen' },
      { type: 'asset.remove', assetId: 'img-logo' }
    ]);
    await expect.poll(toasts).toContain('Removed 2 images. Kept 1 selected image that is in use.');
    await expect.poll(count).toBe('1 of 2 selected');
    // Only images in use are left selected: Remove has nothing to do.
    expect(await page.getByTestId('asset-batch-remove').isDisabled()).toBe(true);
  });
});
