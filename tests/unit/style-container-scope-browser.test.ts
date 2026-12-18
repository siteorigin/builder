/**
 * Container width styles from the Inspector (#2339): the Container width menu beside the screen sizes (#4139) offers
 * Narrow, Medium and Wide containers, and in one of them a property's value is seen, set, changed and cleared, on an
 * element and on a placement, with the operations the Inspector sends going through the engine. The real Inspector and
 * store run in a real browser, over a project the engine made.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { InstanceNode, ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { PANEL_LIMITS } from '../../src/renderer/src/lib/layout';
import { containerSite } from './container-queries';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://style-container-scope.test';
const read = (path: string) => readFileSync(resolve('src/renderer/src', `${path}.css`), 'utf8');
const LAYERS = /^@layer [\w, ]+;$/m.exec(read('styles/index'))?.[0] ?? '';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { useStore, setOverlay, queryKey } from ${renderer('store')};`,
  `import { keepViewValid } from ${JSON.stringify(resolve('src/shared/model'))};`,
  `import { applyOperations } from ${JSON.stringify(resolve('src/pipeline/apply'))};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'window.packs = (list) => registerPacks(list);',
  "const root = createRoot(document.getElementById('root'));",
  // Every edit the Inspector sends is recorded and applied by the engine, as the editor's project process does.
  'window.sent = [];',
  'window.engineApply = async ({ operations }) => {',
  '  window.sent.push(...operations);',
  '  const r = applyOperations(useStore.getState().snapshot.state, operations);',
  '  const s = useStore.getState();',
  '  const revision = s.snapshot.revision + 1;',
  '  flushSync(() => useStore.setState({ snapshot: { ...s.snapshot, revision, state: r.state }, ...keepViewValid(r.state, s) }));',
  '  return { ok: true, revision, results: r.results };',
  '};',
  'window.project = () => useStore.getState().snapshot.state;',
  'window.scope = () => useStore.getState().styleScope;',
  'window.styleState = () => useStore.getState().styleState;',
  // What the page reports of the query container around the selection (rects.js queryWidthOf), keyed to `ref`.
  'window.measure = (ref, width) => flushSync(() => setOverlay({ queryWidth: { key: queryKey(ref), width } }));',
  'window.previewWidth = (viewport) => flushSync(() => useStore.setState({ viewport }));',
  'window.show = (state, selection) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', revision: 1, state }, pageId: state.site.homePageId, selection, mode: 'edit', styleScope: 'base', styleState: null, viewport: 1280 }));",
  "  flushSync(() => root.render(h('div', { id: 'dock-panel-inspect' }, h(Inspector))));",
  '};'
].join('\n');

/** The preload bridge: an edit goes to the engine, and every other call answers nothing. Style sections start open. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'project.apply' ? window.engineApply(args[0]) : any(''))
  });
  window.builder = any('');
  for (const id of ['style', 'prim-style', 'part-style']) localStorage.setItem('section:' + id, '1');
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
        name: 'style-container-scope',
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

/**
 * The container site, with the page's wide column given a value for a narrow container, as the assistant sets one,
 * and hidden on phones (so its Hidden row shows under All sizes).
 */
function fixture() {
  const site = containerSite();
  const owner = { kind: 'page' as const, id: site.s.site.homePageId };
  const s = applyOperations(site.s, [
    { type: 'node.setStyle', owner, nodeId: 'n_main', scope: 'base', property: 'opacity', value: 0.9 },
    { type: 'node.setStyle', owner, nodeId: 'n_main', scope: 'cq-narrow', property: 'opacity', value: 0.5 },
    { type: 'node.setStyle', owner, nodeId: 'n_main', scope: 'phone', property: 'hidden', value: true }
  ]).state;
  // A static heading, an unlinked picture and a button beside the columns (#4047), and a heading that already holds a
  // focus rule for a narrow container.
  const home = s.pages[s.site.homePageId];
  home.nodes.n_head = { id: 'n_head', kind: 'text', tag: 'h2', text: 'Welcome' };
  home.nodes.n_pic = { id: 'n_pic', kind: 'image', image: { assetId: null, alt: '' } };
  home.nodes.n_btn = {
    id: 'n_btn',
    kind: 'link',
    link: { type: 'url', target: 'https://example.com/' },
    label: 'Go',
    appearance: 'primary'
  };
  home.nodes.n_icon = { id: 'n_icon', kind: 'icon', icon: 'star' };
  home.nodes.n_focused = {
    id: 'n_focused',
    kind: 'text',
    tag: 'h3',
    text: 'Focused',
    styles: { 'cq-narrow:focus': { color: '#ff0000' } }
  };
  home.rootIds.push('n_head', 'n_pic', 'n_btn', 'n_icon', 'n_focused');
  return { s, owner, sideCard: site.columns.sideCard.id };
}

