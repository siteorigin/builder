/**
 * The page kept for a project's next opening (#1766), in a real headless Chromium. Its picture is taken through a
 * DevTools session as the app's hidden window takes it (src/main/kept-page-shot.ts), with the real preview bridge on
 * the page: the first screen at the frame's layout size, pixel ratio and scheme, in Edit, under a measuring frame's
 * name (so it never speaks for the canvas), and not at all when something on it failed. And on the canvas, the page
 * that takes the picture's place says when its first screen is drawn (the bridge's `firstScreen`), not before an
 * image in view has arrived, and never waiting on one below the screen.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import { chromium, type Browser, type CDPSession, type Page, type Route } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { StaticPreviews } from '../../src/main/static-preview';
import type { CdpPage } from '../../src/main/review-shot';
import { shootKeptPage } from '../../src/main/kept-page-shot';
import type { KeptFrame } from '../../src/shared/kept-page';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

let root = '';
let server = '';
let browser: Browser;
const previews = new StaticPreviews();

/** A page of the preview with the bridge on it, as the editor's variant of a page has. */
const page = (head: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#fff}${head}</style></head><body>${body}<script type="module" src="/bridge.js"></script></body></html>`;

async function png(width: number, height: number, color: { r: number; g: number; b: number }) {
  return sharp({ create: { width, height, channels: 3, background: color } })
    .png()
    .toBuffer();
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'so-kept-shot-'));
  const put = (rel: string, body: string | Buffer) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  };
  put('bridge.js', bridge);
  put('blue.png', await png(40, 40, { r: 0, g: 0, b: 255 }));
  // A red band across the top 100 CSS pixels, then white: where the first screen ends shows in the picture's size.
  put('index.html', page('.band{height:100px;background:#f00}', '<div class="band"></div><div style="height:3000px"></div>'));
  // White, or black in the dark scheme.
  put('scheme/index.html', page('@media (prefers-color-scheme: dark){html,body{background:#000}}', '<p>Scheme</p>'));
  // Green only as a measuring frame's page in Edit: the bridge marks <html> with the mode the editor gave it.
  put(
    'measured/index.html',
    page(
      '.flag{height:50px;background:#f00}html[data-so-bridge="edit"].measured .flag{background:#0f0}',
      '<script>if (window.name.startsWith("so-measure-")) document.documentElement.classList.add("measured")</script><div class="flag"></div>'
    )
  );
  put('broken/index.html', page('', '<img src="/missing.png" width="40" height="40">'));
  // Content the page fetches itself, from somewhere the preview does not have (a proxy that sends nothing on).
  put(
    'fetched/index.html',
    page(
      '',
      '<p id="x">Loading</p><script>fetch("/api/missing.json").then((r) => r.text()).then((t) => (document.getElementById("x").textContent = t))</script>'
    )
  );
  // Green on a screen of two pixels per CSS pixel or more, red on any other.
  put(
    'resolution/index.html',
    page('.band{height:100px;background:#f00}@media (min-resolution: 2dppx){.band{background:#0f0}}', '<div class="band"></div>')
  );
  put('slow/index.html', page('', '<img src="/slow/blue.png" width="40" height="40" style="display:block">'));
  server = await previews.serve(root);
  if (browserInstalled) browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  previews.stopAll();
  rmSync(root, { recursive: true, force: true });
});

/** A fresh page and a DevTools session on it, as the app opens a fresh hidden window for each picture. */
async function shoot(route: string, frame: Partial<KeptFrame> = {}, setup?: (p: Page) => Promise<void>) {
  const context = await browser.newContext({ viewport: null });
  const p = await context.newPage();
  await setup?.(p);
  const s: CDPSession = await context.newCDPSession(p);
  const listeners = new Set<(method: string, params: Record<string, unknown>) => void>();
  for (const name of [
    'Network.requestWillBeSent',
    'Network.responseReceived',
    'Network.loadingFinished',
    'Network.loadingFailed',
    'Page.loadEventFired'
  ] as const)
    s.on(name, (params: unknown) => listeners.forEach((l) => l(name, params as Record<string, unknown>)));
  const cdp: CdpPage = {
    send: (method, params) => s.send(method as 'Page.enable', params as never),
    listen: (l) => (listeners.add(l), () => void listeners.delete(l))
  };
  try {
    return await shootKeptPage(
      cdp,
      new URL(route, server).href,
      { pageId: 'p', route, width: 400, height: 300, scale: 2, dpr: 2, scheme: 'light', ...frame },
      { name: 'so-measure-kept-page' }
    );
  } finally {
    await context.close();
  }
}

