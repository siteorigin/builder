/**
 * A Sanity document's text (Portable Text) edited from Builder (#4652), as the sync worker reads and writes it.
 *
 * Read: the text's blocks of words (`_type: 'block'`, every child a span) become runs of an entry's text, and every
 * other block (a picture, code, one of the author's own kinds, words holding an inline object) is kept: the author sees
 * it in its place and edits it in Sanity Studio. A block of words whose formatting the editor's text form would not give
 * back exactly is kept too, so a block the author never touched is never rewritten.
 *
 * Write: each edited run is set against the run it was read from, block by block. A block the author left as it was is
 * written back exactly as Sanity held it. A changed one keeps its `_key`, its own style and list kind where the edit
 * leaves them meaning the same, and every mark this does not edit (an underline, a highlight, a link to another document)
 * over the words that are still there. A new block gets a key of its own. The kept blocks stay as they are, where they
 * are.
 *
 * Both are bounded (MAX_PT_BLOCKS, MAX_PT_NODES, MAX_PT_TEXT) and checked before anything is walked deeply: a text too
 * large or damaged is not edited here (null), never a hang.
 */
import { randomBytes } from 'node:crypto';
import type { LinkValue, RichBlock, RichSpan, RichText } from '@shared/types';
import { cleanBlocks, cleanSpans, MAX_LIST_DEPTH } from '@shared/richtext';
import {
  draftRichTextProblem,
  draftTextForm,
  draftTextOf,
  MAX_PT_BLOCKS,
  MAX_PT_LEVEL,
  MAX_PT_NODES,
  MAX_PT_TEXT,
  type DraftRichText,
  type KeptBlock
} from '@shared/sanity-drafts';
import { externalLink, PT_HEADINGS } from './richtext';

type Pt = Record<string, unknown>;
type TextType = 'p' | 'h2' | 'h3' | 'h4' | 'blockquote';
type ListType = 'ul' | 'ol';

/** One block of words as an entry's text holds it: a paragraph, heading or quote, or one item of a list at its depth. */
interface Unit {
  type: TextType | ListType;
  depth: number;
  spans: RichSpan[];
}

/** A block of words of a run, with how it reads: null when it holds no words (an empty line), which the editor never shows. */
interface Entry {
  pt: Pt;
  unit: Unit | null;
}

/**
 * A text split into its runs of words and the blocks kept between them: always one run more than kept blocks. A kept
 * block is words (`formatting`) when it is kept for formatting the editor's text form would change.
 */
interface Split {
  runs: Entry[][];
  kept: Array<{ pt: Pt; formatting: boolean }>;
}

const isRecord = (v: unknown): v is Pt => !!v && typeof v === 'object' && !Array.isArray(v);
const isList = (t: Unit['type']): t is ListType => t === 'ul' || t === 'ol';
const KNOWN_DECORATORS = new Set(['strong', 'em', 'code']);
/** The longest `_key` a text's items are named by. */
const MAX_KEY = 128;

/** A link as the editor's text form gives it back: only a web address, an email address or a phone number, compared by where it goes. */
const linkId = (l: LinkValue) => `${l.type}:${l.target}`;

/** A link definition as an entry's text reads it, or null: a `link` whose address one keeps. */
function defLink(def: Pt | undefined): LinkValue | null {
  if (!def || def._type !== 'link') return null;
  const l = externalLink(def.href);
  return l && (l.type === 'url' || l.type === 'email' || l.type === 'tel') ? l : null;
}

/**
 * Whether `v` is a text this reads, within its bounds: a list of blocks each with a `_type`, and in each block of words
 * its children and annotation definitions as Portable Text has them. Checked block by block, counting as it goes, so an
 * oversized text is refused before the rest of it is looked at.
 */
function checked(v: unknown): v is Pt[] {
  if (!Array.isArray(v) || v.length > MAX_PT_BLOCKS) return false;
  let nodes = 0;
  let chars = 0;
  // Sanity tells the items of each list apart by their `_key`s: one missing or given twice is no text this can write
  // back to the right place.
  const keyed = (items: readonly unknown[]) => {
    const seen = new Set<string>();
    for (const x of items) {
      const k = (x as Pt)._key;
      if (typeof k !== 'string' || !k || k.length > MAX_KEY || seen.has(k)) return false;
      seen.add(k);
    }
    return true;
  };
  for (const b of v) if (!isRecord(b) || typeof b._type !== 'string') return false;
  if (!keyed(v)) return false;
  for (const b of v as Pt[]) {
    nodes++;
    if (b._type !== 'block') continue;
    if (!Array.isArray(b.children) || (b.markDefs !== undefined && !Array.isArray(b.markDefs))) return false;
    nodes += b.children.length + ((b.markDefs as unknown[] | undefined)?.length ?? 0);
    if (nodes > MAX_PT_NODES) return false;
    for (const d of (b.markDefs as unknown[] | undefined) ?? []) if (!isRecord(d) || typeof d._type !== 'string') return false;
    for (const c of b.children) if (!isRecord(c) || typeof c._type !== 'string') return false;
    if (!keyed(b.children) || !keyed((b.markDefs as unknown[] | undefined) ?? [])) return false;
    for (const c of b.children as Pt[]) {
      if (c._type !== 'span') continue;
      if (typeof c.text !== 'string') return false;
      if (c.marks !== undefined && !(Array.isArray(c.marks) && c.marks.every((m) => typeof m === 'string'))) return false;
      chars += c.text.length;
      if (chars > MAX_PT_TEXT) return false;
    }
  }
  return nodes <= MAX_PT_NODES;
}

