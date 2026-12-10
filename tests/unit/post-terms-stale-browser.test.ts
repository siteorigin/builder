/**
 * A post's category boxes while other saves of the post are landing (#3114): a field saved as the author pauses, or a
 * picture stored, moves the project on, and the project's copy of it reaches the writer a little later. A box ticked
 * in between is answered as stale, and is worked out again once the copy has arrived, however long that takes, so it
 * lands rather than being refused after a few quick tries. A change the project does refuse says why beside the box.
 * The real writer and store run in a real browser, over a stand-in for main that answers as it does.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://post-terms-stale.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { applyOperations } from ${src('pipeline/apply')};`,
  `import { PostWriter } from ${src('renderer/src/panels/PostWriter')};`,
  `import { PostInspectorHost } from ${src('renderer/src/lib/post-inspector')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  'function Editor() {',
  '  const leftTab = useStore((s) => s.leftTab);',
  '  return h("div", { id: "writer" }, h(PostWriter, { hidden: leftTab !== "posts" }), h(PostInspectorHost));',
  '}',
  // Main as the writer meets it: the project at its own revision, its copy reaching the window `lag` ms after each change.
  // Held (`hold`), its copies wait until they are released.
  'const main = { state: null, revision: 1, lag: 0, hold: false, held: [], refuse: null, sent: [] };',
  'const deliver = () => { const state = main.state, revision = main.revision; const show = () => flushSync(() => { const s = useStore.getState().snapshot; if (s.workspaceKey === "w" && s.revision < revision) useStore.setState({ snapshot: { ...s, state, revision } }); }); if (main.hold) main.held.push(show); else setTimeout(show, main.lag); };',
  'window.mainApply = (batch) => {',
  '  main.sent.push(batch);',
  "  if (batch.expectedRevision !== undefined && batch.expectedRevision !== main.revision) return Promise.resolve({ ok: false, revision: main.revision, error: { code: 'STALE_REVISION', message: 'stale', recoverable: true } });",
  '  if (main.refuse) return Promise.resolve({ ok: false, revision: main.revision, error: { code: main.refuse.code, message: main.refuse.message } });',
  '  main.state = applyOperations(main.state, batch.operations).state;',
  '  main.revision++;',
  '  deliver();',
  '  return Promise.resolve({ ok: true, revision: main.revision, results: batch.operations.map(() => ({})) });',
  '};',
  'window.mount = (state) => {',
  '  main.state = state;',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: { collectionId: 'posts', entryId: 'en_spring' }, postView: 'write'",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(Editor)));",
  '};',
  'window.so = {',
  '  main,',
  '  release: () => { main.hold = false; main.held.splice(0).forEach((show) => show()); },',
  // Another project opened in the window (the same documents, another opening).
  '  reopen: () => flushSync(() => useStore.setState({ snapshot: { ...useStore.getState().snapshot, workspaceKey: "w2" } })),',
  // What each change sent was checked against, and the categories it filed the post under.
  '  sends: () => main.sent.map((b) => [b.expectedRevision, b.operations.find((o) => o.type === "entry.update")?.terms?.categories ?? null]),',
  // Another save of the post landing in main (a field, a picture), its copy on its way.
  '  elsewhere: (title) => { main.state = applyOperations(main.state, [{ type: "entry.update", collectionId: "posts", entryId: "en_spring", title }]).state; main.revision++; deliver(); },',
  // The post filed under a category somewhere else (another window, a live session's guest), its copy on its way.
  '  fileElsewhere: (id) => { const e = main.state.collections.posts.entries.en_spring; main.state = applyOperations(main.state, [{ type: "entry.update", collectionId: "posts", entryId: "en_spring", terms: { categories: [...(e.terms?.categories ?? []), id] } }]).state; main.revision++; deliver(); },',
  '  terms: () => main.state.collections.posts.entries.en_spring.terms?.categories ?? [],',
  '  toasts: () => useStore.getState().toasts.map((t) => t.text)',
  '};'
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'on' ? () => {} : path === 'project.apply' ? window.mainApply(...args) : Promise.resolve(undefined))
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
        name: 'post-terms-stale',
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

/** One draft post and two categories it is not filed under. */
const site = (): ProjectState =>
  run(
    createStarterState('blank', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'News', termId: 'news' },
    { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'Events', termId: 'events' },
    { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'Sport', termId: 'sport' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_spring', title: 'Spring classes', draft: true }
  );

type Main = {
  revision: number;
  lag: number;
  hold: boolean;
  refuse: { code: string; message: string } | null;
  sent: Array<{ expectedRevision?: number }>;
  state: ProjectState;
};
type So = {
  main: Main;
  release(): void;
  reopen(): void;
  sends(): Array<[number | undefined, string[] | null]>;
  elsewhere(title: string): void;
  fileElsewhere(id: string): void;
  terms(): string[];
  toasts(): string[];
};

describe.skipIf(!browserInstalled)('a post’s category boxes while other saves of it land (#3114)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  const so = <T>(fn: (so: So, arg: unknown) => T, arg?: unknown) =>
    // oxlint-disable-next-line typescript/no-implied-eval -- the page runs this text as written
    page.evaluate(([body, arg]) => new Function('so', 'arg', `return (${body})(so, arg)`)((globalThis as unknown as { so: So }).so, arg), [
      fn.toString(),
      arg
    ] as const) as Promise<T>;
  const box = (label: string) =>
    page.locator('#writer .post-terms[data-taxonomy="categories"]').getByRole('checkbox', { name: label, exact: true });
  const failed = () => page.locator('#writer .post-terms[data-taxonomy="categories"] .post-terms-failed');
  const mount = async () => {
    await page.evaluate((state) => (globalThis as unknown as { mount(s: unknown): void }).mount(state), site());
    await page.locator('#writer .post-details:not(.post-seo, .post-translations) .section-head').click();
    // The categories' chooser, opened: the terms to tick.
    await page.locator('#writer .post-terms[data-taxonomy="categories"] .post-terms-choose').click();
    await box('News').waitFor({ state: 'visible' });
  };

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

  /** Until main has had `n` changes sent to it. */
  const sentCount = (n: number) => page.waitForFunction((n) => (globalThis as unknown as { so: So }).so.main.sent.length >= n, n);
  const wait = (ms: number) => page.waitForTimeout(ms);

  it('files the post once the project’s copy of a save made just before arrives, however late', async () => {
    await mount();
    // A field saved just before the click: main is a revision on, its copy held back here.
    await so((s) => ((s.main.hold = true), s.elsewhere('Spring classes, booking now')));
    await box('News').check();
    await sentCount(1);
    // Longer than the four quick tries once took: nothing sent again against the copy main has already left.
    await wait(800);
    expect(await so((s) => s.sends())).toEqual([[1, ['news']]]);
    expect(await failed().count()).toBe(0);
    expect(await box('News').isChecked()).toBe(true);
    await so((s) => s.release());
    await page.waitForFunction(() => (globalThis as unknown as { so: So }).so.terms().includes('news'));
    // Sent again once, at the revision the copy brought.
    expect(await so((s) => s.sends())).toEqual([
      [1, ['news']],
      [2, ['news']]
    ]);
    expect(await failed().count()).toBe(0);
    expect(await box('News').isChecked()).toBe(true);
    // The post's other save is kept.
    expect(await so((s) => (s.main.state as ProjectState).collections.posts.entries.en_spring.title)).toBe('Spring classes, booking now');
  });

  it('files the post while several saves of it land one after another', async () => {
    await mount();
    await so((s) => {
      s.main.lag = 120;
      // Saves landing 100 ms apart for most of a second (a picture stored, then fields saved as the author pauses).
      for (let i = 0; i < 8; i++) setTimeout(() => s.elsewhere(`Spring classes ${i}`), i * 100);
    });
    await box('Events').check();
    await page.waitForFunction(() => (globalThis as unknown as { so: So }).so.terms().includes('events'), undefined, { timeout: 6_000 });
    expect(await failed().count()).toBe(0);
    expect(await box('Events').isChecked()).toBe(true);
  });

  it('keeps a category filed elsewhere while its own last change is still on its way here', async () => {
    await mount();
    await so((s) => (s.main.hold = true));
    await box('News').check();
    // News has landed (its copy held back) when the post is filed under Events elsewhere, and then Sport is ticked.
    await page.waitForFunction(() => (globalThis as unknown as { so: So }).so.terms().includes('news'));
    await so((s) => s.fileElsewhere('events'));
    await box('Sport').check();
    await sentCount(2);
    // Worked out from its own last change, at the revision it made: refused, as Events landed since.
    expect(await so((s) => s.sends())).toEqual([
      [1, ['news']],
      [2, ['news', 'sport']]
    ]);
    await wait(300);
    expect(await so((s) => s.main.sent.length)).toBe(2);
    await so((s) => s.release());
    await page.waitForFunction(() => (globalThis as unknown as { so: So }).so.terms().includes('sport'));
    // Worked out again from the project's copy with Events in it, never from its own list at the newer revision.
    expect((await so((s) => s.sends()))[2]).toEqual([3, ['news', 'events', 'sport']]);
    expect([...(await so((s) => s.terms()))].sort()).toEqual(['events', 'news', 'sport']);
    await expect.poll(() => page.locator('#writer .post-terms[data-taxonomy="categories"] input:checked').count()).toBe(3);
    expect(await failed().count()).toBe(0);
  });

  it('says why beside the box when the project’s copy never arrives in time', async () => {
    // A timer may come a little before the clock reaches its time (a delay is whole milliseconds; a busy runner): the
    // wait for the copy then ends just short of the deadline, and is still the end of trying.
    await page.evaluate(
      `(() => { const set = window.setTimeout; window.setTimeout = (f, ms, ...rest) => set(f, ms > 1000 ? ms - 20 : ms, ...rest); })()`
    );
    await mount();
    await so((s) => ((s.main.hold = true), s.elsewhere('Spring classes, booking now')));
    await box('News').check();
    await failed().waitFor({ state: 'visible', timeout: 10_000 });
    expect(await failed().locator('span').first().textContent()).toBe(
      'This post could not be filed under “News”. The latest changes to the project didn’t reach the editor in time.'
    );
    // Never sent again against a copy it never had.
    expect(await so((s) => s.sends())).toEqual([[1, ['news']]]);
    expect(await box('News').isChecked()).toBe(false);
  });

  it('sends nothing more once another project opens while it waits', async () => {
    await mount();
    await so((s) => ((s.main.hold = true), s.elsewhere('Spring classes, booking now')));
    await box('News').check();
    await sentCount(1);
    await so((s) => s.reopen());
    await failed().waitFor({ state: 'visible' });
    expect(await failed().locator('span').first().textContent()).toBe(
      'This post could not be filed under “News”. The project was closed before it was saved.'
    );
    await so((s) => s.release());
    await wait(200);
    expect(await so((s) => s.main.sent.length)).toBe(1);
  });

  it('says beside the box why the project refused a change, and says it there only', async () => {
    await mount();
    await so((s) => (s.main.refuse = { code: 'VALIDATION_FAILED', message: 'A guest cannot file posts under categories.' }));
    await box('News').click();
    await failed().waitFor({ state: 'visible' });
    expect(await failed().locator('span').first().textContent()).toBe(
      'This post could not be filed under “News”. A guest cannot file posts under categories.'
    );
    expect(await box('News').isChecked()).toBe(false);
    expect(await box('News').getAttribute('aria-invalid')).toBe('true');
    // The box is described by the note with the reason in it.
    const describedBy = await box('News').evaluate((input) => {
      const el = input as unknown as {
        getAttribute(n: string): string | null;
        ownerDocument: { getElementById(id: string): { textContent: string } | null };
      };
      return el.ownerDocument.getElementById(el.getAttribute('aria-describedby') ?? '')?.textContent ?? '';
    });
    expect(describedBy).toContain('A guest cannot file posts under categories.');
    expect(await so((s) => s.toasts())).toEqual([]);
    // The bar above the writer points at it, and the note beside it has the reason the bar promises.
    await page.locator('#writer [data-problem="field"]').waitFor({ state: 'visible' });
  });
});
