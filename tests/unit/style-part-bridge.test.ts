/**
 * The part a selected code placement's Style → Part edits, in the preview bridge's reports (#4179), in a real browser
 * frame: tracked with the selection, every element of the part is measured (each copy a repeated part shows, none
 * hidden at this width, none of another placement's) and reported apart from the selection's own box, which stays the
 * whole placement's. Another part replaces it, and a track without one, or without a selection, drops it.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const HOST = 'http://host.test';
const SITE = 'http://bridge.test';
const FRAME = `<!doctype html><html><head><style>body{margin:0}.card{display:block;height:100px}</style></head><body><main>
<div data-so-ctx="page:home" data-so-node="pricing" data-so-code="true"><section style="height:500px">
  <h2 data-so-part="heading" style="height:40px;margin:0">Plans</h2>
  <div class="so-part--card card" style="width:200px">One</div>
  <div class="so-part--card card" style="width:210px">Two</div>
  <div class="so-part--card card" style="width:220px;display:none">Hidden here</div>
  <a data-so-part="button" style="display:block;width:120px;height:30px">Buy</a>
</section></div>
<div data-so-ctx="page:home" data-so-node="other" data-so-code="true"><section style="height:300px">
  <div class="so-part--card card" style="width:230px">Another placement's</div>
</section></div>
<div data-so-ctx="page:home" data-so-node="row" data-so-items="alice" data-so-code="true"><article style="height:80px">
  <h3 data-so-part="name" style="width:150px;height:20px;margin:0">Alice</h3>
</article></div>
<div data-so-ctx="page:home" data-so-node="row" data-so-items="bob" data-so-code="true"><article style="height:90px">
  <h3 data-so-part="name" style="width:160px;height:20px;margin:0">Bob</h3>
</article></div>
</main><script type="module" src="/bridge.js"></script></body></html>`;

let browser: Browser;
let page: Page;

const post = (type: string, payload: object) =>
  page.evaluate(
    `document.querySelector('iframe').contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: ${JSON.stringify(type)}, payload: ${JSON.stringify(payload)} }, '*')`
  );
type Box = { x: number; y: number; width: number; height: number };
type Report = { selected: Box[]; stylePart?: { part: string; boxes: Box[] } };
const last = async () => (await page.evaluate(`window.seen.filter((m) => m.type === 'rects').at(-1)?.payload`)) as Report | undefined;
const sizes = (boxes: Box[]) => boxes.map((b) => [Math.round(b.width), Math.round(b.height)]);
/** The part reported, and the size of each of its boxes, or null with none. */
const partReported = async () => {
  const r = await last();
  return r ? (r.stylePart ? { part: r.stylePart.part, boxes: sizes(r.stylePart.boxes) } : null) : undefined;
};
const pricing = { ctx: 'page:home', node: 'pricing', items: '' };

describe.skipIf(!browserInstalled)('the part a placement’s Style edits, in the preview’s reports (#4179)', () => {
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
    const frame = page.frames().find((f) => f.name() === 'so-test')!;
    await frame.waitForSelector('html[data-so-editing]', { state: 'attached' });
    await post('mode', { mode: 'edit' });
  }, 30000);
  afterAll(async () => {
    await browser?.close();
  });

  it('reports every element of the part shown, while the selection stays the whole placement', async () => {
    await post('track', { selected: pricing, part: 'card', hovered: null, slots: [], marks: [] });
    // The copy hidden at this width has no box; the other placement's card is not this one's.
    await expect.poll(partReported).toEqual({
      part: 'card',
      boxes: [
        [200, 100],
        [210, 100]
      ]
    });
    expect(sizes((await last())!.selected)).toEqual([[700, 500]]);
  });

  it('marks the part in every row a collection loop shows the placement in, while the selection stays its own row', async () => {
    const alice = { ctx: 'page:home', node: 'row', items: 'alice' };
    await post('track', { selected: alice, part: 'name', hovered: null, slots: [], marks: [] });
    // The style reaches each row: Bob's name is marked too, though only Alice's row is selected.
    await expect.poll(partReported).toEqual({
      part: 'name',
      boxes: [
        [150, 20],
        [160, 20]
      ]
    });
    expect(sizes((await last())!.selected)).toEqual([[700, 80]]);
  });

  it('follows another part as it is chosen', async () => {
    await post('track', { selected: pricing, part: 'heading', hovered: null, slots: [], marks: [] });
    await expect.poll(partReported).toEqual({ part: 'heading', boxes: [[700, 40]] });
    await post('track', { selected: pricing, part: 'button', hovered: null, slots: [], marks: [] });
    await expect.poll(partReported).toEqual({ part: 'button', boxes: [[120, 30]] });
  });

  it('drops the part when the whole placement is styled again, or nothing is selected', async () => {
    await post('track', { selected: pricing, part: 'button', hovered: null, slots: [], marks: [] });
    await expect.poll(partReported).toEqual({ part: 'button', boxes: [[120, 30]] });
    await post('track', { selected: pricing, hovered: null, slots: [], marks: [] });
    await expect.poll(partReported).toBeNull();
    await post('track', { selected: pricing, part: 'heading', hovered: null, slots: [], marks: [] });
    await expect.poll(partReported).toEqual({ part: 'heading', boxes: [[700, 40]] });
    await post('track', { selected: null, part: 'heading', hovered: null, slots: [], marks: [] });
    await expect.poll(async () => (await last())?.stylePart ?? null).toBeNull();
  });

  it('reports no part in Preview', async () => {
    await post('track', { selected: pricing, part: 'card', hovered: null, slots: [], marks: [] });
    await expect.poll(partReported).toEqual({
      part: 'card',
      boxes: [
        [200, 100],
        [210, 100]
      ]
    });
    await post('mode', { mode: 'preview' });
    await expect.poll(async () => (await last())?.stylePart ?? null).toBeNull();
    await post('mode', { mode: 'edit' });
  });
});
