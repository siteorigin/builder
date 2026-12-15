import { describe, expect, it } from 'vitest';
import { siteLookVars, variationColors, variationFonts, variationHeadingStack, variationSwatches } from '@catalogue/site-look';

const tokens = [
  { id: 'color.background', value: '#ffffff' },
  { id: 'color.text', value: '#111111' },
  { id: 'color.brand', value: '#0000ff' },
  { id: 'font.display', value: 'serif' }
];
const night = { tokens: { 'color.background': '#000000', 'color.brand': '#00ff00' } };

describe('New Project style look', () => {
  it('uses the theme tokens without a variation', () => {
    expect(siteLookVars(tokens)).toMatchObject({ '--site-bg': '#ffffff', '--site-text': '#111111' });
    expect(variationSwatches(tokens)).toEqual(['#ffffff', '#111111', '#0000ff']);
  });
  it('lays a variation over the theme tokens', () => {
    expect(siteLookVars(tokens, night)).toMatchObject({ '--site-bg': '#000000', '--site-text': '#111111', '--site-display': 'serif' });
    expect(siteLookVars(tokens, { tokens: { 'font.display': 'mono' } })).toMatchObject({ '--site-display': 'mono' });
    expect(variationSwatches(tokens, night)).toEqual(['#000000', '#111111', '#00ff00']);
    // An accent is a chip of its own after the brand, never in its place.
    expect(variationSwatches(tokens, { tokens: { 'color.accent': '#ff0000' } })).toEqual(['#ffffff', '#111111', '#0000ff', '#ff0000']);
  });
  it('follows long token reference chains', () => {
    const chain = Object.fromEntries(
      [1, 2, 3, 4, 5, 6].map((n) => [n === 1 ? 'color.background' : `a${n - 1}`, { token: n === 6 ? 'color.text' : `a${n}` }])
    );
    expect(variationSwatches(tokens, { tokens: chain })[0]).toBe('#111111');
  });
  it('follows token references', () => {
    expect(variationSwatches(tokens, { tokens: { 'color.background': { token: 'color.text' } } })[0]).toBe('#111111');
  });
  it('keeps each colour in its role when a style sets only some (#5947)', () => {
    // Only a brand and its text, with no theme to fill the rest: nothing moves into the background's place.
    expect(variationColors([], { tokens: { 'color.brand': '#8c3b4a', 'color.on-brand': '#ffffff' } })).toEqual({
      background: undefined,
      text: undefined,
      brand: '#8c3b4a',
      accent: undefined,
      onBrand: '#ffffff'
    });
    expect(variationColors(tokens, night)).toMatchObject({ background: '#000000', text: '#111111', brand: '#00ff00', accent: undefined });
    // The compact list still leaves out what is unset, in the pickers' order.
    expect(variationSwatches([], { tokens: { 'color.brand': '#8c3b4a' } })).toEqual(['#8c3b4a']);
  });

  it('gives the stack a style sets headings in, through references, and nothing for none (#6723)', () => {
    expect(variationHeadingStack(tokens)).toBe('serif');
    expect(variationHeadingStack(tokens, { tokens: { 'font.display': "'Lora', serif" } })).toBe("'Lora', serif");
    expect(
      variationHeadingStack([...tokens, { id: 'font.body', value: 'sans-serif' }], { tokens: { 'font.display': { token: 'font.body' } } })
    ).toBe('sans-serif');
    expect(
      variationHeadingStack([...tokens, { id: 'font.body', value: 'sans-serif' }, { id: 'font.alt', value: { token: 'font.body' } }], {
        tokens: { 'font.display': { token: 'font.alt' } }
      })
    ).toBe('sans-serif');
    // A variation that sets colors alone keeps the theme's heading font; a stack is given trimmed.
    expect(variationHeadingStack(tokens, night)).toBe('serif');
    expect(variationHeadingStack(tokens, { tokens: { 'font.display': '  serif  ' } })).toBe('serif');
    expect(variationHeadingStack(tokens.filter((t) => t.id !== 'font.display'))).toBeUndefined();
    expect(variationHeadingStack(tokens, { tokens: { 'font.display': '  ' } })).toBeUndefined();
  });
  it('names the fonts a style sets headings and text in (#5150)', () => {
    const fonts = [
      { family: 'Inter Variable', name: 'Inter', stack: "'Inter Variable', 'Inter', sans-serif" },
      { family: 'Lora Variable', name: 'Lora', stack: "'Lora Variable', Georgia, serif" }
    ];
    const typed = [
      { id: 'font.display', value: "'Lora Variable', Georgia, serif" },
      { id: 'font.body', value: { token: 'font.base' } },
      { id: 'font.base', value: "'Inter Variable', 'Inter', sans-serif" }
    ];
    // By the theme's names for them, following references.
    expect(variationFonts(typed, fonts)).toEqual([
      { role: 'display', name: 'Lora', stack: "'Lora Variable', Georgia, serif" },
      { role: 'body', name: 'Inter', stack: "'Inter Variable', 'Inter', sans-serif" }
    ]);
    // A style's own font over the theme's; one the theme doesn't name is called by its stack's first family.
    expect(variationFonts(typed, fonts, { tokens: { 'font.display': '"Space Mono", monospace' } })[0]).toEqual({
      role: 'display',
      name: 'Space Mono',
      stack: '"Space Mono", monospace'
    });
    // A stack the theme writes otherwise still finds its font by its first family, case ignored; a quoted family
    // holding a comma is one family.
    expect(variationFonts(typed, fonts, { tokens: { 'font.display': '"lora variable", serif' } })[0].name).toBe('Lora');
    expect(variationFonts(typed, fonts, { tokens: { 'font.display': '"Display, Condensed", serif' } })[0].name).toBe('Display, Condensed');
    // One font for both is said once; none at all, nothing.
    expect(variationFonts(typed, fonts, { tokens: { 'font.display': { token: 'font.base' } } })).toEqual([
      { role: 'both', name: 'Inter', stack: "'Inter Variable', 'Inter', sans-serif" }
    ]);
    expect(variationFonts(tokens.slice(0, 3), fonts)).toEqual([]);
  });
});
