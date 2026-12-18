/**
 * The Posts writer's editable text, to and from a post's stored text. The writer shows an article as the site will:
 * paragraphs, section headings (h2 to h4), quotes, lists (and lists inside their items), code, blocks of code, tables,
 * horizontal rules and pictures with their captions, with links kept as their
 * destinations (a page by its address, a post as `entry:` and its ID). Pictures are single blocks the text flows
 * around: they are chosen and described in a dialog, never typed into.
 */
import type {
  LinkCount,
  LinkValue,
  ProjectState,
  RichBlock,
  RichImageBlock,
  RichListBlock,
  RichSpan,
  RichText,
  RichTextBlock
} from '@shared/types';
import {
  codeLang,
  fenceLang,
  blockId,
  HEADING_ID_RE,
  isImageBlock,
  isListBlock,
  isTableBlock,
  isTextBlock,
  documentTarget,
  linkQuery,
  MAX_LIST_DEPTH,
  MAX_LINK_QUERY,
  MAX_TABLE_CELLS,
  MAX_TABLE_COLUMNS,
  linkToTarget,
  spanRuns,
  tableFits,
  cleanBlocks,
  mapRuns,
  type RichIndexes,
  type RichPages,
  type RichRoutes
} from '@shared/richtext';
import { linkRels, relsFromAttribute } from '@shared/link-rel';
import { LINK_EVENT_ATTR, eventText, linkCount, linkEventProblem } from '@shared/link-count';
import { blocksFromDom, type ArticleRead, type RichDomNode } from './richtext';
import { CODE_LINES } from '@shared/richtext-tree';
import { listStart, settleListStarts } from '@shared/list-starts';
import { collectionIndexRoutes } from '@shared/archives';
import { isLinkedFileKind } from '@shared/document-files';
import { formerPage } from '@shared/former-pages';
import { entryRoute } from '@shared/collections';
import { MAX_ENTRY_BLOCKS, MAX_ENTRY_CHARS, normalizeLink } from '@engine/values';
import { pastedMarkdownHtml } from '@shared/markdown-html';
import { articleLinks, KEPT_LINK, withScheme } from './article-links';
import { CODE_CHAR, inlineMarkdown } from './inline-markdown';
import { textLength, type TextLength } from '@shared/entry-fields';
import { assetUrl } from '@shared/model';

/** The class a check list carries, as the site's own lists do. */
const CHECK_CLASS = 'so-rich--check';

/** Where a link the writer shows goes, as its href. */
export const linkHref = (link: LinkValue, state: ProjectState) => linkToTarget(link, state.pages);

function appendText(parent: Node, text: string) {
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    if (i) parent.appendChild(document.createElement('br'));
    if (line) parent.appendChild(document.createTextNode(line));
  });
}

/** How a counted anchor's clicks are counted, as its LINK_EVENT_ATTR says: under a name it can keep, or its words. */
export function anchorCount(a: Element): LinkCount {
  const event = eventText(a.getAttribute(LINK_EVENT_ATTR));
  return event && !linkEventProblem(event) ? { event } : {};
}

/**
 * The first and last anchor of the link `a` is part of: one link whose words are partly bold, italic or code is drawn
 * as an anchor for each part, as the site draws it, so the neighbours it touches that go to the same place and say
 * the same about it, counted the same, but are marked differently, are the same link. The canvas reads a link the same
 * way.
 */
export function linkParts(a: HTMLElement): [HTMLElement, HTMLElement] {
  const marks = (x: Element) => {
    const kinds = new Set<string>();
    const walker = document.createTreeWalker(x, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (!t.nodeValue?.trim()) continue;
      const inside = (sel: string) => {
        const m = t.parentElement?.closest(sel);
        return !!m && x.contains(m);
      };
      kinds.add(`${inside('strong, b') ? 'S' : ''}${inside('em, i') ? 'E' : ''}${inside('code') ? 'C' : ''}`);
    }
    return [...kinds].sort().join();
  };
  const said = (x: Element) =>
    JSON.stringify(['href', 'target', 'rel', LINK_EVENT_ATTR, 'data-link', 'data-href'].map((k) => x.getAttribute(k)));
  const next = (n: HTMLElement, back: boolean): HTMLElement | null => {
    let m = back ? n.previousSibling : n.nextSibling;
    while (m && (m.nodeType === Node.COMMENT_NODE || (m.nodeType === Node.TEXT_NODE && !m.nodeValue)))
      m = back ? m.previousSibling : m.nextSibling;
    return m instanceof HTMLElement && m.tagName === 'A' && said(m) === said(a) && marks(m) !== marks(n) ? m : null;
  };
  let first = a;
  let last = a;
  for (let m = next(first, true); m; m = next(first, true)) first = m;
  for (let m = next(last, false); m; m = next(last, false)) last = m;
  return [first, last];
}

/**
 * The anchors the browser's createLink left on the words `range` holds, going to `href`, each cut to those words: a new
 * link it joined to a neighbour going to the same place gives the neighbour's words back to an anchor of their own,
 * as they were, so what the link dialog sets on the link (its count) is set on the chosen words only.
 */
export function linkedWords(root: HTMLElement, range: Range, href: string): HTMLAnchorElement[] {
  const out: HTMLAnchorElement[] = [];
  for (const a of root.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    if (a.getAttribute('href') !== href || !range.intersectsNode(a)) continue;
    const away = (from: [Node, number], to: [Node, number], before: boolean) => {
      const part = document.createRange();
      part.setStart(...from);
      part.setEnd(...to);
      // Nothing but the empty halves of marks the range cut through: no words, no break or picture.
      if (!part.toString() && !part.cloneContents().querySelector('br, img, picture, svg, video')) return;
      const b = a.cloneNode(false) as HTMLAnchorElement;
      b.append(part.extractContents());
      if (before) a.before(b);
      else a.after(b);
    };
    // A range's end inside the anchor, or on it between two of its children.
    if (a.contains(range.endContainer)) away([range.endContainer, range.endOffset], [a, a.childNodes.length], false);
    if (a.contains(range.startContainer)) away([a, 0], [range.startContainer, range.startOffset], true);
    out.push(a);
  }
  return out;
}

/**
 * The link the Link command edits: the one holding the caret, or all of the chosen words. Words reaching past a link,
 * whichever way they were chosen, get a link of their own instead.
 */
export function heldLink(root: HTMLElement, range: Range | null): HTMLAnchorElement | null {
  // Only spaces chosen: no words to say which link, so they take a link of their own.
  if (!range || (!range.collapsed && !range.toString().trim())) return null;
  const holder = range.collapsed ? range.startContainer : range.commonAncestorContainer;
  const a = (holder instanceof Element ? holder : holder.parentElement)?.closest<HTMLAnchorElement>('a[href]');
  if (a) return root.contains(a) ? a : null;
  if (range.collapsed) return null;
  // Words chosen from just outside a link's edge: every word they cover is in that one link.
  let only: HTMLAnchorElement | null = null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    if (!coveredText(range, t).trim()) continue;
    const at = t.parentElement?.closest<HTMLAnchorElement>('a[href]') ?? null;
    // The parts of one link split by bold or italic are that one link.
    const first = at && (linkParts(at)[0] as HTMLAnchorElement);
    if (!first || (only && first !== only)) return null;
    only = first;
  }
  return only && root.contains(only) ? only : null;
}

/** The part of a text node's words a range covers: a range that only reaches an element's edge covers none of it. */
export function coveredText(range: Range, t: Node): string {
  if (!range.intersectsNode(t)) return '';
  const text = t.nodeValue ?? '';
  return text.slice(t === range.startContainer ? range.startOffset : 0, t === range.endContainer ? range.endOffset : text.length);
}

/** Take off what marks a link as having nowhere to go since a redesign, once it goes somewhere. */
export function clearLostLink(a: HTMLElement) {
  delete a.dataset.linkLost;
}

function keepLink(a: HTMLElement, link: LinkValue, href: string) {
  clearLostLink(a);
  a.dataset.link = JSON.stringify(link);
  a.dataset.href = href;
}

function appendSpans(parent: HTMLElement, spans: RichSpan[], state: ProjectState) {
  for (const s of spans) {
    let host: HTMLElement = parent;
    // A place in the text that links go to (#6187), around its words: not an ID, which the writer's own page could have.
    if (s.id) {
      host = host.appendChild(document.createElement('span'));
      host.dataset.place = s.id;
    }
    if (s.link) {
      const a = document.createElement('a');
      const href = linkHref(s.link, state);
      a.setAttribute('href', href);
      keepLink(a, s.link, href);
      // A link a redesign left with nowhere to go (#5933), marked as the website's plain words are not.
      if (s.link.type === 'page' && formerPage(state, s.link.target)) a.dataset.linkLost = '';
      if (s.link.newTab) a.setAttribute('target', '_blank');
      const rels = linkRels(s.link);
      if (rels.length) a.setAttribute('rel', rels.join(' '));
      // Whether its clicks are counted is its anchor's to say, as it is on the site: the link dialog changes it there.
      const count = linkCount(s.link);
      if (count) a.setAttribute(LINK_EVENT_ATTR, count.event ?? '');
      host.appendChild(a);
      host = a;
    }
    if (s.strong) host = host.appendChild(document.createElement('strong'));
    if (s.em) host = host.appendChild(document.createElement('em'));
    if (s.code) host = host.appendChild(document.createElement('code'));
    appendText(host, s.text);
  }
  // A block that ends with a line break needs one more to show the empty line after it, as the site's text does.
  if (spans.at(-1)?.text.endsWith('\n')) parent.appendChild(document.createElement('br'));
  // An empty block still holds a line to type in.
  if (!parent.childNodes.length) parent.appendChild(document.createElement('br'));
}

/** A picture as the writer shows it: one block that cannot be typed into, with its caption under it. */
export function figureElement(b: RichImageBlock, state: ProjectState, devUrl: string | null): HTMLElement {
  const fig = document.createElement('figure');
  fig.className = 'post-figure';
  fig.contentEditable = 'false';
  fig.dataset.assetId = b.assetId;
  fig.dataset.alt = typeof b.alt === 'string' ? b.alt : '';
  if (typeof b.caption === 'string' && b.caption) fig.dataset.caption = b.caption;
  if (b.decorative) fig.dataset.decorative = 'true';
  fillFigure(fig, state, devUrl);
  return fig;
}

/** Draw a figure from its data: the picture (or what is wrong with it), and its caption. */
export function fillFigure(fig: HTMLElement, state: ProjectState, devUrl: string | null): void {
  fig.replaceChildren();
  const id = fig.dataset.assetId ?? '';
  const asset = Object.hasOwn(state.assets.assets, id) ? state.assets.assets[id] : undefined;
  const src = asset?.kind === 'image' ? assetUrl(devUrl, asset.file) : null;
  if (src) {
    const img = document.createElement('img');
    img.src = src;
    img.alt = fig.dataset.decorative ? '' : (fig.dataset.alt ?? '');
    img.draggable = false;
    fig.appendChild(img);
  } else {
    const missing = document.createElement('div');
    missing.className = 'post-figure-missing';
    missing.textContent = !asset
      ? 'This picture is no longer in the library.'
      : asset.kind !== 'image'
        ? `“${asset.name}” is not a picture.`
        : `${asset.name} (shown once the preview has started)`;
    fig.appendChild(missing);
  }
  const caption = fig.dataset.caption;
  if (caption) {
    const fc = document.createElement('figcaption');
    fc.textContent = caption;
    fig.appendChild(fc);
  }
}

/** A table as the writer shows it: its heading row in a head of its own, every cell a line to type in. */
function tableElement(rows: RichSpan[][][], head: boolean, state: ProjectState): HTMLElement {
  const table = document.createElement('table');
  const section = (tag: 'thead' | 'tbody', list: RichSpan[][][], cell: 'th' | 'td') => {
    if (!list.length) return;
    const el = table.appendChild(document.createElement(tag));
    for (const r of list) {
      const tr = el.appendChild(document.createElement('tr'));
      for (const c of r) appendSpans(tr.appendChild(document.createElement(cell)), c, state);
    }
  };
  if (head) section('thead', rows.slice(0, 1), 'th');
  section('tbody', head ? rows.slice(1) : rows, 'td');
  return table;
}

/** A block of code as the writer shows it: its text as written, every line and space of it, and its language kept on it. */
function preElement(text: string, lang?: string, doc: Document = document): HTMLElement {
  const pre = doc.createElement('pre');
  pre.textContent = text;
  if (lang) pre.dataset.lang = lang;
  // An empty block still holds a line to type in.
  if (!text) pre.appendChild(doc.createElement('br'));
  return pre;
}

function blockElement(b: RichBlock, state: ProjectState, devUrl: string | null): HTMLElement {
  if (isImageBlock(b)) return figureElement(b, state, devUrl);
  if (b.type === 'hr') return document.createElement('hr');
  if (isTableBlock(b)) return tableElement(b.rows, !!b.head, state);
  if (b.type === 'pre') return preElement(b.spans.map((s) => s.text).join(''), b.lang);
  if (isListBlock(b)) {
    const list = newList(document, b.type, b.start);
    for (const item of b.items) appendSpans(list.appendChild(document.createElement('li')), item, state);
    return list;
  }
  const el = document.createElement(b.type);
  // The ID links to a heading name (#6258) goes with it through every edit.
  const id = blockId(b);
  if (id) el.dataset.place = id;
  appendSpans(el, b.spans, state);
  return el;
}

/**
 * Lists drawn as the site draws them: a list one level deeper goes inside the last item of the list above it, and the
 * items after it at that level go on in the same list (see RichListBlock).
 */
class ListNest {
  private stack: HTMLElement[] = [];
  constructor(private doc: Document) {}
  /** Nothing drawn after this goes inside the lists drawn so far. */
  reset(): void {
    this.stack = [];
  }
  /**
   * A new item of a list of `kind` at `depth`, of a list of its own when it has the number one begins at (`start`); a
   * list that starts at the top is given to `top` to place.
   */
  item(kind: ArticleListKind, depth: number, top: (list: HTMLElement) => void, start?: number): HTMLElement {
    const d = Math.max(0, Math.min(depth, this.stack.length));
    this.stack = this.stack.slice(0, d + 1);
    let list = this.stack[d];
    if (!list || listKind(list) !== kind || start !== undefined) {
      list = newList(this.doc, kind, start);
      if (d === 0) top(list);
      else {
        const above = this.stack[d - 1];
        let host = above.lastElementChild as HTMLElement | null;
        if (!host) host = above.appendChild(this.doc.createElement('li'));
        host.appendChild(list);
      }
      this.stack[d] = list;
    }
    return list.appendChild(this.doc.createElement('li'));
  }
}

/** Show `body` in the writer's editable root, in place of whatever it held. An empty post starts with one paragraph. */
export function renderArticle(root: HTMLElement, body: RichText, state: ProjectState, devUrl: string | null): void {
  const els: HTMLElement[] = [];
  const lists = new ListNest(root.ownerDocument);
  for (const b of body) {
    if (isListBlock(b)) {
      b.items.forEach((item, i) =>
        appendSpans(
          lists.item(b.type, b.depth ?? 0, (l) => els.push(l), i ? undefined : b.start),
          item,
          state
        )
      );
      continue;
    }
    lists.reset();
    els.push(blockElement(b, state, devUrl));
  }
  const last = body[body.length - 1];
  if (!els.length || (last && !isListBlock(last) && !(isTextBlock(last) && last.type !== 'pre'))) {
    // Room to type after the last picture, rule, table or block of code, and in an empty post.
    const p = document.createElement('p');
    p.appendChild(document.createElement('br'));
    els.push(p);
  }
  root.replaceChildren(...els);
  settleListStarts(root);
}

export { settleListStarts };

/** The writer's DOM as the small copy blocksFromDom reads. */
export function articleDom(root: Node): RichDomNode[] {
  const out: RichDomNode[] = [];
  root.childNodes.forEach((n) => {
    const r = toDom(n);
    if (r !== null) out.push(r);
  });
  return out;
}

