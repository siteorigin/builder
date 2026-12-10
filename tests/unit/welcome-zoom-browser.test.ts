/**
 * Welcome at the app's smallest window under View zoom (#1846): the window is never under 1100 × 700, and at 200% zoom
 * that is a 550 × 350 page (530 × 338 at the View menu's own 207% step), with 1280 × 800 at 640 × 400. With enough projects for the filter, the filter stays whole
 * inside its column, and the newest project's card and every row still show their project's name at a readable
 * width, clear of Pin and Remove, and a row's date reads whole, on the result Enter opens too. The real App
 * and Welcome run in a real browser, with classic scrollbars drawn (as on Windows, Linux, or a Mac with a mouse), over a
 * stand-in for the preload.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// Imported only so a change to Welcome or its styles reaches this test through the import graph (test:changed runs the tests a
// branch's changes reach). Vitest imports a stylesheet as nothing, so the page reads them from disk below.
import '../../src/renderer/src/Welcome.css?raw';
import '../../src/renderer/src/Welcome.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://welcome-zoom.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { App } from ${renderer('App')};`,
  "createRoot(document.getElementById('root')).render(h(App));"
].join('\n');

/**
 * The preload: enough recent projects for the filter, the newest with a long name and a brief, one of them missing,
 * and the second opened 45 minutes ago, the longest date a row shows.
 */
const BRIDGE = `
  const now = Date.now();
  const names = ['Harbour Lane Dental Practice', 'Acme Bakery', 'Coast Florist', 'Northside Physiotherapy Clinic', 'Gone Studio', 'Maple & Main Hardware', 'Riverbend Yoga', 'Summit Accounting Partners', 'Blue Door Cafe', 'Little Sprouts Childcare', 'Oakwood Veterinary'];
  const recents = names.map((name, i) => ({
    dir: '/Users/sam/Sites/' + name.toLowerCase().replace(/[^a-z]+/g, '-'),
    name,
    openedAt: new Date(now - (i === 1 ? 45 * 60_000 : i * 3_600_000)).toISOString(),
    ...(i === 0 ? { description: 'A family dental practice by the harbour, open six days a week' } : {}),
    ...(name === 'Gone Studio' ? { missing: true } : {})
  }));
  const never = () => new Promise(() => {});
  const ns = (impl) => new Proxy(impl, { get: (t, k) => (k in t ? t[k] : typeof k === 'symbol' || k === 'then' ? undefined : () => never()) });
  window.builder = new Proxy(
    {
      platform: 'darwin',
      on: () => () => {},
      menuReady() {},
      menuReceived() {},
      menuDialogState() {},
      leaveResult() {},
      setPreviewScheme() {},
      project: ns({ feed: async () => null }),
      projects: ns({ recents: async () => recents, warm: async () => {} })
    },
    { get: (t, k) => (k in t ? t[k] : typeof k === 'symbol' || k === 'then' ? undefined : ns({})) }
  );
`;

const css = [...['tokens', 'reset', 'primitives', 'layout'].map((n) => `styles/${n}.css`), 'Welcome.css']
  .map((n) => readFileSync(resolve('src/renderer/src', n), 'utf8'))
  .join('\n');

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
        name: 'welcome-zoom',
        enforce: 'pre',
        resolveId: (id, importer) => {
          if (id === '\0entry') return id;
          if (importer && /editor-module$/.test(id)) return '\0editor';
          return id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null;
        },
        load: (id) =>
          id === '\0entry'
            ? ENTRY
            : id === '\0editor'
              ? 'export const editorModule = () => null; export const loadEditor = () => new Promise(() => {});'
              : id === '\0empty'
                ? ''
                : null
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The app did not bundle');
  return chunk.code;
}

type Box = { left: number; right: number; top: number; bottom: number; width: number };
type Card = { name: string; strong: Box; tools: Box; thumb: Box; card: Box; when: (Box & { cut: boolean }) | null; said: Box | null };
type Layout = {
  pageOverflow: number;
  mainOverflow: number;
  head: Box;
  headColumn: Box;
  filter: Box;
  filterBox: Box;
  clear: Box | null;
  cards: Card[];
};

/** Where Welcome's pieces are drawn, in page pixels. */
const layout = (page: Page): Promise<Layout> =>
  page.evaluate(`(() => {
    const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width }; };
    const q = (s) => document.querySelector(s);
    const over = (el) => el.scrollWidth - el.clientWidth;
    // A row's date: where its words can be drawn (its box less its padding), and whether they are cut short there.
    const when = (el) => {
      if (!el) return null;
      const b = box(el);
      const s = getComputedStyle(el);
      return { ...b, left: b.left + parseFloat(s.paddingLeft), right: b.right - parseFloat(s.paddingRight), cut: el.scrollWidth > el.clientWidth };
    };
    return {
      pageOverflow: over(document.documentElement),
      mainOverflow: over(q('.welcome-main')),
      head: box(q('.welcome-head')),
      headColumn: box(q('.welcome-head .recent-column')),
      filter: box(q('.recent-filter .input')),
      filterBox: box(q('.recent-filter')),
      clear: q('.recent-filter .clear') && box(q('.recent-filter .clear')),
      cards: [...document.querySelectorAll('.recent-item')].map((li) => ({
        name: li.querySelector('.recent-meta strong').textContent,
        strong: box(li.querySelector('.recent-meta strong')),
        tools: box(li.querySelector('.recent-tools')),
        thumb: box(li.querySelector('.recent-thumb')),
        card: box(li.querySelector('.recent-card')),
        when: when(li.querySelector('.recent-card > .when')),
        said: li.querySelector('.recent-meta .when') && box(li.querySelector('.recent-meta .when'))
      }))
    };
  })()`);

