/**
 * A font file's row header in Assets → Fonts wraps between its parts and never runs under its Remove button (#1788). Every
 * part ("Regular italic", "· Cyrillic Extended", "· 43 KB") stays whole, so before the fix the row had no place to
 * break at all and a long header ran on under the button. The real header is rendered with the editor's own styles in
 * a real browser, in the sidebar at its narrowest (200px), its default (260px) and between.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Read, not imported: Vitest hands a stylesheet's ?raw import over empty.
const CSS = ['styles/tokens.css', 'styles/reset.css', 'styles/primitives.css', 'panels/AssetsPanel.css']
  .map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
  .join('\n');
const browserInstalled = existsSync(chromium.executablePath());

/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const HEAD_PATH = '../../src/renderer/src/panels/FontFaceHead';
let FontFaceHead: FunctionComponent<{ parts: string[]; removeNote?: string; removeLabel: string; onRemove?: () => void }>;

const ROWS = [
  ['Regular', 'Cyrillic Extended', '41 KB'],
  ['Regular italic', 'Cyrillic Extended', '43 KB'],
  ['Bold italic', 'Latin Extended', 'Cyrillic Extended', '128 KB'],
  ['Regular', 'Latin', '20 KB']
];
const row = (parts: string[]) =>
  `<li class="font-face">${renderToStaticMarkup(createElement(FontFaceHead, { parts, removeLabel: 'Remove' }))}</li>`;
const page = (width: number) => `<!doctype html><style>${CSS}
  body { margin: 0; font: 13px/1.5 sans-serif; }
</style><div style="width: ${width}px"><div class="font-list"><ul class="font-faces">${ROWS.map(row).join('')}</ul></div></div>`;

describe.skipIf(!browserInstalled)('font file row header, in a browser', () => {
  let browser: Browser;
  beforeAll(async () => {
    ({ FontFaceHead } = (await import(/* @vite-ignore */ HEAD_PATH)) as { FontFaceHead: typeof FontFaceHead });
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  });
  afterAll(async () => {
    await browser?.close();
  });

  for (const width of [200, 240, 260])
    it(`wraps between parts, clear of the Remove button, in a ${width}px sidebar`, async () => {
      const tab = await browser.newPage();
      try {
        await tab.setContent(page(width));
        const rows = await tab.evaluate(`[...document.querySelectorAll('.font-face-head')].map((head) => {
          const title = head.querySelector('.font-face-title'), remove = head.querySelector('.font-remove');
          const parts = [...title.children];
          return {
            text: title.textContent,
            titleRight: Math.max(...parts.flatMap((p) => [...p.getClientRects()].map((r) => r.right))),
            removeLeft: remove.getBoundingClientRect().left,
            removeRight: remove.getBoundingClientRect().right,
            headRight: head.getBoundingClientRect().right,
            partLines: parts.map((p) => p.getClientRects().length),
            partTexts: parts.map((p) => p.textContent),
            lines: new Set(parts.map((p) => Math.round(p.getBoundingClientRect().top))).size
          };
        })`);
        for (const r of rows as Array<{
          text: string;
          titleRight: number;
          removeLeft: number;
          removeRight: number;
          headRight: number;
          partLines: number[];
          partTexts: string[];
          lines: number;
        }>) {
          // Nothing of the title runs under the button, or past the row.
          expect(r.titleRight, r.text).toBeLessThanOrEqual(r.removeLeft);
          expect(r.removeRight, r.text).toBeLessThanOrEqual(r.headRight + 4);
          // Each part stays whole, on one line, separator and all.
          expect(r.partLines, r.text).toEqual(r.partLines.map(() => 1));
          // A wrapped line starts with its part's separator, never ends on one: every later part carries its own dot.
          expect(
            r.partTexts.slice(1).every((t) => t.startsWith('· ')),
            r.text
          ).toBe(true);
        }
        // The longest header needs more than one line at the default width and below, and gets it.
        if (width <= 240) expect((rows as Array<{ lines: number }>)[2].lines).toBeGreaterThan(1);
        expect((rows as Array<{ text: string }>)[1].text).toBe('Regular italic · Cyrillic Extended · 43 KB');
      } finally {
        await tab.close();
      }
    });
});