function toDom(n: Node): RichDomNode | null {
  if (n.nodeType === Node.TEXT_NODE) return (n as Text).data;
  if (n.nodeType !== Node.ELEMENT_NODE) return null;
  const el = n as HTMLElement;
  const tag = el.tagName.toLowerCase();
  if (tag === 'figure') {
    const d = el.dataset;
    return {
      tag,
      children: [],
      image: {
        assetId: d.assetId ?? '',
        alt: d.alt ?? '',
        ...(d.caption ? { caption: d.caption } : {}),
        ...(d.decorative ? { decorative: true } : {})
      }
    };
  }
  // Nothing the writer draws for itself is text (a picture's own controls).
  if (el.dataset.postChrome !== undefined) return null;
  const out: Exclude<RichDomNode, string> = { tag, children: articleDom(el) };
  if (el.dataset.place) out.id = el.dataset.place;
  // What the browser's own bold and italic commands can leave as styles.
  const weight = el.style?.fontWeight;
  if (weight) out.b = weight === 'bold' || weight === 'bolder' || Number(weight) >= 600;
  const style = el.style?.fontStyle;
  if (style) out.i = style === 'italic' || style === 'oblique';
  if (tag === 'a') {
    const href = el.getAttribute('href') ?? '';
    // The stored destination while the address shown is still the one it was shown with; a new address typed over it
    // is read as typed.
    out.href = el.dataset.link && el.dataset.href === href ? KEPT_LINK + el.dataset.link : href;
    if (el.getAttribute('target') === '_blank') out.newTab = true;
    const rel = relsFromAttribute(el.getAttribute('rel'));
    if (rel.length) out.rel = rel;
    if (el.hasAttribute(LINK_EVENT_ATTR)) out.event = anchorCount(el).event ?? '';
  }
  if (tag === 'ul' && el.classList.contains(CHECK_CLASS)) out.check = true;
  const start = tag === 'ol' ? listStart(el) : undefined;
  if (start !== undefined) out.start = start;
  if (tag === 'pre' && el.dataset.lang) out.lang = el.dataset.lang;
  return out;
}

/**
 * The text the writer shows, as the post stores it. Links that cannot be stored keep their words. A link made in the
 * writer since it was last read takes its destination now, so it keeps it however addresses change later.
 */
export function readArticle(root: HTMLElement, state: ProjectState): RichText {
  return readText(root, () => articleDom(root), state);
}

/**
 * The words the writer's text holds, counted as the site counts them for its reading time. Unlike readArticle, it
 * changes nothing: links made in the writer are left to take their destinations when the text is next read to save.
 */
export function articleWords(root: HTMLElement, state: ProjectState): TextLength {
  return textLength(blocksFromDom(articleDom(root), state.pages, articleLinks(state)).blocks);
}

/** The inline wrappers a deletion can leave around an empty line's break. */
const BLANK_INLINE = 'br, a, b, code, em, font, i, span, strong';

/**
 * Whether the writer's text is still to be started: nothing at all, or one plain line with nothing on it. A second line,
 * a heading, list or quote, a picture, a rule or a space typed all count as started.
 */
function isBlankArticle(root: HTMLElement): boolean {
  let only: Node | null = null;
  for (const n of root.childNodes) {
    if (n.nodeType === Node.TEXT_NODE && !(n as Text).data) continue;
    if (only) return false;
    only = n;
  }
  if (!only || only.nodeName === 'BR') return true;
  if (only.nodeName !== 'P' && only.nodeName !== 'DIV') return false;
  const line = only as HTMLElement;
  return (
    !line.textContent && line.querySelectorAll('br').length <= 1 && [...line.querySelectorAll('*')].every((e) => e.matches(BLANK_INLINE))
  );
}

/**
 * Marks `el` with `data-empty` while its text is blank, for the writer's prompt (PostsPanel.css): now, and with every
 * change, an IME's candidates and the whole text drawn again included. Returns a function that stops watching.
 */
export function watchBlankArticle(el: HTMLElement): () => void {
  const mark = () => el.toggleAttribute('data-empty', isBlankArticle(el));
  const observer = new MutationObserver(mark);
  observer.observe(el, { subtree: true, childList: true, characterData: true });
  mark();
  return () => {
    observer.disconnect();
    el.removeAttribute('data-empty');
  };
}

/**
 * Counts the words in `el` (with `count`) now, and again once its text has rested for `delay` ms (400) after a change: typing,
 * a paste, a picture or table added, or the whole text drawn again (an undo, the saved text). Never on every keystroke.
 * Words still being composed (an IME's candidates) are counted once the composition ends. Returns a function that
 * stops watching.
 */
export function watchWordCount<T>(el: HTMLElement, count: () => T, onCount: (words: T) => void, delay = 400): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let composing = false;
  // A text the count cannot read (one too large for it) leaves the last count shown rather than stopping the writer.
  const publish = () => {
    let words: T;
    try {
      words = count();
    } catch {
      return;
    }
    onCount(words);
  };
  const schedule = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      if (!composing) publish();
    }, delay);
  };
  const observer = new MutationObserver(schedule);
  const onStart = () => (composing = true);
  // A composition can end with nothing left to change (its last candidate already shown): it is counted now too.
  const onEnd = () => {
    composing = false;
    schedule();
  };
  observer.observe(el, { subtree: true, childList: true, characterData: true });
  el.addEventListener('compositionstart', onStart);
  el.addEventListener('compositionend', onEnd);
  publish();
  return () => {
    observer.disconnect();
    el.removeEventListener('compositionstart', onStart);
    el.removeEventListener('compositionend', onEnd);
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
}

/** One block of the writer's root (see readArticle), as the blocks the text stores for it. */
function readArticleNodes(block: Node, state: ProjectState): RichText {
  return readText(
    block,
    () => {
      const dom = toDom(block);
      return dom === null ? [] : [dom];
    },
    state
  );
}

/** The text `dom` reads from `within`, once each link made in the writer since it was last read keeps its destination. */
function readText(within: Node, dom: () => RichDomNode[], state: ProjectState): RichText {
  const links = articleLinks(state);
  const anchors = within instanceof Element ? [...(within.matches('a[href]') ? [within] : []), ...within.querySelectorAll('a[href]')] : [];
  for (const a of anchors as HTMLElement[]) {
    const href = a.getAttribute('href') ?? '';
    if (a.dataset.link && a.dataset.href === href) continue;
    const link = links.link(href, a.getAttribute('target') === '_blank', relsFromAttribute(a.getAttribute('rel')));
    if (link) keepLink(a, link, href);
  }
  return blocksFromDom(dom(), state.pages, links).blocks;
}

export { articleProblem } from '@shared/richtext';

