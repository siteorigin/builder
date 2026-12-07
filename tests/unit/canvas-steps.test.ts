/**
 * Moving the selection from the canvas with the keyboard (#4151): ↑ and ↓ step among siblings in Layers' order (the
 * shared header, the page and the shared footer at the top level), → steps into a layer (a placed component's parts
 * first) and ← out to what holds it, never past an end.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ElementRef, OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { canvasStep } from '../../src/renderer/src/lib/canvas-steps';
import { layerLists } from '../../src/renderer/src/lib/layer-rows';
import { repeatedPartList } from '@shared/item-styles';

/** A page of `sections` stacks, each holding a stack of two paragraphs: Stack > Stack > Text, Text. */
function stacks(sections: number) {
  let s: ProjectState = createStarterState('business', 'Test Studio', false);
  const pageId = 'pg_steps';
  const owner: OwnerRef = { kind: 'page', id: pageId };
  const run = (ops: EditOperation[]) => (s = applyOperations(s, ops).state);
  run([{ type: 'page.create', pageId, title: 'Steps', route: '/steps/' } as EditOperation]);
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
  return { s, owner, pageId };
}

const at = (owner: OwnerRef, nodeId: string): ElementRef => ({ owner, instancePath: [], nodeId });
const children = (s: ProjectState, pageId: string, id: string) => (s.pages[pageId].nodes[id] as { children: string[] }).children;

