/**
 * A turn that changed nothing ends in one footer line: its outcome, its step count, and in Developer mode its tokens
 * (#1800). In a real browser with the real Chat.css, that line wraps onto a second one when the panel is narrow rather
 * than squeezing the outcome into a narrow column or pushing the token count past the panel's edge.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Read, not imported: Vitest hands a stylesheet's ?raw import over empty.
const css = readFileSync(resolve("src/renderer/src/panels/Chat.css"), "utf8");
const browserInstalled = existsSync(chromium.executablePath());

const toggle = `<button class="reply-toggle" aria-expanded="false"><span class="reply-icon"><svg></svg></span><span class="reply-label">Answered · site unchanged</span><span class="reply-count"><span aria-hidden="true"> · </span>10 steps</span><svg class="caret"></svg></button>`;
const outcome = `<span class="reply-outcome">No changes made</span>`;
const usage = `<span class="result-usage">25,142 tokens, 11,434 from cache</span>`;
const page = (width: number) => `<!doctype html><style>${css}
  body { margin: 0; font: 13px/1.5 sans-serif; }
  .panel { width: ${width}px; overflow: auto; }
</style><div class="panel"><div class="reply"><div class="reply-foot" id="a">${toggle}${usage}</div></div>
<div class="reply"><div class="reply-foot" id="b">${outcome}${usage}</div></div></div>`;

describe.skipIf(!browserInstalled)(
  "reply footer with Developer mode tokens, in a browser",
  () => {
    let browser: Browser;
    beforeAll(async () => {
      browser = await chromium.launch({
        headless: true,
        executablePath: chromium.executablePath(),
      });
    });
    afterAll(async () => {
      await browser?.close();
    });

    // The right dock is at least 300px wide; 260px stands for its content box, and 200px for a panel narrower than the
    // outcome itself, which may wrap but still never runs past the edge.
    for (const width of [200, 260, 300, 360])
      it(`fits the panel at ${width}px without squeezing the outcome`, async () => {
        const tab = await browser.newPage();
        try {
          await tab.setContent(page(width));
          const r = await tab.evaluate<{
            scrolls: boolean;
            overflows: string[];
            outcomeLines: number[];
          }>(`(() => {
          const panel = document.querySelector('.panel');
          const right = panel.getBoundingClientRect().right + 0.5;
          const overflows = [];
          for (const el of document.querySelectorAll('.reply-foot > *'))
            if (el.getBoundingClientRect().right > right) overflows.push(el.className);
          // The outcome and its step count stay on one line whenever that line fits the panel.
          const lines = (el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            return new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size;
          };
          return {
            scrolls: panel.scrollWidth > panel.clientWidth,
            overflows,
            outcomeLines: [lines(document.querySelector('.reply-label')), lines(document.querySelector('.reply-outcome'))],
          };
        })()`);
          expect(r.scrolls).toBe(false);
          expect(r.overflows).toEqual([]);
          if (width >= 260) expect(r.outcomeLines).toEqual([1, 1]);
        } finally {
          await tab.close();
        }
      });
  },
);
