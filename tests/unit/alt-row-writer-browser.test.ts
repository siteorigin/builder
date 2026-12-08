/**
 * Write with AI from Project health and from an image replacement's alt text check (#4270), in a real browser with the
 * real modal, panel and store: a warning that names its field describes that placement's picture for its page and
 * writes the words as one edit of their own, after which the warning goes; a row whose image changed while it was
 * described is shown as it is now rather than written over; a warning that names no field (a card showing its page's
 * sharing image) opens the image instead; a row whose alt text can't be changed says why and offers nothing; and a use
 * a replacement left with no alt text offers the same. The describer is answered from the test.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import type { DescribeImageRequest, DescribeImageResult, Diagnostic } from '@shared/api';
import type { AssetRecord, OwnerRef, ProjectState } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://alt-row-writer.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { HealthModal } from ${src('renderer/src/panels/StatusBar')};`,
  `import { AssetsPanel } from ${src('renderer/src/panels/AssetsPanel')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { showAsset } from ${src('renderer/src/lib/place')};`,
  "const snapshot = (state, more) => ({ workspaceKey: 'w', dir: '/project', state, revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, diagnostics: [], recoveryNotes: [], aiBusy: false, assetUsage: {}, missingAssets: [], conflicts: [], localState: {}, recentExports: [], savedCopies: [], runtime: { state: 'stopped' }, ...more });",
  'window.so = {',
  '  health: (state, more) => {',
  "    flushSync(() => useStore.setState({ screen: 'editor', modal: { kind: 'health' }, keptSampleContent: [], heldEdits: [], pageId: state.site.homePageId, snapshot: snapshot(state, more) }));",
  "    flushSync(() => createRoot(document.getElementById('root')).render(h(HealthModal)));",
  '  },',
  '  assets: (state, more) => {',
  "    flushSync(() => useStore.setState({ screen: 'editor', snapshot: snapshot(state, more), pageId: state.site.homePageId, leftTab: 'assets' }));",
  "    flushSync(() => createRoot(document.getElementById('root')).render(h(AssetsPanel, { narrow: false })));",
  '  },',
  '  receive: (state, more) => flushSync(() => useStore.setState({ snapshot: snapshot(state, more) })),',
  '  show: (id) => flushSync(() => showAsset(useStore.getState().snapshot.workspaceKey, id)),',
  '  modal: () => useStore.getState().modal,',
  '};'
].join('\n');

/**
 * Every call to main answers nothing, but an edit, which is recorded on `window.applies` and answers what the test sets
 * in `window.applied`, and the describer, which the test answers.
 */
const BRIDGE = `
  window.applies = [];
  window.described = { requests: [], cancels: [], answers: [], answer: (r, i) => window.described.answers[i ?? window.described.answers.length - 1]?.(r) };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on') return () => {};
      if (path === 'project.apply') {
        window.applies.push({ batch: args[0], opts: args[1] });
        // Answered in turn from window.answers when the test queues them, else with window.applied.
        return Promise.resolve(window.answers?.length ? window.answers.shift() : window.applied);
      }
      if (path === 'ai.describerChoice') return Promise.resolve({ ok: false, unavailable: 'no-vision-model', message: 'No model.' });
      if (path === 'ai.describeImage')
        return new Promise((answer) => {
          window.described.requests.push(args[0]);
          window.described.answers.push(answer);
        });
      if (path === 'ai.cancelDescribeImage') {
        window.described.cancels.push(args[0]);
        const i = window.described.requests.findIndex((r) => r.requestId === args[0]);
        window.described.answers[i]?.({ ok: false, reason: 'cancelled', message: 'Canceled' });
        return Promise.resolve(true);
      }
      return Promise.resolve(undefined);
    }
  });
  window.builder = any('');
`;

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: {
        ...Object.fromEntries(
          ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
        ),
        '@renderer': resolve('src/renderer/src')
      }
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'alt-row-writer',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry'
            ? id
            : /\.(css|svg|png|woff2?)(\?.*)?$/.test(id) && importer && existsSync(resolve(dirname(importer), id.replace(/\?.*$/, '')))
              ? '\0empty'
              : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? 'export default ""' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('Project health did not bundle');
  return chunk.code;
}

const image = (id: string, name: string, altSuggestion?: string): AssetRecord => ({
  id,
  name,
  file: `static/assets/${id}.jpg`,
  mime: 'image/jpeg',
  bytes: 2000,
  width: 1600,
  height: 900,
  hash: id,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...(altSuggestion ? { altSuggestion } : {})
});

