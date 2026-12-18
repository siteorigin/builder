/**
 * A selection scrolled out of sight sideways (a zoom past Fit, the canvas panned) is noticed, and Show brings it back
 * with the least sideways scroll, never moving one already in view. One with no height is lost down the page too once
 * its hairline is under a header that stays in view, or past the room the canvas shows.
 */
import { describe, expect, it } from 'vitest';
import { downReveal, lineShown, REVEAL_GAP, seenAcross, sidewaysReveal } from '../../src/renderer/src/lib/selection-view';

const view = { left: 400, right: 1000 };

describe('the selection seen across the canvas', () => {
  it('counts one in view, or mostly in view, as seen, and one panned away as lost', () => {
    expect(seenAcross({ left: 500, width: 200 }, view)).toBe(true);
    expect(seenAcross({ left: 360, width: 200 }, view)).toBe(true);
    expect(seenAcross({ left: 100, width: 200 }, view)).toBe(false);
    expect(seenAcross({ left: 1100, width: 200 }, view)).toBe(false);
    // Wider than the view: seen while it fills most of it.
    expect(seenAcross({ left: 0, width: 1400 }, view)).toBe(true);
    expect(seenAcross({ left: 850, width: 1400 }, view)).toBe(false);
  });

  it('scrolls the least that shows a lost selection whole, with a small gap', () => {
    expect(sidewaysReveal({ left: 100, width: 200 }, view)).toBe(100 - REVEAL_GAP - 400);
    expect(sidewaysReveal({ left: 1100, width: 200 }, view)).toBe(1300 + REVEAL_GAP - 1000);
    // Partly cut off on one side.
    expect(sidewaysReveal({ left: 900, width: 200 }, view)).toBe(1100 + REVEAL_GAP - 1000);
  });

  it('leaves one already in view where it is', () => {
    expect(sidewaysReveal({ left: 500, width: 200 }, view)).toBe(0);
    expect(sidewaysReveal({ left: 400, width: 600 }, view)).toBe(0);
  });

  it('keeps the gap within what the view can spare', () => {
    // 590 wide in a 600 view: 5px each side at most.
    expect(sidewaysReveal({ left: 0, width: 590 }, view)).toBe(-405);
  });

  it('brings one wider than the view to its start edge, and leaves it while it fills the view', () => {
    expect(sidewaysReveal({ left: 1200, width: 900 }, view)).toBe(800);
    expect(sidewaysReveal({ left: 1200, width: 900 }, view, true)).toBe(1100);
    expect(sidewaysReveal({ left: 200, width: 900 }, view)).toBe(0);
  });

  it('takes a box with no width as a line, seen only while it is in view, and brings it back', () => {
    expect(seenAcross({ left: 600, width: 0 }, view)).toBe(true);
    expect(seenAcross({ left: 200, width: 0 }, view)).toBe(false);
    expect(seenAcross({ left: 1200, width: 0 }, view)).toBe(false);
    expect(sidewaysReveal({ left: 200, width: 0 }, view)).toBe(200 - REVEAL_GAP - 400);
    expect(sidewaysReveal({ left: 600, width: 0 }, view)).toBe(0);
  });

  it('takes a line with no height behind a header that stays in view as lost, and one right below it as shown', () => {
    // A 60px sticky header across the frame's top, and a full-width hairline (2px thick, centred on the line).
    const header = [{ left: 0, top: 0, width: 800, height: 60 }];
    const line = (y: number) => ({ left: 0, top: y - 1, width: 800, height: 2 });
    const room = { top: 0, bottom: 600 };
    expect(lineShown(line(10), room, header)).toBe(false);
    expect(lineShown(line(59), room, header)).toBe(false);
    expect(lineShown(line(60), room, header)).toBe(true);
    expect(lineShown(line(70), room, header)).toBe(true);
    // A header that covers only part of the frame's width hides the line where it runs across it.
    expect(lineShown({ left: 500, top: 9, width: 200, height: 2 }, room, [{ left: 0, top: 0, width: 300, height: 60 }])).toBe(true);
    // No header: anywhere in the room shows, nothing past it does.
    expect(lineShown(line(10), room, [])).toBe(true);
    expect(lineShown(line(650), room, [])).toBe(false);
    expect(lineShown(line(10), { top: 100, bottom: 600 }, [])).toBe(false);
  });
});

describe('a selection a zoom cut off at the foot of the frame (#6978)', () => {
  // The room the frame shows down the page: under a 60px header, to the frame's foot.
  const room = { top: 60, bottom: 600 };

  it('leaves one whose foot still shows where it is', () => {
    expect(downReveal({ top: 300, height: 200 }, room)).toBe(0);
    expect(downReveal({ top: 400, height: 200 }, room)).toBe(0);
    // A pixel past the foot is cut off.
    expect(downReveal({ top: 401, height: 200 }, room)).toBe(601 + REVEAL_GAP - 600);
  });

  it('scrolls the page the least that shows it whole again, with a small gap', () => {
    expect(downReveal({ top: 500, height: 200 }, room)).toBe(700 + REVEAL_GAP - 600);
    // Out of sight below the foot altogether.
    expect(downReveal({ top: 640, height: 40 }, room)).toBe(680 + REVEAL_GAP - 600);
  });

  it('never takes its top under the header: one taller than the room shows from its top, one filling it stays', () => {
    expect(downReveal({ top: 200, height: 900 }, room)).toBe(200 - 60);
    expect(downReveal({ top: 40, height: 900 }, room)).toBe(0);
    // Just shorter than the room: what gap it has to spare, half of it below (5px here); none at all, its top lands
    // right below the header.
    expect(downReveal({ top: 300, height: 530 }, room)).toBe(830 + 5 - 600);
    expect(downReveal({ top: 300, height: 540 }, room)).toBe(240);
    // Half of an odd spare pixel is kept as it is.
    expect(downReveal({ top: 300, height: 531 }, room)).toBe(831 + 4.5 - 600);
  });
});
