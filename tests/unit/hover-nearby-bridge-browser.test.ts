/**
 * With the hovered element's box the preview bridge reports the text and pictures just above and below it, which the
 * editor's name for it keeps off (#4940): the lines of text themselves, not the width of the blocks holding them, and
 * nothing of the element's own, hidden, out of reach or only beside it.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());
const HOST = 'http://host.test';
const SITE = 'http://nearby.test';
const FRAME = `<!doctype html><html><head><style>body{margin:0;font:16px/20px sans-serif}div,p,h1{margin:0}
.sr{position:absolute;width:1px;height:1px;overflow:hidden}.track{width:100px;height:20px;overflow:hidden;white-space:nowrap}</style></head><body>
<div style="height:300px">Far above the heading</div>
<div style="display:flex">
  <div style="width:400px">
    <div><p><span id="eyebrow">Studio</span></p></div>
    <div style="height:0;overflow:hidden"><span id="badge" style="position:absolute;margin-top:-4px;margin-left:200px">New</span></div>
    <div class="track"><span style="display:inline-block;width:100px"></span>Scrolled out of its track</div>
    <p style="visibility:hidden">Not shown</p>
    <p class="sr">For screen readers only</p>
    <h1 id="heading" data-so-ctx="page:p" data-so-node="heading" style="height:60px">Calm <em>spaces</em></h1>
    <img id="pic" alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" style="display:block;width:120px;height:40px" />
  </div>
  <div style="padding-top:70px">Beside</div>
</div>
<script type="module" src="/bridge.js"></script></body></html>`;

type Box = { x: number; y: number; width: number; height: number };
type Message = { type: string; payload: { hovered?: Box[]; nearby?: Box[] } };

describe.skipIf(!browserInstalled)('what is around the hovered element', () => {
  let browser: Browser;
  let page: Page;
  let frame: Frame;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage();
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === SITE && url.pathname === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (url.origin === SITE && url.pathname === '/frame') return route.fulfill({ contentType: 'text/html', body: FRAME });
      if (url.origin === HOST)
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><title>host</title><body style="margin:0"><iframe name="so-test" src="${SITE}/frame" style="border:0;width:700px;height:600px"></iframe></body>`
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

  const post = (type: string, payload: object) =>
    page.evaluate(
      `document.querySelector('iframe').contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: ${JSON.stringify(type)}, payload: ${JSON.stringify(payload)} }, '*')`
    );
  const report = async () => (await page.evaluate<Message[]>('window.seen')).filter((m) => m.type === 'rects').at(-1)?.payload;
  const boxOf = (id: string) =>
    frame.evaluate<Box>(
      `(() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`
    );

  it('reports the line of text above and the picture below, and reports again when only they move', async () => {
    await post('mode', { mode: 'edit' });
    // At half size the name reaches 60px of the page.
    await post('chromeScale', { scale: 0.5 });
    await post('track', { selected: null, hovered: { ctx: 'page:p', node: 'heading', items: '' } });
    const heading = await boxOf('heading');
    await expect.poll(async () => (await report())?.hovered).toEqual([heading]);
    const text = await boxOf('eyebrow');
    const byRow = async () => [...(await report())!.nearby!].sort((a, b) => a.y - b.y);
    const nearby = await byRow();
    // The eyebrow's words, the badge placed out of the clipping box that holds it, and the picture, and nothing else: not the heading's own words, the hidden line, the one
    // for screen readers, the one far above, or what sits only beside the heading.
    expect(nearby).toHaveLength(3);
    expect(nearby[0].x).toBe(text.x);
    expect(nearby[0].width).toBeCloseTo(text.width, 1);
    expect(nearby[1].x).toBe((await boxOf('badge')).x);
    expect(nearby[2]).toEqual(await boxOf('pic'));
    // The words above grow, with the heading where it was.
    await frame.evaluate(`document.getElementById('eyebrow').textContent = 'Interior design studio'`);
    await post('track', { selected: null, hovered: { ctx: 'page:p', node: 'heading', items: '' } });
    await expect.poll(async () => (await byRow())[0].width).toBeGreaterThan(text.width + 40);
    expect((await report())!.hovered).toEqual([heading]);
    await post('track', { selected: null, hovered: null });
    await expect.poll(async () => (await report())?.nearby).toBeUndefined();
  });

  it('checks the style of nearby boxes without resolving styles for a run of distant siblings', async () => {
    await post('mode', { mode: 'edit' });
    await frame.evaluate(`{
      const column = document.getElementById('heading').parentElement;
      column.insertAdjacentHTML('beforeend','<div class="far" style="position:absolute;top:3000px">Far</div>'.repeat(40));
      const read=window.getComputedStyle;
      window.styleReads={near:0,far:0};
      window.getComputedStyle=(el,...args)=>{
        if(el.id==='pic')window.styleReads.near++;
        if(el.classList.contains('far'))window.styleReads.far++;
        return read.call(window,el,...args);
      };
      window.restoreStyles=()=>{window.getComputedStyle=read;column.querySelectorAll('.far').forEach(n=>n.remove())};
    }`);
    try {
      await post('track', { selected: null, hovered: { ctx: 'page:p', node: 'heading', items: '' } });
      const pic = await boxOf('pic');
      await expect.poll(async () => (await report())?.nearby).toContainEqual(pic);
      expect(await frame.evaluate('window.styleReads.near')).toBeGreaterThan(0);
      expect(await frame.evaluate('window.styleReads.far')).toBe(0);
    } finally {
      await frame.evaluate('window.restoreStyles()');
      await post('track', { selected: null, hovered: null });
      await expect.poll(async () => (await report())?.nearby).toBeUndefined();
    }
  });

  it('looks only as far as the name reaches at the canvas’s zoom, and before anything deep in a neighbour', async () => {
    await post('mode', { mode: 'edit' });
    // A long body after the heading, nested deeper than the eyebrow: it never keeps the eyebrow from being seen.
    await frame.evaluate(
      `document.getElementById('pic').insertAdjacentHTML('afterend', '<div>' + '<p><span><b>Body</b></span></p>'.repeat(300) + '</div>')`
    );
    await post('track', { selected: null, hovered: { ctx: 'page:p', node: 'heading', items: '' } });
    const eyebrow = await boxOf('eyebrow');
    const hasEyebrow = async () => !!(await report())?.nearby?.some((b) => b.x === eyebrow.x && Math.abs(b.width - eyebrow.width) < 0.1);
    await expect.poll(hasEyebrow).toBe(true);
    // At 400% the name reaches 7px of the page, short of the eyebrow 20px up; told the zoom, the page reports again.
    await post('chromeScale', { scale: 4 });
    await expect.poll(hasEyebrow).toBe(false);
    await post('chromeScale', { scale: 0.15 });
    await expect.poll(hasEyebrow).toBe(true);
  });

  it('finds the line above where the layout shows it in another order than the page has it', async () => {
    await post('mode', { mode: 'edit' });
    await post('chromeScale', { scale: 1 });
    // After the eyebrow in the page, but shown far above it.
    await frame.evaluate(`
      const column = document.getElementById('heading').parentElement;
      column.style.display = 'flex';
      column.style.flexDirection = 'column';
      document.getElementById('heading').insertAdjacentHTML('beforebegin', '<p style="order:-1;margin-bottom:200px">Elsewhere</p>');
    `);
    await post('track', { selected: null, hovered: { ctx: 'page:p', node: 'heading', items: '' } });
    await post('chromeScale', { scale: 0.5 });
    const eyebrow = await boxOf('eyebrow');
    await expect
      .poll(async () => !!(await report())?.nearby?.some((b) => b.x === eyebrow.x && b.y < eyebrow.y + eyebrow.height))
      .toBe(true);
  });
});
