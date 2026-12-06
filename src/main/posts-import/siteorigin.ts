/**
 * SiteOrigin Page Builder layouts in a WordPress export (#2154). Page Builder keeps a page's rows and widgets apart from
 * its text: a classic-editor page in its `panels_data` meta (a PHP-serialized array), a block-editor page in the
 * `panelsData` of a `siteorigin-panels/layout-block` comment, and each SiteOrigin widget written into the text as a
 * `[siteorigin_widget]` shortcode holding its settings as JSON. Each is read here into widgets, in the order the layout
 * shows them, each one of the kinds the import can bring (see SoWidget), or named as one it can't.
 *
 * Nothing read is trusted: the serialized form is read by a reader of its own that makes plain arrays, objects, strings
 * and numbers (never PHP objects), bounded in depth and size, and every value is checked for its type where it is used.
 */
import { decodeEntities } from '@shared/html-entities';
import { parseVideoUrl } from '@shared/video';
import type { RichText } from '@shared/types';
import type { GutenbergLayout } from './gutenberg';

/** The deepest a serialized value or layout is read, and the most values one holds. */
const MAX_DEPTH = 48;
const MAX_VALUES = 200_000;
/** The most widgets one page's layout brings, and how deep layouts inside layouts are read. */
export const MAX_LAYOUT_WIDGETS = 400;
const MAX_LAYOUT_DEPTH = 4;
/** The most items one widget's list brings (features, panels, testimonials, columns). */
export const MAX_ITEMS = 60;
/** The longest plain field read: a title, a label, an address. */
export const FIELD_CHARS = 2000;
/** The longest rich field read: an editor's text. */
const RICH_CHARS = 2_000_000;

export type Value = string | number | boolean | null | Value[] | { [key: string]: Value };
export type Obj = { [key: string]: Value };

// ---------------------------------------------------------------------------
// PHP's serialized form
// ---------------------------------------------------------------------------

/**
 * A value PHP's `serialize()` wrote, as WordPress keeps an array in a post's meta: arrays become objects (or lists, when
 * their keys run 0, 1, 2...), and objects their properties. A string's length is in bytes; an export whose line breaks
 * lost their `\r` (or an editor saved without them) is still read. Undefined for anything else, or anything damaged.
 */
export function phpUnserialize(text: string): Value | undefined {
  // With each line break's lost `\r` put back first: the lengths of text that lost them can still land on a `";` in a
  // later value, while text that never had them can't be read with them. Then as written; then, line endings mixed, by
  // the nearest end that fits.
  // When both read whole but say different things, which it is can't be told: none is taken.
  const restored = /(^|[^\r])\n/.test(text) ? unserialize(text.replace(/\r?\n/g, '\r\n'), false) : undefined;
  const written = unserialize(text, false);
  if (restored !== undefined && written !== undefined)
    return JSON.stringify(restored).replace(/\\r\\n/g, '\\n') === JSON.stringify(written) ? written : undefined;
  return restored ?? written ?? unserialize(text, true);
}

