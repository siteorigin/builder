/**
 * Reads a post's HTML (a WordPress post, or the HTML a Markdown file holds or becomes) into the element tree the
 * editor's rich text reader takes (see shared/richtext-tree.ts), keeping only prose: paragraphs, headings, quotes,
 * lists (and lists inside them), links, bold, italic, code, blocks of code, tables, rules and pictures. Formatting it
 * has no form for becomes ordinary text, and is counted: superscripts and subscripts are written with characters of their own
 * so their digits never join the text around them (m², 10⁶, CO₂, or 10^(-1.5)), and struck-through text keeps its
 * words. Anything active is never carried: scripts, styles, frames, objects,
 * forms and every attribute but a link's address and a picture's source and description. What was left out is
 * counted in a report the author reads before importing.
 *
 * The reader never fails on bad markup (it closes what is left open, as a browser does), and every scan moves
 * forward, so a damaged post is read in one pass. Its size is capped by the file it came from.
 */
import type { LinkValue, RichText } from './types';
import { cleanBlocks, codeLang, isTableBlock, richTextToPlain, tableAsParagraphs, tableFits } from './richtext';
import { blocksFromDom, type RichDomNode } from './richtext-tree';
import { relsFromAttribute } from './link-rel';
import { decodeEntities } from './html-entities';

/** What reading a post's HTML left out or changed, for the import's report. */
export interface HtmlReport {
  /** Scripts and event handlers removed. */
  scripts: number;
  /** Frames, objects and media players removed: the address each showed, when it had one. */
  embeds: string[];
  /** Embedded videos and posts kept as a link to their address. */
  embedLinks: number;
  /** Form controls removed: fields, buttons and menus (a form's own words stay). */
  forms: number;
  /** Drawings removed: inline SVG and MathML, and canvases, that a large screen shows. */
  drawings: number;
  /** Tables larger than an article's table holds, kept as plain paragraphs, one a row. */
  tables: number;
  /** Pictures in a table's cells (a layout table's photos, #5300), each put after its table: a table's cells hold words alone. */
  tablePictures: number;
  /** WordPress shortcodes removed, by name. */
  shortcodes: string[];
  /** Galleries some of whose pictures were left out: how many each named, and how many of those the export lacks. */
  galleries: Array<{ pictures: number; missing: number; lost: string[] }>;
  /** Gallery pictures left out because the post's galleries already brought as many as a post may. */
  galleryOverflow: number;
  /** Links whose address could not be kept (a script, or an address on the old site that is not a post): their words stay. */
  droppedLinks: number;
  /** A WordPress post's footnotes brought in from its meta, as a list under a heading. */
  footnotes: number;
  /** Footnotes the text numbers whose text the export does not have. */
  lostFootnotes: number;
  /** Links to places the post itself names (a hand-written note, its number): an entry's text has no such places, so their words stay. */
  inPostLinks: number;
  /** Superscripts and subscripts written on the line (see scriptForm). */
  raised: number;
  /** Struck-through passages kept as ordinary text. */
  struck: number;
  /** Done tasks of a Markdown task list, which became a check list's items with no tick. */
  ticked: number;
}

export const emptyReport = (): HtmlReport => ({
  scripts: 0,
  embeds: [],
  embedLinks: 0,
  forms: 0,
  drawings: 0,
  tables: 0,
  tablePictures: 0,
  shortcodes: [],
  galleries: [],
  galleryOverflow: 0,
  droppedLinks: 0,
  raised: 0,
  struck: 0,
  ticked: 0,
  footnotes: 0,
  lostFootnotes: 0,
  inPostLinks: 0
});

/** A block-editor footnote: its ID, as the text's number names it, and its text as HTML. */
export interface Footnote {
  id: string;
  content: string;
}

/** A picture the HTML shows, as written. */
export interface HtmlImage {
  src: string;
  alt: string;
  /** Its responsive candidates (`srcset`), as written, when it gives them: a published page's reader chooses among them. */
  srcset?: string;
  /** The address a lazy-loading script puts in `src` (`data-src`), when it names one. */
  lazy?: string;
  /** The candidates a lazy-loading script puts in `srcset` (`data-srcset`), when it names them. */
  lazySrcset?: string;
}

export interface ReadHtmlOptions {
  /** The key a picture is known by in the import, or null to leave it out (the caller says why). */
  image: (img: HtmlImage) => string | null;
  /** Where a link goes, or null when its address cannot be kept. */
  link: (href: string, newTab: boolean, rel: string[]) => LinkValue | null;
  /** WordPress's classic editor: blank lines separate paragraphs and a single line break is a break. */
  autop?: boolean;
  /** WordPress shortcodes: [caption] becomes a captioned picture, [embed] a link, and the rest are removed. */
  shortcodes?: boolean;
  /**
   * A WordPress post: its footnotes (from its meta) are shown at its end when it has a footnotes block or numbers them,
   * and links to places the post itself names lose their address, since an entry's text has none.
   */
  wordpress?: { footnotes: Footnote[] };
  /** The export's pictures, for a [gallery] shortcode: without it a gallery is removed like any other shortcode. */
  gallery?: GalleryPictures;
  /**
   * False to leave out every picture in a table (its cells', its caption's), as its words alone are read. Otherwise each
   * comes beside its table (#5300). A connected source's sync fails on a picture it can't fetch (sources/run.ts), so
   * it keeps them out.
   */
  tablePictures?: false;
  /**
   * A page as a site publishes it (#5395): what a browser never shows of it on a large screen is left out, an element
   * marked `hidden` or styled `display: none`, or one of classes the page's own stylesheet hides at that size, as
   * `display` reads it: a copy of a design made for other screen sizes, such as Framer's (`ssr-variant hidden-…`).
   */
  published?: { display: (classes: ReadonlySet<string>, id?: string) => Display | null };
}

/** A picture a WordPress export lists: its address, its description, and its caption as plain text. */
export interface GalleryPicture extends HtmlImage {
  caption?: string;
}

/** The pictures a WordPress export lists, as a [gallery] shortcode names them. */
export interface GalleryPictures {
  /** The picture an attachment ID names, or null when the export does not list it. */
  picture: (id: string) => GalleryPicture | null;
  /** The IDs of the pictures attached to a post, in WordPress's order: `post` null for the post being read. */
  attached: (post: string | null) => readonly string[];
}

/** The most elements and runs of text one post may hold. */
const MAX_NODES = 200_000;
const MAX_DEPTH = 64;

// ---------------------------------------------------------------------------
// WordPress's own text formats
// ---------------------------------------------------------------------------

const ALL_BLOCKS =
  '(?:table|thead|tfoot|caption|col|colgroup|tbody|tr|td|th|div|dl|dd|dt|ul|ol|li|pre|form|map|area|blockquote|address|math|style|p|h[1-6]|hr|fieldset|legend|section|article|aside|hgroup|header|footer|nav|figure|figcaption|details|menu|summary)';
const OPEN_BLOCK = new RegExp(`(<${ALL_BLOCKS}[\\s/>])`, 'gi');
const CLOSE_BLOCK = new RegExp(`(</${ALL_BLOCKS}>)`, 'gi');
// A tag's attributes never run past the next "<", so markup with unfinished tags is read in one pass.
const P_AROUND_BLOCK = new RegExp(`<p>\\s*(</?${ALL_BLOCKS}[^<>]*>)\\s*</p>`, 'gi');
const P_BEFORE_BLOCK = new RegExp(`<p>\\s*(</?${ALL_BLOCKS}[^<>]*>)`, 'gi');
const P_AFTER_BLOCK = new RegExp(`(</?${ALL_BLOCKS}[^<>]*>)\\s*</p>`, 'gi');
const BR_AFTER_BLOCK = new RegExp(`(</?${ALL_BLOCKS}[^<>]*>)\\s*<br />`, 'gi');

/**
 * WordPress's automatic paragraphs (wpautop), as the classic editor stores posts: text separated by a blank line is a
 * paragraph of its own and a single line break inside one is a break. Markup already in blocks stays as it is.
 */
export function autop(html: string): string {
  if (!html.trim()) return '';
  // Preformatted text keeps its own lines.
  const kept: string[] = [];
  let text = eachPair(html, /<pre[\s>]/, /<\/pre>/, (m) => `<pre data-kept="${kept.push(m) - 1}"></pre>`);
  // A line break inside a tag is a space.
  text = text.replace(/<[^<>]*>/g, (m) => m.replace(/\n/g, ' '));
  text = text.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ');
  text = text.replace(/<br\s*\/?>\s*<br\s*\/?>/gi, '\n\n');
  text = text.replace(OPEN_BLOCK, '\n\n$1').replace(CLOSE_BLOCK, '$1\n\n');
  text = text.replace(/\n\s*\n(\s*\n)*/g, '\n\n');
  text = text
    .split(/\n\s*\n/)
    .filter((p) => p.trim())
    .map((p) => `<p>${p.trim()}</p>\n`)
    .join('');
  text = text.replace(/<p>\s*<\/p>/g, '');
  text = text.replace(P_AROUND_BLOCK, '$1').replace(P_BEFORE_BLOCK, '$1').replace(P_AFTER_BLOCK, '$1');
  text = text.replace(/ ?\n/g, '<br />\n');
  text = text.replace(BR_AFTER_BLOCK, '$1').replace(/<br \/>(\s*<\/?(?:p|li|div|dl|dd|dt|th|pre|td|ul|ol)[^<>]*>)/gi, '$1');
  return text.replace(/<pre data-kept="(\d+)"><\/pre>/g, (_m, i: string) => kept[Number(i)]);
}

