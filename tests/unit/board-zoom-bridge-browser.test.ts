/**
 * A pinch or Ctrl/Cmd+wheel over a page on Design Variations' stage (#5408): the real preview bridge, in real browser
 * frames. Over an artboard's page the wheel reaches that page's document, never the editor's, so the bridge says how
 * far it went (`zoomWheel`) for the stage to zoom, and the page doesn't scroll. The canvas's page and every other
 * measuring frame keep the wheel as it is, and so does a site control that takes the gesture itself.
 */
import { existsSync } from 'node:fs';
import { chromium, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BOARD_SESSION_PREFIX, MEASURING_SESSION_PREFIX } from '@shared/measuring-frame';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

/** A tall page with a map at its foot that zooms itself on Ctrl+wheel, as a site's own code might. */
const FRAME = `<!doctype html><html><head><style>
html{overflow-anchor:none}body{margin:0}#tall{height:2000px}#map{height:300px}
</style></head><body><div id="tall"></div><div id="map"></div><script>
document.getElementById('map').addEventListener('wheel', (e) => (e.ctrlKey || e.metaKey) && e.preventDefault(), { passive: false });
</script><script type="module" src="/bridge.js"></script></body></html>`;

const NAMES = [`${BOARD_SESSION_PREFIX}a`, `${MEASURING_SESSION_PREFIX}b`, 'so-canvas'];

/** An artboard's page, a page measured for something else, and the canvas's own page, one above the other. */
const HOST = `<!doctype html><title>host</title>
${NAMES.map((n) => `<iframe name="${n}" src="/frame" style="width:600px;height:300px;border:0;display:block"></iframe>`).join('\n')}
<script>
  window.replies = [];
  window.addEventListener('message', (e) => window.replies.push(e.data));
</script>`;

describe.skipIf(!browserInstalled)('a pinch over a page on Design Variations (#5408)', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 800, height: 1000 } });
    const origin = 'http://zoom.test';
    await page.route(`${origin}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (path === '/frame') return route.fulfill({ contentType: 'text/html', body: FRAME });
      return route.fulfill({ contentType: 'text/html', body: HOST });
    });
    await page.goto(`${origin}/`);
  }, 20000);

  afterAll(async () => {
    await browser?.close();
  });

  const frameNamed = (name: string): Frame => page.frames().find((f) => f.name() === name)!;
  /** What each frame said of a wheel, by its name. */
  const zooms = () =>
    page.evaluate<Array<{ from: string; deltaY: number; deltaMode: number }>>(
      `window.replies.filter((m) => m.type === 'zoomWheel').map((m) => ({ from: m.sessionId, ...m.payload }))`
    );
  /** The wheel turned over the middle of frame `i`, with `key` held. */
  async function wheelOver(i: number, deltaY: number, key?: 'Control' | 'Meta') {
    await page.mouse.move(300, i * 300 + 100);
    if (key) await page.keyboard.down(key);
    await page.mouse.wheel(0, deltaY);
    if (key) await page.keyboard.up(key);
  }

  beforeEach(async () => {
    await page.evaluate(`window.replies = []; for (let i = 0; i < frames.length; i++) frames[i].location.reload();`);
    await expect.poll(() => page.evaluate<number>(`window.replies.filter((m) => m.type === 'ready').length`), { timeout: 10_000 }).toBe(3);
    await page.evaluate(`window.replies = []`);
  });

  it('says how far a pinch over an artboard’s page went, and scrolls nothing', async () => {
    await wheelOver(0, -30, 'Control');
    await wheelOver(0, 120, 'Meta');
    await expect.poll(zooms).toEqual([
      { from: NAMES[0], deltaY: -30, deltaMode: 0 },
      { from: NAMES[0], deltaY: 120, deltaMode: 0 }
    ]);
    // Cmd+wheel would otherwise scroll it.
    expect(await frameNamed(NAMES[0]!).evaluate('scrollY')).toBe(0);
  });

  it('leaves an ordinary wheel to scroll the page, saying nothing', async () => {
    await wheelOver(0, 200);
    await expect.poll(() => frameNamed(NAMES[0]!).evaluate<number>('scrollY')).toBeGreaterThan(0);
    expect(await zooms()).toEqual([]);
  });

  it('keeps the wheel as it is on the canvas’s page and on a page measured for anything else', async () => {
    await wheelOver(1, -30, 'Control');
    await wheelOver(2, -30, 'Control');
    await wheelOver(2, -30, 'Meta');
    await wheelOver(1, 200, 'Meta');
    await page.waitForTimeout(300);
    expect(await zooms()).toEqual([]);
    // Nothing held its Cmd+wheel back.
    await expect.poll(() => frameNamed(NAMES[1]!).evaluate<number>('scrollY')).toBeGreaterThan(0);
  });

  it('leaves a pinch the site’s own code took to the site', async () => {
    const board = frameNamed(NAMES[0]!);
    await board.evaluate(`document.getElementById('map').scrollIntoView({ block: 'start', behavior: 'instant' })`);
    await page.evaluate(`window.replies = []`);
    await wheelOver(0, -30, 'Control');
    await wheelOver(0, -30, 'Meta');
    await page.waitForTimeout(300);
    expect(await zooms()).toEqual([]);
  });
});
