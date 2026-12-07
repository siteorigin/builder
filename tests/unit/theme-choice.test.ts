/**
 * New project's theme switcher (#3756): what each theme's card says and draws, and the line about the chosen theme,
 * which mentions style variations only for a theme that has some.
 */
import { describe, expect, it } from 'vitest';
import { getTheme } from '@catalogue/index';
import { themeCue, themeLater, themeMeta as metaOf } from '../../src/renderer/src/lib/theme-choice';

/** The card's line, with the spaces that keep each fact whole read as spaces. */
const themeMeta = (t: Parameters<typeof metaOf>[0]) => metaOf(t).replace(/\u00a0/g, ' ');

const foundation = getTheme('foundation');
const plain = { ...foundation, siteKits: [], styleVariations: [] };

describe('theme switcher copy', () => {
  it('keeps each fact whole, breaking only between them', () => {
    expect(metaOf(foundation)).toMatch(/^\d+\u00a0site\u00a0kits · \d+\u00a0styles$/);
  });

  it('counts what a theme comes with', () => {
    expect(themeMeta(foundation)).toBe(`${foundation.siteKits!.length} site kits · ${foundation.styleVariations!.length} styles`);
    expect(themeMeta({ siteKits: foundation.siteKits!.slice(0, 1), styleVariations: foundation.styleVariations!.slice(0, 1) })).toBe(
      '1 site kit · 1 style'
    );
    expect(themeMeta(plain)).toBe('Blank site only · No style variations');
    expect(themeMeta({})).toBe('Blank site only · No style variations');
    // A theme with styles but no kits never says it has none of them.
    expect(themeMeta({ styleVariations: foundation.styleVariations })).toBe(
      `Blank site only · ${foundation.styleVariations!.length} styles`
    );
    expect(metaOf({})).toBe('Blank\u00a0site\u00a0only · No\u00a0style\u00a0variations');
  });

  it('mentions style variations only for a theme that has them', () => {
    expect(foundation.styleVariations?.length).toBeGreaterThan(0);
    expect(themeLater(foundation)).toContain('Site styles');
    expect(themeLater(plain)).not.toContain('Site styles');
    expect(themeLater(plain)).toContain('no style variations');
    // One variation is still some, and a pack that leaves the list out has none.
    expect(themeLater({ styleVariations: foundation.styleVariations!.slice(0, 1) })).toBe(themeLater(foundation));
    expect(themeLater({})).toBe(themeLater(plain));
    // Either way the theme can be changed later.
    for (const t of [foundation, plain]) expect(themeLater(t)).toContain('Redesign');
  });
});

describe('theme sample', () => {
  it('draws the theme’s own colours and display face', () => {
    const read = (id: string) => foundation.tokens.find((t) => t.id === id)?.value;
    expect(themeCue(foundation)).toEqual({
      background: read('color.background'),
      text: read('color.text'),
      display: read('font.display'),
      swatches: [read('color.brand'), read('color.accent'), read('color.inverse')]
    });
  });

  it('leaves out what a theme does not set or cannot resolve, follows links to the end, and falls back to its body face', () => {
    const tokens = [
      { id: 'font.body', type: 'font', value: 'Georgia, serif' },
      { id: 'color.brand', type: 'color', value: ' #123456 ' },
      { id: 'color.accent', type: 'color', value: '' },
      // A colour linked to another is drawn as the colour it follows.
      { id: 'color.inverse', group: 'color', type: 'color', value: { token: 'color.brand-strong' } },
      { id: 'color.brand-strong', group: 'color', type: 'color', value: { token: 'color.brand' } },
      // A link that loops, or names nothing, draws nothing.
      { id: 'color.background', group: 'color', type: 'color', value: { token: 'color.text' } },
      { id: 'color.text', group: 'color', type: 'color', value: { token: 'color.background' } }
    ] as unknown as typeof foundation.tokens;
    expect(themeCue({ tokens })).toEqual({
      background: undefined,
      text: undefined,
      display: 'Georgia, serif',
      swatches: ['#123456', '#123456']
    });
    expect(themeCue({ tokens: [] })).toEqual({ background: undefined, text: undefined, display: undefined, swatches: [] });
  });
});
