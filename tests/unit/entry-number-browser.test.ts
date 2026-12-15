/**
 * A number field an entry never gave, left at its default of zero (#2227), is empty with the zero greyed in, so
 * typing 0 gives the entry a zero of its own (which its card and page show) instead of reading as no change. One the
 * entry gave, zero included, shows its value. The real EntryValueFields run in a real browser with a stand-in for the
 * form's `set`.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://entry-number.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { EntryValueFields } from ${src('renderer/src/panels/EntryValueFields')};`,
  'window.sets = [];',
  'window.mount = (state) => {',
  '  const collection = state.collections.workshops; const entry = collection.entries.en_wheel;',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(EntryValueFields, { state, collection, entry, set: (name, value) => { window.sets.push([name, value]); return true; }, refuse: () => false })));",
  '};'
].join('\n');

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
        name: 'entry-number',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The panel did not bundle');
  return chunk.code;
}

/** A Workshops collection with Open seats (default zero) and Places (default twelve), and one workshop giving `values`. */
function site(values: Record<string, unknown>): ProjectState {
  const ops: EditOperation[] = [
    {
      type: 'collection.create',
      collectionId: 'workshops',
      kind: 'structured',
      name: 'Workshops',
      singularName: 'Workshop',
      fields: { seats: { type: 'number', label: 'Open seats', default: 0 }, places: { type: 'number', label: 'Places', default: 12 } }
    } as EditOperation,
    { type: 'entry.create', collectionId: 'workshops', entryId: 'en_wheel', title: 'Wheel throwing', draft: false, values } as EditOperation
  ];
  return run(createStarterState('business', 'Riverside Studio', false), ...ops);
}

describe.skipIf(!browserInstalled)('a number an entry never gave (#2227)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const mount = (state: ProjectState) =>
    page.evaluate((s) => (globalThis as unknown as { mount(s: unknown): void }).mount(s), state as unknown);
  const sets = () => page.evaluate(() => (globalThis as unknown as { sets: unknown[] }).sets);

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 900, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.builder = { platform: ${JSON.stringify(process.platform)} };</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('is empty with the zero greyed in, and typing 0 gives the entry a zero of its own', async () => {
    await mount(site({}));
    const seats = page.getByLabel('Open seats');
    expect(await seats.inputValue()).toBe('');
    expect(await seats.getAttribute('placeholder')).toBe('0');
    // Visited and left alone, it sends nothing.
    await seats.focus();
    await seats.blur();
    expect(await sets()).toEqual([]);
    await seats.fill('0');
    await seats.press('Enter');
    expect(await sets()).toEqual([['seats', 0]]);
  });

  it('shows a zero the entry gave, and a default the site shows, as values', async () => {
    await mount(site({ seats: 0 }));
    expect(await page.getByLabel('Open seats').inputValue()).toBe('0');
    expect(await page.getByLabel('Places').inputValue()).toBe('12');
    expect(await page.getByLabel('Places').getAttribute('placeholder')).toBeNull();
    // Emptying a default it never gave sends nothing: the default comes back.
    await page.getByLabel('Places').fill('');
    await page.getByLabel('Places').press('Enter');
    expect(await sets()).toEqual([]);
  });

  it('takes a number the entry gave back to its default when it is emptied', async () => {
    await mount(site({ seats: 0, places: 8 }));
    for (const [label, name] of [
      ['Open seats', 'seats'],
      ['Places', 'places']
    ]) {
      await page.getByLabel(label).fill('');
      await page.getByLabel(label).press('Enter');
      expect((await sets()).at(-1)).toEqual([name, null]);
    }
  });
});
