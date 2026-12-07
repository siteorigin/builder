/**
 * Layers → Headings in a real browser (#2304): a heading row on one of Foundation's sections (code components) selects
 * the heading itself, for the card it is in, and every click asks the canvas to scroll to it, also when the heading is
 * selected already and has scrolled away.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ElementRef, InstanceNode } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://outline-panel.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { OutlinePanel } from ${renderer('panels/OutlinePanel')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  // Foundation's release, registered as the app registers it at startup: its sections' headings are read through it.
  'registerPacks(window.__packs);',
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', leftTab: 'layers', pageId: state.site.homePageId, snapshot: { state, revision: 1, workspaceKey: 'w1' }, selection: null }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', { className: 'side-panel-view' }, h(OutlinePanel, { pageId: state.site.homePageId }))));",
  'window.store = useStore;'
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
        name: 'outline-panel',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The outline did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('Layers → Headings on Foundation’s sections (#2304)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  // The business starter's home page: a hero, then a features grid whose cards each have a Heading 3.
  const state = createStarterState('business', 'Test Studio', false);
  const project = JSON.stringify(state).replace(/</g, '\\u003c');
  const packs = JSON.stringify(listThemes()).replace(/</g, '\\u003c');
  const home = state.site.homePageId;
  const grid = state.pages[home].rootIds.find((id) => {
    const n = state.pages[home].nodes[id];
    return n.kind === 'instance' && state.components[n.definitionId]?.componentId === 'features.grid';
  })!;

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
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project}; window.__packs = ${packs};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('.outline-list .outline-row').first().waitFor();
  });
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const row = (text: string) => page.locator('.outline-list .outline-row', { hasText: text });
  const picked = () =>
    page.evaluate<{ selection: ElementRef | null; showSelection: number }>(
      `(() => { const s = window.store.getState(); return { selection: s.selection, showSelection: s.showSelection }; })()`
    );

  it('selects the section’s heading and each card’s heading, and scrolls to each pick, a repeated one too', async () => {
    const owner = { kind: 'page', id: home };
    const cards = (state.pages[home].nodes[grid] as InstanceNode).props.items as Array<{ id: string; title: string }>;
    const before = (await picked()).showSelection;
    await row('Everything your project').click();
    expect(await picked()).toEqual({
      selection: { owner, instancePath: [grid], nodeId: 'heading', partId: 'heading' },
      showSelection: before + 1
    });
    // The third card's heading: that card's title part, not the section, and scrolled to.
    await row(cards[2].title).click();
    expect(await picked()).toEqual({
      selection: { owner, instancePath: [grid], nodeId: 'cardTitle', partId: 'cardTitle', itemPath: [cards[2].id] },
      showSelection: before + 2
    });
    // Clicked again after the page scrolled away from it: the selection stands, and the canvas is asked again.
    await row(cards[2].title).click();
    expect(await picked()).toMatchObject({ selection: { itemPath: [cards[2].id] }, showSelection: before + 3 });
    // The row marked current is the one picked.
    await expect.poll(() => row(cards[2].title).getAttribute('aria-current')).toBeTruthy();
  });

  it('keeps the AI column showing, aimed at the heading picked, and brings the Inspector forward while the AI is away (#3357)', async () => {
    const cards = (state.pages[home].nodes[grid] as InstanceNode).props.items as Array<{ id: string; title: string }>;
    const right = () =>
      page.evaluate<{ aiOpen: boolean; dockOpen: boolean; rightTab: string; scope: string; nodeId: string | null }>(
        `(() => { const s = window.store.getState(); return { aiOpen: s.aiOpen, dockOpen: s.dockOpen, rightTab: s.rightTab, scope: s.chatContextEnabled.scope, nodeId: s.selection?.nodeId ?? null }; })()`
      );
    // The AI showing over a remembered Site styles, set to the whole page.
    await page.evaluate(
      `window.store.setState({ aiOpen: true, dockOpen: false, rightTab: 'styles', chatContextEnabled: { page: true, scope: 'page' } })`
    );
    await row('Everything your project').click();
    // A new target, not a call for the Inspector: the AI stays, its next message about the heading; the right panel
    // comes back on the Inspector.
    expect(await right()).toEqual({ aiOpen: true, dockOpen: false, rightTab: 'inspect', scope: 'selection', nodeId: 'heading' });
    // With the AI away, the row brings the heading's Inspector forward, as before: a hidden right panel too.
    await page.evaluate(`window.store.setState({ aiOpen: false, dockOpen: false })`);
    await row(cards[2].title).click();
    expect(await right()).toMatchObject({ aiOpen: false, dockOpen: true, rightTab: 'inspect', nodeId: 'cardTitle' });
  });
});
