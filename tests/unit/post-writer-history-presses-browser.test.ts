/**
 * Undo pressed in the post writer, and Undo presses waiting their turn while the writer saves (#4058). The writer's
 * own save of the typing an Undo takes back first never drops that Undo; a save the author starts some other way
 * (Replace saved text) is a change started, and drops the presses made before it. A table with nothing typed in it is
 * no change of the post's text, and Undo takes it away before reaching anything of the project's (#6301). A save that
 * failed and was finished later in Project health is the writer's own, never a change made somewhere else (#6352). The
 * real writer and store run in a real browser, over a stand-in for the preload bridge whose Undo waits for the test.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://post-writer-history-presses.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostWriter } from ${src('renderer/src/panels/PostWriter')};`,
  `import { useStore, projectHistory, noteInput } from ${src('renderer/src/store')};`,
  `import { runWriterHistory, writerShownStep } from ${src('renderer/src/lib/post-draft')};`,
  `import { hasDraft } from ${src('renderer/src/lib/pending')};`,
  `import { applyOperations } from ${src('pipeline/apply')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  'registerPacks(window.__packs);',
  'const history = (entries) => ({ canUndo: entries.some((e) => e.applied), canRedo: entries.some((e) => !e.applied), entries });',
  'const entry = (id, applied = true) => ({ id, label: "Edit " + id, applied });',
  'window.mount = (state) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], revision: 3, history: history([entry('h1'), entry('h2'), entry('h3')]), readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: { collectionId: 'posts', entryId: 'en_one' }, postView: 'write'",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h('div', { id: 'writer' }, h(PostWriter, { hidden: false }))));",
  '};',
  // The project moved on: `ops` applied as a step of its own at the next revision, the steps undone ended.
  'const land = (ops) => {',
  '  const s = useStore.getState().snapshot;',
  '  const r = applyOperations(s.state, ops);',
  '  const revision = s.revision + 1;',
  "  useStore.setState({ snapshot: { ...s, state: r.state, revision, history: history([...s.history.entries.filter((e) => e.applied), entry('h' + revision)]) } });",
  '  return { revision, results: r.results };',
  '};',
  // Main's side of an edit: checked against the revision it was planned for, applied, the project sent on, then
  // answered. While `held`, it waits for the test first.
  'window.edits = 0;',
  // Each text the writer sends to be saved, in order: its step's words, bold ones in braces.
  'window.sent = [];',
  'window.held = false;',
  // The disk is full: every save fails, the first with its journal in place, which `finish` saves (Project health's Retry).
  'window.fault = false;',
  'window.journal = null;',
  'window.edit = async (batch) => {',
  '  window.edits++;',
  "  for (const o of batch.operations) window.sent.push((o.body ?? []).map((b) => (b.spans ?? []).map((x) => (x.strong ? '{' + x.text + '}' : x.text)).join('')).join('|'));",
  '  if (window.held) await new Promise((r) => (window.releaseEdit = r));',
  '  else await new Promise((r) => setTimeout(r, 30));',
  '  const s = useStore.getState().snapshot;',
  // As main answers (save-error.ts, session-writes.ts): the first left unfinished, the rest refused behind it until
  // `finish`. A fault of 'landed' puts the first in the project at once, its History not yet written.
  "  if (window.fault && window.journal) return { ok: false, revision: s.revision, error: { code: 'CONFLICT', message: 'An earlier save did not finish.', recoverable: false, details: { save: 'blocked' } } };",
  '  if (window.fault) {',
  '    window.journal = batch.operations;',
  "    const save = window.fault === 'landed' ? 'landed' : 'unfinished';",
  "    if (save === 'landed') { land(batch.operations); window.journal = []; }",
  "    useStore.setState({ snapshot: { ...useStore.getState().snapshot, saveFailure: { kind: 'unfinished', label: 'Edit post text' } } });",
  "    return { ok: false, revision: useStore.getState().snapshot.revision, error: { code: 'SAVE_FAILED', message: 'There is no room left on the disk.', recoverable: false, details: { save } } };",
  '  }',
  "  if (batch.expectedRevision !== undefined && batch.expectedRevision !== s.revision) return { ok: false, revision: s.revision, error: { code: 'STALE_REVISION', message: 'Stale' } };",
  // An edit that changes nothing is no step of History, as main has it.
  '  const same = applyOperations(s.state, batch.operations);',
  '  if (JSON.stringify(same.state) === JSON.stringify(s.state)) return { ok: true, revision: s.revision, results: same.results };',
  '  const { revision, results } = land(batch.operations);',
  "  return { ok: true, revision, results, entryId: 'h' + revision };",
  '};',
  'window.undos = [];',
  'window.so = {',
  '  snapshot: () => useStore.getState().snapshot,',
  "  body: () => (useStore.getState().snapshot.state.collections.posts.entries.en_one.body ?? []).map((b) => (b.spans ?? []).map((x) => x.text).join('')).join('\\n'),",
  "  drafted: () => hasDraft('post-text:en_one'),",
  // The post's blocks by type, a table's words after it.
  "  blocks: () => (useStore.getState().snapshot.state.collections.posts.entries.en_one.body ?? []).map((b) => b.type === 'table' ? 'table(' + b.rows.flat().map((c) => c.map((x) => x.text).join('')).join('|') + ')' : b.type).join(','),",
  // What the app's Undo takes back first, while it stands.
  '  shown: () => { const s = writerShownStep(); return s && s.stands() ? s.label : null; },',
  '  press: (action) => runWriterHistory(action),',
  '  storePress: (action) => projectHistory(action),',
  '  undos: () => window.undos.length,',
  // The site's settings changed elsewhere in the editor: a step of the project's own.
  "  changeSite: () => land([{ type: 'site.update', baseUrl: 'https://haven.example.test' }]),",
  '  edits: () => window.edits,',
  '  sent: () => window.sent,',
  '  hold: (on) => (window.held = on),',
  '  release: () => window.releaseEdit(),',
  '  fault: (on) => (window.fault = on),',
  // Room on the disk again, and the save left unfinished finished from its journal.
  '  finish: () => { window.fault = false; const ops = window.journal; window.journal = null; if (ops.length) land(ops); useStore.setState({ snapshot: { ...useStore.getState().snapshot, saveFailure: null } }); },',
  // A control changed somewhere else in the editor (the editor's input listener).
  '  changeElsewhere: () => noteInput(),',
  // The post's text saved somewhere else (a guest, the AI) while the writer holds typing of its own.
  "  elsewhere: (text) => land([{ type: 'entry.update', collectionId: 'posts', entryId: 'en_one', body: [{ type: 'p', spans: [{ text }] }] }]),",
  // The Undo on its way shows, then answers: the newest step it was sent for undone.
  '  step: () => {',
  '    const s = useStore.getState().snapshot;',
  '    const entries = s.history.entries.slice();',
  '    const top = entries.findLastIndex((e) => e.applied);',
  '    entries[top] = { ...entries[top], applied: false };',
  '    const revision = s.revision + 1;',
  '    useStore.setState({ snapshot: { ...s, revision, history: history(entries) } });',
  '    window.undos.at(-1)({ ok: true, revision });',
  '  }',
  '};'
].join('\n');

/** The preload bridge: edits go through `edit` above, and each Undo waits for the test (`step`). */
const BRIDGE = `
  const answers = {
    'project.apply': (batch) => window.edit(batch),
    'project.undo': () => new Promise((r) => window.undos.push(r)),
    'project.snapshot': () => Promise.resolve(window.so.snapshot())
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (answers[path] ? answers[path](...args) : path === 'on' ? () => {} : Promise.resolve(undefined))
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
        name: 'post-writer-history-presses',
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

/** A blog with Post 1 open, a line of text in it. */
function site(): ProjectState {
  return run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_one',
      title: 'Post 1',
      publishedAt: '2027-03-02',
      body: [{ type: 'p', spans: [{ text: 'The first post.' }] }]
    }
  );
}

describe.skipIf(!browserInstalled)('Undo pressed while the post writer saves (#4058)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const start = site();

  const so = <R = unknown>(name: string, arg?: unknown): Promise<R> =>
    page.evaluate(([name, arg]) => (globalThis as unknown as { so: Record<string, (a: unknown) => unknown> }).so[name](arg), [
      name,
      arg
    ] as const) as Promise<R>;
  const undos = () => so<number>('undos');
  /** Post 1 open, with `text` typed at the end of its line: unsaved, and marked so. */
  async function typed(text: string) {
    await page.evaluate((state) => (globalThis as unknown as { mount(s: unknown): void }).mount(state), start as unknown);
    await page.locator('#writer .post-body p').first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(text);
    await expect.poll(() => so<boolean>('drafted')).toBe(true);
  }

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
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__packs = ${JSON.stringify(listThemes()).replace(/</g, '\\u003c')};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('takes the Undo pressed in the writer once the typing it saves first is in the project', async () => {
    await typed(' More.');
    await so('press', 'undo');
    // The writer's own save of that typing is no change made after the press.
    await expect.poll(undos, { timeout: 3_000 }).toBe(1);
    expect(await so('body')).toBe('The first post. More.');
  });

  it('saves Markdown as typed, then formatted as a step of its own for Undo to take back (#4204)', async () => {
    await page.evaluate((state) => (globalThis as unknown as { mount(s: unknown): void }).mount(state), start as unknown);
    await page.locator('#writer .post-body p').first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' **bold**');
    await expect.poll(async () => (await so<string[]>('sent')).slice(-2)).toEqual(['The first post. **bold**', 'The first post. {bold}']);
  });

  it('reads a closing marker typed straight after code', async () => {
    await page.evaluate((state) => (globalThis as unknown as { mount(s: unknown): void }).mount(state), start as unknown);
    await page.locator('#writer .post-body p').first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' *`x`*');
    await expect.poll(async () => (await so<string[]>('sent')).at(-1)).toBe('The first post. x');
  });

  it('keeps words composed after a result that ends in code out of it', async () => {
    await page.evaluate((state) => (globalThis as unknown as { mount(s: unknown): void }).mount(state), start as unknown);
    await page.locator('#writer .post-body p').first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' **`x`**');
    const cdp = await context.newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: '日本', selectionStart: 2, selectionEnd: 2 });
    await cdp.send('Input.insertText', { text: '日本' });
    await expect.poll(async () => (await so<string[]>('sent')).at(-1)).toBe('The first post. {x}日本');
  });

  it('drops the Undo pressed in the writer when a change starts elsewhere while its typing is saved', async () => {
    await typed(' More.');
    await so('hold', true);
    await so('press', 'undo');
    await expect.poll(() => so<number>('edits')).toBe(1);
    await so('changeElsewhere');
    await so('release');
    await expect.poll(() => so('body')).toBe('The first post. More.');
    await page.waitForTimeout(150);
    expect(await undos()).toBe(0);
  });

  /** Post 1 open, with an empty table put in after its line from the toolbar, the caret in its first cell. */
  async function tabled() {
    await page.evaluate((state) => (globalThis as unknown as { mount(s: unknown): void }).mount(state), start as unknown);
    await page.locator('#writer .post-body p').first().click();
    await page.keyboard.press('End');
    await page.getByRole('button', { name: 'Table', exact: true }).click();
    await expect.poll(() => page.locator('#writer .post-body table').count()).toBe(1);
    // Its save changes nothing of the post: no step of History.
    await expect.poll(() => so<boolean>('drafted')).toBe(false);
  }
  const tables = () => page.locator('#writer .post-body table').count();

  it('takes an empty table away with Undo, before anything of the project’s (#6301)', async () => {
    await tabled();
    expect(await so('shown')).toBe('Insert table');
    const edits = await so<number>('edits');
    await page.keyboard.press('Meta+z');
    await expect.poll(tables).toBe(0);
    await page.waitForTimeout(150);
    expect(await undos()).toBe(0);
    expect(await so('blocks')).toBe('p');
    expect(await so<number>('edits')).toBe(edits);
    expect(await so('shown')).toBe(null);
    // Nothing of the writer's left to take back: the next Undo is the project's.
    await so('press', 'undo');
    await expect.poll(undos).toBe(1);
  });

  it('puts the caret back where the table was put in once Undo takes it away (#6301)', async () => {
    await page.evaluate((state) => (globalThis as unknown as { mount(s: unknown): void }).mount(state), start as unknown);
    await page.locator('#writer .post-body p').first().click();
    await page.keyboard.press('Home');
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
    await page.getByRole('button', { name: 'Table', exact: true }).click();
    await expect.poll(tables).toBe(1);
    await expect.poll(() => so<boolean>('drafted')).toBe(false);
    // The header's Undo runs as the keys do.
    await so('press', 'undo');
    await expect.poll(tables).toBe(0);
    await page.keyboard.type('X');
    await expect.poll(() => so('body')).toBe('The fXirst post.');
  });

  it('takes a change saved after the table first, then the table (#6301)', async () => {
    await tabled();
    await so('changeSite');
    expect(await so('shown')).toBe(null);
    await page.keyboard.press('Meta+z');
    await expect.poll(undos).toBe(1);
    expect(await tables()).toBe(1);
    // That Undo shows: the table is the newest change again, and the next Undo takes it.
    await so('step');
    await expect.poll(() => so('shown')).toBe('Insert table');
    await page.keyboard.press('Meta+z');
    await expect.poll(tables).toBe(0);
    await page.waitForTimeout(150);
    expect(await undos()).toBe(1);
  });

  it('keeps the table next once Undo has gone back past where it was put in (#6301)', async () => {
    await tabled();
    await so('changeSite');
    // Two Undos of the project's, as presses queued while the first was on its way are sent: the site, then the step
    // before the table.
    await so('storePress', 'undo');
    await so('step');
    await so('storePress', 'undo');
    await expect.poll(undos).toBe(2);
    await so('step');
    await expect.poll(() => so('shown')).toBe('Insert table');
    await page.keyboard.press('Meta+z');
    await expect.poll(tables).toBe(0);
    await page.waitForTimeout(150);
    expect(await undos()).toBe(2);
  });

  it('saves words typed in a new table as a step, which Undo takes back from the project (#6301)', async () => {
    await tabled();
    await page.keyboard.type('Price');
    expect(await so('shown')).toBe(null);
    await expect.poll(() => so('blocks')).toBe('p,table(Price||)');
    await expect.poll(() => so<boolean>('drafted')).toBe(false);
    await page.keyboard.press('Meta+z');
    await expect.poll(undos).toBe(1);
    expect(await tables()).toBe(1);
  });

  it('takes a save finished in Project health as saved, with no conflict and nothing to try again (#6352)', async () => {
    await so('fault', true);
    await typed(' Recovered.');
    await page.getByRole('button', { name: 'Try again' }).waitFor();
    const edits = await so<number>('edits');
    await so('finish');
    await expect.poll(() => page.locator('#writer .post-problem').count()).toBe(0);
    await expect.poll(() => so<boolean>('drafted')).toBe(false);
    expect(await so('body')).toBe('The first post. Recovered.');
    // Nothing more was sent: the writer's text is what the project holds.
    await page.waitForTimeout(700);
    expect(await so<number>('edits')).toBe(edits);
  });

  it('saves what was typed after a save Project health finished, over it and not as a conflict (#6352)', async () => {
    await so('fault', true);
    await typed(' One.');
    await page.getByRole('button', { name: 'Try again' }).waitFor();
    await page.keyboard.type(' Two.');
    const edits = await so<number>('edits');
    // Refused too, while the first save is unfinished.
    await expect.poll(() => so<number>('edits')).toBe(edits + 1);
    await page.getByRole('button', { name: 'Try again' }).waitFor();
    await so('finish');
    expect(await so('body')).toBe('The first post. One.');
    await expect.poll(() => so('body')).toBe('The first post. One. Two.');
    await expect.poll(() => so<boolean>('drafted')).toBe(false);
    expect(await page.getByRole('button', { name: 'Replace saved text' }).count()).toBe(0);
    expect(await page.locator('#writer .post-problem').count()).toBe(0);
    // The caret stays where the author left it.
    await page.keyboard.type(' Three.');
    await expect.poll(() => so('body')).toBe('The first post. One. Two. Three.');
  });

  it('saves what was typed after a save that reached the project before it failed, once Project health finishes it (#6352)', async () => {
    await so('fault', 'landed');
    await typed(' One.');
    // In the project already: taken as saved as soon as its failure is heard, with nothing to try again.
    await expect.poll(() => so<number>('edits')).toBe(1);
    await expect.poll(() => so<boolean>('drafted')).toBe(false);
    expect(await so('body')).toBe('The first post. One.');
    expect(await page.locator('#writer .post-problem').count()).toBe(0);
    await page.keyboard.type(' Two.');
    const edits = await so<number>('edits');
    // Refused while the first save is unfinished.
    await expect.poll(() => so<number>('edits')).toBe(edits + 1);
    await page.getByRole('button', { name: 'Try again' }).waitFor();
    await so('finish');
    await expect.poll(() => so('body')).toBe('The first post. One. Two.');
    await expect.poll(() => so<boolean>('drafted')).toBe(false);
    expect(await page.getByRole('button', { name: 'Replace saved text' }).count()).toBe(0);
    expect(await page.locator('#writer .post-problem').count()).toBe(0);
  });

  /** Post 1 open, its text a heading and a paragraph under it. */
  const headed = () =>
    page.evaluate(
      (state) => (globalThis as unknown as { mount(s: unknown): void }).mount(state),
      run(start, {
        type: 'entry.update',
        collectionId: 'posts',
        entryId: 'en_one',
        body: [
          { type: 'h2', spans: [{ text: 'Listening first' }] },
          { type: 'p', spans: [{ text: 'We start by listening.' }] }
        ]
      }) as unknown
    );

  it('saves words typed over a body that opens with a heading as a paragraph, a step after the typing before it (#6921)', async () => {
    await headed();
    await page.locator('#writer .post-body p').first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Still.');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Fresh words');
    await expect.poll(() => so('blocks')).toBe('p');
    expect(await so('body')).toBe('Fresh words');
    // The body as it stood when it was selected is a step of its own, for one Undo to bring back.
    expect(await so('sent')).toEqual(['Listening first|We start by listening. Still.', 'Fresh words']);
  });

  it('saves words composed over a body that opens with a heading as a paragraph (#6921)', async () => {
    await headed();
    await page.locator('#writer .post-body p').first().click();
    await page.keyboard.press('ControlOrMeta+a');
    const cdp = await context.newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: '日本', selectionStart: 2, selectionEnd: 2 });
    await cdp.send('Input.insertText', { text: '日本' });
    await expect.poll(() => so('blocks')).toBe('p');
    expect(await so('body')).toBe('日本');
    expect(await page.evaluate<string>(`document.querySelector('#writer .post-body').innerHTML`)).toBe('<p>日本</p>');
  });

  it('saves words composed over a body that opens with a heading as a paragraph when leaving the text ends them (#6921)', async () => {
    await headed();
    await page.locator('#writer .post-body p').first().click();
    await page.keyboard.press('ControlOrMeta+a');
    const cdp = await context.newCDPSession(page);
    // Part of what is being composed is selected as the text is left, which finishes it.
    await cdp.send('Input.imeSetComposition', { text: '日本', selectionStart: 0, selectionEnd: 1 });
    await page.evaluate(`document.activeElement.blur()`);
    await expect.poll(() => so('blocks')).toBe('p');
    expect(await so('body')).toBe('日本');
  });

  it('drops the Undo waiting its turn once Replace saved text starts the author’s save', async () => {
    await typed(' Mine.');
    await so('elsewhere', 'Their text.');
    // The writer's save finds the text changed elsewhere, and asks.
    const replace = page.getByRole('button', { name: 'Replace saved text' });
    await replace.waitFor();
    // Two Undos pressed outside the writer's text: one on its way, the other waiting its turn.
    await so('storePress', 'undo');
    await so('storePress', 'undo');
    expect(await undos()).toBe(1);
    await so('hold', true);
    const edits = await so<number>('edits');
    await replace.click();
    await expect.poll(() => so<number>('edits')).toBe(edits + 1);
    // The first Undo shows and answers while the author's text is on its way: the press made before it never goes.
    await so('step');
    await page.waitForTimeout(150);
    expect(await undos()).toBe(1);
  });
});
