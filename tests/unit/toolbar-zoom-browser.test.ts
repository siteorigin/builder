/**
 * The toolbar under View zoom (#1367, #1547): zooming the editor in shrinks the window the toolbar has, down to 550 CSS
 * px at 200% of the 1100px minimum window. At every width the controls keep apart (the project title and save status
 * used to draw over the device switcher, and its clicks land on Desktop), the title's button holds the names it shows,
 * and every control, Export included, stays inside the window. The real toolbar, store and stylesheets run in a real
 * browser.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectSnapshot } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { hoverTip } from './app-tip';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://toolbar-zoom.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Toolbar } from ${renderer('panels/Toolbar')};`,
  `import { useStore } from ${renderer('store')};`,
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', leftTab: 'layers', dockOpen: true, pageId: state.site.homePageId, snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], history: { canUndo: false, canRedo: false } }, selection: null }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', { className: 'editor' }, h(Toolbar), h('div', { className: 'workspace' }), h('div'))));",
  'window.set = (patch) => flushSync(() => useStore.setState(patch));',
  'window.zoom = () => useStore.getState().zoom;',
  'window.get = (key) => useStore.getState()[key];'
].join('\n');

/** The preload bridge: every call answers nothing; the platform is the one each case names. */
const bridge = (platform: string) => `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? ${JSON.stringify(platform)} : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.builder = any('');
  // Windows's window controls overlay as Electron reports it (#1355): three 46px caption buttons at the top bar's right,
  // fewer CSS pixels as the editor zooms in (a width under 1100px here is the 1100px window zoomed in).
  window.captions = () => 138 * Math.min(1, innerWidth / 1100);
  if (${JSON.stringify(platform)} === 'win32') {
    const overlay = new EventTarget();
    overlay.visible = true;
    overlay.getTitlebarAreaRect = () => ({ x: 0, y: 0, width: innerWidth - window.captions(), height: 52 });
    Object.defineProperty(navigator, 'windowControlsOverlay', { value: overlay, configurable: true });
  }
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
        name: 'toolbar-zoom',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The toolbar did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

type Rect = { name: string; left: number; right: number; top: number; bottom: number };
type Layout = {
  controls: Rect[];
  /** Each part of the Project and Page menus (#2888) that is drawn, and the button it belongs to. */
  titleParts: (Rect & { box: Rect })[];
  /** Whether a pointer on the middle of the page name, on the Page menu's chevron, and on the Project menu's chevron
   *  while it is drawn, finds the button it belongs to. */
  titleHits: boolean[];
  toolbar: Rect;
  /** The editor's next row, which starts below the toolbar however many rows it takes. */
  workspace: Rect;
  status: string;
  tier: string;
  viewport: number;
};

/** Every control the toolbar draws (its buttons, the width field and the save status), and the crumbs' parts. */
const measure = (p: Page) =>
  p.evaluate<Layout>(`(() => {
    const rect = (el, name) => { const r = el.getBoundingClientRect(); return { name, left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
    const label = (el) => el.getAttribute('aria-label') || el.className || el.textContent;
    const bar = document.querySelector('.toolbar');
    const controls = [...bar.querySelectorAll('button, .width-field, .save-state')]
      .filter((el) => !el.closest('.segmented') || el.matches('.segmented button'))
      .filter((el) => !el.closest('.width-field') || el.matches('.width-field'))
      .filter((el) => !el.closest('.toolbar-project, .toolbar-page, .save-state') || el.matches('.toolbar-project, .toolbar-page, .save-state'))
      .filter((el) => el.getClientRects().length > 0)
      .map((el) => rect(el, String(label(el))));
    const crumbs = bar.querySelector('.toolbar-crumbs');
    const drawn = (el) => !!el && el.getClientRects().length > 0;
    // A part the narrowest crumbs let go (the Project menu and the separator) is not drawn, so it cannot run outside.
    const parts = [...crumbs.querySelectorAll('.site, .page, .chev')].filter(drawn).map((el) => {
      const box = el.closest('.toolbar-project, .toolbar-page');
      return { ...rect(el, el.getAttribute('class')), box: rect(box, box.className) };
    });
    const hit = (el) => { const r = el.getBoundingClientRect(); const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!at && el.closest('button').contains(at); };
    const projectChev = crumbs.querySelector('.toolbar-project .chev');
    return {
      controls,
      titleParts: parts,
      titleHits: [hit(crumbs.querySelector('.toolbar-page .page .ellipsis')), hit(crumbs.querySelector('.toolbar-page .chev')), ...(drawn(projectChev) ? [hit(projectChev)] : [])],
      toolbar: rect(bar, 'toolbar'),
      workspace: rect(document.querySelector('.workspace'), 'workspace'),
      status: bar.querySelector('.save-state').textContent,
      tier: bar.dataset.tier,
      viewport: innerWidth
    };
  })()`);

const overlaps = (a: Rect, b: Rect) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

describe.skipIf(!browserInstalled)('Toolbar under View zoom (#1367)', { timeout: 120_000 }, () => {
  let browser: Browser;
  let bundled: { script: string; styles: string };
  const state = createStarterState('business', 'Harbour Lane Studio', false);
  const project = JSON.stringify(state).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [bundled, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  async function open(platform: string, width: number): Promise<Page> {
    const page = await (await browser.newContext({ viewport: { width, height: 700 } })).newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: bundled.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: bundled.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root" style="height:100vh"></div><script>${bridge(platform)}window.__project = ${project};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('.toolbar-page').waitFor();
    await page.evaluate('document.fonts.ready');
    expect(errors).toEqual([]);
    return page;
  }

  // 1100, 1280 and 1440px windows from 100% to 207%, and both sides of where the overflow toolbar starts to wrap; and a
  // 1600px window, which has Windows's full toolbar beside its caption buttons.
  // Every 4px from the 1100px window down to 207% of it, so each place a group wraps is crossed.
  const widths = [1600, 1440, 1280, ...Array.from({ length: Math.floor((1100 - 531) / 4) + 1 }, (_, i) => 1100 - 4 * i), 531];
  const snapshot = (conflicts: unknown[], shown = state) => ({
    state: shown,
    revision: 1,
    workspaceKey: 'w1',
    conflicts,
    history: { canUndo: false, canRedo: false }
  });
  // The quiet state, the longest one ("AI is waiting for you", which lets the project name give way) and a conflict.
  const now = Date.now();
  const person = (guestId: string, displayName: string, status: string) =>
    status === 'admitted'
      ? { guestId, displayName, status, role: 'collaborator', guestExpiresAt: null, colorSlot: 0, connected: true }
      : { guestId, displayName, status };
  const hosting = {
    ...{
      phase: 'active',
      workspaceKey: 'w1',
      runId: 'run-1',
      roomId: 'abcdefghijkmnpqrstuvwxyz',
      inviteUrl: 'http://relay.test/s/abcdefghijkmnpqrstuvwxyz',
      projectName: 'Harbour Lane Studio'
    },
    ...{
      duration: '2h',
      startedAt: now,
      expiresAt: now + 2 * 3600_000,
      relayClockOffsetMs: 0,
      locked: true,
      previewReady: true,
      lastError: null
    },
    participants: [
      person('g1', 'Ann', 'admitted'),
      person('g2', 'Bo', 'admitted'),
      person('g3', 'Cy', 'pending'),
      person('g4', 'Di', 'pending')
    ]
  };
  const conflict: ProjectSnapshot['conflicts'][number] = {
    path: 'siteorigin/site.json',
    reason: 'Changed outside SiteOrigin Studio',
    kind: 'canonical'
  };
  const statuses: [string, string, Record<string, unknown>][] = [
    ['saved', 'Saved', { runStatus: null, snapshot: snapshot([]) }],
    ['asking', 'AI is waiting for you', { runStatus: 'awaiting-input', snapshot: snapshot([]) }],
    ['conflict', 'File conflict', { runStatus: null, snapshot: snapshot([conflict]) }],
    // Hosting a live session at its widest (#1342's fixture): timed, locked, people in it and more waiting.
    ['hosting', 'Saved', { snapshot: snapshot([]), liveClock: null, live: hosting }],
    // A working copy names its site too, beside the AI's longest state.
    [
      'copy',
      'AI is waiting for you',
      {
        runStatus: 'awaiting-input',
        live: { phase: 'idle', lastError: null },
        snapshot: snapshot([], { ...state, manifest: { ...state.manifest, workingCopyName: 'Spring refresh' } })
      }
    ]
  ];

  it.each(['darwin', 'win32'])('keeps every control apart and inside the window at every width (%s)', async (platform) => {
    const page = await open(platform, 1440);
    const problems: string[] = [];
    for (const [status, text, patch] of statuses) {
      await page.evaluate((p) => (globalThis as unknown as { set: (p: unknown) => void }).set(p), patch);
      for (const width of widths) {
        await page.setViewportSize({ width, height: 700 });
        await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
        const m = await measure(page);
        const at = `${width} ${status}`;
        // A live session's wider controls at the minimum window, before any zoom, are #1342's compact toolbar.
        if (status === 'hosting' && m.tier !== 'overflow') continue;
        expect(m.viewport).toBe(width);
        expect(m.status).toContain(text);
        if (!m.controls.some((c) => c.name.includes('export-btn'))) problems.push(`${at}: Export is not drawn`);
        const lowest = Math.max(m.toolbar.bottom, ...m.controls.map((c) => c.bottom));
        if (m.workspace.top < lowest - 0.5) problems.push(`${at}: the editor's next row starts under the toolbar's controls`);
        // Off macOS the menu button holds the bar's start, and on Windows the caption buttons its end (#1355).
        const chrome: Rect[] =
          platform === 'win32'
            ? [
                { name: 'the menu button', left: 10, right: 38, top: 12, bottom: 40 },
                {
                  name: 'the caption buttons',
                  left: width - 138 * Math.min(1, width / 1100),
                  right: width,
                  top: 0,
                  bottom: 52 * Math.min(1, width / 1100)
                }
              ]
            : [];
        for (const a of m.controls) for (const c of chrome) if (overlaps(a, c)) problems.push(`${at}: ${a.name} is under ${c.name}`);
        for (let i = 0; i < m.controls.length; i++) {
          const a = m.controls[i];
          if (a.left < -0.5 || a.right > width + 0.5)
            problems.push(`${at}: ${a.name} runs out of the window (${Math.round(a.left)} to ${Math.round(a.right)})`);
          for (const b of m.controls.slice(i + 1)) if (overlaps(a, b)) problems.push(`${at}: ${a.name} overlaps ${b.name}`);
        }
        // The crumbs' own floor is the overflow toolbar's; the compact one, at 100% zoom, gives the names whatever its
        // fixed tracks leave, as it always has.
        if (m.tier === 'overflow')
          for (const part of m.titleParts)
            if (part.left < part.box.left - 0.5 || part.right > part.box.right + 0.5)
              problems.push(`${at}: the ${part.box.name}'s ${part.name} runs outside its button`);
        if (m.tier === 'overflow' && !m.titleHits.every(Boolean))
          problems.push(`${at}: a click on the page name or a crumb's chevron misses its button`);
      }
    }
    await page.context().close();
    expect(problems).toEqual([]);
  });

  it('keeps the AI and the panels out of the bar and out of More, where the overflow toolbar has no room for them either (#2966)', async () => {
    const page = await open('win32', 1100);
    const set = (patch: unknown) => page.evaluate((p) => (globalThis as unknown as { set: (p: unknown) => void }).set(p), patch);
    const frames = () => page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    // A website with a dark palette too: the overflow toolbar's More holds Zoom and Preview colors (a More holding Zoom
    // alone would only hide it, #3113).
    const dual = { ...state, tokens: { ...state.tokens, colorSchemeMode: 'toggle' as const } };
    await set({ ...statuses.find(([s]) => s === 'hosting')![2], snapshot: snapshot([], dual), aiOpen: false });
    await frames();
    expect(await page.locator('.toolbar').getAttribute('data-tier')).toBe('overflow');
    for (const name of ['AI', 'Sidebar', 'Right panel'])
      expect(await page.locator('.toolbar').getByRole('button', { name, exact: true }).count(), name).toBe(0);
    await page.locator('.toolbar-more').click();
    expect(await page.getByRole('menuitem', { name: /AI/ }).count()).toBe(0);
    expect(await page.getByRole('menuitem', { name: /sidebar|panel/i }).count()).toBe(0);
    await page.keyboard.press('Escape');
    // Covered, the canvas has no More, and the bar still has no AI button.
    await set({ workspace: 'seo' });
    await frames();
    expect(await page.locator('.toolbar-more').count()).toBe(0);
    expect(await page.locator('.toolbar').getByRole('button', { name: 'AI', exact: true }).count()).toBe(0);
    await page.context().close();
  });

  it('offers Zoom in and Zoom out above the levels, and names their keys and those of Fit and 100% (#4198)', async () => {
    const page = await open('darwin', 1600);
    await page.evaluate("window.set({ zoom: 'fit', fitScale: 63 })");
    const norm = (t: string) => t.replace(/\s+/g, ' ').trim();
    const zoom = page.locator('.toolbar').getByRole('button', { name: /^Zoom: / });
    const menu = page.getByRole('menu', { name: 'Zoom', exact: true });
    const choose = async (name: string) => {
      await zoom.click();
      await menu.getByRole('menuitem', { name: new RegExp(`^${name}`) }).click();
      return page.evaluate('window.zoom()');
    };
    await zoom.click();
    expect((await menu.getByRole('menuitem').allInnerTexts()).map(norm)).toEqual(['Zoom in ⇧⌘9', 'Zoom out ⇧⌘8', 'Column grid settings…']);
    expect(norm(await menu.getByRole('menuitemradio', { name: /^Fit to window/ }).innerText())).toContain('⇧⌘1');
    expect(norm(await menu.getByRole('menuitemradio', { name: /^100%/ }).innerText())).toBe('100% ⇧⌘0');
    expect(norm(await menu.getByRole('menuitemradio', { name: /^75%/ }).innerText())).toBe('75%');
    await page.keyboard.press('Escape');
    // From Fit's 63%, a step in is 75%; then out to 50%, the last level, where Zoom out has nowhere to go.
    expect(await choose('Zoom in')).toBe(0.75);
    expect(await choose('Zoom out')).toBe(0.5);
    await zoom.click();
    expect(await menu.getByRole('menuitem', { name: /^Zoom out/ }).getAttribute('aria-disabled')).toBe('true');
    expect(await menu.getByRole('menuitem', { name: /^Zoom in/ }).getAttribute('aria-disabled')).not.toBe('true');
    await page.keyboard.press('Escape');
  });

  it('turns the column grid on and off in Edit, leaves Zoom unmarked, and opens its settings (#4514)', async () => {
    const page = await open('darwin', 1600);
    const norm = (t: string) => t.replace(/\s+/g, ' ').trim();
    const zoom = page.locator('.toolbar').getByRole('button', { name: /^Zoom: / });
    const menu = page.getByRole('menu', { name: 'Zoom', exact: true });
    const grid = menu.getByRole('menuitemcheckbox', { name: /^Column grid/ });
    await page.evaluate("window.set({ zoom: 'fit', fitScale: 63, mode: 'edit', columnGridShown: false, modal: null })");
    await zoom.click();
    expect(await grid.getAttribute('aria-checked')).toBe('false');
    // Its shortcut on its label's line, and what it is on the line under them (#4514).
    expect(norm(await grid.innerText())).toBe('Column grid ⇧⌘7 Guides over the page, never on the site.');
    await grid.click();
    expect(await page.evaluate("window.get('columnGridShown')")).toBe(true);
    // The toolbar's own toggle says the grid is on, so Zoom's trigger notes nothing of it (reduced motion it still notes).
    expect(await zoom.getAttribute('aria-label')).toBe('Zoom: fit to window, 63%');
    expect(await zoom.getAttribute('class')).not.toContain('noted');
    await zoom.click();
    expect(await grid.getAttribute('aria-checked')).toBe('true');
    await grid.click();
    expect(await page.evaluate("window.get('columnGridShown')")).toBe(false);
    // In Preview the grid isn't drawn: its row says so and can't be chosen, and Zoom notes nothing of it.
    await page.evaluate("window.set({ mode: 'preview', columnGridShown: true })");
    expect(await zoom.getAttribute('aria-label')).toBe('Zoom: fit to window, 63%');
    await zoom.click();
    expect(await grid.getAttribute('aria-disabled')).toBe('true');
    expect(norm(await grid.innerText())).toContain('Shown in Edit only.');
    // Its settings open from here in either mode, as the toolbar's popover rather than a dialog (#4895).
    await menu.getByRole('menuitem', { name: /^Column grid settings/ }).click();
    await expect.poll(() => page.evaluate("window.get('columnGridOpen')")).toBe(true);
    expect(await page.evaluate("window.get('modal')")).toBeNull();
    await expect.poll(() => page.getByRole('dialog', { name: 'Column grid' }).isVisible()).toBe(true);
    await page.context().close();
  });

  it('turns Compare sizes on and off from Zoom’s menu, in Edit and Preview, and not over Component Studio (#5380)', async () => {
    const page = await open('darwin', 1600);
    const zoom = page.locator('.toolbar').getByRole('button', { name: /^Zoom: / });
    const menu = page.getByRole('menu', { name: 'Zoom', exact: true });
    const compare = menu.getByRole('menuitemcheckbox', { name: /^Compare sizes/ });
    await page.evaluate("window.set({ zoom: 'fit', fitScale: 63, mode: 'edit', compareSizes: false, definitionMode: null })");
    await zoom.click();
    expect(await compare.getAttribute('aria-checked')).toBe('false');
    await compare.click();
    expect(await page.evaluate("window.get('compareSizes')")).toBe(true);
    await page.evaluate("window.set({ mode: 'preview' })");
    await zoom.click();
    expect(await compare.getAttribute('aria-checked')).toBe('true');
    await compare.click();
    expect(await page.evaluate("window.get('compareSizes')")).toBe(false);
    // Component Studio shows a component on its own, with no page to compare: the row can't turn it on there.
    await page.evaluate("window.set({ mode: 'edit', definitionMode: { definitionId: 'c1', studio: { definitionId: 'c1' } } })");
    await zoom.click();
    expect(await compare.getAttribute('aria-disabled')).toBe('true');
    expect(await compare.innerText()).toContain('Shown beside the site’s pages only.');
    await page.keyboard.press('Escape');
    // Left on from before, it can still be turned off there.
    await page.evaluate('window.set({ compareSizes: true })');
    await zoom.click();
    expect(await compare.getAttribute('aria-disabled')).not.toBe('true');
    await compare.click();
    expect(await page.evaluate("window.get('compareSizes')")).toBe(false);
    await page.context().close();
  });

  it('toggles the column grid from its own button beside Zoom, which stays put and says why outside Edit (#4514)', async () => {
    const page = await open('darwin', 1600);
    const bar = page.locator('.toolbar');
    const toggle = bar.getByRole('button', { name: 'Column grid', exact: true });
    const zoom = bar.getByRole('button', { name: /^Zoom: / });
    await page.evaluate("window.set({ zoom: 'fit', fitScale: 63, mode: 'edit', columnGridShown: false, definitionMode: null })");
    // A plain icon toggle, with the chevron to its settings (#4895), between Zoom and the divider before Edit and Preview.
    expect(await toggle.getAttribute('class')).toBe('icon-btn');
    expect(await toggle.getAttribute('aria-pressed')).toBe('false');
    const order = await page.evaluate(`(() => {
      const t = [...document.querySelectorAll('.toolbar button')].find((b) => b.getAttribute('aria-label') === 'Column grid');
      const split = t.parentElement;
      return [split.className, split.previousElementSibling?.className, split.nextElementSibling?.className, t.nextElementSibling?.getAttribute('aria-label')];
    })()`);
    expect(order).toEqual(['column-grid-split', expect.stringContaining('zoom-btn'), 'toolbar-divider', 'Column grid settings']);
    await toggle.click();
    expect(await page.evaluate("window.get('columnGridShown')")).toBe(true);
    expect(await toggle.getAttribute('aria-pressed')).toBe('true');
    expect(await zoom.getAttribute('aria-label')).toBe('Zoom: fit to window, 63%');
    // Its state, then the view options its menu holds besides the scale (the grid has its own toggle here).
    expect((await hoverTip(page, zoom)).state).toBe('Fit to window. Its menu also has reduced motion and compare sizes');
    // Its tooltip names it and its key.
    expect(await hoverTip(page, toggle)).toEqual({ name: 'Column grid', keys: ['⇧⌘7'], state: null });
    await toggle.click();
    expect(await page.evaluate("window.get('columnGridShown')")).toBe(false);
    // In Preview it keeps its place, unpressed and unavailable, and a click changes nothing; the mode switch doesn't move.
    await page.evaluate('window.set({ columnGridShown: true })');
    const modeAt = async () => (await bar.getByRole('radiogroup', { name: 'Mode' }).boundingBox())!.x;
    const editX = await modeAt();
    await page.evaluate("window.set({ mode: 'preview' })");
    expect(await modeAt()).toBe(editX);
    expect(await toggle.getAttribute('aria-pressed')).toBe('false');
    expect(await toggle.getAttribute('aria-disabled')).toBe('true');
    expect(await hoverTip(page, toggle)).toEqual({ name: 'Column grid', keys: ['⇧⌘7'], state: 'Shown in Edit only' });
    // Still in the Tab order, so its tooltip can say why; pressing it changes nothing.
    await toggle.focus();
    await page.keyboard.press('Space');
    expect(await page.evaluate("window.get('columnGridShown')")).toBe(true);
    await toggle.blur();
    // Component Studio has no page's columns, and says so.
    await page.evaluate(
      `window.set({ mode: 'edit', definitionMode: { definitionId: 'card', returnPageId: ${JSON.stringify(state.site.homePageId)}, studio: { variants: {}, sample: 'defaults' } } })`
    );
    expect(await toggle.getAttribute('aria-disabled')).toBe('true');
    expect(await toggle.getAttribute('aria-pressed')).toBe('false');
    expect(await hoverTip(page, toggle)).toEqual({
      name: 'Column grid',
      keys: ['⇧⌘7'],
      state: 'Shown over pages, not in Component Studio'
    });
    // Back in Edit over a page, the grid it kept is on again, and the toggle says so.
    await page.evaluate('window.set({ definitionMode: null })');
    expect(await toggle.getAttribute('aria-pressed')).toBe('true');
    // Covered by another workspace, it leaves with the canvas's other controls.
    await page.evaluate("window.set({ workspace: 'seo' })");
    expect(await toggle.count()).toBe(0);
    await page.context().close();
  });

  it('opens the column grid’s settings beside the toggle, and draws every change as it is made (#4895)', async () => {
    const page = await open('darwin', 1600);
    const bar = page.locator('.toolbar');
    const toggle = bar.getByRole('button', { name: 'Column grid', exact: true });
    const more = bar.getByRole('button', { name: 'Column grid settings', exact: true });
    const popover = page.getByRole('dialog', { name: 'Column grid' });
    const grid = () => page.evaluate("window.get('columnGrid')") as Promise<Record<string, unknown>>;
    await page.evaluate(
      "localStorage.clear(); window.set({ zoom: 'fit', fitScale: 63, mode: 'edit', columnGridShown: false, columnGridOpen: false, definitionMode: null, columnGrid: { columns: null, gutter: null, margin: null, maxWidth: null, color: '#ff4d6d', opacity: 12, numbers: false, snap: false } })"
    );
    // A canvas with the page filling it, under the bar, as the editor lays them out.
    await page.evaluate(
      "for (const c of ['canvas', 'frame-box']) { const d = document.createElement('div'); d.className = c; d.style.cssText = 'position:fixed;left:0;right:0;top:48px;height:600px;pointer-events:none'; document.body.append(d); }"
    );
    // The chevron opens it, without a dialog's scrim, and says so; focus starts on its first control.
    expect(await more.getAttribute('aria-expanded')).toBe('false');
    await more.click();
    await expect.poll(() => popover.isVisible()).toBe(true);
    expect(await more.getAttribute('aria-expanded')).toBe('true');
    expect(await page.evaluate("window.get('modal')")).toBeNull();
    expect(await page.locator('.overlay-backdrop').count()).toBe(0);
    expect(await page.evaluate('document.activeElement?.closest("[data-testid=column-grid-popover]") !== null')).toBe(true);
    // It hangs under the grid's controls, as the Share popover hangs under Share, once its opening animation settles.
    const moreBox = (await more.boundingBox())!;
    await expect.poll(async () => (await popover.boundingBox())!.y).toBeGreaterThanOrEqual(moreBox.y + moreBox.height);
    // Lined up with them, its right edge with the chevron's, even with a page filling the canvas under it (#5197): it
    // never moves off beside the page, far from what opened it.
    const splitBox = (await bar.locator('.column-grid-split').boundingBox())!;
    await expect
      .poll(async () => {
        const b = (await popover.boundingBox())!;
        return Math.abs(b.x + b.width - (splitBox.x + splitBox.width));
      })
      .toBeLessThan(1);
    // Where it settles once its opening animation ends: two reads apart that agree.
    let opened = (await popover.boundingBox())!;
    await expect
      .poll(async () => {
        const was = opened;
        await page.waitForTimeout(50);
        opened = (await popover.boundingBox())!;
        return [opened.x - was.x, opened.y - was.y, opened.width - was.width];
      })
      .toEqual([0, 0, 0]);
    // A preset sets the count at once, shows the grid and is kept.
    const counts = popover.getByRole('radiogroup', { name: 'Columns' });
    expect(await counts.getByRole('radio', { name: 'Site', exact: true }).getAttribute('aria-checked')).toBe('true');
    await counts.getByRole('radio', { name: '8', exact: true }).click();
    expect((await grid()).columns).toBe(8);
    expect(await page.evaluate("window.get('columnGridShown')")).toBe(true);
    expect(JSON.parse((await page.evaluate("localStorage.getItem('siteorigin.columnGrid')")) as string).columns).toBe(8);
    expect(await popover.getByLabel('Count', { exact: true }).inputValue()).toBe('8');
    // Each field applies as it is typed, with no Apply; text that sets nothing says why and leaves the grid as it was.
    const maxWidth = popover.getByLabel('Max width', { exact: true });
    await maxWidth.fill('1');
    expect((await grid()).maxWidth).toBeNull();
    expect(await popover.innerText()).toContain('Max width: use a number from 200 to 4000.');
    await maxWidth.fill('1100');
    expect((await grid()).maxWidth).toBe(1100);
    await popover.getByLabel('Gutter', { exact: true }).fill('16');
    await popover.getByLabel('Margin', { exact: true }).fill('40');
    await popover.getByLabel('Opacity', { exact: true }).fill('30');
    expect(await grid()).toMatchObject({ gutter: 16, margin: 40, opacity: 30 });
    await popover.getByLabel('Opacity', { exact: true }).fill('');
    expect((await grid()).opacity).toBe(30);
    // A count typed that is none of the presets chooses none of them.
    await popover.getByLabel('Count', { exact: true }).fill('5');
    expect((await grid()).columns).toBe(5);
    expect(await counts.locator('[aria-checked="true"]').count()).toBe(0);
    // It stays put while the grid changes under it.
    const edited = (await popover.boundingBox())!;
    expect([edited.x, edited.y]).toEqual([opened.x, opened.y]);
    await popover.getByRole('switch', { name: 'Column numbers' }).click();
    await popover.getByRole('switch', { name: 'Snap to grid' }).click();
    expect(await grid()).toMatchObject({ numbers: true, snap: true });
    expect(JSON.parse((await page.evaluate("localStorage.getItem('siteorigin.columnGrid')")) as string)).toMatchObject({
      snap: true,
      numbers: true
    });
    // The defaults come back at once, fields and all, and the button, with nothing left to reset, hands focus to Site.
    await popover.getByRole('button', { name: 'Reset to defaults' }).click();
    expect(await grid()).toEqual({
      columns: null,
      gutter: null,
      margin: null,
      maxWidth: null,
      color: '#ff4d6d',
      opacity: 12,
      numbers: false,
      snap: false
    });
    expect(await maxWidth.inputValue()).toBe('');
    expect(await popover.getByLabel('Opacity', { exact: true }).inputValue()).toBe('12');
    expect(await popover.getByRole('button', { name: 'Reset to defaults' }).isDisabled()).toBe(true);
    await expect
      .poll(() => page.evaluate('document.activeElement?.getAttribute("role") + ":" + document.activeElement?.textContent'))
      .toBe('radio:Site');
    // Escape puts it away, with focus back on its chevron (so Enter next opens it again rather than hiding the grid).
    await page.keyboard.press('Escape');
    await expect.poll(() => popover.count()).toBe(0);
    await expect.poll(() => page.evaluate('document.activeElement?.getAttribute("aria-label")')).toBe('Column grid settings');
    // Escape also puts it away from the grid's toggle, which a click there leaves it open beside.
    await more.click();
    await expect.poll(() => popover.isVisible()).toBe(true);
    await toggle.focus();
    expect(await popover.count()).toBe(1);
    // The toggle's tooltip takes the first Escape, as every tooltip does; the next one is the popover's.
    await page.keyboard.press('Escape');
    expect(await page.evaluate("window.get('columnGridOpen')")).toBe(true);
    await page.keyboard.press('Escape');
    await expect.poll(() => popover.count()).toBe(0);
    // A right-click on the toggle opens it too, and leaves the grid as it was; a press elsewhere puts it away.
    const shown = await page.evaluate("window.get('columnGridShown')");
    await toggle.click({ button: 'right' });
    await expect.poll(() => popover.isVisible()).toBe(true);
    expect(await page.evaluate("window.get('columnGridShown')")).toBe(shown);
    await page.mouse.click(5, 650);
    await expect.poll(() => popover.count()).toBe(0);
    // The chevron toggles it shut as well, and a click on the toggle itself still only shows or hides the grid.
    await more.click();
    await expect.poll(() => popover.isVisible()).toBe(true);
    await more.click();
    await expect.poll(() => popover.count()).toBe(0);
    await toggle.click();
    expect(await page.evaluate("window.get('columnGridShown')")).toBe(!shown);
    expect(await popover.count()).toBe(0);
    // Outside Edit the toggle can't show the grid, but its settings still open.
    await page.evaluate("window.set({ mode: 'preview' })");
    await more.click();
    await expect.poll(() => popover.isVisible()).toBe(true);
    // A workspace over the canvas takes it away, and it stays away when the canvas comes back.
    await page.evaluate("window.set({ workspace: 'seo' })");
    await expect.poll(() => page.evaluate("window.get('columnGridOpen')")).toBe(false);
    await page.evaluate('window.set({ workspace: null })');
    expect(await popover.count()).toBe(0);
    await page.context().close();
  });

  it('keeps the column grid in Zoom’s menu alone in a narrower toolbar, where Zoom notes it (#4514)', async () => {
    // Without the toggle's room (a Mac's 1100px window is the compact toolbar, its 1440px one the full toolbar with too
    // little room beside the names), Zoom's trigger says the grid is on, in its name, its tooltip and its dot.
    for (const [width, tier] of [
      [1100, 'compact'],
      [1440, 'full']
    ] as const) {
      const mac = await open('darwin', width);
      const macBar = mac.locator('.toolbar');
      expect(await macBar.getAttribute('data-tier')).toBe(tier);
      await mac.evaluate("window.set({ zoom: 'fit', fitScale: 63, mode: 'edit', columnGridShown: true })");
      expect(await macBar.getByRole('button', { name: 'Column grid', exact: true }).count(), `${width}px`).toBe(0);
      const macZoom = macBar.getByRole('button', { name: /^Zoom: / });
      expect(await macZoom.getAttribute('aria-label')).toBe('Zoom: fit to window, 63%; column grid');
      expect(await macZoom.getAttribute('class')).toContain('noted');
      expect((await hoverTip(mac, macZoom)).state).toBe('Fit to window; Column grid. Its menu also has reduced motion and compare sizes');
      await mac.context().close();
    }
    // Windows's 1100px window is the overflow toolbar.
    const page = await open('win32', 1100);
    const bar = page.locator('.toolbar');
    expect(await bar.getAttribute('data-tier')).toBe('overflow');
    await page.evaluate("window.set({ zoom: 'fit', fitScale: 63, mode: 'edit', columnGridShown: false })");
    expect(await bar.getByRole('button', { name: 'Column grid', exact: true }).count()).toBe(0);
    const zoom = bar.getByRole('button', { name: /^Zoom: / });
    await zoom.click();
    await page
      .getByRole('menu', { name: 'Zoom', exact: true })
      .getByRole('menuitemcheckbox', { name: /^Column grid/ })
      .click();
    expect(await page.evaluate("window.get('columnGridShown')")).toBe(true);
    expect(await zoom.getAttribute('aria-label')).toBe('Zoom: fit to window, 63%; column grid');
    expect(await zoom.getAttribute('class')).toContain('noted');
    // Its settings hang from Zoom's trigger while the toggle has no room (#4895).
    await zoom.click();
    await page.getByRole('menuitem', { name: /^Column grid settings/ }).click();
    const popover = page.getByRole('dialog', { name: 'Column grid' });
    await expect.poll(() => popover.isVisible()).toBe(true);
    const zoomBox = (await zoom.boundingBox())!;
    await expect.poll(async () => (await popover.boundingBox())!.y).toBeGreaterThanOrEqual(zoomBox.y + zoomBox.height);
    // Lined up with it, its right edge with the trigger's (#5197).
    await expect
      .poll(async () => {
        const b = (await popover.boundingBox())!;
        return Math.abs(b.x + b.width - (zoomBox.x + zoomBox.width));
      })
      .toBeLessThan(1);
    // Escape puts it away, with focus back on Zoom's trigger.
    await page.keyboard.press('Escape');
    await expect.poll(() => popover.count()).toBe(0);
    await expect.poll(() => page.evaluate('document.activeElement?.classList.contains("zoom-btn")')).toBe(true);
    // Wide enough for the toggle again, the toggle says it and Zoom doesn't.
    await page.setViewportSize({ width: 1640, height: 700 });
    await expect.poll(() => bar.getAttribute('data-tier')).toBe('full');
    expect(await bar.getByRole('button', { name: 'Column grid', exact: true }).getAttribute('aria-pressed')).toBe('true');
    expect(await zoom.getAttribute('aria-label')).toBe('Zoom: fit to window, 63%');
    expect(await zoom.getAttribute('class')).not.toContain('noted');
    await page.context().close();
  });

  it.each([
    ['a project', {}],
    // A working copy names its site too, and the copy's name gives up its middle (#4145), so its floors are wider.
    ['a working copy', { snapshot: snapshot([], { ...state, manifest: { ...state.manifest, workingCopyName: 'Spring refresh' } }) }]
  ])('never shortens the page name as the window widens, and keeps "⌂ Home" whole beside Saved, in %s (#5223)', async (_, patch) => {
    const page = await open('darwin', 1440);
    await page.evaluate((p) => (globalThis as unknown as { set: (p: unknown) => void }).set(p), patch);
    // The page's own name, as wide as it is drawn and whether it is cut short, with the room the crumbs and status have.
    const read = () =>
      page.evaluate<{
        group: { left: number; right: number };
        status: { left: number; right: number };
        shown: number;
        clipped: boolean;
        glyph: boolean;
        project: boolean;
        text: string;
      }>(`(() => {
        const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right }; };
        const name = document.querySelector('.toolbar-page .page .ellipsis');
        return {
          group: box(document.querySelector('.toolbar-group')),
          status: box(document.querySelector('.save-state')),
          shown: name.getBoundingClientRect().width,
          clipped: name.scrollWidth > name.clientWidth,
          glyph: !!document.querySelector('.toolbar-page .page > svg'),
          project: document.querySelector('.toolbar-project').getClientRects().length > 0,
          text: document.querySelector('.save-state').textContent
        };
      })()`);
    const problems: string[] = [];
    const seen = { hidden: false, shown: false };
    let last: { width: number; shown: number } | null = null;
    // Every 2px from the narrowest the editor zooms to up to a wide window, so each container query is crossed.
    for (let width = 531; width <= 1440; width += 2) {
      await page.setViewportSize({ width, height: 700 });
      await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
      const m = await read();
      expect(m.glyph).toBe(true);
      expect(m.text).toContain('Saved');
      const group = m.group.right - m.group.left;
      seen[m.project ? 'shown' : 'hidden'] = true;
      // Only the tightest column (a guest's long session controls, #1342; 166px, and the glyph's 17px) may shorten the
      // page past its usual floor.
      if (m.clipped && group > 183) problems.push(`${width}px (group ${Math.round(group)}): Home is cut short`);
      if (last && m.shown < last.shown - 0.5)
        problems.push(`${width}px: the page name is ${Math.round(m.shown)}px, shorter than ${Math.round(last.shown)}px at ${last.width}px`);
      // The crumbs' floors never push the status out of the column they share.
      if (m.status.right > m.group.right + 0.5)
        problems.push(
          `${width}px (group ${Math.round(group)}): Saved runs ${Math.round(m.status.right - m.group.right)}px past its column`
        );
      last = { width, shown: m.shown };
    }
    await page.context().close();
    // The sweep crossed the step where the Project menu comes back.
    expect(seen).toEqual({ hidden: true, shown: true });
    expect(problems).toEqual([]);
  });

  it.each([
    ['a project', {}],
    ['a working copy', { snapshot: snapshot([], { ...state, manifest: { ...state.manifest, workingCopyName: 'Spring refresh' } }) }]
  ])('keeps the page’s chevron off Saved and Saved in its column at every start column width, in %s (#5223)', async (_, patch) => {
    const page = await open('darwin', 1440);
    await page.evaluate((p) => (globalThis as unknown as { set: (p: unknown) => void }).set(p), patch);
    // The column pinned to each width in turn, from the narrowest a window draws it (92px: Linux's fonts at the 1100px
    // window with Preview colors in the bar, #2650) up, so every step and both sides of it are drawn.
    const problems = await page.evaluate<string[]>(`(() => {
      const group = document.querySelector('.toolbar-group');
      const crumbs = document.querySelector('.toolbar-crumbs');
      const pageName = document.querySelector('.toolbar-page .page');
      const name = document.querySelector('.toolbar-page .page .ellipsis');
      const text = document.createRange();
      text.selectNodeContents(name);
      const problems = [];
      for (let w = 92; w <= 400; w++) {
        group.style.flex = '0 0 ' + w + 'px';
        const g = group.getBoundingClientRect();
        const chev = document.querySelector('.toolbar-page .chev').getBoundingClientRect();
        const status = document.querySelector('.save-state').getBoundingClientRect();
        if (Math.round(g.width) !== w) problems.push(w + 'px: the column is ' + g.width + 'px');
        if (chev.right > status.left + 0.5) problems.push(w + 'px: the page chevron runs ' + Math.round(chev.right - status.left) + 'px into the status');
        // From 94px the crumbs' tightest floor (60px), the gap and the status's glyph fit the column. Narrower, nothing
        // can, and the status runs past it by no more than the shortfall.
        if (status.right > g.right + Math.max(0, 94 - w) + 0.5)
          problems.push(w + 'px: the status runs ' + Math.round(status.right - g.right) + 'px past its column');
        // In the tightest column (to 183px with the glyph) the glyph takes the room beyond those 94px, up to its 17px,
        // on the page's floor and the crumbs' alike, so the name gets every pixel the column can spare.
        if (w <= 183) {
          const glyph = Math.min(17, Math.max(0, w - 94));
          const floors = [parseFloat(getComputedStyle(crumbs).minWidth), parseFloat(getComputedStyle(pageName).minWidth)];
          if (Math.abs(floors[0] - (60 + glyph)) > 0.5 || Math.abs(floors[1] - (32 + glyph)) > 0.5)
            problems.push(w + 'px: the floors are ' + floors.join(' and ') + 'px, not ' + (60 + glyph) + ' and ' + (32 + glyph) + 'px');
        } else if (name.scrollWidth > name.clientWidth || text.getBoundingClientRect().width > name.getBoundingClientRect().width + 0.5)
          // Above it, Home is never cut short.
          problems.push(w + 'px: Home is cut short');
      }
      return problems;
    })()`);
    await page.context().close();
    expect(problems).toEqual([]);
  });

  it('draws the Project menu’s version reminder clear of its chevron (#5223)', async () => {
    const page = await open('darwin', 1440);
    const problems: string[] = [];
    for (const [tier, edits] of [
      ['pending', 1],
      ['due', 50]
    ] as const) {
      await page.evaluate((n) => {
        const g = globalThis as unknown as { set: (p: unknown) => void; get: (k: string) => Record<string, unknown> };
        g.set({ snapshot: { ...g.get('snapshot'), unversioned: { since: new Date().toISOString(), edits: n } } });
      }, edits);
      await page.setViewportSize({ width: 1440, height: 700 });
      await page.locator(`.toolbar-project .version-reminder.${tier}`).waitFor();
      for (const width of [1440, 1120, 1000]) {
        await page.setViewportSize({ width, height: 700 });
        await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
        // A narrow window lets the Project menu go, and the App mark carries the dot instead.
        if (!(await page.locator('.toolbar-project').isVisible())) continue;
        const dot = (await page.locator('.toolbar-project .version-reminder').boundingBox())!;
        const chev = (await page.locator('.toolbar-project .chev').boundingBox())!;
        const rect = (b: { x: number; y: number; width: number; height: number }, name: string): Rect => ({
          name,
          left: b.x,
          right: b.x + b.width,
          top: b.y,
          bottom: b.y + b.height
        });
        // Its 1.5px ring in the bar's colour is drawn too, and would cut into the chevron as much as the dot.
        const ring = { x: dot.x - 1.5, y: dot.y - 1.5, width: dot.width + 3, height: dot.height + 3 };
        if (overlaps(rect(ring, 'dot'), rect(chev, 'chev'))) problems.push(`${width}px ${tier}: the dot is drawn over the chevron`);
      }
    }
    await page.context().close();
    expect(problems).toEqual([]);
  });

  it('stays one 52px row at the 1100px minimum window and wider', async () => {
    const page = await open('darwin', 1100);
    for (const width of [1100, 1280, 1440]) {
      await page.setViewportSize({ width, height: 700 });
      await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
      const m = await measure(page);
      expect(Math.round(m.toolbar.bottom - m.toolbar.top), `${width}px`).toBe(52);
    }
    await page.context().close();
  });
});
