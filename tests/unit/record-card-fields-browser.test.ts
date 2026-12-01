/**
 * A record's excerpt and featured image (#2745): its cards and page are made of them, so they stand in its form, in
 * view without opening Publishing, which keeps the dates, address and author. An article keeps them in its details.
 * The real writer and store run in a real browser, over a stand-in for the preload bridge.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://record-card-fields.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostWriter } from ${src('renderer/src/panels/PostWriter')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  // `copyEditor`: admitted to a host\u2019s live session to change words only (#2187).
  'window.mount = (state, collectionId, entryId, copyEditor) => {',
  "  const remote = copyEditor ? { phase: 'admitted', joinId: 'join-1', role: 'copy-editor', projectName: 'Acme', participants: [] } : { phase: 'idle', ended: null };",
  "  const readOnly = copyEditor ? { reason: 'You edit words and pictures.', copyOnly: { props: {}, paused: false } } : null;",
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', remote, snapshot: { workspaceKey: copyEditor ? 'remote:join-1' : 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: { collectionId, entryId }, postView: 'write'",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h('div', { id: 'writer' }, h(PostWriter, { hidden: false }))));",
  '};'
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => (path === 'on' ? () => {} : Promise.resolve(undefined))
  });
  window.builder = any('');
`;

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'record-card-fields',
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

/** A Services record without text or pages, and a post. */
const site = (): ProjectState =>
  run(
    createStarterState('blank', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'services', kind: 'structured', singularName: 'Service', hasBody: false, pages: { detail: false, archive: false }, fields: { icon: { type: 'string', label: 'Card icon' } } },
    { type: 'entry.create', collectionId: 'services', entryId: 'en_audit', title: 'Water-use review', publishedAt: '2026-01-10', draft: false, excerpt: '45-minute visit, R500.' },
    { type: 'entry.create', collectionId: 'services', entryId: 'en_bare', title: 'Leak check', publishedAt: '2026-01-10', draft: false },
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_spring', title: 'Spring classes', publishedAt: '2026-01-10', draft: false }
  );

describe.skipIf(!browserInstalled)('a record’s excerpt and featured image (#2745)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  const mount = (collectionId: string, entryId: string, copyEditor = false) =>
    page.evaluate(([state, c, e, g]) => (globalThis as unknown as { mount(s: unknown, c: unknown, e: unknown, g: unknown): void }).mount(state, c, e, g), [site(), collectionId, entryId, copyEditor] as const);
  const choose = () => image().getByRole('button', { includeHidden: true }).first();
  const excerpt = () => page.locator('[data-entry-field="excerpt"] textarea');
  const image = () => page.getByRole('group', { name: 'Featured image', includeHidden: true });
  const details = () => page.locator('.post-details:not(.post-seo, .post-translations)');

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
    page.on('pageerror', (e) => errors.push(e.message));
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

  it('stand in the record’s form, once each, with Publishing closed', async () => {
    await mount('services', 'en_audit');
    expect(await details().locator('.section-head').getAttribute('aria-expanded')).toBe('false');
    expect(await excerpt().count()).toBe(1);
    expect(await excerpt().isVisible()).toBe(true);
    expect(await excerpt().inputValue()).toBe('45-minute visit, R500.');
    expect(await image().count()).toBe(1);
    expect(await image().isVisible()).toBe(true);
    expect(await details().locator('[data-entry-field="excerpt"]').count()).toBe(0);
  });

  it('are there to fill in on a record that has neither yet', async () => {
    await mount('services', 'en_bare');
    expect(await excerpt().isVisible()).toBe(true);
    expect(await excerpt().inputValue()).toBe('');
    expect(await image().isVisible()).toBe(true);
    expect(await choose().isEnabled()).toBe(true);
  });

  it('leave a copy editor the excerpt to write, and not the picture', async () => {
    await mount('services', 'en_audit', true);
    expect(await excerpt().isEnabled()).toBe(true);
    expect(await choose().isDisabled()).toBe(true);
  });

  it('stay in a post’s details', async () => {
    await mount('posts', 'en_spring');
    expect(await excerpt().isVisible()).toBe(false);
    await details().locator('.section-head').click();
    expect(await details().locator('[data-entry-field="excerpt"] textarea').isVisible()).toBe(true);
    expect(await details().getByRole('group', { name: 'Featured image' }).isVisible()).toBe(true);
  });
});
