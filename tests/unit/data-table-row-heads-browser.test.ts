/**
 * Foundation's Data table with row headings, scrolled sideways in a real browser (#1878). A wide table scrolls inside its
 * own region; with the first column as row headings, those headings stay pinned at the region's start while the values
 * scroll past, on a phone at 390 CSS pixels and at 320 with enlarged text, right to left too, and never take so much of
 * the region that a value scrolled to the end is hidden beneath them. The exported Home page is rendered on the server
 * as the static site ships it, with the theme's stylesheets and the sections' scoped styles.
 */
import { existsSync } from 'node:fs';
import { chromium, webkit, type Browser, type BrowserType, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InstanceNode } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { installComponent, makeInstance } from '@engine/install';
import { STYLES_DIR, generateProject } from '@generator/index';
import { removeRendered, serverHtml } from './generated-site';
import { scopedStyles } from './fixtures/split-layout-styles';
import { routeCss } from './fixtures/route-css';

const ORIGIN = 'https://timetable.test';

const HEADERS = ['Station', 'First train', 'Second train', 'Third train', 'Last train', 'Platform', 'Boarding assistance', 'Cycle spaces'];
/** One station name long enough to wrap, and one unbroken word longer than any narrow column. */
const STATIONS = [
  'Abbotsford Junction',
  'Kingsbridge Harbour and Ferry Terminal',
  'Llanfairpwllgwyngyllgogerychwyrndrobwll',
  'Marston Vale'
];
/** The last column's values: one an unbroken code wider than the room beside the headings at 320 pixels and 200% text. */
const LAST = (r: number) => (r === 1 ? 'RESERVEBIKESPACE24H' : `${r + 2} spaces`);
/** Boarding assistance: one long sentence, so the table is wider than a desktop region until its words wrap. */
const ASSIST = (r: number) =>
  r === 0
    ? 'Staff are on hand from the first train to the last; book a day ahead for a ramp, help with luggage between platforms, or someone to meet you off the train at the barrier.'
    : 'Book 24 hours ahead';

interface Fixture {
  rowHeaders: boolean;
  tone: string;
  /** Without a heading the section has no intro, so nothing but the table gives it a width in a horizontal stack. */
  heading?: string;
  /** The first station's first train is a link, a stop Tab reaches inside the region (#1901). */
  link?: boolean;
}

function exportedSite({ rowHeaders, tone, heading, link }: Fixture) {
  const s = createStarterState('business', 'Timetable Studio', false);
  const home = s.pages[s.site.homePageId];
  const columns = HEADERS.map((label, c) => ({ id: `col_${c}`, label }));
  const rows = STATIONS.map((station, r) => ({
    id: `row_${r}`,
    cells: Object.fromEntries(
      columns.map((col, c) => [col.id, c === 0 ? station : c === 6 ? ASSIST(r) : c === 7 ? LAST(r) : `0${r + 6}:${c}5`])
    )
  }));
  if (link) rows[0].cells.col_1 = [{ text: 'Book 06:15', link: { type: 'url', target: 'https://example.com/book' } }] as never;
  const node: InstanceNode = makeInstance(
    s.components[installComponent(s, 'data.table')],
    {
      table: { columns, rows },
      caption: 'Weekday departures',
      rowHeaders,
      ...(heading === undefined ? {} : { heading })
    },
    { tone }
  );
  home.nodes[node.id] = node;
  home.rootIds = [node.id];
  return generateProject(s);
}

