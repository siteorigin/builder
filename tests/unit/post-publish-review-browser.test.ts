/**
 * Add to next publish on a draft article (#3032): with nothing missing it is added at once; with pictures undescribed, no excerpt
 * or a date after today it asks once, and Keep as draft, a dismissal, or a change to what was reviewed while it asked
 * leaves the draft as it is. The real writer, store and dialog run in a real browser, over a stand-in for the preload
 * bridge whose edits are checked against the revision they were planned for, as main checks them.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntryDoc, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { image, run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://post-publish-review.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostWriter } from ${src('renderer/src/panels/PostWriter')};`,
  `import { ConfirmHost } from ${src('renderer/src/components/ConfirmDialog')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { applyOperations } from ${src('pipeline/apply')};`,
  'window.mount = (state) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: { collectionId: 'posts', entryId: 'en_spring' }, postView: 'write'",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h(PostWriter, { hidden: false }), h(ConfirmHost))));",
  '};',
  // Main's side of an edit: checked against the revision it was planned for, applied by the engine, the project sent on.
  'window.edit = async (batch) => {',
  '  window.batches.push(batch);',
  '  let s = useStore.getState().snapshot;',
  // Another change lands in main just before this one, after the writer last looked: the project is a revision on.
  '  if (window.changeFirst) {',
  '    const ops = window.changeFirst; window.changeFirst = null;',
  '    useStore.setState({ snapshot: { ...s, state: applyOperations(s.state, ops).state, revision: s.revision + 1 } });',
  '    s = useStore.getState().snapshot;',
  '  }',
  "  if (batch.expectedRevision !== undefined && batch.expectedRevision !== s.revision) return { ok: false, revision: s.revision, error: { code: 'STALE_REVISION', message: 'The project changed meanwhile.' } };",
  '  let r;',
  "  try { r = applyOperations(s.state, batch.operations); } catch (e) { return { ok: false, revision: s.revision, error: { code: 'VALIDATION_FAILED', message: e.message } }; }",
  '  const revision = s.revision + 1;',
  '  useStore.setState({ snapshot: { ...s, state: r.state, revision } });',
  "  return { ok: true, revision, entryId: 'h' + revision, results: r.results };",
  '};',
  'window.so = {',
  // A change as it arrives from main: the whole project, a revision on.
  '  change: (ops) => flushSync(() => { const s = useStore.getState().snapshot; useStore.setState({ snapshot: { ...s, state: applyOperations(s.state, ops).state, revision: s.revision + 1 } }); }),',
  '  draft: () => useStore.getState().snapshot.state.collections.posts.entries.en_spring.draft,',
  '  changeFirst: (ops) => { window.changeFirst = ops; },',
  '  toasts: () => useStore.getState().toasts.map((t) => t.text),',
  '  batches: () => window.batches',
  '};'
].join('\n');

const BRIDGE = `
  window.batches = [];
  const answers = { 'project.apply': (batch) => window.edit(batch), 'project.snapshot': () => Promise.resolve(null) };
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
        name: 'post-publish-review',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The writer did not bundle');
  return chunk.code;
}

/** A draft article, complete unless `patch` takes something away: a described picture, an excerpt, a featured image. */
function site(patch: Partial<EntryDoc> = {}): ProjectState {
  const s = createStarterState('blank', 'Riverside Studio', false);
  for (const a of [image('img_bowls'), image('img_cover', { altSuggestion: 'The studio from the river' })]) s.assets.assets[a.id] = a;
  const made = run(
    s,
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_spring',
      title: 'Spring classes',
      publishedAt: '2001-06-01',
      draft: true,
      excerpt: 'Six weeks at the wheel.',
      featuredImage: 'img_cover',
      body: [{ type: 'image', assetId: 'img_bowls', alt: 'Three glazed bowls', caption: '' }]
    }
  );
  Object.assign(made.collections.posts.entries.en_spring, patch);
  return made;
}
const UNDESCRIBED = { body: [{ type: 'image' as const, assetId: 'img_bowls', alt: '' }] };
const UNDESCRIBED_LINE = 'Accessibility: 1 picture in the text has no alt text. Add alt text to it, or mark it decorative.';
const PAGE = [{ type: 'page.create', pageId: 'pg_about', title: 'About', route: '/about/' }];

