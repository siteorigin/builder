/**
 * The Posts writer's unsaved text (#395): saved after a pause in typing, at once when the writer is left, never in the
 * middle of a composition, one save at a time with nothing typed meanwhile dropped, and held (not lost) when a save is
 * refused.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { RichText } from '@shared/types';
import {
  PostDraft,
  flushOpenPost,
  openWriterPost,
  runWriterHistory,
  savePostIfOpen,
  saveOpenPost,
  setOpenWriter,
  setWriterHistory,
  type DraftSaveOutcome
} from '../../src/renderer/src/lib/post-draft';
import { registerFlush, resetPendingForTests, settle } from '../../src/renderer/src/lib/pending';

const para = (t: string): RichText => [{ type: 'p', spans: [{ text: t }] }];

/** A writer whose text is `text`, with saves answered by hand and timers run by hand. */
function harness() {
  let text = '';
  // Each save, with the last step it carries as its `body` and `step` (most carry one).
  const saves: Array<{
    steps: Array<{ body: RichText; step: number }>;
    body: RichText;
    step: number;
    answer: (o: DraftSaveOutcome) => void;
  }> = [];
  const timers = new Map<number, () => void>();
  const delays = new Map<number, number>();
  let next = 0;
  const states: Array<{ dirty: boolean; saving: boolean; problem: unknown }> = [];
  const draft = new PostDraft({
    read: () => para(text),
    save: (steps) => new Promise((answer) => saves.push({ steps, body: steps.at(-1)!.body, step: steps.at(-1)!.step, answer })),
    onChange: (s) => states.push(s),
    setTimer: (fn, ms) => (timers.set(++next, fn), delays.set(next, ms), next),
    clearTimer: (t) => void timers.delete(t as number)
  });
  const type = (t: string) => {
    text = t;
    draft.input();
  };
  const tick = () => {
    const due = [...timers.values()];
    timers.clear();
    due.forEach((f) => f());
  };
  const settled = () => new Promise((r) => setTimeout(r, 0));
  return { draft, type, tick, saves, timers, delays, states, settled, setText: (t: string) => (text = t) };
}

