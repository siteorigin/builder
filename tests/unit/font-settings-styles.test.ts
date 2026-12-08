/**
 * OpenType features and variable axes in Site styles and Style (#4527): what a text style and a text element keep,
 * what the edits refuse, and the CSS the site gets.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState, TextStyleValue } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateTokensCss } from '@generator/index';
import { cssNames, styleSetFor, styleToCss, textMetrics, validateStyleValue } from '@shared/styles';
import { effectiveTokens } from '@engine/effective-tokens';

const fresh = () => createStarterState('business', 'Type Studio', false);
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const style = (s: ProjectState, id: string) => s.tokens.overrides[id] as TextStyleValue;

describe('a text style’s OpenType features and variable axes', () => {
  it('keeps them in their one spelling beside the other metrics, and a later edit of another metric keeps them', () => {
    let s = run(fresh(), { type: 'token.set', tokenId: 'text.h1', value: { features: `'smcp' on,"tnum"`, variations: '"opsz" 32.5' } });
    expect(style(s, 'text.h1')).toMatchObject({ features: '"smcp" 1, "tnum" 1', variations: '"opsz" 32.5' });
    s = run(s, { type: 'token.set', tokenId: 'text.h1', value: { size: '3rem' } });
    expect(style(s, 'text.h1')).toMatchObject({ size: '3rem', features: '"smcp" 1, "tnum" 1', variations: '"opsz" 32.5' });
    expect(textMetrics(effectiveTokens(s), 'text.h1')).toMatchObject({ features: '"smcp" 1, "tnum" 1', variations: '"opsz" 32.5' });
  });

  it('takes them away for null, an empty value or normal', () => {
    let s = run(fresh(), { type: 'token.set', tokenId: 'text.body', value: { features: '"onum" 1', variations: '"wdth" 90' } });
    s = run(s, { type: 'token.set', tokenId: 'text.body', value: { features: null, variations: 'normal' } });
    expect(style(s, 'text.body')).not.toHaveProperty('features');
    expect(style(s, 'text.body')).not.toHaveProperty('variations');
    s = run(s, { type: 'token.set', tokenId: 'text.body', value: { features: '"onum" 1' } });
    s = run(s, { type: 'token.set', tokenId: 'text.body', value: { features: '' } });
    expect(style(s, 'text.body')).not.toHaveProperty('features');
  });

  it('refuses anything that is not tags and numbers', () => {
    for (const value of [
      { features: 'tnum' },
      { features: '"tnum" 1; color: red' },
      { features: '"tnum" 1 } body { color: red' },
      { variations: '"opsz"' },
      { variations: '"opsz" var(--x)' },
      { features: 1 }
    ])
      expect(() => run(fresh(), { type: 'token.set', tokenId: 'text.h2', value }), JSON.stringify(value)).toThrow(
        /Features must|Variations must/
      );
  });

  it('keeps them on a new text style started from one that has them', () => {
    const s = fresh();
    const from = textMetrics(effectiveTokens(s), 'text.h2')!;
    const made = run(s, {
      type: 'token.create',
      group: 'text',
      label: 'Figures',
      value: { ...from, features: '"tnum" 1', variations: '"wdth" 90' }
    });
    const custom = made.tokens.custom.find((t) => t.label === 'Figures')!;
    expect(custom.value).toMatchObject({ features: '"tnum" 1', variations: '"wdth" 90' });
  });

  it('writes nothing of a hand-edited value that is not one, and never fails to write the stylesheet over it', () => {
    const s = fresh();
    const h1 = textMetrics(effectiveTokens(s), 'text.h1')!;
    s.tokens.overrides['text.h1'] = { ...h1, features: ['"tnum" 1'], variations: { toString: null } } as unknown as TextStyleValue;
    const css = generateTokensCss(s);
    expect(css).toContain('--so-text-h1-features: normal;');
    expect(css).toContain('--so-text-h1-variations: normal;');
    // An edit of another metric lets the broken values go rather than refusing.
    const fixed = run(s, { type: 'token.set', tokenId: 'text.h1', value: { size: '3rem' } });
    expect(style(fixed, 'text.h1')).not.toHaveProperty('features');
    expect(style(fixed, 'text.h1')).not.toHaveProperty('variations');
  });

  it('writes a variable for each in tokens.css, normal where none is set', () => {
    const s = run(fresh(), { type: 'token.set', tokenId: 'text.h1', value: { features: '"ss01" 1', variations: '"GRAD" -50' } });
    const css = generateTokensCss(s);
    expect(css).toContain('--so-text-h1-features: "ss01" 1;');
    expect(css).toContain('--so-text-h1-variations: "GRAD" -50;');
    expect(css).toContain('--so-text-h2-features: normal;');
    expect(css).toContain('--so-text-h2-variations: normal;');
  });

  it('gives body text its settings, so the text that inherits them has them, only once Body has any', () => {
    expect(generateTokensCss(fresh())).not.toMatch(/font-feature-settings|font-variation-settings/);
    const s = run(fresh(), { type: 'token.set', tokenId: 'text.body', value: { features: '"onum" 1' } });
    const css = generateTokensCss(s);
    expect(css).toMatch(/body \{\n\tfont-feature-settings: var\(--so-text-body-features\);\n\}/);
    expect(css).not.toContain('font-variation-settings: var(');
    const axesOnly = generateTokensCss(run(fresh(), { type: 'token.set', tokenId: 'text.body', value: { variations: '"opsz" 14' } }));
    expect(axesOnly).toMatch(/body \{\n\tfont-variation-settings: var\(--so-text-body-variations\);\n\}/);
    const both = generateTokensCss(run(s, { type: 'token.set', tokenId: 'text.body', value: { variations: '"opsz" 14' } }));
    expect(both).toMatch(
      /body \{\n\tfont-feature-settings: var\(--so-text-body-features\);\n\tfont-variation-settings: var\(--so-text-body-variations\);\n\}/
    );
  });
});

describe('OpenType features and variable axes on a text element', () => {
  it('are offered on text, as typography beside letter spacing', () => {
    const set = styleSetFor({ kind: 'text' } as Parameters<typeof styleSetFor>[0]);
    expect(set).toEqual(expect.arrayContaining(['fontFeatureSettings', 'fontVariationSettings']));
  });

  it('write the declarations in their one spelling, and nothing for a value that is not one', () => {
    expect(styleToCss('fontFeatureSettings', `"tnum" on, 'liga' 0`)).toEqual(['font-feature-settings: "tnum" 1, "liga" 0']);
    expect(styleToCss('fontVariationSettings', '"opsz" 24, "wdth" 87.5')).toEqual(['font-variation-settings: "opsz" 24, "wdth" 87.5']);
    expect(styleToCss('fontFeatureSettings', 'normal')).toEqual(['font-feature-settings: normal']);
    expect(styleToCss('fontVariationSettings', 'normal')).toEqual(['font-variation-settings: normal']);
    expect(styleToCss('fontVariationSettings', '"slnt" -8.5')).toEqual(['font-variation-settings: "slnt" -8.5']);
    expect(styleToCss('fontFeatureSettings', '"tnum" 1; color: red')).toEqual([]);
    expect(styleToCss('fontVariationSettings', '"opsz" x')).toEqual([]);
    expect(cssNames('fontFeatureSettings', '"tnum" 1')).toEqual(['font-feature-settings']);
  });

  it('are checked as tags and numbers', () => {
    expect(validateStyleValue('fontFeatureSettings', '"smcp" 1, "c2sc" 1')).toBeNull();
    expect(validateStyleValue('fontFeatureSettings', 'smcp')).toMatch(/four-letter feature tags/);
    expect(validateStyleValue('fontVariationSettings', '"slnt" -10, "wdth" 87.5')).toBeNull();
    expect(validateStyleValue('fontVariationSettings', 'normal')).toBeNull();
    expect(validateStyleValue('fontFeatureSettings', 'normal')).toBeNull();
    expect(validateStyleValue('fontVariationSettings', '"slnt"')).toMatch(/four-letter axis tags/);
  });

  it('follow a text style given to the element, and its own longhands still win over the style', () => {
    expect(styleToCss('textStyle', { token: 'text.h3' })).toEqual(
      expect.arrayContaining([
        'font-feature-settings: var(--so-text-h3-features, normal)',
        'font-variation-settings: var(--so-text-h3-variations, normal)'
      ])
    );
  });
});
