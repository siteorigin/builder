/**
 * Site styles → Colors shows and edits the palette the canvas previews (#2286). Its "Showing and editing" choice was
 * the panel's own: after the toolbar's Preview colors (or the site's Light/Dark switch) moved the canvas to the other
 * palette, the panel still said, showed and edited the first one, and choosing it again did nothing, because it was
 * already the one chosen, so the canvas stayed in the other palette. The real panel and store, in a real browser.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { getTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import type { EditBatch } from '@shared/ops';
import type { ProjectState } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://site-styles-palette.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SiteStyles } from ${renderer('panels/SiteStyles')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'window.__store = useStore;',
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', pageId: state.site.homePageId, previewScheme: window.__scheme, snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [], history: { canUndo: false, canRedo: false } } }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(SiteStyles)));"
].join('\n');

/** The preload bridge: every call answers nothing, whether its answer is awaited or used at once; the app is no development build. */
const BRIDGE = `
  const any = (called) => new Proxy(function () {}, {
    get: (_, key) => (key === 'info' ? () => Promise.resolve({ dev: false }) : key === 'then' ? (called ? (ok, fail) => Promise.resolve(undefined).then(ok, fail) : undefined) : typeof key === 'symbol' ? undefined : any(false)),
    apply: () => any(true)
  });
  window.builder = any(false);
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
        name: 'site-styles-palette',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : id.endsWith('.css') ? '\0empty' : null),
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('Site styles did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('Site styles shows the palette the canvas previews (#2286)', { timeout: 120_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page | null = null;
  let errors: string[] = [];
  // A site with light and dark colors, chosen by a switch in its header, its dark palette made from the light one.
  const dual = applyOperations(createStarterState('business', 'Test Studio', false), [
    { type: 'token.setColorScheme', mode: 'toggle' }
  ]).state;
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true, executablePath: chromium.executablePath() })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    page = null;
    expect(errors).toEqual([]);
  });

  /** The panel on a computer set to `device`, the canvas previewing `scheme`. */
  async function open(device: 'light' | 'dark', scheme: 'system' | 'light' | 'dark', project: ProjectState = dual): Promise<Page> {
    const context = await browser.newContext({ viewport: { width: 420, height: 900 }, colorScheme: device, reducedMotion: 'reduce' });
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(project)}; window.__scheme = ${json(scheme)}; window.__packs = ${json([getTheme(project.site.themeId)])};</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
    // The palettes are edited on the Colors tab.
    await showTab(page, 'tok-color');
    await editing(page).waitFor();
    return page;
  }
  /** Site styles shows one tab at a time: Colors for the palettes, Basics for Review. */
  const showTab = (p: Page, id: string) => p.locator(`#site-styles-tab-${id}`).click();
  const editing = (p: Page) => p.getByRole('radiogroup', { name: 'Showing and editing' });
  /** What the panel says it shows, which palette its color rows edit, and what the canvas previews. */
  const shown = async (p: Page) => ({
    checked: await editing(p).getByRole('radio', { checked: true }).innerText(),
    rows: await p.locator('.ss-group-scheme').first().innerText(),
    canvas: await p.evaluate<string>('window.__store.getState().previewScheme')
  });
  /** The page background's color as its row shows it. */
  const background = (p: Page) =>
    p.evaluate<string>(
      `(() => { const el = document.querySelector('[data-token-id="color.background"] .ss-hex'); return el.value ?? el.textContent; })()`
    );
  const preview = (p: Page, scheme: 'system' | 'light' | 'dark') =>
    p.evaluate(`window.__store.setState({ previewScheme: ${JSON.stringify(scheme)} })`);
  const choose = (p: Page, label: string) => editing(p).getByRole('radio', { name: label }).click();

  it('follows a palette chosen elsewhere, and a choice made in it again reaches the canvas', async () => {
    const p = await open('light', 'light');
    expect(await shown(p)).toEqual({ checked: 'Light colors', rows: 'Light colors', canvas: 'light' });
    const light = await background(p);
    await choose(p, 'Dark colors');
    await expect.poll(() => shown(p)).toEqual({ checked: 'Dark colors', rows: 'Dark colors', canvas: 'dark' });
    // The rows show the dark palette's own colors, not only its name.
    const dark = await background(p);
    expect(dark).not.toBe(light);
    // The toolbar's Preview colors, or the site's own switch in the preview, moves the canvas to light.
    await preview(p, 'light');
    await expect.poll(() => shown(p)).toEqual({ checked: 'Light colors', rows: 'Light colors', canvas: 'light' });
    expect(await background(p)).toBe(light);
    // Dark colors again: before, it was still the one checked, so the press did nothing and the canvas stayed light.
    await choose(p, 'Dark colors');
    await expect.poll(() => shown(p)).toEqual({ checked: 'Dark colors', rows: 'Dark colors', canvas: 'dark' });
    expect(await background(p)).toBe(dark);
  });

  /** Press Review, then Reset all, and answer with the batch the panel sent to be applied. */
  async function resetAll(p: Page): Promise<EditBatch> {
    await p.evaluate(
      `window.__sent = []; window.builder = { project: { apply: (batch) => { window.__sent.push(batch); return new Promise(() => {}); } } };`
    );
    await showTab(p, 'tok-basics');
    await p.getByRole('button', { name: /^Review \d+ changes? from / }).click();
    await p.getByRole('button', { name: 'Reset all to Foundation' }).click();
    await expect.poll(() => p.evaluate<number>('window.__sent.length')).toBe(1);
    return p.evaluate<EditBatch>('window.__sent[0]');
  }

  it('remakes the dark colors when every style is reset (#2201)', async () => {
    // A light and a dark color of the owner's, the dark palette made from the changed light one.
    const edited = applyOperations(createStarterState('business', 'Test Studio', false), [
      { type: 'token.set', tokenId: 'color.brand', value: '#0a7d32' },
      { type: 'token.setColorScheme', mode: 'toggle' },
      { type: 'token.set', tokenId: 'color.accent', value: '#ff5a5f', scheme: 'dark' }
    ]).state;
    const p = await open('light', 'light', edited);
    await showTab(p, 'tok-basics');
    await p.getByRole('button', { name: /^Review \d+ changes? from / }).click();
    // The note is the button's description, so it is read with it.
    const note = 'Also remakes the dark colors, including ones you changed. You can undo this.';
    await expect.poll(() => p.getByRole('button', { name: 'Reset all to Foundation', description: note }).count()).toBe(1);
    await p.getByRole('button', { name: /^Review \d+ changes? from / }).click();
    const batch = await resetAll(p);
    // One step, refused if the project moved on from the revision Review listed.
    expect(batch.operations).toEqual([{ type: 'token.resetAll' }]);
    expect(batch.expectedRevision).toBe(1);
    const back = applyOperations(edited, batch.operations).state;
    const fresh = applyOperations(createStarterState('business', 'Test Studio', false), [
      { type: 'token.setColorScheme', mode: 'toggle' }
    ]).state;
    expect(back.tokens.overrides).toEqual({});
    expect(back.tokens.darkOverrides).toEqual(fresh.tokens.darkOverrides);
  });

  it('opens on the palette the canvas already previews', async () => {
    // Dark chosen in the toolbar before Site styles was opened.
    expect(await shown(await open('light', 'dark'))).toEqual({ checked: 'Dark colors', rows: 'Dark colors', canvas: 'dark' });
  });

  it('shows this computer’s palette while the canvas follows it, and keeps up as it changes', async () => {
    const p = await open('dark', 'system');
    expect(await shown(p)).toEqual({ checked: 'Dark colors', rows: 'Dark colors', canvas: 'system' });
    await p.emulateMedia({ colorScheme: 'light' });
    await expect.poll(() => shown(p)).toEqual({ checked: 'Light colors', rows: 'Light colors', canvas: 'system' });
    // Choosing the other palette previews it, whatever this computer's setting.
    await choose(p, 'Dark colors');
    await expect.poll(() => shown(p)).toEqual({ checked: 'Dark colors', rows: 'Dark colors', canvas: 'dark' });
  });
});
