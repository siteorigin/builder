import { describe, expect, it } from 'vitest';
import type { ProjectState, ResponsiveStyles } from '@shared/types';
import type { SpacingTarget } from '../../src/renderer/src/lib/spacing-drag';
import {
  clipBand,
  collapseEdge,
  collapseText,
  hintBand,
  hintCollapse,
  hintSides,
  hintText,
  isSpacingRow,
  shownSide,
  showSpacingHint,
  spacingHint,
  spacingHintVersion,
  subscribeSpacingHint,
  tagAt
} from '../../src/renderer/src/lib/spacing-hint';

const sides = (top: number, right: number, bottom: number, left: number) => ({ top, right, bottom, left });
const spacing = {
  padding: sides(10, 20, 30, 40),
  border: sides(1, 2, 3, 4),
  margin: sides(5, 6, -7, 8)
};
const box = { left: 100, top: 200, width: 300, height: 150 };

describe('Style panel spacing hints (#4512)', () => {
  it('names the physical sides each padding and margin row sets, flipped on a right-to-left box', () => {
    const at = (prop: string, rtl = false) => hintSides(prop, rtl).map((s) => `${s.box}-${s.side}`);
    expect(at('paddingBlock')).toEqual(['padding-top', 'padding-bottom']);
    expect(at('paddingInline')).toEqual(['padding-left', 'padding-right']);
    expect(at('paddingInlineStart')).toEqual(['padding-left']);
    expect(at('paddingInlineStart', true)).toEqual(['padding-right']);
    expect(at('marginInlineEnd')).toEqual(['margin-right']);
    expect(at('marginInlineEnd', true)).toEqual(['margin-left']);
    expect(at('marginBlockStart')).toEqual(['margin-top']);
    // A side shows its own value before its pair's.
    expect(hintSides('paddingBlock', false)[1].properties).toEqual(['paddingBlockEnd', 'paddingBlock']);
    expect(hintSides('marginBlockEnd', false)[0].properties).toEqual(['marginBlockEnd']);
    expect(hintSides('marginInlineStart', false)[0].properties).toEqual(['marginInlineStart', 'marginInline']);
    // Placement is margin-inline: auto, not a size.
    expect(isSpacingRow('marginInline')).toBe(false);
    expect(hintSides('marginInline', false)).toEqual([]);
    expect(isSpacingRow('gap')).toBe(false);
    expect(isSpacingRow('paddingBlockEnd')).toBe(true);
    // What Custom CSS could set each with.
    expect(hintSides('paddingInlineEnd', true)[0].css).toEqual(['padding', 'padding-inline', 'padding-inline-end']);
    expect(hintSides('marginBlockStart', false)[0].css).toEqual(['margin', 'margin-block', 'margin-block-start']);
  });

  it('names the style that wins on a side as the stylesheet cascades it, and none where it cannot tell', () => {
    const lg = { token: 'space.lg' };
    const sm = { token: 'space.sm' };
    const on = (styles: ResponsiveStyles): SpacingTarget =>
      ({
        owner: { kind: 'page', id: 'p' },
        nodeId: 'n',
        styles,
        offered: [],
        everyItem: false
      }) as unknown as SpacingTarget;
    const top = hintSides('paddingBlock', false)[0];
    const st = {} as ProjectState;
    // A side's own value for every size, beaten on desktop by the pair set there.
    const both = on({ base: { paddingBlockStart: lg }, desktop: { paddingBlock: sm } });
    expect(shownSide(st, both, 'desktop', top)).toEqual(sm);
    expect(shownSide(st, both, 'phone', top)).toEqual(lg);
    // In one rule the side wins over its pair.
    expect(shownSide(st, on({ base: { paddingBlock: sm, paddingBlockStart: lg } }), 'tablet', top)).toEqual(lg);
    expect(shownSide(st, on({ base: { paddingBlock: sm } }), 'tablet', top)).toEqual(sm);
    expect(shownSide(st, on({}), 'tablet', top)).toBeUndefined();
    // Custom CSS or a container width could set it instead: no style is named.
    expect(shownSide(st, on({ base: { paddingBlock: sm, customCss: 'padding-block-start: 32px' } }), 'tablet', top)).toBeUndefined();
    expect(shownSide(st, on({ base: { paddingBlock: sm }, 'cq-narrow': { paddingBlockStart: lg } }), 'tablet', top)).toBeUndefined();
    // Custom CSS in another size's rule still applies where that rule's own styles do not reach.
    expect(
      shownSide(
        st,
        on({ base: { paddingBlock: sm, customCss: 'padding-top: 1px; padding-block-start: 32px' }, desktop: { customCss: 'opacity: .5' } }),
        'desktop',
        top
      )
    ).toBeUndefined();
    // Placement centres it on desktop: the side's own style no longer sets it there.
    const left = hintSides('marginInlineStart', false)[0];
    const placed = on({ base: { marginInlineStart: lg }, desktop: { marginInline: 'auto' } });
    expect(shownSide(st, placed, 'desktop', left)).toBe('auto');
    expect(shownSide(st, placed, 'phone', left)).toEqual(lg);
    expect(hintText('auto', 120, [{ token: 'space.lg', label: 'Large' }])).toBe('120px');
    // Custom CSS on the other side leaves this one named.
    expect(shownSide(st, on({ base: { paddingBlock: sm, customCss: 'padding-block-end: 32px' } }), 'tablet', top)).toEqual(sm);
  });

  it('draws padding inside the border and margin outside the box, at the zoom shown', () => {
    const band = (prop: string, z = 1) => hintSides(prop, false).map((s) => hintBand(box, spacing, z, s));
    expect(band('paddingBlockStart')).toEqual([{ left: 104, top: 201, width: 294, height: 10 }]);
    expect(band('paddingBlockEnd')).toEqual([{ left: 104, top: 200 + 150 - 3 - 30, width: 294, height: 30 }]);
    expect(band('paddingInlineStart')).toEqual([{ left: 104, top: 201, width: 40, height: 146 }]);
    expect(band('paddingInlineEnd')).toEqual([{ left: 100 + 300 - 2 - 20, top: 201, width: 20, height: 146 }]);
    expect(band('marginBlockStart')).toEqual([{ left: 100, top: 195, width: 300, height: 5 }]);
    expect(band('marginInlineStart')).toEqual([{ left: 92, top: 200, width: 8, height: 150 }]);
    expect(band('marginInlineEnd')).toEqual([{ left: 400, top: 200, width: 6, height: 150 }]);
    // A negative margin pulls in over the box's own edge.
    expect(band('marginBlockEnd')).toEqual([{ left: 100, top: 343, width: 300, height: 7 }]);
    // Sizes are the page's pixels, drawn at the canvas's zoom.
    expect(band('paddingInlineStart', 0.5)).toEqual([{ left: 102, top: 200.5, width: 20, height: 148 }]);
  });

  it('keeps bands and their tags on what the canvas shows of the page', () => {
    const clip = { left: 0, top: 0, right: 800, bottom: 600 };
    // Running off the top: only what is on screen is drawn, and the tag stays on the page.
    const off = clipBand({ left: 100, top: -500, width: 300, height: 520 }, clip)!;
    expect(off).toEqual({ left: 100, top: 0, width: 300, height: 20 });
    expect(tagAt(off, clip, { width: 60, height: 20 })).toEqual({ left: 220, top: 4 });
    // A tag on a band at the page's corner moves in to be read whole.
    expect(tagAt({ left: 790, top: 590, width: 10, height: 10 }, clip, { width: 80, height: 20 })).toEqual({ left: 716, top: 576 });
    // Nothing on screen, nothing drawn; a side with no size keeps its edge.
    expect(clipBand({ left: 100, top: 700, width: 300, height: 20 }, clip)).toBeNull();
    expect(clipBand({ left: 900, top: 10, width: 20, height: 20 }, clip)).toBeNull();
    expect(clipBand({ left: 100, top: 50, width: 300, height: 0 }, clip)).toEqual({ left: 100, top: 50, width: 300, height: 0 });
    // The canvas scrolled within a zoomed page: its own view is the limit.
    const view = { left: 50, top: 100, right: 400, bottom: 300 };
    expect(clipBand({ left: 0, top: 0, width: 800, height: 150 }, view)).toEqual({ left: 50, top: 100, width: 350, height: 50 });
  });

  it('says the size the page computed, after the site style it is linked to', () => {
    const names = [{ token: 'space.lg', label: 'Large' }];
    expect(hintText({ token: 'space.lg' }, 23.6, names)).toBe('Large (24px)');
    // A size written in pixels says what the page shows, not what was written for another width.
    expect(hintText('48px', 16, names)).toBe('16px');
    expect(hintText(undefined, 0, names)).toBe('0px');
    expect(hintText(undefined, -7, names)).toBe('-7px');
    expect(hintText({ token: 'space.gone' }, 12, names)).toBe('12px');
  });

  it('marks the row the pointer is on over the one with focus, and each leaving takes back only its own', () => {
    let calls = 0;
    const stop = subscribeSpacingHint(() => calls++);
    const v = spacingHintVersion();
    const focus = showSpacingHint('paddingBlock', 'focus');
    expect(spacingHint()).toBe('paddingBlock');
    const a = showSpacingHint('marginBlockStart', 'pointer');
    const b = showSpacingHint('paddingInline', 'pointer');
    expect(spacingHint()).toBe('paddingInline');
    // The older row leaving late never clears the newer one.
    a();
    expect(spacingHint()).toBe('paddingInline');
    b();
    expect(spacingHint()).toBe('paddingBlock');
    b();
    focus();
    expect(spacingHint()).toBeNull();
    expect(spacingHintVersion()).toBeGreaterThan(v);
    expect(calls).toBe(6);
    stop();
  });

  it('keeps the pointer’s row over a row focused after it', () => {
    const pointer = showSpacingHint('marginBlockStart', 'pointer');
    const focus = showSpacingHint('paddingBlock', 'focus');
    expect(spacingHint()).toBe('marginBlockStart');
    pointer();
    expect(spacingHint()).toBe('paddingBlock');
    focus();
    expect(spacingHint()).toBeNull();
  });
});

