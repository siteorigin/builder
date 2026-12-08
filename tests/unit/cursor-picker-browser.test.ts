/**
 * The Cursor style's picker (#4607), in a real browser with the editor's stylesheets: every CSS cursor it offers has a
 * 16px drawing of its own, listed in groups, and a search field narrows the list as the author types, worked from the
 * keyboard and handing focus back to the picker.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CURSORS, CURSOR_GROUPS } from '@shared/styles';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://cursor.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  `import ${renderer('panels/StyleControls.css')};`,
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { CursorPicker } from ${renderer('panels/CursorPicker')};`,
  'window.sets = [];',
  'function Fixture() {',
  '  const [value, setValue] = useState(undefined);',
  '  window.setValue = setValue;',
  '  return h("div", { style: { width: "220px", padding: "40px" } },',
  '    h("button", { id: "before" }, "Before"),',
  '    h(CursorPicker, { label: "Cursor", value, ghost: "Default", state: value === undefined ? " is-inherited" : " is-set", onSet: (v) => { window.sets.push(v); setValue(v === null ? undefined : v); } }),',
  '    h("button", { id: "after" }, "After"));',
  '}',
  'createRoot(document.getElementById("root")).render(h(Fixture));'
].join('\n');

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
        name: 'cursor-picker',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the picker did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

let browser: Browser;
let page: Page;
const errors: string[] = [];

const picker = () => page.getByRole('combobox', { name: /^Cursor/ });
const field = () => page.getByRole('combobox', { name: 'Search cursors for Cursor' });
const list = () => page.getByTestId('style-cursor-list');
const shown = () => list().locator('[role="option"] .option-select-name').allTextContents();
const groupNames = () => list().locator('.option-select-group-name').allTextContents();
const sets = () => page.evaluate(() => (globalThis as never as { sets: unknown[] }).sets);
const focusedName = () => page.evaluate<string>(`document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.id ?? ''`);
const focusedRole = () => page.evaluate<string | null>(`document.activeElement?.getAttribute('role') ?? null`);

describe.skipIf(!browserInstalled)('the cursor picker', () => {
  beforeAll(async () => {
    const [{ script, styles }] = await Promise.all([bundle(), chromium.launch().then((b) => (browser = b))]);
    page = await browser.newPage({ viewport: { width: 800, height: 900 } });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html><head><style>${styles}</style></head><body><div id="root"></div></body></html>`
      })
    );
    await page.goto(SITE);
    await page.addScriptTag({ content: script });
    await picker().waitFor();
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  });
  beforeEach(async () => {
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      const w = globalThis as never as { sets: unknown[]; setValue: (v: unknown) => void };
      w.sets = [];
      w.setValue(undefined);
    });
  });
  afterEach(() => {
    expect(errors).toEqual([]);
  });

  it('lists every cursor in its group, each with a 16px drawing of its own', async () => {
    await picker().click();
    await expect.poll(() => list().isVisible()).toBe(true);
    expect(await groupNames()).toEqual([...CURSOR_GROUPS]);
    expect(await shown()).toEqual(['Default', ...CURSORS.map((c) => c.label)]);
    type Drawn = { getAttribute(name: string): string | null; innerHTML: string; getBoundingClientRect(): { width: number } };
    const glyphs = await list()
      .locator('[role="option"] svg[data-cursor]')
      .evaluateAll((svgs: unknown[]) =>
        (svgs as Drawn[]).map((svg) => ({
          cursor: svg.getAttribute('data-cursor'),
          stroke: svg.getAttribute('stroke'),
          html: svg.innerHTML,
          w: svg.getBoundingClientRect().width
        }))
      );
    // After the Default choice, one per keyword, each drawn differently, at 16px.
    expect(glyphs.slice(1).map((g) => g.cursor)).toEqual(CURSORS.map((c) => c.value));
    expect(new Set(glyphs.slice(1).map((g) => g.html)).size).toBe(CURSORS.length);
    for (const g of glyphs) {
      expect(g.w, g.cursor ?? '').toBe(16);
      expect(g.stroke, g.cursor ?? '').toBe('currentColor');
    }
    // Focus is in the search field as the list opens.
    expect(await focusedName()).toBe('Search cursors for Cursor');
  });

  it('narrows the list as the author types, by name or CSS keyword, and chooses from the keyboard', async () => {
    await picker().focus();
    await page.keyboard.press('Enter');
    await expect.poll(focusedName).toBe('Search cursors for Cursor');
    await page.keyboard.type('resize');
    await expect.poll(groupNames).toEqual(['Resize']);
    expect(await shown()).toEqual(CURSORS.filter((c) => c.group === 'Resize').map((c) => c.label));
    // By the CSS keyword as well as the name.
    await field().fill('nwse');
    await expect.poll(shown).toEqual(['Resize diagonally, falling']);
    await field().fill('hand');
    await expect.poll(shown).toEqual(['Pointing hand']);
    // A new search starts again at its first match, wherever the keys had moved to.
    await page.keyboard.press('ArrowDown');
    await field().fill('zoom');
    await expect.poll(shown).toEqual(['Zoom in', 'Zoom out']);
    expect(await field().getAttribute('aria-activedescendant')).toBe(await list().locator('[role="option"]').nth(0).getAttribute('id'));
    await page.keyboard.press('ArrowDown');
    expect(await field().getAttribute('aria-activedescendant')).toBe(await list().locator('[role="option"]').nth(1).getAttribute('id'));
    await page.keyboard.press('Enter');
    await expect.poll(sets).toEqual(['zoom-out']);
    await expect.poll(() => list().isVisible()).toBe(false);
    // Focus is back on the picker, which shows the choice.
    expect(await focusedRole()).toBe('combobox');
    await expect.poll(() => picker().textContent()).toContain('Zoom out');
  });

  it('says when nothing matches, and Escape changes nothing', async () => {
    await picker().click();
    await field().fill('qqq');
    await expect.poll(shown).toEqual([]);
    expect(await list().getByText('No cursor matches.').isVisible()).toBe(true);
    // Enter with nothing to choose keeps the list open.
    await page.keyboard.press('Enter');
    expect(await list().isVisible()).toBe(true);
    await page.keyboard.press('Escape');
    await expect.poll(() => list().isVisible()).toBe(false);
    expect(await sets()).toEqual([]);
    expect(await focusedRole()).toBe('combobox');
  });

  it('opens on a letter typed on the picker with that letter searched, and takes the change away with the first choice', async () => {
    await picker().focus();
    await page.keyboard.press('g');
    await expect.poll(() => field().inputValue()).toBe('g');
    expect(await shown()).toContain('Grab');
    await page.keyboard.type('rabb');
    await expect.poll(shown).toEqual(['Grabbing']);
    await page.keyboard.press('Enter');
    await expect.poll(sets).toEqual(['grabbing']);
    await picker().click();
    await list().getByRole('option', { name: 'Default' }).click();
    await expect.poll(sets).toEqual(['grabbing', null]);
    expect(await focusedRole()).toBe('combobox');
  });

  it('moves on with Tab, choosing only what the arrow keys reached, never what a search alone found', async () => {
    await picker().click();
    await page.keyboard.type('zoom');
    await expect.poll(shown).toEqual(['Zoom in', 'Zoom out']);
    await page.keyboard.press('Tab');
    await expect.poll(focusedName).toBe('after');
    expect(await list().isVisible()).toBe(false);
    expect(await sets()).toEqual([]);
    // From Default, one step down is Auto, which Shift+Tab takes on its way back.
    await picker().click();
    await expect.poll(focusedName).toBe('Search cursors for Cursor');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Shift+Tab');
    await expect.poll(focusedName).toBe('before');
    expect(await sets()).toEqual(['auto']);
  });

  it('closes when focus leaves it', async () => {
    await picker().click();
    await expect.poll(focusedName).toBe('Search cursors for Cursor');
    await page.locator('#before').click();
    await expect.poll(() => list().isVisible()).toBe(false);
    // A press on nothing that takes focus, too.
    await picker().click();
    await expect.poll(focusedName).toBe('Search cursors for Cursor');
    await page.mouse.click(700, 850);
    await expect.poll(() => list().isVisible()).toBe(false);
  });
});
