/**
 * App settings keeps one height whatever it shows (#3392), so the centred dialog's title, tabs and footer never move as
 * a tab is switched or a line appears. Publish holds its top edge instead and fits what it holds (#3430): its content
 * runs from about 400px (a host already chosen) to about 800px (Export files), so one height left most of a short tab
 * empty. The real stylesheets over the dialogs' structure, in a real browser.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// Imported only so a change to these stylesheets reaches this test through the import graph (test:changed runs the tests a
// branch's changes reach). The page reads them from disk below.
import '../../src/renderer/src/styles/tokens.css?raw';
import '../../src/renderer/src/styles/reset.css?raw';
import '../../src/renderer/src/styles/primitives.css?raw';
import '../../src/renderer/src/panels/SettingsModal.css?raw';
import '../../src/renderer/src/panels/ExportModal.css?raw';

const browserInstalled = existsSync(chromium.executablePath());
const read = (n: string) => readFileSync(resolve(`src/renderer/src/${n}.css`), 'utf8');
const layers = /^@layer [\w, ]+;$/m.exec(read('styles/index'))?.[0];
if (!layers) throw new Error('styles/index.css no longer declares the layer order');
const css = [
  layers,
  ...['styles/tokens', 'styles/reset', 'styles/primitives', 'panels/SettingsModal', 'panels/ExportModal'].map(read)
].join('\n');

const dialog = (body: string) =>
  `<div class="overlay-backdrop settled"><div class="modal"><div class="modal-head"><h2>Title</h2></div><div class="modal-body">${body}</div><div class="modal-foot"><button class="btn">Close</button></div></div></div>`;

const DIALOGS = {
  // The sections listed beside the open one, whose name is pinned above what scrolls (#5911).
  'App settings': dialog(
    '<div class="settings-body"><div class="settings-nav" role="tablist">Tabs</div><div class="settings-page"><div class="settings-page-body"><div class="settings-page-head"><h3 class="settings-page-title">General</h3></div><div class="settings-panel" id="content"></div></div></div></div>'
  ),
  Publish: dialog('<div class="export-dialog"><div id="content"></div></div>')
};

/**
 * The window's size, a notice's band at its foot, each dialog's height there (Publish's with more than fits), and where
 * Publish's top edge is: where its tallest sits centred, whatever it holds and whatever notice shows.
 */
