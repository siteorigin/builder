/**
 * A raw HTML snippet, made into Builder elements (#5512): markup copied from a website's source, a prototype or a design
 * tool, pasted through Insert's Paste HTML or with ⌘V on the canvas. Its sections, containers, headings, paragraphs,
 * lists, quotes, figures, buttons, links, images and rules become the same blocks a Webflow copy does
 * (engine/webflow-paste), so they go in through the same insert, as one change; each keeps the styles of its own `style`
 * attribute that Builder has controls for, read as a Webflow class's are (engine/webflow-styles). A paragraph with links
 * in it becomes rich text, so its links keep going where they went.
 *
 * Nothing in it runs or is fetched: scripts, frames, objects, embeds, media and forms are taken out as it is read, with
 * every event handler (shared/html-reader parseMarkup), and each is counted, so the paste can say what it removed. An
 * image comes in as an empty image with its description, for the author to pick its picture, unless its address is one
 * of the project's own library pictures (`libraryImages`): downloading a site's pictures is the website importer's job.
 * A background picture in a `style` is left out, and counted. A link keeps only an address on the web, an email address,
 * a telephone number, a place on the page or an address on the site (`pastedHref`).
 *
 * Pure: reading and planning only. lib/webflow-paste commits the operations as one change.
 */
import { parseMarkup, type MarkupElement, type MarkupNode } from '@shared/html-reader';
import type { RichDomNode } from '@shared/richtext-tree';
import { TEXT_LIMITS } from '@shared/text-limits';
import type { ProjectState, StyleValue } from '@shared/types';
import { libraryFileAt } from '@shared/redirects';
import { blockCount, blockOperations, looksLikeWebflow, WEBFLOW_LIMITS, type WebflowBlock } from '@engine/webflow-paste';
import { parseStyleLess, stylesFor, webflowLook, type WebflowStyleKind } from '@engine/webflow-styles';

/** What was taken out of a snippet, or left out of it, by what the author would call it. */
export type HtmlSkip = 'script' | 'handler' | 'frame' | 'embed' | 'form' | 'background' | 'other';

export type HtmlReading =
  | { ok: true; blocks: WebflowBlock[]; made: number; images: number; skipped: Partial<Record<HtmlSkip, number>> }
  | { ok: false; error: string };

/** Why a snippet larger than a paste reads isn't pasted. */
export const HTML_TOO_LARGE = 'The copied HTML is too large to paste. Copy a smaller part of the page.';

