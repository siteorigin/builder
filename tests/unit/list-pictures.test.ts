/**
 * Which rows of a bundled section lead to their own picture's Image focus, and when a row has one of its own (#4094):
 * every Foundation section whose list items carry a picture it crops one item at a time, and none whose code isn't a
 * release's or whose part doesn't take styles.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, InstanceNode } from '@shared/types';
import { catalogueComponent } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { placementStyleControls } from '@shared/styles';
import { itemFocusScope, itemHasOwnFocus, listPictureParts } from '../../src/renderer/src/lib/list-pictures';

const foundation = (componentId: string) => catalogueComponent('foundation', componentId)!;

describe('listPictureParts', () => {
  it('finds the part that crops each row’s picture in every bundled section with one', () => {
    const cases: Array<[componentId: string, list: string, field: string, part: string]> = [
      ['media.gallery', 'images', 'image', 'image'],
      ['team.grid', 'people', 'portrait', 'portrait'],
      ['media.carousel', 'slides', 'image', 'image'],
      ['features.bento', 'items', 'image', 'cardImage'],
      ['features.alternating', 'items', 'image', 'rowImage'],
      ['content.pages', 'items', 'image', 'cardImage']
    ];
    for (const [componentId, list, field, part] of cases)
      expect([...listPictureParts(foundation(componentId), list, true)], componentId).toEqual([[field, part]]);
    // Only the rows of the list asked about.
    expect(listPictureParts(foundation('media.gallery'), 'people', true).size).toBe(0);
  });

  it('leads only where the part’s Style offers Image focus', () => {
    const gallery = foundation('media.gallery');
    // A Make unique copy keeps its pack, and its picture part other controls, but its Style has no Image focus.
    const copy: ComponentDefinition = { ...gallery, owner: 'project', provenance: { ...gallery.provenance!, pack: 'foundation' } };
    expect(placementStyleControls(copy, 'image', true)).toContain('radius');
    expect(placementStyleControls(copy, 'image', true)).not.toContain('objectPosition');
    expect(listPictureParts(copy, 'images', true).size).toBe(0);
  });

  it('finds none for a list with no cropped picture, code that takes no styles, or code that isn’t a release’s', () => {
    const gallery = foundation('media.gallery');
    expect(listPictureParts(foundation('features.grid'), 'items', true).size).toBe(0);
    // Its code doesn't place the classes it is given: no style reaches the picture.
    expect(listPictureParts(gallery, 'images', false).size).toBe(0);
    // A project's own code is not known to crop its pictures the way a release's does.
    const own: ComponentDefinition = { ...gallery, owner: 'project', provenance: undefined };
    expect(listPictureParts(own, 'images', true).size).toBe(0);
  });

  it('leaves out a field two parts show, since a row could lead to either', () => {
    const gallery = foundation('media.gallery');
    const twice: ComponentDefinition = {
      ...gallery,
      parts: { ...gallery.parts, image2: { ...gallery.parts.image, nodeId: 'image2' } },
      source: gallery.source!.replace(
        /<SoImage\b[^>]*so_o\?\.image\b[^>]*\/>/,
        (tag) => `${tag}${tag.replace(/so_o\?\.image\b/, 'so_o?.image2')}`
      )
    };
    expect(twice.source).toContain('so_o?.image2');
    expect(listPictureParts(twice, 'images', true).size).toBe(0);
  });
});

/** A Gallery on a blank Home with rows a and b: a point for every picture, b's own on phones, and a's own corners. */
function galleryWithFocus() {
  let state = createStarterState('blank', 'Own Focus', false);
  const owner = { kind: 'page' as const, id: state.site.homePageId };
  state = applyOperations(state, [{ type: 'node.insert', owner, componentId: 'media.gallery', newNodeId: 'n_gallery4094' }]).state;
  const picture = { assetId: null, alt: '' };
  state = applyOperations(state, [
    {
      type: 'instance.setProp',
      owner,
      nodeId: 'n_gallery4094',
      prop: 'images',
      value: [
        { id: 'a', image: picture, caption: 'A', action: 'image', link: { type: 'none', target: '' } },
        { id: 'b', image: picture, caption: 'B', action: 'image', link: { type: 'none', target: '' } }
      ]
    },
    { type: 'node.setStyle', owner, nodeId: 'n_gallery4094', partId: 'image', scope: 'base', property: 'objectPosition', value: '50% 80%' },
    {
      type: 'node.setStyle',
      owner,
      nodeId: 'n_gallery4094',
      partId: 'image',
      itemId: 'b',
      scope: 'phone',
      property: 'objectPosition',
      value: '50% 20%'
    },
    { type: 'node.setStyle', owner, nodeId: 'n_gallery4094', partId: 'image', itemId: 'a', scope: 'base', property: 'radius', value: '0' }
  ]).state;
  const gallery = state.pages[owner.id].nodes.n_gallery4094 as InstanceNode;
  return { gallery, def: state.components[gallery.definitionId] };
}

describe('itemHasOwnFocus', () => {
  it('is true for an item with a focus point of its own at any size, and not for one that follows the shared style', () => {
    const { gallery, def } = galleryWithFocus();
    // a has a style of its own, but no focus point; b has one on phones only.
    expect(itemHasOwnFocus(def, gallery, 'image', 'a')).toBe(false);
    expect(itemHasOwnFocus(def, gallery, 'image', 'b')).toBe(true);
    expect(itemHasOwnFocus(def, gallery, 'image', 'missing')).toBe(false);
  });
});

describe('itemFocusScope', () => {
  it('opens at the previewed size only when Style is on All sizes and the item keeps its own point there', () => {
    const { gallery, def } = galleryWithFocus();
    expect(itemFocusScope(def, gallery, 'image', 'b', 'base', 'phone')).toBe('phone');
    // Its phone point doesn't show on a desktop preview, and a's point is every picture's.
    expect(itemFocusScope(def, gallery, 'image', 'b', 'base', 'desktop')).toBe('base');
    expect(itemFocusScope(def, gallery, 'image', 'a', 'base', 'phone')).toBe('base');
    // A size the author chose stays chosen.
    expect(itemFocusScope(def, gallery, 'image', 'b', 'tablet', 'phone')).toBe('tablet');
  });
});
