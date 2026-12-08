/**
 * The SEO view of a tag archive (#2301): one asked to be left out of search engines is never "Nothing to fix", as a
 * hidden document isn't, and a finding about its description carries the jump to the field, as a document's does.
 * The real view and store run in a real browser.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import { run, seoSite } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://seo-archive.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const KEY = 'archive:journal:tags:news';
/** What the website lists on the archive's page, and in what order: the first line of its status card. */
const LISTS = '.seo-doc-status > p.seo-finding:first-child';

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SeoView } from ${src('renderer/src/panels/SeoView')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  'window.mount = (state, term) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'seo', seoSubject: { kind: 'archive', collectionId: 'journal', ...(term ? { term } : {}) }",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(SeoView, { shown: true })));",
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
        name: 'seo-archive',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The view did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('a tag archive in the SEO view (#2301)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  const base = seoSite().state;
  const DESCRIPTION = 'Notes from the studio on firing, glazing and the kiln, with a new post whenever there is something worth sharing.';
  const withJournal = run(
    base,
    {
      type: 'collection.create',
      collectionId: 'journal',
      name: 'Journal',
      route: '/journal/',
      taxonomies: {
        categories: { label: 'Categories', terms: {} },
        tags: { label: 'Tags', terms: { news: { label: 'Newsy', description: DESCRIPTION } } }
      }
    } as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'journal',
      entryId: 'en_kiln',
      title: 'New kiln',
      publishedAt: '2026-04-01',
      draft: false,
      terms: { tags: ['news'] }
    } as EditOperation
  );

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  async function open(state: unknown, term: unknown = { taxonomy: 'tags', id: 'news' }, key = KEY): Promise<Page> {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate(([s, t]) => (globalThis as unknown as { mount(s: unknown, t: unknown): void }).mount(s, t), [state, term] as const);
    // Once the project's SEO report is in (#4300): what the archive is told to fix, or that it is clear, comes with it.
    await page.locator(`[data-seo-doc="${key}"]:not([aria-busy])`).waitFor();
    return page;
  }

  it('never says "Nothing to fix" over a tag archive hidden from search engines', async () => {
    const hidden = run(withJournal, {
      type: 'collection.update',
      collectionId: 'journal',
      termSearch: { taxonomyId: 'tags', termId: 'news', noindex: true }
    } as EditOperation);
    // Listed and complete, it is clear; asked to be left out, it is not.
    expect(await (await open(withJournal)).locator('.seo-clear').count()).toBe(1);
    expect(await (await open(hidden)).locator('.seo-clear').count()).toBe(0);
  });

  it('gives a description finding a link to the field', async () => {
    const short = run(withJournal, { type: 'collection.update', collectionId: 'journal', description: 'Short.' } as EditOperation);
    const page = await open(short, null, 'archive:journal');
    await page.locator('.seo-findings .seo-finding-go', { hasText: 'Edit the description' }).first().click();
    expect(
      await page.evaluate(
        () => (globalThis as unknown as { document: { activeElement: { id: string } | null } }).document.activeElement?.id
      )
    ).toBe('seo-view-description');
  });

  it('notes collection order when entryOrder applies and newest first otherwise (#2835)', async () => {
    const unorderedIndex = await open(withJournal, null, 'archive:journal');
    expect(await unorderedIndex.locator(LISTS).innerText()).toContain('newest first.');
    const ordered = run(withJournal, { type: 'entry.reorder', collectionId: 'journal', entryIds: ['en_kiln'] } as EditOperation);
    const orderedIndex = await open(ordered, null, 'archive:journal');
    expect(await orderedIndex.locator(LISTS).innerText()).toContain('in collection order.');
    const orderedTag = await open(ordered, { taxonomy: 'tags', id: 'news' }, KEY);
    expect(await orderedTag.locator(LISTS).innerText()).toContain('in collection order.');
  });

  it('names the field and direction when the index sorts by a field (#3116)', async () => {
    const sorted = run(
      withJournal,
      { type: 'entry.reorder', collectionId: 'journal', entryIds: ['en_kiln'] } as EditOperation,
      { type: 'collection.update', collectionId: 'journal', archiveSort: { field: 'title', direction: 'desc' } } as EditOperation
    );
    expect(await (await open(sorted, null, 'archive:journal')).locator(LISTS).innerText()).toContain('by “Title”, descending.');
    expect(await (await open(sorted, { taxonomy: 'tags', id: 'news' }, KEY)).locator(LISTS).innerText()).toContain(
      'by “Title”, descending.'
    );
  });
});
