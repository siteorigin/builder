/**
 * Floating pickers opened from the right dock keep clear of the editor's chrome (#5221): the toolbar above, the 28px
 * status bar below and the 48px right rail beside the dock.
 */
import { describe, expect, it } from 'vitest';
import { placeColorPop, placeTokenPicker, roomWithin } from '../../src/renderer/src/lib/popover-place';

const box = (left: number, top: number, right: number, bottom: number) => ({
  left,
  top,
  right,
  bottom,
  width: right - left,
  height: bottom - top
});

// A 1440x900 editor: a 48px toolbar, the workspace, then the 28px status bar; the rails at either side.
const VIEW = { width: 1440, height: 900 };
const WORKSPACE = box(0, 48, 1440, 872);
const LEFT_RAIL = box(0, 48, 48, 872);
const RIGHT_RAIL = box(1392, 48, 1440, 872);
const ROOM = roomWithin(VIEW, WORKSPACE, [LEFT_RAIL, RIGHT_RAIL]);
const POP = { w: 264, h: 476 };
const PICKER = { w: 280, h: 340 };

describe('popover room (#5221)', () => {
  it('is the workspace between the toolbar and the status bar, inside the rails', () => {
    expect(ROOM).toEqual({ top: 56, right: 1384, bottom: 864, left: 56 });
  });

  it('is the window outside the editor shell', () => {
    expect(roomWithin(VIEW, null, [])).toEqual({ top: 8, right: 1432, bottom: 892, left: 8 });
  });

  it('gives no room to a hidden rail', () => {
    expect(roomWithin(VIEW, WORKSPACE, [box(1440, 48, 1440, 48)]).right).toBe(1432);
  });

  it('bounds the left side by a rail on the left, as the right rail is in a right-to-left editor', () => {
    expect(roomWithin(VIEW, WORKSPACE, [box(0, 48, 48, 872)])).toMatchObject({ left: 56, right: 1432 });
  });
});

describe('colour picker place (#5221)', () => {
  it('opens under its swatch when it fits there', () => {
    expect(placeColorPop({ left: 1180, top: 100, right: 1204, bottom: 124 }, POP, ROOM)).toEqual({ left: 1120, top: 130 });
  });

  it('flips above its swatch when the status bar leaves no room below', () => {
    // 476px under a swatch ending at 624 runs far past the status bar; above it there is room.
    expect(placeColorPop({ left: 1180, top: 600, right: 1204, bottom: 624 }, POP, ROOM)).toEqual({ left: 1120, top: 118 });
  });

  it('opens beside a mid-panel swatch, off the status bar, when it fits neither below nor above', () => {
    // Brand in Site styles > Colors: the old window clamp put its bottom on 892, 20px over the status bar.
    expect(placeColorPop({ left: 1180, top: 430, right: 1204, bottom: 454 }, POP, ROOM)).toEqual({ left: 908, top: 388 });
  });

  it('opens to the right of a swatch near the left edge when it fits neither below nor above', () => {
    expect(placeColorPop({ left: 100, top: 430, right: 124, bottom: 454 }, POP, ROOM)).toEqual({ left: 132, top: 388 });
  });

  it('falls back under its swatch, inside the room, when there is no room beside it either', () => {
    const room = roomWithin({ width: 600, height: 760 }, box(0, 48, 600, 732), [box(552, 48, 600, 732)]);
    expect(room).toEqual({ top: 56, right: 544, bottom: 724, left: 8 });
    expect(placeColorPop({ left: 270, top: 360, right: 294, bottom: 384 }, POP, room)).toEqual({ left: 270, top: 248 });
  });

  it('stays off the toolbar when its swatch scrolls up under it', () => {
    expect(placeColorPop({ left: 1180, top: 12, right: 1204, bottom: 36 }, POP, ROOM).top).toBe(56);
  });
});

describe('style picker place (#5221)', () => {
  it('keeps a picker from a trailing connect button off the right rail', () => {
    expect(placeTokenPicker({ left: 1360, top: 300, right: 1384, bottom: 324 }, PICKER, ROOM)).toEqual({ left: 1104, top: 328 });
  });

  it('flips above its button when the status bar leaves no room below', () => {
    expect(placeTokenPicker({ left: 1000, top: 600, right: 1024, bottom: 624 }, PICKER, ROOM)).toEqual({ left: 1000, top: 256 });
  });

  it('never runs past the status bar when it fits neither below nor above', () => {
    const room = roomWithin({ width: 1120, height: 760 }, box(0, 48, 1120, 732), [box(1072, 48, 1120, 732)]);
    expect(placeTokenPicker({ left: 1000, top: 380, right: 1024, bottom: 404 }, { w: 280, h: 400 }, room)).toEqual({ left: 784, top: 324 });
  });
});
