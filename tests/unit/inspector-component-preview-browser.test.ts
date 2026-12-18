/**
 * The Inspector beside a theme component opened from the Components tab (#5236): the preview covers the canvas, so the
 * Inspector shows that component, read-only (what it offers and where the site uses it), never live controls for the
 * page's selection out of sight under it. Its only controls are the options to try on the preview (#6838), which change
 * the preview and nothing in the project. Putting the preview away (Back to page, Escape) gives the selection's own
 * fields back. The real Inspector and store run in a real browser, over a project the engine made.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { axesOf } from '@shared/variants';
import { getTheme, listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { placesOf } from '@engine/tree';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://inspector-component-preview.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { closeComponentPreview } from ${renderer('lib/component-open')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'window.packs = (list) => registerPacks(list);',
  'window.preview = () => useStore.getState().componentPreview;',
  'window.selection = () => useStore.getState().selection;',
  // What Back to page in the preview's bar, and Escape, do.
  'window.back = () => closeComponentPreview();',
  "const root = createRoot(document.getElementById('root'));",
  'window.show = (state, patch) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', state }, pageId: state.site.homePageId, selection: null, leftTab: 'pages', mode: 'edit', componentPreview: null, ...patch }));",
  "  flushSync(() => root.render(h('div', { id: 'dock-panel-inspect' }, h(Inspector))));",
  '};'
].join('\n');

/** The preload bridge: every call answers nothing, and each change sent is kept. */
const BRIDGE = `
  window.sent = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => { if (path === 'project.apply') window.sent.push(JSON.stringify(args)); return any(''); }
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
        name: 'inspector-component-preview',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The Inspector did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('the Inspector beside a theme component preview (#5236)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const s: ProjectState = createStarterState('business', 'Acme', false);
  const home = s.site.homePageId;
  // A section the starter placed on Home, selected: its Inspector has fields that would change the page.
  const nodeId = s.pages[home].rootIds[0];
  const selection = { owner: { kind: 'page', id: home }, instancePath: [], nodeId };
  const theme = getTheme(s.site.themeId).components;
  // A theme component the site hasn't installed, with variants to try if the theme has one.
  const catalogue =
    theme.find(
      (d) => d.category !== 'shell' && !Object.hasOwn(s.components, d.id) && axesOf(d).some(([, a]) => Object.keys(a.options).length > 1)
    ) ?? theme.find((d) => d.category !== 'shell' && !Object.hasOwn(s.components, d.id))!;
  // One the starter placed, installed in the project.
  const installed = Object.values(s.components).find((d) => d.owner === 'theme' && d.category !== 'shell')!;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 400, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate((list) => (globalThis as unknown as { packs: (l: unknown) => void }).packs(list), listThemes() as unknown);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  type Win = {
    show: (a: unknown, b: unknown) => void;
    preview: () => unknown;
    selection: () => unknown;
    back: () => void;
    sent: string[];
  };
  const show = async (patch: Record<string, unknown>) => {
    await page.evaluate(([st, p]) => (globalThis as unknown as Win).show(st, p), [s, { selection, ...patch }] as const);
    await page.locator('#dock-panel-inspect .panel-body.insp').waitFor();
  };
  const inspector = () => page.locator('#dock-panel-inspect');
  /** The Inspector's header: the name of what it shows, and what kind of thing that is. */
  const head = () => inspector().locator('.insp-head').first().innerText();
  /** Every control in the Inspector that could change something: fields, switches and editable text. */
  const editors = () => inspector().locator('input, textarea, select, [contenteditable="true"], [role="switch"], [role="slider"]');
  /** The options a theme component offers to try on its preview, as radios: one per option of each axis with a choice. */
  const options = () => inspector().locator('[data-preview-axis] input[type="radio"]');
  const offered = (def: (typeof theme)[number]) =>
    axesOf(def)
      .filter(([, a]) => Object.keys(a.options).length > 1)
      .reduce((n, [, a]) => n + Object.keys(a.options).length, 0);

  /** The selected section's own Inspector, as it shows with no preview: its header, and how many fields it has. */
  const own = async () => {
    await show({});
    await expect.poll(() => editors().count()).toBeGreaterThan(0);
    return { head: await head(), fields: await editors().count() };
  };

  it('shows the selection’s own fields with no preview shown', async () => {
    const { head: shown } = await own();
    // The section selected, never the page's settings.
    expect(shown).not.toMatch(/^Page/);
  });

  it('shows the previewed theme component read-only, never the hidden selection’s fields, and gives them back as it is put away', async () => {
    const before = await own();
    await show({ leftTab: 'components', componentPreview: { opening: 'w', id: catalogue.id } });
    await expect.poll(() => inspector().innerText()).toContain(catalogue.name);
    expect(await inspector().innerText()).toContain('Theme component');
    expect(await inspector().innerText()).toContain('Not on this site yet');
    // Its only controls are the options to try.
    expect(await options().count()).toBe(offered(catalogue));
    expect(await editors().count()).toBe(offered(catalogue));
    for (const [, a] of axesOf(catalogue)) expect(await inspector().innerText()).toContain(a.label);
    // One tried changes the preview, and nothing in the project.
    const [axis, a] = axesOf(catalogue).find(([, x]) => Object.keys(x.options).length > 1)!;
    const other = Object.keys(a.options).find((o) => o !== a.default)!;
    await inspector().locator(`[data-preview-axis="${axis}"] input[value="${other}"]`).check();
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as Win).preview())).toMatchObject({ variants: { [axis]: other } });
    // Put away, the selection’s fields come back, and nothing reached the project meanwhile.
    await page.evaluate(() => (globalThis as unknown as Win).back());
    expect(await page.evaluate(() => (globalThis as unknown as Win).preview())).toBeNull();
    await expect.poll(() => head()).toBe(before.head);
    expect(await editors().count()).toBe(before.fields);
    expect(await page.evaluate(() => (globalThis as unknown as Win).selection())).toEqual(selection);
    expect(await page.evaluate(() => (globalThis as unknown as Win).sent)).toEqual([]);
  });

  it('says where the site uses an installed theme component', async () => {
    await show({ leftTab: 'components', componentPreview: { opening: 'w', id: installed.id } });
    await expect.poll(() => inspector().innerText()).toContain(installed.name);
    expect(await inspector().getByRole('heading', { name: 'Used on' }).count()).toBe(1);
    // Placed by the starter on a page, which it names.
    const placed = placesOf(s, installed.id).find((p) => p.owner.kind === 'page');
    expect(placed).toBeDefined();
    expect(await inspector().innerText()).toContain(placed!.label);
    expect(await inspector().innerText()).not.toMatch(/Not on this site yet|Not used anywhere yet/);
    expect(await editors().count()).toBe(offered(installed));
  });

  it('keeps the selection’s fields when the preview is not shown: another tab, or another project', async () => {
    const before = await own();
    await show({ leftTab: 'pages', componentPreview: { opening: 'w', id: catalogue.id } });
    await expect.poll(() => head()).toBe(before.head);
    expect(await editors().count()).toBe(before.fields);
    await show({ leftTab: 'components', componentPreview: { opening: 'other', id: catalogue.id } });
    await expect.poll(() => head()).toBe(before.head);
    expect(await editors().count()).toBe(before.fields);
  });
});
