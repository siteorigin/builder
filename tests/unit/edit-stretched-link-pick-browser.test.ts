/**
 * A card whose title link is stretched over the whole card (`a::after { position: absolute; inset: 0 }`, as a team
 * grid's profile link and a shop's product title are, #6448) runs the real preview bridge in a real browser frame: the
 * browser reports the link wherever the card is pressed, picture included. In Edit, a press on the picture picks the
 * picture, and a double-click there edits no text, while a press on the title's own words still reaches the title.
 * Preview gives the link its whole card back, so a press on the picture opens it as it does on the website.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bridge } from './bridge-script';
import { inputReachesFrame } from './frame-input';

const browserInstalled = existsSync(chromium.executablePath());

const HOST = 'http://host.test';
const SITE = 'http://bridge.test';
const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==';
/** A code placement's wrapper, as the generator writes it: no box of its own. */
const code = (node: string, inner: string) =>
  `<div style="display: contents" data-so-ctx="page:p" data-so-node="${node}" data-so-code="true">${inner}</div>`;
const FRAME = `<!doctype html><html><head><style>
body{margin:0}section{padding:10px}
.card{position:relative;width:300px;padding:10px}
.card img{display:block;width:300px;height:200px}
.card h3{margin:10px 0;font:16px/20px sans-serif}
.stretched::after{content:'';position:absolute;inset:0}
/* A theme's own rule for the layer, weightier than the bridge's, and a button stretched by its ::before. */
.card h3 a.stretched.stretched::after{pointer-events:auto}
.card button{font:inherit;border:0;padding:0;background:none}
.card button::before{content:'';position:absolute;inset:0}
.social{position:relative;width:300px;padding:30px}
.icon{display:inline-block;width:1px;height:1px;overflow:hidden}
.icon::after{content:'';position:absolute;left:0;top:0;width:44px;height:44px;background:#333}
.icon + .icon::after{left:60px}
.card iframe{display:block;width:300px;height:100px;border:0}
.cover{position:relative;width:300px;height:200px}
.cover img{display:block;width:100%;height:100%}
.cover::after{content:'';position:absolute;inset:0;background:rgb(0 0 0 / 0.2)}
</style></head><body>
<main data-so-node="s" data-so-ctx="page:p">
  <section data-so-node="t" data-so-ctx="page:p">${code(
    'k',
    `<article class="card" data-so-part="card"><img data-so-part="photo" src="${PIXEL}" alt="" /><h3 data-so-part="title"><a class="stretched" href="/people/james" data-so-text="name">James Whitlow</a></h3></article>`
  )}</section>
  <section data-so-node="b" data-so-ctx="page:p">${code(
    'u',
    `<article class="card" data-so-part="card"><img data-so-part="shot" src="${PIXEL}" alt="" /><h3 data-so-part="name"><button type="button" data-so-text="label">Quick view</button></h3></article>`
  )}</section>
  <section data-so-node="i" data-so-ctx="page:p">${code(
    'w',
    `<div class="social" data-so-part="bar"><a class="icon" data-so-part="fb" href="/facebook">Facebook</a><a class="icon" data-so-part="ig" href="/instagram">Instagram</a></div>`
  )}</section>
  <section data-so-node="v" data-so-ctx="page:p">${code(
    'x',
    `<article class="card" data-so-part="card"><iframe data-so-part="player" title="Player"></iframe><h3><a class="stretched so-stretched-link" href="/video">Video</a></h3></article>`
  )}</section>
  <form data-so-node="f" data-so-ctx="page:p" style="padding:20px"><input name="querySelector" /><button type="button">Send</button></form>
  <section data-so-node="c" data-so-ctx="page:p">${code(
    'q',
    `<div class="cover" data-so-part="cover"><img data-so-part="image" src="${PIXEL}" alt="" /></div>`
  )}</section>
</main><script type="module" src="/bridge.js"></script></body></html>`;

