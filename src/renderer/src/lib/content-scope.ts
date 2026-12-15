/**
 * Content's working set (#5910): the words found, the status and the terms a collection's entries are narrowed
 * to, and the entries picked from them, held once for the collection Content lists. The sidebar and the main list both
 * read and change this one set, so they can never show two different answers to "which stories am I working on": while
 * the main list shows the entries, the sidebar shows the set's scopes (its statuses and terms with their counts); while
 * an entry is open, the sidebar lists the same set to move between them.
 *
 * Keyed by the opening and the collection: another collection, or another project, starts with the whole collection and
 * nothing picked, as each list did on its own before.
 */
import { useMemo } from 'react';
import { getState, setState, useStore, type State } from '../store';
import {
  filedUnder,
  listedCollection,
  POST_SORTS,
  postRows,
  postStatusOf,
  type PostGrouping,
  type PostSort,
  type PostStatus
} from './posts';
import type { Collection } from '@shared/types';
import { entryTableTakesSidebar } from './workspace';

/**
 * What a collection's entries are narrowed to. `terms` holds at most one term of each grouping, as `grouping/term`
 * (#6199): an entry is shown only filed under every one of them. Empty for all.
 */
export interface ContentScope {
  key: string;
  query: string;
  status: PostStatus;
  terms: string[];
}

/** The entries picked to change together, of the collection the key names. */
export interface ContentPicked {
  key: string;
  ids: string[];
}

/** A term of a grouping as the scope names it: `grouping/term` (neither ID has a slash). */
export const groupKeyOf = (taxonomyId: string, termId: string) => `${taxonomyId}/${termId}`;
export const groupKeyToFilter = (key: string): PostGrouping | undefined => {
  const at = key.indexOf('/');
  return at > 0 ? { taxonomyId: key.slice(0, at), termId: key.slice(at + 1) } : undefined;
};

/**
 * The terms chosen that the collection's groupings still have, in the groupings' order: one gone narrows nothing. Each
 * is called by its own name, with its grouping's beside it where two chosen terms share one.
 */
export function chosenTerms(
  groups: ReadonlyArray<{ id: string; label: string; terms: ReadonlyArray<{ id: string; label: string }> }>,
  keys: readonly string[]
): Array<PostGrouping & { key: string; label: string }> {
  const chosen = groups.flatMap((g) => {
    const t = g.terms.find((t) => keys.includes(groupKeyOf(g.id, t.id)));
    return t ? [{ taxonomyId: g.id, termId: t.id, key: groupKeyOf(g.id, t.id), label: t.label, of: g.label }] : [];
  });
  return chosen.map(({ of, ...c }) => ({
    ...c,
    label: chosen.filter((o) => o.label === c.label).length > 1 ? `${c.label} (${of})` : c.label
  }));
}

/**
 * The chosen terms after a change to the collection: a renamed one is followed to the term that took its ID over
 * (CollectionTerm.formerIds), and one deleted or undone away is let go of, so a later term of its name is not chosen.
 */
function followTerms(keys: string[], was: Collection, now: Collection): string[] {
  const terms = (c: Collection, id: string) => c.settings.taxonomies?.[id]?.terms ?? {};
  const next = keys.flatMap((k) => {
    const { taxonomyId, termId } = groupKeyToFilter(k)!;
    const [before, after] = [terms(was, taxonomyId), terms(now, taxonomyId)];
    if (Object.hasOwn(after, termId) || !Object.hasOwn(before, termId)) return [k];
    // Not where it also took over another term's ID that went in the same change: which it was is then a guess.
    const renamed = Object.keys(after).find((id) => {
      const former: unknown = after[id].formerIds;
      if (Object.hasOwn(before, id) || !Array.isArray(former) || !former.includes(termId)) return false;
      return former.filter((f) => Object.hasOwn(before, f) && !Object.hasOwn(after, f)).length === 1;
    });
    return renamed ? [groupKeyOf(taxonomyId, renamed)] : [];
  });
  return next.join() === keys.join() ? keys : next;
}

type ScopeState = Pick<State, 'snapshot' | 'contentCollection' | 'post'>;

/** The working set's key: the opening and the collection Content lists now; null with none. */
export function contentScopeKey(s: ScopeState): string | null {
  if (!s.snapshot?.state) return null;
  const c = listedCollection(s.snapshot.state, s.contentCollection, s.post);
  return c ? `${s.snapshot.workspaceKey}:${c.settings.id}` : null;
}

const NO_TERMS: string[] = [];
const WHOLE = { query: '', status: 'all' as PostStatus, terms: NO_TERMS };

