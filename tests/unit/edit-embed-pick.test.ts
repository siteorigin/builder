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
const BOX = 'display:block;width:300px;height:120px;border:0;margin:0';
const FRAME = `<!doctype html><html><head><style>body{margin:0}section{padding:10px}</style></head><body>
<main data-so-node="s" data-so-ctx="page:p">
  <section data-so-node="v" data-so-ctx="page:p"><iframe src="${EMBEDDED}/player-v" title="Video" style="${BOX}"></iframe></section>
  <section data-so-node="e" data-so-ctx="page:p"><embed type="text/html" src="${EMBEDDED}/player-e" style="${BOX}"></section>
  <section data-so-node="o" data-so-ctx="page:p"><object type="text/html" data="${EMBEDDED}/player-o" style="${BOX}"></object></section>
  <section data-so-node="c" data-so-ctx="page:p"><div style="display: contents" data-so-ctx="page:p" data-so-node="k" data-so-code="true"><iframe data-so-part="player" src="${EMBEDDED}/player-c" title="Map" style="${BOX}"></iframe></div></section>
</main><script type="module" src="/bridge.js"></script></body></html>`;

interface Message {
  type: string;
  payload: { chain?: { node: string; part?: string }[] };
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
    page = await browser.newPage();
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === SITE && url.pathname === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (url.origin === SITE && url.pathname === '/frame') return route.fulfill({ contentType: 'text/html', body: FRAME });
      if (url.origin === EMBEDDED)
        return route.fulfill({ contentType: 'text/html', body: `<!doctype html><body style="margin:0;height:100vh">player</body>` });
      if (url.origin === HOST)
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><title>host</title><body style="margin:0"><iframe name="so-test" src="${SITE}/frame" style="border:0;width:700px;height:700px"></iframe></body>`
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
  });

  it('selects a code component whose root is the frame, and the part marked on it', async () => {
    // The placement's wrapper has no box, so the pointer lands on the section around it: the frame under it is still
    // what was picked.
    const { hover, selects } = await pick('c');
    expect(hover?.payload.chain?.[0]).toMatchObject({ node: 'k', part: 'player' });
    expect(selects).toHaveLength(1);
    expect(selects[0].payload.chain?.[0]).toMatchObject({ node: 'k', part: 'player' });
    expect(selects[0].payload.chain?.map((d) => d.node)).toEqual(['k', 'k', 'c', 's']);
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
    for (const node of ['v', 'e', 'o']) expect(await hitAt(node)).toBe(node);
    const { selects } = await pick('v');
    expect(selects.map((m) => m.payload.chain?.[0]?.node)).toEqual(['v']);
  });
});
