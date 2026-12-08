import { describe, expect, it } from 'vitest';
import type { AssetRecord, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { installedFonts } from '@catalogue/fonts';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject } from '@generator/index';
import { fontDisplayFor, importedFontStack } from '@shared/fonts';
import { validateOperation } from '@shared/ops';

const fresh = () => createStarterState('business', 'Fonts', false);
const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const tokensCss = (s: ProjectState) => generateProject(s).get('src/lib/siteorigin/styles/tokens.css')!;
const face = (id: string, family = 'Brand Sans'): AssetRecord => ({
  id,
  name: `${family} 400`,
  file: `static/assets/brand-${id}-1a2b3c4d.woff2`,
  mime: 'font/woff2',
  bytes: 1000,
  hash: `hash-${id}`,
  kind: 'font',
  createdAt: '2026-01-01T00:00:00.000Z',
  font: { family, weight: '400', style: 'normal' }
});
/** The font-display of every @font-face rule of a family in the site's stylesheet. */
const displays = (css: string, family: string) =>
  [...css.matchAll(/@font-face \{[^}]*\}/g)]
    .map((m) => m[0])
    .filter((rule) => rule.includes(`font-family: '${family}';`))
    .map((rule) => /font-display: ([a-z]+);/.exec(rule)?.[1]);

