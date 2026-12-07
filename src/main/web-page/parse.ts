/**
 * Reading what a fetched page or sitemap says (#4290), on the app's task threads (thread-pool.ts) rather than the main
 * process: both are a site's own text, untrusted and up to the 4 MiB a fetch reads, and the main process answers the
 * editor meanwhile. Fetching, and every check of what may be fetched, stays on the main process (fetch.ts, host.ts).
 */
import type { ThreadPool } from '../thread-pool';
import type { PageText } from '../thread-tasks/extract-web-page';
import type { WebPageContent } from './extract';
import { WebPageError } from './fetch';
import type { SitemapContent } from './sitemap-parse';

export type { PageText };

export interface WebPageParser {
  /**
   * What a fetched page says. Rejects with the signal's reason once it aborts, and with a WebPageError for a page
   * that could not be read.
   */
  page(page: PageText, signal: AbortSignal): Promise<WebPageContent & { plain?: true }>;
  /** What a fetched sitemap lists. Rejects as `page` does. */
  sitemap(body: string, signal: AbortSignal): Promise<SitemapContent>;
}

const MiB = 1024 * 1024;

/**
 * The most memory reading `chars` characters holds at once: two bytes each, held about a dozen times over at the most
 * (sent to the thread, the scan's own copies, and what it keeps sent back), and room for the thread's own work. The
 * worst pages at the 4 MiB a fetch reads (millions of brackets, references or cells) need under 64 MiB.
 */
const bytesFor = (chars: number): number => 8 * MiB + 24 * chars;

/** A parser on the threads `run` sends tasks to: the app's own pool (thread-client.ts), or a pool of a test's. */
export function threadParser(run: ThreadPool['run']): WebPageParser {
  /** What `work` answers, or a WebPageError saying `failure`; its own abort rejects with the signal's reason. */
  const settled = async <T>(work: () => Promise<T>, signal: AbortSignal, failure: string): Promise<T> => {
    try {
      return await work();
    } catch {
      if (signal.aborted) throw signal.reason;
      // A thread that ran out of memory or failed, a line too long to wait in, or the app quitting.
      throw new WebPageError('failed', failure);
    }
  };
  return {
    page: (page, signal) =>
      settled(
        () =>
          run<typeof import('../thread-tasks/extract-web-page').default>('extract-web-page', {
            bytes: bytesFor(page.body.length + page.address.length),
            signal,
            prepare: () => ({ value: page })
          }),
        signal,
        'The page could not be read. Try again later, or ask the author for the page’s text.'
      ),
    sitemap: (body, signal) =>
      settled(
        () =>
          run<typeof import('../thread-tasks/parse-sitemap').default>('parse-sitemap', {
            bytes: bytesFor(body.length),
            signal,
            prepare: () => ({ value: { body } })
          }),
        signal,
        'The sitemap could not be read. Try again later.'
      )
  };
}
