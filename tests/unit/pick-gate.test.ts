/**
 * A colour picker's drag sends one save at a time: steps picked while one is being saved wait, and only the newest of
 * them is saved once it has been answered (#970). Without the gate every step was saved in turn, and the page showed
 * them one after another long after the drag.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appliesLanded, resetPendingForTests, savesInFlight } from '../../src/renderer/src/lib/pending';
import { LANE_PACE, laneCount, pickGate, picksSoFar, sendHeldPicks, sendInLane } from '../../src/renderer/src/lib/pick-gate';

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

/** A project that saves only when the test lets it: what was sent, and the most saves running at once. */
function project() {
  const sent: string[] = [];
  const waiting: Array<{ text: string; answer: (r: unknown) => void; fail: (e: unknown) => void }> = [];
  let running = 0;
  let most = 0;
  /** `asEdit`: sent the way store.ts sends an edit, which sends every held pick ahead of itself first. */
  const save =
    (text: string, asEdit = false) =>
    () => {
      if (asEdit) sendHeldPicks();
      sent.push(text);
      most = Math.max(most, ++running);
      return new Promise((answer, fail) =>
        waiting.push({
          text,
          answer: (r) => (running--, answer(r)),
          fail: (e) => (running--, fail(e))
        })
      );
    };
  return {
    sent,
    save,
    most: () => most,
    /** Answer the oldest save still waiting. */
    land: async (r: unknown = { ok: true }) => {
      waiting.shift()!.answer(r);
      await tick();
    },
    fail: async () => {
      waiting.shift()!.fail(new Error('the disk is full'));
      await tick();
    },
    waiting: () => waiting.map((w) => w.text)
  };
}

afterEach(() => resetPendingForTests());

describe('a colour picker’s drag', () => {
  it('saves the first step at once, then only the newest step taken while a save was on its way', async () => {
    const p = project();
    const gate = pickGate();
    const dropped: string[] = [];
    for (const c of ['#100000', '#200000', '#300000', '#400000']) gate.pick(p.save(c), () => dropped.push(c));
    expect(p.sent).toEqual(['#100000']);
    // The steps that were overtaken before they were sent are let go, the newest is not.
    expect(dropped).toEqual(['#200000', '#300000']);
    await p.land();
    expect(p.sent).toEqual(['#100000', '#400000']);
    gate.pick(p.save('#500000'));
    await p.land();
    await p.land();
    expect(p.sent).toEqual(['#100000', '#400000', '#500000']);
    expect(p.most()).toBe(1);
    // Nothing left: the next step is sent at once.
    gate.pick(p.save('#600000'));
    expect(p.waiting()).toEqual(['#600000']);
  });

  it('saves the last step after the picker has gone, with nothing else to set it off', async () => {
    const p = project();
    const gate = pickGate();
    gate.pick(p.save('#100000'));
    gate.pick(p.save('#200000'));
    // The picker closes mid-drag, or focus moves: no more steps come. The held step still goes when the save before it is answered.
    await p.land();
    expect(p.sent).toEqual(['#100000', '#200000']);
  });

  it('saves the held step after a save that was refused or failed', async () => {
    const p = project();
    const gate = pickGate();
    gate.pick(p.save('#100000'));
    gate.pick(p.save('#200000'));
    await p.land(null);
    expect(p.sent).toEqual(['#100000', '#200000']);
    gate.pick(p.save('#300000'));
    await p.fail();
    expect(p.sent).toEqual(['#100000', '#200000', '#300000']);
    // A send that throws before it saves anything holds up nothing either.
    await p.land();
    gate.pick(() => {
      throw new Error('no project');
    });
    gate.pick(p.save('#400000'));
    await tick();
    expect(p.sent.at(-1)).toBe('#400000');
  });

  it('sends every held step at once when anything else is about to reach the project, so nothing overtakes a pick', async () => {
    const p = project();
    const a = pickGate();
    const b = pickGate();
    a.pick(p.save('#a00001'));
    a.pick(p.save('#a00002'));
    b.pick(p.save('#b00001'));
    b.pick(p.save('#b00002'));
    expect(p.sent).toEqual(['#a00001', '#b00001']);
    // An Undo, or an edit made elsewhere, is about to be sent: the held steps go ahead of it.
    sendHeldPicks();
    expect(p.sent).toEqual(['#a00001', '#b00001', '#a00002', '#b00002']);
    sendHeldPicks();
    // Sent once: answering the saves before them sends nothing more.
    for (let i = 0; i < 4; i++) await p.land();
    expect(p.sent).toHaveLength(4);
  });

  it('sends held steps in the order they were picked, though each one’s save asks for the held steps again', async () => {
    const p = project();
    const a = pickGate();
    const b = pickGate();
    a.pick(p.save('#a00001', true));
    b.pick(p.save('#b00001', true));
    a.pick(p.save('#a00002', true));
    b.pick(p.save('#b00002', true));
    // Sending A's step sends an edit, which asks for the held steps again: B's must not go ahead of A's.
    sendHeldPicks();
    expect(p.sent).toEqual(['#a00001', '#b00001', '#a00002', '#b00002']);
    for (let i = 0; i < 4; i++) await p.land();
    // A step that replaces a held one takes the newest place: B's, held since, goes first.
    a.pick(p.save('#a00003', true));
    b.pick(p.save('#b00003', true));
    a.pick(p.save('#a00004', true));
    b.pick(p.save('#b00004', true));
    a.pick(p.save('#a00005', true));
    sendHeldPicks();
    expect(p.sent.slice(6)).toEqual(['#b00004', '#a00005']);
  });

  it('sends the steps held on other swatches before them when a swatch’s save is answered first', async () => {
    const p = project();
    const [a, b, c] = [pickGate(), pickGate(), pickGate()];
    a.pick(p.save('#a00001', true));
    b.pick(p.save('#b00001', true));
    c.pick(p.save('#c00001', true));
    b.pick(p.save('#b00002', true));
    a.pick(p.save('#a00002', true));
    c.pick(p.save('#c00002', true));
    // A's save is answered first: B's step, picked before A's, goes ahead of it; C's, picked after, waits for C's save.
    await p.land();
    expect(p.sent).toEqual(['#a00001', '#b00001', '#c00001', '#b00002', '#a00002']);
  });

  it('keeps a settle waiting until the last step has been answered', async () => {
    const p = project();
    const gate = pickGate();
    gate.pick(p.save('#100000'));
    gate.pick(p.save('#200000'));
    let landed = false;
    void appliesLanded().then(() => (landed = true));
    expect(savesInFlight()).toBe(1);
    await p.land();
    await tick();
    // The first save has been answered but the second is on its way: the settle is still waiting for it.
    expect(landed).toBe(false);
    await p.land();
    await tick();
    expect(landed).toBe(true);
    expect(savesInFlight()).toBe(0);
  });
});

