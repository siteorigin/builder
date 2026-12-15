import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  homeClientModules,
  invalidatePreviewRoutes,
  PREVIEW_CLIENT_DIRECTORY,
  previewClientAlias,
  previewToolAlias,
  waitForEndpointRoute,
  waitForPreviewPage,
  WARM_SERVER_MODULES,
  warmRouteModules
} from '../../src/runtime/preview-ready';
import { PREVIEW_FIRST_PAGE, PREVIEW_STEP_LIMIT_MS } from '../../src/shared/preview-start';

describe('generated preview client URLs', () => {
  it.each(['Zoë #1', 'Which?'])('loads Vite and SvelteKit through the project view when the tools live under %s', (name) => {
    const dir = resolve('sites', 'Café 50%');
    const modules = resolve(name, 'website-tools', 'node_modules');
    const alias = previewToolAlias(dir, modules)!;
    for (const path of ['@sveltejs/kit/src/runtime/client/start.js', 'vite/dist/node/index.js']) {
      const url = (base: string) => pathToFileURL(join(base, path)).href + '?import#part';
      expect(alias(url(modules))).toBe(url(join(dir, 'node_modules')));
      expect(alias(url(modules + '-copy'))).toBe(url(modules + '-copy'));
      expect(alias(url(dir))).toBe(url(dir));
    }
    expect(alias('node:fs')).toBe('node:fs');
    expect(previewToolAlias(dir, null)).toBeNull();
    expect(previewToolAlias(dir, resolve('Zoë 50%', 'node_modules'))).toBeNull();
  });

  it('drops the loaded numbered routes with the manifest when a page takes another page’s number', () => {
    const dir = join('C:/', 'My sites', 'Café');
    const client = 'C:/My sites/Café' + PREVIEW_CLIENT_DIRECTORY;
    const invalidateModule = vi.fn();
    invalidatePreviewRoutes(dir, {
      fileToModulesMap: new Map([
        [client + 'app.js', new Set(['manifest'])],
        [client + 'nodes/5.js', new Set(['old contact', 'old contact with query'])],
        [client + 'nodes/12.js', new Set(['old work'])],
        [client + 'nodes/mine.js', new Set(['unrelated'])],
        [client + 'matchers.js', new Set(['matchers'])],
        ['C:/Another site' + PREVIEW_CLIENT_DIRECTORY + 'nodes/5.js', new Set(['other project'])],
        ['C:/My sites/Café/src/routes/+page.svelte', new Set(['page'])]
      ]),
      invalidateModule
    });
    expect(invalidateModule.mock.calls.map(([id]) => id)).toEqual(['manifest', 'old contact', 'old contact with query', 'old work']);
  });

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
    expect(previewClientAlias('/projects/site', 'C:/Users/Zoë/AppData/tools/node_modules')).toBeNull();
  });

  it.each(['C:/Users/50% café/AppData', '/Users/50%20 café', '/Users/100%25'])(
    'protects a literal percent in the external tools folder %s without changing the package or query',
    (profile) => {
      const modules = profile + '/website-tools/entries/key/node_modules';
      const alias = previewClientAlias('/projects/site', modules)!;
      const raw = new URL('/@fs/' + modules.replace(/^\//, '') + '/', 'http://localhost').pathname;
      const suffix = '@sveltejs/kit/src/runtime/client/entry.js?v=1%202';
      const corrected = alias(raw + suffix);
      expect(decodeURI(corrected.split('?')[0])).toBe('/@fs/' + modules.replace(/^\//, '') + '/' + suffix.split('?')[0]);
      expect(corrected.endsWith(suffix)).toBe(true);
      expect(alias(corrected)).toBe(corrected);
      expect(alias(raw.replace('/node_modules/', '/node_modules-copy/') + suffix)).toBe(
        raw.replace('/node_modules/', '/node_modules-copy/') + suffix
      );
      expect(alias('/images/50%20off.jpg')).toBe('/images/50%20off.jpg');
    }
  );

  it('keeps both aliases when the project and the shared tools have percent signs', () => {
    const alias = previewClientAlias('/sites/50%', '/profiles/10%/node_modules')!;
    expect(alias('/@fs/sites/50%/.svelte-kit/generated/dev/client/app.js')).toBe(PREVIEW_CLIENT_DIRECTORY + 'app.js');
    expect(alias('/@fs/profiles/10%/node_modules/vite/dist/client/env.mjs')).toBe(
      '/@fs/profiles/10%25/node_modules/vite/dist/client/env.mjs'
    );
  });
});

describe('preview page readiness', () => {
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

describe('the browser’s manifest asked alone while its loaders catch up (#4402)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const APP = '/@fs/site/.svelte-kit/generated/dev/client/app.js';
  /** A page that hydrates with nodes `ids`, importing the client manifest at `app`. */
  const hydrating = (ids: number[], app = APP) =>
    `<script>const app = await import(${JSON.stringify(app)}); hydrate({ node_ids: [${ids.join(', ')}] });</script>`;
  /** A client manifest with a loader for each of `ids`. */
  const manifest = (ids: number[]) => `export const nodes = [${ids.map((id) => `() => import("./nodes/${id}.js")`).join(', ')}];`;
  /** An answer, as much of one as the wait reads. */
  const answer = (body: string, status = 200) => ({ ok: status >= 200 && status < 300, status, text: async () => body }) as Response;
  /**
   * A preview that answers the nth ask for the page with `page(n)` and for the manifest with `app(n)`, keeping what was
   * asked and when, in ms on the fake clock from the first ask (`page@0`, `app@50`), and the addresses asked.
   */
  const preview = (page: (n: number) => Response, app: (n: number) => Response | Promise<Response>) => {
    const asked: string[] = [];
    const urls: string[] = [];
    let start: number | undefined;
    let pages = 0;
    let apps = 0;
    const note = (what: string) => asked.push(`${what}@${Date.now() - (start ??= Date.now())}`);
    const request = (async (url: URL) => {
      const isApp = url.pathname.endsWith('/app.js');
      note(isApp ? 'app' : 'page');
      urls.push(url.href);
      return isApp ? app(++apps) : page(++pages);
    }) as unknown as typeof fetch;
    return { request, asked, urls, note };
  };
  /** How the wait ended (`ready`, or its error's message), the fake clock run on until it did. */
  const settle = async (wait: Promise<void>) => {
    let outcome: string | undefined;
    wait.then(
      () => (outcome = 'ready'),
      (e: Error) => (outcome = e.message)
    );
    for (let ms = 0; outcome === undefined && ms < 60_000; ms += 10) await vi.advanceTimersByTimeAsync(10);
    return outcome;
  };
  const wait = (request: typeof fetch, timeoutMs?: number, opts?: { rendered?: () => void }) =>
    settle(waitForPreviewPage('http://127.0.0.1:12345', '/about/', request, timeoutMs, opts));

  it('waits until the browser manifest has a loader for every server-rendered node, asked at the address the page imports', async () => {
    const page =
      '<script>const app = await import("../@fs/site/.svelte-kit/generated/dev/client/app.js"); hydrate({ node_ids: [0, 6] });</script>';
    const oldApp = 'export const nodes = [() => import("./nodes/0.js"), () => import("./nodes/1.js")];';
    const newApp = 'export const nodes = [() => import("./nodes/0.js?t=123"), () => import("./nodes/6.js?t=456")];';
    const server = preview(
      () => answer(page),
      (n) => answer(n === 1 ? oldApp : newApp)
    );
    expect(await wait(server.request)).toBe('ready');
    expect(server.asked).toEqual(['page@0', 'app@0', 'app@50']);
    // The unversioned address the browser imports, never one with a query that Vite would transform afresh.
    expect(server.urls.slice(1)).toEqual(Array(2).fill(`http://127.0.0.1:12345${APP}`));
  });

  it('renders the page once and asks the manifest alone, every 50 ms, until it has every one of the page’s loaders', async () => {
    // Behind in turn on each of the page's nodes before it catches up.
    const tables = [[6], [0, 1], [0], [0, 6]];
    const server = preview(
      () => answer(hydrating([0, 6])),
      (n) => answer(manifest(tables[n - 1]))
    );
    expect(await wait(server.request)).toBe('ready');
    expect(server.asked).toEqual(['page@0', 'app@0', 'app@50', 'app@100', 'app@150']);
  });

  it('renders the page again once the manifest has not caught up for 300 ms, as its nodes may have been renumbered', async () => {
    // A route added before the page renumbers it from node 6 to node 5: the manifest never has 6.
    const server = preview(
      (n) => answer(hydrating(n === 1 ? [0, 6] : [0, 5])),
      () => answer(manifest([0, 5]))
    );
    expect(await wait(server.request)).toBe('ready');
    expect(server.asked).toEqual([
      'page@0',
      'app@0',
      'app@50',
      'app@100',
      'app@150',
      'app@200',
      'app@250',
      'app@300',
      'page@500',
      'app@500'
    ]);
  });

  it('takes the manifest not found while SvelteKit writes it as not caught up yet', async () => {
    const server = preview(
      () => answer(hydrating([0, 6])),
      (n) => answer(manifest([0, 6]), n === 1 ? 404 : 200)
    );
    expect(await wait(server.request)).toBe('ready');
    expect(server.asked).toEqual(['page@0', 'app@0', 'app@50']);
  });

  it('asks the page again, as before, when asking for the manifest fails', async () => {
    const aborted = () => Promise.reject(new Error('The operation was aborted due to timeout'));
    const server = preview(
      () => answer(hydrating([0, 6])),
      (n) => (n === 1 ? aborted() : answer(manifest([0, 6])))
    );
    expect(await wait(server.request)).toBe('ready');
    expect(server.asked).toEqual(['page@0', 'app@0', 'page@200', 'app@200']);
    const failing = preview(() => answer(hydrating([0, 6])), aborted);
    expect(await wait(failing.request, 0)).toBe('The preview could not serve /about/: The operation was aborted due to timeout');
    expect(failing.asked).toEqual(['page@0', 'app@0']);
  });

  it('gives up at the deadline as before, the manifest asked alone only while the page can still be asked again', async () => {
    const behind = () =>
      preview(
        () => answer(hydrating([0, 6])),
        () => answer(manifest([0, 1]))
      );
    const giveUp = 'The preview could not serve /about/: Browser routes are still updating';
    // No time left: the page and its manifest once each, as before.
    const none = behind();
    expect(await wait(none.request, 0)).toBe(giveUp);
    expect(none.asked).toEqual(['page@0', 'app@0']);
    // 250 ms: the manifest asked alone until 200 ms before the deadline, then the page again at it.
    const some = behind();
    expect(await wait(some.request, 250)).toBe(giveUp);
    expect(some.asked).toEqual(['page@0', 'app@0', 'app@50', 'page@250', 'app@250']);
    // Once the page has answered, `answeredMs` bounds it the same way.
    const answered = behind();
    expect(await settle(waitForPreviewPage('http://127.0.0.1:12345', '/about/', answered.request, 20_000, { answeredMs: 250 }))).toBe(
      giveUp
    );
    expect(answered.asked).toEqual(['page@0', 'app@0', 'app@50', 'page@250', 'app@250']);
  });

  it('starts no manifest check once a pause has run past the window, the page asked again instead', async () => {
    const server = preview(
      () => answer(hydrating([0, 6])),
      (n) => {
        // The clock set forward a second during the pause after the first check.
        if (n === 1) setTimeout(() => vi.setSystemTime(Date.now() + 1000), 10);
        return answer(manifest(n === 1 ? [0] : [0, 6]));
      }
    );
    expect(await wait(server.request)).toBe('ready');
    expect(server.asked).toEqual(['page@0', 'app@0', 'page@1250', 'app@1250']);
  });

  it('asks for the manifest at the address the page imports each time, a folder with a percent sign in its name included', async () => {
    const app = '/@fs/projects/Workshop%2050%25%20caf%C3%A9/.svelte-kit/generated/dev/client/app.js';
    const server = preview(
      () => answer(hydrating([0, 3], app)),
      (n) => answer(manifest(n < 3 ? [0, 1] : [0, 3]))
    );
    expect(await wait(server.request)).toBe('ready');
    expect(server.asked).toEqual(['page@0', 'app@0', 'app@50', 'app@100']);
    expect(server.urls.slice(1)).toEqual(Array(3).fill(`http://127.0.0.1:12345${app}`));
  });

  it('renders a page with a component’s note in it again each time, as before', async () => {
    const page = `${hydrating([0, 6])}<div data-so-render-error="x">x</div>`;
    const server = preview(
      () => answer(page, 500),
      (n) => answer(manifest(n === 1 ? [0] : [0, 6]))
    );
    expect(await wait(server.request)).toBe('ready');
    expect(server.asked).toEqual(['page@0', 'app@0', 'page@200', 'app@200']);
    // The not-found page, its shared header's component having thrown, whatever it hydrates: never the page.
    const notFound = preview(
      () => answer(`${page}<section class="so-not-found">`, 500),
      () => answer(manifest([0, 6]))
    );
    expect(await wait(notFound.request, 0)).toBe('The preview could not serve /about/: HTTP 500');
    expect(notFound.asked).toEqual(['page@0']);
  });

  it('takes a page that names no manifest or no nodes (a project hook’s own) as served at once', async () => {
    for (const html of ['<h1>Maintenance</h1>', 'hydrate({ node_ids: [0, 6] });', `import(${JSON.stringify(APP)});`]) {
      const server = preview(
        () => answer(html),
        () => answer(manifest([]))
      );
      expect(await wait(server.request, 0, { rendered: () => server.note('rendered') })).toBe('ready');
      expect(server.asked).toEqual(['page@0', 'rendered@0']);
    }
  });

  it('says when the page is first served, once, before its manifest is asked for, and never for an error', async () => {
    const server = preview(
      (n) => (n === 1 ? answer('Internal Server Error', 500) : answer(hydrating(n === 2 ? [0, 6] : [0, 5]))),
      () => answer(manifest([0, 5]))
    );
    expect(await wait(server.request, 20_000, { rendered: () => server.note('rendered') })).toBe('ready');
    expect(server.asked).toEqual([
      'page@0',
      'page@200',
      'rendered@200',
      ...[200, 250, 300, 350, 400, 450, 500].map((at) => `app@${at}`),
      'page@700',
      'app@700'
    ]);
    const failing = preview(
      () => answer('<title>Error 500</title>'),
      () => answer(manifest([]))
    );
    const never = vi.fn();
    expect(await wait(failing.request, 0, { rendered: never })).toBe('The preview could not serve /about/: Preview error page');
    expect(never).not.toHaveBeenCalled();
    // A mark that fails changes nothing about the wait.
    const served = preview(
      () => answer('<h1>Home</h1>'),
      () => answer(manifest([]))
    );
    const broken = vi.fn(() => {
      throw new Error('The port is closed');
    });
    expect(await wait(served.request, 0, { rendered: broken })).toBe('ready');
    expect(broken).toHaveBeenCalledTimes(1);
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
    expect(notFound).toHaveBeenCalledTimes(1);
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

  it('marks its first page’s wait in three: listening, the page first served, its loaders in the manifest (#4402)', () => {
    const worker = readFileSync('src/runtime/worker.ts', 'utf8');
    const order = [
      'await s.listen();',
      "mark('runtime.listening');",
      "step('first-page');",
      'await waitForPreviewPage(url, home.route,',
      "rendered: () => mark('runtime.firstPageRendered')",
      "mark('runtime.clientNodesReady');",
      "post({ type: 'ready', url });"
    ].map((code) => worker.indexOf(code));
    expect(order.every((at) => at > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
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
