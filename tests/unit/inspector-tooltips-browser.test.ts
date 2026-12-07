/**
 * The Inspector's controls name themselves with the app's tooltip (#2968), never a native `title`: an action's name and
 * its shortcut on hover and on keyboard focus, a reason as the state line, and a name cut short by the panel's width in
 * full. The real Inspector, its stylesheets and the store run in a real browser, over a project the engine made.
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
// The Inspector is bundled from a string below, which Vitest's import graph can't see: these let a change to it pick this test.
import '../../src/renderer/src/panels/Inspector.tsx?raw';
import.meta.glob('../../src/renderer/src/panels/inspector/*', { query: '?raw', eager: true });
import '../../src/renderer/src/panels/PropEditors.tsx?raw';
import '../../src/renderer/src/panels/PropSchemaEditor.tsx?raw';
import.meta.glob('../../src/renderer/src/panels/prop-editors/*', { query: '?raw', eager: true });

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://inspector-tooltips.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  // As the editor does before it first renders.
  'window.packs = (list) => registerPacks(list);',
  "const root = createRoot(document.getElementById('root'));",
  'window.show = (state, patch) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', revision: 1, state }, pageId: state.site.homePageId, selection: null, leftTab: 'posts', postView: 'write', mode: 'edit', post: null, postPreviewAt: null, seoSubject: null, ...patch }));",
  // A panel as narrow as the editor's, so a long name is cut short as it is there.
  "  flushSync(() => root.render(h('div', { id: 'dock-panel-inspect', style: { width: '320px' } }, h(Inspector))));",
  '};'
].join('\n');

/** The preload bridge: every call answers nothing; the platform is the test's. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => any('')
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
        name: 'inspector-tooltips',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('The Inspector did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

/**
 * A Call to action placed on Home, and made into a component with a name too long for the panel: more than the
 * heading's three lines hold, with the heading's whole width to itself (nothing beside it while defining).
 */
const LONG_NAME =
  'Seasonal promotion banner for the autumn harvest festival weekend, with the market stalls, the bake-off and the lantern parade';
function project() {
  const s: ProjectState = createStarterState('blank', 'Expo', false);
  const home = { kind: 'page' as const, id: s.site.homePageId };
  let r = applyOperations(s, [{ type: 'node.insert', owner: home, parentId: null, componentId: 'cta.banner' }]);
  const nodeId = r.results[0].nodeId as string;
  r = applyOperations(r.state, [{ type: 'component.createFromNode', owner: home, nodeId, name: LONG_NAME }]);
  const definitionId = r.results[0].definitionId as string;
  const root = r.state.components[definitionId].tree!.rootIds[0];
  return { s: r.state, definitionId, root, home: home.id, placed: r.results[0].nodeId as string };
}

describe.skipIf(!browserInstalled)('the Inspector’s tooltips (#2968)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let styles: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const { s, definitionId, root, home, placed } = project();

  beforeAll(async () => {
    const [built, launched] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
    ({ script, styles } = built);
    browser = launched;
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 900, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${styles}</style><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate((list) => (globalThis as unknown as { packs: (l: unknown) => void }).packs(list), listThemes() as unknown);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  type Editor = { show: (s: unknown, p: unknown) => void };
  const show = (patch: object) =>
    page.evaluate(([state, p]) => (globalThis as unknown as Editor).show(state, p), [
      s,
      { leftTab: null, pageId: home, ...patch }
    ] as const);
  /** The placed component, selected on its page. */
  const placedOnPage = () =>
    show({ definitionMode: null, selection: { owner: { kind: 'page', id: home }, instancePath: [], nodeId: placed } });
  /** The component's own design, with its root selected. */
  const design = () =>
    show({
      definitionMode: { definitionId, returnPageId: home },
      selection: { owner: { kind: 'component', id: definitionId }, instancePath: [], nodeId: root }
    });
  const panel = () => page.locator('#dock-panel-inspect');
  const tip = () => page.locator('.tip');

  /** Every native title in the panel: none belongs there (an `iframe` has none, and a component's `title` prop is no attribute). */
  const nativeTitles = () =>
    page.evaluate(
      `(() => { const el = document.querySelector('#dock-panel-inspect'); return [...el.querySelectorAll('.insp-head [title], .action-grid [title]')].map((n) => n.tagName.toLowerCase() + ': ' + n.getAttribute('title')); })()`
    ) as Promise<string[]>;

  it('has no native title on a placed component or its design', async () => {
    await placedOnPage();
    await panel().locator('.insp-name h3').waitFor();
    expect(await nativeTitles()).toEqual([]);
    await design();
    await panel().locator('.insp-name h3').waitFor();
    expect(await nativeTitles()).toEqual([]);
  });

  it('names the actions beside the heading on hover, and Edit with AI with its keys', async () => {
    await placedOnPage();
    const more = panel().getByRole('button', { name: /^More actions for/ });
    await more.hover();
    await expect.poll(() => tip().innerText()).toBe('More actions');
    await page.mouse.move(2, 2, { steps: 5 });
    await expect.poll(() => tip().count()).toBe(0);
    // Edit with AI, with the keys Settings lists for it.
    const ask = panel().getByRole('button', { name: /with AI/ });
    await ask.hover();
    await expect.poll(() => tip().locator('.tip-name').innerText()).toBe('Edit with AI');
    expect(await tip().locator('.tip-key').allInnerTexts()).toEqual(['⌘J']);
  });

  it('shows the same name when the keyboard reaches the control', async () => {
    await placedOnPage();
    const more = panel().getByRole('button', { name: /^More actions for/ });
    await panel().locator('.insp-name h3').focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await more.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect.poll(() => page.evaluate("document.activeElement?.getAttribute('aria-label') ?? ''")).toMatch(/^More actions for/);
    await expect.poll(() => tip().innerText()).toBe('More actions');
    await page.keyboard.press('Escape');
    await expect.poll(() => tip().count()).toBe(0);
  });

  it('gives a name cut short by the panel in full, and says nothing for one that fits', async () => {
    await design();
    const heading = panel().locator('.insp-name h3');
    await expect.poll(() => heading.innerText()).toBe(LONG_NAME);
    expect(
      await page.evaluate(
        "(() => { const el = document.querySelector('#dock-panel-inspect .insp-name h3'); return el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1; })()"
      )
    ).toBe(true);
    await heading.hover();
    await expect.poll(() => tip().innerText()).toBe(LONG_NAME);
    await page.mouse.move(2, 2, { steps: 5 });
    await expect.poll(() => tip().count()).toBe(0);
    // A name that fits is the visible text already.
    await show({ definitionMode: null, selection: null });
    const short = panel().locator('.insp-name h3');
    await short.hover();
    await page.waitForTimeout(700);
    await expect.poll(() => tip().count()).toBe(0);
  });
});
