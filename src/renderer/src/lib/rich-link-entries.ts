import type { ProjectState } from '@shared/types';
import type { RichIndexes, RichPages, RichRoutes } from '@shared/richtext';
import { ENTRY_LINK_PREFIX, entryTarget, linkFromTarget } from '@shared/richtext';
import { collectionIndexRoutes, linkRoutes } from '@shared/archives';
import { isScheduledEntry, scheduleClock, siteEntries } from '@shared/collections';
import { generationDay } from '@shared/generation-day';
import { linkableDue } from './linkable-entries';

/** An entry a rich text field's link can go to, offered by its address (#6297). */
export interface RichLinkEntry {
  id: string;
  route: string;
  title: string;
  collectionId: string;
  collection: string;
  draft: boolean;
  publishAt?: string;
}

/**
 * A field redrawn as a destination is typed reads it against the same tables: worked out once per version of the
 * project, of its schedule clock and of the day the website is made on, since a scheduled entry going live, or a
 * date-filtered archive's day passing, changes what the website has without a new state (shared/project-feed.ts
 * patches the snapshot it holds).
 */
function memo<T>(map: WeakMap<ProjectState, { clock: string; value: T }>, state: ProjectState, make: () => T): T {
  const clock = `${scheduleClock(state)}|${generationDay(state)}`;
  const hit = map.get(state);
  if (hit && hit.clock === clock) return hit.value;
  const value = make();
  map.set(state, { clock, value });
  return value;
}
const tables = new WeakMap<ProjectState, { clock: string; value: { indexes: RichIndexes; routes: RichRoutes } }>();
const entries = new WeakMap<ProjectState, { clock: string; value: { all: RichLinkEntry[]; offered: RichLinkEntry[] } }>();

/** The addresses a typed destination is read back by: collections' indexes, and entries, archives and files (linkFromTarget). */
export function richLinkTables(state: ProjectState): { indexes: RichIndexes; routes: RichRoutes } {
  return memo(tables, state, () => ({ indexes: collectionIndexRoutes(state), routes: linkRoutes(state) }));
}

/** Every entry with a page of its own, and those offered: none at an address that reads back to something else. */
function entriesOf(state: ProjectState): { all: RichLinkEntry[]; offered: RichLinkEntry[] } {
  return memo(entries, state, () => {
    const { indexes, routes } = richLinkTables(state);
    const taken = new Set(Object.values(indexes).map((r) => r.toLowerCase()));
    const all = siteEntries(state).map(({ collection, entry, route }) => ({
      id: entry.id,
      route,
      title: entry.title,
      collectionId: collection.settings.id,
      collection: collection.settings.name,
      draft: entry.draft,
      ...(entry.publishAt !== undefined ? { publishAt: entry.publishAt } : {})
    }));
    const offered = all.filter((e) => {
      const key = e.route.toLowerCase();
      return !taken.has(key) && Object.hasOwn(routes, key) && routes[key].type === 'entry' && routes[key].target === e.id;
    });
    return { all, offered };
  });
}

/**
 * Every entry with a page of its own, drafts included, by the address a typed destination is read back by: none at an
 * address that reads back to something else (a collection's index a hand edit put there).
 */
export function richLinkEntries(state: ProjectState): RichLinkEntry[] {
  return entriesOf(state).offered;
}

/**
 * How a link's stored destination is shown in a rich text field's Link destination (#6297): a link to an entry by the
 * entry's address (its query and section kept), which Apply reads back to the same entry, rather than its `entry:` ID. Anything else,
 * and an entry with no address that reads back to it (gone, or its address taken), as it is stored.
 */
export function shownLinkTarget(target: string, state: ProjectState | undefined, pages: RichPages): string {
  if (!state || !target.startsWith(ENTRY_LINK_PREFIX)) return target;
  const to = entryTarget(target.slice(ENTRY_LINK_PREFIX.length));
  const found = entriesOf(state).all.find((e) => e.id === to.target);
  if (!found) return target;
  const shown = `${found.route}${to.query ?? ''}${to.anchor ? `#${to.anchor}` : ''}`;
  const { indexes, routes } = richLinkTables(state);
  const back = linkFromTarget(shown, pages, false, undefined, indexes, routes);
  return back?.type === 'entry' &&
    back.target === to.target &&
    (back.query ?? '') === (to.query ?? '') &&
    (back.anchor ?? '') === (to.anchor ?? '')
    ? shown
    : target;
}

/**
 * What a rich text field says under a destination that goes to an entry: its name and collection, and when the website
 * leaves it out (a draft, or scheduled for later), what a link to it does meanwhile. Undefined for an entry the project
 * has no page for.
 */
export function entryLinkHint(entryId: string, state: ProjectState | undefined, now?: number): string | undefined {
  if (!state) return undefined;
  const e = entriesOf(state).all.find((x) => x.id === entryId);
  if (!e) return undefined;
  const goes = `Goes to “${e.title}” at ${e.route}, in ${e.collection}.`;
  const due = linkableDue(e, state.site.language, now);
  if (due) return `${goes} ${due}`;
  return e.draft !== false && !isScheduledEntry(e, now)
    ? `${goes} It is a draft the website leaves out: while anything published links to it, the website export stops. Publish it, or change the link.`
    : goes;
}

/**
 * Whether a destination typed into the field goes where the stored link does: the same kind, target, query and section, read
 * against the project as it is now. A link whose address now goes to another entry is a change still to apply.
 */
export function readsAsStored(typed: string, stored: string, state: ProjectState | undefined, pages: RichPages): boolean {
  if (typed.trim() === stored) return true;
  if (!state) return false;
  const { indexes, routes } = richLinkTables(state);
  const a = linkFromTarget(typed, pages, false, undefined, indexes, routes);
  const b = linkFromTarget(stored, pages, false, undefined, indexes, routes);
  return (
    !!a && !!b && a.type === b.type && a.target === b.target && (a.query ?? '') === (b.query ?? '') && (a.anchor ?? '') === (b.anchor ?? '')
  );
}
