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
import { MAX_ITEMS, MAX_LAYOUT_WIDGETS, attachment, esc, list, obj, plain, rich, truthy, type Obj, type SoButton, type SoPart, type SoPicture, type SoWidget } from './siteorigin';

/** The largest `_elementor_data` read, the deepest its elements are followed, and the most of them read. */
const MAX_DATA_CHARS = 8_000_000;
const MAX_DEPTH = 32;
const MAX_ELEMENTS = 10_000;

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
const unlinked = (html: string) => html.replace(/<\/?a\b[^>]*>/gi, '');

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
      const level = typeof s.header_size === 'string' && /^h[1-6]$/.test(s.header_size) ? s.header_size : 'h2';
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
      return html.trim() ? [{ kind: 'text', title: '', html, autop: false }] : [];
    }
    case 'image': {
      const picture = pictureOf(s.image);
      if (!picture) return [];
      // Linked to its own file, or to an address of its own; by default to nothing.
      const link = s.link_to === 'custom' ? linkOf(s.link) : s.link_to === 'file' ? { href: picture.url, newTab: false } : { href: '', newTab: false };
      const caption = s.caption_source === 'custom' ? plain(s.caption) : '';
      return [{ kind: 'image', title: '', picture, href: link.href, newTab: link.newTab, ...(caption ? { caption } : {}) }];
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
      if (!title && !html.trim()) return [];
      const more = buttonOf(title, s.link);
      const picture = type === 'image-box' ? pictureOf(s.image) : null;
      return [{ kind: 'features', title: '', items: [{ title, html, more: more?.href ? more : null, picture }], titleLinks: true, ...(type === 'image-box' ? { pictures: true as const } : {}) }];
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
      return [{ kind: 'testimonials', title: '', items: [{ name, role: plain(s.testimonial_job), html, picture: pictureOf(s.testimonial_image, name), href: linkOf(s.link).href }] }];
    }
    case 'video': {
      const host = typeof s.video_type === 'string' ? s.video_type : 'youtube';
      if (host === 'hosted') {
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
      const field = { youtube: 'youtube_url', vimeo: 'vimeo_url', dailymotion: 'dailymotion_url', videopress: 'videopress_url' }[host];
      const url = field ? plain(s[field]) : '';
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
        .map((i) => ({ text: plain(obj(i).text), ...linkOf(obj(i).link) }))
        .filter((i) => i.text);
      if (!items.length) return [];
      const li = items.map((i) => `<li>${i.href ? `<a href="${esc(i.href)}"${i.newTab ? ' target="_blank"' : ''}>${esc(i.text)}</a>` : esc(i.text)}</li>`).join('');
      return [{ kind: 'text', title: '', html: `<ul>${li}</ul>`, autop: false }];
    }
    default:
      return NOTHING.has(type) ? [] : [{ kind: 'unsupported', name: type }];
  }
}

/** Widgets an import may put in a hero: a heading and a little plain text, with its buttons, over a picture. */
const HERO_WIDGETS = new Set(['heading', 'text-editor', 'button', 'spacer', 'divider']);
/** A hero's text: paragraphs of plain words, as its lead holds them. */
const HERO_TEXT = /^(?:[^<]|<\/?(?:p|br|strong|b|em|i|span)\b[^<>]*>)*$/i;
const HERO_TEXT_CHARS = 400;

/** One top-level element's widgets, each with the Elementor type it was. */
type Read = { type: string; widgets: SoWidget[] };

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
  const buttons = shown.flatMap((r) => r.widgets.flatMap((w) => (w.kind === 'button' ? [w.button] : [])));
  if (buttons.length > 2) return null;
  const texts = shown.filter((r) => r.type === 'text-editor').flatMap((r) => r.widgets.flatMap((w) => (w.kind === 'text' ? [w.html] : [])));
  const words = texts.join('').replace(/<[^>]*>/g, '');
  if (texts.some((t) => !HERO_TEXT.test(t)) || words.length > HERO_TEXT_CHARS) return null;
  const heading = shown[0].widgets[0];
  if (heading.kind !== 'text') return null;
  return { kind: 'hero', frames: [{ html: heading.html + texts.map((t) => (/<p\b/i.test(t) ? t : `<p>${t}</p>`)).join(''), buttons, picture }] };
}

/** Cards side by side (icon and image boxes, testimonials) as one widget of them all, in order. */
function merged(widgets: SoWidget[]): SoWidget[] {
  const out: SoWidget[] = [];
  for (const w of widgets) {
    const last = out[out.length - 1];
    if (last?.kind === 'features' && w.kind === 'features' && !!last.pictures === !!w.pictures && last.items.length + w.items.length <= MAX_ITEMS) out[out.length - 1] = { ...last, items: [...last.items, ...w.items] };
    else if (last?.kind === 'testimonials' && w.kind === 'testimonials' && last.items.length + w.items.length <= MAX_ITEMS) out[out.length - 1] = { ...last, items: [...last.items, ...w.items] };
    else out.push(w);
  }
  return out;
}

/**
 * The layout an item's Elementor metas hold, as the parts of its text (all of it widgets): null when it is not built with
 * Elementor or its layout holds no elements, and `'damaged'` when it says it is but its layout can't be read.
 */
export function elementorParts(editMode: string | undefined, data: string | undefined): SoPart[] | 'damaged' | null {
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
  if (!tree.length) return null;
  let elements = 0;
  let cut = false;
  /** The widgets of `items`, in the order the page shows them: each element's own, then those inside it. */
  const walk = (items: unknown, depth: number, into: Read[]) => {
    for (const item of list(items)) {
      if (cut) return;
      if (++elements > MAX_ELEMENTS || depth > MAX_DEPTH) {
        cut = true;
        return;
      }
      const el = obj(item);
      if (el.elType === 'widget') {
        const type = plain(el.widgetType, 100);
        if (type) into.push({ type, widgets: elementorWidget(type, obj(el.settings)) });
        // A widget holding elements of its own (nested tabs, a nested accordion) brings what they hold, its own
        // titles named as left out.
        if (list(el.elements).length) walk(el.elements, depth + 1, into);
      } else walk(el.elements, depth + 1, into);
    }
  };
  const widgets: SoWidget[] = [];
  for (const top of tree) {
    if (cut) break;
    const read: Read[] = [];
    walk([top], 0, read);
    const hero = heroOf(obj(top), read);
    const own = hero ? [hero] : merged(read.flatMap((r) => r.widgets));
    for (const w of own) {
      if (widgets.length >= MAX_LAYOUT_WIDGETS) {
        cut = true;
        break;
      }
      widgets.push(w);
    }
  }
  // Said in the import's notes, never left out without a word.
  if (cut) widgets.push({ kind: 'more' });
  return [{ widgets }];
}

/** What the import notes call an Elementor widget it can't bring: its type, as words. */
export function elementorWidgetName(type: string): string {
  return type.replace(/[-_]+/g, ' ').trim().slice(0, 80) || type;
}
