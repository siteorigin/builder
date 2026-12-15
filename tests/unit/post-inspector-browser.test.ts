/**
 * An entry's details beside the writer, in the Inspector (#5309), in the real editor with its own styles: the writer's
 * column holds the title and the text, and the dock the details, Search & sharing and Language, with no placeholder.
 * Putting the dock away keeps writing clear of them and keeps their fields (a field typed in is saved first, for its own
 * entry); showing it again gives the same fields back. A record keeps its own fields under its name.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { RichText } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { run } from './fixtures/seo-site';
// Imported only so a change to these reaches this test through the import graph (test:changed runs the tests a branch's
// changes reach). The page bundles the editor for the browser below.
import '../../src/renderer/src/panels/PostWriter.tsx?raw';
import '../../src/renderer/src/lib/post-inspector.tsx?raw';
import '../../src/renderer/src/panels/Inspector.tsx?raw';
import '../../src/renderer/src/panels/PostsPanel.css?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://post-inspector.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Editor } from ${renderer('Editor')};`,
  `import { setState, useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'window.__store = useStore;',
  'window.__set = setState;',
  'const state = window.__project;',
  'flushSync(() => useStore.setState({',
  "  screen: 'editor', mode: 'edit', pageId: state.site.homePageId, selection: null, rightTab: 'inspect', dockOpen: true, aiOpen: false,",
  "  workspace: 'posts', leftTab: 'posts', post: { collectionId: 'posts', entryId: 'en_one' }, postView: 'write', contentCollection: 'posts',",
  "  settings: { ai: { provider: 'local', models: { local: 'test-model' }, local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} }, sendOnEnter: true }, developerMode: false }, providers: [], conversation: { id: 'c_1', title: 'New', createdAt: '2026-12-01T00:00:00.000Z', messages: [] },",
  "  snapshot: { state, revision: 1, workspaceKey: 'w1', dir: '/project', conflicts: [], recentExports: [], diagnostics: [], recoveryNotes: [], missingAssets: [], history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }",
  '}));',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Editor)));"
].join('\n');

/** The preload bridge: every call answers nothing, and each edit sent to the project is kept for the test. */
const BRIDGE = `
  const any = (called) => new Proxy(function () {}, {
    get: (_, key) => (key === 'platform' ? 'darwin' : key === 'info' ? () => Promise.resolve({ dev: false }) : key === 'then' ? (called ? (ok, fail) => Promise.resolve(undefined).then(ok, fail) : undefined) : typeof key === 'symbol' ? undefined : any(false)),
    apply: () => any(true)
  });
  window.__applied = [];
  const project = new Proxy({}, { get: (_, key) => (key === 'apply' ? (batch) => (window.__applied.push(batch), any(true)) : key === 'then' || typeof key === 'symbol' ? undefined : any(false)) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : key === 'info' ? () => Promise.resolve({ dev: false }) : any(false)) });
`;

