/**
 * The Inspector's formatting commands for a rich text field, as changes to its text form (see shared/richtext.ts):
 * links on selected words, subheadings and quotes, bulleted and numbered lists, and adding, removing and moving list items. Each command
 * is one replacement of part of the text, so the field can apply it as one step its own Undo can take back.
 */
import type { LinkCount, LinkRel, LinkValue } from '@shared/types';
import { canonicalRels, linkTitle } from '@shared/link-rel';
import { countable, linkCount, withCount, eventText } from '@shared/link-count';
import {
  cleanBlocks,
  endsWithBreak,
  escapeLineStart,
  isListBlock,
  linkFromTarget,
  mapRuns,
  linkTokens,
  linkToTarget,
  listNumber,
  mergeLists,
  parseRichText,
  richTextToMarkdown,
  sameRichText,
  spanRuns,
  targetToMarkdown,
  type LinkToken,
  type RichBlock,
  type RichListType,
  type RichPages,
  type RichSpan
} from '@shared/richtext';
import type { RichText } from '@shared/types';

/** One replacement of `text.slice(from, to)` by `insert`, and the selection to show after it. */
export interface TextEdit {
  from: number;
  to: number;
  insert: string;
  /** The selection after the edit, in the new text. */
  start: number;
  end: number;
}

/** Where the selection is: the text, its selected range, and how the field reads plain lines. */
export interface TextAt {
  text: string;
  start: number;
  end: number;
  plainAs?: RichListType;
}

type ListKind = 'ul' | 'ol' | 'check';
interface Line {
  index: number;
  from: number;
  to: number;
  text: string;
  /** The block marker the line starts with ("- ", "1. ", "### "), or "" for none. */
  marker: string;
  /** The kind of list item the line is, if any. */
  kind: ListKind | null;
  /** Which list of the text it is an item of, by the list's first line, and the mark after that list's numbers. */
  list: number | null;
  mark: string;
}

// As the parser reads them: a marker is followed by spaces, never by a line break.
const ITEM_MARKERS: Array<{ re: RegExp; kind: ListKind }> = [
  { re: /^[-*+][^\S\n]+\[[ xX]\][^\S\n]+/, kind: 'check' },
  { re: /^[-*+][^\S\n]+/, kind: 'ul' },
  { re: /^\d+[.)][^\S\n]+/, kind: 'ol' }
];
// A ">" alone is text, as the parser reads it.
const BLOCK_MARKER = /^(####[^\S\n]+|###[^\S\n]+|>(?![^\S\n]*$)[^\S\n]?|\\\|)/;

/**
 * The text's blocks, one per line: a line ending in a backslash goes on in the next, after a line break, so one
 * block (an address, say) can span several lines of the text.
 */
function lines(text: string, plainAs?: RichListType): Line[] {
  const out: Line[] = [];
  let from = 0;
  let open: Line | null = null;
  let list = null as { id: number; kind: ListKind; mark: string } | null;
  for (const raw of text.split('\n')) {
    if (open) {
      open.text += `\n${raw}`;
      open.to = from + raw.length;
    } else {
      const lead = raw.length - raw.trimStart().length;
      const body = raw.slice(lead);
      const item = ITEM_MARKERS.find((m) => m.re.test(body));
      const block = item ? null : BLOCK_MARKER.exec(body);
      const marker = raw.slice(0, lead) + (item ? body.match(item.re)![0] : block ? block[0] : '');
      // In a field that shows plain lines as a list, a line with no marker is one of its items.
      const kind = item ? item.kind : !block && body.trim() && plainAs ? plainAs : null;
      // As the parser joins them: a numbered item whose mark after its number is another begins another list.
      const mark = kind === 'ol' ? (listNumber(raw)?.mark ?? '') : '';
      if (body.trim()) {
        if (kind && !(list?.kind === kind && (!mark || !list.mark || mark === list.mark))) list = { id: out.length, kind, mark };
        else if (!kind) list = null;
        else if (list && mark) list.mark = mark;
      }
      const of = kind ? list : null;
      open = { index: out.length, from, to: from + raw.length, text: raw, marker, kind, list: of?.id ?? null, mark: of?.mark || '.' };
      out.push(open);
    }
    if (!endsWithBreak(raw)) open = null;
    from += raw.length + 1;
  }
  return out;
}

const lineAt = (ls: Line[], offset: number) => ls.find((l) => offset <= l.to) ?? ls[ls.length - 1];

/** The lines a selection covers; one that ends at the very start of a line leaves that line out. */
function selectedLines(ls: Line[], start: number, end: number): Line[] {
  const first = lineAt(ls, start);
  let last = lineAt(ls, end);
  if (end > start && last.index > first.index && end === last.from) last = ls[last.index - 1];
  return ls.slice(first.index, last.index + 1);
}

/** The text after a line's marker: what stays when it changes kind. */
const content = (l: Line) => l.text.slice(l.marker.length);

/** One edit that replaces whole lines `first..last` with `next`. */
function replaceLines(text: string, ls: Line[], first: number, last: number, next: string[], select: [number, number]): TextEdit {
  const from = ls[first].from;
  const to = ls[last].to;
  const insert = next.join('\n');
  const startOf = (i: number) => from + next.slice(0, i).reduce((n, l) => n + l.length + 1, 0);
  const [a, b] = select;
  return { from, to, insert, start: startOf(a), end: startOf(b) + next[b].length };
}

/** The number a list begins at, as its first line has it. */
const firstNumber = (first: Line) => listNumber(first.text)?.n ?? 1;

/**
 * The items of the list `l` is in: the neighbouring lines of the same kind, across blank lines, which the text form
 * reads as nothing (two items with a blank line between them are one list once saved).
 */
function listAround(ls: Line[], l: Line): Line[] {
  if (!l.kind) return [];
  const out = [l];
  const joins = (x: Line) => x.list === l.list || !x.text.trim();
  for (let i = l.index - 1; i >= 0 && joins(ls[i]); i--) if (ls[i].text.trim()) out.unshift(ls[i]);
  for (let i = l.index + 1; i < ls.length && joins(ls[i]); i++) if (ls[i].text.trim()) out.push(ls[i]);
  return out;
}

const markerFor = (kind: ListKind, n: number, mark = '.') => (kind === 'ol' ? `${n}${mark} ` : kind === 'check' ? '- [x] ' : '- ');

/** A numbered list's items numbered in order again from `first`, after one was added, removed or moved. */
function renumber(items: string[], kind: ListKind, first: number): string[] {
  if (kind !== 'ol') return items;
  return items.map((t, i) => t.replace(/^(\s*)\d+([.)])/, `$1${first + i}$2`));
}

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

