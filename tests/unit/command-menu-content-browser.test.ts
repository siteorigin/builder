/**
 * The command menu goes to collections and their entries (#2297) by words of a title or collection name in any order,
 * and by slug or address, as it goes to pages. Each search is typed into the real menu, and Enter on its first result
 * is read from the store.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { bundledWorkers, workerUrlBase } from './helpers/bundled-workers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import type { Collection, CollectionDoc, EntryDoc, ProjectState } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://command-menu-content.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { CommandMenu } from ${renderer('panels/CommandMenu')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { projectWorker } from ${renderer('lib/project-worker')};`,
  'window.__worker = projectWorker;',
  `import { setOpenWriter } from ${renderer('lib/post-draft')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', modal: { kind: 'cmdk' }, keptSamples: [], snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } }));",
  'window.__store = () => { const s = useStore.getState(); return { modal: s.modal, post: s.post, postView: s.postView, leftTab: s.leftTab, contentCollection: s.contentCollection }; };',
  "window.__reopen = (post = null) => flushSync(() => useStore.setState({ modal: { kind: 'cmdk' }, mode: 'edit', post, postView: 'write', leftTab: 'pages', contentCollection: null, toasts: [] }));",
  'window.__toasts = () => useStore.getState().toasts.map((t) => t.text);',
  'window.__adding = () => !!useStore.getState().contentAdding;',
  // A writer holding an entry whose fields can, or cannot, be saved.
  'window.__writer = (saves, text = true) => { window.__unregister?.(); window.__unregister = setOpenWriter(async () => text, async () => saves); };',
  // A writer whose save waits to be let go, with Preview chosen or not meanwhile.
  'window.__slowWriter = () => { window.__unregister?.(); const wait = new Promise((r) => (window.__finish = (saved = true) => r(saved))); window.__unregister = setOpenWriter(async () => true, () => wait); };',
  "window.__preview = () => useStore.setState({ mode: 'preview' });",
  // A post previewed on the canvas, with a page tool's list beside it or the Content list.
  "window.__previewing = (post, leftTab) => flushSync(() => useStore.setState({ modal: { kind: 'cmdk' }, mode: 'preview', post, postView: 'preview', leftTab, workspace: leftTab === 'posts' ? 'posts' : null, toasts: [] }));",
  "function Modals() { const kind = useStore((s) => s.modal?.kind); return kind === 'cmdk' ? h(CommandMenu) : null; }",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Modals)));"
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.builder = any('');
`;

async function bundle(): Promise<{ script: string; styles: string; workers: Record<string, string> }> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"', ...workerUrlBase(SITE) },
    plugins: [
      {
        name: 'command-menu-content',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the menu did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles, workers: bundledWorkers(files) };
}

const entry = (id: string, slug: string, title: string, day: number, draft = false): EntryDoc => ({
  schemaVersion: 1,
  id,
  slug,
  title,
  publishedAt: `2026-01-${String(day).padStart(2, '0')}`,
  draft,
  terms: {},
  values: {},
  body: []
});

const collection = (settings: Partial<CollectionDoc> & { id: string; name: string }, entries: EntryDoc[]): Collection => ({
  settings: { schemaVersion: 1, taxonomies: {}, fields: {}, template: { nodes: {}, rootIds: [] }, ...settings },
  entries: Object.fromEntries(entries.map((e) => [e.id, e]))
});

/** An archive of ordinances, a data-only list of people, and enough page words to take every snippet row. */
function withContent(state: ProjectState): ProjectState {
  const home = state.pages[state.site.homePageId];
  const nodes: ProjectState['pages'][string]['nodes'] = {};
  for (let i = 0; i < 6; i++)
    nodes[`n_w${i}`] = {
      id: `n_w${i}`,
      kind: 'text',
      tag: 'p',
      rich: true,
      text: [{ type: 'p', spans: [{ text: `Paragraph ${i} about cycling.` }] }]
    };
  state.pages.pg_words = { ...structuredClone(home), id: 'pg_words', title: 'Words', route: '/words/', nodes, rootIds: Object.keys(nodes) };
  state.site.pageOrder.push('pg_words');
  state.collections = {
    ordinances: collection({ id: 'ordinances', name: 'Council Ordinances', route: '/ordinances/' }, [
      entry('en_cycling', 'ord-2026-42', 'Ordinance 2026-42: Protected Cycling Lanes', 28),
      ...Array.from({ length: 12 }, (_, i) => entry(`en_noise${i}`, `noise-${i}`, `Noise bylaw ${i}`, i + 1, i === 0))
    ]),
    bulk: collection(
      { id: 'bulk', name: 'Bulk', route: '/bulk/' },
      Array.from({ length: 130 }, (_, i) => entry(`en_bulk${i}`, `item-${i}`, `Item ${i}`, 1))
    ),
    kana: collection({ id: 'kana', name: 'Kana', route: '/kana/' }, [
      ...Array.from({ length: 9 }, (_, i) =>
        entry(`en_ka${i}`, ['ははは', 'ばはは', 'はばは', 'ははば', 'ぱはは', 'はぱは', 'ははぱ', 'ばばは', 'ばはば'][i], 'Kana', 2)
      ),
      entry('en_papapa', 'ぱぱぱ', 'Kana', 1)
    ]),
    // A route it keeps from when it had pages claims nothing.
    people: collection({ id: 'people', name: 'People', route: '/people/', pages: { detail: false, archive: false } }, [
      entry('en_ada1', 'ada-lovelace', 'Ada Lovelace', 1),
      { ...entry('en_grace', 'grace-hopper', 'Grace Hopper', 2), title: 7 as unknown as string, excerpt: 'Compilers.' },
      { ...entry('en_later', 'morning-announcement', 'Morning announcement', 3), publishAt: '2999-05-14T13:05:00Z' }
    ])
  };
  return state;
}