/** A block's annotation definitions, by key. */
function defsOf(b: Pt): Map<string, Pt> {
  const defs = new Map<string, Pt>();
  for (const d of (b.markDefs as Pt[] | undefined) ?? []) defs.set(d._key as string, d);
  return defs;
}

/**
 * What one span's marks are to an entry's text: bold, italic, code and the link it shows (the last one it can keep), and
 * the rest, kept as they are (a decorator of the author's own, an annotation that is no link, a link to another
 * document, or one whose address is not kept).
 */
function readMarks(marks: readonly string[], defs: Map<string, Pt>): { span: Omit<RichSpan, 'text'>; kept: string[]; linkMark?: string } {
  let link: LinkValue | undefined;
  let linkMark: string | undefined;
  for (const m of marks) {
    const l = defLink(defs.get(m));
    if (l) {
      link = l;
      linkMark = m;
    }
  }
  const kept = marks.filter((m) => !KNOWN_DECORATORS.has(m) && m !== linkMark);
  return {
    span: {
      ...(marks.includes('strong') ? { strong: true } : {}),
      ...(marks.includes('em') ? { em: true } : {}),
      ...(marks.includes('code') ? { code: true } : {}),
      ...(link ? { link } : {})
    },
    kept: [...new Set(kept)],
    ...(linkMark ? { linkMark } : {})
  };
}

/** The level a list item is at, as Portable Text writes it (1 at the top), clamped to MAX_PT_LEVEL. */
const levelOf = (v: unknown) => Math.min(MAX_PT_LEVEL, Math.max(1, Math.floor(typeof v === 'number' && Number.isFinite(v) ? v : 1)));

/** A block of words as an entry's text reads it, its depth as given (made to follow the item before it in `normalize`); null when it has no words. */
function unitOf(b: Pt): Unit | null {
  const defs = defsOf(b);
  const spans: RichSpan[] = [];
  for (const c of b.children as Pt[]) {
    const text = c.text as string;
    if (!text) continue;
    spans.push({ text, ...readMarks((c.marks as string[] | undefined) ?? [], defs).span });
  }
  const clean = cleanSpans(spans);
  if (!clean.length) return null;
  if (typeof b.listItem === 'string' && b.listItem)
    return { type: b.listItem === 'number' ? 'ol' : 'ul', depth: levelOf(b.level) - 1, spans: clean };
  const style = typeof b.style === 'string' ? b.style : 'normal';
  return {
    type: Object.hasOwn(PT_HEADINGS, style) ? PT_HEADINGS[style] : style === 'blockquote' ? 'blockquote' : 'p',
    depth: 0,
    spans: clean
  };
}

/** Each list item at most one level below the item before it, as an entry's text holds lists (cleanBlocks). */
function normalize(units: Unit[]): Unit[] {
  let prev = -1;
  return units.map((u) => {
    if (!isList(u.type)) {
      prev = -1;
      return u;
    }
    const depth = Math.min(u.depth, prev + 1, MAX_LIST_DEPTH);
    prev = depth;
    return depth === u.depth ? u : { ...u, depth };
  });
}

/** Units as an entry's text: neighbouring items of one list at one depth are one list. */
function richOf(units: readonly Unit[]): RichText {
  const out: RichBlock[] = [];
  for (const u of units) {
    const last = out[out.length - 1];
    if (isList(u.type)) {
      if (last && last.type === u.type && ((last as { depth?: number }).depth ?? 0) === u.depth)
        (last as { items: RichSpan[][] }).items.push(u.spans);
      else out.push({ type: u.type, items: [u.spans], ...(u.depth ? { depth: u.depth } : {}) });
    } else out.push({ type: u.type, spans: u.spans });
  }
  return out;
}

