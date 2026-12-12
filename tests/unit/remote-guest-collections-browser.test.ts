/**
 * The Pages sidebar's Collections for a guest in another computer's live session (#2190), in a real browser: layouts
 * and collection settings are the host's, so a guest is told so and offered only the page link. Content mode (#5296) holds
 * them back from the author the same way, until design editing is unlocked.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { ProjectState } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://remote-guest-collections.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PagesPanel } from ${renderer('panels/PagesPanel')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { openLayout } from ${renderer('lib/actions')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'const role = window.__role;',
  // Admitted as `role` to the host's project, shown under its remote opening; or the project on this computer.
  "const remote = role ? { phase: 'admitted', joinId: 'join-1', role, projectName: 'Acme', participants: [] } : { phase: 'idle', ended: null };",
  "const readOnly = role === 'viewer' ? { reason: 'You are viewing this live session.' } : role === 'copy-editor' ? { reason: 'You edit words and pictures.', copyOnly: { paused: false } } : null;",
  "const snapshot = { state: window.__project, revision: 1, dir: '/acme', workspaceKey: role && !window.__own ? 'remote:join-1' : 'w1', conflicts: [], recentExports: [], savedCopies: [], assetUsage: {}, diagnostics: [], readOnly };",
  "flushSync(() => useStore.setState({ screen: 'editor', remote, snapshot, pageId: window.__project.site.homePageId, modal: null }));",
  'window.__mode = () => useStore.getState().mode;',
  'window.__toasts = () => useStore.getState().toasts.map((t) => t.text);',
  'window.__openLayout = openLayout;',
  'window.__templateMode = () => useStore.getState().templateMode;',
  // Content mode turned on or off, as saving the project's editing mode does.
  'window.__setEditingMode = (editingMode) => useStore.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, manifest: { ...s.snapshot.state.manifest, editingMode } } } }));',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(PagesPanel)));"
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'project.previewRouteReady' && (window.__asked = args[0]), any(''))
  });
  window.builder = any('');
`;

async function bundle(): Promise<{ script: string; styles: string }> {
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
        name: 'remote-guest-collections',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the Pages panel did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

type Role = 'collaborator' | 'viewer' | 'copy-editor' | null;

/** One collection of each shape: with an index, with entry pages only, and shown in lists only. */
function project(): ProjectState {
  const state = createStarterState('business', 'Acme', false);
  return applyOperations(state, [
    { type: 'collection.create', collectionId: 'news', name: 'News', route: '/news/' },
    { type: 'collection.create', collectionId: 'team', name: 'Team', route: '/team/', pages: { detail: true, archive: false } },
    { type: 'collection.create', collectionId: 'quotes', name: 'Quotes', pages: { detail: false, archive: false } }
  ]).state;
}

