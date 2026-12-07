/**
 * A project component's placement says under each property whether it shows the component's default or a value set
 * on it, and Reset to default gives that value up (#2831). The real Inspector and store run in a real browser, over a
 * project the engine made; the bridge records the edits the Inspector sends.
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
const SITE = 'http://inspector-prop-default.test';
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
      if (path === 'project.apply') window.sent.push(args[0]);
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
        name: 'inspector-prop-default',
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

/** A code component with one text property placed on Home, as placed and with a label of its own. */
function project() {
  const s0 = createStarterState('blank', 'Test Studio', false);
  const home = s0.site.homePageId;
  const source = "<script>\n  let { label = 'CUSTOM_EXTENSION_V1' } = $props();\n</script>\n\n<p>{label}</p>\n";
  const made = applyOperations(s0, [
    {
      type: 'component.createCode',
      name: 'BuildStamp',
      source,
      properties: { label: { type: 'string', label: 'Label', default: 'CUSTOM_EXTENSION_V1' } }
    }
  ]);
  const placed = applyOperations(made.state, [
    { type: 'node.insert', owner: { kind: 'page', id: home }, definitionId: made.results[0].definitionId as string }
  ]);
  const nodeId = placed.results[0].nodeId as string;
  const inheriting: ProjectState = placed.state;
  const overridden: ProjectState = applyOperations(inheriting, [
    { type: 'instance.setProp', owner: { kind: 'page', id: home }, nodeId, prop: 'label', value: 'HOME_OVERRIDE_KEEP' }
  ]).state;
  return { inheriting, overridden, home, nodeId };
}

describe.skipIf(!browserInstalled)('a project component property’s default on a placement (#2831)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const { inheriting, overridden, home, nodeId } = project();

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

  const show = async (state: ProjectState) => {
    const selection = { owner: { kind: 'page', id: home }, instancePath: [], nodeId };
    await page.evaluate(([st, sel]) => (globalThis as unknown as { show: (a: unknown, b: unknown) => void }).show(st, { selection: sel }), [
      state,
      selection
    ] as const);
    await page.getByLabel('Label', { exact: true }).waitFor();
  };

  it('shows the component’s default on a placement that has no value of its own, with nothing to reset', async () => {
    await show(inheriting);
    expect(await page.getByLabel('Label', { exact: true }).inputValue()).toBe('CUSTOM_EXTENSION_V1');
    const state = page.locator('[data-default-state]');
    expect(await state.getAttribute('data-default-state')).toBe('default');
    expect(await state.innerText()).toContain('Uses the component’s default.');
    expect(await page.getByRole('button', { name: 'Reset to default: Label' }).count()).toBe(0);
  });

  it('marks a value set on the placement and resets it to the default', async () => {
    await show(overridden);
    expect(await page.getByLabel('Label', { exact: true }).inputValue()).toBe('HOME_OVERRIDE_KEEP');
    const state = page.locator('[data-default-state]');
    expect(await state.getAttribute('data-default-state')).toBe('own');
    expect(await state.innerText()).toContain('Set on this placement.');
    await page.getByRole('button', { name: 'Reset to default: Label' }).click();
    await page.waitForFunction(() => (globalThis as unknown as { sent: unknown[] }).sent.length > 0);
    const sent = await page.evaluate(() => (globalThis as unknown as { sent: Array<{ operations: unknown[] }> }).sent);
    expect(sent.flatMap((b) => b.operations)).toEqual([
      { type: 'instance.resetProp', owner: { kind: 'page', id: home }, nodeId, prop: 'label' }
    ]);
  });
});
