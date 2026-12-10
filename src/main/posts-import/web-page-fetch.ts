/**
 * A published web page fetched for Import (#5395), by the main process: one GET through safeFetch (web-page/fetch.ts),
 * which never reaches this computer or a private network at any hop, reads at most MAX_PAGE_BYTES and gives up after its
 * deadline. Only a page the site sends as HTML, with a status that says it is the page, is taken; what went wrong is
 * said to the author, whose Import it is. The import reader reads what came (web-page.ts).
 */
import type { SafeFetch } from '../safe-fetch';
import { fetchPage, MAX_PAGE_BYTES, WebPageError } from '../web-page/fetch';
import type { WebPageRead } from './client';
import { ReadStopped } from './client';
import { linkedStyles, MAX_LINKED_STYLES, MAX_STYLE_BYTES, shownAddress } from './web-page';

/** How long the whole fetch may take, redirects included. */
export const IMPORT_PAGE_TIMEOUT_MS = 20_000;
/** How long each stylesheet the page links to may take. */
export const IMPORT_STYLE_TIMEOUT_MS = 10_000;

/** Why a page could not be fetched, as the author reads it in Import. */
function fetchProblem(e: WebPageError, address: string): string {
  const host = (() => {
    try {
      return new URL(address).host.slice(0, 120);
    } catch {
      return 'The site';
    }
  })();
  switch (e.code) {
    case 'not-found':
      return `The site ${host} couldn’t be found. Check the address, then try again.`;
    case 'unverifiable':
      return 'The site couldn’t be checked as public from this network, so the page wasn’t fetched.';
    case 'too-large':
      return `The page is larger than the ${Math.floor(MAX_PAGE_BYTES / (1024 * 1024))} MB Import reads.`;
    case 'timeout':
      return 'The site took too long to send the page. Try again later.';
    case 'busy':
      return 'Too many pages are being fetched at once. Try again shortly.';
    case 'network':
    case 'invalid-response':
    case 'headers-too-large':
    case 'sink-failed':
      return 'The page couldn’t be fetched: the connection failed. Check the address, then try again.';
    default:
      return e.message;
  }
}

/**
 * Fetch the page at `address` for Import, or reject with why it can't be imported. Cancelled (`signal`), it rejects with
 * ReadStopped, which says nothing.
 */
export async function fetchImportPage(address: string, signal: AbortSignal, safeFetch?: SafeFetch): Promise<WebPageRead> {
  let got;
  try {
    got = await fetchPage(address, { signal, timeoutMs: IMPORT_PAGE_TIMEOUT_MS, ...(safeFetch ? { safeFetch } : {}) });
  } catch (e) {
    if (signal.aborted || (e instanceof WebPageError && e.kind === 'cancelled')) throw new ReadStopped('The import was stopped.');
    throw new Error(e instanceof WebPageError ? fetchProblem(e, address) : 'The page couldn’t be fetched.');
  }
  if (signal.aborted) throw new ReadStopped('The import was stopped.');
  const shown = shownAddress(got.url);
  if (got.status < 200 || got.status > 299)
    throw new Error(
      `${shown} answered with an error (HTTP ${got.status}), so there is no page to import. Check that it opens in a browser without signing in.`
    );
  if (got.type !== 'html') throw new Error(`${shown} isn’t a web page: it is plain text. Import reads a page’s HTML.`);
  // Its stylesheets, unless it links to more than are fetched: none of them hides anything then (displayRules).
  const linked = linkedStyles(got.body, got.url);
  const styles = linked.length <= MAX_LINKED_STYLES ? await fetchStyles(linked, signal, safeFetch) : {};
  if (signal.aborted) throw new ReadStopped('The import was stopped.');
  return { url: got.url, html: got.body, ...(Object.keys(styles).length ? { styles } : {}) };
}

/**
 * The text of each stylesheet at `addresses` that can be fetched, by its address, all at once (#5395). One that can't
 * is left out: the page is read without it, every copy of its design it would have chosen between kept.
 */
async function fetchStyles(addresses: string[], signal: AbortSignal, safeFetch?: SafeFetch): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  await Promise.all(
    addresses.map(async (address) => {
      try {
        const got = await fetchPage(address, {
          signal,
          kind: 'stylesheet',
          timeoutMs: IMPORT_STYLE_TIMEOUT_MS,
          maxBytes: MAX_STYLE_BYTES,
          ...(safeFetch ? { safeFetch } : {})
        });
        if (got.status >= 200 && got.status <= 299) out[address] = got.body;
      } catch {
        // Read without it.
      }
    })
  );
  return out;
}
