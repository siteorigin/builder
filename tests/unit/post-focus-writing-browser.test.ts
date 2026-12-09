/**
 * Focus writing mode (#3028), in the real editor with its own styles: the article bar's toggle hides the rails and the
 * side panels and gives the writer the window, its prose still centred at its measure; the writer is never rebuilt, so
 * the caret, the selection, the scroll and the words not yet saved stay; Escape in the writer leaves it once a dialog
 * has had the key; F6 never lands in a pane out of sight; and leaving shows the panels as they were.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { RichText } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { run } from './fixtures/seo-site';
// Imported only so a change to these reaches this test through the import graph (test:changed runs the tests a branch's
// changes reach). The page bundles the editor for the browser below.
import '../../src/renderer/src/lib/focus-writing.ts?raw';
import '../../src/renderer/src/panels/PostWriter.tsx?raw';
import '../../src/renderer/src/styles/layout.css?raw';
import '../../src/renderer/src/lib/pane-cycle.ts?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://post-focus-writing.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Editor } from ${renderer('Editor')};`,
  `import { setState, useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'window.__store = useStore;',
  'window.__set = setState;',
  'const state = window.__project;',
  'flushSync(() => useStore.setState({',
  "  screen: 'editor', mode: 'edit', pageId: state.site.homePageId, selection: null, rightTab: 'inspect', dockOpen: false, aiOpen: true,",
  "  workspace: 'posts', leftTab: 'posts', post: { collectionId: 'posts', entryId: 'en_one' }, postView: 'write', contentCollection: 'posts',",
  "  settings: { ai: { provider: 'local', models: { local: 'test-model' }, local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} }, sendOnEnter: true }, developerMode: false }, providers: [], conversation: { id: 'c_1', title: 'New', createdAt: '2026-12-01T00:00:00.000Z', messages: [] },",
  "  snapshot: { state, revision: 1, workspaceKey: 'w1', dir: '/project', conflicts: [], recentExports: [], diagnostics: [], recoveryNotes: [], missingAssets: [], history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }",
  '}));',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Editor)));"
].join('\n');

/** The preload bridge, on macOS: every call answers nothing, whether its answer is awaited or used at once. */
const BRIDGE = `
  const any = (called) => new Proxy(function () {}, {
    get: (_, key) => (key === 'platform' ? 'darwin' : key === 'info' ? () => Promise.resolve({ dev: false }) : key === 'then' ? (called ? (ok, fail) => Promise.resolve(undefined).then(ok, fail) : undefined) : typeof key === 'symbol' ? undefined : any(false)),
    apply: () => any(true)
  });
  window.builder = any(false);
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
        name: 'post-focus-writing',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the editor did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
const para = (text: string): RichText => [{ type: 'p', spans: [{ text }] }];
/** A long article, so the writer scrolls. */
const body: RichText = Array.from(
  { length: 60 },
  (_, i) => para(`Paragraph ${i + 1} of the spring open studio article, long enough to wrap at the writer’s measure.`)[0]
);

describe.skipIf(!browserInstalled)('focus writing mode in the article writer (#3028)', { timeout: 120_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page | null = null;
  let errors: string[] = [];
  const project = run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_one', title: 'Spring open studio', publishedAt: '2027-03-02', body },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_two',
      title: 'Winter hours',
      publishedAt: '2026-11-14',
      body: para('Short.')
    },
    {
      type: 'collection.create',
      collectionId: 'team',
      kind: 'structured',
      singularName: 'Team member',
      hasBody: false,
      pages: { detail: false, archive: false }
    },
    { type: 'entry.create', collectionId: 'team', entryId: 'en_ana', title: 'Ana' }
  );
  const packs = json(listThemes());

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    page = null;
    // The editor's own errors only: the bridge stand-in answers every call with nothing a caller can use.
    expect(
      errors.filter((e) => !/is not a function|Cannot read properties of undefined|convert object to primitive|is not iterable/i.test(e))
    ).toEqual([]);
    errors = [];
  });

  const open = async (width = 1400) => {
    const context = await browser.newContext({ viewport: { width, height: 860 }, reducedMotion: 'reduce' });
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      if (path !== '/') return route.fulfill({ status: 404, body: '' });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body style="height:100vh;margin:0"><div id="root" style="height:100%"></div><script>${BRIDGE}window.__project = ${json(project)}; window.__packs = ${packs};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('.post-writer-holder .post-body').waitFor();
    return page;
  };

  const toggle = () => page!.locator('.post-bar').getByRole('button', { name: 'Focus writing', exact: true });
  /** Runs `body` in the page: the tests are type-checked without the DOM's types, so the page's code is a string. */
  const inPage = <T>(body: string) => page!.evaluate<T>(`(async () => { ${body} })()`);
  const set = (p: object) => inPage<void>(`window.__set(${JSON.stringify(p)});`);
  /** What the window draws around the writer, and where the writer and its page sit. */
  type Layout = {
    leftRail: boolean;
    rightRail: boolean;
    sidebar: boolean;
    ai: boolean;
    seams: boolean;
    toolbar: boolean;
    bar: boolean;
    holder: { left: number; right: number };
    page: { left: number; right: number; width: number };
    window: number;
  };
  const layout = () =>
    inPage<Layout>(`
      const drawn = (sel) => [...document.querySelectorAll(sel)].some((el) => el.getClientRects().length > 0);
      const box = (sel) => document.querySelector(sel).getBoundingClientRect();
      const holder = box('.post-writer-holder');
      const pg = box('.post-page');
      // The prose's room: the scroller's content box, without its scrollbar's gutter (a classic scrollbar on Linux).
      const sc = document.querySelector('.post-writer-holder .post-scroll');
      const room = { left: sc.getBoundingClientRect().left + sc.clientLeft, right: sc.getBoundingClientRect().left + sc.clientLeft + sc.clientWidth };
      return {
        leftRail: drawn('.rail:not(.rail-right)'), rightRail: drawn('.rail-right'), sidebar: drawn('#editor-sidebar'), ai: drawn('#editor-ai'),
        seams: drawn('.seam'), toolbar: drawn('.toolbar'), bar: drawn('.post-bar'),
        holder: { left: Math.round(holder.left), right: Math.round(holder.right) },
        page: { left: pg.left - room.left, right: room.right - pg.right, width: pg.width },
        window: window.innerWidth
      };`);
  type Panels = {
    leftTab: unknown;
    workspace: unknown;
    dockOpen: unknown;
    aiOpen: unknown;
    leftWidth: unknown;
    rightWidth: unknown;
    focusWriting: boolean;
  };
  const store = () =>
    inPage<Panels>(`
      const s = window.__store.getState();
      return { leftTab: s.leftTab, workspace: s.workspace, dockOpen: s.dockOpen, aiOpen: s.aiOpen, leftWidth: s.leftWidth, rightWidth: s.rightWidth, focusWriting: s.focusWriting !== null };`);
  const focusing = () => store().then((s) => s.focusWriting);
  /** Pressed where it is, as a hand would: Playwright's own click scrolls the writer first to reach the sticky bar. */
  const press = async () => {
    const box = (await toggle().boundingBox())!;
    await page!.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };

  it('hides the rails and side panels behind a pressed toggle, with the bar and the measure kept, and shows them again as they were', async () => {
    await open();
    const before = await layout();
    expect(before).toMatchObject({ leftRail: true, rightRail: true, sidebar: true, ai: true });
    const panels = await store();
    await expect.poll(() => toggle().getAttribute('aria-pressed')).toBe('false');
    expect(await toggle().getAttribute('aria-keyshortcuts')).toBeNull();

    await toggle().click();
    expect(await toggle().getAttribute('aria-pressed')).toBe('true');
    // Its way out is said: Escape.
    expect(await toggle().getAttribute('aria-keyshortcuts')).toBe('Escape');
    const on = await layout();
    expect(on).toMatchObject({ leftRail: false, rightRail: false, sidebar: false, ai: false, seams: false, toolbar: true, bar: true });
    expect(on.holder).toEqual({ left: 0, right: on.window });
    // The prose keeps its measure, centred in the wider writer.
    expect(on.page.width).toBeCloseTo(before.page.width, 0);
    expect(Math.abs(on.page.left - on.page.right)).toBeLessThan(2);
    // Nothing about the panels changed underneath.
    expect(await store()).toEqual({ ...panels, focusWriting: true });

    await toggle().click();
    expect(await toggle().getAttribute('aria-pressed')).toBe('false');
    expect(await layout()).toEqual(before);
    expect(await store()).toEqual(panels);
  });

  it('keeps the writer, its caret, selection, scroll and unsaved words, either way', async () => {
    await open();
    await page!.locator('.post-writer-holder .post-body p').nth(30).click();
    await page!.keyboard.press('End');
    await page!.keyboard.type(' Not saved yet.');
    // A selection across words, backwards, in the middle of the writer.
    await inPage<void>(`
      const p = document.querySelectorAll('.post-body p')[30];
      getSelection().setBaseAndExtent(p.firstChild, 20, p.firstChild, 8);
      p.scrollIntoView({ block: 'center' });
      document.querySelector('.post-body').marked = true;`);
    type Read = {
      same: boolean;
      focused: boolean;
      anchor: number;
      focus: number;
      selected: string;
      text: string | null;
      saved: boolean;
      caretTop: number;
    };
    const read = () =>
      inPage<Read>(`
        const sel = getSelection();
        const p = document.querySelectorAll('.post-body p')[30];
        const body = window.__store.getState().snapshot.state.collections.posts.entries.en_one.body;
        return {
          same: document.querySelector('.post-body').marked === true,
          focused: document.activeElement === document.querySelector('.post-body'),
          anchor: sel.anchorOffset, focus: sel.focusOffset, selected: sel.toString(),
          text: p.textContent,
          saved: JSON.stringify(body).includes('Not saved yet.'),
          caretTop: Math.round(p.getBoundingClientRect().top)
        };`);
    // Once the bar's save state has settled: it sits over the writer's top and its height may change as the words save.
    await page!.waitForTimeout(1500);
    const before = await read();
    expect(before).toMatchObject({ same: true, focused: true, anchor: 20, focus: 8, saved: false });
    expect(before.text).toContain('Not saved yet.');
    const rest = (r: Read) => ({ ...r, caretTop: undefined });

    await press();
    await expect.poll(focusing).toBe(true);
    // After the frames the place is held for.
    await page!.waitForTimeout(200);
    const on = await read();
    expect(rest(on)).toEqual(rest(before));
    // The line being written stays where it was on screen, though the bar above it unwraps in the wider writer.
    expect(Math.abs(on.caretTop - before.caretTop)).toBeLessThanOrEqual(2);

    // Escape from the text leaves it, the caret and the words still there.
    await page!.keyboard.press('Escape');
    await expect.poll(focusing).toBe(false);
    await page!.waitForTimeout(200);
    const off = await read();
    expect(rest(off)).toEqual(rest(before));
    expect(Math.abs(off.caretTop - before.caretTop)).toBeLessThanOrEqual(2);
    // The browser's own scroll anchoring is back once the place has settled.
    expect(await inPage<string>(`return document.querySelector('.post-writer-holder .post-scroll').style.overflowAnchor;`)).toBe('');
  });

  it('gives the browser its scroll anchoring back after toggles in quick succession', async () => {
    await open();
    await page!.locator('.post-writer-holder .post-body p').nth(20).click();
    // Twice in one frame, the second before the first's place has settled.
    await inPage<void>(`const b = document.querySelector('.post-focus-btn'); b.click(); b.click();`);
    await page!.waitForTimeout(200);
    expect(await focusing()).toBe(false);
    expect(await inPage<string>(`return document.querySelector('.post-writer-holder .post-scroll').style.overflowAnchor;`)).toBe('');
  });

  it('keeps a field’s caret, selection and unsaved words, and its Escape is the field’s first', async () => {
    await open();
    const title = page!.locator('.post-writer-holder .post-title-input');
    await title.click();
    await page!.keyboard.press('End');
    await page!.keyboard.type(' draft');
    // Once what typing set off has settled, with the title in view again (the writer scrolls itself meanwhile).
    await page!.waitForTimeout(1500);
    await inPage<void>(`
      document.querySelector('.post-writer-holder .post-scroll').scrollTop = 0;
      document.querySelector('.post-title-input').setSelectionRange(2, 6, 'backward');`);
    await page!.waitForTimeout(100);
    const field = () =>
      inPage<{ active: boolean; start: number; end: number; dir: string; value: string; top: number }>(`
      const t = document.querySelector('.post-title-input');
      return { active: document.activeElement === t, start: t.selectionStart, end: t.selectionEnd, dir: t.selectionDirection, value: t.value, top: Math.round(t.getBoundingClientRect().top) };`);
    const before = await field();
    expect({ ...before, top: undefined }).toEqual({
      active: true,
      start: 2,
      end: 6,
      dir: 'backward',
      value: 'Spring open studio draft',
      top: undefined
    });
    await press();
    await expect.poll(focusing).toBe(true);
    await page!.waitForTimeout(200);
    const on = await field();
    // Its text and selection stay, and it stays in view: at the writer's top, only the bar above it unwrapping moves it.
    expect({ ...on, top: undefined }).toEqual({ ...before, top: undefined });
    expect(on.top).toBeGreaterThan(0);
    expect(on.top).toBeLessThanOrEqual(before.top);
    // Escape puts the field's saved text back, and only that; the next one, with the field left, ends the mode.
    await page!.keyboard.press('Escape');
    expect(await focusing()).toBe(true);
    await page!.keyboard.press('Escape');
    await expect.poll(focusing).toBe(false);
  });

  it('lets a dialog have Escape first', async () => {
    await open();
    await toggle().click();
    await page!.locator('.post-writer-holder .post-body p').first().click();
    await set({ modal: { kind: 'cmdk' } });
    await page!.getByRole('dialog').waitFor();
    await page!.keyboard.press('Escape');
    await expect.poll(() => page!.getByRole('dialog').count()).toBe(0);
    expect(await focusing()).toBe(true);
    // The next Escape, back in the writer, is the mode's.
    await page!.locator('.post-writer-holder .post-body p').first().click();
    await page!.keyboard.press('Escape');
    await expect.poll(focusing).toBe(false);
  });

  it('never moves focus into a pane out of sight, from F6 or from the toggle', async () => {
    await open();
    // Focus last left in the sidebar and the AI column: F6 would go back there.
    await page!.locator('#editor-sidebar button').first().focus();
    await page!.locator('#editor-ai .ai-column-title').focus();
    // Pressed without the mouse taking focus to it, while focus is in the AI column, which goes: focus comes to the toggle.
    await inPage<void>(`document.querySelector('.post-focus-btn').click();`);
    expect(await inPage<boolean>(`return document.activeElement === document.querySelector('.post-focus-btn');`)).toBe(true);
    const where = () =>
      inPage<string>(`
        const a = document.activeElement;
        return a?.closest('.toolbar, .mode-band') ? 'toolbar' : a?.closest('.post-writer-holder') ? 'main' : a?.closest('.rail, #editor-sidebar, #editor-dock, #editor-ai') ? 'hidden' : 'other';`);
    const visited = new Set<string>();
    for (let i = 0; i < 6; i++) {
      await page!.keyboard.press('F6');
      visited.add(await where());
      await page!.keyboard.press('Shift+F6');
      visited.add(await where());
    }
    expect([...visited].sort()).toEqual(['main', 'toolbar']);
  });

  it('ends when the writer is left, with the panels as they were', async () => {
    await open();
    const panels = await store();
    await toggle().click();
    expect(await focusing()).toBe(true);
    // Another article opened from the store, as the Content list would.
    await set({ post: { collectionId: 'posts', entryId: 'en_two' } });
    await expect.poll(focusing).toBe(false);
    await expect.poll(() => page!.locator('.post-writer-holder .post-title-input').inputValue()).toBe('Winter hours');
    expect(await layout()).toMatchObject({ leftRail: true, rightRail: true, sidebar: true, ai: true });
    expect(await toggle().getAttribute('aria-pressed')).toBe('false');
    // Its preview on the canvas: the writer goes, and Preview puts the side panels away for the canvas (#4051).
    await toggle().click();
    expect(await focusing()).toBe(true);
    await set({ postView: 'preview', mode: 'preview' });
    await expect.poll(focusing).toBe(false);
    expect(await store()).toEqual({ ...panels, leftTab: null, dockOpen: false, aiOpen: false });
    expect(await inPage<boolean>(`return document.querySelector('.post-writer-holder').hidden;`)).toBe(true);
    expect(await inPage<boolean>(`return document.querySelector('.workspace').classList.contains('focus-writing');`)).toBe(false);
  });

  it('keeps a seam’s tooltip under the writer’s bar where a Back row lowers it (#4950)', async () => {
    await open();
    await set({ aiOpen: false });
    await inPage<void>(`
      const s = window.__store.getState();
      window.__set({ contentReturn: { opening: 'w1', view: { kind: 'page', pageId: s.pageId }, section: { owner: { kind: 'page', id: s.pageId }, instancePath: [], nodeId: 'n' } } });`);
    await page!.locator('.post-writer-holder .post-back').waitFor();
    // Focus given by a script in a page nothing has been pressed in counts as the keyboard's.
    await page!.locator('.seam.right .resizer').focus();
    const bar = (await page!.locator('.post-writer-holder .post-bar').boundingBox())!;
    const tip = page!.locator('.tip');
    await expect.poll(async () => (await tip.boundingBox())?.y ?? -1).toBeGreaterThanOrEqual(bar.y + bar.height);
  });

  it('follows the writer’s bar down as a resize from the seam wraps it under an open tooltip (#4950)', async () => {
    // One row as it opens (the writer is 760px wide); the right panel at its widest leaves the writer under 620px, where the bar wraps.
    await open(1400);
    await set({ aiOpen: false, dockOpen: true });
    const bar = page!.locator('.post-writer-holder .post-bar');
    const oneRow = (await bar.boundingBox())!.height;
    await page!.locator('.seam.right .resizer').focus();
    const tip = page!.locator('.tip');
    await tip.waitFor();
    await page!.keyboard.press('End');
    await expect.poll(async () => (await bar.boundingBox())!.height).toBeGreaterThan(oneRow);
    const box = (await bar.boundingBox())!;
    await expect.poll(async () => (await tip.boundingBox())?.y ?? -1).toBeGreaterThanOrEqual(box.y + box.height);
  });

  it('is not offered in a record’s form', async () => {
    await open();
    await set({ post: { collectionId: 'team', entryId: 'en_ana' } });
    await page!.locator('.post-writer-holder .post-title-input').waitFor();
    await expect.poll(() => page!.locator('.post-writer-holder .post-bar').count()).toBe(1);
    expect(await toggle().count()).toBe(0);
  });
});
