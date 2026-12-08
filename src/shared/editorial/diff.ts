import type { Brief, CopyField, DocumentPageBrief, EntryBrief, EntryDraft, PageCopyBrief, SubmissionBody } from './briefs';
import { canonicalJson } from './bytes';
import {
  creditKey,
  type EditorialLink,
  type EditorialRichText,
  type EditorialRun,
  type FieldDescriptor,
  type ImageRef,
  type ImageSource
} from './content';
import { describeLink, runText, type Block } from './runs';

/**
 * What an Editor reads when reviewing a revision: the content it proposes beside what it started from (the brief's
 * own snapshot, or a revision the Editor reviewed before), field by field and block by block, with the words added
 * and removed marked. Nothing here touches the page; review-view.ts draws it.
 *
 * Pictures are compared by what they show: a library picture by its asset, an attached photo by its file's digest,
 * so a photo kept under the same attachment ID across revisions is the same only when its bytes are.
 */

// ---- Words ----

/** One stretch of compared text: kept, added or removed. */
export interface TextOp {
  op: 'same' | 'add' | 'del';
  text: string;
}

/** Words, runs of white space, and each other character on its own, so a changed comma does not mark its word. */
const TOKEN = /\s+|[^\s\p{P}\p{S}]+(?:['’][^\s\p{P}\p{S}]+)*|./gsu;
const tokens = (text: string): string[] => text.match(TOKEN) ?? [];

/** How many edits a comparison looks for before it calls two texts simply different: it bounds the work on a phone. */
const MAX_EDITS = 1500;

type Step = { op: 'same' | 'add' | 'del'; a: number; b: number };

/**
 * The shortest edit from `a` to `b` (Myers' O(ND) difference), as steps over their indices, or null when it would
 * take more than `maxEdits` edits. Common ends are matched first, so a change in a long text costs only its middle.
 */
export function diffSequence(a: readonly string[], b: readonly string[], maxEdits = MAX_EDITS): Step[] | null {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const middle = shortestEdit(a, b, start, endA, start, endB, maxEdits);
  if (!middle) return null;
  const steps: Step[] = [];
  for (let i = 0; i < start; i++) steps.push({ op: 'same', a: i, b: i });
  // One at a time: a long middle spread into one call would pass the browser's limit on arguments.
  for (const step of middle) steps.push(step);
  for (let i = 0; endA + i < a.length; i++) steps.push({ op: 'same', a: endA + i, b: endB + i });
  return steps;
}

function shortestEdit(
  a: readonly string[],
  b: readonly string[],
  a0: number,
  a1: number,
  b0: number,
  b1: number,
  maxEdits: number
): Step[] | null {
  const n = a1 - a0;
  const m = b1 - b0;
  // Only adding or only removing takes as many edits as there are tokens: as bounded as any other comparison.
  if ((!n || !m) && n + m > maxEdits) return null;
  if (!n) return Array.from({ length: m }, (_, j) => ({ op: 'add' as const, a: a0, b: b0 + j }));
  if (!m) return Array.from({ length: n }, (_, i) => ({ op: 'del' as const, a: a0 + i, b: b0 }));
  const max = n + m;
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  // After each round d, the furthest x reached on each diagonal -d..d: what the walk back reads.
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    if (d > maxEdits) return null;
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[a0 + x] === b[b0 + y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        trace.push(v.slice(off - d, off + d + 1));
        return walkBack(trace, a0, b0, n, m);
      }
    }
    trace.push(v.slice(off - d, off + d + 1));
  }
  return null;
}

function walkBack(trace: Int32Array[], a0: number, b0: number, n: number, m: number): Step[] {
  const steps: Step[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d > 0; d--) {
    const prev = trace[d - 1];
    const at = (k: number) => prev[k + d - 1];
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      steps.push({ op: 'same', a: a0 + x - 1, b: b0 + y - 1 });
      x--;
      y--;
    }
    if (x === prevX) {
      steps.push({ op: 'add', a: a0 + x, b: b0 + y - 1 });
      y--;
    } else {
      steps.push({ op: 'del', a: a0 + x - 1, b: b0 + y });
      x--;
    }
  }
  while (x > 0 && y > 0) {
    steps.push({ op: 'same', a: a0 + x - 1, b: b0 + y - 1 });
    x--;
    y--;
  }
  return steps.reverse();
}

/**
 * Two texts compared word by word: what both keep, and in each changed stretch what was removed before what was
 * added. A space kept between two changes joins them into one, so a rewritten phrase reads as one change. Texts too
 * different to compare in reasonable time read as one removed and one added.
 */
