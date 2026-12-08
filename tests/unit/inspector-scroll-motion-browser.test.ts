/**
 * The Inspector's Scroll motion control (#5054): a page's ordinary container can rise with the scroll, chosen, tuned
 * and removed there, each change one `node.setScrollMotion` edit. A container with an entrance of its own is offered no
 * rise until that entrance is cleared, and one that rises is offered no entrance; a container in a list, a slot or a
 * design is offered nothing. The real Inspector and store run in a real browser, over a project the engine made.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ElementNode, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { withoutThemeMotion } from './fixtures/packs';

// What these tests check stands apart from the motion style Foundation gives a site without its own (#3510).
withoutThemeMotion();

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://inspector-scroll-motion.test';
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
    // An edit is kept for the test to read, and never answered.
    apply: (_, __, args) => (path === 'project.apply' ? (window.calls.push(args), new Promise(() => {})) : any(''))
  });
  window.calls = [];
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
        name: 'inspector-scroll-motion',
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

const apply = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;

/** Home of the business starter with a top-level container, a container inside it, and a container in a list. */
function project() {
  const s0 = createStarterState('business', 'Rise Studio', false);
  const home = s0.site.homePageId;
  const owner: OwnerRef = { kind: 'page', id: home };
  const outer = applyOperations(s0, [{ type: 'node.insert', owner, parentId: null, index: 0, primitive: 'container' } as EditOperation]);
  const box = outer.results[0].nodeId as string;
  const inner = applyOperations(outer.state, [{ type: 'node.insert', owner, parentId: box, primitive: 'container' } as EditOperation]);
  const nested = inner.results[0].nodeId as string;
  // A list under the container, by hand: only where its item sits matters here.
  const s = structuredClone(inner.state);
  const tree = s.pages[home];
  tree.nodes.n_loop = { id: 'n_loop', kind: 'repeat', list: { $query: { collectionId: 'posts' } }, children: ['n_item'] } as never;
  tree.nodes.n_item = { id: 'n_item', kind: 'element', tag: 'div', children: [] } as never;
  (tree.nodes[box] as ElementNode).children.push('n_loop');
  return { s, home, owner, box, nested, item: 'n_item' };
}

const RISE = { preset: 'rise', distance: 24, start: 0, end: 80 };

