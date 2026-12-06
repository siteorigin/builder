/**
 * The app's hidden windows for inspecting a public website's design for the AI assistant (#3273): each page in a
 * window of its own that is never shown or focused (main/hidden-page), opened for the one inspection and destroyed
 * after it, in an in-memory session emptied first (no cookies, storage or cache of the author's, or of an earlier
 * page), whose only way to the network is the public proxy (main/public-proxy): every connection the page makes, to
 * its own address, a redirect's or any file's, goes to a public address the proxy checked. The steps of the inspection
 * are main/website-inspection's, spoken through the window's DevTools session.
 */
import type { BrowserWindow, Session } from 'electron';
import { guardedSession, inHiddenPage, within } from './hidden-page';
import { inspectWebsitePage, VIEW_WIDTH, type WebsitePageResult } from './website-inspection';
import { startPublicProxy, type PublicProxy, type PublicProxyOptions } from './public-proxy';
import { checkRemoteUrl } from '@shared/remote-url';
import { addressProblem } from './web-page/address';
import { quietRequest, rememberOwnIntegrations } from '@shared/integrations';
import type { SiteDoc } from '@shared/types';

/** The windows' own sessions, one for each inspection under way at once: in memory, shared with nothing else. */
const PARTITION = 'siteorigin-website-inspection';
/** The most requests one page may make before the rest are refused. */
const MAX_REQUESTS = 300;

export interface WebsiteInspectOptions {
  signal?: AbortSignal;
  /** Whether to picture the page (false when the model can't see pictures). */
  picture?: boolean;
}

export interface WebsiteInspector {
  /** Inspect the public page at `url`: its design, and a picture of it unless told not to. */
  inspect(url: string, opts?: WebsiteInspectOptions): Promise<WebsitePageResult>;
  /** Stop every inspection under way and destroy its window. */
  dispose(): void;
}

/** The address bar's own pages the window opens before the inspection; nothing else that is not http(s) goes out. */
const OWN_PAGES = new Set(['about:blank', 'about:srcdoc']);

/**
 * Whether the page may make a request, and why not when it may not (as the AI is told, for the page's own address):
 * http(s) GET and HEAD only, to a host not spelled as this computer's or a private network's (what a name resolves to
 * is the proxy's to check), with no frames of other pages, no sockets, no visits to analytics, and no more than
 * MAX_REQUESTS. A page's own data: and blob: files are its own.
 */
export function requestRefusal(
  details: { url: string; resourceType: string; method: string },
  made: number
): { cancel: boolean; why?: string } {
  const { url, resourceType } = details;
  if (resourceType === 'mainFrame' && OWN_PAGES.has(url)) return { cancel: false };
  // No frame opens, not even one of the page's own data: or blob: documents.
  if (resourceType === 'subFrame') return { cancel: true, why: 'Frames of other pages are not opened.' };
  if (resourceType !== 'mainFrame' && /^(data|blob):/i.test(url)) return { cancel: false };
  if (quietRequest(url, resourceType)) return { cancel: true };
  if (resourceType === 'webSocket' || resourceType === 'cspReport') return { cancel: true };
  const checked = checkRemoteUrl(url);
  if (!checked.ok) return { cancel: true, why: checked.message };
  if (details.method !== 'GET' && details.method !== 'HEAD')
    return { cancel: true, why: 'Only reading is allowed: nothing is sent to the site.' };
  if (made > MAX_REQUESTS) return { cancel: true, why: `The page asked for more than ${MAX_REQUESTS} files.` };
  return { cancel: false };
}

/**
 * `site` is the open project's site, if any: the page inspected may be its published website, so its self-hosted
 * analytics (a Plausible, Umami or Rybbit at the author's own address) are left out too, even before any build of it
 * has remembered them.
 */