interface Message {
  type: string;
  payload: { chain?: { node: string; part?: string }[]; bind?: { node: string; bind: string } };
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
/** The middle of the first element matching `selector` in the canvas, in page coordinates. */
const centreOf = (selector: string) =>
  frame.evaluate<{ x: number; y: number }>(`(() => {
    const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
type Press = 'select' | 'contextmenu' | 'dblclick';
/** Press at the middle of `selector` (a click, a right-click or a double-click): the messages of that type sent. */
const pressAt = async (selector: string, type: Press) => press(await centreOf(selector), type);
/** The same, `dx` and `dy` in from the top left corner of `selector`. */
async function pressIn(selector: string, dx: number, dy: number, type: Press): Promise<Message[]> {
  const at = await frame.evaluate<{ x: number; y: number }>(`(() => {
    const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return { x: r.left + ${dx}, y: r.top + ${dy} };
  })()`);
  return press(at, type);
}
async function press(at: { x: number; y: number }, type: Press): Promise<Message[]> {
  await page.evaluate(`window.seen = []`);
  if (type === 'dblclick') await page.mouse.dblclick(at.x, at.y);
  else await page.mouse.click(at.x, at.y, { button: type === 'contextmenu' ? 'right' : 'left' });
  return (await flushed()).filter((m) => m.type === type);
}
/** What the browser itself finds at the middle of `selector`. */
const hitAt = (selector: string) =>
  frame.evaluate<string>(`(() => {
    const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.tagName.toLowerCase() ?? '';
  })()`);
const setMode = (mode: 'edit' | 'preview') =>
  page.evaluate(
    `document.querySelector('iframe').contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: 'mode', payload: { mode: '${mode}' } }, '*')`
  );

describe.skipIf(!browserInstalled)('picking a picture under a stretched link', () => {
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage({ viewport: { width: 800, height: 1500 } });
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === SITE && url.pathname === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (url.origin === SITE && url.pathname === '/frame') return route.fulfill({ contentType: 'text/html', body: FRAME });
      if (url.origin === HOST)
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><title>host</title><body style="margin:0"><iframe name="so-test" src="${SITE}/frame" style="border:0;width:700px;height:1450px"></iframe></body>`
        });
      return route.abort();
    });
    await page.addInitScript(
      `if (location.origin === '${HOST}') { window.seen = []; window.addEventListener('message', (e) => { if (e.data && e.data.sessionId === 'so-test') window.seen.push({ type: e.data.type, payload: e.data.payload }); }); }`
    );
    await page.goto(`${HOST}/`);
    frame = page.frames().find((f) => f.name() === 'so-test')!;
    await frame.waitForSelector('html[data-so-editing]', { state: 'attached' });
    await inputReachesFrame(page, frame);
  }, 30000);
  afterAll(async () => {
    await browser?.close();
  });

  it('leaves the picture under the link to be pressed in Edit, and gives the link the whole card in Preview', async () => {
    expect(await hitAt('[data-so-part="photo"]')).toBe('img');
    await setMode('preview');
    await frame.waitForSelector('html:not([data-so-editing])', { state: 'attached' });
    try {
      expect(await hitAt('[data-so-part="photo"]')).toBe('a');
    } finally {
      await setMode('edit');
      await frame.waitForSelector('html[data-so-editing]', { state: 'attached' });
    }
  });

  it('double-clicking the picture picks the picture and edits no text', async () => {
    const [dbl] = await pressAt('[data-so-part="photo"]', 'dblclick');
    expect(dbl?.payload.chain?.[0]).toMatchObject({ node: 'k', part: 'photo' });
    expect(dbl?.payload.bind).toBeUndefined();
  });

  it('clicking, hovering and right-clicking the picture name the picture too', async () => {
    const [select] = await pressAt('[data-so-part="photo"]', 'select');
    expect(select?.payload.chain?.[0]).toMatchObject({ node: 'k', part: 'photo' });
    expect(select?.payload.bind).toBeUndefined();
    // From the other card, so the hover is news.
    const from = await centreOf('[data-so-part="image"]');
    await page.mouse.move(from.x, from.y);
    await page.evaluate(`window.seen = []`);
    const at = await centreOf('[data-so-part="photo"]');
    await page.mouse.move(at.x, at.y);
    const hover = (await flushed()).filter((m) => m.type === 'hover').at(-1);
    expect(hover?.payload.chain?.[0]).toMatchObject({ node: 'k', part: 'photo' });
    const [menu] = await pressAt('[data-so-part="photo"]', 'contextmenu');
    expect(menu?.payload.chain?.[0]).toMatchObject({ node: 'k', part: 'photo' });
  });

  it('picks the picture under a button stretched by its ::before', async () => {
    const [dbl] = await pressAt('[data-so-part="shot"]', 'dblclick');
    expect(dbl?.payload.chain?.[0]).toMatchObject({ node: 'u', part: 'shot' });
    expect(dbl?.payload.bind).toBeUndefined();
  });

  it('picks a link by the icon it draws past its own box', async () => {
    // Nothing but the link's own surroundings is under the icon, so the press there is the link's.
    for (const type of ['select', 'dblclick', 'contextmenu'] as const) {
      const [press] = await pressIn('[data-so-part="bar"]', 82, 22, type);
      expect(press?.payload.chain?.[0]).toMatchObject({ node: 'w', part: 'ig' });
    }
    // Beside the icons, the bar around them.
    expect((await pressIn('[data-so-part="bar"]', 200, 22, 'select'))[0]?.payload.chain?.[0]).toMatchObject({ node: 'w', part: 'bar' });
  });

  it("picks the card by its padding, and a player under the link by the player's own box", async () => {
    for (const node of ['k', 'x']) {
      const [pad] = await pressIn(`[data-so-node="${node}"] .card`, 4, 4, 'dblclick');
      expect(pad?.payload.chain?.[0]).toMatchObject({ node, part: 'card' });
      expect(pad?.payload.bind).toBeUndefined();
    }
    const [player] = await pressAt('[data-so-part="player"]', 'select');
    expect(player?.payload.chain?.[0]).toMatchObject({ node: 'x', part: 'player' });
  });

  it('picks a form with a field named like a method', async () => {
    expect((await pressIn('form', 5, 5, 'select'))[0]?.payload.chain?.[0]?.node).toBe('f');
  });

  it("double-clicking the title's own words still edits the title", async () => {
    const [dbl] = await pressAt('a[data-so-text="name"]', 'dblclick');
    expect(dbl?.payload.chain?.[0]).toMatchObject({ node: 'k', part: 'title' });
    expect(dbl?.payload.bind).toMatchObject({ node: 'k', bind: 'name' });
  });

  it("keeps a layer that is not a link's as the element that lays it", async () => {
    // A scrim a cover lays over its picture belongs to the cover: a press there picks the cover, as it always has.
    const [select] = await pressAt('[data-so-part="image"]', 'select');
    expect(select?.payload.chain?.[0]).toMatchObject({ node: 'q', part: 'cover' });
  });
});
