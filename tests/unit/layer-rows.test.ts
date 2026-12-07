/**
 * Layers' tree as flat rows (#3889): every open branch's parts, slots, labels and children follow its row, each with its
 * depth, its place among its siblings and where its guides end, so the panel can draw only the rows near its view.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ElementRef, InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import {
  countLayers,
  expandableKeys,
  findLayers,
  flattenLayers,
  holdingKeys,
  insideKeys,
  isItem,
  layerKey,
  parentKeyOf,
  partKey,
  slotKey,
  type LayerRowItem
} from '../../src/renderer/src/lib/layer-rows';
import { contentSection, installThemeDesigns } from './fixtures/inspector-workflows-designs';
import type { DesignSpec } from './fixtures/packs';

/** A section whose Container part holds two slots, Left and Right, and is hidden at every size. */
const twoSlots = (): DesignSpec => ({
  componentId: 'test.two',
  name: 'Two',
  category: 'layout',
  properties: {},
  slots: { left: { label: 'Left', description: 'Left.' }, right: { label: 'Right', description: 'Right.' } },
  parts: {
    root: { nodeId: 'root', label: 'Two', styleControls: [] },
    container: { nodeId: 'inner', label: 'Container', styleControls: [] }
  },
  build: (b) =>
    b.el('root', 'section', { name: 'Two' }, [
      b.el('inner', 'div', { name: 'Container', styles: { base: { hidden: true } } }, [
        b.slot('left-slot', 'left', { name: 'Left' }),
        b.slot('right-slot', 'right', { name: 'Right' })
      ])
    ])
});
/** A section that is its slot alone: no parts. */
const bare = (): DesignSpec => ({
  componentId: 'test.bare',
  name: 'Bare',
  category: 'layout',
  properties: {},
  slots: { content: { label: 'Content', description: 'Content.' } },
  parts: { root: { nodeId: 'root', label: 'Bare', styleControls: [] } },
  build: (b) => b.el('root', 'section', { name: 'Bare' }, [b.slot('content-slot', 'content', { name: 'Content' })])
});

/** A page of `sections` stacks, each holding a stack of two paragraphs: Stack > Stack > Text, Text. */
function stacks(sections: number) {
  let s: ProjectState = createStarterState('business', 'Test Studio', false);
  const pageId = 'pg_rows';
  const owner = { kind: 'page' as const, id: pageId };
  const run = (ops: EditOperation[]) => (s = applyOperations(s, ops).state);
  run([{ type: 'page.create', pageId, title: 'Rows', route: '/rows/' } as EditOperation]);
  for (let i = 0; i < sections; i++) {
    run([{ type: 'node.insert', owner, parentId: null, index: i, primitive: 'stack' }]);
    const outer = s.pages[pageId].rootIds[i];
    run([{ type: 'node.insert', owner, parentId: outer, index: 0, primitive: 'stack' }]);
    const inner = (s.pages[pageId].nodes[outer] as { children: string[] }).children[0];
    run([
      { type: 'node.insert', owner, parentId: inner, index: 0, primitive: 'paragraph', text: `First ${i}` },
      { type: 'node.insert', owner, parentId: inner, index: 1, primitive: 'paragraph', text: `Second ${i}` }
    ]);
  }
  return {
    get s() {
      return s;
    },
    owner,
    pageId,
    run
  };
}

const flat = (s: ProjectState, pageId: string, open: (key: string) => boolean) =>
  flattenLayers({
    state: s,
    owner: { kind: 'page', id: pageId },
    tree: s.pages[pageId],
    ids: s.pages[pageId].rootIds,
    path: [],
    isOpen: open,
    size: 'desktop'
  });
const shape = (rows: LayerRowItem[]) => rows.map((r) => [r.kind, r.depth, isItem(r) ? `${r.posinset}/${r.setsize}` : '-', r.ends]);