/** What the list commands can do where the selection is. */
export interface ListState {
  /** Every selected line is an item of this kind of list. */
  kind: ListKind | null;
  /** The selection starts in a list item. */
  item: boolean;
  up: boolean;
  down: boolean;
  /** The item's place in its list, from 0, and how many items the list has (0 outside a list). */
  index: number;
  count: number;
}

export function listState({ text, start, end, plainAs }: TextAt): ListState {
  const ls = lines(text, plainAs);
  const sel = selectedLines(ls, start, end).filter((l) => l.text.trim());
  const kinds = new Set(sel.map((l) => l.kind));
  const at = lineAt(ls, start);
  const list = listAround(ls, at);
  const i = list.indexOf(at);
  return {
    kind: sel.length && kinds.size === 1 ? (sel[0].kind ?? null) : null,
    item: !!at.kind,
    up: i > 0,
    down: i >= 0 && i < list.length - 1,
    index: Math.max(0, i),
    count: i >= 0 ? list.length : 0
  };
}

/**
 * The selected lines as a list of `kind`, or, when they already are one, as paragraphs again. A line keeps its
 * words, marks and links; only its marker changes. A selection inside one list of the other kind switches the
 * whole list, as a word processor does. The selection stays on the same words.
 */
export function toggleList(at: TextAt, kind: 'ul' | 'ol'): TextEdit | null {
  return numbered(at.text, toggleListLines(at, kind), at.plainAs);
}
function toggleListLines(at: TextAt, kind: 'ul' | 'ol'): TextEdit | null {
  const ls = lines(at.text, at.plainAs);
  const sel = selectedLines(ls, at.start, at.end);
  const filled = sel.filter((l) => l.text.trim());
  // A line apart from its neighbours (a paragraph, or a list next to other blocks) has a blank line between them,
  // as the field saves it, so the text does not change under the caret once it is saved.
  const apart = (x: Line | undefined) => !!x && !!x.text.trim() && x.kind !== kind;
  if (!filled.length) {
    // An empty line starts the list with one item, its words selected to type over: a marker alone would be saved
    // as a paragraph of its own.
    const l = sel[0];
    const before = apart(ls[l.index - 1]) ? '\n' : '';
    const words = 'New item';
    const insert = before + markerFor(kind, 1) + words + (apart(ls[l.index + 1]) ? '\n' : '');
    const start = l.from + before.length + markerFor(kind, 1).length;
    return { from: l.from, to: l.to, insert, start, end: start + words.length };
  }
  const off = filled.every((l) => l.kind === kind);
  const run = off ? [] : listAround(ls, filled[0]);
  // The lines that change, in order. Items of a new list are one line each, so blank lines between them go.
  let src = run.length && filled.every((l) => run.includes(l)) ? run : off ? sel : filled;
  while (!src[0].text.trim()) src = src.slice(1);
  while (!src[src.length - 1].text.trim()) src = src.slice(0, -1);
  const first = src[0];
  const last = src[src.length - 1];
  // Lines that join a numbered list, the first of them or the one before them, are numbered on as it is.
  const joined = [first, ls.slice(0, first.index).findLast((l) => l.text.trim())].find((l) => l?.kind === 'ol');
  let n = first.kind === 'ol' ? firstNumber(first) - 1 : 0;
  const next = src.map((l, k) => {
    if (!l.text.trim()) return l.text;
    const words = content(l);
    const prev = k > 0 ? src[k - 1] : ls[l.index - 1];
    if (!off) return (k === 0 && apart(prev) ? '\n' : '') + markerFor(kind, ++n, joined?.mark) + words;
    // A paragraph in a field that shows plain lines as a list says it is one.
    const para = at.plainAs ? `\\|${words}` : escapeLineStart(words);
    return (prev && prev.text.trim() ? '\n' : '') + para;
  });
  const e = replaceLines(at.text, ls, first.index, last.index, next, [0, next.length - 1]);
  const after = ls[last.index + 1];
  if (after && after.text.trim() && (off || after.kind !== kind)) e.insert += '\n';
  return keepPlace(at, src, next, e);
}

