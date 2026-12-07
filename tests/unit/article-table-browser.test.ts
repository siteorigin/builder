/**
 * A Markdown table in an entry's text, as a real browser lays it out at phone width (#3143): Foundation's body lets a
 * word break anywhere, and a table's cells must not inherit that, or the table squeezes into the column and splits
 * short words mid-word. Its words stay whole and the table scrolls inside its own box, never the page.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getTheme } from '@catalogue/index';
import { ARTICLE_RULES } from '@generator/index';

/** The rules as plain CSS: each `:global(selector)` unwrapped, as Svelte emits it. */
const rules = ARTICLE_RULES.replace(/:global\((.*)\) \{/g, '$1 {');

const table = (rows: string[][]) =>
  `<div class="so-rich__table"><table><thead><tr>${rows[0].map((c) => `<th scope="col">${c}</th>`).join('')}</tr></thead><tbody>${rows
    .slice(1)
    .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`)
    .join('')}</tbody></table></div>`;

/** The entry's text in a column with 16px gutters; `row` lays the column out as a flex row, with the text its item or
 * (`nested`) inside a plain block that is. */
const page = (body: string, row: false | 'item' | 'nested' = false) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>${getTheme('foundation').baseCss}\n${rules}\nbody{margin:0;font:16px/1.5 Arial,sans-serif}.so-container{padding-inline:16px}</style></head><body><div class="so-container"${row ? ' style="display:flex"' : ''}>${row === 'nested' ? '<div>' : ''}<div class="so-rich so-article-body"><p>Before the table.</p>${body}</div>${row === 'nested' ? '</div>' : ''}</div></body></html>`;

const STEPS = [
  ['Step', 'What to do', 'Why it matters'],
  [
    '1. Inspect',
    'Walk the whole site on a phone and note every page that reads poorly or loads slowly',
    'Visitors judge a business by its slowest, hardest page'
  ],
  [
    '2. Sharpen',
    'Rewrite the headings and opening lines so each page says what it offers straight away',
    'Clear openings keep people reading past the first screen'
  ],
  [
    '3. Publish',
    'Ship the changes and watch the enquiries that come in over the next month',
    'Measured results show which changes are worth keeping'
  ]
];

/** Five columns whose whole words alone are wider than a phone's column. */
const WIDE = [
  ['Responsibility', 'Accessibility', 'Recommendation', 'Implementation', 'Documentation'],
  ['Headings', 'Contrast', 'Simplify', 'Templates', 'Handbook'],
  ['Navigation', 'Keyboard', 'Consolidate', 'Components', 'Changelog']
];

/** Every word in the table's cells that the browser splits across two lines. A script string: the test files are
 * type-checked without the DOM library. */
const splitWords = (p: Page) =>
  p.evaluate<string[]>(`(() => {
    const split = [];
    for (const cell of document.querySelectorAll('.so-rich__table :is(th, td)')) {
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (const m of (node.textContent || '').matchAll(/\\S+/g)) {
          const range = document.createRange();
          range.setStart(node, m.index);
          range.setEnd(node, m.index + m[0].length);
          const lines = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)));
          if (lines.size > 1) split.push(m[0]);
        }
      }
    }
    return split;
  })()`);

/** The page's width against the viewport; the table's box, what it holds, how it overflows, and the table's own width. */
const sizes = (p: Page) =>
  p.evaluate<{ page: number; viewport: number; box: number; content: number; overflow: string; table: number }>(`(() => {
    const box = document.querySelector('.so-rich__table');
    return {
      page: document.documentElement.scrollWidth,
      viewport: innerWidth,
      box: box.clientWidth,
      content: box.scrollWidth,
      overflow: getComputedStyle(box).overflowX,
      table: box.querySelector('table').getBoundingClientRect().width
    };
  })()`);

describe.skipIf(!existsSync(chromium.executablePath()))('a Markdown table in an entry at phone width', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  const open = async (html: string, width = 390) => {
    const p = await browser.newPage({ viewport: { width, height: 800 } });
    await p.setContent(html);
    return p;
  };

  it('keeps every word whole in a table that fits the column', async () => {
    const p = await open(page(table(STEPS)));
    expect(await splitWords(p)).toEqual([]);
    const s = await sizes(p);
    expect(s.page).toBeLessThanOrEqual(s.viewport);
    expect(s.content).toBe(s.box);
    await p.close();
  });

  it('scrolls a table too wide for the column inside its box, not the page', async () => {
    const p = await open(page(table(WIDE)));
    expect(await splitWords(p)).toEqual([]);
    const s = await sizes(p);
    expect(s.page).toBeLessThanOrEqual(s.viewport);
    expect(s.content).toBeGreaterThan(s.box);
    expect(s.overflow).toBe('auto');
    await p.close();
  });

  for (const row of ['item', 'nested'] as const) {
    it(`scrolls a wide table inside its box when the entry sits in a row (${row})`, async () => {
      const p = await open(page(table(WIDE), row));
      expect(await splitWords(p)).toEqual([]);
      const s = await sizes(p);
      expect(s.page).toBeLessThanOrEqual(s.viewport);
      expect(s.content).toBeGreaterThan(s.box);
      expect(s.overflow).toBe('auto');
      await p.close();
    });
  }

  it('keeps a table readable when the entry sizes to its content', async () => {
    const narrow = table([
      ['Plan', 'Price'],
      ['Starter', '£20'],
      ['Studio', '£60']
    ]).replace('<div class="so-rich__table">', '<div class="so-rich__table" style="margin:0">');
    const p = await open(
      `<!doctype html><html><head><meta charset="utf-8"><style>${getTheme('foundation').baseCss}\n${rules}\nbody{margin:0;font:16px/1.5 Arial,sans-serif}</style></head><body><div style="display:flex;align-items:flex-start"><div class="so-rich so-article-body" style="flex:none">${narrow}</div><p style="flex:1">Beside</p></div></body></html>`
    );
    const s = await sizes(p);
    expect(s.box).toBe(256);
    expect(s.table).toBe(s.box);
    expect(s.page).toBeLessThanOrEqual(s.viewport);
    await p.close();
  });

  it('lets a narrow table fill the column without scrolling', async () => {
    const p = await open(
      page(
        table([
          ['Plan', 'Price'],
          ['Starter', '£20'],
          ['Studio', '£60']
        ])
      )
    );
    expect(await splitWords(p)).toEqual([]);
    const s = await sizes(p);
    expect(s.content).toBe(s.box);
    expect(s.table).toBe(s.box);
    expect(s.page).toBeLessThanOrEqual(s.viewport);
    await p.close();
  });
});