export function diffText(before: string, after: string): TextOp[] {
  if (before === after) return before ? [{ op: 'same', text: before }] : [];
  const a = tokens(before);
  const b = tokens(after);
  const steps = diffSequence(a, b);
  if (!steps) return [...(before ? [{ op: 'del' as const, text: before }] : []), ...(after ? [{ op: 'add' as const, text: after }] : [])];
  // Kept stretches and changes, in order.
  type Piece = { same: string } | { del: string; add: string };
  const pieces: Piece[] = [];
  for (const s of steps) {
    const last = pieces[pieces.length - 1];
    if (s.op === 'same') {
      if (last && 'same' in last) last.same += a[s.a];
      else pieces.push({ same: a[s.a] });
    } else {
      const change = last && 'del' in last ? last : { del: '', add: '' };
      if (change !== last) pieces.push(change);
      if (s.op === 'del') change.del += a[s.a];
      else change.add += b[s.b];
    }
  }
  // A change, a kept space, a change: one change.
  for (let i = 1; i + 1 < pieces.length; i++) {
    const [left, mid, right] = [pieces[i - 1], pieces[i], pieces[i + 1]];
    if ('del' in left && 'same' in mid && 'del' in right && !mid.same.trim()) {
      pieces.splice(i - 1, 3, { del: left.del + mid.same + right.del, add: left.add + mid.same + right.add });
      i--;
    }
  }
  return pieces.flatMap((p): TextOp[] =>
    'same' in p
      ? [{ op: 'same', text: p.same }]
      : [...(p.del ? [{ op: 'del' as const, text: p.del }] : []), ...(p.add ? [{ op: 'add' as const, text: p.add }] : [])]
  );
}

// ---- Links ----

const WRITER_LINKS = new Set(['url', 'email', 'tel', 'anchor']);

/**
 * A link as a reviewer reads it: where it goes (a place on the site by its kind and ID, which this page cannot look
 * up) and everything about how it opens, so two links that differ in any way read differently.
 */
export function linkText(link: EditorialLink): string {
  const parts = [WRITER_LINKS.has(link.type) ? describeLink(link) : `A ${link.type} on the site, ${link.target}`];
  if (link.anchor) parts.push(`at section ${link.anchor}`);
  if (link.query) parts.push(`with ${link.query}`);
  if (link.term) parts.push(`for ${link.term.taxonomy} ${link.term.id}`);
  if (link.newTab) parts.push('opens in a new tab');
  if (link.rel?.length) parts.push(`marked ${link.rel.join(' and ')}`);
  if (link.count) parts.push(link.count.event ? `counted as ${link.count.event}` : 'counted');
  return parts.join(', ');
}

// ---- Pictures ----

/**
 * What a picture is, for comparing: a library asset by its ID, an attached photo by its file's digest (`photoKey`),
 * so the same file kept across revisions is the same picture and a new file under an old ID is not.
 */
export type PhotoKey = (attachmentId: string) => string;

const sourceKey = (source: ImageSource | null, photo: PhotoKey) =>
  source === null ? null : 'assetId' in source ? `asset:${source.assetId}` : photo(source.attachmentId);

/** A value with every attached photo it places named by what it is rather than by its ID, for comparing. */
function identity(value: unknown, photo: PhotoKey, depth = 0): unknown {
  if (depth > 40 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => identity(v, photo, depth + 1));
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length === 1 && keys[0] === 'attachmentId' && typeof record.attachmentId === 'string')
    return { photo: photo(record.attachmentId) };
  return Object.fromEntries(keys.map((k) => [k, identity(record[k], photo, depth + 1)]));
}

/** The one spelling of a value as compared: what it holds, its pictures by what they show. */
const key = (value: unknown, photo: PhotoKey): string => canonicalJson(identity(value ?? null, photo));

// ---- Rich text ----

/** One item of a list, compared. */
export type ItemDiff =
  | { op: 'same' | 'add' | 'del'; run: EditorialRun }
  | { op: 'change'; before: EditorialRun; after: EditorialRun; text: TextOp[]; formatting: boolean };

/** What changed about a block besides its words, in the Editor's words. */
export type BlockNote =
  | { kind: 'type'; was: Block['type'] }
  | { kind: 'depth'; was: number; now: number }
  | { kind: 'header'; now: boolean }
  | { kind: 'language'; was: string; now: string };

