/**
 * A Gallery's rows lead to each picture's focus point (#4094): the Image card of an open row under Images goes, in one
 * step, to that one picture's Image focus in the Gallery's Image part (This image, with its picture in the focus
 * picker, brought in below Style's sticky size band), and a row whose picture has a focus point of its own says so.
 * Team portraits and page cards do the same. The real Inspector, store and stylesheets run in a real browser, in a
 * panel short enough to scroll, over the Business starter with a Gallery, a Team grid and page cards added; the
 * bridge records the edits the Inspector sends.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ElementRef, InstanceNode, ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://list-row-focus.test';
/** Where the preview serves the project's pictures: every one is a 1×1 PNG here. */
const DEV = 'http://preview.list-row-focus.test';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  // The app's stylesheets, which the bundle adds to the page itself: the Inspector's sticky header and size band.
  `import ${JSON.stringify(resolve('src/renderer/src/styles/index.css'))};`,
  'window.packs = (list) => registerPacks(list);',
  'window.store = (patch) => flushSync(() => useStore.setState(patch));',
  'window.selection = () => useStore.getState().selection;',
  'window.styleScope = () => useStore.getState().styleScope;',
  "const root = createRoot(document.getElementById('root'));",
  'window.show = (state, patch, snap) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', dir: '/project', revision: 1, state, history: { canUndo: false, canRedo: false, entries: [] }, diagnostics: [], recoveryNotes: [], aiBusy: false, assetUsage: {}, missingAssets: [], conflicts: [], localState: {}, recentExports: [], ...snap }, pageId: state.site.homePageId, selection: null, leftTab: null, mode: 'edit', post: null, postPreviewAt: null, seoSubject: null, ...patch }));",
  // A docked Inspector short enough that a part's Style scrolls under its sticky header and size band.
  "  flushSync(() => root.render(h('div', { id: 'dock-panel-inspect', className: 'dock-panel', style: { height: '640px', width: '340px' } }, h(Inspector))));",
  '};'
].join('\n');