describe.skipIf(!browserInstalled)('scroll motion in the Inspector (#5054)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const { s, home, owner, box, nested, item } = project();
  const rising = apply(s, { type: 'node.setScrollMotion', owner: { kind: 'page', id: home }, nodeId: box, motion: RISE } as EditOperation);
  const lifting = apply(s, { type: 'node.setContent', owner, nodeId: box, field: 'appear', value: 'lift' });

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 800, height: 1400 } });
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
    await page.evaluate(() => localStorage.setItem('section:prim-advanced', '1'));
    await page.evaluate((list) => (globalThis as unknown as { packs: (l: unknown) => void }).packs(list), listThemes() as unknown);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const show = (state: ProjectState, nodeId: string) =>
    page.evaluate(
      ([st, sel]) => (globalThis as unknown as { show: (a: unknown, b: unknown) => void }).show(st, { leftTab: null, selection: sel }),
      [state, { owner, instancePath: [], nodeId }] as const
    );
  const motion = () => page.getByRole('combobox', { name: 'Scroll motion', exact: true });
  const entrance = () => page.getByRole('combobox', { name: 'Entrance', exact: true });
  const number = (name: string) => page.getByRole('textbox', { name, exact: true });
  /** The edits sent since the last call, one list of operations each. */
  const sent = () => page.evaluate<unknown[][]>('window.calls.map((c) => c[0].operations)');
  const reset = () => page.evaluate('window.calls.length = 0');
  const optionsOf = (select: ReturnType<typeof motion>) =>
    select.locator('option').evaluateAll((os) => os.map((o) => ({ label: o.textContent, disabled: (o as HTMLOptionElement).disabled })));
  /** The summary line a closed Advanced section shows, as part of its button's name. */
  const summary = () => page.getByRole('button', { name: /^Advanced/ }).innerText();

  it('offers Rise on a top-level container and on one inside it, and sets the default rise in one edit', async () => {
    for (const id of [box, nested]) {
      await show(s, id);
      await reset();
      expect(await motion().inputValue()).toBe('');
      expect(await optionsOf(motion())).toEqual([
        { label: 'None', disabled: false },
        { label: 'Rise', disabled: false }
      ]);
      await expect.poll(() => number('Distance (px)').count()).toBe(0);
      await motion().selectOption('rise');
      await expect.poll(sent).toEqual([[{ type: 'node.setScrollMotion', owner, nodeId: id, motion: RISE }]]);
    }
  });

  it('shows the saved rise, edits each number as one edit holding the others, and refuses what can’t be saved', async () => {
    await show(rising, box);
    await reset();
    expect(await motion().inputValue()).toBe('rise');
    expect(await number('Distance (px)').inputValue()).toBe('24');
    expect(await number('Start (%)').inputValue()).toBe('0');
    expect(await number('End (%)').inputValue()).toBe('80');

    // Nothing is sent while typing, only on Enter.
    await number('Distance (px)').fill('40');
    expect(await sent()).toEqual([]);
    await number('Distance (px)').press('Enter');
    await expect.poll(sent).toHaveLength(1);
    // Start typed before the first save comes back keeps the new distance.
    await number('Start (%)').fill('20%');
    await number('Start (%)').press('Enter');
    await expect.poll(sent).toHaveLength(2);
    expect((await sent()).map((ops) => (ops[0] as { motion: unknown }).motion)).toEqual([
      { ...RISE, distance: 40 },
      { ...RISE, distance: 40, start: 20 }
    ]);

    // Out of range, not a whole number, or an end before the start: refused, said why, and never sent.
    await reset();
    for (const [name, text, why] of [
      ['Distance (px)', '65', /from 1 to 64/],
      ['Distance (px)', '2.5', /whole number of pixels/],
      ['End (%)', '20', /End after it starts, above 20%/],
      ['End (%)', '101', /from 0 to 100/]
    ] as const) {
      await number(name).fill(text);
      await number(name).press('Enter');
      await expect(page.getByText(why)).toBeVisible();
      await number(name).press('Escape');
    }
    expect(await sent()).toEqual([]);
    // An unchanged value sends nothing.
    await number('Distance (px)').fill('24');
    await number('Distance (px)').press('Enter');
    expect(await sent()).toEqual([]);
  });

  it('removes the rise in one edit, and names it in the Advanced summary while it plays', async () => {
    await show(rising, box);
    await reset();
    expect(await summary()).toContain('Rise on scroll');
    await motion().selectOption('');
    await expect.poll(sent).toEqual([[{ type: 'node.setScrollMotion', owner, nodeId: box, motion: null }]]);
  });

  it('offers no rise to a container with an entrance of its own, and clears that entrance in one edit', async () => {
    await show(lifting, box);
    await reset();
    expect(await optionsOf(motion())).toEqual([
      { label: 'None', disabled: false },
      { label: 'Rise', disabled: true }
    ]);
    await expect(page.getByText(/has the lift entrance, set here/)).toBeVisible();
    await page.getByRole('button', { name: 'Clear entrance', exact: true }).click();
    await expect.poll(sent).toEqual([[{ type: 'node.setContent', owner, nodeId: box, field: 'appear', value: null }]]);
    // A site's motion style is no conflict: a rise takes the place of the entrance it gives.
    const site = apply(s, { type: 'token.setMotion', motion: { entrance: 'lift', speed: 'standard' } });
    await show(site, box);
    expect((await optionsOf(motion()))[1]).toEqual({ label: 'Rise', disabled: false });
  });

  it('offers no entrance to a container that rises, and removes its scroll motion in one edit', async () => {
    await show(rising, box);
    await reset();
    expect(await optionsOf(entrance())).toEqual([
      { label: 'Follow (no entrance)', disabled: false },
      { label: 'None', disabled: false },
      { label: 'Fade', disabled: true },
      { label: 'Lift', disabled: true },
      { label: 'Subtle scale', disabled: true }
    ]);
    await expect(page.getByText(/rises with the scroll\. A container enters once/)).toBeVisible();
    await page.getByRole('button', { name: 'Remove scroll motion', exact: true }).click();
    await expect.poll(sent).toEqual([[{ type: 'node.setScrollMotion', owner, nodeId: box, motion: null }]]);
  });

  it('offers nothing in a list, and only removal of a rise left there', async () => {
    await show(s, item);
    await expect(entrance()).toBeVisible();
    expect(await motion().count()).toBe(0);
    const left = structuredClone(s);
    (left.pages[home].nodes[item] as ElementNode).scrollMotion = RISE as never;
    await show(left, item);
    await reset();
    await expect(page.getByText(/Kept, but it doesn’t play here/)).toBeVisible();
    expect(await motion().isDisabled()).toBe(true);
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect.poll(sent).toEqual([[{ type: 'node.setScrollMotion', owner, nodeId: item, motion: null }]]);
  });
});
