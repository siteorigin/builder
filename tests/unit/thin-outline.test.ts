/**
 * The outline of a design's root no taller than a line or two of text (lib/thin-outline): drawn a few pixels out, each
 * edge on its own, so its 4px ring keeps off its own words, off the words of what is above and below it, and off a first
 * letter set flush with the page's edge, on the pasteboard beside it.
 */
import { describe, expect, it } from 'vitest';
import { PAGE_GUTTER, SELECT_RING, THIN_ROOT_H, THIN_ROOT_PAD, pastPageSides, thinOutline } from '../../src/renderer/src/lib/thin-outline';

const R = SELECT_RING;
const P = THIN_ROOT_PAD;
const frameW = 1000;
// A note at the page's leading edge, one line of words 14px high in a 20px line.
const note = { left: 0, top: 100, width: 500, height: 20 };
const line = { left: 0, top: 103, width: 300, height: 14 };
const bottomOf = (b: { top: number; height: number }) => b.top + b.height;

describe('the outline of a thin design root', () => {
  it('keeps a taller root’s ring inside its box', () => {
    const tall = { ...note, height: THIN_ROOT_H };
    expect(thinOutline(tall, [line], [], frameW)).toEqual({ box: tall, edges: { top: 0, right: 0, bottom: 0, left: 0 } });
  });

  it('goes out on every side where nothing is in the way, onto the pasteboard at the page’s edge', () => {
    const { box, edges } = thinOutline(note, [line], [], frameW);
    expect(box).toEqual({ left: -P, top: 100 - P, width: 500 + P * 2, height: 20 + P * 2 });
    expect(edges).toEqual({ top: P, right: P, bottom: P, left: P });
    // The ring clears the first letter, set flush with the page's edge.
    expect(box.left + R).toBeLessThanOrEqual(line.left);
    expect(PAGE_GUTTER).toBeGreaterThanOrEqual(P);
    // And at the trailing edge, no further than the gutter.
    const trailing = thinOutline({ ...note, left: 500 }, [], [], frameW).box;
    expect(trailing.left + trailing.width).toBe(frameW + PAGE_GUTTER);
  });

  it('keeps clear of its own box where the page has said nothing of its words', () => {
    expect(thinOutline(note, [], [], frameW).box).toEqual({ left: -P, top: 100 - P, width: 500 + P * 2, height: 20 + P * 2 });
  });

  it('stops short of the words of the next placement below, its ring between the two', () => {
    const next = { left: 0, top: 123, width: 300, height: 14 };
    const { box } = thinOutline(note, [line], [next], frameW);
    expect(bottomOf(box)).toBe(next.top);
    expect(bottomOf(box) - R).toBeGreaterThanOrEqual(bottomOf(line));
    // The top keeps its full room.
    expect(box.top).toBe(100 - P);
  });

  it('stops short of the words above it too', () => {
    const above = { left: 0, top: 83, width: 300, height: 14 };
    const { box } = thinOutline(note, [line], [above], frameW);
    expect(box.top).toBe(bottomOf(above));
    expect(box.top + R).toBeLessThanOrEqual(line.top);
  });

  it('sits in the middle of a gap narrower than its ring, touching each side as little as it can', () => {
    const next = { left: 0, top: 119, width: 300, height: 14 };
    const { box } = thinOutline(note, [line], [next], frameW);
    // Own words end at 117, the next begin at 119: the 4px ring runs from 116 to 120.
    expect(bottomOf(box)).toBe(120);
    expect(bottomOf(box) - R).toBe(116);
  });

  it('pays no mind to words past its ends', () => {
    const beside = { left: 700, top: 119, width: 100, height: 14 };
    expect(bottomOf(thinOutline(note, [line], [beside], frameW).box)).toBe(bottomOf(note) + P);
  });

  it('says when its outline reaches the pasteboard, which the page cannot draw on while it scrolls', () => {
    // At the page's leading edge, and full width: out past both sides.
    expect(pastPageSides(note, thinOutline(note, [line], [], frameW).edges, frameW)).toBe(true);
    const full = { ...note, width: frameW };
    expect(pastPageSides(full, thinOutline(full, [], [], frameW).edges, frameW)).toBe(true);
    // Inset from both sides by more than its pad: all on the page.
    const inset = { ...note, left: 100, width: 400 };
    expect(pastPageSides(inset, thinOutline(inset, [], [], frameW).edges, frameW)).toBe(false);
  });
});