/** One block of rich text, compared: kept, added, removed, or changed in place with its words marked. */
export type BlockDiff =
  | { op: 'same'; block: Block }
  | { op: 'add'; block: Block }
  | { op: 'del'; block: Block }
  | {
      op: 'change';
      before: Block;
      after: Block;
      /** The block's words compared: a text block's, an image's caption. */
      text?: TextOp[];
      /** A list's items compared. */
      items?: ItemDiff[];
      /** A table's cells compared, row by row, when both have the same rows and columns. */
      cells?: CellDiff[][];
      /** It is another kind of block now (a paragraph made a heading, a list numbered). */
      retyped: boolean;
      /** What else about the block changed: its kind, a list's indent, a table's header row, code's language. */
      notes: BlockNote[];
      /** Its formatting or links changed, whether its words did or not. */
      formatting: boolean;
      /** An image block's picture or description changed. */
      picture: boolean;
    };

const TEXT_BLOCKS = new Set(['p', 'h2', 'h3', 'h4', 'blockquote', 'pre']);
const LIST_BLOCKS = new Set(['ul', 'ol', 'check']);
const family = (b: Block): string =>
  TEXT_BLOCKS.has(b.type) ? 'text' : LIST_BLOCKS.has(b.type) ? 'list' : b.type === 'table' ? 'table' : b.type;

/** Whether a removed block and an added one are one block changed in place, to compare word by word. */
function pairable(a: Block, b: Block): boolean {
  if (family(a) !== family(b) || a.type === 'hr') return false;
  if (a.type === 'table' && b.type === 'table') return a.rows.length === b.rows.length && a.rows[0]?.length === b.rows[0]?.length;
  return true;
}

const runsKey = (run: EditorialRun) => canonicalJson(run);

/** Each character's formatting and link in a run, by its place in the run's text: empty where it has none. */
function styleOf(run: EditorialRun): string[] {
  const out: string[] = [];
  for (const span of run) {
    const key =
      span.strong || span.em || span.code || span.link ? canonicalJson([!!span.strong, !!span.em, !!span.code, span.link ?? null]) : '';
    for (let i = 0; i < span.text.length; i++) out.push(key);
  }
  return out;
}

/**
 * Whether two runs' formatting or links differ, read along their word comparison: words kept on both sides are
 * formatted alike, and no word added or removed is marked or linked. A link moved from one of two like words to the
 * other is a change; the same link kept with words added beside it is not.
 */
function formattingChanged(before: EditorialRun, after: EditorialRun, ops: readonly TextOp[]): boolean {
  const [was, now] = [styleOf(before), styleOf(after)];
  let i = 0;
  let j = 0;
  for (const { op, text } of ops) {
    for (let k = 0; k < text.length; k++) {
      if (op === 'same' ? was[i + k] !== now[j + k] : op === 'del' ? was[i + k] : now[j + k]) return true;
    }
    if (op !== 'add') i += text.length;
    if (op !== 'del') j += text.length;
  }
  return false;
}

function diffRuns(before: EditorialRun, after: EditorialRun): { text: TextOp[]; formatting: boolean } {
  const text = diffText(runText(before), runText(after));
  return { text, formatting: formattingChanged(before, after, text) };
}

/** Line up two sequences by a key, then pair what was removed with what was added where `pairs` says they match. */
function align<T, R>(
  before: readonly T[],
  after: readonly T[],
  keyOf: (item: T, side: 'before' | 'after') => string,
  pairs: (a: T, b: T) => boolean,
  out: { same: (a: T, b: T) => R; add: (b: T) => R; del: (a: T) => R; change: (a: T, b: T) => R }
): R[] {
  const steps = diffSequence(
    before.map((x) => keyOf(x, 'before')),
    after.map((x) => keyOf(x, 'after')),
    // A sequence of blocks is short; when it is not, every block of each side shows.
    MAX_EDITS
  ) ?? [
    ...before.map((_, i) => ({ op: 'del' as const, a: i, b: 0 })),
    ...after.map((_, j) => ({ op: 'add' as const, a: before.length, b: j }))
  ];
  const result: R[] = [];
  let dels: T[] = [];
  let adds: T[] = [];
  const flush = () => {
    const used = new Set<number>();
    let from = 0;
    for (const d of dels) {
      let match = -1;
      for (let j = from; j < adds.length; j++)
        if (!used.has(j) && pairs(d, adds[j])) {
          match = j;
          break;
        }
      if (match < 0) {
        result.push(out.del(d));
        continue;
      }
      // What was added before the block it pairs with keeps its place.
      for (let j = from; j < match; j++) {
        if (used.has(j)) continue;
        used.add(j);
        result.push(out.add(adds[j]));
      }
      used.add(match);
      from = match + 1;
      result.push(out.change(d, adds[match]));
    }
    adds.forEach((a, j) => {
      if (!used.has(j)) result.push(out.add(a));
    });
    dels = [];
    adds = [];
  };
  for (const s of steps) {
    if (s.op === 'same') {
      flush();
      result.push(out.same(before[s.a], after[s.b]));
    } else if (s.op === 'del') dels.push(before[s.a]);
    else adds.push(after[s.b]);
  }
  flush();
  return result;
}

