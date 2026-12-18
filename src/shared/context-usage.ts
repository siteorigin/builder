import { EDITOR_CONTEXT } from './editor-models';

/**
 * How full an AI conversation's context window is (#4543): the composer's ring and its popover, and the share of the
 * window at which a message compacts the conversation before it is sent. Shared so Settings are read the same way in
 * the main process and the editor window.
 */

/** The shares of the window, in percent, a conversation can be compacted at automatically. */
export const AUTO_COMPACT_THRESHOLDS = [70, 80, 90] as const;
export type AutoCompactThreshold = (typeof AUTO_COMPACT_THRESHOLDS)[number];

export const isAutoCompactThreshold = (v: unknown): v is AutoCompactThreshold =>
  typeof v === 'number' && (AUTO_COMPACT_THRESHOLDS as readonly number[]).includes(v);

/**
 * The choice in Settings: a share, 'off' when the author turned it off, or null while they have chosen nothing, which
 * compacts a small window automatically (#5306) and leaves a larger one alone.
 */
export type AutoCompactSetting = AutoCompactThreshold | 'off' | null;

export const isAutoCompactSetting = (v: unknown): v is AutoCompactSetting => v === null || v === 'off' || isAutoCompactThreshold(v);

/**
 * Windows this size or smaller compact automatically unless the author turned it off (#5306): a local model's 8K or 16K
 * window fills in a few turns, as the instructions and tools take a large share of it before the first message.
 */
export const SMALL_WINDOW_TOKENS = 16_384;
/** The share a small window compacts at while nothing is chosen. */
export const SMALL_WINDOW_AUTO_COMPACT: AutoCompactThreshold = 80;

/** The share of a window of `windowTokens` a conversation compacts at, by the choice in Settings, or null for never. */
export function autoCompactAt(setting: number | 'off' | null | undefined, windowTokens: number, onDevice = false): number | null {
  if (typeof setting === 'number') return setting;
  if (setting === 'off') return null;
  return windowTokens > 0 && windowTokens <= (onDevice ? EDITOR_CONTEXT : SMALL_WINDOW_TOKENS) ? SMALL_WINDOW_AUTO_COMPACT : null;
}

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