const overlaps = (a: Box, b: Box) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

describe.skipIf(!browserInstalled)('Welcome at the smallest window under View zoom', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;

  beforeAll(async () => {
    // Headless Chromium hides scrollbars; drawn, the lists' reserved gutter takes its width from the column.
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  /** Welcome's recent projects in a window of this size, with what the test does there first, measured. */
  async function measure(width: number, height: number, act?: (page: Page) => Promise<void>): Promise<Layout> {
    const context = await browser.newContext({ viewport: { width, height } });
    try {
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route(`${SITE}/**`, (route) =>
        new URL(route.request().url()).pathname === '/app.js'
          ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
          : route.fulfill({
              contentType: 'text/html; charset=utf-8',
              body: `<!doctype html><meta charset="utf-8"><style>html,body,#root{height:100%;margin:0}</style><style>${css}</style><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
            })
      );
      await page.goto(`${SITE}/`);
      await page.locator('.recent-filter .input').waitFor();
      await act?.(page);
      const l = await layout(page);
      expect(errors).toEqual([]);
      return l;
    } finally {
      await context.close();
    }
  }

  /** The filter whole inside its column and the heading's clip, its focus outline (2px, 2px out) included. */
  const filterFits = (l: Layout) => {
    expect(l.filter.left).toBeGreaterThanOrEqual(l.headColumn.left - 0.5);
    expect(l.filter.right).toBeLessThanOrEqual(l.headColumn.right + 0.5);
    expect(l.filter.left - 4).toBeGreaterThanOrEqual(l.head.left - 0.5);
    expect(l.filter.right + 4).toBeLessThanOrEqual(l.head.right + 0.5);
    expect(l.filter.width).toBeGreaterThanOrEqual(180);
    // The field is its whole box: stacked, its box takes no more height than the field does.
    expect(l.filterBox.bottom - l.filterBox.top).toBeLessThanOrEqual(l.filter.bottom - l.filter.top + 0.5);
  };
  /** Every card's name with room to be read, inside its card and never under Pin or Remove; a row's date whole beside them. */
  const cardsNamed = (cards: Card[]) => {
    for (const c of cards) {
      expect({ name: c.name, width: c.strong.width >= 100 }).toEqual({ name: c.name, width: true });
      expect({ name: c.name, covered: overlaps(c.strong, c.tools) }).toEqual({ name: c.name, covered: false });
      expect({ name: c.name, inside: c.strong.left >= c.card.left && c.strong.right <= c.card.right + 0.5 }).toEqual({
        name: c.name,
        inside: true
      });
      if (c.when)
        expect({ name: c.name, cut: c.when.cut, covered: overlaps(c.when, c.tools) }).toEqual({ name: c.name, cut: false, covered: false });
      // Pin and Remove never sit on the icon, and the newest card's "Last opened" line ends inside the card, clear of them.
      expect({ name: c.name, onIcon: overlaps(c.thumb, c.tools) }).toEqual({ name: c.name, onIcon: false });
      if (c.said)
        expect({ name: c.name, inside: c.said.right <= c.card.right + 0.5 && !overlaps(c.said, c.tools) }).toEqual({
          name: c.name,
          inside: true
        });
    }
  };

  // 1100 × 700 at the View menu's 207% step and at 200%, 1280 × 800 at 200%, a window just wider than the narrow layout,
  // 1100 × 700 at 150%, and 1100 × 700 at 100%.
  it.each([
    [530, 338],
    [550, 350],
    [640, 400],
    [705, 451],
    [733, 467],
    [1100, 700]
  ])('keeps the filter whole and every project named at %i × %i', async (width, height) => {
    // The whole list: past the latest few, the rest wait behind Show all while designs follow the list.
    const l = await measure(width, height, (page) => page.locator('.recent-more').click());
    // Nothing in the projects' pane runs off the window sideways. (The rail is outside this fix: on a short window with
    // classic scrollbars its own scrollbar narrows it under its one-line tagline.)
    expect(l.pageOverflow).toBeLessThanOrEqual(0);
    expect(l.mainOverflow).toBeLessThanOrEqual(0);
    filterFits(l);
    expect(l.cards.length).toBeGreaterThan(9);
    cardsNamed(l.cards);
    // The newest project's name, larger than the rest, has a width of its own.
    expect(l.cards[0].strong.width).toBeGreaterThanOrEqual(140);
  });

  it.each([
    [530, 338],
    [550, 350],
    [640, 400],
    [705, 451],
    [733, 467]
  ])('keeps a typed filter, its Clear button and the result Enter opens whole at %i × %i', async (width, height) => {
    const l = await measure(width, height, async (page) => {
      await page.locator('.recent-filter .input').fill('acme');
      await page.locator('.recent-item.enter-target').waitFor();
    });
    filterFits(l);
    // Clear sits inside the field.
    expect(l.clear).not.toBeNull();
    expect(l.clear!.left).toBeGreaterThanOrEqual(l.filter.left);
    expect(l.clear!.right).toBeLessThanOrEqual(l.filter.right + 0.5);
    expect(l.clear!.top).toBeGreaterThanOrEqual(l.filter.top - 0.5);
    expect(l.clear!.bottom).toBeLessThanOrEqual(l.filter.bottom + 0.5);
    // The one result, opened 45 minutes ago, ringed as the one Enter opens, its date whole.
    expect(l.cards.map((c) => c.name)).toEqual(['Acme Bakery']);
    cardsNamed(l.cards);
  });
});
