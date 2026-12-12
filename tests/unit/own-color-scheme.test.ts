/**
 * The author's own color schemes (#5601, engine/own-color-scheme.ts): the site's colors kept as a scheme, chosen as one
 * step that replaces the palette like a style variation and records it as the look the site starts from, matched
 * against the site's colors for Style variations' ring, and shown on the canvas before it is chosen.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { siteTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { applyColorScheme, captureColorScheme, colorSchemeMatches } from '@engine/own-color-scheme';
import { variationPreviewRules } from '../../src/renderer/src/lib/token-preview';
import type { SchemeColors } from '@shared/style-preset';

const ID = 'ss_0123456789abcdef';
const site = () => createStarterState('business', 'Coast', false);
const run = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const choose = (s: ProjectState, colors: SchemeColors, name = 'Coast', schemeId = ID) =>
  run(s, [{ type: 'token.applyColorScheme', schemeId, name, colors }]);
const themeColors = (s: ProjectState) => siteTheme(s).tokens.filter((t) => t.group === 'color');

describe('capturing a color scheme', () => {
  it('keeps every color of the theme as the color it shows, the unchanged ones too, a link the author made included', () => {
    const s = run(site(), [
      { type: 'token.set', tokenId: 'color.brand', value: '#0a7a8f' },
      { type: 'token.set', tokenId: 'color.accent', value: { token: 'color.brand' } }
    ]);
    const colors = captureColorScheme(s);
    expect(Object.keys(colors).sort()).toEqual(
      themeColors(s)
        .map((t) => t.id)
        .sort()
    );
    expect(colors['color.brand']).toBe('#0a7a8f');
    // A link the author made is saved as its color: choosing the scheme can't loop with another site's own links.
    expect(colors['color.accent']).toBe('#0a7a8f');
    for (const id of ['color.background', 'color.text', 'color.button-secondary'])
      expect(colors[id]).toBe(themeColors(s).find((t) => t.id === id)!.value);
    expect(colorSchemeMatches(s, colors)).toBe(true);
  });

  it('saves a color following one of the site’s own as the color it leads to', () => {
    const s = run(site(), [
      { type: 'token.create', group: 'color', label: 'Sea', value: '#0a7a8f' },
      { type: 'token.set', tokenId: 'color.brand', value: { token: 'color.custom-sea' } }
    ]);
    expect(captureColorScheme(s)['color.brand']).toBe('#0a7a8f');
    // Through two of the site's own colors, too.
    const twice = run(s, [
      { type: 'token.create', group: 'color', label: 'Deep', value: { token: 'color.custom-sea' } },
      { type: 'token.set', tokenId: 'color.accent', value: { token: 'color.custom-deep' } }
    ]);
    expect(captureColorScheme(twice)['color.accent']).toBe('#0a7a8f');
  });

  it('writes the site’s own colors into color text that reads them, so another site draws the same color', () => {
    const s = run(site(), [
      { type: 'token.create', group: 'color', label: 'Sea', value: '#0a7a8f' },
      { type: 'token.set', tokenId: 'color.brand', value: 'color-mix(in srgb, var(--so-color-custom-sea) 70%, white)' },
      { type: 'token.set', tokenId: 'color.accent', value: 'color-mix(in srgb, var(--so-color-brand) 50%, black)' }
    ]);
    const colors = captureColorScheme(s);
    expect(colors['color.brand']).toBe('color-mix(in srgb, #0a7a8f 70%, white)');
    // The theme's own colors are every site's on the theme: read as they are.
    expect(colors['color.accent']).toBe('color-mix(in srgb, var(--so-color-brand) 50%, black)');
    // The site it was saved from has those colors, so the scheme is the one in use there.
    expect(colorSchemeMatches(s, colors)).toBe(true);
    const other = choose(site(), colors);
    expect(other.tokens.overrides['color.brand']).toBe('color-mix(in srgb, #0a7a8f 70%, white)');
    // Written in whatever case `var` is in.
    const upper = run(s, [
      { type: 'token.set', tokenId: 'color.brand', value: 'color-mix(in srgb, VAR(--so-color-custom-sea) 70%, white)' }
    ]);
    expect(captureColorScheme(upper)['color.brand']).toBe('color-mix(in srgb, #0a7a8f 70%, white)');
  });

  it('refuses to keep a color reading one of the site’s own in a way it can’t write in, in one pass that never grows', () => {
    const sea = run(site(), [{ type: 'token.create', group: 'color', label: 'Sea', value: '#0a7a8f' }]);
    const fallback = run(sea, [
      { type: 'token.set', tokenId: 'color.brand', value: 'color-mix(in srgb, var(--so-color-custom-sea, red) 70%, white)' }
    ]);
    expect(() => captureColorScheme(fallback)).toThrow(/Brand reads your own color "Sea"/);
    const upperFallback = run(sea, [
      { type: 'token.set', tokenId: 'color.brand', value: 'color-mix(in srgb, VAR(--so-color-custom-sea, red) 70%, white)' }
    ]);
    expect(() => captureColorScheme(upperFallback)).toThrow(/Brand reads your own color "Sea"/);
    // Custom properties are case-sensitive: one the site doesn't have is no color of its own, and is kept as written.
    const other = 'color-mix(in srgb, var(--so-color-custom-SEA, red) 70%, white)';
    expect(captureColorScheme(run(sea, [{ type: 'token.set', tokenId: 'color.brand', value: other }]))['color.brand']).toBe(other);
    // A chain of the site's own colors, each reading the next twice, is refused rather than written out at every step.
    let chain = sea;
    for (const [label, next] of [
      ['Deep', 'sea'],
      ['Deeper', 'deep'],
      ['Deepest', 'deeper']
    ])
      chain = run(chain, [
        {
          type: 'token.create',
          group: 'color',
          label,
          value: `color-mix(in srgb, var(--so-color-custom-${next}) 50%, var(--so-color-custom-${next}))`
        }
      ]);
    const deep = run(chain, [
      { type: 'token.set', tokenId: 'color.brand', value: 'color-mix(in srgb, var(--so-color-custom-deepest) 50%, white)' }
    ]);
    expect(() => captureColorScheme(deep)).toThrow(/Brand reads your own color "Deepest"/);
    // A color read more times than a scheme has room for is refused before it is written out.
    let mix = '#0a7a8f';
    for (let i = 0; i < 8; i++) mix = `color-mix(in srgb, ${mix} 50%, white)`;
    const long = run(site(), [
      { type: 'token.create', group: 'color', label: 'Mist', value: mix },
      {
        type: 'token.set',
        tokenId: 'color.brand',
        value: 'color-mix(in srgb, var(--so-color-custom-mist) 50%, var(--so-color-custom-mist))'
      }
    ]);
    expect(mix.length).toBeGreaterThan(200);
    expect(() => captureColorScheme(long)).toThrow(/Brand's color is too long/);
    // A color that reads past its own room but writes in shorter is kept, however its reads fall.
    let reads = 'var(--so-color-custom-sea)';
    for (let i = 0; i < 8; i++) reads = `color-mix(in srgb, ${reads} 50%, var(--so-color-custom-sea))`;
    expect(reads.length).toBeGreaterThan(400);
    const short = captureColorScheme(run(sea, [{ type: 'token.set', tokenId: 'color.brand', value: reads }]))['color.brand'] as string;
    expect(short).toBe(reads.replaceAll('var(--so-color-custom-sea)', '#0a7a8f'));
    expect(short.length).toBeLessThanOrEqual(400);
    // And one whose first read writes in past the room, when the reads after it give the room back.
    let big = '#0a7a8f';
    for (let i = 0; i < 4; i++) big = `color-mix(in srgb, ${big} 50%, white)`;
    let seas = 'var(--so-color-custom-sea)';
    for (let i = 0; i < 5; i++) seas = `color-mix(in srgb, ${seas} 50%, var(--so-color-custom-sea))`;
    const swing = `color-mix(in srgb, var(--so-color-custom-big) 50%, ${seas})`;
    const swung = run(sea, [
      { type: 'token.create', group: 'color', label: 'Big', value: big },
      { type: 'token.set', tokenId: 'color.brand', value: swing }
    ]);
    const expected = swing.replace('var(--so-color-custom-big)', big).replaceAll('var(--so-color-custom-sea)', '#0a7a8f');
    expect(swing.length - 'var(--so-color-custom-big)'.length + big.length).toBeGreaterThan(400);
    expect(expected.length).toBeLessThanOrEqual(400);
    expect(captureColorScheme(swung)['color.brand']).toBe(expected);
    // One of the site's own colors reading a variable only this project sets isn't written in anywhere.
    const local = run(site(), [
      { type: 'token.create', group: 'color', label: 'Local', value: 'color-mix(in srgb, var(--project-brand, red) 80%, white)' },
      { type: 'token.set', tokenId: 'color.accent', value: 'color-mix(in srgb, var(--so-color-custom-local) 50%, white)' }
    ]);
    expect(() => captureColorScheme(local)).toThrow(/Accent reads your own color "Local"/);
    // Nor one reading a variable after one the theme writes: only the theme's colors are every site's.
    const after = run(site(), [
      {
        type: 'token.create',
        group: 'color',
        label: 'Local',
        value: 'color-mix(in srgb, var(--so-color-brand) 50%, var(--project-brand, red))'
      },
      { type: 'token.set', tokenId: 'color.accent', value: 'color-mix(in srgb, var(--so-color-custom-local) 50%, white)' }
    ]);
    expect(() => captureColorScheme(after)).toThrow(/Accent reads your own color "Local"/);
  });

  it('writes in one of the site’s own colors that reads only the theme’s, which every site on the theme has', () => {
    const s = run(site(), [
      { type: 'token.create', group: 'color', label: 'Sea', value: 'color-mix(in srgb, var(--so-color-brand) 50%, black)' },
      { type: 'token.set', tokenId: 'color.accent', value: 'color-mix(in srgb, var(--so-color-custom-sea) 80%, white)' }
    ]);
    const colors = captureColorScheme(s);
    expect(colors['color.accent']).toBe('color-mix(in srgb, color-mix(in srgb, var(--so-color-brand) 50%, black) 80%, white)');
    expect(colorSchemeMatches(s, colors)).toBe(true);
    // Chosen on another site, it reads that site's Brand.
    const other = choose(site(), colors);
    expect(other.tokens.overrides['color.accent']).toBe(colors['color.accent']);
    expect(colorSchemeMatches(other, colors)).toBe(true);
  });
});

describe('choosing a color scheme', () => {
  const coast = (() => {
    const s = run(site(), [
      { type: 'token.set', tokenId: 'color.brand', value: '#0a7a8f' },
      { type: 'token.set', tokenId: 'color.background', value: '#f4fbfc' }
    ]);
    return captureColorScheme(s);
  })();

  it('replaces the palette of a style variation in one step, records the scheme as the start, and leaves the result valid', () => {
    const night = run(site(), [{ type: 'theme.applyVariation', variationId: 'night' }]);
    const after = choose(night, coast);
    expect(after.tokens.overrides['color.brand']).toBe('#0a7a8f');
    expect(after.tokens.overrides['color.background']).toBe('#f4fbfc');
    // Night's text color is gone: the theme's own is the scheme's.
    expect(after.tokens.overrides['color.text']).toBeUndefined();
    // Night's display font, as Night set it, goes back to the theme's with the look it came with.
    expect(after.tokens.overrides['font.display']).toBeUndefined();
    expect(after.tokens.variation).toEqual({
      id: ID,
      name: 'Coast',
      tokens: { 'color.brand': '#0a7a8f', 'color.background': '#f4fbfc' }
    });
    expect(colorSchemeMatches(after, coast)).toBe(true);
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('keeps the author’s other changes: a font changed since the variation, spacing, their own styles and the dark palette', () => {
    const s = run(site(), [
      { type: 'theme.applyVariation', variationId: 'night' },
      { type: 'token.set', tokenId: 'font.display', value: "Georgia, 'Times New Roman', serif" },
      { type: 'token.set', tokenId: 'space.md', value: '20px' },
      { type: 'token.create', group: 'color', label: 'Sea', value: '#123456' },
      { type: 'token.create', group: 'space', label: 'Gutter', value: '18px' },
      { type: 'token.setColorScheme', mode: 'system' },
      { type: 'token.set', tokenId: 'color.brand', value: '#4fd1e4', scheme: 'dark' }
    ]);
    const after = choose(s, coast);
    expect(after.tokens.overrides['font.display']).toBe("Georgia, 'Times New Roman', serif");
    expect(after.tokens.overrides['space.md']).toBe('20px');
    expect(after.tokens.custom).toEqual(s.tokens.custom);
    expect(after.tokens.darkOverrides).toEqual(s.tokens.darkOverrides);
    expect(after.tokens.colorSchemeMode).toBe('system');
  });

  it('is replaced whole by a variation, and by the theme’s own look, with no color of it left behind', () => {
    const onCoast = choose(site(), coast);
    const terracotta = run(onCoast, [{ type: 'theme.applyVariation', variationId: 'terracotta' }]);
    expect(terracotta.tokens.overrides['color.brand']).toBe('#9a4521');
    expect(terracotta.tokens.variation?.id).toBe('terracotta');
    const own = run(choose(site(), coast), [{ type: 'theme.applyVariation', variationId: null }]);
    expect(own.tokens.overrides['color.brand']).toBeUndefined();
    expect(own.tokens.overrides['color.background']).toBeUndefined();
    expect(own.tokens.variation).toBeUndefined();
  });

  it('puts an edited color back when chosen again (restore), and a site matching it no longer once a color changes', () => {
    const onCoast = choose(site(), coast);
    const edited = run(onCoast, [{ type: 'token.set', tokenId: 'color.brand', value: '#ff0000' }]);
    expect(colorSchemeMatches(edited, coast)).toBe(false);
    expect(edited.tokens.variation?.id).toBe(ID);
    // A color no edit touched counts too.
    expect(colorSchemeMatches(run(onCoast, [{ type: 'token.set', tokenId: 'color.text', value: '#222222' }]), coast)).toBe(false);
    const restored = choose(edited, coast);
    expect(restored.tokens.overrides['color.brand']).toBe('#0a7a8f');
    expect(restored.tokens.overrides['color.background']).toBe('#f4fbfc');
    expect(colorSchemeMatches(restored, coast)).toBe(true);
  });

  it('follows links between the theme’s colors, after its values, even where the old colors linked the other way', () => {
    const s = run(site(), [{ type: 'token.set', tokenId: 'color.brand', value: { token: 'color.accent' } }]);
    const linked: SchemeColors = { ...captureColorScheme(site()), 'color.accent': { token: 'color.brand' } };
    const after = choose(s, linked);
    expect(after.tokens.overrides['color.accent']).toEqual({ token: 'color.brand' });
    expect(after.tokens.overrides['color.brand']).toBeUndefined();
  });

  it('refuses a scheme with none of the theme’s colors, a damaged one, or a link to a color the theme lacks, changing nothing', () => {
    const s = site();
    expect(() => choose(s, { 'color.nothing-here': '#000000' })).toThrow(/none of/);
    expect(() => run(s, [{ type: 'token.applyColorScheme', schemeId: ID, name: 'Coast', colors: { 'color.brand': 7 } }])).toThrow(
      /damaged/
    );
    expect(() => run(s, [{ type: 'token.applyColorScheme', schemeId: 'nope', name: 'Coast', colors: coast }])).toThrow(/library/);
    expect(() => run(s, [{ type: 'token.applyColorScheme', schemeId: ID, name: '   ', colors: coast }])).toThrow(/name/);
    expect(() => choose(s, { ...coast, 'color.brand': { token: 'color.custom-sea' } })).toThrow(/doesn't have/);
    expect(() => choose(s, { ...coast, 'color.brand': 'not a color' })).toThrow();
    expect(s.tokens.variation).toBeUndefined();
    expect(s.tokens.overrides['color.brand']).toBeUndefined();
  });

  it('applies on a copy exactly as the operation does', () => {
    const s = run(site(), [{ type: 'theme.applyVariation', variationId: 'night' }]);
    const copy: ProjectState = { ...s, tokens: structuredClone(s.tokens) };
    applyColorScheme(copy, { id: ID, name: 'Coast', colors: coast });
    expect(copy.tokens).toEqual(choose(s, coast).tokens);
  });
});

describe('showing a color scheme on the canvas before it is chosen', () => {
  it('declares the scheme’s colors and the colors of the look it replaces, without changing the project', () => {
    const s = run(site(), [{ type: 'theme.applyVariation', variationId: 'night' }]);
    const before = structuredClone(s.tokens);
    const colors = { ...captureColorScheme(site()), 'color.brand': '#0a7a8f' };
    const rules = variationPreviewRules(s, siteTheme(s), { id: ID, name: 'Coast', colors }, { unchanged: false });
    const decls = new Map((rules ?? []).flatMap((r) => r.decls));
    expect(decls.get('--so-color-brand')).toBe('#0a7a8f');
    // Night's background goes back to the theme's, which the scheme keeps.
    expect(decls.get('--so-color-background')).toBe(themeColors(s).find((t) => t.id === 'color.background')!.value);
    expect(s.tokens).toEqual(before);
  });

  it('shows nothing for a scheme the site already has', () => {
    const colors = { ...captureColorScheme(site()), 'color.brand': '#0a7a8f' };
    const s = choose(site(), colors);
    expect(variationPreviewRules(s, siteTheme(s), { id: ID, name: 'Coast', colors }, { unchanged: false })).toBeNull();
  });
});
