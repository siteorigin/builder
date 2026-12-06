import type { EditorOpening } from './api';
import type { ProjectState } from './types';
import { pageShowing } from './page-shell';
import { hasArchivePages, hasDetailPages } from './collections';

/**
 * Whether what the assistant opens in the editor (#1406, #1937) is still in the site `state` holds: an entry, a
 * section's page and node, a page, or a component of the project's own deleted since it was found is never opened, nor
 * a collection's layout it no longer shows (its entries' pages, or its own index layout, turned off since). Find and
 * replace and an editor view always are.
 */
export function openingInSite(state: ProjectState, opening: EditorOpening): boolean {
  if (opening.kind === 'outline') return opening.pageId === undefined || Object.hasOwn(state.pages, opening.pageId);
  if (opening.kind === 'pageSettings') return Object.hasOwn(state.pages, opening.pageId);
  if (opening.kind === 'component')
    return Object.hasOwn(state.components, opening.definitionId) && state.components[opening.definitionId].owner === 'project';
  if (opening.kind === 'layout') {
    const settings = Object.hasOwn(state.collections ?? {}, opening.collectionId)
      ? state.collections[opening.collectionId].settings
      : undefined;
    return !!settings && (opening.archive ? !!settings.archiveTemplate && hasArchivePages(settings) : hasDetailPages(settings));
  }
  if (opening.kind === 'sourceSettings' || (opening.kind === 'import' && opening.collectionId !== undefined))
    return Object.hasOwn(state.collections ?? {}, opening.collectionId!);
  if (opening.kind === 'entry')
    return (
      Object.hasOwn(state.collections ?? {}, opening.collectionId) &&
      Object.hasOwn(state.collections[opening.collectionId].entries ?? {}, opening.entryId)
    );
  if (opening.kind === 'section') {
    if (!Object.hasOwn(state.pages, opening.pageId)) return false;
    const owner = opening.ref.owner;
    // A shared part shows on its page only while that page shows it.
    const tree =
      owner.kind === 'page'
        ? Object.hasOwn(state.pages, owner.id)
          ? state.pages[owner.id]
          : undefined
        : owner.kind === 'shell' &&
            (owner.id === 'header' || owner.id === 'footer') &&
            pageShowing(state, owner.id, opening.pageId) === opening.pageId
          ? state.site.shell[owner.id]
          : undefined;
    return !!tree && Object.hasOwn(tree.nodes, opening.ref.nodeId);
  }
  return true;
}
