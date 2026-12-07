/**
 * Write with AI on an image placement's description in the Inspector (#4268): the request names the placement's page
 * and the words near it; an empty description is written as one edit; text already there is kept until the author
 * chooses; progress can be cancelled; a decorative verdict and an unavailable describer are said beside the field; and
 * the control is left out for a decorative picture, a field that can't be changed, a field with no placement, and with
 * AI features off. The real editor runs in a real browser, with the describer answered from the test.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import type { DescribeImageRequest, DescribeImageResult } from '@shared/api';
import type { AssetRecord, ImageValue, ProjectState } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://alt-writer.test';
const DEV = 'http://preview.alt-writer.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const CSS = ['styles/tokens.css', 'styles/reset.css', 'styles/primitives.css', 'styles/layout.css', 'panels/Inspector.css']
  .map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
  .join('\n');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
const THEME = JSON.stringify(findTheme(createStarterState('blank', 'Alt', false).site.themeId)).replace(/</g, '\\u003c');
const PLACE = { pageId: 'about', context: { nearbyText: 'Meet the people who bake your bread.' } };

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  `import { registerPacks } from ${src('catalogue/index')};`,
  'registerPacks([window.__theme]);',
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { ImageEditor } from ${src('renderer/src/panels/PropEditors')};`,
  `import { ImagePlaceContext } from ${src('renderer/src/components/AltWriter')};`,
  `import { LockedFields } from ${src('renderer/src/components/ui')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  'window.useStore = useStore;',
  "const snapshot = (state) => ({ workspaceKey: 'w', dir: '/project', state, revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, diagnostics: [], recoveryNotes: [], aiBusy: false, assetUsage: {}, missingAssets: [], conflicts: [], localState: {}, recentExports: [], runtime: { state: 'ready', url: " +
    JSON.stringify(DEV) +
    ' } });',
  'window.writes = [];',
  'window.edits = [];',
  // The editor draws the project as the store has it, as the Inspector does.
  'function Host({ start, placed }) {',
  '  const state = useStore((s) => s.snapshot.state);',
  '  const [value, setValue] = useState(start);',
  '  const [locked, setLocked] = useState(false);',
  '  window.value = () => value;',
  '  window.replace = setValue;',
  '  window.lock = setLocked;',
  '  const editor = h(LockedFields, { value: locked }, h(ImageEditor, { value, state, onChange: (v, edit) => { window.writes.push(v); window.edits.push(edit ?? null); if (!window.slow) return setValue(v); setValue((was) => ({ ...was })); setTimeout(() => setValue(v), 300); } }));',
  '  const [inherits, setInherits] = useState(false);',
  '  window.inherit = setInherits;',
  `  return placed ? h(ImagePlaceContext.Provider, { value: { request: () => (${JSON.stringify(PLACE)}), inheritsLibraryAlt: inherits } }, editor) : editor;`,
  '}',
  'window.image = (state, start, placed) => {',
  "  flushSync(() => useStore.setState({ screen: 'editor', snapshot: snapshot(state), runtime: { state: 'ready', url: " +
    JSON.stringify(DEV) +
    ' } }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(Host, { start, placed })));",
  '};'
].join('\n');

/** The app's bridge, every call answered with nothing, except the describer's, which the test answers. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => (path === 'on' ? () => {} : Promise.resolve(undefined))
  });
  window.described = { requests: [], cancels: [], answer: null };
  const ai = new Proxy({
    describeImage: (request) => new Promise((resolve) => {
      window.described.requests.push(request);
      window.described.answer = resolve;
    }),
    // No model named: these cases are about the field, not the notice, which asset-alt-writer-browser covers.
    describerChoice: () => Promise.resolve({ ok: false, unavailable: 'no-vision-model', message: 'No model.' }),
    cancelDescribeImage: (id) => {
      window.described.cancels.push(id);
      window.described.answer?.({ ok: false, reason: 'cancelled', message: 'Canceled' });
      return Promise.resolve(true);
    }
  }, { get: (t, key) => (key in t ? t[key] : any('ai.' + String(key))) });
  const root = any('');
  window.builder = new Proxy({}, { get: (_, key) => (key === 'ai' ? ai : root[key]) });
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
        name: 'alt-writer',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The image editor did not bundle');
  return chunk.code;
}

function project(): ProjectState {
  const state = createStarterState('business', 'Alt', false);
  for (const id of Object.keys(state.assets.assets)) delete state.assets.assets[id];
  const photo = (id: string) =>
    ({
      id,
      name: id,
      file: `static/assets/${id}.png`,
      mime: 'image/png',
      bytes: 2000,
      width: 96,
      height: 72,
      hash: id,
      kind: 'image',
      createdAt: new Date(Date.UTC(2026, 0, 1)).toISOString()
    }) as AssetRecord;
  state.assets.assets.team = photo('team');
  state.assets.assets.oven = photo('oven');
  return state;
}

describe.skipIf(!browserInstalled)('Write with AI on an image placement’s description (#4268)', { timeout: 30_000 }, () => {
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
    await page.route(`${DEV}/**`, (route) => route.fulfill({ contentType: 'image/png', body: PNG }));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>@layer tokens, reset, base, primitives, layout, components;\n${CSS}</style><body><aside class="dock" style="width: 340px; height: 760px; overflow: auto"><div id="dock-panel-inspect"><div id="root"></div></div></aside><script>${BRIDGE}window.__theme = ${THEME};</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const mount = (start: ImageValue, placed = true) =>
    page.evaluate(([s, v, p]) => (globalThis as unknown as { image(s: unknown, v: unknown, p: boolean): void }).image(s, v, p), [
      project() as unknown,
      start,
      placed
    ] as const);
  const writes = () => page.evaluate<ImageValue[]>('window.writes');
  const requests = () => page.evaluate<DescribeImageRequest[]>('window.described.requests');
  const answer = (r: DescribeImageResult) =>
    page.evaluate((r) => (globalThis as unknown as { described: { answer(r: unknown): void } }).described.answer(r), r);
  const description = () => page.getByRole('textbox', { name: 'Alt text' });
  const write = () => page.getByRole('button', { name: 'Write with AI: Alt text' });
  const by = { provider: 'openai', model: 'gpt-6-luna' } as const;
  const said = () => page.locator('[role="status"]').allTextContents();

  it('sends the placement’s page and nearby words, shows progress, and writes an empty description as one edit', async () => {
    await mount({ assetId: 'team', alt: '' });
    await write().click();
    await expect.poll(requests).toHaveLength(1);
    const [sent] = await requests();
    expect(sent).toMatchObject({ opening: 'w', assetId: 'team', ...PLACE });
    expect(sent.requestId).toEqual(expect.any(String));
    // While it works: said, cancellable, and not started twice.
    expect(await page.getByText('Describing the picture…').count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Cancel' }).count()).toBe(1);
    expect(await write().isDisabled()).toBe(true);
    await answer({ ok: true, description: { kind: 'alt', text: 'Five bakers in aprons outside the shop' }, by });
    await expect.poll(writes).toEqual([{ assetId: 'team', alt: 'Five bakers in aprons outside the shop' }]);
    // Its own undo step, never joined to what was typed in the field a moment before.
    // Refused if the project moved on meanwhile (a change of picture still on its way).
    expect(await page.evaluate('window.edits')).toEqual([{ operations: [], separate: true }]);
    expect(await description().inputValue()).toBe('Five bakers in aprons outside the shop');
    expect(await page.getByRole('button', { name: 'Cancel' }).count()).toBe(0);
    expect((await said()).join(' ')).toContain('Description written.');
  });

  it('keeps a description already there until the author chooses, and replaces it as one edit', async () => {
    await mount({ assetId: 'team', alt: 'Our team' });
    await write().click();
    await expect.poll(requests).toHaveLength(1);
    await answer({ ok: true, description: { kind: 'alt', text: 'Five bakers in aprons' }, by });
    const offer = page.getByRole('group', { name: 'Written with AI' });
    await expect.poll(() => offer.count()).toBe(1);
    // Both are in sight: the field's own, and the new one under it.
    expect(await description().inputValue()).toBe('Our team');
    expect(await offer.getByText('Five bakers in aprons').count()).toBe(1);
    expect(await writes()).toEqual([]);
    await offer.getByRole('button', { name: 'Keep current' }).click();
    expect(await offer.count()).toBe(0);
    expect(await writes()).toEqual([]);

    await write().click();
    await expect.poll(requests).toHaveLength(2);
    await answer({ ok: true, description: { kind: 'alt', text: 'Five bakers in aprons' }, by });
    await offer.getByRole('button', { name: 'Replace' }).click();
    await expect.poll(writes).toEqual([{ assetId: 'team', alt: 'Five bakers in aprons' }]);
    expect(await page.evaluate('window.edits')).toEqual([{ operations: [], separate: true }]);
  });

  it('counts the library’s suggestion an empty field publishes as text already there, where it does (an entry’s)', async () => {
    await mount({ assetId: 'team', alt: '' });
    await page.evaluate(() => {
      const g = globalThis as unknown as {
        useStore: { getState(): { snapshot: { state: ProjectState } }; setState(s: unknown): void };
        inherit(on: boolean): void;
      };
      const snap = g.useStore.getState().snapshot;
      snap.state.assets.assets.team.altSuggestion = 'The team';
      g.useStore.setState({ snapshot: { ...snap } });
      g.inherit(true);
    });
    await write().click();
    await expect.poll(requests).toHaveLength(1);
    await answer({ ok: true, description: { kind: 'alt', text: 'Five bakers in aprons' }, by });
    await expect.poll(() => page.getByRole('group', { name: 'Written with AI' }).count()).toBe(1);
    expect(await writes()).toEqual([]);
  });

  it('never writes a description onto the picture a change still on its way replaces', async () => {
    await mount({ assetId: 'team', alt: '' });
    await write().click();
    await expect.poll(requests).toHaveLength(1);
    // The project applies changes a while after they are made, as an edit comes back from the main process.
    await page.evaluate('window.slow = true');
    await page.getByRole('button', { name: 'Remove image' }).click();
    await answer({ ok: true, description: { kind: 'alt', text: 'Five bakers in aprons' }, by });
    await expect.poll(() => page.evaluate<ImageValue>('window.value()')).toMatchObject({ assetId: null });
    await page.waitForTimeout(400);
    expect((await writes()).map((w) => w.assetId)).toEqual([null]);
    // Changing the picture from the field dropped the request it made of the old one.
    expect(await page.evaluate<string[]>('window.described.cancels')).toHaveLength(1);
    expect(await page.evaluate<ImageValue>('window.value()')).toMatchObject({ assetId: null, alt: '' });
  });

  it('drops a description of a picture whose file changed under the same ID (cropped, or another file located)', async () => {
    await mount({ assetId: 'team', alt: '' });
    await write().click();
    await expect.poll(requests).toHaveLength(1);
    await page.evaluate(() => {
      const g = globalThis as unknown as { useStore: { getState(): { snapshot: { state: ProjectState } }; setState(s: unknown): void } };
      const snap = g.useStore.getState().snapshot;
      const assets = { ...snap.state.assets.assets, team: { ...snap.state.assets.assets.team, hash: 'cropped' } };
      g.useStore.setState({ snapshot: { ...snap, state: { ...snap.state, assets: { ...snap.state.assets, assets } } } });
    });
    await expect.poll(() => page.evaluate<string[]>('window.described.cancels')).toHaveLength(1);
    expect(await writes()).toEqual([]);
  });

  it('offers rather than writes when the author typed into the empty field meanwhile', async () => {
    await mount({ assetId: 'team', alt: '' });
    await write().click();
    await expect.poll(requests).toHaveLength(1);
    await description().fill('Bakers');
    await answer({ ok: true, description: { kind: 'alt', text: 'Five bakers in aprons' }, by });
    await expect.poll(() => page.getByRole('group', { name: 'Written with AI' }).count()).toBe(1);
    expect(await description().inputValue()).toBe('Bakers');
    expect((await writes()).filter((w) => w.alt === 'Five bakers in aprons')).toEqual([]);
  });

  it('cancels the request and writes nothing', async () => {
    await mount({ assetId: 'team', alt: '' });
    await write().click();
    await expect.poll(requests).toHaveLength(1);
    await page.getByRole('button', { name: 'Cancel' }).click();
    const [sent] = await requests();
    expect(await page.evaluate<string[]>('window.described.cancels')).toEqual([sent.requestId]);
    await expect.poll(() => write().isDisabled()).toBe(false);
    expect(await page.getByText('Describing the picture…').count()).toBe(0);
    expect(await writes()).toEqual([]);
  });

  it('drops a description of a picture the field no longer shows', async () => {
    await mount({ assetId: 'team', alt: '' });
    await write().click();
    await expect.poll(requests).toHaveLength(1);
    await page.evaluate("window.replace({ assetId: 'oven', alt: '' })");
    // The picture changed: the request is cancelled, and a late answer is never written.
    await expect.poll(() => page.evaluate<string[]>('window.described.cancels')).toHaveLength(1);
    await answer({ ok: true, description: { kind: 'alt', text: 'Five bakers in aprons' }, by });
    expect(await writes()).toEqual([]);
    expect(await description().inputValue()).toBe('');
  });

  it('says a picture looks decorative and changes nothing until the author marks it so', async () => {
    await mount({ assetId: 'team', alt: '' });
    await write().click();
    await expect.poll(requests).toHaveLength(1);
    await answer({ ok: true, description: { kind: 'decorative' }, by });
    await expect
      .poll(() => page.locator('[data-alt-ai="decorative"]').getByText('This picture looks decorative.', { exact: false }).count())
      .toBe(1);
    // Heard as well as shown.
    expect((await said()).join(' ')).toContain('This picture looks decorative.');
    expect(await writes()).toEqual([]);
    await page.getByRole('button', { name: 'Mark decorative' }).click();
    await expect.poll(writes).toEqual([{ assetId: 'team', alt: '', decorative: true }]);
    expect(await page.evaluate('window.edits')).toEqual([{ operations: [], separate: true }]);
    // A decorative picture offers no description to write.
    expect(await write().count()).toBe(0);
  });

  it('gives the describer’s reason and the way to Settings when no model can describe images', async () => {
    await mount({ assetId: 'team', alt: '' });
    await write().click();
    await expect.poll(requests).toHaveLength(1);
    const message = 'Add your OpenAI API key in Settings to describe images.';
    await answer({ ok: false, reason: 'unavailable', unavailable: 'no-key', message });
    await expect.poll(() => page.locator('[data-alt-ai="problem"]').getByText(message).count()).toBe(1);
    await page.getByRole('button', { name: 'Open AI settings' }).click();
    expect(await page.evaluate('window.useStore.getState().modal')).toEqual({ kind: 'settings', tab: 'ai' });
    expect(await writes()).toEqual([]);
  });

  it('says why a description failed, and can be tried again', async () => {
    await mount({ assetId: 'team', alt: '' });
    await write().click();
    await expect.poll(requests).toHaveLength(1);
    await answer({ ok: false, reason: 'failed', message: 'The model’s answer could not be used as alt text.' });
    await expect
      .poll(() => page.locator('[data-alt-ai="problem"]').getByText('The model’s answer could not be used as alt text.').count())
      .toBe(1);
    expect(await page.getByRole('button', { name: 'Open AI settings' }).count()).toBe(0);
    await page.getByRole('button', { name: 'Dismiss' }).click();
    expect(await page.locator('[data-alt-ai="problem"]').count()).toBe(0);
    await write().click();
    await expect.poll(requests).toHaveLength(2);
  });

  it('is left out for a decorative picture, a locked field, a field with no placement, and with AI features off', async () => {
    await mount({ assetId: 'team', alt: '', decorative: true });
    expect(await write().count()).toBe(0);
    await page.evaluate("window.replace({ assetId: 'team', alt: '' })");
    await expect.poll(() => write().count()).toBe(1);
    await page.evaluate('window.lock(true)');
    await expect.poll(() => write().count()).toBe(0);
    await page.evaluate('window.lock(false)');
    await expect.poll(() => write().count()).toBe(1);
    await page.evaluate('window.useStore.setState({ settings: { ai: { enabled: false } } })');
    await expect.poll(() => write().count()).toBe(0);
    await page.evaluate('window.useStore.setState({ settings: null })');
    await expect.poll(() => write().count()).toBe(1);
    // Nothing selected says where the picture is (a site image, Assets): no placement's description to write.
    await page.reload();
    await mount({ assetId: 'team', alt: '' }, false);
    await expect.poll(() => description().count()).toBe(1);
    expect(await write().count()).toBe(0);
  });
});
