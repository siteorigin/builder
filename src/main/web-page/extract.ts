/**
 * What a web page says (#3270), read from its HTML as text: its title and descriptions, headings, links, pictures,
 * style and font addresses, and its words in reading order. Nothing in the page runs, and nothing it names is fetched.
 *
 * The reader never fails on bad markup (it closes what is left open, as a browser does), and every scan moves forward,
 * so a damaged or hostile page is read in one pass. The size of `html` is capped by the fetch it came from.
 */
import { decodeEntities } from '@shared/html-entities';
import { replaceInPieces } from '@shared/replace-in-pieces';

export interface WebLink {
  text: string;
  /** Absolute; also a mailto: or tel: address as written. */
  href: string;
}
export interface WebImage {
  src: string;
  alt: string;
}
export interface WebPageContent {
  title: string;
  description: string;
  language: string;
  /** Where the page says its own address is. */
  canonical: string;
  /** Its Open Graph and Twitter card details, by their own names ("og:title"). */
  openGraph: Record<string, string>;
  headings: Array<{ level: number; text: string }>;
  /** Links in a <nav>, then every other link: each address once in each list. */
  navigation: WebLink[];
  links: WebLink[];
  images: WebImage[];
  stylesheets: string[];
  /** Font files and font services it loads, and the families its own styles name. */
  fonts: string[];
  /** Its words in reading order, without its navigation: headings as "## …", list items as "- …". */
  text: string;
  /** Its words go on past what is kept of them. */
  cutShort: boolean;
}

const MAX_DEPTH = 256;
const MAX_ADDRESS = 2048;
/** The most of a link's or heading's words looked at. */
const MAX_WORDS = 1000;
/** The most of each list, and the most characters of addresses across them all: a run keeps every page it reads. */
const MAX_LIST = 400;
const MAX_ADDRESSES = 300_000;
const MAX_TEXT = 200_000;

/** Elements whose content is never markup, read whole to their end tag. */
const RAW = new Set(['script', 'style', 'noscript', 'noembed', 'noframes', 'iframe', 'textarea', 'title', 'xmp']);
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
/** Elements that hold no part of what the page says, nor of where it leads: never shown, or a drawing's own parts. */
const SILENT = new Set(['template', 'svg', 'math', 'select', 'datalist', 'object', 'canvas', 'audio', 'video']);
const BLOCK = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'body',
  'button',
  'dd',
  'details',
  'dialog',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'header',
  'hr',
  'label',
  'legend',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'summary',
  'table',
  'tr',
  'ul',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6'
]);