/** Pasted elements dropped with everything inside them: nothing active, and no pictures (they come from the library). */
const PASTE_DROP = new Set([
  'head',
  'title',
  'meta',
  'link',
  'base',
  'style',
  'script',
  'template',
  'noscript',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'svg',
  'math',
  'canvas',
  'img',
  'picture',
  'video',
  'audio',
  'map',
  'area',
  'form',
  'input',
  'select',
  'textarea',
  'button',
  'option',
  'dialog'
]);
/** Pasted elements the writer has a block or a mark of its own for, by the name it reads them with. */
const PASTE_KEEP = new Set([
  'p',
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
  'br',
  'pre',
  'code',
  'kbd',
  'samp',
  'tt',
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
/** Pasted blocks the writer has no kind of its own for: their words stay, as paragraphs. */
const PASTE_AS_BLOCK = new Set([
  'div',
  'section',
  'article',
  'header',
  'footer',
  'main',
  'aside',
  'nav',
  'address',
  'figure',
  'figcaption',
  'dl',
  'dt',
  'dd',
  'details',
  'summary',
  'center',
  'hgroup',
  'fieldset',
  'legend'
]);
const HTML_NS = 'http://www.w3.org/1999/xhtml';

/** The name a pasted element that is kept or read as a block goes by (see pastedNodes). */
const pasteTag = (tag: string) => (PASTE_KEEP.has(tag) ? tag : PASTE_AS_BLOCK.has(tag) ? 'div' : tag === 'a' ? 'a' : 'span');
const isCodeLine = (n: Node) => n.nodeType === Node.ELEMENT_NODE && CODE_LINES.has(pasteTag((n as Element).localName));

/** The nodes either side of `n`, comments aside. */
const besides = (n: Node) =>
  (['previousSibling', 'nextSibling'] as const).map((side) => {
    let at = n[side];
    while (at && at.nodeType === Node.COMMENT_NODE) at = at[side];
    return at;
  });

/**
 * Whether `text`, in a block of code, only parts the markup of lines that are blocks of their own (Substack's and
 * GitHub's `<div class="code-line">`): one line feed with a block on each side of it, or a block on one side and
 * nothing on the other. The block ends its line already (see preText), so the line feed would add an empty one.
 */
function partsCodeLines(text: Text): boolean {
  if (!/^[ \t\f]*\r?\n[ \t\f]*$/.test(text.data)) return false;
  const sides = besides(text);
  return sides.some(Boolean) && sides.every((n) => !n || isCodeLine(n));
}

/**
 * Whether `el`, a line of a block of code showing nothing (a highlighter's empty spans at most), is an empty line: its
 * markup is parted from its neighbours' (see partsCodeLines).
 */
const isEmptyCodeLine = (el: Element) =>
  isCodeLine(el) &&
  besides(el).some((n) => n?.nodeType === Node.TEXT_NODE && partsCodeLines(n as Text)) &&
  !el.textContent &&
  [...el.querySelectorAll('*')].every((c) => !PASTE_DROP.has(c.localName) && pasteTag(c.localName) === 'span');

/** Pasted elements that are a picture, a video or something embedded: a figure's caption is about them. */
const PASTE_MEDIA = ['img', 'picture', 'video', 'audio', 'canvas', 'svg', 'iframe', 'object', 'embed'];

/** What a pasted figure holds besides its captions: words that come in, and a picture or the like that is left out. */
function figureHolds(figure: Element): { words: boolean; media: boolean } {
  const holds = { words: false, media: false };
  const walk = (n: Node) => {
    // Words keep the figure: nothing more needs reading.
    if (holds.words) return;
    if (n.nodeType === Node.TEXT_NODE) holds.words ||= /\S/.test((n as Text).data);
    if (n.nodeType !== Node.ELEMENT_NODE) return;
    const el = n as Element;
    if (el.localName === 'figcaption') return;
    if (PASTE_MEDIA.includes(el.localName)) holds.media = true;
    // A picture inside something else that is dropped (a button that enlarges it) is left out with it.
    else if (el.namespaceURI !== HTML_NS || PASTE_DROP.has(el.localName)) holds.media ||= !!el.querySelector(PASTE_MEDIA.join());
    else el.childNodes.forEach(walk);
  };
  figure.childNodes.forEach(walk);
  return holds;
}

/** What a paste into the Posts writer left out that the author would miss. */
export interface PasteLeftOut {
  /** Figures left out with their captions: each held only a picture or the like, which a paste never brings. */
  captions: number;
  /** Whether the copy held nothing else, so its plain text (those captions) is not to be pasted in its place. */
  nothingElse: boolean;
}

/**
 * A pasted node as the small copy blocksFromDom reads: only what the writer can hold, every element a new one. A figure
 * whose picture is all it held besides its caption is left out whole, and counted in `leftOut` when it had one: the
 * caption alone would read as a paragraph of the article.
 */
function pastedNodes(n: Node, pre: boolean, preview: string | null, leftOut?: PasteLeftOut): RichDomNode[] {
  if (n.nodeType === Node.TEXT_NODE) {
    const text = (n as Text).data;
    if (!pre) return [text];
    if (partsCodeLines(n as Text)) return [];
    // Preformatted text keeps its lines, as breaks.
    const out: RichDomNode[] = [];
    text.split(/\r?\n/).forEach((line, i) => {
      if (i) out.push({ tag: 'br', children: [] });
      if (line) out.push(line);
    });
    return out;
  }
  const el = n as Element;
  if (n.nodeType !== Node.ELEMENT_NODE || el.namespaceURI !== HTML_NS) return [];
  const tag = el.localName;
  if (PASTE_DROP.has(tag)) return [];
  if (leftOut && tag === 'figure') {
    const holds = figureHolds(el);
    if (holds.media && !holds.words) {
      if ([...el.querySelectorAll('figcaption')].some((c) => /\S/.test(c.textContent ?? ''))) leftOut.captions++;
      return [];
    }
  }
  if (pre && isEmptyCodeLine(el)) return [{ tag: 'br', children: [] }];
  const inPre = pre || tag === 'pre';
  const children = [...el.childNodes].flatMap((c) => pastedNodes(c, inPre, preview, leftOut));
  const out: Exclude<RichDomNode, string> = { tag: pasteTag(tag), children };
  // Bold and italic as marks the element's own style can take back: Google Docs wraps a whole copy in
  // <b style="font-weight:normal"> and marks its bold words with a style instead.
  const style = (el as HTMLElement).style;
  const weight = style?.fontWeight;
  if (weight) out.b = weight === 'bold' || weight === 'bolder' || Number(weight) >= 600;
  else if (tag === 'b' || tag === 'strong') out.b = true;
  const slant = style?.fontStyle;
  if (slant) out.i = slant === 'italic' || slant === 'oblique';
  else if (tag === 'i' || tag === 'em') out.i = true;
  if (tag === 'a') {
    const href = el.getAttribute('href');
    // Only an address: the writer's own stored destinations are never taken from a copy.
    if (href !== null && !href.trim().startsWith(KEPT_LINK)) out.href = previewPath(href, preview);
    if (el.getAttribute('target') === '_blank') out.newTab = true;
    // A link the preview shows opening a library file, which names its type: it stays one.
    if (el.getAttribute('type')?.includes('/') && !el.hasAttribute('download')) out.open = true;
    // A copied link to a file of the site's opens it unless it downloads it, as on the site (#6192).
    out.download = el.hasAttribute('download');
    const rel = relsFromAttribute(el.getAttribute('rel'));
    if (rel.length) out.rel = rel;
  }
  if (tag === 'ul' && el.classList.contains(CHECK_CLASS)) out.check = true;
  const start = tag === 'ol' ? listStart(el) : undefined;
  if (start !== undefined) out.start = start;
  // A block of code's language: the writer's own (copied from it), or the class a highlighter reads (`language-js`).
  if (tag === 'pre' || tag === 'code') {
    const lang =
      codeLang((el as HTMLElement).dataset?.lang) ??
      [...el.classList].map((c) => codeLang(/^lang(?:uage)?-(.+)$/.exec(c)?.[1])).find(Boolean);
    if (lang) out.lang = lang;
  }
  return [out];
}

/** A link copied from the site's preview, as the address of its page on the site; any other address as it is. */
function previewPath(href: string, preview: string | null): string {
  if (!preview || !/^https?:\/\//i.test(href.trim())) return href;
  try {
    const url = new URL(href.trim());
    return url.origin === new URL(preview).origin ? url.pathname + url.search + url.hash : href;
  } catch {
    return href;
  }
}

/**
 * A link the writer shows to a page of the site this was redesigned from has that page's ID for its address, which the
 * browser copies in full, under the editor's own: the ID again (#5933). Any other address is as it is.
 */
function formerAddress(href: string, state: ProjectState): string {
  const at = href.lastIndexOf('/') + 1;
  if (!at || !formerPage(state, href.slice(at).split('#')[0])) return href;
  return URL.canParse('.', document.baseURI) && new URL('.', document.baseURI).href === href.slice(0, at) ? href.slice(at) : href;
}

/**
 * How a pasted link is read: as the writer reads its own (a page by its address, a web address), and an address of
 * one of this site's posts or a collection's index as that post or index, as a copy from the preview holds them.
 */
function pastedLinks(state: ProjectState): ArticleRead {
  const links = articleLinks(state);
  let routes: Map<string, LinkValue> | null = null;
  const siteRoutes = () => {
    if (routes) return routes;
    routes = new Map();
    for (const c of Object.values(state.collections ?? {})) {
      for (const e of Object.values(c.entries)) {
        const route = entryRoute(c, e);
        if (route && !routes.has(route)) routes.set(route, { type: 'entry', target: e.id });
      }
    }
    for (const [id, route] of Object.entries(collectionIndexRoutes(state)))
      if (!routes.has(route)) routes.set(route, { type: 'collection', target: id });
    // A file of the library by the address the site downloads it from (#3876), as a copy from the preview holds it.
    for (const a of Object.values(state.assets.assets))
      if (isLinkedFileKind(a.kind) && a.file.startsWith('static/'))
        routes.set(`/${a.file.slice('static/'.length)}/`, { type: 'document', target: a.id });
    return routes;
  };
  return {
    link: (href, newTab, rel) => {
      const kept = links.link(formerAddress(href.trim(), state), newTab, rel);
      // An index or entry of the site's at a storefront address is the one its page shows.
      if (kept && kept.type !== 'storefront') return kept;
      const t = href.trim();
      if (!t.startsWith('/') || t.startsWith('//')) return kept;
      // A file of the library, with the query and fragment its address had (#6192).
      const end = t.search(/[?#]/);
      let filePath = end < 0 ? t : t.slice(0, end);
      try {
        filePath = decodeURI(filePath);
      } catch {
        // Kept as written.
      }
      const file = siteRoutes().get(filePath.endsWith('/') ? filePath : `${filePath}/`);
      if (file?.type === 'document') {
        const to = documentTarget(`${file.target}${end < 0 ? '' : t.slice(end)}`);
        return to ? { type: 'document', ...to, ...(newTab ? { newTab: true } : {}) } : null;
      }
      const hash = t.indexOf('#');
      const anchor = hash < 0 ? '' : t.slice(hash + 1);
      const whole = hash < 0 ? t : t.slice(0, hash);
      const at = whole.indexOf('?');
      let path = at < 0 ? whole : whole.slice(0, at);
      try {
        path = decodeURI(path);
      } catch {
        // Kept as written.
      }
      const found = siteRoutes().get(path.endsWith('/') ? path : `${path}/`);
      const query = at < 0 ? '' : linkQuery(whole.slice(at));
      // Only a link to a post keeps a query, or goes to a place in its text (#6187).
      // One too long to keep would stop the post from saving.
      if (!found || (anchor && (found.type !== 'entry' || !HEADING_ID_RE.test(anchor)))) return kept;
      if (query && (found.type !== 'entry' || query.length > MAX_LINK_QUERY)) return null;
      return { ...found, ...(anchor ? { anchor } : {}), ...(query ? { query } : {}), ...(newTab ? { newTab: true } : {}) };
    }
  };
}

/** The most elements a copy may hold to be pasted as blocks: plenty for a post's most blocks with their marks. */
const MAX_PASTED_ELEMENTS = 60_000;

/** Copied HTML as the small copy blocksFromDom reads, or null when there is none or it is too large to read. */
function pastedDom(html: string, preview: string | null, leftOut?: PasteLeftOut): RichDomNode[] | null {
  if (!html || html.length > 2_000_000) return null;
  // Parsed inert (nothing runs or loads), from inside a body: what comes before the copy's own body (comments, Word's
  // conditional blocks) lands there too.
  const body = new DOMParser().parseFromString(`<body>${html}`, 'text/html').body;
  // Far more elements than a post's blocks need is more than it can hold, and too many to read in one go.
  if (body.getElementsByTagName('*').length > MAX_PASTED_ELEMENTS) return null;
  return [...body.childNodes].flatMap((c) => pastedNodes(c, false, preview, leftOut));
}

/**
 * Copied HTML as the rich text of a page's text (the Inspector's rich text field, #2158), read as the canvas reads a
 * paste: paragraphs, subheadings, quotes, lists (a list inside a list joining it), bold, italic, line breaks and links
 * the text can store. Styles, classes, fonts and everything else keep only their words. A link copied from the site's
 * preview (at `preview`) goes to its page. `droppedLinks` counts the links whose destination can't be stored.
 */
export function pastedRichText(
  html: string,
  pages: RichPages,
  preview: string | null = null,
  indexes: RichIndexes = {},
  routes: RichRoutes = {}
): { blocks: RichText; droppedLinks: number } {
  const nodes = pastedDom(html, preview);
  if (!nodes) return { blocks: [], droppedLinks: 0 };
  const read = blocksFromDom(nodes.map(tableAsLines), pages, undefined, indexes, routes);
  // A collection's index the project doesn't have, linked by its ID: its words stay, without it.
  let droppedLinks = read.droppedLinks;
  const blocks = read.blocks.map((b) =>
    mapRuns(b, (run) =>
      run.map((sp) => {
        if (sp.link?.type !== 'collection' || Object.hasOwn(indexes, sp.link.target)) return sp;
        droppedLinks++;
        const { link: _link, ...words } = sp;
        return words;
      })
    )
  );
  return { blocks: cleanBlocks(blocks), droppedLinks };
}

/** Outside an article a table has no form of its own: each row is a line of its own, its cells' words apart. */
function tableAsLines(n: RichDomNode): RichDomNode {
  if (typeof n === 'string') return n;
  const tag = n.tag.toLowerCase();
  if (tag === 'td' || tag === 'th') return { tag: 'span', children: [...n.children.map(tableAsLines), ' '] };
  return { ...n, tag: tag === 'tr' ? 'div' : n.tag, children: n.children.map(tableAsLines) };
}

/**
 * Copied HTML as the blocks of an article's text: paragraphs, section headings (h2 to h4), quotes, lists, bold, italic,
 * line breaks and links to anywhere the writer can link to, read with the rules the writer reads its own text with.
 * Everything else keeps only its words: styles, classes, pictures, tables and the like. A link copied from the site's
 * preview (at `preview`) goes to its page or post. Empty when it holds no words, and when it is more than a post can
 * hold (its words are then pasted as plain text, as before).
 */
export function pastedArticle(
  html: string,
  state: ProjectState,
  preview: string | null = null,
  leftOut: PasteLeftOut = { captions: 0, nothingElse: false }
): RichText {
  const nodes = pastedDom(html, preview, leftOut);
  if (!nodes) return [];
  const blocks = blocksFromDom(nodes, state.pages, pastedLinks(state)).blocks.filter((b) => !isImageBlock(b));
  leftOut.nothingElse = !blocks.length && leftOut.captions > 0;
  const chars = blocks.reduce(
    (n, b) =>
      n +
      spanRuns(b)
        .flat()
        .reduce((m, sp) => m + sp.text.length, 0),
    0
  );
  // A table larger than a table holds is more than the post can keep too.
  return blocks.length > MAX_ENTRY_BLOCKS || chars > MAX_ENTRY_CHARS || blocks.some((b) => isTableBlock(b) && !tableFits(b.rows))
    ? []
    : blocks;
}

/**
 * What a copy holds as blocks: its HTML, or with none, its plain text when that is written in Markdown (a draft copied
 * from a Markdown editor), the formatting its marks stand for. Plain text that is not Markdown holds none.
 */
export function pastedClipboard(
  html: string,
  plain: string,
  state: ProjectState,
  preview: string | null = null,
  leftOut?: PasteLeftOut
): RichText {
  if (html) return pastedArticle(html, state, preview, leftOut);
  // A list of tasks is a check list, as the writer draws one (the words the copy holds are escaped, never a list).
  return pastedArticle(pastedMarkdownHtml(plain).replaceAll('<ul class="so-task-list">', `<ul class="${CHECK_CLASS}">`), state, preview);
}

/** What the writer says when a paste left pictures or embeds out with their captions. */
export const LEFT_OUT_CAPTIONS = 'Pictures and embeds weren’t pasted, so their captions were left out too. Add pictures from your library.';

/**
 * A paste into the writer of a copy's HTML and plain text, at the selection: as blocks (see pasteArticle), and else the
 * plain text as written. `command` makes the change one step of the writer's history, or refuses it. `say` tells the
 * author of captions left out, once the blocks are in, or when captioned pictures were all the copy held: nothing is
 * changed then, as their plain text is only those captions. A selection inside a block of code takes that text still.
 */
export function pasteClipboard(
  root: HTMLElement,
  html: string,
  plain: string,
  state: ProjectState,
  devUrl: string | null,
  command: (edit: () => void) => void,
  say: (message: string) => void,
  onLink: (words: string | RichSpan[]) => (() => void) | null = () => null
): void {
  const leftOut = { captions: 0, nothingElse: false };
  let pasted = pastedClipboard(html, plain, state, devUrl, leftOut);
  const tell = () => {
    if (leftOut.captions && root.isContentEditable) say(LEFT_OUT_CAPTIONS);
  };
  const sel = root.ownerDocument.getSelection();
  const inCode = !!sel?.rangeCount && !!caretPre(root)?.contains(sel.getRangeAt(0).commonAncestorContainer);
  if (leftOut.nothingElse && !inCode) return tell();
  if (!pasted.length && !plain) return;
  // A table pasted into a table: cell by cell into the cells it covers, or nothing changed and the author told why. A
  // copied table that reads as nothing is empty, or with words, more than a post can hold.
  const unread = pasted.length || !/<table[\s>]/i.test(html) ? null : /\S/.test(plain) ? 'more than a post can hold' : 'empty';
  const cells = tablePaste(root, pasted, plain, state, unread);
  if (cells === 'words' && isTableBlock(pasted[0])) pasted = [{ type: 'p', spans: pasted[0].rows[0][0] }];
  else if (typeof cells === 'string') return void (root.isContentEditable && say(cells));
  else if (cells) return command(() => (cells(), tell()));
  // Words pasted over a link's label stay on it, with their marks; words that bring a link of their own, or more than a
  // paragraph of them, go in as they are. Unmarked words are the clipboard's own, its spaces at either end kept.
  const line = pasted.length === 1 && pasted[0].type === 'p' ? pasted[0].spans : null;
  const unmarked =
    !!line &&
    !line.some((s) => s.link || s.strong || s.em || s.code) &&
    line
      .map((s) => s.text)
      .join('')
      .trim() === plain.trim();
  const into = !pasted.length || unmarked ? onLink(plain.replace(/[\r\n]+$/, '')) : line && !line.some((s) => s.link) ? onLink(line) : null;
  command(() => {
    if (into) return void (into(), tell());
    if (pasted.length && pasteArticle(root, pasted, state, devUrl, plain)) return tell();
    if (!plain) return;
    readyHeading(root);
    root.ownerDocument.execCommand('insertText', false, plain);
  });
}

/** `rows` rows of `cells` cells, as the author reads a table's shape. */
const tableShape = (rows: number, cells: number) => `${rows} ${rows === 1 ? 'row' : 'rows'} of ${cells} ${cells === 1 ? 'cell' : 'cells'}`;

/**
 * Plain text as a table's rows, as a spreadsheet writes it: a line to a row, a tab between cells, and the words as
 * written. Null for one line without a tab; 'uneven' when the rows are no block of cells (they differ in length, or a
 * quote opens a cell that a tab or line break then parts), 'empty' when no cell has words.
 */
function tabbedRows(plain: string): RichSpan[][][] | 'uneven' | 'empty' | 'long' | null {
  const text = plain.replace(/(\r\n|\r|\n)$/, '');
  if (!/[\t\r\n]/.test(text)) return null;
  // Its words alone count, and are counted before any rows are made of them.
  if (text.replace(/[\t\r\n]/g, '').length > MAX_ENTRY_CHARS) return 'long';
  const rows = text.split(/\r\n|\r|\n/).map((line) => line.split('\t'));
  const parted = (text: string) => text.startsWith('"') && text.split('"').length % 2 === 0;
  if (rows.some((r) => r.length !== rows[0].length || r.some(parted))) return 'uneven';
  if (!rows.some((r) => r.some((text) => /\S/.test(text)))) return 'empty';
  return rows.map((r) => r.map((text) => (text ? [{ text }] : [])));
}

/**
 * Plain text pasted as written over a table's cells (Paste and Match Style): see tablePaste. False when it is not for
 * the cells, and goes in as any words do.
 */
export function pasteCells(
  root: HTMLElement,
  plain: string,
  state: ProjectState,
  command: (edit: () => void) => void,
  say: (message: string) => void
): boolean {
  const cells = tablePaste(root, [], plain, state, null);
  if (typeof cells === 'function') command(cells);
  else if (cells && root.isContentEditable) say(cells);
  return cells !== null;
}

/**
 * How a copy holding a table goes in where the selection touches a table of the writer's (#5835). Null when it doesn't
 * (the paste goes on as any other). A function putting each pasted cell's words in place of the cell it covers, from the
 * cell the selection starts in, right and down: over cells of the same shape as the copy's table, or from a caret, when
 * the table has room for it. 'words' for a table of one cell put in one cell: its words go in as words. Otherwise, what
 * to tell the author, nothing changed: a table can't go inside a cell, only over whole cells (never words left out of
 * the selection), and only into cells it fits. `unread` says why a copied table read as nothing.
 *
 * A copy with no table, pasted over several cells of a table, fills them from its plain text in tabbed rows (#6010), and
 * only cells of its shape: otherwise they are kept and the author told. Inside one cell it is the text it is.
 */
function tablePaste(
  root: HTMLElement,
  pasted: RichText,
  plain: string,
  state: ProjectState,
  unread: string | null
): (() => void) | 'words' | string | null {
  const doc = root.ownerDocument;
  const sel = doc.getSelection();
  const tabbed = unread || pasted.some(isTableBlock) ? null : tabbedRows(plain);
  if (!sel?.rangeCount || (!unread && !tabbed && !pasted.some(isTableBlock))) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  const tableOf = (n: Node) => {
    while (n.parentNode && n.parentNode !== root) n = n.parentNode;
    return n.parentNode === root && n instanceof HTMLTableElement ? n : null;
  };
  const table = tableOf(range.startContainer);
  const endTable = tableOf(range.endContainer);
  if (!table && !endTable) return null;
  const cellOf = (n: Node) => (n instanceof Element ? n : n.parentElement)?.closest('td, th') ?? null;
  const inCell = cellOf(range.startContainer);
  const oneCell = !!inCell && inCell === cellOf(range.endContainer);
  if (tabbed && oneCell) return null;
  // Lines without a tab are a column of cells, or else any words of several lines.
  if (tabbed && !plain.includes('\t') && table !== endTable) return null;
  if (!table || table !== endTable) return 'To paste a table over a table’s cells, select only cells of that table.';
  if (unread) return `The copied table is ${unread}, so it wasn’t pasted.`;
  if (tabbed === 'long') return 'The copied text is more than a post can hold, so it wasn’t pasted.';
  if (tabbed === 'empty') return 'The copied cells are empty, so they weren’t pasted.';
  if (tabbed === 'uneven')
    return 'The copied text isn’t a full block of cells, so it wasn’t pasted over them. Click inside one cell to paste it as text.';
  // The cells take the plain words, so a link the copy holds would be lost.
  if (tabbed && pasted.some((b) => spanRuns(b).some((run) => run.some((sp) => sp.link))))
    return 'The copied text has links, so it wasn’t pasted over the cells. Click inside one cell to paste it.';
  const only: { rows: RichSpan[][][] } | null = tabbed
    ? { rows: tabbed }
    : pasted.length === 1 && isTableBlock(pasted[0])
      ? pasted[0]
      : null;
  if (!only) return 'This copy holds more than a table, so it can’t go in a table’s cells. Paste it outside the table.';
  const rows = [...table.querySelectorAll<HTMLTableRowElement>(':scope > * > tr')].map((tr) => [
    ...tr.querySelectorAll<HTMLTableCellElement>(':scope > :is(td, th)')
  ]);
  const contents = (cell: Node) => {
    const r = doc.createRange();
    r.selectNodeContents(cell);
    return r;
  };
  // Where a point of the selection is: the cell it is in, or for a point between cells, the cell after it (a start) or
  // before it (an end). A selection that ends where a cell's words start, or starts where they end, leaves that cell out.
  const cellAt = (node: Node, offset: number, end: boolean): [number, number] | null => {
    const cells = rows.flatMap((r, y) => r.map((c, x) => ({ c, y, x })));
    const at = end
      ? cells.findLast(({ c }) => contents(c).comparePoint(node, offset) >= 0)
      : cells.find(({ c }) => contents(c).comparePoint(node, offset) <= 0);
    if (!at) return null;
    if (!range.collapsed && at.c.textContent) {
      const part = contents(at.c);
      if (end) part.setEnd(node, offset);
      else part.setStart(node, offset);
      const step = cells[cells.indexOf(at) + (end ? -1 : 1)];
      if (!part.toString() && step) return [step.y, step.x];
    }
    return [at.y, at.x];
  };
  const from = cellAt(range.startContainer, range.startOffset, false);
  const to = range.collapsed ? from : cellAt(range.endContainer, range.endOffset, true);
  // A selection only between two cells (from the end of one's words to the start of the next's) holds none of them.
  if (!from || !to || to[0] < from[0] || (to[0] === from[0] && to[1] < from[1]))
    return 'To paste a table here, click a cell of the table or select some of its cells.';
  const height = only.rows.length;
  // Counted one at a time: a copy of very many lines is more than a call takes as arguments.
  const width = only.rows.reduce((n, r) => Math.max(n, r.length), 0);
  // A table of one cell, with the selection inside one cell: its words, in place of the words selected.
  if (height === 1 && width === 1 && oneCell) return 'words';
  const top = Math.min(from[0], to[0]);
  const left = Math.min(from[1], to[1]);
  const one = top === Math.max(from[0], to[0]) && left === Math.max(from[1], to[1]);
  // Words of a cell left out of the selection are never replaced: it runs from the start of its first cell's words to
  // the end of its last's (or begins and ends between cells).
  const before = contents(rows[from[0]][from[1]]);
  before.setEnd(range.startContainer, range.startOffset);
  const after = contents(rows[to[0]][to[1]]);
  after.setStart(range.endContainer, range.endOffset);
  if (!range.collapsed && (before.toString() || after.toString()))
    return 'To paste a table over cells, select them whole, from the start of the first to the end of the last, or click one cell to paste from there.';
  const copied = tableShape(height, width);
  // Selected cells take a copy of their own shape, and only as a block: cells of one row, or whole rows (a selection runs
  // from cell to cell in reading order, so one from the end of a row to the start of the next holds only those cells).
  // One cell takes a copy from there.
  const block = from[0] === to[0] || (from[1] === 0 && to[1] === rows[to[0]].length - 1);
  const matches = block && to[0] - from[0] + 1 === height && Math.abs(to[1] - from[1]) + 1 === width;
  // Text is read as cells only over several it matches: from one cell, it could replace cells the author never chose.
  if (tabbed && (one || !matches))
    return `The copied text has ${copied}. Select that many cells to fill them, or click inside one cell to paste it as text.`;
  if (!one && !matches) return `The copied table has ${copied}. Select that many cells, or click one cell to paste from there.`;
  const fits = top + height <= rows.length && rows.slice(top, top + height).every((r) => left + width <= r.length);
  if (!fits) return `The copied table has ${copied}, more than fit from this cell. Click a cell with enough room to its right and below.`;
  return () => {
    let last: HTMLElement | null = null;
    let length = 0;
    only.rows.forEach((r, y) =>
      r.forEach((spans, x) => {
        last = rows[top + y][left + x];
        last.replaceChildren();
        appendSpans(last, spans, state);
        length = spansLength(spans);
      })
    );
    if (last) caretAtChar(last, length);
  };
}

/**
 * A block of text, or one item of a list (with its depth, and the number its list begins at on the first), as a paste
 * splits and joins them; a picture, a block of code, a table and a rule are carried as they are.
 */
type TextLine = {
  kind: RichTextBlock['type'] | 'li';
  id?: string;
  list?: RichListBlock['type'];
  depth?: number;
  start?: number;
  spans: RichSpan[];
};
type PasteLine = TextLine | { kind: 'image'; block: RichImageBlock } | { kind: 'block'; block: RichBlock };

const linesOf = (blocks: RichText): PasteLine[] =>
  blocks.flatMap((b): PasteLine[] => {
    if (isImageBlock(b)) return [{ kind: 'image', block: b }];
    if (isListBlock(b))
      return b.items.map((spans, i) => ({
        kind: 'li',
        list: b.type,
        depth: b.depth ?? 0,
        ...(!i && b.start !== undefined ? { start: b.start } : {}),
        spans
      }));
    return isTextBlock(b) && b.type !== 'pre' ? [{ kind: b.type, id: blockId(b), spans: b.spans }] : [{ kind: 'block', block: b }];
  });
const spansWords = (spans: RichSpan[]) => /\S/.test(spans.map((s) => s.text).join(''));
/** Characters, a line break counting as one, as caretAtChar counts them in the drawn block. */
const spansLength = (spans: RichSpan[]) => spans.reduce((n, s) => n + s.text.length, 0);

/** `spans` split at `mark`, without it; null when it is not in them. */
function splitAt(spans: RichSpan[], mark: string): [RichSpan[], RichSpan[]] | null {
  for (let i = 0; i < spans.length; i++) {
    const at = spans[i].text.indexOf(mark);
    if (at < 0) continue;
    const s = spans[i];
    const before = { ...s, text: s.text.slice(0, at) };
    const after = { ...s, id: before.text ? undefined : s.id, text: s.text.slice(at + 1) };
    return [
      [...spans.slice(0, i), ...(before.text ? [before] : [])],
      [...(after.text ? [after] : []), ...spans.slice(i + 1)]
    ];
  }
  return null;
}

/** The blocks of the writer's root a paste can split: a picture never, and words outside any block are left to the browser. */
const SPLITS = new Set(['P', 'DIV', 'H2', 'H3', 'H4', 'BLOCKQUOTE', 'UL', 'OL']);

/** A caret `n` characters into `el`, a line break counting as one: just after a break it is on the line after it. */
function caretAtChar(el: HTMLElement, n: number): void {
  const doc = el.ownerDocument;
  const range = doc.createRange();
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (x) => (x.nodeType === Node.TEXT_NODE || x.nodeName === 'BR' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP)
  });
  let placed = false;
  for (let t = walker.nextNode(); t && !placed; t = walker.nextNode()) {
    if (t.nodeName === 'BR') {
      if (n === 0) (range.setStartBefore(t), (placed = true));
      else n--;
    } else if (n <= (t as Text).length) (range.setStart(t, n), (placed = true));
    else n -= (t as Text).length;
  }
  if (!placed) {
    // The end of the block, before the break that only holds its last line open.
    if (el.lastChild?.nodeName === 'BR') range.setStartBefore(el.lastChild);
    else range.setStart(el, el.childNodes.length);
  }
  range.collapse(true);
  const sel = doc.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

/**
 * Put pasted blocks (see pastedArticle) in the writer's text at the selection, in place of what is selected, as one
 * formatting command (PostWriter runs it as one undo step). One paragraph pasted is only its words, put among the words
 * at the caret. Otherwise the block the caret is in splits around the paste and keeps its kind: a paragraph's words that
 * start the paste join the words before the caret, and a paragraph's words that end it join the words after the caret.
 * Every other block pasted keeps its own kind, a list included, and ends the caret's block or list item there; that
 * block alone is drawn again, and the caret ends after the pasted words. False, with nothing changed, when the paste
 * cannot go where the caret is (it is not in the text, or in words outside any block). `plain` is the copy's plain
 * text, which says whether words pasted alone start or end with a space.
 */
export function pasteArticle(root: HTMLElement, pasted: RichText, state: ProjectState, devUrl: string | null, plain = ''): boolean {
  const doc = root.ownerDocument;
  const sel = doc.getSelection();
  if (!pasted.length || !sel?.rangeCount || !root.contains(sel.getRangeAt(0).commonAncestorContainer)) return false;
  // A block of code takes the copy's plain text alone, as written.
  if (caretPre(root)) return false;
  const only = pasted.length === 1 ? pasted[0] : null;
  if (only && !isImageBlock(only) && !isListBlock(only) && only.type === 'p') {
    // Words alone: the browser puts them in place of the selection, and nothing else in the text is drawn again.
    const words = doc.createElement('div');
    // A space the copy starts or ends with stays, as the plain text of it shows: it parts the words from those at the caret.
    const spans = only.spans.map((sp) => ({ ...sp }));
    // Non-breaking, so the browser keeps one at the end of a block too (the text reads it back as a space).
    if (/^[ \t]/.test(plain) && !spans[0].text.startsWith(' ')) spans.unshift({ text: '\u00a0' });
    if (/[ \t]$/.test(plain) && !spans[spans.length - 1].text.endsWith(' ')) spans.push({ text: '\u00a0' });
    appendSpans(words, spans, state);
    // The break that holds a block's last line open is the block's, not the words'.
    if (spans.at(-1)?.text.endsWith('\n')) words.lastChild?.remove();
    // What is selected goes first, so the blocks or list items it ran across join, as typing over it joins them.
    readyHeading(root);
    if (!sel.isCollapsed) doc.execCommand('delete');
    return doc.execCommand('insertHTML', false, words.innerHTML);
  }
  // Nothing is deleted for a paste that cannot go there: both ends of the selection are in blocks it can split (or pictures).
  const r = sel.getRangeAt(0);
  const topOf = (n: Node) => {
    while (n !== root && n.parentNode && n.parentNode !== root) n = n.parentNode;
    return n;
  };
  const splits = (n: Node) => n === root || (n instanceof HTMLElement && (SPLITS.has(n.tagName) || n.tagName === 'FIGURE'));
  if (!splits(topOf(r.startContainer)) || !splits(topOf(r.endContainer))) return false;
  // What is selected goes first, as typing over it would take it: the blocks it ran across join, as the browser joins them.
  readyHeading(root);
  if (!sel.isCollapsed) doc.execCommand('delete');
  // Everything deleted, a table or a rule among it, leaves no paragraph to paste into (#6519).
  wrapLooseLines(root);
  if (!sel.rangeCount || !root.contains(sel.anchorNode)) return false;
  // Where the paste goes, marked with a character the text does not hold, so it is found again once the block is read.
  const words = root.textContent ?? '';
  let code = 0xe000;
  while (code < 0xf8ff && words.includes(String.fromCharCode(code))) code++;
  const markText = String.fromCharCode(code);
  const mark = doc.createTextNode(markText);
  sel.getRangeAt(0).insertNode(mark);
  let host: Node = mark;
  while (host.parentNode && host.parentNode !== root) host = host.parentNode;
  const lines =
    host instanceof HTMLElement && host.parentNode === root && SPLITS.has(host.tagName) ? linesOf(readArticleNodes(host, state)) : [];
  // Read alone, a list says nothing of beginning again at 1, as it may right after another.
  const begins = host instanceof HTMLElement && host.tagName === 'OL' ? listStart(host) : undefined;
  if (begins !== undefined && lines[0]?.kind === 'li') lines[0].start = begins;
  const at = lines.findIndex((l) => 'spans' in l && splitAt(l.spans, markText));
  if (at < 0) {
    const parent = mark.parentNode;
    mark.remove();
    parent?.normalize();
    return false;
  }
  const line = lines[at] as TextLine;
  const [before, after] = splitAt(line.spans, markText)!;
  const head = { ...line, spans: before };
  const tail = { ...line, id: spansWords(before) ? undefined : line.id, spans: after };
  // Pasted into a list inside a list item, a pasted list goes in at that depth and deeper.
  const base = line.kind === 'li' ? (line.depth ?? 0) : 0;
  // Only the items it starts with: after another block, the lists it holds start at the top.
  let leading = true;
  const middle = linesOf(pasted).map((l) => {
    if (l.kind !== 'li') leading = false;
    // No deeper than the text keeps lists.
    return l.kind === 'li' && leading && base ? { ...l, depth: Math.min((l.depth ?? 0) + base, MAX_LIST_DEPTH) } : l;
  });
  let caret: { line: PasteLine; offset: number };
  if (middle[0].kind === 'p' && spansWords(before)) head.spans = [...head.spans, ...(middle.shift() as { spans: RichSpan[] }).spans];
  const last = middle[middle.length - 1];
  if (last.kind === 'p' && spansWords(after)) {
    middle.pop();
    tail.spans = [...last.spans, ...tail.spans];
    caret = { line: tail, offset: spansLength(last.spans) };
  } else caret = { line: last, offset: 'spans' in last ? spansLength(last.spans) : 0 };
  // The list the paste goes in keeps the number it begins at: its items, and a list pasted among them, count on from it.
  if (line.kind === 'li') {
    const first = middle[0];
    const joins = first?.kind === 'li' && first.list === line.list && first.depth === line.depth;
    const kept = spansWords(head.spans);
    if (joins) first.start = kept ? undefined : line.start;
    if (kept || joins) tail.start = undefined;
  }
  const out: PasteLine[] = [
    ...lines.slice(0, at),
    ...(spansWords(head.spans) ? [head] : []),
    ...middle,
    ...(spansWords(tail.spans) ? [tail] : []),
    ...lines.slice(at + 1)
  ];

  // Drawn as the writer draws its text, items of the same kind side by side in one list, a deeper one inside its item.
  const drawn = doc.createDocumentFragment();
  const lists = new ListNest(doc);
  let caretEl: HTMLElement | null = null;
  for (const l of out) {
    let el: HTMLElement;
    if (l.kind === 'image') {
      lists.reset();
      el = drawn.appendChild(figureElement(l.block, state, devUrl));
    } else if (l.kind === 'block') {
      lists.reset();
      el = drawn.appendChild(blockElement(l.block, state, devUrl));
    } else if (l.kind === 'li') {
      el = lists.item(l.list!, l.depth ?? 0, (list) => drawn.appendChild(list), l.start);
      appendSpans(el, l.spans, state);
    } else {
      lists.reset();
      el = drawn.appendChild(doc.createElement(l.kind));
      if (l.id) el.dataset.place = l.id;
      appendSpans(el, l.spans, state);
    }
    if (l === caret.line) caretEl = el;
  }
  const firstEl = drawn.firstChild;
  const lastEl = drawn.lastChild;
  host.parentNode!.replaceChild(drawn, host);
  // A list drawn right beside a list of the same kind is one list with it, as the text stores them.
  const join = (a: Node | null | undefined, b: Node | null | undefined) => {
    if (!(a instanceof Element) || !(b instanceof Element) || !listKind(a) || listKind(a) !== listKind(b)) return;
    if (b.hasAttribute('start')) return;
    a.append(...b.childNodes);
    b.remove();
  };
  join(lastEl, lastEl?.nextSibling);
  join(firstEl?.previousSibling, firstEl);
  // After a pasted block of code, table or rule, the caret goes on in the block after it (a new paragraph at the end).
  if (caret.line.kind === 'block' && caretEl?.isConnected) {
    if (!caretEl.nextElementSibling) caretEl.after(emptyParagraph(doc));
    caretTo(caretEl.nextElementSibling!, 0);
  } else if (caretEl?.isConnected) caretAtChar(caretEl, caret.offset);
  return true;
}

/** Where the caret is, as the number of the block it is in and how far into that block's text: kept across a redraw. */
export interface ArticleCaret {
  block: number;
  offset: number;
}

/** The writer's caret, if it is inside `root`. */
export function caretIn(root: HTMLElement): ArticleCaret | null {
  const sel = root.ownerDocument.getSelection();
  if (!sel || !sel.rangeCount) return null;
  const node = sel.anchorNode;
  if (!node || !root.contains(node)) return null;
  let top: Node = node;
  while (top.parentNode && top.parentNode !== root) top = top.parentNode;
  const block = Array.prototype.indexOf.call(root.childNodes, top) as number;
  if (block < 0) return null;
  const range = root.ownerDocument.createRange();
  range.selectNodeContents(top);
  range.setEnd(node, sel.anchorOffset);
  return { block, offset: range.toString().length };
}

/** How far into `el`'s text the caret is, or null when it is not inside `el`. */
export function caretOffset(el: Node): number | null {
  const sel = el.ownerDocument?.getSelection();
  const node = sel?.rangeCount ? sel.anchorNode : null;
  if (!sel || !node || !el.contains(node)) return null;
  const range = el.ownerDocument!.createRange();
  range.selectNodeContents(el);
  range.setEnd(node, sel.anchorOffset);
  return range.toString().length;
}

/** Put the caret `offset` characters into `el`'s text, or at its end when it has fewer. */
export function caretTo(el: Node, offset: number): void {
  const doc = el.ownerDocument;
  const sel = doc?.getSelection();
  if (!doc || !sel) return;
  const range = doc.createRange();
  let left = offset;
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let last: Text | null = null;
  for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
    last = t;
    if (left <= t.data.length) {
      range.setStart(t, left);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
      return;
    }
    left -= t.data.length;
  }
  if (last) range.setStart(last, last.data.length);
  // An empty block holds only the <br> that gives it a line: the caret goes before it.
  else range.setStart(el, el.nodeName === 'FIGURE' ? 0 : el.lastChild?.nodeName === 'BR' ? el.childNodes.length - 1 : el.childNodes.length);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}

/** Put the caret back where `at` says, as near as the text now allows. */
export function placeCaret(root: HTMLElement, at: ArticleCaret | null): void {
  const blocks = root.childNodes;
  if (!blocks.length) return;
  const top = blocks[Math.min(Math.max(at?.block ?? blocks.length - 1, 0), blocks.length - 1)];
  caretTo(top, at ? at.offset : Infinity);
}

/**
 * Select the words from `start` to `end` of a paragraph or list item, counted as its text is (a line break is one
 * character), as Find and Replace counts a match in it.
 */
export function selectWords(el: HTMLElement, start: number, end: number): void {
  const doc = el.ownerDocument;
  const sel = doc.getSelection();
  if (!sel) return;
  const range = doc.createRange();
  range.setStart(el, 0);
  range.collapse(true);
  let pos = 0;
  let started = false;
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType !== Node.TEXT_NODE) {
      if (n.nodeName === 'BR') pos += 1;
      continue;
    }
    const t = n as Text;
    // A start at a line break (the block opens with one) goes to the text after it.
    if (!started && start <= pos + t.data.length) {
      range.setStart(t, Math.max(start - pos, 0));
      started = true;
    }
    if (started && end <= pos + t.data.length) {
      range.setEnd(t, Math.max(end - pos, 0));
      break;
    }
    pos += t.data.length;
  }
  sel.removeAllRanges();
  sel.addRange(range);
}

/** The words of a paragraph or list item as Find counts them: its text, a line break as one character. */
function wordsOf(el: Element): string {
  let out = '';
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = walker.nextNode(); n; n = walker.nextNode())
    out += n.nodeType === Node.TEXT_NODE ? (n as Text).data : n.nodeName === 'BR' ? '\n' : '';
  return out;
}