/** A blank site with the tide photo on Home, given no alt text, and a photo of mussels in the library. */
function site(tideSuggests?: string): { state: ProjectState; owner: OwnerRef; nodeId: string } {
  const state = createStarterState('blank', 'Coast', false);
  const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
  let r = applyOperations(state, [
    { type: 'asset.add', asset: image('a_tide', 'Tide pools', tideSuggests) },
    { type: 'asset.add', asset: image('a_mussels', 'Mussels') },
    { type: 'node.insert', owner, parentId: null, index: 0, componentId: 'layout.section' }
  ]);
  const section = r.results.at(-1)!.nodeId as string;
  r = applyOperations(r.state, [
    { type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'paragraph', text: 'Low water' }
  ]);
  r = applyOperations(r.state, [{ type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'image' }]);
  const nodeId = r.results[0].nodeId as string;
  return {
    state: applyOperations(r.state, [{ type: 'node.setContent', owner, nodeId, field: 'image', value: { assetId: 'a_tide', alt: '' } }])
      .state,
    owner,
    nodeId
  };
}

const by = { provider: 'openai', model: 'gpt-6-luna' } as const;

describe.skipIf(!browserInstalled)('Write with AI from a row about missing alt text (#4270)', { timeout: 60_000 }, () => {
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

  type More = { revision: number; diagnostics?: Diagnostic[]; assetUsage?: Record<string, number>; history?: unknown };
  const call = (fn: 'health' | 'assets' | 'receive', s: ProjectState, more: More) =>
    page.evaluate(
      ([f, x, m]) => (globalThis as unknown as { so: Record<string, (s: unknown, m: unknown) => void> }).so[f as string](x, m),
      [fn, s, more] as unknown[]
    );
  const requests = () => page.evaluate<DescribeImageRequest[]>('window.described.requests');
  const cancels = () => page.evaluate<string[]>('window.described.cancels');
  const applies = () =>
    page.evaluate<Array<{ batch: { operations: unknown[]; expectedRevision?: number }; opts: unknown }>>('window.applies');
  /** Answers the latest description asked for, or the `i`th. */
  const answer = (r: DescribeImageResult, i?: number) =>
    page.evaluate(
      ([r, i]) => (globalThis as unknown as { described: { answer(r: unknown, i?: number): void } }).described.answer(r, i ?? undefined),
      [r, i ?? null] as const
    );
  const applied = (r: unknown) => page.evaluate((r) => ((globalThis as unknown as { applied: unknown }).applied = r), r);
  const alts = (s: ProjectState) => validateState(s).filter((d) => d.code === 'ALT_MISSING');
  /** Project health's row about the image on Home with no alt text, listed under the Home page. */
  const row = () => page.locator('.health-row', { hasText: /^An image has no alt text\./ });

  it('describes the placement a warning names for its page, writes it as one edit, and the warning goes', async () => {
    const { state, owner, nodeId } = site();
    await call('health', state, { revision: 1, diagnostics: alts(state) });
    await row()
      .getByRole('button', { name: /^Write with AI: .* on Home$/ })
      .click();
    await expect.poll(requests).toHaveLength(1);
    expect((await requests())[0]).toMatchObject({ opening: 'w', assetId: 'a_tide', pageId: owner.id });
    expect((await requests())[0].context?.nearbyText).toContain('Low water');
    const after = applyOperations(state, [
      { type: 'node.setContent', owner, nodeId, field: 'image', value: { assetId: 'a_tide', alt: 'Rock pools at low tide' } }
    ]).state;
    await applied({ ok: true, revision: 2 });
    await answer({ ok: true, description: { kind: 'alt', text: 'Rock pools at low tide' }, by });
    await expect.poll(applies).toHaveLength(1);
    const [{ batch, opts }] = await applies();
    // The placement's image, its picture kept, its own words written: checked against the project the row was read from.
    expect(batch.operations).toEqual([
      { type: 'node.setContent', owner, nodeId, field: 'image', value: { assetId: 'a_tide', alt: 'Rock pools at low tide' } }
    ]);
    expect(batch.expectedRevision).toBe(1);
    // Its own undo step: joined to no other edit.
    expect(opts).toMatchObject({ label: expect.stringContaining('Write the alt text of') });
    expect((opts as { coalesceKey?: string }).coalesceKey).toBeUndefined();
    await call('receive', after, { revision: 2, diagnostics: alts(after) });
    await expect.poll(() => row().count()).toBe(0);
  });

  it('shows a row whose picture changed while it was described as it is now, and writes nothing over it', async () => {
    const { state, owner, nodeId } = site();
    await call('health', state, { revision: 1, diagnostics: alts(state) });
    await row()
      .getByRole('button', { name: /^Write with AI/ })
      .click();
    await expect.poll(requests).toHaveLength(1);
    // Another picture put in its place meanwhile, still with no alt text: the warning stands, the description doesn't.
    const swapped = applyOperations(state, [
      { type: 'node.setContent', owner, nodeId, field: 'image', value: { assetId: 'a_mussels', alt: '' } }
    ]).state;
    await call('receive', swapped, { revision: 2, diagnostics: alts(swapped) });
    await expect.poll(cancels).toHaveLength(1);
    await answer({ ok: true, description: { kind: 'alt', text: 'Rock pools at low tide' }, by });
    expect(await applies()).toEqual([]);
    expect(
      await row()
        .getByRole('button', { name: /^Write with AI/ })
        .isEnabled()
    ).toBe(true);
  });

  it('keeps a second row describing while the first one’s warning goes, and saves both', async () => {
    const { state, owner } = site();
    const section = Object.values(state.pages[owner.id].nodes).find((n) => n.kind === 'instance')!.id;
    let r = applyOperations(state, [{ type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'image' }]);
    const other = r.results[0].nodeId as string;
    r = applyOperations(r.state, [
      { type: 'node.setContent', owner, nodeId: other, field: 'image', value: { assetId: 'a_mussels', alt: '' } }
    ]);
    const two = r.state;
    await call('health', two, { revision: 1, diagnostics: alts(two) });
    const rows = page.locator('.health-row', { hasText: /^An image has no alt text\./ });
    await expect.poll(() => rows.count()).toBe(2);
    await rows
      .nth(0)
      .getByRole('button', { name: /^Write with AI/ })
      .click();
    await rows
      .nth(1)
      .getByRole('button', { name: /^Write with AI/ })
      .click();
    await expect.poll(requests).toHaveLength(2);
    const tide = (await requests()).findIndex((q) => q.assetId === 'a_tide');
    const mussels = 1 - tide;
    await applied({ ok: true, revision: 2 });
    await answer({ ok: true, description: { kind: 'alt', text: 'Rock pools at low tide' }, by }, tide);
    await expect.poll(applies).toHaveLength(1);
    const first = applyOperations(two, (await applies())[0].batch.operations as never).state;
    await call('receive', first, { revision: 2, diagnostics: alts(first) });
    await expect.poll(() => rows.count()).toBe(1);
    // The row left is the same row, still describing its own picture: nothing was cancelled.
    expect(await cancels()).toEqual([]);
    await applied({ ok: true, revision: 3 });
    await answer({ ok: true, description: { kind: 'alt', text: 'Mussels packed on a dark rock' }, by }, mussels);
    await expect.poll(applies).toHaveLength(2);
    expect((await applies())[1].batch).toEqual({
      operations: [
        {
          type: 'node.setContent',
          owner,
          nodeId: other,
          field: 'image',
          value: { assetId: 'a_mussels', alt: 'Mussels packed on a dark rock' }
        }
      ],
      expectedRevision: 2
    });
  });

  it('plans a save refused as stale again once the project catches up, unless the picture’s file changed meanwhile', async () => {
    const { state, owner, nodeId } = site();
    const stale = { ok: false, revision: 2, error: { code: 'STALE_REVISION', message: 'Stale', recoverable: true } };
    const write = async (moved: ProjectState) => {
      await page.evaluate((q) => Object.assign(globalThis, { answers: q }), [stale, { ok: true, revision: 3 }]);
      await row()
        .getByRole('button', { name: /^Write with AI/ })
        .click();
      await answer({ ok: true, description: { kind: 'alt', text: 'Rock pools at low tide' }, by });
      await expect.poll(async () => (await applies()).length).toBeGreaterThan(0);
      // Another edit had moved the project on: it comes back, and the description is planned on it.
      await call('receive', moved, { revision: 2, diagnostics: alts(moved) });
    };
    await call('health', state, { revision: 1, diagnostics: alts(state) });
    const renamed = applyOperations(state, [{ type: 'site.update', name: 'Coastline' }]).state;
    await write(renamed);
    await expect.poll(applies).toHaveLength(2);
    expect((await applies()).map((a) => a.batch.expectedRevision)).toEqual([1, 2]);
    expect((await applies())[1].batch.operations).toEqual([
      { type: 'node.setContent', owner, nodeId, field: 'image', value: { assetId: 'a_tide', alt: 'Rock pools at low tide' } }
    ]);

    // Cropped in that moment: the same image ID with another file is not the picture described.
    await page.evaluate(() => Object.assign(globalThis, { applies: [] }));
    await call('receive', state, { revision: 1, diagnostics: alts(state) });
    const cropped = structuredClone(state);
    cropped.assets.assets.a_tide.hash = 'cropped';
    await write(cropped);
    // The row shows the picture as it is now, ready to describe it afresh, and nothing more is saved.
    await expect
      .poll(() =>
        row()
          .getByRole('button', { name: /^Write with AI/ })
          .isEnabled()
      )
      .toBe(true);
    await page.evaluate(() => new Promise((r) => setTimeout(r, 200)));
    expect(await applies()).toHaveLength(1);
  });

  it('opens the image of a warning that names no field, and says why a locked element’s can’t be changed', async () => {
    const { state, owner, nodeId } = site();
    const locked = applyOperations(state, [{ type: 'node.setLocked', owner, nodeId, locked: true }]).state;
    const card: Diagnostic = {
      severity: 'warning',
      code: 'ALT_MISSING',
      message: 'Home: the “Kitchens” card shows its page’s sharing image, which has no alt text.',
      owner,
      nodeId,
      assetId: 'a_mussels'
    };
    await call('health', locked, { revision: 1, diagnostics: [...alts(locked), card] });
    const cardRow = page.locator('.health-row', { hasText: 'the “Kitchens” card' });
    await cardRow.waitFor();
    expect(await cardRow.getByRole('button', { name: 'Open in Assets' }).count()).toBe(1);
    expect(await cardRow.getByRole('button', { name: /Write with AI/ }).count()).toBe(0);
    // The locked image: why, and nothing to press but the way to it.
    await expect.poll(() => row().textContent()).toMatch(/locked/);
    expect(
      await row()
        .getByRole('button', { name: /Write with AI/ })
        .count()
    ).toBe(0);
  });

  it('offers it for a use an image replacement left with no alt text, and writes it there', async () => {
    // The tide photo's words came from the library; the mussels suggest none, so the replacement leaves the use with none.
    const { state, owner, nodeId } = site('Low tide exposes a rock shelf');
    const replaced = applyOperations(state, [{ type: 'asset.replace', assetId: 'a_tide', withAssetId: 'a_mussels' }]);
    expect(replaced.results[0].altReview).toEqual([expect.objectContaining({ reason: 'missing' })]);
    await applied({ ok: true, revision: 2, entryId: 'e_replace', results: replaced.results });
    await call('assets', state, { revision: 1, assetUsage: { a_tide: 1 } });
    await page.evaluate(() => (globalThis as unknown as { so: { show(id: string): void } }).so.show('a_tide'));
    await page
      .getByRole('button', { name: /Replace everywhere/ })
      .first()
      .click();
    await page.locator('.asset-replace [data-asset="a_mussels"]').click();
    const history = {
      canUndo: true,
      canRedo: false,
      entries: [
        { id: 'e_replace', label: 'Replace Tide pools', source: 'user', time: '2026-11-29T00:00:00.000Z', revision: 2, applied: true }
      ]
    };
    await call('receive', replaced.state, { revision: 2, assetUsage: { a_mussels: 1 }, history });
    const note = page.getByTestId('asset-alt-review');
    await note.waitFor();
    expect(await note.locator('.asset-alt-text').allTextContents()).toEqual(['No alt text']);
    await note.getByRole('button', { name: /^Write with AI/ }).click();
    await expect.poll(requests).toHaveLength(1);
    expect((await requests())[0]).toMatchObject({ assetId: 'a_mussels', pageId: owner.id });
    await applied({ ok: true, revision: 3 });
    await answer({ ok: true, description: { kind: 'alt', text: 'Mussels packed on a dark rock' }, by });
    await expect.poll(applies).toHaveLength(2);
    expect((await applies())[1].batch).toEqual({
      operations: [
        { type: 'node.setContent', owner, nodeId, field: 'image', value: { assetId: 'a_mussels', alt: 'Mussels packed on a dark rock' } }
      ],
      expectedRevision: 2
    });
  });
});
