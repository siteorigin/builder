/**
 * The page's half of the canvas's column grid (#4514), in a real browser frame: asked to, the page works out the
 * site's container and grid sizes at its own width (a percentage, the window's units, clamp() and a variable that
 * follows another included) and its column count (#4899), and says them, with
 * the number of the editor's watch, then again whenever the frame changes width or a site style changes them. A site
 * without one of the sizes says none for it. Stopped, it takes its measuring boxes off the page and says nothing more.
 * Nothing it adds is inside the page's <body>.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const HOST = 'http://host.test';
const SITE = 'http://bridge.test';
const FRAME = `<!doctype html><html><head><style>
:root{--so-container-content:1200px;--so-container-gutter:clamp(20px, 5vw, 40px);--so-space-lg:24px;--so-grid-columns:12;--so-grid-gutter:var(--so-space-lg)}
body{margin:0}
</style></head><body><main><p>Page</p></main>
<script type="module" src="/bridge.js"></script></body></html>`;

let browser: Browser;
let page: Page;
let frame: Frame;

const post = (type: string, payload: object) =>
  page.evaluate(
    `document.querySelector('iframe').contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: ${JSON.stringify(type)}, payload: ${JSON.stringify(payload)} }, '*')`
  );
type Sizes = { watch: number; width: number; content: number | null; margin: number | null; columns: number | null; gutter: number | null };
/** The frame's own grid, beside the sizes each case checks. */
const GRID = { columns: 12, gutter: 24 };
/** Every size report the page has sent, oldest first. */
const reports = () => page.evaluate<Sizes[]>(`window.seen.filter((m) => m.type === 'columnGridMeasured').map((m) => m.payload)`);
const last = async () => (await reports()).at(-1);
const frameWidth = (px: number) => page.evaluate(`document.querySelector('iframe').style.width = '${px}px'`);
const probes = () =>
  frame.evaluate<{ all: number; inBody: number }>(
    `({ all: document.querySelectorAll('so-measure').length, inBody: document.body.querySelectorAll('so-measure').length })`
  );

