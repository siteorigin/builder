/** Keeping the canvas's outlines and the hovered element's name off the site's header (#1315). */
import { describe, expect, it } from 'vitest';
import { headerArea, headerClip, inHeader, shownTop, tagBeside, tagInside, tagPlace } from '../../src/renderer/src/lib/header-clip';

const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height });
/** A sticky header across a 1000px page, 80px tall, at the window's top. */
const HEADER = box(0, 0, 1000, 80);

describe('the headers’ area', () => {
  it('covers two overlapping header boxes once, so the clip leaves out their shared part too', () => {
    expect(headerArea([box(0, 0, 1000, 80), box(0, 60, 400, 40)])).toEqual([
      box(0, 0, 1000, 60),
      box(0, 60, 1000, 20),
      box(0, 80, 400, 20)
    ]);
    expect(headerArea([box(0, 0, 100, 10), box(50, 0, 100, 10), box(300, 0, 10, 10)])).toEqual([box(0, 0, 150, 10), box(300, 0, 10, 10)]);
    expect(headerArea([box(0, 0, 0, 10)])).toEqual([]);
    // Given in any order, between pixels.
    expect(headerArea([box(300, 0, 10, 10.25), box(50, 0, 100, 10.25), box(0, 0, 100, 10.25)])).toEqual([
      box(0, 0, 150, 10.25),
      box(300, 0, 10, 10.25)
    ]);
  });

  it('cuts the header out of a box’s clip, in the box’s own pixels, and clips nothing without one', () => {
    expect(headerClip([HEADER], { left: 40, top: -30 })).toBe(
      'path(evenodd, "M-100960 -100960H100960V100960H-100960ZM-40 30H960V110H-40Z")'
    );
    expect(headerClip([box(0, 0, 1000, 80.25)])).toBe('path(evenodd, "M-101000 -101000H101000V101000H-101000ZM0 0H1000V80.25H0Z")');
    expect(headerClip([])).toBeUndefined();
  });

  it('keeps the plane past a header far down a long page, so the header is still left out', () => {
    expect(headerClip([HEADER], { left: 0, top: -150000 })).toBe(
      'path(evenodd, "M-250080 -250080H250080V250080H-250080ZM0 150000H1000V150080H0Z")'
    );
  });

  it('knows the header’s own elements, at any depth of placement, from the page’s', () => {
    expect(inHeader('shell:header')).toBe(true);
    expect(inHeader('shell:header|logo|x')).toBe(true);
    expect(inHeader('shell:footer')).toBe(false);
    expect(inHeader('shell:header-extra')).toBe(false);
    expect(inHeader('page:home')).toBe(false);
    expect(inHeader(null)).toBe(false);
  });
});

describe('the part of an element that shows', () => {
  it('starts below a header its top has scrolled under, and below one stacked right under that', () => {
    expect(shownTop(box(40, -30, 600, 400), [HEADER])).toBe(80);
    expect(shownTop(box(40, -30, 600, 400), [HEADER, box(0, 80, 1000, 30)])).toBe(110);
    expect(shownTop(box(40, 120, 600, 400), [HEADER])).toBe(120);
    expect(shownTop(box(40, -30, 600, 400), [])).toBe(0);
    // A header beside it, not across it, takes nothing.
    expect(shownTop(box(600, -30, 300, 400), [box(0, 0, 500, 80)])).toBe(0);
  });
});

