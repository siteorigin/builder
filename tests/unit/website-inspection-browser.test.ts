/**
 * A public website's page inspected for the AI assistant in a real headless Chromium (#3273): the steps the app's
 * hidden window runs (src/main/website-inspection.ts), driven through a DevTools session, on a fixture site with a
 * web font, a transparent pinned header over a dark gradient hero, a filled call to action, a section that only shows
 * once it has been scrolled into view, one the page adds as it is scrolled to, and a footer. And the same page reached
 * only through the public proxy (src/main/public-proxy.ts), which refuses a picture on a private address.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserContext, type CDPSession } from 'playwright';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CdpPage } from '../../src/main/review-shot';
import {
  inspectWebsitePage,
  PICTURE_MAX_BYTES,
  PICTURE_MAX_HEIGHT,
  PICTURE_MAX_WIDTH,
  type WebsiteInspectionOptions
} from '../../src/main/website-inspection';
import { startPublicProxy, type PublicProxy } from '../../src/main/public-proxy';

const browserInstalled = existsSync(chromium.executablePath());
const FONT = readFileSync(join(__dirname, '../../resources/font-library/manrope/manrope-latin-wght-normal.woff2'));

const HOME = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Kloof Studio</title>
<style>
@font-face { font-family: 'Fixture Sans'; src: url('/font.woff2') format('woff2'); font-weight: 200 800; }
body { margin: 0; background: #fafaf7; color: #333333; font: 17px/1.6 'Fixture Sans', Georgia, serif; }
header { position: fixed; top: 0; left: 0; right: 0; height: 72px; display: flex; gap: 24px; align-items: center; padding: 0 32px; }
header a { color: #ffffff; text-decoration: none; }
.hero { height: 760px; padding: 160px 64px 0; box-sizing: border-box; background: linear-gradient(135deg, #0b1f3a, #1d4e89); color: #ffffff; }
h1 { font-size: 56px; font-weight: 700; line-height: 1.1; margin: 0 0 24px; }
h2 { font-size: 36px; font-weight: 600; margin: 0 0 16px; }
.btn { display: inline-block; padding: 14px 28px; background: #e4572e; color: #ffffff; border-radius: 6px; text-decoration: none; }
section { padding: 64px; box-sizing: border-box; }
.light { background: #ffffff; height: 640px; }
.light a { color: #1d4e89; }
.reveal { height: 600px; opacity: 0; transition: opacity 0.6s; background: #f1ede4; }
.reveal.shown { opacity: 1; }
.dark { background: #111111; color: #eeeeee; height: 640px; }
footer { background: #0b1f3a; color: #cccccc; height: 220px; padding: 32px 64px; box-sizing: border-box; }
</style></head><body>
<header><a href="/">Kloof</a><a href="/work">Work</a><a href="/contact">Contact</a></header>
<main id="main">
<section class="hero"><h1>Architecture with a sense of place</h1><p>We design homes and studios along the coast, with a light touch on the land they sit on.</p><a class="btn" href="/contact">Start a project</a></section>
<section class="light"><h2>Our practice</h2><p>A small team of architects and makers who see every project through from the first sketch to the last fitting. <a href="/about">About us</a> <a href="/team">The team</a></p></section>
<section class="reveal" id="reveal"><h2>Revealed on scroll</h2><p>This band only shows once it has been scrolled into view, as many sites reveal theirs.</p></section>
<section class="dark" id="dark"><h2>Selected work</h2><p>Houses, studios and a chapel on the cliffs, each shaped by its site and the weather it stands in.</p></section>
</main>
<footer><p>Kloof Studio, Cape Town</p></footer>
<script>
new IntersectionObserver((entries, o) => entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('shown'); o.unobserve(e.target); } })).observe(document.getElementById('reveal'));
let added = false;
addEventListener('scroll', () => {
  if (added || scrollY + innerHeight < document.documentElement.scrollHeight - 400) return;
  added = true;
  const s = document.createElement('section');
  s.style.cssText = 'height: 500px; background: #2e7d32; color: #ffffff';
  s.innerHTML = '<h2>Added as you scroll</h2><p>More work, loaded once the visitor reaches the end of the page.</p>';
  document.getElementById('main').append(s);
});
</script>
</body></html>`;

let server: Server;
let base = '';
let browser: Browser;

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (path === '/') return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(HOME);
    if (path === '/font.woff2') return void res.writeHead(200, { 'content-type': 'font/woff2' }).end(FONT);
    if (path === '/missing') return void res.writeHead(404, { 'content-type': 'text/html' }).end('<h1>Not found</h1>');
    if (path === '/data.json') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"a":1}');
    if (path === '/never') return; // never answers
    if (path === '/hang.png' || path === '/hang.js') return; // never answers
    if (path === '/blocking')
      return void res
        .writeHead(200, { 'content-type': 'text/html' })
        .end(
          '<!doctype html><title>Blocking</title><body style="background:#f1ede4"><h1>Before the script</h1><script src="/hang.js"></script><p>Never parsed.</p></body>'
        );
    if (path === '/cut') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.write(
        '<!doctype html><title>Cut</title><body style="margin:0;background:#123123;color:#ffffff"><h1>Half a page</h1>' +
          '<p>Words.</p>'.repeat(400)
      );
      return void setTimeout(() => res.socket?.destroy(), 150);
    }
    if (path === '/layout')
      return void res
        .writeHead(200, { 'content-type': 'text/html' })
        .end(
          '<!doctype html><title>Layout</title><body style="margin:0"><main><div style="background:#fafafa"><section style="background:#0b1f3a;color:#fff;height:400px"><h1>Hero</h1></section><section style="background:#f1ede4;height:300px"><h2>About</h2></section><section style="background:#2e7d32;color:#fff;height:300px"><h2>Join</h2></section></div></main></body>'
        );
    if (path === '/decorated')
      return void res
        .writeHead(200, { 'content-type': 'text/html' })
        .end(
          '<!doctype html><title>Decorated</title><body style="margin:0"><main><div style="background:#fafafa;position:relative"><div style="position:absolute;inset:0;border:1px solid #ddd"><span>Grid</span></div><section style="background:#0b1f3a;color:#fff;height:400px"><h1>Hero</h1></section><section style="background:#f1ede4;height:400px"><h2>About</h2></section></div></main></body>'
        );
    if (path === '/columns')
      return void res
        .writeHead(200, { 'content-type': 'text/html' })
        .end(
          '<!doctype html><title>Columns</title><body style="margin:0"><main><div style="background:linear-gradient(90deg,#0b1f3a,#1d4e89);display:flex;color:#fff"><div style="width:640px;height:420px"><h1>Left</h1></div><div style="width:640px;height:420px"><p>Right</p></div></div></main></body>'
        );
    if (path === '/wrapped')
      return void res
        .writeHead(200, { 'content-type': 'text/html' })
        .end(
          '<!doctype html><title>Wrapped</title><body style="margin:0;background:#ffffff"><main><div style="background:#0b1f3a;color:#ffffff;padding:120px 40px;min-height:500px"><h1 style="margin:0">One band</h1><p>Its only child of main, painted dark.</p></div></main></body>'
        );
    if (path === '/held')
      return void res
        .writeHead(200, { 'content-type': 'text/html' })
        .end(
          '<!doctype html><title>Held</title><p>The picture below never arrives, so this page never finishes loading.</p><img src="/hang.png">'
        );
    if (path === '/endless')
      return void res
        .writeHead(200, { 'content-type': 'text/html' })
        .end(
          '<!doctype html><title>Endless</title><body style="margin:0"><div id="feed"></div><script>const feed = document.getElementById("feed"); const more = () => { const d = document.createElement("div"); d.style.height = "1200px"; d.style.background = "#" + Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, "0"); feed.append(d); }; more(); more(); addEventListener("scroll", more);</script></body>'
        );
    if (path === '/private')
      return void res
        .writeHead(200, { 'content-type': 'text/html' })
        .end(
          '<!doctype html><title>Private</title><body style="background:#123456"><p>A page whose picture sits on a private address.</p><img src="http://intranet.example.org/secret.png"></body>'
        );
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  if (browserInstalled) browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

/** A fresh page and a DevTools session on it, as the app opens a fresh hidden window for each inspection. */
async function session(context: BrowserContext): Promise<CdpPage> {
  const p = await context.newPage();
  const s: CDPSession = await context.newCDPSession(p);
  const listeners = new Set<(method: string, params: Record<string, unknown>) => void>();
  const events = [
    'Network.requestWillBeSent',
    'Network.responseReceived',
    'Network.loadingFinished',
    'Network.loadingFailed',
    'Page.loadEventFired',
    'Page.domContentEventFired'
  ] as const;
  for (const name of events) s.on(name, (params: unknown) => listeners.forEach((l) => l(name, params as Record<string, unknown>)));
  return {
    send: (method, params) => s.send(method as 'Page.enable', params as never),
    listen: (l) => (listeners.add(l), () => void listeners.delete(l))
  };
}

