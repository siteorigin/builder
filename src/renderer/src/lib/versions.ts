import type { SavedVersionInfo } from '@shared/api';
import { versionNameKey as nameKey } from '@shared/version-review';
import { dayAndTime } from './when';

/** When a version was saved, as History shows it: the day as well as the time (“Today, 2:34 PM”, “Nov 21, 10:34 AM”, the
 *  year only when it is another), since versions are kept for long. */
export function savedAt(iso: string, locale?: string, now: Date = new Date()): string {
  return dayAndTime(iso, now, locale);
}

/** What tells a saved version from others of the same name (#1457): its place among them and the second it was saved. */
export interface Twin {
  /** “2 of 3 with this name, oldest first”. */
  place: string;
  /** The time of day with seconds: “2:34:07 PM”. */
  precise: string;
}

/** The versions sharing their name with another, by id. The list is newest first; the place counts from the oldest. */
export function twinsOf(list: SavedVersionInfo[], locale?: string): Map<string, Twin> {
  const groups = new Map<string, SavedVersionInfo[]>();
  for (const v of list) groups.set(nameKey(v.name), [...(groups.get(nameKey(v.name)) ?? []), v]);
  const out = new Map<string, Twin>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.forEach((v, i) =>
      out.set(v.id, {
        place: `${group.length - i} of ${group.length} with this name, oldest first`,
        precise: new Date(v.time).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit', second: '2-digit' })
      })
    );
  }
  return out;
}

export { describeReview, fileName, othersOnly, restoredNotice } from '@shared/version-review';

/** Which saved versions the list shows: all of them, those the author named (not saved by the app), pinned ones, or the app's own. */
export type VersionFilter = 'all' | 'named' | 'pinned' | 'auto';

export const VERSION_FILTERS: { id: VersionFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'named', label: 'Named' },
  { id: 'pinned', label: 'Pinned' },
  { id: 'auto', label: 'Automatic' }
];

/**
 * The versions matching a search and a filter, in list order. The search matches names the way versions are told
 * apart (case, spacing and Unicode form ignored, #4607). Twin labels come from the whole list (`twinsOf`), so they do
 * not renumber here.
 */
export function filterVersions(list: SavedVersionInfo[], query: string, filter: VersionFilter): SavedVersionInfo[] {
  const q = nameKey(query);
  return list.filter((v) => {
    if (filter === 'named' && v.auto) return false;
    if (filter === 'auto' && !v.auto) return false;
    if (filter === 'pinned' && !v.pinned) return false;
    return !q || nameKey(v.name).includes(q);
  });
}
