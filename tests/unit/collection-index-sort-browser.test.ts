/**
 * The Sort choice in a collection's Index settings (#3116), in a real browser: the fields it offers, the one change each
 * choice makes, directions named for the field's kind, and one change at a time.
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

const SITE = 'http://index-sort.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h, Fragment } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { CollectionIndexSort } from ${renderer('panels/CollectionIndexSort')};`,
  `import { useStore } from ${renderer('store')};`,
  "const snapshot = (state) => ({ state, dir: '/sites/one', revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] });",
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', snapshot: snapshot(window.__project) }));",
  "function Panel() { const settings = useStore((s) => s.snapshot.state.collections.work.settings); return h(CollectionIndexSort, { collectionId: 'work', name: 'Work', settings }); }",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Fragment, null, h(Panel))));",
  'window.store = useStore;'
].join('\n');

/** The preload bridge: every call answers nothing, but a change to the project is kept and shown as saved. */
const BRIDGE = `
  window.calls = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path !== 'project.apply') return any('');
      window.calls.push(args[0].operations);
      window.expected = args[0].expectedRevision;
      const revision = window.store.getState().snapshot.revision + 1;
      const { collectionId, archiveSort } = args[0].operations[0];
      window.store.setState((s) => {
        const c = s.snapshot.state.collections[collectionId];
        const settings = { ...c.settings, archiveSort: archiveSort ?? undefined };
        if (!archiveSort) delete settings.archiveSort;
        return { snapshot: { ...s.snapshot, revision, state: { ...s.snapshot.state, collections: { ...s.snapshot.state.collections, [collectionId]: { ...c, settings } } } } };
      });
      const result = { ok: true, revision, results: [] };
      if (window.holdNextApply) {
        window.holdNextApply = false;
        return new Promise((resolve) => { window.releaseApply = () => resolve(result); });
      }
      return Promise.resolve(result);
    }
  });
  window.builder = any('');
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
        name: 'index-sort',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the Sort control did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
const work = applyOperations(createStarterState('business', 'Harbour Lane Studio', false), [
  {
    type: 'collection.create',
    collectionId: 'work',
    kind: 'structured',
    route: '/work/',
    fields: {
      displayOrder: { type: 'number', label: 'Display order' },
      starts: { type: 'date', label: 'Starts' },
      client: { type: 'string', label: 'Client' },
      featured: { type: 'boolean', label: 'Featured' }
    }
  } as EditOperation
]).state;
const calls = (page: Page) => page.evaluate<EditOperation[][]>('window.calls');
const update = (archiveSort: unknown) => [{ type: 'collection.update', collectionId: 'work', archiveSort }];

describe.skipIf(!existsSync(chromium.executablePath()))('the Sort choice in Index settings', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };

  beforeAll(async () => {
    [built] = await Promise.all([bundle(), chromium.launch({ headless: true }).then((b) => (browser = b))]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  async function withControl(state: ProjectState, run: (page: Page) => Promise<void>) {
    const context = await browser.newContext({ viewport: { width: 900, height: 800 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(state)};</script><script src="/app.js"></script>`
      });
    });
    try {
      await page.goto(`${SITE}/`);
      await run(page);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }

  const field = (page: Page) => page.getByLabel('Sort entries by', { exact: true });
  const direction = (page: Page) => page.getByLabel('Direction', { exact: true });

  it('offers the collection order, the title, the publication date and its text, number and date fields', () =>
    withControl(work, async (page) => {
      expect(await field(page).locator('option').allTextContents()).toEqual([
        'Collection order',
        'Title',
        'Publication date',
        'Display order',
        'Starts',
        'Client'
      ]);
      expect(await field(page).inputValue()).toBe('');
      expect(await direction(page).count()).toBe(0);
    }));

  it('chooses a field ascending, then a direction named for its kind, one change at a time, and goes back to the collection order', () =>
    withControl(work, async (page) => {
      await field(page).selectOption('field.displayOrder');
      await expect.poll(() => direction(page).count()).toBe(1);
      expect(await direction(page).locator('option').allTextContents()).toEqual(['Smallest first', 'Largest first']);
      expect(await direction(page).inputValue()).toBe('asc');

      // While a change is on its way, the controls wait for it, and say so without taking focus from the one used.
      await page.evaluate('window.holdNextApply = true');
      await direction(page).focus();
      await direction(page).selectOption('desc');
      await expect.poll(() => field(page).isDisabled()).toBe(true);
      expect(await direction(page).getAttribute('aria-disabled')).toBe('true');
      expect(
        await direction(page).evaluate(
          (el) => el === (el as unknown as { ownerDocument: { activeElement: unknown } }).ownerDocument.activeElement
        )
      ).toBe(true);
      await page.evaluate('window.releaseApply()');
      await expect.poll(() => field(page).isDisabled()).toBe(false);
      expect(await direction(page).getAttribute('aria-disabled')).toBe(null);

      await field(page).selectOption('field.starts');
      await expect.poll(() => direction(page).locator('option').allTextContents()).toEqual(['Earliest first', 'Latest first']);
      expect(await direction(page).inputValue()).toBe('asc');
      await field(page).selectOption('');
      await expect.poll(() => direction(page).count()).toBe(0);

      // Each held to the revision it was made on.
      expect(await page.evaluate('window.expected')).toBe(4);
      expect(await calls(page)).toEqual([
        update({ field: 'field.displayOrder', direction: 'asc' }),
        update({ field: 'field.displayOrder', direction: 'desc' }),
        update({ field: 'field.starts', direction: 'asc' }),
        update(null)
      ]);
    }));

  it('shows a saved sort, and clears one a hand edit left on a field it cannot sort by', async () => {
    const saved = structuredClone(work);
    saved.collections.work.settings.archiveSort = { field: 'title', direction: 'desc' };
    await withControl(saved, async (page) => {
      expect(await field(page).inputValue()).toBe('title');
      expect(await direction(page).locator('option').allTextContents()).toEqual(['A to Z', 'Z to A']);
      expect(await direction(page).inputValue()).toBe('desc');
    });
    const damaged = structuredClone(work);
    damaged.collections.work.settings.archiveSort = { field: 'field.featured', direction: 'asc' };
    await withControl(damaged, async (page) => {
      // Shown as a field it cannot sort by, so choosing the collection order clears it.
      expect(await field(page).inputValue()).toBe('\0');
      expect(await direction(page).count()).toBe(0);
      await field(page).selectOption('');
      await expect.poll(() => calls(page)).toEqual([update(null)]);
      await expect.poll(() => field(page).inputValue()).toBe('');
      expect(await field(page).locator('option').allTextContents()).toEqual([
        'Collection order',
        'Title',
        'Publication date',
        'Display order',
        'Starts',
        'Client'
      ]);
    });
  });
});
