/**
 * Learning from corrections (#4537): a word of a just-dictated phrase corrected by hand within a minute is offered, once
 * the author has paused, as a correction to save to the vocabulary; changes of mind, punctuation, Undo, edits elsewhere
 * and late corrections are not.
 */
import { describe, expect, it } from 'vitest';
import {
  CorrectionLearner,
  LEARN_QUIET_MS,
  LEARN_WINDOW_MS,
  correctionOf,
  textChange,
  type Correction
} from '../../src/renderer/src/lib/dictation/learning';

/** A message box as text, with a learner told of every change to it as the composer tells it. */
function box(known: (c: Correction) => boolean = () => false, current?: () => { scope: string; text: string }) {
  let t = 0;
  let timers: Array<{ at: number; run: () => void }> = [];
  const offers: Array<Correction & { withdrawn: boolean }> = [];
  const learner = new CorrectionLearner({
    offer: (c) => {
      const o = { ...c, withdrawn: false };
      offers.push(o);
      return () => void (o.withdrawn = true);
    },
    known,
    current,
    now: () => t,
    setTimer: (run, ms) => {
      const timer = { at: t + ms, run };
      timers.push(timer);
      return () => void (timers = timers.filter((x) => x !== timer));
    }
  });
  let text = '';
  const b = {
    learner,
    offers,
    get text() {
      return text;
    },
    advance(ms: number) {
      t += ms;
      const due = timers.filter((x) => x.at <= t);
      timers = timers.filter((x) => x.at > t);
      for (const x of due) x.run();
    },
    /** Dictation writes `words` at `at` (the end by default). */
    dictate(words: string, at = text.length, scope = 'c1') {
      const prev = text;
      text = text.slice(0, at) + words + text.slice(at);
      learner.dictated(scope, prev, text, { start: at, end: at, text: words });
    },
    /** The author replaces `[start, end)` with `words`, the caret after them. */
    type(start: number, end: number, words: string, opts: { history?: boolean; scope?: string } = {}) {
      const prev = text;
      text = text.slice(0, start) + words + text.slice(end);
      learner.typed(opts.scope ?? 'c1', prev, text, opts.history ? null : start + words.length, opts.history);
    },
    /** The author retypes `[start, end)` as `words` a key at a time: backspaces first, then each letter. */
    retype(start: number, end: number, words: string) {
      for (let i = end; i > start; i--) b.type(i - 1, i, '');
      for (let i = 0; i < words.length; i++) b.type(start + i, start + i, words[i]!);
    }
  };
  return b;
}

