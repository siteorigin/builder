/**
 * The page's side of the canvas asking whether it is still there (#4510, src/runtime/bridge/liveness.js), with the real
 * preview bridge in a real browser frame: the page hands the editor a port with its `ready`, answers each question on
 * it on its own main thread (so a page stuck in a loop of its own script answers nothing), and says when it is left.
 */
import { existsSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const FRAME = `<!doctype html><html><body>Frame<script type="module" src="/bridge.js"></script></body></html>`;
const OTHER = `<!doctype html><html><body>Other<script type="module" src="/bridge.js"></script></body></html>`;

// The host keeps each `ready` port with what it was told on it.
const HOST = `<!doctype html><title>host</title>
<iframe name="so-test" src="/frame" style="width:800px;height:400px;border:0"></iframe>
<script>
  window.ports = [];
  window.heard = [];
  window.addEventListener('message', (e) => {
    if (!e.data || e.data.type !== 'ready' || !e.ports[0]) return;
    const n = window.ports.length;
    const port = e.ports[0];
    port.onmessage = (ev) => window.heard.push({ n, ...ev.data });
    window.ports.push(port);
  });
</script>`;

describe.skipIf(!browserInstalled)('the page’s answer to whether it is still there', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage();
    const origin = 'http://liveness.test';
    await page.route(`${origin}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (path === '/frame') return route.fulfill({ contentType: 'text/html', body: FRAME });
      if (path === '/other') return route.fulfill({ contentType: 'text/html', body: OTHER });
      return route.fulfill({ contentType: 'text/html', body: HOST });
    });
    await page.goto(`${origin}/`);
    await page.waitForFunction(`window.ports.length === 1`);
  }, 20000);

  afterAll(async () => {
    await browser?.close();
  });

  const ping = (n: number, seq: number) => page.evaluate(`window.ports[${n}].postMessage({ type: 'ping', seq: ${seq} })`);
  const heard = () => page.evaluate<Array<{ n: number; type: string; seq?: number }>>(`window.heard`);

  it('answers each question on the port it handed over with its ready', async () => {
    await ping(0, 1);
    await ping(0, 2);
    await page.waitForFunction(`window.heard.length >= 2`);
    expect(await heard()).toEqual([
      { n: 0, type: 'pong', seq: 1 },
      { n: 0, type: 'pong', seq: 2 }
    ]);
  });

  it('answers nothing that is not a question', async () => {
    await page.evaluate(
      `window.ports[0].postMessage({ type: 'ping', seq: 'x' }); window.ports[0].postMessage({ type: 'pong', seq: 9 }); window.ports[0].postMessage(null)`
    );
    await ping(0, 3);
    await page.waitForFunction(`window.heard.length >= 3`);
    expect((await heard()).slice(2)).toEqual([{ n: 0, type: 'pong', seq: 3 }]);
  });

  it('says it is being left, and the next page hands over a port of its own', async () => {
    await page.evaluate(`frames[0].location.href = '/other'`);
    await page.waitForFunction(`window.ports.length === 2`);
    expect((await heard()).some((m) => m.n === 0 && m.type === 'leaving')).toBe(true);
    await ping(1, 5);
    await page.waitForFunction(`window.heard.some((m) => m.n === 1 && m.type === 'pong')`);
    expect((await heard()).filter((m) => m.n === 1)).toEqual([{ n: 1, type: 'pong', seq: 5 }]);
  });
});
