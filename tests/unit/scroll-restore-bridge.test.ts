/**
 * A page loaded again is taken back to where the author had it (#4511): the real preview bridge, in a real browser
 * frame. The editor asks it to `restoreScroll` once the page says it is ready; the page goes there, tries again while
 * its images and layout settle (a page too short for the place yet goes as far as it can), and stops where it is when
 * the author scrolls, clicks or presses a key that moves the page, or the editor asks to show something. It says when
 * it is done (`scrollRestored`), with where it is.
 */
import { existsSync } from 'node:fs';
import { chromium, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bridge as source } from './bridge-script';

// The wait, shortened so its end comes quickly; the real one is long enough for a page's images to arrive. The bundle
// writes the declaration its own way (`var RESTORE_MS = 2500;`).
const RESTORE_MS = 900;
const bridge = source.replace(/\b(const|let|var) RESTORE_MS = \d[\d_]*(?:e\d+)?;/, `$1 RESTORE_MS = ${RESTORE_MS};`);
const browserInstalled = existsSync(chromium.executablePath());

// A page whose height the test sets, as images arriving and sections mounting set it. The browser's own scroll
// anchoring is off, so what moves the page is the bridge alone.
const FRAME = `<!doctype html><html><head><style>
html{overflow-anchor:none}body{margin:0;font:16px/20px sans-serif}
#tall{height:3000px}
section{height:400px}
</style></head><body><div id="tall"><section id="hero" data-so-ctx="page:p" data-so-node="hero">hero</section></div>
<script>window.grow = (px) => (document.getElementById('tall').style.height = px + 'px');</script>
<script type="module" src="/bridge.js"></script></body></html>`;

const HOST = `<!doctype html><title>host</title>
<iframe name="so-test" src="/frame" style="width:900px;height:600px;border:0;display:block"></iframe>
<script>
  window.replies = [];
  window.addEventListener('message', (e) => window.replies.push(e.data));
  window.post = (type, payload) => frames[0].postMessage({ protocolVersion: 1, sessionId: 'so-test', type, payload }, '*');
</script>`;

describe.skipIf(!browserInstalled)('a page loaded again, taken back to where the author had it (#4511)', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  let page: Page;
  let frame: Frame;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage({ reducedMotion: 'reduce' });
    const origin = 'http://restore.test';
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

  const replies = (type: string) =>
    page.evaluate<{ type: string; payload: Record<string, unknown> }[]>(`window.replies.filter((m) => m.type === ${JSON.stringify(type)})`);
  /** A new document, as a page loaded again is: what the author did in the one before is not this one's. */
  beforeEach(async () => {
    await page.evaluate(`window.replies = []; frames[0].location.reload();`);
    await expect.poll(async () => (await replies('ready')).length, { timeout: 10_000 }).toBe(1);
    frame = page.frames()[1];
    // The browser puts a page it reloads back where the last one was: each test starts at the top.
    await frame.evaluate(`scrollTo({ top: 0, behavior: 'instant' })`);
  });

  const post = (type: string, payload: unknown) => page.evaluate(`window.post(${JSON.stringify(type)}, ${JSON.stringify(payload)})`);
  const scrollY = () => frame.evaluate<number>('scrollY');
  const grow = (px: number) => frame.evaluate(`window.grow(${px})`);
  const done = async () => {
    await expect.poll(async () => (await replies('scrollRestored')).length, { timeout: 5_000 }).toBe(1);
    return (await replies('scrollRestored'))[0].payload.y as number;
  };

  it('says it is a fresh load, not Back or Forward', async () => {
    expect((await replies('ready'))[0].payload.navType).toBe('reload');
  });

  it('goes back to the place at once on a page tall enough for it', async () => {
    await post('restoreScroll', { y: 1200 });
    await expect.poll(scrollY).toBe(1200);
    expect(await done()).toBe(1200);
  });

  it('goes as far as it can on a page still too short, and on to the place as the page grows', async () => {
    await grow(1000);
    await post('restoreScroll', { y: 1800 });
    // The page is 1000px tall in a 600px frame: 400px is as far as it goes yet.
    await expect.poll(scrollY).toBe(400);
    expect(await replies('scrollRestored')).toEqual([]);
    // Its images arrive: the page is tall enough now.
    await grow(3000);
    await expect.poll(scrollY).toBe(1800);
    expect(await done()).toBe(1800);
  });

  it('stays where the author scrolls it, as the page goes on growing', async () => {
    await grow(1000);
    await post('restoreScroll', { y: 1800 });
    await expect.poll(scrollY).toBe(400);
    await page.mouse.move(450, 300);
    await page.mouse.wheel(0, -200);
    // Over as the wheel turns, whether or not it has moved the page yet: the page's reports of its scroll say the rest.
    expect([200, 400]).toContain(await done());
    await expect.poll(scrollY).toBe(200);
    await grow(3000);
    await page.waitForTimeout(RESTORE_MS);
    expect(await scrollY()).toBe(200);
  });

  it('stays where it is when the author clicks or presses a key that moves the page', async () => {
    await grow(1000);
    await post('restoreScroll', { y: 1800 });
    await expect.poll(scrollY).toBe(400);
    await page.mouse.click(450, 300);
    expect(await done()).toBe(400);
    await grow(3000);
    await page.waitForTimeout(RESTORE_MS);
    expect(await scrollY()).toBe(400);
  });

  it('stays where it is after a navigation key', async () => {
    await grow(1000);
    await post('restoreScroll', { y: 1800 });
    await expect.poll(scrollY).toBe(400);
    await frame.evaluate(`dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))`);
    expect(await done()).toBe(400);
    await grow(3000);
    await page.waitForTimeout(RESTORE_MS);
    expect(await scrollY()).toBe(400);
  });

  it('takes a shortcut with a modifier for the editor’s, and goes on', async () => {
    await grow(1000);
    await post('restoreScroll', { y: 1800 });
    await expect.poll(scrollY).toBe(400);
    await frame.evaluate(`dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', metaKey: true, bubbles: true }))`);
    await grow(3000);
    await expect.poll(scrollY).toBe(1800);
  });

  it('is not taken when the author has already worked in the page', async () => {
    await page.mouse.move(450, 300);
    await page.mouse.wheel(0, 300);
    await expect.poll(scrollY).toBe(300);
    await post('restoreScroll', { y: 1200 });
    expect(await done()).toBe(300);
    expect(await scrollY()).toBe(300);
  });

  it('gives way to what the editor asks to show', async () => {
    await grow(1000);
    await post('restoreScroll', { y: 1800 });
    await expect.poll(scrollY).toBe(400);
    await post('scrollBy', { y: -100 });
    expect(await done()).toBe(400);
    await expect.poll(scrollY).toBe(300);
    await grow(3000);
    await page.waitForTimeout(RESTORE_MS);
    expect(await scrollY()).toBe(300);
  });

  it('ends once its wait is over, where the page got to', async () => {
    await grow(1000);
    await post('restoreScroll', { y: 1800 });
    expect(await done()).toBe(400);
    await grow(3000);
    await page.waitForTimeout(200);
    expect(await scrollY()).toBe(400);
  });
});
