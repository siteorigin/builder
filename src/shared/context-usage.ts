/**
 * How full an AI conversation's context window is (#4543): the composer's ring and its popover, and the share of the
 * window at which a message compacts the conversation before it is sent. Shared so Settings are read the same way in
 * the main process and the editor window.
 */

/** The shares of the window, in percent, a conversation can be compacted at automatically. Null in Settings: never. */
export const AUTO_COMPACT_THRESHOLDS = [70, 80, 90] as const;
export type AutoCompactThreshold = (typeof AUTO_COMPACT_THRESHOLDS)[number];

export const isAutoCompactThreshold = (v: unknown): v is AutoCompactThreshold =>
  typeof v === 'number' && (AUTO_COMPACT_THRESHOLDS as readonly number[]).includes(v);

/** From this share of the window the ring turns amber, and from FULL_AT red. */
export const WARN_AT = 0.7;
export const FULL_AT = 0.9;

/** How the ring shows a share of the window: neutral below 70%, amber to 90%, red from there. */
export function usageLevel(ratio: number): 'ok' | 'warn' | 'full' {
  return ratio >= FULL_AT ? 'full' : ratio >= WARN_AT ? 'warn' : 'ok';
}

/** A share of the window as a whole percentage, never shown as 100% before it is full, nor 0% once anything is used. */
export function usagePercent(ratio: number): number {
  if (!(ratio > 0)) return 0;
  const p = Math.round(ratio * 100);
  if (ratio < 1 && p >= 100) return 99;
  return Math.max(1, p);
}

/** A token count in a few characters: 850, 41.2k, 200k, 1.5M. */
export function formatTokens(n: number): string {
  const t = Math.max(0, Math.round(n));
  const short = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1).replace(/\.0$/, ''));
  if (t < 1000) return String(t);
  if (t < 100_000) {
    const k = Math.round(t / 100) / 10;
    return k >= 100 ? '100k' : `${short(k)}k`;
  }
  if (t < 999_500) return `${Math.round(t / 1000)}k`;
  return `${short(Math.round(t / 100_000) / 10)}M`;
}
