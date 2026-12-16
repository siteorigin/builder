/**
 * Site styles' hover-colour notice in a real browser (#2753): a new Brand over a Brand (strong) of another hue is said
 * in Basics, whether Brand (strong) is the theme's or the owner's own, with a matching hover offered once the button
 * reads (#4181).
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
// The panel reaches the page through the bundle alone: imported here too, so a change to it runs this file.
import '../../src/renderer/src/panels/SiteStyles.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://site-hover-note.test';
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
  'let revision = 0;',
  'window.palette = (previewScheme) => flushSync(() => useStore.setState({ previewScheme }));',
  "window.show = (state) => flushSync(() => useStore.setState({ screen: 'editor', snapshot: { state, revision: ++revision, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } }));",
  // Site styles open at Basics, the section these tests are about, as the panel remembers it (#6719).
  "window.mount = (state) => { localStorage.setItem('site-styles:section', 'tok-basics'); window.show(state); flushSync(() => createRoot(document.getElementById('root')).render(h('div', { className: 'panel-body', style: { height: '860px', overflow: 'auto' } }, h(SiteStyles)))); };"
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
        name: 'site-hover-note',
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

const colors = (values: Record<string, unknown>): ProjectState =>
  applyOperations(
    createStarterState('blank', 'Test Studio', false),
    Object.entries(values).map(([id, value]) => ({ type: 'token.set' as const, tokenId: `color.${id}`, value }))
  ).state;

const NAVY = { brand: '#16324f', 'brand-strong': '#0d2238' };
const TEAL = '#164b46';

describe.skipIf(!browserInstalled)('Site styles’ hover-colour notice (#2753)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const packs = JSON.stringify(listThemes()).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 400, height: 900 }, reducedMotion: 'reduce' });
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
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__packs = ${packs};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const call = (fn: 'mount' | 'show', state: ProjectState) => page.evaluate(`window.${fn}(${JSON.stringify(state)})`);
  const note = () => page.locator('.ss-hover-note');
  const link = () => note().getByRole('button', { name: 'Brand (strong)' });
  /** The note's sentence, without the offer beside it. */
  const words = () => note().locator(':scope > span:not(.ss-chip)');

  it('says that a customized Brand (strong) kept another hue, and leads to it', async () => {
    await call('mount', colors(NAVY));
    expect(await note().count()).toBe(0);
    await call('show', colors({ ...NAVY, brand: TEAL }));
    await expect.poll(() => note().isVisible()).toBe(true);
    expect(await words().textContent()).toBe('On hover, buttons turn Brand (strong), a different hue.');
    await link().click();
    // Its picker in Colors opens, at its value (#6742).
    await expect.poll(() => page.evaluate('!!document.activeElement?.matches(".color-pop .color-pop-hex")')).toBe(true);
    expect(await page.locator('[data-token-id="color.brand-strong"] [data-color-pick]').getAttribute('aria-expanded')).toBe('true');
  });

  it('clears once Brand (strong) matches the new hue or follows another colour', async () => {
    await call('mount', colors({ ...NAVY, brand: TEAL }));
    await expect.poll(() => note().count()).toBe(1);
    await call('show', colors({ brand: TEAL, 'brand-strong': '#0e332f' }));
    expect(await note().count()).toBe(0);
    await call('show', colors({ brand: TEAL, 'brand-strong': { token: 'color.brand' } }));
    expect(await note().count()).toBe(0);
  });

  it('says nothing for a new shade close in hue to Brand (strong)', async () => {
    await call('mount', colors({ ...NAVY, brand: '#1d4470' }));
    expect(await link().count()).toBe(0);
    expect(await note().count()).toBe(0);
  });

  it('reads a colour the browser has to work out, and leaves a followed Brand (strong) to what it follows', async () => {
    // Mostly teal, written after navy: neither literal alone gives the answer.
    await call('mount', colors({ ...NAVY, brand: 'color-mix(in srgb, #16324f 5%, #164b46)' }));
    await expect.poll(() => note().count()).toBe(1);
    await call('show', colors(NAVY));
    expect(await note().count()).toBe(0);
    await call('show', colors({ ...NAVY, accent: TEAL, brand: 'color-mix(in srgb, var(--so-color-accent) 100%, #16324f)' }));
    await expect.poll(() => note().count()).toBe(1);
    await call('show', colors({ brand: TEAL, accent: NAVY.brand, 'brand-strong': { token: 'color.accent' } }));
    expect(await note().count()).toBe(0);
  });

  it('says nothing while Brand is the theme’s own, or while the dark colors are shown', async () => {
    await call('mount', colors({ 'brand-strong': '#0d2238' }));
    expect(await note().count()).toBe(0);
    const dual = applyOperations(colors({ ...NAVY, brand: TEAL }), [{ type: 'token.setColorScheme', mode: 'system' }]).state;
    await call('show', dual);
    await expect.poll(() => note().count()).toBe(1);
    await page.evaluate("window.palette('dark')");
    await expect.poll(() => note().count()).toBe(0);
  });

  it('says nothing for a shade close to the theme’s own Brand (strong)', async () => {
    await call('mount', colors({ brand: '#24685a' }));
    expect(await note().count()).toBe(0);
  });

  const match = () => note().getByRole('button', { name: /Match hover to brand/ });

  it('offers a matching hover once the button reads, though links still want a darker brand (#4181)', async () => {
    // Links on the beige alternate sections fail, so a darker brand is still on offer; the button itself reads.
    await call('mount', colors({ brand: '#8f1d3f', 'surface-alt': '#c0b498' }));
    await expect.poll(() => note().count()).toBe(1);
    await expect.poll(() => page.getByRole('button', { name: /Darken brand color/ }).count()).toBe(1);
    expect(await match().textContent()).toContain('#690027');
  });

  it('holds the match back while the button is unreadable, and offers it once its text is changed instead', async () => {
    await call('mount', colors({ brand: '#E07A5F' }));
    await expect.poll(() => note().count()).toBe(1);
    expect(await match().count()).toBe(0);
    // Navy text keeps the terracotta: the green hover now fails under it, and the match makes it read.
    await call('show', colors({ brand: '#E07A5F', 'on-brand': '#1B2A41' }));
    await expect.poll(() => match().count()).toBe(1);
  });

  it('offers no hover that the text on it could not be read on', async () => {
    // The text follows Brand (strong), so any hover moves it too and never reads.
    await call('mount', colors({ brand: '#cf4242', 'brand-strong': '#edffff', 'on-brand': { token: 'color.brand-strong' } }));
    await expect.poll(() => note().count()).toBe(1);
    expect(await match().count()).toBe(0);
  });

  it('offers no hover whose text cannot be measured on it', async () => {
    // The text is worked out from Brand (strong), so neither state can be checked, and a match could put it at 1:1.
    await call('mount', colors({ brand: '#8f1d3f', 'on-brand': 'color-mix(in srgb, var(--so-color-brand-strong) 100%, #ffffff)' }));
    await expect.poll(() => note().count()).toBe(1);
    expect(await match().count()).toBe(0);
  });

  it('still names the theme’s Brand (strong) when it was never changed', async () => {
    await call('mount', colors({ brand: '#8f1d3f' }));
    await expect.poll(() => words().textContent()).toBe('On hover, buttons turn the theme’s Brand (strong), a different hue.');
  });
});
