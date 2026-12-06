/**
 * Visitor browsing in a collection's Index settings, in a real browser (#3057): a click made while an earlier one is
 * still being saved shows at once and is saved after it, with every other click made meanwhile, never dropped. A
 * refusal, or the setting changing elsewhere meanwhile, stops the rest and says so rather than overwrite anything.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

const SITE = 'http://collection-browsing.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { CollectionBrowsing } from ${renderer('panels/CollectionBrowsing')};`,
  `import { useStore } from ${renderer('store')};`,
  "const snapshot = (state) => ({ state, dir: '/sites/one', revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] });",
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', snapshot: snapshot(window.__project) }));",
  // The Index settings' panel, and a list's beside it: both set the one collection's browsing.
  "function Panel(props) { const settings = useStore((s) => s.snapshot.state.collections.posts.settings); return h(CollectionBrowsing, { collectionId: 'posts', name: 'Posts', settings, note: 'On every page of its index.', legend: props.legend }); }",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h(Panel, { legend: 'Visitor browsing' }), h(Panel, { legend: 'List browsing' }))));",
  'window.store = useStore;'
].join('\n');

/**
 * The preload bridge: every call answers nothing, but a change to the project is shown and answered as saved, at once
 * or, while `window.hold` is set, only when the test calls `window.release()` (with a refusal, when given one). While
 * `window.lag` is set, a save is answered without the project showing it, until the test calls `window.deliver()`.
 */
