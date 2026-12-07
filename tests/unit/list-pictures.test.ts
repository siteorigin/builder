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
import { itemHasOwnFocus, listPictureParts } from '../../src/renderer/src/lib/list-pictures';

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

describe('itemHasOwnFocus', () => {
  it('is true for an item with a focus point of its own at any size, and not for one that follows the shared style', () => {
    let state = createStarterState('blank', 'Own Focus', false);
    const owner = { kind: 'page' as const, id: state.site.homePageId };
    state = applyOperations(state, [{ type: 'node.insert', owner, componentId: 'media.gallery' }]).state;
    const find = () =>
      Object.values(state.pages[owner.id].nodes).find(
        (n): n is InstanceNode => n.kind === 'instance' && state.components[n.definitionId]?.componentId === 'media.gallery'
      )!;
    const gallery = find();
    const def = state.components[gallery.definitionId];
    const picture = { assetId: null, alt: '' };
    state = applyOperations(state, [
      {
        type: 'instance.setProp',
        owner,
        nodeId: gallery.id,
        prop: 'images',
        value: [
          { id: 'a', image: picture, caption: 'A', action: 'image', link: { type: 'none', target: '' } },
          { id: 'b', image: picture, caption: 'B', action: 'image', link: { type: 'none', target: '' } }
        ]
      },
      // Every picture's focus, then b's own on phones only.
      { type: 'node.setStyle', owner, nodeId: gallery.id, partId: 'image', scope: 'base', property: 'objectPosition', value: '50% 80%' },
      {
        type: 'node.setStyle',
        owner,
        nodeId: gallery.id,
        partId: 'image',
        itemId: 'b',
        scope: 'phone',
        property: 'objectPosition',
        value: '50% 20%'
      },
      // a has a style of its own, but not a focus point.
      { type: 'node.setStyle', owner, nodeId: gallery.id, partId: 'image', itemId: 'a', scope: 'base', property: 'radius', value: '0' }
    ]).state;
    const placed = find();
    expect(itemHasOwnFocus(def, placed, 'image', 'a')).toBe(false);
    expect(itemHasOwnFocus(def, placed, 'image', 'b')).toBe(true);
    expect(itemHasOwnFocus(def, placed, 'image', 'missing')).toBe(false);
  });
});
