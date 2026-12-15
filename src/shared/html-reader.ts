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
import type { LinkValue, RichBlock, RichImageBlock, RichText, RichTextBlock } from './types';
import {
  blockId,
  cleanBlocks,
  codeLang,
  documentMode,
  isImageBlock,
  isListStart,
  isTableBlock,
  richTextToPlain,
  tableAsParagraphs,
  tableFits
} from './richtext';
import { wholeNumber } from './list-starts';
import { blocksFromDom, type RichDomNode } from './richtext-tree';
import { relsFromAttribute } from './link-rel';
import { decodeEntities } from './html-entities';
import { CAPTION_MAX } from './text-limits';

/** What reading a post's HTML left out or changed, for the import's report. */
export interface HtmlReport {
  /** Scripts and event handlers removed. */
  scripts: number;
  /** Frames, objects and media players removed: the address each showed, when it had one. */
  embeds: string[];
  /** Embedded videos and posts kept as a link to their address. */
  embedLinks: number;
  /**
   * A WordPress post's audio and video players, each kept as a link to download the files it plays (#3876), which no
   * longer play in place (#6193): how many of each, and how many of the videos showed a poster.
   */
  players: { audio: number; video: number; posters: number };
  /** The text tracks those players offered (captions, subtitles), by address, each once (#6193): a download link shows none. */
  tracks: string[];
  /** Form controls removed: fields, buttons and menus (a form's own words stay). */
  forms: number;
  /** An accordion's titles kept as headings above the text each one opened, which now always shows (#6218). */
  panels: number;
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
  /** Numbered lists that count otherwise here: backwards, in letters or Roman numerals, from a number no list begins at, or in a table. */
  renumbered: number;
  /** Done tasks of a Markdown task list, which became a check list's items with no tick. */
  ticked: number;
}

export const emptyReport = (): HtmlReport => ({
  scripts: 0,
  embeds: [],
  embedLinks: 0,
  players: { audio: 0, video: 0, posters: 0 },
  tracks: [],
  forms: 0,
  panels: 0,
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
  renumbered: 0,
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

/**
 * A picture as an import reads it, with the link around it on its page (#5976): where that goes, or null when its
 * address could not be kept. Absent for a picture that was no link, or whose link only opened the picture itself. An
 * import's alone: a page's pictures take it to their gallery, and no entry's text ever keeps it.
 */
export interface LinkedImageBlock extends RichImageBlock {
  link?: LinkValue | null;
}

/** The link an import read around a picture (see LinkedImageBlock), or undefined for any other block. */
export const pictureLink = (b: RichBlock): LinkValue | null | undefined => (isImageBlock(b) ? (b as LinkedImageBlock).link : undefined);

/**
 * A section heading as an import reads it with the ID the HTML gave it (#5967), which a link to that section names. An
 * import's alone: the section of a page that takes it as its heading takes the ID as its anchor, and no text ever keeps it.
 */
export interface AnchoredHeading extends RichTextBlock {
  /** A subheading (`h3`, `h4`) keeps its ID in its section's text instead (#6258). */
  type: 'h2' | 'h3' | 'h4';
  id?: string;
  /** Another element of the same text has the ID too, so it names neither. */
  shared?: true;
}

/** The ID an import read on a section heading (see AnchoredHeading), or undefined for any other block. */
export const headingId = (b: RichBlock): string | undefined => (b.type === 'h2' ? (b as AnchoredHeading).id : undefined);

export interface ReadHtmlOptions {
  /** The key a picture is known by in the import, or null to leave it out (the caller says why). */
  image: (img: HtmlImage) => string | null;
  /** Where a link goes, or null when its address cannot be kept. `picture` when it is asked for a picture the link is around. */
  link: (href: string, newTab: boolean, rel: string[], picture?: boolean) => LinkValue | null;
  /** True to say where the link around each picture goes (see LinkedImageBlock): what reads the text then does something with it. */
  pictureLinks?: true;
  /** Filled with the blocks of the text each top heading (`<h1>`) with words became, in order (#5977): a picture in one parts it into several. */
  topHeadings?: RichBlock[][];
  /**
   * True to keep the ID of each section heading (`<h1>` and `<h2>`) as its block's `id` (see AnchoredHeading), or the ID
   * of the element it opens when it has none (see wrapperIdsOnHeadings), and each subheading's (`<h3>` to `<h6>`) as its
   * own (see RichTextBlock.id, #6258).
   */
  headingIds?: true;
  /**
   * The ID each place in the text with one of its own keeps (#6187), or undefined for none: a heading's is its block's,
   * and any other element's (a footnote, the number that leads to it, an empty anchor) its first words' (see
   * RichSpan.id). For an entry's text, which alone keeps the second.
   */
  placeId?: (id: string) => string | undefined;
  /** The address the page's own are read from, which its pictures' and links' are read from to tell a link to the picture itself. */
  base?: string;
  /** Hears each link in a picture's caption, which is plain text and so keeps none (#5979). */
  captionLink?: (href: string) => void;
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
  published?: {
    display: (classes: ReadonlySet<string>, id?: string) => Display | null;
    /**
     * Whether an element is one the site's platform adds to every page it publishes, never its author's (#5644), such
     * as Framer's badge: left out with all it holds, whatever shows it.
     */
    platform?: (classes: ReadonlySet<string>, id?: string) => boolean;
  };
  /**
   * True to write a struck-through passage in words (#6241), since an entry's text has no strikethrough: a deletion
   * followed by what replaced it (`<del>£50</del> <ins>£30</ins>`) reads "£30 (was £50)", and any other struck passage
   * "(struck through: £50)", so a withdrawn price is never shown as current. Without it, its words are kept as ordinary
   * text. Either way it is counted (HtmlReport.struck).
   */
  struckInWords?: true;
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
 * Whether a bracketed tag is a shortcode by its name: it closes somewhere in the text (`closing`), or is one of the usual
 * lone ones or a plugin's (with _ or -).
 */
const namedShortcode = (n: string, closing: ReadonlySet<string>) => closing.has(n) || LONE_SHORTCODES.has(n) || /[_-]/.test(n);

/**
 * Whether a bracketed tag's form says it is a shortcode (#6128): attributes written as WordPress reads them
 * (`[table id=1]`, `[listing post_type="property"]`) or a closing slash (`[table /]`). A word in square brackets with
 * neither (`[sic]`, `[citation needed]`) is prose.
 */
const shortcodeForm = (attrs: string) => /^\s+[a-z_][a-z0-9_-]*\s*=|(?:^|\s)\/\s*$/i.test(attrs);

/**
 * Where a text's tags and comments are, as [start, end) pairs in order: a shortcode's form is read only outside them. A
 * tag is one only once it closes, its quoted values read whole (an `alt` holding `>` or `<!--`); a `<` in words (`a<b`)
 * or one whose unquoted part holds a bracket is none.
 */
function markupSpans(text: string): number[] {
  const out: number[] = [];
  const markup = /<!--[\s\S]*?(?:-->|$)|<\/?[a-z!][^<>"'[\]]*(?:(?:"[^"]{0,4000}"|'[^']{0,4000}')[^<>"'[\]]*)*>/gi;
  for (const m of text.matchAll(markup)) out.push(m.index, m.index + m[0].length);
  return out;
}

/** A Markdown link's address right after its words (`[label](…)`): the words are then no shortcode. */
const LINK_ADDRESS = /\([^\s()<>]{1,2000}\)/y;
const linkAddressAt = (text: string, at: number) => {
  LINK_ADDRESS.lastIndex = at;
  return LINK_ADDRESS.test(text);
};

/** Whether `at` falls inside one of `spans` (see markupSpans). */
function inSpans(spans: number[], at: number): boolean {
  let lo = 0;
  let hi = spans.length / 2;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid * 2 + 1] <= at) lo = mid + 1;
    else hi = mid;
  }
  return lo < spans.length / 2 && spans[lo * 2] <= at;
}

