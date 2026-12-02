/**
 * Update the live site when publishing posts (#3069): with the project's setting on and a host bound, the writer's
 * Publish and Move to drafts say they update the site, save the entry's change, then publish the site as Publish
 * changes does. Off, or with no host bound, they never publish it, and with a host bound the notice after Publish
 * offers the setting. A publish already under way is never joined, and a save as the author types never publishes. The
 * real writer and store run in a real browser, over a stand-in for the preload bridge that records what is asked.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { hoverTip } from './app-tip';
import { image, run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://publish-posts-live.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostWriter } from ${src('renderer/src/panels/PostWriter')};`,
  `import { ConfirmHost } from ${src('renderer/src/components/ConfirmDialog')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { applyOperations } from ${src('engine/apply')};`,
  `import { liveBinding } from ${src('renderer/src/lib/publish-posts-live')};`,
  'window.mount = (state, extra) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, conflicts: [], diagnostics: [], readOnly: null, ...extra }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: { collectionId: 'posts', entryId: 'en_spring' }, postView: 'write'",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h(PostWriter, { hidden: false }), h(ConfirmHost))));",
  '};',
  // Main's side of an edit: applied by the engine, the project sent on a revision later.
  'window.edit = async (batch) => {',
  '  window.batches.push(batch);',
  '  const s = useStore.getState().snapshot;',
  "  if (batch.expectedRevision !== undefined && batch.expectedRevision !== s.revision) return { ok: false, revision: s.revision, error: { code: 'STALE_REVISION', message: 'The project changed meanwhile.' } };",
  '  const r = applyOperations(s.state, batch.operations);',
  '  const revision = s.revision + 1;',
  '  useStore.setState({ snapshot: { ...s, state: r.state, revision } });',
  "  return { ok: true, revision, entryId: 'h' + revision, results: r.results };",
  '};',
  'window.so = {',
  "  draft: () => useStore.getState().snapshot.state.collections.posts.entries.en_spring.draft,",
  "  title: () => useStore.getState().snapshot.state.collections.posts.entries.en_spring.title,",
  '  toasts: () => useStore.getState().toasts.map((t) => ({ text: t.text, action: t.action?.label ?? null })),',
  // Each time a publish to the host began: Publish changes reads the host's status first.
  "  publishes: () => window.calls.filter((p) => p === 'project.hostingStatus').length,",
  '  run: () => useStore.getState().hostingRun?.source ?? null,',
  '  set: (patch) => flushSync(() => useStore.setState(patch)),',
  '  snap: (patch) => flushSync(() => useStore.setState({ snapshot: { ...useStore.getState().snapshot, ...patch } })),',
  '  batches: () => window.batches,',
  '  binding: () => liveBinding(useStore.getState())',
  '};'
].join('\n');

/** Every call is recorded; the host's status is held while `window.hold` says so, so the publish stays under way. */
const BRIDGE = `
  window.batches = [];
  window.calls = [];
  window.hold = false;
  const answers = {
    'project.apply': (batch) => window.edit(batch),
    'project.snapshot': () => Promise.resolve(null),
    'project.hostingStatus': () => (window.hold ? new Promise(() => {}) : Promise.resolve({ ok: false }))
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (window.calls.push(path), answers[path] ? answers[path](...args) : path === 'on' ? () => {} : Promise.resolve(undefined))
  });
  window.builder = any('');
`;

const TARGET = { bindingId: 'hb_0123456789abcdef01234567', host: 'Netlify', site: 'test-studio.netlify.app', provider: 'netlify', state: 'changes', publishedAt: '2026-11-30T09:00:00.000Z' };
const BOUND = { state: 'changes', by: 'host', host: 'Netlify', site: 'test-studio.netlify.app', address: 'https://test-studio.netlify.app/', hostTarget: TARGET, publishedAt: '2026-11-30T09:00:00.000Z' };

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'publish-posts-live',
        enforce: 'pre',
        resolveId: (id, importer) => (id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null),
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The writer did not bundle');
  return chunk.code;
}

/** An article, a draft unless `draft` says otherwise, in a project with the setting on unless `on` is false. */
function site({ on = true, draft = true }: { on?: boolean; draft?: boolean } = {}): ProjectState {
  const s = createStarterState('blank', 'Riverside Studio', false);
  // Complete, so Publish asks nothing first (#3032): an excerpt and a featured image.
  const cover = image('img_cover', { altSuggestion: 'The studio from the river' });
  s.assets.assets[cover.id] = cover;
  const made = run(
    s,
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_spring', title: 'Spring classes', publishedAt: '2001-06-01', draft, excerpt: 'Six weeks at the wheel.', featuredImage: 'img_cover', body: ['Six weeks at the wheel.'] }
  );
  return on ? { ...made, manifest: { ...made.manifest, publishPostsLive: true } } : made;
}

