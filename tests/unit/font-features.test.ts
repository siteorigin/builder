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
    expect(parseSettings('"opsz" -99999', 'variations')).toBeNull();
    expect(parseSettings('"tnum" OFF, "smcp" On', 'features')).toEqual({ tnum: 0, smcp: 1 });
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
    // A family with no italic face draws italic text with its upright ones, as the browser does.
    expect(familyTypography({ faces: [face('normal', ['tnum'], [])] }, 'italic')?.features).toEqual(['tnum']);
    expect(familyTypography(null)).toBeNull();
  });

  it('reads the files of the weight the text is drawn at, the nearest when none draws it', () => {
    const at = (weight: string, features: string[], axes: Array<[string, number, number]> = []) => ({
      style: 'normal' as const,
      weight,
      typography: { features, axes: axes.map(([tag, min, max]) => ({ tag, min, max, default: min })) }
    });
    const family = {
      faces: [at('400', ['smcp'], [['opsz', 8, 72]]), at('400', ['tnum']), at('700', ['liga'], [['opsz', 80, 100]])]
    };
    // 400's two subsets, its features both and its optical size: 700's face, with a range of its own, plays no part.
    expect(familyTypography(family, 'normal', 400)).toEqual({
      features: ['smcp', 'tnum'],
      axes: [{ tag: 'opsz', min: 8, max: 72, default: 8 }]
    });
    expect(familyTypography(family, 'normal', 700)?.features).toEqual(['liga']);
    expect(familyTypography(family, 'normal', 600)?.features).toEqual(['liga']);
    // 500 looks heavier first, but only up to 500: 700 is past that, so 400 draws it.
    expect(familyTypography(family, 'normal', 500)?.features).toEqual(['smcp', 'tnum']);
    // Between faces, CSS's order: from 400 to 500 the nearest heavier up to 500, then lighter; above 500 heavier first;
    // below 400 lighter first.
    const faces = (...ws: string[]) => ({ faces: ws.map((w) => at(w, [`w${w.padStart(3, '0')}`])) });
    expect(familyTypography(faces('500', '800'), 'normal', 600)?.features).toEqual(['w800']);
    expect(familyTypography(faces('300', '500', '700'), 'normal', 450)?.features).toEqual(['w500']);
    expect(familyTypography(faces('300', '600'), 'normal', 450)?.features).toEqual(['w300']);
    expect(familyTypography(faces('200', '500'), 'normal', 300)?.features).toEqual(['w200']);
    expect(familyTypography(faces('500', '900'), 'normal', 300)?.features).toEqual(['w500']);
    expect(familyTypography(faces('320', '520'), 'normal', 450)?.features).toEqual(['w320']);
    expect(familyTypography(faces('350', '550'), 'normal', 400)?.features).toEqual(['w350']);
    expect(familyTypography(faces('300', '480', '500'), 'normal', 450)?.features).toEqual(['w480']);
    // A range written high to low covers the same weights.
    expect(familyTypography({ faces: [at('400 100', ['var']), at('150', ['static'])] }, 'normal', 300)?.features).toEqual(['var']);
    // A variable face draws every weight in its range.
    expect(familyTypography({ faces: [at('100 900', ['ss01']), at('400', ['zero'])] }, 'normal', 650)?.features).toEqual(['ss01']);
  });

  it('groups every offered feature under one of the four groups, each tag once', () => {
    expect(new Set(FEATURES.map((f) => f.group))).toEqual(new Set(FEATURE_GROUPS));
    expect(new Set(FEATURES.map((f) => f.tag)).size).toBe(FEATURES.length);
  });
});
