/**
 * Vite's error overlay in a real browser frame (#4509): `<vite-error-overlay>` drawn over the page, whether before the
 * bridge ran, later, or on a page whose bridge never loads (the head script, VITE_OVERLAY_WATCH_JS), is reported to the
 * editor as the page's build error, once, with the message and file it shows, and never twice for an error the bridge
 * already heard on Vite's hot channel. Its end is reported only when an update of the file it named is applied with no
 * overlay left: closing it by hand, or an update of another file (which clears Vite's overlay too), mends nothing, and
 * a change shown meanwhile says the build error still stands.
 */
import { existsSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { gzipSync, gunzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { generateProject } from '@generator/index';
import { watchErrorPages } from '../../src/runtime/dev-plugin';
import { PROTOCOL } from '@shared/bridge';
import { EARLY_NAVIGATION, VITE_OVERLAY_WATCH_JS } from '@shared/preview-frame';
import { bridge as bridgeSource } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const HOST = 'http://host.test';
const SITE = 'http://bridge.test';
// The page's updates arrive through a stand-in for Vite's hot channel, which a plain module does not have.
const bridge = bridgeSource.replace(/import\.meta\.hot/g, 'window.__hot');
const HOT = `window.__hot = { handlers: {}, sent: [], on(e, f) { (this.handlers[e] = this.handlers[e] || []).push(f); }, send(e, d) { this.sent.push([e, d]); } };
window.__fire = (e, d) => (window.__hot.handlers[e] || []).forEach((f) => f(d));`;
/**
 * Vite's overlay as its client draws it (vite/dist/client/client.mjs): an element with an open shadow root holding the
 * plugin, the message, the file and the stack, appended to the body after any earlier one is closed.
 */
const OVERLAY = `customElements.define('vite-error-overlay', class extends HTMLElement {
  constructor(err) {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = '<div class="window"><span class="plugin"></span><span class="message-body"></span><div class="file"></div><pre class="stack"></pre></div>';
    if (err.plugin) root.querySelector('.plugin').textContent = '[plugin:' + err.plugin + '] ';
    root.querySelector('.message-body').textContent = err.message.trim();
    root.querySelector('.file').textContent = err.file || '';
    root.querySelector('.stack').textContent = err.stack || '';
  }
  close() { this.remove(); }
});
window.__drawOverlay = (err) => {
  document.querySelectorAll('vite-error-overlay').forEach((n) => n.remove());
  document.body.appendChild(new (customElements.get('vite-error-overlay'))(err));
};
window.__clearOverlay = () => document.querySelectorAll('vite-error-overlay').forEach((n) => n.remove());
/**
 * Vite's 'update' of the modules at the paths given (addresses from the server's root, with Vite's timestamp): its listeners
 * told, the overlay cleared (whatever the update is of), the update applied, then its listeners told again.
 */
window.__update = (paths) => {
  const payload = { type: 'update', updates: paths.map((p) => ({ type: 'js-update', path: p, acceptedPath: p, timestamp: 1 })) };
  window.__fire('vite:beforeUpdate', payload);
  window.__clearOverlay();
  window.__fire('vite:afterUpdate', payload);
};`;

const PAGE = (before = '', bridged = true, head = '') =>
  `<!doctype html><html><head><title>Home</title>${head}</head><body><section data-so-ctx="page:p" data-so-node="hero"><h1>Hero</h1></section>${before}${bridged ? '<script type="module" src="/bridge.js"></script>' : ''}</body></html>`;
/** The file as Vite names it in its overlay: absolute, in the editor's served copy of the project, with line and column. */
const HERO = '/Users/me/Site/.siteorigin/cache/dev/src/lib/siteorigin/custom/Hero.svelte';
const DRAW_HERO = `<script>window.__drawOverlay({ plugin: 'vite-plugin-svelte', message: 'Unexpected token', file: '${HERO}:4:2', stack: 'at compile' })</script>`;
const BROKEN_AT_LOAD = PAGE(DRAW_HERO);

/** SvelteKit's own error page in development (kit's static_error_page), for when the site's layout cannot load. */
const STATIC_ERROR_PAGE =
  '<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>Internal Error</title><script type="module" src="/@vite/client"></script></head><body><h1>500</h1><p>Internal Error</p></body></html>';
/** What the editor's preview serves for an answer written as `answer` writes it below the preview's own middleware. */
async function served(answer: (res: ServerResponse) => void, method = 'GET') {
  const server = createServer((req, res) => watchErrorPages(req, res as never, () => answer(res)));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const got = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, { method });
    const bytes = Buffer.from(await got.arrayBuffer());
    return { status: got.status, body: bytes.toString('utf8'), bytes, length: got.headers.get('content-length'), headers: got.headers };
  } finally {
    server.close();
  }
}
/** An answer as SvelteKit's development server writes it (kit's setResponse): headers set, the status line, then the body. */
async function throughPreview(body: string, status: number, { type = 'text/html; charset=utf-8', method = 'GET' } = {}) {
  const {
    status: got,
    body: text,
    length
  } = await served((res) => {
    res.setHeader('content-type', type);
    res.setHeader('content-length', String(Buffer.byteLength(body)));
    res.writeHead(status);
    if (method !== 'HEAD') res.write(new TextEncoder().encode(body));
    res.end();
  }, method);
  return { status: got, body: text, length };
}

