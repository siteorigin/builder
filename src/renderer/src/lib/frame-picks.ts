/**
 * Which frames of a canvas recording (#4539) the author has picked in the Pick frames sheet, as indices into the
 * recording, in order and each once, never more than `cap`: the screenshot slots the message has left. Everything here
 * is pure, so the sheet's keyboard, clicks and Pick evenly menu are tested without it.
 */

/** The Pick evenly menu's choices: every 2nd, 3rd, 5th or 10th frame, from the first. */
export const PICK_EVERY = [2, 3, 5, 10] as const;

const sorted = (picks: Iterable<number>) => [...new Set(picks)].sort((a, b) => a - b);

/** The frame `delta` frames on from `current`, held to the recording's first and last frame. */
export function stepFrame(current: number, delta: number, count: number): number {
  if (count <= 0) return 0;
  return Math.min(count - 1, Math.max(0, current + delta));
}

/**
 * Every `every`th frame from the first. When that is more than `cap` allows, the picks are spread over them evenly, the
 * first and last of them included, so the end of the recording is picked as well as its start.
 */
export function pickEvenly(count: number, every: number, cap: number): number[] {
  const step = Math.max(1, Math.floor(every));
  const all: number[] = [];
  for (let i = 0; i < count; i += step) all.push(i);
  const n = Math.max(0, Math.floor(cap));
  if (all.length <= n) return all;
  if (n === 0) return [];
  if (n === 1) return [all[0]];
  return sorted(Array.from({ length: n }, (_, k) => all[Math.round((k * (all.length - 1)) / (n - 1))]));
}

/**
 * Frame `i` picked, or unpicked when it already was. `full` when it could not be picked because `cap` frames already
 * are: the picks are then unchanged.
 */
export function togglePick(picks: readonly number[], i: number, cap: number): { picks: number[]; full: boolean } {
  if (picks.includes(i)) return { picks: picks.filter((p) => p !== i), full: false };
  if (picks.length >= cap) return { picks: [...picks], full: true };
  return { picks: sorted([...picks, i]), full: false };
}

/**
 * Every frame from `anchor` to `i` (either way) picked, as a Shift-click picks a range, beside those already picked,
 * nearest the anchor first until `cap` is reached. `full` when some of the range was left out for the cap.
 */
export function pickRange(picks: readonly number[], anchor: number, i: number, cap: number): { picks: number[]; full: boolean } {
  const out = new Set(picks);
  const dir = i >= anchor ? 1 : -1;
  let full = false;
  for (let f = anchor; dir > 0 ? f <= i : f >= i; f += dir) {
    if (out.has(f)) continue;
    if (out.size >= cap) {
      full = true;
      break;
    }
    out.add(f);
  }
  return { picks: sorted(out), full };
}

/** The frame showing `elapsed` ms into a recording whose frames were taken `at` ms in: the last taken by then. */
export function frameAt(at: readonly number[], elapsed: number): number {
  let lo = 0;
  let hi = at.length - 1;
  if (hi < 0) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (at[mid] <= elapsed) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** A time into a recording as the sheet and the AI read it: "1.2 s". */
export const secondsLabel = (ms: number): string => `${(Math.max(0, ms) / 1000).toFixed(1)} s`;
