/**
 * An entry's list field in the Content form (#2940): rows shown in the list editor, added, filled in, moved and removed,
 * each change sent as the list's whole new value under a name for its undo step, and quick changes building on one
 * another. The real EntryValueFields run in a real browser with a stand-in for the form's `set`.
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
const SITE = 'http://entry-list.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { EntryValueFields } from ${src('renderer/src/panels/EntryValueFields')};`,
  'window.sets = []; window.hold = false;',
  'window.mount = (state, readOnly) => {',
  '  const collection = state.collections.services; const entry = collection.entries.en_paint;',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(EntryValueFields, { state, collection, entry, readOnly, set: (name, value, label) => { window.sets.push([name, value, label]); return window.hold === 'refuse' ? Promise.resolve(false) : window.hold ? new Promise(() => {}) : true; }, refuse: () => false })));",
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
        name: 'entry-list',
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

const FIELD = (extra: Record<string, unknown> = {}) => ({
  type: 'list',
  label: 'Questions',
  itemLabel: 'Question',
  titleField: 'question',
  fields: {
    question: { type: 'string', label: 'Question', ...extra },
    minutes: { type: 'number', label: 'Minutes' }
  }
});

/** Services with a list of questions, and one service holding `rows`. */
function site(rows: unknown[], extra: Record<string, unknown> = {}): ProjectState {
  const ops: EditOperation[] = [
    {
      type: 'collection.create',
      collectionId: 'services',
      kind: 'structured',
      name: 'Services',
      singularName: 'Service',
      fields: { faqs: FIELD(extra) }
    } as unknown as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'services',
      entryId: 'en_paint',
      title: 'Painting',
      draft: false,
      values: { faqs: rows }
    } as unknown as EditOperation
  ];
  return run(createStarterState('business', 'Harbour Studio', false), ...ops);
}
const ROWS = [
  { id: 'i_a', question: 'What does it cost?' },
  { id: 'i_b', question: 'How long does it take?' },
  { id: 'i_c', question: 'Do you travel?' }
];
type Sent = [string, Array<{ id: string; question: string }>, string];

