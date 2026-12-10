/**
 * Elementor layouts in a WordPress export (#2491). A page or post built with Elementor says so in its
 * `_elementor_edit_mode` meta (`builder`) and keeps its layout in `_elementor_data`: JSON, a list of elements, each a
 * section (with its columns), a flexbox or grid container, or a widget, nested in the order the page shows them. Its
 * text (`content:encoded`) is only the plain copy Elementor writes beside it, so the layout is read instead, into the
 * widgets SiteOrigin Page Builder's layouts are read into (see siteorigin.ts), and from there into a post's text or a
 * page's sections as theirs are.
 *
 * Nothing read is trusted: the JSON is bounded in size, its nesting and widgets are counted, and every setting is
 * checked for its type where it is used.
 */
import { LONE_SHORTCODES } from '@shared/html-reader';
import {
  MAX_ITEMS,
  MAX_LAYOUT_WIDGETS,
  attachment,
  esc,
  list,
  obj,
  plain,
  rich,
  truthy,
  type Obj,
  type SoButton,
  type SoPart,
  type SoPicture,
  type SoWidget
} from './siteorigin';

/** The largest `_elementor_data` read, the deepest its elements are followed, and the most of them read. */
const MAX_DATA_CHARS = 8_000_000;
const MAX_DEPTH = 32;
const MAX_ELEMENTS = 10_000;
/** The most widgets read before they are put together (cards side by side become one): past it the rest are left out. */
const MAX_READ_WIDGETS = MAX_LAYOUT_WIDGETS * 4;

/** What the import notes call the builder (see wxr.ts). */
export const ELEMENTOR = 'Elementor';

/** An Elementor switch: saved as `yes`, or left out when off. */
const on = (v: unknown) => v === 'yes' || truthy(v);

/** A link control's address and whether it opens in a new tab. */
const linkOf = (v: unknown): { href: string; newTab: boolean } => {
  const l = obj(v);
  return { href: plain(l.url), newTab: on(l.is_external) };
};

/** A media control's picture: the attachment it names, else its address. */
const pictureOf = (v: unknown, alt: unknown = ''): SoPicture | null => {
  const m = obj(v);
  const id = attachment(m.id);
  const url = plain(m.url);
  return id || url ? { id, url, alt: plain(alt) || plain(m.alt) } : null;
};

const buttonOf = (label: string, link: unknown): SoButton | null => {
  const { href, newTab } = linkOf(link);
  return label || href ? { label, href, newTab } : null;
};

/** A heading's text as HTML, its own links taken out when the heading links somewhere as a whole. */
const unlinked = (html: string) => html.replace(/<\/?a\b[^<>]*>/gi, '');

/** Plain words as HTML a post's reader leaves as written: its brackets never read as shortcodes. */
const unbracketed = (html: string) => html.replace(/\[/g, '&#91;').replace(/\]/g, '&#93;');

/** HTML's words alone, its tags taken out. */
const wordsOf = (html: string) => html.replace(/<[^<>]*>/g, '').trim();

/**
 * The shortcodes a shortcode widget holds that a post's reader would leave as written (see readShortcodes): a plugin's
 * own, whose words the import can't bring.
 */
function unreadShortcodes(text: string): string[] {
  const closing = new Set([...text.matchAll(/\[\/([a-z][a-z0-9_-]{0,40})\]/gi)].map((m) => m[1].toLowerCase()));
  const names = [...text.matchAll(/\[([a-z][a-z0-9_-]{0,40})(?=[\s\]/])/gi)].map((m) => m[1].toLowerCase());
  return [...new Set(names.filter((n) => n !== 'caption' && !closing.has(n) && !LONE_SHORTCODES.has(n) && !/[_-]/.test(n)))];
}

/** Widgets that show nothing a site keeps: space, and the anchors a menu scrolls to. */
const NOTHING = new Set(['spacer', 'menu-anchor']);

/**
 * The widgets an Elementor widget of type `type` brings, from its settings: none for one that shows nothing. Settings
 * left at Elementor's own defaults are not saved, so a field it leaves out is empty (its sample words are never
 * brought), except a button's label, which shows "Click here" on the old site.
 */
