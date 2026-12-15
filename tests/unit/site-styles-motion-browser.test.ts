/**
 * Site styles > Motion (#3507): the site's entrance style, speed and page transition (#3511), each choice one edit and
 * one undo step, keeping the others, and the theme's default motion (#3510) shown as the theme's until the site has its
 * own. The real panel and store run in a real browser; what the panel sends is applied by a real project session.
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
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'site-styles-motion',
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
  // Beside them, Foundation under another ID without a default motion style (#3510): what a theme without one shows.
  const foundation = listThemes().find((t) => t.id === 'foundation')!;
  // and one designed to fade in slowly.
  const packs = JSON.stringify([
    ...listThemes(),
    { ...foundation, id: 'still', name: 'Still', defaults: {} },
    { ...foundation, id: 'calm', name: 'Calm', defaults: { motion: { entrance: 'fade', speed: 'leisurely' } } }
  ]).replace(/</g, '\\u003c');
  const onTheme = (themeId: string, motion?: ProjectState['tokens']['motion']): ProjectState => {
    const s = createStarterState('business', 'Test Studio', false);
    return { ...s, site: { ...s.site, themeId }, tokens: { ...s.tokens, ...(motion ? { motion } : {}) } };
  };
  const stillSite = () => onTheme('still');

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
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__packs = ${packs};</script><script src="/app.js"></script></body>`
      });
    });
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    rmSync(dir, { recursive: true, force: true });
    expect(errors).toEqual([]);
  });

  /** Site styles shows one section at a time, chosen from its list (#6719): back to the list first when another is open. */
  const showSection = async (id: string) => {
    if (await page.locator(`#site-styles-section-${id}`).isVisible()) return;
    const back = page.locator('.ss-section:not([hidden]) .ss-back');
    if (await back.count()) await back.click();
    await page.locator(`#site-styles-row-${id}`).click();
  };
  /** Site styles at its Motion section (chosen once, and kept as the project changes). */
  const show = async (state: ProjectState, revision = 0) => {
    await page.evaluate(`window.mount(${JSON.stringify(state)}, ${PANEL_DEFAULTS.right}, ${revision})`);
    await showSection('tok-motion');
  };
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

  const source = () => page.locator('.ss-motion-source');
  const reset = () => page.getByRole('button', { name: "Set Motion back to the theme's motion, Lift, Standard speed" });

  it('shows the theme’s default motion on a site without a style of its own, named as the theme’s (#3510)', async () => {
    await show(createStarterState('business', 'Test Studio', false));
    await expect.poll(() => entrance().inputValue()).toBe('lift');
    expect(await speed().inputValue()).toBe('standard');
    expect(await source().getAttribute('data-motion-source')).toBe('theme');
    expect(await source().innerText()).toMatch(/^Foundation’s default motion\. Change it here, or choose None to turn it off\.$/);
    expect(await reset().count()).toBe(0);
  });

  it('offers each entrance and speed, showing none at standard speed on a site whose theme has no motion style', async () => {
    await show(stillSite());
    await expect.poll(() => entrance().inputValue()).toBe('none');
    expect(await speed().inputValue()).toBe('standard');
    // Nothing to name or go back to.
    expect(await source().count()).toBe(0);
    expect(await entrance().locator('option').allTextContents()).toEqual(['None', 'Fade', 'Lift', 'Subtle scale']);
    expect(await speed().locator('option').allTextContents()).toEqual(['Brisk', 'Standard', 'Leisurely']);
    expect(await transition().inputValue()).toBe('none');
    expect(await transition().locator('option').allTextContents()).toEqual(['None', 'Cross-fade']);
    const section = page.locator('#site-styles-panel-tok-motion');
    expect(await section.innerText()).toContain('reduced motion');
    expect(await section.innerText()).toContain('header, footer or navigation');
  });

  it('writes one undoable edit for each choice, keeping the other', async () => {
    const session = await ProjectSession.create(dir, createStarterState('business', 'Test Studio', false));
    const start = session.historyInfo().entries.length;
    await show(session.state);
    // From the theme's Lift at the standard speed: a speed alone keeps its entrance, and None turns it off.
    const steps = [
      [speed, 'brisk', { entrance: 'lift', speed: 'brisk' }, 'Change motion speed'],
      [entrance, 'none', { entrance: 'none', speed: 'brisk' }, 'Change entrance style'],
      [speed, 'leisurely', { entrance: 'none', speed: 'leisurely' }, 'Change motion speed'],
      [entrance, 'fade', { entrance: 'fade', speed: 'leisurely' }, 'Change entrance style']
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
    for (const [e, s] of [
      ['none', 'leisurely'],
      ['none', 'brisk'],
      ['lift', 'brisk'],
      ['lift', 'standard']
    ]) {
      expect((await session.undo()).ok).toBe(true);
      await show(session.state, session.revision);
      await expect.poll(() => entrance().inputValue()).toBe(e);
      expect(await speed().inputValue()).toBe(s);
    }
    expect(session.state.tokens.motion).toBeUndefined();
    expect(await source().getAttribute('data-motion-source')).toBe('theme');
  });

  it('puts the theme’s motion back once the site has its own, in one undoable edit (#3510)', async () => {
    const session = await ProjectSession.create(dir, createStarterState('business', 'Test Studio', false));
    await show(session.state);
    const [off, offOpts] = await choose(entrance(), 'none');
    expect((await session.apply(off, offOpts)).ok).toBe(true);
    await answer(session.state, session.revision);
    await expect.poll(() => source().getAttribute('data-motion-source')).toBe('site');
    expect(await source().innerText()).toContain('Changed from Foundation’s default (Lift, Standard speed).');
    await page.evaluate('window.calls.length = 0');
    await reset().click();
    await expect.poll(() => page.evaluate('window.calls.length')).toBe(1);
    const [batch, opts] = await page.evaluate<Call>('window.calls[0]');
    expect(batch.operations).toEqual([{ type: 'token.setMotion', motion: null }]);
    expect(batch.expectedRevision).toBe(session.revision);
    expect(opts.label).toBe('Use the theme’s motion');
    const history = session.historyInfo().entries.length;
    expect((await session.apply(batch, opts)).ok).toBe(true);
    expect(session.state.tokens.motion).toBeUndefined();
    expect(session.historyInfo().entries.length).toBe(history + 1);
    await answer(session.state, session.revision);
    await expect.poll(() => entrance().inputValue()).toBe('lift');
    expect(await source().getAttribute('data-motion-source')).toBe('theme');
    expect(await reset().count()).toBe(0);
  });

  it('sets the page transition as one undoable edit, kept by the entrance and speed, and None takes it out (#3511)', async () => {
    const session = await ProjectSession.create(dir, createStarterState('business', 'Test Studio', false));
    const start = session.historyInfo().entries.length;
    await show(session.state);
    const steps = [
      // The first keeps the theme's default entrance and speed (#3510), now as the site's own style.
      [
        transition,
        'cross-fade',
        { entrance: 'lift', speed: 'standard', pageTransition: 'cross-fade' },
        'Change page transition',
        { entrance: 'lift', speed: 'standard', pageTransition: 'cross-fade' }
      ],
      [
        entrance,
        'fade',
        { entrance: 'fade', speed: 'standard', pageTransition: 'cross-fade' },
        'Change entrance style',
        { entrance: 'fade', speed: 'standard', pageTransition: 'cross-fade' }
      ],
      [
        speed,
        'brisk',
        { entrance: 'fade', speed: 'brisk', pageTransition: 'cross-fade' },
        'Change motion speed',
        { entrance: 'fade', speed: 'brisk', pageTransition: 'cross-fade' }
      ],
      // None is no transition at all: the style keeps only its entrance and speed.
      [
        transition,
        'none',
        { entrance: 'fade', speed: 'brisk', pageTransition: 'none' },
        'Change page transition',
        { entrance: 'fade', speed: 'brisk' }
      ]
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
    expect(await source().getAttribute('data-motion-source')).toBe('site');
    expect((await session.undo()).ok).toBe(true);
    await show(session.state, session.revision);
    await expect.poll(() => transition().inputValue()).toBe('cross-fade');
    expect(session.state.tokens.motion).toEqual({ entrance: 'fade', speed: 'brisk', pageTransition: 'cross-fade' });
  });

  it('keeps the theme’s own speed when only the entrance changes, and the theme’s entrance when only the speed does (#3510)', async () => {
    await show(onTheme('calm'));
    await expect.poll(() => entrance().inputValue()).toBe('fade');
    expect(await speed().inputValue()).toBe('leisurely');
    expect(await source().innerText()).toContain('Calm’s default motion.');
    expect((await choose(entrance(), 'lift'))[0].operations).toEqual([
      { type: 'token.setMotion', motion: { entrance: 'lift', speed: 'leisurely' } }
    ]);
    // Answered without the edit landing (refused elsewhere), so the next choice starts from the theme's again.
    await answer(onTheme('calm'), 1);
    expect((await choose(speed(), 'brisk'))[0].operations).toEqual([
      { type: 'token.setMotion', motion: { entrance: 'fade', speed: 'brisk' } }
    ]);
  });

  it('offers to remove a style of the site’s own on a theme that declares none (#3510)', async () => {
    await show(onTheme('still', { entrance: 'fade', speed: 'brisk' }));
    await expect.poll(() => entrance().inputValue()).toBe('fade');
    expect(await source().getAttribute('data-motion-source')).toBe('site');
    expect(await source().innerText()).toContain('Set for this site; Still has no motion of its own.');
    await page.evaluate('window.calls.length = 0');
    await page.getByRole('button', { name: "Set Motion back to the theme's motion, none" }).click();
    await expect.poll(() => page.evaluate('window.calls.length')).toBe(1);
    expect((await page.evaluate<Call>('window.calls[0]'))[0].operations).toEqual([{ type: 'token.setMotion', motion: null }]);
  });

  it('lists the site’s own motion in Review, beside the styles Reset all puts back (#3510)', async () => {
    await show(onTheme('foundation', { entrance: 'none', speed: 'brisk' }));
    // Review is on Basics, with the theme.
    await showSection('tok-basics');
    const changes = page.locator('.ss-changes-toggle');
    await expect.poll(() => changes.textContent()).toMatch(/^Review 1 change from /);
    await changes.click();
    const row = page.locator('.ss-review li', { hasText: 'Motion' });
    expect(await row.innerText()).toContain('None, Brisk speed instead of the theme’s Lift, Standard speed');
    await page.evaluate('window.calls.length = 0');
    await page.getByRole('button', { name: 'Reset all to Foundation' }).click();
    await expect.poll(() => page.evaluate('window.calls.length')).toBe(1);
    expect((await page.evaluate<Call>('window.calls[0]'))[0].operations).toEqual([{ type: 'token.resetAll' }]);
  });

  it('keeps a choice made before the one before it is saved', async () => {
    const session = await ProjectSession.create(dir, createStarterState('business', 'Test Studio', false));
    await show(session.state);
    await entrance().selectOption('fade');
    await speed().selectOption('brisk');
    const sent = (i: number) => page.evaluate<Call>(`window.calls[${i}]`);
    await expect.poll(() => page.evaluate('window.calls.length')).toBe(1);
    const first = await sent(0);
    expect((await session.apply(first[0], first[1])).ok).toBe(true);
    await answer(session.state, session.revision);
    await expect.poll(() => page.evaluate('window.calls.length')).toBe(2);
    const second = await sent(1);
    expect(second[0].operations).toEqual([{ type: 'token.setMotion', motion: { entrance: 'fade', speed: 'brisk' } }]);
    expect((await session.apply(second[0], second[1])).ok).toBe(true);
    expect((await session.undo()).ok).toBe(true);
    expect(session.state.tokens.motion).toEqual({ entrance: 'fade', speed: 'standard' });
  });
});
