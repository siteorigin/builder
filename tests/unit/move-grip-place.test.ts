/**
 * Where the canvas draws the grip on the selection's outline (#4074): at the outline's leading top corner, standing on
 * the top edge where there is room, else hanging inside it, beside a side edge, off a corner, or under the bottom edge;
 * always wholly on the part of the page the canvas shows, clear of the handles in the middle of each side, the site's
 * header and the selection's Add buttons, and never for a box out of view or with no size.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EMPTY_LABEL, MOVE_GRIP, emptyLabelAvoid, placeMoveGrip } from '../../src/renderer/src/lib/move-grip-place';

const S = MOVE_GRIP;
const view = { left: 0, top: 0, right: 1000, bottom: 800 };

describe('the grip on the selection’s outline', () => {
  it('is a 24px target (WCAG 2.5.8)', () => {
    expect(MOVE_GRIP).toBe(24);
  });

  it('stands on the top edge at the leading corner, the trailing one in a right-to-left box', () => {
    const b = { left: 100, top: 300, width: 400, height: 60 };
    expect(placeMoveGrip(b, view)).toEqual({ left: 100, top: 300 - S, side: 'above' });
    expect(placeMoveGrip(b, view, true)).toEqual({ left: 500 - S, top: 300 - S, side: 'above' });
  });

  it('stands on the top edge only of a box wide enough to keep it clear of the margin handle in the middle', () => {
    expect(placeMoveGrip({ left: 100, top: 300, width: 80, height: 30 }, view)?.side).toBe('above');
    // One pixel narrower: off the corner instead.
    expect(placeMoveGrip({ left: 100, top: 300, width: 79, height: 30 }, view)).toEqual({ left: 100 - S, top: 300 - S, side: 'corner' });
  });

  it('hangs inside a section at the top of the page, where there is no room above it', () => {
    const b = { left: 0, top: 0, width: 1000, height: 500 };
    expect(placeMoveGrip(b, view)).toEqual({ left: 0, top: 0, side: 'inside' });
    expect(placeMoveGrip(b, view, true)).toEqual({ left: 1000 - S, top: 0, side: 'inside' });
    // Scrolled partly out of view: at the top of what shows of it.
    expect(placeMoveGrip({ ...b, top: -100 }, view)).toEqual({ left: 0, top: 0, side: 'inside' });
  });

  it('keeps clear of the handles in the middle of a side, off the corner of a small box', () => {
    // An icon 40px square: beside it, the grip would cover its padding handle (and a width handle) mid-side.
    const b = { left: 200, top: 300, width: 40, height: 40 };
    expect(placeMoveGrip(b, view)).toEqual({ left: 200 - S, top: 300 - S, side: 'corner' });
    expect(placeMoveGrip(b, view, true)).toEqual({ left: 240, top: 300 - S, side: 'corner' });
    // Flush with the page's leading edge: off the trailing corner.
    expect(placeMoveGrip({ ...b, left: 0 }, view)).toEqual({ left: 40, top: 300 - S, side: 'corner' });
    // And shorter than the grip, at the page's top: off a bottom corner.
    expect(placeMoveGrip({ left: 0, top: 0, width: 40, height: 16 }, view)).toEqual({ left: 40, top: 16, side: 'corner' });
  });

  it('goes beside a tall narrow box, at the top of what shows of it', () => {
    const b = { left: 200, top: 300, width: 40, height: 200 };
    expect(placeMoveGrip(b, view)).toEqual({ left: 200 - S, top: 300, side: 'start' });
    expect(placeMoveGrip(b, view, true)).toEqual({ left: 240, top: 300, side: 'start' });
    expect(placeMoveGrip({ ...b, top: -50 }, view)).toEqual({ left: 200 - S, top: 0, side: 'start' });
    expect(placeMoveGrip({ ...b, left: 0 }, view)).toEqual({ left: 40, top: 300, side: 'end' });
  });

  it('goes under a wide, short box that fills the page’s top and both sides', () => {
    const b = { left: 0, top: 0, width: 1000, height: 30 };
    expect(placeMoveGrip(b, view)).toEqual({ left: 0, top: 30, side: 'below' });
    expect(placeMoveGrip(b, view, true)).toEqual({ left: 1000 - S, top: 30, side: 'below' });
  });

  it('keeps to the part of the frame the canvas shows', () => {
    // A frame wider than the canvas shows only part of it: a section across it gets its grip at the edge in view.
    const narrow = { left: 300, top: 0, right: 900, bottom: 800 };
    const b = { left: 0, top: 300, width: 1280, height: 60 };
    expect(placeMoveGrip(b, narrow)).toEqual({ left: 300, top: 300 - S, side: 'above' });
    expect(placeMoveGrip(b, narrow, true)).toEqual({ left: 900 - S, top: 300 - S, side: 'above' });
    // Scrolled so the edge in view starts at the middle of its top edge, where its margin and padding handles are: just
    // past them.
    const mid = { left: 628, top: 0, right: 1228, bottom: 800 };
    expect(placeMoveGrip(b, mid)).toEqual({ left: 656, top: 300 - S, side: 'above' });
    expect(placeMoveGrip(b, { ...mid, left: 52, right: 652 }, true)).toEqual({ left: 600, top: 300 - S, side: 'above' });
    // Hanging inside, it never runs past the foot of the box: a box whose foot is just in view goes under it.
    expect(placeMoveGrip({ left: 0, top: 100, width: 1000, height: 100 }, { ...view, top: 190 })).toEqual({
      left: 0,
      top: 200,
      side: 'below'
    });
    // A box below what the canvas shows has none, though the frame runs on under it.
    expect(placeMoveGrip({ left: 100, top: 610, width: 100, height: 60 }, { ...view, bottom: 600 })).toBeNull();
  });

  it('keeps off a header that stays in view, sliding down the box past it', () => {
    const header = { left: 0, top: 0, width: 1000, height: 80 };
    // A section scrolled under the header: below it, inside the section, and past the handle in the middle of its side.
    const b = { left: 0, top: -200, width: 1000, height: 600 };
    expect(placeMoveGrip(b, view, false, [header])).toEqual({ left: 0, top: 116, side: 'inside' });
    // Two headers stacked: past both.
    const two = [
      { left: 0, top: 0, width: 1000, height: 40 },
      { left: 0, top: 40, width: 1000, height: 140 }
    ];
    expect(placeMoveGrip(b, view, false, two)).toEqual({ left: 0, top: 180, side: 'inside' });
    // A tall box whose top is just under the header's foot: down the box's side.
    const tall = { left: 300, top: 70, width: 50, height: 120 };
    expect(placeMoveGrip(tall, view, false, [header])).toEqual({ left: 300 - S, top: 80, side: 'start' });
  });

  it('keeps off the page’s words, taking another place rather than one on a line of text', () => {
    const header = { left: 0, top: 0, width: 1000, height: 80 };
    const b = { left: 0, top: -200, width: 1000, height: 600 };
    // A heading's first line just under the header, where the grip would hang inside: under the bottom edge instead.
    const heading = { left: 10, top: 84, width: 400, height: 26 };
    expect(placeMoveGrip(b, view, false, [header], [heading])).toEqual({ left: 0, top: 400, side: 'below' });
    // Words elsewhere leave it inside, past the header.
    expect(placeMoveGrip(b, view, false, [header], [{ ...heading, left: 600 }])).toEqual({ left: 0, top: 116, side: 'inside' });
    // Words just above a box: off the corner past them, rather than on the top edge over them.
    const box = { left: 100, top: 300, width: 400, height: 60 };
    const eyebrow = { left: 90, top: 280, width: 300, height: 16 };
    expect(placeMoveGrip(box, view, false, [], [eyebrow])).toEqual({ left: 500, top: 300 - S, side: 'corner' });
    // With words everywhere it could go, none: the toolbar's grip still moves it.
    expect(placeMoveGrip(box, view, false, [], [{ left: 0, top: 200, width: 1000, height: 300 }])).toBeNull();
  });

  it('keeps off the selection’s Add buttons', () => {
    // An inside + hung off the leading top corner of a box with no room elsewhere (see placeAdd).
    const b = { left: 100, top: 300, width: 400, height: 60 };
    const add = { left: 100 - 16, top: 300 - 30, width: 32, height: 32 };
    expect(placeMoveGrip(b, view, false, [add])).toEqual({ left: 116, top: 300 - S, side: 'above' });
    expect(placeMoveGrip(b, view, true, [{ ...add, left: 500 - 16 }])).toEqual({ left: 484 - S, top: 300 - S, side: 'above' });
    // With the whole top edge taken, under the bottom edge.
    const edge = { left: 0, top: 260, width: 1000, height: 40 };
    expect(placeMoveGrip(b, view, false, [edge, add])).toEqual({ left: 100, top: 300 + 60, side: 'below' });
    // Under the bottom edge too, it moves along the edge past one in its way.
    const short = { left: 0, top: 0, width: 1000, height: 30 };
    expect(placeMoveGrip(short, view, false, [{ left: -10, top: 20, width: 40, height: 40 }])).toEqual({
      left: 30,
      top: 30,
      side: 'below'
    });
    // One beside it at the same height, not over it, leaves it on the top edge.
    expect(placeMoveGrip(b, view, false, [{ ...add, left: 130 }])).toEqual({ left: 100, top: 300 - S, side: 'above' });
  });

  it('has no place for a box out of view, one with no size, or one with no room around it', () => {
    expect(placeMoveGrip({ left: 0, top: 800, width: 400, height: 60 }, view)).toBeNull();
    expect(placeMoveGrip({ left: 0, top: -100, width: 400, height: 60 }, view)).toBeNull();
    expect(placeMoveGrip({ left: 100, top: 100, width: 0, height: 16 }, view)).toBeNull();
    expect(placeMoveGrip({ left: 100, top: 100, width: 100, height: 0 }, view)).toBeNull();
    // As wide and tall as the page, with a header over all of it.
    const all = { left: 0, top: 0, width: 1000, height: 800 };
    expect(placeMoveGrip(all, view, false, [all])).toBeNull();
  });

  describe('on an empty container, whose frame the editor names (#4942)', () => {
    // A 2 columns layout's empty Column 1 at 55%: its name, 52px wide in page pixels, at the frame's leading top corner.
    const b = { left: 100, top: 300, width: 320, height: 40 };
    const z = 0.55;
    const name = (EMPTY_LABEL.padX * 2 + 52) * z;

    it('stands on the top edge past the name, rather than on top of it', () => {
      expect(placeMoveGrip(b, view)).toEqual({ left: 100, top: 300 - S, side: 'above' });
      expect(placeMoveGrip(b, view, false, emptyLabelAvoid(b, 52, z))).toEqual({ left: 100 + name, top: 300 - S, side: 'above' });
      // Right to left, the name is at the right, and the grip stops short of it.
      expect(placeMoveGrip(b, view, true, emptyLabelAvoid(b, 52, z, true))).toEqual({
        left: 420 - name - S,
        top: 300 - S,
        side: 'above'
      });
    });

    it('never hangs inside the frame over the name: beside it, with no room above', () => {
      const top = { ...view, top: 300 };
      const tall = { ...b, height: 120 };
      expect(placeMoveGrip(tall, top)?.side).toBe('inside');
      expect(placeMoveGrip(tall, top, false, emptyLabelAvoid(tall, 52, z))).toEqual({ left: 100 - S, top: 300, side: 'start' });
      expect(placeMoveGrip(tall, top, true, emptyLabelAvoid(tall, 52, z, true))).toEqual({ left: 420, top: 300, side: 'start' });
    });

    it('keeps off all of the top edge a name too long for the frame covers', () => {
      const narrow = { left: 100, top: 300, width: 90, height: 120 };
      expect(emptyLabelAvoid(narrow, 400, 1)[1]).toEqual({ left: 100, top: 300 - S, width: 90, height: S });
      // A short name covers only its own stretch, padding and all.
      expect(emptyLabelAvoid(b, 40, 1)[1]).toEqual({ left: 100, top: 300 - S, width: 60, height: S });
      expect(placeMoveGrip(narrow, view, false, emptyLabelAvoid(narrow, 400, 1))?.side).toBe('start');
    });
  });

  it('is offered by the same rule as the toolbar’s grip, and calls the same pickup', () => {
    // The outline's grip and the toolbar's are one gesture (#4074): the same offer (gripOffered) and the same onGrip,
    // so the drop targets, refusals, Escape and the one undo step are the toolbar's own.
    const canvas = readFileSync('src/renderer/src/panels/Canvas.tsx', 'utf8');
    const controls = readFileSync('src/renderer/src/panels/canvas/overlayControls.ts', 'utf8');
    const marks = readFileSync('src/renderer/src/panels/canvas/PageMarks.tsx', 'utf8');
    const chrome = readFileSync('src/renderer/src/panels/canvas/SelectionChrome.tsx', 'utf8');
    // The chip's grip is drawn by that offer, read once (it also sizes the chip's most compact form).
    expect(chrome).toMatch(/const gripShown = !gripless && gripOffered\(structure, snapState, selection, sib, canMove, group\);/);
    expect(chrome).toMatch(/\{gripShown && \([\s\S]{0,400}?<span className="icon-btn grip" aria-hidden="true" onPointerDown=\{onGrip\}>/);
    expect(controls).toMatch(
      /gripOffered\(\s*structure,\s*state,\s*selection,\s*siblings\(state, structuralTarget\(selection\)\),\s*canMoveSelection,/
    );
    const drawn = canvas.match(/<PageMarks\s([^>]*)\/>/)?.[1] ?? '';
    expect(drawn).toContain('moves={moves}');
    expect(drawn).toContain('controls={controls}');
    expect(marks).toMatch(/<OutlineGrip place=\{placeGrip\} onGrip=\{onGrip\} \/>/);
    expect(chrome).toMatch(/data-testid="canvas-move-grip"\s+onPointerDown=\{\(e\) => e\.button === 0 && onGrip\(e\)\}/);
  });
});
