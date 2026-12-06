/**
 * Publish the site with each post (#3069): with the project's setting on and a host bound, the writer's Publish post and
 * site and Move to drafts say they publish the site, save the entry's change, then publish the site as Publish changes
 * does, and their notice offers no site publish of its own (#3068). Off, or with no host bound, they never publish it;
 * off with a host bound, Add to next publish's tooltip says how to turn the setting on, and its notice offers the
 * toolbar's Publish changes, which publishes once when clicked. A publish already under way is never joined, and a save
 * as the author types never publishes. The real writer and store run in a real browser, over a stand-in for the preload
 * bridge that records what is asked.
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
  `import { applyOperations } from ${src('pipeline/apply')};`,
  `import { liveBinding } from ${src('renderer/src/lib/publish-posts-live')};`,
  'window.mount = (state, extra) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, conflicts: [], diagnostics: [], readOnly: null, ...extra }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: { collectionId: 'posts', entryId: 'en_spring' }, postView: 'write'",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h(PostWriter, { hidden: false }), h(ConfirmHost))));",
  '};',
  // Main's side of an edit: applied by the engine, the project sent on a revision later. With `window.late`, the reply
  // comes first and the project only once the test delivers it (window.deliver), with whatever else it changes then.
  'window.edit = async (batch) => {',
  '  window.batches.push(batch);',
  '  const s = useStore.getState().snapshot;',
  "  if (batch.expectedRevision !== undefined && batch.expectedRevision !== s.revision) return { ok: false, revision: s.revision, error: { code: 'STALE_REVISION', message: 'The project changed meanwhile.' } };",
  '  const r = applyOperations(s.state, batch.operations);',
  '  const revision = s.revision + 1;',
  '  const send = (patch) => flushSync(() => useStore.setState({ snapshot: { ...useStore.getState().snapshot, state: r.state, revision, ...patch } }));',
  '  if (window.late) window.deliverNow = send;',
  '  else send({});',
  "  return { ok: true, revision, entryId: 'h' + revision, results: r.results };",
  '};',
  'window.so = {',
  '  draft: () => useStore.getState().snapshot.state.collections.posts.entries.en_spring.draft,',
  '  title: () => useStore.getState().snapshot.state.collections.posts.entries.en_spring.title,',
  '  toasts: () => useStore.getState().toasts.map((t) => ({ text: t.text, action: t.action?.label ?? null })),',
  // Each time a publish to the host began (Publish changes reads the host's status first), and each one sent to it.
  "  asked: () => window.calls.filter((p) => p === 'project.hostingStatus').length,",
  '  publishes: () => window.publishes,',
  '  modal: () => useStore.getState().modal?.kind ?? null,',
  '  act: (text) => useStore.getState().toasts.find((t) => t.text === text)?.action?.run(),',
  '  deliver: (patch) => window.deliverNow(patch),',
  '  run: () => useStore.getState().hostingRun?.source ?? null,',
  '  set: (patch) => flushSync(() => useStore.setState(patch)),',
  '  snap: (patch) => flushSync(() => useStore.setState({ snapshot: { ...useStore.getState().snapshot, ...patch } })),',
  '  batches: () => window.batches,',
  '  binding: () => liveBinding(useStore.getState())',
  '};'
].join('\n');

/**
 * Every call is recorded. The host answers as a connected Netlify site would, and a publish sent to it is held there;
 * while `window.hold` says so, the host's status is held instead, so the publish stays under way before it is sent.
 */
const BRIDGE = `
  window.batches = [];
  window.calls = [];
  window.publishes = [];
  window.hold = false;
  window.late = false;
  const binding = { id: 'hb_0123456789abcdef01234567', connectionId: 'hc_0123456789abcdef01234567', provider: 'netlify', accountId: 'acc-1', kind: 'site', siteId: 'site-1', siteName: 'test-studio', mode: 'static', receipt: null };
  const answers = {
    'project.apply': (batch) => window.edit(batch),
    'project.snapshot': () => Promise.resolve(null),
    'project.hostingStatus': () => (window.hold ? new Promise(() => {}) : Promise.resolve({ ok: true, connections: [{ provider: 'netlify', available: true, connected: true, accounts: [{ id: 'hc_0123456789abcdef01234567', name: 'Studio', method: 'token' }], capabilities: { targets: { site: { modes: ['static'], env: false, domains: false } } } }] })),
    'project.hostingBinding': () => Promise.resolve({ ok: true, binding }),
    'project.staticExportEndpoints': () => Promise.resolve({ ok: true, routes: [], complete: true }),
    // None of the site's public variables (#3041) is declared, so none stops a static publish.
    'project.publicEnv': () => Promise.resolve({ ok: true, variables: [] }),
    'project.hostingProductionUrl': () => Promise.resolve({ ok: true, url: 'https://test-studio.netlify.app/' }),
    'project.hostingPublish': (request) => new Promise(() => void window.publishes.push(request))
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (window.calls.push(path), answers[path] ? answers[path](...args) : path === 'on' ? () => {} : Promise.resolve(undefined))
  });
  window.builder = any('');
`;