/** An entry's text as units, depths as cleanBlocks leaves them; null when it holds a block Portable Text's words do not. */
function unitsOfRich(run: RichText): Unit[] | null {
  const units: Unit[] = [];
  for (const b of cleanBlocks(run)) {
    if (b.type === 'ul' || b.type === 'ol') {
      for (const it of b.items) if (it.length) units.push({ type: b.type, depth: b.depth ?? 0, spans: it });
    } else if (b.type === 'p' || b.type === 'h2' || b.type === 'h3' || b.type === 'h4' || b.type === 'blockquote')
      units.push({ type: b.type, depth: 0, spans: b.spans });
    else return null;
  }
  return normalize(units);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Whether the editor's text form gives `rich` back exactly: what it does not, the author could not leave as it is. One
 * the text form cannot write at all (it throws) does not.
 */
function roundTrips(rich: RichText): boolean {
  try {
    return same(draftTextOf(draftTextForm(rich)), rich);
  } catch {
    return false;
  }
}

/** A unit alone as an entry's text, at the top: what its own words and marks are, wherever it is. */
const alone = (u: Unit): RichText =>
  isList(u.type) ? [{ type: u.type, items: [u.spans] }] : [{ type: u.type as TextType, spans: u.spans }];

/**
 * Whether a block of words reads back as it is wherever it stands: alone, and with a block of the kind the text form
 * most often sets beside it (another item of its list, or a paragraph) before and after it. A line break at its end,
 * say, would take the next item of its list into it.
 */
function readsBack(u: Unit): boolean {
  const top: Unit = isList(u.type) ? { ...u, depth: 0 } : u;
  const other: Unit = { type: isList(u.type) ? u.type : 'p', depth: 0, spans: [{ text: 'x' }] };
  return roundTrips(alone(top)) && roundTrips(richOf([top, other])) && roundTrips(richOf([other, top]));
}

/** A block of the text as split: its words as read (null for none), and whether it is kept as it is, and why. */
interface Read {
  pt: Pt;
  raw: Unit | null;
  keep: false | 'kind' | 'formatting';
}

/** The blocks as runs of words between the blocks kept: each run's list items made to follow one another. */
function form(blocks: readonly Read[]): Split {
  const runs: Entry[][] = [[]];
  const kept: Split['kept'] = [];
  for (const b of blocks) {
    if (b.keep) {
      kept.push({ pt: b.pt, formatting: b.keep === 'formatting' });
      runs.push([]);
    } else runs[runs.length - 1].push({ pt: b.pt, unit: b.raw });
  }
  for (const run of runs) {
    const visible = run.filter((e) => e.unit);
    const units = normalize(visible.map((e) => e.unit!));
    visible.forEach((e, i) => (e.unit = units[i]));
  }
  return { runs, kept };
}

/**
 * `v` split into runs of blocks of words and the blocks kept between them, or null when it is not a text this edits
 * (damaged or too large). Absent, it is one empty run. Words whose formatting the text form would change are kept, as a
 * picture is: shown, never rewritten; and where a run as a whole would not read back as it is, its words are all kept.
 */
function split(v: unknown): Split | null {
  if (v === undefined || v === null) return { runs: [[]], kept: [] };
  if (!checked(v)) return null;
  const blocks: Read[] = v.map((pt) => {
    if (pt._type !== 'block' || !(pt.children as Pt[]).every((c) => c._type === 'span')) return { pt, raw: null, keep: 'kind' };
    // A definition named as bold, italic or code is: the editor could not tell them apart.
    if (((pt.markDefs as Pt[] | undefined) ?? []).some((d) => KNOWN_DECORATORS.has(d._key as string)))
      return { pt, raw: unitOf(pt), keep: 'formatting' };
    const raw = unitOf(pt);
    return { pt, raw, keep: raw && !readsBack(raw) ? 'formatting' : false };
  });
  let s = form(blocks);
  let again = false;
  s.runs.forEach((run) => {
    if (roundTrips(richOf(run.flatMap((e) => (e.unit ? [e.unit] : []))))) return;
    for (const e of run) {
      const b = blocks.find((x) => x.pt === e.pt)!;
      if (b.raw) b.keep = 'formatting';
    }
    again = true;
  });
  if (again) s = form(blocks);
  return s.runs.every((run) => roundTrips(richOf(run.flatMap((e) => (e.unit ? [e.unit] : []))))) ? s : null;
}

const keyOf = (b: Pt) => (typeof b._key === 'string' ? b._key : '');

/** The first words of a block kept as it is, for its label. */
function firstWords(b: Pt): string {
  const words = (Array.isArray(b.children) ? (b.children as Pt[]) : [])
    .map((c) => (typeof c.text === 'string' ? c.text : ''))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  return words.length > 60 ? `${words.slice(0, 59)}…` : words;
}

/** What the author is shown for a kept block: its kind, and a picture's description, code's language or a block's first words. */
function labelOf(b: Pt, formatting: boolean): string {
  const oneLine = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 120) : '');
  const kind = String(b._type).slice(0, 60);
  if (kind === 'image') {
    const alt = oneLine(b.alt);
    return alt ? `Picture: ${alt}` : 'Picture';
  }
  if (kind === 'code') {
    const lang = oneLine(b.language);
    return lang ? `Code (${lang})` : 'Code';
  }
  if (kind === 'block') {
    const words = firstWords(b);
    const what = formatting ? 'Words formatted in a way only Sanity Studio edits' : 'Words with something inline';
    return words ? `${what}: ${words}` : what;
  }
  return `A “${kind}” block`;
}

/**
 * A document's text as it is edited here, or null when it is not edited here: damaged, beyond the bounds, or holding
 * words the editor could not leave as they are.
 */
export function readPortableText(v: unknown): DraftRichText | null {
  const s = split(v);
  if (!s) return null;
  const kept: KeptBlock[] = s.kept.map((b) => ({ key: keyOf(b.pt), label: labelOf(b.pt, b.formatting) }));
  const out: DraftRichText = { runs: s.runs.map((run) => richOf(run.flatMap((e) => (e.unit ? [e.unit] : [])))), kept };
  // As the editor holds it, it can take more (spaces moved out of bold, say): what the reply's check refuses is not edited here.
  return draftRichTextProblem(out) ? null : out;
}

// ---------------------------------------------------------------------------
// Writing an edited text back
// ---------------------------------------------------------------------------

/** A new `_key`, as Sanity Studio makes them: twelve hexadecimal digits. */
type KeyMaker = () => string;
const randomKey: KeyMaker = () => randomBytes(6).toString('hex');

