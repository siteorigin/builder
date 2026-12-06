/**
 * The New project starter grid (#3757), in a real browser: a theme can ship any number of starters, and the grid wraps
 * them so no card is squeezed under a readable width, where it used to force one non-wrapping row.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// Imported only so a change reaches this test through the import graph; the page reads the stylesheet from disk.
import "../../src/renderer/src/components/ProjectDialogs.css?raw";

const installed = existsSync(chromium.executablePath());
const rule =
  readFileSync(
    resolve("src/renderer/src/components/ProjectDialogs.css"),
    "utf8",
  ).match(/\.starter-grid\s*\{[^}]*\}/)?.[0] ?? "";

describe.skipIf(!installed)("Starter grid wrapping (#3757)", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  async function layout(count: number): Promise<{ widths: number[]; rows: number }> {
    const pg = await browser.newPage();
    try {
      // The dialog's body at its widest: 960px less its padding.
      await pg.setContent(
        `<style>${rule} body{margin:0} #w{width:888px} .starter-card{min-width:0;height:40px}</style>
         <div id="w" class="starter-grid">${"<button class='starter-card'></button>".repeat(count)}</div>`,
      );
      return JSON.parse(
        (await pg.evaluate(`JSON.stringify((() => {
          const r = [...document.querySelectorAll(".starter-card")].map((e) => e.getBoundingClientRect());
          return { widths: r.map((x) => Math.round(x.width)), rows: new Set(r.map((x) => Math.round(x.top))).size };
        })())`)) as string,
      );
    } finally {
      await pg.close();
    }
  }

  it("has the rule", () => {
    expect(rule).toContain("repeat(auto-fit");
  });

  it("keeps the usual five in one row", async () => {
    const l = await layout(5);
    expect(l.rows).toBe(1);
    expect(Math.min(...l.widths)).toBeGreaterThanOrEqual(160);
  });

  it("wraps seven rather than squeezing them", async () => {
    const l = await layout(7);
    expect(l.rows).toBe(2);
    expect(Math.min(...l.widths)).toBeGreaterThanOrEqual(160);
  });

  it("still gives two their halves", async () => {
    const l = await layout(2);
    expect(l.rows).toBe(1);
    expect(l.widths[0]).toBeGreaterThan(400);
  });
});
