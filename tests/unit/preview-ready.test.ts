import { describe, expect, it, vi } from 'vitest';
import { PREVIEW_CLIENT_DIRECTORY, previewClientAlias, waitForEndpointRoute, waitForPreviewPage } from '../../src/runtime/preview-ready';

describe('generated preview client URLs', () => {
  it.each(['Workshop 50% café', 'Workshop 50%20 café'])('preserves the literal folder name in %s', (folder) => {
    const alias = previewClientAlias(`/projects/${folder}`)!;
    const browserPath = (file: string) => {
      const url = new URL(`/@fs/projects/${folder}${PREVIEW_CLIENT_DIRECTORY}${file}`, 'http://localhost');
      return url.pathname + url.search;
    };
    expect(alias(browserPath('app.js'))).toBe(`${PREVIEW_CLIENT_DIRECTORY}app.js`);
    expect(alias(browserPath('nodes/2.js?import&t=123'))).toBe(`${PREVIEW_CLIENT_DIRECTORY}nodes/2.js?import&t=123`);
    expect(alias(browserPath('matchers.js'))).toBe(browserPath('matchers.js'));
    expect(alias(`/@fs/elsewhere${PREVIEW_CLIENT_DIRECTORY}app.js`)).toBe(`/@fs/elsewhere${PREVIEW_CLIENT_DIRECTORY}app.js`);
  });

  it('needs no alias for ordinary and Unicode folder names', () => {
    expect(previewClientAlias('/projects/café 講座')).toBeNull();
  });
});

describe('preview page readiness', () => {
  it('waits until the browser manifest has a loader for every server-rendered node', async () => {
    const page = '<script>const app = await import("../@fs/site/.svelte-kit/generated/dev/client/app.js"); hydrate({ node_ids: [0, 6] });</script>';
    const oldApp = 'export const nodes = [() => import("./nodes/0.js"), () => import("./nodes/1.js")];';
    const newApp = 'export const nodes = [() => import("./nodes/0.js?t=123"), () => import("./nodes/6.js?t=456")];';
    const request = vi.fn().mockImplementation((url: URL) =>
      Promise.resolve(new Response(url.pathname.endsWith('/app.js') ? (url.search ? newApp : request.mock.calls.filter(([u]) => (u as URL).pathname.endsWith('/app.js')).length === 1 ? oldApp : newApp) : page))
    );
    await waitForPreviewPage('http://127.0.0.1:12345', '/about/', request);
    expect(request).toHaveBeenCalledTimes(4);
    expect(request.mock.calls[1][0].pathname).toBe('/@fs/site/.svelte-kit/generated/dev/client/app.js');
    expect(request.mock.calls[1][0].search).toBe('');
  });

  it('waits through a temporary server error before exposing the preview', async () => {
    const request = vi.fn().mockResolvedValueOnce(new Response('Internal Server Error', { status: 500 })).mockResolvedValueOnce(new Response('<h1>Home</h1>', { status: 200 }));
    await waitForPreviewPage('http://127.0.0.1:12345', '/home/', request);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0][0].href).toBe('http://127.0.0.1:12345/home/');
  });

  it('reports a page that never becomes available', async () => {
    const request = vi.fn().mockResolvedValue(new Response('Internal Server Error', { status: 500 }));
    await expect(waitForPreviewPage('http://127.0.0.1:12345', '/', request, 0)).rejects.toThrow('The preview could not serve /: HTTP 500');
  });

  it('waits past a preview error document served with HTTP 200', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(new Response('<title>Error 500</title><h1>Internal Error</h1>', { status: 200 }))
      .mockResolvedValueOnce(new Response('<title>Opening hours</title><h1>Opening hours</h1>', { status: 200 }));
    await waitForPreviewPage('http://127.0.0.1:12345', '/blog/opening-times/', request);
    expect(request).toHaveBeenCalledTimes(2);
  });
});