/**
 * Select words of the writer's text that Find and Replace found: where it found them when they are still there, else
 * the first paragraph or list item that holds them (the text moved since it was saved: typed here, or a blank line
 * the save left out). The paragraph or item selected in, or null when the words are no longer in the text.
 */
export function revealWords(
  root: HTMLElement,
  at: { block: number; item?: number; start: number; end: number; words: string }
): HTMLElement | null {
  const runs = textRuns(root);
  const hinted = runs.find((r) => r.block === at.block && r.item === at.item)?.el;
  if (hinted && wordsOf(hinted).slice(at.start, at.end) === at.words) {
    selectWords(hinted, at.start, at.end);
    return hinted;
  }
  if (!at.words) return null;
  for (const { el } of runs) {
    const i = wordsOf(el).indexOf(at.words);
    if (i < 0) continue;
    selectWords(el, i, i + at.words.length);
    return el;
  }
  return null;
}

/**
 * The runs of text the writer shows, each with the block and item the stored text gives it (as Find counts them): a
 * list item by its list block (a list inside an item is a block of its own, and the items after it another), a table
 * cell by its place in reading order. What the text does not keep (an empty paragraph, an empty item) counts nothing.
 * A picture's caption is not text Find reads.
 */
function textRuns(root: HTMLElement): Array<{ block: number; item?: number; el: HTMLElement }> {
  const out: Array<{ block: number; item?: number; el: HTMLElement }> = [];
  let block = -1;
  const has = (el: Element) => !!wordsOf(el).trim();
  const ownWords = (li: Element) =>
    [...li.childNodes].some((c) => !(c instanceof Element && listKind(c)) && !!(c.textContent ?? '').trim());
  // A list the text keeps: one with an item that has words, or holds such a list.
  const keeps = (l: Element): boolean =>
    [...l.children].some((li) => li.tagName === 'LI' && (ownWords(li) || [...li.children].some((c) => !!listKind(c) && keeps(c))));
  const list = (el: Element) => {
    // A list block counts only once it keeps an item (a list of empty items is not kept).
    let opened = false;
    let item = 0;
    for (const li of el.children) {
      if (li.tagName !== 'LI') continue;
      const inner = [...li.children].filter((c) => listKind(c) && keeps(c));
      if (!ownWords(li) && !inner.length) continue;
      if (!opened) {
        block++;
        item = 0;
        opened = true;
      }
      out.push({ block, item: item++, el: li as HTMLElement });
      for (const c of inner) list(c);
      // The items after a list inside this one go on in a block of their own.
      if (inner.length) opened = false;
    }
  };
  for (const b of root.children) {
    if (listKind(b)) list(b);
    else if (b.tagName === 'TABLE') {
      if (!has(b)) continue;
      block++;
      [...b.querySelectorAll<HTMLElement>(':scope > * > tr > :is(td, th)')].forEach((el, item) => out.push({ block, item, el }));
    } else if (b.tagName === 'FIGURE' || b.tagName === 'HR') block++;
    else if (b instanceof HTMLElement && has(b)) out.push({ block: ++block, el: b });
  }
  return out;
}

