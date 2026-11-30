/**
 * The collections and entries the command menu goes to (#2297), found as pages are: by the words of a title or a
 * collection's name in any order, or by a slug or address.
 */
import { hasArchivePages, entryRoute, orderedEntries, pagesPrefix } from '@shared/collections';
import type { ProjectState } from '@shared/types';
import { fold } from './fold';
import { isAddress } from './page-switch';

export interface ContentTarget {
  collectionId: string;
  /** None for the collection itself. */
  entryId?: string;
  /** The entry's title, or the collection's name. */
  name: string;
  collectionName: string;
  /** Where the website publishes it; none for what has no page of its own. */
  address?: string;
  slug?: string;
  draft?: boolean;
  /** Everything it is found by, folded once. */
  hay: string;
}

export interface ContentTargetMatch {
  target: ContentTarget;
  /** How well it answers the search (see `strength`); 2.5 when its words are spread over title, collection and slug. */
  rank: number;
}

/** How well a name answers the search: 0 it is the name, 1 the name starts with it, 1.5 its words start each of the
 *  name's words in order ("proj health" for Project health), 2 each word starts some word of the name, 3 it is only
 *  somewhere in it. */
export function strength(name: string, typed: string): number {
  if (!typed) return 3;
  if (name === typed) return 0;
  if (name.startsWith(typed)) return 1;
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const parts = typed.split(/\s+/);
  if (parts.length === words.length && parts.every((w, i) => words[i].startsWith(w))) return 1.5;
  return parts.every((w) => words.some((x) => x.startsWith(w))) ? 2 : 3;
}

/** Every collection by name, then every collection's entries in the collection's own order. */
export function contentTargets(state: ProjectState): ContentTarget[] {
  const collections = Object.values(state.collections ?? {}).sort((a, b) => a.settings.name.localeCompare(b.settings.name, undefined, { numeric: true, sensitivity: 'base' }));
  const hay = (...parts: Array<string | undefined>) => fold(parts.filter(Boolean).join('\n'));
  const lists: ContentTarget[] = collections.map(({ settings }) => {
    const address = hasArchivePages(settings) ? pagesPrefix({ settings, entries: {} }) : undefined;
    return { collectionId: settings.id, name: settings.name, collectionName: settings.name, address, hay: hay(settings.name, address) };
  });
  const entries = collections.flatMap((collection) =>
    orderedEntries(collection)
      .filter(Boolean)
      .map((entry): ContentTarget => {
        const address = entryRoute(collection, entry);
        const name = entry.title || entry.slug;
        const collectionName = collection.settings.name;
        return { collectionId: collection.settings.id, entryId: entry.id, name, collectionName, address, slug: entry.slug, draft: entry.draft, hay: hay(name, collectionName, entry.slug, address) };
      })
  );
  return [...lists, ...entries];
}

/** The targets holding every word of the search, closest first; ties keep the order given. */
export function findContentTargets(targets: ContentTarget[], query: string): ContentTargetMatch[] {
  const typed = fold(query.trim());
  const words = typed.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return targets
    .filter((t) => words.every((w) => t.hay.includes(w)))
    .map((target, i) => {
      // Its slug or address typed exactly is as good as its name, and goes before others of that name.
      const exact = isAddress(target.address, query) || (!!target.slug && fold(target.slug) === typed);
      let rank = exact ? 0 : strength(fold(target.name), typed);
      if (rank === 3) {
        const spread = target.hay.split(/[^\p{L}\p{N}]+/u);
        if (words.every((w) => spread.some((x) => x.startsWith(w)))) rank = 2.5;
      }
      return { target, rank, exact, i };
    })
    .sort((a, b) => a.rank - b.rank || Number(b.exact) - Number(a.exact) || a.i - b.i)
    .map(({ target, rank }) => ({ target, rank }));
}