async function bundle(): Promise<{ script: string; styles: string }> {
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
        name: 'post-inspector',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the editor did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
const para = (text: string): RichText => [{ type: 'p', spans: [{ text }] }];

describe.skipIf(!browserInstalled)('an entry’s details in the Inspector beside the writer (#5309)', { timeout: 120_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page | null = null;
  let errors: string[] = [];
  const project = run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_one',
      title: 'Spring open studio',
      publishedAt: '2027-03-02',
      body: para('Hello.')
    },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_two',
      title: 'Winter hours',
      publishedAt: '2026-11-14',
      body: para('Short.')
    },
    {
      type: 'collection.create',
      collectionId: 'team',
      kind: 'structured',
      singularName: 'Team member',
      hasBody: false,
      pages: { detail: false, archive: false },
      fields: { role: { type: 'string', label: 'Role' } }
    },
    { type: 'entry.create', collectionId: 'team', entryId: 'en_ana', title: 'Ana' }
  );
  const packs = json(listThemes());

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    page = null;
    // The editor's own errors only: the bridge stand-in answers every call with nothing a caller can use.
    expect(
      errors.filter((e) => !/is not a function|Cannot read properties of undefined|convert object to primitive|is not iterable/i.test(e))
    ).toEqual([]);
    errors = [];
  });

  const open = async (width = 1440) => {
    const context = await browser.newContext({ viewport: { width, height: 860 }, reducedMotion: 'reduce' });
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      if (path !== '/') return route.fulfill({ status: 404, body: '' });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body style="height:100vh;margin:0"><div id="root" style="height:100%"></div><script>${BRIDGE}window.__project = ${json(project)}; window.__packs = ${packs};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('.post-writer-holder .post-body').waitFor();
    return page;
  };

  /** Runs `body` in the page: the tests are type-checked without the DOM's types, so the page's code is a string. */
  const inPage = <T>(body: string) => page!.evaluate<T>(`(async () => { ${body} })()`);
  const set = (p: object) => inPage<void>(`window.__set(${JSON.stringify(p)});`);
  const dockShown = () => inPage<boolean>(`return document.querySelector('#editor-dock').getClientRects().length > 0;`);
  const details = () => page!.locator('#editor-dock .post-entry-details');

  it('shows the open article’s details and Search & sharing in the dock, none of them over the text', async () => {
    await open();
    expect(await dockShown()).toBe(true);
    await expect.poll(() => details().locator('.insp-head h3').innerText()).toBe('Spring open studio');
    // The details and Search & sharing in the dock (Language too, on a site in several); no placeholder.
    for (const section of ['post-details', 'post-seo']) expect(await details().locator(`[data-section="${section}"]`).count()).toBe(1);
    expect(await page!.locator('#editor-dock .insp-workspace-note:visible').count()).toBe(0);
    expect(await details().locator('[data-entry-field="excerpt"] textarea').count()).toBe(1);
    expect(await details().locator('[data-entry-field="author"]').count()).toBe(1);
    // The writer's column: its title and its text, with nothing between them.
    expect(await page!.locator('.post-page [data-section], .post-page [data-entry-field="excerpt"]').count()).toBe(0);
    const between = await inPage<number>(`
      const title = document.querySelector('.post-page .post-title-input').getBoundingClientRect();
      const tools = document.querySelector('.post-page .post-tools').getBoundingClientRect();
      return tools.top - title.bottom;`);
    expect(between).toBeLessThan(80);
  });

  it('leaves a Mac’s Control-E to the field being written in, and opens Publish on Command-E (#6524)', async () => {
    await open();
    const modal = () => inPage<string | null>(`return window.__store.getState().modal?.kind ?? null;`);
    await details().getByRole('button', { name: 'Post details' }).click();
    for (const field of ['#editor-dock [data-entry-field="excerpt"] textarea', '.post-page .post-title-input', '.post-page .post-body']) {
      await page!.locator(field).click();
      await page!.keyboard.press('Control+e');
      await page!.keyboard.press('Control+k');
      expect(await modal(), field).toBeNull();
      expect(await page!.getByRole('dialog').count(), field).toBe(0);
    }
    await page!.locator('.post-page .post-title-input').click();
    await page!.keyboard.press('Meta+e');
    await expect.poll(modal).toBe('export');
  });

  /** Whether an edit of `entryId`'s address to `slug` has been sent to the project. */
  const sentSlug = (entryId: string, slug: string) =>
    inPage<boolean>(
      `return window.__applied.some((b) => b.operations.some((o) => o.type === 'entry.update' && o.entryId === ${JSON.stringify(entryId)} && o.slug === ${JSON.stringify(slug)}));`
    );
  /** Notes whether the dock was still open, and whose entry was open, as the focused field was left. */
  const noteBlur = () =>
    inPage(
      `const el = document.activeElement; el.addEventListener('blur', () => { window.__blurDock = window.__store.getState().dockOpen; window.__blurPost = window.__store.getState().post?.entryId; }, { once: true });`
    );

  it('keeps the details through putting the dock away and showing it again, saving a field typed in first', async () => {
    await open();
    await details().locator('[data-section="post-details"] .section-head').click();
    // The host and the fields in it are the same ones after the dock comes back.
    await inPage(`document.querySelector('#editor-dock .post-entry-details').setAttribute('data-test-kept', '');`);
    const address = details().getByRole('textbox', { name: 'Address' });
    await address.fill('spring-open-studio-2027');
    expect(await address.evaluate((el) => (el as unknown as { matches(s: string): boolean }).matches(':focus'))).toBe(true);
    expect(await sentSlug('en_one', 'spring-open-studio-2027')).toBe(false);
    await noteBlur();
    // Put away by its shortcut while the field still has focus: the field is left, and its address sent, while the
    // dock is still open, and focus goes to the dock's rail button.
    await page!.keyboard.press('Meta+Shift+Backslash');
    expect(await inPage(`return window.__store.getState().dockOpen;`)).toBe(false);
    expect(await inPage(`return window.__blurDock;`)).toBe(true);
    expect(await dockShown()).toBe(false);
    await expect.poll(() => sentSlug('en_one', 'spring-open-studio-2027')).toBe(true);
    await expect.poll(() => inPage<string | null>(`return document.activeElement?.getAttribute('data-rail') ?? null;`)).toBe('inspect');
    // The writer keeps its text, in view.
    expect(await page!.locator('.post-writer-holder .post-body').isVisible()).toBe(true);
    await page!.keyboard.press('Meta+Shift+Backslash');
    expect(await dockShown()).toBe(true);
    expect(await page!.locator('#editor-dock .post-entry-details[data-test-kept]').count()).toBe(1);
    expect(await details().locator('[data-section="post-details"] .section-head').getAttribute('aria-expanded')).toBe('true');
  });

  it('saves a field typed in for its own entry as another opens', async () => {
    await open();
    await details().locator('[data-section="post-details"] .section-head').click();
    const address = details().getByRole('textbox', { name: 'Address' });
    await address.fill('spring-moved');
    await noteBlur();
    await set({ post: { collectionId: 'posts', entryId: 'en_two' } });
    expect(await inPage(`return window.__blurPost;`)).toBe('en_one');
    await expect.poll(() => sentSlug('en_one', 'spring-moved')).toBe(true);
    expect(await sentSlug('en_two', 'spring-moved')).toBe(false);
    await expect.poll(() => details().locator('.insp-head h3').innerText()).toBe('Winter hours');
  });

  it('opens a put-away dock on a field of the details that could not be saved', async () => {
    await open();
    await details().locator('[data-section="post-details"] .section-head').click();
    const excerpt = details().locator('[data-entry-field="excerpt"] textarea');
    await excerpt.fill('x'.repeat(321));
    // Left without moving focus into the dock, whose rail button would take it (and show its tooltip) as it closes.
    await excerpt.evaluate((el) => (el as unknown as { blur(): void }).blur());
    await expect.poll(() => excerpt.getAttribute('aria-invalid')).toBe('true');
    await set({ dockOpen: false });
    expect(await dockShown()).toBe(false);
    await page!.locator('.post-writer-holder').getByRole('button', { name: 'Show the field' }).click();
    await expect.poll(dockShown).toBe(true);
    await expect.poll(() => excerpt.evaluate((el) => (el as unknown as { matches(s: string): boolean }).matches(':focus'))).toBe(true);
    expect(await excerpt.inputValue()).toBe('x'.repeat(321));
  });

  it('opens the dock on the details from the writer’s menu', async () => {
    await open();
    await page!.keyboard.press('Meta+Shift+Backslash');
    expect(await dockShown()).toBe(false);
    await page!.locator('.post-bar').getByRole('button', { name: 'More post actions' }).click();
    await page!.getByRole('menuitem', { name: 'Go to post details' }).click();
    await expect.poll(dockShown).toBe(true);
    await expect
      .poll(() => inPage<boolean>(`return !!document.activeElement?.matches('#editor-dock [data-section="post-details"] .section-head');`))
      .toBe(true);
    expect(await details().locator('[data-section="post-details"] .section-head').getAttribute('aria-expanded')).toBe('true');
  });

  it('ends focus writing to show the details from the writer’s menu', async () => {
    await open();
    await page!.locator('.post-bar').getByRole('button', { name: 'Focus writing', exact: true }).click();
    await expect.poll(dockShown).toBe(false);
    expect(await inPage(`return window.__store.getState().dockOpen;`)).toBe(true);
    await page!.locator('.post-bar').getByRole('button', { name: 'More post actions' }).click();
    await page!.getByRole('menuitem', { name: 'Go to post details' }).click();
    await expect.poll(dockShown).toBe(true);
    expect(await inPage(`return window.__store.getState().focusWriting;`)).toBeNull();
    await expect
      .poll(() => inPage<boolean>(`return !!document.activeElement?.matches('#editor-dock [data-section="post-details"] .section-head');`))
      .toBe(true);
  });

  it('keeps a record’s own fields under its name, its cards and publishing in the dock', async () => {
    await open();
    await set({ post: { collectionId: 'team', entryId: 'en_ana' }, contentCollection: 'team' });
    await expect.poll(() => details().locator('.insp-head h3').innerText()).toBe('Ana');
    expect(await page!.locator('.post-page .post-record [data-entry-value="role"]').count()).toBe(1);
    expect(await details().locator('[data-section="post-record-cards"]').count()).toBe(1);
    expect(await details().locator('[data-section="post-record-publishing"]').count()).toBe(1);
    expect(await page!.locator('.post-page [data-entry-field="excerpt"]').count()).toBe(0);
    // A record without pages has no address to share: no Search & sharing.
    expect(await details().locator('[data-section="post-seo"]').count()).toBe(0);
  });

  it('says what shows there with no entry open', async () => {
    await open();
    await set({ post: null });
    await expect
      .poll(() => page!.locator('#editor-dock .post-inspector .insp-workspace-note').innerText())
      .toBe('Open an entry to see its details here.');
  });
});
