/**
 * Hover lifts and picture zooms on Foundation's own sections (#2061): every repeated card, plan, slide, item and block
 * part of both releases offers the typed shift, scale and transition controls beside its surface controls, and every
 * card picture offers scale and transitions, so the Inspector and the assistant can lift a Gallery item or zoom a
 * card's picture on the shipped section instead of rebuilding it as a design of the project's own. A Gallery whose
 * pictures open full size takes the lift on its new Item part, through the class its code places on each item.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, InstanceNode, ProjectState } from '@shared/types';
import { placementStyleControls } from '@shared/styles';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';

const RELEASES = ['resources/packs/foundation/pack.json', 'resources/packs-dev/foundation-alt/pack.json'];
const SURFACE = ['background', 'border', 'radius', 'shadow'];
const LIFT = ['translateX', 'translateY', 'scale', 'transition', 'transitionDuration', 'transitionEasing'];
const ZOOM = ['scale', 'transition', 'transitionDuration', 'transitionEasing'];

/** The parts the issue names: repeated cards and blocks that lift, and card pictures that zoom. */
const LIFTS: Record<string, string[]> = {
  'features.grid': ['card'],
  'features.bento': ['card', 'featured'],
  'testimonials.grid': ['card', 'featuredCard'],
  'pricing.plans': ['plan'],
  'pricing.toggle': ['plan'],
  'content.pages': ['card'],
  'blog.featured': ['card'],
  'blog.posts': ['card'],
  'team.grid': ['card'],
  'media.carousel': ['slide'],
  'media.gallery': ['item'],
  'block.feature': ['root'],
  'block.stat': ['root'],
  'block.testimonial': ['root'],
  'block.callout': ['root'],
  'block.download': ['root', 'tile']
};
const ZOOMS: Record<string, string[]> = {
  'features.bento': ['cardImage', 'featuredImage'],
  'content.pages': ['cardImage'],
  'blog.featured': ['cardImage'],
  'blog.posts': ['cardImage'],
  'team.grid': ['portrait'],
  'media.carousel': ['image'],
  'media.gallery': ['image'],
  'block.feature': ['image'],
  'block.testimonial': ['portrait']
};

describe('Foundation parts that lift and zoom', () => {
  for (const file of RELEASES) {
    it(`offers a shift, scale and transition on every repeated card and block, and a zoom on every card picture, in ${file}`, () => {
      const pack = JSON.parse(readFileSync(file, 'utf8')) as { components: ComponentDefinition[] };
      const def = (componentId: string) => pack.components.find((c) => c.componentId === componentId)!;
      for (const [componentId, parts] of Object.entries(LIFTS))
        for (const partId of parts) {
          const offered = placementStyleControls(def(componentId), partId, true);
          expect(offered, `${componentId} ${partId}`).toEqual(expect.arrayContaining([...SURFACE, ...LIFT]));
        }
      for (const [componentId, parts] of Object.entries(ZOOMS))
        for (const partId of parts)
          expect(placementStyleControls(def(componentId), partId, true), `${componentId} ${partId}`).toEqual(expect.arrayContaining(ZOOM));
      // The new parts are repeated per item, and the code places their classes on each item.
      expect(def('media.gallery').parts.item).toMatchObject({ nodeId: 'item', list: 'images' });
      expect(def('media.gallery').source).toContain("<figure class={['gallery__figure', so_o?.item, so_oi?.[item.id]?.item]}>");
      expect(def('team.grid').parts.card).toMatchObject({ nodeId: 'card', list: 'people' });
      expect(def('team.grid').source).toContain("<li class={['team__member', so_o?.card, so_oi?.[person.id]?.card]}>");
      // A carousel's track clips above and below, so it keeps room there for a lifted slide without moving the section.
      expect(def('media.carousel').source).toMatch(
        /\.carousel__track\) \{[^}]*padding-block: var\(--so-space-sm\);\s*margin-block: calc\(-1 \* var\(--so-space-sm\)\);/
      );
    });
  }
});

