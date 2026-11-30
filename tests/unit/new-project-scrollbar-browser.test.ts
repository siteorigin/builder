/**
 * New project near its destination's wrap point (#2143), in a real browser. The previews' height follows whether the
 * destination wraps (--np-path), and the destination wraps by the body's width, which a classic scrollbar takes from:
 * without a reserved gutter the two fed each other every frame. The body keeps its width whether or not it scrolls.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// Imported only so a change to the dialog or its styles reaches this test through the import graph (CI runs the tests a
// pull request's changes reach); the page reads the stylesheet from disk below.
import "../../src/renderer/src/components/ProjectDialogs.css?raw";
import "../../src/renderer/src/components/ProjectDialogs.tsx?raw";

const installed = existsSync(chromium.executablePath());
const css = readFileSync(
  resolve("src/renderer/src/components/ProjectDialogs.css"),
  "utf8",
);
const gutter =
  css.match(/\.modal-body:has\(> \.new-project-form\)\s*\{[^}]*\}/)?.[0] ?? "";

/** The dialog's moving parts, reduced: a scrolling body, a form whose art height shrinks by the path's extra lines. */
function page(rule: string): string {
  return `<style>
    body { margin: 0; }
    .modal { width: 400px; max-height: 300px; display: flex; flex-direction: column; overflow: hidden; }
    .modal-body { overflow: auto; font: 13px/20px monospace; }
    .modal-body::-webkit-scrollbar { width: 15px; }
    ${rule}
    #p { min-height: 20px; margin: 0; word-break: break-all; }
    .art { height: calc(var(--np-path, 0px) * -2 + 290px); background: #ccc; }
  </style>
  <div class="modal"><div class="modal-body"><div class="new-project-form"><p id="p"></p><div class="art"></div></div></div></div>
  <script>
    const form = document.querySelector('.new-project-form'), p = document.getElementById('p');
    new ResizeObserver(() => form.style.setProperty('--np-path', Math.max(0, p.offsetHeight - 20) + 'px')).observe(p);
  </script>`;
}

describe.skipIf(!installed)("New project body width (#2143)", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({
      ignoreDefaultArgs: ["--hide-scrollbars"],
    });
  });
  afterAll(async () => {
    await browser?.close();
  });

  /** Types characters until the path sits one short of wrapping, then reports how often the art's top moved over a second. */
  async function moves(rule: string): Promise<number> {
    const pg = await browser.newPage();
    try {
      await pg.setContent(page(rule));
      // Grow the text to the widest that still fits one line, then one character more at each width found.
      // Page code goes in as strings: this file is type-checked without the DOM lib.
      const n = (await pg.evaluate(`(() => {
        const p = document.getElementById("p");
        let i = 1;
        for (; i < 400; i++) {
          p.textContent = "x".repeat(i);
          if (p.offsetHeight > 20) break;
        }
        return i;
      })()`)) as number;
      let count = 0;
      for (let len = n - 5; len <= n + 5; len++) {
        await pg.evaluate(
          `document.getElementById("p").textContent = "x".repeat(${len})`,
        );
        const samples = (await pg.evaluate(`new Promise((done) => {
          const out = [];
          const art = document.querySelector(".art");
          const tick = () => {
            out.push(art.getBoundingClientRect().height);
            out.length < 20 ? requestAnimationFrame(tick) : done(out);
          };
          tick();
        })`)) as number[];
        count += new Set(samples.slice(5)).size - 1;
      }
      return count;
    } finally {
      await pg.close();
    }
  }

  it("reserves the scrollbar gutter", () => {
    expect(gutter).toContain("scrollbar-gutter: stable");
  });

  it("settles at every path length, where an unreserved scrollbar oscillates", async () => {
    // The control: without the gutter, the same model does oscillate, so a pass below is the gutter's doing.
    expect(await moves("")).toBeGreaterThan(0);
    expect(await moves(gutter)).toBe(0);
  });
});
