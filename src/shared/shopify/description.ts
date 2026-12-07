/**
 * A product's description (`descriptionHtml`) read into a small tree the website renders as ordinary elements (#3220).
 * The HTML is the merchant's, or an app's that wrote to the store, and is not trusted: nothing of it is ever put into
 * the page as HTML. Only the elements and attributes listed here are kept; an element not listed gives way to what it
 * holds, and one that runs, loads or submits anything is dropped with everything in it. Read the same way on a server and
 * in a browser, with no DOM.
 *
 * This file is copied into the website as it is (src/lib/siteorigin/shopify/), so it imports nothing outside its folder.
 */

/** An element the description keeps, or a run of text. */
export type DescriptionNode = string | DescriptionElement;
export interface DescriptionElement {
  tag: string;
  /** A link's address: https, http, mailto or tel only. */
  href?: string;
  /** A table cell's span. */
  colspan?: number;
  rowspan?: number;
  children: DescriptionNode[];
}

/** What is kept, and what it is kept as. A description's headings sit under the product's own title. */
const KEEP: Readonly<Record<string, string>> = Object.freeze({
  p: 'p',
  h1: 'h3',
  h2: 'h3',
  h3: 'h3',
  h4: 'h4',
  h5: 'h5',
  h6: 'h6',
  ul: 'ul',
  ol: 'ol',
  li: 'li',
  dl: 'dl',
  dt: 'dt',
  dd: 'dd',
  strong: 'strong',
  b: 'strong',
  em: 'em',
  i: 'em',
  u: 'u',
  s: 's',
  del: 's',
  sub: 'sub',
  sup: 'sup',
  small: 'small',
  code: 'code',
  pre: 'pre',
  blockquote: 'blockquote',
  br: 'br',
  hr: 'hr',
  a: 'a',
  table: 'table',
  thead: 'thead',
  tbody: 'tbody',
  tfoot: 'tfoot',
  tr: 'tr',
  th: 'th',
  td: 'td',
  caption: 'caption'
});
/** Dropped with everything inside. */
const DROP = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'template',
  'noscript',
  'noembed',
  'noframes',
  'form',
  'select',
  'textarea',
  'button',
  'title',
  'head',
  'xmp',
  'plaintext',
  'video',
  'audio',
  'canvas',
  'applet',
  'frameset',
  'dialog'
]);
/** Elements whose text is never markup: they end only at their own closing tag. */
const RAW = new Set(['script', 'style', 'iframe', 'noembed', 'noframes', 'noscript', 'textarea', 'title', 'xmp', 'plaintext']);
const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'base', 'area', 'col', 'embed', 'source', 'track', 'wbr', 'param']);
/** Elements a paragraph ends before. */
const ENDS_P = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'dl',
  'blockquote',
  'pre',
  'table',
  'hr',
  'div',
  'section',
  'article'
]);
/** Elements that end an open one of the same kind, within the nearest of these. */
const ENDS_SIBLING: Readonly<Record<string, { ends: string[]; within: string[] }>> = {
  li: { ends: ['li'], within: ['ul', 'ol'] },
  dt: { ends: ['dt', 'dd'], within: ['dl'] },
  dd: { ends: ['dt', 'dd'], within: ['dl'] },
  tr: { ends: ['tr', 'td', 'th'], within: ['table'] },
  td: { ends: ['td', 'th'], within: ['tr', 'table'] },
  th: { ends: ['td', 'th'], within: ['tr', 'table'] }
};
/** What each part of a table or list may sit in; elsewhere its content is kept without it. */
const NEEDS: Readonly<Record<string, string[]>> = {
  li: ['ul', 'ol'],
  dt: ['dl'],
  dd: ['dl'],
  tr: ['table', 'thead', 'tbody', 'tfoot'],
  td: ['tr'],
  th: ['tr'],
  thead: ['table'],
  tbody: ['table'],
  tfoot: ['table'],
  caption: ['table']
};

const MAX_HTML = 200_000;
const MAX_ELEMENTS = 10_000;
const MAX_DEPTH = 40;

const ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  copy: '©',
  reg: '®',
  trade: '™',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  bull: '•',
  middot: '·',
  deg: '°',
  times: '×',
  frac12: '½',
  frac14: '¼',
  frac34: '¾',
  euro: '€',
  pound: '£',
  yen: '¥',
  cent: '¢',
  laquo: '«',
  raquo: '»',
  eacute: 'é',
  egrave: 'è',
  agrave: 'à',
  ccedil: 'ç',
  ouml: 'ö',
  uuml: 'ü',
  auml: 'ä',
  szlig: 'ß',
  ntilde: 'ñ',
  zwnj: '\u200c',
  zwj: '\u200d',
  shy: '\u00ad',
  tab: '\t',
  newline: '\n',
  colon: ':'
});

