/**
 * A blog or news feed read into records (#4557): RSS 2.0 (and 0.9x), RSS 1.0 (RDF) and Atom, each item as the same
 * shape whatever the feed was written in, and the feeds a website's page names in its head. The XML is read by the
 * import's own reader (posts-import/xml.ts): no entity is declared, expanded or fetched, and its size, nesting and
 * number of nodes are capped. Every address kept is a whole http(s) one: `javascript:`, `data:` and any other scheme
 * are dropped, in a record's own addresses and in the links and pictures of its text.
 */
import { createHash } from 'node:crypto';
import { decodeEntities } from '@shared/html-entities';
import { slugify } from '@shared/routes';
import { sourceUrlProblem } from '@shared/sources';
import { FEED_ITEMS, MAX_FEED_LINKS, type FeedFormat, type FeedLink, type FeedSlugFrom } from '@shared/feed-source';
import { parseXml, XmlError, type XmlElement, type XmlLimits } from '../posts-import/xml';

/** What a feed's XML may be: a feed of hundreds of long posts fits well inside. */
export const FEED_XML_LIMITS: XmlLimits = { maxChars: 16_000_000, maxDepth: 64, maxNodes: 500_000, doctype: 'skip-external' };

/** A feed's item, as every kind of feed is read. */
export interface FeedRecord {
  /** What the item is known by from sync to sync: its GUID (Atom's ID), else its link, else made from what it holds. */
  id: string;
  guid?: string;
  title: string;
  link?: string;
  /** ISO 8601, in the time zone the feed wrote it in. */
  published?: string;
  updated?: string;
  author?: string;
  /** Plain text. */
  summary?: string;
  /** HTML. */
  content?: string;
  categories: string[];
  image?: string;
  enclosure?: string;
  enclosureType?: string;
  /**
   * What a new entry's address is made from, as the settings say (its link's last step, its GUID, or its title). A
   * sync numbers it past any address already held when the entry is made, and never changes it after.
   */
  slug: string;
}

export interface ReadFeed {
  format: FeedFormat;
  title?: string;
  /** Its items, at most as many as were asked for: the first the feed lists, which a feed lists newest first. */
  records: FeedRecord[];
}

export class FeedError extends Error {}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const ATOM = 'http://www.w3.org/2005/Atom';
const ATOM03 = 'http://purl.org/atom/ns#';
const RSS1 = 'http://purl.org/rss/1.0/';
const RSS090 = 'http://my.netscape.com/rdf/simple/0.9/';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const CONTENT = 'http://purl.org/rss/1.0/modules/content/';
const DC = 'http://purl.org/dc/elements/1.1/';
const DCTERMS = 'http://purl.org/dc/terms/';
const MEDIA = 'http://search.yahoo.com/mrss/';
const ITUNES = 'http://www.itunes.com/dtds/podcast-1.0.dtd';

/** RSS 2.0 has no namespace; a few feeds put it in RSS 1.0's. */
const RSS_NS = ['', RSS1, RSS090] as const;
const ATOM_NS = [ATOM, ATOM03] as const;

/** An element with its namespace worked out, and the address its relative addresses are read against. */
interface Node {
  ns: string;
  local: string;
  /** Attributes by their local name (`about` for `rdf:about`), as an item's attributes are only ever read so. */
  attrs: Record<string, string>;
  children: Array<Node | string>;
  base: string;
}

function resolveBase(raw: string | undefined, base: string): string {
  if (!raw?.trim()) return base;
  try {
    return new URL(raw.trim(), base).href;
  } catch {
    return base;
  }
}