describe('a control lane: a style or site style stepped with the keys (#4596)', () => {
  afterEach(() => vi.useRealTimers());
  const quiet = LANE_PACE.quiet!;
  const most = LANE_PACE.most!;
  /** Let `ms` pass, with the saves answered as they are sent when `answer` says so. */
  const pass = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
  };
  /** Answer the oldest save waiting, letting the clock (fake or not) run the answer through. */
  const answer = async (p: ReturnType<typeof project>, r?: unknown) => {
    const landed = p.land(r);
    if (vi.isFakeTimers()) await pass(0);
    await landed;
  };

  it('saves a burst of steps as its first step and the value it ends on, one save on its way at a time', async () => {
    vi.useFakeTimers();
    const p = project();
    const answers: unknown[] = [];
    // Twenty arrow presses, 30ms apart: each step's save answered quickly, well before the next press.
    for (let i = 1; i <= 20; i++) {
      void sendInLane('style:top', p.save(`${i}px`)).then((r) => answers.push(r));
      await pass(5);
      while (p.waiting().length) await answer(p, { ok: true, revision: p.sent.length });
      await pass(25);
    }
    expect(p.sent).toEqual(['1px']);
    // The keys pause: the value they ended on is saved, and nothing more.
    await pass(quiet);
    expect(p.sent).toEqual(['1px', '20px']);
    await answer(p, { ok: true, revision: 2 });
    await pass(quiet);
    expect(p.sent).toEqual(['1px', '20px']);
    expect(p.most()).toBe(1);
    // Every step heard an answer: the first and the last their own saves', each overtaken one that it was never written.
    expect(answers).toHaveLength(20);
    expect(answers[0]).toEqual({ ok: true, revision: 1 });
    expect(answers.at(-1)).toEqual({ ok: true, revision: 2 });
    expect(answers.slice(1, -1)).toEqual(Array(18).fill(null));
    expect(laneCount()).toBe(0);
  });

  it('keeps a long burst saving as often as its pace allows, never two of its saves at once', async () => {
    vi.useFakeTimers();
    const p = project();
    // A key held for six seconds, a step every 30ms; each save takes 400ms.
    const land = () => setTimeout(() => void p.land(), 400);
    let sent = 0;
    for (let t = 0; t < 6000; t += 30) {
      void sendInLane('style:width', p.save(`${t}px`));
      if (p.sent.length > sent) ((sent = p.sent.length), land());
      await pass(30);
    }
    await pass(quiet + 1000);
    if (p.sent.length > sent) ((sent = p.sent.length), land());
    await pass(1000);
    expect(p.most()).toBe(1);
    // About one every `most` milliseconds, and the last: far fewer than the 200 steps, close enough together for History
    // to keep them one Undo step (four seconds apart at most).
    expect(p.sent.length).toBeGreaterThanOrEqual(3);
    expect(p.sent.length).toBeLessThanOrEqual(Math.ceil(6000 / most) + 2);
    expect(p.sent.at(-1)).toBe('5970px');
    await pass(quiet);
    expect(laneCount()).toBe(0);
  });

  it('keeps each lane to itself: another style or element saves at once', () => {
    const p = project();
    void sendInLane('style:a:top', p.save('a1'));
    void sendInLane('style:a:top', p.save('a2'));
    void sendInLane('style:a:left', p.save('l1'));
    void sendInLane('style:b:top', p.save('b1'));
    expect(p.sent).toEqual(['a1', 'l1', 'b1']);
  });

  it('sends the held step ahead of an edit made elsewhere, an Undo or the AI, in the order it was taken', async () => {
    const p = project();
    void sendInLane('style:ahead', p.save('1px'));
    void sendInLane('style:ahead', p.save('2px'));
    void sendInLane('style:ahead', p.save('3px'));
    const colour = pickGate();
    colour.pick(p.save('#100000'));
    colour.pick(p.save('#200000'));
    expect(p.sent).toEqual(['1px', '#100000']);
    // Anything else about to reach the project sends what each lane holds first, oldest first.
    sendHeldPicks();
    expect(p.sent).toEqual(['1px', '#100000', '3px', '#200000']);
    for (let i = 0; i < 4; i++) await p.land();
    await tick();
    expect(p.sent).toHaveLength(4);
  });

  it('sends a colour step held on its swatch, saved through a lane, in the order it was taken (#4596)', () => {
    const p = project();
    // Picked on a swatch before the lane's own held save: it goes first.
    const swatch = pickGate();
    swatch.pick(() => sendInLane('token:dark', p.save('#000000')));
    swatch.pick(() => sendInLane('token:dark', p.save('#111111')));
    // The same style reset after that, while the swatch's first save is on its way: held in the lane.
    void sendInLane('token:dark', p.save('reset'));
    expect(p.sent).toEqual(['#000000']);
    sendHeldPicks();
    // The colour picked first, then the reset made after it: the reset is what stays.
    expect(p.sent).toEqual(['#000000', '#111111', 'reset']);
  });

  it('sends ahead of an edit only the steps taken before it was made', () => {
    const p = project();
    void sendInLane('style:cutoff:a', p.save('a1'));
    void sendInLane('style:cutoff:a', p.save('a2'));
    // A typed edit is made now, and reaches the project after others ahead of it in turn.
    const madeAt = picksSoFar();
    void sendInLane('style:cutoff:b', p.save('b1'));
    void sendInLane('style:cutoff:b', p.save('b2'));
    sendHeldPicks(madeAt);
    // A's step was taken before the edit and goes ahead of it; B's was taken after, and waits for its own lane.
    expect(p.sent).toEqual(['a1', 'b1', 'a2']);
  });

  it('sends a lane’s held step before a colour step held after it, saved through the same lane', () => {
    const p = project();
    void sendInLane('style:background', p.save('red'));
    void sendInLane('style:background', p.save('green'));
    const swatch = pickGate();
    swatch.pick(p.save('#000000'));
    swatch.pick(() => sendInLane('style:background', p.save('blue')));
    sendHeldPicks();
    expect(p.sent).toEqual(['red', '#000000', 'green', 'blue']);
  });

  it('answers a step overtaken while it waited as never written, at once, and the step that took its place with its own save', async () => {
    vi.useFakeTimers();
    const p = project();
    const first = sendInLane('token:color.primary', p.save('a'));
    const second = sendInLane('token:color.primary', p.save('b'));
    let heard: unknown = 'nothing';
    void second.then((r) => (heard = r));
    const third = sendInLane('token:color.primary', p.save('c'));
    // Let go when the third took its place, before any save has been answered.
    await pass(0);
    expect(heard).toBeNull();
    await answer(p, { ok: true, revision: 2 });
    expect(await first).toEqual({ ok: true, revision: 2 });
    // Sent once the steps pause.
    expect(p.sent).toEqual(['a']);
    await pass(quiet);
    expect(p.sent).toEqual(['a', 'c']);
    await answer(p, { ok: true, revision: 3 });
    expect(await third).toEqual({ ok: true, revision: 3 });
  });

  it('never lets go of a step kept as its own Undo step: a step after it sends it, and waits in its place (#5204)', async () => {
    vi.useFakeTimers();
    const p = project();
    const first = sendInLane('style:a:opacity', p.save('typed'));
    // A drag let go while the typed value is on its way, then a Reset and a further key step before it is answered.
    const dragged = sendInLane('style:a:opacity', p.save('dragged'), LANE_PACE, true);
    expect(p.sent).toEqual(['typed']);
    let resetHeard: unknown = 'nothing';
    void sendInLane('style:a:opacity', p.save('reset')).then((r) => (resetHeard = r));
    // The Reset sends the drag ahead of it, and waits.
    expect(p.sent).toEqual(['typed', 'dragged']);
    const last = sendInLane('style:a:opacity', p.save('stepped'));
    await pass(0);
    // The Reset was let go for the step after it; the drag never is.
    expect(resetHeard).toBeNull();
    await answer(p, { ok: true, revision: 2 });
    await answer(p, { ok: true, revision: 3 });
    expect(await first).toEqual({ ok: true, revision: 2 });
    expect(await dragged).toEqual({ ok: true, revision: 3 });
    await pass(quiet);
    // The step taken last is the value that lands.
    expect(p.sent).toEqual(['typed', 'dragged', 'stepped']);
    await answer(p, { ok: true, revision: 4 });
    expect(await last).toEqual({ ok: true, revision: 4 });
  });

  it('sends every kept step, in order, each the next one’s turn', async () => {
    vi.useFakeTimers();
    const p = project();
    void sendInLane('style:b:opacity', p.save('0.4'));
    for (const v of ['0.5', '0.6', '0.7']) void sendInLane('style:b:opacity', p.save(v), LANE_PACE, true);
    expect(p.sent).toEqual(['0.4', '0.5', '0.6']);
    while (p.waiting().length) await answer(p);
    await pass(quiet);
    expect(p.sent).toEqual(['0.4', '0.5', '0.6', '0.7']);
    await answer(p);
  });

  it('sends a kept step in the order it was taken: after a step held on another lane before it, ahead of one held after it', async () => {
    vi.useFakeTimers();
    const p = project();
    void sendInLane('style:c:top', p.save('typed'));
    void sendInLane('style:c:left', p.save('left 1'));
    void sendInLane('style:c:left', p.save('left 2'));
    void sendInLane('style:c:top', p.save('dragged'), LANE_PACE, true);
    void sendInLane('style:c:width', p.save('width 1'));
    void sendInLane('style:c:width', p.save('width 2'));
    // The Reset sends what was held before the drag, then the drag; the step held after it waits.
    void sendInLane('style:c:top', p.save('reset'));
    expect(p.sent).toEqual(['typed', 'left 1', 'width 1', 'left 2', 'dragged']);
    // An edit made now sends what is held, in the order it was taken.
    void p.save('edit', true)();
    expect(p.sent).toEqual(['typed', 'left 1', 'width 1', 'left 2', 'dragged', 'width 2', 'reset', 'edit']);
    while (p.waiting().length) await answer(p);
  });

  it('keeps a settle waiting for a step held until the keys pause', async () => {
    vi.useFakeTimers();
    const p = project();
    void sendInLane('style:settle', p.save('1px'));
    await answer(p);
    void sendInLane('style:settle', p.save('2px'));
    let landed = false;
    void appliesLanded().then(() => (landed = true));
    await pass(0);
    // Taken right after the first: held until the keys pause, and the settle waits for it.
    expect(p.sent).toEqual(['1px']);
    expect(landed).toBe(false);
    await pass(quiet);
    expect(p.sent).toEqual(['1px', '2px']);
    expect(landed).toBe(false);
    await answer(p);
    await pass(0);
    expect(landed).toBe(true);
  });
});
