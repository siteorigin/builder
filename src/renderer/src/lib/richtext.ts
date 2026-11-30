/**
 * Rich text edited on the canvas, back to the document's form.
 *
 * The preview renders structured rich text as paragraphs, headings, quotes and lists holding <strong>, <em> and
 * <a>. When an inline edit ends, the bridge sends a small copy of what the editable element now holds (see
 * RichDomNode), and this module turns it back into blocks. Marks are independent, so text can be bold and italic
 * at once, and an asterisk is just a character. Links are read back by destination, so a page link keeps its ID.
 */
import type { ComponentDefinition, GraphNode, LinkValue, ProjectState, PropSchema, RichBlock, RichListBlock, RichSpan, RichText, ScalarPropSchema } from '@shared/types';
import { isBinding } from '@shared/types';
import { codeTakesBlocks, designCalled } from '@generator/index';
import { asParagraphList, isImageBlock, isListBlock, isTextBlock, mapRuns, sameRichText, spanRuns, toRichText } from '@shared/richtext';
import type { RichDomNode } from '@shared/richtext-tree';

export { blocksFromDom, type ArticleRead, type RichDomImage, type RichDomNode } from '@shared/richtext-tree';

type Components = Pick<ProjectState, 'components'>;

/**
 * Whether a property of `def` (or one field of it) is only ever handed to code as paragraph strings, which show no
 * subheading or quote: code's own rich text that doesn't take blocks, or a design's that goes to such code and
 * nowhere else.
 */
function paragraphsOnly(state: Components, def: ComponentDefinition, prop: string, field?: string, seen = new Set<string>()): boolean {
  const own = def.properties[prop];
  // Code converted from a design's file is given what that file was given: blocks (see designCalled).
  if (def.kind === 'code') {
    if (designCalled(state, def)) return false;
    const schema = field === undefined ? own : own?.type === 'list' || own?.type === 'object' ? own.fields[field] : undefined;
    return schema?.type === 'richtext' && !codeTakesBlocks(schema);
  }
  // A design shows rich text as blocks itself. A list's fields are read item by item and are not followed.
  if (!def.tree || seen.has(def.id) || own?.type === 'list') return false;
  seen.add(def.id);
  const reads = (v: unknown) => isBinding(v) && '$prop' in v && v.$prop === prop && v.field === field;
  let handed = false;
  for (const n of Object.values(def.tree.nodes)) {
    if (n.kind === 'text' && n.rich && reads(n.text)) return false;
    // The whole object handed on takes this field with it, wherever it then shows: not followed, so not marked.
    if (field !== undefined && n.kind === 'instance' && Object.values(n.props).some((v) => isBinding(v) && '$prop' in v && v.$prop === prop && v.field === undefined)) return false;
    if (n.kind !== 'instance') continue;
    const inner = state.components[n.definitionId];
    for (const [key, v] of Object.entries(n.props)) {
      if (!reads(v)) continue;
      if (!inner || !paragraphsOnly(state, inner, key, undefined, new Set(seen))) return false;
      handed = true;
    }
  }
  return handed;
}

/** A rich text schema as its editor reads it where no subheading or quote would show. Never stored. */
export type ParagraphsOnly = ScalarPropSchema & { paragraphsOnly?: true };

/**
 * A property's schema (or with `field`, one field's) as its editor reads it, marked `paragraphsOnly` where code is
 * handed its rich text as paragraph strings, in a list's or object's fields too.
 */
export function asCodeTakes<T extends PropSchema>(state: Components, def: ComponentDefinition, prop: string, schema: T, field?: string): T {
  const s: PropSchema = schema;
  const mark = <S extends ScalarPropSchema>(x: S, key?: string): S => (x.type === 'richtext' && paragraphsOnly(state, def, prop, key) ? { ...x, paragraphsOnly: true } : x);
  if (s.type === 'list' || s.type === 'object') return { ...s, fields: Object.fromEntries(Object.entries(s.fields).map(([k, f]) => [k, mark(f, k)])) } as unknown as T;
  return mark(s as ScalarPropSchema, field) as T;
}

const MAX_NODES = 5000;
const MAX_DEPTH = 16;
/** Any run the page can send (its commit budget): the field's own limit judges the length, and offers back what it
 *  refuses (#1447). */
const MAX_TEXT = 150000;
const MAX_HREF = 2100;

