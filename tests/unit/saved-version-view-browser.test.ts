/**
 * Looking at a saved version's pages before restoring it (#4062), in History's Saved versions: from a version's row or
 * its review, a page of the version as it was saved, in a live frame of the preview server, with a choice of its pages,
 * a note that these are its pages as saved, not as they are now, and the way on to Restore or back to the list. Each page shown is let go
 * of once it no longer is, and nothing is prepared while the tab is put away or because the project moved on. The real
 * panel, store and styles in a real browser; the main process and the preview server are stand-ins.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { listThemes } from '@catalogue/index';
// The panels are bundled from a string below, which Vitest's import graph can't see: these let a change pick this test.
import '../../src/renderer/src/panels/SavedVersions.tsx?raw';
import '../../src/renderer/src/panels/SavedVersionView.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://saved-version-view.test';
const DEV = 'http://preview.saved-version-view.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  `import ${renderer('panels/Dialogs.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SavedVersionsPanel } from ${renderer('panels/SavedVersions')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  "const snapshot = (revision) => ({ workspaceKey: 'w1', revision, state: window.__project, conflicts: [], diagnostics: [], versions: window.__versions });",
  `flushSync(() => useStore.setState({ screen: 'editor', snapshot: snapshot(1), runtime: { state: 'ready', url: ${JSON.stringify(DEV)} }, viewport: 1280 }));`,
  "const root = createRoot(document.getElementById('root'));",
  "window.show = (active) => flushSync(() => root.render(h('div', { style: { width: 1000, height: 760, display: 'flex', flexDirection: 'column' } }, h(SavedVersionsPanel, { active, foot: document.getElementById('foot'), onBusy: () => {} }))));",
  'window.store = useStore;',
  'window.bump = (revision) => flushSync(() => useStore.setState({ snapshot: snapshot(revision) }));',
  'window.show(true);'
].join('\n');

/** The main process: saved versions' pages prepared under keys of their own, every call recorded. */
const BRIDGE = `
  window.calls = [];
  window.answer = null;
  const pages = [{ id: 'p_home', title: 'Home', route: '/' }, { id: 'p_about', title: 'About', route: '/about/' }];
  let made = 0;
  const project = {
    prepareSavedVersionPage: async (id, pageId, key) => {
      window.calls.push(['prepare', id, pageId, key]);
      if (window.hold) await new Promise((r) => (window.release = r));
      if (window.answer) return window.answer;
      const k = 'k' + String(++made).padStart(23, '0');
      return { ok: true, key: k, path: '/__siteorigin/component/' + k + '/', pageId: pageId ?? 'p_home', pages: window.pages ?? pages };
    },
    releaseComponentPreview: async (key) => void window.calls.push(['release', key]),
    // A review the test sets (window.review) is answered; otherwise it is still being worked out.
    reviewVersion: async (id) => {
      window.calls.push(['review', id]);
      if (window.holdReview) await new Promise((r) => (window.releaseReview = r));
      if (window.reviewFails) return { ok: false, message: window.reviewFails };
      return window.review ? { ok: true, review: window.review } : new Promise(() => {});
    }
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) =>
      key === 'then' || typeof key === 'symbol'
        ? undefined
        : path === 'project' && key in project
          ? project[key]
          : any(path ? path + '.' + key : key),
    apply: () => (path === 'on' ? () => {} : Promise.resolve(undefined))
  });
  window.builder = any('');
`;