describe('a correction of dictated words', () => {
  it('is offered once the author pauses after retyping a word a key at a time, through an empty word', () => {
    const b = box();
    b.dictate('Open the sight origin settings.');
    const at = b.text.indexOf('sight origin');
    b.advance(5_000);
    b.retype(at, at + 'sight origin'.length, 'SiteOrigin');
    expect(b.text).toBe('Open the SiteOrigin settings.');
    b.advance(LEARN_QUIET_MS - 1);
    expect(b.offers).toEqual([]);
    b.advance(1);
    expect(b.offers).toMatchObject([{ heard: 'sight origin', word: 'SiteOrigin', withdrawn: false }]);
  });

  it('waits for the author to stop typing: each key starts the pause again', () => {
    const b = box();
    b.dictate('Deploy to jason.');
    b.type(10, 15, 'J');
    b.advance(LEARN_QUIET_MS - 100);
    b.type(11, 11, 'SON');
    b.advance(LEARN_QUIET_MS - 100);
    expect(b.offers).toEqual([]);
    b.advance(100);
    expect(b.offers.map((o) => o.word)).toEqual(['JSON']);
  });

  it('is offered for a word replaced over a selection, and for one corrected in a later phrase', () => {
    const b = box();
    b.dictate('Build it with Elementer.');
    b.dictate(' Then deploy to jason.');
    const at = b.text.indexOf('jason');
    b.type(at, at + 'jason'.length, 'JSON');
    b.advance(LEARN_QUIET_MS);
    expect(b.offers.map((o) => [o.heard, o.word])).toEqual([['jason', 'JSON']]);
  });

  it('takes an offer back when the words are changed again, and offers what they become', () => {
    const b = box();
    b.dictate('Use Elementer here.');
    const at = b.text.indexOf('Elementer');
    b.type(at, at + 'Elementer'.length, 'Element');
    b.advance(LEARN_QUIET_MS);
    expect(b.offers).toMatchObject([{ heard: 'Elementer', word: 'Element', withdrawn: false }]);
    b.type(at + 'Element'.length, at + 'Element'.length, 'or');
    expect(b.offers[0]!.withdrawn).toBe(true);
    b.advance(LEARN_QUIET_MS);
    expect(b.offers[1]).toMatchObject({ heard: 'Elementer', word: 'Elementor', withdrawn: false });
  });

  it('is offered at once when the message is sent before the pause', () => {
    const b = box();
    b.dictate('Add jason data.');
    const at = b.text.indexOf('jason');
    b.type(at, at + 5, 'JSON');
    b.learner.flush();
    expect(b.offers.map((o) => o.word)).toEqual(['JSON']);
  });

  it('is never offered for a correction made more than a minute after the words were written', () => {
    const b = box();
    b.dictate('Deploy to jason.');
    b.advance(LEARN_WINDOW_MS + 1);
    const at = b.text.indexOf('jason');
    b.type(at, at + 5, 'JSON');
    b.advance(LEARN_QUIET_MS);
    expect(b.offers).toEqual([]);
  });

  it('follows words typed before the phrase, and leaves words typed after it out of the correction', () => {
    const b = box();
    b.dictate('Deploy to jason.');
    b.type(0, 0, 'First, ');
    b.type(b.text.length, b.text.length, ' And more.');
    const at = b.text.indexOf('jason');
    b.type(at, at + 5, 'JSON');
    b.advance(LEARN_QUIET_MS);
    expect(b.offers.map((o) => [o.heard, o.word])).toEqual([['jason', 'JSON']]);
  });

  it('lets a phrase go once an edit reaches across its edge, the box’s Undo changes it, or dictation writes inside it', () => {
    const across = box();
    across.dictate('Hello.');
    across.dictate(' Deploy to jason.');
    across.type(3, 10, 'p! Dep');
    across.advance(LEARN_QUIET_MS);
    expect(across.offers).toEqual([]);

    const undone = box();
    undone.dictate('Deploy to jason.');
    const at = undone.text.indexOf('jason');
    undone.type(at, at + 5, 'JSON', { history: true });
    undone.advance(LEARN_QUIET_MS);
    expect(undone.offers).toEqual([]);

    const inside = box();
    inside.dictate('Deploy to jason.');
    inside.dictate(' now', inside.text.indexOf(' to'));
    const j = inside.text.indexOf('jason');
    inside.type(j, j + 5, 'JSON');
    inside.advance(LEARN_QUIET_MS);
    expect(inside.offers).toEqual([]);
  });

  it('watches the phrase written where dictation says, when the same words were written before', () => {
    const b = box();
    b.dictate('Jason.');
    // The caret moved back to the start, and the same words were dictated there.
    b.dictate('Jason. ', 0);
    expect(b.text).toBe('Jason. Jason.');
    // The second "Jason" in the box is the first one dictated.
    b.type(7, 12, 'JSON');
    b.advance(LEARN_QUIET_MS);
    expect(b.offers.map((o) => [o.heard, o.word])).toEqual([['Jason', 'JSON']]);
    b.type(0, 5, 'JSON');
    b.advance(LEARN_QUIET_MS);
    expect(b.offers).toHaveLength(2);
  });

  it('offers nothing while an IME is composing, and looks once it ends', () => {
    const b = box();
    b.dictate('Use Jason.');
    b.learner.compose(true);
    b.type(4, 9, 'JSON');
    b.advance(LEARN_QUIET_MS * 3);
    expect(b.offers).toEqual([]);
    // Cancelled: the words are as written again.
    b.type(4, 8, 'Jason');
    b.learner.compose(false);
    b.advance(LEARN_QUIET_MS);
    expect(b.offers).toEqual([]);
    b.learner.compose(true);
    b.type(4, 9, 'JSON');
    b.learner.compose(false);
    b.advance(LEARN_QUIET_MS);
    expect(b.offers.map((o) => o.word)).toEqual(['JSON']);
  });

  it('offers nothing once the box holds something else, put there by other means before the pause ended', () => {
    let shown = { scope: 'c1', text: '' };
    const b = box(
      () => false,
      () => shown
    );
    b.dictate('Use Jason.');
    b.type(4, 9, 'JSON');
    shown = { scope: 'c1', text: 'A queued follow-up' };
    b.advance(LEARN_QUIET_MS);
    expect(b.offers).toEqual([]);
  });

  it('counts letters typed onto the end of a phrase’s last word, and never words typed after it', () => {
    const extended = box();
    extended.dictate('Build it with Element');
    extended.type(extended.text.length, extended.text.length, 'o');
    extended.type(extended.text.length, extended.text.length, 'r');
    extended.advance(LEARN_QUIET_MS);
    expect(extended.offers.map((o) => [o.heard, o.word])).toEqual([['Element', 'Elementor']]);

    const after = box();
    after.dictate('Add jason.');
    after.type(4, 9, 'JSON');
    for (const ch of ' Then add a logo.') after.type(after.text.length, after.text.length, ch);
    after.advance(LEARN_QUIET_MS);
    expect(after.offers.map((o) => [o.heard, o.word])).toEqual([['jason', 'JSON']]);
  });

  it('lets everything go when the box it knows was changed by other means in the same conversation', () => {
    const b = box();
    b.dictate('Deploy to jason.');
    b.learner.typed('c1', 'Something else', 'Something else.', 15);
    const at = b.text.indexOf('jason');
    b.type(at, at + 5, 'JSON');
    b.advance(LEARN_QUIET_MS);
    expect(b.offers).toEqual([]);
  });

  it('lets everything go when the box changed by other means, or is another conversation’s', () => {
    const b = box();
    b.dictate('Deploy to jason.');
    const at = b.text.indexOf('jason');
    // Another conversation's box, with the same text.
    b.type(at, at + 5, 'JSON', { scope: 'c2' });
    b.advance(LEARN_QUIET_MS);
    expect(b.offers).toEqual([]);
  });

  it('is not offered when dictation already writes it so', () => {
    const b = box((c) => c.word === 'JSON');
    b.dictate('Deploy to jason.');
    const at = b.text.indexOf('jason');
    b.type(at, at + 5, 'JSON');
    b.advance(LEARN_QUIET_MS);
    expect(b.offers).toEqual([]);
  });
});

