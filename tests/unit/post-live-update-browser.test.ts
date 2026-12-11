/**
 * Updating the live site from Content (#3068): with a host the project publishes to in one click, the writer says the
 * bound site gets a change the next time the site is published to it, and offers to publish it in its notice, named as
 * the toolbar names that action (Publish changes); the bar says where the post stands there and offers no site publish
 * of its own. Nothing is published until the notice's action is clicked. Without a host it says the next time the site
 * is published; a live session's guest and a read-only opening are offered nothing. The real writer and store run in a
 * real browser, over a stand-in for the preload bridge.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntryDoc, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { image, run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://post-live-update.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostWriter } from ${src('renderer/src/panels/PostWriter')};`,
  `import { ConfirmHost } from ${src('renderer/src/components/ConfirmDialog')};`,
  `import { Toasts } from ${src('renderer/src/components/ui')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { applyOperations } from ${src('pipeline/apply')};`,
  // `extra` goes into the snapshot (its publishing status, a read-only opening, its key); `remote` is the live session.
  'window.mount = (state, extra, remote) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', runtime: { state: 'ready' }, runStatus: null, modal: null, remote: remote ?? { phase: 'idle', ended: null }, snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], conflicts: [], diagnostics: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null, ...extra }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: { collectionId: 'posts', entryId: 'en_spring' }, postView: 'write'",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h(PostWriter, { hidden: false }), h(ConfirmHost), h(Toasts))));",
  '};',
  'window.edit = async (batch) => {',
  '  const s = useStore.getState().snapshot;',
  '  const r = applyOperations(s.state, batch.operations);',
  '  const revision = s.revision + 1;',
  '  useStore.setState({ snapshot: { ...s, state: r.state, revision } });',
  "  return { ok: true, revision, entryId: 'h' + revision, results: r.results };",
  '};',
  'window.so = {',
  '  draft: () => useStore.getState().snapshot.state.collections.posts.entries.en_spring.draft,',
  '  toasts: () => useStore.getState().toasts.map((t) => ({ text: t.text, kind: t.kind, action: t.action?.label ?? null })),',
  '  runAction: (label) => useStore.getState().toasts.find((t) => t.action?.label === label).action.run(),',
  '  publishOpen: () => useStore.getState().publishOpen,',
  '  modal: () => useStore.getState().modal,',
  '  run: () => { const r = useStore.getState().hostingRun; return r ? { busy: r.busy, source: r.source } : null; },',
  '  hostState: (state) => flushSync(() => { const s = useStore.getState().snapshot; useStore.setState({ snapshot: { ...s, publishStatus: { ...s.publishStatus, hostTarget: { ...s.publishStatus.hostTarget, state } } } }); }),',
  // What main says the host lacks of the entries, as it does once a change is saved (#3261 follow-up).
  '  entries: (entries) => flushSync(() => { const s = useStore.getState().snapshot; useStore.setState({ snapshot: { ...s, publishStatus: { ...s.publishStatus, hostTarget: { ...s.publishStatus.hostTarget, entries } } } }); }),',
  '  publishes: () => window.publishes,',
  '  rebind: (bindingId) => flushSync(() => { const s = useStore.getState().snapshot; useStore.setState({ snapshot: { ...s, publishStatus: { ...s.publishStatus, hostTarget: { ...s.publishStatus.hostTarget, bindingId } } } }); })',
  '};'
].join('\n');

const BRIDGE = `
  window.publishes = [];
  // The bound Netlify site, its account connected: Publish changes reads it, checks it and asks main to publish, which
  // stays under way.
  const binding = { id: 'hb_0123456789abcdef01234567', connectionId: 'hc_0123456789abcdef01234567', provider: 'netlify', accountId: 'acc-1', kind: 'site', siteId: 'site-1', siteName: 'bookshop', mode: 'static', receipt: null };
  const connection = { provider: 'netlify', available: true, connected: true, accounts: [{ id: 'hc_0123456789abcdef01234567', name: 'Client Co', method: 'token' }], capabilities: { targets: { site: { modes: ['static', 'full'], env: true, domains: false } } } };
  const answers = {
    'project.apply': (batch) => window.edit(batch),
    'project.snapshot': () => Promise.resolve(null),
    'project.hostingStatus': async () => ({ ok: true, connections: [connection] }),
    'project.hostingBinding': async () => ({ ok: true, binding }),
    'project.hostingEnv': async () => ({ ok: true, variables: [] }),
    'project.publicEnv': async () => ({ ok: true, variables: [] }),
    'project.hostingProductionUrl': async () => ({ ok: true, url: 'https://bookshop.netlify.app/' }),
    'project.staticExportEndpoints': async () => ({ ok: true, routes: [], complete: true }),
    'project.hostingPublish': (r) => (window.publishes.push(r), new Promise(() => {}))
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (answers[path] ? answers[path](...args) : path === 'on' ? () => {} : Promise.resolve(undefined))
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
        name: 'post-live-update',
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

/** An article, a draft unless `patch` says otherwise, with nothing for Publish to ask about. */
function site(patch: Partial<EntryDoc> = {}): ProjectState {
  const s = createStarterState('blank', 'Riverside Studio', false);
  const cover = image('img_cover', { altSuggestion: 'The studio from the river' });
  s.assets.assets[cover.id] = cover;
  // Its Public URL is the site's address, as Publish changes wants it.
  s.site.baseUrl = 'https://bookshop.netlify.app';
  const made = run(
    s,
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_spring',
      title: 'Spring classes',
      publishedAt: '2001-06-01',
      draft: true,
      excerpt: 'Six weeks at the wheel.',
      featuredImage: 'img_cover'
    }
  );
  Object.assign(made.collections.posts.entries.en_spring, patch);
  return made;
}
const SITE_NAME = 'bookshop.netlify.app';
/** Bound to a host, its state there `state`; a Git repository published to last, as main can say alongside it. */
const bound = (state: 'changes' | 'live' | 'never' = 'changes') => ({
  publishStatus: {
    state: 'live',
    by: 'git',
    host: 'GitHub',
    site: 'me/site',
    address: 'https://github.com/me/site',
    hostTarget: { bindingId: 'hb_0123456789abcdef01234567', host: 'Netlify', site: SITE_NAME, provider: 'netlify', state }
  }
});
const PUBLISHED = { draft: false };
const GUEST = { phase: 'admitted', joinId: 'join-1', role: 'collaborator', projectName: 'Acme', participants: [] };