/**
 * Bring the selection in `el` into view, centred in the box that scrolls it: in a paragraph taller than the view, the
 * words themselves, not the paragraph's middle.
 */
export function scrollToSelection(el: HTMLElement): void {
  el.scrollIntoView({ block: 'center' });
  const sel = el.ownerDocument.getSelection();
  if (!sel?.rangeCount) return;
  const r = sel.getRangeAt(0).getBoundingClientRect();
  let box = el.parentElement;
  while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
  if (!box || (!r.width && !r.height && !r.top)) return;
  const b = box.getBoundingClientRect();
  if (r.top < b.top || r.bottom > b.bottom) box.scrollTop += r.top - b.top - (b.height - r.height) / 2;
}

/** The block of the writer's root the caret is in (a direct child of `root`), or null. */
export function blockAtCaret(root: HTMLElement): HTMLElement | null {
  const sel = root.ownerDocument.getSelection();
  const node = sel?.rangeCount ? sel.anchorNode : null;
  if (!node || !root.contains(node) || node === root) return null;
  let top: Node = node;
  while (top.parentNode && top.parentNode !== root) top = top.parentNode;
  return top instanceof HTMLElement ? top : null;
}

/**
 * On the writer's root while Italic runs or is read for chosen words: its quotes drawn upright for that moment
 * (PostsPanel.css), so the browser, which goes by how the words look, reads and changes only the italic they carry.
 */
const UPRIGHT_QUOTES = 'post-body--upright';

/** `run`, with the writer's quotes drawn upright (see UPRIGHT_QUOTES) when the selection takes in any of them. */
function uprightQuotes<T>(root: HTMLElement, run: () => T): T {
  const sel = root.ownerDocument.getSelection();
  const range = sel?.rangeCount ? sel.getRangeAt(0) : null;
  const quoted =
    !!range &&
    (range.collapsed
      ? blockAtCaret(root)?.tagName === 'BLOCKQUOTE'
      : [...root.children].some((b) => b.tagName === 'BLOCKQUOTE' && range.intersectsNode(b)));
  if (!quoted) return run();
  root.classList.add(UPRIGHT_QUOTES);
  try {
    return run();
  } finally {
    root.classList.remove(UPRIGHT_QUOTES);
  }
}

/**
 * The browser's Italic on the selection, going by the marks the words carry: in a quote, which the writer draws in
 * italics, plain words are made italic rather than drawn upright with a style the post does not keep.
 */
export function toggleItalic(root: HTMLElement): boolean {
  if (togglePendingMark(root, 'EM')) return true;
  return uprightQuotes(root, () => root.ownerDocument.execCommand('italic'));
}

/** The browser's Bold on the selection (see toggleItalic). */
export function toggleBold(root: HTMLElement): boolean {
  return togglePendingMark(root, 'STRONG') || root.ownerDocument.execCommand('bold');
}

/**
 * Bold and Italic as the toolbar shows them: by the marks the words carry, not only by how they are drawn. The browser
 * reads both from how the text looks, and the writer draws headings bold and quotes in italics (Chromium calls anything
 * set at 600 or heavier bold), so in a heading only a bold mark lights Bold, and in a quote only an italic mark lights
 * Italic. Words chosen in a quote are read as Italic would act on them, with the quotes drawn upright.
 */
export function marksAtCaret(root: HTMLElement): { bold: boolean; italic: boolean } {
  const doc = root.ownerDocument;
  const left = livePending(root);
  if (left && leftMark(left)) return { bold: left.also === 'STRONG', italic: left.also === 'EM' };
  const sel = doc.getSelection();
  const tag = blockAtCaret(root)?.tagName ?? '';
  const at = sel?.anchorNode ?? null;
  const marked = (marks: string) => {
    const mark = (at instanceof Element ? at : at?.parentElement)?.closest(marks);
    return !!mark && root.contains(mark);
  };
  const italic =
    doc.queryCommandState('italic') &&
    (sel?.isCollapsed ? tag !== 'BLOCKQUOTE' || marked('em, i') : uprightQuotes(root, () => doc.queryCommandState('italic')));
  return { bold: doc.queryCommandState('bold') && (!/^H[1-6]$/.test(tag) || marked('strong, b')), italic };
}

/**
 * The block of the writer's root a drop at height `y` on screen lands in (a direct child of `root`), without moving
 * the caret: the one beside the point, or in a gap or the margin below, the one above it. Null above the first block,
 * or in empty text.
 */
export function blockAtPoint(root: HTMLElement, y: number): HTMLElement | null {
  let at: HTMLElement | null = null;
  for (const b of root.children) {
    if (!(b instanceof HTMLElement)) continue;
    if (b.getBoundingClientRect().top > y) break;
    at = b;
  }
  return at;
}

/**
 * Put a picture in the text where the caret is: after the block it is in (`before` it, for a picture dropped above the
 * first), or in place of an empty paragraph, with a paragraph after it to go on typing in when it ends the text.
 * Returns the figure.
 */
export function insertFigure(root: HTMLElement, at: HTMLElement | null, fig: HTMLElement, before = false): HTMLElement {
  const empty = at && at.tagName === 'P' && !at.textContent?.trim() && !at.querySelector('img');
  if (at && empty) at.replaceWith(fig);
  else if (at && before) at.before(fig);
  else if (at) at.after(fig);
  else root.appendChild(fig);
  if (!fig.nextSibling) {
    const p = root.ownerDocument.createElement('p');
    p.appendChild(root.ownerDocument.createElement('br'));
    fig.after(p);
  }
  return fig;
}

export type ArticleBlockTag = 'p' | 'h2' | 'h3' | 'h4' | 'blockquote' | 'pre';
export type ArticleListKind = 'ul' | 'ol' | 'check';

const listKind = (el: Element): ArticleListKind | null =>
  el.tagName === 'OL' ? 'ol' : el.tagName === 'UL' ? (el.classList.contains(CHECK_CLASS) ? 'check' : 'ul') : null;

function newList(doc: Document, kind: ArticleListKind, start?: number): HTMLElement {
  const list = doc.createElement(kind === 'ol' ? 'ol' : 'ul');
  if (kind === 'ol' && start !== undefined) list.setAttribute('start', String(start));
  if (kind === 'check') list.className = CHECK_CLASS;
  return list;
}

/** The list item the caret is in (the innermost, in a list inside an item), with the list it is an item of. */
function caretItem(root: HTMLElement): { list: HTMLElement; li: HTMLElement } | null {
  const block = blockAtCaret(root);
  if (!block || !listKind(block)) return null;
  const node = root.ownerDocument.getSelection()?.anchorNode;
  const li = (node instanceof Element ? node : node?.parentElement)?.closest('li');
  const list = li?.parentElement;
  return li && list && block.contains(li) && listKind(list) ? { list, li } : null;
}

/** The text of an element as a block of code keeps it: a `<br>` and each line of its own a new line. */
function lineText(el: Element): string {
  let out = '';
  const walk = (n: Node) => {
    if (n.nodeType === Node.TEXT_NODE) return void (out += (n as Text).data);
    if (n.nodeName === 'BR') return void (out += '\n');
    const line = n.nodeName === 'DIV' || n.nodeName === 'P';
    if (line && out && !out.endsWith('\n')) out += '\n';
    n.childNodes.forEach(walk);
  };
  el.childNodes.forEach(walk);
  return out.replace(/\n$/, '');
}

/** A block's words as `el` holds them: a block of code's lines as line breaks, or the other way round. */
function moveText(from: Element, to: HTMLElement): HTMLElement {
  if (to.tagName === 'PRE') {
    to.textContent = lineText(from);
    if (!to.textContent) to.appendChild(to.ownerDocument.createElement('br'));
    return to;
  }
  if (from.tagName !== 'PRE') return moveInto(from, to);
  appendText(to, lineText(from));
  if (!to.childNodes.length) to.appendChild(to.ownerDocument.createElement('br'));
  return to;
}

/** Whether the caret is in a list inside a list item. */
const nested = (list: HTMLElement) => list.parentElement?.tagName === 'LI';

/**
 * Make the item the caret is in an item of a list inside the item before it (Tab), joining a list of the same kind
 * that item already ends with. False when it is the first item of its list, which has no item before it to go in.
 */
export function indentItem(root: HTMLElement): boolean {
  const item = caretItem(root);
  const prev = item?.li.previousElementSibling as HTMLElement | null;
  if (!item || !prev || prev.tagName !== 'LI' || !indentRoom(item)) return false;
  const kind = listKind(item.list)!;
  keepingCaret(item.li, () => {
    const end = prev.lastElementChild as HTMLElement | null;
    const into = end && listKind(end) === kind ? end : prev.appendChild(newList(root.ownerDocument, kind));
    into.appendChild(item.li);
    return item.li;
  });
  return true;
}

/** Whether the item at the caret can go one level deeper (Tab): an item above it, and room under the depth limit. */
export function canIndentItem(root: HTMLElement): boolean {
  const item = caretItem(root);
  return !!item && item.li.previousElementSibling?.tagName === 'LI' && indentRoom(item);
}

/** Whether the item at the caret is in a list inside an item, so Shift+Tab can bring it out. */
export function canOutdentItem(root: HTMLElement): boolean {
  const item = caretItem(root);
  return !!item && nested(item.list);
}

function indentRoom(item: NonNullable<ReturnType<typeof caretItem>>): boolean {
  // As deep as an article's lists go.
  let depth = 0;
  for (let l: HTMLElement | null = item.list; l && nested(l); l = l.parentElement!.parentElement) depth++;
  // With the lists it holds, which go one level deeper with it.
  let below = 0;
  for (const l of item.li.querySelectorAll('ul, ol')) {
    let d = 1;
    for (let p = l.parentElement; p && p !== item.li; p = p.parentElement) if (p.tagName === 'UL' || p.tagName === 'OL') d++;
    below = Math.max(below, d);
  }
  return depth + below < MAX_LIST_DEPTH;
}

/**
 * Take the item the caret is in out of the list inside an item, to follow that item in the list above it (Shift+Tab).
 * The items after it go with it, as a list inside it. False when its list is not inside an item.
 */
export function outdentItem(root: HTMLElement): boolean {
  const item = caretItem(root);
  if (!item || !nested(item.list)) return false;
  const parent = item.list.parentElement!;
  keepingCaret(item.li, () => {
    const after = [...item.list.children].slice([...item.list.children].indexOf(item.li) + 1);
    // The lists its item holds after this one come along too, so the text reads in the same order.
    const later = [...parent.children].slice([...parent.children].indexOf(item.list) + 1).filter((c) => listKind(c));
    if (after.length) {
      // They count from 1 in there, beside a numbered list the item holds already too.
      const rest = newList(root.ownerDocument, listKind(item.list)!, item.li.querySelector(':scope > ol') ? 1 : undefined);
      rest.append(...after);
      item.li.appendChild(rest);
    }
    item.li.append(...later);
    parent.after(item.li);
    if (!item.list.children.length) item.list.remove();
    return item.li;
  });
  return true;
}

/**
 * Run `move`, which moves the caret's block content into another element, and put the caret back on the same text node
 * and offset, which moving keeps (a caret beside a line break stays on its side of it). When the caret was on the moved
 * element itself, it goes `offset` characters into `to`.
 */
function keepingCaret(from: Element, move: () => HTMLElement): HTMLElement {
  const sel = from.ownerDocument.getSelection();
  const node = sel?.rangeCount ? sel.anchorNode : null;
  const at = sel?.anchorOffset ?? 0;
  // Counted with a line break as one character, as a block of code holds it: the same place on either side of a change
  // between the two (see moveText).
  const offset = lineOffset(from);
  // Code started or left at the caret goes along with it: the block changing under it (a heading now) is no move.
  const carried = pendingCode && pendingCode.node === node && pendingCode.offset === at ? pendingCode : null;
  const to = move();
  if (sel && node && node !== from && node.isConnected && to.contains(node))
    sel.collapse(node, Math.min(at, node.nodeType === Node.TEXT_NODE ? (node as Text).length : node.childNodes.length));
  else caretAtChar(to, offset);
  if (carried && pendingCode === carried && sel?.anchorNode) {
    carried.node = sel.anchorNode;
    carried.offset = sel.anchorOffset;
  }
  return to;
}

/** How far into `el` the caret is, a `<br>` counting as one character as caretAtChar counts it; 0 when it is not inside. */
function lineOffset(el: Element): number {
  const sel = el.ownerDocument.getSelection();
  const node = sel?.rangeCount ? sel.anchorNode : null;
  if (!sel || !node || !el.contains(node)) return 0;
  const range = el.ownerDocument.createRange();
  range.selectNodeContents(el);
  range.setEnd(node, sel.anchorOffset);
  const part = range.cloneContents();
  return (part.textContent ?? '').length + part.querySelectorAll('br').length;
}

/** Give a block's content to a new element, keeping a line to type in when it is empty. */
function moveInto(from: Element, to: HTMLElement): HTMLElement {
  to.append(...from.childNodes);
  if (!to.childNodes.length) to.appendChild(to.ownerDocument.createElement('br'));
  return to;
}

