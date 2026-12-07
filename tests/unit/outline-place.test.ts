/**
 * Where a selection that is no heading sits in Layers → Headings (#4176): the first heading inside it, else the last
 * one before it.
 */
import { describe, expect, it } from 'vitest';
import type { ElementRef, GraphNode, InstanceNode, ProjectState, TextNode } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { applyOperations } from '@pipeline/apply';
import { createStarterState } from '@catalogue/starters';
import { isSelectedHeading, pageOutline, selectionPlace } from '@shared/outline';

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
    for (const id of roots.filter((id) => own(id).length)) expect(placeIn(state, at(id))).toEqual({ key: own(id)[0].key, where: 'inside' });
  });

  it('names the nearest heading before an element that holds none', () => {
    // After the grid, whose last card's title is the nearest of several headings above.
    const index = roots.indexOf(grid) + 1;
    expect(placeIn(withBox(index), at('box'))).toEqual({ key: own(grid).at(-1)!.key, where: 'before' });
  });

  it('says nothing before the page’s first element, with no heading in the header', () => {
    expect(placeIn(withBox(0), at('box'))).toBeNull();
  });

  it('names the page’s last heading before the footer’s first element', () => {
    const s = structuredClone(state);
    const footer = s.site.shell.footer;
    footer.nodes.box = { id: 'box', kind: 'element', tag: 'div', children: [] } as unknown as GraphNode;
    footer.rootIds.unshift('box');
    const last = rows.filter((r) => r.heading.owner.kind === 'page').at(-1)!;
    expect(placeIn(s, { owner: { kind: 'shell', id: 'footer' }, instancePath: [], nodeId: 'box' })).toEqual({
      key: last.key,
      where: 'before'
    });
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
    // The grid of cards holds the first card's title, not the section's heading above it.
    expect(placeIn(state, part('grid'))).toEqual({ key: own(grid)[1].key, where: 'inside' });
  });

  it('says nothing for a selection elsewhere', () => {
    expect(placeIn(state, { owner: { kind: 'page', id: 'other' }, instancePath: [], nodeId: roots[0] })).toBeNull();
    expect(placeIn(state, at('gone'))).toBeNull();
  });
});

