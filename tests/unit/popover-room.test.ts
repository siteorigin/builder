/**
 * Floating pickers opened from the right dock keep clear of the editor's chrome (#5221): the toolbar above, the 28px
 * status bar below and the 48px right rail beside the dock.
 */
import { describe, expect, it } from 'vitest';
import { placeColorPop, placeTokenPicker, roomWithin } from '../../src/renderer/src/lib/popover-room';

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

describe('popover room (#5221)', () => {
  it('is the workspace between the toolbar and the status bar, inside the rails', () => {
    expect(roomWithin(VIEW, WORKSPACE, [LEFT_RAIL, RIGHT_RAIL])).toEqual({ top: 56, right: 1384, bottom: 864, left: 56 });
  });

  it('is the window outside the editor shell, and a hidden rail takes no room', () => {
    expect(roomWithin(VIEW, null, [])).toEqual({ top: 8, right: 1432, bottom: 892, left: 8 });
    expect(roomWithin(VIEW, WORKSPACE, [box(0, 0, 0, 0)]).right).toBe(1432);
  });

  it('bounds the left side by a rail on the left, as the right rail is in a right-to-left editor', () => {
    expect(roomWithin(VIEW, WORKSPACE, [box(0, 48, 48, 872)])).toMatchObject({ left: 56, right: 1432 });
  });

  it('keeps a tall colour picker from a mid-panel swatch off the status bar', () => {
    const room = roomWithin(VIEW, WORKSPACE, [LEFT_RAIL, RIGHT_RAIL]);
    // Brand in Site styles > Colors: a 476px picker fits neither below nor above, nor beside to its left.
    const swatch = { left: 1180, top: 430, right: 1204, bottom: 454 };
    const { top } = placeColorPop(swatch, { w: 264, h: 476 }, room);
    expect(top + 476).toBeLessThanOrEqual(872 - 8);
    expect(top).toBeGreaterThanOrEqual(48 + 8);
  });

  it('keeps a colour picker that falls back under its swatch inside the room', () => {
    // A narrow window: no room beside the swatch either.
    const room = roomWithin({ width: 600, height: 760 }, box(0, 48, 600, 732), [box(552, 48, 600, 732)]);
    const swatch = { left: 300, top: 360, right: 324, bottom: 384 };
    const at = placeColorPop(swatch, { w: 264, h: 476 }, room);
    expect(at.top + 476).toBeLessThanOrEqual(732 - 8);
    expect(at.left + 264).toBeLessThanOrEqual(552 - 8);
  });

  it('keeps a style picker from a trailing connect button off the right rail', () => {
    const room = roomWithin(VIEW, WORKSPACE, [LEFT_RAIL, RIGHT_RAIL]);
    const link = { left: 1360, top: 300, right: 1384, bottom: 324 };
    const { left, top } = placeTokenPicker(link, { w: 280, h: 340 }, room);
    expect(left + 280).toBeLessThanOrEqual(1392 - 8);
    expect(top).toBe(328);
  });

  it('never leaves a style picker that fits neither below nor above running past the status bar', () => {
    const room = roomWithin({ width: 1120, height: 760 }, box(0, 48, 1120, 732), [box(1072, 48, 1120, 732)]);
    const link = { left: 1000, top: 380, right: 1024, bottom: 404 };
    const { top } = placeTokenPicker(link, { w: 280, h: 400 }, room);
    expect(top).toBeGreaterThanOrEqual(56);
    expect(top + 400).toBeLessThanOrEqual(724);
  });
});
