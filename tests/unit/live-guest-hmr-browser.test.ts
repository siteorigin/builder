import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer as createViteServer, normalizePath, type ViteDevServer } from 'vite';
import { LIVE_GUEST_HEADER, liveGuestPlugin } from '../../src/runtime/policy';

/**
 * A live session guest sees the preview through the relay, which carries plain requests and never a WebSocket: the
 * guest's page follows the host's edits through the live session itself. So the Vite client a guest is sent never
 * tries the dev server's hot update socket (each try failed, and logged), and never carries the host's socket token,
 * while the page's styles and modules still load through it. The editor's own preview keeps its hot updates (#1799).
 */

const require = createRequire(import.meta.url);
const browserInstalled = existsSync(chromium.executablePath());

describe('the Vite client a live session guest is sent', () => {
  let vite: ViteDevServer;
  let browser: Browser | undefined;
  let port: number;
  let root: string;

  beforeAll(async () => {
    // The real path: the dev server names its files by it (macOS: /var is /private/var).
    root = realpathSync(mkdtempSync(join(tmpdir(), 'so-live-guest-hmr-')));
    writeFileSync(
      join(root, 'index.html'),
      '<!doctype html><title>Site</title><script type="module" src="/main.js"></script><p id="p">Hello</p>'
    );
    // A module that takes hot updates, and a style sheet the client puts in the page, as SvelteKit's pages do.
    writeFileSync(
      join(root, 'main.js'),
      "import './site.css';\nif (import.meta.hot) {\n  import.meta.hot.accept();\n  import.meta.hot.on('so:test', (data) => (window.__heard = data));\n}\nwindow.__ready = true;\n"
    );
    writeFileSync(join(root, 'site.css'), '#p { color: rgb(1, 2, 3); }');
    vite = await createViteServer({
      root,
      configFile: false,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0, strictPort: false },
      plugins: [liveGuestPlugin()]
    });
    await vite.listen();
    port = (vite.httpServer!.address() as AddressInfo).port;
    if (browserInstalled) browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    await vite?.close();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  const get = (path: string, guest: boolean, method = 'GET') =>
    new Promise<{ status: number; type: string; etag: unknown; body: string }>((resolve, reject) => {
      const r = request({ host: '127.0.0.1', port, path, method, headers: guest ? { [LIVE_GUEST_HEADER]: '1' } : {} }, (response) => {
        let body = '';
        response.on('data', (d) => (body += d));
        response.on('error', reject);
        response.on('aborted', () => reject(new Error(`${path} was cut off`)));
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            type: String(response.headers['content-type'] ?? ''),
            etag: response.headers.etag,
            body
          })
        );
      });
      r.on('error', reject);
      r.end();
    });

  it('never sends a guest the host’s socket token, however the client is named', async () => {
    const token = vite.config.webSocketToken;
    expect(token).toBeTruthy();
    // Vite's own alias, with a time stamp as Vite writes one, its module id, its query, and its file.
    const file = posix.join('/@fs/', normalizePath(require.resolve('vite/dist/client/client.mjs', { paths: [process.cwd()] })));
    for (const path of ['/@vite/client', `/@vite/client?t=${Date.now()}`, '/@id/@vite/client', '/@vite/client?import', file]) {
      // The editor's client is the one with the token, and its inline source map carries it again.
      const host = await get(path, false);
      expect(host.body, path).toContain(token);
      const map = host.body.match(/sourceMappingURL=data:application\/json;base64,(\S+)/)?.[1];
      expect(Buffer.from(map ?? '', 'base64').toString(), path).toContain(token);
      const guest = await get(path, true);
      expect(guest.status, path).toBe(200);
      expect(guest.type, path).toMatch(/javascript/);
      expect(guest.body, path).not.toContain(token);
      expect(guest.body, path).not.toContain('sourceMappingURL=');
      // A socket of its own that says it is open, so the client waits on nothing.
      expect(guest.body.split('\n', 1)[0], path).toMatch(/^const WebSocket = class \{.*\bOPEN = 1;.*\breadyState = 1;/);
      // Never the editor's validator, which names the editor's body.
      expect(guest.etag, path).toBeUndefined();
      // And the editor's client is untouched by a guest's having been sent its own.
      expect((await get(path, false)).body, path).toBe(host.body);
    }
    expect(await get('/@vite/client', true, 'HEAD')).toMatchObject({ status: 200, body: '' });
  });

  it('leaves a guest’s other responses as they are', async () => {
    for (const path of ['/', '/main.js', '/site.css']) {
      const host = await get(path, false);
      const guest = await get(path, true);
      expect(guest.status, path).toBe(200);
      expect(guest.body, path).toBe(host.body);
    }
  });

  /**
   * Open the page as a guest or as the editor, and say what sockets it tried (those the browser refuses before asking,
   * such as one to port 0, as well as those it asked for), what it logged, the colour the page's style sheet gave, and
   * what it heard of an event the dev server pushed.
   */
  async function visit(guest: boolean, then: (page: Page) => Promise<void>) {
    const context = await browser!.newContext({ extraHTTPHeaders: guest ? { [LIVE_GUEST_HEADER]: '1' } : {} });
    await context.addInitScript(
      `window.__sockets = []; window.WebSocket = new Proxy(window.WebSocket, { construct: (target, args) => (window.__sockets.push(String(args[0])), Reflect.construct(target, args)) });`
    );
    const page = await context.newPage();
    const asked: string[] = [];
    const logged: string[] = [];
    page.on('websocket', (ws) => asked.push(ws.url()));
    page.on('console', (m) => logged.push(`${m.type()}: ${m.text()}`));
    page.on('pageerror', (e) => logged.push(`pageerror: ${e.message}`));
    try {
      await page.goto(`http://127.0.0.1:${port}/`);
      await page.waitForFunction('window.__ready === true');
      const color = await page.evaluate(`getComputedStyle(document.getElementById('p')).color`);
      await then(page);
      const tried = await page.evaluate('window.__sockets');
      const heard = await page.evaluate('window.__heard');
      return { tried, asked, logged, color, heard };
    } finally {
      await context.close();
    }
  }

  const push = () => vite.ws.send({ type: 'custom', event: 'so:test', data: 'pushed' });
  const heard = (page: Page) => page.evaluate('window.__heard');

  it.skipIf(!browserInstalled)('never tries a socket for a guest, and still puts the page’s styles in', async () => {
    const seen = await visit(true, async (page) => {
      // Long enough for a socket to have been tried, and a failed one's fallback after it.
      await page.waitForTimeout(1500);
      push();
      await page.waitForTimeout(500);
    });
    expect(seen.color).toBe('rgb(1, 2, 3)');
    expect(seen.tried).toEqual([]);
    expect(seen.asked).toEqual([]);
    expect(seen.heard).toBeUndefined();
    expect(seen.logged.filter((l) => /websocket|failed to connect|pageerror/i.test(l))).toEqual([]);
  });

  it.skipIf(!browserInstalled)('keeps the editor’s own hot updates', async () => {
    const seen = await visit(false, async (page) => {
      // Pushed until it arrives: the dev server drops an event sent before the page's socket has opened.
      await expect.poll(async () => (push(), heard(page)), { timeout: 15_000, interval: 250 }).toBe('pushed');
    });
    expect(seen.color).toBe('rgb(1, 2, 3)');
    expect(seen.asked.length).toBeGreaterThan(0);
  });
});