describe.skipIf(!browserInstalled)('updating the live site from Content (#3068)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  const mount = (state: ProjectState, extra: Record<string, unknown> = {}, remote?: unknown) =>
    page.evaluate(
      ([state, extra, remote]) =>
        (globalThis as unknown as { mount(s: unknown, e: unknown, r: unknown): void }).mount(state, extra, remote),
      [state, extra, remote] as const
    );
  const so = <T>(fn: string, ...args: unknown[]) =>
    page.evaluate(
      ([fn, args]) =>
        (globalThis as unknown as { so: Record<string, (...a: unknown[]) => unknown> }).so[fn as string](...(args as unknown[])),
      [fn, args] as const
    ) as Promise<T>;
  // The save state is the app header's; the bar's status says where the post stands, and when a change reaches the website.
  const liveWhen = () => page.getByTestId('post-live').textContent();
  // Move to drafts is behind the bar's More button.
  const moveToDrafts = async () => {
    await page.locator('.post-bar').getByRole('button', { name: 'More post actions' }).click();
    return page.getByRole('menuitem', { name: /^Move to drafts/ });
  };
  // A button of the bar's own that publishes the site: the toolbar's Publish and the notice's action do that, never the bar.
  const liveButton = () => page.locator('.post-bar').getByRole('button', { name: /^(Update live site|Publish changes|Publish)$/ });
  const addToNext = () => page.getByRole('button', { name: 'Add to next publish', exact: true });
  const toasts = () => so<Array<{ text: string; kind: string; action: string | null }>>('toasts');
  const published = () => page.waitForFunction(() => (globalThis as unknown as { so: { draft(): unknown } }).so.draft() === false);

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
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

  it('says the next time the site is published, and offers nothing to update, with no host bound', async () => {
    // Exported from this computer as it is: nothing changed since.
    await mount(site(PUBLISHED), { unexported: null });
    expect(await liveWhen()).toBe(
      'Published. In the website as last published, as it is here. Later changes go out the next time you publish the site.'
    );
    expect(await liveButton().count()).toBe(0);
    await (await moveToDrafts()).click();
    await page.waitForFunction(() => (globalThis as unknown as { so: { draft(): unknown } }).so.draft() === true);
    await addToNext().click();
    await published();
    expect(await toasts()).toEqual([
      {
        text: 'Moved to drafts: it comes off the website the next time you publish the site, with every other saved change.',
        kind: 'success',
        action: null
      },
      {
        text: 'Added to the next publish. It is included the next time you publish the site, with every other saved change.',
        kind: 'success',
        action: null
      }
    ]);
  });

  it('names the bound site and offers Publish changes once a draft is added to the next publish, publishing nothing until it is clicked', async () => {
    await mount(site(), bound('changes'));
    // A draft has nothing to update yet.
    expect(await liveButton().count()).toBe(0);
    await addToNext().click();
    await published();
    expect(await toasts()).toEqual([
      {
        text: `Added to the next publish. It goes live the next time you publish to ${SITE_NAME}, with every other saved change.`,
        kind: 'info',
        action: 'Publish changes'
      }
    ]);
    // Main says the host doesn't have it yet: the bar says it is in the next publish, and offers no site publish of its own.
    await so('entries', { en_spring: 'new' });
    expect(await liveWhen()).toBe(`In next publish. Added: it goes live the next time you publish to ${SITE_NAME}.`);
    expect(await liveButton().count()).toBe(0);
    expect(await so<unknown[]>('publishes')).toEqual([]);
    expect(await so('run')).toBeNull();
    // Still offered well after a passing notice would have gone.
    await page.waitForTimeout(4_500);
    expect((await toasts()).map((t) => t.action)).toEqual(['Publish changes']);
    // The notice's action is the toolbar's Publish changes, shown in the toolbar's popover.
    await page.locator('.toast').getByRole('button', { name: 'Publish changes' }).click();
    expect(await so('publishOpen')).toBe('focus');
    await page.waitForFunction(() => (globalThis as unknown as { so: { publishes(): unknown[] } }).so.publishes().length === 1);
    expect(await so('modal')).toBeNull();
    expect(await so<Array<{ bindingId: string }>>('publishes')).toEqual([
      expect.objectContaining({ bindingId: 'hb_0123456789abcdef01234567' })
    ]);
    // While it is under way neither the bar nor the notice offers a second one: the toolbar shows it.
    expect(await so('run')).toMatchObject({ source: 'toolbar', busy: true });
    expect(await liveButton().count()).toBe(0);
    await expect.poll(async () => (await toasts()).map((t) => t.action)).toEqual([]);
  });

  it('says where a published entry stands on the bound site as the host’s record changes, offering no site publish of its own', async () => {
    await mount(site(PUBLISHED), bound('live'));
    expect(await liveWhen()).toBe(`Live. Live on ${SITE_NAME} as it is here.`);
    expect(await liveButton().count()).toBe(0);
    await so('hostState', 'never');
    expect(await liveWhen()).toBe(`In next publish. Added: it goes live the next time you publish to ${SITE_NAME}.`);
    expect(await liveButton().count()).toBe(0);
    // Saved changes the host doesn't have, this entry's among them: live as it was, its changes waiting.
    await so('hostState', 'changes');
    await so('entries', { en_spring: 'changed' });
    expect(await liveWhen()).toBe(
      `Live, changes waiting. Live on ${SITE_NAME}, as it was. Your changes since go live the next time you publish.`
    );
    await page.getByTestId('post-live').hover();
    await page
      .getByText(`Live on ${SITE_NAME}, as it was. Your changes since go live the next time you publish.`, { exact: true })
      .and(page.locator(':not(.sr-only)'))
      .first()
      .waitFor();
    expect(await liveButton().count()).toBe(0);
    // Others' changes waiting, not this entry's: it is live as it is.
    await so('entries', {});
    expect(await liveWhen()).toBe(`Live. Live on ${SITE_NAME} as it is here.`);
    expect(await so<unknown[]>('publishes')).toEqual([]);
  });

  it('says Move to drafts takes it off the bound site the next time it is published to, and offers Publish changes after it', async () => {
    await mount(site(PUBLISHED), bound('changes'));
    const item = await moveToDrafts();
    expect(await item.textContent()).toContain(`Takes the post off the website the next time you publish to ${SITE_NAME}`);
    await item.click();
    await page.waitForFunction(() => (globalThis as unknown as { so: { draft(): unknown } }).so.draft() === true);
    expect(await toasts()).toEqual([
      {
        text: `Moved to drafts: it comes off the website the next time you publish to ${SITE_NAME}, with every other saved change.`,
        kind: 'info',
        action: 'Publish changes'
      }
    ]);
    // A draft now: the bar offers no site publish of its own.
    expect(await liveButton().count()).toBe(0);
  });

  it('withdraws the notice’s Publish changes once the project is bound to another site, publishing nothing', async () => {
    await mount(site(), bound('changes'));
    await addToNext().click();
    await published();
    const inNotice = page.locator('.toast').getByRole('button', { name: 'Publish changes' });
    await inNotice.waitFor();
    // Pointed at, the notice is kept on screen after the store lets it go: its action goes all the same.
    await page.locator('.toast').first().hover();
    await so('rebind', 'hb_another000000000000000000');
    await inNotice.waitFor({ state: 'detached' });
    expect(await so<unknown[]>('publishes')).toEqual([]);
  });

  it('says on Add to next publish’s tooltip when the post reaches the bound site', async () => {
    await mount(site(), bound('changes'));
    await addToNext().hover();
    await page
      .getByText(`Takes the post out of drafts. It goes live the next time you publish to ${SITE_NAME}, with every other saved change`)
      .waitFor();
  });

  it('says a published entry dated ahead is in the next publish to the bound site', async () => {
    await mount(site({ draft: false, publishedAt: '2099-01-01' }), bound('changes'));
    expect(await page.locator('.post-bar [role="status"].sr-only:not([data-testid="post-live-said"])').innerText()).toBe(
      `This post isn’t a draft, so it is still in the next publish to ${SITE_NAME}, dated January 1, 2099. The date alone holds nothing back: to keep it off the website until a time, set Publish at.`
    );
  });

  it.each([
    ['a read-only opening', { readOnly: { reason: 'Another window has this project open.', canUnlock: false } }, undefined],
    ['a live session’s guest', { workspaceKey: 'remote:join-1' }, GUEST]
  ])('offers no live-site update to %s', async (_, extra, remote) => {
    await mount(site(PUBLISHED), { ...bound('changes'), ...extra }, remote);
    await page.locator('.post-bar-actions').waitFor();
    expect(await liveButton().count()).toBe(0);
  });
});
