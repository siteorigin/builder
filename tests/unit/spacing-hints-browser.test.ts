/**
 * Pointing at or focusing a padding or margin row in the Style panel marks the sides it sets on the selected box on
 * the canvas, with their sizes, and leaving it takes them away again (#4512). The real inspector rows and the canvas's
 * hint layer, bundled for Chromium, with the page's measured spacing given as the canvas would have it.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import type { InstanceNode } from '@shared/types';
import { refLabel } from '@shared/model';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://spacing-hints.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { StyleControls } from ${renderer('panels/StyleControls')};`,
  `import { SpacingHints } from ${renderer('panels/SpacingHints')};`,
  `import { useStore } from ${renderer('store')};`,
  "import { registerPacks } from '@catalogue/index';",
  'registerPacks([window.__theme]);',
  'const state = window.__project;',
  "useStore.setState({ snapshot: { workspaceKey: 'opening-1', revision: 1, state }, viewport: 1280 });",
  'window.sets = [];',
  'const sides = (top, right, bottom, left) => ({ top, right, bottom, left });',
  'const spacing = { padding: sides(10, 20, 30, 40), border: sides(0, 0, 0, 0), margin: sides(16, 0, window.__collapse ? 8 : 0, 0), rtl: !!window.__rtl, desc: {}, layout: null, ...(window.__collapse ? { collapse: window.__collapse } : {}) };',
  'const box = { left: 100, top: 20, width: 400, height: 150 };',
  'const clip = window.__clip;',
  "const selection = window.__sel ?? { owner: { kind: 'page', id: 'none' }, nodeId: 'none', instancePath: [] };",
  'function Host() {',
  '  const [styles, setStyles] = useState({});',
  '  const onSet = (prop, value) => { window.sets.push([prop, value]); setStyles((s) => ({ base: { ...(s.base ?? {}), [prop]: value } })); };',
  "  const allowed = ['paddingBlock', 'paddingInline', 'marginBlockStart', 'marginBlockEnd', 'opacity'];",
  '  return h("div", null,',
  "    h('div', { id: 'panel' }, h(StyleControls, { styles, inherited: undefined, allowed, tokens: window.__theme.tokens, onSet, spacingHints: window.__hints })),",
  "    h('div', { id: 'canvas', style: { position: 'relative', width: '600px', height: '400px' } },",
  '      h(SpacingHints, { state, selection, box, clipNow: () => clip, scroller: null, spacing, zoom: 1, viewport: 1280 })));',
  '}',
  "createRoot(document.getElementById('root')).render(h(Host));"
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.builder = new Proxy({}, { get: (_, key) => any(String(key)) });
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
        name: 'spacing-hints',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The spacing hints did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('Style panel spacing rows mark their sides on the canvas (#4512)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Spacing', false);
  const projectJson = JSON.stringify(state).replace(/</g, '\\u003c');
  const theme = JSON.stringify(findTheme(state.site.themeId)).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  const open = async ({
    hints = true,
    rtl = false,
    clip = { left: 0, top: 0, right: 600, bottom: 400 },
    project = projectJson,
    sel = null as unknown,
    collapse = null as unknown
  } = {}) => {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>body{margin:0}.ov-space-band,.ov-space-tag{position:absolute}</style><body><div id="root"></div><script>${BRIDGE}window.__theme = ${theme}; window.__project = ${project}; window.__hints = ${hints}; window.__rtl = ${rtl}; window.__clip = ${JSON.stringify(clip)}; window.__sel = ${JSON.stringify(sel)}; window.__collapse = ${JSON.stringify(collapse)};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('[data-prop="paddingBlock"] .style-control').waitFor();
  };
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  /** The bands drawn now: which side, where, and what its tag says. */
  const bands = () =>
    page.evaluate<Array<{ side: string; band: string; tag: string; tagAt: number[] }>>(`
      [...document.querySelectorAll('#canvas [data-side]')].map((el) => {
        const band = el.querySelector('.ov-space-band');
        const tag = el.querySelector('.ov-space-tag');
        return {
          side: el.getAttribute('data-side'),
          band: [band.style.left, band.style.top, band.style.width, band.style.height].join(' '),
          tag: tag.textContent,
          tagAt: [parseFloat(tag.style.left), parseFloat(tag.style.top)]
        };
      })
    `);
  const control = (prop: string) => page.locator(`[data-prop="${prop}"] .style-control`);

  /** Somewhere off the panel. */
  const away = () => page.locator('#canvas').hover({ position: { x: 590, y: 390 } });

  it('draws the sides a row sets while it is pointed at, and nothing once the pointer leaves', async () => {
    await open();
    expect(await bands()).toEqual([]);
    await control('paddingBlock').hover();
    expect(await bands()).toEqual([
      { side: 'padding-top', band: '100px 20px 400px 10px', tag: '10px', tagAt: [279, 15] },
      { side: 'padding-bottom', band: '100px 140px 400px 30px', tag: '30px', tagAt: [279, 145] }
    ]);
    await control('paddingInline').hover();
    expect((await bands()).map((b) => [b.side, b.band, b.tag])).toEqual([
      ['padding-left', '100px 20px 40px 150px', '40px'],
      ['padding-right', '480px 20px 20px 150px', '20px']
    ]);
    await control('marginBlockStart').hover();
    expect((await bands()).map((b) => [b.side, b.band, b.tag])).toEqual([['margin-top', '100px 4px 400px 16px', '16px']]);
    // Space below of 0: still marked, as a line along the box's edge.
    await control('marginBlockEnd').hover();
    expect((await bands()).map((b) => [b.side, b.band, b.tag])).toEqual([['margin-bottom', '100px 169px 400px 2px', '0px']]);
    // Not a spacing row; and off the panel altogether.
    await control('opacity').hover();
    expect(await bands()).toEqual([]);
    await control('paddingBlock').hover();
    await away();
    expect(await bands()).toEqual([]);
    expect(await page.evaluate('window.sets')).toEqual([]);
  });

  it('keeps each band and its tag on what the canvas shows of the page', async () => {
    // The canvas shows the page from 120px to 450px across: the right side is off screen, the left partly.
    await open({ clip: { left: 120, top: 0, right: 450, bottom: 400 } });
    await control('paddingInline').hover();
    expect(await bands()).toEqual([{ side: 'padding-left', band: '120px 20px 20px 150px', tag: '40px', tagAt: [124, 85] }]);
    await control('paddingBlock').hover();
    expect((await bands()).map((b) => [b.side, b.band])).toEqual([
      ['padding-top', '120px 20px 330px 10px'],
      ['padding-bottom', '120px 140px 330px 30px']
    ]);
  });

  it('draws them while the row holds keyboard focus, the pointer winning while it is on another row', async () => {
    await open();
    await control('paddingBlock').locator('input, select').first().focus();
    expect((await bands()).map((b) => b.side)).toEqual(['padding-top', 'padding-bottom']);
    await control('marginBlockStart').hover();
    expect((await bands()).map((b) => b.side)).toEqual(['margin-top']);
    await away();
    expect((await bands()).map((b) => b.side)).toEqual(['padding-top', 'padding-bottom']);
    // Focus moving on to another control leaves nothing marked.
    await control('opacity').locator('input, select').first().focus();
    expect(await bands()).toEqual([]);
  });

  it('marks the start side on the right of a right-to-left box', async () => {
    await open({ rtl: true });
    await control('paddingInline').hover();
    expect((await bands()).map((b) => b.side)).toEqual(['padding-right', 'padding-left']);
  });

  it('names the site style a side is linked to, with the size the page measured', async () => {
    // A placed section whose Vertical padding is a site spacing style for every size.
    const st = createStarterState('business', 'Spacing', true);
    const home = st.pages[st.site.homePageId];
    const n = home.rootIds
      .map((id) => home.nodes[id] as InstanceNode)
      .find((x) => st.components[x.definitionId]?.componentId === 'hero.split')!;
    const token = findTheme(st.site.themeId)!.tokens.find((t) => t.group === 'space')!;
    n.overrides = { ...n.overrides, root: { base: { paddingBlock: { token: token.id } } } };
    const sel = { owner: { kind: 'page', id: home.id }, instancePath: [], nodeId: n.id };
    await open({ project: JSON.stringify(st).replace(/</g, '\\u003c'), sel });
    await control('paddingBlock').hover();
    expect((await bands()).map((b) => b.tag)).toEqual([`${token.label} (10px)`, `${token.label} (30px)`]);
    // Space above is set nowhere: its size alone.
    await control('marginBlockStart').hover();
    expect((await bands()).map((b) => b.tag)).toEqual(['16px']);
  });

  it('marks a margin that collapses into a larger one by its edge, naming the margin the page shows (#4513)', async () => {
    // The box's 8px bottom margin collapses into the 24px top margin of the paragraph below; its 16px top margin does not.
    await open({ collapse: { bottom: { px: 24, side: 'top', relation: 'next', desc: null } } });
    await control('marginBlockEnd').hover();
    const [marked] = await bands();
    expect(marked).toMatchObject({
      side: 'margin-bottom',
      band: '100px 169px 400px 2px',
      tag: 'Collapses with the 24px top margin of the element below'
    });
    expect(await page.locator('#canvas [data-side="margin-bottom"]').getAttribute('data-collapsed')).toBe('');
    expect(await page.locator('#canvas .ov-space-band.collapsed').count()).toBe(1);
    // The margin that does show keeps its full band.
    await control('marginBlockStart').hover();
    expect((await bands()).map((b) => [b.side, b.band, b.tag])).toEqual([['margin-top', '100px 4px 400px 16px', '16px']]);
    expect(await page.locator('#canvas [data-collapsed]').count()).toBe(0);
    // Keyboard focus marks it the same way.
    await away();
    await control('marginBlockEnd').locator('input, select').first().focus();
    expect((await bands()).map((b) => b.tag)).toEqual(['Collapses with the 24px top margin of the element below']);
  });

  it('names the box whose margin wins as the selection chip would, placing the tag clear of the line', async () => {
    const st = createStarterState('business', 'Spacing', true);
    const project = JSON.stringify(st).replace(/</g, '\\u003c');
    const home = st.pages[st.site.homePageId];
    const placed = home.nodes[home.rootIds[0]] as InstanceNode;
    const label = refLabel(st, { owner: { kind: 'page', id: home.id }, instancePath: [], nodeId: placed.id });
    const winner = (ctx: string, node: string) => ({ bottom: { px: 24, side: 'top', relation: 'next', desc: { ctx, node, items: '' } } });
    await open({ project, collapse: winner(`page:${home.id}`, placed.id) });
    await control('marginBlockEnd').hover();
    const [marked] = await bands();
    expect(marked.tag).toBe(`Collapses with the 24px top margin of ${label} below`);
    // Under the 2px line along the bottom edge (169px to 171px), not over it.
    expect(marked.tagAt[1]).toBeGreaterThanOrEqual(171);
    await page.context().close();
    // One no longer in the project is told by where it stands.
    await open({ project, collapse: winner(`page:${home.id}`, 'gone') });
    await control('marginBlockEnd').hover();
    expect((await bands()).map((b) => b.tag)).toEqual(['Collapses with the 24px top margin of the element below']);
  });

  it('keeps a collapsed margin\u2019s tag off its line where the canvas has no room past it', async () => {
    // The box's top edge is at 20px: no room above it for the tag, which goes below the line instead.
    await open({ collapse: { top: { px: 40, side: 'bottom', relation: 'previous', desc: null } } });
    await control('marginBlockStart').hover();
    const [top] = await bands();
    expect(top).toMatchObject({ side: 'margin-top', band: '100px 19px 400px 2px' });
    expect(top.tagAt[1]).toBeGreaterThanOrEqual(21);
    // The bottom edge at 170px, with the canvas ending at 180px: the tag goes above the line.
    await page.context().close();
    await open({
      clip: { left: 0, top: 0, right: 600, bottom: 180 },
      collapse: { bottom: { px: 24, side: 'top', relation: 'next', desc: null } }
    });
    await control('marginBlockEnd').hover();
    const [bottom] = await bands();
    expect(bottom.tagAt[1] + 20).toBeLessThanOrEqual(169);
  });

  it('cuts a collapsed margin\u2019s long tag short to what the canvas shows', async () => {
    await open({
      clip: { left: 120, top: 0, right: 300, bottom: 400 },
      collapse: { bottom: { px: 24, side: 'top', relation: 'next', desc: null } }
    });
    await control('marginBlockEnd').hover();
    const tag = await page.evaluate<{ left: number; max: string }>(
      `(() => { const el = document.querySelector('#canvas .ov-space-tag'); return { left: parseFloat(el.style.left), max: el.style.maxWidth }; })()`
    );
    // As wide as the 180px the canvas shows, less the room kept either side; Canvas.css ends what is cut with an ellipsis.
    expect(tag).toEqual({ left: 124, max: '172px' });
  });

  it('marks nothing from controls that are not the selected element’s own styles', async () => {
    await open({ hints: false });
    await control('paddingBlock').hover();
    expect(await bands()).toEqual([]);
  });
});
