/**
 * The Show choice in a collection's Index settings (#4227), in a real browser: offered for a collection with a date
 * field, the one change each choice makes, the date field it reads once there is more than one, one change at a time,
 * and what it says of a published website as dates pass.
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

const SITE = 'http://index-dates.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h, Fragment } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { CollectionIndexDates } from ${renderer('panels/CollectionIndexDates')};`,
  `import { useStore } from ${renderer('store')};`,
  "const snapshot = (state) => ({ state, dir: '/sites/one', revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] });",
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', snapshot: snapshot(window.__project) }));",
  "function Panel() { const settings = useStore((s) => s.snapshot.state.collections.work.settings); return h(CollectionIndexDates, { collectionId: 'work', name: 'Work', settings }); }",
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
      const { collectionId, archiveDates } = args[0].operations[0];
      window.store.setState((s) => {
        const c = s.snapshot.state.collections[collectionId];
        const settings = { ...c.settings, archiveDates: archiveDates ?? undefined };
        if (!archiveDates) delete settings.archiveDates;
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
        name: 'index-dates',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the Show control did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
const make = (fields: Record<string, unknown>) =>
  applyOperations(createStarterState('business', 'Harbour Lane Studio', false), [
    { type: 'collection.create', collectionId: 'work', kind: 'structured', route: '/work/', fields } as EditOperation
  ]).state;
const work = make({
  starts: { type: 'date', label: 'Starts', time: true },
  ends: { type: 'date', label: 'Ends' },
  client: { type: 'string', label: 'Client' },
  featured: { type: 'boolean', label: 'Featured' }
});
const calls = (page: Page) => page.evaluate<EditOperation[][]>('window.calls');
const update = (archiveDates: unknown) => [{ type: 'collection.update', collectionId: 'work', archiveDates }];

describe.skipIf(!existsSync(chromium.executablePath()))('the Show choice in Index settings', { timeout: 60_000 }, () => {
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

  const show = (page: Page) => page.getByLabel('Show', { exact: true });
  const by = (page: Page) => page.getByLabel('By', { exact: true });
  const hint = (page: Page) => page.locator('.field-hint').first();

  it('is not offered for a collection with no date field of its own', () =>
    withControl(make({ client: { type: 'string', label: 'Client' } }), async (page) => {
      await page.waitForSelector('#root');
      expect(await show(page).count()).toBe(0);
      expect(await page.locator('#root').textContent()).toBe('');
    }));

  it('lists every entry until a choice is made, then only upcoming or past entries by a date field, one change at a time', () =>
    withControl(work, async (page) => {
      expect(await show(page).locator('option').allTextContents()).toEqual(['Every entry', 'Today or later', 'Before today']);
      expect(await show(page).inputValue()).toBe('');
      expect(await by(page).count()).toBe(0);
      expect(await hint(page).textContent()).toBe('Every published entry.');

      await show(page).selectOption('upcoming');
      await expect.poll(() => by(page).count()).toBe(1);
      expect(await by(page).locator('option').allTextContents()).toEqual(['Starts', 'Ends']);
      expect(await by(page).inputValue()).toBe('field.starts');
      // Said of the website as it is published: fixed on that day.
      expect(await hint(page).textContent()).toBe('Entries whose “Starts” is today or later, as of the day the site is published.');

      // While a change is on its way, the controls wait for it, and say so without taking focus from the one used.
      await page.evaluate('window.holdNextApply = true');
      await by(page).focus();
      await by(page).selectOption('field.ends');
      await expect.poll(() => show(page).isDisabled()).toBe(true);
      expect(await by(page).getAttribute('aria-disabled')).toBe('true');
      await page.evaluate('window.releaseApply()');
      await expect.poll(() => show(page).isDisabled()).toBe(false);
      expect(await by(page).getAttribute('aria-disabled')).toBe(null);

      // The field chosen stays with the other choice.
      await show(page).selectOption('past');
      await expect.poll(() => hint(page).textContent()).toBe('Entries whose “Ends” is before today, as of the day the site is published.');
      await show(page).selectOption('');
      await expect.poll(() => by(page).count()).toBe(0);

      // Each held to the revision it was made on.
      expect(await page.evaluate('window.expected')).toBe(4);
      expect(await calls(page)).toEqual([
        update({ field: 'field.starts', show: 'upcoming' }),
        update({ field: 'field.ends', show: 'upcoming' }),
        update({ field: 'field.ends', show: 'past' }),
        update(null)
      ]);
    }));

  it('says when a published website’s lists are worked out, and that entries left out keep their pages', async () => {
    const saved = structuredClone(work);
    saved.collections.work.settings.archiveDates = { field: 'field.starts', show: 'upcoming' };
    await withControl(saved, async (page) => {
      expect(await show(page).inputValue()).toBe('upcoming');
      expect(await page.getByRole('button', { name: 'About Show' }).count()).toBe(1);
      const info = (await page.locator('[id$="-info"]').first().textContent()) ?? '';
      expect(info).toContain('Worked out on the day the site is published or exported');
      expect(info).toContain('how many pages it has, its term and author pages and the sitemap');
      expect(info).toContain('stays listed until the site is published again');
      expect(info).toContain('every entry keeps its own page');
    });
  });

  it('clears what a hand edit left on a field that is not a date, and offers no By for a single date field', async () => {
    const damaged = structuredClone(work);
    damaged.collections.work.settings.archiveDates = { field: 'field.client', show: 'upcoming' };
    await withControl(damaged, async (page) => {
      expect(await show(page).inputValue()).toBe('\0');
      expect(await by(page).count()).toBe(0);
      await show(page).selectOption('');
      await expect.poll(() => calls(page)).toEqual([update(null)]);
      await expect.poll(() => show(page).inputValue()).toBe('');
    });
    const one = make({ on: { type: 'date', label: 'On' } });
    one.collections.work.settings.archiveDates = { field: 'field.on', show: 'past' };
    await withControl(one, async (page) => {
      expect(await show(page).inputValue()).toBe('past');
      expect(await by(page).count()).toBe(0);
      expect(await hint(page).textContent()).toBe('Entries whose “On” is before today, as of the day the site is published.');
    });
  });
});
