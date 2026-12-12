/** The listing pages a collection adds to the site. These are destinations, never page documents or part of pageOrder. */
import { linkIndexes } from './link-indexes';
import { collectionLanguage } from '@shared/languages';
import type { LinkValue, ProjectState } from '@shared/types';
import { menuItems } from '@engine/header-order';
import { headerMenu, headerMenuRoom } from '@engine/tree';

export interface CollectionPage {
  /** A row key separate from both page IDs and folder rows, even when a collection and a page share an ID. */
  id: string;
  collectionId: string;
  title: string;
  route: string;
  language: string;
  /** The same index can be called Posts in Content and Blog in the header. */
  menuLabels: string[];
}

export const indexRowId = (collectionId: string) => `index:${collectionId}`;

/** Only links to the listing itself count. A link to one category or author goes somewhere else. */
function indexLabels(state: ProjectState, language: string, id: string): string[] {
  const menu = headerMenu(state, language);
  const items = menu && headerMenuRoom(state, language) && menuItems(menu);
  if (!items) return [];
  return items.flatMap((item) => {
    const link = item?.link as LinkValue | undefined;
    return link?.type === 'collection' &&
      link.target === id &&
      !link.term &&
      !link.authorId &&
      !link.anchor &&
      typeof item.label === 'string'
      ? [item.label]
      : [];
  });
}

// Finding the live addresses can read every entry. Share that work across the lists and menus of one editor snapshot.
const bySnapshot = new WeakMap<ProjectState, ReadonlyMap<string, CollectionPage>>();

/** The first page of each actual index, even an empty one, in the same order as Collections. */
export function collectionPages(state: ProjectState): ReadonlyMap<string, CollectionPage> {
  const cached = bySnapshot.get(state);
  if (cached) return cached;
  const pages = new Map<string, CollectionPage>();
  for (const { id, name, route } of [...linkIndexes(state)].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))) {
    const language = collectionLanguage(state, state.collections[id].settings);
    const key = indexRowId(id);
    pages.set(key, { id: key, collectionId: id, title: name, route, language, menuLabels: indexLabels(state, language, id) });
  }
  bySnapshot.set(state, pages);
  return pages;
}

/** The toolbar and Layers switch to these pages too. Keep them separate from editable page targets. */
export function collectionPageMenuItems(
  state: ProjectState,
  checked: string | null,
  open: (collectionId: string) => void | Promise<boolean>
) {
  const pages = collectionPages(state);
  if (!pages.size) return [];
  return [
    { heading: 'Collection pages' },
    ...[...pages.values()].map((page) => ({
      id: page.id,
      label: page.title,
      checked: page.collectionId === checked,
      hint: page.route,
      onSelect: () => void open(page.collectionId)
    }))
  ];
}
