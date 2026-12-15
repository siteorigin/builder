/**
 * The posts import review with posts already in the project (#1519), in a real browser: it says how many are already
 * here, skips them by default (with nothing to import, it only closes), and imports with the author's choice.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { PostImportMenu, PostImportPreview, PostImportPreviewPage, PostImportPreviewPost, PostImportSetting } from '@shared/api';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://post-import-existing.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostImportReviewModal } from ${renderer('panels/PostImportReview')};`,
  `import { useStore } from ${renderer('store')};`,
  'const state = window.__project;',
  'const preview = window.__preview;',
  "flushSync(() => useStore.setState({ screen: 'editor', modal: { kind: 'post-import', opening: 'w1', preview }, snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(PostImportReviewModal, { preview, opening: 'w1' })));",
  'useStore.subscribe((s) => void ((window.__modal = s.modal), (window.__toasts = s.toasts.map((t) => t.text))));'
].join('\n');

/** The preload bridge: the import's calls are recorded on window.__calls, and committing answers as asked. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__calls = [];
  window.__modal = undefined;
  const project = new Proxy({}, { get: (_, key) =>
    key === 'commitPostImport' ? async (...a) => (window.__calls.push(['commit', ...a]), window.__result ?? { ok: true, imported: 1, updated: a[3] === 'update' ? 2 : 0 })
    : key === 'cancelPostImport' ? async (...a) => void window.__calls.push(['cancel', ...a])
    : key === 'reviewPostImportKeep' ? async (...a) => (window.__calls.push(['keep', ...a]), window.__keep ? window.__keep(a[2]) : { ok: false })
    : key === 'comparePostImport' ? async (...a) => (window.__calls.push(['compare', ...a]), window.__compare ?? null)
    : key === 'comparePageImport' ? async (...a) => (window.__calls.push(['comparePage', ...a]), window.__compare ?? null)
    : key === 'refreshPostImport' ? async (...a) => (window.__calls.push(['refresh', ...a]), await window.__reading, window.__refresh)
    : any('project.' + String(key)) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' ? undefined : any(String(key))) });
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
        name: 'post-import-existing',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the review did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

const post = (title: string, over: Partial<PostImportPreviewPost> = {}): PostImportPreviewPost => ({
  title,
  from: title,
  date: '2019-03-01',
  draft: false,
  route: `/blog/${title.toLowerCase()}/`,
  pictures: 0,
  categories: [],
  tags: [],
  notes: [],
  ...over
});

const preview = (posts: PostImportPreviewPost[], over: Partial<PostImportPreview> = {}): PostImportPreview => ({
  id: 'r1',
  kind: 'wordpress',
  source: 'export.xml',
  collection: { id: 'posts', name: 'Posts', route: '/blog/', create: false },
  posts,
  existing: posts.filter((p) => p.existing).length,
  pictures: 0,
  missing: [],
  missingCount: 0,
  newTerms: { categories: [], tags: [] },
  redirects: 0,
  redirectsPending: 0,
  searchSettings: 0,
  pageSearchSettings: 0,
  redirectsLost: 0,
  archiveRedirects: { kept: 0, pending: 0, lost: [] },
  skipped: [],
  oldSiteLinks: [],
  pages: [],
  pageAddresses: { kept: 0, pending: 0, lost: 0 },
  problems: [],
  update: {
    posts: posts.filter((p) => p.existing).length,
    pages: (over.pages ?? []).filter((p) => p.existing).length,
    addresses: { kept: 0, pending: 0, lost: 0 },
    pictures: 2,
    missing: [],
    missingCount: 0,
    newTerms: { categories: [], tags: [] },
    oldSiteLinks: [],
    archiveRedirects: { kept: 0, pending: 0, lost: [] },
    problems: []
  },
  ...over
});

describe.skipIf(!browserInstalled)('Posts import review with posts already in the project (#1519)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const project = JSON.stringify(createStarterState('business', 'Test Studio', false)).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const open = async (p: PostImportPreview, ready = 'post-import-existing-count', viewport = { width: 1200, height: 800 }) => {
    page = await (await browser.newContext({ viewport, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const data = JSON.stringify(p).replace(/</g, '\\u003c');
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project}; window.__preview = ${data};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.getByTestId(ready).waitFor();
  };

  it('says every post is already here and, skipping them, only closes', async () => {
    await open(
      preview([post('Winter', { existing: true }), post('Spring', { existing: true }), post('Summer', { existing: true, draft: true })])
    );
    await expect(page.getByRole('heading', { name: 'These posts are already in the project' }).count()).resolves.toBe(1);
    expect(await page.getByTestId('post-import-existing-count').textContent()).toBe(
      '3 posts are already in the project, so they will be left as they are.'
    );
    expect(await page.getByTestId('post-import-confirm').count()).toBe(0);
    // An export that gives none of the site's settings (#3705, #5966): there is nothing to choose of them.
    expect(await page.getByTestId('post-import-settings').count()).toBe(0);
    // Updating them is the other choice: the action then says so.
    await page.getByTestId('post-import-update').check();
    expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Update 3 posts');
    await page.getByLabel('Skip them').check();
    expect(await page.getByTestId('post-import-confirm').count()).toBe(0);
    await page.getByRole('button', { name: 'Close' }).last().click();
    expect(await page.evaluate('window.__calls')).toEqual([['cancel', 'r1']]);
    expect(await page.evaluate('window.__modal')).toBeNull();
  });

  describe('the old site’s redirects (#6157)', () => {
    const RULES: PostImportPreview['redirections'] = [
      { id: '1', from: '/line-up/', target: '/programme/', to: '/programme/', title: 'Programme' },
      { id: '2', from: '/reserve/', target: 'https://quay.example/book/', to: '/book/', title: 'Book', temporary: true },
      {
        id: '3',
        from: '/pots-and-poems/',
        target: '/event/late-reading/',
        to: '/blog/late-reading/',
        title: 'Late reading',
        pending: true
      },
      { id: '4', from: '/tickets/', target: '/book/', to: '/book/', title: 'Book', kept: true },
      { id: '5', from: '/gone/', reason: 'It answers with an error (410).' },
      { id: '6', from: '/access/', target: '/book/', reason: 'The page “Access” has this address.' }
    ];
    const section = () => page.getByTestId('post-import-redirections');
    const boxes = () => section().getByTestId('post-import-redirection');
    const shot = async (name: string) => {
      const dir = process.env.SITEORIGIN_SHOTS;
      if (dir) await page.screenshot({ path: resolve(dir, `${name}.png`) });
    };

    it('shows where each leads here, and confirms those left ticked', async () => {
      await open(preview([post('Winter')], { redirections: RULES, update: undefined }), 'post-import-redirections');
      expect((await section().locator('label').allTextContents()).map((t) => t.replace(/\s+/g, ' ').trim())).toEqual([
        '/line-up/ goes to “Programme” at /programme/',
        '/reserve/ goes to “Book” at /book/ Temporary',
        '/pots-and-poems/ goes to “Late reading” at /blog/late-reading/ once that is published (on the old site, /event/late-reading/)'
      ]);
      expect(await section().getByTestId('post-import-redirections-kept').textContent()).toBe(
        '1 redirect of the old site already works on this website.'
      );
      expect(await section().getByTestId('post-import-redirections-manual').locator('li').allTextContents()).toEqual([
        '/gone/: It answers with an error (410).',
        '/access/ went to /book/. The page “Access” has this address.'
      ]);
      await section().scrollIntoViewIfNeeded();
      await shot('6157-review');
      await boxes().nth(1).uncheck();
      expect(await page.getByRole('button', { name: /2 of 3 ticked to keep, 1 already here, 2 to check by hand/ }).count()).toBe(1);
      await page.getByTestId('post-import-confirm').click();
      const [call] = (await page.evaluate('window.__calls')) as unknown[][];
      expect(call).toEqual(['commit', 'r1', 'w1', false, 'skip', { redirections: ['1', '3'] }]);
    });

    it('brings them on their own when every post is already here', async () => {
      await open(preview([post('Winter', { existing: true })], { redirections: RULES }), 'post-import-redirections');
      expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Keep 3 redirects');
      await shot('6157-alone');
      for (const i of [0, 1, 2]) await boxes().nth(i).uncheck();
      // None ticked, there is nothing to import: the list stays, to tick one again.
      expect(await page.getByTestId('post-import-confirm').count()).toBe(0);
      await boxes().nth(0).check();
      expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Keep 1 redirect');
      await page.evaluate('window.__result = { ok: true, imported: 0, importedPages: 0, redirects: 1, entryId: "h1", revision: 2 }');
      await page.getByTestId('post-import-confirm').click();
      await page.getByRole('heading', { name: 'Added 1 redirect from the old site' }).waitFor();
      expect(await page.getByRole('button', { name: 'Undo import' }).count()).toBe(1);
      expect(await page.getByTestId('post-import-addresses-done').textContent()).toBe('Visitors to each go on to where it leads here.');
      await shot('6157-done');
    });

    it('folds a long list to check by hand, and ticks or unticks every other at once', async () => {
      const many = Array.from({ length: 8 }, (_, i) => ({
        id: `m${i}`,
        from: `^/old-${i}/(.*)`,
        reason: 'It matches a pattern, not one address.'
      }));
      const offered = Array.from({ length: 6 }, (_, i) => ({ id: `k${i}`, from: `/a-${i}/`, to: '/book/', title: 'Book' }));
      await open(preview([post('Winter')], { redirections: [...offered, ...many], update: undefined }), 'post-import-redirections');
      const fold = section().getByTestId('post-import-redirections-check');
      expect(await fold.locator('summary').textContent()).toBe('8 redirects to check by hand');
      expect(await fold.getAttribute('open')).toBeNull();
      await section().getByTestId('post-import-redirections-all').click();
      expect(await section().locator('input:checked').count()).toBe(0);
      await section().getByTestId('post-import-redirections-all').click();
      expect(await section().locator('input:checked').count()).toBe(6);
      await shot('6157-long');
    });
  });

  it('issue 3646: says only the drafts that were live on the old site were published there', async () => {
    const drafts = [
      post('Locked', { draft: true, draftReason: 'it was password-protected', wasLive: true }),
      post('Scheduled', { draft: true, draftReason: 'it was scheduled, not yet published' }),
      post('Pending', { draft: true, draftReason: 'it was waiting for review' }),
      post('Private', { draft: true, draftReason: 'it was private' }),
      post('Plain', { draft: true })
    ];
    // A live post published here, and one already here, are never counted among the new drafts.
    await open(
      preview([
        post('Open', { wasLive: true }),
        ...drafts,
        post('Winter', { existing: true, draft: true, draftReason: 'it was password-protected', wasLive: true })
      ])
    );
    const row = page.locator('.import-summary-replaced', { hasText: 'published on the old site' });
    expect(await row.textContent()).toBe('One of the drafts was published on the old site.');
    expect(await page.locator('.import-summary').first().innerText()).toContain(
      '1 published and 5 drafts. One of the drafts was published on the old site.'
    );
  });

  it('issue 6005: says a post held on import in a sentence after the count', async () => {
    await open(
      preview([post('Open'), post('Hidden', { draft: true, draftReason: 'it has no page' })], { kind: 'markdown', source: 'posts' }),
      'post-import-confirm'
    );
    expect(await page.locator('.import-summary').first().innerText()).toContain(
      '1 published and 1 draft. SiteOrigin Studio kept one post as a draft.'
    );
  });

  it('keeps the menu chosen for the header when updating lets the suggested one go there too (#3706)', async () => {
    // Main's theme location suggests the header, but skipping leaves none of its links: only updating brings them.
    const main = (header: PostImportMenu['header']): PostImportMenu => ({
      id: '30',
      name: 'Main',
      locations: ['primary'],
      suggested: 'header',
      items: [{ label: 'Winter', depth: 0 }],
      header,
      footer: { links: 1 }
    });
    const other: PostImportMenu = {
      id: '31',
      name: 'Links',
      locations: [],
      items: [{ label: 'Contact', depth: 0 }],
      header: { links: 1 },
      footer: { links: 1 }
    };
    const base = preview([post('Autumn'), post('Winter', { existing: true })]);
    await open({
      ...base,
      menus: [main({ refused: 'None of its links can come.' }), other],
      update: { ...base.update!, menus: [main({ links: 1 }), other] }
    });
    const menu = (name: string) => page.getByTestId('post-import-menu').filter({ hasText: `“${name}”` });
    await menu('Links').getByTestId('post-import-menu-header').check();
    await page.getByTestId('post-import-update').check();
    expect(await menu('Links').getByTestId('post-import-menu-header').isChecked()).toBe(true);
    expect(await menu('Main').getByTestId('post-import-menu-header').isChecked()).toBe(false);
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
    expect(await page.evaluate('window.__calls')).toEqual([['commit', 'r1', 'w1', false, 'update', { menus: { header: '31' } }]]);
  });

  it('keeps the latest menu chosen for the header when a way of importing that refused it comes back (#3706)', async () => {
    const main = (header: PostImportMenu['header']): PostImportMenu => ({
      id: '30',
      name: 'Main',
      locations: [],
      items: [{ label: 'Winter', depth: 0 }],
      header,
      footer: { links: 1 }
    });
    const other: PostImportMenu = {
      id: '31',
      name: 'Links',
      locations: [],
      items: [{ label: 'Contact', depth: 0 }],
      header: { links: 1 },
      footer: { links: 1 }
    };
    const base = preview([post('Autumn'), post('Winter', { existing: true })]);
    await open({
      ...base,
      menus: [main({ refused: 'None of its links can come.' }), other],
      update: { ...base.update!, menus: [main({ links: 1 }), other] }
    });
    const menu = (name: string) => page.getByTestId('post-import-menu').filter({ hasText: `“${name}”` });
    // Main for the header while updating; then, skipping, where Main can't go, Links instead.
    await page.getByTestId('post-import-update').check();
    await menu('Main').getByTestId('post-import-menu-header').check();
    await page.getByLabel('Skip them').check();
    await menu('Links').getByTestId('post-import-menu-header').check();
    await page.getByTestId('post-import-update').check();
    expect(await menu('Links').getByTestId('post-import-menu-header').isChecked()).toBe(true);
    expect(await menu('Main').getByTestId('post-import-menu-none').isChecked()).toBe(true);
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
    expect(await page.evaluate('window.__calls')).toEqual([['commit', 'r1', 'w1', false, 'update', { menus: { header: '31' } }]]);
  });

  it('imports only the new posts when the choice is left as it is', async () => {
    await open(preview([post('Autumn'), post('Winter', { existing: true })]));
    expect(await page.getByLabel('Skip them').isChecked()).toBe(true);
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
    expect(await page.evaluate('window.__calls')).toEqual([['commit', 'r1', 'w1', false, 'skip']]);
  });

  it('issue 6155: keeps a WordPress import’s result open on the posts it asked to check, with their list to copy', async () => {
    const note = 'Its event was canceled on the old site. Its text now opens with that notice.';
    const check = { kind: 'post', id: 'e1', title: 'Sundays in Clay', notes: [note] };
    await open(preview([post('Sundays in Clay', { notes: [note] })]), 'post-import-confirm');
    await page.evaluate(
      (c) => void ((globalThis as unknown as { __result: unknown }).__result = { ok: true, imported: 1, updated: 0, checks: [c] }),
      check
    );
    await page.getByTestId('post-import-confirm').click();
    await page.getByTestId('post-import-checks-done').waitFor();
    expect(await page.getByTestId('post-import-checks-done').textContent()).toContain(note);
    expect(await page.getByTestId('post-import-copy-list').count()).toBe(1);
    expect(await page.evaluate('window.__toasts ?? []')).toEqual([]);
    await page.context().close();
    // A Markdown folder's import with the same to check closes as before, with its notice.
    await open(preview([post('Sundays in Clay', { notes: [note] })], { kind: 'markdown', source: 'notes' }), 'post-import-confirm');
    await page.evaluate(
      (c) => void ((globalThis as unknown as { __result: unknown }).__result = { ok: true, imported: 1, updated: 0, checks: [c] }),
      check
    );
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
    expect(await page.evaluate('window.__toasts')).toEqual(['Imported 1 post.']);
  });

  it('imports only the new posts by default, or updates the others with them when chosen', async () => {
    const p = preview([post('Autumn'), post('Winter', { existing: true }), post('Spring', { existing: true })]);
    await open(p);
    expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Import 1 post');
    await page.getByTestId('post-import-update').check();
    expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Import 1 post and update 2');
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
    expect(await page.evaluate('window.__calls')).toEqual([['commit', 'r1', 'w1', false, 'update']]);
    expect(await page.evaluate('window.__toasts')).toEqual(['Imported 1 post and updated 2.']);
  });

  it('shows what updating changes on the posts already here, and counts those it leaves as they are', async () => {
    const p = preview([
      post('Autumn'),
      post('Winter', {
        existing: true,
        key: 'e_winter',
        differs: ['text'],
        compare: { fields: [], runs: [{ here: ['Snow.'], incoming: ['Snow and ice.'] }] },
        notes: ['Its text was longer than a post holds, so it ends after 3 of its 9 paragraphs.']
      }),
      post('Spring', { existing: true, unread: true })
    ]);
    p.update!.posts = 1;
    await open(p);
    // Skipping, nothing about them is changed, so nothing about them is listed to check.
    await page.getByTestId('post-import-existing').locator('summary').click();
    expect(await page.getByText('Its text was longer than a post holds', { exact: false }).count()).toBe(0);
    await page.getByTestId('post-import-update').check();
    expect(await page.getByTestId('post-import-existing-count').textContent()).toBe(
      '2 posts are already in the project: 1 will be updated from the export, and 1 whose text could not be read will be left as it is. Changes made here to the ones updated are lost.'
    );
    expect(await page.getByText('Its text was longer than a post holds', { exact: false }).count()).toBe(1);
    // The one whose text could not be read is shown apart, saying it stays as it is.
    expect(await page.getByRole('heading', { name: 'Check this post already here' }).count()).toBe(1);
    expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Import 1 post and update 1');
  });

  it('issue 6226: shows each custom field that differs with both values, nothing told apart from zero, no and empty text', async () => {
    const p = preview([
      post('Lantern House', {
        existing: true,
        key: 'e_lantern',
        differs: ['fields'],
        compare: {
          fields: [
            { label: 'Price in rand', here: '4250000', incoming: '0' },
            { label: 'Pets allowed', here: 'Yes', incoming: 'No' },
            { label: 'Agent note', here: '', incoming: '', blank: { incoming: true } },
            { label: 'Suburb', here: '', incoming: 'Oranjezicht', blank: { here: true } }
          ],
          runs: [],
          customFields: { same: 14, left: 2, more: 3 }
        }
      })
    ]);
    await open(p);
    await page.getByLabel('Compare the versions of “Lantern House”').click();
    const compared = page.getByTestId('post-import-compare');
    expect(await compared.locator('tbody tr').allInnerTexts()).toEqual([
      'Price in rand\t4250000\t0',
      'Pets allowed\tYes\tNo',
      'Agent note\tNone\tEmpty text',
      'Suburb\tEmpty text\tOranjezicht'
    ]);
    expect(await compared.locator('.post-import-compare-more').innerText()).toContain('3 more custom fields differ.');
    // The rest are there to see, though no paragraph is left out or cut short.
    expect(await compared.getByRole('button', { name: 'Show all of it' }).count()).toBe(1);
    expect(await page.getByTestId('post-import-compare-fields-rest').innerText()).toBe(
      '14 other custom fields are the same. 2 custom fields aren’t part of this update, so they keep their values.'
    );
  });

  it('issue 5708: lists the posts that differ, compares them from the keyboard, and keeps the one chosen while updating the rest', async () => {
    const p = preview(
      [
        post('Directions', {
          existing: true,
          key: 'e_dir',
          differs: ['text'],
          compare: {
            fields: [],
            runs: [{ here: ['Walk up from the harbour.'], incoming: ['Take the 12 bus to Hill Street.', 'The entrance is on the left.'] }]
          }
        }),
        post('Yellow room', {
          existing: true,
          key: 'e_yellow',
          differs: ['text'],
          compare: { fields: [], runs: [{ here: [], incoming: ['It opens at nine on weekdays.'] }] }
        }),
        post('Garden', { existing: true, key: 'e_garden', notes: ['A shortcode was left out.'] })
      ],
      { kind: 'markdown', source: 'museum' }
    );
    await open(p);
    const group = page.getByTestId('post-import-differs');
    expect(await group.getByRole('heading').textContent()).toBe('2 posts already here differ from the folder');
    expect(await group.getByTestId('post-import-differs-row').allInnerTexts()).toEqual([
      'Directions\n/blog/directions/\n\nIts text differs from the folder.\n\nCompare',
      'Yellow room\n/blog/yellow room/\n\nIts text differs from the folder.\n\nCompare'
    ]);
    // The one the same as the folder's folds away, its routine note with it; skipping offers nothing to keep.
    expect(await page.getByTestId('post-import-existing').locator('summary').innerText()).toBe(
      '1 other post already here is the same as in the folder'
    );
    expect(await page.getByText('A shortcode was left out.').isVisible()).toBe(false);
    expect(await page.getByTestId('post-import-keep').count()).toBe(0);
    // Compared from the keyboard, the two versions side by side, neither said to be the one that changed.
    await page.getByLabel('Compare the versions of “Directions”').focus();
    await page.keyboard.press('Enter');
    const compared = page.getByTestId('post-import-compare').first();
    expect(await compared.isVisible()).toBe(true);
    expect(await compared.getByRole('group', { name: 'In this project' }).innerText()).toContain('Walk up from the harbour.');
    expect(await compared.getByRole('group', { name: 'In the folder' }).innerText()).toContain(
      'Take the 12 bus to Hill Street.\n\nThe entrance is on the left.'
    );
    expect(await group.innerText()).not.toMatch(/\b(?:changed|edited|added|removed|newer|older)\b/i);
    // Tab goes on from one post's Compare to the next post's.
    await page.keyboard.press('Tab');
    expect(await page.evaluate('document.activeElement?.getAttribute("aria-label")')).toBe('Compare the versions of “Yellow room”');
    // Updating, each may be kept: Directions is, reached by Shift+Tab from its Compare and ticked by Space. Import waits
    // while what updating the rest brings is counted, then says it.
    await page.evaluate(
      `window.__keep = () => new Promise((done) => (window.__release = () => done(${JSON.stringify({ ok: true, update: { ...p.update!, posts: 2 } })})))`
    );
    await page.getByTestId('post-import-update').check();
    expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Update 3 posts');
    // Garden, the same as the folder's, can be kept too, from its line in the fold: a picture replaced here under the
    // same name and size reads as the same.
    expect(await page.getByLabel('Keep the version in this project: “Garden”').count()).toBe(1);
    const keep = page.getByLabel('Keep the version in this project: “Directions”');
    await page.getByLabel('Compare the versions of “Directions”').focus();
    await page.keyboard.press('Shift+Tab');
    expect(await page.evaluate('document.activeElement?.getAttribute("aria-label")')).toBe(
      'Keep the version in this project: “Directions”'
    );
    await page.keyboard.press('Space');
    expect(await keep.isChecked()).toBe(true);
    await page.getByText('Counting what updating brings without the posts kept…').waitFor();
    expect(await page.getByTestId('post-import-confirm').isDisabled()).toBe(true);
    await page.waitForFunction('typeof window.__release === "function"');
    await page.evaluate('window.__release()');
    await page.getByText('Update 2 posts', { exact: true }).last().waitFor();
    expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Update 2 posts');
    expect(await page.getByTestId('post-import-existing-count').textContent()).toContain(
      '3 posts are already in the project: 2 will be updated from the folder, and 1 you chose to keep will be left as it is.'
    );
    await page.evaluate(`window.__result = ${JSON.stringify({ ok: true, imported: 0, updated: 2, kept: 1 })}`);
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
    expect(await page.evaluate('window.__calls')).toEqual([
      ['keep', 'r1', 'w1', ['e_dir']],
      ['commit', 'r1', 'w1', false, 'update', { keepPosts: ['e_dir'] }]
    ]);
    expect(await page.evaluate('window.__toasts')).toEqual(['Updated 2 posts. Kept 1 post as it was.']);
  });

  it('issue 5708: shows a post that keeping another changes, as the recount says, and offers the rest of a cut paragraph', async () => {
    const p = preview(
      [
        post('Hail', {
          existing: true,
          key: 'e_hail',
          differs: ['text'],
          compare: { fields: [], runs: [{ here: ['Ice'], incoming: ['Ice and snow'] }], cut: true }
        }),
        post('Weather', { existing: true, key: 'e_weather' })
      ],
      { kind: 'markdown', source: 'museum' }
    );
    await open(p);
    // Cut short, though no paragraph is left out: the rest is offered.
    await page.getByLabel('Compare the versions of “Hail”').click();
    expect(await page.getByText('Long paragraphs are cut short.').isVisible()).toBe(true);
    expect(await page.getByRole('button', { name: 'Show all of it' }).count()).toBe(1);
    // Keeping Hail changes what updating Weather writes: the recount for that choice says so, and Weather joins the
    // posts that differ. Kept itself, it is never among those the recount names.
    const weather = {
      key: 'e_weather',
      differs: ['text'],
      compare: { fields: [], runs: [{ here: ['See hail.'], incoming: ['See hail.'], same: true }] }
    };
    const answer = (posts: unknown[], n: number) => JSON.stringify({ ok: true, update: { ...p.update!, posts: n }, posts });
    await page.evaluate(
      `window.__keep = (keys) => keys.includes('e_weather') ? (${answer([], 1)}) : keys.includes('e_hail') ? (${answer([weather], 1)}) : (${answer([], 2)})`
    );
    await page.getByTestId('post-import-update').check();
    expect(await page.getByTestId('post-import-existing').locator('summary').innerText()).toBe(
      '1 other post already here is the same as in the folder'
    );
    const keep = (title: string) => page.getByLabel(`Keep the version in this project: “${title}”`);
    await keep('Hail').check();
    await page.getByText('Update 1 post', { exact: true }).last().waitFor();
    const group = page.getByTestId('post-import-differs');
    expect(await group.getByRole('heading').textContent()).toBe('2 posts already here differ from the folder');
    expect(await page.getByTestId('post-import-existing').count()).toBe(0);
    expect(await group.getByTestId('post-import-differs-row').nth(1).innerText()).toContain('Its text differs from the folder.');
    // Weather kept too, then Hail let go: Weather's row stays where it was ticked, saying it stays as it is.
    await keep('Weather').check();
    await keep('Hail').uncheck();
    await page.getByText('It stays as it is in this project.').waitFor();
    expect(await group.getByRole('heading').textContent()).toBe('A post already here differs from the folder');
    expect(await keep('Weather').isChecked()).toBe(true);
    // Neither kept: updating them all leaves Weather as it is, and its row stays, saying so, with its box to tick again.
    await keep('Weather').uncheck();
    await page.getByText('Update 2 posts', { exact: true }).last().waitFor();
    expect(await group.getByTestId('post-import-differs-row').nth(1).innerText()).toContain('Updating leaves it as it is.');
    expect(await keep('Weather').isChecked()).toBe(false);
  });

  it('issue 5708: keeps a long mixed archive workable at laptop size, and cancels without importing', async () => {
    const long = {
      fields: [{ label: 'Title', here: 'Old', incoming: 'New' }],
      runs: [{ here: ['First.'], incoming: ['Second.'] }],
      more: 30
    };
    const posts = [
      ...Array.from({ length: 240 }, (_, i) =>
        i % 6 === 0
          ? post(`Post ${i}`, {
              existing: true,
              key: `e${i}`,
              differs: i === 0 ? ['title', 'text'] : ['tags'],
              compare: i === 0 ? long : { fields: [{ label: 'Tags', here: 'museum', incoming: 'museum, family' }], runs: [] }
            })
          : post(`Post ${i}`, { existing: true, key: `e${i}` })
      ),
      ...Array.from({ length: 20 }, (_, i) => post(`New ${i}`))
    ];
    await open(preview(posts), 'post-import-existing-count', { width: 1280, height: 720 });
    expect(await page.getByTestId('post-import-differs').getByRole('heading').textContent()).toBe(
      '40 posts already here differ from the export'
    );
    expect(await page.getByTestId('post-import-existing').locator('summary').innerText()).toBe(
      '200 other posts already here are the same as in the export'
    );
    // A long comparison shows its first pages, and the rest when asked.
    await page.evaluate(
      `window.__compare = ${JSON.stringify({ fields: long.fields, runs: [{ here: ['First.', 'Third.'], incoming: ['Second.', 'Fourth.'] }] })}`
    );
    await page.getByLabel('Compare the versions of “Post 0”').click();
    expect(await page.getByText('30 more paragraphs differ.').isVisible()).toBe(true);
    await page.getByRole('button', { name: 'Show all of it' }).click();
    await page.getByText('Fourth.').waitFor();
    // The dialog's buttons stay in view while the long list and an open comparison scroll.
    await page.getByLabel('Compare the versions of “Post 234”').scrollIntoViewIfNeeded();
    const confirm = await page.getByTestId('post-import-confirm').boundingBox();
    expect(confirm && confirm.y + confirm.height).toBeLessThanOrEqual(720);
    // Keeping one, then leaving with Escape: nothing is imported.
    await page.evaluate(`window.__keep = () => (${JSON.stringify({ ok: true, update: { ...preview(posts).update!, posts: 239 } })})`);
    await page.getByTestId('post-import-update').check();
    await page.getByLabel('Keep the version in this project: “Post 6”').check();
    await page.keyboard.press('Escape');
    await page.waitForFunction('window.__modal === null');
    const calls = (await page.evaluate('window.__calls')) as unknown[][];
    expect(calls.filter((c) => c[0] === 'commit')).toEqual([]);
    expect(calls).toContainEqual(['compare', 'r1', 'w1', 'e0', []]);
    expect(calls[calls.length - 1]).toEqual(['cancel', 'r1']);
  });

  it('issue 2241: offers to update the posts of a Markdown folder imported before from the folder', async () => {
    await open(
      preview([post('Zero-copy IO', { existing: true }), post('Latin notes', { existing: true })], { kind: 'markdown', source: 'posts' })
    );
    expect(await page.getByLabel('Skip them').isChecked()).toBe(true);
    expect(await page.getByLabel('Update them from the folder').count()).toBe(1);
    await page.getByTestId('post-import-update').check();
    expect(await page.getByTestId('post-import-existing-count').textContent()).toBe(
      '2 posts are already in the project, so they will be updated from the folder. Changes made to them here are lost.'
    );
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
    expect(await page.evaluate('window.__calls')).toEqual([['commit', 'r1', 'w1', false, 'update']]);
  });

  it('issue 3701: names a WordPress database dump and its site as the source, and updates from the dump', async () => {
    const p = preview([post('Autumn'), post('Winter', { existing: true })], {
      source: 'backup.data',
      site: 'https://riverside.example',
      dump: true,
      searchSettings: 0
    });
    await open(p);
    expect(await page.getByText('The database dump “backup.data” (https://riverside.example)', { exact: true }).count()).toBe(1);
    expect(await page.getByTestId('post-import-search-settings').textContent()).toBe('None in the database dump for the new posts');
    expect(await page.getByLabel('Update them from the database dump').count()).toBe(1);
    await page.getByTestId('post-import-update').check();
    expect(await page.getByTestId('post-import-existing-count').textContent()).toContain(
      '1 post is already in the project, so it will be updated from the database dump.'
    );
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
    expect(await page.evaluate('window.__calls')).toEqual([['commit', 'r1', 'w1', false, 'update']]);
  });

  it('issue 5582: says once, under where it is from, when the export’s text may have come out wrong', async () => {
    const note =
      'Some of the export’s text isn’t written in UTF-8 as it says, so some of its letters may have come out wrong. Check the imported text.';
    await open(
      preview([post('Autumn'), post('Winter', { existing: true })], {
        source: 'export.xml',
        site: 'https://riverside.example',
        readNote: note
      })
    );
    expect(await page.getByTestId('post-import-read-note').count()).toBe(1);
    expect(await page.getByTestId('post-import-read-note').isVisible()).toBe(true);
    expect(await page.getByTestId('post-import-read-note').textContent()).toBe(` ${note}`);
    // In the From row, after the export's own name.
    const from = page.getByTestId('post-import-read-note').locator('xpath=..');
    expect(await from.textContent()).toBe(`export.xml (https://riverside.example) ${note}`);
    await page.context().close();
    await open(preview([post('Autumn'), post('Winter', { existing: true })], { source: 'export.xml' }));
    expect(await page.getByTestId('post-import-read-note').count()).toBe(0);
  });

  it('issue 1512: counts the old category and tag addresses of the posts it imports, skipping or updating', async () => {
    const p = preview([post('Autumn'), post('Winter', { existing: true })], { redirects: 1 });
    p.archiveRedirects = { kept: 1, pending: 0, lost: [] };
    // Updating brings a tag only the post already here has, which waits for a published post, and one that can't be kept.
    p.update!.archiveRedirects = { kept: 3, pending: 1, lost: [{ from: '/tag/rye/', reason: 'it is the address of the page “Rye”' }] };
    await open(p);
    await page.getByText(/^2 keep working$/).waitFor();
    await page.getByTestId('post-import-update').check();
    await page.getByText(/^3 keep working, 1 once a post in its archive is published, 1 can’t/).waitFor();
    expect(await page.getByTestId('post-import-archives-lost').textContent()).toBe(
      '/tag/rye/ can’t keep working: it is the address of the page “Rye”.'
    );
    await page.getByLabel('Skip them').check();
    await page.getByText(/^2 keep working$/).waitFor();
    expect(await page.getByTestId('post-import-archives-lost').count()).toBe(0);
  });

  it('issue 2131: offers the missing pictures to download, naming the hosts, and downloads only when asked', async () => {
    const missing = [
      {
        post: 'Autumn',
        ref: 'https://riverside.example/wp-content/uploads/a.jpg',
        problem: 'it is not in the chosen folder',
        notFound: true as const
      }
    ];
    const postTypes = [{ type: 'post', count: 2, chosen: true }];
    const p = preview([post('Autumn'), post('Winter', { existing: true })], {
      postTypes,
      missing,
      missingCount: 1,
      downloads: { offered: 1, hosts: ['riverside.example'], from: 'posts', downloaded: 0, failed: 0 }
    });
    p.update!.missing = [
      ...missing,
      { post: 'Winter', ref: 'https://cdn.example/b.jpg', problem: 'it is not in the chosen folder', notFound: true as const }
    ];
    p.update!.missingCount = 2;
    p.update!.downloads = { offered: 2, hosts: ['riverside.example', 'cdn.example'], from: 'both', downloaded: 0, failed: 0 };
    await open(p);
    const offer = page.getByTestId('post-import-download');
    expect(await offer.getByRole('heading').textContent()).toContain('1 picture will be left out');
    expect(await offer.textContent()).toContain('a.jpg in “Autumn”: it is not in the chosen folder.');
    expect(await offer.textContent()).toContain(
      'It may still be on riverside.example. Downloading asks that site for this picture only, over a secure connection'
    );
    expect(await page.getByTestId('post-import-download-apply').textContent()).toBe(' Download 1 picture');
    // Opening the review asked for nothing.
    expect(await page.evaluate('window.__calls')).toEqual([]);
    // Updating the posts already here offers their pictures too, from each host they name.
    await page.getByTestId('post-import-update').check();
    expect(await offer.textContent()).toContain(
      'They may still be on riverside.example, cdn.example. Downloading asks those sites for these pictures only'
    );
    // Each picture is listed with the post or page that shows it (#2783), and a reason they share is said once (#5953).
    expect(await offer.getByRole('heading').textContent()).toContain('2 pictures will be left out');
    expect(await offer.textContent()).toContain('None of them is in the chosen folder.');
    expect(await offer.textContent()).toContain('b.jpg in “Winter”.');
    const after = preview([post('Autumn'), post('Winter', { existing: true })], {
      id: 'r2',
      postTypes,
      pictures: 1,
      missing: [],
      downloads: { offered: 0, hosts: [], from: 'posts', downloaded: 1, failed: 0 }
    });
    after.update!.missing = [
      { post: 'Winter', ref: 'https://cdn.example/b.jpg', problem: 'it could not be downloaded: cdn.example answered 404' }
    ];
    after.update!.missingCount = 1;
    after.update!.downloads = { offered: 0, hosts: [], from: 'posts', downloaded: 1, failed: 1 };
    await page.evaluate((r) => void ((globalThis as unknown as { __refresh: unknown }).__refresh = { ok: true, preview: r }), after);
    // While it downloads, importing waits, and the status says where it is asking.
    await page.evaluate('void (window.__reading = new Promise((r) => (window.__go = r)))');
    await page.getByTestId('post-import-download-apply').click();
    await expect
      .poll(() => page.getByTestId('post-import-status').textContent())
      .toBe('Downloading the pictures from riverside.example, cdn.example…');
    expect(await page.getByTestId('post-import-confirm').isDisabled()).toBe(true);
    expect(await page.getByTestId('post-import-download-apply').isDisabled()).toBe(true);
    await page.evaluate('window.__go()');
    await page.getByTestId('post-import-download-result').waitFor();
    expect(await page.evaluate('window.__calls')).toEqual([['refresh', 'r1', 'w1', ['post'], 'update']]);
    expect(await page.getByTestId('post-import-download-result').textContent()).toBe(
      '1 picture was downloaded, and is added to Assets when you import. 1 picture could not be downloaded: it is listed below, with why.'
    );
    // The result has focus, the choice to update stands, and nothing more is offered.
    expect(await page.evaluate('document.activeElement?.dataset.testid')).toBe('post-import-download-result');
    expect(await page.getByTestId('post-import-update').isChecked()).toBe(true);
    expect(await page.getByTestId('post-import-download-apply').count()).toBe(0);
    expect(await page.getByTestId('post-import-downloaded').textContent()).toBe(' (1 downloaded from the old site)');

    // Imported, the picture that could not be downloaded is listed with why, and the result stays to say so.
    await page.getByTestId('post-import-confirm').click();
    await page.getByTestId('post-import-result-lead').waitFor();
    expect(await page.getByTestId('post-import-result-lead').textContent()).toBe(
      'The import is done, but 1 picture was left out during review, as it could not be downloaded from the old site, so its post shows without it.'
    );
    expect(await page.getByText('it could not be downloaded: cdn.example answered 404', { exact: false }).count()).toBe(1);
    expect(await page.evaluate('window.__toasts ?? []')).toEqual([]);
  });

  it('issue 2131: says what came of a download in which every picture arrived, and asks nothing on Skip', async () => {
    const p = preview([post('Autumn')], {
      missing: [
        { post: 'Autumn', ref: 'https://riverside.example/a.jpg', problem: 'it is not in the chosen folder', notFound: true as const }
      ],
      missingCount: 1,
      downloads: { offered: 1, hosts: ['riverside.example'], from: 'pages', downloaded: 0, failed: 0 },
      update: undefined
    });
    await open(p, 'post-import-download');
    // The picture is listed under the page that shows it (#2783).
    expect(await page.getByTestId('post-import-download').textContent()).toContain('a.jpg in “Autumn”: it is not in the chosen folder.');
    await page.evaluate(
      (r) => void ((globalThis as unknown as { __refresh: unknown }).__refresh = { ok: true, preview: r }),
      preview([post('Autumn')], {
        id: 'r2',
        pictures: 1,
        downloads: { offered: 0, hosts: [], from: 'posts', downloaded: 1, failed: 0 },
        update: undefined
      })
    );
    await page.getByTestId('post-import-download-apply').click();
    await page.getByTestId('post-import-download-result').waitFor();
    expect(await page.evaluate('window.__calls')).toEqual([['refresh', 'r1', 'w1', [], 'skip']]);
    expect(await page.getByTestId('post-import-download-result').textContent()).toBe(
      '1 picture was downloaded, and is added to Assets when you import.'
    );
    expect(await page.evaluate('document.activeElement?.dataset.testid')).toBe('post-import-download-result');
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
  });

  it('stops only updating when only updating has a problem', async () => {
    const p = preview([post('Autumn'), post('Winter', { existing: true })]);
    p.update!.problems = ['The posts bring 201 new tags, which would give the collection 201: it can have at most 200.'];
    await open(p);
    expect(await page.getByTestId('post-import-problems').count()).toBe(0);
    await page.getByTestId('post-import-update').check();
    expect(await page.getByTestId('post-import-problems').textContent()).toContain('201 new tags');
    expect(await page.getByTestId('post-import-confirm').count()).toBe(0);
    await page.getByLabel('Skip them').check();
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
    expect(await page.evaluate('window.__calls')).toEqual([['commit', 'r1', 'w1', false, 'skip']]);
  });

  const wpPage = (title: string, over: Partial<PostImportPreviewPage> = {}): PostImportPreviewPage => ({
    title,
    from: title,
    route: `/${title.toLowerCase()}/`,
    oldPath: `/${title.toLowerCase()}/`,
    draft: false,
    notes: [],
    ...over
  });

  it('issue 1847: lists the export’s pages, those to check first with why, and imports them with the posts', async () => {
    const p = preview([post('Autumn'), post('Winter', { existing: true })], {
      pages: [
        wpPage('Membership'),
        wpPage('About us', {
          route: '/about-2/',
          oldPath: '/about/',
          lostAddress: '/about/',
          notes: ['Its old address (/about/) can’t keep working, because it is the address of the page “About”.']
        }),
        wpPage('Plans', { draft: true, draftReason: 'it was private' }),
        wpPage('Hours', { existing: true })
      ],
      pageAddresses: { kept: 2, pending: 1, lost: 1 }
    });
    p.update!.posts = 1;
    await open(p);
    expect(await page.getByTestId('post-import-pages-count').textContent()).toBe('2 published and 1 draft');
    await page.getByText(/^1 keeps working, 1 once its page is published, 1 can’t$/).waitFor();
    // The page whose old address another holds is shown with why, and so is the draft; the rest come in as they are.
    await page.getByRole('heading', { name: 'Check these 2 pages' }).waitFor();
    const rows = page.getByTestId('post-import-page-row');
    expect(await rows.allTextContents()).toEqual([
      'About us/about-2/Its old address (/about/) can’t keep working, because it is the address of the page “About”.',
      'PlansDraft/plans/Kept as a draft: it was private.',
      'Membership/membership/',
      'Hours/hours/'
    ]);
    await page.getByRole('heading', { name: '1 other page comes in as it is' }).waitFor();
    await page.getByText('1 page already here, left as it is').waitFor();
    expect(await page.getByTestId('post-import-existing-count').textContent()).toBe(
      '1 post and 1 page are already in the project, so they will be left as they are.'
    );
    expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Import 1 post and 3 pages');
    await page.getByTestId('post-import-update').check();
    // The page already here is updated with the post (#2276).
    await page.getByText('1 page already here, updated from the export').waitFor();
    expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Import 1 post and 3 pages, and update 1 post and 1 page');
    await page.getByLabel('Skip them').check();
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
    expect(await page.evaluate('window.__toasts')).toEqual(['Imported 1 post and 3 pages.']);
  });

  it('issue 1847: imports an export of pages alone, with no collection to go into, and says when they are all here', async () => {
    const only = preview([], { pages: [wpPage('Contact')], pageAddresses: { kept: 1, pending: 0, lost: 0 }, update: undefined });
    await open(only, 'post-import-confirm');
    expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Import 1 page');
    expect(await page.getByText(/^Into$/).count()).toBe(0);
    expect(await page.getByText(/^Posts$/).count()).toBe(0);
    // What the import did, as it answers: never the review's count in its place.
    await page.evaluate('window.__result = { ok: true, imported: 0, updated: 0, importedPages: 2 }');
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
    expect(await page.evaluate('window.__toasts')).toEqual(['Imported 2 pages.']);
    await page.context().close();
    await open(preview([], { pages: [wpPage('Contact', { existing: true })], update: undefined }), 'post-import-existing-count');
    await page.getByRole('heading', { name: 'This page is already in the project' }).waitFor();
    expect(await page.getByTestId('post-import-confirm').count()).toBe(0);
  });

  it('issue 2276: offers to update the pages already here, showing each as the chosen way leaves it', async () => {
    const p = preview([], { pages: [wpPage('Contact', { existing: true, draft: true, draftHere: false, draftReason: 'it was private' })] });
    await open(p);
    // Skipped by default: nothing to do, and the page shows as it is now.
    expect(await page.getByTestId('post-import-existing-count').textContent()).toBe(
      '1 page is already in the project, so it will be left as it is.'
    );
    expect(await page.getByRole('radiogroup', { name: 'The pages already in the project' }).count()).toBe(1);
    expect(await page.getByTestId('post-import-confirm').count()).toBe(0);
    await page.getByText('1 page already here, left as it is', { exact: true }).click();
    expect(await page.getByTestId('post-import-page-row').allTextContents()).toEqual(['Contact/contact/']);
    await page.getByTestId('post-import-update').check();
    expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Update 1 page');
    // Updating makes it a draft, and says why.
    expect(await page.getByTestId('post-import-page-row').allTextContents()).toEqual([
      'ContactDraft/contact/Kept as a draft: it was private.Updating makes it a draft, so it comes off the site at the next publish.'
    ]);
    await page.evaluate('window.__result = { ok: true, imported: 0, updated: 0, importedPages: 0, updatedPages: 1 }');
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
    expect(await page.evaluate('window.__calls')).toEqual([['commit', 'r1', 'w1', false, 'update']]);
    expect(await page.evaluate('window.__toasts')).toEqual(['Updated 1 page.']);
  });

  it('issue 6213: lists the pages that differ, Home among them, keeps the one chosen or every page while the posts update', async () => {
    const runs = (here: string, incoming: string) => ({ fields: [], runs: [{ here: [here], incoming: [incoming] }] });
    const p = preview(
      [
        post('Remote work', {
          existing: true,
          key: 'e_remote',
          differs: ['text'],
          compare: runs('Core hours ten to three.', 'Work from home on Fridays.')
        })
      ],
      {
        pages: [
          wpPage('Welcome', {
            route: '/',
            existing: true,
            key: 'pg_home',
            differs: ['text'],
            compare: runs('Jobs in the city, with step-free access.', 'Jobs in the city.')
          }),
          wpPage('Advice', {
            existing: true,
            key: 'pg_adv',
            differs: ['text'],
            compare: runs('Ask about step-free directions.', 'Send your CV.')
          }),
          wpPage('Hours', { existing: true, key: 'pg_hours' })
        ]
      }
    );
    await open(p);
    const group = page.getByTestId('post-import-pages-differ');
    expect(await group.getByRole('heading').textContent()).toBe('2 pages already here differ from the export');
    expect(await group.getByTestId('post-import-differs-row').allInnerTexts()).toEqual([
      'Welcome\n/\n\nIts text differs from the export.\n\nCompare',
      'Advice\n/advice/\n\nIts text differs from the export.\n\nCompare'
    ]);
    expect(await page.getByTestId('post-import-pages-existing').locator('summary').innerText()).toBe(
      '1 other page already here is the same as in the export'
    );
    // Compared side by side, as a post is.
    await page.getByLabel('Compare the versions of “Advice”').click();
    const compared = group.getByTestId('post-import-compare');
    expect(await compared.getByRole('group', { name: 'In this project' }).innerText()).toContain('Ask about step-free directions.');
    expect(await compared.getByRole('group', { name: 'In the export' }).innerText()).toContain('Send your CV.');
    // Skipping offers nothing to keep.
    expect(await page.getByTestId('post-import-keep').count()).toBe(0);
    expect(await page.getByTestId('post-import-keep-pages').count()).toBe(0);

    // Updating, each page may be kept, Home too, and every page at once; Import counts again for the choice.
    await page.evaluate(`window.__keep = () => ({ ok: true, update: { ...${JSON.stringify(p.update)}, pages: window.__pagesLeft } })`);
    await page.getByTestId('post-import-update').check();
    expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Update 1 post and 3 pages');
    expect(await page.getByLabel('Keep the version in this project: “Welcome”').count()).toBe(1);
    await page.evaluate('window.__pagesLeft = 2');
    await page.getByLabel('Keep the version in this project: “Advice”').check();
    await page.getByText('Update 1 post and 2 pages', { exact: true }).last().waitFor();
    expect(await page.getByTestId('post-import-existing-count').textContent()).toContain('1 you chose to keep will be left as it is');
    expect(await page.getByTestId('post-import-keep-pages').isChecked()).toBe(false);
    await page.evaluate('window.__pagesLeft = 0');
    await page.getByLabel('Keep every page as it is').check();
    await page.getByText('Update 1 post', { exact: true }).last().waitFor();
    expect(await page.getByLabel('Keep the version in this project: “Welcome”').isChecked()).toBe(true);
    expect(await page.getByLabel('Keep the version in this project: “Hours”').isChecked()).toBe(true);
    expect(await page.getByTestId('post-import-existing-count').textContent()).toContain('3 you chose to keep will be left as they are');
    await page.evaluate(`window.__result = ${JSON.stringify({ ok: true, imported: 0, updated: 1, updatedPages: 0, keptPages: 3 })}`);
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
    const calls = (await page.evaluate('window.__calls')) as unknown[][];
    expect(calls.filter((c) => c[0] === 'keep').map((c) => c.slice(3))).toEqual([
      [[], ['pg_adv']],
      [[], ['pg_adv', 'pg_home', 'pg_hours']]
    ]);
    expect(calls.at(-1)).toEqual(['commit', 'r1', 'w1', false, 'update', { keepPages: ['pg_home', 'pg_adv', 'pg_hours'] }]);
    expect(await page.evaluate('window.__toasts')).toEqual(['Updated 1 post. Kept 3 pages as they were.']);
  });

  it('issue 6213: keeps a page to check where it is, and lets every page go again', async () => {
    const p = preview([post('Remote work', { existing: true, key: 'e_remote' })], {
      pages: [
        wpPage('Contact', { existing: true, key: 'pg_contact', draft: true, draftHere: false, draftReason: 'it was private' }),
        wpPage('Hours', { existing: true, key: 'pg_hours' })
      ]
    });
    await open(p);
    await page.evaluate(`window.__keep = () => ({ ok: true, update: { ...${JSON.stringify(p.update)}, pages: window.__pagesLeft ?? 2 } })`);
    await page.getByTestId('post-import-update').check();
    const check = page.getByRole('region', { name: 'Check this page already here' });
    expect(await check.getByTestId('post-import-page-row').innerText()).toContain(
      'Updating makes it a draft, so it comes off the site at the next publish.'
    );
    // Kept from its row, it stays there, as it is now: published, with nothing updating would do to it.
    await page.evaluate('window.__pagesLeft = 1');
    await check.getByLabel('Keep the version in this project: “Contact”').check();
    await page.getByText('Update 1 post and 1 page', { exact: true }).last().waitFor();
    const row = check.getByTestId('post-import-page-row');
    expect(await row.innerText()).not.toContain('Updating makes it a draft');
    expect(await row.getByLabel('Keep the version in this project: “Contact”').isChecked()).toBe(true);
    // Every page kept, then none again.
    await page.evaluate('window.__pagesLeft = 0');
    await page.getByLabel('Keep every page as it is').check();
    await page.getByText('Update 1 post', { exact: true }).last().waitFor();
    await page.getByLabel('Keep every page as it is').uncheck();
    expect(await page.getByLabel('Keep the version in this project: “Contact”').isChecked()).toBe(false);
    expect(await page.getByLabel('Keep the version in this project: “Hours”').isChecked()).toBe(false);
    expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Update 1 post and 2 pages');
  });

  it('issue 6213: says no more that updating drafts a page linked to once that page is kept', async () => {
    const updates =
      'It links to the page “Contact”, which updating the pages already here makes a draft: publish that page, or change the link, before the website is exported.';
    const p = {
      ...preview([post('Remote work', { notes: [updates] }), post('Old news', { existing: true, key: 'e_old' })], {
        pages: [
          wpPage('Contact', { existing: true, key: 'pg_contact', draft: true, draftHere: false }),
          wpPage('Jobs', { notes: [updates] })
        ]
      }),
      draftLinkNotes: {
        pg_contact: {
          updates,
          isDraft:
            'It links to the page “Contact”, which is a draft: publish that page, or change the link, before the website is exported.'
        }
      }
    };
    await open(p);
    await page.evaluate(`window.__keep = () => ({ ok: true, update: ${JSON.stringify(p.update)} })`);
    await page.getByTestId('post-import-update').check();
    const dialog = page.getByRole('dialog');
    expect(await dialog.innerText()).toContain(updates);
    await page.getByLabel('Keep the version in this project: “Contact”').check();
    // Neither the post nor the page linking to it says so.
    await expect.poll(() => dialog.getByText(updates, { exact: true }).count()).toBe(0);
    // Let go again, the note is back.
    await page.getByLabel('Keep the version in this project: “Contact”').uncheck();
    await expect.poll(() => dialog.getByText(updates, { exact: true }).count()).toBe(2);
  });

  it('issue 6316: lists a post the same as the export’s whose link updating breaks, and lets it go once the post linked to is kept', async () => {
    const updates =
      'It links to “Print tutor”, which updating the posts already here makes a draft: publish that post, or change the link, before the website is exported.';
    const p = {
      ...preview([
        post('Print tutor', {
          existing: true,
          key: 'e_job',
          draft: true,
          draftHere: false,
          differs: ['text'],
          compare: { fields: [], runs: [{ here: ['Apply by Friday.'], incoming: ['This position has been filled.'] }] }
        }),
        post('Benchwork', { existing: true, key: 'e_help', notes: [updates] }),
        post('Garden', { existing: true, key: 'e_garden' })
      ]),
      draftPostLinkNotes: {
        e_job: {
          updates,
          isDraft: 'It links to “Print tutor”, which is a draft: publish that post, or change the link, before the website is exported.'
        }
      }
    };
    await open(p);
    await page.evaluate(`window.__keep = () => ({ ok: true, update: ${JSON.stringify(p.update)} })`);
    // Skipped, nothing changes: both fold away as the same as the export.
    expect(await page.getByTestId('post-import-existing').locator('summary').innerText()).toBe(
      '2 other posts already here are the same as in the export'
    );
    await page.getByTestId('post-import-update').check();
    // Updating, the post linking to the one it makes a draft is to check, before anything is imported.
    const checked = page.locator('[aria-labelledby="post-import-check-updated"]');
    expect(await checked.getByRole('heading').textContent()).toBe('Check this post already here');
    expect(await checked.getByTestId('post-import-row').allInnerTexts()).toEqual([expect.stringContaining(updates)]);
    expect(await checked.getByTestId('post-import-row').innerText()).toContain('Benchwork');
    expect(await page.getByTestId('post-import-existing').locator('summary').innerText()).toBe(
      '1 other post already here is the same as in the export'
    );
    expect(await page.getByRole('dialog').innerText()).toMatch(/To check\s+1 post, listed below/);
    // It keeps the box it had in the fold.
    expect(await checked.getByLabel('Keep the version in this project: “Benchwork”').isChecked()).toBe(false);
    // Print tutor kept as it is stays published: the link is fine, and the post folds away again.
    await page.getByLabel('Keep the version in this project: “Print tutor”').check();
    await expect.poll(() => checked.count()).toBe(0);
    expect(await page.getByRole('dialog').getByText(updates, { exact: true }).count()).toBe(0);
    await expect
      .poll(() => page.getByTestId('post-import-existing').locator('summary').innerText())
      .toBe('2 other posts already here are the same as in the export');
    // Let go again, it is back.
    await page.getByLabel('Keep the version in this project: “Print tutor”').uncheck();
    await expect.poll(() => checked.getByTestId('post-import-row').count()).toBe(1);
  });

  it('issue 2132: reads the export again with the post types ticked, and imports only the review it then shows', async () => {
    const types = [
      { type: 'post', count: 3, chosen: true },
      { type: 'portfolio', count: 2, chosen: false }
    ];
    await open(preview([post('Autumn'), post('Winter'), post('Spring')], { postTypes: types }), 'post-import-types');
    expect(await page.getByTestId('post-import-types').textContent()).toBe(' Posts 3 Portfolio 2');
    expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Import 3 posts');
    expect(await page.getByTestId('post-import-types-apply').count()).toBe(0);
    // Ticked differently, the review must be read again before anything imports.
    await page.getByRole('checkbox', { name: 'portfolio' }).check();
    await page.getByRole('checkbox', { name: 'Posts' }).uncheck();
    // Update review takes Import's place until it is read again.
    expect(await page.getByTestId('post-import-confirm').count()).toBe(0);
    expect(await page.getByTestId('post-import-types-apply').textContent()).toBe('Update review');
    await page.evaluate(
      `window.__reading = new Promise((r) => (window.__go = r)); window.__refresh = ${JSON.stringify({ ok: true, preview: preview([post('Wedding cake', { route: '/blog/wedding-cake/' }), post('Birthday cake', { route: '/blog/birthday-cake/' })], { id: 'r2', postTypes: types.map((t) => ({ ...t, chosen: t.type === 'portfolio' })) }) })}`
    );
    await page.getByTestId('post-import-types-apply').click();
    await expect.poll(() => page.getByTestId('post-import-status').textContent()).toBe('Updating the review…');
    expect(await page.getByTestId('post-import-confirm').count()).toBe(0);
    expect(await page.getByTestId('post-import-types-apply').isDisabled()).toBe(true);
    await page.evaluate('window.__go()');
    await page.getByTestId('post-import-types-apply').waitFor({ state: 'detached' });
    expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Import 2 posts');
    expect(await page.getByTestId('post-import-row').allTextContents()).toEqual([
      expect.stringContaining('Wedding cake'),
      expect.stringContaining('Birthday cake')
    ]);
    // Focus goes back to the types, the button it was on being gone.
    await page.waitForFunction('document.activeElement?.closest("[data-testid=post-import-types]") != null', undefined, { timeout: 5000 });
    expect(await page.getByRole('checkbox', { name: 'portfolio' }).isChecked()).toBe(true);
    expect(await page.getByRole('checkbox', { name: 'Posts' }).isChecked()).toBe(false);
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
    expect(await page.evaluate('window.__calls')).toEqual([
      ['refresh', 'r1', 'w1', ['portfolio']],
      ['commit', 'r2', 'w1', false, 'skip']
    ]);
  });

  it('issue 6143: offers an export’s post types as a choice, not a failure, when choosing them is all that is left', async () => {
    const types = [
      { type: 'property', count: 12, chosen: false },
      { type: 'agent', count: 3, chosen: false }
    ];
    const prompt = 'Choose the post types to import from export.xml.';
    await open(preview([], { postTypes: types, chooseTypes: true, problems: [prompt] }), 'post-import-types');
    await page.getByRole('heading', { name: 'Choose the post types to import', exact: true }).waitFor();
    // Neither the red alert nor the empty list of what it would import.
    expect(await page.getByRole('alert').count()).toBe(0);
    expect(await page.getByTestId('post-import-problems').count()).toBe(0);
    expect(await page.locator('.import-review-icon-blocked').count()).toBe(0);
    expect(await page.getByText(/can’t be imported/).count()).toBe(0);
    expect(await page.getByText(/it would import$/).count()).toBe(0);
    expect(await page.getByText('Tick the post types to bring in as posts, then update the review.').count()).toBe(1);
    // The way on is there from the start, ready once a type is ticked.
    expect(await page.getByTestId('post-import-types-apply').textContent()).toBe('Update review');
    expect(await page.getByTestId('post-import-types-apply').isDisabled()).toBe(true);
    expect(await page.getByTestId('post-import-confirm').count()).toBe(0);
    await page.getByRole('checkbox', { name: 'property' }).check();
    expect(await page.getByTestId('post-import-types-apply').isDisabled()).toBe(false);
    await page.evaluate(
      `window.__refresh = ${JSON.stringify({ ok: true, preview: preview([post('Harbour house'), post('Hill cottage')], { id: 'r2', postTypes: types.map((t) => ({ ...t, chosen: t.type === 'property' })) }) })}`
    );
    await page.getByTestId('post-import-types-apply').click();
    await page.getByTestId('post-import-types-apply').waitFor({ state: 'detached' });
    expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Import 2 posts');
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
    expect(await page.evaluate('window.__calls')).toEqual([
      ['refresh', 'r1', 'w1', ['property']],
      ['commit', 'r2', 'w1', false, 'skip']
    ]);
    // Any other problem with it is still the failure it is.
    await page.context().close();
    await open(
      preview([], {
        postTypes: types,
        chooseTypes: true,
        problems: ['The Projects collection holds records rather than articles.', prompt]
      }),
      'post-import-problems'
    );
    await page.getByRole('heading', { name: 'These posts can’t be imported' }).waitFor();
    expect(await page.getByRole('alert').count()).toBe(1);
    expect(await page.getByTestId('post-import-problems').textContent()).toContain('holds records rather than articles');
    expect(await page.locator('.import-review-icon-blocked').count()).toBe(1);
  });

  it('issue 6154: counts a custom type’s old addresses unverified, and reads the dump again with the base ticked', async () => {
    const types = (confirmed: boolean, base = 'blog/tribe_events') => [
      { type: 'post', count: 0, chosen: false },
      { type: 'tribe_events', count: 2, chosen: true, address: { base, confirmed } }
    ];
    const events = [post('Wheel school'), post('Kiln night')];
    await open(preview(events, { dump: true, postTypes: types(false), redirectsUnverified: 2 }), 'post-import-type-bases');
    // Nothing kept, nothing lost: the two are unverified, and say where to confirm them.
    expect(await page.getByRole('button', { name: /2 unverified/ }).count()).toBe(1);
    expect(await page.getByText('None keep working').count()).toBe(0);
    expect(await page.getByTestId('post-import-type-bases').textContent()).toContain(
      'The database doesn’t say where the old site put Tribe events, so their old addresses are unverified.'
    );
    // Importing without confirming is still allowed.
    expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Import 2 posts');
    const base = page.getByRole('textbox', { name: 'Where Tribe events were on the old site' });
    expect(await base.inputValue()).toBe('blog/tribe_events');
    await base.fill('/event/');
    // Only ticking it confirms it: then the review must be read again.
    expect(await page.getByTestId('post-import-confirm').count()).toBe(1);
    await page.getByRole('checkbox', { name: 'Tribe events were at' }).check();
    expect(await page.getByTestId('post-import-confirm').count()).toBe(0);
    expect(await page.getByText('Update the review to keep the old addresses at the bases ticked.').count()).toBe(1);
    // A base that is no path from the site's address can't be sent.
    await base.fill('https://quay.example/event');
    expect(await page.getByTestId('post-import-types-apply').isDisabled()).toBe(true);
    expect(await page.getByText('Write the path alone, such as event.').count()).toBe(1);
    expect(await page.getByText('Write each base ticked as a path alone, such as event.').count()).toBe(1);
    await base.fill('/event/');
    await page.evaluate(
      `window.__refresh = ${JSON.stringify({ ok: true, preview: preview(events, { id: 'r2', dump: true, postTypes: types(true, 'event'), redirects: 2 }) })}`
    );
    await page.getByTestId('post-import-types-apply').click();
    await page.getByTestId('post-import-types-apply').waitFor({ state: 'detached' });
    expect(await page.getByRole('checkbox', { name: 'Tribe events were at' }).isChecked()).toBe(true);
    expect(await base.inputValue()).toBe('event');
    expect(await page.getByTestId('post-import-type-bases').textContent()).toContain('Their old addresses use the bases ticked.');
    expect(await page.getByRole('button', { name: /unverified/ }).count()).toBe(0);
    expect(await page.evaluate('window.__calls')).toEqual([
      ['refresh', 'r1', 'w1', ['tribe_events'], undefined, false, [], undefined, { typeBases: { tribe_events: 'event' } }]
    ]);
  });

  it('issue 6198: says which folder a grouping’s archives were in, shows why one is refused, and reads the review again', async () => {
    const row = { taxonomy: 'neighbourhood', label: 'Neighbourhoods', root: '/', folder: 'neighbourhood', confirmed: false };
    const unknown = [{ label: 'Neighbourhoods', terms: 2, reason: 'the export doesn’t say where the old site served them' }];
    const lost = { archiveRedirects: { kept: 0, pending: 0, lost: [], unknown } };
    await open(preview([post('Guide')], { ...lost, archiveFolders: [row] }), 'post-import-archive-folders');
    expect(await page.getByTestId('post-import-archives-unknown').textContent()).toBe(
      'The old addresses of 2 terms in Neighbourhoods can’t keep working: the export doesn’t say where the old site served them. Say which folder they were in, or add a redirect in Site settings, under Redirects, for each one you know.'
    );
    const tick = page.getByRole('checkbox', { name: 'Neighbourhoods were at' });
    const folder = page.getByRole('textbox', { name: 'Folder Neighbourhoods were in on the old site' });
    // Suggested, never used until ticked: importing without it is allowed.
    expect([await tick.isChecked(), await folder.inputValue()]).toEqual([false, 'neighbourhood']);
    expect(await page.getByTestId('post-import-confirm').count()).toBe(1);
    await tick.check();
    expect(await page.getByTestId('post-import-confirm').count()).toBe(0);
    expect(await page.getByText('Update the review to use the archive folders as ticked.').count()).toBe(1);
    // One no old address could be in can't be sent.
    await folder.fill('');
    expect(await page.getByText('Write the folder alone, such as topics.').count()).toBe(1);
    expect(await page.getByTestId('post-import-types-apply').isDisabled()).toBe(true);
    await folder.fill('/about/');
    const problem = 'It is the address of the page “About”.';
    await page.evaluate(
      `window.__refresh = ${JSON.stringify({ ok: true, preview: preview([post('Guide')], { ...lost, id: 'r2', archiveFolders: [{ ...row, folder: 'about', problem }] }) })}`
    );
    await page.getByTestId('post-import-types-apply').click();
    await page.getByText(problem).waitFor();
    expect([await tick.isChecked(), await folder.getAttribute('aria-invalid')]).toEqual([true, 'true']);
    // Refused, it is not used, and the import can go ahead without it or with another.
    expect(await page.getByTestId('post-import-confirm').count()).toBe(1);
    await folder.fill('area');
    expect(await page.getByText(problem).count()).toBe(0);
    await page.evaluate(
      `window.__refresh = ${JSON.stringify({ ok: true, preview: preview([post('Guide')], { id: 'r3', archiveRedirects: { kept: 2, pending: 0, lost: [] }, archiveFolders: [{ ...row, folder: 'area', confirmed: true }] }) })}`
    );
    await page.getByTestId('post-import-types-apply').click();
    await page.getByTestId('post-import-types-apply').waitFor({ state: 'detached' });
    expect(await page.getByTestId('post-import-archive-folders').textContent()).toContain(
      'Their terms’ old addresses use the folders ticked.'
    );
    expect(await page.getByTestId('post-import-archives-unknown').count()).toBe(0);
    expect(await page.evaluate('window.__calls.map((c) => [c[0], c[1], c[8]])')).toEqual([
      ['refresh', 'r1', { archiveFolders: { neighbourhood: 'about' } }],
      ['refresh', 'r2', { archiveFolders: { neighbourhood: 'area' } }]
    ]);
  });

  it('issue 6294: counts an export’s archive addresses in guessed folders as unverified, apart from those that keep working', async () => {
    const unverified = [
      { grouping: 'categories' as const, folder: '/category/', addresses: 4 },
      { grouping: 'tags' as const, folder: '/tag/', addresses: 1 }
    ];
    // A page builder's links stay the old site's, and say which lead to an unverified address.
    const oldSiteLinks = [
      { url: 'https://old.example/category/ferry/', posts: 0, pages: 1, to: '/blog/category/ferry/', unverified: true as const },
      {
        url: 'https://old.example/tag/tides/',
        posts: 0,
        pages: 1,
        to: '/blog/tag/tides/',
        pending: true as const,
        unverified: true as const
      },
      { url: 'https://old.example/author/sam/', posts: 0, pages: 1, to: '/blog/author/sam/' }
    ];
    await open(
      preview([post('Ferry')], { redirects: 1, archiveRedirects: { kept: 1, pending: 0, lost: [], unverified }, oldSiteLinks }),
      'post-import-archives-unverified'
    );
    expect(await page.getByTestId('post-import-old-links').locator('li').allTextContents()).toEqual([
      'https://old.example/category/ferry/, linked from 1 page, kept but unverified: it sends visitors to /blog/category/ferry/',
      'https://old.example/tag/tides/, linked from 1 page, kept but unverified: it sends visitors to /blog/tag/tides/ once a post in that archive is published',
      'https://old.example/author/sam/, linked from 1 page, kept working: it sends visitors to /blog/author/sam/'
    ]);
    const said = page.getByTestId('post-import-archives-unverified');
    // The post's address and the one archive known keep working; the five guessed are counted apart.
    expect(await said.locator('..').textContent()).toContain('2 keep working, 5 unverified');
    expect(await said.locator('li').allTextContents()).toEqual([
      'The export doesn’t say where the old site served its category archives, and no link in its posts and pages shows it, so 4 old addresses are kept in WordPress’s usual folder, /category/, unverified. If the old site used another folder, add a redirect in Site settings, under Redirects, for each one you know.',
      'The export doesn’t say where the old site served its tag archives, and no link in its posts and pages shows it, so one old address is kept in WordPress’s usual folder, /tag/, unverified. If the old site used another folder, add a redirect in Site settings, under Redirects, for each one you know.'
    ]);
    await page.context().close();
    // With none known, nothing is said to keep working, nor that none does.
    await open(
      preview([post('Ferry')], { archiveRedirects: { kept: 0, pending: 0, lost: [], unverified } }),
      'post-import-archives-unverified'
    );
    expect(await page.getByTestId('post-import-archives-unverified').locator('..').textContent()).toMatch(/^5 unverified/);
    expect(await page.getByText('None keep working').count()).toBe(0);
  });

  it('issue 3879: offers the posts’ custom fields unticked, and reads the export again with those ticked', async () => {
    const fields = [
      { key: 'capacity', name: 'capacity', label: 'Capacity', type: 'number' as const, count: 2, chosen: false, values: ['120', '80'] },
      {
        key: 'venue_url',
        name: 'venueUrl',
        label: 'Venue website',
        type: 'link' as const,
        count: 1,
        chosen: false,
        existing: true as const,
        values: ['https://hall.example/']
      }
    ];
    await open(preview([post('Open day'), post('Night walk')], { customFields: fields }), 'post-import-fields');
    // A row a field: its name, the values its posts keep, its kind and how many posts have it (#6151).
    const rows = page.getByTestId('post-import-fields').locator('label');
    expect(await rows.count()).toBe(2);
    expect(await rows.nth(0).innerText()).toMatch(/^Capacity\s+120\s*,?\s*80\s+Number\s*,?\s*in 2 posts$/);
    expect(await rows.nth(1).innerText()).toMatch(/^Venue website\s+https:\/\/hall\.example\/\s+Link, fills its field\s*,?\s*in 1 post$/);
    expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Import 2 posts');
    // Ticked, the review is read again before anything imports.
    await page.getByRole('checkbox', { name: 'Capacity' }).check();
    expect(await page.getByTestId('post-import-confirm').count()).toBe(0);
    expect(await page.getByText('Update the review to include your chosen custom fields.').count()).toBe(1);
    await page.evaluate(
      `window.__refresh = ${JSON.stringify({ ok: true, preview: preview([post('Open day'), post('Night walk')], { id: 'r2', customFields: fields.map((f) => ({ ...f, chosen: f.key === 'capacity' })) }) })}`
    );
    await page.getByTestId('post-import-types-apply').click();
    await page.getByTestId('post-import-types-apply').waitFor({ state: 'detached' });
    await page.waitForFunction('document.activeElement?.closest("[data-testid=post-import-fields]") != null', undefined, { timeout: 5000 });
    expect(await page.getByRole('checkbox', { name: 'Capacity' }).isChecked()).toBe(true);
    expect(await page.getByRole('checkbox', { name: 'Venue website' }).isChecked()).toBe(false);
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
    expect(await page.evaluate('window.__calls')).toEqual([
      ['refresh', 'r1', 'w1', [], undefined, false, [], ['capacity']],
      ['commit', 'r2', 'w1', false, 'skip']
    ]);
  });

  it('issue 6144: says where an export and a field disagree on its kind, and changes the field only when chosen', async () => {
    const field = (chosen: boolean) => ({
      key: 'move_in',
      name: 'moveIn',
      label: 'Available from',
      type: chosen ? ('date' as const) : ('number' as const),
      count: 1,
      chosen: true,
      existing: true as const,
      values: ['20270115'],
      conflict: {
        kind: 'date' as const,
        own: 'number' as const,
        acf: true as const,
        field: 'Move in',
        conversion: {
          chosen,
          values: 2,
          example: { from: '20270115', to: '2027-01-15' },
          unset: 1,
          uses: ['the filters and sort its index gives visitors']
        }
      }
    });
    const pets = {
      key: 'pets_allowed',
      name: 'petsAllowed',
      label: 'Pets allowed',
      type: 'number' as const,
      count: 1,
      chosen: true,
      existing: true as const,
      values: ['2'],
      conflict: {
        kind: 'boolean' as const,
        own: 'number' as const,
        field: 'Pets allowed',
        conversion: { chosen: false, blocked: '“Cottage” has “2” in Pets allowed, which isn’t yes or no.', values: 1, unset: 0 }
      }
    };
    const home = [post('Harbour view', { existing: true })];
    await open(preview(home, { customFields: [field(false), pets] }), 'post-import-field-kinds');
    const kinds = page.getByTestId('post-import-field-kinds');
    expect(
      await kinds.getByText('This export says Available from is a date, but Move in, the field it filled before, is a number.').count()
    ).toBe(1);
    expect(
      await kinds
        .getByText('Pets allowed has values in this export that aren’t a number, which Pets allowed, the field it filled before, is.')
        .count()
    ).toBe(1);
    // The field keeps its kind until the author changes it, and each choice says what changes.
    expect(await page.getByRole('radio', { name: 'Keep Move in as a number' }).isChecked()).toBe(true);
    expect(
      await kinds.getByText('Each post’s value goes in it where it is a number, and anything that shows Move in stays as it is.').count()
    ).toBe(1);
    expect(
      await kinds
        .getByText(
          'The values 2 entries have in it become a date (“20270115” → “2027-01-15”), and anything that shows Move in shows a date from then on. So do the filters and sort its index gives visitors. 1 entry without a value in it shows the new kind’s default instead.'
        )
        .count()
    ).toBe(1);
    // One that can't be changed says why, and can't be chosen.
    expect(await page.getByRole('radio', { name: 'Change Pets allowed to yes or no' }).isDisabled()).toBe(true);
    expect(await kinds.getByText('It can’t be changed now. “Cottage” has “2” in Pets allowed, which isn’t yes or no.').count()).toBe(1);
    // Chosen, the review is read again with it before anything imports, and focus stays on the choice.
    await page.evaluate(
      `window.__refresh = ${JSON.stringify({ ok: true, preview: preview(home, { id: 'r2', customFields: [field(true), pets] }) })}`
    );
    await page.getByRole('radio', { name: 'Change Move in to a date' }).check();
    await page.waitForFunction(
      'document.activeElement?.closest("[data-field-key=move_in]") != null && document.activeElement.checked',
      undefined,
      { timeout: 5000 }
    );
    expect(await page.getByRole('radio', { name: 'Change Move in to a date' }).isChecked()).toBe(true);
    expect(await page.getByTestId('post-import-fields').locator('label[data-field-key=move_in]').innerText()).toMatch(
      /^Available from\s+20270115\s+Date, fills its field\s*,?\s*in 1 post$/
    );
    // The posts already here left as they are, the field change is still something to import.
    expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Change the field');
    expect(await page.getByTestId('post-import-confirm').isDisabled()).toBe(false);
    await page.getByTestId('post-import-update').check();
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
    expect(await page.evaluate('window.__calls')).toEqual([
      ['refresh', 'r1', 'w1', [], undefined, false, [], undefined, { convertFields: ['move_in'] }],
      ['commit', 'r2', 'w1', false, 'update']
    ]);
  });

  it('issue 6146: offers to read a field of post IDs as links to those posts, and shows a sample of what the fields bring', async () => {
    const agent = (chosen: boolean) => ({
      key: 'agent',
      name: 'agent',
      label: 'Agent',
      type: chosen ? ('link' as const) : ('number' as const),
      count: 3,
      chosen: true,
      values: ['57', '12', '99'],
      ids: { chosen, found: 2, unfound: 1, types: ['agent'], examples: ['99'] }
    });
    const sample = (chosen: boolean) => [
      {
        title: 'Harbour flat',
        fields: [{ key: 'agent', values: [chosen ? { text: '', to: 'Jane Smith, Lettings' } : { text: '57' }] }]
      },
      chosen
        ? {
            title: 'Old barn',
            fields: [
              {
                key: 'agent',
                values: [],
                notes: ['Its Agent (“99”) was left out: it names an item of the type “agent” this import doesn’t bring.']
              }
            ]
          }
        : { title: 'Old barn', fields: [{ key: 'agent', values: [{ text: '99' }] }] }
    ];
    const listings = [post('Harbour flat'), post('Garden house'), post('Old barn')];
    await open(preview(listings, { customFields: [agent(false)], customFieldSample: sample(false) }), 'post-import-field-links');
    const links = page.getByTestId('post-import-field-links');
    expect(
      await links
        .getByText(
          'Each Agent is the ID of a post or page on the old site: 2 values name one this import brings or the project has. 1 value names nothing it brings (“99”). Some name Agent items, which this import leaves out.'
        )
        .count()
    ).toBe(1);
    // Kept as numbers until the author chooses, and the sample says so.
    expect(await page.getByRole('radio', { name: 'Keep Agent as numbers' }).isChecked()).toBe(true);
    const shown = page.getByTestId('post-import-field-sample');
    // A column a post and a row a field (#6151).
    expect(await shown.locator('thead th').allTextContents()).toEqual(['Harbour flat', 'Old barn']);
    expect(await shown.locator('tbody th').allTextContents()).toEqual(['Agent']);
    expect(await shown.locator('td[data-field-key=agent]').allTextContents()).toEqual(['57', '99']);
    await page.evaluate(
      `window.__refresh = ${JSON.stringify({ ok: true, preview: preview(listings, { id: 'r2', customFields: [agent(true)], customFieldSample: sample(true) }) })}`
    );
    await page.getByRole('radio', { name: 'Link Agent to the posts it names' }).check();
    await page.waitForFunction(
      'document.activeElement?.closest("[data-testid=post-import-field-links] [data-field-key=agent]") != null && document.activeElement.checked',
      undefined,
      { timeout: 5000 }
    );
    expect(
      await links
        .getByText(
          'Each goes in as a link to the post or page it names, wherever this import puts it, and the one naming nothing it brings is left out.'
        )
        .count()
    ).toBe(1);
    // Each value by the post it goes to, and the one left out with why.
    expect(await shown.getByText('links to “Jane Smith, Lettings”').count()).toBe(1);
    expect(
      await shown.getByText('Its Agent (“99”) was left out: it names an item of the type “agent” this import doesn’t bring.').count()
    ).toBe(1);
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
    expect(await page.evaluate('window.__calls')).toEqual([
      ['refresh', 'r1', 'w1', [], undefined, false, [], undefined, { linkFields: ['agent'] }],
      ['commit', 'r2', 'w1', false, 'skip']
    ]);
  });

  it('issue 2155: chooses whether the old front page goes on Home, reading the export again for it', async () => {
    const welcome = (into: boolean, id: string): PostImportPreview =>
      preview([], {
        id,
        pages: [{ title: 'Welcome', from: 'Welcome', route: into ? '/' : '/home/', draft: false, notes: [] }],
        frontPage: { title: 'Welcome', into, sections: 3 }
      });
    await open(welcome(false, 'r1'), 'post-import-front-page');
    const choice = page.getByTestId('post-import-front-page');
    expect(await page.getByRole('radio', { name: 'A page of its own' }).isChecked()).toBe(true);
    // Each option says what it does before it is chosen.
    expect(await page.getByText('It becomes a new page, and Home stays as it is.').count()).toBe(1);
    expect(
      await page
        .getByText('Its text goes below Home’s 3 sections, which all stay, and its title and any search settings replace Home’s.')
        .count()
    ).toBe(1);
    await page.evaluate(`window.__refresh = ${JSON.stringify({ ok: true, preview: welcome(true, 'r2') })}`);
    await choice.getByRole('radio', { name: 'Add to Home (/)' }).click();
    await expect.poll(() => choice.getByRole('radio', { name: 'Add to Home (/)' }).isChecked()).toBe(true);
    // Focus goes back to the choice made, which was disabled while the export was read.
    await page.waitForFunction('document.activeElement?.closest("label")?.textContent?.includes("Add to Home")', undefined, {
      timeout: 5000
    });
    // And back again, to a page of its own.
    await page.evaluate(`window.__refresh = ${JSON.stringify({ ok: true, preview: welcome(false, 'r3') })}`);
    await choice.getByRole('radio', { name: 'A page of its own' }).click();
    await expect.poll(() => choice.getByRole('radio', { name: 'A page of its own' }).isChecked()).toBe(true);
    // A read that fails leaves the choice as it was, with focus on it.
    await page.evaluate(`window.__refresh = ${JSON.stringify({ ok: false, message: 'The export is gone.' })}`);
    await choice.getByRole('radio', { name: 'Add to Home (/)' }).click();
    await page.waitForFunction('document.activeElement?.closest("label")?.textContent?.includes("A page of its own")', undefined, {
      timeout: 5000
    });
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
    expect(await page.evaluate('window.__calls')).toEqual([
      ['refresh', 'r1', 'w1', [], undefined, true],
      ['refresh', 'r2', 'w1', []],
      ['refresh', 'r3', 'w1', [], undefined, true],
      ['commit', 'r3', 'w1', false, 'skip']
    ]);
  });

  it('issue 6127: names the old posts page of an export, reading it again for that, and keeps focus on the choice', async () => {
    const pages = [
      { id: '2', title: 'About us', path: '/about/' },
      { id: '23', title: 'Clay journal', path: '/journal/' },
      { id: '24', title: 'Notes' }
    ];
    const journal = (id: string, chosen: string | null): PostImportPreview =>
      preview([post('Kiln day')], {
        id,
        pages: [
          { title: 'About us', from: 'About us', route: '/about/', draft: false, notes: [] },
          ...(chosen ? [] : [{ title: 'Clay journal', from: 'Clay journal', route: '/journal/', draft: false, notes: [] }])
        ],
        postsPage: { pages, chosen }
      });
    await open(journal('r1', null), 'post-import-posts-page');
    const select = page.getByRole('combobox', { name: 'The old posts page' });
    expect(await select.inputValue()).toBe('');
    expect(await select.locator('option').allTextContents()).toEqual([
      'None of these pages',
      'About us at /about/',
      'Clay journal at /journal/',
      'Notes'
    ]);
    expect(await page.getByTestId('post-import-posts-page').textContent()).toContain(
      'A WordPress export doesn’t say which page listed the latest posts.'
    );
    await page.evaluate(`window.__refresh = ${JSON.stringify({ ok: true, preview: journal('r2', '23') })}`);
    // Chosen as a person chooses: the list has focus.
    await select.focus();
    await select.selectOption('23');
    await expect.poll(() => select.inputValue()).toBe('23');
    expect(await page.getByTestId('post-import-posts-page').textContent()).toContain(
      '“Clay journal” isn’t imported as a page. The list of posts at /blog/ takes its place'
    );
    // Read again, the choice that was disabled has focus back.
    await page.waitForFunction('document.activeElement?.closest("[data-testid=post-import-posts-page]") != null', undefined, {
      timeout: 5000
    });
    // A read that fails leaves the choice as it was.
    await page.evaluate(`window.__refresh = ${JSON.stringify({ ok: false, message: 'The export is gone.' })}`);
    await select.selectOption('');
    await expect.poll(() => select.inputValue()).toBe('23');
    await page.evaluate(`window.__refresh = ${JSON.stringify({ ok: true, preview: journal('r3', null) })}`);
    await select.selectOption('');
    await expect.poll(() => select.inputValue()).toBe('');
    // A review that can't be imported still shows the page named, which may be why, so it can be let go of.
    const blocked = { ...journal('r4', '23'), problems: ['Riverside has no posts or pages to import.'] };
    await page.evaluate(`window.__refresh = ${JSON.stringify({ ok: true, preview: blocked })}`);
    await select.selectOption('23');
    await expect.poll(() => select.inputValue()).toBe('23');
    expect(await select.isEnabled()).toBe(true);
    expect(await page.evaluate('window.__calls')).toEqual([
      ['refresh', 'r1', 'w1', [], undefined, false, [], undefined, { postsPage: '23' }],
      ['refresh', 'r2', 'w1', [], undefined, false, [], undefined, { postsPage: null }],
      ['refresh', 'r2', 'w1', [], undefined, false, [], undefined, { postsPage: null }],
      ['refresh', 'r3', 'w1', [], undefined, false, [], undefined, { postsPage: '23' }]
    ]);
    expect(errors).toEqual([]);
  });

  it('issue 5311: offers Replace Home (/) while Home has sections, and keeps it through another choice read again', async () => {
    const welcome = (id: string, front: Partial<PostImportPreview['frontPage']> = {}, starterInto = false): PostImportPreview =>
      preview([], {
        id,
        pages: [
          { title: 'Welcome', from: 'index.html', route: front.into ? '/' : '/home/', draft: false, notes: [] },
          { title: 'About', from: 'about.html', route: '/about/', draft: false, notes: [] }
        ],
        frontPage: { title: 'Welcome', into: false, sections: 3, replaceable: true, ...front },
        starterPages: [
          { key: 'pg_wp000000000000000000000001>pg_about', title: 'About', route: '/about/', starter: 'About', into: starterInto }
        ]
      });
    await open(welcome('r1'), 'post-import-front-page');
    const choice = page.getByTestId('post-import-front-page');
    expect(await choice.getByRole('radio').count()).toBe(3);
    expect(
      await page
        .getByText('Its text takes the place of Home’s 3 sections, which go, and its title and any search settings replace Home’s.')
        .count()
    ).toBe(1);
    await page.evaluate(`window.__refresh = ${JSON.stringify({ ok: true, preview: welcome('r2', { into: true, replace: true }) })}`);
    await choice.getByRole('radio', { name: 'Replace Home (/)' }).click();
    await expect.poll(() => choice.getByRole('radio', { name: 'Replace Home (/)' }).isChecked()).toBe(true);
    expect(await choice.getByRole('radio', { name: 'Add to Home (/)' }).isChecked()).toBe(false);
    await page.waitForFunction('document.activeElement?.closest("label")?.textContent?.includes("Replace Home")', undefined, {
      timeout: 5000
    });
    // What it replaces is said with the rest.
    expect(await page.getByText('Home’s title, its 3 sections and its search settings, by those of “Welcome”').count()).toBe(1);
    // A starter page chosen meanwhile keeps Home replaced.
    await page.evaluate(`window.__refresh = ${JSON.stringify({ ok: true, preview: welcome('r3', { into: true, replace: true }, true) })}`);
    await page.getByTestId('post-import-starter-pages').getByRole('radio', { name: 'Replace the starter’s “About”' }).click();
    await expect.poll(() => choice.getByRole('radio', { name: 'Replace Home (/)' }).isChecked()).toBe(true);
    // Without sections to replace, there are only the two.
    await page.evaluate(
      `window.__refresh = ${JSON.stringify({ ok: true, preview: preview([], { id: 'r4', frontPage: { title: 'Welcome', into: false, sections: 0 } }) })}`
    );
    await choice.getByRole('radio', { name: 'A page of its own' }).click();
    await expect.poll(() => choice.getByRole('radio').count()).toBe(2);
    expect(await page.evaluate('window.__calls')).toEqual([
      ['refresh', 'r1', 'w1', [], undefined, 'replace'],
      ['refresh', 'r2', 'w1', [], undefined, 'replace', ['pg_wp000000000000000000000001>pg_about']],
      ['refresh', 'r3', 'w1', [], undefined, false, ['pg_wp000000000000000000000001>pg_about']]
    ]);
  });

  it('issue 5311: keeps Home replaced through a review of the old site’s settings alone', async () => {
    const rows: PostImportSetting[] = [{ key: 'name', value: 'Riverside & Co', now: 'Test Studio', chosen: true }];
    const review = (id: string, content: boolean): PostImportPreview =>
      preview(content ? [post('Winter')] : [], {
        id,
        source: 'site.sql',
        settings: rows,
        content,
        ...(content ? { frontPage: { title: 'Welcome', into: true, sections: 3, replaceable: true, replace: true } } : {}),
        update: undefined
      });
    await open(review('r1', true), 'post-import-settings');
    expect(await page.getByRole('radio', { name: 'Replace Home (/)' }).isChecked()).toBe(true);
    const content = page.getByRole('group', { name: 'The old site’s settings' }).getByRole('checkbox', { name: 'Its posts and pages' });
    await page.evaluate(`window.__refresh = ${JSON.stringify({ ok: true, preview: review('r2', false) })}`);
    await content.click();
    await expect.poll(() => content.isChecked()).toBe(false);
    await page.evaluate(`window.__refresh = ${JSON.stringify({ ok: true, preview: review('r3', true) })}`);
    await content.click();
    await expect.poll(() => content.isChecked()).toBe(true);
    expect(await page.evaluate('window.__calls')).toEqual([
      ['refresh', 'r1', 'w1', [], undefined, 'replace', [], undefined, { settings: ['name'], content: false }],
      ['refresh', 'r2', 'w1', [], undefined, 'replace', [], undefined, { settings: ['name'], content: true }]
    ]);
  });

  it('issue 5966: says a blank tagline clears the project’s, and that nothing is chosen when neither settings nor content are', async () => {
    const review = (chosen: boolean): PostImportPreview =>
      preview([], { settings: [{ key: 'tagline', value: '', now: 'A calm studio.', chosen }], content: false, update: undefined });
    await open(review(true), 'post-import-settings');
    expect(await page.getByRole('checkbox', { name: 'Tagline: none' }).isChecked()).toBe(true);
    expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Import site settings');
    await open(review(false), 'post-import-settings');
    expect(await page.getByRole('heading', { name: 'Nothing is chosen to import' }).count()).toBe(1);
    expect(await page.getByText('Choose a setting, or the posts and pages, to import.').count()).toBe(1);
    expect(await page.getByTestId('post-import-confirm').count()).toBe(0);
  });

  it('issue 3705: lists the old site’s settings beside the project’s, keeps each choice through a read again, and imports them alone', async () => {
    const rows = (tagline: boolean): PostImportSetting[] => [
      { key: 'name', value: 'Riverside & Co', now: 'Test Studio', chosen: true },
      { key: 'tagline', value: 'Bread and cakes', now: 'A calm studio.', chosen: tagline },
      { key: 'language', value: 'en', now: 'en', chosen: false, same: true },
      { key: 'icon', value: 'loaf.jpg', now: '', chosen: true }
    ];
    const review = (id: string, tagline: boolean, content: boolean, intoHome = false): PostImportPreview =>
      preview(content ? [post('Winter')] : [], {
        id,
        source: 'site.sql',
        settings: rows(tagline),
        content,
        frontPage: { title: 'Posts', into: intoHome, sections: 3, posts: true },
        update: undefined
      });
    await open(review('r1', true, true), 'post-import-settings');
    const settings = page.getByRole('group', { name: 'The old site’s settings' });
    // Each says what it would be, and what the project has now; one the project has already can't be chosen.
    expect(await settings.getByRole('checkbox', { name: 'Site name: “Riverside & Co”' }).isChecked()).toBe(true);
    expect(await settings.getByText('Now: “Test Studio”.').count()).toBe(1);
    // A tagline that ends its own sentence is given no second full stop (#5966).
    expect(await settings.getByText('Now: “A calm studio.”', { exact: true }).count()).toBe(1);
    expect(await settings.getByRole('checkbox', { name: 'Language: en' }).isDisabled()).toBe(true);
    expect(await settings.getByText('The project has this already.').count()).toBe(1);
    expect(await settings.getByText('It becomes the favicon. Now: none.').count()).toBe(1);
    expect(await page.getByTestId('post-import-settings-summary').textContent()).toBe('Site name, tagline and site icon');
    // The old front page showed the latest posts: Home can show them.
    expect(await page.getByText('The newest posts of Posts go at the top of Home, above its 3 sections, which all stay.').count()).toBe(1);
    // The tagline left out, read again: focus goes back to its box.
    await page.evaluate(`window.__refresh = ${JSON.stringify({ ok: true, preview: review('r2', false, true) })}`);
    await settings.getByRole('checkbox', { name: 'Tagline: “Bread and cakes”' }).click();
    await expect.poll(() => settings.getByRole('checkbox', { name: 'Tagline: “Bread and cakes”' }).isChecked()).toBe(false);
    await page.waitForFunction('document.activeElement?.dataset?.setting === "tagline"', undefined, { timeout: 5000 });
    // Home showing the latest posts keeps the settings chosen.
    await page.evaluate(`window.__refresh = ${JSON.stringify({ ok: true, preview: review('r3', false, true, true) })}`);
    await page.getByRole('radio', { name: 'Show them on Home (/)' }).click();
    await expect.poll(() => page.getByRole('radio', { name: 'Show them on Home (/)' }).isChecked()).toBe(true);
    // The posts and pages left out: only the settings come, and the import is named for them.
    await page.evaluate(`window.__refresh = ${JSON.stringify({ ok: true, preview: review('r4', false, false) })}`);
    await settings.getByRole('checkbox', { name: 'Its posts and pages' }).click();
    await expect.poll(() => settings.getByRole('checkbox', { name: 'Its posts and pages' }).isChecked()).toBe(false);
    expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Import site settings');
    await page.evaluate(
      `window.__result = ${JSON.stringify({ ok: true, imported: 0, updated: 0, importedPages: 0, updatedPages: 0, pages: [], pictureIssues: [], redirects: 0, entryId: 'h1', revision: 2 })}`
    );
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
    expect(await page.evaluate('window.__toasts')).toEqual(['Imported the old site’s settings.']);
    expect(await page.evaluate('window.__calls')).toEqual([
      ['refresh', 'r1', 'w1', [], undefined, false, [], undefined, { settings: ['name', 'icon'], content: true }],
      ['refresh', 'r2', 'w1', [], undefined, true, [], undefined, { settings: ['name', 'icon'], content: true }],
      ['refresh', 'r3', 'w1', [], undefined, true, [], undefined, { settings: ['name', 'icon'], content: false }],
      ['commit', 'r4', 'w1', false, 'skip']
    ]);
  });

  it('issue 3705: a review whose posts can’t come still offers the settings, which can come on their own', async () => {
    const rows: PostImportSetting[] = [{ key: 'name', value: 'Riverside & Co', now: 'Test Studio', chosen: true }];
    const blocked = 'The posts would go to /blog/, which is the address of Blog. Move that first, then import again.';
    await open(
      preview([post('Winter')], { id: 'b1', source: 'site.sql', settings: rows, content: true, problems: [blocked], update: undefined }),
      'post-import-settings'
    );
    expect(await page.getByTestId('post-import-problems').textContent()).toContain(blocked);
    const content = page.getByRole('group', { name: 'The old site’s settings' }).getByRole('checkbox', { name: 'Its posts and pages' });
    expect(await content.isDisabled()).toBe(false);
    // The posts left out, the settings can come.
    await page.evaluate(
      `window.__refresh = ${JSON.stringify({ ok: true, preview: preview([], { id: 'b2', source: 'site.sql', settings: rows, content: false, update: undefined }) })}`
    );
    await content.click();
    await expect.poll(() => page.getByTestId('post-import-confirm').textContent()).toBe('Import site settings');
    expect(await page.getByTestId('post-import-problems').count()).toBe(0);
    expect(await page.evaluate('window.__calls')).toEqual([
      ['refresh', 'b1', 'w1', [], undefined, false, [], undefined, { settings: ['name'], content: false }]
    ]);
  });

  it('issue 3097: chooses whether an imported page replaces an untouched starter page, keeping each choice through a read again', async () => {
    const A = 'pg_wp000000000000000000000001>pg_about';
    const C = 'pg_wp000000000000000000000002>pg_contact';
    const review = (id: string, about: boolean, contact: boolean, intoHome = false): PostImportPreview =>
      preview([], {
        id,
        pages: [
          {
            title: 'About us',
            from: 'About us',
            route: about ? '/about/' : '/about-2/',
            draft: false,
            notes: [],
            ...(about ? {} : { lostAddress: '/about/' })
          },
          {
            title: 'Contact',
            from: 'Contact',
            route: contact ? '/contact/' : '/contact-2/',
            draft: false,
            notes: [],
            ...(contact ? {} : { lostAddress: '/contact/' })
          }
        ],
        frontPage: { title: 'Welcome', into: intoHome, sections: 3 },
        starterPages: [
          { key: A, title: 'About us', route: '/about/', starter: 'About', into: about },
          { key: C, title: 'Contact', route: '/contact/', starter: 'Contact', into: contact }
        ]
      });
    await open(review('r1', false, false), 'post-import-starter-pages');
    const about = page.getByRole('radiogroup', { name: '“About us” and the starter’s “About” both have /about/' });
    expect(await about.getByRole('radio', { name: 'Keep both pages' }).isChecked()).toBe(true);
    // Each option says where the page goes and where the old site's links to /about/ then lead (#5953).
    expect(
      await about.getByText('“About us” gets an address of its own. The old site’s links to /about/ still open the starter’s page.').count()
    ).toBe(1);
    expect(
      await about
        .getByText(
          '“About us” takes /about/, and the old site’s links to it open “About us”. The starter’s page and its sections are removed.'
        )
        .count()
    ).toBe(1);
    await page.evaluate(`window.__refresh = ${JSON.stringify({ ok: true, preview: review('r2', true, false) })}`);
    await about.getByRole('radio', { name: 'Replace the starter’s “About”' }).click();
    await expect.poll(() => about.getByRole('radio', { name: 'Replace the starter’s “About”' }).isChecked()).toBe(true);
    await page.waitForFunction(
      'document.activeElement?.closest("label")?.textContent?.includes("Replace the starter’s “About”")',
      undefined,
      { timeout: 5000 }
    );
    // Another one chosen keeps the first, and so does the front page's choice.
    const contact = page.getByRole('radiogroup', { name: '“Contact” and the starter’s “Contact” both have /contact/' });
    await page.evaluate(`window.__refresh = ${JSON.stringify({ ok: true, preview: review('r3', true, true) })}`);
    await contact.getByRole('radio', { name: 'Replace the starter’s “Contact”' }).click();
    await expect.poll(() => contact.getByRole('radio', { name: 'Replace the starter’s “Contact”' }).isChecked()).toBe(true);
    await page.evaluate(`window.__refresh = ${JSON.stringify({ ok: true, preview: review('r4', true, true, true) })}`);
    await page.getByTestId('post-import-front-page').getByRole('radio', { name: 'Add to Home (/)' }).click();
    await expect
      .poll(() => page.getByTestId('post-import-front-page').getByRole('radio', { name: 'Add to Home (/)' }).isChecked())
      .toBe(true);
    // Back to a page of its own for About, which keeps Contact's; a read that fails leaves it as it was, with focus on it.
    await page.evaluate(`window.__refresh = ${JSON.stringify({ ok: true, preview: review('r5', false, true, true) })}`);
    await about.getByRole('radio', { name: 'Keep both pages' }).click();
    await expect.poll(() => about.getByRole('radio', { name: 'Keep both pages' }).isChecked()).toBe(true);
    await page.evaluate(`window.__refresh = ${JSON.stringify({ ok: false, message: 'The export is gone.' })}`);
    await contact.getByRole('radio', { name: 'Keep both pages' }).click();
    await page.waitForFunction(
      `document.activeElement?.closest("[data-starter-key]")?.dataset.starterKey === "${C}" && document.activeElement?.closest("label")?.textContent?.includes("Replace")`,
      undefined,
      { timeout: 5000 }
    );
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
    expect(await page.evaluate('window.__calls')).toEqual([
      ['refresh', 'r1', 'w1', [], undefined, false, [A]],
      ['refresh', 'r2', 'w1', [], undefined, false, [A, C]],
      ['refresh', 'r3', 'w1', [], undefined, true, [A, C]],
      ['refresh', 'r4', 'w1', [], undefined, true, [C]],
      ['refresh', 'r5', 'w1', [], undefined, true],
      ['commit', 'r5', 'w1', false, 'skip']
    ]);
  });

  /** A review of a project just made from this WordPress site, with the starter's sample content it can let go of (#6130). */
  const withSamples = () =>
    preview([post('Autumn')], {
      starterContent: {
        pages: [{ title: 'Contact', route: '/contact/' }],
        buttons: [{ label: 'Book a call', route: '/contact/' }],
        contact: ['hello@example.com', '12 Harbor Lane, Millbrook'],
        tagline: 'Tide Studio is an independent interior design studio.',
        kept: [{ title: 'About', route: '/about/', reason: 'The WordPress menu “Main” has a link to it' }]
      }
    });

  it('issue 6130: lists the starter’s sample content and what stays, and lets it go with the import by default', async () => {
    await open(withSamples(), 'post-import-starter-content');
    const block = page.getByTestId('post-import-starter-content');
    expect(await block.locator('.import-summary-list').first().innerText()).toBe(
      [
        'The page “Contact” at /contact/',
        'The “Book a call” button that leads to /contact/',
        'The sample contact detail “hello@example.com”',
        'The sample contact detail “12 Harbor Lane, Millbrook”',
        'The footer’s sample tagline “Tide Studio is an independent interior design studio.”'
      ].join('\n')
    );
    expect(await page.getByTestId('post-import-starter-kept').innerText()).toBe(
      '“About” at /about/: The WordPress menu “Main” has a link to it.'
    );
    const group = page.getByRole('radiogroup', { name: 'The starter’s sample content' });
    expect(await group.getByRole('radio', { name: 'Remove it' }).isChecked()).toBe(true);
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
    expect(await page.evaluate('window.__calls')).toEqual([['commit', 'r1', 'w1', false, 'skip', { removeStarterContent: true }]]);
  });

  it('issue 6130: keeps the starter’s sample content when the author chooses to, and offers none for any other import', async () => {
    await open(withSamples(), 'post-import-starter-content');
    await page.getByRole('radiogroup', { name: 'The starter’s sample content' }).getByRole('radio', { name: 'Keep it' }).check();
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
    expect(await page.evaluate('window.__calls')).toEqual([['commit', 'r1', 'w1', false, 'skip']]);
    await page.context().close();
    await open(preview([post('Autumn')]), 'post-import-confirm');
    expect(await page.getByTestId('post-import-starter-content').count()).toBe(0);
    await page.getByTestId('post-import-confirm').click();
    await page.waitForFunction('window.__modal === null');
    expect(await page.evaluate('window.__calls')).toEqual([['commit', 'r1', 'w1', false, 'skip']]);
  });

  it('issue 2132: closes while the export is read again, canceling the review and the one read for it', async () => {
    const types = [
      { type: 'post', count: 1, chosen: true },
      { type: 'portfolio', count: 2, chosen: false }
    ];
    await open(preview([post('Autumn')], { postTypes: types }), 'post-import-types');
    await page.getByRole('checkbox', { name: 'portfolio' }).check();
    await page.evaluate(
      `window.__reading = new Promise((r) => (window.__go = r)); window.__refresh = ${JSON.stringify({ ok: true, preview: preview([post('Wedding cake')], { id: 'r2', postTypes: types }) })}`
    );
    await page.getByTestId('post-import-types-apply').click();
    await page.getByText('Updating…').waitFor();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.waitForFunction('window.__modal === null');
    await page.evaluate('window.__go()');
    await page.waitForFunction('window.__calls.length === 3');
    expect(await page.evaluate('window.__calls')).toEqual([
      ['refresh', 'r1', 'w1', ['post', 'portfolio']],
      ['cancel', 'r1'],
      ['cancel', 'r2']
    ]);
  });
});