function unserialize(text: string, lenient: boolean): Value | undefined {
  const bytes = Buffer.from(text, 'utf8');
  let at = 0;
  let count = 0;
  const fail = (): never => {
    throw new Error('damaged');
  };
  const expect = (ch: string) => {
    if (bytes[at] !== ch.charCodeAt(0)) fail();
    at++;
  };
  const until = (ch: string, max = 24): string => {
    const end = bytes.indexOf(ch.charCodeAt(0), at);
    if (end < 0 || end - at > max) fail();
    const s = bytes.toString('latin1', at, end);
    at = end + 1;
    return s;
  };
  const int = (s: string) => (/^-?\d{1,18}$/.test(s) ? Number(s) : fail());
  const str = (): string => {
    const len = int(until(':'));
    if (len < 0) fail();
    expect('"');
    const start = at;
    // A string ends where its length says, or, its `\r`s lost, as many bytes earlier as it lost: one for each line
    // break at most. The end where every line break before it lost one is taken first, since the bytes past a string's
    // real end (the next value's) may hold a `";` too; then the latest that fits.
    let end = start + len;
    const closes = (e: number) => bytes[e] === 0x22 && bytes[e + 1] === 0x3b;
    if (!closes(end) && !lenient) fail();
    if (!closes(end)) {
      const last = Math.min(end, bytes.length);
      // breaksBefore[i]: the line breaks in the string's first i bytes.
      const breaksBefore = new Uint32Array(last - start + 1);
      for (let i = start; i < last; i++) breaksBefore[i - start + 1] = breaksBefore[i - start] + (bytes[i] === 0x0a ? 1 : 0);
      let exact = -1;
      let fits = -1;
      for (let e = last - 1; e >= start; e--) {
        const lost = len - (e - start);
        const breaks = breaksBefore[e - start];
        // More lost than the whole of it has line breaks: no earlier end can be its own.
        if (lost > breaksBefore[last - start]) break;
        if (!closes(e) || lost > breaks) continue;
        if (fits < 0) fits = e;
        if (lost === breaks) {
          exact = e;
          break;
        }
      }
      end = exact >= 0 ? exact : fits;
      if (end < 0) fail();
    }
    at = end + 2;
    return bytes.toString('utf8', start, end);
  };
  const value = (depth: number): Value => {
    if (depth > MAX_DEPTH || ++count > MAX_VALUES) fail();
    const type = String.fromCharCode(bytes[at] ?? 0);
    at++;
    if (type === 'N') {
      expect(';');
      return null;
    }
    expect(':');
    if (type === 's') return str();
    if (type === 'i') return int(until(';'));
    if (type === 'b') {
      const b = until(';');
      return b === '1' ? true : b === '0' ? false : fail();
    }
    if (type === 'd') {
      const d = until(';', 40);
      // PHP writes INF and NAN as words: neither is a value a layout needs.
      if (/^-?(INF|NAN)$/.test(d)) return 0;
      return /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(d) ? Number(d) : fail();
    }
    if (type === 'a' || type === 'O') {
      // An object's class is read past, never used: its properties are read as an array's are.
      if (type === 'O') {
        const length = int(until(':'));
        expect('"');
        if (until('"', 200).length !== length) fail();
        expect(':');
      }
      const n = int(until(':'));
      if (n < 0 || n > MAX_VALUES) fail();
      expect('{');
      const out: Obj = Object.create(null) as Obj;
      let list = true;
      for (let i = 0; i < n; i++) {
        const k = value(depth + 1);
        if (typeof k !== 'string' && typeof k !== 'number') fail();
        if (k !== i) list = false;
        // A protected or private property's name starts with a NUL and its class: the name is what follows.
        const key = String(k).replace(/^\0[^\0]*\0/, '');
        out[key] = value(depth + 1);
      }
      expect('}');
      return list ? Object.values(out) : out;
    }
    return fail();
  };
  try {
    const v = value(0);
    return at === bytes.length || /^\s*$/.test(bytes.toString('utf8', at)) ? v : undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Reading values
// ---------------------------------------------------------------------------

export const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
export const obj = (v: unknown): Obj => (isObj(v) ? v : {});
/** A list, whether written as one or as an object keyed by number (as PHP and Page Builder's JSON both do). */
export const list = (v: unknown): Value[] => (Array.isArray(v) ? v : isObj(v) ? Object.values(v) : []);
/** A plain field: text or a number, on one line, its entities read. */
export const plain = (v: unknown, max = FIELD_CHARS): string =>
  typeof v === 'string'
    ? decodeEntities(v.slice(0, max * 4), true)
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max)
    : typeof v === 'number' && Number.isFinite(v)
      ? String(v)
      : '';
/** A rich field: HTML as written. */
export const rich = (v: unknown): string => (typeof v === 'string' ? v.slice(0, RICH_CHARS) : '');
export const truthy = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 'on' || v === 'true';
/** An attachment ID a media field names. */
export const attachment = (v: unknown): string => {
  const s = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : '';
  return /^[1-9]\d{0,19}$/.test(s) ? s : '';
};

/**
 * An address a SiteOrigin link field holds, as a link in a post's text would hold it: `post: 12` (its link chooser's
 * own form) as WordPress's address for post 12, anything else as written.
 */
export function soHref(v: unknown): string {
  const s = plain(v);
  const post = /^post:\s*(\d{1,20})$/i.exec(s);
  return post ? `/?p=${post[1]}` : s;
}

// ---------------------------------------------------------------------------
// Widgets
// ---------------------------------------------------------------------------

/** A link a widget shows: its words and where it goes. */
export interface SoButton {
  label: string;
  href: string;
  newTab: boolean;
}

/** A picture a widget shows: the attachment it names, else the address it gives. */
export interface SoPicture {
  id: string;
  url: string;
  alt: string;
}

/** A SiteOrigin widget as the import reads it. */
export type SoWidget =
  /** Text: an editor's, a text widget's or HTML. `autop`: written as the classic editor keeps it, paragraphs unmarked. */
  | { kind: 'text'; title: string; html: string; autop: boolean }
  | { kind: 'headline'; heading: string; sub: string }
  | { kind: 'button'; button: SoButton }
  | { kind: 'cta'; title: string; sub: string; button: SoButton | null }
  | { kind: 'hero'; frames: Array<{ html: string; buttons: SoButton[]; picture: SoPicture | null }> }
  /**
   * `pictures`: each item shows its picture, as a picture beside its words rather than an icon. `titleLinks`: each item's
   * link is its title's (#2491), never a link of its own under its words.
   */
  | {
      kind: 'features';
      title: string;
      items: Array<{ title: string; html: string; more: SoButton | null; picture: SoPicture | null }>;
      pictures?: true;
      titleLinks?: true;
    }
  /**
   * `tabs`: shown as tabs on the old site, each panel's title its tab's label (#2491). `heading`: the HTML of a heading
   * right above it on the old site (#3654), its section's heading, or above it in the text.
   */
  | { kind: 'accordion'; title: string; items: Array<{ title: string; html: string }>; tabs?: true; heading?: string }
  | {
      kind: 'testimonials';
      title: string;
      items: Array<{ name: string; role: string; html: string; picture: SoPicture | null; href: string }>;
    }
  | {
      kind: 'prices';
      title: string;
      columns: Array<{
        title: string;
        sub: string;
        price: string;
        per: string;
        featured: boolean;
        features: string[];
        button: SoButton | null;
      }>;
    }
  /** `caption`: its own; `libraryCaption`: its picture's in the media library, which the export lists (#2491). */
  | { kind: 'image'; title: string; picture: SoPicture; href: string; newTab: boolean; caption?: string; libraryCaption?: true }
  /** `heading`: as an accordion's. */
  | { kind: 'video'; title: string; url: string; file: string; heading?: string }
  /** Pictures shown together under the heading right above them on the old site (#3654): its HTML. */
  | { kind: 'gallery'; heading: string; pictures: Array<Extract<SoWidget, { kind: 'image' }>> }
  /** A line across the text (#2491). */
  | { kind: 'rule' }
  /** A widget the import can't bring: its class, as WordPress named it. */
  | { kind: 'unsupported'; name: string }
  /** Where the widgets past the most a layout brings were left out. */
  | { kind: 'more' }
  /** A block-editor layout of a page (#3874), and the block's own HTML, which the page's text takes in its place. */
  | { kind: 'gutenberg'; layout: GutenbergLayout; html: string };

const picture = (id: unknown, url: unknown, alt: unknown = ''): SoPicture | null => {
  const a = attachment(id);
  const u = plain(url);
  return a || u ? { id: a, url: u, alt: plain(alt) } : null;
};

const button = (text: unknown, url: unknown, newTab: unknown): SoButton | null => {
  const label = plain(text, 200);
  const href = soHref(url);
  return label || href ? { label, href, newTab: truthy(newTab) } : null;
};

/** A class as a widget's settings name it: SiteOrigin writes it with or without its namespace's slashes escaped. */
const className = (name: string) => name.replace(/\\\\/g, '\\').replace(/^\\/, '').slice(0, 200);

/** A widget of class `name`, from its settings, or null for one that shows nothing. */
export function readWidget(name: string, w: Obj): SoWidget | null {
  const cls = className(name);
  switch (cls) {
    case 'SiteOrigin_Widget_Editor_Widget':
      return { kind: 'text', title: plain(w.title), html: rich(w.text), autop: w.autop === undefined ? true : truthy(w.autop) };
    case 'WP_Widget_Text':
    case 'WP_Widget_Black_Studio_TinyMCE':
      // A text widget's paragraphs are WordPress's to add when it says so (`filter`), or when it is the visual editor's.
      return {
        kind: 'text',
        title: plain(w.title),
        html: rich(w.text),
        autop: truthy(w.filter) || w.filter === 'content' || truthy(w.visual)
      };
    case 'WP_Widget_Custom_HTML':
      return { kind: 'text', title: plain(w.title), html: rich(w.content), autop: false };
    case 'SiteOrigin_Widget_Headline_Widget': {
      const heading = plain(obj(w.headline).text);
      const sub = plain(obj(w.sub_headline).text);
      return heading || sub ? { kind: 'headline', heading, sub } : null;
    }
    case 'SiteOrigin_Widget_Button_Widget': {
      const b = button(w.text, w.url, w.new_window);
      return b ? { kind: 'button', button: b } : null;
    }
    case 'SiteOrigin_Widget_Cta_Widget': {
      const b = obj(w.button);
      return { kind: 'cta', title: plain(w.title), sub: plain(w.sub_title), button: button(b.text, b.url, b.new_window) };
    }
    case 'SiteOrigin_Widget_Hero_Widget':
    case 'SiteOrigin_Widget_Slider_Widget': {
      const frames = list(w.frames)
        .slice(0, MAX_ITEMS)
        .map((f) => {
          const frame = obj(f);
          const bg = obj(frame.background);
          return {
            html: rich(frame.content),
            buttons: list(frame.buttons).flatMap((b) => {
              const inner = obj(obj(b).button);
              const one = button(inner.text, inner.url, inner.new_window);
              return one ? [one] : [];
            }),
            picture: picture(
              bg.image || frame.foreground_image || frame.background_image,
              bg.image_fallback || frame.foreground_image_fallback || frame.background_image_fallback,
              bg.alt
            )
          };
        })
        .filter((f) => f.html.trim() || f.buttons.length || f.picture);
      return frames.length ? { kind: 'hero', frames } : null;
    }
    case 'SiteOrigin_Widget_Features_Widget': {
      const items = list(w.features)
        .slice(0, MAX_ITEMS)
        .map((f) => {
          const o = obj(f);
          const more = plain(o.more_text, 200);
          return {
            title: plain(o.title),
            html: rich(o.text),
            more: more ? button(more, o.more_url, w.new_window) : null,
            picture: picture(o.icon_image, o.icon_image_fallback)
          };
        })
        .filter((f) => f.title || f.html.trim());
      return items.length ? { kind: 'features', title: plain(w.title), items } : null;
    }
    case 'SiteOrigin_Widget_Accordion_Widget': {
      const items = list(w.panels)
        .slice(0, MAX_ITEMS)
        .map((p) => ({ title: plain(obj(p).title), html: rich(obj(p).content_text) }))
        .filter((p) => p.title || p.html.trim());
      return items.length ? { kind: 'accordion', title: plain(w.title), items } : null;
    }
    case 'SiteOrigin_Widgets_Testimonials_Widget':
    case 'SiteOrigin_Widget_Testimonials_Widget': {
      const items = list(w.testimonials)
        .slice(0, MAX_ITEMS)
        .map((t) => {
          const o = obj(t);
          return {
            name: plain(o.name),
            role: plain(o.location),
            html: rich(o.text),
            picture: picture(o.image, o.image_fallback, o.name),
            href: soHref(o.url)
          };
        })
        .filter((t) => t.html.trim() || t.name);
      return items.length ? { kind: 'testimonials', title: plain(w.title), items } : null;
    }
    case 'SiteOrigin_Widget_PriceTable_Widget': {
      const columns = list(w.columns)
        .slice(0, MAX_ITEMS)
        .map((c) => {
          const o = obj(c);
          return {
            title: plain(o.title),
            sub: plain(o.subtitle),
            // The price it sells at: its sale price, when it has one.
            price: plain(o.sale_price, 100) || plain(o.price, 100),
            per: plain(o.per, 100),
            featured: truthy(o.featured),
            features: list(o.features)
              .slice(0, MAX_ITEMS)
              .map((f) => plain(obj(f).text))
              .filter(Boolean),
            button: button(o.button, o.url, w.button_new_window)
          };
        })
        .filter((c) => c.title || c.price || c.features.length);
      return columns.length ? { kind: 'prices', title: plain(w.title), columns } : null;
    }
    case 'SiteOrigin_Widget_Image_Widget': {
      const p = picture(w.image, w.image_fallback, w.alt);
      return p ? { kind: 'image', title: plain(w.title), picture: p, href: soHref(w.url), newTab: truthy(w.new_window) } : null;
    }
    case 'WP_Widget_Media_Image': {
      const p = picture(w.attachment_id, w.url, w.alt);
      return p
        ? {
            kind: 'image',
            title: plain(w.title),
            picture: p,
            href: w.link_type === 'custom' || w.link_type === undefined ? soHref(w.link_url) : '',
            newTab: plain(w.link_target_blank) === '_blank'
          }
        : null;
    }
    case 'SiteOrigin_Widget_Video_Widget': {
      const v = obj(w.video);
      // Its own file: the first of its sources, as the widget now keeps them, or the one it kept before.
      // Its own file: the first its sources name, as the widget now keeps them, or the one it kept before; and the first
      // address of one, which plays whether or not the export lists the file.
      const sources = list(v.self_sources).map(obj);
      const external = plain(w.external_video ?? v.external_video ?? w.video_external);
      const file =
        sources.map((x) => attachment(x.self_video)).find(Boolean) || attachment(w.self_video ?? v.self_video ?? w.video_self_hosted);
      const fallback =
        sources.map((x) => plain(x.self_video_fallback)).find(Boolean) || plain(w.self_video_fallback ?? v.self_video_fallback);
      const self = (w.host_type ?? v.host_type) === 'self';
      const url = self ? fallback : external || fallback;
      return url || file ? { kind: 'video', title: plain(w.title), url, file: self || !url ? file : '' } : null;
    }
    case 'WP_Widget_Media_Video': {
      const url = plain(w.url);
      const file = attachment(w.attachment_id);
      return url || file ? { kind: 'video', title: plain(w.title), url, file } : null;
    }
    default:
      return { kind: 'unsupported', name: cls };
  }
}

// ---------------------------------------------------------------------------
// Layouts
// ---------------------------------------------------------------------------

/** Every widget of a layout's `panels_data`, in the order it shows them: row by row, column by column. */
export function layoutWidgets(data: unknown, depth = 0): SoWidget[] {
  const all = list(obj(data).widgets);
  const widgets = all.slice(0, MAX_LAYOUT_WIDGETS * 4);
  const place = (v: unknown) => {
    const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d{1,9}$/.test(v.trim()) ? Number(v) : 0;
    return Number.isFinite(n) ? n : 0;
  };
  const placed = widgets.map((w, i) => {
    const info = obj(obj(w).panels_info);
    return { w: obj(w), info, grid: place(info.grid), cell: place(info.cell), i };
  });
  placed.sort((a, b) => a.grid - b.grid || a.cell - b.cell || a.i - b.i);
  const out: SoWidget[] = [];
  let cut = all.length > widgets.length;
  for (const { w, info } of placed) {
    if (out.length >= MAX_LAYOUT_WIDGETS) {
      cut = true;
      break;
    }
    const name = typeof info.class === 'string' ? className(info.class) : '';
    if (!name) continue;
    // A layout inside a layout (Page Builder's own Layout Builder widget) brings its widgets in its place.
    if (name === 'SiteOrigin_Panels_Widgets_Layout' || name === 'SiteOrigin_Widget_Layout_Builder_Widget') {
      if (depth < MAX_LAYOUT_DEPTH) {
        const inner = layoutWidgets(layoutData(w.panels_data), depth + 1).filter((x) => x.kind !== 'more' || ((cut = true), false));
        if (inner.length > MAX_LAYOUT_WIDGETS - out.length) cut = true;
        out.push(...inner.slice(0, MAX_LAYOUT_WIDGETS - out.length));
      } else cut = true;
      continue;
    }
    const widget = readWidget(name, w);
    if (widget) out.push(widget);
  }
  // Said in the import's notes, never left out without a word.
  if (cut) out.push({ kind: 'more' });
  return out;
}

/** Whether `data` is a layout: one with its widgets listed. */
const isLayout = (data: unknown): data is Obj => isObj(data) && (Array.isArray(data.widgets) || isObj(data.widgets));

/** A layout's settings, as an object or as the JSON a layout inside another may keep them in. */
function layoutData(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  try {
    return JSON.parse(v) as unknown;
  } catch {
    // Unlike JSON's own null: a layout that can't be read.
    return undefined;
  }
}

/**
 * The layout a `panels_data` meta value holds: its widgets, `'damaged'` when it can't be read, or null when it holds
 * none at all.
 */
export function panelsMetaLayout(serialized: string): SoWidget[] | 'damaged' | null {
  const trimmed = serialized.trim();
  if (!trimmed) return null;
  // Written as JSON by some tools, serialized by WordPress.
  const data = trimmed.startsWith('{') ? layoutData(trimmed) : phpUnserialize(trimmed);
  if (isLayout(data)) return layoutWidgets(data);
  // An empty one, or one with no widgets at all (Page Builder turned off again), is no layout; one that can't be read,
  // or whose widgets are something else, is a damaged one.
  if (data === null || (Array.isArray(data) && !data.length) || (isObj(data) && !('widgets' in data))) return null;
  return 'damaged';
}

const LAYOUT_BLOCK = '<!-- wp:siteorigin-panels/layout-block';
const LAYOUT_BLOCK_END = '<!-- /wp:siteorigin-panels/layout-block -->';

/** A piece of a post's text: its own HTML, or a Page Builder layout found in it, in the order the text has them. */
export type SoPart = { html: string } | { widgets: SoWidget[]; damaged?: true };

/**
 * A block-editor post's text with each Page Builder layout block in it read: the HTML between them as it is. A block
 * whose settings can't be read brings nothing, as WordPress shows nothing without the plugin. Null when there is none.
 */
export function layoutBlockParts(content: string): SoPart[] | null {
  if (!content.includes(LAYOUT_BLOCK)) return null;
  const parts: SoPart[] = [];
  let i = 0;
  let found = false;
  // Once no block is closed further on, no other is looked for: each open block would read to the end again.
  let closers = true;
  for (;;) {
    const start = content.indexOf(LAYOUT_BLOCK, i);
    if (start < 0) break;
    const after = start + LAYOUT_BLOCK.length;
    // The name ends the comment's first word: a block named longer is another.
    if (!/\s/.test(content[after] ?? '')) {
      parts.push({ html: content.slice(i, after) });
      i = after;
      continue;
    }
    // A block's settings never hold `-->`: the editor writes its dashes escaped.
    const close = content.indexOf('-->', after);
    if (close < 0) break;
    found = true;
    parts.push({ html: content.slice(i, start) });
    let attrs = content.slice(after, close).trim();
    const lone = attrs.endsWith('/');
    if (lone) attrs = attrs.slice(0, -1).trim();
    let data: unknown;
    try {
      data = attrs ? (JSON.parse(attrs) as unknown) : null;
    } catch {
      data = undefined;
    }
    parts.push(isLayout(obj(data).panelsData) ? { widgets: layoutWidgets(obj(data).panelsData) } : { widgets: [], damaged: true });
    i = close + 3;
    // An open block's inner HTML is the plugin's own preview of the layout, never read again.
    if (!lone && closers) {
      const end = content.indexOf(LAYOUT_BLOCK_END, i);
      if (end >= 0) i = end + LAYOUT_BLOCK_END.length;
      else closers = false;
    }
  }
  if (!found) return null;
  parts.push({ html: content.slice(i) });
  return parts.filter((p) => !('html' in p) || p.html.trim());
}

const SHORTCODE = /\[siteorigin_widget\b([^\]]{0,400})\]([\s\S]*?)\[\/siteorigin_widget\]/gi;

