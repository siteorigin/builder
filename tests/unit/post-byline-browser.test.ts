/**
 * A post's byline and the site's authors in Content (#4331), in a real browser over a stand-in for main that applies
 * each batch as the project does: the writer's Byline picks an author, adds a new one with their credit in one change,
 * writes a name out for one post, moves, renames, removes and clears credits, and sets who new posts are credited to;
 * the Authors dialog adds and edits authors and removes one with every post crediting them credited to someone else
 * in the same change.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://post-byline.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { applyOperations } from ${src('pipeline/apply')};`,
  `import { PostWriter } from ${src('renderer/src/panels/PostWriter')};`,
  `import { PostInspectorHost } from ${src('renderer/src/lib/post-inspector')};`,
  `import { AuthorsManager } from ${src('renderer/src/panels/AuthorsManager')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  'function Editor() {',
  '  const [authors, setAuthors] = useState(false);',
  '  window.openAuthors = () => flushSync(() => setAuthors(true));',
  '  return h("div", null, h("div", { id: "writer" }, h(PostWriter, { hidden: false }), h(PostInspectorHost)), authors && h(AuthorsManager, { onClose: () => setAuthors(false) }));',
  '}',
  // Main as the editor meets it: each batch applied as the project applies it, or refused with the project's words.
  'const main = { state: null, revision: 1, sent: [], held: null };',
  'window.mainApply = (batch) => {',
  '  main.sent.push(batch);',
  "  if (batch.expectedRevision !== undefined && batch.expectedRevision !== main.revision) return Promise.resolve({ ok: false, revision: main.revision, error: { code: 'STALE_REVISION', message: 'stale', recoverable: true } });",
  '  let next;',
  "  try { next = applyOperations(main.state, batch.operations).state; } catch (e) { return Promise.resolve({ ok: false, revision: main.revision, error: { code: 'REFUSED', message: e.message } }); }",
  '  main.state = next;',
  '  main.revision++;',
  '  const revision = main.revision;',
  '  const show = () => flushSync(() => { const s = useStore.getState().snapshot; if (s.revision < revision) useStore.setState({ snapshot: { ...s, state: next, revision } }); });',
  // Held (`held` a list) until the test lets this window hear of it, as main may tell it late while it is busy.
  '  if (main.held) main.held.push(show); else setTimeout(show, 0);',
  '  return Promise.resolve({ ok: true, revision, results: batch.operations.map(() => ({})) });',
  '};',
  'window.mount = (state) => {',
  '  main.state = state;',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: { collectionId: 'posts', entryId: 'en_spring' }, postView: 'write'",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(Editor)));",
  '};',
  'window.so = {',
  '  main,',
  '  last: () => main.sent.at(-1)?.operations ?? null,',
  // A change made elsewhere (another writer in a live session, another window): applied in main at once, its copy
  // reaching this window `lag` ms later.
  '  elsewhere: ([ops, lag]) => { const next = applyOperations(main.state, ops).state; main.state = next; main.revision++; const revision = main.revision; setTimeout(() => flushSync(() => { const s = useStore.getState().snapshot; if (s.revision < revision) useStore.setState({ snapshot: { ...s, state: next, revision } }); }), lag ?? 0); },',
  '  credits: (id) => main.state.collections.posts.entries[id ?? "en_spring"].authors ?? null,',
  '  defaultAuthor: () => main.state.collections.posts.settings.defaultAuthorId ?? null,',
  '  authors: () => Object.fromEntries(Object.values(main.state.authors?.authors ?? {}).map((a) => [a.name, a])),',
  // What the toolbar and an export are told is not saved yet, and the post open in the writer.
  '  unsaved: () => { const s = useStore.getState(); return { drafting: s.drafting, refusal: s.checkRefusal ?? null, back: s.checkRefusalShown }; },',
  "  open: (id) => flushSync(() => useStore.setState({ post: { collectionId: 'posts', entryId: id } })),",
  '};'
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'on' ? () => {} : path === 'project.apply' ? window.mainApply(...args) : Promise.resolve(undefined))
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
        name: 'post-byline',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The writer did not bundle');
  return chunk.code;
}

const ANA = 'au_ana1';
const SAM = 'au_sam1';
const OLD = 'au_old1';

/** A blog with two writing authors and a retired one, a draft to write and another post crediting Ana. */
const site = (): ProjectState =>
  applyOperations(createStarterState('blank', 'Harbour Notes', false), [
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'author.create', authorId: ANA, name: 'Ana Ruiz', role: 'Editor' },
    { type: 'author.create', authorId: SAM, name: 'Sam Lee' },
    { type: 'author.create', authorId: OLD, name: 'Olga Hart', retired: true },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_spring', title: 'Spring classes', draft: true, authors: null },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_other',
      title: 'Other',
      draft: true,
      authors: [{ authorId: ANA }, { credit: 'Guest Writer' }]
    }
  ] as EditOperation[]).state;

