/**
 * The Connect dialog's "Detail by detail" mapping (#2169), in a real browser: a collection's groupings and an entry's
 * search settings each get a box, its text can be read as Portable Text or Strapi Blocks, and a reference or gallery
 * field, which a sync never fills, says so before anything is typed rather than after a Test.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import type { ProjectState } from '@shared/types';
import { run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://source-mapping-fields.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SourceDialog } from ${renderer('panels/SourceDialog')};`,
  `import { useStore } from ${renderer('store')};`,
  "flushSync(() => useStore.setState({ screen: 'editor', snapshot: { dir: '/projects/site', state: window.__project, revision: 1, workspaceKey: 'w1', conflicts: [], diagnostics: [] } }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(SourceDialog, { collectionId: 'projects', onClose: () => {} })));"
].join('\n');

/** The preload bridge: a Test answers with `window.__results`, one per call, kept in `window.__tested`; every other call answers nothing. */
const BRIDGE = `
  window.__results = [];
  window.__tested = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'project.testSource' && window.__tested.push(args[0]), Promise.resolve(path === 'project.sourceSecretNames' ? [] : path === 'project.testSource' ? window.__results.shift() : path === 'on' ? () => {} : undefined))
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
        name: 'source-mapping-fields',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The source dialog did not bundle');
  return chunk.code;
}

/** A projects collection with a text field, a reference, a gallery and two groupings; `mapping` saved for its source. */
function project(mapping?: Record<string, unknown>, adapter = 'rest'): ProjectState {
  let s = run(
    createStarterState('blank', 'Test Studio', false),
    { type: 'collection.create', collectionId: 'team', name: 'Team', kind: 'structured' },
    {
      type: 'collection.create',
      collectionId: 'projects',
      name: 'Projects',
      kind: 'structured',
      fields: {
        client: { type: 'string', label: 'Client' },
        lead: { type: 'reference', label: 'Lead', collection: 'team' },
        photos: { type: 'gallery', label: 'Photos' }
      },
      taxonomies: {
        sector: { label: 'Sector', terms: { civic: { label: 'Civic' }, homes: { label: 'Homes' } } },
        region: { label: 'Region', terms: {} }
      }
    }
  );
  if (mapping)
    s = run(s, {
      type: 'source.upsert',
      sourceId: 'projects',
      name: 'Projects source',
      adapter,
      collectionId: 'projects',
      config: { url: adapter === 'rest' ? 'https://api.example.com/projects' : 'https://blog.example.com' },
      mapping
    });
  return s;
}

describe.skipIf(!browserInstalled)(
  'the mapping of groupings, search settings and fields a sync never fills (#2169)',
  { timeout: 60_000 },
  () => {
    let browser: Browser;
    let script = '';
    const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

    beforeAll(async () => {
      [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
    }, 120_000);
    afterAll(async () => {
      await browser?.close();
    }, 60_000);

    const open = async (state: ProjectState): Promise<{ page: Page; errors: string[] }> => {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.setDefaultTimeout(5_000);
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route(`${SITE}/**`, (route) =>
        new URL(route.request().url()).pathname === '/app.js'
          ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
          : route.fulfill({
              contentType: 'text/html; charset=utf-8',
              body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.__project=${json(state)};${BRIDGE}</script><script src="/app.js"></script>`
            })
      );
      await page.goto(`${SITE}/`);
      return { page, errors };
    };

    it('offers a box for each grouping and search setting, the new text formats, and says which fields a sync never fills', async () => {
      const { page, errors } = await open(project());
      for (const name of [
        'Sector',
        'Region',
        'Search title',
        'Search description',
        'Canonical address',
        'Hidden from search engines',
        'Client'
      ])
        expect(await page.getByLabel(name, { exact: true }).isEnabled()).toBe(true);
      const formats = await page.getByLabel('Text is written in').locator('option').allTextContents();
      expect(formats).toEqual(expect.arrayContaining(['Sanity Portable Text', 'Strapi Blocks']));
      // Never offered as a box to type in: what a sync does with it is said beside it, and Tab still reaches it.
      const lead = page.getByLabel('Lead', { exact: true });
      expect(await lead.isEditable()).toBe(false);
      await lead.focus();
      expect(
        await lead.evaluate((el) => el === (el as unknown as { ownerDocument: { activeElement: unknown } }).ownerDocument.activeElement)
      ).toBe(true);
      expect(await lead.getAttribute('placeholder')).toBe('Not synced');
      expect(await page.locator(`[id="${await lead.getAttribute('aria-describedby')}"]`).textContent()).toBe(
        'A sync doesn’t fill in links to other entries.'
      );
      expect(await page.getByLabel('Photos', { exact: true }).isEditable()).toBe(false);
      // Typed into, a grouping and a search setting are part of what is saved, and the Test shows what they read.
      await page.getByLabel('Address', { exact: true }).fill('https://api.example.com/projects');
      await page.getByLabel('Sector', { exact: true }).fill('sectors');
      await page.getByLabel('Hidden from search engines', { exact: true }).fill('hidden');
      await page.evaluate((r) => ((globalThis as unknown as { __results: unknown[] }).__results = [r]), {
        ok: true,
        raw: [{ id: 1, title: 'Library', sectors: ['Civic'], hidden: false }],
        records: [{ externalId: '1', title: 'Library', authors: ['Chloé Rive', 'Kamal Bose'], terms: { sector: ['civic'] } }],
        total: 1,
        created: 1,
        updated: 0,
        unchanged: 0,
        unpublished: 0,
        removed: 0,
        kept: 0
      });
      await page.getByTestId('source-test').click();
      const row = (name: string) => page.locator('table.sd-entry tr').filter({ has: page.getByRole('rowheader', { name, exact: true }) });
      await expect.poll(() => row('Sector').count()).toBe(1);
      // Detail, value, then the path it was read from (#6233).
      expect(await row('Sector').textContent()).toBe('SectorCivicsectors');
      // Its byline, every name in order (#6184).
      expect(await row('Author').textContent()).toContain('Chloé Rive, Kamal Bose');
      expect(await row('Hidden from search engines').textContent()).toBe('Hidden from search enginesNohidden');
      // A field a sync never fills is said to be one, not an empty detail of this entry.
      expect(await row('Lead').textContent()).toBe('LeadNot syncedNot read');
      // What was tested is the mapping typed.
      const tested = (await page.evaluate('window.__tested')) as Array<{ mapping?: Record<string, unknown> }>;
      expect(tested.map((d) => d.mapping)).toEqual([{ noindex: 'hidden', terms: { sector: 'sectors' } }]);
      expect(errors).toEqual([]);
      await page.close();
    });

    it('names each text format once, as HTML and Markdown, the kind’s default first (#4202)', async () => {
      const { page, errors } = await open(project());
      const format = page.getByLabel('Text is written in');
      const formats = () => format.locator('option').allTextContents();
      const all = ['HTML', 'Markdown', 'Contentful Rich Text', 'Sanity Portable Text', 'Strapi Blocks'];
      // A REST source has no format of its own: its text is plain text unless another is chosen.
      expect(await formats()).toEqual(['Plain text', ...all]);
      await page.getByLabel('Kind of source').selectOption({ label: 'WordPress' });
      expect(await formats()).toEqual(['As the source writes it (HTML)', 'Plain text', ...all]);
      expect(errors).toEqual([]);
      await page.close();
    });

    it('folds away the boxes a kind reads by default, says so, and opens them for the author’s own value or a detail a Test found empty (#4203)', async () => {
      const { page, errors } = await open(project());
      const fold = page.getByTestId('source-defaults');
      const opened = () => fold.evaluate((el) => (el as unknown as { open: boolean }).open);
      const seen = (name: string) => page.getByLabel(name, { exact: true }).isVisible();
      // A REST source's defaults cover only the ID, title and address: every box shows, as before.
      expect(await fold.count()).toBe(0);
      expect(await seen('Published')).toBe(true);
      expect(await seen('Title')).toBe(true);
      await page.getByLabel('Kind of source').selectOption({ label: 'WordPress' });
      expect(await opened()).toBe(false);
      for (const name of ['ID', 'Title', 'Published', 'Text', 'Text is written in']) expect(await seen(name)).toBe(false);
      expect(await page.getByTestId('source-defaults-used').textContent()).toBe(
        'WordPress’s defaults are used for ID, Title, Address (slug), Published, Updated, Draft, Author, Excerpt, Featured image address, Featured image alt text, Text and the format of the text, unless changed below.'
      );
      // What has no default stays in view: search settings, groupings and the collection's own fields.
      for (const name of ['Search title', 'Sector', 'Client']) expect(await seen(name)).toBe(true);
      // Opened, each box shows the default it uses; closed again, it stays closed.
      await fold.locator('summary').click();
      expect(await page.getByLabel('Published', { exact: true }).getAttribute('placeholder')).toBe('date');
      await fold.locator('summary').click();
      expect(await opened()).toBe(false);
      // Sanity has defaults for some details only: the rest are in view, saying they are not read.
      await page.getByLabel('Kind of source').selectOption({ label: 'Sanity' });
      expect(await opened()).toBe(false);
      expect(await seen('Published')).toBe(false);
      expect(await seen('Author')).toBe(true);
      expect(await page.getByLabel('Author', { exact: true }).getAttribute('placeholder')).toBe('Not read');
      // A Test that finds nothing where a folded box reads opens them, though they were closed.
      await page.getByLabel('Kind of source').selectOption({ label: 'WordPress' });
      await page.getByLabel('Site address', { exact: true }).fill('https://blog.example.com');
      await page.evaluate((r) => ((globalThis as unknown as { __results: unknown[] }).__results = [r]), {
        ok: true,
        raw: [{ id: 1, title: 'Library', slug: 'library' }],
        records: [{ externalId: '1', title: 'Library', slug: 'library' }],
        total: 1,
        created: 1,
        updated: 0,
        unchanged: 0,
        unpublished: 0,
        removed: 0,
        kept: 0
      });
      await page.getByTestId('source-test').click();
      await expect.poll(opened).toBe(true);
      expect(await seen('Published')).toBe(true);
      // Closed again, the sample's way to a folded box opens them and ends at the box.
      await fold.locator('summary').click();
      expect(await opened()).toBe(false);
      // The record's details are a fold under its story (#6233).
      await page.locator('details.sd-fields > summary').first().click();
      await page.getByRole('button', { name: 'title: change where Title is read from' }).click();
      expect(await opened()).toBe(true);
      const title = page.getByLabel('Title', { exact: true });
      expect(await title.isVisible()).toBe(true);
      expect(
        await title.evaluate((el) => el === (el as unknown as { ownerDocument: { activeElement: unknown } }).ownerDocument.activeElement)
      ).toBe(true);
      expect(errors).toEqual([]);
      await page.close();
    });

    it('shows the folded boxes open when one holds a path the author saved (#4203)', async () => {
      const { page, errors } = await open(project({ excerpt: 'summary' }, 'wordpress'));
      const fold = page.getByTestId('source-defaults');
      expect(await fold.evaluate((el) => (el as unknown as { open: boolean }).open)).toBe(true);
      const excerpt = page.getByLabel('Excerpt', { exact: true });
      const opened = () => fold.evaluate((el) => (el as unknown as { open: boolean }).open);
      expect(await excerpt.inputValue()).toBe('summary');
      expect(await page.getByLabel('Published', { exact: true }).isVisible()).toBe(true);
      // A Test that fails on the records it read leaves it open, and cleared to type another, the box stays in view.
      await page.evaluate((r) => ((globalThis as unknown as { __results: unknown[] }).__results = [r]), {
        ok: false,
        message: '“Projects source” could not be tested: record 1 has no title at title.',
        raw: [{ id: 1, name: 'Library' }]
      });
      await page.getByTestId('source-test').click();
      await expect.poll(() => page.evaluate('window.__tested.length')).toBe(1);
      await excerpt.fill('');
      expect(await opened()).toBe(true);
      await excerpt.fill('lede');
      // Closed, then changed under a kind that shows the box, it is shown open again back under WordPress.
      await fold.locator('summary').click();
      await expect.poll(opened).toBe(false);
      await page.getByLabel('Kind of source').selectOption({ label: 'Sanity' });
      await page.getByLabel('Excerpt', { exact: true }).fill('teaser');
      await page.getByLabel('Kind of source').selectOption({ label: 'WordPress' });
      await expect.poll(opened).toBe(true);
      expect(await excerpt.inputValue()).toBe('teaser');
      expect(errors).toEqual([]);
      await page.close();
    });

    it('folds only what each kind has a default for, and keeps the author’s opening for its kind (#4203)', async () => {
      const { page, errors } = await open(project());
      const fold = page.getByTestId('source-defaults');
      const opened = () => fold.evaluate((el) => (el as unknown as { open: boolean }).open);
      const seen = (name: string) => page.getByLabel(name, { exact: true }).isVisible();
      const kind = (label: string) => page.getByLabel('Kind of source').selectOption({ label });
      await kind('GraphQL API');
      expect(await fold.count()).toBe(0);
      expect(await seen('Published')).toBe(true);
      // Contentful has a text format of its own; Strapi has none, so its format stays in view.
      await kind('Contentful');
      expect([await seen('Published'), await seen('Text is written in'), await seen('Author')]).toEqual([false, false, true]);
      await kind('Strapi');
      expect([await seen('Published'), await seen('Text is written in'), await seen('Author')]).toEqual([false, true, true]);
      // Opened for WordPress, it opens again for WordPress, not for another kind.
      await kind('WordPress');
      await fold.locator('summary').click();
      expect(await opened()).toBe(true);
      await kind('Sanity');
      await expect.poll(opened).toBe(false);
      await kind('WordPress');
      await expect.poll(opened).toBe(true);
      expect(errors).toEqual([]);
      await page.close();
    });

    it('opens the folded boxes when a Test fails on the records it read (#4203)', async () => {
      const { page, errors } = await open(project());
      await page.getByLabel('Kind of source').selectOption({ label: 'WordPress' });
      const fold = page.getByTestId('source-defaults');
      expect(await fold.evaluate((el) => (el as unknown as { open: boolean }).open)).toBe(false);
      await page.getByLabel('Site address', { exact: true }).fill('https://blog.example.com');
      await page.evaluate((r) => ((globalThis as unknown as { __results: unknown[] }).__results = [r]), {
        ok: false,
        message: '“Projects source” could not be tested: record 1 has no title at title.',
        raw: [{ id: 1, name: 'Library' }]
      });
      await page.getByTestId('source-test').click();
      await expect.poll(() => fold.evaluate((el) => (el as unknown as { open: boolean }).open)).toBe(true);
      expect(errors).toEqual([]);
      await page.close();
    });

    it('shows a REST source saved as plain text as Plain text, tests it as saved, and tests another format chosen (#4202)', async () => {
      const { page, errors } = await open(project({ title: 'name', bodyFormat: 'text' }));
      const format = page.getByLabel('Text is written in');
      expect(await format.locator('option:checked').textContent()).toBe('Plain text');
      const failed = { ok: false, message: '“Projects source” could not be tested: the source could not be read.' };
      await page.evaluate((r) => ((globalThis as unknown as { __results: unknown[] }).__results = [r, r]), failed);
      const test = page.getByTestId('source-test');
      await test.click();
      await expect.poll(() => page.evaluate('window.__tested.length')).toBe(1);
      // Chosen, another format shows as itself and is what the next Test reads.
      await format.selectOption({ label: 'Markdown' });
      expect(await format.locator('option:checked').textContent()).toBe('Markdown');
      await test.click();
      await expect.poll(() => page.evaluate('window.__tested.length')).toBe(2);
      const tested = (await page.evaluate('window.__tested')) as Array<{ mapping?: Record<string, unknown> }>;
      expect(tested.map((d) => d.mapping?.bodyFormat)).toEqual(['text', 'markdown']);
      expect(errors).toEqual([]);
      await page.close();
    });

    it('says at Site address what is wrong with it and what a usable one looks like, and tests nothing until it is put right (#4202)', async () => {
      const { page, errors } = await open(project());
      await page.getByLabel('Kind of source').selectOption({ label: 'WordPress' });
      const address = page.getByLabel('Site address', { exact: true });
      const test = page.getByTestId('source-test');
      const status = page.getByTestId('source-status');
      await address.fill('not-a-url');
      // Said in the footer at once, and Test waits for it; the field says nothing while it is being typed.
      expect(await status.textContent()).toBe('Correct the site address to test the settings.');
      expect(await test.isDisabled()).toBe(true);
      expect(await address.getAttribute('aria-invalid')).toBeNull();
      // The footer's link marks it, though it was never left.
      await page.getByRole('button', { name: 'Correct the site address' }).dispatchEvent('click');
      expect(await address.getAttribute('aria-invalid')).toBe('true');
      const said = async () => page.locator(`[id="${(await address.getAttribute('aria-describedby'))!.split(' ')[0]}"]`).textContent();
      expect(await said()).toBe('This address cannot be read. A usable one is a full web address, such as https://blog.example.com.');
      // Left with another problem, it says that one.
      await address.fill('https://blog.example.com/#top');
      await address.press('Tab');
      expect(await said()).toBe(
        'This address has a # part, which a server never reads. A usable one is a full web address, such as https://blog.example.com.'
      );
      // The footer's link takes the person to it.
      await page.getByRole('button', { name: 'Correct the site address' }).click();
      expect(
        await address.evaluate((el) => el === (el as unknown as { ownerDocument: { activeElement: unknown } }).ownerDocument.activeElement)
      ).toBe(true);
      // Put right, it is no longer marked, and Test asks the source.
      await address.fill('https://blog.example.com');
      expect(await address.getAttribute('aria-invalid')).toBeNull();
      expect(await test.isEnabled()).toBe(true);
      await page.evaluate((r) => ((globalThis as unknown as { __results: unknown[] }).__results = [r]), {
        ok: false,
        message: '“Projects source” could not be tested: the source could not be read.'
      });
      await test.click();
      await expect.poll(() => page.evaluate('window.__tested.length')).toBe(1);
      const tested = (await page.evaluate('window.__tested')) as Array<{ config: Record<string, unknown> }>;
      expect(tested[0].config).toMatchObject({ url: 'https://blog.example.com' });
      expect(errors).toEqual([]);
      await page.close();
    });

    it('starts a script from the collection’s own fields and groupings, and shows their keys and the helpers beside it (#3049)', async () => {
      const { page, errors } = await open(project());
      await page.getByRole('radio', { name: 'By a script you write' }).check();
      const script = await page.locator('.sd-script .cm-content').innerText();
      expect(script).toContain('client: item.client, // Client (text)');
      expect(script).toContain('sector: item.sector, // Sector: a list of term IDs');
      // A field a sync never fills is not offered.
      expect(script).not.toContain('lead:');
      const ref = page.getByTestId('source-script-reference');
      await ref.locator('summary').click();
      const fields = await ref.getByRole('list', { name: 'Fields, under values' }).innerText();
      expect(fields).toContain('client Client (text)');
      expect(fields).toContain('lead Lead (links to entries) A sync doesn’t fill in links to other entries.');
      expect(await ref.getByRole('list', { name: 'Groupings, under terms' }).innerText()).toContain('sector Sector: civic, homes');
      const helpers = await ref.getByRole('list', { name: 'Helpers' }).innerText();
      expect(helpers).toContain('export async function fetchAll(helpers)');
      expect(helpers).toContain('helpers.fetchJson(');
      expect(errors).toEqual([]);
      await page.close();
    });

    it('reads a list field’s rows from the list, key and cells typed for it, and shows them in a Test (#2942)', async () => {
      const s = project();
      s.collections.projects.settings.fields!.crew = {
        type: 'list',
        label: 'Crew',
        itemLabel: 'Member',
        fields: {
          name: { type: 'string', label: 'Name', default: '' },
          role: { type: 'string', label: 'Role', default: '' },
          type: { type: 'string', label: 'Kind', default: '' }
        },
        default: []
      } as never;
      const { page, errors } = await open(s);
      await page.getByLabel('Address', { exact: true }).fill('https://api.example.com/projects');
      const list = page.getByLabel('Crew', { exact: true });
      expect(await list.isEditable()).toBe(true);
      await list.fill('acf.crew');
      const said = async () => page.locator(`[id="${await list.getAttribute('aria-describedby')}"]`).textContent();
      expect(await said()).toBe('Say where at least one cell is read in a row.');
      await page.getByLabel('Each Member’s key', { exact: true }).fill('key');
      await page.getByLabel('Member › Name', { exact: true }).fill('full_name');
      expect(await said()).toMatch(/^The list in each record its rows are made from/);
      await page.evaluate((r) => ((globalThis as unknown as { __results: unknown[] }).__results = [r]), {
        ok: true,
        raw: [
          {
            id: 1,
            title: 'Library',
            acf: {
              crew: [
                { key: 'a', full_name: 'Ada' },
                { key: 'b', full_name: 'Grace' }
              ]
            }
          }
        ],
        records: [
          {
            externalId: '1',
            title: 'Library',
            values: {
              crew: [
                { id: 'i_a', name: 'Ada', role: '', type: 'image' },
                { id: 'i_b', name: 'Grace', role: '', type: '' }
              ]
            }
          }
        ],
        total: 1,
        created: 1,
        updated: 0,
        unchanged: 0,
        unpublished: 0,
        removed: 0,
        kept: 0
      });
      await page.getByTestId('source-test').click();
      const row = page.locator('table.sd-entry tr').filter({ has: page.getByRole('rowheader', { name: 'Crew', exact: true }) });
      await expect.poll(() => row.count()).toBe(1);
      // A row whose cell is called type is still a row, never a block of text.
      expect(await row.textContent()).toBe('Crew2 rowsAda, imageGraceacf.crew');
      expect(await row.locator('.sd-entry-rows li').allTextContents()).toEqual(['Ada, image', 'Grace']);
      const tested = (await page.evaluate('window.__tested')) as Array<{ mapping?: Record<string, unknown> }>;
      expect(tested.map((d) => d.mapping)).toEqual([
        { values: { crew: { path: 'acf.crew', rowId: 'key', fields: { name: 'full_name' } } } }
      ]);
      expect(errors).toEqual([]);
      await page.close();
    });

    it('shows a cell saved for a list that no longer has it, so it can be cleared (#2942)', async () => {
      const s = project({
        externalId: 'id',
        title: 'title',
        values: { crew: { path: 'acf.crew', rowId: 'key', fields: { name: 'full_name', nickname: 'nick' } } }
      });
      s.collections.projects.settings.fields!.crew = {
        type: 'list',
        label: 'Crew',
        itemLabel: 'Member',
        fields: { name: { type: 'string', label: 'Name', default: '' } },
        default: []
      } as never;
      const { page, errors } = await open(s);
      expect(await page.getByLabel('Member › Name', { exact: true }).inputValue()).toBe('full_name');
      const stale = page.getByLabel('Crew › nickname (a cell the list no longer has)', { exact: true });
      expect(await stale.inputValue()).toBe('nick');
      expect(await page.locator(`[id="${await stale.getAttribute('aria-describedby')}"]`).textContent()).toBe(
        'Clear it, or add it to the list again.'
      );
      await stale.fill('');
      expect(await stale.count()).toBe(0);
      expect(errors).toEqual([]);
      await page.close();
    });

    it('keeps a path saved for a field that became one a sync never fills, so it can be cleared', async () => {
      // Saved while Client held text; its kind changed since: the box keeps what was saved, and says to clear it.
      const changed = project({ externalId: 'id', title: 'title', values: { client: 'client' } });
      changed.collections.projects.settings.fields!.client = { type: 'gallery', label: 'Client', default: [] } as never;
      const { page, errors } = await open(changed);
      const client = page.getByLabel('Client', { exact: true });
      expect(await client.isEnabled()).toBe(true);
      expect(await client.inputValue()).toBe('client');
      expect(await page.locator(`[id="${await client.getAttribute('aria-describedby')}"]`).textContent()).toBe(
        'A sync doesn’t bring a gallery’s photos in. Clear it.'
      );
      await client.fill('');
      expect(await client.isEditable()).toBe(false);
      expect(errors).toEqual([]);
      await page.close();
    });
    it('leaves Address (slug) out of the sample of a collection with no page for each entry (#3150)', async () => {
      const result = {
        ok: true,
        raw: [{ id: 1, title: 'Library' }],
        records: [{ externalId: '1', title: 'Library' }],
        total: 1,
        created: 1,
        updated: 0,
        unchanged: 0,
        unpublished: 0,
        removed: 0,
        kept: 0
      };
      const sampled = async (pages?: { detail: boolean; archive: boolean }) => {
        const s = project();
        if (pages) s.collections.projects.settings.pages = pages;
        const { page, errors } = await open(s);
        await page.getByLabel('Address', { exact: true }).fill('https://api.example.com/projects');
        await page.getByLabel('Address (slug)', { exact: true }).fill('slug');
        await page.evaluate((r) => ((globalThis as unknown as { __results: unknown[] }).__results = [r]), result);
        await page.getByTestId('source-test').click();
        await expect.poll(() => page.locator('table.sd-entry').count()).toBeGreaterThan(0);
        const out = {
          rows: await page.locator('table.sd-entry').first().getByRole('rowheader').allTextContents(),
          // What a record's head says it is missing (#6233).
          flagged: await page.locator('.sd-rec-gaps').allTextContents(),
          errors
        };
        await page.close();
        return out;
      };
      // With entry pages the unread slug is an empty detail; without them it is neither a row nor a warning.
      const routed = await sampled();
      expect(routed.rows).toContain('Address (slug)');
      const listOnly = await sampled({ detail: false, archive: false });
      expect(listOnly.rows).not.toContain('Address (slug)');
      expect(listOnly.rows).toContain('Title');
      expect(listOnly.flagged.join(' ')).not.toMatch(/slug/i);
      expect(listOnly.errors).toEqual([]);
    });
  }
);
