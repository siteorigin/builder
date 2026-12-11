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
  "  return modal?.kind === 'webflow-paste' ? h(WebflowPasteModal, { source: modal.source }) : null;",
  '}',
  'window.so = {',
  '  mount: (state, source) => {',
  "    flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', snapshot: snapshot(state, 1), pageId: state.site.homePageId, modal: { kind: 'webflow-paste', source } }));",
  "    const root = createRoot(document.getElementById('root'));",
  '    flushSync(() => root.render(h(Host)));',
  '  },',
  '  modal: () => useStore.getState().modal,',
  '  snapshot: () => useStore.getState().snapshot,',
  // A change of the project's own this window hears of: the revision moves on.
  '  bump: () => useStore.setState((s) => ({ snapshot: { ...s.snapshot, revision: s.snapshot.revision + 1 } })),',
  "  select: (nodeId) => useStore.setState((s) => ({ selection: { owner: { kind: 'page', id: s.pageId }, instancePath: [], nodeId } })),",
  // A collaborator's deletion of a node on the page this window shows.
  '  drop: (id) => useStore.setState((s) => {',
  '    const page = s.snapshot.state.pages[s.pageId];',
  '    const nodes = { ...page.nodes };',
  '    delete nodes[id];',
  '    return { snapshot: { ...s.snapshot, revision: s.snapshot.revision + 1, state: { ...s.snapshot.state, pages: { ...s.snapshot.state.pages, [s.pageId]: { ...page, nodes, rootIds: page.rootIds.filter((r) => r !== id) } } } } };',
  '  }),',
  // A collaborator's new text at the start of a container on the page this window shows.
  '  prepend: (parentId) => useStore.setState((s) => {',
  '    const page = s.snapshot.state.pages[s.pageId];',
  "    const nodes = { ...page.nodes, n_new: { id: 'n_new', kind: 'text', tag: 'p', text: 'New' } };",
  '    nodes[parentId] = { ...nodes[parentId], children: ["n_new", ...nodes[parentId].children] };',
  '    return { snapshot: { ...s.snapshot, revision: s.snapshot.revision + 1, state: { ...s.snapshot.state, pages: { ...s.snapshot.state.pages, [s.pageId]: { ...page, nodes } } } } };',
  '  }),',
  // The import's picture is in Assets, its original file gone from the project's folder.
  '  lose: (assetId) => useStore.setState((s) => ({ snapshot: { ...s.snapshot, missingAssets: [{ assetId, original: true, variants: [], damaged: [] }] } })),',
  '  toasts: () => useStore.getState().toasts.map((t) => t.text),',
  // A record the import added, reaching this window as the next snapshot brings it.
  '  addAsset: (a) => useStore.setState((s) => ({ snapshot: { ...s.snapshot, revision: s.snapshot.revision + 1, state: { ...s.snapshot.state, assets: { ...s.snapshot.state.assets, assets: { ...s.snapshot.state.assets.assets, [a.id]: a } } } } })),',
  '  paste: (types) => {',
  '    const data = new DataTransfer();',
  '    for (const [type, value] of Object.entries(types)) data.setData(type, value);',
  "    const field = document.querySelector('[data-testid$=paste-target]');",
  "    return field.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));",
  '  },',
  '};'
].join('\n');

/**
 * Every call to main answers nothing but an edit, recorded in `window.applied` and answered as applied (or, while
 * `window.stale` counts down, refused as planned on a revision the project has moved on from), the project's own copy,
 * and a picture's download and import (#5389): `window.serve` says how each address downloads ('ok', a problem's words,
 * or 'hang' until released, when it answers with its file anyway), and an imported file becomes a library record this
 * window then has, as the next snapshot brings it, a little after the import answers.
 */
