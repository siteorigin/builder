/**
 * A selected element with no size still reports where it sits (#4515), in a real browser frame: an empty container, an
 * empty display:contents wrapper and one collapsed to nothing get a box of no size at their place, so the editor can
 * draw a hairline and the selection's chip there. One hidden with display:none (on itself or around it) still reports
 * nothing, and one given content reports its whole box again.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const HOST = 'http://host.test';
const SITE = 'http://bridge.test';
const FRAME = `<!doctype html><html><head><style>body{margin:0}section{height:100px}</style></head><body>
<main id="main">
<section data-so-ctx="page:home" data-so-node="one">One</section>
<div data-so-ctx="page:home" data-so-node="empty"></div>
<div data-so-ctx="page:home" data-so-node="point" style="width:0;height:0;margin-left:30px"></div>
<section data-so-ctx="page:home" data-so-node="two">Two</section>
<div style="display:contents" data-so-ctx="page:home" data-so-node="wrap"></div>
<section data-so-ctx="page:home" data-so-node="three">Three</section>
<div style="display:none"><div data-so-ctx="page:home" data-so-node="inner"></div></div>
<div data-so-ctx="page:home" data-so-node="gone" style="display:none"></div>
<div style="display:none"><div style="display:contents" data-so-ctx="page:home" data-so-node="hiddenwrap"></div></div>
<div style="display:contents"><div style="display:none"></div><div style="display:contents" data-so-ctx="page:home" data-so-node="nested"></div></div>
<section data-so-ctx="page:home" data-so-node="four">Four</section>
<div style="display:flex;padding:10px 20px;height:50px"><b style="width:100px">A</b><div style="display:contents" data-so-ctx="page:home" data-so-node="inflex"></div><b style="width:100px">B</b></div>
<div style="display:contents" data-so-ctx="page:home" data-so-node="text"></div>
<section style="height:1500px">Long</section>
<div style="display:contents" data-so-ctx="page:home" data-so-node="far"></div>
<section style="height:1500px">End</section>
<details><summary>More</summary><div style="display:contents" data-so-ctx="page:home" data-so-node="indetails"></div></details>
<div style="content-visibility:hidden"><div style="display:contents" data-so-ctx="page:home" data-so-node="skipped"></div></div>
<div data-so-ctx="page:home" data-so-node="twin" style="height:20px">Full</div>
<div style="display:contents" data-so-ctx="page:home" data-so-node="twin"></div>
<form><input type="hidden" name="checkVisibility"><div style="display:contents" data-so-ctx="page:home" data-so-node="informs"></div></form>
</main>
<script type="module" src="/bridge.js"></script></body></html>`;

let browser: Browser;
let page: Page;
let frame: Frame;

const post = (type: string, payload: object) =>
  page.evaluate(
    `document.querySelector('iframe').contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: ${JSON.stringify(type)}, payload: ${JSON.stringify(payload)} }, '*')`
  );
type Box = { x: number; y: number; width: number; height: number; anchor?: true };
type Report = { selected: Box[]; selectedDesc: { node: string } | null };
const selectedFor = async (node: string) => {
  const r = (await page.evaluate(`window.seen.filter((m) => m.type === 'rects').at(-1)?.payload`)) as Report | undefined;
  return r?.selectedDesc?.node === node ? r.selected : undefined;
};
const select = (node: string) => post('track', { selected: { ctx: 'page:home', node, items: '' }, hovered: null, slots: [] });

describe.skipIf(!browserInstalled)('a selected element with no size (#4515)', () => {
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
    await post('mode', { mode: 'edit' });
  }, 30000);
  afterAll(async () => {
    await browser?.close();
  });

  it('reports an empty container where it sits, as wide as it lays out and no taller', async () => {
    await select('empty');
    await expect.poll(() => selectedFor('empty')).toEqual([{ x: 0, y: 100, width: 700, height: 0 }]);
  });

  it('reports an element collapsed to nothing as a point where it sits', async () => {
    await select('point');
    await expect.poll(() => selectedFor('point')).toEqual([{ x: 30, y: 100, width: 0, height: 0, anchor: true }]);
  });

  it('reports an empty display:contents wrapper where its content would go', async () => {
    await select('wrap');
    // After the section before it: the end of that section, across the width the wrapper would lay its content out in.
    await expect.poll(() => selectedFor('wrap')).toEqual([{ x: 0, y: 200, width: 700, height: 0, anchor: true }]);
  });

  it('looks past a hidden sibling and out through the wrappers around it for what comes before', async () => {
    await select('nested');
    await expect.poll(() => selectedFor('nested')).toEqual([{ x: 0, y: 300, width: 700, height: 0, anchor: true }]);
  });

  it('marks the start of a flex layout, which could place its content anywhere in it', async () => {
    await select('inflex');
    await expect.poll(() => selectedFor('inflex')).toEqual([{ x: 20, y: 410, width: 0, height: 0, anchor: true }]);
  });

  it('reports a wrapper holding only text by its text', async () => {
    await frame.evaluate(`document.querySelector('[data-so-node="text"]').textContent = 'Hello'`);
    await select('text');
    await expect
      .poll(async () => {
        const boxes = await selectedFor('text');
        return boxes && boxes.map((b) => ({ y: b.y, wide: b.width > 0, tall: b.height > 0, anchor: !!b.anchor }));
      })
      .toEqual([{ y: 470, wide: true, tall: true, anchor: true }]);
  });

  it('reports nothing for an element hidden with display:none, on itself or around it', async () => {
    // Nor for one in a closed disclosure's body, or in content the page skips, which are laid out around it but not shown.
    for (const node of ['gone', 'inner', 'hiddenwrap', 'indetails', 'skipped']) {
      await select(node);
      await expect.poll(() => selectedFor(node)).toEqual([]);
    }
  });

  it('brings the page to an empty wrapper picked below the frame, and leaves it where it is for a hidden one', async () => {
    await frame.evaluate(`window.scrollTo(0, 0)`);
    await select('gone');
    await post('scrollTo', { desc: { ctx: 'page:home', node: 'gone', items: '' }, show: true });
    await expect.poll(() => selectedFor('gone')).toEqual([]);
    expect(await frame.evaluate(`scrollY`)).toBe(0);
    await select('far');
    await post('scrollTo', { desc: { ctx: 'page:home', node: 'far', items: '' }, show: true });
    // Where its content goes (the end of the long section, at 2000 down the page) is in the middle of the frame.
    await expect.poll(() => selectedFor('far')).toEqual([{ x: 0, y: 250, width: 700, height: 0, anchor: true }]);
    await frame.evaluate(`window.scrollTo(0, 0)`);
  });

  it('marks an empty copy of a repeated part where it sits, after the copies with a box', async () => {
    await select('twin');
    await expect
      .poll(async () => (await selectedFor('twin'))?.map((b) => ({ width: b.width, height: b.height, anchor: !!b.anchor })))
      .toEqual([
        { width: 700, height: 20, anchor: false },
        { width: 700, height: 0, anchor: true }
      ]);
  });

  it('marks an empty wrapper in a form whose controls hide its own methods by name', async () => {
    await select('informs');
    await expect
      .poll(async () => (await selectedFor('informs'))?.map((b) => ({ width: b.width, height: b.height, anchor: !!b.anchor })))
      .toEqual([{ width: 700, height: 0, anchor: true }]);
  });

  it('reports the whole box again once the empty container is given content', async () => {
    await select('empty');
    await expect.poll(() => selectedFor('empty')).toEqual([{ x: 0, y: 100, width: 700, height: 0 }]);
    await frame.evaluate(`document.querySelector('[data-so-node="empty"]').style.height = '40px'`);
    await expect.poll(() => selectedFor('empty')).toEqual([{ x: 0, y: 100, width: 700, height: 40 }]);
    await frame.evaluate(`document.querySelector('[data-so-node="empty"]').style.height = ''`);
    await select('wrap');
    await expect.poll(() => selectedFor('wrap')).toEqual([{ x: 0, y: 200, width: 700, height: 0, anchor: true }]);
    await frame.evaluate(`document.querySelector('[data-so-node="wrap"]').innerHTML = '<p style="margin:0;height:30px">Hi</p>'`);
    await expect.poll(() => selectedFor('wrap')).toEqual([{ x: 0, y: 200, width: 700, height: 30 }]);
  });
});
