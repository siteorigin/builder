import { describe, expect, it } from 'vitest';
import {
  areaNameError,
  canonicalGridAreas,
  gridAreaNames,
  gridAreaRectError,
  gridAreaRects,
  gridAreasError,
  parseGridAreas,
  serializeGridAreas,
  type GridAreaRect
} from '@shared/grid-areas';

const rect = (name: string, columnStart: number, columnEnd: number, rowStart: number, rowEnd: number): GridAreaRect => ({
  name,
  columnStart,
  columnEnd,
  rowStart,
  rowEnd
});

describe('named grid areas (#4599)', () => {
  it('reads a matrix into rectangles, in the order the names first appear', () => {
    expect(gridAreaRects('"hero hero" "side main"')).toEqual([
      rect('hero', 1, 2, 1, 1),
      rect('side', 1, 1, 2, 2),
      rect('main', 2, 2, 2, 2)
    ]);
    expect(gridAreaRects('"a . b" "a . b"')).toEqual([rect('a', 1, 1, 1, 2), rect('b', 3, 3, 1, 2)]);
    // A run of dots is one empty cell.
    expect(parseGridAreas('"a ... b"')).toEqual([['a', null, 'b']]);
    expect(gridAreaNames('"hero hero" "side main"')).toEqual(['hero', 'side', 'main']);
    expect(gridAreaNames('none')).toEqual([]);
    expect(gridAreaNames(12)).toEqual([]);
    expect(gridAreaNames('"a b a"')).toEqual([]);
  });

  it('refuses rows of different widths, regions that are not rectangles, and more than 12 tracks', () => {
    expect(parseGridAreas('"a b" "c"')).toMatch(/same number of cells/);
    expect(parseGridAreas('"a b a"')).toMatch(/"a" area is not a rectangle/);
    expect(parseGridAreas('"a a" "a b"')).toMatch(/not a rectangle/);
    expect(parseGridAreas('"a b" ""')).toMatch(/at least one cell/);
    expect(parseGridAreas(`"${Array(13).fill('.').join(' ')}"`)).toMatch(/at most 12 columns/);
    expect(parseGridAreas(Array(13).fill('"a"').join(' '))).toMatch(/at most 12 rows/);
    expect(parseGridAreas(Array(12).fill('"a"').join(' '))).not.toBeTypeOf('string');
    expect(parseGridAreas(`"${Array(12).fill('a').join(' ')}"`)).not.toBeTypeOf('string');
    // Names keep their case: CSS reads Hero and hero as two areas.
    expect(gridAreaNames('"Hero hero"')).toEqual(['Hero', 'hero']);
    expect(parseGridAreas("'a'")).toMatch(/double quotes/);
    expect(parseGridAreas('"a" b')).toMatch(/double quotes/);
  });

  it('takes only names CSS reads as an area: no dots, keywords or other characters', () => {
    for (const ok of ['hero', 'main-2', '_side', '-intro', 'Hero']) expect(areaNameError(ok), ok).toBeNull();
    expect(areaNameError('')).toMatch(/name/);
    expect(areaNameError('a.b')).toMatch(/dot/);
    expect(areaNameError('2col')).toMatch(/not an area name/);
    expect(areaNameError('--x')).toMatch(/not an area name/);
    expect(areaNameError('a/b')).toMatch(/not an area name/);
    for (const word of ['auto', 'span', 'none', 'INHERIT', 'default', 'revert-layer']) expect(areaNameError(word), word).toMatch(/keyword/);
  });

  it('checks a placement against the other areas before it can be written', () => {
    const others = [rect('hero', 1, 2, 1, 1)];
    expect(gridAreaRectError(rect('side', 1, 1, 2, 2), others)).toBeNull();
    expect(gridAreaRectError(rect('hero', 1, 1, 2, 2), others)).toMatch(/already called "hero"/);
    expect(gridAreaRectError(rect('side', 2, 1, 2, 2), others)).toMatch(/Column end cannot come before Column start/);
    expect(gridAreaRectError(rect('side', 1, 1, 3, 2), others)).toMatch(/Row end cannot come before Row start/);
    expect(gridAreaRectError(rect('side', 2, 3, 1, 2), others)).toMatch(/shares cells with the "hero" area/);
    expect(gridAreaRectError(rect('side', 0, 1, 2, 2), others)).toMatch(/Column start must be a whole number from 1 to 12/);
    expect(gridAreaRectError(rect('side', 1, 13, 2, 2), others)).toMatch(/Column end must be/);
    expect(gridAreaRectError(rect('side', 1, NaN, 2, 2), others)).toMatch(/Column end must be/);
    expect(gridAreaRectError(rect('side', 1, 1, 2, 2.5), others)).toMatch(/Row end must be a whole number/);
    expect(gridAreaRectError(rect('side', 1, 1, 13, 13), others)).toMatch(/Row start must be/);
    expect(gridAreaRectError(rect('a.b', 1, 1, 2, 2), others)).toMatch(/dot/);
    expect(gridAreasError([rect('a', 1, 1, 1, 1), rect('b', 1, 1, 1, 1)])).toMatch(/^b: .*shares cells/);
  });

  it('writes areas as a matrix as wide and tall as they reach, and reads it back the same', () => {
    const areas = [rect('hero', 1, 3, 1, 1), rect('side', 1, 1, 2, 3), rect('main', 2, 3, 2, 3)];
    const text = serializeGridAreas(areas)!;
    expect(text).toBe('"hero hero hero" "side main main" "side main main"');
    expect(gridAreaRects(text)).toEqual(areas);
    expect(serializeGridAreas([rect('a', 2, 2, 2, 2)])).toBe('". ." ". a"');
    // As wide as the furthest column end, as tall as the furthest row end.
    expect(serializeGridAreas([rect('a', 1, 3, 1, 1), rect('b', 1, 1, 2, 2)])).toBe('"a a a" "b . ."');
    expect(serializeGridAreas([])).toBeNull();
    expect(serializeGridAreas([rect('a', 1, 2, 1, 1), rect('b', 2, 2, 1, 1)])).toBeNull();
  });

  it('spells a matrix one way, whatever spaces and dots it was written with', () => {
    expect(canonicalGridAreas('  "a   ...  b"\n\t"a . b" ')).toBe('"a . b" "a . b"');
    expect(canonicalGridAreas('none')).toBe('none');
    // A row of empty cells is a row of the grid, and stays.
    expect(canonicalGridAreas('"a" "."')).toBe('"a" "."');
    expect(canonicalGridAreas('"a b a"')).toBeNull();
  });
});
