/**
 * The article writer's word count and reading time (#3029), in the real writer, store and stylesheet in a real browser,
 * over a stand-in for the preload bridge: counted once the writer shows, again once typing pauses (never on each key),
 * after Undo and Redo, and when the saved text replaces what was typed. Never a live region; not shown for entries
 * without text; and whole on one line at the foot of the paper, however narrow the writer. In the same writer, Enter on
 * a quote's empty last line leaves the quote, with Undo bringing the line back, and Italic lights in a quote only on
 * words made italic (#4076), and an empty text prompts to start writing until something is on it (#4951).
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
// Imported only so a change to the writer, its count or its styles reaches this test through the import graph (test:changed runs
// the tests a branch's changes reach). The page bundles the writer for the browser below.
import '../../src/renderer/src/panels/PostWriter.tsx?raw';
import '../../src/renderer/src/panels/PostsPanel.css?raw';
import '../../src/renderer/src/lib/post-dom.ts?raw';
import '../../src/renderer/src/lib/word-count.ts?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://post-word-count.test';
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
  'window.past = []; window.future = [];',
  'const show = (state, s) => { const revision = s.revision + 1; useStore.setState({ snapshot: { ...s, state, revision, history: { canUndo: window.past.length > 0, canRedo: window.future.length > 0, entries: [] } } }); return revision; };',
  'window.edit = async (batch) => {',
  '  await new Promise((r) => setTimeout(r, 20));',
  '  const s = useStore.getState().snapshot;',
  "  if (batch.expectedRevision !== undefined && batch.expectedRevision !== s.revision) return { ok: false, revision: s.revision, error: { code: 'STALE_REVISION', message: 'Stale' } };",
  '  const r = applyOperations(s.state, batch.operations);',
  '  window.past.push(s.state); window.future = [];',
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
        name: 'post-word-count',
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

const para = (text: string): RichText => [{ type: 'p', spans: [{ text }] }];
const words = (n: number, w = 'word') => Array.from({ length: n }, () => w).join(' ');

/** A blog whose one post holds `body`, and a team list whose entries have no text. */
function site(body: RichText): ProjectState {
  return run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_one', title: 'Post 1', publishedAt: '2027-03-02', body },
    {
      type: 'collection.create',
      collectionId: 'team',
      kind: 'structured',
      singularName: 'Team member',
      hasBody: false,
      pages: { detail: false, archive: false }
    },
    { type: 'entry.create', collectionId: 'team', entryId: 'en_ann', title: 'Ann' }
  );
}

