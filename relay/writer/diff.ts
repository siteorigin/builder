import type {
  Brief,
  CopyField,
  DocumentPageBrief,
  EntryBrief,
  EntryDraft,
  PageCopyBrief,
  SubmissionBody
} from '../../src/shared/editorial/briefs';
import { canonicalJson } from '../../src/shared/editorial/bytes';
import {
  creditKey,
  type EditorialRichText,
  type EditorialRun,
  type FieldDescriptor,
  type ImageRef,
  type ImageSource
} from '../../src/shared/editorial/content';
import { describeLink } from './editable';
import { runText, type Block } from './runs';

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
  steps.push(...middle);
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
      cells?: TextOp[][][];
      /** It is another kind of block now (a paragraph made a heading, a list numbered). */
      retyped: boolean;
      /** Its words are the same or not, but its formatting or links changed. */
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

function diffRuns(before: EditorialRun, after: EditorialRun): { text: TextOp[]; formatting: boolean } {
  const text = diffText(runText(before), runText(after));
  const plainSame = runText(before) === runText(after);
  // Formatting is only called out where the words alone do not show the change.
  return { text, formatting: plainSame && runsKey(before) !== runsKey(after) };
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

function changeOf(before: Block, after: Block, photoBefore: PhotoKey, photoAfter: PhotoKey): BlockDiff {
  const retyped =
    before.type !== after.type || ('depth' in before ? before.depth : undefined) !== ('depth' in after ? after.depth : undefined);
  const base = { op: 'change' as const, before, after, retyped, formatting: false, picture: false };
  if ('spans' in before && 'spans' in after) {
    const runs = diffRuns(before.spans, after.spans);
    return { ...base, text: runs.text, formatting: runs.formatting || before.lang !== after.lang };
  }
  if ('items' in before && 'items' in after) return { ...base, items: diffItems(before.items, after.items) };
  if (before.type === 'table' && after.type === 'table')
    return {
      ...base,
      retyped: !!before.head !== !!after.head,
      cells: after.rows.map((row, r) => row.map((cell, c) => diffText(runText(before.rows[r][c]), runText(cell)))),
      formatting: before.rows.some((row, r) =>
        row.some((cell, c) => runText(cell) === runText(after.rows[r][c]) && runsKey(cell) !== runsKey(after.rows[r][c]))
      )
    };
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
}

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
      return describeLink(v as never);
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
      return byId(asArray(before.value) as Photo[], asArray(after.value) as Photo[]).flatMap(([b, a], i) => {
        const name = `${label}, photo ${i + 1}`;
        return [
          imageRow(name, { ...before, value: b?.image ?? null }, { ...after, value: a?.image ?? null }),
          ...(b?.caption || a?.caption ? [textRow(`${name}, caption`, b?.caption ?? '', a?.caption ?? '')] : [])
        ];
      });
    }
    case 'list': {
      type Row = { id: string; values: Record<string, unknown> };
      return byId(asArray(before.value) as Row[], asArray(after.value) as Row[]).flatMap(([b, a], i) =>
        field.fields.flatMap((cell) => {
          const cellOf = (row: Row | undefined) => (row && Object.hasOwn(row.values ?? {}, cell.name) ? row.values[cell.name] : undefined);
          return fieldRows(
            cell,
            `${label}, ${field.itemLabel} ${i + 1}: ${cell.label}`,
            { ...before, value: cellOf(b) },
            { ...after, value: cellOf(a) }
          );
        })
      );
    }
    default:
      return [textRow(label, valueText(field, before.value), valueText(field, after.value))];
  }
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
  const sections: DiffSection[] = [
    {
      title: 'Entry',
      rows: [
        textRow('Title', b.title, a.title),
        textRow('Summary', b.excerpt, a.excerpt),
        richRow('Body', side(before, b.body), side(after, a.body)),
        imageRow('Featured image', side(before, b.featuredImage), side(after, a.featuredImage)),
        ...(brief.credits.length || b.credits.length || a.credits.length
          ? [textRow('Byline', b.credits.map(creditName).join(', '), a.credits.map(creditName).join(', '))]
          : []),
        ...brief.taxonomies.map((t) => textRow(t.label, termNames(b, t), termNames(a, t)))
      ]
    }
  ];
  if (brief.fields.length)
    sections.push({
      title: `${brief.collection.name} details`,
      rows: brief.fields.flatMap((f) => fieldRows(f, f.label, side(before, fieldValue(b, f.name)), side(after, fieldValue(a, f.name))))
    });
  sections.push({
    title: 'Search engines',
    rows: [textRow('Search title', b.seo.title, a.seo.title), textRow('Search description', b.seo.description, a.seo.description)]
  });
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
        textRow('Title', b.title, a.title),
        textRow('Suggested address', b.routeHint, a.routeHint),
        ...brief.snapshot.regions.map((r) =>
          richRow(
            r.label,
            { value: b.regions.get(r.regionId) ?? [], photo: before.photo },
            { value: a.regions.get(r.regionId) ?? [], photo: after.photo }
          )
        )
      ]
    },
    {
      title: 'Search engines',
      rows: [textRow('Search title', b.seo.title, a.seo.title), textRow('Search description', b.seo.description, a.seo.description)]
    }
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
    rows: s.fields.map((f) =>
      copyRow(f, { value: before.value.get(f.fieldId), photo: before.photo }, { value: after.value.get(f.fieldId), photo: after.photo })
    )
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
  const kept = new Set(before.map((p) => p.key));
  const now = new Set(after.map((p) => p.key));
  const ref = (p: PhotoInfo): ImageRef => ({ source: { attachmentId: p.attachmentId }, alt: '' });
  return {
    title: 'Photos attached',
    rows: [
      ...after.map((p) => ({
        label: p.name,
        changed: !kept.has(p.key),
        value: { kind: 'image' as const, before: kept.has(p.key) ? ref(p) : null, after: ref(p) }
      })),
      ...before
        .filter((p) => !now.has(p.key))
        .map((p) => ({ label: p.name, changed: true, value: { kind: 'image' as const, before: ref(p), after: null } }))
    ]
  };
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