/**
 * Each `open … close` pair in `text` (ignoring case) replaced by `fn` of the whole pair, in one forward scan: an
 * `open` with no `close` after it ends the scan, since none after it can have one either.
 */
function eachPair(text: string, open: RegExp, close: RegExp, fn: (whole: string) => string): string {
  // Found in the text itself, ignoring case: never in a lowercased copy, whose lengths can differ ("İ").
  const o = new RegExp(open.source, 'gi');
  const c = new RegExp(close.source, 'gi');
  let out = '';
  let i = 0;
  for (;;) {
    o.lastIndex = i;
    const a = o.exec(text);
    if (!a) break;
    c.lastIndex = a.index + a[0].length;
    const b = c.exec(text);
    if (!b) break;
    const end = b.index + b[0].length;
    out += text.slice(i, a.index) + fn(text.slice(a.index, end));
    i = end;
  }
  return out + text.slice(i);
}

/** Shortcodes WordPress and its common plugins write without a closing tag. */
export const LONE_SHORTCODES = new Set([
  'gallery',
  'video',
  'audio',
  'playlist',
  'embed',
  'contact-form',
  'contact-form-7',
  'gravityform',
  'wpforms',
  'ninja_form',
  'instagram-feed',
  'mc4wp_form'
]);

/**
 * WordPress shortcodes: [caption] around a picture becomes a figure with its caption, [embed] becomes its address, and
 * every other shortcode is removed (the text it wraps stays) and named in the report. A word in square brackets that
 * is no shortcode ("[sic]") stays as written.
 */
