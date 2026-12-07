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
  <section data-so-node="v" data-so-ctx="page:p"><iframe src="${EMBEDDED}/player" title="Video" style="${BOX}"></iframe></section>
  <section data-so-node="e" data-so-ctx="page:p"><embed type="text/html" src="${EMBEDDED}/player" style="${BOX}"></section>
  <section data-so-node="o" data-so-ctx="page:p"><object type="text/html" data="${EMBEDDED}/player" style="${BOX}"></object></section>
</main><script type="module" src="/bridge.js"></script></body></html>`;

interface Message {
  type: string;
  payload: { chain?: { node: string }[] };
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
    const r = document.querySelector('[data-so-node="${node}"] > :is(iframe, embed, object)').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
/** What a pointer at the middle of that embedded element would land on in the canvas's document. */
const hitAt = (node: string) =>
  frame.evaluate<string>(`(() => {
    const r = document.querySelector('[data-so-node="${node}"] > :is(iframe, embed, object)').getBoundingClientRect();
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
    // The player is loaded in the iframe, so a click that reached it would be taken by its document.
    for (const until = Date.now() + 10000; !page.frames().some((f) => f.url() === `${EMBEDDED}/player`);) {
      if (Date.now() > until) throw new Error('The embedded player never loaded');
      await page.waitForTimeout(50);
    }
    await inputReachesFrame(page, frame);
  }, 30000);
  afterAll(async () => {
    await browser?.close();
  });

  it('selects the component an embedded frame belongs to when it is clicked in Edit', async () => {
    // From a component without a frame (the setup's pointer rests on the first one), so the hover is news.
    const from = await centreOf('e');
    await page.mouse.move(from.x, from.y - 70);
    await page.evaluate(`window.seen = []`);
    const at = await centreOf('v');
    await page.mouse.move(at.x, at.y);
    await page.mouse.click(at.x, at.y);
    const seen = await flushed();
    const hover = seen.filter((m) => m.type === 'hover').at(-1);
    expect(hover?.payload.chain?.[0]?.node).toBe('v');
    const selects = seen.filter((m) => m.type === 'select');
    expect(selects).toHaveLength(1);
    expect(selects[0].payload.chain?.[0]?.node).toBe('v');
  });

  it('lets the pointer through every kind of embedded element to its component in Edit', async () => {
    for (const node of ['v', 'e', 'o']) expect(await hitAt(node)).toBe(node);
  });

  it('gives the embedded frames the pointer back in Preview, and takes it again in Edit', async () => {
    await setMode('preview');
    await frame.waitForSelector('html:not([data-so-editing])', { state: 'attached' });
    expect(await hitAt('v')).toBe('iframe');
    expect(await hitAt('e')).toBe('embed');
    expect(await hitAt('o')).toBe('object');
    await setMode('edit');
    await frame.waitForSelector('html[data-so-editing]', { state: 'attached' });
    expect(await hitAt('v')).toBe('v');
  });
});
