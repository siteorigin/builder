/**
 * Typing into a text field of a placed code section (a theme's Split hero) tells the canvas what to show before it is
 * saved (#2146): leaving the field ends it, and Escape cancels it. The real Inspector and store run in a real browser.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ElementRef, InstanceNode } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://inspector-typed-text.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  // As the editor does before it first renders.
  'window.packs = (list) => registerPacks(list);',
  'window.typed = () => useStore.getState().typedText;',
  "const root = createRoot(document.getElementById('root'));",
  'window.show = (state, patch) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', state }, pageId: state.site.homePageId, selection: null, leftTab: 'posts', postView: 'write', mode: 'edit', post: null, postPreviewAt: null, seoSubject: null, ...patch }));",
  "  flushSync(() => root.render(h('div', { id: 'dock-panel-inspect' }, h(Inspector))));",
  '};'
].join('\n');

/** The preload bridge: every call answers nothing. */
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
        name: 'inspector-typed-text',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The Inspector did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('text typed for a code section (#2146)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Test Studio', false);
  const home = state.site.homePageId;
  const hero = state.pages[home].rootIds.find(
    (id) => state.components[(state.pages[home].nodes[id] as InstanceNode).definitionId]?.componentId === 'hero.split'
  )!;
  const selection: ElementRef = { owner: { kind: 'page', id: home }, instancePath: [], nodeId: hero };

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 800, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><button id="away">Away</button><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate((list) => (globalThis as unknown as { packs: (l: unknown) => void }).packs(list), listThemes() as unknown);
    await page.evaluate(
      ([s, sel]) => (globalThis as unknown as { show: (a: unknown, b: unknown) => void }).show(s, { leftTab: null, selection: sel }),
      [state, selection] as const
    );
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const typed = () =>
    page.evaluate(() =>
      (globalThis as unknown as { typed: () => { ref: ElementRef; prop: string; text: string | null; cancelled?: boolean } | null }).typed()
    );
  const heading = () => page.locator('#dock-panel-inspect').getByRole('textbox', { name: 'Heading', exact: true });

  it('names the placement, the property and the words as they are typed, and ends it as the field is left', async () => {
    await heading().fill('Rooms planned around you');
    expect(await typed()).toMatchObject({ ref: selection, prop: 'heading', text: 'Rooms planned around you' });
    await page.locator('#away').click();
    expect(await typed()).toMatchObject({ prop: 'heading', text: null, cancelled: false });
  });

  it('cancels it on Escape', async () => {
    await heading().fill('Never mind');
    await heading().press('Escape');
    expect(await typed()).toMatchObject({ prop: 'heading', text: null, cancelled: true });
  });

  it('cancels, on Escape, text already left whose save has not landed', async () => {
    await heading().fill('Refused words');
    await page.locator('#away').click();
    await heading().focus();
    await heading().press('Escape');
    expect(await typed()).toMatchObject({ text: null, cancelled: true });
  });

  it('keeps what is being typed when a save of the same field lands meanwhile', async () => {
    await heading().fill('Second revision');
    const saved = structuredClone(state);
    (saved.pages[home].nodes[hero] as InstanceNode).props.heading = 'First revision';
    await page.evaluate(
      ([s, sel]) => (globalThis as unknown as { show: (a: unknown, b: unknown) => void }).show(s, { leftTab: null, selection: sel }),
      [saved, selection] as const
    );
    expect(await heading().inputValue()).toBe('Second revision');
    expect(await typed()).toMatchObject({ prop: 'heading', text: 'Second revision' });
  });

  it('follows a multiline field too', async () => {
    await page.locator('#dock-panel-inspect').getByRole('textbox', { name: 'Supporting text', exact: true }).fill('Two lines of lead');
    expect(await typed()).toMatchObject({ prop: 'lead', text: 'Two lines of lead' });
  });

  it('ends it when the selection takes the field away', async () => {
    await heading().fill('Half typed');
    await page.evaluate(
      ([s]) => (globalThis as unknown as { show: (a: unknown, b: unknown) => void }).show(s, { leftTab: null, selection: null }),
      [state] as const
    );
    expect(await typed()).toMatchObject({ prop: 'heading', text: null });
  });
});
