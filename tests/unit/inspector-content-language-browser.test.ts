/**
 * The Inspector's prose fields are typed in the language of what they edit (#2215): an Arabic page's words, labels and
 * title run right to left beside its right-to-left canvas, a text property runs the way its own text starts (copy, or
 * an address), and addresses, anchors and names stay left to right. The real Inspector and store run in a real
 * browser, over a project the engine made.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ElementRef, ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

/** What the page's elements and styles are, for code that runs there (this project's tests have no DOM types). */
type El = { getAttribute: (name: string) => string | null; matches: (selector: string) => boolean; value?: string };
declare const getComputedStyle: (e: unknown) => { direction: string };

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://content-language.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  // As the editor does before it first renders.
  'window.packs = (list) => registerPacks(list);',
  "const root = createRoot(document.getElementById('root'));",
  'window.show = (state, patch) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', state }, pageId: state.site.homePageId, selection: null, leftTab: 'posts', postView: 'write', mode: 'edit', post: null, postPreviewAt: null, seoSubject: null, ...patch }));",
  "  flushSync(() => root.render(h('div', { id: 'dock-panel-inspect' }, h(Inspector))));",
  '};'
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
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
        name: 'content-language',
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

/** The business starter with an Arabic page holding a paragraph, rich text and a hero, and an Arabic header of its own. */
function project() {
  const s0 = createStarterState('business', 'Test Studio', false);
  const created = applyOperations(s0, [
    { type: 'page.create', pageId: 'pg_ar', title: 'من نحن', route: '/ar/' },
    { type: 'page.update', pageId: 'pg_ar', language: 'ar' }
  ]).state;
  const owner = { kind: 'page' as const, id: 'pg_ar' };
  const r = applyOperations(created, [
    { type: 'node.insert', owner, parentId: null, index: 0, primitive: 'paragraph', text: 'UNESCO أعلنت.' },
    { type: 'node.insert', owner, parentId: null, index: 1, primitive: 'richtext' },
    { type: 'node.insert', owner, parentId: null, componentId: 'hero.split' },
    { type: 'shell.localize', part: 'header', language: 'ar' },
    { type: 'node.insert', owner, parentId: null, componentId: 'data.table' }
  ]);
  const hero = r.results[2].nodeId as string;
  const linked = applyOperations(r.state, [
    { type: 'instance.setProp', owner, nodeId: hero, prop: 'primaryLink', value: { type: 'url', target: 'https://example.com/ar/' } }
  ]).state;
  const state: ProjectState = linked;
  const ids = (i: number) => r.results[i].nodeId as string;
  const arHeader = (r.results[3] as { nodeIds: string[] }).nodeIds[0];
  const sharedHeader = state.site.shell.header.rootIds.find((id) => id !== arHeader)!;
  return { state, home: state.site.homePageId, paragraph: ids(0), rich: ids(1), hero: ids(2), table: ids(4), arHeader, sharedHeader };
}

