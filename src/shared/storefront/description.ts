/**
 * A product's or collection's description as its template shows it (#3555): the merchant's HTML, read without trusting
 * it (../shopify/description.ts), as the rich text a template's Description renders (the website's RichText.svelte):
 * paragraphs, headings, quotes, lists (a list inside an item one level deeper), tables, rules, and words that are
 * strong, emphasized, code or a link. Nothing of the HTML reaches the page as HTML. What rich text has no form for keeps
 * its words: a definition list's terms and definitions are paragraphs, a table's merged cells are single cells, and
 * the prose of a list item after a list inside it goes on the item's own line.
 *
 * The page's description for search engines and link previews stays the plain text Shopify gives (pages.ts).
 *
 * This file is copied into the website as it is (src/lib/siteorigin/storefront/), beside the Shopify library it imports.
 */
import { readDescription, type DescriptionNode } from '../shopify/description';

/** A link in a description: an address readDescription accepted, which the website does not vouch for. */
export interface DescriptionLink {
  href: string;
  rel: string;
}
export interface DescriptionSpan {
  text: string;
  strong?: true;
  em?: true;
  code?: true;
  link?: DescriptionLink;
}
export type DescriptionBlock =
  | { type: 'p' | 'h3' | 'h4' | 'h5' | 'blockquote' | 'pre'; spans: DescriptionSpan[] }
  | { type: 'ul' | 'ol'; items: DescriptionSpan[][]; depth?: number }
  | { type: 'table'; rows: DescriptionSpan[][][]; head?: true }
  | { type: 'hr' };

type Marks = Omit<DescriptionSpan, 'text'>;
type Element = Exclude<DescriptionNode, string>;

/** The same marks the Product details component gives a merchant's links. */
const REL = 'noopener nofollow';
const HEADINGS: Readonly<Record<string, 'h3' | 'h4' | 'h5'>> = { h3: 'h3', h4: 'h4', h5: 'h5', h6: 'h5' };
/** Elements that make a block of their own; everything else kept is part of a line. */
const BLOCKS = new Set(['p', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'pre', 'blockquote', 'hr']);
const LISTS = new Set(['ul', 'ol']);
const ROW_GROUPS = new Set(['thead', 'tbody', 'tfoot']);

/** HTML's own spacing: a run of spaces, tabs and line ends is one space. A no-break space is a character of its own. */
const collapse = (s: string) => s.replace(/[ \t\n\r\f]+/g, ' ');

/** Marks inside `el`, as the website can show them: kept words of the other inline elements carry no mark. */
function marksIn(el: Element, marks: Marks): Marks {
  if (el.tag === 'strong') return { ...marks, strong: true };
  if (el.tag === 'em') return { ...marks, em: true };
  if (el.tag === 'code') return { ...marks, code: true };
  if (el.tag === 'a' && el.href) return { ...marks, link: { href: el.href, rel: REL } };
  return marks;
}

const sameMarks = (a: Marks, b: Marks) => a.strong === b.strong && a.em === b.em && a.code === b.code && a.link?.href === b.link?.href;

/**
 * A line's spans as a page lays them out: no space at its start or end, or beside a line break, and one between words
 * however many the HTML had; spans with the same marks joined. Empty when it shows nothing.
 */
function tidyLine(spans: DescriptionSpan[]): DescriptionSpan[] {
  const out: DescriptionSpan[] = [];
  for (const span of spans) {
    let text = span.text;
    const before = out.at(-1);
    const end = before ? before.text.at(-1) : '\n';
    if (end === ' ' || end === '\n') text = text.replace(/^ +/, '');
    if (before && text.startsWith('\n') && end === ' ') before.text = before.text.replace(/ +$/, '');
    text = text.replace(/ *\n */g, '\n');
    if (!text) continue;
    if (before && sameMarks(before, span)) before.text += text;
    else out.push({ ...span, text });
  }
  const last = out.at(-1);
  if (last) last.text = last.text.replace(/[ \n]+$/, '');
  // A span whose only space went with the line's tidying says nothing, and a link of nothing would still be a stop for the keyboard.
  const kept: DescriptionSpan[] = [];
  for (const span of out) {
    const before = kept.at(-1);
    if (!span.text) continue;
    if (before && sameMarks(before, span)) before.text += span.text;
    else kept.push(span);
  }
  return kept.some((s) => s.text.trim()) ? kept : [];
}