export function readShortcodes(
  html: string,
  report: HtmlReport,
  gallery?: GalleryPictures,
  budget = { left: MAX_POST_GALLERY_PICTURES }
): string {
  if (!html.includes('[')) return html;
  // Names that close somewhere are shortcodes, as are the usual lone ones and plugin names (with _ or -).
  const closing = new Set([...html.matchAll(/\[\/([a-z][a-z0-9_-]{0,40})\]/gi)].map((m) => m[1].toLowerCase()));
  const isShortcode = (n: string) => closing.has(n) || LONE_SHORTCODES.has(n) || /[_-]/.test(n);
  const note = (n: string) => {
    if (!report.shortcodes.includes(n) && report.shortcodes.length < 20) report.shortcodes.push(n);
  };
  let text = eachPair(html, /\[caption\b/, /\[\/caption\]/, (whole) => {
    const parts = /^\[caption\b([^\]]*)\]([\s\S]*)\[\/caption\]$/i.exec(whole);
    if (!parts) return whole;
    const [, attrs, inner] = parts;
    const pic = /^\s*((?:<a\b[^>]*>\s*)?<img\b[^>]*>(?:\s*<\/a>)?)([\s\S]*)$/i.exec(inner);
    if (!pic) return inner;
    const caption = pic[2].trim() || (/\bcaption=("|')([\s\S]*?)\1/i.exec(attrs)?.[2] ?? '');
    return `<figure>${pic[1]}${caption ? `<figcaption>${caption}</figcaption>` : ''}</figure>`;
  });
  text = text.replace(/\[embed\b[^\][]{0,2000}\]\s*(https?:\/\/[^\s[\]<>"]+)\s*\[\/embed\]/gi, (_m, url: string) => {
    report.embedLinks++;
    return `<p><a href="${url}">${url}</a></p>`;
  });
  // How many more gallery pictures this post may show (`budget`, shared by the pieces of one post's text).
  // Attributes never hold a bracket, and each part is either quoted or not, so a shortcode left open is given up on at
  // the next bracket: one pass, whatever the post holds. A gallery's pictures are written in that same pass, so nothing
  // they say (a description with "[audio]" in it) is read as a shortcode.
  // The [audio] and [video] players read as links, whose closing tags close them and are no shortcode removed.
  const players = { audio: 0, video: 0 };
  return text.replace(
    /\[(\/?)([a-z][a-z0-9_-]{0,40})\b((?:[^\]["']|"[^"\][]{0,12000}"|'[^'\][]{0,12000}'){0,12000})\]/gi,
    (whole, slash: string, name: string, attrs: string) => {
      const n = name.toLowerCase();
      if (n === 'gallery' && gallery && !slash) return galleryFigures(attrs, gallery, report, budget);
      // An [audio] or [video] player becomes a link to each file it plays (#3876), which the import brings with the post.
      if (n === 'audio' || n === 'video') {
        if (slash && players[n] > 0) {
          players[n]--;
          return '';
        }
        const files = slash
          ? []
          : playerSources([...shortcodeAttrs(attrs)].filter(([k]) => k === 'src' || PLAYER_FORMATS.has(k)).map(([, v]) => v));
        if (files.length) {
          players[n]++;
          return `<p>${files.map((f) => `<a href="${escapeAttr(f)}">${escapeHtml(fileLabel(f))}</a>`).join(' ')}</p>`;
        }
      }
      if (!isShortcode(n)) return whole;
      note(n);
      return '';
    }
  );
}

/** The most pictures one post's galleries bring, together. */
export const MAX_POST_GALLERY_PICTURES = 500;

/**
 * A shortcode's attributes by name, read as WordPress reads them: `name="value"`, `name='value'` or `name=value`, a
 * later one replacing an earlier one, and a self-closing slash not part of the last value. Quoted words without a name
 * are not attributes, so `title="ids=9"` names no pictures.
 */
function shortcodeAttrs(attrs: string): Map<string, string> {
  const out = new Map<string, string>();
  const trimmed = attrs.trimEnd();
  const text = trimmed.endsWith('/') ? trimmed.slice(0, -1) : trimmed;
  for (const m of text.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))|"[^"]*"|'[^']*'|\S+/g)) {
    if (m[1]) out.set(m[1].toLowerCase(), decodeEntities(m[2] ?? m[3] ?? m[4] ?? ''));
  }
  return out;
}

/** The attributes of WordPress's [audio] and [video] shortcodes that name a file of the format they are named for. */
const PLAYER_FORMATS = new Set(['mp3', 'm4a', 'ogg', 'oga', 'wav', 'wma', 'flac', 'mp4', 'm4v', 'webm', 'ogv', 'wmv', 'flv', 'mov']);

/**
 * The files a player plays, each once, in order: WordPress adds `?_=1` to a player's own address so two players of one
 * file on a page differ, which names no other file.
 */
function playerSources(srcs: string[]): string[] {
  const out = new Set<string>();
  for (const raw of srcs) {
    const src = playerSource(raw);
    if (src) out.add(src);
    if (out.size >= MAX_PLAYER_FILES) break;
  }
  return [...out];
}

/** A player's file as its address names it, WordPress's `?_=1` aside. */
const playerSource = (raw: string) => raw.trim().replace(/[?&]_=\d+(?=#|$)/, '');

/** The most files one player is read as: a browser plays the first it can, so a long list names nothing more. */
const MAX_PLAYER_FILES = 8;

/** What a link to a player's file says: the file's name, as its address spells it. */
function fileLabel(src: string): string {
  const last = src.split(/[?#]/)[0].split('/').filter(Boolean).pop() ?? '';
  let name = last;
  try {
    name = decodeURIComponent(last);
  } catch {
    name = last;
  }
  return name.trim().slice(0, 200) || 'Download';
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const attachmentIds = (list: string | null) =>
  (list ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter((id) => /^\d{1,20}$/.test(id));

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * A [gallery] as its pictures, one figure after another, as WordPress chose them: the attachments `ids` (or `include`)
 * names, in that order, or else those attached to the post (`id` names another), less any `exclude` names. A picture
 * the export does not list is counted in the report, as is one past what the post's galleries may bring.
 */
function galleryFigures(attrs: string, gallery: GalleryPictures, report: HtmlReport, budget: { left: number }): string {
  const a = shortcodeAttrs(attrs);
  // An empty `ids` leaves `include` to say, as in WordPress.
  const named = attachmentIds(a.get('ids') || a.get('include') || null);
  const attached = named.length ? [] : gallery.attached(attachmentIds(a.get('id') ?? null)[0] ?? null);
  // Past what a post may bring, the gallery is only counted: no picture of it is looked at.
  if (budget.left <= 0) {
    report.galleryOverflow += named.length ? new Set(named).size : attached.length;
    return '';
  }
  let ids: readonly string[];
  if (named.length) ids = [...new Set(named)];
  else {
    const exclude = new Set(attachmentIds(a.get('exclude') ?? null));
    ids = exclude.size ? attached.filter((id) => !exclude.has(id)) : attached;
  }
  const lost: string[] = [];
  let out = '';
  for (const id of ids) {
    const pic = gallery.picture(id);
    if (!pic) lost.push(id);
    else if (budget.left <= 0) report.galleryOverflow++;
    else {
      budget.left--;
      // The caption is plain text, so nothing in it is read as markup, nor as the marks code stands in as (outsideCode).
      const caption = pic.caption?.replace(/[\uE000\uE001]/g, '');
      out += `<figure><img src="${escapeAttr(pic.src)}" alt="${escapeAttr(pic.alt.replace(/[\uE000\uE001]/g, ''))}">${caption ? `<figcaption>${escapeAttr(caption)}</figcaption>` : ''}</figure>`;
    }
  }
  if (lost.length || !ids.length) report.galleries.push({ pictures: ids.length, missing: lost.length, lost });
  return out;
}

// ---------------------------------------------------------------------------
// Markup into a tree
// ---------------------------------------------------------------------------

interface HElement {
  tag: string;
  attrs: Record<string, string>;
  children: HNode[];
}
type HNode = HElement | string;

const VOID = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
  'keygen',
  'frame'
]);
/** Elements whose text a dropped element's end tag written in it never ends. */
const RAW_IN_DROP = new Set(['script', 'style', 'textarea', 'xmp', 'noscript', 'noembed', 'noframes', 'iframe']);
/** Elements whose content is text up to their own end tag, never markup. */
const RAW = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'plaintext']);
/** Elements dropped with everything inside them. */
const DROP = new Set([
  'head',
  'template',
  'svg',
  'math',
  'object',
  'video',
  'audio',
  'canvas',
  'select',
  'button',
  'input',
  'embed',
  'map',
  'applet',
  'frameset',
  'frame',
  'dialog',
  'picture-source',
  'link',
  'meta',
  'base'
]);
/** Elements a pasted snippet drops with everything inside them that a page's reading keeps the words of. */
const MARKUP_DROP = new Set(['form']);
/** How many elements open inside a dropped one are kept track of. */
const MAX_UNSEEN_DEPTH = 512;
/** A drawing's markup, which a browser reads by rules of its own (SVG, MathML). */
const FOREIGN = new Set(['svg', 'math']);
/** Elements in a drawing whose content a browser reads as a page's (SVG's `foreignObject`, MathML's text). */
const INTEGRATION = new Set(['foreignobject', 'desc', 'title', 'mi', 'mo', 'mn', 'ms', 'mtext', 'annotation-xml']);
/** A page's elements that end a drawing left open where they start, as a browser ends it. */
const BREAKOUT = new Set([
  'b',
  'big',
  'blockquote',
  'body',
  'br',
  'center',
  'code',
  'dd',
  'div',
  'dl',
  'dt',
  'em',
  'embed',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'head',
  'hr',
  'i',
  'img',
  'li',
  'listing',
  'menu',
  'meta',
  'nobr',
  'ol',
  'p',
  'pre',
  'ruby',
  's',
  'small',
  'span',
  'strong',
  'strike',
  'sub',
  'sup',
  'table',
  'tt',
  'u',
  'ul',
  'var'
]);
/** A tag's name, as a browser reads it: to HTML's whitespace, a slash or the tag's end. */
const TAG_NAME = /[A-Za-z][^\t\n\f\r />]*/y;
/** A table's own parts, which start where a table is open whatever is left open in it. */
const TABLE_PARTS = new Set(['caption', 'colgroup', 'tbody', 'thead', 'tfoot', 'tr', 'td', 'th']);
/** Where a table holds its parts: what is written straight into one of these is shown before the table. */
const IN_TABLE = new Set(['table', 'tbody', 'thead', 'tfoot', 'tr', 'colgroup']);

/** Elements whose end tag may be left out: where one ends can't be told by counting its tags. */
const OPTIONAL_END = new Set([
  'p',
  'li',
  'dt',
  'dd',
  'option',
  'optgroup',
  'rb',
  'rt',
  'rtc',
  'rp',
  'tr',
  'td',
  'th',
  'thead',
  'tbody',
  'tfoot',
  'colgroup',
  'caption'
]);

const CLOSES_P = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'details',
  'div',
  'dl',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'ul',
  'dd',
  'dt'
]);
/** An element that ends the one before it at the same level, within its container. */
const SIBLING_ENDS: Record<string, { ends: string[]; within: string[] }> = {
  li: { ends: ['li'], within: ['ul', 'ol'] },
  dt: { ends: ['dt', 'dd'], within: ['dl'] },
  dd: { ends: ['dt', 'dd'], within: ['dl'] },
  tr: { ends: ['tr', 'td', 'th'], within: ['table', 'thead', 'tbody', 'tfoot'] },
  td: { ends: ['td', 'th'], within: ['tr', 'table'] },
  th: { ends: ['td', 'th'], within: ['tr', 'table'] }
};

/**
 * What reading a WordPress post's markup finds of its own places: the IDs its elements have (dropped ones too, and
 * old `<a name>` anchors), the footnotes its text numbers, and whether it has a footnotes block. Its text and its
 * notes share one, and so one budget of nodes.
 */
interface PostScan {
  nodes: number;
  ids: Set<string>;
  numbered: Set<string>;
  block: boolean;
}

/**
 * Read markup into a tree, closing what is left open. Counts what is dropped on the way. `post`: the post's own text.
 * With `players` (a WordPress post's, #3876), an audio or video player is a link to each file it plays instead.
 */
function parseHtml(
  html: string,
  report: HtmlReport,
  scan?: PostScan,
  post = false,
  players = false,
  published?: ReadHtmlOptions['published'],
  markup?: MarkupRead
): HNode[] {
  const root: HElement = { tag: '#root', attrs: {}, children: [] };
  const stack: HElement[] = [root];
  const budget = scan ?? { nodes: 0 };
  /**
   * Inside a dropped element: its name, and the names of the elements open inside it, so that it ends where a browser
   * ends it (#5561): at its own end tag, or one of an element around it, or where a browser ends one left open (a
   * drawing at a page's block, a menu at a field). One a published page never shows (#5395) is `hidden`. Text that is
   * never markup inside it is skipped whole.
   */
  let dropping: { tag: string; inner: string[]; hidden?: true } | null = null;
  /** A player being read: what stands in for it, and the addresses of the files it names (its own, its sources'). */
  let player: { el: HElement; srcs: string[] } | null = null;
  /** The player read, as its links; one that names no file is dropped, as every other player is. */
  const endPlayer = () => {
    if (!player) return;
    // Read as each came, each once.
    const files = player.srcs;
    if (!files.length) noteEmbed(report, '');
    player.el.children = files.flatMap((f, k): HNode[] => [
      ...(k ? [' '] : []),
      { tag: 'a', attrs: { href: f }, children: [fileLabel(f)] }
    ]);
    player = null;
  };
  const endDrop = () => {
    dropping = null;
    endPlayer();
  };
  const top = () => stack[stack.length - 1];
  /** Where what is read next goes: in the element open, or, written straight into a table, before the table (#5561). */
  const place = (n: HNode): { kids: HNode[]; at: number } => {
    const kids = top().children;
    const loose = typeof n === 'string' ? /[^\t\n\f\r ]/.test(n) : !TABLE_PARTS.has(n.tag) && n.tag !== 'table';
    if (loose && IN_TABLE.has(top().tag))
      for (let t = stack.length - 1; t > 0; t--)
        if (stack[t].tag === 'table') {
          const around = stack[t - 1].children;
          const at = around.lastIndexOf(stack[t]);
          if (at >= 0) return { kids: around, at };
          break;
        }
    return { kids, at: kids.length };
  };
  const add = (n: HNode) => {
    const { kids, at } = place(n);
    // Text beside text is one run: only a node added counts.
    if (typeof n === 'string' && typeof kids[at - 1] === 'string') return void (kids[at - 1] += n);
    if (++budget.nodes > MAX_NODES) throw new Error('it is too long to read.');
    kids.splice(at, 0, n);
  };
  const popTo = (i: number) => {
    stack.length = i;
  };
  const indexOfOpen = (tags: string[], within: string[] = []) => {
    for (let i = stack.length - 1; i > 0; i--) {
      if (tags.includes(stack[i].tag)) return i;
      if (within.includes(stack[i].tag)) return -1;
    }
    return -1;
  };
  const dropCount = (tag: string, attrs: Record<string, string>) => {
    // What a published page never shows on a large screen (an SVG sprite's icons) is nothing it shows left out.
    if (published && unseen(attrs, published)) return;
    if (tag === 'button' || tag === 'select' || (tag === 'input' && attrs.type?.toLowerCase() !== 'hidden')) report.forms++;
    else if (tag === 'svg' || tag === 'math' || tag === 'canvas') report.drawings++;
    else if (['object', 'video', 'audio', 'embed', 'applet', 'frameset', 'frame'].includes(tag))
      noteEmbed(report, attrs.src ?? attrs.data ?? '');
  };

  /** Raw elements with no end tag left in the markup. */
  const noEnd = new Set<string>();
  let i = 0;
  const n = html.length;
  while (i < n) {
    const lt = html.indexOf('<', i);
    const textEnd = lt < 0 ? n : lt;
    if (textEnd > i && !dropping) add(decodeEntities(html.slice(i, textEnd)));
    if (lt < 0) break;
    i = lt;
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      // Where WordPress shows the post's footnotes: never in code the post shows as text.
      // The post shows its footnotes: a footnotes block, never one in code the post shows as text.
      if (
        post &&
        scan &&
        !dropping &&
        end >= 0 &&
        /^\s*wp:footnotes\b/.test(html.slice(i + 4, Math.min(end, i + 64))) &&
        !stack.some((e) => e.tag === 'pre' || e.tag === 'code')
      )
        scan.block = true;
      i = end < 0 ? n : end + 3;
      continue;
    }
    // A drawing's CDATA is its text, whatever it holds, up to its own end: never in a page's own markup inside it.
    if (dropping && foreignNode(dropping) && html.startsWith('<![CDATA[', i)) {
      const end = html.indexOf(']]>', i + 9);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (html[i + 1] === '!' || html[i + 1] === '?') {
      const end = html.indexOf('>', i + 2);
      i = end < 0 ? n : end + 1;
      continue;
    }
    const closing = html[i + 1] === '/';
    const nameAt = closing ? i + 2 : i + 1;
    // A tag's name runs to a space, a slash or its end, as a browser reads it (`<textarea_widget>` is no text area).
    TAG_NAME.lastIndex = nameAt;
    const nameMatch = TAG_NAME.exec(html);
    if (!nameMatch) {
      // A "<" that starts no tag is text.
      if (!dropping) add('<');
      i++;
      continue;
    }
    // Only its ASCII letters are folded, as a browser folds them (`linK`, with a Kelvin sign, is no `link`).
    const tag = nameMatch[0].replace(/[A-Z]+/g, (c) => c.toLowerCase());
    // The attributes, up to the ">" outside quotes.
    let j = nameAt + nameMatch[0].length;
    const attrs: Record<string, string> = {};
    let selfClosing = false;
    while (j < n && html[j] !== '>') {
      const c = html[j];
      if (/\s/.test(c)) {
        j++;
        continue;
      }
      if (c === '/') {
        selfClosing = html[j + 1] === '>';
        j++;
        continue;
      }
      const an = /^[^\s/>=]+/.exec(html.slice(j, j + 256));
      if (!an) {
        j++;
        continue;
      }
      const name = an[0].toLowerCase();
      j += an[0].length;
      while (j < n && /\s/.test(html[j])) j++;
      let value = '';
      if (html[j] === '=') {
        j++;
        while (j < n && /\s/.test(html[j])) j++;
        const q = html[j];
        if (q === '"' || q === "'") {
          const end = html.indexOf(q, j + 1);
          value = html.slice(j + 1, end < 0 ? n : end);
          j = end < 0 ? n : end + 1;
        } else {
          const v = /^[^\s>]*/.exec(html.slice(j, j + 4096))![0];
          value = v;
          j += v.length;
        }
      }
      if (!closing && !Object.hasOwn(attrs, name) && Object.keys(attrs).length < 64) attrs[name] = decodeEntities(value);
    }
    i = j < n ? j + 1 : n;
    if (scan && !closing) {
      if (attrs.id) scan.ids.add(attrs.id);
      if (tag === 'a' && attrs.name) scan.ids.add(attrs.name);
      if (post && attrs['data-fn']) scan.numbered.add(attrs['data-fn']);
    }

    if (closing) {
      if (dropping) {
        const inner = dropping.inner;
        const at = inner.lastIndexOf(tag);
        if (at >= 0) {
          inner.length = at;
          continue;
        }
        // In a page's own markup inside a drawing, an end tag of nothing open there is nothing, as a browser ignores it:
        // only a table's, whose reach a drawing doesn't stop, ends what is around it.
        if (!foreignNode(dropping) && hasDrawing(dropping) && tag !== 'table' && !TABLE_PARTS.has(tag)) continue;
        if (tag === dropping.tag) {
          endDrop();
          continue;
        }
        const apart = templated(dropping);
        // In a drawing, `</p>` and `</br>` break out of it as their start tags do (below).
        if (!apart && (tag === 'p' || tag === 'br') && drawnAt(dropping)) {
          const keep = pageDepth(dropping);
          if (keep >= 0) {
            inner.length = keep;
            continue;
          }
        }
        // A stray end tag is nothing; one of an element around it ends it too, and is read as any other.
        else if (apart || indexOfOpen([tag]) < 0) continue;
        endDrop();
      }
      if (tag === 'br') add({ tag: 'br', attrs: {}, children: [] });
      else if (tag === 'p' && indexOfOpen(['p']) < 0) continue;
      else {
        const at = indexOfOpen([tag]);
        if (at > 0) popTo(at);
      }
      continue;
    }
    // A page's own element breaks out of a drawing open in what is dropped (#5561): back to the page's markup within it,
    // or, where there is none, out of the dropped element, which a drawing then ends.
    let brokeOut = false;
    if (dropping && drawnAt(dropping) && breaksOut(tag, attrs)) {
      const keep = pageDepth(dropping);
      if (keep >= 0) dropping.inner.length = keep;
      else brokeOut = true;
    }
    if (dropping?.hidden && !brokeOut) {
      // One in a drawing closed at once (an SVG's own `<title/>`) holds no text; a page's own element is never closed so.
      if (RAW.has(tag) && !(selfClosing && drawnAt(dropping))) i = rawEnd(html, tag, i);
      else if (!VOID.has(tag) && !selfClosing && dropping.inner.length < MAX_UNSEEN_DEPTH) dropping.inner.push(tag);
      continue;
    }
    if (dropping && (brokeOut || endsDrop(dropping, tag, indexOfOpen(['table']) > 0))) {
      // A menu's own start tag only ends it, as does a page's head or body breaking out of a drawing, which a browser
      // then ignores; anything else that ends one is read as any other.
      const own = (tag === 'select' && dropping.tag === 'select') || tag === 'head' || tag === 'body';
      endDrop();
      if (own) continue;
    } else if (dropping) {
      // A script's or style's text inside it is skipped whole, an end tag written in it ending nothing; one left open
      // or closed at once (an SVG's own `<title/>`) skips nothing.
      if (RAW_IN_DROP.has(tag) && !selfClosing && !noEnd.has(tag)) {
        const end = rawEnd(html, tag, i, false);
        if (end >= 0) {
          i = end;
          continue;
        }
        // None after here is none after any later place either: never looked for again.
        noEnd.add(tag);
      }
      if (!VOID.has(tag) && !selfClosing && dropping.inner.length < MAX_UNSEEN_DEPTH) dropping.inner.push(tag);
      // A player's sources, and the link it offers a browser that plays none of them.
      if (player && (tag === 'source' || tag === 'a') && (attrs.src ?? attrs.href)) {
        // Each file once as it comes, so repeats of one never crowd out another.
        const src = playerSource((attrs.src ?? attrs.href)!);
        if (src && player.srcs.length < MAX_PLAYER_FILES && !player.srcs.includes(src)) player.srcs.push(src);
      }
      continue;
    }
    if (!closing && !dropping && !RAW.has(tag) && Object.keys(attrs).some((a) => a.startsWith('on'))) {
      report.scripts++;
      // A snippet's handlers are taken off here, never kept to be read.
      if (markup)
        for (const a of Object.keys(attrs))
          if (a.startsWith('on')) {
            delete attrs[a];
            markup.handlers++;
          }
    }
    if (RAW.has(tag)) {
      // Its content is never markup: skip to its end tag.
      i = rawEnd(html, tag, i);
      if (markup) {
        markup.dropped.set(tag, (markup.dropped.get(tag) ?? 0) + 1);
        continue;
      }
      if (tag === 'script') report.scripts++;
      else if (tag === 'textarea') report.forms++;
      else if (tag === 'iframe') add({ tag: 'iframe', attrs: { src: attrs.src ?? '' }, children: [] });
      else if (tag === 'noscript' || tag === 'noembed' || tag === 'noframes') {
        // What a page shows without scripts or frames: not the post's own words.
      }
      continue;
    }
    if ((DROP.has(tag) || (markup && MARKUP_DROP.has(tag))) && !markup?.keep.has(tag)) {
      if (markup) markup.dropped.set(tag, (markup.dropped.get(tag) ?? 0) + 1);
      if (players && (tag === 'audio' || tag === 'video')) {
        const el: HElement = { tag: 'span', attrs: {}, children: [] };
        add(el);
        player = { el, srcs: attrs.src && playerSource(attrs.src) ? [playerSource(attrs.src)] : [] };
        if (selfClosing) endPlayer();
        else dropping = { tag, inner: [] };
        continue;
      }
      dropCount(tag, attrs);
      if (!VOID.has(tag) && !selfClosing) dropping = { tag, inner: [] };
      continue;
    }
    // One whose end tag may be left out (`<p hidden>`) is read, so nothing after it is ever lost with it.
    if (published && !OPTIONAL_END.has(tag) && unseen(attrs, published)) {
      // A block ends an open paragraph before it is left out, as it would be read.
      if (CLOSES_P.has(tag)) {
        const p = indexOfOpen(['p'], ['li', 'td', 'th', 'blockquote', 'div', 'figure']);
        if (p > 0) popTo(p);
      }
      if (!VOID.has(tag) && !selfClosing) dropping = { tag, inner: [], hidden: true };
      continue;
    }
    if (CLOSES_P.has(tag)) {
      const p = indexOfOpen(['p'], ['li', 'td', 'th', 'blockquote', 'div', 'figure']);
      if (p > 0) popTo(p);
    }
    // A table's part starts where it belongs in its table, as a browser starts it (#5561): what was written straight into
    // the table, and shown before it, ends, and so do an open caption or column group, and a row or section the part
    // isn't within. A table started there ends the one open.
    if (TABLE_PARTS.has(tag) || tag === 'table') {
      let at = indexOfOpen(['table', 'tbody', 'thead', 'tfoot', 'tr', 'td', 'th', 'caption', 'colgroup']);
      if (at > 0 && tag !== 'table' && (stack[at].tag === 'caption' || stack[at].tag === 'colgroup')) {
        popTo(at);
        at = indexOfOpen(['table', 'tbody', 'thead', 'tfoot', 'tr']);
      }
      if (at > 0 && IN_TABLE.has(stack[at].tag) && stack[at].tag !== 'colgroup') {
        const within =
          tag === 'tr'
            ? ['table', 'tbody', 'thead', 'tfoot']
            : tag === 'td' || tag === 'th'
              ? ['table', 'tbody', 'thead', 'tfoot', 'tr']
              : ['table'];
        // Parts written with no table around them (a pasted row) stay where they are.
        const into = indexOfOpen(within);
        if (into > 0) popTo(tag === 'table' ? into : into + 1);
      }
    }
    // The tag is the export's own word: never a name every object has (`<constructor>`).
    const sib = Object.hasOwn(SIBLING_ENDS, tag) ? SIBLING_ENDS[tag] : undefined;
    if (sib) {
      const at = indexOfOpen(sib.ends, sib.within);
      if (at > 0) popTo(at);
    }
    // A cell written without its row is in one, as a browser fills it in.
    if ((tag === 'td' || tag === 'th') && ['table', 'tbody', 'thead', 'tfoot'].includes(top().tag) && stack.length < MAX_DEPTH - 1) {
      const row: HElement = { tag: 'tr', attrs: {}, children: [] };
      add(row);
      stack.push(row);
    }
    const el: HElement = { tag, attrs, children: [] };
    add(el);
    if (!VOID.has(tag) && !selfClosing && stack.length < MAX_DEPTH) stack.push(el);
  }
  // A player the markup left open still names its files.
  endPlayer();
  return root.children;
}

/**
 * Whether the start tag of `tag` ends the dropped element open, as a browser ends one left open (#5561): a drawing at a
 * page's own element outside its text, a menu at another menu, a field or (in a table) a table's part, and a button at
 * another button.
 */
function endsDrop(dropping: { tag: string; inner: string[] }, tag: string, inTable: boolean): boolean {
  // Nothing in a template inside it ends it, nor anything in a drawing's markup (a drawing's own `<button>`).
  if (templated(dropping) || drawnAt(dropping)) return false;
  if (dropping.tag === 'select')
    return tag === 'select' || tag === 'input' || tag === 'keygen' || tag === 'textarea' || (inTable && TABLE_PARTS.has(tag));
  return dropping.tag === 'button' && tag === 'button';
}

/** Whether a page's element starting in a drawing breaks out of it, as a browser reads one (#5561). */
const breaksOut = (tag: string, attrs: Record<string, string>) =>
  BREAKOUT.has(tag) || (tag === 'font' && ['color', 'face', 'size'].some((a) => Object.hasOwn(attrs, a)));

/**
 * Whether what starts inside the element open at `at` in a dropped element (-1: the dropped element itself; by default
 * the innermost) is a drawing's markup rather than a page's own: the nearest drawing, or element of one whose content
 * is a page's (an SVG `foreignObject`), says.
 */
function drawnAt(dropping: { tag: string; inner: string[] }, at = dropping.inner.length - 1): boolean {
  for (let k = at; k >= 0; k--) {
    if (FOREIGN.has(dropping.inner[k])) return true;
    if (INTEGRATION.has(dropping.inner[k])) return false;
  }
  return FOREIGN.has(dropping.tag);
}

/** How many of the elements open in a dropped element hold a page's own markup innermost, or -1 for none. */
function pageDepth(dropping: { tag: string; inner: string[] }): number {
  let drawn = FOREIGN.has(dropping.tag);
  let keep = drawn ? -1 : 0;
  dropping.inner.forEach((t, k) => {
    if (FOREIGN.has(t)) drawn = true;
    else if (INTEGRATION.has(t)) drawn = false;
    if (!drawn) keep = k + 1;
  });
  return keep;
}

/** Whether a dropped element is, or holds open, a page's template, whose content is kept apart from the page's. */
function templated(dropping: { tag: string; inner: string[] }): boolean {
  if (dropping.tag === 'template') return true;
  let drawn = FOREIGN.has(dropping.tag);
  for (const t of dropping.inner) {
    if (t === 'template' && !drawn) return true;
    if (FOREIGN.has(t)) drawn = true;
    else if (INTEGRATION.has(t)) drawn = false;
  }
  return false;
}

/** Whether the innermost element open in a dropped element (or it, with none) is a drawing's own element. */
function foreignNode(dropping: { tag: string; inner: string[] }): boolean {
  const n = dropping.inner.length;
  return n ? FOREIGN.has(dropping.inner[n - 1]) || drawnAt(dropping, n - 2) : FOREIGN.has(dropping.tag);
}

/** Whether a dropped element is a drawing or holds one open. */
const hasDrawing = (dropping: { tag: string; inner: string[] }) => FOREIGN.has(dropping.tag) || dropping.inner.some((t) => FOREIGN.has(t));

/** An element of markup read by parseMarkup: its tag in lower case, its attributes and what it holds. */
export type MarkupElement = HElement;
export type MarkupNode = HNode;

/** How parseMarkup reads: the elements it keeps that a post's reading drops, and what it took out, by tag. */
interface MarkupRead {
  keep: ReadonlySet<string>;
  dropped: Map<string, number>;
  handlers: number;
}

/**
 * `html` read into a tree as a post's is (#5512), what is left open closed as a browser closes it, with everything
 * active taken out: scripts, styles, frames, objects, embeds, media and forms with what they hold, each counted in
 * `dropped` by its tag, and every event handler attribute, counted in `handlers`. `keep` names elements read as any
 * other rather than dropped: a pasted snippet's buttons. Throws when it holds too many elements to read.
 */
export function parseMarkup(
  html: string,
  keep: readonly string[] = []
): { nodes: MarkupNode[]; dropped: Map<string, number>; handlers: number } {
  const read: MarkupRead = { keep: new Set(keep), dropped: new Map(), handlers: 0 };
  const nodes = parseHtml(html, emptyReport(), undefined, false, false, undefined, read);
  return { nodes, dropped: read.dropped, handlers: read.handlers };
}

/**
 * Whether a published page's element (#5395) is never seen on a large screen: marked hidden, styled out of sight, or of
 * classes the page's stylesheet hides there (`hidden`). What is only hidden from screen readers (`aria-hidden`)
 * is seen, and kept.
 */
function unseen(attrs: Record<string, string>, published: NonNullable<ReadHtmlOptions['published']>): boolean {
  const inline = displayOf(attrs.style ?? '');
  const classes = attrs.class?.trim() ? attrs.class.trim().split(/\s+/) : [];
  const sheet = classes.length || attrs.id ? published.display(new Set(classes), attrs.id) : null;
  // Its own style over the stylesheet's, unless only the stylesheet's is `!important`; `hidden` under either.
  const display = inline && (inline.important || !sheet?.important) ? inline : (sheet ?? inline);
  return display ? display.none : Object.hasOwn(attrs, 'hidden');
}

/** Whether a published page's element is one a browser never shows on a large screen (#5395). */
export function unseenOnPage(attrs: Record<string, string>, published: NonNullable<ReadHtmlOptions['published']>): boolean {
  return unseen(attrs, published);
}

/** What a rule's or an element's `display` is: whether it hides it, and whether it is `!important`. */
export interface Display {
  none: boolean;
  important: boolean;
}

/** The `display` declarations `declarations` (`a: b; c: d`) come to, as a browser reads them: the last `!important`, else the last. */
export function displayOf(declarations: string): Display | null {
  let out: Display | null = null;
  // Its comments and strings set aside, so neither's text is a declaration.
  const plain = declarations.replace(/\/\*(?:[^*]|\*(?!\/))*(?:\*\/|$)|"(?:[^"\\\n]|\\[\s\S])*"?|'(?:[^'\\\n]|\\[\s\S])*'?/g, (m) =>
    m.startsWith('/') ? ' ' : '""'
  );
  for (const declaration of plain.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon < 0 || declaration.slice(0, colon).trim().toLowerCase() !== 'display') continue;
    let value = declaration.slice(colon + 1).trim();
    const bang = value.lastIndexOf('!');
    const important =
      bang >= 0 &&
      value
        .slice(bang + 1)
        .trim()
        .toLowerCase() === 'important';
    if (important) value = value.slice(0, bang).trim();
    // One with no value is no declaration: a browser ignores it.
    if (!value) continue;
    const display = { none: value.toLowerCase() === 'none', important };
    if (!out || important || !out.important) out = display;
  }
  return out;
}

/** Where raw text started at `from` (a `<script>`'s, a `<textarea>`'s) ends: just past its end tag, or the input's end. */
function rawEnd(html: string, tag: string, from: number, toEnd = true): number {
  const end = new RegExp(`</${tag}(?=[\\t\\n\\f\\r />])`, 'gi');
  end.lastIndex = from;
  const m = end.exec(html);
  const close = m ? html.indexOf('>', m.index) : -1;
  // `toEnd`: one left open runs to the end of the markup; otherwise there is no end, -1.
  return close < 0 ? (toEnd ? html.length : -1) : close + 1;
}

/** A picture as the reader is told of it: its address, its description, and the other addresses it names. */
function imageOf(img: HElement): HtmlImage {
  const { src, alt, srcset } = img.attrs;
  // A lazy-loading script's own: the address it puts in `src`, and the candidates it puts in `srcset`.
  const lazy = img.attrs['data-src']?.trim() || img.attrs['data-lazy-src']?.trim();
  const lazySrcset = img.attrs['data-srcset']?.trim() || img.attrs['data-lazy-srcset']?.trim();
  return {
    src: src ?? '',
    alt: oneLine(alt ?? ''),
    ...(srcset?.trim() ? { srcset: srcset.trim() } : {}),
    ...(lazy ? { lazy } : {}),
    ...(lazySrcset ? { lazySrcset } : {})
  };
}

/** Where a WordPress post's footnotes go in its tree: at its end. */
const FOOTNOTES = '#footnotes';

function noteEmbed(report: HtmlReport, src: string) {
  if (report.embeds.length < 20) report.embeds.push(/^https?:\/\//i.test(src) ? src.slice(0, 300) : '');
}

// ---------------------------------------------------------------------------
// The tree the rich text reader takes
// ---------------------------------------------------------------------------

/** Kept as they are: the reader knows them. */
const KEEP = new Set([
  'p',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'ul',
  'ol',
  'li',
  'strong',
  'b',
  'em',
  'i',
  'br',
  'section',
  'article',
  'header',
  'footer',
  'code',
  'kbd',
  'samp',
  'tt',
  'pre',
  'hr',
  'table',
  'caption',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'td',
  'th'
]);
/** Blocks the reader has no kind of its own for: their words stay, as paragraphs. */
const AS_BLOCK = new Set([
  'main',
  'aside',
  'nav',
  'address',
  'details',
  'summary',
  'dl',
  'dt',
  'dd',
  'figcaption',
  'fieldset',
  'legend',
  'center',
  'hgroup',
  'menu',
  'form'
]);

/** Blocks that hold the lines of a quote's words: paragraphs, and an attribution's footer or line of its own. */
const QUOTE_LINE = new Set(['p', 'div', 'section', 'article', 'header', 'footer']);

/**
 * A quote's words as one quote (#3644): each paragraph, and the attribution under them (a block-editor Quote's or
 * Pullquote's `<cite>`, or a `<footer>`), on a line of its own, where a block per paragraph would show each as a quote
 * of its own. A quote holding more than words (a list, code, a heading, a picture, a quote within it) keeps its
 * blocks, read as before.
 */
function quoteLines(nodes: RichDomNode[]): RichDomNode[] {
  const lines: RichDomNode[][] = [];
  let line: RichDomNode[] = [];
  const close = () => {
    if (line.some((n) => /\S/.test(textOfDom(n)))) lines.push(line);
    line = [];
  };
  const inline = (n: RichDomNode): boolean =>
    typeof n === 'string' || (!QUOTE_LINE.has(n.tag) && !KEEP_BLOCK.has(n.tag) && !n.image && n.children.every(inline));
  const read = (list: RichDomNode[]): boolean => {
    for (const n of list) {
      if (typeof n !== 'string' && QUOTE_LINE.has(n.tag)) {
        close();
        if (!read(n.children)) return false;
        close();
      } else if (inline(n)) line.push(n);
      else return false;
    }
    return true;
  };
  if (!read(nodes)) return nodes;
  close();
  // A break that ends a paragraph shows nothing (as a block's last break shows nothing): the line break between it and
  // the next stands in its place. The last line's goes when its block is read.
  lines.slice(0, -1).forEach(dropEndBreak);
  return lines.flatMap((l, k) => (k ? [{ tag: 'br', children: [] }, ...l] : l));
}

/** Takes away the break that ends `nodes`, within the marks around it, unless words come after it. */
function dropEndBreak(nodes: RichDomNode[]): 'dropped' | 'shown' | 'none' {
  for (let k = nodes.length - 1; k >= 0; k--) {
    const n = nodes[k];
    if (typeof n === 'string') {
      if (/[^ \t\r\n\f]/.test(n)) return 'shown';
    } else if (n.tag === 'br') {
      nodes.splice(k, 1);
      return 'dropped';
    } else {
      const inner = dropEndBreak(n.children);
      if (inner !== 'none') return inner;
    }
  }
  return 'none';
}

/** Tags that make blocks of their own, which no line of a quote holds. */
const KEEP_BLOCK = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'ul',
  'ol',
  'li',
  'pre',
  'hr',
  'table',
  'caption',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'td',
  'th',
  'figure'
]);

