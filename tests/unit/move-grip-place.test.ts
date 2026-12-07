/**
 * Where the canvas draws the grip on the selection's outline (#4074): at the outline's leading top corner, standing on
 * the top edge where there is room, else hanging inside it, beside a side edge, or under the bottom edge; always wholly
 * on the page in view, clear of the site's header and the selection's Add buttons, and never for a box out of view.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MOVE_GRIP, placeMoveGrip } from '../../src/renderer/src/lib/move-grip-place';

const S = MOVE_GRIP;
const view = { left: 0, top: 0, right: 1000, bottom: 800 };

describe('the grip on the selection’s outline', () => {
  it('stands on the top edge at the leading corner, the trailing one in a right-to-left box', () => {
    const b = { left: 100, top: 300, width: 400, height: 60 };
    expect(placeMoveGrip(b, view)).toEqual({ left: 100, top: 300 - S, side: 'above' });
    expect(placeMoveGrip(b, view, true)).toEqual({ left: 500 - S, top: 300 - S, side: 'above' });
  });

  it('hangs inside a section at the top of the page, where there is no room above it', () => {
    const b = { left: 0, top: 0, width: 1000, height: 500 };
    expect(placeMoveGrip(b, view)).toEqual({ left: 0, top: 0, side: 'inside' });
    expect(placeMoveGrip(b, view, true)).toEqual({ left: 1000 - S, top: 0, side: 'inside' });
  });

  it('goes beside a narrow box, clear of the margin handle in the middle of its top edge', () => {
    // An icon 40px wide: on its top edge the grip would meet the margin handle.
    const b = { left: 200, top: 300, width: 40, height: 40 };
    expect(placeMoveGrip(b, view)).toEqual({ left: 200 - S, top: 300, side: 'start' });
    expect(placeMoveGrip(b, view, true)).toEqual({ left: 240, top: 300, side: 'start' });
    // Flush with the page's leading edge: beside the trailing one instead.
    expect(placeMoveGrip({ ...b, left: 0 }, view)).toEqual({ left: 40, top: 300, side: 'end' });
  });

  it('centres beside a box shorter than itself', () => {
    const b = { left: 200, top: 300, width: 40, height: 16 };
    expect(placeMoveGrip(b, view)).toEqual({ left: 200 - S, top: 300 + (16 - S) / 2, side: 'start' });
  });

  it('goes under a wide, short box that fills the page’s top and both sides', () => {
    const b = { left: 0, top: 0, width: 1000, height: 30 };
    expect(placeMoveGrip(b, view)).toEqual({ left: 0, top: 30, side: 'below' });
  });

  it('keeps to the top of what shows of a box scrolled partly out of view', () => {
    const b = { left: 0, top: -400, width: 1000, height: 700 };
    expect(placeMoveGrip(b, view)).toEqual({ left: 0, top: 0, side: 'inside' });
    // Sideways too: a frame wider than the canvas shows only part of it.
    const narrow = { left: 0, top: 0, right: 600, bottom: 800 };
    expect(placeMoveGrip({ left: 400, top: 300, width: 400, height: 60 }, narrow)).toEqual({ left: 400, top: 300 - S, side: 'above' });
    expect(placeMoveGrip({ left: 400, top: 300, width: 400, height: 60 }, narrow, true)).toEqual({ left: 400 - S, top: 300, side: 'end' });
  });

  it('keeps off a header that stays in view, sliding down the box past it', () => {
    const header = { left: 0, top: 0, width: 1000, height: 80 };
    // A section scrolled under the header: below it, inside the section.
    const b = { left: 0, top: -200, width: 1000, height: 600 };
    expect(placeMoveGrip(b, view, false, [header])).toEqual({ left: 0, top: 80, side: 'inside' });
    // A box whose top edge is just under the header's foot: not on the header, but down the box's side.
    const small = { left: 300, top: 70, width: 50, height: 120 };
    expect(placeMoveGrip(small, view, false, [header])).toEqual({ left: 300 - S, top: 80, side: 'start' });
  });

  it('keeps off the selection’s Add buttons', () => {
    // An inside + hung off the leading top corner of a box with no room elsewhere (see placeAdd).
    const b = { left: 100, top: 300, width: 400, height: 60 };
    const add = { left: 100 - 16, top: 300 - 30, width: 32, height: 32 };
    // Not on the top edge under it: hanging inside, just below it.
    expect(placeMoveGrip(b, view, false, [add])).toEqual({ left: 100, top: 302, side: 'inside' });
  });

  it('has no place for a box out of view, or one with no room around it', () => {
    expect(placeMoveGrip({ left: 0, top: 900, width: 400, height: 60 }, view)).toBeNull();
    expect(placeMoveGrip({ left: 0, top: -100, width: 400, height: 60 }, view)).toBeNull();
    // As wide and tall as the page, with a header over all of it.
    expect(
      placeMoveGrip({ left: 0, top: 0, width: 1000, height: 800 }, view, false, [{ left: 0, top: 0, width: 1000, height: 800 }])
    ).toBeNull();
  });

  it('is offered by the same rule as the toolbar’s grip, and calls the same pickup', () => {
    // The outline's grip and the toolbar's are one gesture (#4074): the same offer (gripOffered) and the same onGrip,
    // so the drop targets, refusals, Escape and the one undo step are the toolbar's own.
    const canvas = readFileSync('src/renderer/src/panels/Canvas.tsx', 'utf8');
    const chrome = readFileSync('src/renderer/src/panels/canvas/SelectionChrome.tsx', 'utf8');
    expect(chrome).toMatch(/\{gripOffered\(structure, snapState, selection, sib, canMove, group\) && \(/);
    expect(canvas).toMatch(
      /gripOffered\(\s*structure,\s*state,\s*selection,\s*siblings\(state, structuralTarget\(selection\)\),\s*canMoveSelection,/
    );
    expect(canvas).toMatch(/data-testid="canvas-move-grip"\s+onPointerDown=\{\(e\) => e\.button === 0 && onGrip\(e\)\}/);
  });
});