/**
 * A classic post's text with each `[siteorigin_widget]` in it read from the settings it holds: the rest of the text as it
 * is. Null when it has none.
 */
export function shortcodeParts(content: string): SoPart[] | null {
  if (!/\[siteorigin_widget\b/i.test(content)) return null;
  // Only as far as the last closing tag: an opening one after it is closed nowhere, and reading on from each would read
  // the rest of the text again and again.
  let closed = -1;
  for (const m of content.matchAll(/\[\/siteorigin_widget\]/gi)) closed = m.index + m[0].length;
  if (closed < 0) return null;
  const head = content.slice(0, closed);
  const parts: SoPart[] = [];
  let i = 0;
  for (const m of head.matchAll(SHORTCODE)) {
    parts.push({ html: content.slice(i, m.index) });
    i = m.index + m[0].length;
    const cls = /\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[1]);
    const name = decodeEntities(cls?.[1] ?? cls?.[2] ?? '', true);
    // Its settings' attribute never holds a `<`, so each tag is read no further than the next one.
    const input = /<input\b[^<>]*?\svalue\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/i.exec(m[2]);
    let settings: Obj | null = null;
    try {
      const data = input ? (JSON.parse(decodeEntities(input[1] ?? input[2] ?? '', true)) as unknown) : null;
      // An instance with no settings is written as an empty list.
      const instance = obj(data).instance;
      settings = isObj(instance) || Array.isArray(instance) ? obj(instance) : null;
    } catch {
      settings = null;
    }
    const widget = name && settings ? readWidget(name, settings) : null;
    parts.push(settings ? { widgets: widget ? [widget] : [] } : { widgets: [], damaged: true });
  }
  parts.push({ html: content.slice(i) });
  return parts.filter((p) => !('html' in p) || p.html.trim());
}

