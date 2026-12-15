/**
 * Several posts picked in the Content list and changed together (#1507), in the real Content panel and store in a real
 * browser over a stand-in for the preload bridge that applies edits with the engine: Shift+click picks a range and
 * Cmd+click one more, as in a file manager, Select all picks what a filter shows, and the picked posts are added to the
 * next publish, filed under a category or deleted, each with one question at most and as one change.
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
import { appCss, controlHeights } from './control-heights';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://posts-bulk.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostsPanel } from ${src('renderer/src/panels/PostsPanel')};`,
  `import { ConfirmHost } from ${src('renderer/src/components/ConfirmDialog')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { applyOperations } from ${src('pipeline/apply')};`,
  // `extra` goes into the snapshot: its publishing status (#3068).
  'window.mount = (state, assetUsage, extra) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null, ...extra }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: null, postView: 'write', contentCollection: 'posts'",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h(PostsPanel), h(ConfirmHost))));",
  '};',
  // Main's side of an edit: checked against the revision it was planned for, applied by the engine, the project sent on.
  'window.edit = async (batch) => {',
  '  window.batches.push(batch.operations);',
  '  const s = useStore.getState().snapshot;',
  "  if (batch.expectedRevision !== undefined && batch.expectedRevision !== s.revision) return { ok: false, revision: s.revision, error: { code: 'STALE_REVISION', message: 'Stale' } };",
  '  let r;',
  "  try { r = applyOperations(s.state, batch.operations); } catch (e) { return { ok: false, revision: s.revision, error: { code: 'VALIDATION_FAILED', message: e.message } }; }",
  '  const revision = s.revision + 1;',
  '  useStore.setState({ snapshot: { ...s, state: r.state, revision } });',
  // With History entries when a test asks, so a notice's Undo is offered.
  "  return { ok: true, revision, results: r.results, ...(window.entryIds ? { entryId: 'h' + revision, workspaceKey: s.workspaceKey } : {}) };",
  '};',
  'window.so = {',
  '  notices: () => useStore.getState().toasts.map((t) => ({ text: t.text, action: t.action?.label ?? null })),',
  '  entryIds: () => { window.entryIds = true; },',
  '  snapshot: () => useStore.getState().snapshot,',
  '  toasts: () => useStore.getState().toasts.map((t) => t.text),',
  // Another edit landing while the dialog is open, as a save or the assistant's would.
  '  apply: (operations) => window.edit({ operations }),',
  '  batches: () => window.batches,',
  '  setPost: (post) => useStore.setState({ post }),',
  // The main list shows the entries, so this sidebar shows the working set’s scopes.
  "  showScopes: () => useStore.setState({ entryListShown: 'w' })",
  '};'
].join('\n');

/** The preload bridge: edits go through `edit` above. */
const BRIDGE = `
  window.batches = [];
  window.refuse = null;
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
        name: 'posts-bulk',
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

/** A blog of five posts, newest first: two published, three drafts, one draft linked from a published post. */
function blog(): ProjectState {
  return run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'News', termId: 'news' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_one', title: 'One', publishedAt: '2026-05-01', draft: false },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_two', title: 'Two', publishedAt: '2026-04-01' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_three', title: 'Three', publishedAt: '2026-03-01' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_four', title: 'Four', publishedAt: '2026-02-01', draft: false },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_five', title: 'Five', publishedAt: '2026-01-01' },
    {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_four',
      body: [{ type: 'p', spans: [{ text: 'See ' }, { text: 'five', link: { type: 'entry', target: 'en_five' } }] }]
    }
  );
}

describe.skipIf(!browserInstalled)('picking several posts and changing them together (#1507)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  const so = <R = unknown>(name: string, arg?: unknown): Promise<R> =>
    page.evaluate(([name, arg]) => (globalThis as unknown as { so: Record<string, (a: unknown) => unknown> }).so[name](arg), [
      name,
      arg
    ] as const) as Promise<R>;
  const project = async () => (await so<{ state: ProjectState }>('snapshot')).state;
  async function mount(state: ProjectState, extra: Record<string, unknown> = {}) {
    await page.evaluate(
      ([state, usage, extra]) => (globalThis as unknown as { mount(s: unknown, u: unknown, e: unknown): void }).mount(state, usage, extra),
      [state as unknown, assetUsages(state), extra] as const
    );
  }
  const row = (title: string) => page.getByRole('option', { name: new RegExp(`^${title}\\b`) });
  const selected = () =>
    page
      .locator('[role="option"][aria-selected="true"]')
      .evaluateAll((els) => els.map((e) => (e as unknown as { dataset: Record<string, string> }).dataset.post));
  /** The picked posts' actions, from the bar above the list. */
  async function action(name: string | RegExp) {
    await page.getByTestId('posts-bulk-actions').click();
    await page.getByRole('menuitem', { name }).click();
  }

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
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('picks a range with Shift+click and one more or one less with Cmd+click, keeping the open post apart', async () => {
    await mount(blog());
    await so('setPost', { collectionId: 'posts', entryId: 'en_one' });
    // Until something is picked, the open post is the list's selection.
    await expect.poll(selected).toEqual(['en_one']);
    expect(await page.getByRole('listbox').getAttribute('aria-multiselectable')).toBe('true');
    await row('Three').click({ modifiers: ['Shift'] });
    await expect.poll(selected).toEqual(['en_one', 'en_two', 'en_three']);
    // Actions and Clear share one height (#3389).
    const styles = await page.addStyleTag({ content: appCss('panels/PostsPanel.css') });
    expect(await controlHeights(page.locator('.posts-picked'))).toEqual([26, 26]);
    await styles.evaluate((el) => (el as unknown as { remove: () => void }).remove());
    await row('Five').click({ modifiers: ['Meta'] });
    await row('Two').click({ modifiers: ['Meta'] });
    await expect.poll(selected).toEqual(['en_one', 'en_three', 'en_five']);
    // The open post stays open, marked as the current one, and nothing was changed or opened.
    expect(await row('One').getAttribute('aria-current')).toBe('true');
    expect(await page.getByRole('group', { name: '3 posts selected' }).textContent()).toContain('3 selected');
    expect(await so<unknown[]>('batches')).toEqual([]);
    // Shift+click again runs from the anchor, the row last Cmd+clicked, in place of what was picked.
    await row('Four').click({ modifiers: ['Shift'] });
    await expect.poll(selected).toEqual(['en_two', 'en_three', 'en_four']);
    // The open post, no longer picked, is still the one marked open.
    expect(await row('One').getAttribute('aria-current')).toBe('true');
    expect(await row('Two').getAttribute('aria-current')).toBe(null);
    // Escape lets go of them, and the open post is the selection again.
    await row('Three').press('Escape');
    await expect.poll(selected).toEqual(['en_one']);
    expect(await page.getByRole('group', { name: /selected/ }).count()).toBe(0);
  });

  it('picks from the keyboard: Shift+Down for a range, Cmd+Space for one more, Cmd+A for all shown', async () => {
    await mount(blog());
    await row('Two').focus();
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Shift+ArrowDown');
    await expect.poll(selected).toEqual(['en_two', 'en_three', 'en_four']);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Meta+Space');
    await expect.poll(selected).toEqual(['en_two', 'en_three', 'en_four', 'en_five']);
    await page.keyboard.press('Shift+ArrowUp');
    await expect.poll(selected).toEqual(['en_four', 'en_five']);
    await page.keyboard.press('Meta+a');
    await expect.poll(selected).toEqual(['en_one', 'en_two', 'en_three', 'en_four', 'en_five']);
  });

  it('selects all a filter shows, adds them to the next publish as one change, and leaves the posts it hides alone', async () => {
    await mount(blog());
    await page.getByRole('radio', { name: /Drafts/ }).click();
    await page.getByTestId('collection-options-posts').click();
    await page.getByRole('menuitem', { name: /Select all 3 shown/ }).click();
    await expect.poll(selected).toEqual(['en_two', 'en_three', 'en_five']);
    await action('Add to next publish');
    await expect
      .poll(async () => Object.values((await project()).collections.posts.entries).filter((e) => e.draft !== false).length)
      .toBe(0);
    expect(await so<unknown[]>('batches')).toEqual([
      [
        { type: 'entry.update', collectionId: 'posts', entryId: 'en_two', draft: false },
        { type: 'entry.update', collectionId: 'posts', entryId: 'en_three', draft: false },
        { type: 'entry.update', collectionId: 'posts', entryId: 'en_five', draft: false }
      ]
    ]);
    expect((await so<string[]>('toasts')).join(' ')).toContain('Added 3 posts to the next publish');
  });

  it.each([
    [
      'the next site publish, with no host bound',
      {},
      'they are included in the next site publish',
      'the next time you publish the site',
      'in the next site publish'
    ],
    [
      'the bound site the next time it is published to (#3068)',
      {
        publishStatus: {
          state: 'changes',
          by: 'host',
          host: 'Netlify',
          site: 'bookshop.netlify.app',
          address: 'https://bookshop.netlify.app/',
          hostTarget: {
            bindingId: 'hb_0123456789abcdef01234567',
            host: 'Netlify',
            site: 'bookshop.netlify.app',
            provider: 'netlify',
            state: 'changes'
          }
        }
      },
      'they go live the next time you publish to bookshop.netlify.app',
      'the next time you publish to bookshop.netlify.app',
      'in the next publish to bookshop.netlify.app'
    ]
  ])('says picked posts added to the next publish or moved to drafts reach %s, keeping Undo', async (_, extra, added, at, inNext) => {
    const s = blog();
    s.collections.posts.entries.en_two.publishedAt = '2099-01-01';
    await mount(s, extra);
    await so('entryIds');
    await page.getByRole('radio', { name: /Drafts/ }).click();
    await page.getByTestId('collection-options-posts').click();
    await page.getByRole('menuitem', { name: /Select all 3 shown/ }).click();
    await expect.poll(selected).toHaveLength(3);
    await action('Add to next publish');
    const ask = page.getByRole('dialog', { name: 'Add 3 posts to the next publish?' });
    await ask.getByText(`added now, it is included ${inNext}.`, { exact: false }).waitFor();
    await ask.getByRole('button', { name: 'Add them now' }).click();
    await expect.poll(() => so('notices')).toEqual([{ text: `Added 3 posts to the next publish: ${added}.`, action: 'Undo' }]);
    await page.getByRole('radio', { name: /Ready/ }).click();
    await page.getByTestId('collection-options-posts').click();
    await page.getByRole('menuitem', { name: /Select all \d+ shown/ }).click();
    await action('Move to drafts');
    const moved = async () => (await so<Array<{ text: string; action: string | null }>>('notices')).find((t) => t.text.startsWith('Moved'));
    await expect.poll(moved).toMatchObject({ action: 'Undo' });
    expect((await moved())!.text).toMatch(/^Moved \d+ posts to drafts: they come off the website /);
    expect((await moved())!.text.endsWith(` ${at}.`)).toBe(true);
  });

  it('a filter that hides picked posts lets go of them, so nothing hidden is changed', async () => {
    await mount(blog());
    await row('One').click({ modifiers: ['Meta'] });
    await row('Two').click({ modifiers: ['Meta'] });
    await page.getByRole('radio', { name: /Drafts/ }).click();
    await expect.poll(selected).toEqual(['en_two']);
    await page.getByRole('radio', { name: /All/ }).click();
    await expect.poll(selected).toEqual(['en_two']);
  });

  it('deletes the picked posts with one question and one change, and keeps the one that is linked to picked', async () => {
    await mount(blog());
    await row('Two').click({ modifiers: ['Meta'] });
    await row('Five').click({ modifiers: ['Shift'] });
    await action('Delete 4 posts…');
    const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await expect.poll(() => dialog.textContent()).toContain('Delete 3 posts?');
    expect(await dialog.textContent()).toContain('One stays: “Five” is linked to or named elsewhere.');
    await dialog.getByRole('button', { name: 'Delete 3 posts' }).click();
    await expect.poll(async () => Object.keys((await project()).collections.posts.entries).sort()).toEqual(['en_five', 'en_one']);
    expect(await so<unknown[]>('batches')).toHaveLength(1);
    // Five is still picked, to delete on its own and choose what takes its place.
    await expect.poll(selected).toEqual(['en_five']);
    expect((await so<string[]>('toasts')).join(' ')).toContain('Deleted 3 posts');
  });

  it('files the picked posts under a category from the dialog, in one change', async () => {
    const s = blog();
    s.collections.posts.entries.en_one.terms = { categories: ['news'] };
    await mount(s);
    await row('One').click({ modifiers: ['Meta'] });
    await row('Two').click({ modifiers: ['Meta'] });
    await action(/Categories and tags/);
    const dialog = page.getByRole('dialog', { name: /Categories and tags of 2 posts/ });
    const news = dialog.getByRole('checkbox', { name: 'News' });
    // One of the two is filed under it: part-checked.
    const mixed = () => news.evaluate((el) => (el as unknown as { indeterminate: boolean }).indeterminate);
    expect(await mixed()).toBe(true);
    // On for both, off for both, then back to as it is: Apply has nothing to do.
    await news.click();
    expect([await news.isChecked(), await mixed()]).toEqual([true, false]);
    await news.click();
    expect([await news.isChecked(), await mixed()]).toEqual([false, false]);
    await news.click();
    expect(await mixed()).toBe(true);
    expect(await dialog.getByRole('button', { name: 'Apply' }).isDisabled()).toBe(true);
    await news.click();
    await dialog.getByRole('button', { name: 'Apply' }).click();
    await expect.poll(async () => (await project()).collections.posts.entries.en_two.terms?.categories).toEqual(['news']);
    expect(await so<unknown[]>('batches')).toEqual([
      [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_two', terms: { categories: ['news'] } }]
    ]);
    // Now every one is: clearing it takes both out.
    await action(/Categories and tags/);
    await dialog.getByRole('checkbox', { name: 'News' }).click();
    await dialog.getByRole('button', { name: 'Apply' }).click();
    await expect
      .poll(async () => {
        const p = await project();
        return [p.collections.posts.entries.en_one.terms?.categories ?? [], p.collections.posts.entries.en_two.terms?.categories ?? []];
      })
      .toEqual([[], []]);
  });

  it('a plain click opens the post and lets go of the picked ones', async () => {
    await mount(blog());
    await row('One').click({ modifiers: ['Meta'] });
    await row('Two').click({ modifiers: ['Meta'] });
    // Even on a picked row.
    await row('Two').click();
    // The open post is the selection again once it opens.
    await expect.poll(selected).toEqual(['en_two']);
    expect(await row('Two').getAttribute('aria-current')).toBe('true');
    expect(await page.getByRole('group', { name: /selected/ }).count()).toBe(0);
  });

  it('deletes nothing when a picked post drops out of the pick while the question is open', async () => {
    await mount(blog());
    await page.getByRole('radio', { name: /Drafts/ }).click();
    await row('Two').click({ modifiers: ['Meta'] });
    await row('Three').click({ modifiers: ['Meta'] });
    await action('Delete 2 posts…');
    const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await expect.poll(() => dialog.textContent()).toContain('Delete 2 posts?');
    // Published meanwhile (as another window or the assistant would): the Drafts filter hides it, and lets go of it.
    await so('apply', [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_three', draft: false }]);
    await expect.poll(selected).toEqual(['en_two']);
    await dialog.getByRole('button', { name: 'Delete 2 posts' }).click();
    await expect.poll(async () => (await so<string[]>('toasts')).join(' ')).toContain('changed meanwhile, so nothing was changed');
    expect(Object.keys((await project()).collections.posts.entries)).toHaveLength(5);
  });

  it('deletes nothing when a link to a picked post lands while the question is open', async () => {
    await mount(blog());
    await row('One').click({ modifiers: ['Meta'] });
    await row('Two').click({ modifiers: ['Meta'] });
    await action('Delete 2 posts…');
    const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await expect.poll(() => dialog.textContent()).toContain('Delete 2 posts?');
    await so('apply', [
      {
        type: 'entry.update',
        collectionId: 'posts',
        entryId: 'en_three',
        body: [{ type: 'p', spans: [{ text: 'two', link: { type: 'entry', target: 'en_two' } }] }]
      }
    ]);
    await dialog.getByRole('button', { name: 'Delete 2 posts' }).click();
    await expect.poll(async () => (await so<string[]>('toasts')).join(' ')).toContain('changed meanwhile, so none was deleted');
    expect(Object.keys((await project()).collections.posts.entries)).toHaveLength(5);
  });

  it('a picked row’s menu offers what is done to them all, and its own commands', async () => {
    await mount(blog());
    await row('Four').click({ modifiers: ['Meta'] });
    await row('Five').click({ modifiers: ['Meta'] });
    await row('Five').click({ button: 'right' });
    const menu = page.getByRole('menu');
    await expect
      .poll(() => menu.getByRole('menuitem').allTextContents())
      .toEqual(
        expect.arrayContaining([
          expect.stringContaining('Delete 2 posts…'),
          expect.stringContaining('Delete post…'),
          expect.stringContaining('Duplicate as draft'),
          expect.stringContaining('Deselect post')
        ])
      );
    await menu.getByRole('menuitem', { name: /Deselect post/ }).click();
    await expect.poll(selected).toEqual(['en_four']);
  });

  it('closes the categories and tags dialog once a post it was for is gone, filing nothing', async () => {
    await mount(blog());
    await row('One').click({ modifiers: ['Meta'] });
    await row('Two').click({ modifiers: ['Meta'] });
    await action(/Categories and tags/);
    const dialog = page.getByRole('dialog', { name: /Categories and tags of 2 posts/ });
    await dialog.getByRole('checkbox', { name: 'News' }).click();
    await so('apply', [{ type: 'entry.remove', collectionId: 'posts', entryId: 'en_two' }]);
    await expect.poll(() => dialog.count()).toBe(0);
    expect((await so<string[]>('toasts')).join(' ')).toContain('picked changed, so nothing was filed');
    expect((await project()).collections.posts.entries.en_one.terms?.categories ?? []).toEqual([]);
  });

  it('lets go of the open post with Cmd+click, so the next Cmd+click picks that post alone', async () => {
    await mount(blog());
    await so('setPost', { collectionId: 'posts', entryId: 'en_one' });
    await expect.poll(selected).toEqual(['en_one']);
    // The open post is the selection until something is picked: Cmd+click on it lets go of it.
    await row('One').click({ modifiers: ['Meta'] });
    await expect.poll(selected).toEqual([]);
    await row('Three').click({ modifiers: ['Meta'] });
    await expect.poll(selected).toEqual(['en_three']);
  });

  it('files posts out of the category the list is filtered by without saying nothing was filed', async () => {
    const s = blog();
    s.collections.posts.entries.en_one.terms = { categories: ['news'] };
    s.collections.posts.entries.en_two.terms = { categories: ['news'] };
    await mount(s);
    await page.getByRole('combobox', { name: 'Filter by categories' }).selectOption({ label: 'News' });
    await row('One').click({ modifiers: ['Meta'] });
    await row('Two').click({ modifiers: ['Meta'] });
    await action(/Categories and tags/);
    const dialog = page.getByRole('dialog', { name: /Categories and tags of 2 posts/ });
    await dialog.getByRole('checkbox', { name: 'News' }).click();
    await dialog.getByRole('button', { name: 'Apply' }).click();
    await expect.poll(() => dialog.count()).toBe(0);
    await expect.poll(async () => (await so<string[]>('toasts')).join(' ')).toContain('Changed the categories and tags of 2 posts');
    expect((await so<string[]>('toasts')).join(' ')).not.toContain('nothing was filed');
  });

  it('narrows the list to a tag from its grouping’s own menu, and finds posts by their text (#2224)', async () => {
    // A sixth post: Find shows once a list has six.
    const s = run(
      blog(),
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Kilns', termId: 'kilns' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_six', title: 'Six', publishedAt: '2025-12-01' }
    );
    s.collections.posts.entries.en_three.terms = { tags: ['kilns'] };
    await mount(s);
    const filter = page.getByRole('combobox', { name: 'Filter by tags' });
    await filter.selectOption({ label: 'Kilns' });
    await expect
      .poll(() =>
        page
          .locator('[role="option"]')
          .evaluateAll((els) => els.map((e) => (e as unknown as { dataset: Record<string, string> }).dataset.post))
      )
      .toEqual(['en_three']);
    await filter.selectOption({ label: 'All tags' });
    // A post found by its own text says so, with the words around them.
    await page.getByLabel('Find a post by its words, groupings or fields').fill('see five');
    await expect
      .poll(() =>
        page
          .locator('[role="option"]')
          .evaluateAll((els) => els.map((e) => (e as unknown as { dataset: Record<string, string> }).dataset.post))
      )
      .toEqual(['en_four']);
    expect(await row('Four').getAttribute('aria-description')).toContain('Text: See five');
    expect(await row('Four').locator('.post-found').textContent()).toBe('See five');
  });

  /** Three posts: Kalk Bay with a garden, Kalk Bay with a garage, Muizenberg with a garden. */
  function homes(): ProjectState {
    const term = (taxonomyId: string, termId: string, label: string) =>
      ({ type: 'collection.createTerm', collectionId: 'posts', taxonomyId, label, termId }) as const;
    const s = run(
      blog(),
      term('categories', 'kalk-bay', 'Kalk Bay'),
      term('categories', 'muizenberg', 'Muizenberg'),
      term('tags', 'garden', 'Garden'),
      term('tags', 'garage', 'Garage')
    );
    s.collections.posts.entries.en_one.terms = { categories: ['kalk-bay'], tags: ['garden'] };
    s.collections.posts.entries.en_two.terms = { categories: ['kalk-bay'], tags: ['garage'] };
    s.collections.posts.entries.en_three.terms = { categories: ['muizenberg'], tags: ['garden'] };
    return s;
  }
  const listed = () =>
    page
      .locator('[role="option"]')
      .evaluateAll((els) => els.map((e) => (e as unknown as { dataset: Record<string, string> }).dataset.post));

  it('narrows by a term of each grouping at once from the list’s menus, and clears one alone (#6199)', async () => {
    await mount(homes());
    const area = page.getByRole('combobox', { name: 'Filter by categories' });
    const amenity = page.getByRole('combobox', { name: 'Filter by tags' });
    await area.selectOption({ label: 'Kalk Bay' });
    await amenity.selectOption({ label: 'Garden' });
    await expect.poll(listed).toEqual(['en_one']);
    await area.selectOption({ label: 'All categories' });
    await expect.poll(listed).toEqual(['en_one', 'en_three']);
    expect(await amenity.inputValue()).toBe('tags/garden');
  });

  it('keeps a choice in each grouping’s own scopes, each counting what it would show (#6199)', async () => {
    await mount(homes());
    await so('showScopes');
    const scope = (grouping: string, name: RegExp) => page.getByRole('radiogroup', { name: grouping }).getByRole('radio', { name });
    const count = async (grouping: string, name: RegExp) => (await scope(grouping, name).textContent())?.trim();
    await scope('Categories', /^Kalk Bay/).click();
    await scope('Tags', /^Garden/).click();
    expect(await scope('Categories', /^Kalk Bay/).getAttribute('aria-checked')).toBe('true');
    expect(await scope('Tags', /^Garden/).getAttribute('aria-checked')).toBe('true');
    // Among the gardens, one is in Muizenberg; among Kalk Bay’s, one has a garage.
    expect(await count('Categories', /^Muizenberg/)).toBe('Muizenberg 1');
    expect(await count('Tags', /^Garage/)).toBe('Garage 1');
    // Another term of a grouping replaces its one choice.
    await scope('Categories', /^Muizenberg/).click();
    expect(await scope('Categories', /^Kalk Bay/).getAttribute('aria-checked')).toBe('false');
    await scope('Categories', /^Any category/).click();
    expect(await scope('Tags', /^Garden/).getAttribute('aria-checked')).toBe('true');
    expect(await count('Categories', /^Any category/)).toBe('Any category 2');
  });
});