/** Take one item out of its list as `el`, in its place: the items after it go on in a list of their own. */
function liftItem(list: HTMLElement, li: HTMLElement, el: HTMLElement): void {
  const after = [...list.children].slice([...list.children].indexOf(li) + 1);
  if (after.length) {
    const rest = newList(list.ownerDocument, listKind(list)!);
    rest.append(...after);
    list.after(rest);
  }
  list.after(el);
  li.remove();
  if (!list.children.length) list.remove();
}

/**
 * Make the block the caret is in a paragraph, heading or quote (a list item leaves its list), keeping the caret where it
 * was in the text. The browser's own command can leave a list inside a paragraph, which no page shows. False when the
 * caret is in no block that can change (a picture).
 */
export function setBlock(root: HTMLElement, tag: ArticleBlockTag): boolean {
  const doc = root.ownerDocument;
  // An item of a list inside an item comes out to the top first: only a list's own items become blocks.
  while (caretItem(root) && nested(caretItem(root)!.list)) outdentItem(root);
  const item = caretItem(root);
  if (item) {
    // The lists inside it go on after it, at the top.
    const inner = [...item.li.children].filter((c) => listKind(c)) as HTMLElement[];
    keepingCaret(item.li, () => {
      inner.forEach((l) => l.remove());
      const el = moveText(item.li, doc.createElement(tag));
      liftItem(item.list, item.li, el);
      el.after(...inner);
      return el;
    });
    return true;
  }
  const block = blockAtCaret(root);
  if (!block || !SETS.has(block.tagName)) return false;
  if (block.tagName.toLowerCase() === tag) return true;
  keepingCaret(block, () => {
    const el = moveText(block, doc.createElement(tag));
    // A heading at another level is the same place for links to go to.
    if (block.dataset.place && /^h[234]$/.test(tag)) el.dataset.place = block.dataset.place;
    block.replaceWith(el);
    return el;
  });
  return true;
}

/** What may stand directly under the writer's root; any other node there is part of a line not yet in a paragraph. */
const ROOT_BLOCKS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'UL', 'OL', 'TABLE', 'FIGURE', 'HR']);

/**
 * Put each line standing loose under the root in a paragraph of its own, keeping the selection where it was. Typing over
 * everything, when a table or a rule comes first, leaves the browser's words directly under the root (and deleting
 * everything leaves a bare line break, or nothing): no block for a style, a list or a Markdown marker to change (#6519).
 * Never while words are being composed, which moving them would end.
 */
export function wrapLooseLines(root: HTMLElement): void {
  const loose = (n: Node) => !(n instanceof Element && ROOT_BLOCKS.has(n.tagName)) && n.nodeType !== Node.COMMENT_NODE;
  const nodes = [...root.childNodes];
  if (nodes.length && !nodes.some((n) => loose(n) && (n instanceof Element || !!n.textContent))) return;
  const sel = root.ownerDocument.getSelection();
  // An end of the selection given as a place among the root's children is kept by the child beside it.
  const hold = (node: Node | null, offset: number) => {
    if (!node || !root.contains(node)) return null;
    if (node !== root) return () => [node, offset] as const;
    const prev = root.childNodes[offset - 1];
    const next = root.childNodes[offset];
    // Kept on the loose side, which moves into a paragraph, and before a line break that ends it: words typed after
    // that would start a second line.
    const ends = prev && loose(prev) && !(next && loose(next));
    const before = ends ? (prev.nodeName === 'BR' ? prev : undefined) : next;
    const beside = before ?? prev;
    if (!beside) return () => [root.firstChild ?? root, 0] as const;
    return () => {
      const parent = beside.parentNode!;
      return [parent, [...parent.childNodes].indexOf(beside as ChildNode) + (before ? 0 : 1)] as const;
    };
  };
  const anchor = hold(sel?.anchorNode ?? null, sel?.anchorOffset ?? 0);
  const focus = hold(sel?.focusNode ?? null, sel?.focusOffset ?? 0);
  if (!nodes.length) root.appendChild(emptyParagraph(root.ownerDocument));
  let p: HTMLElement | null = null;
  for (const n of nodes) {
    // An empty text node starts no line of its own.
    if (!loose(n)) p = null;
    else if (p || n instanceof Element || n.textContent) {
      if (!p) root.insertBefore((p = root.ownerDocument.createElement('p')), n);
      p.appendChild(n);
    }
  }
  if (sel && anchor && focus) sel.setBaseAndExtent(...anchor(), ...focus());
}

/** The blocks setBlock turns into another kind: never a picture, a table or a rule. */
const SETS = new Set(['P', 'DIV', 'H2', 'H3', 'H4', 'BLOCKQUOTE', 'PRE']);

/**
 * Put the block the caret is in into a list of `kind` (joining a list of that kind just before it), take its item out of
 * that kind of list again, or change the kind of the list it is in.
 */
export function toggleList(root: HTMLElement, kind: ArticleListKind): boolean {
  const doc = root.ownerDocument;
  const item = caretItem(root);
  if (item) {
    if (listKind(item.list) === kind) return setBlock(root, 'p');
    keepingCaret(item.list, () => {
      const list = newList(doc, kind);
      list.append(...item.list.childNodes);
      item.list.replaceWith(list);
      return list;
    });
    return true;
  }
  const block = blockAtCaret(root);
  if (!block || !SETS.has(block.tagName)) return false;
  keepingCaret(block, () => {
    const li = moveText(block, doc.createElement('li'));
    const prev = block.previousElementSibling;
    if (prev && listKind(prev) === kind) {
      prev.appendChild(li);
      block.remove();
    } else {
      const list = newList(doc, kind);
      list.appendChild(li);
      block.replaceWith(list);
    }
    return li;
  });
  return true;
}

/** What a Markdown marker typed at the start of a paragraph, then a space, makes of it. `#` is not one: the title is the post's only first-level heading. */
const SHORTCUTS: Record<string, { block: ArticleBlockTag } | { list: ArticleListKind }> = {
  '##': { block: 'h2' },
  '###': { block: 'h3' },
  '####': { block: 'h4' },
  '>': { block: 'blockquote' },
  '-': { list: 'ul' },
  '*': { list: 'ul' },
  '+': { list: 'ul' },
  '1.': { list: 'ol' },
  '[ ]': { list: 'check' }
};

/**
 * The change a space typed now makes when it ends a Markdown marker that starts a paragraph (`## ` a heading, `- ` a
 * list), as a function that removes the marker and changes the block; null when the space is only a space. Only a
 * paragraph of the text's own, with the caret collapsed just after the marker on its first line, changes: a heading, a
 * list item, a quote, or a marker after other words stays as typed.
 */
export function markdownShortcut(root: HTMLElement): (() => boolean) | null {
  const doc = root.ownerDocument;
  const sel = doc.getSelection();
  if (!sel?.rangeCount || !sel.isCollapsed) return null;
  const block = blockAtCaret(root);
  if (!block || block.tagName !== 'P') return null;
  const before = doc.createRange();
  before.selectNodeContents(block);
  before.setEnd(sel.anchorNode!, sel.anchorOffset);
  const marker = before.toString();
  const to = Object.hasOwn(SHORTCUTS, marker) ? SHORTCUTS[marker] : null;
  if (!to || before.cloneContents().querySelector('br, img')) return null;
  return () => {
    before.deleteContents();
    // A block left with no words keeps a line to type on.
    if (!block.textContent && !block.querySelector('br, img')) block.replaceChildren(doc.createElement('br'));
    sel.collapse(block, 0);
    return 'block' in to ? setBlock(root, to.block) : toggleList(root, to.list);
  };
}

/**
 * The shortcut a `beforeinput` event runs: a space typed (never composed) where `markdownShortcut` finds a marker. The
 * writer cancels the event and runs it as a formatting command; null for any other input.
 */
export function spaceShortcut(root: HTMLElement, e: Pick<InputEvent, 'inputType' | 'data' | 'isComposing'>): (() => boolean) | null {
  return e.inputType === 'insertText' && e.data === ' ' && !e.isComposing ? markdownShortcut(root) : null;
}

/**
 * Put a block in the text after the block the caret is in (in place of an empty paragraph), with a paragraph after it
 * to go on typing in when it ends the text. False when the caret is in no block of the text.
 */
function placeBlock(root: HTMLElement, el: HTMLElement): boolean {
  const at = blockAtCaret(root);
  if (!at && root.childNodes.length) return false;
  const empty = at && at.tagName === 'P' && !at.textContent?.trim() && !at.querySelector('img');
  if (!at) root.appendChild(el);
  else if (empty) at.replaceWith(el);
  else at.after(el);
  if (!el.nextElementSibling) el.after(emptyParagraph(root.ownerDocument));
  return true;
}

/** A paragraph with nothing in it but a line to type on. */
function emptyParagraph(doc: Document): HTMLElement {
  const p = doc.createElement('p');
  p.appendChild(doc.createElement('br'));
  return p;
}

/** Put a horizontal rule after the block the caret is in, and the caret in the block after it. */
export function insertRule(root: HTMLElement): boolean {
  const hr = root.ownerDocument.createElement('hr');
  if (!placeBlock(root, hr)) return false;
  caretTo(hr.nextElementSibling!, 0);
  return true;
}

/** Put a table of `columns` and `rows` (its first row of headings) after the block the caret is in, and the caret in its first heading. */
export function insertTable(root: HTMLElement, columns = 3, rows = 3): boolean {
  const doc = root.ownerDocument;
  const empty = (n: number) => Array.from({ length: n }, () => [] as RichSpan[]);
  const table = doc.createElement('table');
  const head = table.appendChild(doc.createElement('thead')).appendChild(doc.createElement('tr'));
  for (const _ of empty(columns)) head.appendChild(doc.createElement('th')).appendChild(doc.createElement('br'));
  const body = table.appendChild(doc.createElement('tbody'));
  for (const _ of empty(rows - 1)) {
    const tr = body.appendChild(doc.createElement('tr'));
    for (const __ of empty(columns)) tr.appendChild(doc.createElement('td')).appendChild(doc.createElement('br'));
  }
  if (!placeBlock(root, table)) return false;
  caretTo(head.firstElementChild!, 0);
  return true;
}

/** The table cell the caret is in, in a table that is a block of `root`. */
function caretCell(root: HTMLElement): HTMLTableCellElement | null {
  const block = blockAtCaret(root);
  const node = root.ownerDocument.getSelection()?.anchorNode;
  const cell = (node instanceof Element ? node : node?.parentElement)?.closest('td, th');
  return block?.tagName === 'TABLE' && cell && block.contains(cell) ? (cell as HTMLTableCellElement) : null;
}

/**
 * Move the caret to the next table cell (Tab) or the one before (Shift+Tab). Tab in the last cell adds a row. False when
 * the caret is in no cell, or Shift+Tab is in the first.
 */
export function tableTab(root: HTMLElement, back: boolean): boolean {
  const cell = caretCell(root);
  if (!cell) return false;
  const table = cell.closest('table')!;
  const cells = [...table.querySelectorAll<HTMLElement>(':scope > * > tr > :is(td, th)')];
  const at = cells.indexOf(cell);
  let to = cells[at + (back ? -1 : 1)];
  if (!to && back) return false;
  if (!to) {
    const doc = root.ownerDocument;
    const width = cell.parentElement!.children.length;
    // No row past what a table holds: Tab moves on out of it.
    if (cells.length + width > MAX_TABLE_CELLS) return false;
    const body = table.tBodies[0] ?? table.appendChild(doc.createElement('tbody'));
    const tr = body.appendChild(doc.createElement('tr'));
    for (let i = 0; i < width; i++) tr.appendChild(doc.createElement('td')).appendChild(doc.createElement('br'));
    to = tr.firstElementChild as HTMLElement;
  }
  const range = root.ownerDocument.createRange();
  range.selectNodeContents(to);
  // A cell with words has them chosen, as Tab does in a table elsewhere; an empty one takes the caret.
  if (!to.textContent) range.collapse(true);
  const sel = root.ownerDocument.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  // The cell may sit past the edge of the writer (the next row below the fold, or a new one): bring it in, clear of the
  // sticky toolbar by the scroller's own scroll-padding.
  // A cell larger than the scroller shows its start, where the selection begins, not whichever edge is nearer.
  let scroller: HTMLElement | null = to.parentElement;
  while (scroller && scroller !== root.ownerDocument.body) {
    const overflow = root.ownerDocument.defaultView?.getComputedStyle(scroller);
    if (/(auto|scroll)/.test(`${overflow?.overflowY} ${overflow?.overflowX}`)) break;
    scroller = scroller.parentElement;
  }
  const scrollport = scroller ?? root.ownerDocument.documentElement;
  to.scrollIntoView({
    block: to.offsetHeight > scrollport.clientHeight ? 'start' : 'nearest',
    inline: to.offsetWidth > scrollport.clientWidth ? 'start' : 'nearest'
  });
  return true;
}

/** A change to the rows and columns of the table the caret is in (#5836). */
export type TableEdit = 'rowAbove' | 'rowBelow' | 'columnLeft' | 'columnRight' | 'deleteRow' | 'deleteColumn' | 'deleteTable';

/** The table the caret is in, with its rows and the caret's cell, row and column: null when the caret is in no cell. */
function caretTable(root: HTMLElement) {
  const cell = caretCell(root);
  if (!cell) return null;
  const table = cell.closest('table')!;
  const rows = [...table.querySelectorAll<HTMLTableRowElement>(':scope > * > tr')];
  const tr = cell.parentElement as HTMLTableRowElement;
  const width = Math.max(...rows.map((r) => r.cells.length));
  // The heading row as the text keeps it: the first row, in the table's head or all of its cells headings.
  const isHead = (r: HTMLTableRowElement) =>
    r === rows[0] && (r.parentElement?.tagName === 'THEAD' || [...r.cells].every((c) => c.tagName === 'TH'));
  return { table, rows, cell, tr, row: rows.indexOf(tr), column: cell.cellIndex, width, isHead };
}

/**
 * Which of the table edits can be made where the caret is: null when it is in no table. A row never goes above the
 * heading row (it would take the headings' place), the last row or column is never deleted (Delete table is), and a
 * table never grows past what a table holds.
 */
export function tableEdits(root: HTMLElement): Record<TableEdit, boolean> | null {
  const at = caretTable(root);
  if (!at) return null;
  const { rows, width, tr } = at;
  const row = rows.length * width + width <= MAX_TABLE_CELLS;
  const column = width < MAX_TABLE_COLUMNS && rows.length * (width + 1) <= MAX_TABLE_CELLS;
  return {
    rowAbove: row && !at.isHead(tr),
    rowBelow: row,
    columnLeft: column,
    columnRight: column,
    deleteRow: rows.length > 1,
    deleteColumn: width > 1,
    deleteTable: true
  };
}

/**
 * Insert or delete a row or column at the caret's cell, or delete the table (#5836). Every other cell keeps its words,
 * marks and links, in the row and column it was in; a row's cells in a table whose rows differ in length stay where they
 * were. The caret goes to the new cell, or to the cell that takes a deleted one's place. False when the caret is in no
 * table or the edit can't be made there (tableEdits).
 */