type Seen = {
  modal: { kind: string } | null;
  post: { collectionId: string; entryId: string } | null;
  postView: string;
  leftTab: string;
  contentCollection: string | null;
};

describe.skipIf(!browserInstalled)('Command menu collections and entries (#2297)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let page: Page;
  const errors: string[] = [];
  /** The project worker's script held back until the test lets it go, while set. */
  let workerHeld: Promise<void> | null = null;
  const project = JSON.stringify(withContent(createStarterState('blank', 'Test Studio', false))).replace(/</g, '\\u003c');
  const packs = JSON.stringify(listThemes()).replace(/</g, '\\u003c');

  beforeAll(async () => {
    let built: { script: string; styles: string; workers: Record<string, string> };
    [built] = await Promise.all([bundle(), chromium.launch({ headless: true }).then((b) => (browser = b))]);
    page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })).newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (Object.hasOwn(built.workers, path))
        return Promise.resolve(workerHeld).then(() =>
          route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.workers[path] })
        );
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project}; window.__packs = ${packs};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  const box = () => page.getByRole('combobox', { name: 'Search pages, sections, content and commands' });
  const options = () => page.locator('[role="option"]');
  const first = () => page.locator('[role="option"][aria-selected="true"]');
  const rows = () => page.getByRole('group', { name: 'Collections and entries' }).locator('[role="option"]');
  const settle = () => page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 50))))');

  async function type(query: string, post: { collectionId: string; entryId: string } | null = null) {
    await page.evaluate(`window.__reopen(${JSON.stringify(post)})`);
    await box().fill(query);
  }
  async function enter(): Promise<Seen> {
    await page.keyboard.press('Enter');
    await settle();
    return (await page.evaluate('window.__store()')) as Seen;
  }
  const cycling = { collectionId: 'ordinances', entryId: 'en_cycling' };

  it.each(['ordinance 42', 'lanes ordinance', 'ord-2026-42', '/ordinances/ord-2026-42/', '/ordinances/ord-2026-42'])(
    '"%s" opens the entry in the writer',
    async (query) => {
      await type(query);
      await expect.poll(() => first().textContent()).toContain('Protected Cycling Lanes');
      // Its collection and address tell it apart.
      expect(await first().textContent()).toContain('Council Ordinances (/ordinances/ord-2026-42/)');
      const seen = await enter();
      expect(seen.modal).toBeNull();
      expect(seen.post).toEqual(cycling);
      expect(seen.leftTab).toBe('posts');
      expect(seen.postView).toBe('write');
      expect(errors).toEqual([]);
    }
  );

  it('opens an entry whose slug is typed and entered before the site’s content was searched for it (#4298)', async () => {
    // A project worker slow to start: the Enter comes before the search's answer, and waits for it rather than running
    // whatever the menu listed without it.
    let release = () => undefined as void;
    workerHeld = new Promise<void>((r) => (release = r));
    try {
      await page.evaluate('window.__worker.stop()');
      await type('ord-2026-42');
      await page.keyboard.press('Enter');
      await settle();
      expect(await page.locator('.cmdk-list').getAttribute('aria-busy')).toBe('true');
      expect((await page.evaluate('window.__store()')) as Seen).toMatchObject({ modal: { kind: 'cmdk' }, post: null });
      release();
      await expect.poll(() => page.evaluate('window.__store()'), { timeout: 15_000 }).toMatchObject({ modal: null, post: cycling });
      expect(errors).toEqual([]);
    } finally {
      release();
      workerHeld = null;
    }
  });

  it('keeps the row chosen with the arrow keys chosen when the site’s content joins the list above it (#4298)', async () => {
    let release = () => undefined as void;
    workerHeld = new Promise<void>((r) => (release = r));
    try {
      await page.evaluate('window.__worker.stop()');
      await type('ord-2026-42');
      await settle();
      expect(await page.locator('.cmdk-list').getAttribute('aria-busy')).toBe('true');
      expect(await options().count()).toBeGreaterThan(0);
      await page.keyboard.press('ArrowDown');
      const chosen = await first().getAttribute('id');
      expect(chosen).toBeTruthy();
      release();
      await page.locator('.cmdk-list[aria-busy="false"]').waitFor({ state: 'attached' });
      // The entry the search names leads the list now, and the highlight stayed on the row chosen.
      await expect.poll(() => options().first().textContent()).toContain('Protected Cycling Lanes');
      expect(await first().getAttribute('id')).toBe(chosen);
      expect(errors).toEqual([]);
    } finally {
      release();
      workerHeld = null;
    }
  });

  it('highlights nothing for Enter while a search is slow to answer, says why, and says what Enter does once it has (#6038)', async () => {
    let release = () => undefined as void;
    workerHeld = new Promise<void>((r) => (release = r));
    const waiting = 'Still searching your pages. Enter waits for the results.';
    try {
      await page.evaluate('window.__worker.stop()');
      // Words no test before has searched for, so the menu holds no answer for them yet.
      await type('lanes ordinance');
      // Past a pause anyone notices, no row looks like the one Enter runs: Enter waits for the answer's first row.
      await expect.poll(() => page.locator('.cmdk-hint').textContent()).toBe(waiting);
      expect(await first().count()).toBe(0);
      expect(await box().getAttribute('aria-activedescendant')).toBeNull();
      expect(await page.locator('.cmdk-enter').count()).toBe(0);
      await expect.poll(() => page.locator('.cmdk [role="status"]').textContent()).toBe(waiting);
      release();
      await page.locator('.cmdk-list[aria-busy="false"]').waitFor({ state: 'attached' });
      await expect.poll(() => first().textContent()).toContain('Protected Cycling Lanes');
      expect(await page.locator('.cmdk-hint').count()).toBe(0);
      // The entry Enter opens says so beside its name, and is the only row that says anything about Enter.
      const cue = first().locator('.cmdk-line > .cmdk-label + .cmdk-enter .cmdk-enter-text');
      expect(await cue.getAttribute('data-rest')).toBe('Open entry');
      expect(await page.locator('.cmdk-enter').count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      release();
      workerHeld = null;
    }
  });

  it('never opens a row of the previous search entered before the next one’s answer drops it (#4298)', async () => {
    let release = () => undefined as void;
    try {
      await type('bylaw');
      await page.locator('.cmdk-list[aria-busy="false"]').waitFor({ state: 'attached' });
      await expect.poll(() => rows().count()).toBeGreaterThan(0);
      workerHeld = new Promise<void>((r) => (release = r));
      await page.evaluate('window.__worker.stop()');
      await box().fill('ord-2026-42');
      await settle();
      expect(await page.locator('.cmdk-list').getAttribute('aria-busy')).toBe('true');
      // The previous search's entries are still listed while this one's answer is pending: one of them is chosen.
      const stale = rows().first();
      const id = await stale.getAttribute('id');
      expect(await stale.textContent()).toMatch(/bylaw/i);
      // Chosen with the keys, never only highlighted first: a key press at least, then down or up to it.
      await page.keyboard.press('ArrowDown');
      for (let i = 0; i < 60 && (await first().getAttribute('id')) !== id; i++) await page.keyboard.press('ArrowDown');
      for (let i = 0; i < 60 && (await first().getAttribute('id')) !== id; i++) await page.keyboard.press('ArrowUp');
      expect(await first().getAttribute('id')).toBe(id);
      await page.keyboard.press('Enter');
      await settle();
      expect((await page.evaluate('window.__store()')) as Seen).toMatchObject({ modal: { kind: 'cmdk' }, post: null });
      release();
      await page.locator('.cmdk-list[aria-busy="false"]').waitFor({ state: 'attached' });
      await expect.poll(() => options().first().textContent()).toContain('Protected Cycling Lanes');
      await settle();
      // Not listed for this search: the Enter is let go, and nothing opens.
      expect((await page.evaluate('window.__store()')) as Seen).toMatchObject({ modal: { kind: 'cmdk' }, post: null });
      expect(errors).toEqual([]);
    } finally {
      release();
      workerHeld = null;
    }
  });

  // A collection's index page has the same name. Choose its content list explicitly.
  async function chooseList() {
    const list = rows().filter({ hasText: 'Council Ordinances' }).filter({ hasText: 'Manage entries' });
    await list.waitFor();
    for (let i = 0; i < (await options().count()) && (await list.getAttribute('aria-selected')) !== 'true'; i++)
      await page.keyboard.press('ArrowDown');
    expect(await list.getAttribute('aria-selected')).toBe('true');
  }

  it.each(['Council Ordinances', 'ordinances council'])(
    '"%s" opens the collection\'s list, letting go of the open entry',
    async (query) => {
      await type(query, { collectionId: 'people', entryId: 'en_ada1' });
      await expect.poll(() => first().textContent()).toContain('Council Ordinances');
      await chooseList();
      const seen = await enter();
      expect(seen.contentCollection).toBe('ordinances');
      expect(seen.post).toBeNull();
      expect(seen.leftTab).toBe('posts');
      expect(errors).toEqual([]);
    }
  );

  it('offers the collection index first for its exact address', async () => {
    await type('/ordinances/');
    await expect.poll(() => first().textContent()).toContain('Go to Council Ordinances');
    expect(await first().textContent()).toContain('/ordinances/');
    expect(await options().count()).toBe(1);
  });

  it('lists an entry that page words would crowd out', async () => {
    await type('cycling');
    await expect.poll(() => rows().count()).toBe(1);
    expect(await rows().first().textContent()).toContain('Protected Cycling Lanes');
  });

  it('lists an entry found by its title once, with Find and replace still offered', async () => {
    await type('lanes');
    await expect.poll(() => rows().count()).toBe(1);
    const all = await options().allTextContents();
    expect(all.filter((text) => text.includes('Protected Cycling Lanes'))).toHaveLength(1);
    expect(all.some((text) => text.includes('Search all site content'))).toBe(true);
  });

  it('takes a whole address as just that entry, and an address as written before ones that only fold to it', async () => {
    await type('/ordinances/ord-2026-42');
    await expect.poll(() => options().count()).toBe(1);
    await type('/kana/ぱぱぱ/');
    await expect.poll(() => options().count()).toBe(1);
    expect((await enter()).post).toEqual({ collectionId: 'kana', entryId: 'en_papapa' });
    await type('ぱぱぱ');
    await expect.poll(() => first().textContent()).toContain('/kana/ぱぱぱ/');
    expect(errors).toEqual([]);
  });

  it('names an entry whose title is not text by its slug', async () => {
    await type('people');
    await expect.poll(() => rows().allTextContents()).toEqual(expect.arrayContaining([expect.stringContaining('grace-hopper')]));
    expect(errors).toEqual([]);
  });

  it('finds an entry without a page by its slug, and says it is a draft where it is one', async () => {
    await type('ada-lovelace');
    await expect.poll(() => first().textContent()).toContain('People › ada-lovelace');
    expect(await first().textContent()).not.toContain('/people/');
    expect(await first().textContent()).not.toContain('Draft');
    expect((await enter()).post).toEqual({ collectionId: 'people', entryId: 'en_ada1' });
    await type('noise bylaw 0');
    await expect.poll(() => first().textContent()).toContain('Draft');
  });

  it('says a post waiting for its time is scheduled, never a draft', async () => {
    await type('Morning announcement');
    await expect.poll(() => first().locator('.cmdk-badge').allTextContents()).toEqual(['Scheduled']);
    expect(errors).toEqual([]);
  });

  it('lists a few of a large collection, and the rest from Show more', async () => {
    await type('council');
    // Eight matches and the row that shows the other six.
    await expect.poll(() => rows().count()).toBe(9);
    await rows().last().click();
    await expect.poll(() => rows().count()).toBe(14);
    expect(errors).toEqual([]);
  });

  it('hands the highlight to the first row Show more reveals, entered from the keyboard', async () => {
    await type('bylaw');
    await expect.poll(() => rows().count()).toBe(9);
    await page.locator('.cmdk-list[aria-busy="false"]').waitFor({ state: 'attached' });
    // Down to the Show more row, then Enter on it.
    for (let i = 0; i < 30 && !((await first().textContent()) ?? '').startsWith('Show'); i++) await page.keyboard.press('ArrowDown');
    expect(await first().textContent()).toMatch(/^Show 4 more/);
    const at = await first().getAttribute('data-index');
    await page.keyboard.press('Enter');
    await expect.poll(() => rows().count()).toBe(12);
    // The ninth match now sits where Show more was, highlighted.
    expect(await first().getAttribute('data-index')).toBe(at);
    expect(await first().textContent()).not.toMatch(/^Show/);
    expect(errors).toEqual([]);
  });

  it('stops Show more before a large collection takes the row cap, and says what is left', async () => {
    await type('bulk');
    for (let i = 0; i < 4; i++) {
      await rows().last().click();
      await settle();
    }
    await expect.poll(() => rows().count()).toBe(104);
    expect(await page.getByText('Showing 104 of 131 collections and entries.', { exact: false }).count()).toBeGreaterThan(0);
    expect(await options().allTextContents()).toEqual(expect.arrayContaining([expect.stringContaining('Ask AI: “bulk”')]));
    expect(errors).toEqual([]);
  });

  it('lists none with nothing typed', async () => {
    await type('');
    await expect.poll(() => options().count()).toBeGreaterThan(0);
    expect(await rows().count()).toBe(0);
  });

  it('keeps the open entry when it cannot be saved', async () => {
    await page.evaluate('window.__writer(false)');
    const ada = { collectionId: 'people', entryId: 'en_ada1' };
    await type('ord-2026-42', ada);
    await expect.poll(() => first().textContent()).toContain('Protected Cycling Lanes');
    const stayed = { post: ada, leftTab: 'pages', contentCollection: null };
    expect(await enter()).toMatchObject(stayed);
    expect(await page.evaluate('window.__toasts()')).toEqual([expect.stringContaining('not saved yet')]);
    await type('Council Ordinances', ada);
    await chooseList();
    expect(await enter()).toMatchObject(stayed);
    expect(await page.evaluate('window.__toasts()')).toEqual([expect.stringContaining('not saved yet')]);
    // Text typed while a field saved, and refused, keeps the entry too.
    await page.evaluate('window.__writer(true, false)');
    await type('ord-2026-42', ada);
    await expect.poll(() => first().textContent()).toContain('Protected Cycling Lanes');
    expect(await enter()).toMatchObject(stayed);
    await page.evaluate('window.__writer(true)');
    await type('ord-2026-42', ada);
    await expect.poll(() => first().textContent()).toContain('Protected Cycling Lanes');
    expect((await enter()).post).toEqual(cycling);
    expect(errors).toEqual([]);
  });

  it('opens New collection after saving from the writer, unless the author goes back to writing', async () => {
    await page.keyboard.press('Escape');
    await page.evaluate("document.body.insertAdjacentHTML('beforeend', '<input class=post-writer>')");
    const field = page.locator('input.post-writer');
    for (const outcome of ['failed', 'back', 'saved']) {
      await field.focus();
      await page.evaluate('window.__slowWriter()');
      await type('New collection', cycling);
      await expect.poll(() => first().textContent()).toContain('New collection');
      expect((await enter()).post).toEqual(cycling);
      if (outcome === 'back') await field.focus();
      await page.evaluate(`window.__finish(${outcome !== 'failed'})`);
      await settle();
      const opened = outcome === 'saved';
      expect(await page.evaluate('window.__store()')).toMatchObject({ modal: null, post: opened ? null : cycling });
      expect(await page.evaluate('window.__adding()')).toBe(opened);
      if (!opened) expect(await page.locator('input.post-writer:focus').count()).toBe(1);
    }
    await page.evaluate("document.querySelector('input.post-writer').remove()");
    await page.evaluate('window.__writer(true)');
    expect(errors).toEqual([]);
  });

  it('opens after a slow save, unless the author has gone elsewhere meanwhile', async () => {
    const ada = { collectionId: 'people', entryId: 'en_ada1' };
    for (const elsewhere of [false, true]) {
      await page.evaluate('window.__slowWriter()');
      await type('ord-2026-42', ada);
      await expect.poll(() => first().textContent()).toContain('Protected Cycling Lanes');
      expect((await enter()).post).toEqual(ada);
      if (elsewhere) await page.evaluate('window.__preview()');
      await page.evaluate('window.__finish()');
      await settle();
      expect(((await page.evaluate('window.__store()')) as Seen).post).toEqual(elsewhere ? ada : cycling);
    }
    expect(errors).toEqual([]);
  });

  // The sidebar's rows choose a view as the rail does (#2893): a page tool brings the page back from a post's preview,
  // even one already listed beside it.
  it.each(['posts', 'pages', 'layers'])('ends a post’s preview on Show the Pages panel, with %s listed beside it', async (leftTab) => {
    await page.evaluate(`window.__previewing(${JSON.stringify(cycling)}, ${JSON.stringify(leftTab)})`);
    await box().fill('Show the Pages panel');
    await expect.poll(() => first().textContent()).toContain('Show the Pages panel');
    expect(await first().textContent()).not.toContain('Already open');
    const seen = await enter();
    expect(seen).toMatchObject({ modal: null, leftTab: 'pages', postView: 'write' });
    expect(errors).toEqual([]);
  });

  it('still calls a listed page tool already open with no preview in front', async () => {
    await type('Show the Pages panel');
    await expect.poll(() => first().textContent()).toContain('Already open');
  });
});
