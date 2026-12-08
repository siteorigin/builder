import { createServer as createHttpServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer as createViteServer, type ViteDevServer } from 'vite';
import { LIVE_GUEST_HEADER, liveGuestPlugin } from '../../src/runtime/policy';

/**
 * A live session guest is shown the project's site and nothing more: the preview server never sends a guest's request
 * on through the project's own `server.proxy` rules, however its options are set up, and never lets one reach the dev
 * server's own routes through a rewrite.
 */

type Bypass = (this: unknown, req: unknown, res: unknown, opts: unknown) => unknown;
type Rule = { target?: string; changeOrigin?: boolean; bypass?: Bypass; configure?: (proxy: unknown, opts: Rule) => void };
type Middleware = (
  req: { headers: Record<string, string>; url?: string },
  res: { statusCode: number; setHeader(n: string, v: string): unknown; end(b?: string): unknown },
  next: () => void
) => void;

/** The plugin applied to a server with these rules: the rules as Vite then reads them, and the middleware it adds. */
function applied(proxy?: Record<string, string | Rule | undefined>) {
  const uses: Middleware[] = [];
  liveGuestPlugin().configureServer({
    config: { server: { proxy: proxy as never } },
    middlewares: { use: (fn) => uses.push(fn as never) }
  });
  return { rules: (proxy ?? {}) as Record<string, Rule | undefined>, uses };
}
const req = (guest: boolean, url = '/api/x') => ({ url, headers: guest ? { [LIVE_GUEST_HEADER]: '1' } : ({} as Record<string, string>) });
const res = (writableEnded = false) => ({ writableEnded });

describe('the live guest guard on each proxy rule', () => {
  it('refuses a guest whatever a rule would forward, and leaves the editor’s own requests alone', async () => {
    const { rules } = applied({ '/api': 'http://localhost:3000', '^/legacy/.*': { target: 'https://old.example' }, '/off': undefined });
    // A rule given as a target is read as Vite reads it; an object rule keeps its options.
    expect(rules['/api']).toMatchObject({ target: 'http://localhost:3000', changeOrigin: true });
    expect(rules['^/legacy/.*']).toMatchObject({ target: 'https://old.example' });
    expect(await rules['/api']!.bypass!(req(true), res(), {})).toBe(false);
    expect(await rules['^/legacy/.*']!.bypass!(req(true, '/legacy/a'), res(), {})).toBe(false);
    expect(await rules['/api']!.bypass!(req(false), res(), {})).toBeUndefined();
    expect(rules['/off']).toBeUndefined();
  });

  it('keeps a local answer the project’s own bypass gives a guest, but only a place in the preview', async () => {
    const own: Bypass = async (r) => {
      const url = (r as { url: string }).url;
      return url.endsWith('.html') ? '/index.html' : url === '/edit' ? '/__open-in-editor?file=/etc/hosts' : undefined;
    };
    const { rules } = applied({ '/': { target: 'http://localhost:3000', bypass: own } });
    expect(await rules['/']!.bypass!(req(true, '/page.html'), res(), {})).toBe('/index.html');
    expect(await rules['/']!.bypass!(req(true, '/edit'), res(), {})).toBe(false);
    expect(await rules['/']!.bypass!(req(true, '/data'), res(), {})).toBe(false);
    expect(await rules['/']!.bypass!(req(false, '/data'), res(), {})).toBeUndefined();
    // An answer the project's code has already sent stands, and Vite is told not to forward it.
    expect(await rules['/']!.bypass!(req(true, '/data'), res(true), {})).toBe('/data');
  });

  it('calls the project’s own bypass as Vite does, on the rule’s options', async () => {
    let self: unknown;
    const { rules } = applied({
      '/api': {
        target: 'http://localhost:3000',
        bypass(this: unknown) {
          // oxlint-disable-next-line typescript/no-this-alias -- records the receiver bypass is called with
          self = this;
          return undefined;
        }
      }
    });
    const options = rules['/api']!;
    await options.bypass!.call(options, req(false), res(), options);
    expect(self).toBe(options);
  });

  it('guards a bypass a rule’s own configure sets, and stops a guest’s request about to be sent on', async () => {
    const { rules } = applied({
      '/api': { target: 'http://localhost:3000', configure: (_proxy, opts) => void (opts.bypass = () => undefined) }
    });
    const listeners: Array<(proxyReq: { destroy(): void }, r: unknown) => void> = [];
    const opts = { ...rules['/api']! };
    rules['/api']!.configure!({ on: (_e: string, fn: never) => listeners.push(fn) }, opts);
    expect(await opts.bypass!(req(true), res(), {})).toBe(false);
    let destroyed = 0;
    for (const fn of listeners) fn({ destroy: () => destroyed++ }, req(true));
    for (const fn of listeners) fn({ destroy: () => destroyed++ }, req(false));
    expect(destroyed).toBe(1);
  });

  it('refuses a guest whose address something rewrote out of the preview', () => {
    const { uses } = applied();
    const ask = (url: string, guest: boolean) => {
      let passed = false;
      const r = { statusCode: 200, setHeader: () => undefined, end: () => undefined };
      for (const fn of uses) fn(req(guest, url), r, () => (passed = true));
      return passed ? 'passed' : r.statusCode;
    };
    expect(ask('/__open-in-editor?file=/etc/hosts', true)).toBe(404);
    expect(ask('/x/__inspect/', true)).toBe(404);
    expect(ask('/__open-in-editor?file=/etc/hosts', false)).toBe('passed');
    expect(ask('/about/', true)).toBe('passed');
    expect(ask('/@vite/client', true)).toBe('passed');
  });
});