/** `e`, which writes `next` over the lines `src`, with the selection left on the same words. */
function keepPlace(at: TextAt, src: Line[], next: string[], e: TextEdit): TextEdit {
  const first = src[0];
  // Where an offset in the old text is now: the same place in the line's words, after its new marker.
  const starts = next.map((_, k) => e.from + next.slice(0, k).reduce((sum, t) => sum + t.length + 1, 0));
  const place = (x: number) => {
    if (x < first.from) return x;
    const k = src.findIndex((l) => x <= l.to);
    if (k < 0) return x - e.to + e.from + e.insert.length;
    const l = src[k];
    const words = content(l);
    let into = Math.max(0, x - l.from - l.marker.length);
    let marker = next[k].length - words.length;
    // "10. Reasons" kept literal takes its escape inside the words ("10\\. Reasons"), which a caret after it passes.
    const escaped = escapeLineStart(words);
    if (!next[k].endsWith(words) && next[k].endsWith(escaped)) {
      marker = next[k].length - escaped.length;
      if (into > escaped.indexOf('\\')) into++;
    }
    return Math.min(starts[k] + next[k].length, starts[k] + marker + into);
  };
  return { ...e, start: place(at.start), end: place(at.end) };
}

/**
 * A list command's edit with every numbered list numbered in order from the number it begins at, as the field saves it
 * (the second half of one split in two starts again at 1; two that now touch are one), so the text does not change under
 * the caret once saved.
 * The selection keeps its place in the words.
 */
function numbered(text: string, e: TextEdit | null, plainAs?: RichListType): TextEdit | null {
  if (!e) return null;
  const mid = applyTextEdit(text, e);
  const ls = lines(mid, plainAs);
  let n = 0;
  let last: Line | null = null;
  const were = lines(text, plainAs);
  /** Where a list begins now: its first line's number, unless that line was further down a list the command split. */
  const begins = (l: Line) => {
    const end = e.from + e.insert.length;
    const at = l.from < e.from ? l.from : l.from >= end ? l.from - end + e.to : null;
    const was = at === null ? undefined : were.find((x) => x.from === at);
    return was?.kind === 'ol' && listAround(were, was)[0] !== was ? 1 : firstNumber(l);
  };
  const out = ls.map((l) => {
    if (!l.text.trim()) return { l, text: l.text, marker: l.marker.length, now: l.marker.length };
    if (l.kind !== 'ol') {
      last = null;
      return { l, text: l.text, marker: l.marker.length, now: l.marker.length };
    }
    n = last && last.list === l.list ? n + 1 : begins(l);
    last = l;
    const marker = l.marker.replace(/\d+/, String(n));
    return { l, text: marker + content(l), marker: l.marker.length, now: marker.length };
  });
  const final = out.map((o) => o.text).join('\n');
  if (final === mid) return e;
  const place = (x: number) => {
    let start = 0;
    for (const o of out) {
      if (x <= o.l.to) {
        const at = x - o.l.from;
        return start + (at <= o.marker ? Math.min(at, o.now) : at - o.marker + o.now);
      }
      start += o.text.length + 1;
    }
    return final.length;
  };
  let a = 0;
  while (a < text.length && a < final.length && text[a] === final[a]) a++;
  let b = 0;
  while (b < text.length - a && b < final.length - a && text[text.length - 1 - b] === final[final.length - 1 - b]) b++;
  return { from: a, to: text.length - b, insert: final.slice(a, final.length - b), start: place(e.start), end: place(e.end) };
}

/** A new item after the one the selection is in, with its words selected so typing replaces them. */
export function addItem(at: TextAt, words = 'New item'): TextEdit | null {
  return numbered(at.text, addItemLines(at, words), at.plainAs);
}
function addItemLines(at: TextAt, words: string): TextEdit | null {
  const ls = lines(at.text, at.plainAs);
  const l = lineAt(ls, at.start);
  if (!l.kind) return null;
  const list = listAround(ls, l);
  const i = list.indexOf(l);
  const marker = l.kind === 'ol' ? markerFor('ol', i + 2, l.mark) : l.marker || (at.plainAs ? '' : markerFor(l.kind, 0));
  const items = list.map((x) => x.text);
  items.splice(i + 1, 0, marker + words);
  const next = renumber(items, l.kind, firstNumber(list[0]));
  const e = replaceLines(at.text, ls, list[0].index, list[list.length - 1].index, next, [i + 1, i + 1]);
  return { ...e, start: e.end - words.length };
}

