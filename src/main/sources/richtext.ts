/**
 * A source's formatted text as an entry's text: Contentful's Rich Text document, and the HTML that WordPress and
 * others send. A picture inside the text keeps its place as an image block naming its web address (see TEXT_IMAGE),
 * which a sync brings into the library; anything an entry's text cannot hold is left out (tables become lines). A link
 * whose address cannot be kept keeps its words, and is counted so the author is told (LinkRead).
 */
import type { LinkValue, RichBlock, RichImageBlock, RichListBlock, RichSpan, RichText } from '@shared/types';
import { cleanBlocks, cleanSpans, isListStart, isTelephone, localPlaceId, MAX_LIST_DEPTH } from '@shared/richtext';
import { emptyReport, htmlToRichText } from '@shared/html-reader';
import { markdownToHtml } from '@shared/markdown-html';
import { derivedImageId, TEXT_IMAGE, textImageAsset, unavailableTextImage, unreadableImageId, unsignedText } from './protocol';

type CfNode = { nodeType?: unknown; value?: unknown; marks?: unknown; data?: unknown; content?: unknown };

/**
 * How a record's formatted text is read: the address of the page it was shown on, which its relative links are read
 * from (a WordPress post's own), and how many links it had whose address an entry cannot keep.
 */
export interface LinkRead {
  base?: string;
  dropped: number;
  /** How many struck-through passages its HTML had, each written in words (#6241, ReadHtmlOptions.struckInWords). */
  struck?: number;
  /**
   * Whether the text being read is the entry's own, which keeps the IDs its HTML gave its headings, footnotes and other
   * places (#6187), so links to them can go there once the collection is detached. A field's text keeps none: a list
   * can show it many times on one page.
   */
  places?: boolean;
}

