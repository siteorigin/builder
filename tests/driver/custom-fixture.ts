/** A real project-owned reference with the same name as the catalogue original. Keep the starter's
 * words intact. Matching it requires both the component's tree and the styles on its Home placement. */
import type { ProjectState } from '../../src/shared/types.ts';
import type { EditOperation } from '../../src/shared/ops.ts';

export async function customizeServices(read: () => Promise<ProjectState>, apply: (ops: EditOperation[]) => Promise<void>) {
  const before = await read();
  const owner = { kind: 'page', id: before.site.homePageId } as const;
  const home = before.pages[owner.id];
  const at = home.rootIds.findIndex((id) => {
    const n = home.nodes[id];
    return n.kind === 'instance' && before.components[n.definitionId].componentId === 'features.grid';
  });
  const original = home.nodes[home.rootIds[at]];
  if (original?.kind !== 'instance') throw new Error('The business starter has no services grid on Home.');
  await apply([{ type: 'component.createFromNode', owner, nodeId: original.id, name: before.components[original.definitionId].name }]);
  const after = await read();
  const page = after.pages[owner.id];
  const placed = page.nodes[page.rootIds[at]];
  const def = placed.kind === 'instance' ? after.components[placed.definitionId] : null;
  if (def?.owner !== 'project' || !def.tree) throw new Error('The services grid did not become a project component.');
  const inner = { owner: { kind: 'component', id: def.id }, nodeId: def.tree.rootIds[0] } as const;
  await apply([
    { type: 'instance.setVariant', ...inner, axis: 'tone', variant: 'muted' },
    { type: 'node.setStyle', ...inner, partId: 'card', scope: 'base', property: 'radius', value: '27px' },
    { type: 'node.setStyle', owner, nodeId: placed.id, scope: 'base', property: 'paddingBlock', value: '3.25rem' }
  ]);
}
