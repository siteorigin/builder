/**
 * A page's Address field (#3096), in a real browser: the field the Inspector and the SEO view share. An address it
 * can't take stays, kept for the page while the field shows elsewhere, and offers a one-click way back to the saved
 * address, which settles the unsaved mark too. A child page's new last part, typed without a slash, stays inside its
 * parent rather than moving the page to the top level.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import type { ProjectState } from '@shared/types';
// Imported only so a change to the field reaches this test through the import graph; the field itself is bundled below.
import '../../src/renderer/src/components/PageAddressField';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://page-address.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PageAddressField } from ${renderer('components/PageAddressField')};`,
  `import { useStore } from ${renderer('store')};`,
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } }));",
  'window.__updates = [];',
  'let setShown;',
  'function App() {',
  '  const [shown, set] = useState(true);',
  '  setShown = set;',
  '  const s = useStore((x) => x.snapshot.state);',
  '  const page = s.pages[window.__pageId];',
  "  return shown ? h('div', { style: { width: '360px' } }, h(PageAddressField, { page, state: s, id: 'address', upd: (patch) => window.__updates.push(patch) })) : null;",
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(App)));",
  // The field goes away (another view is in front) and comes back.
  'window.__show = (on) => flushSync(() => setShown(on));',
  'window.__drafting = () => useStore.getState().drafting;'
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = () => new Proxy(function () {}, { get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any()), apply: () => any() });
  window.builder = any();
`;

async function bundle(): Promise<{ script: string; styles: string }> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [{ name: 'page-address', enforce: 'pre', resolveId: (id) => (id === '\0entry' ? id : null), load: (id) => (id === '\0entry' ? ENTRY : null) }],
    build: { write: false, minify: false, cssCodeSplit: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the Address field did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

/** A site with Services at /services/ and Garden care inside it. */
function site(): ProjectState {
  const start = createStarterState('blank', 'Gardens', false);
  return applyOperations(start, [
    { type: 'page.create', pageId: 'pg_services', title: 'Services', route: '/services/' },
    { type: 'page.create', pageId: 'pg_garden', title: 'Garden care', route: '/services/garden-care/' },
    { type: 'page.create', pageId: 'pg_trees', title: 'Tree surgery', route: '/services/tree-surgery/' },
    { type: 'page.create', pageId: 'pg_about', title: 'About', route: '/about/' }
  ]).state;
}

describe.skipIf(!browserInstalled)('Page Address field (#3096)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;

  beforeAll(async () => {
    built = await bundle();
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });
  afterEach(async () => {
    await page?.close();
  });

  async function open(pageId: string): Promise<Page> {
    page = await browser.newPage();
    await page.route(`${SITE}/`, (route) => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head><style>${built.styles}</style></head><body><div id="root"></div></body></html>` }));
    await page.goto(`${SITE}/`);
    await page.evaluate(([project, id]) => Object.assign(window, { __project: project, __pageId: id }), [site(), pageId] as const);
    await page.addScriptTag({ content: BRIDGE });
    await page.addScriptTag({ content: built.script });
    return page;
  }

  const updates = () => page.evaluate(() => (window as unknown as { __updates: unknown[] }).__updates);
  const drafting = () => page.evaluate(() => (window as unknown as { __drafting: () => number }).__drafting());

  it('keeps a child page in its parent when only its last part is typed', async () => {
    await open('pg_garden');
    const field = page.getByLabel('Page address');
    await expect.poll(() => field.inputValue()).toBe('/services/garden-care/');
    await field.fill('lawn-care');
    await field.press('Enter');
    await expect.poll(updates).toEqual([{ route: '/services/lawn-care' }]);
  });

  it('keeps it in its parent for a last part written as the field writes addresses, with a slash at its end', async () => {
    await open('pg_garden');
    const field = page.getByLabel('Page address');
    await expect.poll(() => page.getByText('A name alone stays inside /services/').isVisible()).toBe(true);
    await field.fill('lawn-care/');
    await field.press('Enter');
    await expect.poll(updates).toEqual([{ route: '/services/lawn-care' }]);
  });

  it('checks a last part typed alone where it will go: beside the other pages in its folder', async () => {
    await open('pg_garden');
    const field = page.getByLabel('Page address');
    // Free at the top level, but Tree surgery holds it inside Services.
    await field.fill('tree-surgery');
    await field.press('Enter');
    await expect.poll(() => page.getByRole('button', { name: 'Put back /services/garden-care/' }).isVisible()).toBe(true);
    expect(await updates()).toEqual([]);
  });

  it('takes the typed name of a top-level page as its address, as before', async () => {
    await open('pg_about');
    const field = page.getByLabel('Page address');
    expect(await page.getByText('A name alone stays inside').count()).toBe(0);
    await field.fill('about-us');
    await field.press('Enter');
    await expect.poll(updates).toEqual([{ route: 'about-us' }]);
  });

  it('still moves a child page to the top level when its whole address is typed', async () => {
    await open('pg_garden');
    const field = page.getByLabel('Page address');
    await field.fill('/lawn-care/');
    await field.press('Enter');
    await expect.poll(updates).toEqual([{ route: '/lawn-care/' }]);
  });

  it('offers the saved address back for one it refused, wherever the field shows next', async () => {
    await open('pg_garden');
    const field = page.getByLabel('Page address');
    // Services' own address: the page can't have it.
    await field.fill('/services/');
    await field.press('Enter');
    const back = page.getByRole('button', { name: 'Put back /services/garden-care/' });
    await expect.poll(() => back.isVisible()).toBe(true);
    expect(await updates()).toEqual([]);
    expect(await drafting()).toBe(1);
    // Another view, and back: the refused text and its way back are still there.
    await page.evaluate(() => (window as unknown as { __show: (on: boolean) => void }).__show(false));
    expect(await drafting()).toBe(1);
    await page.evaluate(() => (window as unknown as { __show: (on: boolean) => void }).__show(true));
    await expect.poll(() => field.inputValue()).toBe('/services/');
    await back.click();
    await expect.poll(() => field.inputValue()).toBe('/services/garden-care/');
    await expect.poll(() => back.count()).toBe(0);
    await expect.poll(drafting).toBe(0);
    expect(await updates()).toEqual([]);
    // Nothing is kept for the page any more: shown again, the field holds the saved address.
    await page.evaluate(() => (window as unknown as { __show: (on: boolean) => void }).__show(false));
    await page.evaluate(() => (window as unknown as { __show: (on: boolean) => void }).__show(true));
    await expect.poll(() => field.inputValue()).toBe('/services/garden-care/');
    expect(await drafting()).toBe(0);
  });

  it('puts the saved address back while the field is still being typed in, sending nothing', async () => {
    await open('pg_garden');
    const field = page.getByLabel('Page address');
    await field.fill('/services/');
    await field.press('Enter');
    const back = page.getByRole('button', { name: 'Put back /services/garden-care/' });
    await expect.poll(() => back.isVisible()).toBe(true);
    // Back in the field, still refused text: the button is pressed with the caret in it.
    await field.focus();
    await field.press('End');
    await back.click();
    await expect.poll(() => field.inputValue()).toBe('/services/garden-care/');
    await expect.poll(drafting).toBe(0);
    await expect.poll(() => back.count()).toBe(0);
    await page.waitForTimeout(500);
    expect(await updates()).toEqual([]);
  });
});