/** The item the selection is in, gone; the caret goes to the end of the item before it, or the start of the next. */
export function removeItem(at: TextAt): TextEdit | null {
  return numbered(at.text, removeItemLines(at), at.plainAs);
}
function removeItemLines(at: TextAt): TextEdit | null {
  const ls = lines(at.text, at.plainAs);
  const l = lineAt(ls, at.start);
  if (!l.kind) return null;
  const list = listAround(ls, l);
  const i = list.indexOf(l);
  const items = list.map((x) => x.text);
  items.splice(i, 1);
  const next = renumber(items, l.kind, firstNumber(list[0]));
  const first = list[0].index;
  const last = list[list.length - 1].index;
  if (!next.length) {
    // The list's only item: the line goes, and so does the line break that kept it apart.
    const from = l.index > 0 ? ls[l.index - 1].to : l.from;
    const to = l.index > 0 ? l.to : Math.min(at.text.length, l.to + 1);
    return { from, to, insert: '', start: from, end: from };
  }
  const e = replaceLines(at.text, ls, first, last, next, [Math.max(0, i - 1), Math.max(0, i - 1)]);
  const caret = i > 0 ? e.end : e.start + (next[0].match(/^\s*(\d+[.)]\s+|[-*+]\s+(\[[ xX]\]\s+)?)/)?.[0].length ?? 0);
  return { ...e, start: caret, end: caret };
}

/** The item the selection is in, swapped with the one before (-1) or after (1) it in the same list. */
export function moveItem(at: TextAt, dir: -1 | 1): TextEdit | null {
  return numbered(at.text, moveItemLines(at, dir), at.plainAs);
}
function moveItemLines(at: TextAt, dir: -1 | 1): TextEdit | null {
  const ls = lines(at.text, at.plainAs);
  const l = lineAt(ls, at.start);
  const list = listAround(ls, l);
  const i = list.indexOf(l);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return null;
  const items = list.map((x) => x.text);
  [items[i], items[j]] = [items[j], items[i]];
  const next = renumber(items, l.kind!, firstNumber(list[0]));
  const e = replaceLines(at.text, ls, list[0].index, list[list.length - 1].index, next, [j, j]);
  // The caret stays at the same place in the item's words.
  const lineStart = e.start;
  const shift = next[j].length - l.text.length;
  const keep = (x: number) => Math.min(lineStart + next[j].length, Math.max(lineStart, lineStart + (x - l.from) + shift));
  return { ...e, start: keep(at.start), end: keep(Math.min(at.end, l.to)) };
}

// ---------------------------------------------------------------------------
// Subheadings and quotes
// ---------------------------------------------------------------------------

/** The blocks a line can be made into besides a paragraph or a list item. */
export type BlockKind = 'h3' | 'h4' | 'blockquote';
const BLOCKS: Record<BlockKind, { marker: string; words: string }> = {
  h3: { marker: '### ', words: 'New heading' },
  h4: { marker: '#### ', words: 'New heading' },
  blockquote: { marker: '> ', words: 'New quote' }
};

const blockOf = (l: Line): BlockKind | null => {
  const m = l.marker.trimStart();
  return m.startsWith('####') ? 'h4' : m.startsWith('###') ? 'h3' : m.startsWith('>') ? 'blockquote' : null;
};

/** The kind of block every selected line is, if they are all the same one. */
export function blockState({ text, start, end, plainAs }: TextAt): BlockKind | null {
  const sel = selectedLines(lines(text, plainAs), start, end).filter((l) => l.text.trim());
  const kinds = new Set(sel.map(blockOf));
  return kinds.size === 1 ? blockOf(sel[0]) : null;
}

/**
 * The selected lines as subheadings or quotes of `kind`, one block each, or, when they already are, as plain lines
 * again (paragraphs, or items in a field that shows plain lines as a list). A line keeps its words, marks and links.
 */
export function toggleBlock(at: TextAt, kind: BlockKind): TextEdit | null {
  return numbered(at.text, toggleBlockLines(at, kind), at.plainAs);
}
function toggleBlockLines(at: TextAt, kind: BlockKind): TextEdit | null {
  const ls = lines(at.text, at.plainAs);
  const sel = selectedLines(ls, at.start, at.end);
  const filled = sel.filter((l) => l.text.trim());
  const filledAt = (i: number) => !!ls[i]?.text.trim();
  const { marker, words } = BLOCKS[kind];
  if (!filled.length) {
    // An empty line starts the block with words selected to type over: a marker alone would be saved as text.
    const l = sel[0];
    const before = (filledAt(l.index - 1) ? '\n' : '') + marker;
    const insert = before + words + (filledAt(l.index + 1) ? '\n' : '');
    const start = l.from + before.length;
    return { from: l.from, to: l.to, insert, start, end: start + words.length };
  }
  const off = filled.every((l) => blockOf(l) === kind);
  const src = sel.slice(sel.indexOf(filled[0]), sel.indexOf(filled[filled.length - 1]) + 1);
  const first = src[0];
  const last = src[src.length - 1];
  // Taken off, a line is what an unmarked one is here: a list item in a field that shows plain lines as a list.
  const item = off ? (at.plainAs ?? null) : null;
  // A line apart from its neighbours has a blank line between them, as the field saves it; two items of one list don't.
  const apart = (x: Line | undefined) => !!x && !!x.text.trim() && !(item && x.kind === item);
  const next = src.map((l, k) => {
    if (!l.text.trim()) return l.text;
    const kept = content(l);
    const gap = k === 0 ? apart(ls[l.index - 1]) : !item && !!src[k - 1].text.trim();
    return (gap ? '\n' : '') + (item ? markerFor(item, 1) + kept : off ? escapeLineStart(kept) : marker + kept);
  });
  const e = replaceLines(at.text, ls, first.index, last.index, next, [0, next.length - 1]);
  if (apart(ls[last.index + 1])) e.insert += '\n';
  // An item back beside its list joins it, without the blank line that kept the block apart.
  const joins = (blank: number, beyond: number) => !!item && ls[blank]?.text === '' && ls[beyond]?.kind === item;
  if (joins(first.index - 1, first.index - 2)) e.from -= 1;
  if (joins(last.index + 1, last.index + 2)) e.to += 1;
  return keepPlace(at, src, next, e);
}

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