function diffItems(before: readonly EditorialRun[], after: readonly EditorialRun[]): ItemDiff[] {
  return align<EditorialRun, ItemDiff>(before, after, runsKey, () => true, {
    same: (_, b) => ({ op: 'same', run: b }),
    add: (b) => ({ op: 'add', run: b }),
    del: (a) => ({ op: 'del', run: a }),
    change: (a, b) => ({ op: 'change', before: a, after: b, ...diffRuns(a, b) })
  });
}

function blockNotes(before: Block, after: Block): BlockNote[] {
  const notes: BlockNote[] = [];
  if (before.type !== after.type) notes.push({ kind: 'type', was: before.type });
  const depth = (b: Block) => ('items' in b ? (b.depth ?? 1) : 1);
  if ('items' in before && 'items' in after && depth(before) !== depth(after))
    notes.push({ kind: 'depth', was: depth(before), now: depth(after) });
  if (before.type === 'table' && after.type === 'table' && !!before.head !== !!after.head)
    notes.push({ kind: 'header', now: !!after.head });
  if ('spans' in before && 'spans' in after && (before.lang ?? '') !== (after.lang ?? ''))
    notes.push({ kind: 'language', was: before.lang ?? '', now: after.lang ?? '' });
  return notes;
}

/** Each cell of two tables of one shape compared: its words, and whether its formatting or links changed. */
export interface CellDiff {
  text: TextOp[];
  formatting: boolean;
  before: EditorialRun;
  after: EditorialRun;
}

function changeOf(before: Block, after: Block, photoBefore: PhotoKey, photoAfter: PhotoKey): BlockDiff {
  const notes = blockNotes(before, after);
  const base = { op: 'change' as const, before, after, retyped: before.type !== after.type, notes, formatting: false, picture: false };
  if ('spans' in before && 'spans' in after) return { ...base, ...diffRuns(before.spans, after.spans) };
  if ('items' in before && 'items' in after) {
    const items = diffItems(before.items, after.items);
    return { ...base, items, formatting: items.some((i) => i.op === 'change' && i.formatting) };
  }
  if (before.type === 'table' && after.type === 'table') {
    const cells = after.rows.map((row, r) =>
      row.map((cell, c): CellDiff => ({ ...diffRuns(before.rows[r][c], cell), before: before.rows[r][c], after: cell }))
    );
    return { ...base, cells, formatting: cells.some((row) => row.some((c) => c.formatting)) };
  }
  if (before.type === 'image' && after.type === 'image')
    return {
      ...base,
      text: diffText(before.caption ?? '', after.caption ?? ''),
      picture:
        sourceKey(before.image.source, photoBefore) !== sourceKey(after.image.source, photoAfter) ||
        before.image.alt !== after.image.alt ||
        !!before.image.decorative !== !!after.image.decorative
    };
  return base;
}

/** Two pieces of rich text compared block by block, each changed text block word by word. */
export function diffBlocks(
  before: EditorialRichText,
  after: EditorialRichText,
  photoBefore: PhotoKey,
  photoAfter: PhotoKey = photoBefore
): BlockDiff[] {
  return align<Block, BlockDiff>(before, after, (block, side) => key(block, side === 'before' ? photoBefore : photoAfter), pairable, {
    same: (_, b) => ({ op: 'same', block: b }),
    add: (b) => ({ op: 'add', block: b }),
    del: (a) => ({ op: 'del', block: a }),
    change: (a, b) => changeOf(a, b, photoBefore, photoAfter)
  });
}

// ---- Fields ----

/** One value compared: as words, as rich text, or as a picture with its description. */
export type ValueDiff =
  | { kind: 'text'; ops: TextOp[] }
  | { kind: 'rich'; blocks: BlockDiff[] }
  | { kind: 'image'; before: ImageRef | null; after: ImageRef | null };

/** One labelled row of a comparison. Unchanged rows are kept, so the whole of what was sent can be read. */
export interface DiffRow {
  label: string;
  changed: boolean;
  value: ValueDiff;
  /**
   * The place of the content the row compares, the same in every comparison of the same brief: an entry's path
   * (`title`, `body`, `terms.<taxonomy>`, `values.<field>`, `seo.title`), a prose page's part (`title`, `route`,
   * `seo.title`, `seo.description`, `region:<id>`) or a worksheet's field ID. One field may make several rows, each with
   * its place. None for the photos a revision carries.
   */
  place?: string;
}

/** The rows, each marked as comparing `place`. */
const placed = (place: string, rows: DiffRow[]): DiffRow[] => rows.map((r) => ({ ...r, place }));

