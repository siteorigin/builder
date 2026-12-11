/**
 * The author's pointer in the preview bridge's reports (#4645), in a real browser frame: while the editor asks for it,
 * the page reports where the pointer is as shares of the page's whole width and height and of the box of the element
 * the editor names under it, at most every CURSOR_INTERVAL_MS with the latest move last, again when the page scrolls
 * under a still pointer, and that it left when it leaves the page.
 */
import { existsSync, readFileSync } from 'node:fs';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bridge } from './bridge-script';
import { CURSOR_INTERVAL_MS } from '../../src/shared/live/limits';

const browserInstalled = existsSync(chromium.executablePath());

const HOST = 'http://host.test';
const SITE = 'http://bridge.test';
// The page is 700 wide and 1500 tall: two 600px sections, then a 300px one.
const FRAME = `<!doctype html><html><head><style>body{margin:0}section{height:600px}#last{height:300px}</style></head><body>
<main><section data-so-ctx="page:home" data-so-node="one">One</section><section data-so-ctx="page:home" data-so-node="two">Two</section>
<section id="last">Plain</section></main>
<script type="module" src="/bridge.js"></script></body></html>`;

let browser: Browser;
let page: Page;
let frame: Frame;

const post = (type: string, payload: object) =>
  page.evaluate(
    `document.querySelector('iframe').contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: ${JSON.stringify(type)}, payload: ${JSON.stringify(payload)} }, '*')`
  );
const track = (cursor: boolean) => post('track', { selected: null, hovered: null, slots: [], marks: [], cursor });
type Report = {
  page?: { x: number; y: number };
  target?: { desc: { ctx: string; node: string }; x: number; y: number } | null;
  at?: number;
  client?: { x: number; y: number };
  gone?: true;
};
const stamped = async () => (await page.evaluate(`window.seen.filter((m) => m.type === 'cursor').map((m) => m.payload)`)) as Report[];
/** The reports, without when each move was made (which the stamp test reads) or where in the frame's window (#4646). */
const reports = async () => (await stamped()).map(({ at: _at, client: _client, ...r }) => r);
const clear = () => page.evaluate(`window.seen.length = 0`);
const settle = () => new Promise((r) => setTimeout(r, CURSOR_INTERVAL_MS * 3));