/** What the author sees of a block: its kind, depth, words, marks and where its links go. */
const signature = (u: Unit) =>
  JSON.stringify([u.type, u.depth, u.spans.map((s) => [s.text, !!s.strong, !!s.em, !!s.code, s.link ? linkId(s.link) : ''])]);

/** How the original blocks of a run go to the edited ones: kept as they were, rewritten as one, deleted, or new. */
type Step = { kind: 'same' | 'pair'; o: number; e: number } | { kind: 'del'; o: number } | { kind: 'add'; e: number };

/**
 * The most pairs of blocks pairUp weighs in one stretch: past it, only those near the same place counted from the
 * stretch's start, from its end, or in proportion along it, so blocks put in or taken out at either end, or spread
 * through it, still pair each block with its own.
 */
const MAX_PAIRINGS = 200_000;
/** How many blocks taken out may start or end alike for pairUp to weigh each of them with one put in that does too. */
const MAX_ALIKE = 8;

/**
 * The blocks taken out of a stretch (`dels`) paired with those put in (`adds`), in order: each pair as alike as can be
 * (`likeness`, the words they share at their start and end), so a block edited beside a new one keeps its own key and
 * marks rather than handing them to the new one. Any two may pair (in a long stretch, any two near each other), so a
 * stretch keeps as many keys as it can.
 */
function pairUp(dels: readonly number[], adds: readonly number[], was: readonly string[], now: readonly string[]): Step[] {
  const n = dels.length;
  const m = adds.length;
  const whole = n * m <= MAX_PAIRINGS;
  const half = whole ? Infinity : Math.max(1, Math.floor(MAX_PAIRINGS / (6 * Math.max(n, m))));
  // Past the bands too, a pair whose words start or end the same way as few others do: a block that kept its own words.
  const also = new Set<number>();
  if (!whole) {
    const ends = new Map<string, number[]>();
    const endsOf = (t: string) => (t.length < 8 ? [] : [`<${t.slice(0, 24)}`, `>${t.slice(-24)}`]);
    dels.forEach((o, i) => {
      for (const k of endsOf(was[o])) (ends.get(k) ?? ends.set(k, []).get(k)!).push(i);
    });
    adds.forEach((e, j) => {
      for (const k of endsOf(now[e])) {
        const same = ends.get(k);
        if (same && same.length <= MAX_ALIKE) for (const i of same) also.add(i * m + j);
      }
    });
  }
  const near = (i: number, j: number) =>
    Math.abs(j - i) <= half || Math.abs(m - j - (n - i)) <= half || Math.abs(j - (i * m) / n) <= half || also.has(i * m + j);
  // Best total from (i, j) on: a pair is worth its likeness twice over, plus one for the key it keeps. Both stretches are
  // at most MAX_PT_BLOCKS long, and every total fits: at most MAX_PT_BLOCKS pairs of at most 4,001 each.
  const w = m + 1;
  const best = new Int32Array((n + 1) * w);
  const like = (i: number, j: number) => 2 * likeness(was[dels[i]], now[adds[j]]) + 1;
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) {
      const skip = Math.max(best[(i + 1) * w + j], best[i * w + j + 1]);
      best[i * w + j] = near(i, j) ? Math.max(skip, best[(i + 1) * w + j + 1] + like(i, j)) : skip;
    }
  const out: Step[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (near(i, j) && best[i * w + j] === best[(i + 1) * w + j + 1] + like(i, j)) out.push({ kind: 'pair', o: dels[i++], e: adds[j++] });
    else if (best[i * w + j] === best[(i + 1) * w + j]) out.push({ kind: 'del', o: dels[i++] });
    else out.push({ kind: 'add', e: adds[j++] });
  }
  while (i < n) out.push({ kind: 'del', o: dels[i++] });
  while (j < m) out.push({ kind: 'add', e: adds[j++] });
  return out;
}

/** How far likeness reads into two blocks' words from either end. */
const MAX_LIKENESS = 1000;

/** How alike two blocks' words are: the characters they share at their start and at their end (up to MAX_LIKENESS each). */
function likeness(x: string, y: string): number {
  const most = Math.min(x.length, y.length, MAX_LIKENESS);
  let p = 0;
  while (p < most && x[p] === y[p]) p++;
  let s = 0;
  while (s < most - p && x[x.length - 1 - s] === y[y.length - 1 - s]) s++;
  return p + s;
}

/**
 * The blocks of `a` (the original run's) set against those of `b` (the edited run's), by what the author sees of each:
 * what both start and end with first, then the longest run of blocks both keep in order. Where blocks were taken out
 * and others put in their place, each taken out is rewritten as the one put in most like it (pairUp), so it keeps its
 * key and its marks.
 */
