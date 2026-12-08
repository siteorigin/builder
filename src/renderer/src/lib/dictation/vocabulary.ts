/**
 * The author's own words in dictation (#4537): a stretch's final words with the vocabulary's spellings put right and
 * its snippets written out, in one pass from the start, so nothing written by one is changed again by another.
 *
 * At each word, the longest run of words that is one of these wins (a snippet before a word, for runs as long):
 * - a snippet's trigger after "insert" or "paste", anywhere: its text;
 * - a snippet's trigger said as a whole clause, between pauses ("My email."): its text, without the pause's full stop;
 * - a word's mishearing ("heard as"): the word;
 * - a near miss of the word: the word itself written with other capitals, spaces or hyphens ("site origin",
 *   "Site-Origin", "iphone"), with a plural or possessive ending kept on it ("site origins"). Nearer misses than that
 *   (a letter changed) are left alone: they are as often another real word or name ("Kristen" is not "Kristin"), and the
 *   author teaches dictation those as mishearings, by hand or from a correction (learning.ts).
 * A run of words never reaches across a pause's punctuation, and a word with symbols in it ("C#", "C++") is matched
 * only by its mishearings, since its letters alone say another word.
 */
import { DICTATION_HEARD_AS_MAX, dictationWordKey, spokenKey, type DictationSnippet, type DictationTerm } from '@shared/dictation';
import type { Correction } from './learning';
import { isSpokenCommand } from './commands';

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

/**
 * A word as Whisper writes one: letters (with their marks) and digits, joined by an apostrophe, hyphen, dot, @,
 * underscore or plus, and the symbols a name can end with ("C++", "C#"), which keep it whole.
 */