describe.skipIf(!browserInstalled)('updating the live site when publishing posts (#3069)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  const mount = (state: ProjectState, extra: Record<string, unknown> = { publishStatus: BOUND }) => page.evaluate(([state, extra]) => (globalThis as unknown as { mount(s: unknown, e: unknown): void }).mount(state, extra), [state, extra] as const);
  const so = <T,>(fn: string, ...args: unknown[]) => page.evaluate(([fn, args]) => (globalThis as unknown as { so: Record<string, (...a: unknown[]) => unknown> }).so[fn as string](...(args as unknown[])), [fn, args] as const) as Promise<T>;
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const draftIs = (value: boolean) => page.waitForFunction((value) => (globalThis as unknown as { so: { draft(): unknown } }).so.draft() === value, value);
  const said = (text: string) => page.waitForFunction((text) => (globalThis as unknown as { so: { toasts(): Array<{ text: string }> } }).so.toasts().some((t) => t.text === text), text);
  const toasts = () => so<Array<{ text: string; action: string | null }>>('toasts');

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.stack ?? e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>` })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context.close();
    expect(errors).toEqual([]);
  });

  it('says Publish updates the bound site, then publishes the post and the site', async () => {
    await mount(site());
    expect((await hoverTip(page, button('Publish post'))).state).toBe('Publishes the post and updates test-studio.netlify.app now, with every saved change to the site');
    await button('Publish post').click();
    await draftIs(false);
    await said('Published: updating test-studio.netlify.app.');
    await page.waitForFunction(() => (globalThis as unknown as { so: { publishes(): number } }).so.publishes() === 1);
    // The entry's change was saved first, as its own edit.
    expect(await so('batches')).toHaveLength(1);
  });

  it('says Move to drafts updates the bound site, then saves the draft and publishes the site', async () => {
    await mount(site({ draft: false }));
    expect((await hoverTip(page, button('Move to drafts'))).state).toBe('Takes the post off the website and updates test-studio.netlify.app now, with every saved change to the site');
    await button('Move to drafts').click();
    await draftIs(true);
    await said('Moved to drafts: updating test-studio.netlify.app.');
    await page.waitForFunction(() => (globalThis as unknown as { so: { publishes(): number } }).so.publishes() === 1);
  });

  it('never publishes the site while the setting is off, and offers it on the notice Publish gives', async () => {
    await mount(site({ on: false }));
    await button('Publish post').click();
    await draftIs(false);
    expect((await hoverTip(page, button('Move to drafts'))).state).toBe('Takes the post off the website at the next export and keeps it as a draft');
    await said('Published: it is on the website from the next export.');
    expect((await toasts()).find((t) => t.text.startsWith('Published:'))?.action).toBe('Update live site on publish…');
    expect(await so('publishes')).toBe(0);
    // Moved back to drafts: the export's words, and still no publish.
    await button('Move to drafts').click();
    await draftIs(true);
    expect(await so('publishes')).toBe(0);
  });

  it('never publishes the site with no host bound, and offers nothing', async () => {
    await mount(site(), {});
    await button('Publish post').click();
    await draftIs(false);
    await said('Published: it is on the website from the next export.');
    expect((await toasts()).find((t) => t.text.startsWith('Published:'))?.action).toBeNull();
    expect(await so('publishes')).toBe(0);
  });

  it('never joins a publish already under way, and keeps the entry’s change', async () => {
    await page.evaluate(() => ((globalThis as unknown as { hold: boolean }).hold = true));
    await mount(site());
    await button('Publish post').click();
    await draftIs(false);
    await page.waitForFunction(() => (globalThis as unknown as { so: { run(): unknown } }).so.run() === 'toolbar');
    await button('Move to drafts').click();
    await draftIs(true);
    await said('Moved to drafts. test-studio.netlify.app is being published already, so publish changes again once that finishes to update it.');
    expect(await so('publishes')).toBe(1);
  });

  it('never publishes the site as the author types in a published post', async () => {
    await mount(site({ draft: false }));
    const title = page.getByRole('textbox', { name: 'Post title' });
    await title.fill('Spring classes, now booking');
    await title.press('Tab');
    await page.waitForFunction(() => (globalThis as unknown as { so: { title(): string } }).so.title() === 'Spring classes, now booking');
    expect(await so('publishes')).toBe(0);
  });

  it('updates nothing from a project opened read-only, a live session’s copy, or one with no host', async () => {
    await mount(site());
    expect(await so('binding')).toBe(TARGET.bindingId);
    await so('snap', { readOnly: { reason: 'Another app has it open.' } });
    expect(await so('binding')).toBeNull();
    await so('snap', { readOnly: null, workspaceKey: 'remote:join-1' });
    expect(await so('binding')).toBeNull();
    await so('snap', { workspaceKey: 'w', publishStatus: undefined });
    expect(await so('binding')).toBeNull();
    await so('snap', { publishStatus: BOUND, state: site({ on: false }) });
    expect(await so('binding')).toBeNull();
  });
});