export function editTable(root: HTMLElement, edit: TableEdit): boolean {
  const at = caretTable(root);
  if (!at || !tableEdits(root)?.[edit]) return false;
  const doc = root.ownerDocument;
  const { table, rows, tr, row, column, width } = at;
  const newCell = (tag: 'td' | 'th') => {
    const c = doc.createElement(tag);
    c.appendChild(doc.createElement('br'));
    return c;
  };
  let to: Node | null = null;
  if (edit === 'rowAbove' || edit === 'rowBelow') {
    const fresh = doc.createElement('tr');
    for (let i = 0; i < Math.max(width, 1); i++) fresh.appendChild(newCell('td'));
    // A row below the heading row starts the table's body: never a second row of headings.
    if (edit === 'rowBelow' && tr.parentElement?.tagName === 'THEAD') {
      const body = table.tBodies[0] ?? table.appendChild(doc.createElement('tbody'));
      body.insertBefore(fresh, body.firstChild);
    } else if (edit === 'rowBelow') tr.after(fresh);
    else tr.before(fresh);
    to = fresh.cells[Math.min(column, fresh.cells.length - 1)];
  } else if (edit === 'columnLeft' || edit === 'columnRight') {
    const index = edit === 'columnLeft' ? column : column + 1;
    for (const r of rows) {
      // A shorter row with no cell at that place is left as it is: the text fills it out to the table's width.
      if (r.cells.length < index) continue;
      const beside = r.cells[index] ?? r.cells[index - 1];
      const c = newCell(beside?.tagName === 'TH' ? 'th' : 'td');
      r.insertBefore(c, r.cells[index] ?? null);
      if (r === tr) to = c;
    }
  } else if (edit === 'deleteRow') {
    const next = rows[row + 1] ?? rows[row - 1];
    const section = tr.parentElement!;
    tr.remove();
    if (section !== table && !section.querySelector('tr')) section.remove();
    to = next.cells[Math.min(column, next.cells.length - 1)] ?? next.cells[next.cells.length - 1];
  } else if (edit === 'deleteColumn') {
    for (const r of rows) {
      const gone = r.cells[column];
      // A short row whose only cell goes keeps its place as an empty cell of the same kind: its heading row stays one.
      if (gone && r.cells.length === 1) gone.replaceWith(newCell(gone.tagName === 'TH' ? 'th' : 'td'));
      else gone?.remove();
    }
    to = tr.cells[Math.min(column, tr.cells.length - 1)];
  } else {
    // The block after the table takes the caret: the paragraph placeBlock left there, or a new one.
    let next = table.nextElementSibling;
    if (!next || next.tagName === 'TABLE' || next.tagName === 'HR' || next.tagName === 'FIGURE') {
      next = emptyParagraph(doc);
      table.after(next);
    }
    table.remove();
    to = next;
  }
  if (to) caretTo(to, 0);
  return true;
}

/** The block of code the caret is in, as a block of `root`. */
const caretPre = (root: HTMLElement) => {
  const block = blockAtCaret(root);
  return block?.tagName === 'PRE' ? block : null;
};

/**
 * What Enter does in a block of code: a new line, or on an empty last line, leave the block for a paragraph after it.
 * Null when the caret is not in a block of code.
 */
export function codeEnter(root: HTMLElement): (() => boolean) | null {
  const pre = caretPre(root);
  const sel = root.ownerDocument.getSelection();
  if (!pre || !sel?.rangeCount) return null;
  return () => {
    const doc = root.ownerDocument;
    const after = doc.createRange();
    after.selectNodeContents(pre);
    after.setStart(sel.focusNode!, sel.focusOffset);
    const text = lineText(pre);
    // At the end of the block, on a last line left empty: that line goes, and the text goes on in a paragraph.
    if (sel.isCollapsed && !after.toString().replace(/\n$/, '') && (text === '' || text.endsWith('\n'))) {
      pre.textContent = text.replace(/\n+$/, '');
      const p = emptyParagraph(doc);
      pre.after(p);
      if (!pre.textContent) pre.remove();
      caretTo(p, 0);
      return true;
    }
    return doc.execCommand('insertText', false, '\n');
  };
}

/**
 * What Enter does in a paragraph holding only a Markdown marker for a block of its own: "```" (and a language name) a
 * block of code, "---" a horizontal rule. Null for any other paragraph.
 */
export function enterShortcut(root: HTMLElement): (() => boolean) | null {
  const block = blockAtCaret(root);
  const sel = root.ownerDocument.getSelection();
  if (
    !block ||
    block.tagName !== 'P' ||
    block.querySelector('img, br:not(:last-child)') ||
    !sel?.isCollapsed ||
    caretOffset(block) !== (block.textContent ?? '').length
  )
    return null;
  const words = (block.textContent ?? '').trim();
  // A language's name may follow the backticks ("```js"), never other words.
  const to = /^-{3,}$/.test(words)
    ? root.ownerDocument.createElement('hr')
    : /^`{3,} ?[\w+#.-]*$/.test(words)
      ? preElement('', fenceLang(words), root.ownerDocument)
      : null;
  if (!to) return null;
  return () => {
    block.replaceWith(to);
    if (!to.nextElementSibling) to.after(emptyParagraph(root.ownerDocument));
    caretTo(to.tagName === 'HR' ? to.nextElementSibling! : to, 0);
    return true;
  };
}

/**
 * What Enter does at the end of a heading's words: a new plain paragraph after it, never another heading (or a line
 * carrying the heading's bold or link). Null anywhere else, so Enter splits a heading's text as it always does.
 */
export function headingEnter(root: HTMLElement): (() => boolean) | null {
  const block = blockAtCaret(root);
  const sel = root.ownerDocument.getSelection();
  const text = block?.textContent ?? '';
  if (!block || !/^H[1-6]$/.test(block.tagName) || !sel?.isCollapsed || !text || caretOffset(block) !== text.length) return null;
  // Not before a line break of its own (Shift+Enter left one after the words): only the one that holds an empty end open.
  const after = root.ownerDocument.createRange();
  after.setStart(sel.focusNode!, sel.focusOffset);
  after.setEnd(block, block.childNodes.length);
  if (after.cloneContents().querySelectorAll('br').length > (block.lastChild?.nodeName === 'BR' ? 1 : 0)) return null;
  return () => {
    const p = emptyParagraph(root.ownerDocument);
    block.after(p);
    caretTo(p, 0);
    scrollToSelection(p);
    return true;
  };
}

/** The marks a quote's words are written in: the only elements Enter takes off with a quote's empty last line. */
const QUOTE_MARKS = new Set(['EM', 'I', 'STRONG', 'B', 'A', 'CODE', 'SPAN', 'U', 'S', 'SUB', 'SUP', 'MARK', 'KBD', 'SAMP', 'TT']);

/**
 * What Enter does on an empty last line of a quote: the quote ends there and the text goes on in a plain paragraph after
 * it, as a list's Enter on an empty item leaves the list. The empty line goes with it: a quote line Enter left with no
 * words becomes the paragraph, and a line Shift+Enter opened at the end of a quote's words is taken off them. Null
 * anywhere else, so Enter in a quote's words adds a line to it as it always does.
 */
export function quoteEnter(root: HTMLElement): (() => boolean) | null {
  const block = blockAtCaret(root);
  const sel = root.ownerDocument.getSelection();
  if (!block || block.tagName !== 'BLOCKQUOTE' || !sel?.rangeCount || !sel.isCollapsed || block.querySelector('img')) return null;
  const doc = root.ownerDocument;
  const after = doc.createRange();
  after.setStart(sel.focusNode!, sel.focusOffset);
  after.setEnd(block, block.childNodes.length);
  // Nothing after the caret but spaces and the break that holds an empty last line open.
  if (/\S/.test(after.toString()) || after.cloneContents().querySelectorAll('br').length > 1) return null;
  const before = doc.createRange();
  before.setStart(block, 0);
  before.setEnd(sel.focusNode!, sel.focusOffset);
  // The words before the caret, a line break counting as "\n".
  let lead = '';
  const walk = doc.createTreeWalker(before.cloneContents(), NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = walk.nextNode(); n; n = walk.nextNode())
    lead += n.nodeName === 'BR' ? '\n' : n.nodeType === Node.TEXT_NODE ? (n as Text).data.replace(/\n/g, ' ') : '';
  // The caret's line has no words (spaces at most): the whole quote is empty, or the line after its last break is.
  const lineStart = lead.lastIndexOf('\n');
  if (/\S/.test(lead.slice(lineStart + 1))) return null;
  const lastBreak = [...block.querySelectorAll('br')].filter((br) => before.intersectsNode(br)).at(-1);
  // What goes (the line, or the whole quote) holds nothing but spaces, breaks and the marks they are in.
  const line = doc.createRange();
  if (lastBreak) line.setStartBefore(lastBreak);
  else line.setStart(block, 0);
  line.setEnd(block, block.childNodes.length);
  if ([...line.cloneContents().querySelectorAll('*')].some((e) => e.nodeName !== 'BR' && !QUOTE_MARKS.has(e.nodeName))) return null;
  // The line before it, which stays: one of only spaces after a break is an empty line of the quote.
  const rest = lead.slice(0, Math.max(lineStart, 0));
  const emptyBefore = rest.includes('\n') && !/\S/.test(rest.slice(rest.lastIndexOf('\n') + 1));
  return () => {
    if (lastBreak) {
      // The empty line goes, from the break that opened it to the end of the quote, with any mark it leaves empty.
      line.deleteContents();
      for (const mark of [...block.querySelectorAll('*')].reverse())
        if (QUOTE_MARKS.has(mark.nodeName) && !mark.textContent && !mark.querySelector('br')) mark.remove();
      // A line left empty before it is still the quote's: a break holds it open.
      if (emptyBefore) block.appendChild(doc.createElement('br'));
    }
    const p = emptyParagraph(doc);
    // A quote with no words left is not kept (nor stored): the paragraph takes its place.
    if (!(block.textContent ?? '').trim()) block.replaceWith(p);
    else block.after(p);
    caretTo(p, 0);
    scrollToSelection(p);
    return true;
  };
}

/**
 * Whether nothing stands before the point in `within` (or after it, a break that holds its line open aside). Spaces there
 * do not count, but in a block of code, where they are its indentation.
 */
function atEdge(within: Node, node: Node, offset: number, side: 'before' | 'after'): boolean {
  const blank = (t: Node, data: string) => !data || (!t.parentElement?.closest('pre') && !/\S/.test(data));
  const none = (nodes: Node[]) =>
    nodes.every((n, i) => (n.nodeType === Node.TEXT_NODE ? blank(n, (n as Text).data) : side === 'after' && !i && n.nodeName === 'BR'));
  const beside = (parent: Node, i: number) => [...parent.childNodes].slice(...(side === 'before' ? [0, i] : [i]));
  if (node.nodeType === Node.TEXT_NODE) {
    const { data } = node as Text;
    if (!blank(node, side === 'before' ? data.slice(0, offset) : data.slice(offset))) return false;
  } else if (!none(beside(node, offset))) return false;
  for (let n = node; n !== within; n = n.parentNode!) {
    const i = [...n.parentNode!.childNodes].indexOf(n as ChildNode);
    if (!none(beside(n.parentNode!, side === 'before' ? i : i + 1))) return false;
  }
  return true;
}

/**
 * Before a selection that covers a whole heading is replaced (#6921). One that runs on into the words of a later block, or
 * over a whole picture, table or rule, makes the heading a paragraph: the browser keeps the first block it deletes into, so the new words would take the style
 * of a heading that is gone. One that only reaches the start of the next block, as a triple click on the heading makes
 * it, ends with the heading instead: the browser would pull that block's words into it. Any other is left as it is.
 * `before` runs just before the text changes.
 */
export function readyHeading(root: HTMLElement, before: () => void = () => {}): void {
  const doc = root.ownerDocument;
  const sel = doc.getSelection();
  if (!sel?.rangeCount || sel.isCollapsed) return;
  const range = sel.getRangeAt(0);
  const { startContainer, startOffset, endContainer, endOffset } = range;
  if (!root.contains(range.commonAncestorContainer)) return;
  let heading: Node | null = startContainer === root ? (root.childNodes[startOffset] ?? null) : startContainer;
  while (heading && heading.parentNode !== root) heading = heading.parentNode;
  if (!(heading instanceof HTMLElement) || !/^H[1-6]$/.test(heading.tagName)) return;
  if (startContainer !== root && !atEdge(heading, startContainer, startOffset, 'before')) return;
  const later = doc.createRange();
  later.setStartAfter(heading);
  if (range.comparePoint(later.startContainer, later.startOffset) !== 0) return;
  later.setEnd(endContainer, endOffset);
  const whole = [...root.children].some((el) => {
    const held = doc.createRange();
    held.selectNode(el);
    return (
      /^(HR|FIGURE|TABLE)$/.test(el.tagName) &&
      later.comparePoint(held.startContainer, held.startOffset) === 0 &&
      later.comparePoint(held.endContainer, held.endOffset) === 0
    );
  });
  if (!whole && !/\S/.test(later.toString())) {
    const next = heading.nextElementSibling;
    const reaches = later.collapsed || (!!next?.contains(endContainer) && atEdge(next, endContainer, endOffset, 'before'));
    if (reaches && /\S/.test(heading.textContent ?? ''))
      sel.setBaseAndExtent(startContainer, startOffset, heading, heading.childNodes.length);
    return;
  }
  before();
  const p = doc.createElement('p');
  const at = (node: Node, offset: number) => [node === heading ? p : node, offset] as const;
  const anchor = at(sel.anchorNode!, sel.anchorOffset);
  const focus = at(sel.focusNode!, sel.focusOffset);
  heading.replaceWith(p);
  p.append(...heading.childNodes);
  sel.setBaseAndExtent(...anchor, ...focus);
}

/**
 * Deleting everything in the writer, as a function that leaves one empty paragraph with the caret in it: the browser
 * would leave the first block, an empty heading or list item, as if the text had been started (#6921). Null when the
 * selection leaves anything out, or is only words within one table or figure, which stays.
 */
function clearing(root: HTMLElement): (() => void) | null {
  const sel = root.ownerDocument.getSelection();
  if (!sel?.rangeCount || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  const within = range.commonAncestorContainer;
  if (!root.contains(within)) return null;
  const held = (within instanceof Element ? within : within.parentElement)?.closest('table, figure');
  if (held && root.contains(held)) return null;
  if (!atEdge(root, range.startContainer, range.startOffset, 'before') || !atEdge(root, range.endContainer, range.endOffset, 'after'))
    return null;
  return () => {
    const p = emptyParagraph(root.ownerDocument);
    root.replaceChildren(p);
    caretTo(p, 0);
  };
}

/**
 * What a `beforeinput` event is about to do to the selection: a function that clears the writer when it deletes
 * everything (the writer cancels the event, runs it, and counts it as typed), else null, with a heading it covers made
 * ready (readyHeading). Words dragged are left to the browser, which still has to find them, and so is a correction, whose
 * words may not be the ones selected. `before` runs just before either changes the text, so the words typed until then are
 * an undo step of their own.
 */
export function replaceInput(root: HTMLElement, e: Pick<InputEvent, 'inputType' | 'isComposing'>, before: () => void): (() => void) | null {
  const deletes = /^delete(?!ByDrag)/.test(e.inputType);
  if (e.isComposing || (!deletes && !/^insert(Text|Paragraph|LineBreak)$/.test(e.inputType))) return null;
  const clear = deletes ? clearing(root) : null;
  if (clear) return () => (before(), clear());
  readyHeading(root, before);
  return null;
}

/** The code element `node` is in, within `root`, if it is in one. */
function codeOf(root: HTMLElement, node: Node | null): HTMLElement | null {
  const code = (node instanceof Element ? node : node?.parentElement)?.closest('code');
  return code && root.contains(code) ? (code as HTMLElement) : null;
}

/** The code element the selection is in, if it is in one. */
const heldCode = (root: HTMLElement): HTMLElement | null => {
  const sel = root.ownerDocument.getSelection();
  // Where the choice starts, whichever way it was made, as toggleCode reads it.
  return codeOf(root, sel?.rangeCount ? sel.getRangeAt(0).startContainer : null);
};

/** The element of an article whose words a choice of code stays within: a paragraph, heading, quote, list item or cell. */
const inlineHolder = (n: Node) => (n instanceof Element ? n : n.parentElement)?.closest('li, td, th, p, h2, h3, h4, blockquote, div');

/**
 * Code started or left at a collapsed caret, waiting for the words typed there: nothing is written until they are, so
 * code with no words in it is never left behind. `code` is the code being left (null when code is being started),
 * `before` whether the words go before it. It holds while the caret stays where it was.
 *
 * What typed Markdown made is left the same way where the browser would not leave it cleanly (see inlineShortcut): `code`
 * is then its element, and `also` another mark asked for since, which the words typed next take.
 */
interface PendingCode {
  root: HTMLElement;
  node: Node;
  offset: number;
  code: HTMLElement | null;
  before: boolean;
  also?: 'STRONG' | 'EM';
}
/** One at a time: only the text with the caret has any. */
let pendingCode: PendingCode | null = null;

/** The code started or left at the caret, while the caret is still where it was; a caret moved since forgets it. */
function livePending(root: HTMLElement): PendingCode | null {
  const p = pendingCode;
  if (!p || p.root !== root) return null;
  const sel = root.ownerDocument.getSelection();
  // A block of code holds its text as written: code started before it became one is forgotten.
  if (
    sel?.rangeCount &&
    sel.isCollapsed &&
    sel.anchorNode === p.node &&
    sel.anchorOffset === p.offset &&
    root.contains(p.node) &&
    (!p.code || root.contains(p.code)) &&
    !caretPre(root)
  )
    return p;
  pendingCode = null;
  return null;
}

/** Remember code started or left where the caret now is. */
function setPending(root: HTMLElement, code: HTMLElement | null, before: boolean): void {
  const sel = root.ownerDocument.getSelection();
  if (sel?.anchorNode) pendingCode = { root, node: sel.anchorNode, offset: sel.anchorOffset, code, before };
}

/** Whether what is being left is a result of typed Markdown (bold, italic or a link) rather than code. */
const leftMark = (p: PendingCode) => !!p.code && p.code.tagName !== 'CODE';

/**
 * Bold or Italic pressed just after typed Markdown's result was left at the caret: the result's own mark goes on in it,
 * and any other is taken by the words typed next (or no longer, pressed again). Where it ends in code, which they must
 * not go on in, its own mark is taken by them too. False when nothing like that is being left.
 */
function togglePendingMark(root: HTMLElement, tag: 'STRONG' | 'EM'): boolean {
  const p = livePending(root);
  if (!p || !leftMark(p)) return false;
  if (p.code!.tagName === tag && !codeOf(root, p.node)) pendingCode = null;
  else p.also = p.also === tag ? undefined : tag;
  return true;
}

/** Whether the caret is in code within a line, or code was just started at it (and not left). */
export const codeAtCaret = (root: HTMLElement): boolean => {
  const p = livePending(root);
  return p ? !p.code : !!heldCode(root);
};

/** Put the caret after `text`'s last character. */
function caretAfter(text: Text): void {
  const sel = text.ownerDocument.getSelection();
  sel?.collapse(text, text.length);
}

/**
 * Leave `code` at a collapsed caret inside it: at its end the words typed next go after it, at its start before it, and
 * in the middle it is split in two there, the words going between.
 */
function leaveCode(root: HTMLElement, code: HTMLElement, range: Range): void {
  const doc = root.ownerDocument;
  const head = doc.createRange();
  head.selectNodeContents(code);
  head.setEnd(range.startContainer, range.startOffset);
  const tail = doc.createRange();
  tail.selectNodeContents(code);
  tail.setStart(range.startContainer, range.startOffset);
  const before = !head.toString() && !!tail.toString();
  if (head.toString() && tail.toString()) {
    const rest = code.cloneNode(false) as HTMLElement;
    rest.appendChild(tail.extractContents());
    code.after(rest);
  }
  caretTo(code, before ? 0 : (code.textContent ?? '').length);
  setPending(root, code, before);
}

/**
 * Words chosen inside one piece of code made words again, the code before and after them kept, and the words left
 * chosen.
 */
function unwrapChosen(code: HTMLElement, range: Range): void {
  const doc = code.ownerDocument;
  const head = doc.createRange();
  head.selectNodeContents(code);
  head.setEnd(range.startContainer, range.startOffset);
  const tail = doc.createRange();
  tail.selectNodeContents(code);
  tail.setStart(range.endContainer, range.endOffset);
  const part = (r: Range) => {
    const words = r.extractContents();
    if (!words.textContent) return null;
    const c = code.cloneNode(false) as HTMLElement;
    c.appendChild(words);
    return c;
  };
  const first = part(head);
  const last = part(tail);
  const chosen = [...code.childNodes];
  code.replaceWith(...[first, ...chosen, last].filter((n): n is ChildNode => !!n));
  const sel = doc.getSelection();
  if (!sel || !chosen.length) return;
  const after = doc.createRange();
  after.setStartBefore(chosen[0]);
  after.setEndAfter(chosen[chosen.length - 1]);
  sel.removeAllRanges();
  sel.addRange(after);
}

/**
 * Make the words chosen code within a line, or the words chosen in code words again. At a collapsed caret it starts code
 * there, or leaves the code the caret is in, for the words typed next (see codeTyping); the code already written stays
 * code. False when nothing can change: a choice across blocks, cells or list items, or one in a block of code.
 */
export function toggleCode(root: HTMLElement): boolean {
  const doc = root.ownerDocument;
  const sel = doc.getSelection();
  if (!sel?.rangeCount) return false;
  const pending = livePending(root);
  if (pending && leftMark(pending)) {
    // Code started after bold or italic is outside it.
    const mark = pending.code!;
    sel.collapse(mark.parentNode, [...mark.parentNode!.childNodes].indexOf(mark) + 1);
    pendingCode = null;
  } else if (pending) {
    // Pressed again before anything is typed: nothing was written, and nothing is.
    pendingCode = null;
    return true;
  }
  const range = sel.getRangeAt(0);
  if (caretPre(root)) return false;
  const holder = inlineHolder;
  const held = codeOf(root, range.startContainer);
  if (range.collapsed) {
    if (held) leaveCode(root, held, range);
    else {
      const at = holder(range.startContainer);
      if (!at || !root.contains(at)) return false;
      setPending(root, null, false);
    }
    return true;
  }
  if (held && held.contains(range.endContainer)) {
    unwrapChosen(held, range);
    return true;
  }
  const a = holder(range.startContainer);
  if (!a || a !== holder(range.endContainer) || !root.contains(a)) return false;
  const code = doc.createElement('code');
  const words = range.extractContents();
  // Code holds no code, nor any line break of the words chosen.
  words.querySelectorAll('code').forEach((c) => c.replaceWith(...c.childNodes));
  words.querySelectorAll('br').forEach((br) => br.replaceWith(' '));
  code.appendChild(words);
  range.insertNode(code);
  const after = doc.createRange();
  after.selectNodeContents(code);
  sel.removeAllRanges();
  sel.addRange(after);
  return true;
}

/**
 * Typed words where code was started or left at the caret (toggleCode): into new code there, or beside the code left. A
 * space goes in as a no-break space, as the browser types one at the end of a line, so it shows; the text reads it as a
 * space.
 */
function typePending(root: HTMLElement, p: PendingCode, data: string): void {
  const doc = root.ownerDocument;
  const words = data.replace(/ /g, '\u00a0');
  pendingCode = null;
  if (!p.code) {
    const range = doc.createRange();
    range.setStart(p.node, p.offset);
    const code = doc.createElement('code');
    const text = code.appendChild(doc.createTextNode(words));
    range.insertNode(code);
    // An empty line's placeholder goes once it holds words.
    const next = code.nextSibling;
    if (next?.nodeName === 'BR' && !next.nextSibling && code.parentElement && !code.parentElement.textContent?.replace(words, ''))
      next.remove();
    return caretAfter(text);
  }
  const side = p.also ? null : p.before ? p.code.previousSibling : p.code.nextSibling;
  if (side?.nodeType === Node.TEXT_NODE) {
    const t = side as Text;
    if (p.before) t.appendData(words);
    else t.insertData(0, words);
    return void doc.getSelection()?.collapse(t, p.before ? t.length : words.length);
  }
  const text = doc.createTextNode(words);
  let typed: Node = text;
  if (p.also) {
    typed = doc.createElement(p.also);
    typed.appendChild(text);
  }
  if (p.before) p.code.before(typed);
  else p.code.after(typed);
  caretAfter(text);
}

/**
 * Code made of the words typed between backticks: a closing backtick typed after an opening one earlier on the same
 * line, with words between them, makes those words code and the caret goes on after it. Null when the backtick is only a
 * backtick: no opening one, nothing between, a run of them (a fence being typed), an escaped one, or the caret already
 * in code or a block of code.
 */
function backtickCode(root: HTMLElement): (() => boolean) | null {
  const doc = root.ownerDocument;
  const sel = doc.getSelection();
  if (!sel?.rangeCount || !sel.isCollapsed) return null;
  const node = sel.anchorNode;
  if (!node || node.nodeType !== Node.TEXT_NODE || caretPre(root) || codeOf(root, node)) return null;
  const at = inlineHolder(node);
  if (!at || !root.contains(at)) return null;
  const text = node as Text;
  const end = sel.anchorOffset;
  const before = text.data.slice(0, end);
  const open = before.lastIndexOf('`');
  const words = before.slice(open + 1);
  if (open < 0 || !words.trim() || before[open - 1] === '`' || before[open - 1] === '\\' || text.data[end] === '`') return null;
  return () => {
    const range = doc.createRange();
    range.setStart(text, open);
    range.setEnd(text, end);
    range.deleteContents();
    const code = doc.createElement('code');
    code.textContent = words;
    range.insertNode(code);
    caretAfter(code.firstChild as Text);
    setPending(root, code, false);
    return true;
  };
}

