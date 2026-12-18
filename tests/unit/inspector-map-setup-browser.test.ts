/**
 * A Map section's setup in the Inspector (#4048): an empty map says a link or a coordinate pair can be pasted, and an
 * OpenStreetMap map given only an address says what it needs and switches to Google Maps in one step. The real
 * Inspector and store run in a real browser, over a project the engine made; the bridge records the edits it sends.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://inspector-map-setup.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'window.packs = (list) => registerPacks(list);',
  "const root = createRoot(document.getElementById('root'));",
  'window.show = (state, patch) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', revision: 1, state }, pageId: state.site.homePageId, selection: null, leftTab: null, mode: 'edit', post: null, postPreviewAt: null, seoSubject: null, ...patch }));",
  "  flushSync(() => root.render(h('div', { id: 'dock-panel-inspect' }, h(Inspector))));",
  '};'
].join('\n');

/** The preload bridge: every call answers nothing, and each batch of edits sent to the project is recorded. */
const BRIDGE = `
  window.sent = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'project.apply') window.sent.push({ ...args[0], opts: args[1] });
      return any('');
    }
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
        name: 'inspector-map-setup',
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

/** A Map section placed on Home with the given settings. */
function project(props: Record<string, unknown>) {
  const s0 = createStarterState('business', 'Kloof', false);
  const home = s0.site.homePageId;
  const owner = { kind: 'page' as const, id: home };
  const r = applyOperations(s0, [
    { type: 'node.insert', owner, componentId: 'media.map', index: 0, ...(Object.keys(props).length ? { props } : {}) }
  ]);
  return { state: r.state as ProjectState, owner, nodeId: r.results[0].nodeId as string };
}

describe.skipIf(!browserInstalled)('setting up a Map section in the Inspector (#4048)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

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
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate((list) => (globalThis as unknown as { packs: (l: unknown) => void }).packs(list), listThemes() as unknown);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  /** The Inspector's word on a map that failed to show, or (`todo`) on one with no place given yet (#6771). */
  const problemOf = (todo = false) =>
    page.locator(
      todo ? '.insp-scope.todo' : '.insp-scope.danger',
      todo ? { hasText: 'Add the place to finish this' } : { hasText: 'Visitors see no map yet.' }
    );
  const show = async ({ state, owner, nodeId }: ReturnType<typeof project>, todo = false) => {
    const selection = { owner, instancePath: [], nodeId };
    await page.evaluate(([st, sel]) => (globalThis as unknown as { show: (a: unknown, b: unknown) => void }).show(st, { selection: sel }), [
      state,
      selection
    ] as const);
    await problemOf(todo).waitFor();
  };
  const sent = () =>
    page.evaluate(() => (globalThis as unknown as { sent: Array<{ operations: unknown[] }> }).sent.flatMap((b) => b.operations));

  it('asks for an empty map’s place as a step to take, and says at the fields that they take a pasted link or coordinate pair', async () => {
    await show(project({}), true);
    const problem = problemOf(true);
    expect(await problem.locator('.grow').innerText()).toBe('Add the place to finish this section.');
    // Nothing has failed yet, so nothing is marked as a problem.
    expect(await page.locator('.insp-scope.danger').count()).toBe(0);
    expect(await problem.getByRole('button').innerText()).toBe('Add the place');
    const text = await page.locator('#dock-panel-inspect').innerText();
    expect(text).toContain('Paste a link to the place from Google Maps or OpenStreetMap, or a map’s embed code, to fill in the place.');
    expect(text).toContain('Or paste a “latitude, longitude” pair, such as 51.4545, -2.5879, into either field.');
    expect(await sent()).toEqual([]);
  });

  it('says what an OpenStreetMap map with only an address needs, and switches it to Google Maps in one edit', async () => {
    const placed = project({ provider: 'openstreetmap', address: '12 Harbour Street, Bristol' });
    await show(placed);
    const problem = problemOf();
    expect(await problem.locator('.grow').innerText()).toBe('Visitors see no map yet. OpenStreetMap needs coordinates for this address.');
    // Why, and the other way out of it, at the field.
    expect(await page.locator('#dock-panel-inspect').innerText()).toContain(
      'OpenStreetMap can’t find a place from an address alone: it needs the latitude and longitude. Paste a link to the place or a “latitude, longitude” pair into Address'
    );
    await problem.getByRole('button', { name: 'Use Google Maps' }).click();
    await page.waitForFunction(() => (globalThis as unknown as { sent: unknown[] }).sent.length > 0);
    expect(await sent()).toEqual([
      { type: 'instance.setProp', owner: placed.owner, nodeId: placed.nodeId, prop: 'provider', value: 'google' }
    ]);
    // Its own step in History, named for what it does.
    const batches = await page.evaluate(
      () => (globalThis as unknown as { sent: Array<{ opts?: { label?: string; coalesceKey?: string } }> }).sent
    );
    expect(batches).toHaveLength(1);
    expect(batches[0].opts?.label).toMatch(/^Show .+ with Google Maps$/);
    expect(batches[0].opts?.coalesceKey).toBeUndefined();
  });

  it('offers no switch where the placement can’t choose Google Maps: in Content mode, or a design that offers only OpenStreetMap', async () => {
    const addressOnly = { provider: 'openstreetmap', address: '12 Harbour Street, Bristol' };
    const content = project(addressOnly);
    await show({ ...content, state: { ...content.state, manifest: { ...content.state.manifest, editingMode: 'content' } } });
    const problem = problemOf();
    expect(await problem.getByRole('button', { name: 'Use Google Maps' }).count()).toBe(0);
    const only = project(addressOnly);
    const node = only.state.pages[only.owner.id].nodes[only.nodeId] as { definitionId: string };
    const def = only.state.components[node.definitionId];
    const provider = def.properties.provider as Extract<(typeof def.properties)[string], { type: 'enum' }>;
    const osmOnly = {
      ...only.state,
      components: {
        ...only.state.components,
        [def.id]: {
          ...def,
          properties: { ...def.properties, provider: { ...provider, options: provider.options.filter((o) => o.value !== 'google') } }
        }
      }
    };
    await show({ ...only, state: osmOnly });
    expect(await problem.getByRole('button', { name: 'Use Google Maps' }).count()).toBe(0);
    expect(await problem.getByRole('button', { name: 'Go to the setting' }).count()).toBe(1);
    expect(await sent()).toEqual([]);
  });

  it('offers no switch when Google Maps couldn’t show the place either', async () => {
    await show(project({ provider: 'openstreetmap', address: '12 Harbour Street', latitude: '51.4545' }));
    const problem = problemOf();
    expect(await problem.getByRole('button', { name: 'Use Google Maps' }).count()).toBe(0);
    expect(await problem.getByRole('button', { name: 'Go to the setting' }).count()).toBe(1);
  });
});