/** A line break before what comes next, unless the line is empty so far or already ends with one. */
function breakLine(out: DescriptionSpan[], marks: Marks): void {
  for (let i = out.length - 1; i >= 0; i--) {
    const text = out[i].text.replace(/ +$/, '');
    if (!text) continue;
    if (!text.endsWith('\n')) out.push({ ...marks, text: '\n' });
    return;
  }
}

/** Every word under `nodes` as one line, a line break between the blocks it holds: a heading, a cell, a list item's prose. */
function line(nodes: DescriptionNode[], marks: Marks = {}, out: DescriptionSpan[] = [], skip: (el: Element) => boolean = () => false): DescriptionSpan[] {
  for (const node of nodes) {
    if (typeof node === 'string') {
      out.push({ ...marks, text: collapse(node) });
      continue;
    }
    if (skip(node)) {
      // Shown after the line, which goes on on a line of its own.
      breakLine(out, marks);
      continue;
    }
    if (node.tag === 'br') {
      out.push({ ...marks, text: '\n' });
      continue;
    }
    const block = BLOCKS.has(node.tag);
    if (block) breakLine(out, marks);
    if (node.tag === 'pre') out.push({ ...marks, text: preText(node.children) });
    else if (node.tag !== 'hr') line(node.children, marksIn(node, marks), out, skip);
    if (block) breakLine(out, marks);
  }
  return out;
}

/** A block of code's text exactly as written, a line break its own line. */
function preText(nodes: DescriptionNode[]): string {
  return nodes.map((n) => (typeof n === 'string' ? n : n.tag === 'br' ? '\n' : preText(n.children))).join('');
}

/** The lists under `nodes`, but none inside another of them, nor in a block of code, whose words are its own. */
const listsIn = (nodes: DescriptionNode[]): Element[] => nodes.flatMap((n) => (typeof n === 'string' || n.tag === 'pre' ? [] : LISTS.has(n.tag) ? [n] : listsIn(n.children)));

/**
 * A list and every list inside its items, each at its own depth, in the order they read. An item's words after a list
 * inside it go on its own line, before that list: rich text shows an item's words, then the lists it holds.
 */
function list(el: Element, depth: number, out: DescriptionBlock[], marks: Marks): void {
  const type = el.tag as 'ul' | 'ol';
  let items: DescriptionSpan[][] = [];
  let started = false;
  const loose: DescriptionNode[] = [];
  const add = (spans: DescriptionSpan[]) => {
    items.push(spans);
    started = true;
  };
  const flush = () => {
    if (items.length) out.push({ type, items, ...(depth ? { depth } : {}) });
    items = [];
  };
  // Words and elements straight inside the list, as readDescription keeps them, are one item of their own.
  const takeLoose = () => {
    const spans = tidyLine(line(loose.splice(0), marks));
    if (spans.length) add(spans);
  };
  const nested = (lists: Element[]) => {
    // A list with no item before it in this one is still this list's: it never joins the item of a list before.
    if (!started) add([]);
    flush();
    for (const sub of lists) list(sub, depth + 1, out, marks);
  };
  for (const child of el.children) {
    if (typeof child !== 'string' && LISTS.has(child.tag)) {
      // A list straight inside a list belongs to the item before it, as a browser draws it.
      takeLoose();
      nested([child]);
      continue;
    }
    if (typeof child === 'string' || child.tag !== 'li') {
      loose.push(child);
      continue;
    }
    takeLoose();
    const spans = tidyLine(line(child.children, marks, [], (n) => LISTS.has(n.tag)));
    const inner = listsIn(child.children);
    if (!spans.length && !inner.length) continue;
    add(spans);
    if (inner.length) nested(inner);
  }
  takeLoose();
  flush();
}

