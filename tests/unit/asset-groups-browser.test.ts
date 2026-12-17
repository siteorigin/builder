/**
 * Issue #4223 in a real browser: the author's groups of library images in Assets (a Group filter, Select mode with one
 * step to add or take out several images, renaming and removing the group shown) and in Choose image and Choose
 * images (the same Group filter, beside the series, however few images there are). The real panel, pickers and store
 * run in Chromium; what Assets sends to the project is recorded, applied and shown back as main would.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, ListProp, ProjectState } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://asset-groups.test';
const DEV = 'http://preview.asset-groups.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const CSS = [
  'styles/tokens.css',
  'styles/reset.css',
  'styles/primitives.css',
  'styles/layout.css',
  'panels/AssetsPanel.css',
  'panels/Inspector.css'
]
  .map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
  .join('\n');
const THEME = JSON.stringify(findTheme(createStarterState('business', 'Groups', false).site.themeId)).replace(/</g, '\\u003c');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { AssetsPanel } from ${src('renderer/src/panels/AssetsPanel')};`,
  `import { ImageEditor } from ${src('renderer/src/panels/PropEditors')};`,
  `import { ImagesPicker } from ${src('renderer/src/panels/ImagesPicker')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  "import { applyOperations } from '@pipeline/apply';",
  "import { registerPacks } from '@catalogue/index';",
  'registerPacks([window.__theme]);',
  'let revision = 1;',
  "const snapshot = (state) => ({ workspaceKey: 'w', dir: '/project', state, revision, history: { canUndo: false, canRedo: false, entries: [] }, diagnostics: [], recoveryNotes: [], aiBusy: false, assetUsage: {}, missingAssets: [], conflicts: [], localState: {}, recentExports: [], runtime: { state: 'ready', url: " +
    JSON.stringify(DEV) +
    ' } });',
  "const root = () => createRoot(document.getElementById('root'));",
  'const set = (state) => flushSync(() => useStore.setState({ screen: "editor", snapshot: snapshot(state), pageId: state.site.homePageId, leftTab: "assets", runtime: { state: "ready", url: ' +
    JSON.stringify(DEV) +
    ' } }));',
  'window.assets = (state) => { set(state); flushSync(() => root().render(h(AssetsPanel, { narrow: false }))); };',
  "window.image = (state) => { set(state); flushSync(() => root().render(h(ImageEditor, { value: { assetId: null, alt: '' }, onChange: () => {}, state, title: 'Image' }))); };",
  'window.gallery = (state, schema) => { set(state); flushSync(() => root().render(h(ImagesPicker, { schema, items: [], state, onAdd: async () => true, onClose: () => {} }))); };',
  // What Assets sends: recorded, applied to the project and shown back, as main answers it.
  'window.sent = [];',
  'window.overrides = {',
  "  'project.apply': async (batch) => {",
  '    window.sent.push(batch);',
  '    const snap = useStore.getState().snapshot;',
  '    if (batch.expectedRevision !== undefined && batch.expectedRevision !== snap.revision) return { ok: false, error: { code: "STALE_REVISION", message: "Changed meanwhile." } };',
  // Refused, as a change made meanwhile is; or answered before the project it made reaches the window.
  '    if (window.refuseNext) { window.refuseNext = false; return { ok: false, error: { code: "STALE_REVISION", message: "Changed meanwhile." } }; }',
  '    const next = applyOperations(snap.state, batch.operations).state;',
  '    revision++;',
  '    const show = () => useStore.setState({ snapshot: { ...snapshot(next) } });',
  '    if (window.late) { window.late = false; window.showLate = show; } else show();',
  '    return { ok: true, revision, results: batch.operations.map(() => ({})) };',
  '  }',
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
        name: 'asset-groups',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The panels did not bundle');
  return chunk.code;
}

/** Five photos of a listing, a team and a garden, in groups of the author's: fewer than the pickers' search needs. */
function library(): { state: ProjectState; schema: ListProp } {
  const state = createStarterState('business', 'Groups', false);
  for (const id of Object.keys(state.assets.assets)) delete state.assets.assets[id];
  const photos: Array<[string, string[]]> = [
    ['Kitchen', ['Listing 4']],
    ['Lounge', ['Listing 4']],
    ['Hannah', ['Team']],
    ['Garden', []],
    ['Porch', ['Listing 4', 'Team']]
  ];
  photos.forEach(([name, groups], i) => {
    const id = `img-${name.toLowerCase()}`;
    state.assets.assets[id] = {
      id,
      name,
      file: `static/assets/${id}.png`,
      mime: 'image/png',
      bytes: 2000,
      width: 96,
      height: 72,
      hash: id,
      kind: 'image',
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
      ...(groups.length ? { groups } : {})
    } as AssetRecord;
  });
  const schema = Object.values(state.components)
    .map((d) => d.properties.images)
    .find((p): p is ListProp => p?.type === 'list');
  if (!schema) throw new Error('The Business starter has no gallery');
  return { state, schema };
}