async function pixel(image: Buffer, x: number, y: number) {
  const { data, info } = await sharp(image).raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return [data[i], data[i + 1], data[i + 2]];
}

describe.skipIf(!browserInstalled)('a page pictured for the next opening', () => {
  it('pictures the first screen, at the top, at the frame’s layout size and pixel ratio', async () => {
    const shot = await shoot('/');
    if (!shot.ok) throw new Error(shot.why);
    expect([shot.pixelWidth, shot.pixelHeight, shot.format]).toEqual([800, 600, 'png']);
    // The band is the top 100 CSS pixels: 200 device pixels.
    expect(await pixel(shot.picture, 10, 190)).toEqual([255, 0, 0]);
    expect(await pixel(shot.picture, 10, 210)).toEqual([255, 255, 255]);
    const fractional = await shoot('/', { width: 401, height: 301, scale: 1.25, dpr: 1.25 });
    if (!fractional.ok) throw new Error(fractional.why);
    expect(Math.abs(fractional.pixelWidth - 401 * 1.25)).toBeLessThanOrEqual(1);
    expect(Math.abs(fractional.pixelHeight - 301 * 1.25)).toBeLessThanOrEqual(1);
  });

  it('lays the page out at the screen’s pixel ratio, as the frame’s page sees it, and draws it at the canvas’s zoom', async () => {
    // At half size on a screen of two pixels per CSS pixel: the page still sees two, and the picture comes out at one.
    const shot = await shoot('/resolution/', { route: '/resolution/', scale: 1, dpr: 2 });
    if (!shot.ok) throw new Error(shot.why);
    expect([shot.pixelWidth, shot.pixelHeight]).toEqual([400, 300]);
    expect(await pixel(shot.picture, 10, 10)).toEqual([0, 255, 0]);
    // The band is 100 CSS pixels tall: 100 pixels of the picture at this zoom.
    expect(await pixel(shot.picture, 10, 90)).toEqual([0, 255, 0]);
    expect(await pixel(shot.picture, 10, 110)).toEqual([255, 255, 255]);
  });

  it('pictures it in the scheme the frame shows it in', async () => {
    const light = await shoot('/scheme/', { route: '/scheme/' });
    const dark = await shoot('/scheme/', { route: '/scheme/', scheme: 'dark' });
    if (!light.ok || !dark.ok) throw new Error('not pictured');
    expect(await pixel(light.picture, 300, 500)).toEqual([255, 255, 255]);
    expect(await pixel(dark.picture, 300, 500)).toEqual([0, 0, 0]);
  });

  it('opens it as a measuring frame’s page, so its bridge never speaks for the canvas, and in Edit', async () => {
    const shot = await shoot('/measured/', { route: '/measured/' });
    if (!shot.ok) throw new Error(shot.why);
    expect(await pixel(shot.picture, 10, 10)).toEqual([0, 255, 0]);
  });

  it('waits for an image on its way, and pictures nothing when one failed', async () => {
    const slow = await shoot('/slow/', { route: '/slow/' }, async (p) => {
      await p.route('**/slow/blue.png', async (r) => {
        await new Promise((ok) => setTimeout(ok, 400));
        await r.continue({ url: new URL('/blue.png', server).href });
      });
    });
    if (!slow.ok) throw new Error(slow.why);
    expect(await pixel(slow.picture, 20, 20)).toEqual([0, 0, 255]);
    const broken = await shoot('/broken/', { route: '/broken/' });
    expect(broken.ok).toBe(false);
    // A fetch of the page's own that fails: its fallback is not what the canvas would show.
    const fetched = await shoot('/fetched/', { route: '/fetched/' });
    expect(fetched.ok).toBe(false);
  });

  it('pictures nothing for a page the preview does not have', async () => {
    expect((await shoot('/nowhere/', { route: '/nowhere/' })).ok).toBe(false);
  });
});

const HOST = 'http://host.test';
const SITE = 'http://bridge.test';

