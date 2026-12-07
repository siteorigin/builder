import { describe, expect, it } from 'vitest';
import {
  cropHandles,
  dragRect,
  editProblem,
  fitEdit,
  fitRatio,
  nextTurn,
  parseImageEdit,
  roundRect,
  sameEdit,
  settleEdit,
  shapeCrop,
  turnedSize,
  turnRect,
  type CropRect,
  type Size
} from '@shared/image-edit';

/** Where a pixel of the source lands once the picture is turned a quarter clockwise. */
const turnPoint = (x: number, y: number, size: Size) => ({ x: size.height - y, y: x });

describe('image edit geometry (#1932)', () => {
  it('turns a quarter at a time, either way', () => {
    expect(nextTurn(0, 1)).toBe(90);
    expect(nextTurn(270, 1)).toBe(0);
    expect(nextTurn(0, -1)).toBe(270);
    expect(nextTurn(90, -1)).toBe(0);
    expect(turnedSize({ width: 400, height: 300 }, 90)).toEqual({ width: 300, height: 400 });
    expect(turnedSize({ width: 400, height: 300 }, 180)).toEqual({ width: 400, height: 300 });
    expect(turnedSize({ width: 400, height: 300 }, 270)).toEqual({ width: 300, height: 400 });
  });

  it('keeps the same part of the picture cropped when it is turned', () => {
    const size = { width: 400, height: 300 };
    const crop: CropRect = { x: 10, y: 20, width: 100, height: 50 };
    const turned = turnRect(crop, size, 1);
    // The crop's top left corner lands where that corner of the picture lands: on the right, at the top of the turned crop.
    const corner = turnPoint(crop.x, crop.y + crop.height, size);
    expect(turned).toEqual({ x: corner.x, y: corner.y, width: 50, height: 100 });
    expect(turned).toEqual({ x: 230, y: 10, width: 50, height: 100 });
    // Anticlockwise, the crop's top right corner becomes its top left.
    expect(turnRect(crop, size, -1)).toEqual({ x: 20, y: 290, width: 50, height: 100 });
    // Back the other way is where it started, and four quarter turns are a whole one.
    expect(turnRect(turned, turnedSize(size, 90), -1)).toEqual(crop);
    let r = crop;
    let s: Size = size;
    for (let i = 0; i < 4; i++) {
      r = turnRect(r, s, 1);
      s = turnedSize(s, 90);
    }
    expect(r).toEqual(crop);
  });

  it('rounds a crop to whole pixels inside the picture', () => {
    expect(roundRect({ x: -3.2, y: 10.4, width: 100.6, height: 20.5 }, { width: 90, height: 40 })).toEqual({
      x: 0,
      y: 10,
      width: 90,
      height: 21
    });
    // Never empty, however small or far out the crop.
    expect(roundRect({ x: 200, y: 5, width: 0.2, height: 0 }, { width: 90, height: 40 })).toEqual({ x: 89, y: 5, width: 1, height: 1 });
    // Moved, a crop keeps its size, whatever part of a pixel it moved by.
    const bounds = { width: 400, height: 300 };
    expect(roundRect({ x: 115.625, y: 0, width: 168.75, height: 300 }, bounds)).toEqual({ x: 116, y: 0, width: 169, height: 300 });
    expect(roundRect({ x: 116.125, y: 0, width: 168.75, height: 300 }, bounds)).toEqual({ x: 116, y: 0, width: 169, height: 300 });
    expect(roundRect({ x: 231.4, y: 0, width: 168.75, height: 300 }, bounds)).toEqual({ x: 231, y: 0, width: 169, height: 300 });
  });

  it('refuses a crop outside the turned picture or of part pixels, and a turn that is not a quarter', () => {
    const source = { width: 400, height: 300 };
    expect(editProblem({ rotate: 90, crop: { x: 0, y: 0, width: 300, height: 400 } }, source)).toBeNull();
    // That crop fits the picture as added, but not once it is turned.
    expect(editProblem({ rotate: 90, crop: { x: 0, y: 0, width: 400, height: 300 } }, source)).toMatch(/outside/);
    expect(editProblem({ rotate: 0, crop: { x: 0.5, y: 0, width: 10, height: 10 } }, source)).toMatch(/whole pixels/);
    expect(editProblem({ rotate: 0, crop: { x: 0, y: 0, width: 0, height: 10 } }, source)).toMatch(/outside/);
    expect(editProblem({ rotate: 0, crop: { x: 0, y: 1, width: 400, height: 300 } }, source)).toMatch(/outside/);
    expect(editProblem({ rotate: 45 as never }, source)).toMatch(/quarter/);
  });

  it('stores no crop for the whole picture, and no edit at all for one that changes nothing', () => {
    const source = { width: 400, height: 300 };
    expect(settleEdit({ rotate: 0, crop: { x: 0, y: 0, width: 400, height: 300 } }, source)).toBeNull();
    expect(settleEdit({ rotate: 90, crop: { x: 0, y: 0, width: 300, height: 400 } }, source)).toEqual({ rotate: 90 });
    expect(settleEdit({ rotate: 0, crop: { x: 1, y: 0, width: 399, height: 300 } }, source)).toEqual({
      rotate: 0,
      crop: { x: 1, y: 0, width: 399, height: 300 }
    });
    expect(sameEdit({ rotate: 0 }, null)).toBe(false);
    expect(sameEdit(undefined, null)).toBe(true);
    expect(
      sameEdit({ rotate: 90, crop: { x: 1, y: 2, width: 3, height: 4 } }, { rotate: 90, crop: { x: 1, y: 2, width: 3, height: 4 } })
    ).toBe(true);
    expect(
      sameEdit({ rotate: 90, crop: { x: 1, y: 2, width: 3, height: 4 } }, { rotate: 90, crop: { x: 1, y: 2, width: 3, height: 5 } })
    ).toBe(false);
    expect(sameEdit({ rotate: 90 }, { rotate: 90, crop: { x: 1, y: 2, width: 3, height: 4 } })).toBe(false);
    expect(sameEdit({ rotate: 90 }, { rotate: 270 })).toBe(false);
    expect(
      sameEdit({ rotate: 0, crop: { x: 1, y: 2, width: 3, height: 4 } }, { rotate: 0, crop: { x: 2, y: 2, width: 3, height: 4 } })
    ).toBe(false);
  });

  it('fits a shape inside the chosen part, centred on it', () => {
    expect(fitRatio({ x: 0, y: 0, width: 400, height: 300 }, 1)).toEqual({ x: 50, y: 0, width: 300, height: 300 });
    expect(fitRatio({ x: 0, y: 0, width: 400, height: 300 }, 16 / 9)).toEqual({ x: 0, y: 37.5, width: 400, height: 225 });
    expect(fitRatio({ x: 20, y: 10, width: 200, height: 100 }, 1)).toEqual({ x: 70, y: 10, width: 100, height: 100 });
  });

  it('gives a chosen shape the largest crop the picture holds, centred where the crop was', () => {
    const bounds = { width: 400, height: 300 };
    // A small crop near the right edge: the square stays as close to it as the picture allows.
    expect(shapeCrop({ x: 300, y: 100, width: 80, height: 80 }, 1, bounds)).toEqual({ x: 100, y: 0, width: 300, height: 300 });
    expect(shapeCrop({ x: 150, y: 100, width: 100, height: 100 }, 1, bounds)).toEqual({ x: 50, y: 0, width: 300, height: 300 });
    // A tall shape on a wide picture.
    expect(shapeCrop({ x: 0, y: 0, width: 400, height: 300 }, 3 / 4, bounds)).toEqual({ x: 87.5, y: 0, width: 225, height: 300 });
    // A wide shape near the bottom stays inside the picture.
    expect(shapeCrop({ x: 0, y: 250, width: 100, height: 50 }, 2, bounds)).toEqual({ x: 0, y: 100, width: 400, height: 200 });
  });

  it('takes an edit from outside only when it is one: a quarter turn, and a crop of whole pixels', () => {
    expect(parseImageEdit(null)).toBeNull();
    expect(parseImageEdit({ rotate: 90 })).toEqual({ rotate: 90 });
    expect(parseImageEdit({ rotate: 0, crop: { x: 1, y: 2, width: 3, height: 4 }, extra: true })).toEqual({
      rotate: 0,
      crop: { x: 1, y: 2, width: 3, height: 4 }
    });
    for (const bad of [
      undefined,
      'edit',
      { rotate: 45 },
      { rotate: 90, crop: null },
      { rotate: 90, crop: { x: 1.5, y: 0, width: 3, height: 4 } },
      { rotate: 90, crop: { x: -1, y: 0, width: 3, height: 4 } },
      { rotate: 90, crop: { x: 0, y: 0, width: 3 } }
    ])
      expect(parseImageEdit(bad), JSON.stringify(bad)).toBeUndefined();
  });

  describe('dragging', () => {
    const bounds = { width: 400, height: 300 };
    const start: CropRect = { x: 100, y: 100, width: 100, height: 100 };

    it('moves the crop without leaving the picture', () => {
      expect(dragRect(start, 'move', 50, -20, bounds, null)).toEqual({ x: 150, y: 80, width: 100, height: 100 });
      expect(dragRect({ x: 10, y: 10, width: 120, height: 60 }, 'move', 500, 500, bounds, null)).toEqual({
        x: 280,
        y: 240,
        width: 120,
        height: 60
      });
      expect(dragRect(start, 'move', 1000, 1000, bounds, null)).toEqual({ x: 300, y: 200, width: 100, height: 100 });
      expect(dragRect(start, 'move', -1000, -1000, bounds, null)).toEqual({ x: 0, y: 0, width: 100, height: 100 });
    });

    it('moves only the dragged edge, never past the picture or below the smallest crop', () => {
      expect(dragRect(start, 'e', 40, 999, bounds, null)).toEqual({ x: 100, y: 100, width: 140, height: 100 });
      expect(dragRect(start, 'w', -40, 0, bounds, null)).toEqual({ x: 60, y: 100, width: 140, height: 100 });
      expect(dragRect(start, 'w', -400, 0, bounds, null)).toEqual({ x: 0, y: 100, width: 200, height: 100 });
      expect(dragRect(start, 'n', 0, 500, bounds, null)).toEqual({ x: 100, y: 184, width: 100, height: 16 });
      expect(dragRect(start, 'n', 0, -500, bounds, null)).toEqual({ x: 100, y: 0, width: 100, height: 200 });
      expect(dragRect(start, 'e', -500, 0, bounds, null)).toEqual({ x: 100, y: 100, width: 16, height: 100 });
      expect(dragRect(start, 'se', 1000, 1000, bounds, null)).toEqual({ x: 100, y: 100, width: 300, height: 200 });
    });

    it('keeps a held shape from a corner, as far as the picture allows', () => {
      const wide = dragRect(start, 'se', 60, 10, bounds, 4 / 3);
      expect(wide.width / wide.height).toBeCloseTo(4 / 3);
      expect(wide).toMatchObject({ x: 100, y: 100, width: 160 });
      // Dragged far past the picture, the corner stops where the picture ends on the nearer side.
      const far = dragRect(start, 'se', 1000, 1000, bounds, 4 / 3);
      expect(far).toMatchObject({ x: 100, y: 100 });
      expect(far.width).toBeCloseTo(800 / 3);
      expect(far.height).toBeCloseTo(200);
      expect(roundRect(far, bounds)).toEqual({ x: 100, y: 100, width: 267, height: 200 });
      const nw = dragRect(start, 'nw', -1000, -1000, bounds, 1);
      expect(nw).toEqual({ x: 0, y: 0, width: 200, height: 200 });
      // Dragged inward along one side only, it shrinks, whichever side that is.
      expect(dragRect(start, 'se', -20, 0, bounds, 1)).toEqual({ x: 100, y: 100, width: 80, height: 80 });
      expect(dragRect(start, 'se', 0, -30, bounds, 1)).toEqual({ x: 100, y: 100, width: 70, height: 70 });
      expect(dragRect(start, 'nw', 20, 0, bounds, 1)).toEqual({ x: 120, y: 120, width: 80, height: 80 });
      expect(dragRect(start, 'ne', 0, 30, bounds, 1)).toEqual({ x: 100, y: 130, width: 70, height: 70 });
      // Never below the smallest crop, in that shape.
      expect(dragRect(start, 'se', -500, -500, bounds, 2)).toEqual({ x: 100, y: 100, width: 32, height: 16 });
      expect(cropHandles(1)).toEqual(['nw', 'ne', 'sw', 'se']);
      expect(cropHandles(null)).toHaveLength(8);
    });
  });
});

