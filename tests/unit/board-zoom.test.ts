/**
 * A board's zoom (#4534, #5175): the steps its zoom bar and keys take, and the smooth zoom a trackpad's pinch or a
 * Ctrl/Cmd+wheel gives it (#5408), within the bar's range.
 */
import { describe, expect, it } from 'vitest';
import { BOARD_ZOOM_LEVELS, boardZoomStep, wheelZoom } from '../../src/renderer/src/lib/board-zoom';

describe('a board’s zoom bar', () => {
  it('steps to the next of its levels past the scale drawn now, Fit’s included', () => {
    expect(boardZoomStep(1, 1)).toBe(1.25);
    expect(boardZoomStep(1, -1)).toBe(0.75);
    expect(boardZoomStep(0.42, 1)).toBe(0.5);
    expect(boardZoomStep(0.42, -1)).toBe(0.25);
    expect(boardZoomStep(1.5, 1)).toBeNull();
    expect(boardZoomStep(0.25, -1)).toBeNull();
  });
});

describe('a pinch or Ctrl/Cmd+wheel over a board (#5408)', () => {
  it('zooms by as much as the pinch moved, in and out alike', () => {
    // A pinch's wheel events are a few pixels each: a smooth zoom, not a jump to the bar's next level.
    const inward = wheelZoom(1, -4);
    expect(inward).toBeGreaterThan(1);
    expect(inward).toBeLessThan(1.05);
    expect(wheelZoom(1, 4)).toBeCloseTo(1 / inward, 10);
    // A larger pinch goes further.
    expect(wheelZoom(1, -2)).toBeLessThan(inward);
    expect(wheelZoom(1, -8)).toBeGreaterThan(inward);
    // Out and back by the same pinch is where it started.
    expect(wheelZoom(wheelZoom(0.6, -6), 6)).toBeCloseTo(0.6, 10);
  });

  it('moves about one step of the bar for a mouse’s notch, however large its wheel says it is', () => {
    for (const [delta, mode] of [
      [-100, 0],
      [-3, 1],
      [-2, 1],
      [-1, 2],
      [-1000, 0]
    ] as const) {
      const next = wheelZoom(1, delta, mode);
      expect(next).toBeGreaterThan(1.2);
      expect(next).toBeLessThan(1.35);
    }
  });

  it('stays in the bar’s range, and a Fit drawn under it only moves back towards it', () => {
    const least = BOARD_ZOOM_LEVELS[0];
    const most = BOARD_ZOOM_LEVELS.at(-1)!;
    expect(wheelZoom(most, -50)).toBe(most);
    expect(wheelZoom(1.45, -50)).toBe(most);
    expect(wheelZoom(least, 50)).toBe(least);
    expect(wheelZoom(0.27, 50)).toBe(least);
    // Fit drew five desktop pages at 0.18: zooming out leaves it, zooming in starts from it.
    expect(wheelZoom(0.18, 20)).toBe(0.18);
    expect(wheelZoom(0.18, -4)).toBeGreaterThan(0.18);
    expect(wheelZoom(0.18, -4)).toBeLessThan(least);
  });

  it('leaves the scale as it is for a wheel that moved nothing', () => {
    expect(wheelZoom(0.8, 0)).toBe(0.8);
    expect(wheelZoom(0.8, Number.NaN)).toBe(0.8);
  });
});