describe('selectionPlace in designs and slots', () => {
  const text = (id: string, tag: string, words: string) => ({ kind: 'text', id, tag, text: words });
  const box = (id: string, children: string[]) => ({ kind: 'element', id, tag: 'div', children });
  const blank = () => {
    const s = createStarterState('blank', 'Test Studio', false);
    return { s, owner: { kind: 'page' as const, id: s.site.homePageId } };
  };
  const apply = (s: ProjectState, op: unknown) => {
    const r = applyOperations(s, [op as EditOperation]);
    return { s: r.state, result: r.results[0] as { nodeId: string; definitionId: string } };
  };
  const find = (s: ProjectState, selection: ElementRef) => {
    const { rows } = pageOutline(s, selection.owner.id);
    const found = selectionPlace(s, selection.owner, rows, selection);
    return found && [rows.find((r) => r.key === found.key)!.heading.text, found.where];
  };

  it('orders a layout’s slots as it shows them, whichever was filled first', () => {
    let { s, owner } = blank();
    const split = apply(s, { type: 'node.insert', owner, componentId: 'layout.split' });
    s = split.s;
    const parentId = split.result.nodeId;
    const [first, second] = Object.keys(s.components[(s.pages[owner.id].nodes[parentId] as InstanceNode).definitionId].slots!);
    const add = (slot: string, primitive: string, words: string) => {
      const r = apply(s, { type: 'node.insert', owner, parentId, slot, primitive, text: words });
      s = r.s;
      return r.result.nodeId;
    };
    add(second, 'heading', 'Beside');
    const above: ElementRef = { owner, instancePath: [], nodeId: parentId, slot: first };
    expect(find(s, above)).toBeNull();
    const note = add(first, 'paragraph', 'A note');
    expect(find(s, { owner, instancePath: [], nodeId: note })).toBeNull();
  });

  it('follows a part of a design: inside it, before it, and an item with no heading', () => {
    let { s, owner } = blank();
    const made = apply(s, {
      type: 'component.upsert',
      name: 'Steps',
      insertAs: 'section',
      properties: {
        items: {
          type: 'list',
          label: 'Steps',
          fields: { title: { type: 'string', label: 'Title' } },
          default: [
            { id: 'a', title: 'First step' },
            { id: 'b', title: 'Second step' },
            { id: 'c', title: '' }
          ]
        }
      },
      nodes: [
        box('root', ['overview', 'details', 'list', 'again']),
        // The same list shown a second time, below.
        { kind: 'repeat', id: 'again', list: 'items', children: ['echo'] },
        { ...text('echo', 'h4', ''), text: { $item: 'title' }, when: { $item: 'title' } },
        text('overview', 'h2', 'Overview'),
        box('details', ['more']),
        text('more', 'h3', 'Details'),
        { kind: 'repeat', id: 'list', list: 'items', children: ['step'] },
        box('step', ['title', 'body']),
        { ...text('title', 'h3', ''), text: { $item: 'title' }, when: { $item: 'title' } },
        text('body', 'p', 'Body')
      ]
    });
    const placed = apply(made.s, { type: 'node.insert', owner, definitionId: made.result.definitionId });
    s = placed.s;
    const inDesign = (nodeId: string, itemPath?: string[]): ElementRef => ({
      owner,
      instancePath: [placed.result.nodeId],
      nodeId,
      ...(itemPath ? { itemPath } : {})
    });
    // Placing it gives each item an ID of its own.
    const [, second, third] = (s.pages[owner.id].nodes[placed.result.nodeId] as InstanceNode).props.items as Array<{ id: string }>;
    expect(find(s, inDesign('details'))).toEqual(['Details', 'inside']);
    expect(find(s, inDesign('list'))).toEqual(['First step', 'inside']);
    expect(find(s, inDesign('body', [second.id]))).toEqual(['Second step', 'before']);
    expect(find(s, inDesign('body', [third.id]))).toEqual(['Second step', 'before']);
    // The first list's title, not the same item's below in the second showing of it.
    const { rows } = pageOutline(s, owner.id);
    const found = selectionPlace(s, owner, rows, inDesign('body', [second.id]))!;
    expect(rows.find((r) => r.key === found.key)!.heading.defNodeId).toBe('title');
  });

  it('orders a design’s slots by where it shows them, not how it declares them', () => {
    let { s, owner } = blank();
    const made = apply(s, {
      type: 'component.upsert',
      name: 'Turned',
      insertAs: 'element',
      properties: {},
      nodes: [box('root', ['lead', 'trail']), { kind: 'slot', id: 'lead', slot: 'lead' }, { kind: 'slot', id: 'trail', slot: 'trail' }],
      slots: { trail: { label: 'Trail' }, lead: { label: 'Lead' } }
    });
    const placed = apply(made.s, { type: 'node.insert', owner, definitionId: made.result.definitionId });
    s = placed.s;
    const add = (slot: string, primitive: string, words: string) => {
      const r = apply(s, { type: 'node.insert', owner, parentId: placed.result.nodeId, slot, primitive, text: words });
      s = r.s;
      return r.result.nodeId;
    };
    const note = add('lead', 'paragraph', 'A note');
    add('trail', 'heading', 'Below');
    expect(find(s, { owner, instancePath: [], nodeId: note })).toBeNull();
    expect(find(s, { owner, instancePath: [], nodeId: placed.result.nodeId, slot: 'trail' })).toEqual(['Below', 'inside']);
  });

  it('does not take a design’s heading below an empty slot as before it', () => {
    let { s, owner } = blank();
    const made = apply(s, {
      type: 'component.upsert',
      name: 'Capped',
      insertAs: 'element',
      properties: {},
      nodes: [box('root', ['lead', 'title']), { kind: 'slot', id: 'lead', slot: 'lead' }, text('title', 'h2', 'Under the slot')],
      slots: { lead: { label: 'Lead' } }
    });
    const placed = apply(made.s, { type: 'node.insert', owner, definitionId: made.result.definitionId });
    s = placed.s;
    expect(find(s, { owner, instancePath: [], nodeId: placed.result.nodeId, slot: 'lead' })).toBeNull();
  });

  it('takes a text block holding subheadings as holding them, not as one of them', () => {
    let { s, owner } = blank();
    const added = apply(s, { type: 'node.insert', owner, primitive: 'paragraph', text: 'x' });
    s = added.s;
    const nodeId = added.result.nodeId;
    s.pages[owner.id].nodes[nodeId] = {
      ...(s.pages[owner.id].nodes[nodeId] as TextNode),
      tag: 'div',
      rich: true,
      text: [{ type: 'h3', spans: [{ text: 'Inside the text' }] }]
    };
    const selection = { owner, instancePath: [], nodeId };
    const { rows } = pageOutline(s, owner.id);
    expect(rows.some((r) => isSelectedHeading(s, r.heading, selection))).toBe(false);
    expect(find(s, selection)).toEqual(['Inside the text', 'inside']);
  });
});
