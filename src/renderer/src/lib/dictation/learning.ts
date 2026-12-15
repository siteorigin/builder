/**
 * Learning from corrections (#4537): when the author corrects a word of a phrase dictation wrote, by hand and within a
 * minute of it being written, they are offered to save the correction to their vocabulary, so dictation writes it
 * their way from then on.
 *
 * The composer (panels/chat/) tells the learner each change to the message box's text: dictation's own writes, which
 * it watches, and the author's edits. An edit inside a watched phrase is a correction in progress; once the author has
 * stopped typing for a moment (or sends), the phrase as written and as it is now are compared word by word, and one
 * run of a few words changed into what looks like a name or a term ("sight origin" into "SiteOrigin", "jason" into
 * "JSON") is offered. A change of mind ("blue" into "red", "page" into "pages") or of punctuation alone is not.
 *
 * Positions are in the box's text as it shows it (mentions by their names). Nothing here touches the DOM or the store.
 */
import { spokenKey } from '@shared/dictation';

/** A correction made within this long of dictation writing the words is offered. */
export const LEARN_WINDOW_MS = 60_000;
/** A correction is looked at once the author has stopped changing the words for this long. */
export const LEARN_QUIET_MS = 1_500;
/** The most words on either side of a correction: more is a rewrite. */
const MOST_WORDS = 3;

export interface Correction {
  /** The words as dictation wrote them. */
  heard: string;
  /** The words as the author corrected them. */
  word: string;
  /** The whole phrase as dictation wrote it, the corrected words among it. */
  written: string;
}

export interface LearnerHost {
  /** Offer to save `c` to the vocabulary: what takes the offer back. */
  offer(c: Correction): () => void;
  /** Whether nothing would be learned from `c`: dictation writes it so already, or the words were the author's own. */
  known(c: Correction): boolean;
  /**
   * The conversation and the box's text now, when the learner is about to offer: a box changed meanwhile by other
   * means (a queued message put back in it) holds none of the words it watched.
   */
  current?: () => { scope: string; text: string };
  now?: () => number;
  setTimer?: (run: () => void, ms: number) => () => void;
}

interface Watch {
  start: number;
  end: number;
  /** The words as dictation wrote them. */
  written: string;
  /** When they were written. */
  at: number;
  /** Edited by hand since. */
  touched: boolean;
  /** Takes back the offer made for it, while one is out. */
  withdraw: (() => void) | null;
}

/** Where `prev` and `next` differ: `[start, end)` of `prev` became `[start, nextEnd)` of `next`. */
export interface TextChange {
  start: number;
  end: number;
  nextEnd: number;
}

/**
 * The one span `prev` became `next` by. With `caret` (where the caret is after the edit), the edit ends there, so a
 * letter typed beside the same letter is placed where it was typed.
 */
export function textChange(prev: string, next: string, caret: number | null = null): TextChange | null {
  if (prev === next) return null;
  const shortest = Math.min(prev.length, next.length);
  let suffix = 0;
  let prefix = 0;
  if (caret !== null && caret >= 0 && caret <= next.length) {
    const most = Math.min(shortest, next.length - caret);
    while (suffix < most && prev[prev.length - 1 - suffix] === next[next.length - 1 - suffix]) suffix++;
    while (prefix < shortest - suffix && prev[prefix] === next[prefix]) prefix++;
  } else {
    while (prefix < shortest && prev[prefix] === next[prefix]) prefix++;
    while (suffix < shortest - prefix && prev[prev.length - 1 - suffix] === next[next.length - 1 - suffix]) suffix++;
  }
  return { start: prefix, end: prev.length - suffix, nextEnd: next.length - suffix };
}

/** Punctuation around a word, which a correction keeps out of what it learns. */
const EDGES = /^[“"‘'([{]+|[.,!?;:…”"’')\]}]+$/gu;
const wordsOf = (text: string) => (text.match(/\S+/g) ?? []).map((w) => w.replace(EDGES, '')).filter((w) => spokenKey(w) !== '');
const lettersOf = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, '');
const ENDINGS = ['s', 'es', "'s", '’s'];

/** How many letters differ between `a` and `b` (Levenshtein's count). */
function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row.push(Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    prev = row;
  }
  return prev[b.length]!;
}