export interface DiffSection {
  title: string;
  rows: DiffRow[];
}

/** One side of a comparison: the content, and how its attached photos are told apart. */
interface Side<T> {
  value: T;
  photo: PhotoKey;
}

const textRow = (label: string, before: string, after: string): DiffRow => ({
  label,
  changed: before !== after,
  value: { kind: 'text', ops: diffText(before, after) }
});

/** Nothing, as a field holds it: no value, an empty string or an empty list. `false` and 0 are values. */
const blank = (v: unknown): unknown => (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) ? null : v);

/**
 * A value shown as words, changed when the value is, not only when its words are: two choices that read alike (two
 * entries of one name, a link that now opens in a new tab) still show as changed, by what they hold.
 */
function valueRow(label: string, before: { text: string; value: unknown }, after: { text: string; value: unknown }): DiffRow {
  const changed = canonicalJson(blank(before.value)) !== canonicalJson(blank(after.value));
  const alike = before.text === after.text;
  const words = (side: { text: string; value: unknown }) => (changed && alike ? held(side.value) : side.text);
  return { label, changed, value: { kind: 'text', ops: diffText(words(before), words(after)) } };
}

/** What a value holds, spelled out, for two that read alike. */
const held = (v: unknown): string => (blank(v) === null ? '' : typeof v === 'string' ? v : canonicalJson(v));

function richRow(label: string, before: Side<EditorialRichText>, after: Side<EditorialRichText>): DiffRow {
  return {
    label,
    changed: key(before.value, before.photo) !== key(after.value, after.photo),
    value: { kind: 'rich', blocks: diffBlocks(before.value, after.value, before.photo, after.photo) }
  };
}

function imageRow(label: string, before: Side<ImageRef | null>, after: Side<ImageRef | null>): DiffRow {
  const b = before.value?.source ? before.value : null;
  const a = after.value?.source ? after.value : null;
  return {
    label,
    changed: key(b, before.photo) !== key(a, after.photo),
    value: { kind: 'image', before: b, after: a }
  };
}

const runRow = (label: string, before: Side<EditorialRun>, after: Side<EditorialRun>): DiffRow =>
  richRow(label, { ...before, value: [{ type: 'p', spans: before.value }] }, { ...after, value: [{ type: 'p', spans: after.value }] });

type AnyField = FieldDescriptor | Extract<FieldDescriptor, { kind: 'list' }>['fields'][number];

const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const asString = (v: unknown): string => (typeof v === 'string' ? v : '');

/** A single value as the Editor reads it: an option's label, a chosen entry's name, a link's address. */
function valueText(field: AnyField, v: unknown): string {
  if (v === undefined || v === null) return '';
  switch (field.kind) {
    case 'string':
    case 'date':
      return asString(v);
    case 'number':
      return typeof v === 'number' ? String(v) : '';
    case 'boolean':
      return typeof v === 'boolean' ? (v ? 'Yes' : 'No') : '';
    case 'enum':
      return field.options.find((o) => o.value === v)?.label ?? asString(v);
    case 'reference': {
      const name = (id: unknown) => field.choices.find((c) => c.entryId === id)?.label ?? asString(id);
      return Array.isArray(v) ? v.map(name).join(', ') : name(v);
    }
    case 'audio': {
      const id = (v as { assetId?: unknown }).assetId;
      return field.choices.find((c) => c.assetId === id)?.label ?? asString(id);
    }
    case 'link':
      return linkText(v as EditorialLink);
    default:
      return '';
  }
}

