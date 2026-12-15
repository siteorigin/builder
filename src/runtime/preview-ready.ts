import { existsSync } from 'node:fs';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export const PREVIEW_CLIENT_DIRECTORY = '/.svelte-kit/generated/dev/client/';
const CLIENT_ROUTE = /^(?:app\.js|nodes\/\d+\.js)(?:\?[^#]*)?$/;

/**
 * Vite and SvelteKit build server and browser URLs from their own module paths. A # or ? in the shared
 * install (e.g. the Windows profile) truncates those URLs before the server sees a request. Give the two
 * packages the paths of their links inside the project instead, keeping the rest of Node's resolution.
 */
export function previewToolAlias(dir: string, modules: string | null): ((url: string) => string) | null {
  if (!modules || !/[?#]/.test(modules.replace(/^\\\\\?\\/, ''))) return null;
  const from = pathToFileURL(modules + sep).href;
  const view = pathToFileURL(join(dir, 'node_modules') + sep).href;
  return (url) => {
    if (!url.startsWith(from)) return url;
    const file = url.slice(from.length);
    return file.startsWith('vite/') || file.startsWith('@sveltejs/kit/') ? view + file : url;
  };
}

/**
 * SvelteKit numbers its route modules. Adding a page before Contact can give it Contact's old number. Vite
 * must forget both the loader table and the loaded modules it points at, or the new HTML can run Contact's
 * code. Its graph keys use forward slashes even on Windows.
 */
export function invalidatePreviewRoutes<T>(
  dir: string,
  graph: { fileToModulesMap: Map<string, Set<T>>; invalidateModule(module: T, seen: Set<T>): void }
) {
  const prefix = dir.split(sep).join('/').replace(/\/$/, '') + PREVIEW_CLIENT_DIRECTORY;
  const seen = new Set<T>();
  for (const [file, modules] of graph.fileToModulesMap) {
    if (!file.startsWith(prefix) || !CLIENT_ROUTE.test(file.slice(prefix.length))) continue;
    for (const module of modules) graph.invalidateModule(module, seen);
  }
}

/** How a browser spells Vite's absolute file URL, with one slash before either a drive letter or a POSIX root. */
function browserPath(dir: string) {
  const folder = dir.split(sep).join('/');
  return new URL(`/@fs${folder.startsWith('/') ? '' : '/'}${folder}/`, 'http://localhost').pathname;
}

/**
 * SvelteKit emits absolute /@fs imports for its generated client and the packages it uses. The browser encodes
 * spaces and non-ASCII characters but preserves a literal percent sign, which Vite decodes as an escape. Serve the
 * generated modules by their project-relative URLs. For packages outside the project, escape just the percent
 * signs in the known folder on disk, before the browser's own escapes are added. Vite still resolves each file.
 */
export function previewClientAlias(projectDir: string, modules?: string | null): ((url: string) => string) | null {
  const prefix = projectDir.includes('%') ? browserPath(projectDir) + PREVIEW_CLIENT_DIRECTORY.slice(1) : null;
  const tools = modules?.includes('%') ? { prefix: browserPath(modules), escaped: browserPath(modules.replaceAll('%', '%25')) } : null;
  if (!prefix && !tools) return null;
  return (url) => {
    if (tools && url.startsWith(tools.prefix)) return tools.escaped + url.slice(tools.prefix.length);
    if (!prefix || !url.startsWith(prefix)) return url;
    const suffix = url.slice(prefix.length);
    return CLIENT_ROUTE.test(suffix) ? PREVIEW_CLIENT_DIRECTORY + suffix : url;
  };
}

/** A code placement's note that it threw while the page rendered (see renderErrorBoundary in the generator). */
const RENDER_ERROR_NOTE = /<div data-so-render-error="/;
/** The site's not-found page (generateNotFound): an address the site does not have yet, whatever else it shows. */
const NOT_FOUND_PAGE = /<section class="so-not-found"/;

/** The browser's route loaders a server-rendered page hydrates with: its node ids, and the client manifest it imports. */
type ClientNodes = { ids: number[]; appUrl: URL };

/** What `html` will ask the browser's client manifest for, or null when it asks for nothing (no SvelteKit hydration). */
function clientNodes(html: string, pageUrl: URL): ClientNodes | null {
  const ids = html
    .match(/\bnode_ids:\s*\[([^\]]+)\]/)?.[1]
    ?.match(/\d+/g)
    ?.map(Number);
  const appPath = html.match(/\bimport\(["']([^"']*\/generated\/dev\/client\/app\.js)["']\)/)?.[1];
  if (!ids?.length || !appPath) return null;
  return { ids, appUrl: new URL(appPath, pageUrl) };
}

/** SvelteKit can serve a new route before Vite has updated the browser's node loaders for it. */
async function clientNodesReady({ ids, appUrl }: ClientNodes, request: typeof fetch): Promise<boolean> {
  // Check the exact URL the browser imports. A query string gets a fresh Vite transform while the unversioned URL
  // can still serve an older loader table, so a new route would hydrate with `loader is not a function`.
  const response = await request(appUrl, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) return false;
  const module = await response.text();
  const loaders = module.match(/export const nodes\s*=\s*\[([\s\S]*?)\];/)?.[1];
  return !!loaders && ids.every((id) => new RegExp(`\\/nodes\\/${id}(?:\\.js)?(?:\\?[^"']*)?["']`).test(loaders));
}

/** How long the page waits between its requests while it is not served yet. */
const RETRY_MS = 200;

/**
 * A page that has rendered cleanly but whose loaders the browser's manifest does not have yet (#4402): the manifest
 * alone is asked again, every `intervalMs` for `windowMs` from its first check, before the page is rendered again. The
 * server's check of the manifest's file (clientManifestPlugin) runs every 200 ms, so the window takes in one whole
 * check and then some; a page that still does not match may name other nodes by now (a route added before it
 * renumbers them), which only rendering it again says.
 */
const CLIENT_NODES_POLL = { intervalMs: 50, windowMs: 300 };

/**
 * Wait until the preview has API endpoint `route`, whose module exports `methods`, in its route list (#2234):
 * SvelteKit takes a new route file a moment after Vite does (a 100 ms debounce, then the list made again). Asked with
 * OPTIONS, which runs none of the endpoint's handlers. SvelteKit's own answer for an endpoint without an OPTIONS
 * handler, 405 naming its methods, counts at once. Any other answer but not found (a project hook's, or the
 * endpoint's own OPTIONS or fallback handler's) could come from before the route is listed, so it counts only once
 * `settleMs` have passed. True once one counts, false when `timeoutMs` pass first or `live` says to stop.
 */
export async function waitForEndpointRoute(
  address: string,
  route: string,
  methods: string[],
  opts: { request?: typeof fetch; timeoutMs?: number; settleMs?: number; live?: () => boolean } = {}
): Promise<boolean> {
  const { request = fetch, timeoutMs = 5_000, settleMs = 400, live = () => true } = opts;
  const url = new URL(route, address);
  const started = Date.now();
  while (live()) {
    try {
      const response = await request(url, { method: 'OPTIONS', redirect: 'manual', signal: AbortSignal.timeout(2_000) });
      await response.body?.cancel().catch(() => undefined);
      const allowed = new Set((response.headers.get('allow') ?? '').split(',').map((m) => m.trim().toUpperCase()));
      if (response.status === 405 && methods.every((m) => allowed.has(m))) return true;
      // A 405 naming other methods is another route's (a catch-all `[slug]` beside it): never this one.
      if (response.status !== 404 && response.status !== 405 && Date.now() - started >= settleMs) return true;
    } catch {
      // Not answering yet: asked again.
    }
    if (Date.now() - started >= timeoutMs) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

/** Wait until Vite can serve the generated home page, not merely accept connections. */
export async function waitForPreviewPage(
  address: string,
  route: string,
  request: typeof fetch = fetch,
  timeoutMs = 20_000,
  /**
   * A server's first page can take a while to compile (#3264): `requestMs` is how long each request may take (the last
   * one may run that long past `timeoutMs`), and once the server has answered at all, `answeredMs` is how long it then
   * has to serve the page, so one that answers with an error is reported in that time rather than at `timeoutMs`.
   * `rendered` is called once, when the page is first served (the benchmark's mark of it: worker.ts).
   */
  { requestMs = 5000, answeredMs = timeoutMs, rendered }: { requestMs?: number; answeredMs?: number; rendered?: () => void } = {}
): Promise<void> {
  const url = new URL(route, address);
  let deadline = Date.now() + timeoutMs;
  let answered = false;
  let served = false;
  let last = 'No response';
  for (;;) {
    try {
      const response = await request(url, { headers: { accept: 'text/html' }, signal: AbortSignal.timeout(requestMs) });
      if (!answered) {
        answered = true;
        deadline = Math.min(deadline, Date.now() + answeredMs);
      }
      const html = await response.text();
      const errorPage = /<title>\s*Error (?:404|500)\s*<\/title>/i.test(html);
      // A page whose code component threw while it rendered is served, with that component's note in its place, as a
      // 500 (#1526): the page is there, and the editor shows it to say what went wrong. The not-found page with a note
      // (its shared header's component threw) is still an address the preview does not have yet.
      const renderError = response.status === 500 && RENDER_ERROR_NOTE.test(html) && !NOT_FOUND_PAGE.test(html);
      if ((response.ok || renderError) && !errorPage) {
        if (!served) {
          served = true;
          try {
            rendered?.();
          } catch {
            /* a mark never changes what the wait finds */
          }
        }
        const nodes = clientNodes(html, url);
        if (!nodes) return;
        // A page served whole waits on the manifest alone for a while (CLIENT_NODES_POLL), each check begun by `until`,
        // which leaves the page the usual pause to be asked again before the deadline. One with a component's note in it
        // is rendered again each time, as before.
        const until = response.ok ? Math.min(Date.now() + CLIENT_NODES_POLL.windowMs, deadline - RETRY_MS) : -Infinity;
        let ready = await clientNodesReady(nodes, request);
        while (!ready && Date.now() + CLIENT_NODES_POLL.intervalMs <= until) {
          await new Promise((resolve) => setTimeout(resolve, CLIENT_NODES_POLL.intervalMs));
          // A pause that ran long (a busy process, the clock set forward) starts no check past `until`.
          if (Date.now() > until) break;
          ready = await clientNodesReady(nodes, request);
        }
        if (ready) return;
        last = 'Browser routes are still updating';
      } else last = errorPage ? 'Preview error page' : `HTTP ${response.status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
  }
  throw new Error(`The preview could not serve ${route}: ${last}`);
}

/**
 * What the canvas asks the preview for first when it shows the home page at `route`, as the browser names it: the root
 * layout and the page, each a file in the preview's generated routes (`routesDir`) that exists. A route with a segment
 * that could name another folder or be read as an escape (starting with a dot, or holding a backslash, `%`, `?` or `#`)
 * gives only the layout: nothing outside those routes is ever named.
 */
export function homeClientModules(routesDir: string, route: string, exists: (file: string) => boolean = existsSync): string[] {
  const segments = route.split('/').filter(Boolean);
  const safe = segments.every((s) => !s.startsWith('.') && !/[\\%?#]/.test(s));
  const files = ['+layout.svelte', ...(safe ? [[...segments, '+page.svelte'].join('/')] : [])];
  return files.filter((file) => exists(join(routesDir, ...file.split('/')))).map((file) => `/src/routes/${file}`);
}

/** At most this many of a route's modules are compiled for the server ahead of it (warmRouteModules), imports followed. */
export const WARM_SERVER_MODULES = 200;
/** How many of them are compiled at once, so a wide page does not crowd out the requests of the page on screen. */
export const WARM_CONCURRENCY = 4;

/** What warmRouteModules uses of Vite's server environment. */
export type WarmServer = {
  moduleGraph: {
    getModuleByUrl(url: string): Promise<{ transformResult?: { deps?: string[] } | null } | undefined>;
    ensureEntryFromUrl(url: string): Promise<unknown>;
  };
  transformRequest(url: string): Promise<{ deps?: string[] } | null>;
};

/**
 * Compile for the server what showing a page will ask for, ahead of it being opened: its own modules (`urls`:
 * homeClientModules) and the project's modules they import (under /src/), followed one import at a time, at most
 * WARM_SERVER_MODULES, WARM_CONCURRENCY at a time, while `go()` holds (the server is still the one asked, and no save
 * is on its way to the pages). Only compiled, never run: no load function, hook or component of the page runs ahead.
 *
 * Kept sound with Vite's own caching: only modules the server has never seen are compiled. The runner that runs the
 * server's modules takes a compiled module as one it holds the latest of, so a module it has run or is fetching, then
 * compiled here after its file changed, would leave it on its old exports; it enters every module in the graph before
 * fetching it, so a module the graph has never seen is one it has neither run nor started to. A module already seen is
 * passed through, its imports followed from what Vite holds of it. Each new module is entered in the graph before it
 * is read, so a change to its file while it compiles discards the result as it would a request's. The browser's
 * transforms are left to the page's own load: one can find a dependency to optimize, which reloads the page on screen.
 * A module that fails is left for the page's own request to report.
 */
export async function warmRouteModules(server: WarmServer, urls: string[], go: () => boolean): Promise<void> {
  const seen = new Set<string>();
  const queue = [...urls];
  const warm = async (url: string) => {
    try {
      const seenBefore = await server.moduleGraph.getModuleByUrl(url);
      if (seenBefore) return void queue.push(...(seenBefore.transformResult?.deps ?? []).filter((dep) => dep.startsWith('/src/')));
      await server.moduleGraph.ensureEntryFromUrl(url);
      if (!go()) return;
      const done = await server.transformRequest(url);
      queue.push(...(done?.deps ?? []).filter((dep) => dep.startsWith('/src/')));
    } catch {
      /* left for the page's own request to report */
    }
  };
  const worker = async () => {
    for (let url = queue.shift(); url !== undefined && go(); url = queue.shift()) {
      if (seen.has(url) || seen.size >= WARM_SERVER_MODULES) continue;
      seen.add(url);
      await warm(url);
    }
  };
  // Each worker goes on until nothing is left; one that finds the queue empty while others still compile ends early,
  // and the imports they find are taken by those still going.
  await Promise.all(Array.from({ length: WARM_CONCURRENCY }, worker));
}
