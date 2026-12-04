/**
 * App settings and Publish keep one height whatever they show (#3392), so a centred dialog's title, tabs and footer
 * never move as a tab is switched or a line appears. The real stylesheets over the dialogs' structure, in a real browser.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// Imported only so a change to these stylesheets reaches this test through the import graph (CI runs the tests a pull
// request's changes reach). The page reads them from disk below.
import '../../src/renderer/src/styles/tokens.css?raw';
import '../../src/renderer/src/styles/reset.css?raw';
import '../../src/renderer/src/styles/primitives.css?raw';
import '../../src/renderer/src/panels/SettingsModal.css?raw';
import '../../src/renderer/src/panels/ExportModal.css?raw';

const browserInstalled = existsSync(chromium.executablePath());
const read = (n: string) => readFileSync(resolve(`src/renderer/src/${n}.css`), 'utf8');
const layers = /^@layer [\w, ]+;$/m.exec(read('styles/index'))?.[0];
if (!layers) throw new Error('styles/index.css no longer declares the layer order');
const css = [layers, ...['styles/tokens', 'styles/reset', 'styles/primitives', 'panels/SettingsModal', 'panels/ExportModal'].map(read)].join('\n');

const dialog = (body: string) =>
  `<div class="overlay-backdrop settled"><div class="modal"><div class="modal-head"><h2>Title</h2></div><div class="modal-body">${body}</div><div class="modal-foot"><button class="btn">Close</button></div></div></div>`;

const DIALOGS = {
  'App settings': dialog('<div class="settings-body"><div class="tabs">Tabs</div><div class="settings-panel" id="content"></div></div>'),
  Publish: dialog('<div class="export-dialog"><div id="content"></div></div>')
};

/** The window's size, a notice's band at its foot, and each dialog's height there. */
const WINDOWS = [
  { name: 'a tall window', width: 1200, height: 900, band: 0, heights: { 'App settings': 640, Publish: 836 } },
  { name: 'a short window', width: 1000, height: 600, band: 0, heights: { 'App settings': 552, Publish: 536 } },
  { name: 'a window just over the short layout', width: 1000, height: 700, band: 0, heights: { 'App settings': 591, Publish: 636 } },
  { name: 'a short window with a notice', width: 1000, height: 600, band: 120, heights: { 'App settings': 456, Publish: 448 } }
];

describe.skipIf(!browserInstalled)('dialogs that keep one height', { timeout: 30_000 }, () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
    page = await browser.newPage();
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  /** Where the dialog's edges are with this many lines of content. */
  const edges = (lines: number) =>
    page.evaluate<{ top: number; bottom: number; width: number; foot: number }>(`(() => {
      document.getElementById('content').innerHTML = '<p style="flex: none; height: 40px; margin: 0">Line</p>'.repeat(${lines});
      const { top, bottom } = document.querySelector('.modal').getBoundingClientRect();
      const width = document.getElementById('content').getBoundingClientRect().width;
      return { top, bottom, width, foot: document.querySelector('.modal-foot').getBoundingClientRect().bottom };
    })()`);

  // Headless Chromium hides scrollbars, so the width above can't show the gutter: ask for the rule itself.
  it.each([['App settings', '.settings-panel'], ['Publish', '.modal-body']] as const)('%s keeps room for its scrollbar', async (name, scroller) => {
    await page.setContent(`<!doctype html><style>${css}</style><body>${DIALOGS[name]}</body>`);
    expect(await page.evaluate(`getComputedStyle(document.querySelector('${scroller}')).scrollbarGutter`)).toBe('stable');
  });

  for (const [name, markup] of Object.entries(DIALOGS) as [keyof typeof DIALOGS, string][]) {
    for (const size of WINDOWS) {
      it(`${name} holds still in ${size.name}`, async () => {
        await page.setViewportSize(size);
        await page.setContent(`<!doctype html><html style="--toast-band: ${size.band}px"><style>${css}</style><body>${markup}</body></html>`);
        const short = await edges(1);
        const long = await edges(60);
        expect(long).toEqual(short);
        expect(Math.abs(short.bottom - short.top - size.heights[name])).toBeLessThan(1);
        // All of it stays in the window, clear of the notice.
        expect(short.top).toBeGreaterThanOrEqual(0);
        expect(short.foot).toBeLessThanOrEqual(size.height - size.band);
      });
    }
  }
});
