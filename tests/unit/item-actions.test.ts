import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, GraphNode, InstanceNode, ListItem, PageDoc } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { installComponent, makeInstance } from '@engine/install';
import { itemActionHidden, itemActionHiddenFields, itemActionLinks } from '@engine/item-actions';
import { locateField } from '@engine/locate';
import { contentFieldsHolding } from '@engine/content-field';

/** #4093: a list item's destination that only its click action follows is out of the way unless that action is Follow link. */

function gallery() {
  const state = createStarterState('business', 'Test Studio', false);
  const page = Object.values(state.pages).find((p) => p.title === 'About') as PageDoc;
  const def = state.components[installComponent(state, 'media.gallery')];
  const node: InstanceNode = makeInstance(def, {});
  page.nodes[node.id] = node;
  page.rootIds.push(node.id);
  const link = (slug: string) => ({ type: 'url', target: `https://example.com/${slug}` });
  node.props.images = [
    { id: 'full', image: { assetId: null, alt: '' }, caption: 'Kitchen', action: 'image', link: link('kitchen') },
    { id: 'follow', image: { assetId: null, alt: '' }, caption: 'Loft', action: 'link', link: link('loft') },
    { id: 'none', image: { assetId: null, alt: '' }, caption: 'Porch', action: 'none', link: link('porch') },
    { id: 'unset', image: { assetId: null, alt: '' }, caption: 'Garden', link: link('garden') }
  ];
  return { state, page, def, node, link };
}

/** A managed design: one figure per item of `images`, following its link through its action, plus `extra` inside the repeat. */
function managed(def: ComponentDefinition, extra: GraphNode[] = []): ComponentDefinition {
  const nodes: Record<string, GraphNode> = {
    r: { id: 'r', kind: 'repeat', list: { $prop: 'images' }, children: ['fig', ...extra.map((n) => n.id)] } as GraphNode,
    fig: { id: 'fig', kind: 'element', tag: 'figure', children: [], link: { $item: 'link' }, action: { $item: 'action' } } as GraphNode
  };
  for (const n of extra) nodes[n.id] = n;
  const { source: _s, sourcePath: _p, outline: _o, ...rest } = structuredClone(def);
  return { ...rest, kind: 'managed', tree: { rootIds: ['r'], nodes } } as ComponentDefinition;
}