/** The rows one field's value makes: one for most, one per photo of a gallery and one per cell of a list's rows. */
function fieldRows(field: AnyField, label: string, before: Side<unknown>, after: Side<unknown>): DiffRow[] {
  switch (field.kind) {
    case 'richtext':
      return [
        richRow(
          label,
          { ...before, value: asArray(before.value) as EditorialRichText },
          { ...after, value: asArray(after.value) as EditorialRichText }
        )
      ];
    case 'image':
      return [imageRow(label, before as Side<ImageRef | null>, after as Side<ImageRef | null>)];
    case 'gallery': {
      type Photo = { id: string; image: ImageRef; caption: string };
      const [was, now] = [asArray(before.value) as Photo[], asArray(after.value) as Photo[]];
      const names = itemNames(was, now, (p) => p.caption?.trim() || p.image?.alt?.trim() || '', 'Photo');
      return [
        ...orderRow(`${label}, photos in order`, was, now, names),
        ...byId(was, now).flatMap(([b, a]) => {
          const name = `${label}, ${names.get((a ?? b)!.id)}`;
          return [
            imageRow(name, { ...before, value: b?.image ?? null }, { ...after, value: a?.image ?? null }),
            ...(b?.caption || a?.caption ? [textRow(`${name}, caption`, b?.caption ?? '', a?.caption ?? '')] : [])
          ];
        })
      ];
    }
    case 'list': {
      type Row = { id: string; values: Record<string, unknown> };
      const [was, now] = [asArray(before.value) as Row[], asArray(after.value) as Row[]];
      const cellOf = (row: Row | undefined, name: string) => (row && Object.hasOwn(row.values ?? {}, name) ? row.values[name] : undefined);
      // A row by its first cell that reads as words.
      const names = itemNames(
        was,
        now,
        (row) => field.fields.map((c) => valueText(c, cellOf(row, c.name)).trim()).find(Boolean) ?? '',
        field.itemLabel
      );
      return [
        ...orderRow(`${label}, ${field.itemLabel.toLowerCase()} rows in order`, was, now, names),
        ...byId(was, now).flatMap(([b, a]) =>
          field.fields.flatMap((cell) =>
            fieldRows(
              cell,
              `${label}, ${names.get((a ?? b)!.id)}: ${cell.label}`,
              { ...before, value: cellOf(b, cell.name) },
              { ...after, value: cellOf(a, cell.name) }
            )
          )
        )
      ];
    }
    default:
      return [
        valueRow(
          label,
          { text: valueText(field, before.value), value: before.value },
          { text: valueText(field, after.value), value: after.value }
        )
      ];
  }
}

/**
 * For a gallery or a list whose items were added, removed or moved, a row naming its items in order on each side: a
 * move, or an item added with nothing in it yet, changes no value of its own.
 */
function orderRow<T extends { id: string }>(
  label: string,
  before: readonly T[],
  after: readonly T[],
  names: ReadonlyMap<string, string>
): DiffRow[] {
  const ids = (items: readonly T[]) => canonicalJson(items.map((x) => x?.id));
  if (ids(before) === ids(after)) return [];
  const listed = (items: readonly T[]) => items.map((x) => names.get(x?.id) ?? '').join(', ');
  return [{ ...textRow(label, listed(before), listed(after)), changed: true }];
}

/**
 * One name for each item of a gallery or a list, the same on both sides and no two alike: its own (`own`, the later
 * side's where it has both), numbered where two items share it, or `unnamed` and its place where it has none. Places
 * and numbers follow the earlier side's order, then the items only the later side has, so a moved item keeps its name;
 * a number another item's own name already reads as is passed over.
 */
function itemNames<T extends { id: string }>(
  before: readonly T[],
  after: readonly T[],
  own: (item: T) => string,
  unnamed: string
): Map<string, string> {
  const items = new Map<string, T>();
  for (const x of [...before, ...after]) if (x && typeof x.id === 'string') items.set(x.id, x);
  const bases = [...items].map(([id, x]) => [id, own(x)] as const);
  const count = new Map<string, number>();
  for (const [, base] of bases) count.set(base, (count.get(base) ?? 0) + 1);
  // An item's own name, where no other has it, is its own; every name made up passes over those.
  const taken = new Set(bases.filter(([, base]) => base && count.get(base) === 1).map(([, base]) => base));
  const next = new Map<string, number>();
  const names = new Map<string, string>();
  bases.forEach(([id, base], place) => {
    if (base && count.get(base) === 1) {
      names.set(id, base);
      return;
    }
    let n = base ? (next.get(base) ?? 1) : place + 1;
    const made = (k: number) => (base ? `${base} (${k})` : `${unnamed} ${k}`);
    while (taken.has(made(n))) n++;
    taken.add(made(n));
    if (base) next.set(base, n + 1);
    names.set(id, made(n));
  });
  return names;
}

/** Items of two lists matched by their IDs: those `after` holds in its order, then those only `before` held. */
function byId<T extends { id: string }>(before: readonly T[], after: readonly T[]): Array<[T | undefined, T | undefined]> {
  const old = new Map(before.filter((x) => x && typeof x.id === 'string').map((x) => [x.id, x]));
  const kept = new Set<string>();
  const pairs: Array<[T | undefined, T | undefined]> = after.map((x) => {
    kept.add(x.id);
    return [old.get(x.id), x];
  });
  for (const x of before) if (!kept.has(x.id)) pairs.push([x, undefined]);
  return pairs;
}

// ---- Whole submissions ----

const fieldValue = (draft: EntryDraft, name: string) => (Object.hasOwn(draft.values, name) ? draft.values[name] : undefined);

/** An entry's or a page's search title and description. */
const searchRows = (b: { title: string; description: string }, a: { title: string; description: string }): DiffRow[] => [
  ...placed('seo.title', [textRow('Search title', b.title, a.title)]),
  ...placed('seo.description', [textRow('Search description', b.description, a.description)])
];

