import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CALIBRATION_BASELINE_MS,
  MAX_SCALE,
  MIN_SCALE,
  calibratedMs,
  expectWithinMs,
  expectWithinMsAsync,
  calibrationScale,
  measureCalibrationMs,
  resetCalibration,
  scaleFor
} from './helpers/calibrated-ms';

/** Makes every calibration run read as `ms` long: each run reads the clock twice. */
function clockRunsTaking(ms: number) {
  let t = 0;
  let reads = 0;
  return vi.spyOn(performance, 'now').mockImplementation(() => {
    reads++;
    if (reads % 2 === 0) t += ms;
    return t;
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  resetCalibration();
});

describe('calibratedMs', () => {
  it('clamps the scale to 1× through 4×', () => {
    expect(scaleFor(0)).toBe(MIN_SCALE);
    expect(scaleFor(CALIBRATION_BASELINE_MS / 10)).toBe(1);
    expect(scaleFor(CALIBRATION_BASELINE_MS * 2)).toBe(2);
    expect(scaleFor(CALIBRATION_BASELINE_MS * 1000)).toBe(MAX_SCALE);
    clockRunsTaking(0.001);
    expect(calibratedMs(50)).toBe(50);
    resetCalibration();
    vi.restoreAllMocks();
    clockRunsTaking(10_000);
    expect(calibratedMs(50)).toBe(200);
  });

  it('measures once per process and reuses the result', () => {
    const spy = clockRunsTaking(CALIBRATION_BASELINE_MS * 2);
    expect(calibratedMs(100)).toBe(200);
    const reads = spy.mock.calls.length;
    expect(reads).toBeGreaterThan(0);
    expect(calibratedMs(10)).toBe(20);
    expect(calibrationScale()).toBe(2);
    expect(spy.mock.calls.length).toBe(reads);
  });

  it('measures a real, finite time on this machine', () => {
    const ms = measureCalibrationMs();
    expect(ms).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(ms)).toBe(true);
    const scale = calibrationScale();
    expect(scale).toBeGreaterThanOrEqual(1);
    expect(scale).toBeLessThanOrEqual(4);
  });

  it('fails a test whose elapsed time passes the calibrated bound', () => {
    clockRunsTaking(CALIBRATION_BASELINE_MS * 2);
    const bound = calibratedMs(50);
    expect(bound).toBe(100);
    expect(() => expect(bound + 1).toBeLessThan(bound)).toThrow();
    expect(() => expect(bound - 1).toBeLessThan(bound)).not.toThrow();
  });

  describe('expectWithinMs', () => {
    /** Each call to the block advances the fake clock by the next duration. */
    function blockTaking(durations: number[]) {
      let t = 0;
      let pending = 0;
      vi.spyOn(performance, 'now').mockImplementation(() => t);
      let calls = 0;
      const run = () => {
        calls++;
        t += durations[Math.min(pending++, durations.length - 1)];
      };
      return { run, calls: () => calls };
    }

    it('passes a block that is one attempt slow because of a stall and fast on the repeat', () => {
      resetCalibration();
      vi.spyOn(performance, 'now').mockReturnValue(0);
      const slowOnce = blockTaking([70, 5]);
      calibratedMs(1); // memoize on the idle clock before the block's own clock
      const block = slowOnce.run;
      expect(() => expectWithinMs(50, block)).not.toThrow();
      expect(slowOnce.calls()).toBe(2);
    });

    it('fails a block that is slow on every attempt', () => {
      const always = blockTaking([70]);
      expect(() => expectWithinMs(50, always.run)).toThrow(/over the/);
      expect(always.calls()).toBe(2);
    });

    it('runs a fast block once', () => {
      const fast = blockTaking([5]);
      expectWithinMs(50, fast.run);
      expect(fast.calls()).toBe(1);
    });

    it('applies the same rule to an awaiting block', async () => {
      const slowOnce = blockTaking([70, 5]);
      await expect(expectWithinMsAsync(50, async () => slowOnce.run())).resolves.toBeUndefined();
      const always = blockTaking([70]);
      await expect(expectWithinMsAsync(50, async () => always.run())).rejects.toThrow(/over the/);
    });
  });
});