describe('how each web font loads (font-display, #4528)', () => {
  it('writes the chosen font-display into every @font-face rule of an imported family, and swap for the rest', () => {
    let s = apply(fresh(), [
      { type: 'asset.add', asset: face('f1') },
      { type: 'asset.add', asset: { ...face('f2'), font: { family: 'Brand Sans', weight: '700', style: 'italic' } } },
      { type: 'asset.add', asset: face('f3', 'Other Face') },
      { type: 'token.set', tokenId: 'font.display', value: importedFontStack('Brand Sans') },
      { type: 'token.set', tokenId: 'font.body', value: importedFontStack('Other Face') }
    ]);
    expect(displays(tokensCss(s), 'Brand Sans')).toEqual(['swap', 'swap']);
    // Any case names the family; the choice is kept under its CSS name, case folded.
    s = apply(s, [{ type: 'token.setFontDisplay', family: 'BRAND sans', display: 'optional' }]);
    expect(s.tokens.fontDisplay).toEqual({ 'brand sans': 'optional' });
    const css = tokensCss(s);
    expect(displays(css, 'Brand Sans')).toEqual(['optional', 'optional']);
    expect(displays(css, 'Other Face')).toEqual(['swap']);
    // Swap, or null, is the default, so either takes the choice away.
    expect(apply(s, [{ type: 'token.setFontDisplay', family: 'Brand Sans', display: 'swap' }]).tokens.fontDisplay).toBeUndefined();
    expect(apply(s, [{ type: 'token.setFontDisplay', family: 'Brand Sans', display: null }]).tokens.fontDisplay).toBeUndefined();
  });

  it("writes it into a theme font's rules, named by its CSS family or the name a person knows it by", () => {
    const theme = installedFonts(fresh())[0];
    const s0 = apply(fresh(), [{ type: 'token.set', tokenId: 'font.display', value: theme.stack }]);
    expect(displays(tokensCss(s0), theme.family).every((d) => d === 'swap')).toBe(true);
    const s = apply(s0, [{ type: 'token.setFontDisplay', family: theme.name, display: 'fallback' }]);
    expect(fontDisplayFor(s.tokens, theme.family)).toBe('fallback');
    const rules = displays(tokensCss(s), theme.family);
    expect(rules.length).toBeGreaterThan(0);
    expect(rules.every((d) => d === 'fallback')).toBe(true);
  });

  it('refuses a family the site has no file for, and a way of loading that is not one', () => {
    expect(() => apply(fresh(), [{ type: 'token.setFontDisplay', family: 'Georgia', display: 'block' }])).toThrow(
      /not one of this site's web fonts/
    );
    expect(validateOperation({ type: 'token.setFontDisplay', family: 'Brand Sans', display: 'fast' }).ok).toBe(false);
    for (const display of ['swap', 'optional', 'fallback', 'block', 'auto', null])
      expect(validateOperation({ type: 'token.setFontDisplay', family: 'Brand Sans', display }).ok).toBe(true);
  });

  it('is put back to swap with the rest of the site styles', () => {
    const s = apply(fresh(), [
      { type: 'asset.add', asset: face('f1') },
      { type: 'token.setFontDisplay', family: 'Brand Sans', display: 'block' }
    ]);
    expect(s.tokens.fontDisplay).toEqual({ 'brand sans': 'block' });
    expect(apply(s, [{ type: 'token.resetAll' }]).tokens.fontDisplay).toBeUndefined();
  });

  it('keeps each family its own choice: one taken back leaves the others, and a name spaced differently is another family', () => {
    const s = apply(fresh(), [
      { type: 'asset.add', asset: face('f1') },
      { type: 'asset.add', asset: face('f2', 'Brand  Sans') },
      { type: 'token.set', tokenId: 'font.display', value: "'Brand Sans', 'Brand  Sans', serif" },
      { type: 'token.setFontDisplay', family: 'Brand Sans', display: 'auto' },
      { type: 'token.setFontDisplay', family: 'Brand  Sans', display: 'block' }
    ]);
    expect(s.tokens.fontDisplay).toEqual({ 'brand sans': 'auto', 'brand  sans': 'block' });
    const css = tokensCss(s);
    expect(displays(css, 'Brand Sans')).toEqual(['auto']);
    expect(displays(css, 'Brand  Sans')).toEqual(['block']);
    expect(apply(s, [{ type: 'token.setFontDisplay', family: 'Brand Sans', display: null }]).tokens.fontDisplay).toEqual({
      'brand  sans': 'block'
    });
  });

  it('moves the choice with a family renamed in Assets, unless the new name has its own', () => {
    const s = apply(fresh(), [
      { type: 'asset.add', asset: face('f1') },
      { type: 'token.set', tokenId: 'font.display', value: importedFontStack('Brand Sans') },
      { type: 'token.setFontDisplay', family: 'Brand Sans', display: 'optional' }
    ]);
    const rename = (to: string) => ({
      type: 'asset.update' as const,
      assetId: 'f1',
      font: { family: to, weight: '400', style: 'normal' as const }
    });
    const renamed = apply(s, [rename('Brand Text')]);
    expect(renamed.tokens.fontDisplay).toEqual({ 'brand text': 'optional' });
    expect(displays(tokensCss(renamed), 'Brand Text')).toEqual(['optional']);
    const taken = apply(s, [
      { type: 'asset.add', asset: face('f2', 'Brand Text') },
      { type: 'token.setFontDisplay', family: 'Brand Text', display: 'block' }
    ]);
    expect(apply(taken, [rename('Brand Text')]).tokens.fontDisplay).toEqual({ 'brand sans': 'optional', 'brand text': 'block' });
  });

  it('never lets a hand-edited value reach the stylesheet, and says so when the project is checked', () => {
    const s = apply(fresh(), [
      { type: 'asset.add', asset: face('f1') },
      { type: 'token.set', tokenId: 'font.display', value: importedFontStack('Brand Sans') }
    ]);
    s.tokens.fontDisplay = { 'brand sans': 'swap; } body { color: red' as never };
    expect(displays(tokensCss(s), 'Brand Sans')).toEqual(['swap']);
    expect(tokensCss(s)).not.toContain('color: red');
    expect(validateState(s).some((d) => /loads in tokens\.json/.test(d.message))).toBe(true);
    s.tokens.fontDisplay = ['block'] as never;
    expect(fontDisplayFor(s.tokens, 'Brand Sans')).toBe('swap');
    expect(validateState(s).some((d) => /How fonts load in tokens\.json/.test(d.message))).toBe(true);
    // An edit of another family drops the value that is no way of loading.
    s.tokens.fontDisplay = { 'brand sans': 'nope' as never };
    const after = apply(s, [
      { type: 'asset.add', asset: face('f9', 'Next Face') },
      { type: 'token.setFontDisplay', family: 'Next Face', display: 'optional' }
    ]);
    expect(after.tokens.fontDisplay).toEqual({ 'next face': 'optional' });
  });
});

describe('an ordered fallback stack reaches the site (#4528)', () => {
  it('keeps the fallbacks in the order given in the CSS variable, and ships a theme font named only as a fallback', () => {
    const s0 = fresh();
    const tail = installedFonts(s0)[1];
    const s = apply(fresh(), [{ type: 'asset.add', asset: face('f1') }]);
    const stack = `'Brand Sans', 'Noto Sans JP', '${tail.family}', serif`;
    const after = apply(s, [{ type: 'token.set', tokenId: 'font.body', value: stack }]);
    const css = tokensCss(after);
    expect(css).toContain(`--so-font-body: ${stack};`);
    expect(displays(css, tail.family).length).toBeGreaterThan(0);
  });
});
