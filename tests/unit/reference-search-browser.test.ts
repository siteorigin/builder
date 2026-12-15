/**
 * A single reference field over a long list of entries (#1521) is a searchable picker (found by title, date, address or
 * author) rather than one native menu; a short list keeps the plain menu. The real EntryValueFields run in a real
 * browser with a stand-in for the form's `set`.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CollectionFieldValue, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://reference-search.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { EntryValueFields } from ${src('renderer/src/panels/EntryValueFields')};`,
  'window.sets = [];',
  'window.mount = (state) => {',
  '  const collection = state.collections.trials; const entry = collection.entries.en_trial;',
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
        name: 'reference-search',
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

function site(posts: number, link = false): ProjectState {
  const ops: EditOperation[] = [{ type: 'collection.create', collectionId: 'posts' }];
  for (let i = 1; i <= posts; i++)
    ops.push({
      type: 'entry.create',
      collectionId: 'posts',
      entryId: `en_p${i}`,
      title: i === 7 ? 'Why drip lines fail in August' : `Field diary ${i}`,
      publishedAt: `2026-0${(i % 9) + 1}-10`,
      draft: i === 3,
      ...(i === 5 ? { authors: [{ credit: 'Mara Quill' }] } : {})
    });
  ops.push(
    {
      type: 'collection.create',
      collectionId: 'trials',
      kind: 'structured',
      name: 'Field Trials',
      singularName: 'Trial',
      fields: {
        writeup: { type: 'reference', label: 'Write-up', collection: 'posts' },
        ...(link ? { more: { type: 'link', label: 'Read more', default: { type: 'none', target: '' } } } : {})
      }
    },
    {
      type: 'entry.create',
      collectionId: 'trials',
      entryId: 'en_trial',
      title: 'Trial one',
      draft: false
    }
  );
  return run(createStarterState('business', 'Riverside Studio', false), ...ops);
}

describe.skipIf(!browserInstalled)('searching a reference field (#1521)', { timeout: 30_000 }, () => {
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
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.builder = { platform: ${JSON.stringify(process.platform)} };</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('lists a short list in the same chooser, with nothing to find', async () => {
    await mount(site(5));
    expect(await page.locator('select').count()).toBe(0);
    await page.locator('.post-terms-choose').click();
    expect(await page.getByRole('radio').count()).toBe(5);
    expect(await page.getByLabel('Find in Posts').count()).toBe(0);
    await page.getByRole('radio').nth(1).press('Enter');
    expect((await sets()).length).toBe(1);
  });

  it('steps through the entries with the arrows without choosing them', async () => {
    await mount(site(5));
    await page.locator('.post-terms-choose').click();
    await expect.poll(() => page.evaluate(`document.activeElement === document.querySelector('input[type="radio"]')`)).toBe(true);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    expect(await sets()).toEqual([]);
    // The caret moved two entries down, and nothing was chosen on the way.
    expect(await page.evaluate(`[...document.querySelectorAll('input[type="radio"]')].indexOf(document.activeElement)`)).toBe(2);
  });

  it('narrows a long list by title, author and date, and chooses one', async () => {
    await mount(site(30));
    expect(await page.locator('select').count()).toBe(0);
    // Closed until asked for: the chooser lists the first twelve, the rest a click away, and finds any of the thirty.
    expect(await page.getByRole('radio').count()).toBe(0);
    await page.locator('.post-terms-choose').click();
    const find = page.getByLabel('Find in Posts');
    expect(await page.getByRole('radio').count()).toBe(12);
    // A page at a time, never the whole list at once.
    expect(await page.locator('.post-terms-range').textContent()).toBe('1–12 of 30');
    await page.getByRole('button', { name: 'Next posts' }).click();
    expect(await page.getByRole('radio').count()).toBe(12);
    expect(await page.locator('.post-terms-range').textContent()).toBe('13–24 of 30');
    await find.fill('drip lines');
    expect(await page.getByRole('radio').count()).toBe(1);
    await find.fill('quill');
    expect(await page.getByRole('radio').count()).toBe(1);
    await find.fill('draft');
    expect(await page.getByRole('radio').count()).toBe(1);
    // By date, as typed in the list or shown in words.
    await find.fill('2026-07-10');
    expect(await page.getByRole('radio').count()).toBeGreaterThan(0);
    await find.fill('July 10, 2026');
    expect(await page.getByRole('radio').count()).toBeGreaterThan(0);
    await find.fill('zzz');
    expect(await page.getByRole('radio').count()).toBe(0);
    await find.fill('drip');
    await page.getByRole('radio').first().click();
    expect(await sets()).toEqual([['writeup', 'en_p7']]);
  });

  describe('a link field going to another entry (#2326)', () => {
    /** The site with a Read more link on the trial, saved as `value`. */
    const linked = (value: unknown) => {
      const s = site(8, true);
      s.collections.trials.entries.en_trial.values = {
        ...s.collections.trials.entries.en_trial.values,
        more: value as CollectionFieldValue
      };
      return s;
    };
    const field = () => page.locator('[data-entry-value="more"]');
    const kind = () => field().getByRole('combobox', { name: /link type/i });
    const entry = () => field().getByRole('combobox', { name: /entry/i }).last();

    it("shows an imported entry link as that entry, with its new tab, and keeps its address's query when the tab changes", async () => {
      await mount(linked({ type: 'entry', target: 'en_p7', query: '?mode=briefing', newTab: true }));
      expect(await kind().inputValue()).toBe('entry');
      expect(await entry().inputValue()).toBe('en_p7');
      expect(await entry().locator('option:checked').textContent()).toContain('Why drip lines fail in August');
      // Never read as a phone number.
      expect(await field().getByPlaceholder('+1 555 0100').count()).toBe(0);
      const tab = field().getByRole('switch', { name: 'Open in a new tab' });
      expect(await tab.getAttribute('aria-checked')).toBe('true');
      await tab.click();
      expect(await sets()).toEqual([['more', { type: 'entry', target: 'en_p7', query: '?mode=briefing', newTab: false }]]);
    });

    it("goes to another entry, leaving the old one's query behind", async () => {
      await mount(linked({ type: 'entry', target: 'en_p7', query: '?mode=briefing' }));
      await entry().selectOption('en_p2');
      expect(await sets()).toEqual([['more', { type: 'entry', target: 'en_p2' }]]);
    });

    it('is offered as a kind of link, and waits for an entry to be chosen', async () => {
      await mount(linked({ type: 'none', target: '' }));
      await kind().selectOption('entry');
      expect(await sets()).toEqual([]);
      await entry().selectOption('en_p5');
      expect(await sets()).toEqual([['more', { type: 'entry', target: 'en_p5' }]]);
    });

    it('marks a scheduled entry apart from a ready one, and says when the website takes it (#6021)', async () => {
      const s = linked({ type: 'entry', target: 'en_p7' });
      s.collections.posts.entries.en_p7.publishAt = '2099-05-14T11:05:00.000Z';
      s.collections.posts.entries.en_p7.draft = false;
      await mount(s);
      expect(await entry().locator('option:checked').textContent()).toMatch(/^Scheduled: Why drip lines fail in August/);
      await field()
        .getByText(/^The website leaves it out until May 14, 2099/)
        .waitFor();
      await entry().selectOption('en_p2');
    });

    it('says when the entry it goes to is gone', async () => {
      await mount(linked({ type: 'entry', target: 'en_gone' }));
      expect(await kind().inputValue()).toBe('entry');
      expect(await entry().locator('option:checked').textContent()).toBe('Missing entry');
      await field().getByText('This entry is no longer in the project').waitFor();
      // Marked as the saved link's problem, never text the post writer could not save.
      expect(await entry().getAttribute('data-link-gone')).toBe('true');
    });

    it('says when the entry it goes to has no page of its own', async () => {
      const s = linked({ type: 'entry', target: 'en_trial' });
      s.collections.trials.settings.pages = { detail: false, archive: false };
      await mount(s);
      expect(await entry().locator('option:checked').textContent()).toBe('Trial one (no page of its own)');
      await field().getByText('Field Trials entries have no pages of their own').waitFor();
    });

    it('lets go of an entry still to be chosen with Escape, keeping the saved link', async () => {
      await mount(linked({ type: 'none', target: '' }));
      await kind().selectOption('entry');
      await entry().press('Escape');
      expect(await kind().inputValue()).toBe('none');
      expect(await sets()).toEqual([]);
    });
  });
});
