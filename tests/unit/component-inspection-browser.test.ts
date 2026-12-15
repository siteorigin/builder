/**
 * A batch of the AI's component inspection (#4297) in a real browser: each frame's window shows the editor's empty
 * page on its own origin, the component's isolated preview loads in a measuring frame of it from another site, and its
 * bridge's messages reach this process through the DevTools binding the page passes them on through. The batch is
 * main/component-inspection-batch's, as the app runs it; only the windows are tabs of a test browser.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import host from '../../src/renderer/public/measure.html?raw';
import type { CdpPage } from '../../src/main/review-shot';
import { openComponentSurface } from '../../src/main/component-inspection-page';
import { runComponentBatch, type ComponentBatchDeps } from '../../src/main/component-inspection-batch';
import type { ComponentPreviewMeasure, ComponentPreviewStep } from '../../src/shared/component-preview';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());
const EDITOR = 'http://editor.test';
const PREVIEW = 'http://preview.test';
const ROUTE = '/__siteorigin/component/';

let dir = '';
let context: BrowserContext;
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

/** Each prepared preview's page, by key. */
const previews = new Map<string, string>();
let keys = 0;

beforeAll(async () => {
  if (!browserInstalled) return;
  dir = mkdtempSync(join(tmpdir(), 'so-component-check-'));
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
    if (url.origin === PREVIEW && url.pathname.startsWith(ROUTE)) {
      const key = url.pathname.slice(ROUTE.length).replace(/\/$/, '');
      return route.fulfill({ contentType: 'text/html', body: previews.get(key) ?? '' });
    }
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

/** A component's isolated preview: the component on a page of its own, said to be on it, with the bridge. */
const PREVIEW_PAGE = (key: string, body: string) => `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;font:16px/1.5 sans-serif;color:#111;background:#fff}
@media (prefers-color-scheme: dark){body{background:#000;color:#eee}}
</style><script>window.__siteoriginPreview = { key: ${JSON.stringify(key)}, mounted: true };</script></head>
<body><main id="main"><div data-so-ctx="preview:cmp_card" data-so-node="preview">${body}</div></main>
<script type="module" src="/bridge.js"></script></body></html>`;

/** Run `steps` as the app runs a batch, each frame's window a tab of the test browser; gives back the results and the tabs. */
async function batch(body: string, steps: ComponentPreviewStep[], measure?: ComponentPreviewMeasure) {
  const tabs: Array<{ page: Page; closed: boolean }> = [];
  const deps: ComponentBatchDeps = {
    revision: () => 1,
    preview: () => PREVIEW,
    current: () => true,
    prepare: async (spec) => {
      const key = `k${++keys}`;
      previews.set(key, PREVIEW_PAGE(key, body));
      return { ok: true, key, path: `${ROUTE}${key}/`, definitionId: spec.definitionId ?? 'cmp_card' };
    },
    release: (key) => void previews.delete(key),
    surface: async (opts, signal) => {
      const p = await context.newPage();
      await p.setViewportSize({ width: opts.width, height: 900 });
      const tab = { page: p, closed: false };
      tabs.push(tab);
      const probe = await context.newCDPSession(p);
      const { targetInfo } = (await probe.send('Target.getTargetInfo')) as { targetInfo: { targetId: string } };
      await probe.detach();
      const { sessionId: own } = (await raw('Target.attachToTarget', { targetId: targetInfo.targetId, flatten: true })) as {
        sessionId: string;
      };
      const cdp: CdpPage = {
        send: (method, params, sessionId) => raw(method, params ?? {}, sessionId ?? own),
        listen: (l) => {
          const f = (method: string, params: Record<string, unknown>, sessionId?: string) =>
            sessionId === own ? l(method, params) : sessionId ? l(method, params, sessionId) : undefined;
          events.add(f);
          return () => void events.delete(f);
        }
      };
      // The window goes once the batch is done with it.
      signal.addEventListener(
        'abort',
        () => {
          tab.closed = true;
          void raw('Target.detachFromTarget', { sessionId: own })
            .catch(() => undefined)
            .finally(() => void p.close());
        },
        { once: true }
      );
      return openComponentSurface(
        cdp,
        { host: `${EDITOR}/measure.html`, width: opts.first, scheme: opts.scheme, sessionId: opts.sessionId },
        signal
      );
    }
  };
  const results = await runComponentBatch({ steps, ...(measure ? { measure } : {}) }, deps, new AbortController().signal);
  return { results, tabs };
}

describe.skipIf(!browserInstalled)('a component inspection in hidden windows', () => {
  it('shows the component in a measuring frame of the editor’s empty page and measures it at each width in place', async () => {
    const { results, tabs } = await batch(
      '<div style="padding:16px"><h2>A card</h2><p>Some words in it.</p></div>',
      [
        { spec: { definitionId: 'cmp_card' }, width: 390 },
        { spec: { definitionId: 'cmp_card' }, width: 1280 }
      ],
      { readability: true, gaps: true }
    );
    expect(results.map((r) => [r.state, r.error, r.width, r.definitionId])).toEqual([
      ['ready', undefined, 390, 'cmp_card'],
      ['ready', undefined, 1280, 'cmp_card']
    ]);
    const reports = results.map((r) => r.report as { viewportWidth?: number; issues?: unknown[]; preview?: { mounted?: boolean } });
    expect(reports.map((r) => r.viewportWidth)).toEqual([390, 1280]);
    expect(reports.every((r) => r.preview?.mounted && Array.isArray(r.issues))).toBe(true);
    expect(results[0].bounds?.width).toBe(390);
    expect(results[1].bounds?.width).toBe(1280);
    expect(results[0].text).toContain('A card');
    // One window, as wide as the widest step, closed once the batch was answered.
    expect(tabs).toHaveLength(1);
    expect(tabs[0].closed).toBe(true);
  });

  it('measures responsive grid tracks while ignoring flex, hidden grids and collapsed auto-fit columns', async () => {
    const body = `<style>
    .cards { display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); }
    .fields { display:grid; }
    @media(min-width:768px) { .fields { grid-template-columns:repeat(4,1fr); } }
    </style>
    <div data-so-ctx="preview:cmp_card|preview" data-so-node="cards" class="cards">
      <div data-so-ctx="preview:cmp_card|preview" data-so-node="fields" class="fields"><span>A</span><span>B</span><span>C</span><span>D</span></div>
      <div data-so-ctx="preview:cmp_card|preview" data-so-node="fields" class="fields"><span>E</span><span>F</span></div>
    </div>
    <div data-so-ctx="preview:cmp_card|preview" data-so-node="stack" class="fields" style="display:flex"><span>G</span></div>
    <div data-so-ctx="preview:cmp_card|preview" data-so-node="hidden" class="fields" style="visibility:hidden"><span>H</span></div>`;
    const { results } = await batch(
      body,
      [390, 1280].map((width) => ({ spec: { definitionId: 'cmp_card' }, width })),
      {
        readability: true,
        gaps: true
      }
    );
    const ctx = 'preview:cmp_card|preview';
    expect(results.map((r) => (r.report as { gridColumns?: unknown }).gridColumns)).toEqual([
      [
        { ctx, node: 'cards', columns: 1 },
        { ctx, node: 'fields', columns: 1 }
      ],
      [
        { ctx, node: 'cards', columns: 2 },
        { ctx, node: 'fields', columns: 4 }
      ]
    ]);
  });

  it('shows the component in the palette asked for, and says so', async () => {
    const dark = await batch('<p>Words.</p>', [{ spec: { definitionId: 'cmp_card' }, width: 390 }], { scheme: 'dark' });
    expect(dark.results[0]).toMatchObject({ state: 'ready', report: { scheme: 'dark' } });
    const light = await batch('<p>Words.</p>', [{ spec: { definitionId: 'cmp_card' }, width: 390 }], { scheme: 'light' });
    expect(light.results[0]).toMatchObject({ state: 'ready', report: { scheme: 'light' } });
  });

  it('loads the next case’s newly prepared preview in the same frame', async () => {
    const { results, tabs } = await batch('<p>Words.</p>', [
      { spec: { definitionId: 'cmp_card' }, width: 390 },
      { spec: { definitionId: 'cmp_card', props: { title: 'Another' } }, width: 390 }
    ]);
    expect(results.map((r) => r.state)).toEqual(['ready', 'ready']);
    expect(tabs).toHaveLength(1);
  });
});