/**
 * WordPress shortcodes: [caption] around a picture becomes a figure with its caption, [embed] becomes its address, and
 * every other shortcode is removed (the text it wraps stays) and named in the report. A word in square brackets that
 * is no shortcode ("[sic]") stays as written (see namedShortcode and shortcodeForm).
 */
export function readShortcodes(
  html: string,
  report: HtmlReport,
  gallery?: GalleryPictures,
  budget = { left: MAX_POST_GALLERY_PICTURES }
): string {
  if (!html.includes('[')) return html;
  // Names that close somewhere are shortcodes (see namedShortcode).
  const closing = new Set([...html.matchAll(/\[\/([a-z][a-z0-9_-]{0,40})\]/gi)].map((m) => m[1].toLowerCase()));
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
  /** Where the text inside the [audio] and [video] players open is next read for their tracks: each part once (#6193). */
  let tracksFrom = 0;
  let spans: number[] | null = null;
  return text.replace(
    /\[(\/?)([a-z][a-z0-9_-]{0,40})\b((?:[^\]["']|"[^"\][]{0,12000}"|'[^'\][]{0,12000}'){0,12000})\]/gi,
    (whole, slash: string, name: string, attrs: string, at: number, all: string) => {
      const n = name.toLowerCase();
      // A shortcode in double brackets (`[[table id=1 /]]`) is WordPress's way of writing one as words: it stays.
      if (all[at - 1] === '[' && all[at + whole.length] === ']') return whole;
      if (n === 'gallery' && gallery && !slash) return galleryFigures(attrs, gallery, report, budget);
      // An [audio] or [video] player becomes a link to each file it plays (#3876), which the import brings with the post.
      if (n === 'audio' || n === 'video') {
        // The text tracks inside the players open up to here, which WordPress puts in them (#6193): marked as theirs,
        // so the reading names them where it keeps them (a track elsewhere in the text is no player's).
        const inside = () => {
          const out = players.audio + players.video > 0 && tracksFrom < at ? shortcodeTracks(all.slice(tracksFrom, at)) : '';
          tracksFrom = at + whole.length;
          return out;
        };
        if (slash && players[n] > 0) {
          const tracks = inside();
          players[n]--;
          return tracks;
        }
        const named = slash ? null : shortcodeAttrs(attrs);
        const files = named ? playerSources([...named].filter(([k]) => k === 'src' || PLAYER_FORMATS.has(k)).map(([, v]) => v)) : [];
        if (files.length) {
          const tracks = inside();
          players[n]++;
          // Marked as a player, which the reading counts where it keeps its links, with a video's poster (#6193).
          const poster = n === 'video' && named?.get('poster')?.trim() ? ` ${SHORTCODE_POSTER}=""` : '';
          return `${tracks}<p ${SHORTCODE_PLAYER}="${n}"${poster}>${files.map((f) => `<a href="${escapeAttr(f)}">${escapeHtml(fileLabel(f))}</a>`).join(' ')}</p>`;
        }
      }
      // A tag known only by its form is one in the text's words: never in a tag's attribute or a comment (a block's
      // settings), nor a link's words written as Markdown's (`[label mode=x](…)`).
      if (
        !namedShortcode(n, closing) &&
        (slash || !shortcodeForm(attrs) || linkAddressAt(all, at + whole.length) || inSpans((spans ??= markupSpans(all)), at))
      )
        return whole;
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

/** The most text tracks a report names. */
const MAX_TRACKS = 20;

/**
 * The marks an [audio] or [video] shortcode read as links leaves on them (#6193), on its paragraph (its kind, and
 * whether a video showed a poster) and on each text track its content held: the reading counts each where it keeps it.
 * Each run of the app names them afresh, so no post's own markup can pass for them.
 */
const SHORTCODE_MARK = `data-so${Math.random().toString(36).slice(2, 10)}`;
const SHORTCODE_PLAYER = `${SHORTCODE_MARK}-player`;
const SHORTCODE_POSTER = `${SHORTCODE_MARK}-poster`;
const SHORTCODE_TRACK = `${SHORTCODE_MARK}-track`;

/**
 * A text track's address, as a player offers it to a reader (#6193), or null for none: a track of data for scripts
 * (`kind="metadata"`) is no reader's.
 */
function trackSource(attrs: Record<string, string>): string | null {
  const src = attrs.src?.trim();
  return src && attrs.kind?.trim().toLowerCase() !== 'metadata' ? src : null;
}

/** A text track a player offered (#6193), named in the report by its address, each once. */
function noteTrack(report: HtmlReport, src: string) {
  if (report.tracks.length < MAX_TRACKS && !report.tracks.includes(src)) report.tracks.push(src);
}

/** The text tracks in a shortcode player's content, each marked as the player's (see SHORTCODE_TRACK). */
function shortcodeTracks(content: string): string {
  let out = '';
  // One in a comment is no track; a quoted value may hold a `>` (`label="A > B"`).
  const shown = content.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  for (const m of shown.matchAll(/<track\b((?:[^<>"']|"[^"]{0,2000}"|'[^']{0,2000}'){0,4000})\/?>/gi)) {
    const attrs = shortcodeAttrs(m[1]);
    const src = trackSource(Object.fromEntries(attrs));
    if (src) out += `<track ${SHORTCODE_TRACK}="" src="${escapeAttr(src)}">`;
  }
  return out;
}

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
const RAW_IN_DROP = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'noscript', 'noembed', 'noframes', 'iframe']);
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
  /** Its elements' own IDs (never an old `<a name>`), and those two or more of them have, which name none of them (#5967). */
  own: Set<string>;
  twice: Set<string>;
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
  /**
   * A player being read: what stands in for it, the addresses of the files it names (its own, its sources'), and what
   * the report says of it once read (#6193): its kind, whether it showed a poster, and the text tracks it offered.
   */
  let player: { el: HElement; srcs: string[]; kind: 'audio' | 'video'; poster: boolean; tracks: string[] } | null = null;
  /** The player read, as its links; one that names no file is dropped, as every other player is. */
  const endPlayer = () => {
    if (!player) return;
    // Read as each came, each once.
    const files = player.srcs;
    if (!files.length) noteEmbed(report, '');
    else {
      // It no longer plays in place, nor shows its poster or tracks: the report names it (#6193).
      report.players[player.kind]++;
      if (player.poster) report.players.posters++;
      for (const t of player.tracks) noteTrack(report, t);
    }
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
      if (attrs.id) {
        // As a browser matches a section: the ID exactly as written.
        (scan.own.has(attrs.id) ? scan.twice : scan.own).add(attrs.id);
        scan.ids.add(attrs.id);
      }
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
        // In a drawing, `</p>` and `</br>` break out of it as their start tags do (below).
        const breaks = (tag === 'p' || tag === 'br') && drawnAt(dropping);
        const keep = breaks ? pageDepth(dropping) : -1;
        if (keep >= 0) {
          inner.length = keep;
          continue;
        }
        const apart = templated(dropping);
        // Nothing in a template open inside it ends it, its own end tag included.
        if (apart && dropping.tag !== 'template') continue;
        if (tag === dropping.tag) {
          endDrop();
          continue;
        }
        // A stray end tag is nothing; one of an element around it ends it too, and is read as any other.
        if (!breaks && (apart || indexOfOpen([tag]) < 0)) continue;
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
      // Only a drawing's own element closes at once (`<path/>`, an SVG's own `<title/>`): a page's never does.
      const closed = selfClosing && (FOREIGN.has(tag) || drawnAt(dropping));
      // A script's or style's text inside it is skipped whole, an end tag written in it ending nothing; one left open,
      // closed at once, or a drawing's own (whose text is markup) skips nothing.
      if (RAW_IN_DROP.has(tag) && !closed && !noEnd.has(tag) && !drawnAt(dropping)) {
        const end = rawEnd(html, tag, i, false);
        if (end >= 0) {
          i = end;
          continue;
        }
        // None after here is none after any later place either: never looked for again.
        noEnd.add(tag);
      }
      if (!VOID.has(tag) && !closed && dropping.inner.length < MAX_UNSEEN_DEPTH) dropping.inner.push(tag);
      // A player's sources, and the link it offers a browser that plays none of them.
      if (player && (tag === 'source' || tag === 'a') && (attrs.src ?? attrs.href)) {
        // Each file once as it comes, so repeats of one never crowd out another.
        const src = playerSource((attrs.src ?? attrs.href)!);
        if (src && player.srcs.length < MAX_PLAYER_FILES && !player.srcs.includes(src)) player.srcs.push(src);
      }
      // The text tracks it offers (#6193), named once it is read, if it is a link.
      const track = player && tag === 'track' ? trackSource(attrs) : null;
      if (player && track && player.tracks.length < MAX_TRACKS && !player.tracks.includes(track)) player.tracks.push(track);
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
    // A button ends at the next one, as a browser ends it: an accordion title left open never takes one with it.
    if (tag === 'button' && !markup) {
      const at = indexOfOpen(['button']);
      if (at > 0) popTo(at);
    }
    // A published page's closed panels are hidden, so left out: its titles alone would ask what nothing answers.
    const title = tag === 'button' && !markup && !published && isPanelTitle(attrs, indexOfOpen(HEADINGS) > 0, indexOfOpen(['form']) > 0);
    // A player a shortcode became, where its links are kept, and the text tracks its content held (#6193).
    if (players && tag === 'p' && (attrs[SHORTCODE_PLAYER] === 'audio' || attrs[SHORTCODE_PLAYER] === 'video')) {
      report.players[attrs[SHORTCODE_PLAYER]]++;
      if (attrs[SHORTCODE_PLAYER] === 'video' && SHORTCODE_POSTER in attrs) report.players.posters++;
    }
    if (players && tag === 'track' && SHORTCODE_TRACK in attrs && attrs.src) noteTrack(report, attrs.src);
    if ((DROP.has(tag) || (markup && MARKUP_DROP.has(tag))) && !markup?.keep.has(tag) && !title) {
      if (markup) markup.dropped.set(tag, (markup.dropped.get(tag) ?? 0) + 1);
      if (players && (tag === 'audio' || tag === 'video')) {
        const el: HElement = { tag: 'span', attrs: {}, children: [] };
        add(el);
        player = {
          el,
          srcs: attrs.src && playerSource(attrs.src) ? [playerSource(attrs.src)] : [],
          kind: tag,
          poster: tag === 'video' && !!attrs.poster?.trim(),
          tracks: []
        };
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
    // A link left open ends at the next one, as a browser ends it: what follows that one is in neither.
    if (tag === 'a' && top().tag === 'a') popTo(stack.length - 1);
    const el: HElement = { tag, attrs, children: [] };
    add(el);
    if (!VOID.has(tag) && !selfClosing && stack.length < MAX_DEPTH) stack.push(el);
  }
  // A player the markup left open still names its files.
  endPlayer();
  return root.children;
}

const HEADINGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];
/** The classes of the button an accordion's title is written as: Kadence Blocks' and the block editor's own. */
const PANEL_TITLE = new Set(['kt-blocks-accordion-header', 'wp-block-accordion-heading__toggle']);

/**
 * Whether a button is the title of a panel it opens and closes (#6218): an accordion's by its class, or, written by
 * hand, one in a heading that says whether it is open, outside a form. Its words label the text after it, so they are
 * the post's own. One that submits or resets a form never is.
 */
function isPanelTitle(attrs: Record<string, string>, inHeading: boolean, inForm: boolean): boolean {
  if (/^(submit|reset)$/i.test(attrs.type ?? '')) return false;
  if ((attrs.class ?? '').split(/\s+/).some((c) => PANEL_TITLE.has(c))) return true;
  return inHeading && !inForm && Object.hasOwn(attrs, 'aria-expanded');
}

/** `nodes` without what is hidden from screen readers, as a panel title's open and close mark is. */
const spoken = (nodes: HNode[]): HNode[] =>
  nodes.flatMap((n): HNode[] =>
    typeof n === 'string' ? [n] : n.attrs['aria-hidden'] === 'true' ? [] : [{ ...n, children: spoken(n.children) }]
  );

/**
 * Whether the start tag of `tag` ends the dropped element open, as a browser ends one left open (#5561): a drawing at a
 * page's own element outside its text, a menu at another menu, a field or (in a table) a table's part, and a button at
 * another button.
 */
function endsDrop(dropping: { tag: string; inner: string[] }, tag: string, inTable: boolean): boolean {
  // Nothing in a template inside it ends it, nor anything in a drawing's markup (a drawing's own `<button>`).
  if (templated(dropping) || drawnAt(dropping)) return false;
  // A head left open ends where the page's body starts.
  if (dropping.tag === 'head') return tag === 'body';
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
 * is seen, and kept. What its platform adds to every page (#5644) is never the page's own, and is read as unseen
 * whatever shows it.
 */
function unseen(attrs: Record<string, string>, published: NonNullable<ReadHtmlOptions['published']>): boolean {
  const classes = attrs.class?.trim() ? attrs.class.trim().split(/\s+/) : [];
  const named = classes.length || attrs.id ? new Set(classes) : null;
  if (named && published.platform?.(named, attrs.id)) return true;
  const inline = displayOf(attrs.style ?? '');
  const sheet = named ? published.display(named, attrs.id) : null;
  // Its own style over the stylesheet's, unless only the stylesheet's is `!important`; `hidden` under either.
  const display = inline && (inline.important || !sheet?.important) ? inline : (sheet ?? inline);
  return display ? display.none : Object.hasOwn(attrs, 'hidden');
}

/**
 * Whether a published page's element is one a browser never shows on a large screen (#5395), or one its platform adds
 * to every page (#5644).
 */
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

/** Whether an element strikes its words through: `<s>`, `<strike>` or `<del>`. */
const isStruck = (n: HElement): boolean => n.tag === 's' || n.tag === 'strike' || n.tag === 'del';

/** Whether an element parts the words around it: a block, a picture, a frame or a line break. */
const partsWords = (tag: string): boolean =>
  KEEP_BLOCK.has(tag) || AS_BLOCK.has(tag) || QUOTE_LINE.has(tag) || tag === 'img' || tag === 'iframe' || tag === 'br';

/** Whether an element holds words alone, on one line: nothing within it that would part them. */
const holdsWordsAlone = (el: HElement): boolean =>
  el.children.every((c) => typeof c === 'string' || (!partsWords(c.tag) && holdsWordsAlone(c)));

/**
 * A struck passage of whole blocks, or of lines a break parts (#6241), as each of its runs of words struck on its own:
 * said in words, each keeps its brackets with it, and its blocks, pictures and code stay as they were.
 */
function struckLines(children: HNode[]): HNode[] {
  const out: HNode[] = [];
  let run: HNode[] = [];
  const close = () => {
    if (run.some((n) => textOf(n).trim())) {
      const line: HElement = { tag: 's', attrs: {}, children: run };
      STRUCK_LINES.add(line);
      out.push(line);
    } else out.push(...run);
    run = [];
  };
  for (const c of children) {
    if (typeof c === 'string' || (!partsWords(c.tag) && holdsWordsAlone(c))) {
      run.push(c);
      continue;
    }
    close();
    out.push(c.tag === 'pre' || !c.children.length ? c : { ...c, children: struckLines(c.children) });
  }
  close();
  return out;
}

/** The lines struckLines made, each counted once with the passage it was part of. */
const STRUCK_LINES = new WeakSet<HElement>();

/** Text that runs on into what follows it, or what comes before it: a correction there is inside a word or a number. */
const RUNS_ON = /[\p{L}\p{N}\p{Sc}]$/u;
const RUNS_FROM = /^(?:[\p{L}\p{N}]|[.,]\p{N})/u;
/** The text written right beside a correction, when it is text: an element beside it is a word of its own. */
const besideText = (n: HNode | undefined): string => (typeof n === 'string' ? n : '');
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

/** `el` with every picture in it taken out: a figure's caption's are read with the figure's own. */
const withoutImages = (el: HElement): HElement => ({
  ...el,
  children: el.children.flatMap((c) => (typeof c === 'string' ? c : c.tag === 'img' ? [] : withoutImages(c)))
});

const childElements = (el: HElement) => el.children.filter((c): c is HElement => typeof c !== 'string');

/** The captions in `el`, none of them one within another, leaving out those of a figure `apart` takes. */
const captionsOf = (el: HElement, apart?: (figure: HElement) => boolean): HElement[] =>
  childElements(el).flatMap((c) => (c.tag === 'figcaption' ? [c] : c.tag === 'figure' && apart?.(c) ? [] : captionsOf(c, apart)));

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
function lineText(n: HNode, report: HtmlReport, struckInWords = false, struck = false): string {
  if (typeof n === 'string') return n;
  const strikes = isStruck(n);
  const inner = n.children.map((c) => lineText(c, report, struckInWords, struck || strikes)).join('');
  if (!inner.trim()) return inner;
  if (strikes) {
    report.struck++;
    // A struck passage in a caption, written in words (struckInWords): one within another is said once, with it.
    return struckInWords && !struck ? `(struck through: ${inner.trim()})` : inner;
  }
  if (!isScript(n)) return inner;
  report.raised++;
  const form = scriptForm(n);
  return !form ? inner : 'map' in form ? [...inner].map((c) => form.map[c] ?? c).join('') : `${form.mark}(${inner})`;
}

/**
 * A `srcset`'s candidates, each its address and its width (`640w`) or density (`2x`), as a browser reads them: an
 * address runs to the first space, so one may hold commas (`?crop=0,0,100,100`).
 */
export function srcsetCandidates(srcset: string): Array<{ url: string; w?: number; x?: number }> {
  const out: Array<{ url: string; w?: number; x?: number }> = [];
  let i = 0;
  while (i < srcset.length) {
    while (i < srcset.length && /[\s,]/.test(srcset[i])) i++;
    let j = i;
    while (j < srcset.length && !/\s/.test(srcset[j])) j++;
    let url = srcset.slice(i, j);
    i = j;
    let descriptor = '';
    if (url.endsWith(',')) url = url.replace(/,+$/, '');
    else {
      // Its descriptors, up to the comma that ends them.
      let k = i;
      let depth = 0;
      while (k < srcset.length && (srcset[k] !== ',' || depth > 0)) {
        if (srcset[k] === '(') depth++;
        else if (srcset[k] === ')') depth = Math.max(0, depth - 1);
        k++;
      }
      descriptor = srcset.slice(i, k).trim();
      i = k + 1;
    }
    if (!url) continue;
    const w = /^(\d+)w$/i.exec(descriptor)?.[1];
    const x = /^(\d*\.?\d+)x$/i.exec(descriptor)?.[1];
    out.push({ url, ...(w ? { w: Number(w) } : {}), ...(x ? { x: Number(x) } : descriptor ? {} : { x: 1 }) });
  }
  return out;
}

/** Query names that ask for a picture file at another size or quality, or past a cache: never for another picture. */
const SAME_PICTURE = ['w', 'h', 'width', 'height', 'resize', 'fit', 'quality', 'strip', 'ssl', 'dpr', 'v', 'ver'];

/** Where a picture's address, or a link's, leads, read from the page's own. */
interface FileAddress {
  /** Its host, path and query, and the place it names in anything but a photo (a drawing's view, `map.svg#stage`). */
  at: string;
  /** Whether it names a picture file: nothing else is taken for a copy of one. */
  picture: boolean;
  /** The same for the file it is a copy of, as WordPress names one at another size (`-300x200`, `-scaled`). */
  whole: string;
}

function fileAddress(address: string, base = 'https://page.invalid/a/b/c/d/e/f/g/h/'): FileAddress | null {
  let u: URL;
  try {
    u = new URL(address.trim(), base);
    // WordPress.com's picture service holds the picture's own address in its path.
    if (/^i\d\.wp\.com$/.test(u.host)) u = new URL(`https:/${u.pathname}${u.search}`);
  } catch {
    return null;
  }
  const picture = /\.(?:avif|bmp|gif|hei[cf]|jfif|jpe?g|png|tiff?|webp)$/i.test(u.pathname);
  if (picture) for (const name of SAME_PICTURE) u.searchParams.delete(name);
  const whole = u.pathname.replace(/-\d+x\d+(\.\w+)$/, '$1').replace(/-scaled(\.\w+)$/, '$1');
  const rest = u.search + (picture ? '' : u.hash);
  return { at: u.host + u.pathname + rest, picture, whole: u.host + whole + rest };
}

/** A link around pictures: where it leads, as fileAddress reads it, what the import makes of it, and its own name, each read once. */
interface PictureAnchor {
  file: FileAddress | null;
  link?: LinkValue | null;
  name?: string;
}

/**
 * Whether a link to `file` only opens `img`: the picture's own address, or the picture file it shows, at another size as
 * its candidates or WordPress name one. A link to anything but a picture file is never taken for a copy of the picture.
 */
function opensItself(file: FileAddress | null, img: HtmlImage, base?: string): boolean {
  if (!file) return false;
  const read = (addresses: Array<string | undefined>) => addresses.flatMap((s) => (s?.trim() ? (fileAddress(s, base) ?? []) : []));
  const own = read([img.src, img.lazy]);
  if (own.some((o) => o.at === file.at)) return true;
  if (!file.picture) return false;
  // As a browser reads them: a lazy-loading script's in place of the picture's own, and one whose size can't be read is none.
  const candidates = srcsetCandidates(img.lazySrcset ?? img.srcset ?? '').flatMap((c) =>
    c.w !== undefined || c.x !== undefined ? c.url : []
  );
  return [...own, ...read(candidates)].some((o) => o.picture && (o.at === file.at || (o.whole !== o.at && o.whole === file.whole)));
}

/** The link around each picture in `el`, the nearest to it: `around` for one with none nearer. */
function linksAround(el: HElement, around: HElement | undefined, out = new Map<HElement, HElement>()): Map<HElement, HElement> {
  for (const c of childElements(el)) {
    if (c.tag !== 'img') linksAround(c, isLink(c) ? c : around, out);
    else if (around) out.set(c, around);
  }
  return out;
}
const isLink = (el: HElement) => el.tag === 'a' && el.attrs.href !== undefined;
const isLinkNode = (n: HNode | undefined) => typeof n === 'object' && isLink(n);

/**
 * A picture as it stands in the tree. One with a link around it has, for its asset ID, its place in `linked`, which
 * keeps its key and its link until the text's blocks are made (see htmlToRichText): the same picture can be shown twice
 * with two links, so the key alone does not say which. One with no description takes its link's own name.
 */
function pictureIn(
  key: string,
  img: HtmlImage,
  a: HElement | undefined,
  opts: ReadHtmlOptions,
  linked?: LinkedPictures
): { assetId: string; alt: string } {
  if (!linked || !opts.pictureLinks || !a) return { assetId: key, alt: img.alt };
  const href = a.attrs.href?.trim() ?? '';
  let anchor = linked.anchors.get(a);
  // A link that downloads the file is no way to open the picture.
  if (!anchor) linked.anchors.set(a, (anchor = { file: href && a.attrs.download === undefined ? fileAddress(href, opts.base) : null }));
  if (opensItself(anchor.file, img, opts.base)) return { assetId: key, alt: img.alt };
  if (anchor.link === undefined) {
    const read = href ? opts.link(href, a.attrs.target === '_blank', relsFromAttribute(a.attrs.rel), true) : null;
    // A picture's link to a file of the site's opens it unless it asks for a download (#6192), as a text link does.
    const link = read?.type === 'document' ? documentMode(read, a.attrs.download === undefined) : read;
    // A place on the page itself is none in the import's: its sections have no names of the old page's.
    anchor.link = link && link.type !== 'anchor' && (link.type !== 'url' || URL.canParse(link.target)) ? link : null;
  }
  linked.pictures.push({ key, link: anchor.link });
  if (!img.alt && anchor.link)
    anchor.name ??= oneLine((a.attrs['aria-label']?.trim() || a.attrs.title?.trim() || '').slice(0, MAX_LINK_NAME));
  return { assetId: `${LINKED}${linked.pictures.length - 1}`, alt: img.alt || anchor.name || '' };
}
const LINKED = '\u0000linked:';
/** The most of a link's own name a picture takes for its description. */
const MAX_LINK_NAME = 300;
interface LinkedPictures {
  pictures: Array<{ key: string; link: LinkValue | null }>;
  anchors: Map<HElement, PictureAnchor>;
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
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    // A File block's two links go to the one file with nothing between them: a space keeps their words two links.
    if (within.fileBlock && isLinkNode(i ? nodes[i - 1] : undefined) && isLinkNode(node)) out.push(' ');
    if (typeof node === 'string') {
      if (!pre) out.push(node);
      else node.split('\n').forEach((line, k) => (k && out.push({ tag: 'br', children: [] }), line && out.push(line)));
      continue;
    }
    const tag = node.tag;
    const from = out.length;
    // The outermost list is told when its tables gave up pictures: then it puts its pictures after it (see below).
    const list: { tablePictures: boolean } | null = !within.list && (tag === 'ul' || tag === 'ol') ? { tablePictures: false } : null;
    const inside: Within = {
      table: within.table || tag === 'table',
      heading: within.heading || HEADINGS.includes(tag),
      list: within.list ?? list ?? undefined,
      link: isLink(node) ? node : within.link,
      linked: within.linked,
      fileBlock: within.fileBlock || hasClass(node, 'wp-block-file'),
      ...(within.struck ? { struck: true } : {})
    };
    const convertKids = (children: HNode[]) => convert(children, opts, report, pre || node.tag === 'pre', places, inside);
    const kids = () => convertKids(node.children);
    /** A caption that is no picture's own, as a paragraph of the text; one with no words adds nothing. */
    const captionParagraph = (cap: HElement) => {
      const words = inlineOnly(convertKids(cap.children));
      if (richTextToPlain(blocksFromDom(words, {}).blocks).trim()) out.push({ tag: 'p', children: words });
    };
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
    } else if (tag === 'button') {
      // Only a panel's title is still a button here (see isPanelTitle): a heading above the panel's text, which shows.
      // Unless those are all its words: a title read out by its own label is still shown.
      const said = spoken(node.children);
      const words = convertKids(/[\p{L}\p{N}]/u.test(said.map(textOf).join('')) ? said : node.children);
      if (!words.some((w) => textOfDom(w).trim())) continue;
      report.panels++;
      if (within.heading) out.push(...words);
      else out.push({ tag: 'h3', children: words });
    } else if (tag === 'img') {
      const img = imageOf(node);
      const key = opts.image(img);
      if (key) {
        out.push({ tag: 'figure', image: pictureIn(key, img, within.link, opts, within.linked), children: [] });
      }
    } else if (tag === 'figure') {
      // Left out of a table (tablePictures), a picture is never the figure's: the table, read below, leaves it out.
      const all = descendants(node, 'img');
      const imgs = opts.tablePictures === false ? descendants(node, 'img', [], 'table') : all;
      if (imgs.length) {
        // A picture or figure within a caption is the caption's: it makes no gallery of the figure.
        const photos = (f: HElement) => descendants(f, 'img', [], 'figcaption');
        const figures = descendants(node, 'figure', [], 'figcaption');
        const lone = all.length === 1 ? all[0] : photos(node).length === 1 ? photos(node)[0] : undefined;
        // In a block-editor gallery, a figure of figures, each picture's own figure holds one of its own (#2230): the
        // innermost one, read last. A caption in none of them is the one several pictures share.
        const own = new Map(lone ? [] : figures.flatMap((f) => (photos(f).length === 1 ? [[photos(f)[0], f] as const] : [])));
        const owned = new Set((lone ? [node] : [...own.values()]).flatMap((f) => captionsOf(f)));
        // A picture's own caption is plain text, so its links are only heard.
        for (const cap of owned) for (const a of descendants(cap, 'a')) if (a.attrs.href) opts.captionLink?.(a.attrs.href);
        // A shared one follows its own figure's last picture, an inner figure's first; one left out with its table has none.
        const after = new Map<HElement, HElement[]>();
        const read = new Set(imgs);
        for (const f of [node, ...figures].reverse()) {
          const last = photos(f)
            .filter((i) => read.has(i))
            .at(-1);
          // A figure with no picture has none to follow: its caption is the figure's around it.
          const shared = captionsOf(f, (inner) => photos(inner).length > 0).filter((c) => !owned.has(c));
          if (last && shared.length) after.set(last, [...(after.get(last) ?? []), ...shared]);
        }
        const around = linksAround(node, within.link);
        for (const img of imgs) {
          const holder = img === lone ? node : own.get(img);
          const line = (h: HElement, words: boolean, into: HtmlReport) =>
            oneLine(
              captionsOf(h)
                .map((c) => lineText(c, into, words))
                .join(' ')
            );
          const said = holder ? line(holder, opts.struckInWords === true, report) : '';
          // Struck words said in words never make a caption longer than a picture's may be: it would stop the sync.
          const caption = holder && said.length > CAPTION_MAX ? line(holder, false, emptyReport()) : said;
          const picture = imageOf(img);
          const key = opts.image(picture);
          if (key)
            out.push({
              tag: 'figure',
              image: { ...pictureIn(key, picture, around.get(img), opts, within.linked), ...(caption ? { caption } : {}) },
              children: []
            });
          // The caption several pictures share belongs to none of them: it follows them, once, its links kept (#6240).
          for (const cap of after.get(img) ?? []) captionParagraph(withoutImages(cap));
        }
      } else {
        const url = embedAddress(node);
        if (url) {
          report.embedLinks++;
          out.push({ tag: 'p', children: [{ tag: 'a', href: url, children: [url] }] });
          // Its caption, as a paragraph under the link (#3643): the figure's own, not one of a figure inside it.
          for (const cap of childElements(node).filter((c) => c.tag === 'figcaption')) captionParagraph(cap);
        } else if (descendants(node, 'iframe').length) for (const f of descendants(node, 'iframe')) noteEmbed(report, f.attrs.src ?? '');
        else out.push({ tag: 'div', children: kids() });
      }
    } else if (tag === 'iframe') noteEmbed(report, node.attrs.src ?? '');
    else if (tag === 'a' && places && withinPost(places, node.attrs.href)) {
      // A link to a place the post itself names (a note, its number): an entry's text has no such places. A footnote's
      // number is said with the footnotes.
      if (withinPost(places, node.attrs.href) === 'place' && (!opts.pictureLinks || textBesideCaptions(node).trim())) report.inPostLinks++;
      out.push({ tag: 'span', children: kids() });
    } else if (tag === 'a' && opts.pictureLinks && !textBesideCaptions(node).trim() && descendants(node, 'img').length) {
      // A link around pictures alone is theirs (see pictureIn): it has no words to be a link.
      out.push({ tag: 'span', children: kids() });
    } else if (tag === 'a') {
      const href = node.attrs.href;
      const rel = relsFromAttribute(node.attrs.rel);
      out.push({
        tag: 'a',
        ...(href !== undefined ? { href } : {}),
        ...(node.attrs.target === '_blank' ? { newTab: true } : {}),
        // A File block's title opens its file and its button, with `download`, saves it (#6191).
        ...(within.fileBlock && node.attrs.download === undefined ? { open: true } : {}),
        ...(rel.length ? { rel } : {}),
        // A link to a file of the site's opens it unless it asks for a download (#6192).
        download: node.attrs.download !== undefined,
        children: kids()
      });
    } else if (tag === 'sup' && places && Object.hasOwn(node.attrs, 'data-fn')) {
      // A block-editor footnote's number: it reads "[1]" rather than as a superscript, its note listed under Footnotes.
      out.push({ tag: 'span', children: ['[', ...kids(), ']'] });
    } else if (tag === 'sup' || tag === 'sub') out.push(...raised(node, convertKids, report));
    else if (isStruck(node)) {
      const words = !!textOf(node).trim();
      if (words && !STRUCK_LINES.has(node)) report.struck++;
      if (!opts.struckInWords || !words || pre || within.struck) out.push({ tag: 'span', children: kids() });
      // Whole blocks, or lines a break parts: each run of words is said struck on its own.
      else if (!holdsWordsAlone(node)) out.push({ tag: 'span', children: convertKids(struckLines(node.children)) });
      else {
        // An entry's text has no strikethrough (#6241): what was struck is said in words, so it never reads as current.
        const struckKids = () => convert(node.children, opts, report, false, places, { ...inside, struck: true });
        let j = i + 1;
        while (j < nodes.length && typeof nodes[j] === 'string' && !(nodes[j] as string).trim()) j++;
        const next = nodes[j];
        const pair = !!next && typeof next !== 'string' && next.tag === 'ins' && !!textOf(next).trim() && holdsWordsAlone(next);
        const replaced = () => ({ tag: 'span', children: convert((next as HElement).children, opts, report, false, places, inside) });
        const after = nodes[(pair ? j : i) + 1];
        // A correction inside a word or a number (`£<del>50</del><ins>30</ins>.00`) keeps it whole: what it reads now.
        // A struck passage with no replacement is always said, so nothing withdrawn is lost without a word.
        if (pair && (RUNS_ON.test(besideText(nodes[i - 1])) || RUNS_FROM.test(besideText(after)))) out.push(replaced());
        else if (pair) out.push(replaced(), ' (was ', { tag: 'span', children: struckKids() }, ')');
        else out.push('(struck through: ', { tag: 'span', children: struckKids() }, ')');
        if (pair) i = j;
      }
    } else if (tag === 'ul' && hasClass(node, 'so-task-list')) {
      // A Markdown task list (markdown.ts): a check list, which shows no item as done.
      report.ticked += node.children.filter((c) => typeof c !== 'string' && c.tag === 'li' && hasClass(c, 'so-task-done')).length;
      out.push({ tag, check: true, children: kids() });
    } else if (tag === 'ol') {
      const read = numberedLists(node, convertKids);
      if (read.lost || (within.table && read.lists.some((l) => /\S/.test(textOfDom(l))))) report.renumbered++;
      pushAll(out, read.lists);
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
    } else if (KEEP.has(tag)) {
      // A subheading's too, which it keeps in its section's text (#6258).
      const id = opts.headingIds && HEADINGS.includes(tag) ? node.attrs.id : undefined;
      out.push({ tag, children: kids(), ...(id ? { id } : {}) });
    } else if (AS_BLOCK.has(tag)) out.push({ tag: 'div', children: kids() });
    else out.push({ tag: 'span', children: kids() });
    if (opts.placeId && out.length > from) {
      const own = node.attrs.id || (tag === 'a' ? node.attrs.name : undefined);
      const id = own ? opts.placeId(own) : undefined;
      const first = out[from];
      if (id && typeof first !== 'string' && HEADINGS.includes(first.tag) && !within.list && !within.table) first.id ??= id;
      else if (id) {
        // Within what the element became, so its first words are the place's, or before what holds no words of its own.
        const mark: RichDomNode = { tag: 'span', id, children: [] };
        if (typeof first === 'string' || first.image || ['br', 'hr', 'pre', 'table'].includes(first.tag)) out.splice(from, 0, mark);
        else first.children.unshift(mark);
      }
    }
    // A list whose tables gave up pictures puts every picture in it after it, in the order they were in: one within an
    // item would part its words into two items.
    if (list?.tablePictures) {
      const read = out.splice(from);
      const pictures: RichDomNode[] = [];
      pushAll(out, withoutPictures(read, pictures));
      pushAll(out, pictures);
    }
  }
  return out;
}

const holdsPicture = (n: RichDomNode): boolean => typeof n !== 'string' && (!!n.image || n.children.some(holdsPicture));

/** A list's or an item's `type`, or its own style, that numbers it in letters or Roman numerals. */
const OTHER_NUMERALS = /^[aAiI]$/;
const OTHER_NUMERAL_STYLE = /list-style(?:-type)?\s*:[^;]*\b(?:lower|upper)-(?:alpha|latin|roman|greek)\b/i;

/**
 * A numbered list with the numbers a page shows beside its items (#5978): one list, or one after another where its
 * numbers jump (an item's own `value`, or an empty item, which no text keeps). `lost` when they cannot be kept: it
 * counts down, in letters or Roman numerals, or from a number no list begins at, or an item is a picture alone, which
 * stands outside the list.
 */
function numberedLists(node: HElement, read: (children: HNode[]) => RichDomNode[]): { lists: RichDomNode[]; lost: boolean } {
  const down = Object.hasOwn(node.attrs, 'reversed');
  let n = wholeNumber(node.attrs.start) ?? (down ? childElements(node).filter((c) => c.tag === 'li').length : 1);
  const lists: Array<Exclude<RichDomNode, string>> = [{ tag: 'ol', children: [] }];
  /** The number the next item has if it goes on in the last list; null while no item is in it. */
  let next: number | null = null;
  let lost = false;
  const otherNumerals = (li: HElement) =>
    OTHER_NUMERALS.test((li.attrs.type ?? '').trim()) || OTHER_NUMERAL_STYLE.test(li.attrs.style ?? '');
  for (const c of node.children) {
    const item = read([c]);
    if (typeof c !== 'string' && c.tag === 'li') {
      n = wholeNumber(c.attrs.value) ?? n;
      if (item.some((x) => /\S/.test(textOfDom(x)))) {
        if (next !== null && n !== next && down) lost = true;
        else if (n !== next) {
          if (next !== null) lists.push({ tag: 'ol', children: [] });
          lists[lists.length - 1].start = isListStart(n) ? n : 1;
          if (!isListStart(n)) lost = true;
        }
        next = n + 1;
        if (otherNumerals(c)) lost = true;
      } else if (item.some(holdsPicture)) lost = true;
      n += down ? -1 : 1;
    }
    pushAll(lists[lists.length - 1].children, item);
  }
  // One that counts down counts up from 1 instead: its first number would head numbers it never showed.
  if (down && lost) lists[0].start = 1;
  if (next !== null && otherNumerals(node)) lost = true;
  return { lists, lost };
}

/**
 * Where convert is reading: within a table, within a list, whose outermost one is told when a table in it gave up
 * pictures, and within a link, with where the pictures that have one are kept (see pictureIn).
 */
interface Within {
  table?: boolean;
  list?: { tablePictures: boolean };
  link?: HElement;
  linked?: LinkedPictures;
  heading?: boolean;
  fileBlock?: boolean;
  /** Inside a struck passage written in words (struckInWords): one struck within it is said once, with it. */
  struck?: boolean;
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

/** What the type of a top heading's blocks starts with while the text is read, before its place among them (see htmlToRichText). */
const TOP_HEADING = 'h1:';
/** What the type of a section heading with an ID starts with while the text is read, before its ID is put on it (see htmlToRichText). */
const SECTION_ID = 'h2#';

/**
 * A post's HTML as the blocks of an entry's text. Pictures carry the key `opts.image` gave them in place of an asset
 * ID, links what `opts.link` made of them, and, with `opts.pictureLinks`, a picture the link around it.
 */
export function htmlToRichText(html: string, opts: ReadHtmlOptions, report: HtmlReport = emptyReport()): RichText {
  let text = html;
  // Code shows its shortcodes as written: they are read only outside it.
  if (opts.shortcodes) text = outsideCode(text, (t) => readShortcodes(t, report, opts.gallery));
  if (opts.autop) text = autop(text);
  // A section heading's ID needs the text's other IDs too, to tell one two elements have (#5967).
  const scan: PostScan | undefined =
    opts.wordpress || opts.headingIds
      ? { nodes: 0, ids: new Set(), own: new Set(), twice: new Set(), numbered: new Set(), block: false }
      : undefined;
  const parsed = parseHtml(text, report, scan, true, !!opts.wordpress, opts.published);
  if (opts.headingIds) wrapperIdsOnHeadings(parsed);
  const places = opts.wordpress && scan ? postPlaces(parsed, opts.wordpress.footnotes, report, scan, opts) : undefined;
  const linked: LinkedPictures = { pictures: [], anchors: new Map() };
  const tree = convert(parsed, opts, report, false, places, { linked });
  // Each top heading's blocks have a type of their own until the text is cleaned, which makes every block anew, and so
  // does each section heading with an ID.
  const tops: RichBlock[][] = [];
  const ids: string[] = [];
  const { blocks, droppedLinks } = blocksFromDom(
    tree,
    {},
    {
      link: opts.link,
      ...(opts.topHeadings ? { topHeading: () => `${TOP_HEADING}${tops.push([]) - 1}` } : {}),
      ...(opts.headingIds ? { sectionId: (id: string) => `${SECTION_ID}${ids.push(id) - 1}` } : {})
    }
  );
  report.droppedLinks += droppedLinks;
  // A table larger than an article's table holds keeps its words, a row a paragraph, so the post still imports.
  const clean = cleanBlocks(
    blocks.flatMap((b) => {
      if (!isTableBlock(b) || tableFits(b.rows)) return [b];
      report.tables++;
      return tableAsParagraphs(b);
    })
  );
  if (opts.topHeadings) {
    for (const [i, b] of clean.entries()) {
      if (!b.type.startsWith(TOP_HEADING) || !('spans' in b)) continue;
      const heading: RichBlock = { type: 'h2', spans: b.spans };
      tops[Number(b.type.slice(TOP_HEADING.length))].push(heading);
      clean[i] = heading;
    }
    for (const t of tops) if (t.length) opts.topHeadings.push(t);
  }
  // A heading a picture parts keeps its ID on its first block. One another element of the text has too is said to be
  // shared, so it names neither, wherever else the page's text has it.
  const given = new Set<number>();
  if (ids.length)
    for (const [i, b] of clean.entries()) {
      if (!b.type.startsWith(SECTION_ID) || !('spans' in b)) continue;
      const at = Number(b.type.slice(SECTION_ID.length));
      const id = given.has(at) ? undefined : ids[at];
      given.add(at);
      const heading: AnchoredHeading = {
        type: 'h2',
        spans: b.spans,
        ...(id ? { id, ...(scan?.twice.has(id) ? { shared: true as const } : {}) } : {})
      };
      clean[i] = heading;
    }
  // A subheading's ID another element of the text has too is said to be shared as well (#6258).
  if (opts.headingIds && scan?.twice.size)
    for (const [i, b] of clean.entries()) {
      const id = b.type === 'h2' ? undefined : blockId(b);
      if (!id || !scan.twice.has(id)) continue;
      const heading: AnchoredHeading = { ...(b as AnchoredHeading), shared: true };
      clean[i] = heading;
    }
  if (!linked.pictures.length) return clean;
  return clean.map((b): RichBlock => {
    if (!isImageBlock(b) || !b.assetId.startsWith(LINKED)) return b;
    const { key, link } = linked.pictures[Number(b.assetId.slice(LINKED.length))];
    const picture: LinkedImageBlock = { ...b, assetId: key, link };
    return picture;
  });
}

/** The elements that only hold a part of a page, whose ID a heading opening them can take (see wrapperIdsOnHeadings). */
const HEADING_WRAPPERS = new Set(['div', 'section', 'article', 'header', 'hgroup', 'main']);

/**
 * Give each section heading (`<h1>`, `<h2>`) without an ID that opens an element with one, such as
 * `<section id="booking"><h2>…`, that element's ID (#6265): a link to the element goes to the part the heading heads.
 * The heading may sit inside wrappers of its own without IDs (`<div id="fees"><div class="container"><h2>…`). An ID
 * on anything else, or on an element whose first content is not such a heading, stays where it was.
 */
function wrapperIdsOnHeadings(nodes: HNode[]): void {
  for (const n of nodes) {
    if (typeof n === 'string') continue;
    const id = n.attrs.id;
    if (id && HEADING_WRAPPERS.has(n.tag)) {
      let at: HElement = n;
      for (;;) {
        const first = at.children.find((c) => typeof c !== 'string' || c.trim());
        if (!first || typeof first === 'string') break;
        if (first.tag === 'h1' || first.tag === 'h2') {
          if (!first.attrs.id) first.attrs.id = id;
          break;
        }
        if (first.attrs.id || !HEADING_WRAPPERS.has(first.tag)) break;
        at = first;
      }
    }
    wrapperIdsOnHeadings(n.children);
  }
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
