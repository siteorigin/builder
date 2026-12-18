/**
 * The choice a collection's settings give as they turn its index off while links go to it (#6929): which links there
 * are, what may become of each, and the choice as the save sends it.
 */
import type { ProjectState } from '@shared/types';
import { indexMenuItems } from '@engine/header-order';
import type { IndexLinks } from '@engine/index-links';
import { archiveLinkUses, indexLinkUses, linkAddress, type PageLinkUse } from '@engine/page-links';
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
  /** Point the links at the page `pageId`. */
  point: boolean;
  /** The page as it was when it was chosen, Home to begin with: another page made Home since is not it. */
  pageId?: string;
  /** Take the menu items that can go out of the header and footer menus. */
  remove: boolean;
}

export function reviewIndexLinks(state: ProjectState, collectionId: string): IndexLinkReview {
  // A menu item's own ID: another put in its place, with the same words, is not the one the choice was made for.
  const rows = new Map(indexMenuItems(state, collectionId).flatMap(({ items }) => items.map((it) => [it.link as unknown, it.id])));
  const links = indexLinkUses(state, collectionId).map((use) => ({ use, removable: rows.has(use.link) }));
  return {
    links,
    archives: archiveLinkUses(state, collectionId),
    key: JSON.stringify(links.map(({ use, removable }) => [use.owner, use.nodeId, use.label, rows.get(use.link) ?? removable]))
  };
}

/** The page a choice points the links at, or undefined when the one picked has gone or is a draft now: it is asked again. */
export function chosenIndexPage(state: ProjectState, choice: IndexLinkChoice | null): string | undefined {
  const id = choice?.point ? choice.pageId : undefined;
  return id !== undefined && Object.hasOwn(state.pages, id) && !isDraftPage(state, state.pages[id]) ? id : undefined;
}

/** The choice as `collection.update` takes it, or undefined while nothing is chosen for the links there are now. */
export function indexLinksChosen(state: ProjectState, collectionId: string, choice: IndexLinkChoice | null): IndexLinks | undefined {
  if (!choice || choice.key !== reviewIndexLinks(state, collectionId).key) return undefined;
  const pageId = chosenIndexPage(state, choice);
  if (pageId === undefined && !choice.remove) return undefined;
  return { ...(pageId !== undefined ? { pageId } : {}), ...(choice.remove ? { removeMenuItems: true as const } : {}) };
}

/** Where each of `uses` is, as a row says it: two pages or entries of one title are told apart by their addresses. */
export function linkPlaces(state: ProjectState, uses: PageLinkUse[]): string[] {
  const holders = new Map<string, Set<string>>();
  for (const u of uses) holders.set(u.where, (holders.get(u.where) ?? new Set()).add(JSON.stringify(u.owner)));
  return uses.map((u) => {
    const at = holders.get(u.where)!.size > 1 ? linkAddress(state, u.owner) : undefined;
    return at ? `${u.where} ${at}` : u.where;
  });
}