describe('the post draft', () => {
  it('saves after a pause in typing, the latest text, once', async () => {
    const h = harness();
    h.type('Hel');
    h.type('Hello');
    expect(h.draft.dirty).toBe(true);
    expect(h.saves).toHaveLength(0);
    // The pause timer restarts with each key; the longest-wait timer is set once.
    expect(h.timers.size).toBe(2);
    h.tick();
    expect(h.saves.map((s) => s.body)).toEqual([para('Hello')]);
    h.saves[0].answer({ kind: 'applied' });
    await h.settled();
    expect(h.draft.dirty).toBe(false);
  });

  it('saves steady typing at the longest wait even when it never pauses (#1451)', async () => {
    const h = harness();
    h.type('a');
    const [pause, max] = [...h.timers.keys()];
    expect(h.delays.get(max)).toBe(3000);
    // Keys keep coming: the pause timer is restarted, the longest-wait one is left alone.
    h.type('ab');
    h.type('abc');
    expect(h.timers.has(max)).toBe(true);
    expect(h.timers.has(pause)).toBe(false);
    expect(h.saves).toHaveLength(0);
    h.timers.get(max)!();
    h.timers.delete(max);
    expect(h.saves.map((s) => s.body)).toEqual([para('abc')]);
    h.saves[0].answer({ kind: 'applied' });
    await h.settled();
    expect(h.draft.dirty).toBe(false);
    expect(h.timers.size).toBe(0);
    // The next stretch of typing gets a fresh longest wait.
    h.type('abcd');
    expect(h.timers.size).toBe(2);
  });

  it('leaves no deadline behind once everything typed is saved, and keeps the pause as the retry while a save is on its way (#1451)', async () => {
    const h = harness();
    h.type('a');
    const flushed = h.draft.flush();
    h.type('ab');
    const max = [...h.timers.keys()].find((k) => h.delays.get(k) === 3000)!;
    const fire = h.timers.get(max)!;
    h.timers.delete(max);
    fire();
    // The longest wait fired during a save: it does not cancel the pause timer, the retry of the newer text.
    expect(h.timers.size).toBe(1);
    h.saves[0].answer({ kind: 'applied' });
    await h.settled();
    h.saves[1].answer({ kind: 'applied' });
    await flushed;
    expect(h.draft.dirty).toBe(false);
    expect(h.timers.size).toBe(0);
  });

  it('keeps what is typed while a save is on its way, and saves it next', async () => {
    const h = harness();
    h.type('One');
    const flushed = h.draft.flush();
    h.type('One two');
    // A second flush joins the save under way rather than sending another beside it.
    const again = h.draft.flush();
    expect(again).toBe(flushed);
    expect(h.saves).toHaveLength(1);
    h.saves[0].answer({ kind: 'applied' });
    await h.settled();
    // The first save's answer covers only what it read.
    expect(h.draft.dirty).toBe(true);
    expect(h.saves.map((s) => s.body)).toEqual([para('One'), para('One two')]);
    h.saves[1].answer({ kind: 'applied' });
    expect(await flushed).toBe(true);
    expect(await again).toBe(true);
    expect(h.draft.dirty).toBe(false);
  });

  it('never saves in the middle of a composition, and saves what it composed once it ends', async () => {
    const h = harness();
    // A pause already counting when the composition starts is stopped.
    h.type('Before ');
    expect(h.timers.size).toBe(2);
    h.draft.compositionStart();
    // Only the pause stops; the longest wait keeps counting.
    expect(h.timers.size).toBe(1);
    h.type('にほ');
    expect(h.timers.size).toBe(1);
    expect(await h.draft.flush()).toBe(false);
    expect(h.saves).toHaveLength(0);
    h.type('日本');
    h.draft.compositionEnd();
    h.tick();
    expect(h.saves.map((s) => s.body)).toEqual([para('日本')]);
    h.saves[0].answer({ kind: 'applied' });
    await h.settled();
    expect(h.draft.dirty).toBe(false);
  });

  it('holds text the AI kept from saving, and saves it when asked again', async () => {
    const h = harness();
    h.type('Draft');
    const first = h.draft.flush();
    h.saves[0].answer({ kind: 'busy' });
    expect(await first).toBe(false);
    expect(h.draft.dirty).toBe(true);
    expect(h.draft.problem).toEqual({ kind: 'busy' });
    const retried = h.draft.retry();
    h.saves[1].answer({ kind: 'applied' });
    expect(await retried).toBe(true);
    expect(h.draft.problem).toBeNull();
  });

  it('waits for the author when the saved text changed elsewhere, and saves theirs when they keep it', async () => {
    const h = harness();
    h.type('Mine');
    const first = h.draft.flush();
    h.saves[0].answer({ kind: 'changed' });
    expect(await first).toBe(false);
    // More typing does not overwrite the other change behind the author's back.
    h.type('Mine still');
    h.tick();
    await h.settled();
    expect(h.saves).toHaveLength(1);
    const kept = h.draft.retry();
    h.saves[1].answer({ kind: 'applied' });
    expect(await kept).toBe(true);
    expect(h.saves[1].body).toEqual(para('Mine still'));
  });

  it('drops nothing on a refusal: the text stays unsaved until a change is accepted', async () => {
    const h = harness();
    h.type('Too long');
    const first = h.draft.flush();
    h.saves[0].answer({ kind: 'failed', message: 'text is too long.' });
    expect(await first).toBe(false);
    expect(h.draft.dirty).toBe(true);
    expect(h.draft.problem).toEqual({ kind: 'failed', message: 'text is too long.' });
    h.type('Short');
    expect(h.draft.problem).toBeNull();
    h.tick();
    // The corrected text is what is sent, not the refused one again.
    expect(h.saves.map((s) => s.body)).toEqual([para('Too long'), para('Short')]);
    h.saves[1].answer({ kind: 'applied' });
    await h.settled();
    expect(h.draft.dirty).toBe(false);
  });

  it('remembers a save that stopped with its journal on disk, through later refusals, until a save lands (#6489)', async () => {
    const h = harness();
    h.type('Kept. Drop171.');
    const first = h.draft.flush();
    h.saves[0].answer({ kind: 'failed', message: 'not saved yet.', journal: 7 });
    expect(await first).toBe(false);
    expect(h.draft.journaled).toEqual({ revision: 7, later: false });
    // Sent again as leaving starts, and refused until that save is finished: still the text that journal holds.
    const again = h.draft.flush();
    h.saves[1].answer({ kind: 'failed', message: 'an earlier save did not finish.' });
    expect(await again).toBe(false);
    expect(h.draft.journaled).toEqual({ revision: 7, later: false });
    // Typed after it: that text is not in the journal.
    h.type('Kept. Drop171. More.');
    expect(h.draft.journaled).toEqual({ revision: 7, later: true });
    h.tick();
    h.saves[2].answer({ kind: 'applied' });
    await h.settled();
    expect(h.draft.dirty).toBe(false);
    expect(h.draft.journaled).toBeNull();
  });

  it('shows the saved text again without saving anything (reset), and stops for good once closed', async () => {
    const h = harness();
    h.type('Unwanted');
    const refused = h.draft.flush();
    h.saves[0].answer({ kind: 'changed' });
    await refused;
    h.draft.reset();
    expect(h.draft.dirty).toBe(false);
    expect(h.draft.problem).toBeNull();
    expect(h.timers.size).toBe(0);
    h.type('Pending');
    expect(h.timers.size).toBe(2);
    h.draft.close();
    expect(h.timers.size).toBe(0);
    h.type('After');
    expect(h.timers.size).toBe(0);
    await h.draft.flush();
    expect(h.saves).toHaveLength(1);
  });

  it('makes a formatting command an undo step of its own, between the typing before and after it', async () => {
    const h = harness();
    h.type('Typed');
    // A save of earlier typing is on its way when the command runs: the steps still come out exact, in order.
    const first = h.draft.flush();
    h.type('Typed more');
    h.draft.checkpoint(false);
    h.setText('Typed more, formatted');
    h.draft.checkpoint(true);
    h.type('Typed more, formatted, and after');
    h.saves[0].answer({ kind: 'applied' });
    await h.settled();
    // Everything that waited goes in the next save, each step still its own.
    expect(h.saves).toHaveLength(2);
    h.saves[1].answer({ kind: 'applied' });
    await first;
    expect(h.saves.map((s) => s.steps.map((t) => [t.step, t.body]))).toEqual([
      [[0, para('Typed')]],
      [
        [0, para('Typed more')],
        [1, para('Typed more, formatted')],
        [2, para('Typed more, formatted, and after')]
      ]
    ]);
    expect(h.draft.dirty).toBe(false);
  });

  it('saves a burst of formatting in one save once the save on its way lands, never one save per step (#2222)', async () => {
    const h = harness();
    h.type('One');
    const first = h.draft.flush();
    // Commands as the writer runs them: the step before is left for the command's own step to take with it.
    const command = (after: string) => {
      h.draft.checkpoint(false, false);
      h.setText(after);
      h.draft.checkpoint(true);
    };
    command('One, bold');
    h.type('One, bold, two');
    command('One, bold, two, italic');
    command('One, bold, two, italic, listed');
    h.type('One, bold, two, italic, listed, three');
    expect(h.saves).toHaveLength(1);
    h.saves[0].answer({ kind: 'applied' });
    await h.settled();
    expect(h.saves).toHaveLength(2);
    expect(h.saves[1].steps.map((t) => [t.step, t.body])).toEqual([
      [1, para('One, bold')],
      [2, para('One, bold, two')],
      [3, para('One, bold, two, italic')],
      [5, para('One, bold, two, italic, listed')],
      [6, para('One, bold, two, italic, listed, three')]
    ]);
    // Typed while that save is on its way: the next save, and only it.
    h.type('One, bold, two, italic, listed, three, four');
    h.saves[1].answer({ kind: 'applied' });
    await h.settled();
    expect(h.saves).toHaveLength(3);
    expect(h.saves[2].steps.map((t) => [t.step, t.body])).toEqual([[6, para('One, bold, two, italic, listed, three, four')]]);
    h.saves[2].answer({ kind: 'applied' });
    expect(await first).toBe(true);
    expect(h.draft.dirty).toBe(false);
  });

  it('saves a command with nothing on its way as one save of the step before it and its own (#2222)', async () => {
    const h = harness();
    h.type('Typed');
    h.draft.checkpoint(false, false);
    expect(h.saves).toHaveLength(0);
    h.setText('Typed, formatted');
    h.draft.checkpoint(true);
    expect(h.saves.map((s) => s.steps.map((t) => [t.step, t.body]))).toEqual([
      [
        [0, para('Typed')],
        [1, para('Typed, formatted')]
      ]
    ]);
    h.saves[0].answer({ kind: 'applied' });
    await h.settled();
    expect(h.draft.dirty).toBe(false);
    expect(h.saves).toHaveLength(1);
  });

  it('saves refused steps one at a time, so the steps before the refused one are saved as they were (#2222)', async () => {
    const h = harness();
    h.type('Fine');
    h.draft.checkpoint(false, false);
    h.setText('Too long');
    h.draft.checkpoint(true, false);
    h.setText('Fine again');
    h.draft.checkpoint(true);
    expect(h.saves[0].steps.map((t) => t.body)).toEqual([para('Fine'), para('Too long'), para('Fine again')]);
    h.saves[0].answer({ kind: 'failed', message: 'text is too long.', refused: true });
    await h.settled();
    // One at a time from here: the first lands, the refused one says why and waits for the author.
    expect(h.saves[1].steps.map((t) => t.body)).toEqual([para('Fine')]);
    h.saves[1].answer({ kind: 'applied' });
    await h.settled();
    expect(h.saves[2].steps.map((t) => t.body)).toEqual([para('Too long')]);
    h.saves[2].answer({ kind: 'failed', message: 'text is too long.', refused: true });
    await h.settled();
    // A refused step with newer text after it gives way to that text, as a refused save of one step always has.
    expect(h.saves[3].steps.map((t) => t.body)).toEqual([para('Fine again')]);
    h.saves[3].answer({ kind: 'applied' });
    await h.settled();
    expect(h.draft.dirty).toBe(false);
    expect(h.draft.problem).toBeNull();
    // Saved together again from here.
    h.type('Fine again, and more');
    h.draft.checkpoint(false, false);
    h.setText('Fine again, and more, formatted');
    h.draft.checkpoint(true);
    expect(h.saves[4].steps.map((t) => t.body)).toEqual([para('Fine again, and more'), para('Fine again, and more, formatted')]);
  });

  it('keeps a refused step that is the newest text, saying why, until the author corrects it (#2222)', async () => {
    const h = harness();
    h.type('Fine');
    h.draft.checkpoint(false, false);
    h.setText('Too long');
    h.draft.checkpoint(true);
    h.saves[0].answer({ kind: 'failed', message: 'text is too long.', refused: true });
    await h.settled();
    expect(h.saves[1].steps.map((t) => t.body)).toEqual([para('Fine')]);
    h.saves[1].answer({ kind: 'applied' });
    await h.settled();
    expect(h.saves[2].steps.map((t) => t.body)).toEqual([para('Too long')]);
    h.saves[2].answer({ kind: 'failed', message: 'text is too long.', refused: true });
    await h.settled();
    expect(h.saves).toHaveLength(3);
    expect(h.draft.problem).toEqual({ kind: 'failed', message: 'text is too long.' });
    // The correction replaces the refused step, and what comes after it is saved together again.
    h.type('Short');
    h.draft.checkpoint(false, false);
    h.setText('Short, bold');
    h.draft.checkpoint(true);
    expect(h.saves[3].steps.map((t) => t.body)).toEqual([para('Short'), para('Short, bold')]);
    h.saves[3].answer({ kind: 'applied' });
    await h.settled();
    expect(h.draft.dirty).toBe(false);
    expect(h.draft.problem).toBeNull();
  });

  it('never sends a step and the text typed after it again in pieces after their save failed without refusing them (#2222)', async () => {
    const h = harness();
    h.type('One');
    h.draft.checkpoint(true, false);
    h.type('One, and two');
    const first = h.draft.flush();
    expect(h.saves[0].steps.map((t) => t.body)).toEqual([para('One'), para('One, and two')]);
    h.saves[0].answer({ kind: 'failed', message: 'The disk is full.' });
    expect(await first).toBe(false);
    expect(h.saves).toHaveLength(1);
    expect(h.draft.problem).toEqual({ kind: 'failed', message: 'The disk is full.' });
  });

  it('stops saying it is saving when a refused step leaves only text being composed, and saves that once composed (#2222)', async () => {
    const h = harness();
    h.type('Refused');
    h.draft.checkpoint(true);
    expect(h.saves).toHaveLength(1);
    h.draft.compositionStart();
    h.type('Refused, then composed');
    h.saves[0].answer({ kind: 'failed', message: 'text is too long.', refused: true });
    await h.settled();
    expect(h.saves).toHaveLength(1);
    expect(h.states.at(-1)).toMatchObject({ dirty: true, saving: false });
    h.draft.compositionEnd();
    h.tick();
    expect(h.saves[1].steps.map((t) => t.body)).toEqual([para('Refused, then composed')]);
  });

  it('never sends steps again in pieces after a save of them failed without refusing them: it may have landed (#2222)', async () => {
    const h = harness();
    h.type('One');
    h.draft.checkpoint(false, false);
    h.setText('Two');
    h.draft.checkpoint(true);
    h.saves[0].answer({ kind: 'failed', message: 'The disk is full.' });
    await h.settled();
    expect(h.saves).toHaveLength(1);
    expect(h.draft.problem).toEqual({ kind: 'failed', message: 'The disk is full.' });
    // Tried again whole when the author asks.
    const again = h.draft.retry();
    expect(h.saves[1].steps.map((t) => t.body)).toEqual([para('One'), para('Two')]);
    h.saves[1].answer({ kind: 'applied' });
    expect(await again).toBe(true);
  });

  it('lets corrected text replace a refused step, and ignores a save that answers after the text was shown again', async () => {
    const h = harness();
    h.type('Too long');
    h.draft.checkpoint(true);
    const first = h.draft.flush();
    h.saves[0].answer({ kind: 'failed', message: 'text is too long.' });
    await first;
    // The correction is what goes, not the refused step again.
    h.type('Short');
    h.tick();
    expect(h.saves.map((s) => s.body)).toEqual([para('Too long'), para('Short')]);
    // Shown again from the project while that save is on its way: its answer is not about the text now.
    h.draft.reset();
    h.type('Fresh');
    h.saves[1].answer({ kind: 'failed', message: 'late' });
    await h.settled();
    expect(h.draft.problem).toBeNull();
    expect(h.saves.map((s) => s.body).at(-1)).toEqual(para('Fresh'));
  });

  it('says the post has gone whatever it said before, and saves again once the post is back', async () => {
    const h = harness();
    h.type('Mine');
    const first = h.draft.flush();
    h.saves[0].answer({ kind: 'changed' });
    await first;
    h.draft.markGone();
    expect(h.draft.problem).toEqual({ kind: 'gone' });
    // Nothing is sent for a post that is not there, however the author asks.
    expect(await h.draft.retry()).toBe(false);
    expect(h.saves).toHaveLength(1);
    const back = h.draft.back();
    h.saves[1].answer({ kind: 'applied' });
    expect(await back).toBe(true);
  });

  it('keeps saying a post has gone while it is gone, whatever a save on its way answers', async () => {
    const h = harness();
    h.type('Typed before it went');
    const first = h.draft.flush();
    h.draft.markGone();
    h.saves[0].answer({ kind: 'changed' });
    await first;
    expect(h.draft.problem).toEqual({ kind: 'gone' });
  });

  it('sends the newer text when a step is refused after more was typed', async () => {
    const h = harness();
    h.type('Too long');
    h.draft.checkpoint(true);
    const first = h.draft.flush();
    h.type('Shortened');
    h.saves[0].answer({ kind: 'failed', message: 'text is too long.' });
    await h.settled();
    expect(h.saves.map((s) => s.body)).toEqual([para('Too long'), para('Shortened')]);
    h.saves[1].answer({ kind: 'applied' });
    expect(await first).toBe(true);
    expect(h.draft.problem).toBeNull();
  });

  describe('a save that did not finish and was finished later, in Project health (#6352)', () => {
    /** What the project holds now, as the writer compares the text a save left unfinished sent with it. */
    const holds = (t: string) => (sent: RichText) => JSON.stringify(sent) === JSON.stringify(para(t));
    /** The answer to a save left for Project health to finish, with the text it sent. */
    const unfinished = (t: string): DraftSaveOutcome => ({ kind: 'failed', message: 'The disk is full.', sent: para(t) });
    /** The answer to a save refused behind it: nothing more is saved until it is finished. */
    const blocked: DraftSaveOutcome = { kind: 'failed', message: 'An earlier save did not finish.' };

    it('takes the finished save as saved, with nothing to try again and no conflict', async () => {
      const h = harness();
      h.type('First sentence');
      const first = h.draft.flush();
      h.saves[0].answer(unfinished('First sentence'));
      expect(await first).toBe(false);
      expect(h.draft.problem).toEqual({ kind: 'failed', message: 'The disk is full.' });
      // Try again is refused behind it.
      const tried = h.draft.retry();
      h.saves[1].answer(blocked);
      expect(await tried).toBe(false);
      expect(h.draft.recovered(holds('First sentence'))).toBe(true);
      expect(h.draft.dirty).toBe(false);
      expect(h.draft.problem).toBeNull();
      expect(await h.draft.flush()).toBe(true);
      expect(h.saves).toHaveLength(2);
    });

    it('matches the text as the save sent it, and saves what was typed after it, which the project never had', async () => {
      const h = harness();
      h.type('First');
      void h.draft.flush();
      // As the project stores it (the writer normalizes before sending).
      h.saves[0].answer(unfinished('First.'));
      await h.settled();
      // More typing is refused while the save is unfinished, and is never taken as landed.
      h.type('First and more');
      h.tick();
      h.saves[1].answer(blocked);
      await h.settled();
      expect(h.draft.recovered(holds('First'))).toBe(false);
      expect(h.draft.recovered(holds('First and more'))).toBe(false);
      expect(h.draft.recovered(holds('First.'))).toBe(true);
      expect(h.draft.dirty).toBe(true);
      expect(h.draft.problem).toBeNull();
      // Taken once: it is not taken again.
      expect(h.draft.recovered(holds('First.'))).toBe(false);
      const saved = h.draft.flush();
      expect(h.saves[2].body).toEqual(para('First and more'));
      h.saves[2].answer({ kind: 'applied' });
      expect(await saved).toBe(true);
    });

    it('keeps the steps ended after the finished save, saving them as steps of their own', async () => {
      const h = harness();
      h.type('One');
      void h.draft.flush();
      h.saves[0].answer(unfinished('One'));
      await h.settled();
      // Bold, then bold taken off again: back to the text the unfinished save sent, refused behind it.
      h.setText('{One}');
      h.draft.checkpoint(true, false);
      h.setText('One');
      h.draft.checkpoint(true, false);
      void h.draft.flush();
      h.saves[1].answer(blocked);
      await h.settled();
      expect(h.draft.recovered(holds('One'))).toBe(true);
      expect(h.draft.dirty).toBe(true);
      void h.draft.flush();
      expect(h.saves[2].steps.map((t) => t.body)).toEqual([para('{One}'), para('One')]);
    });

    it('leaves a change made somewhere else as a change, and forgets unfinished saves once one lands or the text is shown again', async () => {
      const h = harness();
      h.type('Mine');
      void h.draft.flush();
      h.saves[0].answer(unfinished('Mine'));
      await h.settled();
      expect(h.draft.recovered(holds('Theirs'))).toBe(false);
      expect(h.draft.problem).toEqual({ kind: 'failed', message: 'The disk is full.' });
      h.draft.reset();
      expect(h.draft.recovered(holds('Mine'))).toBe(false);
      h.type('Again');
      h.tick();
      h.saves[1].answer(unfinished('Again'));
      await h.settled();
      const retried = h.draft.retry();
      h.saves[2].answer({ kind: 'applied' });
      expect(await retried).toBe(true);
      expect(h.draft.recovered(holds('Again'))).toBe(false);
      // A refused text never reached the project, and is never taken as landed.
      h.type('Too long');
      h.tick();
      h.saves[3].answer({ kind: 'failed', message: 'too long', refused: true, sent: para('Too long') });
      await h.settled();
      expect(h.draft.recovered(holds('Too long'))).toBe(false);
    });

    it('takes back a conflict raised against the text from before the finished save', async () => {
      const h = harness();
      h.type('Mine');
      void h.draft.flush();
      h.saves[0].answer(unfinished('Mine'));
      await h.settled();
      // Try again is checked against the text before the save that has just been finished: a conflict, it seems.
      const tried = h.draft.retry();
      h.saves[1].answer({ kind: 'changed' });
      expect(await tried).toBe(false);
      expect(h.draft.problem).toEqual({ kind: 'changed' });
      expect(h.draft.recovered(holds('Mine'))).toBe(true);
      expect(h.draft.problem).toBeNull();
      expect(h.draft.dirty).toBe(false);
    });

    it('checks a save again that answers a conflict after the finished save was recognised, rather than stopping', async () => {
      const h = harness();
      h.type('Mine');
      void h.draft.flush();
      h.saves[0].answer(unfinished('Mine'));
      await h.settled();
      h.type('Mine and more');
      const saving = h.draft.flush();
      // The project's text changes to the finished save while this one is being checked against the text before it.
      expect(h.draft.recovered(holds('Mine'))).toBe(true);
      h.saves[1].answer({ kind: 'changed' });
      await h.settled();
      expect(h.draft.problem).toBeNull();
      expect(h.saves[2].body).toEqual(para('Mine and more'));
      h.saves[2].answer({ kind: 'applied' });
      expect(await saving).toBe(true);
    });

    it('saves again when the save on its way had already stopped on the conflict the recovery clears', async () => {
      const h = harness();
      h.type('Mine');
      void h.draft.flush();
      h.saves[0].answer(unfinished('Mine'));
      await h.settled();
      h.type('Mine and more');
      const saving = h.draft.flush();
      h.saves[1].answer({ kind: 'changed' });
      // The answer is in and the save has stopped on it, but has not let go yet: the recovery comes in that moment, and
      // the writer's own flush joins the save that has stopped.
      for (let i = 0; i < 50 && h.draft.problem?.kind !== 'changed'; i++) await Promise.resolve();
      expect(h.draft.problem).toEqual({ kind: 'changed' });
      expect(h.draft.recovered(holds('Mine'))).toBe(true);
      const joined = h.draft.flush();
      expect(joined).toBe(saving);
      await h.settled();
      expect(h.saves).toHaveLength(3);
      expect(h.saves[2].body).toEqual(para('Mine and more'));
      h.saves[2].answer({ kind: 'applied' });
      expect(await saving).toBe(true);
      expect(h.draft.dirty).toBe(false);
    });
  });

  it('starts a new undo step when asked (the writer was left, an Undo ran), saving what it holds as the step before', async () => {
    const h = harness();
    h.type('Before leaving');
    h.draft.newStep();
    h.saves[0].answer({ kind: 'applied' });
    await h.settled();
    h.type('Back again');
    h.tick();
    expect(h.saves.map((s) => s.step)).toEqual([0, 1]);
  });
});