describe.skipIf(!browserInstalled)("an entry's list in the Content form (#2940)", { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const mount = (state: ProjectState, readOnly = false) =>
    page.evaluate(([s, ro]) => (globalThis as unknown as { mount(s: unknown, ro: boolean): void }).mount(s, ro as boolean), [
      state,
      readOnly
    ] as unknown as [unknown, boolean]);
  const sets = () => page.evaluate(() => (globalThis as unknown as { sets: unknown[] }).sets) as Promise<Sent[]>;
  const hold = (how: boolean | 'refuse' = true) => page.evaluate((h) => ((globalThis as unknown as { hold: unknown }).hold = h), how);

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

  it('shows each row, and adds one at the end as one named change', async () => {
    await mount(site(ROWS));
    const html = await page.locator('[data-testid="entry-list-faqs"]').innerText();
    expect(html).toContain('What does it cost?');
    expect(html).toContain('Do you travel?');
    await page.getByRole('button', { name: /Add question/i }).click();
    const [sent] = await sets();
    expect(sent[0]).toBe('faqs');
    expect(sent[1].map((r) => r.id).slice(0, 3)).toEqual(['i_a', 'i_b', 'i_c']);
    expect(sent[1]).toHaveLength(4);
    expect(sent[2]).toBe('Add a question to questions (Painting)');
  });

  it('names a change to an untitled entry’s field as the lists name the entry, “Untitled”', async () => {
    const state = site(ROWS);
    state.collections.services.entries.en_paint.title = '  ';
    await mount(state);
    await page.getByRole('button', { name: 'Remove Do you travel?' }).click();
    expect((await sets())[0][2]).toBe('Remove a question from questions (Untitled)');
  });

  it('scrolls a newly added row into view and focuses its first field (#4194)', async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ id: `i_${i}`, question: `Question ${i}` }));
    await page.addStyleTag({ content: '#root { height: 400px; overflow-y: auto; }' });
    // A required list keeps the new row staged in the form, so it lands at once.
    await mount(site(many, { required: true }));
    // Some rows above are open, some closed.
    await page.locator('#list-head-i_2').click();
    await page.getByRole('button', { name: /Add question/i }).click();
    const field = page.locator('.list-editor-body:not([hidden])').getByRole('textbox', { name: /^Question/ });
    await field.waitFor();
    await expect
      .poll(() =>
        page.evaluate(
          "document.activeElement === document.querySelector('.list-editor-body:not([hidden]) input, .list-editor-body:not([hidden]) textarea')"
        )
      )
      .toBe(true);
    await expect
      .poll(() =>
        page.evaluate(
          `(() => { const root = document.getElementById('root').getBoundingClientRect();
            const r = document.querySelector('.list-editor-body:not([hidden])').getBoundingClientRect();
            return r.top >= root.top - 1 && r.bottom <= root.bottom + 1; })()`
        )
      )
      .toBe(true);
  });

  it('lets each row title follow its own text direction (#3124)', async () => {
    await mount(site(ROWS));
    const names = page.locator('.list-editor-name');
    await names.first().waitFor();
    expect(await names.count()).toBe(3);
    expect(await page.locator('.list-editor-name[dir="auto"]').count()).toBe(3);
  });

  it('moves, removes and edits a row by its own ID, each as one named change', async () => {
    await mount(site(ROWS));
    await page.getByRole('button', { name: 'Move What does it cost? down' }).click();
    await page.getByRole('button', { name: 'Remove Do you travel?' }).click();
    const [moved, removed] = await sets();
    expect(moved[1].map((r) => r.id)).toEqual(['i_b', 'i_a', 'i_c']);
    expect(moved[2]).toBe('Move a question in questions (Painting)');
    expect(removed[1].map((r) => r.id)).toEqual(['i_a', 'i_b']);
    expect(removed[2]).toBe('Remove a question from questions (Painting)');
    await page.locator('#list-head-i_b').click();
    const question = page.getByLabel('Question', { exact: true }).first();
    await question.fill('How long?');
    await question.press('Tab');
    const edited = (await sets()).at(-1)!;
    expect(edited[1].find((r) => r.id === 'i_b')?.question).toBe('How long?');
    expect(edited[1].find((r) => r.id === 'i_a')?.question).toBe('What does it cost?');
    expect(edited[2]).toBe('Change a question in questions (Painting)');
  });

  it('builds each quick removal on the last one sent, so none is lost', async () => {
    await mount(site(ROWS));
    // The first change has not landed when the second is made.
    await hold();
    await page.getByRole('button', { name: 'Remove What does it cost?' }).click();
    await page.getByRole('button', { name: 'Remove Do you travel?' }).click();
    const [first, second] = await sets();
    expect(first[1].map((r) => r.id)).toEqual(['i_b', 'i_c']);
    expect(second[1].map((r) => r.id)).toEqual(['i_b']);
  });

  it('keeps a new row to be filled in until its required cell has words, then saves it with the list', async () => {
    await mount(site(ROWS, { required: true }));
    await page.getByRole('button', { name: /Add question/i }).click();
    expect(await sets()).toEqual([]);
    // The new row is open, its Question a wrapping text box (#3036).
    const fields = page.locator('.list-editor-body:not([hidden])').getByRole('textbox', { name: /^Question/ });
    await fields.fill('Is there a warranty?');
    await fields.press('Tab');
    const [saved] = await sets();
    expect(saved[1].map((r) => r.question)).toEqual([
      'What does it cost?',
      'How long does it take?',
      'Do you travel?',
      'Is there a warranty?'
    ]);
    expect(saved[2]).toBe('Add a question to questions (Painting)');
  });

  it('offers no row to add at the most a field holds', async () => {
    const many = Array.from({ length: 50 }, (_, i) => ({
      id: `i_r${i}`,
      question: `Question ${i}`
    }));
    await mount(site(many));
    await expect(page.getByRole('button', { name: /Add question/i }).getAttribute('aria-disabled')).resolves.toBe('true');
    await page.getByRole('button', { name: /Add question/i }).click({ force: true });
    expect(await sets()).toEqual([]);
  });

  it('keeps a row the engine refused where it was, filled in, to be corrected', async () => {
    await mount(site(ROWS, { required: true }));
    await hold('refuse');
    await page.getByRole('button', { name: /Add question/i }).click();
    const fields = page.locator('.list-editor-body:not([hidden])').getByRole('textbox', { name: /^Question/ });
    await fields.fill('Too long a question');
    await fields.press('Tab');
    expect(await sets()).toHaveLength(1);
    // Refused: the row is still there with its words, and a later fix saves it again.
    await expect(fields.inputValue()).resolves.toBe('Too long a question');
    expect(await page.getByRole('button', { name: /Remove Too long a question/ }).count()).toBe(1);
  });

  it("lets a list that is not the viewer's to change be read but not changed", async () => {
    await mount(site(ROWS), true);
    expect(await page.locator('[data-testid="entry-list-faqs"]').innerText()).toContain('What does it cost?');
    // Dragging a row to another place asks for nothing.
    await page
      .locator('#list-head-i_a')
      .dragTo(page.locator('#list-head-i_c'), { force: true })
      .catch(() => undefined);
    await page
      .getByRole('button', { name: /Add question/i })
      .click({ force: true })
      .catch(() => undefined);
    await page
      .getByRole('button', { name: 'Remove What does it cost?' })
      .click({ force: true })
      .catch(() => undefined);
    expect(await sets()).toEqual([]);
  });
});