/** The scope of the collection listed now: the whole collection until something narrows it. */
export function scopeOf(s: ScopeState & Pick<State, 'contentScope'>): { query: string; status: PostStatus; terms: string[] } {
  const key = contentScopeKey(s);
  return key && s.contentScope?.key === key ? s.contentScope : WHOLE;
}

function narrow(part: Partial<Omit<ContentScope, 'key'>>) {
  const s = getState();
  const key = contentScopeKey(s);
  if (!key) return;
  const was = scopeOf(s);
  setState({ contentScope: { key, query: was.query, status: was.status, terms: was.terms, ...part } });
}
export const setScopeQuery = (query: string) => narrow({ query });
export const setScopeStatus = (status: PostStatus) => narrow({ status });
/** Choose a grouping's term, in place of its last one; an empty `termId` lets go of that grouping's choice. */
export function setScopeTerm(taxonomyId: string, termId: string) {
  const others = scopeOf(getState()).terms.filter((k) => groupKeyToFilter(k)?.taxonomyId !== taxonomyId);
  narrow({ terms: termId ? [...others, groupKeyOf(taxonomyId, termId)] : others });
}
/** Every grouping's choice let go of. */
export const clearScopeTerms = () => narrow({ terms: NO_TERMS });
/** Just the collection's drafts or scheduled entries, as a jump from a section asks (#3018): no words, no terms. */
export const showScopeOnly = (status: 'drafts' | 'scheduled') => narrow({ query: '', status, terms: NO_TERMS });
/** The whole collection again: no words, every status, no terms. */
export const clearScope = () => narrow({ query: '', status: 'all', terms: NO_TERMS });

/**
 * The working set follows what Content lists, whichever pane is on screen (the sidebar may be hidden, held, or never
 * shown): another collection listed, or another project, lets go of the last one's words, filters and picks, so coming
 * back to it starts with the whole collection; and an entry opened while the working set hides it (from the SEO view,
 * the command menu, a new entry made) lets go of just what hides it, so the open entry is always among the listed ones
 * and the way back shows it. Choosing a filter while an entry is open is left alone.
 */
useStore.subscribe((s, prev) => {
  if (s.snapshot === prev.snapshot && s.contentCollection === prev.contentCollection && s.post === prev.post) return;
  const key = contentScopeKey(s);
  if (key !== contentScopeKey(prev)) {
    const patch: Partial<State> = {};
    if (s.contentScope && s.contentScope.key !== key) patch.contentScope = null;
    if (s.contentPicked && s.contentPicked.key !== key) patch.contentPicked = null;
    if (Object.keys(patch).length) setState(patch);
    return;
  }
  // Only with terms chosen: nothing else follows a change to the collection.
  const { terms } = scopeOf(s);
  if (terms.length) {
    const listed = (at: typeof s) => at.snapshot && listedCollection(at.snapshot.state, at.contentCollection, at.post);
    const [was, is] = [listed(prev), listed(s)];
    const followed = was && is && was !== is ? followTerms(terms, was, is) : terms;
    if (followed !== terms) narrow({ terms: followed });
  }
  if (!s.post || !s.snapshot || s.post.entryId === prev.post?.entryId) return;
  const scope = scopeOf(getState());
  if (scope === WHOLE) return;
  const c = listedCollection(s.snapshot.state, s.contentCollection, s.post);
  if (!c || c.settings.id !== s.post.collectionId || !Object.hasOwn(c.entries, s.post.entryId)) return;
  const e = c.entries[s.post.entryId];
  const part: Partial<Omit<ContentScope, 'key'>> = {};
  // Under another status than the list shows (a draft, scheduled for later #5504, or published): every one then.
  if (scope.status !== 'all' && postStatusOf(e) !== scope.status) part.status = 'all';
  // Only the terms the entry is not filed under hide it; the others stay chosen.
  const holds = scope.terms.filter((k) => filedUnder(e, groupKeyToFilter(k)!));
  if (holds.length < scope.terms.length) part.terms = holds;
  if (
    scope.query.trim() &&
    !postRows(c, scope.query, 'newest', {}, s.snapshot.state.collections, s.snapshot.state).some((r) => r.id === e.id)
  )
    part.query = '';
  if (Object.keys(part).length) narrow(part);
});

/** The working set's words, status and terms, each its own value so a change to one draws only what reads it. */
export function useContentScope() {
  const query = useStore((s) => scopeOf(s).query);
  const status = useStore((s) => scopeOf(s).status);
  const terms = useStore((s) => scopeOf(s).terms);
  return { query, status, terms };
}

/**
 * The order both lists show the working set in: under Scheduled its own (store contentScheduledSort), where either date
 * sort is the next release first (#6009); else the one chosen for the whole list.
 */