/**
 * The correction the author made to `written`, now `now`, or null when it is not one to learn: one run of one to three
 * words changed into one to three others, that look like a name or a term (a capital, a digit or a symbol in them, or
 * the words run together or split), and spelled much as the words heard were.
 */
export function correctionOf(written: string, now: string): Correction | null {
  const was = wordsOf(written);
  const is = wordsOf(now);
  let p = 0;
  while (p < was.length && p < is.length && was[p] === is[p]) p++;
  let s = 0;
  while (s < was.length - p && s < is.length - p && was[was.length - 1 - s] === is[is.length - 1 - s]) s++;
  const heardWords = was.slice(p, was.length - s);
  const wordWords = is.slice(p, is.length - s);
  if (!heardWords.length || !wordWords.length || heardWords.length > MOST_WORDS || wordWords.length > MOST_WORDS) return null;
  const heard = heardWords.join(' ');
  const word = wordWords.join(' ');
  // Only punctuation changed ("its" into "it's"): no word was misheard.
  if (heard.replace(/[^\p{L}\p{N}\s]/gu, '') === word.replace(/[^\p{L}\p{N}\s]/gu, '')) return null;
  const h = lettersOf(heard).toLocaleLowerCase();
  const w = lettersOf(word).toLocaleLowerCase();
  if (!h || !w) return null;
  // One more or fewer of a thing ("page" into "pages"): a change of mind, not of spelling.
  if (h !== w && ENDINGS.some((e) => h === w + e || w === h + e)) return null;
  // A number changed ("8080" into "8081") is a value changed, never a word misheard.
  if (!/\p{L}/u.test(heard) || !/\p{L}/u.test(word)) return null;
  const termLike = /[\p{Lu}\p{N}]|[^\p{L}\p{M}\p{N}\s'’]/u.test(word) || heardWords.length !== wordWords.length;
  if (!termLike) return null;
  // Spelled much as it was heard: at most half its letters different ("sight origin" and "SiteOrigin", not "blue" and "Red").
  if (distance(h, w) > Math.max(1, Math.floor(Math.max(h.length, w.length) / 2))) return null;
  return { heard, word, written };
}

export class CorrectionLearner {
  /** The box's text as the learner last heard it, and the conversation it is in. */
  private text: string | null = null;
  private scope: string | null = null;
  private watches: Watch[] = [];
  private timer: (() => void) | null = null;
  /** An IME is composing in the box: what it shows is not yet typed, so nothing is offered until it ends. */
  private composing = false;

  constructor(private readonly host: LearnerHost) {}

  /**
   * Dictation changed the box from `prev` to `next`, putting `edit.text` in place of `[edit.start, edit.end)` of
   * `prev`: words it wrote (watched from now), or words it took out (a "scratch that", `edit.text` empty). Phrases it
   * changed inside are no longer as written; those after move along. Where the edit was is told, never worked out from
   * the texts, which can't say which of two phrases the same an insertion went before.
   */
  dictated(scope: string, prev: string, next: string, edit: { start: number; end: number; text: string }): void {
    this.follow(scope, prev);
    const told = prev.slice(0, edit.start) + edit.text + prev.slice(edit.end) === next;
    const change = told ? { start: edit.start, end: edit.end, nextEnd: edit.start + edit.text.length } : textChange(prev, next);
    if (change && (change.end > change.start || change.nextEnd > change.start)) this.move(change, false);
    this.text = next;
    if (told && edit.text.trim())
      this.watches.push({
        start: edit.start,
        end: edit.start + edit.text.length,
        written: edit.text,
        at: this.now(),
        touched: false,
        withdraw: null
      });
  }

  /** An IME's composing in the box began or ended: a correction is looked at once it ends. */
  compose(on: boolean): void {
    this.composing = on;
    if (on) this.clearTimer();
    else if (this.watches.some((w) => w.touched && !w.withdraw)) this.wait();
  }

  /**
   * The author changed the box from `prev` to `next` by hand, the caret at `caret` after it (null for a selection), or
   * with the box's Undo or Redo (`history`), which corrects nothing: a phrase it changes is let go.
   */
  typed(scope: string, prev: string, next: string, caret: number | null, history = false): void {
    if (!this.follow(scope, prev)) {
      this.text = next;
      return;
    }
    const change = textChange(prev, next, caret);
    if (!change) return;
    // Moved against the text before the edit, where the phrases still are.
    if (history) this.move(change, false);
    else if (this.move(change, true, next.slice(change.start, change.nextEnd)) && !this.composing) this.wait();
    this.text = next;
  }

  /** The message is being sent: a correction made is looked at now, not after the pause. */
  flush(): void {
    this.clearTimer();
    this.look();
  }

  /** Another conversation, question or project in the box: nothing written before is watched. Offers out stay. */
  reset(): void {
    this.clearTimer();
    this.watches = [];
    this.text = null;
    this.scope = null;
  }

  dispose(): void {
    this.reset();
  }

  private now(): number {
    return this.host.now?.() ?? Date.now();
  }

  /** Whether the box is the one the learner knows: anything else changed it meanwhile, and what it watched is let go. */
  private follow(scope: string, prev: string): boolean {
    if (this.scope === scope && this.text === prev) return true;
    this.watches = [];
    this.scope = scope;
    this.text = prev;
    return false;
  }

  private drop(w: Watch): void {
    w.withdraw?.();
    this.watches = this.watches.filter((x) => x !== w);
  }

  /**
   * Moves the watched phrases for `change`. By hand (`byHand`), one inside a phrase (or at its edge, once the phrase is
   * being corrected) corrects it; otherwise it lets the phrase go. Whether one was corrected.
   */
  private move(change: TextChange, byHand: boolean, inserted = ''): boolean {
    const { start, end, nextEnd } = change;
    const delta = nextEnd - start - (end - start);
    let corrected = false;
    // Past the minute, a phrase not being corrected never will be.
    const now = this.now();
    this.watches = this.watches.filter((w) => w.touched || now - w.at <= LEARN_WINDOW_MS);
    const text = this.text ?? '';
    for (const w of [...this.watches]) {
      const insertion = start === end;
      // Typed at a phrase's edge, it goes on with the phrase's words when no space comes between: at its start once it
      // is being corrected (a first word retyped), at its end also when it ends in a word ("Element" made "Elementor").
      // Words typed after a space ("Then add a logo.") are words of their own.
      const atStart = byHand && w.touched && !/\s$/u.test(inserted);
      const atEnd = byHand && !/^\s/u.test(inserted) && (w.touched || /[\p{L}\p{M}\p{N}]$/u.test(text.slice(w.start, w.end)));
      const edge = insertion && ((start === w.start && atStart) || (start === w.end && atEnd));
      const before = insertion ? start < w.start || (start === w.start && !atStart) : end <= w.start;
      const after = insertion ? start > w.end || (start === w.end && !atEnd) : start >= w.end;
      if (before) {
        w.start += delta;
        w.end += delta;
      } else if (after) continue;
      else if (byHand && (edge || (start >= w.start && end <= w.end)) && now - w.at <= LEARN_WINDOW_MS) {
        w.end += delta;
        w.touched = true;
        // Changed again: the offer made for it is for words no longer there.
        w.withdraw?.();
        w.withdraw = null;
        corrected = true;
      } else this.drop(w);
    }
    return corrected;
  }

  private clearTimer(): void {
    this.timer?.();
    this.timer = null;
  }

  private wait(): void {
    this.clearTimer();
    const run = () => {
      this.timer = null;
      this.look();
    };
    if (this.host.setTimer) this.timer = this.host.setTimer(run, LEARN_QUIET_MS);
    else {
      const t = setTimeout(run, LEARN_QUIET_MS);
      this.timer = () => clearTimeout(t);
    }
  }

  /** Each phrase corrected and not yet offered: its correction offered, when it is one to learn. */
  private look(): void {
    const text = this.text;
    if (text === null || this.composing) return;
    const now = this.host.current?.();
    if (now && (now.scope !== this.scope || now.text !== text)) {
      // The box was changed by other means since: none of what was watched is there as the learner knows it.
      this.watches = [];
      return;
    }
    for (const w of this.watches) {
      if (!w.touched || w.withdraw) continue;
      const c = correctionOf(w.written, text.slice(w.start, w.end));
      if (c && !this.host.known(c)) w.withdraw = this.host.offer(c);
    }
  }
}
