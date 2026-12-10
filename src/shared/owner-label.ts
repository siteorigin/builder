/**
 * The name of a tree's owner, as the editor heads it: a page's title, Header or Footer, "Posts layout", "Posts index
 * layout", or a component's name. Kept apart from model.ts, which reaches the generator, so the engine can name owners
 * in its messages (see tests/unit/engine-layering.test.ts).
 */
import type { OwnerRef, ProjectState } from './types';

export function ownerLabel(state: ProjectState, owner: OwnerRef): string {
  if (owner.kind === 'page') return state.pages[owner.id]?.title ?? 'Page';
  if (owner.kind === 'shell') return owner.id === 'header' ? 'Header' : 'Footer';
  if (owner.kind === 'template') return `${state.collections[owner.id]?.settings.name ?? 'Collection'} layout`;
  if (owner.kind === 'archive') return `${state.collections[owner.id]?.settings.name ?? 'Collection'} index layout`;
  return state.components[owner.id]?.name ?? 'Component';
}
