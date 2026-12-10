/**
 * Foundation's Key facts on a right-to-left page, in a real browser (#2873). A value takes its direction from its own
 * words, not the page's: "1,250 R" (an amount with a Latin currency letter after it) would otherwise read "R 1,250", and a
 * time range or phone number, which have no letters at all, would lay their groups out right to left. Arabic values
 * still read right to left, and every value, plain or linked, stays on the page's start edge. The exported Home page is
 * rendered on the server as the static site ships it.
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

const ORIGIN = 'https://rtl-facts.test';
const AMOUNT = '1,250 R';
const CODE = 'TOUR-42';
const HOURS = '09:00–17:00';
const PHONE = '+27 00 000 0000';
const DATE = '12 أبريل 2027';
const DURATION = '90 دقيقة';
/** Two lines: each takes its direction from its own words, the amount left to right and the Arabic note right to left. */
const TWO_LINES = '1,250 R\nمغلق السبت';
const MAP = { type: 'url', target: 'https://maps.example.com/tour' } as const;

/** Each value twice, as a plain value and as a link to a map (a link that is neither `tel:` nor `mailto:`). */
const VALUES = [AMOUNT, CODE, HOURS, PHONE, DATE, DURATION, TWO_LINES];

function exportedSite() {
  const s = createStarterState('business', 'Cedar Tours', false);
  const home = s.pages[s.site.homePageId];
  const items = [
    ...VALUES.map((value, i) => ({ id: `plain_${i}`, label: 'السعر', value })),
    ...VALUES.map((value, i) => ({ id: `linked_${i}`, label: 'الموقع', value, link: MAP }))
  ];
  const node: InstanceNode = makeInstance(s.components[installComponent(s, 'block.facts')], { heading: 'الجولة', items });
  home.nodes[node.id] = node;
  home.rootIds = [node.id];
  return generateProject(s);
}

async function pageHtml(): Promise<string> {
  const files = exportedSite();
  const { css, ssr } = scopedStyles(files, files, await serverHtml(files, 'facts-rtl-values-'));
  const styles = [
    ...['tokens', 'theme', 'components', 'site'].map((f) => files.get(`${STYLES_DIR}/${f}.css`) ?? ''),
    routeCss(files),
    css
  ].join('\n');
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${styles}</style></head><body><div id="app">${ssr}</div></body></html>`;
}

interface ValueReading {
  /** Each line's characters in the order they appear on screen, from left to right, top line first. */
  lines: string[];
  /** The link the value's words sit in, if any. */
  href: string | null;
  /** Room between the value's words and its cell's right edge, where a right-to-left cell starts. */
  right: number;
}

/** Each value cell's characters sorted by where they paint, and how far its words sit from the cell's start. */
async function readValues(page: Page): Promise<ValueReading[]> {
  return (await page.evaluate(`(() => {
    return [...document.querySelectorAll('.facts__value-cell')].map((cell) => {
      const chars = [];
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        for (let i = 0; i < n.data.length; i++) {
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
      const tops = [...new Set(chars.map((c) => c.top))].sort((a, b) => a - b);
      return {
        lines: tops.map((top) => chars.filter((c) => c.top === top).sort((a, b) => a.x - b.x).map((c) => c.ch).join('')),
        href: cell.querySelector('a')?.getAttribute('href') ?? null,
        right: Math.round(box.right - parseFloat(getComputedStyle(cell).paddingRight) - words.right)
      };
    });
  })()`)) as ValueReading[];
}

const ENGINES: Array<[string, BrowserType]> = [
  ['chromium', chromium],
  ['webkit', webkit]
];

afterAll(removeRendered);

describe.each(ENGINES)('Key facts on a right-to-left page in %s', (_name, engine) => {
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
    'reads amounts, codes, hours and phone numbers as written, and Arabic values right to left, plain or linked (#2873)',
    async () => {
      const page: Page = await browser.newPage({ viewport: { width: 1280, height: 1600 } });
      try {
        await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body }));
        await page.goto(`${ORIGIN}/`);
        const cells = await readValues(page);
        expect(cells).toHaveLength(VALUES.length * 2);
        const written = (v: string) => v.replace(/ /g, '');
        const reversed = (v: string) => [...written(v)].reverse().join('');
        // Arabic runs paint right to left; the figures inside them keep their own order.
        const arabic = (v: string) => {
          const [figures, ...words] = v.split(' ');
          return v === DATE ? `${words[1]}${reversed(words[0])}${figures}` : `${reversed(words.join(' '))}${figures}`;
        };
        const expected = [
          [written(AMOUNT)],
          [written(CODE)],
          [written(HOURS)],
          [written(PHONE)],
          [arabic(DATE)],
          [arabic(DURATION)],
          // Each line of a two-line value finds its own direction.
          [written(AMOUNT), reversed('مغلق السبت')]
        ];
        for (const [i, cell] of cells.entries()) {
          const linked = i >= VALUES.length;
          const kind = linked ? 'linked' : 'plain';
          const value = VALUES[i % VALUES.length];
          // Linked rows really are links, so both the plain and the linked rule are under test.
          expect(cell.href, `${kind} ${value}`).toBe(linked ? MAP.target : null);
          expect(cell.lines, `${kind} ${value}`).toEqual(expected[i % VALUES.length]);
          // Every value still starts on the page's start edge, the cell's right.
          expect(Math.abs(cell.right), `${kind} ${value}`).toBeLessThanOrEqual(1);
        }
      } finally {
        await page.close();
      }
    },
    60_000
  );
});