describe.skipIf(!browserInstalled)('the Pages sidebar’s collections for a live session’s guest (#2190)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const state = project();
  /** In Content mode, and connected to a store, so its templates show too. */
  const inContentMode: ProjectState = {
    ...state,
    manifest: { ...state.manifest, editingMode: 'content' },
    site: {
      ...state.site,
      shopify: { connectionId: 'demo', provider: 'shopify', mode: 'mock', shopDomain: 'mock.shop', apiVersion: '2026-10' }
    }
  } as ProjectState;
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  /** `own`: admitted to a session while this computer's own project is the one shown. `content`: in Content mode. */
  const load = async (role: Role, own = false, content = false) => {
    page = await (await browser.newContext({ viewport: { width: 320, height: 900 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // Index settings left open on this project by an earlier visit.
    await page.addInitScript(() => localStorage.setItem('pages-collection-index:/acme', 'news'));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(content ? inContentMode : state)}; window.__packs = ${json(listThemes())}; window.__role = ${json(role)}; window.__own = ${own};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.getByRole('region', { name: 'Collections' }).waitFor();
  };
  const rows = () => page.locator('.pages-collection-name').allTextContents();
  const buttons = async () =>
    Promise.all(
      (await page.locator('.pages-collections .pages-collection button').all()).map(
        async (b) => (await b.getAttribute('aria-label')) ?? (await b.innerText()).trim()
      )
    );
  const NOTE = 'Only the host can change collection layouts and settings.';
  const templates = async () =>
    Promise.all((await page.locator('[data-testid^="edit-template-"]').all()).map((b) => b.getAttribute('aria-label')));
  const STOREFRONT_NOTE =
    'The storefront’s templates are part of the site’s design. Content mode protects the site’s design: unlock design editing to change it.';
  const CONTENT_NOTE =
    'Collection layouts and settings are part of the site’s design. Content mode protects the site’s design: unlock design editing to change it.';

  it.each(['collaborator', 'viewer', 'copy-editor'] as const)('offers a %s no layout or settings, and says why', async (role) => {
    await load(role);
    expect(await rows()).toEqual(['News', 'Quotes', 'Team']);
    const listings = page.locator('.pages-list [data-collection-page]');
    expect(await listings.count()).toBe(1);
    expect(await listings.getAttribute('data-collection-page')).toBe('news');
    expect(await buttons()).toEqual(['View News page']);
    expect(await page.locator('.pages-collection-route', { hasText: 'lists only' }).count()).toBe(1);
    expect(await page.locator('.pages-collections').getByText(NOTE).count()).toBe(1);
    expect(await page.locator('.pages-collections :is(input, select, textarea)').count()).toBe(0);
  });

  it('shows a guest the index in Preview', async () => {
    await load('viewer');
    expect(await page.evaluate('window.__mode()')).toBe('edit');
    await page.getByRole('button', { name: 'View News page' }).click();
    expect(await page.evaluate('window.__mode()')).toBe('preview');
    // With no canvas here, the visit waits for the preview and says so.
    await page.waitForFunction('window.__toasts().length > 0');
    expect(await page.evaluate('window.__asked')).toBe('/news/');
    expect(await page.evaluate('window.__toasts()')).toEqual(['The preview is starting: the News index opens in it once it is ready.']);
  });

  it.each([
    ['on this computer', null, false],
    ['for this computer’s project while joined to a session', 'viewer', true]
  ] as const)('offers layouts and settings %s', async (_, role, own) => {
    await load(role, own);
    const offered = await buttons();
    for (const label of [
      'Edit layout of News entries',
      'Index settings of News',
      'Edit layout of Team entries',
      'Collection settings of Team',
      'Collection settings of Quotes'
    ])
      expect(offered).toContain(label);
    // The index settings left open come back open.
    expect(await page.getByRole('group', { name: 'News index' }).count()).toBe(1);
    expect(await page.getByText(NOTE).count()).toBe(0);
  });

  it('offers the author no layout or settings in Content mode, says why, and offers them again once unlocked (#5296)', async () => {
    await load(null, false, true);
    expect(await buttons()).toEqual(['View News page']);
    // The index settings left open stay closed, and nothing in them can be changed.
    expect(await page.getByRole('group', { name: 'News index' }).count()).toBe(0);
    expect(await page.locator('.pages-collections :is(input, select, textarea)').count()).toBe(0);
    expect(await page.getByText(NOTE).count()).toBe(0);
    expect(await page.locator('.pages-collections').getByText(CONTENT_NOTE).count()).toBe(1);
    // The storefront's templates are designs too.
    expect(await templates()).toEqual([]);
    expect(await page.getByTestId('pages-storefront').getByText(STOREFRONT_NOTE).count()).toBe(1);
    // Asked for another way (a link, a command), a layout still waits for design editing, and says why.
    await page.evaluate("window.__openLayout('news')");
    expect(await page.evaluate('window.__templateMode()')).toBeNull();
    expect(await page.evaluate('window.__toasts()')).toEqual([
      'A collection’s layout is part of the site’s design. Content mode protects the site’s design: unlock design editing to change it.'
    ]);
    await page.evaluate("window.__setEditingMode('full')");
    await page.getByRole('button', { name: 'Edit layout of News entries' }).waitFor();
    const offered = await buttons();
    for (const label of ['Index settings of News', 'Collection settings of News', 'Collection settings of Quotes'])
      expect(offered).toContain(label);
    // The index settings remembered open come back with the controls.
    expect(await page.getByRole('group', { name: 'News index' }).count()).toBe(1);
    expect(await page.locator('.pages-collections').getByText(CONTENT_NOTE).count()).toBe(0);
    expect(await templates()).toEqual(['Edit the Product template', 'Edit the Collection template']);
    expect(await page.getByText(STOREFRONT_NOTE).count()).toBe(0);
  });

  it('closes collection settings and index settings that are open when Content mode comes on (#5296)', async () => {
    await load(null);
    // The gear sits past the narrow sidebar's edge here, so it is pressed rather than clicked at a point.
    await page.getByRole('button', { name: 'Collection settings of Team' }).dispatchEvent('click');
    await page.getByRole('dialog').waitFor();
    expect(await page.getByRole('group', { name: 'News index' }).count()).toBe(1);
    await page.evaluate("window.__setEditingMode('content')");
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    expect(await page.getByRole('group', { name: 'News index' }).count()).toBe(0);
    expect(await buttons()).toEqual(['View News page']);
    // Unlocking brings the controls back, never the settings that were closed.
    await page.evaluate("window.__setEditingMode('full')");
    await page.getByRole('button', { name: 'Collection settings of Team' }).waitFor();
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    expect(await page.getByRole('dialog').count()).toBe(0);
  });
});
