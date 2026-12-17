/** A real project-owned reference with the same name as the catalogue original. Keep the starter's
 * words intact. Matching it requires both the component's tree and the styles on its Home placement. */
import type { ProjectState } from '../../src/shared/types.ts';
import type { EditOperation } from '../../src/shared/ops.ts';

export type PrepareFixture = (read: () => Promise<ProjectState>, apply: (ops: EditOperation[]) => Promise<void>) => Promise<void>;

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

/** Two protected placements set by the author before chat opens. The other Home sections remain editable. */
export async function lockHomeSections(read: () => Promise<ProjectState>, apply: (ops: EditOperation[]) => Promise<void>) {
  const state = await read();
  const owner = { kind: 'page', id: state.site.homePageId } as const;
  const home = state.pages[owner.id];
  const ids = ['hero.split', 'features.grid'].map((component) => {
    const id = home.rootIds.find((key) => {
      const node = home.nodes[key];
      return node.kind === 'instance' && state.components[node.definitionId].componentId === component;
    });
    if (!id) throw new Error(`Missing ${component} on Home.`);
    return id;
  });
  await apply(ids.map((nodeId) => ({ type: 'node.setLocked', owner, nodeId, locked: true })));
  const after = (await read()).pages[owner.id];
  if (ids.some((id) => !after.nodes[id]?.locked)) throw new Error('Home sections were not locked.');
}

/** The top level is full, but each of its links has a real destination. Adding a page can
 * still succeed without a menu link. A submenu fits without sacrificing a previous link. */
export async function fillHeaderMenu(read: () => Promise<ProjectState>, apply: (ops: EditOperation[]) => Promise<void>) {
  const state = await read();
  const header = state.site.shell.header;
  const menu = header.nodes[header.rootIds[0]];
  if (menu?.kind !== 'instance' || !Array.isArray(menu.props.links) || menu.props.links.length !== 3)
    throw new Error('Expected the three Business menu links.');
  const home = state.pages[state.site.homePageId];
  const labels = ['Clients', 'Services', 'Process', 'Facts', 'Projects', 'Reviews', 'Enquire'];
  if (home.rootIds.length !== labels.length + 1) throw new Error('Unexpected Business sections on Home.');
  const operations: EditOperation[] = [];
  const items = labels.map((label, i) => {
    const anchor = label.toLowerCase();
    operations.push({
      type: 'node.setContent',
      owner: { kind: 'page', id: home.id },
      nodeId: home.rootIds[i + 1],
      field: 'anchor',
      value: anchor
    });
    return { id: 'menu-' + anchor, label, link: { type: 'page', target: home.id, anchor } };
  });
  operations.push({
    type: 'instance.setProp',
    owner: { kind: 'shell', id: 'header' },
    nodeId: menu.id,
    prop: 'links',
    value: [...menu.props.links, ...items]
  });
  await apply(operations);
  const after = (await read()).site.shell.header.nodes[menu.id];
  if (after?.kind !== 'instance' || !Array.isArray(after.props.links) || after.props.links.length !== 10)
    throw new Error('The header menu did not fill.');
}

/** Import can skip an unavailable bundled file. Stop before a paid request if the writer's
 * library did not load. Check the names available to the author. */
export function checkSamplePictures(state: ProjectState) {
  const expected = [
    'Hero interior',
    'Studio table',
    'Kitchen',
    'Bedroom',
    'Reading nook',
    'Dining room',
    'Portrait 1',
    'Portrait 2',
    'Portrait 3'
  ];
  const names = Object.values(state.assets.assets)
    .filter((asset) => asset.kind === 'image')
    .map((asset) => asset.name);
  if (names.length !== expected.length || expected.some((name) => !names.includes(name)))
    throw new Error('Missing or unexpected sample pictures in the Studio library.');
}
