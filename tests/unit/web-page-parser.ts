/**
 * The web page reader's parser run on the test's own thread (src/main/web-page/parse.ts), for tests of what is fetched
 * and allowed rather than of the task threads, which tests/unit/web-page-threads.test.ts runs for real.
 */
import { extractText, extractWebPage } from '../../src/main/web-page/extract';
import type { WebPageParser } from '../../src/main/web-page/parse';
import { parseSitemap } from '../../src/main/web-page/sitemap-parse';

export const inProcessParser: WebPageParser = {
  page: async ({ body, address, type }, signal) => {
    signal.throwIfAborted();
    return type === 'html' ? extractWebPage(body, address) : extractText(body);
  },
  sitemap: async (body, signal) => {
    signal.throwIfAborted();
    return parseSitemap(body);
  }
};
