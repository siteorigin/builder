/**
 * The Layout choice in a collection's Index settings (#2621), in a real browser: the options each layout uses, the one
 * change each choice makes, and an index with a design of its own giving it up only once the author says so.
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

const SITE = 'http://index-layout.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h, Fragment } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { CollectionIndexLayout } from ${renderer('panels/CollectionIndexLayout')};`,
  `import { ConfirmHost } from ${renderer('components/ConfirmDialog')};`,
  `import { useStore } from ${renderer('store')};`,
  "const snapshot = (state) => ({ state, dir: '/sites/one', revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] });",
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', snapshot: snapshot(window.__project) }));",
  "function Panel() { const settings = useStore((s) => s.snapshot.state.collections.posts.settings); return h(CollectionIndexLayout, { collectionId: 'posts', name: 'Posts', settings }); }",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Fragment, null, h(Panel), h(ConfirmHost))));",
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
      const { type, collectionId, archiveTemplate, archivePreset } = args[0].operations[0];
      window.store.setState((s) => {
        const c = s.snapshot.state.collections[collectionId];
        const settings = { ...c.settings, ...(archivePreset ? { archivePreset } : {}) };
        if (archiveTemplate === null) delete settings.archiveTemplate;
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
        name: 'index-layout',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the Layout control did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
const blog = applyOperations(createStarterState('business', 'Harbour Lane Studio', false), [
  { type: 'collection.create', collectionId: 'posts' } as EditOperation
]).state;
const designed = applyOperations(blog, [
  { type: 'collection.update', collectionId: 'posts', archiveTemplate: 'start' } as EditOperation
]).state;
const calls = (page: Page) => page.evaluate<EditOperation[][]>('window.calls');
const update = (more: Record<string, unknown>) => [{ type: 'collection.update', collectionId: 'posts', ...more }];

describe.skipIf(!existsSync(chromium.executablePath()))('the Layout choice in Index settings', { timeout: 60_000 }, () => {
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

  const layout = (page: Page) => page.getByLabel('Layout', { exact: true });

  it('offers the nine layouts, Featured first chosen, and only the options each one uses', () =>
    withControl(blog, async (page) => {
      expect(await layout(page).locator('option').allTextContents()).toEqual([
        'Standard',
        'Image left',
        'Image right',
        'Alternating',
        'Grid',
        'Masonry',
        'Featured first',
        'Full post',
        'Text only'
      ]);
      expect(await layout(page).inputValue()).toBe('featured');
      const parts = () => page.locator('.pages-collection-checks label').allTextContents();
      expect(await page.getByLabel('Columns').count()).toBe(1);
      expect(await page.getByLabel('Image shape').count()).toBe(1);
      expect(await parts()).toEqual(['Excerpt', 'Date', 'Author', 'Categories', 'Read more']);

      await layout(page).selectOption('text');
      await expect.poll(() => page.getByLabel('Columns').count()).toBe(0);
      expect(await page.getByLabel('Image shape').count()).toBe(0);
      expect(await page.getByLabel('Author').isChecked()).toBe(false);
      await page.getByLabel('Author').check();
      await page.evaluate('window.holdNextApply = true');
      await layout(page).focus();
      await layout(page).selectOption('masonry');
      await expect.poll(() => page.getByLabel('Image shape').count()).toBe(0);
      // The others wait for it; the control just used says so without losing its focus.
      const columns = page.getByLabel('Columns');
      expect(await columns.isDisabled()).toBe(true);
      expect(await page.getByLabel('Author').isDisabled()).toBe(true);
      expect(await layout(page).getAttribute('aria-disabled')).toBe('true');
      expect(
        await layout(page).evaluate(
          (el) => el === (el as unknown as { ownerDocument: { activeElement: unknown } }).ownerDocument.activeElement
        )
      ).toBe(true);
      await page.evaluate('window.releaseApply()');
      await columns.selectOption('4');
      await layout(page).selectOption('full');
      await expect.poll(parts).toEqual(['Date', 'Author', 'Categories']);

      // Each choice is one change, keeping the options chosen before it.
      expect(await calls(page)).toEqual([
        update({ archivePreset: { layout: 'text' } }),
        update({ archivePreset: { layout: 'text', show: { author: true } } }),
        update({ archivePreset: { layout: 'masonry', show: { author: true } } }),
        update({ archivePreset: { layout: 'masonry', show: { author: true }, columns: 4 } }),
        update({ archivePreset: { layout: 'full', show: { author: true }, columns: 4 } })
      ]);
    }));

  it('replaces a design only once the author confirms', () =>
    withControl(designed, async (page) => {
      expect(await layout(page).inputValue()).toBe('');
      expect(await page.getByLabel('Columns').count()).toBe(0);
      await layout(page).selectOption('grid');
      await page.getByRole('button', { name: 'Keep design' }).click();
      await expect.poll(() => page.getByRole('dialog').count()).toBe(0);
      expect(await calls(page)).toEqual([]);
      expect(await layout(page).inputValue()).toBe('');

      await layout(page).selectOption('grid');
      await page.getByRole('button', { name: 'Use ready-made layout' }).click();
      await expect.poll(() => layout(page).inputValue()).toBe('grid');
      expect(await calls(page)).toEqual([update({ archiveTemplate: null, archivePreset: { layout: 'grid' } })]);
      // Held to the revision confirmed, so main refuses it for a design changed since.
      expect(await page.evaluate('window.expected')).toBe(1);
    }));

  it('sets the picture shape of a layout that crops one', () =>
    withControl(blog, async (page) => {
      await layout(page).selectOption('standard');
      await expect.poll(() => page.getByLabel('Image shape').inputValue()).toBe('16/9');
      await page.getByLabel('Image shape').selectOption('1/1');
      await expect.poll(() => page.getByLabel('Image shape').inputValue()).toBe('1/1');
      expect((await calls(page)).at(-1)).toEqual(update({ archivePreset: { layout: 'standard', imageShape: '1/1' } }));
      expect(await page.evaluate('window.expected')).toBeUndefined();
    }));

  it('keeps a design that changed while the question waited', () =>
    withControl(designed, async (page) => {
      await layout(page).selectOption('grid');
      await page.getByRole('button', { name: 'Use ready-made layout' }).waitFor();
      // Someone else edits the design meanwhile.
      await page.evaluate(`window.store.setState((s) => {
        const state = structuredClone(s.snapshot.state);
        state.collections.posts.settings.archiveTemplate.rootIds.push('n_theirs');
        return { snapshot: { ...s.snapshot, state } };
      })`);
      await page.getByRole('button', { name: 'Use ready-made layout' }).click();
      await expect.poll(() => page.getByRole('dialog').count()).toBe(0);
      expect(await calls(page)).toEqual([]);
    }));
});
