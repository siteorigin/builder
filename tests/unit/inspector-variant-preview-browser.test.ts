/**
 * A design's options in the Inspector's Design section show on the canvas as the author points at them or moves to them
 * with the keys, before anything is chosen (#4595): nothing is saved until a click or Enter, Escape and Tab change
 * nothing, and the option chosen is kept on the page from before its save goes until it is handed to the save's
 * revision. The real Inspector, store and list run in a real browser over a project the engine made; the canvas is a
 * stand-in that records what the page would be told.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { makeInstance } from '@engine/install';
import { tok } from '@catalogue/dsl';
import { foundationDesign, type DesignSpec } from './fixtures/packs';
// The Inspector is bundled from a string below, which Vitest's import graph can't see: these let a change to it pick this test.
import '../../src/renderer/src/panels/Inspector.tsx?raw';
import '../../src/renderer/src/components/OptionSelect.tsx?raw';
import '../../src/renderer/src/lib/variant-preview.ts?raw';
import.meta.glob('../../src/renderer/src/panels/inspector/*', { query: '?raw', eager: true });

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://inspector-variant-preview.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { setVariantPreviewSink, variantReply } from ${renderer('lib/variant-preview')};`,
  `import { keepViewValid } from ${JSON.stringify(resolve('src/shared/model'))};`,
  `import { applyOperations } from ${JSON.stringify(resolve('src/pipeline/apply'))};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'window.packs = (list) => registerPacks(list);',
  "const root = createRoot(document.getElementById('root'));",
  // What the canvas is told, in order, each with the number of edits sent by then; the page answers each option shown.
  'window.told = [];',
  'window.batches = [];',
  'setVariantPreviewSink({',
  "  show: (id, seq, show, hold) => { window.told.push({ what: 'show', id, seq, cls: show.cls, hold, sent: window.batches.length }); setTimeout(() => variantReply({ id, answer: seq }), 0); return true; },",
  "  handoff: (id, seq, revision) => window.told.push({ what: 'handoff', id, seq, revision }),",
  "  clear: (id, seq) => window.told.push({ what: 'clear', id, seq })",
  '});',
  'window.engineApply = async (batch) => {',
  '  window.batches.push(batch);',
  '  const r = applyOperations(useStore.getState().snapshot.state, batch.operations);',
  '  const s = useStore.getState();',
  '  flushSync(() => useStore.setState({ snapshot: { ...s.snapshot, revision: 7, state: r.state }, ...keepViewValid(r.state, s) }));',
  '  return { ok: true, revision: 7, results: r.results };',
  '};',
  'window.readOnly = () => flushSync(() => useStore.setState((st) => ({ snapshot: { ...st.snapshot, readOnly: true } })));',
  'window.show = (state, patch) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', revision: 1, state }, pageId: state.site.homePageId, selection: null, leftTab: 'posts', postView: 'write', mode: 'edit', post: null, postPreviewAt: null, seoSubject: null, ...patch }));",
  "  flushSync(() => root.render(h('div', { id: 'dock-panel-inspect' }, h(Inspector))));",
  '};'
].join('\n');

/** The preload bridge: an edit goes to the engine, and every other call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'project.apply' ? window.engineApply(args[0]) : any(''))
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
        name: 'inspector-variant-preview',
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

/** A card grid with a layout axis, placed on Home. */
const GRID: DesignSpec = {
  componentId: 'cards.grid',
  name: 'Cards',
  properties: {},
  parts: { root: { nodeId: 'root', label: 'Cards' }, grid: { nodeId: 'grid', label: 'Card grid' } },
  variantAxes: {
    layout: {
      label: 'Layout',
      default: 'three',
      options: {
        three: { label: 'Three columns' },
        two: { label: 'Two columns', styles: { grid: { desktop: { columns: 2 } } } },
        four: { label: 'Four columns', styles: { grid: { desktop: { columns: 4 } } } }
      }
    },
    tone: {
      label: 'Tone',
      default: 'default',
      options: {
        default: { label: 'Default' },
        inverse: { label: 'Dark', styles: { root: { base: { background: tok('color.inverse') } } } }
      }
    }
  },
  build: (b) =>
    b.el('root', 'section', { name: 'Cards' }, [b.el('grid', 'ul', { name: 'Card grid', styles: { base: { layout: 'grid' } } }, [])])
};

function project() {
  const s: ProjectState = createStarterState('blank', 'Expo', false);
  const def = foundationDesign(GRID);
  s.components[def.id] = def;
  const node = makeInstance(def, {});
  const home = s.pages[s.site.homePageId];
  home.nodes[node.id] = node;
  home.rootIds.push(node.id);
  return { s, nodeId: node.id, home: s.site.homePageId, cls: (o: string) => `so-foundation-cards-grid--layout-${o}` };
}

