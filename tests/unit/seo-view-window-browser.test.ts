/**
 * The SEO view of a large site in a real browser (#4304): the sidebar's list and the overview's table hold only the rows
 * in and near their views, however many documents the site has, and each says its place in the whole; the keyboard, the
 * chosen document brought into view, the filters and Back still reach every document, drawn or not.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import { appCss } from './control-heights';
import { run, seoSite } from './fixtures/seo-site';
import { seoDocuments } from '../../src/renderer/src/lib/seo-view';
// Imported only so a change to the view reaches this test through the import graph (test:changed runs the tests a
// branch's changes reach). The page bundles them for the browser below.
import '../../src/renderer/src/panels/SeoView.tsx?raw';
import '../../src/renderer/src/components/WindowedRows.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://seo-window.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h, Fragment, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SeoPanel, SeoView } from ${src('renderer/src/panels/SeoView')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { Hideable } from ${src('renderer/src/lib/hideable')};`,
  'window.set = (patch) => flushSync(() => useStore.setState(patch));',
  'window.subject = () => useStore.getState().seoSubject;',
  'window.mount = (state, subject) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'seo', mode: 'edit', seoSubject: subject",
  '  }));',
  // The sidebar's view: hidden while another panel shows, as the editor hides it (never unmounted).
  '  const View = () => {',
  '    const tab = useStore((s) => s.leftTab);',
  '    const [hidden, setHidden] = useState(false);',
  '    window.setHidden = (v) => flushSync(() => setHidden(v));',
  "    return h(Fragment, null, h('aside', { hidden }, h(Hideable, { hidden }, h(SeoPanel))), h('main', null, h(SeoView, { shown: tab === 'seo' })));",
  '  };',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(View)));",
  '};'
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => (path === 'on' ? () => {} : Promise.resolve(undefined))
  });
  window.builder = any('');
`;

/** The sidebar and the view side by side, as tall as a short window: the panel's body and the view's own scroll. */
const FRAME = `#root { height: 600px; display: flex; } aside { width: 280px; display: flex; flex-direction: column; min-height: 0; } aside[hidden] { display: none; }
main { width: 920px; display: flex; min-height: 0; }`;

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
        name: 'seo-window',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The view did not bundle');
  return chunk.code;
}

const POSTS = 320;
const id = (n: number) => `en_p${String(n).padStart(4, '0')}`;
const entry = (n: number) => `entry:posts:${id(n)}`;
const project = run(
  seoSite().state,
  ...Array.from({ length: POSTS }, (_, i): EditOperation => {
    const n = i + 1;
    return {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: id(n),
      title: `Post ${n}`,
      publishedAt: new Date(Date.UTC(2020, 0, n)).toISOString().slice(0, 10),
      draft: false
    } as EditOperation;
  })
);

/** Every document, in the sidebar's order. */
const KEYS = seoDocuments(project).flatMap((g) => g.documents.map((d) => d.key));

/** The page's own, for what runs in it: the tests are typed without the DOM. */
type El = {
  getAttribute(n: string): string | null;
  closest(s: string): El | null;
  getBoundingClientRect(): { top: number; bottom: number; height: number };
  scrollTop: number;
  scrollHeight: number;
};
type Doc = { activeElement: El | null; querySelector(s: string): El | null };

const LIST = {
  scroller: 'aside .panel-body',
  rows: 'aside [role="listitem"]',
  key: 'data-seo',
  row: (k: string) => `aside [data-seo="${k}"]`
};
const TABLE = { scroller: '.seo-scroll', rows: '.seo-ov-row', key: 'data-seo-row', row: (k: string) => `[data-seo-row="${k}"]` };

