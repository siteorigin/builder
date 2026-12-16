import type { LinkCount, LinkRel, LinkValue } from './types';
import { readablePath } from './routes';
import { canonicalRels, linkRels, linkTitle } from './link-rel';
import { linkCount, withCount } from './link-count';
import { COLLECTION_ID_RE, TERM_ID_RE, isTermId } from './collections';
import { RSS_HREF } from './rss-files';
import { codeLang } from './code-lang';
import { ListNumbers } from './list-starts';
import { storefrontPath, storefrontTarget } from './storefront/routes';

/**
 * Structured rich text: the canonical stored form of every rich text value.
 *
 * Inline links hold a LinkValue, so a link to a page stores the page's ID and is counted, rewritten and validated
 * like any other link. Plain strings are only an input form (from the AI tools, the inspector and older documents).
 */

export interface RichSpan {
  text: string;
  strong?: boolean;
  em?: boolean;
  /** Code within a line (`<code>`): kept only in collection entries' text. */
  code?: boolean;
  /**
   * The ID the words from here on render, which a link to this place in the text names (#6187): a footnote's, or the
   * number that leads to it. Kept only in collection entries' text. Like a heading's (RichTextBlock.id), one text gives
   * an ID to one place at most.
   */
  id?: string;
  link?: LinkValue;
}
/**
 * `h2` is kept only in collection entries' text, an article's own sections under its title (see normalizeRichText), as
 * is `pre`: a block of code, whose one unmarked span keeps its text exactly as written, every space and line of it.
 */
export type RichTextBlockType = 'p' | 'h2' | 'h3' | 'h4' | 'blockquote' | 'pre';
export type RichListType = 'ul' | 'ol' | 'check';
export interface RichTextBlock {
  type: RichTextBlockType;
  spans: RichSpan[];
  /** A block of code's language, as a fence names it (```` ```bash ````): only on `pre`, absent when none is named. */
  lang?: string;
  /**
   * Only on a heading (`h2`, `h3`, `h4`): the ID it renders, which a link to that part of the page names (#6258), as an
   * imported page's subheading keeps the one it had. One text gives an ID to one heading at most.
   */
  id?: string;
}

/** The IDs a heading, or a place within a line, can render in rich text: as a node's anchor (see engine/upsert.ts). */
export const HEADING_ID_RE = /^[A-Za-z][\w-]{0,60}$/;
const HEADINGS: readonly string[] = ['h2', 'h3', 'h4'];
/** Whether a block of `type` can render an ID (see RichTextBlock.id). */
export const takesHeadingId = (type: string): boolean => HEADINGS.includes(type);
/** The ID a block of rich text renders (see RichTextBlock.id), or undefined. */
export const blockId = (b: RichBlock): string | undefined =>
  takesHeadingId(b.type) && typeof (b as RichTextBlock).id === 'string' ? (b as RichTextBlock).id : undefined;

/** The ID a run of words renders (see RichSpan.id), or undefined. */
const placeId = (s: RichSpan): string | undefined => (typeof s.id === 'string' && HEADING_ID_RE.test(s.id) ? s.id : undefined);
/**
 * The ID a place keeps from a page elsewhere (an article a source syncs, #6187): the one it had, where a link here can
 * name it. Any other (one that begins with a digit, as Ghost gives "2026 plans", a long heading's, one in another
 * script) becomes one made from it, the same each time, so a link to the old one is known to go there too.
 */
export function localPlaceId(id: string): string | undefined {
  if (!id || /\s/.test(id) || id.length > 2000) return undefined;
  if (HEADING_ID_RE.test(id)) return id;
  if (/^\d/.test(id) && HEADING_ID_RE.test(`s-${id}`)) return `s-${id}`;
  // FNV-1a: what tells apart two IDs whose letters a short one cannot keep.
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 0x01000193) >>> 0;
  const words = id.replace(/[^\w-]+/g, '-').replace(/^[^A-Za-z]+/, '');
  return `${words.slice(0, 50).replace(/-+$/, '') || 's'}-${hash.toString(36)}`;
}

/** A place in a text that a link can go to: the ID it renders, and the words there. */
export interface TextPlace {
  id: string;
  words: string;
  /** Whether it is a heading, rather than a place within a line. */
  heading: boolean;
}
/** Every place in a text that a link can go to, its headings and its places within a line, in reading order. */
export function textPlaces(blocks: unknown): TextPlace[] {
  const out: TextPlace[] = [];
  for (const b of Array.isArray(blocks) ? blocks : []) {
    if (!isRichBlock(b)) continue;
    const own = blockId(b);
    if (own) out.push({ id: own, words: oneLine(spansText((b as RichTextBlock).spans)), heading: true });
    for (const run of spanRuns(b))
      (Array.isArray(run) ? run : []).forEach((s, i) => {
        const id = s && typeof s === 'object' ? placeId(s) : undefined;
        if (id) out.push({ id, words: oneLine(spansText(run.slice(i))), heading: false });
      });
  }
  return out;
}

