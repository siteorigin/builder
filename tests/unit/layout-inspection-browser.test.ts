/**
 * A layout check's load of a page in a real browser (#4279): the window's page is the editor's empty page on its own
 * origin, the preview's page loads in a measuring frame of it from another site, as the editor's frames load it, and
 * its bridge's messages reach this process through the DevTools binding the page passes them on through.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type BrowserContext } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import host from '../../src/renderer/public/measure.html?raw';
import type { CdpPage } from '../../src/main/review-shot';
import { measureLayoutPage, type LayoutPageLoad } from '../../src/main/layout-inspection-page';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());
const EDITOR = 'http://editor.test';
const PREVIEW = 'http://preview.test';

let dir = '';
let context: BrowserContext;
/** A DevTools connection of the test's own, with sessions as Electron's debugger has them (flat, by session ID). */
let socket: WebSocket;
let nextId = 0;
const answers = new Map<number, (m: { result?: unknown; error?: { message: string } }) => void>();
const events = new Set<(method: string, params: Record<string, unknown>, sessionId?: string) => void>();
const raw = (method: string, params: Record<string, unknown> = {}, sessionId?: string) =>
  new Promise<unknown>((resolve, reject) => {
    const id = ++nextId;
    answers.set(id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });

beforeAll(async () => {
  if (!browserInstalled) return;
  dir = mkdtempSync(join(tmpdir(), 'so-layout-check-'));
  context = await chromium.launchPersistentContext(dir, {
    headless: true,
    executablePath: chromium.executablePath(),
    viewport: { width: 1280, height: 900 },
    args: ['--remote-debugging-port=0']
  });
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin === EDITOR && url.pathname === '/measure.html') return route.fulfill({ contentType: 'text/html', body: host });
    if (url.origin === PREVIEW && url.pathname === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
    if (url.origin === PREVIEW && url.pathname.startsWith('/p'))
      return route.fulfill({ contentType: 'text/html', body: pages.get(url.pathname) ?? '' });
    return route.fulfill({ status: 404, body: '' });
  });
  const port = readFileSync(join(dir, 'DevToolsActivePort'), 'utf8').split('\n')[0];
  const { webSocketDebuggerUrl } = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()) as {
    webSocketDebuggerUrl: string;
  };
  socket = new WebSocket(webSocketDebuggerUrl);
  await new Promise((resolve, reject) => ((socket.onopen = resolve), (socket.onerror = reject)));
  socket.onmessage = (e) => {
    const m = JSON.parse(String(e.data)) as { id?: number; method?: string; params?: Record<string, unknown>; sessionId?: string };
    if (m.id) {
      answers.get(m.id)?.(m as never);
      answers.delete(m.id);
    } else if (m.method) events.forEach((l) => l(m.method!, m.params ?? {}, m.sessionId));
  };
}, 30000);
afterAll(async () => {
  socket?.close();
  await context?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const so = (node: string) => `data-so-ctx="page:p" data-so-node="${node}"`;
/** A page of the preview with the bridge on it; dark where the page reads a dark device setting. */
const PAGE = (body: string) => `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;font:16px/1.5 sans-serif;color:#111;background:#fff}
@media (prefers-color-scheme: dark){body{background:#000;color:#eee}}
</style></head><body><main ${so('main')}><h1 ${so('title')}>A measured page</h1>${body}</main><script type="module" src="/bridge.js"></script></body></html>`;
const pages = new Map<string, string>();
let pageCount = 0;

/** Load `body` as a page of the preview in a window of its own, as a layout check loads it, and give back what it answered. */
async function measure(body: string, load: Partial<LayoutPageLoad> = {}) {
  const path = `/p${++pageCount}`;
  pages.set(path, PAGE(body));
  const p = await context.newPage();
  try {
    // This page's own target, whatever other blank tabs the browser has.
    const probe = await context.newCDPSession(p);
    const { targetInfo } = (await probe.send('Target.getTargetInfo')) as { targetInfo: { targetId: string } };
    await probe.detach();
    const { sessionId: own } = (await raw('Target.attachToTarget', { targetId: targetInfo.targetId, flatten: true })) as {
      sessionId: string;
    };
    // The page's own session is the window's; every other one is a session it attached to.
    const cdp: CdpPage = {
      send: (method, params, sessionId) => raw(method, params ?? {}, sessionId ?? own),
      listen: (l) => {
        const f = (method: string, params: Record<string, unknown>, sessionId?: string) =>
          sessionId === own ? l(method, params) : sessionId ? l(method, params, sessionId) : undefined;
        events.add(f);
        return () => void events.delete(f);
      }
    };
    const result = await measureLayoutPage(
      cdp,
      {
        host: `${EDITOR}/measure.html`,
        url: `${PREVIEW}${path}`,
        width: 390,
        sessionId: 'so-measure-test',
        requestId: 'r1',
        command: () => ({ requestId: 'r1', ctx: 'page:p', rootIds: ['main'], animations: true }),
        ...load
      },
      new AbortController().signal
    );
    // The frame the page was measured in, as the window's page holds it.
    const frame = await p.evaluate(`(() => {
      const f = document.querySelector('iframe');
      return f && { name: f.name, sandbox: f.getAttribute('sandbox'), inert: f.inert, width: f.style.width, height: f.style.height, scheme: f.style.colorScheme, location: location.href };
    })()`);
    await raw('Target.detachFromTarget', { sessionId: own }).catch(() => undefined);
    return { ...result, frame };
  } finally {
    await p.close();
  }
}

describe.skipIf(!browserInstalled)('a layout check’s load in a hidden window', () => {
  it('measures the preview’s page in a measuring frame of the editor’s empty page, at the width asked for', async () => {
    const r = await measure(`<p ${so('para')}>Words.</p>`);
    expect(r.answered).toBe(true);
    const report = r.report as { error?: string; viewportWidth?: number; issues?: unknown[] };
    expect(report.error).toBeUndefined();
    expect(report.viewportWidth).toBe(390);
    expect(Array.isArray(report.issues)).toBe(true);
    // The frame as the editor's measuring frames were made, in the editor's own page.
    expect(r.frame).toEqual({
      name: 'so-measure-test',
      sandbox: 'allow-scripts allow-same-origin',
      inert: true,
      width: '390px',
      height: '900px',
      scheme: '',
      location: `${EDITOR}/measure.html`
    });
  });

  it('shows the page in the palette asked for, and says so', async () => {
    const dark = await measure('', { scheme: 'dark' });
    expect(dark.report).toMatchObject({ scheme: 'dark' });
    expect((dark.report as { error?: string }).error).toBeUndefined();
    expect((dark.frame as { scheme: string }).scheme).toBe('dark');
    const light = await measure('', { scheme: 'light' });
    expect(light.report).toMatchObject({ scheme: 'light' });
    expect((light.report as { error?: string }).error).toBeUndefined();
    expect((light.frame as { scheme: string }).scheme).toBe('light');
  });

  it('measures the page as a visitor who asks for reduced motion sees it, when the canvas shows it so', async () => {
    const r = await measure('', { reduceMotion: true });
    expect(r.answered).toBe(true);
    expect((r.report as { reducedMotion?: boolean }).reducedMotion).toBe(true);
    const plain = await measure('');
    expect((plain.report as { reducedMotion?: boolean }).reducedMotion).toBeUndefined();
  });

  it('reports what an element asked for measures', async () => {
    const r = await measure(`<div ${so('box')} style="width:200px;height:120px">Box</div>`, {
      command: () => ({
        requestId: 'r1',
        ctx: 'page:p',
        rootIds: ['main'],
        animations: true,
        targets: [{ ctx: 'page:p', node: 'box', items: '' }]
      })
    });
    const targets = (r.report as { targets?: Array<{ elements: Array<{ box: { width: number; height: number } }> }> }).targets;
    expect(targets?.[0].elements[0].box).toMatchObject({ width: 200, height: 120 });
  });
});