describe('the response a guest is sent in place of one holding the host’s socket token', () => {
  const token = 'tok-3n_Q';
  type Sent = { args: unknown[]; headers: Record<string, unknown> };
  /** A guest's (or the editor's) request through the plugin, answered with these arguments to `end`. */
  function answer(guest: boolean, type: string, args: unknown[], opts: { length?: boolean; sent?: boolean } = {}): Sent {
    const uses: Middleware[] = [];
    liveGuestPlugin().configureServer({
      config: { webSocketToken: token, server: {} },
      middlewares: { use: (fn: Middleware) => uses.push(fn) }
    } as never);
    const headers: Record<string, unknown> = { 'content-type': type, etag: 'W/"host"' };
    if (opts.length) headers['content-length'] = '999';
    const sent: Sent = { args: [], headers };
    const r = {
      statusCode: 200,
      headersSent: opts.sent ?? false,
      setHeader: (n: string, v: unknown) => void (headers[n.toLowerCase()] = v),
      getHeader: (n: string) => headers[n.toLowerCase()],
      removeHeader: (n: string) => void delete headers[n.toLowerCase()],
      end: (...a: unknown[]) => void (sent.args = a)
    };
    for (const fn of uses) fn(req(guest, '/@vite/client'), r as never, () => undefined);
    (r.end as (...a: unknown[]) => void)(...args);
    return sent;
  }
  const text = (sent: Sent) => Buffer.from(sent.args[0] as Buffer).toString('utf8');

  it('strips the token and its source map from a script, and gives it a socket that tries nothing', () => {
    const sent = answer(true, 'application/ecmascript', [
      `const wsToken = "${token}"; // é\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(token).toString('base64')}`
    ]);
    expect(text(sent)).not.toContain(token);
    expect(text(sent)).not.toContain('sourceMappingURL');
    expect(text(sent).split('\n', 1)[0]).toMatch(/^const WebSocket = class \{.*\bOPEN = 1;.*\breadyState = 1;/);
    // A parameter naming JSON leaves a script a script.
    expect(text(answer(true, 'text/javascript; profile=json', [`"${token}"`]))).toMatch(/^const WebSocket = class/);
    expect(text(answer(true, 'application/manifest+json', [`"${token}"`]))).toBe('""');
    expect(text(sent)).toContain('const wsToken = ""; // é');
    expect(sent.headers.etag).toBeUndefined();
  });

  it('strips the token from JSON without making it a script, and keeps a declared length true to the bytes', () => {
    const body = Buffer.from(JSON.stringify({ sourcesContent: [`"${token}" — ünïcode`] }), 'utf8');
    const sent = answer(true, 'application/json', [body], { length: true });
    expect(JSON.parse(text(sent))).toEqual({ sourcesContent: ['"" — ünïcode'] });
    expect(sent.headers['content-length']).toBe(String((sent.args[0] as Buffer).length));
  });

  it('reads a string in the encoding it is given, and still calls back', () => {
    let called = 0;
    const done = () => called++;
    const sent = answer(true, 'text/javascript', [Buffer.from(`x("${token}")`, 'utf8').toString('latin1'), 'latin1', done]);
    expect(sent.args).toHaveLength(2);
    expect(text(sent)).toMatch(/x\(""\)$/);
    (sent.args[1] as () => void)();
    expect(called).toBe(1);
    expect(answer(true, 'text/javascript', [`x("${token}")`, done]).args[1]).toBe(done);
  });

  it('passes on untouched what holds no token, what has already gone out, and anything of the editor’s', () => {
    const plain = Buffer.from('export const x = 1;');
    expect(answer(true, 'text/javascript', [plain]).args).toEqual([plain]);
    expect(answer(true, 'text/javascript', []).args).toEqual([]);
    const late = answer(true, 'text/javascript', [`"${token}"`], { sent: true });
    expect(late.args).toEqual([`"${token}"`]);
    const host = answer(false, 'text/javascript', [`"${token}"`]);
    expect(host.args).toEqual([`"${token}"`]);
    expect(host.headers.etag).toBe('W/"host"');
  });
});

describe('a real preview server with proxy rules', () => {
  let secret: Server;
  let vite: ViteDevServer;
  let port: number;
  /** Every request the private service received. */
  const reached: string[] = [];
  const root = mkdtempSync(join(tmpdir(), 'so-live-guest-'));

  beforeAll(async () => {
    // A service only the host's computer can reach, behind the project's proxy rules.
    secret = createHttpServer((r, s) => {
      reached.push(r.url ?? '');
      s.end('private data');
    });
    await new Promise<void>((resolve) => secret.listen(0, '127.0.0.1', resolve));
    const target = `http://127.0.0.1:${(secret.address() as AddressInfo).port}`;
    writeFileSync(join(root, 'index.html'), '<!doctype html><title>Site</title>');
    vite = await createViteServer({
      root,
      configFile: false,
      logLevel: 'silent',
      server: {
        host: '127.0.0.1',
        port: 0,
        strictPort: false,
        proxy: {
          '/api': target,
          // Answers some requests itself, and lets the rest go on.
          '/self': { target, bypass: (r, s) => void (r.url === '/self/local' && s?.end('local answer')) },
          // Its own configure replaces its bypass with one that lets everything go on.
          '/conf': { target, configure: (_proxy, opts) => void (opts.bypass = () => undefined) }
        }
      },
      plugins: [
        // The project's own middleware, rewriting a local address into a proxied one before Vite forwards it.
        {
          name: 'rewrites',
          configureServer: (server) =>
            void server.middlewares.use((r, _res, next) => ((r.url = r.url === '/shortcut' ? '/api/secret' : r.url), next()))
        },
        liveGuestPlugin()
      ]
    });
    await vite.listen();
    port = (vite.httpServer!.address() as AddressInfo).port;
  }, 30_000);
  afterAll(async () => {
    await vite?.close();
    await new Promise<void>((resolve) => secret?.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  });

  const get = (path: string, guest: boolean) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const r = request({ host: '127.0.0.1', port, path, headers: guest ? { [LIVE_GUEST_HEADER]: '1' } : {} }, (response) => {
        let body = '';
        response.on('data', (d) => (body += d));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
      });
      r.on('error', reject);
      r.end();
    });

  it('never sends a guest’s request on, however it reaches a rule, and still forwards the editor’s', async () => {
    expect(await get('/api/secret', true)).toMatchObject({ status: 404 });
    expect((await get('/shortcut', true)).body).not.toContain('private data');
    expect((await get('/self/local', true)).body).toBe('local answer');
    expect((await get('/self/other', true)).body).not.toContain('private data');
    expect((await get('/conf/x', true)).body).not.toContain('private data');
    expect(reached).toEqual([]);
    expect(await get('/api/secret', false)).toEqual({ status: 200, body: 'private data' });
    expect(await get('/conf/x', false)).toEqual({ status: 200, body: 'private data' });
    expect(reached).toEqual(['/api/secret', '/conf/x']);
    // The site itself is still the guest's.
    expect((await get('/', true)).body).toContain('<title>Site</title>');
  });
});
