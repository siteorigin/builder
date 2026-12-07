import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  homeClientModules,
  PREVIEW_CLIENT_DIRECTORY,
  previewClientAlias,
  waitForEndpointRoute,
  waitForPreviewPage,
  WARM_SERVER_MODULES,
  warmRouteModules
} from '../../src/runtime/preview-ready';
import { PREVIEW_FIRST_PAGE, PREVIEW_STEP_LIMIT_MS } from '../../src/shared/preview-start';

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
    const page =
      '<script>const app = await import("../@fs/site/.svelte-kit/generated/dev/client/app.js"); hydrate({ node_ids: [0, 6] });</script>';
    const oldApp = 'export const nodes = [() => import("./nodes/0.js"), () => import("./nodes/1.js")];';
    const newApp = 'export const nodes = [() => import("./nodes/0.js?t=123"), () => import("./nodes/6.js?t=456")];';
    const request = vi
      .fn()
      .mockImplementation((url: URL) =>
        Promise.resolve(
          new Response(
            url.pathname.endsWith('/app.js')
              ? url.search
                ? newApp
                : request.mock.calls.filter(([u]) => (u as URL).pathname.endsWith('/app.js')).length === 1
                  ? oldApp
                  : newApp
              : page
          )
        )
      );
    await waitForPreviewPage('http://127.0.0.1:12345', '/about/', request);
    expect(request).toHaveBeenCalledTimes(4);
    expect(request.mock.calls[1][0].pathname).toBe('/@fs/site/.svelte-kit/generated/dev/client/app.js');
    expect(request.mock.calls[1][0].search).toBe('');
  });

  it('renders the page once and asks only the browser manifest again while its loaders catch up (#4402)', async () => {
    const page =
      '<script>const app = await import("../@fs/site/.svelte-kit/generated/dev/client/app.js"); hydrate({ node_ids: [0, 6] });</script>';
    const oldApp = 'export const nodes = [() => import("./nodes/0.js"), () => import("./nodes/1.js")];';
    const newApp = 'export const nodes = [() => import("./nodes/0.js"), () => import("./nodes/6.js")];';
    let manifests = 0;
    const request = vi.fn(async (url: URL) => {
      if (!url.pathname.endsWith('/app.js')) return new Response(page);
      return new Response(++manifests < 4 ? oldApp : newApp);
    });
    await waitForPreviewPage('http://127.0.0.1:12345', '/about/', request as unknown as typeof fetch);
    const pages = request.mock.calls.filter(([u]) => !u.pathname.endsWith('/app.js'));
    expect(pages).toHaveLength(1);
    expect(manifests).toBe(4);
  });

  it('waits through a temporary server error before exposing the preview', async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(new Response('Internal Server Error', { status: 500 }))
      .mockResolvedValueOnce(new Response('<h1>Home</h1>', { status: 200 }));
    await waitForPreviewPage('http://127.0.0.1:12345', '/home/', request);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0][0].href).toBe('http://127.0.0.1:12345/home/');
  });

  it('reports a page that never becomes available', async () => {
    const request = vi.fn().mockResolvedValue(new Response('Internal Server Error', { status: 500 }));
    await expect(waitForPreviewPage('http://127.0.0.1:12345', '/', request, 0)).rejects.toThrow('The preview could not serve /: HTTP 500');
  });

  it('waits past a preview error document served with HTTP 200', async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(new Response('<title>Error 500</title><h1>Internal Error</h1>', { status: 200 }))
      .mockResolvedValueOnce(new Response('<title>Opening hours</title><h1>Opening hours</h1>', { status: 200 }));
    await waitForPreviewPage('http://127.0.0.1:12345', '/blog/opening-times/', request);
    expect(request).toHaveBeenCalledTimes(2);
  });
});