export function elementorWidget(type: string, s: Obj): SoWidget[] {
  switch (type) {
    case 'heading': {
      const title = rich(s.title).trim();
      if (!title) return [];
      // Its level, or a paragraph for a heading saved as one of the plain tags Elementor offers.
      const size = typeof s.header_size === 'string' ? s.header_size : '';
      const level = /^h[1-6]$/.test(size) ? size : /^(?:p|div|span)$/.test(size) ? 'p' : 'h2';
      const { href, newTab } = linkOf(s.link);
      const inner = href ? `<a href="${esc(href)}"${newTab ? ' target="_blank"' : ''}>${unlinked(title)}</a>` : title;
      return [{ kind: 'text', title: '', html: `<${level}>${inner}</${level}>`, autop: false }];
    }
    case 'text-editor': {
      const html = rich(s.editor);
      return html.trim() ? [{ kind: 'text', title: '', html, autop: true }] : [];
    }
    case 'html': {
      const html = rich(s.html);
      return html.trim() ? [{ kind: 'text', title: '', html, autop: false }] : [];
    }
    case 'shortcode': {
      const html = rich(s.shortcode);
      if (!html.trim()) return [];
      // A plugin's shortcode shows what only that plugin can: named as left out, never brought as its bracketed words,
      // while the rest of what the widget holds is brought. The old site ran every shortcode in it, in code or not.
      const unread = new Set(unreadShortcodes(html));
      if (!unread.size) return [{ kind: 'text', title: '', html, autop: false }];
      // Each tag is read no further than the next bracket, so the widget is read once.
      const rest = html.replace(/\[\/?([a-z][a-z0-9_-]{0,40})\b[^[\]]*\]/gi, (m, name: string) =>
        unread.has(name.toLowerCase()) ? '' : m
      );
      return [
        ...[...unread].map((n): SoWidget => ({ kind: 'unsupported', name: `shortcode [${n}]` })),
        ...(rest.trim() ? [{ kind: 'text' as const, title: '', html: rest, autop: false }] : [])
      ];
    }
    case 'image': {
      const picture = pictureOf(s.image);
      if (!picture) return [];
      // Linked to its own file, or to an address of its own; by default to nothing.
      const link =
        s.link_to === 'custom' ? linkOf(s.link) : s.link_to === 'file' ? { href: picture.url, newTab: false } : { href: '', newTab: false };
      // Its own caption, or its picture's in the media library.
      const caption = s.caption_source === 'custom' ? plain(s.caption) : '';
      return [
        {
          kind: 'image',
          title: '',
          picture,
          href: link.href,
          newTab: link.newTab,
          ...(caption ? { caption } : s.caption_source === 'attachment' ? { libraryCaption: true as const } : {})
        }
      ];
    }
    case 'image-gallery':
      return list(s.wp_gallery)
        .slice(0, MAX_ITEMS)
        .flatMap((g): SoWidget[] => {
          const picture = pictureOf(g);
          return picture ? [{ kind: 'image', title: '', picture, href: '', newTab: false }] : [];
        });
    case 'button': {
      const b = buttonOf(s.text === undefined ? 'Click here' : plain(s.text, 200), s.link);
      return b ? [{ kind: 'button', button: b }] : [];
    }
    case 'icon-box':
    case 'image-box': {
      const title = plain(s.title_text);
      const html = rich(s.description_text);
      const picture = type === 'image-box' ? pictureOf(s.image) : null;
      if (!title && !html.trim() && !picture) return [];
      const more = buttonOf(title, s.link);
      return [
        {
          kind: 'features',
          title: '',
          items: [{ title, html, more: more?.href ? more : null, picture }],
          titleLinks: true,
          ...(type === 'image-box' ? { pictures: true as const } : {})
        }
      ];
    }
    case 'accordion':
    case 'toggle':
    case 'tabs': {
      const items = list(s.tabs)
        .slice(0, MAX_ITEMS)
        .map((t) => ({ title: plain(obj(t).tab_title), html: rich(obj(t).tab_content) }))
        .filter((t) => t.title || t.html.trim());
      return items.length ? [{ kind: 'accordion', title: '', items, ...(type === 'tabs' ? { tabs: true as const } : {}) }] : [];
    }
    case 'testimonial': {
      const name = plain(s.testimonial_name);
      const html = rich(s.testimonial_content);
      if (!name && !html.trim()) return [];
      return [
        {
          kind: 'testimonials',
          title: '',
          items: [{ name, role: plain(s.testimonial_job), html, picture: pictureOf(s.testimonial_image, name), href: linkOf(s.link).href }]
        }
      ];
    }
    case 'video': {
      const host = typeof s.video_type === 'string' ? s.video_type : 'youtube';
      // A VideoPress video is its address only when one is given; otherwise the media library's, as a hosted one.
      if (host === 'hosted' || (host === 'videopress' && !on(s.insert_url))) {
        // Its own file, or an address given in its place.
        if (on(s.insert_url)) {
          const url = linkOf(s.external_url).href;
          return url ? [{ kind: 'video', title: '', url, file: '' }] : [];
        }
        const own = obj(s.hosted_url);
        const url = plain(own.url);
        const file = attachment(own.id);
        return url || file ? [{ kind: 'video', title: '', url, file }] : [];
      }
      const fields: Record<string, string> = {
        youtube: 'youtube_url',
        vimeo: 'vimeo_url',
        dailymotion: 'dailymotion_url',
        videopress: 'videopress_url'
      };
      const url = Object.hasOwn(fields, host) ? plain(s[fields[host]]) : '';
      return url ? [{ kind: 'video', title: '', url, file: '' }] : [];
    }
    case 'divider':
      return [{ kind: 'rule' }];
    case 'call-to-action': {
      const title = plain(s.title);
      const sub = plain(s.description);
      // Its picture is the backdrop behind its words: never brought as one of the page's own.
      const button = buttonOf(s.button === undefined ? 'Click Here' : plain(s.button, 200), s.link);
      if (!title && !sub) return button?.href ? [{ kind: 'button', button }] : [];
      return [{ kind: 'cta', title, sub, button: button?.href ? button : null }];
    }
    case 'icon-list': {
      const items = list(s.icon_list)
        .slice(0, MAX_ITEMS)
        // Each item's words as Elementor shows them: HTML, its marks kept.
        .map((i) => ({ text: unbracketed(rich(obj(i).text).slice(0, FIELD_HTML_CHARS)).trim(), ...linkOf(obj(i).link) }))
        .filter((i) => i.text);
      if (!items.length) return [];
      const li = items
        .map((i) => `<li>${i.href ? `<a href="${esc(i.href)}"${i.newTab ? ' target="_blank"' : ''}>${unlinked(i.text)}</a>` : i.text}</li>`)
        .join('');
      return [{ kind: 'text', title: '', html: `<ul>${li}</ul>`, autop: false }];
    }
    default:
      return NOTHING.has(type) ? [] : [{ kind: 'unsupported', name: type }];
  }
}