const BRIDGE = `
  window.calls = [];
  window.held = [];
  window.lagged = [];
  const show = (collectionId, browse) => {
    const revision = window.store.getState().snapshot.revision + 1;
    window.store.setState((s) => {
      const c = s.snapshot.state.collections[collectionId];
      const settings = { ...c.settings };
      if (browse) settings.browse = browse;
      else delete settings.browse;
      return { snapshot: { ...s.snapshot, revision, state: { ...s.snapshot.state, collections: { ...s.snapshot.state.collections, [collectionId]: { ...c, settings } } } } };
    });
    return revision;
  };
  window.show = show;
  window.deliver = () => window.lagged.splice(0).forEach((f) => f());
  window.release = (refusal) => {
    const next = window.held.shift();
    next(refusal);
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path !== 'project.apply') return any('');
      window.calls.push({ operations: args[0].operations, expectedRevision: args[0].expectedRevision, label: args[1].label });
      const { collectionId, browse } = args[0].operations[0];
      const answer = (refusal) => {
        if (refusal) return { ok: false, error: refusal };
        if (!window.lag) return { ok: true, revision: show(collectionId, browse), results: [] };
        window.lagged.push(() => show(collectionId, browse));
        return { ok: true, revision: window.store.getState().snapshot.revision + window.lagged.length, results: [] };
      };
      if (!window.hold) return Promise.resolve(answer());
      return new Promise((resolve) => window.held.push((refusal) => resolve(answer(refusal))));
    }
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
        name: 'collection-browsing',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : id.endsWith('.css') ? '\0empty' : null),
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('Visitor browsing did not bundle');
  return chunk.code;
}

const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
const blog: ProjectState = applyOperations(createStarterState('business', 'Harbour Lane Studio', false), [
  { type: 'collection.create', collectionId: 'posts' } as EditOperation
]).state;

interface Call {
  operations: EditOperation[];
  expectedRevision?: number;
  label: string;
}
const calls = (page: Page) => page.evaluate<Call[]>('window.calls');
/** The browsing each save set, checked to be the one change it should be. */
const browses = async (page: Page) =>
  (await calls(page)).map((c) => {
    expect(c.operations).toHaveLength(1);
    const { type, collectionId, browse, ...rest } = c.operations[0] as { type: string; collectionId: string; browse?: unknown };
    expect({ type, collectionId, rest }).toEqual({ type: 'collection.update', collectionId: 'posts', rest: {} });
    return browse;
  });
const saved = (page: Page) => page.evaluate('window.store.getState().snapshot.state.collections.posts.settings.browse ?? null');
const errors = (page: Page) =>
  page.evaluate<string[]>("window.store.getState().toasts.filter((t) => t.kind === 'error').map((t) => t.text)");

describe.skipIf(!existsSync(chromium.executablePath()))(
  'Visitor browsing while a change is being saved (#3057)',
  { timeout: 60_000 },
  () => {
    let browser: Browser;
    let script: string;

    beforeAll(async () => {
      [script] = await Promise.all([bundle(), chromium.launch({ headless: true }).then((b) => (browser = b))]);
    }, 180_000);
    afterAll(async () => {
      await browser?.close();
    }, 60_000);

    async function withPanel(run: (page: Page) => Promise<void>) {
      const context = await browser.newContext({ viewport: { width: 900, height: 800 } });
      const page = await context.newPage();
      const pageErrors: string[] = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));
      await page.route(`${SITE}/**`, (route) =>
        new URL(route.request().url()).pathname === '/app.js'
          ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
          : route.fulfill({
              contentType: 'text/html; charset=utf-8',
              body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(blog)};</script><script src="/app.js"></script>`
            })
      );
      try {
        await page.goto(`${SITE}/`);
        await page.getByRole('group', { name: 'Visitor browsing', exact: true }).waitFor();
        await run(page);
        expect(pageErrors).toEqual([]);
      } finally {
        await context.close();
      }
    }

    const panel = (page: Page, legend = 'Visitor browsing') => page.getByRole('group', { name: legend, exact: true });
    const search = (page: Page, legend?: string) => panel(page, legend).getByRole('switch', { name: 'Search' });
    const filter = (page: Page) =>
      panel(page)
        .getByRole('group', { name: 'Filters' })
        .getByRole('checkbox', { name: /Categories/ });
    const sort = (page: Page, name: string, legend?: string) =>
      panel(page, legend).getByRole('group', { name: 'Sorting' }).getByRole('checkbox', { name });

    it('saves every click made while the first is on its way, after it and together', () =>
      withPanel(async (page) => {
        const filterKey = 'terms.categories';
        await page.evaluate('window.hold = true');
        await filter(page).check();
        await sort(page, 'Title').check();
        await sort(page, 'Publication date').check();
        await search(page).click();
        // Each shows at once, and only the first has been sent.
        expect(await filter(page).isChecked()).toBe(true);
        expect(await sort(page, 'Title').isChecked()).toBe(true);
        expect(await sort(page, 'Publication date').isChecked()).toBe(true);
        expect(await search(page).getAttribute('aria-checked')).toBe('true');
        expect(await browses(page)).toEqual([{ filters: [filterKey] }]);

        await page.evaluate('window.hold = false; window.release()');
        // The rest go together, held to the revision the first made.
        const all = { search: true, filters: [filterKey], sort: ['title', 'publishedAt'] };
        await expect.poll(() => browses(page)).toEqual([{ filters: [filterKey] }, all]);
        const [first, second] = await calls(page);
        expect(first.expectedRevision).toBeUndefined();
        expect(second.expectedRevision).toBe(2);
        expect(second.label).toBe('Change visitor browsing for Posts');
        await expect.poll(() => saved(page)).toEqual(all);
        expect(await sort(page, 'Title').isChecked()).toBe(true);
        expect(await search(page).getAttribute('aria-checked')).toBe('true');
        expect(await errors(page)).toEqual([]);

        // A single click after the burst is its own change, named for itself.
        await sort(page, 'Title').uncheck();
        await expect.poll(async () => (await calls(page)).length).toBe(3);
        expect((await calls(page))[2].label).toBe('Stop letting visitors sort Posts by Title');
        await expect.poll(() => saved(page)).toEqual({ search: true, filters: [filterKey], sort: ['publishedAt'] });
      }));

    it('drops the clicks made on top of a refused change, and says so', () =>
      withPanel(async (page) => {
        await page.evaluate('window.hold = true');
        await sort(page, 'Title').check();
        await sort(page, 'Publication date').check();
        expect(await sort(page, 'Publication date').isChecked()).toBe(true);
        await page.evaluate("window.hold = false; window.release({ code: 'INVALID_ARGUMENT', message: 'Not today.', recoverable: true })");
        await expect.poll(() => sort(page, 'Title').isChecked()).toBe(false);
        expect(await sort(page, 'Publication date').isChecked()).toBe(false);
        expect(await calls(page)).toHaveLength(1);
        expect(await saved(page)).toBeNull();
        const said = await errors(page);
        expect(said).toContain('Not today.');
        expect(said.some((t) => t.includes('were not saved'))).toBe(true);
      }));

    it('never overwrites a change made elsewhere while clicks wait', () =>
      withPanel(async (page) => {
        await page.evaluate('window.hold = true');
        await sort(page, 'Title').check();
        await sort(page, 'Publication date').check();
        // The first lands, and someone else turns Search on before the editor acts on it.
        await page.evaluate("window.hold = false; window.release(); window.show('posts', { search: true, sort: ['title'] })");
        await expect.poll(() => search(page).getAttribute('aria-checked')).toBe('true');
        await expect.poll(() => sort(page, 'Publication date').isChecked()).toBe(false);
        expect(await calls(page)).toHaveLength(1);
        expect(await saved(page)).toEqual({ search: true, sort: ['title'] });
        expect((await errors(page)).some((t) => t.includes('changed meanwhile'))).toBe(true);
      }));

    it('adds a click in another panel of the same collection to the change on its way, never a rival one', () =>
      withPanel(async (page) => {
        await page.evaluate('window.hold = true');
        await sort(page, 'Title').check();
        // The list's panel shows the choice on its way, and its own click waits behind it.
        await expect.poll(() => sort(page, 'Title', 'List browsing').isChecked()).toBe(true);
        await search(page, 'List browsing').click();
        await expect.poll(() => search(page).getAttribute('aria-checked')).toBe('true');
        expect(await calls(page)).toHaveLength(1);
        await page.evaluate('window.hold = false; window.release()');
        await expect.poll(() => browses(page)).toEqual([{ sort: ['title'] }, { search: true, sort: ['title'] }]);
        expect((await calls(page))[1].label).toBe('Let visitors search the Posts index');
        expect((await calls(page))[1].expectedRevision).toBe(2);
        await expect.poll(() => saved(page)).toEqual({ search: true, sort: ['title'] });
      }));

    it('sends the next change only once the project shows the one before it', () =>
      withPanel(async (page) => {
        await page.evaluate('window.hold = true; window.lag = true');
        await sort(page, 'Title').check();
        await sort(page, 'Publication date').check();
        // Answered, but not yet shown: the second waits, and stays shown.
        await page.evaluate('window.hold = false; window.release()');
        await page.waitForTimeout(300);
        expect(await calls(page)).toHaveLength(1);
        expect(await sort(page, 'Publication date').isChecked()).toBe(true);
        await page.evaluate('window.lag = false; window.deliver()');
        await expect.poll(() => browses(page)).toEqual([{ sort: ['title'] }, { sort: ['title', 'publishedAt'] }]);
        expect((await calls(page))[1].expectedRevision).toBe(2);
        await expect.poll(() => saved(page)).toEqual({ sort: ['title', 'publishedAt'] });
      }));

    it('says so when the project never shows a save, and never undoes it with a click made before it shows', () =>
      withPanel(async (page) => {
        await page.evaluate('window.lag = true');
        await sort(page, 'Title').check();
        await sort(page, 'Publication date').check();
        // The wait for the project to show the first runs out: the second is not sent, and the author is told.
        await expect.poll(() => errors(page), { timeout: 6000 }).toEqual([expect.stringContaining('did not show the change before them')]);
        expect(await calls(page)).toHaveLength(1);
        expect(await page.evaluate('window.store.getState().pendingSave')).toBe(0);
        // A click on the panel as it still shows the project waits for the save main answered to show, and is not made on
        // top of a setting it never saw.
        await search(page).click();
        await page.waitForTimeout(300);
        expect(await calls(page)).toHaveLength(1);
        await page.evaluate('window.lag = false; window.deliver()');
        await expect.poll(() => errors(page)).toContainEqual(expect.stringContaining('changed meanwhile'));
        expect(await calls(page)).toHaveLength(1);
        expect(await saved(page)).toEqual({ sort: ['title'] });
        await expect.poll(() => search(page).getAttribute('aria-checked')).toBe('false');
        // Shown now, so the next click is made on it, held to the revision it saw.
        await search(page).click();
        await expect.poll(() => browses(page)).toEqual([{ sort: ['title'] }, { search: true, sort: ['title'] }]);
        expect((await calls(page))[1].expectedRevision).toBeUndefined();
        await expect.poll(() => saved(page)).toEqual({ search: true, sort: ['title'] });
      }));
  }
);
