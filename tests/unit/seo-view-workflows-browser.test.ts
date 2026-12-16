/**
 * Working through a site in the SEO view (#2302): its list and overview narrowed by title, address, kind or collection;
 * a page's address and an entry's slug changed where they are read; a category kept out of search engines; and the
 * document shown opened where it is edited, once what was typed is saved. The real view, list and store run in a real
 * browser, over the real engine.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import { auditSite, run, seoSite } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://seo-workflows.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

// The project answers each change as the app does: through the engine, into a new snapshot, or with its refusal.
const ENTRY = [
  "import { createElement as h, Fragment } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { applyOperations } from ${src('pipeline/apply')};`,
  `import { SeoPanel, SeoView } from ${src('renderer/src/panels/SeoView')};`,
  `import { PostWriter } from ${src('renderer/src/panels/PostWriter')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { saveOpenPost } from ${src('renderer/src/lib/post-draft')};`,
  'window.saveWriter = saveOpenPost;',
  'window.applied = [];',
  'window.attempts = 0;',
  'window.fakeApply = async (batch) => {',
  '  window.attempts++;',
  '  if (window.held) await window.held;',
  "  if (window.refuse) return { ok: false, error: { code: 'INVALID', message: window.refuse } };",
  '  const snap = useStore.getState().snapshot;',
  '  try {',
  '    const done = applyOperations(snap.state, batch.operations);',
  '    window.applied.push(...batch.operations);',
  '    useStore.setState({ snapshot: { ...snap, state: done.state, revision: snap.revision + 1 } });',
  '    return { ok: true, revision: snap.revision + 1, results: done.results };',
  "  } catch (e) { return { ok: false, error: { code: 'INVALID', message: e.message } }; }",
  '};',
  'window.hold = () => { window.held = new Promise((resolve) => { window.release = () => { window.held = null; resolve(); }; }); };',
  'window.choose = (seoSubject) => useStore.setState({ seoSubject });',
  "window.copyEditor = () => { const snap = useStore.getState().snapshot; flushSync(() => useStore.setState({ snapshot: { ...snap, readOnly: { reason: 'You’re a copy editor.', canUnlock: false, copyOnly: { props: {}, paused: false } } } })); };",
  'window.set = (patch) => flushSync(() => useStore.setState(patch));',
  'window.writer = () => { const host = document.body.appendChild(document.createElement("div")); host.id = "writer"; flushSync(() => createRoot(host).render(h(PostWriter, { hidden: false }))); };',
  'window.editor = () => {',
  '  const s = useStore.getState();',
  '  return { group: s.siteSettingsGroup, workspace: s.workspace, leftTab: s.leftTab, mode: s.mode, postView: s.postView, pageId: s.pageId, post: s.post, contentCollection: s.contentCollection, subject: s.seoSubject, toasts: s.toasts.map((t) => t.text), drafts: s.chatDrafts, aiOpen: s.aiOpen };',
  '};',
  'window.mount = (state, subject) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'seo', mode: 'edit', seoSubject: subject",
  '  }));',
  "  const View = () => { const tab = useStore((s) => s.leftTab); return h(Fragment, null, h('aside', null, h(SeoPanel)), h(SeoView, { shown: tab === 'seo' })); };",
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(View)));",
  '};'
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : path === 'project' && key === 'apply' ? (batch) => window.fakeApply(batch) : any(path ? path + '.' + key : key)),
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
        name: 'seo-workflows',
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

interface Win {
  refuse: string | null;
  attempts: number;
  applied: Array<Record<string, unknown>>;
  hold(): void;
  release(): void;
  choose(s: unknown): void;
  copyEditor(): void;
  set(patch: unknown): void;
  writer(): void;
  saveWriter(): Promise<boolean>;
  fakeApply(batch: unknown): Promise<unknown>;
}

interface Editor {
  group: string;
  workspace: string | null;
  leftTab: string | null;
  mode: string;
  postView: string;
  pageId: string | null;
  post: { collectionId: string; entryId: string } | null;
  contentCollection: string | null;
  subject: unknown;
  toasts: string[];
  drafts: Record<string, string>;
  aiOpen: boolean;
}

describe.skipIf(!browserInstalled)('working through a site in the SEO view (#2302)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  const state = run(
    seoSite().state,
    { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'News', termId: 'news' } as EditOperation,
    { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', terms: { categories: ['news'] } } as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_summer',
      title: 'Summer glazing',
      publishedAt: '2027-06-01',
      draft: false
    } as EditOperation
  );
  const services = { kind: 'page', pageId: 'pg_services' };
  const spring = { kind: 'entry', collectionId: 'posts', entryId: 'en_spring' };
  const category = { kind: 'archive', collectionId: 'posts', term: { taxonomy: 'categories', id: 'news' } };

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  // Each test's pages are closed when it ends, so a file's renderers don't pile up in one browser and past the RSS ceiling.
  const contexts: BrowserContext[] = [];
  afterEach(async () => {
    await Promise.all(contexts.splice(0).map((c) => c.close()));
  });

  async function open(subject: unknown, project: unknown = state): Promise<Page> {
    const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    contexts.push(context);
    const page = await context.newPage();
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate(([s, t]) => (globalThis as unknown as { mount(s: unknown, t: unknown): void }).mount(s, t), [
      project,
      subject
    ] as const);
    await page.locator('.seo-view').waitFor();
    return page;
  }

  const editor = (page: Page) => page.evaluate(() => (globalThis as unknown as { editor(): Editor }).editor());
  const applied = (page: Page) => page.evaluate(() => (globalThis as unknown as Win).applied);
  type Marked = Array<{ getAttribute(name: string): string | null }>;
  const listed = (page: Page) =>
    page.locator('aside .seo-list .seo-open').evaluateAll((els) => (els as unknown as Marked).map((el) => el.getAttribute('data-seo')));
  const rows = (page: Page) =>
    page.locator('.seo-ov-row').evaluateAll((els) => (els as unknown as Marked).map((el) => el.getAttribute('data-seo-row')));
  // Whatever the page had queued has run once a later timer of its own has.
  const settled = (page: Page) => page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)));
  const focusIn = (page: Page, selector: string) =>
    page.waitForFunction(
      (s) =>
        !!(globalThis as unknown as { document: { activeElement: { closest(s: string): unknown } } }).document.activeElement.closest(s),
      selector
    );
  const toggle = (page: Page) =>
    page.getByRole('switch', { name: 'Hide from search engines' }).or(page.getByRole('checkbox', { name: 'Hide from search engines' }));
  const left = (page: Page) => page.waitForFunction(() => (globalThis as unknown as { editor(): Editor }).editor().leftTab !== 'seo');

  it('narrows the list and the overview alike from one centre filter bar, with one live count and Tab row navigation', async () => {
    const page = await open(null);
    const all = await listed(page);
    const pages = all.filter((k) => k?.startsWith('page:'));
    // One set of search, scope, and Problems only controls across the whole SEO view, in the centre overview.
    expect(await page.locator('input[aria-label="Search by title or address"]').count()).toBe(1);
    expect(await page.locator('select[aria-label="Show"]').count()).toBe(1);
    expect(await page.getByRole('checkbox', { name: 'Problems only' }).count()).toBe(1);
    expect(
      await page
        .locator('aside input[aria-label="Search by title or address"], aside select[aria-label="Show"], aside input[type="checkbox"]')
        .count()
    ).toBe(0);
    const live = page.locator('.seo-ov [aria-live="polite"]');
    expect(await page.locator('[aria-live="polite"]').count()).toBe(1);
    expect(await live.getAttribute('aria-hidden')).toBeNull();
    const search = page.locator('.seo-ov input[aria-label="Search by title or address"]');
    const scope = page.locator('.seo-ov select[aria-label="Show"]');
    const problemsOnly = page.locator('.seo-ov').getByRole('checkbox', { name: 'Problems only' });
    // Tab from the overview's last filter control reaches consecutive table row buttons (native Tab stops).
    await problemsOnly.focus();
    await page.keyboard.press('Tab');
    const firstRowKey = await page.evaluate(
      () =>
        (
          globalThis as unknown as {
            document: { activeElement: { closest(s: string): { getAttribute(a: string): string | null } | null } };
          }
        ).document.activeElement
          .closest('[data-seo-row]')
          ?.getAttribute('data-seo-row') ?? null
    );
    await page.keyboard.press('Tab');
    const secondRowKey = await page.evaluate(
      () =>
        (
          globalThis as unknown as {
            document: { activeElement: { closest(s: string): { getAttribute(a: string): string | null } | null } };
          }
        ).document.activeElement
          .closest('[data-seo-row]')
          ?.getAttribute('data-seo-row') ?? null
    );
    expect(firstRowKey).toBeTruthy();
    expect(secondRowKey).toBeTruthy();
    expect(secondRowKey).not.toBe(firstRowKey);
    await search.fill('SPRING pottery');
    expect(await listed(page)).toEqual(['entry:posts:en_spring']);
    expect(await rows(page)).toEqual(['entry:posts:en_spring']);
    expect(await live.textContent()).toBe(`Showing 1 of ${all.length}`);
    expect(await page.locator('.seo-ov .seo-filter-count').textContent()).toBe(`Showing 1 of ${all.length}`);
    // The overview's counts stay the whole site's.
    expect(await page.locator('.seo-ov-summary').textContent()).toContain(`${all.length} pages and posts`);
    // An address, as a browser copies it (percent-encoded and decoded).
    await search.fill('/blog/summer%2Dglazing/');
    expect(await listed(page)).toEqual(['entry:posts:en_summer']);
    await search.fill('/blog/summer-glazing');
    expect(await listed(page)).toEqual(['entry:posts:en_summer']);
    await search.fill('');
    expect(await live.textContent()).toBe(`Showing all ${all.length}`);
    await scope.selectOption('pages');
    expect(await listed(page)).toEqual(pages);
    expect((await rows(page)).sort()).toEqual([...pages].sort());
    expect(await live.textContent()).toBe(`Showing ${pages.length} of ${all.length}`);
    // Exactly one of them is in the Tab order.
    expect(pages.length).toBeGreaterThan(1);
    expect(await page.locator('aside .seo-open[tabindex="0"]').count()).toBe(1);
    await scope.selectOption('terms');
    expect(await listed(page)).toEqual(['archive:posts:categories:news']);
    await scope.selectOption('collection:posts');
    expect(await listed(page)).toEqual(all.filter((k) => !k?.startsWith('page:')));
    // The kind narrows what the words find, too.
    await scope.selectOption('pages');
    await search.fill('spring');
    expect(await listed(page)).toEqual([]);
    expect(await live.textContent()).toBe('No page or post matches');
    // Show them all clears search, scope, and Problems only together, returns focus to Search, and announces all listed.
    await problemsOnly.check();
    await scope.selectOption('collection:posts');
    await search.fill('nothing like it');
    expect(await listed(page)).toEqual([]);
    expect(await page.locator('.seo-ov-empty').textContent()).toContain('No page or post matches.');
    await page.locator('.seo-ov-empty button').click();
    expect(await listed(page)).toEqual(all);
    expect(await problemsOnly.isChecked()).toBe(false);
    await focusIn(page, '.seo-ov .seo-search');
    expect(await live.textContent()).toBe(`Showing all ${all.length}`);
  });

  it('flags the page added without a description, never Home showing the site’s (#4212)', async () => {
    const base = seoSite().state;
    const home = base.site.homePageId;
    const added = run(
      base,
      { type: 'page.update', pageId: home, description: '' } as EditOperation,
      {
        type: 'collection.update',
        collectionId: 'posts',
        description: 'Notes from the studio: classes, firings and new work for sale.'
      } as EditOperation,
      { type: 'page.create', pageId: 'pg_pricing', title: 'Pricing', route: '/pricing/' } as EditOperation
    );
    const page = await open(null, added);
    const homeRow = page.locator(`.seo-ov-row[data-seo-row="page:${home}"]`);
    const pricingRow = page.locator('.seo-ov-row[data-seo-row="page:pg_pricing"]');
    await pricingRow.waitFor();
    expect(await homeRow.getAttribute('data-level')).toBe('ok');
    expect(await homeRow.textContent()).not.toMatch(/Same as|repeated/);
    // Home shows the site's description as its own words, captioned with where they come from.
    expect(await homeRow.locator('td.seo-ov-text').nth(1).textContent()).toContain('Site description');
    expect(await pricingRow.getAttribute('data-level')).toBe('warning');
    // Each problem at its value: the audit's readiness warning (nothing links to it), which no column shows, leads under
    // its name in the audit's own words, and the description's problem is said by its own cell, under the site's words
    // it shows, and nowhere else.
    const lead = (await pricingRow.locator('.seo-ov-lead').textContent())?.replace(/\u00a0/g, ' ') ?? '';
    expect(lead).toMatch(/Pricing/);
    expect(lead).not.toMatch(/readiness warning|more to fix/);
    const described = pricingRow.locator('td.seo-ov-text').nth(1);
    expect(await described.textContent()).toContain('No description of its own');
    expect(await described.textContent()).toContain(base.site.description);
    expect(await pricingRow.textContent()).not.toMatch(/No description of its own.*No description of its own/);
    // In the sidebar, Pricing is marked and Home isn't.
    const mark = (key: string) => page.locator(`aside .seo-list [data-seo="${key}"] .seo-mark.warn`);
    expect(await mark(`page:${home}`).count()).toBe(0);
    expect(await mark('page:pg_pricing').count()).toBe(1);
    // Pricing's own findings say what it lacks, and lead to its description.
    await page.evaluate((s) => (globalThis as unknown as Win).choose(s), { kind: 'page', pageId: 'pg_pricing' });
    const findings = page.locator('[data-seo-doc="page:pg_pricing"] .seo-findings');
    await findings.waitFor();
    expect(await findings.textContent()).toContain(
      'It has no description of its own, so it shows the site’s: the same words as 1 other page or post. Write one of its own.'
    );
    expect(await findings.getByRole('button', { name: 'Edit the description' }).count()).toBe(1);
    await page.context().close();
  });

  it('warns of a canonical URL Project health warns of, in the sidebar, the overview and the page, with the way to the field (#4109)', async () => {
    const base = auditSite().state;
    const site = base.site.baseUrl!.replace(/\/$/, '');
    // The well set-up site has nothing to fix to begin with.
    const clean = await open(null, base);
    await clean.locator('.seo-ov-row[data-seo-row="page:pg_services"]').waitFor();
    expect(await clean.locator('aside').textContent()).toContain('Nothing to fix');
    await clean.context().close();
    const project = structuredClone(base);
    project.pages.pg_services.seo = { ...project.pages.pg_services.seo, canonical: `${site}/nowhere/` };
    project.collections.posts.entries.en_spring.seo = {
      ...project.collections.posts.entries.en_spring.seo,
      canonical: `${site}/elsewhere/`
    };
    const page = await open(null, project);
    const servicesRow = page.locator('.seo-ov-row[data-seo-row="page:pg_services"]');
    await servicesRow.waitFor();
    expect(await servicesRow.getAttribute('data-level')).toBe('warning');
    // Led under its name in Project health's own words, which say the address and what is wrong with it.
    expect(await servicesRow.locator('.seo-ov-lead').textContent()).toContain(
      `names ${site}/nowhere/ as its canonical URL: an address where the website has no page.`
    );
    const mark = (key: string) => page.locator(`aside .seo-list [data-seo="${key}"] .seo-mark.warn`);
    expect(await mark('page:pg_services').count()).toBe(1);
    expect(await mark('entry:posts:en_spring').count()).toBe(1);
    expect(await page.locator('aside').textContent()).toContain('2 pages and posts to fix');
    for (const [subject, key, url] of [
      [services, 'page:pg_services', `${site}/nowhere/`],
      [spring, 'entry:posts:en_spring', `${site}/elsewhere/`]
    ] as const) {
      await page.evaluate((s) => (globalThis as unknown as Win).choose(s), subject);
      const doc = page.locator(`[data-seo-doc="${key}"]`);
      const findings = doc.locator('.seo-findings');
      await findings.waitFor();
      expect(await findings.textContent()).toContain(`names ${url} as its canonical URL: an address where the website has no page.`);
      expect(await findings.locator('li.warn', { hasText: 'as its canonical URL' }).count()).toBe(1);
      expect(await doc.locator('.seo-clear').count()).toBe(0);
      await findings.getByRole('button', { name: 'Edit the canonical URL' }).click();
      expect(await page.locator(':focus').getAttribute('id')).toBe('seo-view-canonical');
    }
    await page.context().close();
  });

  it('never clears a page the audit warns of for its page type, and lists its warnings before its notes (#4109)', async () => {
    const project = structuredClone(auditSite().state);
    // A Product with every fact, but no page title for its structured data to name it by: the view's own check of the
    // facts finds nothing, the audit warns. A short search title is a note.
    project.pages.pg_services.title = '';
    project.pages.pg_services.seo = {
      ...project.pages.pg_services.seo,
      title: 'Classes',
      structuredData: { type: 'Product', price: '129', currency: 'ZAR' }
    } as never;
    const page = await open(services, project);
    const doc = page.locator('[data-seo-doc="page:pg_services"]');
    const items = doc.locator('.seo-findings > li');
    await items.first().waitFor();
    const texts = await items.allTextContents();
    expect(texts[0]).toMatch(/is marked as a Product, but its structured data can’t name it until the page has a title/);
    // It is the page's title that is missing, not a page type setting: no button leads to the page type for it.
    expect(await items.first().getByRole('button', { name: 'Edit the page type' }).count()).toBe(0);
    expect(await items.first().getAttribute('class')).toContain('warn');
    expect(await items.last().getAttribute('class')).toContain('note');
    expect(texts.some((t) => /Its search title is short/.test(t))).toBe(true);
    expect(await doc.locator('.seo-clear').count()).toBe(0);
    expect(await page.locator('aside .seo-list [data-seo="page:pg_services"] .seo-mark.warn').count()).toBe(1);
    await page.context().close();
  });

  it('lets the overview read each name, title and description in its own direction (#3123)', async () => {
    const arabic = run(seoSite().state, {
      type: 'entry.update',
      collectionId: 'posts',
      entryId: 'en_spring',
      title: 'دروس الفخار',
      description: 'تواصل: info@example.com.'
    } as EditOperation);
    const page = await open(null, arabic);
    const row = page.locator('.seo-ov-row[data-seo-row="entry:posts:en_spring"]');
    await row.waitFor();
    const dirs = await row.evaluate((el) => {
      const e = el as unknown as { querySelectorAll(s: string): ArrayLike<{ getAttribute(n: string): string | null }> };
      return Array.from(e.querySelectorAll('.seo-ov-name > span:not(.badge), .seo-ov-words')).map((n) => n.getAttribute('dir'));
    });
    expect(dirs).toHaveLength(3); // the name, the search title and the description
    expect(dirs.every((d) => d === 'auto')).toBe(true);
    await page.context().close();
  });

  it('keeps the chosen document open when a filter leaves it out, restores focus on Back and re-entry, and respects Escape', async () => {
    const page = await open(null);
    const search = page.locator('.seo-ov input[aria-label="Search by title or address"]');
    const scope = page.locator('.seo-ov select[aria-label="Show"]');
    const problemsOnly = page.locator('.seo-ov').getByRole('checkbox', { name: 'Problems only' });
    // Filter by address, open the matching post, then change its slug so the old query no longer matches.
    await search.fill('/blog/spring-pottery-classes');
    expect(await rows(page)).toEqual(['entry:posts:en_spring']);
    await page.locator('.seo-ov-row[data-seo-row="entry:posts:en_spring"] .seo-ov-open').focus();
    await page.keyboard.press('Enter');
    await page.locator('[data-seo-doc="entry:posts:en_spring"]').waitFor();
    await page.locator('#seo-view-address').fill('spring-kiln');
    await page.locator('#seo-view-address').press('Enter');
    await page.locator('.seo-address', { hasText: '/blog/spring-kiln/' }).waitFor({ state: 'attached' });
    // Still open even though the old query no longer lists it in the sidebar.
    expect(await listed(page)).toEqual([]);
    expect(await page.locator('[data-seo-doc="entry:posts:en_spring"]').count()).toBe(1);
    // Back returns to Search (what left it out), with the query intact and zero results announced.
    await page.locator('.seo-back').click();
    await focusIn(page, '.seo-ov .seo-search');
    expect(await search.inputValue()).toBe('/blog/spring-pottery-classes');
    expect(await page.locator('.seo-ov [aria-live="polite"]').textContent()).toBe('No page or post matches');
    // Leaving and re-entering while the remembered row is excluded keeps the filter without focusing a missing row or stealing focus to Search.
    await page.evaluate(() => (globalThis as unknown as Win).set({ leftTab: 'pages' }));
    await page.evaluate(() => (globalThis as unknown as Win).set({ leftTab: 'seo' }));
    expect(await search.inputValue()).toBe('/blog/spring-pottery-classes');
    expect(await rows(page)).toEqual([]);
    expect(
      await page.evaluate(() =>
        (globalThis as unknown as { document: { activeElement: { closest(s: string): unknown } } }).document.activeElement.closest(
          '.seo-ov'
        )
      )
    ).toBeNull();
    // Escape in the search box empties the search first.
    await search.focus();
    await search.press('Escape');
    expect(await search.inputValue()).toBe('');
    // Focus a non-first row among multiple matches, leave the SEO view and re-enter: the filter and that exact row come back.
    await scope.selectOption('pages');
    const pageRows = await rows(page);
    expect(pageRows.length).toBeGreaterThan(1);
    const secondPageKey = pageRows[1]!;
    await page.locator(`.seo-ov-row[data-seo-row="${secondPageKey}"] .seo-ov-open`).focus();
    await page.evaluate(() => (globalThis as unknown as Win).set({ leftTab: 'pages' }));
    await page.evaluate(() => (globalThis as unknown as Win).set({ leftTab: 'seo' }));
    expect(await scope.inputValue()).toBe('pages');
    await focusIn(page, `.seo-ov-row[data-seo-row="${secondPageKey}"]`);
    // Opening a healthy document excluded by Problems only and clicking Back focuses Problems only.
    await scope.selectOption('all');
    await problemsOnly.check();
    await page.evaluate((s) => (globalThis as unknown as Win).choose(s), services);
    await page.locator('.seo-back').click();
    await focusIn(page, '.seo-ov .seo-ov-filter');
    await problemsOnly.uncheck();
    // Opening a document excluded by kind (e.g. from another panel) and returning focuses the kind selector.
    await scope.selectOption('entries');
    await page.evaluate((s) => (globalThis as unknown as Win).choose(s), services);
    await page.locator('.seo-back').click();
    await focusIn(page, '.seo-ov .seo-scope');
    // Words that match it too: the kind is still what left it out.
    await search.fill('s');
    await page.evaluate((s) => (globalThis as unknown as Win).choose(s), services);
    await page.locator('.seo-back').click();
    await focusIn(page, '.seo-ov .seo-scope');
    // Leaving the document without clicking Back (as Escape does in Editor) still restores focus to the row.
    await search.fill('');
    await scope.selectOption('all');
    await page.locator('.seo-ov-row[data-seo-row="page:pg_services"] .seo-ov-open').click();
    await page.locator('[data-seo-doc="page:pg_services"]').waitFor();
    await page.evaluate(() => (globalThis as unknown as Win).choose(null));
    await focusIn(page, '.seo-ov-row[data-seo-row="page:pg_services"]');
    // Clicking Overview in the sidebar keeps focus on the sidebar button.
    await page.locator('.seo-ov-row[data-seo-row="page:pg_services"] .seo-ov-open').click();
    await page.locator('[data-seo-doc="page:pg_services"]').waitFor();
    await page.locator('aside .seo-open[data-seo="overview"]').click();
    await focusIn(page, 'aside .seo-open[data-seo="overview"]');
  });

  it('puts Write with AI or Improve with AI on the search title and the description, each asking for its own field (#3109)', async () => {
    const chat = { conversation: { id: 'c_1' }, chatDrafts: {}, chatImages: {}, chatTextFiles: {}, runStatus: null };
    const names = (page: Page) =>
      page
        .locator('.seo-settings .seo-field-ai')
        .evaluateAll((els) => (els as unknown as Marked).map((el) => el.getAttribute('aria-label')));
    // A page with its own title and description: improve each.
    const page = await open(services);
    await page.evaluate((patch) => (globalThis as unknown as Win).set(patch), chat);
    expect(await page.getByRole('button', { name: /Optimize/ }).count()).toBe(0);
    expect(await names(page)).toEqual(['Improve with AI: Search title', 'Improve with AI: Description']);
    // Each is beside its field's label, never inside it: the field keeps its own name.
    expect(await page.getByRole('textbox', { name: 'Search title', exact: true }).count()).toBe(1);
    const asked = async (p: Page) => {
      await p.waitForFunction(() => !!(globalThis as unknown as { editor(): Editor }).editor().drafts.c_1);
      const text = (await editor(p)).drafts.c_1;
      // The next request starts from an empty message box again.
      await p.evaluate((patch) => (globalThis as unknown as Win).set(patch), chat);
      return text;
    };
    // A page's request opens the page itself, out of the view: each is asked from the view opened again.
    await page.getByRole('button', { name: 'Improve with AI: Description' }).click();
    expect(await asked(page)).toBe(
      'Read the “Services” page and improve its meta description for search results, link previews and AI answers, in its Search & sharing settings. Change only its meta description.'
    );
    await left(page);
    await page.evaluate(
      ([patch, subject]) => (globalThis as unknown as Win).set({ ...(patch as object), leftTab: 'seo', seoSubject: subject }),
      [chat, services] as const
    );
    await page.locator('.seo-settings .seo-field-ai').first().waitFor();
    // Cleared and not yet left, the field shows its default again: write one.
    const title = page.locator('#seo-view-title');
    await title.waitFor();
    await title.fill('');
    await page.getByRole('button', { name: 'Write with AI: Search title' }).waitFor();
    expect(await names(page)).toEqual(['Write with AI: Search title', 'Improve with AI: Description']);
    await page.getByRole('button', { name: 'Write with AI: Search title' }).click();
    expect(await asked(page)).toBe(
      'Read the “Services” page and write a search title of its own for search results, link previews and AI answers, in its Search & sharing settings. Change only its search title.'
    );

    // A post with neither: write each, and typing in one makes it improve, quoting what is not saved yet.
    const post = await open(spring);
    await post.evaluate((patch) => (globalThis as unknown as Win).set(patch), chat);
    expect(await names(post)).toEqual(['Write with AI: Search title', 'Write with AI: Description']);
    await post.getByRole('button', { name: 'Write with AI: Search title' }).click();
    expect(await asked(post)).toBe(
      'Read the post “Spring pottery classes” and write a search title of its own for search results, link previews and AI answers, in its Search & sharing settings. Change only its search title.'
    );
    await post
      .locator('#seo-view-description')
      .fill('Six weeks of wheel classes from March: throwing, trimming and glazing, for beginners.');
    await post.getByRole('button', { name: 'Improve with AI: Description' }).waitFor();
    expect(await names(post)).toEqual(['Write with AI: Search title', 'Improve with AI: Description']);
    // Put back with Escape, it shows the default again.
    await post.locator('#seo-view-description').press('Escape');
    await post.getByRole('button', { name: 'Write with AI: Description' }).waitFor();
    await post.locator('#seo-view-description').fill('Six weeks of wheel classes from March.');
    await post.getByRole('button', { name: 'Improve with AI: Description' }).click();
    const improved = await asked(post);
    expect(improved).toMatch(
      /^Read the post “Spring pottery classes” and improve its meta description for search results, link previews and AI answers, in its Search & sharing settings\. Change only its meta description\.(\n|$)/
    );
    expect(improved).not.toMatch(/search title/i);
  });

  it('changes a page address, refuses one in use, and opens the page once what was typed is saved', async () => {
    const page = await open(services);
    const address = page.locator('#seo-view-address');
    await address.fill('/blog/');
    await address.press('Tab');
    await page.locator('.seo-settings .field-error').first().waitFor();
    expect(await applied(page)).toEqual([]);
    // Text that can't be saved keeps the view.
    await page.locator('.seo-edit').click();
    await page.waitForFunction(() =>
      (globalThis as unknown as { editor(): Editor }).editor().toasts.some((t) => t.includes('Correct it or press Escape'))
    );
    expect((await editor(page)).leftTab).toBe('seo');
    // The reason is there again when the field takes the refused text up.
    await page.evaluate((s) => (globalThis as unknown as Win).choose(s), spring);
    await page.evaluate((s) => (globalThis as unknown as Win).choose(s), services);
    expect(await address.inputValue()).toBe('/blog/');
    await page.locator('.seo-settings .field-error').first().waitFor();
    await address.focus();
    await address.press('Escape');
    expect(await address.inputValue()).toBe('/services/');
    // Typed and not yet left: opening saves it first, and goes only once it has landed, to Edit.
    await page.evaluate(() => (globalThis as unknown as Win).set({ mode: 'preview' }));
    await page.evaluate(() => (globalThis as unknown as Win).hold());
    await address.fill('/classes/');
    await page.locator('.seo-edit').click();
    await page.waitForFunction(() => (globalThis as unknown as Win).attempts === 1);
    await settled(page);
    expect((await editor(page)).leftTab).toBe('seo');
    await page.evaluate(() => (globalThis as unknown as Win).release());
    await left(page);
    expect(await applied(page)).toEqual([{ type: 'page.update', pageId: 'pg_services', route: '/classes/' }]);
    expect(await editor(page)).toMatchObject({ leftTab: 'pages', mode: 'edit', pageId: 'pg_services' });
  });

  it('stays while something typed is too long to save', async () => {
    const page = await open(category);
    await page.locator('#seo-view-description').fill('long '.repeat(2000));
    await page.locator('.seo-edit').click();
    await page.waitForFunction(() =>
      (globalThis as unknown as { editor(): Editor }).editor().toasts.some((t) => t.includes('too long to save'))
    );
    expect(await editor(page)).toMatchObject({ leftTab: 'seo', subject: category });
    expect(await applied(page)).toEqual([]);
    // Put back, nothing holds the view.
    await page.locator('#seo-view-description').press('Escape');
    await page.locator('.seo-edit').click();
    await left(page);
  });

  it('changes an entry slug, refuses one in use, and opens the entry in the writer', async () => {
    const page = await open(spring);
    const address = page.locator('#seo-view-address');
    await address.fill('Summer glazing');
    await address.press('Tab');
    expect(await page.locator('.seo-settings .field-error').first().textContent()).toContain('already the address of');
    expect(await applied(page)).toEqual([]);
    await address.fill('spring-wheel');
    await address.press('Enter');
    await page.locator('.seo-address', { hasText: '/blog/spring-wheel/' }).waitFor({ state: 'attached' });
    expect(await applied(page)).toEqual([{ type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', slug: 'spring-wheel' }]);
    // The same document, under its new address.
    expect((await editor(page)).subject).toEqual(spring);
    await page.evaluate(() => (globalThis as unknown as Win).set({ mode: 'preview', postView: 'preview' }));
    await page.locator('.seo-edit', { hasText: 'Open in editor' }).click();
    await left(page);
    expect(await editor(page)).toMatchObject({
      leftTab: 'posts',
      mode: 'edit',
      postView: 'write',
      post: { collectionId: 'posts', entryId: 'en_spring' }
    });
  });

  /** Move to drafts, from the writer bar's More menu, by the keyboard: this page has no stylesheet, so the menu sits below the window. */
  const moveToDrafts = async (page: Page) => {
    await page.locator('#writer').getByRole('button', { name: 'More post actions' }).click();
    await page.getByRole('menuitem', { name: /^Move to drafts/ }).focus();
    await page.keyboard.press('Enter');
  };

  it('keeps the writer from moving a post to drafts over a slug the view could not save', async () => {
    // The post holding the slug is a draft, so its address is free again once it moves.
    const page = await open(
      spring,
      run(state, { type: 'entry.update', collectionId: 'posts', entryId: 'en_summer', draft: true } as EditOperation)
    );
    await page.locator('#seo-view-address').fill('Summer glazing');
    await page.locator('#seo-view-address').press('Tab');
    await page.evaluate(() => (globalThis as unknown as Win).choose(null));
    await page.evaluate(() =>
      (globalThis as unknown as Win).set({ leftTab: 'posts', post: { collectionId: 'posts', entryId: 'en_spring' }, postView: 'write' })
    );
    await page.evaluate(() => (globalThis as unknown as Win).writer());
    await moveToDrafts(page);
    await page.waitForFunction(() =>
      (globalThis as unknown as { editor(): Editor }).editor().toasts.some((t) => t.includes('See its search settings in the SEO view.'))
    );
    expect(await applied(page)).toEqual([]);
    // Going somewhere else is not held up by it, even while the view that refused it is still there, put away.
    await page.evaluate((s) => (globalThis as unknown as Win).set({ leftTab: 'seo', seoSubject: s }), spring);
    await page.locator('.seo-view .field-error').first().waitFor();
    expect(await page.evaluate(() => (globalThis as unknown as Win).saveWriter())).toBe(true);
    // Nor once the view has let it go.
    await page.evaluate(() => (globalThis as unknown as Win).choose(null));
    expect(await page.evaluate(() => (globalThis as unknown as Win).saveWriter())).toBe(true);
    // Once the post has that very slug, there is nothing left unsaved to wait for.
    await page.evaluate(() =>
      (globalThis as unknown as Win).fakeApply({
        operations: [
          { type: 'entry.update', collectionId: 'posts', entryId: 'en_summer', slug: 'high-summer' },
          { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', slug: 'summer-glazing' }
        ]
      })
    );
    expect((await applied(page)).length).toBe(2);
    await moveToDrafts(page);
    await page.waitForFunction(() => (globalThis as unknown as Win).applied.some((op) => op.draft === true));
  });

  it('stays in the view when the project refuses the save, or the author goes elsewhere or types on while it runs', async () => {
    const page = await open(services);
    await page.evaluate(() => ((globalThis as unknown as Win).refuse = 'The disk is full.'));
    await page.locator('#seo-view-address').fill('/classes/');
    await page.locator('.seo-edit').click();
    await page.waitForFunction(() => (globalThis as unknown as { editor(): Editor }).editor().toasts.includes('The disk is full.'));
    await settled(page);
    expect(await editor(page)).toMatchObject({ leftTab: 'seo', subject: services });

    /** Press the button while the save is held, do something, then let it land. */
    const meanwhile = async (act: (p: Page) => Promise<unknown>) => {
      const other = await open(services);
      await other.evaluate(() => (globalThis as unknown as Win).hold());
      await other.locator('#seo-view-address').fill('/classes/');
      await other.locator('.seo-edit').click();
      await other.waitForFunction(() => (globalThis as unknown as Win).attempts === 1);
      await act(other);
      await other.evaluate(() => (globalThis as unknown as Win).release());
      await other.waitForFunction(() => (globalThis as unknown as Win).applied.length === 1);
      await settled(other);
      expect(await editor(other)).toMatchObject({ leftTab: 'seo', subject: services });
    };
    // Another document chosen, then the first again: the request it replaced never takes the author anywhere.
    await meanwhile(async (p) => {
      await p.evaluate((s) => (globalThis as unknown as Win).choose(s), spring);
      await p.evaluate((s) => (globalThis as unknown as Win).choose(s), services);
    });
    await meanwhile((p) => p.locator('#seo-view-title').pressSequentially('!'));
  });

  it('keeps a category out of search engines, and opens its collection', async () => {
    const described = run(state, {
      type: 'collection.update',
      collectionId: 'posts',
      termSearch: {
        taxonomyId: 'categories',
        termId: 'news',
        description: 'Notes from the studio on firing, glazing and the kiln, with a new post whenever there is something worth sharing.'
      }
    } as EditOperation);
    const page = await open(category, described);
    expect(await page.locator('.seo-clear').count()).toBe(1);
    expect(await toggle(page).isChecked()).toBe(false);
    await toggle(page).click();
    await page.waitForFunction(() => (globalThis as unknown as Win).applied.length === 1);
    expect(await applied(page)).toEqual([
      { type: 'collection.update', collectionId: 'posts', termSearch: { taxonomyId: 'categories', termId: 'news', noindex: true } }
    ]);
    expect(await toggle(page).isChecked()).toBe(true);
    expect(await page.locator('.seo-clear').count()).toBe(0);
    // And listed again.
    await toggle(page).click();
    await page.waitForFunction(() => (globalThis as unknown as Win).applied.length === 2);
    expect((await applied(page))[1]).toMatchObject({ termSearch: { termId: 'news', noindex: false } });
    expect(await toggle(page).isChecked()).toBe(false);
    await page.locator('.seo-edit', { hasText: 'Open collection' }).click();
    await left(page);
    expect(await editor(page)).toMatchObject({ leftTab: 'posts', contentCollection: 'posts', post: null });
  });

  it('shows the page address and the archive switch as unchangeable in Content mode', async () => {
    const content = { ...state, manifest: { ...state.manifest, editingMode: 'content' } };
    const page = await open(services, content);
    expect(await page.locator('#seo-view-address').getAttribute('readonly')).not.toBeNull();
    const archive = await open(category, content);
    expect(await toggle(archive).isDisabled()).toBe(true);
    // Its search text is the collection's settings too.
    for (const field of ['title', 'description'])
      expect(await archive.locator(`#seo-view-${field}`).getAttribute('readonly')).not.toBeNull();
    expect(await archive.locator('.seo-settings').innerText()).toContain('A collection’s settings are part of how the site is arranged.');
    const short = run(state, { type: 'collection.update', collectionId: 'posts', description: 'Short.' } as EditOperation);
    const index = await open({ kind: 'archive', collectionId: 'posts' }, { ...short, manifest: content.manifest });
    await index.getByRole('button', { name: 'Show the description' }).waitFor();
    expect(await index.getByRole('button', { name: 'Edit the description' }).count()).toBe(0);
  });

  it('saves an archive’s search title as typed, and has the AI write one it shares before its description (#5949)', async () => {
    const page = await open(category);
    await page.locator('#seo-view-title').fill('News from the kiln');
    await page.locator('#seo-view-title').press('Enter');
    await page.waitForFunction(() => (globalThis as unknown as Win).applied.length === 1);
    expect(await applied(page)).toEqual([
      {
        type: 'collection.update',
        collectionId: 'posts',
        termSearch: { taxonomyId: 'categories', termId: 'news', seoTitle: 'News from the kiln' }
      }
    ]);
    const index = await open({ kind: 'archive', collectionId: 'posts' });
    await index.locator('#seo-view-title').fill('Notes');
    await index.locator('#seo-view-title').press('Enter');
    await index.waitForFunction(() => (globalThis as unknown as Win).applied.length === 1);
    expect(await applied(index)).toEqual([{ type: 'collection.update', collectionId: 'posts', seoTitle: 'Notes' }]);
    const shared = run(state, {
      type: 'collection.update',
      collectionId: 'posts',
      termSearch: {
        taxonomyId: 'categories',
        termId: 'news',
        seoTitle: `Spring pottery classes · ${state.site.name}`,
        description: 'Short.'
      }
    } as EditOperation);
    const both = await open(category, shared);
    await both.evaluate((patch) => (globalThis as unknown as Win).set(patch), {
      conversation: { id: 'c_1' },
      chatDrafts: {},
      chatImages: {},
      chatTextFiles: {},
      runStatus: null
    });
    await both.getByRole('button', { name: 'Fix with AI' }).click();
    await both.waitForFunction(() => !!(globalThis as unknown as { editor(): Editor }).editor().drafts.c_1);
    expect((await editor(both)).drafts.c_1).toContain('at /blog/category/news/ a search title of its own');
  });

  it('keeps a copy editor to search text: no page address, post slug or archive switch to change', async () => {
    const copyEditor = async (subject: unknown, project: unknown = state): Promise<Page> => {
      const page = await open(subject, project);
      await page.evaluate(() => (globalThis as unknown as Win).copyEditor());
      return page;
    };
    const pageView = await copyEditor(services);
    expect(await pageView.locator('#seo-view-address').getAttribute('readonly')).not.toBeNull();
    expect(await pageView.locator('#seo-view-title').getAttribute('readonly')).toBeNull();
    // A draft's search text is the copy editor's to write.
    const draftView = await copyEditor(
      spring,
      run(state, { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', draft: true })
    );
    expect(await draftView.locator('#seo-view-address').getAttribute('readonly')).not.toBeNull();
    expect(await draftView.locator('#seo-view-title').getAttribute('readonly')).toBeNull();
    expect(await draftView.getByTestId('seo-host-published').count()).toBe(0);
    // A published post's is the host's (#4323): read here, and said why.
    const postView = await copyEditor(spring);
    expect(await postView.locator('#seo-view-address').getAttribute('readonly')).not.toBeNull();
    expect(await postView.locator('#seo-view-title').getAttribute('readonly')).not.toBeNull();
    expect(await postView.getByTestId('seo-host-published').innerText()).toBe(
      'Read-only: this post is out of drafts, so only the host can change it.'
    );
    const archive = await copyEditor(category);
    expect(await toggle(archive).isDisabled()).toBe(true);
  });

  it('links to the search visibility settings, from the overview and from a document, since what crawlers and search engines see is set there (#2896)', async () => {
    const page = await open(null);
    const link = page.getByRole('button', { name: 'Visibility settings' });
    expect(await link.count()).toBe(1);
    await link.click();
    await left(page);
    expect(await editor(page)).toMatchObject({ leftTab: 'site', workspace: 'site', group: 'visibility' });
    const inDocument = await open(services);
    expect(await inDocument.getByRole('button', { name: 'Visibility settings' }).count()).toBe(1);
    await inDocument.getByRole('button', { name: 'Visibility settings' }).click();
    await left(inDocument);
    expect(await editor(inDocument)).toMatchObject({ leftTab: 'site', group: 'visibility' });
  });
});
