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
<script>
  // As SvelteKit has it: the browser puts nothing back itself on a reload.
  history.scrollRestoration = 'manual';
  window.grow = (px) => (document.getElementById('tall').style.height = px + 'px');
</script>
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
      if (path === '/missing') return route.fulfill({ status: 404, contentType: 'text/html', body: FRAME });
      // A page that loads with a placement's note in it, shorter for it.
      if (path === '/noted')
        return route.fulfill({
          contentType: 'text/html',
          body: FRAME.replace('<div id="tall">', '<div id="tall" style="height:800px"><div id="note" data-so-render-error="Boom"></div>')
        });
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
    // A message the document before sent as it went (a scroll back it ended) is not this one's.
    await page.evaluate(`{
      const doc = (id) => String(id).split('.')[0];
      const ready = window.replies.find((m) => m.type === 'ready');
      window.replies = window.replies.filter((m) => doc(m.navigationId) === doc(ready.navigationId));
    }`);
    frame = page.frames()[1];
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

  /**
   * The restore under way on a page too short for it yet (at 400 of 1800), `takeOver` done, then the page grown at once,
   * while a restore still going would follow it: the page stays where `takeOver` left it.
   */
  const givesWay = async (takeOver: () => Promise<unknown>, at = 400) => {
    await grow(1000);
    await post('restoreScroll', { y: 1800 });
    await expect.poll(scrollY).toBe(400);
    await takeOver();
    await grow(3000);
    await page.waitForTimeout(RESTORE_MS);
    expect(await scrollY()).toBe(at);
    expect(await replies('scrollRestored')).toHaveLength(1);
  };
  /** The page scrolled to `y`, and the scroll's event dispatched, as an author's scrolling has been long before. */
  const scrolledTo = (y: number) =>
    frame.evaluate(
      `new Promise((done) => { addEventListener('scroll', () => requestAnimationFrame(done), { once: true }); scrollTo({ top: ${y}, behavior: 'instant' }); })`
    );
  const key = (init: Record<string, unknown>) =>
    frame.evaluate(`dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({ bubbles: true, ...init })}))`);

  it('stays where the author scrolls it, as the page goes on growing', async () => {
    await givesWay(async () => {
      await page.mouse.move(450, 300);
      await page.mouse.wheel(0, -200);
      await expect.poll(scrollY).toBe(200);
    }, 200);
  });

  it('stays where it is when the author clicks in the page', async () => {
    await givesWay(() => page.mouse.click(450, 300));
  });

  it('stays where it is after a key that moves the page', async () => {
    await givesWay(() => key({ key: 'PageUp' }));
  });

  it('gives way to a key that moves the page with a modifier held too (Ctrl+End)', async () => {
    await givesWay(() => key({ key: 'End', ctrlKey: true }));
  });

  it('goes on through a key that moves nothing', async () => {
    await grow(1000);
    await post('restoreScroll', { y: 1800 });
    await expect.poll(scrollY).toBe(400);
    await key({ key: 'a' });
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

  it('gives way to a scroll the editor asks for', async () => {
    await givesWay(async () => {
      await post('scrollBy', { y: -100 });
      await expect.poll(scrollY).toBe(300);
    }, 300);
  });

  it('gives way to an element the editor asks to show', async () => {
    await givesWay(async () => {
      await post('scrollTo', { desc: { ctx: 'page:p', node: 'hero', items: '' } });
      await expect.poll(scrollY).toBe(0);
    }, 0);
  });

  it('gives way to a jump to a #section, and to another width', async () => {
    await givesWay(() => frame.evaluate(`location.hash = 'hero'`), 0);
    await page.evaluate(`window.replies = []; frames[0].location.reload();`);
    await expect.poll(async () => (await replies('ready')).length, { timeout: 10_000 }).toBe(1);
    frame = page.frames()[1];
    await frame.evaluate(`scrollTo({ top: 0, behavior: 'instant' })`);
    try {
      await givesWay(async () => {
        await page.evaluate(`document.querySelector('iframe').style.width = '700px'`);
        await frame.waitForFunction('innerWidth === 700');
      });
    } finally {
      // The tests after this one are at the frame's own width and address.
      await page.evaluate(`document.querySelector('iframe').style.width = '900px'`);
      await frame.evaluate(`history.replaceState(null, '', '/frame')`);
    }
  });

  it('takes a page a code placement’s note shortened back to where it was once the note is gone', async () => {
    await scrolledTo(1500);
    // A component throws: its note takes its place, and the page, shorter, scrolls up as it does.
    await frame.evaluate(`{
      const note = document.createElement('div');
      note.id = 'note';
      note.setAttribute('data-so-render-error', 'Boom');
      document.getElementById('tall').prepend(note);
      window.grow(800);
    }`);
    // As far down as the shorter page goes: its 800px, and the note's own height, less the frame's 600px.
    await expect.poll(scrollY).toBeLessThan(300);
    await page.waitForTimeout(100);
    // Fixed: the component renders again, and the page is as tall as it was.
    await frame.evaluate(`document.getElementById('note').remove(); window.grow(3000);`);
    await expect.poll(scrollY).toBe(1500);
    expect(await done()).toBe(1500);
  });

  it('leaves a page the author scrolled while a note showed where the author has it', async () => {
    await scrolledTo(1500);
    await frame.evaluate(`{
      const note = document.createElement('div');
      note.id = 'note';
      note.setAttribute('data-so-render-error', 'Boom');
      document.getElementById('tall').prepend(note);
      window.grow(800);
    }`);
    await expect.poll(scrollY).toBeLessThan(300);
    await page.mouse.move(450, 300);
    await page.mouse.wheel(0, -300);
    await expect.poll(scrollY).toBe(0);
    await frame.evaluate(`document.getElementById('note').remove(); window.grow(3000);`);
    await page.waitForTimeout(300);
    expect(await scrollY()).toBe(0);
    expect(await replies('scrollRestored')).toEqual([]);
  });

  it('goes on to the place, once the note is gone, on a page loaded again showing one', async () => {
    // Loaded again with a placement's note (the page shorter for it): as far as it goes, and done, said as broken.
    await frame.evaluate(`{
      const note = document.createElement('div');
      note.id = 'note';
      note.setAttribute('data-so-render-error', 'Boom');
      document.getElementById('tall').prepend(note);
      window.grow(800);
    }`);
    await post('restoreScroll', { y: 1500 });
    await expect.poll(async () => (await replies('scrollRestored')).length, { timeout: 5_000 }).toBe(1);
    expect((await replies('scrollRestored'))[0].payload).toMatchObject({ broken: true });
    expect(await scrollY()).toBeLessThan(300);
    // The change that fixes it arrives after the wait: the page goes on to where the author had it.
    await frame.evaluate(`document.getElementById('note').remove(); window.grow(3000);`);
    await expect.poll(scrollY).toBe(1500);
  });

  it('goes on to the place on a page that loaded showing a note, once the note is gone', async () => {
    try {
      await page.evaluate(`window.replies = []; frames[0].location.replace('/noted');`);
      await expect.poll(async () => (await replies('ready')).length, { timeout: 10_000 }).toBe(1);
      frame = page.frames()[1];
      await post('restoreScroll', { y: 1500 });
      await expect.poll(async () => (await replies('scrollRestored')).length, { timeout: 5_000 }).toBe(1);
      expect((await replies('scrollRestored'))[0].payload).toMatchObject({ broken: true });
      await frame.evaluate(`document.getElementById('note').remove(); window.grow(3000);`);
      await expect.poll(scrollY).toBe(1500);
    } finally {
      await page.evaluate(`window.replies = []; frames[0].location.replace('/frame');`);
      await expect.poll(async () => (await replies('ready')).length, { timeout: 10_000 }).toBe(1);
    }
  });

  it('keeps its place through another width, for a note that comes and goes after', async () => {
    try {
      await scrolledTo(1500);
      await page.evaluate(`document.querySelector('iframe').style.width = '700px'`);
      await frame.waitForFunction('innerWidth === 700');
      // Its resize event dispatched.
      await frame.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
      await frame.evaluate(`{
        const note = document.createElement('div');
        note.id = 'note';
        note.setAttribute('data-so-render-error', 'Boom');
        document.getElementById('tall').prepend(note);
        window.grow(800);
      }`);
      await expect.poll(scrollY).toBeLessThan(400);
      await frame.evaluate(`document.getElementById('note').remove(); window.grow(3000);`);
      await expect.poll(scrollY).toBe(1500);
    } finally {
      await page.evaluate(`document.querySelector('iframe').style.width = '900px'`);
    }
  });

  it('forgets the place when the width changes, or the editor scrolls, while a note shows', async () => {
    const breakIt = () =>
      frame.evaluate(`{
        const note = document.createElement('div');
        note.id = 'note';
        note.setAttribute('data-so-render-error', 'Boom');
        document.getElementById('tall').prepend(note);
        window.grow(800);
      }`);
    const fixIt = () => frame.evaluate(`document.getElementById('note').remove(); window.grow(3000);`);
    try {
      await scrolledTo(1500);
      await breakIt();
      await expect.poll(scrollY).toBeLessThan(400);
      await page.evaluate(`document.querySelector('iframe').style.width = '700px'`);
      await frame.waitForFunction('innerWidth === 700');
      // Its resize event dispatched.
      await frame.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
      const at = await scrollY();
      await fixIt();
      await page.waitForTimeout(300);
      expect(await scrollY()).toBe(at);
    } finally {
      await page.evaluate(`document.querySelector('iframe').style.width = '900px'`);
    }
    await frame.waitForFunction('innerWidth === 900');
    await scrolledTo(1500);
    await breakIt();
    await expect.poll(scrollY).toBeLessThan(400);
    await post('scrollBy', { y: -100 });
    const at = await scrollY();
    await fixIt();
    await page.waitForTimeout(300);
    expect(await scrollY()).toBe(at);
    expect(await replies('scrollRestored')).toEqual([]);
  });

  it('says when a page reached in place shows the site’s error page', async () => {
    await frame.evaluate(`dispatchEvent(new Event('siteorigin:navigated'))`);
    await frame.evaluate(`{
      const main = document.createElement('main');
      main.innerHTML = '<section class="so-error"><h1>Error 503</h1></section>';
      document.body.append(main);
      dispatchEvent(new Event('siteorigin:navigated'));
    }`);
    await expect.poll(async () => (await replies('navigated')).length).toBe(2);
    const [fine, failed] = await replies('navigated');
    expect(fine.payload.error).toBeUndefined();
    expect(failed.payload.error).toBe(true);
  });

  it('says the HTTP status the page came with', async () => {
    expect((await replies('ready'))[0].payload.status).toBe(200);
    await page.evaluate(`window.replies = []; frames[0].location.replace('/missing');`);
    await expect.poll(async () => (await replies('ready')).length, { timeout: 10_000 }).toBe(1);
    expect((await replies('ready'))[0].payload.status).toBe(404);
    await page.evaluate(`window.replies = []; frames[0].location.replace('/frame');`);
    await expect.poll(async () => (await replies('ready')).length, { timeout: 10_000 }).toBe(1);
  });

  it('reports a page showing a note as broken, so the editor keeps no place of it', async () => {
    await frame.evaluate(`{
      const note = document.createElement('div');
      note.setAttribute('data-so-render-error', 'Boom');
      document.getElementById('tall').prepend(note);
    }`);
    await post('track', { selected: { ctx: 'page:p', node: 'hero', items: '' }, hovered: null });
    await frame.evaluate(`scrollTo({ top: 300, behavior: 'instant' })`);
    const docHeight = await frame.evaluate('document.documentElement.scrollHeight');
    await expect
      .poll(async () => (await replies('rects')).at(-1)?.payload.viewport)
      .toEqual({ width: 900, height: 600, docHeight, scrollY: 300, broken: true });
  });

  it('ends once its wait is over, where the page got to', async () => {
    await grow(1000);
    await post('restoreScroll', { y: 1800 });
    expect(await done()).toBe(400);
    await grow(3000);
    await page.waitForTimeout(200);
    expect(await scrollY()).toBe(400);
  });

  it('scrolls by what the editor asks after a zoom, unless the author has scrolled the page since (#6978)', async () => {
    const asked = Date.now();
    await post('scrollBy', { y: 200, after: asked });
    await expect.poll(scrollY).toBe(200);
    await page.mouse.move(450, 300);
    await page.mouse.wheel(0, 100);
    await expect.poll(scrollY).toBe(300);
    // Asked for before that wheel: the page stays where the author put it.
    await post('scrollBy', { y: 200, after: asked });
    await page.waitForTimeout(200);
    expect(await scrollY()).toBe(300);
    // Asked for since, it scrolls.
    await post('scrollBy', { y: 200, after: Date.now() + 1 });
    await expect.poll(scrollY).toBe(500);
  });
});
