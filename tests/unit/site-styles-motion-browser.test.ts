/**
 * Site styles > Motion (#3507): the site's entrance style, speed and page transition (#3511), each choice one edit and
 * one undo step, keeping the others. The real panel and store run in a real browser; what the panel sends is applied by a real project session.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { PANEL_DEFAULTS } from '../../src/renderer/src/lib/layout';
import { ProjectSession } from '../../src/main/project/session';
// The panel reaches the page through the bundle alone: imported here too, so a change to it runs this file.
import '../../src/renderer/src/panels/SiteStyles.tsx?raw';
import '../../src/renderer/src/panels/SiteMotion.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://site-styles-motion.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  `import ${src('renderer/src/styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SiteStyles } from ${src('renderer/src/panels/SiteStyles')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  'registerPacks(window.__packs);',
  // The panel as the dock holds it, at the width the test names.
  "const root = createRoot(document.getElementById('root'));",
  "window.mount = (state, width, revision = 1) => { flushSync(() => useStore.setState({ screen: 'editor', snapshot: { state, revision, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } })); flushSync(() => root.render(h('aside', { className: 'dock', style: { width: width + 'px', height: '860px', display: 'flex', flexDirection: 'column' } }, h('div', { className: 'dock-panel', style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' } }, h(SiteStyles))))); };"
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on' || path.endsWith('.on') || /\\.on[A-Z]/.test(path)) return () => {};
      if (path === 'project.apply') return window.calls.push(args), new Promise((done) => window.replies.push(done));
      if (path === 'app.info') return Promise.resolve({ dev: false });
      return Promise.resolve(undefined);
    }
  });
  window.calls = [];
  window.replies = [];
  window.builder = any('');
`;

async function bundle(): Promise<{ script: string; styles: string }> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [{ name: 'site-styles-motion', enforce: 'pre', resolveId: (id) => (id === '\0entry' ? id : null), load: (id) => (id === '\0entry' ? ENTRY : null) }],
    build: { write: false, minify: false, cssCodeSplit: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('Site styles did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

type Call = [{ operations: EditOperation[]; expectedRevision?: number }, { label: string; coalesceKey?: string }];

describe.skipIf(!browserInstalled)('Site styles’ Motion (#3507)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  let dir: string;
  const packs = JSON.stringify(listThemes()).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'so-motion-panel-'));
    context = await browser.newContext({ viewport: { width: 600, height: 900 }, reducedMotion: 'reduce' });
    context.setDefaultTimeout(10_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__packs = ${packs};</script><script src="/app.js"></script></body>` });
    });
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    rmSync(dir, { recursive: true, force: true });
    expect(errors).toEqual([]);
  });

  const show = (state: ProjectState, revision = 0) => page.evaluate(`window.mount(${JSON.stringify(state)}, ${PANEL_DEFAULTS.right}, ${revision})`);
  /** Answer the oldest unanswered edit, and show the project as it left it. */
  const answer = async (state: ProjectState, revision: number) => {
    await page.evaluate(`window.replies.shift()({ ok: true, revision: ${revision}, results: [] })`);
    await show(state, revision);
  };
  const entrance = () => page.getByRole('combobox', { name: 'Entrance style', exact: true });
  const speed = () => page.getByRole('combobox', { name: 'Speed', exact: true });
  const transition = () => page.getByRole('combobox', { name: 'Page transition', exact: true });
  /** Choose, and take the one edit the panel sent for it. */
  const choose = async (select: ReturnType<typeof entrance>, value: string): Promise<Call> => {
    await page.evaluate('window.calls.length = 0');
    await select.selectOption(value);
    await expect.poll(() => page.evaluate('window.calls.length')).toBe(1);
    return page.evaluate<Call>('window.calls[0]');
  };

  it('offers each entrance and speed, showing none at standard speed on a site with no motion style', async () => {
    await show(createStarterState('business', 'Test Studio', false));
    await expect.poll(() => entrance().inputValue()).toBe('none');
    expect(await speed().inputValue()).toBe('standard');
    expect(await entrance().locator('option').allTextContents()).toEqual(['None', 'Fade', 'Lift', 'Subtle scale']);
    expect(await speed().locator('option').allTextContents()).toEqual(['Brisk', 'Standard', 'Leisurely']);
    expect(await transition().inputValue()).toBe('none');
    expect(await transition().locator('option').allTextContents()).toEqual(['None', 'Cross-fade']);
    const section = page.locator('[data-section="tok-motion"]');
    expect(await section.innerText()).toContain('reduced motion');
    expect(await section.innerText()).toContain('header, footer or navigation');
  });

  it('writes one undoable edit for each choice, keeping the other', async () => {
    const session = await ProjectSession.create(dir, createStarterState('business', 'Test Studio', false));
    const start = session.historyInfo().entries.length;
    await show(session.state);
    const steps = [
      [entrance, 'lift', { entrance: 'lift', speed: 'standard' }, 'Change entrance style'],
      [speed, 'brisk', { entrance: 'lift', speed: 'brisk' }, 'Change motion speed'],
      [entrance, 'none', { entrance: 'none', speed: 'brisk' }, 'Change entrance style'],
      [speed, 'leisurely', { entrance: 'none', speed: 'leisurely' }, 'Change motion speed']
    ] as const;
    for (const [select, value, motion, label] of steps) {
      const [batch, opts] = await choose(select(), value);
      expect(batch.operations).toEqual([{ type: 'token.setMotion', motion }]);
      // Planned from the project as shown, and refused if it has moved on.
      expect(batch.expectedRevision).toBe(session.revision);
      expect(opts.label).toBe(label);
      // Nothing joins it to the change before.
      expect(opts.coalesceKey).toBeUndefined();
      expect((await session.apply(batch, opts)).ok).toBe(true);
      await answer(session.state, session.revision);
      await expect.poll(() => select().inputValue()).toBe(value);
    }
    expect(session.historyInfo().entries.length).toBe(start + 4);
    for (const [e, s] of [['none', 'brisk'], ['lift', 'brisk'], ['lift', 'standard'], ['none', 'standard']]) {
      expect((await session.undo()).ok).toBe(true);
      await show(session.state, session.revision);
      await expect.poll(() => entrance().inputValue()).toBe(e);
      expect(await speed().inputValue()).toBe(s);
    }
    expect(session.state.tokens.motion).toBeUndefined();
  });

  it('sets the page transition as one undoable edit, kept by the entrance and speed, and None takes it out (#3511)', async () => {
    const session = await ProjectSession.create(dir, createStarterState('business', 'Test Studio', false));
    const start = session.historyInfo().entries.length;
    await show(session.state);
    const steps = [
      [transition, 'cross-fade', { entrance: 'none', speed: 'standard', pageTransition: 'cross-fade' }, 'Change page transition', { entrance: 'none', speed: 'standard', pageTransition: 'cross-fade' }],
      [entrance, 'fade', { entrance: 'fade', speed: 'standard', pageTransition: 'cross-fade' }, 'Change entrance style', { entrance: 'fade', speed: 'standard', pageTransition: 'cross-fade' }],
      [speed, 'brisk', { entrance: 'fade', speed: 'brisk', pageTransition: 'cross-fade' }, 'Change motion speed', { entrance: 'fade', speed: 'brisk', pageTransition: 'cross-fade' }],
      // None is no transition at all: the style keeps only its entrance and speed.
      [transition, 'none', { entrance: 'fade', speed: 'brisk', pageTransition: 'none' }, 'Change page transition', { entrance: 'fade', speed: 'brisk' }]
    ] as const;
    for (const [select, value, motion, label, stored] of steps) {
      const [batch, opts] = await choose(select(), value);
      expect(batch.operations).toEqual([{ type: 'token.setMotion', motion }]);
      expect(batch.expectedRevision).toBe(session.revision);
      expect(opts.label).toBe(label);
      expect((await session.apply(batch, opts)).ok).toBe(true);
      expect(session.state.tokens.motion).toEqual(stored);
      await answer(session.state, session.revision);
      await expect.poll(() => select().inputValue()).toBe(value);
    }
    expect(session.historyInfo().entries.length).toBe(start + 4);
    expect((await session.undo()).ok).toBe(true);
    await show(session.state, session.revision);
    await expect.poll(() => transition().inputValue()).toBe('cross-fade');
    expect(session.state.tokens.motion).toEqual({ entrance: 'fade', speed: 'brisk', pageTransition: 'cross-fade' });
  });

  it('keeps a choice made before the one before it is saved', async () => {
    const session = await ProjectSession.create(dir, createStarterState('business', 'Test Studio', false));
    await show(session.state);
    await entrance().selectOption('lift');
    await speed().selectOption('brisk');
    const sent = (i: number) => page.evaluate<Call>(`window.calls[${i}]`);
    await expect.poll(() => page.evaluate('window.calls.length')).toBe(1);
    const first = await sent(0);
    expect((await session.apply(first[0], first[1])).ok).toBe(true);
    await answer(session.state, session.revision);
    await expect.poll(() => page.evaluate('window.calls.length')).toBe(2);
    const second = await sent(1);
    expect(second[0].operations).toEqual([{ type: 'token.setMotion', motion: { entrance: 'lift', speed: 'brisk' } }]);
    expect((await session.apply(second[0], second[1])).ok).toBe(true);
    expect((await session.undo()).ok).toBe(true);
    expect(session.state.tokens.motion).toEqual({ entrance: 'lift', speed: 'standard' });
  });
});
