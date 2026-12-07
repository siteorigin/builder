/**
 * Layers → Headings in a real browser (#2304): a heading row on one of Foundation's sections (code components) selects
 * the heading itself, for the card it is in, and every click asks the canvas to scroll to it, also when the heading is
 * selected already and has scrolled away. And the outline follows the selection into view (#4176).
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ElementRef, InstanceNode, ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { headingTarget, pageOutline } from '@shared/outline';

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
  "const root = createRoot(document.getElementById('root'));",
  // Each call opens Headings afresh, as switching to its tab does.
  'let opened = 0;',
  "window.reopen = () => flushSync(() => root.render(h('div', { className: 'side-panel-view' }, h(OutlinePanel, { key: ++opened, pageId: state.site.homePageId }))));",
  'window.reopen();',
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

let bundled: Promise<string> | undefined;

/** The outline of the business starter's home page, open in a page of its own. */
async function openPanel(browser: Browser, state: ProjectState): Promise<{ page: Page; errors: string[] }> {
  const script = await (bundled ??= bundle());
  const project = JSON.stringify(state).replace(/</g, '\\u003c');
  const packs = JSON.stringify(listThemes()).replace(/</g, '\\u003c');
  const page = await (await browser.newContext()).newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route(`${SITE}/**`, (route) =>
    new URL(route.request().url()).pathname === '/app.js'
      ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
      : route.fulfill({
          contentType: 'text/html; charset=utf-8',
          // The sidebar's height: the outline is longer than it, and scrolls.
          body: `<!doctype html><meta charset="utf-8"><style>.outline-view{height:200px;overflow:auto}</style><body><button id="canvas">Canvas</button><div id="root"></div><script>${BRIDGE}window.__project = ${project}; window.__packs = ${packs};</script><script src="/app.js"></script>`
        })
  );
  await page.goto(`${SITE}/`);
  await page.locator('.outline-list .outline-row').first().waitFor();
  return { page, errors };
}

describe.skipIf(!browserInstalled)('Layers → Headings on Foundation’s sections (#2304)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let page: Page;
  let errors: string[];
  // The business starter's home page: a hero, then a features grid whose cards each have a Heading 3.
  const state = createStarterState('business', 'Test Studio', false);
  const home = state.site.homePageId;
  const grid = state.pages[home].rootIds.find((id) => {
    const n = state.pages[home].nodes[id];
    return n.kind === 'instance' && state.components[n.definitionId]?.componentId === 'features.grid';
  })!;

  beforeAll(async () => {
    [, browser] = await Promise.all([(bundled ??= bundle()), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    ({ page, errors } = await openPanel(browser, state));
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

describe.skipIf(!browserInstalled)('Layers → Headings follows the selection (#4176)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Test Studio', false);
  const home = state.site.homePageId;
  const owner = { kind: 'page' as const, id: home };
  const own = pageOutline(state, home).rows.filter((r) => r.heading.owner.kind === 'page');
  const last = own.at(-1)!;
  const section: ElementRef = { owner, instancePath: [], nodeId: last.heading.nodeId };
  const first = own.find((r) => r.heading.nodeId === section.nodeId)!;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    ({ page, errors } = await openPanel(browser, state));
  });
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const select = (ref: ElementRef | null) => page.evaluate(`window.store.setState({ selection: ${JSON.stringify(ref)} })`);
  const reopen = () => page.evaluate(`window.reopen()`);
  const scrolled = () => page.evaluate<number>(`document.querySelector('.outline-view').scrollTop`);
  const inView = () =>
    page.evaluate<boolean>(`(() => {
      const view = document.querySelector('.outline-view').getBoundingClientRect();
      const row = document.querySelector('.outline-row[aria-current]').getBoundingClientRect();
      return row.top >= view.top - 1 && row.bottom <= view.bottom + 1;
    })()`);
  const current = () =>
    page.evaluate<[string, string, number] | null>(`(() => {
      const row = document.querySelector('.outline-row[aria-current]');
      return row && [row.dataset.heading, row.getAttribute('aria-current'), row.tabIndex];
    })()`);

  it('opens at the selected heading, at the selected section’s first heading, or at the top', async () => {
    expect(await current()).toBeNull();
    expect(await scrolled()).toBe(0);

    await select(headingTarget(state, last.heading));
    await reopen();
    await expect.poll(current).toEqual([last.key, 'true', 0]);
    expect(await scrolled()).toBeGreaterThan(0);
    expect(await inView()).toBe(true);

    await select(section);
    await reopen();
    await expect.poll(current).toEqual([first.key, 'location', 0]);
    expect(await inView()).toBe(true);
    expect(await page.locator('.outline-row[aria-current]').getAttribute('aria-label')).toContain('First heading in the selection');
    expect(await page.locator('.outline-row[aria-current] .outline-here').textContent()).toBe('In selection');
    expect(await page.locator('.outline-row[tabindex="0"]').count()).toBe(1);
    // Marked, not selected.
    expect(await page.evaluate(`window.store.getState().selection`)).toEqual(section);
  });

  it('follows a selection made on the canvas without taking focus', async () => {
    await page.locator('#canvas').focus();
    await select(section);
    await expect.poll(current).toEqual([first.key, 'location', 0]);
    await expect.poll(inView).toBe(true);
    expect(await scrolled()).toBeGreaterThan(0);
    expect(await page.evaluate(`document.activeElement.id`)).toBe('canvas');
  });
});
