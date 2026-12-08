/** How the composer's context ring reads a share of the window (#4543). */
import { describe, expect, it } from 'vitest';
import { formatTokens, isAutoCompactThreshold, usageLevel, usagePercent } from '@shared/context-usage';

describe('the context ring', () => {
  it('is neutral below 70%, amber from 70% and red from 90%', () => {
    expect(usageLevel(0)).toBe('ok');
    expect(usageLevel(0.699)).toBe('ok');
    expect(usageLevel(0.7)).toBe('warn');
    expect(usageLevel(0.899)).toBe('warn');
    expect(usageLevel(0.8999)).toBe('warn');
    expect(usageLevel(0.6995)).toBe('ok');
    expect(usageLevel(0.9)).toBe('full');
    expect(usageLevel(1.4)).toBe('full');
  });

  it('says the share as a whole percentage, never 100% before the window is full nor 0% once used', () => {
    expect(usagePercent(0)).toBe(0);
    expect(usagePercent(0.001)).toBe(1);
    expect(usagePercent(0.412)).toBe(41);
    expect(usagePercent(0.416)).toBe(42);
    expect(usagePercent(0.995)).toBe(99);
    expect(usagePercent(0.996)).toBe(99);
    expect(usagePercent(1)).toBe(100);
    expect(usagePercent(1.25)).toBe(125);
    expect(usagePercent(Number.NaN)).toBe(0);
  });

  it('writes token counts in a few characters', () => {
    expect(formatTokens(850)).toBe('850');
    expect(formatTokens(1000)).toBe('1k');
    expect(formatTokens(41_234)).toBe('41.2k');
    expect(formatTokens(65_536)).toBe('65.5k');
    expect(formatTokens(99_960)).toBe('100k');
    expect(formatTokens(131_072)).toBe('131k');
    expect(formatTokens(200_000)).toBe('200k');
    expect(formatTokens(999_499)).toBe('999k');
    expect(formatTokens(999_600)).toBe('1M');
    expect(formatTokens(1_000_000)).toBe('1M');
    expect(formatTokens(1_048_576)).toBe('1M');
    expect(formatTokens(1_550_000)).toBe('1.6M');
    expect(formatTokens(-5)).toBe('0');
  });

  it('takes only the shares Settings offers as an automatic threshold', () => {
    expect([70, 80, 90].every(isAutoCompactThreshold)).toBe(true);
    for (const v of [null, 0, 50, 60, 75, 85, 100, '80', undefined]) expect(isAutoCompactThreshold(v)).toBe(false);
  });
});