/**
 * The parts of a WordPress item's text a Page Builder layout makes up, or null for an item built without one. A
 * block-editor item's layout blocks are read among its other blocks. A classic-editor item's `panels_data` is the
 * layout, whatever its text says (Page Builder writes its text from it); without one that can be read, its
 * `[siteorigin_widget]` shortcodes are.
 */
export function pageBuilderParts(content: string, panelsMeta: string | undefined): SoPart[] | null {
  const blocks = layoutBlockParts(content);
  // A block-editor post may hold a widget's shortcode between its blocks too.
  if (blocks) return blocks.flatMap((p) => ('html' in p ? (shortcodeParts(p.html) ?? [p]) : [p]));
  const meta = panelsMeta ? panelsMetaLayout(panelsMeta) : null;
  // A layout with nothing it can bring (all of it past the most a layout brings) leaves the text Page Builder wrote.
  if (Array.isArray(meta) && meta.some((w) => w.kind !== 'more')) return [{ widgets: meta }];
  const shortcodes = shortcodeParts(content);
  // A layout that can't be read leaves the text Page Builder wrote from it, said to be incomplete.
  if (meta === 'damaged') return [...(shortcodes ?? (content.trim() ? [{ html: content }] : [])), { widgets: [], damaged: true }];
  return shortcodes;
}

