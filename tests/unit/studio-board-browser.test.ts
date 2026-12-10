/**
 * Component Studio's board (#3465), in a real browser: a frame for each option of the axis, each its own isolated
 * preview at the editor's width; choosing one returns to editing it; and every preview the board was given is let go
 * of as it closes or the component changes, including one that arrives after it closed.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { servicesGrid } from './fixtures/component-studio-designs';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://studio-board.test';
const PREVIEW = 'http://preview.studio-board.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { StudioBoard } from ${renderer('panels/StudioBoard')};`,
  `import { useStore } from ${renderer('store')};`,
  'const state = window.__project;',
  'const def = state.components[window.__defId];',
  'const home = state.site.homePageId;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', pageId: home, viewport: 1280, snapshot: { state, revision: 1, workspaceKey: 'w1', readOnly: null }, definitionMode: { definitionId: def.id, returnPageId: home, studio: { variants: { tone: 'o1' }, sample: 'defaults', board: 'tone' } } }));",
  // The look being styled: set once the studio is open, which lets go of any look styled before it.
  "flushSync(() => useStore.setState({ variantStyle: { definitionId: def.id, axis: 'tone', variant: 'o2' } }));",
  'const App = () => { const open = useStore((s) => !!s.definitionMode?.studio?.board); return open ? h(StudioBoard, { def, url: window.__preview, viewport: 1280 }) : null; };',
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', { style: { position: 'relative', width: '1200px', height: '700px' } }, h(App))));",
  'window.store = useStore;'
].join('\n');

/**
 * The preload bridge: each preview asked for waits until the test answers it (window.__answer), and each one let
 * go of is recorded (window.__released). Every other call answers nothing.
 */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__asked = [];
  window.__released = [];
  window.__answer = (i, ok = true) => {
    const a = window.__asked[i];
    a.resolve(ok ? { ok: true, key: 'k' + i + 'aaaaaaaaaaaaaaaa', path: '/__siteorigin/component/k' + i + '/', definitionId: a.spec.definitionId } : { ok: false, message: 'It broke.' });
  };
  const project = new Proxy({}, {
    get: (_, key) =>
      key === 'prepareComponentPreview'
        ? (spec) => new Promise((resolve) => window.__asked.push({ spec, resolve }))
        : key === 'releaseComponentPreview'
          ? async (key) => void window.__released.push(key)
          : any('project.' + String(key))
  });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' || typeof key === 'symbol' ? undefined : any(String(key))) });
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
        name: 'studio-board',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the board did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('Component Studio’s board of a variant axis (#3465)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = createStarterState('blank', 'Board', false);
  const def = servicesGrid();
  def.variantAxes = {
    tone: { label: 'Tone', default: 'o0', options: { o0: { label: 'Plain' }, o1: { label: 'Soft' }, o2: { label: 'Bold' } } },
    // A second variant, for the grid (#4534): at its default, it is left out of every request the rows make.
    size: { label: 'Size', default: 'md', options: { md: { label: 'Medium' }, lg: { label: 'Large' } } }
  };
  state.components[def.id] = def;
  const project = JSON.stringify(state).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  async function open() {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${PREVIEW}/**`, (route) =>
      route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><title>preview</title><body>component</body>' })
    );
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project}; window.__defId = ${JSON.stringify(def.id)}; window.__preview = ${JSON.stringify(PREVIEW)};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.getByTestId('studio-board').waitFor();
  }

  const asked = () =>
    page.evaluate<Array<{ definitionId: string; variants?: Record<string, string> }>>('window.__asked.map((a) => a.spec)');
  const released = () => page.evaluate<string[]>('window.__released.slice().sort()');
  const answer = (i: number, ok = true) => page.evaluate(`window.__answer(${i}, ${ok})`);
  const frames = () => page.locator('[data-studio-board-option] iframe');
  /** Each board frame's address, width and whether it is a measuring frame, read in the page (no DOM types here). */
  const frameFacts = () =>
    page.evaluate<Array<[string, string, boolean]>>(
      `[...document.querySelectorAll('[data-studio-board-option] iframe')].map((el) => [el.getAttribute('src'), el.style.width, (el.getAttribute('name') ?? '').startsWith('so-measure-')])`
    );

  it('prepares a frame for each option at the editor’s width, and choosing one edits it with the board closed', async () => {
    await open();
    await expect.poll(async () => (await asked()).length).toBe(3);
    // Each option's own request, in the axis's order: the look styled on the axis gives way to each frame's option.
    expect(await asked()).toEqual([
      { definitionId: def.id },
      { definitionId: def.id, variants: { tone: 'o1' } },
      { definitionId: def.id, variants: { tone: 'o2' } }
    ]);
    for (const i of [0, 1, 2]) await answer(i);
    await expect.poll(() => frames().count()).toBe(3);
    expect(await frameFacts()).toEqual([
      [`${PREVIEW}/__siteorigin/component/k0/`, '1280px', true],
      [`${PREVIEW}/__siteorigin/component/k1/`, '1280px', true],
      [`${PREVIEW}/__siteorigin/component/k2/`, '1280px', true]
    ]);
    // The look being styled is what the canvas shows, so its frame is marked.
    expect(await page.locator('.studio-board-card.current').getAttribute('data-studio-board-option')).toBe('o2');
    expect(await page.getByTestId('studio-board-hidden').count()).toBe(0);
    await page.getByRole('button', { name: /^Show Plain on the canvas/ }).click();
    await page.getByTestId('studio-board').waitFor({ state: 'detached' });
    expect(await page.evaluate('[window.store.getState().definitionMode.studio, window.store.getState().variantStyle]')).toEqual([
      { variants: { tone: 'o0' }, sample: 'defaults' },
      null
    ]);
    // Every preview the board was given is let go of as it closes.
    await expect.poll(released).toEqual(['k0aaaaaaaaaaaaaaaa', 'k1aaaaaaaaaaaaaaaa', 'k2aaaaaaaaaaaaaaaa']);
  });

  it('lets go of a preview that arrives after the board closed, and says which option could not be prepared', async () => {
    await open();
    await expect.poll(async () => (await asked()).length).toBe(3);
    await answer(0);
    await answer(1, false);
    await page.locator('[data-studio-board-option="o1"] [role="alert"]').filter({ hasText: 'It broke.' }).waitFor();
    expect(await page.getByRole('alert').count()).toBe(1);
    await page.evaluate(
      'window.store.getState().definitionMode.studio.board && window.store.setState((s) => ({ definitionMode: { ...s.definitionMode, studio: { ...s.definitionMode.studio, board: undefined } } }))'
    );
    await page.getByTestId('studio-board').waitFor({ state: 'detached' });
    await expect.poll(released).toEqual(['k0aaaaaaaaaaaaaaaa']);
    // Prepared once the board had gone: never shown, let go of at once.
    await answer(2);
    await expect.poll(released).toEqual(['k0aaaaaaaaaaaaaaaa', 'k2aaaaaaaaaaaaaaaa']);
  });

  it('prepares each frame again after an edit, letting go of the one it replaces', async () => {
    await open();
    await expect.poll(async () => (await asked()).length).toBe(3);
    for (const i of [0, 1, 2]) await answer(i);
    await expect.poll(() => frames().count()).toBe(3);
    // The project changes: every frame asks again once the edit settles, and shows the new preview in a new frame.
    await page.evaluate('window.store.setState((s) => ({ snapshot: { ...s.snapshot, revision: 2 } }))');
    await expect.poll(async () => (await asked()).length).toBe(6);
    for (const i of [3, 4, 5]) await answer(i);
    await expect.poll(async () => (await frameFacts()).map(([src]) => src.split('/').at(-2))).toEqual(['k3', 'k4', 'k5']);
    await expect.poll(released).toEqual(['k0aaaaaaaaaaaaaaaa', 'k1aaaaaaaaaaaaaaaa', 'k2aaaaaaaaaaaaaaaa']);
  });

  /** Each board frame's transform, read in the page. */
  const transforms = () =>
    page.evaluate<string[]>(`[...document.querySelectorAll('[data-studio-board-option] iframe')].map((el) => el.style.transform)`);

  it('zooms the frames from its own bar, back to 100% and fitted again, without preparing them again or zooming the canvas (#4534)', async () => {
    await open();
    await expect.poll(async () => (await asked()).length).toBe(3);
    for (const i of [0, 1, 2]) await answer(i);
    await expect.poll(() => frames().count()).toBe(3);
    const zoombar = page.getByRole('toolbar', { name: 'Board zoom' });
    const fit = zoombar.getByRole('button', { name: 'Fit all' });
    expect(await fit.getAttribute('aria-pressed')).toBe('true');
    const fitted = (await transforms())[0];
    expect(fitted).toMatch(/^scale\(0\.\d+\)$/);
    const level = zoombar.locator('[data-studio-board-zoom-level]');
    expect(await level.textContent()).toBe(`${Math.round(Number(fitted.slice(6, -1)) * 100)}%`);
    // Back to full size from the scale, then a step in past it. From the keyboard: this page has none of the board's
    // styles, so the bar is not floated clear of the frames.
    await level.press('Enter');
    await expect.poll(transforms).toEqual(['scale(1)', 'scale(1)', 'scale(1)']);
    expect(await level.textContent()).toBe('100%');
    expect(await fit.getAttribute('aria-pressed')).toBe('false');
    await zoombar.getByRole('button', { name: 'Zoom in' }).press('Enter');
    await expect.poll(transforms).toEqual(['scale(1.25)', 'scale(1.25)', 'scale(1.25)']);
    // Past the last level a step is unavailable, but keeps focus: nothing falls onto the page under the board.
    const zoomIn = zoombar.getByRole('button', { name: 'Zoom in' });
    await zoomIn.press('Enter');
    await expect.poll(transforms).toEqual(['scale(1.5)', 'scale(1.5)', 'scale(1.5)']);
    expect(await zoomIn.getAttribute('aria-disabled')).toBe('true');
    await zoomIn.press('Enter');
    expect(await page.evaluate('document.activeElement?.getAttribute("aria-label")')).toBe('Zoom in');
    expect((await transforms())[0]).toBe('scale(1.5)');
    for (let i = 0; i < 3; i++) await zoombar.getByRole('button', { name: 'Zoom out' }).press('Enter');
    await expect.poll(transforms).toEqual(['scale(0.75)', 'scale(0.75)', 'scale(0.75)']);
    await fit.press('Enter');
    await expect.poll(async () => (await transforms())[0]).toBe(fitted);
    // A scale is drawing, not a new request: the frames keep their previews, and the canvas its zoom.
    expect(await asked()).toHaveLength(3);
    expect(await released()).toEqual([]);
    expect(await page.evaluate('window.store.getState().zoom')).toBe('fit');
  });

  it('shows every frame on the backdrop chosen, letting go of the previews it replaces (#4534)', async () => {
    await open();
    await expect.poll(async () => (await asked()).length).toBe(3);
    for (const i of [0, 1, 2]) await answer(i);
    await expect.poll(() => frames().count()).toBe(3);
    const backdrop = page.getByLabel('Backdrop');
    // As the canvas shows it until one is chosen: with no page's surroundings, that is the site's own surface.
    expect(await backdrop.inputValue()).toBe('studio');
    expect(await backdrop.locator('option:checked').textContent()).toBe('Same as the canvas');
    await backdrop.selectOption('checker');
    await expect.poll(async () => (await asked()).length).toBe(6);
    const checker = (
      await page.evaluate<Array<{ surround?: { surface?: Record<string, string> } }>>('window.__asked.map((a) => a.spec)')
    ).slice(3);
    for (const spec of checker) expect(spec.surround?.surface?.['background-image']).toMatch(/conic-gradient/);
    for (const i of [3, 4, 5]) await answer(i);
    await expect.poll(released).toEqual(['k0aaaaaaaaaaaaaaaa', 'k1aaaaaaaaaaaaaaaa', 'k2aaaaaaaaaaaaaaaa']);
    // The canvas's own preview is not the board's: its view keeps no surroundings of the board's.
    expect(await page.evaluate('window.store.getState().definitionMode.studio.boardSurface')).toBe('checker');
    await backdrop.selectOption('site');
    await expect.poll(async () => (await asked()).length).toBe(9);
    expect((await asked()).slice(6).every((spec) => !('surround' in spec))).toBe(true);
  });

  it('compares two variants in a grid, a frame for each pair, and choosing one shows both on the canvas (#4534)', async () => {
    await open();
    await expect.poll(async () => (await asked()).length).toBe(3);
    await page.getByRole('radio', { name: 'Grid' }).click();
    await expect.poll(async () => (await asked()).length).toBe(9);
    expect((await asked()).slice(3).map((spec) => spec.variants ?? {})).toEqual([
      {},
      { size: 'lg' },
      { tone: 'o1' },
      { tone: 'o1', size: 'lg' },
      { tone: 'o2' },
      { tone: 'o2', size: 'lg' }
    ]);
    expect(await page.getByLabel('Across').inputValue()).toBe('size');
    // Every pair fits in the grid: nothing is counted as left out.
    expect(await page.getByTestId('studio-board-grid-hidden').count()).toBe(0);
    await page.getByRole('button', { name: /^Show Soft, Large on the canvas/ }).click();
    await page.getByTestId('studio-board').waitFor({ state: 'detached' });
    expect(await page.evaluate('window.store.getState().definitionMode.studio.variants')).toEqual({ tone: 'o1', size: 'lg' });
    // The look styled on Tone gives way to the option chosen there.
    expect(await page.evaluate('window.store.getState().variantStyle')).toBeNull();
  });

  it('keeps a grid’s frames readable at Fit all on a narrow board, each cell named for the eye by its headers (#5237)', async () => {
    await open();
    // A board as narrow as one between the Layers and Inspector panels: every column squeezed across it would draw a
    // 1280 px frame at a sixth of its size.
    await page.evaluate(`document.querySelector('#root > div').style.width = '600px'`);
    await page.getByRole('radio', { name: 'Grid' }).click();
    await expect.poll(async () => (await asked()).length).toBe(9);
    for (const i of [3, 4, 5, 6, 7, 8]) await answer(i);
    const scales = () =>
      page.evaluate<number[]>(
        `[...document.querySelectorAll('[data-studio-board-option] iframe')].map((el) => Number(/scale\\(([\\d.]+)\\)/.exec(el.style.transform)?.[1] ?? 0))`
      );
    await expect.poll(async () => (await scales()).length).toBe(6);
    await expect.poll(async () => Math.min(...(await scales()))).toBeGreaterThanOrEqual(0.3);
    // The row's name is on its left and the column's over it: the cell's button shows neither again, and still says both.
    const cell = page.getByRole('button', { name: /^Show Soft, Large on the canvas/ });
    expect((await cell.textContent())?.trim()).toBe('');
    // The look styled on Tone is the one the canvas shows.
    expect(await page.getByRole('button', { name: /^Bold, Medium, on the canvas now/ }).textContent()).toBe('On canvas');
  });

  it('pans a grid wider than the board under its names, which stay in view, and keeps the heading on one line (#5237)', async () => {
    await open();
    await page.addStyleTag({ path: resolve('src/renderer/src/panels/StudioBoard.css') });
    await page.evaluate(`document.querySelector('#root > div').style.width = '600px'`);
    await page.getByRole('radio', { name: 'Grid' }).click();
    await expect.poll(async () => (await asked()).length).toBe(9);
    for (const i of [3, 4, 5, 6, 7, 8]) await answer(i);
    await expect.poll(() => frames().count()).toBe(6);
    /** Each of the board's parts, against the list's own box: its left, top, right and bottom. */
    const at = () =>
      page.evaluate<Record<string, { x: number; y: number; r: number; b: number }>>(`(() => {
        const list = document.querySelector('.studio-board-grid').getBoundingClientRect();
        const of = (sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: Math.round(r.left - list.left), y: Math.round(r.top - list.top), r: Math.round(r.right - list.left), b: Math.round(r.bottom - list.top) }; };
        return {
          corner: of('.studio-board-corner'), col: of('.studio-board-colhead'), colName: of('.studio-board-colhead .studio-board-name'),
          row: of('.studio-board-rowhead'), rowName: of('.studio-board-rowhead .studio-board-name'), card: of('.studio-board-card'),
          badge: of('.studio-board-badge')
        };
      })()`);
    expect(
      await page.evaluate(`(() => { const l = document.querySelector('.studio-board-grid'); return l.scrollWidth > l.clientWidth; })()`)
    ).toBe(true);
    const before = await at();
    expect([before.corner.x, before.corner.y, before.row.x, before.col.y]).toEqual([0, 0, 0, 0]);
    await page.evaluate(`document.querySelector('.studio-board-grid').scrollTo(200, 120)`);
    await expect.poll(async () => (await at()).card.x).toBe(before.card.x - 200);
    const panned = await at();
    // The corner stays where it was; the column's name keeps the top and follows its column; the row's keeps the start
    // and follows its row.
    expect(panned.corner).toEqual(before.corner);
    expect([panned.col.x, panned.col.y]).toEqual([before.col.x - 200, before.col.y]);
    expect([panned.row.x, panned.row.y]).toEqual([before.row.x, before.row.y - 120]);
    // The first column, half under the rows' names, still shows its name, and the frame on the canvas its badge, clear
    // of them; the first row its name, clear of the columns'.
    expect(panned.card.r).toBeGreaterThan(panned.row.r);
    expect(panned.colName.x).toBeGreaterThanOrEqual(panned.row.r);
    expect(panned.badge.x).toBeGreaterThanOrEqual(panned.row.r);
    expect(panned.rowName.y).toBeGreaterThanOrEqual(panned.col.b);
    // Frames pass under the names and the gaps between them: what shows at the list's top and start is a name.
    const under = (x: number, y: number) =>
      page.evaluate<string>(`(() => {
        const list = document.querySelector('.studio-board-grid').getBoundingClientRect();
        return document.elementFromPoint(list.left + ${x}, list.top + ${y})?.className ?? '';
      })()`);
    expect(await under(4, 4)).toContain('studio-board-corner');
    expect(await under(panned.card.r + 8, panned.col.b - 2)).toContain('studio-board-colhead');
    expect(await under(panned.row.r - 2, panned.col.b + 40)).toContain('studio-board-rowhead');
    // A frame reached from the keyboard under the names scrolls clear of them, ring and all.
    await page.getByRole('button', { name: /^Show Soft, Large on the canvas/ }).focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    expect(await page.evaluate(`document.activeElement.getAttribute('aria-label')`)).toBe('Show Plain, Medium on the canvas');
    const focused = await at();
    expect(focused.card.y - 6).toBeGreaterThanOrEqual(focused.col.b);
    expect(focused.card.x - 6).toBeGreaterThanOrEqual(focused.row.r);
    // The heading's title and pickers share its first line, with the close button at its end.
    const line = await page.evaluate<Array<{ mid: number; right: number }>>(`[
      document.querySelector('.studio-board-title'),
      document.querySelector('label[for$="-axis"]'),
      document.querySelector('label[for$="-across"]'),
      document.querySelector('[aria-label="Close the board"]'),
      document.querySelector('.studio-board-head')
    ].map((el) => { const r = el.getBoundingClientRect(); return { mid: Math.round(r.top + r.height / 2), right: Math.round(r.right) }; })`);
    const [title, down, across, close, head] = line;
    for (const el of [down, across, close]) expect(Math.abs(el.mid - title.mid)).toBeLessThanOrEqual(6);
    expect(head.right - close.right).toBeLessThanOrEqual(12);
  });

  it('keeps focus on the board when the frame it was on goes (#4534)', async () => {
    await open();
    await page.getByRole('radio', { name: 'Grid' }).click();
    await page.getByRole('button', { name: /^Show Soft, Large on the canvas/ }).focus();
    // Back to rows (as an Undo leaving one variant does): the grid's frames go, the one focused with them.
    await page.evaluate(
      'window.store.setState((s) => ({ definitionMode: { ...s.definitionMode, studio: { ...s.definitionMode.studio, boardAcross: undefined } } }))'
    );
    await expect.poll(() => page.evaluate('document.activeElement?.getAttribute("data-testid")')).toBe('studio-board');
  });
});