async function inspect(url: string, opts: WebsiteInspectionOptions = {}, contextOptions: Parameters<Browser['newContext']>[0] = {}) {
  const context = await browser.newContext({ viewport: null, ...contextOptions });
  try {
    return await inspectWebsitePage(await session(context), url, opts);
  } finally {
    await context.close();
  }
}

/** The colour of a picture's pixel at (x, y). */
async function pixel(jpeg: Buffer, x: number, y: number) {
  const { data, info } = await sharp(jpeg).raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return { r: data[i], g: data[i + 1], b: data[i + 2] };
}

describe.skipIf(!browserInstalled)('a website inspected in Chromium', () => {
  it('reads the colours, fonts, type scale and surfaces the page computes, and pictures it small', async () => {
    const result = await inspect(`${base}/`);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { design, picture } = result;
    expect(result.status).toBe(200);
    expect(design.title).toBe('Kloof Studio');
    expect(design.lang).toBe('en');
    expect(design.colors).toMatchObject({ background: '#fafaf7', text: '#333333', primary: '#e4572e', links: '#1d4e89' });
    expect(['#0b1f3a', '#1d4e89']).toContain(design.colors.accent);
    expect(design.colors.palette.map((c) => c.color)).toEqual(expect.arrayContaining(['#fafaf7', '#e4572e', '#111111']));
    expect(design.fonts.loaded).toContain('Fixture Sans');
    expect(design.fonts).toMatchObject({ body: 'Fixture Sans', headings: 'Fixture Sans' });
    expect(design.type.body).toMatchObject({ family: 'Fixture Sans', size: 17, lineHeight: '1.60', color: '#333333' });
    expect(design.type.headings.h1).toMatchObject({
      size: 56,
      weight: 700,
      count: 1,
      color: '#ffffff',
      sample: 'Architecture with a sense of place'
    });
    expect(design.type.headings.h2).toMatchObject({ size: 36, weight: 600 });
    expect(design.buttons[0]).toMatchObject({ background: '#e4572e', text: '#ffffff', radius: '6px', sample: 'Start a project' });

    const [header, hero, ...rest] = design.surfaces;
    // A transparent header over the hero shows the hero's dark blue, so its white links read on it.
    expect(header).toMatchObject({ role: 'header', pinned: true, transparent: true, dark: true, text: '#ffffff' });
    expect(hero).toMatchObject({
      role: 'hero',
      top: 0,
      dark: true,
      gradient: { kind: 'linear', colors: ['#0b1f3a', '#1d4e89'] },
      text: '#ffffff',
      heading: 'Architecture with a sense of place'
    });
    const named = (heading: string) => rest.find((s) => s.heading === heading);
    expect(named('Our practice')).toMatchObject({ role: 'section', background: '#ffffff', dark: false });
    // Shown only once scrolled into view, and only there because the page was scrolled through.
    expect(named('Revealed on scroll')).toMatchObject({ background: '#f1ede4', dark: false });
    expect(named('Selected work')).toMatchObject({ background: '#111111', dark: true, text: '#eeeeee' });
    expect(named('Added as you scroll')).toMatchObject({ background: '#2e7d32' });
    expect(rest.at(-1)).toMatchObject({ role: 'footer', background: '#0b1f3a', dark: true });
    expect(design.page.revealed).toBe(design.page.height);

    expect(picture).not.toBeNull();
    if (!picture) return;
    expect(picture.mediaType).toBe('image/jpeg');
    expect(picture.width).toBeLessThanOrEqual(PICTURE_MAX_WIDTH);
    expect(picture.height).toBeLessThanOrEqual(PICTURE_MAX_HEIGHT);
    expect(picture.bytes).toBeLessThanOrEqual(PICTURE_MAX_BYTES);
    const jpeg = Buffer.from(picture.data, 'base64');
    expect(await sharp(jpeg).metadata()).toMatchObject({ format: 'jpeg', width: picture.width, height: picture.height });
    expect(picture.shows).toBe(Math.min(design.page.height, 3600));
    // The hero's dark blue at the top, and the light section below it.
    const top = await pixel(jpeg, Math.round(picture.width * 0.9), 20);
    expect(top.b).toBeGreaterThan(top.r + 20);
    expect(top.r + top.g + top.b).toBeLessThan(330);
    const light = await pixel(jpeg, Math.round(picture.width * 0.9), Math.round((900 * picture.height) / picture.shows));
    expect(light.r + light.g + light.b).toBeGreaterThan(720);
  });

  it('takes no picture when the model cannot see one', async () => {
    const result = await inspect(`${base}/`, { picture: false });
    expect(result).toMatchObject({ ok: true, picture: null });
  });

  it('says what went wrong for a missing page, a file that is no page, a site that never answers and a stop', async () => {
    expect(await inspect(`${base}/missing`)).toMatchObject({ ok: false, reason: 'status', message: expect.stringContaining('404') });
    expect(await inspect(`${base}/data.json`)).toMatchObject({ ok: false, reason: 'not-html' });
    expect(await inspect(`${base}/never`, { timeoutMs: 1500 })).toMatchObject({ ok: false, reason: 'timeout' });
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 300);
    expect(await inspect(`${base}/never`, { signal: stop.signal })).toMatchObject({ ok: false, reason: 'stopped' });
    expect(await inspect('http://127.0.0.1:1/', { timeoutMs: 5000 })).toMatchObject({ ok: false });
  });

  it('reads a page whose script holds the rest of it back as it stands, long before the deadline', async () => {
    const started = Date.now();
    const result = await inspect(`${base}/blocking`, { loadMs: 800, timeoutMs: 15000, picture: false });
    expect(Date.now() - started).toBeLessThan(8000);
    expect(result).toMatchObject({ ok: true, design: { title: 'Blocking', colors: { background: '#f1ede4' } } });
    if (result.ok) expect(result.notes.join(' ')).toContain('had not finished loading');
  });

  it('reads a page whose connection ends part way as far as it came, and says so', async () => {
    const result = await inspect(`${base}/cut`, { picture: false, loadMs: 3000 });
    expect(result).toMatchObject({ ok: true, design: { title: 'Cut' } });
    if (result.ok) expect(result.notes.join(' ')).toContain('stopped arriving part way');
  });

  it('steps into a painted layout that holds the page’s sections, and reads each section', async () => {
    const result = await inspect(`${base}/layout`, { picture: false });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.design.surfaces.map((s) => s.background)).toEqual(['#0b1f3a', '#f1ede4', '#2e7d32']);
  });

  it('steps into a painted layout even when a decoration lies over all of its sections', async () => {
    const result = await inspect(`${base}/decorated`, { picture: false });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.design.surfaces.map((s) => s.background)).toEqual(expect.arrayContaining(['#0b1f3a', '#f1ede4']));
  });

  it('keeps a painted hero of two columns side by side as one band', async () => {
    const result = await inspect(`${base}/columns`, { picture: false });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.design.surfaces).toHaveLength(1);
    expect(result.design.surfaces[0]).toMatchObject({ role: 'hero', gradient: { colors: ['#0b1f3a', '#1d4e89'] } });
  });

  it('keeps a band that is the only thing in the main content, never stepping past it', async () => {
    const result = await inspect(`${base}/wrapped`, { picture: false });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.design.surfaces[0]).toMatchObject({ role: 'hero', background: '#0b1f3a', dark: true });
  });

  it('reads a page that never finishes loading as it stands, with a note', async () => {
    const result = await inspect(`${base}/held`, { loadMs: 800, timeoutMs: 15000 });
    expect(result).toMatchObject({ ok: true, design: { title: 'Held' } });
    if (result.ok) expect(result.notes.join(' ')).toContain('had not finished loading');
  });

  it('stops scrolling a page that keeps growing, and says how far it got', async () => {
    const started = Date.now();
    const result = await inspect(`${base}/endless`, { picture: false });
    expect(Date.now() - started).toBeLessThan(15000);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.design.page.revealed).toBeLessThan(result.design.page.height);
    // It did scroll: well past the first screen, as the page grew under it.
    expect(result.design.page.revealed).toBeGreaterThan(2400);
    expect(result.notes.join(' ')).toContain('scrolled through');
  });
});