// ---------------------------------------------------------------------------
// As HTML
// ---------------------------------------------------------------------------

/** Text as HTML: never markup, nor a shortcode the post's reader would read (its brackets written as entities). */
export const esc = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\[/g, '&#91;')
    .replace(/\]/g, '&#93;');
const BUTTONS = /\[\s*buttons\s*\]/gi;
const anchor = (b: SoButton) => `<a href="${esc(b.href)}"${b.newTab ? ' target="_blank"' : ''}>${esc(b.label || b.href)}</a>`;
const heading = (level: number, text: string) => (text ? `<h${level}>${esc(text)}</h${level}>` : '');

/** How the HTML of a widget names a picture: its file's address, or null when the export lists no such picture. */
export type PictureSource = (p: SoPicture) => { src: string; alt: string; caption?: string } | null;

/**
 * A widget as HTML for a post's text (#2154), which the post's own reader then reads as it reads the rest: headings,
 * paragraphs, lists, quotes, links and pictures. `autop` writes the paragraphs a classic editor's text leaves unmarked.
 */
export function widgetHtml(w: SoWidget, src: PictureSource, autop: (html: string) => string): string {
  const img = (p: SoPicture | null) => {
    const found = p ? src(p) : null;
    return found ? `<img src="${esc(found.src)}" alt="${esc(p!.alt || found.alt)}">` : '';
  };
  const text = (html: string) => (html.trim() ? autop(html) : '');
  switch (w.kind) {
    case 'text':
      return heading(3, w.title) + (w.autop ? text(w.html) : w.html);
    case 'headline':
      return heading(2, w.heading) + (w.sub ? `<p>${esc(w.sub)}</p>` : '');
    case 'button':
      return `<p>${anchor(w.button)}</p>`;
    case 'cta':
      return heading(2, w.title) + (w.sub ? `<p>${esc(w.sub)}</p>` : '') + (w.button ? `<p>${anchor(w.button)}</p>` : '');
    case 'hero':
      return w.frames
        .map((f) => {
          const buttons = f.buttons.length ? `<p>${f.buttons.map(anchor).join(' ')}</p>` : '';
          // A frame places its buttons with `[buttons]`, or under its text without one.
          const placed = new RegExp(BUTTONS.source, 'i').test(f.html);
          const body = text(f.html.replace(BUTTONS, '\n\n[[so-buttons]]\n\n')).replace(
            /(?:<p>\s*)?\[\[so-buttons\]\](?:\s*<\/p>)?/g,
            () => buttons
          );
          return (f.picture ? `<p>${img(f.picture)}</p>` : '') + body + (placed ? '' : buttons);
        })
        .join('');
    case 'features':
      return (
        heading(2, w.title) +
        w.items
          .map((f) => {
            const linked = w.titleLinks && f.more?.href && f.title;
            const title = linked ? `<h3>${anchor({ ...f.more!, label: f.title })}</h3>` : heading(3, f.title);
            const shown = w.pictures ? img(f.picture) : '';
            return (shown ? `<p>${shown}</p>` : '') + title + text(f.html) + (f.more && !linked ? `<p>${anchor(f.more)}</p>` : '');
          })
          .join('')
      );
    case 'accordion':
      return (w.heading ?? '') + heading(2, w.title) + w.items.map((p) => heading(3, p.title) + text(p.html)).join('');
    case 'testimonials':
      return (
        heading(2, w.title) +
        w.items
          .map(
            (t) =>
              `<blockquote>${text(t.html)}</blockquote>${t.name || t.role ? `<p>${esc([t.name, t.role].filter(Boolean).join(', '))}</p>` : ''}`
          )
          .join('')
      );
    case 'prices':
      return (
        heading(2, w.title) +
        w.columns
          .map(
            (c) =>
              heading(3, c.title) +
              (c.sub ? `<p>${esc(c.sub)}</p>` : '') +
              (c.price ? `<p><strong>${esc(c.price)}</strong>${c.per ? ` ${esc(c.per)}` : ''}</p>` : '') +
              (c.features.length ? `<ul>${c.features.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>` : '') +
              (c.button ? `<p>${anchor(c.button)}</p>` : '')
          )
          .join('')
      );
    case 'image': {
      const shown = img(w.picture);
      if (!shown) return '';
      const linked = w.href ? `<a href="${esc(w.href)}"${w.newTab ? ' target="_blank"' : ''}>${shown}</a>` : shown;
      const caption = w.caption || (w.libraryCaption ? (src(w.picture)?.caption ?? '') : '');
      return heading(3, w.title) + (caption ? `<figure>${linked}<figcaption>${esc(caption)}</figcaption></figure>` : `<p>${linked}</p>`);
    }
    case 'video': {
      // Its own file when the export lists it, else its address.
      const url = (w.file ? (src({ id: w.file, url: '', alt: '' })?.src ?? '') : '') || w.url;
      return (w.heading ?? '') + (url ? `<p><a href="${esc(url)}">${esc(w.title || url)}</a></p>` : '');
    }
    case 'gallery':
      return w.heading + w.pictures.map((p) => widgetHtml(p, src, autop)).join('');
    case 'rule':
      return '<hr>';
    case 'gutenberg':
      return w.html;
    case 'unsupported':
    case 'more':
      return '';
  }
}

