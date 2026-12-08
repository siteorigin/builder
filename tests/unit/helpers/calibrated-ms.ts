/**
 * A wall-clock budget for a unit test that guards against an algorithmic regression (a backtracking pattern, a
 * quadratic loop) without flaking on a loaded machine. A fixed `< 50` ms bound fails when Vitest's workers or a
 * shared CI runner starve the CPU; `calibratedMs(50)` stretches the bound by how slow this process measured itself
 * to be, from `1×` (an idle machine) to `4×`. A real regression runs far past even the stretched bound.
 */
export const MIN_SCALE = 1;
export const MAX_SCALE = 4;

/** The speed of an idle developer machine for the calibration loop, in ms. A slower measure scales the bounds up. */
export const CALIBRATION_BASELINE_MS = 5;

const ROUNDS = 3_000_000;

/** A short deterministic CPU loop; the best of three runs, so one preempted run does not read as a slow machine. */
export function measureCalibrationMs(): number {
  let best = Infinity;
  for (let run = 0; run < 3; run++) {
    const started = performance.now();
    let x = 1;
    for (let i = 0; i < ROUNDS / 3; i++) x = (Math.imul(x, 1103515245) + 12345) | 0;
    // Keeps the loop from being optimised away.
    if (x === 0.5) throw new Error('unreachable');
    best = Math.min(best, performance.now() - started);
  }
  return best;
}

/** The clamped factor a measured calibration time scales a budget by. */
export function scaleFor(measuredMs: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, measuredMs / CALIBRATION_BASELINE_MS));
}

let memo: number | undefined;

/** The scale for this worker process: measured on first use, then reused. */
export function calibrationScale(): number {
  memo ??= scaleFor(measureCalibrationMs());
  return memo;
}

/** `baseMs` stretched for this machine's current speed, never below `baseMs` and never above `4×` it. */
export function calibratedMs(baseMs: number): number {
  return baseMs * calibrationScale();
}

/** Forgets the memoized calibration (for the helper's own tests). */
export function resetCalibration(): void {
  memo = undefined;
}

// Measured when a test file first imports the helper, before its timed blocks run, so the scale reflects the load the
// worker started under rather than whatever the machine is doing when an assertion is read.
calibrationScale();