const BRIDGE = `
  window.applied = [];
  window.revisions = [];
  window.serve = {};
  window.downloads = [];
  window.released = [];
  window.imported = [];
  window.reviewed = [];
  window.stale = 0;
  const hanging = new Map();
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'project.apply') {
        window.applied.push(args[0].operations);
        window.revisions.push(args[0].expectedRevision);
        if (window.stale > 0) {
          window.stale--;
          if (window.dropOnStale) window.so.drop(window.dropOnStale);
          else if (window.prependOnStale) window.so.prepend(window.prependOnStale);
          else window.so.bump();
          return Promise.resolve({ ok: false, error: { code: 'STALE_REVISION', message: 'The project has changed.' } });
        }
        return Promise.resolve({ ok: true, revision: 2, entryId: 'e1', results: args[0].operations.map((op) => ({ nodeId: op.newNodeId })) });
      }
      if (path === 'project.downloadImages') {
        const [batch, urls] = args;
        window.downloads.push(urls);
        const answer = () => urls.map((url, i) => (window.serve[url] ?? 'ok') === 'ok' ? { url, path: '/tmp/' + batch + '/' + i + '.jpg' } : { url, problem: window.serve[url] });
        const files = () => urls.map((url, i) => ({ url, path: '/tmp/' + batch + '/' + i + '.jpg' }));
        if (urls.some((u) => window.serve[u] === 'hang')) return new Promise((done) => hanging.set(batch, () => done(files())));
        return Promise.resolve(answer());
      }
      if (path === 'project.releasePastedImages') {
        window.released.push(args[0]);
        hanging.get(args[0])?.();
        return Promise.resolve();
      }
      if (path === 'project.snapshot') return Promise.resolve(window.so.snapshot());
      if (path === 'project.reviewImport') {
        window.reviewed.push(args[0]);
        return Promise.resolve({ paths: args[0], rows: args[0].map((p) => ({ path: p, name: p, bytes: 1, action: 'import' })) });
      }
      if (path === 'project.importAssets') {
        window.imported.push(args);
        const files = args[0].map((p, i) => ({ path: p, assetId: 'a_' + window.imported.length + '_' + i }));
        setTimeout(() => {
          for (const f of files) {
            window.so.addAsset({ id: f.assetId, name: 'Garden', file: 'static/assets/' + f.assetId + '.jpg', mime: 'image/jpeg', bytes: 1, width: 10, height: 10, hash: f.assetId, kind: 'image', createdAt: 'now' });
            if (window.lostFiles) window.so.lose(f.assetId);
          }
        }, 100);
        return Promise.resolve({ ok: true, assetIds: files.map((f) => f.assetId), files });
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

  const mount = (s: ProjectState, source?: 'html') =>
    page.evaluate(([x, src]) => (globalThis as unknown as { so: { mount(s: unknown, src?: string): void } }).so.mount(x, src), [
      s as unknown,
      source
    ] as const);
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
    // Planned on the project shown once the copy's picture is in Assets.
    expect(await page.evaluate<number[]>('window.revisions')).toEqual([2]);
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
  const GARDEN = 'https://cdn.prod.website-files.com/64f0/64f0a1b2c3d4e5f6a7b8c9d0_garden.jpg';
  const toasts = () => page.evaluate<string[]>('window.so.toasts()');

  it('brings the copy’s picture into Assets first, then adds the section showing it, as one change on the project as it is then', async () => {
    await mount(createStarterState('blank', 'Paste', false));
    await field().waitFor();
    await paste({ 'application/json': FIXTURE });
    await expect.poll(async () => (await applied()).length).toBe(1);
    expect(await page.evaluate<string[][]>('window.downloads')).toEqual([[GARDEN]]);
    const [[paths, only, choices]] = await page.evaluate<[string[], string, { opening: string }][]>('window.imported');
    expect([paths.length, only, choices.opening]).toEqual([1, 'image', 'w']);
    const [ops] = await applied();
    const image = ops.find((op) => op.type === 'node.insert' && op.primitive === 'image');
    expect(image).toBeTruthy();
    expect(ops).toContainEqual(
      expect.objectContaining({
        type: 'node.setContent',
        field: 'image',
        nodeId: (image as { newNodeId: string }).newNodeId,
        value: { assetId: 'a_1_0', alt: '' }
      })
    );
    // Planned on the project with its new picture: the revision the import brought.
    expect(await page.evaluate<number[]>('window.revisions')).toEqual([2]);
    // Its download's files are released once the import is done with them.
    expect(await page.evaluate<string[]>('window.released')).toHaveLength(1);
    await expect.poll(modal).toBe(null);
    expect((await toasts()).join(' ')).not.toMatch(/couldn’t be added to Assets/);
  });

  it('adds the rest of the section when a picture can’t be downloaded, and says why after it', async () => {
    await mount(createStarterState('blank', 'Paste', false));
    await field().waitFor();
    await page.evaluate(
      (url) =>
        ((globalThis as unknown as { serve: Record<string, string> }).serve[url] = 'cdn.prod.website-files.com could not be reached.'),
      GARDEN
    );
    await paste({ 'application/json': FIXTURE });
    await expect.poll(async () => (await applied()).length).toBe(1);
    const [ops] = await applied();
    expect(ops.some((op) => op.type === 'node.insert' && op.primitive === 'image')).toBe(false);
    expect(ops.filter((op) => op.type === 'node.insert' && op.text === 'Gardens that grow with you')).toHaveLength(1);
    expect(await page.evaluate<unknown[]>('window.imported')).toEqual([]);
    await expect
      .poll(async () => (await toasts()).join(' '))
      .toMatch(/An image couldn’t be added to Assets, so it was left out: cdn\.prod\.website-files\.com could not be reached\./);
    await expect.poll(modal).toBe(null);
  });

  it('says it is downloading, and Cancel calls the download off and adds nothing', async () => {
    await mount(createStarterState('blank', 'Paste', false));
    await field().waitFor();
    await page.evaluate((url) => ((globalThis as unknown as { serve: Record<string, string> }).serve[url] = 'hang'), GARDEN);
    await paste({ 'application/json': FIXTURE });
    await page.getByRole('status').filter({ hasText: 'Downloading 1 image' }).waitFor({ state: 'attached' });
    await dialog().getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(modal).toBe(null);
    // Released, which calls the download off; what it answers after is never imported or added.
    await expect.poll(async () => (await page.evaluate<string[]>('window.released')).length).toBe(1);
    await new Promise((r) => setTimeout(r, 300));
    expect(await page.evaluate<unknown[]>('window.reviewed')).toEqual([]);
    expect(await page.evaluate<unknown[]>('window.imported')).toEqual([]);
    expect(await applied()).toEqual([]);
  });

  it('plans the section again when the project moves on before it lands, as its pictures’ copies arriving do', async () => {
    await mount(createStarterState('blank', 'Paste', false));
    await field().waitFor();
    await page.evaluate(() => ((globalThis as unknown as { stale: number }).stale = 1));
    await paste({ 'application/json': FIXTURE });
    await expect.poll(async () => (await applied()).length).toBe(2);
    // Planned on the revision the import brought, then on the one after it.
    expect(await page.evaluate<number[]>('window.revisions')).toEqual([2, 3]);
    await expect.poll(modal).toBe(null);
    await expect.poll(async () => (await toasts()).join(' ')).toMatch(/^Added /);
    expect((await toasts()).join(' ')).not.toMatch(/Choose again/);
  });

  it('adds nothing when where the section goes changes before a try lands, rather than putting it somewhere else', async () => {
    const state = createStarterState('blank', 'Paste', false);
    const home = state.pages[state.site.homePageId];
    home.nodes.n_target = { id: 'n_target', kind: 'element', tag: 'section', name: 'Target', children: [] } as never;
    home.rootIds = [...home.rootIds, 'n_target'];
    await mount(state);
    await page.evaluate(() => (globalThis as unknown as { so: { select: (id: string) => void } }).so.select('n_target'));
    await field().waitFor();
    // The node the section goes beside is deleted as the first try is sent.
    await page.evaluate(() => {
      const w = globalThis as unknown as { stale: number; dropOnStale: string };
      w.stale = 1;
      w.dropOnStale = 'n_target';
    });
    await paste({ 'application/json': FIXTURE });
    await dialog()
      .locator('.field-error', { hasText: 'Where the section would go has changed. Check where it goes now, then paste it again.' })
      .waitFor();
    expect(await applied()).toHaveLength(1);
  });

  it('still adds the section after the same node when a collaborator adds a sibling before it meanwhile', async () => {
    const state = createStarterState('blank', 'Paste', false);
    const home = state.pages[state.site.homePageId];
    home.nodes.n_target = { id: 'n_target', kind: 'element', tag: 'section', name: 'Target', children: ['n_head'] } as never;
    home.nodes.n_head = { id: 'n_head', kind: 'text', tag: 'h2', text: 'Hours' } as never;
    home.rootIds = [...home.rootIds, 'n_target'];
    await mount(state);
    await page.evaluate(() => (globalThis as unknown as { so: { select: (id: string) => void } }).so.select('n_head'));
    await field().waitFor();
    await page.evaluate(() => {
      const w = globalThis as unknown as { stale: number; prependOnStale: string };
      w.stale = 1;
      w.prependOnStale = 'n_target';
    });
    await paste({ 'application/json': FIXTURE });
    await expect.poll(async () => (await applied()).length).toBe(2);
    const [first, second] = await applied();
    const at = (ops: EditOperation[]) => {
      const root = ops.find((op) => op.type === 'node.insert') as { parentId?: string | null; index?: number };
      return [root.parentId, root.index];
    };
    // After the heading both times: its index moved on with the sibling added before it.
    expect(at(first)).toEqual(['n_target', 1]);
    expect(at(second)).toEqual(['n_target', 2]);
    await expect.poll(modal).toBe(null);
  });

  it('leaves out a picture already in Assets whose file is missing, rather than showing a broken image', async () => {
    await mount(createStarterState('blank', 'Paste', false));
    await field().waitFor();
    await page.evaluate(() => ((globalThis as unknown as { lostFiles: boolean }).lostFiles = true));
    await paste({ 'application/json': FIXTURE });
    await expect.poll(async () => (await applied()).length).toBe(1);
    const [ops] = await applied();
    expect(ops.some((op) => op.type === 'node.insert' && op.primitive === 'image')).toBe(false);
    await expect.poll(async () => (await toasts()).join(' ')).toMatch(/An image couldn’t be added to Assets, so it was left out\./);
  });

  describe('Paste HTML (#5512)', () => {
    const htmlField = () => dialog().getByRole('textbox', { name: 'Paste HTML' });

    it('reads markup copied as text, adds its elements as one change, fetches nothing, and closes', async () => {
      await mount(createStarterState('blank', 'Paste', false), 'html');
      await htmlField().waitFor();
      expect(await page.evaluate<string | undefined>('document.activeElement?.dataset.testid')).toBe('html-paste-target');
      expect(
        await paste({
          'text/plain': '<section><h2>From the source</h2><img src="https://example.com/a.jpg" alt="A"><script>x()</script></section>',
          'text/html': '<p>What a browser copied</p>'
        })
      ).toBe(false);
      await expect.poll(async () => (await applied()).length).toBe(1);
      const [ops] = await applied();
      expect(ops.filter((op) => op.type === 'node.insert' && op.text === 'From the source')).toHaveLength(1);
      expect(ops.some((op) => op.type === 'node.insert' && op.text === 'What a browser copied')).toBe(false);
      expect(await page.evaluate<unknown[]>('window.downloads')).toEqual([]);
      await expect.poll(modal).toBe(null);
      await expect.poll(() => page.evaluate<string[]>('window.so.toasts()')).toContainEqual(expect.stringContaining('Removed 1 script.'));
    });

    it('takes what a browser copied of a page when the plain text isn’t markup', async () => {
      await mount(createStarterState('blank', 'Paste', false), 'html');
      await htmlField().waitFor();
      await paste({ 'text/plain': 'Copied words', 'text/html': '<meta charset="utf-8"><h3>Copied words</h3>' });
      await expect.poll(async () => (await applied()).length).toBe(1);
      const [ops] = await applied();
      expect(ops.filter((op) => op.type === 'node.insert' && op.text === 'Copied words')).toHaveLength(1);
    });

    it('reads markup that leaves its end tags out as written, not a code view a browser copied of it', async () => {
      await mount(createStarterState('blank', 'Paste', false), 'html');
      await htmlField().waitFor();
      await paste({ 'text/plain': '<ul><li>One<li>Two', 'text/html': '<pre>&lt;ul&gt;&lt;li&gt;One&lt;li&gt;Two</pre>' });
      await expect.poll(async () => (await applied()).length).toBe(1);
      const [ops] = await applied();
      expect(ops.filter((op) => op.type === 'node.insert' && (op.text === 'One' || op.text === 'Two'))).toHaveLength(2);
    });

    it('says why in the field, and sends nothing, for markup with nothing that can be added', async () => {
      await mount(createStarterState('blank', 'Paste', false), 'html');
      await htmlField().waitFor();
      await paste({ 'text/plain': '<iframe src="https://evil.example/"></iframe><script>x()</script>' });
      await dialog().getByText('Nothing in the copied HTML can be added. Removed 1 script and 1 frame.').first().waitFor();
      expect(await applied()).toEqual([]);
      expect(await modal()).toMatchObject({ kind: 'webflow-paste', source: 'html' });
    });
  });
});
