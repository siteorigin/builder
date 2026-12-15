/** Which rows of a section's list say their own styles hide them, at which sizes, and where that is set (#6434). */
import { describe, expect, it } from 'vitest';
import type { InstanceNode, ResponsiveStyles } from '@shared/types';
import { itemStylesOf } from '@shared/item-styles';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { hiddenItemParts, hiddenItemScope } from '../../src/renderer/src/lib/list-visibility';

const NODE = 'n_gallery6434';

/** A Gallery on a blank Home with rows a and b, the image part styled as given for every item and for a alone. */
function gallery(own: ResponsiveStyles, shared?: ResponsiveStyles) {
  let state = createStarterState('blank', 'Hidden Rows', false);
  const owner = { kind: 'page' as const, id: state.site.homePageId };
  const row = (id: string) => ({
    id,
    image: { assetId: null, alt: '' },
    caption: id,
    action: 'image',
    link: { type: 'none', target: '' }
  });
  state = applyOperations(state, [
    { type: 'node.insert', owner, componentId: 'media.gallery', newNodeId: NODE },
    { type: 'instance.setProp', owner, nodeId: NODE, prop: 'images', value: [row('a'), row('b')] }
  ]).state;
  const node = state.pages[owner.id].nodes[NODE] as InstanceNode;
  node.itemOverrides = { image: { list: 'images', items: { a: own } } };
  if (shared) node.overrides = { ...node.overrides, image: shared };
  const read = (st = state, id = 'a') => {
    const n = st.pages[owner.id].nodes[NODE] as InstanceNode;
    return hiddenItemParts(st, st.components[n.definitionId], n, 'images', id);
  };
  return { state, owner, read };
}
const sizesOf = (own: ResponsiveStyles, shared?: ResponsiveStyles) =>
  gallery(own, shared)
    .read()
    .map((p) => p.sizes);

