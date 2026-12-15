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
import { htmlToPlain, LONE_SHORTCODES } from '@shared/html-reader';
import {
  MAX_ITEMS,
  phpUnserialize,
  MAX_LAYOUT_WIDGETS,
  attachment,
  esc,
  list,
  obj,
  plain,
  rich,
  truthy,
  type Obj,
  type PanelWidget,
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

/**
 * The screen sizes Elementor can hide an element on (#6166), each a bit of a mask: its Responsive switches, saved as
 * `hide_desktop: 'hidden-desktop'` and so on. Desktop, tablet and mobile are always active; the others only on a site
 * whose Elementor kit turned them on (elementorDevices).
 */
const DEVICES = ['desktop', 'tablet', 'mobile', 'widescreen', 'laptop', 'tablet_extra', 'mobile_extra'] as const;
const DEFAULT_DEVICES = 0b111;

/** The size each screen size takes an Elementor 4 style from when it sets none of its own: desktop first, down. */
const CASCADE: Record<(typeof DEVICES)[number], (typeof DEVICES)[number] | null> = {
  desktop: null,
  widescreen: 'desktop',
  laptop: 'desktop',
  tablet_extra: 'laptop',
  tablet: 'tablet_extra',
  mobile_extra: 'tablet',
  mobile: 'mobile_extra'
};

/** What an item's notes say when its layout takes global classes, which the import doesn't read (#6166). */
export const GLOBAL_CLASSES_NOTE =
  'Some of its Elementor layout is styled by the site’s global classes, which the import doesn’t read: if one of them hides content on some screen size, check that content before publishing.';

/** Whether an Elementor 4 element takes a global class: one the site's kit defines, which the import doesn't read. */
const globalClass = (el: Obj) => {
  const styles = obj(el.styles);
  return list(obj(obj(el.settings).classes).value).some((c) => typeof c === 'string' && !Object.hasOwn(styles, c));
};

/**
 * The screen sizes an element hides on (#6166): a classic element's Responsive switches, and an Elementor 4 element's
 * own styles that set its display to none at a size. Of the `devices` a site shows, each takes the display of the
 * largest one before it that sets one, as Elementor writes them (a variant naming no size is desktop's); a size it
 * doesn't show is hidden on when it sets none itself. Every style and variant is read: the layout's own size bounds
 * them. Elementor writes an element's own styles after its global classes, so they win at every size they set a display
 * for; what a global class sets where they set none goes unread, and the item's notes say so (GLOBAL_CLASSES_NOTE).
 */
function hiddenOn(el: Obj, devices: number): number {
  const s = obj(el.settings);
  let mask = DEVICES.reduce((m, d, i) => (s[`hide_${d}`] === `hidden-${d}` ? m | (1 << i) : m), 0);
  const styles = obj(el.styles);
  // A style applies only as one of the element's classes, when it lists them, each read once however often it is named.
  const classes = obj(s.classes).value;
  const own = Array.isArray(classes)
    ? [...new Set(classes)].filter((c): c is string => typeof c === 'string' && Object.hasOwn(styles, c)).map((c) => styles[c])
    : Object.values(styles);
  const display = new Map<(typeof DEVICES)[number], unknown>();
  for (const style of own)
    for (const v of list(obj(style).variants)) {
      const meta = obj(obj(v).meta);
      const shown = obj(obj(obj(v).props).display);
      const at = meta.breakpoint == null || meta.breakpoint === '' ? 0 : DEVICES.indexOf(meta.breakpoint as (typeof DEVICES)[number]);
      if (meta.state != null || at < 0 || !('value' in shown) || shown.disabled === true) continue;
      if (devices & (1 << at)) display.set(DEVICES[at], shown.value);
      else if (shown.value === 'none') mask |= 1 << at;
    }
  if (!display.size) return mask;
  const at = (d: (typeof DEVICES)[number]): unknown => (display.has(d) ? display.get(d) : CASCADE[d] ? at(CASCADE[d]) : undefined);
  return DEVICES.reduce((m, d, i) => (devices & (1 << i) && at(d) === 'none' ? m | (1 << i) : m), mask);
}

/** The extra screen sizes a kit's settings list as active (`viewport_<size>`), in PHP's serialized form; null for none. */
function kitSizes(settings: string): string[] | null {
  const listed = obj(phpUnserialize(settings)).active_breakpoints;
  const named = Array.isArray(listed) ? listed : listed && typeof listed === 'object' ? Object.values(listed) : null;
  return named ? DEVICES.slice(3).filter((d) => named.includes(`viewport_${d}`)) : null;
}

/**
 * What a database dump keeps of an Elementor document's settings (#6166): the screen sizes a kit lists as active and
 * nothing else, as PHP's serialized form, so its other settings (custom CSS, colours) never stand in the model.
 */
export function elementorSettingsKept(settings: string): string {
  const sizes = kitSizes(settings);
  if (!sizes) return 'a:0:{}';
  const items = sizes.map((d, i) => `i:${i};s:${`viewport_${d}`.length}:"viewport_${d}";`).join('');
  return `a:1:{s:18:"active_breakpoints";a:${sizes.length}:{${items}}}`;
}

/**
 * The screen sizes a site shows (#6166), as Elementor finds them: desktop, tablet and mobile always, and the extra sizes
 * its active kit's settings list. A database says all of it: extra sizes switched off, or no kit where its
 * `elementor_active_kit` option points, is the three. An export, which has no options, has only its kits: its only
 * published one is taken. Undefined when an export has none to go by.
 */
export function elementorDevices(
  kits: Array<{ id: string; status: string; settings: string | undefined }>,
  options?: ReadonlyMap<string, string>
): number | undefined {
  if (options?.get('elementor_experiment-additional_custom_breakpoints')?.trim() === 'inactive') return DEFAULT_DEVICES;
  const published = kits.filter((k) => k.status === 'publish');
  const active = options?.get('elementor_active_kit')?.trim();
  const kit = options ? (active ? kits.find((k) => k.id === active) : undefined) : published.length === 1 ? published[0] : undefined;
  if (!kit) return options ? DEFAULT_DEVICES : undefined;
  const sizes = kitSizes(kit.settings ?? '') ?? [];
  return sizes.reduce((m, d) => m | (1 << DEVICES.indexOf(d as (typeof DEVICES)[number])), DEFAULT_DEVICES);
}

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

/** What a shortcode widget's left-out shortcode is called among the widgets the import can't bring. */
const shortcodeName = (n: string) => `shortcode [${n}]`;
/** The shortcode such a name is of, or null for another widget's. */
export const leftOutShortcode = (widget: string): string | null => /^shortcode \[(.+)\]$/.exec(widget)?.[1] ?? null;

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
        ...[...unread].map((n): SoWidget => ({ kind: 'unsupported', name: shortcodeName(n) })),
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

/** Where a container that is a link goes. */
type CardLink = { href: string; newTab: boolean };

/** A container's own link (#6167): saved with its HTML tag set to a link; null for any other. */
function cardLink(el: Obj): CardLink | null {
  const s = obj(el.settings);
  if (s.html_tag !== 'a') return null;
  const link = linkOf(s.link);
  return link.href && link.href !== '#' ? link : null;
}

/** An address that goes nowhere: none, or the `#` a link not yet filled in is often left as. */
const unset = (href: string) => !href || href === '#';

/** HTML's words as they are shown: its tags and shortcodes taken out, its entities read. */
const shownWords = (html: string) => htmlToPlain(html, { autop: false, shortcodes: true }).replace(/\s+/g, ' ').trim();

/**
 * Keeps a linked container's destination (#6167) on what it held, since no section or text can be a link as a whole: each
 * of its buttons and, on a page, its pictures with no link of its own, and the first heading or box title with none. On a
 * page a linked heading is a subheading at most. A card that became a `hero` has it as a button, under its heading's
 * words. A child's own link is never changed. False when nothing it held can carry it.
 */
function keepCardLink(card: CardLink, held: Read[], hero: SoWidget | null, asPage: boolean): boolean {
  const { href, newTab } = card;
  const free = held.filter((r) => !r.ownLink);
  let kept = false;
  for (const r of free)
    for (const w of r.widgets) {
      if (w.kind === 'button' && unset(w.button.href)) {
        Object.assign(w.button, { href, newTab });
        kept = true;
      } else if (asPage && (r.type === 'image' || r.type === 'image-gallery') && w.kind === 'image' && unset(w.href)) {
        // A post's pictures hold no links.
        Object.assign(w, { href, newTab });
        kept = true;
      }
    }
  if (hero?.kind === 'hero') {
    const frame = hero.frames[0];
    // The hero shows two buttons at most.
    const shown = frame.buttons.filter((b) => b.label);
    if (shown.some((b) => b.href === href)) return true;
    if (shown.length < 2) {
      const label = shownWords(/<h([1-6])>[\s\S]*?<\/h\1>/.exec(frame.html)?.[0] ?? '');
      if (label) {
        frame.buttons.push({ label, href, newTab });
        kept = true;
      }
    }
    return kept;
  }
  let titled = false;
  for (const r of held)
    for (const w of r.widgets) {
      if (r.type === 'heading' && w.kind === 'text') {
        const [, level, inner] = /^<(h[1-6]|p)>([\s\S]*)<\/\1>$/.exec(w.html) ?? [];
        if (!level) continue;
        const own = /<a\b(?! href="#")/i.test(inner);
        const words = own ? inner : unlinked(inner);
        if (!own && (titled || r.ownLink || !shownWords(words))) continue;
        const tag = asPage && (level === 'h1' || level === 'h2') ? 'h3' : level;
        w.html = own
          ? `<${tag}>${words}</${tag}>`
          : `<${tag}><a href="${esc(href)}"${newTab ? ' target="_blank"' : ''}>${words}</a></${tag}>`;
        if (!own) titled = true;
      } else if (w.kind === 'features' && !titled && !r.ownLink) {
        const item = w.items.find((f) => f.title && (!f.more || unset(f.more.href)));
        if (!item) continue;
        item.more = { label: item.title, href, newTab };
        titled = true;
      }
    }
  return kept || titled;
}

/**
 * Elementor's widgets that keep a container of elements per tab or item, in order, with the label of each in a setting of
 * its own. Flattened, each label heads its own content (#6168). Left at Elementor's defaults, the labels aren't saved:
 * it shows three, numbered.
 */
const NESTED = new Map([
  [
    'nested-tabs',
    {
      key: 'tabs',
      title: 'tab_title',
      fallback: 'Tab',
      name: 'nested tabs',
      one: 'A tab',
      shown: 'Its nested tabs are shown one after another, each under its label.'
    }
  ],
  [
    'nested-accordion',
    {
      key: 'items',
      title: 'item_title',
      fallback: 'Item',
      name: 'nested accordion',
      one: 'An accordion item',
      shown: 'The items of its nested accordion are shown one after another, each under its label.'
    }
  ]
]);
const NESTED_DEFAULTS = 3;

/** A nested widget's labels, one for each of its `panels` panels, those past them, and what to check. */
function nestedLabels(nested: NonNullable<ReturnType<typeof NESTED.get>>, s: Obj, panels: number) {
  const saved =
    s[nested.key] === undefined
      ? Array.from({ length: NESTED_DEFAULTS }, (_, i) => `${nested.fallback} #${i + 1}`)
      : list(s[nested.key]).map((t) => plain(obj(t)[nested.title]));
  const notes = [nested.shown];
  // Paired in order, as Elementor shows them; what that leaves in doubt is said.
  if (saved.length !== panels)
    notes.push(
      `Check which label heads which content in its ${nested.name}: it has ${saved.length} ${saved.length === 1 ? 'label' : 'labels'} for ${panels} ${panels === 1 ? 'panel' : 'panels'}.`
    );
  if (saved.slice(0, panels).some((t) => !t)) notes.push(`${nested.one} had no label: it is headed with its number.`);
  const labels = Array.from({ length: panels }, (_, i) => saved[i] || `${nested.fallback} #${i + 1}`);
  return { labels, extra: saved.slice(panels).filter(Boolean), notes };
}

/** Whether a panel's widget shows anything for a label to head: never an editor left holding only space. */
const shows = (w: SoWidget) =>
  w.kind === 'text'
    ? !!w.title ||
      /<(?:img|hr|iframe|table)\b/i.test(w.html) ||
      !!wordsOf(w.html)
        .replace(/&(?:nbsp|#160|#xa0);/gi, '')
        .trim()
    : w.kind !== 'unsupported';

/** One top-level element's widgets, each with the Elementor type it was, the element it is in, and its place there. */
type Read = { type: string; widgets: PanelWidget[]; parent: unknown; at: number; ownLink?: true };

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
      const pictures = w.flatMap((x) => (x.kind === 'image' ? [x] : []));
      out.push({ ...next, widgets: [{ kind: 'gallery', heading: html, pictures, panel: w[0].panel }] });
      i++;
    } else if (w.length === 1 && (w[0].kind === 'video' || w[0].kind === 'accordion')) {
      out.push({ ...next, widgets: [{ ...w[0], heading: html }] });
      i++;
    } else out.push(r);
  }
  return out;
}

