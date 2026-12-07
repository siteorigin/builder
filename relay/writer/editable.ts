import { LINK_SCHEMA, type EditorialLink, type EditorialRun } from '../../src/shared/editorial/content';
import { h } from './dom';
import { normalizeRun, type Span } from './runs';

/**
 * One editable run of text on the page: a paragraph, a heading, a list item or a table cell. The browser edits it as
 * it edits any `contenteditable` element, and the page reads the result back into the run model after each change
 * (readRun), keeping only what the protocol has: text, strong, em, code and links. A link is drawn as an `<a>` with no
 * address, which names its place in the element's own list of links, so typing never makes one and clicking one never
 * leaves the page.
 */

const links = new WeakMap<HTMLElement, EditorialLink[]>();

/** Draw a run into its element, in place of what it held. */
export function drawRun(el: HTMLElement, run: EditorialRun): void {
  const held: EditorialLink[] = [];
  const nodes: Node[] = [];
  for (const span of run) {
    let node: Node = document.createTextNode(span.text);
    if (span.code) node = h('code', {}, node);
    if (span.em) node = h('em', {}, node);
    if (span.strong) node = h('strong', {}, node);
    if (span.link) {
      node = h('a', { 'data-link': held.length, title: describeLink(span.link) }, node);
      held.push(span.link);
    }
    nodes.push(node);
  }
  el.replaceChildren(...nodes);
  links.set(el, held);
}

/**
 * The run an element holds now, as the browser left it. A line break the run already held (a page's text may keep one
 * inside a paragraph) stays, drawn as the text it is; the browser's own breaks are elements, read elsewhere.
 */
export function readRun(el: HTMLElement): EditorialRun {
  const held = links.get(el) ?? [];
  const spans: Span[] = [];
  const walk = (node: Node, format: Omit<Span, 'text'>) => {
    if (node.nodeType === Node.TEXT_NODE) {
      spans.push({ ...format, text: (node.nodeValue ?? '').replace(/\r\n?/g, '\n') });
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    const next = { ...format };
    switch (node.tagName) {
      case 'STRONG':
      case 'B':
        next.strong = true;
        break;
      case 'EM':
      case 'I':
        next.em = true;
        break;
      case 'CODE':
        next.code = true;
        break;
      case 'A': {
        const link = held[Number(node.dataset.link)];
        if (link) next.link = link;
        break;
      }
      case 'BR':
        // A line break the browser made inside the text keeps its words apart; the one it leaves in an empty element
        // to hold it open is nothing.
        if (node !== el.lastChild) spans.push({ ...format, text: ' ' });
        return;
      case 'DIV':
      case 'P':
        // A line the browser split off on its own: still one line here, its words apart.
        if (spans.length) spans.push({ ...format, text: ' ' });
        break;
    }
    for (const child of node.childNodes) walk(child, next);
  };
  for (const child of el.childNodes) walk(child, {});
  return normalizeRun(spans);
}

/** Where the selection is in an element, as offsets into its text, or null when it is not inside it. */
export function selectionIn(el: HTMLElement): [number, number] | null {
  const selection = getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!el.contains(range.startContainer) || !el.contains(range.endContainer)) return null;
  return [offsetOf(el, range.startContainer, range.startOffset), offsetOf(el, range.endContainer, range.endOffset)];
}

/** The text offset of a point in an element. */
function offsetOf(el: HTMLElement, container: Node, offset: number): number {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.setEnd(container, offset);
  return range.toString().length;
}

/** Select from `start` to `end` in an element's text, and focus it. */
export function select(el: HTMLElement, start: number, end = start): void {
  el.focus({ preventScroll: true });
  const selection = getSelection();
  if (!selection) return;
  const range = document.createRange();
  const [sc, so] = pointAt(el, start);
  const [ec, eo] = pointAt(el, end);
  range.setStart(sc, so);
  range.setEnd(ec, eo);
  selection.removeAllRanges();
  selection.addRange(range);
}

function pointAt(el: HTMLElement, offset: number): [Node, number] {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let left = offset;
  let last: Text | null = null;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const length = node.nodeValue?.length ?? 0;
    if (left <= length) return [node, left];
    left -= length;
    last = node;
  }
  return last ? [last, last.nodeValue?.length ?? 0] : [el, 0];
}

/** How a link reads to the writer: where it goes. */
export function describeLink(link: EditorialLink): string {
  switch (link.type) {
    case 'email':
      return `Email ${link.target}`;
    case 'tel':
      return `Call ${link.target}`;
    case 'anchor':
      return `Section ${link.target}`;
    case 'url':
      return link.target;
    default:
      return `A link on the site (${link.type})`;
  }
}

/** The kinds of link a writer can make here: the others name things on the site this page cannot see. */
export const WRITER_LINK_TYPES = [
  { type: 'url', label: 'Web address', placeholder: 'https://example.com/page' },
  { type: 'email', label: 'Email address', placeholder: 'name@example.com' },
  { type: 'tel', label: 'Phone number', placeholder: '+1 555 0100' },
  { type: 'anchor', label: 'Section of the page', placeholder: 'team' }
] as const;

/** A link from what the writer typed, or why it is not one. */
export function linkFrom(type: string, target: string, newTab: boolean): EditorialLink | string {
  const trimmed = target.trim();
  if (!trimmed) return 'Type where the link goes.';
  const candidate = {
    type,
    target: type === 'url' && /^[\w-]+(\.[\w-]+)+(\/|$)/.test(trimmed) ? `https://${trimmed}` : trimmed,
    ...(newTab ? { newTab: true } : {})
  };
  const parsed = LINK_SCHEMA.safeParse(candidate);
  if (parsed.success) return parsed.data;
  switch (type) {
    case 'url':
      return 'Not a web address: start it with https:// or a slash for a page on the site.';
    case 'email':
      return 'Not an email address.';
    case 'tel':
      return 'Not a phone number.';
    default:
      return 'Not a section name: letters, digits and dashes, starting with a letter.';
  }
}
