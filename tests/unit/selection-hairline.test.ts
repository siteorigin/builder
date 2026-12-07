/** The selection's hairline where it has no room for its ring (#4515), and the page's mark for it kept from its report. */
import { describe, expect, it } from 'vitest';
import { HAIR, TICK, hairlineBox } from '../../src/renderer/src/panels/canvas/hairline';
import { rectList, sameRects } from '../../src/renderer/src/lib/payload';

describe('hairlineBox (#4515)', () => {
  it('leaves a box with room for its ring to the ring', () => {
    expect(hairlineBox({ left: 10, top: 20, width: 300, height: 40 })).toBeNull();
    expect(hairlineBox({ left: 10, top: 20, width: 1, height: 1 })).toBeNull();
  });
  it('draws one with no height as a line across, centred on where it sits', () => {
    expect(hairlineBox({ left: 10, top: 20, width: 300, height: 0 })).toEqual({ left: 10, top: 20 - HAIR / 2, width: 300, height: HAIR });
  });
  it('draws one with no width as a line down', () => {
    expect(hairlineBox({ left: 10, top: 20, width: 0, height: 80 })).toEqual({ left: 10 - HAIR / 2, top: 20, width: HAIR, height: 80 });
  });
  it('draws one with no size either way as a short tick from its place', () => {
    expect(hairlineBox({ left: 10, top: 20, width: 0, height: 0 })).toEqual({ left: 10, top: 20 - HAIR / 2, width: TICK, height: HAIR });
  });
  it('draws the tick back from a place at the frame’s far edge, where it would be cut off', () => {
    expect(hairlineBox({ left: 900, top: 20, width: 0, height: 0 }, undefined, 900)).toEqual({
      left: 900 - TICK,
      top: 20 - HAIR / 2,
      width: TICK,
      height: HAIR
    });
  });
  it('tells a thin box from one with no size by what it measures before snapping', () => {
    // Snapped to no height at this place on the page, it is still a box with height: the ring, as at the next pixel.
    expect(hairlineBox({ left: 10, top: 20, width: 300, height: 0 }, { width: 300, height: 1.25 })).toBeNull();
    // A sliver under a pixel is drawn as a line, wherever snapping puts it.
    expect(hairlineBox({ left: 10, top: 20, width: 300, height: 1 }, { width: 300, height: 0.6 })).toEqual({
      left: 10,
      top: 20 - HAIR / 2,
      width: 300,
      height: HAIR
    });
  });
});

describe('the anchor mark in a report (#4515)', () => {
  it('is kept only when the page sets it true', () => {
    expect(
      rectList([
        { x: 0, y: 1, width: 0, height: 0, anchor: true },
        { x: 0, y: 1, width: 0, height: 0, anchor: 'yes' },
        { x: 0, y: 1, width: 0, height: 0, anchor: 1 },
        { x: 0, y: 1, width: 5, height: 5 }
      ])
    ).toEqual([
      { x: 0, y: 1, width: 0, height: 0, anchor: true },
      { x: 0, y: 1, width: 0, height: 0 },
      { x: 0, y: 1, width: 0, height: 0 },
      { x: 0, y: 1, width: 5, height: 5 }
    ]);
  });
  it('tells two reports of the same place apart', () => {
    const was = [{ x: 0, y: 1, width: 700, height: 0 }];
    const anchored = [{ x: 0, y: 1, width: 700, height: 0, anchor: true as const }];
    expect(sameRects(anchored, was)).toBe(anchored);
    expect(sameRects([{ ...anchored[0] }], anchored)).toBe(anchored);
    // The same place no longer marked: a box of its own now.
    expect(sameRects(was, anchored)).toBe(was);
  });
});
