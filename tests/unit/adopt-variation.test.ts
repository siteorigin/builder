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
import { adoptPicked, adoptWhole } from '@engine/adopt-variation';
import { effectiveTokens } from '@engine/effective-tokens';
import { otherThemeRefusal } from '@shared/variation-adopt';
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
    const { state } = adoptPicked(current, source, pick, 'Bold');
    expect(state.pages[home].nodes.n_photo.stylePresets).toEqual(['sp_framed00']);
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
