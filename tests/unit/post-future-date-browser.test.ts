/**
 * A published entry's Publication date changed to a day still to come (#1317): nothing makes the website wait for it,
 * so the field's note says the entry goes in the next export all the same, in place of the backdating note, and the
 * bar above the writer, which shows with the details closed, marks it and announces it. The real
 * writer and store run in a real browser, over a stand-in for the preload bridge.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { todayDate } from '@shared/dates';
import { createStarterState } from '@catalogue/starters';
import { run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://post-future-date.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostWriter } from ${src('renderer/src/panels/PostWriter')};`,
  `import { PostInspectorHost } from ${src('renderer/src/lib/post-inspector')};`,
  `import { PublishControls } from ${src('renderer/src/panels/PublishChanges')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  'function Editor() {',
  '  const leftTab = useStore((s) => s.leftTab);',
  '  return h("div", null, h("div", { id: "toolbar" }, h(PublishControls, { keys: (k) => k, unpublished: false, unpublishedNote: "", compact: false })), h("div", { id: "writer" }, h(PostWriter, { hidden: leftTab !== "posts" }), h(PostInspectorHost)));',
  '}',
  'window.mount = (state, post, assetUsage) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: { collectionId: 'posts', entryId: post }, postView: 'write'",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(Editor)));",
  '};',
  'window.so = {',
  '  set: (patch) => flushSync(() => useStore.setState(patch)),',
  // A change as it arrives from main: the whole project, new objects throughout.
  '  change: (state) => flushSync(() => { const s = useStore.getState().snapshot; useStore.setState({ snapshot: { ...s, state, assetUsage: { ...s.assetUsage }, revision: s.revision + 1 } }); }),',
  '  toasts: () => useStore.getState().toasts.map((t) => t.text),',
  '  assets: () => useStore.getState().snapshot.state.assets.assets,',
  '  modal: () => useStore.getState().modal?.kind ?? null',
  '};'
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => (path === 'on' ? () => {} : Promise.resolve(undefined))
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
        name: 'post-future-date',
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

/** One post, on the website or not, dated `publishedAt`. */
const site = (publishedAt: string, draft = false): ProjectState =>
  run(
    createStarterState('blank', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_spring', title: 'Spring classes', publishedAt, draft }
  );

const BACKDATE = 'A past date backdates it.';
const DRAFT =
  'This post stays a draft until you add it to the next publish. The date alone holds nothing back: to have it wait, set Publish at.';

describe.skipIf(!browserInstalled)('a published entry dated after today (#1317)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  /** What the Publication date field is described by: the note under it. */
  const note = () =>
    page.getByLabel('Publication date').evaluate((input) => {
      const el = input as unknown as {
        getAttribute(n: string): string;
        ownerDocument: { getElementById(id: string): { textContent: string } };
      };
      return el.ownerDocument.getElementById(el.getAttribute('aria-describedby')).textContent;
    });
  const badge = () => page.locator('#writer .post-bar').getByText('Future date', { exact: true });
  // The bar's own status for the date (the post's standing has another, post-live-said).
  const announced = () => page.locator('#writer .post-bar .sr-only[role="status"]:not([data-testid="post-live-said"])').textContent();
  const openDetails = () => page.locator('#writer .post-details:not(.post-seo, .post-translations) .section-head').click();
  const mount = (state: ProjectState) =>
    page.evaluate(
      (state) => (globalThis as unknown as { mount(s: unknown, post: string, usage: unknown): void }).mount(state, 'en_spring', {}),
      state
    );
  const change = (state: ProjectState) =>
    page.evaluate((state) => (globalThis as unknown as { so: { change(s: unknown): void } }).so.change(state), state);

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

  const SAID = 'This post isn’t a draft, so it is still in the next site publish, dated January 1, 2099.';
  const WHY = 'The date alone holds nothing back: to keep it off the website until a time, set Publish at.';

  it('warns once a published post’s date is moved past today, with the details closed or open, until it is moved back', async () => {
    await mount(site('2001-06-01'));
    expect(await badge().count()).toBe(0);
    expect(await announced()).toBe('');
    await change(site('2099-01-01'));
    // The details have not been opened: the bar says it.
    await badge().waitFor({ state: 'visible' });
    expect(await announced()).toBe(`${SAID} ${WHY}`);
    await openDetails();
    await page.getByText(SAID, { exact: true }).and(page.locator('.field-warning')).waitFor({ state: 'visible' });
    expect(await note()).toBe(`${SAID}${WHY}`);
    await change(site('2001-06-01'));
    expect(await note()).toBe(BACKDATE);
    expect(await badge().count()).toBe(0);
    expect(await announced()).toBe('');
  });

  // #2808: a draft dated ahead is told the date schedules nothing, without the published post's warning or badge.
  it('says a draft dated after today stays a draft, until its date is moved back', async () => {
    await mount(site('2099-01-01', true));
    await openDetails();
    expect(await note()).toBe(DRAFT);
    expect(await page.locator('#writer .field-warning').count()).toBe(0);
    expect(await badge().count()).toBe(0);
    expect(await announced()).toBe('');
    await change(site(todayDate(), true));
    expect(await note()).toBe(BACKDATE);
    await change(site('2099-01-01', true));
    expect(await note()).toBe(DRAFT);
    await change(site('2001-06-01', true));
    expect(await note()).toBe(BACKDATE);
  });

  it.each([
    ['a draft dated before today', () => site('2001-06-01', true)],
    ['a published post dated today', () => site(todayDate())]
  ])('says nothing of the future for %s', async (_, state) => {
    const made = state();
    await mount(made);
    await openDetails();
    expect(await page.getByLabel('Publication date').inputValue()).toBe(made.collections.posts.entries.en_spring.publishedAt);
    expect(await note()).toBe(BACKDATE);
    expect(await badge().count()).toBe(0);
    expect(await announced()).toBe('');
  });

  // #2782: the toolbar's Publish opens the website's dialog, the writer's adds the entry to the next publish at once.
  it.each([
    ['a blog post', undefined, 'Add to next publish'],
    ['an entry of a collection with a noun of its own', 'Case Study', 'Add to next publish']
  ])('names what the writer’s Publish publishes for %s, apart from the toolbar’s', async (_, singularName, label) => {
    const made = site('2001-06-01', true);
    if (singularName) made.collections.posts.settings.singularName = singularName;
    await mount(made);
    const entry = page.locator('#writer .post-bar-actions .btn-primary');
    expect((await entry.innerText()).trim()).toBe(label);
    expect(await page.getByRole('button', { name: label, exact: true }).and(entry).count()).toBe(1);
    const toolbar = page.getByTestId('publish-button');
    expect((await toolbar.innerText()).trim()).toBe('Publish');
    // Page-wide: the toolbar's is the only button still called just "Publish".
    expect(await page.getByRole('button', { name: 'Publish', exact: true }).count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Publish', exact: true }).and(toolbar).count()).toBe(1);
  });
});
