/**
 * Core block-editor layouts on a WordPress page (#3874). A block-editor page keeps its blocks in its text, each between
 * comments that name it and hold its settings as JSON (`<!-- wp:columns {"align":"wide"} -->` … `<!-- /wp:columns -->`,
 * or `<!-- wp:spacer /-->` alone), its HTML between them. Its layout blocks are read here into sections of the site's
 * design, as Page Builder's and Elementor's widgets are (see siteorigin.ts): a cover as a hero, columns of cards as a
 * grid of them, media beside text as content with an image, a group of a heading, a line and buttons as a call to
 * action, and a row of buttons as one. A group that is none of those is read block by block.
 *
 * Nothing read is trusted: the text is scanned once, its blocks' nesting and number are bounded, and every setting is
 * checked for its type where it is used. A block whose content a section can't hold whole is its own HTML, read as the
 * rest of the page's text is, so nothing in it is lost.
 */
import { decodeEntities } from '@shared/html-entities';
import type { RichText } from '@shared/types';
import { MAX_LAYOUT_WIDGETS, attachment, plain, type SectionReader, type SoButton, type SoPart, type SoPicture, type SoSection } from './siteorigin';
import { MAX_PAGE_SECTIONS, MAX_PAGE_WIDGETS } from './source';

/** What the import notes call the editor a page's layouts come from (see wordpress-source.ts). */
export const BLOCK_EDITOR = 'block editor';

/** The deepest blocks are followed, the most read in one text, and the longest settings read. */
const MAX_DEPTH = 24;
const MAX_BLOCKS = 20_000;
const MAX_SETTINGS_CHARS = 16_384;

/** A block: its name (`core/` left off), its settings, and what it holds, HTML and blocks in the order it has them. */
export interface Block {
  name: string;
  attrs: Record<string, unknown>;
  inner: Array<string | Block>;
  /** Where its markup starts and ends in the text read, its comments included. */
  start: number;
  end: number;
  /** Left open, or closed out of turn: never read as a layout. */
  damaged?: true;
}

/** A block comment's start: `/` when it closes a block, then `wp:` and the block's name, which ends the comment's first word. */
const DELIMITER = /^\s*(\/)?wp:([a-z][a-z0-9_-]*(?:\/[a-z][a-z0-9_-]*)?)(?=\s|\/?$)/;

/**
 * The blocks of a block-editor text, with the HTML between them as it is. A block left open ends where the text, or the
 * block around it, does, and is damaged; so is one a closer of a block around it ends. A closer of no open block is read
 * past. Null when the text holds no block, or more, or deeper, than are read: it is then read as HTML alone.
 */
export function parseBlocks(text: string): Array<string | Block> | null {
  if (!text.includes('<!-- wp:')) return null;
  const root: Block = { name: '#root', attrs: {}, inner: [], start: 0, end: text.length };
  const stack: Block[] = [root];
  let count = 0;
  let at = 0;
  let html = 0;
  const top = () => stack[stack.length - 1];
  const addHtml = (end: number) => {
    if (end > html) top().inner.push(text.slice(html, end));
  };
  while (at < text.length) {
    const open = text.indexOf('<!--', at);
    if (open < 0) break;
    const close = text.indexOf('-->', open + 4);
    if (close < 0) break;
    at = close + 3;
    const m = DELIMITER.exec(text.slice(open + 4, Math.min(close, open + 4 + 120)));
    if (!m) continue;
    const name = m[2].startsWith('core/') ? m[2].slice(5) : m[2];
    if (m[1]) {
      // A closer holds its name alone: one with more is no block's.
      if (text.slice(open + 4 + m[0].length, close).trim()) continue;
      let i = stack.length - 1;
      while (i > 0 && stack[i].name !== name) i--;
      if (i <= 0) continue;
      addHtml(open);
      // Those left open inside it end with it, damaged.
      for (let j = stack.length - 1; j >= i; j--) {
        stack[j].end = at;
        if (j > i) stack[j].damaged = true;
      }
      stack.length = i;
      html = at;
      continue;
    }
    if (++count > MAX_BLOCKS) return null;
    // Its settings, then `/` when it holds nothing.
    let raw = text.slice(open + 4 + m[0].length, close).trim();
    const lone = raw.endsWith('/');
    if (lone) raw = raw.slice(0, -1).trim();
    addHtml(open);
    html = at;
    const attrs = settings(raw);
    // Settings that can't be read leave the block to be read as its HTML.
    const block: Block = { name, attrs: attrs ?? {}, inner: [], start: open, end: at, ...(attrs ? {} : { damaged: true as const }) };
    top().inner.push(block);
    if (lone) continue;
    if (stack.length > MAX_DEPTH) return null;
    stack.push(block);
  }
  addHtml(text.length);
  for (let j = stack.length - 1; j > 0; j--) {
    stack[j].end = text.length;
    stack[j].damaged = true;
  }
  return root.inner;
}

