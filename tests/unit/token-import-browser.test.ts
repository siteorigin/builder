/**
 * Importing a Figma variables export from Site styles (#5375): the real dialog and project worker in a real browser,
 * the file chooser answered by the test. The author picks a collection, its mode and a mode for the dark palette; the
 * review is worked out for that pick, Apply waits for it, and what is applied is what was reviewed.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { PresetStyles } from '@shared/style-preset';
import { dtcgThemeTokens, readDtcgTokens, withTokenOrigins } from '@shared/dtcg';
import { getTheme, listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { bundledWorkers, workerUrlBase } from './helpers/bundled-workers';
import { DARK, EXTENSION, FILE, LIGHT, PRIMITIVES, THEME } from './helpers/figma-variables';
// The dialog reaches the page through the bundle alone: imported here too, so a change to it runs this file.
import '../../src/renderer/src/panels/TokenImport.tsx?raw';
import '../../src/renderer/src/panels/TokenImportMatches.tsx?raw';
import '../../src/shared/figma-variables.ts?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://token-import.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  `import ${src('renderer/src/styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { TokenImport } from ${src('renderer/src/panels/TokenImport')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  'window.__store = useStore;',
  `import { projectWorker } from ${src('renderer/src/lib/project-worker')};`,
  'window.__worker = projectWorker;',
  `import { registerPacks } from ${src('catalogue/index')};`,
  'registerPacks(window.__packs);',
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } }));",
  'window.said = [];',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(TokenImport, { state, say: (t) => window.said.push(t), disabled: false })));"
].join('\n');

/** The preload bridge: the chooser answers with `window.__file`, an edit is kept unanswered, and every other call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on' || path.endsWith('.on') || /\\.on[A-Z]/.test(path)) return () => {};
      if (path === 'dialogs.chooseTokenFile') return Promise.resolve(window.__files?.shift() ?? window.__file);
      if (path === 'project.apply') return window.calls.push(args), new Promise(() => {});
      if (path === 'app.info') return Promise.resolve({ dev: false });
      return Promise.resolve(undefined);
    }
  });
  window.calls = [];
  window.builder = any('');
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
        name: 'token-import',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the dialog did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles, workers: bundledWorkers(files) };
}

/** A call to `project.apply`, as the page made it: one `token.applyPreset` of the reviewed styles. */
type Call = [
  { operations: { type: string; styles: PresetStyles; update?: Record<string, string> }[]; expectedRevision?: number },
  { label: string }
];

