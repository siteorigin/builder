/**
 * The command menu gives the keyboard to what it selects (#4151): a section found on the site, or something it inserts,
 * can be acted on straight away from the canvas and its toolbar, rather than from the control the menu was opened from
 * (where Delete and Copy do nothing). An insert keeps the menu open until it has landed, so no key pressed meanwhile acts
 * on what was selected before; closed meanwhile, the menu puts focus back where it was, and it stays there.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { bundledWorkers, workerUrlBase } from './helpers/bundled-workers';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://command-menu-selection-focus.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

// The menu over the editor's landmarks as Editor draws them: the toolbar it is opened from, and the Edit canvas (its
// keys on) where the selection's toolbar is drawn.
const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { CommandMenu } from ${renderer('panels/CommandMenu')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { refKey } from ${JSON.stringify(resolve('src/shared/types'))};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'const state = window.__project;',
  'window.__store = useStore;',
  'window.__refKey = refKey;',
  'const home = state.site.homePageId;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', pageId: home, rightTab: 'inspect', dockOpen: true, keptSamples: [], selection: { owner: { kind: 'page', id: home }, instancePath: [], nodeId: state.pages[home].rootIds[0] }, snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [], history: { canUndo: false, canRedo: false, entries: [] } } }));",
  "function Modals() { const kind = useStore((s) => s.modal?.kind); return kind === 'cmdk' ? h(CommandMenu) : null; }",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', { className: 'editor' }, h('header', { className: 'toolbar' }, h('button', { id: 'opener' }, 'Home')), h('div', { className: 'canvas-holder' }, h('main', { id: 'canvas', className: 'canvas', tabIndex: -1, 'data-keys': 'selection', 'aria-label': 'Website preview', style: { width: '400px', height: '300px' } }, h('div', { id: 'chips' }))), h(Modals))));"
].join('\n');

/**
 * The preload bridge: every call answers nothing, but an edit, which waits until the test lets it land and then answers
 * that each node it inserts was made.
 */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__applies = [];
  window.__hold = () => { window.__gate = new Promise((r) => (window.__release = r)); };
  window.__hold();
  const project = new Proxy({}, { get: (_, key) =>
    key === 'apply' ? async (batch) => {
      window.__applies.push(batch);
      await window.__gate;
      // The save can answer before project:changed delivers the nodes. Until then the menu still owns the keys.
      const { state, results } = await window.__insert(batch.operations);
      const snapshot = { ...window.__store.getState().snapshot, state, revision: 2 };
      const publish = () => window.__store.setState({ snapshot });
      if (window.__delaySnapshot) window.__publish = publish;
      else publish();
      // A live session's guest gets no history entry back.
      return { ok: true, revision: 2, ...(window.__guest ? {} : { entryId: 'e' + window.__applies.length }), results };
    }
    : any('project.' + String(key)) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' ? undefined : any(String(key))) });
`;

async function bundle(): Promise<{ script: string; styles: string; workers: Record<string, string> }> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"', ...workerUrlBase(SITE) },
    plugins: [
      {
        name: 'command-menu-selection-focus',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the command menu did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles, workers: bundledWorkers(files) };
}

describe.skipIf(!browserInstalled)('focus after the command menu selects something (#4151)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string; workers: Record<string, string> };
  let page: Page;
  const errors: string[] = [];
  const project = JSON.stringify(createStarterState('business', 'Test Studio', false)).replace(/</g, '\\u003c');
  const packs = JSON.stringify(listThemes()).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built] = await Promise.all([bundle(), chromium.launch({ headless: true }).then((b) => (browser = b))]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })).newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.exposeFunction('__insert', (ops: Parameters<typeof applyOperations>[1]) => applyOperations(JSON.parse(project), ops));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (Object.hasOwn(built.workers, path))
        return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.workers[path] });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project}; window.__packs = ${packs};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
  });

  const search = () => page.getByRole('combobox', { name: 'Search pages, sections, content and commands' });
  const focused = () =>
    page.evaluate<string>(
      `document.activeElement?.getAttribute('role') === 'combobox' ? 'search' : document.activeElement?.id || document.activeElement?.tagName || ''`
    );
  const modal = () => page.evaluate<string | null>('window.__store.getState().modal?.kind ?? null');
  /** The menu opened from the toolbar, with `query` typed and the keyboard's highlight moved to `option`. */
  const openAt = async (query: string, option: (p: Page) => ReturnType<Page['locator']>) => {
    await page.locator('#opener').focus();
    await page.evaluate(`window.__store.setState({ modal: { kind: 'cmdk' } })`);
    await search().fill(query);
    // The worker's answer can still reorder the options. Choose in the finished list, as in the content tests.
    await page.locator('.cmdk-list[aria-busy="false"]').waitFor({ state: 'attached' });
    const target = option(page).first();
    await target.waitFor();
    const id = await target.getAttribute('id');
    for (let i = 0; i < 40 && (await search().getAttribute('aria-activedescendant')) !== id; i++) await page.keyboard.press('ArrowDown');
    expect(await search().getAttribute('aria-activedescendant')).toBe(id);
  };
  const frames = (n = 3) =>
    page.evaluate<void>(
      `new Promise((r) => { const next = (left) => (left ? requestAnimationFrame(() => next(left - 1)) : r()); next(${n}); })`
    );
  /** The nodes the first insert made. */
  const made = () => page.evaluate<string[]>('window.__applies[0].operations.flatMap((op) => (op.newNodeId ? [op.newNodeId] : []))');
  /** The selection's toolbar, drawn on the canvas for the selection as it is now. */
  const drawToolbar = () =>
    page.evaluate(`(() => {
      const chip = document.createElement('div');
      chip.className = 'ov-chip';
      chip.dataset.selection = window.__refKey(window.__store.getState().selection);
      chip.innerHTML = '<button id="chip-edit" tabindex="0">Edit text</button><button tabindex="-1">Duplicate</button>';
      document.getElementById('chips').append(chip);
    })()`);

  it('takes a section found on the site to the canvas, then to its toolbar, not back to the toolbar it was opened from', async () => {
    await openAt('services', (p) => p.getByRole('group', { name: 'On the site', exact: true }).getByRole('option'));
    const before = await page.evaluate('JSON.stringify(window.__store.getState().selection)');
    await page.keyboard.press('Enter');
    await expect.poll(modal).toBeNull();
    expect(await page.evaluate('JSON.stringify(window.__store.getState().selection)')).not.toBe(before);
    await expect.poll(focused).toBe('canvas');
    // It stays there through the frames in which the menu would have put focus back.
    await frames();
    expect(await focused()).toBe('canvas');
    await drawToolbar();
    await expect.poll(focused).toBe('chip-edit');
    expect(errors).toEqual([]);
  });

  it('keeps the menu open until an insert has landed, then gives the keyboard to what it made', async () => {
    await openAt('insert heading', (p) =>
      p.getByRole('group', { name: 'Insert', exact: true }).getByRole('option', { name: /^Insert Heading\b/ })
    );
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate<number>('window.__applies.length')).toBe(1);
    await frames();
    // Still open, and still the keyboard's: a second Enter makes nothing more.
    expect(await modal()).toBe('cmdk');
    expect(await focused()).toBe('search');
    await page.keyboard.press('Enter');
    await frames();
    expect(await page.evaluate<number>('window.__applies.length')).toBe(1);
    await page.evaluate('window.__delaySnapshot = true; window.__release()');
    await page.waitForFunction('!!window.__publish');
    await frames();
    expect(await modal()).toBe('cmdk');
    expect(await focused()).toBe('search');
    await page.evaluate('window.__publish()');
    await expect.poll(modal).toBeNull();
    // Selected: the Heading it made (on the page's top level it comes in a Section made for it).
    expect(
      await page.evaluate(
        'window.__applies[0].operations.find((op) => op.newNodeId === window.__store.getState().selection?.nodeId)?.primitive'
      )
    ).toBe('heading');
    await expect.poll(focused).toBe('canvas');
    await drawToolbar();
    await expect.poll(focused).toBe('chip-edit');
    expect(errors).toEqual([]);
  });

  it('gives the keyboard to what a guest inserts too, which no history entry comes back for', async () => {
    await page.evaluate('window.__guest = true');
    await openAt('insert heading', (p) =>
      p.getByRole('group', { name: 'Insert', exact: true }).getByRole('option', { name: /^Insert Heading\b/ })
    );
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate<number>('window.__applies.length')).toBe(1);
    await page.evaluate('window.__release()');
    await expect.poll(modal).toBeNull();
    await expect.poll(focused).toBe('canvas');
    await drawToolbar();
    await expect.poll(focused).toBe('chip-edit');
    expect(errors).toEqual([]);
  });

  it('takes a selection no canvas shows (Preview) to the Inspector, by way of where the menu was opened', async () => {
    await page.evaluate(`window.__store.setState({ mode: 'preview' }); delete document.getElementById('canvas').dataset.keys`);
    await openAt('insert heading', (p) =>
      p.getByRole('group', { name: 'Insert', exact: true }).getByRole('option', { name: /^Insert Heading\b/ })
    );
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate<number>('window.__applies.length')).toBe(1);
    await page.evaluate('window.__release()');
    await expect.poll(modal).toBeNull();
    expect(await page.evaluate('window.__store.getState().mode')).toBe('preview');
    // Not left on nothing (where Delete would act on the selection): back where the menu was opened.
    await expect.poll(focused).toBe('opener');
    // Then the Inspector, once it shows the selection.
    await page.evaluate(
      `document.querySelector('.editor').insertAdjacentHTML('beforeend', '<div id="dock-panel-inspect"><div class="section"><div class="section-body"><input id="insp-field" aria-label="Title"></div></div></div>')`
    );
    await expect.poll(focused).toBe('insp-field');
    expect(errors).toEqual([]);
  });

  it('leaves focus where the author takes it while the Inspector is on its way', async () => {
    await page.evaluate(`window.__store.setState({ mode: 'preview' }); delete document.getElementById('canvas').dataset.keys`);
    await openAt('insert heading', (p) =>
      p.getByRole('group', { name: 'Insert', exact: true }).getByRole('option', { name: /^Insert Heading\b/ })
    );
    // The author moves on the moment focus is back where the menu was opened, before another frame is drawn.
    await page.evaluate(
      `document.querySelector('.toolbar').insertAdjacentHTML('beforeend', '<button id="other">Other</button>');
       document.getElementById('opener').addEventListener('focusin', () => document.getElementById('other').focus(), { once: true })`
    );
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate<number>('window.__applies.length')).toBe(1);
    await page.evaluate('window.__release()');
    await expect.poll(focused).toBe('other');
    await page.evaluate(
      `document.querySelector('.editor').insertAdjacentHTML('beforeend', '<div id="dock-panel-inspect"><div class="section"><div class="section-body"><input id="insp-field" aria-label="Title"></div></div></div>')`
    );
    await frames(6);
    expect(await focused()).toBe('other');
    expect(errors).toEqual([]);
  });

  it('leaves focus where the menu put it back when it is closed before the insert lands', async () => {
    await openAt('insert heading', (p) =>
      p.getByRole('group', { name: 'Insert', exact: true }).getByRole('option', { name: /^Insert Heading\b/ })
    );
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate<number>('window.__applies.length')).toBe(1);
    await page.keyboard.press('Escape');
    await expect.poll(modal).toBeNull();
    await expect.poll(focused).toBe('opener');
    await page.evaluate('window.__release()');
    const ids = await made();
    await expect.poll(async () => ids.includes(await page.evaluate<string>('window.__store.getState().selection?.nodeId'))).toBe(true);
    await frames(6);
    expect(await focused()).toBe('opener');
    expect(errors).toEqual([]);
  });

  it('leaves a menu opened again meanwhile open and focused when an earlier insert lands', async () => {
    await openAt('insert heading', (p) =>
      p.getByRole('group', { name: 'Insert', exact: true }).getByRole('option', { name: /^Insert Heading\b/ })
    );
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate<number>('window.__applies.length')).toBe(1);
    await page.keyboard.press('Escape');
    await expect.poll(modal).toBeNull();
    await page.evaluate(`window.__store.setState({ modal: { kind: 'cmdk' } })`);
    await expect.poll(focused).toBe('search');
    await page.evaluate('window.__release()');
    const ids = await made();
    await expect.poll(async () => ids.includes(await page.evaluate<string>('window.__store.getState().selection?.nodeId'))).toBe(true);
    await frames(6);
    expect(await modal()).toBe('cmdk');
    expect(await focused()).toBe('search');
    expect(errors).toEqual([]);
  });
});