/** A block's settings: a JSON object, none when it has none, or null when they can't be read. */
function settings(raw: string): Record<string, unknown> | null {
  if (!raw) return {};
  if (!raw.startsWith('{') || raw.length > MAX_SETTINGS_CHARS) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Reading a block's markup
// ---------------------------------------------------------------------------

/** A block's own HTML, its inner blocks' left out. */
const ownHtml = (b: Block) => b.inner.filter((x): x is string => typeof x === 'string').join('');
/** The blocks a block holds, in order. */
const innerBlocks = (b: Block) => b.inner.filter((x): x is Block => typeof x !== 'string');
/** Whether `b`, or a block inside it, is damaged. */
const damaged = (b: Block): boolean => !!b.damaged || innerBlocks(b).some(damaged);
/** The text a block takes up, comments and all. */
const blockHtml = (text: string, b: Block) => text.slice(b.start, b.end);

/** A tag's attributes, their entities read: the first of each name. */
function tagAttrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/\s([a-z][a-z0-9_:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
    const k = m[1].toLowerCase();
    if (!Object.hasOwn(out, k)) out[k] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '', true);
  }
  return out;
}

/** Every tag of `html` named `name`, each with its attributes. */
const tags = (html: string, name: string) => [...html.matchAll(new RegExp(`<${name}\\b[^<>]*>`, 'gi'))].map((m) => tagAttrs(m[0]));