function named(el: XmlElement, scope: ReadonlyMap<string, string>, base: string): Node {
  let own: Map<string, string> | null = null;
  for (const [k, v] of Object.entries(el.attrs)) {
    if (k === 'xmlns') (own ??= new Map(scope)).set('', v);
    else if (k.startsWith('xmlns:')) (own ??= new Map(scope)).set(k.slice(6), v);
  }
  const s = own ?? scope;
  const colon = el.name.indexOf(':');
  const prefix = colon < 0 ? '' : el.name.slice(0, colon);
  // A prefix nothing declares is kept as itself, so it still never reads as another namespace's element.
  const ns = s.get(prefix) ?? (prefix ? `?${prefix}` : '');
  const attrs: Record<string, string> = {};
  for (const [k, v] of Object.entries(el.attrs)) {
    if (k === 'xmlns' || k.startsWith('xmlns:')) continue;
    const local = k.slice(k.indexOf(':') + 1);
    if (!Object.hasOwn(attrs, local) || !k.includes(':')) attrs[local] = v;
  }
  const xmlBase = el.attrs['xml:base'];
  const b = xmlBase !== undefined && s.get('xml') === XML_NS ? resolveBase(xmlBase, base) : base;
  return {
    ns,
    local: el.name.slice(colon + 1),
    attrs,
    base: b,
    children: el.children.map((c) => (typeof c === 'string' ? c : named(c, s, b)))
  };
}

const isNode = (c: Node | string): c is Node => typeof c !== 'string';
const kids = (n: Node | undefined, ns: readonly string[], local: string): Node[] =>
  n ? n.children.filter((c): c is Node => isNode(c) && c.local === local && ns.includes(c.ns)) : [];
const kid = (n: Node | undefined, ns: readonly string[], local: string): Node | undefined => kids(n, ns, local)[0];

function textIn(n: Node | undefined): string {
  if (!n) return '';
  let out = '';
  for (const c of n.children) out += typeof c === 'string' ? c : textIn(c);
  return out;
}
const kidText = (n: Node | undefined, ns: readonly string[], local: string): string => textIn(kid(n, ns, local)).trim();

// ---------------------------------------------------------------------------
// Addresses and text
// ---------------------------------------------------------------------------

/** Control characters and spaces a browser drops from an address before it reads its scheme. */
const URL_NOISE = /[\u0000- \u007f]/g;