/** The widgets `parts` holds that the import can't bring, by class, each once. */
export function unsupportedWidgets(parts: SoPart[]): string[] {
  const names = new Set<string>();
  for (const p of parts) if ('widgets' in p) for (const w of p.widgets) if (w.kind === 'unsupported') names.add(w.name);
  return [...names];
}

// ---------------------------------------------------------------------------
// As a page's sections
// ---------------------------------------------------------------------------

/**
 * A section of the site's design a widget fills on an imported page (#2154): the design's component, and the props the
 * widget gives it. A picture's `assetId` is a media key until the import adds it to the library, and a link to another
 * imported page goes to `page:<key>`. Every prop it leaves out is filled in empty by the plan (see completeProps).
 */
export interface SoSection {
  componentId: string;
  props: Record<string, unknown>;
  /** Its options, by axis, where the design's own default isn't the widget's (#3874). */
  variants?: Record<string, string>;
}

/** What turning a widget into sections needs from the import: its pictures and links read as a post's text reads them. */
export interface SectionReader<L> {
  /** The picture as a media key and its description, or null when the export lists no such picture. */
  image: (p: SoPicture | null) => { assetId: string; alt: string } | null;
  /** Where a link goes, or null when its address can't be kept. */
  link: (href: string, newTab: boolean) => L | null;
  /** HTML as plain text, on one line. */
  plain: (html: string) => string;
  /** HTML as a section's rich text (#2491), its links read as `link` reads them; null when it holds what a section can't. */
  rich: (html: string) => RichText | null;
}

