/**
 * Insert's paste target for a section copied in Webflow's Designer (#5385). The real dialog and store run in a real
 * browser: the field has focus as it opens and says where the section goes, a paste reads Designer's JSON before the
 * clipboard's plain text and adds the section as one change, planned on the project as shown, then closes; plain
 * text holding the payload works too, and anything else is refused in the field, sending nothing.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://webflow-paste.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const FIXTURE = readFileSync(join(__dirname, 'fixtures/webflow/designer-section.json'), 'utf8');

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { WebflowPasteModal } from ${src('renderer/src/panels/WebflowPaste')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  "const snapshot = (state, revision) => ({ workspaceKey: 'w', dir: '/project', state, revision, history: { canUndo: false, canRedo: false, entries: [] }, diagnostics: [], recoveryNotes: [], aiBusy: false, assetUsage: {}, missingAssets: [], conflicts: [], localState: {}, recentExports: [], runtime: { state: 'stopped' } });",
  'function Host() {',
  '  const modal = useStore((s) => s.modal);',
  "  return modal?.kind === 'webflow-paste' ? h(WebflowPasteModal, {}) : null;",
  '}',
  'window.so = {',
  '  mount: (state) => {',
  "    flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', snapshot: snapshot(state, 1), pageId: state.site.homePageId, modal: { kind: 'webflow-paste' } }));",
  "    const root = createRoot(document.getElementById('root'));",
  '    flushSync(() => root.render(h(Host)));',
  '  },',
  '  modal: () => useStore.getState().modal,',
  '  paste: (types) => {',
  '    const data = new DataTransfer();',
  '    for (const [type, value] of Object.entries(types)) data.setData(type, value);',
  "    const field = document.querySelector('[data-testid=webflow-paste-target]');",
  "    return field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));",
  '  },',
  '};'
].join('\n');

/** Every call to main answers nothing but an edit, recorded in `window.applied` and answered as applied. */
const BRIDGE = `
  window.applied = [];
  window.revisions = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'project.apply') {
        window.applied.push(args[0].operations);
        window.revisions.push(args[0].expectedRevision);
        return Promise.resolve({ ok: true, revision: 2, entryId: 'e1', results: args[0].operations.map((op) => ({ nodeId: op.newNodeId })) });
      }
      return path === 'on' ? () => {} : Promise.resolve(undefined);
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
        name: 'webflow-paste',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The Webflow paste dialog did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('pasting a Webflow section through Insert (#5385)', { timeout: 30_000 }, () => {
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
    context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const mount = (s: ProjectState) =>
    page.evaluate((x) => (globalThis as unknown as { so: { mount(s: unknown): void } }).so.mount(x), s as unknown);
  /** Pastes into the field; resolves to whether the browser would still insert the text itself (false once handled). */
  const paste = (types: Record<string, string>) =>
    page.evaluate((t) => (globalThis as unknown as { so: { paste(t: Record<string, string>): boolean } }).so.paste(t), types);
  const applied = () => page.evaluate<EditOperation[][]>('window.applied');
  const modal = () => page.evaluate<unknown>('window.so.modal()');
  const dialog = () => page.getByRole('dialog');
  const field = () => dialog().getByRole('textbox', { name: 'Paste from Webflow’s Designer' });

  it('reads Designer’s JSON first, adds the section as one change planned on the project shown, and closes', async () => {
    await mount(createStarterState('blank', 'Paste', false));
    await field().waitFor();
    expect(await page.evaluate<string | undefined>('document.activeElement?.dataset.testid')).toBe('webflow-paste-target');
    await dialog()
      .getByText(/^Goes /)
      .waitFor();
    // Designer's own copy, with other words as its plain text: the JSON is what is read, and none of it lands in the field.
    expect(await paste({ 'application/json': FIXTURE, 'text/plain': 'Some other words' })).toBe(false);
    await expect.poll(async () => (await applied()).length).toBe(1);
    const [ops] = await applied();
    expect(ops[0]).toMatchObject({ type: 'node.insert', parentId: null, componentId: 'layout.section' });
    expect(ops.filter((op) => op.type === 'node.insert' && op.text === 'Gardens that grow with you')).toHaveLength(1);
    expect(ops.some((op) => op.type === 'node.insert' && op.text === 'Some other words')).toBe(false);
    expect(await page.evaluate<number[]>('window.revisions')).toEqual([1]);
    await expect.poll(modal).toBe(null);
  });

  it('takes the payload shared as plain text too', async () => {
    await mount(createStarterState('blank', 'Paste', false));
    await field().waitFor();
    await paste({ 'text/plain': FIXTURE });
    await expect.poll(async () => (await applied()).length).toBe(1);
    const [ops] = await applied();
    expect(ops.filter((op) => op.type === 'node.insert' && op.text === 'Seasonal care plans')).toHaveLength(1);
    await expect.poll(modal).toBe(null);
  });

  it('says why in the field, and sends nothing, for what isn’t a Designer copy or holds nothing that comes across', async () => {
    await mount(createStarterState('blank', 'Paste', false));
    await field().waitFor();
    await paste({ 'text/plain': 'Gardens that grow with you' });
    // Under the field, which it describes, and said aloud, since focus stays in the field.
    await field()
      .and(page.getByRole('textbox', { description: 'That isn’t content copied from Webflow’s Designer.' }))
      .waitFor();
    expect(await field().getAttribute('aria-invalid')).toBe('true');
    await page.getByRole('status').filter({ hasText: 'That isn’t content copied from Webflow’s Designer.' }).waitFor({ state: 'attached' });
    const embedOnly = JSON.stringify({
      type: '@webflow/XscpData',
      payload: { nodes: [{ _id: 'e', type: 'HtmlEmbed', tag: 'div', children: [], data: {} }], styles: [], ix2: { interactions: [] } }
    });
    await paste({ 'application/json': embedOnly });
    await dialog().getByText('Nothing in the copied Webflow content can be added', { exact: false }).first().waitFor();
    await paste({ 'text/plain': '  ' });
    await dialog().getByText('There was nothing to paste.', { exact: false }).first().waitFor();
    expect(await applied()).toEqual([]);
    expect(await modal()).toMatchObject({ kind: 'webflow-paste' });
    // A good paste after all that still goes in, from the same dialog.
    await paste({ 'application/json': FIXTURE });
    await expect.poll(async () => (await applied()).length).toBe(1);
    await expect.poll(modal).toBe(null);
  });
});