/** A table's rows of cells, the first a row of headings when every cell of it is one; its caption and any other words before it, as paragraphs. */
function table(el: Element, out: DescriptionBlock[], marks: Marks): void {
  const rows: Array<{ cells: DescriptionSpan[][]; head: boolean }> = [];
  const read = (nodes: DescriptionNode[]) => {
    for (const n of nodes) {
      if (typeof n === 'string') continue;
      if (ROW_GROUPS.has(n.tag)) read(n.children);
      else if (n.tag === 'tr') {
        const cells = n.children.filter((c): c is Element => typeof c !== 'string' && (c.tag === 'td' || c.tag === 'th'));
        if (cells.length) rows.push({ cells: cells.map((c) => tidyLine(line(c.children, marks))), head: cells.every((c) => c.tag === 'th') });
      } else addBlock({ type: 'p', spans: tidyLine(line(n.children, marksIn(n, marks))) }, out);
    }
  };
  read(el.children);
  // Rows keep their own lengths: a browser lays out a ragged table, and filling it out could make thousands of cells millions.
  if (rows.length) out.push({ type: 'table', rows: rows.map((r) => r.cells), ...(rows[0].head ? { head: true as const } : {}) });
}

function addBlock(block: DescriptionBlock, out: DescriptionBlock[]): void {
  if ('spans' in block && !block.spans.length) return;
  out.push(block);
}

/** The blocks of `nodes`, the words between them gathered into paragraphs. */
function blocks(nodes: DescriptionNode[]): DescriptionBlock[] {
  const out: DescriptionBlock[] = [];
  const run: DescriptionSpan[] = [];
  const flush = () => addBlock({ type: 'p', spans: tidyLine(run.splice(0)) }, out);
  const walk = (nodes: DescriptionNode[], marks: Marks) => {
    for (const node of nodes) {
      if (typeof node === 'string') {
        run.push({ ...marks, text: collapse(node) });
        continue;
      }
      if (node.tag === 'br') {
        run.push({ ...marks, text: '\n' });
        continue;
      }
      if (!BLOCKS.has(node.tag)) {
        // An inline element: what it holds goes on the same line, a block inside it (as HTML allows) a block of its own.
        walk(node.children, marksIn(node, marks));
        continue;
      }
      flush();
      const own = (m: Marks = marks) => tidyLine(line(node.children, m));
      if (node.tag === 'hr') out.push({ type: 'hr' });
      else if (LISTS.has(node.tag)) list(node, 0, out, marks);
      else if (node.tag === 'table') table(node, out, marks);
      else if (node.tag === 'pre') {
        // As in HTML, a line end straight after the opening tag is not part of the code.
        const first = node.children[0];
        const text = typeof first === 'string' ? preText(node.children).replace(/^\r?\n/, '') : preText(node.children);
        if (text.trim()) out.push({ type: 'pre', spans: [{ text }] });
      } else if (node.tag === 'dl') {
        for (const part of node.children) {
          const spans = typeof part === 'string' ? tidyLine(line([part], marks)) : tidyLine(line(part.children, part.tag === 'dt' ? { ...marks, strong: true } : marks));
          addBlock({ type: 'p', spans }, out);
        }
      } else if (Object.hasOwn(HEADINGS, node.tag)) addBlock({ type: HEADINGS[node.tag], spans: own() }, out);
      else if (node.tag === 'blockquote') addBlock({ type: 'blockquote', spans: own() }, out);
      // A paragraph, or a part of a list or a table outside one (readDescription keeps none): its words, as a paragraph.
      else addBlock({ type: 'p', spans: own() }, out);
    }
  };
  walk(nodes, {});
  flush();
  return out;
}

/**
 * A description as its template shows it: the HTML's blocks, or its plain text as one paragraph when the HTML is too
 * large to read whole. Empty when it says nothing.
 */
export function shownDescription(html: unknown, plain: string | null | undefined): DescriptionBlock[] {
  const nodes = readDescription(html);
  if (nodes) return blocks(nodes);
  const text = (plain ?? '').trim();
  return text ? [{ type: 'p', spans: [{ text }] }] : [];
}