const TARGET = {
  bindingId: 'hb_0123456789abcdef01234567',
  host: 'Netlify',
  site: 'test-studio.netlify.app',
  provider: 'netlify',
  state: 'changes',
  publishedAt: '2026-11-30T09:00:00.000Z'
};
const BOUND = {
  state: 'changes',
  by: 'host',
  host: 'Netlify',
  site: 'test-studio.netlify.app',
  address: 'https://test-studio.netlify.app/',
  hostTarget: TARGET,
  publishedAt: '2026-11-30T09:00:00.000Z'
};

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
        name: 'publish-posts-live',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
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
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_spring',
      title: 'Spring classes',
      publishedAt: '2001-06-01',
      draft,
      excerpt: 'Six weeks at the wheel.',
      featuredImage: 'img_cover',
      body: ['Six weeks at the wheel.']
    }
  );
  // Its Public URL is the address the host serves it at, so nothing stops a publish there.
  made.site.baseUrl = 'https://test-studio.netlify.app/';
  return on ? { ...made, manifest: { ...made.manifest, publishPostsLive: true } } : made;
}

describe.skipIf(!browserInstalled)('updating the live site when publishing posts (#3069)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  const mount = (state: ProjectState, extra: Record<string, unknown> = { publishStatus: BOUND }) =>
    page.evaluate(([state, extra]) => (globalThis as unknown as { mount(s: unknown, e: unknown): void }).mount(state, extra), [
      state,
      extra
    ] as const);
  const so = <T>(fn: string, ...args: unknown[]) =>
    page.evaluate(
      ([fn, args]) =>
        (globalThis as unknown as { so: Record<string, (...a: unknown[]) => unknown> }).so[fn as string](...(args as unknown[])),
      [fn, args] as const
    ) as Promise<T>;
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  /** Move to drafts, behind the writer bar's More button: its item, with what it does under its name. */
  const moveItem = async () => {
    await page.locator('.post-bar').getByRole('button', { name: 'More post actions' }).click();
    return page.getByRole('menuitem', { name: /^Move to drafts/ });
  };
  const moveToDrafts = async () => {
    await (await moveItem()).focus();
    await page.keyboard.press('Enter');
  };
  const draftIs = (value: boolean) =>
    page.waitForFunction((value) => (globalThis as unknown as { so: { draft(): unknown } }).so.draft() === value, value);
  const said = (text: string) =>
    page.waitForFunction(
      (text) => (globalThis as unknown as { so: { toasts(): Array<{ text: string }> } }).so.toasts().some((t) => t.text === text),
      text
    );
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
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context.close();
    expect(errors).toEqual([]);
  });

  const sent = (n: number) =>
    page.waitForFunction((n) => (globalThis as unknown as { so: { publishes(): unknown[] } }).so.publishes().length === n, n);
  const publishes = () => so<Array<{ checked?: number; bindingId: string }>>('publishes');

  it('says Publish post and site publishes the bound site, then publishes the site once the post is out of drafts', async () => {
    await mount(site());
    expect((await hoverTip(page, button('Publish post and site'))).state).toBe(
      'Publishes the site to test-studio.netlify.app now, with this post and every other saved change'
    );
    await page.evaluate(() => ((globalThis as unknown as { late: boolean }).late = true));
    await button('Publish post and site').click();
    await page.waitForFunction(() => (globalThis as unknown as { batches: unknown[] }).batches.length === 1);
    // Saved, but not shown yet: nothing is published from a project that doesn't have the post published in it.
    await page.waitForTimeout(150);
    expect(await so('asked')).toBe(0);
    await so('deliver', {});
    await draftIs(false);
    await said('Publishing the site to test-studio.netlify.app, with this post.');
    await sent(1);
    // To the site the bar named, built from the revision the post was published at.
    expect(await publishes()).toMatchObject([{ bindingId: TARGET.bindingId, checked: 2 }]);
    // Already publishing: no notice offers to publish the site for the same change (#3068).
    expect((await toasts()).map((t) => t.action)).toEqual([null]);
    expect(await so('run')).toBe('toolbar');
    expect(await so('batches')).toHaveLength(1);
  });

  it('says Move to drafts publishes the bound site, asks first, then saves the draft and publishes the site', async () => {
    await mount(site({ draft: false }));
    expect(await (await moveItem()).textContent()).toContain(
      'Takes the post off the website and publishes the site to test-studio.netlify.app now'
    );
    await page.keyboard.press('Escape');
    await moveToDrafts();
    // It sends every other saved change too, so it asks first: nothing is saved until it is answered.
    const ask = page.getByRole('dialog', { name: 'Move this post to drafts and publish the site?' });
    await ask.getByText('It comes off test-studio.netlify.app now. Publishing the site sends every other saved change too.').waitFor();
    expect(await so('batches')).toEqual([]);
    await ask.getByRole('button', { name: 'Move and publish' }).click();
    await draftIs(true);
    await said('Moved to drafts: publishing the site to test-studio.netlify.app.');
    await sent(1);
    expect(await publishes()).toMatchObject([{ bindingId: TARGET.bindingId, checked: 2 }]);
  });

  it('publishes nothing once the host is no longer bound by the time the post is shown published', async () => {
    await mount(site());
    await page.evaluate(() => ((globalThis as unknown as { late: boolean }).late = true));
    await button('Publish post and site').click();
    await page.waitForFunction(() => (globalThis as unknown as { batches: unknown[] }).batches.length === 1);
    await so('deliver', { publishStatus: undefined });
    await draftIs(false);
    await said('Added to the next publish. It is included the next time you publish the site, with every other saved change.');
    expect(await so('asked')).toBe(0);
    expect(await so('modal')).toBeNull();
  });

  it('saves the post and opens the Publish dialog at what stops the site being published, saying it is not updated yet', async () => {
    await mount(site(), { publishStatus: BOUND, conflicts: [{ path: 'siteorigin/site.json' }] });
    await button('Publish post and site').click();
    await draftIs(false);
    await said('Taken out of drafts. The site isn’t published to test-studio.netlify.app yet: see what the Publish dialog asks first.');
    expect(await so('modal')).toBe('export');
    expect(await publishes()).toEqual([]);
  });

  it('never publishes the site while the setting is off, says how to turn it on, and publishes once from the notice', async () => {
    await mount(site({ on: false }));
    expect((await hoverTip(page, button('Add to next publish'))).state).toBe(
      'Takes the post out of drafts. It goes live the next time you publish to test-studio.netlify.app, with every other saved change. To publish the site in the same click, turn on Publish the site with each post in Site settings › Project.'
    );
    await button('Add to next publish').click();
    await draftIs(false);
    expect(await (await moveItem()).textContent()).toContain(
      'Takes the post off the website the next time you publish to test-studio.netlify.app'
    );
    await page.keyboard.press('Escape');
    const added =
      'Added to the next publish. It goes live the next time you publish to test-studio.netlify.app, with every other saved change.';
    await said(added);
    // The notice's action is the toolbar's Publish changes (#3068): nothing is published until it is clicked, then once.
    expect((await toasts()).find((t) => t.text === added)?.action).toBe('Publish changes');
    expect(await so('asked')).toBe(0);
    expect(await so('modal')).toBeNull();
    await so('act', added);
    await sent(1);
    expect(await publishes()).toMatchObject([{ bindingId: TARGET.bindingId }]);
  });

  it('never publishes the site with no host bound, and offers nothing', async () => {
    await mount(site(), {});
    await button('Add to next publish').click();
    await draftIs(false);
    await said('Added to the next publish. It is included the next time you publish the site, with every other saved change.');
    expect((await toasts()).find((t) => t.text.startsWith('Added to the next publish.'))?.action).toBeNull();
    expect(await so('asked')).toBe(0);
    expect(await so('modal')).toBeNull();
  });

  it('never joins a publish of the project already under way, and keeps the entry’s change', async () => {
    await page.evaluate(() => ((globalThis as unknown as { hold: boolean }).hold = true));
    await mount(site());
    await button('Publish post and site').click();
    await draftIs(false);
    await page.waitForFunction(() => (globalThis as unknown as { so: { run(): unknown } }).so.run() === 'toolbar');
    // The publish under way started before this change: it is saved, said to wait for the next publish, and not joined.
    await moveToDrafts();
    await draftIs(true);
    const moved =
      'Moved to drafts: it comes off the website the next time you publish to test-studio.netlify.app, with every other saved change.';
    await said(moved);
    expect(await so('asked')).toBe(1);
    // Its notice's Publish changes, clicked while that publish runs, says it doesn't carry the change, and starts none.
    expect((await toasts()).find((t) => t.text === moved)?.action).toBe('Publish changes');
    await so('act', moved);
    await said('A publish already under way doesn’t include this change. Publish again once it finishes.');
    expect(await so('asked')).toBe(1);
  });

  it('never publishes the site as the author types in a published post', async () => {
    await mount(site({ draft: false }));
    const title = page.getByRole('textbox', { name: 'Post title' });
    await title.fill('Spring classes, now booking');
    await title.press('Tab');
    await page.waitForFunction(() => (globalThis as unknown as { so: { title(): string } }).so.title() === 'Spring classes, now booking');
    expect(await so('asked')).toBe(0);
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
