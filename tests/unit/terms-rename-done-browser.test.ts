/**
 * Done in Categories and tags while a rename's save is still on its way (#6426): the click waits for that save and
 * closes the dialog once it is saved, and leaves it open, the name still there to correct, when it is refused.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { assetUsages } from '@pipeline/apply';
import { run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://terms-rename-done.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostsPanel } from ${src('renderer/src/panels/PostsPanel')};`,
  `import { ConfirmHost } from ${src('renderer/src/components/ConfirmDialog')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { applyOperations } from ${src('pipeline/apply')};`,
  'window.mount = (state, assetUsage, collection) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: null, postView: 'write', contentCollection: collection",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h(PostsPanel), h(ConfirmHost))));",
  '};',
  // Main's side of an edit, held until the test lets it answer: the project changes first, the answer comes later.
  'let release = null;',
  'window.hold = () => { window.gate = new Promise((r) => (release = r)); };',
  'window.release = (ok) => release(ok);',
  'window.edit = async (batch) => {',
  '  window.batches.push(batch);',
  '  const s = useStore.getState().snapshot;',
  '  const r = applyOperations(s.state, batch.operations);',
  '  const ok = window.gate ? await window.gate : true;',
  '  window.gate = null;',
  "  if (!ok) return { ok: false, revision: s.revision, error: { code: 'VALIDATION_FAILED', message: 'Refused' } };",
  '  const revision = s.revision + 1;',
  '  useStore.setState({ snapshot: { ...s, state: r.state, revision } });',
  '  return { ok: true, revision, results: r.results };',
  '};',
  'window.so = {',
  '  snapshot: () => useStore.getState().snapshot,',
  '  batches: () => window.batches',
  '};'
].join('\n');

const BRIDGE = `
  window.batches = [];
  const answers = {
    'project.apply': (batch) => window.edit(batch),
    'project.snapshot': () => Promise.resolve(window.so.snapshot())
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (answers[path] ? answers[path](...args) : path === 'on' ? () => {} : Promise.resolve(undefined))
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
        name: 'terms-rename-done',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The panel did not bundle');
  return chunk.code;
}

/** A journal with an "Open studio" category on one post. */
function journal(): ProjectState {
  return run(
    createStarterState('business', 'Kloof Studio', false),
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'Open studio', termId: 'open-studio' },
    { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'Talks', termId: 'talks' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_one', title: 'One', publishedAt: '2026-05-01', draft: false }
  );
}

describe.skipIf(!browserInstalled)('Done while a category rename is saving (#6426)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  const call = (name: string, ...args: unknown[]) =>
    page.evaluate(([name, args]) => (globalThis as unknown as Record<string, (...a: unknown[]) => unknown>)[name](...args), [
      name,
      args
    ] as const);
  const label = async () =>
    ((await page.evaluate('window.so.snapshot()')) as { state: ProjectState }).state.collections.posts.settings.taxonomies?.categories
      ?.terms;

  /** Categories and tags open, "Open studio" being renamed, its save sent and not yet answered. */
  async function renameSaving() {
    const state = journal();
    await page.evaluate(
      ([state, usage]) => (globalThis as unknown as { mount(s: unknown, u: unknown, c: string): void }).mount(state, usage, 'posts'),
      [state as unknown, assetUsages(state)] as const
    );
    await page.getByTestId('collection-options-posts').click();
    await page.getByRole('menuitem', { name: /^Categories and tags…/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Categories and tags' });
    await dialog.getByRole('button', { name: 'Rename “Open studio”' }).click();
    await dialog.getByRole('textbox', { name: 'New name for “Open studio”' }).fill('Open evenings in B block');
    await call('hold');
    await dialog.getByRole('button', { name: 'Save name' }).click();
    await expect.poll(async () => (await page.evaluate('window.batches.length')) as number).toBe(1);
    // Cancel waits for the save too: dropped now, its answer would end whatever rename came next.
    expect(await dialog.getByRole('button', { name: 'Cancel renaming' }).isDisabled()).toBe(true);
    return dialog;
  }

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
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
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('closes on the Done clicked while the save is on its way, once it is saved', async () => {
    const dialog = await renameSaving();
    await dialog.getByRole('button', { name: 'Done' }).click();
    await page.waitForTimeout(100);
    expect(await dialog.count()).toBe(1);
    await call('release', true);
    await expect.poll(() => page.getByRole('dialog', { name: 'Categories and tags' }).count()).toBe(0);
    const terms = await label();
    expect(Object.values(terms ?? {}).map((t) => t.label)).toEqual(['Open evenings in B block', 'Talks']);
    // The rename was sent once: Done waited for it rather than saving it again.
    expect(await page.evaluate('window.batches.length')).toBe(1);
  });

  it('stays open with the name to correct when that save is refused', async () => {
    const dialog = await renameSaving();
    await dialog.getByRole('button', { name: 'Done' }).click();
    await call('release', false);
    await expect
      .poll(() => dialog.getByRole('textbox', { name: 'New name for “Open studio”' }).inputValue())
      .toBe('Open evenings in B block');
    await page.waitForTimeout(200);
    expect(await page.getByRole('dialog', { name: 'Categories and tags' }).count()).toBe(1);

    // Saved again as it is, it goes through, and Done closes.
    await dialog.getByRole('button', { name: 'Save name' }).click();
    await expect.poll(() => page.evaluate('window.batches.length')).toBe(2);
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect.poll(() => dialog.count()).toBe(0);
  });

  it('keeps Escape from dropping the rename while its save is on its way', async () => {
    const dialog = await renameSaving();
    const field = dialog.getByRole('textbox', { name: 'New name for “Open studio”' });
    await field.press('Escape');
    await page.waitForTimeout(100);
    expect(await field.count()).toBe(1);
    await call('release', true);
    await expect.poll(() => field.count()).toBe(0);
    expect(await dialog.count()).toBe(1);
  });

  it('saves a second rename opened while the first was saving', async () => {
    const dialog = await renameSaving();
    await dialog.getByRole('button', { name: 'Rename “Talks”' }).click();
    await call('release', true);
    const field = dialog.getByRole('textbox', { name: 'New name for “Talks”' });
    await field.fill('Artist talks');
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect.poll(() => dialog.count()).toBe(0);
    expect(Object.values((await label()) ?? {}).map((t) => t.label)).toEqual(['Open evenings in B block', 'Artist talks']);
  });

  it('does not close a dialog opened since, when Done was waiting in one closed by hand', async () => {
    const dialog = await renameSaving();
    await dialog.getByRole('button', { name: 'Done' }).click();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect.poll(() => dialog.count()).toBe(0);
    await page.getByTestId('collection-options-posts').click();
    await page.getByRole('menuitem', { name: /^Categories and tags…/ }).click();
    await expect.poll(() => dialog.count()).toBe(1);
    await call('release', true);
    await expect.poll(async () => Object.values((await label()) ?? {}).map((t) => t.label)).toContain('Open evenings in B block');
    await page.waitForTimeout(200);
    expect(await dialog.count()).toBe(1);
  });
});