describe.skipIf(!browserInstalled)('the article writer’s word count (#3029)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];

  const readout = () => page.locator('#writer .post-word-count');
  const count = () => readout().textContent();

  async function open(body: RichText, opts: { collection?: string; entry?: string; width?: number; clock?: boolean } = {}) {
    const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    if (opts.clock) await page.clock.install();
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${built.styles}</style><body><div id="writer" style="display:flex;width:${opts.width ?? 900}px;height:800px"></div><script>${BRIDGE}window.__packs = ${JSON.stringify(listThemes()).replace(/</g, '\\u003c')};</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
    const state = site(body);
    await page.evaluate(([state, c, e, usage]) => (globalThis as unknown as { mount(...a: unknown[]): void }).mount(state, c, e, usage), [
      state as unknown,
      opts.collection ?? 'posts',
      opts.entry ?? 'en_one',
      assetUsages(state)
    ] as const);
    await page.locator('#writer .post-title-input').waitFor();
  }
  /** The page's timers stopped, to be moved on with `page.clock.runFor`. */
  async function pauseClock() {
    // The page's time runs on between reading it and pausing: a target it has already passed is tried again, later.
    for (let tries = 0; ; tries++) {
      try {
        await page.clock.pauseAt((await page.evaluate<number>('Date.now()')) + 50);
        return;
      } catch (e) {
        if (tries >= 4) throw e;
      }
    }
  }
  const saved = () => page.evaluate<string>('JSON.stringify(window.savedBody())');
  /** Words typed at the caret, as one edit (a Text node's own words changed). */
  const insert = (text: string) => page.evaluate(`document.execCommand('insertText', false, ${JSON.stringify(text)})`);
  /** The caret at the end of the text. */
  async function caretAtEnd() {
    await page.locator('#writer .post-body').click();
    await page.keyboard.press('ControlOrMeta+End');
  }

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  it('reads an empty post as 0 words, with no reading time, and longer ones with their minutes as the site rounds them', async () => {
    for (const [body, label] of [
      [[], '0 words'],
      [para('Hello.'), '1 word, 1 min read'],
      [para(words(200)), '200 words, 1 min read'],
      [para(words(201)), '201 words, 2 min read']
    ] as const) {
      await open(body as RichText);
      await expect.poll(count).toBe(label);
      expect(await readout().isVisible()).toBe(true);
      await page.context().close();
    }
  });

  it('counts what is typed once the typing pauses, not on each key, and is never a live region', async () => {
    await open(para('One two three'), { clock: true });
    await expect.poll(count).toBe('3 words, 1 min read');
    // Neither it nor anything holding it is announced as it changes; it is read when reached, at the foot of the paper.
    expect(
      await page.evaluate(
        `!!document.querySelector('#writer .post-word-count').closest('[aria-live], [role="status"], [role="alert"], [role="log"], [aria-hidden="true"]')`
      )
    ).toBe(false);
    expect(await page.locator('#writer .post-page').ariaSnapshot()).toContain('3 words, 1 min read');
    expect(await page.getByRole('toolbar', { name: 'Formatting' }).ariaSnapshot()).not.toContain('words');
    await caretAtEnd();
    await pauseClock();
    // Two edits 300ms apart: no count 400ms after the first, one 400ms after the last, before the text is saved.
    await insert(' four');
    await page.clock.runFor(300);
    await insert(' five');
    await page.clock.runFor(300);
    expect(await count()).toBe('3 words, 1 min read');
    await page.clock.runFor(150);
    await expect.poll(count).toBe('5 words, 1 min read');
    expect(await saved()).not.toContain('five');
    await page.keyboard.type(' six seven');
    await page.clock.runFor(450);
    await expect.poll(count).toBe('7 words, 1 min read');
  });

  it('follows Undo, Redo and a paste', async () => {
    await open(para('One two'));
    await expect.poll(count).toBe('2 words, 1 min read');
    await caretAtEnd();
    await page.keyboard.type(' three four');
    await expect.poll(count).toBe('4 words, 1 min read');
    // Saved as its own step, then taken back and brought back again.
    await expect.poll(saved).toContain('three four');
    // The writer's Undo and Redo are the keys (the app header's buttons run the same).
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(count).toBe('2 words, 1 min read');
    expect(await page.locator('#writer .post-body').textContent()).toBe('One two');
    expect(await saved()).not.toContain('three');
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(count).toBe('4 words, 1 min read');
    // A paste of several paragraphs, on a line of its own.
    await caretAtEnd();
    await page.keyboard.press('Enter');
    await page.evaluate(`{
      const data = new DataTransfer();
      data.setData('text/html', '<p>five six</p><p>seven <b>eight</b> nine</p>');
      data.setData('text/plain', 'five six seven eight nine');
      document.querySelector('#writer .post-body').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }`);
    await expect.poll(count).toBe('9 words, 1 min read');
    // The formatted copy, as its own paragraphs.
    expect(await page.locator('#writer .post-body p').count()).toBe(3);
  });

  it('counts the saved text once it replaces what was typed', async () => {
    await open(para('One two'), { clock: true });
    await expect.poll(count).toBe('2 words, 1 min read');
    await caretAtEnd();
    await pauseClock();
    // Saved somewhere else while words typed here are still to be saved: the save stops and asks.
    await page.keyboard.type(' three');
    await page.evaluate(`window.replaceBody(${JSON.stringify(para(words(450, 'saved')))})`);
    await page.clock.runFor(1000);
    await page.getByRole('button', { name: 'Review the saved text' }).waitFor();
    await expect.poll(count).toBe('3 words, 1 min read');
    expect(await page.locator('#writer .post-body').textContent()).toBe('One two three');
    expect(await saved()).toContain('saved saved');
    await page.getByRole('button', { name: 'Review the saved text' }).click();
    await page.getByRole('button', { name: 'Use the saved text' }).click();
    await page.clock.runFor(500);
    await expect.poll(count).toBe('450 words, 3 min read');
  });

  /** What the text's first line shows as its prompt, and whether it is the writer's own (never part of the text). */
  const prompt = () =>
    page.evaluate<string>(
      `(() => { const c = getComputedStyle(document.querySelector('#writer .post-body'), '::before').content; return c === 'none' || c === 'normal' ? '' : c; })()`
    );
  // The words drawn, then the empty alternative text that keeps them out of the accessibility tree.
  const PROMPT = '"Start writing…" / ""';

  it('prompts to start writing while the text is empty, never as part of it (#4951)', async () => {
    await open([]);
    const body = page.locator('#writer .post-body');
    await expect.poll(prompt).toBe(PROMPT);
    // Drawn where it can be seen.
    expect(
      await page.evaluate(
        `(() => { const s = getComputedStyle(document.querySelector('#writer .post-body'), '::before'); return [s.display, s.visibility, s.opacity]; })()`
      )
    ).toEqual(['block', 'visible', '1']);
    expect(await body.getAttribute('aria-placeholder')).toBe('Start writing…');
    expect(await body.textContent()).toBe('');
    // The prompt takes no room: the empty line is as tall as a written one, and a click on it lands in the text.
    const line = () => page.locator('#writer .post-body > p').first().boundingBox();
    const empty = (await line())!;
    // On the first line itself, not above it.
    expect(empty.y).toBeCloseTo((await body.boundingBox())!.y + 4, 0);
    await page.mouse.click(empty.x + 20, empty.y + empty.height / 2);
    await page.keyboard.type('H');
    await expect.poll(prompt).toBe('');
    expect((await line())!.height).toBe(empty.height);
    await expect.poll(saved).toBe(JSON.stringify(para('H')));
    // Erased again, it is back; Undo brings the words and takes it away.
    await page.keyboard.press('Backspace');
    await expect.poll(prompt).toBe(PROMPT);
    await expect.poll(saved).toBe('[]');
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(prompt).toBe('');
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(prompt).toBe(PROMPT);
    await page.keyboard.type('Again');
    await expect.poll(prompt).toBe('');
    // All of it selected and deleted.
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await expect.poll(prompt).toBe(PROMPT);
  });

  it('drops the prompt for a second line or a styled one, and shows none over a written post (#4951)', async () => {
    await open(para('Written.'));
    await expect.poll(count).toBe('1 word, 1 min read');
    expect(await prompt()).toBe('');
    await page.context().close();
    await open([]);
    await expect.poll(prompt).toBe(PROMPT);
    await page.locator('#writer .post-body').click();
    await page.keyboard.press('Enter');
    await expect.poll(prompt).toBe('');
    await page.keyboard.press('Backspace');
    await expect.poll(prompt).toBe(PROMPT);
    // A second line within the one paragraph.
    await page.keyboard.press('Shift+Enter');
    await expect.poll(prompt).toBe('');
    await page.keyboard.press('Backspace');
    await expect.poll(prompt).toBe(PROMPT);
    // `- ` makes a list of the empty line: it has its own marker, and no prompt beside it.
    await page.keyboard.type('- ');
    await page.locator('#writer .post-body ul').waitFor();
    await expect.poll(prompt).toBe('');
    await page.context().close();
    // So is an empty heading; leaving it takes the line itself away, and the prompt still shows over no line at all.
    await open([]);
    await page.locator('#writer .post-body').click();
    await page.keyboard.type('## ');
    await page.locator('#writer .post-body h2').waitFor();
    await expect.poll(prompt).toBe('');
    await page.keyboard.press('Backspace');
    await expect.poll(prompt).toBe(PROMPT);
  });

  it('drops the prompt for words being composed, shows it again if they are given up, and only where it can be written (#4951)', async () => {
    await open([]);
    await page.locator('#writer .post-body').click();
    const ime = await page.context().newCDPSession(page);
    await ime.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 });
    await expect.poll(prompt).toBe('');
    await ime.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    await expect.poll(prompt).toBe(PROMPT);
    const lock = (readOnly: object | null) =>
      page.evaluate(`window.store.setState((s) => ({ snapshot: { ...s.snapshot, readOnly: ${JSON.stringify(readOnly)} } }))`);
    await lock({ reason: 'Locked', canUnlock: false });
    await expect.poll(prompt).toBe('');
    // A copy editor's opening is read only too, and it writes the words.
    await lock({ reason: 'Words only', canUnlock: false, copyOnly: {} });
    await expect.poll(prompt).toBe(PROMPT);
    await lock(null);
    await expect.poll(prompt).toBe(PROMPT);
    // Entries synced from a source are read here, never written.
    await page.evaluate(`window.store.setState((s) => {
      const c = s.snapshot.state.collections.posts;
      return { snapshot: { ...s.snapshot, state: { ...s.snapshot.state, collections: { ...s.snapshot.state.collections, posts: { ...c, settings: { ...c.settings, sourceId: 'src_one' } } } } } };
    })`);
    await expect.poll(prompt).toBe('');
  });

  it('is not shown for an entry without text', async () => {
    await open([], { collection: 'team', entry: 'en_ann' });
    expect(await page.locator('#writer .post-title-input').inputValue()).toBe('Ann');
    expect(await readout().count()).toBe(0);
    expect(await page.locator('#writer .post-body').count()).toBe(0);
  });

  it('leaves a quote on Enter on its empty last line, Undo bringing the line back, and lights Italic only on italic words in it', async () => {
    const quote = [{ type: 'blockquote' as const, spans: [{ text: 'A five-gallon pot' }] }];
    await open(quote);
    await caretAtEnd();
    const italic = page.getByRole('button', { name: 'Italic', exact: true });
    // The writer draws quotes in italics, but none of these words is italic.
    await expect.poll(() => italic.getAttribute('aria-pressed')).toBe('false');
    await page.keyboard.press('Shift+Enter');
    await expect.poll(saved).toContain('A five-gallon pot\\n');
    await page.keyboard.press('Enter');
    // As one edit, so it is one undo step however slowly the page runs.
    await insert('Read our soil guide.');
    await expect.poll(saved).toBe(JSON.stringify([...quote, ...para('Read our soil guide.')]));
    expect(await page.locator('#writer .post-body').innerHTML()).toBe(
      '<blockquote>A five-gallon pot</blockquote><p>Read our soil guide.</p>'
    );
    // Undo takes back the words typed after it, then puts the quote's line back.
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(saved).toBe(JSON.stringify(quote));
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(saved).toContain('A five-gallon pot\\n');
    // And Redo takes it off again.
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(saved).toBe(JSON.stringify(quote));
    // Words of the quote made italic, from the key, light it.
    await page.evaluate(`{
      const t = document.querySelector('#writer .post-body blockquote').firstChild;
      const r = document.createRange();
      r.setStart(t, 2);
      r.setEnd(t, 6);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
    }`);
    await page.keyboard.press('ControlOrMeta+i');
    await expect.poll(async () => JSON.parse(await saved())[0].spans).toContainEqual({ text: 'five', em: true });
    await expect.poll(() => italic.getAttribute('aria-pressed')).toBe('true');
    // The toolbar's button takes it off again.
    await italic.click();
    await expect.poll(saved).toBe(JSON.stringify(quote));
    await expect.poll(() => italic.getAttribute('aria-pressed')).toBe('false');
  });

  it('stays whole on one line at the foot of the paper, under the text, as the writer narrows', async () => {
    for (const width of [900, 700, 640, 600, 380]) {
      await open(para(words(1234)), { width });
      await expect.poll(count).toBe('1,234 words, 7 min read');
      const geometry = await page.evaluate(`(() => {
        const box = (s) => document.querySelector(s).getBoundingClientRect();
        const paper = box('#writer .post-page');
        const body = box('#writer .post-body');
        const words = document.querySelector('#writer .post-word-count');
        const w = words.getBoundingClientRect();
        return {
          inside: w.left >= paper.left && w.right <= paper.right + 0.5,
          under: w.top >= body.bottom,
          clipped: words.scrollWidth > words.clientWidth + 0.5,
          oneLine: w.height < 24
        };
      })()`);
      expect(geometry, `at ${width}px`).toEqual({ inside: true, under: true, clipped: false, oneLine: true });
      await page.context().close();
    }
  });
});