/** Validate an untrusted copy from the preview; null when it is malformed or too large. */
export function richDom(v: unknown): RichDomNode[] | null {
  let budget = MAX_NODES;
  const ok = (n: unknown, depth: number): boolean => {
    if (--budget < 0 || depth > MAX_DEPTH) return false;
    if (typeof n === 'string') return n.length <= MAX_TEXT;
    if (!n || typeof n !== 'object') return false;
    const e = n as Record<string, unknown>;
    return typeof e.tag === 'string' && e.tag.length <= 20 && (e.b === undefined || typeof e.b === 'boolean') && (e.i === undefined || typeof e.i === 'boolean') && (e.check === undefined || typeof e.check === 'boolean') && (e.newTab === undefined || typeof e.newTab === 'boolean') && (e.rel === undefined || (Array.isArray(e.rel) && e.rel.length <= 3 && e.rel.every((t) => typeof t === 'string' && t.length <= 20))) && (e.href === undefined || (typeof e.href === 'string' && e.href.length <= MAX_HREF)) && list(e.children, depth + 1);
  };
  // Every index, holes included (every() would skip a hole and leave it to throw later).
  const list = (a: unknown, depth: number) => Array.isArray(a) && a.length <= MAX_NODES && Array.from(a).every((n) => ok(n, depth));
  return list(v, 0) ? (v as RichDomNode[]) : null;
}

/**
 * For each edited item, the unchanged item it is (the longest run of items kept in order), or -1 for one that changed
 * or is new. An edit is at most a few hundred items, so the table stays small.
 */
function alignItems(before: string[], after: string[]): number[] {
  const n = before.length;
  const m = after.length;
  const lcs = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = before[i] === after[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const out = new Array<number>(m).fill(-1);
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (before[i] === after[j]) out[j++] = i++;
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) i++;
    else j++;
  }
  return out;
}

/**
 * What an inline edit of rich text stores. A node that lists paragraphs it shares with places showing them as
 * paragraphs (`paragraphList`) is edited as that list; when the text held paragraphs, each item goes back to what it
 * was (a paragraph, or an item of its list), so neither those places nor an edit that changes nothing see a
 * different kind of block. Unchanged items are found by their words, in order; a changed one takes the kind of the
 * item in its place while the edit keeps the number of items, and is a paragraph otherwise.
 */
/**
 * `next`, text edited on the page, with the links of `before` (the text as stored) that the page shows as words alone
 * put back on those words (#2278): a link to an entry with no page of its own, or to a term's archive while no
 * published entry is filed under it, renders no link the edit could carry, yet stays the author's. Each goes back on
 * its words where the edit left them unlinked: the same occurrence of them (the second "clay" stays the second), or
 * while the edit changed how many there are, the one nearest where they were. Words marked differently since (one of
 * them made bold) are still its words. One whose words are gone goes with them, and one the edit kept is left as it is.
 */
export function keepUnshownLinks(before: unknown, next: RichText, shown: (link: LinkValue) => boolean): RichText {
  const runsOf = (blocks: RichText) => blocks.flatMap((b) => (isImageBlock(b) ? [] : spanRuns(b)));
  const same = (a: LinkValue, b: LinkValue) => JSON.stringify(a) === JSON.stringify(b);
  // Runs are told apart by a character text never holds, so a line break inside a link's words is still its words.
  const END = '\u0000';
  // The text before, run after run, with where each link the page did not show was in it.
  let was = '';
  const lost: Array<{ from: number; to: number; link: LinkValue }> = [];
  for (const run of runsOf(toRichText(before))) {
    for (const s of run) {
      const last = lost.at(-1);
      if (s.link && !shown(s.link)) {
        if (last && last.to === was.length && same(last.link, s.link)) last.to += s.text.length;
        else lost.push({ from: was.length, to: was.length + s.text.length, link: s.link });
      }
      was += s.text;
    }
    was += END;
  }
  if (!lost.length) return next;
  // The edited text the same way, with what in it is linked already.
  const runs = runsOf(next);
  let now = '';
  const starts: number[] = [];
  const kept: LinkValue[] = [];
  const spans: Array<[number, number]> = [];
  for (const run of runs) {
    starts.push(now.length);
    for (const s of run) {
      if (s.link) {
        spans.push([now.length, now.length + s.text.length]);
        kept.push(s.link);
      }
      now += s.text;
    }
    now += END;
  }
  // What the edit linked (the author's) and what links come back to here, each marked once.
  const authored = new Uint8Array(now.length + 1);
  for (const [a, b] of spans) authored.fill(1, a, b);
  const taken = authored.slice();
  const word = (c: string | undefined) => !!c && /[\p{L}\p{N}_]/u.test(c);
  // Whole words, when the link was on whole words: "clay" is not the start of "claymore", but "order" in "preorder" is.
  const whole = (text: string, at: number, words: string) => !(word(words[0]) && word(text[at - 1])) && !(word(words.at(-1)) && word(text[at + words.length]));
  const found = new Map<string, number[]>();
  const occurrences = (text: string, words: string, key: string, wholeOnly: boolean) => {
    let out = found.get(key);
    if (out) return out;
    out = [];
    for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, at + 1)) if (!wholeOnly || whole(text, at, words)) out.push(at);
    found.set(key, out);
    return out;
  };
  const free = (from: number, to: number, marks = taken) => {
    for (let i = from; i < to; i++) if (marks[i] || now[i] === END) return false;
    return true;
  };
  const placed: Array<{ from: number; to: number; link: LinkValue }> = [];
  const place = (at: number, words: string, link: LinkValue) => {
    placed.push({ from: at, to: at + words.length, link });
    taken.fill(1, at, at + words.length);
  };
  // Each link's same occurrence first, so none is taken by another link looking for somewhere near.
  const nearby: Array<{ from: number; words: string; link: LinkValue; there: number[] }> = [];
  for (const { from, to, link } of lost) {
    const words = was.slice(from, to);
    if (!words.trim() || kept.some((k) => same(k, link))) continue;
    const wholeOnly = whole(was, from, words);
    const then = occurrences(was, words, `was\n${wholeOnly}\n${words}`, wholeOnly);
    // Only words of the same shape: a link on part of a word never moves onto a word of its own, nor the reverse.
    const there = occurrences(now, words, `now\n${wholeOnly}\n${words}`, wholeOnly).filter((a) => whole(now, a, words) === wholeOnly);
    const wanted = there.length === then.length ? there[then.indexOf(from)] : undefined;
    // The same occurrence, unless the edit linked it to something else: then that link has replaced this one.
    if (wanted !== undefined && !free(wanted, wanted + words.length, authored)) continue;
    if (wanted !== undefined && free(wanted, wanted + words.length)) place(wanted, words, link);
    else nearby.push({ from, words, link, there });
  }
  for (const { from, words, link, there } of nearby) {
    const near = (from * now.length) / Math.max(1, was.length);
    let at: number | undefined;
    for (const a of there) if (free(a, a + words.length) && (at === undefined || Math.abs(a - near) < Math.abs(at - near))) at = a;
    if (at !== undefined) place(at, words, link);
  }
  if (!placed.length) return next;
  // Each run's spans cut where a link comes back, its words keeping their own marks.
  let r = 0;
  return next.map((b) =>
    isImageBlock(b)
      ? b
      : mapRuns(b, (run) => {
          let at = starts[r++];
          return run.flatMap((s) => {
            const start = at;
            at += s.text.length;
            if (s.link) return [s];
            const cuts = [...new Set([start, at, ...placed.flatMap((p) => [p.from, p.to]).filter((c) => c > start && c < at)])].sort((x, y) => x - y);
            return cuts
              .slice(0, -1)
              .map((c, i) => {
                const piece: RichSpan = { ...s, text: s.text.slice(c - start, cuts[i + 1] - start) };
                const link = placed.find((p) => c >= p.from && cuts[i + 1] <= p.to)?.link;
                return link ? { ...piece, link } : piece;
              })
              .filter((x) => x.text);
          });
        })
  );
}