/** The most items a section of each list takes in the site's own design: a widget with more fills more sections. */
const SECTION_ITEMS = { features: 12, rows: 6, faq: 30, testimonials: 12, plans: 6 };

const chunks = <T>(items: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

/** The first heading of `html` as plain text, and the rest of it. */
function headingOf(html: string): { heading: string; rest: string } {
  const m = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/i.exec(html);
  return m ? { heading: m[2], rest: html.slice(0, m.index) + html.slice(m.index + m[0].length) } : { heading: '', rest: html };
}

/**
 * The sections widget `w` fills on a page, in order, or null for one that goes into the page's text instead: text,
 * headlines, buttons and pictures, which the page's own text and gallery sections hold, and anything with nothing to
 * show in a section.
 */
export function widgetSections<L>(w: SoWidget, r: SectionReader<L>): SoSection[] | null {
  const link = (b: SoButton | null) => (b?.href ? r.link(b.href, b.newTab) : null);
  // The words of a heading above it on the old site (#3654), its section's heading.
  const above = (w.kind === 'accordion' || w.kind === 'video') && w.heading ? r.plain(w.heading) : '';
  const action = (b: SoButton | null, label: string, to: string) =>
    b && b.label ? { [label]: b.label, ...(link(b) ? { [to]: link(b) } : {}) } : {};
  switch (w.kind) {
    case 'cta': {
      if (!w.title && !w.sub) return null;
      return [{ componentId: 'cta.banner', props: { heading: w.title, lead: w.sub, ...action(w.button, 'primaryLabel', 'primaryLink') } }];
    }
    case 'hero': {
      const out: SoSection[] = [];
      for (const f of w.frames) {
        const { heading, rest } = headingOf(f.html.replace(BUTTONS, ''));
        const title = r.plain(heading);
        // A frame with no heading has nothing for a hero to lead with: the widget goes into the page's text.
        if (!title) return null;
        const image = r.image(f.picture);
        const [one, two] = f.buttons.filter((b) => b.label);
        out.push({
          componentId: image ? 'hero.split' : 'hero.centered',
          // Under the page's introduction, which holds its title.
          props: {
            heading: title,
            headingLevel: 'h2',
            lead: r.plain(rest),
            ...action(one ?? null, 'primaryLabel', 'primaryLink'),
            ...action(two ?? null, 'secondaryLabel', 'secondaryLink'),
            ...(image ? { image } : {})
          }
        });
      }
      return out.length ? out : null;
    }
    case 'features':
      // Pictures beside words, row by row (#2491).
      if (w.pictures)
        return chunks(w.items, SECTION_ITEMS.rows).map((items, i) => ({
          componentId: 'features.alternating',
          props: {
            heading: i ? '' : w.title,
            // Its pictures on alternate sides, as the section shows them.
            items: items.map((f, j) => {
              const image = r.image(f.picture);
              return {
                title: f.title,
                text: r.plain(f.html),
                ...(image ? { image } : {}),
                side: j % 2 ? 'start' : 'end',
                ...(f.more ? action({ ...f.more, label: f.more.label || f.title }, 'linkLabel', 'link') : {})
              };
            })
          }
        }));
      return chunks(w.items, SECTION_ITEMS.features).map((items, i) => ({
        componentId: 'features.grid',
        props: {
          heading: i ? '' : w.title,
          items: items.map((f) => ({
            title: f.title,
            description: r.plain(f.html),
            ...(f.more ? action(f.more, 'linkLabel', 'link') : {})
          }))
        }
      }));
    case 'accordion': {
      // Tabs as tabs (#2491): each with its label, its text kept whole.
      const title = w.title || above;
      if (w.tabs && w.items.length >= 2 && w.items.length <= 6 && w.items.every((p) => p.title)) {
        const copies = w.items.map((p) => r.rich(p.html));
        if (copies.every((c): c is RichText => !!c && c.length > 0))
          return [
            { componentId: 'tabs.showcase', props: { heading: title, tabs: w.items.map((p, i) => ({ label: p.title, copy: copies[i] })) } }
          ];
      }
      // A question needs its answer, and an answer its question, as the site's list of them shows them, each answer with
      // its formatting and links; one with a picture, or anything else a section can't hold, keeps it all in the page's text.
      // A section's text holds no article heading: one is a subheading there, as in a text section.
      const drawer = (html: string): RichText => (r.rich(html) ?? []).map((b) => (b.type === 'h2' ? { ...b, type: 'h3' } : b));
      const items = w.items.map((p) => ({ question: p.title, answer: drawer(p.html) }));
      if (items.some((p) => !p.question || !p.answer.length)) return null;
      return chunks(items, SECTION_ITEMS.faq).map((list, i) => ({
        componentId: 'faq.list',
        props: { heading: i ? '' : title, items: list, structuredData: false }
      }));
    }
    case 'testimonials': {
      const items = w.items.map((t) => ({
        quote: r.plain(t.html),
        name: t.name,
        role: t.role,
        ...(r.image(t.picture) ? { portrait: r.image(t.picture) } : {})
      }));
      if (items.some((t) => !t.quote)) return null;
      return chunks(items, SECTION_ITEMS.testimonials).map((list, i) => ({
        componentId: 'testimonials.grid',
        props: { heading: i ? '' : w.title, items: list }
      }));
    }
    case 'prices':
      return chunks(w.columns, SECTION_ITEMS.plans).map((cols, i) => ({
        componentId: 'pricing.plans',
        props: {
          heading: i ? '' : w.title,
          plans: cols.map((c) => ({
            name: c.title,
            price: c.price,
            period: c.per,
            description: c.sub,
            features: c.features.length ? [{ type: 'ul', items: c.features.map((text) => [{ text }]) }] : [],
            ...action(c.button, 'actionLabel', 'actionLink')
          }))
        }
      }));
    case 'video':
      // A video on the old site alone is never fetched: it goes into the text as a link to it.
      return w.url && !w.file && /^https:\/\//i.test(w.url) && parseVideoUrl(w.url)
        ? [{ componentId: 'media.video', props: { ...(above ? { heading: above } : {}), title: w.title, url: { url: w.url } } }]
        : null;
    default:
      return null;
  }
}

/** What the import notes call a widget it can't bring: its class, without SiteOrigin's prefixes. */
export function widgetName(cls: string): string {
  const short = cls
    .replace(/^.*\\/, '')
    .replace(/^(SiteOrigin_Widgets?_|SiteOrigin_Panels_Widgets?_|WP_Widget_)/, '')
    .replace(/_Widget$/, '');
  return (short || cls).replace(/_/g, ' ').slice(0, 80);
}
