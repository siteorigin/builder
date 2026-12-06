/**
 * #3873: the editor's window refuses a <webview> before it attaches, its session answers permission checks as it
 * answers requests (only the clipboard write), and the built editor carries its content security policy as a header,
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

describe("the editor's session", () => {
  it('answers permission checks, not only requests, and refuses all but the clipboard write', () => {
    const f = fakeSession();
    hardenEditorSession(f.ses as never);
    const check = f.check() as (wc: unknown, permission: string, origin: string, details: unknown) => boolean;
    expect(check, 'a permission check handler is registered').toBeTypeOf('function');
    for (const p of ['media', 'geolocation', 'notifications', 'clipboard-read', 'midi', 'hid', 'serial', 'usb', 'fullscreen', 'storage-access', 'openExternal'])
      expect(check(null, p, 'http://127.0.0.1:5173', {}), p).toBe(false);
    expect(check(null, 'clipboard-sanitized-write', 'app://editor', {})).toBe(true);

    const request = f.request() as (wc: unknown, permission: string, done: (granted: boolean) => void) => void;
    const answers: Array<[string, boolean]> = [];
    for (const p of ['media', 'notifications', 'clipboard-read', 'clipboard-sanitized-write']) request(null, p, (granted) => answers.push([p, granted]));
    expect(answers).toEqual([['media', false], ['notifications', false], ['clipboard-read', false], ['clipboard-sanitized-write', true]]);
  });

  it('answers a check and a request for the same permission alike', () => {
    for (const p of ['clipboard-sanitized-write', 'clipboard-read', 'media', 'pointerLock']) {
      const f = fakeSession();
      hardenEditorSession(f.ses as never);
      let granted: boolean | undefined;
      (f.request() as (wc: unknown, permission: string, done: (g: boolean) => void) => void)(null, p, (g) => (granted = g));
      expect((f.check() as (wc: unknown, permission: string) => boolean)(null, p), p).toBe(granted);
      expect(editorPermissionAllowed(p)).toBe(granted);
    }
  });

  it('cancels every download', () => {
    const f = fakeSession();
    hardenEditorSession(f.ses as never);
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
    expect(main).toMatch(/hardenEditorSession\(electronSession\.defaultSession\)/);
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

  it("is sent as a header with every file of the built editor, keeping the file's own headers", async () => {
    const res = withEditorHeaders(new Response('<!doctype html><title>x</title>', { status: 200, headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': "connect-src *" } }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html');
    expect(res.headers.get('content-security-policy')).toBe(editorCsp(false));
    expect(await res.text()).toBe('<!doctype html><title>x</title>');
  });

  it('keeps a missing file missing', () => {
    expect(withEditorHeaders(new Response('', { status: 404, statusText: 'Not Found' }))).toMatchObject({ status: 404, statusText: 'Not Found' });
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
