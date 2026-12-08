/**
 * The author's own words in dictation (#4537): a stretch's final words with the vocabulary's spellings put right and
 * its snippets written out, in one pass from the start, so nothing written by one is changed again by another.
 *
 * At each word, the longest run of words that is one of these wins:
 * - a snippet's trigger, on its own or after "insert" or "paste": its text;
 * - a word's mishearing ("heard as"): the word;
 * - the word itself, with other capitals, spaces or hyphens ("site origin", "Site-Origin"): the word as spelled;
 * - only when none of those is there, one word heard as a near miss of a long one: one letter changed or two swapped
 *   for a word of seven letters or more, or two edits (one letter more or fewer at most) for one of ten or more, never
 *   starting with another letter, and never when two words are as near. Shorter words, and runs of several words, have
 *   none: too many ordinary words and phrases are that near them ("element of" is not "Elementor").
 * A plural or possessive ending ("s", "es", "'s") a word was heard with is kept on the word.
 */
import { spokenKey, type DictationSnippet, type DictationTerm } from '@shared/dictation';

export interface DictationWords {
  vocabulary: readonly DictationTerm[];
  snippets: readonly DictationSnippet[];
}

export interface VocabularyResult {
  text: string;
  /** The text begins with a word or snippet written as the author spelled it: its capitals are kept, even there. */
  exactStart: boolean;
}

/** The words "insert" and "paste" before a trigger: said to make it plain a snippet is wanted. */
const PREFIXES = new Set(['insert', 'paste']);

/** A word as Whisper writes one: letters and digits, joined by an apostrophe, hyphen, dot, @ or underscore. */
const WORD = /[\p{L}\p{N}]+(?:['’\-.@_+][\p{L}\p{N}]+)*/gu;
/** What may come between the words of one run: spaces and hyphens, never a pause's punctuation. */
const JOIN = /^[\s\-–]*$/u;
/** Possessive and plural endings kept when the word before them is put right, the longest first. */
const ENDINGS = ["'s", '’s', 'es', 's'];

/** `run` as `look` finds it whole, or else with an ending taken off and put back on what it finds. */
function withEnding(run: string, look: (stem: string) => string | null | undefined): string | null {
  const whole = look(run);
  if (whole != null) return whole;
  const lower = run.toLocaleLowerCase();
  for (const e of ENDINGS) {
    if (!lower.endsWith(e) || lower.length <= e.length + 1) continue;
    const base = look(run.slice(0, -e.length));
    if (base != null) return base + run.slice(-e.length);
  }
  return null;
}

interface Token {
  start: number;
  end: number;
}

interface Compiled {
  snippets: Map<string, string>;
  heard: Map<string, string>;
  /** Each word by its letters and digits alone, lower case. */
  exact: Map<string, string>;
  near: Array<{ key: string; word: string }>;
  /** The most words a run can have and still be something here. */
  longest: number;
}

const compact = (key: string) => key.replace(/ /g, '');
const words = (key: string) => (key ? key.split(' ').length : 0);

const compiled = new WeakMap<DictationWords, Compiled>();

function compile(v: DictationWords): Compiled {
  const known = compiled.get(v);
  if (known) return known;
  const c: Compiled = { snippets: new Map(), heard: new Map(), exact: new Map(), near: [], longest: 1 };
  const fit = (key: string, extra = 0) => (c.longest = Math.max(c.longest, words(key) + extra));
  for (const s of v.snippets) {
    const key = spokenKey(s.trigger);
    if (!key || c.snippets.has(key)) continue;
    c.snippets.set(key, s.text);
    fit(key, 1);
  }
  for (const t of v.vocabulary) {
    const key = spokenKey(t.word);
    if (!key) continue;
    const letters = compact(key);
    if (!c.exact.has(letters)) {
      c.exact.set(letters, t.word);
      // Heard as two or three words at most ("site origin"), or as many as it has, and one more.
      fit(key, 2);
      if (letters.length >= 7 && !/\p{N}/u.test(letters)) c.near.push({ key: letters, word: t.word });
    }
    for (const h of t.heardAs) {
      const hk = spokenKey(h);
      if (hk && !c.heard.has(hk)) {
        c.heard.set(hk, t.word);
        fit(hk);
      }
    }
  }
  c.longest = Math.min(c.longest, 12);
  compiled.set(v, c);
  return c;
}

/**
 * The edits (Damerau's: a letter added, removed, changed, or two beside each other swapped) between `a` and `b`, or
 * more than `max` as soon as it is clear there are.
 */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, prev2[j - 2]! + 1);
      row.push(d);
      best = Math.min(best, d);
    }
    if (best > max) return max + 1;
    prev2 = prev;
    prev = row;
  }
  return prev[b.length]!;
}