describe.skipIf(!browserInstalled)('a website reached only through the public proxy', () => {
  let proxy: PublicProxy;
  const dials: string[] = [];
  const port = () => Number(new URL(base).port);

  beforeAll(async () => {
    // The fixture site stands in for a public one: its name resolves to this computer, which the test allows alone.
    proxy = await startPublicProxy({
      lookup: async (host) =>
        host === 'kloof.example.org'
          ? [{ address: '127.0.0.1' }]
          : host === 'intranet.example.org'
            ? [{ address: '10.0.0.9' }]
            : Promise.reject(new Error('ENOTFOUND')),
      allow: (ip) => ip === '127.0.0.1',
      connect: (ip, p) => {
        dials.push(`${ip}:${p}`);
        return connect({ host: ip, port: p });
      }
    });
  });
  afterAll(async () => proxy?.close());

  it('loads the page through the proxy and never connects to a picture on a private address', async () => {
    const result = await inspect(
      `http://kloof.example.org:${port()}/private`,
      { picture: false },
      { proxy: { server: `socks5://127.0.0.1:${proxy.port}`, bypass: '<-loopback>' } }
    );
    expect(result).toMatchObject({ ok: true, design: { title: 'Private', colors: { background: '#123456' } } });
    if (result.ok) expect(result.notes.join(' ')).toContain('could not be loaded or were refused');
    expect(dials.length).toBeGreaterThan(0);
    expect(dials.every((d) => d === `127.0.0.1:${port()}`)).toBe(true);
    expect(proxy.refused()).toEqual([{ host: 'intranet.example.org', message: expect.stringContaining('private network') }]);
  });

  it('refuses a page whose own address is on this computer', async () => {
    const result = await inspect(
      `http://127.0.0.2:${port()}/`,
      { picture: false, timeoutMs: 8000 },
      { proxy: { server: `socks5://127.0.0.1:${proxy.port}`, bypass: '<-loopback>' } }
    );
    expect(result).toMatchObject({ ok: false, reason: 'blocked' });
  });
});
