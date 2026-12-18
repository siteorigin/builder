/**
 * The WordPress migration scorecard (#5783), in a real browser: reached from Redirects, its counts follow the project,
 * and dismissing it is one change, with its Undo in Project health's footer.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { EditOperation } from '@shared/ops';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://migration-health.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { HealthModal } from ${renderer('panels/StatusBar')};`,
  `import { SiteSettingsView } from ${renderer('panels/SiteSettings')};`,
  `import { SeoView } from ${renderer('panels/SeoView')};`,
  `import { RedirectsFields } from ${renderer('panels/RedirectsManager')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { remoteOpening } from ${JSON.stringify(resolve('src/shared/remote-snapshot'))};`,
  'const snapshot = (revision) => ({ state: window.__project, revision, workspaceKey: "w1", conflicts: [], recentExports: [], savedCopies: [], assetUsage: {}, diagnostics: [], history: { entries: [] }, ...window.__snap });',
  'const App = () => { const modal = useStore((s) => s.modal); const state = useStore((s) => s.snapshot.state); const settings = useStore((s) => s.workspace === "site"); const seo = useStore((s) => s.workspace === "seo"); return [seo && h("div", { key: "v", className: "seo-view-holder", style: { position: "relative", height: "800px" } }, h(SeoView, { shown: true })), settings && h(SiteSettingsView, { key: "s", shown: true }), h(RedirectsFields, { key: "r", state, problems: [] }), modal?.kind === "health" && h(HealthModal, { key: "h" })]; };',
  "flushSync(() => useStore.setState({ screen: 'editor', modal: null, pageId: window.__project.site.homePageId, viewport: 1280, keptSampleContent: [], snapshot: snapshot(1) }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(App)));",
  'window.__health = () => flushSync(() => useStore.setState({ modal: { kind: "health" } }));',
  'window.__at = () => { const s = useStore.getState(); return { modal: s.modal, pageId: s.pageId, selection: s.selection, post: s.post }; };',
  'window.__guest = () => { window.__snap = { workspaceKey: remoteOpening("j1") }; flushSync(() => useStore.setState({ remote: { ...useStore.getState().remote, phase: "admitted", joinId: "j1", role: "collaborator" }, snapshot: snapshot(2) })); };',
  'window.__edit = (project, revision) => { window.__project = project; flushSync(() => useStore.setState({ snapshot: snapshot(revision) })); };'
].join('\n');

/** The preload bridge: every call answers nothing, but each edit applied and undone is recorded and answered as done. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__applied = [];
  window.__undone = [];
  const own = {
    undoEntry: async (entryId, opening) => (window.__undone.push([entryId, opening]), { ok: true, revision: 3 }),
    apply: async (batch, opts) => (window.__applied.push([batch, opts?.label]), { ok: true, revision: 2, entryId: 'e' + window.__applied.length })
  };
  const project = new Proxy({}, { get: (_, key) => (Object.hasOwn(own, key) ? own[key] : any('project.' + String(key))) });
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
        name: 'migration-health',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('Project health did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

describe.skipIf(!browserInstalled)('The WordPress migration scorecard (#5783)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const run = (s: ReturnType<typeof createStarterState>, ...ops: EditOperation[]) => applyOperations(s, ops).state;
  const plain = run(
    createStarterState('business', 'Test Studio', false),
    { type: 'page.create', pageId: 'pg_pricing01', title: 'Pricing', route: '/pricing/' },
    { type: 'redirect.add', from: '/b/', pageId: 'pg_pricing01', temporary: true },
    { type: 'redirect.add', from: '/a/', to: '/b/' }
  );
  const lost = Array.from({ length: 25 }, (_, i) => `/lost-${i}/`);
  const state = run(plain, {
    type: 'wordpressMigration.record',
    batch: {
      id: 'wm_test0001',
      importedAt: '2026-12-01T10:00:00.000Z',
      items: [],
      urls: ['/pricing/', '/a/', ...lost].map((from) => ({ kind: 'post', from, status: 'unmapped' }))
    }
  } as EditOperation);
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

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

  const open = async (project = state, snap: object = {}) => {
    page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(project)}; window.__snap = ${json(snap)};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('#site-redirects-test').waitFor();
  };
  const link = () => page.getByRole('button', { name: 'WordPress migration', exact: true });
  const card = () => page.locator('[data-group="wordpress-migration"]');
  const choices = () => card().getByRole('radio').allTextContents();

  it('opens from Redirects at its heading, lists what is unmapped first, and follows the project', async () => {
    await open();
    await link().click();
    await expect.poll(() => card().locator('h3:focus').count()).toBe(1);
    // Still in view once the search audit's list has come above it.
    await page.locator('[data-group="seo"]').waitFor();
    await expect
      .poll(async () => {
        const [head, body] = [await card().locator('h3').boundingBox(), await page.locator('.modal-body').boundingBox()];
        return !!head && !!body && head.y >= body.y && head.y < body.y + body.height / 2;
      })
      .toBe(true);
    expect(await card().locator('h4').textContent()).toBe('URLs found in this import');
    expect(await choices()).toEqual(['Unmapped 25', 'Redirected 1', 'Matched 1:1 1']);
    expect(await card().locator('.health-row').count()).toBe(20);
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/scorecard.png` });
    await card().getByRole('button', { name: 'Show more URLs' }).click();
    expect(await card().locator('.health-row').count()).toBe(25);
    expect(await card().locator('.health-row').nth(20).locator('code').first().textContent()).toBe('/lost-20/');
    await expect.poll(() => card().locator('.health-row').nth(20).and(page.locator(':focus')).count()).toBe(1);

    await card().getByRole('radio', { name: 'Redirected' }).click();
    const row = await card().locator('.health-row').textContent();
    expect(row).toContain('Temporary (302)');
    expect(row).toContain('Chain');
    expect(row).toContain('Goes to Pricing at /pricing/.');
    expect(row).toContain('through another old address, starting with /b/. In Redirects, send it straight to where it ends');
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/scorecard-redirected.png` });

    const fixed = run(state, { type: 'redirect.add', from: '/lost-0/', pageId: 'pg_pricing01' });
    await page.evaluate(`window.__edit(${json(fixed)}, 2)`);
    expect(await choices()).toEqual(['Unmapped 24', 'Redirected 2', 'Matched 1:1 1']);
    expect(await card().locator('.health-row', { hasText: '/lost-0/' }).textContent()).toContain('Permanent (301)');
  });

  it('names what a redirect to the feed waits for, and takes its author to the Public URL (#6098)', async () => {
    const posted = run(
      plain,
      { type: 'redirect.add', from: '/feed/', to: '/rss.xml' },
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_levain', title: 'Levain', draft: false },
      {
        type: 'wordpressMigration.record',
        batch: {
          id: 'wm_test0002',
          importedAt: '2026-12-01T10:00:00.000Z',
          items: [],
          urls: [{ kind: 'feed', from: '/feed/', status: 'unmapped' }]
        }
      } as EditOperation
    );
    await open(posted);
    await link().click();
    const row = card().locator('.health-row');
    expect(await row.textContent()).toContain('the RSS feed, which the website makes only once it has a full Public URL, domain included.');
    expect(await row.textContent()).not.toContain('published');
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/scorecard-feed-url.png` });

    // With an address and only a draft, it is the post that is missing, and the address is no longer asked for.
    const drafted = run(
      posted,
      { type: 'site.update', baseUrl: 'https://riverside.example.com' },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_levain', draft: true }
    );
    await page.evaluate(`window.__edit(${json(drafted)}, 2)`);
    expect(await row.textContent()).toContain(
      'Publish a post that has its own page, in a collection that is in the feed and has no password.'
    );
    expect(await row.getByRole('button').count()).toBe(0);
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/scorecard-feed-entries.png` });

    await page.evaluate(`window.__edit(${json(posted)}, 3)`);
    await row.getByRole('button', { name: 'Set Public URL' }).click();
    await expect.poll(() => page.locator('#site-public-url:focus').count()).toBe(1);
    expect(await card().count()).toBe(0);
  });

  it('says what of its SEO came across, is generated or is missing, and opens each gap in the SEO view at its field (#5796)', async () => {
    const brought = run(
      plain,
      { type: 'site.update', baseUrl: 'https://riverside.example.com' },
      { type: 'page.update', pageId: 'pg_pricing01', seoTitle: 'What a class costs' },
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_levain', title: 'Levain', draft: false, excerpt: 'A slow loaf.' },
      {
        type: 'wordpressMigration.record',
        batch: {
          id: 'wm_test0004',
          importedAt: '2026-12-01T10:00:00.000Z',
          items: [
            {
              key: 'wp:1',
              target: { kind: 'page', pageId: 'pg_pricing01' },
              seo: { title: { plugin: 'yoast', value: 'What a class costs' } }
            },
            { key: 'wp:2', target: { kind: 'entry', collectionId: 'posts', entryId: 'en_levain' }, seo: {} }
          ],
          urls: []
        }
      } as EditOperation
    );
    const seo = () => card().getByTestId('migration-seo');
    const row = (key: string) => seo().locator(`[data-item="migration-seo:${key}"]`);
    const states = () => seo().getByRole('radio').allTextContents();
    await open(brought);
    await link().click();
    await expect.poll(states).toEqual(['Needs attention 3', 'Preserved 1', 'Generated 4']);
    expect(await seo().locator('.health-note').first().textContent()).toBe(
      '3 settings need attention, on 2 of 2 imported pages and posts.'
    );
    expect(await row('page:pg_pricing01').locator('.health-hint').textContent()).toBe(
      'It has no search description of its own, so it shows the site’s. It has no sharing image.'
    );
    expect(await row('entry:posts:en_levain').locator('.health-hint').textContent()).toBe('It has no sharing image.');
    if (process.env.SHOT) await seo().scrollIntoViewIfNeeded();
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/scorecard-seo.png` });
    await seo().getByRole('radio', { name: 'Preserved' }).click();
    expect(await row('page:pg_pricing01').locator('.health-hint').textContent()).toBe('Search title from Yoast SEO.');
    await seo().getByRole('radio', { name: 'Generated' }).click();
    expect(await row('page:pg_pricing01').locator('.health-hint').textContent()).toBe(
      'Canonical URL, which is its own address on this website.'
    );
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/scorecard-seo-generated.png` });

    // A gap filled is counted at once, with the dialog open.
    await seo().getByRole('radio', { name: 'Needs attention' }).click();
    const filled = run(brought, { type: 'page.update', pageId: 'pg_pricing01', description: 'Prices for every class.' });
    await page.evaluate(`window.__edit(${json(filled)}, 2)`);
    await expect.poll(states).toEqual(['Needs attention 2', 'Preserved 1', 'Generated 4']);
    await page.evaluate(`window.__edit(${json(brought)}, 3)`);
    await expect.poll(states).toEqual(['Needs attention 3', 'Preserved 1', 'Generated 4']);

    await row('page:pg_pricing01').getByRole('button', { name: 'Open in SEO view' }).click();
    await expect.poll(() => page.locator('[data-seo-doc="page:pg_pricing01"] #seo-view-description:focus').count()).toBe(1);
    expect(await card().count()).toBe(0);
    await page.evaluate('window.__health()');
    await expect.poll(states).toEqual(['Needs attention 3', 'Preserved 1', 'Generated 4']);
    await row('entry:posts:en_levain').getByRole('button', { name: 'Open in SEO view' }).click();
    await expect
      .poll(() => page.locator('[data-seo-doc="entry:posts:en_levain"] [data-seo-field="socialImage"] button:focus').count())
      .toBe(1);
    // Read-only, with the picture's buttons locked, at its field; and from another list, at the setting it lists.
    await page.evaluate('window.__snap = { readOnly: { reason: "Open elsewhere." } }');
    await page.evaluate(`window.__edit(${json(brought)}, 4)`);
    await page.evaluate('window.__health()');
    await row('entry:posts:en_levain').getByRole('button', { name: 'Open in SEO view' }).click();
    await expect.poll(() => page.locator('[data-seo-doc="entry:posts:en_levain"] [data-seo-field="socialImage"]:focus').count()).toBe(1);
    await page.evaluate('window.__health()');
    await seo().getByRole('radio', { name: 'Generated' }).click();
    await row('page:pg_pricing01').getByRole('button', { name: 'Open in SEO view' }).click();
    await expect.poll(() => page.locator('[data-seo-doc="page:pg_pricing01"] #seo-view-canonical:focus').count()).toBe(1);
  });

  it('says which page an address was imported for when another one answers it now, and still counts it as working (#6100)', async () => {
    const taken = run(
      plain,
      { type: 'page.create', pageId: 'pg_inscript1', title: 'Inscriptions', route: '/places/' },
      { type: 'redirect.add', from: '/inscriptions/', pageId: 'pg_inscript1' },
      { type: 'page.update', pageId: 'pg_pricing01', route: '/inscriptions/' },
      {
        type: 'wordpressMigration.record',
        batch: {
          id: 'wm_test0003',
          importedAt: '2026-12-01T10:00:00.000Z',
          items: [],
          urls: [
            {
              kind: 'page',
              from: '/inscriptions/',
              status: 'matched',
              target: { kind: 'page', pageId: 'pg_inscript1' },
              title: 'Inscriptions'
            }
          ]
        }
      } as EditOperation
    );
    await open(taken);
    await link().click();
    expect(await choices()).toEqual(['Unmapped 0', 'Redirected 0', 'Matched 1:1 1']);
    expect(await card().getAttribute('class')).toContain('warn');
    expect(await card().getByTestId('migration-replaced').textContent()).toContain(
      'It opens something other than the page or post imported for it.'
    );
    const row = await card().locator('.health-row').textContent();
    expect(row).toContain('Different page');
    expect(row).toContain('Pricing is at this address now.');
    expect(row).toContain('It was imported for Inscriptions, now at /places/.');
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/scorecard-replaced.png` });

    // Deleted, it is still named by the title its import recorded.
    await page.evaluate(`window.__edit(${json(run(taken, { type: 'page.remove', pageId: 'pg_inscript1' }))}, 2)`);
    await expect
      .poll(() => card().locator('.health-row').textContent())
      .toContain('It was imported for Inscriptions, a page that is no longer in the project.');
  });

  const replacements = () => {
    const same = Array.from({ length: 21 }, (_, i) => `/same-${i}/`);
    const moved = Array.from({ length: 21 }, (_, i) => `/moved-${i}/`);
    const imported = (from: string, status: 'matched' | 'redirect', to: string) => ({
      kind: 'page',
      from,
      status,
      to,
      target: { kind: 'page', pageId: 'pg_inscript1' },
      title: 'Inscriptions'
    });
    // A matched and a redirected one that open another page, each after its list's first batch.
    return run(
      plain,
      { type: 'page.create', pageId: 'pg_inscript1', title: 'Inscriptions', route: '/places/' },
      ...same.map((route, i): EditOperation => ({ type: 'page.create', pageId: `pg_same${i}xx`, title: `Same ${i}`, route })),
      ...moved.map((from): EditOperation => ({ type: 'redirect.add', from, pageId: 'pg_pricing01' })),
      { type: 'redirect.add', from: '/inscriptions/', pageId: 'pg_pricing01' },
      { type: 'page.create', pageId: 'pg_classes01', title: 'Classes', route: '/classes/' },
      {
        type: 'wordpressMigration.record',
        batch: {
          id: 'wm_test0005',
          importedAt: '2026-12-01T10:00:00.000Z',
          items: [],
          urls: [
            ...same.map((from) => ({ kind: 'page', from, status: 'matched', to: from })),
            imported('/classes/', 'matched', '/classes/'),
            ...moved.map((from) => ({ kind: 'page', from, status: 'redirect', to: '/pricing/' })),
            imported('/inscriptions/', 'redirect', '/places/')
          ]
        }
      } as EditOperation
    );
  };
  const rows = () => card().locator('.health-row');
  const addresses = () => card().locator('.health-row > .health-text > code').allTextContents();
  const chosen = () => card().getByRole('radio', { checked: true }).allTextContents();
  const more = () => card().getByRole('button', { name: 'Show more URLs' }).click();

  it('shows the addresses that open something else together, and goes back to the complete lists (#6989)', async () => {
    const many = replacements();
    await open(many);
    await link().click();
    const complete = ['Unmapped 0', 'Redirected 22', 'Matched 1:1 22'];
    expect(await choices()).toEqual(complete);
    const notice = card().getByTestId('migration-replaced');
    const show = () => notice.getByRole('button', { name: /^Show affected URLs?$/ }).click();
    await more();
    await show();
    expect(await card().getByRole('list', { name: 'URLs that open something else' }).count()).toBe(1);
    expect(await rows().count()).toBe(2);
    expect(await rows().nth(0).textContent()).toContain('/classes/');
    expect(await rows().nth(0).textContent()).toContain('Classes is at this address now.');
    expect(await rows().nth(0).textContent()).toContain('It was imported for Inscriptions, now at /places/.');
    expect(await rows().nth(1).textContent()).toContain('/inscriptions/');
    expect(await rows().nth(1).textContent()).toContain('Goes to Pricing at /pricing/.');
    expect(await rows().nth(1).textContent()).toContain('It was imported for Inscriptions, now at /places/.');
    expect(await chosen()).toEqual([]);
    // Still counted as working.
    expect(await choices()).toEqual(complete);
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/scorecard-replaced-together.png` });

    // The complete list, as far as it had been opened, with the affected one still in it.
    await notice.getByRole('button', { name: 'Back to URL lists' }).click();
    expect(await chosen()).toEqual(['Redirected 22']);
    expect(await rows().count()).toBe(22);
    expect(await addresses()).toEqual(expect.arrayContaining(['/moved-0/', '/inscriptions/']));

    await show();
    await card().getByRole('radio', { name: 'Matched 1:1' }).click();
    expect(await chosen()).toEqual(['Matched 1:1 22']);
    await more();
    expect(await rows().count()).toBe(22);
    expect(await addresses()).toEqual(expect.arrayContaining(['/same-0/', '/classes/']));

    // Put right while they are shown: the list follows, and with none left focus goes on to the lists.
    await show();
    const one = run(
      many,
      { type: 'page.remove', pageId: 'pg_classes01' },
      { type: 'page.create', pageId: 'pg_classes01', title: 'Classes', route: '/lessons/' },
      { type: 'redirect.add', from: '/classes/', pageId: 'pg_inscript1' }
    );
    await page.evaluate(`window.__edit(${json(one)}, 2)`);
    expect(await rows().count()).toBe(1);
    expect(await addresses()).toEqual(['/inscriptions/']);
    await notice.getByRole('button', { name: 'Back to URL lists' }).click();
    expect(await notice.getByRole('button').textContent()).toBe('Show affected URL');
    await show();
    const none = run(
      one,
      { type: 'redirect.remove', from: '/inscriptions/' },
      { type: 'redirect.add', from: '/inscriptions/', pageId: 'pg_inscript1' }
    );
    await page.evaluate(`window.__edit(${json(none)}, 3)`);
    expect(await notice.count()).toBe(0);
    await expect.poll(() => card().getByRole('radio', { name: 'Matched 1:1' }).and(page.locator(':focus')).count()).toBe(1);
    // Back again (an Undo), the lists stay until asked.
    await page.evaluate(`window.__edit(${json(many)}, 4)`);
    expect(await chosen()).toEqual(['Matched 1:1 22']);
  });

  it('batches the affected addresses apart from the complete lists (#6989)', async () => {
    const lots = structuredClone(replacements());
    for (const url of lots.wordpressMigration!.batches[0].urls)
      if (url.from.startsWith('/same-')) url.target = { kind: 'page', pageId: 'pg_inscript1' };
    await open(lots);
    await link().click();
    await card().getByTestId('migration-replaced').getByRole('button', { name: 'Show affected URLs' }).click();
    expect(await rows().count()).toBe(20);
    await more();
    expect(await rows().count()).toBe(23);
    await expect.poll(() => rows().nth(20).and(page.locator(':focus')).count()).toBe(1);
    await card().getByRole('radio', { name: 'Redirected' }).click();
    expect(await rows().count()).toBe(20);
  });

  it('offers no list of replacements when nothing was replaced (#6989)', async () => {
    const kept = run(plain, {
      type: 'wordpressMigration.record',
      batch: {
        id: 'wm_test0006',
        importedAt: '2026-12-01T10:00:00.000Z',
        items: [],
        urls: [
          { kind: 'page', from: '/pricing/', status: 'matched', to: '/pricing/', target: { kind: 'page', pageId: 'pg_pricing01' } },
          { kind: 'page', from: '/b/', status: 'redirect', to: '/pricing/', target: { kind: 'page', pageId: 'pg_pricing01' } }
        ]
      }
    } as EditOperation);
    await open(kept);
    await link().click();
    expect(await choices()).toEqual(['Unmapped 0', 'Redirected 1', 'Matched 1:1 1']);
    expect(await addresses()).toEqual(['/b/']);
    expect(await card().getByTestId('migration-replaced').count()).toBe(0);
    expect(
      await card()
        .getByRole('button', { name: /^(Show affected URLs?|Back to URL lists)$/ })
        .count()
    ).toBe(0);
  });

  describe('redirects for what is unmapped (#5795)', () => {
    const toPricing = (from: string, extra: object = {}) => ({
      kind: 'page',
      from,
      status: 'unmapped',
      target: { kind: 'page', pageId: 'pg_pricing01' },
      ...extra
    });
    const unmapped = (...urls: object[]) =>
      run(plain, {
        type: 'wordpressMigration.record',
        batch: { id: 'wm_test0004', importedAt: '2026-12-01T10:00:00.000Z', items: [], urls }
      } as EditOperation);
    const rowAt = (from: string) => card().locator(`.health-row[data-item="migration-url:${from}"]`);
    const add = (from: string): EditOperation => ({ type: 'redirect.add', from, pageId: 'pg_pricing01' });
    const project = unmapped(toPricing('/one/'), toPricing('/two/'), toPricing('/shared/', { contested: true }), toPricing('/three/'));

    it('adds one, or all that are known, each in one change with its Undo', async () => {
      await open(project);
      await link().click();
      expect(await rowAt('/one/').textContent()).toContain('It was imported for Pricing, now at /pricing/.');
      expect(await rowAt('/shared/').getByRole('button').allTextContents()).toEqual(['Resolve in Redirects']);
      if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/scorecard-add.png` });
      await rowAt('/one/').getByRole('button', { name: 'Add 301 redirect' }).click();
      await expect
        .poll(() => page.evaluate('window.__applied[0]'))
        .toEqual([{ operations: [add('/one/')], expectedRevision: 1 }, 'Add redirect']);
      const one = run(project, add('/one/'));
      await page.evaluate(`window.__edit(${json(one)}, 2)`);
      expect(await choices()).toEqual(['Unmapped 3', 'Redirected 1', 'Matched 1:1 0']);
      // Focus goes on from the row that took its place.
      await expect.poll(() => rowAt('/two/').locator('button:focus').count()).toBe(1);

      await card().getByRole('button', { name: 'Add 2 redirects' }).click();
      await expect
        .poll(() => page.evaluate('window.__applied[1]'))
        .toEqual([{ operations: [add('/two/'), add('/three/')], expectedRevision: 2 }, 'Add redirects for WordPress URLs']);
      await page.evaluate(`window.__edit(${json(run(one, add('/two/'), add('/three/')))}, 3)`);
      expect(await choices()).toEqual(['Unmapped 1', 'Redirected 3', 'Matched 1:1 0']);
      await expect.poll(() => page.locator('.health-receipt').textContent()).toContain('Added 2 permanent redirects.');
      await page.locator('.health-receipt').getByRole('button', { name: 'Undo' }).click();
      await expect.poll(() => page.evaluate('window.__undone')).toEqual([['e2', 'w1']]);
    });

    it('takes any other to Redirects, at a new one from it or the one kept, keeping what was being typed there', async () => {
      const kept = run(project, { type: 'redirect.add', from: '/three/', to: '/nowhere/' });
      await open(kept);
      const form = page.locator('.site-settings-view .so-redirect-form');
      const health = () => page.evaluate('window.__health()');
      await health();
      await rowAt('/shared/').getByRole('button', { name: 'Resolve in Redirects' }).click();
      await expect.poll(() => form.locator('input:focus').first().inputValue()).toBe('/shared/');
      expect(await card().count()).toBe(0);
      expect(await form.locator('select').inputValue()).toBe('');
      // Typed over and asked for again from elsewhere: the author's own is kept, to resume.
      await form.locator('input').first().fill('/mine/');
      await health();
      await rowAt('/shared/').getByRole('button', { name: 'Resolve in Redirects' }).click();
      await expect.poll(() => form.locator('input').first().inputValue()).toBe('/shared/');
      // Again, with nothing typed in that one: the author's own is still there.
      await health();
      await rowAt('/shared/').getByRole('button', { name: 'Resolve in Redirects' }).click();
      await expect.poll(() => card().count()).toBe(0);
      await expect.poll(() => form.locator('input:focus').first().inputValue()).toBe('/shared/');
      await form.getByRole('button', { name: 'Cancel' }).click();
      await page.locator('.site-settings-view').getByRole('button', { name: 'Resume new redirect' }).click();
      expect(await form.locator('input').first().inputValue()).toBe('/mine/');
      await health();
      await rowAt('/three/').getByRole('button', { name: 'Resolve in Redirects' }).click();
      await expect.poll(() => page.locator('.site-settings-view [data-from="/three/"] .so-redirect-edit:focus').count()).toBe(1);
      expect(await page.evaluate('window.__applied')).toEqual([]);
    });

    it('offers neither in a read-only project', async () => {
      await open(project, { readOnly: { reason: 'Open elsewhere.' } });
      await link().click();
      expect(await card().locator('.health-row').getByRole('button').count()).toBe(0);
      expect(await card().getByRole('button', { name: /^Add/ }).count()).toBe(0);
    });
  });

  it('lists what the import could not bring, marks it resolved, and leads to where it is put right (#5797)', async () => {
    const pics = ['a', 'b', 'c', 'd', 'e'].map((n) => ({ ref: `https://old.example/${n}.jpg`, reason: 'download-failed' }));
    const resolve = (key: string, what: 'shortcodes' | 'missing') =>
      ({ type: 'wordpressMigration.resolve', batchId: 'wm_test0004', key, what, resolved: true }) as EditOperation;
    const lacking = run(
      plain,
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_levain', title: 'Levain', draft: false },
      {
        type: 'wordpressMigration.record',
        batch: {
          id: 'wm_test0004',
          importedAt: '2026-12-01T10:00:00.000Z',
          items: [
            { key: 'wp:1', target: { kind: 'page', pageId: 'pg_pricing01' }, seo: {}, shortcodes: ['contact-form-7', 'gallery'] },
            { key: 'wp:2', target: { kind: 'entry', collectionId: 'posts', entryId: 'en_levain' }, seo: {}, missing: pics }
          ],
          urls: [{ kind: 'page', from: '/pricing/', status: 'matched' }]
        }
      } as EditOperation
    );
    await open(lacking);
    await link().click();
    const cleanup = () => page.getByTestId('migration-cleanup');
    const lists = () => cleanup().getByRole('radio').allTextContents();
    const rows = () => cleanup().locator('.health-row');
    expect(await lists()).toEqual(['To do 2', 'Resolved 0']);
    expect(await card().getAttribute('class')).toContain('warn');
    // Every address works, and the two things to put right are what the overview counts.
    await expect.poll(() => page.locator('.health-nav').textContent()).toMatch(/WordPress migration\s*2/);
    expect(await rows().nth(0).textContent()).toContain('Lost the shortcodes [contact-form-7], [gallery].');
    expect(await rows().nth(1).textContent()).toContain('5 pictures are missing.');
    expect(await rows().nth(1).locator('.migration-missing li').count()).toBe(3);
    await rows().nth(1).getByText('Show 2 more').click();
    await expect.poll(() => rows().nth(1).locator('.migration-missing li').count()).toBe(5);
    if (process.env.SHOT) await cleanup().screenshot({ path: `${process.env.SHOT}/cleanup.png` });

    await rows().nth(0).getByRole('button', { name: 'Mark resolved' }).click();
    await expect
      .poll(() => page.evaluate('window.__applied'))
      .toEqual([[{ operations: [resolve('wp:1', 'shortcodes')] }, 'Resolve the shortcodes of Pricing']]);
    const one = run(lacking, resolve('wp:1', 'shortcodes'));
    await page.evaluate(`window.__edit(${json(one)}, 2)`);
    expect(await lists()).toEqual(['To do 1', 'Resolved 1']);
    // Focus carries on from the item that took its place.
    await expect.poll(() => rows().nth(0).locator('button:focus').count()).toBe(1);
    await cleanup().getByRole('radio', { name: 'Resolved' }).click();
    await page.locator('.health-receipt').getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => page.evaluate('window.__undone')).toEqual([['e1', 'w1']]);
    // Undone, it is shown in the list it left, and focus goes back to the item that returned.
    await page.evaluate(`window.__edit(${json(lacking)}, 3)`);
    await expect.poll(() => rows().filter({ hasText: 'Pricing' }).locator('button:focus').count()).toBe(1);

    await page.evaluate(`window.__edit(${json(run(one, resolve('wp:2', 'missing')))}, 4)`);
    expect(await lists()).toEqual(['To do 0', 'Resolved 2']);
    // The scorecard stays a warning while the search settings it brought still need attention (#6661); the list itself has nothing left.
    expect(await cleanup().textContent()).toContain('Nothing is left to do.');
    await cleanup().getByRole('radio', { name: 'Resolved' }).click();
    expect(await rows().getByRole('button', { name: 'Reopen' }).count()).toBe(2);

    await rows().nth(0).getByRole('button', { name: 'Reopen' }).click();
    await expect
      .poll(() => page.evaluate('window.__applied.at(-1)[0].operations'))
      .toEqual([{ ...resolve('wp:1', 'shortcodes'), resolved: false }]);

    const at = () => page.evaluate('window.__at()');
    await rows().nth(0).getByRole('button', { name: 'Open page' }).click();
    await expect.poll(at).toMatchObject({ modal: null, pageId: 'pg_pricing01', selection: null });
    await page.evaluate('window.__health()');
    await cleanup().getByRole('radio', { name: 'Resolved' }).click();
    await rows().nth(1).getByRole('button', { name: 'Open entry' }).click();
    await expect.poll(at).toMatchObject({ modal: null, post: { collectionId: 'posts', entryId: 'en_levain' } });

    // Read-only, it is read and opened, not marked.
    await page.context().close();
    await open(lacking, { readOnly: { reason: 'Open elsewhere.' } });
    await link().click();
    expect(await rows().getByRole('button', { name: /^Open/ }).count()).toBe(2);
    expect(await rows().getByRole('button', { name: 'Mark resolved' }).count()).toBe(0);
    // An import that brought everything has no such list.
    await page.context().close();
    await open();
    await link().click();
    await card().waitFor();
    expect(await cleanup().count()).toBe(0);
  });

  it('is dismissed in one change, with its Undo in the footer, and its link in Redirects goes with it', async () => {
    await open();
    await link().click();
    await card().getByRole('button', { name: 'Dismiss the WordPress migration scorecard' }).click();
    await expect
      .poll(() => page.evaluate('window.__applied'))
      .toEqual([[{ operations: [{ type: 'wordpressMigration.manage', action: 'dismiss' }] }, 'Dismiss WordPress migration scorecard']]);
    await page.evaluate(`window.__edit(${json(run(state, { type: 'wordpressMigration.manage', action: 'dismiss' }))}, 2)`);
    expect(await card().count()).toBe(0);
    await expect.poll(() => page.locator('.health-summary:focus').count()).toBe(1);
    expect(await page.locator('#site-redirects-test').count()).toBe(1);
    expect(await page.locator('.so-redirects-actions').textContent()).not.toContain('WordPress migration');
    await page.locator('.health-receipt').getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => page.evaluate('window.__undone')).toEqual([['e1', 'w1']]);
    await page.evaluate(`window.__edit(${json(state)}, 3)`);
    await expect.poll(() => card().count()).toBe(1);
    await expect.poll(() => page.locator('.health-receipt').textContent()).toContain('The WordPress migration scorecard is back.');
  });

  it('is read and not dismissed in a read-only project, and never there without a WordPress import', async () => {
    await open(state, { readOnly: { reason: 'Open elsewhere.' } });
    await link().click();
    expect(await card().getByRole('radio').count()).toBe(3);
    expect(
      await card()
        .getByRole('button', { name: /Dismiss/ })
        .count()
    ).toBe(0);
    await page.context().close();
    await open(plain);
    expect(await link().count()).toBe(0);
    await page.evaluate('window.__health()');
    await page.locator('.health-summary').waitFor();
    expect(await card().count()).toBe(0);
  });

  it('is not there for a live session’s guest', async () => {
    await open();
    expect(await link().count()).toBe(1);
    await page.evaluate('window.__guest()');
    expect(await link().count()).toBe(0);
    await page.evaluate('window.__health()');
    await page.locator('.health-summary').waitFor();
    expect(await card().count()).toBe(0);
  });
});
