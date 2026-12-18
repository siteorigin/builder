/**
 * Get started keeps clear of the Pages list (#1316), in a real browser with the editor's stylesheets: the card sits
 * under the list in the Pages view, and a short sidebar (the editor zoomed, or a site with several collections) used
 * to squeeze the list to nothing, so its header and rows were drawn under the card. Whatever the sidebar's height, the
 * list and its header stay in view above the card, the card stays inside the sidebar, and nothing it holds is cut off
 * for good: its heading stays in view and its steps scroll.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { findTheme, listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { keptSampleKey, isSampleFinding } from '@pipeline/sample-content';
import { validateState } from '@pipeline/validate';
import { planReplace, sampleContactMatches } from '@shared/find-content';
import { firstStepsStart, type ExportedForms } from '@shared/first-steps';
import { SAMPLE_CONTACT } from '@shared/sample-contact';
import { installComponent, makeInstance } from '@engine/install';
import { exportedPrints } from '@pipeline/visitor-action';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://get-started-room.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

// The Pages view as the editor draws it (src/renderer/src/Editor.tsx): the panel, then Get started, in one view.
const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PagesPanel } from ${renderer('panels/PagesPanel')};`,
  `import { FirstSteps } from ${renderer('panels/FirstSteps')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { HealthModal } from ${renderer('panels/StatusBar')};`,
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { openEditorDestination } from ${renderer('lib/open-destination')};`,
  `import { followSmallWindowEdits } from ${renderer('lib/small-window-pages')};`,
  `import { takeHeadingEdits } from ${renderer('lib/first-heading')};`,
  'window.takeHeadingEdits = takeHeadingEdits;',
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', leftTab: 'pages', pageId: state.site.homePageId, firstSteps: window.__record, snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('aside', { id: 'editor-sidebar', className: 'side-panel', style: { width: window.__width, height: '100vh' } }, h('div', { className: 'side-panel-view' }, h(PagesPanel), h(FirstSteps)))));",
  'window.store = useStore;',
  // Project health, for a test that follows the way to the sample content review: drawn while it is open, as Editor does.
  "const Health = () => (useStore((s) => s.modal?.kind === 'health') ? h(HealthModal) : null);",
  "window.showHealth = () => flushSync(() => createRoot(document.body.appendChild(document.createElement('div'))).render(h(Health)));",
  'followSmallWindowEdits();',
  'window.openDestination = openEditorDestination;',
  // The Inspector, for a test that follows a step into it: beside the view, out of the measured room.
  "window.showInspector = () => { const dock = document.body.appendChild(document.createElement('aside')); dock.id = 'dock-panel-inspect'; dock.style.cssText = 'position:fixed;top:0;right:0;width:320px;height:100vh;overflow:auto'; flushSync(() => createRoot(dock).render(h(Inspector))); };"
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  window.edits = [];
  window.errors = [];
  window.addEventListener('error', (e) => window.errors.push(e.message));
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      // No picture of a layout's section: the form shows its sketch.
      if (path === 'app.packPreview') return Promise.resolve(null);
      if (path !== 'project.apply') return any('');
      window.edits.push(args[0].operations);
      return Promise.resolve({ ok: true, revision: 2, results: [{}] });
    }
  });
  window.builder = any('');
`;

async function bundle(): Promise<{ script: string; styles: string }> {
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
        name: 'get-started-room',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: {
        input: '\0entry',
        output: { format: 'iife', codeSplitting: false }
      }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the Pages view did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
const colorIds = (s: ProjectState) => (findTheme(s.site.themeId)?.tokens ?? []).filter((t) => t.group === 'color').map((t) => t.id);
const business = createStarterState('business', 'Harbour Lane Studio', false);
// The same site with contact details of its own, replaced as Find and Replace does: it has Add a page (#6855).
const OWN: Record<string, string> = { email: 'studio@kloof.example', phone: '+27 21 555 0199', address: '4 Dock Road, Cape Town' };
const ownDetails = sampleContactMatches(business).reduce((state, { key }) => {
  const group = sampleContactMatches(state).find((g) => g.key === key)!;
  return applyOperations(state, planReplace(state, group.matches, OWN[group.kind]).operations).state;
}, business);
// A site whose Pages list runs on past the sidebar, so the header menu's order note lands at its foot.
const longList = applyOperations(
  business,
  Array.from({ length: 8 }, (_, i): EditOperation => ({ type: 'page.create', title: `Extra ${i + 1}`, route: `/extra-${i + 1}/` }))
).state;
// The issue's site: three collections listed under the pages.
const collections = applyOperations(
  business,
  (['Advisors', 'Journal', 'Properties'] as const).map(
    (name) =>
      ({
        type: 'collection.create',
        collectionId: name.toLowerCase(),
        name,
        kind: 'editorial',
        route: `/${name.toLowerCase()}/`,
        pages: { detail: true, archive: true }
      }) as EditOperation
  )
).state;

/** Whether a pointer at the middle of what the selector finds (its first 20px for a tall one) finds it. */
const HIT = `(el) => { const r = el.getBoundingClientRect(); const at = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height, 20) / 2); return !!at && el.contains(at); }`;

type Box = { top: number; bottom: number; height: number };
type Room = {
  view: Box;
  panel: Box;
  body: Box;
  card: Box;
  head: boolean;
  cardHead: boolean;
  steps: { scroll: number; client: number };
};

/** Where the view, the Pages panel, its list and the card are drawn, and whether their headings are under the pointer. */
const measure = (p: Page) =>
  p.evaluate<Room>(`(() => {
    const hit = ${HIT};
    const box = (el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, height: r.height }; };
    const panel = document.querySelector('.pages-panel');
    const card = document.querySelector('.get-started');
    const steps = card.querySelector('.get-started-body');
    return {
      view: box(document.querySelector('.side-panel-view')),
      panel: box(panel),
      body: box(panel.querySelector('.panel-body')),
      card: box(card),
      head: hit(panel.querySelector('.panel-head h3')),
      cardHead: hit(card.querySelector('.get-started-toggle')),
      steps: { scroll: steps.scrollHeight, client: steps.clientHeight }
    };
  })()`);

/** Scrolls what the locator finds fully into the list's view, and says whether it is then whole there and under the pointer. */
const reachable = (p: Page, selector: string, index: number) =>
  p.evaluate<boolean>(`(() => {
    const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
    el.scrollIntoView({ block: 'nearest' });
    const port = el.closest('.panel-body, .get-started-body').getBoundingClientRect();
    const r = el.getBoundingClientRect();
    return r.top >= port.top - 0.5 && r.bottom <= port.bottom + 0.5 && (${HIT})(el);
  })()`);