describe.skipIf(!browserInstalled)('reviewing a draft article as it is published (#3032)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  const mount = (state: ProjectState) =>
    page.evaluate((state) => (globalThis as unknown as { mount(s: unknown): void }).mount(state), state);
  const so = <T>(fn: string, ...args: unknown[]) =>
    page.evaluate(
      ([fn, args]) =>
        (globalThis as unknown as { so: Record<string, (...a: unknown[]) => unknown> }).so[fn as string](...(args as unknown[])),
      [fn, args] as const
    ) as Promise<T>;
  const publish = () => page.getByRole('button', { name: 'Add to next publish', exact: true }).click();
  // Titled by what it holds: "as it is?" with a risk, the bar's own words with suggestions alone.
  const dialog = () => page.getByRole('dialog', { name: /^Add this post( as it is| to the next publish)\?$/ });
  const published = () => page.waitForFunction(() => (globalThis as unknown as { so: { draft(): unknown } }).so.draft() === false);
  const said = (text: string) =>
    page.waitForFunction((text) => (globalThis as unknown as { so: { toasts(): string[] } }).so.toasts().includes(text), text);
  const revisions = async () => (await so<Array<{ expectedRevision?: number }>>('batches')).map((b) => b.expectedRevision);

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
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
    await context.close();
    expect(errors).toEqual([]);
  });

  it('publishes a complete draft at once, with no question', async () => {
    await mount(site());
    await publish();
    await published();
    expect(await page.getByRole('dialog').count()).toBe(0);
    expect(await revisions()).toEqual([1]);
    expect((await so<string[]>('toasts')).some((t) => t.startsWith('Added to the next publish.'))).toBe(true);
  });

  it('asks about what is missing, and Keep as draft leaves it a draft', async () => {
    await mount(site({ ...UNDESCRIBED, excerpt: undefined }));
    await publish();
    await dialog().waitFor({ state: 'visible' });
    expect(await dialog().getByText(UNDESCRIBED_LINE).count()).toBe(1);
    expect(await dialog().getByText('Optional: add an excerpt in Post details to show in lists and search results.').count()).toBe(1);
    await dialog().getByRole('button', { name: 'Keep as draft' }).click();
    await dialog().waitFor({ state: 'detached' });
    expect(await so('draft')).toBe(true);
    expect(await so<string[]>('toasts')).toContain('Kept as a draft.');
    expect(await so<unknown[]>('batches')).toEqual([]);
  });

  it('leaves it a draft, saying nothing, when the question is dismissed', async () => {
    await mount(site({ excerpt: undefined }));
    await publish();
    await dialog().waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await dialog().waitFor({ state: 'detached' });
    await page.evaluate(() => new Promise((done) => setTimeout(done, 200)));
    expect(await so('draft')).toBe(true);
    expect(await so<string[]>('toasts')).toEqual([]);
    expect(await so<unknown[]>('batches')).toEqual([]);
  });

  it('asks about a date after today in the same question, and Add anyway adds it', async () => {
    await mount(site({ ...UNDESCRIBED, publishedAt: '2099-01-01' }));
    await publish();
    await dialog().waitFor({ state: 'visible' });
    expect(
      await dialog()
        .getByText('The date alone holds nothing back: to keep it off the website until a time, set Publish at.', { exact: false })
        .count()
    ).toBe(1);
    expect(await dialog().getByText(UNDESCRIBED_LINE).count()).toBe(1);
    await dialog().getByRole('button', { name: 'Add anyway' }).click();
    await published();
    // At the revision it was reviewed at.
    expect(await revisions()).toEqual([1]);
    // One question only: none followed it.
    expect(await page.getByRole('dialog').count()).toBe(0);
  });

  it.each([
    ['the excerpt', [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', excerpt: 'Written while it asked.' }]],
    // One finding stays as it was: what changed was reviewed all the same.
    [
      'the excerpt, another finding unchanged',
      [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', excerpt: 'Another summary.' }]
    ],
    [
      'the featured image, for one as well described',
      [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', featuredImage: 'img_bowls', featuredImageAlt: 'Bowls' }]
    ],
    ['something else in the project', PAGE]
  ])('refuses to publish when %s changed while it asked', async (_, ops) => {
    await mount(site(UNDESCRIBED));
    await publish();
    await dialog().waitFor({ state: 'visible' });
    await so('change', ops);
    await dialog().getByRole('button', { name: 'Add anyway' }).click();
    await dialog().waitFor({ state: 'detached' });
    await said('The project changed meanwhile, so the post stays a draft. Add it again to check it as it is now.');
    expect(await so('draft')).toBe(true);
    expect(await so<unknown[]>('batches')).toEqual([]);
  });

  it('says a draft deleted while it asked was not added to the next publish', async () => {
    await mount(site(UNDESCRIBED));
    await publish();
    await dialog().waitFor({ state: 'visible' });
    await so('change', [{ type: 'entry.remove', collectionId: 'posts', entryId: 'en_spring' }]);
    await dialog().getByRole('button', { name: 'Add anyway' }).click();
    await said('The post was deleted meanwhile, so it was not added to the next publish.');
    expect(await so<unknown[]>('batches')).toEqual([]);
  });

  it.each([
    ['answered', true],
    ['with nothing to ask', false]
  ])('refuses in main a change landing after the writer last looked, %s', async (_, asks) => {
    await mount(site(asks ? UNDESCRIBED : {}));
    await so('changeFirst', PAGE);
    await publish();
    if (asks) {
      await dialog().waitFor({ state: 'visible' });
      await dialog().getByRole('button', { name: 'Add anyway' }).click();
    }
    await said('The project changed while you were choosing. Choose again.');
    expect(await revisions()).toEqual([1]);
    expect(await so('draft')).toBe(true);
    expect((await so<string[]>('toasts')).some((t) => t.startsWith('Added to the next publish.'))).toBe(false);
  });
});
