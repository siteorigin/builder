/**
 * Where the canvas draws its edge Add (+) buttons, kept off the site's header (#1141): the first section's top edge
 * meets the header, and a header that stays in view has other sections pass under it.
 */
import { describe, expect, it } from 'vitest';
import { placeAdd, placeAdds, underHeader, type AddBox } from '../../src/renderer/src/lib/add-place';

const frame = { width: 800, height: 600 };
const header: AddBox = { left: 0, top: 0, width: 800, height: 60 };
/** The button's 32px square target, clear of a box. */
const clear = (at: { left: number; top: number }, r: AddBox) =>
  at.left + 16 <= r.left || at.left - 16 >= r.left + r.width || at.top + 16 <= r.top || at.top - 16 >= r.top + r.height;
const section = (top: number, height = 400): AddBox => ({ left: 0, top, width: 800, height });

describe('an edge Add button and the site header (#1141)', () => {
  it('hangs below the header for the first section, whose top edge meets it', () => {
    const at = placeAdd('before', section(60), frame, false, [header])!;
    expect(at).toEqual({ left: 600, top: 79 });
    expect(clear(at, header)).toBe(true);
  });

  it('stays on its edge with no header, or one it does not reach', () => {
    expect(placeAdd('before', section(60), frame)).toEqual({ left: 600, top: 60 });
    expect(placeAdd('before', section(200), frame, false, [header])).toEqual({ left: 600, top: 200 });
    expect(placeAdd('before', section(60), frame, false, [{ left: 0, top: 0, width: 400, height: 60 }])).toEqual({ left: 600, top: 60 });
    // Scrolled away with the page.
    expect(placeAdd('before', section(5), frame, false, [{ left: 0, top: -115, width: 800, height: 60 }])).toEqual({ left: 600, top: 14 });
  });

  it('keeps below the header for a section scrolled under it, while the section shows past it', () => {
    expect(placeAdd('before', section(10), frame, false, [header])).toEqual({ left: 600, top: 79 });
    // A header laid over the top of the first section.
    expect(placeAdd('before', section(0), frame, false, [header])).toEqual({ left: 600, top: 79 });
  });

  it('is not drawn for an edge under the header with nothing of its section to move onto', () => {
    expect(placeAdd('before', section(10, 40), frame, false, [header])).toBeNull();
    expect(placeAdd('after', section(-360), frame, false, [header])).toBeNull();
  });

  it('keeps both buttons of a shallow first section, whose edges show', () => {
    expect(placeAdd('before', section(60, 14), frame, false, [header])).toEqual({ left: 600, top: 79 });
    expect(placeAdd('after', section(60, 14), frame, false, [header])).toEqual({ left: 600, top: 79 });
  });

  it('goes above a header at the foot of the window', () => {
    const foot = { left: 0, top: 540, width: 800, height: 60 };
    expect(placeAdd('after', section(130, 400), frame, false, [foot])).toEqual({ left: 600, top: 521 });
    expect(placeAdd('before', section(590, 200), frame, false, [foot])).toBeNull();
  });

  it('keeps an offset, narrow section’s button on that section, and one beside a header on its edge', () => {
    expect(placeAdd('before', { left: 100, top: 60, width: 200, height: 300 }, frame, false, [header])).toEqual({ left: 258, top: 79 });
    expect(placeAdd('before', section(60), frame, false, [{ left: 700, top: 0, width: 100, height: 60 }])).toEqual({ left: 600, top: 60 });
  });

  it('goes past a second header right under the first', () => {
    expect(
      placeAdd('before', section(20), frame, false, [
        { ...header, height: 50 },
        { ...header, top: 50, height: 50 }
      ])
    ).toEqual({ left: 600, top: 119 });
  });

  // 125% display scaling puts boxes between pixels: 111.2 + 19 - 19 comes out just under 111.2.
  it('settles below a header whose foot falls between pixels, and counts that spot clear', () => {
    const scaled = { ...header, height: 111.2 };
    const at = placeAdd('before', section(111.2), frame, false, [scaled])!;
    expect(at.top).toBeCloseTo(130.2);
    const both = placeAdds(
      [
        { key: 'a', side: 'before' as const, box: section(111.2, 14) },
        { key: 'b', side: 'after' as const, box: section(111.2, 14) }
      ],
      frame,
      [scaled]
    );
    expect(both.map((b) => b.at.left)).toEqual([600, 566]);
  });

  it('draws neither edge of a section wholly under the header, nor an edge scrolled out of view', () => {
    expect(placeAdd('after', section(44, 15), frame, false, [header])).toBeNull();
    expect(placeAdd('before', section(-30), frame, false, [header])).toBeNull();
  });
});

