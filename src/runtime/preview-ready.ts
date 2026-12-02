import { existsSync } from 'node:fs';
import { join, sep } from 'node:path';

export const PREVIEW_CLIENT_DIRECTORY = '/.svelte-kit/generated/dev/client/';

/**
 * SvelteKit emits absolute /@fs imports for its generated development client. A browser encodes spaces and
 * non-ASCII characters in those URLs but preserves a literal percent sign, which SvelteKit decodes as an escape.
 * Serve those exact local modules through their project-relative URLs so both readiness checks and browsers can load them.
 */
export function previewClientAlias(projectDir: string): ((url: string) => string) | null {
  if (!projectDir.includes('%')) return null;
  const folder = projectDir.split(sep).join('/');
  const prefix = new URL(`/@fs${folder.startsWith('/') ? '' : '/'}${folder}${PREVIEW_CLIENT_DIRECTORY}`, 'http://localhost').pathname;
  return (url) => {
    if (!url.startsWith(prefix)) return url;
    const suffix = url.slice(prefix.length);
    return /^(?:app\.js|nodes\/\d+\.js)(?:\?[^#]*)?$/.test(suffix) ? PREVIEW_CLIENT_DIRECTORY + suffix : url;
  };
}

/** A code placement's note that it threw while the page rendered (see renderErrorBoundary in the generator). */
const RENDER_ERROR_NOTE = /<div data-so-render-error="/;
/** The site's not-found page (generateNotFound): an address the site does not have yet, whatever else it shows. */
const NOT_FOUND_PAGE = /<section class="so-not-found"/;

/** SvelteKit can serve a new route before Vite has updated the browser's node loaders for it. */
async function clientNodesReady(html: string, pageUrl: URL, request: typeof fetch): Promise<boolean> {
  const ids = html.match(/\bnode_ids:\s*\[([^\]]+)\]/)?.[1]?.match(/\d+/g)?.map(Number);
  const appPath = html.match(/\bimport\(["']([^"']*\/generated\/dev\/client\/app\.js)["']\)/)?.[1];
  if (!ids?.length || !appPath) return true;
  const appUrl = new URL(appPath, pageUrl);
  // Check the exact URL the browser imports. A query string gets a fresh Vite transform while the unversioned URL
  // can still serve an older loader table, so a new route would hydrate with `loader is not a function`.
  const response = await request(appUrl, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) return false;
  const module = await response.text();
  const loaders = module.match(/export const nodes\s*=\s*\[([\s\S]*?)\];/)?.[1];
  return !!loaders && ids.every((id) => new RegExp(`\\/nodes\\/${id}(?:\\.js)?(?:\\?[^"']*)?["']`).test(loaders));
}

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
   */
  { requestMs = 5000, answeredMs = timeoutMs }: { requestMs?: number; answeredMs?: number } = {}
): Promise<void> {
  const url = new URL(route, address);
  let deadline = Date.now() + timeoutMs;
  let answered = false;
  let last = 'No response';
  do {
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
      const rendered = response.status === 500 && RENDER_ERROR_NOTE.test(html) && !NOT_FOUND_PAGE.test(html);
      if ((response.ok || rendered) && !errorPage) {
        if (await clientNodesReady(html, url, request)) return;
        last = 'Browser routes are still updating';
      } else last = errorPage ? 'Preview error page' : `HTTP ${response.status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  } while (true);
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