describe('a Gallery that opens its pictures full size lifts on hover', () => {
  /** Home with a Foundation Gallery of two pictures that open full size, placed first. */
  function withGallery(): { s: ProjectState; owner: { kind: 'page'; id: string }; gallery: string; ids: string[] } {
    const s0 = createStarterState('business', 'Lift Studio', false);
    const owner = { kind: 'page' as const, id: s0.site.homePageId };
    const images = ['Harbour', 'Lighthouse'].map((caption) => ({
      image: { assetId: null, alt: '' },
      caption,
      action: 'image',
      link: { type: 'none', target: '' }
    }));
    const placed = applyOperations(s0, [
      { type: 'node.insert', owner, parentId: null, index: 0, componentId: 'media.gallery', props: { images } }
    ]);
    const s = placed.state;
    const gallery = placed.results[0].nodeId as string;
    const ids = ((s.pages[owner.id].nodes[gallery] as InstanceNode).props.images as Array<{ id: string }>).map((i) => i.id);
    expect(ids).toHaveLength(2);
    return { s, owner, gallery, ids };
  }

  it('takes a resting transition and a hover lift on every item, a focus lift on one, and a zoom on its pictures', () => {
    const { s, owner, gallery, ids } = withGallery();
    const styled = applyOperations(s, [
      { type: 'node.setStyle', owner, nodeId: gallery, partId: 'item', scope: 'base', property: 'transition', value: 'transform' },
      { type: 'node.setStyle', owner, nodeId: gallery, partId: 'item', scope: 'base', property: 'transitionDuration', value: 200 },
      {
        type: 'node.setStyle',
        owner,
        nodeId: gallery,
        partId: 'item',
        scope: 'base',
        state: 'hover',
        property: 'translateY',
        value: '-4px'
      },
      {
        type: 'node.setStyle',
        owner,
        nodeId: gallery,
        partId: 'item',
        itemId: ids[1],
        scope: 'base',
        state: 'focus',
        property: 'translateY',
        value: '-6px'
      },
      { type: 'node.setStyle', owner, nodeId: gallery, partId: 'image', scope: 'base', state: 'hover', property: 'scale', value: 1.03 }
    ]).state;
    const node = styled.pages[styled.site.homePageId].nodes[gallery] as InstanceNode;
    expect(node.overrides?.item).toEqual({
      base: { transition: 'transform', transitionDuration: 200 },
      'base:hover': { translateY: '-4px' }
    });
    expect(node.overrides?.image).toEqual({ 'base:hover': { scale: 1.03 } });
    expect(node.itemOverrides?.item).toEqual({ list: 'images', items: { [ids[1]]: { 'base:focus': { translateY: '-6px' } } } });

    const files = generateProject(styled, { instrument: false });
    const page = files.get('src/routes/+page.svelte')!;
    const shared = JSON.parse(page.match(/so_o=\{(\{[^}]*\})\}/)![1]) as Record<string, string>;
    const item = shared.item.split(' ')[0];
    const image = shared.image.split(' ')[0];
    const one = (JSON.parse(page.match(/so_oi=\{(\{.*?\}\})\}/)![1]) as Record<string, Record<string, string>>)[ids[1]].item.split(' ')[0];
    const css = [...files.entries()]
      .filter(([p]) => p.endsWith('.css'))
      .map(([, c]) => c)
      .join('\n');
    const at = (cls: string, state: string, decl: string) => new RegExp(`\\.${cls}:where\\(${state}[^{]*\\{[^}]*${decl}`);
    // The lift moves the item only for visitors who have not asked for reduced motion (#3492).
    expect(css).toMatch(
      new RegExp(
        `@media \\(hover: hover\\) \\{(?:[^@]|@media \\(prefers-reduced-motion: no-preference\\))*?@media \\(prefers-reduced-motion: no-preference\\) \\{\\s*\\.${item}(\\.${item})*:where\\(:hover\\)[^{]*\\{[^}]*--_so-translate-y: -4px`
      )
    );
    expect(css).toMatch(at(item, ':hover', 'translate: var\\(--_so-translate-x, 0px\\) var\\(--_so-translate-y, 0px\\)'));
    expect(css).toMatch(at(image, ':hover', 'scale: 1.03'));
    // Keyboard focus reaches the item through the link around it, which opens the picture.
    expect(css).toMatch(
      new RegExp(
        `@media \\(prefers-reduced-motion: no-preference\\) \\{\\s*\\.${one}(\\.${one})*:where\\(:focus-visible, \\.so-action:focus-visible > \\*, :has\\(:focus-visible\\)\\)[^{]*\\{[^}]*--_so-translate-y: -6px`
      )
    );
    expect(css).toMatch(new RegExp(`\\.${item}[^{]*\\{[^}]*transition-property: translate, scale, rotate, transform`));
    expect(css).toMatch(new RegExp(`\\.${item}[^{]*\\{[^}]*transition-duration: 200ms`));
  });

  it('refuses a lift on press, which changes only how the item looks', () => {
    const { s, owner, gallery } = withGallery();
    expect(() =>
      applyOperations(s, [
        {
          type: 'node.setStyle',
          owner,
          nodeId: gallery,
          partId: 'item',
          scope: 'base',
          state: 'active',
          property: 'translateY',
          value: '-4px'
        }
      ])
    ).toThrow(/cannot change while pressed/);
  });
});