/** Elements that are only words in a line of text: their words join the text around them. */
const INLINE = new Set([
  'span',
  'strong',
  'b',
  'em',
  'i',
  'a',
  'code',
  'small',
  'mark',
  'u',
  's',
  'del',
  'ins',
  'sub',
  'sup',
  'abbr',
  'cite',
  'q',
  'time',
  'kbd',
  'samp',
  'var',
  'dfn',
  'label',
  'bdi',
  'bdo',
  'data',
  'font',
  'wbr'
]);
/** The containers a snippet's sections keep their tag as. */
const LANDMARKS = new Set(['section', 'header', 'footer', 'nav']);
/** Elements read for what they hold alone: a whole page's wrappers. */
const TRANSPARENT = new Set(['html', 'body']);
/** What the reader took out, by tag, as the author would call it; anything else it takes out (a page's head, its styles) is no loss. */
const DROPPED: Record<string, HtmlSkip> = {
  script: 'script',
  iframe: 'frame',
  frame: 'frame',
  frameset: 'frame',
  object: 'embed',
  embed: 'embed',
  applet: 'embed',
  video: 'embed',
  audio: 'embed',
  form: 'form',
  input: 'form',
  select: 'form',
  textarea: 'form',
  svg: 'other',
  canvas: 'other',
  math: 'other'
};
/** The elements a paste converts (the issue's allowlist, with a page's own wrappers). */
const CONVERTED = new Set([
  ...['section', 'div', 'header', 'footer', 'nav', 'main', 'article', 'aside', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p'],
  ...['ul', 'ol', 'li', 'a', 'button', 'img', 'figure', 'blockquote', 'hr', 'html', 'body']
]);
/** A whole opening tag of any element, as a snippet starts. */
const OPENS = /^(?:<!doctype\s[^>]*>\s*)?<[a-z][a-z0-9-]*(?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?\/?>/i;
/** Each whole tag, in order: an end tag's name and anything after it, or an opening tag's name; quoted values are inside the match. */
const TAGS = /<(?:\/([a-z][a-z0-9-]*)(\s*|\s(?:[^<>"']|"[^"]*"|'[^']*')*)|([a-z][a-z0-9-]*)(?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?\/?)>/gi;
const VOID = new Set(['img', 'hr', 'br']);

/**
 * Reading `text`'s whole tags in order: whether it opens an element a paste converts, and whether it closes an element
 * opened before the end tag or holds an element that has no end tag. `opened`: the elements opened so far, updated.
 */
function scan(text: string, opened: Set<string>): { converted: boolean; closed: boolean } {
  let converted = false;
  let closed = false;
  for (const [, end, rest, open] of text.matchAll(TAGS)) {
    const name = (end ?? open).toLowerCase();
    // An end tag with more than its name in it (words about one) closes nothing; read whole, its quotes hide no tags.
    if (end) closed ||= !rest.trim() && opened.has(name);
    else {
      converted ||= CONVERTED.has(name);
      closed ||= VOID.has(name);
      opened.add(name);
    }
    if (converted && closed) break;
  }
  return { converted, closed };
}

/**
 * Whether `text` is an HTML snippet: after any comments and a doctype, it starts with a whole opening tag, and outside
 * its comments it holds a whole tag of one of the elements a paste converts, and an end tag or an element without one.
 * Ordinary text with a "<" in it ("<div is a container"), and a Webflow copy, are left to whatever takes them. Its
 * start, and its end for the end tag, are read. `partial`: `text` is only the start of what was copied, whose end tag
 * can't be looked for, or is pasted as HTML on purpose, which needs none.
 */
export function looksLikeHtml(text: string, partial = false): boolean {
  const head = text.slice(0, 65_536).trimStart();
  if (looksLikeWebflow(head)) return false;
  const bare = head.replace(/<!--[\s\S]*?(?:-->|$)/g, '').trimStart();
  if (!OPENS.test(bare)) return false;
  const opened = new Set<string>();
  const { converted, closed } = scan(bare, opened);
  if (!converted) return false;
  if (partial || closed) return true;
  // The end tag of an element it opened first (or a whole image, rule or line break tag) is what tells markup from
  // words about tags (`<p> is for paragraphs and </span> closes a span`): markup that leaves every end tag out (`<p>One<p>Two`) goes in through
  // Insert's Paste HTML instead.
  // A long one's end is read too, after where its start was read.
  return text.length > 65_536 && scan(text.slice(Math.max(65_536, text.length - 4096)), opened).closed;
}

/** The longest address a link keeps: past it, the words stay and the link doesn't. */
const MAX_HREF = 2048;
/**
 * How much of a snippet's rich text may be its links' addresses: rich text keeps a link's address on each of its runs,
 * so a long one around many marks is written many times over.
 */
const MAX_LINK_WEIGHT = 262_144;
/**
 * An address a pasted link can keep: on the web, an email address or telephone number, a place on the page, or an
 * address on this site. Never a script's, and never one naming the project's own records (an entry, a file), which a
 * snippet from elsewhere can't know.
 */
export function pastedHref(raw: string | undefined): string | undefined {
  const href = raw?.trim() ?? '';
  return href && href.length <= MAX_HREF && /^(?:https?:\/\/|mailto:|tel:|#|\/(?!\/))/i.test(href) ? href : undefined;
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const isEl = (n: MarkupNode): n is MarkupElement => typeof n !== 'string';
const refuse = (error: string): HtmlReading => ({ ok: false, error });

type ContainerTag = Extract<WebflowBlock, { kind: 'container' }>['tag'];

/**
 * Read `html` into blocks, with what was taken out or left out counted: a snippet too large, nested too deep or holding
 * too many elements or too much text is refused whole, as a Webflow copy is.
 */
export function readHtmlSnippet(html: string): HtmlReading {
  if (html.length > WEBFLOW_LIMITS.chars) return refuse(HTML_TOO_LARGE);
  let parsed: ReturnType<typeof parseMarkup>;
  try {
    parsed = parseMarkup(html, ['button']);
  } catch {
    return refuse(HTML_TOO_LARGE);
  }
  const top = parsed.nodes;

  const skipped: Partial<Record<HtmlSkip, number>> = {};
  const skip = (why: HtmlSkip, n = 1) => void (n > 0 && (skipped[why] = (skipped[why] ?? 0) + n));
  skip('handler', parsed.handlers);
  for (const [tag, n] of parsed.dropped) if (Object.hasOwn(DROPPED, tag)) skip(DROPPED[tag], n);

  let elements = 0;
  let tooDeep = false;
  const census = (nodes: MarkupNode[], depth: number) => {
    for (const n of nodes)
      if (isEl(n)) {
        elements++;
        if (depth > WEBFLOW_LIMITS.depth) tooDeep = true;
        else census(n.children, depth + 1);
      }
  };
  census(top, 1);
  if (tooDeep) return refuse(`The copied HTML nests more than ${WEBFLOW_LIMITS.depth} levels deep. Copy a smaller part of the page.`);
  if (elements > WEBFLOW_LIMITS.nodes)
    return refuse(`The copied HTML has more than ${WEBFLOW_LIMITS.nodes} elements. Copy a smaller part of the page.`);

  let tooLong = false;
  let total = 0;
  let images = 0;
  let linkWeight = 0;
  /** Text as it shows, on one line, counted against the limits on each text and on all of them. */
  const shown = (s: string): string => {
    const text = oneLine(s);
    total += text.length;
    if (text.length > WEBFLOW_LIMITS.text || total > WEBFLOW_LIMITS.allText) tooLong = true;
    return text;
  };
  /** The styles of `el`'s own `style` attribute that a node of `kind` takes; a background picture is counted and left out. */
  const styled = (el: MarkupElement, kind: WebflowStyleKind | 'link' | 'divider', row = false): { styles?: Record<string, StyleValue> } => {
    const css = el.attrs.style ?? '';
    const look = webflowLook(css, () => undefined);
    if (parseStyleLess(css).some(([prop, value]) => (prop === 'background' || prop === 'background-image') && /url\(/i.test(value)))
      skip('background');
    // A flex row starts as CSS lays one out, stretched and on one line, where a Row starts centred and wrapping.
    const own = row ? { align: 'stretch', wrap: false, ...look.styles } : look.styles;
    const styles = stylesFor(kind as WebflowStyleKind, own);
    return Object.keys(styles).length ? { styles } : {};
  };
  /** Whether `el` lays its children out in a line, by its own style. */
  const inRow = (el: MarkupElement): boolean => webflowLook(el.attrs.style ?? '', () => undefined).styles.layout === 'row';

  /** Whether `n` is words in a line of text: a link only when all it holds is. */
  const inline = (n: MarkupNode): boolean =>
    !isEl(n) || n.tag === 'br' || (INLINE.has(n.tag) && (n.tag !== 'a' || n.children.every(inline)));
  /** The words of `nodes` as they read; a block inside text gives its words as the line reads them. */
  const words = (nodes: MarkupNode[]): string =>
    nodes
      .map((n) => {
        if (!isEl(n)) return n;
        if (n.tag === 'br') return ' ';
        if (n.tag === 'img') return '';
        if (n.tag === 'button' || INLINE.has(n.tag)) return words(n.children);
        return ` ${words(n.children)} `;
      })
      .join('');
  /** Whether a link in `nodes` goes somewhere: the text holding it is then rich text, to keep it. */
  const linked = (nodes: MarkupNode[]): boolean =>
    nodes.some((n) => isEl(n) && ((n.tag === 'a' && !!pastedHref(n.attrs.href)) || linked(n.children)));
  const elementsIn = (nodes: MarkupNode[]): number => nodes.reduce((sum, n) => sum + (isEl(n) ? 1 + elementsIn(n.children) : 0), 0);
  /** `nodes` as the rich text reader takes them: their words, links and marks. */
  const dom = (nodes: MarkupNode[]): RichDomNode[] =>
    nodes.map((n): RichDomNode => {
      if (!isEl(n)) return n;
      const href = n.tag === 'a' ? pastedHref(n.attrs.href) : undefined;
      // Each run inside it carries its address.
      // Each run inside it carries its address, as UTF-8: a marked element can leave a run before and after it.
      if (href) linkWeight += new TextEncoder().encode(href).length * (1 + 2 * elementsIn(n.children));
      return {
        tag: n.tag,
        ...(href ? { href, ...(n.attrs.target === '_blank' ? { newTab: true } : {}) } : {}),
        children: dom(n.children)
      };
    });
  /**
   * A paragraph of the words in `nodes`, rich text when a link in it goes somewhere; none when it holds no words. `tag`:
   * a quote's or caption's own, which stays plain text.
   */
  const prose = (nodes: MarkupNode[], el?: MarkupElement, tag?: 'blockquote' | 'figcaption'): WebflowBlock | null => {
    const text = shown(words(nodes));
    if (!text) return null;
    const rich = !tag && linked(nodes) ? { rich: dom([{ tag: 'p', attrs: {}, children: nodes }]) } : {};
    return { kind: 'paragraph', text, ...(tag ? { tag } : {}), ...rich, ...(el ? styled(el, 'text') : {}) };
  };
  const hasImage = (el: MarkupElement): boolean => el.children.some((c) => isEl(c) && (c.tag === 'img' || hasImage(c)));
  /** An image, empty, with its description: its picture is the author's to pick. */
  const image = (el: MarkupElement): WebflowBlock => {
    images++;
    const said = oneLine(el.attrs.alt ?? '');
    // Alt text longer than an image's can be is left for the author to write again, rather than cut short.
    const alt = said.length > TEXT_LIMITS.imageAlt ? '' : said;
    // A picture at an address of the site's own library may be one of the project's: nothing is fetched for it.
    const src = el.attrs.src?.trim() ?? '';
    return {
      kind: 'image',
      alt,
      ...(/^\/assets\//i.test(src) && src.length <= MAX_HREF ? { src } : {}),
      ...(el.attrs.alt === '' ? { decorative: true as const } : {}),
      ...styled(el, 'image')
    };
  };
  /**
   * Text that may hold images among its words (a picture in a paragraph): its words before, each image, and its words
   * after, in order, as blocks of their own.
   */
  const lifted = (nodes: MarkupNode[], make: (run: MarkupNode[]) => WebflowBlock | null): WebflowBlock[] => {
    const out: WebflowBlock[] = [];
    let run: MarkupNode[] = [];
    const flush = () => {
      const p = run.length ? make(run) : null;
      if (p) out.push(p);
      run = [];
    };
    const walk = (list: MarkupNode[]) => {
      for (const n of list) {
        if (isEl(n) && n.tag === 'img') {
          flush();
          out.push(image(n));
        } else if (isEl(n) && hasImage(n)) walk(n.children);
        else run.push(n);
      }
    };
    walk(nodes);
    flush();
    return out;
  };

  const heading = (el: MarkupElement): WebflowBlock[] =>
    lifted(el.children, (run) => {
      const text = shown(words(run));
      const level = Number(el.tag[1]) as 1 | 2 | 3 | 4 | 5 | 6;
      return text ? { kind: 'heading', level, text, ...styled(el, 'text') } : null;
    });
  /** A button, or a link standing on its own: its words its label, and a link's address where it goes. */
  const button = (el: MarkupElement): WebflowBlock[] => {
    const label = shown(words(el.children));
    if (!label) return [];
    const href = el.tag === 'a' ? pastedHref(el.attrs.href) : undefined;
    const to = href ? { href, ...(el.attrs.target === '_blank' ? { newTab: true } : {}) } : {};
    // A link looks like a link (a menu's, say) unless its role or class marks it as a button.
    const asButton =
      el.tag === 'button' || el.attrs.role === 'button' || /(?:^|[\s_-])(?:btn|button|cta)(?:$|[\s_-])/i.test(el.attrs.class ?? '');
    return [{ kind: 'button', label, ...to, ...(asButton ? {} : { appearance: 'link' as const }), ...styled(el, 'link') }];
  };
  /** A link or button that can stand on its own as a button: one holding only words. */
  const actionable = (n: MarkupNode): boolean => isEl(n) && (n.tag === 'button' || n.tag === 'a') && n.children.every(inline);
  /**
   * `nodes` as blocks. A run of words and inline elements between blocks becomes a paragraph of its own, unless all it
   * holds is links and buttons (a row of calls to action): each is then a button.
   */
  const blocksIn = (nodes: MarkupNode[]): WebflowBlock[] => {
    const out: WebflowBlock[] = [];
    let run: MarkupNode[] = [];
    const flush = () => {
      const held = run.filter((r) => (isEl(r) ? r.tag !== 'br' : r.trim()));
      if (held.length && held.every(actionable)) held.forEach((b) => out.push(...button(b as MarkupElement)));
      else if (held.length) out.push(...lifted(run, (r) => prose(r)));
      run = [];
    };
    for (const n of nodes) {
      if (inline(n) || actionable(n)) run.push(n);
      else {
        flush();
        out.push(...block(n as MarkupElement));
      }
    }
    flush();
    return out;
  };
  /** A container of `children`, or none when `el` held something and all of that was left out. */
  const container = (el: MarkupElement, children: WebflowBlock[], tag?: ContainerTag): WebflowBlock[] => {
    if (!children.length && el.children.some((c) => isEl(c) || c.trim())) return [];
    const row = inRow(el);
    return [{ kind: 'container', primitive: row ? 'row' : 'stack', ...(tag ? { tag } : {}), ...styled(el, 'element', row), children }];
  };
  /** A list's items: its own as they are, anything else in an item of its own, as a list holds only items. */
  const items = (el: MarkupElement): WebflowBlock[] => {
    const out: WebflowBlock[] = [];
    let run: MarkupNode[] = [];
    const flush = () => {
      const inside = run.length ? blocksIn(run) : [];
      if (inside.length) out.push({ kind: 'container', primitive: 'stack', tag: 'li', children: inside });
      run = [];
    };
    for (const c of el.children) {
      if (isEl(c) && c.tag === 'li') {
        flush();
        out.push(...container(c, blocksIn(c.children), 'li'));
      } else run.push(c);
    }
    flush();
    return out;
  };
  /** A figure: its picture and what goes with it, its caption kept as its caption. */
  const figure = (el: MarkupElement): WebflowBlock[] => {
    const children = el.children.flatMap((c): WebflowBlock[] => {
      if (!isEl(c) || c.tag !== 'figcaption') return blocksIn([c]);
      const caption = prose(c.children, c, 'figcaption');
      return caption ? [caption] : [];
    });
    return container(el, children, 'figure');
  };
  /** A quote: one quote of its words when it holds only words, else a quote holding its paragraphs. */
  const quote = (el: MarkupElement): WebflowBlock[] => {
    if (el.children.every(inline)) {
      const q = prose(el.children, el, 'blockquote');
      return q ? [q] : [];
    }
    return container(el, blocksIn(el.children), 'blockquote');
  };
  /** One element as blocks: none when it shows nothing, its children when it only wraps them. */
  const block = (el: MarkupElement): WebflowBlock[] => {
    const t = el.tag;
    if (/^h[1-6]$/.test(t)) return heading(el);
    // A caption outside a figure is a paragraph.
    if (t === 'p' || t === 'figcaption') return lifted(el.children, (run) => prose(run, el));
    if (t === 'blockquote') return quote(el);
    if (t === 'figure') return figure(el);
    if (t === 'img') return [image(el)];
    if (t === 'hr') return [{ kind: 'divider', ...styled(el, 'divider') }];
    if (actionable(el)) return button(el);
    if (t === 'ul' || t === 'ol') return container(el, items(el), t);
    // A list item away from a list is a container of what it holds.
    if (t === 'li') return container(el, blocksIn(el.children));
    if (LANDMARKS.has(t)) return container(el, blocksIn(el.children), t as ContainerTag);
    if (TRANSPARENT.has(t)) return blocksIn(el.children);
    // A link around blocks (a card) keeps what it holds; its address can't go around them.
    if (t === 'a' && pastedHref(el.attrs.href)) skip('other');
    // A div, and any element the paste has no element of its own for: a container of what it holds.
    return container(el, blocksIn(el.children));
  };

  const blocks = blocksIn(top);
  if (linkWeight > MAX_LINK_WEIGHT) return refuse(HTML_TOO_LARGE);
  if (tooLong)
    return refuse(
      `The copied HTML has more text than a paste can take (${WEBFLOW_LIMITS.text.toLocaleString('en-US')} characters in one text, ${WEBFLOW_LIMITS.allText.toLocaleString('en-US')} in all). Copy a smaller part of the page.`
    );
  if (!blocks.length) {
    const left = htmlSkippedText(skipped);
    return refuse(`Nothing in the copied HTML can be added.${left ? ` ${left}` : ''}`);
  }
  const made = blocks.reduce((sum, b) => sum + blockCount(b), 0);
  // The operations it takes, with two more at most for what goes around it (see readWebflow).
  if (blocks.reduce((sum, b) => sum + blockOperations(b), 2) > WEBFLOW_LIMITS.operations)
    return refuse('The copied HTML would make too many elements to paste at once. Copy a smaller part of the page.');
  return { ok: true, blocks, made, images, skipped };
}

const SKIP_WORDS: Record<HtmlSkip, [string, string]> = {
  script: ['script', 'scripts'],
  handler: ['event handler', 'event handlers'],
  frame: ['frame', 'frames'],
  embed: ['embed', 'embeds'],
  form: ['form element', 'form elements'],
  background: ['background image', 'background images'],
  other: ['other element', 'other elements']
};
/** What is removed for safety, rather than only left out. */
const REMOVED: HtmlSkip[] = ['script', 'handler', 'frame', 'embed'];

const listed = (parts: string[]) => (parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

/**
 * What was taken out and left out, in a short sentence each ("Removed 1 script and 2 event handlers. Left out 1 form
 * element."), or "" when nothing was.
 */
export function htmlSkippedText(skipped: Partial<Record<HtmlSkip, number>>): string {
  const said = (keys: HtmlSkip[]) =>
    keys.filter((k) => (skipped[k] ?? 0) > 0).map((k) => `${skipped[k]} ${SKIP_WORDS[k][skipped[k] === 1 ? 0 : 1]}`);
  const removed = said(REMOVED);
  const left = said((Object.keys(SKIP_WORDS) as HtmlSkip[]).filter((k) => !REMOVED.includes(k)));
  return [removed.length ? `Removed ${listed(removed)}.` : '', left.length ? `Left out ${listed(left)}.` : ''].filter(Boolean).join(' ');
}

/** What the paste says of its images, which come in empty: "" when it has none. */
export function htmlImagesText(images: number): string {
  if (!images) return '';
  return images === 1
    ? 'Its image came in empty: pick its picture in the Inspector.'
    : `Its ${images} images came in empty: pick each one’s picture in the Inspector.`;
}

/**
 * `blocks` with each image whose address is one of the project's library pictures (a snippet copied from this site's
 * own pages) showing that picture, and how many images still come in empty. `lost`: pictures whose file is gone.
 */
export function libraryImages(
  blocks: WebflowBlock[],
  state: Pick<ProjectState, 'assets'>,
  lost: ReadonlySet<string> = new Set()
): { blocks: WebflowBlock[]; empty: number } {
  let empty = 0;
  const place = (b: WebflowBlock): WebflowBlock => {
    if (b.kind === 'container') return { ...b, children: b.children.map(place) };
    if (b.kind !== 'image' || b.url) return b;
    const found = b.src ? libraryFileAt(state, b.src.split(/[?#]/)[0]) : undefined;
    if (found?.kind === 'image' && !lost.has(found.id)) return { ...b, assetId: found.id };
    empty++;
    return b;
  };
  return { blocks: blocks.map(place), empty };
}