let browser: Browser;
type Message = { type: string; protocolVersion: unknown; navigationId: unknown; payload: Record<string, unknown> };
type Opened = { page: Page; frame: () => Frame; messages: () => Promise<Message[]> };

/** A host page framing the site's page, with Vite's overlay and hot channel stood in for. */
async function open(body: string, { ready = true, at = '/' } = {}): Promise<Opened> {
  const page = await browser.newPage();
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin === SITE && url.pathname === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
    if (url.origin === SITE) return route.fulfill({ contentType: 'text/html', body });
    if (url.origin === HOST)
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><title>host</title><body style="margin:0"><iframe name="so-test" src="${SITE}${at}" style="border:0;width:700px;height:400px"></iframe></body>`
      });
    return route.abort();
  });
  await page.addInitScript(
    `if (location.origin === '${HOST}') { window.seen = []; window.addEventListener('message', (e) => { if (e.data && e.data.sessionId === 'so-test') window.seen.push({ type: e.data.type, protocolVersion: e.data.protocolVersion, navigationId: e.data.navigationId, payload: e.data.payload }); }); }`
  );
  await page.addInitScript(`if (location.origin === '${SITE}') { ${HOT} ${OVERLAY} }`);
  await page.goto(`${HOST}/`);
  const messages = () => page.evaluate<Message[]>(`window.seen`);
  if (ready) await expect.poll(async () => (await messages()).some((m) => m.type === 'ready'), { timeout: 10000 }).toBe(true);
  return { page, frame: () => page.frames().find((f) => f.name() === 'so-test')!, messages };
}
const errors = async (o: Opened) =>
  (await o.messages())
    .filter((m) => m.type === 'runtimeError')
    .map((m) => ({ message: m.payload.message, file: m.payload.file, build: m.payload.build }));
const cleared = async (o: Opened) => (await o.messages()).filter((m) => m.type === 'overlayCleared').length;
/** A change the editor saved arriving on the page, and the page saying it shows it. */
const applied = async (o: Opened, revision: number) => {
  await o.frame().evaluate(`window.__fire('siteorigin:revision', { revision: ${revision}, batch: ${revision} })`);
  await expect
    .poll(async () => (await o.messages()).some((m) => m.type === 'revisionApplied' && m.payload.revision === revision), { timeout: 5000 })
    .toBe(true);
  return (await o.messages()).find((m) => m.type === 'revisionApplied' && m.payload.revision === revision)!.payload;
};
/** Long enough for the page's observer and the editor's messages to have gone through. */
const settle = (o: Opened) => o.page.waitForTimeout(150);

describe.skipIf(!browserInstalled)('Vite’s error overlay on the page (#4509)', () => {
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 30000);
  afterAll(async () => {
    await browser?.close();
  });

  it('tells an overlay drawn before the bridge ran with the page’s ready, naming the file without its line, and not again', async () => {
    const o = await open(BROKEN_AT_LOAD);
    const ready = (await o.messages()).find((m) => m.type === 'ready')!;
    expect(ready.payload.buildError).toEqual({
      message: '[plugin:vite-plugin-svelte] Unexpected token',
      file: HERO,
      stack: 'at compile'
    });
    // The overlay is the one told: a later change to the page says nothing more of it.
    await o.frame().evaluate(`document.body.appendChild(document.createElement('div'))`);
    await settle(o);
    expect(await errors(o)).toEqual([]);
    await o.page.close();
  });

  it('says nothing of a build error in the ready of a page without an overlay', async () => {
    const o = await open(PAGE());
    const ready = (await o.messages()).find((m) => m.type === 'ready')!;
    expect(ready.payload.buildError).toBeUndefined();
    await o.page.close();
  });

  it('reports an overlay drawn later once, and each new one Vite draws in its place', async () => {
    const o = await open(PAGE());
    expect(await errors(o)).toEqual([]);
    await o.frame().evaluate(`window.__drawOverlay({ message: 'First failure', file: '/src/a.svelte:3:1' })`);
    await expect.poll(() => errors(o), { timeout: 5000 }).toEqual([{ message: 'First failure', file: '/src/a.svelte', build: true }]);
    // A mutation elsewhere on the page says nothing new about the same overlay.
    await o.frame().evaluate(`document.body.appendChild(document.createElement('div'))`);
    await settle(o);
    expect((await errors(o)).length).toBe(1);
    await o.frame().evaluate(`window.__drawOverlay({ message: 'Second failure', file: '/src/b.svelte' })`);
    await expect
      .poll(() => errors(o), { timeout: 5000 })
      .toEqual([
        { message: 'First failure', file: '/src/a.svelte', build: true },
        { message: 'Second failure', file: '/src/b.svelte', build: true }
      ]);
    await o.page.close();
  });

  it('does not report the overlay again for an error the bridge heard on the hot channel', async () => {
    const o = await open(PAGE());
    await o
      .frame()
      .evaluate(
        `(async () => { window.__fire('vite:error', { err: { message: 'Transform failed', id: '/src/c.svelte' } }); await Promise.resolve(); await Promise.resolve(); window.__drawOverlay({ message: 'Transform failed', file: '/src/c.svelte' }); })()`
      );
    await settle(o);
    expect(await errors(o)).toEqual([{ message: 'Transform failed', file: '/src/c.svelte', build: true }]);
    // An error Vite told but drew no overlay for (its overlay turned off) keeps no later overlay from being reported.
    await o.frame().evaluate(`window.__clearOverlay(); window.__fire('vite:error', { err: { message: 'Not drawn' } })`);
    await o.page.waitForTimeout(50);
    await o.frame().evaluate(`window.__drawOverlay({ message: 'Drawn later', file: '/src/e.svelte' })`);
    await expect
      .poll(() => errors(o).then((e) => e.map((x) => x.message)), { timeout: 5000 })
      .toEqual(['Transform failed', 'Not drawn', 'Drawn later']);
    await o.page.close();
  });

  it('says the overlay is gone only once an update of its file is applied, not when it is closed by hand or another file updates', async () => {
    const o = await open(BROKEN_AT_LOAD);
    // Closed by hand (Escape, as Vite's own close() does): the error is still there.
    await o.frame().evaluate(`document.querySelector('vite-error-overlay').close()`);
    await settle(o);
    expect(await o.frame().evaluate(`document.querySelectorAll('vite-error-overlay').length`)).toBe(0);
    expect(await cleared(o)).toBe(0);
    // A change of the editor's shown meanwhile says the build error still stands.
    expect((await applied(o, 1)).buildBroken).toBe(true);
    // A stylesheet's update: Vite clears its overlay for any update, but the component is no less broken.
    await o.frame().evaluate(`window.__update(['/src/lib/siteorigin/styles/theme.css?t=1'])`);
    await settle(o);
    expect(await cleared(o)).toBe(0);
    expect((await applied(o, 2)).buildBroken).toBe(true);
    // The fix arrives as an update of the component's file.
    await o.frame().evaluate(`window.__update(['/src/lib/siteorigin/custom/Hero.svelte?t=2'])`);
    await expect.poll(() => cleared(o), { timeout: 5000 }).toBe(1);
    expect((await applied(o, 3)).buildBroken).toBeUndefined();
    // A later update on a working page says nothing.
    await o.frame().evaluate(`window.__update(['/src/lib/siteorigin/custom/Hero.svelte?t=3'])`);
    await settle(o);
    expect(await cleared(o)).toBe(1);
    await o.page.close();
  });

  it('says the overlay Vite drew for an error it told on the hot channel is gone once that file updates, overlay up or not', async () => {
    const o = await open(PAGE());
    await o
      .frame()
      .evaluate(
        `window.__fire('vite:error', { err: { message: 'Transform failed', loc: { file: '/Users/me/Site/src/lib/widget.js', line: 1 } } }); window.__drawOverlay({ message: 'Transform failed', file: '/Users/me/Site/src/lib/widget.js:1:1' })`
      );
    await settle(o);
    // Vite's own way: the overlay still up as the update arrives, which clears it.
    await o.frame().evaluate(`window.__update(['/src/lib/widget.js?t=1'])`);
    await expect.poll(() => cleared(o), { timeout: 5000 }).toBe(1);
    await o.page.close();
  });

  it('matches a file on a Windows drive to the update Vite names it by, through /@fs/ or from the server’s root', async () => {
    for (const path of ['/@fs/C:/Site/src/lib/Widget.svelte?t=1', '/src/lib/Widget.svelte?t=1']) {
      const o = await open(PAGE());
      await o
        .frame()
        .evaluate(
          `window.__fire('vite:error', { err: { message: 'Broken', loc: { file: 'c:\\\\Site\\\\src\\\\lib\\\\Widget.svelte' } } })`
        );
      await o.frame().evaluate(`window.__update([${JSON.stringify(path)}])`);
      await expect.poll(() => cleared(o), { timeout: 5000 }).toBe(1);
      await o.page.close();
    }
  });

  it('says a placement’s note again once the build error over it is mended, which the editor did not show meanwhile', async () => {
    const note = `<div data-so-render-error="Cannot read x" data-so-error-file="src/lib/siteorigin/custom/Card.svelte">Card couldn’t be shown</div>`;
    const o = await open(PAGE(note + DRAW_HERO));
    const said = async () => (await errors(o)).filter((e) => e.message === 'Cannot read x').length;
    await expect.poll(said, { timeout: 5000 }).toBe(1);
    await o.frame().evaluate(`window.__update(['/src/lib/siteorigin/custom/Hero.svelte?t=1'])`);
    await expect.poll(() => cleared(o), { timeout: 5000 }).toBe(1);
    await expect.poll(said, { timeout: 5000 }).toBe(2);
    const order = (await o.messages()).map((m) => m.type).filter((t) => t === 'overlayCleared' || t === 'runtimeError');
    expect(order.slice(-2)).toEqual(['overlayCleared', 'runtimeError']);
    await o.page.close();
  });

  it('in an isolated component preview, says no note again once the build error is mended: its ready said them', async () => {
    const note = `<div data-so-render-error="Cannot read x" data-so-error-file="src/lib/siteorigin/custom/Card.svelte">Card couldn’t be shown</div>`;
    const preview = `<script>window.__siteoriginPreview = { key: 'k', mounted: false }</script>`;
    const o = await open(PAGE(note + DRAW_HERO, true, preview));
    await o.frame().evaluate(`window.__update(['/src/lib/siteorigin/custom/Hero.svelte?t=1'])`);
    await expect.poll(() => cleared(o), { timeout: 5000 }).toBe(1);
    await settle(o);
    await o.frame().evaluate(`new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
    expect((await errors(o)).filter((e) => e.message === 'Cannot read x')).toEqual([]);
    await o.page.close();
  });

  it('in an isolated component preview already shown, says its note again once the build error is mended', async () => {
    const note = `<div data-so-render-error="Cannot read x" data-so-error-file="src/lib/siteorigin/custom/Card.svelte">Card couldn’t be shown</div>`;
    const preview = `<script>window.__siteoriginPreview = { key: 'k', mounted: true }</script>`;
    const o = await open(PAGE(note + DRAW_HERO, true, preview));
    const said = async () => (await errors(o)).filter((e) => e.message === 'Cannot read x').length;
    await expect.poll(said, { timeout: 5000 }).toBe(1);
    await o.frame().evaluate(`window.__update(['/src/lib/siteorigin/custom/Hero.svelte?t=1'])`);
    await expect.poll(() => cleared(o), { timeout: 5000 }).toBe(1);
    await expect.poll(said, { timeout: 5000 }).toBe(2);
    await o.page.close();
  });

  it('says a build error heard as the page is being left belongs to the page that comes next, not to it', async () => {
    const o = await open(PAGE());
    await o.frame().evaluate(`window.__fire('vite:error', { err: { message: 'Broken here', id: '/src/a.svelte' } })`);
    await o.frame().evaluate(`window.dispatchEvent(new Event('beforeunload'))`);
    await o.frame().evaluate(`window.__fire('vite:error', { err: { message: 'Broken there', id: '/src/b.svelte' } })`);
    await expect
      .poll(async () => (await o.messages()).filter((m) => m.type === 'runtimeError').map((m) => [m.payload.message, m.payload.unplaced]), {
        timeout: 5000
      })
      .toEqual([
        ['Broken here', undefined],
        ['Broken there', true]
      ]);
    await o.page.close();
  });

  it('says nothing while an update of the file leaves the overlay it reported on the page', async () => {
    const o = await open(PAGE());
    await o.frame().evaluate(`window.__drawOverlay({ message: 'Still broken', file: '/src/d.svelte' })`);
    await expect.poll(() => errors(o).then((e) => e.length), { timeout: 5000 }).toBe(1);
    const payload = `{ updates: [{ type: 'js-update', path: '/src/d.svelte', acceptedPath: '/src/d.svelte' }] }`;
    // The same overlay, already reported, still there after the update; then a fresh one drawn as the update applies.
    await o.frame().evaluate(`window.__fire('vite:beforeUpdate', ${payload}); window.__fire('vite:afterUpdate', ${payload})`);
    await settle(o);
    await o
      .frame()
      .evaluate(
        `window.__fire('vite:beforeUpdate', ${payload}); window.__drawOverlay({ message: 'Still broken', file: '/src/d.svelte' }); window.__fire('vite:afterUpdate', ${payload})`
      );
    await settle(o);
    expect(await cleared(o)).toBe(0);
    await o.page.close();
  });

  it('bounds a build error’s message, however long Vite’s is', async () => {
    const o = await open(PAGE());
    await o.frame().evaluate(`window.__fire('vite:error', { err: { message: 'x'.repeat(300000), id: '/src/f.svelte' } })`);
    await expect.poll(() => errors(o).then((e) => e.map((x) => String(x.message).length)), { timeout: 5000 }).toEqual([4000]);
    await o.page.close();
  });

  it('is told by the head script on a page whose bridge never loads, once, as the bridge would tell it', async () => {
    const o = await open(PAGE(DRAW_HERO, false, `<script>${VITE_OVERLAY_WATCH_JS}</script>`), { ready: false, at: '/?q=1#top' });
    await expect
      .poll(async () => (await o.messages()).filter((m) => m.type === 'runtimeError'), { timeout: 5000 })
      .toEqual([
        {
          type: 'runtimeError',
          protocolVersion: PROTOCOL,
          navigationId: EARLY_NAVIGATION,
          // Its own address, path, query and fragment: the editor knows no other for a page whose bridge never starts.
          payload: {
            message: '[plugin:vite-plugin-svelte] Unexpected token',
            file: HERO,
            stack: 'at compile',
            build: true,
            address: '/?q=1#top'
          }
        }
      ]);
    await o.frame().evaluate(`document.body.appendChild(document.createElement('div'))`);
    await o.frame().evaluate(`window.__drawOverlay({ message: 'Another', file: '/src/g.svelte' })`);
    await expect.poll(() => errors(o).then((e) => e.map((x) => x.message)), { timeout: 5000 }).toHaveLength(2);
    await o.page.close();
  });

  it('is put in SvelteKit’s own error page by the preview’s server, and tells an overlay Vite draws there', async () => {
    const answer = await throughPreview(STATIC_ERROR_PAGE, 500);
    expect(answer.status).toBe(500);
    expect(answer.length).toBeNull();
    // Once, ahead of Vite's client, so it watches before any overlay can be drawn.
    expect(answer.body).toBe(
      STATIC_ERROR_PAGE.replace('<script type="module" src="/@vite/client">', `<script>${VITE_OVERLAY_WATCH_JS}</script>$&`)
    );
    for (const status of [404, 503]) expect((await throughPreview(STATIC_ERROR_PAGE, status)).body).toBe(answer.body);
    const o = await open(answer.body, { ready: false });
    await o
      .frame()
      .evaluate(`window.__drawOverlay({ plugin: 'vite:import-analysis', message: 'Failed to resolve import', file: '${HERO}' })`);
    await expect
      .poll(() => errors(o), { timeout: 5000 })
      .toEqual([{ message: '[plugin:vite:import-analysis] Failed to resolve import', file: HERO, build: true }]);
    await o.page.close();
  });

  it('is left out by the preview’s server of a page that has it, works, is not a page, or is only asked about', async () => {
    const length = String(Buffer.byteLength(STATIC_ERROR_PAGE));
    const watched = STATIC_ERROR_PAGE.replace('</head>', `<script>${VITE_OVERLAY_WATCH_JS}</script></head>`);
    expect(await throughPreview(watched, 500)).toEqual({ status: 500, body: watched, length: String(Buffer.byteLength(watched)) });
    expect(await throughPreview(STATIC_ERROR_PAGE, 200)).toEqual({ status: 200, body: STATIC_ERROR_PAGE, length });
    expect(await throughPreview(STATIC_ERROR_PAGE, 500, { type: 'text/plain' })).toEqual({ status: 500, body: STATIC_ERROR_PAGE, length });
    expect(await throughPreview(STATIC_ERROR_PAGE, 500, { method: 'HEAD' })).toEqual({ status: 500, body: '', length });
  });

  it('is put in an error page by the preview’s server byte for byte, whatever the status line was given by', async () => {
    // A character split between the first piece and the next stays whole.
    const page = Buffer.from(STATIC_ERROR_PAGE.replace('<h1>500</h1>', '<h1>Erreur é</h1>'));
    const split = page.indexOf(Buffer.from('é')) + 1;
    const answer = await served((res) => {
      res.statusCode = 500;
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.write(page.subarray(0, split));
      res.end(page.subarray(split));
    });
    expect(answer.body).toBe(
      page.toString('utf8').replace('<script type="module" src="/@vite/client">', `<script>${VITE_OVERLAY_WATCH_JS}</script>$&`)
    );
  });

  it('passes every other answer through the preview’s server as it is written: flushed, wrapped again, or streamed', async () => {
    // A status and headers flushed before the body keep both.
    const flushed = await served((res) => {
      res.writeHead(201, { 'content-type': 'text/event-stream', 'x-made': 'here' });
      res.flushHeaders();
      res.end('data: one\n\n');
    });
    expect([flushed.status, flushed.headers.get('x-made'), flushed.body]).toEqual([201, 'here', 'data: one\n\n']);
    // A middleware below that wraps the response's writing keeps it for every piece, not just the first.
    const gzipped = await served((res) => {
      const write = res.write.bind(res);
      const end = res.end.bind(res);
      Object.assign(res, {
        write: (chunk: string) => write(gzipSync(chunk)),
        end: (chunk?: string) => (chunk ? end(gzipSync(chunk)) : end())
      });
      res.setHeader('content-type', 'application/octet-stream');
      res.writeHead(200);
      res.write('first');
      res.end('second');
    });
    expect(String(gunzipSync(gzipped.bytes))).toBe('firstsecond');
  });

  it('leaves the telling to the bridge once it has started: each overlay is reported once', async () => {
    const o = await open(PAGE('', true, `<script>${VITE_OVERLAY_WATCH_JS}</script>`));
    await o.frame().evaluate(`window.__drawOverlay({ message: 'Later', file: '/src/h.svelte' })`);
    await expect.poll(() => errors(o).then((e) => e.length), { timeout: 5000 }).toBe(1);
    await settle(o);
    expect((await errors(o)).length).toBe(1);
    await o.page.close();
  });
});

describe('where the overlay’s head script goes (#4509)', () => {
  it('is in the head of the editor’s preview pages, as markup Svelte leaves alone, and nowhere in the website', () => {
    const state = createStarterState('business', 'Overlay Studio', false);
    const layout = generateProject(state, { instrument: true }).get('src/routes/+layout.svelte') ?? '';
    const head = layout.slice(layout.indexOf('<svelte:head>'), layout.indexOf('</svelte:head>'));
    // Written as the generator writes a string, its `<` escaped so no `</script>` ends the layout's own script.
    expect(head).toContain(`{@html ${JSON.stringify(`<script>${VITE_OVERLAY_WATCH_JS}</script>`).replace(/</g, '\\u003c')}}`);
    expect([...generateProject(state)].filter(([, text]) => text.includes('vite-error-overlay'))).toEqual([]);
  });
});
