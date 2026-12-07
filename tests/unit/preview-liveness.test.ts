/**
 * The canvas's watch on whether its page still answers (#4510, lib/preview-liveness): a page that stops answering is
 * loaded again after two missed answers, at most twice in five minutes, and then reported; a page that answers, even
 * late, is left alone, and an editor held up itself counts nothing against the page.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LIVENESS_DEADLINE,
  LIVENESS_INTERVAL,
  LIVENESS_WINDOW,
  createLivenessSupervisor,
  type LivenessClock
} from '../../src/renderer/src/lib/preview-liveness';

const clock: LivenessClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>)
};

function setup(opts: { answers?: boolean; canAsk?: boolean } = {}) {
  const asked: number[] = [];
  const reload = vi.fn();
  const giveUp = vi.fn();
  let answers = opts.answers ?? true;
  const sup = createLivenessSupervisor(
    {
      ping: (seq) => {
        if (opts.canAsk === false) return false;
        asked.push(seq);
        if (answers) queueMicrotask(() => sup.answered(seq));
        return true;
      },
      reload,
      giveUp
    },
    clock
  );
  return { sup, asked, reload, giveUp, setAnswers: (on: boolean) => (answers = on) };
}

/** One question's whole round: the wait before it, and its deadline. */
const round = LIVENESS_INTERVAL + LIVENESS_DEADLINE;

describe('the canvas’s watch on its page', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('asks every few seconds and leaves a page that answers alone', async () => {
    const { sup, asked, reload, giveUp } = setup();
    sup.start();
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL * 10);
    expect(asked.length).toBeGreaterThanOrEqual(9);
    expect(reload).not.toHaveBeenCalled();
    expect(giveUp).not.toHaveBeenCalled();
  });

  it('loads a page again after two missed answers in a row, not after one', async () => {
    const { sup, reload, setAnswers } = setup({ answers: false });
    sup.start();
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL + LIVENESS_DEADLINE);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(LIVENESS_DEADLINE);
    expect(reload).toHaveBeenCalledTimes(1);
    // Nothing more is asked of the page left behind: the canvas starts again once the new one is ready.
    expect(sup.running).toBe(false);
    setAnswers(true);
  });

  it('starts counting again when an answer comes between two misses', async () => {
    const { sup, asked, reload } = setup({ answers: false });
    sup.start();
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL + LIVENESS_DEADLINE);
    // The first question, answered late: the page is there.
    sup.answered(asked[0]);
    await vi.advanceTimersByTimeAsync(LIVENESS_DEADLINE);
    expect(reload).not.toHaveBeenCalled();
  });

  it('loads again at most twice in five minutes, then gives up, and tries again once the window has passed', async () => {
    const { sup, reload, giveUp } = setup({ answers: false });
    const stall = async () => {
      sup.start();
      await vi.advanceTimersByTimeAsync(round + LIVENESS_DEADLINE);
    };
    await stall();
    await stall();
    expect(reload).toHaveBeenCalledTimes(2);
    expect(giveUp).not.toHaveBeenCalled();
    await stall();
    expect(reload).toHaveBeenCalledTimes(2);
    expect(giveUp).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(LIVENESS_WINDOW);
    await stall();
    expect(reload).toHaveBeenCalledTimes(3);
  });

  it('asks at once when checked, and never twice at the same time', async () => {
    const { sup, asked } = setup({ answers: false });
    sup.start();
    sup.check();
    expect(asked).toHaveLength(1);
    sup.check();
    expect(asked).toHaveLength(1);
  });

  it('counts nothing while stopped, and an answer from before a stop is not this run’s', async () => {
    const { sup, asked, reload } = setup({ answers: false });
    sup.start();
    sup.check();
    sup.stop();
    await vi.advanceTimersByTimeAsync(round * 4);
    expect(reload).not.toHaveBeenCalled();
    // Nothing is asked while stopped either.
    expect(asked).toHaveLength(1);
    sup.start();
    sup.check();
    await vi.advanceTimersByTimeAsync(LIVENESS_DEADLINE);
    // The first run's question, answered now, says nothing of the page shown since.
    sup.answered(asked[0]);
    await vi.advanceTimersByTimeAsync(LIVENESS_DEADLINE);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('counts no miss when the editor itself was held up past the deadline', async () => {
    const { sup, asked, reload } = setup({ answers: false });
    sup.start();
    sup.check();
    // The computer slept: the clock moved on far past the deadline before the timer could run.
    vi.setSystemTime(Date.now() + LIVENESS_DEADLINE * 5);
    await vi.advanceTimersByTimeAsync(LIVENESS_DEADLINE);
    expect(reload).not.toHaveBeenCalled();
    // It asked again at once instead, and that question's miss is the first.
    expect(asked).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(LIVENESS_DEADLINE);
    expect(reload).not.toHaveBeenCalled();
    expect(asked).toHaveLength(3);
  });

  it('starts counting again when the question on its way is answered in time', async () => {
    const { sup, asked, reload } = setup({ answers: false });
    sup.start();
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL + LIVENESS_DEADLINE);
    // One miss: the next question is answered before its deadline.
    sup.answered(asked[1]);
    await vi.advanceTimersByTimeAsync(LIVENESS_INTERVAL + LIVENESS_DEADLINE);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(LIVENESS_DEADLINE);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('no longer counts a load the canvas held off from', async () => {
    const { sup, reload, giveUp } = setup({ answers: false });
    const stall = async () => {
      sup.start();
      await vi.advanceTimersByTimeAsync(round + LIVENESS_DEADLINE);
    };
    await stall();
    await stall();
    // The second was never made (the developer tools were open).
    sup.refund();
    await stall();
    expect(reload).toHaveBeenCalledTimes(3);
    expect(giveUp).not.toHaveBeenCalled();
    await stall();
    expect(giveUp).toHaveBeenCalledTimes(1);
  });

  it('counts nothing when there is no page to ask', async () => {
    const { sup, reload, giveUp } = setup({ canAsk: false });
    sup.start();
    await vi.advanceTimersByTimeAsync(round * 10);
    expect(reload).not.toHaveBeenCalled();
    expect(giveUp).not.toHaveBeenCalled();
  });
});