describe.skipIf(!browserInstalled)('the SEO view of a large site (#4304)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  async function mount(subject: unknown = null) {
    await page.evaluate(([s, t]) => (globalThis as unknown as { mount(s: unknown, t: unknown): void }).mount(s, t), [
      project,
      subject
    ] as const);
    await page.locator('aside [role="listitem"]').first().waitFor();
  }
  const set = (patch: unknown) => page.evaluate((p) => (globalThis as unknown as { set(p: unknown): void }).set(p), patch);
  const drawn = (of: typeof LIST) => page.locator(of.rows).count();
  const scroll = (of: typeof LIST, to: 'half' | 'end' | number) =>
    page.locator(of.scroller).evaluate((el, to) => {
      const b = el as unknown as El;
      b.scrollTop = to === 'half' ? b.scrollHeight / 2 : to === 'end' ? b.scrollHeight : to;
    }, to);
  const inView = (of: typeof LIST, key: string) =>
    page.evaluate(
      ([row, scroller]) => {
        const doc = (globalThis as unknown as { document: Doc }).document;
        const el = doc.querySelector(row);
        const box = doc.querySelector(scroller);
        if (!el || !box) return false;
        const r = el.getBoundingClientRect();
        const b = box.getBoundingClientRect();
        return r.height > 0 && r.top >= b.top - 1 && r.bottom <= b.bottom + 1;
      },
      [of.row(key), of.scroller] as const
    );
  /** Whether the row at the middle of the view is a document's, well away from both ends of the site. */
  const middleShown = (of: typeof LIST) =>
    page.evaluate(
      ([scroller, rows, posts]) => {
        const doc = (globalThis as unknown as { document: Doc & { querySelectorAll(s: string): Iterable<El> } }).document;
        const b = doc.querySelector(scroller as string)!.getBoundingClientRect();
        const middle = (b.top + b.bottom) / 2;
        for (const el of doc.querySelectorAll(rows as string)) {
          const r = el.getBoundingClientRect();
          if (r.top > middle || r.bottom < middle) continue;
          const place = Number(el.getAttribute('aria-rowindex') ?? el.getAttribute('aria-posinset'));
          return place > (posts as number) / 4 && place < ((posts as number) * 3) / 4;
        }
        return false;
      },
      [of.scroller, of.rows, POSTS] as const
    );
  /** The key of the document whose row has the focus, in the list or the table. */
  const focused = () =>
    page.evaluate(() => {
      const el = (globalThis as unknown as { document: Doc }).document.activeElement;
      return el?.getAttribute('data-seo') ?? el?.closest('[data-seo-row]')?.getAttribute('data-seo-row') ?? null;
    });
  const total = async () => Number(await page.locator('.seo-ov-table').getAttribute('aria-rowcount')) - 1;
  const keys = (of: typeof LIST) =>
    page
      .locator(of === TABLE ? TABLE.rows : 'aside .seo-open')
      .evaluateAll((els, attr) => els.map((e) => (e as unknown as El).getAttribute(attr)), of.key);

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    context.setDefaultTimeout(10_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const css = `${appCss('panels/SeoView.css')}\n${FRAME}`;
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${css}</style><body><div id="root"></div><button id="after">After the view</button><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('draws only the rows near each view, with the whole list’s height and each row’s place in it', async () => {
    await mount();
    for (const of of [LIST, TABLE]) {
      await expect.poll(() => drawn(of)).toBeLessThan(50);
      expect(await page.locator(of.scroller).evaluate((el) => (el as unknown as El).scrollHeight)).toBeGreaterThan(POSTS * 40);
      await scroll(of, 'half');
      // The rows there are the ones drawn in view, not the first or last ones kept.
      await expect.poll(() => middleShown(of)).toBe(true);
      expect(await drawn(of)).toBeLessThan(50);
      await scroll(of, 'end');
      await expect.poll(() => drawn(of)).toBeLessThan(50);
    }
    expect(await total()).toBeGreaterThan(POSTS);
    // The table's last row says it is the last, and the list's posts say their place among the posts.
    expect(await page.locator('.seo-ov-row').last().getAttribute('aria-rowindex')).toBe(String((await total()) + 1));
    const posts = page.getByRole('list', { name: 'Posts' }).getByRole('listitem').last();
    expect(await posts.getAttribute('aria-posinset')).toBe(await posts.getAttribute('aria-setsize'));
    expect(Number(await posts.getAttribute('aria-setsize'))).toBeGreaterThanOrEqual(POSTS);
    // The spacers are not rows to assistive tech: only the header and the rows drawn are.
    expect(await page.getByRole('table').getByRole('row').count()).toBe((await drawn(TABLE)) + 1);
    // The columns are the header's, spacers or not.
    const widths = await page
      .locator('.seo-ov-table thead th')
      .evaluateAll((els) => els.map((e) => (e as unknown as { offsetWidth: number }).offsetWidth));
    expect(widths.reduce((a, b) => a + b, 0)).toBeCloseTo(
      await page.locator('.seo-ov-table').evaluate((e) => (e as unknown as { offsetWidth: number }).offsetWidth),
      -1
    );
  });

  const rowIndex = async () => page.locator(`[data-seo-row="${await focused()}"]`).getAttribute('aria-rowindex');
  const frames = () =>
    page.evaluate(() => {
      const page = globalThis as unknown as { requestAnimationFrame(f: () => void): number };
      return new Promise<void>((r) => page.requestAnimationFrame(() => page.requestAnimationFrame(r)));
    });

  it('moves over every document in the sidebar with the arrows, Home and End, drawn or not', async () => {
    await mount();
    const [before, last] = KEYS.slice(-2);
    await page.locator('aside [data-seo="overview"]').focus();
    expect(await page.locator(LIST.row(last)).count()).toBe(0);
    await page.keyboard.press('End');
    await expect.poll(focused).toBe(last);
    expect(await inView(LIST, last)).toBe(true);
    await scroll(LIST, 0);
    await page.keyboard.press('ArrowUp');
    await expect.poll(focused).toBe(before);
    expect(await inView(LIST, before)).toBe(true);
    await page.keyboard.press('Home');
    await expect.poll(focused).toBe('overview');
  });

  it('keeps the focused row in the page as the list’s one tab stop, wherever the list is scrolled', async () => {
    await mount();
    const key = KEYS[3];
    await page.locator(LIST.row(key)).focus();
    await scroll(LIST, 'end');
    await expect.poll(() => page.locator(LIST.row(KEYS[6])).count()).toBe(0);
    expect(await focused()).toBe(key);
    expect(await page.locator('aside .seo-open[tabindex="0"]').getAttribute('data-seo')).toBe(key);
  });

  it('brings the chosen document’s row into view in the sidebar, its tab stop being elsewhere', async () => {
    await mount();
    await page.locator('aside [data-seo="overview"]').focus();
    expect(await page.locator(LIST.row(entry(40))).count()).toBe(0);
    await set({ seoSubject: { kind: 'entry', collectionId: 'posts', entryId: id(40) } });
    await expect.poll(() => inView(LIST, entry(40))).toBe(true);
    expect(await page.locator(LIST.row(entry(40))).getAttribute('aria-current')).toBe('true');
  });

  it('tabs through the table a row at a time, even from a row scrolled out of sight', async () => {
    await mount();
    await scroll(TABLE, 'half');
    await expect.poll(() => middleShown(TABLE)).toBe(true);
    await page.getByRole('checkbox', { name: 'Problems only' }).focus();
    await page.keyboard.press('Tab');
    await expect.poll(rowIndex).toBe('2');
    for (let i = 3; i < 20; i++) {
      await page.keyboard.press('Tab');
      await expect.poll(rowIndex).toBe(String(i));
    }
    // Each way from a row the table has been scrolled far from.
    for (const [press, to] of [
      ['Tab', '20'],
      ['Shift+Tab', '19']
    ]) {
      await scroll(TABLE, 'end');
      await expect.poll(() => page.locator('.seo-ov-row[aria-rowindex="10"]').count()).toBe(0);
      await page.keyboard.press(press);
      await expect.poll(rowIndex).toBe(to);
    }
  });

  it('comes into the table from after it at its last row', async () => {
    await mount();
    const last = String((await total()) + 1);
    await page.locator('#after').focus();
    await page.keyboard.press('Shift+Tab');
    await expect.poll(rowIndex).toBe(last);
    await expect.poll(async () => inView(TABLE, (await focused())!)).toBe(true);
  });

  /** The first row of the table in view under its header, and where it starts. */
  const firstRow = () =>
    page.locator('.seo-scroll').evaluate((el) => {
      type Boxed = El & { querySelector(s: string): Boxed; querySelectorAll(s: string): Iterable<Boxed> };
      const box = el as unknown as Boxed;
      const under = box.querySelector('thead th').getBoundingClientRect().bottom;
      for (const row of box.querySelectorAll('.seo-ov-row')) {
        const r = row.getBoundingClientRect();
        if (r.bottom > under + 1) return { key: row.getAttribute('data-seo-row')!, top: r.top };
      }
      return null;
    });

  it('returns Back to the row it left, far down the table, in view and focused', async () => {
    await mount();
    await scroll(TABLE, 'half');
    await expect.poll(() => middleShown(TABLE)).toBe(true);
    await frames();
    const key = (await firstRow())!.key;
    await page.locator(`[data-seo-row="${key}"] .seo-ov-open`).click();
    await expect.poll(() => page.locator('.seo-ov-table').count()).toBe(0);
    await page.getByRole('button', { name: 'Back to overview' }).click();
    await expect.poll(focused).toBe(key);
    await expect.poll(() => inView(TABLE, key)).toBe(true);
    // Re-entering the view after another panel goes back to it too.
    await set({ leftTab: 'layers' });
    await expect.poll(() => page.locator('.seo-ov-table').count()).toBe(0);
    await set({ leftTab: 'seo' });
    await expect.poll(focused).toBe(key);
    await expect.poll(() => inView(TABLE, key)).toBe(true);
    expect(await drawn(TABLE)).toBeLessThan(50);
  });

  it('keeps the search where it was as a barely scrolled table fills out again', async () => {
    await mount();
    const search = page.getByRole('textbox', { name: 'Search by title or address' });
    await search.fill('Post 31');
    await expect.poll(total).toBeLessThan(20);
    await scroll(TABLE, 20);
    await frames();
    await search.press('Escape');
    await expect.poll(total).toBeGreaterThan(POSTS);
    await frames();
    // The search is still in view: a table whose head shows is not held to a row.
    expect(await page.locator(TABLE.scroller).evaluate((el) => (el as unknown as El).scrollTop)).toBeLessThanOrEqual(20);
    await expect.poll(() => drawn(TABLE)).toBeLessThan(50);
  });

  it('holds the row under the header where it is as rows above it leave', async () => {
    await mount();
    await scroll(TABLE, 'half');
    await expect.poll(() => middleShown(TABLE)).toBe(true);
    await frames();
    const was = (await firstRow())!;
    // The posts alone: the pages ranked above them leave.
    const count = await total();
    await set({ seoFilter: { query: 'Post ', scope: 'all', workspaceKey: 'w' } });
    await expect.poll(total).toBeLessThan(count);
    await frames();
    const now = (await firstRow())!;
    expect(now.key).toBe(was.key);
    expect(Math.abs(now.top - was.top)).toBeLessThan(2);
  });

  it('starts the sidebar again at its first match when the search or filter changes', async () => {
    await mount();
    const at = () => page.locator(LIST.scroller).evaluate((el) => (el as unknown as El).scrollTop);
    for (const filter of [
      { query: 'post ', scope: 'all' },
      { query: '', scope: 'collection:posts' },
      // The kind alone.
      { query: '', scope: 'all' },
      { query: '', scope: 'collection:posts' }
    ]) {
      await scroll(LIST, 'half');
      await expect.poll(() => middleShown(LIST)).toBe(true);
      await set({ seoFilter: { ...filter, workspaceKey: 'w' } });
      await expect.poll(at).toBe(0);
      const first = filter.query ? KEYS.find((k) => k.endsWith(id(POSTS)))! : filter.scope === 'all' ? KEYS[0] : 'archive:posts';
      await expect.poll(() => inView(LIST, first)).toBe(true);
    }
    // An edit that leaves the filter alone leaves the list where it is.
    await scroll(LIST, 'half');
    await expect.poll(() => middleShown(LIST)).toBe(true);
    const was = await at();
    await set({ seoFilter: { query: '', scope: 'collection:posts', workspaceKey: 'w' } });
    await frames();
    expect(await at()).toBe(was);
  });

  it('applies a filter changed while the sidebar was hidden once it shows, keeping the chosen row in view', async () => {
    await mount();
    const at = () => page.locator(LIST.scroller).evaluate((el) => (el as unknown as El).scrollTop);
    const hide = (v: boolean) => page.evaluate((v) => (globalThis as unknown as { setHidden(v: boolean): void }).setHidden(v), v);
    const filter = (query: string) => ({ query, scope: 'all', workspaceKey: 'w' });
    await scroll(LIST, 'half');
    await expect.poll(() => middleShown(LIST)).toBe(true);
    // Hidden, then another panel chosen: the hidden list is drawn once with the new filter, where it cannot scroll.
    await hide(true);
    await set({ leftTab: 'layers', seoFilter: filter('post ') });
    await set({ leftTab: 'seo' });
    await hide(false);
    await expect.poll(at).toBe(0);
    await set({ seoSubject: { kind: 'entry', collectionId: 'posts', entryId: id(40) } });
    await expect.poll(() => inView(LIST, entry(40))).toBe(true);
    await hide(true);
    await set({ seoFilter: filter('post') });
    await hide(false);
    await frames();
    expect(await inView(LIST, entry(40))).toBe(true);
  });

  // A screen reader's cursor moves no focus: it scrolls what it is on into view. The next row is then in the page.
  it('reaches every row of the table in turn by bringing each into view', async () => {
    await mount();
    const walked = await page.evaluate(async () => {
      type Row = { scrollIntoView(o: unknown): void };
      const w = globalThis as unknown as {
        document: { querySelector(s: string): Row | null };
        requestAnimationFrame(f: () => void): number;
      };
      const frame = () => new Promise<void>((r) => w.requestAnimationFrame(() => w.requestAnimationFrame(r)));
      const at = (n: number) => w.document.querySelector(`.seo-ov-row[aria-rowindex="${n}"]`);
      let n = 2;
      for (let row = at(n); row; row = at(++n)) {
        row.scrollIntoView({ block: 'nearest' });
        await frame();
      }
      return n - 2;
    });
    expect(walked).toBe(await total());
    expect(await focused()).toBe(null);
  });

  it('keeps the sidebar’s place while hidden, and reveals a document chosen meanwhile', async () => {
    await mount();
    const at = () => page.locator(LIST.scroller).evaluate((el) => (el as unknown as El).scrollTop);
    const hide = (v: boolean) => page.evaluate((v) => (globalThis as unknown as { setHidden(v: boolean): void }).setHidden(v), v);
    await scroll(LIST, 'half');
    await expect.poll(() => middleShown(LIST)).toBe(true);
    const was = await at();
    await hide(true);
    await hide(false);
    await expect.poll(() => middleShown(LIST)).toBe(true);
    expect(Math.abs((await at()) - was)).toBeLessThan(60);
    await hide(true);
    await set({ seoSubject: { kind: 'entry', collectionId: 'posts', entryId: id(10) } });
    await hide(false);
    await expect.poll(() => inView(LIST, entry(10))).toBe(true);
  });

  it('adds no column for its spacers where the narrow view drops one', async () => {
    await mount();
    await page.locator('main').evaluate((el) => void ((el as unknown as { style: { width: string } }).style.width = '760px'));
    await scroll(TABLE, 'half');
    await expect.poll(() => middleShown(TABLE)).toBe(true);
    const sizes = await page.locator('.seo-ov-table').evaluate((el) => {
      type Sized = { offsetWidth: number };
      const table = el as unknown as Sized & { querySelectorAll(s: string): Iterable<Sized> };
      return { table: table.offsetWidth, head: [...table.querySelectorAll('thead th')].map((th) => th.offsetWidth) };
    });
    // The Sharing image column is the one gone, and no spacer spans columns.
    expect(sizes.head.map(Boolean)).toEqual([true, true, true, false, true]);
    expect(await page.locator('.seo-ov-table [data-rows-gap]').count()).toBeGreaterThan(0);
    expect(await page.locator('.seo-ov-table [data-rows-gap] td[colspan]').count()).toBe(0);
    expect(await page.locator('.seo-ov-table [data-rows-gap] td + td').count()).toBe(0);
    expect(Math.abs(sizes.head.reduce((a, b) => a + b, 0) - sizes.table)).toBeLessThan(3);
  });
});
