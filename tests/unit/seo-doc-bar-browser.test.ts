/**
 * A post in the SEO view at a 1200x780 window (#5234), in the real view, store and stylesheets in a real browser: the
 * view is 844px wide, the bar keeps the post's address readable beside Open in editor, Visibility settings and Close,
 * and the Search title wraps, so a 68 character title reads whole in the narrow settings column and still saves as
 * one line.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { assetUsages } from '@pipeline/apply';
import { run, seoSite } from './fixtures/seo-site';
// Bundled into the browser fixture below; imported statically too so `vitest --changed` selects this test.
import '../../src/renderer/src/panels/SeoView.css?raw';
import '../../src/renderer/src/panels/SeoView.tsx?raw';
import '../../src/renderer/src/panels/PostSearchFields.tsx?raw';
import '../../src/renderer/src/panels/PropEditors.css?raw';
import '../../src/renderer/src/styles/index.css?raw';
import '../../src/renderer/src/styles/primitives.css?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://seo-doc-bar.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const TITLE = 'Three questions to ask before you plan a kitchen';
const SEO_TITLE = 'Three questions to ask before you plan a kitchen with Riverside Studio';

const ENTRY = [
  `import ${src('renderer/src/styles/index.css')};`,
  `import ${src('renderer/src/panels/PropEditors.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SeoView } from ${src('renderer/src/panels/SeoView')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  'window.mount = (state, assetUsage, width, subject) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'seo', seoSubject: subject",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(",
  "    h('div', { className: 'seo-view-holder', style: { position: 'relative', width: `${width}px`, height: '780px' } }, h(SeoView, { shown: true }))",
  '  ));',
  '};'
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => (path === 'on' ? () => {} : Promise.resolve(undefined))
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
        name: 'seo-doc-bar',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('The view did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

function journalPost(): ProjectState {
  return run(
    seoSite().state,
    { type: 'collection.create', collectionId: 'journal', name: 'Journal', route: '/journal/' } as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'journal',
      entryId: 'en_kitchen',
      title: TITLE,
      publishedAt: '2026-04-01',
      draft: false,
      excerpt: 'Before the first sketch: how you cook, what you store and where the light falls.'
    } as EditOperation,
    { type: 'entry.update', collectionId: 'journal', entryId: 'en_kitchen', seoTitle: SEO_TITLE } as EditOperation,
    { type: 'page.update', pageId: 'pg_services', seoTitle: SEO_TITLE } as EditOperation
  );
}

describe.skipIf(!browserInstalled)('a post in the SEO view at a 1200px window (#5234)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let styles: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    const [built, launched] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
    script = built.script;
    styles = built.styles;
    browser = launched;
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1200, height: 780 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${styles}</style><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const POST = { kind: 'entry', collectionId: 'journal', entryId: 'en_kitchen' };
  async function mount(width = 844, subject: Record<string, string> = POST) {
    const state = journalPost();
    await page.evaluate(
      ([s, u, w, d]) => (globalThis as unknown as { mount(s: unknown, u: unknown, w: number, d: unknown): void }).mount(s, u, w, d),
      [state as unknown, assetUsages(state), width, subject] as const
    );
    await page.locator('.seo-bar .seo-edit').waitFor();
  }

  /** How wide an element is drawn, and how much of its text is cut off. */
  const box = (selector: string) =>
    page.locator(selector).evaluate((el) => {
      const e = el as unknown as { clientWidth: number; scrollWidth: number; clientHeight: number; scrollHeight: number };
      return { width: e.clientWidth, cut: e.scrollWidth - e.clientWidth, height: e.clientHeight, hidden: e.scrollHeight - e.clientHeight };
    });

  it('keeps the address readable at an 844px view, with a short Close and the bar inside the view', async () => {
    await mount();
    expect(await page.locator('.seo-view').evaluate((el) => (el as unknown as { clientWidth: number }).clientWidth)).toBe(844);
    const address = await box('.seo-bar .seo-address');
    // Wide enough to tell the post from its neighbours: past /journal/ into the slug (it was 66px, "/journ…").
    expect(address.width, `address ${address.width}px`).toBeGreaterThanOrEqual(160);
    // The post's name gives up no more than a word or two for it.
    const title = await box('.seo-bar .seo-title');
    expect(title.width, `title ${title.width}px of ${title.width + title.cut}px`).toBeGreaterThanOrEqual(240);
    const bar = await box('.seo-bar');
    expect(bar.cut).toBe(0);
    // Close says Close, as Content and Site settings do, and is still named for the view it leaves.
    const close = page.getByRole('button', { name: 'Close SEO view' });
    expect(await close.innerText()).toBe('Close');
    // Open in editor keeps its words; Overview and Visibility settings give way to their arrow and icon, names intact.
    expect(await page.locator('.seo-bar .seo-edit').innerText()).toBe('Open in editor');
    const visibility = page.getByRole('button', { name: 'Visibility settings' });
    expect(await visibility.locator('.seo-leave-words').evaluate((el) => el.getBoundingClientRect().width)).toBeLessThanOrEqual(1);
    expect(
      await page
        .getByRole('button', { name: 'Back to overview' })
        .locator('.seo-back-words')
        .evaluate((el) => el.getBoundingClientRect().width)
    ).toBeLessThanOrEqual(1);
  });

  // Narrower and wider than the issue's view: the bar never runs past its edge, and the address shows until 640px.
  for (const width of [660, 760, 900, 1000, 1100])
    it(`keeps the bar inside a ${width}px view`, async () => {
      await mount(width);
      expect((await box('.seo-bar')).cut).toBe(0);
      expect((await box('.seo-bar .seo-address')).width).toBeGreaterThanOrEqual(Math.min(150, width * 0.2 - 1));
      expect((await box('.seo-bar .seo-title')).width).toBeGreaterThanOrEqual(120);
    });

  it('shows Overview and Visibility settings in words where the view has room for them', async () => {
    await mount(1200);
    expect(
      await page.locator('.seo-bar .seo-visibility .seo-leave-words').evaluate((el) => el.getBoundingClientRect().width)
    ).toBeGreaterThan(40);
    expect(await page.locator('.seo-bar .seo-back-words').evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(40);
  });

  for (const [kind, subject] of [
    ['post', POST],
    ['page', { kind: 'page', pageId: 'pg_services' }]
  ] as const)
    it(`wraps a long Search title on a ${kind} so all of it shows, and keeps it one line`, async () => {
      await mount(844, subject);
      const field = page.getByLabel('Search title', { exact: true });
      expect(await field.evaluate((el) => el.tagName)).toBe('TEXTAREA');
      const shown = await field.evaluate((el) => {
        const e = el as unknown as { clientWidth: number; scrollWidth: number; clientHeight: number; scrollHeight: number };
        return { cut: e.scrollWidth - e.clientWidth, height: e.clientHeight, hidden: e.scrollHeight - e.clientHeight };
      });
      expect(shown.hidden, `${shown.hidden}px of the title hidden`).toBeLessThanOrEqual(0);
      expect(shown.cut).toBeLessThanOrEqual(0);
      // More than one line tall: the title wraps rather than running off the side.
      expect(shown.height).toBeGreaterThan(36);
      // A line break, however it arrives, is a space: the title stays one line.
      await field.fill(`${SEO_TITLE}\ntoday`);
      expect(await field.inputValue()).toBe(`${SEO_TITLE} today`);
    });
});