describe('Layers rows (#3889)', () => {
  it('lists only the top level while every branch is closed', () => {
    const t = stacks(3);
    const rows = flat(t.s, t.pageId, () => false);
    expect(rows.map((r) => r.kind === 'layer' && r.id)).toEqual(t.s.pages[t.pageId].rootIds);
    expect(shape(rows)).toEqual([
      ['layer', 0, '1/3', 0],
      ['layer', 0, '2/3', 0],
      ['layer', 0, '3/3', 0]
    ]);
    expect(rows.every((r) => r.kind === 'layer' && r.expandable && !r.open)).toBe(true);
  });

  it('follows each open row with what it holds, numbered among its siblings, its guides ending at the branch’s last row', () => {
    const t = stacks(2);
    const rows = flat(t.s, t.pageId, () => true);
    expect(shape(rows)).toEqual([
      ['layer', 0, '1/2', 0],
      ['layer', 1, '1/1', 1],
      ['layer', 2, '1/2', 2],
      // The last row of both branches: the inner stack's guide and the outer one's end here.
      ['layer', 2, '2/2', 0],
      ['layer', 0, '2/2', 0],
      ['layer', 1, '1/1', 1],
      ['layer', 2, '1/2', 2],
      ['layer', 2, '2/2', 0]
    ]);
    // In the page's order: each section, its stack, then the stack's two paragraphs.
    const nodes = t.s.pages[t.pageId].nodes as Record<string, { children?: string[] }>;
    const preorder = (id: string): string[] => [id, ...(nodes[id].children ?? []).flatMap(preorder)];
    expect(rows.map((r) => r.kind === 'layer' && r.id)).toEqual(t.s.pages[t.pageId].rootIds.flatMap(preorder));
    const [outer, inner, first] = rows as Array<Extract<LayerRowItem, { kind: 'layer' }>>;
    expect(first.anc).toEqual([outer.key, inner.key]);
    expect(first.parentId).toBe(inner.id);
    expect(parentKeyOf(first)).toBe(inner.key);
    expect(parentKeyOf(outer)).toBeNull();
    // Every row of one branch shares its list of the rows above it.
    expect(rows[3].anc).toBe(first.anc);
    expect(first.path).toEqual(['Stack', 'Stack']);
  });

  it('keeps a closed branch’s rows out, and names the rows a closing branch hides', () => {
    const t = stacks(2);
    const top = t.s.pages[t.pageId].rootIds;
    const rows = flat(t.s, t.pageId, (k) => k !== layerKey(t.owner, top[1]));
    expect(rows.map((r) => r.depth)).toEqual([0, 1, 2, 2, 0]);
    expect(insideKeys(rows, layerKey(t.owner, top[0]))).toEqual(rows.slice(1, 4).map((r) => r.key));
    expect(insideKeys(rows, layerKey(t.owner, top[1]))).toEqual([]);
    expect(insideKeys(rows, 'page:nowhere:n_none')).toEqual([]);
  });

  it('opens every row holding the selection, and the placement whose part is selected', () => {
    const t = stacks(2);
    const top = t.s.pages[t.pageId].rootIds;
    const outer = top[1];
    const inner = (t.s.pages[t.pageId].nodes[outer] as { children: string[] }).children[0];
    const para = (t.s.pages[t.pageId].nodes[inner] as { children: string[] }).children[1];
    const lists = [{ owner: t.owner, tree: t.s.pages[t.pageId] }];
    const at = (nodeId: string): ElementRef => ({ owner: t.owner, instancePath: [], nodeId });
    expect(holdingKeys(t.s, lists, at(para), null)).toEqual([layerKey(t.owner, outer), layerKey(t.owner, inner)].sort());
    // The section itself selected holds nothing open; a slot picked for Insert opens its holder and the rows around it.
    expect(holdingKeys(t.s, lists, at(outer), null)).toEqual([]);
    expect(holdingKeys(t.s, lists, null, { owner: t.owner, parentId: inner })).toEqual(
      [layerKey(t.owner, outer), layerKey(t.owner, inner)].sort()
    );
    // Another owner's selection opens nothing here.
    expect(holdingKeys(t.s, lists, { owner: { kind: 'shell', id: 'header' }, instancePath: [], nodeId: para }, null)).toEqual([]);
    const holding = new Set(holdingKeys(t.s, lists, at(para), null));
    const rows = flat(t.s, t.pageId, (k) => holding.has(k));
    expect(rows.some((r) => r.kind === 'layer' && r.id === para)).toBe(true);
  });

  it('lists a placed section’s parts under their label, then its slot as a row heading what it holds', () => {
    let s: ProjectState = createStarterState('business', 'Test Studio', false);
    const [section] = installThemeDesigns(s, contentSection());
    const pageId = s.site.homePageId;
    const owner = { kind: 'page' as const, id: pageId };
    s = applyOperations(s, [{ type: 'node.insert', owner, parentId: null, index: 0, definitionId: section.id }]).state;
    const placed = s.pages[pageId].rootIds[0];
    s = applyOperations(s, [
      { type: 'node.insert', owner, parentId: placed, slot: 'content', primitive: 'paragraph', text: 'Hello' }
    ]).state;
    const para = (s.pages[pageId].nodes[placed] as InstanceNode).slots!.content[0];
    const rows = flat(s, pageId, (k) => k === layerKey(owner, placed));
    const branch = rows.slice(
      1,
      rows.findIndex((r, i) => i > 0 && r.depth === 0)
    );
    expect(branch.map((r) => [r.kind, r.key, r.depth, isItem(r) ? `${r.posinset}/${r.setsize}` : '-'])).toEqual([
      ['label', `${layerKey(owner, placed)}:label:parts`, 1, '-'],
      ['part', partKey(owner, placed, 'container'), 1, '1/3'],
      ['slot', slotKey(owner, placed, 'content'), 1, '2/3'],
      ['layer', layerKey(owner, para), 1, '3/3']
    ]);
    const slot = branch[2] as Extract<LayerRowItem, { kind: 'slot' }>;
    // A part row comes before it: the slot row keeps its space above.
    expect(slot).toMatchObject({ label: 'Content', ids: [para], spaced: true, dimmed: false });
    expect((branch[3] as Extract<LayerRowItem, { kind: 'layer' }>).path).toEqual(['Section', 'Content']);
    expect((branch[1] as Extract<LayerRowItem, { kind: 'part' }>).path).toEqual(['Section']);
  });

  it('keys each slot’s rows apart, though two slots say the same, and sizes a slot by the space above it', () => {
    let s: ProjectState = createStarterState('business', 'Test Studio', false);
    const [two, plain] = installThemeDesigns(s, twoSlots(), bare());
    const pageId = s.site.homePageId;
    const owner = { kind: 'page' as const, id: pageId };
    s = applyOperations(s, [
      { type: 'node.insert', owner, parentId: null, index: 0, definitionId: two.id },
      { type: 'node.insert', owner, parentId: null, index: 1, definitionId: plain.id }
    ]).state;
    const [placed, alone] = s.pages[pageId].rootIds;
    s = applyOperations(s, [
      { type: 'node.insert', owner, parentId: placed, slot: 'left', primitive: 'paragraph', text: 'L' },
      { type: 'node.insert', owner, parentId: placed, slot: 'right', primitive: 'paragraph', text: 'R' },
      { type: 'node.insert', owner, parentId: alone, slot: 'content', primitive: 'paragraph', text: 'C' }
    ]).state;
    const slots = (s.pages[pageId].nodes[placed] as InstanceNode).slots!;
    const [l, r] = [slots.left[0], slots.right[0]];
    const rows = flat(s, pageId, (k) => k === layerKey(owner, placed) || k === layerKey(owner, alone));
    const branch = rows.slice(
      1,
      rows.findIndex((x, i) => i > 0 && x.depth === 0)
    );
    expect(branch.map((x) => [x.kind, x.key])).toEqual([
      ['label', `${layerKey(owner, placed)}:label:parts`],
      ['part', partKey(owner, placed, 'container')],
      ['slot', slotKey(owner, placed, 'left')],
      ['label', `${layerKey(owner, placed)}:label:hidden:left`],
      ['layer', layerKey(owner, l)],
      ['slot', slotKey(owner, placed, 'right')],
      ['label', `${layerKey(owner, placed)}:label:hidden:right`],
      ['layer', layerKey(owner, r)]
    ]);
    // Both slots are hidden by the same part, and say so alike.
    const [hl, hr] = [branch[3], branch[6]] as Array<Extract<LayerRowItem, { kind: 'label' }>>;
    expect(hl.label).toMatch(/^Hidden by .*Container$/);
    expect(hr.label).toBe(hl.label);
    expect(new Set(rows.map((x) => x.key)).size).toBe(rows.length);
    // Each child says which slot holds it, and its path runs through it.
    const [cl, cr] = [branch[4], branch[7]] as Array<Extract<LayerRowItem, { kind: 'layer' }>>;
    expect([cl.inSlot, cr.inSlot]).toEqual(['Left', 'Right']);
    expect([cl.path, cr.path]).toEqual([
      ['Two', 'Left'],
      ['Two', 'Right']
    ]);
    // Slots after a row keep a space above; a slot first in its branch does not, and is sized apart.
    const slotRows = rows.filter((x): x is Extract<LayerRowItem, { kind: 'slot' }> => x.kind === 'slot');
    expect(slotRows.map((x) => [x.slot, x.spaced, x.size])).toEqual([
      ['left', true, 'slot-spaced'],
      ['right', true, 'slot-spaced'],
      ['content', false, 'slot']
    ]);
    // A part selected opens its placement.
    const lists = [{ owner, tree: s.pages[pageId] }];
    expect(holdingKeys(s, lists, { owner, instancePath: [placed], nodeId: 'inner', partId: 'container' } as ElementRef, null)).toEqual([
      layerKey(owner, placed)
    ]);
    // A selection under another owner of the same id opens nothing here.
    expect(holdingKeys(s, lists, { owner: { kind: 'component', id: pageId }, instancePath: [], nodeId: l }, null)).toEqual([]);
  });

  it('keeps the same path arrays from one flattening to the next while they say the same', () => {
    const t = stacks(1);
    const last = new Map<string, string[]>();
    const run = () => {
      const next = new Map<string, string[]>();
      const rows = flattenLayers({
        state: t.s,
        owner: t.owner,
        tree: t.s.pages[t.pageId],
        ids: t.s.pages[t.pageId].rootIds,
        path: [],
        isOpen: () => true,
        size: 'desktop',
        paths: { last, next }
      });
      for (const [k, v] of next) last.set(k, v);
      return rows;
    };
    const a = run() as Array<Extract<LayerRowItem, { kind: 'layer' }>>;
    const b = run() as Array<Extract<LayerRowItem, { kind: 'layer' }>>;
    expect(b[2].path).toBe(a[2].path);
  });
});

