/**
 * The addresses a sitemap lists (web-page/sitemap-parse.ts), read on a task thread: a sitemap is a site's own file, up
 * to the 4 MiB a fetch reads and 50,000 addresses, and reading it on the main process would hold up the editor.
 */
import type { ThreadTask } from '../thread-protocol';
import { parseSitemap, type SitemapContent } from '../web-page/sitemap-parse';

const parse: ThreadTask<{ body: string }, SitemapContent> = ({ body }) => ({ value: parseSitemap(body) });

export default parse;