const WINDOWS = [
  // App settings is as tall as the window allows up to 800px (#5911), with tighter margins on short screens.
  { name: 'a tall window', width: 1200, height: 900, band: 0, heights: { 'App settings': 800, Publish: 836 }, top: 32 },
  { name: 'a short window', width: 1000, height: 600, band: 0, heights: { 'App settings': 552, Publish: 536 }, top: 32 },
  {
    name: 'a window at the editor’s usual minimum height',
    width: 1000,
    height: 700,
    band: 0,
    heights: { 'App settings': 652, Publish: 636 },
    top: 32
  },
  { name: 'a short window with a notice', width: 1000, height: 600, band: 120, heights: { 'App settings': 456, Publish: 448 }, top: 32 },
  {
    name: 'a window taller than Publish needs',
    width: 1440,
    height: 1000,
    band: 0,
    heights: { 'App settings': 800, Publish: 840 },
    top: 80
  },
  {
    name: 'a window taller than Publish needs, with a notice',
    width: 1440,
    height: 1000,
    band: 200,
    heights: { 'App settings': 768, Publish: 720 },
    top: 80
  }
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
  it.each([
    ['App settings', '.settings-panel'],
    ['Publish', '.modal-body']
  ] as const)('%s keeps room for its scrollbar', async (name, scroller) => {
    await page.setContent(`<!doctype html><style>${css}</style><body>${DIALOGS[name]}</body>`);
    expect(await page.evaluate(`getComputedStyle(document.querySelector('${scroller}')).scrollbarGutter`)).toBe('stable');
  });

  it.each([
    { width: 959, height: 510, band: 0 },
    { width: 854, height: 454, band: 88 },
    { width: 550, height: 350, band: 72 }
  ])('keeps App settings and Close inside a scaled $width by $height window with a $band pixel notice', async (size) => {
    await page.setViewportSize(size);
    await page.setContent(
      `<!doctype html><html style="--toast-band: ${size.band}px"><style>${css}</style><body>${DIALOGS['App settings']}</body></html>`
    );
    const short = await edges(1);
    expect(await edges(60)).toEqual(short);
    expect(short.top).toBe(8);
    expect(short.bottom).toBe(size.height - Math.max(8, size.band));
    expect(short.foot).toBeLessThanOrEqual(short.bottom);
  });

  for (const size of WINDOWS) {
    it(`App settings holds still in ${size.name}`, async () => {
      await page.setViewportSize(size);
      await page.setContent(
        `<!doctype html><html style="--toast-band: ${size.band}px"><style>${css}</style><body>${DIALOGS['App settings']}</body></html>`
      );
      const short = await edges(1);
      const long = await edges(60);
      expect(long).toEqual(short);
      expect(Math.abs(short.bottom - short.top - size.heights['App settings'])).toBeLessThan(1);
      // All of it stays in the window, clear of the notice.
      expect(short.top).toBeGreaterThanOrEqual(0);
      expect(short.foot).toBeLessThanOrEqual(size.height - size.band);
    });

    it(`Publish keeps its top edge and fits what it holds in ${size.name} (#3430)`, async () => {
      await page.setViewportSize(size);
      await page.setContent(
        `<!doctype html><html style="--toast-band: ${size.band}px"><style>${css}</style><body>${DIALOGS.Publish}</body></html>`
      );
      // Five lines are more than the body's least height and less than any window here leaves: the dialog ends where
      // they do, with no band of empty body under them.
      const short = await edges(5);
      const slack = await page.evaluate<number>(`(() => {
        const body = document.querySelector('.modal-body');
        return body.getBoundingClientRect().bottom - parseFloat(getComputedStyle(body).paddingBottom) - document.querySelector('.export-dialog').getBoundingClientRect().bottom;
      })()`);
      expect(Math.abs(slack)).toBeLessThan(1);
      expect(short.bottom - short.top).toBeLessThan(size.heights.Publish - 100);
      // More than fits: the body scrolls in the height the window allows, and the top edge is where it was.
      const long = await edges(60);
      expect(long.top).toBe(short.top);
      expect(long.width).toBe(short.width);
      expect(Math.abs(long.bottom - long.top - size.heights.Publish)).toBeLessThan(1);
      expect(Math.abs(short.top - size.top)).toBeLessThan(1);
      // All of it stays in the window, clear of the notice.
      expect(long.foot).toBeLessThanOrEqual(size.height - size.band);
    });
  }

  // What holdHeight (lib/hold-height.ts) keeps: never shorter than the height held, unless the window has less room; and
  // while an export or a publish runs (Cancel in Close's place), never taller either, so its stages scroll in the body.
  it('Publish keeps the height it holds, and holds still while a job runs (#3430)', async () => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.setContent(`<!doctype html><style>${css}</style><body>${DIALOGS.Publish}</body>`);
    const hold = () =>
      page.evaluate(
        `(() => { const m = document.querySelector('.modal'); m.style.setProperty('--dialog-held', getComputedStyle(m).height); })()`
      );
    const job = (running: boolean) =>
      page.evaluate(`void (document.querySelector('.modal-foot > .btn').className = 'btn${running ? ' export-cancel' : ''}')`);
    const fits = await edges(5);
    await edges(10);
    await hold();
    // Held at ten lines: five again leave it where it was.
    const held = await edges(5);
    expect(held.bottom - held.top).toBeGreaterThan(fits.bottom - fits.top + 150);
    // A job starts at that height; what it adds doesn't move Cancel, and the body scrolls instead.
    await job(true);
    expect(await edges(14)).toEqual(held);
    expect(
      await page.evaluate<boolean>(`(() => { const b = document.querySelector('.modal-body'); return b.scrollHeight > b.clientHeight; })()`)
    ).toBe(true);
    // Done: the dialog fits what it holds again, from the same top edge.
    await job(false);
    const after = await edges(14);
    expect(after.top).toBe(held.top);
    expect(after.bottom - after.top).toBeGreaterThan(held.bottom - held.top + 100);
  });
});