/** The preload bridge: every call answers nothing, and each batch of edits sent to the project is recorded. */
const BRIDGE = `
  window.sent = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'project.apply') window.sent.push(args[0]);
      return any('');
    }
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
        name: 'list-row-focus',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The Inspector did not bundle');
  return chunk.code;
}

/**
 * The Business starter with its sample pictures and a Gallery, a Team grid and a list of page cards added to Home. The
 * Gallery shows two pictures and a row still waiting for one, with a focus point for every picture, the second
 * picture's own on phones and one kept for the waiting row; the team two portraits; the one page card the picture its
 * page shares.
 */
function project() {
  let state: ProjectState = createStarterState('business', 'Row Focus', true);
  const owner = { kind: 'page' as const, id: state.site.homePageId };
  state = applyOperations(state, [
    { type: 'node.insert', owner, componentId: 'media.gallery', newNodeId: 'n_gallery4094' },
    { type: 'node.insert', owner, componentId: 'team.grid', newNodeId: 'n_team4094' },
    { type: 'node.insert', owner, componentId: 'content.pages', newNodeId: 'n_cards4094' }
  ]).state;
  const placed = (componentId: string) =>
    state.pages[owner.id].nodes[
      { 'media.gallery': 'n_gallery4094', 'team.grid': 'n_team4094', 'content.pages': 'n_cards4094' }[componentId]!
    ] as InstanceNode;
  const assets = Object.values(state.assets.assets).filter((a) => a.kind === 'image');
  const picture = (i: number, alt: string) => ({ assetId: assets[i].id, alt });
  const gallery = placed('media.gallery');
  const team = placed('team.grid');
  const cards = placed('content.pages');
  const other = state.site.pageOrder.find((id) => id !== owner.id)!;
  state.pages[other].seo = { ...state.pages[other].seo, socialImage: assets[4].id };
  const people = (team.props.people as Array<Record<string, unknown>> | undefined) ?? [];
  state = applyOperations(state, [
    {
      type: 'instance.setProp',
      owner,
      nodeId: gallery.id,
      prop: 'images',
      value: [
        { id: 'g1', image: picture(0, 'The studio'), caption: 'Studio', action: 'image', link: { type: 'none', target: '' } },
        { id: 'g2', image: picture(1, 'Ana at the bench'), caption: 'Ana', action: 'image', link: { type: 'none', target: '' } },
        { id: 'g3', image: { assetId: null, alt: '' }, caption: 'Waiting', action: 'image', link: { type: 'none', target: '' } }
      ]
    },
    {
      type: 'instance.setProp',
      owner,
      nodeId: team.id,
      prop: 'people',
      value: [
        { ...people[0], id: 't1', portrait: picture(2, 'Sam') },
        { ...people[1], id: 't2', portrait: picture(3, 'Lee') }
      ]
    },
    { type: 'instance.setProp', owner, nodeId: cards.id, prop: 'items', value: [{ id: 'c1', pageLink: { type: 'page', target: other } }] },
    { type: 'node.setStyle', owner, nodeId: gallery.id, partId: 'image', scope: 'base', property: 'objectPosition', value: '50% 80%' },
    {
      type: 'node.setStyle',
      owner,
      nodeId: gallery.id,
      partId: 'image',
      itemId: 'g2',
      scope: 'phone',
      property: 'objectPosition',
      value: '50% 20%'
    },
    {
      type: 'node.setStyle',
      owner,
      nodeId: gallery.id,
      partId: 'image',
      itemId: 'g3',
      scope: 'base',
      property: 'objectPosition',
      value: '10% 10%'
    }
  ]).state;
  return { state, owner, gallery: placed('media.gallery'), team: placed('team.grid'), cards: placed('content.pages'), assets };
}

/** The label of the way from a row's picture to its focus point. */
const ACTION = 'Set image focus';

describe.skipIf(!browserInstalled)('a list row’s picture leads to its own focus point (#4094)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const { state, owner, gallery, team, cards, assets } = project();

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    // Reduced motion, so the Inspector's scroll to a row lands at once.
    context = await browser.newContext({ viewport: { width: 400, height: 700 }, reducedMotion: 'reduce' });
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

  const show = async (
    selection: ElementRef,
    st: ProjectState = state,
    snap: Record<string, unknown> = {},
    patch: Record<string, unknown> = {}
  ) => {
    await page.evaluate(
      ([st, sel, dev, snap, patch]) =>
        (globalThis as unknown as { show: (a: unknown, b: unknown, c: unknown) => void }).show(
          st,
          { selection: sel, runtime: { state: 'ready', url: dev }, ...patch },
          snap
        ),
      [st, selection, DEV, snap, patch] as const
    );
    await page.locator('[data-section="content"]').waitFor();
  };
  const placement = (node: InstanceNode): ElementRef => ({ owner, instancePath: [], nodeId: node.id });
  const selection = () => page.evaluate(() => (globalThis as unknown as { selection: () => ElementRef | null }).selection());
  /** Whether keyboard focus is inside the Style row for `prop`. */
  const focusedIn = (prop: string) =>
    !!(
      globalThis as unknown as { document: { activeElement: { closest: (s: string) => unknown } | null } }
    ).document.activeElement?.closest(`[data-prop="${prop}"]`);
  /** Opens a list's row in Content, and returns its form. */
  const openRow = async (list: string, itemId: string) => {
    const head = page.locator(`[data-list="${list}"] #list-head-${itemId}`);
    if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
    const body = page.locator(`#list-item-${itemId}`);
    await body.waitFor();
    return body;
  };
  const styleScope = () => page.evaluate(() => (globalThis as unknown as { styleScope: () => string }).styleScope());
  /** Where an element's box starts and ends on screen. */
  const box = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((el) => {
        const r = (el as unknown as { getBoundingClientRect: () => { top: number; bottom: number } }).getBoundingClientRect();
        return { top: r.top, bottom: r.bottom };
      });
  const sentNothing = async () => expect(await page.evaluate(() => (globalThis as unknown as { sent: unknown[] }).sent)).toEqual([]);

  it('goes from a Gallery row’s picture to that one picture’s Image focus in one step', async () => {
    // The part's Style was last left closed: it opens on the way.
    await page.evaluate(() => (globalThis as unknown as { localStorage: Storage }).localStorage.setItem('section:part-style', '0'));
    await show(placement(gallery));
    const row = await openRow('images', 'g1');
    await row.locator('[data-field="image"]').getByRole('button', { name: ACTION, exact: true }).click();
    // The Gallery's Image part, for this picture alone.
    await expect.poll(selection).toEqual({ owner, instancePath: [gallery.id], nodeId: 'image', partId: 'image', itemPath: ['g1'] });
    const style = page.locator('[data-section="part-style"]');
    await style.waitFor();
    expect(await style.getByRole('radio', { name: 'This image', exact: true }).getAttribute('aria-checked')).toBe('true');
    // The focus picker shows this row's picture, and its Image focus row takes the keyboard.
    const picker = style.locator('.focus-editor');
    await picker.waitFor({ state: 'attached' });
    const file = state.assets.assets[assets[0].id].file;
    expect(await picker.locator('.focus-clip img').first().getAttribute('src')).toBe(`${DEV}/${file.replace(/^static\//, '')}`);
    await page.waitForFunction(focusedIn, 'objectPosition');
    // Only the Inspector moved: nothing was sent to the project.
    await sentNothing();
  });

  it('brings the Image focus row in below Style’s sticky size band, picture and all', async () => {
    await show(placement(gallery));
    const row = await openRow('images', 'g1');
    await row.locator('[data-field="image"]').getByRole('button', { name: ACTION, exact: true }).click();
    await page.waitForFunction(focusedIn, 'objectPosition');
    // The panel scrolled to the row, which the sizes and states band, stuck under the header, doesn't cover.
    expect(
      await page.locator('#dock-panel-inspect .panel-body').evaluate((el) => (el as unknown as { scrollTop: number }).scrollTop)
    ).toBeGreaterThan(0);
    const band = await box('[data-section="part-style"] .style-scope');
    const focused = await page.evaluate(() => {
      const el = (globalThis as unknown as { document: { activeElement: { getBoundingClientRect: () => { top: number } } } }).document
        .activeElement;
      return el.getBoundingClientRect().top;
    });
    expect(focused).toBeGreaterThanOrEqual(band.bottom - 1);
    expect((await box('[data-section="part-style"] .focus-pad')).top).toBeGreaterThanOrEqual(band.bottom - 1);
  });

  it('opens at the previewed size when the picture keeps its own focus there and Style was on All sizes', async () => {
    // Previewing phones, editing All sizes: Ana's own phone point is the one the preview shows.
    await show(placement(gallery), state, {}, { viewport: 390, styleScope: 'base' });
    const ana = await openRow('images', 'g2');
    await ana.locator('[data-field="image"]').getByRole('button', { name: ACTION, exact: true }).click();
    await page.waitForFunction(focusedIn, 'objectPosition');
    expect(await styleScope()).toBe('phone');
    // A picture with no point of its own at that size keeps the size being edited.
    await show(placement(gallery), state, {}, { viewport: 390, styleScope: 'base' });
    const studio = await openRow('images', 'g1');
    await studio.locator('[data-field="image"]').getByRole('button', { name: ACTION, exact: true }).click();
    await page.waitForFunction(focusedIn, 'objectPosition');
    expect(await styleScope()).toBe('base');
    await sentNothing();
  });

  it('sets the focus for that picture only', async () => {
    await show(placement(gallery));
    const row = await openRow('images', 'g1');
    await row.locator('[data-field="image"]').getByRole('button', { name: ACTION, exact: true }).click();
    const style = page.locator('[data-section="part-style"]');
    await page.waitForFunction(focusedIn, 'objectPosition');
    const across = style.getByLabel('Image focus across, percent from the left', { exact: true });
    await across.fill('30');
    await across.press('Enter');
    await page.waitForFunction(() => (globalThis as unknown as { sent: unknown[] }).sent.length > 0);
    const ops = (await page.evaluate(() => (globalThis as unknown as { sent: Array<{ operations: unknown[] }> }).sent)).flatMap(
      (b) => b.operations
    );
    expect(ops).toEqual([
      expect.objectContaining({
        type: 'node.setStyle',
        owner,
        nodeId: gallery.id,
        partId: 'image',
        itemId: 'g1',
        scope: 'base',
        property: 'objectPosition',
        // Across typed, down kept from the point every picture shares.
        value: '30% 80%'
      })
    ]);
  });

  it('says on a row whose picture has a focus point of its own, and only there', async () => {
    await show(placement(gallery));
    // A Gallery shows its rows as one sequence of pictures (#5935): each closed row is its picture there.
    const own = page.locator('[data-list="images"] #list-head-g2');
    const plain = page.locator('[data-list="images"] #list-head-g1');
    const waiting = page.locator('[data-list="images"] #list-head-g3');
    // Seen on its picture while the row is closed, and heard as part of its name.
    expect(await own.locator('.seq-note').isVisible()).toBe(true);
    expect(await own.getAttribute('aria-label')).toContain('Own focus point');
    expect(await own.getAttribute('aria-expanded')).toBe('false');
    // The point every picture shares is no point of Studio's own, and a row with no picture claims none.
    for (const tile of [plain, waiting]) {
      expect(await tile.locator('.seq-note').count()).toBe(0);
      expect(await tile.getAttribute('aria-label')).not.toContain('Own focus point');
    }
    const row = await openRow('images', 'g2');
    // Open, its row says so under its name.
    expect(await page.locator('[data-list="images"] #list-open-g2').innerText()).toContain('Own focus point');
    expect(await row.locator('[data-field="image"]').innerText()).toContain('has its own focus point');
    const other = await openRow('images', 'g1');
    expect(await other.locator('[data-field="image"]').innerText()).not.toContain('has its own focus point');
    // While more are being chosen, the photographs already in the Gallery still say so in its sequence.
    await page.locator('[data-list="images"] .insp-pick-open').click();
    const kept = page.locator('[data-list="images"] .insp-pick-seq span.seq-tile');
    await kept.nth(2).waitFor();
    expect(await kept.nth(1).locator('.seq-note').isVisible()).toBe(true);
    expect(await kept.nth(1).getAttribute('aria-label')).toContain('Own focus point');
    for (const k of [0, 2]) {
      expect(await kept.nth(k).locator('.seq-note').count()).toBe(0);
      expect(await kept.nth(k).getAttribute('aria-label')).not.toContain('Own focus point');
    }
  });

  it('offers it on a page card showing its page’s picture', async () => {
    await show(placement(cards));
    const row = await openRow('items', 'c1');
    await row.locator('[data-field="image"]').getByRole('button', { name: ACTION, exact: true }).click();
    await expect.poll(selection).toEqual({ owner, instancePath: [cards.id], nodeId: 'cardImage', partId: 'cardImage', itemPath: ['c1'] });
    await page.waitForFunction(focusedIn, 'objectPosition');
    await sentNothing();
  });

  it('offers it on a Team portrait too', async () => {
    await show(placement(team));
    const row = await openRow('people', 't2');
    await row.locator('[data-field="portrait"]').getByRole('button', { name: ACTION, exact: true }).click();
    await expect.poll(selection).toEqual({ owner, instancePath: [team.id], nodeId: 'portrait', partId: 'portrait', itemPath: ['t2'] });
    await page.waitForFunction(focusedIn, 'objectPosition');
    expect(
      await page
        .locator('[data-section="part-style"]')
        .getByRole('radio', { name: 'This portrait', exact: true })
        .getAttribute('aria-checked')
    ).toBe('true');
    await sentNothing();
  });

  it('offers no way to the focus for a row with no picture, nor where the design can’t be changed', async () => {
    await show(placement(gallery));
    const empty = await openRow('images', 'g3');
    expect(await empty.getByRole('button', { name: ACTION }).count()).toBe(0);
    expect(await empty.locator('[data-field="image"]').innerText()).not.toContain('has its own focus point');
    await show(placement(gallery), state, { readOnly: true });
    const locked = await openRow('images', 'g1');
    expect(await locked.getByRole('button', { name: ACTION }).count()).toBe(0);
  });

  it('offers no way to the focus for a row with no ID of its own to style it by', async () => {
    const images = gallery.props.images as Array<Record<string, unknown>>;
    const unnamed = applyOperations(state, [
      { type: 'instance.setProp', owner, nodeId: gallery.id, prop: 'images', value: [{ ...images[0], id: '' }] }
    ]).state;
    expect((unnamed.pages[owner.id].nodes[gallery.id] as InstanceNode).props.images).toEqual([expect.objectContaining({ id: '' })]);
    await show(placement(gallery), unnamed);
    // Its picture in the Gallery's sequence opens it, though it has no ID.
    const head = page.locator('[data-list="images"] button.seq-tile').first();
    await head.click();
    expect(await head.getAttribute('aria-expanded')).toBe('true');
    const body = page.locator('[data-list="images"] .list-editor-body').first();
    await body.locator('[data-field="image"]').waitFor();
    expect(await body.getByRole('button', { name: ACTION }).count()).toBe(0);
  });

  it('says which picture its own styles hide and at which size, and leads to that setting (#6434)', async () => {
    const hide = (itemId: string, scope: 'phone' | 'desktop') =>
      ({ type: 'node.setStyle', owner, nodeId: gallery.id, partId: 'image', itemId, scope, property: 'hidden', value: true }) as const;
    const hidden = applyOperations(state, [hide('g1', 'phone'), hide('g2', 'desktop')]).state;
    const tile = (id: string) => page.locator(`[data-list="images"] #list-head-${id}`);
    await show(placement(gallery), hidden, {}, { viewport: 390, styleScope: 'base' });
    expect(await tile('g1').getAttribute('aria-label')).toContain('Image hidden on phone');
    expect(await tile('g1').locator('.seq-hidden[data-here]').innerText()).toBe('Phone');
    // Shown on the phone being previewed: its tile still names the sizes, without saying it is missing here.
    expect(await tile('g2').getAttribute('aria-label')).toContain('Image hidden on desktop and wide screens');
    expect(await tile('g2').locator('.seq-hidden[data-here]').count()).toBe(0);
    expect(await tile('g3').locator('.seq-hidden').count()).toBe(0);
    // The photographs kept in the sequence while more are chosen say so too.
    await page.locator('[data-list="images"] .insp-pick-open').click();
    const kept = page.locator('[data-list="images"] .insp-pick-seq span.seq-tile').first();
    await kept.waitFor();
    expect(await kept.getAttribute('aria-label')).toContain('Image hidden on phone');
    await show(placement(team), hidden);
    await show(placement(gallery), hidden, {}, { viewport: 390, styleScope: 'base' });
    const row = await openRow('images', 'g1');
    expect(await page.locator('#list-open-g1 .list-editor-hidden').innerText()).toContain('Image hidden on phone');
    await row.getByRole('button', { name: 'Edit visibility', exact: true }).click();
    await page.waitForFunction(focusedIn, 'hidden');
    expect(await selection()).toEqual({ owner, instancePath: [gallery.id], nodeId: 'image', partId: 'image', itemPath: ['g1'] });
    expect(await styleScope()).toBe('phone');
    const style = page.locator('[data-section="part-style"]');
    expect(await style.getByRole('radio', { name: 'This image', exact: true }).getAttribute('aria-checked')).toBe('true');
    expect(
      await style.locator('[data-prop="hidden"]').getByRole('radio', { name: 'Hidden', exact: true }).getAttribute('aria-checked')
    ).toBe('true');
    await sentNothing();
    // Showing it again takes away that picture's own phone setting alone.
    await style.locator('[data-prop="hidden"]').getByRole('radio', { name: 'Visible', exact: true }).click();
    await page.waitForFunction(() => (globalThis as unknown as { sent: unknown[] }).sent.length > 0);
    const ops = (await page.evaluate(() => (globalThis as unknown as { sent: Array<{ operations: unknown[] }> }).sent)).flatMap(
      (b) => b.operations
    );
    expect(ops).toEqual([expect.objectContaining({ partId: 'image', itemId: 'g1', scope: 'phone', property: 'hidden', value: null })]);
    // Desktop's own setting opens at Desktop, though a new selection starts Desktop alone back at All sizes.
    await show(placement(gallery), hidden, {}, { viewport: 1440, styleScope: 'base' });
    await (await openRow('images', 'g2')).getByRole('button', { name: 'Edit visibility', exact: true }).click();
    await page.waitForFunction(focusedIn, 'hidden');
    expect(await styleScope()).toBe('desktop');
    // A list of plain rows says it under the closed row's name.
    const person = applyOperations(state, [
      { type: 'node.setStyle', owner, nodeId: team.id, partId: 'portrait', itemId: 't2', scope: 'phone', property: 'hidden', value: true }
    ]).state;
    await show(placement(team), person, {}, { viewport: 1200, styleScope: 'base' });
    const rowOf = (id: string) => page.locator(`[data-list="people"] #list-head-${id}`);
    expect(await rowOf('t2').locator('.list-editor-hidden').innerText()).toContain('Portrait hidden on phone');
    expect(await rowOf('t2').locator('.list-editor-hidden[data-here]').count()).toBe(0);
    expect(await rowOf('t1').locator('.list-editor-hidden').count()).toBe(0);
    // Where the design can't be changed, the row still says so and offers no way to change it.
    await show(placement(gallery), hidden, { readOnly: true }, { viewport: 390, styleScope: 'base' });
    const locked = await openRow('images', 'g1');
    expect(await page.locator('#list-open-g1').innerText()).toContain('Image hidden on phone');
    expect(await locked.getByRole('button', { name: 'Edit visibility' }).count()).toBe(0);
  });
});
