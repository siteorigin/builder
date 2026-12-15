import { ListNumbers } from '../list-starts';
import { TEXT_MAX, type EditorialLink, type EditorialRichText, type EditorialRun } from './content';

/**
 * Runs of text as the protocol holds them (content.ts, RUN_SCHEMA): spans one after another, each with its own marks
 * (strong, em, code) and perhaps a link. The writer's rich text editor keeps its words in this model and only draws
 * them on the page, so what it sends is always this shape, whatever the browser did to its editable elements. Pure
 * functions, no DOM: offsets count UTF-16 code units of the run's text, as the browser's selection does.
 */

export type Span = EditorialRun[number];
export type Mark = 'strong' | 'em' | 'code';
export type Block = EditorialRichText[number];

const MARKS: readonly Mark[] = ['strong', 'em', 'code'];

/** A span's formatting without its text, nor the place in the text that it is. */
function format(span: Span): Omit<Span, 'text' | 'id'> {
  const { text: _text, id: _id, ...rest } = span;
  return rest;
}

function sameFormat(a: Span, b: Span): boolean {
  return MARKS.every((m) => !!a[m] === !!b[m]) && JSON.stringify(a.link ?? null) === JSON.stringify(b.link ?? null);
}

/** A span with only the marks it has: no `false`, and no undefined link or ID, as the schema's strict objects want. */
function clean(span: Span): Span {
  const out: Span = { text: span.text };
  for (const m of MARKS) if (span[m]) out[m] = true;
  if (span.id) out.id = span.id;
  if (span.link) out.link = span.link;
  return out;
}

/** The run's text. */
export const runText = (run: EditorialRun): string => run.map((s) => s.text).join('');

/**
 * The same run with empty spans gone and neighbours of the same formatting joined, no span longer than the protocol
 * takes (TEXT_MAX): a longer stretch is held as several spans of the same formatting. A place links go to (a span's
 * `id`) begins a span of its own, and one whose words are gone is the next words' (as shared/richtext.ts keeps it).
 */
export function normalizeRun(run: EditorialRun): EditorialRun {
  const out: Span[] = [];
  let place: string | undefined;
  for (const span of run) {
    let text = span.text;
    place = span.id ?? place;
    // How much of `text` fits in `limit`, never cutting between the halves of a character beyond the BMP.
    const fits = (limit: number) => {
      const cut = Math.min(text.length, limit);
      return cut > 0 && cut < text.length && /[\uDC00-\uDFFF]/.test(text[cut]) ? cut - 1 : cut;
    };
    while (text) {
      const last = out[out.length - 1];
      const room = last && !place && sameFormat(last, span) ? TEXT_MAX - last.text.length : 0;
      const joined = room > 0 ? fits(room) : 0;
      if (joined > 0) {
        last.text += text.slice(0, joined);
        text = text.slice(joined);
        continue;
      }
      const cut = fits(TEXT_MAX);
      out.push(clean({ ...span, id: place, text: text.slice(0, cut) }));
      place = undefined;
      text = text.slice(cut);
    }
  }
  return out;
}

/** The run cut at `at`: the part before and the part after, each with its formatting. */
export function splitRun(run: EditorialRun, at: number): [EditorialRun, EditorialRun] {
  const before: Span[] = [];
  const after: Span[] = [];
  let pos = 0;
  for (const span of run) {
    const end = pos + span.text.length;
    if (end <= at) before.push(span);
    else if (pos >= at) after.push(span);
    else {
      before.push({ ...span, text: span.text.slice(0, at - pos) });
      after.push({ ...span, id: undefined, text: span.text.slice(at - pos) });
    }
    pos = end;
  }
  return [normalizeRun(before), normalizeRun(after)];
}

/** The part of the run between two offsets. */
export function sliceRun(run: EditorialRun, start: number, end: number): EditorialRun {
  return splitRun(splitRun(run, end)[0], start)[1];
}

/** Two runs one after the other. */
export const joinRuns = (a: EditorialRun, b: EditorialRun): EditorialRun => normalizeRun([...a, ...b]);