/** Words and the marks around them, as a section's plain field takes them: never a link, a picture or a block. */
const WORDS = /^(?:[^<]|<\/?(?:strong|b|em|i|span|mark|br)\b(?:[^<>"']|"[^"<>]*"|'[^'<>]*')*>)*$/i;
/** The most a plain field of a section takes before its block is read as text: words it would otherwise cut. */
const PLAIN_CHARS = 600;
/**
 * The words of HTML that holds only them, or null. Never a shortcode's brackets, whose gallery or embed only the page's
 * text reads (see readShortcodes), nor more than a section's field takes.
 */
const wordsOnly = (html: string) => (html.length <= PLAIN_CHARS * 4 && !html.includes('[') && WORDS.test(html) && html.replace(/<[^<>]*>/g, '').trim() ? html.trim() : null);
/** Visible words outside the tags of a block's own HTML: a layout made of its inner blocks alone would leave them out. */
const ownWords = (b: Block) => !!decodeEntities(ownHtml(b).replace(/<[^<>]*>/g, ''), true).trim();

/** A heading block's words, as HTML, or null when it holds more than words. */
function headingOf(b: Block): string | null {
  if (b.name !== 'heading' || innerBlocks(b).length) return null;
  const html = ownHtml(b);
  const m = html.length <= PLAIN_CHARS * 8 ? /^\s*<h([1-6])\b[^<>]*>([\s\S]*)<\/h\1>\s*$/i.exec(html) : null;
  return m ? wordsOnly(m[2]) : null;
}

/** A paragraph block's words, as HTML, or null when it holds more than words. */
function paragraphOf(b: Block): string | null {
  if (b.name !== 'paragraph' || innerBlocks(b).length) return null;
  const html = ownHtml(b);
  const m = html.length <= PLAIN_CHARS * 8 ? /^\s*<p\b[^<>]*>([\s\S]*)<\/p>\s*$/i.exec(html) : null;
  return m ? wordsOnly(m[1]) : null;
}

/** The longest a button's label is: one longer is the text's. */
const LABEL_CHARS = 200;

/**
 * A button block's link, or null for one that holds anything else, or links nowhere: a section shows no button without
 * a destination, where the text shows its words.
 */
function buttonOf(b: Block): SoButton | null {
  if (b.name !== 'button' || innerBlocks(b).length) return null;
  const html = ownHtml(b);
  if (html.length > PLAIN_CHARS * 8 || (html.match(/<a\b/gi) ?? []).length !== 1 || /<img\b/i.test(html) || ownWords({ ...b, inner: [html.replace(/<a\b[\s\S]*<\/a>/i, '')] })) return null;
  const anchor = /<a\b[^<>]*>([\s\S]*?)<\/a>/i.exec(html);
  const words = anchor ? wordsOnly(anchor[1]) : null;
  if (!anchor || !words) return null;
  const a = tagAttrs(anchor[0].slice(0, anchor[0].indexOf('>') + 1));
  const label = decodeEntities(words.replace(/<br\b[^<>]*>/gi, ' ').replace(/<[^<>]*>/g, ''), true).replace(/\s+/g, ' ').trim();
  const href = (a.href ?? '').trim();
  return label && href && label.length <= LABEL_CHARS ? { label, href, newTab: a.target === '_blank' } : null;
}

/** A row of buttons' links: one or two, or null for any other. A single button block of an older editor is a row of one. */
function buttonsOf(b: Block): SoButton[] | null {
  if (b.name === 'button') {
    const one = buttonOf(b);
    return one ? [one] : null;
  }
  if (b.name !== 'buttons') return null;
  const inner = innerBlocks(b);
  const buttons = inner.map(buttonOf);
  return inner.length >= 1 && inner.length <= 2 && !ownWords(b) && buttons.every((x): x is SoButton => !!x) ? buttons : null;
}

/** A picture in `html`: its address and description, and its attachment from the `wp-image-N` class WordPress gives it. */
function pictureIn(html: string, id: unknown): SoPicture | null {
  const imgs = tags(html, 'img');
  // One a tag's quoted `<` or `>` hides from the reading of tags is a second picture still.
  if (imgs.length !== 1 || (html.match(/<img\b/gi) ?? []).length !== 1) return null;
  const img = imgs[0];
  const own = /(?:^|\s)wp-image-(\d{1,20})(?:\s|$)/.exec(img.class ?? '');
  const url = (img.src ?? '').trim();
  const att = attachment(id) || attachment(own?.[1]);
  return url || att ? { id: att, url, alt: plain(img.alt ?? '') } : null;
}

/** An image block's picture, when it is the picture alone: never linked, never captioned. */
function imageOf(b: Block): SoPicture | null {
  if (b.name !== 'image' || innerBlocks(b).length) return null;
  const html = ownHtml(b);
  if (/<a\b|<figcaption\b/i.test(html) || ownWords(b)) return null;
  return pictureIn(html, b.attrs.id);
}

// ---------------------------------------------------------------------------
// Layouts
// ---------------------------------------------------------------------------

/** A layout block as the sections it fills. */
export type GutenbergLayout =
  /** A cover: its heading and line over its picture (none for a colour alone), and its buttons. */
  | { type: 'hero'; heading: string; lead: string; buttons: SoButton[]; picture: SoPicture | null }
  /** A heading, a line and buttons together, or buttons alone. */
  | { type: 'cta'; heading: string; lead: string; buttons: SoButton[] }
  /** Columns, each a card: its picture, heading, words and a button. */
  | { type: 'cards'; items: Array<{ title: string; text: string; picture: SoPicture | null; button: SoButton | null }> }
  /** Media beside text: its picture, on the end side or the start, beside its heading, its text as HTML and its buttons. */
  | { type: 'media'; heading: string; html: string; picture: SoPicture; end: boolean; buttons: SoButton[] };

/** Blocks a cover, a group or a column holds that show nothing a section misses: space, and an empty paragraph. */
const empty = (b: Block) => b.name === 'spacer' || (b.name === 'paragraph' && !innerBlocks(b).length && !/<img\b/i.test(ownHtml(b)) && !decodeEntities(ownHtml(b).replace(/<[^<>]*>/g, ''), true).trim());
const shown = (bs: Block[]) => bs.filter((b) => !empty(b));

/**
 * Blocks in the order a heading, up to two lines of words and a row of buttons take: the heading first, then each part
 * optional after it. Null for any other.
 */
function headed(bs: Block[], needButtons: boolean): { heading: string; lead: string; buttons: SoButton[] } | null {
  const [first, ...rest] = shown(bs);
  const heading = first ? headingOf(first) : null;
  if (!heading) return null;
  const last = rest[rest.length - 1];
  const buttons = last ? buttonsOf(last) : null;
  const lines = buttons ? rest.slice(0, -1) : rest;
  if ((needButtons && !buttons) || lines.length > 2) return null;
  const words = lines.map(paragraphOf);
  if (!words.every((w): w is string => !!w)) return null;
  return { heading, lead: words.map((w) => `<p>${w}</p>`).join(''), buttons: buttons ?? [] };
}

/** A cover as a hero: a heading with a line or two and buttons, over a picture or a colour. Never one over a video. */
function coverOf(b: Block): GutenbergLayout | null {
  const a = b.attrs;
  if (a.backgroundType !== undefined && a.backgroundType !== 'image') return null;
  const content = headed(innerBlocks(b), false);
  if (!content || ownWords(b)) return null;
  // Its picture: the one its markup shows, else the one its settings name (an older cover's background).
  const own = ownHtml(b);
  if (/<video\b/i.test(own)) return null;
  const shows = /<img\b/i.test(own);
  const picture = shows ? pictureIn(own, a.id) : typeof a.url === 'string' && a.url.trim() ? { id: attachment(a.id), url: a.url.trim(), alt: plain(a.alt) } : null;
  if (shows && !picture) return null;
  return { type: 'hero', ...content, picture };
}

/** A group of a heading, a line or two and a row of buttons, as a call to action. */
function groupCtaOf(b: Block): GutenbergLayout | null {
  const content = headed(innerBlocks(b), true);
  return content && !ownWords(b) ? { type: 'cta', ...content } : null;
}

/** Columns of cards, two to four alike: each a picture or none, a heading, a line or two, and a button or none. */
function columnsOf(b: Block): GutenbergLayout | null {
  const columns = innerBlocks(b);
  if (columns.length < 2 || columns.length > 4 || ownWords(b) || columns.some((c) => c.name !== 'column' || ownWords(c))) return null;
  // Columns of their own widths are a layout of their own, never a grid of alike cards.
  const widths = new Set(columns.map((c) => (typeof c.attrs.width === 'string' || typeof c.attrs.width === 'number' ? String(c.attrs.width) : '')));
  if (widths.size > 1) return null;
  const items: Extract<GutenbergLayout, { type: 'cards' }>['items'] = [];
  for (const c of columns) {
    const bs = shown(innerBlocks(c));
    const picture = bs[0] ? imageOf(bs[0]) : null;
    const content = headed(picture ? bs.slice(1) : bs, false);
    if (!content || content.buttons.length > 1) return null;
    items.push({ title: content.heading, text: content.lead, picture, button: content.buttons[0] ?? null });
  }
  return { type: 'cards', items };
}

/** Blocks a media and text block's text may hold, which a section's rich text holds as they are. */
const MEDIA_TEXT = new Set(['paragraph', 'heading', 'list', 'list-item', 'quote']);

/** Media and text with a picture: its heading, its text, and a row of buttons under it. */
function mediaTextOf(text: string, b: Block): GutenbergLayout | null {
  const a = b.attrs;
  if (a.mediaType !== undefined && a.mediaType !== 'image') return null;
  const own = ownHtml(b);
  // A picture that links somewhere, or one shown as the side's backdrop, is more than a section's picture.
  if (/<a\b|<video\b|<figcaption\b/i.test(own) || ownWords(b) || a.imageFill === true || (typeof a.href === 'string' && a.href.trim())) return null;
  const picture = pictureIn(own, a.mediaId);
  if (!picture) return null;
  let bs = shown(innerBlocks(b));
  const last = bs[bs.length - 1];
  const buttons = last ? buttonsOf(last) : null;
  if (buttons) bs = bs.slice(0, -1);
  const first = bs[0] ? headingOf(bs[0]) : null;
  if (first) bs = bs.slice(1);
  const holds = (x: Block): boolean => MEDIA_TEXT.has(x.name) && innerBlocks(x).every(holds);
  if (!bs.every(holds)) return null;
  const html = bs.map((x) => blockHtml(text, x)).join('\n');
  if (!first && !html.trim()) return null;
  return { type: 'media', heading: first ?? '', html, picture, end: a.mediaPosition === 'right', buttons: buttons ?? [] };
}

/** A layout block as a layout, or null when it is not one a section holds whole. */
function layoutOf(text: string, b: Block): GutenbergLayout | null {
  if (damaged(b)) return null;
  switch (b.name) {
    case 'cover':
      return coverOf(b);
    case 'group':
      return groupCtaOf(b);
    case 'columns':
      return columnsOf(b);
    case 'media-text':
      return mediaTextOf(text, b);
    case 'buttons':
    case 'button': {
      const buttons = buttonsOf(b);
      return buttons ? { type: 'cta', heading: '', lead: '', buttons } : null;
    }
    default:
      return null;
  }
}

/**
 * A page's block-editor text as its parts (see SoPart): each layout block a section holds whole as a widget of it,
 * whose HTML is the block's own; the rest as the HTML it was. A group that is no layout of its own is read block by
 * block. Only as many layouts, from the top, as leave the page within the sections it is given (see planPageText): each
 * parts its text, and text past the most sections a page takes would be left out, where read as one it fits. Null when
 * the text holds no such layout.
 */
export function gutenbergParts(text: string): SoPart[] | null {
  const blocks = parseBlocks(text);
  if (!blocks) return null;
  // The page's pieces in order: its HTML, and each layout with the HTML it is when it is not one.
  const pieces: Array<string | { layout: GutenbergLayout; html: string }> = [];
  const read = (items: Array<string | Block>) => {
    for (const x of items) {
      if (typeof x === 'string') pieces.push(x);
      else {
        const layout = layoutOf(text, x);
        if (layout) pieces.push({ layout, html: blockHtml(text, x) });
        // Its own HTML is its wrappers, around the blocks it holds, each read in turn.
        else if (x.name === 'group' && !damaged(x)) read(x.inner);
        else pieces.push(blockHtml(text, x));
      }
    }
  };
  read(blocks);
  const layouts = pieces.filter((p) => typeof p !== 'string').length;
  /** The parts with the first `n` layouts as sections, and how many runs of text between them those part. */
  const assemble = (n: number) => {
    const parts: SoPart[] = [];
    let taken = 0;
    let texts = 0;
    let html = '';
    const flush = () => {
      if (!html.trim()) return;
      parts.push({ html });
      if (/\S/.test(html.replace(/<!--[\s\S]*?-->|<[^<>]*>/g, ''))) texts++;
      html = '';
    };
    for (const p of pieces) {
      if (typeof p === 'string') html += p;
      else if (taken < n) {
        taken++;
        flush();
        parts.push({ widgets: [{ kind: 'gutenberg', layout: p.layout, html: p.html }] });
      } else html += p.html;
    }
    flush();
    return { parts, texts };
  };
  const fits = (n: number) => n <= Math.min(MAX_PAGE_WIDGETS, MAX_LAYOUT_WIDGETS) && assemble(n).texts <= MAX_PAGE_SECTIONS;
  // Each layout taken parts the text further: the most that fit, found by halves.
  let lo = 0;
  let hi = layouts;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo ? assemble(lo).parts : null;
}

// ---------------------------------------------------------------------------
// As a page's sections
// ---------------------------------------------------------------------------

/** The sections a layout fills on a page, or null when the site's design can't hold it as it is: it is then text. */
export function gutenbergSections<L>(layout: GutenbergLayout, r: SectionReader<L>): SoSection[] | null {
  const action = (b: SoButton | null | undefined, label: string, to: string): Record<string, unknown> | null => {
    if (!b) return {};
    if (!b.label) return null;
    if (!b.href) return { [label]: b.label };
    const link = r.link(b.href, b.newTab);
    // A button whose address can't be kept keeps its words in the text, which says so.
    return link ? { [label]: b.label, [to]: link } : null;
  };
  const actions = (buttons: SoButton[], [label1, to1, label2, to2]: [string, string, string, string]) => {
    const one = action(buttons[0], label1, to1);
    const two = action(buttons[1], label2, to2);
    return one && two ? { ...one, ...two } : null;
  };
  switch (layout.type) {
    case 'hero': {
      const heading = r.plain(layout.heading);
      const acts = actions(layout.buttons, ['primaryLabel', 'primaryLink', 'secondaryLabel', 'secondaryLink']);
      if (!heading || !acts) return null;
      const image = layout.picture ? r.image(layout.picture) : null;
      // Under the page's introduction, which holds its title.
      return [{ componentId: image ? 'hero.split' : 'hero.centered', props: { heading, headingLevel: 'h2', lead: r.plain(layout.lead), ...acts, ...(image ? { image } : {}) } }];
    }
    case 'cta': {
      const acts = actions(layout.buttons, ['primaryLabel', 'primaryLink', 'secondaryLabel', 'secondaryLink']);
      return acts ? [{ componentId: 'cta.banner', props: { heading: r.plain(layout.heading), lead: r.plain(layout.lead), ...acts } }] : null;
    }
    case 'cards': {
      const items: Array<Record<string, unknown>> = [];
      for (const c of layout.items) {
        const title = r.plain(c.title);
        const act = action(c.button, 'linkLabel', 'link');
        if (!title || !act) return null;
        const image = c.picture ? r.image(c.picture) : null;
        items.push({ title, description: r.plain(c.text), ...(image ? { image } : {}), ...act });
      }
      const n = items.length;
      return [{ componentId: 'features.grid', props: { items }, ...(n === 2 ? { variants: { layout: 'two-columns' } } : n === 4 ? { variants: { layout: 'four-columns' } } : {}) }];
    }
    case 'media': {
      const image = r.image(layout.picture);
      const body: RichText | null = layout.html.trim() ? r.rich(layout.html) : [];
      const acts = actions(layout.buttons, ['actionLabel', 'actionLink', 'linkLabel', 'link']);
      // Its picture is the section's: one the export doesn't list leaves the block in the text, which says so.
      if (!image || !body || !acts) return null;
      return [{ componentId: 'content.media', props: { heading: r.plain(layout.heading), body, image, ...acts }, ...(layout.end ? { variants: { layout: 'media-end' } } : {}) }];
    }
  }
}
