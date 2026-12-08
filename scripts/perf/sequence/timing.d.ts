/** Types for timing.js, the benchmark's one sequence and its expected values (#5053). */
export interface Values {
  x?: [number, number];
  scale?: [number, number];
  opacity: [number, number];
}

export interface Step {
  name: string;
  values: Values;
  duration: number;
  at?: string | number;
}

export const STEPS: Step[];
export function expectedAt(steps: Step[], t: number): Array<{ x: number; scale: number; opacity: number }>;
