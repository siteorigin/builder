import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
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

describe.skipIf(!browserInstalled)('the Vite client a live session guest is sent', () => {
  let vite: ViteDevServer;
  let browser: Browser;
  let port: number;
  // The real path: the watcher reports a file by it (macOS: /var is /private/var).
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'so-live-guest-hmr-')));

  beforeAll(async () => {
    writeFileSync(join(root, 'index.html'), '<!doctype html><title>Site</title><script type="module" src="/main.js"></script><p id="p">Hello</p>');
    // A module that takes hot updates, and a style sheet the client puts in the page, as SvelteKit's pages do.
    writeFileSync(join(root, 'main.js'), "import './site.css';\nif (import.meta.hot) {\n  import.meta.hot.accept();\n  import.meta.hot.on('so:test', (data) => (window.__heard = data));\n}\nwindow.__ready = true;\n");
    writeFileSync(join(root, 'site.css'), '#p { color: rgb(1, 2, 3); }');
    const [server, launched] = await Promise.all([
      createViteServer({ root, configFile: false, logLevel: 'silent', server: { host: '127.0.0.1', port: 0, strictPort: false }, plugins: [liveGuestPlugin()] }),
      chromium.launch({ headless: true, executablePath: chromium.executablePath() })
    ]);
    vite = server;
    browser = launched;
    await vite.listen();
    port = (vite.httpServer!.address() as AddressInfo).port;
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    await vite?.close();
    rmSync(root, { recursive: true, force: true });
  });

  const get = (path: string, guest: boolean) =>
    new Promise<{ status: number; type: string; body: string }>((resolve, reject) => {
      const r = request({ host: '127.0.0.1', port, path, headers: guest ? { [LIVE_GUEST_HEADER]: '1' } : {} }, (response) => {
        let body = '';
        response.on('data', (d) => (body += d));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, type: String(response.headers['content-type'] ?? ''), body }));
      });
      r.on('error', reject);
      r.end();
    });

  /**
   * Open the page as a guest or as the editor, and say what sockets it tried (those the browser refuses before asking,
   * such as one to port 0, as well as those it asked for), what it logged, and the colour the page's style sheet gave.
   */
  async function visit(guest: boolean, then?: (page: Page) => Promise<void>) {
    const context = await browser.newContext({ extraHTTPHeaders: guest ? { [LIVE_GUEST_HEADER]: '1' } : {} });
    await context.addInitScript(() => {
      const tried: string[] = ((window as unknown as { __sockets: string[] }).__sockets = []);
      const Real = window.WebSocket;
      window.WebSocket = new Proxy(Real, { construct: (target, args: [string, ...unknown[]]) => (tried.push(String(args[0])), Reflect.construct(target, args)) });
    });
    const page = await context.newPage();
    const asked: string[] = [];
    const logged: string[] = [];
    page.on('websocket', (ws) => asked.push(ws.url()));
    page.on('console', (m) => logged.push(`${m.type()}: ${m.text()}`));
    page.on('pageerror', (e) => logged.push(`pageerror: ${e.message}`));
    try {
      await page.goto(`http://127.0.0.1:${port}/`);
      await page.waitForFunction(() => (window as unknown as { __ready?: boolean }).__ready === true);
      const color = await page.$eval('#p', (el) => getComputedStyle(el).color);
      // Long enough for a socket to have been tried, and a failed one's fallback after it.
      await page.waitForTimeout(1500);
      await then?.(page);
      const tried = await page.evaluate(() => (window as unknown as { __sockets: string[] }).__sockets);
      const heard = await page.evaluate(() => (window as unknown as { __heard?: unknown }).__heard);
      return { tried, asked, logged, color, heard };
    } finally {
      await context.close();
    }
  }

  /** Have the dev server push a hot update event to every page connected to it, and give it time to arrive. */
  const push = async (page: Page) => {
    vite.ws.send({ type: 'custom', event: 'so:test', data: 'pushed' });
    await page.waitForTimeout(500);
  };

  it('never tries a socket for a guest, and still puts the page’s styles in', async () => {
    const seen = await visit(true, push);
    expect(seen.color).toBe('rgb(1, 2, 3)');
    expect(seen.heard).toBeUndefined();
    expect(seen.tried).toEqual([]);
    expect(seen.asked).toEqual([]);
    expect(seen.logged.filter((l) => /websocket|failed to connect|pageerror/i.test(l))).toEqual([]);
  });

  it('keeps the editor’s own hot updates', async () => {
    const seen = await visit(false, push);
    expect(seen.color).toBe('rgb(1, 2, 3)');
    expect(seen.asked.length).toBeGreaterThan(0);
    expect(seen.heard).toBe('pushed');
  });

  it('never sends a guest the host’s socket token', async () => {
    const token = vite.config.webSocketToken;
    expect(token).toBeTruthy();
    const host = await get('/@vite/client', false);
    expect(host.body).toContain(token);
    // However the client is named: Vite's own alias, a time stamp, its module id, or its file.
    const file = `/@fs${normalizePath(require.resolve('vite/dist/client/client.mjs', { paths: [process.cwd()] }))}`;
    for (const path of ['/@vite/client', '/@vite/client?t=1', '/@id/@vite/client', '/@vite/client?import', file, '/']) {
      const guest = await get(path, true);
      expect(guest.status, path).toBe(200);
      expect(guest.body, path).not.toContain(token);
      // Nor in the source map Vite would add, which carries the module's text.
      expect(guest.body, path).not.toContain('sourceMappingURL=data:');
    }
    expect((await get('/@vite/client', true)).type).toMatch(/javascript/);
    // The editor's client is untouched by a guest's having been sent its own.
    expect((await get('/@vite/client', false)).body).toBe(host.body);
  });
});
