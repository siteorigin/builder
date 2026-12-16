/**
 * Site styles' sections in a real browser (#2896, #6719): with the site's own settings in Site settings, Site styles holds
 * the theme and the design tokens alone. It opens on a list of the kinds of style (Basics, Colors, Text, Elements,
 * Buttons, Layout, Motion, Yours), a row each, and each opens alone under a way back to the list, from the pointer and
 * the keys, and straight from elsewhere in the editor (`openSection`).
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
  'window.refresh = (fields) => flushSync(() => useStore.setState(({snapshot})=>({ snapshot: { ...snapshot, ...fields } })));',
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
        transform(code, id) {
          if (!id.replaceAll('\\', '/').endsWith('/panels/SiteStyles.tsx')) return null;
          return code.replace('function ThemedSiteStyles() {', '$&\nglobalThis.panelDraws = (globalThis.panelDraws ?? 0) + 1;');
        },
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

describe.skipIf(!browserInstalled)('Site styles’ sections (#2896, #6719)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  // A copy of the starter's theme with its button styles taken out: Site styles lists seven sections for it (no Buttons).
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

  type Row = { name: string; left: number; right: number; top: number; chevStart: number; chevEnd: number; room: number; whole: boolean };
  /** Each row of the list, its box and its chevron's from the panel's inner edge, and whether its contents fit it, in order. */
  const listRows = () =>
    page.evaluate<Row[]>(
      "[...document.querySelectorAll('.ss-sections .ss-section-row')].map((r) => { const f = r.closest('.ss-frame').getBoundingClientRect(); const b = r.getBoundingClientRect(); const c = r.querySelector('.ss-section-chev').getBoundingClientRect(); return { name: document.getElementById(r.getAttribute('aria-labelledby')).textContent, left: b.left - f.left, right: b.right - f.left, top: b.top, chevStart: c.left - f.left, chevEnd: c.right - f.left, room: f.width, whole: r.scrollWidth <= r.clientWidth + 1 }; })"
    );
  /** The sections on screen, by their headings. */
  const shownSections = () =>
    page.evaluate<string[]>(
      "[...document.querySelectorAll('.ss-section')].filter((s) => s.getClientRects().length).map((s) => s.querySelector('.ss-section-title').textContent)"
    );
  const activeId = () => page.evaluate<string | undefined>('document.activeElement?.id');
  const nav = () => page.getByRole('navigation', { name: 'Site styles sections' });
  const NAMES = ['Basics', 'Colors', 'Text', 'Elements', 'Buttons', 'Layout', 'Motion', 'Yours'];

  it('redraws the styles for new permissions and skips an unrelated diagnostics refresh', async () => {
    await page.evaluate(`window.mount(${JSON.stringify(starter)}, ${PANEL_DEFAULTS.right})`);
    const draws = await page.evaluate<number[]>(`(()=>{
      const before=window.panelDraws;
      window.refresh({diagnostics:[]});
      const refreshed=window.panelDraws;
      window.refresh({readOnly:true});
      return [before,refreshed,window.panelDraws];
    })()`);
    expect(draws[0]).toBeGreaterThan(0);
    expect(draws[1]).toBe(draws[0]);
    expect(draws[2]).toBeGreaterThan(draws[1]);
  });

  it('opens on the scope note and one column of section rows, each ending in a chevron, with no tabs (#6719)', async () => {
    await page.evaluate(`window.mount(${JSON.stringify(starter)}, ${PANEL_DEFAULTS.right})`);
    await expect.poll(() => nav().isVisible()).toBe(true);
    expect(await page.locator('.ss-scope').isVisible()).toBe(true);
    const rows = await listRows();
    expect(rows.map((r) => r.name)).toEqual(NAMES);
    // One column: every row the panel's width, each below the last, its chevron at its end.
    for (const r of rows) {
      expect(Math.abs(r.left - rows[0].left), r.name).toBeLessThan(0.5);
      expect(Math.abs(r.right - rows[0].right), r.name).toBeLessThan(0.5);
      expect(r.chevEnd, r.name).toBeLessThanOrEqual(r.right);
      expect(r.chevStart, r.name).toBeGreaterThan((r.left + r.right) / 2);
      expect(r.whole, r.name).toBe(true);
    }
    for (let i = 1; i < rows.length; i++) expect(rows[i].top).toBeGreaterThan(rows[i - 1].top);
    expect(await page.locator('[role="tab"], [role="tablist"], [role="tabpanel"]').count()).toBe(0);
    // No section shows until one is chosen.
    expect(await shownSections()).toEqual([]);
    // Basics, Colors, Text and Buttons show what they hold now; Basics' theme is said with its name.
    const valued = await page
      .locator('.ss-section-row')
      .filter({ has: page.locator('.ss-section-value') })
      .evaluateAll((els) => els.map((e) => (e as unknown as { id: string }).id));
    expect(valued).toEqual(['tok-basics', 'tok-color', 'tok-text', 'tok-buttons'].map((id) => `site-styles-row-${id}`));
    expect(await page.locator('#site-styles-value-tok-basics').textContent()).toBe(starterTheme.name);
    expect(await nav().getByRole('button', { name: 'Basics', exact: true }).getAttribute('aria-describedby')).toBe(
      'site-styles-value-tok-basics'
    );
    expect(await page.locator('#site-styles-row-tok-color .ss-section-swatches > i').count()).toBeGreaterThan(1);
    expect(await page.locator('#site-styles-row-tok-text .ss-section-type').textContent()).toBe('Aa');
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

  it('shows a chosen section alone, under a back button and its heading, and goes back to its row (#6719)', async () => {
    await page.evaluate(`window.mount(${JSON.stringify(starter)}, ${PANEL_DEFAULTS.right})`);
    await nav().getByRole('button', { name: 'Colors', exact: true }).click();
    expect(await shownSections()).toEqual(['Colors']);
    expect(await nav().isVisible()).toBe(false);
    expect(await page.getByRole('heading', { level: 3, name: 'Colors' }).isVisible()).toBe(true);
    expect(await page.getByRole('region', { name: 'Colors' }).isVisible()).toBe(true);
    // Focus on the way back, the first stop in the section, which reads Site styles; the pane next.
    expect(await activeId()).toBe('site-styles-back-tok-color');
    expect(await page.locator('#site-styles-back-tok-color').textContent()).toBe('Site styles');
    await page.keyboard.press('Tab');
    expect(await activeId()).toBe('site-styles-panel-tok-color');
    await page.locator('#site-styles-back-tok-color').click();
    expect(await shownSections()).toEqual([]);
    expect(await nav().isVisible()).toBe(true);
    expect(await activeId()).toBe('site-styles-row-tok-color');
  });

  it('reaches every row with Tab and opens one with Enter or Space (#6719)', async () => {
    await page.evaluate(`window.mount(${JSON.stringify(starter)}, ${PANEL_DEFAULTS.right})`);
    // From the page's start: the rows are the panel's first stops, Basics first.
    await expect.poll(() => nav().isVisible()).toBe(true);
    await page.keyboard.press('Tab');
    const reached = [await activeId()];
    for (let i = 1; i < NAMES.length; i++) {
      await page.keyboard.press('Tab');
      reached.push(await activeId());
    }
    expect(reached).toEqual(
      ['basics', 'color', 'text', 'elements', 'buttons', 'layout', 'motion', 'custom'].map((n) => `site-styles-row-tok-${n}`)
    );
    await page.keyboard.press('Enter');
    expect(await shownSections()).toEqual(['Yours']);
    expect(await activeId()).toBe('site-styles-back-tok-custom');
    await page.keyboard.press('Enter');
    expect(await shownSections()).toEqual([]);
    expect(await activeId()).toBe('site-styles-row-tok-custom');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Space');
    expect(await shownSections()).toEqual(['Motion']);
    expect(await activeId()).toBe('site-styles-back-tok-motion');
  });

  it('opens on the section last open, and on the list once it was left there (#6719)', async () => {
    await page.evaluate(`window.mount(${JSON.stringify(starter)}, ${PANEL_DEFAULTS.right})`);
    await nav().getByRole('button', { name: 'Layout', exact: true }).click();
    // Opened again: Layout, and back leads to the list.
    await page.goto(`${SITE}/`);
    await page.evaluate(`window.mount(${JSON.stringify(starter)}, ${PANEL_DEFAULTS.right})`);
    await expect.poll(shownSections).toEqual(['Layout']);
    await page.locator('#site-styles-back-tok-layout').click();
    expect(await nav().isVisible()).toBe(true);
    await page.goto(`${SITE}/`);
    await page.evaluate(`window.mount(${JSON.stringify(starter)}, ${PANEL_DEFAULTS.right})`);
    await expect.poll(() => nav().isVisible()).toBe(true);
    expect(await shownSections()).toEqual([]);
  });

  it('lists seven sections without Buttons, and shows the list when Buttons goes while open (#6719)', async () => {
    await page.evaluate(`window.mount(${JSON.stringify(starter)}, ${PANEL_LIMITS.right.min})`);
    await page.locator('#site-styles-row-tok-buttons').click();
    // Focus on a field in Buttons when an undo takes the theme's button styles away.
    await page.locator('#site-styles-panel-tok-buttons :is(input, select)').first().focus();
    await page.evaluate(`window.update(${JSON.stringify(plainState)})`);
    await expect.poll(async () => (await listRows()).map((r) => r.name)).toEqual(NAMES.filter((n) => n !== 'Buttons'));
    expect(await shownSections()).toEqual([]);
    expect(await activeId()).toBe('site-styles-row-tok-basics');
    // Buttons coming back doesn't open it by itself, and a request for it on a theme without it is let go.
    await page.evaluate(`window.update(${JSON.stringify(starter)})`);
    await expect.poll(async () => (await listRows()).length).toBe(8);
    expect(await shownSections()).toEqual([]);
    // Focus on Buttons' own row in the list when it goes: the first row takes it.
    await page.locator('#site-styles-row-tok-buttons').focus();
    await page.evaluate(`window.update(${JSON.stringify(plainState)})`);
    await expect.poll(async () => (await listRows()).length).toBe(7);
    expect(await activeId()).toBe('site-styles-row-tok-basics');
    await page.evaluate(`window.update(${JSON.stringify(starter)})`);
    await expect.poll(async () => (await listRows()).length).toBe(8);
    // Focus elsewhere stays there when Buttons goes.
    await page.locator('#site-styles-row-tok-buttons').click();
    await page.evaluate('document.activeElement.blur()');
    await page.evaluate('new Promise((r) => setTimeout(r, 20))');
    await page.evaluate(`window.update(${JSON.stringify(plainState)})`);
    await expect.poll(async () => (await listRows()).length).toBe(7);
    expect(await nav().isVisible()).toBe(true);
    expect(await page.evaluate<string>('document.activeElement?.tagName')).toBe('BODY');
    // Forgotten as well as hidden: the panel won't open on Buttons next time.
    expect(await page.evaluate<string | null>("localStorage.getItem('site-styles:section')")).toBeNull();
    await page.evaluate("window.dispatchEvent(new CustomEvent('inspector-open-section', { detail: { id: 'tok-buttons', scroll: true } }))");
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    expect(await shownSections()).toEqual([]);
    // The request was let go, not kept for when Buttons comes back.
    await page.evaluate(`window.update(${JSON.stringify(starter)})`);
    await expect.poll(async () => (await listRows()).length).toBe(8);
    expect(await shownSections()).toEqual([]);
    expect(await page.evaluate<string | null>("localStorage.getItem('site-styles:section')")).toBeNull();
  });

  it('samples each kind of style as the site has it now, beside its name (#6719)', async () => {
    const own = (brand: string) => {
      const s = createStarterState('business', 'Test Studio', false);
      s.tokens.overrides = { ...s.tokens.overrides, 'color.brand': brand, 'color.on-brand': '#fefefe' };
      return JSON.stringify(s);
    };
    const look = () =>
      page.evaluate<{ swatch: string; button: string; label: string; type: string; display: string }>(`(() => {
        const css = (sel) => getComputedStyle(document.querySelector(sel));
        return {
          swatch: css('#site-styles-row-tok-color .ss-section-swatches > i').backgroundColor,
          button: css('#site-styles-row-tok-buttons .ss-section-button').backgroundColor,
          label: css('#site-styles-row-tok-buttons .ss-section-button').color,
          type: css('#site-styles-row-tok-text .ss-section-type').fontFamily,
          display: css('#site-styles-panel-tok-basics [data-token-id="font.display"] .ss-font-sample').fontFamily
        };
      })()`);
    await page.evaluate(`window.mount(${own('#123456')}, ${PANEL_DEFAULTS.right})`);
    await expect.poll(look).toMatchObject({ swatch: 'rgb(18, 52, 86)', button: 'rgb(18, 52, 86)', label: 'rgb(254, 254, 254)' });
    // The headings' "Aa" in the font Basics shows for headings.
    const { type, display } = await look();
    expect(type).toBe(display);
    // A change to the site's brand shows in the list straight away.
    await page.evaluate(`window.update(${own('#654321')})`);
    await expect.poll(look).toMatchObject({ swatch: 'rgb(101, 67, 33)', button: 'rgb(101, 67, 33)' });
  });

  it('lands on the controls Get started and Unused styles ask for, from the list or another section (#6719)', async () => {
    // The requests as FirstSteps' openColors and openChangeView (lib/open-destination, for Unused styles) send them.
    const s = createStarterState('business', 'Test Studio', false);
    s.tokens.custom = [{ id: 'color.custom-sea', label: 'Sea', group: 'color', value: '#0a7a8f' }];
    await page.evaluate(`window.mount(${JSON.stringify(s)}, ${PANEL_DEFAULTS.right})`);
    await expect.poll(() => nav().isVisible()).toBe(true);
    const ask = (id: string, focus: string) =>
      page.evaluate(
        `window.dispatchEvent(new CustomEvent('inspector-open-section', { detail: { id: ${JSON.stringify(id)}, scroll: true, focus: ${JSON.stringify(focus)} } }))`
      );
    const brand = '#site-styles-panel-tok-basics button[data-color-pick]';
    const sea = '#site-styles-panel-tok-custom [data-token-id="color.custom-sea"] .ss-custom-toggle';
    // Get started's brand colour, from the list.
    await ask('tok-basics', 'button[data-color-pick]');
    await expect.poll(shownSections).toEqual(['Basics']);
    await expect.poll(() => page.evaluate<boolean>(`!!document.activeElement?.matches(${JSON.stringify(brand)})`)).toBe(true);
    // Unused styles' own style, from Basics.
    await ask('tok-custom', '[data-token-id="color.custom-sea"] .ss-custom-toggle');
    await expect.poll(shownSections).toEqual(['Yours']);
    await expect.poll(() => page.evaluate<boolean>(`!!document.activeElement?.matches(${JSON.stringify(sea)})`)).toBe(true);
    // And Get started again, from Yours.
    await ask('tok-basics', 'button[data-color-pick]');
    await expect.poll(shownSections).toEqual(['Basics']);
    await expect.poll(() => page.evaluate<boolean>(`!!document.activeElement?.matches(${JSON.stringify(brand)})`)).toBe(true);
  });

  it('opens Colors at a colour from its line in Review, in place of Basics (#6719)', async () => {
    const s = createStarterState('business', 'Test Studio', false);
    s.tokens.overrides = { ...s.tokens.overrides, 'color.brand': '#123456' };
    await page.evaluate(`window.mount(${JSON.stringify(s)}, ${PANEL_DEFAULTS.right})`);
    await page.locator('#site-styles-row-tok-basics').click();
    await page.locator('#site-styles-panel-tok-basics .ss-changes-toggle').click();
    await page.locator('#site-styles-panel-tok-basics .ss-review-name', { hasText: /^Brand, go to it$/ }).click();
    await expect.poll(shownSections).toEqual(['Colors']);
    // Brand's picker opens from its row, at its value (#6742).
    await expect.poll(() => focused('.color-pop .color-pop-hex')).toBe(true);
    expect(await page.locator('[data-token-id="color.brand"] [data-color-pick]').getAttribute('aria-expanded')).toBe('true');
    // Escape closes it, back on Brand's row in Colors.
    await page.keyboard.press('Escape');
    await expect.poll(() => focused('#site-styles-panel-tok-color [data-token-id="color.brand"] [data-color-pick]')).toBe(true);
    // Back from it leads to Colors' row.
    await page.locator('#site-styles-back-tok-color').click();
    expect(await activeId()).toBe('site-styles-row-tok-color');
  });

  it('keeps every row whole in the narrowest panel at 200% text, its chevron pointing the way the editor reads (#6719)', async () => {
    await page.evaluate(`window.mount(${JSON.stringify(starter)}, ${PANEL_LIMITS.right.min})`);
    await expect.poll(() => nav().isVisible()).toBe(true);
    // Text at twice its size, as a reader's zoom draws it, in the panel's width.
    await page.evaluate("void (document.querySelector('.ss-frame').style.zoom = '2')");
    const rows = await listRows();
    expect(rows.map((r) => r.name)).toEqual(NAMES);
    for (const r of rows) {
      expect(r.whole, r.name).toBe(true);
      expect(r.right, r.name).toBeLessThanOrEqual(r.room + 0.5);
      expect(r.chevEnd, r.name).toBeLessThanOrEqual(r.right);
    }
    await page.evaluate("void (document.querySelector('.ss-frame').style.zoom = '')");
    const flipped = (sel: string) => page.evaluate<string>(`getComputedStyle(document.querySelector(${JSON.stringify(sel)})).transform`);
    expect(await flipped('#site-styles-row-tok-color .ss-section-chev')).toBe('none');
    // Right to left: the rows' chevrons and the way back point the other way, the chevron at the row's left end.
    await page.evaluate("void (document.documentElement.dir = 'rtl')");
    expect(await flipped('#site-styles-row-tok-color .ss-section-chev')).toBe('matrix(-1, 0, 0, 1, 0, 0)');
    const rtl = (await listRows())[1];
    expect(rtl.chevEnd).toBeLessThan((rtl.left + rtl.right) / 2);
    await page.locator('#site-styles-row-tok-color').click();
    expect(await flipped('#site-styles-back-tok-color svg')).toBe('matrix(-1, 0, 0, 1, 0, 0)');
    await page.evaluate("void (document.documentElement.dir = 'ltr')");
    expect(await flipped('#site-styles-back-tok-color svg')).toBe('none');
  });

  it('list in Yours the elements that keep style values of their own, telling custom values from site styles (#4083)', async () => {
    const state = createStarterState('business', 'Test Studio', false);
    const home = state.pages[state.site.homePageId];
    const id = home.rootIds[0];
    const section = home.nodes[id];
    if (section.kind !== 'instance') throw new Error('Home opens with a placed section');
    section.overrides = { root: { base: { background: '#e8f0ec' }, phone: { color: { token: 'color.brand' } } } };
    await page.evaluate(`window.mount(${JSON.stringify(state).replace(/</g, '\\u003c')}, ${PANEL_DEFAULTS.right})`);
    await page.locator('#site-styles-row-tok-custom').click();
    const own = page.locator('#site-styles-panel-tok-custom .ss-own');
    await expect.poll(() => own.isVisible()).toBe(true);
    // One element groups both editable values. Each opens its own control and names where its value comes from.
    const block = own.locator(`.ss-own-block[data-own-node="${id}"]`);
    expect(await block.count()).toBe(1);
    expect(await own.locator('.ss-own-block').count()).toBe(1);
    expect(await own.locator('.ss-own-place-name').allTextContents()).toEqual([home.title]);
    expect(await block.locator('.ss-own-row').count()).toBe(2);
    const custom = block.getByRole('button', { name: /, custom value$/ });
    const linked = block.getByRole('button', { name: /, follows a site style$/ });
    expect(await custom.isVisible()).toBe(true);
    expect(await linked.isVisible()).toBe(true);
    expect(await custom.locator('.ss-own-value').textContent()).toMatch(/#e8f0ec/i);
    expect(await linked.locator('.ss-own-value.linked').isVisible()).toBe(true);
    expect(await linked.locator('.ss-own-value.linked').textContent()).toMatch(/brand/i);
    expect(await linked.locator('.ss-own-where').textContent()).toMatch(/phone/i);
    expect(await own.locator('.ss-custom-intro').textContent()).toBe(
      'A chosen site style follows changes to that style. A custom value stays fixed when site styles change. Open an element to reset it.'
    );
    // Two replacement snapshots at the same revision both reach the mounted panel.
    for (const color of ['#99bbcc', '#112233']) {
      section.overrides.root.base = { background: color };
      await page.evaluate(`window.update(${JSON.stringify(state).replace(/</g, '\\u003c')})`);
      await expect.poll(() => custom.locator('.ss-own-value').textContent()).toMatch(new RegExp(color, 'i'));
      expect(await linked.isVisible()).toBe(true);
    }
  });

  it('say in Yours that nothing keeps style values of its own in a new project (#4083)', async () => {
    await page.evaluate(`window.mount(${JSON.stringify(createStarterState('business', 'Test Studio', false))}, ${PANEL_DEFAULTS.right})`);
    await page.locator('#site-styles-row-tok-custom').click();
    const own = page.locator('#site-styles-panel-tok-custom .ss-own');
    await expect.poll(() => own.isVisible()).toBe(true);
    expect(await own.locator('.ss-own-row').count()).toBe(0);
    expect(await own.locator('.ss-custom-intro').textContent()).toMatch(/^No element sets style values of its own/);
  });

  it('show the site grid in Layout as a group of its own beside the page widths, its count a whole number (#4899)', async () => {
    const pane = page.locator('#site-styles-panel-tok-layout');
    await page.evaluate(`window.mount(${JSON.stringify(createStarterState('business', 'Test Studio', false))}, ${PANEL_DEFAULTS.right})`);
    await page.locator('#site-styles-row-tok-layout').click();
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
    await page.locator('#site-styles-row-tok-buttons').click();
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
    // Colors lists both colours with the forms and focus colours (#6742).
    expect(
      await page
        .locator(
          '#site-styles-panel-tok-color [role="group"][aria-label="Buttons, forms and focus"] [data-token-id^="color.button-secondary"]'
        )
        .count()
    ).toBe(2);
    // A colour named in Buttons' note leads to its picker in Colors, which opens in place of Buttons.
    await pane.locator('.ss-btn-note .ss-jump', { hasText: /^Brand$/ }).click();
    await expect.poll(shownSections).toEqual(['Colors']);
    await expect.poll(() => focused('.color-pop .color-pop-hex')).toBe(true);
    await page.keyboard.press('Escape');
    await page.locator('#site-styles-back-tok-color').click();
    await page.locator('#site-styles-row-tok-buttons').click();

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

  /** Whether the row of a control (the control itself when it has none) lies wholly inside its section's pane. */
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

  it('lists each colour as one line that opens its picker, and says a contrast problem once, on the colour to change (#6742)', async () => {
    const pane = page.locator('#site-styles-panel-tok-color');
    const pop = page.locator('.color-pop');
    await page.evaluate(`window.mount(${JSON.stringify(createStarterState('business', 'Test Studio', false))}, ${PANEL_DEFAULTS.right})`);
    await page.locator('#site-styles-row-tok-color').click();
    await expect.poll(() => pane.locator('.ss-color-row').count()).toBeGreaterThan(10);
    const groups = await pane
      .locator('[role="group"]:has(.ss-color-list)')
      .evaluateAll((els) => els.map((e) => (e as unknown as { getAttribute(name: string): string | null }).getAttribute('aria-label')));
    expect(groups.slice(0, 4)).toEqual(['Brand', 'Page', 'Dark sections', 'Buttons, forms and focus']);
    // At rest a colour is one line: no field, fold or contrast words in the list while nothing fails.
    expect(await pane.locator('input.ss-hex, .ss-disclose, .ss-contrast-flags, .ss-color-warn').count()).toBe(0);
    const tallest = await pane
      .locator('.ss-color-row')
      .evaluateAll((els) =>
        Math.max(...els.map((e) => (e as unknown as { getBoundingClientRect(): { height: number } }).getBoundingClientRect().height))
      );
    expect(tallest).toBeLessThan(48);
    // Make a palette from brand follows the colours.
    expect(
      await page.evaluate<boolean>(`(() => {
        const pane = document.getElementById('site-styles-panel-tok-color');
        const fold = pane.querySelector('.ss-harmony-fold');
        const last = [...pane.querySelectorAll('.ss-color-list')].pop();
        return !!fold && !!last && !!(last.compareDocumentPosition(fold) & 4);
      })()`)
    ).toBe(true);
    // The row opens the picker, which holds what the row used to: what it is for, linking, and the site's colours as chips.
    await pane.locator('[data-token-id="color.brand"] [data-color-pick]').click();
    await expect.poll(() => pop.isVisible()).toBe(true);
    expect(await pop.locator('.color-pop-about').count()).toBe(1);
    expect(await pop.locator('.ss-pick-link select').count()).toBe(1);
    expect(await pop.locator('.color-pop-presets.is-compact').count()).toBe(1);
    expect(await pop.locator('.ss-pick-contrast').count()).toBe(0);
    await page.keyboard.press('Escape');
    await expect.poll(() => pop.count()).toBe(0);
    expect(await focused('[data-token-id="color.brand"] [data-color-pick]')).toBe(true);

    // A pale brand: one icon, on Brand, and the summary's Show the fix opens Brand's picker at the fix.
    const s = createStarterState('business', 'Test Studio', false);
    s.tokens.overrides = { ...s.tokens.overrides, 'color.brand': '#f4d35e' };
    await page.evaluate(`window.mount(${JSON.stringify(s)}, ${PANEL_DEFAULTS.right})`);
    await expect.poll(() => pane.locator('.ss-color-warn').count()).toBe(1);
    expect(await pane.locator('[data-token-id="color.brand"] .ss-color-warn').count()).toBe(1);
    expect(await pane.locator('.ss-contrast-flags').count()).toBe(0);
    await pane.getByRole('button', { name: /Show the fix/ }).click();
    await expect.poll(() => focused('.color-pop .ss-contrast-fix button')).toBe(true);
    expect(await page.locator('[data-token-id="color.brand"] [data-color-pick]').getAttribute('aria-expanded')).toBe('true');
    const said = await pop.locator('.ss-pick-contrast').textContent();
    expect(said).toMatch(/hard to read/i);
    expect(said).not.toMatch(/\d:1/);
    // The ratios are in the fold at the bottom.
    expect(await pop.locator('.ss-pick-fold .ss-contrast-block').count()).toBe(1);
    await page.keyboard.press('Escape');
  });

  it('opens a colour whose link is lost at its Link to, and sends a pair only an element makes to Elements (#6742)', async () => {
    const pane = page.locator('#site-styles-panel-tok-color');
    const s = createStarterState('business', 'Test Studio', false);
    s.tokens.overrides = { ...s.tokens.overrides, 'color.accent': { token: 'color.gone' } };
    await page.evaluate(`window.mount(${JSON.stringify(s)}, ${PANEL_DEFAULTS.right})`);
    await page.locator('#site-styles-row-tok-color').click();
    await pane.locator('[data-token-id="color.accent"] [data-color-pick]').press('Enter');
    // Nothing else to begin with: focus goes to the select that gives it a colour again.
    await expect.poll(() => focused('.color-pop .ss-pick-link select')).toBe(true);
    await page.keyboard.press('Escape');

    // Paragraphs given the page's own colour: the one failing pair is in Elements, and the summary goes there.
    const p = createStarterState('business', 'Test Studio', false);
    p.tokens.elementDefaults = { p: { color: { token: 'color.background' } } };
    // Mounted again, the panel opens on Colors, the section last open.
    await page.evaluate(`window.mount(${JSON.stringify(p)}, ${PANEL_DEFAULTS.right})`);
    await pane.getByRole('button', { name: /Show the first/ }).click();
    await expect.poll(() => focused('[data-element-field="p:color"]')).toBe(true);
  });

  it('land on a control already in view without scrolling the theme card under the section’s head (#5217)', async () => {
    await page.evaluate(`window.mount(${JSON.stringify(createStarterState('business', 'Test Studio', false))}, ${PANEL_DEFAULTS.right})`);
    const brand = 'button[data-color-pick]';
    await expect.poll(() => nav().isVisible()).toBe(true);
    // Choose your brand color, from Get started, while the list shows: Basics opens straight away, the control is
    // focused where it is, at the top of Basics, and the theme card stays whole.
    await land('tok-basics', brand);
    await expect.poll(() => focused(brand)).toBe(true);
    expect(await shownSections()).toEqual(['Basics']);
    await frames();
    expect(await scrollTop('tok-basics')).toBe(0);
    expect(await rowInView('tok-basics', brand)).toBe(true);
    // Nothing scrolled to show it, so the row it landed on is ringed: the one mark that says which control this is
    // under the style variations (#6748).
    expect(
      await page.evaluate<boolean>(
        `document.querySelector('#site-styles-panel-tok-basics ${brand}').closest('[data-ss-row]').classList.contains('field-located')`
      )
    ).toBe(true);
    const card = await page.evaluate<{ card: number; pane: number }>(
      "({ card: document.querySelector('#site-styles-panel-tok-basics .ss-intro').getBoundingClientRect().top, pane: document.getElementById('site-styles-panel-tok-basics').getBoundingClientRect().top })"
    );
    expect(card.card).toBeGreaterThanOrEqual(card.pane);
    // Back from a section opened from elsewhere leads to its row.
    await page.locator('#site-styles-back-tok-basics').click();
    expect(await activeId()).toBe('site-styles-row-tok-basics');
  });

  it('open a section asked for from elsewhere in place of another, at its back button when nothing in it is named (#6719)', async () => {
    await page.evaluate(`window.mount(${JSON.stringify(createStarterState('business', 'Test Studio', false))}, ${PANEL_DEFAULTS.right})`);
    await page.locator('#site-styles-row-tok-layout').click();
    // Unused styles' way to one of the site's own styles: Yours, straight from Layout.
    await page.evaluate("window.dispatchEvent(new CustomEvent('inspector-open-section', { detail: { id: 'tok-custom', scroll: true } }))");
    await expect.poll(activeId).toBe('site-styles-back-tok-custom');
    expect(await shownSections()).toEqual(['Yours']);
    // A control that isn't there: the section still opens, with focus on its way back.
    await land('tok-color', '[data-token-id="color.none"] input.ss-hex');
    await expect.poll(activeId).toBe('site-styles-back-tok-color');
    expect(await shownSections()).toEqual(['Colors']);
    // Opened without being brought into view (scroll: false): shown, and focus left where it was, outside the panel.
    await page.evaluate('document.activeElement.blur()');
    await page.evaluate("window.dispatchEvent(new CustomEvent('inspector-open-section', { detail: { id: 'tok-motion', scroll: false } }))");
    await frames();
    expect(await shownSections()).toEqual(['Motion']);
    expect(await page.evaluate<string>('document.activeElement?.tagName')).toBe('BODY');
  });

  it('still bring a control out of view into sight, below the section’s head (#5217)', async () => {
    await page.evaluate(`window.mount(${JSON.stringify(createStarterState('business', 'Test Studio', false))}, ${PANEL_DEFAULTS.right})`);
    await page.locator('#site-styles-row-tok-color').click();
    const rows = page.locator('#site-styles-panel-tok-color [data-token-id]:has([data-color-pick])');
    await expect.poll(() => rows.count()).toBeGreaterThan(5);
    // The last colour starts below the pane's fold.
    const focus = `[data-token-id="${await rows.last().getAttribute('data-token-id')}"] [data-color-pick]`;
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
    await page.locator('#site-styles-row-tok-color').click();
    const rows = page.locator('#site-styles-panel-tok-color [data-token-id]:has([data-color-pick])');
    await expect.poll(() => rows.count()).toBeGreaterThan(5);
    const ids = await rows.evaluateAll((els) => els.map((e) => (e as unknown as { dataset: { tokenId: string } }).dataset.tokenId));
    const at = (id: string) => `[data-token-id="${id}"] [data-color-pick]`;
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