/** Change the formatting of the text between two offsets. */
function reformat(run: EditorialRun, start: number, end: number, change: (span: Span) => Span): EditorialRun {
  if (start >= end) return normalizeRun(run);
  const [head, rest] = splitRun(run, start);
  const [middle, tail] = splitRun(rest, end - start);
  return normalizeRun([...head, ...middle.map((s) => clean(change(s))), ...tail]);
}

/** Whether every character between two offsets has `mark` (false for an empty range). */
export function hasMark(run: EditorialRun, start: number, end: number, mark: Mark): boolean {
  const part = sliceRun(run, start, end);
  return part.length > 0 && part.every((s) => !!s[mark]);
}

/** Turn `mark` on or off for the text between two offsets. */
export function setMark(run: EditorialRun, start: number, end: number, mark: Mark, on: boolean): EditorialRun {
  return reformat(run, start, end, (s) => ({ ...s, [mark]: on }));
}

/** Toggle `mark` for the text between two offsets: off when all of it has the mark, on otherwise. */
export function toggleMark(run: EditorialRun, start: number, end: number, mark: Mark): EditorialRun {
  return setMark(run, start, end, mark, !hasMark(run, start, end, mark));
}

/** Link the text between two offsets, or unlink it when `link` is null. */
export function setLink(run: EditorialRun, start: number, end: number, link: EditorialLink | null): EditorialRun {
  return reformat(run, start, end, (s) => {
    const next = { ...s };
    if (link) next.link = link;
    else delete next.link;
    return next;
  });
}

/**
 * The link at a selection: the first character's, or at a caret the link of the character after it, else of the one
 * before it (a caret just past a link's last word is still at that link).
 */
export function linkAt(run: EditorialRun, start: number, end: number): EditorialLink | null {
  if (start !== end) return sliceRun(run, start, end)[0]?.link ?? null;
  return sliceRun(run, start, start + 1)[0]?.link ?? sliceRun(run, Math.max(start - 1, 0), start)[0]?.link ?? null;
}

/**
 * The link at a selection or caret, as linkAt finds it, and the text it covers: for a selection, the selection; at a
 * caret, the whole link, across every neighbouring span with the same link whatever its marks. Null with no link.
 */
export function linkRange(run: EditorialRun, start: number, end: number): { link: EditorialLink; start: number; end: number } | null {
  const link = linkAt(run, start, end);
  if (!link) return null;
  if (start !== end) return { link, start, end };
  // The character linkAt took the link from: the one after the caret if it is linked, else the one before.
  const at = sliceRun(run, start, start + 1)[0]?.link ? start : start - 1;
  const bounds: [number, number][] = [];
  let pos = 0;
  for (const span of run) bounds.push([pos, (pos += span.text.length)]);
  const k = bounds.findIndex(([a, b]) => at >= a && at < b);
  const same = (i: number) => JSON.stringify(run[i].link ?? null) === JSON.stringify(link);
  let first = k;
  let last = k;
  while (first > 0 && same(first - 1)) first--;
  while (last < run.length - 1 && same(last + 1)) last++;
  return { link, start: bounds[first][0], end: bounds[last][1] };
}

/**
 * Put `text` in place of the text between two offsets, in the formatting of what it replaces (or of the character
 * before it): what typing or pasting over a selection does. Returns the run and the offset after the new text.
 */
export function insertText(run: EditorialRun, start: number, end: number, text: string): [EditorialRun, number] {
  const [head, rest] = splitRun(run, start);
  const [gone, tail] = splitRun(rest, end - start);
  const source = sliceRun(run, start, Math.max(end, start + 1))[0] ?? head[head.length - 1];
  const span: Span = source ? { ...format(source), text } : { text };
  // A place links go to that begins in what is replaced is the new text's, or the words' after it.
  const places = gone.flatMap((s) => (s.id ? [{ text: '', id: s.id }] : []));
  return [normalizeRun([...head, ...places, span, ...tail]), start + text.length];
}

/** A run of plain text. */
export const plainRun = (text: string): EditorialRun => (text ? [{ text }] : []);

/** The kinds of block whose content is one run of text. */
export const TEXT_TYPES = ['p', 'h2', 'h3', 'h4', 'blockquote'] as const;
export type TextType = (typeof TEXT_TYPES)[number];
export const LIST_TYPES = ['ul', 'ol', 'check'] as const;
export type ListType = (typeof LIST_TYPES)[number];
export const isTextType = (t: string): t is TextType => (TEXT_TYPES as readonly string[]).includes(t);
export const isListType = (t: string): t is ListType => (LIST_TYPES as readonly string[]).includes(t);

