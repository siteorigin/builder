/**
 * Adopting a design variation (#5177, src/engine/adopt-variation.ts): the site with the styles, sections and pages
 * picked from a branch's design, and whatever those need that the site lacks, worked out from the two sites alone; or
 * the whole design, keeping what is the project's rather than its design.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, OwnerRef, ProjectState, TextStyleValue } from '@shared/types';
import { adoptPicked, adoptWhole, carriedOverEdits, withDarkPalette, wholeOnlyChanges } from '@engine/adopt-variation';
import { variationSides } from '@engine/variation-sides';
import { diffDesign, type DesignSide } from '@engine/design-diff';
import { effectiveTokens } from '@engine/effective-tokens';
import { offeredPick, otherThemeRefusal } from '@shared/variation-adopt';
import { MAX_STYLE_PRESETS } from '@shared/element-presets';
import { tokenVar } from '@shared/styles';
import { getTheme } from '@catalogue/index';

const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const owner = (s: ProjectState): OwnerRef => ({ kind: 'page', id: s.site.homePageId });
const image = (id: string, hash = id): AssetRecord => ({
  id,
  name: id,
  file: `static/assets/${id}.jpg`,
  mime: 'image/jpeg',
  bytes: 10,
  hash,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z'
});

/** A blank site with two sections on Home, n_alpha and n_omega. */
function site(): ProjectState {
  const s = createStarterState('blank', 'Coast', false);
  return apply(s, [
    { type: 'node.insert', owner: owner(s), parentId: null, newNodeId: 'n_alpha', componentId: 'layout.section' },
    { type: 'node.insert', owner: owner(s), parentId: null, newNodeId: 'n_omega', componentId: 'layout.section' }
  ]);
}
const roots = (s: ProjectState) => s.pages[s.site.homePageId].rootIds;
/** `s` with an image showing `assetId` in section `sectionId`. */
const withImage = (s: ProjectState, sectionId: string, assetId: string, nodeId: string) =>
  apply(s, [
    { type: 'node.insert', owner: owner(s), parentId: sectionId, slot: 'content', newNodeId: nodeId, primitive: 'image' },
    { type: 'node.setContent', owner: owner(s), nodeId, field: 'image', value: { assetId, alt: 'Shore' } }
  ]);
const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('Expected a refusal');
};