describe('Finding in Layers (#4168)', () => {
  const listOf = (s: ProjectState, pageId: string) => [
    { owner: { kind: 'page' as const, id: pageId }, tree: s.pages[pageId], ids: s.pages[pageId].rootIds, path: [] }
  ];
  const findIn = (s: ProjectState, pageId: string, query: string) => findLayers(s, listOf(s, pageId), query, 'desktop');
  const flatFound = (s: ProjectState, pageId: string, query: string, open = (_k: string) => true) => {
    const find = findIn(s, pageId, query)!;
    return {
      find,
      rows: flattenLayers({
        state: s,
        owner: { kind: 'page', id: pageId },
        tree: s.pages[pageId],
        ids: s.pages[pageId].rootIds,
        path: [],
        isOpen: (k) => find.holders.has(k) && open(k),
        size: 'desktop',
        find
      })
    };
  };

  it('finds a layer deep inside a closed section by every word, with the layers holding it', () => {
    const t = stacks(3);
    // Closed branches are searched too: the find walks the whole tree, whatever is open.
    const { find, rows } = flatFound(t.s, t.pageId, 'second 1');
    expect(find.matches.size).toBe(1);
    // The section and its stack, opened for the match; the other sections and the other paragraph are left out.
    expect(shape(rows)).toEqual([
      ['layer', 0, '1/1', 0],
      ['layer', 1, '1/1', 1],
      ['layer', 2, '1/1', 0]
    ]);
    const [section, stack, text] = rows as Array<Extract<LayerRowItem, { kind: 'layer' }>>;
    expect(section.id).toBe(t.s.pages[t.pageId].rootIds[1]);
    expect([section.open, stack.open, text.expandable]).toEqual([true, true, false]);
    expect(find.first).toBe(text.key);
  });

  it('matches folded words in any order, in a name, a type or the words a layer shows', () => {
    const t = stacks(2);
    const outer = t.s.pages[t.pageId].rootIds[0];
    t.run([{ type: 'node.rename', owner: t.owner, nodeId: outer, name: 'Split hëro' } as EditOperation]);
    expect(findIn(t.s, t.pageId, 'HERO split')!.matches).toEqual(new Set([layerKey(t.owner, outer)]));
    // A named layer is still found by its type.
    expect(findIn(t.s, t.pageId, 'stack')!.matches.has(layerKey(t.owner, outer))).toBe(true);
    // Every word must be there.
    expect(findIn(t.s, t.pageId, 'split second')!.matches.size).toBe(0);
    // Text is found by its words, and by its type.
    expect(findIn(t.s, t.pageId, 'first')!.matches.size).toBe(2);
    expect(findIn(t.s, t.pageId, 'text first 1')!.matches.size).toBe(1);
    expect(findIn(t.s, t.pageId, '   ')).toBeNull();
    // A named text is still found by its words, as it would show them unnamed.
    const para = (
      t.s.pages[t.pageId].nodes[(t.s.pages[t.pageId].nodes[outer] as { children: string[] }).children[0]] as {
        children: string[];
      }
    ).children[1];
    t.run([{ type: 'node.rename', owner: t.owner, nodeId: para, name: 'Closing line' } as EditOperation]);
    expect(findIn(t.s, t.pageId, 'closing second 0')!.matches).toEqual(new Set([layerKey(t.owner, para)]));
  });

  it('lists a branch closed while finding as closed, its matches out of the rows', () => {
    const t = stacks(2);
    const top = t.s.pages[t.pageId].rootIds;
    const { rows } = flatFound(t.s, t.pageId, 'first', (k) => k !== layerKey(t.owner, top[0]));
    expect(rows.map((r) => r.depth)).toEqual([0, 0, 1, 2]);
    expect((rows[0] as Extract<LayerRowItem, { kind: 'layer' }>).open).toBe(false);
    expect((rows[0] as Extract<LayerRowItem, { kind: 'layer' }>).expandable).toBe(true);
  });

  it('names every layer Expand all opens, and counts every layer, closed or not', () => {
    const t = stacks(2);
    expect(expandableKeys(t.s, listOf(t.s, t.pageId), 'desktop')).toHaveLength(4);
    expect(countLayers(listOf(t.s, t.pageId))).toBe(8);
  });
});
