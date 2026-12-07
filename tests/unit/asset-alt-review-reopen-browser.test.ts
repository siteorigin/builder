/**
 * An alt text check left unfinished outlives the project closing (#1864). After Replace everywhere, the uses whose alt
 * text was written for the old picture are listed to check; the project closes before the author is done. Opened
 * again, through the same openSnapshot a real opening runs and with only the workspace state the panel saved, both the
 * replaced image and its replacement offer the check and its way to the element, until Done or the change is undone.
 * The real Assets panel and store run in a real browser.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { AssetRecord, OwnerRef, ProjectState } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://asset-alt-reopen.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const OWN = 'The shelf at low water';

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { AssetsPanel } from ${src('renderer/src/panels/AssetsPanel')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { openSnapshot } from ${src('renderer/src/App')};`,
  `import { showAsset } from ${src('renderer/src/lib/place')};`,
  "const snapshot = (state, more) => ({ workspaceKey: 'w', dir: '/project', state, revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, diagnostics: [], recoveryNotes: [], aiBusy: false, assetUsage: {}, missingAssets: [], conflicts: [], localState: {}, recentExports: [], runtime: { state: 'stopped' }, ...more });",
  'let root = null;',
  "const render = () => { root = createRoot(document.getElementById('root')); flushSync(() => root.render(h(AssetsPanel, { narrow: false }))); };",
  'window.so = {',
  '  mount: (state, more) => {',
  "    flushSync(() => useStore.setState({ screen: 'editor', snapshot: snapshot(state, more), pageId: state.site.homePageId, leftTab: 'assets' }));",
  '    render();',
  '  },',
  // The project closed and opened again: a new opening, from the state main read back, in a panel built afresh.
  '  reopen: (state, more) => {',
  '    flushSync(() => root.unmount());',
  // Nothing of the closed opening is left in the window: only what the workspace file held comes back.
  '    flushSync(() => useStore.setState({ altReviews: [], snapshot: null }));',
  '    flushSync(() => openSnapshot(snapshot(state, more)));',
  "    flushSync(() => useStore.setState({ leftTab: 'assets' }));",
  '    render();',
  '  },',
  '  receive: (state, more) => flushSync(() => useStore.setState({ snapshot: snapshot(state, { workspaceKey: useStore.getState().snapshot.workspaceKey, ...more }) })),',
  '  show: (id) => flushSync(() => showAsset(useStore.getState().snapshot.workspaceKey, id)),',
  '  selection: () => useStore.getState().selection,',
  '};'
].join('\n');

/**
 * Every call to main answers nothing, but an edit, which answers what the test sets in `window.applied`, and saving
 * workspace state, which main merges into the opening's file (controller.saveLocalState) as `window.saved` does here.
 */