describe('where the hovered element’s name goes', () => {
  it('is where it always was with no header in the way', () => {
    // Its top in view: the name hangs from the box's top edge, on its 1px-inset keyline.
    expect(tagPlace(box(40, 100, 600, 400), true, [])).toEqual({ at: 'inside', top: 1 });
    expect(tagPlace(box(40, -50, 600, 400), true, [])).toEqual({ at: 'inside', top: 54 });
    expect(tagPlace(box(40, 100, 200, 30), false, [])).toEqual({ at: 'above' });
    expect(tagPlace(box(40, 10, 200, 30), false, [])).toEqual({ at: 'below' });
    expect(tagPlace(box(40, -50, 600, 70), true, [])).toBeNull();
    // At the edges: just room above, exactly 30px of a tall box showing, a divider with no height.
    expect(tagPlace(box(40, 24, 200, 30), false, [])).toEqual({ at: 'above' });
    expect(tagPlace(box(40, 23, 200, 30), false, [])).toEqual({ at: 'below' });
    expect(tagPlace(box(40, -50, 600, 80), true, [])).toBeNull();
    expect(tagPlace(box(40, -50, 600, 81), true, [])).toEqual({ at: 'inside', top: 54 });
    expect(tagPlace(box(40, 50, 600, 0), false, [])).toEqual({ at: 'above' });
    expect(tagPlace(box(40, -5, 600, 5), false, [])).toBeNull();
  });

  it('keeps a tall container’s name below the header its top has scrolled under', () => {
    expect(tagPlace(box(40, -30, 600, 400), true, [HEADER])).toEqual({ at: 'inside', top: 114 });
    // Too little of it shows below the header: no name.
    expect(tagPlace(box(40, -30, 600, 130), true, [HEADER])).toBeNull();
  });

  it('puts a short element’s name below it when above would be on the header, and inside when neither side is clear', () => {
    // The heading starts just below the header: above it the name would cover the header's foot.
    expect(tagPlace(box(40, 90, 300, 40), false, [HEADER])).toEqual({ at: 'below' });
    // A heading with a second header right under it: inside, below the header.
    expect(tagPlace(box(40, 60, 300, 60), false, [HEADER, box(0, 120, 1000, 40)])).toEqual({ at: 'inside', top: 24 });
    // Neither side clear and too little showing inside: none.
    expect(tagPlace(box(40, 60, 300, 30), false, [HEADER, box(0, 90, 1000, 40)])).toBeNull();
    // Wholly under the header: none.
    expect(tagPlace(box(40, 20, 300, 40), false, [HEADER])).toBeNull();
  });

  it('looks for a header across the name, which can be wider than its element', () => {
    // A 40px icon beside a header that ends at x 100: the name, wider, reaches it.
    expect(tagPlace(box(60, 100, 40, 30), false, [box(100, 0, 500, 90)])).toEqual({ at: 'below' });
    // The name is taken to be 220px wide: it reaches a header starting at x 270, not one at x 290.
    expect(tagPlace(box(60, 100, 40, 30), false, [box(270, 0, 500, 90)])).toEqual({ at: 'below' });
    expect(tagPlace(box(60, 100, 40, 30), false, [box(290, 0, 500, 90)])).toEqual({ at: 'above' });
    // Anchored right, the name runs left from the element's right edge, away from a header past it.
    expect(tagPlace(box(860, 100, 40, 30), false, [box(0, 0, 800, 90)], true)).toEqual({ at: 'below' });
    expect(tagPlace(box(860, 100, 40, 30), false, [box(0, 0, 660, 90)], true)).toEqual({ at: 'above' });
  });
});