describe.skipIf(!browserInstalled)('the page’s sizes for the column grid (#4514)', () => {
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage();
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === SITE && url.pathname === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (url.origin === SITE) return route.fulfill({ contentType: 'text/html', body: FRAME });
      if (url.origin === HOST)
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><title>host</title><body style="margin:0"><iframe name="so-test" src="${SITE}/frame" style="border:0;width:700px;height:500px"></iframe></body>`
        });
      return route.abort();
    });
    await page.addInitScript(
      `if (location.origin === '${HOST}') { window.seen = []; window.addEventListener('message', (e) => { if (e.data && e.data.sessionId === 'so-test') window.seen.push({ type: e.data.type, payload: e.data.payload }); }); }`
    );
    await page.goto(`${HOST}/`);
    frame = page.frames().find((f) => f.name() === 'so-test')!;
    await frame.waitForSelector('html[data-so-editing]', { state: 'attached' });
  }, 30000);
  afterAll(async () => {
    await browser?.close();
  });
  // Each case starts with the grid off, the frame 700px wide and the site's own sizes.
  beforeEach(async () => {
    await post('columnGrid', { on: false });
    await frameWidth(700);
    await frame.evaluate(`document.getElementById('live-token')?.remove()`);
    await expect.poll(probes).toEqual({ all: 0, inBody: 0 });
    await page.evaluate(`window.seen.length = 0`);
  });

  it('says the sizes at the frame’s width with the watch’s number, outside the page’s body', async () => {
    await post('columnGrid', { on: true, watch: 1 });
    // 5vw of 700px is 35px, inside the clamp.
    await expect.poll(last).toEqual({ watch: 1, width: 700, content: 1200, margin: 35, ...GRID });
    expect(await probes()).toEqual({ all: 6, inBody: 0 });
  });

  it('says them again when the frame changes width, and only when they change', async () => {
    await post('columnGrid', { on: true, watch: 2 });
    await expect.poll(last).toEqual({ watch: 2, width: 700, content: 1200, margin: 35, ...GRID });
    await frameWidth(390);
    // 5vw of 390px is under the clamp's least.
    await expect.poll(last).toEqual({ watch: 2, width: 390, content: 1200, margin: 20, ...GRID });
    await frameWidth(1000);
    await expect.poll(last).toEqual({ watch: 2, width: 1000, content: 1200, margin: 40, ...GRID });
    // Wider still, past the clamp's most: only the width changes.
    await frameWidth(1100);
    await expect.poll(last).toEqual({ watch: 2, width: 1100, content: 1200, margin: 40, ...GRID });
    // Started again (another page shown, say), it says the sizes at once under the new number, unchanged as they are.
    const before = (await reports()).length;
    await post('columnGrid', { on: true, watch: 3 });
    await expect.poll(last).toEqual({ watch: 3, width: 1100, content: 1200, margin: 40, ...GRID });
    expect((await reports()).length).toBe(before + 1);
    // Still one set of measuring boxes.
    expect(await probes()).toEqual({ all: 6, inBody: 0 });
  });

  it('follows a site style changed on the page, and says none for a size the site leaves out', async () => {
    await post('columnGrid', { on: true, watch: 4 });
    await expect.poll(last).toEqual({ watch: 4, width: 700, content: 1200, margin: 35, ...GRID });
    await frame.evaluate(
      `const s = document.createElement('style'); s.id = 'live-token'; s.textContent = ':root{--so-container-content:60%}'; document.head.append(s)`
    );
    await expect.poll(last).toEqual({ watch: 4, width: 700, content: 420, margin: 35, ...GRID });
    const restyle = (css: string) => frame.evaluate(`document.getElementById('live-token').textContent = ${JSON.stringify(css)}`);
    await restyle(':root{--so-container-gutter:initial}');
    await expect.poll(last).toEqual({ watch: 4, width: 700, content: 1200, margin: null, ...GRID });
    // From none to nothing at all: a size the site now sets, at zero.
    await restyle(':root{--so-container-gutter:0px}');
    await expect.poll(last).toEqual({ watch: 4, width: 700, content: 1200, margin: 0, ...GRID });
    await restyle(':root{--so-container-content:initial}');
    await expect.poll(last).toEqual({ watch: 4, width: 700, content: null, margin: 35, ...GRID });
  });

  it('follows the site’s grid changed on the page, and says none for a grid the site leaves out', async () => {
    await post('columnGrid', { on: true, watch: 8 });
    await expect.poll(last).toEqual({ watch: 8, width: 700, content: 1200, margin: 35, columns: 12, gutter: 24 });
    await frame.evaluate(
      `const s = document.createElement('style'); s.id = 'live-token'; s.textContent = ':root{--so-grid-columns:8}'; document.head.append(s)`
    );
    await expect.poll(last).toEqual({ watch: 8, width: 700, content: 1200, margin: 35, columns: 8, gutter: 24 });
    const restyle = (css: string) => frame.evaluate(`document.getElementById('live-token').textContent = ${JSON.stringify(css)}`);
    // The gutter follows the spacing step it links to.
    await restyle(':root{--so-space-lg:32px}');
    await expect.poll(last).toEqual({ watch: 8, width: 700, content: 1200, margin: 35, columns: 12, gutter: 32 });
    // The count and the gutter changed at once are both said.
    await restyle(':root{--so-grid-columns:6;--so-grid-gutter:40px}');
    await expect.poll(last).toEqual({ watch: 8, width: 700, content: 1200, margin: 35, columns: 6, gutter: 40 });
    // The gutter alone changed, the count as it was: said all the same.
    await restyle(':root{--so-grid-columns:6;--so-grid-gutter:16px}');
    await expect.poll(last).toEqual({ watch: 8, width: 700, content: 1200, margin: 35, columns: 6, gutter: 16 });
    // A count with a unit or an expression is no count, whatever it works out to.
    await restyle(':root{--so-grid-columns:12 / 2}');
    await expect.poll(last).toEqual({ watch: 8, width: 700, content: 1200, margin: 35, columns: null, gutter: 24 });
    // A gutter in percent is a share of the content's box, as a section's gap takes it: 10% of 700px less two 35px margins.
    await restyle(':root{--so-grid-gutter:10%}');
    await expect.poll(last).toEqual({ watch: 8, width: 700, content: 1200, margin: 35, columns: 12, gutter: 63 });
    // A bare 0 margin is still subtracted: 5% of the whole 700px.
    await restyle(':root{--so-grid-gutter:5%;--so-container-gutter:0}');
    await expect.poll(last).toEqual({ watch: 8, width: 700, content: 1200, margin: 0, columns: 12, gutter: 35 });
    // A theme without a grid: none for each, the page margin as it was.
    await restyle(':root{--so-grid-columns:initial;--so-grid-gutter:initial}');
    await expect.poll(last).toEqual({ watch: 8, width: 700, content: 1200, margin: 35, columns: null, gutter: null });
  });

  it('follows the window’s width over a root that holds its measuring boxes still', async () => {
    await frameWidth(1000);
    // A transformed root of its own width is what a fixed box sizes to, whatever the window does.
    await frame.evaluate(
      `const s = document.createElement('style'); s.id = 'live-token'; s.textContent = 'html{transform:translateZ(0);width:600px}'; document.head.append(s)`
    );
    await post('columnGrid', { on: true, watch: 7 });
    await expect.poll(last).toEqual({ watch: 7, width: 1000, content: 1200, margin: 40, ...GRID });
    await frameWidth(1100);
    await expect.poll(last).toEqual({ watch: 7, width: 1100, content: 1200, margin: 40, ...GRID });
  });

  it('stops when the grid is turned off: its boxes leave the page and nothing more is said', async () => {
    await post('columnGrid', { on: true, watch: 5 });
    await expect.poll(last).toMatchObject({ watch: 5 });
    await post('columnGrid', { on: false });
    await expect.poll(probes).toEqual({ all: 0, inBody: 0 });
    const said = (await reports()).length;
    await frameWidth(500);
    // A width change the grid would have reported, given time to arrive.
    await frame.waitForFunction(`innerWidth === 500`);
    await page.evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    expect((await reports()).length).toBe(said);
    // Anything but a numbered start stops it too.
    await post('columnGrid', { on: true, watch: 6 });
    await expect.poll(probes).toEqual({ all: 6, inBody: 0 });
    await post('columnGrid', { on: true, watch: 'seven' });
    await expect.poll(probes).toEqual({ all: 0, inBody: 0 });
  });
});
