/**
 * The collections and entries the command menu goes to (#2297), found as pages are: by the words of a title or a
 * collection's name in any order, or by a slug or address.
 */
import { hasArchivePages, entryRoute, isDraftEntry, orderedEntries, pagesPrefix } from '@shared/collections';
import type { ProjectState } from '@shared/types';
import { fold } from '@shared/fold';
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
  /** Its name and slug, and everything it is found by, folded once for every search of this snapshot. */
  foldedName: string;
  foldedSlug: string;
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

/** `fold`, without its character-by-character pass over text that has nothing to fold but case. */
const quickFold = (text: string) => (/^[\x20-\x7e\n]*$/.test(text) ? text.toLowerCase() : fold(text));

/** A hand-edited name or title may be missing, blank or not text at all. */
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const target = (found: Omit<ContentTarget, 'foldedName' | 'foldedSlug' | 'hay'>, ...more: Array<string | undefined>): ContentTarget => ({
  ...found,
  foldedName: quickFold(found.name),
  foldedSlug: quickFold(found.slug ?? ''),
  hay: quickFold([found.name, ...more, found.slug, found.address].filter(Boolean).join('\n'))
});

/** Every collection by name, then every collection's entries in the collection's own order. */
export function contentTargets(state: ProjectState): ContentTarget[] {
  const named = Object.values(state.collections ?? {})
    .map((collection) => ({ collection, name: text(collection.settings.name) || collection.settings.id }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  const lists = named.map(({ collection: { settings }, name }) =>
    target({
      collectionId: settings.id,
      name,
      collectionName: name,
      address: hasArchivePages(settings) ? pagesPrefix({ settings, entries: {} }) : undefined
    })
  );
  const entries = named.flatMap(({ collection, name: collectionName }) =>
    orderedEntries(collection)
      .filter((entry) => !!entry && typeof entry === 'object')
      .map((entry) => {
        const slug = text(entry.slug) || undefined;
        const found = {
          collectionId: collection.settings.id,
          entryId: entry.id,
          name: text(entry.title) || slug || entry.id,
          collectionName,
          address: slug ? entryRoute(collection, entry) : undefined,
          slug,
          draft: isDraftEntry(entry)
        };
        return target(found, collectionName);
      })
  );
  return [...lists, ...entries];
}

/** The targets holding every word of the search, closest first; ties keep the order given. */
export function findContentTargets(targets: ContentTarget[], query: string): ContentTargetMatch[] {
  const typed = fold(query.trim());
  const words = typed.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const asWritten = query.trim().normalize('NFC').toLowerCase();
  // Only a search that starts with a slash can be an address.
  const path = asWritten.startsWith('/');
  return targets
    .filter((t) => words.every((w) => t.hay.includes(w)))
    .map((t, i) => {
      // Its slug or address typed exactly is as good as its name, and goes before others of that name. One typed as
      // written goes before one that only folds to it (/が/ before /か/), so a capped list never leaves it out.
      const exact = t.foldedSlug === typed || (path && isAddress(t.address, query));
      const literal = exact && (t.slug?.normalize('NFC').toLowerCase() === asWritten || (path && isAddress(t.address, query, true)));
      let rank = exact ? 0 : strength(t.foldedName, typed);
      if (rank === 3) {
        const spread = t.hay.split(/[^\p{L}\p{N}]+/u);
        if (words.every((w) => spread.some((x) => x.startsWith(w)))) rank = 2.5;
      }
      return { target: t, rank, exact: Number(exact) + Number(literal), i };
    })
    .sort((a, b) => a.rank - b.rank || b.exact - a.exact || a.i - b.i)
    .map(({ target: found, rank }) => ({ target: found, rank }));
}
