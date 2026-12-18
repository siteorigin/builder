/**
 * A theme section's picture and button parts offer what they show where a click on them lands (#3761): the Split
 * hero's Image its picture, with Change, Remove and its description, and its Primary button its label and link, in a
 * Content section above Style. The section's own Style → Part: Image shows that picture to set its focus on, and its
 * Content image card goes there in one step (#4219). The real Inspector and store run in a real browser, over the Business starter the
 * engine made; the bridge records the edits the Inspector sends.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ElementRef, ImageValue, InstanceNode, ProjectState } from '@shared/types';
import { getTheme, listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://code-part-content.test';
/** Where the preview serves the project's pictures: every one is a 1×1 PNG here. */
const DEV = 'http://preview.code-part-content.test';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { useStore, setOverlay, framedKey } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'window.packs = (list) => registerPacks(list);',
  // What the canvas would measure, and the part the Inspector asks it to measure (see framedPart).
  'window.measured = (patch) => flushSync(() => setOverlay(patch));',
  'window.framed = () => { const r = useStore.getState().framedPart; return r ? { ref: r, key: framedKey(r) } : null; };',
  'window.store = (patch) => flushSync(() => useStore.setState(patch));',
  'window.styleState = () => useStore.getState().styleState;',
  // The part the Inspector asks the canvas to mark, and what is selected (#4179).
  'window.marked = () => { const s = useStore.getState(); return { stylePart: s.stylePart, selection: s.selection }; };',
  `import { holdRevealedItem } from ${renderer('panels/prop-editors/use-revealed-item')};`,
  // An item held for the section about to be selected, as a click on the page holds it (#4045).
  'window.hold = (ref, list, itemId) => holdRevealedItem({ ref, list }, itemId);',
  'window.revealed = () => useStore.getState().revealedItem;',
  "const root = createRoot(document.getElementById('root'));",
  'window.unmount = () => flushSync(() => root.render(null));',
  'window.show = (state, patch, snap) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', dir: '/project', revision: 1, state, history: { canUndo: false, canRedo: false, entries: [] }, diagnostics: [], recoveryNotes: [], aiBusy: false, assetUsage: {}, missingAssets: [], conflicts: [], localState: {}, recentExports: [], ...snap }, pageId: state.site.homePageId, selection: null, leftTab: null, mode: 'edit', post: null, postPreviewAt: null, seoSubject: null, ...patch }));",
  "  flushSync(() => root.render(h('div', { id: 'dock-panel-inspect' }, h(Inspector))));",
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
        name: 'code-part-content',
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

/** The Business starter with its sample pictures, whose Home opens with a Split hero. */
function project() {
  const state: ProjectState = createStarterState('business', 'Hero Content', true);
  const owner = { kind: 'page' as const, id: state.site.homePageId };
  const hero = Object.values(state.pages[owner.id].nodes).find(
    (n): n is InstanceNode => n.kind === 'instance' && state.components[n.definitionId]?.name === 'Split hero'
  )!;
  const part = (partId: string): ElementRef => ({ owner, instancePath: [hero.id], nodeId: partId, partId });
  return { state, owner, hero, part };
}

/** The ID of one of the theme's components, to insert it by. */
function componentNamed(name: string) {
  return getTheme(project().state.site.themeId).components.find((d) => d.name === name)!.componentId;
}

/** The same project with a Foundation Team added at the top of Home, and the IDs of its people. */
function teamProject() {
  const { state: base, owner } = project();
  const def = getTheme(base.site.themeId).components.find((d) => d.name === 'Team')!;
  const made = applyOperations(base, [{ type: 'node.insert', owner, parentId: null, index: 0, componentId: def.componentId }]);
  const state = made.state;
  const team = state.pages[owner.id].nodes[made.results[0].nodeId as string] as InstanceNode;
  const people = (team.props.people ?? state.components[team.definitionId].properties.people.default) as Array<{
    id: string;
    name: string;
  }>;
  const placement: ElementRef = { owner, instancePath: [], nodeId: team.id };
  const part = (partId: string, itemId?: string): ElementRef => ({
    owner,
    instancePath: [team.id],
    nodeId: partId,
    partId,
    ...(itemId ? { itemPath: [itemId] } : {})
  });
  return { state, team, people, placement, part };
}

