/**
 * The canvas's way back from a build error (#4509, src/renderer/src/lib/build-error-recovery.ts): it asks the preview
 * whether the page can be served after a second, then twice as long each time up to half a minute, loads the page
 * again once it can, pauses after two minutes of failure until a change is saved or the window comes back, and never
 * loads the page more than three times in a minute.
 */
import { describe, expect, it } from 'vitest';
import {
  createBuildErrorRecovery,
  RECOVERY_FIRST_MS,
  RECOVERY_MAX_MS,
  RECOVERY_PAUSE_AFTER_MS,
  RECOVERY_PROBE_TIMEOUT_MS,
  RECOVERY_RELOAD_WINDOW_MS,
  type RecoveryClock
} from '../../src/renderer/src/lib/build-error-recovery';

/** A clock whose time moves only when the test says, running each timer due on the way. */
function fakeClock() {
  let now = 0;
  let id = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const clock: RecoveryClock = {
    now: () => now,
    setTimeout: (fn, ms) => {
      timers.set(++id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (t) => void timers.delete(t as number)
  };
  /** Moves time on by `ms`, running timers in order, and letting each probe's answer arrive before the next. */
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].fn();
      for (let i = 0; i < 20; i++) await Promise.resolve();
    }
    now = end;
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  return { clock, advance, pending: () => timers.size, now: () => now };
}

function setup(served: (n: number) => boolean | Promise<boolean> = () => false) {
  const c = fakeClock();
  const asks: number[] = [];
  const reloads: number[] = [];
  const r = createBuildErrorRecovery(
    {
      probe: async () => {
        asks.push(c.now());
        return served(asks.length);
      },
      reload: () => reloads.push(c.now())
    },
    c.clock
  );
  return { ...c, r, asks, reloads };
}