describe('adopting picked styles (#5177)', () => {
  it('takes a picked style as the variation sets it, leaving every other style as the site has it', () => {
    const current = site();
    const source = apply(current, [
      { type: 'token.set', tokenId: 'color.brand', value: '#112233' },
      { type: 'token.set', tokenId: 'color.accent', value: '#445566' }
    ]);
    const { state, carried } = adoptPicked(current, source, { tokens: ['color.brand'] }, 'Bold');
    expect(state.tokens.overrides['color.brand']).toBe('#112233');
    expect(state.tokens.overrides['color.accent']).toEqual(current.tokens.overrides['color.accent']);
    expect(carried.tokens).toEqual([]);
    // Nothing of either site was changed.
    expect(current.tokens.overrides['color.brand']).not.toBe('#112233');
  });

  it('clears a style the variation leaves at its theme’s value', () => {
    const current = apply(site(), [{ type: 'token.set', tokenId: 'color.brand', value: '#abcdef' }]);
    const source = site();
    const { state } = adoptPicked(current, source, { tokens: ['color.brand'] }, 'Plain');
    expect(Object.hasOwn(state.tokens.overrides, 'color.brand')).toBe(Object.hasOwn(source.tokens.overrides, 'color.brand'));
    expect(state.tokens.overrides['color.brand']).toEqual(source.tokens.overrides['color.brand']);
  });

  it('brings the styles a picked one links to that the site sets otherwise, so it shows as in the variation', () => {
    const current = site();
    const source = apply(current, [
      { type: 'token.set', tokenId: 'color.brand', value: '#0a0b0c' },
      { type: 'token.set', tokenId: 'color.accent', value: { token: 'color.brand' } }
    ]);
    const { state, carried } = adoptPicked(current, source, { tokens: ['color.accent'] }, 'Bold');
    expect(state.tokens.overrides['color.accent']).toEqual({ token: 'color.brand' });
    expect(state.tokens.overrides['color.brand']).toBe('#0a0b0c');
    expect(carried.tokens).toEqual(['color.brand']);
  });

  it('turns on the variation’s palettes when they are picked, with its dark palette as it shows it', () => {
    // Dark colours staged here, waiting for the palette to be turned on.
    const current = structuredClone(site());
    current.tokens.darkOverrides = { 'color.brand': '#010101' };
    current.tokens.darkPending = true;
    const source = structuredClone(apply(site(), [{ type: 'token.setColorScheme', mode: 'system' }]));
    // Brand in the dark is its light colour in the variation: no dark colour of its own.
    delete source.tokens.darkOverrides!['color.brand'];
    // A colour of the variation's own given only a dark colour.
    source.tokens.custom.push({ id: 'color.mist', label: 'Mist', group: 'color', value: '#eeeeee' });
    source.tokens.darkOverrides!['color.mist'] = '#222222';
    // And one a dark colour links to.
    source.tokens.custom.push({ id: 'color.fog', label: 'Fog', group: 'color', value: '#dddddd' });
    source.tokens.darkOverrides!['color.accent'] = { token: 'color.fog' };
    const { state, carried } = adoptPicked(current, source, { tokens: ['color.brand'], colorScheme: true }, 'Night');
    expect(state.tokens.colorSchemeMode).toBe('system');
    expect(state.tokens.darkOverrides).toEqual(source.tokens.darkOverrides);
    expect(state.tokens.darkPending).toBeUndefined();
    expect(state.tokens.custom.find((t) => t.id === 'color.mist')).toEqual(source.tokens.custom.find((t) => t.id === 'color.mist'));
    expect(carried.tokens.sort()).toEqual(['color.fog', 'color.mist']);
  });

  it('leaves the site’s dark colour as it is for a colour picked from a branch that shows no dark palette', () => {
    const current = structuredClone(apply(site(), [{ type: 'token.setColorScheme', mode: 'system' }]));
    current.tokens.darkOverrides = { ...current.tokens.darkOverrides, 'color.brand': '#000111' };
    // The branch turned its dark palette off, keeping the dark colours it had.
    const source = structuredClone(apply(current, [{ type: 'token.set', tokenId: 'color.brand', value: '#123456' }]));
    source.tokens.colorSchemeMode = 'single';
    // Its kept dark Brand links to Accent, which it sets otherwise: nothing the list shows, so nothing that comes.
    source.tokens.overrides['color.accent'] = '#abcabc';
    source.tokens.darkOverrides = { ...source.tokens.darkOverrides, 'color.brand': { token: 'color.accent' } };
    const { state } = adoptPicked(current, source, { tokens: ['color.brand'] }, 'Day');
    expect(state.tokens.overrides['color.brand']).toBe('#123456');
    expect(state.tokens.darkOverrides?.['color.brand']).toBe('#000111');
    expect(state.tokens.overrides['color.accent']).toEqual(current.tokens.overrides['color.accent']);
  });

  it('takes a colour of the site’s own away with its dark colour, the variation showing no dark palette', () => {
    const current = structuredClone(apply(site(), [{ type: 'token.setColorScheme', mode: 'system' }]));
    current.tokens.custom.push({ id: 'color.mist', label: 'Mist', group: 'color', value: '#eeeeee' });
    current.tokens.darkOverrides = { ...current.tokens.darkOverrides, 'color.mist': '#111111', 'color.brand': '#000111' };
    const source = structuredClone(current);
    source.tokens.colorSchemeMode = 'single';
    source.tokens.custom = source.tokens.custom.filter((t) => t.id !== 'color.mist');
    const { state } = adoptPicked(current, source, { tokens: ['color.mist'] }, 'Day');
    expect(state.tokens.custom.some((t) => t.id === 'color.mist')).toBe(false);
    expect(Object.hasOwn(state.tokens.darkOverrides ?? {}, 'color.mist')).toBe(false);
    // Every other dark colour stays.
    expect(state.tokens.darkOverrides?.['color.brand']).toBe('#000111');
  });

  it('follows a link through a style the site has the same, to the one it has otherwise', () => {
    const both = apply(site(), [{ type: 'token.set', tokenId: 'color.brand', value: { token: 'color.text' } }]);
    const source = apply(both, [
      { type: 'token.set', tokenId: 'color.text', value: '#123456' },
      { type: 'token.set', tokenId: 'color.accent', value: { token: 'color.brand' } }
    ]);
    const { state, carried } = adoptPicked(both, source, { tokens: ['color.accent'] }, 'Bold');
    expect(state.tokens.overrides['color.text']).toBe('#123456');
    expect(carried.tokens).toEqual(['color.text']);
  });

  it('brings a style a picked one reads in its CSS text, and never takes away one CSS text here reads', () => {
    const current = site();
    const source = structuredClone(current);
    source.tokens.overrides['color.brand'] = '#0a0b0c';
    // As CSS reads it: any case, with a fallback or without.
    for (const read of [`VAR(${tokenVar('color.brand')}, red)`, `var(${tokenVar('color.brand')})`]) {
      source.tokens.overrides['color.accent'] = `color-mix(in srgb, ${read} 40%, white)`;
      const { state, carried } = adoptPicked(current, source, { tokens: ['color.accent'] }, 'Bold');
      expect(state.tokens.overrides['color.brand']).toBe('#0a0b0c');
      expect(carried.tokens).toEqual(['color.brand']);
    }

    const mine = structuredClone(current);
    mine.tokens.custom.push({ id: 'color.mist', label: 'Mist', group: 'color', value: '#eeeeee' });
    mine.site.globalCss = `.note { color: var(${tokenVar('color.mist')}); }`;
    expect(refusal(() => adoptPicked(mine, current, { tokens: ['color.mist'] }, 'Plain'))).toBe(
      "“Plain” has no “Mist” style, and here it is written into the site's custom CSS. Change those first."
    );
    // Nor one an element's default holds, as taking it away here refuses (#5386).
    const linked = structuredClone(current);
    linked.tokens.custom.push({ id: 'color.mist', label: 'Mist', group: 'color', value: '#eeeeee' });
    linked.tokens.elementDefaults = { h2: { color: { token: 'color.mist' } }, a: { color: { token: 'color.mist' } } };
    expect(refusal(() => adoptPicked(linked, current, { tokens: ['color.mist'] }, 'Plain'))).toBe(
      "“Plain” has no “Mist” style, and here it is the site's default for Heading 2, Links. Change those first."
    );
  });

  it('takes a style away with the section that was the last to write it into its CSS', () => {
    const source = site();
    const current = structuredClone(source);
    current.tokens.custom.push({ id: 'color.mist', label: 'Mist', group: 'color', value: '#eeeeee' });
    const alpha = current.pages[current.site.homePageId].nodes.n_alpha as { styles?: unknown };
    alpha.styles = { base: { color: `var(${tokenVar('color.mist')})` } };
    const home = current.site.homePageId;
    expect(refusal(() => adoptPicked(current, source, { tokens: ['color.mist'] }, 'Plain'))).toMatch(/^“Plain” has no “Mist” style/);
    const { state } = adoptPicked(current, source, { tokens: ['color.mist'], sections: [{ pageId: home, sectionId: 'n_alpha' }] }, 'Plain');
    expect(state.tokens.custom.some((t) => t.id === 'color.mist')).toBe(false);
    expect(state.pages[home].nodes.n_alpha).toEqual(source.pages[home].nodes.n_alpha);
  });

  it('sets a style the variation leaves at its theme’s value as that release of the theme had it', () => {
    const current = site();
    const brand = effectiveTokens(current).find((t) => t.id === 'color.brand')!;
    const themeTokens = [{ ...brand, value: '#999999' }];
    const { state } = adoptPicked(current, current, { tokens: ['color.brand'] }, 'Older', { themeTokens });
    expect(state.tokens.overrides['color.brand']).toBe('#999999');
    // The same release: nothing to set.
    const same = adoptPicked(current, current, { tokens: ['color.brand'] }, 'Same', { themeTokens: [brand] });
    expect(Object.hasOwn(same.state.tokens.overrides, 'color.brand')).toBe(false);
  });

  it('brings a style a picked one links to as the variation’s release of the theme had it', () => {
    const current = site();
    const source = apply(current, [{ type: 'token.set', tokenId: 'color.accent', value: { token: 'color.brand' } }]);
    const themeTokens = getTheme(current.site.themeId).tokens.map((t) => (t.id === 'color.brand' ? { ...t, value: '#999999' } : t));
    const { state, carried } = adoptPicked(current, source, { tokens: ['color.accent'] }, 'Older', { themeTokens });
    expect(state.tokens.overrides['color.brand']).toBe('#999999');
    expect(carried.tokens).toEqual(['color.brand']);
    // A link that release made itself, the variation leaving both at its theme's values.
    const linked = getTheme(current.site.themeId).tokens.map((t) =>
      t.id === 'color.brand' ? { ...t, value: '#999999' } : t.id === 'color.accent' ? { ...t, value: { token: 'color.brand' } } : t
    );
    const own = adoptPicked(current, current, { tokens: ['color.accent'] }, 'Older', { themeTokens: linked });
    expect(own.state.tokens.overrides['color.accent']).toEqual({ token: 'color.brand' });
    expect(own.state.tokens.overrides['color.brand']).toBe('#999999');
  });

  it('brings the font files a picked style uses that the site lacks, face by face', () => {
    const face = (id: string, weight: string, style: 'normal' | 'italic' = 'normal'): AssetRecord => ({
      id,
      name: `Fraunces ${weight} ${style}`,
      file: `static/assets/${id.replace('_', '-')}.woff2`,
      mime: 'font/woff2',
      bytes: 10,
      hash: id,
      kind: 'font',
      createdAt: '2026-01-01T00:00:00.000Z',
      font: { family: 'Fraunces', weight, style }
    });
    const base = site();
    // The same face, uploaded on each side under its own ID; and a bold one only the site has.
    const current = apply(base, [
      { type: 'asset.add', asset: face('a_mine400', '400') },
      { type: 'asset.add', asset: face('a_mine700', '700') }
    ]);
    const source = structuredClone(
      apply(base, [
        { type: 'asset.add', asset: face('a_f300', '300') },
        { type: 'asset.add', asset: face('a_f400', '400') },
        { type: 'asset.add', asset: face('a_f400i', '400', 'italic') }
      ])
    );
    source.tokens.overrides['font.display'] = "'Fraunces', Georgia, serif";
    const { carried, used } = adoptPicked(current, source, { tokens: ['font.display'] }, 'Bold');
    expect(carried.assets.sort()).toEqual(['a_f300', 'a_f400i']);
    // The faces the site has are used as they are, the bold one only it has too, so their files are checked.
    expect(used.sort()).toEqual(['a_f300', 'a_f400i', 'a_mine400', 'a_mine700']);
    // A text style's family names its fonts; its other metrics never do, `uppercase` naming no font Uppercase.
    const shouty = apply(current, [
      { type: 'asset.add', asset: { ...face('a_upper', '400'), font: { family: 'Uppercase', weight: '400', style: 'normal' } } }
    ]);
    const titled = structuredClone(shouty);
    const h1 = effectiveTokens(titled).find((t) => t.id === 'text.h1')!.value as TextStyleValue;
    titled.tokens.overrides['text.h1'] = { ...h1, family: "'Fraunces', serif", transform: 'uppercase' };
    expect(adoptPicked(shouty, titled, { tokens: ['text.h1'] }, 'Bold').used.sort()).toEqual(['a_mine400', 'a_mine700']);
    // A font left at its theme's value as the variation's release of the theme had it.
    const themeTokens = getTheme(current.site.themeId).tokens.map((t) =>
      t.id === 'font.display' ? { ...t, value: "'Fraunces', serif" } : t
    );
    // The branch has a face of its own that the site lacks: it comes with the style.
    const withLight = apply(current, [{ type: 'asset.add', asset: face('a_f300', '300') }]);
    const older = adoptPicked(current, withLight, { tokens: ['font.display'] }, 'Older', { themeTokens });
    expect(older.state.tokens.overrides['font.display']).toBe("'Fraunces', serif");
    expect(older.carried.assets).toEqual(['a_f300']);
    expect(older.used.sort()).toEqual(['a_f300', 'a_mine400', 'a_mine700']);
    // So it is for a style the picked one links to that the site has the same.
    const both = structuredClone(current);
    both.tokens.custom.push({ id: 'font.brandface', label: 'Brand face', group: 'font', value: "'Fraunces', serif" });
    const linking = structuredClone(both);
    linking.tokens.overrides['font.display'] = { token: 'font.brandface' };
    // The bold face is the site's alone.
    delete linking.assets.assets.a_mine700;
    expect(adoptPicked(both, linking, { tokens: ['font.display'] }, 'Bold').used.sort()).toEqual(['a_mine400', 'a_mine700']);
  });

  it('never takes a colour’s value for a font of the same name', () => {
    const current = site();
    const red: AssetRecord = {
      id: 'a_red',
      name: 'Red',
      file: 'static/assets/red-400.woff2',
      mime: 'font/woff2',
      bytes: 10,
      hash: 'red',
      kind: 'font',
      createdAt: '2026-01-01T00:00:00.000Z',
      font: { family: 'Red', weight: '400', style: 'normal' }
    };
    const source = apply(current, [
      { type: 'asset.add', asset: red },
      { type: 'token.set', tokenId: 'color.brand', value: 'red' }
    ]);
    const { carried, used } = adoptPicked(current, source, { tokens: ['color.brand'] }, 'Bold');
    expect(carried.assets).toEqual([]);
    expect(used).toEqual([]);
  });

  it('refuses styles one at a time from a variation on another theme', () => {
    const current = site();
    const source = apply(current, [{ type: 'token.set', tokenId: 'color.brand', value: '#112233' }]);
    source.site = { ...source.site, themeId: 'another-theme' };
    expect(refusal(() => adoptPicked(current, source, { tokens: ['color.brand'] }, 'Other'))).toBe(otherThemeRefusal('Other'));
  });
});

