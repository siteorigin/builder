import { linkFromTarget, linkTokens, type RichListType, type RichPages } from '@shared/richtext';

/**
 * A rich text field's text form read for drawing, with every character's place kept: which characters are the words
 * the page shows, and which are the field's own writing of them (the stars round bold and italic, a link's brackets
 * and destination, a list's dash, a subheading's hashes, an escaping backslash). The field draws the words as the page
 * does and the writing faintly over its textarea, and only the words when it is read rather than edited, so a click on
 * a word still finds its place in the text.
 */

/** A run of stars round marked words, and the same run closing them: `*italic*`, `**bold**`, `***both***`. */
export interface StarSpan {
  open: number;
  close: number;
  run: number;
}
/**
 * The marked spans in `text`, which starts at `base` in the field, those inside them included (*italic* inside
 * **bold**), read as the parser reads them (markSpans).
 */
export function starSpans(text: string, base: number): StarSpan[] {
  return markSpans(text).map((sp) => ({ ...sp, open: sp.open + base, close: sp.close + base }));
}

/**
 * The bold and italic spans of a line as the parser reads them (shared/richtext parseInline and findClose): a run of one
 * to three stars before a word opens a mark, closed by the same run after a word, or by a run of three that also
 * closes a mark opened inside it (`**Open *today***`). Escapes and link destinations are already blanked in `text`.
 */
function markSpans(text: string, from = 0, to = text.length, depth = 0): StarSpan[] {
  const out: StarSpan[] = [];
  // A run with no closer from here has none later either, so long text stays linear.
  const unclosed = new Set<number>();
  for (let i = from; i < to;) {
    if (text[i] !== '*') {
      i++;
      continue;
    }
    let end = i;
    while (end < to && text[end] === '*') end++;
    const run = end - i;
    const canOpen = depth < 4 && run <= 3 && end < to && !/\s/.test(text[end]) && !unclosed.has(run);
    const close = canOpen ? closeOf(text, end, to, run) : -1;
    if (close < 0) {
      if (canOpen) unclosed.add(run);
      i = end;
      continue;
    }
    out.push({ open: i, close, run }, ...markSpans(text, end, close, depth + 1));
    i = close + run;
  }
  return out;
}

/** Where a run of `n` stars opened at `from` closes, before `to`, or -1 (shared/richtext findClose). */
function closeOf(text: string, from: number, to: number, n: number): number {
  let stars = 0;
  for (let i = from; i < to;) {
    if (text[i] !== '*') {
      i++;
      continue;
    }
    let end = i;
    while (end < to && text[end] === '*') end++;
    const run = end - i;
    if (i > from && !/\s/.test(text[i - 1])) {
      if (run === n) return i;
      if (run === 3 && n < 3) {
        const inner = 3 - n;
        return stars % (2 * inner) === inner ? end - n : i;
      }
    }
    stars += run;
    i = end;
  }
  return -1;
}

/** What a run of characters is: the words, or the field's writing of their formatting. */
export type PaintKind =
  /** Words the page shows. */
  | 'text'
  /** Stars round bold or italic words, or a link's opening bracket. */
  | 'mark'
  /** A link's closing bracket and where it goes: `](/about/)`. */
  | 'dest'
  /** What makes a line a list item, subheading or quote: `- `, `1. `, `### `, `> `. */
  | 'prefix'
  /** A backslash that keeps the character after it as written, or ends a line that goes on after a break. */
  | 'escape';

export interface PaintRun {
  from: number;
  to: number;
  kind: PaintKind;
  bold?: boolean;
  italic?: boolean;
  /** Where the words go, as written, when they are a link's. */
  link?: string;
}

export type PaintBlock = 'p' | 'h3' | 'h4' | 'blockquote' | RichListType;

export interface PaintLine {
  from: number;
  to: number;
  block: PaintBlock;
  /** A numbered item's number as written ("3."). */
  number?: string;
  /** A checklist item that is ticked. */
  checked?: boolean;
  runs: PaintRun[];
  /** The line goes on in the next after a line break (it ends in a backslash): the next one is part of this block. */
  goesOn: boolean;
  /** The line is the rest of the block above, after a line break. */
  rest: boolean;
}

