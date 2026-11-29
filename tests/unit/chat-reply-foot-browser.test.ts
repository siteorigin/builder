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

// The markup ReplyTurn renders: the outcome's icon and words, with the step count and caret when there are details.
const label = (words: string) =>
  `<span class="reply-icon" aria-hidden="true"><svg></svg></span><span class="reply-label">${words}</span>`;
const toggle = `<button class="reply-toggle" aria-expanded="false">${label("Answered · site unchanged")}<span class="reply-count"><span aria-hidden="true"> · </span><span class="sr-only">, </span>10 steps</span><svg class="caret" aria-hidden="true"></svg></button>`;
const outcome = `<span class="reply-outcome">${label("No changes made")}</span>`;
const usage = (text: string) => `<span class="result-usage">${text}</span>`;
const TOKENS = "25,142 tokens, 11,434 from cache";
// Wider than any footer row at the narrowest width, so only its own wrapping keeps it inside the panel.
const HUGE = "1,234,567,890 tokens, 1,234,567,890 from cache";
const page = (width: number) => `<!doctype html><style>${css}
  body { margin: 0; font: 13px/1.5 sans-serif; }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
  .panel { width: ${width}px; overflow: auto; }
</style><div class="panel">
<div class="reply"><div class="reply-foot" id="toggle">${toggle}${usage(TOKENS)}</div></div>
<div class="reply"><div class="reply-foot" id="outcome">${outcome}${usage(TOKENS)}</div></div>
<div class="reply"><div class="reply-foot" id="huge">${outcome}${usage(HUGE)}</div></div></div>`;

type Measure = {
  scrolls: boolean;
  overflows: string[];
  toggleLines: number;
  outcomeLines: number;
  hugeUsageLines: number;
  oneRow: boolean;
  usageFlushRight: boolean;
};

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

    const measure = async (width: number) => {
      const tab = await browser.newPage();
      try {
        await tab.setContent(page(width));
        return await tab.evaluate<Measure>(`(() => {
          const panel = document.querySelector('.panel');
          const right = panel.getBoundingClientRect().right + 0.5;
          const overflows = [];
          for (const el of document.querySelectorAll('.reply-foot > *'))
            if (el.getBoundingClientRect().right > right) overflows.push(el.closest('.reply-foot').id + ' ' + el.className);
          // Lines of visible words: the distinct tops of their text nodes' boxes, leaving icons and hidden text out.
          const lines = (root) => {
            const tops = new Set();
            const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            for (let n = walk.nextNode(); n; n = walk.nextNode()) {
              if (n.parentElement.closest('.sr-only')) continue;
              const range = document.createRange();
              range.selectNodeContents(n);
              for (const r of range.getClientRects()) if (r.width > 0) tops.add(Math.round(r.top));
            }
            return tops.size;
          };
          const foot = document.getElementById('outcome');
          const [o, u] = [foot.querySelector('.reply-outcome'), foot.querySelector('.result-usage')].map((el) => el.getBoundingClientRect());
          return {
            scrolls: panel.scrollWidth > panel.clientWidth,
            overflows,
            toggleLines: lines(document.querySelector('#toggle .reply-toggle')),
            outcomeLines: lines(document.querySelector('#outcome .reply-outcome')),
            hugeUsageLines: lines(document.querySelector('#huge .result-usage')),
            oneRow: u.top < o.bottom,
            usageFlushRight: Math.abs(u.right - foot.getBoundingClientRect().right + parseFloat(getComputedStyle(foot).paddingRight)) < 1,
          };
        })()`);
      } finally {
        await tab.close();
      }
    };

    // The right dock is at least 300px wide; 260px stands for its content box, and 200px for a panel narrower than the
    // outcome and its step count, which may wrap but still never run past the edge.
    for (const width of [200, 260, 300, 360])
      it(`fits the panel at ${width}px without squeezing the outcome`, async () => {
        const r = await measure(width);
        expect(r.scrolls).toBe(false);
        expect(r.overflows).toEqual([]);
        // A token count wider than its own row wraps inside the panel rather than running past it.
        if (width === 200) expect(r.hugeUsageLines).toBeGreaterThan(1);
        if (width >= 260) {
          // The outcome and its step count stay on one line whenever that line fits the panel.
          expect(r.toggleLines).toBe(1);
          expect(r.outcomeLines).toBe(1);
        }
        // Where both fit, the tokens stay on the outcome's line, against its right edge.
        if (width >= 360) expect(r.oneRow).toBe(true);
        expect(r.usageFlushRight).toBe(true);
      });
  },
);