describe('item action links (#4093)', () => {
  it('pairs the shipped Gallery’s Link with its When clicked, from the outline of its markup', () => {
    const { def } = gallery();
    expect(def.kind).toBe('code');
    expect([...itemActionLinks(def, 'images')]).toEqual([['link', ['action']]]);
    // Other settings, and settings that are not a list, pair nothing.
    expect(itemActionLinks(def, 'heading').size).toBe(0);
    expect(itemActionLinks(def, 'nope').size).toBe(0);
    expect(itemActionLinks(undefined, 'images').size).toBe(0);
  });

  it('leaves Link out of an item unless it follows its link, the default included', () => {
    const { def, node } = gallery();
    const items = node.props.images as ListItem[];
    const hidden = Object.fromEntries(items.map((it) => [it.id, itemActionHidden(def, 'images', it)]));
    expect(hidden).toEqual({ full: ['link'], follow: [], none: ['link'], unset: ['link'] });
    // An action bound to something else is known only where the page renders.
    expect(itemActionHidden(def, 'images', { id: 'b', action: { $prop: 'mode' } } as unknown as ListItem)).toEqual([]);
    expect(itemActionHiddenFields(def, 'images')?.(items[0])).toEqual(['link']);
    expect(itemActionHiddenFields(def, 'heading')).toBeUndefined();
  });

  it('reads a managed design the same way, and keeps a link anything else reads', () => {
    const { def, node } = gallery();
    const item = (node.props.images as ListItem[])[0];
    expect(itemActionHidden(managed(def), 'images', item)).toEqual(['link']);
    // A Read more button follows the same destination whatever a click on the picture does.
    const button = { id: 'more', kind: 'link', link: { $item: 'link' }, label: 'Read more' } as unknown as GraphNode;
    expect(itemActionLinks(managed(def, [button]), 'images').size).toBe(0);
    // So does a card that links without an action, and one whose action is fixed on Follow link.
    const card = { id: 'card', kind: 'element', tag: 'div', children: [], link: { $item: 'link' } } as unknown as GraphNode;
    expect(itemActionLinks(managed(def, [card]), 'images').size).toBe(0);
    const fixed = { ...card, id: 'fixed', action: 'link' } as unknown as GraphNode;
    expect(itemActionLinks(managed(def, [fixed]), 'images').size).toBe(0);
    // One whose action is fixed on something else never follows it, and changes nothing.
    const still = { ...card, id: 'still', action: 'image' } as unknown as GraphNode;
    expect(itemActionHidden(managed(def, [still]), 'images', item)).toEqual(['link']);
    // A nested component in a slot renders with the item in scope: a button there follows the link too.
    const more = { ...button, id: 'slotted' } as GraphNode;
    const nested = { id: 'nested', kind: 'instance', definitionId: 'x', props: {}, slots: { body: ['slotted'] } } as unknown as GraphNode;
    const slotted = managed(def, [nested]);
    slotted.tree!.nodes.slotted = more;
    expect(itemActionLinks(slotted, 'images').size).toBe(0);
    // So may a nested component handed the whole list.
    const handed = managed(def);
    handed.tree!.nodes.list = {
      id: 'list',
      kind: 'instance',
      definitionId: 'x',
      props: { items: { $prop: 'images' } }
    } as unknown as GraphNode;
    handed.tree!.rootIds.push('list');
    expect(itemActionLinks(handed, 'images').size).toBe(0);
  });

  it('reads the shipped Gallery’s photo link in its click action alone, as its outline says', () => {
    // The outline records what the markup shows; this holds the markup to following the link only through SoAction.
    const { def } = gallery();
    const source = def.source ?? '';
    expect(source.match(/\bitem\??\.link\b/g)).toEqual(['item.link']);
    expect(source).toMatch(/<SoAction\s+mode=\{item\.action\}\s+link=\{item\.link\}/);
  });

  it('pairs nothing in a Gallery whose code is no longer the shipped one', () => {
    const { def } = gallery();
    const changed = { ...structuredClone(def), source: `${def.source}\n<!-- mine -->` };
    expect(itemActionLinks(changed, 'images').size).toBe(0);
  });

  it('holds a shown link only in the items that follow it', () => {
    const { state, node } = gallery();
    const same = { type: 'url', target: 'https://example.com/shared' };
    for (const it of node.props.images as ListItem[]) it.link = same;
    const holding = contentFieldsHolding(state, node, (x) => x === same);
    expect(holding).toEqual([{ prop: 'images', itemId: 'follow', field: 'link' }]);
  });

  it('finds no Link field in an item that doesn’t follow it, and the one it had in one that does', () => {
    const { state, page, node, link } = gallery();
    const owner = { kind: 'page' as const, id: page.id };
    const at = (itemId: string, field: string) => locateField(state, { owner, nodeId: node.id, prop: 'images', itemId, field });
    expect(at('full', 'link').ok).toBe(false);
    expect(at('unset', 'link').ok).toBe(false);
    expect(at('full', 'action').ok).toBe(true);
    const follow = at('follow', 'link');
    expect(follow.ok && follow.value).toEqual(link('loft'));
    // The hint names what the row does have.
    const missing = at('full', 'link');
    expect(!missing.ok && missing.hint).not.toMatch(/\blink\b/);
    expect(!missing.ok && missing.hint).toMatch(/\baction\b/);
    expect(follow.ok && follow.path.slice(-2)).toEqual(['Loft', 'Link']);
  });
});
