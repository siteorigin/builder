/**
 * The choice a collection's settings give as they turn its index off while links go to it (#6929): which links there
 * are, what may become of each, and the choice as the save sends it.
 */
import type { ProjectState } from '@shared/types';
import { removableIndexLinks, type IndexLinks } from '@engine/index-links';
import { archiveLinkUses, indexLinkUses, type PageLinkUse } from '@engine/page-links';
import { isDraftPage } from '@engine/published-state';

export interface IndexLinkReview {
  /** Every link to the index, and whether it is a menu item its menu can let go of. */
  links: Array<{ use: PageLinkUse; removable: boolean }>;
  /** Links to the archives of its terms and authors, which go with the index: changed only where they are. */
  archives: PageLinkUse[];
  /** Which links these are: a choice holds only for the ones it was made for. */
  key: string;
}

/** What the author chose. Nothing is changed until one of the two is turned on. */
export interface IndexLinkChoice {
  key: string;
  /** Point the links at a page: `pageId`, or Home until another is picked. */
  point: boolean;
  pageId?: string;
  /** Take the menu items that can go out of the header and footer menus. */
  remove: boolean;
}

export function reviewIndexLinks(state: ProjectState, collectionId: string): IndexLinkReview {
  const removable = removableIndexLinks(state, collectionId);
  const links = indexLinkUses(state, collectionId).map((use) => ({ use, removable: removable.has(use.link) }));
  return {
    links,
    archives: archiveLinkUses(state, collectionId),
    key: JSON.stringify(links.map(({ use, removable }) => [use.owner, use.nodeId, use.label, removable]))
  };
}

/** The page a choice points the links at, or undefined when the one picked has gone or is a draft now: it is asked again. */
export function chosenIndexPage(state: ProjectState, choice: IndexLinkChoice | null): string | undefined {
  if (!choice?.point) return undefined;
  const id = choice.pageId ?? state.site.homePageId;
  return Object.hasOwn(state.pages, id) && !isDraftPage(state, state.pages[id]) ? id : undefined;
}

/** The choice as `collection.update` takes it, or undefined while nothing is chosen for the links there are now. */
export function indexLinksChosen(state: ProjectState, collectionId: string, choice: IndexLinkChoice | null): IndexLinks | undefined {
  if (!choice || choice.key !== reviewIndexLinks(state, collectionId).key) return undefined;
  const pageId = chosenIndexPage(state, choice);
  if (pageId === undefined && !choice.remove) return undefined;
  return { ...(pageId !== undefined ? { pageId } : {}), ...(choice.remove ? { removeMenuItems: true as const } : {}) };
}
