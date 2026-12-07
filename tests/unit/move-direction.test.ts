import { describe, expect, it } from 'vitest';
import { moveAxis, moveWords } from '../../src/renderer/src/panels/canvas/move-direction';

const box = (x: number, y: number, width = 100, height = 40) => ({ x, y, width, height });

describe('canvas move direction (#4073)', () => {
  it('is vertical for siblings that stack', () => {
    expect(moveAxis([box(0, 0), box(0, 50), box(0, 100)], 1)).toBe('vertical');
  });

  it('is left to right for siblings side by side, earlier ones on the left', () => {
    expect(moveAxis([box(0, 0), box(110, 0), box(220, 0)], 1)).toBe('ltr');
    // The first one looks at the one after it.
    expect(moveAxis([box(0, 0), box(110, 0)], 0)).toBe('ltr');
  });

  it('is mirrored where earlier siblings sit on the right (a right-to-left site)', () => {
    expect(moveAxis([box(220, 0), box(110, 0), box(0, 0)], 1)).toBe('rtl');
    expect(moveAxis([box(110, 0), box(0, 0)], 0)).toBe('rtl');
  });

  it('keeps up and down when the sibling a move swaps with is hidden at this width', () => {
    expect(moveAxis([box(0, 0), null, box(110, 0)], 2)).toBe('vertical');
    expect(moveAxis([box(0, 0), null, box(110, 0)], 0)).toBe('vertical');
    expect(moveAxis([null, box(0, 0)], 1)).toBe('vertical');
  });

  it('needs both neighbours to agree', () => {
    expect(moveAxis([box(0, 0), box(110, 0), box(0, 50)], 1)).toBe('vertical');
    expect(moveAxis([box(0, 0), box(110, 0), box(60, 0)], 1)).toBe('vertical');
  });

  it('is vertical when nothing was measured', () => {
    expect(moveAxis([null, null], 0)).toBe('vertical');
  });

  it('names the commands for the way they go', () => {
    expect(moveWords('vertical', -1)).toEqual({ label: 'Move up', arrow: 'up' });
    expect(moveWords('vertical', 1)).toEqual({ label: 'Move down', arrow: 'down' });
    expect(moveWords('ltr', -1)).toEqual({ label: 'Move left', arrow: 'left' });
    expect(moveWords('ltr', 1)).toEqual({ label: 'Move right', arrow: 'right' });
    expect(moveWords('rtl', -1)).toEqual({ label: 'Move right', arrow: 'right' });
    expect(moveWords('rtl', 1)).toEqual({ label: 'Move left', arrow: 'left' });
  });
});
