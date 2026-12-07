/**
 * The Pages sidebar's Collections for a guest in another computer's live session (#2190), in a real browser: layouts
 * and collection settings are the host's, so a guest is told so and offered only View index.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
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
  const collection = (name: string, route: string, pages?: { detail?: boolean; archive?: boolean }) => ({
    settings: { name, route, fields: [], pages },
    entries: {},
    template: null
  });
  state.collections = {
    news: collection('News', '/news'),
    team: collection('Team', '/team', { archive: false }),
    quotes: collection('Quotes', '/quotes', { detail: false })
  } as unknown as ProjectState['collections'];
  return state;
}

describe.skipIf(!browserInstalled)('the Pages sidebar’s collections for a live session’s guest (#2190)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const state = project();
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

  /** `own`: admitted to a session while this computer's own project is the one shown. */
  const load = async (role: Role, own = false) => {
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
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(state)}; window.__packs = ${json(listThemes())}; window.__role = ${json(role)}; window.__own = ${own};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('.pages-collections').waitFor();
  };
  const rows = () => page.locator('.pages-collection-name').allTextContents();
  const buttons = async () =>
    Promise.all(
      (await page.locator('.pages-collections .pages-collection button').all()).map(
        async (b) => (await b.getAttribute('aria-label')) ?? (await b.innerText()).trim()
      )
    );
  const NOTE = 'Only the host can change collection layouts and settings.';

  it.each(['collaborator', 'viewer', 'copy-editor'] as const)('offers a %s no layout or settings, and says why', async (role) => {
    await load(role);
    expect(await rows()).toEqual(['News', 'Quotes', 'Team']);
    expect(await buttons()).toEqual(['View index of News']);
    expect(await page.locator('.pages-collection-route', { hasText: 'lists only' }).count()).toBe(1);
    expect(await page.locator('.pages-collections').getByText(NOTE).count()).toBe(1);
    expect(await page.locator('.pages-collections :is(input, select, textarea)').count()).toBe(0);
  });

  it('shows a guest the index in Preview', async () => {
    await load('viewer');
    expect(await page.evaluate('window.__mode()')).toBe('edit');
    await page.getByRole('button', { name: 'View index of News' }).click();
    expect(await page.evaluate('window.__mode()')).toBe('preview');
    // With no canvas here, the visit waits for the preview and says so.
    await page.waitForFunction('window.__toasts().length > 0');
    expect(await page.evaluate('window.__asked')).toBe('/news');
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
});