export { codeLang };
/** The language a fence's opening line names: the first word after its backticks, when it is a language name. */
export const fenceLang = (line: string): string | undefined =>
  codeLang(
    line
      .replace(/^\s*`+/, '')
      .trim()
      .split(/\s+/)[0]
  );
/**
 * A list. In an article, a list inside a list item is a block of its own with a `depth` (1 and deeper, absent at the
 * top): it belongs to the last item of the nearest list before it one level up, and keeps its own kind. The list's
 * items after it go on in a block of their own, so `ul[a] ol₁[x] ul[b]` is one bulleted list whose item `a` holds a
 * numbered one. An item with no words of its own is kept only where a deeper list follows it: that list is all it holds.
 *
 * `start` is the number a numbered list begins at, and begins a list of its own. Without one, the items go on from the
 * numbered list they resume or follow at their level, and begin at 1 where there is none. Canonical text (cleanBlocks)
 * never holds a `start` that says what its place says already: 1 is kept only where a list begins again right after another.
 */
export interface RichListBlock {
  type: RichListType;
  items: RichSpan[][];
  depth?: number;
  start?: number;
}
/**
 * A table between the paragraphs of an article: rows of cells, every row as wide as the widest, `head` when the first row
 * is a row of column headings. An empty cell is an empty run. Kept only in collection entries' text.
 */
export interface RichTableBlock {
  type: 'table';
  rows: RichSpan[][][];
  head?: true;
}
/** A thematic break (`<hr>`) between the sections of an article. Kept only in collection entries' text. */
export interface RichRuleBlock {
  type: 'hr';
}
/**
 * A library picture between the paragraphs of an article, with its own description and an optional caption shown
 * under it. Kept only in collection entries' text. `alt` is kept while `decorative` is on, so turning it off again
 * brings the description back; a decorative picture is described as nothing on the page.
 */
export interface RichImageBlock {
  type: 'image';
  assetId: string;
  alt: string;
  caption?: string;
  decorative?: true;
}
export type RichBlock = RichTextBlock | RichListBlock | RichImageBlock | RichTableBlock | RichRuleBlock;
export type RichText = RichBlock[];

const TEXT_BLOCKS: readonly string[] = ['p', 'h2', 'h3', 'h4', 'blockquote', 'pre'];
const LIST_BLOCKS: readonly string[] = ['ul', 'ol', 'check'];
/** How deep lists inside list items go: the depth of the deepest. */
export const MAX_LIST_DEPTH = 7;
/** The highest number a numbered list begins at, as Markdown reads one; the lowest is 0. */
export const MAX_LIST_START = 999_999_999;
/** Whether `n` is a number a numbered list can begin at. */
export const isListStart = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= MAX_LIST_START;
/** The most columns a table has, and the most cells. */
export const MAX_TABLE_COLUMNS = 30;
export const MAX_TABLE_CELLS = 5000;

export const isListBlock = (b: RichBlock): b is RichListBlock => LIST_BLOCKS.includes(b.type);
export const isImageBlock = (b: RichBlock): b is RichImageBlock => b.type === 'image';
export const isTableBlock = (b: RichBlock): b is RichTableBlock => b.type === 'table';
export const isRuleBlock = (b: RichBlock): b is RichRuleBlock => b.type === 'hr';
/** A block of text of its own: a paragraph, a heading, a quote or a block of code. */
export const isTextBlock = (b: RichBlock): b is RichTextBlock => TEXT_BLOCKS.includes(b.type);

/** The runs of text a block holds, in reading order: one per list item or table cell, the block's own, or none. */
export const spanRuns = (b: RichBlock): RichSpan[][] =>
  isListBlock(b) ? b.items : isTableBlock(b) ? b.rows.flat() : isTextBlock(b) ? [b.spans] : [];

/** The same block with every run of its text given to `fn`, its shape kept (a link rewritten, say). */
export function mapRuns(b: RichBlock, fn: (run: RichSpan[]) => RichSpan[]): RichBlock {
  if (isListBlock(b)) return { ...b, items: b.items.map(fn) };
  if (isTableBlock(b)) return { ...b, rows: b.rows.map((r) => r.map(fn)) };
  if (isTextBlock(b)) return { ...b, spans: fn(b.spans) };
  return b;
}

const isRun = (v: unknown) => Array.isArray(v) && v.every((s) => !!s && typeof s === 'object');

export function isRichBlock(v: unknown): v is RichBlock {
  if (!v || typeof v !== 'object') return false;
  const b = v as {
    type?: unknown;
    spans?: unknown;
    items?: unknown;
    rows?: unknown;
    depth?: unknown;
    start?: unknown;
    head?: unknown;
    assetId?: unknown;
    alt?: unknown;
    caption?: unknown;
    decorative?: unknown;
    lang?: unknown;
    id?: unknown;
  };
  if (typeof b.type !== 'string') return false;
  // Only a heading renders an ID, and only one a link can name (#6258).
  if (b.id !== undefined && (!takesHeadingId(b.type) || typeof b.id !== 'string' || !HEADING_ID_RE.test(b.id))) return false;
  // A picture's fields are each what they claim to be: text damaged by a hand edit is no picture, and is reported.
  if (b.type === 'image')
    return (
      typeof b.assetId === 'string' &&
      (b.alt === undefined || typeof b.alt === 'string') &&
      (b.caption === undefined || typeof b.caption === 'string') &&
      (b.decorative === undefined || typeof b.decorative === 'boolean')
    );
  if (b.type === 'hr') return true;
  if (b.type === 'table')
    return (
      Array.isArray(b.rows) &&
      b.rows.every((r) => Array.isArray(r) && r.every(isRun)) &&
      (b.head === undefined || typeof b.head === 'boolean')
    );
  if (LIST_BLOCKS.includes(b.type))
    return (
      Array.isArray(b.items) &&
      (b.depth === undefined || (Number.isInteger(b.depth) && (b.depth as number) >= 0)) &&
      (b.start === undefined || (b.type === 'ol' && isListStart(b.start)))
    );
  // Only a block of code names a language, and only one a fence could.
  if (b.lang !== undefined && (b.type !== 'pre' || !codeLang(b.lang))) return false;
  return TEXT_BLOCKS.includes(b.type) && Array.isArray(b.spans);
}

/** Whether rich text holds anything only an article keeps: a section heading, a picture, code, a table, a rule or a list inside a list. */
export function articleOnly(b: RichBlock): string | null {
  if (b.type === 'h2') return 'section headings (h2)';
  if (b.type === 'image') return 'pictures';
  if (b.type === 'pre') return 'blocks of code';
  if (b.type === 'table') return 'tables';
  if (b.type === 'hr') return 'horizontal rules';
  if (isListBlock(b) && b.depth) return 'lists inside list items';
  // Damaged text (a hand edit) holds runs that are not lists of spans: none of them is code.
  const holds = (what: (s: RichSpan) => unknown) =>
    spanRuns(b).some((run) => Array.isArray(run) && run.some((s) => !!s && typeof s === 'object' && what(s)));
  return holds((s) => s.code) ? 'code' : holds((s) => s.id) ? 'places within a line for links to go to' : null;
}

/** Text of a picture's description or caption as a page shows it: one line, spaces collapsed. */
const oneLine = (v: unknown) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Rich text as text outside an article keeps it (a custom field's): a section heading a heading of the next level, a
 * picture and a rule left out, code and a place links go to their words, a block of code a paragraph of its lines, a table a paragraph a row (its
 * cells parted by " · "), and lists inside lists their outer list's items. With `keepSectionHeadings`, a section heading
 * stays one (plain words), for a caller that gives each its own section (#2773).
 */
export function withoutArticleForms(blocks: RichText, { keepSectionHeadings = false }: { keepSectionHeadings?: boolean } = {}): RichText {
  const plain = (run: RichSpan[]) => run.map(({ code: _code, id: _id, ...s }) => s);
  const out: RichBlock[] = [];
  /** The kind of the list at the top that lists inside its items join. */
  let top: RichListType | null = null;
  for (const b of withListStarts(blocks)) {
    if (!isListBlock(b)) top = null;
    if (isImageBlock(b) || isRuleBlock(b)) continue;
    if (isTableBlock(b)) out.push(...tableAsParagraphs(b, plain));
    else if (isListBlock(b)) {
      const own = !b.depth || !top;
      if (own) top = b.type;
      out.push({ type: top!, items: b.items.map(plain), ...(own && b.start !== undefined ? { start: b.start } : {}) });
    } else if (isTextBlock(b)) {
      const type = b.type === 'h2' && !keepSectionHeadings ? 'h3' : b.type === 'pre' ? 'p' : b.type;
      // A heading keeps its ID as the heading it becomes (#6258).
      const id = blockId(b);
      out.push({ type, spans: plain(b.spans), ...(id && takesHeadingId(type) ? { id } : {}) });
    }
  }
  return mergeLists(cleanBlocks(out));
}

// ---------------------------------------------------------------------------
// Canonical spans// ---------------------------------------------------------------------------
// Canonical spans
// ---------------------------------------------------------------------------

// The same link, as every run inside one anchor has, is never written out to be compared: its address may be long.
const sameLink = (a: unknown, b: unknown) => a === b || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Spans in runs of one link each: neighbours with the same link are one link, however they are marked, so it is written
 * as one. Spans with no link are each a run of their own.
 */
export function linkRuns<S extends { link?: unknown }>(spans: S[]): Array<{ link: S['link']; spans: S[] }> {
  const out: Array<{ link: S['link']; spans: S[] }> = [];
  for (const s of spans) {
    const last = out[out.length - 1];
    if (last?.link && s?.link && sameLink(last.link, s.link)) last.spans.push(s);
    else out.push({ link: s.link, spans: [s] });
  }
  return out;
}

const sameMarks = (a: RichSpan, b: RichSpan) =>
  !!a.strong === !!b.strong && !!a.em === !!b.em && !!a.code === !!b.code && sameLink(a.link, b.link);

function span(text: string, from: Partial<RichSpan> = {}): RichSpan {
  const out: RichSpan = { text };
  if (from.strong) out.strong = true;
  if (from.em) out.em = true;
  if (from.code) out.code = true;
  if (from.id) out.id = from.id;
  if (from.link) out.link = from.link;
  return out;
}

/**
 * One canonical run of spans: whitespace collapsed the way a page shows it, spaces and line breaks moved outside
 * marks, and outside a link at its two ends (those between its words stay its own, so it stays one link), neighbours with the same marks merged, and nothing empty. Equal content always has equal spans.
 *
 * A line feed is a line break inside the block (Shift+Enter; `<br>` on the page). Breaks are kept where they are,
 * at the start and end of a block too, so the page shows exactly the lines the writer typed; spaces next to one are
 * dropped, as a page drops them. A run with no words, only spaces and breaks, is empty.
 *
 * A place links go to (RichSpan.id) begins a span of its own, at its first word: one an empty span holds is the next
 * words'.
 */
export function cleanSpans(spans: RichSpan[]): RichSpan[] {
  // An ordinary paragraph often has a single span with its spacing already canonical. Rebuild
  // its marks as usual and give the caller its own span, without splitting and rejoining the text.
  if (spans.length === 1) {
    const s = spans[0];
    if (
      s &&
      typeof s === 'object' &&
      typeof s.text === 'string' &&
      s.text &&
      !s.id &&
      !s.text.startsWith(' ') &&
      !s.text.endsWith(' ') &&
      !/[\t\r\f\n]|  /.test(s.text)
    ) {
      return [span(s.text, s)];
    }
  }
  const mergeInto = (out: RichSpan[], p: RichSpan) => {
    const last = out[out.length - 1];
    if (last && !p.id && sameMarks(last, p)) last.text += p.text;
    else out.push(span(p.text, p));
  };
  // Neighbours with the same marks first, so a break typed inside bold words (`<strong>a<br>b</strong>`) stays in them.
  const runs: RichSpan[] = [];
  /** The place whose words are still to come. */
  let place: string | undefined;
  for (const s of spans) {
    if (!s || typeof s !== 'object') continue;
    // Only what HTML itself collapses: a non-breaking space ("10 kg") is deliberate. Code within a line is one line.
    // A single ordinary space already has the right spelling. Avoid replacing every space
    // in a long paragraph just to put the same spaces back.
    let text = String(s.text ?? '');
    if (text.includes('  ') || /[\t\r\f]/.test(text) || (s.code && text.includes('\n'))) {
      text = text.replace(/\r\n/g, '\n').replace(s.code ? /[ \t\r\f\n]+/g : /[ \t\r\f]+/g, ' ');
    }
    place = placeId(s) ?? place;
    if (!text) continue;
    if (place === undefined || !/[^ \n]/.test(text)) mergeInto(runs, { ...s, id: undefined, text });
    else {
      const at = text.search(/[^ \n]/);
      if (at) mergeInto(runs, { ...s, id: undefined, text: text.slice(0, at) });
      mergeInto(runs, { ...s, id: place, text: text.slice(at) });
      place = undefined;
    }
  }
  const pieces: RichSpan[] = [];
  for (const r of runs) {
    if (!r.strong && !r.em && !r.code && !r.link) {
      pieces.push(r);
      continue;
    }
    // The spaces and breaks at either end, found with one scan from each end (a run of breaks stays linear).
    const t = r.text;
    let a = 0;
    let b = t.length;
    while (a < b && (t[a] === ' ' || t[a] === '\n')) a++;
    while (b > a && (t[b - 1] === ' ' || t[b - 1] === '\n')) b--;
    if (a) pieces.push(span(t.slice(0, a), { link: r.link }));
    if (b > a) pieces.push(span(t.slice(a, b), r));
    if (b < t.length) pieces.push(span(t.slice(b), { link: r.link }));
  }
  const blank = (s: RichSpan) => /^[ \n]*$/.test(s.text);
  for (const { link, spans: run } of linkRuns(pieces)) {
    if (!link) continue;
    for (let i = 0; i < run.length && blank(run[i]); i++) delete run[i].link;
    for (let i = run.length - 1; i >= 0 && blank(run[i]); i--) delete run[i].link;
  }
  const merged: RichSpan[] = [];
  for (const p of pieces) mergeInto(merged, p);
  if (!merged.some((s) => /[^ \n]/.test(s.text))) return [];
  // A space is never doubled across a mark boundary or kept beside a break, and a run neither starts nor ends with one.
  for (let i = 0; i < merged.length; i++) {
    // Merging runs can have introduced a second space, even in otherwise canonical text.
    const run = merged[i];
    if (run.text.includes('  ')) run.text = run.text.replace(/ {2,}/g, ' ');
    if (run.text.includes('\n')) run.text = run.text.replace(/ ?\n ?/g, '\n');
    if (i === 0) continue;
    if (/[ \n]$/.test(merged[i - 1].text)) merged[i].text = merged[i].text.replace(/^ /, '');
    if (merged[i].text.startsWith('\n')) merged[i - 1].text = merged[i - 1].text.replace(/ $/, '');
  }
  if (merged.length) merged[0].text = merged[0].text.replace(/^ /, '');
  if (merged.length) merged[merged.length - 1].text = merged[merged.length - 1].text.replace(/ $/, '');
  return merged.filter((s) => s.text);
}

/**
 * A block of code's text as it keeps it: its lines as written, with the blank lines and spaces around them gone.
 * Empty when it holds nothing but spaces.
 */
export function codeText(text: string): string {
  return (
    text
      .replace(/\r\n?/g, '\n')
      .replace(/^(?:[ \t\f]*\n)+/, '')
      // trimEnd, not /\s+$/, which retries from every space of a long run before a word.
      .trimEnd()
  );
}

/** Whether a table is within what a table holds (MAX_TABLE_COLUMNS wide, MAX_TABLE_CELLS once every row is as wide as the widest). */
export function tableFits(rows: unknown[][]): boolean {
  const width = most(rows.map((r) => (Array.isArray(r) ? r.length : 0)));
  return width <= MAX_TABLE_COLUMNS && rows.length * width <= MAX_TABLE_CELLS;
}

/** A table as paragraphs, one a row, its cells parted by " · ": for text that cannot keep the table itself. */
export function tableAsParagraphs(b: RichTableBlock, keep: (run: RichSpan[]) => RichSpan[] = (r) => r): RichTextBlock[] {
  return b.rows.map((r) => ({
    type: 'p' as const,
    spans: r.filter((c) => Array.isArray(c) && c.length).flatMap((c, i) => [...(i ? [{ text: ' · ' }] : []), ...keep(c)])
  }));
}

/** The largest of `ns`, or 0: counted one at a time, as a long table's rows spread into Math.max would pass more arguments than a call takes. */
function most(ns: readonly number[]): number {
  let n = 0;
  for (const x of ns) if (x > n) n = x;
  return n;
}

/** Far past what a table holds: a damaged one is cut here rather than padded out without end (normalizeRichText refuses one too big). */
const TABLE_SAFETY_CELLS = 200_000;

/** A table's rows as it keeps them: every cell's run canonical (`clean`), and every row as wide as the widest. Null when it holds no words. */
function cleanTable(b: RichTableBlock, clean: (run: RichSpan[]) => RichSpan[]): RichTableBlock | null {
  const all = (Array.isArray(b.rows) ? b.rows : []).map((r) =>
    (Array.isArray(r) ? r : []).slice(0, TABLE_SAFETY_CELLS).map((c) => (Array.isArray(c) ? clean(c) : []))
  );
  // Empty rows at the end of a table show nothing; one between rows is a row.
  while (all.length && !all[all.length - 1].some((c) => c.length)) all.pop();
  // Columns past what a table holds that are empty in every row are no columns of it.
  const used = most(all.map((r) => r.reduce((n, c, i) => (c.length ? i + 1 : n), 0)));
  const rows = all.map((r) => r.slice(0, Math.max(used, MAX_TABLE_COLUMNS)));
  const width = most(rows.map((r) => r.length));
  if (!width || !rows.some((r) => r.some((c) => c.length))) return null;
  const kept = rows.slice(0, Math.max(1, Math.floor(TABLE_SAFETY_CELLS / width)));
  for (const r of kept) while (r.length < width) r.push([]);
  return { type: 'table', rows: kept, ...(b.head ? { head: true as const } : {}) };
}

/**
 * `blocks` with each numbered list saying the number it begins at, so what parts two of them can be left out without
 * joining their numbers. cleanBlocks takes back those the text then says by itself.
 */
export function withListStarts<B extends RichBlock>(blocks: readonly B[]): B[] {
  const numbers = new ListNumbers();
  return blocks.map((b) => {
    if (!isListBlock(b)) {
      numbers.reset();
      return b;
    }
    const begins = b.type === 'ol' && !numbers.goesOn('ol', b.depth ?? 0);
    const first = numbers.add(b);
    return begins && b.start === undefined ? { ...b, start: first } : b;
  });
}

/**
 * Canonical blocks: empty blocks and list items are gone (an item with no words is kept only where a deeper list
 * follows it, as all it holds), and every list inside a list sits at most one level below the list before it.
 */
export function cleanBlocks(blocks: RichBlock[]): RichText {
  const out: RichText = [];
  const listDepth = (b: RichBlock | undefined) => (b && isListBlock(b) ? (b.depth ?? 0) : -1);
  // For each block, the first after it that is not a list without words: found once, from the end, as a slice for each
  // list would make a long text of lists quadratic.
  const following: unknown[] = new Array(blocks.length);
  let ahead: unknown;
  for (let k = blocks.length - 1; k >= 0; k--) {
    following[k] = ahead;
    const n = blocks[k];
    if (!!n && typeof n === 'object' && !(isListBlock(n) && !n.items.some((it) => Array.isArray(it) && cleanSpans(it).length))) ahead = n;
  }
  const numbers = new ListNumbers();
  /** The IDs the text's headings and the places within its lines have so far (see RichTextBlock.id, RichSpan.id). */
  const ids = new Set<string>();
  /** A run's canonical spans without the IDs the text already has. */
  const once = (spans: RichSpan[]): RichSpan[] => {
    if (!spans.some((s) => s.id)) return spans;
    let twice = false;
    const kept = spans.map((s) => {
      if (!s.id) return s;
      if (ids.has(s.id)) {
        twice = true;
        return { ...s, id: undefined };
      }
      ids.add(s.id);
      return s;
    });
    return twice ? cleanSpans(kept) : spans;
  };
  const clean = (run: RichSpan[]) => once(cleanSpans(run));
  /** Where a list left with no items began: the items that go on from it begin there. */
  let began: { depth: number; start: number } | null = null;
  for (let k = 0; k < blocks.length; k++) {
    const b = blocks[k];
    if (!b || typeof b !== 'object') continue;
    const before = out.length;
    if (isRuleBlock(b)) {
      out.push({ type: 'hr' });
    } else if (isTableBlock(b)) {
      const t = cleanTable(b, clean);
      if (t) out.push(t);
    } else if (b.type === 'pre') {
      const text = codeText((Array.isArray(b.spans) ? b.spans : []).map((s) => String(s?.text ?? '')).join(''));
      const lang = codeLang(b.lang);
      if (text) out.push({ type: 'pre', spans: [{ text }], ...(lang ? { lang } : {}) });
    } else if (isImageBlock(b)) {
      if (typeof b.assetId !== 'string' || !b.assetId) continue;
      const img: RichImageBlock = { type: 'image', assetId: b.assetId, alt: oneLine(b.alt) };
      const caption = oneLine(b.caption);
      if (caption) img.caption = caption;
      if (b.decorative) img.decorative = true;
      out.push(img);
    } else if (isListBlock(b)) {
      // At most one level below the list before it, and at the top after anything that is not a list.
      const depth = Math.min(Math.max(0, Math.floor(Number(b.depth) || 0)), listDepth(out[out.length - 1]) + 1, MAX_LIST_DEPTH);
      const cleaned = b.items.map((it) => (Array.isArray(it) ? clean(it) : []));
      // The last item holds the list that follows one level down, words or not.
      const next = following[k] as RichBlock | undefined;
      const holds = !!next && isListBlock(next) && Math.floor(Number(next.depth) || 0) > depth;
      const items = cleaned.filter((it, i) => it.length || (holds && i === cleaned.length - 1));
      let start = b.type === 'ol' && isListStart(b.start) ? b.start : undefined;
      if (began && b.type === 'ol' && depth === began.depth) start ??= began.start;
      if (!items.length) {
        if (start !== undefined) began = { depth, start };
        continue;
      }
      if (!began || depth <= began.depth) began = null;
      if (start === numbers.next(depth)) start = undefined;
      const list: RichListBlock = { type: b.type, items, ...(depth ? { depth } : {}), ...(start !== undefined ? { start } : {}) };
      numbers.add(list);
      out.push(list);
      continue;
    } else {
      // A heading keeps its ID, but only the first of two with the same one does (#6258): one ID names one place.
      const id = takesHeadingId(b.type) && typeof b.id === 'string' && HEADING_ID_RE.test(b.id) && !ids.has(b.id) ? b.id : undefined;
      const spans = cleanSpans(b.spans);
      if (spans.length) {
        if (id) ids.add(id);
        out.push({ type: b.type, spans: once(spans), ...(id ? { id } : {}) });
      }
    }
    // A block that shows nothing parts no lists.
    if (out.length > before) {
      numbers.reset();
      began = null;
    }
  }
  return out;
}

export const sameRichText = (a: RichText, b: RichText) => JSON.stringify(a) === JSON.stringify(b);

// ---------------------------------------------------------------------------
// Links as text
// ---------------------------------------------------------------------------

export type RichPages = Record<string, { id: string; route: string }>;
/** The address of each collection's index a link can go to, by collection ID (see shared/archives.ts). */
export type RichIndexes = Record<string, string>;
/**
 * The other addresses of this site a link read from a page can go to, in lowercase, while no page has them: each
 * entry's page (`{ type: 'entry' }`) and each category's or tag's archive (`{ type: 'collection', term }`). Page text
 * shows them by their addresses, so its links are read back to what they were stored as (see linkRoutes). On a site
 * with a storefront, STOREFRONT_LINK_PREFIX is there too: its products are the store's, so no list could name them.
 */
export type RichRoutes = Record<string, LinkValue>;

const URL_RE = /^https?:\/\/[^\s<>"]+$/i;
/**
 * Whether text is an email address: a name, one @, and a domain with a dot inside it, none with spaces, quotes or angle
 * brackets. Read in one pass: a pattern for it would retry every dot of a long domain.
 */
function isEmailAddress(t: string): boolean {
  if (/[\s<>"]/.test(t)) return false;
  const at = t.indexOf('@');
  return at > 0 && t.indexOf('@', at + 1) < 0 && t.slice(at + 2, -1).includes('.');
}
const TEL_RE = /^[+0-9 ()./-]{3,30}$/;
const ANCHOR_RE = /^[A-Za-z][\w-]*$/;

/** A telephone number as a tel: link takes it: digits and the usual separators (a slash only inside a number: "30/1234567", not "021 555 0142 / 082 555 0199", which is two), with at least three digits to dial. */
export const isTelephone = (t: string): boolean => TEL_RE.test(t) && (t.match(/\d/g)?.length ?? 0) >= 3 && !/\s\/|\/\s/.test(t);

/** A term's ID as a link names it, its escapes decoded ("%E4%BA%AC%E9%83%BD" is "京都"); anything else as written. */
function decodeTermId(text: string): string {
  if (!text.includes('%')) return text;
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * A link written as text or read from an href: a full http(s) URL, mailto:, tel:, #anchor, a page route (with an
 * optional #anchor), a page ID, `entry:` and an entry's ID, `collection:` and a collection's ID (and a term's), or the
 * address of a collection's index in `indexes` or of an entry or a term's archive in `routes` (while no page has it). Null for anything else, javascript: and other schemes included. `rel` is kept only
 * on a web address.
 */
export function linkFromTarget(
  raw: string,
  pages: RichPages,
  newTab = false,
  rel?: readonly string[],
  indexes: RichIndexes = {},
  routes: RichRoutes = {}
): LinkValue | null {
  const t = raw.trim();
  const tab = newTab ? { newTab: true } : {};
  // A collection's index by its ID: whether the project has it is for the project to say (see normalizeLink).
  if (t.startsWith(COLLECTION_LINK_PREFIX)) {
    // Or one of its terms' archive, written after it: `collection:posts/categories/soil`.
    const [id, taxonomy, written, ...more] = t.slice(COLLECTION_LINK_PREFIX.length).split('/');
    // A term in another script (`collection:posts/tags/京都`), as an href may carry it escaped.
    const term = decodeTermId(written ?? '');
    // Or one of the site's authors' archive in it (#4339): `collection:posts/author/au_ana12345`.
    if (taxonomy === AUTHOR_LINK_FOLDER)
      return COLLECTION_ID_RE.test(id) && !more.length && /^au_[a-z0-9]{4,32}$/.test(term ?? '')
        ? { type: 'collection', target: id, authorId: term, ...tab }
        : null;
    if (!COLLECTION_ID_RE.test(id) || more.length || (taxonomy !== undefined && !(TERM_ID_RE.test(taxonomy) && isTermId(term ?? ''))))
      return null;
    return { type: 'collection', target: id, ...(taxonomy !== undefined ? { term: { taxonomy, id: term } } : {}), ...tab };
  }
  // An entry by its ID, its query going with it (#2278): whether the project has it is the project's to say too.
  if (t.startsWith(ENTRY_LINK_PREFIX)) {
    const to = entryTarget(t.slice(ENTRY_LINK_PREFIX.length));
    return /^[A-Za-z0-9_-]{1,80}$/.test(to.target) && (to.query ?? '').length <= MAX_LINK_QUERY ? { type: 'entry', ...to, ...tab } : null;
  }
  // A library file by its asset ID (#3876), downloaded or opened (#6192): whether the library has it is the project's to say too.
  if (t.startsWith(DOCUMENT_LINK_PREFIX)) {
    const to = documentTarget(t.slice(DOCUMENT_LINK_PREFIX.length));
    return to && DOCUMENT_ID_RE.test(to.target) ? { type: 'document', ...to, ...tab } : null;
  }
  if (/^https?:/i.test(t)) {
    if (!URL_RE.test(t)) return null;
    const rels = canonicalRels(rel);
    return { type: 'url', target: t, ...tab, ...(rels.length ? { rel: rels } : {}) };
  }
  if (/^mailto:/i.test(t)) return isEmailAddress(t.slice(7)) ? { type: 'email', target: t.slice(7), ...tab } : null;
  if (/^tel:/i.test(t)) return isTelephone(t.slice(4)) ? { type: 'tel', target: t.slice(4), ...tab } : null;
  if (t.startsWith('#')) return ANCHOR_RE.test(t.slice(1)) ? { type: 'anchor', target: t.slice(1), ...tab } : null;
  // A page of the store's storefront (#3219), named as the link keeps it: whether the site has a store is the project's to say.
  if (t.startsWith(STOREFRONT_LINK_PREFIX)) {
    const to = t.slice(STOREFRONT_LINK_PREFIX.length);
    return storefrontPath(to) ? { type: 'storefront', target: to, ...tab } : null;
  }
  // The site's RSS feed (#3139): whether the site has one is the project's to say, as for an entry.
  if (t.toLowerCase() === RSS_HREF) return { type: 'feed', target: RSS_HREF, ...tab };
  // A library file at its address in the site, with the query and fragment its link keeps (#6192). Whether it opens or
  // downloads is the anchor's `download` to say, which the reader of a page's text knows (see blocksFromDom).
  const fileEnd = t.search(/[?#]/);
  const filePath = fileEnd < 0 ? t : t.slice(0, fileEnd);
  if (filePath.startsWith('/') && !filePath.startsWith('//')) {
    const key = `/${readablePath(filePath).replace(/^\/+|\/+$/g, '')}/`.toLowerCase();
    const file = Object.hasOwn(routes, key) ? routes[key] : undefined;
    if (file?.type === 'document') {
      const to = documentTarget(`${file.target}${t.slice(filePath.length)}`);
      return to ? { type: 'document', ...to, ...tab } : null;
    }
  }
  const hash = t.indexOf('#');
  const path = hash < 0 ? t : t.slice(0, hash);
  const anchor = hash < 0 ? '' : t.slice(hash + 1);
  if (hash >= 0 && !ANCHOR_RE.test(anchor)) return null;
  const anchored = anchor ? { anchor } : {};
  if (Object.hasOwn(pages, path)) return { type: 'page', target: path, ...anchored, ...tab };
  // A page with a query before its section, as linkToTarget writes one (#6257): `/book/?plan=intro#times`.
  const asked = path.indexOf('?');
  if (asked > 0) {
    const query = linkQuery(path.slice(asked));
    const page = query.length > MAX_LINK_QUERY ? null : linkFromTarget(path.slice(0, asked) + (anchor ? `#${anchor}` : ''), pages);
    if (page?.type === 'page') return { ...page, ...(query ? { query } : {}), ...tab };
  }
  if (!path.startsWith('/') || path.startsWith('//')) return null;
  // A page's address as it is written, or escaped as a browser copies it ("/%E3%81%8A…/").
  const readable = readablePath(path);
  const wanted = readable === '/' ? '/' : `/${readable.replace(/^\/+|\/+$/g, '')}/`;
  const page = Object.values(pages).find((p) => p.route === wanted);
  if (page) return { type: 'page', target: page.id, ...anchored, ...tab };
  // An index has no sections to jump to: an address with one is not the index's.
  const index = anchor ? undefined : Object.keys(indexes).find((id) => indexes[id].toLowerCase() === wanted.toLowerCase());
  if (index) return { type: 'collection', target: index, ...tab };
  // An entry's page, at a place in it when the address names one (#6187), or a term's archive, which has none. Only an
  // entry's link keeps a query.
  const q = path.indexOf('?');
  const at =
    q < 0
      ? wanted
      : (() => {
          const r = readablePath(path.slice(0, q));
          return r === '/' ? '/' : `/${r.replace(/^\/+|\/+$/g, '')}/`;
        })();
  const found = Object.hasOwn(routes, at.toLowerCase()) ? routes[at.toLowerCase()] : undefined;
  if (!found) {
    // A page of the storefront, read back by its address while the site has one (see linkRoutes).
    const to = q < 0 && !anchor && Object.hasOwn(routes, STOREFRONT_LINK_PREFIX) ? storefrontTarget(at) : null;
    return to ? { type: 'storefront', target: to, ...tab } : null;
  }
  if (found.type !== 'entry') return q < 0 && !anchor ? { ...found, ...tab } : null;
  const query = q < 0 ? '' : linkQuery(path.slice(q));
  return query.length > MAX_LINK_QUERY ? null : { type: 'entry', target: found.target, ...anchored, ...(query ? { query } : {}), ...tab };
}

/** How a link reads as text: pages by their route, which stays readable and maps back to the same page ID. */
export function linkToTarget(link: LinkValue, pages: RichPages): string {
  switch (link.type) {
    case 'page':
      return (
        (Object.hasOwn(pages, link.target) ? pages[link.target].route : link.target) +
        (link.query ?? '') +
        (link.anchor ? `#${link.anchor}` : '')
      );
    case 'email':
      return `mailto:${link.target}`;
    case 'tel':
      return `tel:${link.target}`;
    case 'anchor':
      return `#${link.target}`;
    case 'entry':
      return `${ENTRY_LINK_PREFIX}${link.target}${link.query ?? ''}${link.anchor ? `#${link.anchor}` : ''}`;
    case 'collection':
      return `${COLLECTION_LINK_PREFIX}${link.target}${link.term ? `/${link.term.taxonomy}/${link.term.id}` : link.authorId ? `/${AUTHOR_LINK_FOLDER}/${link.authorId}` : ''}`;
    case 'storefront':
      return `${STOREFRONT_LINK_PREFIX}${link.target}`;
    case 'document':
      return documentText(link);
    default:
      return link.target;
  }
}

/** How a link to a collection entry is written as text: `entry:` and the entry's ID, which never changes. */
export const ENTRY_LINK_PREFIX = 'entry:';
/** The longest query an entry link keeps. */
export const MAX_LINK_QUERY = 2000;
/**
 * A query ("?…") as an entry link keeps it: its order, repeats and escapes as written, with only what an address or the
 * text form can't hold as it is (a space, a quote, a letter outside ASCII, "#") escaped. A "?" alone says nothing.
 */
export const linkQuery = (query: string): string =>
  query.length > 1 ? query.replace(/[^!$-;=?-[\]_a-z~]/gu, (c) => encodeURIComponent(/\p{Surrogate}/u.test(c) ? '\uFFFD' : c)) : '';

/**
 * What follows "entry:" in the text form: the entry's ID, then the link's query and the place in its text the link goes
 * to (#6187), when it has them. With a "#" that names no place it is left whole, so it names no entry.
 */
export function entryTarget(text: string): { target: string; anchor?: string; query?: string } {
  const hash = text.indexOf('#');
  const anchor = hash < 0 ? '' : text.slice(hash + 1);
  if (hash >= 0 && !ANCHOR_RE.test(anchor)) return { target: text };
  const whole = hash < 0 ? text : text.slice(0, hash);
  const at = whole.indexOf('?');
  const query = at < 0 ? '' : linkQuery(whole.slice(at));
  return { target: at < 0 ? whole : whole.slice(0, at), ...(anchor ? { anchor } : {}), ...(query ? { query } : {}) };
}

/** How a link to a collection's index is written as text: `collection:` and the collection's ID, which never changes. */
export const COLLECTION_LINK_PREFIX = 'collection:';
/** What names an author's archive after a collection's ID in a link's text form (`collection:posts/author/au_…`, #4339). */
export const AUTHOR_LINK_FOLDER = 'author';

/** How a link to a page of the Shopify storefront is written as text: `storefront:shop`, `storefront:products/{handle}`. */
export const STOREFRONT_LINK_PREFIX = 'storefront:';

/** How a download of a library document is written where a link is text (a focused tool's link field): `document:` and its asset ID. */
export const DOCUMENT_LINK_PREFIX = 'document:';
/**
 * What follows DOCUMENT_LINK_PREFIX for a document that opens in the browser instead of downloading (#6192):
 * `document:open/a_guide#page=2`. An asset ID never holds a "/".
 */
export const DOCUMENT_OPEN_FOLDER = 'open/';
const DOCUMENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,60}$/;
/** The longest fragment a document link keeps. */
export const MAX_LINK_FRAGMENT = 2000;