/** The runs a block holds, in reading order: its text, its items, or its cells row by row. */
export function blockRuns(block: Block): EditorialRun[] {
  switch (block.type) {
    case 'p':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'blockquote':
    case 'pre':
      return [block.spans];
    case 'ul':
    case 'ol':
    case 'check':
      return block.items;
    case 'table':
      return block.rows.flat();
    default:
      return [];
  }
}

/**
 * A block turned into another kind, keeping its words: a text block's run becomes a list's one item, a list's items
 * become text blocks, code keeps only the text. Returns the blocks it becomes (a list may become several).
 */
export function convertBlock(block: Block, to: TextType | ListType | 'pre'): Block[] {
  let runs: EditorialRun[];
  if (block.type === 'pre') runs = runText(block.spans).split('\n').map(plainRun);
  else if (block.type === 'table')
    runs = block.rows.map((row) =>
      row.reduce<EditorialRun>(
        (line, cell) => (line.length && cell.length ? joinRuns(joinRuns(line, plainRun(' ')), cell) : joinRuns(line, cell)),
        []
      )
    );
  else runs = blockRuns(block);
  if (!runs.length) runs = [[]];
  if (to === 'pre') return [{ type: 'pre', spans: plainRun(runs.map(runText).join('\n')) }];
  if (isListType(to)) {
    const depth = 'depth' in block ? block.depth : undefined;
    const start = to === 'ol' && 'start' in block ? block.start : undefined;
    return [{ type: to, items: runs, ...(depth ? { depth } : {}), ...(start !== undefined ? { start } : {}) }];
  }
  // A heading at another level is the same place for links to go to.
  const id = 'id' in block && /^h[234]$/.test(to) ? block.id : undefined;
  return runs.map((spans) => ({ type: to, spans, ...(id ? { id } : {}) }));
}

/** The number each numbered list among `blocks` shows first, as it begins there or goes on from the one it resumes. */
export function listNumbers(blocks: readonly Block[]): Map<Block, number> {
  const numbers = new ListNumbers();
  const out = new Map<Block, number>();
  for (const b of blocks) {
    if (!('items' in b)) numbers.reset();
    else {
      const first = numbers.add(b);
      if (b.type === 'ol') out.set(b, first);
    }
  }
  return out;
}

/**
 * The same blocks with each run normalized and neighbouring lists of the same kind and depth joined into one (one that
 * begins at its own number stays apart).
 */
export function normalizeBlocks(blocks: EditorialRichText): EditorialRichText {
  const out: Block[] = [];
  for (const block of blocks) {
    const last = out[out.length - 1];
    if (
      last &&
      isListType(block.type) &&
      last.type === block.type &&
      'items' in last &&
      'items' in block &&
      (last.depth ?? 1) === (block.depth ?? 1) &&
      block.start === undefined
    ) {
      last.items = [...last.items, ...block.items.map(normalizeRun)];
      continue;
    }
    if ('spans' in block) out.push({ ...block, spans: block.type === 'pre' ? block.spans : normalizeRun(block.spans) });
    else if ('items' in block) out.push({ ...block, items: block.items.map(normalizeRun) });
    else if (block.type === 'table') out.push({ ...block, rows: block.rows.map((row) => row.map(normalizeRun)) });
    else out.push(block);
  }
  return out;
}

/**
 * Rich text as the editor hands it over: normalized, without its empty paragraphs, headings and quotes, and without
 * empty list items (a list left with none goes too).
 */
export function cleanRichText(blocks: EditorialRichText): EditorialRichText {
  const out: Block[] = [];
  for (const block of normalizeBlocks(structuredClone(blocks))) {
    if (isTextType(block.type) && 'spans' in block && !runText(block.spans).trim()) continue;
    if ('items' in block) {
      const items = block.items.filter((i) => runText(i).trim());
      if (items.length) out.push({ ...block, items });
      continue;
    }
    out.push(block);
  }
  return out;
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