/**
 * A link the selection is in or covers, or the words a new link would hold. A link over words with different marks
 * is written as one link each where one label will not read back, touching: `tokens` holds all of them.
 */
export type LinkAt = { kind: 'link'; tokens: LinkToken[]; line: number } | { kind: 'words'; from: number; to: number } | null;

/**
 * Typed destinations as the canvas link field reads them: an email address gets mailto:, a phone number tel: (an
 * address of four dotted numbers stays a web address), and a bare domain https://. Null when it is nothing a link
 * can go to.
 */
export function typedLink(raw: string, pages: RichPages, newTab = false, rel?: readonly string[]): LinkValue | null {
  const text = raw.trim();
  if (!text) return null;
  const href = /^[^\s@/:]+@[^\s@/]+\.[^\s@/]+$/.test(text)
    ? `mailto:${text}`
    : /^\+?\(?\d[\d ().-]{5,}$/.test(text) && !/^\d{1,3}(\.\d{1,3}){3}$/.test(text)
      ? `tel:${text}`
      : /^[a-z0-9-]+(\.[a-z0-9-]+)+([/?#]\S*)?$/i.test(text)
        ? `https://${text}`
        : text;
  return linkFromTarget(href, pages, newTab, rel);
}

export function linkAt({ text, start, end, plainAs }: TextAt, pages: RichPages): LinkAt {
  const ls = lines(text, plainAs);
  const l = lineAt(ls, start);
  // A line break inside a link (a backslash ending a line) is read as the parser reads it: part of the words.
  const tokens = linkTokens(l.text.replace(/\\(?=\n)/g, '\u0000'), (t, n, r) => linkFromTarget(t, pages, n, r));
  const i = tokens.findIndex((t) => start - l.from < t.end && end - l.from > t.start && (start === end ? start - l.from > t.start : true));
  if (i >= 0) {
    // Which marks a link's words carry: one link over words with the same marks is a single token, so neighbouring
    // tokens with the same marks are two links.
    const marks = (t: LinkToken) => l.text.slice(t.labelStart, t.labelEnd).replace(/\\./g, '').replace(/[^*]/g, '');
    // Names compared as they are kept: one spaced differently is the same name.
    const counted = (t: LinkToken) => (t.count ? `count=${eventText(t.count.event)}` : '');
    const same = (a: LinkToken, b: LinkToken, gap: string) =>
      a.target === b.target &&
      a.newTab === b.newTab &&
      a.rel.join() === b.rel.join() &&
      counted(a) === counted(b) &&
      !gap &&
      marks(a) !== marks(b);
    let a = i;
    let b = i;
    while (a > 0 && same(tokens[a - 1], tokens[a], l.text.slice(tokens[a - 1].end, tokens[a].start))) a--;
    while (b < tokens.length - 1 && same(tokens[b + 1], tokens[b], l.text.slice(tokens[b].end, tokens[b + 1].start))) b++;
    return { kind: 'link', tokens: tokens.slice(a, b + 1), line: l.index };
  }
  if (start === end || end > l.to) return null;
  // Words only: never the line's marker, and never the spaces around them.
  let from = Math.max(start, l.from + l.marker.length);
  let to = end;
  while (from < to && /\s/.test(text[from])) from++;
  while (to > from && /\s/.test(text[to - 1])) to--;
  return to > from ? { kind: 'words', from, to } : null;
}

/** A line's blocks with their words and marks, links left out: what a link command must never change. */
function words(line: string, pages: RichPages, plainAs?: RichListType) {
  const strip = (spans: RichSpan[]) => spans.map(({ link: _link, ...rest }) => rest);
  const blocks = parseRichText(line, { markdown: true, link: (t, n, r) => linkFromTarget(t, pages, n, r), plainAs });
  return cleanBlocks(blocks.map((b): RichBlock => mapRuns(b, strip)));
}

/** One edit that replaces part of a line, if it leaves the line's words, marks and blocks as they were. */
function lineEdit(l: Line, from: number, to: number, insert: string, pages: RichPages, plainAs?: RichListType): TextEdit | null {
  const line = l.text.slice(0, from) + insert + l.text.slice(to);
  if (!sameRichText(words(line, pages, plainAs), words(l.text, pages, plainAs))) return null;
  return { from: l.from + from, to: l.from + to, insert, start: l.from + from, end: l.from + from + insert.length };
}

/**
 * The selected words linked to `link`, or the link the selection is in pointed at `link` instead (its words and
 * "new tab" kept). `rel` is what the link says about the site it goes to: without it, a link that is re-pointed keeps
 * its own; either way only a web address has any. `newTab`, when given, is whether the link opens a new tab: without
 * it, a link that is re-pointed keeps its own and a new one opens in the same tab. `count` is how its clicks are
 * counted (null: they are not): without it, a link that is re-pointed keeps its own; either way only a link that can
 * be counted (shared/link-count.ts) is. A string says why it can't be done.
 */
export function setLink(
  at: TextAt,
  pages: RichPages,
  link: LinkValue,
  rel?: readonly LinkRel[],
  newTab?: boolean,
  count?: LinkCount | null
): TextEdit | string {
  const found = linkAt(at, pages);
  if (!found) return 'Select the words to link first.';
  const target = targetToMarkdown(linkToTarget(link, pages));
  const options = (own: boolean, ownRel: LinkRel[], ownCount?: LinkCount) =>
    linkTitle(
      newTab ?? own,
      link.type !== 'url' ? [] : rel ? canonicalRels(rel) : ownRel,
      countable(link.type) ? linkCount(withCount(link, count === undefined ? ownCount : (count ?? undefined))) : undefined
    );
  const ls = lines(at.text, at.plainAs);
  if (found.kind === 'link') {
    const l = ls[found.line];
    const run = found.tokens;
    const insert = run
      .map(
        (t, k) =>
          `${k ? l.text.slice(run[k - 1].end, t.start) : ''}${l.text.slice(t.start, t.labelEnd)}](${target}${options(t.newTab, t.rel, t.count)})`
      )
      .join('');
    return (
      lineEdit(l, run[0].start, run[run.length - 1].end, insert, pages, at.plainAs) ??
      'That link can’t be changed here. Edit its text instead.'
    );
  }
  const l = lineAt(ls, found.from);
  const insert = `[${at.text.slice(found.from, found.to)}](${target}${options(false, [])})`;
  const edit = lineEdit(l, found.from - l.from, found.to - l.from, insert, pages, at.plainAs);
  // The words must be linked and read the same: a selection that cuts through bold or italic would not.
  const linked =
    edit &&
    linkTokens(applyTextEdit(l.text, { ...edit, from: edit.from - l.from, to: edit.to - l.from }), (t, n, r) =>
      linkFromTarget(t, pages, n, r)
    ).some((t) => t.start === found.from - l.from && t.end === found.from - l.from + insert.length);
  return edit && linked ? edit : 'Select words inside one line, without cutting through bold or italic.';
}

/** The link the selection is in, gone: its words stay, with their bold and italic, and so does how the line reads. */
export function removeLink(at: TextAt, pages: RichPages): TextEdit | null {
  const found = linkAt(at, pages);
  if (!found || found.kind !== 'link') return null;
  const l = lines(at.text, at.plainAs)[found.line];
  const run = found.tokens;
  const from = run[0].start;
  const to = run[run.length - 1].end;
  const label = (t: LinkToken) => l.text.slice(t.labelStart, t.labelEnd);
  let insert = run
    .map((t, k) => {
      if (!k) return label(t);
      const gap = l.text.slice(run[k - 1].end, t.start);
      // Marked words that now touch are kept apart, as the field writes them.
      return (!gap && label(run[k - 1]).endsWith('*') && label(t).startsWith('*') ? '\\|' : gap) + label(t);
    })
    .join('');
  // Marked words that now touch marked words beside them are kept apart, as the field writes them.
  if (/\*$/.test(l.text.slice(0, from)) && insert.startsWith('*')) insert = `\\|${insert}`;
  if (insert.endsWith('*') && l.text.slice(to).startsWith('*')) insert = `${insert}\\|`;
  // Words at the start of a paragraph that read as a marker ("### News") stay words.
  if (from === l.marker.length && !l.kind) insert = escapeLineStart(insert);
  return lineEdit(l, from, to, insert, pages, at.plainAs);
}

/** Where a paste lands, and where the caret goes after it: characters no text holds, read as words. */
const PASTE_AT = '\uE000';
const PASTE_END = '\uE001';
const SENTINELS = /[\uE000\uE001]/g;
const hasWords = (run: RichSpan[]) => run.some((sp) => /\S/.test(sp.text.replace(SENTINELS, '')));
/** Any link the text form can write, whatever it goes to. */
const ANY_LINK = (): LinkValue => ({ type: 'url', target: '' });

/**
 * Pasted rich text (#2158) put in place of the selection, as one edit of the field's text. It is placed among the
 * blocks the text holds, never among its characters, so it can't cut through a marker, a mark's stars or a link: one
 * paragraph goes in among the words where it lands, taking on their bold, italic and link (a link of its own going
 * elsewhere gives way, counted in `droppedLinks`); anything more (several blocks, a subheading, a quote, a list)
 * splits the block it lands in, the words on either side staying blocks of that kind. Only the lines the selection is
 * in (with the lists around them) are written again, as the field writes them. Null when the selection is not among
 * words (in a marker, or a link's address), when those lines hold a link the field can't read (a post's link written
 * in an entry's field), or nothing was pasted: the browser's own paste is left to it.
 */
export function pasteEdit(at: TextAt, pasted: RichText, pages: RichPages): { edit: TextEdit; droppedLinks: number } | null {
  const { text, plainAs } = at;
  const words = (bl: RichBlock) => mapRuns(bl, (r) => r.map((sp) => ({ ...sp, text: sp.text.replace(SENTINELS, '') })));
  const own = cleanBlocks(pasted.map(words));
  if (!own.length) return null;
  const resolve = (to: string, n: boolean, r: LinkRel[]) => linkFromTarget(to, pages, n, r);
  const ls = lines(text, plainAs);
  const first = lineAt(ls, Math.min(at.start, at.end));
  const last = lineAt(ls, Math.max(at.start, at.end));
  // The lines written again: those the selection is in, and the lists around them, so their numbers run on.
  // Numbered lists side by side are told apart by the marks after their numbers, so all of them are written together.
  const beside = (l: Line) => {
    if (l.kind !== 'ol') return listAround(ls, l);
    const joins = (x: Line) => x.kind === 'ol' || !x.text.trim();
    const from = ls.slice(0, l.index).findLastIndex((x) => !joins(x)) + 1;
    const to = ls.findIndex((x) => x.index > l.index && !joins(x));
    return ls.slice(from, to < 0 ? ls.length : to).filter((x) => x.text.trim());
  };
  const touched = [first, last, ...beside(first), ...beside(last)];
  const base = Math.min(...touched.map((l) => l.from));
  const old = text.slice(base, Math.max(...touched.map((l) => l.to)));
  let region = old;
  // Items left after a list is parted count from 1, whatever number they had in it ("01." keeps every place as it was).
  const follow = ls.find((l) => l.index > last.index && l.text.trim());
  if (follow?.kind === 'ol' && follow.from < base + old.length && listAround(ls, follow)[0] !== follow) {
    const marker = follow.marker.replace(/\d+/, (n) => '1'.padStart(n.length, '0'));
    region = region.slice(0, follow.from - base) + marker + region.slice(follow.from - base + marker.length);
  }
  // Each line as the parser reads it, a line that goes on after a break included, with its breaks as written or read.
  const logical = lines(region, plainAs).flatMap((l) => [l.text, l.text.replace(/\\\n/g, '\n')]);
  if (/[\uE000\uE001]/.test(region) || logical.some((line) => linkTokens(line, ANY_LINK).length !== linkTokens(line, resolve).length))
    return null;
  const start = Math.min(at.start, at.end) - base;
  const end = Math.max(at.start, at.end) - base;
  const read = (t: string) => mergeLists(parseRichText(t, { markdown: true, link: resolve, plainAs }));
  const withoutMark = (blocks: RichText) =>
    mergeLists(cleanBlocks(blocks.map((bl) => mapRuns(bl, (r) => r.map((sp) => ({ ...sp, text: sp.text.replace(PASTE_AT, '') }))))));
  // A selection that starts or ends inside a link (other than among its words) would take part of it: the browser's.
  for (const l of lines(region, plainAs))
    for (const t of linkTokens(l.text, resolve)) {
      const [a, b] = [l.from + t.start, l.from + t.end];
      const inLabel = start >= l.from + t.labelStart && end <= l.from + t.labelEnd;
      if (start < b && end > a && !inLabel && !(start <= a && end >= b)) return null;
    }
  const marked = read(region.slice(0, start) + PASTE_AT + region.slice(end));
  // Among words: once in the text of a run.
  if (JSON.stringify(marked).split(PASTE_AT).length !== 2) return null;
  const bi = marked.findIndex((bl) => spanRuns(bl).some((run) => run.some((sp) => sp.text.includes(PASTE_AT))));
  const block = marked[bi];
  if (!block || !(isListBlock(block) || 'spans' in block)) return null;
  const runs = spanRuns(block);
  const ri = runs.findIndex((run) => run.some((sp) => sp.text.includes(PASTE_AT)));
  const run = runs[ri];
  // And, unless it fills an empty line or item, the text reads as it did with the mark at either end of the selection
  // (so neither end is in a marker), and as it would with the selection simply deleted.
  const caretAt = Math.min(at.start, at.end);
  const emptyLine =
    start === end && caretAt >= first.from + first.marker.length && !text.slice(first.from + first.marker.length, first.to).trim();
  const original = read(region);
  // At a line's start or end nothing is cut; within a line, the mark must read as words where it is.
  const edges = lines(region, plainAs).flatMap((l) => [l.from, l.to]);
  const holds = (x: number) =>
    edges.includes(x) || sameRichText(withoutMark(read(region.slice(0, x) + PASTE_AT + region.slice(x))), original);
  if (!emptyLine && (!holds(start) || !holds(end) || !sameRichText(withoutMark(marked), read(region.slice(0, start) + region.slice(end)))))
    return null;
  // Nor in a marker, nor just before the marker of a line whose words would then join the line the selection starts in.
  const inMarker = (l: Line, x: number) => x > l.from && x < l.from + l.marker.length;
  const caretEnd = Math.max(at.start, at.end);
  if (
    inMarker(first, caretAt) ||
    inMarker(last, caretEnd) ||
    (last !== first && last.marker && caretEnd === last.from && text.slice(caretEnd + last.marker.length, last.to).trim())
  )
    return null;
  const si = run.findIndex((sp) => sp.text.includes(PASTE_AT));
  const into = run[si];
  const cut = into.text.indexOf(PASTE_AT);
  const left = [...run.slice(0, si), { ...into, text: into.text.slice(0, cut) }];
  const right = [{ ...into, text: into.text.slice(cut + 1) }, ...run.slice(si + 1)];
  /** The block with its run `ri` (a list's item, or a text block's words) replaced by `next`, null for none left. */
  const withRun = (next: RichSpan[], keep: 'before' | 'after' | 'all'): RichBlock | null => {
    if (isListBlock(block)) {
      const items =
        keep === 'before'
          ? [...block.items.slice(0, ri), ...(hasWords(next) ? [next] : [])]
          : keep === 'after'
            ? [...(hasWords(next) ? [next] : []), ...block.items.slice(ri + 1)]
            : block.items.map((it, k) => (k === ri ? next : it));
      return items.length ? { ...block, items } : null;
    }
    return hasWords(next) ? ({ ...block, spans: next } as RichBlock) : null;
  };
  let droppedLinks = 0;
  let pieces: Array<RichBlock | null>;
  const only = own[0];
  if (own.length === 1 && only.type === 'p') {
    // Among the words where it lands, with their marks and link.
    const inserted = only.spans.map((sp): RichSpan => {
      const out: RichSpan = { ...sp };
      if (into.strong) out.strong = true;
      if (into.em) out.em = true;
      if (into.link) {
        if (sp.link && linkToTarget(sp.link, pages) !== linkToTarget(into.link, pages)) droppedLinks++;
        out.link = into.link;
      }
      return out;
    });
    right[0] = { ...right[0], text: PASTE_END + right[0].text };
    pieces = [withRun([...left, ...inserted, ...right], 'all')];
  } else {
    // A line break alone on either side has nowhere to go as a block of its own: the browser's paste keeps it.
    if ([left, right].some((r) => !hasWords(r) && r.some((sp) => sp.text.includes('\n')))) return null;
    // The caret after the last of what was pasted.
    const k = own.length - 1;
    own[k] = mapRuns(own[k], (r) => [...r]);
    const tail = spanRuns(own[k]).at(-1);
    if (!tail?.length) return null;
    tail.push({ text: PASTE_END });
    const before = withRun(left, 'before');
    const after = withRun(right, 'after');
    // The list it goes in keeps the number it begins at: its items, and a list pasted among them, count on from it.
    if (isListBlock(block)) {
      const first = own[0];
      const joins = isListBlock(first) && first.type === block.type;
      if (joins) {
        const { start: _start, ...list } = first;
        own[0] = !before && block.start !== undefined ? { ...list, start: block.start } : list;
      }
      if (after && isListBlock(after) && (before || joins)) delete after.start;
    }
    pieces = [before, ...own, after];
  }
  const blocks = mergeLists(
    cleanBlocks([...marked.slice(0, bi), ...pieces.filter((bl): bl is RichBlock => !!bl), ...marked.slice(bi + 1)])
  );
  const written = richTextToMarkdown(blocks, pages, plainAs);
  const next = richTextToMarkdown(mergeLists(cleanBlocks(blocks.map(words))), pages, plainAs);
  const ended = written.indexOf(PASTE_END);
  if (ended < 0) return null;
  // The caret where the mark was: words before it or after it may have been escaped, or their marks joined, without it.
  const before = written.slice(0, ended);
  const after = written.slice(ended + PASTE_END.length);
  let head = 0;
  while (head < before.length && before[head] === next[head]) head++;
  let foot = 0;
  while (foot < after.length && foot < next.length && after[after.length - 1 - foot] === next[next.length - 1 - foot]) foot++;
  // What lies between is the pasted words with an escape the mark kept off their line's start, or an escape that
  // belongs to the words after the caret: the caret goes before that one.
  const gap = next.slice(head, next.length - foot);
  const caret = Math.min(next.length, /^\\+$/.test(gap) ? head : Math.max(head, next.length - foot));
  // One edit of the part that changed.
  let from = 0;
  while (from < caret && from < old.length && old[from] === next[from]) from++;
  let same = 0;
  while (same < old.length - from && same < next.length - caret && old[old.length - 1 - same] === next[next.length - 1 - same]) same++;
  return {
    edit: {
      from: base + from,
      to: base + old.length - same,
      insert: next.slice(from, next.length - same),
      start: base + caret,
      end: base + caret
    },
    droppedLinks
  };
}

/** The text with an edit applied. */
export const applyTextEdit = (text: string, e: TextEdit) => text.slice(0, e.from) + e.insert + text.slice(e.to);