/** The longest an icon list item's HTML is read. */
const FIELD_HTML_CHARS = 20_000;

/** Widgets an import may put in a hero: a heading and a little plain text, with its buttons, over a picture. */
const HERO_WIDGETS = new Set(['heading', 'text-editor', 'button', 'spacer', 'divider']);
/** A hero's text: paragraphs of plain words, as its lead holds them. */
const HERO_TEXT = /^(?:[^<]|<\/?(?:p|br|strong|b|em|i|span)\b[^<>]*>)*$/i;
const HERO_TEXT_CHARS = 400;

/** One top-level element's widgets, each with the Elementor type it was, the element it is in, and its place there. */
type Read = { type: string; widgets: SoWidget[]; parent: unknown; at: number };

/**
 * An element whose picture is a backdrop (a classic background) behind a heading and a little plain text with at most
 * two buttons, as a hero: its picture beside them. Null for anything else; a backdrop alone is never brought.
 */
function heroOf(el: Obj, read: Read[]): SoWidget | null {
  const s = obj(el.settings);
  if (s.background_background !== 'classic') return null;
  const picture = pictureOf(s.background_image);
  const shown = read.filter((r) => r.widgets.length);
  if (!picture || !shown.length || !read.every((r) => HERO_WIDGETS.has(r.type))) return null;
  if (shown[0].type !== 'heading' || shown.filter((r) => r.type === 'heading').length !== 1) return null;
  const heading = shown[0].widgets[0];
  // A heading that links somewhere keeps its link in the page's text: a hero's heading holds words alone, in one heading.
  if (
    heading.kind !== 'text' ||
    heading.html.length > HERO_TEXT_CHARS * 8 ||
    !/^<h[1-6]>/.test(heading.html) ||
    /<a\b|<\/?h[1-6]\b/i.test(heading.html.slice(4, -5))
  )
    return null;
  const buttons = shown.flatMap((r) => r.widgets.flatMap((w) => (w.kind === 'button' ? [w.button] : [])));
  if (buttons.length > 2) return null;
  const texts = shown.filter((r) => r.type === 'text-editor').flatMap((r) => r.widgets.flatMap((w) => (w.kind === 'text' ? [w.html] : [])));
  // Its markup counted too, so nothing long is read further.
  if (texts.reduce((n, t) => n + t.length, 0) > HERO_TEXT_CHARS * 8 || texts.some((t) => !HERO_TEXT.test(t))) return null;
  if (wordsOf(texts.join('')).length > HERO_TEXT_CHARS) return null;
  return {
    kind: 'hero',
    frames: [{ html: heading.html + texts.map((t) => (/<p\b/i.test(t) ? t : `<p>${t}</p>`)).join(''), buttons, picture }]
  };
}