function align(a: readonly string[], b: readonly string[], was: readonly string[], now: readonly string[]): Step[] {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const n = a.length - p - s;
  const m = b.length - p - s;
  // Longest common subsequence of the middles: both are at most MAX_PT_BLOCKS long, so the table is bounded.
  const w = m + 1;
  const table = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      table[i * w + j] = a[p + i] === b[p + j] ? table[(i + 1) * w + j + 1] + 1 : Math.max(table[(i + 1) * w + j], table[i * w + j + 1]);
  const middle: Step[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[p + i] === b[p + j] && table[i * w + j] === table[(i + 1) * w + j + 1] + 1) {
      middle.push({ kind: 'same', o: p + i++, e: p + j++ });
    } else if (j < m && (i >= n || table[i * w + j + 1] >= table[(i + 1) * w + j])) middle.push({ kind: 'add', e: p + j++ });
    else middle.push({ kind: 'del', o: p + i++ });
  }
  // A block moved: taken out in one place and put in, exactly as it was, in another. It is written back as it was.
  const taken = new Map<string, number[]>();
  for (const st of middle) if (st.kind === 'del') (taken.get(a[st.o]) ?? taken.set(a[st.o], []).get(a[st.o])!).push(st.o);
  const movedFrom = new Map<number, number>();
  const moved = new Set<number>();
  for (const st of middle)
    if (st.kind === 'add') {
      const o = taken.get(b[st.e])?.shift();
      if (o !== undefined) {
        movedFrom.set(st.e, o);
        moved.add(o);
      }
    }
  // Each stretch of deletions and additions between blocks kept: each taken out paired with the one put in most like it,
  // and each block moved into it written back in its place among them.
  const paired: Step[] = [];
  for (let k = 0; k < middle.length;) {
    if (middle[k].kind === 'same') {
      paired.push(middle[k++]);
      continue;
    }
    const dels: number[] = [];
    const adds: number[] = [];
    /** Every block put in, moved ones too, in order. */
    const all: number[] = [];
    for (; k < middle.length && middle[k].kind !== 'same'; k++) {
      const st = middle[k];
      if (st.kind === 'del' && !moved.has(st.o)) dels.push(st.o);
      else if (st.kind === 'add') {
        all.push(st.e);
        if (!movedFrom.has(st.e)) adds.push(st.e);
      }
    }
    let next = 0;
    /** The blocks moved in before `e` (all of those left, with none). */
    const movedBefore = (e?: number) => {
      for (; next < all.length && all[next] !== e; next++)
        if (movedFrom.has(all[next])) paired.push({ kind: 'same', o: movedFrom.get(all[next])!, e: all[next] });
      if (e !== undefined) next++;
    };
    for (const st of pairUp(dels, adds, was, now)) {
      if (st.kind !== 'del') movedBefore(st.e);
      paired.push(st);
    }
    movedBefore();
  }
  return [
    ...Array.from({ length: p }, (_, k): Step => ({ kind: 'same', o: k, e: k })),
    ...paired,
    ...Array.from({ length: s }, (_, k): Step => ({ kind: 'same', o: a.length - s + k, e: b.length - s + k }))
  ];
}

/** How much work mapChars does, at most, across a whole text: cells of its tables, and characters searched. */
const SEARCH_BUDGET = 200_000_000;

/** New keys, none the text already uses or one already made. */
class Keys {
  private readonly used = new Set<string>();
  /** How much of SEARCH_BUDGET is left. */
  budget = SEARCH_BUDGET;
  constructor(
    blocks: readonly Pt[],
    private readonly make: KeyMaker
  ) {
    for (const b of blocks) {
      this.used.add(keyOf(b));
      if (b._type !== 'block') continue;
      for (const x of [...((b.children as Pt[] | undefined) ?? []), ...((b.markDefs as Pt[] | undefined) ?? [])]) this.used.add(keyOf(x));
      // A decorator of the author's own is named as a definition's key is: a new definition never takes its name.
      for (const c of (b.children as Pt[] | undefined) ?? [])
        if (c._type === 'span' && Array.isArray(c.marks)) for (const k of c.marks) if (typeof k === 'string') this.used.add(k);
    }
  }
  next(): string {
    for (let i = 0; ; i++) {
      const k = this.make();
      if (typeof k === 'string' && !this.used.has(k) && /^[A-Za-z0-9_-]{1,128}$/.test(k)) {
        this.used.add(k);
        return k;
      }
      if (i > 1000) throw new Error('No new key could be made.');
    }
  }
}

/** What the original block's words carried, child by child: its marks in order, those this keeps as they are, and the link it showed. */
interface Carried {
  text: string;
  /** Per original character, the child it is in. */
  child: Int32Array;
  marks: string[][];
  kept: string[][];
  link: Array<{ mark: string; id: string } | null>;
  /** The marks that are links an entry's text shows (a web address, an email address or a phone number). */
  links: Set<string>;
}

function carriedOf(b: Pt): Carried {
  const defs = defsOf(b);
  const children = b.children as Pt[];
  const text = children.map((c) => c.text as string).join('');
  const child = new Int32Array(text.length);
  const marks: string[][] = [];
  const kept: string[][] = [];
  const link: Carried['link'] = [];
  const links = new Set([...defs].filter(([, d]) => defLink(d)).map(([k]) => k));
  let at = 0;
  children.forEach((c, n) => {
    const own = (c.marks as string[] | undefined) ?? [];
    const read = readMarks(own, defs);
    marks.push(own);
    kept.push(read.kept);
    link.push(read.linkMark && read.span.link ? { mark: read.linkMark, id: linkId(read.span.link) } : null);
    child.fill(n, at, at + (c.text as string).length);
    at += (c.text as string).length;
  });
  return { text, child, marks, kept, link, links };
}

/** A word, a run of spaces or one other character: what mapChars sets against each other. */
const TOKEN = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu;
/** The most cells mapChars' table holds for one block: past it, each marked stretch is looked for whole. */
const MAX_TOKEN_CELLS = 4_000_000;