function textOfDom(n: RichDomNode): string {
  return typeof n === 'string' ? n : n.children.map(textOfDom).join('');
}

const hasClass = (el: HElement, name: string) => (el.attrs.class ?? '').split(/\s+/).includes(name);
/** The language a block of code names in its class (`language-bash`, `lang-bash`), the convention highlighters read. */
const classLang = (el: HElement): string | undefined => {
  for (const c of (el.attrs.class ?? '').split(/\s+/)) {
    const lang = codeLang(/^lang(?:uage)?-(.+)$/.exec(c)?.[1]);
    if (lang) return lang;
  }
  return undefined;
};
const textOf = (n: HNode): string => (typeof n === 'string' ? n : n.children.map(textOf).join(''));
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The elements of `tag` within `el`, leaving out those within a `skip` element. */
function descendants(el: HElement, tag: string, out: HElement[] = [], skip?: string): HElement[] {
  for (const c of el.children) {
    if (typeof c === 'string' || c.tag === skip) continue;
    if (c.tag === tag) out.push(c);
    descendants(c, tag, out, skip);
  }
  return out;
}

/** The text of a node, leaving out its captions. */
const textBesideCaptions = (n: HNode): string =>
  typeof n === 'string' ? n : n.tag === 'figcaption' ? '' : n.children.map(textBesideCaptions).join('');