/** Cards side by side (icon and image boxes, testimonials) as one widget of them all, in order. */
function merged(widgets: PanelWidget[]): PanelWidget[] {
  const out: PanelWidget[] = [];
  for (const w of widgets) {
    const last = out[out.length - 1];
    // A card with no title, or a testimonial with no words, can't share a section with those that have them.
    if (
      last?.kind === 'features' &&
      w.kind === 'features' &&
      last.panel === w.panel &&
      !!last.pictures === !!w.pictures &&
      [...last.items, ...w.items].every((f) => f.title) &&
      last.items.length + w.items.length <= MAX_ITEMS
    )
      out[out.length - 1] = { ...last, items: [...last.items, ...w.items] };
    else if (
      last?.kind === 'testimonials' &&
      w.kind === 'testimonials' &&
      last.panel === w.panel &&
      [...last.items, ...w.items].every((t) => wordsOf(t.html)) &&
      last.items.length + w.items.length <= MAX_ITEMS
    )
      out[out.length - 1] = { ...last, items: [...last.items, ...w.items] };
    else out.push(w);
  }
  return out;
}

/**
 * Whether an Elementor layout's raw data holds a Responsive switch or a display set to none (#6166), read as text, so
 * one that can't be read, or isn't read whole, is never taken as hiding nothing. Its quotes escaped too, as a layout
 * encoded twice has them; each match starts at a quote, so a run of backslashes can't make it backtrack.
 */
