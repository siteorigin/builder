/**
 * Replacing the words of an entry that opens with a heading (#6921): words typed, pasted or composed over the whole
 * heading and on into the text below it are a paragraph, everything deleted leaves the blank prompt, and a heading
 * edited within itself stays one. The real writer and store run in a real browser, over a stand-in for the preload bridge.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectState, RichText } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { assetUsages } from '@pipeline/apply';
import { run } from './fixtures/seo-site';
// Imported only so a change to the writer reaches this test through the import graph, so test:changed names it
// and the stabilize pass runs it. The page bundles the writer for the browser below.
import '../../src/renderer/src/panels/PostWriter.tsx?raw';
import '../../src/renderer/src/lib/post-dom.ts?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://post-replace-body.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostWriter } from ${src('renderer/src/panels/PostWriter')};`,
  `import { PostInspectorHost } from ${src('renderer/src/lib/post-inspector')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { applyOperations } from ${src('pipeline/apply')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  'registerPacks(window.__packs);',
  'window.store = useStore;',
  'window.mount = (state, collectionId, entryId, assetUsage) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: { collectionId, entryId }, postView: 'write', contentCollection: collectionId",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('writer')).render(h('div', null, h(PostWriter, { hidden: false }), h(PostInspectorHost))));",
  '};',
  // Main's side of an edit and of History: each edit a step, Undo and Redo moving between them.
  'window.keys = []; window.past = []; window.future = [];',
  'const show = (state, s) => { const revision = s.revision + 1; useStore.setState({ snapshot: { ...s, state, revision, history: { canUndo: window.past.length > 0, canRedo: window.future.length > 0, entries: [] } } }); return revision; };',
  'window.edit = async (batch) => {',
  '  await new Promise((r) => setTimeout(r, 20));',
  '  const s = useStore.getState().snapshot;',
  "  if (batch.expectedRevision !== undefined && batch.expectedRevision !== s.revision) return { ok: false, revision: s.revision, error: { code: 'STALE_REVISION', message: 'Stale' } };",
  '  const r = applyOperations(s.state, batch.operations);',
  '  window.past.push(s.state); window.keys.push(batch.coalesceKey); window.future = [];',
  '  return { ok: true, revision: show(r.state, s), results: r.results };',
  '};',
  'window.step = async (action) => {',
  '  const s = useStore.getState().snapshot;',
  '  const [from, to] = action === "undo" ? [window.past, window.future] : [window.future, window.past];',
  '  if (!from.length) return { ok: false, revision: s.revision };',
  '  to.push(s.state);',
  '  return { ok: true, revision: show(from.pop(), s) };',
  '};',
  // The entry's text, saved somewhere else: the project changes under the writer.
  'window.replaceBody = (body) => { const s = useStore.getState().snapshot; const c = s.state.collections.posts; const e = c.entries.en_one; useStore.setState({ snapshot: { ...s, revision: s.revision + 1, state: { ...s.state, collections: { ...s.state.collections, posts: { ...c, entries: { ...c.entries, en_one: { ...e, body } } } } } } }); };',
  'window.savedBody = () => useStore.getState().snapshot.state.collections.posts.entries.en_one.body;'
].join('\n');

const BRIDGE = `
  const answers = {
    'edit.plainText': () => Promise.resolve('Plain words'),
    'project.apply': (batch) => window.edit(batch),
    'project.undo': () => window.step('undo'),
    'project.redo': () => window.step('redo'),
    'project.snapshot': () => Promise.resolve(window.store.getState().snapshot)
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (answers[path] ? answers[path](...args) : path === 'on' ? () => {} : Promise.resolve(undefined))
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
        name: 'post-replace-body',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('The writer did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

const p = (text: string) => ({ type: 'p' as const, spans: [{ text }] });
const h2 = (text: string) => ({ type: 'h2' as const, spans: [{ text }] });
const ENTRY_BODY: RichText = [h2('Listening first'), p('We start with your customers.'), p('Then we draw.')];
const table = { type: 'table' as const, rows: [[[{ text: 'Tide' }]], [[{ text: 'High' }]]] };

function site(body: RichText): ProjectState {
  return run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_one', title: 'Post 1', publishedAt: '2027-03-02', body }
  );
}

describe.skipIf(!browserInstalled)('replacing a body that opens with a heading (#6921)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[] = [];

  async function open(body: RichText) {
    const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${built.styles}</style><body><div id="writer" style="display:flex;width:900px;height:800px"></div><script>${BRIDGE}window.__packs = ${JSON.stringify(listThemes()).replace(/</g, '\\u003c')};</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
    const state = site(body);
    await page.evaluate(
      ([state, usage]) => (globalThis as unknown as { mount(...a: unknown[]): void }).mount(state, 'posts', 'en_one', usage),
      [state as unknown, assetUsages(state)] as const
    );
    await page.locator('#writer .post-title-input').waitFor();
    await page.locator('#writer .post-body').focus();
  }
  /** Close the writer, with nothing thrown in it. */
  async function close() {
    await page?.context().close();
    expect(errors).toEqual([]);
  }
  const saved = () => page.evaluate<RichText>('window.savedBody()');
  const blank = () => page.evaluate<boolean>(`document.querySelector('#writer .post-body').hasAttribute('data-empty')`);
  const selectAll = () => page.keyboard.press('ControlOrMeta+a');
  /** Select from `from` characters into block `a` to `to` characters into block `b`, backwards when asked. */
  const select = (a: number, from: number, b: number, to: number, backwards = false) =>
    page.evaluate(`{
      const el = document.querySelector('#writer .post-body');
      const at = (block, n) => {
        const w = document.createTreeWalker(el.children[block], NodeFilter.SHOW_TEXT);
        for (let t = w.nextNode(); t; n -= t.data.length, t = w.nextNode()) if (n <= t.data.length) return [t, n];
        return [el.children[block], 0];
      };
      const ends = [at(${a}, ${from}), at(${b}, ${to})];
      if (${backwards}) ends.reverse();
      getSelection().setBaseAndExtent(...ends[0], ...ends[1]);
    }`);
  const paste = (html: string, plain: string) =>
    page.evaluate(`{
      const data = new DataTransfer();
      data.setData('text/html', ${JSON.stringify(html)});
      data.setData('text/plain', ${JSON.stringify(plain)});
      document.querySelector('#writer .post-body').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }`);

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await close();
  });

  it('saves words typed over everything as a paragraph, and one Undo brings the body back', async () => {
    await open(ENTRY_BODY);
    await selectAll();
    await page.keyboard.type('Our own words');
    expect(await page.locator('#writer .post-body').innerHTML()).toBe('<p>Our own words</p>');
    await expect.poll(saved).toEqual([p('Our own words')]);
    await page.keyboard.press('Meta+z');
    await expect.poll(saved).toEqual(ENTRY_BODY);
    expect(await page.locator('#writer .post-body > h2').textContent()).toBe('Listening first');
  });

  it('makes a paragraph of words typed from a heading’s start into the text below, forwards or backwards', async () => {
    for (const backwards of [false, true]) {
      await open(ENTRY_BODY);
      await select(0, 0, 1, 8, backwards);
      await page.keyboard.type('They');
      await expect.poll(saved).toEqual([p('They with your customers.'), p('Then we draw.')]);
      await close();
    }
  });

  it('makes a paragraph whatever the heading’s level, its marks and the block the selection ends in', async () => {
    const ends: RichText = [
      { type: 'ul', items: [[{ text: 'One' }], [{ text: 'Two' }]] },
      { type: 'blockquote', spans: [{ text: 'Said' }] },
      h2('Another'),
      table
    ];
    for (const last of ends)
      for (const first of [
        { type: 'h4' as const, spans: [{ text: 'Bold', strong: true as const }, { text: ' start' }] },
        { type: 'h3' as const, spans: [{ text: 'See ' }, { text: 'us', link: { type: 'url' as const, target: 'https://example.com/' } }] },
        { ...h2('Place'), id: 'place' }
      ]) {
        await open([first, p('Words'), last]);
        await selectAll();
        await page.keyboard.type('New');
        await expect.poll(async () => (await saved()).map((b) => b.type)).toEqual(['p']);
        expect(await page.locator('#writer .post-body').textContent()).toBe('New');
        await close();
      }
  });

  it('makes a paragraph of one pasted paragraph, and keeps the rest of a paragraph pasted into', async () => {
    await open(ENTRY_BODY);
    await selectAll();
    await paste('<p>Pasted <b>words</b></p>', 'Pasted words');
    await expect.poll(saved).toEqual([{ type: 'p', spans: [{ text: 'Pasted ' }, { text: 'words', strong: true }] }]);
    await page.keyboard.press('Meta+z');
    await expect.poll(saved).toEqual(ENTRY_BODY);
    await close();

    await open(ENTRY_BODY);
    await selectAll();
    await paste('', 'Plain words');
    await expect.poll(saved).toEqual([p('Plain words')]);
    await close();

    await open(ENTRY_BODY);
    await select(0, 0, 1, 8);
    await paste('<p>One</p><h3>Two</h3>', 'One Two');
    await expect.poll(saved).toEqual([p('One'), { type: 'h3', spans: [{ text: 'Two' }] }, p('with your customers.'), p('Then we draw.')]);
  });

  it('makes a paragraph of words composed over the selection', async () => {
    await open(ENTRY_BODY);
    await selectAll();
    const ime = await page.context().newCDPSession(page);
    await ime.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 });
    await ime.send('Input.imeSetComposition', { text: '日本', selectionStart: 2, selectionEnd: 2 });
    await ime.send('Input.insertText', { text: '日本' });
    await expect.poll(saved).toEqual([p('日本')]);
    expect(await page.locator('#writer .post-body').innerHTML()).toBe('<p>日本</p>');
    await close();

    // Given up, what it replaced is gone all the same, and no heading is left.
    await open(ENTRY_BODY);
    await selectAll();
    const given = await page.context().newCDPSession(page);
    await given.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 });
    await given.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    await expect.poll(saved).toEqual([]);
    expect(await page.locator('#writer .post-body > h2').count()).toBe(0);
  });

  it('leaves the blank prompt once everything is deleted or cut, whatever the body opens or ends with', async () => {
    const list = { type: 'ul' as const, items: [[{ text: 'One' }], [{ text: 'Two' }]] };
    const bodies: RichText[] = [
      ENTRY_BODY,
      [h2('Only')],
      [list, p('x')],
      [table, p('x')],
      [h2('x'), table],
      [table],
      [{ type: 'hr' }, p('x')],
      [h2('x'), { type: 'hr' }]
    ];
    for (const body of bodies)
      for (const key of ['Backspace', 'Delete', 'ControlOrMeta+x']) {
        await open(body);
        await selectAll();
        await page.keyboard.press(key);
        expect([JSON.stringify(body), key, await page.locator('#writer .post-body').innerHTML()]).toEqual([
          JSON.stringify(body),
          key,
          '<p><br></p>'
        ]);
        expect(await blank()).toBe(true);
        await close();
      }
    await open(ENTRY_BODY);
    await selectAll();
    await page.keyboard.press('Delete');
    await expect.poll(saved).toEqual([]);
    await page.keyboard.type('New');
    await expect.poll(saved).toEqual([p('New')]);
  });

  it('keeps a heading edited within itself a heading, a triple click on it included', async () => {
    await open(ENTRY_BODY);
    await page.locator('#writer .post-body > h2').click({ clickCount: 3 });
    await page.keyboard.type('New title');
    await expect.poll(saved).toEqual([h2('New title'), ...ENTRY_BODY.slice(1)]);
    await close();

    // Emptied first, and before a list, which the browser would put the new words in.
    const list = { type: 'ul' as const, items: [[{ text: 'One' }]] };
    await open([h2('Listening first'), list]);
    await page.locator('#writer .post-body > h2').click({ clickCount: 3 });
    await page.keyboard.press('Delete');
    await page.keyboard.type('New title');
    await expect.poll(saved).toEqual([h2('New title'), list]);
    await close();

    // One paragraph pasted over the same selection, made backwards.
    await open(ENTRY_BODY);
    await select(0, 0, 1, 0, true);
    await paste('<p>New title</p>', 'New title');
    await expect.poll(saved).toEqual([h2('New title'), ...ENTRY_BODY.slice(1)]);
    await close();

    await open(ENTRY_BODY);
    await select(0, 0, 0, 15);
    await page.keyboard.type('New title');
    await expect.poll(saved).toEqual([h2('New title'), ...ENTRY_BODY.slice(1)]);
    await close();

    // Partway into the heading, its first words stay, and so does the heading.
    await open(ENTRY_BODY);
    await select(0, 10, 2, 13);
    await page.keyboard.type('well');
    await expect.poll(saved).toEqual([h2('Listening well')]);
  });

  it('makes a paragraph of one pasted over the heading and part of the text, and of Paste and Match Style', async () => {
    await open(ENTRY_BODY);
    await select(0, 0, 1, 8);
    await paste('<p>One</p>', 'One');
    await expect.poll(saved).toEqual([p('One with your customers.'), p('Then we draw.')]);
    await close();

    await open(ENTRY_BODY);
    await selectAll();
    await page.keyboard.press('Meta+Shift+v');
    await expect.poll(saved).toEqual([p('Plain words')]);
  });

  it('leaves no heading when Enter replaces the selection', async () => {
    for (const key of ['Enter', 'Shift+Enter']) {
      await open(ENTRY_BODY);
      await selectAll();
      await page.keyboard.press(key);
      await page.keyboard.type('New');
      await expect.poll(saved).toEqual([p(key === 'Enter' ? 'New' : '\nNew')]);
      await close();
    }
  });

  it('counts a rule or a table selected whole, and replaces a body that starts with a table (#6519)', async () => {
    for (const body of [
      [h2('Head'), { type: 'hr' as const }],
      [table, p('Words')]
    ] as RichText[]) {
      await open(body);
      await selectAll();
      await page.keyboard.type('New');
      await expect.poll(saved).toEqual([p('New')]);
      await page.keyboard.press('Meta+z');
      await expect.poll(saved).toEqual(body);
      await close();
    }
  });

  it('retypes a triple-clicked heading before a rule, and keeps the rule', async () => {
    await open([h2('Head'), { type: 'hr' }, p('Words')]);
    await page.locator('#writer .post-body > h2').click({ clickCount: 3 });
    await page.keyboard.type('New');
    await expect.poll(saved).toEqual([h2('New'), { type: 'hr' }, p('Words')]);
  });

  it('deletes only what is selected when that is not everything', async () => {
    // To the end of the body, from inside its first paragraph.
    await open([p('One two'), p('Three')]);
    await select(0, 3, 1, 5);
    await page.keyboard.press('Delete');
    await expect.poll(saved).toEqual([p('One')]);
    await close();

    // From its start, with words left at its end.
    await open(ENTRY_BODY);
    await select(0, 0, 2, 5);
    await page.keyboard.press('Delete');
    await expect.poll(saved).toEqual([p('we draw.')]);
    await close();

    // A block of code's indentation is part of it.
    await open([{ type: 'pre', spans: [{ text: '  foo' }] }, p('x')]);
    await select(0, 2, 1, 1);
    await page.keyboard.press('Delete');
    expect(await page.locator('#writer .post-body > pre').count()).toBe(1);
    await close();

    // The words of a table's only cell: the table stays.
    await open([p('x')]);
    await page.evaluate(`document.querySelector('#writer .post-body').innerHTML = '<table><tbody><tr><td>Tide</td></tr></tbody></table>'`);
    await select(0, 0, 0, 4);
    await page.keyboard.press('Delete');
    expect(await page.locator('#writer .post-body td').count()).toBe(1);
  });

  it('keeps what was typed before a replacement as an undo step of its own', async () => {
    await open(ENTRY_BODY);
    await select(0, 15, 0, 15);
    await page.keyboard.type('!');
    await expect.poll(async () => (await saved())[0]).toEqual(h2('Listening first!'));
    await selectAll();
    await page.keyboard.type('New');
    await expect.poll(saved).toEqual([p('New')]);
    // Saves with one key join as one step of the project's History.
    const keys = await page.evaluate<string[]>('window.keys');
    expect(keys.at(-1)).toBeTruthy();
    expect(keys.at(-1)).not.toBe(keys[0]);
  });
});
