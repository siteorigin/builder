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
/** `s` without any of `chars` at its end, in one pass however long the run (a regex would retry from each of them). */
function trimEnd(s: string, chars: string): string {
  let end = s.length;
  while (end > 0 && chars.includes(s[end - 1])) end--;
  return s.slice(0, end);
}

/** The most of a description's link addresses a page repeats: each linked run of words is a link of its own. */
const LINK_BUDGET = 100_000;

/** Marks inside `el`, as the website can show them: kept words of the other inline elements carry no mark. */
function marksIn(el: Element, marks: Marks): Marks {
  if (el.tag === 'strong') return { ...marks, strong: true };
  if (el.tag === 'em') return { ...marks, em: true };
  if (el.tag === 'code') return { ...marks, code: true };
  if (el.tag === 'a' && el.href) return { ...marks, link: { href: el.href, rel: REL } };
  return marks;
}

const sameMarks = (a: Marks, b: Marks) => a.strong === b.strong && a.em === b.em && a.code === b.code && a.link?.href === b.link?.href;

/** Where a line goes on on a line of its own, unless it is empty so far or already ends with a break (tidyLine reads it). */
const SOFT_BREAK: DescriptionSpan = Object.freeze({ text: '' }) as DescriptionSpan;

/** A line break before what comes next, as the line is tidied: one, however many blocks end or begin there. */
function breakLine(out: DescriptionSpan[]): void {
  if (out.at(-1) !== SOFT_BREAK) out.push(SOFT_BREAK);
}

/**
 * A line's spans as a page lays them out: no space at its start or end, or beside a line break, and one between words
 * however many the HTML had; spans with the same marks joined. Empty when it shows nothing. One pass: each run of the
 * same marks is kept as its pieces and joined once, since a string read after each piece added would be copied each time.
 */
function tidyLine(spans: DescriptionSpan[]): DescriptionSpan[] {
  const runs: Array<{ span: DescriptionSpan; parts: string[] }> = [];
  /** The line's last character so far, a line break at its start. */
  let end = '\n';
  const settle = () => {
    for (let run = runs.at(-1); run; run = runs.at(-1)) {
      while (run.parts.length && !run.parts.at(-1)) run.parts.pop();
      if (run.parts.length) return void (end = run.parts.at(-1)!.at(-1)!);
      runs.pop();
    }
    end = '\n';
  };
  /** The line without any of `chars` at its end: a span left with no words goes, a link of nothing being a stop for the keyboard. */
  const trimLine = (chars: string) => {
    for (settle(); runs.length; settle()) {
      const parts = runs.at(-1)!.parts;
      const trimmed = trimEnd(parts.at(-1)!, chars);
      if (trimmed === parts.at(-1)) return;
      parts[parts.length - 1] = trimmed;
    }
  };
  for (const span of spans) {
    if (span === SOFT_BREAK) {
      trimLine(' ');
      if (end !== '\n') {
        runs.at(-1)!.parts.push('\n');
        end = '\n';
      }
      continue;
    }
    let text = span.text;
    if (end === ' ' || end === '\n') text = text.replace(/^ +/, '');
    if (text.startsWith('\n') && end === ' ') trimLine(' ');
    text = text.replace(/ *\n */g, '\n');
    if (!text) continue;
    const run = runs.at(-1);
    if (run && sameMarks(run.span, span)) run.parts.push(text);
    else runs.push({ span, parts: [text] });
    end = text.at(-1)!;
  }
  trimLine(' \n');
  const out = runs.map((r) => ({ ...r.span, text: r.parts.join('') }));
  return out.some((s) => s.text.trim()) ? out : [];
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
      breakLine(out);
      continue;
    }
    if (node.tag === 'br') {
      out.push({ ...marks, text: '\n' });
      continue;
    }
    const block = BLOCKS.has(node.tag);
    if (block) breakLine(out);
    // Code inside a line is laid out as the line is: its line ends kept, its spacing one space.
    if (node.tag === 'pre') out.push({ ...marks, text: preText(node.children).replace(/[ \t\r\f]+/g, ' ') });
    else if (node.tag !== 'hr') line(node.children, marksIn(node, marks), out, skip);
    if (block) breakLine(out);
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
  /** The blocks of lists inside this one's items, one level deeper; none when they show nothing. */
  const deeper = (lists: Element[]) => {
    const blocks: DescriptionBlock[] = [];
    for (const sub of lists) list(sub, depth + 1, blocks, marks);
    return blocks;
  };
  const nested = (blocks: DescriptionBlock[]) => {
    if (!blocks.length) return;
    // A list with no item before it in this one is still this list's: it never joins the item of a list before.
    if (!started) add([]);
    flush();
    out.push(...blocks);
  };
  for (const child of el.children) {
    if (typeof child !== 'string' && LISTS.has(child.tag)) {
      // A list straight inside a list belongs to the item before it, as a browser draws it.
      takeLoose();
      nested(deeper([child]));
      continue;
    }
    if (typeof child === 'string' || child.tag !== 'li') {
      // readDescription keeps no space alone in a list, so two elements in a row had words apart.
      if (typeof child !== 'string' && typeof loose.at(-1) === 'object') loose.push(' ');
      loose.push(child);
      continue;
    }
    takeLoose();
    const spans = tidyLine(line(child.children, marks, [], (n) => LISTS.has(n.tag)));
    const inner = deeper(listsIn(child.children));
    if (!spans.length && !inner.length) continue;
    add(spans);
    nested(inner);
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

/** The blocks with their links' addresses repeated at most LINK_BUDGET characters in all: words past it keep no link. */
function withinLinkBudget(out: DescriptionBlock[]): DescriptionBlock[] {
  let left = LINK_BUDGET;
  const spend = (run: DescriptionSpan[]) => {
    for (const span of run) {
      if (!span.link) continue;
      left -= span.link.href.length;
      if (left < 0) delete span.link;
    }
  };
  for (const b of out) {
    if ('spans' in b) spend(b.spans);
    else if ('items' in b) b.items.forEach(spend);
    else if ('rows' in b) b.rows.forEach((row) => row.forEach(spend));
  }
  return out;
}

/**
 * A description as its template shows it: the HTML's blocks, or its plain text as one paragraph when the HTML is too
 * large to read whole. Empty when it says nothing.
 */
export function shownDescription(html: unknown, plain: string | null | undefined): DescriptionBlock[] {
  const nodes = readDescription(html);
  if (nodes) return withinLinkBudget(blocks(nodes));
  const text = (plain ?? '').trim();
  return text ? [{ type: 'p', spans: [{ text }] }] : [];
}
