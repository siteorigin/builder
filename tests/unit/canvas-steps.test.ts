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
    expect(top.length).toBeGreaterThan(roots.length);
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

  it('steps from the placement holding a selection no row stands for', () => {
    const section = at(owner, roots[0]);
    // A slot picked by its box: out is the placement, as Escape does.
    const slotPicked: ElementRef = { ...section, slot: 'content' };
    expect(step(slotPicked, 'out')).toEqual(section);
    expect(step(slotPicked, 'in')).toBeNull();
    expect(step(slotPicked, 'next')).toEqual(at(owner, roots[1]));
  });
});
