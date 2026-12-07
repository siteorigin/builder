/**
 * An embedded frame on the canvas (a video, a map, another site's embed) runs the real preview bridge in a real browser
 * frame on another origin, as the editor's preview is: in Edit, a hover over the frame outlines the component it belongs
 * to and a click selects that component, where the frame's own document would otherwise take the pointer; Preview gives
 * the frames the pointer back.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inputReachesFrame } from './frame-input';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const HOST = 'http://host.test';
const SITE = 'http://bridge.test';
const EMBEDDED = 'http://embed.test';
// A frame's own pointer-events give way to Edit's too.
const BOX = 'display:block;width:300px;height:120px;border:0;margin:0;pointer-events:auto';
/** A code placement's wrapper, as the generator writes it: no box of its own. */
const code = (node: string, inner: string) =>
  `<div style="display: contents" data-so-ctx="page:p" data-so-node="${node}" data-so-code="true">${inner}</div>`;
const FRAME = `<!doctype html><html><head><style>body{margin:0}section{padding:10px}</style></head><body>
<main data-so-node="s" data-so-ctx="page:p">
  <section data-so-node="v" data-so-ctx="page:p"><iframe src="${EMBEDDED}/player-v" title="Video" style="${BOX}"></iframe></section>
  <section data-so-node="e" data-so-ctx="page:p"><embed type="text/html" src="${EMBEDDED}/player-e" style="${BOX}"></section>
  <section data-so-node="o" data-so-ctx="page:p"><object type="text/html" data="${EMBEDDED}/player-o" style="${BOX}"></object></section>
  <section data-so-node="c" data-so-ctx="page:p">${code('k', `<iframe data-so-part="player" src="${EMBEDDED}/player-c" title="Map" style="${BOX}"></iframe>`)}</section>
  <section data-so-node="h" data-so-ctx="page:p">${code('q', `<iframe src="${EMBEDDED}/player-h" title="Hidden" style="${BOX};visibility:hidden"></iframe>`)}</section>
  <section data-so-node="b" data-so-ctx="page:p"><div class="clip" style="height:80px;overflow:hidden">${code('r', `<iframe src="${EMBEDDED}/player-b" title="Clipped" style="${BOX}"></iframe>`)}</div></section>
  <section data-so-node="w" data-so-ctx="page:p">${code('m', `<div style="display: contents"><iframe src="${EMBEDDED}/player-w" title="Wrapped" style="${BOX}"></iframe></div>`)}</section>
  <section data-so-node="x" data-so-ctx="page:p"><div class="column" style="width:100px">${code('n', `<iframe src="${EMBEDDED}/player-x" title="Wide" style="${BOX}"></iframe>`)}</div></section>
  <section data-so-node="p" data-so-ctx="page:p"><div class="contained" style="height:80px;contain:paint">${code('t', `<iframe src="${EMBEDDED}/player-p" title="Contained" style="${BOX}"></iframe>`)}</div></section>
  <section data-so-node="z" data-so-ctx="page:p" style="position:relative"><div data-so-node="u" data-so-ctx="page:p" style="height:120px">Under the frame</div>${code('y', `<iframe src="${EMBEDDED}/player-z" title="Over" style="${BOX};position:absolute;top:10px;left:10px"></iframe>`)}</section>
  <form data-so-node="f" data-so-ctx="page:p" style="padding:20px"><input name="children" /><input name="getElementsByTagName" /></form>
</main><script type="module" src="/bridge.js"></script></body></html>`;

interface Message {
  type: string;
  payload: { chain?: { node: string; part?: string }[]; pointer?: boolean };
}

let browser: Browser;
let page: Page;
let frame: Frame;