/** Control characters no text holds: each would take six characters in a result. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000E-\u001F\u007F]/g;
const squash = (s: string): string => replaceInPieces(replaceInPieces(s, CONTROL, ''), /\s+/g, ' ').trim();
/** Text cut to `max` characters, never splitting one in two. */
const cut = (s: string, max: number): string =>
  s.length <= max ? s : max < 1 ? '' : `${s.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;

interface Open {
  tag: string;
  href?: string;
  /** What a link with no words of its own is called. */
  label?: string;
  /** The words of a link or heading so far. */
  words?: string;
  /** A <nav>, or an element that says it is one. */
  nav?: boolean;
}

/**
 * Whether a link's rel lists each kind, as one of its words: tested in place rather than split, since a rel can be as
 * long as the page, and a page-long list of words split at once takes more memory than a task thread has.
 */
const REL = {
  canonical: /(?:^|\s)canonical(?=\s|$)/,
  stylesheet: /(?:^|\s)stylesheet(?=\s|$)/,
  preload: /(?:^|\s)preload(?=\s|$)/
};

/** The first address a srcset names. */
const firstOfSet = (set: string | undefined): string => set?.trim().split(/\s+/, 1)[0].replace(/,$/, '') ?? '';

export function extractWebPage(html: string, address: string): WebPageContent {
  const out: WebPageContent = {
    title: '',
    description: '',
    language: '',
    canonical: '',
    openGraph: {},
    headings: [],
    navigation: [],
    links: [],
    images: [],
    stylesheets: [],
    fonts: [],
    text: '',
    cutShort: false
  };
  let base = address;
  let baseSet = false;
  /** How many SILENT elements are open. */
  let silent = 0;
  const resolve = (href: string, schemes = /^https?:$/): string => {
    const raw = href.trim();
    if (!raw || raw.startsWith('#')) return '';
    try {
      const u = new URL(raw, base);
      return schemes.test(u.protocol) && u.href.length <= MAX_ADDRESS ? u.href : '';
    } catch {
      return '';
    }
  };
  const seen = {
    nav: new Set<string>(),
    link: new Set<string>(),
    image: new Set<string>(),
    sheet: new Set<string>(),
    font: new Set<string>()
  };
  let kept = 0;
  const once = (set: Set<string>, value: string): boolean => {
    if (silent || !value || set.has(value) || set.size >= MAX_LIST || kept + value.length > MAX_ADDRESSES) return false;
    kept += value.length;
    set.add(value);
    return true;
  };
  const font = (value: string) => {
    if (once(seen.font, value)) out.fonts.push(value);
  };
  const readStyles = (css: string) => {
    for (const m of css.matchAll(/font-family\s*:\s*([^;{}]{1,200})/gi)) {
      const families = squash(m[1].replace(/!important/i, ''));
      if (!/^(inherit|initial|unset|revert|var\()/i.test(families)) font(families);
    }
    for (const m of css.matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]{1,2048})/gi)) {
      const href = resolve(m[1]);
      if (once(seen.sheet, href)) out.stylesheets.push(href);
    }
  };

  /** The words so far, a line each. */
  const lines: string[] = [];
  let written = 0;
  /**
   * The line being written, as the pieces added to it, joined a thousand at a time: a page of millions of short runs
   * ("< < < …") added to one string would hold millions of joins, many times the memory of their characters.
   */
  let pieces: string[] = [];
  let joined: string[] = [];
  const write = (text: string) => {
    pieces.push(text);
    if (pieces.length >= 1024) {
      joined.push(pieces.join(''));
      pieces = [];
    }
  };
  /** Whether the line has any words yet. */
  let worded = false;
  let prefix = '';
  const flush = () => {
    joined.push(pieces.join(''));
    const words = replaceInPieces(replaceInPieces(replaceInPieces(joined.join(''), CONTROL, ''), /[^\S\n]+/g, ' '), / ?\n ?/g, '\n').trim();
    pieces = [];
    joined = [];
    worded = false;
    if (!words) return;
    const room = MAX_TEXT - written;
    if (room > 0) {
      const whole = cut(prefix + words, room);
      if (whole.length < prefix.length + words.length) out.cutShort = true;
      lines.push(whole);
      written += whole.length + 1;
    } else out.cutShort = true;
    prefix = '';
  };

  const stack: Open[] = [];
  let nav = 0;
  let pre = 0;
  /** The open links and headings whose words are still short enough to add to: each keeps its own, a few at most. */
  let telling: Open[] = [];
  const tell = (text: string) => {
    if (silent || !telling.length) return;
    // Only what each can still keep is added: the text can be a whole page's.
    for (const e of telling) e.words = e.words! + text.slice(0, MAX_WORDS - e.words!.length);
    if (telling.some((e) => e.words!.length >= MAX_WORDS)) telling = telling.filter((e) => e.words!.length < MAX_WORDS);
  };
  const say = (raw: string) => {
    if (silent) return;
    const text = pre ? raw : replaceInPieces(raw, /\s+/g, ' ');
    tell(text);
    if (nav) return;
    write(text);
    worded ||= text.trim() !== '';
  };
  const leave = (e: Open) => {
    const inNav = nav > 0;
    if (e.nav) nav--;
    if (e.tag === 'pre') pre--;
    if (SILENT.has(e.tag)) silent--;
    if (e.words !== undefined) {
      telling = telling.filter((t) => t !== e);
      const words = squash(e.words);
      if (e.tag === 'a') {
        const [set, list] = inNav ? [seen.nav, out.navigation] : [seen.link, out.links];
        if (e.href && once(set, e.href)) list.push({ text: cut(words || e.label || '', 200), href: e.href });
      } else if (!silent && words && out.headings.length < MAX_LIST) out.headings.push({ level: Number(e.tag[1]), text: cut(words, 300) });
    }
    if (BLOCK.has(e.tag)) flush();
    // An empty heading or list item never marks the words after it.
    if (e.tag === 'li' || /^h[1-6]$/.test(e.tag)) prefix = '';
  };
  const closeTo = (i: number) => {
    while (stack.length > i) leave(stack.pop()!);
  };

  const n = html.length;
  let i = 0;
  while (i < n) {
    const lt = html.indexOf('<', i);
    const end = lt < 0 ? n : lt;
    if (end > i) say(decodeEntities(html.slice(i, end)));
    if (lt < 0) break;
    i = lt;
    if (html.startsWith('<!--', i)) {
      const close = html.startsWith('<!-->', i) ? i + 2 : html.indexOf('-->', i + 4);
      i = close < 0 ? n : close + 3;
      continue;
    }
    if (html[i + 1] === '!' || html[i + 1] === '?') {
      const close = html.indexOf('>', i + 2);
      i = close < 0 ? n : close + 1;
      continue;
    }
    const closing = html[i + 1] === '/';
    const nameAt = closing ? i + 2 : i + 1;
    const name = /^[A-Za-z][^\s/>]*/.exec(html.slice(nameAt, nameAt + 64))?.[0];
    if (!name) {
      say('<');
      i++;
      continue;
    }
    const tag = name.toLowerCase();
    const attrs = new Map<string, string>();
    let j = nameAt + name.length;
    let selfClosing = false;
    while (j < n && html[j] !== '>') {
      if (/[\s/]/.test(html[j])) {
        selfClosing = html[j] === '/' && html[j + 1] === '>';
        j++;
        continue;
      }
      const an = /^=?[^\s/>=]*/.exec(html.slice(j, j + 256))![0];
      j += Math.max(1, an.length);
      let k = j;
      while (k < n && /\s/.test(html[k])) k++;
      let value = '';
      if (html[k] === '=') {
        k++;
        while (k < n && /\s/.test(html[k])) k++;
        const q = html[k];
        if (q === '"' || q === "'") {
          const close = html.indexOf(q, k + 1);
          value = html.slice(k + 1, close < 0 ? n : close);
          j = close < 0 ? n : close + 1;
        } else {
          let to = k;
          while (to < n && !/[\s>]/.test(html[to])) to++;
          value = html.slice(k, to);
          j = to;
        }
      }
      const key = an.toLowerCase();
      if (!closing && attrs.size < 64 && !attrs.has(key)) attrs.set(key, value);
    }
    i = j < n ? j + 1 : n;
    const attr = (key: string): string => {
      const v = attrs.get(key);
      return v === undefined ? '' : decodeEntities(v, true);
    };

    if (closing) {
      for (let at = stack.length - 1; at >= 0; at--) {
        // Nothing in a template closes what is outside it.
        if (stack[at].tag === 'template' && tag !== 'template') break;
        if (stack[at].tag !== tag) continue;
        closeTo(at);
        break;
      }
      continue;
    }

    if (RAW.has(tag)) {
      // Its content is never markup: up to its end tag.
      const ending = new RegExp(`</${tag}(?=[\\s/>])`, 'gi');
      ending.lastIndex = i;
      const at = ending.exec(html)?.index ?? -1;
      const inner = html.slice(i, at < 0 ? n : at);
      const close = at < 0 ? -1 : html.indexOf('>', at);
      i = close < 0 ? n : close + 1;
      if (tag === 'title' && !out.title && !silent) out.title = cut(squash(decodeEntities(inner)), 500);
      else if (tag === 'style') readStyles(inner.slice(0, 200_000));
      continue;
    }

    if (silent) {
      // A template's or drawing's own details are not the page's.
    } else if (tag === 'html') out.language ||= cut(attr('lang').trim(), 40);
    else if (tag === 'base') {
      const href = !baseSet && resolve(attr('href'));
      if (href) {
        base = href;
        baseSet = true;
      }
    } else if (tag === 'meta') {
      const key = (attr('property') || attr('name')).trim().toLowerCase();
      const content = cut(squash(attr('content')), 1000);
      if (key === 'description') out.description ||= content;
      else if (
        /^(og|article|twitter):[a-z0-9:_-]{1,40}$/.test(key) &&
        content &&
        !Object.hasOwn(out.openGraph, key) &&
        Object.keys(out.openGraph).length < 30
      )
        out.openGraph[key] = /(?:image|url|video|audio)$/.test(key) ? resolve(content) || content : content;
    } else if (tag === 'link') {
      const rel = attr('rel').toLowerCase();
      const href = resolve(attr('href'));
      if (REL.canonical.test(rel)) out.canonical ||= href;
      else if (REL.stylesheet.test(rel)) {
        if (once(seen.sheet, href)) out.stylesheets.push(href);
        if (/\/\/(fonts\.googleapis\.com|fonts\.bunny\.net|use\.typekit\.net|p\.typekit\.net|api\.fontshare\.com)\//i.test(href))
          font(href);
      } else if (REL.preload.test(rel) && attr('as').toLowerCase() === 'font') font(href);
    } else if (tag === 'img') {
      // A picture that loads as it is scrolled to keeps its own address aside, with a placeholder in src.
      const candidates = [
        attr('data-src'),
        attr('data-lazy-src'),
        attr('data-original'),
        attr('src'),
        firstOfSet(attr('srcset')),
        firstOfSet(attr('data-srcset'))
      ];
      const src = candidates.map((c) => resolve(c)).find(Boolean) ?? '';
      const alt = cut(squash(attr('alt')), 300);
      if (once(seen.image, src)) out.images.push({ src, alt });
      // A link or heading that is a picture is told by what the picture says.
      if (alt) tell(` ${alt} `);
    } else if (tag === 'br') {
      if (!nav) write('\n');
      tell(' ');
    }

    if (VOID.has(tag)) {
      if (tag === 'hr') flush();
      continue;
    }
    if (selfClosing && (silent || tag === 'svg' || tag === 'math')) continue;
    // A link or list item left open ends where the next one starts.
    if (tag === 'a' || tag === 'li') {
      for (let at = stack.length - 1; at >= 0; at--) {
        if (SILENT.has(stack[at].tag) || (tag === 'li' && (stack[at].tag === 'ul' || stack[at].tag === 'ol'))) break;
        if (stack[at].tag !== tag) continue;
        closeTo(at);
        break;
      }
    }
    if (BLOCK.has(tag)) {
      flush();
      tell(' ');
    } else if ((tag === 'td' || tag === 'th') && worded) write(' | ');
    if (/^h[1-6]$/.test(tag)) prefix = `${'#'.repeat(Number(tag[1]))} `;
    else if (tag === 'li') prefix = '- ';
    // Past the depth kept, an element is read as though it were not there, except one that hides what is in it.
    if (stack.length >= MAX_DEPTH && !(SILENT.has(tag) && stack.length < MAX_DEPTH * 2)) continue;
    const open: Open = { tag };
    if (tag === 'nav' || attr('role').trim().toLowerCase() === 'navigation') {
      open.nav = true;
      nav++;
    }
    if (tag === 'pre') pre++;
    if (SILENT.has(tag)) silent++;
    if (tag === 'a' || /^h[1-6]$/.test(tag)) {
      open.words = '';
      telling.push(open);
      if (tag === 'a') {
        open.href = resolve(attr('href'), /^(https?|mailto|tel):$/);
        open.label = squash(attr('aria-label') || attr('title'));
      }
    }
    stack.push(open);
  }
  closeTo(0);
  flush();
  out.text = lines.join('\n');
  return out;
}

/** A plain text file read as a page with nothing but its words, as many as a page keeps. */
export function extractText(body: string): WebPageContent & { plain: true } {
  // eslint-disable-next-line no-control-regex
  const text = replaceInPieces(replaceInPieces(body, /\r\n?/g, '\n'), /[\u0000-\u0008\u000B-\u001F\u007F]/g, '');
  return {
    ...extractWebPage('', 'https://x.invalid/'),
    text: text.slice(0, MAX_TEXT).replace(/[\uD800-\uDBFF]$/, ''),
    cutShort: text.length > MAX_TEXT,
    plain: true
  };
}
