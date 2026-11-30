import { sep } from 'node:path';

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
 * Wait until the preview has API endpoint `route` in its route list (#2234): SvelteKit takes a new route file a moment
 * after Vite does. Asked with OPTIONS, which runs none of the endpoint's handlers: a route it has answers anything but
 * 404 (405 for a method the endpoint leaves out). True once it does, false when `timeoutMs` pass first.
 */
export async function waitForEndpointRoute(address: string, route: string, request: typeof fetch = fetch, timeoutMs = 5_000): Promise<boolean> {
  const url = new URL(route, address);
  const deadline = Date.now() + timeoutMs;
  do {
    try {
      const response = await request(url, { method: 'OPTIONS', signal: AbortSignal.timeout(2_000) });
      await response.body?.cancel().catch(() => undefined);
      if (response.status !== 404) return true;
    } catch {
      // Not answering yet: asked again.
    }
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  } while (true);
}

/** Wait until Vite can serve the generated home page, not merely accept connections. */
export async function waitForPreviewPage(
  address: string,
  route: string,
  request: typeof fetch = fetch,
  timeoutMs = 20_000
): Promise<void> {
  const url = new URL(route, address);
  const deadline = Date.now() + timeoutMs;
  let last = 'No response';
  do {
    try {
      const response = await request(url, { headers: { accept: 'text/html' }, signal: AbortSignal.timeout(5000) });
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
