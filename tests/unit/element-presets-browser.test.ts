/**
 * The Inspector's style presets (#5388): an element of a page lists the presets it links, weakest first, to move or
 * unlink, a list links another, and New preset moves its own resting styles into a preset linked to it, each as one
 * change. The real Inspector and store run in a real browser, over a project the engine made.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ElementNode, ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://element-presets.test';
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
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', state }, pageId: state.site.homePageId, selection: null, leftTab: null, mode: 'edit', ...patch }));",
  "  flushSync(() => root.render(h('div', { id: 'dock-panel-inspect' }, h(Inspector))));",
  '};'
].join('\n');

/** The preload bridge: every call answers nothing, and each edit sent is kept. */
const BRIDGE = `
  window.sent = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => { if (path === 'project.apply') window.sent.push(JSON.stringify(args)); return any(''); }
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
        name: 'element-presets',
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

/** Home with a box linking two presets and a box of its own padding and color linking none, and a third preset. */
function project(): ProjectState {
  const s = createStarterState('business', 'Preset Studio', false);
  const page = s.pages[s.site.homePageId];
  page.nodes.n_linked = {
    id: 'n_linked',
    kind: 'element',
    tag: 'div',
    children: [],
    stylePresets: ['sp_cardcard', 'sp_pillpill']
  } as ElementNode;
  page.nodes.n_own = {
    id: 'n_own',
    kind: 'element',
    tag: 'div',
    children: [],
    styles: { base: { paddingBlock: '20px', color: '#223344', layout: 'stack' } }
  } as ElementNode;
  // Text with a drawn underline beside its own line, and truncation beside its own wrapping, each written after the other,
  // a Border and a Shadow with a priority, which no preset can hold, and a side of that Border, which it covers; and a
  // Placement, which stays on the element, beside its own left space, which it would otherwise beat.
  page.nodes.n_kept = {
    id: 'n_kept',
    kind: 'text',
    tag: 'p',
    text: 'Read more',
    styles: {
      base: {
        underlineReveal: 'shown',
        textDecorationLine: 'overline',
        whiteSpace: 'normal',
        color: '#445566',
        border: '1px solid #ff0000 !important',
        borderBlockStart: '4px solid #0000ff',
        shadow: '0 0 2px #000000 !important',
        marginInline: 'auto',
        marginInlineStart: '24px'
      },
      phone: { truncate: 'ellipsis' }
    }
  } as unknown as ElementNode;
  page.rootIds.push('n_linked', 'n_own', 'n_kept');
  s.tokens.stylePresets = {
    sp_cardcard: { name: 'Card surface', styles: { background: '#fafafa' } },
    sp_pillpill: { name: 'Pill badge', styles: { color: '#112233' } },
    sp_quietone: { name: 'Quiet note', styles: { fontStyle: 'italic' } }
  };
  return s;
}

describe.skipIf(!browserInstalled)('an element’s style presets in the Inspector (#5388)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const s = project();
  const home = s.site.homePageId;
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
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  type Win = { show: (a: unknown, b: unknown) => void; sent: string[] };
  const select = async (nodeId: string) => {
    await page.evaluate(([st, p]) => (globalThis as unknown as Win).show(st, p), [
      s,
      { selection: { owner, instancePath: [], nodeId } }
    ] as const);
    await page.locator('#dock-panel-inspect .panel-body.insp').waitFor();
  };
  const presets = () => page.locator('#dock-panel-inspect [data-section="prim-style"] .sp-element');
  const sent = () => page.evaluate(() => (globalThis as unknown as Win).sent.map((a) => JSON.parse(a)[0].operations));

  it('lists the linked presets in order, and moves, unlinks and links them as whole lists', async () => {
    await select('n_linked');
    await presets().waitFor();
    expect(await presets().locator('.sp-row .sp-name').allInnerTexts()).toEqual(['Card surface', 'Pill badge']);
    expect(await presets().innerText()).toContain('A later preset wins where two set the same style.');
    expect(await presets().getByRole('button', { name: 'Move Card surface up' }).isDisabled()).toBe(true);
    await presets().getByRole('button', { name: 'Move Card surface down' }).click();
    await presets()
      .getByRole('button', { name: /^Unlink Pill badge from / })
      .click();
    // Only the presets not yet linked are offered.
    const pick = presets().getByRole('combobox', { name: /^Link a style preset to / });
    expect(await pick.locator('option').allInnerTexts()).toEqual(['Link a preset…', 'Quiet note']);
    await pick.selectOption('sp_quietone');
    const link = (presetIds: string[]) => [{ type: 'node.setStylePresets', owner, nodeId: 'n_linked', presetIds }];
    await expect
      .poll(sent)
      .toEqual([link(['sp_pillpill', 'sp_cardcard']), link(['sp_cardcard']), link(['sp_cardcard', 'sp_pillpill', 'sp_quietone'])]);
  });

  it('moves an element’s own resting styles a preset can hold into a new preset linked to it, in one change', async () => {
    await select('n_own');
    await presets().getByRole('button', { name: 'New preset' }).click();
    await expect.poll(async () => (await sent()).length).toBe(1);
    const [ops] = await sent();
    const presetId = ops[0].presetId as string;
    expect(presetId).toMatch(/^sp_[a-z0-9]{8}$/);
    // Its layout stays its own: a preset holds no layout.
    expect(ops).toEqual([
      { type: 'stylePreset.create', presetId, name: 'Preset 1', styles: { paddingBlock: '20px', color: '#223344' } },
      { type: 'node.setStylePresets', owner, nodeId: 'n_own', presetIds: [presetId] },
      { type: 'node.setStyle', owner, nodeId: 'n_own', scope: 'base', property: 'paddingBlock', value: null },
      { type: 'node.setStyle', owner, nodeId: 'n_own', scope: 'base', property: 'color', value: null }
    ]);
  });

  it('leaves a line or wrapping its own style overrides unless written after it, and a priority, where they are', async () => {
    await select('n_kept');
    await presets().getByRole('button', { name: 'New preset' }).click();
    await expect.poll(async () => (await sent()).length).toBe(1);
    const [ops] = await sent();
    expect(ops[0].styles).toEqual({ color: '#445566' });
    expect(ops.slice(2).map((o: { property: string }) => o.property)).toEqual(['color']);
  });

  it('offers no changes in a read-only project, but still names the presets linked', async () => {
    await page.evaluate(([st, p]) => (globalThis as unknown as Win).show(st, p), [
      s,
      { selection: { owner, instancePath: [], nodeId: 'n_linked' }, snapshot: { workspaceKey: 'w', state: s, readOnly: true } }
    ] as const);
    await presets().waitFor();
    expect(await presets().locator('.sp-row .sp-name').allInnerTexts()).toEqual(['Card surface', 'Pill badge']);
    expect(await presets().locator('button, select').count()).toBe(0);
  });
});
