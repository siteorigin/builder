/**
 * What a site's robots.txt and sitemaps say of its pages (#3282), read as text: the sitemaps robots.txt names, and the
 * addresses a sitemap or sitemap index lists. Nothing here fetches anything, and every scan moves forward, so a damaged
 * or hostile file is read in one pass. The size of what is read is capped by the fetch it came from.
 */
import { decodeEntities } from '@shared/html-entities';

/** The most addresses one sitemap may list, as the sitemap protocol has it. */
export const MAX_SITEMAP_LOCS = 50_000;
const MAX_ADDRESS = 2048;

export interface SitemapContent {
  /** An index lists other sitemaps; any other sitemap lists pages. Markup that is neither (a page saying it was not found) is none. */
  kind: 'index' | 'pages' | 'none';
  /** The addresses it lists, as written (absolute, or not an address at all): checked by whoever reads them. */
  locs: string[];
  /** It lists more than MAX_SITEMAP_LOCS, or more than `max`. */
  cutShort: boolean;
}

/** The sitemaps a robots.txt names in its `Sitemap:` lines, in order, each once. */
export function sitemapsInRobots(text: string): string[] {
  const out = new Set<string>();
  for (const line of text.split(/\r\n?|\n/)) {
    const m = /^\s*sitemap\s*:\s*(\S+)/i.exec(line);
    if (m && m[1].length <= MAX_ADDRESS) out.add(m[1]);
    if (out.size >= 100) break;
  }
  return [...out];
}

/** The markup after its document type declaration, which can only come before the root element. */
function withoutProlog(text: string): string {
  const start = /^\s*<!DOCTYPE/i.exec(text);
  if (!start) return text;
  // An internal subset in brackets can hold ">" of its own.
  const bracket = text.indexOf('[', start[0].length);
  const close = text.indexOf('>', start[0].length);
  const end = bracket >= 0 && bracket < close ? text.indexOf('>', Math.max(close, text.indexOf(']', bracket))) : close;
  return end < 0 ? '' : text.slice(end + 1);
}

/**
 * The addresses a sitemap lists: each <url>'s or <sitemap>'s own <loc>, never an image's, video's or alternate's (whose
 * elements carry a prefix of their own). A sitemap written as plain text lists one address a line.
 */
export function parseSitemap(body: string, max = MAX_SITEMAP_LOCS): SitemapContent {
  const limit = Math.min(max, MAX_SITEMAP_LOCS);
  const xml = body.replace(/^﻿/, '');
  if (!/^\s*</.test(xml)) {
    const locs: string[] = [];
    let cutShort = false;
    for (const line of xml.split(/\r\n?|\n/)) {
      const t = line.trim();
      if (!/^https?:\/\//i.test(t) || t.length > MAX_ADDRESS) continue;
      if (locs.length >= limit) {
        cutShort = true;
        break;
      }
      locs.push(t);
    }
    // Text without a single address (a message saying the file is unavailable) is no sitemap.
    return { kind: locs.length ? 'pages' : 'none', locs, cutShort };
  }
  // Comments and declarations hold no element; CDATA is kept, as a <loc> can be written in one. Each is cut to the first
  // end after it, so the file is read once however many never end.
  const text = withoutProlog(xml.replace(/<!--[\s\S]*?(?:-->|$)/g, '').replace(/<\?[\s\S]*?(?:\?>|$)/g, ''));
  // The root element says which kind it is, and its prefix (if the sitemap's own namespace has one) is the one <loc> has.
  const root = /^\s*<\s*(?:([\w.-]+):)?(sitemapindex|urlset)(?=[\s>/])/i.exec(text);
  if (!root) return { kind: 'none', locs: [], cutShort: false };
  const kind = root[2].toLowerCase() === 'sitemapindex' ? 'index' : 'pages';
  const prefix = root[1] ? `${root[1]}:` : '';
  const name = `${prefix}loc`.replace(/[.-]/g, '\\$&');
  // One pass over the opening and closing <loc> tags alike, so a file of tags that never close is read in linear time.
  // Attributes are read a bounded way, so a tag that never closes cannot send each match on to the end of the file.
  const tags = new RegExp(`<(/?)${name}(?:\\s[^<>]{0,500})?>`, 'gi');
  const locs: string[] = [];
  let cutShort = false;
  let from = -1;
  for (const m of text.matchAll(tags)) {
    if (!m[1]) {
      from = m.index + m[0].length;
      continue;
    }
    if (from < 0) continue;
    const raw = m.index - from <= MAX_ADDRESS * 2 + 64 ? text.slice(from, m.index) : '';
    from = -1;
    // Character references are read outside CDATA only: inside it, text is as written.
    const loc = raw
      .split(/(<!\[CDATA\[[\s\S]*?\]\]>)/)
      .map((part) => (part.startsWith('<![CDATA[') ? part.slice(9, -3) : decodeEntities(part, true)))
      .join('')
      .trim();
    if (!loc || loc.length > MAX_ADDRESS) continue;
    if (locs.length >= limit) {
      cutShort = true;
      break;
    }
    locs.push(loc);
  }
  return { kind, locs, cutShort };
}
