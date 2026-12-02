/**
 * A turn that changed nothing ends in one footer line: its outcome, its step count, in Developer mode its tokens
 * (#1800), and Copy at the right edge (#3077). In a real browser with the real Chat.css, that line wraps onto a second
 * one when the panel is narrow rather than squeezing the outcome into a narrow column or pushing the token count past
 * the panel's edge.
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
// CopyText, compact: a 24px glyph button and its status line for screen readers.
const copy = `<button type="button" class="btn btn-sm btn-ghost copy-text compact reply-copy" aria-label="Copy reply"><svg aria-hidden="true"></svg></button><span class="sr-only" role="status"></span>`;
const TOKENS = "25,142 tokens, 11,434 from cache";
// Wider than any footer row at the narrowest width, so only its own wrapping keeps it inside the panel.
const HUGE = "1,234,567,890 tokens, 1,234,567,890 from cache";
const page = (width: number) => `<!doctype html><style>${css}
  body { margin: 0; font: 13px/1.5 sans-serif; }
  .sr-only { position: absolute; top: 0; left: 0; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
  .btn { display: inline-flex; align-items: center; border: 0; background: none; }
  /* The chat log's gutters, which Copy's -4px margin reaches into. */
  .panel { position: relative; width: ${width}px; padding: 0 14px 0 12px; overflow: auto; }
</style><div class="panel">
<div class="reply"><div class="reply-foot turn-foot" id="toggle">${toggle}${usage(TOKENS)}${copy}</div></div>
<div class="reply"><div class="reply-foot turn-foot" id="outcome">${outcome}${usage(TOKENS)}${copy}</div></div>
<div class="reply"><div class="reply-foot turn-foot" id="huge">${outcome}${usage(HUGE)}${copy}</div></div></div>`;

type Measure = {
  scrolls: boolean;
  overflows: string[];
  toggleLines: number;
  outcomeLines: number;
  hugeUsageLines: number;
  oneRow: boolean;
  usageFollowsOutcome: boolean;
  copyFlushRight: boolean[];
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
          const style = getComputedStyle(panel);
          const right = panel.getBoundingClientRect().right - parseFloat(style.paddingRight) + 0.5;
          const overflows = [];
          // Inside the panel's content box; Copy alone reaches 2px past it, into the gutter, by its own -4px margin.
          for (const el of document.querySelectorAll('.reply-foot > :not(.sr-only)'))
            if (el.getBoundingClientRect().right > right + (el.matches('.copy-text') ? 2 : 0)) overflows.push(el.closest('.reply-foot').id + ' ' + el.className);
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
            usageFollowsOutcome: Math.abs(u.left - o.right - parseFloat(getComputedStyle(foot).columnGap)) < 1,
            copyFlushRight: [...document.querySelectorAll('.reply-foot')].map((f) => {
              const end = f.getBoundingClientRect().right - parseFloat(getComputedStyle(f).paddingRight) + 4;
              return Math.abs(f.querySelector('.copy-text').getBoundingClientRect().right - end) < 1;
            }),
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
        // Where both fit, the tokens stay on the outcome's line, right after it; Copy keeps the right edge.
        if (width >= 360) {
          expect(r.oneRow).toBe(true);
          expect(r.usageFollowsOutcome).toBe(true);
        }
        expect(r.copyFlushRight).toEqual([true, true, true]);
      });
  },
);