describe.skipIf(!browserInstalled)('the author’s pointer the preview reports (#4645)', () => {
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage({ viewport: { width: 900, height: 700 } });
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === SITE && url.pathname === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (url.origin === SITE) return route.fulfill({ contentType: 'text/html', body: FRAME });
      if (url.origin === HOST)
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><title>host</title><body style="margin:0"><iframe name="so-test" src="${SITE}/frame" style="border:0;width:700px;height:500px;display:block"></iframe></body>`
        });
      return route.abort();
    });
    await page.addInitScript(
      `if (location.origin === '${HOST}') { window.seen = []; window.addEventListener('message', (e) => { if (e.data && e.data.sessionId === 'so-test') window.seen.push({ type: e.data.type, payload: e.data.payload }); }); }`
    );
    await page.goto(`${HOST}/`);
    frame = page.frames().find((f) => f.name() === 'so-test')!;
    await frame.waitForSelector('html[data-so-editing]', { state: 'attached' });
    await post('mode', { mode: 'preview' });
  }, 30000);
  afterAll(async () => {
    await browser?.close();
  });

  it('keeps to the contract’s pace', () => {
    // The bridge runs in the page and imports nothing of the editor's: its copy of the pace is read from its source.
    const source = readFileSync(new URL('../../src/runtime/bridge/cursor.js', import.meta.url), 'utf8');
    expect(source).toContain(`export const CURSOR_INTERVAL_MS = ${CURSOR_INTERVAL_MS};`);
  });

  it('reports nothing until the editor asks for it', async () => {
    await track(false);
    await page.mouse.move(100, 100);
    await page.mouse.move(120, 140);
    await settle();
    expect(await reports()).toEqual([]);
  });

  it('reports the point on the page and on the element under it, in Preview too', async () => {
    await track(true);
    await settle();
    await clear();
    await page.mouse.move(175, 150);
    await expect
      .poll(reports)
      .toEqual([
        { page: { x: 0.25, y: 0.1 }, target: { desc: expect.objectContaining({ ctx: 'page:home', node: 'one' }), x: 0.25, y: 0.25 } }
      ]);
    // Where it is in the frame's window too, for the editor to put its own cursor chat beside it (#4646).
    expect((await stamped()).at(-1)?.client).toEqual({ x: 175, y: 150 });
    // Over no element the editor names: the page's point alone.
    await clear();
    await frame.evaluate(`window.scrollTo(0, 1000)`);
    await settle();
    await clear();
    await page.mouse.move(350, 400);
    await expect.poll(async () => (await reports()).at(-1)).toEqual({ page: { x: 0.5, y: 1400 / 1500 }, target: null });
    await frame.evaluate(`window.scrollTo(0, 0)`);
    await settle();
  });

  it('reports a burst of moves as the first and the last, and no faster than its pace', async () => {
    await page.mouse.move(10, 10);
    await settle();
    await clear();
    const start = Date.now();
    for (let i = 1; i <= 10; i++) await page.mouse.move(10 + i * 30, 10 + i * 20);
    const took = Date.now() - start;
    await settle();
    const seen = await reports();
    // One at once, then at most one a turn while the moves came, and the last after them.
    expect(seen.length).toBeLessThanOrEqual(Math.min(10, Math.ceil(took / CURSOR_INTERVAL_MS) + 2));
    expect(seen.at(-1)).toMatchObject({ page: { x: 310 / 700, y: 210 / 1500 }, target: { desc: { node: 'one' } } });
  });

  it('reports the spot under a still pointer when the page scrolls under it', async () => {
    await page.mouse.move(70, 150);
    await settle();
    await clear();
    await frame.evaluate(`window.scrollTo(0, 500)`);
    // 150 + 500 down the page: 50 into the second section.
    await expect
      .poll(async () => (await reports()).at(-1))
      .toEqual({
        page: { x: 0.1, y: 650 / 1500 },
        target: { desc: expect.objectContaining({ node: 'two' }), x: 0.1, y: 50 / 600 }
      });
    await frame.evaluate(`window.scrollTo(0, 0)`);
    await settle();
  });

  it('stamps each report with when the pointer moved, on the clock the editor’s own events use', async () => {
    await clear();
    const before = Date.now();
    await page.mouse.move(130, 130);
    await expect.poll(async () => (await reports()).length).toBe(1);
    const [r] = (await stamped()) as Array<Report & { at: number }>;
    expect(r.at).toBeGreaterThanOrEqual(before - 50);
    expect(r.at).toBeLessThanOrEqual(Date.now() + 50);
    await settle();
  });

  it('says the pointer left when its page hears it leave, and drops a move still waiting its turn', async () => {
    await page.mouse.move(100, 100);
    await settle();
    await clear();
    await page.mouse.move(110, 110);
    await page.mouse.move(120, 120);
    await frame.evaluate(`document.documentElement.dispatchEvent(new MouseEvent('mouseleave'))`);
    await settle();
    expect(await reports()).toEqual([expect.objectContaining({ page: { x: 110 / 700, y: 110 / 1500 } }), { gone: true }]);
  });

  it('stamps a scroll under a still pointer with when the pointer last moved, and ignores an element scrolling inside the page', async () => {
    await page.mouse.move(70, 150);
    await settle();
    const [movedAt] = (await stamped()).slice(-1).map((r) => r.at!);
    await new Promise((r) => setTimeout(r, 200));
    await clear();
    await frame.evaluate(`window.scrollTo(0, 100)`);
    await expect.poll(async () => (await stamped()).length).toBe(1);
    // The editor drops it if it saw the pointer leave since that move (lib/live-cursor.ts).
    expect((await stamped())[0].at).toBeCloseTo(movedAt, 3);
    await frame.evaluate(`window.scrollTo(0, 0)`);
    await settle();
    // A box of the page scrolling by itself (a carousel turning) is not the pointer moving.
    await frame.evaluate(`(() => {
      const box = document.createElement('div');
      box.id = 'scroller';
      box.style.cssText = 'position:fixed;left:0;top:0;width:50px;height:50px;overflow:auto';
      box.innerHTML = '<div style="height:500px"></div>';
      document.body.append(box);
    })()`);
    await settle();
    await clear();
    await frame.evaluate(`document.getElementById('scroller').scrollTop = 200`);
    await settle();
    expect(await reports()).toEqual([]);
    await frame.evaluate(`document.getElementById('scroller').remove()`);
  });

  it('measures an element laid out as its children (display: contents) by what is inside it', async () => {
    await frame.evaluate(`(() => {
      const wrap = document.createElement('div');
      wrap.id = 'contents';
      wrap.setAttribute('data-so-ctx', 'page:home');
      wrap.setAttribute('data-so-node', 'three');
      wrap.style.cssText = 'display:contents';
      wrap.innerHTML = '<p style="position:fixed;left:100px;top:300px;width:200px;height:100px;margin:0">Inside</p>';
      document.body.append(wrap);
    })()`);
    await settle();
    await clear();
    await page.mouse.move(150, 375);
    await expect
      .poll(async () => (await reports()).at(-1))
      .toMatchObject({ target: { desc: expect.objectContaining({ node: 'three' }), x: 0.25, y: 0.75 } });
    await frame.evaluate(`document.getElementById('contents').remove()`);
    await settle();
  });

  it('stops reporting once the editor stops asking', async () => {
    await track(false);
    await settle();
    await clear();
    await page.mouse.move(100, 100);
    await page.mouse.move(800, 600);
    await settle();
    expect(await reports()).toEqual([]);
  });

  it('takes a `/` pressed away from the page’s own fields for cursor chat in Edit, and tells the editor once (#4646)', async () => {
    await frame.evaluate(`(() => {
      window.pageSlashes = 0;
      window.addEventListener('keydown', (e) => { if (e.key === '/') window.pageSlashes++; });
      const last = document.getElementById('last');
      last.insertAdjacentHTML('beforeend', '<input id="field"><div id="note" contenteditable="true">Note</div><div role="menu"><button id="item">Item</button></div><dialog open><button id="ask">Ask</button></dialog><x-search id="search"></x-search>');
      // A web component whose field sits in a closed shadow root: the document never sees what has focus in it.
      const root = document.getElementById('search').attachShadow({ mode: 'closed' });
      root.innerHTML = '<input>';
      window.searchField = root.querySelector('input');
      document.body.tabIndex = -1;
    })()`);
    const chatKeys = async () => (await page.evaluate(`window.seen.filter((m) => m.type === 'chatKey').length`)) as number;
    const pageSlashes = async () => (await frame.evaluate(`window.pageSlashes`)) as number;
    const press = async (focus: string) => {
      await page.evaluate(`window.seen.length = 0`);
      await frame.evaluate(focus);
      await page.keyboard.press('/');
      await settle();
    };
    const slashOn = (selector: string) => press(`document.querySelector(${JSON.stringify(selector)}).focus()`);
    await post('mode', { mode: 'edit' });
    await track(true);
    await settle();
    // Before the pointer has been on the page, there is nowhere to say it: the page keeps its key.
    await slashOn('body');
    expect(await chatKeys()).toBe(0);
    expect(await pageSlashes()).toBe(1);
    await page.mouse.move(120, 140);
    await settle();
    // Away from any field: the page never hears it, and the editor is told.
    await slashOn('body');
    expect(await chatKeys()).toBe(1);
    expect(await pageSlashes()).toBe(1);
    // Held down: told once.
    await page.evaluate(`window.seen.length = 0`);
    await page.keyboard.down('/');
    await page.keyboard.down('/');
    await page.keyboard.up('/');
    await settle();
    expect(await chatKeys()).toBe(1);
    expect(await pageSlashes()).toBe(1);
    // One the page's own script makes is the page's.
    await page.evaluate(`window.seen.length = 0`);
    await frame.evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }))`);
    await settle();
    expect(await chatKeys()).toBe(0);
    expect(await pageSlashes()).toBe(2);
    // A field, an editable region, a menu, a dialog and a closed web component of the page's keep it.
    await slashOn('#field');
    expect(await chatKeys()).toBe(0);
    expect(await frame.evaluate(`document.getElementById('field').value`)).toBe('/');
    await slashOn('#note');
    expect(await chatKeys()).toBe(0);
    await slashOn('#item');
    expect(await chatKeys()).toBe(0);
    await slashOn('#ask');
    expect(await chatKeys()).toBe(0);
    await press('window.searchField.focus()');
    expect(await chatKeys()).toBe(0);
    expect(await frame.evaluate(`window.searchField.value`)).toBe('/');
    expect(await pageSlashes()).toBe(7);
    // Not while the editor shares no pointer, nor in Preview, where the page is the visitor's.
    await track(false);
    await settle();
    await slashOn('body');
    expect(await chatKeys()).toBe(0);
    await track(true);
    await page.mouse.move(130, 150);
    await post('mode', { mode: 'preview' });
    await settle();
    await slashOn('body');
    expect(await chatKeys()).toBe(0);
    expect(await pageSlashes()).toBe(9);
    await track(false);
  });
});