describe('moving the selection from the canvas', () => {
  const { s, owner, pageId } = stacks(3);
  const lists = layerLists(s, pageId, owner, null, null, null);
  const step = (sel: ElementRef | null, how: Parameters<typeof canvasStep>[3]) => canvasStep(s, lists, sel, how);
  const roots = s.pages[pageId].rootIds;
  // The top level as Layers lists it: the shared header's, the page's, then the shared footer's.
  const top = lists.flatMap((l) => l.ids.map((id) => at(l.owner, id)));

  it('steps through the top level across the shared header, the page and the shared footer', () => {
    expect(lists.map((l) => l.key)).toEqual(['header', 'page', 'footer']);
    // The shared header's layers, then the page's, then the shared footer's, each in its own order.
    const shell = (part: 'header' | 'footer') => s.site.shell[part].rootIds.map((id) => at({ kind: 'shell', id: part }, id));
    expect(shell('header').length).toBeGreaterThan(0);
    expect(shell('footer').length).toBeGreaterThan(0);
    expect(top).toEqual([...shell('header'), ...roots.map((id) => at(owner, id)), ...shell('footer')]);
    for (let i = 0; i < top.length - 1; i++) {
      expect(step(top[i], 'next')).toEqual(top[i + 1]);
      expect(step(top[i + 1], 'previous')).toEqual(top[i]);
    }
    // Never past either end.
    expect(step(top[0], 'previous')).toBeNull();
    expect(step(top[top.length - 1], 'next')).toBeNull();
  });

  it('starts at the first or last layer with nothing selected, and goes nowhere in or out', () => {
    expect(step(null, 'next')).toEqual(top[0]);
    expect(step(null, 'previous')).toEqual(top[top.length - 1]);
    expect(step(null, 'in')).toBeNull();
    expect(step(null, 'out')).toBeNull();
  });

  it('steps into a layer and out again, and among siblings inside it', () => {
    const section = at(owner, roots[1]);
    const inner = at(owner, children(s, pageId, roots[1])[0]);
    const [first, second] = children(s, pageId, inner.nodeId).map((id) => at(owner, id));
    expect(step(section, 'in')).toEqual(inner);
    expect(step(inner, 'in')).toEqual(first);
    expect(step(first, 'next')).toEqual(second);
    expect(step(second, 'previous')).toEqual(first);
    // Siblings only: never on into the next section's layers.
    expect(step(second, 'next')).toBeNull();
    expect(step(first, 'previous')).toBeNull();
    // A leaf has nothing inside.
    expect(step(first, 'in')).toBeNull();
    expect(step(second, 'out')).toEqual(inner);
    expect(step(inner, 'out')).toEqual(section);
    // Out of the top level is Escape's to do (it lets the selection go).
    expect(step(section, 'out')).toBeNull();
  });

  it('steps into a placed component through its parts first, and out of a part to its placement', () => {
    const home = createStarterState('business', 'Test Studio', false);
    const homeId = home.site.homePageId;
    const homeOwner: OwnerRef = { kind: 'page', id: homeId };
    const homeLists = layerLists(home, homeId, homeOwner, null, null, null);
    const page = home.pages[homeId];
    const placed = page.rootIds.find((id) => {
      const n = page.nodes[id];
      return n.kind === 'instance' && Object.keys(home.components[n.definitionId]?.parts ?? {}).some((pid) => pid !== 'root');
    });
    expect(placed).toBeDefined();
    const n = page.nodes[placed!];
    if (n.kind !== 'instance') throw new Error('not a placement');
    const parts = Object.entries(home.components[n.definitionId].parts).filter(([pid, p]) => pid !== 'root' && !!p);
    const part = (i: number): ElementRef => ({
      owner: homeOwner,
      instancePath: [placed!],
      nodeId: parts[i][1].nodeId,
      partId: parts[i][0]
    });
    const go = (sel: ElementRef | null, how: Parameters<typeof canvasStep>[3]) => canvasStep(home, homeLists, sel, how);
    expect(go(at(homeOwner, placed!), 'in')).toEqual(part(0));
    if (parts.length > 1) expect(go(part(0), 'next')).toEqual(part(1));
    expect(go(part(0), 'previous')).toBeNull();
    expect(go(part(0), 'out')).toEqual(at(homeOwner, placed!));
    // A part is a leaf here: its own layers are the component's.
    expect(go(part(0), 'in')).toBeNull();
    // The same part picked in one repeated item is still that part's row.
    expect(go({ ...part(0), itemPath: ['item-2'] }, 'out')).toEqual(at(homeOwner, placed!));
  });

  it('keeps the repeated item a layer was picked in while it steps inside that item', () => {
    let r = createStarterState('business', 'Test Studio', false);
    const pageId = 'pg_items';
    const items: OwnerRef = { kind: 'page', id: pageId };
    const run = (ops: EditOperation[]) => (r = applyOperations(r, ops).state);
    run([
      { type: 'collection.create', collectionId: 'team' } as EditOperation,
      { type: 'page.create', pageId, title: 'Items', route: '/items/' } as EditOperation
    ]);
    run([{ type: 'node.insert', owner: items, parentId: null, index: 0, primitive: 'stack', newNodeId: 'n_list' }]);
    run([
      { type: 'node.insert', owner: items, parentId: 'n_list', primitive: 'repeat', newNodeId: 'n_loop', query: { collectionId: 'team' } }
    ]);
    run([
      { type: 'node.insert', owner: items, parentId: 'n_loop', index: 0, primitive: 'heading', newNodeId: 'n_name', text: 'Name' },
      { type: 'node.insert', owner: items, parentId: 'n_loop', index: 1, primitive: 'paragraph', newNodeId: 'n_role', text: 'Role' }
    ]);
    const go = (sel: ElementRef, how: Parameters<typeof canvasStep>[3]) =>
      canvasStep(r, layerLists(r, pageId, items, null, null, null), sel, how);
    const inItem = (nodeId: string): ElementRef => ({ ...at(items, nodeId), itemPath: ['e2'] });
    // Picked in the second item: its siblings there, in that item too.
    expect(go(inItem('n_name'), 'next')).toEqual(inItem('n_role'));
    expect(go(inItem('n_role'), 'previous')).toEqual(inItem('n_name'));
    // Out to the list that repeats them, which is every item's.
    expect(go(inItem('n_name'), 'out')).toEqual(at(items, 'n_loop'));
    // Picked in no one item (from Layers), it stays every item's.
    expect(go(at(items, 'n_name'), 'next')).toEqual(at(items, 'n_role'));
  });

  it('keeps the repeated item a part was picked in, stepping to a part repeated over the same list', () => {
    const home = createStarterState('business', 'Test Studio', false);
    const homeId = home.site.homePageId;
    const homeOwner: OwnerRef = { kind: 'page', id: homeId };
    const homeLists = layerLists(home, homeId, homeOwner, null, null, null);
    const go = (sel: ElementRef, how: Parameters<typeof canvasStep>[3]) => canvasStep(home, homeLists, sel, how);
    // A placement whose parts, in Layers' order, have two in a row repeated over one list (a grid's cards).
    const found = home.pages[homeId].rootIds.flatMap((id) => {
      const n = home.pages[homeId].nodes[id];
      if (n?.kind !== 'instance') return [];
      const def = home.components[n.definitionId];
      const parts: ElementRef[] = [];
      for (let p = go(at(homeOwner, id), 'in'); p && p.instancePath[0] === id; p = go(p, 'next')) parts.push(p);
      const list = (r: ElementRef) => (r.partId ? repeatedPartList(def, r.partId) : undefined);
      const i = parts.findIndex((r, k) => !!list(r) && list(r) === list(parts[k + 1] ?? r) && k + 1 < parts.length);
      return i >= 0 ? [{ id, parts, i, list }] : [];
    });
    expect(found.length).toBeGreaterThan(0);
    const { id, parts, i, list } = found[0];
    const inCard = (r: ElementRef): ElementRef => ({ ...r, itemPath: ['item-2'] });
    // One card's part to the next, in the same card, both ways.
    expect(go(inCard(parts[i]), 'next')).toEqual(inCard(parts[i + 1]));
    expect(go(inCard(parts[i + 1]), 'previous')).toEqual(inCard(parts[i]));
    // Across the edge of that list, to a part not repeated over it: every item's.
    const L = list(parts[i]);
    const before = parts.findIndex((r, k) => list(r) === L && k > 0 && list(parts[k - 1]) !== L);
    const after = parts.findIndex((r, k) => list(r) === L && k + 1 < parts.length && list(parts[k + 1]) !== L);
    expect(before >= 0 || after >= 0).toBe(true);
    if (before >= 0) expect(go(inCard(parts[before]), 'previous')).toEqual(parts[before - 1]);
    if (after >= 0) expect(go(inCard(parts[after]), 'next')).toEqual(parts[after + 1]);
    // Out to the placement, which is the whole grid.
    expect(go(inCard(parts[i]), 'out')).toEqual(at(homeOwner, id));
  });

  it('steps from the placement holding a selection no row stands for', () => {
    const section = at(owner, roots[0]);
    // A slot picked by its box: out is the placement, as Escape does.
    const slotPicked: ElementRef = { ...section, slot: 'content' };
    expect(step(slotPicked, 'out')).toEqual(section);
    expect(step(slotPicked, 'in')).toBeNull();
    expect(step(slotPicked, 'next')).toEqual(at(owner, roots[1]));
  });
});
