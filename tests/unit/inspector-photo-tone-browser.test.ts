/**
 * A Centered hero whose picture is darkened shows its Dark tone (#4089), and its Design says so under Tone, where the
 * choice stays the author's: the note goes once the overlay does. The real Inspector and store run in a real browser,
 * over a project the engine made.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
// The Inspector is bundled from a string below, which Vitest's import graph can't see: these let a change to it pick this test.
import '../../src/renderer/src/panels/Inspector.tsx?raw';
import.meta.glob('../../src/renderer/src/panels/inspector/*', { query: '?raw', eager: true });
import '../../src/generator/photo-tone.ts?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://inspector-photo-tone.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { keepViewValid } from ${JSON.stringify(resolve('src/shared/model'))};`,
  `import { applyOperations } from ${JSON.stringify(resolve('src/pipeline/apply'))};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  // As the editor does before it first renders.
  'window.packs = (list) => registerPacks(list);',
  "const root = createRoot(document.getElementById('root'));",
  'let revision = 1;',
  // An edit, from the Inspector or another window, as the editor sees it: the project that changed, with the view kept
  // to what it still has (App.tsx, project:changed).
  'window.change = (operations) => { const s = useStore.getState(); const r = applyOperations(s.snapshot.state, operations); revision += 1; flushSync(() => useStore.setState({ snapshot: { ...s.snapshot, revision, state: r.state }, ...keepViewValid(r.state, s) })); return { ok: true, revision, results: r.results }; };',
  'window.variants = (pageId, nodeId) => useStore.getState().snapshot.state.pages[pageId].nodes[nodeId].variants ?? {};',
  'window.show = (state, patch) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', revision, state }, pageId: state.site.homePageId, selection: null, leftTab: null, mode: 'edit', post: null, postPreviewAt: null, seoSubject: null, ...patch }));",
  "  flushSync(() => root.render(h('div', { id: 'dock-panel-inspect' }, h(Inspector))));",
  '};'
].join('\n');

/** The preload bridge: an edit goes to the engine, and every other call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'project.apply' ? window.change(args[0].operations) : any(''))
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
        name: 'inspector-photo-tone',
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

const PHOTO: AssetRecord = {
  id: 'a_photo',
  name: 'Studio interior',
  file: 'static/assets/studio-1a2b3c4d.jpg',
  mime: 'image/jpeg',
  bytes: 900000,
  width: 2400,
  height: 1600,
  hash: 'h-photo',
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z'
};

/** A blank site with a Centered hero on Home and a photo in the library. */
function project(): { s: ProjectState; home: string } {
  const s = createStarterState('blank', 'Tone', false);
  s.assets.assets.a_photo = structuredClone(PHOTO);
  const owner = { kind: 'page' as const, id: s.site.homePageId };
  const r = applyOperations(s, [{ type: 'node.insert', newNodeId: 'n_hero', owner, componentId: 'hero.centered' }] as EditOperation[]);
  return { s: r.state, home: s.site.homePageId };
}

describe.skipIf(!browserInstalled)('a darkened Centered hero’s Tone in the Inspector (#4089)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const { s, home } = project();
  const owner = { kind: 'page', id: home };

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 800, height: 1200 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate((list) => (globalThis as unknown as { packs: (l: unknown) => void }).packs(list), listThemes() as unknown);
    await page.evaluate(([state, patch]) => (globalThis as unknown as { show: (s: unknown, p: unknown) => void }).show(state, patch), [
      s,
      { selection: { owner, instancePath: [], nodeId: 'n_hero' } }
    ] as const);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const change = (operations: unknown[]) =>
    page.evaluate((ops) => (globalThis as unknown as { change: (o: unknown) => void }).change(ops), operations);
  const design = () => page.locator('#dock-panel-inspect .section').filter({ has: page.locator('.section-head', { hasText: /^Design/ }) });
  const tone = () => design().getByLabel('Tone', { exact: true });
  const note = () => design().getByText(/^Shows as Dark while the background picture’s overlay darkens it\.$/);
  const picture = (value: unknown) =>
    change([{ type: 'node.setStyle', owner, nodeId: 'n_hero', partId: 'root', scope: 'base', property: 'backgroundImage', value }]);

  it('says a light tone shows as Dark while the picture is darkened, and keeps the choice', async () => {
    await expect.poll(() => tone().inputValue()).toBe('default');
    await expect.poll(() => note().count()).toBe(0);
    await picture({
      layers: [
        { type: 'color', color: 'rgba(0, 0, 0, 0.45)' },
        { type: 'image', assetId: 'a_photo' }
      ]
    });
    await expect.poll(() => note().count()).toBe(1);
    expect(await tone().inputValue()).toBe('default');
    // Dark chosen is what shows: nothing to say.
    await tone().selectOption('inverse');
    await expect.poll(() => note().count()).toBe(0);
    await tone().selectOption('muted');
    await expect.poll(() => note().count()).toBe(1);
    // Without the overlay, the tone chosen shows.
    await picture({ layers: [{ type: 'image', assetId: 'a_photo' }] });
    await expect.poll(() => note().count()).toBe(0);
    expect(await tone().inputValue()).toBe('muted');
  });
});