describe('adopting picked sections and pages (#5177)', () => {
  it('puts a changed section in place of the site’s, and a new one after the section before it in the variation', () => {
    const current = site();
    let source = withImage(apply(current, [{ type: 'asset.add', asset: image('a_tide') }]), 'n_alpha', 'a_tide', 'n_photo');
    source = apply(source, [
      { type: 'node.insert', owner: owner(source), parentId: null, index: 1, newNodeId: 'n_middle', componentId: 'layout.section' }
    ]);
    expect(roots(source)).toEqual(['n_alpha', 'n_middle', 'n_omega']);

    const changed = adoptPicked(current, source, { sections: [{ pageId: current.site.homePageId, sectionId: 'n_alpha' }] }, 'Bold');
    expect(roots(changed.state)).toEqual(['n_alpha', 'n_omega']);
    expect(changed.state.pages[current.site.homePageId].nodes.n_photo).toBeDefined();
    // The image it shows came with it, as the library had it in the variation.
    expect(changed.state.assets.assets.a_tide).toEqual(image('a_tide'));
    expect(changed.carried.assets).toEqual(['a_tide']);
    expect(changed.used).toEqual(['a_tide']);

    const added = adoptPicked(current, source, { sections: [{ pageId: current.site.homePageId, sectionId: 'n_middle' }] }, 'Bold');
    expect(roots(added.state)).toEqual(['n_alpha', 'n_middle', 'n_omega']);
    expect(added.state.pages[current.site.homePageId].nodes.n_photo).toBeUndefined();
    expect(added.carried.assets).toEqual([]);
    expect(added.used).toEqual([]);
    for (const s of [changed.state, added.state])
      expect(validateState(s, { sectionLinks: false }).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('brings the style presets a picked section’s elements link, with the styles they use (#5388)', () => {
    const current = site();
    const home = current.site.homePageId;
    let source = withImage(apply(current, [{ type: 'asset.add', asset: image('a_tide') }]), 'n_alpha', 'a_tide', 'n_photo');
    source = apply(source, [
      { type: 'token.create', group: 'color', label: 'Sea', value: '#0a4d68' },
      {
        type: 'stylePreset.create',
        presetId: 'sp_framed00',
        name: 'Framed',
        styles: { radius: '12px', background: { token: 'color.custom-sea' } }
      },
      { type: 'node.setStylePresets', owner: owner(source), nodeId: 'n_photo', presetIds: ['sp_framed00'] }
    ]);
    const pick = { sections: [{ pageId: home, sectionId: 'n_alpha' }] };
    const { state, carried } = adoptPicked(current, source, pick, 'Bold');
    expect(state.pages[home].nodes.n_photo.stylePresets).toEqual(['sp_framed00']);
    // Named as brought, so a preset the site removed since is never back unannounced (#5437).
    expect(carried.presets).toEqual(['sp_framed00']);
    const had = apply(current, [
      { type: 'token.create', group: 'color', label: 'Sea', value: '#0a4d68' },
      {
        type: 'stylePreset.create',
        presetId: 'sp_framed00',
        name: 'Framed',
        styles: { radius: '12px', background: { token: 'color.custom-sea' } }
      }
    ]);
    expect(adoptPicked(had, source, pick, 'Bold').carried.presets).toEqual([]);
    expect(state.tokens.stylePresets?.sp_framed00).toEqual(source.tokens.stylePresets!.sp_framed00);
    expect(state.tokens.custom.map((t) => t.id)).toContain('color.custom-sea');
    expect(validateState(state, { sectionLinks: false }).filter((d) => d.severity === 'error')).toEqual([]);
    // A preset of the same ID the site has differently is never replaced, nor a section given its look.
    const differs = apply(current, [{ type: 'stylePreset.create', presetId: 'sp_framed00', name: 'Framed', styles: { radius: '2px' } }]);
    expect(refusal(() => adoptPicked(differs, source, pick, 'Bold'))).toMatch(
      /style preset “Framed”, which is different in “Bold” and here/
    );
    // Nor is a second preset of a name the site has made.
    const named = apply(current, [{ type: 'stylePreset.create', presetId: 'sp_another0', name: 'framed', styles: {} }]);
    expect(refusal(() => adoptPicked(named, source, pick, 'Bold'))).toMatch(/another preset of that name/);
    // A site at the most presets it can keep takes no new one, but still reuses one it has the same.
    const full = structuredClone(current);
    full.tokens.stylePresets = Object.fromEntries(
      Array.from({ length: MAX_STYLE_PRESETS }, (_, i) => [`sp_full${String(i).padStart(4, '0')}`, { name: `Full ${i}`, styles: {} }])
    );
    expect(refusal(() => adoptPicked(full, source, pick, 'Bold'))).toMatch(/the most style presets it can keep \(200\)/);
    const same = structuredClone(full);
    delete same.tokens.stylePresets!.sp_full0000;
    same.tokens.stylePresets!.sp_framed00 = structuredClone(source.tokens.stylePresets!.sp_framed00);
    // The preset it reuses still brings the colour it names.
    const reused = adoptPicked(same, source, pick, 'Bold').state;
    expect(reused.pages[home].nodes.n_photo.stylePresets).toEqual(['sp_framed00']);
    expect(reused.tokens.custom.map((t) => t.id)).toContain('color.custom-sea');
  });

  it('puts a new section before the next one the site has, when it has none of those before it', () => {
    const start = site();
    const base = apply(start, [
      { type: 'node.insert', owner: owner(start), parentId: null, newNodeId: 'n_zeta', componentId: 'layout.section' }
    ]);
    const source = apply(base, [
      { type: 'node.insert', owner: owner(base), parentId: null, index: 1, newNodeId: 'n_promo', componentId: 'layout.section' }
    ]);
    expect(roots(source)).toEqual(['n_alpha', 'n_promo', 'n_omega', 'n_zeta']);
    const current = apply(base, [
      { type: 'node.remove', owner: owner(base), nodeId: 'n_alpha' },
      { type: 'node.insert', owner: owner(base), parentId: null, index: 0, newNodeId: 'n_local', componentId: 'layout.section' },
      { type: 'node.insert', owner: owner(base), parentId: null, index: 1, newNodeId: 'n_local2', componentId: 'layout.section' }
    ]);
    expect(roots(current)).toEqual(['n_local', 'n_local2', 'n_omega', 'n_zeta']);
    const { state } = adoptPicked(current, source, { sections: [{ pageId: base.site.homePageId, sectionId: 'n_promo' }] }, 'Bold');
    expect(roots(state)).toEqual(['n_local', 'n_local2', 'n_promo', 'n_omega', 'n_zeta']);
  });

  it('uses a library image the site has the same, and refuses one it has as another file', () => {
    const tide = image('a_tide');
    const current = apply(site(), [{ type: 'asset.add', asset: tide }]);
    const source = withImage(current, 'n_omega', 'a_tide', 'n_photo');
    const pick = { sections: [{ pageId: current.site.homePageId, sectionId: 'n_omega' }] };
    const same = adoptPicked(current, source, pick, 'Bold');
    expect(same.carried.assets).toEqual([]);
    // Its file must still be there, though nothing came: the session checks every one used.
    expect(same.used).toEqual(['a_tide']);

    const other = structuredClone(current);
    other.assets.assets.a_tide = { ...tide, hash: 'different', file: 'static/assets/a_tide-2.jpg' };
    expect(refusal(() => adoptPicked(other, source, pick, 'Bold'))).toMatch(
      /^“Section” uses “a_tide” from the media library, which is a different file here than in “Bold”\.$/
    );
  });

  it('brings a component a section places that the site lacks, and refuses one the site has but different', () => {
    const base = site();
    const made = applyOperations(base, [{ type: 'component.create', name: 'Promo', primitive: 'section' } as EditOperation]);
    const defId = made.results[0].definitionId as string;
    const withPromo = apply(made.state, [
      { type: 'node.insert', owner: owner(base), parentId: null, index: 1, newNodeId: 'n_promo', definitionId: defId }
    ]);
    const pick = { sections: [{ pageId: base.site.homePageId, sectionId: 'n_promo' }] };

    const brought = adoptPicked(base, withPromo, pick, 'Bold');
    expect(brought.state.components[defId]).toEqual(withPromo.components[defId]);
    expect(brought.carried.components).toEqual([defId]);

    const differs = structuredClone(made.state);
    differs.components[defId] = { ...differs.components[defId], description: 'Changed here' };
    expect(refusal(() => adoptPicked(differs, withPromo, pick, 'Bold'))).toBe(
      '“Promo” uses the “Promo” component, which is different in “Bold” and here. Apply the whole design instead, or make the component the same in both first.'
    );
  });

  it('refuses a component whose code is in a file another component of the site has its code in', () => {
    const base = site();
    const made = applyOperations(base, [{ type: 'component.create', name: 'Badge', primitive: 'section' } as EditOperation]);
    const defId = made.results[0].definitionId as string;
    const current = structuredClone(made.state);
    const file = 'src/lib/siteorigin/custom/Badge.svelte';
    current.components[defId] = { ...current.components[defId], kind: 'code', sourcePath: file, source: '<p>Here</p>' };
    // The variation has another component, its file named as this site's is but for its case.
    const source = structuredClone(current);
    source.components.c_badge2 = {
      ...current.components[defId],
      id: 'c_badge2',
      name: 'Other badge',
      sourcePath: 'src/lib/siteorigin/custom/BADGE.svelte'
    };
    delete source.components[defId];
    const placed = apply(source, [
      { type: 'node.insert', owner: owner(base), parentId: null, index: 1, newNodeId: 'n_badge', definitionId: 'c_badge2' }
    ]);
    expect(
      refusal(() => adoptPicked(current, placed, { sections: [{ pageId: base.site.homePageId, sectionId: 'n_badge' }] }, 'Bold'))
    ).toBe(
      '“Other badge” uses the “Other badge” component, whose code here is the “Badge” component’s file. Apply the whole design instead.'
    );
  });

  it('brings the styles a carried code component’s own CSS reads that the site lacks', () => {
    const base = site();
    const made = applyOperations(base, [{ type: 'component.create', name: 'Badge', primitive: 'section' } as EditOperation]);
    const defId = made.results[0].definitionId as string;
    const source = structuredClone(made.state);
    source.components[defId] = {
      ...source.components[defId],
      kind: 'code',
      sourcePath: 'src/lib/siteorigin/custom/Badge.svelte',
      source: `<p class="badge">Hi</p>\n<style>.badge { color: var(${tokenVar('color.mist')}); }</style>`
    };
    source.tokens.custom.push({ id: 'color.mist', label: 'Mist', group: 'color', value: '#eeeeee' });
    const placed = apply(source, [
      { type: 'node.insert', owner: owner(base), parentId: null, index: 1, newNodeId: 'n_badge', definitionId: defId }
    ]);
    const { state, carried } = adoptPicked(base, placed, { sections: [{ pageId: base.site.homePageId, sectionId: 'n_badge' }] }, 'Bold');
    expect(carried.components).toEqual([defId]);
    expect(carried.tokens).toEqual(['color.mist']);
    expect(state.tokens.custom.some((t) => t.id === 'color.mist')).toBe(true);
  });

  it('refuses a section whose nodes another section of the page has here', () => {
    const current = withImage(apply(site(), [{ type: 'asset.add', asset: image('a_tide') }]), 'n_omega', 'a_tide', 'n_photo');
    // In the variation the image is in the first section instead.
    const source = structuredClone(current);
    const page = source.pages[source.site.homePageId];
    const omega = page.nodes.n_omega as { slots?: Record<string, string[]> };
    const alpha = page.nodes.n_alpha as { slots?: Record<string, string[]> };
    alpha.slots = { ...alpha.slots, content: ['n_photo'] };
    omega.slots = { ...omega.slots, content: [] };
    expect(
      refusal(() => adoptPicked(current, source, { sections: [{ pageId: current.site.homePageId, sectionId: 'n_alpha' }] }, 'Bold'))
    ).toMatch(/part of it is in another section of “Home” here\. Pick the whole page instead\.$/);
  });

  it('brings a page whole, listed among the pages, and asks for the page to bring a section of one the site lacks', () => {
    const current = site();
    const source = apply(current, [{ type: 'page.create', pageId: 'pg_pricing', title: 'Pricing', route: '/pricing/' }]);
    const sectionId = source.pages.pg_pricing.rootIds[0] ?? 'n_missing';
    expect(refusal(() => adoptPicked(current, source, { sections: [{ pageId: 'pg_pricing', sectionId }] }, 'Bold'))).toBe(
      '“Pricing” isn’t a page of this site. Pick the whole page to bring its sections with it.'
    );
    const { state } = adoptPicked(current, source, { pages: ['pg_pricing'], sections: [{ pageId: 'pg_pricing', sectionId }] }, 'Bold');
    expect(state.pages.pg_pricing).toEqual(source.pages.pg_pricing);
    expect(state.site.pageOrder).toEqual(source.site.pageOrder);
  });

  it('asks for a page a picked section links to that the site lacks', () => {
    const current = site();
    let source = apply(current, [{ type: 'page.create', pageId: 'pg_about', title: 'About', route: '/about/' }]);
    source = structuredClone(source);
    const alpha = source.pages[source.site.homePageId].nodes.n_alpha as { props?: Record<string, unknown> };
    alpha.props = { ...alpha.props, link: { type: 'page', target: 'pg_about' } };
    expect(
      refusal(() => adoptPicked(current, source, { sections: [{ pageId: current.site.homePageId, sectionId: 'n_alpha' }] }, 'Bold'))
    ).toBe('“Section” links to the “About” page, which this site doesn’t have. Pick that page too.');
  });
});

describe('what picked pages need (#5177)', () => {
  it('brings a picked page’s sharing image', () => {
    const current = site();
    const source = structuredClone(
      apply(current, [
        { type: 'asset.add', asset: image('a_share') },
        { type: 'page.create', pageId: 'pg_pricing', title: 'Pricing', route: '/pricing/' }
      ])
    );
    source.pages.pg_pricing.seo = { ...source.pages.pg_pricing.seo, description: 'Plans and prices', socialImage: 'a_share' };
    const { state, carried } = adoptPicked(current, source, { pages: ['pg_pricing'] }, 'Bold');
    expect(carried.assets).toEqual(['a_share']);
    expect(state.assets.assets.a_share).toEqual(image('a_share'));
    expect(state.pages.pg_pricing.seo).toEqual(source.pages.pg_pricing.seo);
    expect(state.pages.pg_pricing.seo.socialImage).toBe('a_share');
  });

  it('takes two pages that swap languages together', () => {
    const current = structuredClone(
      apply(site(), [
        { type: 'page.create', pageId: 'pg_one', title: 'One', route: '/one/' },
        { type: 'page.create', pageId: 'pg_two', title: 'Two', route: '/two/' }
      ])
    );
    Object.assign(current.pages.pg_one, { translationGroup: 'g_pair', language: 'en' });
    Object.assign(current.pages.pg_two, { translationGroup: 'g_pair', language: 'fr' });
    const source = structuredClone(current);
    source.pages.pg_one.language = 'fr';
    source.pages.pg_two.language = 'en';
    const { state } = adoptPicked(current, source, { pages: ['pg_one', 'pg_two'] }, 'Swapped');
    expect([state.pages.pg_one.language, state.pages.pg_two.language]).toEqual(['fr', 'en']);
    // One alone would leave two French versions.
    expect(refusal(() => adoptPicked(current, source, { pages: ['pg_one'] }, 'Swapped'))).toMatch(/^“One” can’t be brought on its own: /);
  });
});

describe('adopting a whole design (#5177)', () => {
  it('takes the variation’s design and keeps the project’s identity, brief, tasks, handover note and who can see it', () => {
    const current = site();
    current.brief = { schemaVersion: 1, text: 'For the coast' } as unknown as ProjectState['brief'];
    current.tasks = { schemaVersion: 1, tasks: [] } as unknown as ProjectState['tasks'];
    // Password protected here, Public in the variation: the design never unlocks the site.
    current.site = {
      ...current.site,
      visibility: 'password',
      password: { iterations: 1000, salt: 'c2FsdA==', hash: 'aGFzaA==' },
      holdingPage: { title: 'Ours' }
    };
    const source = apply(current, [
      { type: 'site.update', name: 'Bold Coast' },
      { type: 'token.set', tokenId: 'color.brand', value: '#112233' }
    ]);
    delete source.brief;
    delete source.tasks;
    delete source.site.visibility;
    delete source.site.password;
    // Kept off search engines, with a holding page of its own, in the variation: the site's are kept.
    source.site.noindex = true;
    source.site.holdingPage = { title: 'Soon' };
    source.handover = { schemaVersion: 1, text: 'Theirs' } as unknown as ProjectState['handover'];
    const next = adoptWhole(current, source);
    const { noindex: _noindex, holdingPage: _holding, ...design } = source.site;
    expect(next.site).toEqual({ ...design, visibility: 'password', password: current.site.password, holdingPage: { title: 'Ours' } });
    expect(next.tokens).toEqual(source.tokens);
    expect(next.pages).toEqual(source.pages);
    expect(next.manifest).toEqual({ ...current.manifest, name: 'Bold Coast' });
    expect(next.brief).toEqual(current.brief);
    expect(next.tasks).toEqual(current.tasks);
    expect(next.handover).toBeUndefined();
  });
});

describe('what only the whole design changes (#5407)', () => {
  /** What applying `source`'s whole design to `current` changes that picking all Choose changes offers doesn't. */
  const wholeOnly = (current: ProjectState, source: ProjectState) =>
    wholeOnlyChanges(current, source, offeredPick(diffDesign(side(current), side(source))));
  const side = (s: ProjectState) => ({
    site: s.site,
    tokens: s.tokens,
    themeLock: s.themeLock,
    pages: s.pages,
    components: s.components
  });

  it('is nothing for styles and pages the list offers, with the component and image a new page brings and its place among the pages', () => {
    const base = site();
    const made = applyOperations(base, [{ type: 'component.create', name: 'Promo', primitive: 'section' } as EditOperation]);
    const defId = made.results[0].definitionId as string;
    const source = withImage(
      apply(made.state, [
        { type: 'asset.add', asset: image('a_tide') },
        { type: 'token.set', tokenId: 'color.brand', value: '#112233' },
        { type: 'page.create', pageId: 'pg_pricing', title: 'Pricing', route: '/pricing/' },
        { type: 'node.insert', owner: { kind: 'page', id: 'pg_pricing' }, parentId: null, newNodeId: 'n_promo', definitionId: defId }
      ]),
      'n_omega',
      'a_tide',
      'n_photo'
    );
    expect(wholeOnly(base, source)).toEqual([]);
    expect(wholeOnly(base, base)).toEqual([]);
    // A theme component a new section installs is pinned in the branch's theme lock: picked, the section brings both.
    const installed = apply(base, [
      { type: 'node.insert', owner: owner(base), parentId: null, newNodeId: 'n_cta', componentId: 'cta.banner' }
    ]);
    const defId2 = (installed.pages[installed.site.homePageId].nodes.n_cta as { definitionId: string }).definitionId;
    expect(base.themeLock.components[defId2]).toBeUndefined();
    expect(installed.themeLock.components[defId2]).toBeDefined();
    expect(wholeOnly(base, installed)).toEqual([]);
    // A pin the branch has that no pick can bring is its component's change.
    const pinned = structuredClone(installed);
    pinned.themeLock.components[defId2] = { ...pinned.themeLock.components[defId2], hash: 'sha256:0' };
    expect(wholeOnly(installed, pinned)).toEqual([{ kind: 'components', names: [installed.components[defId2].name] }]);
  });

  it('names a shared header and custom CSS a branch changed, which no style or page row offers', () => {
    const current = site();
    const source = structuredClone(apply(current, [{ type: 'site.update', globalCss: '.so-button { border-radius: 0; }' }]));
    const header = source.site.shell.header;
    const first = header.rootIds[0];
    expect(first).toBeTruthy();
    header.nodes[first] = { ...header.nodes[first], name: 'Top bar' } as (typeof header.nodes)[string];
    expect(diffDesign(side(current), side(source)).pages).toEqual([]);
    expect(wholeOnly(current, source)).toEqual([{ kind: 'header' }, { kind: 'globalCss' }]);
    const footed = structuredClone(current);
    const footer = footed.site.shell.footer;
    const last = footer.rootIds[0];
    expect(last).toBeTruthy();
    footer.nodes[last] = { ...footer.nodes[last], name: 'Bottom bar' } as (typeof footer.nodes)[string];
    expect(wholeOnly(current, footed)).toEqual([{ kind: 'footer' }]);
  });

  it('names the pages a branch removed, and an order of the pages that placing its new ones doesn’t give', () => {
    const current = apply(site(), [
      { type: 'page.create', pageId: 'pg_about', title: 'About', route: '/about/' },
      { type: 'page.create', pageId: 'pg_contact', title: 'Contact', route: '/contact/' }
    ]);
    const added = apply(current, [{ type: 'page.create', pageId: 'pg_faq', title: 'FAQ', route: '/faq/' }]);
    expect(wholeOnly(current, added)).toEqual([]);
    const swap = (id: string) => (id === 'pg_about' ? 'pg_contact' : id === 'pg_contact' ? 'pg_about' : id);
    const swapped = apply(added, [{ type: 'page.reorder', pageIds: added.site.pageOrder.map(swap) }]);
    expect(swapped.site.pageOrder).not.toEqual(added.site.pageOrder);
    expect(wholeOnly(current, swapped)).toEqual([{ kind: 'pageOrder' }]);
    const removed = apply(current, [{ type: 'page.remove', pageId: 'pg_about' } as EditOperation]);
    expect(wholeOnly(current, removed)).toEqual([{ kind: 'removedPages', names: ['About'] }]);
  });

  it('names a component the branch changed, and one it added that nothing it offers places', () => {
    const base = site();
    const made = applyOperations(base, [{ type: 'component.create', name: 'Promo', primitive: 'section' } as EditOperation]);
    const defId = made.results[0].definitionId as string;
    // Added and placed nowhere: only the whole design brings it.
    expect(wholeOnly(base, made.state)).toEqual([{ kind: 'components', names: ['Promo'] }]);
    // Changed in the branch: picking never overwrites the site's.
    const changed = structuredClone(made.state);
    changed.components[defId] = { ...changed.components[defId], description: 'Changed in the branch' };
    expect(wholeOnly(made.state, changed)).toEqual([{ kind: 'components', names: ['Promo'] }]);
  });

  it('leaves the styles of a branch on another theme to the list’s own note, and names its theme', () => {
    const current = site();
    const source = structuredClone(current);
    source.site.themeId = 'another-theme';
    expect(wholeOnly(current, source).map((c) => c.kind)).toEqual(['theme']);
  });

  it('names the settings of a page the list doesn’t offer, and the site’s own settings', () => {
    const current = site();
    const source = structuredClone(current);
    source.site.headCode = '<meta name="theme-color" content="#0b3d2e">';
    const home = source.pages[source.site.homePageId];
    home.seo = { ...home.seo, description: 'A new description' };
    expect(wholeOnly(current, source)).toEqual([{ kind: 'pageSettings', names: ['Home'] }, { kind: 'settings' }]);
  });

  it('names only what no pick does when what the list offers can’t all be taken', () => {
    const base = structuredClone(
      apply(site(), [
        { type: 'asset.add', asset: image('a_old') },
        { type: 'page.create', pageId: 'pg_about', title: 'About', route: '/about/' }
      ])
    );
    base.published = { pages: { '/about/': 'pg_about' }, entries: {} } as unknown as ProjectState['published'];
    base.site.redirects = [{ from: '/team/', pageId: base.site.homePageId, custom: true }];
    const made = applyOperations(base, [{ type: 'component.create', name: 'Promo', primitive: 'section' } as EditOperation]);
    const promo = made.results[0].definitionId as string;
    const current = apply(made.state, [
      { type: 'node.insert', owner: owner(base), parentId: null, index: 0, newNodeId: 'n_promo', definitionId: promo }
    ]);
    const withCard = applyOperations(current, [{ type: 'component.create', name: 'Card', primitive: 'section' } as EditOperation]);
    const card = withCard.results[0].definitionId as string;
    const source = structuredClone(
      withImage(
        apply(withCard.state, [
          { type: 'asset.add', asset: image('a_tide') },
          { type: 'node.insert', owner: owner(base), parentId: null, newNodeId: 'n_card', definitionId: card }
        ]),
        'n_omega',
        'a_tide',
        'n_photo'
      )
    );
    // Promo is different in the branch, so Home can't be taken, and so nothing offered is.
    source.components[promo] = { ...source.components[promo], description: 'Changed in the branch' };
    expect(refusal(() => adoptPicked(current, source, offeredPick(diffDesign(side(current), side(source))), 'Bold'))).toMatch(
      /different in “Bold” and here/
    );
    expect(wholeOnly(current, source)).toEqual([{ kind: 'components', names: ['Promo'] }]);
    // What no pick does is still named: an image taken out of the library. What an offered page could bring (Card, the
    // Tide image, the old address kept for a moved page, the one it takes over where it moves) is not.
    delete source.assets.assets.a_old;
    source.pages.pg_about.route = '/team/';
    source.site.redirects = [];
    expect(wholeOnly(current, source)).toEqual([
      { kind: 'components', names: ['Promo'] },
      { kind: 'media', names: ['a_old'] }
    ]);
    // Nor is an image the branch adds, which a page could bring. An old address the branch keeps working itself is
    // named, even at the address a moved page leaves.
    source.assets.assets.a_spare = image('a_spare');
    source.site.redirects = [{ from: '/about/', pageId: source.site.homePageId, custom: true }];
    expect(wholeOnly(current, source)).toEqual([
      { kind: 'components', names: ['Promo'] },
      { kind: 'media', names: ['a_old'] },
      { kind: 'settings' }
    ]);
  });

  it('takes the pages alone when a style beside them can’t be taken, with the address a new one takes over', () => {
    const plain = structuredClone(site());
    plain.site.redirects = [{ from: '/work/', pageId: plain.site.homePageId }];
    const mine = structuredClone(plain);
    mine.tokens.custom.push({ id: 'color.mist', label: 'Mist', group: 'color', value: '#eeeeee' });
    mine.site.globalCss = `.note { color: var(${tokenVar('color.mist')}); }`;
    const source = apply(plain, [{ type: 'page.create', pageId: 'pg_work', title: 'Work', route: '/work/' }]);
    expect(source.site.redirects ?? []).toEqual([]);
    expect(adoptPicked(mine, source, { pages: ['pg_work'] }, 'Bold').state.site.redirects ?? []).toEqual([]);
    expect(wholeOnly(mine, source)).toEqual([{ kind: 'globalCss' }]);
    // A font a style row would bring can't be told from one only the whole design adds: neither is named.
    const font = structuredClone(source);
    font.assets.assets.a_face = image('a_face');
    expect(wholeOnly(mine, font)).toEqual([{ kind: 'globalCss' }]);
  });

  it('leaves the order out when a refused pick places a new page, and an old address a moved page uncovers', () => {
    const base = site();
    const made = applyOperations(base, [{ type: 'component.create', name: 'Promo', primitive: 'section' } as EditOperation]);
    const promo = made.results[0].definitionId as string;
    const current = structuredClone(
      apply(made.state, [
        { type: 'node.insert', owner: owner(base), parentId: null, index: 0, newNodeId: 'n_promo', definitionId: promo },
        { type: 'page.create', pageId: 'pg_team', title: 'Team', route: '/team/' },
        { type: 'page.create', pageId: 'pg_other', title: 'Other', route: '/other/' },
        { type: 'page.create', pageId: 'pg_ann', title: 'Ann', route: '/ann/' },
        { type: 'page.create', pageId: 'pg_q', title: 'Q', route: '/q/' },
        { type: 'page.create', pageId: 'pg_p', title: 'P', route: '/old/' }
      ])
    );
    // Q was exported at /old/ and moved since, and P took /old/ over without another export.
    current.published = { pages: { '/old/': 'pg_q' }, entries: {} } as unknown as ProjectState['published'];
    const refused = (s: ProjectState) => {
      s.components[promo] = { ...s.components[promo], description: 'Changed in the branch' };
      s.pages[s.site.homePageId].title = 'Welcome';
      return s;
    };
    // Ann moves below Team and Work takes her address: placing Work regroups every page, as the whole design has them.
    const regrouped = refused(
      structuredClone(
        apply(current, [
          { type: 'page.update', pageId: 'pg_ann', route: '/team/ann/' },
          { type: 'page.create', pageId: 'pg_work', title: 'Work', route: '/ann/' }
        ] as EditOperation[])
      )
    );
    expect(wholeOnly(current, regrouped)).toEqual([{ kind: 'components', names: ['Promo'] }]);
    // P moves on: the address Q was exported at works for Q again, as picking P would leave it too.
    const uncovered = refused(structuredClone(current));
    uncovered.pages.pg_p.route = '/new/';
    expect(wholeOnly(current, uncovered)).toEqual([{ kind: 'components', names: ['Promo'] }]);
  });

  it('names a new order of the pages below a refused page that was there already', () => {
    const base = site();
    const made = applyOperations(base, [{ type: 'component.create', name: 'Promo', primitive: 'section' } as EditOperation]);
    const promo = made.results[0].definitionId as string;
    const current = apply(made.state, [
      { type: 'node.insert', owner: owner(base), parentId: null, index: 0, newNodeId: 'n_promo', definitionId: promo },
      { type: 'page.create', pageId: 'pg_team', title: 'Team', route: '/team/' },
      { type: 'page.create', pageId: 'pg_ann', title: 'Ann', route: '/team/ann/' },
      { type: 'page.create', pageId: 'pg_bob', title: 'Bob', route: '/team/bob/' }
    ]);
    const swap = (id: string) => (id === 'pg_ann' ? 'pg_bob' : id === 'pg_bob' ? 'pg_ann' : id);
    const source = structuredClone(apply(current, [{ type: 'page.reorder', pageIds: current.site.pageOrder.map(swap) }]));
    expect(source.site.pageOrder).not.toEqual(current.site.pageOrder);
    // Team is renamed, and Home uses Promo, which is different in the branch: nothing offered can be taken. Picking
    // Team, there already, would leave Ann and Bob where they are.
    source.pages.pg_team.title = 'Our team';
    source.components[promo] = { ...source.components[promo], description: 'Changed in the branch' };
    source.pages[source.site.homePageId].title = 'Welcome';
    expect(wholeOnly(current, source)).toEqual([{ kind: 'components', names: ['Promo'] }, { kind: 'pageOrder' }]);
  });

  it('leaves the pages a refused new page would gather below its address out of the order', () => {
    const base = site();
    const made = applyOperations(base, [{ type: 'component.create', name: 'Promo', primitive: 'section' } as EditOperation]);
    const promo = made.results[0].definitionId as string;
    const current = apply(made.state, [
      { type: 'node.insert', owner: owner(base), parentId: null, index: 0, newNodeId: 'n_promo', definitionId: promo },
      { type: 'page.create', pageId: 'pg_one', title: 'One', route: '/work/one/' },
      { type: 'page.create', pageId: 'pg_other', title: 'Other', route: '/other/' },
      { type: 'page.create', pageId: 'pg_two', title: 'Two', route: '/work/two/' }
    ]);
    const source = structuredClone(apply(current, [{ type: 'page.create', pageId: 'pg_work', title: 'Work', route: '/work/' }]));
    const existing = (s: ProjectState) => s.site.pageOrder.filter((id) => ['pg_one', 'pg_other', 'pg_two'].includes(id));
    // Work gathers One and Two below it.
    expect(existing(source)).not.toEqual(existing(current));
    // Home is changed and uses Promo, which is different in the branch: nothing offered can be taken.
    source.components[promo] = { ...source.components[promo], description: 'Changed in the branch' };
    source.pages[source.site.homePageId].title = 'Welcome';
    expect(wholeOnly(current, source)).toEqual([{ kind: 'components', names: ['Promo'] }]);
  });

  it('carries a theme component’s pin with it when a picked section brings it', () => {
    const current = site();
    const source = apply(current, [
      { type: 'node.insert', owner: owner(current), parentId: null, newNodeId: 'n_cta', componentId: 'cta.banner' }
    ]);
    const defId = (source.pages[source.site.homePageId].nodes.n_cta as { definitionId: string }).definitionId;
    const { state, carried } = adoptPicked(
      current,
      source,
      { sections: [{ pageId: current.site.homePageId, sectionId: 'n_cta' }] },
      'Bold'
    );
    expect(carried.components).toContain(defId);
    expect(state.themeLock.components[defId]).toEqual(source.themeLock.components[defId]);
  });

  it('carries a pin that names its release into a site on another theme, and no other (#5352)', () => {
    const current = site();
    const placed = apply(current, [
      { type: 'node.insert', owner: owner(current), parentId: null, newNodeId: 'n_cta', componentId: 'cta.banner' }
    ]);
    const defId = (placed.pages[placed.site.homePageId].nodes.n_cta as { definitionId: string }).definitionId;
    const pack = placed.components[defId].provenance!.pack!;
    const named = structuredClone(placed);
    named.site.themeId = `${pack}-other`;
    named.themeLock.components[defId] = { ...named.themeLock.components[defId], theme: pack, digest: 'a'.repeat(64) };
    const pick = { sections: [{ pageId: current.site.homePageId, sectionId: 'n_cta' }] };
    expect(adoptPicked(current, named, pick, 'Bold').state.themeLock.components[defId]).toEqual(named.themeLock.components[defId]);
    // One naming another theme's release than the section's own says nothing of it.
    const other = structuredClone(named);
    other.themeLock.components[defId] = { ...other.themeLock.components[defId], theme: `${pack}-other` };
    expect(adoptPicked(current, other, pick, 'Bold').state.themeLock.components[defId]).toBeUndefined();
    // One that doesn't name its release is the other theme's own.
    const unnamed = structuredClone(named);
    const { theme: _theme, digest: _digest, ...rest } = unnamed.themeLock.components[defId];
    unnamed.themeLock.components[defId] = rest;
    const { state, carried } = adoptPicked(current, unnamed, pick, 'Bold');
    expect(carried.components).toContain(defId);
    expect(state.themeLock.components[defId]).toBeUndefined();
  });

  it('reads a collection the same whatever order its entries were made or read in', () => {
    const current = structuredClone(site());
    const entry = (id: string, title: string) => ({ id, title, slug: id, status: 'published', body: '' });
    current.collections = {
      posts: {
        settings: { schemaVersion: 1, id: 'posts', name: 'Posts' },
        entries: { en_z: entry('en_z', 'Zed'), en_a: entry('en_a', 'Ay') }
      }
    } as unknown as ProjectState['collections'];
    const source = structuredClone(current);
    const { en_a, en_z } = structuredClone(current.collections.posts.entries);
    source.collections.posts.entries = { en_a, en_z };
    expect(Object.keys(source.collections.posts.entries)).not.toEqual(Object.keys(current.collections.posts.entries));
    expect(wholeOnly(current, source)).toEqual([]);
    (source.collections.posts.entries.en_a as { title: string }).title = 'Changed';
    expect(wholeOnly(current, source)).toEqual([{ kind: 'collections', names: ['Posts'] }]);
  });

  it('leaves out an old address a picked page keeps working, and names one the branch keeps working itself', () => {
    const current = structuredClone(apply(site(), [{ type: 'page.create', pageId: 'pg_about', title: 'About', route: '/about/' }]));
    current.published = { pages: { '/about/': 'pg_about' }, entries: {} } as unknown as ProjectState['published'];
    // Moved in the branch before it was ever published there: picking it here keeps /about/ working for it.
    const moved = structuredClone(current);
    delete moved.published;
    moved.pages.pg_about.route = '/team/';
    expect(adoptPicked(current, moved, { pages: ['pg_about'] }, 'Bold').state.site.redirects).toEqual([
      { from: '/about/', pageId: 'pg_about' }
    ]);
    expect(wholeOnly(current, moved)).toEqual([]);
    const kept = structuredClone(current);
    kept.site.redirects = [{ from: '/old-about/', pageId: 'pg_about' }];
    expect(wholeOnly(current, kept)).toEqual([{ kind: 'settings' }]);
    // The same record written in another order is the same; one the site has that the branch dropped is a change.
    const reordered = structuredClone(kept);
    reordered.site.redirects = [{ pageId: 'pg_about', from: '/old-about/' }];
    expect(wholeOnly(kept, reordered)).toEqual([]);
    expect(wholeOnly(kept, current)).toEqual([{ kind: 'settings' }]);
    // A file's old address is as it is spelled; a folder's is one whatever its case, as the website keeps them.
    const file = (from: string) => {
      const s = structuredClone(current);
      s.site.redirects = [{ from, pageId: 'pg_about' }];
      return s;
    };
    expect(wholeOnly(file('/old/Brochure.pdf'), file('/old/brochure.pdf'))).toEqual([{ kind: 'settings' }]);
    expect(wholeOnly(file('/Old-About/'), file('/old-about/'))).toEqual([]);
  });

  it('names style settings no row offers even when a style the list offers can’t be taken', () => {
    const plain = site();
    const mine = structuredClone(plain);
    mine.tokens.custom.push({ id: 'color.mist', label: 'Mist', group: 'color', value: '#eeeeee' });
    mine.site.globalCss = `.note { color: var(${tokenVar('color.mist')}); }`;
    // Taking Mist away is refused while the CSS reads it: its row says so, and nothing else of the styles is named.
    expect(wholeOnly(mine, plain)).toEqual([{ kind: 'globalCss' }]);
    const moving = structuredClone(plain);
    moving.tokens.motion = { entrance: 'fade', speed: 'brisk' };
    expect(wholeOnly(mine, moving)).toEqual([{ kind: 'globalCss' }, { kind: 'styles' }]);
    const loading = structuredClone(plain);
    loading.tokens.fontDisplay = { inter: 'optional' };
    expect(wholeOnly(mine, loading)).toEqual([{ kind: 'globalCss' }, { kind: 'styles' }]);
    // Nor the site's element defaults (#5386): here Heading 2 follows Mist, which the variation takes away and moves
    // Heading 2 off, so only the whole design can bring both.
    const linked = structuredClone(plain);
    linked.tokens.custom.push({ id: 'color.mist', label: 'Mist', group: 'color', value: '#eeeeee' });
    linked.tokens.elementDefaults = { h2: { color: { token: 'color.mist' } } };
    const moved = structuredClone(plain);
    moved.tokens.elementDefaults = { h2: { color: { token: 'color.brand' } } };
    expect(wholeOnly(linked, moved)).toEqual([{ kind: 'styles' }]);
    expect(wholeOnly(linked, linked)).toEqual([]);
    // Named as well when every row the list offers can be taken.
    const branded = structuredClone(plain);
    branded.tokens.elementDefaults = { h2: { color: { token: 'color.text' } } };
    expect(wholeOnly(branded, moved)).toEqual([{ kind: 'styles' }]);
    const paragraphs = structuredClone(plain);
    paragraphs.tokens.elementDefaults = { p: { textStyle: { token: 'text.small' } } };
    expect(wholeOnly(plain, paragraphs)).toEqual([{ kind: 'styles' }]);
    const body = structuredClone(paragraphs);
    body.tokens.elementDefaults = { p: { textStyle: { token: 'text.body' } } };
    expect(wholeOnly(paragraphs, body)).toEqual([{ kind: 'styles' }]);
  });

  it('leaves out what offered pages could bring when a style beside them can’t be taken', () => {
    const plain = site();
    const mine = structuredClone(plain);
    mine.tokens.custom.push({ id: 'color.mist', label: 'Mist', group: 'color', value: '#eeeeee' });
    mine.site.globalCss = `.note { color: var(${tokenVar('color.mist')}); }`;
    const pageOwner = (id: string): OwnerRef => ({ kind: 'page', id });
    const source = structuredClone(
      apply(plain, [
        { type: 'asset.add', asset: image('a_tide') },
        { type: 'page.create', pageId: 'pg_a', title: 'Alpha', route: '/alpha/' },
        { type: 'page.create', pageId: 'pg_b', title: 'Beta', route: '/beta/' },
        { type: 'node.insert', owner: pageOwner('pg_a'), parentId: null, newNodeId: 'n_a', componentId: 'layout.section' },
        { type: 'node.insert', owner: pageOwner('pg_b'), parentId: null, newNodeId: 'n_b', componentId: 'layout.section' },
        { type: 'node.insert', owner: pageOwner('pg_a'), parentId: 'n_a', slot: 'content', newNodeId: 'n_shot', primitive: 'image' },
        { type: 'node.setContent', owner: pageOwner('pg_a'), nodeId: 'n_shot', field: 'image', value: { assetId: 'a_tide', alt: 'Shore' } }
      ])
    );
    const link = (page: string, node: string, to: string) => {
      const n = source.pages[page].nodes[node] as unknown as { props?: Record<string, unknown> };
      n.props = { ...n.props, next: { type: 'page', target: to } };
    };
    link('pg_a', 'n_a', 'pg_b');
    link('pg_b', 'n_b', 'pg_a');
    // Neither page can be taken without the other, and Mist can't be taken away while the CSS here reads it.
    expect(refusal(() => adoptPicked(mine, source, { pages: ['pg_a'] }, 'Bold'))).toMatch(/links to the “Beta” page/);
    expect(refusal(() => adoptPicked(mine, source, { tokens: ['color.mist'] }, 'Bold'))).toMatch(/no “Mist” style/);
    // Nothing offered can be taken with Mist, and the image the pages would bring is theirs: only the CSS is named.
    expect(wholeOnly(mine, source)).toEqual([{ kind: 'globalCss' }]);
  });

  it('names only the changed component however many offered pages can’t be taken', () => {
    const base = site();
    const made = applyOperations(base, [{ type: 'component.create', name: 'Promo', primitive: 'section' } as EditOperation]);
    const promo = made.results[0].definitionId as string;
    const ids = Array.from({ length: 20 }, (_, i) => i);
    const current = structuredClone(
      apply(
        made.state,
        ids.flatMap((i): EditOperation[] => [
          { type: 'page.create', pageId: `pg_${i}`, title: `Page ${i}`, route: `/page-${i}/` },
          { type: 'node.insert', owner: { kind: 'page', id: `pg_${i}` }, parentId: null, newNodeId: `n_${i}`, definitionId: promo }
        ])
      )
    );
    const beach: OwnerRef = { kind: 'page', id: 'pg_beach' };
    const source = structuredClone(
      apply(current, [
        { type: 'asset.add', asset: image('a_tide') },
        { type: 'page.create', pageId: 'pg_beach', title: 'Beach', route: '/beach/' },
        { type: 'node.insert', owner: beach, parentId: null, newNodeId: 'n_sand', componentId: 'layout.section' },
        { type: 'node.insert', owner: beach, parentId: 'n_sand', slot: 'content', newNodeId: 'n_tide', primitive: 'image' },
        { type: 'node.setContent', owner: beach, nodeId: 'n_tide', field: 'image', value: { assetId: 'a_tide', alt: 'Shore' } }
      ])
    );
    // Every Promo section is changed, and so is Promo, so none of those pages can be taken: Beach's image is its own.
    for (const i of ids) source.pages[`pg_${i}`].nodes[`n_${i}`] = { ...source.pages[`pg_${i}`].nodes[`n_${i}`], name: `Offer ${i}` };
    source.components[promo] = { ...source.components[promo], description: 'Changed in the branch' };
    const offered = offeredPick(diffDesign(side(current), side(source)));
    expect(offered.pages).toHaveLength(21);
    expect(offered.pages?.at(-1)).toBe('pg_beach');
    expect(wholeOnlyChanges(current, source, offered)).toEqual([{ kind: 'components', names: ['Promo'] }]);
  });
});

/** A site as a side of a comparison. */
const sideOf = (s: ProjectState): DesignSide => ({
  site: s.site,
  tokens: s.tokens,
  themeLock: s.themeLock,
  pages: s.pages,
  components: s.components
});
/** Which branch made each change between `destination` and `source`, both started from `base` (#5437). */
// As the review compares them: each side's dark palette as it keeps or would first make one.
const sides = (base: ProjectState, source: ProjectState, destination: ProjectState) =>
  variationSides(
    sideOf(withDarkPalette(base)),
    sideOf(withDarkPalette(source)),
    sideOf(withDarkPalette(destination)),
    diffDesign(sideOf(destination), sideOf(source))
  );

describe('which branch made each change since both started (#5437)', () => {
  it('counts a style set otherwise on a side though it shows the same, as taking it takes what the side sets', () => {
    const base = apply(site(), [
      { type: 'token.set', tokenId: 'color.brand', value: '#334455' },
      { type: 'token.set', tokenId: 'color.accent', value: '#334455' }
    ]);
    // The canvas links Accent to Brand, which shows the same colour; the variation changes Accent.
    const destination = apply(base, [{ type: 'token.set', tokenId: 'color.accent', value: { token: 'color.brand' } }]);
    const source = apply(base, [{ type: 'token.set', tokenId: 'color.accent', value: '#884422' }]);
    expect(sides(base, source, destination).tokens).toEqual({ 'color.accent': 'both' });
    // Changed on the variation alone, it is the variation's.
    expect(sides(base, source, base).tokens).toEqual({ 'color.accent': 'source' });
  });

  it('counts a dark colour changed while the dark palette was off as a change to the palettes', () => {
    const base = site();
    const destination = apply(base, [
      { type: 'token.setColorScheme', mode: 'system' },
      { type: 'token.set', tokenId: 'color.brand', scheme: 'dark', value: '#010203' },
      { type: 'token.setColorScheme', mode: 'single' }
    ]);
    const source = apply(base, [{ type: 'token.setColorScheme', mode: 'system' }]);
    expect(sides(base, source, destination).colorScheme).toBe('both');
    expect(sides(base, source, base).colorScheme).toBe('source');
    // With its dark palette on, the site keeps its own dark colours when another mode is taken: only the mode counts.
    const on = apply(base, [{ type: 'token.setColorScheme', mode: 'system' }]);
    const edited = apply(on, [{ type: 'token.set', tokenId: 'color.brand', scheme: 'dark', value: '#010203' }]);
    const toggle = apply(on, [{ type: 'token.setColorScheme', mode: 'toggle' }]);
    expect(sides(on, toggle, edited).colorScheme).toBe('source');
  });

  it('leaves a dark colour changed here out of a style a variation with one palette changes the light colour of', () => {
    const base = apply(site(), [{ type: 'token.setColorScheme', mode: 'system' }]);
    const destination = apply(base, [{ type: 'token.set', tokenId: 'color.brand', scheme: 'dark', value: '#010203' }]);
    const source = apply(base, [
      { type: 'token.setColorScheme', mode: 'single' },
      { type: 'token.set', tokenId: 'color.brand', value: '#0b3d2e' }
    ]);
    expect(sides(base, source, destination).tokens['color.brand']).toBe('source');
  });

  it('never counts the dark colours a side shows differently by turning its dark palette off as edits to its styles', () => {
    const base = apply(site(), [{ type: 'token.setColorScheme', mode: 'system' }]);
    const destination = apply(base, [{ type: 'token.setColorScheme', mode: 'single' }]);
    const source = apply(base, [{ type: 'token.set', tokenId: 'color.brand', value: '#0b3d2e' }]);
    expect(sides(base, source, destination).tokens['color.brand']).toBe('source');
    // A dark colour it changed before turning the palette off still counts.
    const edited = apply(base, [
      { type: 'token.set', tokenId: 'color.brand', scheme: 'dark', value: '#010203' },
      { type: 'token.setColorScheme', mode: 'single' }
    ]);
    expect(sides(base, source, edited).tokens['color.brand']).toBe('both');
    // Nor turning it on, from one palette.
    const single = site();
    const on = apply(single, [{ type: 'token.setColorScheme', mode: 'system' }]);
    const lighter = apply(single, [{ type: 'token.set', tokenId: 'color.brand', value: '#0b3d2e' }]);
    expect(sides(single, lighter, on).tokens['color.brand']).toBe('source');
  });

  it('never counts a dark palette made the first time it is turned on as edits to its colours', () => {
    const start = apply(site(), [{ type: 'token.create', group: 'color', label: 'Mist', value: { token: 'color.brand' } }]);
    const mist = start.tokens.custom.find((t) => t.label === 'Mist')!.id;
    const on = apply(start, [{ type: 'token.setColorScheme', mode: 'system' }]);
    const source = apply(on, [{ type: 'token.set', tokenId: mist, scheme: 'dark', value: '#223344' }]);
    expect(sides(start, source, on).tokens[mist]).toBe('source');
    // Made only where none shows: one showing a dark palette with none kept shows its light colours, as it is.
    const bare = structuredClone(on);
    delete bare.tokens.darkOverrides;
    expect(withDarkPalette(bare)).toBe(bare);
    // Colours staged for a first one stay over what it would make.
    const staged = structuredClone(start);
    staged.tokens.darkOverrides = { [mist]: '#445566' };
    staged.tokens.darkPending = true;
    const made = withDarkPalette(staged);
    expect(made.tokens.darkOverrides?.[mist]).toBe('#445566');
    expect(Object.keys(made.tokens.darkOverrides ?? {}).length).toBeGreaterThan(1);
    expect(made.tokens.darkPending).toBeUndefined();
  });

  it('counts a dark colour a style follows through a link, changed here, against the style', () => {
    const base = apply(site(), [
      { type: 'token.setColorScheme', mode: 'system' },
      { type: 'token.set', tokenId: 'color.accent', scheme: 'dark', value: { token: 'color.surface' } }
    ]);
    const destination = apply(base, [{ type: 'token.set', tokenId: 'color.surface', scheme: 'dark', value: '#202830' }]);
    const source = apply(base, [{ type: 'token.set', tokenId: 'color.accent', value: '#e07a1f' }]);
    expect(sides(base, source, destination).tokens['color.accent']).toBe('both');
    expect(sides(base, source, base).tokens['color.accent']).toBe('source');
  });

  it('counts a dark colour toward a style only when the variation shows a dark palette, as only then is it taken', () => {
    const base = site();
    // A dark Brand saved here while the dark palette was on; the variation, with one palette, changes the light Brand.
    const destination = apply(base, [
      { type: 'token.setColorScheme', mode: 'system' },
      { type: 'token.set', tokenId: 'color.brand', scheme: 'dark', value: '#010203' },
      { type: 'token.setColorScheme', mode: 'single' }
    ]);
    const source = apply(base, [{ type: 'token.set', tokenId: 'color.brand', value: '#0b3d2e' }]);
    expect(sides(base, source, destination).tokens['color.brand']).toBe('source');
  });

  it('leaves out a section only moved, and counts a page changed anywhere in it', () => {
    const base = site();
    const home = base.site.homePageId;
    // The canvas moves Omega first and retitles Home; the variation adds a section.
    const destination = apply(base, [
      { type: 'node.move', owner: owner(base), nodeId: 'n_omega', parentId: null, index: 0 },
      { type: 'page.update', pageId: home, title: 'Welcome' }
    ]);
    const source = apply(base, [
      { type: 'node.insert', owner: owner(base), parentId: null, newNodeId: 'n_new', componentId: 'layout.section' }
    ]);
    const r = sides(base, source, destination);
    expect(r.pages[home].side).toBe('both');
    expect(r.pages[home].sections.n_new).toBe('source');
    for (const [id, side] of Object.entries(r.pages[home].sections)) if (id !== 'n_new') expect(side).toBe('source');
  });

  it('counts a dark colour of a style the variation takes away, which goes with it', () => {
    const base = apply(site(), [{ type: 'token.create', group: 'color', label: 'Mist', value: '#ccddee' }]);
    const mist = base.tokens.custom.find((t) => t.label === 'Mist')!.id;
    // The canvas gave Mist a dark colour while its dark palette was on; the variation, with one palette, removes Mist.
    const destination = apply(base, [
      { type: 'token.setColorScheme', mode: 'system' },
      { type: 'token.set', tokenId: mist, scheme: 'dark', value: '#112233' },
      { type: 'token.setColorScheme', mode: 'single' }
    ]);
    const source = apply(base, [{ type: 'token.remove', tokenId: mist }]);
    expect(sides(base, source, destination).tokens[mist]).toBe('both');
    expect(carriedOverEdits(base, destination, source, [mist])).toEqual([mist]);
    expect(sides(base, source, base).tokens[mist]).toBe('source');
    // Kept and recoloured in the variation, Mist leaves the site's dark colour where it is: only the light one counts.
    const recoloured = apply(base, [{ type: 'token.set', tokenId: mist, value: '#aabbcc' }]);
    expect(sides(base, recoloured, destination).tokens[mist]).toBe('source');
    expect(carriedOverEdits(base, destination, recoloured, [mist])).toEqual([]);
  });

  it('counts an element a picked section brings that the canvas changed or removed since, wherever it was', () => {
    const start = site();
    const base = apply(start, [
      { type: 'node.insert', owner: owner(start), parentId: 'n_alpha', slot: 'content', newNodeId: 'n_pic', primitive: 'image' }
    ]);
    const home = base.site.homePageId;
    // The variation moves the picture from Alpha to Omega; the canvas removed it.
    const source = apply(base, [
      { type: 'node.move', owner: owner(base), nodeId: 'n_pic', parentId: 'n_omega', slot: 'content', index: 0 }
    ]);
    const destination = apply(base, [{ type: 'node.remove', owner: owner(base), nodeId: 'n_pic' }]);
    expect(sides(base, source, destination).pages[home].sections.n_omega).toBe('both');
    expect(sides(base, source, base).pages[home].sections.n_omega).toBe('source');
    // One the canvas kept but changed counts as well.
    const changed = apply(base, [{ type: 'node.setLocked', owner: owner(base), nodeId: 'n_pic', locked: true }]);
    expect(sides(base, source, changed).pages[home].sections.n_omega).toBe('both');
  });

  it('counts a page taking over an address the canvas redirected since as a change of the canvas too', () => {
    const base = site();
    const source = apply(base, [{ type: 'page.create', pageId: 'pg_sale', title: 'Sale', route: '/sale/' }]);
    const destination = apply(base, [{ type: 'redirect.add', from: '/sale/', to: '/' }]);
    expect(sides(base, source, destination).pages.pg_sale.side).toBe('both');
    expect(sides(base, source, base).pages.pg_sale.side).toBe('source');
    // One that changed where the address leads counts too.
    const elsewhere = apply(destination, [{ type: 'redirect.update', from: '/sale/', to: '/about/' }]);
    expect(sides(destination, source, elsewhere).pages.pg_sale.side).toBe('both');
    // A published page moved there takes it over too; a draft, new or moved, leaves the address to the redirect.
    const there = apply(base, [{ type: 'page.create', pageId: 'pg_sale', title: 'Sale', route: '/deals/' }]);
    const moved = apply(there, [{ type: 'page.update', pageId: 'pg_sale', route: '/sale/' }]);
    const marked = apply(there, [{ type: 'redirect.add', from: '/sale/', to: '/' }]);
    expect(sides(there, moved, marked).pages.pg_sale.side).toBe('both');
    const draftThere = apply(base, [{ type: 'page.create', pageId: 'pg_sale', title: 'Sale', route: '/deals/', draft: true }]);
    const draftMoved = apply(draftThere, [{ type: 'page.update', pageId: 'pg_sale', route: '/sale/' }]);
    const draftMarked = apply(draftThere, [{ type: 'redirect.add', from: '/sale/', to: '/' }]);
    expect(sides(draftThere, draftMoved, draftMarked).pages.pg_sale.side).toBe('source');
    // A draft published where it is takes over an address the site kept working there, which the canvas changed.
    const draftHere = apply(base, [
      { type: 'redirect.add', from: '/sale/', to: '/' },
      { type: 'page.create', pageId: 'pg_sale', title: 'Sale', route: '/sale/', draft: true }
    ]);
    const published = apply(draftHere, [{ type: 'page.update', pageId: 'pg_sale', title: 'Sale now', draft: false }]);
    const redirectedHere = apply(draftHere, [{ type: 'redirect.update', from: '/sale/', to: '/about/' }]);
    expect(sides(draftHere, published, redirectedHere).pages.pg_sale.side).toBe('both');
    const drafted = apply(base, [{ type: 'page.create', pageId: 'pg_sale', title: 'Sale', route: '/sale/', draft: true }]);
    expect(sides(base, drafted, destination).pages.pg_sale.side).toBe('source');
  });

  it('finds a style a pick would bring that the site changed since, its dark colour only where the variation shows one', () => {
    const base = site();
    const current = apply(base, [
      { type: 'token.set', tokenId: 'color.surface', value: '#ffeeee' },
      { type: 'token.setColorScheme', mode: 'system' },
      { type: 'token.set', tokenId: 'color.brand', scheme: 'dark', value: '#010203' },
      { type: 'token.setColorScheme', mode: 'single' }
    ]);
    expect(carriedOverEdits(base, current, base, ['color.surface', 'color.brand', 'color.text'])).toEqual(['color.surface']);
    // A variation showing a dark palette takes dark colours too: Brand's, and every other the dark palette made here.
    const dark = apply(base, [{ type: 'token.setColorScheme', mode: 'system' }]);
    expect(carriedOverEdits(base, current, dark, ['color.surface', 'color.brand'])).toEqual(['color.surface', 'color.brand']);
    // One the variation has as the site has it now undoes nothing.
    expect(carriedOverEdits(base, structuredClone(current), current, ['color.surface', 'color.brand'])).toEqual([]);
    // With the palettes picked, turning a dark palette on here, their dark colours decide Brand's: only the light counts.
    expect(carriedOverEdits(base, current, dark, ['color.surface', 'color.brand'], true)).toEqual(['color.surface']);
    // Not where its dark palette is on already: the palettes then leave its dark colours as they are.
    const on = apply(current, [{ type: 'token.setColorScheme', mode: 'system' }]);
    expect(carriedOverEdits(base, on, dark, ['color.brand'], true)).toEqual(['color.brand']);
  });
});