/** A prepared page on the preview server: it says it is ready as the bridge does, and shows the mode it is put in. */
const FRAME = `<!doctype html><meta charset="utf-8"><style>nav button { display: none } @media (max-width: 767px) { nav a { display: none } nav button { display: inline } }</style>
<body><nav><a href="#">About</a><button>Menu</button></nav><h1>Saved page</h1><script>
  addEventListener('message', (e) => { if (e.data && e.data.type === 'mode') document.body.dataset.mode = e.data.payload.mode; });
  parent.postMessage({ protocolVersion: 1, sessionId: window.name, type: 'ready', navigationId: 'doc.0', revision: 0,
    payload: { path: location.pathname, preview: { key: location.pathname.split('/')[3], mounted: true } } }, '*');
</script></body>`;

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
        name: 'saved-version-view',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('The panel did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

describe.skipIf(!browserInstalled)('looking at a saved version’s pages (#4062)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const state = createStarterState('blank', 'Saved views', false);
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
  const versions = {
    list: [
      { id: 'v1', name: 'Before launch', time: '2026-11-20T09:00:00.000Z', auto: false, pages: 2, bytes: 1000, missing: [] },
      { id: 'v2', name: 'Starting version', time: '2026-11-18T09:00:00.000Z', auto: true, pages: 1, bytes: 900, missing: [] }
    ]
  };

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  async function open() {
    const context = await browser.newContext({ viewport: { width: 1100, height: 900 }, reducedMotion: 'reduce' });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${DEV}/**`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: FRAME }));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><div id="foot"></div><script>${BRIDGE}window.__project = ${json(state)}; window.__versions = ${json(versions)}; window.__packs = ${json(listThemes())};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('.versions-list li').first().waitFor();
  }

  const calls = () => page.evaluate<unknown[][]>('window.calls');
  /** Runs `script` in the editor's page: the fakes' switches (window.answer, hold, release, show, bump). */
  const run = (script: string) => page.evaluate(script);
  const view = () => page.getByTestId('version-view');
  const frame = () => view().locator('.version-view-frame');
  /** How wide the saved page itself is laid out. */
  const innerWidth = () => page.frameLocator('.version-view-frame iframe').locator('body').evaluate('innerWidth');
  const foot = () => page.locator('#foot');
  const key = (n: number) => `k${String(n).padStart(23, '0')}`;
  const focused = () => page.evaluate<string | null>('document.activeElement?.textContent ?? null');
  /** The row and control that has focus in the list: `{version}:{action}`. */
  const focusedRow = () =>
    page.evaluate<string | null>(
      "(() => { const el = document.activeElement; const li = el?.closest('li[data-version]'); return li ? li.dataset.version + ':' + el.dataset.rowAction : null; })()"
    );

  it('shows a version’s Home as it was saved from its row, says it isn’t the site now, and changes nothing', async () => {
    await open();
    await page.getByRole('button', { name: 'View “Before launch” as it was saved' }).click();
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    // Its heading takes focus, so what is shown is read out; the note says it is not the site as it is now.
    await expect.poll(focused).toBe('Before launch');
    await expect(view().textContent()).resolves.toContain(
      'These are this version’s pages as it saved them, not as they are now. Looking at them changes nothing, and their links and forms do nothing here: choose another page from the list.'
    );
    expect(await view().getByRole('heading', { name: 'Before launch' }).getAttribute('aria-describedby')).toBe(
      'version-view-when version-view-note'
    );
    expect(await calls()).toEqual([['prepare', 'v1', null, 'w1']]);
    const iframe = frame().locator('iframe');
    expect(await iframe.getAttribute('src')).toBe(`${DEV}/__siteorigin/component/${key(1)}/`);
    expect(await iframe.getAttribute('title')).toBe('“Home” as saved in “Before launch”, 1280 px wide');
    expect(await iframe.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin');
    // Shown as visitors see it, at the canvas's width scaled to fit.
    const inside = page.frameLocator('.version-view-frame iframe');
    await expect.poll(() => inside.locator('body').getAttribute('data-mode')).toBe('preview');
    expect(await iframe.getAttribute('style')).toMatch(/width: 1280px;.*transform: scale\(0\.\d+\)/);
    // Its pages to choose from, Home first.
    const pick = view().getByRole('combobox', { name: 'Page' });
    expect(await pick.inputValue()).toBe('p_home');
    expect(await pick.locator('option').allTextContents()).toEqual(['Home (/)', 'About (/about/)']);
    // Edits made meanwhile change nothing of a saved version: nothing is prepared again.
    await run('window.bump(7)');
    await page.waitForTimeout(200);
    expect(await calls()).toEqual([['prepare', 'v1', null, 'w1']]);
    // The way on: to the list, or to Restore (its review).
    expect((await foot().getByRole('button').allTextContents()).map((t) => t.trim())).toEqual(['All saved versions', 'Restore…']);
  });

  it('shows another of its pages, letting go of the one shown before', async () => {
    await open();
    await page.getByRole('button', { name: 'View “Before launch” as it was saved' }).click();
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    await run('window.hold = true');
    await view().getByRole('combobox', { name: 'Page' }).selectOption('p_about');
    // While About is prepared, Home is gone, its frame first and then its files: nothing of it can come back under About.
    expect(await frame().getAttribute('data-state')).toBe('loading');
    expect(await frame().locator('iframe').count()).toBe(0);
    await expect(view().locator('.version-view-state').textContent()).resolves.toContain('Preparing the page as it was saved…');
    await expect.poll(calls).toEqual([
      ['prepare', 'v1', null, 'w1'],
      ['release', key(1)],
      ['prepare', 'v1', 'p_about', 'w1']
    ]);
    await run('window.release()');
    await expect.poll(() => frame().locator('iframe').getAttribute('src')).toBe(`${DEV}/__siteorigin/component/${key(2)}/`);
    expect((await calls()).length).toBe(3);
    expect(await frame().locator('iframe').getAttribute('title')).toBe('“About” as saved in “Before launch”, 1280 px wide');
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
  });

  it('lays the same page out at another screen size, preparing nothing again and leaving the canvas as it was (#6986)', async () => {
    await open();
    const editor = () =>
      page.evaluate(
        '(({ viewport, selection, styleScope, pageId, snapshot }) => ({ viewport, selection, styleScope, pageId, revision: snapshot.revision }))(window.store.getState())'
      );
    // A selection made and one size styled alone, as the editor may be left.
    const left = { pageId: 'p_kept', selection: { owner: { kind: 'page', pageId: 'p_kept' }, instancePath: [], nodeId: 'n_kept' } };
    await run(`window.store.setState(${JSON.stringify(left)}); window.store.setState({ styleScope: 'desktop' })`);
    const before = await editor();
    expect(before).toMatchObject({ ...left, viewport: 1280, styleScope: 'desktop' });
    await page.clock.install();
    await page.getByRole('button', { name: 'View “Before launch” as it was saved' }).click();
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    await view().getByRole('combobox', { name: 'Page' }).selectOption('p_about');
    await expect.poll(async () => (await calls()).length).toBe(3);
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    const asked = await calls();
    const sizes = view().getByRole('radiogroup', { name: 'Page width' });
    const chosen = () => sizes.locator('[aria-checked="true"]').getAttribute('aria-label');
    // It starts at the canvas's width.
    expect(await sizes.getByRole('radio').count()).toBe(4);
    expect(await chosen()).toBe('Desktop');
    const inside = page.frameLocator('.version-view-frame iframe');
    expect(await inside.getByRole('button', { name: 'Menu' }).isVisible()).toBe(false);
    await inside.locator('body').evaluate("document.body.dataset.kept = 'yes'");
    const iframe = frame().locator('iframe');
    for (const [name, width] of [
      ['Phone', 390],
      ['Tablet', 834],
      ['Wide desktop', 1920],
      ['Desktop', 1280],
      ['Phone', 390]
    ] as const) {
      await sizes.getByRole('radio', { name, exact: true }).click();
      expect(await chosen()).toBe(name);
      expect(await iframe.getAttribute('title')).toBe(`“About” as saved in “Before launch”, ${width} px wide`);
      expect(await view().locator('.version-view-facts').textContent()).toContain(`${name}, ${width} px wide`);
      // The page itself is that wide, and answers its own breakpoints: its menu takes the links' place on a phone.
      await expect.poll(innerWidth).toBe(width);
      expect(await editor()).toEqual(before);
      expect(await inside.getByRole('button', { name: 'Menu' }).isVisible()).toBe(width === 390);
    }
    // The same page, never loaded again.
    expect(await inside.locator('body').getAttribute('data-kept')).toBe('yes');
    expect(await calls()).toEqual(asked);
    // Nor is it taken for one that never loaded, once the time a page gets to load has passed.
    await page.clock.fastForward(20_000);
    expect(await frame().getAttribute('data-state')).toBe('ready');
    // Another page is shown at the width chosen, as are the pages again after a visit to the review.
    await view().getByRole('combobox', { name: 'Page' }).selectOption('p_home');
    await expect.poll(() => iframe.getAttribute('title')).toBe('“Home” as saved in “Before launch”, 390 px wide');
    await foot().getByRole('button', { name: 'Restore…' }).click();
    await page.getByTestId('version-review').waitFor();
    await foot().getByRole('button', { name: 'View pages' }).click();
    await expect.poll(() => iframe.getAttribute('title')).toBe('“Home” as saved in “Before launch”, 390 px wide');
    expect(await editor()).toEqual(before);
    // Looking at a version again, from the list, starts at the canvas's width again.
    await foot().getByRole('button', { name: 'All saved versions' }).click();
    await page.getByRole('button', { name: 'View “Before launch” as it was saved' }).click();
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    expect(await chosen()).toBe('Desktop');
  });

  it('goes back to a canvas width no size names, and takes a size chosen while its page is prepared (#6986)', async () => {
    await open();
    await run('window.store.setState({ viewport: 1100 }); window.hold = true');
    await page.getByRole('button', { name: 'View “Before launch” as it was saved' }).click();
    const sizes = view().getByRole('radiogroup', { name: 'Page width' });
    const canvas = sizes.getByRole('radio', { name: 'Canvas width' });
    expect(await canvas.getAttribute('aria-checked')).toBe('true');
    expect(await view().locator('.version-view-facts').textContent()).toContain('1100 px wide');
    await sizes.getByRole('radio', { name: 'Phone' }).click();
    await sizes.getByRole('radio', { name: 'Wide desktop' }).click();
    await run('window.hold = false; window.release()');
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    expect(await innerWidth()).toBe(1920);
    await sizes.getByRole('radio', { name: 'Phone' }).click();
    await expect.poll(innerWidth).toBe(390);
    await canvas.click();
    await expect.poll(innerWidth).toBe(1100);
    expect(await calls()).toEqual([['prepare', 'v1', null, 'w1']]);
    expect(await page.evaluate('window.store.getState().viewport')).toBe(1100);
  });

  it('keeps the dialog as the canvas sizes it at every size, and the size chosen through a review that is kept (#6986)', async () => {
    await open();
    await run('window.store.setState({ viewport: 390 })');
    await reviewWithPost();
    await viewPost().click();
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    const sizes = view().getByRole('radiogroup', { name: 'Page width' });
    for (const name of ['Wide desktop', 'Phone', 'Tablet']) {
      await sizes.getByRole('radio', { name, exact: true }).click();
      expect(await view().getAttribute('data-span')).toBe('narrow');
    }
    await foot().getByRole('button', { name: 'Back to review' }).click();
    await foot().getByRole('button', { name: 'View pages' }).click();
    await expect
      .poll(() => frame().locator('iframe').getAttribute('title'))
      .toBe('“Start with the chair” as saved in “Before launch”, 834 px wide');
  });

  it('leads on to Restore’s review, back to the pages from there, and back to the list, letting go of each page', async () => {
    await open();
    await page.getByRole('button', { name: 'View “Before launch” as it was saved' }).click();
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    await foot().getByRole('button', { name: 'Restore…' }).click();
    await page.getByTestId('version-review').waitFor();
    expect(await view().count()).toBe(0);
    // The page shown is let go of as the review opens (in either order with the review's own call).
    const reviewed = async () => [
      (await calls())[0],
      ...(await calls())
        .slice(1, 3)
        .map((c) => JSON.stringify(c))
        .sort(),
      ...(await calls()).slice(3)
    ];
    await expect
      .poll(reviewed)
      .toEqual([['prepare', 'v1', null, 'w1'], JSON.stringify(['release', key(1)]), JSON.stringify(['review', 'v1'])]);
    // From the review, its pages again; and from them, the list, with focus on the View that opened them.
    await foot().getByRole('button', { name: 'View pages' }).click();
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    await expect.poll(focused).toBe('Before launch');
    await foot().getByRole('button', { name: 'All saved versions' }).click();
    await page.locator('.versions-list').waitFor();
    await expect.poll(focusedRow).toBe('v1:view');
    await expect
      .poll(reviewed)
      .toEqual([
        ['prepare', 'v1', null, 'w1'],
        JSON.stringify(['release', key(1)]),
        JSON.stringify(['review', 'v1']),
        ['prepare', 'v1', null, 'w1'],
        ['release', key(2)]
      ]);
  });

  const CHAIR = 'entry:journal/en_chair';
  const none = { back: [], gone: [], changed: [] };
  const row = (n: number) => ({
    kind: 'page',
    path: `siteorigin/pages/p_${n}.json`,
    title: `Page ${n}`,
    detail: `/page-${n}/`,
    status: 'changed',
    current: 'a'.repeat(64),
    design: true
  });
  const review = {
    revision: 1,
    pages: { ...none, changed: Array.from({ length: 12 }, (_, i) => `Page ${i}`) },
    entries: { ...none, changed: ['Start with the chair'] },
    collections: none,
    sources: none,
    site: false,
    styles: false,
    components: 0,
    library: false,
    tasks: false,
    authors: false,
    other: false,
    documents: true,
    files: [],
    replaced: [],
    left: [],
    others: [],
    missing: [],
    unchanged: false,
    items: [],
    restorable: [
      // A page the version's view has no page for offers no View.
      ...Array.from({ length: 12 }, (_, i) => row(i)),
      {
        kind: 'entry',
        path: 'siteorigin/collections/journal/entries/en_chair.json',
        title: 'Start with the chair',
        titleNow: 'Start with the sofa',
        detail: 'Journal',
        status: 'changed',
        current: 'c'.repeat(64),
        design: false,
        view: CHAIR
      }
    ]
  };
  const listed = [
    { id: 'p_home', title: 'Home', route: '/' },
    { id: 'p_about', title: 'About', route: '/about/' },
    { id: CHAIR, title: 'Start with the chair', route: '/journal/start-with-the-chair/', collection: { id: 'journal', name: 'Journal' } },
    { id: 'entry:journal/en_light', title: 'Light first', route: '/journal/light-first/', collection: { id: 'journal', name: 'Journal' } },
    { id: 'entry:notes/en_note', title: 'A short note', route: '/notes/a-short-note/', collection: { id: 'notes', name: 'Field notes' } }
  ];
  /** A review of v1 with a post among its rows (#5897), opened from v1's row. */
  async function reviewWithPost() {
    await run(`window.review = ${JSON.stringify(review)}; window.pages = ${JSON.stringify(listed)};`);
    await page.locator('li[data-version="v1"] [data-row-action="restore"]').click();
  }
  const viewPost = () => page.getByTestId('version-items').getByRole('button', { name: 'View entry “Start with the chair” as saved' });
  const scrollTop = () => page.evaluate<number>('document.querySelector(\'[data-testid="version-review"]\').scrollTop');

  it('shows an entry from its review row as saved, and goes back to that same review with nothing worked out again (#5897)', async () => {
    await open();
    await reviewWithPost();
    const items = page.getByTestId('version-items');
    await items.locator('li').first().waitFor();
    expect(await items.getByTestId('view-item').count()).toBe(1);
    // Scrolled down to the entry, as the author would be.
    const scroller = page.getByTestId('version-review');
    const viewEntry = items.getByRole('button', { name: 'View entry “Start with the chair” as saved' });
    await viewEntry.scrollIntoViewIfNeeded();
    const top = await scrollTop();
    expect(top).toBeGreaterThan(0);
    await viewEntry.click();
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    await expect.poll(focused).toBe('Before launch');
    expect(await calls()).toEqual([
      ['review', 'v1'],
      ['prepare', 'v1', CHAIR, 'w1']
    ]);
    expect(await frame().locator('iframe').getAttribute('title')).toBe('“Start with the chair” as saved in “Before launch”, 1280 px wide');
    // The entry is chosen among the version's pages, its collection's entries under its name.
    const pick = view().getByRole('combobox', { name: 'Page' });
    expect(await pick.inputValue()).toBe(CHAIR);
    // Each named as the version names its collection.
    expect([
      await pick.locator('optgroup').nth(0).getAttribute('label'),
      await pick.locator('optgroup').nth(1).getAttribute('label')
    ]).toEqual(['Journal', 'Field notes']);
    expect(await pick.locator('optgroup').count()).toBe(2);
    expect(await pick.locator('optgroup').first().locator('option').allTextContents()).toEqual([
      'Start with the chair (/journal/start-with-the-chair/)',
      'Light first (/journal/light-first/)'
    ]);
    expect(await pick.locator('optgroup').nth(1).locator('option').allTextContents()).toEqual(['A short note (/notes/a-short-note/)']);
    expect(await pick.locator(':scope > option').allTextContents()).toEqual(['Home (/)', 'About (/about/)']);
    // The review is kept, out of sight, to go back to.
    expect(await scroller.isHidden()).toBe(true);
    expect((await foot().getByRole('button').allTextContents()).map((t) => t.trim())).toEqual(['All saved versions', 'Back to review']);
    await foot().getByRole('button', { name: 'Back to review' }).click();
    await scroller.waitFor();
    expect(await view().count()).toBe(0);
    // The same review, scrolled where it was, with focus back on the View that opened the entry: nothing asked again.
    await expect
      .poll(() => page.evaluate<string | null>("document.activeElement?.getAttribute('aria-label') ?? null"))
      .toBe('View entry “Start with the chair” as saved');
    expect(await scrollTop()).toBe(top);
    await expect.poll(calls).toEqual([
      ['review', 'v1'],
      ['prepare', 'v1', CHAIR, 'w1'],
      ['release', key(1)]
    ]);
    // Its pages again from the review open on the entry last looked at.
    await foot().getByRole('button', { name: 'View pages' }).click();
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    expect((await calls()).at(-1)).toEqual(['prepare', 'v1', CHAIR, 'w1']);
    await foot().getByRole('button', { name: 'Back to review' }).click();
    await expect.poll(async () => (await focused())?.trim()).toBe('View pages');
  });

  it('keeps the pages opened from a review that then can’t be worked out, saying why, and leads on to Restore again (#5897)', async () => {
    await open();
    await run('window.holdReview = true; window.reviewFails = "That saved version could not be read."');
    await page.locator('li[data-version="v1"] [data-row-action="restore"]').click();
    await page.getByTestId('version-review').waitFor();
    await foot().getByRole('button', { name: 'View pages' }).click();
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    await run('window.holdReview = false; window.releaseReview()');
    await expect.poll(() => view().textContent()).toContain('That saved version could not be read.');
    // Still the version's pages, not the list: only the review behind them has gone.
    expect(await view().count()).toBe(1);
    expect(await page.getByTestId('version-review').count()).toBe(0);
    expect(await page.locator('.versions-list').count()).toBe(0);
    expect((await foot().getByRole('button').allTextContents()).map((t) => t.trim())).toEqual(['All saved versions', 'Restore…']);
    // Which asks for the review again.
    await run('window.reviewFails = null');
    await foot().getByRole('button', { name: 'Restore…' }).click();
    await expect.poll(async () => (await calls()).filter((c) => c[0] === 'review').length).toBe(2);
  });

  it('goes back to a review worked out again meanwhile where it was left, once it is (#5897)', async () => {
    await open();
    await reviewWithPost();
    await viewPost().waitFor();
    await viewPost().scrollIntoViewIfNeeded();
    const top = await scrollTop();
    expect(top).toBeGreaterThan(0);
    await viewPost().click();
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    // Another of the version's entries, chosen from its collection's group in the list.
    await view().getByRole('combobox', { name: 'Page' }).selectOption('entry:notes/en_note');
    await expect.poll(async () => (await calls()).at(-1)).toEqual(['prepare', 'v1', 'entry:notes/en_note', 'w1']);
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    // The site moves on while the pages are shown: the review behind them is worked out again, and takes its time.
    await run('window.holdReview = true; window.review = { ...window.review, revision: 2 }; window.bump(2)');
    await expect.poll(async () => (await calls()).filter((c) => c[0] === 'review').length).toBe(2);
    await foot().getByRole('button', { name: 'Back to review' }).click();
    await page.getByTestId('version-review').locator('.version-loading').waitFor();
    await run('window.holdReview = false; window.releaseReview()');
    await expect
      .poll(() => page.evaluate<string | null>("document.activeElement?.getAttribute('aria-label') ?? null"))
      .toBe('View entry “Start with the chair” as saved');
    expect(await scrollTop()).toBe(top);
  });

  it('says why a page can’t be shown, keeps the version’s other pages to choose from, and tries again', async () => {
    await open();
    await run(
      "window.answer = { ok: false, message: '“Starting version” can’t be shown: it is damaged.', pages: [{ id: 'p_home', title: 'Home', route: '/' }, { id: 'p_about', title: 'About', route: '/about/' }], pageId: 'p_home' }"
    );
    await page.getByRole('button', { name: 'View “Starting version” as it was saved' }).click();
    await expect(view().getByRole('alert').textContent()).resolves.toContain('“Starting version” can’t be shown: it is damaged.');
    expect(await frame().getAttribute('data-state')).toBe('problem');
    expect(await frame().locator('iframe').count()).toBe(0);
    expect(await calls()).toEqual([['prepare', 'v2', null, 'w1']]);
    // Its pages are offered all the same.
    const pick = view().getByRole('combobox', { name: 'Page' });
    expect(await pick.isEnabled()).toBe(true);
    expect(await pick.inputValue()).toBe('p_home');
    // Asked again, the same page is prepared afresh, and shown once it can be.
    await run('window.answer = null');
    await view().getByRole('button', { name: 'Try again' }).click();
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    expect(await calls()).toEqual([
      ['prepare', 'v2', null, 'w1'],
      ['prepare', 'v2', null, 'w1']
    ]);
    expect(await view().getByRole('alert').count()).toBe(0);
  });

  it('shows the page with a note when a part of it couldn’t be shown, and nothing when the page couldn’t', async () => {
    await open();
    const frameSaying = (preview: string) =>
      page.route(`${DEV}/**`, (route) =>
        route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: FRAME.replace("{ key: location.pathname.split('/')[3], mounted: true }", preview)
        })
      );
    await frameSaying("{ key: location.pathname.split('/')[3], mounted: false, noted: true, error: 'Invalid URL' }");
    await page.getByRole('button', { name: 'View “Before launch” as it was saved' }).click();
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    await expect(view().locator('.version-view-partial').textContent()).resolves.toContain(
      'Part of this page couldn’t be shown as it was saved, and is left out: Invalid URL'
    );
    // A page that never got on the frame is said, and not shown.
    await frameSaying("{ key: location.pathname.split('/')[3], mounted: false, error: 'Boom' }");
    await view().getByRole('combobox', { name: 'Page' }).selectOption('p_about');
    await expect(view().getByRole('alert').textContent()).resolves.toContain('The page could not be shown: Boom');
    expect(await frame().locator('.version-view-sheet').getAttribute('style')).toContain('visibility: hidden');
    expect(await view().locator('.version-view-partial').count()).toBe(0);
  });

  it('shows nothing a frame says is ready for another preview than the page prepared for it', async () => {
    await open();
    await page.route(`${DEV}/**`, (route) =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: FRAME.replace("key: location.pathname.split('/')[3]", "key: 'k" + '9'.repeat(23) + "'")
      })
    );
    await page.getByRole('button', { name: 'View “Before launch” as it was saved' }).click();
    await frame().locator('iframe').waitFor({ state: 'attached' });
    await page.waitForTimeout(400);
    expect(await frame().getAttribute('data-state')).toBe('loading');
    expect(await frame().locator('.version-view-sheet').getAttribute('style')).toContain('visibility: hidden');
  });

  it('prepares nothing while its tab is put away, and shows the page again when it is back', async () => {
    await open();
    await page.getByRole('button', { name: 'View “Before launch” as it was saved' }).click();
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    await run('window.show(false)');
    await expect.poll(calls).toEqual([
      ['prepare', 'v1', null, 'w1'],
      ['release', key(1)]
    ]);
    expect(await frame().locator('iframe').count()).toBe(0);
    await run('window.show(true)');
    await frame().and(page.locator('[data-state="ready"]')).waitFor();
    expect((await calls()).at(-1)).toEqual(['prepare', 'v1', null, 'w1']);
  });

  it('lets go of a page prepared after its tab was put away, and shows nothing of it', async () => {
    await open();
    await run('window.hold = true');
    await page.getByRole('button', { name: 'View “Before launch” as it was saved' }).click();
    await expect.poll(calls).toEqual([['prepare', 'v1', null, 'w1']]);
    await run('window.show(false)');
    await run('window.release()');
    await expect.poll(calls).toEqual([
      ['prepare', 'v1', null, 'w1'],
      ['release', key(1)]
    ]);
    expect(await frame().locator('iframe').count()).toBe(0);
  });
});