/** The word `heard` is a near miss of, when only one is near enough and none as near. */
function nearMiss(c: Compiled, heard: string): string | null {
  if (heard.length < 6 || /\p{N}/u.test(heard)) return null;
  let found: string | null = null;
  let best = Infinity;
  let tied = false;
  for (const t of c.near) {
    if (t.key[0] !== heard[0]) continue;
    // One letter changed or two swapped (the same length); two edits only for a long word, one letter longer or shorter at most.
    const max = t.key.length >= 10 ? 2 : t.key.length === heard.length ? 1 : 0;
    if (!max || Math.abs(t.key.length - heard.length) > 1) continue;
    const d = editDistance(heard, t.key, max);
    if (d > max) continue;
    if (d < best) {
      best = d;
      found = t.word;
      tied = false;
    } else if (d === best && found !== t.word) tied = true;
  }
  return tied ? null : found;
}

/** A stretch's final words with the vocabulary and snippets applied (see the top of this file). */
export function applyVocabulary(text: string, v: DictationWords): VocabularyResult {
  if (!v.vocabulary.length && !v.snippets.length) return { text, exactStart: false };
  const c = compile(v);
  const tokens: Token[] = [...text.matchAll(WORD)].map((m) => ({ start: m.index!, end: m.index! + m[0].length }));
  const firstAt = tokens[0]?.start ?? -1;
  let out = '';
  let from = 0;
  let exactStart = false;
  const put = (start: number, end: number, replacement: string) => {
    out += text.slice(from, start) + replacement;
    from = end;
    if (start === firstAt) exactStart = true;
  };
  /** How many words, from the `i`th, are joined by nothing but spaces and hyphens: one run can be at most this long. */
  const reach = (i: number) => {
    let n = 1;
    while (i + n < tokens.length && n < c.longest && JOIN.test(text.slice(tokens[i + n - 1]!.end, tokens[i + n]!.start))) n++;
    return n;
  };
  const said = (i: number, n: number) => text.slice(tokens[i]!.start, tokens[i + n - 1]!.end);

  /** What the run of `n` words from the `i`th is, exactly: the text to write for it, or null. */
  const exactly = (i: number, n: number): string | null => {
    const run = said(i, n);
    const snippet = c.snippets.get(spokenKey(run));
    if (snippet !== undefined) return snippet;
    return withEnding(run, (r) => {
      const key = spokenKey(r);
      return key ? (c.heard.get(key) ?? c.exact.get(compact(key))) : null;
    });
  };

  for (let i = 0; i < tokens.length; ) {
    const longest = reach(i);
    let done = false;
    // "Insert" or "paste", then a snippet's trigger.
    if (PREFIXES.has(spokenKey(said(i, 1))) && longest > 1) {
      for (let n = longest - 1; n >= 1 && !done; n--) {
        const snippet = c.snippets.get(spokenKey(said(i + 1, n)));
        if (snippet === undefined) continue;
        put(tokens[i]!.start, tokens[i + n]!.end, snippet);
        i += n + 1;
        done = true;
      }
    }
    for (let n = longest; n >= 1 && !done; n--) {
      const r = exactly(i, n);
      if (r === null) continue;
      put(tokens[i]!.start, tokens[i + n - 1]!.end, r);
      i += n;
      done = true;
    }
    if (!done) {
      const word = withEnding(said(i, 1), (r) => nearMiss(c, compact(spokenKey(r))));
      if (word !== null) {
        put(tokens[i]!.start, tokens[i]!.end, word);
        i++;
        done = true;
      }
    }
    if (!done) i++;
  }
  return { text: out + text.slice(from), exactStart };
}
