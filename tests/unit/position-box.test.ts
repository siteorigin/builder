import { describe, expect, it } from 'vitest';
import { INSET_PINS, activePin, pinValues, stepOffset } from '../../src/renderer/src/lib/inset-pins';
import { styleUnder } from '../../src/renderer/src/lib/style-source';
import {
  INSET_SIDES,
  STICKY_BELOW_HEADER,
  cascadeStyles,
  cssCovers,
  flattenStyles,
  styleSetFor,
  styleToCss,
  validateStyleValue
} from '@shared/styles';

describe('position offsets (#4604)', () => {
  it('offers the four sides, Float and Clear wherever Position is offered', () => {
    for (const kind of ['element', 'text', 'image', 'link', 'icon'])
      expect(styleSetFor({ kind })).toEqual(expect.arrayContaining(['position', ...INSET_SIDES, 'float', 'clear']));
  });

  it('cascades each side on its own, so a size or a stronger layer changes one without the others', () => {
    const styles = { base: { left: '1rem', top: '0' }, phone: { top: '8px' } };
    expect(cascadeStyles([{ styles, strength: 1 }]).phone).toEqual({ left: '1rem', top: '8px' });
    expect(styleUnder({ prop: 'left', scope: 'phone', styles, inherited: undefined })).toEqual({ value: '1rem', from: 'all-sizes' });
    expect(
      flattenStyles([
        { styles: { base: STICKY_BELOW_HEADER }, strength: 1 },
        { styles: { base: { bottom: '0' } }, strength: 2 }
      ]).base
    ).toMatchObject({ top: STICKY_BELOW_HEADER.top, bottom: '0' });
  });

  it('writes each side as its own declaration', () => {
    expect(INSET_SIDES.flatMap((side) => styleToCss(side, '4px'))).toEqual(['top: 4px', 'right: 4px', 'bottom: 4px', 'left: 4px']);
  });

  it('refuses two math functions run together', () => {
    expect(validateStyleValue('top', 'calc(1px)calc(2px)')).toContain('is not one offset');
    expect(validateStyleValue('top', 'calc(1px + max(2px, 3px))')).toBeNull();
  });

  it('counts the CSS inset shorthand as setting each side', () => {
    for (const side of INSET_SIDES) expect(cssCovers('inset', side), side).toBe(true);
    expect(cssCovers('top', 'left')).toBe(false);
  });

  it('gives each pin the sides it holds at 0 and frees the rest', () => {
    expect(Object.fromEntries(INSET_PINS.map((pin) => [pin.id, [...pin.sides].sort().join(' ')]))).toEqual({
      'top-left': 'left top',
      top: 'top',
      'top-right': 'right top',
      left: 'left',
      fill: 'bottom left right top',
      right: 'right',
      'bottom-left': 'bottom left',
      bottom: 'bottom',
      'bottom-right': 'bottom right'
    });
    for (const pin of INSET_PINS) {
      const written = Object.fromEntries(pinValues(pin).map((c) => [c.property, c.value]));
      expect(Object.keys(written)).toEqual([...INSET_SIDES]);
      for (const side of INSET_SIDES) expect(written[side], `${pin.id} ${side}`).toBe(pin.sides.includes(side) ? '0' : 'auto');
      expect(activePin(written)).toBe(pin);
    }
  });

  it('keeps a pin chosen by which sides hold an offset, not by their values', () => {
    expect(activePin({ top: '12px', left: 'calc(1rem + 2px)', right: 'auto' })?.id).toBe('top-left');
    expect(activePin({ left: '0', right: '0' })).toBeUndefined();
    expect(activePin({ top: '0', left: '0', right: '0' })).toBeUndefined();
    expect(activePin({})).toBeUndefined();
  });

  it('steps an offset in its own unit, starting from what shows through', () => {
    expect(stepOffset('12px', undefined, 1)).toBe('13px');
    expect(stepOffset('0', undefined, -10)).toBe('-10px');
    expect(stepOffset('1rem', undefined, 1)).toBe('1.25rem');
    expect(stepOffset('10%', undefined, 1)).toBe('11%');
    expect(stepOffset('', '2em', -1)).toBe('1.75em');
    // Auto frees the side from what shows through, so it never steps from it.
    expect(stepOffset('auto', '100px', 1)).toBe('1px');
    expect(stepOffset('auto', 'calc(1px + 2px)', 1)).toBe('1px');
    expect(stepOffset('', undefined, 1)).toBe('1px');
    expect(stepOffset('', 'auto', 1)).toBe('1px');
    expect(stepOffset('calc(1px + 2px)', undefined, 1)).toBeNull();
    expect(stepOffset('', 'calc(1px + 2px)', 1)).toBeNull();
    expect(stepOffset('12', undefined, 1)).toBeNull();
  });
});
