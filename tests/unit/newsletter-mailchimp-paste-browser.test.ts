/**
 * Mailchimp's embedded form code pasted into a Signup form's setting in the Inspector (#5794): the address it posts to is
 * saved, not the code, which is longer than the setting may hold. The real Inspector and store run in a real browser, over a
 * project the engine made.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ComponentDefinition, EnumProp, ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { NEWSLETTER_IMPORT } from '@shared/form-contract';
// The Inspector is bundled from a string below, which Vitest's import graph can't see: these let a change to it pick this test.
import '../../src/renderer/src/panels/Inspector.tsx?raw';
import '../../src/renderer/src/panels/inspector/instance.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://mailchimp-paste.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
const ACTION = 'https://harbour.us21.list-manage.com/subscribe/post?u=1a2b3c4d5e&id=0f1e2d3c4b&f_id=00a1b2';

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { applyOperations } from ${JSON.stringify(resolve('src/pipeline/apply'))};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'window.packs = (list) => registerPacks(list);',
  'window.sent = [];',
  'window.engineApply = async ({ operations }) => {',
  '  window.sent.push(...operations);',
  '  const s = useStore.getState();',
  '  const r = applyOperations(s.snapshot.state, operations);',
  '  flushSync(() => useStore.setState({ snapshot: { ...s.snapshot, revision: s.snapshot.revision + 1, state: r.state } }));',
  '  return { ok: true, revision: s.snapshot.revision + 1, results: r.results };',
  '};',
  'window.show = (state, selection) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', revision: 1, state }, pageId: state.site.homePageId, selection, leftTab: null, mode: 'edit' }));",
  "  flushSync(() => createRoot(document.getElementById('root')).render(h('div', { id: 'dock-panel-inspect' }, h(Inspector))));",
  '};'
].join('\n');

/** The preload bridge: an edit goes to the engine, and every other call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'project.apply' ? window.engineApply(args[0]) : any(''))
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
        name: 'mailchimp-paste',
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

/** A business site with a Signup form on Home, its service set to Mailchimp as a version offering it would be. */
function project() {
  let s: ProjectState = createStarterState('business', 'Studio', false);
  const home = { kind: 'page' as const, id: s.site.homePageId };
  const r = applyOperations(s, [{ type: 'node.insert', owner: home, parentId: null, componentId: 'block.signup' } as EditOperation]);
  s = r.state;
  const nodeId = r.results[0].nodeId as string;
  const node = s.pages[home.id].nodes[nodeId];
  if (node.kind !== 'instance') throw new Error('a placement');
  const def = s.components[node.definitionId];
  const menu = def.properties.provider as EnumProp;
  s.components[node.definitionId] = {
    ...def,
    source: def.source!.includes(NEWSLETTER_IMPORT) ? def.source : def.source!.replace('<script>', `<script>\n\t${NEWSLETTER_IMPORT}`),
    properties: {
      ...def.properties,
      provider: { ...menu, options: [...menu.options.filter((o) => o.value !== 'mailchimp'), { value: 'mailchimp', label: 'Mailchimp' }] },
      mailchimpAction: { type: 'string', label: 'Mailchimp form', default: '' }
    }
  } as ComponentDefinition;
  node.props = { ...node.props, provider: 'mailchimp' };
  return { s, selection: { owner: home, instancePath: [], nodeId } };
}

describe.skipIf(!browserInstalled)('Mailchimp’s form code pasted into the Inspector (#5794)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  it('saves the address the code posts to', async () => {
    const page = await browser.newPage({ viewport: { width: 800, height: 900 } });
    page.setDefaultTimeout(5_000);
    const errors: string[] = [];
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
    const { s, selection } = project();
    await page.evaluate(([state, sel]) => (globalThis as unknown as { show: (s: unknown, p: unknown) => void }).show(state, sel), [
      s,
      selection
    ] as const);
    const field = page.getByRole('textbox', { name: 'Mailchimp form' });
    const code = `<div id="mc_embed_shell">\n<style>${'.a{}'.repeat(1500)}</style>\n<form action="${ACTION.replaceAll('&', '&amp;')}" method="post"></form>\n</div>`;
    // Typed and not saved yet: the paste takes its place.
    await field.fill('https://');
    const taken = await field.evaluate((input, text) => {
      const page = globalThis as unknown as {
        DataTransfer: new () => { setData: (type: string, value: string) => void };
        ClipboardEvent: new (type: string, init: object) => unknown;
      };
      const data = new page.DataTransfer();
      data.setData('text/plain', text);
      const paste = new page.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
      // False once the paste is cancelled, so the code itself never goes into the field.
      return !(input as unknown as { dispatchEvent: (event: unknown) => boolean }).dispatchEvent(paste);
    }, code);
    expect(taken).toBe(true);
    await expect.poll(() => field.inputValue()).toBe(ACTION);
    await field.blur();
    const sent = await page.evaluate(() => (globalThis as unknown as { sent: Array<{ prop?: string; value?: unknown }> }).sent);
    expect(sent.filter((op) => op.prop === 'mailchimpAction').at(-1)?.value).toBe(ACTION);
    expect(errors).toEqual([]);
    await page.close();
  });
});
