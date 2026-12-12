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

  const open = async (p: PostImportPreview, ready = 'post-import-existing-count') => {
    page = await (await browser.newContext({ viewport: { width: 1200, height: 800 }, reducedMotion: 'reduce' })).newPage();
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
    // An export knows none of the site's settings (#3705): there is nothing to choose of them.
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
    expect(await row.textContent()).toBe(', 1 of them published on the old site');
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
      post('Winter', { existing: true, notes: ['Its text was longer than a post holds, so it ends after 3 of its 9 paragraphs.'] }),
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
    expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Import 1 post and update 1');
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
    expect(await offer.textContent()).toContain('a.jpg in Autumn: it is not in the chosen folder.');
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
    // Each picture is listed under the post or page that shows it (#2783).
    expect(await offer.getByRole('heading').textContent()).toContain('2 pictures will be left out');
    expect(await offer.textContent()).toContain('b.jpg in Winter: it is not in the chosen folder.');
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
    expect(await page.getByTestId('post-import-download').textContent()).toContain('a.jpg in Autumn: it is not in the chosen folder.');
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

  it('issue 3879: offers the posts’ custom fields unticked, and reads the export again with those ticked', async () => {
    const fields = [
      { key: 'capacity', name: 'capacity', label: 'Capacity', type: 'number' as const, count: 2, chosen: false },
      {
        key: 'venue_url',
        name: 'venueUrl',
        label: 'Venue website',
        type: 'link' as const,
        count: 1,
        chosen: false,
        existing: true as const
      }
    ];
    await open(preview([post('Open day'), post('Night walk')], { customFields: fields }), 'post-import-fields');
    expect(await page.getByTestId('post-import-fields').textContent()).toBe(
      ' Capacity Number in 2 posts Venue website Link in 1 post, fills its field'
    );
    expect(await page.getByTestId('post-import-confirm').textContent()).toBe('Import 2 posts');
    // Ticked, the review is read again before anything imports.
    await page.getByRole('checkbox', { name: 'Capacity' }).check();
    expect(await page.getByTestId('post-import-confirm').count()).toBe(0);
    expect(await page.getByText('Update the review to bring the custom fields as ticked.').count()).toBe(1);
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
    await page.getByTestId('post-import-starter-pages').getByRole('radio', { name: 'Replace the starter’s “About” (/about/)' }).click();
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

  it('issue 3705: lists the old site’s settings beside the project’s, keeps each choice through a read again, and imports them alone', async () => {
    const rows = (tagline: boolean): PostImportSetting[] => [
      { key: 'name', value: 'Riverside & Co', now: 'Test Studio', chosen: true },
      { key: 'tagline', value: 'Bread and cakes', now: 'A studio', chosen: tagline },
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
    const about = page.getByRole('radiogroup', { name: '“About us”, at the address of the starter’s “About”' });
    expect(await about.getByRole('radio', { name: 'A page of its own' }).isChecked()).toBe(true);
    expect(await about.getByText('It gets an address of its own, and the starter’s “About” stays at /about/.').count()).toBe(1);
    expect(
      await about
        .getByText('It takes the starter page’s place at /about/: that page’s sections go, and every link to it leads here.')
        .count()
    ).toBe(1);
    await page.evaluate(`window.__refresh = ${JSON.stringify({ ok: true, preview: review('r2', true, false) })}`);
    await about.getByRole('radio', { name: 'Replace the starter’s “About” (/about/)' }).click();
    await expect.poll(() => about.getByRole('radio', { name: 'Replace the starter’s “About” (/about/)' }).isChecked()).toBe(true);
    await page.waitForFunction(
      'document.activeElement?.closest("label")?.textContent?.includes("Replace the starter’s “About”")',
      undefined,
      { timeout: 5000 }
    );
    // Another one chosen keeps the first, and so does the front page's choice.
    const contact = page.getByRole('radiogroup', { name: '“Contact”, at the address of the starter’s “Contact”' });
    await page.evaluate(`window.__refresh = ${JSON.stringify({ ok: true, preview: review('r3', true, true) })}`);
    await contact.getByRole('radio', { name: 'Replace the starter’s “Contact” (/contact/)' }).click();
    await expect.poll(() => contact.getByRole('radio', { name: 'Replace the starter’s “Contact” (/contact/)' }).isChecked()).toBe(true);
    await page.evaluate(`window.__refresh = ${JSON.stringify({ ok: true, preview: review('r4', true, true, true) })}`);
    await page.getByTestId('post-import-front-page').getByRole('radio', { name: 'Add to Home (/)' }).click();
    await expect
      .poll(() => page.getByTestId('post-import-front-page').getByRole('radio', { name: 'Add to Home (/)' }).isChecked())
      .toBe(true);
    // Back to a page of its own for About, which keeps Contact's; a read that fails leaves it as it was, with focus on it.
    await page.evaluate(`window.__refresh = ${JSON.stringify({ ok: true, preview: review('r5', false, true, true) })}`);
    await about.getByRole('radio', { name: 'A page of its own' }).click();
    await expect.poll(() => about.getByRole('radio', { name: 'A page of its own' }).isChecked()).toBe(true);
    await page.evaluate(`window.__refresh = ${JSON.stringify({ ok: false, message: 'The export is gone.' })}`);
    await contact.getByRole('radio', { name: 'A page of its own' }).click();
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
