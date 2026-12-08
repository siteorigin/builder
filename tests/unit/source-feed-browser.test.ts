/**
 * A blog or news feed in Connect external source (#4557): a Test of a website's address lists the feeds its page names,
 * choosing one puts its address in the website's place for the next Test, and how many items it keeps and where its
 * addresses come from are saved with it. The real dialog runs in a real browser.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://source-feed.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SourceDialog } from ${renderer('panels/SourceDialog')};`,
  `import { useStore } from ${renderer('store')};`,
  "flushSync(() => useStore.setState({ screen: 'editor', snapshot: { dir: '/projects/site', state: window.__project, revision: 1, workspaceKey: 'w1', conflicts: [], diagnostics: [] } }));",
  // Closing takes the dialog away, as the editor does; __reopen opens a new one, as opening the source's settings again does.
  "const root = createRoot(document.getElementById('root'));",
  'let opened = 0;',
  "const show = () => flushSync(() => root.render(h(SourceDialog, { key: ++opened, collectionId: 'posts', draft: window.__draft, onClose: () => { window.__closed = (window.__closed || 0) + 1; flushSync(() => root.render(null)); } })));",
  'window.__reopen = show;',
  'window.__store = useStore;',
  'show();'
].join('\n');

/** The preload bridge: a Test answers with `window.__results` and a Save with `window.__saves`, one per call, and every other call answers nothing. */
const BRIDGE = `
  window.__results = [];
  window.__saves = [];
  window.__drafts = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'project.testSource' && window.__drafts.push(args[0]), Promise.resolve(path === 'project.sourceSecretNames' ? [] : path === 'project.testSource' ? window.__results.shift() : path === 'project.saveSource' ? window.__saves.shift() : path === 'on' ? () => {} : undefined))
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
        name: 'source-feed',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The source dialog did not bundle');
  return chunk.code;
}

const WEBSITE = 'https://blog.example.com/';
const CHOICE = {
  page: WEBSITE,
  feeds: [
    { url: 'https://blog.example.com/feed/', format: 'rss', title: 'Posts' },
    { url: 'https://blog.example.com/comments/feed/', format: 'rss', title: 'Comments' },
    { url: 'https://feeds.example.net/blog.atom', format: 'atom' }
  ]
};
const website = {
  ok: false,
  code: 'invalid',
  message:
    '“Posts source” could not be tested: the address is a website, not a feed: its page names 3 feeds. Choose one in the source’s settings.',
  feeds: CHOICE
};
const passed = { ok: true, raw: [], records: [], total: 3, created: 3, updated: 0, unchanged: 0, unpublished: 0, removed: 0, kept: 0 };

describe.skipIf(!browserInstalled)('a blog or news feed in Connect external source (#4557)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let page: Page;
  let script = '';
  const errors: string[] = [];
  const state = run(createStarterState('blank', 'Test Studio', false), {
    type: 'collection.create',
    collectionId: 'posts',
    name: 'Posts',
    route: '/posts/'
  });
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

  beforeAll(async () => {
    const [bundled, launched] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
    script = bundled;
    browser = launched;
  }, 120_000);
  beforeEach(async () => {
    errors.length = 0;
    await page?.close();
    page = await browser.newPage();
    page.setDefaultTimeout(5_000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.__project=${json(state)};${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.getByLabel('Kind of source').selectOption({ label: 'Blog or news feed (RSS/Atom)' });
  });
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  const answer = (...results: unknown[]) =>
    page.evaluate((r) => ((globalThis as unknown as { __results: unknown[] }).__results = r), results);
  const drafts = () => page.evaluate(() => (globalThis as unknown as { __drafts: Array<{ config: Record<string, unknown> }> }).__drafts);
  const testOnce = async () => {
    await page.getByTestId('source-test').click();
    await expect.poll(() => page.getByTestId('source-test').isEnabled()).toBe(true);
  };
  const address = () => page.getByLabel('Feed or website address', { exact: true });

  it('lists a website’s feeds, and tests the one chosen in its place', async () => {
    await address().fill(WEBSITE);
    await answer(website, passed);
    await testOnce();
    const feeds = page.getByTestId('source-feeds');
    await expect.poll(() => feeds.isVisible()).toBe(true);
    const text = (await feeds.textContent()) ?? '';
    for (const words of ['names 3 feeds', 'Posts', 'Comments', 'Atom feed', 'https://feeds.example.net/blog.atom'])
      expect(text).toContain(words);
    await page.getByRole('button', { name: 'Use Comments' }).click();
    expect(await address().inputValue()).toBe('https://blog.example.com/comments/feed/');
    // Focus goes to the address, not back to the top of the dialog.
    await expect
      .poll(() =>
        address().evaluate((el) => (el as unknown as { ownerDocument: { activeElement: unknown } }).ownerDocument.activeElement === el)
      )
      .toBe(true);
    // Chosen, the list goes: it was the website's.
    expect(await feeds.count()).toBe(0);
    await page.getByLabel('Maximum items per sync').fill('25');
    await page.getByLabel('Address of new entries').selectOption({ label: 'From its title' });
    await testOnce();
    expect((await drafts()).map((d) => d.config)).toEqual([
      { url: WEBSITE },
      { url: 'https://blog.example.com/comments/feed/', maxItems: 25, slugFrom: 'title' }
    ]);
    expect(errors).toEqual([]);
  });
});