/**
 * A fragment as a document link keeps it, without its "#" ("page=2&zoom=150"): as written, with only what an address
 * or the text form can't hold as it is escaped, as linkQuery does.
 */
export const linkFragment = (fragment: string): string =>
  fragment.replace(/[^!$-;=?-[\]_a-z~]/gu, (c) => encodeURIComponent(/\p{Surrogate}/u.test(c) ? '\uFFFD' : c));

/** How a document link is written as text: `document:`, `open/` when it opens, its asset ID, then its query and fragment. */
export const documentText = (link: Pick<LinkValue, 'target' | 'open' | 'query' | 'fragment'>): string =>
  `${DOCUMENT_LINK_PREFIX}${link.open ? DOCUMENT_OPEN_FOLDER : ''}${link.target}${link.query ?? ''}${link.fragment ? `#${link.fragment}` : ''}`;

/**
 * The query and fragment of a library file's address as a document link keeps them (#6192), from an address's
 * `search` and `hash`: each left out when there is none, or when it is longer than a link keeps.
 */
export function documentAddressParts(search: string, hash: string): Pick<LinkValue, 'query' | 'fragment'> {
  const query = linkQuery(search);
  const fragment = linkFragment(hash.replace(/^#/, ''));
  return {
    ...(query && query.length <= MAX_LINK_QUERY ? { query } : {}),
    ...(fragment && fragment.length <= MAX_LINK_FRAGMENT ? { fragment } : {})
  };
}

/**
 * A document link set to open in the browser or to download (#6192). Its new tab stays for the project to judge: only
 * one that opens keeps it (see normalizeLink), while one an import could not bring keeps it on its old address.
 */
export function documentMode(link: LinkValue, open: boolean): LinkValue {
  // In the order the project stores a document link's parts, so a read-back compares equal to what is stored.
  const { type, target, open: _open, query, fragment, newTab, ...rest } = link;
  return {
    type,
    target,
    ...(open ? { open: true as const } : {}),
    ...(query !== undefined ? { query } : {}),
    ...(fragment !== undefined ? { fragment } : {}),
    ...(newTab !== undefined ? { newTab } : {}),
    ...rest
  };
}

/**
 * What follows "document:" in the text form: the asset ID, whether the file opens, and the address's query and fragment
 * when it has them. Null when either is longer than a link keeps.
 */
export function documentTarget(text: string): Pick<LinkValue, 'target' | 'open' | 'query' | 'fragment'> | null {
  const open = text.startsWith(DOCUMENT_OPEN_FOLDER);
  let rest = open ? text.slice(DOCUMENT_OPEN_FOLDER.length) : text;
  const hash = rest.indexOf('#');
  const fragment = hash < 0 ? '' : linkFragment(rest.slice(hash + 1));
  if (hash >= 0) rest = rest.slice(0, hash);
  const at = rest.indexOf('?');
  const query = at < 0 ? '' : linkQuery(rest.slice(at));
  if (at >= 0) rest = rest.slice(0, at);
  if (query.length > MAX_LINK_QUERY || fragment.length > MAX_LINK_FRAGMENT) return null;
  return { target: rest, ...(open ? { open: true as const } : {}), ...(query ? { query } : {}), ...(fragment ? { fragment } : {}) };
}

// ---------------------------------------------------------------------------
// Text input
// ---------------------------------------------------------------------------

export interface ParseOptions {
  /** Read list, heading and quote markers, links and backslash escapes. Without it only ** and * are read. */
  markdown?: boolean;
  /**
   * Resolves a [label](target "new tab rel=nofollow count=Name"); null leaves the text as written. `count` is how the
   * link's clicks are counted, when they are (withCount keeps it only on a link that can be).
   */
  link?: (target: string, newTab: boolean, rel: LinkRel[], count?: LinkCount) => LinkValue | null;
  /** Lines without a block marker become items of this kind of list. */
  plainAs?: RichListType;
  /**
   * Read an article's own forms, as a collection entry's text has them: "## " a section heading (h2), `code` within a
   * line, a fenced block of code, a table of `|` cells, `---` a horizontal rule, and list items indented two spaces a
   * level as lists inside list items.
   */
  articles?: boolean;
  /** Reading one cell of a table: `\|` is a pipe it holds. */
  cell?: boolean;
}

const ESCAPABLE = '\\*[]#>+-.)`';
/**
 * A place within a line that links go to, as an article's text form writes it: its ID before its words, `{#fn-1}The
 * survey…` (#6187). Words that would read as one keep their `#` literal (see escapeInline).
 */
const PLACE_TEXT = /\{#([A-Za-z][\w-]{0,60})\}(?=[^ \t\r\n])/y;
/** `\|` reads as nothing: it separates two marked runs that touch, and at a line's start means "a plain paragraph". */
const SEPARATOR = '\\|';
const MAX_MARK_DEPTH = 4;
// An address in <…> may hold spaces (a phone number written with them) or brackets. After it, a link's options, in
// this order, each one or more of them: "new tab", "rel=nofollow,sponsored" (any of nofollow, sponsored and ugc), and
// "count" (clicks counted under the link's words) or "count=Book a call" (under that name, with a backslash before
// each quote mark, backslash, asterisk, pipe or backtick in it, so it never ends the options, a bold or italic run
// around the link, a table's cell, or code after it), as linkTitle writes them. Any other backslash in a name is the name's own.
const REL_LIST = '(?:nofollow|sponsored|ugc)(?:,(?:nofollow|sponsored|ugc))*';
const COUNT = '(count)(?:=((?:\\\\.|[^"\\\\\\n])+))?';
const LINK_OPTIONS = `(?:(new tab)(?: rel=(${REL_LIST}))?(?: ${COUNT})?|rel=(${REL_LIST})(?: ${COUNT})?|${COUNT})`;
const LINK_RE = new RegExp(
  `\\[((?:\\\\.|[^[\\]\\\\])+)\\]\\(\\s*(?:<([^<>\\n]+)>|((?:[^\\s()]|\\([^\\s()]*\\))+))(?:\\s+"${LINK_OPTIONS}")?\\s*\\)`,
  'y'
);

/** The options written after a link's destination: whether it opens a new tab, its relationships, and its count. */
function linkOptions(m: RegExpExecArray): { newTab: boolean; rel: LinkRel[]; count?: LinkCount } {
  const counted = m[6] ?? m[9] ?? m[11];
  const event = (m[7] ?? m[10] ?? m[12] ?? '').replace(/\\(["\\*|`])/g, '$1');
  return { newTab: !!m[4], rel: canonicalRels((m[5] ?? m[8] ?? '').split(',')), ...(counted ? { count: event ? { event } : {} } : {}) };
}

/** Where the run of exactly `n` backticks that closes code within a line starts, or -1. */
function codeClose(text: string, from: number, n: number): number {
  for (let i = text.indexOf('`', from); i >= 0; i = text.indexOf('`', i)) {
    let end = i;
    while (text[end] === '`') end++;
    if (end - i === n) return i;
    i = end;
  }
  return -1;
}

/** Where the closing run for an opening run of `n` asterisks starts, or -1. */
function findClose(text: string, from: number, n: number, escapes: boolean, code = false): number {
  let stars = 0;
  for (let i = from; i < text.length;) {
    if (escapes && text[i] === '\\') {
      i += 2;
      continue;
    }
    // Code within a line holds its asterisks as written: none of them closes a mark.
    if (code && text[i] === '`') {
      let end = i;
      while (text[end] === '`') end++;
      const close = codeClose(text, end, end - i);
      i = close < 0 ? end : close + (end - i);
      continue;
    }
    if (text[i] !== '*') {
      i++;
      continue;
    }
    let end = i;
    while (text[end] === '*') end++;
    const run = end - i;
    if (i > from && !/\s/.test(text[i - 1])) {
      if (run === n) return i;
      if (run === 3 && n < 3) {
        // "**a *b***" also closes an inner mark, so this mark takes the end of the run. With nothing open
        // inside ("**a***b*"), it takes the start and the rest opens the next mark.
        const inner = 3 - n;
        return stars % (2 * inner) === inner ? end - n : i;
      }
    }
    stars += run;
    i = end;
  }
  return -1;
}

function parseInline(text: string, marks: Partial<RichSpan>, opts: ParseOptions, depth = 0): RichSpan[] {
  const escapes = !!opts.markdown;
  const out: RichSpan[] = [];
  // A run with no closer from here has none from anywhere later, so hostile input stays linear.
  const unclosed = new Set<number>();
  let buf = '';
  /** A place links go to, in an article, whose words are still to come (PLACE_TEXT). */
  let place: string | undefined;
  const put = (spans: RichSpan[]) => {
    if (place !== undefined && spans.length) {
      out.push({ text: '', id: place });
      place = undefined;
    }
    for (const s of spans) out.push(s);
  };
  const flush = () => {
    if (buf) put([span(buf, marks)]);
    buf = '';
  };
  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (c === '{' && escapes && opts.articles) {
      PLACE_TEXT.lastIndex = i;
      const m = PLACE_TEXT.exec(text);
      if (m) {
        flush();
        place = m[1];
        i += m[0].length;
        continue;
      }
    }
    if (escapes && !opts.cell && c === '\\' && text[i + 1] === '|') {
      i += 2;
      continue;
    }
    // In a table's cell, `\|` is a pipe the cell holds, and `<br>` a line break.
    if (opts.cell && c === '\\' && text[i + 1] === '|') {
      buf += '|';
      i += 2;
      continue;
    }
    // `\<` is a "<" the cell holds (its text "<br>" written so).
    if (opts.cell && c === '\\' && text[i + 1] === '<') {
      buf += '<';
      i += 2;
      continue;
    }
    if (opts.cell && c === '<' && text.startsWith('<br>', i)) {
      buf += '\n';
      i += 4;
      continue;
    }
    // Code within a line, in an article: a run of backticks up to the next run as long, its text as written.
    if (c === '`' && opts.articles && opts.markdown) {
      let end = i;
      while (text[end] === '`') end++;
      const run = end - i;
      const close = codeClose(text, end, run);
      if (close < 0) {
        buf += text.slice(i, end);
        i = end;
        continue;
      }
      flush();
      let code = opts.cell ? text.slice(end, close).replace(/\\\|/g, '|') : text.slice(end, close);
      // One space each side pads code that starts or ends with a backtick.
      if (code.length > 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim()) code = code.slice(1, -1);
      put([span(code, { ...marks, code: true })]);
      i = close + run;
      continue;
    }
    if (escapes && c === '\\' && i + 1 < text.length && ESCAPABLE.includes(text[i + 1])) {
      buf += text[i + 1];
      i += 2;
      continue;
    }
    if (c === '*') {
      let end = i;
      while (text[end] === '*') end++;
      const run = end - i;
      const canOpen = depth < MAX_MARK_DEPTH && run <= 3 && end < text.length && !/\s/.test(text[end]) && !unclosed.has(run);
      const close = canOpen ? findClose(text, end, run, escapes, !!opts.articles && escapes) : -1;
      if (close < 0) {
        if (canOpen) unclosed.add(run);
        buf += text.slice(i, end);
        i = end;
        continue;
      }
      flush();
      const inner = { ...marks, ...(run >= 2 ? { strong: true } : {}), ...(run !== 2 ? { em: true } : {}) };
      put(parseInline(text.slice(end, close), inner, opts, depth + 1));
      i = close + run;
      continue;
    }
    if (c === '[' && opts.markdown && opts.link && depth < MAX_MARK_DEPTH) {
      LINK_RE.lastIndex = i;
      const m = LINK_RE.exec(text);
      const options = m ? linkOptions(m) : null;
      const found = m && options ? opts.link(m[2] ?? m[3], options.newTab, options.rel, options.count) : null;
      // Counted as written, whatever the caller made of the destination, while it is still a link that can be.
      const link = found && options?.count && !found.count ? withCount(found, options.count) : found;
      if (m && link) {
        flush();
        const end = i + m[0].length;
        put(parseInline(m[1], { ...marks, link }, opts, depth + 1));
        i = end;
        continue;
      }
    }
    buf += c;
    i++;
  }
  flush();
  return out;
}

// A marker is followed by spaces, never by a line break: a block that starts with a break keeps it. A quote marker
// needs something after it: a ">" alone is text, as "-" and "###" alone are.
const LINE_MARKERS: Array<{ re: RegExp; type: RichTextBlockType | RichListType }> = [
  { re: /^####[^\S\n]+/, type: 'h4' },
  { re: /^###[^\S\n]+/, type: 'h3' },
  { re: /^>(?![^\S\n]*$)[^\S\n]?/, type: 'blockquote' },
  { re: /^[-*+][^\S\n]+\[[ xX]\][^\S\n]+/, type: 'check' },
  { re: /^[-*+][^\S\n]+/, type: 'ul' },
  { re: /^\d+[.)][^\S\n]+/, type: 'ol' }
];
/** A numbered item's number, and the mark after it. */
export interface ListNumber {
  n: number;
  mark: string;
}
/** The number a line's marker gives it ("3. Build"), or null for a line that is no numbered item. One past what a list begins at is 1. */
export function listNumber(line: string): ListNumber | null {
  const m = /^\s*(\d+)([.)])[^\S\n]/.exec(line);
  return m && { n: isListStart(Number(m[1])) ? Number(m[1]) : 1, mark: m[2] };
}
/** An article's own section heading, read only where `articles` is set (see ParseOptions). */
const H2_MARKER = { re: /^##[^\S\n]+/, type: 'h2' as const };

/** A line ending in an odd run of backslashes (the last one not escaped) goes on in the next, after a line break. */
const BREAK_AT_END = /(?:^|[^\\])(?:\\\\)*\\$/;
/** Whether a line of the text form goes on in the next one, after a line break (it ends in an unescaped backslash). */
export const endsWithBreak = (line: string) => BREAK_AT_END.test(line.trimEnd());

/**
 * The lines of one string. With `markdown`, a line ending in a backslash goes on in the next line of the same
 * string, after a line break, as a Markdown hard break does; one block can hold several lines (an address).
 */
function textLines(input: string, markdown: boolean): string[] {
  const out: string[] = [];
  /** The lines of the block being read, each without its closing backslash; null between blocks. */
  let open: string[] | null = null;
  for (const raw of input.split(/\r?\n/)) {
    // A line that goes on from a break keeps a deliberate space at its start (a non-breaking one).
    const line: string = open === null ? raw.trim() : raw.replace(/^[ \t]+/, '').trimEnd();
    const goesOn: boolean = markdown && BREAK_AT_END.test(line);
    const piece: string = goesOn ? line.slice(0, -1) : line;
    if (open === null) open = [piece];
    else open.push(piece);
    if (!goesOn) {
      out.push(open.join('\n'));
      open = null;
    }
  }
  // A break at the very end: the line it starts is empty.
  if (open !== null) out.push(`${open.join('\n')}\n`);
  return out;
}

/** A link written in a line of the text form: `[label](target)`, with where its parts start and end. */
export interface LinkToken {
  start: number;
  end: number;
  labelStart: number;
  labelEnd: number;
  /** The destination as written, without angle brackets. */
  target: string;
  newTab: boolean;
  rel: LinkRel[];
  /** How its clicks are counted, when they are. */
  count?: LinkCount;
}

/**
 * The links in one line of the text form, read as parseRichText reads them: escaped characters are skipped, and
 * `[label](target)` is a link only when `resolve` accepts its target (anything else stays text as written).
 */
export function linkTokens(
  line: string,
  resolve: (target: string, newTab: boolean, rel: LinkRel[], count?: LinkCount) => LinkValue | null
): LinkToken[] {
  const out: LinkToken[] = [];
  for (let i = 0; i < line.length;) {
    if (line[i] === '\\' && i + 1 < line.length && (ESCAPABLE.includes(line[i + 1]) || line[i + 1] === '|')) {
      i += 2;
      continue;
    }
    if (line[i] === '[') {
      LINK_RE.lastIndex = i;
      const m = LINK_RE.exec(line);
      const target = m ? (m[2] ?? m[3]) : '';
      const options = m ? linkOptions(m) : null;
      if (m && options && resolve(target, options.newTab, options.rel, options.count)) {
        out.push({ start: i, end: i + m[0].length, labelStart: i + 1, labelEnd: i + 1 + m[1].length, target, ...options });
        i += m[0].length;
        continue;
      }
    }
    i++;
  }
  return out;
}

/** A line that opens (and closes) a fenced block of code: three or more backticks, then a language name or nothing. */
const FENCE_RE = /^ {0,3}(`{3,})[^`]*$/;
const RULE_RE = /^ {0,3}-{3,}\s*$/;
const TABLE_LINE_RE = /^ {0,3}\|/;
/** A table's line of dashes: `| --- | :-: |`. */
const DELIMITER_RE = /^ {0,3}\|(?:\s*:?-+:?\s*\|)+\s*$/;

/** Whether text starts with a table's line of dashes: a table without headings, as the text form writes one. */
export const startsHeadlessTable = (text: string): boolean => DELIMITER_RE.test(text.split(/\r?\n/, 1)[0]);

/**
 * Where the article text form stands at the end of some lines, kept as lines are added so a long text is read once: the
 * fence of a block of code still open, how many table lines end it, and whether its last line ends in a break.
 */
export interface ArticleLinesState {
  fence: string | null;
  tableLines: number;
  lastIsDelimiter: boolean;
  breaks: boolean;
}

/** The state after `text`'s lines, read on from `from`. */
export function articleLines(
  text: string,
  from: ArticleLinesState = { fence: null, tableLines: 0, lastIsDelimiter: false, breaks: false }
): ArticleLinesState {
  const out = { ...from };
  for (const line of text.split(/\r?\n/)) {
    if (out.fence) {
      if (new RegExp(`^ {0,3}\`{${out.fence.length},}\\s*$`).test(line)) out.fence = null;
      out.tableLines = 0;
    } else if (out.breaks && !out.tableLines) {
      // A line going on from a break starts neither a block of code nor a table, as articlePieces reads it.
      out.tableLines = 0;
    } else {
      out.fence = FENCE_RE.exec(line)?.[1] ?? null;
      out.tableLines = !out.fence && TABLE_LINE_RE.test(line) ? out.tableLines + 1 : 0;
    }
    out.lastIsDelimiter = DELIMITER_RE.test(line);
    out.breaks = endsWithBreak(line);
  }
  return out;
}

/**
 * Whether the next string of an article's lines starts afresh, as it would on its own, rather than going on from these:
 * after a line ending in a break (outside a table), or with a table's line of dashes that heads no row before it. Never
 * inside a block of code.
 */
export const startsAfresh = (at: ArticleLinesState, next: string): boolean =>
  !at.fence && ((at.breaks && !at.tableLines) || (startsHeadlessTable(next) && !(at.tableLines === 1 && !at.lastIsDelimiter)));

/** One line of a table split into its cells' text, at each `|` not escaped. */
function tableCells(line: string): string[] {
  const t = line.trim().replace(/^\|/, '');
  const cells: string[] = [];
  let cell = '';
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '\\' && i + 1 < t.length) {
      cell += t[i] + t[i + 1];
      i++;
    } else if (t[i] === '|') {
      cells.push(cell);
      cell = '';
    } else cell += t[i];
  }
  // A row's closing pipe ends its last cell; words after the last pipe are a cell of their own.
  if (cell.trim()) cells.push(cell);
  return cells.map((c) => c.trim());
}

/** A piece of an article's text form: lines read one block each, or a block read from several lines. */
type ArticlePiece = { lines: string } | { block: RichBlock } | { depth: number; line: string };

/**
 * An article's text form split into what is read line by line and the blocks that take several lines: fenced code,
 * tables and rules, with list items indented under one another keeping their depth.
 */
function articlePieces(input: string, opts: ParseOptions): ArticlePiece[] {
  const lines = input.split(/\r?\n/);
  const out: ArticlePiece[] = [];
  let plain: string[] = [];
  const endPlain = () => {
    if (plain.length) out.push({ lines: plain.join('\n') });
    plain = [];
  };
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    // Inside a line that goes on from a break, nothing starts a block.
    const continued = plain.length > 0 && endsWithBreak(plain[plain.length - 1]);
    const fence = continued ? null : FENCE_RE.exec(line);
    if (fence) {
      // Its text is everything up to a line of as many backticks or more; with none, it runs to the end.
      const body: string[] = [];
      let j = i + 1;
      while (j < lines.length && !new RegExp(`^ {0,3}\`{${fence[1].length},}\\s*$`).test(lines[j])) body.push(lines[j++]);
      endPlain();
      const lang = fenceLang(line);
      out.push({ block: { type: 'pre', spans: [{ text: body.join('\n') }], ...(lang ? { lang } : {}) } });
      i = j + 1;
      continue;
    }
    if (!continued && RULE_RE.test(line)) {
      endPlain();
      out.push({ block: { type: 'hr' } });
      i++;
      continue;
    }
    if (!continued && TABLE_LINE_RE.test(line)) {
      const rowLines: string[] = [];
      while (i < lines.length && TABLE_LINE_RE.test(lines[i])) rowLines.push(lines[i++]);
      // A line of dashes second says the first row heads the columns; first, that no row does.
      const head = rowLines.length > 1 && DELIMITER_RE.test(rowLines[1]);
      const rows = rowLines.filter((l, k) => !((k === 1 && head) || (k === 0 && DELIMITER_RE.test(l))));
      endPlain();
      out.push({
        block: {
          type: 'table',
          rows: rows.map((r) => tableCells(r).map((c) => parseInline(c, {}, { ...opts, cell: true }))),
          ...(head ? { head: true as const } : {})
        }
      });
      continue;
    }
    // A list item indented under another: two spaces a level.
    const indent = continued ? null : /^( {2,})(?=[-*+]\s|\d+[.)]\s)/.exec(line);
    if (indent) {
      endPlain();
      // With the lines it goes on in after a break.
      const item = [line.trimStart()];
      i++;
      while (i < lines.length && endsWithBreak(item[item.length - 1])) item.push(lines[i++]);
      out.push({ depth: Math.floor(indent[1].length / 2), line: item.join('\n') });
      continue;
    }
    plain.push(line);
    i++;
  }
  endPlain();
  return out;
}

/**
 * Text as blocks. One line is one block; neighbouring items of the same kind of list join one list. As in Markdown, a
 * numbered list begins at its first item's number whatever the rest have, and one right after another is a list of its
 * own only where the mark after its numbers changes ("1. 2. 5) 6)").
 */
export function parseRichText(input: string | string[], opts: ParseOptions = {}): RichText {
  const strings = (Array.isArray(input) ? input : [input]).map(String);
  const blocks: RichBlock[] = [];
  /** The mark after the numbers ("." or ")") of the numbered list open at each depth: another one begins another list. */
  let marks: Array<string | undefined> = [];
  const addItem = (type: RichListType, spans: RichSpan[], depth: number, number?: ListNumber) => {
    const last = blocks[blocks.length - 1];
    if (!last || !isListBlock(last)) marks = [];
    marks.length = Math.min(marks.length, depth + 1);
    // A plain line a field reads as a numbered item has no mark, and any goes on from it.
    const goesOn = !number || marks[depth] === '' || marks[depth] === number.mark;
    marks[depth] = type === 'ol' ? (number?.mark ?? marks[depth] ?? '') : undefined;
    if (last && last.type === type && ((last as RichListBlock).depth ?? 0) === depth && goesOn) (last as RichListBlock).items.push(spans);
    else blocks.push({ type, items: [spans], ...(depth ? { depth } : {}), ...(goesOn ? {} : { start: number!.n }) });
  };
  const readLine = (line: string, depth: number) => {
    const plain = !!opts.markdown && line.startsWith(SEPARATOR);
    const marker =
      opts.markdown && !plain
        ? opts.articles && H2_MARKER.re.test(line)
          ? H2_MARKER
          : LINE_MARKERS.find((m) => m.re.test(line))
        : undefined;
    let body = plain ? line.slice(SEPARATOR.length) : marker ? line.replace(marker.re, '') : line;
    // A heading's ID after its words (#6258).
    const named = marker && takesHeadingId(marker.type) ? HEADING_ID_TEXT.exec(body.trimEnd()) : null;
    if (named) body = body.trimEnd().slice(0, named.index);
    const spans = parseInline(body, {}, opts);
    const type = marker?.type ?? (plain ? 'p' : (opts.plainAs ?? 'p'));
    if (LIST_BLOCKS.includes(type))
      addItem(type as RichListType, spans, depth, type === 'ol' && marker ? (listNumber(line) ?? undefined) : undefined);
    else blocks.push({ type: type as RichTextBlockType, spans, ...(named ? { id: named[1] } : {}) });
  };
  const readLines = (s: string) =>
    textLines(s, !!opts.markdown)
      .filter(Boolean)
      .forEach((line) => readLine(line, 0));
  for (const s of strings) {
    if (!(opts.articles && opts.markdown)) {
      readLines(s);
      continue;
    }
    for (const piece of articlePieces(s, opts)) {
      if ('block' in piece) blocks.push(piece.block);
      else if ('depth' in piece)
        textLines(piece.line, true)
          .filter(Boolean)
          .forEach((line) => readLine(line, piece.depth));
      else readLines(piece.lines);
    }
  }
  return cleanBlocks(blocks);
}

/**
 * Any value as blocks, without failing: canonical blocks stay as they are, and strings (a default written as plain
 * text, a hand edit) are read for their ** and * marks.
 */
export function toRichText(v: unknown, plainAs?: RichListType): RichText {
  if (typeof v === 'string') return parseRichText(v.split(/\n{2,}/), { plainAs });
  if (!Array.isArray(v)) return [];
  const blocks: RichBlock[] = [];
  for (const x of v) {
    if (isRichBlock(x)) blocks.push(x);
    else if (typeof x === 'string') blocks.push(...parseRichText(x, { plainAs }));
  }
  return mergeLists(cleanBlocks(blocks));
}

/** Neighbouring lists of the same kind, at the same depth, are one list, unless the second begins at a number of its own. */
export function mergeLists(blocks: RichText): RichText {
  const out: RichText = [];
  // The lists made here, which take the next one's items in place: copying the whole list for each would be quadratic.
  const own = new WeakSet<RichBlock>();
  for (const b of blocks) {
    const last = out[out.length - 1];
    if (
      last &&
      isListBlock(b) &&
      isListBlock(last) &&
      last.type === b.type &&
      (last.depth ?? 0) === (b.depth ?? 0) &&
      b.start === undefined
    ) {
      if (own.has(last)) for (const item of b.items) last.items.push(item);
      else {
        const joined = { ...last, items: [...last.items, ...b.items] };
        own.add(joined);
        out[out.length - 1] = joined;
      }
    } else out.push(b);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Text output
// ---------------------------------------------------------------------------

export const spansText = (spans: RichSpan[]) => spans.map((s) => s.text).join('');

/** What a picture says in words: its caption, or else its description (none when it is decorative). */
const imageWords = (b: RichImageBlock) => b.caption || (b.decorative ? '' : b.alt);

/** The words of one block alone: a table's cells apart, a row a line. */
function blockPlain(b: RichBlock): string {
  if (isListBlock(b)) return b.items.map(spansText).join('\n');
  if (isImageBlock(b)) return imageWords(b);
  if (isTableBlock(b)) return b.rows.map((r) => r.map(spansText).join(' ')).join('\n');
  return isTextBlock(b) ? spansText(b.spans) : '';
}

/** The words alone, for places that only hold plain text. */
export function richTextToPlain(blocks: RichText): string {
  return blocks.map(blockPlain).filter(Boolean).join('\n\n');
}

/** A line break inside a block ends its line with a backslash, and the block goes on in the next line. In a table's cell it is `<br>`, and a pipe is escaped. */
function escapeInline(text: string, cell = false): string {
  const marks = text.replace(/[\\*[\]`]/g, '\\$&').replace(/\{#(?=[A-Za-z][\w-]{0,60}\}(?:$|[^ \t\r\n]))/g, '{\\#');
  return cell ? marks.replace(/\|/g, '\\|').replace(/<br>/g, '\\<br>').replace(/\n/g, '<br>') : marks.replace(/\n/g, '\\\n');
}

/** A heading's ID as the text form writes it, after its words: `### Reception times {#hours}` (#6258). */
const HEADING_ID_TEXT = /[^\S\n]+\{#([A-Za-z][\w-]{0,60})\}$/;

/**
 * A heading's words as the text form writes them, with its ID after them (see HEADING_ID_TEXT). Words that would read as
 * one keep their `#` literal.
 */
function headingMarkdown(b: RichTextBlock, pages: RichPages): string {
  const words = spansToMarkdown(b.spans, pages);
  if (b.id) return `${words} {#${b.id}}`;
  const m = HEADING_ID_TEXT.exec(words);
  return m ? `${words.slice(0, m.index)}${m[0].replace('{#', '{\\#')}` : words;
}

/** A line that would read as a block marker keeps its first character literal. */
export function escapeLineStart(line: string): string {
  // A pipe starts a table: the separator before it says the line is a paragraph.
  if (line.startsWith('|')) return SEPARATOR + line;
  return line.replace(/^(#{2,4}\s|>|[-+]\s|-{3,}$)/, '\\$1').replace(/^(\d+)([.)]\s)/, '$1\\$2');
}

/** Code within a line as the text form writes it: between runs of backticks longer than any it holds. */
function codeToMarkdown(text: string, cell: boolean): string {
  // Counted one run at a time: spread into Math.max, a long run of code would pass more arguments than a call takes.
  let longest = 0;
  for (const r of text.match(/`+/g) ?? []) longest = Math.max(longest, r.length);
  const fence = '`'.repeat(longest + 1);
  const pad = text.startsWith('`') || text.endsWith('`') || (text.startsWith(' ') && text.endsWith(' ') && text.trim()) ? ' ' : '';
  return `${fence}${pad}${cell ? text.replace(/\|/g, '\\|') : text}${pad}${fence}`;
}

/** A link's destination as the text form writes it: in angle brackets when it holds a bracket or a space. */
export const targetToMarkdown = (target: string) => (/[()\s]/.test(target) ? `<${target}>` : target);

function spansToMarkdown(spans: RichSpan[], pages: RichPages, cell = false): string {
  const marked = (s: RichSpan | undefined) => !!s && !!(s.strong || s.em);
  const written = spans.map((s, i) => {
    const mark = s.strong && s.em ? '***' : s.strong ? '**' : s.em ? '*' : '';
    const body = `${mark}${s.code ? codeToMarkdown(s.text, cell) : escapeInline(s.text, cell)}${mark}`;
    // In a table's cell `\|` is a pipe, so marked runs that touch there are written with nothing between them.
    const prev = spans[i - 1];
    // Marked runs of one link touch inside its words, as unlinked ones do.
    const gap = !cell && marked(s) && marked(prev) && sameLink(s.link, prev.link) ? SEPARATOR : '';
    return `${gap}${s.id ? `{#${s.id}}` : ''}${body}`;
  });
  let i = 0;
  // Code holding a bracket would end a label it is in, so it is written as a link of its own, apart from the words beside it.
  const unlabelled = (s: RichSpan) => !!s.code && /[[\]]/.test(s.text);
  return linkRuns(spans)
    .flatMap(({ link, spans: run }) => {
      const parts = [{ link, spans: [run[0]] }];
      for (let k = 1; k < run.length; k++) {
        if (unlabelled(run[k - 1]) || unlabelled(run[k])) parts.push({ link, spans: [run[k]] });
        else parts[parts.length - 1].spans.push(run[k]);
      }
      return parts;
    })
    .map(({ link, spans: run }) => {
      const body = written.slice(i, (i += run.length)).join('');
      if (!link) return body;
      const target = linkToTarget(link, pages);
      return `[${body}](${targetToMarkdown(target)}${linkTitle(link.newTab, linkRels(link), linkCount(link))})`;
    })
    .join('');
}

/**
 * One line of the text form read as a single paragraph, whatever it starts with: a table cell is never a list or a
 * heading, so "- 10%" or "1. Arrive" are its words. parseRichText with `markdown` reads its marks and links.
 */
export const asPlainLine = (line: string) => SEPARATOR + line;

/**
 * Words with their marks and links in the text form, as one line: what a table cell's field shows and the AI reads,
 * read back by parseRichText (with `markdown`) from asPlainLine.
 */
export const spansToText = (spans: RichSpan[], pages: RichPages): string => spansToMarkdown(spans, pages);

/** One string per paragraph or list item with ** and * marks: the form older code components were written for. */
export function richTextToParagraphs(blocks: RichText): string[] {
  const line = (spans: RichSpan[]) => spans.map((s) => (s.strong ? `**${s.text}**` : s.em ? `*${s.text}*` : s.text)).join('');
  return blocks.flatMap((b) =>
    isListBlock(b) ? b.items.map(line) : isTableBlock(b) ? b.rows.map((r) => r.map(line).join(' ')) : isTextBlock(b) ? [line(b.spans)] : []
  );
}

/**
 * A fenced block of code as the text form writes it: between lines of backticks longer than any line of them it holds,
 * its language (when it has one) after the opening backticks.
 */
export function fenceToMarkdown(text: string, lang?: string): string {
  const longest = Math.max(2, ...(text.match(/^ {0,3}`+/gm) ?? []).map((r) => r.trim().length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}${codeLang(lang) ?? ''}\n${text}\n${fence}`;
}

/** A table as the text form writes it: a row a line, `|` between cells, a line of dashes under a row of headings or, with none, first. */
function tableToMarkdown(b: RichTableBlock, pages: RichPages): string {
  const width = b.rows[0]?.length ?? 0;
  // A cell of dashes alone keeps its first one literal, so no row of words reads as the line of dashes.
  const cell = (c: RichSpan[]) => spansToMarkdown(c, pages, true).replace(/^(:?)-/, '$1\\-');
  const row = (r: RichSpan[][]) => `| ${r.map(cell).join(' | ')} |`;
  const dashes = `|${' --- |'.repeat(width)}`;
  const rows = b.rows.map(row);
  return (b.head ? [rows[0], dashes, ...rows.slice(1)] : [dashes, ...rows]).join('\n');
}

/**
 * The markers of a text's numbered items, as its blocks are written in order: each list's numbers, with the other mark
 * after them ("5)" rather than "5.") where a list begins right after another, which Markdown reads as one otherwise.
 */
export class NumberMarks {
  private numbers = new ListNumbers();
  private marks: string[] = [];
  /** The marker of each of the block's items, by its place in the block. */
  of(b: RichBlock): (i: number) => string {
    if (!isListBlock(b)) {
      this.numbers.reset();
      this.marks = [];
      return () => '';
    }
    const depth = Math.min(b.depth ?? 0, this.marks.length);
    const beside = this.numbers.goesOn('ol', depth) && b.type === 'ol';
    const mark = !beside ? '.' : b.start === undefined ? this.marks[depth] : this.marks[depth] === '.' ? ')' : '.';
    this.marks.length = depth;
    this.marks.push(mark);
    const first = this.numbers.add(b);
    return (i) => `${first + i}${mark}`;
  }
}

/**
 * The small text form the inspector edits and the AI reads; parseRichText with `markdown` reads it back. A text written
 * a block at a time gives each call the same `marks`, so its numbered lists count as they do written whole.
 */
export function richTextToMarkdown(blocks: RichText, pages: RichPages, plainAs?: RichListType, marks = new NumberMarks()): string {
  const line = (spans: RichSpan[]) => escapeLineStart(spansToMarkdown(spans, pages));
  return blocks
    .map((b) => {
      const number = marks.of(b);
      // A list inside a list item is indented under it, two spaces a level. An item with no words of its own (it holds
      // the list after it) is the separator alone.
      const indent = isListBlock(b) ? '  '.repeat(b.depth ?? 0) : '';
      const item = (it: RichSpan[]) => (it.length ? spansToMarkdown(it, pages) : SEPARATOR);
      switch (b.type) {
        case 'ul':
          return b.items.map((it) => `${indent}- ${item(it)}`).join('\n');
        case 'check':
          return b.items.map((it) => `${indent}- [x] ${item(it)}`).join('\n');
        case 'ol':
          return b.items.map((it, i) => `${indent}${number(i)} ${item(it)}`).join('\n');
        case 'pre':
          return fenceToMarkdown(spansText(b.spans), b.lang);
        case 'table':
          return tableToMarkdown(b, pages);
        case 'hr':
          return '---';
        case 'h2':
          return `## ${headingMarkdown(b, pages)}`;
        case 'h3':
          return `### ${headingMarkdown(b, pages)}`;
        case 'h4':
          return `#### ${headingMarkdown(b, pages)}`;
        case 'blockquote':
          return `> ${spansToMarkdown(b.spans, pages)}`;
        case 'image':
          // For reading only: a picture is placed with the library picker, never typed.
          return `![${escapeInline(b.decorative ? '' : b.alt)}](asset:${b.assetId}${b.caption ? ` "${b.caption.replace(/"/g, "'")}"` : ''})`;
        default:
          // Where a plain line would become a list item, a paragraph says that it is one.
          return (plainAs ? SEPARATOR : '') + line(b.spans);
      }
    })
    .join('\n\n');
}

/**
 * Why the writer cannot edit a post's stored text in place, or null when it can: text damaged by a hand edit, or
 * written by a newer version, which writing it back would lose.
 */
export function articleProblem(body: unknown): string | null {
  // Not a download: post text cannot keep one yet, so the writer could not write it back.
  const LINKS = ['page', 'entry', 'collection', 'feed', 'storefront', 'url', 'email', 'tel', 'anchor'];
  // A link the writer can show: one of the kinds it knows, with an address that is text.
  const link = (l: unknown) =>
    l === undefined ||
    (!!l &&
      typeof l === 'object' &&
      LINKS.includes((l as LinkValue).type) &&
      typeof (l as LinkValue).target === 'string' &&
      ((l as LinkValue).anchor === undefined || typeof (l as LinkValue).anchor === 'string') &&
      ((l as LinkValue).query === undefined || typeof (l as LinkValue).query === 'string'));
  const spans = (v: unknown) =>
    Array.isArray(v) &&
    v.every(
      (s) => !!s && typeof s === 'object' && typeof (s as { text?: unknown }).text === 'string' && link((s as { link?: unknown }).link)
    );
  const ok =
    Array.isArray(body) &&
    body.every((b) => {
      if (!isRichBlock(b)) return false;
      if (isImageBlock(b) || isRuleBlock(b)) return true;
      // A block of code is its text alone.
      if (b.type === 'pre') return spans(b.spans) && b.spans.every((s) => !s.link);
      return spanRuns(b).every(spans);
    });
  return ok
    ? null
    : 'This post’s text holds something the writer cannot show (a hand edit, or a newer version of SiteOrigin Studio), so it is not edited here. Project health says what.';
}
