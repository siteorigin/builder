/**
 * A post in the SEO view at a 1200x780 window (#5234), in the real view, store and stylesheets in a real browser: the
 * view is 844px wide, the bar keeps the post's address readable beside Open in editor, Visibility settings and Close,
 * and the Search title wraps, so a 70 character title reads whole in the narrow settings column and still saves as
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
import '../../src/renderer/src/panels/PageSearchFields.tsx?raw';
import '../../src/renderer/src/lib/open-destination.ts?raw';
import '../../src/renderer/src/panels/PropEditors.css?raw';
import '../../src/renderer/src/styles/index.css?raw';
import '../../src/renderer/src/styles/primitives.css?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://seo-doc-bar.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const TITLE = 'Three questions to ask before you plan a kitchen';
const SEO_TITLE = 'Three questions to ask before you plan a kitchen with Riverside Studio';
/** Where the address stops being the collection's and starts being the post's own: what the bar must show. */
const SLUG_START = '/journal/three-q';
/** As much of the post's name as the bar must show beside it. */
const TITLE_START = 'Three questions to ask before';

const ENTRY = [
  `import ${src('renderer/src/styles/index.css')};`,
  `import ${src('renderer/src/panels/PropEditors.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SeoView } from ${src('renderer/src/panels/SeoView')};`,
  `import { POST_FIELDS } from ${src('renderer/src/lib/open-destination')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  'window.postFields = POST_FIELDS;',
  'window.mount = (state, assetUsage, width, subject, readOnly) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly }, pageId: state.site.homePageId,",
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

function journalPost(title = TITLE): ProjectState {
  return run(
    seoSite().state,
    { type: 'collection.create', collectionId: 'journal', name: 'Journal', route: '/journal/' } as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'journal',
      entryId: 'en_kitchen',
      title,
      slug: 'three-questions-to-ask-before-you-plan-a-kitchen',
      publishedAt: '2026-04-01',
      draft: false,
      excerpt: 'Before the first sketch: how you cook, what you store and where the light falls.'
    } as EditOperation,
    { type: 'entry.update', collectionId: 'journal', entryId: 'en_kitchen', seoTitle: SEO_TITLE } as EditOperation,
    { type: 'page.update', pageId: 'pg_services', seoTitle: SEO_TITLE } as EditOperation,
    { type: 'page.create', pageId: 'pg_menu', title: `${title} ${title}`, route: '/料理/季節の献立/' } as EditOperation
  );
}

const POST: Record<string, string> = { kind: 'entry', collectionId: 'journal', entryId: 'en_kitchen' };

describe.skipIf(!browserInstalled)('a post in the SEO view at a 1200px window (#5234)', { timeout: 30_000 }, () => {
  let browser: Browser | undefined;
  let script: string;
  let styles: string;
  let context: BrowserContext | undefined;
  let page: Page;
  let errors: string[] = [];

  beforeAll(async () => {
    ({ script, styles } = await bundle());
    browser = await chromium.launch({ headless: true });
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    errors = [];
    context = await browser!.newContext({ viewport: { width: 1200, height: 780 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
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
    context = undefined;
    expect(errors).toEqual([]);
  });

  async function mount(
    width = 844,
    { subject = POST, title = TITLE, readOnly = false }: { subject?: Record<string, string>; title?: string; readOnly?: boolean } = {}
  ) {
    const state = journalPost(title);
    await page.evaluate(
      ([s, u, w, d, r]) =>
        (globalThis as unknown as { mount(s: unknown, u: unknown, w: number, d: unknown, r: unknown): void }).mount(s, u, w, d, r),
      [state as unknown, assetUsages(state), width, subject as unknown, readOnly ? { reason: 'Opened read-only.' } : null] as const
    );
    await page.locator('.seo-bar .seo-address').waitFor();
  }

  /** How wide an element is drawn, and how much of its text is cut off. */
  const box = (selector: string) =>
    page.locator(selector).evaluate((el) => {
      const e = el as unknown as { clientWidth: number; scrollWidth: number; clientHeight: number; scrollHeight: number };
      return { width: e.clientWidth, cut: e.scrollWidth - e.clientWidth, height: e.clientHeight, hidden: e.scrollHeight - e.clientHeight };
    });

  /** How wide `text` is in the element's own font, with room for the ellipsis after it: what showing it takes. */
  const room = (selector: string, text: string) =>
    page.locator(selector).evaluate((el, t) => {
      type Probe = { style: { cssText: string }; textContent: string; getBoundingClientRect(): { width: number }; remove(): void };
      const doc = (globalThis as unknown as { document: { createElement(n: string): Probe; body: { append(p: Probe): void } } }).document;
      const font = (globalThis as unknown as { getComputedStyle(e: unknown): { font: string } }).getComputedStyle(el).font;
      const probe = doc.createElement('span');
      probe.style.cssText = `position:absolute;white-space:pre;font:${font}`;
      probe.textContent = `${t}…`;
      doc.body.append(probe);
      const width = probe.getBoundingClientRect().width;
      probe.remove();
      return Math.floor(width);
    }, text);

  /** Whether an element's words are drawn (a clipped label is a pixel wide, and still the control's name). */
  const drawn = async (selector: string) =>
    (await page
      .locator(selector)
      .evaluate((el) => (el as unknown as { getBoundingClientRect(): { width: number } }).getBoundingClientRect().width)) > 1;

  it('keeps the slug and most of the title readable at an 844px view, with a short Close and the bar inside the view', async () => {
    await mount();
    // Its status keeps its words beside them, whole.
    expect(await page.locator('.seo-bar .seo-status').innerText()).toBe('In next publish');
    expect(await drawn('.seo-bar .seo-status')).toBe(true);
    expect((await box('.seo-bar .seo-status')).cut).toBe(0);
    expect(await page.locator('.seo-view').evaluate((el) => (el as unknown as { clientWidth: number }).clientWidth)).toBe(844);
    // Past /journal/ into the slug: it was cut to "/journ…".
    const address = await box('.seo-bar .seo-address');
    expect(address.width, `address ${address.width}px`).toBeGreaterThanOrEqual(await room('.seo-bar .seo-address', SLUG_START));
    // And into it past a longer collection's route too.
    expect(address.width).toBeGreaterThanOrEqual(await room('.seo-bar .seo-address', '/case-studies/three'));
    const title = await box('.seo-bar .seo-title');
    expect(title.width, `title ${title.width}px`).toBeGreaterThanOrEqual(await room('.seo-bar .seo-title', TITLE_START));
    expect((await box('.seo-bar')).cut).toBe(0);
    // Close says Close, as Content and Site settings do, and is still named for the view it leaves.
    const close = page.getByRole('button', { name: 'Close SEO view' });
    expect(await close.innerText()).toBe('Close');
    expect(await drawn('.seo-bar .seo-leave .seo-leave-words')).toBe(true);
    // Open in editor keeps its words; Overview and Visibility settings give way to their arrow and icon, names intact.
    expect(await page.locator('.seo-bar .seo-edit').innerText()).toBe('Open in editor');
    expect(await page.getByRole('button', { name: 'Visibility settings' }).count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Back to overview' }).count()).toBe(1);
    expect(await drawn('.seo-bar .seo-visibility .seo-leave-words')).toBe(false);
    expect(await drawn('.seo-bar .seo-back-words')).toBe(false);
  });

  it('keeps the slug beside a title far too long for the bar', async () => {
    await mount(844, { title: `${TITLE}: the light, the storage and the way you really cook, week in and week out` });
    const address = await box('.seo-bar .seo-address');
    expect(address.width, `address ${address.width}px`).toBeGreaterThanOrEqual(await room('.seo-bar .seo-address', SLUG_START));
  });

  it('counts a full-width character as two of a short address’s ch', async () => {
    const { addressCh } = await import('../../src/renderer/src/lib/address-width');
    expect(addressCh('/services/')).toBe(10);
    expect(addressCh('/料理/季節の献立と器/')).toBe(3 + 2 * 9);
    expect(addressCh('/블로그/')).toBe(2 + 2 * 3);
  });

  it('keeps a short full-width address whole beside a long title', async () => {
    await mount(844, { subject: { kind: 'page', pageId: 'pg_menu' } });
    expect(await page.locator('.seo-bar .seo-address').innerText()).toBe('/料理/季節の献立/');
    expect((await box('.seo-bar .seo-address')).cut).toBe(0);
    expect((await box('.seo-bar .seo-title')).cut).toBeGreaterThan(0);
  });

  it('gives a short address no more room than it takes', async () => {
    await mount(844, { subject: { kind: 'page', pageId: 'pg_services' }, title: TITLE });
    const address = await box('.seo-bar .seo-address');
    expect(address.cut).toBe(0);
    // Its floor is its own length in `ch` (a digit's width, a little wider than most of a path's letters), not the
    // 24ch a long one keeps.
    expect(address.width).toBeLessThanOrEqual(Math.ceil((await room('.seo-bar .seo-address', '/services/')) * 1.3));
  });

  // Narrower and wider than the issue's view: the bar never runs past its edge, the slug shows until the address
  // hides at 640px, and the secondary words stay icons up to 1100px, beside Open in editor or not.
  for (const width of [660, 760, 900, 1000, 1100])
    for (const readOnly of [false, true])
      it(`keeps the bar inside a ${width}px view${readOnly ? ', read-only' : ''}`, async () => {
        await mount(width, { readOnly });
        expect(await page.locator('.seo-bar .seo-edit').count()).toBe(readOnly ? 0 : 1);
        expect((await box('.seo-bar')).cut).toBe(0);
        const address = await box('.seo-bar .seo-address');
        expect(address.width).toBeGreaterThanOrEqual(Math.min(await room('.seo-bar .seo-address', SLUG_START), width * 0.2 - 1));
        // Beside its status, most of the name shows from the issue's view up; below it, some of it always does.
        const name = width >= 844 ? await room('.seo-bar .seo-title', TITLE_START) : 120;
        expect((await box('.seo-bar .seo-title')).width).toBeGreaterThanOrEqual(name);
        expect(await drawn('.seo-bar .seo-visibility .seo-leave-words')).toBe(false);
        expect(await drawn('.seo-bar .seo-back-words')).toBe(false);
      });

  it('shows Overview and Visibility settings in words where the view has room for them', async () => {
    await mount(1200);
    expect(await drawn('.seo-bar .seo-visibility .seo-leave-words')).toBe(true);
    expect(await drawn('.seo-bar .seo-back-words')).toBe(true);
  });

  for (const [kind, subject] of [
    ['post', POST],
    ['page', { kind: 'page', pageId: 'pg_services' }]
  ] as const)
    it(`wraps a long Search title on a ${kind} so all of it shows, and keeps it one line`, async () => {
      await mount(844, { subject });
      const field = page.getByLabel('Search title', { exact: true });
      expect(await field.evaluate((el) => (el as unknown as { tagName: string }).tagName)).toBe('TEXTAREA');
      const measure = () =>
        field.evaluate((el) => {
          const e = el as unknown as { clientWidth: number; scrollWidth: number; clientHeight: number; scrollHeight: number };
          return { cut: e.scrollWidth - e.clientWidth, height: e.clientHeight, hidden: e.scrollHeight - e.clientHeight };
        });
      const long = await measure();
      expect(long.hidden, `${long.hidden}px of the title hidden`).toBeLessThanOrEqual(0);
      expect(long.cut).toBeLessThanOrEqual(0);
      // A short title is one row, as an input is; a long one grows a row at a time rather than running off the side.
      await field.fill('Kitchens');
      const short = await measure();
      expect(short.height, `one row is ${short.height}px`).toBeLessThanOrEqual(32);
      expect(long.height).toBeGreaterThan(short.height + 10);
      // A line break, however it arrives, is a space, and Enter saves the title (leaving the field) rather than adding one.
      await field.fill(`${SEO_TITLE}\ntoday`);
      expect(await field.inputValue()).toBe(`${SEO_TITLE} today`);
      await field.press('Enter');
      expect(
        await field.evaluate((el) => (el as unknown as { ownerDocument: { activeElement: unknown } }).ownerDocument.activeElement === el)
      ).toBe(false);
      expect(await field.inputValue()).toBe(`${SEO_TITLE} today`);
    });

  it('is where opening a post’s search title from a finding or Find & Replace lands', async () => {
    await mount();
    const fields = await page.evaluate(() => (globalThis as unknown as { postFields: Record<string, string> }).postFields);
    for (const key of ['seoTitle', 'seoDescription'] as const) {
      const found = page.locator(fields[key]);
      expect(await found.count(), key).toBe(1);
    }
    expect(await page.locator(fields.seoTitle).evaluate((el) => (el as unknown as { id: string }).id)).toBe(
      await page.getByLabel('Search title', { exact: true }).evaluate((el) => (el as unknown as { id: string }).id)
    );
  });
});