describe('what counts as a correction to learn', () => {
  it('is a run of up to three words respelled as a name or a term', () => {
    expect(correctionOf(' Open the sight origin settings.', ' Open the SiteOrigin settings.')).toEqual({
      heard: 'sight origin',
      word: 'SiteOrigin',
      written: ' Open the sight origin settings.'
    });
    expect(correctionOf('Buy an iphone.', 'Buy an iPhone.')).toMatchObject({ heard: 'iphone', word: 'iPhone' });
    expect(correctionOf('Use next js', 'Use Next.js')).toMatchObject({ heard: 'next js', word: 'Next.js' });
    expect(correctionOf('Ask Kristen.', 'Ask Kristin.')).toMatchObject({ heard: 'Kristen', word: 'Kristin' });
    expect(correctionOf('Add it to word press', 'Add it to wordpress')).toMatchObject({ heard: 'word press', word: 'wordpress' });
    expect(correctionOf('Use es6 here', 'Use ES6 here')).toMatchObject({ heard: 'es6', word: 'ES6' });
  });

  it('is never a change of mind, of punctuation, of number, or a rewrite', () => {
    expect(correctionOf('Make it blue.', 'Make it red.')).toBeNull();
    expect(correctionOf('Make it blue.', 'Make it Red.')).toBeNull();
    expect(correctionOf('Its fine.', "It's fine.")).toBeNull();
    expect(correctionOf('Add a Page.', 'Add a Pages.')).toBeNull();
    expect(correctionOf('Make the hero image larger and blue', 'Use a Video Hero Background')).toBeNull();
    expect(correctionOf('Make it blue.', 'Make it blue now.')).toBeNull();
    expect(correctionOf('Make it blue now.', 'Make it blue.')).toBeNull();
    expect(correctionOf('Make it blue.', 'Make it blue.')).toBeNull();
    // A number is a value changed, not a word misheard.
    expect(correctionOf('Use port 8080.', 'Use port 8081.')).toBeNull();
  });
});

describe('where an edit is', () => {
  it('puts a letter typed beside the same letter where the caret says it was typed', () => {
    expect(textChange('aa', 'aaa', 1)).toEqual({ start: 0, end: 0, nextEnd: 1 });
    expect(textChange('aa', 'aaa')).toEqual({ start: 2, end: 2, nextEnd: 3 });
    expect(textChange('abc', 'aXc', 2)).toEqual({ start: 1, end: 2, nextEnd: 2 });
    expect(textChange('same', 'same', 2)).toBeNull();
  });
});
