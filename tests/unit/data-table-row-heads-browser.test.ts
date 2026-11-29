/**
 * Foundation's Data table with row headings, scrolled sideways in a real browser (#1878). A wide table scrolls inside its
 * own region; with the first column as row headings, those headings stay pinned at the region's start while the values
 * scroll past, on a phone at 390 CSS pixels and at 320 with enlarged text, and never take so much of the region that the
 * values have no room. The exported Home page is rendered on the server as the static site ships it, with the theme's
 * stylesheets and the sections' scoped styles.
 */
import { existsSync } from "node:fs";
import {
  chromium,
  webkit,
  type Browser,
  type BrowserType,
  type Page,
} from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { InstanceNode } from "@shared/types";
import { createStarterState } from "@catalogue/starters";
import { installComponent, makeInstance } from "@engine/install";
import { STYLES_DIR, generateProject } from "@generator/index";
import { removeRendered, serverHtml } from "./generated-site";
import { scopedStyles } from "./fixtures/split-layout-styles";

const ORIGIN = "https://timetable.test";

const HEADERS = [
  "Station",
  "First train",
  "Second train",
  "Third train",
  "Last train",
  "Platform",
  "Boarding assistance",
  "Cycle spaces",
];
/** One station name long enough to wrap, and one unbroken word longer than any narrow column. */
const STATIONS = [
  "Abbotsford Junction",
  "Kingsbridge Harbour and Ferry Terminal",
  "Llanfairpwllgwyngyllgogerychwyrndrobwll",
  "Marston Vale",
];

function exportedSite(rowHeaders: boolean, tone: string) {
  const s = createStarterState("business", "Timetable Studio", false);
  const home = s.pages[s.site.homePageId];
  const columns = HEADERS.map((label, c) => ({ id: `col_${c}`, label }));
  const rows = STATIONS.map((station, r) => ({
    id: `row_${r}`,
    cells: Object.fromEntries(
      columns.map((col, c) => [
        col.id,
        c === 0 ? station : c === 6 ? "Book 24 hours ahead" : `0${r + 6}:${c}5`,
      ]),
    ),
  }));
  const node: InstanceNode = makeInstance(
    s.components[installComponent(s, "data.table")],
    {
      table: { columns, rows },
      caption: "Weekday departures",
      rowHeaders,
      variant_tone: tone,
    },
  );
  home.nodes[node.id] = node;
  home.rootIds = [node.id];
  return generateProject(s);
}

