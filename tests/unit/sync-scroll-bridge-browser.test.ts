/**
 * Design Variations' artboards scrolled together (#5175): the real preview bridge, in a real browser frame. Asked to
 * `syncScroll`, a page on the stage (a measuring frame) goes there, as far as it can, and says at once where the follow
 * left it, marking its reports from there `followed` until it is scrolled anywhere else, so the stage never takes a
 * follow for a scroll of its own. The canvas's own page is never moved by it.
 */
import { existsSync } from 'node:fs';
import { chromium, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const FRAME = `<!doctype html><html><head><style>
html{overflow-anchor:none}body{margin:0}#tall{height:2000px}
</style></head><body><div id="tall"></div><script type="module" src="/bridge.js"></script></body></html>`;

/** A page on the stage (a measuring frame) and the canvas's own page, side by side. */
const HOST = `<!doctype html><title>host</title>
<iframe name="so-measure-a" src="/frame" style="width:600px;height:500px;border:0;display:block"></iframe>
<iframe name="so-canvas" src="/frame" style="width:600px;height:500px;border:0;display:block"></iframe>
<script>
  window.replies = [];
  window.addEventListener('message', (e) => window.replies.push(e.data));
  window.post = (i, type, payload) =>
    frames[i].postMessage({ protocolVersion: 1, sessionId: i === 0 ? 'so-measure-a' : 'so-canvas', type, payload }, '*');
</script>`;

describe.skipIf(!browserInstalled)('a page on Design Variations following another artboard’s scroll (#5175)', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  let page: Page;
  let stage: Frame;
  let canvas: Frame;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage({ reducedMotion: 'reduce' });
    const origin = 'http://sync.test';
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

  type Viewport = { scrollY: number; followed?: boolean };
  /** The stage page's reports of where it is scrolled, in order. */
  const viewports = () =>
    page.evaluate<Viewport[]>(
      `window.replies.filter((m) => m.type === 'rects' && m.sessionId === 'so-measure-a').map((m) => m.payload.viewport)`
    );

  beforeEach(async () => {
    await page.evaluate(`window.replies = []; frames[0].location.reload(); frames[1].location.reload();`);
    await expect.poll(() => page.evaluate<number>(`window.replies.filter((m) => m.type === 'ready').length`), { timeout: 10_000 }).toBe(2);
    stage = page.frames().find((f) => f.name() === 'so-measure-a')!;
    canvas = page.frames().find((f) => f.name() === 'so-canvas')!;
    await page.evaluate(`window.replies = []`);
  });

  it('goes where it is asked and says at once that the follow put it there', async () => {
    await page.evaluate(`post(0, 'syncScroll', { y: 600 })`);
    await expect.poll(() => stage.evaluate('Math.round(scrollY)')).toBe(600);
    await expect.poll(async () => (await viewports()).at(0)).toMatchObject({ scrollY: 600, followed: true });
    // Every report from there is the follow's.
    expect((await viewports()).every((v) => v.followed === true)).toBe(true);
  });

  it('marks where a shorter page stopped short, and nothing once it is scrolled anywhere else', async () => {
    const end = await stage.evaluate<number>('document.documentElement.scrollHeight - innerHeight');
    await page.evaluate(`post(0, 'syncScroll', { y: ${end + 500} })`);
    await expect.poll(async () => (await viewports()).at(-1)).toMatchObject({ scrollY: end, followed: true });
    // Scrolled by the author, back to its top: its own, and said, though it was at the top before the follow.
    await stage.evaluate(`window.scrollTo({ top: 0, behavior: 'instant' })`);
    await expect.poll(async () => (await viewports()).at(-1)).toEqual(expect.objectContaining({ scrollY: 0 }));
    expect((await viewports()).at(-1)!.followed).toBeUndefined();
  });

  it('moves nothing for a position that is no number, nor the canvas’s own page', async () => {
    await page.evaluate(`post(0, 'syncScroll', { y: null }); post(1, 'syncScroll', { y: 400 })`);
    await page.waitForTimeout(300);
    expect(await stage.evaluate('scrollY')).toBe(0);
    expect(await canvas.evaluate('scrollY')).toBe(0);
  });
});
