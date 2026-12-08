/**
 * A font style's fallbacks and the site's font loading in a real browser (#4528): the families after the font, in
 * order, moved by their buttons, by Alt+arrows and by dragging, removed and added, each drawn in itself; and one
 * font-display choice per web font family, with what it means.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import type { AssetRecord } from '@shared/types';
import { FONT_DISPLAY_CHOICES } from '@shared/fonts';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://font-fallbacks.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { FontFallbacks } from ${renderer('panels/FontFallbacks')};`,
  `import { FontLoading } from ${renderer('panels/FontLoading')};`,
  "import { registerPacks } from '@catalogue/index';",
  'registerPacks([window.__theme]);',
  'const state = window.__project;',
  'window.chosen = [];',
  'window.loading = [];',
  'function Host() {',
  '  const [stack, setStack] = useState(window.__stack);',
  '  window.setStack = setStack;',
  "  return h('div', null,",
  // A refused save (window.refuse) answers without changing the stack, as Site styles does when token.set fails.
  "    h(FontFallbacks, { state, stack, label: 'Body', onChange: (next) => { window.chosen.push(next); if (window.refuse) return Promise.resolve(null); setStack(next); return Promise.resolve({}); } }),",
  '    h(FontLoading, { state, onChoose: (family, name, display) => window.loading.push([family, name, display]) }));',
  '}',
  "createRoot(document.getElementById('root')).render(h(Host));"
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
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
        name: 'font-fallbacks',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('FontFallbacks did not bundle');
  return chunk.code;
}

const face = (id: string, family: string): AssetRecord => ({
  id,
  name: family,
  file: `static/assets/${id}-1a2b3c4d.woff2`,
  mime: 'font/woff2',
  bytes: 1000,
  hash: `hash-${id}`,
  kind: 'font',
  createdAt: '2026-01-01T00:00:00.000Z',
  font: { family, weight: '400', style: 'normal' }
});

describe.skipIf(!browserInstalled)("a font style's fallbacks and the site's font loading (#4528)", { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Fonts', false);
  state.assets.assets.brand = face('brand', 'Brand Sans');
  state.assets.assets.kw = face('kw', 'Serif');
  state.tokens.fontDisplay = { 'brand sans': 'optional' };
  const project = JSON.stringify(state).replace(/</g, '\\u003c');
  const theme = JSON.stringify(findTheme(state.site.themeId)).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  const open = async (stack: string, withState?: typeof state) => {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__theme = ${theme}; window.__project = ${withState ? JSON.stringify(withState).replace(/</g, '\\u003c') : project}; window.__stack = ${JSON.stringify(stack)};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('.font-fallbacks > summary').click();
  };
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  const chosen = () => page.evaluate<string[]>('window.chosen');
  const names = () => page.locator('.font-fallback-name').allTextContents();
  const focused = () => page.evaluate<string | null>('document.activeElement?.getAttribute("aria-label") ?? null');

  it('lists the fallbacks after the font in order, each drawn in itself, and moves one with its buttons', async () => {
    await open("'Brand Sans', 'Noto Sans JP', Georgia, serif");
    expect(await page.locator('.font-fallbacks > summary .font-fallbacks-summary').textContent()).toBe('Noto Sans JP, Georgia, Any serif');
    expect(await names()).toEqual(['Noto Sans JP', 'Georgia', 'Any serif']);
    expect(await page.locator('.font-fallback-name').nth(0).getAttribute('style')).toContain('Noto Sans JP');
    expect(await page.locator('.font-fallback-name').nth(2).getAttribute('style')).toBe('font-family: serif;');
    await page.getByRole('button', { name: 'Move Noto Sans JP down' }).click();
    expect(await chosen()).toEqual(["'Brand Sans', Georgia, 'Noto Sans JP', serif"]);
    expect(await names()).toEqual(['Georgia', 'Noto Sans JP', 'Any serif']);
    // Focus follows the family that moved.
    expect(await focused()).toBe('Move Noto Sans JP down');
    // The first can go no higher: its button says so and writes nothing.
    await page.getByRole('button', { name: 'Move Georgia up' }).click({ force: true });
    expect(await chosen()).toHaveLength(1);
  });

  it('moves the focused family with Alt+Up and Alt+Down', async () => {
    await open("'Brand Sans', 'Noto Sans JP', Georgia, serif");
    await page.getByRole('button', { name: 'Any serif, 3 of 3' }).focus();
    await page.keyboard.press('Alt+ArrowUp');
    expect(await chosen()).toEqual(["'Brand Sans', 'Noto Sans JP', serif, Georgia"]);
    expect(await focused()).toBe('Any serif, 2 of 3');
    await page.keyboard.press('Alt+ArrowUp');
    expect((await chosen()).at(-1)).toBe("'Brand Sans', serif, 'Noto Sans JP', Georgia");
    await page.keyboard.press('Alt+ArrowDown');
    expect((await chosen()).at(-1)).toBe("'Brand Sans', 'Noto Sans JP', serif, Georgia");
  });

  it('moves a family by dragging it onto another', async () => {
    await open("'Brand Sans', 'Noto Sans JP', Georgia, serif");
    await page.getByRole('button', { name: 'Any serif, 3 of 3' }).dragTo(page.locator('.font-fallback').nth(0));
    expect(await chosen()).toEqual(["'Brand Sans', serif, 'Noto Sans JP', Georgia"]);
    // Downward: dropped on a row, it goes before it.
    await page.getByRole('button', { name: 'Any serif, 1 of 3' }).dragTo(page.locator('.font-fallback').nth(2));
    expect((await chosen()).at(-1)).toBe("'Brand Sans', 'Noto Sans JP', serif, Georgia");
  });

  it('leaves a file dropped on a row to the window, so it can open a folder dropped there (#4563)', async () => {
    await open("'Brand Sans', 'Noto Sans JP', Georgia, serif");
    const cancelled = await page
      .locator('.font-fallback')
      .nth(0)
      .evaluate((row) => {
        const data = new DataTransfer();
        data.items.add(new File(['x'], 'cafe'));
        const drop = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data });
        row.dispatchEvent(drop);
        return drop.defaultPrevented;
      });
    expect(cancelled).toBe(false);
    expect(await chosen()).toEqual([]);
  });

  it('shows the stack as saved again when a save is refused', async () => {
    await open("'Brand Sans', 'Noto Sans JP', Georgia, serif");
    await page.evaluate('window.refuse = true');
    await page.getByRole('button', { name: 'Move Noto Sans JP down' }).click();
    expect(await chosen()).toEqual(["'Brand Sans', Georgia, 'Noto Sans JP', serif"]);
    await expect.poll(names).toEqual(['Noto Sans JP', 'Georgia', 'Any serif']);
  });

  it("takes a theme font's plain name out with it, and adds a font named like a keyword as the font", async () => {
    const lora = findTheme(state.site.themeId)!.fonts.find((f) => f.name === 'Lora')!;
    await open(`'Brand Sans', '${lora.family}', 'Lora', serif`);
    await page.getByRole('button', { name: `Remove ${lora.family}` }).click();
    expect(await chosen()).toEqual(["'Brand Sans', serif"]);
    await page.getByLabel('Add a fallback to Body').selectOption({ label: 'Serif' });
    expect((await chosen()).at(-1)).toBe("'Brand Sans', serif, 'Serif'");
  });

  it("keeps a project font named like a theme font's plain name when the theme font is taken out", async () => {
    const lora = findTheme(state.site.themeId)!.fonts.find((f) => f.name === 'Lora')!;
    const own = structuredClone(state);
    own.assets.assets.lora = face('lora', 'LORA');
    await open(`'Brand Sans', '${lora.family}', 'Lora', serif`, own);
    await page.getByRole('button', { name: `Remove ${lora.family}` }).click();
    expect(await chosen()).toEqual(["'Brand Sans', 'Lora', serif"]);
  });

  it('removes fallbacks down to the font alone, then adds generic, system and project families', async () => {
    await open("'Brand Sans', Georgia");
    const add = page.getByLabel('Add a fallback to Body');
    // What the stack has already is not offered again.
    const offered = await add.locator('option').allTextContents();
    expect(offered).not.toContain('Georgia');
    expect(offered).not.toContain('Brand Sans');
    expect(offered).toContain('Noto Sans JP');
    await page.getByRole('button', { name: 'Remove Georgia' }).click();
    expect(await chosen()).toEqual(["'Brand Sans'"]);
    expect(await page.locator('.font-fallback').count()).toBe(0);
    expect(await focused()).toBe('Add a fallback to Body');
    await add.selectOption({ label: 'Hiragino Sans' });
    await add.selectOption({ label: 'Any sans-serif (sans-serif)' });
    await add.selectOption({ label: '-apple-system' });
    expect((await chosen()).at(-1)).toBe("'Brand Sans', 'Hiragino Sans', sans-serif, -apple-system");
    expect(await page.locator('.font-fallbacks > summary .font-fallbacks-summary').textContent()).toBe(
      'Hiragino Sans, Any sans-serif, -apple-system'
    );
  });

  it('shows nothing for a stack CSS reads as a whole', async () => {
    page = await (await browser.newContext()).newPage();
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__theme = ${theme}; window.__project = ${project}; window.__stack = "inherit";</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('.font-loading').waitFor();
    expect(await page.locator('.font-fallbacks').count()).toBe(0);
  });

  it('lists every web font family with how it loads and what that means, and says the choice made', async () => {
    await open("'Brand Sans', Georgia");
    await page.locator('.font-loading > summary').click();
    const rows = page.locator('.font-loading-row');
    const themeFonts = findTheme(state.site.themeId)!.fonts;
    expect(await rows.count()).toBe(themeFonts.length + 2);
    expect(await page.locator('.font-loading > summary .font-fallbacks-summary').textContent()).toBe(
      `1 of ${themeFonts.length + 2} fonts load their own way`
    );
    const brand = page.getByLabel('Brand Sans', { exact: true });
    expect(await brand.inputValue()).toBe('optional');
    expect(await page.locator(`#${await brand.getAttribute('aria-describedby')}`).textContent()).toBe(
      FONT_DISPLAY_CHOICES.optional.description
    );
    const inter = themeFonts[0];
    await page.getByLabel(inter.name, { exact: true }).selectOption('block');
    expect(await page.evaluate('window.loading')).toEqual([[inter.family, inter.name, 'block']]);
  });
});
