/**
 * Write missing alt text with AI, from Assets (#4266). The real strip, dialog and store run in a real browser, with
 * the describer answered from the test: the dialog names the model and how many images before anything is sent, a
 * chosen set is described one by one with that model, the review lets each text be edited, accepted or discarded, and
 * Apply sends what was accepted as one edit; a cancelled run keeps what is done and lists the rest to retry.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { DescribeImageRequest } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, ProjectState } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://alt-run.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { AltRunDialog, AltRunStrip } from ${src('renderer/src/panels/AltRunDialog')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  "const snapshot = (state, revision) => ({ workspaceKey: 'w', dir: '/project', state, revision, history: { canUndo: false, canRedo: false, entries: [] }, diagnostics: [], recoveryNotes: [], aiBusy: false, assetUsage: {}, missingAssets: [], conflicts: [], localState: {}, recentExports: [], runtime: { state: 'stopped' } });",
  'function Host() {',
  '  const modal = useStore((s) => s.modal);',
  "  return h('div', null, h(AltRunStrip), modal?.kind === 'alt-run' ? h(AltRunDialog, { opening: modal.opening, onClose: () => useStore.setState({ modal: null }) }) : null);",
  '}',
  'window.so = {',
  '  mount: (state) => {',
  "    flushSync(() => useStore.setState({ screen: 'editor', snapshot: snapshot(state, 1), pageId: state.site.homePageId }));",
  "    const root = createRoot(document.getElementById('root'));",
  '    flushSync(() => root.render(h(Host)));',
  '  },',
  '};'
].join('\n');

/**
 * Every call to main answers nothing but these: the describer's choice of model, its descriptions (answered by the
 * test), and an edit, recorded in `window.applied` and answered as applied.
 */