describe.skipIf(!browserInstalled)('The author’s groups of images in Assets and the pickers (#4223)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  let lib: { state: ProjectState; schema: ListProp };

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
    lib = library();
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const tiles = () =>
    page.evaluate<string[]>("[...document.querySelectorAll('[data-asset]')].map((e) => e.getAttribute('data-asset')).sort()");
  const sent = () => page.evaluate<Array<{ operations: EditOperation[]; expectedRevision?: number }>>('window.sent');
  const openAssets = async () => {
    await page.evaluate((s) => (globalThis as unknown as { assets(s: unknown): void }).assets(s), lib.state as unknown);
    await page.locator('[data-asset]').first().waitFor();
  };
  /** Assets' group menu, in the panel Filter opens (#6805): opened first when a press elsewhere has closed it. */
  const assetsGroup = async () => {
    const pop = page.getByRole('dialog', { name: 'Filter images' });
    if (!(await pop.count()))
      await page
        .locator('.asset-tools')
        .getByRole('button', { name: /^Filter/ })
        .click();
    return pop.getByLabel('Group', { exact: true });
  };

  it('shows one group’s images on their own in Assets, beside the series and search', async () => {
    await openAssets();
    const group = await assetsGroup();
    expect(await group.locator('option').allTextContents()).toEqual(['All images', 'Listing 4 (3)', 'Team (2)']);
    await group.selectOption({ label: 'Listing 4 (3)' });
    await expect.poll(tiles).toEqual(['img-kitchen', 'img-lounge', 'img-porch']);
    await expect.poll(() => page.locator('.asset-result').textContent()).toBe('3 in the Listing 4 group, out of 5 images');
    // The search narrows within the group.
    await page.getByRole('searchbox', { name: 'Search images' }).fill('po');
    await expect.poll(tiles).toEqual(['img-porch']);
    // Choosing All images again shows every image.
    await page.getByRole('searchbox', { name: 'Search images' }).fill('');
    await (await assetsGroup()).selectOption({ label: 'All images' });
    await expect.poll(tiles).toHaveLength(5);
  });

  it('adds several selected images to a new group in one step, and takes them out again', async () => {
    await openAssets();
    await page.getByRole('button', { name: 'Select images' }).click();
    await page.locator('[data-asset="img-garden"]').click();
    // The keyboard selects too: a tile is a button, pressed or not.
    await page.locator('[data-asset="img-hannah"]').focus();
    await page.keyboard.press('Space');
    expect(await page.locator('[data-asset="img-hannah"]').getAttribute('aria-pressed')).toBe('true');
    expect(await page.locator('[data-asset="img-garden"]').getAttribute('aria-pressed')).toBe('true');
    // A click selects rather than opens the image.
    expect(await page.locator('.asset-detail').count()).toBe(0);
    await expect.poll(() => page.locator('.asset-select-bar .asset-choose-sum').textContent()).toBe('2 of 5 selected');
    const name = page.locator('.asset-select-bar .asset-group-form input');
    await name.fill('Open day');
    // The buttons count what they change.
    await page.locator('.asset-select-bar').getByRole('button', { name: 'Add 2 to new group' }).click();
    await expect.poll(async () => (await sent()).length).toBe(1);
    const [batch] = await sent();
    // One change, planned against the project as shown.
    expect(batch.expectedRevision).toBe(1);
    expect(batch.operations).toEqual([
      { type: 'asset.update', assetId: 'img-garden', groups: ['Open day'] },
      { type: 'asset.update', assetId: 'img-hannah', groups: ['Team', 'Open day'] }
    ]);
    await expect.poll(() => page.evaluate<string[]>('window.toasts()')).toContain('Added 2 images to Open day.');
    // The new group is offered in the filter, and the same two come out of it in one step.
    const group = await assetsGroup();
    await expect.poll(() => group.locator('option').allTextContents()).toContain('Open day (2)');
    await page.keyboard.press('Escape');
    await name.fill('open day');
    // Both pictures now carry the group's mark.
    await expect.poll(() => page.locator('.asset-grid .asset-member').count()).toBe(2);
    await page.locator('.asset-select-bar').getByRole('button', { name: 'Take 2 out of group' }).click();
    await expect.poll(async () => (await sent()).length).toBe(2);
    expect((await sent())[1].operations).toEqual([
      { type: 'asset.update', assetId: 'img-garden', groups: [] },
      { type: 'asset.update', assetId: 'img-hannah', groups: ['Team'] }
    ]);
    // Every image is still in the library.
    await page.getByRole('button', { name: 'Done' }).focus();
    await page.keyboard.press('Enter');
    await expect.poll(tiles).toHaveLength(5);
    // Focus goes back to the toggle that started selecting.
    await expect.poll(() => page.evaluate("document.activeElement?.getAttribute('aria-label')")).toBe('Select images');
  });

  it('renames and removes the group shown, never an image', async () => {
    await openAssets();
    await (await assetsGroup()).selectOption({ label: 'Team (2)' });
    await page.keyboard.press('Escape');
    // The badge counts the group shown.
    expect(
      await page
        .locator('.asset-tools')
        .getByRole('button', { name: /^Filter/ })
        .getAttribute('aria-label')
    ).toBe('Filter, 1 on');
    await page.getByRole('button', { name: 'Rename group' }).click();
    const field = page.getByLabel('New name');
    // A name another group has is refused rather than joining the two.
    await field.fill('listing 4');
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    await expect.poll(() => page.getByRole('alert').textContent()).toBe('There is already a group named “Listing 4”.');
    expect(await sent()).toEqual([]);
    // A rename the project refuses leaves the group shown as it was.
    await field.fill('Crew');
    await page.evaluate('window.refuseNext = true');
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    await expect.poll(async () => (await sent()).length).toBe(1);
    await expect.poll(async () => (await assetsGroup()).inputValue()).toBe('team');
    await page.keyboard.press('Escape');
    await expect.poll(tiles).toEqual(['img-hannah', 'img-porch']);
    // Answered before its images reach the window: the old group stays shown until the renamed one arrives.
    await field.fill('Staff');
    await page.evaluate('window.late = true');
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    await expect.poll(async () => (await sent()).length).toBe(2);
    await page.waitForTimeout(100);
    expect(await tiles()).toEqual(['img-hannah', 'img-porch']);
    await page.evaluate('window.showLate()');
    expect((await sent())[1].operations).toEqual([
      { type: 'asset.update', assetId: 'img-hannah', groups: ['Staff'] },
      { type: 'asset.update', assetId: 'img-porch', groups: ['Listing 4', 'Staff'] }
    ]);
    // The renamed group stays the one shown.
    await expect.poll(async () => (await assetsGroup()).inputValue()).toBe('staff');
    await page.keyboard.press('Escape');
    await expect.poll(tiles).toEqual(['img-hannah', 'img-porch']);
    await page.getByRole('button', { name: 'Remove group' }).click();
    await expect.poll(async () => (await sent()).length).toBe(3);
    expect((await sent())[2].operations).toEqual([
      { type: 'asset.update', assetId: 'img-hannah', groups: [] },
      { type: 'asset.update', assetId: 'img-porch', groups: ['Listing 4'] }
    ]);
    await expect.poll(tiles).toHaveLength(5);
  });

  it('shows an image’s groups in its details, and adds it to one there', async () => {
    await openAssets();
    await page.locator('[data-asset="img-porch"]').click();
    const groups = page.getByRole('list', { name: 'Groups it is in' });
    expect(await groups.getByRole('listitem').allTextContents()).toEqual(['Listing 4', 'Team']);
    await page.getByRole('button', { name: 'Take it out of Team' }).click();
    await expect.poll(async () => (await sent()).length).toBe(1);
    expect((await sent())[0].operations).toEqual([{ type: 'asset.update', assetId: 'img-porch', groups: ['Listing 4'] }]);
    await expect.poll(() => groups.getByRole('listitem').allTextContents()).toEqual(['Listing 4']);
    await page.locator('.asset-detail .asset-group-form input').fill('Exterior');
    await page.locator('.asset-detail').getByRole('button', { name: 'Add to new group' }).click();
    await expect.poll(async () => (await sent()).length).toBe(2);
    expect((await sent())[1].operations).toEqual([{ type: 'asset.update', assetId: 'img-porch', groups: ['Listing 4', 'Exterior'] }]);
  });

  it('shows one group’s images on their own in Choose image, however few the library has', async () => {
    await page.evaluate((s) => (globalThis as unknown as { image(s: unknown): void }).image(s), lib.state as unknown);
    await page.getByRole('button', { name: 'Choose image…', exact: true }).click();
    const GRID = '.insp-image-pop .insp-pick-grid';
    await page.locator(`${GRID} [role="option"]`).first().waitFor();
    expect(await page.locator(`${GRID} [role="option"]`).count()).toBe(5);
    await page.locator('.insp-image-pop').getByLabel('Group', { exact: true }).selectOption({ label: 'Team (2)' });
    await expect.poll(() => page.locator(`${GRID} [role="option"]`).count()).toBe(2);
    const named = await page.locator(`${GRID} [role="option"]`).allTextContents();
    expect(named.some((t) => t.includes('Hannah')) && named.some((t) => t.includes('Porch'))).toBe(true);
    await expect.poll(() => page.locator('.insp-image-pop .insp-pick-result').textContent()).toBe('2 in the Team group, out of 5 images');
  });

  it('shows one group’s images on their own in Choose images', async () => {
    // Past six images, so the picker has its search, two of them a numbered series.
    for (const name of ['Attic 1', 'Attic 2']) {
      const id = `img-${name.toLowerCase().replace(' ', '-')}`;
      lib.state.assets.assets[id] = { ...lib.state.assets.assets['img-garden'], id, name, file: `static/assets/${id}.png`, hash: id };
    }
    await page.evaluate(([s, schema]) => (globalThis as unknown as { gallery(s: unknown, schema: unknown): void }).gallery(s, schema), [
      lib.state as unknown,
      lib.schema as unknown
    ] as const);
    const GRID = '.insp-pick-grid';
    await page.locator(`${GRID} [role="option"]`).first().waitFor();
    await page.getByLabel('Group', { exact: true }).selectOption({ label: 'Listing 4 (3)' });
    await expect.poll(() => page.locator(`${GRID} [role="option"]`).count()).toBe(3);
    await expect.poll(() => page.locator('.insp-pick-result').textContent()).toBe('3 in the Listing 4 group, out of 7 images');
    // The search narrows within the group.
    await page.getByRole('searchbox').fill('lo');
    await expect.poll(() => page.locator(`${GRID} [role="option"]`).count()).toBe(1);
    await expect.poll(() => page.locator('.insp-pick-result').textContent()).toBe('1 match in the Listing 4 group, out of 7 images');
    // A series none of the group's images is in leaves nothing, and says so.
    await page.getByRole('searchbox').fill('');
    await page.getByLabel('Series', { exact: true }).selectOption({ label: 'Attic (2)' });
    await expect.poll(() => page.locator(`${GRID} [role="option"]`).count()).toBe(0);
    await expect.poll(() => page.locator('.insp-pick-nomatch').textContent()).toContain('No images are in both Listing 4 and Attic.');
  });
});