/** The longest address a relative link becomes, as the longest a source's own may be: a long page's sections are not read. */
const MAX_RESOLVED = 2048;
/** A web address as a link holds it (engine/values.ts normalizeLink): anything else would stop the whole sync. */
const URL_RE = /^https?:\/\/[^\s<>"]+$/i;
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

/**
 * A page's own address that relative links can be read from: a whole http(s) address, without the name and password
 * the server may have been asked with (never one its links gave a reader), or undefined.
 */
export function linkBase(v: unknown): string | undefined {
  if (typeof v !== 'string' || !/^https?:\/\//i.test(v.trim())) return undefined;
  try {
    const u = new URL(v.trim());
    if (!/^https?:$/.test(u.protocol)) return undefined;
    u.username = '';
    u.password = '';
    return u.href;
  } catch {
    return undefined;
  }
}

/**
 * An http(s) address a browser can go to, read from `base` when it is relative: a whole one as it is written, unless it
 * has spaces or quotes in it, which a link holds as a browser reads them. Else null: one a link cannot hold as it is.
 */
function webAddress(t: string, base?: string): string | null {
  let u: URL;
  try {
    u = new URL(t, base);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;
  if (!base && URL_RE.test(t)) return t;
  return URL_RE.test(u.href) && (!base || u.href.length <= MAX_RESOLVED) ? u.href : null;
}

/**
 * A web address a link can keep: http(s), mail or a telephone number, never script. A relative one (`/visit/`,
 * `../calendar/`, `#quiet-hours`, `?p=12`, `//host/x`) goes where it went from `base`, the page it was shown on, a
 * section included: while the source is the original, links go to it (detaching can bring them here, shared/source-links.ts).
 */
export function externalLink(href: unknown, newTab = false, base?: string): LinkValue | null {
  if (typeof href !== 'string') return null;
  const t = href.trim();
  const tab = newTab ? { newTab: true } : {};
  if (/^https?:\/\//i.test(t)) {
    const url = webAddress(t);
    return url ? { type: 'url', target: url, ...tab } : null;
  }
  // As a link holds them, or not at all: one that is no address would stop the whole sync.
  if (/^mailto:/i.test(t)) return EMAIL_RE.test(t.slice(7).trim()) ? { type: 'email', target: t.slice(7) } : null;
  if (/^tel:/i.test(t)) return isTelephone(t.slice(4).trim()) ? { type: 'tel', target: t.slice(4) } : null;
  // Any other way of going somewhere (script, data, a file) is never kept, nor a link to nowhere.
  if (!t || !base || /^[a-z][a-z0-9+.-]*:/i.test(t)) return null;
  const url = webAddress(t, base);
  return url ? { type: 'url', target: url, ...tab } : null;
}

const MAX_DEPTH = 64;

/** The runs of text inside a Contentful node, marks and links kept. */
function cfSpans(node: CfNode, read: LinkRead, depth = 0, link?: LinkValue): RichSpan[] {
  if (!node || typeof node !== 'object' || depth > MAX_DEPTH) return [];
  if (node.nodeType === 'text') {
    if (typeof node.value !== 'string' || !node.value) return [];
    const marks = Array.isArray(node.marks) ? node.marks.map((m) => (m as { type?: unknown })?.type) : [];
    return [
      {
        text: node.value,
        ...(marks.includes('bold') ? { strong: true } : {}),
        ...(marks.includes('italic') ? { em: true } : {}),
        ...(link ? { link } : {})
      }
    ];
  }
  let here = link;
  if (node.nodeType === 'hyperlink') {
    const own = externalLink((node.data as { uri?: unknown } | undefined)?.uri, false, read.base);
    if (own) here = own;
    else read.dropped++;
    // Another entry or file of the space's: nowhere on the site.
  } else if (node.nodeType === 'entry-hyperlink' || node.nodeType === 'asset-hyperlink' || node.nodeType === 'resource-hyperlink')
    read.dropped++;
  const kids = Array.isArray(node.content) ? (node.content as CfNode[]) : [];
  const out: RichSpan[] = [];
  for (const k of kids) {
    // A paragraph inside a list item or a quote: its own line, joined with a space.
    if (out.length && k && typeof k === 'object' && (k.nodeType === 'paragraph' || String(k.nodeType).startsWith('heading-')))
      out.push({ text: ' ' });
    out.push(...cfSpans(k, read, depth + 1, here));
  }
  return out;
}

const HEADINGS: Record<string, 'h2' | 'h3' | 'h4'> = {
  'heading-1': 'h2',
  'heading-2': 'h2',
  'heading-3': 'h3',
  'heading-4': 'h4',
  'heading-5': 'h4',
  'heading-6': 'h4'
};

/** The items of a Contentful list, a nested list's items following their parent's. */
function cfListItems(list: CfNode, depth: number, read: LinkRead): RichSpan[][] {
  const items: RichSpan[][] = [];
  for (const item of Array.isArray(list.content) ? (list.content as CfNode[]) : []) {
    if (!item || typeof item !== 'object' || item.nodeType !== 'list-item') continue;
    const own: CfNode[] = [];
    const nested: CfNode[] = [];
    for (const k of Array.isArray(item.content) ? (item.content as CfNode[]) : [])
      (k?.nodeType === 'ordered-list' || k?.nodeType === 'unordered-list' ? nested : own).push(k);
    const spans = cleanSpans(cfSpans({ content: own }, read, depth + 1));
    if (spans.length) items.push(spans);
    for (const n of nested) if (depth < MAX_DEPTH) items.push(...cfListItems(n, depth + 1, read));
  }
  return items;
}

/** An ID as Contentful gives its entries and assets. */
const CONTENTFUL_ID = /^[A-Za-z0-9._-]{1,64}$/;

/** Whether `v` is a Contentful asset, published or not: an asset with its ID, or a link to one. */
export function isContentfulAsset(v: unknown): boolean {
  const sys =
    v && typeof v === 'object' && !Array.isArray(v) ? (v as { sys?: { type?: unknown; linkType?: unknown; id?: unknown } }).sys : undefined;
  return (
    !!sys &&
    typeof sys === 'object' &&
    typeof sys.id === 'string' &&
    CONTENTFUL_ID.test(sys.id) &&
    (sys.type === 'Asset' || (sys.type === 'Link' && sys.linkType === 'Asset'))
  );
}

/**
 * Who a Contentful asset is, as a picture (`contentful:` and its ID), when it is one Contentful names but gives no file
 * for (#5661): a link the Delivery API could not resolve (an asset in draft, or unpublished, while entries still use
 * it), or an asset whose file has no address (an upload never finished). Undefined for anything else, an asset with a
 * file included, and one that says it is no picture.
 */
export function unavailableContentfulAsset(v: unknown): string | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const { sys, fields } = v as { sys?: { type?: unknown; linkType?: unknown; id?: unknown }; fields?: unknown };
  // Contentful's IDs are letters, digits, dots, dashes and underscores: anything else is no asset of its own.
  if (!sys || typeof sys !== 'object' || typeof sys.id !== 'string' || !CONTENTFUL_ID.test(sys.id)) return undefined;
  if (sys.type === 'Link') return sys.linkType === 'Asset' ? `contentful:${sys.id}` : undefined;
  if (sys.type !== 'Asset') return undefined;
  const file = fields && typeof fields === 'object' ? (fields as { file?: unknown }).file : undefined;
  const f = file && typeof file === 'object' && !Array.isArray(file) ? (file as { url?: unknown; contentType?: unknown }) : {};
  if (typeof f.url === 'string' && f.url.trim()) return undefined;
  if (typeof f.contentType === 'string' && !f.contentType.startsWith('image/')) return undefined;
  return `contentful:${sys.id}`;
}

/**
 * A Contentful Rich Text document as an entry's text. Anything that is no document (a plain string a field holds
 * instead) is read as paragraphs of plain text.
 */
export function contentfulRichText(doc: unknown, read: LinkRead = { dropped: 0 }): RichText {
  if (typeof doc === 'string') return plainRichText(doc);
  if (!doc || typeof doc !== 'object' || (doc as CfNode).nodeType !== 'document') return [];
  const blocks: RichBlock[] = [];
  const walk = (nodes: unknown, depth: number) => {
    if (!Array.isArray(nodes) || depth > MAX_DEPTH) return;
    for (const n of nodes as CfNode[]) {
      if (!n || typeof n !== 'object') continue;
      const type = String(n.nodeType);
      if (type === 'paragraph') blocks.push({ type: 'p', spans: cleanSpans(cfSpans(n, read, depth)) });
      else if (Object.hasOwn(HEADINGS, type)) blocks.push({ type: HEADINGS[type], spans: cleanSpans(cfSpans(n, read, depth)) });
      else if (type === 'blockquote') blocks.push({ type: 'blockquote', spans: cleanSpans(cfSpans(n, read, depth)) });
      else if (type === 'unordered-list' || type === 'ordered-list')
        // A list of its own, though another comes right before it.
        blocks.push(
          type === 'ordered-list'
            ? { type: 'ol', items: cfListItems(n, depth, read), start: 1 }
            : { type: 'ul', items: cfListItems(n, depth, read) }
        );
      else if (type === 'table') {
        // Each row a line, its cells one after another.
        for (const row of Array.isArray(n.content) ? (n.content as CfNode[]) : []) {
          const cells = (Array.isArray(row?.content) ? (row.content as CfNode[]) : []).map((c) => cleanSpans(cfSpans(c, read, depth + 1)));
          const spans = cells.flatMap((c, i) => (i ? [{ text: ' · ' }, ...c] : c));
          if (spans.length) blocks.push({ type: 'p', spans: cleanSpans(spans) });
        }
      } else if (type === 'embedded-asset-block') {
        // A picture the reply includes, at its place in the text; it is brought into the library as a sync goes.
        const asset = (n.data as { target?: unknown } | undefined)?.target as
          { fields?: { file?: { url?: unknown; contentType?: unknown }; description?: unknown; title?: unknown } } | undefined;
        const url = typeof asset?.fields?.file?.url === 'string' ? asset.fields.file.url.replace(/^\/\//, 'https://') : '';
        const isImage = asset?.fields?.file?.contentType === undefined || String(asset.fields.file.contentType).startsWith('image/');
        const alt = [asset?.fields?.description, asset?.fields?.title].find((t): t is string => typeof t === 'string' && !!t.trim()) ?? '';
        if (/^https?:\/\//i.test(url) && isImage) blocks.push({ type: 'image', assetId: `${TEXT_IMAGE}${url}`, alt });
        else {
          // One Contentful names but gives no file for (#5661) keeps its place, so the sync leaves it out and says so.
          const gone = url.trim() ? undefined : unavailableContentfulAsset(asset);
          if (gone) blocks.push({ type: 'image', assetId: unavailableTextImage(gone), alt: '' });
        }
      } else if (type === 'embedded-entry-block' || type === 'hr') continue;
      else walk(n.content, depth + 1);
    }
  };
  walk((doc as CfNode).content, 0);
  return cleanBlocks(blocks.filter((b) => !('spans' in b) || b.spans.length));
}

/** Plain text as paragraphs, one per blank-line-separated run. */
export function plainRichText(text: string): RichText {
  return cleanBlocks(
    text
      .split(/\n\s*\n/)
      .map((p) => p.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .map((p) => ({ type: 'p' as const, spans: [{ text: p }] }))
  );
}

/** HTML (a WordPress post's rendered content) as an entry's text: its pictures on the web where they are, and web links. */
export function htmlRichText(html: unknown, read: LinkRead = { dropped: 0 }): RichText {
  if (typeof html !== 'string' || !html.trim()) return [];
  const report = emptyReport();
  const blocks = htmlToRichText(
    html,
    {
      image: (img) => {
        const src = img.src.trim().replace(/^\/\//, 'https://');
        return /^https?:\/\//i.test(src) && src.length <= 4096 ? `${TEXT_IMAGE}${src}` : null;
      },
      link: (href, newTab) => externalLink(href, newTab, read.base),
      // A sync fails on a picture it can't fetch: one in a table, never brought before, stays out so it can't.
      tablePictures: false,
      // An entry's text has no strikethrough: a withdrawn price written as ordinary text would read as current (#6241).
      struckInWords: true,
      ...(read.places ? { placeId: localPlaceId } : {})
    },
    report
  );
  read.dropped += report.droppedLinks;
  if (report.struck) read.struck = (read.struck ?? 0) + report.struck;
  return blocks;
}

/** Markdown (Strapi's classic rich text) as an entry's text. */
export function markdownRichText(md: unknown, read: LinkRead = { dropped: 0 }): RichText {
  if (typeof md !== 'string' || !md.trim()) return [];
  return htmlRichText(markdownToHtml(md), read);
}

/** A number a source sent as it is, or 0 for anything else (an object with no usable `toString` would throw in `Number`). */
function sourceNumber(v: unknown): number {
  try {
    return Number(v);
  } catch {
    return 0;
  }
}

/** What a source sent as text, or '' for anything `String` cannot read (an object with no usable `toString`). */
export function sourceText(v: unknown): string {
  try {
    return String(v);
  } catch {
    return '';
  }
}

/**
 * Text as one line, cut to `max` characters at a word where it can be, and never inside a character. A signed web
 * address in it loses its signature first (#5364): a cut could otherwise leave half a signature no longer known as one.
 */
export function oneLine(v: string, max: number): string {
  const t = unsignedText(v).replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  let cut = '';
  for (const ch of t) {
    if (cut.length + ch.length > max - 1) break;
    cut += ch;
  }
  return `${cut.slice(0, cut.lastIndexOf(' ') > max / 2 ? cut.lastIndexOf(' ') : cut.length).trimEnd()}…`;
}

/** A picture's web address in a block, as a link to the file: `//host/x` read as https. */
const pictureAddress = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const t = v.trim().replace(/^\/\//, 'https://');
  return /^https?:\/\//i.test(t) && t.length <= 4096 ? t : undefined;
};

type PtNode = {
  _type?: unknown;
  _key?: unknown;
  style?: unknown;
  listItem?: unknown;
  level?: unknown;
  children?: unknown;
  markDefs?: unknown;
  text?: unknown;
  marks?: unknown;
};

/** Whether a Portable Text block is one an entry's text reads: words, a block of code, or a picture with its asset. */
const ptRead = (b: unknown): boolean => {
  const o = b as { _type?: unknown; asset?: unknown };
  return o._type === 'block' || o._type === 'code' || (o._type === 'image' && !!o.asset && typeof o.asset === 'object');
};

/**
 * Whether a value is Sanity's Portable Text: a list of blocks, each with a `_type`, at least one of them a kind an
 * entry's text reads (any of them, when `given`: the source says it is, so blocks of its own kinds alone are one).
 */
export const isPortableText = (v: unknown, given = false): boolean =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.every((b) => !!b && typeof b === 'object' && !Array.isArray(b) && typeof (b as PtNode)._type === 'string') &&
  (given || v.some(ptRead));

/** Whether a value is Strapi 5's Blocks: a list of nodes, each with a `type`, every one a kind Blocks has. */
export const isStrapiBlocks = (v: unknown): boolean =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.every(
    (b) =>
      !!b &&
      typeof b === 'object' &&
      STRAPI_BLOCKS.has(sourceText((b as { type?: unknown }).type)) &&
      Array.isArray((b as { children?: unknown }).children)
  );

/** Whether a Portable Text annotation goes somewhere: a web link, or a link to another document (`internalLink`, a reference). */
const isPtLink = (def: { _type?: unknown; href?: unknown; reference?: unknown }): boolean =>
  def._type === 'link' || def.href !== undefined || def.reference !== undefined || /link/i.test(sourceText(def._type));

export const PT_HEADINGS: Record<string, 'h2' | 'h3' | 'h4'> = { h1: 'h2', h2: 'h2', h3: 'h3', h4: 'h4', h5: 'h4', h6: 'h4' };

/**
 * Sanity's Portable Text as an entry's text: its blocks of words with their bold, italic, code and web links (a link to
 * another document of the dataset keeps its words), its lists by their level, and its pictures where the query gave
 * their address (`asset->url`, or `asset.url`); a picture named only by its asset's ID cannot be fetched and is left
 * out, as is any block of the author's own kind. A code block (Sanity's code input) keeps its code.
 */
export function portableText(value: unknown, read: LinkRead = { dropped: 0 }): RichText {
  if (!Array.isArray(value)) return [];
  const blocks: RichBlock[] = [];
  for (const b of value as PtNode[]) {
    if (!b || typeof b !== 'object') continue;
    if (b._type === 'block') {
      const defs = new Map<string, { _type?: unknown; href?: unknown; reference?: unknown }>();
      for (const d of Array.isArray(b.markDefs)
        ? (b.markDefs as Array<{ _key?: unknown; _type?: unknown; href?: unknown; reference?: unknown }>)
        : [])
        if (d && typeof d._key === 'string') defs.set(d._key, d);
      // A link that cannot be kept is counted once, however many runs of text it marks one after another; an
      // annotation that is no link (a highlight, a comment) is no link to count.
      const spans: RichSpan[] = [];
      let dropping = new Set<string>();
      for (const c of Array.isArray(b.children) ? (b.children as PtNode[]) : []) {
        if (!c || typeof c !== 'object' || typeof c.text !== 'string' || !c.text) continue;
        const marks = Array.isArray(c.marks) ? c.marks.filter((m): m is string => typeof m === 'string') : [];
        let link: LinkValue | undefined;
        const dropped = new Set<string>();
        for (const m of marks) {
          const def = defs.get(m);
          if (!def || !isPtLink(def)) continue;
          const own = def._type === 'link' ? externalLink(def.href, false, read.base) : null;
          if (own) link = own;
          else {
            dropped.add(m);
            if (!dropping.has(m)) read.dropped++;
          }
        }
        dropping = dropped;
        spans.push({
          text: c.text,
          ...(marks.includes('strong') ? { strong: true } : {}),
          ...(marks.includes('em') ? { em: true } : {}),
          ...(marks.includes('code') ? { code: true } : {}),
          ...(link ? { link } : {})
        });
      }
      const clean = cleanSpans(spans);
      if (b.listItem !== undefined) {
        const level = Math.max(1, Math.floor(sourceNumber(b.level) || 1));
        blocks.push({ type: b.listItem === 'number' ? 'ol' : 'ul', items: [clean], ...(level > 1 ? { depth: level - 1 } : {}) });
        continue;
      }
      const style = typeof b.style === 'string' ? b.style : 'normal';
      blocks.push({
        type: Object.hasOwn(PT_HEADINGS, style) ? PT_HEADINGS[style] : style === 'blockquote' ? 'blockquote' : 'p',
        spans: clean
      });
    } else if (b._type === 'image') {
      const img = b as { asset?: { url?: unknown }; alt?: unknown; caption?: unknown };
      const url = pictureAddress(img.asset?.url);
      if (url)
        blocks.push({
          type: 'image',
          assetId: `${TEXT_IMAGE}${url}`,
          alt: typeof img.alt === 'string' ? img.alt : '',
          ...(typeof img.caption === 'string' && img.caption.trim() ? { caption: img.caption } : {})
        });
    } else if (b._type === 'code') {
      const code = b as { code?: unknown; language?: unknown };
      if (typeof code.code === 'string' && code.code)
        blocks.push({ type: 'pre', spans: [{ text: code.code }], ...(typeof code.language === 'string' ? { lang: code.language } : {}) });
    }
  }
  return cleanBlocks(mergeListItems(blocks));
}

/** Neighbouring list blocks of the same kind and depth as one list: Portable Text gives each item a block of its own. */
function mergeListItems(blocks: RichBlock[]): RichBlock[] {
  const out: RichBlock[] = [];
  for (const b of blocks) {
    const last = out[out.length - 1];
    if (
      last &&
      (b.type === 'ul' || b.type === 'ol') &&
      last.type === b.type &&
      (last as RichListBlock).depth === (b as RichListBlock).depth
    )
      (last as RichListBlock).items.push(...(b as RichListBlock).items);
    else out.push(b.type === 'ul' || b.type === 'ol' ? { ...b, items: [...(b as RichListBlock).items] } : b);
  }
  return out;
}

type StrapiNode = {
  type?: unknown;
  children?: unknown;
  text?: unknown;
  bold?: unknown;
  italic?: unknown;
  code?: unknown;
  url?: unknown;
  level?: unknown;
  format?: unknown;
  language?: unknown;
  image?: unknown;
};

const STRAPI_BLOCKS = new Set(['paragraph', 'heading', 'list', 'quote', 'code', 'image']);

/** The runs of text inside a Strapi Blocks node, bold, italic, code and web links kept. */
function strapiSpans(node: StrapiNode, read: LinkRead, depth = 0, link?: LinkValue): RichSpan[] {
  if (!node || typeof node !== 'object' || depth > MAX_DEPTH) return [];
  if (node.type === 'text') {
    if (typeof node.text !== 'string' || !node.text) return [];
    return [
      {
        text: node.text,
        ...(node.bold === true ? { strong: true } : {}),
        ...(node.italic === true ? { em: true } : {}),
        ...(node.code === true ? { code: true } : {}),
        ...(link ? { link } : {})
      }
    ];
  }
  let here = link;
  if (node.type === 'link') {
    const own = externalLink(node.url, false, read.base);
    if (own) here = own;
    else read.dropped++;
  }
  return (Array.isArray(node.children) ? (node.children as StrapiNode[]) : []).flatMap((k) => strapiSpans(k, read, depth + 1, here));
}

/** The plain words inside a Strapi Blocks node, for a block of code. */
const strapiText = (node: StrapiNode, depth = 0): string =>
  !node || typeof node !== 'object' || depth > MAX_DEPTH
    ? ''
    : node.type === 'text'
      ? typeof node.text === 'string'
        ? node.text
        : ''
      : (Array.isArray(node.children) ? (node.children as StrapiNode[]) : []).map((k) => strapiText(k, depth + 1)).join('');

/** A Strapi list as list blocks: its items, and each list inside it a block one level deeper after the item it follows. */
function strapiList(list: StrapiNode, depth: number, read: LinkRead, out: RichBlock[]) {
  const type = list.format === 'ordered' ? 'ol' : 'ul';
  let items: RichSpan[][] = [];
  const flush = () => {
    if (items.length) out.push({ type, items, ...(depth ? { depth } : {}) });
    items = [];
  };
  for (const k of Array.isArray(list.children) ? (list.children as StrapiNode[]) : []) {
    if (!k || typeof k !== 'object') continue;
    if (k.type === 'list') {
      flush();
      if (depth < MAX_DEPTH) strapiList(k, depth + 1, read, out);
    } else items.push(cleanSpans(strapiSpans(k, read, depth + 1)));
  }
  flush();
}

/**
 * Strapi 5's Blocks (its rich text field's JSON) as an entry's text: paragraphs, headings, quotes, lists with the lists
 * inside them, blocks of code, web links, and pictures at their address.
 */
export function strapiBlocks(value: unknown, read: LinkRead = { dropped: 0 }): RichText {
  if (!Array.isArray(value)) return [];
  const blocks: RichBlock[] = [];
  for (const n of value as StrapiNode[]) {
    if (!n || typeof n !== 'object') continue;
    if (n.type === 'paragraph') blocks.push({ type: 'p', spans: cleanSpans(strapiSpans(n, read)) });
    else if (n.type === 'heading') {
      const level = Math.floor(sourceNumber(n.level) || 2);
      blocks.push({ type: level <= 2 ? 'h2' : level === 3 ? 'h3' : 'h4', spans: cleanSpans(strapiSpans(n, read)) });
    } else if (n.type === 'quote') blocks.push({ type: 'blockquote', spans: cleanSpans(strapiSpans(n, read)) });
    else if (n.type === 'list') strapiList(n, 0, read, blocks);
    else if (n.type === 'code') {
      const text = strapiText(n);
      if (text) blocks.push({ type: 'pre', spans: [{ text }], ...(typeof n.language === 'string' ? { lang: n.language } : {}) });
    } else if (n.type === 'image') {
      const img = n.image as { url?: unknown; alternativeText?: unknown; caption?: unknown } | undefined;
      const url = pictureAddress(img?.url);
      if (url)
        blocks.push({
          type: 'image',
          assetId: `${TEXT_IMAGE}${url}`,
          alt: typeof img?.alternativeText === 'string' ? img.alternativeText : '',
          ...(typeof img?.caption === 'string' && img.caption.trim() ? { caption: img.caption } : {})
        });
    }
  }
  return cleanBlocks(blocks);
}

type SbNode = { type?: unknown; text?: unknown; marks?: unknown; attrs?: unknown; content?: unknown };

/** Whether a value is a Storyblok Richtext field's document: `{ type: "doc", content: [...] }`. */
export const isStoryblokRichText = (v: unknown): boolean =>
  !!v && typeof v === 'object' && !Array.isArray(v) && (v as SbNode).type === 'doc' && Array.isArray((v as SbNode).content);

// A node that is no object (a `null` row in a table) has nothing in it, rather than stopping the sync.
const sbKids = (n: SbNode | null | undefined): SbNode[] => (n && Array.isArray(n.content) ? (n.content as SbNode[]) : []);
const sbAttrs = (n: SbNode | null | undefined): Record<string, unknown> =>
  n && n.attrs && typeof n.attrs === 'object' && !Array.isArray(n.attrs) ? (n.attrs as Record<string, unknown>) : {};
/**
 * A node's type as Storyblok names it (`code_block`), also where the document is Tiptap's own and names it `codeBlock`:
 * the same document either way, and one of the other kind would otherwise lose its code and lists' words without a word.
 */
const sbType = (n: SbNode | null | undefined): string =>
  n && typeof n.type === 'string' ? n.type.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`) : '';
const isSbList = (n: SbNode | null | undefined) => sbType(n) === 'bullet_list' || sbType(n) === 'ordered_list';
/** A link's attributes as one key, only where they are text: anything else the source sent counts as nothing. */
const sbLinkKey = (a: Record<string, unknown>) =>
  [a.href, a.uuid, a.linktype, a.anchor].map((v) => (typeof v === 'string' ? v : '')).join('\n');

/**
 * The runs of text inside a Storyblok node, bold, italic, code and web links kept, a line break as one. A link to another
 * story or to an asset of the space's keeps its words, and a link that can't be kept is counted once, however many runs
 * of text it marks one after another (`last` carries it from run to run).
 */
function sbSpans(node: SbNode, read: LinkRead, depth = 0, last: { dropped?: string } = {}): RichSpan[] {
  if (!node || typeof node !== 'object' || depth > MAX_DEPTH) return [];
  const type = sbType(node);
  if (type === 'hard_break') return [{ text: '\n' }];
  if (type !== 'text') {
    // A picture is a block of its own (sbInline); anything else holding text gives its runs.
    if (type === 'image') return [];
    return sbKids(node).flatMap((k) => sbSpans(k, read, depth + 1, last));
  }
  if (typeof node.text !== 'string' || !node.text) return [];
  const marks = (Array.isArray(node.marks) ? (node.marks as SbNode[]) : []).filter((m) => !!m && typeof m === 'object');
  const has = (t: string) => marks.some((m) => m.type === t);
  let link: LinkValue | undefined;
  let dropped: string | undefined;
  const mark = marks.find((m) => m.type === 'link');
  if (mark) {
    const a = sbAttrs(mark);
    const kind = a.linktype ?? 'url';
    // The part of the page it goes to is held apart from the address, as Storyblok's own renderer joins them.
    const anchor = typeof a.anchor === 'string' ? a.anchor.trim().replace(/^#/, '') : '';
    const href = typeof a.href === 'string' && anchor && !a.href.includes('#') ? `${a.href.trim()}#${anchor}` : a.href;
    const own =
      kind === 'url'
        ? externalLink(href, a.target === '_blank', read.base)
        : kind === 'email'
          ? externalLink(`mailto:${typeof a.href === 'string' ? a.href.trim().replace(/^mailto:/i, '') : ''}`)
          : null;
    if (own) link = own;
    else {
      dropped = sbLinkKey(a);
      if (last.dropped !== dropped) read.dropped++;
    }
  }
  last.dropped = dropped;
  return [
    {
      text: node.text,
      ...(has('bold') ? { strong: true } : {}),
      ...(has('italic') ? { em: true } : {}),
      ...(has('code') ? { code: true } : {}),
      ...(link ? { link } : {})
    }
  ];
}

/** A picture in Storyblok's rich text as an image block, where its address can be fetched. */
function sbImage(n: SbNode): RichImageBlock | null {
  const a = sbAttrs(n);
  const url = pictureAddress(a.src);
  if (!url) return null;
  return {
    type: 'image',
    assetId: `${TEXT_IMAGE}${url}`,
    alt: typeof a.alt === 'string' ? a.alt : '',
    ...(typeof a.title === 'string' && a.title.trim() ? { caption: a.title } : {})
  };
}

/**
 * Lines of words as blocks of `type`, the lines joined with a space, and a picture among them a block of its own where it
 * stands, ending the words before it: a paragraph's runs, or a quote's paragraphs.
 */
function sbInline(lines: SbNode[][], type: 'p' | 'blockquote', read: LinkRead, depth: number, out: RichBlock[]) {
  let spans: RichSpan[] = [];
  const flush = () => {
    const clean = cleanSpans(spans);
    if (clean.length) out.push({ type, spans: clean });
    spans = [];
  };
  lines.forEach((nodes, i) => {
    if (i) spans.push({ text: ' ' });
    const last = {};
    for (const k of nodes) {
      const img = sbType(k) === 'image' ? sbImage(k) : null;
      if (img) {
        flush();
        out.push(img);
      } else {
        // One run at a time: a node with very many runs would pass more arguments than a call can take.
        for (const span of sbSpans(k, read, depth + 1, last)) spans.push(span);
      }
    }
  });
  flush();
}

/** A Storyblok list as list blocks: its items, and each list inside an item a block one level deeper after it. */
function sbList(list: SbNode, depth: number, read: LinkRead, out: RichBlock[]) {
  const type = sbType(list) === 'ordered_list' ? 'ol' : 'ul';
  let items: RichSpan[][] = [];
  /** The number a numbered list begins at, until its first items say it. */
  const order = sbAttrs(list).order;
  let start = type === 'ol' ? (isListStart(order) ? order : 1) : undefined;
  const flush = () => {
    if (items.length) {
      out.push({ type, items, ...(depth ? { depth } : {}), ...(start !== undefined ? { start } : {}) });
      start = undefined;
    }
    items = [];
  };
  for (const item of sbKids(list)) {
    if (!item || typeof item !== 'object' || sbType(item) !== 'list_item') continue;
    const own = sbKids(item).filter((k) => !isSbList(k));
    const nested = sbKids(item).filter(isSbList);
    // An item's paragraphs as one line, joined with a space. One with no words that holds a list keeps its place, so the
    // list stays under it rather than the item before (cleanBlocks keeps it for the list that follows).
    const spans = cleanSpans(own.flatMap((k, i) => [...(i ? [{ text: ' ' }] : []), ...sbSpans(k, read, depth + 1)]));
    if (spans.length || (nested.length && depth < MAX_DEPTH)) items.push(spans);
    for (const k of nested) {
      flush();
      if (depth < MAX_DEPTH) sbList(k, depth + 1, read, out);
    }
  }
  flush();
}

const SB_HEADINGS: Record<number, 'h2' | 'h3' | 'h4'> = { 1: 'h2', 2: 'h2', 3: 'h3', 4: 'h4', 5: 'h4', 6: 'h4' };

/**
 * A Storyblok Richtext field's document as an entry's text: paragraphs, headings, quotes, lists with the lists inside
 * them, blocks of code, web links, and pictures at their address on its asset CDN, each a block of its own where the
 * editor puts it inside a paragraph or a quote. A table is a line a row. A block of the author's own components inside
 * the text (`blok`) and a rule are left out.
 */
export function storyblokRichText(value: unknown, read: LinkRead = { dropped: 0 }): RichText {
  if (!isStoryblokRichText(value)) return [];
  const blocks: RichBlock[] = [];
  const walk = (nodes: SbNode[], depth: number) => {
    if (depth > MAX_DEPTH) return;
    for (const n of nodes) {
      if (!n || typeof n !== 'object') continue;
      const type = sbType(n);
      if (type === 'paragraph') sbInline([sbKids(n)], 'p', read, depth, blocks);
      else if (type === 'heading') {
        const level = Math.floor(sourceNumber(sbAttrs(n).level) || 2);
        blocks.push({ type: SB_HEADINGS[Math.min(6, Math.max(1, level))]!, spans: cleanSpans(sbSpans(n, read, depth)) });
      } else if (type === 'blockquote')
        sbInline(
          sbKids(n).map((k) => (sbType(k) === 'paragraph' ? sbKids(k) : [k])),
          'blockquote',
          read,
          depth + 1,
          blocks
        );
      else if (isSbList(n)) sbList(n, 0, read, blocks);
      else if (type === 'code_block') {
        const text = sbKids(n)
          .map((k) => (sbType(k) === 'text' && typeof k.text === 'string' ? k.text : sbType(k) === 'hard_break' ? '\n' : ''))
          .join('');
        const lang = sourceText(sbAttrs(n).class).match(/^language-([\w+#.-]{1,40})$/)?.[1];
        if (text) blocks.push({ type: 'pre', spans: [{ text }], ...(lang ? { lang } : {}) });
      } else if (type === 'image') {
        const img = sbImage(n);
        if (img) blocks.push(img);
      } else if (type === 'table') {
        // Each row a line, its cells one after another, as Contentful's, and a cell's paragraphs joined with a space. A
        // row with nothing in it is no line.
        for (const row of sbKids(n)) {
          const cells = sbKids(row).map((c) =>
            cleanSpans(
              sbKids(c).flatMap((k, i) => [...(i && sbType(k) === 'paragraph' ? [{ text: ' ' }] : []), ...sbSpans(k, read, depth + 2)])
            )
          );
          if (!cells.some((c) => c.length)) continue;
          const spans = cells.flatMap((c, i) => (i ? [{ text: ' · ' }, ...c] : c));
          blocks.push({ type: 'p', spans: cleanSpans(spans) });
        }
      } else if (type !== 'blok' && type !== 'horizontal_rule') walk(sbKids(n), depth + 1);
    }
  };
  walk(sbKids(value as SbNode), 0);
  return cleanBlocks(blocks.filter((b) => !('spans' in b) || b.spans.length));
}

type NotionBlock = { object?: unknown; id?: unknown; type?: unknown; in_trash?: unknown; [kind: string]: unknown };
type NotionText = {
  type?: unknown;
  plain_text?: unknown;
  href?: unknown;
  text?: { content?: unknown; link?: { url?: unknown } | null };
  mention?: { type?: unknown; [kind: string]: unknown };
  annotations?: { bold?: unknown; italic?: unknown; code?: unknown };
};

/** Notion's headings as an article's: its first is under the entry's own title, as every source's is. */
const NOTION_HEADINGS: Record<string, 'h2' | 'h3' | 'h4'> = { heading_1: 'h2', heading_2: 'h2', heading_3: 'h3', heading_4: 'h4' };
const NOTION_LIST_ITEMS: Record<string, 'ul' | 'ol'> = { bulleted_list_item: 'ul', numbered_list_item: 'ol', to_do: 'ul' };
/** Blocks that are only where other blocks are: a column, the columns, a synced block, a set of tabs. */
const NOTION_HOLDERS = new Set(['column_list', 'column', 'synced_block', 'tab']);

/**
 * The kinds of Notion block whose words are a list of rich text (`block.paragraph.rich_text`), which an entry's text
 * reads: one sent without it is none the Notion reader can read.
 */
export const NOTION_TEXT_WORDS: ReadonlySet<string> = new Set([
  'paragraph',
  ...Object.keys(NOTION_HEADINGS),
  ...Object.keys(NOTION_LIST_ITEMS),
  'quote',
  'toggle',
  'callout',
  'code'
]);

/**
 * The kinds of Notion block whose children are part of a page's text (#5368): the blocks inside a list item, a toggle,
 * a callout, a quote, a heading that folds, a paragraph indented under another (or a tab's, which holds the tab), a
 * column, a synced block or a set of tabs. The Notion reader asks for these blocks' children and no others: a page or
 * database inside a page is a page of its own, a table's rows and a file are not read into an entry's text yet, and a
 * picture holds nothing.
 */
export const NOTION_TEXT_PARENTS: ReadonlySet<string> = new Set([...[...NOTION_TEXT_WORDS].filter((k) => k !== 'code'), ...NOTION_HOLDERS]);

/**
 * Whether a value is a Notion page's blocks, as the Notion reader gives them: a list of objects Notion calls blocks,
 * each with its ID and kind.
 */
export const isNotionBlocks = (v: unknown): boolean =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.every(
    (b) =>
      !!b &&
      typeof b === 'object' &&
      !Array.isArray(b) &&
      (b as NotionBlock).object === 'block' &&
      typeof (b as NotionBlock).id === 'string' &&
      typeof (b as NotionBlock).type === 'string'
  );

/** A Notion block's own details (`block.paragraph`, `block.quote`…), or none. */
const notionOwn = (b: NotionBlock): Record<string, unknown> => {
  const own = typeof b.type === 'string' ? b[b.type] : undefined;
  return own && typeof own === 'object' && !Array.isArray(own) ? (own as Record<string, unknown>) : {};
};

/** The blocks inside a Notion block, as the reader put them under its own details (`block.toggle.children`). */
const notionChildren = (b: NotionBlock): unknown[] => {
  const kids = notionOwn(b).children;
  return Array.isArray(kids) ? kids : [];
};

/** The first of `vs` that is text with something in it, or none. */
const firstText = (...vs: unknown[]): string => vs.find((v): v is string => typeof v === 'string' && v !== '') ?? '';

/** A run of Notion rich text's words: as Notion shows them, else as they were written. */
const runText = (t: NotionText): string => firstText(t.plain_text, t.text?.content);

/**
 * The runs of a Notion rich text list, bold, italic, code and web links kept. A mention of a page or database of the
 * workspace keeps its words, not its link (an address in Notion the site's readers cannot open), and is counted, as is
 * a link whose address cannot be kept (one to another page of the workspace, written "/<id>"): once for each run of
 * text one after another that it marks.
 */
function notionSpans(v: unknown, read: LinkRead): RichSpan[] {
  if (!Array.isArray(v)) return [];
  const out: RichSpan[] = [];
  let dropping: string | undefined;
  for (const t of v as NotionText[]) {
    if (!t || typeof t !== 'object') continue;
    const text = runText(t);
    if (!text) {
      dropping = undefined;
      continue;
    }
    const mention = t.type === 'mention' && t.mention && typeof t.mention === 'object' ? t.mention.type : undefined;
    const href = firstText(t.type === 'text' && t.text?.link && typeof t.text.link === 'object' ? t.text.link.url : undefined, t.href);
    let link: LinkValue | undefined;
    let dropped: string | undefined;
    if (mention === 'page' || mention === 'database') {
      // Each page or database once, whatever its words: two pages both "Untitled" are two links.
      const target = t.mention?.[String(mention)] as { id?: unknown } | undefined;
      dropped = `${mention}:${firstText(target?.id, href, text)}`;
    } else if (href) {
      const own = externalLink(href, false, read.base);
      if (own) link = own;
      else dropped = href;
    }
    if (dropped !== undefined && dropped !== dropping) read.dropped++;
    dropping = dropped;
    const a = t.annotations && typeof t.annotations === 'object' ? t.annotations : {};
    out.push({
      text,
      ...(a.bold === true ? { strong: true } : {}),
      ...(a.italic === true ? { em: true } : {}),
      ...(a.code === true ? { code: true } : {}),
      ...(link ? { link } : {})
    });
  }
  return out;
}

/** A block of code's text exactly as written: its runs' words one after another. */
const codeOf = (own: Record<string, unknown>): string =>
  (Array.isArray(own.rich_text) ? (own.rich_text as NotionText[]) : []).map((t) => (t && typeof t === 'object' ? runText(t) : '')).join('');

const isBlock = (b: unknown): b is NotionBlock & { type: string } =>
  !!b &&
  typeof b === 'object' &&
  (b as NotionBlock).object === 'block' &&
  typeof (b as NotionBlock).type === 'string' &&
  (b as NotionBlock).in_trash !== true;

/**
 * What a list item holds besides the lists inside it, as more of its own words, each block on a line of its own (an
 * article's list item holds only words): a paragraph, quote, heading, toggle or callout by its words, a block of code by
 * its lines, and what those hold in turn. The lists and pictures found inside it, however deep in what it holds, go to
 * `lists` in the order they come: the lists to be read one level below it, so a quote inside a numbered item never ends
 * its list, and the pictures to follow the list it is in.
 */
function notionItemWords(kids: unknown[], read: LinkRead, spans: RichSpan[], lists: NotionBlock[], level: number) {
  if (level > MAX_DEPTH) return;
  for (const k of kids) {
    if (!isBlock(k)) continue;
    if (Object.hasOwn(NOTION_LIST_ITEMS, k.type) || k.type === 'image') {
      lists.push(k);
      continue;
    }
    const own = notionOwn(k);
    const words = k.type === 'code' ? [{ text: codeOf(own) }] : NOTION_TEXT_WORDS.has(k.type) ? notionSpans(own.rich_text, read) : [];
    if (words.some((w) => w.text.trim())) {
      if (spans.some((s) => s.text.trim())) spans.push({ text: '\n' });
      for (const w of words) spans.push(w);
    }
    if (NOTION_TEXT_PARENTS.has(k.type)) notionItemWords(notionChildren(k), read, spans, lists, level + 1);
  }
}

/** The kind of the list at the top that `out` ends with (its last item at no depth), or none when it ends with no list. */
function endingList(out: RichBlock[]): string | undefined {
  for (let i = out.length - 1; i >= 0; i--) {
    const b = out[i] as { type: string; depth?: number };
    if (!Object.values(NOTION_LIST_ITEMS).includes(b.type as 'ul' | 'ol')) return undefined;
    if (!b.depth) return b.type;
  }
  return undefined;
}

/** The longest caption a picture in an entry's text takes (MAX_CAPTION in engine/values.ts): a longer one stops the sync. */
const MAX_CAPTION = 300;

/**
 * The address a Notion picture block (`block.image`) gives for its file, as it gives it: a file Notion keeps or one it
 * links to elsewhere. Undefined when the block names none (a file attached through Notion's API, as it is written and
 * never read back, or no address at all), and for one too long to be an address.
 */
export function notionPictureGiven(own: unknown): string | undefined {
  if (!own || typeof own !== 'object' || Array.isArray(own)) return undefined;
  const kind = (own as { type?: unknown }).type;
  const at = kind === 'file' || kind === 'external' ? (own as Record<string, unknown>)[kind] : undefined;
  const url = at && typeof at === 'object' ? (at as { url?: unknown }).url : undefined;
  const given = typeof url === 'string' ? url.trim() : '';
  return given && given.length <= 4096 ? given : undefined;
}

/**
 * The web address of the file a Notion picture block shows (`block.image`). Undefined when it gives none a picture can
 * be fetched from.
 */
export function notionPictureAddress(own: unknown): string | undefined {
  const url = pictureAddress(notionPictureGiven(own));
  // An address with no host to fetch it from is none.
  return url && URL.canParse(url) && new URL(url).hostname ? url : undefined;
}

/**
 * A Notion picture (#5369) as an image block of an entry's text, the words of its caption its caption (cut to the
 * longest a caption is), or null when it names no address. One whose address is no web address (a relative one, as
 * Notion's Markdown import writes a picture it found no file for, #5656) keeps the address it gives, known as one no
 * sync fetches (unreadableImageId): a sync leaves it out and names its record, as it does a picture that will not load. Notion gives a picture no description of its own. A
 * file Notion keeps is at an address signed for an hour, a new one on every read: it is known by the block it is in and
 * the file's own address (its query is only the signature), so a picture read again is the same one, fetched and
 * written again only when its page changes, and a picture put in its place is another. One Notion links to elsewhere
 * is known by its address, as every source's is.
 */
function notionImage(b: NotionBlock, own: Record<string, unknown>): RichImageBlock | null {
  const fetchable = notionPictureAddress(own);
  const url = fetchable ?? notionPictureGiven(own);
  if (!url) return null;
  const id = !fetchable
    ? unreadableImageId(url)
    : own.type === 'file' && typeof b.id === 'string'
      ? derivedImageId('notion', [b.id, url.replace(/[?#].*$/s, '')])
      : undefined;
  const caption = oneLine(codeOf({ rich_text: own.caption }), MAX_CAPTION);
  return { type: 'image', assetId: textImageAsset(url, id), alt: '', ...(caption ? { caption } : {}) };
}

/**
 * Notion blocks as an entry's blocks, in the order they are read: `listDepth` is how deep a list item among them sits,
 * one deeper than the item they are inside. The pictures inside list items (`inItem`: these blocks are what an item
 * holds) wait in `pictures`, in the order they come, until the list they are in ends, as an article's list holds only
 * words and a picture between its items would start it again.
 */
function notionWalk(
  blocks: unknown[],
  listDepth: number,
  read: LinkRead,
  out: RichBlock[],
  pictures: RichImageBlock[],
  level: number,
  inItem = false
) {
  if (level > MAX_DEPTH) return;
  /** A block that is no list item, after the pictures of the list it ends. */
  const put = (block: RichBlock) => out.push(...pictures.splice(0), block);
  for (const b of blocks) {
    if (!isBlock(b)) continue;
    const type = b.type;
    const own = notionOwn(b);
    const kids = notionChildren(b);
    if (Object.hasOwn(NOTION_LIST_ITEMS, type)) {
      // A to-do says whether it is done in words: a list of the site's has no boxes to tick.
      const spans: RichSpan[] = [
        ...(type === 'to_do' ? [{ text: own.checked === true ? '☑ ' : '☐ ' }] : []),
        ...notionSpans(own.rich_text, read)
      ];
      // A list of another kind at the top is another list: the one before it has ended, its pictures with it.
      if (!listDepth && pictures.length && endingList(out) !== NOTION_LIST_ITEMS[type]) out.push(...pictures.splice(0));
      const lists: NotionBlock[] = [];
      notionItemWords(kids, read, spans, lists, level + 1);
      out.push({ type: NOTION_LIST_ITEMS[type], items: [spans], ...(listDepth ? { depth: listDepth } : {}) });
      notionWalk(lists, Math.min(listDepth + 1, MAX_LIST_DEPTH), read, out, pictures, level + 1, true);
      continue;
    }
    if (NOTION_HOLDERS.has(type)) {
      // Only where its blocks are: they are read as if it were not there.
      notionWalk(kids, listDepth, read, out, pictures, level + 1);
      continue;
    }
    if (Object.hasOwn(NOTION_HEADINGS, type)) put({ type: NOTION_HEADINGS[type], spans: notionSpans(own.rich_text, read) });
    else if (type === 'paragraph' || type === 'toggle' || type === 'callout') put({ type: 'p', spans: notionSpans(own.rich_text, read) });
    else if (type === 'quote') put({ type: 'blockquote', spans: notionSpans(own.rich_text, read) });
    else if (type === 'code') {
      // Its text exactly as written, one unmarked run: a block of code has no bold in it.
      const text = codeOf(own);
      if (text) put({ type: 'pre', spans: [{ text }], ...(typeof own.language === 'string' ? { lang: own.language } : {}) });
      continue;
    } else if (type === 'divider') {
      put({ type: 'hr' });
      continue;
    } else if (type === 'image') {
      const img = notionImage(b, own);
      if (img && inItem) pictures.push(img);
      else if (img) put(img);
      continue;
    } else continue;
    // What a block holds follows it: a toggle's or callout's words, a quote's further lines, a tab's own blocks.
    notionWalk(kids, 0, read, out, pictures, level + 1);
  }
}

/**
 * A Notion page's blocks (#5368), as the Notion reader gives them with each block's children under its own details,
 * as an entry's text: paragraphs, headings, quotes, lists with the lists inside them, to-dos, toggles and callouts by
 * their words, blocks of code, dividers, pictures (#5369, see notionImage), and bold, italic, code and web links. A
 * picture inside a list item follows its list. Files, tables, equations, embeds and pages inside the page are left out.
 */
export function notionBlocks(value: unknown, read: LinkRead = { dropped: 0 }): RichText {
  if (!Array.isArray(value)) return [];
  const blocks: RichBlock[] = [];
  const pictures: RichImageBlock[] = [];
  notionWalk(value, 0, read, blocks, pictures, 0);
  return cleanBlocks(mergeListItems([...blocks, ...pictures]));
}