export function storedEdit(node: GraphNode | undefined, current: unknown, next: string | RichText): string | RichText {
  const kind = node?.kind === 'text' && node.rich ? node.paragraphList : undefined;
  if (!kind || !Array.isArray(next)) return next;
  const shown = toRichText(current);
  // Shown as written: what was edited is what is stored.
  if (sameRichText(asParagraphList(shown, kind), shown)) return next;
  if (!next.length || !next.every((b) => b.type === kind && isListBlock(b))) return next;
  const items = next.flatMap((b) => (b as RichListBlock).items);
  const before = shown.flatMap((b) => (isListBlock(b) ? b.items.map((spans) => ({ spans, item: true })) : isTextBlock(b) ? [{ spans: b.spans, item: false }] : []));
  const keys = before.map((b) => JSON.stringify(b.spans));
  const itemKeys = items.map((spans) => JSON.stringify(spans));
  const matched = alignItems(keys, itemKeys);
  // An item moved past others (Move item up or down) is still the item it was: what the run in order left
  // unmatched is matched by its words before anything falls back to the kind of the item in its place.
  const used = new Set(matched.filter((m) => m >= 0));
  const byWords = (sp: RichSpan[]) => sp.map((x) => x.text).join('');
  // First by their spans, then by their words alone (an item moved and then linked or made bold keeps its words).
  for (const same of [(i: number, j: number) => keys[i] === itemKeys[j], (i: number, j: number) => byWords(before[i].spans) === byWords(items[j])])
    matched.forEach((m, j) => {
      if (m >= 0) return;
      const k = keys.findIndex((_, i) => !used.has(i) && same(i, j));
      if (k < 0) return;
      matched[j] = k;
      used.add(k);
    });
  // While the edit keeps the number of items, a changed one is the item it replaced: the items still unmatched on
  // each side are paired in order (one moved and then changed is still the item that moved).
  const spare = before.flatMap((b, i) => (used.has(i) ? [] : [b.item]));
  let nextSpare = 0;
  const out: RichBlock[] = [];
  items.forEach((spans, i) => {
    const found = matched[i];
    const item = found >= 0 ? before[found].item : before.length === items.length && !!spare[nextSpare++];
    const last = out[out.length - 1];
    if (!item) out.push({ type: 'p', spans });
    else if (last && last.type === kind && isListBlock(last)) last.items.push(spans);
    else out.push({ type: kind, items: [spans] });
  });
  return out;
}
