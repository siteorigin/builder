/**
 * Foundation's Data table on a right-to-left page, in a real browser (#2209). A phone number typed as plain words into a
 * cell (digits split by spaces, with a leading "+") has no strong direction of its own, so in a right-to-left cell the
 * bidi algorithm would lay its digit groups out right to left: "+961 1 555 0142" reading "0142 555 1 961+". Words with no
 * letter read left to right, as written, while the cell keeps the page's direction, so a column still lines up on the
 * page's start (or end) edge. A cell with words in it is left in the page's direction, even one that opens with a Latin
 * name. The exported Home page is rendered on the server as the static site ships it.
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

const ORIGIN = 'https://rtl-table.test';
const PHONE = '+961 1 555 0142';
const ARABIC = 'بيروت';
/** A price as Hebrew formatting writes it (Intl.NumberFormat 'he-IL'): no letters, but right-to-left marks set its order. */
const SHEKEL_STYLE = '\u200f25.00\u00a0\u200f$';
/** Arabic words after a Latin name: the page's right-to-left order puts the name at the right and the colon at the left. */
const MIXED = 'ACME فرع بيروت:';
/** Marks alone, no figures: in the page's right-to-left order the arrow runs from the first mark to the second. */
const MARKS = '✗ ← ✓';
/** A column named by figures alone. */
const YEARS = '2025 - 2026';

/**
 * Columns: a phone number as the row's heading, the same number split across a bold span, lined up at the end, then an
 * Arabic branch name, one that opens with a Latin name, a price marked right to left, marks alone, and two phone links.
 */
function exportedSite() {
  const s = createStarterState('business', 'Cedar Studio', false);
  const home = s.pages[s.site.homePageId];
  const columns = [
    { id: 'phone', label: 'الهاتف' },
    { id: 'split', label: YEARS },
    { id: 'end', label: 'الهاتف', align: 'end' },
    { id: 'branch', label: 'الفرع' },
    { id: 'mixed', label: 'الفرع' },
    { id: 'price', label: 'السعر' },
    { id: 'marks', label: 'الحالة' },
    { id: 'links', label: 'الهاتف' }
  ];
  const rows = [
    {
      id: 'row_0',
      cells: {
        phone: PHONE,
        split: [{ text: '+961 ' }, { text: '1 555 0142', strong: true }],
        end: PHONE,
        branch: ARABIC,
        mixed: MIXED,
        price: SHEKEL_STYLE,
        marks: MARKS,
        links: [
          { text: '+1 555 0100', link: { type: 'tel', target: '+1 555 0100' } },
          { text: ' / ' },
          { text: '+1 555 0101', link: { type: 'tel', target: '+1 555 0101' } }
        ]
      }
    }
  ];
  const node: InstanceNode = makeInstance(s.components[installComponent(s, 'data.table')], {
    table: { columns, rows },
    caption: 'الفروع',
    rowHeaders: true
  });
  home.nodes[node.id] = node;
  home.rootIds = [node.id];
  return generateProject(s);
}