const messages = () => page.evaluate<Message[]>(`window.seen`);
/** Everything the bridge has sent so far, once it has all arrived: messages from one frame arrive in order. */
async function flushed(): Promise<Message[]> {
  await frame.evaluate(`parent.postMessage({ sessionId: 'so-test', type: 'flushed' }, '*')`);
  await expect.poll(async () => (await messages()).some((m) => m.type === 'flushed')).toBe(true);
  return messages();
}
/** The middle of the embedded element inside the component with this node id, in page coordinates. */
const centreOf = (node: string) =>
  frame.evaluate<{ x: number; y: number }>(`(() => {
    const r = document.querySelector('[data-so-node="${node}"] :is(iframe, embed, object)').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
/** The player document loaded in the component with this node id. */
const player = (node: string) => page.frames().find((f) => f.url() === `${EMBEDDED}/player-${node}`);
/** Hover, then click, the middle of the embedded element in the component with this node id: what the bridge sent. */
async function pick(node: string): Promise<{ hover?: Message; selects: Message[] }> {
  // From the padding of another component, so the hover is news.
  const from = await centreOf(node === 'e' ? 'v' : 'e');
  await page.mouse.move(from.x, from.y - 65);
  await page.evaluate(`window.seen = []`);
  const at = await centreOf(node);
  await page.mouse.move(at.x, at.y);
  await page.mouse.click(at.x, at.y);
  const seen = await flushed();
  return { hover: seen.filter((m) => m.type === 'hover').at(-1), selects: seen.filter((m) => m.type === 'select') };
}
/** The middle of the embedded element in the component with this node id, `dy` below it, in page coordinates. */
const pointAt = async (node: string, dy = 0, dx = 0) => {
  const at = await centreOf(node);
  return { x: at.x + dx, y: at.y + dy };
};
/** Click (or right-click, or double-click) at this point: the messages of that type the bridge sent. */
async function pressAt(at: { x: number; y: number }, type: 'select' | 'contextmenu' | 'dblclick'): Promise<Message[]> {
  await page.evaluate(`window.seen = []`);
  if (type === 'dblclick') await page.mouse.dblclick(at.x, at.y);
  else await page.mouse.click(at.x, at.y, { button: type === 'contextmenu' ? 'right' : 'left' });
  return (await flushed()).filter((m) => m.type === type);
}
/** What a pointer at the middle of that embedded element would land on in the canvas's document. */
const hitAt = (node: string) =>
  frame.evaluate<string>(`(() => {
    const r = document.querySelector('[data-so-node="${node}"] :is(iframe, embed, object)').getBoundingClientRect();
    const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return el ? el.getAttribute('data-so-node') || el.tagName.toLowerCase() : '';
  })()`);
const setMode = (mode: 'edit' | 'preview') =>
  page.evaluate(
    `document.querySelector('iframe').contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: 'mode', payload: { mode: '${mode}' } }, '*')`
  );

describe.skipIf(!browserInstalled)('picking embedded frames on the canvas', () => {
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage({ viewport: { width: 800, height: 1800 } });
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === SITE && url.pathname === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (url.origin === SITE && url.pathname === '/frame') return route.fulfill({ contentType: 'text/html', body: FRAME });
      if (url.origin === EMBEDDED)
        return route.fulfill({ contentType: 'text/html', body: `<!doctype html><body style="margin:0;height:100vh">player</body>` });
      if (url.origin === HOST)
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><title>host</title><body style="margin:0"><iframe name="so-test" src="${SITE}/frame" style="border:0;width:700px;height:1700px"></iframe></body>`
        });
      return route.abort();
    });
    await page.addInitScript(
      `if (location.origin === '${HOST}') { window.seen = []; window.addEventListener('message', (e) => { if (e.data && e.data.sessionId === 'so-test') window.seen.push({ type: e.data.type, payload: e.data.payload }); }); }`
    );
    await page.goto(`${HOST}/`);
    frame = page.frames().find((f) => f.name() === 'so-test')!;
    await frame.waitForSelector('html[data-so-editing]', { state: 'attached' });
    // The players are loaded in their iframes, so a click that reached one would be taken by its document.
    for (const until = Date.now() + 10000; !player('v') || !player('c');) {
      if (Date.now() > until) throw new Error('The embedded player never loaded');
      await page.waitForTimeout(50);
    }
    await inputReachesFrame(page, frame);
  }, 30000);
  afterAll(async () => {
    await browser?.close();
  });

  it('selects the component an embedded frame belongs to when it is hovered and clicked in Edit', async () => {
    const { hover, selects } = await pick('v');
    expect(hover?.payload.chain?.[0]?.node).toBe('v');
    expect(selects).toHaveLength(1);
    expect(selects[0].payload.chain?.[0]?.node).toBe('v');
    // A press of the mouse, which hands the keyboard back to the editor.
    expect(selects[0].payload.pointer).toBe(true);
  });

  it('selects a code component whose root is the frame, and the part marked on it', async () => {
    // The placement's wrapper has no box, so the pointer lands on the section around it: the frame under it is still
    // what was picked.
    const { hover, selects } = await pick('c');
    expect(hover?.payload.chain?.[0]).toMatchObject({ node: 'k', part: 'player' });
    expect(selects).toHaveLength(1);
    expect(selects[0].payload.chain?.[0]).toMatchObject({ node: 'k', part: 'player' });
    expect(selects[0].payload.chain?.map((d) => d.node)).toEqual(['k', 'k', 'c', 's']);
    // Its other ways of being picked name it the same way.
    const [menu] = await pressAt(await pointAt('c'), 'contextmenu');
    expect(menu?.payload.chain?.[0]).toMatchObject({ node: 'k', part: 'player' });
    const [dbl] = await pressAt(await pointAt('c'), 'dblclick');
    expect(dbl?.payload.chain?.[0]).toMatchObject({ node: 'k', part: 'player' });
  });

  it('picks what is behind the frame where the frame is not shown', async () => {
    // Beside the frame, in its section's padding: above it, and to its right.
    expect((await pressAt(await pointAt('c', -65), 'select'))[0]?.payload.chain?.[0]?.node).toBe('c');
    expect((await pressAt(await pointAt('c', 0, 160), 'select'))[0]?.payload.chain?.[0]?.node).toBe('c');
    // A frame hidden from view.
    expect((await pressAt(await pointAt('h'), 'select'))[0]?.payload.chain?.[0]?.node).toBe('h');
    // Inside the box that clips the frame it is the frame's, and below that box, where the frame is cut off, the section's.
    expect((await pressAt(await pointAt('b'), 'select'))[0]?.payload.chain?.[0]?.node).toBe('r');
    expect((await pressAt(await pointAt('b', 25), 'select'))[0]?.payload.chain?.[0]?.node).toBe('b');
    // The same, where the box contains its paint rather than hiding its overflow.
    expect((await pressAt(await pointAt('p'), 'select'))[0]?.payload.chain?.[0]?.node).toBe('t');
    expect((await pressAt(await pointAt('p', 25), 'select'))[0]?.payload.chain?.[0]?.node).toBe('p');
  });

  it('pins a comment dropped over a frame to its component', async () => {
    const track = (comment: boolean) =>
      page.evaluate(
        `document.querySelector('iframe').contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: 'track', payload: { selected: null, hovered: null, slots: [], marks: [], comment: ${comment} } }, '*')`
      );
    await track(true);
    try {
      // The message is queued in the frame before this timer: once it fires, pin mode is on.
      await frame.evaluate(`new Promise((r) => setTimeout(r, 50))`);
      await page.evaluate(`window.seen = []`);
      const at = await pointAt('c');
      await page.mouse.click(at.x, at.y);
      const seen = await flushed();
      const point = seen.filter((m) => m.type === 'commentPoint').at(-1);
      expect(point?.payload.chain?.[0]).toMatchObject({ node: 'k', part: 'player' });
      expect(seen.some((m) => m.type === 'select')).toBe(false);
    } finally {
      await track(false);
    }
  });

  it("picks a frame inside a wrapper of the component's own, and where it reaches past its column", async () => {
    const { hover, selects } = await pick('w');
    expect(hover?.payload.chain?.[0]?.node).toBe('m');
    expect(selects[0]?.payload.chain?.[0]?.node).toBe('m');
    // The column is 100px wide and lets the 300px frame show past it: the frame's right half is still the frame.
    expect((await pressAt(await pointAt('x', 0, 100), 'select'))[0]?.payload.chain?.[0]?.node).toBe('n');
  });

  it('picks a frame placed over another element, not the element under it', async () => {
    expect((await pressAt(await pointAt('z'), 'select'))[0]?.payload.chain?.[0]?.node).toBe('y');
  });

  it("picks a form whose fields are named like the element's own properties", async () => {
    const at = await frame.evaluate<{ x: number; y: number }>(`(() => {
      const r = document.querySelector('[data-so-node="f"]').getBoundingClientRect();
      return { x: r.left + 5, y: r.top + 5 };
    })()`);
    expect((await pressAt(at, 'select'))[0]?.payload.chain?.[0]?.node).toBe('f');
  });

  it('lets the pointer through every kind of embedded element in Edit', async () => {
    for (const node of ['v', 'e', 'o']) expect(await hitAt(node)).toBe(node);
    expect(await hitAt('c')).toBe('c');
  });

  it('gives the embedded frames the pointer back in Preview, and takes it again in Edit', async () => {
    await setMode('preview');
    await frame.waitForSelector('html:not([data-so-editing])', { state: 'attached' });
    expect(await hitAt('v')).toBe('iframe');
    expect(await hitAt('e')).toBe('embed');
    expect(await hitAt('o')).toBe('object');
    expect(await hitAt('c')).toBe('iframe');
    // Real input reaches the player's own document, as it does on the published site.
    await inputReachesFrame(page, player('v')!, await centreOf('v'));
    await setMode('edit');
    await frame.waitForSelector('html[data-so-editing]', { state: 'attached' });
    for (const node of ['v', 'e', 'o', 'c']) expect(await hitAt(node)).toBe(node);
    const { selects } = await pick('v');
    expect(selects.map((m) => m.payload.chain?.[0]?.node)).toEqual(['v']);
  });
});
