/**
 * What a fetched web page says (web-page/extract.ts), read on a task thread: the page is a site's own HTML or text, up
 * to the 4 MiB a fetch reads, and reading it on the main process would hold up the editor for as long as it takes.
 */
import type { ThreadTask } from '../thread-protocol';
import { extractText, extractWebPage, type WebPageContent } from '../web-page/extract';

export interface PageText {
  body: string;
  /** Where it was read, after any redirect: what its own addresses are taken against. */
  address: string;
  type: 'html' | 'text';
}

const extract: ThreadTask<PageText, WebPageContent & { plain?: true }> = ({ body, address, type }) => ({
  value: type === 'html' ? extractWebPage(body, address) : extractText(body)
});

export default extract;
