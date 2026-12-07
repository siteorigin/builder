/**
 * A date field that includes a time (#4228) in an entry's fields: its day and its time of day side by side, the time
 * optional. Changing either saves the pair; clearing the time keeps the day; a time with no day is refused and said.
 * The real EntryValueFields run in a real browser with a stand-in for the form's `set`.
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
const SITE = 'http://entry-date-time.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { EntryValueFields } from ${src('renderer/src/panels/EntryValueFields')};`,
  'window.sets = [];',
  'window.mount = (state) => {',
  '  const collection = state.collections.events; const entry = collection.entries.en_fair;',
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
        name: 'entry-date-time',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      rolldownOptions: {
        input: '\0entry',
        output: { format: 'iife', codeSplitting: false }
      }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The panel did not bundle');
  return chunk.code;
}

function site(starts: string): ProjectState {
  return run(
    createStarterState('business', 'Riverside Studio', false),
    {
      type: 'collection.create',
      collectionId: 'events',
      kind: 'structured',
      name: 'Events',
      fields: {
        starts: { type: 'date', label: 'Starts', time: true },
        ends: { type: 'date', label: 'Ends' }
      }
    } as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'events',
      entryId: 'en_fair',
      title: 'Craft fair',
      draft: false,
      values: starts ? { starts } : {}
    } as EditOperation
  );
}

describe.skipIf(!browserInstalled)('a date field with a time in an entry’s fields (#4228)', { timeout: 30_000 }, () => {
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
    context = await browser.newContext({
      viewport: { width: 900, height: 900 }
    });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({
            contentType: 'text/javascript; charset=utf-8',
            body: script
          })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const day = () => page.getByLabel('Starts: date');
  const time = () => page.getByLabel('Starts: time');

  it('shows the saved day and time, and saves the pair when either changes', async () => {
    await mount(site('2027-05-14T19:30'));
    expect(await day().inputValue()).toBe('2027-05-14');
    expect(await time().inputValue()).toBe('19:30');
    // A date without the setting is one date control, as it always was.
    expect(await page.getByLabel('Ends', { exact: true }).getAttribute('type')).toBe('date');
    expect(await page.getByLabel('Ends: time').count()).toBe(0);
    await time().fill('18:45');
    await time().press('Enter');
    await day().fill('2027-05-15');
    await day().press('Enter');
    // The date goes with the time just sent, though the saved value (never updated here) still says 19:30.
    expect(await sets()).toEqual([
      ['starts', '2027-05-14T18:45'],
      ['starts', '2027-05-15T18:45']
    ]);
  });

  it('keeps the day when the time is cleared, and clears both with the day', async () => {
    await mount(site('2027-05-14T19:30'));
    await time().fill('');
    await time().press('Enter');
    await day().fill('');
    await day().press('Enter');
    expect(await sets()).toEqual([
      ['starts', '2027-05-14'],
      ['starts', '']
    ]);
  });

  it('refuses a time with no day, saying to choose the date first', async () => {
    await mount(site(''));
    await time().fill('10:00');
    await time().press('Enter');
    expect(await sets()).toEqual([]);
    await expect.poll(() => page.getByText('Choose the date first, then the time.').count()).toBe(1);
    await day().fill('2027-05-14');
    await day().press('Enter');
    expect(await sets()).toEqual([['starts', '2027-05-14']]);
    expect(await page.getByText('Choose the date first, then the time.').count()).toBe(0);
  });
});
