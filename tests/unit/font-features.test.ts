import { describe, expect, it } from 'vitest';
import {
  FEATURE_GROUPS,
  FEATURES,
  formatSettings,
  familyTypography,
  normalSettings,
  parseSettings,
  unsupportedTags
} from '@shared/font-features';

describe('OpenType feature and variation settings (#4527)', () => {
  it('reads the CSS forms of font-feature-settings into tags and values', () => {
    expect(parseSettings('"tnum" 1, "liga" 0', 'features')).toEqual({ tnum: 1, liga: 0 });
    expect(parseSettings(`'smcp' on, "dlig" off, "salt" 2, "ss01"`, 'features')).toEqual({ smcp: 1, dlig: 0, salt: 2, ss01: 1 });
    expect(parseSettings('normal', 'features')).toEqual({});
    expect(parseSettings('  ', 'features')).toEqual({});
  });

  it('reads font-variation-settings, every axis given a number', () => {
    expect(parseSettings('"opsz" 32, "wdth" 87.5, "GRAD" -50', 'variations')).toEqual({ opsz: 32, wdth: 87.5, GRAD: -50 });
    expect(parseSettings('"opsz"', 'variations')).toBeNull();
    expect(parseSettings('"wdth" on', 'variations')).toBeNull();
  });

  it('refuses anything that is not tags and numbers, so nothing else can reach the CSS', () => {
    for (const bad of [
      'tnum 1',
      '"tnu" 1',
      '"tnum1" 1',
      '"tn m" 1',
      '"tnum" 1; color: red',
      '"tnum" 1 }',
      '"tn\\"m" 1',
      '"tnum" 1.5',
      '"tnum" -1',
      '"tnum" 1, "tnum" 0',
      '"tnum" 1,',
      'var(--x)',
      '"tnum" 1e9'
    ])
      expect(parseSettings(bad, 'features'), bad).toBeNull();
    expect(parseSettings('"opsz" Infinity', 'variations')).toBeNull();
    expect(parseSettings('"opsz" 99999', 'variations')).toBeNull();
  });

  it('writes one spelling, and normal for none', () => {
    expect(formatSettings({ tnum: 1, liga: 0 })).toBe('"tnum" 1, "liga" 0');
    expect(formatSettings({ opsz: 32.12345 })).toBe('"opsz" 32.123');
    expect(formatSettings({})).toBe('normal');
    expect(normalSettings(`'smcp'   on,"onum" 1`, 'features')).toBe('"smcp" 1, "onum" 1');
    expect(normalSettings('"smcp" 1; x', 'features')).toBeNull();
  });

  it('names the saved tags a font does not offer, and none when the font is unknown', () => {
    const font = { features: ['tnum', 'liga'], axes: [{ tag: 'opsz', min: 8, max: 72, default: 14 }] };
    expect(unsupportedTags({ tnum: 1, smcp: 1 }, 'features', font)).toEqual(['smcp']);
    expect(unsupportedTags({ opsz: 20, wdth: 90 }, 'variations', font)).toEqual(['wdth']);
    expect(unsupportedTags({ smcp: 1 }, 'features', null)).toEqual([]);
  });

  it('joins a family’s files in one style: every feature any has, each axis over the range they share', () => {
    const face = (style: 'normal' | 'italic', features: string[], axes: Array<[string, number, number]>, read = true) => ({
      style,
      weight: '100 900',
      typography: read ? { features, axes: axes.map(([tag, min, max]) => ({ tag, min, max, default: min })) } : null
    });
    const family = {
      faces: [
        face(
          'normal',
          ['tnum', 'liga'],
          [
            ['GRAD', -200, 150],
            ['wdth', 75, 100]
          ]
        ),
        face(
          'normal',
          ['smcp', 'liga'],
          [
            ['GRAD', -50, 50],
            ['wdth', 100, 125]
          ]
        ),
        face('normal', [], [], false),
        face('italic', ['liga'], [['GRAD', 0, 10]])
      ]
    };
    // Regular: both regular faces' features; GRAD over -50 to 50, and wdth dropped, since its ranges only touch.
    expect(familyTypography(family)).toEqual({
      features: ['liga', 'smcp', 'tnum'],
      axes: [{ tag: 'GRAD', min: -50, max: 50, default: -50 }]
    });
    // Italic text is set in the italic face alone, which has no tabular figures.
    expect(familyTypography(family, 'italic')).toEqual({ features: ['liga'], axes: [{ tag: 'GRAD', min: 0, max: 10, default: 0 }] });
    expect(familyTypography({ faces: [face('normal', [], [], false)] })).toBeNull();
    expect(familyTypography(null)).toBeNull();
  });

  it('groups every offered feature under one of the four groups, each tag once', () => {
    expect(new Set(FEATURES.map((f) => f.group))).toEqual(new Set(FEATURE_GROUPS));
    expect(new Set(FEATURES.map((f) => f.tag)).size).toBe(FEATURES.length);
  });
});