describe.skipIf(!browserInstalled)('the page taking the place of the picture kept of it', () => {
  let host: Page;
  let held: Route | null = null;

  beforeAll(async () => {
    host = await browser.newPage();
    await host.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === SITE && url.pathname === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (url.origin === SITE && url.pathname === '/frame')
        return route.fulfill({
          contentType: 'text/html',
          body: page(
            '',
            '<img id="hero" src="/hero.png" width="200" height="100" style="display:block"><img id="below" src="/below.png" width="20" height="20" style="display:block;margin-top:3000px">'
          )
        });
      // The image in view arrives when the test says; the one below the screen never does.
      if (url.origin === SITE && url.pathname === '/hero.png') return void (held = route);
      if (url.origin === SITE && url.pathname === '/below.png') return;
      if (url.origin === HOST)
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><body style="margin:0"><iframe name="so-test" src="${SITE}/frame" style="border:0;width:600px;height:400px"></iframe><script>window.got = []; addEventListener('message', (e) => window.got.push(e.data.type));</script></body>`
        });
      return route.abort();
    });
    // Its images held, the page never finishes loading: the frame is waited for, not the load.
    await host.goto(`${HOST}/`, { waitUntil: 'domcontentloaded' });
    for (let i = 0; i < 200 && !host.frames().some((f) => f.name() === 'so-test'); i++) await new Promise((r) => setTimeout(r, 25));
    const frame = host.frames().find((f) => f.name() === 'so-test')!;
    await frame.waitForSelector('html[data-so-editing]', { state: 'attached' });
    await host.waitForFunction(`window.got.includes('ready')`);
  }, 30000);

  const ask = () =>
    host.evaluate(
      `document.querySelector('iframe').contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: 'firstScreen', payload: {} }, '*')`
    );
  const answered = () => host.evaluate<number>(`window.got.filter((t) => t === 'firstScreen').length`);

  it('says its first screen is drawn only once the image in view has arrived, never waiting on one below it', async () => {
    await expect.poll(() => held !== null).toBe(true);
    const asked = Date.now();
    await ask();
    await new Promise((r) => setTimeout(r, 400));
    expect(await answered()).toBe(0);
    await held!.fulfill({ contentType: 'image/png', body: await png(200, 100, { r: 0, g: 0, b: 255 }) });
    await expect.poll(answered, { timeout: 3000 }).toBe(1);
    // Answered for the image, well before the moment it would have answered anyway; the image below the screen, still
    // on its way, and the document's load with it, held nothing.
    expect(Date.now() - asked).toBeLessThan(1300);
  });

  it('answers whether an element shows on the first screen with the page at its top, wherever it is scrolled', async () => {
    const frame = host.frames().find((f) => f.name() === 'so-test')!;
    await frame.evaluate(`(() => {
      const top = document.createElement('p'); top.textContent = 'Near the top'; top.setAttribute('data-so-node', 'top'); top.setAttribute('data-so-ctx', 'page:p');
      const low = document.createElement('p'); low.textContent = 'Far down'; low.setAttribute('data-so-node', 'low'); low.setAttribute('data-so-ctx', 'page:p');
      document.body.prepend(top); document.body.append(low);
      scrollTo(0, 1000);
    })()`);
    const place = (key: string, node: string) =>
      host.evaluate(
        `document.querySelector('iframe').contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: 'placeAtTop', payload: { key: ${JSON.stringify(key)}, desc: { ctx: 'page:p', node: ${JSON.stringify(node)}, items: '' } } }, '*')`
      );
    await host.evaluate(
      `window.places = []; addEventListener('message', (e) => e.data.type === 'placeAtTop' && window.places.push(e.data.payload))`
    );
    await place('top', 'top');
    await place('low', 'low');
    await place('gone', 'nowhere');
    await expect
      .poll(() => host.evaluate<unknown[]>('window.places'))
      .toEqual([
        { key: 'top', fits: true },
        { key: 'low', fits: false },
        { key: 'gone', fits: false }
      ]);
    await frame.evaluate(
      `(() => { for (const n of document.querySelectorAll('[data-so-node="top"], [data-so-node="low"]')) n.remove(); scrollTo(0, 0); })()`
    );
  });

  it('says so after a moment whatever is still on its way', async () => {
    const frame = host.frames().find((f) => f.name() === 'so-test')!;
    held = null;
    // Another image in view, which never arrives.
    await frame.evaluate(`document.querySelector('#hero').src = '/hero.png?again'`);
    await expect.poll(() => held !== null).toBe(true);
    const began = Date.now();
    await ask();
    await new Promise((r) => setTimeout(r, 1200));
    expect(await answered()).toBe(1);
    await expect.poll(answered, { timeout: 4000 }).toBe(2);
    expect(Date.now() - began).toBeGreaterThan(1400);
  });
});
