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
import type { AssetRecord, OwnerRef, ProjectState } from '@shared/types';
import { adoptPicked, adoptWhole } from '@engine/adopt-variation';
import { otherThemeRefusal } from '@shared/variation-adopt';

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

  it('turns on the variation’s palettes when they are picked, making the dark palette from the light one', () => {
    const current = site();
    const source = apply(current, [{ type: 'token.setColorScheme', mode: 'system' }]);
    const { state } = adoptPicked(current, source, { colorScheme: true }, 'Night');
    expect(state.tokens.colorSchemeMode).toBe('system');
    expect(Object.keys(state.tokens.darkOverrides ?? {}).length).toBeGreaterThan(0);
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

    const added = adoptPicked(current, source, { sections: [{ pageId: current.site.homePageId, sectionId: 'n_middle' }] }, 'Bold');
    expect(roots(added.state)).toEqual(['n_alpha', 'n_middle', 'n_omega']);
    expect(added.state.pages[current.site.homePageId].nodes.n_photo).toBeUndefined();
    expect(added.carried.assets).toEqual([]);
    for (const s of [changed.state, added.state])
      expect(validateState(s, { sectionLinks: false }).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('uses a library image the site has the same, and refuses one it has as another file', () => {
    const tide = image('a_tide');
    const current = apply(site(), [{ type: 'asset.add', asset: tide }]);
    const source = withImage(current, 'n_omega', 'a_tide', 'n_photo');
    const pick = { sections: [{ pageId: current.site.homePageId, sectionId: 'n_omega' }] };
    expect(adoptPicked(current, source, pick, 'Bold').carried.assets).toEqual([]);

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

describe('adopting a whole design (#5177)', () => {
  it('takes the variation’s design and keeps the project’s identity, brief, tasks and handover note', () => {
    const current = site();
    current.brief = { schemaVersion: 1, text: 'For the coast' } as unknown as ProjectState['brief'];
    const source = apply(current, [
      { type: 'site.update', name: 'Bold Coast' },
      { type: 'token.set', tokenId: 'color.brand', value: '#112233' }
    ]);
    delete source.brief;
    const next = adoptWhole(current, source);
    expect(next.site).toEqual(source.site);
    expect(next.tokens).toEqual(source.tokens);
    expect(next.pages).toEqual(source.pages);
    expect(next.manifest).toEqual({ ...current.manifest, name: 'Bold Coast' });
    expect(next.brief).toEqual(current.brief);
  });
});