type Told = { what: string; id: string; seq: number; cls?: string; hold?: boolean; sent?: number; revision?: number };

describe.skipIf(!browserInstalled)('a design’s options shown on the canvas before they are chosen (#4595)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const { s, nodeId, home, cls } = project();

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
    await page.evaluate(([state, p]) => (globalThis as unknown as { show: (s: unknown, p: unknown) => void }).show(state, p), [
      s,
      { leftTab: null, pageId: home, selection: { owner: { kind: 'page', id: home }, instancePath: [], nodeId } }
    ] as const);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const layout = () => page.getByRole('combobox', { name: /^Layout/ });
  const option = (name: string) => page.getByRole('listbox', { name: 'Layout' }).getByRole('option', { name });
  const told = () => page.evaluate(() => (globalThis as unknown as { told: Told[] }).told);
  const sent = () => page.evaluate(() => (globalThis as unknown as { batches: unknown[] }).batches.length);
  const shown = async () => (await told()).filter((t) => t.what === 'show');

  it('shows the option the pointer is on, and a click chooses it, kept on the page from before its save', async () => {
    await expect.poll(() => layout().textContent()).toContain('Three columns');
    await layout().click();
    await option('Four columns').hover();
    await expect.poll(async () => (await shown()).at(-1)?.cls).toBe(cls('four'));
    await option('Two columns').hover();
    await expect.poll(async () => (await shown()).at(-1)?.cls).toBe(cls('two'));
    // Pointed at only: nothing saved, nothing kept.
    expect(await sent()).toBe(0);
    expect((await shown()).every((t) => !t.hold)).toBe(true);
    await option('Two columns').click();
    await expect.poll(sent).toBe(1);
    const batch = await page.evaluate(() => (globalThis as unknown as { batches: Array<{ operations: unknown[] }> }).batches[0]);
    expect(batch.operations).toEqual([
      { type: 'instance.setVariant', owner: { kind: 'page', id: home }, nodeId, axis: 'layout', variant: 'two' }
    ]);
    const all = await told();
    const hold = all.find((t) => t.what === 'show' && t.hold)!;
    // Kept as chosen before the save went and before the option pointed at came off, then handed to the save's revision.
    expect(hold).toMatchObject({ cls: cls('two'), sent: 0 });
    const lastHover = all.filter((t) => t.what === 'show' && !t.hold).at(-1)!;
    expect(all.findIndex((t) => t === hold)).toBeLessThan(all.findIndex((t) => t.what === 'clear' && t.seq === lastHover.seq));
    await expect
      .poll(async () => (await told()).find((t) => t.what === 'handoff'))
      .toMatchObject({ id: hold.id, seq: hold.seq, revision: 7 });
    await expect.poll(() => layout().textContent()).toContain('Two columns');
  });

  it('shows the option the keys move to, and Escape closes the list with nothing saved and the option taken off', async () => {
    await layout().focus();
    await page.keyboard.press('ArrowDown');
    // Opened at the option chosen: that one shows (as it already is).
    await expect.poll(async () => (await shown()).at(-1)?.cls).toBe(cls('three'));
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await shown()).at(-1)?.cls).toBe(cls('two'));
    const last = (await shown()).at(-1)!;
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await told()).at(-1)).toMatchObject({ what: 'clear', seq: last.seq });
    expect(await sent()).toBe(0);
    await expect.poll(() => layout().getAttribute('aria-expanded')).toBe('false');
    expect(await layout().textContent()).toContain('Three columns');
  });

  it('chooses nothing on Tab, even an option the keys moved to', async () => {
    await layout().focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => (await shown()).at(-1)?.cls).toBe(cls('two'));
    await page.keyboard.press('Tab');
    await expect.poll(async () => (await told()).at(-1)?.what).toBe('clear');
    expect(await sent()).toBe(0);
    expect(await layout().textContent()).toContain('Three columns');
  });

  it('chooses with Enter', async () => {
    await layout().focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('End');
    await expect.poll(async () => (await shown()).at(-1)?.cls).toBe(cls('four'));
    expect(await sent()).toBe(0);
    await page.keyboard.press('Enter');
    await expect.poll(sent).toBe(1);
    expect((await told()).find((t) => t.what === 'show' && t.hold)?.cls).toBe(cls('four'));
  });

  it('offers no change in a project open read-only', async () => {
    await page.evaluate(() => (globalThis as unknown as { readOnly: () => void }).readOnly());
    await expect.poll(() => layout().isDisabled()).toBe(true);
  });
});
