/**
 * A theme section's words over a picture its overlay darkens (#4089): a Centered hero on a light tone whose picture
 * is darkened at every screen size renders with its Dark tone, so its heading, copy, eyebrow and note are light on the
 * dark picture, in the light palette and the dark one. Nothing is stored: removing the overlay or the
 * picture shows the tone chosen again, and a lightening overlay or one that follows the page's colour changes nothing.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, BackgroundImageValue, InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject, pageFile } from '@generator/index';
import { darkensPicture, photoVariants } from '@generator/photo-tone';
import { selectedVariants } from '@shared/variants';
import { SCRIM_PRESETS } from '@shared/scrim-color';

const PHOTO: AssetRecord = {
  id: 'a_photo',
  name: 'Studio interior',
  file: 'static/assets/studio-1a2b3c4d.jpg',
  mime: 'image/jpeg',
  bytes: 900000,
  width: 2400,
  height: 1600,
  hash: 'h-photo',
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z'
};

const DARKEN = 'rgba(0, 0, 0, 0.45)';
const FADE = SCRIM_PRESETS.find((p) => p.label === 'Fade to the page background')!.value;

const home = (s: ProjectState) => s.pages[s.site.homePageId];
const owner = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });
const apply = (s: ProjectState, ops: unknown[]) => applyOperations(s, ops as EditOperation[]).state;
/** The photo as a background stack, under an overlay layer (a gradient or a colour) when one is given. */
const photo = (overlay?: string): BackgroundImageValue => ({
  layers: [
    ...(overlay
      ? [/gradient\(/i.test(overlay) ? { type: 'gradient' as const, gradient: overlay } : { type: 'color' as const, color: overlay }]
      : []),
    { type: 'image', assetId: 'a_photo' }
  ]
});

/** A blank Foundation site with a Centered hero (or another section) at the top of Home, and a photo in the library. */
function placed(componentId = 'hero.centered'): { s: ProjectState; id: string } {
  const s = createStarterState('blank', 'Studio', false);
  s.assets.assets.a_photo = structuredClone(PHOTO);
  const r = applyOperations(s, [{ type: 'node.insert', owner: owner(s), parentId: null, index: 0, componentId } as EditOperation]);
  return { s: r.state, id: r.results[0].nodeId as string };
}
const bg = (s: ProjectState, id: string, value: unknown, scope = 'base') =>
  apply(s, [{ type: 'node.setStyle', owner: owner(s), nodeId: id, partId: 'root', scope, property: 'backgroundImage', value }]);
const tone = (s: ProjectState, id: string) => {
  const n = home(s).nodes[id] as InstanceNode;
  const def = s.components[n.definitionId];
  return selectedVariants(def, photoVariants(s, def, n)).tone;
};

describe('an overlay that darkens the picture (#4089)', () => {
  it('is a darkening preset, or a custom overlay of dark colours at least 40% opaque wherever the words may sit', () => {
    for (const label of ['Darken', 'Darken strongly', 'Darken toward the bottom'])
      expect(darkensPicture(SCRIM_PRESETS.find((p) => p.label === label)!.value)).toBe(true);
    expect(darkensPicture('#000000cc')).toBe(true);
    expect(darkensPicture('rgba(0, 0, 0, 0.4)')).toBe(true);
    expect(darkensPicture('rgba(51, 51, 51, 0.5)')).toBe(true);
    expect(darkensPicture('rgba(16, 24, 40, 0.6)')).toBe(true);
    expect(darkensPicture('color-mix(in srgb, black 65%, transparent)')).toBe(true);
    // Top to bottom, read across the middle, as CSS places the stops.
    expect(darkensPicture('linear-gradient(transparent, rgb(0 0 0 / 80%) 50%)')).toBe(true);
    for (const angle of ['180deg', '.5turn', '200grad', '-3.14159rad'])
      expect(darkensPicture(`linear-gradient(${angle}, rgba(0, 0, 0, 0.1), rgba(0, 0, 0, 0.7))`)).toBe(true);
    expect(darkensPicture('linear-gradient(to top, transparent 0 20%, rgb(0 0 0 / 60%) 40% 60%, transparent 80%)')).toBe(true);
    expect(darkensPicture('linear-gradient(rgb(0 0 0 / 80%) 60%, transparent 40%)')).toBe(true);
    // Any other way, or placed in pixels, at its faintest.
    expect(darkensPicture('linear-gradient(to right, rgb(0 0 0 / 50%), rgb(0 0 0 / 70%))')).toBe(true);
    expect(darkensPicture('radial-gradient(circle, rgb(0 0 0 / 50%), rgb(0 0 0 / 80%))')).toBe(true);
    expect(darkensPicture('radial-gradient(circle at top left, rgb(0 0 0 / 80%), rgb(0 0 0 / 60%))')).toBe(true);
    expect(darkensPicture('linear-gradient(rgb(0 0 0 / 80%) 0, rgb(0 0 0 / 60%) 400px)')).toBe(true);
    // A stop past the section's edge paints nothing there.
    expect(darkensPicture('linear-gradient(to right, transparent -20%, black 0%, black)')).toBe(true);
    expect(darkensPicture('linear-gradient(45deg, black, black 100%, transparent 120%)')).toBe(true);
    expect(darkensPicture('conic-gradient(from 90deg, #000c, rgb(0 0 0 / 60%))')).toBe(true);
  });

  it('is not a light one, a faint one, one that leaves the words light anywhere, or one that follows a site colour', () => {
    expect(darkensPicture(FADE)).toBe(false);
    // Lighter than 40% across the middle, top to bottom.
    expect(darkensPicture('linear-gradient(to bottom, transparent 100%, #000 101%)')).toBe(false);
    expect(darkensPicture('linear-gradient(transparent 30%, rgb(0 0 0 / 60%))')).toBe(false);
    expect(darkensPicture('linear-gradient(to bottom, transparent 20%, rgb(0 0 0 / 70%), transparent 60%)')).toBe(false);
    // Clear somewhere across the section, or round a point, where start-aligned or wide words may sit.
    expect(darkensPicture(SCRIM_PRESETS.find((p) => p.label === 'Darken from the left')!.value)).toBe(false);
    expect(darkensPicture('linear-gradient(to right, transparent 35%, black 45%)')).toBe(false);
    expect(darkensPicture('radial-gradient(circle, transparent, rgb(0 0 0 / 80%))')).toBe(false);
    expect(darkensPicture('radial-gradient(circle at center, rgb(0 0 0 / 50%), transparent)')).toBe(false);
    expect(darkensPicture('radial-gradient(black 0%, transparent 0%)')).toBe(false);
    expect(darkensPicture('linear-gradient(90deg, rgba(0, 0, 0, 0.1), rgba(0, 0, 0, 0.7))')).toBe(false);
    expect(darkensPicture('radial-gradient(closest-side, black, black 100%, transparent 120%)')).toBe(false);
    expect(darkensPicture('radial-gradient(closest-side, black 110%, transparent 120%, black 130%)')).toBe(false);
    expect(darkensPicture('linear-gradient(rgb(0 0 0 / 80%) 0, transparent 400px)')).toBe(false);
    expect(darkensPicture('var(--so-color-inverse)')).toBe(false);
    // Repeating, a gradient clear at its start is clear again in every band, wherever the middle falls (#4520).
    expect(darkensPicture('linear-gradient(transparent 0%, #000c 50%)')).toBe(true);
    expect(darkensPicture('repeating-linear-gradient(transparent 0%, #000c 50%)')).toBe(false);
    expect(darkensPicture('conic-gradient(#000c 0%, transparent 50%)')).toBe(false);
    expect(darkensPicture('rgba(255, 255, 255, 0.6)')).toBe(false);
    expect(darkensPicture('rgba(0, 0, 0, 0.39)')).toBe(false);
    expect(darkensPicture('rgba(52, 52, 52, 0.5)')).toBe(false);
    expect(darkensPicture('rgba(80, 80, 80, 0.7)')).toBe(false);
    expect(darkensPicture('linear-gradient(rgba(0, 0, 0, 0.7), rgba(255, 255, 255, 0.7))')).toBe(false);
    expect(darkensPicture('color-mix(in srgb, black 30%, transparent)')).toBe(false);
    expect(darkensPicture('color-mix(in srgb, var(--so-color-text) 80%, transparent)')).toBe(false);
    expect(darkensPicture('')).toBe(false);
  });
});

describe('a theme section over a darkened picture (#4089)', () => {
  it('renders a Centered hero on a light tone with its Dark tone while its picture is darkened, and storing nothing', () => {
    let { s, id } = placed();
    const file = (st: ProjectState) => generateProject(st).get(pageFile(home(st)))!;
    expect(file(s)).toContain('variant_tone="default"');
    s = bg(s, id, photo(DARKEN));
    expect(tone(s, id)).toBe('inverse');
    expect(file(s)).toContain('variant_tone="inverse"');
    expect(file(s)).not.toContain('variant_tone="default"');
    // The placement keeps the tone chosen.
    expect((home(s).nodes[id] as InstanceNode).variants?.tone ?? 'default').toBe('default');
    // Soft background is a light tone too; Dark and Brand already carry light words.
    for (const [chosen, shown] of [
      ['muted', 'inverse'],
      ['inverse', 'inverse'],
      ['brand', 'brand']
    ]) {
      (home(s).nodes[id] as InstanceNode).variants = { tone: chosen };
      expect(tone(s, id)).toBe(shown);
      expect(file(s)).toContain(`variant_tone="${shown}"`);
    }
    // The other choices stay as they are.
    const n = home(s).nodes[id] as InstanceNode;
    n.variants = { layout: 'start' };
    expect(photoVariants(s, s.components[n.definitionId], n)).toEqual({ layout: 'start', tone: 'inverse' });
    n.variants = {};
    // Removing the overlay, or the picture, shows the tone chosen again.
    const plain = bg(s, id, photo());
    expect(tone(plain, id)).toBe('default');
    expect(file(plain)).toContain('variant_tone="default"');
    const none = bg(s, id, null);
    expect(tone(none, id)).toBe('default');
    expect(file(none)).toContain('variant_tone="default"');
  });

  it('leaves a Section’s tone alone, and a picture the site can’t show', () => {
    // What is placed in a Section may paint a light card of its own, whose words take the Section's colour.
    let { s, id } = placed('layout.section');
    s = bg(s, id, photo('linear-gradient(to bottom, rgba(0, 0, 0, 0.1), rgba(0, 0, 0, 0.7))'));
    expect(tone(s, id)).toBe('default');
    ({ s, id } = placed());
    s = bg(s, id, photo('linear-gradient(to bottom, rgba(0, 0, 0, 0.1), rgba(0, 0, 0, 0.7))'));
    expect(tone(s, id)).toBe('inverse');
    s.assets.assets.a_photo.file = 'static/assets/studio photo.jpg';
    expect(tone(s, id)).toBe('default');
  });

  it('leaves a lightening overlay, Fade to the page background and a picture with no overlay as they are', () => {
    const { s, id } = placed();
    for (const scrim of [FADE, 'rgba(255, 255, 255, 0.7)', undefined]) expect(tone(bg(s, id, photo(scrim)), id)).toBe('default');
  });

  it('keeps the tone chosen where the darkened picture is not what every screen size shows', () => {
    const { s, id } = placed();
    // Only from tablet up: phones see the light tone's own band.
    expect(tone(bg(s, id, photo(DARKEN), 'tablet'), id)).toBe('default');
    // Darkened for every size but lightened on phones.
    const lightened = bg(bg(s, id, photo(DARKEN)), id, photo(FADE), 'phone');
    expect(tone(lightened, id)).toBe('default');
    // A size of its own darkened too: every size is.
    const darkened = bg(bg(s, id, photo(DARKEN)), id, photo('#000000b3'), 'phone');
    expect(tone(darkened, id)).toBe('inverse');
    // A picture set for a width of the container, or for a state, shows in place of the size's there: darkened too, or
    // the tone stays as chosen.
    for (const key of ['cq-narrow', 'cq-wide', 'base:hover']) {
      const ranged = bg(s, id, photo(DARKEN));
      const root = (home(ranged).nodes[id] as InstanceNode).overrides!.root;
      root[key as keyof typeof root] = { backgroundImage: photo() };
      expect(tone(ranged, id)).toBe('default');
      root[key as keyof typeof root] = { backgroundImage: photo('#000000b3') };
      expect(tone(ranged, id)).toBe('inverse');
    }
  });

  it('only where the Dark tone’s words are light in every palette visitors see', () => {
    let { s, id } = placed();
    s = bg(s, id, photo(DARKEN));
    s.tokens.overrides['color.on-inverse'] = '#1a1a1a';
    expect(tone(s, id)).toBe('default');
    delete s.tokens.overrides['color.on-inverse'];
    s.tokens.colorSchemeMode = 'toggle';
    s.tokens.darkOverrides = { 'color.on-inverse': '#202020' };
    expect(tone(s, id)).toBe('default');
    s.tokens.darkOverrides = { 'color.on-inverse': '#f4f4f4' };
    expect(tone(s, id)).toBe('inverse');
    // Light, but see-through.
    s.tokens.darkOverrides = { 'color.on-inverse': 'rgba(244, 244, 244, 0.6)' };
    expect(tone(s, id)).toBe('default');
  });

  it('carries over to a copy of the Centered hero made for the placement (Make unique), and to nothing that only shares its ID', () => {
    let { s, id } = placed();
    s = bg(s, id, photo(DARKEN));
    const release = (home(s).nodes[id] as InstanceNode).definitionId;
    s = apply(s, [{ type: 'component.makeUnique', owner: owner(s), nodeId: id }]);
    const n = home(s).nodes[id] as InstanceNode;
    const copy = s.components[n.definitionId];
    expect(copy.id).not.toBe(release);
    expect(copy.owner).toBe('project');
    expect(tone(s, id)).toBe('inverse');
    expect(generateProject(s).get(pageFile(home(s)))).toContain('variant_tone="inverse"');
    // A project component of its own that happens to carry the release's ID, or a copy not made from a placement.
    const lookalike = { ...copy, componentId: 'hero.centered', provenance: { createdBy: 'user' as const } };
    expect(selectedVariants(lookalike, photoVariants(s, lookalike, n)).tone).toBe('default');
    const unforked = { ...copy, provenance: { ...copy.provenance, forkedFrom: undefined } };
    expect(selectedVariants(unforked, photoVariants(s, unforked, n)).tone).toBe('default');
    // A copy whose code was changed may paint a surface of its own behind the words.
    copy.source = `${copy.source}\n<!-- a card behind the heading -->`;
    expect(tone(s, id)).toBe('default');
  });

  it('leaves another kind of component alone', () => {
    for (const other of ['cta.banner', 'hero.split']) {
      const { s, id } = placed(other);
      const n = home(s).nodes[id] as InstanceNode;
      n.overrides = { root: { base: { backgroundImage: photo(DARKEN) } } };
      expect(photoVariants(s, s.components[n.definitionId], n)).toBe(n.variants);
    }
  });
});