/** A heading a section can take: words and their inline marks, never a link, a picture or anything left open. */
const HEADING_WORDS =
  /^(?:[^<]|<\/?(?:strong|b|em|i|span|mark|sub|sup|small|u|s|del|ins|code|kbd|abbr|q|cite|time|br)\b(?:[^<>"']|"[^"<>]*"|'[^'<>]*')*>)*$/i;

/** Widgets that a heading right above them heads (#3654): their section's heading, never a text section of its own. */
const HEADED = new Set(['image-gallery', 'video', 'accordion', 'toggle', 'tabs']);

/**
 * Each heading with a gallery, a video, questions or tabs right after it in the same element, nothing between them, as
 * the heading of that widget (#3654), as a heading over text heads that text. A heading that links somewhere, or isn't
 * one (a paragraph), stays in the text: a section's heading holds words alone.
 */
function headed(read: Read[]): Read[] {
  const out: Read[] = [];
  for (let i = 0; i < read.length; i++) {
    const r = read[i];
    const next = read[i + 1];
    const h = r.type === 'heading' && r.widgets.length === 1 ? r.widgets[0] : null;
    const html =
      h?.kind === 'text' && /^<h[1-6]>[\s\S]*<\/h[1-6]>$/.test(h.html) && HEADING_WORDS.test(h.html.slice(4, -5)) && wordsOf(h.html)
        ? h.html
        : null;
    const w = next?.widgets ?? [];
    if (!html || !next || next.parent !== r.parent || next.at !== r.at + 1 || !HEADED.has(next.type) || !w.length) out.push(r);
    else if (next.type === 'image-gallery') {
      out.push({ ...next, widgets: [{ kind: 'gallery', heading: html, pictures: w.flatMap((x) => (x.kind === 'image' ? [x] : [])) }] });
      i++;
    } else if (w.length === 1 && (w[0].kind === 'video' || w[0].kind === 'accordion')) {
      out.push({ ...next, widgets: [{ ...w[0], heading: html }] });
      i++;
    } else out.push(r);
  }
  return out;
}

/** Cards side by side (icon and image boxes, testimonials) as one widget of them all, in order. */
function merged(widgets: SoWidget[]): SoWidget[] {
  const out: SoWidget[] = [];
  for (const w of widgets) {
    const last = out[out.length - 1];
    // A card with no title, or a testimonial with no words, can't share a section with those that have them.
    if (
      last?.kind === 'features' &&
      w.kind === 'features' &&
      !!last.pictures === !!w.pictures &&
      [...last.items, ...w.items].every((f) => f.title) &&
      last.items.length + w.items.length <= MAX_ITEMS
    )
      out[out.length - 1] = { ...last, items: [...last.items, ...w.items] };
    else if (
      last?.kind === 'testimonials' &&
      w.kind === 'testimonials' &&
      [...last.items, ...w.items].every((t) => wordsOf(t.html)) &&
      last.items.length + w.items.length <= MAX_ITEMS
    )
      out[out.length - 1] = { ...last, items: [...last.items, ...w.items] };
    else out.push(w);
  }
  return out;
}

/**
 * The layout an item's Elementor metas hold, as the parts of its text (all of it widgets): null when it is not built with
 * Elementor, `'empty'` when its layout holds no elements, and `'damaged'` when it says it is built with Elementor but
 * its layout can't be read.
 */
export function elementorParts(editMode: string | undefined, data: string | undefined): SoPart[] | 'damaged' | 'empty' | null {
  if (editMode?.trim() !== 'builder') return null;
  const raw = data?.trim() ?? '';
  if (!raw || raw.length > MAX_DATA_CHARS) return 'damaged';
  let tree: unknown;
  try {
    tree = JSON.parse(raw) as unknown;
  } catch {
    return 'damaged';
  }
  if (!Array.isArray(tree)) return 'damaged';
  // Built with Elementor and nothing in it: its content is read, never a layout another builder left behind.
  if (!tree.length) return 'empty';
  let elements = 0;
  let known = 0;
  let produced = 0;
  let cut = false;
  /** The widgets of `items`, in the order the page shows them: each element's own, then those inside it. */
  const walk = (items: unknown, depth: number, into: Read[], parent: unknown = null) => {
    for (const [at, item] of list(items).entries()) {
      if (cut) return;
      if (++elements > MAX_ELEMENTS || depth > MAX_DEPTH) {
        cut = true;
        return;
      }
      const el = obj(item);
      if (typeof el.elType === 'string' && ['section', 'column', 'container', 'widget'].includes(el.elType)) known++;
      if (el.elType === 'widget') {
        const type = plain(el.widgetType, 100);
        if (type) {
          const widgets = elementorWidget(type, obj(el.settings));
          produced += widgets.length;
          if (produced > MAX_READ_WIDGETS) {
            cut = true;
            return;
          }
          into.push({ type, widgets, parent, at });
        }
        // A widget holding elements of its own (nested tabs, a nested accordion) brings what they hold, its own
        // titles named as left out.
        if (list(el.elements).length) walk(el.elements, depth + 1, into, el);
      } else walk(el.elements, depth + 1, into, el);
    }
  };
  const widgets: SoWidget[] = [];
  let counted = 0;
  for (const top of tree) {
    if (cut) break;
    const read: Read[] = [];
    walk([top], 0, read);
    const hero = heroOf(obj(top), read);
    const own = hero ? [hero] : merged(headed(read).flatMap((r) => r.widgets));
    // A gallery counts as its heading and pictures, as they were read; one that doesn't fit is them again, as far as fits.
    for (const x of own) {
      const fits = x.kind !== 'gallery' || counted + x.pictures.length + 1 <= MAX_LAYOUT_WIDGETS;
      for (const w of fits || x.kind !== 'gallery'
        ? [x]
        : [{ kind: 'text' as const, title: '', html: x.heading, autop: false }, ...x.pictures]) {
        if (counted >= MAX_LAYOUT_WIDGETS) {
          cut = true;
          break;
        }
        widgets.push(w);
        counted += w.kind === 'gallery' ? w.pictures.length + 1 : 1;
      }
      if (cut) break;
    }
  }
  // A layout none of whose elements could be read is a damaged one; one with no widget in it at all brings its content.
  if (!known) return 'damaged';
  if (!produced && !cut) return 'empty';
  // Said in the import's notes, never left out without a word.
  if (cut) widgets.push({ kind: 'more' });
  return [{ widgets }];
}

/** What the import notes call an Elementor widget it can't bring: its type, as words. */
export function elementorWidgetName(type: string): string {
  return type.replace(/[-_]+/g, ' ').trim().slice(0, 80) || type;
}