/**
 * A character typed where code was just started or left at the caret (toggleCode), as a function that types it into new
 * code there or beside the code left; null when none was, or the caret has moved since. It is typing, not a command:
 * the writer cancels the event, runs it, and counts it as typed.
 */
export function codeTyping(root: HTMLElement, e: Pick<InputEvent, 'inputType' | 'data' | 'isComposing'>): (() => void) | null {
  if (e.inputType !== 'insertText' || !e.data || e.isComposing) return null;
  const p = livePending(root);
  const data = e.data;
  return p ? () => typePending(root, p, data) : null;
}

/**
 * A composition (IME) starting where code or typed Markdown's result was left at the caret: the browser composes inside
 * it, undisturbed. The function it returns, called with the words once the composition has ended, puts them after it as
 * typed words are, and says whether it moved them. Null when nothing is being left.
 */
export function composingAfter(root: HTMLElement): ((data: string) => boolean) | null {
  const p = livePending(root);
  if (!p?.code) return null;
  return (data) => {
    const text = p.node as Text;
    if (!data || text.nodeType !== Node.TEXT_NODE || !root.contains(text) || !p.code!.contains(text)) return false;
    if (text.data.slice(p.offset, p.offset + data.length) !== data) return false;
    text.deleteData(p.offset, data.length);
    typePending(root, p, data);
    return true;
  };
}

/**
 * A closing backtick typed after words that an opening one starts (see backtickCode), as a function that makes them
 * code; null for any other input. The writer cancels the event and runs it as a formatting command.
 */
export function backtickShortcut(root: HTMLElement, e: Pick<InputEvent, 'inputType' | 'data' | 'isComposing'>): (() => boolean) | null {
  return e.inputType === 'insertText' && e.data === '`' && !e.isComposing ? backtickCode(root) : null;
}

/** The words of the line up to the caret in `holder`, code masked, and where in the text each of them is. */
function lineToCaret(
  root: HTMLElement,
  holder: Element,
  caret: Text,
  offset: number
): { line: string; at: (i: number) => { node: Text; offset: number } } {
  let line = '';
  // Each text node's words by where they start in the line, rather than a record for every character of a long one.
  let runs: Array<{ node: Text; start: number }> = [];
  const walker = root.ownerDocument.createTreeWalker(holder, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    // A line break, or a list inside the item, starts the words afresh.
    if (n.nodeName === 'BR' || n.nodeName === 'UL' || n.nodeName === 'OL') {
      line = '';
      runs = [];
    }
    if (n.nodeType !== Node.TEXT_NODE) continue;
    const node = n as Text;
    const length = node === caret ? offset : node.length;
    runs.push({ node, start: line.length });
    line += codeOf(root, node) ? CODE_CHAR.repeat(length) : node.data.slice(0, length);
    if (node === caret) break;
  }
  const at = (i: number) => {
    const run = runs.findLast((r) => r.start <= i)!;
    return { node: run.node, offset: i - run.start };
  };
  return { line, at };
}

/**
 * Where a link typed as Markdown goes, read as a pasted one is; null when it goes nowhere: never the writer's own record
 * of a link, nor a web address with no site named, nor anywhere the project would refuse to save (a storefront with no
 * store, a collection with no index).
 */
function typedLink(address: string, state: ProjectState): LinkValue | null {
  const href = withScheme(address);
  if (href.startsWith(KEPT_LINK)) return null;
  if (/^https?:/i.test(href) && !URL.canParse(href)) return null;
  const link = pastedLinks(state).link(href, false, []);
  if (!link) return null;
  try {
    normalizeLink(link, state, 'The link');
  } catch {
    return null;
  }
  return link;
}

/** The mark's Markdown element, the elements that already carry it, the browser's command, and the blocks that draw it. */
const TYPED_MARKS = {
  strong: { same: 'strong, b', command: 'bold', drawn: 'h2, h3, h4, th' },
  em: { same: 'em, i', command: 'italic', drawn: 'blockquote' }
} as const;

/**
 * Markdown within a line just completed by the character typed (an `input` event, so that character is in the text and
 * an Undo of the change brings back all of what was typed): `**words**` bold, `*words*` or `_words_` italic, and
 * `[text](address)` a link, read as a pasted link is. The function takes the markers away, leaving the caret after the
 * result; null when the text stays as typed: see inlineMarkdown, and anything in code, a link inside a link, markers in
 * different formatting, or an address that is none.
 */
export function inlineShortcut(
  root: HTMLElement,
  e: Pick<InputEvent, 'inputType' | 'data' | 'isComposing'>,
  state: ProjectState
): (() => boolean) | null {
  if (e.inputType !== 'insertText' || e.isComposing || (e.data !== '*' && e.data !== '_' && e.data !== ')')) return null;
  const doc = root.ownerDocument;
  const sel = doc.getSelection();
  if (!sel?.rangeCount || !sel.isCollapsed) return null;
  const node = sel.anchorNode;
  const end = sel.anchorOffset;
  if (!node || node.nodeType !== Node.TEXT_NODE || (node as Text).data[end - 1] !== e.data) return null;
  if (caretPre(root) || codeOf(root, node)) return null;
  const holder = inlineHolder(node);
  if (!holder || !root.contains(holder)) return null;
  const text = node as Text;
  const { line, at } = lineToCaret(root, holder, text, end);
  const next = text.data[end] ?? (text.nextSibling?.nodeName === 'BR' ? '' : (text.nextSibling?.textContent?.[0] ?? ''));
  const m = inlineMarkdown(line, next);
  if (!m) return null;
  // The markers are words of the same element: formatting wholly between them goes with the words, never half of it.
  if ([m.start, m.from - 1, m.to, line.length - 1].some((i) => at(i).node.parentNode !== text.parentNode)) return null;
  const range = (from: number, to: number) => {
    const r = doc.createRange();
    const last = at(to - 1);
    r.setStart(at(from).node, at(from).offset);
    r.setEnd(last.node, last.offset + 1);
    return r;
  };
  // From the end of the opening marker to the start of the closing one: an element at either edge goes in whole.
  const words = doc.createRange();
  const opened = at(m.from - 1);
  words.setStart(opened.node, opened.offset + 1);
  words.setEnd(at(m.to).node, at(m.to).offset);
  let link: LinkValue | null = null;
  if (m.mark === 'link') {
    const held = text.parentElement?.closest('a');
    if ((held && root.contains(held)) || words.cloneContents().querySelector('a')) return null;
    link = typedLink(m.address, state);
    if (!link) return null;
  }
  const open = range(m.start, m.from);
  const close = range(m.to, line.length);
  return () => {
    close.deleteContents();
    open.deleteContents();
    const el = doc.createElement(m.mark === 'link' ? 'a' : m.mark);
    const inner = words.extractContents();
    // A mark holds none of its own kind.
    if (m.mark !== 'link') inner.querySelectorAll(TYPED_MARKS[m.mark].same).forEach((x) => x.replaceWith(...x.childNodes));
    el.appendChild(inner);
    words.insertNode(el);
    if (link) {
      const href = linkHref(link, state);
      el.setAttribute('href', href);
      keepLink(el, link, href);
    }
    // The caret goes after it. The browser keeps what is typed there out of a link by itself.
    sel.collapse(el.parentNode, [...el.parentNode!.childNodes].indexOf(el) + 1);
    const within = (selector: string) => {
      const found = el.parentElement?.closest(selector);
      return !!found && root.contains(found);
    };
    const marks = Object.values(TYPED_MARKS);
    const endsInCode = [...el.querySelectorAll('code')].some((code) => {
      const rest = doc.createRange();
      rest.setStartAfter(code);
      rest.setEnd(el, el.childNodes.length);
      return !rest.toString();
    });
    // The browser would go on in code the result ends with, and where the block draws a mark the result carries, turning
    // it off would leave a style of its own on the words typed next: there they are put after the result as they are
    // typed, as after code.
    const drawn = () => marks.some((k) => within(k.drawn) && !within(k.same) && (el.matches(k.same) || el.querySelector(k.same)));
    if (endsInCode || (m.mark !== 'link' && drawn())) {
      caretTo(el, (el.textContent ?? '').length);
      setPending(root, el, false);
      return true;
    }
    // Otherwise the browser would go on in the bold or italic the result ends with: turned off, unless it is around it.
    for (const k of marks) if (!within(k.same) && !within(k.drawn) && doc.queryCommandState(k.command)) doc.execCommand(k.command);
    return true;
  };
}
