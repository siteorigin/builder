import { describe, expect, it } from 'vitest';
import { checkAuthority, type Authority } from '@agent/scope';
import { applyOperations } from '@engine/apply';
import { subtreeIds } from '@engine/tree';
import type { EditOperation } from '@shared/ops';
import type { InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import { managedStarter } from './fixtures/agent-designs';

/**
 * #2833: a placement of a shared managed component, selected on one page, made unique and then edited inside its new
 * design in the same request. The copy is placed only at the selected node, so editing it stays within the selection.
 */
function sharedHero() {
  const base = managedStarter();
  const homeId = base.site.homePageId;
  const home: OwnerRef = { kind: 'page', id: homeId };
  // A project component placed on the home page and on a second page.
  const made = applyOperations(base, [{ type: 'component.makeUnique', owner: home, nodeId: base.pages[homeId].rootIds[0], name: 'Shared hero' }]);
  const shared = (made.results[0] as { definitionId: string }).definitionId;
  const otherId = Object.keys(made.state.pages).find((id) => id !== homeId)!;
  const other: OwnerRef = { kind: 'page', id: otherId };
  const placedElsewhere = applyOperations(made.state, [{ type: 'node.insert', owner: other, parentId: null, definitionId: shared }]);
  const state = placedElsewhere.state;
  const selected = state.pages[homeId].rootIds[0];
  expect((state.pages[homeId].nodes[selected] as InstanceNode).definitionId).toBe(shared);
  const authority: Authority = { kind: 'selection', owner: home, nodeId: selected, label: 'the hero' };
  return { state, home, other, shared, selected, authority };
}

/** The definition component.makeUnique makes for the selected placement, and a leaf and container inside its design. */
function uniqueCopy(state: ProjectState, home: OwnerRef, selected: string) {
  const { state: after, results } = applyOperations(state, [{ type: 'component.makeUnique', owner: home, nodeId: selected, name: 'Beta hero' }]);
  const id = (results[0] as { definitionId: string }).definitionId;
  const def = after.components[id];
  const root = def.tree!.rootIds[0];
  const ids = subtreeIds(def.tree!, root);
  const leaf = ids.find((n) => def.tree!.nodes[n].kind === 'text' || def.tree!.nodes[n].kind === 'heading') ?? ids[ids.length - 1];
  return { after, root, leaf, owner: { kind: 'component', id } as OwnerRef };
}

describe('a selection editing the component made unique for it (#2833)', () => {
  it('lets a later batch edit the copy placed only at the selected node', () => {
    const { state, home, selected, authority } = sharedHero();
    const { after, leaf, root, owner } = uniqueCopy(state, home, selected);
    const allow = (op: unknown) => expect(checkAuthority(after, [op as EditOperation], authority)).toBeNull();
    allow({ type: 'node.setStyle', owner, nodeId: leaf, scope: 'base', style: 'color', value: '#123456' });
    allow({ type: 'node.insert', owner, parentId: root, primitive: 'paragraph' });
    allow({ type: 'node.remove', owner, nodeId: leaf });
  });

  it('still refuses edits to a component placed outside the selection', () => {
    const { state, shared, authority } = sharedHero();
    const def = state.components[shared];
    const root = def.tree!.rootIds[0];
    const owner: OwnerRef = { kind: 'component', id: shared };
    const leaf = subtreeIds(def.tree!, root).at(-1)!;
    expect(checkAuthority(state, [{ type: 'node.setStyle', owner, nodeId: leaf, scope: 'base', style: 'color', value: '#123456' } as EditOperation], authority)).toMatch(/outside/);
    expect(checkAuthority(state, [{ type: 'node.insert', owner, parentId: root, primitive: 'paragraph' } as EditOperation], authority)).toMatch(/outside/);
  });
});
