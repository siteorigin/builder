/**
 * Site styles' tabs in a real browser (#2896): with the site's own settings in Site settings, Site styles holds the theme
 * and the design tokens alone. Its tabs (Basics, Colors, Text, Buttons, Layout, Motion, Yours) keep 12px labels at every
 * panel width (#5227): two rows of four over three in the default and narrowest widths, one row once the panel is wide,
 * and each shows its own kind of style alone, from the pointer and the keys.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getTheme, listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { buttonStyleIds } from '@shared/button-styles';
import { PANEL_DEFAULTS, PANEL_LIMITS } from '../../src/renderer/src/lib/layout';
// The panel reaches the page through the bundle alone: imported here too, so a change to it runs this file.
import '../../src/renderer/src/panels/SiteStyles.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://site-styles-tabs.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  `import ${src('renderer/src/styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SiteStyles } from ${src('renderer/src/panels/SiteStyles')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  'registerPacks(window.__packs);',
  // The panel as the dock holds it, at the width the test names.
  // The project changing under the mounted panel, as an undo or a change of theme does.
  "window.update = (state) => flushSync(() => useStore.setState({ snapshot: { state, revision: 2, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } }));",
  "window.mount = (state, width) => { flushSync(() => useStore.setState({ screen: 'editor', snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } })); flushSync(() => createRoot(document.getElementById('root')).render(h('aside', { className: 'dock', style: { width: width + 'px', height: '860px', display: 'flex', flexDirection: 'column' } }, h('div', { className: 'dock-panel', style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' } }, h(SiteStyles))))); };"
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on' || path.endsWith('.on') || /\\.on[A-Z]/.test(path)) return () => {};
      if (path === 'app.info') return Promise.resolve({ dev: false });
      return Promise.resolve(undefined);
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
        name: 'site-styles-tabs',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('Site styles did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

describe.skipIf(!browserInstalled)('Site styles’ tabs (#2896)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  // A copy of the starter's theme with its button styles taken out: Site styles shows six tabs for it (no Buttons).
  const starter = createStarterState('business', 'Test Studio', false);
  const starterTheme = getTheme(starter.site.themeId);
  const buttonIds = new Set(Object.values(buttonStyleIds(starterTheme.tokens)).filter(Boolean));
  const plainTheme = {
    ...starterTheme,
    id: `${starterTheme.id}-no-buttons`,
    tokens: starterTheme.tokens.filter((t) => !buttonIds.has(t.id))
  };
  const plainState = { ...starter, site: { ...starter.site, themeId: plainTheme.id } };
  const packs = JSON.stringify([...listThemes(), plainTheme]).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 600, height: 900 }, reducedMotion: 'reduce' });
    context.setDefaultTimeout(10_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__packs = ${packs};</script><script src="/app.js"></script></body>`
      });
    });
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  type Tab = { name: string; top: number; left: number; right: number; start: number; end: number; room: number; size: string };
  /**
   * Each tab's box and its label's ends (the word with its bold width kept, what the layout is measured by), from the
   * panel's inner edge (the dock has a border), and its type size, in order.
   */
  const strip = () =>
    page.evaluate<Tab[]>(
      "[...document.querySelectorAll('.ss-head [role=tab]')].map((t) => { const f = t.closest('.ss-frame').getBoundingClientRect(); const r = t.getBoundingClientRect(); const w = t.querySelector('.ss-tab-label').getBoundingClientRect(); return { name: t.textContent, top: Math.round(r.top), left: r.left - f.left, right: r.right - f.left, start: w.left - f.left, end: w.right - f.left, room: f.width, size: getComputedStyle(t).fontSize }; })"
    );
  /** The tabs' names, row by row. */
  const rows = (tabs: Tab[]) =>
    [...new Set(tabs.map((t) => t.top))].sort((a, b) => a - b).map((top) => tabs.filter((t) => t.top === top).map((t) => t.name));
  /** Whether every tab is whole inside the panel, its target clear of its neighbour's and its label at least `gap` from the next. */
  const clear = (tabs: Tab[], gap: number) =>
    tabs.every((t, i) => {
      const next = tabs[i + 1];
      const inside = t.left >= 0 && t.end <= t.room;
      return inside && (!next || next.top !== t.top || (t.right <= next.left + 0.5 && next.start - t.end >= gap));
    });
  const dock = (width: number) => page.evaluate(`void (document.querySelector('.dock').style.width = '${width}px')`);

  it('are the design sections alone, at 12px in two rows of four over three at the default panel width (#5227)', async () => {
    await page.evaluate(`window.mount(${JSON.stringify(starter)}, ${PANEL_DEFAULTS.right})`);
    const links = page.locator('.ss-head [role="tab"]');
    await expect.poll(() => links.count()).toBeGreaterThanOrEqual(5);
    expect(await links.first().isVisible()).toBe(true);
    const tabs = await strip();
    expect(tabs.map((t) => t.name)).toEqual(['Basics', 'Colors', 'Text', 'Buttons', 'Layout', 'Motion', 'Yours']);
    expect(rows(tabs)).toEqual([
      ['Basics', 'Colors', 'Text', 'Buttons'],
      ['Layout', 'Motion', 'Yours']
    ]);
    expect(tabs.map((t) => t.size)).toEqual(Array(7).fill('12px'));
    // The rows' labels line up in columns, from the panel's 14px inset.
    for (let i = 0; i < 3; i++) expect(Math.abs(tabs[i + 4].start - tabs[i].start), tabs[i + 4].name).toBeLessThan(1);
    expect(Math.round(tabs[0].start)).toBe(14);
    expect(clear(tabs, 10), JSON.stringify(tabs)).toBe(true);
    // Only the design sections are in the panel: none of the site's own settings.
    const sections = await page.locator('.dock .section > .row .section-head').allTextContents();
    for (const gone of [
      'Site visibility',
      'Site search',
      'AI agents',
      'Crawlers',
      'Search engine verification',
      'Integrations',
      'Custom code',
      'Deployment',
      'API endpoints',
      'Redirects',
      'Visitor text',
      'Not-found page'
    ]) {
      expect(
        sections.some((s) => s.startsWith(gone)),
        gone
      ).toBe(false);
    }
  });

  it('keep 12px labels from the narrowest panel to the widest, one row once it fits, and whole at 200% text (#5227)', async () => {
    const { min, max } = PANEL_LIMITS.right;
    await page.evaluate(`window.mount(${JSON.stringify(starter)}, ${min})`);
    const links = page.locator('.ss-head [role="tab"]');
    await expect.poll(() => links.count()).toBe(7);
    let tabs = await strip();
    expect(rows(tabs).map((r) => r.length)).toEqual([4, 3]);
    expect(tabs.map((t) => t.size)).toEqual(Array(7).fill('12px'));
    // No two targets overlap, though a lower word may be longer than the one above it.
    expect(clear(tabs, 10), JSON.stringify(tabs)).toBe(true);
    // Dragged wide, the same strip takes one row, packed left from the inset, at least 11px between words.
    await dock(max);
    await expect.poll(async () => rows(await strip()).length).toBe(1);
    tabs = await strip();
    expect(Math.round(tabs[0].start)).toBe(14);
    expect(clear(tabs, 11), JSON.stringify(tabs)).toBe(true);
    // And back.
    await dock(min);
    await expect.poll(async () => rows(await strip()).map((r) => r.length)).toEqual([4, 3]);
    // At 200% text the layout is measured again: every word whole in the panel, in order, none overlapping.
    await page.evaluate("void (document.querySelector('.ss-head').style.fontSize = '24px')");
    await expect.poll(async () => (await strip())[0].size).toBe('24px');
    await expect.poll(async () => clear(await strip(), 10)).toBe(true);
    expect(rows(await strip()).flat()).toEqual(['Basics', 'Colors', 'Text', 'Buttons', 'Layout', 'Motion', 'Yours']);
  });

  it('lay six tabs out whole without Buttons, one row once they fit, and keep keyboard focus in the strip when Buttons goes (#5227)', async () => {
    const { min, max } = PANEL_LIMITS.right;
    await page.evaluate(`window.mount(${JSON.stringify(starter)}, ${min})`);
    const links = page.locator('.ss-head [role="tab"]');
    await expect.poll(() => links.count()).toBe(7);
    // Buttons chosen from the keys, and still focused when the theme's button styles go.
    await links.first().focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
    expect(await page.evaluate<string | undefined>('document.activeElement?.textContent')).toBe('Buttons');
    await page.evaluate(`window.update(${JSON.stringify(plainState)})`);
    await expect.poll(() => links.count()).toBe(6);
    // Basics is shown in its place, and has the focus.
    expect(await page.locator('.ss-head [role="tab"][aria-selected="true"]').textContent()).toBe('Basics');
    expect(await page.evaluate<string | undefined>('document.activeElement?.textContent')).toBe('Basics');
    // One row where six keep 11px between words (macOS's system font does at the narrowest panel), else three over
    // three, as a wider font takes them.
    const tabs = await strip();
    expect([[6], [3, 3]]).toContainEqual(rows(tabs).map((r) => r.length));
    expect(rows(tabs).flat()).toEqual(['Basics', 'Colors', 'Text', 'Layout', 'Motion', 'Yours']);
    expect(clear(tabs, 10), JSON.stringify(tabs)).toBe(true);
    await dock(max);
    await expect.poll(async () => rows(await strip()).length).toBe(1);
    expect(clear(await strip(), 11)).toBe(true);
    await dock(min);
    // Focus elsewhere stays there when Buttons comes back and goes again.
    await page.evaluate(`window.update(${JSON.stringify(starter)})`);
    await expect.poll(() => links.count()).toBe(7);
    await page.locator('.ss-head [role="tab"]', { hasText: /^Buttons$/ }).click();
    await page.evaluate("document.querySelector('.ss-head [role=tab][aria-selected=true]').blur()");
    await page.evaluate('new Promise((r) => setTimeout(r, 20))');
    await page.evaluate(`window.update(${JSON.stringify(plainState)})`);
    await expect.poll(() => links.count()).toBe(6);
    expect(await page.evaluate<string>('document.activeElement?.tagName')).toBe('BODY');
  });

  it('show one kind of style at a time, chosen by pointer or by the arrow keys', async () => {
    await page.evaluate(`window.mount(${JSON.stringify(createStarterState('business', 'Test Studio', false))}, ${PANEL_DEFAULTS.right})`);
    const tabs = page.locator('.ss-head [role="tab"]');
    await expect.poll(() => tabs.count()).toBe(7);
    const shown = () =>
      page.evaluate<string[]>(
        "[...document.querySelectorAll('[role=tabpanel]')].filter((p) => !p.hidden && p.getClientRects().length).map((p) => document.getElementById(p.getAttribute('aria-labelledby')).textContent)"
      );
    const selected = () => page.locator('.ss-head [role="tab"][aria-selected="true"]').textContent();
    const stops = () =>
      page.evaluate<number>("[...document.querySelectorAll('.ss-head [role=tab]')].filter((t) => t.tabIndex === 0).length");
    // Basics opens first, with the theme card at its top, and no other kind of style beside it.
    expect(await shown()).toEqual(['Basics']);
    expect(await page.locator('#site-styles-panel-tok-basics .ss-intro').isVisible()).toBe(true);
    expect(await stops()).toBe(1);
    // Yours, by pointer: its list alone, none of Motion's words above it.
    await tabs.filter({ hasText: /^Yours$/ }).click();
    expect(await shown()).toEqual(['Yours']);
    expect(await page.locator('#site-styles-panel-tok-custom .ss-custom').isVisible()).toBe(true);
    expect(await page.locator('#site-styles-panel-tok-motion').isVisible()).toBe(false);
    // The keys: Right wraps from the last tab to the first, End and Home jump, each choosing as it moves.
    await page.keyboard.press('ArrowRight');
    await expect.poll(selected).toBe('Basics');
    expect(await page.evaluate<string | undefined>('document.activeElement?.textContent')).toBe('Basics');
    await page.keyboard.press('End');
    await expect.poll(selected).toBe('Yours');
    await page.keyboard.press('Home');
    await expect.poll(selected).toBe('Basics');
    await page.keyboard.press('ArrowLeft');
    await expect.poll(selected).toBe('Yours');
    expect(await shown()).toEqual(['Yours']);
    expect(await stops()).toBe(1);
    // Tab from the tabs goes into the panel shown, never to another tab.
    await page.keyboard.press('Tab');
    expect(await page.evaluate<string | undefined>('document.activeElement?.id')).toBe('site-styles-panel-tok-custom');
  });

  it('list in Yours the elements that keep style values of their own, telling custom values from site styles (#4083)', async () => {
    const state = createStarterState('business', 'Test Studio', false);
    const home = state.pages[state.site.homePageId];
    const id = home.rootIds[0];
    const section = home.nodes[id];
    if (section.kind !== 'instance') throw new Error('Home opens with a placed section');
    section.overrides = { root: { base: { background: '#e8f0ec' }, phone: { color: { token: 'color.primary' } } } };
    await page.evaluate(`window.mount(${JSON.stringify(state).replace(/</g, '\\u003c')}, ${PANEL_DEFAULTS.right})`);
    await page
      .locator('.ss-head [role="tab"]')
      .filter({ hasText: /^Yours$/ })
      .click();
    const own = page.locator('#site-styles-panel-tok-custom .ss-own');
    await expect.poll(() => own.isVisible()).toBe(true);
    const row = own.locator(`.ss-own-row[data-own-node="${id}"]`);
    expect(await row.count()).toBe(1);
    expect(await own.locator('.ss-own-row').count()).toBe(1);
    // Grouped under the page it is on, with what it keeps and which of those a change to Site styles passes by.
    expect(await own.locator('.ss-own-place').allTextContents()).toEqual([home.title]);
    expect(await row.locator('.ss-own-sum').textContent()).toBe('1 custom value and 1 site style');
    expect(await row.locator('.ss-own-rule.custom .ss-own-source').textContent()).toBe('Custom value');
    expect(await row.locator('.ss-own-rule.token .ss-own-source').textContent()).toMatch(/^Follows /);
    expect(await row.locator('button.ss-own-open').isVisible()).toBe(true);
    expect(await own.locator('.ss-custom-intro').textContent()).not.toMatch(/^No element/);
  });

  it('say in Yours that nothing keeps style values of its own in a new project (#4083)', async () => {
    await page.evaluate(`window.mount(${JSON.stringify(createStarterState('business', 'Test Studio', false))}, ${PANEL_DEFAULTS.right})`);
    await page
      .locator('.ss-head [role="tab"]')
      .filter({ hasText: /^Yours$/ })
      .click();
    const own = page.locator('#site-styles-panel-tok-custom .ss-own');
    await expect.poll(() => own.isVisible()).toBe(true);
    expect(await own.locator('.ss-own-row').count()).toBe(0);
    expect(await own.locator('.ss-custom-intro').textContent()).toMatch(/^No element sets style values of its own/);
  });

  it('show the site grid in Layout as a group of its own beside the page widths, its count a whole number (#4899)', async () => {
    const pane = page.locator('#site-styles-panel-tok-layout');
    await page.evaluate(`window.mount(${JSON.stringify(createStarterState('business', 'Test Studio', false))}, ${PANEL_DEFAULTS.right})`);
    await page.locator('.ss-head [role="tab"]', { hasText: /^Layout$/ }).click();
    const grid = pane.getByRole('group', { name: 'Grid' });
    await expect.poll(() => grid.isVisible()).toBe(true);
    expect(
      await pane
        .locator(':scope > .ss-pane-body > [role="group"]')
        .evaluateAll((els) => els.map((e) => (e as unknown as { getAttribute(name: string): string | null }).getAttribute('aria-label')))
    ).toEqual(['Spacing', 'Page widths', 'Grid', 'Corners', 'Shadows', 'Borders']);
    // Each grid style is shown once, in Grid, never with the sizes it is filed with.
    for (const id of ['grid.columns', 'grid.gutter']) expect(await pane.locator(`[data-token-id="${id}"]`).count()).toBe(1);
    expect(
      await grid
        .locator('[data-token-id]')
        .evaluateAll((els) => els.map((e) => (e as unknown as { getAttribute(name: string): string | null }).getAttribute('data-token-id')))
    ).toEqual(['grid.columns', 'grid.gutter']);
    const count = grid.getByRole('textbox', { name: /Grid columns, a whole number from 1 to 24/ });
    expect(await count.inputValue()).toBe('12');
    expect(await grid.locator('[data-token-id="grid.columns"] .ss-columns i').count()).toBe(12);
    // The gutter follows Large spacing, as Foundation sets it.
    expect(await grid.locator('[data-token-id="grid.gutter"] .ss-follows').textContent()).toMatch(/Same as Large \(24px\)/);
    // A count the site can't take is said under the field, and nothing is saved.
    await count.fill('30');
    await count.press('Enter');
    await expect
      .poll(() => grid.locator('.ss-size-error').textContent())
      .toBe('"30" is not a column count for Grid columns. Use a whole number from 1 to 24, such as 12.');
    // The site's own count and gutter are shown as set.
    const s = createStarterState('business', 'Test Studio', false);
    s.tokens.overrides = { ...s.tokens.overrides, 'grid.columns': '8', 'grid.gutter': '32px' };
    await page.evaluate(`window.mount(${JSON.stringify(s)}, ${PANEL_DEFAULTS.right})`);
    await expect.poll(() => count.inputValue()).toBe('8');
    expect(await grid.locator('[data-token-id="grid.columns"] .ss-columns i').count()).toBe(8);
    expect(await grid.getByRole('textbox', { name: /Grid gutter, in pixels/ }).inputValue()).toBe('32');
  });

  it('let Buttons set the secondary button’s colours and edge, drawn in its sample (#4184)', async () => {
    const pane = page.locator('#site-styles-panel-tok-buttons');
    const sample = () =>
      page.evaluate<{ color: string; edge: string; width: string; ink: string }>(
        "(() => { const b = document.querySelector('#site-styles-panel-tok-buttons .ss-btn-sample-btn.secondary'); const c = getComputedStyle(b); return { color: c.color, edge: c.borderTopColor, width: c.borderTopWidth, ink: getComputedStyle(b.parentElement).color }; })()"
      );
    // Untouched: it follows the text around it, as the sample shows, and the note says which colours each kind takes.
    await page.evaluate(`window.mount(${JSON.stringify(createStarterState('business', 'Test Studio', false))}, ${PANEL_DEFAULTS.right})`);
    await page.locator('.ss-head [role="tab"]', { hasText: /^Buttons$/ }).click();
    const group = pane.getByRole('group', { name: 'Secondary buttons' });
    await expect.poll(() => group.isVisible()).toBe(true);
    expect(await pane.locator('.ss-btn-note').textContent()).toMatch(
      /Filled buttons take Brand, Brand \(strong\) and Text on brand color, in Colors\. Outlined ones take Secondary button and Secondary button edge, below, and the text around them on dark and brand sections/
    );
    expect(await group.locator('.ss-follows').allTextContents()).toEqual([
      expect.stringContaining('Same as the text around it'),
      expect.stringContaining('Same as a shade of the button’s text')
    ]);
    expect(await group.getByRole('textbox', { name: /Secondary button edge width/ }).inputValue()).toBe('1');
    const plain = await sample();
    expect(plain.color).toBe(plain.ink);
    expect(plain.width).toBe('1px');
    // The edge width is a button style: Layout leaves it out.
    expect(await page.locator('#site-styles-panel-tok-layout [data-token-id="space.button-secondary-edge"]').count()).toBe(0);
    // Colors lists both colours under their own heading.
    expect(await page.locator('#site-styles-panel-tok-color [role="group"][aria-label="Secondary buttons"] .ss-color').count()).toBe(2);

    // Coloured by the site: the sample takes its text, edge and width.
    const s = createStarterState('business', 'Test Studio', false);
    s.tokens.overrides = {
      ...s.tokens.overrides,
      'color.button-secondary': '#1f5a4c',
      'color.button-secondary-edge': '#8a4b12',
      'space.button-secondary-edge': '3px'
    };
    await page.evaluate(`window.mount(${JSON.stringify(s)}, ${PANEL_DEFAULTS.right})`);
    await expect.poll(sample).toMatchObject({ color: 'rgb(31, 90, 76)', edge: 'rgb(138, 75, 18)', width: '3px' });
    expect(await group.locator('input.ss-hex').evaluateAll((els) => els.map((e) => (e as unknown as { value: string }).value))).toEqual([
      '#1f5a4c',
      '#8a4b12'
    ]);
    expect(await group.locator('.ss-contrast-flags').count()).toBe(0);
    // Hard to read on the page: said where the colours are chosen, not only in Colors.
    s.tokens.overrides = { ...s.tokens.overrides, 'color.button-secondary': '#d8d8d8' };
    await page.evaluate(`window.mount(${JSON.stringify(s)}, ${PANEL_DEFAULTS.right})`);
    await expect.poll(() => group.locator('.ss-contrast-flags').count()).toBeGreaterThan(0);
  });

  /** Whether the row of a control (the control itself when it has none) lies wholly inside its tab's pane. */
  const rowInView = (tab: string, sel: string) =>
    page.evaluate<boolean>(`(() => {
      const pane = document.getElementById('site-styles-panel-${tab}');
      const el = pane.querySelector(${JSON.stringify(sel)});
      const row = (el.closest('[data-ss-row], [data-token-id]') ?? el).getBoundingClientRect();
      const box = pane.getBoundingClientRect();
      return row.top >= box.top && row.bottom <= box.bottom;
    })()`);
  const scrollTop = (tab: string) => page.evaluate<number>(`document.getElementById('site-styles-panel-${tab}').scrollTop`);
  const land = (id: string, focus: string) =>
    page.evaluate(
      `window.dispatchEvent(new CustomEvent('inspector-open-section', { detail: { id: ${JSON.stringify(id)}, scroll: true, focus: ${JSON.stringify(focus)} } }))`
    );
  const focused = (sel: string) => page.evaluate<boolean>(`!!document.activeElement?.matches(${JSON.stringify(sel)})`);
  const frames = () => page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');

  it('land on a control already in view without scrolling the theme card under the tabs (#5217)', async () => {
    await page.evaluate(`window.mount(${JSON.stringify(createStarterState('business', 'Test Studio', false))}, ${PANEL_DEFAULTS.right})`);
    const brand = 'button[data-color-pick]';
    await expect.poll(() => page.locator(`#site-styles-panel-tok-basics ${brand}`).isVisible()).toBe(true);
    // The brand colour's row is in view at the top of Basics, as Get started finds it.
    expect(await scrollTop('tok-basics')).toBe(0);
    expect(await rowInView('tok-basics', brand)).toBe(true);
    // Choose your brand color, from Get started: the control is focused where it is, and the theme card stays whole.
    await land('tok-basics', brand);
    await expect.poll(() => focused(brand)).toBe(true);
    await frames();
    expect(await scrollTop('tok-basics')).toBe(0);
    const card = await page.evaluate<{ card: number; pane: number }>(
      "({ card: document.querySelector('#site-styles-panel-tok-basics .ss-intro').getBoundingClientRect().top, pane: document.getElementById('site-styles-panel-tok-basics').getBoundingClientRect().top })"
    );
    expect(card.card).toBeGreaterThanOrEqual(card.pane);
  });

  it('still bring a control out of view into sight, below the tabs (#5217)', async () => {
    await page.evaluate(`window.mount(${JSON.stringify(createStarterState('business', 'Test Studio', false))}, ${PANEL_DEFAULTS.right})`);
    await page.locator('.ss-head [role="tab"]', { hasText: /^Colors$/ }).click();
    const rows = page.locator('#site-styles-panel-tok-color [data-token-id]:has(input.ss-hex)');
    await expect.poll(() => rows.count()).toBeGreaterThan(5);
    // The last colour chosen by its own hex value starts below the pane's fold.
    const focus = `[data-token-id="${await rows.last().getAttribute('data-token-id')}"] input.ss-hex`;
    expect(await scrollTop('tok-color')).toBe(0);
    expect(await rowInView('tok-color', focus)).toBe(false);
    await land('tok-color', focus);
    await expect.poll(() => focused(focus)).toBe(true);
    await expect.poll(() => rowInView('tok-color', focus)).toBe(true);
    expect(await scrollTop('tok-color')).toBeGreaterThan(0);
  });

  it('keep a control already in view there when an earlier jump is still scrolling (#5217)', async () => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(`window.mount(${JSON.stringify(createStarterState('business', 'Test Studio', false))}, ${PANEL_DEFAULTS.right})`);
    await page.locator('.ss-head [role="tab"]', { hasText: /^Colors$/ }).click();
    const rows = page.locator('#site-styles-panel-tok-color [data-token-id]:has(input.ss-hex)');
    await expect.poll(() => rows.count()).toBeGreaterThan(5);
    const ids = await rows.evaluateAll((els) => els.map((e) => (e as unknown as { dataset: { tokenId: string } }).dataset.tokenId));
    const at = (id: string) => `[data-token-id="${id}"] input.ss-hex`;
    // A smooth jump to the last colour is under way...
    await land('tok-color', at(ids[ids.length - 1]));
    await expect.poll(() => scrollTop('tok-color')).toBeGreaterThan(0);
    // ...when a jump to a colour still wholly in view arrives: it stays in view, the earlier scroll stopped short.
    const shown = await page.evaluate<string>(`(() => {
      const pane = document.getElementById('site-styles-panel-tok-color');
      const box = pane.getBoundingClientRect();
      return ${JSON.stringify(ids)}.find((id) => {
        const r = pane.querySelector('[data-token-id="' + id + '"]').getBoundingClientRect();
        return r.top >= box.top && r.bottom <= box.bottom;
      });
    })()`);
    expect(shown).toBeTruthy();
    await land('tok-color', at(shown));
    await expect.poll(() => focused(at(shown))).toBe(true);
    // Long enough for the earlier smooth scroll to have finished, had it gone on.
    await page.waitForTimeout(1200);
    expect(await rowInView('tok-color', at(shown))).toBe(true);
  });
});
