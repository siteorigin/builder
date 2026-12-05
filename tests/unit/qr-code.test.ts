import { describe, expect, it } from 'vitest';
import { encode } from 'uqr';
import { qrPath } from '../../src/renderer/src/components/QrCode';

/** The modules a path from qrPath fills, read back off its rectangles. */
function filled(d: string, size: number): boolean[][] {
  const grid = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  for (const [, x, y, w] of d.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) for (let i = 0; i < Number(w); i++) grid[Number(y)][Number(x) + i] = true;
  return grid;
}

describe('qrPath (#3526)', () => {
  const url = 'https://books-a1b2c3.netlify.app/';

  it('draws exactly the dark modules of the code, with a four-module quiet zone', () => {
    const { size, d } = qrPath(url);
    const want = encode(url, { ecc: 'M', border: 4 });
    expect(size).toBe(want.size);
    expect(filled(d, size)).toEqual(want.data);
    // Nothing in the quiet zone.
    const grid = filled(d, size);
    for (let i = 0; i < size; i++) for (const j of [0, 1, 2, 3, size - 4, size - 3, size - 2, size - 1]) expect(grid[i][j] || grid[j][i]).toBe(false);
    // The top-left finder pattern starts just inside it: a dark 7×7 ring.
    for (let i = 0; i < 7; i++) {
      expect(grid[4][4 + i]).toBe(true);
      expect(grid[10][4 + i]).toBe(true);
      expect(grid[4 + i][4]).toBe(true);
    }
    expect(grid[5][5]).toBe(false);
  });

  it('draws a different code for a different address', () => {
    expect(qrPath('https://example.com/').d).not.toBe(qrPath(url).d);
  });
});