/** A letter, digit or underscore: within one word. */
const WORD = /[\p{L}\p{N}_]/u;
/** How many more places mapChars tries for a marked stretch whose first find is not where its word edges are. */
const MAX_TRIES = 8;

const isHigh = (u: number) => u >= 0xd800 && u <= 0xdbff;
const isLow = (u: number) => u >= 0xdc00 && u <= 0xdfff;
/** Whether `i` falls between the two code units of one character. */
const splits = (t: string, i: number) => i > 0 && i < t.length && isHigh(t.charCodeAt(i - 1)) && isLow(t.charCodeAt(i));
/** The whole character before `i`, and the one at it (empty at either end). */
const charBefore = (t: string, i: number) => (i <= 0 ? '' : i >= 2 && splits(t, i - 1) ? t.slice(i - 2, i) : t[i - 1]);
const charAt = (t: string, i: number) => (i >= t.length ? '' : String.fromCodePoint(t.codePointAt(i)!));
/** Whether `i` is inside a word, between two of its letters, read by whole characters. */
const inWord = (t: string, i: number) => i > 0 && i < t.length && WORD.test(charBefore(t, i)) && WORD.test(charAt(t, i));

/**
 * Where each of the original block's characters is in the edited words, or -1 where it is not. The whole words both
 * start and end with stay where they are; between them, the longest run of words both keep in order is matched word for
 * word, so a mark goes with its words when words around them, or among them, change. A marked stretch still unmatched
 * (part of a word changed around it, or a block too long to match word for word) is looked for whole between the words
 * matched on either side of it. Words a mark was on that are gone, or changed, take it with them.
 */
function mapChars(from: Carried, to: string, keys: Keys): Int32Array {
  const a = from.text;
  const n = a.length;
  const m = to.length;
  const map = new Int32Array(n).fill(-1);
  let p = 0;
  while (p < n && p < m && a[p] === to[p]) p++;
  // Back to the start of a word cut in two (`cat` is not the start of `catalog`), and never half of a character written
  // as two code units: one changed shares its first unit with the one before it.
  const cut = (i: number, k: number) => splits(a, i) || splits(to, k) || inWord(a, i) || inWord(to, k);
  while (p > 0 && cut(p, p)) p--;
  let s = 0;
  while (s < n - p && s < m - p && a[n - 1 - s] === to[m - 1 - s]) s++;
  while (s > 0 && cut(n - s, m - s)) s--;
  for (let i = 0; i < p; i++) map[i] = i;
  for (let i = n - s; i < n; i++) map[i] = i - n + m;
  const x = a.slice(p, n - s).match(TOKEN) ?? [];
  const y = to.slice(p, m - s).match(TOKEN) ?? [];
  const cells = (x.length + 1) * (y.length + 1);
  if (cells <= MAX_TOKEN_CELLS && cells <= keys.budget) {
    keys.budget -= cells;
    // Longest common subsequence of the words: within MAX_TOKEN_CELLS, the shorter side is at most 2,000 words long.
    const w = y.length + 1;
    const table = new Uint16Array(cells);
    for (let i = x.length - 1; i >= 0; i--)
      for (let j = y.length - 1; j >= 0; j--)
        table[i * w + j] = x[i] === y[j] ? table[(i + 1) * w + j + 1] + 1 : Math.max(table[(i + 1) * w + j], table[i * w + j + 1]);
    let i = 0;
    let j = 0;
    let ai = p;
    let bj = p;
    while (i < x.length && j < y.length) {
      if (x[i] === y[j] && table[i * w + j] === table[(i + 1) * w + j + 1] + 1) {
        for (let k = 0; k < x[i].length; k++) map[ai + k] = bj + k;
        ai += x[i++].length;
        bj += y[j++].length;
      } else if (table[(i + 1) * w + j] >= table[i * w + j + 1]) ai += x[i++].length;
      else bj += y[j++].length;
    }
  }
  // Each child's marks this keeps, as one name, worked out once.
  const markKey = from.kept.map((k, c) => (k.length || from.link[c] ? `${k.join('\u0000')}\u0001${from.link[c]?.mark ?? ''}` : ''));
  // Where the next matched character after each original one is in the edited words (the end, after the last).
  const next = new Int32Array(n + 1);
  next[n] = m;
  for (let i = n - 1; i >= 0; i--) next[i] = map[i] >= 0 ? map[i] : next[i + 1];
  let lo = 0;
  for (let i = 0; i < n;) {
    if (map[i] >= 0) {
      lo = map[i] + 1;
      i++;
      continue;
    }
    const key = markKey[from.child[i]];
    if (!key) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < n && map[j] < 0 && markKey[from.child[j]] === key) j++;
    const words = a.slice(i, j);
    const hi = next[j];
    if (words.trim() && hi - lo >= words.length && hi - lo <= keys.budget) {
      keys.budget -= hi - lo;
      // Where the marked words were whole words (or ended one), they still are: `cat` is not the start of `catalog`. A
      // few places are tried, each charged, never a character cut in two.
      const fits = (q: number) => {
        const at = lo + q;
        const end = at + words.length;
        return !splits(to, at) && !splits(to, end) && (inWord(a, i) || !inWord(to, at)) && (inWord(a, j) || !inWord(to, end));
      };
      const within = to.slice(lo, hi);
      let q = within.indexOf(words);
      for (let tries = 0; q >= 0 && !fits(q); tries++) {
        if (tries >= MAX_TRIES || keys.budget < hi - lo) q = -1;
        else {
          keys.budget -= hi - lo;
          q = within.indexOf(words, q + 1);
        }
      }
      if (q >= 0) {
        for (let k = i; k < j; k++) map[k] = lo + q + (k - i);
        lo += q + words.length;
      }
    }
    i = j;
  }
  return map;
}

