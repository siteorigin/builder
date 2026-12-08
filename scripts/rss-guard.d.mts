// Types for scripts/rss-guard.mjs, for the tests that import it.
export interface ProcessRow {
  pid: number;
  ppid: number;
  rss: number;
}

export interface Breach {
  pid: number;
  suite: string | null;
  peak: number;
  processes: number;
}

export const DEFAULT_LIMIT_MB: number;
export const DEFAULT_INTERVAL_MS: number;
export const MARKER_ENV: string;
export const LIMIT_ENV: string;
export function supported(platform?: NodeJS.Platform): boolean;
export function limitFrom(env?: Record<string, string | undefined>): number | null;
export function parsePs(text: string): Map<number, ProcessRow>;
export function treeOf(table: Map<number, { pid: number; ppid: number }>, root: number): number[];
export function suiteOf(
  pid: number,
  table: Map<number, { pid: number; ppid: number }>,
  root: number,
  marker: (pid: number) => string | null
): string | null;
export function markerReader(dir: string | undefined): (pid: number) => string | null;
export function describeBreach(breach: Breach, limit: number): string;
export function watchRss(options: {
  root: number;
  limit: number;
  intervalMs?: number;
  markerDir?: string;
  onBreach?: (breach: Breach) => void;
  onWarning?: (message: string) => void;
  ps?: () => Promise<string>;
  kill?: (pid: number) => void;
}): { breaches: Breach[]; peaks: Map<number, number>; stop(): Promise<void> };