const WORD = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’\-.@_+][\p{L}\p{M}\p{N}]+)*[#+]*/gu;
/** What may come between the words of one run: spaces and hyphens, never a pause's punctuation or a line break. */
const JOIN = /^[ \t\-–]*$/u;
/** Punctuation that ends a clause, as Whisper writes a pause. */
const CLAUSE = /[.!?;:,…。！？]|\n/u;
/** The full stop, question or exclamation mark ending a clause, taken with a snippet said as the whole of it. */
const FULL_STOP = /^[.!?…。！？]+(?=\s|$)/u;
/**
 * Text of only letters, digits, spaces, hyphens, apostrophes and dots: a word written so is found with other capitals
 * and spacing, and only words heard so are put right (never "C++", an address, or part of one).
 */
const PLAIN = /^[\p{L}\p{M}\p{N}\s\-–'’.]+$/u;
/** Possessive and plural endings kept on a word put right, the longest first. */
const ENDINGS = ["'s", '’s', 'es', 's'];

interface Compiled {
  snippets: Map<string, string>;
  /** Each mishearing by its spoken key, or one with symbols in it ("next_jes") by itself, lower case (`symbolKey`). */
  heard: Map<string, string>;
  /** Each plain word by its key without spaces or hyphens (dictationWordKey: "She'll" is not "Shell"). */
  exact: Map<string, string>;
  /** The most words a run can have and still be something here. */
  longest: number;
}

const wordCount = (key: string) => (key ? key.split(' ').length : 0);

const compiled = new WeakMap<DictationWords, Compiled>();

/** Words with symbols in them, as they are matched: only as written, whatever their capitals and spacing. */
const symbolKey = (text: string) => `\u0000${text.normalize('NFC').toLocaleLowerCase().replace(/\s+/g, ' ').trim()}`;

/** A mishearing as the matcher looks it up: by its spoken words, or with symbols in it, as written. */
export const heardKey = (text: string): string => (PLAIN.test(text) ? spokenKey(text) : symbolKey(text));

/**
 * Whether dictation hears `a` and `b` as the same: the same words said, or plain words the same but for capitals,
 * spaces, hyphens or dots between letters. Settings refuses a mishearing that is so the same as another word.
 */
export const sameSpoken = (a: string, b: string): boolean =>
  heardKey(a) === heardKey(b) || (PLAIN.test(a) && PLAIN.test(b) && dictationWordKey(a) === dictationWordKey(b));

function compile(v: DictationWords): Compiled {
  const known = compiled.get(v);
  if (known) return known;
  const c: Compiled = { snippets: new Map(), heard: new Map(), exact: new Map(), longest: 1 };
  const fit = (n: number) => (c.longest = Math.max(c.longest, n));
  for (const s of v.snippets) {
    const key = spokenKey(s.trigger);
    if (!key || c.snippets.has(key)) continue;
    c.snippets.set(key, s.text);
    fit(wordCount(key) + 1);
  }
  for (const t of v.vocabulary) {
    const key = spokenKey(t.word);
    if (!key) continue;
    const exact = dictationWordKey(t.word);
    if (PLAIN.test(t.word) && !c.exact.has(exact)) {
      c.exact.set(exact, t.word);
      // Heard in as many words as it has, or split into a few more ("VisualStudioCode" as "visual studio code").
      fit(wordCount(key) + 3);
    }
    for (const h of t.heardAs) {
      const hk = heardKey(h);
      if (hk && !c.heard.has(hk)) {
        c.heard.set(hk, t.word);
        fit(wordCount(hk));
      }
    }
  }
  compiled.set(v, c);
  return c;
}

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

/** A stretch's final words with the vocabulary and snippets applied (see the top of this file). */
export function applyVocabulary(text: string, v: DictationWords): VocabularyResult {
  if (!v.vocabulary.length && !v.snippets.length) return { text, exactStart: false };
  const c = compile(v);
  const tokens = [...text.matchAll(WORD)].map((m) => ({ start: m.index!, end: m.index! + m[0].length }));
  const firstAt = tokens[0]?.start ?? -1;
  let out = '';
  let from = 0;
  let exactStart = false;
  const put = (start: number, end: number, replacement: string) => {
    out += text.slice(from, start) + replacement;
    from = end;
    if (start === firstAt) exactStart = true;
  };
  const gapBefore = (i: number) => text.slice(i ? tokens[i - 1]!.end : 0, tokens[i]!.start);
  const gapAfter = (i: number) => text.slice(tokens[i]!.end, i + 1 < tokens.length ? tokens[i + 1]!.start : text.length);
  const clauseStarts = (i: number) => i === 0 || CLAUSE.test(gapBefore(i));
  const clauseEnds = (i: number) => i === tokens.length - 1 || CLAUSE.test(gapAfter(i));
  /** How many words, from the `i`th, are joined by nothing but spaces and hyphens: one run can be at most this long. */
  const reach = (i: number) => {
    let n = 1;
    while (i + n < tokens.length && n < c.longest && JOIN.test(gapBefore(i + n))) n++;
    return n;
  };
  const said = (i: number, n: number) => text.slice(tokens[i]!.start, tokens[i + n - 1]!.end);
  /** A snippet said from the `i`th word to the `last`: its text in their place, with the clause's full stop if it is all of it. */
  const snippet = (i: number, last: number, expansion: string) => {
    let end = tokens[last]!.end;
    if (clauseStarts(i) && clauseEnds(last)) end += FULL_STOP.exec(text.slice(end))?.[0].length ?? 0;
    put(tokens[i]!.start, end, expansion);
  };

  /** The word the run of `n` words from the `i`th is a mishearing or near miss of, or null. */
  const word = (i: number, n: number): string | null => {
    const run = said(i, n);
    // Words with symbols in them are put right only by a mishearing written just so: "C++" is never "c" said.
    if (!PLAIN.test(run)) return c.heard.get(symbolKey(run)) ?? null;
    return withEnding(run, (r) => {
      const key = spokenKey(r);
      if (!key) return null;
      const heard = c.heard.get(key);
      if (heard !== undefined) return heard;
      // Words run together only from words of two letters or more: "a part" is not "apart".
      if (n > 1 && key.split(' ').some((w) => w.length < 2)) return null;
      return c.exact.get(dictationWordKey(r));
    });
  };

  for (let i = 0; i < tokens.length;) {
    const longest = reach(i);
    let n = longest;
    let done = false;
    // "Insert" or "paste", then a snippet's trigger.
    if (PREFIXES.has(spokenKey(said(i, 1))))
      for (n = longest - 1; n >= 1 && !done; n--) {
        const expansion = c.snippets.get(spokenKey(said(i + 1, n)));
        if (expansion === undefined) continue;
        snippet(i, i + n, expansion);
        i += n + 1;
        done = true;
      }
    for (n = longest; n >= 1 && !done; n--) {
      const expansion = clauseStarts(i) && clauseEnds(i + n - 1) ? c.snippets.get(spokenKey(said(i, n))) : undefined;
      if (expansion !== undefined) snippet(i, i + n - 1, expansion);
      else {
        const w = word(i, n);
        if (w === null) continue;
        put(tokens[i]!.start, tokens[i + n - 1]!.end, w);
      }
      i += n;
      done = true;
    }
    if (!done) i++;
  }
  return { text: out + text.slice(from), exactStart };
}

/**
 * The vocabulary with `heard` saved as a mishearing of `word` (#4537): added to the word when it is there (whatever
 * its capitals or spacing), else a new word; and no longer a mishearing of any other word. A word heard as many things
 * already lets its oldest go, so the newest is always kept.
 */
export function addCorrection(vocabulary: readonly DictationTerm[], heard: string, word: string): DictationTerm[] {
  const hk = spokenKey(heard);
  const wk = dictationWordKey(word);
  let found = false;
  const next = vocabulary.map((t) => {
    const heardAs = t.heardAs.filter((h) => spokenKey(h) !== hk);
    if (dictationWordKey(t.word) !== wk) return heardAs.length === t.heardAs.length ? t : { ...t, heardAs };
    found = true;
    return { ...t, heardAs: [...heardAs, heard].slice(-DICTATION_HEARD_AS_MAX) };
  });
  return found ? next : [...next, { word, heardAs: [heard] }];
}

/**
 * Whether nothing would be learned from `c`: dictation writes it so already, or the words were the author's own: a
 * vocabulary word, or words of a snippet's text that the corrected phrase was written with.
 */
export function correctionKnown(c: Correction, now: DictationWords): boolean {
  // A spoken command ("send") is acted on before any vocabulary in the chat: never offered as a mishearing.
  if (isSpokenCommand(c.heard)) return true;
  if (applyVocabulary(c.heard, now).text === c.word) return true;
  if (now.vocabulary.some((t) => t.word === c.heard)) return true;
  const heard = ` ${spokenKey(c.heard)} `;
  return now.snippets.some((s) => s.text.trim() && c.written.includes(s.text.trim()) && ` ${spokenKey(s.text)} `.includes(heard));
}
