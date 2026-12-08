/** Types for positions.js, the timeline positions the native sequence reads as Anime.js v4 does (#5053). */
export interface Timed {
  duration: number;
  at?: string | number;
}

export function resolveStarts(steps: Timed[]): number[];
export function sequenceDuration(steps: Timed[]): number;
