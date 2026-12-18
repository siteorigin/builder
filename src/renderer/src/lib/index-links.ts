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

/**
 * Where each of `links` is stored, a list's rows by their own IDs: a link put in another field or row, with the same
 * words, is not the one a choice was made for.
 */
function places(state: ProjectState, links: ReadonlySet<object>): string[] {
  const out: string[] = [];
  const walk = (v: unknown, path: string) => {
    if (!v || typeof v !== 'object') return;
    if (links.has(v)) out.push(path);
    for (const [k, x] of Object.entries(v)) {
      const id = Array.isArray(v) ? (x as { id?: unknown } | null)?.id : undefined;
      walk(x, `${path}/${typeof id === 'string' ? id : k}`);
    }
  };
  walk([state.site.shell, state.pages, state.components, state.collections], '');
  return out;
}

export function reviewIndexLinks(state: ProjectState, collectionId: string): IndexLinkReview {
  const items = new Set(indexMenuItems(state, collectionId).flatMap((m) => m.items.map((it): unknown => it.link)));
  const links = indexLinkUses(state, collectionId).map((use) => ({ use, removable: items.has(use.link) }));
  return {
    links,
    archives: archiveLinkUses(state, collectionId),
    key: JSON.stringify([places(state, new Set(links.map((l) => l.use.link))), links.map((l) => [l.use.where, l.use.label, l.removable])])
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