function entrySections(brief: EntryBrief, before: Side<EntryDraft>, after: Side<EntryDraft>): DiffSection[] {
  const b = before.value;
  const a = after.value;
  const side = <T>(s: Side<unknown>, value: T): Side<T> => ({ value, photo: s.photo });
  const creditName = (c: { authorId: string } | { credit: string }) => {
    const offer = brief.credits.find((o) => creditKey(o) === creditKey(c));
    return offer ? ('name' in offer ? offer.name : offer.credit) : 'credit' in c ? c.credit : c.authorId;
  };
  const termNames = (draft: EntryDraft, taxonomy: EntryBrief['taxonomies'][number]) =>
    (draft.terms[taxonomy.id] ?? []).map((id) => taxonomy.terms.find((t) => t.id === id)?.label ?? id).join(', ');
  const credits = (draft: EntryDraft) => ({ text: draft.credits.map(creditName).join(', '), value: draft.credits.map(creditKey) });
  const terms = (draft: EntryDraft, t: EntryBrief['taxonomies'][number]) => ({ text: termNames(draft, t), value: draft.terms[t.id] ?? [] });
  const sections: DiffSection[] = [
    {
      title: 'Entry',
      rows: [
        ...placed('title', [textRow('Title', b.title, a.title)]),
        ...placed('excerpt', [textRow('Summary', b.excerpt, a.excerpt)]),
        ...placed('body', [richRow('Body', side(before, b.body), side(after, a.body))]),
        ...placed('featuredImage', [imageRow('Featured image', side(before, b.featuredImage), side(after, a.featuredImage))]),
        ...(brief.credits.length || b.credits.length || a.credits.length
          ? placed('credits', [valueRow('Byline', credits(b), credits(a))])
          : []),
        ...brief.taxonomies.flatMap((t) => placed(`terms.${t.id}`, [valueRow(t.label, terms(b, t), terms(a, t))]))
      ]
    }
  ];
  if (brief.fields.length)
    sections.push({
      title: `${brief.collection.name} details`,
      rows: brief.fields.flatMap((f) =>
        placed(`values.${f.name}`, fieldRows(f, f.label, side(before, fieldValue(b, f.name)), side(after, fieldValue(a, f.name))))
      )
    });
  sections.push({ title: 'Search engines', rows: searchRows(b.seo, a.seo) });
  return sections;
}

/** A prose page as a revision leaves it: the brief's page with the regions the revision rewrote in their place. */
interface PageContent {
  title: string;
  routeHint: string;
  seo: { title: string; description: string };
  regions: Map<string, EditorialRichText>;
}

function pageContent(brief: DocumentPageBrief, body: SubmissionBody | null): PageContent {
  const start = brief.snapshot;
  const regions = new Map(start.regions.map((r) => [r.regionId, r.blocks]));
  if (!body || body.target !== 'document-page') return { title: start.title, routeHint: start.routeHint, seo: start.seo, regions };
  for (const r of body.draft.regions) regions.set(r.regionId, r.blocks);
  return { title: body.draft.title, routeHint: body.draft.routeHint, seo: body.draft.seo, regions };
}

function pageSections(brief: DocumentPageBrief, before: Side<PageContent>, after: Side<PageContent>): DiffSection[] {
  const b = before.value;
  const a = after.value;
  return [
    {
      title: 'Page',
      rows: [
        ...placed('title', [textRow('Title', b.title, a.title)]),
        ...placed('route', [textRow('Suggested address', b.routeHint, a.routeHint)]),
        ...brief.snapshot.regions.flatMap((r) =>
          placed(`region:${r.regionId}`, [
            richRow(
              r.label,
              { value: b.regions.get(r.regionId) ?? [], photo: before.photo },
              { value: a.regions.get(r.regionId) ?? [], photo: after.photo }
            )
          ])
        )
      ]
    },
    { title: 'Search engines', rows: searchRows(b.seo, a.seo) }
  ];
}

/** Every field of a page's copy as a revision leaves it: the brief's values with the revision's changes over them. */
function copyContent(brief: PageCopyBrief, body: SubmissionBody | null): Map<string, unknown> {
  const values = new Map(brief.sections.flatMap((s) => s.fields.map((f) => [f.fieldId, f.value] as const)));
  if (body?.target === 'page-copy') for (const c of body.draft.changes) if (values.has(c.fieldId)) values.set(c.fieldId, c.value);
  return values;
}