export const elementorMayHide = (raw: string) =>
  /"hide_([a-z_]{1,20})\\*"\s*:\s*\\*"hidden-\1\\*"|"display\\*"\s*:\s*\{[^{}]{0,2000}?\\*"none\\*"/.test(raw);

/**
 * The layout an item's Elementor metas hold, as the parts of its text (all of it widgets): null when it is not built with
 * Elementor, `'empty'` when its layout holds no elements, and `'damaged'` when it says it is built with Elementor but
 * its layout can't be read (`'hiding'` when that layout hides something on some screen size).
 *
 * An element hidden on every screen size the site shows, itself or by an element it is in, is left out with all it holds
 * (#6166): WordPress never shows it, and the import never brings it back. One hidden on only some is brought for every
 * size, as a section can't keep the sizes it was for: the part says so (`hidden`, `someDevices`) for the import's notes,
 * and whether the sizes were guessed from the layout, the site not saying (`sizesGuessed`).
 *
 * A container that is a link keeps its destination on what it holds (#6167, keepCardLink), as a page or, `asPage`
 * false, a post can show it. A destination nothing can carry is in `unkeptLinks`, for the import's notes.
 */
export function elementorParts(
  editMode: string | undefined,
  data: string | undefined,
  siteDevices?: number,
  asPage = true
): SoPart[] | 'damaged' | 'hiding' | 'empty' | null {
  if (editMode?.trim() !== 'builder') return null;
  const raw = data?.trim() ?? '';
  // One that can't be read but hides something on some screen size (#6166): its content's plain copy shows that too,
  // so it is never brought in its place.
  const unread = () => (elementorMayHide(raw) ? 'hiding' : 'damaged');
  if (!raw || raw.length > MAX_DATA_CHARS) return unread();
  let tree: unknown;
  try {
    tree = JSON.parse(raw) as unknown;
  } catch {
    return unread();
  }
  if (!Array.isArray(tree)) return unread();
  // Built with Elementor and nothing in it: its content is read, never a layout another builder left behind.
  if (!tree.length) return 'empty';
  let elements = 0;
  let known = 0;
  let produced = 0;
  let cut = false;
  // With no kit to go by, the three every site has: the import's notes say they were guessed.
  const devices = siteDevices ?? DEFAULT_DEVICES;
  let hidden = false;
  // Elements of no known type it shows, which a layout with nothing known in it is unread for.
  let strays = 0;
  let someDevices = false;
  const unkeptLinks: string[] = [];
  /** What a linked container inside another holds, which keeps its own destination and never takes the outer one. */
  const claimed = new Set<Read>();
  const keep = (card: CardLink, held: Read[], hero: SoWidget | null = null) => {
    const own = held.filter((r) => !claimed.has(r));
    own.forEach((r) => claimed.add(r));
    if (!keepCardLink(card, own, hero, asPage)) unkeptLinks.push(card.href);
  };
  const notes = new Set<string>();
  let panelsRead = 0;
  /**
   * The widgets of `items`, in the order the page shows them: each element's own, then those inside it. `masked`: the
   * screen sizes an element they are in hides them on.
   */
  const walk = (items: unknown, depth: number, into: Read[], parent: unknown = null, masked = 0) => {
    for (const [at, item] of list(items).entries()) {
      if (cut) return;
      if (++elements > MAX_ELEMENTS || depth > MAX_DEPTH) {
        cut = true;
        return;
      }
      const el = obj(item);
      // Elementor 4's own elements (`e-flexbox`, `e-div-block`) are known too.
      const isKnown =
        typeof el.elType === 'string' &&
        (['section', 'column', 'container', 'widget'].includes(el.elType) || /^e-[a-z-]{1,40}$/.test(el.elType));
      if (isKnown) known++;
      const all = masked | hiddenOn(el, devices);
      const mask = all & devices;
      if (mask === devices) {
        hidden = true;
        continue;
      }
      if (!isKnown) strays++;
      // What a global class hides goes unseen: said once for the item, never brought without a word (#6166).
      if (globalClass(el)) notes.add(GLOBAL_CLASSES_NOTE);
      if (el.elType === 'widget') {
        const type = plain(el.widgetType, 100);
        const nested = NESTED.get(type);
        if (nested) {
          // Elementor passes over an empty slot, so it takes no label.
          const panels = list(el.elements).filter((p) => Object.keys(obj(p)).length);
          const { labels, extra, notes: said } = nestedLabels(nested, obj(el.settings), panels.length);
          for (const n of said) notes.add(n);
          const bare: string[] = [];
          for (const [i, child] of panels.entries()) {
            const panel: Read[] = [];
            walk([child], depth + 1, panel, el, all);
            // A label over nothing would head whatever comes after it, so it is named instead.
            if (panel.some((r) => r.widgets.some(shows))) {
              if (++produced > MAX_READ_WIDGETS) {
                cut = true;
                return;
              }
              // A type of its own: never a hero's heading, nor one that heads the widget under it.
              into.push({ type: 'nested-label', widgets: [{ kind: 'text', title: labels[i], html: '', autop: false }], parent: el, at: i });
            } else bare.push(labels[i]);
            // Marked where it is: a linked container knows what it has claimed by the read itself (#6167).
            const id = ++panelsRead;
            for (const r of panel) {
              for (const w of r.widgets) w.panel ??= id;
              into.push(r);
            }
            if (cut) return;
          }
          const left = bare.concat(extra);
          if (left.length)
            notes.add(
              `Labels in its ${nested.name} with nothing under them were left out: ${left
                .slice(0, 10)
                .map((t) => `“${t}”`)
                .join(', ')}${left.length > 10 ? ` and ${left.length - 10} more` : ''}.`
            );
          continue;
        }
        if (type) {
          const widgets = elementorWidget(type, obj(el.settings));
          // With the sizes guessed, a switch for another size (a laptop's) is one the site may show too.
          const other = siteDevices === undefined ? all & ~devices : 0;
          if ((mask || other) && widgets.some((w) => w.kind !== 'unsupported')) someDevices = true;
          produced += widgets.length;
          if (produced > MAX_READ_WIDGETS) {
            cut = true;
            return;
          }
          // Where its own settings send it, though no address here says so: a gallery's pictures, which open their
          // files unless set to open nothing, and a link filled in by a dynamic tag.
          const s = obj(el.settings);
          const ownLink = type === 'image-gallery' ? s.gallery_link !== 'none' : !!obj(s.__dynamic__).link;
          into.push({ type, widgets, parent, at, ...(ownLink ? { ownLink: true as const } : {}) });
        }
        // Any other widget holding elements of its own brings what they hold.
        if (list(el.elements).length) walk(el.elements, depth + 1, into, el, all);
      } else {
        const start = into.length;
        walk(el.elements, depth + 1, into, el, all);
        // A top-level card waits until it is known whether it is a hero.
        const card = depth ? cardLink(el) : null;
        if (card) keep(card, into.slice(start));
      }
    }
  };
  const widgets: PanelWidget[] = [];
  let counted = 0;
  for (const top of tree) {
    if (cut) break;
    const read: Read[] = [];
    walk([top], 0, read);
    const hero = heroOf(obj(top), read);
    const card = cardLink(obj(top));
    if (card && obj(top).elType !== 'widget' && (hiddenOn(obj(top), devices) & devices) !== devices) keep(card, read, hero);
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
  // One whose every element is unknown is too, unless all it has is hidden: never one with something unknown shown.
  if (!known && (!hidden || strays)) return unread();
  // Nothing shown on any screen size is a layout that shows nothing, never its content's copy of what it hides.
  if (!produced && !cut && !hidden && !unkeptLinks.length) return 'empty';
  // Said in the import's notes, never left out without a word.
  if (cut) widgets.push({ kind: 'more' });
  return [
    {
      widgets,
      ...(hidden ? { hidden: true as const, ...(siteDevices === undefined ? { sizesGuessed: true as const } : {}) } : {}),
      ...(someDevices ? { someDevices: true as const } : {}),
      ...(unkeptLinks.length ? { unkeptLinks } : {}),
      ...(notes.size ? { notes: [...notes] } : {})
    }
  ];
}

/** What the import notes call an Elementor widget it can't bring: its type, as words. */
export function elementorWidgetName(type: string): string {
  return type.replace(/[-_]+/g, ' ').trim().slice(0, 80) || type;
}