describe('hiddenItemParts', () => {
  it('names the part and the sizes its item alone is hidden at', () => {
    const { read } = gallery({ phone: { hidden: true } });
    expect(read()).toEqual([{ partId: 'image', sizes: ['phone'], text: 'Image hidden on phone' }]);
    expect(read(undefined, 'b')).toEqual([]);
  });

  it('reads only the list its styles were set for', () => {
    const { state, owner } = gallery({ phone: { hidden: true } });
    const n = state.pages[owner.id].nodes[NODE] as InstanceNode;
    expect(hiddenItemParts(state, state.components[n.definitionId], n, 'other', 'a')).toEqual([]);
  });

  it('reads the sizes as the stylesheet does', () => {
    expect(sizesOf({ base: { hidden: true } })).toEqual([['phone', 'tablet', 'desktop', 'wide']]);
    expect(sizesOf({ base: { hidden: true }, phone: { hidden: false } })).toEqual([['tablet', 'desktop', 'wide']]);
    // Desktop's setting reaches a Wide screen until that has its own.
    expect(sizesOf({ desktop: { hidden: true } })).toEqual([['desktop', 'wide']]);
    expect(sizesOf({ desktop: { hidden: true }, wide: { hidden: false } })).toEqual([['desktop']]);
  });

  it('leaves out what is not the item’s own Visibility to undo', () => {
    // Hidden for every item, whatever else the item sets.
    expect(sizesOf({ base: { radius: '0' } }, { phone: { hidden: true } })).toEqual([]);
    expect(sizesOf({ phone: { hidden: false } }, { phone: { hidden: true } })).toEqual([]);
    // Reset, it would still be hidden there with the others; on tablets it would show.
    expect(sizesOf({ phone: { hidden: true } }, { phone: { hidden: true } })).toEqual([]);
    expect(sizesOf({ phone: { hidden: true }, tablet: { hidden: true } }, { phone: { hidden: true } })).toEqual([['tablet']]);
    // Shown on phones by the shared custom CSS, where this item alone is hidden: with no styles left, it follows that.
    expect(sizesOf({ phone: { hidden: true } }, { base: { hidden: true }, phone: { customCss: 'display: block;' } })).toEqual([['phone']]);
    // Its own custom CSS shows it on phones whatever All sizes says.
    expect(sizesOf({ base: { hidden: true }, phone: { customCss: 'display: block;' } })).toEqual([['tablet', 'desktop', 'wide']]);
    expect(sizesOf({ phone: { customCss: 'display: none;' } })).toEqual([]);
  });

  it('follows the item when it moves, and goes once the item’s setting is reset, leaving the others', () => {
    const { state, owner, read } = gallery({ phone: { hidden: true } });
    const both = applyOperations(state, [
      { type: 'node.setStyle', owner, nodeId: NODE, partId: 'image', itemId: 'b', scope: 'tablet', property: 'hidden', value: true },
      { type: 'instance.listMove', owner, nodeId: NODE, prop: 'images', itemId: 'a', index: 1 }
    ]).state;
    expect((both.pages[owner.id].nodes[NODE] as InstanceNode).props.images).toMatchObject([{ id: 'b' }, { id: 'a' }]);
    expect(read(both, 'a')).toMatchObject([{ sizes: ['phone'] }]);
    expect(read(both, 'b')).toMatchObject([{ sizes: ['tablet'] }]);
    const reset = applyOperations(both, [
      { type: 'node.setStyle', owner, nodeId: NODE, partId: 'image', itemId: 'a', scope: 'phone', property: 'hidden', value: null }
    ]).state;
    expect(read(reset, 'a')).toEqual([]);
    expect(read(reset, 'b')).toMatchObject([{ sizes: ['tablet'] }]);
  });

  it('reads a managed component’s repeated part under its design', () => {
    const { state, owner } = gallery({});
    const def = structuredClone(state.components[(state.pages[owner.id].nodes[NODE] as InstanceNode).definitionId]);
    const managed = {
      ...def,
      kind: 'managed' as const,
      source: undefined,
      parts: { card: { label: 'Card', nodeId: 'card' } },
      tree: {
        rootIds: ['root'],
        nodes: {
          root: { id: 'root', kind: 'element', tag: 'div', children: ['rep'] },
          rep: { id: 'rep', kind: 'repeat', list: { $prop: 'images' }, children: ['card'] },
          card: { id: 'card', kind: 'element', tag: 'div', children: [], styles: { tablet: { hidden: true } } }
        }
      }
    } as unknown as typeof def;
    const node = {
      ...(state.pages[owner.id].nodes[NODE] as InstanceNode),
      itemOverrides: { card: { list: 'images', items: { a: { phone: { hidden: true }, tablet: { hidden: true } } } } }
    } as InstanceNode;
    // The design hides every card on tablets; the phone is this card's own.
    expect(hiddenItemParts(state, managed, node, 'images', 'a')).toEqual([
      { partId: 'card', sizes: ['phone'], text: 'Card hidden on phone' }
    ]);
  });
});

describe('hiddenItemScope', () => {
  it('opens the size whose setting hides the part in the preview, else the first it is hidden at', () => {
    const at = (own: ResponsiveStyles, preview: 'phone' | 'desktop' | 'wide') => {
      const { state, owner, read } = gallery(own);
      const n = state.pages[owner.id].nodes[NODE] as InstanceNode;
      return hiddenItemScope(itemStylesOf(state.components[n.definitionId], n, 'image', 'a'), read()[0].sizes, preview);
    };
    expect(at({ phone: { hidden: true } }, 'desktop')).toBe('phone');
    expect(at({ base: { hidden: true } }, 'phone')).toBe('base');
    expect(at({ base: { hidden: true }, phone: { hidden: true } }, 'phone')).toBe('phone');
    expect(at({ desktop: { hidden: true } }, 'wide')).toBe('desktop');
    expect(at({ phone: { hidden: true }, desktop: { hidden: true } }, 'wide')).toBe('desktop');
    expect(at({ phone: { hidden: true }, wide: { hidden: true } }, 'wide')).toBe('wide');
  });
});