describe('an edit carried over to a new picture (#4640)', () => {
  const from = { width: 4000, height: 3000 };
  it('keeps a turn on any picture, and a crop on one of the same size as it is', () => {
    expect(fitEdit({ rotate: 90 }, from, { width: 17, height: 900 })).toEqual({ edit: { rotate: 90 } });
    expect(fitEdit({ rotate: 270 }, from, { width: 17, height: 900 })).toEqual({ edit: { rotate: 270 } });
    const crop = { rotate: 0 as const, crop: { x: 100, y: 200, width: 1600, height: 900 } };
    expect(fitEdit(crop, from, from)).toEqual({ edit: crop });
  });

  it('scales a crop to a picture of the same shape, so it cuts the same part, turned or not', () => {
    const crop = { rotate: 0 as const, crop: { x: 100, y: 200, width: 1600, height: 900 } };
    expect(fitEdit(crop, from, { width: 2000, height: 1500 })).toEqual({
      edit: { rotate: 0, crop: { x: 50, y: 100, width: 800, height: 450 } }
    });
    // The crop is in the turned picture's pixels: 3000 × 4000, halved to 1500 × 2000.
    const turned = { rotate: 90 as const, crop: { x: 300, y: 1000, width: 1200, height: 2000 } };
    expect(fitEdit(turned, from, { width: 2000, height: 1500 })).toEqual({
      edit: { rotate: 90, crop: { x: 150, y: 500, width: 600, height: 1000 } }
    });
    // Below the unturned picture's height, inside the turned one's: the turned sizes are what it is held to.
    expect(fitEdit({ rotate: 90, crop: { x: 0, y: 3200, width: 1000, height: 600 } }, from, { width: 2000, height: 1500 })).toEqual({
      edit: { rotate: 90, crop: { x: 0, y: 1600, width: 500, height: 300 } }
    });
    // A side a pixel off from the exact scale (an export rounded down) is still the same shape, either way round, and
    // the crop's edges are rounded, not its corner and size.
    expect(fitEdit(crop, from, { width: 1333, height: 1000 })?.edit?.crop).toEqual({ x: 33, y: 67, width: 534, height: 300 });
    expect(
      fitEdit({ rotate: 0, crop: { x: 0, y: 0, width: 2000, height: 1001 } }, { width: 4000, height: 1001 }, { width: 2000, height: 501 })
    ).toEqual({
      edit: { rotate: 0, crop: { x: 0, y: 0, width: 1000, height: 501 } }
    });
    expect(
      fitEdit({ rotate: 0, crop: { x: 101, y: 0, width: 101, height: 300 } }, from, { width: 2000, height: 1500 })?.edit?.crop
    ).toEqual({
      x: 51,
      y: 0,
      width: 50,
      height: 150
    });
  });

  it('no longer fits a picture of another shape, or one so small the crop would be under the smallest crop', () => {
    const crop = { rotate: 0 as const, crop: { x: 100, y: 200, width: 1600, height: 900 } };
    expect(fitEdit(crop, from, { width: 3000, height: 3000 })).toBeNull();
    expect(fitEdit(crop, from, { width: 3000, height: 4000 })).toBeNull();
    expect(fitEdit({ rotate: 0, crop: { x: 0, y: 0, width: 200, height: 150 } }, from, { width: 40, height: 30 })).toBeNull();
    expect(fitEdit(crop, from, { width: 0, height: 0 })).toBeNull();
    // Only its height would fall under the smallest crop.
    expect(fitEdit({ rotate: 0, crop: { x: 0, y: 0, width: 4000, height: 100 } }, from, { width: 400, height: 300 })).toBeNull();
  });

  it('settles what it makes: a crop that covers the whole new picture is none', () => {
    expect(fitEdit({ rotate: 0, crop: { x: 0, y: 0, width: 4000, height: 3000 } }, from, { width: 800, height: 600 })).toEqual({
      edit: null
    });
    expect(fitEdit({ rotate: 180, crop: { x: 0, y: 0, width: 4000, height: 3000 } }, from, { width: 800, height: 600 })).toEqual({
      edit: { rotate: 180 }
    });
    expect(fitEdit({ rotate: 90, crop: { x: 0, y: 0, width: 3000, height: 4000 } }, from, { width: 2000, height: 1500 })).toEqual({
      edit: { rotate: 90 }
    });
  });
});