describe.skipIf(!browserInstalled)('Importing Figma variables from Site styles (#5375)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string; workers: Record<string, string> };
  let page: Page;
  let errors: string[];
  /** The project worker's script held back until the test lets it go, while set. */
  let workerHeld: Promise<void> | null = null;
  const project = JSON.stringify(createStarterState('business', 'Test Studio', false)).replace(/</g, '\\u003c');
  const packs = JSON.stringify(listThemes()).replace(/</g, '\\u003c');
  /** A file as the chooser answers with one: its name, text and size on disk. */
  const chosen = (name: string, text: string, bytes = Buffer.byteLength(text)) => ({ ok: true, name, text, bytes });
  const file = JSON.stringify(chosen('variables.json', JSON.stringify(FILE))).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    const context = await browser.newContext({ viewport: { width: 1200, height: 900 }, reducedMotion: 'reduce' });
    context.setDefaultTimeout(15_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (Object.hasOwn(built.workers, path))
        return Promise.resolve(workerHeld).then(() =>
          route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.workers[path] })
        );
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project}; window.__packs = ${packs}; window.__file = ${file};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
  });

  const dialog = () => page.getByTestId('token-import');
  const collection = () => page.getByRole('combobox', { name: 'Collection', exact: true });
  const mode = () => page.getByRole('combobox', { name: 'Main palette', exact: true });
  const dark = () => page.getByRole('combobox', { name: 'Dark palette', exact: true });
  const apply = () => page.locator('[data-token-import-apply]');
  const open = async () => {
    await page.locator('[data-token-import-open]').click();
    await dialog().waitFor();
  };

  it('picks a collection, its mode and a dark palette, and applies the styles reviewed for that pick', async () => {
    await open();
    // The first of the file's own collections, in its default mode; a library's is said, not offered.
    expect(await collection().inputValue()).toBe(PRIMITIVES);
    expect(await dark().inputValue()).toBe('');
    expect(
      await page.evaluate<string[]>(
        "[...document.querySelectorAll('[data-token-import-excluded]')].map((e) => e.getAttribute('data-token-import-excluded'))"
      )
    ).toEqual(['Library colors']);
    expect(
      await page.evaluate<string[]>("[...document.querySelectorAll('[data-token-import-collection] option')].map((o) => o.value)")
    ).toEqual([PRIMITIVES, THEME, 'VariableCollectionId:3:0', EXTENSION]);
    await page.locator('[data-preset-change="light:space.md"]').waitFor();

    await collection().selectOption(THEME);
    expect(await mode().inputValue()).toBe(LIGHT);
    // The dark palette can't be the mode already picked.
    expect(
      await page.evaluate<string[]>("[...document.querySelectorAll('[data-token-import-dark-mode] option')].map((o) => o.value)")
    ).toEqual(['', DARK]);
    await dark().selectOption(DARK);
    await page.locator('[data-preset-change="dark:color.brand"]').waitFor();
    expect(await page.locator('[data-preset-change="light:color.brand"]').innerText()).toContain('#0066cc');
    expect(await page.locator('[data-preset-change="dark:color.brand"]').innerText()).toContain('#6699ff');
    // The review opens on what the import comes to, the new palette included, and the color with no dark value.
    expect(await page.locator('[data-preset-headline]').innerText()).toContain('the site gains a dark palette that follows the device');
    expect(await page.locator('[data-preset-missing-dark]').innerText()).toContain('No dark uses its main color in the dark palette.');
    // Each color once, its dark value beside its main one, the gap marked in its row.
    expect(await page.locator('[data-preset-color="color.custom-no-dark"]').innerText()).toContain('No dark value');
    // What it left out, by the variable's name, the library variable the export lacks said plainly; counted so the
    // file line and the fold add up (11 brought in, 9 left out, of 20), the missing dark value said apart.
    expect(await page.locator('[data-left-out="color/library-ink"]').textContent()).toContain(
      'It follows a variable from a Figma library that this export doesn’t include'
    );
    expect(await page.locator('[data-left-out="color/no-dark (Dark)"]').textContent()).toContain('It has no value in the Dark mode.');
    expect(await page.getByTestId('token-import-review-left-out').locator('summary').innerText()).toMatch(
      /Left out\s*9\s*plus 1 color without a dark value/
    );
    expect(await page.locator('[data-token-import-summary]').textContent()).toBe('variables.json, 20 variables read, 11 brought in');

    await apply().click();
    await expect.poll(() => page.evaluate('window.calls.length')).toBe(1);
    const [{ operations, expectedRevision }, { label }] = await page.evaluate<Call>('window.calls[0]');
    expect(label).toBe('Import Figma variables from variables.json');
    expect(expectedRevision).toBe(1);
    expect(operations).toHaveLength(1);
    const op = operations[0];
    expect(op.type).toBe('token.applyPreset');
    expect(op.styles.overrides['color.brand']).toBe('#0066cc');
    expect(op.styles.colorSchemeMode).toBe('system');
    expect(op.styles.darkOverrides?.['color.brand']).toBe('#6699ff');
    expect(errors).toEqual([]);
  });

  it('keeps Apply off after a new pick until the review of that pick arrives', async () => {
    await open();
    await collection().selectOption(THEME);
    await page.locator('[data-preset-change="light:color.brand"]').waitFor();
    expect(await apply().isEnabled()).toBe(true);

    // A project worker slow to start again: the Dark mode's review can't come yet.
    let release = () => undefined as void;
    workerHeld = new Promise<void>((r) => (release = r));
    try {
      await page.evaluate('window.__worker.stop()');
      await mode().selectOption(DARK);
      expect(await apply().isDisabled()).toBe(true);
      await page.evaluate('new Promise((r) => setTimeout(r, 300))');
      expect(await apply().isDisabled()).toBe(true);
      expect(await page.evaluate('window.calls.length')).toBe(0);
    } finally {
      release();
      workerHeld = null;
    }
    await expect.poll(() => page.locator('[data-preset-change="light:color.brand"]').innerText()).toContain('#6699ff');
    expect(await apply().isEnabled()).toBe(true);
    await apply().click();
    await expect.poll(() => page.evaluate('window.calls.length')).toBe(1);
    const [{ operations }] = await page.evaluate<Call>('window.calls[0]');
    expect(operations[0].styles.overrides['color.brand']).toBe('#6699ff');
    expect(errors).toEqual([]);
  });

  it('keeps Apply off after only the dark palette changes, until its review arrives, and keeps a site’s Light/Dark switch', async () => {
    await open();
    await collection().selectOption(THEME);
    await page.locator('[data-preset-change="light:color.brand"]').waitFor();
    // The site gets a Light/Dark switch while the dialog is open.
    const toggle = applyOperations(createStarterState('business', 'Test Studio', false), [
      { type: 'token.setColorScheme', mode: 'toggle' }
    ]).state;
    await page.evaluate(
      `window.__store.setState({ snapshot: { ...window.__store.getState().snapshot, state: ${JSON.stringify(toggle).replace(/</g, '\\u003c')}, revision: 2 } })`
    );
    await expect.poll(() => apply().isEnabled()).toBe(true);

    let release = () => undefined as void;
    workerHeld = new Promise<void>((r) => (release = r));
    try {
      await page.evaluate('window.__worker.stop()');
      await dark().selectOption(DARK);
      expect(await apply().isDisabled()).toBe(true);
      await page.evaluate('new Promise((r) => setTimeout(r, 300))');
      expect(await apply().isDisabled()).toBe(true);
      expect(await page.locator('[data-preset-change="dark:color.brand"]').count()).toBe(0);
    } finally {
      release();
      workerHeld = null;
    }
    await page.locator('[data-preset-change="dark:color.brand"]').waitFor();
    await apply().click();
    await expect.poll(() => page.evaluate('window.calls.length')).toBe(1);
    const [{ operations, expectedRevision }] = await page.evaluate<Call>('window.calls[0]');
    expect(expectedRevision).toBe(2);
    expect(operations[0].styles.darkOverrides?.['color.brand']).toBe('#6699ff');
    expect(operations[0].styles.colorSchemeMode).toBe('toggle');
    expect(errors).toEqual([]);
  });

  it('lets a DTCG file’s dark file go when a Figma export is chosen, and refuses an export or a file too large as a dark file', async () => {
    const dtcg = JSON.stringify({ color: { $type: 'color', brand: { $value: '#123456' } } });
    const darkFile = JSON.stringify({ color: { $type: 'color', brand: { $value: '#abcdef' } } });
    await page.evaluate(`window.__files = ${JSON.stringify([chosen('tokens.json', dtcg), chosen('dark.json', darkFile)])}`);
    await open();
    await page.locator('[data-token-import-dark]').click();
    await page.locator('[data-preset-change="dark:color.brand"]').waitFor();
    // A Figma export: its dark palette is one of its modes, and the DTCG dark file goes.
    await page.locator('[data-token-import-choose]').click();
    await collection().waitFor();
    // A DTCG file again: no dark file comes back with it.
    await page.evaluate(`window.__files = ${JSON.stringify([chosen('tokens.json', dtcg)])}`);
    await page.locator('[data-token-import-choose]').click();
    await page.locator('[data-preset-change="light:color.brand"]').waitFor();
    expect(await page.locator('[data-token-import-dark-remove]').count()).toBe(0);
    expect(await page.locator('[data-preset-change="dark:color.brand"]').count()).toBe(0);
    // A Figma export offered as the dark file is refused, and says how to take its dark mode.
    await page.locator('[data-token-import-dark]').click();
    await expect
      .poll(() => page.evaluate<string[]>('window.__store.getState().toasts.map((t) => t.text)'))
      .toEqual(['variables.json is a Figma variables export: import it on its own, and pick its dark mode there.']);
    expect(await page.locator('[data-token-import-dark-remove]').count()).toBe(0);
    // A dark file larger on disk than a DTCG file may be is refused too.
    await page.evaluate(`window.__files = ${JSON.stringify([chosen('dark.json', darkFile, 1_000_001)])}`);
    await page.locator('[data-token-import-dark]').click();
    await expect
      .poll(() => page.evaluate<string[]>('window.__store.getState().toasts.map((t) => t.text)'))
      .toContain('dark.json is larger than 1 MB, more than a design tokens file holds.');
    expect(await page.locator('[data-token-import-dark-remove]').count()).toBe(0);
    expect(errors).toEqual([]);
  });

  it('asks about a token an earlier file brought, and updates the style here when chosen, in the one change (#5915)', async () => {
    const file = (action: string, inset: string) =>
      JSON.stringify({
        color: { $type: 'color', action: { $value: action } },
        spacing: { $type: 'dimension', inset: { $value: inset } }
      });
    const [ACTION, INSET] = ['color.custom-action', 'space.custom-inset'];
    // The site as the first file left it, its home page's first section drawn on Action.
    const start = createStarterState('business', 'Test Studio', false);
    const first = readDtcgTokens(file('#cb3454', '2.25rem'), dtcgThemeTokens(getTheme(start.site.themeId).tokens, {}));
    if ('error' in first) throw new Error(first.error);
    const home = Object.values(start.pages)[0];
    const delivered = applyOperations(start, [
      { type: 'token.applyPreset', styles: withTokenOrigins(first, { kind: 'dtcg', file: 'brand-v1.json' }) },
      {
        type: 'node.setStyle',
        owner: { kind: 'page', id: home.id },
        nodeId: home.rootIds[0],
        property: 'background',
        value: { token: ACTION }
      } as EditOperation
    ]).state;
    const show = (state: unknown, revision: number) =>
      page.evaluate(
        `window.__store.setState({ snapshot: { ...window.__store.getState().snapshot, state: ${JSON.stringify(state).replace(/</g, '\\u003c')}, revision: ${revision} } })`
      );
    await show(delivered, 2);
    await page.evaluate(
      `window.__files = ${JSON.stringify([chosen('brand-v2.json', file('#952d07', '3rem')), chosen('brand-v3.json', file('#0044cc', '3rem'))])}`
    );
    await open();
    const match = (id: string) => page.locator(`[data-token-match="${id}"]`);
    const radio = (id: string, name: RegExp) => match(id).getByRole('radio', { name });
    // The safe choice is the one made: a separate style, the one here left as it is.
    await match(ACTION).waitFor();
    expect(await radio(ACTION, /separate style/).isChecked()).toBe(true);
    expect(await page.locator('[data-preset-added="color.custom-action-2"]').count()).toBe(1);
    const update = match(ACTION).locator('.ps-match-option').nth(1);
    await expect.poll(() => update.innerText()).toContain(`Used in ${home.title}.`);
    const said = await update.innerText();
    for (const part of ['Update “Action”', '#cb3454', '#952d07', 'brand-v1.json']) expect(said).toContain(part);
    expect(await match(ACTION).locator('legend').innerText()).toContain('color.action');
    await expect.poll(() => match(INSET).innerText()).toContain('Not used anywhere yet.');

    // A slow project worker: the review stays with the choice just made in focus, and can't be applied until its answer.
    let release = () => undefined as void;
    workerHeld = new Promise<void>((r) => (release = r));
    try {
      await page.evaluate('window.__worker.stop()');
      await radio(ACTION, /Update “Action”/).check();
      expect(await apply().isDisabled()).toBe(true);
      await page.evaluate('new Promise((r) => setTimeout(r, 300))');
      expect(await apply().isDisabled()).toBe(true);
      expect(await radio(ACTION, /Update “Action”/).isChecked()).toBe(true);
      expect(await page.evaluate("document.activeElement.getAttribute('data-token-match-update')")).toBe(ACTION);
    } finally {
      release();
      workerHeld = null;
    }
    await page.locator(`[data-preset-change="light:${ACTION}"]`).waitFor();
    expect(await page.locator('[data-preset-added="color.custom-action-2"]').count()).toBe(0);
    // The rest at once, and back; then the choice for the color alone.
    const all = page.locator('[data-token-matches-all]');
    await all.click();
    await page.locator(`[data-preset-change="light:${INSET}"]`).waitFor();
    expect(await page.locator('[data-preset-headline]').innerText()).toBe('1 color and 1 size change.');
    await expect.poll(() => all.innerText()).toBe('Update none');
    await all.click();
    await page.locator('[data-preset-added="space.custom-inset-2"]').waitFor();
    await radio(ACTION, /Update “Action”/).check();
    await page.locator(`[data-preset-change="light:${ACTION}"]`).waitFor();
    // Changed in the project meanwhile, the choice is reviewed again against it, and kept.
    const edited = applyOperations(delivered, [{ type: 'token.set', tokenId: ACTION, value: '#123456' }]).state;
    await show(edited, 3);
    await expect.poll(() => page.locator(`[data-preset-change="light:${ACTION}"]`).innerText()).toContain('#123456');
    await expect.poll(() => apply().isEnabled()).toBe(true);
    await apply().click();
    await expect.poll(() => page.evaluate('window.calls.length')).toBe(1);
    const [{ operations, expectedRevision }] = await page.evaluate<Call>('window.calls[0]');
    expect(expectedRevision).toBe(3);
    expect(operations).toHaveLength(1);
    expect(operations[0].update).toEqual({ [ACTION]: ACTION });
    const applied = applyOperations(edited, operations as EditOperation[]).state;
    expect(applied.tokens.custom.map((t) => [t.label, t.value, t.origin?.file])).toEqual([
      ['Action', '#952d07', 'brand-v2.json'],
      ['Inset', '2.25rem', 'brand-v1.json'],
      ['Inset 2', '3rem', 'brand-v2.json']
    ]);
    expect(errors).toEqual([]);
  });

  it('starts a newly chosen file with no update chosen', async () => {
    const file = (action: string) => JSON.stringify({ color: { $type: 'color', action: { $value: action } } });
    const ACTION = 'color.custom-action';
    const start = createStarterState('business', 'Test Studio', false);
    const first = readDtcgTokens(file('#cb3454'), dtcgThemeTokens(getTheme(start.site.themeId).tokens, {}));
    if ('error' in first) throw new Error(first.error);
    const delivered = applyOperations(start, [
      { type: 'token.applyPreset', styles: withTokenOrigins(first, { kind: 'dtcg', file: 'brand-v1.json' }) }
    ]).state;
    await page.evaluate(
      `window.__store.setState({ snapshot: { ...window.__store.getState().snapshot, state: ${JSON.stringify(delivered).replace(/</g, '\\u003c')}, revision: 2 } })`
    );
    await page.evaluate(
      `window.__files = ${JSON.stringify([chosen('v2.json', file('#952d07')), chosen('dark.json', file('#ffccdd')), chosen('v3.json', file('#0044cc'))])}`
    );
    await open();
    const update = page.locator(`[data-token-match-update="${ACTION}"]`);
    await update.check();
    await page.locator(`[data-preset-change="light:${ACTION}"]`).waitFor();
    // A dark file beside it keeps the choice: it is the same file's.
    await page.locator('[data-token-import-dark]').click();
    await page.locator(`[data-preset-change="dark:${ACTION}"]`).waitFor();
    expect(await update.isChecked()).toBe(true);
    await page.locator('[data-token-import-choose]').click();
    await page.locator('[data-preset-added="color.custom-action-2"]').waitFor();
    expect(await update.isChecked()).toBe(false);
    expect(errors).toEqual([]);
  });

  it('starts afresh when a file is chosen again', async () => {
    await open();
    await collection().selectOption(THEME);
    await dark().selectOption(DARK);
    await page.locator('[data-preset-change="dark:color.brand"]').waitFor();
    await page.locator('[data-token-import-choose]').click();
    await expect.poll(() => collection().inputValue()).toBe(PRIMITIVES);
    expect(await dark().inputValue()).toBe('');
    await page.locator('[data-preset-change="light:space.md"]').waitFor();
    expect(errors).toEqual([]);
  });
});