const BRIDGE = `
  window.saved = {};
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on') return () => {};
      // Held (window.hold) until the test lets it answer, as a slow save does.
      if (path === 'project.apply') return window.hold ? new Promise((r) => (window.release = () => r(window.applied))) : Promise.resolve(window.applied);
      if (path === 'project.saveLocalState') window.saved[args[1]] = { ...(window.saved[args[1]] ?? {}), ...args[0] };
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
        name: 'asset-alt-reopen',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('The assets panel did not bundle');
  return chunk.code;
}

const image = (id: string, name: string, altSuggestion: string): AssetRecord => ({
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
  altSuggestion
});

/** A blank site with the tide photo on Home, described in words of its own, and a photo of mussels in the library. */
function site(): { state: ProjectState; owner: OwnerRef; nodeId: string } {
  const state = createStarterState('blank', 'Coast', false);
  const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
  let r = applyOperations(state, [
    { type: 'asset.add', asset: image('a_tide', 'Tide pools', 'Low tide exposes a rock shelf') },
    { type: 'asset.add', asset: image('a_mussels', 'Mussels', 'Mussels packed on a dark rock') },
    { type: 'node.insert', owner, parentId: null, index: 0, componentId: 'layout.section' }
  ]);
  r = applyOperations(r.state, [
    { type: 'node.insert', owner, parentId: r.results.at(-1)!.nodeId as string, slot: 'content', primitive: 'image' }
  ]);
  const nodeId = r.results[0].nodeId as string;
  return {
    state: applyOperations(r.state, [{ type: 'node.setContent', owner, nodeId, field: 'image', value: { assetId: 'a_tide', alt: OWN } }])
      .state,
    owner,
    nodeId
  };
}

describe.skipIf(!browserInstalled)('an unfinished alt text check, after the project reopens (#1864)', { timeout: 60_000 }, () => {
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

  type Snap = { workspaceKey?: string; revision: number; assetUsage?: Record<string, number>; history?: unknown; localState?: unknown };
  const call = (fn: 'mount' | 'reopen' | 'receive', s: ProjectState, more: Snap) =>
    page.evaluate(
      ([f, x, m]) => (globalThis as unknown as { so: Record<string, (s: unknown, m: unknown) => void> }).so[f as string](x, m),
      [fn, s, more] as unknown[]
    );
  const show = (id: string) => page.evaluate((x) => (globalThis as unknown as { so: { show(id: string): void } }).so.show(x), id);
  const saved = (key: string) => page.evaluate((k) => (globalThis as unknown as { saved: Record<string, unknown> }).saved[k] ?? {}, key);
  const history = (applied: boolean) => ({
    canUndo: applied,
    canRedo: !applied,
    entries: [{ id: 'e_replace', label: 'Replace Tide pools', source: 'user', time: '2026-11-29T00:00:00.000Z', revision: 2, applied }]
  });
  const note = () => page.getByTestId('asset-alt-review');
  /** The details of the image named `name`, once they show. */
  const details = (name: string) => page.locator('.asset-detail .asset-ident h4', { hasText: name }).waitFor();
  const words = async () => (await note().locator(':scope > div > span').first().textContent())?.replace(/\s+/g, ' ');

  /** Replace everywhere the tide photo with the mussels, as the author does it, and leave its check unfinished. */
  async function replaceAndClose() {
    const { state, owner, nodeId } = site();
    const replaced = applyOperations(state, [{ type: 'asset.replace', assetId: 'a_tide', withAssetId: 'a_mussels' }]);
    expect(replaced.results[0].altReview).toHaveLength(1);
    await page.evaluate((r) => ((globalThis as unknown as { applied: unknown }).applied = r), {
      ok: true,
      revision: 2,
      entryId: 'e_replace',
      results: replaced.results
    });
    await call('mount', state, { revision: 1, assetUsage: { a_tide: 1 } });
    await show('a_tide');
    await page
      .getByRole('button', { name: /Replace everywhere/ })
      .first()
      .click();
    await page.locator('.asset-replace [data-asset="a_mussels"]').click();
    await call('receive', replaced.state, { revision: 2, assetUsage: { a_mussels: 1 }, history: history(true) });
    await note().waitFor();
    expect(await note().locator('.asset-alt-text').allTextContents()).toEqual([`Kept its own: “${OWN}”`]);
    // What the project's workspace file holds when it closes.
    const local = await saved('w');
    // Only what outlives the opening: which snapshot the check waited for is not saved.
    expect(local).toEqual({
      altReviews: [{ entryId: 'e_replace', assetId: 'a_tide', withId: 'a_mussels', review: replaced.results[0].altReview }]
    });
    return { before: state, after: replaced.state, local, owner, nodeId };
  }

  it('offers the check again with both images, goes to the element, and is gone for good once Done', async () => {
    const { after, local, owner, nodeId } = await replaceAndClose();
    // Opened again: a new opening, whose revisions start afresh, with History read back from the project.
    await call('reopen', after, {
      workspaceKey: 'w2',
      revision: 1,
      assetUsage: { a_mussels: 1 },
      history: history(true),
      localState: local
    });
    await show('a_tide');
    await note().waitFor();
    // Nothing was let go as it opened, so nothing was written.
    expect(await saved('w2')).toEqual({});
    expect(await note().locator('[id^="asset-alt-review-title"]').textContent()).toBe('Check the alt text in one place.');
    expect(await words()).toBe(
      'Check the alt text in one place. It now shows Mussels, but its alt text was written for this image, or is empty.'
    );
    expect(await note().locator('.asset-alt-text').allTextContents()).toEqual([`Kept its own: “${OWN}”`]);
    // The replacement offers the same check, naming the picture its words were written for.
    await show('a_mussels');
    await note().waitFor();
    expect(await words()).toBe(
      'Check the alt text in one place. It now shows this image, but its alt text was written for Tide pools, or is empty.'
    );
    // Its row goes to the element on Home.
    await note().getByRole('button', { name: /Home/ }).click();
    await expect.poll(() => page.evaluate('so.selection()')).toMatchObject({ owner, nodeId });
    // Done ends it with both images, and opened again it is not offered.
    await note().getByRole('button', { name: 'Done' }).click();
    await expect.poll(() => note().count()).toBe(0);
    await show('a_tide');
    await details('Tide pools');
    expect(await note().count()).toBe(0);
    const done = await saved('w2');
    expect(done).toHaveProperty('altReviews', []);
    await call('reopen', after, {
      workspaceKey: 'w3',
      revision: 1,
      assetUsage: { a_mussels: 1 },
      history: history(true),
      localState: done
    });
    await show('a_mussels');
    await details('Mussels');
    expect(await note().count()).toBe(0);
  });

  it('hides the check while the replacement is undone, and offers it again once redone', async () => {
    const { before, after, local } = await replaceAndClose();
    await call('reopen', before, {
      workspaceKey: 'w2',
      revision: 1,
      assetUsage: { a_tide: 1 },
      history: history(false),
      localState: local
    });
    await show('a_tide');
    await details('Tide pools');
    expect(await note().count()).toBe(0);
    // Undone with History still holding the step, it is kept for Redo.
    expect(await saved('w2')).toEqual({});
    await call('receive', after, { revision: 2, assetUsage: { a_mussels: 1 }, history: history(true) });
    await note().waitFor();
    expect(await note().locator('.asset-alt-text').allTextContents()).toEqual([`Kept its own: “${OWN}”`]);
  });

  it('lets the check go once its place has new words, and keeps the replaced image’s check when that image is removed', async () => {
    const { after, local, owner, nodeId } = await replaceAndClose();
    // The original, no longer used, removed: the replacement still offers the check.
    const removed = applyOperations(after, [{ type: 'asset.remove', assetId: 'a_tide' }]).state;
    await call('reopen', removed, {
      workspaceKey: 'w2',
      revision: 1,
      assetUsage: { a_mussels: 1 },
      history: history(true),
      localState: local
    });
    await show('a_mussels');
    await note().waitFor();
    expect(await words()).toBe(
      'Check the alt text in one place. It now shows this image, but its alt text was written for the image this one replaced, or is empty.'
    );
    // Given new words, there is nothing left to check: not now, nor once the project opens again.
    const described = applyOperations(removed, [
      { type: 'node.setContent', owner, nodeId, field: 'image', value: { assetId: 'a_mussels', alt: 'Mussels on the shelf' } }
    ]).state;
    await call('receive', described, { revision: 2, assetUsage: { a_mussels: 1 }, history: history(true) });
    await expect.poll(() => note().count()).toBe(0);
    await call('reopen', described, {
      workspaceKey: 'w3',
      revision: 1,
      assetUsage: { a_mussels: 1 },
      history: history(true),
      localState: local
    });
    await show('a_mussels');
    await details('Mussels');
    expect(await note().count()).toBe(0);
    // And let go for good: the workspace file no longer holds it.
    expect(await saved('w3')).toEqual({ altReviews: [] });
  });

  it('keeps the check of a replacement that lands after another image was opened', async () => {
    const { state } = site();
    const replaced = applyOperations(state, [{ type: 'asset.replace', assetId: 'a_tide', withAssetId: 'a_mussels' }]);
    await page.evaluate((r) => Object.assign(globalThis, { applied: r, hold: true }), {
      ok: true,
      revision: 2,
      entryId: 'e_replace',
      results: replaced.results
    });
    await call('mount', state, { revision: 1, assetUsage: { a_tide: 1 } });
    await show('a_tide');
    await page
      .getByRole('button', { name: /Replace everywhere/ })
      .first()
      .click();
    await page.locator('.asset-replace [data-asset="a_mussels"]').click();
    // While it is being saved, the author opens the other image; then the save answers.
    await show('a_mussels');
    await details('Mussels');
    await page.evaluate('release()');
    await call('receive', replaced.state, { revision: 2, assetUsage: { a_mussels: 1 }, history: history(true) });
    await note().waitFor();
    await expect
      .poll(() => saved('w'))
      .toEqual({ altReviews: [{ entryId: 'e_replace', assetId: 'a_tide', withId: 'a_mussels', review: replaced.results[0].altReview }] });
    await call('reopen', replaced.state, {
      workspaceKey: 'w2',
      revision: 1,
      assetUsage: { a_mussels: 1 },
      history: history(true),
      localState: await saved('w')
    });
    await show('a_tide');
    await note().waitFor();
    expect(await note().locator('.asset-alt-text').allTextContents()).toEqual([`Kept its own: “${OWN}”`]);
  });
});
