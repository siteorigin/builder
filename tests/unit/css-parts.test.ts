/** Reading a custom border or shadow into the Inspector's controls, and writing it back (#4178). */
import { describe, expect, it } from 'vitest';
import { formatBorder, formatShadow, parseBorder, parseShadow, partLength } from '@shared/css-parts';
import { validateStyleValue } from '@shared/styles';

describe('parseBorder', () => {
  it.each([
    ['2px dashed #2f5d50', { width: '2px', line: 'dashed', color: '#2f5d50' }],
    ['  solid   rgb(0 0 0 / 0.2)  0.5rem ', { width: '0.5rem', line: 'solid', color: 'rgb(0 0 0 / 0.2)' }],
    ['1px SOLID var(--so-color-brand)', { width: '1px', line: 'solid', color: 'var(--so-color-brand)' }],
    ['0 dotted', { width: '0px', line: 'dotted', color: 'currentcolor' }],
    ['3px double navy', { width: '3px', line: 'double', color: 'navy' }]
  ])('reads %s', (value, parts) => expect(parseBorder(value)).toEqual(parts));

  it.each([
    'none',
    '',
    'solid red',
    '1px red',
    '1px groove red',
    'thin solid red',
    '-1px solid red',
    '1px solid var(--brand)',
    'calc(1px + 1px) solid red',
    '1px solid red blue',
    '1px solid dashed red',
    '1px\u00a0solid red',
    '1px 2px solid red',
    '1vw solid red',
    'var(--so-border-hairline)',
    '1px solid red !important'
  ])('leaves %s to the CSS field', (value) => expect(parseBorder(value)).toBeNull());

  it('writes back what the project takes', () => {
    const value = formatBorder({ width: '2px', line: 'dashed', color: 'var(--so-color-brand)' });
    expect(value).toBe('2px dashed var(--so-color-brand)');
    expect(validateStyleValue('border', value)).toBeNull();
    expect(validateStyleValue('borderBlockStart', value)).toBeNull();
  });
});

describe('parseShadow', () => {
  it.each([
    ['0 4px 12px rgb(0 0 0 / 0.15)', { inset: false, x: '0px', y: '4px', blur: '12px', spread: '0px', color: 'rgb(0 0 0 / 0.15)' }],
    ['#000 -2px -4px', { inset: false, x: '-2px', y: '-4px', blur: '0px', spread: '0px', color: '#000' }],
    [
      '1px 2px 3px -4px var(--so-color-text)',
      { inset: false, x: '1px', y: '2px', blur: '3px', spread: '-4px', color: 'var(--so-color-text)' }
    ],
    [
      'rgba(0, 0, 0, 0.25) -2px 4px 0 -1px inset',
      { inset: true, x: '-2px', y: '4px', blur: '0px', spread: '-1px', color: 'rgba(0, 0, 0, 0.25)' }
    ],
    ['INSET 0 1px red', { inset: true, x: '0px', y: '1px', blur: '0px', spread: '0px', color: 'red' }],
    ['1px 2px 3px 4px red', { inset: false, x: '1px', y: '2px', blur: '3px', spread: '4px', color: 'red' }],
    ['1em 1rem', { inset: false, x: '1em', y: '1rem', blur: '0px', spread: '0px', color: 'currentcolor' }]
  ])('reads %s', (value, parts) => expect(parseShadow(value)).toEqual(parts));

  it.each([
    'none',
    '',
    '4px red',
    'red 0 1px blue',
    'inset inset 0 1px red',
    '0 inset 1px red',
    '0 1px red,',
    ', 0 1px red',
    '0 1px rgb(1 2 3)rgb(4 5 6)',
    '0 1px rgb(1 2 3',
    '0 1px 2px red, 0 4px 8px blue',
    '0 4px -2px red',
    '0 4px red 12px',
    '1px 2px 3px 4px 5px red',
    '0 4 12px red',
    '0 calc(2px * 2) red',
    '0 4px var(--so-shadow-soft)'
  ])('leaves %s to the CSS field', (value) => expect(parseShadow(value)).toBeNull());

  it('writes back what the project takes', () => {
    const value = formatShadow({ inset: false, x: '0px', y: '4px', blur: '12px', spread: '-2px', color: 'rgb(0 0 0 / 0.2)' });
    expect(value).toBe('0px 4px 12px -2px rgb(0 0 0 / 0.2)');
    expect(validateStyleValue('shadow', value)).toBeNull();
    expect(parseShadow(formatShadow({ ...parseShadow(value)!, inset: true }))).toEqual({ ...parseShadow(value)!, inset: true });
  });
});

describe('partLength', () => {
  it('takes px, rem, em and zero, and a negative only where one is allowed', () => {
    expect(partLength(' 1.5rem ', false)).toBe('1.5rem');
    expect(partLength('0', false)).toBe('0px');
    expect(partLength('-4px', true)).toBe('-4px');
    expect(partLength('-4px', false)).toBeNull();
    expect(partLength('4', false)).toBeNull();
    expect(partLength('10%', false)).toBeNull();
  });
});
