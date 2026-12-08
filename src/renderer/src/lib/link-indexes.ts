import type { ProjectState } from '@shared/types';
import { todayDate } from '@shared/dates';
import {
  archiveGroupings,
  archivePages,
  archiveTerms,
  groupingName,
  linkableIndexes,
  termArchiveKey,
  termArchiveRoutes
} from '@shared/archives';

type Indexes = ReturnType<typeof linkableIndexes>;

/**
 * What of the pages `linkableIndexes` reads: each one's key, ID, address and draft flag, in order. Archive pages give way
 * to the addresses pages hold (src/shared/archives.ts, `archivePages`), and nothing else of a page counts.
 */
function pagesRead(state: ProjectState): string {
  return JSON.stringify(Object.entries(state.pages ?? {}).map(([key, p]) => [key, p?.id, p?.route, p?.draft]));
}

/**
 * The last list worked out for each collections record, while the record is held (an editor's copy, a draft), on the
 * day it was: an index listing entries by date (#4227) has other archives on another.
 */
const kept = new WeakMap<object, { site: ProjectState['site']; pages: string; day: string; indexes: Indexes }>();
/** Likewise the addresses of the terms' archives, which read the same parts of the project (see linkIndexes). */
const keptTerms = new WeakMap<object, { site: ProjectState['site']; pages: string; day: string; routes: Record<string, string> }>();

/** termArchiveRoutes of the project, worked out again only when what it reads has changed, as linkIndexes is. */
function termRoutes(state: ProjectState): Record<string, string> {
  const collections: unknown = state.collections;
  if (typeof collections !== 'object' || collections === null) return termArchiveRoutes(archivePages(state));
  const pages = pagesRead(state);
  const day = todayDate();
  const last = keptTerms.get(collections);
  if (last && last.site === state.site && last.pages === pages && last.day === day) return last.routes;
  const routes = termArchiveRoutes(archivePages(state));
  keptTerms.set(collections, { site: state.site, pages, day, routes });
  return routes;
}

/**
 * The collections a link can go to the index of (`linkableIndexes`), worked out again only when what it reads has
 * changed (#967): the collections and the site, by identity (a change that does not touch them keeps them, in the main
 * process and in the editor's copy), and each page's key, ID, address and draft flag. An edit of a page's content changes
 * none of these, so a link's editor in the Inspector no longer walks every entry of every collection on each change.
 */
export function linkIndexes(state: ProjectState): Indexes {
  const collections: unknown = state.collections;
  if (typeof collections !== 'object' || collections === null) return linkableIndexes(state);
  const pages = pagesRead(state);
  const day = todayDate();
  const last = kept.get(collections);
  if (last && last.site === state.site && last.pages === pages && last.day === day) return last.indexes;
  const indexes = linkableIndexes(state);
  kept.set(collections, { site: state.site, pages, day, indexes });
  return indexes;
}

/** One term of a collection a link can go to the archive of (#3140), with its archive's address while the website has it. */
export interface LinkTerm {
  taxonomy: string;
  id: string;
  label: string;
  route?: string;
}

/**
 * The terms of `collectionId` a link can go to the archive of, by grouping, in the order their archives come
 * (categories, tags, then the collection's own groupings): each with its archive's address while it has one, which a
 * term without a published entry, or of a collection whose term archives are off, has not.
 */
export function linkTerms(state: ProjectState, collectionId: string): Array<{ taxonomy: string; name: string; terms: LinkTerm[] }> {
  const c = Object.hasOwn(state.collections ?? {}, collectionId) ? state.collections[collectionId] : undefined;
  if (!c) return [];
  const groupings = archiveGroupings(c);
  if (!groupings.length) return [];
  const routes = termRoutes(state);
  return groupings
    .map((taxonomy) => ({
      taxonomy,
      name: groupingName(c, taxonomy),
      terms: archiveTerms(c, taxonomy).map((t) => {
        const key = termArchiveKey(collectionId, { taxonomy, id: t.id });
        return { taxonomy, id: t.id, label: t.label, ...(Object.hasOwn(routes, key) ? { route: routes[key] } : {}) };
      })
    }))
    .filter((g) => g.terms.length > 0);
}
