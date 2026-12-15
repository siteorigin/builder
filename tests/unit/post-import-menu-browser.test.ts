/**
 * The post import review offers the blog it makes a link in the header menu (#1509): ticked, only while there is a menu
 * and the import makes the blog, passed on with the import, and what became of it said afterwards. The real dialog and
 * store run in a real browser over a stand-in for the preload bridge.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PostImportMenu, PostImportPreview, PostImportResult } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://post-import-menu.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostImportReviewModal } from ${src('renderer/src/panels/PostImportReview')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { setOpenWriter } from ${src('renderer/src/lib/post-draft')};`,
  // The editor's actions, loaded as the editor loads them: they register how a page is opened (store openPage).
  `import ${src('renderer/src/lib/actions')};`,
  // A writer whose save waits until the test lets it go, saved or not.
  'window.holdWriter = () => { let done; const saving = new Promise((r) => (done = r)); setOpenWriter(() => saving, () => saving); window.releaseWriter = (ok) => done(ok); };',
  'window.mount = (state, preview) => {',
  "  const modal = { kind: 'post-import', opening: 'w', preview };",
  "  flushSync(() => useStore.setState({ screen: 'editor', modal, snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null } }));",
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(PostImportReviewModal, { preview, opening: 'w' })));",
  '};',
  'window.toasts = () => useStore.getState().toasts.map((t) => t.text);',
  'window.post = () => useStore.getState().post;',
  'window.view = () => { const s = useStore.getState(); return { modal: s.modal?.kind ?? null, pageId: s.pageId, post: s.post, leftTab: s.leftTab, postView: s.postView, siteSettingsGroup: s.siteSettingsGroup }; };'
].join('\n');

/** The preload bridge: the import is recorded, and answered with `window.result`. */
const BRIDGE = `
  window.asked = [];
  const answers = { 'project.commitPostImport': (...args) => { window.asked.push(args); return Promise.resolve(window.result); } };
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
        name: 'post-import-menu',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The review did not bundle');
  return chunk.code;
}

const preview = (create: boolean, more: Partial<PostImportPreview> = {}): PostImportPreview => ({
  id: 'review-1',
  kind: 'markdown',
  source: 'posts',
  collection: { id: 'posts', name: 'Posts', route: '/blog/', create },
  posts: [
    {
      title: 'Bread',
      from: '2026-01-02-bread.md',
      route: '/blog/bread/',
      date: '2026-01-02',
      draft: false,
      pictures: 0,
      categories: [],
      tags: [],
      notes: []
    }
  ],
  existing: 0,
  pictures: 0,
  missing: [],
  missingCount: 0,
  newTerms: { categories: [], tags: [] },
  redirects: 0,
  redirectsPending: 0,
  searchSettings: 0,
  pageSearchSettings: 0,
  archiveRedirects: { kept: 0, pending: 0, lost: [] },
  skipped: [],
  oldSiteLinks: [],
  pages: [],
  pageAddresses: { kept: 0, pending: 0, lost: 0 },
  problems: [],
  ...more
});

const BOX = 'Add a Blog link to the header menu';

describe.skipIf(!browserInstalled)('the header link in the post import review (#1509)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const site = createStarterState('business', 'Riverside Studio', false);

  const box = () => page.getByRole('checkbox', { name: BOX });
  const mount = (state: ProjectState, p: PostImportPreview, result: PostImportResult = { ok: true, imported: 1 }) =>
    page.evaluate(
      ([state, p, result]) => {
        const w = globalThis as unknown as { result: unknown; mount(s: unknown, p: unknown): void };
        w.result = result;
        w.mount(state, p);
      },
      [state as unknown, p as unknown, result as unknown] as const
    );
  /** Imports, and what the bridge was asked to add to the menu. */
  async function importing() {
    await page.getByTestId('post-import-confirm').click();
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as { asked: unknown[][] }).asked.length)).toBe(1);
    return page.evaluate(() => (globalThis as unknown as { asked: unknown[][] }).asked[0]);
  }
  const toasts = () => page.evaluate(() => (globalThis as unknown as { toasts(): string[] }).toasts());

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

  it('opens the first post imported into another collection of articles there, with no link offered (#1917)', async () => {
    const notices = applyOperations(site, [
      {
        type: 'collection.create',
        collectionId: 'notices',
        name: 'Notices',
        kind: 'editorial',
        hasBody: true,
        pages: { detail: true, archive: true },
        route: '/notices/'
      },
      { type: 'entry.create', collectionId: 'notices', entryId: 'en_bread01', title: 'Bread', slug: 'bread' }
    ]).state;
    await mount(notices, preview(false, { collection: { id: 'notices', name: 'Notices', route: '/notices/', create: false } }), {
      ok: true,
      imported: 1,
      firstEntryId: 'en_bread01'
    });
    expect(await box().count()).toBe(0);
    expect(await page.getByRole('dialog').textContent()).toContain('Notices at /notices/');
    expect((await importing()).slice(2)).toEqual([false, 'skip']);
    await expect
      .poll(() => page.evaluate(() => (globalThis as unknown as { post(): unknown }).post()))
      .toEqual({ collectionId: 'notices', entryId: 'en_bread01' });
  });

  it('is ticked for a new blog, asks for the link and says it was added', async () => {
    await mount(site, preview(true), { ok: true, imported: 1, addedToNavigation: true });
    expect(await box().isChecked()).toBe(true);
    expect(await importing()).toEqual(['review-1', 'w', true, 'skip']);
    await expect.poll(toasts).toEqual(['Imported 1 post. Added the Blog link to the header menu.']);
  });

  it('says one file two posts link to once, and sends nothing Assets refuses there (#6194)', async () => {
    const row = (post: string, ref: string, problem: string, unaddable?: 'type') => ({
      post,
      ref,
      problem,
      file: true as const,
      picture: `path:${ref}`,
      ...(unaddable ? { unaddable } : {})
    });
    const refused = 'it is a .vtt file, which is not a kind of file the library takes';
    const missing = [row('Archive files', 'a.vtt', refused, 'type'), row('The signal room', 'a.vtt', refused, 'type')];
    await mount(site, preview(false, { missing, missingFileCount: 1 }), { ok: true, imported: 1, redirects: 1 });
    await importing();
    const lost = page.getByTestId('post-import-files-lost');
    await lost.waitFor();
    const said = await lost.textContent();
    expect(said).toContain('1 linked file not imported');
    expect(said).toContain('In “Archive files” and “The signal room”');
    expect(said).toContain('Assets can’t take this file');
    expect(said).not.toContain('to Assets and link');
    expect(await page.getByTestId('post-import-file-lost').count()).toBe(1);
  });

  it('asks for no link once unticked, and Enter ticks and unticks it as a click does', async () => {
    await mount(site, preview(true));
    await box().uncheck();
    await box().check();
    await box().press('Enter');
    expect(await box().isChecked()).toBe(false);
    expect(await importing()).toEqual(['review-1', 'w', false, 'skip']);
    await expect.poll(toasts).toEqual(['Imported 1 post.']);
  });

  it('says when the link could not join the menu', async () => {
    await mount(site, preview(true), { ok: true, imported: 1, addedToNavigation: false });
    await importing();
    await expect.poll(toasts).toEqual([expect.stringContaining('Imported 1 post. Its Blog link could not join the header menu')]);
  });

  const added = 'Added the Blog link to the header menu.';
  const refused = 'Its Blog link could not join the header menu';
  it.each([
    { addedToNavigation: true, said: [1, 0] },
    { addedToNavigation: false, said: [0, 1] },
    { addedToNavigation: undefined, said: [0, 0] }
  ])('says what became of the link beside pictures that were not added ($addedToNavigation)', async ({ addedToNavigation, said }) => {
    await mount(site, preview(true, { pictures: 1 }), {
      ok: true,
      imported: 1,
      addedToNavigation,
      notes: [{ file: 'oven.png', posts: ['Bread'], reason: 'it is damaged.' }]
    });
    await importing();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('oven.png').waitFor();
    expect([await dialog.getByText(added).count(), await dialog.getByText(refused).count()]).toEqual(said);
  });

  it('does not call a picture left out at the review missing (#2243)', async () => {
    const svg = { post: 'Bread', ref: 'diagram.svg', problem: 'it is an SVG drawing, which is added in Assets rather than with posts' };
    await mount(
      site,
      preview(true, {
        pictures: 1,
        missing: [svg, { post: 'Bread', ref: 'gone.jpg', problem: 'it is not in the chosen folder', notFound: true as const }],
        missingCount: 2
      }),
      { ok: true, imported: 1, notes: [{ file: 'oven.png', posts: ['Bread'], reason: 'it is damaged.' }] }
    );
    expect(await page.locator('.import-summary-loss .import-summary-jump').innerText()).toBe('2 left out');
    await importing();
    await page.getByRole('dialog').getByText('oven.png').waitFor();
    expect(await page.locator('.import-result-lead').innerText()).toContain('and 2 more were left out during review');
  });

  it('counts pictures, not the places they go, before and after the import (#3647)', async () => {
    const missing = ['Bread', 'Rolls', 'Buns', 'Tarts'].map((p) => ({
      post: p,
      ref: 'gone.jpg',
      problem: 'it is not in the chosen folder',
      notFound: true as const
    }));
    await mount(
      site,
      preview(true, {
        missing,
        missingCount: 1,
        downloads: { offered: 1, hosts: ['old.example'], from: 'posts', downloaded: 0, failed: 0 }
      })
    );
    expect(await page.locator('.import-summary-loss .import-summary-jump').innerText()).toBe('1 missing');
    const dialog = page.getByRole('dialog');
    const said = await dialog.textContent();
    expect(said).toContain('it may be downloaded from old.example');
    expect(said).toContain('1 picture will be left out');
    expect(said).toContain('It may still be on old.example');
    // One row for the one picture, naming every place it goes (#5953).
    expect(said).toContain('gone.jpg in “Bread”, “Rolls”, “Buns” and “Tarts”: it is not in the chosen folder.');
    expect(await dialog.locator('.post-import-pictures > li').count()).toBe(1);
    await importing();
    await expect.poll(toasts).toEqual([expect.stringContaining('1 picture was left out, as the review said.')]);
  });

  it('says one picture that goes in several places as one on the screen after the import (#3647)', async () => {
    const missing = ['Bread', 'Rolls'].map((p) => ({
      post: p,
      ref: 'gone.jpg',
      problem: 'it is not in the chosen folder',
      notFound: true as const
    }));
    await mount(site, preview(true, { missing, missingCount: 1 }), {
      ok: true,
      imported: 1,
      notes: [{ file: 'oven.png', posts: ['Bread'], reason: 'it is damaged.' }]
    });
    await importing();
    await page.getByRole('dialog').getByText('oven.png').waitFor();
    expect(await page.locator('.import-result-lead').innerText()).toContain('and 1 was missing, so 2 posts show without them.');
    const said = await page.getByRole('dialog').textContent();
    expect(said).toContain('1 picture to put back');
    expect(said).toContain('Find the picture, add it to Assets, then place it in each post under it.');
  });

  it('calls a picture missing from a backup missing, in the backup’s own words (#3692)', async () => {
    const missing = [{ post: 'Bread', ref: 'gone.jpg', problem: 'it is not in the backup', notFound: true as const }];
    await mount(site, preview(true, { missing, missingCount: 1 }), {
      ok: true,
      imported: 1,
      notes: [{ file: 'oven.png', posts: ['Bread'], reason: 'it is damaged.' }]
    });
    expect(await page.locator('.import-summary-loss .import-summary-jump').innerText()).toBe('1 missing');
    expect(await page.getByRole('dialog').textContent()).toContain('gone.jpg in “Bread”: it is not in the backup.');
    await importing();
    await page.getByRole('dialog').getByText('oven.png').waitFor();
    expect(await page.locator('.import-result-lead').innerText()).toContain('and 1 was missing');
  });

  it('says a picture not in the ZIP file an export came in is not in it, and offers it from the old site (#3702)', async () => {
    const missing = [
      {
        post: 'Summer plans',
        ref: 'https://riverside.example/wp-content/uploads/2019/05/missing.jpg',
        problem: 'it is not in the ZIP file',
        notFound: true as const
      }
    ];
    await mount(
      site,
      preview(true, {
        missing,
        missingCount: 1,
        downloads: { offered: 1, hosts: ['riverside.example'], from: 'posts', downloaded: 0, failed: 0 }
      })
    );
    expect(await page.locator('.import-summary-loss .import-summary-jump').innerText()).toBe('1 missing');
    const said = await page.getByRole('dialog').textContent();
    expect(said).toContain('missing.jpg in “Summer plans”: it is not in the ZIP file.');
    expect(said).toContain('it may be downloaded from riverside.example');
    await importing();
    await expect.poll(toasts).toEqual([expect.stringContaining('1 picture was left out, as the review said.')]);
  });

  it('calls one failed picture “it”, however many posts show without it (#3647)', async () => {
    const missing = ['Bread', 'Rolls'].map((p) => ({
      post: p,
      ref: 'gone.jpg',
      problem: 'it could not be downloaded: old.example answered 404'
    }));
    await mount(
      site,
      preview(true, { missing, missingCount: 1, downloads: { offered: 0, hosts: [], from: 'posts', downloaded: 0, failed: 1 } })
    );
    await importing();
    await expect
      .poll(() => page.locator('.import-result-lead').innerText())
      .toContain('1 picture was left out during review, as it could not be downloaded from the old site, so 2 posts show without it.');
  });

  describe('the result opens what the import brought (#3779)', () => {
    const withBread = () =>
      applyOperations(site, [
        {
          type: 'collection.create',
          collectionId: 'posts',
          name: 'Posts',
          kind: 'editorial',
          hasBody: true,
          pages: { detail: true, archive: true },
          route: '/blog/'
        },
        { type: 'entry.create', collectionId: 'posts', entryId: 'en_bread01', title: 'Bread', slug: 'bread' }
      ]).state;
    const view = () =>
      page.evaluate(() =>
        (
          globalThis as unknown as {
            view(): {
              modal: string | null;
              pageId: string | null;
              post: unknown;
              leftTab: string | null;
              postView: string;
              siteSettingsGroup: string | null;
            };
          }
        ).view()
      );
    const holdWriter = () => page.evaluate(() => (globalThis as unknown as { holdWriter(): void }).holdWriter());
    const releaseWriter = (ok: boolean) =>
      page.evaluate((ok) => (globalThis as unknown as { releaseWriter(ok: boolean): void }).releaseWriter(ok), ok);
    const about = () => Object.values(site.pages).find((x) => x.id !== site.site.homePageId)!;
    const brought = (): PostImportResult => ({
      ok: true,
      imported: 1,
      importedPages: 1,
      pages: [{ kind: 'page', id: about().id, title: 'About us' }],
      pictureIssues: [{ kind: 'post', id: 'en_bread01', title: 'Bread' }],
      redirects: 2
    });

    it('stays after an import with pages, a post missing its picture and redirects, offering each', async () => {
      const missing = [{ post: 'Bread', ref: 'gone.jpg', problem: 'it is not in the chosen folder', notFound: true as const }];
      await mount(withBread(), preview(false, { missing, missingCount: 1 }), brought());
      await importing();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: 'Review redirects' }).waitFor();
      expect(await page.getByTestId('post-import-result-lead').innerText()).toBe(
        // The result names the post that shows without it, rather than a post or page (#5953).
        'The import is done, but 1 missing picture was left out, so its post shows without it.'
      );
      expect(await dialog.getByRole('button', { name: 'Open About us' }).count()).toBe(1);
      expect(await dialog.getByRole('button', { name: 'Open Bread' }).count()).toBe(1);
      expect(await dialog.getByTestId('post-import-addresses-done').textContent()).toContain('Added 2 redirects for those that moved.');
      expect(await dialog.textContent()).toContain('1 post is missing a picture from the import');
      // Nothing is said twice: no notice beside the result.
      expect(await toasts()).toEqual([]);
    });

    it('opens an imported page in the editor', async () => {
      await mount(withBread(), preview(false), brought());
      await importing();
      await page.getByRole('button', { name: 'Open About us' }).click();
      await expect.poll(view).toMatchObject({ modal: null, pageId: about().id });
    });

    it('opens a post that shows without its picture in the writer', async () => {
      await mount(withBread(), preview(false), brought());
      await importing();
      await page.getByRole('button', { name: 'Open Bread' }).click();
      await expect
        .poll(view)
        .toMatchObject({ modal: null, post: { collectionId: 'posts', entryId: 'en_bread01' }, postView: 'write', leftTab: 'posts' });
    });

    it('opens Site settings at its redirects', async () => {
      await mount(withBread(), preview(false), brought());
      await importing();
      await page.getByRole('button', { name: 'Review redirects' }).click();
      await expect.poll(view).toMatchObject({ modal: null, leftTab: 'site', siteSettingsGroup: 'redirects' });
    });

    it('stays for imported pages alone', async () => {
      await mount(withBread(), preview(false), { ok: true, imported: 0, importedPages: 1, pages: brought().pages });
      await importing();
      await page.getByRole('button', { name: 'Open About us' }).waitFor();
      expect(await toasts()).toEqual([]);
    });

    it('stays for a post missing a picture alone', async () => {
      await mount(withBread(), preview(false), { ok: true, imported: 1, pictureIssues: brought().pictureIssues });
      await importing();
      await page.getByRole('button', { name: 'Open Bread' }).waitFor();
      expect(await toasts()).toEqual([]);
    });

    it('lets a post still saving the writer go once another place is chosen', async () => {
      await mount(withBread(), preview(false), brought());
      await importing();
      await holdWriter();
      await page.getByRole('button', { name: 'Open Bread' }).click();
      await page.getByRole('button', { name: 'Open About us' }).click();
      await expect.poll(view).toMatchObject({ modal: null, pageId: about().id });
      await releaseWriter(true);
      await page.evaluate(() => new Promise((r) => setTimeout(r, 50)));
      expect(await view()).toMatchObject({ post: null, pageId: about().id });
    });

    it('keeps the result, and says why, when the post being written could not be saved', async () => {
      await mount(withBread(), preview(false), brought());
      await importing();
      await holdWriter();
      await page.getByRole('button', { name: 'Open Bread' }).click();
      await releaseWriter(false);
      await expect.poll(toasts).toEqual(['The entry you are writing has a change that is not saved yet. See the note beside it.']);
      expect(await view()).toMatchObject({ modal: 'post-import', post: null });
    });

    it('says a page gone since is no longer on the site, and stays', async () => {
      await mount(withBread(), preview(false), { ...brought(), pages: [{ kind: 'page', id: 'pg_gone', title: 'Gone' }] });
      await importing();
      const before = (await view()).pageId;
      await page.getByRole('button', { name: 'Open Gone' }).click();
      await expect.poll(toasts).toEqual(['That page is no longer on the site.']);
      expect(await view()).toMatchObject({ modal: 'post-import', pageId: before });
    });

    it('stays after a website’s import, saying which of its own files came into Assets, which couldn’t, and what was left out (#4562)', async () => {
      const left = ['1 script (js/app.js): pages are imported without their scripts.'];
      const siteFiles = { stylesheets: ['css/site.css', 'css/print.css'], fonts: 1, pictures: 2 };
      await mount(withBread(), preview(false, { kind: 'static-site', source: 'bakery', skipped: left, siteFiles }), {
        ok: true,
        imported: 0,
        importedPages: 1,
        pages: brought().pages,
        siteFiles: { added: ['Website stylesheets', 'band'], failed: [{ file: 'fonts/broken.woff2', reason: 'it is not a font file.' }] }
      });
      // The review says what its own files come as before anything is imported, with the import's details (#5953).
      await page.getByTestId('post-import-details').locator('summary').click();
      expect((await page.getByTestId('post-import-site-kept').innerText()).replace(/\s+/g, ' ')).toBe(
        '2 stylesheets (css/site.css, css/print.css), together in “Website stylesheets.zip”. The pages take the theme’s design, so they aren’t applied. The 1 font and 2 pictures they use, each on its own.'
      );
      await importing();
      const files = page.getByTestId('post-import-site-files');
      await files.waitFor();
      expect((await files.innerText()).replace(/\s+/g, ' ').trim()).toBe(
        'The site’s own files Added to Assets: Website stylesheets, band. fonts/broken.woff2 It is not a font file.'
      );
      expect((await page.getByTestId('post-import-site-left').innerText()).replace(/\s+/g, ' ')).toBe(`Not imported ${left[0]}`);
      expect(await toasts()).toEqual([]);
    });

    it('stays after a website’s import that left something out, with nothing else to show (#4562)', async () => {
      const left = ['menu.docx: the import doesn’t bring .docx files.'];
      await mount(withBread(), preview(false, { kind: 'static-site', source: 'bakery', skipped: left }), { ok: true, imported: 0 });
      await importing();
      await page.getByTestId('post-import-site-left').waitFor();
      expect(await page.getByTestId('post-import-site-files').count()).toBe(0);
    });

    it('keeps the notice, and no dialog, for an import with nowhere to go next', async () => {
      await mount(withBread(), preview(false), { ok: true, imported: 1, pages: [], pictureIssues: [], redirects: 0 });
      await importing();
      await expect.poll(toasts).toEqual(['Imported 1 post.']);
      expect((await view()).modal).toBeNull();
    });
  });

  it('is not offered when the blog is already there', async () => {
    await mount(applyOperations(site, [{ type: 'collection.create', collectionId: 'posts' }]).state, preview(false));
    await page.getByTestId('post-import-confirm').waitFor();
    expect(await box().count()).toBe(0);
    expect(await importing()).toEqual(['review-1', 'w', false, 'skip']);
  });

  it('offers the footer links alone when the header has no menu (#1882)', async () => {
    const bare = structuredClone(site);
    bare.site.shell.header = { rootIds: [], nodes: {} } as typeof bare.site.shell.header;
    await mount(bare, preview(true), { ok: true, imported: 1, addedToNavigation: false, addedToFooter: true });
    const footerOnly = page.getByRole('checkbox', { name: 'Add a Blog link to the footer links', exact: true });
    expect(await footerOnly.isChecked()).toBe(true);
    expect(await importing()).toEqual(['review-1', 'w', true, 'skip']);
    await expect.poll(toasts).toEqual(['Imported 1 post. Added the Blog link to the footer links.']);
  });

  it('is not offered when neither the header nor the footer has a menu', async () => {
    const bare = structuredClone(site);
    bare.site.shell.header = { rootIds: [], nodes: {} } as typeof bare.site.shell.header;
    const neither = structuredClone(bare);
    neither.site.shell.footer = { rootIds: [], nodes: {} } as typeof neither.site.shell.footer;
    await mount(neither, preview(true));
    await page.getByTestId('post-import-confirm').waitFor();
    expect(await page.getByRole('checkbox', { name: /Add a Blog link/ }).count()).toBe(0);
    expect(await importing()).toEqual(['review-1', 'w', false, 'skip']);
  });

  it('says where the link went when the header menu and the footer links both take it, and when only one does', async () => {
    await mount(site, preview(true), { ok: true, imported: 1, addedToNavigation: false, addedToFooter: true });
    expect(await page.getByRole('checkbox', { name: 'Add a Blog link to the header menu and footer links', exact: true }).isChecked()).toBe(
      true
    );
    await importing();
    await expect
      .poll(toasts)
      .toEqual([
        'Imported 1 post. Added the Blog link to the footer links. It could not join the header menu, which is full or shows links from somewhere else.'
      ]);
  });

  it('says how many old addresses wait for their draft to be published (#1501)', async () => {
    await mount(site, preview(true, { redirects: 4, redirectsPending: 1, redirectsLost: 2 }));
    await page.getByText(/^3 keep working, 1 once its post is published, 2 can’t$/).waitFor();
  });

  const wordpress = { kind: 'wordpress' as const, source: 'export.xml' };
  it.each([
    { more: { ...wordpress, searchSettings: 300 }, said: '300 posts bring their own, from an SEO plugin on the old site' },
    { more: { ...wordpress, searchSettings: 1 }, said: '1 post brings its own, from an SEO plugin on the old site' },
    { more: wordpress, said: 'None in the export for the new posts' },
    {
      more: { ...wordpress, collection: { id: 'posts', name: 'Posts', route: '/blog/', create: false }, searchSettings: 2 },
      said: '2 posts bring their own, from an SEO plugin on the old site'
    }
  ])('counts the posts that bring their SEO plugin’s search settings (#1514): $said', async ({ more, said }) => {
    await mount(site, preview(true, more));
    expect(await page.getByTestId('post-import-search-settings').textContent()).toBe(said);
  });

  const aPage = (title: string) => ({ title, from: title, route: `/${title.toLowerCase()}/`, draft: false, notes: [] });
  const pagesOnly = {
    ...wordpress,
    collection: { id: 'posts', name: 'Posts', route: '/blog/', create: false },
    posts: [],
    pages: [aPage('About'), aPage('Contact'), aPage('Services')]
  };
  const both = { ...wordpress, pages: [aPage('About'), aPage('Contact'), aPage('Services')] };
  it.each([
    { more: { ...pagesOnly, pageSearchSettings: 3 }, said: '3 pages bring their own, from an SEO plugin on the old site' },
    { more: { ...pagesOnly, pageSearchSettings: 1 }, said: '1 page brings its own, from an SEO plugin on the old site' },
    { more: pagesOnly, said: 'None in the export for the new pages' },
    { more: { ...both, pageSearchSettings: 3 }, said: '3 pages bring their own, from an SEO plugin on the old site' },
    {
      more: { ...both, searchSettings: 1, pageSearchSettings: 1 },
      said: '1 post and 1 page bring their own, from an SEO plugin on the old site'
    },
    {
      more: { ...both, searchSettings: 2, pageSearchSettings: 3 },
      said: '2 posts and 3 pages bring their own, from an SEO plugin on the old site'
    },
    { more: { ...both, searchSettings: 1 }, said: '1 post brings its own, from an SEO plugin on the old site' },
    { more: both, said: 'None in the export for the new posts or pages' }
  ])('counts the pages that bring their SEO plugin’s search settings with the posts (#2775): $said', async ({ more, said }) => {
    await mount(site, preview(true, more));
    expect(await page.getByTestId('post-import-search-settings').textContent()).toBe(said);
  });

  it('says nothing of search settings for a Markdown folder (#1514)', async () => {
    await mount(site, preview(true));
    await page.getByTestId('post-import-confirm').waitFor();
    expect(await page.getByTestId('post-import-search-settings').count()).toBe(0);
  });

  it('says when every old address waits for its draft (#1501)', async () => {
    await mount(site, preview(true, { redirects: 2, redirectsPending: 2 }));
    await page.getByText(/^2 once their posts are published$/).waitFor();
  });

  it('says nothing of drafts when every old address works now (#1501)', async () => {
    await mount(site, preview(true, { redirects: 1 }));
    await page.getByText(/^1 keeps working$/).waitFor();
  });

  it('issue 1512: counts the old category and tag addresses with the posts’ own', async () => {
    await mount(
      site,
      preview(true, {
        site: 'https://old.example',
        redirects: 2,
        redirectsPending: 1,
        archiveRedirects: { kept: 3, pending: 1, lost: [] },
        oldSiteLinks: [{ url: 'https://old.example/tag/legumes/', posts: 1, to: '/blog/tag/legumes/', pending: true }]
      })
    );
    await page.getByText(/^3 keep working, 1 once its post is published, 1 once a post in its archive is published$/).waitFor();
    expect(await page.getByTestId('post-import-old-links').locator('li').allTextContents()).toEqual([
      'https://old.example/tag/legumes/, linked from 1 post, and sends visitors to /blog/tag/legumes/ once a post with that tag is published'
    ]);
  });

  it('issue 1512: names the old archive addresses that can’t be kept, a few at a time for each reason', async () => {
    const off = 'the Posts collection has no category and tag pages';
    const lost = [
      ...['/category/soil/', '/tag/a/', '/tag/b/', '/tag/c/', '/tag/d/'].map((from) => ({ from, reason: off })),
      { from: '/tag/rye/', reason: 'it is the address of the page “Rye”' }
    ];
    await mount(site, preview(true, { kind: 'wordpress', redirects: 1, archiveRedirects: { kept: 0, pending: 0, lost } }));
    await page.getByText(/^1 keeps working, 6 can’t/).waitFor();
    expect(await page.getByTestId('post-import-archives-lost').locator('li').allTextContents()).toEqual([
      `/category/soil/, /tag/a/, /tag/b/ and 2 more can’t keep working: ${off}.`,
      '/tag/rye/ can’t keep working: it is the address of the page “Rye”.'
    ]);
  });

  it('issue 1512: says when only old archive addresses are kept', async () => {
    await mount(site, preview(true, { kind: 'wordpress', archiveRedirects: { kept: 2, pending: 0, lost: [] } }));
    await page.getByText(/^2 keep working$/).waitFor();
  });

  it('says the old feed goes to the website’s (#3660)', async () => {
    await mount(
      site,
      preview(true, { kind: 'wordpress', redirects: 2, archiveRedirects: { kept: 0, pending: 0, lost: [], feed: '/feed/' } })
    );
    await page.getByText(/^2 keep working(?!,)/).waitFor();
    expect(await page.getByTestId('post-import-feed').textContent()).toBe(
      'The old feed, /feed/, goes to the website’s feed (/rss.xml) whenever the website has one: it needs a public URL and a published post in its feed.'
    );
  });

  it('says nothing of none kept when the old feed is the only old address kept (#3660)', async () => {
    await mount(site, preview(true, { kind: 'wordpress', archiveRedirects: { kept: 0, pending: 0, lost: [], feed: '/feed/' } }));
    await page.getByTestId('post-import-details').locator('summary').click();
    await page.getByTestId('post-import-feed').waitFor();
    expect(await page.getByText('None keep working').count()).toBe(0);
  });

  it('says when no old address can be kept (#1501)', async () => {
    await mount(site, preview(true, { redirectsLost: 2 }));
    await page.getByText(/^2 can’t keep working$/).waitFor();
  });

  it('issue 1518: lists the old site’s addresses the posts still link to, with how many posts link to each', async () => {
    await mount(
      site,
      preview(true, {
        site: 'https://old.example',
        oldSiteLinks: [
          { url: 'https://old.example/about/team/', posts: 2 },
          { url: 'https://old.example/category/clay/', posts: 1, to: '/blog/category/clay/', pending: true },
          { url: 'https://old.example/category/soil/', posts: 1, to: '/blog/category/soil/' }
        ]
      })
    );
    const dialog = page.getByRole('dialog');
    await dialog.getByText('The posts link to 3 addresses of the old site').waitFor();
    expect(
      await dialog.getByText('If this site is published at https://old.example without a page at one of them', { exact: false }).count()
    ).toBe(1);
    expect(await page.getByTestId('post-import-old-links').locator('li').allInnerTexts()).toEqual([
      'https://old.example/about/team/, linked from 2 posts',
      'https://old.example/category/clay/, linked from 1 post, and sends visitors to /blog/category/clay/ once a post filed under that category is published',
      'https://old.example/category/soil/, linked from 1 post, kept working: it sends visitors to /blog/category/soil/'
    ]);
  });

  it('is not offered for posts that can’t be imported', async () => {
    await mount(site, preview(true, { problems: ['The posts can’t be imported.'] }));
    await page.getByTestId('post-import-problems').waitFor();
    expect(await box().count()).toBe(0);
  });
  // The old site's menus (#3706): an export names no theme locations, so each is the author's to place.
  const menus = (more: Partial<PostImportMenu> = {}): PostImportMenu[] => [
    {
      id: '30',
      name: 'Main',
      locations: [],
      items: [
        { label: 'Home', depth: 0, to: '/' },
        { label: 'Services', depth: 0 },
        { label: 'Workshops', depth: 1, to: '/blog/workshops/' },
        { label: 'Old post', depth: 1, left: 'what it links to is in the trash or was never published' }
      ],
      header: { links: 3 },
      footer: { links: 3, flattened: 1 },
      ...more
    },
    { id: '31', name: 'Footer', locations: [], items: [{ label: 'Contact', depth: 0 }], header: { links: 1 }, footer: { links: 1 } }
  ];
  const menuOf = (name: string) => page.getByTestId('post-import-menu').filter({ hasText: `“${name}”` });

  it('shows each WordPress menu with its links and what is left out, placing none until one is chosen (#3706)', async () => {
    await mount(site, preview(true, { kind: 'wordpress', menus: menus() }), {
      ok: true,
      imported: 1,
      addedToNavigation: true,
      addedToFooter: true
    });
    const main = menuOf('Main');
    // Each link that stays says where it goes (#6220).
    expect(await main.getByRole('listitem').allTextContents()).toEqual([
      'Home to /',
      'Services',
      'Workshops to /blog/workshops/',
      'Old post (left out: what it links to is in the trash or was never published)'
    ]);
    expect(await main.getByRole('listitem').first().locator('.mono').textContent()).toBe('/');
    expect(await main.getByTestId('post-import-menu-none').isChecked()).toBe(true);
    expect(await page.getByRole('checkbox', { name: 'Add a Blog link to the header menu and footer links' }).isChecked()).toBe(true);
    // Imported with no menu chosen: nothing is said of menus.
    expect(await importing()).toEqual(['review-1', 'w', true, 'skip']);
  });

  it('puts the menu chosen in place of the header’s links, and the Blog link only in the footer (#3706)', async () => {
    await mount(site, preview(true, { kind: 'wordpress', menus: menus() }), {
      ok: true,
      imported: 1,
      menus: { header: 'Footer', footer: 'Main' }
    });
    const main = menuOf('Main');
    await main.getByTestId('post-import-menu-header').check();
    expect(await main.getByText('Its 3 links replace the header menu’s links.').count()).toBe(1);
    // The header is the menu's now: the Blog link is offered for the footer alone.
    expect(await page.getByRole('checkbox', { name: 'Add a Blog link to the footer links' }).isChecked()).toBe(true);
    expect(await page.getByRole('dialog').textContent()).toContain('Replaces the header menu with “Main”');
    // Choosing another menu for the header leaves this one out.
    await menuOf('Footer').getByTestId('post-import-menu-header').check();
    expect(await main.getByTestId('post-import-menu-none').isChecked()).toBe(true);
    await main.getByTestId('post-import-menu-footer').check();
    expect(await page.getByRole('checkbox', { name: /Add a Blog link/ }).count()).toBe(0);
    expect(await importing()).toEqual(['review-1', 'w', false, 'skip', { menus: { header: '31', footer: '30' } }]);
    await expect.poll(toasts).toEqual(['Imported 1 post. The header menu is now “Footer”, and the footer links are now “Main”.']);
  });

  it('suggests the part a database’s theme location names, and never one the menu can’t go in (#3706)', async () => {
    await mount(
      site,
      preview(false, {
        kind: 'wordpress',
        menus: menus({ locations: ['primary'], suggested: 'header', footer: { refused: 'The footer’s menu is locked.' } })
      })
    );
    const main = menuOf('Main');
    expect(await main.textContent()).toContain('its theme location: primary');
    expect(await main.getByTestId('post-import-menu-header').isChecked()).toBe(true);
    expect(await main.getByTestId('post-import-menu-footer').isDisabled()).toBe(true);
    expect(await main.getByText('The footer’s menu is locked.').count()).toBe(1);
    expect(await importing()).toEqual(['review-1', 'w', false, 'skip', { menus: { header: '30' } }]);
  });

  it('puts each language’s menu on its own pages, starting at the language its links are in (#6312)', async () => {
    const languages = (arabic: PostImportMenu['header'] = { links: 4, creates: true }) => [
      { language: 'fr-FR', header: { links: 5, creates: true as const }, footer: { links: 5, creates: true as const } },
      { language: 'ar', header: arabic, footer: { links: 4, creates: true as const } }
    ];
    const [main, footer] = menus();
    const refused = { refused: 'The Arabic header’s menu is locked.' };
    await mount(
      site,
      preview(false, {
        kind: 'wordpress',
        menus: [
          { ...main, name: 'Primary', languages: languages() },
          { ...footer, name: 'Principal', language: 'fr-FR', languages: languages() },
          { ...footer, id: '32', name: 'Arabe', language: 'ar', languages: languages(refused) }
        ]
      }),
      { ok: true, imported: 1, menus: { header: 'Primary', languages: [{ language: 'fr-FR', header: 'Principal' }] } }
    );
    const shownIn = (name: string) => menuOf(name).getByTestId('post-import-menu-language');
    // Nothing to ask of a menu left out.
    expect(await shownIn('Primary').count()).toBe(0);
    await menuOf('Primary').getByTestId('post-import-menu-header').check();
    expect(await shownIn('Primary').inputValue()).toBe('');
    await menuOf('Principal').getByTestId('post-import-menu-header').check();
    expect(await shownIn('Principal').inputValue()).toBe('fr-FR');
    // Both stay: each has a header of its own to go in.
    expect(await menuOf('Primary').getByTestId('post-import-menu-header').isChecked()).toBe(true);
    expect(await menuOf('Principal').textContent()).toContain('French (France) pages get a header of their own');
    expect(await page.getByRole('dialog').textContent()).toContain('French (France) pages show “Principal” in the header');
    // One whose language can't take it says why, and the French header chosen for it leaves Principal out.
    await menuOf('Arabe').getByTestId('post-import-menu-footer').check();
    expect(await shownIn('Arabe').inputValue()).toBe('ar');
    await shownIn('Arabe').selectOption('fr-FR');
    await menuOf('Arabe').getByTestId('post-import-menu-header').check();
    expect(await menuOf('Arabe').textContent()).toContain('Not in Arabic alone: The Arabic header’s menu is locked.');
    expect(await shownIn('Arabe').locator('option[value="ar"]').isDisabled()).toBe(true);
    // Both places it can have are taken, so it takes the shared one until it is given another.
    await shownIn('Arabe').selectOption('fr-FR');
    expect(await menuOf('Principal').getByTestId('post-import-menu-none').isChecked()).toBe(true);
    await menuOf('Primary').getByTestId('post-import-menu-header').check();
    await menuOf('Principal').getByTestId('post-import-menu-header').check();
    expect(await menuOf('Arabe').getByTestId('post-import-menu-none').isChecked()).toBe(true);
    expect(await importing()).toEqual([
      'review-1',
      'w',
      false,
      'skip',
      { menus: { header: '30', languages: [{ language: 'fr-FR', header: '31' }] } }
    ]);
    await expect
      .poll(toasts)
      .toEqual(['Imported 1 post. The header menu is now “Primary”, and the French (France) header menu is now “Principal”.']);
  });

  it('imports a menu alone when every post is already here (#3706)', async () => {
    const here = preview(false, {
      kind: 'wordpress',
      existing: 1,
      posts: [
        {
          title: 'Bread',
          from: 'Bread',
          route: '/blog/bread/',
          date: '2026-01-02',
          draft: false,
          existing: true,
          pictures: 0,
          categories: [],
          tags: [],
          notes: []
        }
      ],
      menus: menus()
    });
    await mount(site, here, { ok: true, imported: 0, menus: { footer: 'Main' } });
    await menuOf('Main').getByTestId('post-import-menu-footer').check();
    expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Import the WordPress menu');
    expect(await importing()).toEqual(['review-1', 'w', false, 'skip', { menus: { footer: '30' } }]);
    await expect.poll(toasts).toEqual(['The footer links are now “Main”.']);
  });

  it('leaves the links to the old site’s shop out, or keeps them going there when ticked (#6177)', async () => {
    const shop = menus({
      items: [
        { label: 'Home', depth: 0 },
        { label: 'Basket', depth: 0, left: 'it went to the WooCommerce cart, which this site can’t show' }
      ],
      header: { links: 1 },
      footer: { links: 1 },
      store: {
        links: [{ label: 'Basket', url: 'https://riverside.example/cart/' }],
        items: [
          { label: 'Home', depth: 0 },
          { label: 'Basket', depth: 0 }
        ],
        header: { links: 2 },
        footer: { links: 2 }
      }
    });
    await mount(site, preview(false, { kind: 'wordpress', menus: shop }), { ok: true, imported: 1, menus: { header: 'Main' } });
    const main = menuOf('Main');
    await main.getByTestId('post-import-menu-header').check();
    expect(await main.getByRole('listitem').allTextContents()).toEqual([
      'Home',
      'Basket (left out: it went to the WooCommerce cart, which this site can’t show)'
    ]);
    expect(await main.getByText('Its 1 link replaces the header menu’s links.').count()).toBe(1);
    // The other menu has no link to the shop, so nothing more is offered for it.
    expect(await menuOf('Footer').getByTestId('post-import-menu-store').count()).toBe(0);
    const keep = main.getByRole('checkbox', { name: 'Keep its link to the shop, “Basket”, going to the old site' });
    expect(await keep.isChecked()).toBe(false);
    expect(await main.getByTestId('post-import-menu-store').textContent()).toContain('“Basket” to https://riverside.example/cart/');
    await keep.check();
    expect(await main.getByRole('listitem').allTextContents()).toEqual(['Home', 'Basket']);
    expect(await main.getByText('Its 2 links replace the header menu’s links.').count()).toBe(1);
    expect(await importing()).toEqual(['review-1', 'w', false, 'skip', { menus: { header: '30', store: ['30'] } }]);
  });
});