describe('a name outside its element keeps off what is around it (#4940)', () => {
  const FRAME = { width: 1000, height: 700 };
  /** A wide heading with a short line of text right above it, from its left edge. */
  const heading = box(40, 200, 300, 90);
  const eyebrow = box(46, 188, 100, 10);
  const above = { at: 'above', right: false } as const;

  it('stays where it was with nothing under it, or only touching it', () => {
    expect(tagBeside(heading, 80, above, FRAME, [], [])).toEqual(above);
    // Ends where the name starts, 18px above the heading.
    expect(tagBeside(heading, 80, above, FRAME, [], [box(46, 172, 100, 10)])).toEqual(above);
  });

  it('moves to the other end of the edge, then to the other side', () => {
    expect(tagBeside(heading, 80, above, FRAME, [], [eyebrow])).toEqual({ at: 'above', right: true });
    const across = box(40, 188, 300, 10);
    expect(tagBeside(heading, 80, above, FRAME, [], [across])).toEqual({ at: 'below', right: false });
    expect(tagBeside(heading, 80, above, FRAME, [], [across, box(46, 292, 100, 10)])).toEqual({ at: 'below', right: true });
    // And back above, from a name that had to stand below.
    expect(tagBeside(heading, 80, { at: 'below', right: false }, FRAME, [], [box(40, 292, 300, 10)])).toEqual(above);
  });

  it('stays where it was when every side covers something', () => {
    expect(tagBeside(heading, 80, above, FRAME, [], [box(40, 188, 300, 10), box(40, 292, 300, 10)])).toEqual(above);
  });

  it('never moves onto a header, off the page, or above an element at the page’s top', () => {
    // A header across the heading's right end above it, and across its foot.
    expect(tagBeside(heading, 80, above, FRAME, [box(250, 100, 200, 100)], [eyebrow])).toEqual({ at: 'below', right: false });
    // No room below in a page that ends at the heading's foot.
    const short = { width: 1000, height: 292 };
    expect(tagBeside(heading, 80, above, short, [], [box(40, 188, 300, 10)])).toEqual(above);
    // A narrow element at the page's left: anchored to its right, the name would run off the page.
    expect(tagBeside(box(4, 200, 30, 20), 80, above, FRAME, [], [box(40, 188, 60, 10)])).toEqual({ at: 'below', right: false });
    // At the page's top there is no above.
    const top = box(40, 10, 300, 40);
    expect(tagBeside(top, 80, { at: 'below', right: false }, FRAME, [], [box(40, 52, 300, 10)])).toEqual({ at: 'below', right: false });
  });

  it('reckons the name no wider than the side leaves it, and keeps it from under an Add button', () => {
    // A 220px name on a 120px element: anchored to its right it is drawn 158px wide, from the page's left edge on.
    const narrow = box(40, 200, 120, 40);
    const beyond = box(170, 188, 100, 10);
    expect(tagBeside(narrow, 220, above, FRAME, [], [beyond])).toEqual({ at: 'above', right: true });
    // A shorter name covers nothing where it is.
    expect(tagBeside(narrow, 80, above, FRAME, [], [beyond])).toEqual(above);
    // An Add button at the other end sends it below instead.
    const add = box(310, 185, 22, 22);
    expect(tagBeside(heading, 80, above, FRAME, [], [eyebrow], [add])).toEqual({ at: 'below', right: false });
    // A button alone moves nothing.
    expect(tagBeside(heading, 80, above, FRAME, [], [], [box(46, 185, 22, 22)])).toEqual(above);
  });
});

describe('a name inside a tall container keeps off its own words and pictures', () => {
  const VIEW = { width: 1000, height: 600 };
  /** A hero filling the view, its heading starting 12px in at its top left. */
  const hero = box(0, 0, 1000, 600);
  const corner = { top: 1, right: false };

  it('keeps its corner while nothing of the container is under it', () => {
    expect(tagInside(hero, 100, corner, VIEW, [], [box(200, 200, 400, 40)])).toEqual(corner);
  });

  it('moves to the other top corner, then to the foot, past the container’s own text', () => {
    const heading = box(12, 8, 500, 40);
    expect(tagInside(hero, 100, corner, VIEW, [], [heading])).toEqual({ top: 1, right: true });
    // A heading across the whole top sends it to the foot of what shows.
    const wide = box(0, 8, 1000, 40);
    expect(tagInside(hero, 100, corner, VIEW, [], [wide])).toEqual({ top: 600 - 20 - 4, right: false });
  });

  it('gives no name where every corner covers something, so the outline stands alone', () => {
    const top = box(0, 8, 1000, 40);
    const foot = box(0, 560, 1000, 40);
    expect(tagInside(hero, 100, corner, VIEW, [], [top, foot])).toBeNull();
  });
});