describe('collapsed vertical margins on the spacing hints (#4513)', () => {
  const winner = { px: 24, side: 'top' as const, relation: 'next' as const, desc: null };
  const withCollapse = { collapse: { bottom: winner } };

  it('takes the collapse for a vertical margin only, and only on the side that collapses', () => {
    expect(hintCollapse(withCollapse, { box: 'margin', side: 'bottom' })).toBe(winner);
    expect(hintCollapse(withCollapse, { box: 'margin', side: 'top' })).toBeNull();
    expect(hintCollapse(withCollapse, { box: 'padding', side: 'bottom' })).toBeNull();
    expect(hintCollapse({ collapse: { bottom: winner } } as never, { box: 'margin', side: 'left' })).toBeNull();
    expect(hintCollapse({}, { box: 'margin', side: 'bottom' })).toBeNull();
    const above = { ...winner, side: 'bottom' as const, relation: 'previous' as const };
    expect(hintCollapse({ collapse: { top: above } }, { box: 'margin', side: 'top' })).toBe(above);
    expect(hintCollapse({ collapse: { top: above, bottom: winner } }, { box: 'margin', side: 'bottom' })).toBe(winner);
    expect(hintCollapse({ collapse: { top: above, bottom: winner } }, { box: 'margin', side: 'top' })).toBe(above);
  });

  it('marks a collapsed margin along the border edge, with no depth', () => {
    expect(collapseEdge(box, 'top')).toEqual({ left: 100, top: 200, width: 300, height: 0 });
    expect(collapseEdge(box, 'bottom')).toEqual({ left: 100, top: 350, width: 300, height: 0 });
    // The edge stays on screen as what the canvas shows of it.
    expect(clipBand(collapseEdge(box, 'bottom'), { left: 150, top: 0, right: 300, bottom: 400 })).toEqual({
      left: 150,
      top: 350,
      width: 150,
      height: 0
    });
    // Scrolled out of what the canvas shows: nothing to mark.
    expect(clipBand(collapseEdge(box, 'bottom'), { left: 0, top: 0, right: 600, bottom: 300 })).toBeNull();
  });

  it('says which margin it collapses with, by name where the editor knows the box', () => {
    expect(collapseText(winner, null)).toBe('Collapses with the 24px top margin of the element below');
    expect(collapseText(winner, 'Paragraph')).toBe('Collapses with the 24px top margin of Paragraph below');
    expect(collapseText({ ...winner, side: 'bottom', relation: 'previous', px: 40.4 }, null)).toBe(
      'Collapses with the 40px bottom margin of the element above'
    );
    expect(collapseText({ ...winner, relation: 'parent', px: 48 }, null)).toBe('Collapses with the 48px top margin of its parent');
    expect(collapseText({ ...winner, px: 23.5 }, null)).toBe('Collapses with the 24px top margin of the element below');
    expect(collapseText({ ...winner, relation: 'parent', px: 48 }, 'Section')).toBe(
      'Collapses with the 48px top margin of its parent Section'
    );
    expect(collapseText({ ...winner, relation: 'child' }, null)).toBe('Collapses with the 24px top margin of its first child');
    expect(collapseText({ ...winner, side: 'bottom', relation: 'child' }, null)).toBe(
      'Collapses with the 24px bottom margin of its last child'
    );
    expect(collapseText({ ...winner, relation: 'ancestor' }, null)).toBe('Collapses with the 24px top margin of an element around it');
    expect(collapseText({ ...winner, relation: 'below' }, null)).toBe('Collapses with the 24px top margin of an element below');
    expect(collapseText({ ...winner, relation: 'descendant' }, null)).toBe('Collapses with the 24px top margin of an element inside it');
    expect(collapseText({ ...winner, relation: 'descendant' }, 'Card')).toBe('Collapses with the 24px top margin of Card inside it');
    expect(collapseText({ ...winner, relation: 'ancestor' }, 'Section')).toBe('Collapses with the 24px top margin of Section around it');
    expect(collapseText({ ...winner, side: 'bottom', relation: 'self' }, 'Ignored')).toBe('Collapses with its own 24px bottom margin');
  });
});