describe.skipIf(!browserInstalled)('Get started beside the Pages list (#1316)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  const packs = json(listThemes());

  beforeAll(async () => {
    [built] = await Promise.all([bundle(), chromium.launch({ headless: true }).then((b) => (browser = b))]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  /** The Pages view in a sidebar `width` wide and `height` tall: the editor's chrome above and below it left out. */
  /** `folded` null opens it with no fold chosen, as a new project's record has. */
  async function open(
    state: ProjectState,
    width: number,
    height: number,
    folded: boolean | null = false,
    wide = 1100,
    motion = false
  ): Promise<Page> {
    const page = await (
      await browser.newContext({
        viewport: { width: wide, height },
        reducedMotion: motion ? 'no-preference' : 'reduce'
      })
    ).newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const record = {
      start: firstStepsStart(state, colorIds(state), {}, state.tokens, sampleContactMatches(state).length > 0),
      ...(folded === null ? {} : { folded })
    };
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js')
        return route.fulfill({
          contentType: 'text/javascript; charset=utf-8',
          body: built.script
        });
      if (path === '/app.css')
        return route.fulfill({
          contentType: 'text/css; charset=utf-8',
          body: built.styles
        });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body style="margin:0"><div id="root"></div><script>${BRIDGE}window.__project = ${json(state)}; window.__packs = ${packs}; window.__record = ${json(record)}; window.__width = ${width};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('.get-started').waitFor();
    expect(errors).toEqual([]);
    return page;
  }

  /** The list ends where the card starts, the card inside the sidebar with its heading in view, as does the list's. */
  function apart(room: Room) {
    expect(room.head).toBe(true);
    expect(room.cardHead).toBe(true);
    expect(room.panel.bottom).toBeLessThanOrEqual(room.card.top + 0.5);
    expect(room.card.bottom).toBeLessThanOrEqual(room.view.bottom + 0.5);
  }

  // #2144: the heading step used to turn the sidebar to Layers, taking the list with it. At 1100px the first selection
  // also closes the Pages view (lib/small-window-pages), which the step must not set off.
  for (const wide of [1440, 1100]) {
    it(`keeps the Pages view while the heading step opens its field, in a ${wide}px window`, async () => {
      const page = await open(business, 280, 820, false, wide);
      try {
        await page.evaluate(
          `window.store.setState({ rightTab: 'styles' }); window.sidebars = []; window.store.subscribe((s, prev) => { if (s.leftTab !== prev.leftTab) window.sidebars.push(s.leftTab); }); window.showInspector();`
        );
        await page.getByRole('button', { name: 'Rewrite the main heading' }).click();
        const heading = firstStepsStart(business, colorIds(business), {}).heading!;
        // The Inspector takes the request and puts the caret in the heading's own text.
        await expect
          .poll(() => page.evaluate(`!!document.activeElement?.closest('#dock-panel-inspect') && document.activeElement.value`))
          .toBe(heading.value);
        expect(await page.evaluate(`window.store.getState().selection?.nodeId`)).toBe(heading.nodeId);
        expect(await page.evaluate(`window.store.getState().rightTab`)).toBe('inspect');
        // Never closed or turned, even for a moment.
        expect(await page.evaluate(`window.sidebars`)).toEqual([]);
        expect(await page.locator('.get-started').isVisible()).toBe(true);
        // The next ordinary selection still gives a small window's canvas the list's width.
        await page.evaluate(
          `(() => { const ref = window.store.getState().selection; window.store.setState({ selection: null }); window.store.setState({ selection: ref }); })()`
        );
        expect(await page.evaluate(`window.store.getState().leftTab`)).toBe(wide < 1360 ? null : 'pages');
        // Any other way to the same field still shows its row in Layers.
        await page.evaluate(
          `window.openDestination({ kind: 'prop', owner: { kind: 'page', id: ${json(business.site.homePageId)} }, nodeId: ${json(heading.nodeId)}, prop: ${json(heading.prop)} })`
        );
        expect(await page.evaluate(`window.store.getState().leftTab`)).toBe('layers');
      } finally {
        await page.context().close();
      }
    });
  }

  // #4994: with a canvas to take it, the step selects the heading on the page to type over, and the right panel a
  // narrow window opened without stays closed, so the page keeps its scale. The field in the Inspector is where it goes
  // should the canvas not begin the edit, unless the author has moved on.
  it('hands the heading to the canvas, keeping the right panel closed and the Pages view, and opens its field should the canvas not begin it', async () => {
    const page = await open(business, 280, 820, false, 1440);
    try {
      const heading = firstStepsStart(business, colorIds(business), {}).heading!;
      await page.evaluate(
        `window.store.setState({ dockOpen: false, dockAwaitsPick: true, mode: 'preview' }); window.requests = []; window.takeHeadingEdits((r) => window.requests.push(r)); window.sidebars = []; window.store.subscribe((s, prev) => { if (s.leftTab !== prev.leftTab) window.sidebars.push(s.leftTab); }); window.showInspector();`
      );
      await page.getByRole('button', { name: 'Rewrite the main heading' }).click();
      const asked = await page.evaluate<{ opening: string; ref: unknown; code: { prop: string; nodeId: string } | null }>(
        `(() => { const r = window.requests[0]; return { opening: r.opening, ref: r.ref, code: r.code }; })()`
      );
      expect(await page.evaluate(`window.requests.length`)).toBe(1);
      const ref = { owner: { kind: 'page', id: business.site.homePageId }, instancePath: [], nodeId: heading.nodeId };
      expect(asked).toMatchObject({ opening: 'w1', ref, code: { nodeId: heading.nodeId, prop: 'heading' } });
      expect(
        await page.evaluate(`(() => { const s = window.store.getState(); return [s.mode, s.selection, s.dockOpen, s.dockAwaitsPick]; })()`)
      ).toEqual(['edit', ref, false, true]);
      expect(await page.evaluate(`window.sidebars`)).toEqual([]);
      // Picked something else meanwhile: the canvas giving up opens nothing over it.
      await page.evaluate(`window.store.setState({ selection: null }); window.requests[0].fallback()`);
      expect(await page.evaluate(`window.store.getState().dockOpen`)).toBe(false);
      // Still on the heading: its field opens in the Inspector, ready to type.
      await page.getByRole('button', { name: 'Rewrite the main heading' }).click();
      await page.evaluate(`window.requests[1].fallback()`);
      await expect
        .poll(() => page.evaluate(`!!document.activeElement?.closest('#dock-panel-inspect') && document.activeElement.value`))
        .toBe(heading.value);
      expect(await page.evaluate(`window.store.getState().dockOpen`)).toBe(true);
      expect(await page.evaluate(`window.sidebars`)).toEqual([]);
    } finally {
      await page.context().close();
    }
  });

  // A step taken from Preview goes back to Edit, which selects again what was selected before.
  it('keeps the Pages view when a step leaves Preview in a small window', async () => {
    const page = await open(ownDetails, 280, 820);
    try {
      const home = business.site.homePageId;
      const nodeId = firstStepsStart(business, colorIds(business), {}).heading!.nodeId;
      const ref = { owner: { kind: 'page', id: home }, instancePath: [], nodeId };
      await page.evaluate(
        `window.store.setState({ mode: 'preview', previewReturn: { pageId: ${json(home)}, ref: ${json(ref)}, revision: 1, definitionId: null } })`
      );
      await page.getByRole('button', { name: 'Add a page' }).click();
      expect(
        await page.evaluate(`(() => { const s = window.store.getState(); return [s.mode, s.selection?.nodeId, s.leftTab]; })()`)
      ).toEqual(['edit', nodeId, 'pages']);
    } finally {
      await page.context().close();
    }
  });

  // The brand color step is completed by its own link (#2896): Site styles at Brand color, with no pointer to another place.
  it('takes Choose your brand color to Site styles, with no second link to another place', async () => {
    const page = await open(business, 280, 820);
    try {
      expect(await page.getByRole('button', { name: /Change colors in Site styles|Change name/ }).count()).toBe(0);
      // The step is one button: no second link in its row, and no pointer to another place in its hint.
      expect(await page.locator('.get-started-list li').filter({ hasText: 'Choose your brand color' }).getByRole('button').count()).toBe(1);
      await page.getByRole('button', { name: 'Choose your brand color' }).click();
      expect(await page.evaluate(`(() => { const s = window.store.getState(); return [s.workspace, s.rightTab, s.dockOpen]; })()`)).toEqual(
        [null, 'styles', true]
      );
    } finally {
      await page.context().close();
    }
  });

  // #4957: Content mode protects the design, so the list leaves out the steps it refuses and counts the rest.
  it('folds itself as the site grows past its start, focus going to its heading, until the author opens it again (#5315)', async () => {
    const page = await open(business, 280, 820, null);
    const toggle = page.locator('.get-started-toggle');
    const addPages = (n: number) =>
      page.evaluate(
        `window.store.setState((s) => { const pages = { ...s.snapshot.state.pages }; const order = [...s.snapshot.state.site.pageOrder]; const home = pages[s.snapshot.state.site.homePageId]; const from = Object.keys(pages).length; for (let i = from; i < from + ${n}; i++) { const id = 'pg_detail' + i; pages[id] = { ...home, id, title: 'Detail ' + i, route: '/services/detail-' + i + '/' }; order.push(id); } return { snapshot: { ...s.snapshot, state: { ...s.snapshot.state, pages, site: { ...s.snapshot.state.site, pageOrder: order } } } }; })`
      );
    try {
      expect(await toggle.getAttribute('aria-expanded')).toBe('true');
      // The page step's one page leaves it open.
      await addPages(1);
      expect(await toggle.getAttribute('aria-expanded')).toBe('true');
      await page.getByRole('button', { name: 'Choose your brand color' }).focus();
      await addPages(3);
      await expect.poll(() => toggle.getAttribute('aria-expanded')).toBe('false');
      expect(await page.locator('.get-started-body').isHidden()).toBe(true);
      expect(await page.evaluate<string>('document.activeElement.className')).toBe('get-started-toggle');
      // Nothing is saved for a fold the author did not make.
      expect(await page.evaluate('window.store.getState().firstSteps.folded')).toBeUndefined();
      // Opened again by the author, it stays open however the site grows, and once it is online.
      await toggle.click();
      expect(await toggle.getAttribute('aria-expanded')).toBe('true');
      expect(await page.evaluate('window.store.getState().firstSteps.folded')).toBe(false);
      await addPages(6);
      await page.evaluate(`window.store.setState((s) => ({ firstSteps: { ...s.firstSteps, online: true } }))`);
      expect(await toggle.getAttribute('aria-expanded')).toBe('true');
    } finally {
      await page.context().close();
    }
  });

  it('shows and counts only the steps Content mode allows', async () => {
    const page = await open({ ...business, manifest: { ...business.manifest, editingMode: 'content' } }, 280, 820);
    const heading = firstStepsStart(business, colorIds(business), {}).heading!;
    try {
      expect(await page.locator('.gs-step-title').allTextContents()).toEqual([
        'Rewrite the main heading',
        'Preview your site',
        'Publish or export your site'
      ]);
      expect(await page.locator('.get-started-toggle').textContent()).toContain('0 of /3');
      // Unlocking the design brings the other steps back, and focus on a list it replaces goes to its heading.
      await page.evaluate(`window.store.setState((s) => ({ firstSteps: { ...s.firstSteps, previewed: true, online: true } }))`);
      await page.evaluate(
        `window.store.setState((s) => { const p = structuredClone(s.snapshot.state.pages); p[${json(business.site.homePageId)}].nodes[${json(heading.nodeId)}].props.heading = 'Words of our own'; return { snapshot: { ...s.snapshot, state: { ...s.snapshot.state, pages: p } } }; })`
      );
      await page.getByRole('button', { name: 'Hide this list' }).focus();
      await page.evaluate(
        `window.store.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, manifest: { ...s.snapshot.state.manifest, editingMode: 'full' } } } }))`
      );
      await page.getByRole('button', { name: 'Choose your brand color' }).waitFor();
      expect(await page.locator('.gs-step').count()).toBe(5);
      expect(await page.evaluate<string>('document.activeElement.className')).toBe('get-started-toggle');
    } finally {
      await page.context().close();
    }
  });

  // The narrowest sidebar in the smallest window (1100x700), at 150%: 387px under the editor's chrome.
  it('shows all three pages whole at 150%, the card giving way to them', async () => {
    const page = await open(business, 200, 387);
    try {
      const room = await measure(page);
      apart(room);
      const rows = await page.locator('.pages-list .page-row').count();
      expect(rows).toBe(Object.keys(business.pages).length);
      // Every row is whole in the list without scrolling it, and under the pointer.
      const whole = await page.evaluate<boolean[]>(
        `(() => { const port = document.querySelector('.pages-panel .panel-body').getBoundingClientRect(); return [...document.querySelectorAll('.pages-list .page-row')].map((r) => { const b = r.getBoundingClientRect(); return b.top >= port.top - 0.5 && b.bottom <= port.bottom + 0.5 && (${HIT})(r); }); })()`
      );
      expect(whole).toEqual(whole.map(() => true));
      // What the card no longer has room for scrolls inside it, under its heading, to the last step, by wheel too.
      expect(room.steps.scroll).toBeGreaterThan(room.steps.client);
      expect(await page.evaluate<string>(`getComputedStyle(document.querySelector('.get-started-body')).overflowY`)).toBe('auto');
      expect(await reachable(page, '.gs-step', 4)).toBe(true);
      expect((await measure(page)).cardHead).toBe(true);
    } finally {
      await page.context().close();
    }
  });

  // The sidebar's 200px minimum (#2153): the heading shows whole, never cut to "Get st…".
  it('keeps the Get started heading whole at the sidebar minimum width', async () => {
    const page = await open(business, 200, 600);
    try {
      const title = await page.evaluate<{ cut: boolean; text: string }>(
        `(() => { const t = document.querySelector('.get-started-title'); return { cut: t.scrollWidth > t.clientWidth, text: t.textContent }; })()`
      );
      expect(title).toEqual({ cut: false, text: 'Get started' });
      const fits = await page.evaluate<boolean>(
        `(() => { const h = document.querySelector('.get-started-head').getBoundingClientRect(); return [...document.querySelectorAll('.get-started-head > *')].every((e) => e.getBoundingClientRect().right <= h.right + 0.5); })()`
      );
      expect(fits).toBe(true);
      const toggleCut = await page.evaluate<boolean>(
        `(() => { const t = document.querySelector('.get-started-toggle'); return t.scrollWidth > t.clientWidth + 0.5; })()`
      );
      expect(toggleCut).toBe(false);
      // At the default font the count shortens to "0/5" and stays on the heading's line wherever it fits beside it
      // (macOS's font, with room to spare). Linux's fallback sans (DejaVu) is about 12px too wide for both, so there the
      // count goes under the heading, as it does for Verdana below: it shows either way, since it is the list's only
      // measure of progress (#6748). Whether it fits beside the heading is measured from the natural widths.
      const count = () =>
        page.evaluate<{ shown: boolean; slash: boolean; fits: boolean }>(
          `(() => { const l = document.querySelector('.get-started-label'); const t = l.getBoundingClientRect(); const c = document.querySelector('.get-started-count').getBoundingClientRect(); const h = document.querySelector('.get-started-title').getBoundingClientRect(); return { shown: c.top >= t.top - 0.5 && c.bottom <= t.bottom + 0.5 && c.right <= t.right + 0.5, slash: getComputedStyle(document.querySelector('.gs-count-slash')).display !== 'none', fits: h.width + parseFloat(getComputedStyle(l).columnGap) + c.width <= t.width + 0.5 }; })()`
        );
      expect(await count()).toMatchObject({ shown: true, slash: true });
      // A wider font (Linux's fallback sans, here Verdana) has no room for both on one line: the count goes under the
      // heading, which stays whole and in the button.
      await page.addStyleTag({ content: '.get-started { font-family: Verdana, "DejaVu Sans", sans-serif !important }' });
      expect(
        await page.evaluate<boolean>(
          `(() => { const t = document.querySelector('.get-started-toggle'); return t.scrollWidth > t.clientWidth + 0.5; })()`
        )
      ).toBe(false);
      expect(
        await page.evaluate<boolean>(
          `(() => { const t = document.querySelector('.get-started-title'); const b = document.querySelector('.get-started-toggle').getBoundingClientRect(); const r = t.getBoundingClientRect(); return t.scrollWidth <= t.clientWidth && r.right <= b.right + 0.5; })()`
        )
      ).toBe(true);
      expect(await count()).toMatchObject({ shown: true, fits: false });
      expect(
        await page.evaluate<boolean>(
          `(() => { const c = document.querySelector('.get-started-count').getBoundingClientRect(); const t = document.querySelector('.get-started-title').getBoundingClientRect(); return c.top >= t.bottom - 0.5; })()`
        )
      ).toBe(true);
    } finally {
      await page.context().close();
    }
  });

  // At 200%: 270px. The list scrolls now, and every row can still be scrolled to and pointed at.
  it('keeps every page reachable at 200%', async () => {
    const page = await open(business, 200, 270);
    try {
      const room = await measure(page);
      apart(room);
      for (let i = 0; i < Object.keys(business.pages).length; i++) expect(await reachable(page, '.pages-list .page-row', i)).toBe(true);
      expect(await reachable(page, '.gs-step', 4)).toBe(true);
    } finally {
      await page.context().close();
    }
  });

  // A 900px window's sidebar, with the issue's three collections: the list keeps most of it, and the last
  // collection's Index settings can be scrolled to and pressed.
  it('keeps most of a 900px sidebar for a site with three collections', async () => {
    const page = await open(collections, 280, 820);
    try {
      const room = await measure(page);
      apart(room);
      expect(room.card.height).toBeLessThanOrEqual(room.view.height * 0.4 + 0.5);
      expect(room.body.height).toBeGreaterThan(room.view.height / 2);
      const toggles = await page.locator('.pages-collection-toggle').count();
      expect(toggles).toBeGreaterThan(0);
      expect(await reachable(page, '.pages-collection-toggle', toggles - 1)).toBe(true);
      const last = page.locator('.pages-collection-toggle').last();
      await last.click();
      expect(await last.getAttribute('aria-expanded')).toBe('true');
    } finally {
      await page.context().close();
    }
  });

  // #3100: Index settings opened at the foot of the list ran on under the card, cutting Design index off. Opening them
  // scrolls the list so the settings show as far as the list has room, with their toggle still in view above them.
  it('brings Index settings opened at the foot of the list into view above the card', async () => {
    const page = await open(collections, 280, 820, false, 1440);
    try {
      const last = page.locator('.pages-collection-toggle').last();
      // The toggle in view at the very foot of the list, as when an author has just scrolled down to it.
      await page.evaluate(`(() => {
        const t = [...document.querySelectorAll('.pages-collection-toggle')].pop();
        const body = t.closest('.panel-body');
        body.scrollTop += t.getBoundingClientRect().bottom - body.getBoundingClientRect().bottom;
      })()`);
      expect(await page.evaluate<boolean>(`(${HIT})([...document.querySelectorAll('.pages-collection-toggle')].pop())`)).toBe(true);
      await last.click();
      expect(await last.getAttribute('aria-expanded')).toBe('true');
      const seen = await page.evaluate<{ toggle: boolean; design: boolean; designWhole: boolean }>(`(() => {
        const toggle = [...document.querySelectorAll('.pages-collection-toggle')].pop();
        const design = document.querySelector('[data-testid="design-index-properties"]');
        const port = design.closest('.panel-body').getBoundingClientRect();
        const r = design.getBoundingClientRect();
        const t = toggle.getBoundingClientRect();
        return {
          toggle: t.top >= port.top - 0.5 && (${HIT})(toggle),
          design: (${HIT})(design),
          designWhole: r.top >= port.top - 0.5 && r.bottom <= port.bottom + 0.5
        };
      })()`);
      expect(seen).toEqual({ toggle: true, design: true, designWhole: true });
      // Settings remembered open are drawn open next time, and only the author's own opening scrolls the list.
      await page.reload();
      await page.locator('.get-started').waitFor();
      expect(await last.getAttribute('aria-expanded')).toBe('true');
      expect(await page.evaluate<number>(`document.querySelector('.pages-panel .panel-body').scrollTop`)).toBe(0);
    } finally {
      await page.context().close();
    }
  });

  // #4056: the header menu's order note opened at the foot of a list that runs under the card, cutting its last buttons off.
  it('brings the header menu order note into view above the card', async () => {
    const page = await open(longList, 280, 820, false, 1440);
    try {
      const ids = longList.site.pageOrder;
      // A page the header menu links to, moved down: the note follows the list, wherever the page lands.
      const moving = page.locator(`.pages-list [data-page="${ids[1]}"]`);
      await moving.focus();
      await moving.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+Shift+ArrowDown`);
      await page.waitForFunction(`window.edits.length === 1`);
      const moved = (await page.evaluate<Array<Array<{ pageIds: string[] }>>>('window.edits'))[0][0].pageIds;
      await page.evaluate(
        `window.store.setState((s) => ({ snapshot: { ...s.snapshot, revision: 2, state: { ...s.snapshot.state, site: { ...s.snapshot.state.site, pageOrder: ${json(moved)} } } } }))`
      );
      await page.locator('.pages-order-note').waitFor();
      await page.waitForTimeout(150);
      const seen = await page.evaluate<{ whole: boolean; buttons: boolean[] }>(`(() => {
        const note = document.querySelector('.pages-order-note');
        const port = note.closest('.panel-body').getBoundingClientRect();
        const r = note.getBoundingClientRect();
        return {
          whole: r.top >= port.top - 0.5 && r.bottom <= port.bottom + 0.5,
          buttons: [...note.querySelectorAll('button')].map((b) => (${HIT})(b))
        };
      })()`);
      expect(seen.whole).toBe(true);
      expect(seen.buttons.length).toBeGreaterThanOrEqual(3);
      expect(seen.buttons.every(Boolean)).toBe(true);
    } finally {
      await page.context().close();
    }
  });

  /** Whether each of what the selector finds is whole in the list's view and under the pointer, as drawn: nothing is
   *  scrolled to look. */
  const inView = (p: Page, selector: string) =>
    p.evaluate<boolean[]>(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((el) => {
      const port = el.closest('.panel-body');
      const top = port.getBoundingClientRect().top + port.clientTop;
      const bottom = top + port.clientHeight;
      const r = el.getBoundingClientRect();
      return r.top >= top - 0.5 && r.bottom <= bottom + 0.5 && (${HIT})(el);
    })`);
  const NOTE_BUTTONS = '.pages-order-note .pages-order-actions button';
  /** All of the note's buttons are drawn whole in the list's view. */
  const noteButtonsShown = async (p: Page) => {
    const shown = await inView(p, NOTE_BUTTONS);
    expect(shown.length).toBeGreaterThanOrEqual(3);
    expect(shown.every(Boolean)).toBe(true);
  };

  // #5215: a laptop's sidebar (a 1200x780 window), where the open card left the list about 330px, so Add page opened from
  // Get started showed its title field with Add page and Cancel cut off under the card.
  it('makes room for Add page and Cancel when Get started opens the form', async () => {
    const page = await open(ownDetails, 200, 700, false, 1200);
    try {
      await page.getByRole('button', { name: 'Add a page' }).click();
      await page.locator('#pages-add-form').waitFor();
      await page.waitForTimeout(150);
      expect(await page.evaluate(`document.activeElement?.closest('#pages-add-form') !== null`)).toBe(true);
      // The title field the caret is in, Add page and Cancel, all at once; and the card keeps its heading.
      const fields = '#pages-add-form > input, #pages-add-form .pages-add-actions > button';
      expect(await inView(page, fields)).toEqual([true, true, true]);
      expect((await measure(page)).cardHead).toBe(true);
      // A Find count coming in over the list, with a titled form waiting: the card gives way to it.
      await page.keyboard.type('Team');
      // With a title typed, Add page is the form's alone, which creates the page: the header's button only goes back
      // to the title, and says so.
      expect((await page.locator('.pages-head-add').textContent())?.trim()).toBe('Edit title');
      expect(await page.getByRole('button', { name: 'Add page', exact: true }).count()).toBe(1);
      await page.locator('.pages-find input').fill('o');
      await page.locator('.pages-find-count').waitFor();
      await page.waitForTimeout(150);
      expect(await inView(page, fields)).toEqual([true, true, true]);
      await page.locator('.pages-find input').fill('');
      await page.locator('#pages-add-form > input').focus();
      // A title over the limit adds a line under the field: the card gives way to that too.
      await page.keyboard.type('x'.repeat(90));
      await page.locator('#pages-add-title-note').waitFor();
      await page.waitForTimeout(150);
      expect(await inView(page, fields)).toEqual([true, true, true]);
      // Cancel gives the card its room back.
      const before = (await measure(page)).card.height;
      await page.locator('#pages-add-form').getByRole('button', { name: 'Cancel' }).click();
      await page.locator('#pages-add-form').waitFor({ state: 'detached' });
      expect((await measure(page)).card.height).toBeGreaterThan(before);
      expect(await page.evaluate('window.errors')).toEqual([]);
    } finally {
      await page.context().close();
    }
  });

  // #5215: in a narrow, laptop-height sidebar the order note was sliced mid-line above the card, and narrowing the
  // sidebar later (its lines wrapping taller) pushed its buttons back under the card.
  /** Moves the second page down in a long list whose header menu keeps its own order, so the order note opens. */
  async function moveForNote(page: Page) {
    const ids = longList.site.pageOrder;
    const moving = page.locator(`.pages-list [data-page="${ids[1]}"]`);
    await moving.focus();
    await moving.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+Shift+ArrowDown`);
    await page.waitForFunction(`window.edits.length === 1`);
    const moved = (await page.evaluate<Array<Array<{ pageIds: string[] }>>>('window.edits'))[0][0].pageIds;
    await page.evaluate(
      `window.store.setState((s) => ({ snapshot: { ...s.snapshot, revision: 2, state: { ...s.snapshot.state, site: { ...s.snapshot.state.site, pageOrder: ${json(moved)} } } } }))`
    );
    await page.locator('.pages-order-note').waitFor();
  }
  const listTop = (p: Page) => p.evaluate<number>(`document.querySelector('.pages-panel .panel-body').scrollTop`);
  /** The author's own wheel over the list, slowly up to its top: a gesture that runs on for well over a second. */
  async function wheelToTop(page: Page) {
    const port = (await page.locator('.pages-panel .panel-body').boundingBox())!;
    await page.mouse.move(port.x + port.width / 2, port.y + 40);
    const started = Date.now();
    while ((await listTop(page)) > 0 || Date.now() - started < 1500) {
      await page.mouse.wheel(0, -40);
      await page.waitForTimeout(120);
    }
    await page.waitForTimeout(150);
  }

  it('keeps the header menu order note and its buttons in view as the sidebar narrows', async () => {
    const page = await open(longList, 220, 700, false, 1200);
    try {
      await moveForNote(page);
      await page.waitForTimeout(150);
      await noteButtonsShown(page);
      // The sidebar narrows: the note's lines wrap and it grows past where it was revealed.
      await page.evaluate(`document.getElementById('editor-sidebar').style.width = '200px'`);
      await page.waitForTimeout(150);
      await noteButtonsShown(page);
      // The window gets shorter: the list's view shrinks under the note, and the card gives way to it, its steps
      // scrolling under its heading.
      await page.setViewportSize({ width: 1200, height: 640 });
      await page.waitForTimeout(150);
      await noteButtonsShown(page);
      const room = await measure(page);
      expect(room.cardHead).toBe(true);
      expect(room.steps.scroll).toBeGreaterThan(room.steps.client);
      // Shorter still, the note runs taller than the list's view: its buttons show, at the view's foot.
      await page.setViewportSize({ width: 1200, height: 440 });
      await page.waitForTimeout(150);
      expect(
        await page.evaluate<boolean>(
          `document.querySelector('.pages-order-note').offsetHeight > document.querySelector('.pages-panel .panel-body').clientHeight`
        )
      ).toBe(true);
      await noteButtonsShown(page);
      // An author who scrolled away from the note is left where they are when the sidebar reflows, however long after
      // they last touched the list the scroll came (a scrollbar drag, a pan, momentum).
      await page.waitForTimeout(1200);
      await page.evaluate(`document.querySelector('.pages-panel .panel-body').scrollTop = 0`);
      await page.waitForTimeout(150);
      await page.evaluate(`document.getElementById('editor-sidebar').style.width = '240px'`);
      await page.setViewportSize({ width: 1200, height: 620 });
      await page.waitForTimeout(150);
      expect(await listTop(page)).toBe(0);
      expect(await page.evaluate('window.errors')).toEqual([]);
    } finally {
      await page.context().close();
    }
  });

  // The note's first reveal scrolls smoothly: the sidebar reflowing while it runs still ends with the buttons in view,
  // and the author's own scroll away is still theirs.
  it('keeps the order note revealed through a reflow while it scrolls into view', async () => {
    const page = await open(longList, 220, 700, false, 1200, true);
    try {
      await moveForNote(page);
      await page.setViewportSize({ width: 1200, height: 620 });
      await page.waitForTimeout(1000);
      await noteButtonsShown(page);
      await wheelToTop(page);
      await page.evaluate(`document.getElementById('editor-sidebar').style.width = '200px'`);
      await page.waitForTimeout(600);
      expect(await listTop(page)).toBe(0);
      expect(await page.evaluate('window.errors')).toEqual([]);
    } finally {
      await page.context().close();
    }
  });

  // Far past any usual zoom (a 130px sidebar), the card still shows a step under its heading: a one-line
  // step fits whole.
  it('keeps a step in view in the shortest sidebar', async () => {
    const page = await open(ownDetails, 200, 130);
    try {
      const room = await measure(page);
      expect(room.cardHead).toBe(true);
      expect(room.card.bottom).toBeLessThanOrEqual(room.view.bottom + 0.5);
      expect(room.steps.client).toBeGreaterThanOrEqual(30);
      expect(await reachable(page, '.gs-step', 2)).toBe(true);
    } finally {
      await page.context().close();
    }
  });

  it('leaves a tall sidebar as it was: the whole card shows, with nothing to scroll', async () => {
    const page = await open(business, 280, 1000);
    try {
      const room = await measure(page);
      apart(room);
      expect(room.steps.scroll).toBeLessThanOrEqual(room.steps.client);
    } finally {
      await page.context().close();
    }
  });

  it('keeps a folded card to its heading, whole, in a short sidebar', async () => {
    const page = await open(collections, 200, 270, true);
    try {
      const room = await measure(page);
      apart(room);
      expect(room.card.height).toBeLessThan(60);
    } finally {
      await page.context().close();
    }
  });

  // #6748: the count is the list's one measure of progress. No meter repeats it, and only the suggested step has an open
  // ring: the steps still to come keep their mark column empty, so the card shows what to do now, not how much is left.
  it('measures progress by the count alone, with one open ring', async () => {
    const page = await open(business, 280, 820);
    try {
      expect(await page.locator('.get-started-meter').count()).toBe(0);
      expect(await page.locator('.get-started-count').innerText()).toBe('0 of 5');
      const rings = await page.evaluate<boolean[]>(
        `[...document.querySelectorAll('.get-started-list .gs-step')].map((b) => getComputedStyle(b.querySelector('.gs-step-mark')).boxShadow !== 'none')`
      );
      expect(rings).toEqual([true, false, false, false, false]);
      expect(await page.locator('.gs-step.next').count()).toBe(1);
    } finally {
      await page.context().close();
    }
  });

  // #6748: the finished list names how far the site got, leads with what is left, and in a narrow sidebar takes short
  // words that are also what it is called.
  it('names its outcome when every step is done, in short words at the narrowest sidebar', async () => {
    const finish = (outcome: string | null) =>
      page.evaluate(
        `window.store.setState((s) => { const r = s.firstSteps; return { firstSteps: { ...r, previewed: true, online: true, outcome: ${outcome ? json(outcome) : 'undefined'}, folded: false, visitor: { dismissed: true }, start: { ...r.start, heading: { ...r.start.heading, value: 'Before' }, headings: ['Before'], colors: '', pages: r.start.pages.slice(1) } } }; })`
      );
    const heading = () => page.evaluate<string>(`document.querySelector('.get-started-title').innerText`);
    const page = await open(ownDetails, 280, 820);
    try {
      await finish('exported');
      await page.locator('.get-started-done').waitFor();
      expect(await heading()).toBe('Files exported');
      expect(await page.locator('.get-started-done p').textContent()).toMatch(/^Upload your site’s files to a host/);
      expect(await page.getByRole('button', { name: 'Hide this list' }).getAttribute('aria-describedby')).toBeTruthy();
      await finish('pushed');
      expect(await heading()).toBe('Pushed to Git');
      await finish('live');
      expect(await heading()).toBe('Site online');
      // No outcome (Content mode leaves publishing out): nothing is asked of the author.
      await finish(null);
      expect(await heading()).toBe('All set');
      expect(await page.locator('.get-started-done p').textContent()).toBe('You’ve done all five steps.');
    } finally {
      await page.context().close();
    }
    const narrow = await open(ownDetails, 200, 820);
    try {
      await narrow.evaluate(
        `window.store.setState((s) => { const r = s.firstSteps; return { firstSteps: { ...r, previewed: true, online: true, outcome: 'exported', folded: true, visitor: { dismissed: true }, start: { ...r.start, heading: { ...r.start.heading, value: 'Before' }, headings: ['Before'], colors: '', pages: r.start.pages.slice(1) } } }; })`
      );
      await expect.poll(() => narrow.evaluate<string>(`document.querySelector('.get-started-title').innerText`)).toBe('Exported');
      // What shows is what it is called, and it is whole beside the count and Hide.
      expect(await narrow.getByRole('button', { name: /^Exported/ }).count()).toBe(1);
      expect(
        await narrow.evaluate<boolean>(
          `(() => { const t = document.querySelector('.get-started-title'); return t.scrollWidth <= t.clientWidth; })()`
        )
      ).toBe(true);
    } finally {
      await narrow.context().close();
    }
  });

  // #6859: files exported before the form was as it is now are never offered to test.
  it('leads to another export while the exported files don’t have the form as it is now', async () => {
    const quoted = structuredClone(business);
    const home = quoted.pages[quoted.site.homePageId];
    const form = makeInstance(quoted.components[installComponent(quoted, 'contact.form')], {
      provider: 'endpoint',
      endpoint: 'https://forms.spoke.example/quotes'
    });
    home.nodes[form.id] = form;
    home.rootIds.push(form.id);
    const prints = exportedPrints(quoted);
    expect(prints.contact).toBeTruthy();
    const page = await open(quoted, 280, 820);
    try {
      // The record first, then each export on its own, as the editor hears of one; never folded by the author.
      await page.evaluate(
        `window.store.setState((s) => ({ firstSteps: { ...s.firstSteps, previewed: true, online: true, outcome: 'exported', folded: undefined, visitor: { goal: 'contact' }, start: { ...s.firstSteps.start, heading: { ...s.firstSteps.start.heading, value: 'Before' }, headings: ['Before'], colors: '', pages: s.firstSteps.start.pages.slice(1), sampleContacts: false } } }))`
      );
      const exportedForms = (forms: ExportedForms) =>
        page.evaluate(`window.store.setState((s) => ({ snapshot: { ...s.snapshot, exportedForms: ${json(forms)} } }))`);
      await exportedForms({});
      const stage = page.getByTestId('gs-route-stage');
      await expect.poll(() => stage.getAttribute('data-stage')).toBe('unexported');
      expect(await page.locator('.get-started-toggle').getAttribute('aria-expanded')).toBe('true');
      expect(await stage.textContent()).toMatch(/^The files you last exported don’t have your contact form as it is now\./);
      expect(await page.locator('.get-started-done p').first().textContent()).toMatch(/^Export your site again before you upload/);
      expect(await page.getByRole('button', { name: 'It reached my inbox' }).count()).toBe(0);
      await page.getByRole('button', { name: 'Export again' }).click();
      expect(await page.evaluate(`window.store.getState().modal`)).toEqual({ kind: 'export', tab: 'files' });
      await page.evaluate(`window.store.setState({ modal: null })`);
      const visibility = (v: string) =>
        page.evaluate(
          `window.store.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, site: { ...s.snapshot.state.site, visibility: ${json(v)} } } } }))`
        );
      await visibility('coming-soon');
      await expect.poll(() => stage.textContent()).toMatch(/^Coming soon is on, so an export has the holding page alone\./);
      expect(await page.getByRole('button', { name: 'Export again' }).count()).toBe(0);
      await visibility('public');
      await exportedForms(prints);
      await expect.poll(() => stage.getAttribute('data-stage')).toBe('exported');
      // Nothing to do in the editor now: the list folds itself, and opened it takes the owner's word.
      const toggle = page.locator('.get-started-toggle');
      await expect.poll(() => toggle.getAttribute('aria-expanded')).toBe('false');
      await toggle.click();
      expect(await page.getByRole('button', { name: 'It reached my inbox' }).count()).toBe(1);
      expect(await page.getByRole('button', { name: 'Export again' }).count()).toBe(0);
    } finally {
      await page.context().close();
    }
  });

  // #6819: a site whose pages are enough finishes without another, and skipping the page ticks nothing else.
  it('lets the owner skip adding a page, finishing the list without ticking another step', async () => {
    const set = (patch: string) =>
      page.evaluate(
        `window.store.setState((s) => { const r = s.firstSteps; return { firstSteps: { ...r, ${patch}, start: { ...r.start, heading: { ...r.start.heading, value: 'Before' }, headings: ['Before'], colors: '' } } }; })`
      );
    const count = () => page.locator('.get-started-count').innerText();
    const page = await open(ownDetails, 280, 820);
    const skip = page.getByRole('button', { name: 'Skip adding a page' });
    try {
      // Offered whenever adding a page is still to do, not only once it is next.
      expect(await page.locator('.gs-step.next').innerText()).toContain('Rewrite the main heading');
      expect(await skip.count()).toBe(1);
      await set('previewed: false');
      await expect.poll(count).toBe('2 of 5');
      await skip.focus();
      await skip.click();
      // Left out, not done: Preview and Publish still wait, and Preview is next.
      await expect.poll(count).toBe('2 of 4');
      expect(await page.getByRole('button', { name: 'Add a page' }).count()).toBe(0);
      expect(await page.locator('.gs-step.next').innerText()).toContain('Preview your site');
      expect(
        await page.evaluate(`(({ previewed, online, skipPage }) => ({ previewed, online, skipPage }))(window.store.getState().firstSteps)`)
      ).toEqual({
        previewed: false,
        skipPage: true
      });
      // Focus stays in the card rather than going with the button.
      expect(await page.evaluate(`!!document.activeElement?.closest('.get-started')`)).toBe(true);
      // Undo offers the step again.
      await page.evaluate(`window.store.getState().toasts.at(-1).action.run()`);
      await expect.poll(count).toBe('2 of 5');
      // The issue's site: everything else done, exported, and only the page left.
      await set(`previewed: true, online: true, outcome: 'exported'`);
      await expect.poll(count).toBe('4 of 5');
      await skip.click();
      await page.locator('.get-started-done').waitFor();
      expect(await page.locator('.get-started-title').innerText()).toBe('Files exported');
      expect(await page.locator('.get-started-done p').textContent()).toBe(
        'Upload your site’s files to a host so visitors can reach it. You’ve done all four steps.'
      );
    } finally {
      await page.context().close();
    }
  });

  describe('the starter’s contact details (#6855)', () => {
    const step = (page: Page) => page.getByRole('button', { name: 'Add your contact details' });
    const count = (page: Page) => page.locator('.get-started-count').innerText();
    /** The issue's site: its heading rewritten and its color picked, as the list measures them. */
    const begun = (page: Page, patch = '') =>
      page.evaluate(
        `window.store.setState((s) => { const r = s.firstSteps; return { firstSteps: { ...r, ${patch} start: { ...r.start, heading: { ...r.start.heading, value: 'Before' }, headings: ['Before'], colors: '' } } }; })`
      );
    const snapshot = (page: Page, patch: string) =>
      page.evaluate(`window.store.setState((s) => ({ snapshot: { ...s.snapshot, savedCopies: [], assetUsage: {}, ${patch} } }))`);
    const health = (page: Page) => page.evaluate(`window.store.setState({ settings: { ai: { enabled: false } } }); window.showHealth()`);
    /** The contact detail whose row holds the focus, and the button it is on. */
    const at = (page: Page) =>
      page.evaluate(
        `(() => { const a = document.activeElement; return [a?.closest('[data-item^="contact:"]')?.dataset.item ?? null, a?.closest('[data-group]')?.dataset.group ?? null, a?.tagName]; })()`
      );

    it('are the next step in place of a page, opening their review, and tick it once each is replaced or kept', async () => {
      const page = await open(business, 280, 1000, false, 1440);
      try {
        await snapshot(page, `diagnostics: ${json(validateState(business).filter(isSampleFinding))}`);
        await begun(page);
        await expect.poll(() => count(page)).toBe('2 of 5');
        expect(await page.locator('.gs-step.next').innerText()).toContain('Add your contact details');
        expect(await page.getByRole('button', { name: 'Add a page' }).count()).toBe(0);
        // The general review keeps its own way in.
        expect(await page.getByRole('button', { name: 'Review sample content' }).count()).toBe(1);
        await health(page);
        await step(page).click();
        await page.locator('.modal').waitFor();
        expect(await at(page)).toEqual(['contact:email', 'review', 'BUTTON']);
        // Each kept on purpose: focus goes on to the next, and the step is ticked with the last.
        const keep = page.locator('.modal [data-item^="contact:"]').getByRole('button', { name: 'Keep it' });
        for (let left = 3; left > 0; left--) {
          expect(await keep.count()).toBe(left);
          // Every one is needed: the step is still to do while any is left.
          expect(await count(page)).toBe('2 of 5');
          await keep.first().click();
          if (left > 1) await expect.poll(() => at(page)).toEqual([left === 3 ? 'contact:phone' : 'contact:address', 'review', 'BUTTON']);
        }
        await expect.poll(() => keep.count()).toBe(0);
        await page.keyboard.press('Escape');
        await page.locator('.modal').waitFor({ state: 'detached' });
        expect(await count(page)).toBe('3 of 5');
        expect(await page.locator('.gs-step.next').innerText()).toContain('Preview your site');
        expect(await page.getByRole('button', { name: 'Skip adding contact details' }).count()).toBe(0);
        // Reviewed again, it is still to do; replaced on the site, it is done.
        await page.evaluate(`window.store.setState({ keptSamples: [] })`);
        await expect.poll(() => count(page)).toBe('2 of 5');
        await snapshot(page, `state: ${json(ownDetails)}`);
        await expect.poll(() => count(page)).toBe('3 of 5');
        expect(await page.evaluate('window.errors')).toEqual([]);
      } finally {
        await page.context().close();
      }
    });

    it('keep the list open and lead to their rows among the warnings once the site has gone out', async () => {
      const page = await open(business, 280, 1000, null, 1440);
      try {
        // Past the 20 warnings listed at first, and one problem: the details come after them all.
        const warnings = Array.from({ length: 30 }, (_, i) => ({
          severity: 'warning',
          code: `OTHER_${i}`,
          message: `Something else to check ${i}.`,
          owner: { kind: 'page', id: business.site.homePageId }
        }));
        const problem = { severity: 'error', code: 'BROKEN', message: 'Something to fix.' };
        await snapshot(page, `unexported: null, diagnostics: ${json([problem, ...warnings])}`);
        await begun(page, `previewed: true, online: true, outcome: 'exported',`);
        // The issue's finished guide: still one step short, and shown.
        await expect.poll(() => count(page)).toBe('4 of 5');
        expect(await page.locator('.get-started-toggle').getAttribute('aria-expanded')).toBe('true');
        expect(await page.locator('.get-started-done').count()).toBe(0);
        await health(page);
        await step(page).click();
        await page.locator('.modal').waitFor();
        expect(await at(page)).toEqual(['contact:email', 'warnings', 'BUTTON']);
        const row = (await page.locator('.modal [data-item="contact:email"]').boundingBox())!;
        const body = (await page.locator('.modal .health-body').boundingBox())!;
        expect(row.y).toBeGreaterThanOrEqual(body.y);
        expect(row.y + row.height).toBeLessThanOrEqual(body.y + body.height);
        await page.keyboard.press('Escape');
        await page.locator('.modal').waitFor({ state: 'detached' });
        // Settled, the list is finished and folds itself as any site's does once it is out.
        await page.evaluate(
          `window.store.setState({ keptSamples: ${json([SAMPLE_CONTACT.email, SAMPLE_CONTACT.phone, SAMPLE_CONTACT.address])} })`
        );
        await expect.poll(() => page.locator('.get-started-toggle').getAttribute('aria-expanded')).toBe('false');
        expect(await count(page)).toBe('5 of 5');
      } finally {
        await page.context().close();
      }
    });

    it('show their whole Skip in the narrowest sidebar, and hand its focus on once settled', async () => {
      const page = await open(business, 200, 820);
      try {
        const skip = page.getByRole('button', { name: 'Skip adding contact details' });
        expect(
          await page.evaluate(
            `(() => { const el = document.querySelector('.gs-skip'); const card = el.closest('.get-started-body').getBoundingClientRect(); return el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight && el.getBoundingClientRect().right <= card.right; })()`
          )
        ).toBe(true);
        await skip.focus();
        await snapshot(page, `state: ${json(ownDetails)}`);
        await skip.waitFor({ state: 'detached' });
        expect(await page.evaluate<string>('document.activeElement.className')).toBe('get-started-toggle');
      } finally {
        await page.context().close();
      }
    });

    it('can be skipped, which asks for nothing in their place, and undone', async () => {
      const page = await open(business, 280, 820);
      try {
        await begun(page);
        await page.getByRole('button', { name: 'Skip adding contact details' }).click();
        await expect.poll(() => count(page)).toBe('2 of 4');
        expect(await step(page).count()).toBe(0);
        expect(await page.getByRole('button', { name: 'Add a page' }).count()).toBe(0);
        expect(await page.evaluate(`!!document.activeElement?.closest('.get-started')`)).toBe(true);
        expect(await page.evaluate(`window.store.getState().keptSamples`)).toEqual([]);
        await page.evaluate(`window.store.getState().toasts.at(-1).action.run()`);
        await expect.poll(() => count(page)).toBe('2 of 5');
        // Open read-only, nothing can be replaced or skipped.
        await snapshot(page, `readOnly: { reason: 'Another copy has it open.' }`);
        expect(await step(page).isDisabled()).toBe(true);
        expect(await page.getByRole('button', { name: 'Skip adding contact details' }).count()).toBe(0);
      } finally {
        await page.context().close();
      }
    });
  });

  it('describes the heading step by what the author does, naming the page once (#6390)', async () => {
    const page = await open(business, 280, 820);
    try {
      // The step's accessible description: the text of what its aria-describedby names.
      const description = await page.evaluate<string>(`(() => {
        const step = [...document.querySelectorAll('.gs-step')].find((b) => b.textContent.includes('Rewrite the main heading'));
        return (step.getAttribute('aria-describedby') ?? '').split(/\\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ').trim();
      })()`);
      expect(description).toBe('Type your own words over the heading on your home page.');
      expect(description.match(/\bpage\b/gi)).toHaveLength(1);
    } finally {
      await page.context().close();
    }
  });

  it('leads its last step to Publish to web (#2664)', async () => {
    const page = await open(business, 320, 800);
    await page.getByRole('button', { name: 'Publish or export your site' }).click();
    expect(await page.evaluate('window.store.getState().modal')).toEqual({ kind: 'export', tab: 'publish' });
    await page.context().close();
  });

  describe('the way to the sample content review (#6367)', () => {
    const review = (page: Page) => page.getByRole('button', { name: 'Review sample content' });
    /** The project's findings as main sends them, less what was kept. */
    const send = (page: Page, diagnostics: object[], extra: object = {}) =>
      page.evaluate(
        `window.store.setState((s) => ({ snapshot: { ...s.snapshot, savedCopies: [], assetUsage: {}, diagnostics: ${json(diagnostics)}, ...${json(extra)} } }))`
      );
    const found = validateState(business).filter(isSampleFinding);

    it('shows while there is sample content to review, in no step’s place, and not on a site with none or open read-only', async () => {
      const page = await open(business, 280, 1000);
      try {
        // Nothing to review: no way to an empty list.
        expect(await review(page).count()).toBe(0);
        const count = await page.locator('.get-started-count').textContent();
        const steps = await page.locator('.get-started-list li').count();
        await send(page, found);
        // Optional, and no count: how many is Project health's to say, so it never reads as the next assignment (#6748).
        expect(await page.locator('.gs-samples .gs-samples-optional').textContent()).toBe('Optional');
        // No step: the count, the steps and the one suggested are as they were.
        expect(await page.locator('.get-started-count').textContent()).toBe(count);
        expect(await page.locator('.get-started-list li').count()).toBe(steps);
        expect(await page.locator('.gs-samples .next').count()).toBe(0);
        const room = await measure(page);
        apart(room);
        expect(room.steps.scroll).toBeLessThanOrEqual(room.steps.client);
        await send(page, found.slice(0, 1));
        expect(await page.locator('.gs-samples .gs-samples-optional').textContent()).toBe('Optional');
        await send(page, found, { readOnly: { reason: 'Another copy has it open.' } });
        expect(await review(page).count()).toBe(0);
        // Their checks turned off in this project: Project health lists none, so there is no way to them.
        const off = Object.fromEntries(found.map((d) => [d.code, 'off']));
        await send(page, found, { readOnly: null, state: { ...business, manifest: { ...business.manifest, healthRules: off } } });
        expect(await review(page).count()).toBe(0);
        // The last one settled while the keyboard is on it: focus stays with the list.
        await send(page, found, { state: business });
        await review(page).focus();
        await send(page, []);
        expect(await review(page).count()).toBe(0);
        expect(await page.evaluate<string>('document.activeElement.className')).toBe('get-started-toggle');
      } finally {
        await page.context().close();
      }
    });

    it('stays with the finished list while sample content is left', async () => {
      const page = await open(ownDetails, 280, 1000);
      try {
        await send(page, found);
        // Every step done, as the list measures them: against a start this site has since left.
        await page.evaluate(
          `window.store.setState((s) => { const r = s.firstSteps; return { firstSteps: { ...r, previewed: true, online: true, outcome: 'live', folded: false, visitor: { dismissed: true }, start: { ...r.start, heading: { ...r.start.heading, value: 'Before' }, headings: ['Before'], colors: '', pages: r.start.pages.slice(1) } } }; })`
        );
        await page.locator('.get-started-done').waitFor();
        await review(page).click();
        expect(await page.evaluate('window.store.getState().modal')).toEqual({ kind: 'health', section: 'samples' });
      } finally {
        await page.context().close();
      }
    });

    it('opens the review at its heading, and afterwards where the author left it, past the items first listed', async () => {
      // The starter with its photos, which are reviewed with the words.
      const pictured = createStarterState('business', 'Harbour Lane Studio', true);
      const found = validateState(pictured).filter(isSampleFinding);
      const page = await open(pictured, 280, 820, false, 1440);
      const sampled = '[data-group="samples"]';
      const focused = () => page.evaluate<string | null>(`document.activeElement?.closest('[data-sample]')?.dataset.sample ?? null`);
      try {
        await send(page, found);
        // With AI features off: the review is the author's own.
        await page.evaluate(`window.store.setState({ settings: { ai: { enabled: false } } }); window.showHealth()`);
        await review(page).focus();
        await page.keyboard.press('Enter');
        await page.locator(`.modal ${sampled}`).waitFor();
        expect(await page.evaluate<string>('document.activeElement.textContent')).toBe(`Sample content ${found.length}`);
        // Closed without going anywhere: back on the way to it, not on the status bar's Project health count.
        await page.evaluate(
          `document.body.insertAdjacentHTML('beforeend', '<div class="status-bar"><button class="problems">No problems</button></div>')`
        );
        await page.keyboard.press('Escape');
        await expect.poll(() => page.evaluate(`!!document.activeElement.closest('.gs-samples')`)).toBe(true);
        // A photo well down the home page's list, which draws 20 at first.
        await review(page).click();
        const area = page.locator(`.modal ${sampled} [data-area="page:${pictured.site.homePageId}"]`);
        const toggle = area.locator('.sample-area-toggle');
        if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
        while (await area.getByRole('button', { name: /^Show .*more/ }).count())
          await area
            .getByRole('button', { name: /^Show .*more/ })
            .first()
            .click();
        const row = area.locator('.health-row').filter({ hasText: 'a sample photo' }).last();
        const key = await row.getAttribute('data-sample');
        const order = await page.evaluate<string[]>(
          `[...document.querySelectorAll('[data-area="page:${pictured.site.homePageId}"] .health-row')].map((r) => r.dataset.sample)`
        );
        expect(order.indexOf(key!)).toBeGreaterThanOrEqual(20);
        await row.locator('.sample-go').click();
        await page.locator('.modal').waitFor({ state: 'detached' });
        // Back to the list, as the author comes back to it, and on from that photo.
        await page.evaluate(`window.store.setState({ leftTab: 'pages' })`);
        await review(page).click();
        await expect.poll(focused).toBe(key);
        await page.keyboard.press('Escape');
        await page.locator('.modal').waitFor({ state: 'detached' });
        // By a key held a moment: it opens the review there, and doesn't go on to the photo's field.
        await review(page).focus();
        await page.keyboard.down('Enter');
        await expect.poll(focused).toBe(key);
        await page.keyboard.down('Enter');
        await page.keyboard.up('Enter');
        expect(await focused()).toBe(key);
        // Replaced meanwhile: on to the item that took its place, never back to the top.
        await page.keyboard.press('Escape');
        await page.locator('.modal').waitFor({ state: 'detached' });
        await send(
          page,
          found.filter((d) => keptSampleKey(d) !== key)
        );
        await review(page).click();
        const at = order.indexOf(key!);
        await expect.poll(focused).toBe(order[at + 1] ?? order[at - 1]);
      } finally {
        await page.context().close();
      }
    });
  });
});
