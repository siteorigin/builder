/**
 * The Style provenance popover (#4605): a row's source indicator opens every rule behind its value in cascade order,
 * the one in effect marked and each other with why it loses; a rule of this element goes to its size with the
 * property's control focused, a design's opens that layer, and the rule being edited and the browser's computed value
 * are facts. The real Style controls, bundled for Chromium.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://style-provenance.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { StyleControls } from ${renderer('panels/StyleControls')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { provideComputedStyle } from ${renderer('lib/computed-style')};`,
  "import { registerPacks } from '@catalogue/index';",
  'registerPacks([window.__theme]);',
  'const state = window.__project;',
  "useStore.setState({ snapshot: { workspaceKey: 'opening-1', revision: 1, state }, viewport: 1280 });",
  'window.store = useStore;',
  'window.opened = [];',
  'window.asked = [];',
  "provideComputedStyle((names) => (window.asked.push(names), Promise.resolve(window.reading ?? { values: { opacity: '0.8' }, revision: null })));",
  'const design = { base: { opacity: 0.5 }, desktop: { opacity: 0.6 } };',
  'function Host() {',
  "  const [styles, setStyles] = useState({ base: { opacity: 0.8 }, phone: { opacity: 0.3 }, 'base:hover': { opacity: 0.9 } });",
  '  const onSet = (prop, value) => setStyles((s) => ({ ...s, base: { ...(s.base ?? {}), [prop]: value } }));',
  "  const allowed = ['opacity', 'paddingBlock'];",
  '  return h(StyleControls, {',
  '    styles, inherited: design, layers: [{ styles: design, strength: 1 }],',
  "    layerInfo: [{ name: 'Component design', open: (to) => window.opened.push(to) }],",
  '    allowed, tokens: window.__theme.tokens, onSet, measured: true, wideColumns: true',
  '  });',
  '}',
  // A fresh paragraph as the Inspector shows it (#5220): its own Text style and nothing else, with no design under it.
  'function TextHost() {',
  "  const styles = { base: { textStyle: { token: 'text.body' } } };",
  "  const allowed = ['textStyle', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'color'];",
  '  return h(StyleControls, { styles, inherited: undefined, allowed, tokens: window.__theme.tokens, onSet: () => {}, measured: true });',
  '}',
  // A design edited everywhere whose Text style is as it was stored, and whose Font it started with a value for: in a
  // long list, Font shows (it can be reset) while the Text style row stays tucked under its group's heading.
  'function TuckedHost() {',
  "  const stored = { base: { textStyle: { token: 'text.body' } } };",
  "  const start = { phone: { fontFamily: 'serif' } };",
  "  const allowed = ['marginBlockStart', 'marginBlockEnd', 'minHeight', 'textStyle', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'textTransform', 'textAlign'];",
  '  return h(StyleControls, { styles: {}, stored, start, designSizesWin: true, allowed, tokens: window.__theme.tokens, onSet: () => {}, measured: true });',
  '}',
  // A code component's button (#6458): nothing set, its look measured on the page (`window.reading`).
  'function FillHost() {',
  '  const [styles, setStyles] = useState(undefined);',
  '  const onSet = (prop, value) => {',
  '    setStyles(value === null ? undefined : { base: { [prop]: value } });',
  '    useStore.setState((s) => ({ snapshot: { ...s.snapshot, revision: s.snapshot.revision + 1 } }));',
  '  };',
  '  window.setFill = (value) => onSet("background", value);',
  "  const allowed = ['color', 'background', 'backgroundImage'];",
  '  return h(StyleControls, { styles, inherited: undefined, allowed, tokens: window.__theme.tokens, onSet, measureDefaults: true });',
  '}',
  "if (location.hash === '#fill') useStore.setState({ selection: { owner: { kind: 'page', id: 'home' }, nodeId: 'hero', partId: 'action', instancePath: [], itemKeyPath: [] } });",
  "createRoot(document.getElementById('root')).render(h(location.hash === '#fill' ? FillHost : location.hash === '#text' ? TextHost : location.hash === '#tucked' ? TuckedHost : Host));"
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.builder = new Proxy({}, { get: (_, key) => any(String(key)) });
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
        name: 'style-provenance',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The Style controls did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('Style provenance popover (#4605)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Provenance', false);
  const projectJson = JSON.stringify(state).replace(/</g, '\\u003c');
  const theme = JSON.stringify(findTheme(state.site.themeId)).replace(/</g, '\\u003c');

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

  const open = async (hash = '') => {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__theme = ${theme}; window.__project = ${projectJson};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/${hash}`);
    await page
      .locator(
        `[data-prop="${hash === '#fill' ? 'background' : hash === '#text' ? 'fontSize' : hash ? 'fontFamily' : 'opacity'}"] .style-control`
      )
      .waitFor();
  };
  /** What a row shows: its text, and its fields' placeholders. */
  const row = (prop: string) =>
    page.evaluate<string>(`(() => {
      const el = document.querySelector('[data-prop="${prop}"]');
      return [el.textContent, ...[...el.querySelectorAll('input')].map((i) => i.placeholder + i.value)].join(' ');
    })()`);
  const trigger = () => page.getByRole('button', { name: 'Where it comes from, Opacity' });
  const menu = () => page.getByRole('menu', { name: 'Provenance of Opacity' });
  /** The popover's rows as they read: headings, then each row's text. */
  const rows = () =>
    page.evaluate<
      string[]
    >(`[...document.querySelectorAll('[role="menu"] .menu-label, [role="menu"] [role="menuitem"], [role="menu"] .menu-info')]
      .map((el) => (el.textContent ?? '').replace(/\\s+/g, ' ').trim())`);
  /** Where the Style section edits now: its size, its state, and the property whose control has focus. */
  const where = () =>
    page.evaluate<{ scope: string; state: string | null; focused: string | null }>(`({
      scope: window.store.getState().styleScope,
      state: window.store.getState().styleState,
      focused: document.activeElement?.closest('.style-control')?.closest('[data-prop]')?.getAttribute('data-prop') ?? null
    })`);

  it('names the fill a button inherits, as the page gives it at rest, through a site change, a local fill and its reset (#6458)', async () => {
    const reading = (color: string, hovered = false) =>
      page.evaluate(
        `window.reading = { values: { color: 'rgb(255, 255, 255)', 'background-color': '${color}', 'background-image': 'none' }, revision: null, hovered: ${hovered} }`
      );
    await open('#fill');
    // Just clicked: the pointer is still on it, so its colour is its hovered one and is not named.
    await reading('rgb(1, 2, 3)', true);
    await expect.poll(() => row('color')).toContain('#ffffff');
    const asked = (await page.evaluate('window.asked.length')) as number;
    await expect.poll(() => page.evaluate('window.asked.length'), { timeout: 10_000 }).toBeGreaterThan(asked + 6);
    expect(await row('background')).toContain('Theme default');
    expect(await row('background')).not.toContain('#010203');
    // The pointer leaves, and nothing else changes.
    await reading('rgb(16, 86, 83)');
    await expect.poll(() => row('background')).toContain('#105653');
    expect(await page.locator('[data-prop="background"] .style-lead.color-chip').count()).toBe(1);
    // It is read once more at most: nothing goes on asking.
    const settled = (await page.evaluate('window.asked.length')) as number;
    await page.waitForTimeout(900);
    expect(await page.evaluate('window.asked.length')).toBe(settled);
    // The site colour changes.
    await reading('rgb(105, 46, 136)');
    await page.evaluate('window.store.setState((s) => ({ snapshot: { ...s.snapshot, revision: s.snapshot.revision + 1 } }))');
    await expect.poll(() => row('background')).toContain('#692e88');
    // A fill of its own takes the row, whose reset says what it brings back.
    await reading('rgb(255, 0, 0)');
    await page.evaluate("window.setFill('#ff0000')");
    await page.getByRole('button', { name: /^Reset Background to theme default \(#692e88 on Desktop\)/ }).waitFor();
    await reading('rgb(105, 46, 136)');
    await page.evaluate('window.setFill(null)');
    await expect.poll(() => row('background')).toContain('#692e88');
  });

  it('lists every rule in cascade order, marks the one in effect, and says why the others lose', async () => {
    await open();
    await trigger().click();
    await menu().waitFor();
    await expect
      .poll(rows)
      .toEqual([
        'This element.',
        'All sizes on hoverApplies only on hover0.9',
        'PhoneApplies only to phone screens0.3',
        'All sizesIn effectBeing edited0.8',
        'Component design.',
        'DesktopOverridden by this element, which is stronger0.6',
        'All sizesOverridden by this element, which is stronger0.5',
        'In the browser.',
        'Computed value, 0.8.'
      ]);
    // The computed value is read for the CSS this property writes.
    expect(await page.evaluate('window.asked')).toEqual([['opacity']]);
    // The rule being edited is a fact: choosing it does nothing and the popover stays.
    const current = page.getByRole('menuitem', { name: /^All sizes, 0\.8, in effect/ });
    await expect.poll(() => current.getAttribute('aria-disabled')).toBe('true');
    await current.click({ force: true });
    await expect.poll(() => menu().isVisible()).toBe(true);
    expect(await where()).toMatchObject({ scope: 'base', state: null });
    // A losing rule's reason is heard with it.
    const lost = page.getByRole('menuitem', { name: /^All sizes, 0\.5/ });
    const describedBy = await lost.getAttribute('aria-describedby');
    expect(await page.locator(`[id="${describedBy}"]`).textContent()).toBe('Overridden by this element, which is stronger');
  });

  it('goes to a state or another size of this element with the property focused', async () => {
    await open();
    // From the keyboard: the first rule is the hover one.
    await trigger().focus();
    await page.keyboard.press('Enter');
    await menu().waitFor();
    await expect.poll(() => page.evaluate('document.activeElement?.textContent?.startsWith("All sizes on hover")')).toBe(true);
    await page.keyboard.press('Enter');
    await expect.poll(() => menu().count()).toBe(0);
    await expect.poll(where).toEqual({ scope: 'base', state: 'hover', focused: 'opacity' });
    // Back at rest, Phone by pointer.
    await page.evaluate('window.store.setState({ styleState: null })');
    await trigger().click();
    await page.getByRole('menuitem', { name: /^Phone, 0\.3/ }).click();
    await expect.poll(where).toEqual({ scope: 'phone', state: null, focused: 'opacity' });
  });

  it('opens a design layer at the rule’s own size, and closes on Escape with focus back on the indicator', async () => {
    await open();
    await trigger().click();
    await page.getByRole('menuitem', { name: /^Desktop, 0\.6/ }).click();
    expect(await page.evaluate('window.opened')).toEqual([{ scope: 'desktop', prop: 'opacity' }]);
    await expect.poll(() => menu().count()).toBe(0);
    await trigger().click();
    await menu().waitFor();
    await page.keyboard.press('Escape');
    await expect.poll(() => menu().count()).toBe(0);
    await expect.poll(() => page.evaluate('document.activeElement?.getAttribute("aria-label")')).toBe('Where it comes from, Opacity');
  });

  it('keeps the untouched parts of a Text style set here on one line, and offers their trace at another size (#5220)', async () => {
    await open('#text');
    const indicators = () =>
      page.evaluate<string[]>(`[...document.querySelectorAll('.style-provenance')].map((b) => b.getAttribute('aria-label') ?? '')`);
    expect(await page.locator('[data-prop="fontFamily"] .style-control').count()).toBe(1);
    expect(await indicators()).toEqual([]);
    // Editing Desktop, the Text style comes from All sizes: each part offers the way there.
    await page.evaluate(`window.store.setState({ styleScope: 'desktop' })`);
    await expect.poll(indicators).toContain('Where it comes from, Text size');
  });

  it('offers the trace of a Text style part whose Text style row is tucked away', async () => {
    await open('#tucked');
    expect(await page.locator('[data-prop="textStyle"] .style-control').count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Where it comes from, Font' }).count()).toBe(1);
  });
});
