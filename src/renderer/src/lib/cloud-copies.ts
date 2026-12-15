/**
 * How Project health names a cloud drive's conflict copy of a project document (#3836): by what the original holds,
 * in the words the author knows it by. The copy's own path is shown beside it.
 */
import type { CloudCopy } from '@shared/api';
import type { ProjectState } from '@shared/types';

/** The project's own documents, by the names the app uses for them. */
export const DOCUMENT_NAMES: Record<string, string> = {
  'siteorigin/site.json': 'Site settings',
  'siteorigin/tokens.json': 'Site styles',
  'siteorigin/assets.json': 'Asset library',
  'siteorigin/theme-lock.json': 'Theme record',
  'siteorigin/brief.json': 'Project brief',
  'siteorigin/tasks.json': 'Project tasks',
  'siteorigin/handover.json': 'Welcome note',
  'siteorigin/authors.json': 'Author directory'
};

export function cloudCopySubject(state: ProjectState, copy: CloudCopy): string {
  // Named alike with its original gone, which the row says: the project has only one of each.
  if (copy.kind === 'document') return Object.hasOwn(DOCUMENT_NAMES, copy.original) ? DOCUMENT_NAMES[copy.original] : 'Project document';
  if (copy.originalMissing)
    return `${{ page: 'Page', entry: 'Collection entry', component: 'Component', collection: 'Collection' }[copy.kind]} no longer in the project`;
  const id = copy.original.replace(/\.json$/, '').slice(copy.original.lastIndexOf('/') + 1);
  if (copy.kind === 'page') return Object.hasOwn(state.pages, id) ? `${state.pages[id].title} page` : 'Page';
  if (copy.kind === 'component') return Object.hasOwn(state.components, id) ? `${state.components[id].name} component` : 'Component';
  if (copy.kind === 'collection')
    return Object.hasOwn(state.collections, id) ? `${state.collections[id].settings.name} collection` : 'Collection';
  const collection = /^siteorigin\/collections\/([^/]+)\//.exec(copy.original)?.[1];
  const entry =
    collection && Object.hasOwn(state.collections, collection) && Object.hasOwn(state.collections[collection].entries, id)
      ? state.collections[collection].entries[id]
      : undefined;
  return entry ? `“${entry.title}” in ${state.collections[collection!].settings.name}` : 'Collection entry';
}

/** The heading over the copies Project health lists. */
export function cloudCopiesHeading(count: number): string {
  return count === 1 ? 'A cloud drive kept a second copy of a file' : `A cloud drive kept second copies of ${count} files`;
}
