import { describe, expect, it } from 'vitest';
import { BORDER_SIDES, RADIUS_CORNERS, cascadeStyles, partRules, partShorthand, styleControlLabel, styleSetFor } from '@shared/styles';
import { styleUnder } from '../../src/renderer/src/lib/style-source';

// Border's sides are read the way Corner radius's corners are (#6836).
describe('Border sides', () => {
  it('names each side by its place, as the corners are', () => {
    expect(BORDER_SIDES.map(styleControlLabel)).toEqual(['Top border', 'Bottom border', 'Left border', 'Right border']);
    expect(BORDER_SIDES.map(partShorthand)).toEqual(['border', 'border', 'border', 'border']);
    expect(RADIUS_CORNERS.map(partShorthand)).toEqual(['radius', 'radius', 'radius', 'radius']);
    expect(partShorthand('border')).toBeNull();
  });

  it('gives Border to each side its rule leaves alone', () => {
    const read = partRules({ base: { border: '2px solid #333', borderBlockEnd: '6px solid #333' } }, undefined, 'border');
    expect(read?.base).toMatchObject({
      borderBlockStart: '2px solid #333',
      borderBlockEnd: '6px solid #333',
      borderInlineStart: '2px solid #333',
      borderInlineEnd: '2px solid #333'
    });
    // A side the design sets in the same rule keeps it.
    const kept = partRules({ base: { border: '2px solid #333' } }, { base: { borderInlineEnd: '1px dashed red' } }, 'border');
    expect(kept?.base?.borderInlineEnd).toBeUndefined();
    // A side read under Phone shows the Border set for Phone over its own for All sizes.
    const sized = partRules({ base: { borderBlockEnd: '6px solid #333' }, phone: { border: '1px solid #333' } }, undefined, 'border');
    expect(styleUnder({ prop: 'borderBlockEnd', scope: 'tablet', styles: sized, inherited: undefined }).value).toBe('6px solid #333');
    expect(sized?.phone?.borderBlockEnd).toBe('1px solid #333');
  });

  it('leaves out a side that a stronger Border beats', () => {
    // A weaker layer's bottom border is drawn over by a stronger Border: the shorthand alone sets it.
    const won = cascadeStyles([
      { styles: { base: { borderBlockEnd: '6px solid #333' } }, strength: 1 },
      { styles: { base: { border: '2px solid #333', borderInlineEnd: '3px dashed #b4532a' } }, strength: 2 }
    ]);
    expect(won.base).toEqual({ border: '2px solid #333', borderInlineEnd: '3px dashed #b4532a' });
    // A side stronger than the Border it sits under is kept.
    const kept = cascadeStyles([
      { styles: { base: { border: '2px solid #333' } }, strength: 1 },
      { styles: { base: { borderBlockEnd: '6px solid #333' } }, strength: 2 }
    ]);
    expect(kept.base).toEqual({ border: '2px solid #333', borderBlockEnd: '6px solid #333' });
  });

  it('lists an image’s Corner radius and Border together', () => {
    const list = styleSetFor({ kind: 'image' })!;
    const shape = list.filter((id) => id === 'radius' || id === 'border' || partShorthand(id) !== null);
    const from = list.indexOf(shape[0]);
    // Nothing else sits among them.
    expect(list.slice(from, from + shape.length)).toEqual(shape);
    expect(shape).toEqual(expect.arrayContaining(['radius', 'border']));
  });
});
