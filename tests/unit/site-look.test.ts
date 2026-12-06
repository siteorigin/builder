import { describe, expect, it } from 'vitest';
import { siteLookVars, variationSwatches } from '../../src/renderer/src/lib/site-look';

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
    expect(variationSwatches(tokens, { tokens: { 'color.accent': '#ff0000' } })[2]).toBe('#ff0000');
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
});