const ESCAPABLE = '\\*[]#>+-.)`|';
/** A heading's ID after its words (shared/richtext HEADING_ID_TEXT). */
const HEADING_ID = /[^\S\n]+\{#([A-Za-z][\w-]{0,60})\}$/;
const MARKERS: Array<{ re: RegExp; block: PaintBlock }> = [
  { re: /^####[^\S\n]+/, block: 'h4' },
  { re: /^###[^\S\n]+/, block: 'h3' },
  { re: /^>(?![^\S\n]*$)[^\S\n]?/, block: 'blockquote' },
  { re: /^[-*+][^\S\n]+\[[ xX]\][^\S\n]+/, block: 'check' },
  { re: /^[-*+][^\S\n]+/, block: 'ul' },
  { re: /^\d+[.)][^\S\n]+/, block: 'ol' }
];
/** A line ending in an odd run of backslashes goes on in the next, after a line break (shared/richtext BREAK_AT_END). */
const BREAK_AT_END = /(?:^|[^\\])(?:\\\\)*\\$/;

interface Char {
  kind: PaintKind;
  bold: boolean;
  italic: boolean;
  link?: string;
}

/**
 * A link or a marked span, by where its writing starts (`from`), its words start (`open`) and end (`close`), and its
 * writing ends (`to`): `[how we work](/about/)`, `**deliberately small**`.
 */
export interface PaintGroup {
  from: number;
  open: number;
  close: number;
  to: number;
}

/** What each character of a block's inline text is, and the links and marked spans in it, by index in `body`. */
function classify(body: string, pages: RichPages): { chars: Char[]; groups: PaintGroup[] } {
  // One record per UTF-16 unit, as the textarea, the parser and every offset here count (an emoji is two).
  const chars: Char[] = Array.from({ length: body.length }, () => ({ kind: 'text' as PaintKind, bold: false, italic: false }));
  const groups: PaintGroup[] = [];
  const tokens = linkTokens(body, (t, n, r) => linkFromTarget(t, pages, n, r));
  // Hidden from the star reading: link destinations, and escaped characters, which are never a mark.
  const masked = body.split('');
  for (const t of tokens) {
    groups.push({ from: t.start, open: t.labelStart, close: t.labelEnd, to: t.end });
    chars[t.start].kind = 'mark';
    for (let i = t.labelStart; i < t.labelEnd; i++) chars[i].link = t.target;
    for (let i = t.labelEnd; i < t.end; i++) {
      chars[i].kind = 'dest';
      masked[i] = '\u0000';
    }
  }
  for (let i = 0; i < body.length; i++) {
    if (chars[i].kind !== 'text') continue;
    if (body[i] === '\\' && i + 1 < body.length && ESCAPABLE.includes(body[i + 1]) && chars[i + 1].kind === 'text') {
      chars[i].kind = 'escape';
      // `\|` joins two runs the field wrote apart: the page shows neither character.
      if (body[i + 1] === '|') chars[i + 1].kind = 'escape';
      masked[i] = masked[i + 1] = '\u0000';
      i++;
    }
  }
  for (const sp of markSpans(masked.join(''))) {
    groups.push({ from: sp.open, open: sp.open + sp.run, close: sp.close, to: sp.close + sp.run });
    for (let i = sp.open; i < sp.open + sp.run; i++) chars[i].kind = 'mark';
    for (let i = sp.close; i < sp.close + sp.run; i++) chars[i].kind = 'mark';
    for (let i = sp.open + sp.run; i < sp.close; i++) {
      if (sp.run >= 2) chars[i].bold = true;
      if (sp.run !== 2) chars[i].italic = true;
    }
  }
  return { chars, groups };
}

/** A line's inline text, by its place in the field: the block it belongs to is read as one. */
interface Piece {
  line: PaintLine;
  from: number;
  to: number;
  /** What follows the inline text on the line: a break's backslash, a heading's ID. */
  tail: PaintRun[];
}

/** The field's text read for drawing: its lines, and the links and marked spans in it. */
export interface PaintText {
  lines: PaintLine[];
  groups: PaintGroup[];
}

/**
 * The lines of a rich text field's text form, as the parser reads them (shared/richtext parseRichText): each line a
 * block of its own unless the one above goes on after a break, and a block's inline text read as one, across its
 * breaks; a plain line is a paragraph, or an item of `plainAs`.
 */
export function paintText(text: string, pages: RichPages, plainAs?: RichListType): PaintText {
  const lines: PaintLine[] = [];
  const groups: PaintGroup[] = [];
  const pending: Piece[] = [];
  /** Read the open block's inline text as one, and give each of its lines its runs. */
  const flush = () => {
    if (!pending.length) return;
    let body = '';
    const pos: number[] = [];
    pending.forEach((p, k) => {
      if (k) {
        body += '\n';
        pos.push(-1);
      }
      body += text.slice(p.from, p.to);
      for (let i = p.from; i < p.to; i++) pos.push(i);
    });
    // A subheading's ID after its words (`### Services {#services}`) is where links land, not words the page shows.
    const block = pending[0].line.block;
    const named = block === 'h3' || block === 'h4' ? HEADING_ID.exec(body.trimEnd()) : null;
    const words = named ? body.slice(0, named.index) : body;
    const { chars, groups: found } = classify(words, pages);
    while (chars.length < body.length) chars.push({ kind: 'prefix', bold: false, italic: false });
    const endOf = (i: number) => {
      let j = i - 1;
      while (j > 0 && pos[j] < 0) j--;
      return pos[j] + 1;
    };
    for (const g of found)
      if (pos[g.from] >= 0 && pos[g.open] >= 0)
        groups.push({ from: pos[g.from], open: pos[g.open], close: endOf(g.close), to: endOf(g.to) });
    for (const p of pending) {
      const runs: PaintRun[] = [];
      chars.forEach((c, i) => {
        const at = pos[i];
        if (at < p.from || at >= p.to) return;
        const last = runs[runs.length - 1];
        if (last && last.to === at && last.kind === c.kind && !!last.bold === c.bold && !!last.italic === c.italic && last.link === c.link)
          last.to++;
        else
          runs.push({
            from: at,
            to: at + 1,
            kind: c.kind,
            ...(c.bold ? { bold: true } : {}),
            ...(c.italic ? { italic: true } : {}),
            ...(c.link !== undefined ? { link: c.link } : {})
          });
      });
      p.line.runs.push(...runs, ...p.tail);
    }
    pending.length = 0;
  };
  let at = 0;
  let open: PaintLine | null = null;
  for (const raw of text.split('\n')) {
    const from = at;
    const to = at + raw.length;
    at = to + 1;
    const lead = raw.length - raw.trimStart().length;
    const trimmed = raw.trimEnd();
    const goesOn = BREAK_AT_END.test(trimmed);
    const runs: PaintRun[] = [];
    if (lead) runs.push({ from, to: from + lead, kind: 'prefix' });
    let block: PaintBlock = open ? open.block : (plainAs ?? 'p');
    let number: string | undefined;
    let checked: boolean | undefined;
    let bodyFrom = from + lead;
    const line = raw.slice(lead);
    if (!open && line.startsWith('\\|')) {
      block = 'p';
      runs.push({ from: bodyFrom, to: bodyFrom + 2, kind: 'prefix' });
      bodyFrom += 2;
    } else if (!open) {
      const m = MARKERS.find((k) => k.re.test(line));
      if (m) {
        const marker = m.re.exec(line)![0];
        block = m.block;
        if (block === 'ol') number = marker.trim();
        if (block === 'check') checked = /\[[xX]\]/.test(marker);
        runs.push({ from: bodyFrom, to: bodyFrom + marker.length, kind: 'prefix' });
        bodyFrom += marker.length;
      }
    }
    // A line that goes on ends in its backslash, and any spaces after it, which the page never shows.
    const bodyTo = Math.max(bodyFrom, goesOn ? from + trimmed.length - 1 : to);
    const tail: PaintRun[] = [];
    if (goesOn) {
      tail.push({ from: bodyTo, to: bodyTo + 1, kind: 'escape' });
      if (to > bodyTo + 1) tail.push({ from: bodyTo + 1, to, kind: 'prefix' });
    }
    const made: PaintLine = {
      from,
      to,
      block,
      runs,
      goesOn,
      rest: !!open,
      ...(number ? { number } : {}),
      ...(checked !== undefined ? { checked } : {})
    };
    lines.push(made);
    if (!open) flush();
    pending.push({ line: made, from: bodyFrom, to: bodyTo, tail });
    open = goesOn ? (open ?? made) : null;
  }
  flush();
  return { lines, groups };
}

/**
 * A selection made on the words as they read, as the text holds it: the same words, never more. Where it ends at the
 * edge of a link's or a mark's words and runs on outside it, it takes that edge's writing too (`Read [how we work](/about/)`,
 * not `Read [how we work`), so typing over a whole link or phrase never leaves half its writing behind. A selection
 * within the words, or through the middle of them, keeps exactly the words selected.
 */
export function wholeSelection(groups: PaintGroup[], start: number, end: number): [number, number] {
  if (start === end) return [start, end];
  for (let changed = true; changed;) {
    changed = false;
    for (const g of groups) {
      // Run on from before the words to their end: the closing writing goes with them.
      if (end === g.close && start < g.open && g.to > end) {
        end = g.to;
        changed = true;
      }
      // Run on from their start to after them: the opening writing goes with them.
      if (start === g.open && end > g.close && g.from < start) {
        start = g.from;
        changed = true;
      }
    }
  }
  return [start, end];
}