/** The address an embedded post or video shows: a WordPress embed block's own (its wrapper's, never its caption's), or its frame's. */
function embedAddress(el: HElement): string | null {
  const tried: string[] = [];
  if (/\bwp-block-embed\b/.test(el.attrs.class ?? '')) {
    // The block's own wrapper, a child of its figure: one inside its caption belongs to something else.
    const wrapper = childElements(el).find((c) => hasClass(c, 'wp-block-embed__wrapper'));
    if (wrapper) tried.push(oneLine(textBesideCaptions(wrapper)));
    tried.push(oneLine(textBesideCaptions(el)));
  }
  tried.push(descendants(el, 'iframe')[0]?.attrs.src ?? '');
  return tried.find((url) => /^https?:\/\/[^\s<>"]+$/i.test(url)) ?? null;
}

const childElements = (el: HElement) => el.children.filter((c): c is HElement => typeof c !== 'string');

/** What a WordPress post's own text names: its footnotes and the places its HTML gives an ID. */
interface PostPlaces {
  /** Each footnote's text, read, in order; null when they are not shown. */
  notes: HNode[][] | null;
  /** The footnotes' IDs and those the text's numbers name. */
  noteIds: Set<string>;
  /** The IDs the post's elements have (and its old `<a name>` anchors). */
  ids: Set<string>;
}

/** A link's place within a page, as its ID: `#note%201` is the place `note 1`. */
function fragmentId(hash: string): string {
  try {
    return decodeURIComponent(hash);
  } catch {
    return hash;
  }
}

/** Whether `href` goes to a footnote of the post or its number ('note'), or to another place the post names ('place'). */
function withinPost(places: PostPlaces, href: string | undefined): 'note' | 'place' | null {
  const t = href?.trim() ?? '';
  if (!/^#./.test(t)) return null;
  const id = fragmentId(t.slice(1));
  return places.noteIds.has(id) ? 'note' : places.ids.has(id) ? 'place' : null;
}

/** Blocks a footnote's text has no room for: one note is one item of the list, its paragraphs kept apart by line breaks. */
const NOTE_BLOCKS = new Set([
  'p',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'ul',
  'ol',
  'li',
  'section',
  'article',
  'header',
  'footer',
  'figure'
]);

function inlineOnly(nodes: RichDomNode[]): RichDomNode[] {
  const out: RichDomNode[] = [];
  /** Words came before: a block ended since then starts a new line. */
  let shown = false;
  let ended = false;
  const words = (n: RichDomNode) => {
    if (ended && shown) out.push({ tag: 'br', children: [] });
    ended = false;
    shown = true;
    out.push(n);
  };
  const walk = (list: RichDomNode[]) => {
    for (const n of list) {
      if (typeof n === 'string') {
        if (n.trim()) words(n);
        else out.push(n);
      } else if (!NOTE_BLOCKS.has(n.tag)) words({ ...n, children: inlineOnly(n.children) });
      // A picture in a note has no place in a line of text.
      else if (!n.image) {
        ended = true;
        walk(n.children);
        ended = true;
      }
    }
  };
  walk(nodes);
  return out;
}

/** The characters of their own that superscripts and subscripts have, for what they commonly hold. */
const SUP: Record<string, string> = { ...digits('⁰¹²³⁴⁵⁶⁷⁸⁹'), '+': '⁺', '-': '⁻', '−': '⁻', '=': '⁼', '(': '⁽', ')': '⁾', n: 'ⁿ', i: 'ⁱ' };
const SUB: Record<string, string> = { ...digits('₀₁₂₃₄₅₆₇₈₉'), '+': '₊', '-': '₋', '−': '₋', '=': '₌', '(': '₍', ')': '₎' };
function digits(forms: string): Record<string, string> {
  return Object.fromEntries([...forms].map((c, d) => [String(d), c]));
}

const isScript = (n: HNode) => typeof n !== 'string' && (n.tag === 'sup' || n.tag === 'sub');
const hasScript = (el: HElement): boolean => el.children.some((c) => typeof c !== 'string' && (isScript(c) || hasScript(c)));

function mapText(nodes: HNode[], map: Record<string, string>): HNode[] {
  return nodes.map((n) => (typeof n === 'string' ? [...n].map((c) => map[c] ?? c).join('') : { ...n, children: mapText(n.children, map) }));
}

/**
 * How a superscript or subscript is written on the line, which post text has no form for: with characters of its own
 * when every one it holds has them (m², CO₂, October¹), so its digits never join the number or word around it;
 * otherwise, holding a digit, in brackets after "^" or "_" (10^(-1.5), x_(i,2)), as is one holding another
 * (10^(2³), never 10²³). Letters alone, an ordinal's (19th), read as they are.
 */
function scriptForm(el: HElement): { map: Record<string, string> } | { mark: string } | null {
  const map = el.tag === 'sup' ? SUP : SUB;
  const text = textOf(el);
  if (!hasScript(el) && [...text].every((c) => /\s/.test(c) || Object.hasOwn(map, c))) return { map };
  return /\p{Nd}/u.test(text) ? { mark: el.tag === 'sup' ? '^' : '_' } : null;
}

/** A superscript or subscript on the line (see scriptForm). What it holds (a footnote marker's link) is kept. */
function raised(node: HElement, convertKids: (nodes: HNode[]) => RichDomNode[], report: HtmlReport): RichDomNode[] {
  if (!textOf(node).trim()) return [{ tag: 'span', children: convertKids(node.children) }];
  report.raised++;
  const form = scriptForm(node);
  if (form && 'map' in form) return [{ tag: 'span', children: convertKids(mapText(node.children, form.map)) }];
  const kids: RichDomNode = { tag: 'span', children: convertKids(node.children) };
  return form ? [`${form.mark}(`, kids, ')'] : [kids];
}

/**
 * An element's words as one line of text (a picture's caption): its superscripts and subscripts written on the line
 * as in the text, and what else it held counted as there.
 */
function lineText(n: HNode, report: HtmlReport): string {
  if (typeof n === 'string') return n;
  const inner = n.children.map((c) => lineText(c, report)).join('');
  if (!inner.trim()) return inner;
  if (n.tag === 's' || n.tag === 'strike' || n.tag === 'del') report.struck++;
  if (!isScript(n)) return inner;
  report.raised++;
  const form = scriptForm(n);
  return !form ? inner : 'map' in form ? [...inner].map((c) => form.map[c] ?? c).join('') : `${form.mark}(${inner})`;
}

function convert(
  nodes: HNode[],
  opts: ReadHtmlOptions,
  report: HtmlReport,
  pre = false,
  places?: PostPlaces,
  within: Within = {}
): RichDomNode[] {
  const out: RichDomNode[] = [];
  for (const node of nodes) {
    if (typeof node === 'string') {
      if (!pre) out.push(node);
      else node.split('\n').forEach((line, k) => (k && out.push({ tag: 'br', children: [] }), line && out.push(line)));
      continue;
    }
    const tag = node.tag;
    // The outermost list is told when its tables gave up pictures: then it puts its pictures after it (see below).
    const list: { tablePictures: boolean } | null = !within.list && (tag === 'ul' || tag === 'ol') ? { tablePictures: false } : null;
    const inside: Within = { table: within.table || tag === 'table', list: within.list ?? list ?? undefined };
    const convertKids = (children: HNode[]) => convert(children, opts, report, pre || node.tag === 'pre', places, inside);
    const kids = () => convertKids(node.children);
    if (tag === FOOTNOTES) {
      if (!places?.notes) continue;
      // Under a heading of their own: a list just before them would otherwise take them in, and renumber them.
      out.push({ tag: 'h2', children: ['Footnotes'] });
      // One item per note, so the text's numbers stay theirs; one with no words still holds its place.
      const items = places.notes.map((note) => {
        const words = inlineOnly(convert(note, opts, report, false, places));
        return { tag: 'li', children: richTextToPlain(blocksFromDom(words, {}).blocks).trim() ? words : ['—'] };
      });
      out.push({ tag: 'ol', children: items });
      places.notes = null;
    } else if (tag === 'img') {
      const key = opts.image(imageOf(node));
      if (key) out.push({ tag: 'figure', image: { assetId: key, alt: oneLine(node.attrs.alt ?? '') }, children: [] });
    } else if (tag === 'figure') {
      // Left out of a table (tablePictures), a picture is never the figure's: the table, read below, leaves it out.
      const all = descendants(node, 'img');
      const imgs = opts.tablePictures === false ? descendants(node, 'img', [], 'table') : all;
      if (imgs.length) {
        // Several pictures share no caption: it is left out, and so is what it held. In a block-editor gallery, a figure
        // of figures, each picture's own figure holds one of its own (#2230): the innermost one, read last.
        const own = new Map(
          all.length > 1
            ? descendants(node, 'figure').flatMap((f) =>
                descendants(f, 'img').length === 1 ? [[descendants(f, 'img')[0], f] as const] : []
              )
            : []
        );
        for (const img of imgs) {
          const holder = all.length === 1 ? node : own.get(img);
          const caption = holder
            ? oneLine(
                descendants(holder, 'figcaption')
                  .map((c) => lineText(c, report))
                  .join(' ')
              )
            : '';
          const key = opts.image(imageOf(img));
          if (key)
            out.push({
              tag: 'figure',
              image: { assetId: key, alt: oneLine(img.attrs.alt ?? ''), ...(caption ? { caption } : {}) },
              children: []
            });
        }
      } else {
        const url = embedAddress(node);
        if (url) {
          report.embedLinks++;
          out.push({ tag: 'p', children: [{ tag: 'a', href: url, children: [url] }] });
          // Its caption, as a paragraph under the link (#3643): the figure's own, not one of a figure inside it.
          for (const cap of childElements(node).filter((c) => c.tag === 'figcaption')) {
            const words = inlineOnly(convertKids(cap.children));
            if (richTextToPlain(blocksFromDom(words, {}).blocks).trim()) out.push({ tag: 'p', children: words });
          }
        } else if (descendants(node, 'iframe').length) for (const f of descendants(node, 'iframe')) noteEmbed(report, f.attrs.src ?? '');
        else out.push({ tag: 'div', children: kids() });
      }
    } else if (tag === 'iframe') noteEmbed(report, node.attrs.src ?? '');
    else if (tag === 'a' && places && withinPost(places, node.attrs.href)) {
      // A link to a place the post itself names (a note, its number): an entry's text has no such places. A footnote's
      // number is said with the footnotes.
      if (withinPost(places, node.attrs.href) === 'place') report.inPostLinks++;
      out.push({ tag: 'span', children: kids() });
    } else if (tag === 'a') {
      const href = node.attrs.href;
      const rel = relsFromAttribute(node.attrs.rel);
      out.push({
        tag: 'a',
        ...(href !== undefined ? { href } : {}),
        ...(node.attrs.target === '_blank' ? { newTab: true } : {}),
        ...(rel.length ? { rel } : {}),
        children: kids()
      });
    } else if (tag === 'sup' && places && Object.hasOwn(node.attrs, 'data-fn')) {
      // A block-editor footnote's number: it reads "[1]" rather than as a superscript, its note listed under Footnotes.
      out.push({ tag: 'span', children: ['[', ...kids(), ']'] });
    } else if (tag === 'sup' || tag === 'sub') out.push(...raised(node, convertKids, report));
    else if (tag === 's' || tag === 'strike' || tag === 'del') {
      if (textOf(node).trim()) report.struck++;
      out.push({ tag: 'span', children: kids() });
    } else if (tag === 'ul' && hasClass(node, 'so-task-list')) {
      // A Markdown task list (markdown.ts): a check list, which shows no item as done.
      report.ticked += node.children.filter((c) => typeof c !== 'string' && c.tag === 'li' && hasClass(c, 'so-task-done')).length;
      out.push({ tag, check: true, children: kids() });
    } else if (tag === 'pre' || tag === 'code') {
      const lang = classLang(node);
      out.push({ tag, ...(lang ? { lang } : {}), children: kids() });
    } else if (tag === 'blockquote') out.push({ tag, children: quoteLines(kids()) });
    else if (tag === 'table' && !within.table && (!pre || opts.tablePictures === false)) {
      // A table's cells hold words alone: each picture in them (a layout table's photos, #5300), a table's within them
      // too, comes after the table (its caption's before it), in the order they were in, so it is brought, or named as
      // missing, like any other.
      const above: RichDomNode[] = [];
      const below: RichDomNode[] = [];
      // In code, the picture is only taken out: its lines are the code's own.
      const take = (c: RichDomNode, into: RichDomNode[]) => (pre ? picturesOut(c, into) : withoutPictures([c], into)[0]);
      const children = kids().map((c) => (typeof c !== 'string' && c.tag === 'caption' ? take(c, above) : take(c, below)));
      if (opts.tablePictures === false) out.push({ tag, children });
      else {
        report.tablePictures += above.length + below.length;
        if (within.list && above.length + below.length) {
          within.list.tablePictures = true;
          for (const n of [...above, ...below]) if (typeof n !== 'string') FROM_TABLE.add(n);
        }
        pushAll(out, above);
        out.push({ tag, children });
        pushAll(out, below);
      }
    } else if (KEEP.has(tag)) out.push({ tag, children: kids() });
    else if (AS_BLOCK.has(tag)) out.push({ tag: 'div', children: kids() });
    else out.push({ tag: 'span', children: kids() });
    // A list whose tables gave up pictures puts every picture in it after it, in the order they were in: one within an
    // item would part its words into two items.
    if (list?.tablePictures) {
      const read = out.pop() as Exclude<RichDomNode, string>;
      const pictures: RichDomNode[] = [];
      out.push(withoutPictures([read], pictures)[0]);
      pushAll(out, pictures);
    }
  }
  return out;
}

/** Where convert is reading: within a table, and within a list, whose outermost one is told when a table in it gave up pictures. */
interface Within {
  table?: boolean;
  list?: { tablePictures: boolean };
}

/** `node` with every picture within it taken out, each put in `pictures` in the order it was read, and nothing else changed. */
function picturesOut(node: RichDomNode, pictures: RichDomNode[]): RichDomNode {
  if (typeof node === 'string') return node;
  const children: RichDomNode[] = [];
  for (const c of node.children) {
    if (typeof c !== 'string' && c.image) pictures.push(c);
    else children.push(picturesOut(c, pictures));
  }
  return { ...node, children };
}

/** Pictures a table within a list gave up: the list takes them out again, and they were on no line of its own. */
const FROM_TABLE = new WeakSet<Exclude<RichDomNode, string>>();

/** Puts each of `items` at the end of `out`: a page can have more pictures than one call takes as arguments. */
function pushAll(out: RichDomNode[], items: RichDomNode[]) {
  for (const n of items) out.push(n);
}

/** The tags convert makes that go on within a line; every other one starts lines of its own. */
const ON_THE_LINE = new Set(['a', 'span', 'strong', 'b', 'em', 'i', 'code', 'kbd', 'samp', 'tt']);

/**
 * `nodes` with every picture in them taken out, each put in `lifted` in the order it was read. Where a picture was, its
 * line reads as it did with the picture between: a line break that kept pictures alone on their line apart from the
 * words under it (a photo over a name) goes with them, and a picture between words still parts them (`Ann<img>Bob`
 * reads as two lines). `line` is what the line holds so far, across the marks it goes through.
 */
function withoutPictures(
  nodes: RichDomNode[],
  lifted: RichDomNode[],
  line: { holds: 'nothing' | 'pictures' | 'words' | 'words, then a picture' } = { holds: 'nothing' }
): RichDomNode[] {
  const out: RichDomNode[] = [];
  for (const n of nodes) {
    if (typeof n === 'string') {
      if (/[^ \t\r\n\f]/.test(n)) {
        if (line.holds === 'words, then a picture') out.push({ tag: 'br', children: [] });
        line.holds = 'words';
      }
      out.push(n);
    } else if (n.image && FROM_TABLE.has(n)) lifted.push(n);
    else if (n.image) {
      lifted.push(n);
      line.holds = line.holds === 'nothing' || line.holds === 'pictures' ? 'pictures' : 'words, then a picture';
    } else if (n.tag === 'br') {
      if (line.holds !== 'pictures') out.push(n);
      line.holds = 'nothing';
    } else if (ON_THE_LINE.has(n.tag)) out.push({ ...n, children: withoutPictures(n.children, lifted, line) });
    else {
      out.push({ ...n, children: withoutPictures(n.children, lifted) });
      line.holds = 'nothing';
    }
  }
  return out;
}

/**
 * A post's HTML as the blocks of an entry's text. Pictures carry the key `opts.image` gave them in place of an asset
 * ID, and links what `opts.link` made of them.
 */
export function htmlToRichText(html: string, opts: ReadHtmlOptions, report: HtmlReport = emptyReport()): RichText {
  let text = html;
  // Code shows its shortcodes as written: they are read only outside it.
  if (opts.shortcodes) text = outsideCode(text, (t) => readShortcodes(t, report, opts.gallery));
  if (opts.autop) text = autop(text);
  const scan: PostScan | undefined = opts.wordpress ? { nodes: 0, ids: new Set(), numbered: new Set(), block: false } : undefined;
  const parsed = parseHtml(text, report, scan, true, !!opts.wordpress, opts.published);
  const places = opts.wordpress && scan ? postPlaces(parsed, opts.wordpress.footnotes, report, scan, opts) : undefined;
  const tree = convert(parsed, opts, report, false, places);
  const { blocks, droppedLinks } = blocksFromDom(tree, {}, { link: opts.link });
  report.droppedLinks += droppedLinks;
  // A table larger than an article's table holds keeps its words, a row a paragraph, so the post still imports.
  return cleanBlocks(
    blocks.flatMap((b) => {
      if (!isTableBlock(b) || tableFits(b.rows)) return [b];
      report.tables++;
      return tableAsParagraphs(b);
    })
  );
}

/**
 * A piece of a WordPress post's HTML as htmlToRichText reads it before its markup (#2154): its shortcodes read outside
 * its code, then, with `paragraphs`, its paragraphs written. Each piece is made ready so once, and the pieces are then
 * read together with neither.
 */
export function wordpressHtml(
  html: string,
  report: HtmlReport,
  gallery: GalleryPictures | undefined,
  paragraphs: boolean,
  budget?: { left: number }
): string {
  const read = outsideCode(html, (t) => readShortcodes(t, report, gallery, budget));
  return paragraphs ? autop(read) : read;
}

/** `fn` applied to the parts of `html` outside its code (`<pre>` and `<code>`), which stays as written. */
function outsideCode(html: string, fn: (text: string) => string): string {
  if (!/<(?:pre|code)[\s>]/i.test(html)) return fn(html);
  const kept: string[] = [];
  // Each piece of code stands in as a mark no post holds, so nothing read around it reaches into it.
  const clean = html.replace(/[\uE000\uE001]/g, '');
  let text = eachPair(clean, /<pre[\s>]/, /<\/pre>/, (m) => `\uE000${kept.push(m) - 1}\uE001`);
  text = eachPair(text, /<code[\s>]/, /<\/code>/, (m) => `\uE000${kept.push(m) - 1}\uE001`);
  return fn(text).replace(/\uE000(\d+)\uE001/g, (_m, i: string) => kept[Number(i)]);
}

/**
 * What a WordPress post's text names: the footnotes it shows (at its end, when it has a footnotes block or numbers
 * some), the IDs its numbers and elements carry, and what its report says of them.
 */
function postPlaces(tree: HNode[], footnotes: Footnote[], report: HtmlReport, scan: PostScan, opts: ReadHtmlOptions): PostPlaces {
  const known = new Set(footnotes.map((f) => f.id));
  const shown = footnotes.length > 0 && (scan.block || footnotes.some((f) => scan.numbered.has(f.id)));
  // Notes the post doesn't show are never read: nothing of theirs reaches it. Each is an item of the post's text.
  if (shown && (scan.nodes += footnotes.length) > MAX_NODES) throw new Error('it is too long to read.');
  const notes = shown
    ? footnotes.map((f) => parseHtml(opts.shortcodes ? readShortcodes(f.content, report) : f.content, report, scan, false, true))
    : null;
  // At the post's end, where WordPress puts its footnotes block: nothing after them, so no list there can join theirs
  // (entries keep lists side by side as one) and no block moves past them.
  if (shown) tree.push({ tag: FOOTNOTES, attrs: {}, children: [] });
  report.footnotes = shown ? footnotes.length : 0;
  report.lostFootnotes = [...scan.numbered].filter((id) => !known.has(id)).length;
  return { notes, noteIds: new Set([...known, ...scan.numbered]), ids: scan.ids };
}

/** HTML as one line of plain text (a title, an excerpt): tags gone, references read, spaces collapsed. */
export function htmlToPlain(html: string, opts: Pick<ReadHtmlOptions, 'autop' | 'shortcodes'> = { autop: true }): string {
  return oneLine(richTextToPlain(htmlToRichText(html, { image: () => null, link: () => null, ...opts })));
}
