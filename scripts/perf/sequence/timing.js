/**
 * The benchmark's one sequence (#5053). Three targets come in one after another with relative offsets, as a code
 * component would write them: the first at the start, the second 300 ms before the first ends, and the third 150 ms
 * after the second starts (0, 300 and 450 ms, 950 ms in all). Every step moves only transform and opacity, the
 * properties a browser can animate off the main thread, and every step is linear, so a position on the sequence has one
 * right answer to check a seek against (expectedAt).
 */
import { resolveStarts } from './positions.js';

/** @typedef {{ x?: [number, number], scale?: [number, number], opacity: [number, number] }} Values */
/** @typedef {{ name: string, values: Values, duration: number, at?: string | number }} Step */

/** @type {Step[]} */
export const STEPS = [
  { name: 'a', values: { x: [-80, 0], opacity: [0, 1] }, duration: 600 },
  { name: 'b', values: { x: [-80, 0], opacity: [0, 1] }, duration: 600, at: '-=300' },
  { name: 'c', values: { scale: [0.6, 1], opacity: [0, 1] }, duration: 500, at: '<<+=150' }
];

/**
 * Each value of each step at time `t` on the sequence: the from value before the step starts, the to value after it
 * ends, and linear between. A value the step does not move is at rest (x 0, scale 1).
 * @returns {Array<{ x: number, scale: number, opacity: number }>}
 */
export function expectedAt(steps, t) {
  const starts = resolveStarts(steps);
  return steps.map((step, i) => {
    const p = Math.min(1, Math.max(0, (t - starts[i]) / step.duration));
    const lerp = (pair, rest) => (pair ? pair[0] + (pair[1] - pair[0]) * p : rest);
    return { x: lerp(step.values.x, 0), scale: lerp(step.values.scale, 1), opacity: lerp(step.values.opacity, 1) };
  });
}
