import { describe, expect, it } from 'vitest';
import { changes, partChangeCounts } from '../../src/renderer/src/panels/inspector/styling';

describe('partChangeCounts', () => {
  const overrides = {
    root: { base: { background: 'x', color: 'y' }, hover: { color: 'z' } },
    container: {},
    other: undefined
  } as never;

  it('counts every part that carries changes, whichever part is being edited', () => {
    const counts = partChangeCounts(['root', 'container', 'other'], overrides);
    expect(counts).toEqual({ root: 3 });
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(3);
  });

  it('sums across parts and ignores parts without overrides', () => {
    const counts = partChangeCounts(['root', 'container'], { root: { base: { a: 1 } }, container: { base: { b: 1, c: 2 } } } as never);
    expect(counts).toEqual({ root: 1, container: 2 });
    expect(changes(1)).toBe('1 change');
  });

  it('is empty with no overrides', () => {
    expect(partChangeCounts(['root'], undefined)).toEqual({});
  });
});