/** A whole http(s) address from `raw` read against `base`, or undefined for anything else (`javascript:`, `data:`). */
export function webUrl(raw: string | undefined, base?: string): string | undefined {
  const t = raw?.trim();
  if (!t || t.length > 4096) return undefined;
  try {
    const u = new URL(t.replace(/[\t\n\r]/g, ''), base);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/** Whether an address in a post's text may stay: a web or mail address, or a place on its own page. */
function linkInText(raw: string, base: string): string | undefined {
  const t = raw.replace(URL_NOISE, '');
  if (!t) return undefined;
  if (t.startsWith('#')) return raw.trim();
  if (/^(?:mailto|tel):/i.test(t)) return raw.trim();
  return webUrl(raw, base);
}

const escapeAttr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const escapeText = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Attributes whose value is one address. */
const URL_ATTRS = new Set(['href', 'src', 'poster', 'cite', 'action', 'formaction', 'background', 'longdesc', 'data', 'xlink:href']);
/** Elements whose content never belongs in a post's text. */
const DROPPED_ELEMENTS = new Set(['script', 'noscript', 'template']);

interface Tag {
  name: string;
  attrs: Array<[string, string | null]>;
  selfClosing: boolean;
  /** Just past its `>`. */
  end: number;
}

/**
 * The start tag at `lt` (an HTML page's or a post's), read forward only: its name, and its attributes with their
 * values as written. Null when what is there is no start tag.
 */
function readTag(html: string, lt: number): Tag | null {
  const m = /^<([a-zA-Z][a-zA-Z0-9:_-]*)/.exec(html.slice(lt, lt + 80));
  if (!m) return null;
  const attrs: Array<[string, string | null]> = [];
  let j = lt + m[0].length;
  let selfClosing = false;
  const space = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';
  for (;;) {
    while (j < html.length && space(html[j])) j++;
    if (j >= html.length) return { name: m[1].toLowerCase(), attrs, selfClosing, end: html.length };
    if (html[j] === '>') {
      j++;
      break;
    }
    if (html.startsWith('/>', j)) {
      selfClosing = true;
      j += 2;
      break;
    }
    let k = j;
    while (k < html.length && !space(html[k]) && html[k] !== '=' && html[k] !== '>' && !html.startsWith('/>', k)) k++;
    if (k === j) {
      j++;
      continue;
    }
    const name = html.slice(j, k).toLowerCase();
    j = k;
    while (j < html.length && space(html[j])) j++;
    let value: string | null = null;
    if (html[j] === '=') {
      j++;
      while (j < html.length && space(html[j])) j++;
      const q = html[j];
      if (q === '"' || q === "'") {
        const close = html.indexOf(q, j + 1);
        value = html.slice(j + 1, close < 0 ? html.length : close);
        j = close < 0 ? html.length : close + 1;
      } else {
        let e = j;
        while (e < html.length && !space(html[e]) && html[e] !== '>') e++;
        value = html.slice(j, e);
        j = e;
      }
    }
    attrs.push([name, value]);
  }
  return { name: m[1].toLowerCase(), attrs, selfClosing, end: j };
}

/**
 * A post's HTML with every address it links or shows made whole against `base`, and none kept that is not a web,
 * mail or phone address or a place on the page (`javascript:`, `data:`), its scripts and event handlers dropped.
 * Everything else is left as written; the entry's text is then read from it as any HTML is.
 */
export function cleanHtml(html: string, base: string): string {
  let out = '';
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, lt);
    if (html.startsWith('<!--', lt)) {
      const e = html.indexOf('-->', lt + 4);
      i = e < 0 ? html.length : e + 3;
      continue;
    }
    const tag = readTag(html, lt);
    if (!tag) {
      out += '<';
      i = lt + 1;
      continue;
    }
    if (DROPPED_ELEMENTS.has(tag.name)) {
      if (tag.selfClosing) {
        i = tag.end;
        continue;
      }
      const close = html.toLowerCase().indexOf(`</${tag.name}`, tag.end);
      const gt = close < 0 ? -1 : html.indexOf('>', close);
      i = gt < 0 ? html.length : gt + 1;
      continue;
    }
    let rebuilt = `<${tag.name}`;
    for (const [name, value] of tag.attrs) {
      if (name.startsWith('on')) continue;
      if (value === null) {
        rebuilt += ` ${name}`;
        continue;
      }
      const decoded = decodeEntities(value);
      if (URL_ATTRS.has(name)) {
        const kept = linkInText(decoded, base);
        if (kept !== undefined) rebuilt += ` ${name}="${escapeAttr(kept)}"`;
        continue;
      }
      if (name === 'srcset') {
        const parts = decoded
          .split(',')
          .map((p) => p.trim())
          .filter(Boolean)
          .map((p) => {
            const [u, ...rest] = p.split(/\s+/);
            const w = webUrl(u, base);
            return w ? [w, ...rest].join(' ') : null;
          });
        if (parts.length && parts.every((p) => p !== null)) rebuilt += ` srcset="${escapeAttr(parts.join(', '))}"`;
        continue;
      }
      if (name === 'style' && /url\s*\(|expression\s*\(/i.test(decoded)) continue;
      rebuilt += ` ${name}="${escapeAttr(decoded)}"`;
    }
    out += `${rebuilt}${tag.selfClosing ? ' /' : ''}>`;
    i = tag.end;
  }
  return out;
}

/** Text written as HTML (an RSS description, an Atom `html` construct) as plain text, on one line. */
export function htmlAsText(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/** The first picture a post's HTML shows, as a whole web address. */
function firstPicture(html: string | undefined, base: string): string | undefined {
  if (!html) return undefined;
  let at = 0;
  for (let n = 0; n < 200; n++) {
    const lt = html.toLowerCase().indexOf('<img', at);
    if (lt < 0) return undefined;
    const tag = readTag(html, lt);
    if (tag?.name === 'img') {
      const src = tag.attrs.find(([k]) => k === 'src')?.[1];
      const url = src ? webUrl(decodeEntities(src), base) : undefined;
      if (url) return url;
    }
    at = lt + 4;
  }
  return undefined;
}

/** An XHTML element written back out as HTML, prefixes dropped. */
function xhtml(n: Node): string {
  // Each address against the base where it is written, which an element's own xml:base changes.
  const attrs = Object.entries(n.attrs)
    .map(([k, v]) => [k, URL_ATTRS.has(k) ? (linkInText(v, n.base) ?? null) : v] as const)
    .filter((a): a is readonly [string, string] => a[1] !== null)
    .map(([k, v]) => ` ${k}="${escapeAttr(v)}"`)
    .join('');
  const inner = n.children.map((c) => (typeof c === 'string' ? escapeText(c) : xhtml(c))).join('');
  return `<${n.local}${attrs}>${inner}</${n.local}>`;
}

/** Plain text as HTML: each run of lines between blank ones a paragraph. */
const textAsHtml = (t: string) =>
  t
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escapeText(p).replace(/\n/g, '<br>')}</p>`)
    .join('');

/** An Atom text construct (`title`, `summary`, `content`) as HTML, by its type. Undefined for out-of-line content. */
function atomHtml(n: Node | undefined): string | undefined {
  if (!n || n.attrs.src !== undefined) return undefined;
  const type = (n.attrs.type ?? 'text').toLowerCase();
  if (type === 'xhtml') {
    const div = n.children.find(isNode);
    return div ? div.children.map((c) => (typeof c === 'string' ? escapeText(c) : xhtml(c))).join('') : escapeText(textIn(n));
  }
  if (type === 'html' || type === 'text/html') return textIn(n);
  return textAsHtml(textIn(n));
}

/** An Atom text construct as plain text. */
function atomText(n: Node | undefined): string {
  if (!n) return '';
  const type = (n.attrs.type ?? 'text').toLowerCase();
  if (type === 'html' || type === 'text/html') return htmlAsText(textIn(n));
  return textIn(n).replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12
};
const ZONES: Record<string, string> = {
  GMT: '+00:00',
  UT: '+00:00',
  UTC: '+00:00',
  Z: '+00:00',
  EST: '-05:00',
  EDT: '-04:00',
  CST: '-06:00',
  CDT: '-05:00',
  MST: '-07:00',
  MDT: '-06:00',
  PST: '-08:00',
  PDT: '-07:00'
};
const pad = (n: number | string, w = 2) => String(n).padStart(w, '0');

/** Whether the day and time are ones the calendar and clock have. */
function real(y: number, mo: number, d: number, h: number, mi: number, s: number): boolean {
  if (mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59 || s > 60) return false;
  return d <= new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

/**
 * A feed's date (RFC 822 in RSS, RFC 3339 in Atom and Dublin Core) as ISO 8601, in the zone it was written in, so the
 * day an entry is dated is the one its author saw. Undefined for one that can't be read.
 */
export function feedDate(raw: string): string | undefined {
  const t = raw.trim();
  if (!t || t.length > 80) return undefined;
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(t);
  if (iso) {
    const [, y, mo, d, h = '00', mi = '00', s = '00', z] = iso;
    if (!real(+y, +mo, +d, +h, +mi, +s)) return undefined;
    const zone = !z || /^z$/i.test(z) ? '+00:00' : z.includes(':') ? z : `${z.slice(0, 3)}:${z.slice(3)}`;
    return `${y}-${mo}-${d}T${h}:${mi}:${s}${zone}`;
  }
  const rfc =
    /^(?:[A-Za-z]{2,9},?\s*)?(\d{1,2})\s+([A-Za-z]{3})[A-Za-z]*\.?\s+(\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?\s*([+-]\d{4}|[A-Za-z]{1,5})?/.exec(
      t
    );
  if (rfc) {
    const [, d, mon, yr, h = '0', mi = '0', s = '0', z] = rfc;
    const mo = MONTHS[mon.toLowerCase()];
    let y = +yr;
    if (yr.length === 2) y += y < 50 ? 2000 : 1900;
    if (!mo || !real(y, mo, +d, +h, +mi, +s)) return undefined;
    const zone = !z ? '+00:00' : /^[+-]/.test(z) ? `${z.slice(0, 3)}:${z.slice(3)}` : (ZONES[z.toUpperCase()] ?? '+00:00');
    return `${pad(y, 4)}-${pad(mo)}-${pad(d)}T${pad(h)}:${pad(mi)}:${pad(s)}${zone}`;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------

type Item = Omit<FeedRecord, 'slug' | 'id'> & { id?: string };

/** The categories an item is filed under, each once, in order. */
function unique(list: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    const t = raw.replace(/\s+/g, ' ').trim().slice(0, 200);
    if (t && !seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      out.push(t);
    }
  }
  return out.slice(0, 50);
}

/** RSS's `author` is an email address, with a name in brackets after it when it has one. */
function rssAuthor(raw: string): string {
  const t = raw.trim();
  const m = /^\S+@\S+\s*\((.+)\)$/.exec(t);
  return (m ? m[1] : t).trim();
}

/** Media RSS's pictures and files of an item, its groups' included. */
function mediaOf(item: Node): { image?: string; file?: { url: string; type?: string } } {
  const nodes = [item, ...kids(item, [MEDIA], 'group')];
  let image: string | undefined;
  let file: { url: string; type?: string } | undefined;
  for (const n of nodes) {
    for (const t of kids(n, [MEDIA], 'thumbnail')) image ??= webUrl(t.attrs.url, t.base);
    for (const c of kids(n, [MEDIA], 'content')) {
      const url = webUrl(c.attrs.url, c.base);
      if (!url) continue;
      const type = c.attrs.type;
      if (c.attrs.medium === 'image' || /^image\//i.test(type ?? '')) image ??= url;
      else file ??= { url, ...(type ? { type } : {}) };
      for (const t of kids(c, [MEDIA], 'thumbnail')) image ??= webUrl(t.attrs.url, t.base);
    }
  }
  return { image, file };
}

function rssItem(item: Node, rdf: boolean): Item {
  const base = item.base;
  const guidNode = kid(item, RSS_NS, 'guid');
  const guid = textIn(guidNode).trim() || (rdf ? item.attrs.about?.trim() : undefined) || undefined;
  const permalink = guidNode && guidNode.attrs.isPermaLink?.toLowerCase() !== 'false' ? webUrl(guid, base) : undefined;
  const link = webUrl(kidText(item, RSS_NS, 'link'), base) ?? permalink ?? webUrl(kidText(item, [ATOM], 'link'), base);
  const description = kidText(item, RSS_NS, 'description');
  const encoded = kidText(item, [CONTENT], 'encoded');
  const html = encoded || description;
  const published = feedDate(kidText(item, RSS_NS, 'pubDate')) ?? feedDate(kidText(item, [DC], 'date'));
  const updated = feedDate(kidText(item, [ATOM], 'updated')) ?? feedDate(kidText(item, [DCTERMS], 'modified'));
  const author =
    kidText(item, [DC], 'creator') || rssAuthor(kidText(item, RSS_NS, 'author')) || kidText(item, [ITUNES], 'author') || undefined;
  const summary =
    htmlAsText(encoded ? description : '') ||
    kidText(item, [ITUNES], 'summary') ||
    kidText(item, [ITUNES], 'subtitle') ||
    htmlAsText(description);
  const media = mediaOf(item);
  const enclosures = kids(item, RSS_NS, 'enclosure')
    .map((e) => ({ url: webUrl(e.attrs.url, e.base), type: e.attrs.type?.trim() || undefined }))
    .filter((e): e is { url: string; type: string | undefined } => !!e.url);
  const picture = enclosures.find((e) => /^image\//i.test(e.type ?? ''));
  // A picture sent as the item's enclosure is its picture, and still its enclosure.
  const file =
    enclosures.find((e) => e !== picture) ?? picture ?? (media.file ? { url: media.file.url, type: media.file.type } : undefined);
  const itunesImage = kids(item, [ITUNES], 'image')
    .map((n) => webUrl(n.attrs.href, n.base))
    .find(Boolean);
  const title = decodeEntities(kidText(item, RSS_NS, 'title'))
    .replace(/\s+/g, ' ')
    .trim();
  return {
    ...(guid ? { guid: guid.slice(0, 2048) } : {}),
    title,
    ...(link ? { link } : {}),
    ...(published ? { published } : {}),
    ...(updated ? { updated } : {}),
    ...(author ? { author: author.replace(/\s+/g, ' ').trim() } : {}),
    ...(summary ? { summary: summary.slice(0, 2000) } : {}),
    ...(html ? { content: cleanHtml(html, link ?? base) } : {}),
    categories: unique([...kids(item, RSS_NS, 'category').map(textIn), ...kids(item, [DC], 'subject').map(textIn)]),
    ...withImage(media.image ?? picture?.url ?? itunesImage ?? firstPicture(html, link ?? base)),
    ...(file ? { enclosure: file.url, ...(file.type ? { enclosureType: file.type.slice(0, 200) } : {}) } : {})
  };
}

const withImage = (image: string | undefined) => (image ? { image } : {});

function atomItem(entry: Node, feedAuthor: string | undefined): Item {
  const links = kids(entry, ATOM_NS, 'link');
  const rel = (l: Node) => (l.attrs.rel ?? 'alternate').toLowerCase();
  const alternates = links.filter((l) => rel(l) === 'alternate');
  const pageLink = alternates.find((l) => /html/i.test(l.attrs.type ?? 'text/html')) ?? alternates[0];
  const link = pageLink ? webUrl(pageLink.attrs.href, pageLink.base) : undefined;
  const enclosures = links
    .filter((l) => rel(l) === 'enclosure')
    .map((l) => ({ url: webUrl(l.attrs.href, l.base), type: l.attrs.type?.trim() || undefined }))
    .filter((e): e is { url: string; type: string | undefined } => !!e.url);
  const picture = enclosures.find((e) => /^image\//i.test(e.type ?? ''));
  const media = mediaOf(entry);
  const file =
    enclosures.find((e) => e !== picture) ?? picture ?? (media.file ? { url: media.file.url, type: media.file.type } : undefined);
  const guid = kidText(entry, ATOM_NS, 'id') || undefined;
  const contentNode = kid(entry, ATOM_NS, 'content');
  const summaryNode = kid(entry, ATOM_NS, 'summary');
  const html = atomHtml(contentNode) ?? atomHtml(summaryNode);
  const base = contentNode?.base ?? entry.base;
  const published = feedDate(kidText(entry, ATOM_NS, 'published')) ?? feedDate(kidText(entry, ATOM_NS, 'issued'));
  const updated = feedDate(kidText(entry, ATOM_NS, 'updated')) ?? feedDate(kidText(entry, ATOM_NS, 'modified'));
  const author =
    kids(entry, ATOM_NS, 'author')
      .map((a) => kidText(a, ATOM_NS, 'name'))
      .find(Boolean) ?? feedAuthor;
  const summary = atomText(summaryNode) || (contentNode && !summaryNode ? htmlAsText(html ?? '') : '');
  return {
    ...(guid ? { guid: guid.slice(0, 2048) } : {}),
    title: atomText(kid(entry, ATOM_NS, 'title')),
    ...(link ? { link } : {}),
    ...(published ? { published } : {}),
    ...(updated ? { updated } : {}),
    ...(author ? { author: author.replace(/\s+/g, ' ').trim() } : {}),
    ...(summary ? { summary: summary.slice(0, 2000) } : {}),
    ...(html ? { content: cleanHtml(html, base) } : {}),
    categories: unique(kids(entry, ATOM_NS, 'category').map((c) => c.attrs.label || c.attrs.term || '')),
    ...withImage(media.image ?? picture?.url ?? firstPicture(html, base)),
    ...(file ? { enclosure: file.url, ...(file.type ? { enclosureType: file.type.slice(0, 200) } : {}) } : {})
  };
}

// ---------------------------------------------------------------------------
// Slugs
// ---------------------------------------------------------------------------

/** A web address's last named step ("/2026/05/my-post.html" is "my-post"), as an address would spell it. */
function lastStep(url: string): string {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return '';
  }
  const steps = path.split('/').filter(Boolean);
  for (let k = steps.length - 1; k >= 0; k--) {
    let step = steps[k];
    try {
      step = decodeURIComponent(step);
    } catch {
      // Kept as written.
    }
    const slug = slugify(step.replace(/\.(?:s?html?|php|aspx?|jsp|xml)$/i, ''));
    // A step of digits alone (WordPress's ?p=12 page, a date's day) says nothing of the post.
    if (slug && !/^\d+$/.test(slug)) return slug;
  }
  return '';
}

function slugOf(r: Item, from: FeedSlugFrom): string {
  const fromGuid = (g: string | undefined) => (g ? (webUrl(g) ? lastStep(g) : slugify(g)) : '');
  const made = from === 'link' ? lastStep(r.link ?? '') : from === 'guid' ? fromGuid(r.guid) : '';
  return made || slugify(r.title) || 'entry';
}

// ---------------------------------------------------------------------------
// Feeds
// ---------------------------------------------------------------------------

/** What an item is known by when it has no GUID or link: made from its title and date. */
const madeId = (r: Item) =>
  `feed:${createHash('sha256')
    .update(JSON.stringify([r.title, r.published ?? r.updated ?? '', r.summary?.slice(0, 200) ?? '']))
    .digest('hex')
    .slice(0, 32)}`;

/** The name of a document's root element, past its declaration, comments, processing instructions and DTD. */
function rootName(text: string): string | null {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const end = Math.min(text.length, 65_536);
  while (i < end) {
    const lt = text.indexOf('<', i);
    if (lt < 0 || lt >= end) return null;
    if (text.startsWith('<!--', lt)) {
      const e = text.indexOf('-->', lt + 4);
      if (e < 0) return null;
      i = e + 3;
    } else if (text.startsWith('<?', lt)) {
      const e = text.indexOf('?>', lt + 2);
      if (e < 0) return null;
      i = e + 2;
    } else if (text.startsWith('<!', lt)) {
      const e = text.indexOf('>', lt + 2);
      if (e < 0) return null;
      i = e + 1;
    } else {
      const m = /^<([A-Za-z_][\w.-]*:)?([A-Za-z_][\w.-]*)/.exec(text.slice(lt, lt + 200));
      return m ? m[2] : null;
    }
  }
  return null;
}

/** Whether `text` is an RSS, RDF or Atom document by its root element (not by anything a comment holds). */
export function looksLikeFeed(text: string): boolean {
  const root = rootName(text);
  return root === 'rss' || root === 'RDF' || root === 'feed';
}

/**
 * A feed's text as records, from `url` (where it was read, which its relative addresses are read against): the first
 * `maxItems` items it lists, each once. Throws FeedError, saying why, for anything that is not an RSS, RDF or Atom
 * feed, a channel-less RSS document included: a feed with no items is read as having none, so every entry would go.
 */
export function readFeed(text: string, url: string, opts: { maxItems?: number; slugFrom?: FeedSlugFrom } = {}): ReadFeed {
  let doc: XmlElement;
  try {
    doc = parseXml(text, FEED_XML_LIMITS);
  } catch (e) {
    if (e instanceof XmlError) throw new FeedError(`its feed can’t be read: ${e.message.replace(/\.$/, '')}`);
    throw e;
  }
  const root = named(doc, new Map([['xml', XML_NS]]), url);
  let format: FeedFormat;
  let title: string | undefined;
  let nodes: Node[];
  let read: (n: Node) => Item;
  if (root.local === 'rss' && (RSS_NS as readonly string[]).includes(root.ns)) {
    format = 'rss';
    const channel = kid(root, RSS_NS, 'channel');
    if (!channel) throw new FeedError('its RSS feed has no channel, so its items can’t be read');
    title = kidText(channel, RSS_NS, 'title') || undefined;
    // RSS 0.91 and some 2.0 feeds put their items beside the channel rather than in it.
    nodes = [...kids(channel, RSS_NS, 'item'), ...kids(root, RSS_NS, 'item')];
    read = (n) => rssItem(n, false);
  } else if (root.local === 'RDF' && root.ns === RDF) {
    format = 'rdf';
    const channel = kid(root, [RSS1, RSS090], 'channel');
    if (!channel) throw new FeedError('its RSS feed has no channel, so its items can’t be read');
    title = kidText(channel, [RSS1, RSS090], 'title') || undefined;
    nodes = kids(root, [RSS1, RSS090], 'item');
    read = (n) => rssItem(n, true);
  } else if (root.local === 'feed' && (ATOM_NS as readonly string[]).includes(root.ns)) {
    format = 'atom';
    title = atomText(kid(root, ATOM_NS, 'title')) || undefined;
    const feedAuthor = kids(root, ATOM_NS, 'author')
      .map((a) => kidText(a, ATOM_NS, 'name'))
      .find(Boolean);
    nodes = kids(root, ATOM_NS, 'entry');
    read = (n) => atomItem(n, feedAuthor);
  } else throw new FeedError('the address sent XML that isn’t an RSS or Atom feed');

  const max = Math.min(Math.max(opts.maxItems ?? FEED_ITEMS.default, FEED_ITEMS.min), FEED_ITEMS.max);
  const from = opts.slugFrom ?? 'link';
  // The first the feed lists, each once, read no further than that: a feed lists its newest first. Each is known by
  // its GUID, else its link, else what it holds; a second of the same is the feed repeating itself.
  const seen = new Set<string>();
  const records: FeedRecord[] = [];
  for (const n of nodes) {
    if (records.length >= max) break;
    const r = read(n);
    const titled = r.title ? r : { ...r, title: r.summary ? r.summary.slice(0, 80) : (r.link ?? r.published ?? 'Untitled') };
    const id = r.guid || r.link || madeId(titled);
    if (seen.has(id)) continue;
    seen.add(id);
    records.push({ ...titled, id, slug: slugOf(titled, from) });
  }
  return { format, ...(title ? { title: title.slice(0, 200) } : {}), records };
}

// ---------------------------------------------------------------------------
// A website's feeds
// ---------------------------------------------------------------------------

const FEED_TYPES: Record<string, FeedFormat> = {
  'application/rss+xml': 'rss',
  'application/atom+xml': 'atom',
  'application/rdf+xml': 'rdf',
  'application/x.atom+xml': 'atom',
  'application/x-atom+xml': 'atom'
};

/** An address as a source's settings may keep it (sourceUrlProblem), its `#` part, which no server reads, left off. */
function savable(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const u = new URL(url);
  u.hash = '';
  return sourceUrlProblem(u.href) ? undefined : u.href;
}

/**
 * The feeds a web page names in `<link rel="alternate">` with an RSS, Atom or RDF type, each once, in the order it
 * names them, read against its `<base>` when it has one.
 */
export function discoverFeeds(html: string, pageUrl: string): FeedLink[] {
  const out: FeedLink[] = [];
  const seen = new Set<string>();
  let base = pageUrl;
  let baseSet = false;
  let at = 0;
  const lower = html.toLowerCase();
  for (let n = 0; n < 20_000 && out.length < MAX_FEED_LINKS; n++) {
    const lt = lower.indexOf('<', at);
    if (lt < 0) break;
    if (lower.startsWith('<!--', lt)) {
      const e = lower.indexOf('-->', lt + 4);
      at = e < 0 ? html.length : e + 3;
      continue;
    }
    if (lower.startsWith('<script', lt) || lower.startsWith('<style', lt)) {
      const name = lower.startsWith('<script', lt) ? 'script' : 'style';
      const close = lower.indexOf(`</${name}`, lt + 1);
      at = close < 0 ? html.length : close + 2;
      continue;
    }
    if (lower.startsWith('</head', lt) || lower.startsWith('<body', lt)) break;
    const tag = lower.startsWith('<link', lt) || lower.startsWith('<base', lt) ? readTag(html, lt) : null;
    at = tag ? tag.end : lt + 1;
    if (!tag) continue;
    const attr = (k: string) => {
      const v = tag.attrs.find(([name]) => name === k)?.[1];
      return v === null || v === undefined ? undefined : decodeEntities(v).trim();
    };
    if (tag.name === 'base') {
      const href = baseSet ? undefined : webUrl(attr('href'), pageUrl);
      if (href) {
        base = href;
        baseSet = true;
      }
      continue;
    }
    if (tag.name !== 'link') continue;
    const rels = (attr('rel') ?? '').toLowerCase().split(/\s+/);
    const format = FEED_TYPES[(attr('type') ?? '').toLowerCase().split(';')[0].trim()];
    if (!rels.includes('alternate') || !format) continue;
    const url = savable(webUrl(attr('href'), base));
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const title = attr('title')?.replace(/\s+/g, ' ').slice(0, 200);
    out.push({ url, format, ...(title ? { title } : {}) });
  }
  return out;
}
