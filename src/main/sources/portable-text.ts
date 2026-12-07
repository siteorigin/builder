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

/** A text split into its runs of words and the blocks kept between them: always one run more than kept blocks. */
interface Split {
  runs: Entry[][];
  kept: Pt[];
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
const levelOf = (v: unknown) => Math.min(MAX_PT_LEVEL, Math.max(1, Math.floor(Number(v) || 1)));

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

/** Whether the editor's text form gives `rich` back exactly: what it does not, the author could not leave as it is. */
const roundTrips = (rich: RichText) => same(draftTextOf(draftTextForm(rich)), rich);

/** A unit alone as an entry's text, at the top: what its own words and marks are, wherever it is. */
const alone = (u: Unit): RichText =>
  isList(u.type) ? [{ type: u.type, items: [u.spans] }] : [{ type: u.type as TextType, spans: u.spans }];

/**
 * `v` split into runs of blocks of words and the blocks kept between them, or null when it is not a text this edits
 * (damaged, too large, or one whose words the text form would not give back). Absent, it is one empty run.
 */
function split(v: unknown): Split | null {
  if (v === undefined || v === null) return { runs: [[]], kept: [] };
  if (!checked(v)) return null;
  const runs: Entry[][] = [[]];
  const kept: Pt[] = [];
  for (const b of v) {
    const words = b._type === 'block' && (b.children as Pt[]).every((c) => c._type === 'span');
    const unit = words ? unitOf(b) : null;
    // Words whose formatting the text form would change are kept, as a picture is: shown, never rewritten.
    if (words && (!unit || roundTrips(alone(unit)))) runs[runs.length - 1].push({ pt: b, unit });
    else {
      kept.push(b);
      runs.push([]);
    }
  }
  // Each run's items follow one another as an entry's text holds them; and the run as a whole reads back as it is.
  for (const run of runs) {
    const visible = run.filter((e) => e.unit);
    const units = normalize(visible.map((e) => e.unit!));
    visible.forEach((e, i) => (e.unit = units[i]));
    if (!roundTrips(richOf(units))) return null;
  }
  return { runs, kept };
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
function labelOf(b: Pt): string {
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
    return words ? `Words with something inline: ${words}` : 'Words with something inline';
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
  const kept: KeptBlock[] = s.kept.map((b) => ({ key: keyOf(b), label: labelOf(b) }));
  return { runs: s.runs.map((run) => richOf(run.flatMap((e) => (e.unit ? [e.unit] : [])))), kept };
}

// ---------------------------------------------------------------------------
// Writing an edited text back
// ---------------------------------------------------------------------------

/** A new `_key`, as Sanity Studio makes them: twelve hexadecimal digits. */
export type KeyMaker = () => string;
const randomKey: KeyMaker = () => randomBytes(6).toString('hex');

/** What the author sees of a block: its kind, depth, words, marks and where its links go. */
const signature = (u: Unit) =>
  JSON.stringify([u.type, u.depth, u.spans.map((s) => [s.text, !!s.strong, !!s.em, !!s.code, s.link ? linkId(s.link) : ''])]);

/** How the original blocks of a run go to the edited ones: kept as they were, rewritten as one, deleted, or new. */
type Step = { kind: 'same' | 'pair'; o: number; e: number } | { kind: 'del'; o: number } | { kind: 'add'; e: number };

/** The most pairs of blocks pairUp weighs in one stretch: past it, the blocks taken out pair with those put in by place. */
const MAX_PAIRINGS = 40_000;

/**
 * The blocks taken out of a stretch (`dels`) paired with those put in (`adds`), in order: each pair as alike as can be
 * (`likeness`, the words they share at their start and end), so a block edited beside a new one keeps its own key and
 * marks rather than handing them to the new one. Any two may pair, so a stretch keeps as many keys as it can.
 */
function pairUp(dels: readonly number[], adds: readonly number[], likeness: (o: number, e: number) => number): Step[] {
  const n = dels.length;
  const m = adds.length;
  if (!n || !m || n * m > MAX_PAIRINGS) {
    const out: Step[] = [];
    for (let x = 0; x < Math.max(n, m); x++)
      out.push(
        x < n && x < m ? { kind: 'pair', o: dels[x], e: adds[x] } : x < n ? { kind: 'del', o: dels[x] } : { kind: 'add', e: adds[x] }
      );
    return out;
  }
  // Best total from (i, j) on: a pair is worth its likeness twice over, plus one for the key it keeps.
  const w = m + 1;
  const best = new Float64Array((n + 1) * w);
  const like = (i: number, j: number) => 2 * likeness(dels[i], adds[j]) + 1;
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      best[i * w + j] = Math.max(best[(i + 1) * w + j + 1] + like(i, j), best[(i + 1) * w + j], best[i * w + j + 1]);
  const out: Step[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (best[i * w + j] === best[(i + 1) * w + j + 1] + like(i, j)) out.push({ kind: 'pair', o: dels[i++], e: adds[j++] });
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
function align(a: readonly string[], b: readonly string[], likeness: (o: number, e: number) => number): Step[] {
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
  // Each stretch of deletions and additions between kept blocks: the first ones taken out paired with the first put in.
  const paired: Step[] = [];
  for (let k = 0; k < middle.length;) {
    if (middle[k].kind === 'same') {
      paired.push(middle[k++]);
      continue;
    }
    const dels: number[] = [];
    const adds: number[] = [];
    for (; k < middle.length && middle[k].kind !== 'same'; k++) {
      const st = middle[k];
      if (st.kind === 'del') dels.push(st.o);
      else if (st.kind === 'add') adds.push(st.e);
    }
    paired.push(...pairUp(dels, adds, likeness));
  }
  return [
    ...Array.from({ length: p }, (_, k): Step => ({ kind: 'same', o: k, e: k })),
    ...paired,
    ...Array.from({ length: s }, (_, k): Step => ({ kind: 'same', o: a.length - s + k, e: b.length - s + k }))
  ];
}

/** How much text the search for words that moved within a changed block reads, at most, across a whole text. */
const SEARCH_BUDGET = 20_000_000;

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
    }
  }
  next(): string {
    for (let i = 0; ; i++) {
      const k = this.make();
      if (!this.used.has(k) && /^[A-Za-z0-9_-]{1,128}$/.test(k)) {
        this.used.add(k);
        return k;
      }
      if (i > 1000) throw new Error('No new key could be made.');
    }
  }
}

/** What the original block's words carried, char by char: the marks this keeps as they are, and the link it showed. */
interface Carried {
  text: string;
  /** Per original character, the child it is in. */
  child: Int32Array;
  kept: string[][];
  link: Array<{ mark: string; id: string } | null>;
}

function carriedOf(b: Pt): Carried {
  const defs = defsOf(b);
  const children = b.children as Pt[];
  const text = children.map((c) => c.text as string).join('');
  const child = new Int32Array(text.length);
  const kept: string[][] = [];
  const link: Carried['link'] = [];
  let at = 0;
  children.forEach((c, n) => {
    const read = readMarks((c.marks as string[] | undefined) ?? [], defs);
    kept.push(read.kept);
    link.push(read.linkMark && read.span.link ? { mark: read.linkMark, id: linkId(read.span.link) } : null);
    child.fill(n, at, at + (c.text as string).length);
    at += (c.text as string).length;
  });
  return { text, child, kept, link };
}

/**
 * Where each of the original block's characters is in the edited words, or -1 where it is not: the words both start
 * and end with stay where they are, and each stretch of marked words between them (an underline, a link) is looked for
 * whole, in order, so a mark goes with its words when the words around them change. Words a mark was on that are gone,
 * or changed, take it with them.
 */
function mapChars(from: Carried, to: string, keys: Keys): Int32Array {
  const a = from.text;
  const n = a.length;
  const m = to.length;
  const map = new Int32Array(n).fill(-1);
  let p = 0;
  while (p < n && p < m && a[p] === to[p]) p++;
  let s = 0;
  while (s < n - p && s < m - p && a[n - 1 - s] === to[m - 1 - s]) s++;
  for (let i = 0; i < p; i++) map[i] = i;
  for (let i = n - s; i < n; i++) map[i] = i - n + m;
  // The marked stretches of the middle, each a run of characters in children with the same marks.
  const marked = (i: number) => from.kept[from.child[i]].length > 0 || from.link[from.child[i]] !== null;
  const markKey = (i: number) => {
    const c = from.child[i];
    return `${from.kept[c].join('\u0000')}\u0001${from.link[c]?.mark ?? ''}`;
  };
  let cursor = p;
  for (let i = p; i < n - s;) {
    if (!marked(i)) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < n - s && marked(j) && markKey(j) === markKey(i)) j++;
    const words = a.slice(i, j);
    const end = m - s;
    if (keys.budget > 0 && words.trim()) {
      keys.budget -= Math.max(1, end - cursor);
      const q = to.indexOf(words, cursor);
      if (q >= 0 && q + words.length <= end) {
        for (let k = i; k < j; k++) map[k] = q + (k - i);
        cursor = q + words.length;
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
    out.level = origList && was?.depth === u.depth ? orig!.level : u.depth + 1;
  } else
    style = orig && !origList && was?.type === u.type && typeof orig.style === 'string' ? orig.style : u.type === 'p' ? 'normal' : u.type;
  const text = u.spans.map((x) => x.text).join('');
  const carried = orig ? carriedOf(orig) : null;
  const map = carried ? mapChars(carried, text, keys) : null;
  // Per edited character, the original character there.
  const back = new Int32Array(text.length).fill(-1);
  if (map) map.forEach((j, i) => j >= 0 && (back[j] = i));
  const defs = orig ? defsOf(orig) : new Map<string, Pt>();
  const used = new Set<string>();
  const made = new Map<string, Pt>();
  const children: Pt[] = [];
  const childKeys = new Map<string, string[]>();
  if (orig)
    for (const c of orig.children as Pt[]) {
      const id = `${c.text as string}\u0000${JSON.stringify(c.marks ?? [])}`;
      childKeys.set(id, [...(childKeys.get(id) ?? []), keyOf(c)]);
    }
  let at = 0;
  for (const span of u.spans) {
    const start = at;
    at += span.text.length;
    let linkMark: string | undefined;
    if (span.link) {
      const id = linkId(span.link);
      // The definition the link had where its words still are, or a new one.
      for (let j = start; j < at && !linkMark; j++) {
        const i = back[j];
        const l = i >= 0 ? carried!.link[carried!.child[i]] : null;
        if (l && l.id === id) linkMark = l.mark;
      }
      if (!linkMark) {
        const found = made.get(id);
        if (found) linkMark = found._key as string;
        else {
          const href =
            span.link.type === 'email'
              ? `mailto:${span.link.target}`
              : span.link.type === 'tel'
                ? `tel:${span.link.target}`
                : span.link.target;
          const def = { _type: 'link', _key: keys.next(), href };
          made.set(id, def);
          linkMark = def._key;
        }
      }
    }
    const own = [
      ...(span.strong ? ['strong'] : []),
      ...(span.em ? ['em'] : []),
      ...(span.code ? ['code'] : []),
      ...(linkMark ? [linkMark] : [])
    ];
    // Split where the marks carried over change.
    let from = start;
    const keptAt = (j: number) => (back[j] >= 0 ? carried!.kept[carried!.child[back[j]]] : []);
    for (let j = start + 1; j <= at; j++) {
      if (j < at && keptAt(j).join('\u0000') === keptAt(from).join('\u0000')) continue;
      const marks = [...own, ...keptAt(from).filter((k) => !own.includes(k))];
      const piece = text.slice(from, j);
      const last = children[children.length - 1];
      if (last && JSON.stringify(last.marks) === JSON.stringify(marks)) last.text = (last.text as string) + piece;
      else children.push({ _type: 'span', text: piece, marks });
      for (const k of marks) used.add(k);
      from = j;
    }
  }
  for (const c of children) {
    const id = `${c.text as string}\u0000${JSON.stringify(c.marks)}`;
    const reuse = childKeys.get(id)?.shift();
    c._key = reuse ?? keys.next();
  }
  const markDefs = [
    ...[...defs.values()].filter((d) => used.has(d._key as string)),
    ...[...made.values()].filter((d) => used.has(d._key as string))
  ];
  return {
    _type: 'block',
    _key: key,
    style,
    ...out,
    markDefs,
    children: children.map((c) => ({ _key: c._key, _type: 'span', marks: c.marks, text: c.text }))
  };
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
    (o, e) => likeness(was[o], now[e])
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

/** Whether a written text is within the bounds it is read with. */
function fits(blocks: readonly Pt[]): boolean {
  if (blocks.length > MAX_PT_BLOCKS) return false;
  let nodes = 0;
  for (const b of blocks) {
    nodes += 1 + (b._type === 'block' ? (b.children as unknown[]).length + ((b.markDefs as unknown[] | undefined)?.length ?? 0) : 0);
    if (nodes > MAX_PT_NODES) return false;
  }
  return true;
}

/**
 * `orig` (the text as Sanity holds it now, absent as undefined) with `value`'s runs written in: the blocks kept stay as
 * they are, where they are. Null when it cannot be: `orig` is not a text edited here, `value` is not one of its edits
 * (another layout of kept blocks, or a block Portable Text's words do not hold), or the result is beyond the bounds.
 */
export function writePortableText(orig: unknown, value: DraftRichText, newKey: KeyMaker = randomKey): Pt[] | null {
  const s = split(orig);
  if (!s) return null;
  if (
    value.runs.length !== s.runs.length ||
    value.kept.length !== s.kept.length ||
    value.kept.some((k, i) => !k || k.key !== keyOf(s.kept[i]))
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
    if (i < s.kept.length) out.push(s.kept[i]);
  });
  return fits(out) ? out : null;
}
