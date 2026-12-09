/**
 * Site styles in Style values, in a real browser (#4530): a connect button beside each value that takes them opens a
 * searchable picker of only those it takes, each with its swatch or specimen and the value it writes; a link set here
 * shows as a chip that a press swaps and Backspace removes; and a style put into a length's text goes in at the caret,
 * drawn as a chip, never as its raw variable. The editor's bridge is faked.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://style-token-picker.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { StyleControls } from ${renderer('panels/StyleControls')};`,
  `import { CustomTokens } from ${renderer('panels/CustomTokens')};`,
  `import { useStore } from ${renderer('store')};`,
  "import { registerPacks } from '@catalogue/index';",
  'registerPacks([window.__theme]);',
  'const state = window.__project;',
  "useStore.setState({ snapshot: { workspaceKey: 'opening-1', revision: 1, state } });",
  'window.sets = [];',
  'function Host() {',
  '  const [styles, setStyles] = useState({});',
  '  const onSet = (prop, value) => {',
  '    window.sets.push([prop, value]);',
  '    setStyles((s) => { const base = { ...(s.base ?? {}) }; if (value === null) delete base[prop]; else base[prop] = value; return { base }; });',
  '  };',
  // A change from somewhere else (an undo, the AI): not one the panel sent.
  '  window.change = (prop, value) => setStyles((s) => ({ base: { ...(s.base ?? {}), [prop]: value } }));',
  "  if (window.__view === 'custom') return h(CustomTokens, { state, onEditText: () => {} });",
  "  return h(StyleControls, { styles, inherited: window.__inherited, allowed: ['minHeight', 'paddingBlock', 'fontSize', 'background'], tokens: window.__theme.tokens, onSet });",
  '}',
  "createRoot(document.getElementById('root')).render(h(Host));"
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.calls = [];
  let held = null;
  window.hold = () => { let r; held = new Promise((x) => (r = x)); window.release = r; };
  const project = {
    addLibraryFont: async (ref, opening) => {
      window.calls.push([ref, opening]);
      if (held) await held;
      return { ok: true, family: 'Library ' + ref.id, stack: "'Library " + ref.id + "', system-ui, sans-serif", assetIds: ['a_lib'] };
    },
    fontLibraryPreview: async () => ({ ok: false, message: 'offline' })
  };
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? new Proxy(project, { get: (t, k) => (k in t ? t[k] : any('project.' + String(k))) }) : any(String(key))) });
  // Escape the editor itself would read, as leaving the selection.
  window.escapes = 0;
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.escapes++; });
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
        name: 'style-token-picker',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('StyleControls did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('Site styles in Style values (#4530)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Tokens', false);
  const project = JSON.stringify(state).replace(/</g, '\\u003c');
  const catalogue = findTheme(state.site.themeId)!;
  const theme = JSON.stringify(catalogue).replace(/</g, '\\u003c');
  // The picker never offers a theme's secondary button edge width as a spacing size (menuTokens).
  const spacing = catalogue.tokens.filter((t) => t.group === 'space' && t.id !== 'space.button-secondary-edge');
  const texts = catalogue.tokens.filter((t) => t.group === 'text');
  const colors = catalogue.tokens.filter((t) => t.group === 'color');
  const varOf = (id: string) => `--so-${id.replace(/[^a-zA-Z0-9]+/g, '-')}`;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__theme = ${theme}; window.__project = ${project}; window.__view = "styles";</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  const sets = () => page.evaluate<[string, unknown][]>('window.sets');
  const picker = (label: string) => page.getByRole('dialog', { name: `${label}: site styles` });
  const connect = (label: string) => page.getByRole('button', { name: `${label}: use a site style` });

  it('links Min height to a spacing size found by searching, shows it as a chip, swaps it from the chip and removes it with Backspace', async () => {
    expect(spacing.length).toBeGreaterThan(2);
    const [first, , third] = spacing;
    await connect('Min height').click();
    const dialog = picker('Min height');
    // Only the spacing sizes, each with the value it writes; the search has the keys.
    const options = dialog.getByRole('option');
    expect(await options.count()).toBe(spacing.length);
    expect(await options.first().textContent()).toContain(String(first.value));
    expect(await page.evaluate<string | null>("document.activeElement?.getAttribute('role')")).toBe('combobox');
    await page.keyboard.type(third.label);
    expect(await options.count()).toBeLessThan(spacing.length);
    // The keys choose: down to the style, then Enter.
    const found = await Promise.all((await options.all()).map((o) => o.getAttribute('data-token')));
    expect(found).toContain(third.id);
    for (let i = 0; i < found.indexOf(third.id); i++) await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect.poll(() => sets()).toEqual([['minHeight', { token: third.id }]]);
    expect(await dialog.count()).toBe(0);
    // The link is a chip of its name, with focus on it, and never the raw variable.
    const chip = page.locator('.style-token-chip');
    await expect.poll(() => chip.count()).toBe(1);
    expect(await chip.textContent()).toContain(third.label);
    await expect.poll(() => page.evaluate<boolean>("!!document.activeElement?.classList.contains('style-token-chip')")).toBe(true);
    expect(await page.locator('.style-controls').textContent()).not.toContain('var(');
    // A press on the chip opens the picker at its style, checked; another choice takes its place.
    await chip.click();
    expect(await picker('Min height').locator(`[data-token="${third.id}"]`).getAttribute('aria-selected')).toBe('true');
    await picker('Min height').locator(`[data-token="${first.id}"]`).click();
    await expect
      .poll(() => sets())
      .toEqual([
        ['minHeight', { token: third.id }],
        ['minHeight', { token: first.id }]
      ]);
    // Backspace on the chip removes the link, and the typed field comes back.
    await chip.focus();
    await page.keyboard.press('Backspace');
    await expect.poll(() => sets()).toHaveLength(3);
    expect((await sets())[2]).toEqual(['minHeight', null]);
    await page.getByRole('textbox', { name: 'Min height', exact: true }).waitFor();
    expect(await chip.count()).toBe(0);
  });

  it('closes the picker on Escape with nothing saved and focus back on its button', async () => {
    await connect('Min height').click();
    await picker('Min height').waitFor();
    await page.keyboard.press('Escape');
    expect(await picker('Min height').count()).toBe(0);
    await expect
      .poll(() => page.evaluate<string | null>("document.activeElement?.getAttribute('aria-label')"))
      .toBe('Min height: use a site style');
    expect(await sets()).toEqual([]);
    // Taken by the picker: the editor never also reads it as leaving the selection.
    expect(await page.evaluate<number>('window.escapes')).toBe(0);
  });

  it('puts a spacing size into a custom length at the caret, keeping the text around it, as a chip that Backspace takes whole', async () => {
    const size = spacing[1];
    await page.getByLabel('Vertical padding', { exact: true }).selectOption({ label: 'Custom value…' });
    const field = page.getByLabel('Vertical padding value');
    await field.fill('calc( + 1rem)');
    // Saved as typed first, so nothing moves under the pointer as the field is left for the button.
    await field.press('Enter');
    await expect.poll(async () => (await sets()).at(-1)).toEqual(['paddingBlock', 'calc( + 1rem)']);
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    await field.focus();
    await field.evaluate((el) => (el as unknown as { setSelectionRange(a: number, b: number): void }).setSelectionRange(5, 5));
    await connect('Vertical padding').click();
    await picker('Vertical padding').locator(`[data-token="${size.id}"]`).click();
    const expr = page.locator('.token-expr');
    await expr.waitFor();
    // Drawn as a chip of its name between the text typed around it, never as the variable.
    expect(await expr.locator('.token-chip').count()).toBe(1);
    expect(await expr.textContent()).toBe(`calc(${size.label} + 1rem)`);
    await expect.poll(() => page.evaluate<boolean>("!!document.activeElement?.closest('.token-expr')")).toBe(true);
    await page.keyboard.press('Enter');
    const saved = `calc(var(${varOf(size.id)}) + 1rem)`;
    await expect.poll(async () => (await sets()).at(-1)).toEqual(['paddingBlock', saved]);
    // A press on the chip offers the spacing sizes in its place, and the choice swaps just that chip.
    const other = spacing[2];
    await expr.locator('.token-chip').click();
    expect(await picker('Vertical padding').getByRole('option').count()).toBe(spacing.length);
    await picker('Vertical padding').locator(`[data-token="${other.id}"]`).click();
    await expect.poll(async () => (await sets()).at(-1)).toEqual(['paddingBlock', `calc(var(${varOf(other.id)}) + 1rem)`]);
    expect(await expr.textContent()).toBe(`calc(${other.label} + 1rem)`);
    // From the keyboard too: Alt+Down beside the chip opens the same choice.
    await page.keyboard.press('Alt+ArrowDown');
    await picker('Vertical padding').locator(`[data-token="${size.id}"]`).click();
    await expect.poll(async () => (await sets()).at(-1)).toEqual(['paddingBlock', saved]);
    // The caret sits after the chip: Backspace takes the chip whole and leaves the rest.
    await page.keyboard.press('Backspace');
    expect(await expr.locator('.token-chip').count()).toBe(0);
    expect(await expr.textContent()).toBe('calc( + 1rem)');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await sets()).at(-1)).toEqual(['paddingBlock', 'calc( + 1rem)']);
  });

  it("sets Size to a text style's size, listed with the size each writes, and shows it as a chip", async () => {
    const style = texts[0];
    await connect('Size').click();
    const dialog = picker('Size');
    expect(await dialog.getByRole('option').count()).toBe(texts.length);
    const size = (style.value as { size: string }).size;
    expect(await dialog.locator(`[data-token="${style.id}"]`).textContent()).toContain(size);
    await dialog.locator(`[data-token="${style.id}"]`).click();
    await expect.poll(() => sets()).toEqual([['fontSize', `var(${varOf(style.id)}-size)`]]);
    const expr = page.locator('.token-expr');
    await expr.waitFor();
    expect(await expr.textContent()).toBe(`${style.label} size`);
    // Pointing at the chip names the style and the value it writes.
    await expr.locator('.token-chip').hover();
    await expect.poll(() => page.locator('.token-chip-tip').textContent()).toBe(`${style.label} size, ${size}`);
  });

  it('links Background to a site color from a picker that shows each swatch', async () => {
    const color = colors[0];
    await connect('Background').click();
    const dialog = picker('Background');
    expect(await dialog.getByRole('option').count()).toBeGreaterThan(0);
    expect(await dialog.locator(`[data-token="${color.id}"] .color-chip`).count()).toBe(1);
    await dialog.locator(`[data-token="${color.id}"]`).click();
    await expect.poll(() => sets()).toEqual([['background', { token: color.id }]]);
    const chip = page.locator('.style-token-chip');
    expect(await chip.locator('.color-chip').count()).toBe(1);
    expect(await chip.textContent()).toContain(color.label);
  });

  it('leaves an untouched chip field to follow a change made elsewhere, and writes nothing back when it is left', async () => {
    const style = texts[0];
    await page.evaluate(`window.change('fontSize', ${JSON.stringify(`calc(var(${varOf(style.id)}-size) + 1rem)`)})`);
    const expr = page.locator('.token-expr');
    await expr.waitFor();
    await expr.locator('.cm-content').click();
    // Focused, untouched: an undo or the AI changes the value under it, and the field shows it.
    await page.evaluate(`window.change('fontSize', ${JSON.stringify(`calc(var(${varOf(style.id)}-size) + 2rem)`)})`);
    await expect.poll(() => expr.textContent()).toBe(`calc(${style.label} size + 2rem)`);
    // Undo has nothing of the author's to take back: it never brings the old value back to be saved over the new one.
    await page.keyboard.press('ControlOrMeta+z');
    expect(await expr.textContent()).toBe(`calc(${style.label} size + 2rem)`);
    await page.mouse.click(5, 5);
    await page.waitForTimeout(50);
    expect(await sets()).toEqual([]);
  });

  it('takes a chip draft away with Cancel, saving nothing', async () => {
    const size = spacing[1];
    await page.getByLabel('Vertical padding', { exact: true }).selectOption({ label: 'Custom value…' });
    const field = page.getByLabel('Vertical padding value');
    // Not yet CSS (its bracket is open), so leaving the field keeps it as a draft rather than saving it.
    await field.fill('calc( + 1rem');
    await field.evaluate((el) => (el as unknown as { setSelectionRange(a: number, b: number): void }).setSelectionRange(5, 5));
    await connect('Vertical padding').click();
    await picker('Vertical padding').locator(`[data-token="${size.id}"]`).click();
    const expr = page.locator('.token-expr');
    await expr.waitFor();
    expect(await expr.textContent()).toBe(`calc(${size.label} + 1rem`);
    expect(await page.getByRole('alert').textContent()).toContain('Not saved.');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.waitForTimeout(50);
    expect(await sets()).toEqual([]);
    expect(await expr.count()).toBe(0);
  });

  it('links the whole value when the connect button is reached from a plain length, never gluing a style after it', async () => {
    const size = spacing[0];
    const field = page.getByRole('textbox', { name: 'Min height', exact: true });
    await field.fill('8px');
    await field.press('Enter');
    await expect.poll(() => sets()).toEqual([['minHeight', '8px']]);
    // The caret is after 8px, outside any math: Tab to the button, and the style is the whole value.
    await field.focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await picker('Min height').locator(`[data-token="${size.id}"]`).click();
    await expect.poll(async () => (await sets()).at(-1)).toEqual(['minHeight', { token: size.id }]);
  });

  it('links the whole value rather than gluing a style onto a number inside math', async () => {
    const size = spacing[0];
    const field = page.getByRole('textbox', { name: 'Min height', exact: true });
    await field.fill('calc(1rem + 2rem)');
    await field.press('Enter');
    await expect.poll(() => sets()).toEqual([['minHeight', 'calc(1rem + 2rem)']]);
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    await field.focus();
    // Right after 1rem: no operand can go there.
    await field.evaluate((el) => (el as unknown as { setSelectionRange(a: number, b: number): void }).setSelectionRange(9, 9));
    await connect('Min height').click();
    await picker('Min height').locator(`[data-token="${size.id}"]`).click();
    await expect.poll(async () => (await sets()).at(-1)).toEqual(['minHeight', { token: size.id }]);
  });

  it('puts a style at the end of an expression still being typed, as its next operand', async () => {
    const size = spacing[1];
    await page.getByLabel('Vertical padding', { exact: true }).selectOption({ label: 'Custom value…' });
    const field = page.getByLabel('Vertical padding value');
    await field.fill('calc(1rem + ');
    await connect('Vertical padding').click();
    await picker('Vertical padding').locator(`[data-token="${size.id}"]`).click();
    const expr = page.locator('.token-expr');
    await expr.waitFor();
    // Not the whole value: the draft goes on, with the style after the plus, still to be closed.
    expect(await expr.textContent()).toBe(`calc(1rem + ${size.label}`);
    expect(await sets()).toEqual([]);
    await page.keyboard.type(')');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await sets()).at(-1)).toEqual(['paddingBlock', `calc(1rem + var(${varOf(size.id)}))`]);
  });

  it('saves a draft left for a chip’s picker when the picker is dismissed elsewhere', async () => {
    const size = spacing[0];
    await page.evaluate(`window.change('minHeight', ${JSON.stringify(`calc(var(${varOf(size.id)}) + 1rem)`)})`);
    const expr = page.locator('.token-expr');
    await expr.waitFor();
    // Edit the number, then open the chip's choice with the draft unsaved.
    await expr.locator('.cm-content').click();
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('2rem');
    await expr.locator('.token-chip').click();
    await picker('Min height').waitFor();
    await page.mouse.click(5, 5);
    await expect.poll(async () => (await sets()).at(-1)).toEqual(['minHeight', `calc(var(${varOf(size.id)}) + 2rem)`]);
    expect(errors).toEqual([]);
  });
});
