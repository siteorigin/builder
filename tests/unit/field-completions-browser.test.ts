/**
 * The site's Custom CSS completes as it is typed (#4629), in a real browser: the site's variables inside var(), with a
 * swatch for a colour and the value it comes to, and the classes the field's own CSS names before the theme's. Arrows
 * pick, Enter puts the name in place as typing would, and Escape puts the list away without discarding the field.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://field-completions.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
/** The starter's theme, which the page registers as the app's catalogue does. */
const THEME = JSON.stringify(findTheme(createStarterState('business', 'Completions', false).site.themeId)).replace(/</g, '\\u003c');

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SiteCodeFields } from ${src('renderer/src/panels/SiteCode')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { createStarterState } from ${src('catalogue/starters')};`,
  `import { applyOperations } from ${src('pipeline/apply')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  'registerPacks([window.__theme]);',
  'window.patches = [];',
  'window.so = {',
  '  mount: (globalCss) => {',
  "    let state = createStarterState('business', 'Completions', false);",
  "    state = applyOperations(state, [{ type: 'token.create', group: 'color', label: 'Sky', value: '#00aaff' }]).state;",
  '    state = { ...state, site: { ...state.site, globalCss } };',
  "    useStore.setState({ snapshot: { state, workspaceKey: 'w1' } });",
  "    window.sky = '--so-' + state.tokens.custom[0].id.replace(/[^a-zA-Z0-9]+/g, '-');",
  "    const root = createRoot(document.getElementById('root'));",
  '    const onChange = (patch) => void window.patches.push(patch);',
  '    flushSync(() => root.render(h(SiteCodeFields, { site: state.site, developer: true, onChange })));',
  '  }',
  '};'
].join('\n');

/** Every call to main answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'on' ? () => {} : Promise.resolve(undefined))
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
        name: 'field-completions',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The Custom code section did not bundle');
  // The field's own layout, so the list sits where it is drawn.
  return { script: chunk.code, styles: readFileSync(resolve('src/renderer/src/styles/primitives.css'), 'utf8') };
}

describe.skipIf(!browserInstalled)('completions in the site’s Custom CSS (#4629)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let bundled: { script: string; styles: string };
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [bundled, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 600, height: 800 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: bundled.script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${bundled.styles}</style><body><div id="root"></div><script>${BRIDGE}window.__theme = ${THEME};</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const mount = (css: string) => page.evaluate((c) => (globalThis as unknown as { so: { mount(c: string): void } }).so.mount(c), css);
  const field = () => page.locator('#site-global-css');
  const list = () => page.getByRole('listbox', { name: 'Suggestions' });
  const options = () => list().getByRole('option');

  it('lists the site’s variables inside var(), with a swatch and the value each comes to, and puts the one picked in place', async () => {
    await mount('');
    const sky = await page.evaluate<string>('window.sky');
    await field().click();
    await page.keyboard.type('.hero { color: var(--so-color-cu');
    await expect.poll(() => options().count()).toBeGreaterThan(0);
    const entry = options().filter({ hasText: sky });
    expect(await entry.locator('.field-completions-detail').textContent()).toBe('#00aaff');
    expect(await entry.locator('.field-completions-swatch').count()).toBe(1);
    // The field says which list it controls and which entry is picked.
    expect(await field().getAttribute('aria-controls')).toBe(await list().getAttribute('id'));
    expect(await field().getAttribute('aria-activedescendant')).toBe(await options().first().getAttribute('id'));
    // Arrow to it, and Enter puts it in place of what was typed, with the rest of the line as it was.
    const at = (await options().allTextContents()).findIndex((t) => t.startsWith(sky));
    for (let i = 0; i < at; i++) await page.keyboard.press('ArrowDown');
    expect(await options().nth(at).getAttribute('aria-selected')).toBe('true');
    await page.keyboard.press('Enter');
    expect(await field().inputValue()).toBe(`.hero { color: var(${sky}`);
    expect(await list().count()).toBe(0);
    // Undo takes the pick back, as it would typing.
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    expect(await field().inputValue()).toBe('.hero { color: var(--so-color-cu');
  });

  it('lists the field’s own classes before the theme’s in a selector, and Escape puts the list away and keeps the text', async () => {
    await mount('');
    await field().click();
    await page.keyboard.type('.promo-band { margin: 0 }\n.');
    await expect.poll(() => options().count()).toBeGreaterThan(1);
    const labels = (await options().locator('.field-completions-label').allTextContents()) as string[];
    expect(labels[0]).toBe('promo-band');
    expect(labels.some((l) => l.startsWith('so-'))).toBe(true);
    await page.keyboard.press('Escape');
    expect(await list().count()).toBe(0);
    // The field's own Escape (discarding the draft) waits for the next press.
    expect(await field().inputValue()).toBe('.promo-band { margin: 0 }\n.');
    expect(await page.evaluate<string | undefined>('document.activeElement?.id')).toBe('site-global-css');
    // Ctrl+Space asks again; Tab takes the one picked.
    await page.keyboard.press('Control+Space');
    await expect.poll(() => options().count()).toBeGreaterThan(1);
    await page.keyboard.press('Tab');
    expect(await field().inputValue()).toBe('.promo-band { margin: 0 }\n.promo-band');
  });

  it('follows the field’s own variables through the site’s, says where each is from, and a held Escape keeps the draft', async () => {
    await mount('');
    const sky = await page.evaluate<string>('window.sky');
    await field().click();
    await page.keyboard.type(`:root { --base: var(${sky}); --brand: var(--base); }\n.a { color: var(--bra`);
    const brand = options().filter({ has: page.locator('.field-completions-label', { hasText: /^--brand$/ }) });
    await brand.waitFor();
    expect(await brand.locator('.field-completions-detail').textContent()).toBe('#00aaff');
    expect(await brand.locator('.field-completions-source').textContent()).toBe('Custom CSS');
    expect(await brand.locator('.field-completions-swatch').count()).toBe(1);
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('so-color-cu');
    const token = options().filter({ hasText: sky });
    await token.waitFor();
    expect(await token.locator('.field-completions-source').textContent()).toBe('Project token');
    // Held down, Escape closes the list once and its repeats never reach the field's discard.
    const typed = await field().inputValue();
    await page.keyboard.down('Escape');
    await page.keyboard.down('Escape');
    await page.keyboard.down('Escape');
    await page.keyboard.up('Escape');
    expect(await list().count()).toBe(0);
    expect(await field().inputValue()).toBe(typed);
    expect(await page.evaluate<string | undefined>('document.activeElement?.id')).toBe('site-global-css');
    // Shift+arrows still select text with the list open.
    await page.keyboard.press('Control+Space');
    await options().first().waitFor();
    await page.keyboard.press('Shift+ArrowLeft');
    expect(
      await page.evaluate<number>(
        `(() => { const el = document.getElementById('site-global-css'); return el.selectionEnd - el.selectionStart; })()`
      )
    ).toBe(1);
    // Shift+Escape puts the list away too, and leaves the draft as typed.
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Control+Space');
    await options().first().waitFor();
    await page.keyboard.press('Shift+Escape');
    expect(await list().count()).toBe(0);
    expect(await field().inputValue()).toBe(typed);
  });

  it('never takes in what was typed after its list was made, when a key comes before the field says it changed', async () => {
    await mount('');
    await field().click();
    await page.keyboard.type(':root { --base: red; --brand: var(--ba');
    await options().first().waitFor();
    // Typed on and Enter pressed in one go, before the browser reports the caret moved.
    await page.evaluate(`(() => {
      const el = document.getElementById('site-global-css');
      document.execCommand('insertText', false, 'se); }');
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    })()`);
    // The list, made again for the text as it is, has nothing there: the field's own Enter starts a line.
    expect(await field().inputValue()).toBe(':root { --base: red; --brand: var(--base); }\n');
    expect(await list().count()).toBe(0);

    // An Escape that comes before the list is made again still only puts it away: the draft is kept.
    await page.keyboard.press('Backspace');
    await page.keyboard.type('\n.b { color: var(--ba');
    await options().first().waitFor();
    const before = await field().inputValue();
    await page.evaluate(`(() => {
      const el = document.getElementById('site-global-css');
      document.execCommand('insertText', false, 'se); }');
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    })()`);
    expect(await field().inputValue()).toBe(`${before}se); }`);
    expect(await page.evaluate<string | undefined>('document.activeElement?.id')).toBe('site-global-css');
  });

  it('puts the list away when the panel around it scrolls, but not when the list scrolls itself', async () => {
    await mount('');
    await field().click();
    await page.keyboard.type('.a { color: var(--');
    await options().first().waitFor();
    // The typing's own selection events, which can ask for the list again, have all been heard.
    await page.evaluate(`new Promise((done) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(done)), 50))`);
    await page.evaluate(`document.querySelector('.field-completions').dispatchEvent(new Event('scroll'))`);
    expect(await list().count()).toBe(1);
    await page.evaluate(`document.dispatchEvent(new Event('scroll'))`);
    await list().waitFor({ state: 'detached' });
    // Enter now starts a line, as the field's own Enter does, and picks nothing.
    await page.keyboard.press('Enter');
    expect(await field().inputValue()).toBe('.a { color: var(--\n');
  });

  it('opens nowhere a name is not being written: an ordinary property, a value, a number', async () => {
    await mount('');
    await field().click();
    await page.keyboard.type('.a { color: red; margin: 0.5em; }');
    expect(await list().count()).toBe(0);
  });
});