async function pageHtml(): Promise<string> {
  const files = exportedSite();
  const { css, ssr } = scopedStyles(files, files, await serverHtml(files, 'data-table-rtl-numbers-'));
  const styles = [
    ...['tokens', 'theme', 'components', 'site'].map((f) => files.get(`${STYLES_DIR}/${f}.css`) ?? ''),
    routeCss(files),
    css
  ].join('\n');
  // Each cell on one line, so reading its characters left to right is reading it.
  const oneLine = '.so-table__cell { white-space: nowrap; }';
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${styles}\n${oneLine}</style></head><body><div id="app">${ssr}</div></body></html>`;
}

interface CellReading {
  /** The cell's characters in the order they appear on screen, from left to right. */
  visual: string;
  /** How many lines its characters sit on. */
  lines: number;
  /** Room between the words and the cell's right and left padding edges. */
  right: number;
  left: number;
}

/** Each cell the selector finds: its characters sorted by where they paint, and where its words sit in it. */
async function readCells(page: Page, selector: string): Promise<CellReading[]> {
  return (await page.evaluate(`(() => {
    const cells = [...document.querySelectorAll(${JSON.stringify(selector)})];
    return cells.map((cell) => {
      const chars = [];
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        for (let i = 0; i < n.data.length; i++) {
          // Spaces and invisible marks paint nothing to read.
          if (/[\\s\\p{Cf}]/u.test(n.data[i])) continue;
          const range = document.createRange();
          range.setStart(n, i);
          range.setEnd(n, i + 1);
          const r = range.getBoundingClientRect();
          chars.push({ ch: n.data[i], x: r.left + r.width / 2, top: Math.round(r.top) });
        }
      }
      const all = document.createRange();
      all.selectNodeContents(cell);
      const words = all.getBoundingClientRect();
      const box = cell.getBoundingClientRect();
      const s = getComputedStyle(cell);
      return {
        visual: chars.sort((a, b) => a.x - b.x).map((c) => c.ch).join(''),
        lines: new Set(chars.map((c) => c.top)).size,
        right: Math.round(box.right - parseFloat(s.paddingRight) - words.right),
        left: Math.round(words.left - box.left - parseFloat(s.paddingLeft))
      };
    });
  })()`)) as CellReading[];
}

const ENGINES: Array<[string, BrowserType]> = [
  ['chromium', chromium],
  ['webkit', webkit]
];

afterAll(removeRendered);

describe.each(ENGINES)('a Data table on a right-to-left page in %s', (_name, engine) => {
  const installed = existsSync(engine.executablePath());
  let browser: Browser;
  let body = '';

  beforeAll(async () => {
    if (!installed) return;
    body = await pageHtml();
    browser = await engine.launch({ headless: true, timeout: 30_000 });
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
  });

  it.runIf(installed)(
    "reads a phone number typed into a cell left to right, and keeps the column on the page's edge (#2209)",
    async () => {
      const page: Page = await browser.newPage({ viewport: { width: 1280, height: 1200 } });
      try {
        await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body }));
        await page.goto(`${ORIGIN}/`);
        const [phone, split, end, branch, mixed, price, marks, links] = await readCells(page, 'tbody tr:first-child > *');
        const [, years] = await readCells(page, 'thead th');
        for (const cell of [phone, split, end, branch, mixed, price, marks, links, years]) expect(cell.lines, cell.visual).toBe(1);
        const digits = PHONE.replace(/ /g, '');
        // The number reads as written, as the row's heading or a value, whether one span or split across a bold one.
        expect(phone.visual).toBe(digits);
        expect(split.visual).toBe(digits);
        expect(end.visual).toBe(digits);
        // Words keep the page's direction: Arabic's first letter paints rightmost, and a Latin name opening Arabic words
        // still sits at the right with the colon at the left.
        expect(branch.visual).toBe([...ARABIC].reverse().join(''));
        expect(mixed.visual.startsWith(':')).toBe(true);
        expect(mixed.visual.endsWith('ACME')).toBe(true);
        // Figures whose own marks say right to left keep that order: the sign at the left, as before.
        expect(price.visual).toBe('$25.00');
        // Marks alone keep the page's order, and so do two phone links, each reading as written on its own: the first
        // at the right, where the cell starts.
        expect(marks.visual).toBe('✓←✗');
        expect(links.visual).toBe('+15550101/+15550100');
        // A column named by figures reads as written too.
        expect(years.visual).toBe('2025-2026');
        // The cell keeps the page's direction: a start-aligned cell sits on the right, an end-aligned one on the left.
        for (const cell of [phone, split, branch, mixed, price, marks, links, years])
          expect(Math.abs(cell.right), cell.visual).toBeLessThanOrEqual(1);
        expect(Math.abs(end.left)).toBeLessThanOrEqual(1);
      } finally {
        await page.close();
      }
    },
    60_000
  );
});