describe('saving the open post from elsewhere', () => {
  afterEach(() => resetPendingForTests());

  it('gives Edit → Undo to the writer while one is registered, and to no one once it unregisters', () => {
    const asked: string[] = [];
    const off = setWriterHistory((a) => asked.push(a));
    expect(runWriterHistory('undo')).toBe(true);
    expect(runWriterHistory('redo')).toBe(true);
    off();
    expect(runWriterHistory('undo')).toBe(false);
    expect(asked).toEqual(['undo', 'redo']);
  });

  it('lets the Posts list save the open post before opening another', async () => {
    const h = harness();
    const off = setOpenWriter(() => h.draft.flush());
    h.type('Before switching');
    const done = flushOpenPost();
    expect(h.saves).toHaveLength(1);
    h.saves[0].answer({ kind: 'applied' });
    expect(await done).toBe(true);
    off();
    // Unregistered: a later writer's refusal is its own, never this one's.
    const refusing = setOpenWriter(() => Promise.resolve(false));
    expect(await flushOpenPost()).toBe(false);
    refusing();
    expect(await flushOpenPost()).toBe(true);
    // Showing the post elsewhere (the toolbar's Preview) saves its fields too, when the writer says how.
    const fields = setOpenWriter(
      () => Promise.resolve(true),
      () => Promise.resolve(false)
    );
    expect(await flushOpenPost()).toBe(true);
    expect(await saveOpenPost()).toBe(false);
    fields();
  });

  it('saves the open post for a request about that post only, never another (#701)', async () => {
    const spring = { collectionId: 'posts', entryId: 'en_spring' };
    const winter = { collectionId: 'posts', entryId: 'en_winter' };
    const saved: string[] = [];
    // No writer open: nothing of the post is unsaved.
    expect(openWriterPost()).toBeNull();
    expect(await savePostIfOpen(spring)).toBe(true);
    const off = setOpenWriter(
      async () => (saved.push('text'), true),
      async () => (saved.push('all'), false),
      winter
    );
    expect(openWriterPost()).toEqual(winter);
    // Another post is held, or one of the same ID in another collection: left alone.
    expect(await savePostIfOpen(spring)).toBe(true);
    expect(await savePostIfOpen({ collectionId: 'news', entryId: 'en_winter' })).toBe(true);
    expect(saved).toEqual([]);
    // That post: everything it holds, its fields too, and what could not be saved says so.
    expect(await savePostIfOpen(winter)).toBe(false);
    expect(saved).toEqual(['all']);
    // A later writer replaces it; the earlier one's unregister leaves the later one in place.
    const later = setOpenWriter(async () => (saved.push('later'), true), undefined, spring);
    off();
    expect(openWriterPost()).toEqual(spring);
    expect(await savePostIfOpen(spring)).toBe(true);
    expect(saved).toEqual(['all', 'later']);
    later();
    expect(openWriterPost()).toBeNull();
  });

  it('has Save and leaving the project save text the writer holds, focused or not', async () => {
    const h = harness();
    const off = registerFlush(() => h.draft.flush());
    h.type('Unsaved words');
    let done = false;
    const saved = settle({ blur: () => undefined, wait: () => new Promise((r) => setTimeout(r, 0)) }).then((o) => ((done = true), o));
    await h.settled();
    expect(h.saves.map((s) => s.body)).toEqual([para('Unsaved words')]);
    // The settle waits for the save it started.
    await h.settled();
    expect(done).toBe(false);
    h.saves[0].answer({ kind: 'applied' });
    const out = await saved;
    out.finish();
    expect(out.problems).toEqual([]);
    off();
  });
});