function decode(text: string): string {
  return text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z][a-z0-9]{1,30}));?/gi, (whole, hex?: string, dec?: string, name?: string) => {
    if (name) {
      if (Object.hasOwn(ENTITIES, name)) return ENTITIES[name];
      const lower = name.toLowerCase();
      if (!Object.hasOwn(ENTITIES, lower)) return whole;
      // `&AMP;` is `&amp;`, and `&Eacute;` the capital of `&eacute;`; no other spelling is an entity.
      return name === name.toUpperCase()
        ? ENTITIES[lower]
        : name.slice(1) === lower.slice(1) && /^\p{Ll}$/u.test(ENTITIES[lower])
          ? ENTITIES[lower].toUpperCase()
          : whole;
    }
    const n = hex ? parseInt(hex, 16) : Number(dec);
    return n === 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff) ? '\ufffd' : String.fromCodePoint(n);
  });
}

/** A control character, a no-break space or a line separator. */
const isControl = (n: number) => n < 0x20 || (n >= 0x7f && n <= 0xa0) || n === 0x2028 || n === 0x2029;

/** A link's address as the website may open it, or null. */
export function safeHref(raw: string | undefined): string | null {
  if (!raw) return null;
  // A browser drops these from an address before reading it, so `java\nscript:` would be the scheme it spells.
  const text = [...raw]
    .filter((c) => !isControl(c.codePointAt(0)!))
    .join('')
    .trim();
  if (!/^(?:https?:\/\/|mailto:|tel:)/i.test(text) || text.length > 2048) return null;
  try {
    const url = new URL(text);
    return ['https:', 'http:', 'mailto:', 'tel:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

const TAG_NAME = /<\/?([a-z][a-z0-9:-]*)/iy;

/**
 * The tag at `at`, read once from its start to its end, with a `>` inside a quoted value no end of it: null when no tag
 * starts there, and `end` -1 when it never closes.
 */
function tagAt(html: string, at: number): { closing: boolean; name: string; attrs: string; end: number } | null {
  TAG_NAME.lastIndex = at;
  const m = TAG_NAME.exec(html);
  if (!m) return null;
  const from = at + m[0].length;
  const tag = { closing: html[at + 1] === '/', name: m[1].toLowerCase(), attrs: '', end: -1 };
  let value = false;
  for (let i = from; i < html.length; i++) {
    const c = html[i];
    if (c === '>') return { ...tag, attrs: html.slice(from, i), end: i + 1 };
    if (value && (c === '"' || c === "'")) {
      i = html.indexOf(c, i + 1);
      if (i < 0) return tag;
      value = false;
    } else if (c === '=') value = true;
    else if (!/\s/.test(c)) value = false;
  }
  return tag;
}

const ATTRIBUTE = /([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

function attributes(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of text.matchAll(ATTRIBUTE)) {
    const name = m[1].toLowerCase();
    // As a browser does, the first of two counts.
    if (!out.has(name)) out.set(name, decode(m[2] ?? m[3] ?? m[4] ?? ''));
  }
  return out;
}

const span = (v: string | undefined): number | undefined => {
  const n = Number(v);
  return Number.isInteger(n) && n > 1 && n <= 50 ? n : undefined;
};

/** Where an element that holds no markup ends: after its closing tag, or at the end. */
function rawEnd(html: string, from: number, name: string): number {
  const close = new RegExp(`</${name}(?=[\\s/>])`, 'gi');
  close.lastIndex = from;
  const m = close.exec(html);
  const end = m ? tagAt(html, m.index)!.end : -1;
  return end < 0 ? html.length : end;
}

/** A description's HTML as the tree the website shows, or null when it is too large or too deep to read whole. */
export function readDescription(html: unknown): DescriptionNode[] | null {
  if (typeof html !== 'string') return [];
  if (html.length > MAX_HTML) return null;
  /** `drop` is an element dropped with everything in it: what it holds goes nowhere, and nothing inside it ends what is outside. */
  type Open = { name: string; node: DescriptionElement | null; into: DescriptionNode[]; drop?: boolean };
  const root: DescriptionNode[] = [];
  const open: Open[] = [];
  const into = () => (open.length ? open[open.length - 1].into : root);
  let count = 0;
  let at = 0;
  const closeTo = (i: number) => void open.splice(i);
  /** The nearest open element with one of these names, not looking past `within`. */
  const nearest = (names: string[], within: string[] = []) => {
    for (let i = open.length - 1; i >= 0; i--) {
      if (names.includes(open[i].name)) return i;
      if (open[i].drop || within.includes(open[i].name)) return -1;
    }
    return -1;
  };
  const text = (s: string) => {
    if (!s) return;
    const list = into();
    const last = list.at(-1);
    if (typeof last === 'string') list[list.length - 1] = last + s;
    else list.push(s);
  };
  while (at < html.length) {
    const next = html.indexOf('<', at);
    if (next < 0) {
      text(decode(html.slice(at)));
      break;
    }
    text(decode(html.slice(at, next)));
    at = next;
    if (html.startsWith('<!--', at)) {
      const end = html.indexOf('-->', at + 4);
      at = end < 0 ? html.length : end + 3;
      continue;
    }
    if (/^<[!?]/.test(html.slice(at, at + 2))) {
      const end = html.indexOf('>', at);
      at = end < 0 ? html.length : end + 1;
      continue;
    }
    // Every angle bracket counts, a tag or not, so the work is bounded however the text is cut off.
    if (++count > MAX_ELEMENTS) return null;
    const tagged = tagAt(html, at);
    if (!tagged) {
      // Not a tag: an angle bracket in the text. Nothing is rendered as HTML, so it shows as one.
      text('<');
      at++;
      continue;
    }
    if (tagged.end < 0) {
      // Cut off: as a browser drops an unfinished tag, unless nothing after it could be one.
      if (!html.includes('>', at)) text(decode(html.slice(at)));
      break;
    }
    at = tagged.end;
    const { name } = tagged;
    if (tagged.closing) {
      const i = nearest([name]);
      if (i >= 0) closeTo(i);
      continue;
    }
    if (RAW.has(name)) {
      at = rawEnd(html, at, name);
      continue;
    }
    if (DROP.has(name)) {
      // Only SVG and MathML elements can close themselves; a slash ending an unquoted value is the value's.
      if (VOID.has(name) || ((name === 'svg' || name === 'math') && /^\/$|["']\/$|[^\s=]\s+\/$/.test(tagged.attrs))) continue;
      if (open.length >= MAX_DEPTH) return null;
      open.push({ name, node: null, into: [], drop: true });
      continue;
    }
    if (ENDS_P.has(name)) {
      const i = nearest(['p'], ['td', 'th', 'li', 'blockquote', 'dd']);
      if (i >= 0) closeTo(i);
    }
    const sibling = Object.hasOwn(ENDS_SIBLING, name) ? ENDS_SIBLING[name] : undefined;
    if (sibling) {
      for (let i = nearest(sibling.ends, sibling.within); i >= 0; i = nearest(sibling.ends, sibling.within)) closeTo(i);
    }
    if (VOID.has(name)) {
      if (name === 'br' || name === 'hr') into().push({ tag: name, children: [] });
      continue;
    }
    if (open.length >= MAX_DEPTH) return null;
    const attrs = attributes(tagged.attrs);
    let tag: string | undefined = Object.hasOwn(KEEP, name) ? KEEP[name] : undefined;
    const href = name === 'a' ? safeHref(attrs.get('href')) : null;
    // A link with no address the website opens, or inside another link, is its words.
    if (name === 'a' && (!href || open.some((o) => o.node?.tag === 'a'))) tag = undefined;
    // The elements it would sit in, past those that gave way to what they hold.
    const parent = [...open].reverse().find((o) => o.node)?.node?.tag;
    if (tag && Object.hasOwn(NEEDS, tag) && !NEEDS[tag].includes(parent ?? '')) tag = undefined;
    if (!tag) {
      open.push({ name, node: null, into: into() });
      continue;
    }
    const node: DescriptionElement = { tag, children: [] };
    if (href) node.href = href;
    if (tag === 'td' || tag === 'th') {
      const [c, r] = [span(attrs.get('colspan')), span(attrs.get('rowspan'))];
      if (c) node.colspan = c;
      if (r) node.rowspan = r;
    }
    into().push(node);
    open.push({ name, node, into: node.children });
  }
  return tidy(root);
}

/** Elements that hold elements only: spaces between them say nothing, and words in a table's own rows have no cell to show in. */
const TABLE_PARTS = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr']);
const LISTS = new Set(['ul', 'ol', 'dl']);

function tidy(nodes: DescriptionNode[], parent = ''): DescriptionNode[] {
  return nodes.flatMap((n): DescriptionNode[] => {
    if (typeof n === 'string') return TABLE_PARTS.has(parent) || (LISTS.has(parent) && !n.trim()) ? [] : [n];
    return [{ ...n, children: tidy(n.children, n.tag) }];
  });
}