describe.skipIf(!browserInstalled)('container width styles in the Inspector (#2339)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const { s, owner, sideCard } = fixture();

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    // Tall enough for the whole panel: without the app's stylesheets an open menu sits in the page's flow, after it.
    context = await browser.newContext({ viewport: { width: 420, height: 2400 } });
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

  type Editor = { show: (s: unknown, sel: unknown) => void; project: () => ProjectState; scope: () => string; sent: EditOperation[] };
  const show = (nodeId: string) =>
    page.evaluate(([state, sel]) => (globalThis as unknown as Editor).show(state, sel), [s, { owner, instancePath: [], nodeId }] as const);
  const project = () => page.evaluate(() => (globalThis as unknown as Editor).project());
  const sent = () => page.evaluate(() => (globalThis as unknown as Editor).sent);
  const home = (p: ProjectState) => p.pages[p.site.homePageId];
  const scopes = () => page.getByRole('radiogroup', { name: 'Edit styles for' });
  const row = (prop: string) => page.locator(`.style-row[data-prop="${prop}"]`);
  type Measured = { measure: (ref: unknown, width: number | null) => void; styleState: () => string | null };
  const measure = (nodeId: string, width: number | null) =>
    page.evaluate(([sel, w]) => (globalThis as unknown as Measured).measure(sel, w), [{ owner, instancePath: [], nodeId }, width] as const);
  /** A container width, from the Container width menu beside the sizes. */
  const chooseContainer = async (name: RegExp) => {
    await page.locator('.style-container-trigger').click();
    await page.getByRole('menuitemradio', { name }).click();
  };

  it('names Column sizes where it beats the All sizes column count in the previewed size (#6506)', async () => {
    const styled = applyOperations(
      s,
      (
        [
          ['base', 'layout', 'grid'],
          ['base', 'gridTemplate', '1fr 1fr'],
          ['phone', 'gridTemplate', '1fr 1fr'],
          ['base', 'columns', 1]
        ] as const
      ).map(([scope, property, value]) => ({ type: 'node.setStyle' as const, owner, nodeId: 'n_main', scope, property, value }))
    ).state;
    await page.evaluate(([state, sel]) => (globalThis as unknown as Editor).show(state, sel), [
      styled,
      { owner, instancePath: [], nodeId: 'n_main' }
    ] as const);
    await expect.poll(() => row('columns').textContent()).toContain('Desktop preview uses Column sizes instead');
    expect(await row('columns').textContent()).toContain('Phone uses Column sizes instead');
    // On a phone, its own column sizes are what show: they are named once, as the preview's.
    await page.evaluate(() => (globalThis as unknown as { previewWidth: (w: number) => void }).previewWidth(390));
    await expect.poll(() => row('columns').textContent()).toContain('Phone preview uses Column sizes instead');
    expect(await row('columns').textContent()).not.toContain('Desktop');
  });

  it('gives a column count that controls the preview no warning (#6506)', async () => {
    const styled = applyOperations(
      s,
      (
        [
          ['base', 'layout', 'grid'],
          ['base', 'gridTemplate', '1fr 1fr'],
          ['base', 'columns', 1]
        ] as const
      ).map(([scope, property, value]) => ({ type: 'node.setStyle' as const, owner, nodeId: 'n_main', scope, property, value }))
    ).state;
    await page.evaluate(([state, sel]) => (globalThis as unknown as Editor).show(state, sel), [
      styled,
      { owner, instancePath: [], nodeId: 'n_main' }
    ] as const);
    await expect.poll(() => row('columns').textContent()).toContain('Desktop preview uses Column sizes instead');
    // Column sizes for All sizes apply from tablet up: on a phone the count is what shows.
    await page.evaluate(() => (globalThis as unknown as { previewWidth: (w: number) => void }).previewWidth(390));
    await expect.poll(() => row('columns').textContent()).not.toContain('uses Column sizes');
  });

  it('says nothing of Column sizes where the preview lays out no grid (#6506)', async () => {
    const styled = applyOperations(
      s,
      (
        [
          ['base', 'layout', 'grid'],
          ['desktop', 'layout', 'block'],
          ['base', 'gridTemplate', '1fr 1fr'],
          ['base', 'columns', 1]
        ] as const
      ).map(([scope, property, value]) => ({ type: 'node.setStyle' as const, owner, nodeId: 'n_main', scope, property, value }))
    ).state;
    await page.evaluate(([state, sel]) => (globalThis as unknown as Editor).show(state, sel), [
      styled,
      { owner, instancePath: [], nodeId: 'n_main' }
    ] as const);
    await row('columns').waitFor();
    expect(await row('columns').textContent()).not.toContain('uses Column sizes');
  });

  it('offers each container width in a menu beside the screen sizes, marking the one that holds changes', async () => {
    await show('n_main');
    // The screen sizes are the radiogroup; the container widths are a menu beside it (#4139).
    const names = await Promise.all((await scopes().getByRole('radio').all()).map((r) => r.getAttribute('aria-label')));
    expect(names).toEqual([expect.stringMatching(/^All sizes/), 'Wide', 'Desktop', 'Tablet', 'Phone, has its own changes']);
    // A size tray, as the toolbar's is: its look hangs on the class (#7030).
    expect((await scopes().getAttribute('class'))?.split(' ')).toContain('sizes');
    const trigger = page.locator('.style-container-trigger');
    // Named by the app's tooltip, not a native title, and marked while a width holds changes.
    expect(await trigger.getAttribute('title')).toBeNull();
    expect(await trigger.getAttribute('aria-label')).toBe('Container width, any width, Narrow has changes');
    expect(await trigger.locator('.style-scope-dot').count()).toBe(1);
    await trigger.hover();
    await expect.poll(() => page.locator('.tip').innerText()).toMatch(/Container width[\s\S]*Narrow has changes/);
    await page.mouse.move(5, 5);

    await trigger.click();
    const narrow = page.getByRole('menuitemradio', { name: /^Narrow container/ });
    expect(await narrow.getAttribute('aria-label')).toBe('Narrow container, under 480px wide, has its own changes');
    expect(await narrow.locator('.menu-dot').count()).toBe(1);
    expect(
      await page
        .getByRole('menuitemradio', { name: /^Medium container/ })
        .locator('.menu-dot')
        .count()
    ).toBe(0);
    expect(await page.getByRole('menuitemradio', { name: /^Any width/ }).getAttribute('aria-checked')).toBe('true');
    const scope = () => page.evaluate(() => (globalThis as unknown as Editor).scope());
    await narrow.click();
    expect(await scope()).toBe('cq-narrow');
    await expect.poll(() => page.locator('.style-scope-note').textContent()).toContain('Narrow container only');
    // No size is chosen while a container width is, and the group keeps one tab stop.
    expect(await scopes().locator('[aria-checked="true"]').count()).toBe(0);
    expect(await scopes().locator('[tabindex="0"]').count()).toBe(1);
    // The button keeps its mark with its own width chosen, and Any width goes back to All sizes.
    expect(await trigger.locator('.style-scope-dot').count()).toBe(1);
    await trigger.click();
    await page.getByRole('menuitemradio', { name: /^Any width/ }).click();
    expect(await scope()).toBe('base');
  });

  it('sets, changes and clears an element’s value for a container width', async () => {
    await show('n_main');
    // Under All sizes the narrow container's value is named on its row.
    await expect
      .poll(() => row('opacity').locator('.style-source').textContent())
      .toContain('Narrow container (under 480px wide) uses 0.5');
    expect(await row('hidden').count()).toBe(1);
    await chooseContainer(/^Narrow container/);
    const field = row('opacity').getByRole('textbox');
    await expect.poll(() => field.inputValue()).toBe('0.5');
    // Hidden stays with the screen sizes: its row, shown under All sizes, is not offered for a container width.
    expect(await row('hidden').count()).toBe(0);
    await field.fill('0.3');
    await field.press('Enter');
    await expect
      .poll(async () => home(await project()).nodes.n_main.styles)
      .toMatchObject({ base: { opacity: 0.9 }, 'cq-narrow': { opacity: 0.3 } });
    expect((await sent()).at(-1)).toMatchObject({
      type: 'node.setStyle',
      nodeId: 'n_main',
      scope: 'cq-narrow',
      property: 'opacity',
      value: 0.3
    });

    // A width with nothing of its own shows what the previewed size gives it, and a value set there stays there.
    await chooseContainer(/^Medium container/);
    await expect.poll(() => field.inputValue()).toBe('');
    expect(await field.getAttribute('placeholder')).toBe('0.9');
    await expect
      .poll(() => row('opacity').locator('.style-source, .sr-only').allTextContents())
      .toEqual(expect.arrayContaining([expect.stringContaining('Narrow container (under 480px wide) uses 0.3')]));
    await field.fill('0.7');
    await field.press('Enter');
    await expect.poll(async () => home(await project()).nodes.n_main.styles?.['cq-medium']).toEqual({ opacity: 0.7 });

    // The row's reset clears that width alone, back to the value the previewed size shows.
    await chooseContainer(/^Narrow container/);
    await row('opacity')
      .getByRole('button', { name: /^Reset Opacity on narrow container to 0\.9 from All sizes/ })
      .click();
    await expect.poll(async () => home(await project()).nodes.n_main.styles).not.toHaveProperty('cq-narrow');
    expect((await sent()).at(-1)).toMatchObject({
      type: 'node.setStyle',
      nodeId: 'n_main',
      scope: 'cq-narrow',
      property: 'opacity',
      value: null
    });
    expect(home(await project()).nodes.n_main.styles).toMatchObject({ base: { opacity: 0.9 }, 'cq-medium': { opacity: 0.7 } });

    // The width's own reset clears every change made for it, and nothing else.
    await chooseContainer(/^Medium container/);
    await page.getByRole('button', { name: 'Reset the change for Medium container' }).click();
    await expect.poll(async () => home(await project()).nodes.n_main.styles).not.toHaveProperty('cq-medium');
    expect((await sent()).at(-1)).toEqual({ type: 'node.resetStyles', owner, nodeId: 'n_main', scope: 'cq-medium' });
    expect(home(await project()).nodes.n_main.styles?.base).toMatchObject({ opacity: 0.9, containerType: 'inline-size' });
  });

  it('sets and clears a placement’s value for a container width over its design’s', async () => {
    await show(sideCard);
    // It sits in the 400px sidebar, a query container, so Container width shows for it once the page says so (#4047).
    await measure(sideCard, 400);
    await chooseContainer(/^Narrow container/);
    const arrange = row('layout').getByRole('combobox', { name: 'Arrange' });
    // Nothing of the placement's own there: the design's narrow container layout (a vertical stack) shows through, over
    // its desktop row.
    const shown = () => arrange.locator('optgroup option[value=""]').textContent();
    await expect.poll(() => arrange.inputValue()).toBe('');
    await expect.poll(shown).toBe('Vertical stack');
    expect(await arrange.locator('optgroup').getAttribute('label')).toBe('From the design');
    await arrange.selectOption('row');
    const overrides = async () => (home(await project()).nodes[sideCard] as InstanceNode).overrides;
    await expect.poll(overrides).toEqual({ root: { 'cq-narrow': { layout: 'row' } } });
    expect((await sent()).at(-1)).toMatchObject({
      type: 'node.setStyle',
      nodeId: sideCard,
      partId: 'root',
      scope: 'cq-narrow',
      property: 'layout',
      value: 'row'
    });
    await arrange.selectOption('');
    await expect.poll(overrides).toBeUndefined();
    await expect.poll(shown).toBe('Vertical stack');
  });

  /** The State menu's choices, as listed. */
  const stateChoices = async () => {
    await page.locator('.style-state-trigger').click();
    const names = await page.getByRole('menuitemradio').allTextContents();
    await page.keyboard.press('Escape');
    return names;
  };

  it('hides Container width where no query container is around the element, behind More style options (#4047)', async () => {
    await show('n_head');
    expect(await page.locator('.style-container-trigger').count()).toBe(0);
    // No report, a report for another element, and a report of no query container all leave it hidden.
    await measure('n_pic', 400);
    expect(await page.locator('.style-container-trigger').count()).toBe(0);
    await measure('n_head', null);
    expect(await page.locator('.style-container-trigger').count()).toBe(0);
    // Asked for, it shows on the same button, which keeps focus.
    const more = page.getByRole('button', { name: 'More style options' });
    await more.click();
    await page.getByRole('menuitem', { name: /^Style by container width/ }).click();
    const trigger = page.locator('.style-container-trigger');
    await expect.poll(() => trigger.count()).toBe(1);
    const focused = () =>
      page.evaluate(
        () =>
          (globalThis as unknown as { document: { activeElement: { className: string } | null } }).document.activeElement?.className ?? ''
      );
    await expect.poll(focused).toContain('style-container-trigger');
    await chooseContainer(/^Narrow container/);
    await expect.poll(() => page.locator('.style-scope-note').textContent()).toContain('Narrow container only');
    // Another element starts without it again.
    await show('n_pic');
    expect(await page.locator('.style-container-trigger').count()).toBe(0);
    expect(await page.getByRole('button', { name: 'More style options' }).count()).toBe(1);
  });

  it.each(['light', 'dark'])('draws More style options as a square with its dots centered, in %s (#7025)', async (appearance) => {
    const css = ['tokens', 'reset', 'primitives'].map((name) => read(`styles/${name}`));
    await page.addStyleTag({ content: [LAYERS, ...css, read('panels/StyleControls')].join('\n') });
    await page.evaluate(
      `document.documentElement.dataset.appearance = '${appearance}'; document.getElementById('root').style.width = '${PANEL_LIMITS.right.min}px'`
    );
    /** The button's size, the space between its edge and the ink of its glyphs, and whether its row holds it. */
    const drawn = (selector: string) =>
      page.evaluate<{ width: number; height: number; space: Record<'left' | 'right' | 'top' | 'bottom', number>; fits: boolean }>(`(() => {
        const button = document.querySelector('${selector}');
        const b = button.getBoundingClientRect();
        const ink = [...button.querySelectorAll('svg > *')].map((el) => el.getBoundingClientRect());
        const row = button.parentElement;
        return {
          width: b.width,
          height: b.height,
          space: {
            left: Math.min(...ink.map((r) => r.left)) - b.left,
            right: b.right - Math.max(...ink.map((r) => r.right)),
            top: Math.min(...ink.map((r) => r.top)) - b.top,
            bottom: b.bottom - Math.max(...ink.map((r) => r.bottom))
          },
          fits: row.scrollWidth <= row.clientWidth
        };
      })()`);
    await show('n_head');
    const more = page.locator('.style-scope-more');
    for (const hovered of [false, true]) {
      if (hovered) await more.hover();
      const { width, height, space, fits } = await drawn('.style-scope-more');
      expect([width, height]).toEqual([28, 28]);
      expect(space.left).toBeCloseTo(space.right, 1);
      expect(space.top).toBeCloseTo(space.bottom, 1);
      expect(fits).toBe(true);
    }
    // Container width, on the same button, keeps the room its glyph and chevron take: 5 + 15 + 2 + 12 + 3.
    await measure('n_head', 400);
    await expect.poll(() => page.locator('.style-container-trigger').count()).toBe(1);
    const container = await drawn('.style-container-trigger');
    expect([container.width, container.height]).toEqual([37, 28]);
    const padding = await page.evaluate<string>(`getComputedStyle(document.querySelector('.style-container-trigger')).paddingInline`);
    expect(padding).toBe('5px 3px');
  });

  it('shows Container width inside a query container, and where the element holds container width rules (#4047)', async () => {
    await show('n_head');
    await measure('n_head', 400);
    await expect.poll(() => page.locator('.style-container-trigger').count()).toBe(1);
    // A range chosen stays offered when the page loses the container, and Any width hides it again.
    await chooseContainer(/^Narrow container/);
    await expect.poll(() => page.locator('.style-scope-note').textContent()).toContain('shown here at 400px');
    await measure('n_head', null);
    await expect.poll(() => page.locator('.style-scope-note').textContent()).toContain('no query container here');
    await chooseContainer(/^Any width/);
    await expect.poll(() => page.locator('.style-container-trigger').count()).toBe(0);
    expect(await page.getByRole('button', { name: 'More style options' }).count()).toBe(1);

    await show('n_focused');
    expect(await page.locator('.style-container-trigger').count()).toBe(1);
    expect(await page.getByRole('button', { name: 'More style options' }).count()).toBe(0);
  });

  it('offers a static heading and picture only hover, and a button focus and pressed too (#4047)', async () => {
    await show('n_head');
    expect(await stateChoices()).toEqual([expect.stringMatching(/^Default/), expect.stringMatching(/^Hover/)]);
    await show('n_pic');
    expect(await stateChoices()).toEqual([expect.stringMatching(/^Default/), expect.stringMatching(/^Hover/)]);
    await show('n_icon');
    expect(await stateChoices()).toEqual([expect.stringMatching(/^Default/), expect.stringMatching(/^Hover/)]);
    await show('n_btn');
    expect(await stateChoices()).toEqual([
      expect.stringMatching(/^Default/),
      expect.stringMatching(/^Hover/),
      expect.stringMatching(/^Focus/),
      expect.stringMatching(/^Active/)
    ]);
    // A heading that already holds a focus rule keeps Focus, so it can be seen and reset.
    await show('n_focused');
    expect(await stateChoices()).toEqual([
      expect.stringMatching(/^Default/),
      expect.stringMatching(/^Hover/),
      expect.stringMatching(/^Focus/)
    ]);
  });
});
