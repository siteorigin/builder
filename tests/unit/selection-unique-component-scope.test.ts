import { describe, expect, it } from 'vitest';
import { checkAuthority, type Authority } from '@agent/scope';
import { applyOperations } from '@pipeline/apply';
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
  const made = applyOperations(base, [
    { type: 'component.makeUnique', owner: home, nodeId: base.pages[homeId].rootIds[0], name: 'Shared hero' }
  ]);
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
  const { state: after, results } = applyOperations(state, [
    { type: 'component.makeUnique', owner: home, nodeId: selected, name: 'Beta hero' }
  ]);
  const id = (results[0] as { definitionId: string }).definitionId;
  const def = after.components[id];
  const root = def.tree!.rootIds[0];
  const ids = subtreeIds(def.tree!, root);
  const leaf = ids.find((n) => def.tree!.nodes[n].kind === 'text') ?? ids[ids.length - 1];
  return { after, root, leaf, owner: { kind: 'component', id } as OwnerRef };
}

describe('a selection editing the component made unique for it (#2833)', () => {
  it('lets a later batch edit the copy placed only at the selected node', () => {
    const { state, home, selected, authority } = sharedHero();
    const { after, leaf, root, owner } = uniqueCopy(state, home, selected);
    const allow = (op: unknown) => expect(checkAuthority(after, [op as EditOperation], authority)).toBeNull();
    allow({ type: 'node.setStyle', owner, nodeId: leaf, scope: 'base', property: 'paddingBlock', value: { token: 'space.lg' } });
    allow({ type: 'node.insert', owner, parentId: root, primitive: 'paragraph' });
    allow({ type: 'node.remove', owner, nodeId: leaf });
    // A bound field's default shows only in the one placement, inside the selection.
    allow({ type: 'node.setContent', owner, nodeId: leaf, field: 'text', value: 'Process frames' });
    // A copy of anything may land in the design.
    const elsewhere = Object.values(after.pages).find((p) => p.id !== home.id)!;
    allow({ type: 'node.copy', owner: { kind: 'page', id: elsewhere.id }, nodeId: elsewhere.rootIds[0], toOwner: owner, parentId: root });
    // The design's root stays first, as in a run on the component itself.
    expect(checkAuthority(after, [{ type: 'node.remove', owner, nodeId: root } as EditOperation], authority)).toMatch(/keep it first/);
    expect(checkAuthority(after, [{ type: 'node.removeKeepContent', owner, nodeId: root } as EditOperation], authority)).toMatch(
      /keep it first/
    );
    // Its contract is still more than the selection: the copy's ID is new, but a run limited to a selection never
    // changes a component's properties, and nothing outside its design is reached either.
    expect(
      checkAuthority(
        after,
        [
          {
            type: 'component.setPropSchema',
            definitionId: owner.id,
            prop: 'x',
            schema: { type: 'string', label: 'X', default: '' }
          } as EditOperation
        ],
        authority
      )
    ).toMatch(/changes more than/);
    expect(
      checkAuthority(
        after,
        [{ type: 'node.setStyle', owner, nodeId: 'n_nothere', scope: 'base', property: 'paddingBlock', value: null } as EditOperation],
        authority
      )
    ).toMatch(/outside/);
  });

  it('stops once the placement leaves the selection in the same batch', () => {
    const { state, home, selected, authority } = sharedHero();
    const { after, leaf, owner } = uniqueCopy(state, home, selected);
    // The selected placement removed, then the design edited: nothing shows it inside the selection any more.
    const batch = [
      { type: 'node.remove', owner: home, nodeId: selected },
      { type: 'node.setStyle', owner, nodeId: leaf, scope: 'base', property: 'paddingBlock', value: null }
    ] as EditOperation[];
    expect(checkAuthority(after, batch, authority)).not.toBeNull();
  });

  it('refuses a selected part, and a copy that code loading components by pattern may show elsewhere', () => {
    const { state, home, selected, authority } = sharedHero();
    const { after, leaf, owner } = uniqueCopy(state, home, selected);
    const op = { type: 'node.setStyle', owner, nodeId: leaf, scope: 'base', property: 'paddingBlock', value: null } as EditOperation;
    const part: Authority = { ...authority, part: { partId: 'heading' } } as Authority;
    expect(checkAuthority(after, [op], part)).not.toBeNull();
    // A code component placed on another page that imports components by pattern could render the copy there.
    const loaded = structuredClone(after);
    const otherId = Object.keys(loaded.pages).find((id) => id !== home.id)!;
    const loaderId = 'proj.loader';
    loaded.components[loaderId] = {
      ...structuredClone(loaded.components[owner.id]),
      id: loaderId,
      name: 'Loader',
      kind: 'code',
      tree: undefined,
      source: "const all = import.meta.glob('./*.svelte');"
    } as ProjectState['components'][string];
    const placed = applyOperations(loaded, [
      { type: 'node.insert', owner: { kind: 'page', id: otherId }, parentId: null, definitionId: loaderId }
    ]);
    expect(placed.results[0]).toBeTruthy();
    const reason = checkAuthority(placed.state, [op], authority);
    expect(reason).toMatch(/outside/);
    // The copy is placed nowhere else, so making it unique again would not help: the refusal does not say to.
    expect(reason).not.toMatch(/makeUnique/);
    // A loader by run-time import counts as one by pattern.
    placed.state.components[loaderId].source = "const view = await import('./' + name + '.svelte');";
    expect(checkAuthority(placed.state, [op], authority)).toMatch(/outside/);
  });

  it('says how to change the shared design here alone', () => {
    const { state, shared, authority } = sharedHero();
    const def = state.components[shared];
    const leaf = subtreeIds(def.tree!, def.tree!.rootIds[0]).at(-1)!;
    const reason = checkAuthority(
      state,
      [
        {
          type: 'node.setStyle',
          owner: { kind: 'component', id: shared },
          nodeId: leaf,
          scope: 'base',
          property: 'paddingBlock',
          value: null
        } as EditOperation
      ],
      authority
    );
    expect(reason).toMatch(
      /placed outside the hero too\. Give the selected placement a component of its own first \(component\.makeUnique\)/
    );
    // Selecting a section that holds no placement of it: nothing here to make unique.
    const page = state.pages[authority.kind === 'selection' ? authority.owner.id : ''];
    const unrelated = page.rootIds.find((id) => id !== (authority as { nodeId: string }).nodeId)!;
    const other = checkAuthority(
      state,
      [
        {
          type: 'node.setStyle',
          owner: { kind: 'component', id: shared },
          nodeId: leaf,
          scope: 'base',
          property: 'paddingBlock',
          value: null
        } as EditOperation
      ],
      { ...authority, nodeId: unrelated } as Authority
    );
    expect(other).toMatch(/outside/);
    expect(other).not.toMatch(/makeUnique/);
  });

  it('still refuses edits to a component placed outside the selection', () => {
    const { state, shared, authority } = sharedHero();
    const def = state.components[shared];
    const root = def.tree!.rootIds[0];
    const owner: OwnerRef = { kind: 'component', id: shared };
    const leaf = subtreeIds(def.tree!, root).at(-1)!;
    expect(
      checkAuthority(
        state,
        [
          {
            type: 'node.setStyle',
            owner,
            nodeId: leaf,
            scope: 'base',
            property: 'paddingBlock',
            value: { token: 'space.lg' }
          } as EditOperation
        ],
        authority
      )
    ).toMatch(/outside/);
    expect(
      checkAuthority(state, [{ type: 'node.insert', owner, parentId: root, primitive: 'paragraph' } as EditOperation], authority)
    ).toMatch(/outside/);
  });
});