describe('a page whose code component threw while it rendered (#1526)', () => {
  it('is served: the page is there, with the component’s note in its place', async () => {
    const page =
      '<title>Home</title><section>Hero</section><div data-so-render-error="Cannot read properties of undefined (reading \'nested\')" data-so-error-file="src/lib/Broken.svelte" data-so-editor-only>Broken</div>';
    const request = vi.fn().mockResolvedValue(new Response(page, { status: 500 }));
    await waitForPreviewPage('http://127.0.0.1:12345', '/', request, 0);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('is not the site’s error page, nor any other server error', async () => {
    const errorPage = vi
      .fn()
      .mockResolvedValue(new Response('<title>Error 500</title><div data-so-render-error="x">x</div>', { status: 500 }));
    await expect(waitForPreviewPage('http://127.0.0.1:12345', '/', errorPage, 0)).rejects.toThrow('Preview error page');
    // The not-found page, its shared header's component having thrown: an address the preview does not have yet.
    const notFound = vi
      .fn()
      .mockResolvedValue(
        new Response('<title>Page not found</title><div data-so-render-error="x">x</div><section class="so-not-found">', { status: 500 })
      );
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
  const preview = (answers: Response[]) =>
    vi.fn(async () => answers.shift() ?? answer(404)) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
  const address = 'http://127.0.0.1:12345';

  it('takes SvelteKit’s 405 naming the endpoint’s methods at once, never another route’s methods', async () => {
    const request = preview([
      answer(404),
      answer(405, 'GET, HEAD'),
      answer(405, 'HEAD, POST'),
      answer(404, 'GET, HEAD, POST'),
      answer(405, 'GET, HEAD, POST')
    ]);
    const started = Date.now();
    expect(await waitForEndpointRoute(address, '/api/search', ['GET', 'POST'], { request, settleMs: 60_000 })).toBe(true);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(request).toHaveBeenCalledTimes(5);
    expect(request.mock.calls[0]).toEqual([
      new URL(`${address}/api/search`),
      expect.objectContaining({ method: 'OPTIONS', redirect: 'manual' })
    ]);
  });

  it('takes another answer but not found (a hook’s, or the endpoint’s own) only once the route list has had time to change', async () => {
    const request = vi.fn(async () => answer(204)) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
    const started = Date.now();
    expect(await waitForEndpointRoute(address, '/api/search', ['GET', 'fallback'], { request, settleMs: 250 })).toBe(true);
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    expect(request.mock.calls.length).toBeGreaterThan(1);
    // Not found never counts, however long it has been, and nor does another route's 405 (a catch-all beside it).
    expect(await waitForEndpointRoute(address, '/api/search', ['GET'], { request: preview([]), settleMs: 0, timeoutMs: 250 })).toBe(false);
    const other = vi.fn(async () => answer(405, 'GET, HEAD')) as unknown as typeof fetch;
    expect(await waitForEndpointRoute(address, '/api/search', ['GET', 'POST'], { request: other, settleMs: 0, timeoutMs: 250 })).toBe(
      false
    );
  });

  it('gives up when the time is up, or as soon as it is told to stop', async () => {
    const request = preview([]);
    const started = Date.now();
    expect(await waitForEndpointRoute(address, '/api/search', ['GET'], { request, timeoutMs: 300 })).toBe(false);
    expect(Date.now() - started).toBeGreaterThanOrEqual(300);
    expect(request.mock.calls.length).toBeGreaterThan(1);
    const calls = request.mock.calls.length;
    let rounds = 0;
    expect(await waitForEndpointRoute(address, '/api/search', ['GET'], { request, live: () => rounds++ < 2 })).toBe(false);
    expect(request.mock.calls.length).toBe(calls + 2);
  });
});

describe('the home page’s modules the preview transforms ahead of the canvas', () => {
  const routes = join('/projects', 'Site', '.siteorigin', 'cache', 'dev', 'src', 'routes');
  const files = new Set(
    ['+layout.svelte', '+page.svelte', 'about/+page.svelte', 'team/people/+page.svelte'].map((f) => join(routes, ...f.split('/')))
  );
  const exists = (file: string) => files.has(file);

  it('names the root layout and the home page’s own file, as the browser asks for them', () => {
    expect(homeClientModules(routes, '/', exists)).toEqual(['/src/routes/+layout.svelte', '/src/routes/+page.svelte']);
    expect(homeClientModules(routes, '/about', exists)).toEqual(['/src/routes/+layout.svelte', '/src/routes/about/+page.svelte']);
    expect(homeClientModules(routes, '/team/people/', exists)).toEqual([
      '/src/routes/+layout.svelte',
      '/src/routes/team/people/+page.svelte'
    ]);
  });

  it('leaves out a page whose file is not in the generated routes', () => {
    expect(homeClientModules(routes, '/missing', exists)).toEqual(['/src/routes/+layout.svelte']);
    expect(homeClientModules(routes, '/', () => false)).toEqual([]);
  });

  it('never names a file outside the generated routes, whatever the route says', () => {
    const anything = () => true;
    for (const route of ['/../../secrets', '/./about', '/.siteorigin/x', '/a\\..\\b', '/%2e%2e/x', '/a?b', '/a#b'])
      expect(homeClientModules(routes, route, anything)).toEqual(['/src/routes/+layout.svelte']);
  });
});

describe('a page’s modules compiled for the server ahead of it being opened', () => {
  /**
   * A server whose modules import what `graph` says, recording what is entered in its graph and compiled, in order. It
   * has seen `seen` already (compiled, or `invalidated` since); `fails` do not compile; `slow` take a while.
   */
  const serverOf = (
    graph: Record<string, string[]>,
    { seen = [] as string[], invalidated = [] as string[], fails = [] as string[], slow = [] as string[] } = {}
  ) => {
    const log: string[] = [];
    const entered = new Set([...seen, ...invalidated]);
    return {
      log,
      compiled: () => log.filter((l) => l.startsWith('compile ')).map((l) => l.slice(8)),
      moduleGraph: {
        getModuleByUrl: async (url: string) =>
          entered.has(url) ? { transformResult: invalidated.includes(url) ? null : { deps: graph[url] ?? [] } } : undefined,
        ensureEntryFromUrl: async (url: string) => void (entered.add(url), log.push(`enter ${url}`))
      },
      transformRequest: async (url: string) => {
        log.push(`compile ${url}`);
        if (slow.includes(url)) await new Promise((r) => setTimeout(r, 20));
        if (fails.includes(url)) throw new Error(`${url} does not compile`);
        return { deps: graph[url] ?? [] };
      }
    };
  };
  const PAGE = ['/src/routes/+layout.svelte', '/src/routes/about/+page.svelte'];
  const always = () => true;

  it('compiles the page’s own modules and the project’s modules they import, each once, entering each before reading it', async () => {
    const server = serverOf({
      '/src/routes/+layout.svelte': ['/src/lib/Header.svelte', '/node_modules/.vite/deps/svelte.js', 'svelte/internal'],
      '/src/routes/about/+page.svelte': ['/src/lib/Header.svelte', '/src/lib/Team.svelte'],
      '/src/lib/Team.svelte': ['/src/lib/Person.svelte', '/src/routes/+layout.svelte']
    });
    await warmRouteModules(server, PAGE, always);
    expect([...server.compiled()].sort()).toEqual(
      [...PAGE, '/src/lib/Header.svelte', '/src/lib/Team.svelte', '/src/lib/Person.svelte'].sort()
    );
    for (const url of server.compiled()) expect(server.log.indexOf(`enter ${url}`)).toBeLessThan(server.log.indexOf(`compile ${url}`));
  });

  it('compiles only modules the server has never seen, following the imports of those it has, so the runner is never told an old module is current', async () => {
    const graph = {
      '/src/routes/+layout.svelte': ['/src/lib/Header.svelte', '/src/lib/Footer.svelte'],
      '/src/routes/about/+page.svelte': ['/src/lib/Team.svelte'],
      '/src/lib/Team.svelte': ['/src/lib/Person.svelte']
    };
    // The layout was compiled for home; the team list changed since it was run there.
    const server = serverOf(graph, {
      seen: ['/src/routes/+layout.svelte', '/src/lib/Header.svelte'],
      invalidated: ['/src/lib/Team.svelte']
    });
    await warmRouteModules(server, PAGE, always);
    expect([...server.compiled()].sort()).toEqual(['/src/lib/Footer.svelte', '/src/routes/about/+page.svelte'].sort());
  });

  it('goes on past a module that fails, and waits for every import still compiling', async () => {
    const server = serverOf(
      {
        '/src/routes/about/+page.svelte': ['/src/lib/Broken.svelte', '/src/lib/Slow.svelte'],
        '/src/lib/Slow.svelte': ['/src/lib/Deep.svelte']
      },
      { fails: [PAGE[0], '/src/lib/Broken.svelte'], slow: ['/src/lib/Slow.svelte'] }
    );
    await expect(warmRouteModules(server, PAGE, always)).resolves.toBeUndefined();
    expect(server.compiled()).toContain('/src/lib/Deep.svelte');
  });

  it('compiles no more than 200 modules, however many the project has', async () => {
    expect(WARM_SERVER_MODULES).toBe(200);
    const graph = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`/src/lib/M${i}.svelte`, [`/src/lib/M${i + 1}.svelte`]]));
    const server = serverOf({ ...graph, [PAGE[1]]: ['/src/lib/M0.svelte'] });
    await warmRouteModules(server, PAGE, always);
    expect(server.compiled().length).toBe(200);
  });

  it('stops once a save is on its way or the server is no longer the one asked, compiling nothing more', async () => {
    const graph = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`/src/lib/M${i}.svelte`, [`/src/lib/M${i + 1}.svelte`]]));
    const server = serverOf({ ...graph, [PAGE[1]]: ['/src/lib/M0.svelte'] });
    let open = true;
    const compile = server.transformRequest;
    server.transformRequest = async (url) => {
      if (url === '/src/lib/M3.svelte') open = false;
      return compile(url);
    };
    await warmRouteModules(server, PAGE, () => open);
    expect(server.compiled()).toContain('/src/lib/M3.svelte');
    expect(server.compiled()).not.toContain('/src/lib/M4.svelte');
    await warmRouteModules(server, ['/src/routes/team/+page.svelte'], () => false);
    expect(server.log.some((l) => l.includes('team'))).toBe(false);
  });
});

