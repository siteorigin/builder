import type { ProjectState } from '@shared/types';
import { entryPickerLabel, entryTitleCounts, hasDetailPages, orderedEntries } from '@shared/collections';

/** An entry a link can go to, named as the pickers list it. */
export interface LinkableEntry {
  id: string;
  title: string;
  collectionId: string;
  collection: string;
}

/**
 * What a link can go to: every entry with a page of its own (drafts too), newest first within each collection, the
 * collections by ID. `self` (the entry being written) is left out when given.
 */
export function linkableEntries(state: ProjectState, self?: string): LinkableEntry[] {
  return Object.keys(state.collections ?? {})
    .filter((id) => hasDetailPages(state.collections[id].settings))
    .sort()
    .flatMap((id) => {
      const collection = state.collections[id];
      const titles = entryTitleCounts(collection);
      return orderedEntries(collection).map((e) => ({ id: e.id, title: entryPickerLabel(collection, e, titles), collectionId: id, collection: collection.settings.name }));
    })
    .filter((p) => p.id !== self);
}