describe('recovering the canvas from a build error (#4509)', () => {
  it('asks after a second, then twice as long each time, never waiting more than half a minute', async () => {
    const t = setup();
    t.r.start();
    await t.advance(RECOVERY_PAUSE_AFTER_MS - 1);
    const gaps = t.asks.map((at, i) => at - (i ? t.asks[i - 1] : 0));
    expect(gaps).toEqual([1000, 1000, 2000, 4000, 8000, 16000, 30000, 30000]);
    expect(t.reloads).toEqual([]);
  });

  it('pauses after two minutes of failure, and asks again from the start once a change is saved or the window is back', async () => {
    const t = setup();
    t.r.start();
    // Asked at 92 s, then due at 122 s: still asking just before, paused at it.
    await t.advance(121_999);
    expect(t.r.state).toBe('polling');
    await t.advance(1);
    expect(t.r.state).toBe('paused');
    expect(t.asks.at(-1)).toBe(92_000);
    expect(t.pending()).toBe(0);
    const before = t.asks.length;
    await t.advance(10 * 60_000);
    expect(t.asks.length).toBe(before);
    t.r.nudge();
    expect(t.r.state).toBe('polling');
    await t.advance(RECOVERY_FIRST_MS);
    expect(t.asks.length).toBe(before + 1);
    // The backoff starts again too.
    await t.advance(RECOVERY_FIRST_MS);
    expect(t.asks.length).toBe(before + 2);
  });

  it('loads the page again once it can be served, and stops when the page says it works', async () => {
    const t = setup((n) => n >= 3);
    t.r.start();
    await t.advance(1000 + 1000 + 2000);
    expect(t.reloads).toEqual([4000]);
    t.r.stop();
    expect(t.r.state).toBe('idle');
    expect(t.pending()).toBe(0);
    await t.advance(5 * 60_000);
    expect(t.reloads.length).toBe(1);
    expect(t.pending()).toBe(0);
  });

  it('waits a while after a load before asking again, so a page still on its way is not loaded twice', async () => {
    const t = setup(() => true);
    t.r.start();
    await t.advance(RECOVERY_FIRST_MS);
    expect(t.reloads).toEqual([1000]);
    await t.advance(9_999);
    expect(t.reloads.length).toBe(1);
    await t.advance(1);
    expect(t.reloads).toEqual([1000, 11_000]);
  });

  it('loads the page at most three times a minute, however often it breaks again, across errors', async () => {
    const t = setup(() => true);
    t.r.start();
    await t.advance(30_000);
    // Another error, another start: the loads already made still count.
    t.r.stop();
    t.r.start();
    await t.advance(30_000);
    expect(t.reloads.length).toBe(3);
    // Once the first is a minute old, one more is allowed, and never more than three in any minute.
    await t.advance(60_000);
    expect(t.reloads.length).toBeGreaterThan(3);
    for (let i = 3; i < t.reloads.length; i++) expect(t.reloads[i] - t.reloads[i - 3]).toBeGreaterThanOrEqual(RECOVERY_RELOAD_WINDOW_MS);
  });

  it('takes an error back soon after a load for the last one as the same error, which still pauses two minutes from its start', async () => {
    const c = fakeClock();
    const reloads: number[] = [];
    // The page is always served, and each load comes back broken: it says it is ready (the error clears), and three
    // seconds later the overlay is back.
    const r = createBuildErrorRecovery(
      {
        probe: async () => true,
        reload: () => {
          reloads.push(c.now());
          r.stop();
          c.clock.setTimeout(() => r.start(), 3000);
        }
      },
      c.clock
    );
    r.start();
    await c.advance(RECOVERY_PAUSE_AFTER_MS + RECOVERY_RELOAD_WINDOW_MS + RECOVERY_MAX_MS);
    expect(r.state).toBe('paused');
    expect(reloads.at(-1)).toBeLessThan(RECOVERY_PAUSE_AFTER_MS);
    for (let i = 3; i < reloads.length; i++) expect(reloads[i] - reloads[i - 3]).toBeGreaterThanOrEqual(RECOVERY_RELOAD_WINDOW_MS);
    // A change saved starts it again from the start.
    r.nudge();
    expect(r.state).toBe('polling');
  });

  it('starts afresh for an error long after the last load', async () => {
    const t = setup((n) => n === 1);
    t.r.start();
    await t.advance(RECOVERY_FIRST_MS);
    expect(t.reloads).toEqual([1000]);
    t.r.stop();
    await t.advance(RECOVERY_RELOAD_WINDOW_MS);
    const at = t.now();
    t.r.start();
    await t.advance(RECOVERY_FIRST_MS);
    expect(t.asks.at(-1)).toBe(at + RECOVERY_FIRST_MS);
    // Its two minutes count from its own start.
    await t.advance(RECOVERY_PAUSE_AFTER_MS - RECOVERY_FIRST_MS - RECOVERY_MAX_MS);
    expect(t.r.state).toBe('polling');
  });

  it('starting again while asking changes nothing, and an answer to a question asked before a stop or a nudge is not acted on', async () => {
    const answers: Array<(v: boolean) => void> = [];
    const t = setup(() => new Promise<boolean>((resolve) => answers.push(resolve)));
    t.r.start();
    await t.advance(RECOVERY_FIRST_MS);
    expect(t.asks).toEqual([1000]);
    // A second start while asking neither asks again nor restarts the backoff.
    t.r.start();
    await t.advance(0);
    expect(t.asks).toEqual([1000]);
    // A nudge while the question is out: its answer belongs to the asking before.
    t.r.nudge();
    answers[0](true);
    await t.advance(0);
    expect(t.reloads).toEqual([]);
    await t.advance(RECOVERY_FIRST_MS);
    expect(t.asks).toEqual([1000, 2000]);
    t.r.stop();
    answers[1](true);
    await t.advance(0);
    expect(t.reloads).toEqual([]);
    expect(t.pending()).toBe(0);
  });

  it('a change saved or the window coming back never lets more than three loads into a minute', async () => {
    const t = setup(() => true);
    t.r.start();
    await t.advance(25_000);
    expect(t.reloads.length).toBe(3);
    for (let i = 0; i < 10; i++) {
      t.r.nudge();
      await t.advance(2000);
    }
    expect(t.reloads.length).toBe(3);
  });

  it('takes a preview that does not answer within fifteen seconds as unable to serve the page, and asks again', async () => {
    const t = setup((n) => (n === 1 ? new Promise<boolean>(() => undefined) : false));
    t.r.start();
    await t.advance(RECOVERY_FIRST_MS);
    expect(t.asks).toEqual([1000]);
    await t.advance(RECOVERY_PROBE_TIMEOUT_MS - 1);
    expect(t.asks).toEqual([1000]);
    await t.advance(1 + RECOVERY_FIRST_MS);
    expect(t.asks).toEqual([1000, 17_000]);
    expect(t.r.state).toBe('polling');
  });

  it('loads nothing for an answer that comes past the two minutes, though it was asked before them, and pauses', async () => {
    // Every question until the sixth goes unanswered (fifteen seconds each); the sixth, asked at 107 s, is answered
    // that the page can be served fourteen seconds later, at 121 s.
    const t: ReturnType<typeof setup> = setup((n) =>
      n < 6 ? new Promise<boolean>(() => undefined) : new Promise<boolean>((res) => t.clock.setTimeout(() => res(true), 14_000))
    );
    t.r.start();
    await t.advance(RECOVERY_PAUSE_AFTER_MS + 10_000);
    expect(t.asks).toEqual([1000, 17_000, 34_000, 53_000, 76_000, 107_000]);
    expect(t.reloads).toEqual([]);
    expect(t.r.state).toBe('paused');
  });

  it('does nothing on a nudge with no error standing', async () => {
    const t = setup(() => true);
    t.r.nudge();
    await t.advance(60_000);
    expect(t.asks).toEqual([]);
    expect(t.r.state).toBe('idle');
  });
});