describe('a container’s own Add button and the site header (#5224)', () => {
  const foot: AddBox = { left: 0, top: 540, width: 800, height: 60 };

  it('stays in its corner with no header in the way', () => {
    expect(placeAdd('inside', section(100, 300), frame, false, [header])).toEqual({ left: 776, top: 376 });
    expect(placeAdd('inside', section(-390, 400), frame)).toEqual({ left: 776, top: 14 });
  });

  it('moves below the header while the container shows room for it there', () => {
    // Its corner scrolled under the header, with 38px of the container showing below it.
    const at = placeAdd('inside', section(-302, 400), frame, false, [header])!;
    expect(at).toEqual({ left: 776, top: 79 });
    expect(clear(at, header)).toBe(true);
  });

  it('is not drawn on the header once the container shows no room for it below', () => {
    expect(placeAdd('inside', section(-303, 400), frame, false, [header])).toBeNull();
    // Pinned to the page's top edge without a header: on it with one.
    expect(placeAdd('inside', section(-390, 400), frame, false, [header])).toBeNull();
    // A container under the header's foot.
    expect(placeAdd('inside', section(0, 80), frame, false, [header])).toBeNull();
  });

  it('goes past a second header right under the first', () => {
    const stacked = [
      { ...header, height: 50 },
      { ...header, top: 50, height: 50 }
    ];
    expect(placeAdd('inside', section(-262, 400), frame, false, stacked)).toEqual({ left: 776, top: 119 });
    expect(placeAdd('inside', section(-263, 400), frame, false, stacked)).toBeNull();
  });

  it('goes above a header at the foot of the window', () => {
    expect(placeAdd('inside', section(200, 400), frame, false, [foot])).toEqual({ left: 776, top: 521 });
  });

  it('moves a short container’s button, hung below it, off the header onto the container', () => {
    const short = { left: 100, top: 470, width: 200, height: 54 };
    expect(placeAdd('inside', short, frame)).toEqual({ left: 313.5, top: 537.5 });
    expect(placeAdd('inside', short, frame, false, [foot])).toEqual({ left: 313.5, top: 505 });
  });

  it('hides a short container’s button, hung clear of the header, once the header leaves too little of it showing', () => {
    const short = (top: number) => ({ left: 0, top, width: 800, height: 50 });
    // 10px of it shows below the header: its button would hang from that sliver.
    expect(placeAdd('inside', short(20), frame)).toEqual({ left: 776, top: 83.5 });
    expect(placeAdd('inside', short(20), frame, false, [header])).toBeNull();
    // 37px shows: still too little; 38px: room for it.
    expect(placeAdd('inside', short(47), frame, false, [header])).toBeNull();
    expect(placeAdd('inside', short(48), frame, false, [header])).toEqual({ left: 776, top: 111.5 });
    // Its foot under the header.
    expect(placeAdd('inside', short(5), frame, false, [header])).toBeNull();
    // Under a header at the foot of the window, and under two stacked at the top.
    expect(placeAdd('inside', short(530), frame, false, [{ ...header, top: 540 }])).toBeNull();
    const stacked = [
      { ...header, height: 50 },
      { ...header, top: 50, height: 50 }
    ];
    expect(placeAdd('inside', short(70), frame, false, stacked)).toBeNull();
    // The same two listed lower first, a narrow container starting under the upper: its top is taken off twice,
    // leaving 37px, and its button hung beside it is not drawn.
    expect(placeAdd('inside', { left: 0, top: 30, width: 40, height: 107 }, frame, false, [...stacked].reverse())).toBeNull();
    expect(placeAdd('inside', { left: 0, top: 30, width: 40, height: 108 }, frame, false, [...stacked].reverse())).toEqual({
      left: 53.5,
      top: 151.5
    });
  });

  it('keeps a short container’s button hung beside it when a header beside the container leaves it all showing', () => {
    const row = { left: 100, top: 20, width: 200, height: 50 };
    expect(placeAdd('inside', row, frame, false, [{ left: 301, top: 0, width: 499, height: 60 }])).toEqual({ left: 313.5, top: 83.5 });
    expect(placeAdd('inside', row, frame, true, [{ left: 0, top: 0, width: 99, height: 60 }])).toEqual({ left: 86.5, top: 83.5 });
    // A header over the container itself still hides it.
    expect(placeAdd('inside', row, frame, false, [{ left: 280, top: 0, width: 520, height: 60 }])).toBeNull();
  });

  it('keeps one beside a header it does not reach', () => {
    expect(placeAdd('inside', section(-390, 400), frame, false, [{ ...header, width: 400 }])).toEqual({ left: 776, top: 14 });
    // Right to left, its corner is the leading one, clear of a header over the other half.
    const right = { ...header, left: 400, width: 400 };
    expect(placeAdd('inside', section(-390, 400), frame, true, [right])).toEqual({ left: 24, top: 14 });
    expect(placeAdd('inside', section(-390, 400), frame, false, [right])).toBeNull();
  });

  it('stays on the header for a container of the header’s own, given no header to keep off', () => {
    const placed = placeAdds([{ key: 'a', side: 'inside' as const, box: section(0, 60), headers: [] }], frame, [header]);
    expect(placed.map((b) => b.at)).toEqual([{ left: 776, top: 36 }]);
    expect(placeAdds([{ key: 'a', side: 'inside' as const, box: section(0, 60) }], frame, [header])).toEqual([]);
    // A button's own headers stand in for the page's either way.
    expect(placeAdds([{ key: 'a', side: 'inside' as const, box: section(0, 60), headers: [header] }], frame, [])).toEqual([]);
  });
});