const BRIDGE = `
  window.applied = [];
  window.revisions = [];
  window.described = { requests: [], cancels: [], answers: [] };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'project.apply') {
        window.applied.push(args[0].operations);
        window.revisions.push(args[0].expectedRevision);
        return Promise.resolve({ ok: true, revision: 2, results: args[0].operations.map(() => ({ filled: 1 })) });
      }
      if (path === 'ai.describerChoice')
        return Promise.resolve({ ok: true, provider: 'anthropic', model: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', providerName: 'Anthropic', leaves: true });
      if (path === 'ai.describeImage')
        return new Promise((resolve) => {
          window.described.requests.push(args[0]);
          window.described.answers.push(resolve);
        });
      if (path === 'ai.cancelDescribeImage') {
        window.described.cancels.push(args[0]);
        window.described.answers.shift()?.({ ok: false, reason: 'cancelled', message: 'Canceled' });
        return Promise.resolve(true);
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
        name: 'alt-run',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The alt text run did not bundle');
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
  hash: `hash-${id}`,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...extra
});

/** A blank site with four pictures, three of them with no suggested alt text. */
function studio(): ProjectState {
  return applyOperations(createStarterState('blank', 'Studio', false), [
    { type: 'asset.add', asset: image('a_door', 'Door') },
    { type: 'asset.add', asset: image('a_sign', 'Sign', { altSuggestion: 'The studio’s painted sign' }) },
    { type: 'asset.add', asset: image('a_shelf', 'Shelf') },
    { type: 'asset.add', asset: image('a_kiln', 'Kiln') }
  ]).state;
}

describe.skipIf(!browserInstalled)('writing missing alt text for many images (#4266)', { timeout: 30_000 }, () => {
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
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script></body>`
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
  const requests = () => page.evaluate<DescribeImageRequest[]>('window.described.requests');
  const answer = (text: string | null) =>
    page.evaluate(
      `window.described.answers.shift()(${JSON.stringify(
        text === null
          ? { ok: false, reason: 'image', message: 'This image’s file can’t be read as a picture, so it wasn’t described.' }
          : { ok: true, description: { kind: 'alt', text }, by: { provider: 'anthropic', model: 'claude-haiku-5-5' } }
      )})`
    );
  const dialog = () => page.getByRole('dialog');

  it('names the model and count before sending, describes the chosen images with it, and applies what is accepted in one edit', async () => {
    await mount(studio());
    await page.getByText('3 in this project have no alt text').waitFor();
    await page.getByRole('button', { name: 'Write missing alt text with AI' }).click();
    await dialog().getByText('3 images in Assets have no suggested alt text.', { exact: false }).waitFor();
    await dialog().getByText('Described by Claude Haiku 5.5 from Anthropic.', { exact: false }).waitFor();
    expect(await requests()).toEqual([]);
    // Two of the three, chosen.
    await dialog().getByRole('radio', { name: 'Choose images' }).click();
    await dialog().getByRole('checkbox', { name: 'Door' }).check();
    await dialog().getByRole('checkbox', { name: 'Kiln' }).check();
    await dialog().getByRole('button', { name: 'Describe 2 images' }).click();
    await expect
      .poll(requests)
      .toEqual([expect.objectContaining({ opening: 'w', assetId: 'a_door', route: { provider: 'anthropic', model: 'claude-haiku-5-5' } })]);
    await answer('A red door');
    await expect.poll(async () => (await requests()).map((r) => r.assetId)).toEqual(['a_door', 'a_kiln']);
    await answer(null);
    // The written one to review, the failed one with why and Retry.
    const text = dialog().getByLabel('Alt text for Door', { exact: true });
    await expect.poll(() => text.inputValue()).toBe('A red door');
    await dialog().getByText('can’t be read as a picture', { exact: false }).waitFor();
    expect(await dialog().getByRole('button', { name: 'Retry Kiln' }).count()).toBe(1);
    // Nothing is applied until it is accepted; edited words are what is applied.
    expect(await dialog().getByRole('button', { name: 'Apply accepted' }).isDisabled()).toBe(true);
    await dialog().getByRole('button', { name: 'Accept', exact: true }).click();
    // Accepted and then emptied, it is neither applied nor discarded: Apply waits for words or a discard.
    await text.fill('');
    await dialog().getByText('Write alt text for the accepted image left blank, or discard it.').waitFor();
    expect(
      await dialog()
        .getByRole('button', { name: /^Apply/ })
        .isDisabled()
    ).toBe(true);
    await text.fill('A red front door');
    await dialog().getByRole('button', { name: 'Apply 1 accepted text' }).click();
    await expect
      .poll(() => page.evaluate<EditOperation[][]>('window.applied'))
      .toEqual([[{ type: 'asset.fillAlt', assetId: 'a_door', alt: 'A red front door', hash: 'hash-a_door' }]]);
    // Applied to the project as the review showed it, and nothing else.
    expect(await page.evaluate<number[]>('window.revisions')).toEqual([1]);
    // Applied, it leaves the review; the failed one stays to retry, described again with the same model.
    await expect.poll(() => dialog().getByLabel('Alt text for Door', { exact: true }).count()).toBe(0);
    await dialog().getByRole('button', { name: 'Retry Kiln' }).click();
    await expect
      .poll(async () => (await requests()).map((r) => [r.assetId, r.route?.provider]))
      .toEqual([
        ['a_door', 'anthropic'],
        ['a_kiln', 'anthropic'],
        ['a_kiln', 'anthropic']
      ]);
  });

  it('keeps going with the dialog closed, and a cancel keeps what is done and lists the rest to retry', async () => {
    await mount(studio());
    await page.getByRole('button', { name: 'Write missing alt text with AI' }).click();
    await dialog().getByRole('button', { name: 'Describe 3 images' }).click();
    await expect.poll(async () => (await requests()).length).toBe(1);
    await dialog().getByRole('button', { name: 'Close' }).first().click();
    await expect.poll(() => dialog().count()).toBe(0);
    await answer('A red door');
    await page.getByText('Writing alt text: 1 of 3 images done').waitFor();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(() => page.evaluate<string[]>('window.described.cancels')).toHaveLength(1);
    await page.getByText('Alt text for 1 image to review').waitFor();
    await page.getByRole('button', { name: 'Review' }).click();
    await expect.poll(() => dialog().getByLabel('Alt text for Door', { exact: true }).inputValue()).toBe('A red door');
    expect(await dialog().getByText('Canceled before it was described.', { exact: false }).count()).toBe(2);
    for (const name of ['Retry Shelf', 'Retry Kiln', 'Retry 2 not described'])
      expect(await dialog().getByRole('button', { name, exact: true }).count()).toBe(1);
    expect(await requests()).toHaveLength(2);
  });
});
