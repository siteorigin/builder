/** Custom W:H aspect ratios on images and boxes, and all five image fits (#4606). */
import { describe, expect, it } from 'vitest';
import { formatRatioPair, parseRatioPair, ratioPreset, readRatioSide, stepRatioSide } from '@shared/ratio';
import { STYLE_PROPS, styleSetFor, styleToCss, validateStyleValue } from '@shared/styles';
import { fitCrops } from '@shared/focus';

const options = (id: string) => STYLE_PROPS.find((p) => p.id === id)!.options!.map((o) => o.value);

describe('aspect ratios', () => {
  it('offers the cinema and portrait presets on images and boxes', () => {
    for (const preset of ['2.39/1', '2/1', '16/9', '3/2', '4/3', '1/1', '4/5', '2/3', '9/16'])
      expect(options('aspectRatio')).toContain(preset);
    for (const kind of ['image', 'element'] as const) expect(styleSetFor({ kind } as never), kind).toContain('aspectRatio');
    // Fit belongs to pictures alone.
    expect(styleSetFor({ kind: 'element' } as never)).not.toContain('objectFit');
  });

  it('takes auto or two numbers above zero, and never writes anything else', () => {
    for (const value of ['auto', '16/9', '2.39 / 1', '21/9', '0.5/1']) {
      expect(validateStyleValue('aspectRatio', value), value).toBeNull();
      expect(styleToCss('aspectRatio', value), value).toEqual([`aspect-ratio: ${value}`]);
    }
    for (const value of ['16/0', '0/9', '16/0.0', '/9', '16/', '-1/2', '1.5', 'wide', `1/${'0'.repeat(400)}`, `${'9'.repeat(400)}/1`]) {
      expect(validateStyleValue('aspectRatio', value), value).toMatch(/two numbers above zero/);
      expect(styleToCss('aspectRatio', value), value).toEqual([]);
    }
  });

  it('reads and steps one side', () => {
    expect(['16', '2.39', '.5', '2.'].map(readRatioSide)).toEqual([16, 2.39, 0.5, 2]);
    expect(['0', '0.00001', '-1', '', '1e3', '10001', 'a'].map(readRatioSide)).toEqual([null, null, null, null, null, null, null]);
    expect(stepRatioSide('2.39', 1, 0.1)).toBe(2.49);
    expect(stepRatioSide('', 9, 1)).toBe(10);
    // Never down to zero.
    expect(stepRatioSide('1', 1, -1)).toBe(1);
    expect(stepRatioSide('0.5', 1, -10)).toBe(0.5);
    expect(formatRatioPair({ w: 2.39, h: 1 })).toBe('2.39/1');
    expect(parseRatioPair('2.39/1')).toEqual({ w: 2.39, h: 1 });
  });

  it('names a preset by its numbers, not its shape', () => {
    const presets = STYLE_PROPS.find((p) => p.id === 'aspectRatio')!.options!;
    expect(ratioPreset('16 / 9', presets)).toBe('16/9');
    expect(ratioPreset('32/18', presets)).toBeUndefined();
    expect(ratioPreset('auto', presets)).toBe('auto');
  });
});

describe('image fits', () => {
  it('offers all five CSS values', () => {
    expect(options('objectFit')).toEqual(['cover', 'contain', 'fill', 'none', 'scale-down']);
    for (const value of options('objectFit')) expect(styleToCss('objectFit', value)).toEqual([`object-fit: ${value}`]);
  });

  it('draws a crop only for the fit that cuts to the box’s shape', () => {
    expect([undefined, 'cover'].map(fitCrops)).toEqual([true, true]);
    expect(['contain', 'fill', 'none', 'scale-down'].map(fitCrops)).toEqual([false, false, false, false]);
  });
});