export function createWebsiteInspector(
  opts: { proxy?: PublicProxyOptions; site?: () => Pick<SiteDoc, 'integrations' | 'baseUrl'> | undefined } = {}
): WebsiteInspector {
  const open = new Set<BrowserWindow>();
  /**
   * The sessions free for an inspection, by number: each inspection takes one of its own and empties it first. One
   * whose emptying never finished is never given out again.
   */
  const free: number[] = [];
  let made = 0;
  /** How many times the inspections were disposed of: one that began before the last opens nothing. */
  let disposals = 0;
  const running = new Set<AbortController>();
  const stopped = (): WebsitePageResult => ({ ok: false, reason: 'stopped', message: 'The inspection was stopped.' });
  const failed = (message: string): WebsitePageResult => ({ ok: false, reason: 'failed', message });

  /** Nothing goes out of a lane between inspections. */
  const quiet = (ses: Session) => ses.webRequest.onBeforeRequest((_details, done) => done({ cancel: true }));

  const inspect = async (url: string, { signal, picture = true }: WebsiteInspectOptions = {}): Promise<WebsitePageResult> => {
    const checked = checkRemoteUrl(url);
    if (!checked.ok) return { ok: false, reason: 'blocked', message: checked.message };
    // The page itself is one fetch_web_page would read (#3270): at the web's own ports, never a name kept for a network.
    const problem = addressProblem(new URL(checked.url));
    if (problem) return { ok: false, reason: 'blocked', message: problem };
    if (signal?.aborted) return stopped();
    const site = opts.site?.();
    if (site) rememberOwnIntegrations(site);
    const generation = disposals;
    const job = new AbortController();
    const stop = () => job.abort();
    signal?.addEventListener('abort', stop, { once: true });
    running.add(job);
    const lane = free.pop() ?? made++;
    const ses = guardedSession(`${PARTITION}-${lane}`);
    let proxy: PublicProxy | null = null;
    let reusable = false;
    let requests = 0;
    let refusedPage: string | null = null;
    /** The page's address as last asked for: its own, or where a redirect sent it. */
    let pageHost = checked.host;
    try {
      // Nothing goes out while the lane is emptied and routed: the inspection's own filter comes last.
      quiet(ses);
      // Everything an earlier page left: cookies, storage, service workers, the cache, and what it taught the session
      // of its own (sites that must be opened over HTTPS, among it).
      const cleared = await within(
        ses.clearData().then(
          () => true,
          () => false
        ),
        false
      );
      if (!cleared) return failed('What an earlier page stored could not be cleared, so the page was not opened.');
      if (job.signal.aborted || generation !== disposals) {
        reusable = true;
        return stopped();
      }
      proxy = await startPublicProxy(opts.proxy);
      // Every connection through the proxy, this computer's own addresses too (Chromium otherwise goes to them directly).
      const routed = await within(
        ses.setProxy({ proxyRules: `socks5://127.0.0.1:${proxy.port}`, proxyBypassRules: '<-loopback>' }).then(
          () => true,
          () => false
        ),
        false
      );
      if (!routed) return failed('The window’s connection to the web could not be set up.');
      reusable = true;
      // Called off, or the windows disposed of (the editor closed), meanwhile: no window is made for it.
      if (job.signal.aborted || generation !== disposals) return stopped();
      // The session's one request filter: quietRequest's, as every hidden window's, and this inspection's own.
      ses.webRequest.onBeforeRequest((details, done) => {
        const verdict = requestRefusal(details, ++requests);
        const page = details.resourceType === 'mainFrame' && !OWN_PAGES.has(details.url);
        // The page's own address refused, for whatever reason, says so before the browser hears of it.
        if (page && verdict.cancel) refusedPage = verdict.why ?? 'The page’s address is one inspections never open.';
        done({ cancel: verdict.cancel });
        if (page && !verdict.cancel && URL.canParse(details.url)) pageHost = new URL(details.url).hostname.replace(/^\[|\]$/g, '');
      });
      const done = await inHiddenPage(
        {
          session: ses,
          width: VIEW_WIDTH,
          signal: job.signal,
          open,
          prepare: (wc) => {
            // WebRTC sends nothing past the proxy.
            wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
            // A site that asks for a client certificate gets none: never one of the author's from the system's store.
            wc.on('select-client-certificate', (event, _url, _list, callback) => {
              event.preventDefault();
              // Called with no certificate: the connection goes on without one (its typing wants one; Electron does not).
              (callback as (certificate?: unknown) => void)();
            });
          }
        },
        (page, gone) => inspectWebsitePage(page, checked.url, { signal: gone, picture })
      );
      if (job.signal.aborted || generation !== disposals) return stopped();
      if (!done.ok)
        return done.why === 'not-opened'
          ? failed('The window to inspect the page in did not open.')
          : failed(`The page could not be inspected: ${done.error instanceof Error ? done.error.message : String(done.error)}`);
      const result = done.value;
      const refusals = proxy.refused();
      if (!result.ok) {
        if (done.lost && result.reason !== 'blocked') return failed('The page stopped responding.');
        if (result.reason !== 'blocked') return result;
        // Why the page itself was refused: its address as spelled, or what its name (or a redirect's) resolves to.
        const why = refusedPage ?? proxy.refusal(pageHost);
        if (why) return { ...result, message: why };
        // A connection through the proxy failed, and the proxy refused nothing of the page's own: its site could not be
        // found or would not answer. Any other refusal is the browser's own, and stays one.
        if (/\(net::ERR_(?:SOCKS|PROXY|TUNNEL)\w*\)\.$/.test(result.message))
          return {
            ok: false,
            reason: 'unreachable',
            message: `The site at ${pageHost} could not be reached.`,
            ...(result.url ? { url: result.url } : {})
          };
        return result;
      }
      if (!refusals.length) return result;
      const hosts = refusals.map((r) => r.host);
      return {
        ...result,
        notes: [
          ...result.notes,
          `Files from ${hosts.slice(0, 5).join(', ')}${hosts.length > 5 ? ` and ${hosts.length - 5} more` : ''} were refused: on this computer or a private network.`
        ]
      };
    } catch (e) {
      return failed(`The page could not be inspected: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      quiet(ses);
      const drained = await within(
        ses.closeAllConnections().then(
          () => true,
          () => false
        ),
        false
      );
      await proxy?.close();
      // A lane whose connections may still be closing would close the next inspection's: it is never given out again.
      if (reusable && drained) free.push(lane);
      signal?.removeEventListener('abort', stop);
      running.delete(job);
    }
  };

  return {
    inspect,
    dispose() {
      disposals++;
      for (const job of running) job.abort();
      for (const w of open) if (!w.isDestroyed()) w.destroy();
      open.clear();
    }
  };
}
