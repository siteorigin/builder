/**
 * Vite's error overlay in a real browser frame (#4509): `<vite-error-overlay>` drawn over the page, whether before the
 * bridge ran or later, is reported to the editor as the page's build error, once, with the message and file it shows,
 * and never twice for an error the bridge already heard on Vite's hot channel. Its end is reported only when an update
 * is applied with no overlay left: closing it by hand mends nothing.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
/** Vite's 'update': its listeners told, the overlay cleared, the update applied, then its listeners told again. */
window.__update = () => { window.__fire('vite:beforeUpdate', {}); window.__clearOverlay(); window.__fire('vite:afterUpdate', {}); };`;

const PAGE = (before = '') =>
  `<!doctype html><html><head><title>Home</title></head><body><section data-so-ctx="page:p" data-so-node="hero"><h1>Hero</h1></section>${before}<script type="module" src="/bridge.js"></script></body></html>`;
const BROKEN_AT_LOAD = PAGE(
  `<script>window.__drawOverlay({ plugin: 'vite-plugin-svelte', message: 'Unexpected token', file: '/src/lib/siteorigin/custom/Hero.svelte:4:2', stack: 'at compile' })</script>`
);

let browser: Browser;
type Message = { type: string; payload: Record<string, unknown> };
type Opened = { page: Page; frame: () => Frame; messages: () => Promise<Message[]> };

/** A host page framing the site's page, with Vite's overlay and hot channel stood in for. */
async function open(body: string): Promise<Opened> {
  const page = await browser.newPage();
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin === SITE && url.pathname === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
    if (url.origin === SITE) return route.fulfill({ contentType: 'text/html', body });
    if (url.origin === HOST)
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><title>host</title><body style="margin:0"><iframe name="so-test" src="${SITE}/" style="border:0;width:700px;height:400px"></iframe></body>`
      });
    return route.abort();
  });
  await page.addInitScript(
    `if (location.origin === '${HOST}') { window.seen = []; window.addEventListener('message', (e) => { if (e.data && e.data.sessionId === 'so-test') window.seen.push({ type: e.data.type, payload: e.data.payload }); }); }`
  );
  await page.addInitScript(`if (location.origin === '${SITE}') { ${HOT} ${OVERLAY} }`);
  await page.goto(`${HOST}/`);
  const messages = () => page.evaluate<Message[]>(`window.seen`);
  await expect.poll(async () => (await messages()).some((m) => m.type === 'ready'), { timeout: 10000 }).toBe(true);
  return { page, frame: () => page.frames().find((f) => f.name() === 'so-test')!, messages };
}
const errors = async (o: Opened) =>
  (await o.messages())
    .filter((m) => m.type === 'runtimeError')
    .map((m) => ({ message: m.payload.message, file: m.payload.file, build: m.payload.build }));
const cleared = async (o: Opened) => (await o.messages()).filter((m) => m.type === 'overlayCleared').length;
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
      file: '/src/lib/siteorigin/custom/Hero.svelte',
      stack: 'at compile'
    });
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
    await o.frame().evaluate(`window.__drawOverlay({ message: 'First failure', file: '/src/a.svelte' })`);
    await expect.poll(() => errors(o).then((e) => e.map((x) => x.message)), { timeout: 5000 }).toEqual(['First failure']);
    // A mutation elsewhere on the page says nothing new about the same overlay.
    await o.frame().evaluate(`document.body.appendChild(document.createElement('div'))`);
    await settle(o);
    expect((await errors(o)).length).toBe(1);
    await o.frame().evaluate(`window.__drawOverlay({ message: 'Second failure', file: '/src/b.svelte' })`);
    await expect.poll(() => errors(o).then((e) => e.map((x) => x.message)), { timeout: 5000 }).toEqual(['First failure', 'Second failure']);
    await o.page.close();
  });

  it('does not report the overlay again for an error the bridge heard on the hot channel', async () => {
    const o = await open(PAGE());
    await o
      .frame()
      .evaluate(
        `window.__fire('vite:error', { err: { message: 'Transform failed', id: '/src/c.svelte' } }); window.__drawOverlay({ message: 'Transform failed', file: '/src/c.svelte' })`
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

  it('says the overlay is gone only once an update is applied without one, not when it is closed by hand', async () => {
    const o = await open(BROKEN_AT_LOAD);
    // Closed by hand (Escape, as Vite's own close() does): the error is still there.
    await o.frame().evaluate(`document.querySelector('vite-error-overlay').close()`);
    await settle(o);
    expect(await o.frame().evaluate(`document.querySelectorAll('vite-error-overlay').length`)).toBe(0);
    expect(await cleared(o)).toBe(0);
    // The fix arrives as an update: Vite clears what overlay there is and applies it.
    await o.frame().evaluate(`window.__update()`);
    await expect.poll(() => cleared(o), { timeout: 5000 }).toBe(1);
    // A later update on a working page says nothing.
    await o.frame().evaluate(`window.__update()`);
    await settle(o);
    expect(await cleared(o)).toBe(1);
    await o.page.close();
  });

  it('says nothing while an update leaves an overlay on the page', async () => {
    const o = await open(PAGE());
    await o.frame().evaluate(`window.__drawOverlay({ message: 'Still broken', file: '/src/d.svelte' })`);
    await expect.poll(() => errors(o).then((e) => e.length), { timeout: 5000 }).toBe(1);
    await o
      .frame()
      .evaluate(
        `window.__fire('vite:beforeUpdate', {}); window.__drawOverlay({ message: 'Still broken', file: '/src/d.svelte' }); window.__fire('vite:afterUpdate', {})`
      );
    await settle(o);
    expect(await cleared(o)).toBe(0);
    await o.page.close();
  });
});
