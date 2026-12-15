/**
 * Where the canvas's selection chip goes (#905): parked in the strip above the page, never over the page, lined up with
 * the selection and inside the frame.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHIP_H, chipLeast, chipLeft, chipRoom } from '../../src/renderer/src/lib/chip-place';

describe('the selection chip', () => {
  it('lines up with the selection, inside the frame', () => {
    expect(chipLeft(120, 200, 1000)).toBe(120);
    expect(chipLeft(-40, 200, 1000)).toBe(0);
    // Near the frame's right edge it ends at the edge rather than past it.
    expect(chipLeft(900, 200, 1000)).toBe(800);
    // Wider than the frame: from its left.
    expect(chipLeft(50, 1200, 1000)).toBe(0);
  });

  it('takes the strip’s whole width, whatever width it had for the last selection', () => {
    // A short chip near the right edge, then a longer one: it moves left to fit rather than keeping the short one's place.
    expect(chipLeft(900, 80, 1000)).toBe(900);
    expect(chipLeft(900, 300, 1000)).toBe(700);
  });

  it('stays within the part of a wider-than-canvas frame in view (#2741)', () => {
    // Scrolled so the frame's first 300 px are off the canvas's left edge: a selection there is not followed off it.
    expect(chipLeft(40, 200, 1280, { left: 300, right: 900 })).toBe(300);
    // Nor off the right edge, however far the selection runs on.
    expect(chipLeft(1100, 200, 1280, { left: 300, right: 900 })).toBe(700);
    // A selection in view keeps its place.
    expect(chipLeft(500, 200, 1280, { left: 300, right: 900 })).toBe(500);
    // The frame's own edges still bound it, and a view wider than the chip's room never pushes it past them.
    expect(chipLeft(1200, 200, 1280, { left: 1000, right: 1500 })).toBe(1080);
    expect(chipLeft(10, 200, 1280, { left: -30, right: 600 })).toBe(10);
  });

  it('is drawn above the page frame, never on it', () => {
    // The canvas parks it its own height and a gap above the frame's top edge: nothing of it reaches the page.
    // The chip itself is drawn by canvas/SelectionChrome; Canvas and its other pieces place it and hand it the view.
    const chrome = readFileSync('src/renderer/src/panels/canvas/SelectionChrome.tsx', 'utf8');
    const pieces = readdirSync('src/renderer/src/panels/canvas').filter((f) => f !== 'SelectionChrome.tsx');
    const canvas = ['Canvas.tsx', ...pieces.map((f) => `canvas/${f}`)]
      .map((f) => readFileSync(`src/renderer/src/panels/${f}`, 'utf8'))
      .join('\n');
    expect(chrome).toMatch(/const top = -CHIP_H - 6;/);
    expect(chrome).not.toMatch(/chipPlacement|placement === 'inside'/);
    expect(canvas).not.toMatch(/chipPlacement|placement === 'inside'/);
    const both = chrome + canvas;
    // Both chips (selected, and text being typed) line up with the selection and may be as wide as the frame: a
    // collection layout's band has a row of its own, so nothing else shares the strip.
    expect(both.match(/chipLeft\(box\.left, w, frameWidth, view, from\)/g)).toHaveLength(1);
    expect(chrome).toMatch(/const room = chipRoom\(frameWidth, view, from\);/);
    expect(both.match(/maxWidth: room \}/g)).toHaveLength(2);
    // The canvas hands it the part of the frame in view, measured from its scroll position (#2741).
    expect(canvas).toMatch(/view=\{toolbarView\}/);
    expect(canvas).toMatch(/from=\{toolbarFrom\}/);
    expect(canvas).toMatch(/onScroll=\{measureScrollView\}/);
    // The height the canvas parks it by is the height the stylesheet draws it at.
    expect(readFileSync('src/renderer/src/panels/Canvas.css', 'utf8')).toMatch(new RegExp(`\\.ov-chip \\{[^}]*height: ${CHIP_H}px;`));
  });

  it('starts before the frame on the pasteboard the canvas lends a narrow frame, within the part in view', () => {
    // A 195px phone frame, the canvas showing 120px of pasteboard before it (12px kept from the canvas's edge).
    expect(chipLeft(20, 260, 195, { left: -120, right: 400 }, -108)).toBe(-65);
    expect(chipLeft(-200, 260, 195, { left: -120, right: 400 }, -108)).toBe(-108);
    // Lined up with the selection while it fits, and never before the start it was given.
    expect(chipLeft(20, 100, 195, null, -108)).toBe(20);
    expect(chipLeft(20, 400, 195, null, -108)).toBe(-108);
    expect(chipRoom(195, { left: -120, right: 400 }, -108)).toBe(303);
    expect(chipRoom(195, null, -108)).toBe(303);
    // Without a lent start it measures from the frame's left, as before.
    expect(chipRoom(600, { left: 100, right: 600 })).toBe(500);
    expect(chipRoom(600, { left: -30, right: 600 })).toBe(600);
  });

  it('keeps the room its most compact form needs: the name, the item’s steps and the ways back', () => {
    // A name and More actions alone.
    const bare = chipLeast({ grip: false, step: 0, lock: false, reveal: false, inspect: false, moves: 0 });
    expect(bare).toBe(4 + 56 + 7 + 24 + 2);
    // One card picked on the page, with the AI showing in place of the Inspector and the card scrolled out of sight:
    // its steps, Show and Inspect all stay, and together they need more than the old fixed 160px.
    const card = chipLeast({ grip: false, step: 82, lock: false, reveal: true, inspect: true, moves: 0 });
    expect(card).toBe(bare + 7 + 82 + 7 + 24 + 24 + 5);
    expect(card).toBeGreaterThan(160);
    // Moves that stay on the chip (layers selected together, which never fold) count too.
    expect(chipLeast({ grip: true, step: 0, lock: false, reveal: false, inspect: false, moves: 3 })).toBe(bare + 24 + 7 + 72 + 5);
    // What the name keeps beside it ("and 1 more", "all 3") never shrinks, so it counts too, with the name's gap before
    // it: two sections selected together with Show and Inspect keep their count as well as their moves.
    const group = { grip: false, step: 0, lock: false, reveal: true, inspect: true, moves: 3 };
    expect(chipLeast({ ...group, scope: 61.4 })).toBe(chipLeast(group) + 6 + 62);
    expect(chipLeast({ ...group, scope: 0 })).toBe(chipLeast(group));
  });

  it('measures what the name keeps beside it in its compact form, and shortens a part in every card to it', () => {
    const chrome = readFileSync('src/renderer/src/panels/canvas/SelectionChrome.tsx', 'utf8');
    // The compact form of a part in every card is its count alone; the full description stays in the toolbar's label.
    expect(chrome).toMatch(/const repeatsText = repeatsShort && \(compact \? repeatsShort : `in all \$\{repeats\} \$\{repeatsLabel\}`\);/);
    expect(chrome).toMatch(/scope: scopeLeast/);
    expect(chrome).toMatch(/, all \$\{repeats\} \$\{repeatsLabel\}/);
  });
});