describe.skipIf(!browserInstalled)('a theme section’s picture and button offer their content (#3761)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const { state, owner, hero, part } = project();

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 800, height: 1200 } });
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

  const show = async (selection: ElementRef, st: ProjectState = state, section = 'part-style', snap: Record<string, unknown> = {}) => {
    await page.evaluate(
      ([st, sel, dev, snap]) =>
        (globalThis as unknown as { show: (a: unknown, b: unknown, c: unknown) => void }).show(
          st,
          { selection: sel, runtime: { state: 'ready', url: dev } },
          snap
        ),
      [st, selection, DEV, snap] as const
    );
    await page.locator(`[data-section="${section}"]`).waitFor();
  };
  /** The part the Inspector has the canvas measure for a picture's crop, and its key among the measured marks. */
  const framed = () => page.evaluate(() => (globalThis as unknown as { framed: () => { ref: ElementRef; key: string } | null }).framed());
  /** What the canvas measured: the selection's box and the marks' boxes, by key. */
  const measured = (patch: Record<string, unknown>) =>
    page.evaluate((p) => (globalThis as unknown as { measured: (p: unknown) => void }).measured(p), patch);
  /** Whether keyboard focus is inside the Style row for `prop`. */
  const focusedIn = (prop: string) =>
    !!(
      globalThis as unknown as { document: { activeElement: { closest: (s: string) => unknown } | null } }
    ).document.activeElement?.closest(`[data-prop="${prop}"]`);
  /** Sets the editor's store, as the Inspector's own controls would. */
  const store = (patch: Record<string, unknown>) =>
    page.evaluate((p) => (globalThis as unknown as { store: (p: unknown) => void }).store(p), patch);
  /** The Split hero itself, selected as a whole: its own Inspector, with the Part menu in its Style. */
  const section: ElementRef = { owner, instancePath: [], nodeId: hero.id };
  /** Opens a section that starts closed. */
  const open = async (id: string) => {
    const head = page.locator(`[data-section="${id}"] .section-head`);
    if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
  };
  /** The Inspector's sections, top to bottom. */
  const sections = () =>
    page
      .locator('[data-section]')
      .evaluateAll((els) => els.map((el) => (el as unknown as { dataset: Record<string, string | undefined> }).dataset.section));
  /** A section's visible title. */
  const title = (id: string) => page.locator(`[data-section="${id}"] .section-head`).innerText();
  const clear = () => page.evaluate(() => void ((globalThis as unknown as { sent: unknown[] }).sent.length = 0));
  const sent = async () => {
    await page.waitForFunction(() => (globalThis as unknown as { sent: unknown[] }).sent.length > 0);
    return (await page.evaluate(() => (globalThis as unknown as { sent: Array<{ operations: unknown[] }> }).sent)).flatMap(
      (b) => b.operations
    );
  };

  it('offers the hero picture, its description and its removal above Style', async () => {
    const image = hero.props.image as ImageValue;
    expect(image.assetId).toBeTruthy();
    await show(part('media'));
    const order = await sections();
    expect(order.indexOf('part-content')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('part-content')).toBeLessThan(order.indexOf('part-style'));
    expect(await title('part-content')).toBe('Content');
    const content = page.locator('[data-section="part-content"]');
    expect(
      await content
        .locator('[data-field]')
        .evaluateAll((els) => els.map((el) => (el as unknown as { dataset: Record<string, string | undefined> }).dataset.field))
    ).toEqual(['image']);
    expect(await content.getByRole('button', { name: 'Change…', exact: true }).count()).toBe(1);
    const description = content.getByLabel('Alt text', { exact: true });
    expect(await description.inputValue()).toBe(image.alt);
    await description.fill('A bright studio with oak shelves');
    await description.blur();
    // The description is saved onto the same picture.
    expect(await sent()).toEqual([
      {
        type: 'instance.setProp',
        owner,
        nodeId: hero.id,
        prop: 'image',
        value: expect.objectContaining({ assetId: image.assetId, alt: 'A bright studio with oak shelves' })
      }
    ]);
    await clear();
    await content.getByRole('button', { name: /^Remove/ }).click();
    expect(await sent()).toEqual([
      { type: 'instance.setProp', owner, nodeId: hero.id, prop: 'image', value: expect.objectContaining({ assetId: null }) }
    ]);
  });

  /** The note under a part's heading that says where its section's arrangement is set (#6363). */
  const arrange = () => page.locator('.insp-arrange');
  /** The Design section's Layout menu, when it has keyboard focus. */
  const layoutFocused = () =>
    !!(
      globalThis as unknown as { document: { activeElement: { matches: (s: string) => boolean } | null } }
    ).document.activeElement?.matches('select[data-axis="layout"]');
  const selected = () =>
    page.evaluate(() => (globalThis as unknown as { marked: () => { selection: ElementRef | null } }).marked().selection);

  it('leads from the hero picture to the section’s Layout choice (#6363)', async () => {
    await page.evaluate(() => localStorage.setItem('section:design', '0'));
    await show(part('media'));
    expect(await arrange().locator('p').innerText()).toBe(
      'Split hero’s Layout setting decides how it is arranged. Small screens may arrange it differently.'
    );
    await arrange().getByRole('button', { name: 'Show layout choices' }).press('Enter');
    await page.waitForFunction(layoutFocused);
    expect(await selected()).toEqual(section);
    expect(await page.locator('[data-section="design"] .section-head').getAttribute('aria-expanded')).toBe('true');
    // Getting there changes nothing: choosing is the author’s.
    expect(await page.evaluate(() => (globalThis as unknown as { sent: unknown[] }).sent)).toEqual([]);
    await page.locator('select[data-axis="layout"]').selectOption('media-start');
    expect(await sent()).toEqual([{ type: 'instance.setVariant', owner, nodeId: hero.id, axis: 'layout', variant: 'media-start' }]);
  });

  it('names the setting that arranges the section, and none that only changes what it does', async () => {
    const insert = (name: string) =>
      applyOperations(state, [{ type: 'node.insert', owner, parentId: null, index: 0, componentId: componentNamed(name) }]);
    const heading = (nodeId: string): ElementRef => ({ owner, instancePath: [nodeId], nodeId: 'heading', partId: 'heading' });
    const grid = insert('Product grid');
    await show(heading(grid.results[0].nodeId as string), grid.state);
    expect(await arrange().innerText()).toContain('Product grid’s Columns setting');
    const search = insert('Product search');
    await show(heading(search.results[0].nodeId as string), search.state);
    expect(await arrange().count()).toBe(0);
  });

  it('says nothing of Layout where the section has no such choice, on a repeated part or in Content mode (#6363)', async () => {
    const team = teamProject();
    await show(team.part('heading'), team.state);
    expect(await arrange().count()).toBe(0);
    const made = applyOperations(state, [
      { type: 'node.insert', owner, parentId: null, index: 0, componentId: componentNamed('Services grid') }
    ]);
    const nodeId = made.results[0].nodeId as string;
    const services = (partId: string): ElementRef => ({ owner, instancePath: [nodeId], nodeId: partId, partId });
    await show(services('heading'), made.state);
    expect(await arrange().count()).toBe(1);
    await show(services('cardTitle'), made.state);
    expect(await arrange().count()).toBe(0);
    await show(part('media'), { ...state, manifest: { ...state.manifest, editingMode: 'content' } }, 'part-content');
    expect(await arrange().count()).toBe(0);
    await show(part('media'), state, 'part-content', { readOnly: true });
    expect(await arrange().count()).toBe(0);
  });

  it('offers the primary button’s label and link above Style', async () => {
    await show(part('action'));
    const order = await sections();
    expect(order.indexOf('part-content')).toBeLessThan(order.indexOf('part-style'));
    expect(await title('part-content')).toBe('Content');
    const content = page.locator('[data-section="part-content"]');
    // The label first, then where it goes; the secondary button's are its own part's.
    expect(
      await content
        .locator('[data-field]')
        .evaluateAll((els) => els.map((el) => (el as unknown as { dataset: Record<string, string | undefined> }).dataset.field))
    ).toEqual(['primaryLabel', 'primaryLink']);
    const label = content.getByLabel('Primary button label', { exact: true });
    expect(await label.inputValue()).toBe(hero.props.primaryLabel);
    await label.fill('Book a visit');
    await label.blur();
    expect(await sent()).toEqual([{ type: 'instance.setProp', owner, nodeId: hero.id, prop: 'primaryLabel', value: 'Book a visit' }]);
    await clear();
    const kind = content.locator('[data-field="primaryLink"] select').first();
    await kind.selectOption('url');
    const address = content.getByLabel('Primary button web address', { exact: true });
    await address.fill('https://example.com/start');
    await address.press('Enter');
    const ops = await sent();
    expect(ops).toEqual([
      {
        type: 'instance.setProp',
        owner,
        nodeId: hero.id,
        prop: 'primaryLink',
        value: expect.objectContaining({ type: 'url', target: 'https://example.com/start' })
      }
    ]);
  });

  it('says under the button’s link that visitors won’t see it while it goes nowhere, and offers to hide it', async () => {
    const unlinked = applyOperations(state, [
      { type: 'instance.setProp', owner, nodeId: hero.id, prop: 'primaryLink', value: { type: 'none', target: '' } }
    ]).state;
    await show(part('action'), unlinked);
    const link = page.locator('[data-section="part-content"] [data-field="primaryLink"]');
    expect(await link.innerText()).toContain('No link yet, so visitors won’t see this button.');
    await link.getByRole('button', { name: 'Hide button' }).click();
    expect(await sent()).toEqual([{ type: 'instance.setProp', owner, nodeId: hero.id, prop: 'primaryLabel', value: '' }]);
  });

  it('asks for a label under the empty field once a button has somewhere to go (#6845)', async () => {
    const hint = 'Add a label to show this button to visitors.';
    const email = { type: 'email' as const, target: 'repairs@spoke.example' };
    const set = (prop: string, value: unknown) => ({ type: 'instance.setProp' as const, owner, nodeId: hero.id, prop, value });
    const waiting = applyOperations(state, [set('secondaryLabel', ''), set('secondaryLink', email)]).state;
    // From the Actions around it, and in the section's own Content: under the label, nowhere else.
    for (const [selection, at] of [
      [part('actions'), 'part-content'],
      [section, 'content']
    ] as const) {
      await show(selection, waiting, at === 'content' ? 'content' : 'part-style');
      if (at === 'content') await open(at);
      const content = page.locator(`[data-section="${at}"]`);
      expect(await content.locator('[data-field="secondaryLabel"]').innerText()).toContain(hint);
      expect(await content.getByText(hint).count()).toBe(1);
      if (process.env.SHOTS) await content.screenshot({ path: `${process.env.SHOTS}/${at}.png` });
    }
    // A label, or no link, and there is nothing to ask for.
    for (const quiet of [set('secondaryLabel', 'Ask for a quote'), set('secondaryLink', { type: 'none', target: '' })]) {
      await show(part('actions'), applyOperations(waiting, [quiet]).state);
      expect(await page.getByText(hint).count()).toBe(0);
    }
  });

  it('keeps the Text section for a part that shows only text', async () => {
    await show(part('heading'));
    const order = await sections();
    expect(order).toContain('part-text');
    expect(order).not.toContain('part-content');
    expect(await title('part-text')).toBe('Text');
  });

  it('offers the Actions wrapper its buttons’ labels and links, a way to each button, and its spacing (#4934)', async () => {
    await show(part('actions'));
    const order = await sections();
    expect(order.indexOf('part-content')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('part-content')).toBeLessThan(order.indexOf('part-style'));
    expect(await title('part-content')).toBe('Content');
    const content = page.locator('[data-section="part-content"]');
    // Each button's label and link, as its own part offers them.
    expect(
      await content
        .locator('[data-field]')
        .evaluateAll((els) => els.map((el) => (el as unknown as { dataset: Record<string, string | undefined> }).dataset.field))
    ).toEqual(['primaryLabel', 'secondaryLabel', 'primaryLink', 'secondaryLink']);
    const label = content.getByLabel('Secondary button label', { exact: true });
    expect(await label.inputValue()).toBe(hero.props.secondaryLabel);
    await label.fill('See our work');
    await label.blur();
    expect(await sent()).toEqual([{ type: 'instance.setProp', owner, nodeId: hero.id, prop: 'secondaryLabel', value: 'See our work' }]);
    // The space between the buttons and how they sit in the row: the code lays them out, so no Layout is needed first.
    const style = page.locator('[data-section="part-style"]');
    expect(await style.locator('[data-prop="gap"]').count()).toBe(1);
    expect(await style.locator('[data-prop="justify"]').count()).toBe(1);
    // A step to each button.
    expect(await content.getByRole('button', { name: 'Primary button', exact: true }).count()).toBe(1);
    await content.getByRole('button', { name: 'Secondary button', exact: true }).click();
    expect(await page.evaluate(() => (globalThis as unknown as { marked: () => { selection: unknown } }).marked().selection)).toEqual(
      part('secondaryAction')
    );
  });

  it('offers a button left out while its label is empty from the Actions around it (#4934)', async () => {
    const without = applyOperations(state, [{ type: 'instance.setProp', owner, nodeId: hero.id, prop: 'secondaryLabel', value: '' }]).state;
    await show(part('actions'), without);
    const label = page.locator('[data-section="part-content"]').getByLabel('Secondary button label', { exact: true });
    expect(await label.inputValue()).toBe('');
    await label.fill('Our work');
    await label.blur();
    expect(await sent()).toEqual([{ type: 'instance.setProp', owner, nodeId: hero.id, prop: 'secondaryLabel', value: 'Our work' }]);
  });

  it('offers a grid’s columns and gap where its code lays it out, but no gap on a part its code does not (#4934)', async () => {
    const def = getTheme(state.site.themeId).components.find((d) => d.name === 'Services grid')!;
    const made = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, index: 0, componentId: def.componentId }]);
    const grid: ElementRef = {
      owner,
      instancePath: [made.results[0].nodeId as string],
      nodeId: 'grid',
      partId: 'grid'
    };
    await show(grid, made.state);
    const style = page.locator('[data-section="part-style"]');
    expect(await style.locator('[data-prop="gap"]').count()).toBe(1);
    expect(await style.locator('[data-prop="columns"]').count()).toBe(1);
    // The hero's heading names no layout control at all.
    await show(part('heading'));
    expect(await page.locator('[data-section="part-style"] [data-prop="gap"]').count()).toBe(0);
  });

  it('shows the picture to set its focus on under the section’s Style → Part: Image (#4219)', async () => {
    const image = hero.props.image as ImageValue;
    const file = state.assets.assets[image.assetId!].file;
    await show(section, state, 'style');
    await open('style');
    const style = page.locator('[data-section="style"]');
    await style.getByLabel('Part', { exact: true }).selectOption('media');
    // The same picker the part's own Inspector shows: the picture, and how far across and down the point is.
    const picker = style.locator('.focus-editor');
    await picker.waitFor({ state: 'attached' });
    expect(await picker.locator('.focus-clip img').first().getAttribute('src')).toBe(`${DEV}/${file.replace(/^static\//, '')}`);
    expect(await style.getByLabel('Image focus across, percent from the left', { exact: true }).count()).toBe(1);
    expect(await style.getByLabel('Image focus down, percent from the top', { exact: true }).count()).toBe(1);
  });

  it('crops the picture to the image’s own box, not the whole section’s, and stops measuring it when Part moves on', async () => {
    await show(section, state, 'style');
    await open('style');
    const style = page.locator('[data-section="style"]');
    // Nothing is measured for the section itself.
    expect(await framed()).toBeNull();
    await style.getByLabel('Part', { exact: true }).selectOption('media');
    const target = await framed();
    expect(target?.ref).toEqual({ owner, instancePath: [hero.id], nodeId: 'media', partId: 'media' });
    // The section is wide (5:1) and the image box it holds is 3:1: the 4:5 picture loses all but 0.8 / 3 of its height.
    await measured({
      rects: { selected: [{ x: 0, y: 0, width: 1000, height: 200 }], hovered: [], revealed: [], headers: [] },
      marks: { [target!.key]: { x: 500, y: 0, width: 300, height: 100 } }
    });
    const crop = style.locator('.focus-window');
    await crop.waitFor({ state: 'attached' });
    const height = () => crop.evaluate((el) => parseFloat((el as unknown as { style: { height: string } }).style.height));
    expect(await height()).toBeCloseTo((0.8 / 3) * 100, 3);
    // The image box measured again at 2:1, the section's unchanged: the crop follows the image's.
    await measured({ marks: { [target!.key]: { x: 500, y: 0, width: 240, height: 120 } } });
    await expect.poll(height).toBeCloseTo(40, 3);
    // The whole section styled again: its picture is no longer measured.
    await style.getByLabel('Part', { exact: true }).selectOption('root');
    await page.waitForFunction(() => (globalThis as unknown as { framed: () => unknown }).framed() === null);
  });

  it('goes from the section’s image card to the picture’s framing in its Style in one step', async () => {
    await show(section, state, 'content');
    const card = page.locator('[data-section="content"] [data-field="image"]');
    // Style starts closed.
    expect(await page.locator('[data-section="style"] .section-head').getAttribute('aria-expanded')).toBe('false');
    await card.getByRole('button', { name: 'Adjust framing', exact: true }).click();
    const style = page.locator('[data-section="style"]');
    await style.locator('.focus-editor').waitFor({ state: 'attached' });
    expect(await page.locator('[data-section="style"] .section-head').getAttribute('aria-expanded')).toBe('true');
    expect(await style.getByLabel('Part', { exact: true }).inputValue()).toBe('media');
    // The first of its framing rows takes focus: the fit, then the focus below it. The aspect ratio is the Image
    // container's in Foundation's Split hero, not the picture's.
    await page.waitForFunction(focusedIn, 'objectFit');
    for (const prop of ['objectFit', 'objectPosition'])
      expect(await style.locator(`.style-row[data-prop="${prop}"]`).count(), prop).toBe(1);
    expect(await style.locator('.style-row[data-prop="aspectRatio"]').count()).toBe(0);
    // Only the Inspector moved: the section stays selected and nothing was sent to the project.
    expect(await page.evaluate(() => (globalThis as unknown as { sent: unknown[] }).sent)).toEqual([]);
    expect(await page.locator('[data-section="part-style"]').count()).toBe(0);
  });

  it('shows the framing rows at rest when the picture was being styled in a state', async () => {
    await show(section, state, 'style');
    await open('style');
    const style = page.locator('[data-section="style"]');
    await style.getByLabel('Part', { exact: true }).selectOption('media');
    await style.locator('.style-row[data-prop="objectFit"]').waitFor();
    // Hover chosen for the picture: its framing rows aren't among what a state styles.
    await store({ styleState: 'hover', styleStatePart: 'media' });
    await expect.poll(() => style.locator('.style-row[data-prop="objectFit"]').count()).toBe(0);
    await page
      .locator('[data-section="content"] [data-field="image"]')
      .getByRole('button', { name: 'Adjust framing', exact: true })
      .click();
    await page.waitForFunction(focusedIn, 'objectFit');
    expect(await page.evaluate(() => (globalThis as unknown as { styleState: () => unknown }).styleState())).toBeNull();
  });

  it('has the canvas mark the part chosen in Style → Part, follow the menu, and let go of it (#4179)', async () => {
    const marked = () =>
      page.evaluate(() =>
        (
          globalThis as unknown as {
            marked: () => { stylePart: { selection: ElementRef; part: string } | null; selection: ElementRef | null };
          }
        ).marked()
      );
    await show(section, state, 'style');
    await open('style');
    const style = page.locator('[data-section="style"]');
    // The whole section marks nothing of its own.
    expect((await marked()).stylePart).toBeNull();
    await style.getByLabel('Part', { exact: true }).selectOption('action');
    // The section stays selected, its Content where it was: only the part is marked.
    expect(await marked()).toEqual({ stylePart: { selection: section, part: 'action' }, selection: section });
    expect(await sections()).toContain('content');
    await style.getByLabel('Part', { exact: true }).selectOption('heading');
    expect((await marked()).stylePart).toEqual({ selection: section, part: 'heading' });
    await style.getByLabel('Part', { exact: true }).selectOption('root');
    expect((await marked()).stylePart).toBeNull();
    // Leaving the selection lets go of the mark.
    await style.getByLabel('Part', { exact: true }).selectOption('action');
    expect((await marked()).stylePart?.part).toBe('action');
    await store({ selection: null });
    expect((await marked()).stylePart).toBeNull();
  });

  it('lets go of the part when Content mode hides Style (#4179)', async () => {
    const markedPart = () => page.evaluate(() => (globalThis as unknown as { marked: () => { stylePart: unknown } }).marked().stylePart);
    await show(section, state, 'style');
    await open('style');
    await page.locator('[data-section="style"]').getByLabel('Part', { exact: true }).selectOption('action');
    expect(await markedPart()).not.toBeNull();
    await show(section, { ...state, manifest: { ...state.manifest, editingMode: 'content' } }, 'content');
    expect(await markedPart()).toBeNull();
  });

  it('offers no way to framing where the design can’t be changed, nor with no picture to frame', async () => {
    await show(section, state, 'content', { readOnly: { reason: 'Opened read-only', canUnlock: false } });
    const card = page.locator('[data-section="content"] [data-field="image"]');
    await card.waitFor();
    expect(await card.getByRole('button', { name: 'Adjust framing' }).count()).toBe(0);
    // Content mode keeps the picture's card and hides Style, so nothing leads there.
    await show(section, { ...state, manifest: { ...state.manifest, editingMode: 'content' } }, 'content');
    await card.waitFor();
    expect(await page.locator('[data-section="style"]').count()).toBe(0);
    expect(await card.getByRole('button', { name: 'Change…', exact: true }).count()).toBe(1);
    expect(await card.getByRole('button', { name: 'Adjust framing' }).count()).toBe(0);
    const empty = applyOperations(state, [
      { type: 'instance.setProp', owner, nodeId: hero.id, prop: 'image', value: { assetId: null, alt: '' } }
    ]).state;
    await show(section, empty, 'content');
    await card.waitFor();
    expect(await card.getByRole('button', { name: 'Adjust framing' }).count()).toBe(0);
  });

  describe('a repeated part offers its item’s content (#4045)', () => {
    const team = teamProject();
    const fields = () =>
      page
        .locator('[data-section="part-content"] [data-field]')
        .evaluateAll((els) => els.map((el) => (el as unknown as { dataset: Record<string, string | undefined> }).dataset.field));

    it('offers a member’s picture on their portrait, and their row in the list', async () => {
      const person = team.people[1];
      await show(team.part('portrait', person.id), team.state, 'part-content');
      // Said to be this one member's, as a managed part's item fields are.
      expect(await title('part-content')).toBe('ContentThis person only');
      expect(await fields()).toEqual(['portrait']);
      const content = page.locator('[data-section="part-content"]');
      // The picker for the member's own picture: the sample people have none yet.
      expect(await content.getByRole('button', { name: /^(Change…|Choose image…)$/ }).count()).toBe(1);
      expect(await content.getByRole('button', { name: 'Show in people list' }).count()).toBe(1);
      // Above the portrait's crop, in Style.
      const order = await sections();
      expect(order.indexOf('part-content')).toBeLessThan(order.indexOf('part-style'));
    });

    it('offers every field of the member on their card, each saved to that member', async () => {
      const person = team.people[0];
      await show(team.part('card', person.id), team.state, 'part-content');
      expect(await fields()).toEqual(['portrait', 'name', 'role', 'bio', 'link']);
      const name = page.locator('[data-section="part-content"] [data-field="name"] :is(input, textarea)');
      expect(await name.inputValue()).toBe(person.name);
      await name.fill('Ada Lovelace');
      await name.blur();
      expect(await sent()).toEqual([
        {
          type: 'instance.setProp',
          owner: team.placement.owner,
          nodeId: team.team.id,
          prop: 'people',
          itemId: person.id,
          field: 'name',
          value: 'Ada Lovelace'
        }
      ]);
    });

    it('steps from a member’s card to a part inside it for the same member (#4934)', async () => {
      const person = team.people[1];
      await show(team.part('card', person.id), team.state, 'part-content');
      const content = page.locator('[data-section="part-content"]');
      expect(await content.getByRole('button', { name: 'Portrait', exact: true }).count()).toBe(1);
      await content.getByRole('button', { name: 'Name', exact: true }).click();
      expect(await page.evaluate(() => (globalThis as unknown as { marked: () => { selection: unknown } }).marked().selection)).toEqual(
        team.part('name', person.id)
      );
    });

    it('offers the way to the list for a part shown in every card', async () => {
      await show(team.part('card'), team.state, 'part-content');
      expect(await fields()).toEqual([]);
      const content = page.locator('[data-section="part-content"]');
      expect(await content.getByRole('button', { name: 'Open people list' }).count()).toBe(1);
    });

    it('opens the clicked member’s row in the section’s list', async () => {
      const person = team.people[2];
      await store({ revealedItem: { owner: 'held', ref: team.placement, list: 'people', itemId: person.id, draft: null } });
      await show(team.placement, team.state, 'content');
      const head = (id: string) => page.locator(`[data-list="people"] [id="list-head-${id}"]`);
      await expect.poll(() => head(person.id).getAttribute('aria-expanded')).toBe('true');
      for (const other of team.people.filter((p) => p.id !== person.id))
        expect(await head(other.id).getAttribute('aria-expanded')).toBe('false');
    });

    it('goes from a member’s portrait to their open row in the section’s list', async () => {
      const person = team.people[2];
      await show(team.part('portrait', person.id), team.state, 'part-content');
      await page.locator('[data-section="part-content"]').getByRole('button', { name: 'Show in people list' }).click();
      const head = page.locator(`[data-list="people"] [id="list-head-${person.id}"]`);
      await expect.poll(() => head.getAttribute('aria-expanded')).toBe('true');
      expect(await page.evaluate(() => (globalThis as unknown as { marked: () => { selection: unknown } }).marked().selection)).toEqual(
        team.placement
      );
    });

    it('holds a clicked member for the section while it stays selected, and only there', async () => {
      const person = team.people[0];
      const revealed = () => page.evaluate(() => (globalThis as unknown as { revealed: () => { itemId: string } | null }).revealed());
      // Held, then the section selected at once, as a click on the page does it.
      const holdAndSelect = () =>
        page.evaluate(
          ([ref, id]) => {
            const g = globalThis as unknown as { hold: (r: unknown, l: string, i: string) => void; store: (p: unknown) => void };
            g.hold(ref, 'people', id);
            g.store({ selection: ref });
          },
          [team.placement, person.id] as const
        );
      // No list here to take it over: only the hold keeps it.
      await show(team.placement, team.state, 'content');
      await page.evaluate(() => (globalThis as unknown as { unmount: () => void }).unmount());
      // The Inspector closed: the item waits for it, past the second a shown Inspector gets.
      await store({ dockOpen: false, selection: null });
      await holdAndSelect();
      await page.waitForTimeout(1300);
      expect((await revealed())?.itemId).toBe(person.id);
      // Another element selected lets go of it at once.
      await store({ selection: team.part('heading') });
      expect(await revealed()).toBeNull();
      // With the Inspector on screen and no list taking it over, it goes after a second.
      await store({ dockOpen: true, rightTab: 'inspect', selection: null });
      await holdAndSelect();
      expect((await revealed())?.itemId).toBe(person.id);
      await expect.poll(revealed, { timeout: 3000 }).toBeNull();
    });

    it('opens Content for the clicked member’s row when the author had closed it', async () => {
      const person = team.people[1];
      await page.evaluate(() => (globalThis as unknown as { localStorage: Storage }).localStorage.setItem('section:content', '0'));
      await store({ revealedItem: { owner: 'held', ref: team.placement, list: 'people', itemId: person.id, draft: null } });
      await show(team.placement, team.state, 'content');
      const head = page.locator(`[data-list="people"] [id="list-head-${person.id}"]`);
      await expect.poll(() => head.getAttribute('aria-expanded')).toBe('true');
    });
  });

  describe('a picture its part can’t offer leads to where it is changed (#6440)', () => {
    const image = { type: 'image' as const, label: 'Picture', default: { assetId: null, alt: '' } };
    /** The locked project with a hero whose photograph takes turns with others, and a header logo shown as a copy. */
    function locked() {
      const st = structuredClone(state);
      st.manifest.editingMode = 'content';
      const at = st.pages[owner.id].nodes[hero.id] as InstanceNode;
      const photo = at.props.image as ImageValue;
      const def = st.components[hero.definitionId];
      def.source = def
        .source!.replace(/<SoImage\b[\s\S]*?\{image\}/, (tag) => tag.replace('{image}', 'image={slide}'))
        .replace(
          '</script>',
          '\tconst slides = $derived([image, ...moreImages.map((item) => item.image)]);\n\tconst slide = $derived(slides[0]);\n</script>'
        );
      def.properties.moreImages = { type: 'list', label: 'More photographs', itemLabel: 'Photograph', default: [], fields: { image } };
      at.props.moreImages = [
        { id: 'i_one', image: { ...photo, alt: 'One' } },
        { id: 'i_two', image: { ...photo, alt: 'Two' } }
      ];
      const header = Object.values(st.site.shell.header.nodes).find((n): n is InstanceNode => n.kind === 'instance')!;
      const bar = st.components[header.definitionId];
      bar.source = bar.source!.replace(/class=\{`so-header__logo[^`]*`\}/, "class={['so-header__logo', so_o?.logo]}");
      expect(bar.source).toContain('so_o?.logo');
      bar.parts.logo = { ...Object.values(bar.parts)[0], nodeId: 'logo', label: 'Logo' };
      header.props.logo = { ...photo, alt: 'Harbour' };
      return { st, header, photo };
    }
    const content = () => page.locator('[data-section="part-content"]');
    const selected = () => page.evaluate(() => (globalThis as unknown as { marked: () => { selection: unknown } }).marked().selection);
    /** The field keyboard focus is in, and the control it is on. */
    const focused = () =>
      page.evaluate(() => {
        type El = { textContent: string; closest: (s: string) => { id: string; dataset: Record<string, string> } | null };
        const el = (globalThis as unknown as { document: { activeElement: El } }).document.activeElement;
        return { field: el.closest('[data-field]')?.dataset.field, row: el.closest('[id^="list-item-"]')?.id, text: el.textContent.trim() };
      });

    it('offers each photograph a part takes turns showing, and changes only the one chosen, with the design locked', async () => {
      const { st, photo } = locked();
      // The author keeps Content closed: the way there opens it.
      await page.evaluate(() => (globalThis as unknown as { localStorage: Storage }).localStorage.setItem('section:content', '0'));
      await show(part('media'), st, 'part-content');
      expect((await content().locator('.insp-picture-places button').allInnerTexts()).map((t) => t.trim())).toEqual([
        st.components[hero.definitionId].properties.image.label,
        'More photographs, photograph 1',
        'More photographs, photograph 2'
      ]);
      expect(await content().locator('.insp-picture-places img').count()).toBe(3);
      await content().getByRole('button', { name: 'More photographs, photograph 2' }).click();
      await expect.poll(focused).toMatchObject({ field: 'image', row: 'list-item-i_two' });
      expect(await selected()).toEqual(section);
      const row = page.locator('#list-item-i_two');
      const description = row.getByLabel('Alt text', { exact: true });
      await description.fill('The harbour at dusk');
      await description.blur();
      expect(await sent()).toEqual([
        {
          type: 'instance.setProp',
          owner,
          nodeId: hero.id,
          prop: 'moreImages',
          itemId: 'i_two',
          field: 'image',
          value: expect.objectContaining({ assetId: photo.assetId, alt: 'The harbour at dusk' })
        }
      ]);
    });

    it('leads from the shared header’s logo to its Change, in the same shared header', async () => {
      const { st, header } = locked();
      const shell = { kind: 'shell' as const, id: 'header' as const };
      await show({ owner: shell, instancePath: [header.id], nodeId: 'logo', partId: 'logo' }, st, 'part-content');
      const ways = content().locator('.insp-picture-places button');
      expect(await ways.count()).toBe(1);
      await ways.click();
      await expect.poll(focused).toMatchObject({ field: 'logo' });
      expect(await selected()).toEqual({ owner: shell, instancePath: [], nodeId: header.id });
      expect(await page.locator('[data-field="logo"]').getByRole('button', { name: 'Change…', exact: true }).count()).toBe(1);
    });
  });
});