describe('a page whose code component threw while it rendered (#1526)', () => {
  it('is served: the page is there, with the component’s note in its place', async () => {
    const page = '<title>Home</title><section>Hero</section><div data-so-render-error="Cannot read properties of undefined (reading \'nested\')" data-so-error-file="src/lib/Broken.svelte" data-so-editor-only>Broken</div>';
    const request = vi.fn().mockResolvedValue(new Response(page, { status: 500 }));
    await waitForPreviewPage('http://127.0.0.1:12345', '/', request, 0);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('is not the site’s error page, nor any other server error', async () => {
    const errorPage = vi.fn().mockResolvedValue(new Response('<title>Error 500</title><div data-so-render-error="x">x</div>', { status: 500 }));
    await expect(waitForPreviewPage('http://127.0.0.1:12345', '/', errorPage, 0)).rejects.toThrow('Preview error page');
    // The not-found page, its shared header's component having thrown: an address the preview does not have yet.
    const notFound = vi.fn().mockResolvedValue(new Response('<title>Page not found</title><div data-so-render-error="x">x</div><section class="so-not-found">', { status: 500 }));
    await expect(waitForPreviewPage('http://127.0.0.1:12345', '/', notFound, 0)).rejects.toThrow('HTTP 500');
    for (const status of [404, 503]) {
      const other = vi.fn().mockResolvedValue(new Response('<title>Home</title><div data-so-render-error="x">x</div>', { status }));
      await expect(waitForPreviewPage('http://127.0.0.1:12345', '/', other, 0)).rejects.toThrow(`HTTP ${status}`);
    }
    const mentioned = vi.fn().mockResolvedValue(new Response('<title>Home</title><p>data-so-render-error=</p>', { status: 500 }));
    await expect(waitForPreviewPage('http://127.0.0.1:12345', '/', mentioned, 0)).rejects.toThrow('HTTP 500');
  });
});

describe('a new API endpoint in the preview’s route list (#2234)', () => {
  const answer = (status: number, allow?: string) => new Response(null, { status, headers: allow ? { allow } : {} });
  /** Answers an address no route has with `missing`, and the route with `answers` in turn. */
  const preview = (answers: Response[], missing = 404) =>
    vi.fn(async (url: URL) => (String(url).includes('/so-route-check-') ? answer(missing) : answers.shift()!)) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
  const routeCalls = (request: ReturnType<typeof vi.fn>) => request.mock.calls.filter(([url]) => !String(url).includes('/so-route-check-'));

  it('waits for SvelteKit’s 405 naming the endpoint’s methods, past not found, a page’s answer or another route’s methods', async () => {
    const request = preview([answer(404), answer(204), answer(405, 'GET, HEAD'), answer(405, 'HEAD, POST'), answer(405, 'GET, HEAD, POST')]);
    expect(await waitForEndpointRoute('http://127.0.0.1:12345', '/api/search', ['GET', 'POST'], { request })).toBe(true);
    expect(routeCalls(request)).toHaveLength(5);
    expect(routeCalls(request)[0]).toEqual([new URL('http://127.0.0.1:12345/api/search'), expect.objectContaining({ method: 'OPTIONS', redirect: 'manual' })]);
  });

  it('takes any answer but not found from an endpoint that answers OPTIONS itself, or has a fallback', async () => {
    for (const own of ['OPTIONS', 'fallback']) {
      const request = preview([answer(404), answer(200)]);
      expect(await waitForEndpointRoute('http://127.0.0.1:12345', '/api/cors', ['GET', own], { request })).toBe(true);
      expect(routeCalls(request)).toHaveLength(2);
    }
  });

  it('waits a moment instead where a hook answers OPTIONS everywhere, so the answer tells no route apart', async () => {
    const request = preview([], 204);
    const started = Date.now();
    expect(await waitForEndpointRoute('http://127.0.0.1:12345', '/api/search', ['GET'], { request, settleMs: 50 })).toBe(false);
    expect(Date.now() - started).toBeGreaterThanOrEqual(45);
    expect(routeCalls(request)).toHaveLength(0);
  });

  it('gives up when the time is up, or as soon as it is told to stop', async () => {
    const request = preview([answer(404), answer(404), answer(404)]);
    expect(await waitForEndpointRoute('http://127.0.0.1:12345', '/api/search', ['GET'], { request, timeoutMs: 0 })).toBe(false);
    expect(routeCalls(request)).toHaveLength(1);
    let rounds = 0;
    expect(await waitForEndpointRoute('http://127.0.0.1:12345', '/api/search', ['GET'], { request, live: () => rounds++ < 1 })).toBe(false);
    expect(routeCalls(request)).toHaveLength(2);
  });
});
