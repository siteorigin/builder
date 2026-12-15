/**
 * #3873: the editor's window refuses a <webview> before it attaches, its session answers permission checks as it
 * answers requests (only the editor page's clipboard write and its reach to the preview server), and the built editor carries its content security policy as a header,
 * without the development server's localhost allowances.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { editorCsp, editorCspPlugin, withEditorCsp } from '../../src/shared/editor-csp';
import {
  blockWebviews,
  editorPermissionAllowed,
  hardenEditorSession,
  withEditorHeaders,
  type PermissionAsker
} from '../../src/main/editor-security';
import { mainSource } from './helpers/main-source';

type Handler = (...args: never[]) => unknown;

function fakeSession() {
  const on: Record<string, Handler> = {};
  let request: Handler | undefined;
  let check: Handler | undefined;
  const ses = {
    setPermissionRequestHandler: (h: Handler | null) => void (request = h ?? undefined),
    setPermissionCheckHandler: (h: Handler | null) => void (check = h ?? undefined),
    on: (event: string, h: Handler) => void (on[event] = h)
  };
  return { ses, on, request: () => request, check: () => check };
}

const directive = (csp: string, name: string) =>
  csp
    .split(';')
    .map((d) => d.trim())
    .find((d) => d.startsWith(`${name} `)) ?? '';

const isEditor = (url: string) => url.startsWith('app://editor/');
const EDITOR = { requestingUrl: 'app://editor/index.html', isMainFrame: true };
const PREVIEW = { requestingUrl: 'http://127.0.0.1:5173/about', isMainFrame: false };
const PLAYER = { requestingUrl: 'https://www.youtube-nocookie.com/embed/abc', isMainFrame: false };
const STARTING = { requestingUrl: '', isMainFrame: false };

type Check = (wc: unknown, permission: string, origin: string, details: unknown) => boolean;
type Request = (wc: unknown, permission: string, done: (granted: boolean) => void, details: unknown) => void;

describe("the editor's session", () => {
  it('answers permission checks, not only requests, and refuses everything the editor does not need', () => {
    const f = fakeSession();
    hardenEditorSession(f.ses as never, isEditor);
    const check = f.check() as Check;
    expect(check, 'a permission check handler is registered').toBeTypeOf('function');
    for (const asker of [EDITOR, PREVIEW, PLAYER, STARTING])
      for (const p of [
        'media',
        'geolocation',
        'notifications',
        'clipboard-read',
        'midi',
        'hid',
        'serial',
        'usb',
        'fullscreen',
        'storage-access',
        'openExternal',
        'local-network'
      ])
        expect(check(null, p, '', asker), `${p} for ${asker.requestingUrl}`).toBe(false);
  });

  it("grants the clipboard write to the editor's own page alone", () => {
    expect(editorPermissionAllowed('clipboard-sanitized-write', EDITOR, isEditor)).toBe(true);
    for (const asker of [
      PREVIEW,
      PLAYER,
      STARTING,
      { requestingUrl: 'app://editor/index.html', isMainFrame: false },
      { requestingUrl: 'https://example.com/', isMainFrame: true },
      {}
    ])
      expect(editorPermissionAllowed('clipboard-sanitized-write', asker, isEditor), JSON.stringify(asker)).toBe(false);
  });

  it("lets the editor's own page alone reach this computer's preview server", () => {
    // A check handler that said no here would stop app://editor loading the preview from 127.0.0.1 (Local Network Access).
    expect(editorPermissionAllowed('loopback-network', EDITOR, isEditor)).toBe(true);
    // Not a player in the preview, a frame or a worker naming no page (a public site's service worker), or a page that
    // is not the editor's, and never the local network beyond this computer, under either name.
    for (const asker of [
      PREVIEW,
      PLAYER,
      STARTING,
      { requestingUrl: 'about:blank', isMainFrame: false },
      {},
      { isMainFrame: true },
      { requestingUrl: 'app://editor/index.html' },
      { requestingUrl: 'app://editor/index.html', isMainFrame: false },
      { requestingUrl: 'https://example.com/', isMainFrame: true },
      { requestingUrl: 'http://127.0.0.1:5173/', isMainFrame: true }
    ])
      expect(editorPermissionAllowed('loopback-network', asker, isEditor), JSON.stringify(asker)).toBe(false);
    for (const p of ['local-network', 'local-network-access']) expect(editorPermissionAllowed(p, EDITOR, isEditor), p).toBe(false);
  });

  it("grants the microphone alone to the editor's own page, only while a dictation holds it (#4535)", () => {
    let dictating = true;
    const now = () => dictating;
    const audio = { ...EDITOR, mediaTypes: ['audio'] };
    const audioCheck = { ...EDITOR, mediaType: 'audio' };
    expect(editorPermissionAllowed('media', audio, isEditor, now)).toBe(true);
    expect(editorPermissionAllowed('media', audioCheck, isEditor, now)).toBe(true);
    // Never the camera, with the microphone or alone, nor media that names nothing; never a frame or another page.
    for (const asker of [
      { ...EDITOR, mediaTypes: ['audio', 'video'] },
      { ...EDITOR, mediaTypes: ['video'] },
      { ...EDITOR, mediaTypes: [] },
      { ...EDITOR, mediaType: 'video' },
      { ...EDITOR, mediaType: 'unknown' },
      EDITOR,
      { ...PREVIEW, mediaTypes: ['audio'] },
      { ...PLAYER, mediaType: 'audio' },
      { ...STARTING, mediaTypes: ['audio'] },
      { requestingUrl: 'app://editor/index.html', isMainFrame: false, mediaTypes: ['audio'] }
    ])
      expect(editorPermissionAllowed('media', asker, isEditor, now), JSON.stringify(asker)).toBe(false);
    // Once the dictation has stopped, a capture that starts late is refused, and a session with no dictation never grants it.
    dictating = false;
    expect(editorPermissionAllowed('media', audio, isEditor, now)).toBe(false);
    expect(editorPermissionAllowed('media', audio, isEditor)).toBe(false);
    const f = fakeSession();
    hardenEditorSession(f.ses as never, isEditor, now);
    dictating = true;
    let granted: boolean | undefined;
    (f.request() as Request)(null, 'media', (g) => (granted = g), audio);
    expect(granted).toBe(true);
    expect((f.check() as Check)(null, 'media', '', audioCheck)).toBe(true);
    dictating = false;
    (f.request() as Request)(null, 'media', (g) => (granted = g), audio);
    expect(granted).toBe(false);
    expect((f.check() as Check)(null, 'media', '', audioCheck)).toBe(false);
    // Both handlers, while dictating: never a page that is not the editor's, even its main frame, nor one naming none.
    dictating = true;
    for (const asker of [
      { requestingUrl: 'https://example.com/', isMainFrame: true, mediaTypes: ['audio'] },
      { requestingUrl: 'http://127.0.0.1:5173/', isMainFrame: true, mediaType: 'audio' },
      { isMainFrame: true, mediaTypes: ['audio'] }
    ]) {
      (f.request() as Request)(null, 'media', (g) => (granted = g), asker);
      expect(granted, JSON.stringify(asker)).toBe(false);
      expect((f.check() as Check)(null, 'media', '', asker), JSON.stringify(asker)).toBe(false);
    }
  });

  it('answers a check and a request for the same permission alike', () => {
    const f = fakeSession();
    hardenEditorSession(f.ses as never, isEditor);
    for (const asker of [EDITOR, PREVIEW, PLAYER, STARTING, {} as PermissionAsker])
      for (const p of [
        'clipboard-sanitized-write',
        'clipboard-read',
        'media',
        'pointerLock',
        'loopback-network',
        'local-network',
        'local-network-access'
      ]) {
        let granted: boolean | undefined;
        (f.request() as Request)(null, p, (g) => (granted = g), asker);
        expect((f.check() as Check)(null, p, '', asker), `${p} for ${asker.requestingUrl}`).toBe(granted);
        expect(editorPermissionAllowed(p, asker, isEditor)).toBe(granted);
      }
  });

  it('cancels every download', () => {
    const f = fakeSession();
    hardenEditorSession(f.ses as never, isEditor);
    const e = { preventDefault: vi.fn() };
    (f.on['will-download'] as (e: unknown) => void)(e);
    expect(e.preventDefault).toHaveBeenCalledOnce();
  });
});

describe("the editor's window", () => {
  it('refuses a <webview> on will-attach-webview, before it attaches', () => {
    const on: Record<string, Handler> = {};
    blockWebviews({ on: (event: string, h: Handler) => void (on[event] = h) } as never);
    expect(Object.keys(on)).toEqual(['will-attach-webview']);
    const e = { preventDefault: vi.fn() };
    (on['will-attach-webview'] as (e: unknown) => void)(e);
    expect(e.preventDefault).toHaveBeenCalledOnce();
  });

  it('no longer relies on did-attach-webview, which cannot be cancelled', () => {
    const main = mainSource();
    expect(main).not.toMatch(/did-attach-webview/);
    // The window's own contents are handed to the guard that refuses one.
    expect(main).toMatch(
      /function restrictNavigation\(editorContents: WebContents\) \{[^]*?\n {2}blockWebviews\(editorContents\);[^]*?\n\}\n/
    );
    expect(main).toMatch(/const self = new BrowserWindow\(\{[^]*?\n {2}restrictNavigation\(self\.webContents\);/);
    // With the microphone granted only while a dictation holds it (#4535).
    const index = readFileSync(resolve('src/main/index.ts'), 'utf8');
    // Before the first window loads anything, and beside the requests it may make.
    const ready = index.slice(index.indexOf('.whenReady()'), index.indexOf('    await createWindow();'));
    expect(ready).toMatch(/\n {4}registerIpc\(\);\n/);
    expect(ready).toMatch(
      /hardenEditorSession\(electronSession\.defaultSession, isEditorUrl, \(\) => dictationService\?\.capturing\(\) \?\? false\)/
    );
  });
});

describe("the editor's content security policy", () => {
  it('is exactly the policy the editor needs', () => {
    expect(editorCsp(false).split('; ')).toEqual([
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: http://127.0.0.1:* https://cdn.shopify.com https://cdn.sanity.io",
      'media-src http://127.0.0.1:*',
      'frame-src http://127.0.0.1:*',
      "connect-src 'self'",
      "font-src 'self' data:"
    ]);
  });

  it('allows the development server only in development', () => {
    expect(directive(editorCsp(false), 'connect-src')).toBe("connect-src 'self'");
    expect(editorCsp(false)).not.toMatch(/localhost/);
    expect(directive(editorCsp(true), 'connect-src')).toBe("connect-src 'self' ws://localhost:* http://localhost:*");
    for (const name of ['default-src', 'script-src', 'style-src', 'img-src', 'media-src', 'frame-src', 'font-src'])
      expect(directive(editorCsp(true), name)).toBe(directive(editorCsp(false), name));
    expect(directive(editorCsp(false), 'script-src')).toBe("script-src 'self'");
  });

  it("is sent as a header with each page of the built editor, keeping the page's own headers", async () => {
    const res = withEditorHeaders(
      new Response('<!doctype html><title>x</title>', {
        status: 203,
        statusText: 'Kept',
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Kept': 'yes', 'Content-Security-Policy': 'connect-src *' }
      }),
      '/out/renderer/index.html'
    );
    expect(res).toMatchObject({ status: 203, statusText: 'Kept' });
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('x-kept')).toBe('yes');
    expect(res.headers.get('content-security-policy')).toBe(editorCsp(false));
    expect(await res.text()).toBe('<!doctype html><title>x</title>');
    for (const path of ['/out/renderer/other.HTML', '/out/renderer/old.htm'])
      expect(withEditorHeaders(new Response('<p>'), path).headers.get('content-security-policy'), path).toBe(editorCsp(false));
  });

  it("is sent as a header with each of the built editor's worker scripts, which run under their own (#4277)", async () => {
    for (const path of ['/out/renderer/assets/workers/project-state.worker-a1B2.js', 'C:\\app\\out\\renderer\\assets\\workers\\x-1.js']) {
      const res = withEditorHeaders(new Response('export {}', { status: 200, headers: { 'Content-Type': 'text/javascript' } }), path);
      expect(res.headers.get('content-security-policy'), path).toBe(editorCsp(false));
      expect(res.headers.get('content-type'), path).toBe('text/javascript');
      expect(await res.text()).toBe('export {}');
    }
  });

  it('leaves every other file exactly as it was fetched', () => {
    const script = new Response('export {}', { headers: { 'Content-Type': 'text/javascript' } });
    for (const path of [
      '/out/renderer/assets/index-a1.js',
      '/out/renderer/assets/page.html.js',
      // Only the workers' own scripts: not their source maps, nor anything else that happens to be named for them.
      '/out/renderer/assets/workers/project-state.worker-a1.js.map',
      '/out/renderer/assets/workers/nested/x.js',
      '/out/renderer/assets/my-workers/x.js'
    ])
      expect(withEditorHeaders(script, path), path).toBe(script);
  });

  it("has the development server send the development policy with each worker's script, and nothing else", () => {
    let middleware: ((req: { url?: string }, res: { setHeader(n: string, v: string): void }, next: () => void) => void) | undefined;
    editorCspPlugin().configureServer({ middlewares: { use: (fn) => void (middleware = fn) } });
    const sent = (url: string) => {
      const headers: Record<string, string> = {};
      let next = false;
      middleware!({ url }, { setHeader: (n, v) => void (headers[n] = v) }, () => void (next = true));
      expect(next, url).toBe(true);
      return headers['Content-Security-Policy'];
    };
    expect(sent('/src/lib/project-worker/project-state.worker.ts?worker_file&type=module')).toBe(editorCsp(true));
    expect(sent('/src/lib/x.ts?import&worker_file&type=classic')).toBe(editorCsp(true));
    for (const url of [
      '/src/main.tsx',
      '/src/lib/project-worker/project-state.worker.ts',
      '/src/x.ts?worker_files',
      '/@vite/env',
      // Marked as Vite never marks a worker's script.
      '/index.html?worker_file',
      '/src/x.ts?type=module&worker_file'
    ])
      expect(sent(url), url).toBeUndefined();
  });

  it("is put first in the page's head, by the build, not written into index.html", () => {
    const page = readFileSync(resolve('src/renderer/index.html'), 'utf8');
    expect(page).not.toMatch(/http-equiv="Content-Security-Policy"/);
    const built = withEditorCsp(page, false);
    const metas = [...built.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]*)" \/>/g)].map((m) => m[1]);
    expect(metas).toEqual([editorCsp(false)]);
    expect(built.indexOf('http-equiv="Content-Security-Policy"')).toBeLessThan(built.indexOf('<style>'));
    expect(built.indexOf('http-equiv="Content-Security-Policy"')).toBeLessThan(built.indexOf('<script'));
    expect(withEditorCsp(page, true)).toContain(editorCsp(true));
    expect(() => withEditorCsp('<html><body></body></html>', false)).toThrow(/no <head>/);
  });

  it("gives a build the built editor's policy and the development server its own", () => {
    const page = readFileSync(resolve('src/renderer/index.html'), 'utf8');
    const { handler } = editorCspPlugin().transformIndexHtml;
    expect(handler(page, {})).toContain(`content="${editorCsp(false)}"`);
    expect(handler(page, {})).not.toMatch(/localhost/);
    expect(handler(page, { server: {} })).toContain(`content="${editorCsp(true)}"`);
    expect(readFileSync(resolve('electron.vite.config.ts'), 'utf8')).toMatch(/^\s*plugins: \[react\(\), editorCspPlugin\(\)/m);
  });

  it("in development, comes after React's hot-reload preamble, so the policy never blocks it", async () => {
    // Vite's own pipeline, with the editor's plugins in their order: the preamble is an inline script, which
    // script-src 'self' would refuse were the policy ahead of it.
    const server = await createServer({
      configFile: false,
      root: resolve('src/renderer'),
      logLevel: 'silent',
      appType: 'custom',
      server: { middlewareMode: true, ws: false },
      plugins: [react(), editorCspPlugin()]
    });
    try {
      const html = await server.transformIndexHtml('/index.html', readFileSync(resolve('src/renderer/index.html'), 'utf8'));
      const metas = [...html.matchAll(/http-equiv="Content-Security-Policy" content="([^"]*)"/g)].map((m) => m[1]);
      expect(metas).toEqual([editorCsp(true)]);
      const preamble = html.search(/<script type="module">[^<]*react-refresh/);
      expect(preamble, 'the preamble is in the page').toBeGreaterThanOrEqual(0);
      expect(preamble).toBeLessThan(html.indexOf('http-equiv="Content-Security-Policy"'));
    } finally {
      await server.close();
    }
  });
});
