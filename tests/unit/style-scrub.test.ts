/**
 * Where a numeric style field's drag starts, how far it moves, and the value it reaches (#5204, lib/scrub), and the
 * History key a drag's save carries: a step of its own.
 */
import { describe, expect, it } from 'vitest';
import { STYLE_PROP_MAP } from '@shared/styles';
import { axisScrub, lengthScrub, numberScrub, scrubFactor, scrubText, scrubValue, type ScrubSpec } from '../../src/renderer/src/lib/scrub';

// Read by path: the module pulls the renderer's store in, which is typed for the browser.
const STYLING_PATH = '../../src/renderer/src/panels/inspector/styling';

const def = (id: string) => STYLE_PROP_MAP[id];

describe('scrubFactor', () => {
  it('moves ten steps with Shift, a tenth with Alt, and never finer than a whole number', () => {
    expect(scrubFactor({}, { shiftKey: false, altKey: false })).toBe(1);
    expect(scrubFactor({}, { shiftKey: true, altKey: false })).toBe(10);
    expect(scrubFactor({}, { shiftKey: false, altKey: true })).toBe(0.1);
    expect(scrubFactor({ integer: true }, { shiftKey: false, altKey: true })).toBe(1);
    expect(scrubFactor({}, { shiftKey: true, altKey: true })).toBe(10);
  });
});

describe('scrubValue', () => {
  const opacity: ScrubSpec = { seed: 0.5, unit: '', step: 0.05, min: 0, max: 1 };
  it('rounds to the step it moves by', () => {
    expect(scrubValue(opacity, 0.5 + 0.05 * 3, 1, 0.5)).toBe(0.65);
    expect(scrubValue(opacity, 0.5 + 0.005 * 3 + 1e-9, 0.1, 0.5)).toBe(0.515);
  });
  it('stays inside the bounds', () => {
    expect(scrubValue(opacity, 4, 10, 0.5)).toBe(1);
    expect(scrubValue(opacity, -4, 10, 0.5)).toBe(0);
  });
  it('keeps whole numbers whole', () => {
    expect(scrubValue({ seed: 3, unit: '', step: 1, min: 1, max: 12, integer: true }, 4.6, 1, 3)).toBe(5);
  });
  it('stops at zero where the property refuses what lies past it, and at the last value it took otherwise', () => {
    const padding = lengthScrub(def('paddingBlock'), '4px', undefined)!;
    expect(scrubValue(padding, -6, 10, 4)).toBe(0);
    const takesUnderTen: ScrubSpec = { seed: 5, unit: 'px', step: 1, takes: (t) => parseFloat(t) < 10 };
    expect(scrubValue(takesUnderTen, 12, 1, 9)).toBeNull();
  });
  it('never writes minus zero', () => {
    expect(Object.is(scrubValue({ seed: 0.4, unit: 'px', step: 1 }, -0.2, 1, 0.4), 0)).toBe(true);
  });
});

describe('lengthScrub', () => {
  it('starts from the field’s own length, keeping its unit and stepping by it', () => {
    expect(lengthScrub(def('fontSize'), '16px', undefined)).toMatchObject({ seed: 16, unit: 'px', step: 1 });
    expect(lengthScrub(def('fontSize'), '1.25rem', undefined)).toMatchObject({ seed: 1.25, unit: 'rem', step: 0.1 });
    expect(lengthScrub(def('letterSpacing'), '-0.5px', undefined)).toMatchObject({ seed: -0.5, unit: 'px' });
  });
  it('starts from the value showing through when nothing is set here', () => {
    expect(lengthScrub(def('fontSize'), undefined, '18px')).toMatchObject({ seed: 18, unit: 'px' });
    expect(lengthScrub(def('fontSize'), undefined, undefined)).toBeNull();
  });
  it('keeps a bare line height bare, and drags a bare zero in pixels', () => {
    expect(lengthScrub(def('lineHeight'), '1.5', undefined)).toMatchObject({ seed: 1.5, unit: '', step: 0.05 });
    expect(lengthScrub(def('paddingBlock'), '0', undefined)).toMatchObject({ seed: 0, unit: 'px' });
    expect(lengthScrub(def('paddingBlock'), '12', undefined)).toBeNull();
  });
  it('leaves math, site styles and several values to typing', () => {
    expect(lengthScrub(def('letterSpacing'), 'calc(1px + 0.1em)', undefined)).toBeNull();
    expect(lengthScrub(def('paddingBlock'), { token: 'space.m' }, undefined)).toBeNull();
    expect(lengthScrub(def('width'), 'auto', undefined)).toBeNull();
  });
  it('starts a Position side at auto from 0px, as its arrow keys do', () => {
    expect(lengthScrub(def('top'), undefined, 'auto', { autoAtZero: true })).toMatchObject({ seed: 0, unit: 'px' });
    expect(lengthScrub(def('top'), '10%', 'auto', { autoAtZero: true })).toMatchObject({ seed: 10, unit: '%' });
  });
  it('takes only what the property takes', () => {
    const padding = lengthScrub(def('paddingBlock'), '4px', undefined)!;
    expect(padding.takes!('-1px')).toBe(false);
    expect(padding.takes!('2px')).toBe(true);
  });
});

describe('numberScrub', () => {
  it('starts from the value set, showing through, or what CSS starts it at', () => {
    expect(numberScrub(def('opacity'), 0.4, undefined)).toMatchObject({ seed: 0.4, step: 0.05, min: 0, max: 1 });
    expect(numberScrub(def('opacity'), undefined, 0.8)).toMatchObject({ seed: 0.8 });
    expect(numberScrub(def('opacity'), undefined, undefined)).toMatchObject({ seed: 1 });
    expect(numberScrub(def('zIndex'), undefined, undefined)).toBeNull();
  });
  it('counts columns and an order in whole numbers', () => {
    expect(numberScrub(def('columns'), 3, undefined)).toMatchObject({ integer: true, min: 1, max: 12 });
    expect(numberScrub(def('order'), 2, undefined)).toMatchObject({ integer: true });
    expect(numberScrub(def('flexGrow'), 1, undefined)).toMatchObject({ integer: false });
  });
  it('writes the number alone: its unit is drawn beside the field', () => {
    const rotate = numberScrub(def('rotate'), -2, undefined)!;
    expect(scrubText(rotate, 15)).toBe('15');
  });
});

describe('axisScrub', () => {
  it('steps by its slider and reaches past its end', () => {
    const p = axisScrub('2500px', 'perspective')!;
    expect(p).toMatchObject({ seed: 2500, unit: 'px', step: 10 });
    expect(scrubValue(p, 2530, 1, 2500)).toBe(2530);
    // No perspective less than none.
    expect(scrubValue(p, -10, 1, 10)).toBe(0);
  });
  it('leaves an expression to its text', () => {
    expect(axisScrub('calc(1rem + 2px)', 'length')).toBeNull();
    expect(axisScrub('1.1', 'factor')).toMatchObject({ seed: 1.1, unit: '', step: 0.01 });
  });
});

describe('styleKey', () => {
  it('joins a change to the one before it, except a drag’s, which is a step of its own', async () => {
    const { styleKey } = (await import(STYLING_PATH)) as {
      styleKey: (property: string, key: string, value?: unknown, opts?: { ownStep?: boolean }) => string | undefined;
    };
    expect(styleKey('opacity', 'k', 0.5)).toBe('k');
    expect(styleKey('opacity', 'k', 0.5, { ownStep: true })).toBeUndefined();
  });
});