function copyRow(field: CopyField, before: Side<unknown>, after: Side<unknown>): DiffRow {
  switch (field.kind) {
    case 'text':
      return textRow(field.label, asString(before.value), asString(after.value));
    case 'richtext':
      return richRow(
        field.label,
        { ...before, value: asArray(before.value) as EditorialRichText },
        { ...after, value: asArray(after.value) as EditorialRichText }
      );
    case 'image':
      return imageRow(field.label, before as Side<ImageRef | null>, after as Side<ImageRef | null>);
    case 'cell':
      return runRow(
        field.label,
        { ...before, value: asArray(before.value) as EditorialRun },
        { ...after, value: asArray(after.value) as EditorialRun }
      );
  }
}

function copySections(brief: PageCopyBrief, before: Side<Map<string, unknown>>, after: Side<Map<string, unknown>>): DiffSection[] {
  return brief.sections.map((s) => ({
    title: s.label,
    rows: s.fields.map((f) => ({
      ...copyRow(f, { value: before.value.get(f.fieldId), photo: before.photo }, { value: after.value.get(f.fieldId), photo: after.photo }),
      place: f.fieldId
    }))
  }));
}

/** An attached photo as a comparison names it: its attachment ID, its file's name, and what it is (PhotoKey). */
export interface PhotoInfo {
  attachmentId: string;
  name: string;
  key: string;
}

/** Every photo a revision carries, placed or not, beside those the content it is compared with carried. */
function photoSection(before: readonly PhotoInfo[], after: readonly PhotoInfo[]): DiffSection | null {
  if (!before.length && !after.length) return null;
  // Matched one for one: the same file under the same attachment first, then another copy of it, so a second copy of one
  // file is a photo added, and the copy the revision dropped is the one removed.
  const partner = new Map<PhotoInfo, PhotoInfo>();
  const taken = new Set<PhotoInfo>();
  const match = (same: (a: PhotoInfo, b: PhotoInfo) => boolean) => {
    for (const p of after) {
      if (partner.has(p)) continue;
      const b = before.find((x) => !taken.has(x) && same(x, p));
      if (!b) continue;
      partner.set(p, b);
      taken.add(b);
    }
  };
  match((a, b) => a.key === b.key && a.attachmentId === b.attachmentId);
  match((a, b) => a.key === b.key);
  const ref = (p: PhotoInfo): ImageRef => ({ source: { attachmentId: p.attachmentId }, alt: '' });
  const rows: DiffRow[] = after.map((p) => {
    const b = partner.get(p);
    return { label: p.name, changed: !b, value: { kind: 'image', before: b ? ref(b) : null, after: ref(p) } };
  });
  for (const b of before)
    if (!taken.has(b)) rows.push({ label: b.name, changed: true, value: { kind: 'image', before: ref(b), after: null } });
  return { title: 'Photos attached', rows };
}

/** One side of a review's comparison: a revision (its body and photos), or null for the content its brief started from. */
export interface Revision {
  body: SubmissionBody;
  photos: readonly PhotoInfo[];
}

/** How a revision's photos are told apart: by their files' digests, or by ID for one it does not carry. */
export function photoKeyOf(revision: Revision | null): PhotoKey {
  const keys = new Map(revision?.photos.map((p) => [p.attachmentId, p.key]) ?? []);
  return (id) => keys.get(id) ?? `missing:${id}`;
}

/**
 * A revision compared with what it is reviewed against: its brief's starting content (`base` null) or an earlier
 * revision of the same assignment. Every field the brief offers is listed, changed or not, in the brief's order.
 */
export function compareRevision(brief: Brief, base: Revision | null, revision: Revision): DiffSection[] {
  const before = photoKeyOf(base);
  const after = photoKeyOf(revision);
  let sections: DiffSection[];
  switch (brief.target) {
    case 'entry': {
      const start = base?.body.target === 'entry' ? base.body.draft : brief.snapshot;
      const draft = revision.body.target === 'entry' ? revision.body.draft : brief.snapshot;
      sections = entrySections(brief, { value: start, photo: before }, { value: draft, photo: after });
      break;
    }
    case 'document-page':
      sections = pageSections(
        brief,
        { value: pageContent(brief, base?.body ?? null), photo: before },
        { value: pageContent(brief, revision.body), photo: after }
      );
      break;
    case 'page-copy':
      sections = copySections(
        brief,
        { value: copyContent(brief, base?.body ?? null), photo: before },
        { value: copyContent(brief, revision.body), photo: after }
      );
      break;
  }
  const photos = photoSection(base?.photos ?? [], revision.photos);
  return photos ? [...sections, photos] : sections;
}

/** How many rows of a comparison changed. */
export const changeCount = (sections: readonly DiffSection[]): number =>
  sections.reduce((n, s) => n + s.rows.filter((r) => r.changed).length, 0);