/**
 * The block of words `u`, written as Portable Text. Rewriting `orig` (read as `was`), it keeps the original's key and
 * fields, its style, list kind and level where the edit leaves them meaning the same, and the marks this does not edit
 * over the words still there, with their definitions; a link keeps its definition where its words are still there.
 */
function writeBlock(u: Unit, keys: Keys, orig?: Pt, was?: Unit): Pt {
  const key = orig ? keyOf(orig) : keys.next();
  const out: Pt = {};
  if (orig)
    for (const [k, x] of Object.entries(orig))
      if (!['_type', '_key', 'style', 'listItem', 'level', 'children', 'markDefs'].includes(k)) out[k] = x;
  const origList = !!orig && typeof orig.listItem === 'string' && !!orig.listItem;
  let style: unknown;
  if (isList(u.type)) {
    style = origList && typeof orig!.style === 'string' ? orig!.style : 'normal';
    out.listItem = origList && was?.type === u.type ? orig!.listItem : u.type === 'ol' ? 'number' : 'bullet';
    const level = orig?.level;
    const own =
      origList && was?.depth === u.depth && typeof level === 'number' && Number.isInteger(level) && level >= 1 && level <= MAX_PT_LEVEL;
    out.level = own ? level : u.depth + 1;
  } else
    style = orig && !origList && was?.type === u.type && typeof orig.style === 'string' ? orig.style : u.type === 'p' ? 'normal' : u.type;
  const text = u.spans.map((x) => x.text).join('');
  const carried = orig ? carriedOf(orig) : null;
  // Per edited character, the original character there.
  const back = new Int32Array(text.length).fill(-1);
  if (carried) mapChars(carried, text, keys).forEach((j, i) => j >= 0 && (back[j] = i));
  /** The original child an edited character is in, or -1 for a new one. */
  const childAt = (j: number) => (back[j] >= 0 ? carried!.child[back[j]] : -1);
  const defs = orig ? defsOf(orig) : new Map<string, Pt>();
  const used = new Set<string>();
  const made = new Map<string, Pt>();
  const children: Array<{ text: string; marks: string[] }> = [];
  let at = 0;
  for (const span of u.spans) {
    const start = at;
    at += span.text.length;
    const id = span.link ? linkId(span.link) : null;
    /** Whether original child `c` showed the link this span has: its definition, and any other link on it, go on. */
    const sameLink = (c: number) => c >= 0 && id !== null && carried!.link[c]?.id === id;
    // Words that did not show it: the definition it had where its words still are, or a new one.
    let linkMark: string | undefined;
    if (span.link) {
      for (let j = start; j < at && !linkMark; j++) if (sameLink(childAt(j))) linkMark = carried!.link[childAt(j)]!.mark;
      if (!linkMark) {
        const found = made.get(id!);
        if (found) linkMark = found._key as string;
        else {
          const href =
            span.link.type === 'email'
              ? `mailto:${span.link.target}`
              : span.link.type === 'tel'
                ? `tel:${span.link.target}`
                : span.link.target;
          const def = { _type: 'link', _key: keys.next(), href };
          made.set(id!, def);
          linkMark = def._key;
        }
      }
    }
    /**
     * The marks of words from original child `c` (-1 for new words): its own, in its order, less what the edit took off.
     * Its other links stay while the words keep a link, the one shown last; with none, none is left to show instead.
     */
    const marksOf = (c: number): string[] => {
      const marks: string[] = [];
      const shown = c >= 0 ? carried!.link[c]?.mark : undefined;
      for (const k of c >= 0 ? carried!.marks[c] : []) {
        const keep =
          k === 'strong'
            ? span.strong
            : k === 'em'
              ? span.em
              : k === 'code'
                ? span.code
                : !carried!.links.has(k) || (!!span.link && (k !== shown || sameLink(c)));
        if (keep && !marks.includes(k)) marks.push(k);
      }
      for (const d of ['strong', 'em', 'code'] as const) if (span[d] && !marks.includes(d)) marks.push(d);
      // The link shown goes last, as an entry's text shows the last link a span has; moved only when another follows it.
      const last = sameLink(c) ? shown : linkMark;
      if (last) {
        const at = marks.indexOf(last);
        if (at < 0) marks.push(last);
        else if (marks.slice(at + 1).some((k) => carried?.links.has(k))) {
          marks.splice(at, 1);
          marks.push(last);
        }
      }
      return marks;
    };
    // Split where the original child changes: the marks carried over change there.
    let from = start;
    for (let j = start + 1; j <= at; j++) {
      if (j < at && childAt(j) === childAt(from)) continue;
      const marks = marksOf(childAt(from));
      const piece = text.slice(from, j);
      const last = children[children.length - 1];
      if (last && same(last.marks, marks)) last.text += piece;
      else children.push({ text: piece, marks });
      for (const k of marks) used.add(k);
      from = j;
    }
  }
  // An unchanged child keeps its key: the first of the original's with its words and marks.
  const childKeys = new Map<string, string[]>();
  for (const c of orig ? (orig.children as Pt[]) : []) {
    const id = `${c.text as string}\u0000${JSON.stringify(c.marks ?? [])}`;
    const list = childKeys.get(id);
    if (list) list.push(keyOf(c));
    else childKeys.set(id, [keyOf(c)]);
  }
  const taken = new Map<string, number>();
  const written = children.map((c) => {
    const id = `${c.text}\u0000${JSON.stringify(c.marks)}`;
    const n = taken.get(id) ?? 0;
    taken.set(id, n + 1);
    return { _key: childKeys.get(id)?.[n] ?? keys.next(), _type: 'span', marks: c.marks, text: c.text };
  });
  const markDefs = [
    ...[...defs.values()].filter((d) => used.has(d._key as string)),
    ...[...made.values()].filter((d) => used.has(d._key as string))
  ];
  return { _type: 'block', _key: key, style, ...out, markDefs, children: written };
}