describe.skipIf(!browserInstalled)('the Inspector’s prose fields on a right-to-left page (#2215)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const { state, home, paragraph, rich, hero, table, arHeader, sharedHeader } = project();
  const at = (nodeId: string): ElementRef => ({ owner: { kind: 'page', id: 'pg_ar' }, instancePath: [], nodeId });
  const inHeader = (nodeId: string): ElementRef => ({ owner: { kind: 'shell', id: 'header' }, instancePath: [], nodeId });

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 800, height: 900 } });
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

  /** Show the Inspector with `selection` selected over the page `pageId` on the canvas, and read its panel. */
  const show = async (selection: ElementRef | null, pageId = home, project: ProjectState = state, patch: Record<string, unknown> = {}) => {
    await page.evaluate(
      ([s, sel, p, extra]) =>
        (globalThis as unknown as { show: (a: unknown, b: unknown) => void }).show(s, {
          leftTab: null,
          selection: sel,
          pageId: p,
          ...(extra as object)
        }),
      [project, selection, pageId, patch] as const
    );
    const panel = page.locator('#dock-panel-inspect');
    await panel.locator('.panel-body').first().waitFor();
    return panel;
  };
  const runs = (field: Locator) => field.evaluate((e) => getComputedStyle(e).direction);
  const marks = async (field: Locator) => ({
    lang: await field.getAttribute('lang'),
    dir: await field.getAttribute('dir'),
    runs: await runs(field)
  });

  it('types an Arabic page’s words right to left, whichever page the canvas shows', async () => {
    for (const canvas of [home, 'pg_ar']) {
      const text = (await show(at(paragraph), canvas)).locator('[data-field="text"] textarea');
      expect(await text.inputValue()).toBe('UNESCO أعلنت.');
      expect(await marks(text)).toEqual({ lang: 'ar', dir: 'rtl', runs: 'rtl' });
    }
    const words = (await show(at(rich))).locator('[data-field="text"] textarea');
    expect(await marks(words)).toEqual({ lang: 'ar', dir: 'rtl', runs: 'rtl' });
  });

  it('runs a text property the way its own text starts, and keeps an anchor left to right', async () => {
    const panel = await show(at(hero));
    const heading = panel.getByLabel('Heading', { exact: true });
    expect(await heading.getAttribute('lang')).toBe('ar');
    expect(await heading.getAttribute('dir')).toBe('auto');
    await heading.fill('مرحبا بكم');
    expect(await heading.evaluate((e) => (e as El).matches(':dir(rtl)'))).toBe(true);
    await heading.fill('https://example.com/');
    expect(await heading.evaluate((e) => (e as El).matches(':dir(ltr)'))).toBe(true);
    // A link's address and an anchor are never the page's prose.
    const address = panel.locator('.insp-link-address');
    expect(await address.inputValue()).toBe('https://example.com/ar/');
    await panel.getByRole('button', { name: /^Advanced/ }).click();
    for (const field of [address, panel.locator('input[placeholder="e.g. pricing"]')])
      expect(await marks(field)).toEqual({ lang: null, dir: null, runs: 'ltr' });
  });

  it('types a table’s column names as the page’s prose, and its cells the way their own text starts', async () => {
    const panel = await show(at(table), 'pg_ar');
    const names = panel.locator('[data-column] textarea');
    expect(await names.count()).toBeGreaterThan(0);
    expect(await marks(names.first())).toEqual({ lang: 'ar', dir: 'rtl', runs: 'rtl' });
    await panel.locator('.table-grid-toggle button').first().click();
    const cell = panel.locator('[data-cell-field] textarea').first();
    expect(await cell.getAttribute('lang')).toBe('ar');
    expect(await cell.getAttribute('dir')).toBe('auto');
    await cell.fill('-120');
    expect(await cell.evaluate((e) => (e as El).matches(':dir(ltr)'))).toBe(true);
  });

  it('types an Arabic page’s title right to left, and keeps its address left to right', async () => {
    const panel = await show(null, 'pg_ar');
    const title = (p: Locator) => p.locator('[data-seo-field="pageTitle"] input');
    expect(await marks(title(panel))).toEqual({ lang: 'ar', dir: 'rtl', runs: 'rtl' });
    const address = await panel
      .locator('input')
      .evaluateAll((all) =>
        (all as unknown as El[])
          .filter((e) => e.value === '/ar/')
          .map((e) => ({ dir: e.getAttribute('dir'), runs: getComputedStyle(e).direction }))
      );
    expect(address).toEqual([{ dir: 'ltr', runs: 'ltr' }]);
    // The English home page's title is English, left to right.
    expect(await marks(title(await show(null, home)))).toEqual({ lang: 'en', dir: 'ltr', runs: 'ltr' });
    // A page in the site's language runs the way the site chose.
    const turned = { ...state, site: { ...state.site, direction: 'rtl' as const } };
    expect(await marks(title(await show(null, home, turned)))).toEqual({ lang: 'en', dir: 'rtl', runs: 'rtl' });
  });

  it('types a header in the language of its version: the shared one in the site’s, the Arabic one in Arabic', async () => {
    const langs = async (nodeId: string) => {
      const panel = await show(inHeader(nodeId), 'pg_ar');
      return new Set(
        await panel.locator('textarea[lang], input[lang]').evaluateAll((all) => (all as unknown as El[]).map((e) => e.getAttribute('lang')))
      );
    };
    expect(await langs(arHeader)).toEqual(new Set(['ar']));
    expect(await langs(sharedHeader)).toEqual(new Set(['en']));
  });
});