type So = {
  main: { sent: Array<{ operations: EditOperation[]; expectedRevision?: number }>; revision: number; held: Array<() => void> | null };
  last(): EditOperation[] | null;
  elsewhere(arg: [EditOperation[], number?]): void;
  credits(id?: string): unknown;
  defaultAuthor(): string | null;
  authors(): Record<string, { id: string; name: string; role?: string; retired: boolean; avatar?: string | null }>;
  unsaved(): { drafting: number; refusal: string | null; back: boolean };
  open(id: string): void;
};

describe.skipIf(!browserInstalled)('a post’s byline and the site’s authors (#4331)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  const so = <T>(fn: (so: So, arg: unknown) => T, arg?: unknown) =>
    // oxlint-disable-next-line typescript/no-implied-eval -- the page runs this text as written
    page.evaluate(([body, arg]) => new Function('so', 'arg', `return (${body})(so, arg)`)((globalThis as unknown as { so: So }).so, arg), [
      fn.toString(),
      arg
    ] as const) as Promise<T>;
  const credits = (id?: string) => so((s, a) => s.credits(a as string | undefined), id);
  const elsewhere = (ops: EditOperation[], lag = 0) => so((s, a) => s.elsewhere(a as [EditOperation[], number]), [ops, lag]);
  const byline = () => page.getByRole('combobox', { name: 'Byline' });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const mount = async () => {
    await page.evaluate((state) => (globalThis as unknown as { mount(s: unknown): void }).mount(state), site());
    await page.locator('#writer .post-details:not(.post-seo, .post-translations) .section-head').click();
    await byline().waitFor({ state: 'visible' });
  };
  /** Waits for the byline to say `names`, in order, once the project's copy has arrived. */
  const shows = (names: string[]) => expect.poll(() => page.locator('.byline-credit .byline-text').allInnerTexts()).toEqual(names);

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('credits an author chosen by keyboard, offering only those who still write', async () => {
    await mount();
    await byline().focus();
    expect(await page.locator('[role="option"] .byline-option-name').allInnerTexts()).toEqual(['Ana Ruiz', 'Sam Lee']);
    expect(await page.locator('[role="option"] .byline-option-detail').allInnerTexts()).toEqual(['Editor']);
    await byline().fill('sa');
    await byline().press('Enter');
    await shows(['Sam Lee']);
    expect(await credits()).toEqual([{ authorId: SAM }]);
    // The retired author is not offered by name: typing it writes it out, or adds someone new.
    await byline().fill('Olga');
    expect(await page.getByRole('option').allInnerTexts()).toEqual(['Credit “Olga” on this post only', 'Add “Olga” to the site’s authors']);
    // An author already credited is not offered again.
    await byline().fill('');
    expect(await page.locator('[role="option"] .byline-option-name').allInnerTexts()).toEqual(['Ana Ruiz']);
  });

  it('adds a new author and credits them in one change', async () => {
    await mount();
    await byline().fill('Dee Lane');
    await page.getByRole('option', { name: 'Add “Dee Lane” to the site’s authors' }).click();
    await shows(['Dee Lane']);
    const ops = (await so((s) => s.last())) as Array<{ type: string; authorId?: string; authors?: unknown; name?: string }>;
    expect(ops.map((o) => o.type)).toEqual(['author.create', 'entry.update']);
    expect(ops[0].name).toBe('Dee Lane');
    expect(ops[1].authors).toEqual([{ authorId: ops[0].authorId }]);
    expect((await so((s) => s.authors()))['Dee Lane']).toMatchObject({ id: ops[0].authorId, retired: false });
  });

  it('writes a name out for one post, and moves, renames, removes and clears credits', async () => {
    await mount();
    await byline().fill('Guest  Writer');
    await byline().press('Enter');
    await shows(['Guest Writer']);
    await byline().fill('Ana');
    await byline().press('Enter');
    await shows(['Guest Writer', 'Ana Ruiz']);
    await byline().blur();
    await button('Move Ana Ruiz earlier').click();
    await shows(['Ana Ruiz', 'Guest Writer']);
    expect(await credits()).toEqual([{ authorId: ANA }, { credit: 'Guest Writer' }]);
    expect(await page.locator('.post-byline [role="status"]').innerText()).toBe('Ana Ruiz moved to place 1 of 2.');
    // A name written out is renamed in place; an author's is not (their name is the directory's).
    expect(await button('Rename Ana Ruiz').count()).toBe(0);
    await button('Rename Guest Writer').click();
    await page.getByRole('textbox', { name: 'Rename Guest Writer' }).fill('The Harbour Trust');
    await page.getByRole('textbox', { name: 'Rename Guest Writer' }).press('Enter');
    await shows(['Ana Ruiz', 'The Harbour Trust']);
    // The same name twice is never added by Enter alone: nothing is chosen for it, why is said beside the field, and
    // nothing is sent.
    const sent = await so((s) => s.main.sent.length);
    await byline().fill('the harbour  trust');
    expect(await byline().getAttribute('aria-activedescendant')).toBeNull();
    await byline().press('Enter');
    await expect.poll(() => page.locator('.post-byline .field-error').innerText()).toContain('is written out in this byline already');
    expect(await so((s) => s.main.sent.length)).toBe(sent);
    await byline().blur();
    await button('Remove Ana Ruiz from the byline').click();
    await shows(['The Harbour Trust']);
    await button('Clear byline').click();
    await shows([]);
    expect(await credits()).toBeNull();
  });

  it('links a name written out to the one author by it, in place, and says when a name would be credited twice (#6847)', async () => {
    await mount();
    await elsewhere([
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', authors: [{ credit: 'Guest Writer' }, { credit: 'sam lee' }] }
    ]);
    await shows(['Guest Writer', 'sam lee']);
    // Only the name that is one author's offers a link: “Guest Writer” is no one in the directory.
    expect(await page.getByRole('button', { name: /author page$/ }).count()).toBe(1);
    await page.getByRole('button', { name: 'Link sam lee to Sam Lee’s author page' }).click();
    await expect.poll(() => credits()).toEqual([{ credit: 'Guest Writer' }, { authorId: SAM }]);
    await shows(['Guest Writer', 'Sam Lee']);
    await expect
      .poll(() => page.locator('.post-byline [role="status"]').innerText())
      .toBe('Sam Lee is credited from the site’s authors now.');
    // Sam typed again: writing the name out or adding an author by it each says it adds another, and Enter alone adds neither.
    const sent = await so((s) => s.main.sent.length);
    await byline().fill('SAM LEE');
    expect(await page.locator('[role="option"] .byline-option-name').allInnerTexts()).toEqual([
      'Credit “SAM LEE” on this post only',
      'Add “SAM LEE” to the site’s authors'
    ]);
    expect(await page.locator('[role="option"] .byline-option-note').allInnerTexts()).toEqual([
      'Adds a separate credit',
      'Adds another author by this name'
    ]);
    await byline().press('Enter');
    await expect
      .poll(() => page.locator('.post-byline .field-error').innerText())
      .toBe('“SAM LEE” is credited in this byline already. Choose from the list to add a separate credit, or clear the field.');
    expect(await byline().getAttribute('aria-invalid')).toBe('true');
    expect(await so((s) => s.main.sent.length)).toBe(sent);
    // Chosen on purpose, it is added.
    await byline().press('ArrowDown');
    await byline().press('ArrowDown');
    await byline().press('Enter');
    await shows(['Guest Writer', 'Sam Lee', 'SAM LEE']);
    expect(await byline().getAttribute('aria-invalid')).toBeNull();
  });

  it('never writes over a credit saved elsewhere meanwhile: the change is worked out again from the newer byline', async () => {
    await mount();
    await byline().fill('Guest Writer');
    await byline().press('Enter');
    await shows(['Guest Writer']);
    // Another writer adds a name, saved before this window hears of it.
    await elsewhere(
      [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', authors: [{ credit: 'Guest Writer' }, { credit: 'Kim Bay' }] }],
      300
    );
    await byline().fill('Pat Doe');
    await byline().press('Enter');
    await shows(['Guest Writer', 'Kim Bay', 'Pat Doe']);
    expect(await credits()).toEqual([{ credit: 'Guest Writer' }, { credit: 'Kim Bay' }, { credit: 'Pat Doe' }]);
    // A credit moved meanwhile is found where it is now, not where it was drawn.
    await elsewhere(
      [
        {
          type: 'entry.update',
          collectionId: 'posts',
          entryId: 'en_spring',
          authors: [{ credit: 'Kim Bay' }, { credit: 'Guest Writer' }, { credit: 'Pat Doe' }]
        }
      ],
      300
    );
    await byline().blur();
    await button('Remove Guest Writer from the byline').click();
    await shows(['Kim Bay', 'Pat Doe']);
    expect(await credits()).toEqual([{ credit: 'Kim Bay' }, { credit: 'Pat Doe' }]);
  });

  it('keeps a rename as typed until it is saved, and leaves an emptied one as it was', async () => {
    await mount();
    await byline().fill('Guest Writer');
    await byline().press('Enter');
    await byline().fill('Kim Bay');
    await byline().press('Enter');
    await shows(['Guest Writer', 'Kim Bay']);
    await byline().blur();
    await button('Rename Guest Writer').click();
    const field = page.getByRole('textbox', { name: 'Rename Guest Writer' });
    await field.fill('kim  bay');
    await field.press('Enter');
    // Refused beside the field it was typed in, which keeps the text.
    await expect.poll(() => field.getAttribute('aria-invalid')).toBe('true');
    expect(await field.inputValue()).toBe('kim  bay');
    await field.fill('');
    await field.press('Enter');
    await shows(['Guest Writer', 'Kim Bay']);
    await expect.poll(() => page.evaluate(`document.activeElement?.getAttribute('aria-label')`)).toBe('Rename Guest Writer');
    // Respelled elsewhere while a new name is typed: the newer spelling stays, and what was typed is said.
    await button('Rename Guest Writer').click();
    await field.fill('Guest Author');
    await elsewhere(
      [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', authors: [{ credit: 'Guest writer' }, { credit: 'Kim Bay' }] }],
      300
    );
    await field.press('Enter');
    await expect
      .poll(() => page.locator('.post-byline .field-error').innerText())
      .toBe('“Guest Writer” changed elsewhere while it was renamed, so “Guest Author” was not saved.');
    await shows(['Guest writer', 'Kim Bay']);
    // Clear takes only the byline as shown: a respelling saved before it is heard of stays.
    await elsewhere(
      [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', authors: [{ credit: 'Guest WRITER' }, { credit: 'Kim Bay' }] }],
      300
    );
    await page.getByRole('button', { name: 'Clear byline' }).click();
    await expect
      .poll(() => page.locator('.post-byline .field-error').innerText())
      .toBe('The byline changed meanwhile. Check it and try again.');
    expect(await credits()).toEqual([{ credit: 'Guest WRITER' }, { credit: 'Kim Bay' }]);
  });

  it('credits new posts in the collection to one of the byline’s authors, and to no one again', async () => {
    await mount();
    await byline().fill('Ana');
    await byline().press('Enter');
    await shows(['Ana Ruiz']);
    // Without the stylesheet the open list sits in the page's flow: the field is left first, as a click on the switch would.
    await byline().blur();
    const use = page.getByRole('switch', { name: 'Use for new posts in this collection' });
    expect(await use.getAttribute('aria-checked')).toBe('false');
    await use.click();

    await expect.poll(() => so((s) => s.defaultAuthor())).toBe(ANA);
    await expect.poll(() => use.getAttribute('aria-checked')).toBe('true');
    // With a co-author, the default is chosen among them.
    await byline().fill('Sam');
    await byline().press('Enter');
    await shows(['Ana Ruiz', 'Sam Lee']);
    await byline().blur();
    await page.getByRole('combobox', { name: 'Author for new posts' }).selectOption(SAM);
    await expect.poll(() => so((s) => s.defaultAuthor())).toBe(SAM);
    await use.click();
    await expect.poll(() => so((s) => s.defaultAuthor())).toBeNull();
    // Chosen elsewhere before this window hears of it: turning it on is refused rather than chosen over that.
    await elsewhere([{ type: 'collection.update', collectionId: 'posts', defaultAuthorId: ANA }], 400);
    await use.click();
    await expect
      .poll(() => page.locator('.post-byline .field-error').innerText())
      .toBe('The author for new posts changed meanwhile. Check it and try again.');
    expect(await so((s) => s.defaultAuthor())).toBe(ANA);
  });

  it('clears only the byline as it was shown, and moves a credit found where it is now', async () => {
    await mount();
    for (const name of ['Guest Writer', 'Kim Bay', 'Pat Doe']) {
      await byline().fill(name);
      await byline().press('Enter');
    }
    await shows(['Guest Writer', 'Kim Bay', 'Pat Doe']);
    await byline().blur();
    // Reordered elsewhere: Pat Doe now leads, so moving Pat later puts them second.
    await elsewhere(
      [
        {
          type: 'entry.update',
          collectionId: 'posts',
          entryId: 'en_spring',
          authors: [{ credit: 'Pat Doe' }, { credit: 'Guest Writer' }, { credit: 'Kim Bay' }]
        }
      ],
      300
    );
    await button('Move Pat Doe earlier').click();
    await expect.poll(() => credits()).toEqual([{ credit: 'Pat Doe' }, { credit: 'Guest Writer' }, { credit: 'Kim Bay' }]);
    await expect.poll(() => page.locator('.post-byline .field-error').innerText()).not.toBe('');
    await shows(['Pat Doe', 'Guest Writer', 'Kim Bay']);
    await button('Move Pat Doe later').click();
    await shows(['Guest Writer', 'Pat Doe', 'Kim Bay']);
    // A name added elsewhere before Clear is heard of is never cleared with the rest.
    await elsewhere(
      [
        {
          type: 'entry.update',
          collectionId: 'posts',
          entryId: 'en_spring',
          authors: [{ credit: 'Guest Writer' }, { credit: 'Pat Doe' }, { credit: 'Kim Bay' }, { credit: 'Lee Fox' }]
        }
      ],
      300
    );
    await page.getByRole('button', { name: 'Clear byline' }).click();
    await expect
      .poll(() => page.locator('.post-byline .field-error').innerText())
      .toBe('The byline changed meanwhile. Check it and try again.');
    expect(await credits()).toHaveLength(4);
    await page.getByRole('button', { name: 'Clear byline' }).click();
    await expect.poll(() => credits()).toBeNull();
  });

  it('adds and edits authors in the Authors dialog', async () => {
    await mount();
    await page.evaluate(() => (globalThis as unknown as { openAuthors(): void }).openAuthors());
    const dialog = page.getByRole('dialog');
    expect(await dialog.locator('.author-row .post-title').allInnerTexts()).toEqual(['Ana Ruiz', 'Sam Lee', 'Olga HartRetired']);
    await dialog.getByRole('button', { name: 'New author' }).click();
    await dialog.getByLabel('Name').fill('Rita Moss');
    await dialog.getByLabel('Role').fill('Photographer');
    await dialog.getByLabel('Website').fill('not a website');
    await dialog.getByRole('button', { name: 'Add author' }).click();
    // A website the browser cannot open is refused before anything is sent.
    await expect.poll(() => dialog.locator('.field-error').count()).toBeGreaterThan(0);
    await dialog.getByLabel('Website').fill('https://rita.example');
    await dialog.getByRole('button', { name: 'Add author' }).click();
    await expect.poll(async () => (await so((s) => s.authors()))['Rita Moss']).toMatchObject({ role: 'Photographer', retired: false });
    // Back at the list, edited: renamed and retired in one change, which credits new posts to no one any more.
    await elsewhere([{ type: 'collection.update', collectionId: 'posts', defaultAuthorId: SAM }]);
    await dialog.getByRole('button', { name: /^Sam Lee/ }).click();
    // A role given elsewhere while the form is open is never written over by the form's empty one.
    await elsewhere([{ type: 'author.update', authorId: SAM, role: 'Columnist' }]);
    await dialog.getByLabel('Name').fill('Samuel Lee');
    await dialog.getByRole('switch', { name: 'Retired' }).click();
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect
      .poll(async () => (await so((s) => s.authors()))['Samuel Lee'])
      .toMatchObject({ id: SAM, retired: true, role: 'Columnist' });
    expect(await so((s) => s.last())).toEqual([
      { type: 'author.update', authorId: SAM, name: 'Samuel Lee', retired: true },
      { type: 'collection.update', collectionId: 'posts', defaultAuthorId: null }
    ]);
    expect(await so((s) => s.defaultAuthor())).toBeNull();
    // A field this form changes that changed elsewhere too is refused, naming it, and nothing is sent.
    await dialog.getByRole('button', { name: /^Rita Moss/ }).click();
    await elsewhere([{ type: 'author.update', authorId: (await so((s) => s.authors()))['Rita Moss'].id, role: 'Editor' }]);
    await dialog.getByLabel('Role').fill('Photo editor');
    const sent = await so((s) => s.main.sent.length);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect
      .poll(() => dialog.locator('.field-error').innerText())
      .toBe('Role changed elsewhere while this was open. Go back and open Rita Moss again to see it.');
    expect(await so((s) => s.main.sent.length)).toBe(sent);
  });

  it('saves the rest of an author’s details just after their portrait is removed, and still refuses a change made elsewhere (#6447)', async () => {
    const portrait = (id: string): AssetRecord => ({
      id,
      name: id,
      file: `static/assets/${id}-1a2b3c4d.jpg`,
      mime: 'image/jpeg',
      bytes: 2000,
      width: 800,
      height: 800,
      hash: `hash-${id}`,
      kind: 'image',
      createdAt: '2026-01-01T00:00:00.000Z'
    });
    await mount();
    await elsewhere([
      { type: 'asset.add', asset: portrait('a_sam') },
      { type: 'asset.add', asset: portrait('a_ana') },
      { type: 'author.update', authorId: SAM, avatar: 'a_sam' },
      { type: 'author.update', authorId: ANA, avatar: 'a_ana' },
      { type: 'collection.update', collectionId: 'posts', defaultAuthorId: SAM }
    ]);
    await page.evaluate(() => (globalThis as unknown as { openAuthors(): void }).openAuthors());
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: /^Sam Lee/ }).click();
    await dialog.getByRole('button', { name: 'Remove portrait' }).waitFor();
    // This window hears of each change only once the test lets it: Save comes before the portrait's copy arrives.
    await so((s) => void (s.main.held = []));
    await dialog.getByLabel('Role').fill('Columnist');
    await dialog.getByRole('switch', { name: 'Retired' }).click();
    await dialog.getByRole('button', { name: 'Remove portrait' }).click();
    await dialog.getByRole('button', { name: 'Save' }).click();
    // The form's own portrait change is not a change made meanwhile: the rest goes at the revision it made.
    await expect.poll(async () => (await so((s) => s.authors()))['Sam Lee']).toMatchObject({ role: 'Columnist', retired: true });
    expect((await so((s) => s.authors()))['Sam Lee'].avatar ?? null).toBeNull();
    expect(await so((s) => s.defaultAuthor())).toBeNull();
    const [removal, rest] = (await so((s) => s.main.sent)).slice(-2);
    expect(removal).toMatchObject({ operations: [{ type: 'author.update', authorId: SAM, avatar: null }], expectedRevision: 2 });
    expect(rest).toMatchObject({
      operations: [
        { type: 'author.update', authorId: SAM, role: 'Columnist', retired: true },
        { type: 'collection.update', collectionId: 'posts', defaultAuthorId: null }
      ],
      expectedRevision: 3
    });
    // A change made elsewhere after the portrait, not yet heard of here, is still never written over.
    await so((s) => {
      for (const show of s.main.held ?? []) show();
      s.main.held = null;
    });
    await expect.poll(() => dialog.locator('.author-row .post-title').allInnerTexts()).toContain('Sam LeeRetired');
    await dialog.getByRole('button', { name: /^Ana Ruiz/ }).click();
    await dialog.getByRole('button', { name: 'Remove portrait' }).waitFor();
    await so((s) => void (s.main.held = []));
    await dialog.getByLabel('Role').fill('Managing editor');
    await dialog.getByRole('button', { name: 'Remove portrait' }).click();
    await expect.poll(async () => (await so((s) => s.authors()))['Ana Ruiz'].avatar ?? null).toBeNull();
    await elsewhere([{ type: 'author.update', authorId: ANA, bio: 'Edits the magazine.' }], 60_000);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect
      .poll(() => dialog.locator('.field-error').innerText())
      .toBe('It was not saved. The project may have changed meanwhile: check it, then try again.');
    expect(await so((s) => s.authors())).toMatchObject({ 'Ana Ruiz': { role: 'Editor', bio: 'Edits the magazine.' } });
    // Sent past its own portrait, and refused only for the change made elsewhere after it.
    const [anaRemoval, anaRest] = (await so((s) => s.main.sent)).slice(-2);
    expect(anaRemoval.operations).toEqual([{ type: 'author.update', authorId: ANA, avatar: null }]);
    expect(anaRest.expectedRevision).toBe(anaRemoval.expectedRevision! + 1);
  });

  it('never leaves a name typed and not chosen looking saved: Tab, a click elsewhere, a co-author and another post (#5747)', async () => {
    await mount();
    const unsaved = () => so((s) => s.unsaved());
    const note = page.locator('.post-byline .field-error');
    // Typed, the name is not saved yet: the toolbar hears of it before focus leaves.
    await byline().fill('Jade Ash');
    expect((await unsaved()).drafting).toBe(1);
    expect(await byline().getAttribute('aria-invalid')).toBeNull();
    // Left with Tab: nothing is credited, and the field says so, marked, with an export's refusal leading back to it.
    await byline().press('Tab');
    await expect.poll(() => byline().getAttribute('aria-invalid')).toBe('true');
    expect(await note.innerText()).toBe('“Jade Ash” is not in the byline yet. Choose how to credit it from the list, or clear the field.');
    expect(await unsaved()).toEqual({
      drafting: 1,
      refusal: '“Jade Ash” is not in the byline yet. Choose how to credit it from the list, or clear the field.',
      // An export's refusal can lead back to the field.
      back: true
    });
    expect(await credits()).toBeNull();
    // The writer counts the post as not saved.
    await expect.poll(() => page.locator('[data-problem="field"]').count()).toBe(1);
    // Back in the field and chosen with Enter: the credit is saved, and nothing is left unsaved.
    await byline().focus();
    expect(await byline().getAttribute('aria-invalid')).toBeNull();
    await byline().press('Enter');
    await shows(['Jade Ash']);
    expect(await credits()).toEqual([{ credit: 'Jade Ash' }]);
    await expect.poll(() => unsaved()).toEqual({ drafting: 0, refusal: null, back: false });
    await expect.poll(() => page.locator('[data-problem="field"]').count()).toBe(0);
    // A co-author's partial search left with a click elsewhere: no author is credited or added for it.
    const authors = Object.keys(await so((s) => s.authors())).sort();
    await byline().fill('Ana');
    await page.getByRole('textbox', { name: 'Address', exact: true }).click();
    expect(await byline().evaluate((el) => (el as unknown as { matches(s: string): boolean }).matches(':focus'))).toBe(false);
    await expect.poll(() => byline().getAttribute('aria-invalid')).toBe('true');
    expect(await note.innerText()).toContain('“Ana” is not in the byline yet.');
    expect(await credits()).toEqual([{ credit: 'Jade Ash' }]);
    expect(Object.keys(await so((s) => s.authors())).sort()).toEqual(authors);
    // Cleared, it is no longer held.
    await byline().fill('');
    await byline().blur();
    await expect.poll(() => unsaved()).toEqual({ drafting: 0, refusal: null, back: false });
    expect(await byline().getAttribute('aria-invalid')).toBeNull();
    // Another post opened with a name left in the field: what this post's byline held is let go with it.
    await byline().fill('Kim Bay');
    await byline().blur();
    await expect.poll(async () => (await unsaved()).drafting).toBe(1);
    await so((s, id) => s.open(id as string), 'en_other');
    await expect.poll(() => unsaved()).toEqual({ drafting: 0, refusal: null, back: false });
    expect(await credits()).toEqual([{ credit: 'Jade Ash' }]);
  });

  it('removes an author with every post crediting them credited to another author, in one change', async () => {
    await mount();
    await byline().fill('Ana');
    await byline().press('Enter');
    await shows(['Ana Ruiz']);
    await byline().blur();
    await page.getByRole('switch', { name: 'Use for new posts in this collection' }).click();
    await expect.poll(() => so((s) => s.defaultAuthor())).toBe(ANA);
    await page.evaluate(() => (globalThis as unknown as { openAuthors(): void }).openAuthors());
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: /^Ana Ruiz/ }).click();
    await dialog.getByRole('button', { name: 'Remove author…' }).click();
    expect(await dialog.locator('.author-remove p').first().innerText()).toBe(
      'Ana Ruiz is credited on 2 posts and the author for new posts in Posts. Choose who takes their place there.'
    );
    // Only authors who still write take their place.
    expect(await dialog.getByRole('combobox', { name: 'Author who takes their place' }).locator('option').allInnerTexts()).toEqual([
      'Sam Lee'
    ]);
    // The project changed while the review was open: it is reviewed again before anything is removed.
    await elsewhere([{ type: 'entry.update', collectionId: 'posts', entryId: 'en_other', title: 'Other, edited' }]);
    await expect.poll(() => dialog.getByRole('button', { name: 'Remove author' }).isDisabled()).toBe(true);
    await dialog.getByRole('button', { name: 'Back' }).click();
    await dialog.getByRole('button', { name: 'Remove author…' }).click();
    const revision = await so((s) => s.main.revision);
    await dialog.getByRole('button', { name: 'Remove author' }).click();
    await expect.poll(async () => (await so((s) => s.authors()))['Ana Ruiz']).toBeUndefined();
    const batch = await so((s) => s.main.sent.at(-1));
    expect(batch?.expectedRevision).toBe(revision);
    expect(batch?.operations.map((o) => o.type)).toEqual(['entry.update', 'entry.update', 'collection.update', 'author.remove']);
    expect(await credits()).toEqual([{ authorId: SAM }]);
    expect(await credits('en_other')).toEqual([{ authorId: SAM }, { credit: 'Guest Writer' }]);
    expect(await so((s) => s.defaultAuthor())).toBe(SAM);
    await shows(['Sam Lee']);
  });

  it('removes an author with their name written out on the posts that credited them', async () => {
    await mount();
    await page.evaluate(() => (globalThis as unknown as { openAuthors(): void }).openAuthors());
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: /^Ana Ruiz/ }).click();
    await dialog.getByRole('button', { name: 'Remove author…' }).click();
    await dialog.getByRole('radio', { name: 'Write “Ana Ruiz” out on those posts' }).check();
    await dialog.getByRole('button', { name: 'Remove author' }).click();
    await expect.poll(async () => (await so((s) => s.authors()))['Ana Ruiz']).toBeUndefined();
    expect(await credits('en_other')).toEqual([{ credit: 'Ana Ruiz' }, { credit: 'Guest Writer' }]);
  });
});