async function pageHtml(fixture: Fixture): Promise<string> {
  const files = exportedSite(fixture);
  const { css, ssr } = scopedStyles(files, files, await serverHtml(files, 'data-table-row-heads-'));
  const styles = [
    ...[...['tokens', 'theme', 'components', 'site'].map((f) => files.get(`${STYLES_DIR}/${f}.css`) ?? ''), routeCss(files)],
    css
  ].join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${styles}</style></head><body><div id="app">${ssr}</div></body></html>`;
}

/** The table's scrolling region, in the page. */
const REGION = `document.querySelector('[class*="so-table__scroll"]')`;

/** A box measured along the region's inline axis: from its start edge (left, or right when the page reads right to left). */
interface Span {
  start: number;
  end: number;
  width: number;
}

interface Reading {
  overflow: number;
  pageOverflow: number;
  regionWidth: number;
  /** Per body row: where its heading sits in the region, whether it is what the visitor sees there, and its ground. */
  heads: Array<Span & { onTop: boolean; opaque: boolean; scope: string | null }>;
  /** The column heading over the row headings: pinned with them. */
  corner: Span & { onTop: boolean; scope: string | null };
  /** How much of the region is left for values beside the headings. */
  valueRoom: number;
  /** The last column's words, each wholly between the headings' edge and the region's far edge. */
  lastTextInView: boolean;
}

/**
 * The region scrolled to its end, and measured there. In Chromium the visitor's keyboard moves it first: headless WebKit
 * does not scroll a focused region with the arrow keys, pinned headings or not.
 */
async function scrolledToEnd(page: Page, keyboard: boolean): Promise<Reading> {
  const rtl = (await page.evaluate(`getComputedStyle(${REGION}).direction === 'rtl'`)) as boolean;
  if (keyboard) {
    expect(await page.evaluate(`${REGION}.tabIndex`)).toBe(0);
    await page.focus('[class*="so-table__scroll"]');
    await page.keyboard.press(rtl ? 'ArrowLeft' : 'ArrowRight');
    await page.waitForFunction(`Math.abs(${REGION}.scrollLeft) > 0`, undefined, { timeout: 5_000 });
  }
  // Right to left, the region scrolls from 0 towards negative offsets.
  await page.evaluate(
    `(() => { const el = ${REGION}; el.style.scrollBehavior = 'auto'; el.scrollLeft = ${rtl ? '-' : ''}el.scrollWidth; })()`
  );
  return (await page.evaluate(`(() => {
    const el = ${REGION};
    const rtl = ${rtl};
    const box = () => el.getBoundingClientRect();
    const span = (r) => {
      const b = box();
      const start = rtl ? b.right - r.right : r.left - b.left;
      return { start: Math.round(start), end: Math.round(start + r.width), width: Math.round(r.width) };
    };
    // What the visitor sees just inside the cell's start edge, with the page scrolled down to the cell.
    const onTop = (cell) => {
      window.scrollTo(0, window.scrollY + cell.getBoundingClientRect().top - 4);
      const r = cell.getBoundingClientRect();
      const x = rtl ? r.right - Math.min(8, r.width / 2) : r.left + Math.min(8, r.width / 2);
      const hit = document.elementFromPoint(x, r.top + Math.min(12, r.height / 2));
      return !!hit && (hit === cell || cell.contains(hit));
    };
    // The values sliding beneath a heading never show through it: it paints a ground of its own.
    const opaque = (cell) => {
      const s = getComputedStyle(cell);
      return s.backgroundImage !== 'none' || /^rgb\\(/.test(s.backgroundColor);
    };
    const heads = [...el.querySelectorAll('tbody tr')].map((tr) => {
      const cell = tr.firstElementChild;
      return { ...span(cell.getBoundingClientRect()), onTop: onTop(cell), opaque: opaque(cell), scope: cell.getAttribute('scope') };
    });
    const cornerCell = el.querySelector('thead th');
    const edge = Math.max(...heads.map((h) => h.end));
    const words = [...el.querySelectorAll('tr > :last-child')].map((c) => {
      const range = document.createRange();
      range.selectNodeContents(c);
      return span(range.getBoundingClientRect());
    });
    return {
      overflow: el.scrollWidth - el.clientWidth,
      pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      regionWidth: Math.round(box().width),
      heads,
      corner: { ...span(cornerCell.getBoundingClientRect()), onTop: onTop(cornerCell), scope: cornerCell.getAttribute('scope') },
      valueRoom: Math.round(box().width - edge),
      lastTextInView: words.every((w) => w.start >= edge && w.end <= Math.round(box().width) + 1)
    };
  })()`)) as Reading;
}

/** Every heading pinned at the region's start, painted over the values, still a row heading, and leaving the values room. */
function expectPinned(r: Reading) {
  // The table is wider than its region, which scrolled; the page itself never does.
  expect(r.overflow).toBeGreaterThan(100);
  expect(r.pageOverflow).toBe(0);
  expect(r.lastTextInView).toBe(true);
  for (const [i, h] of r.heads.entries()) {
    expect(h.start, STATIONS[i]).toBeGreaterThanOrEqual(-1);
    expect(h.start, STATIONS[i]).toBeLessThanOrEqual(1);
    expect(h.onTop, STATIONS[i]).toBe(true);
    expect(h.opaque, STATIONS[i]).toBe(true);
    expect(h.scope, STATIONS[i]).toBe('row');
    // Never more than about two fifths of the region, and wide enough to read a word.
    expect(h.width, STATIONS[i]).toBeLessThanOrEqual(Math.ceil(r.regionWidth * 0.42));
    expect(h.width, STATIONS[i]).toBeGreaterThanOrEqual(Math.floor(r.regionWidth * 0.3));
  }
  expect(r.corner.start).toBeLessThanOrEqual(1);
  expect(r.corner.onTop).toBe(true);
  expect(r.corner.scope).toBe('col');
  expect(r.valueRoom).toBeGreaterThanOrEqual(Math.floor(r.regionWidth * 0.55));
}

const ENGINES: Array<[string, BrowserType]> = [
  ['chromium', chromium],
  ['webkit', webkit]
];

afterAll(removeRendered);

describe.each(ENGINES)('a wide Data table with row headings, scrolled to its last column in %s', (name, engine) => {
  const installed = existsSync(engine.executablePath());
  let browser: Browser;
  const bodies = new Map<string, string>();

  beforeAll(async () => {
    if (!installed) return;
    for (const tone of ['default', 'inverse']) bodies.set(`on-${tone}`, await pageHtml({ rowHeaders: true, tone }));
    bodies.set('on-bare', await pageHtml({ rowHeaders: true, tone: 'default', heading: '' }));
    bodies.set('off-default', await pageHtml({ rowHeaders: false, tone: 'default' }));
    bodies.set('on-link', await pageHtml({ rowHeaders: true, tone: 'default', link: true }));
    browser = await engine.launch({ headless: true, timeout: 30_000 });
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
  });

  async function open(key: string, width: number, opts: { textScale?: number; rtl?: boolean } = {}): Promise<Page> {
    const page = await browser.newPage({ viewport: { width, height: 4000 } });
    let body = bodies.get(key)!;
    if (opts.textScale) body = body.replace('</head>', `<style>html { font-size: ${opts.textScale * 100}%; }</style></head>`);
    if (opts.rtl) body = body.replace('<html lang="en">', '<html lang="ar" dir="rtl">');
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body }));
    await page.goto(`${ORIGIN}/`);
    return page;
  }

  it.runIf(installed).each([
    ['390 CSS pixels', 'on-default', 390, {}],
    ['320 CSS pixels with enlarged text, on the dark tone', 'on-inverse', 320, { textScale: 2 }],
    ['390 CSS pixels, right to left', 'on-default', 390, { rtl: true }]
  ] as Array<[string, string, number, { textScale?: number; rtl?: boolean }]>)(
    'keeps every row heading in view beside the values at %s',
    async (_label, key, width, opts) => {
      const page = await open(key, width, opts);
      try {
        expectPinned(await scrolledToEnd(page, name === 'chromium'));
      } finally {
        await page.close();
      }
    },
    60_000
  );

  it.runIf(installed)(
    'keeps its width in a horizontal stack that sizes the section to its content',
    async () => {
      const page = await open('on-bare', 390);
      try {
        // As a Section's horizontal stack holds it: a flex item that never grows, with nothing but the table inside.
        await page.evaluate(`(() => {
          const section = document.querySelector('section.so-table');
          const stack = document.createElement('div');
          stack.style.cssText = 'display: flex; flex-direction: row; align-items: flex-start';
          section.replaceWith(stack);
          section.style.flex = '0 1 auto';
          stack.append(section);
        })()`);
        const r = await scrolledToEnd(page, name === 'chromium');
        expect(r.regionWidth).toBeGreaterThan(300);
        expectPinned(r);
      } finally {
        await page.close();
      }
    },
    60_000
  );

  it.runIf(installed)(
    'keeps a long unbroken value whole on a desktop, where the region has room for it beside the headings',
    async () => {
      const page = await open('on-default', 1280);
      try {
        const lines = await page.evaluate(`(() => {
          const cell = [...${REGION}.querySelectorAll('td')].find((c) => c.textContent === ${JSON.stringify(LAST(1))});
          const range = document.createRange();
          range.selectNodeContents(cell);
          return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
        })()`);
        expect(lines).toBe(1);
      } finally {
        await page.close();
      }
    },
    60_000
  );

  // Headless WebKit moves focus past links with Tab only when the system says so, so the keyboard is Chromium's.
  it.runIf(installed && name === 'chromium')(
    'scrolls a link Tab reaches in a cell clear of the pinned headings, never leaving it under them (#1901)',
    async () => {
      const page = await open('on-link', 390);
      try {
        // Scrolled so the link sits just inside the region, beneath the headings: still in the region's box, so only
        // the region's own room for its headings makes the browser bring it out from under them.
        await page.evaluate(`(() => {
          const el = ${REGION};
          el.style.scrollBehavior = 'auto';
          const a = el.querySelector('a');
          el.scrollLeft += a.getBoundingClientRect().left - el.getBoundingClientRect().left - 4;
        })()`);
        expect(
          await page.evaluate(
            `${REGION}.querySelector('a').getBoundingClientRect().left < ${REGION}.querySelector('tbody th').getBoundingClientRect().right`
          )
        ).toBe(true);
        await page.focus('[class*="so-table__scroll"]');
        await page.keyboard.press('Tab');
        const r = (await page.evaluate(`(() => {
          const a = document.activeElement;
          const head = ${REGION}.querySelector('tbody th');
          return { tag: a.tagName, text: a.textContent, start: a.getBoundingClientRect().left, edge: head.getBoundingClientRect().right };
        })()`)) as { tag: string; text: string; start: number; edge: number };
        expect([r.tag, r.text]).toEqual(['A', 'Book 06:15']);
        expect(r.start).toBeGreaterThanOrEqual(r.edge - 1);
      } finally {
        await page.close();
      }
    },
    60_000
  );

  it.runIf(installed)(
    'paints the pinned headings in the dark tone’s own ground and text, whatever text colour the section is given (#3454)',
    async () => {
      const page = await open('on-inverse', 390);
      try {
        const read = () =>
          page.evaluate(`(() => {
            const section = document.querySelector('section.so-table');
            const head = ${REGION}.querySelector('tbody th');
            const s = getComputedStyle(section);
            const h = getComputedStyle(head);
            return { tone: section.className.includes('so-table--tone-inverse'), ground: s.backgroundColor, ink: s.color, fill: h.backgroundImage, text: h.color };
          })()`) as Promise<{ tone: boolean; ground: string; ink: string; fill: string; text: string }>;
        const before = await read();
        expect(before.tone).toBe(true);
        // The fill is the section's own dark ground, drawn over the canvas.
        expect(before.fill).toContain(before.ground);
        // Its text is the dark tone's own, not the page's.
        expect(before.text).toBe(before.ink);
        // A placement that gives the section other text keeps the headings readable on their dark fill.
        await page.evaluate(`document.querySelector('section.so-table').style.color = 'rgb(17, 17, 17)'`);
        const after = await read();
        expect(after.fill).toBe(before.fill);
        expect(after.text).toBe(before.text);
        expect(after.text).not.toBe('rgb(17, 17, 17)');
      } finally {
        await page.close();
      }
    },
    60_000
  );

  it.runIf(installed)(
    'lets the first column scroll away with the rest when it is not row headings',
    async () => {
      const page = await open('off-default', 390);
      try {
        const r = await scrolledToEnd(page, name === 'chromium');
        expect(r.heads.every((h) => h.end <= 0 && h.scope === null)).toBe(true);
      } finally {
        await page.close();
      }
    },
    60_000
  );
});
