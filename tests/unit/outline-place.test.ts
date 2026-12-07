/**
 * Where a selection that is no heading sits in Layers → Headings (#4176): the first heading inside it, else the last
 * one before it.
 */
import { describe, expect, it } from 'vitest';
import type { ElementRef, GraphNode, InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { pageOutline, selectionPlace } from '@shared/outline';

const state = createStarterState('business', 'Test Studio', false);
const home = state.site.homePageId;
const page = { kind: 'page' as const, id: home };
const { rows } = pageOutline(state, home);
const roots = state.pages[home].rootIds;
const own = (nodeId: string) => rows.filter((r) => r.heading.owner.kind === 'page' && r.heading.nodeId === nodeId);
const at = (nodeId: string, extra: Partial<ElementRef> = {}): ElementRef => ({ owner: page, instancePath: [], nodeId, ...extra });
const placeIn = (s: ProjectState, selection: ElementRef) => selectionPlace(s, page, pageOutline(s, home).rows, selection);
const grid = roots.find((id) => {
  const n = state.pages[home].nodes[id];
  return n.kind === 'instance' && state.components[n.definitionId]?.componentId === 'features.grid';
})!;

/** The page with an element holding no heading written at `index` among its sections. */
function withBox(index: number): ProjectState {
  const s = structuredClone(state);
  const box = { id: 'box', kind: 'element', tag: 'div', children: [] } as unknown as GraphNode;
  s.pages[home].nodes.box = box;
  s.pages[home].rootIds.splice(index, 0, 'box');
  return s;
}

describe('selectionPlace', () => {
  it('names the first heading inside a selected section', () => {
    for (const id of roots.filter((id) => own(id).length))
      expect(placeIn(state, at(id))).toEqual({ key: own(id)[0].key, where: 'inside' });
  });

  it('names the heading before an element that holds none', () => {
    const index = roots.findIndex((id) => own(id).length) + 1;
    expect(placeIn(withBox(index), at('box'))).toEqual({ key: own(roots[index - 1]).at(-1)!.key, where: 'before' });
  });

  it('names the shared header’s heading, or nothing, before the page’s first element', () => {
    const header = rows.filter((r) => r.heading.owner.kind === 'shell' && r.heading.owner.id === 'header');
    const found = placeIn(withBox(0), at('box'));
    expect(found).toEqual(header.length ? { key: header.at(-1)!.key, where: 'before' } : null);
  });

  const part = (partId: string, itemPath?: string[]): ElementRef => {
    const def = state.components[(state.pages[home].nodes[grid] as InstanceNode).definitionId];
    return { owner: page, instancePath: [grid], nodeId: def.parts[partId].nodeId, partId, ...(itemPath ? { itemPath } : {}) };
  };

  it('keeps to the card selected inside a section', () => {
    const items = (state.pages[home].nodes[grid] as InstanceNode).props.items as Array<{ id: string }>;
    const card = part('card', [items[2].id]);
    const title = own(grid).find((r) => r.heading.itemPath?.[0] === items[2].id)!;
    expect(placeIn(state, card)).toEqual({ key: title.key, where: 'inside' });
    // The card's icon is not in what headings are read through: the card's own title is near it.
    expect(placeIn(state, part('cardIcon', [items[2].id]))).toEqual({ key: title.key, where: 'near' });
    // The grid of cards holds the first card's title, not the section's heading above it.
    expect(placeIn(state, part('grid'))).toEqual({ key: own(grid)[1].key, where: 'inside' });
  });

  it('says nothing for a selection elsewhere', () => {
    expect(placeIn(state, { owner: { kind: 'page', id: 'other' }, instancePath: [], nodeId: roots[0] })).toBeNull();
    expect(placeIn(state, at('gone'))).toBeNull();
  });
});
