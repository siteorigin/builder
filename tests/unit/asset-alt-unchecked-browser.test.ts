/**
 * Suggested alt text AI wrote and no one has checked, in Assets (#4263). The real panel and store run in a real browser:
 * the image's details say so beside the words, with Confirm, which sends the author's check alone; the grid can show
 * just those images, and goes back to all of them once none is left.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, ProjectState } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://asset-alt-unchecked.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const GUESS = 'Hannah Wells at the studio door';

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { AssetsPanel } from ${src('renderer/src/panels/AssetsPanel')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { showAsset } from ${src('renderer/src/lib/place')};`,
  "const snapshot = (state, revision) => ({ workspaceKey: 'w', dir: '/project', state, revision, history: { canUndo: false, canRedo: false, entries: [] }, diagnostics: [], recoveryNotes: [], aiBusy: false, assetUsage: {}, missingAssets: [], conflicts: [], localState: {}, recentExports: [], runtime: { state: 'stopped' } });",
  'window.so = {',
  '  mount: (state) => {',
  "    flushSync(() => useStore.setState({ screen: 'editor', snapshot: snapshot(state, 1), pageId: state.site.homePageId, leftTab: 'assets' }));",
  "    const root = createRoot(document.getElementById('root'));",
  '    flushSync(() => root.render(h(AssetsPanel, { narrow: false })));',
  '  },',
  // A new snapshot, as one arrives over IPC.
  '  receive: (state, revision) => flushSync(() => useStore.setState({ snapshot: snapshot(state, revision) })),',
  "  show: (id) => flushSync(() => showAsset('w', id)),",
  '};'
].join('\n');

/** Every call to main answers nothing, but an edit, which is recorded in `window.applied` and answered as applied. */
const BRIDGE = `
  window.applied = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'project.apply') {
        window.applied.push(args[0].operations);
        return Promise.resolve({ ok: true, revision: 2, results: [] });
      }
      return path === 'on' ? () => {} : Promise.resolve(undefined);
    }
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
        name: 'asset-alt-unchecked',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The assets panel did not bundle');
  return chunk.code;
}

const image = (id: string, name: string, extra: Partial<AssetRecord> = {}): AssetRecord => ({
  id,
  name,
  file: `static/assets/${id}-1a2b3c4d.jpg`,
  mime: 'image/jpeg',
  bytes: 2000,
  width: 1600,
  height: 900,
  hash: id,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...extra
});

/** A blank site with three pictures: AI described the door, the author the sign, and nothing the shelf. */
function studio(): ProjectState {
  return applyOperations(createStarterState('blank', 'Studio', false), [
    { type: 'asset.add', asset: image('a_door', 'Door', { altSuggestion: GUESS, altSuggestionUnchecked: true }) },
    { type: 'asset.add', asset: image('a_sign', 'Sign', { altSuggestion: 'The studio’s painted sign' }) },
    { type: 'asset.add', asset: image('a_shelf', 'Shelf') }
  ]).state;
}

describe.skipIf(!browserInstalled)('AI-written alt text to check, in Assets (#4263)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><aside class="side-panel" style="width: 320px; height: 700px; display: flex; flex-direction: column"><div id="root" style="display: contents"></div></aside><script>${BRIDGE}</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const mount = (s: ProjectState) =>
    page.evaluate((x) => (globalThis as unknown as { so: { mount(s: unknown): void } }).so.mount(x), s as unknown);
  const receive = (s: ProjectState, revision: number) =>
    page.evaluate(([x, r]) => (globalThis as unknown as { so: { receive(s: unknown, r: unknown): void } }).so.receive(x, r), [
      s,
      revision
    ] as unknown[]);
  const applied = () => page.evaluate<EditOperation[][]>('window.applied');
  const tiles = () => page.locator('[data-asset]').evaluateAll((els) => els.map((e) => e.getAttribute('data-asset')));
  const confirm: EditOperation = { type: 'asset.update', assetId: 'a_door', altSuggestionUnchecked: false };

  it('says the words are AI’s and unchecked beside them, and Confirm sends the check alone, keeping the focus on them', async () => {
    const state = studio();
    await mount(state);
    await page.evaluate('so.show("a_door")');
    const note = page.getByTestId('asset-alt-unchecked');
    await note.waitFor();
    expect(await note.locator('span').first().textContent()).toBe(
      'Written by AI, not checked yet. New places start with it and sharing cards show it as it is. Change it, or confirm it if it’s right.'
    );
    const field = page.getByLabel('Suggested alt text');
    expect(await field.inputValue()).toBe(GUESS);
    // The field names the note for whoever hears it rather than sees it.
    expect(await field.getAttribute('aria-describedby')).toContain('asset-alt-unchecked-note');
    await note.getByRole('button', { name: 'Confirm' }).click();
    await expect.poll(applied).toEqual([[confirm]]);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('asset-alt-suggestion');
    // Checked, as main sends it back: the note goes, the words stay.
    await receive(applyOperations(state, [confirm]).state, 2);
    await expect.poll(() => note.count()).toBe(0);
    expect(await field.inputValue()).toBe(GUESS);
    expect(await field.getAttribute('aria-describedby')).not.toContain('asset-alt-unchecked-note');
    // Words the author wrote, or none, carry no note.
    await page.getByRole('button', { name: 'All images' }).click();
    for (const id of ['a_sign', 'a_shelf']) {
      await page.evaluate(`so.show(${JSON.stringify(id)})`);
      await page.getByLabel('Suggested alt text').waitFor();
      expect(await note.count()).toBe(0);
      await page.locator('.asset-back').click();
    }
  });

  it('shows just the images whose alt text is AI’s to check, and every image once none is left', async () => {
    const state = studio();
    await mount(state);
    const filter = page.getByRole('radiogroup', { name: 'Filter images' });
    await filter.waitFor();
    expect(await filter.getByRole('radio').allTextContents()).toEqual(['All 3', 'Unused 3', 'Unchecked 1']);
    await filter.getByRole('radio', { name: /Unchecked/ }).click();
    await expect.poll(tiles).toEqual(['a_door']);
    // Its details lead back to the same few.
    await page.evaluate('so.show("a_door")');
    await page.getByRole('button', { name: 'Unchecked images' }).waitFor();
    await page.getByTestId('asset-alt-unchecked').getByRole('button', { name: 'Confirm' }).click();
    await expect.poll(applied).toEqual([[confirm]]);
    await receive(applyOperations(state, [confirm]).state, 2);
    // None left to check: the filter goes, and Back leads to every image.
    await page.getByRole('button', { name: 'All images' }).click();
    await expect.poll(() => filter.getByRole('radio').allTextContents()).toEqual(['All 3', 'Unused 3']);
    await expect.poll(tiles).toEqual(expect.arrayContaining(['a_door', 'a_sign', 'a_shelf']));
  });
});
