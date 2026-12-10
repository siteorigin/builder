/**
 * Typing straight on after Create draft (#1394): while the new entry is made, the writer still shows the one open
 * before it. What is typed then, after Enter in the title or with a click on the writer still showing, reaches the new
 * entry once it opens, and never the one before it. The real Content panel, writer and store run in a real browser, over
 * a stand-in for the preload bridge whose edits take a moment to land, as main's do; making an entry waits for the test.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { assetUsages } from '@pipeline/apply';
import { run } from './fixtures/seo-site';
import { starterCollectionOps } from '@shared/content';
import { headerMenu, shellMenu } from '@engine/tree';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://post-create-typing.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostsPanel } from ${src('renderer/src/panels/PostsPanel')};`,
  `import { PostWriter } from ${src('renderer/src/panels/PostWriter')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { applyOperations } from ${src('pipeline/apply')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  'registerPacks(window.__packs);',
  // The writer is put away while the open post is previewed, as the editor does.
  'function Editor() {',
  '  const previewing = useStore((s) => s.postView === "preview");',
  '  return h("div", null, h("div", { id: "panel" }, h(PostsPanel)), h("div", { id: "writer" }, h(PostWriter, { hidden: previewing })));',
  '}',
  'window.mount = (state, post, assetUsage, collection) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: post && { collectionId: 'posts', entryId: post }, postView: 'write', contentCollection: collection",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(Editor)));",
  '};',
  // Main's side of an edit: checked against the revision it was planned for, applied, the project sent on, then answered.
  // Making an entry waits until the test lets it go; with `lag`, the project arrives after the answer, as it may.
  'window.edit = async (batch) => {',
  '  const reqKey = useStore.getState().snapshot?.workspaceKey;',
  '  const making = batch.operations.some((o) => o.type === "entry.create" || o.type === window.hold || (window.holdCollection && o.type === "collection.create"));',
  '  if (making) await new Promise((r) => (window.release = r));',
  '  else await new Promise((r) => setTimeout(r, 30));',
  '  if (making) window.release = null;',
  '  const s = useStore.getState().snapshot;',
  '  if (s?.workspaceKey !== reqKey) return { ok: true, revision: s?.revision ?? 1, results: [{ addedToNavigation: false, addedToFooter: false }], entryId: "h-stale" };',
  "  if (batch.operations.some((o) => o.type === window.refuse)) return { ok: false, revision: s.revision, error: { code: 'INVALID_OPERATION', message: 'That change could not be applied.' } };",
  "  if (batch.expectedRevision !== undefined && batch.expectedRevision !== s.revision) return { ok: false, revision: s.revision, error: { code: 'STALE_REVISION', message: 'Stale' } };",
  '  const r = applyOperations(s.state, batch.operations);',
  '  const revision = s.revision + 1;',
  '  const send = () => useStore.setState({ snapshot: { ...s, state: r.state, revision } });',
  '  if (making && window.lag) setTimeout(send, window.lag);',
  '  else send();',
  "  return { ok: true, revision, results: r.results, entryId: 'h' + revision };",
  '};',
  'window.so = {',
  '  snapshot: () => useStore.getState().snapshot,',
  // Each entry's text as the project has it, by title: its paragraphs one per line.
  '  bodies: () => Object.fromEntries(Object.values(useStore.getState().snapshot.state.collections.posts.entries).map((e) => [e.title, (e.body ?? []).map((b) => (b.spans ?? []).map((x) => x.text).join("")).join("\\n")])),',
  '  values: (c) => Object.fromEntries(Object.values(useStore.getState().snapshot.state.collections[c].entries).map((e) => [e.title, e.values])),',
  '  open: () => { const p = useStore.getState().post; return p && useStore.getState().snapshot.state.collections[p.collectionId].entries[p.entryId]?.title; },',
  '  contentCollection: () => useStore.getState().contentCollection,',
  '  contentIndex: () => useStore.getState().contentIndex,',
  '  view: () => useStore.getState().postView,',
  '  toasts: () => useStore.getState().toasts.map((t) => t.text),',
  // The control with focus, by its name: its own label, or the label it is under.
  '  focused: () => { const a = document.activeElement; return a === document.body ? "body" : a?.getAttribute("aria-label") ?? a?.labels?.[0]?.textContent ?? a?.className ?? null; },',
  '  focusedStarter: () => document.activeElement?.dataset?.starter ?? null,',
  "  focusedAdd: () => !!document.activeElement?.classList.contains('posts-head-add'),",
  '  focusedButton: () => { const a = document.activeElement; return a && a.tagName === "BUTTON" ? a.textContent?.trim() ?? "" : null; },',
  '  waiting: () => typeof window.release === "function",',
  '  drafting: () => useStore.getState().drafting,',
  '  set: (patch) => flushSync(() => useStore.setState(patch)),',
  '  release: () => window.release()',
  '};'
].join('\n');

/** The preload bridge: edits go through `edit` above; one with an operation of the `refuse` type is refused, one of the `hold` type waits for the test. */
const BRIDGE = `
  window.refuse = null;
  window.hold = null;
  window.lag = 0;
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
        name: 'post-create-typing',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The panels did not bundle');
  return chunk.code;
}

/** A blog with Post 1 open, a line of text in it, and an older Post 0. */
function site(): ProjectState {
  return run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_zero',
      title: 'Post 0',
      publishedAt: '2027-01-02',
      body: [{ type: 'p', spans: [{ text: 'The oldest post.' }] }]
    },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_one',
      title: 'Post 1',
      publishedAt: '2027-03-02',
      body: [{ type: 'p', spans: [{ text: 'The first post.' }] }]
    }
  );
}

const BEFORE = { 'Post 0': 'The oldest post.', 'Post 1': 'The first post.' };

/** The blog with four more posts: enough for the list to offer its Find (it shows from six). */
const MORE = { 'Post A': 'An extra post.', 'Post B': 'An extra post.', 'Post C': 'An extra post.', 'Post D': 'An extra post.' };
function longSite(): ProjectState {
  return run(
    site(),
    ...Object.entries(MORE).map(
      ([title, text], i) =>
        ({
          type: 'entry.create',
          collectionId: 'posts',
          entryId: `en_more${i}`,
          title,
          publishedAt: `2026-0${i + 1}-02`,
          body: [{ type: 'p', spans: [{ text }] }]
        }) as EditOperation
    )
  );
}

describe.skipIf(!browserInstalled)('typing straight on after Create draft (#1394)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const start = site();

  const so = <R = unknown>(name: string, arg?: unknown): Promise<R> =>
    page.evaluate(([name, arg]) => (globalThis as unknown as { so: Record<string, (a: unknown) => unknown> }).so[name](arg), [
      name,
      arg
    ] as const) as Promise<R>;
  const bodies = () => so<Record<string, string>>('bodies');
  const open = () => so<string | null>('open');
  const toasts = () => so<string[]>('toasts');
  const focused = () => so<string | null>('focused');
  /** Lets the entry being made land in the project, once it has been asked for. */
  async function release() {
    await expect.poll(() => so<boolean>('waiting')).toBe(true);
    await so('release');
  }
  const set = (key: string, value: unknown) =>
    page.evaluate(([key, value]) => ((globalThis as unknown as Record<string, unknown>)[key] = value), [key, value] as const);
  /**
   * The New post form (or New `noun`), opened from the panel's head, or an empty collection's own button in the main
   * list (#5230), with `title` typed in it.
   */
  async function typeTitle(title: string, noun = 'post') {
    await page
      .locator('#panel, #writer .entry-list-empty')
      .getByRole('button', { name: new RegExp(`^(New|Add the first|Write the first) ${noun}$`) })
      .click();
    const field = page.getByLabel(`New ${noun} title`);
    // Focused by the form once it is drawn: typed into only then, so that focus never comes after the Enter that follows.
    await expect.poll(focused).toBe(`New ${noun} title`);
    await field.pressSequentially(title);
  }
  /** While the entry is made: the writer still shows Post 1, as it was, and takes nothing; it says what it waits for. */
  async function waitingFor(note: string) {
    expect(await page.locator('#writer .post-hold').getAttribute('inert')).not.toBeNull();
    expect(await page.locator('#writer .post-opening-note').textContent()).toBe(` ${note}`);
    expect(await page.locator('#writer .post-title-input').inputValue()).toBe('Post 1');
    expect(await page.locator('#writer .post-body').textContent()).toBe('The first post.');
  }
  async function mount(state: ProjectState, post: string | null, collection: string | null) {
    await page.evaluate(
      ([state, post, usage, collection]) =>
        (globalThis as unknown as { mount(s: unknown, p: unknown, u: unknown, c: unknown): void }).mount(state, post, usage, collection),
      [state as unknown, post, assetUsages(state), collection] as const
    );
  }
  const mountBlog = async () => {
    await mount(start, 'en_one', 'posts');
    await page.locator('#writer .post-body p').first().waitFor();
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
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__packs = ${JSON.stringify(listThemes()).replace(/</g, '\\u003c')};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('keeps every key typed after Enter in the title, and puts them in the new post’s text', async () => {
    await mountBlog();
    await typeTitle('Post 2');
    await page.keyboard.press('Enter');
    // Straight on, while the draft is made.
    await page.keyboard.type('MARKER-2', { delay: 20 });
    await waitingFor('Opening “Post 2”…');
    await release();
    await expect.poll(open).toBe('Post 2');
    // Into its text, where typing goes on.
    expect(await focused()).toBe('Post text');
    await page.keyboard.type(' body');
    await expect.poll(bodies).toEqual({ ...BEFORE, 'Post 2': 'MARKER-2 body' });
    expect(await page.locator('#writer .post-opening').count()).toBe(0);
    expect(await page.locator('#writer .post-hold').getAttribute('inert')).toBeNull();
  });

  it('puts what is typed with a click on the writer still showing the last post in the new one, never the last', async () => {
    await mountBlog();
    await typeTitle('Post 2');
    await page.getByRole('button', { name: 'Create draft' }).click();
    // Into the text still on screen, at once, as the draft is made.
    await page.locator('#writer .post-body').click({ force: true });
    await page.keyboard.type('MARKER-3', { delay: 20 });
    await waitingFor('Opening “Post 2”…');
    expect(await focused()).toBe('Text for “Post 2”');
    await release();
    await expect.poll(open).toBe('Post 2');
    await expect.poll(bodies).toEqual({ ...BEFORE, 'Post 2': 'MARKER-3' });
  });

  it('takes corrections and new paragraphs as typed, and a composition once it has ended', async () => {
    await mountBlog();
    await typeTitle('Post 2');
    await page.keyboard.press('Enter');
    await page.keyboard.type('MARKX');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('ER');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Secnd');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.type('o');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    // An IME composition still open when the draft is made: it opens once the composition is committed.
    const cdp = await context.newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: 'にほん', selectionStart: 3, selectionEnd: 3 });
    await release();
    await page.evaluate(() => new Promise((r) => setTimeout(r, 150)));
    expect(await open()).toBe('Post 1');
    await waitingFor('Opening “Post 2”…');
    await cdp.send('Input.insertText', { text: '日本' });
    await expect.poll(open).toBe('Post 2');
    await expect.poll(bodies).toEqual({ ...BEFORE, 'Post 2': 'MARKER\nSecond\n日本' });
  });

  it('shows the writer when a post is made while the open one is previewed, and counts what is typed ahead as unsaved', async () => {
    await mountBlog();
    await so('set', { postView: 'preview' });
    expect(await page.locator('#writer .post-writer').getAttribute('hidden')).not.toBeNull();
    await typeTitle('Post 2');
    await page.keyboard.press('Enter');
    await page.keyboard.type('MARKER-9', { delay: 20 });
    expect(await page.locator('#writer .post-writer').getAttribute('hidden')).toBeNull();
    expect(await focused()).toBe('Text for “Post 2”');
    // Leaving the project meanwhile would say something is not saved yet.
    expect(await so<number>('drafting')).toBeGreaterThan(0);
    await release();
    await expect.poll(open).toBe('Post 2');
    await expect.poll(bodies).toEqual({ ...BEFORE, 'Post 2': 'MARKER-9' });
    await expect.poll(() => so<number>('drafting')).toBe(0);
  });

  it('waits for the new post to be in the project when the answer comes before it', async () => {
    await mountBlog();
    await set('lag', 300);
    await typeTitle('Post 2');
    await page.keyboard.press('Enter');
    await page.keyboard.type('MARKER-7', { delay: 20 });
    await release();
    await expect.poll(open).toBe('Post 2');
    expect(await focused()).toBe('Post text');
    await expect.poll(bodies).toEqual({ ...BEFORE, 'Post 2': 'MARKER-7' });
    expect(await toasts()).toEqual([]);
  });

  it('saves what was typed in the new post when another is chosen before it opens, and says so', async () => {
    await mountBlog();
    await typeTitle('Post 2');
    await page.keyboard.press('Enter');
    await page.keyboard.type('MARKER-4', { delay: 20 });
    // Post 0 chosen in the list while the draft is made: that choice stands.
    await page.locator('#panel [data-post="en_zero"]').click();
    await release();
    await expect.poll(bodies).toEqual({ ...BEFORE, 'Post 2': 'MARKER-4' });
    expect(await open()).toBe('Post 0');
    await expect.poll(toasts).toContain('What you typed is saved in “Post 2”.');
  });

  it('leaves typing in Find where it is, and saves what was typed ahead in the new post, waiting in the list', async () => {
    await mount(longSite(), 'en_one', 'posts');
    await page.locator('#writer .post-body p').first().waitFor();
    await typeTitle('Post 2');
    await page.keyboard.press('Enter');
    await page.keyboard.type('MARKER-8', { delay: 20 });
    const find = page.getByLabel('Find a post by its words, groupings or fields');
    await find.click();
    // A find the new post does not match: opening it would take the find away.
    await page.keyboard.type('oldest');
    await release();
    await expect.poll(bodies).toEqual({ ...BEFORE, ...MORE, 'Post 2': 'MARKER-8' });
    await expect.poll(toasts).toContain('What you typed is saved in “Post 2”.');
    // Find kept its words and its focus, and the post open stays.
    expect(await find.inputValue()).toBe('oldest');
    expect(await focused()).toBe('Find a post by its words, groupings or fields');
    expect(await open()).toBe('Post 1');
    expect(await page.locator('#writer .post-hold').getAttribute('inert')).toBeNull();
  });

  it('says what was typed was not kept when the draft could not be made, and only then', async () => {
    await mountBlog();
    await set('refuse', 'entry.create');
    // Refused with nothing typed for it: only the refusal is said.
    await typeTitle('Post 2');
    await page.keyboard.press('Enter');
    await release();
    await expect.poll(toasts).toContain('That change could not be applied.');
    expect((await toasts()).some((t) => t.includes('was not kept'))).toBe(false);
    // Refused again, with words typed for it.
    await page.getByLabel('New post title').press('Enter');
    await page.keyboard.type('MARKER-6', { delay: 20 });
    await release();
    await expect.poll(toasts).toContain('What you typed for “Post 2” was not kept: it was not made.');
    expect(await bodies()).toEqual(BEFORE);
    expect(await open()).toBe('Post 1');
    // The form keeps its title to try again, and the writer takes typing again.
    expect(await page.getByLabel('New post title').inputValue()).toBe('Post 2');
    expect(await page.locator('#writer .post-hold').getAttribute('inert')).toBeNull();
    expect(await page.locator('#writer .post-opening').count()).toBe(0);
  });

  it('takes nothing into the writer still showing the post while a copy of it is made', async () => {
    await mountBlog();
    await page.locator('#panel [data-post="en_one"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Duplicate as draft' }).click();
    await page.locator('#writer .post-body').click({ force: true });
    await page.keyboard.type('MARKER-5', { delay: 20 });
    await waitingFor('Opening the copy…');
    await release();
    await expect.poll(open).toBe('Post 1 (copy)');
    expect(await bodies()).toEqual({ ...BEFORE, 'Post 1 (copy)': 'The first post.' });
  });

  /** The clipboard, as Copy writes to it: what was last written, kept for the test to read. */
  const stubClipboard = () =>
    page.evaluate(() => {
      const w = globalThis as unknown as { copied: string | null };
      w.copied = null;
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (text: string) => void (w.copied = text) }
      });
    });
  const copied = () => page.evaluate(() => (globalThis as unknown as { copied: string | null }).copied);

  it('saves what is typed in the open post before copying it as Markdown (#3034)', async () => {
    await mountBlog();
    await stubClipboard();
    await set('hold', 'entry.update');
    await page.locator('#writer .post-body p').first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' MARKER-MD', { delay: 10 });
    await page.locator('#panel [data-post="en_one"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Copy as Markdown' }).click();
    // Nothing is copied while the text is still on its way to the project.
    await expect.poll(() => so<boolean>('waiting')).toBe(true);
    expect(await copied()).toBeNull();
    await set('hold', null);
    await so('release');
    await expect.poll(copied).not.toBeNull();
    const text = (await copied())!;
    expect(text).toMatch(/^---\ntitle: "Post 1"\nslug: "post-1"\ndate: "2027-03-02"\ndraft: true\n/);
    expect(text).toContain('\n---\n\nThe first post. MARKER-MD\n');
    expect((await bodies())['Post 1']).toBe('The first post. MARKER-MD');
    expect(await toasts()).toContain('Copied as Markdown.');
  });

  it('copies nothing while the open post has a change it could not save (#3034)', async () => {
    await mountBlog();
    await stubClipboard();
    await set('refuse', 'entry.update');
    await page.locator('#writer .post-body p').first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' UNSAVED', { delay: 10 });
    await page.locator('#panel [data-post="en_one"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Copy as Markdown' }).click();
    await expect
      .poll(toasts)
      .toContain('This entry has a change that could not be saved, so it was not copied. Save it, then copy it again.');
    expect(await copied()).toBeNull();
  });

  it('copies another post without waiting on the open one, saying when the copy fails (#3034)', async () => {
    await mountBlog();
    await stubClipboard();
    await page.locator('#panel [data-post="en_zero"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Copy as Markdown' }).click();
    await expect.poll(copied).toContain('title: "Post 0"');
    expect(await copied()).toContain('\nThe oldest post.\n');
    await page.evaluate(() =>
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('denied')) } })
    );
    await page.locator('#panel [data-post="en_zero"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Copy as Markdown' }).click();
    await expect.poll(toasts).toContain('The Markdown could not be copied. Try again.');
  });

  it('shows every title whole from the list’s options, then two lines again', async () => {
    await mountBlog();
    const list = page.locator('#panel .posts-list');
    const toggle = page.getByRole('menuitemcheckbox', { name: /Show full titles/ });
    expect(await list.getAttribute('class')).not.toContain('full-titles');
    await page.locator('#panel').getByRole('button', { name: 'Posts options' }).click();
    expect(await toggle.getAttribute('aria-checked')).toBe('false');
    await toggle.click();
    await expect.poll(() => list.getAttribute('class')).toContain('full-titles');
    await page.locator('#panel').getByRole('button', { name: 'Posts options' }).click();
    expect(await toggle.getAttribute('aria-checked')).toBe('true');
    await toggle.click();
    await expect.poll(() => list.getAttribute('class')).not.toContain('full-titles');
  });

  it('opens a new record at its first field, with what was typed while it was made', async () => {
    const team = starterCollectionOps(start, 'team')!;
    await mount(run(start, ...team.ops), null, team.collectionId);
    await typeTitle('Ada Potter', 'team member');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Head potter', { delay: 20 });
    await release();
    await expect.poll(open).toBe('Ada Potter');
    const role = page.locator('#writer').getByLabel('Role');
    expect(await role.inputValue()).toBe('Head potter');
    expect(await focused()).toBe('Role');
    // Saved as the field's value once it is left, as typing there is.
    await role.blur();
    await expect
      .poll(async () => (await so<Record<string, Record<string, unknown>>>('values', team.collectionId))['Ada Potter']?.role)
      .toBe('Head potter');
  });

  it('opens a record with fields and text at the top of its form, the text still taking what was typed (#4226)', async () => {
    const projects = starterCollectionOps(start, 'projects')!;
    await mount(run(start, ...projects.ops), null, projects.collectionId);
    await typeTitle('Harbour Mural', 'project');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Painted over a summer', { delay: 20 });
    await release();
    await expect.poll(open).toBe('Harbour Mural');
    // What was typed is in the text, which keeps the focus it was typed in; no field took any of it.
    expect(await page.locator('#writer .post-body').innerText()).toContain('Painted over a summer');
    for (const f of await page.locator('#writer .post-record .entry-value :is(input, textarea)').all())
      expect(await f.inputValue()).not.toContain('Painted over');
  });

  it('focuses the first field of a record with fields and text when nothing was typed (#4226)', async () => {
    const projects = starterCollectionOps(start, 'projects')!;
    await mount(run(start, ...projects.ops), null, projects.collectionId);
    await typeTitle('Harbour Mural', 'project');
    await page.keyboard.press('Enter');
    await release();
    await expect.poll(open).toBe('Harbour Mural');
    await expect.poll(focused).toBe('Client');
    expect(await page.locator('#writer .post-body').innerText()).not.toContain('Painted');
  });

  it('offers first-collection starters once in the centre for the host, without repeating the instruction in the sidebar', async () => {
    const empty = createStarterState('business', 'Riverside Studio', false);
    await mount(empty, null, null);
    // Full starter set and collection explanation live in the centre alone.
    for (const id of ['posts', 'team', 'projects', 'testimonials'])
      expect(await page.locator(`#writer [data-starter="${id}"]`).count(), id).toBe(1);
    expect(
      await page
        .locator('#writer')
        .getByRole('button', { name: /Custom collection/ })
        .count()
    ).toBe(1);
    expect(await page.locator('#panel [data-starter]').count()).toBe(0);
    expect(
      await page
        .locator('#panel')
        .getByRole('button', { name: /Custom collection/ })
        .count()
    ).toBe(0);
    expect(await page.locator('[role="group"][aria-label="Add a collection"]').count()).toBe(1);
    expect(
      await page
        .locator('#writer')
        .getByText(/A collection is a list of entries your site shows/)
        .count()
    ).toBe(1);
    expect(
      await page
        .locator('#panel')
        .getByText(/A collection is a list of entries your site shows/)
        .count()
    ).toBe(0);
    expect(await page.getByText(/Add a collection in the Content list/).count()).toBe(0);
    // The sidebar keeps its header, neutral empty status and host-only Import action.
    expect(await page.locator('#panel [data-testid="posts-import"]').count()).toBe(1);
    expect(await page.locator('#panel').textContent()).toContain('No collections yet.');
    // Returning from Custom collection restores focus to the Custom collection button itself.
    await page
      .locator('#writer')
      .getByRole('button', { name: /Custom collection/ })
      .click();
    await page.locator('#writer form[aria-label="New collection"]').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#writer [data-starter="posts"]').waitFor();
    expect(await so<string | null>('focusedButton')).toContain('Custom collection…');
    // Activating a starter via keyboard creates the collection, selects it, and hands focus to its first-entry action, in
    // the main list, which owns an empty collection's actions (#5230).
    await page.locator('#writer [data-starter="posts"]').focus();
    await page.keyboard.press('Enter');
    await expect.poll(async () => Object.keys((await so<{ state: ProjectState }>('snapshot')).state.collections)).toEqual(['posts']);
    expect(await so<string | null>('contentCollection')).toBe('posts');
    expect(await menuLinksTo('posts')).toEqual({ header: ['Blog'], footer: ['Blog'] });
    await expect.poll(() => so<string | null>('focusedButton')).toBe('Write the first post');
    // Custom collection creation from an empty project saves and selects the new collection.
    await mount(empty, null, null);
    await page
      .locator('#writer')
      .getByRole('button', { name: /Custom collection/ })
      .click();
    await page.locator('#writer').getByLabel('Name').fill('Workshops');
    await page.locator('#writer').getByRole('button', { name: 'Create collection' }).click();
    await expect.poll(async () => Object.keys((await so<{ state: ProjectState }>('snapshot')).state.collections)).toEqual(['workshops']);
    expect(await so<string | null>('contentCollection')).toBe('workshops');
  });

  it('opens Add a collection in the centre from Content, and Cancel and Escape go back to its button (#5231)', async () => {
    await mount(start, null, 'posts');
    await so('set', { contentIndex: true });
    const add = page.locator('#panel .posts-head-add');
    const chooser = page.locator('#writer [role="group"][aria-label="Add a collection"]');
    const placeholder = page.locator('#writer').getByText('Choose a collection to see its entries.');
    const focusedStarter = () => so<string | null>('focusedStarter');
    const addFocused = () => so<boolean>('focusedAdd');
    await placeholder.waitFor();
    for (const leave of ['Escape', 'Cancel', 'toggle', 'custom Escape'] as const) {
      await add.click();
      await chooser.waitFor();
      // The starters take the wide centre, in place of its placeholder; the sidebar keeps its collections.
      expect(await page.locator('#writer [data-starter="team"]').count()).toBe(1);
      expect(await page.locator('#panel [data-starter]').count()).toBe(0);
      expect(await page.locator('#panel [data-collection="posts"]').count()).toBe(1);
      expect(await placeholder.count()).toBe(0);
      expect(await add.getAttribute('aria-expanded')).toBe('true');
      await expect.poll(focusedStarter).toBe('team');
      if (leave === 'custom Escape') {
        // From the custom form too, one Escape closes it.
        await page
          .locator('#writer')
          .getByRole('button', { name: /Custom collection/ })
          .click();
        await page.locator('#writer').getByLabel('Name').fill('Events');
        await page.keyboard.press('Escape');
      } else if (leave === 'Escape') await page.keyboard.press('Escape');
      else if (leave === 'Cancel') await page.locator('#writer').getByRole('button', { name: 'Cancel' }).click();
      else await add.click();
      await chooser.waitFor({ state: 'detached' });
      await placeholder.waitFor();
      expect(await add.getAttribute('aria-expanded'), leave).toBe('false');
      await expect.poll(addFocused, { message: leave }).toBe(true);
    }
    // A starter chosen there makes the collection and shows it.
    await add.click();
    await page.locator('#writer [data-starter="team"]').click();
    await expect.poll(() => so<string | null>('contentCollection')).toBe('team');
    await chooser.waitFor({ state: 'detached' });
    // Its entries, not the collections above them.
    expect(await so<boolean>('contentIndex')).toBe(false);
    await expect.poll(() => so<string | null>('focusedButton')).toMatch(/first/);
  });

  it('lets go of an entry left open at Content, once saved, to show Add a collection in its place (#5231)', async () => {
    await mountBlog();
    const text = page.locator('#writer .post-body p').first();
    await text.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' More words.');
    await so('set', { contentIndex: true });
    const add = page.locator('#panel .posts-head-add');
    const chooser = page.locator('#writer [role="group"][aria-label="Add a collection"]');
    await add.click();
    await chooser.waitFor();
    // The entry is saved and closed, never kept out of sight behind the chooser.
    expect(await open()).toBeNull();
    expect(await text.count()).toBe(0);
    expect((await bodies())['Post 1']).toBe('The first post. More words.');
    await page.keyboard.press('Escape');
    await chooser.waitFor({ state: 'detached' });
    await page.locator('#writer').getByText('Choose a collection to see its entries.').waitFor();
  });

  it('keeps the entry open when the author goes elsewhere while it saves for Add a collection (#5231)', async () => {
    await mountBlog();
    const text = page.locator('#writer .post-body p').first();
    await text.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Held words.');
    await so('set', { contentIndex: true });
    await set('hold', 'entry.update');
    await page.locator('#panel .posts-head-add').click();
    await expect.poll(() => so<boolean>('waiting')).toBe(true);
    await so('set', { leftTab: 'pages' });
    await so('release');
    await expect.poll(bodies).toMatchObject({ 'Post 1': 'The first post. Held words.' });
    // Pages stays, and the entry is still the one open, with no chooser waiting for Content.
    expect(await so<string | null>('open')).toBe('Post 1');
    await so('set', { leftTab: 'posts' });
    await text.waitFor();
    expect(await page.locator('#writer [role="group"][aria-label="Add a collection"]').count()).toBe(0);
  });

  it('lets Add a collection, clicked after Preview while the entry saves, win over it (#5231)', async () => {
    await mountBlog();
    const text = page.locator('#writer .post-body p').first();
    await text.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Later words.');
    await so('set', { contentIndex: true });
    await set('hold', 'entry.update');
    await page.locator('#writer .post-preview-btn').click();
    await expect.poll(() => so<boolean>('waiting')).toBe(true);
    await page.locator('#panel .posts-head-add').click();
    await so('release');
    // The later click takes the writer's pane: the chooser shows, and the preview never starts.
    await page.locator('#writer [role="group"][aria-label="Add a collection"]').waitFor();
    expect(await so<string>('view')).toBe('write');
    expect(await open()).toBeNull();
    expect((await bodies())['Post 1']).toBe('The first post. Later words.');
  });

  it('keeps an entry open at Content, and Add a collection closed, while its text cannot be saved (#5231)', async () => {
    await mountBlog();
    await set('refuse', 'entry.update');
    const text = page.locator('#writer .post-body p').first();
    await text.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Unsaved words.');
    await so('set', { contentIndex: true });
    await page.locator('#panel .posts-head-add').click();
    await expect
      .poll(toasts)
      .toContain('The entry you are writing has a change that is not saved yet, so it stays open. See the note beside it.');
    expect(await open()).toBe('Post 1');
    expect(await page.locator('#writer [role="group"][aria-label="Add a collection"]').count()).toBe(0);
    expect(await text.innerText()).toBe('The first post. Unsaved words.');
    expect(await page.locator('#panel .posts-head-add').getAttribute('aria-expanded')).toBe('false');
  });

  it('leaves a newer Add a collection alone when a collection asked for from a closed one lands (#5231)', async () => {
    await mount(start, null, 'posts');
    await so('set', { contentIndex: true });
    await set('holdCollection', true);
    const add = page.locator('#panel .posts-head-add');
    const chooser = page.locator('#writer [role="group"][aria-label="Add a collection"]');
    // Closed while its collection is made: the collection is listed, and nothing is opened for it.
    await add.click();
    await page.locator('#writer [data-starter="projects"]').click();
    await expect.poll(() => so<boolean>('waiting')).toBe(true);
    await page.locator('#writer').getByRole('button', { name: 'Cancel' }).click();
    await chooser.waitFor({ state: 'detached' });
    await release();
    await expect.poll(async () => Object.keys((await so<{ state: ProjectState }>('snapshot')).state.collections)).toContain('projects');
    await page.locator('#panel [data-collection="projects"]').waitFor();
    expect(await so<string | null>('contentCollection')).toBe('posts');
    expect(await so<boolean>('contentIndex')).toBe(true);
    // Closed and opened again: the newer one stays.
    await add.click();
    await page.locator('#writer [data-starter="team"]').click();
    await expect.poll(() => so<boolean>('waiting')).toBe(true);
    await page.locator('#writer').getByRole('button', { name: 'Cancel' }).click();
    await chooser.waitFor({ state: 'detached' });
    await add.click();
    await chooser.waitFor();
    await page
      .locator('#writer')
      .getByRole('button', { name: /Custom collection/ })
      .click();
    await page.locator('#writer').getByLabel('Name').fill('Events');
    await release();
    await expect.poll(async () => Object.keys((await so<{ state: ProjectState }>('snapshot')).state.collections)).toContain('team');
    // The new chooser, with what is typed in it, stays; the Content level stays where it was.
    expect(await page.locator('#writer').getByLabel('Name').inputValue()).toBe('Events');
    expect(await so<string | null>('contentCollection')).toBe('posts');
    expect(await add.getAttribute('aria-expanded')).toBe('true');
  });

  /** The centre's Custom collection form, over a site with no collections, with `name` typed in it. */
  async function customForm(name: string, state = createStarterState('business', 'Riverside Studio', false)) {
    await mount(state, null, null);
    const writer = page.locator('#writer');
    await writer.getByRole('button', { name: /Custom collection/ }).click();
    await writer.getByLabel('Name').fill(name);
    return writer.locator('form[aria-label="New collection"]');
  }
  /** The header's and the footer's links to a collection's index, by their words, once the collection is made. */
  async function menuLinksTo(collectionId: string) {
    await expect.poll(() => so<string | null>('contentCollection')).toBe(collectionId);
    const { state } = await so<{ state: ProjectState }>('snapshot');
    const to = (menu: ReturnType<typeof shellMenu>) =>
      ((menu!.node.props.links ?? []) as { label: string; link: { type: string; target: string } }[])
        .filter((l) => l.link.type === 'collection' && l.link.target === collectionId)
        .map((l) => l.label);
    return { header: to(headerMenu(state)), footer: to(shellMenu(state, 'footer')) };
  }

  it('offers a custom collection with pages a link named after it, ticked (#4128)', async () => {
    const form = await customForm('Events');
    const offer = form.getByRole('checkbox', { name: /link to the/ });
    // Records have no pages unless asked for, so there is no index to link to.
    expect(await offer.count()).toBe(0);
    await form.getByRole('checkbox', { name: /a page of its own/ }).check();
    const named = form.getByRole('checkbox', { name: 'Add an Events link to the header menu and footer links', exact: true });
    expect(await named.isChecked()).toBe(true);
    await form.getByRole('button', { name: 'Create collection' }).click();
    expect(await menuLinksTo('events')).toEqual({ header: ['Events'], footer: ['Events'] });
    expect(await toasts()).toEqual([]);
  });

  it('asks for no link for a custom collection without pages (#4128)', async () => {
    const form = await customForm('Spaces');
    await form.getByRole('button', { name: 'Create collection' }).click();
    expect(await menuLinksTo('spaces')).toEqual({ header: [], footer: [] });
    // Asked for, the link would be refused for want of an index, and said so.
    expect(await toasts()).toEqual([]);
  });

  it('offers articles the link at once, and adds none once unticked (#4128)', async () => {
    // Articles always have pages.
    const form = await customForm('News');
    await form.getByRole('radio', { name: /An article/ }).click();
    await form.getByRole('checkbox', { name: 'Add a News link to the header menu and footer links' }).uncheck();
    await form.getByRole('button', { name: 'Create collection' }).click();
    expect(await menuLinksTo('news')).toEqual({ header: [], footer: [] });
  });

  it('offers a custom collection the one menu that has room (#4128)', async () => {
    const empty = createStarterState('business', 'Riverside Studio', false);
    const menu = headerMenu(empty)!;
    const full = Array.from({ length: menu.schema.maxTopLevel! }, (_, i) => ({
      label: `Link ${i + 1}`,
      link: { type: 'page', target: empty.site.homePageId }
    }));
    const state = run(empty, {
      type: 'instance.setProp',
      owner: { kind: 'shell', id: 'header' },
      nodeId: menu.node.id,
      prop: 'links',
      value: full
    });
    const form = await customForm('Events', state);
    await form.getByRole('checkbox', { name: /a page of its own/ }).check();
    expect(await form.getByRole('checkbox', { name: 'Add an Events link to the footer links', exact: true }).isChecked()).toBe(true);
    await form.getByRole('button', { name: 'Create collection' }).click();
    expect(await menuLinksTo('events')).toEqual({ header: [], footer: ['Events'] });
    expect(await toasts()).toEqual([]);
  });

  it('says when an offered menu couldn’t take a custom collection’s link (#4128)', async () => {
    const state = structuredClone(createStarterState('business', 'Riverside Studio', false));
    // Header link labels too short for the name: the menu has room, and its rows can't hold the link.
    (headerMenu(state)!.schema.fields.label as { maxLength?: number }).maxLength = 8;
    const form = await customForm('Exhibitions', state);
    await form.getByRole('radio', { name: /An article/ }).click();
    await form.getByRole('button', { name: 'Create collection' }).click();
    await expect
      .poll(toasts)
      .toEqual([
        'Added the Exhibitions collection. Added the Exhibitions link to the footer links. It could not join the header menu. A menu can’t take a link when it is full or locked, shows links from somewhere else, or allows only labels shorter than this one.'
      ]);
  });

  it('shows one host-only message in the centre for live-session guests and read-only projects with no collections', async () => {
    const empty = createStarterState('business', 'Riverside Studio', false);
    for (const role of ['collaborator', 'copy-editor'] as const) {
      await mount(empty, null, null);
      const snap = await so<Record<string, unknown>>('snapshot');
      await so('set', {
        snapshot: { ...snap, workspaceKey: 'remote:join-1' },
        remote: { phase: 'admitted', joinId: 'join-1', role, projectName: 'Riverside Studio', participants: [] }
      });
      expect(await page.locator('#writer').textContent()).toContain(
        'The host’s project has no collections yet. Only the host can add one.'
      );
      expect(await page.getByText('The host’s project has no collections yet. Only the host can add one.').count()).toBe(1);
      expect(await page.locator('[data-starter]').count()).toBe(0);
      expect(await page.getByRole('button', { name: /Custom collection/ }).count()).toBe(0);
      expect(await page.locator('[data-testid="posts-import"]').count()).toBe(0);
    }
    // A local project open read-only offers no collection starters or Import.
    await mount(empty, null, null);
    const snap = await so<Record<string, unknown>>('snapshot');
    await so('set', {
      snapshot: { ...snap, readOnly: { reason: 'This folder is read-only.', canUnlock: false } }
    });
    expect(await page.locator('#writer').textContent()).toContain('This folder is read-only.');
    expect(await page.locator('[data-starter]').count()).toBe(0);
    expect(await page.getByRole('button', { name: /Custom collection/ }).count()).toBe(0);
    expect(await page.locator('[data-testid="posts-import"]').count()).toBe(0);
  });

  it('ignores a first-collection commit that lands after switching to another project', async () => {
    const empty = createStarterState('business', 'Riverside Studio', false);
    await mount(empty, null, null);
    await set('holdCollection', true);
    await page.locator('#writer [data-starter="posts"]').click();
    await expect.poll(() => so<boolean>('waiting')).toBe(true);
    // Switch to another project opening before the commit answers.
    const other = createStarterState('business', 'Other Studio', false);
    await so('set', {
      snapshot: {
        workspaceKey: 'other',
        dir: '/other',
        state: other,
        assetUsage: {},
        missingAssets: [],
        revision: 1,
        history: { canUndo: false, canRedo: false, entries: [] },
        readOnly: null
      },
      contentCollection: null,
      post: null
    });
    await release();
    await page.waitForTimeout(50);
    expect((await so<{ workspaceKey: string }>('snapshot')).workspaceKey).toBe('other');
    expect(await page.locator('#writer [data-starter="posts"]').count()).toBe(1);
    expect(await so<string | null>('contentCollection')).toBeNull();
    expect(await toasts()).toEqual([]);
  });
});