describe('the preview worker’s start', () => {
  it('says it is ready before it transforms the home page’s modules, so the canvas never waits on them', () => {
    const worker = readFileSync('src/runtime/worker.ts', 'utf8');
    const ready = worker.indexOf("post({ type: 'ready', url });");
    const warm = worker.indexOf('warmHomeClient(s, dir, home.route, quiet);');
    expect(ready).toBeGreaterThan(0);
    expect(warm).toBeGreaterThan(ready);
    // Asked as the browser asks, under the server's file rules: never Vite's warm-up, which skips them.
    expect(worker).not.toMatch(/warmupRequest\(/);
  });
});

describe('a preview start’s first page (#3264)', () => {
  const ask = (request: typeof fetch, timeoutMs: number, options: { requestMs?: number; answeredMs?: number }) =>
    waitForPreviewPage('http://127.0.0.1:12345', '/', request, timeoutMs, options);
  /** A server that answers each request after `ms`, unless the request is called off first. */
  const slowServer = (ms: number) =>
    vi.fn(
      (_url: URL, init?: RequestInit) =>
        new Promise<Response>((answer, fail) => {
          const t = setTimeout(() => answer(new Response('<h1>Home</h1>', { status: 200 })), ms);
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(t);
            fail(new Error('The operation was aborted due to timeout'));
          });
        })
    ) as unknown as typeof fetch;

  it('is waited for within the start’s step limit, each request given the while a first compile takes', () => {
    expect(PREVIEW_FIRST_PAGE.timeoutMs).toBeLessThan(PREVIEW_STEP_LIMIT_MS);
    expect(PREVIEW_FIRST_PAGE.timeoutMs).toBeGreaterThan(20_000);
    expect(PREVIEW_FIRST_PAGE.requestMs).toBeGreaterThan(5000);
    expect(PREVIEW_FIRST_PAGE.answeredMs).toBe(20_000);
    // Its last request, and the routes check after it, still end before the step's limit.
    expect(PREVIEW_FIRST_PAGE.timeoutMs + PREVIEW_FIRST_PAGE.requestMs + 5000).toBeLessThan(PREVIEW_STEP_LIMIT_MS);
  });

  it('lets a slow request finish rather than calling it off and asking again', async () => {
    const patient = slowServer(300);
    await ask(patient, 3000, { requestMs: 1000 });
    expect(vi.mocked(patient)).toHaveBeenCalledTimes(1);
    // The same server, each request cut short: asked again and again, and never served.
    const hasty = slowServer(300);
    await expect(ask(hasty, 600, { requestMs: 100 })).rejects.toThrow('aborted');
    expect(vi.mocked(hasty).mock.calls.length).toBeGreaterThan(1);
  });

  it('waits the whole time for a server that has not answered yet, and only a short while once it answers with an error', async () => {
    const begun = Date.now();
    const refusing = vi.fn(async () => {
      if (Date.now() - begun < 500) throw new Error('connect ECONNREFUSED 127.0.0.1:12345');
      return new Response('<h1>Home</h1>', { status: 200 });
    }) as unknown as typeof fetch;
    await ask(refusing, 3000, { answeredMs: 100 });
    const erring = vi.fn(async () => new Response('Internal Server Error', { status: 500 })) as unknown as typeof fetch;
    const asked = Date.now();
    await expect(ask(erring, 5000, { answeredMs: 300 })).rejects.toThrow('The preview could not serve /: HTTP 500');
    expect(Date.now() - asked).toBeLessThan(2000);
  });
});