/**
 * A run written back against the run it was read from: blocks left as they were exactly as Sanity held them, changed
 * ones rewritten in their place, new ones with keys of their own. An empty line goes with the block before it (the
 * run's first ones stay at its start); one after a deleted block goes with it.
 */
function writeRun(run: readonly Entry[], edited: readonly Unit[], keys: Keys): Pt[] {
  const visible: Entry[] = [];
  /** The empty lines after each visible block, and before the first (at -1). */
  const after = new Map<number, Pt[]>([[-1, []]]);
  for (const e of run) {
    if (e.unit) {
      visible.push(e);
      after.set(visible.length - 1, []);
    } else after.get(visible.length - 1)!.push(e.pt);
  }
  if (
    same(
      visible.map((e) => e.unit),
      edited
    )
  )
    return run.map((e) => e.pt);
  const words = (u: Unit) => u.spans.map((x) => x.text).join('');
  const was = visible.map((e) => words(e.unit!));
  const now = edited.map(words);
  const out: Pt[] = [...after.get(-1)!];
  /** Each block of words written, by its place in `out`, with the depth the author gave it. */
  const placed: Array<{ at: number; unit: Unit }> = [];
  for (const step of align(
    visible.map((e) => signature(e.unit!)),
    edited.map(signature),
    was,
    now
  )) {
    if (step.kind === 'del') continue;
    placed.push({ at: out.length, unit: edited[step.e] });
    if (step.kind === 'same') out.push(visible[step.o].pt, ...after.get(step.o)!);
    else if (step.kind === 'pair')
      out.push(writeBlock(edited[step.e], keys, visible[step.o].pt, visible[step.o].unit!), ...after.get(step.o)!);
    else out.push(writeBlock(edited[step.e], keys));
  }
  // A list item keeps its own level only where it still reads at the depth the author sees: a block next to it put in
  // or taken out can change how a level reads (it is at most one deeper than the item before it).
  let prev = -1;
  for (const { at, unit } of placed) {
    if (!isList(unit.type)) {
      prev = -1;
      continue;
    }
    const reads = Math.min(levelOf(out[at].level) - 1, prev + 1, MAX_LIST_DEPTH);
    if (reads !== unit.depth) out[at] = { ...out[at], level: unit.depth + 1 };
    prev = unit.depth;
  }
  return out;
}

/** An edit that cannot be written as the author wrote it, and why, in words for them. */
export class TextRefused extends Error {}

/**
 * `orig` (the text as Sanity holds it now, absent as undefined) with `value`'s runs written in: the blocks kept stay as
 * they are, where they are. Null when it cannot be: `orig` is not a text edited here, or `value` is not one of its
 * edits (another layout of kept blocks, or a block Portable Text's words do not hold). TextRefused when the result is
 * beyond the bounds, or would not read back as the author wrote it.
 */
export function writePortableText(orig: unknown, value: DraftRichText, newKey: KeyMaker = randomKey): Pt[] | null {
  const s = split(orig);
  if (!s) return null;
  if (
    value.runs.length !== s.runs.length ||
    value.kept.length !== s.kept.length ||
    value.kept.some((k, i) => !k || k.key !== keyOf(s.kept[i].pt))
  )
    return null;
  const edited: Unit[][] = [];
  for (const run of value.runs) {
    const units = Array.isArray(run) ? unitsOfRich(run) : null;
    if (!units) return null;
    edited.push(units);
  }
  const keys = new Keys(Array.isArray(orig) ? (orig as Pt[]) : [], newKey);
  const out: Pt[] = [];
  s.runs.forEach((run, i) => {
    out.push(...writeRun(run, edited[i], keys));
    if (i < s.kept.length) out.push(s.kept[i].pt);
  });
  // Within the bounds it is read with, and as Portable Text has it (keys, spans).
  if (!checked(out)) throw new TextRefused('The text is too long to save here: edit it in Sanity Studio.');
  // And it reads back as the author wrote it, every run and every kept block: what would not is never sent.
  const back = split(out);
  const words = (run: readonly Entry[]) => run.flatMap((e) => (e.unit ? [signature(e.unit)] : []));
  if (!back || back.kept.length !== s.kept.length || back.runs.some((run, i) => !same(words(run), edited[i].map(signature))))
    throw new TextRefused(
      'Part of the text would not read back as written (a link whose address Sanity’s text does not keep, say). Change it, or edit it in Sanity Studio.'
    );
  return out;
}
