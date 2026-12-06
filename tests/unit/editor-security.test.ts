/**
 * #3873: the editor's window refuses a <webview> before it attaches, its session answers permission checks as it
 * answers requests (only the editor's clipboard write and its reach to the preview server), and the built editor carries its content security policy as a header,
 * without the development server's localhost allowances.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { editorCsp, editorCspPlugin, withEditorCsp } from '../../src/shared/editor-csp';
import { blockWebviews, editorPermissionAllowed, hardenEditorSession, withEditorHeaders } from '../../src/main/editor-security';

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

const directive = (csp: string, name: string) => csp.split(';').map((d) => d.trim()).find((d) => d.startsWith(`${name} `)) ?? '';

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
      for (const p of ['media', 'geolocation', 'notifications', 'clipboard-read', 'midi', 'hid', 'serial', 'usb', 'fullscreen', 'storage-access', 'openExternal', 'local-network'])
        expect(check(null, p, '', asker), `${p} for ${asker.requestingUrl}`).toBe(false);
  });

  it("grants the clipboard write to the editor's own page alone", () => {
    expect(editorPermissionAllowed('clipboard-sanitized-write', EDITOR, isEditor)).toBe(true);
    for (const asker of [PREVIEW, PLAYER, STARTING, { requestingUrl: 'app://editor/index.html', isMainFrame: false }, { requestingUrl: 'https://example.com/', isMainFrame: true }, {}])
      expect(editorPermissionAllowed('clipboard-sanitized-write', asker, isEditor), JSON.stringify(asker)).toBe(false);
  });

  it("lets the editor and the preview reach this computer's preview server, and nothing from elsewhere", () => {
    // A check handler that said no here would stop app://editor loading the preview from 127.0.0.1 (Local Network Access).
    for (const p of ['loopback-network', 'local-network-access']) {
      for (const asker of [EDITOR, PREVIEW, STARTING, { requestingUrl: 'about:blank', isMainFrame: false }, { requestingUrl: 'http://localhost:4321/', isMainFrame: false }, { requestingUrl: 'http://[::1]:4321/', isMainFrame: false }])
        expect(editorPermissionAllowed(p, asker, isEditor), `${p} for ${JSON.stringify(asker)}`).toBe(true);
      for (const asker of [PLAYER, { requestingUrl: 'http://192.168.1.4/', isMainFrame: false }, { requestingUrl: 'https://example.com/', isMainFrame: true }, { requestingUrl: 'file:///etc/passwd', isMainFrame: false }])
        expect(editorPermissionAllowed(p, asker, isEditor), `${p} for ${JSON.stringify(asker)}`).toBe(false);
    }
  });

  it('answers a check and a request for the same permission alike', () => {
    const f = fakeSession();
    hardenEditorSession(f.ses as never, isEditor);
    for (const asker of [EDITOR, PREVIEW, PLAYER])
      for (const p of ['clipboard-sanitized-write', 'clipboard-read', 'media', 'pointerLock', 'loopback-network', 'local-network']) {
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
    const main = readFileSync(resolve('src/main/index.ts'), 'utf8');
    expect(main).not.toMatch(/did-attach-webview/);
    expect(main).toMatch(/blockWebviews\(win\.webContents\)/);
    expect(main).toMatch(/hardenEditorSession\(electronSession\.defaultSession, isEditorUrl\)/);
  });
});

describe("the editor's content security policy", () => {
  it('allows the development server only in development', () => {
    expect(directive(editorCsp(false), 'connect-src')).toBe("connect-src 'self'");
    expect(editorCsp(false)).not.toMatch(/localhost/);
    expect(directive(editorCsp(true), 'connect-src')).toBe("connect-src 'self' ws://localhost:* http://localhost:*");
    for (const name of ['default-src', 'script-src', 'style-src', 'img-src', 'media-src', 'frame-src', 'font-src']) expect(directive(editorCsp(true), name)).toBe(directive(editorCsp(false), name));
    expect(directive(editorCsp(false), 'script-src')).toBe("script-src 'self'");
  });

  it("is sent as a header with each page of the built editor, keeping the page's own headers", async () => {
    const res = withEditorHeaders(new Response('<!doctype html><title>x</title>', { status: 200, headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': 'connect-src *' } }), '/out/renderer/index.html');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html');
    expect(res.headers.get('content-security-policy')).toBe(editorCsp(false));
    expect(await res.text()).toBe('<!doctype html><title>x</title>');
  });

  it('leaves every other file exactly as it was fetched', () => {
    const script = new Response('export {}', { headers: { 'Content-Type': 'text/javascript' } });
    expect(withEditorHeaders(script, '/out/renderer/assets/index-a1.js')).toBe(script);
  });

  it("is put first in the page's head, by the build, not written into index.html", () => {
    const page = readFileSync(resolve('src/renderer/index.html'), 'utf8');
    expect(page).not.toMatch(/http-equiv="Content-Security-Policy"/);
    const built = withEditorCsp(page, false);
    const meta = /<meta http-equiv="Content-Security-Policy" content="([^"]*)" \/>/.exec(built);
    expect(meta?.[1]).toBe(editorCsp(false));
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
    expect(readFileSync(resolve('electron.vite.config.ts'), 'utf8')).toMatch(/plugins: \[react\(\), editorCspPlugin\(\)/);
  });
});