describe('the Add buttons the canvas draws', () => {
  const edge = (key: string, side: 'before' | 'after', box: AddBox) => ({ key, side, box });
  const shallow = [edge('a', 'before', section(60, 14)), edge('b', 'after', section(60, 14))];
  const lefts = (headers: AddBox[], width = 800) => placeAdds(shallow, { ...frame, width }, headers).map((b) => b.at);

  it('steps one of two on the same spot along, and leaves two apart alone', () => {
    expect(lefts([header])).toEqual([
      { left: 600, top: 79 },
      { left: 566, top: 79 }
    ]);
    expect(placeAdds([edge('a', 'before', section(100)), edge('b', 'after', section(100, 300))], frame, []).map((b) => b.at.left)).toEqual([
      600, 600
    ]);
  });

  it('never steps one onto a header', () => {
    const behind = { left: 400, top: 40, width: 170, height: 60 };
    expect(lefts([behind]).map((at) => at.left)).toEqual([600, 634]);
    expect(lefts([behind, { left: 630, top: 40, width: 100, height: 60 }]).map((at) => at.left)).toEqual([600, 600]);
  });

  it('gives a gap to the second candidate when the first has no place, and holds the open one where it was', () => {
    const gap = [edge('g', 'after', section(-340)), edge('g', 'before', section(60))];
    expect(placeAdds(gap, frame, [header]).map((b) => b.side)).toEqual(['before']);
    expect(placeAdds([shallow[0]], frame, [header], { left: 5, top: 6 })[0].at).toEqual({ left: 5, top: 6 });
  });

  it('leaves out the line of an edge scrolled under the header, and keeps one clear of it', () => {
    expect(underHeader(60, section(60), [header])).toBe(false);
    expect(underHeader(59, section(59), [header])).toBe(false);
    expect(underHeader(10, section(10), [header])).toBe(true);
    expect(underHeader(0, section(0), [header])).toBe(true);
    expect(underHeader(10, section(10), [{ ...header, top: 40 }])).toBe(false);
    expect(underHeader(10, { left: 500, top: 10, width: 100, height: 40 }, [{ ...header, width: 400 }])).toBe(false);
  });
});