export const contentListSort = (s: ScopeState & Pick<State, 'contentScope' | 'contentSort' | 'contentScheduledSort'>): PostSort =>
  scopeOf(s).status === 'scheduled' ? s.contentScheduledSort : s.contentSort;

/** Order the list: under Scheduled, that filter's own order only. */
export function setContentSort(sort: PostSort) {
  setState(scopeOf(getState()).status === 'scheduled' ? { contentScheduledSort: sort } : { contentSort: sort });
}

/** The orders a list offers for a status: under Scheduled both date sorts are one, the next release first (#6009). */
export function contentSorts(status: PostStatus): Array<{ id: PostSort; label: string }> {
  return status === 'scheduled'
    ? [{ id: 'newest', label: 'Next release first' }, ...POST_SORTS.filter((s) => s.id === 'title' || s.id === 'order')]
    : POST_SORTS;
}

/** The order a list says it is in, in lower case: none for newest first, its usual one. */
export function contentSortNote(status: PostStatus, sort: PostSort): string {
  if (status === 'scheduled' && (sort === 'newest' || sort === 'oldest')) return 'next release first';
  return sort === 'newest' ? '' : POST_SORTS.find((s) => s.id === sort)!.label.toLowerCase();
}

/** The picked entries of the collection listed now, as the store holds them (the same array while unchanged). */
const pickedIds = (s: ScopeState & Pick<State, 'contentPicked'>): string[] | null => {
  const key = contentScopeKey(s);
  return key && s.contentPicked?.key === key ? s.contentPicked.ids : null;
};

/**
 * Where a Shift pick runs from, in either list: the last entry picked or let go of by itself. One for both, so a range
 * begun in one list carries on in the other, and letting go of every pick lets go of it too.
 */
export const pickAnchor: { current: string | null } = { current: null };

/** Pick entries (a set, or a change to the one held), or let go of every one (null); an empty pick ends the range. */
export function setPicked(next: Set<string> | null | ((was: Set<string> | null) => Set<string> | null)) {
  const s = getState();
  const key = contentScopeKey(s);
  if (!key) return;
  const ids = pickedIds(s);
  const value = typeof next === 'function' ? next(ids ? new Set(ids) : null) : next;
  if (!value?.size) pickAnchor.current = null;
  // An emptied pick stays one (the sidebar's open entry is let go of too, as asked); null is no pick at all.
  setState({ contentPicked: value ? { key, ids: [...value] } : null });
}

/** The entries picked now, or null while none has been: both lists read and change the same pick. */
export function usePicked(): Set<string> | null {
  const ids = useStore(pickedIds);
  return useMemo(() => (ids ? new Set(ids) : null), [ids]);
}

/**
 * Whether the sidebar shows the working set's scopes now: the main list shows the collection's entries (no entry open,
 * not Content's collections), and the sidebar's Content tab is on screen beside it (not put away for the Table view).
 * The main list then leaves status and category to the sidebar; otherwise it offers them itself.
 */
export function scopesInSidebar(
  s: Pick<
    State,
    'snapshot' | 'leftTab' | 'entryListShown' | 'entryTableShown' | 'post' | 'contentIndex' | 'workspace' | 'postView' | 'mode'
  >
): boolean {
  return (
    !!s.snapshot &&
    s.leftTab === 'posts' &&
    s.entryListShown === s.snapshot.workspaceKey &&
    !s.post &&
    !s.contentIndex &&
    !entryTableTakesSidebar(s)
  );
}

/**
 * What the sidebar offers for the picked entries while the main list shows them: its actions menu (publish, drafts,
 * categories and tags, delete), with every check it makes before a change. Set while the sidebar's Content tab is mounted.
 */
export const contentBulk: {
  current: {
    menu: (anchor: HTMLElement, ids: string[]) => void;
    /**
     * One entry's own options (open, duplicate, change date, move, delete…), at a point by its row in the main list;
     * `reveal` puts that list's row for an entry in the page, for one moved to keep in view.
     */
    rowMenu: (
      entryId: string,
      at: { x: number; y: number; row: HTMLElement },
      open: (entryId: string) => void,
      reveal?: (entryId: string) => HTMLElement | null
    ) => void;
  } | null;
} = { current: null };

/**
 * What the main area shows of the collection while no entry is open: whether as the Table (which picks nothing, so the
 * sidebar offers no picking beside it), and, once an entry is opened from it with the sidebar hidden, that entry, so
 * coming back hides the sidebar again rather than keeping the writer's navigator (#5910).
 */
export const mainView: { tabled: boolean; hidSidebar: { opening: string; collectionId: string } | null } = {
  tabled: false,
  hidSidebar: null
};