async function pageHtml(rowHeaders: boolean, tone: string): Promise<string> {
  const files = exportedSite(rowHeaders, tone);
  const { css, ssr } = scopedStyles(
    files,
    files,
    await serverHtml(files, "data-table-row-heads-"),
  );
  const styles = [
    ...["tokens", "theme", "components", "site"].map(
      (f) => files.get(`${STYLES_DIR}/${f}.css`) ?? "",
    ),
    css,
  ].join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${styles}</style></head><body><div id="app">${ssr}</div></body></html>`;
}

/** The table's scrolling region, in the page. */
const REGION = `document.querySelector('[class*="so-table__scroll"]')`;

interface Reading {
  overflow: number;
  pageOverflow: number;
  regionWidth: number;
  /** Per body row: where its heading sits against the region, and whether it is what the visitor sees there. */
  heads: Array<{
    left: number;
    right: number;
    width: number;
    onTop: boolean;
    scope: string | null;
  }>;
  /** The column heading over the row headings: pinned with them. */
  corner: { left: number; right: number; onTop: boolean };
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
  if (keyboard) {
    await page.focus('[class*="so-table__scroll"]');
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(`${REGION}.scrollLeft > 0`, undefined, {
      timeout: 5_000,
    });
  }
  await page.evaluate(
    `(() => { const el = ${REGION}; el.style.scrollBehavior = 'auto'; el.scrollLeft = el.scrollWidth; })()`,
  );
  return (await page.evaluate(`(() => {
    const el = ${REGION};
    const box = () => el.getBoundingClientRect();
    const rel = (r) => ({ left: Math.round(r.left - box().left), right: Math.round(r.right - box().left), width: Math.round(r.width) });
    // What the visitor sees just inside the cell's start edge, with the page scrolled down to the cell.
    const onTop = (cell) => {
      window.scrollTo(0, window.scrollY + cell.getBoundingClientRect().top - 4);
      const r = cell.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + Math.min(8, r.width / 2), r.top + Math.min(12, r.height / 2));
      return !!hit && (hit === cell || cell.contains(hit));
    };
    const heads = [...el.querySelectorAll('tbody tr')].map((tr) => {
      const cell = tr.firstElementChild;
      return { ...rel(cell.getBoundingClientRect()), onTop: onTop(cell), scope: cell.getAttribute('scope') };
    });
    const cornerCell = el.querySelector('thead th');
    const edge = Math.max(...heads.map((h) => h.right));
    const words = [...el.querySelectorAll('tr > :last-child')].map((c) => {
      const range = document.createRange();
      range.selectNodeContents(c);
      return rel(range.getBoundingClientRect());
    });
    return {
      overflow: el.scrollWidth - el.clientWidth,
      pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      regionWidth: Math.round(box().width),
      heads,
      corner: { ...rel(cornerCell.getBoundingClientRect()), onTop: onTop(cornerCell) },
      valueRoom: Math.round(box().width - edge),
      lastTextInView: words.every((w) => w.left >= edge && w.right <= Math.round(box().width) + 1)
    };
  })()`)) as Reading;
}

const ENGINES: Array<[string, BrowserType]> = [
  ["chromium", chromium],
  ["webkit", webkit],
];

afterAll(removeRendered);

describe.each(ENGINES)(
  "a wide Data table with row headings, scrolled to its last column in %s",
  (name, engine) => {
    const installed = existsSync(engine.executablePath());
    let browser: Browser;
    const bodies = new Map<string, string>();

    beforeAll(async () => {
      if (!installed) return;
      for (const tone of ["default", "inverse"])
        bodies.set(`on-${tone}`, await pageHtml(true, tone));
      bodies.set("off-default", await pageHtml(false, "default"));
      browser = await engine.launch({ headless: true, timeout: 30_000 });
    }, 120_000);

    afterAll(async () => {
      await browser?.close();
    });

    async function open(
      key: string,
      width: number,
      textScale = 1,
    ): Promise<Page> {
      const page = await browser.newPage({ viewport: { width, height: 4000 } });
      const body = bodies
        .get(key)!
        .replace(
          "</head>",
          textScale === 1
            ? "</head>"
            : `<style>html { font-size: ${textScale * 100}%; }</style></head>`,
        );
      await page.route(`${ORIGIN}/**`, (route) =>
        route.fulfill({ contentType: "text/html; charset=utf-8", body }),
      );
      await page.goto(`${ORIGIN}/`);
      return page;
    }

    it.runIf(installed).each([
      ["390 CSS pixels", "on-default", 390, 1],
      [
        "320 CSS pixels with enlarged text, on the dark tone",
        "on-inverse",
        320,
        2,
      ],
    ] as Array<[string, string, number, number]>)(
      "keeps every row heading in view beside the values at %s",
      async (_label, key, width, scale) => {
        const page = await open(key, width, scale);
        try {
          const r = await scrolledToEnd(page, name === "chromium");
          // The table is wider than its region, which scrolled; the page itself never does.
          expect(r.overflow).toBeGreaterThan(100);
          expect(r.pageOverflow).toBe(0);
          expect(r.lastTextInView).toBe(true);
          for (const [i, h] of r.heads.entries()) {
            // Pinned at the region's start, painted over the values that slid beneath it, and still a row heading.
            expect(h.left, STATIONS[i]).toBeGreaterThanOrEqual(-1);
            expect(h.left, STATIONS[i]).toBeLessThanOrEqual(1);
            expect(h.onTop, STATIONS[i]).toBe(true);
            expect(h.scope, STATIONS[i]).toBe("row");
            // Never more than about two fifths of the region, so the values beside it have room.
            expect(h.width, STATIONS[i]).toBeLessThanOrEqual(
              Math.ceil(r.regionWidth * 0.42),
            );
          }
          expect(r.corner.left).toBeLessThanOrEqual(1);
          expect(r.corner.onTop).toBe(true);
          expect(r.valueRoom).toBeGreaterThanOrEqual(
            Math.floor(r.regionWidth * 0.55),
          );
        } finally {
          await page.close();
        }
      },
      60_000,
    );

    it.runIf(installed)(
      "lets the first column scroll away with the rest when it is not row headings",
      async () => {
        const page = await open("off-default", 390);
        try {
          const r = await scrolledToEnd(page, name === "chromium");
          expect(r.heads.every((h) => h.right <= 0 && h.scope === null)).toBe(
            true,
          );
        } finally {
          await page.close();
        }
      },
      60_000,
    );
  },
);
