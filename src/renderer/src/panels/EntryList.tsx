import './EntryList.css';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  FileDown,
  FileText,
  MoreHorizontal,
  Newspaper,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  X
} from 'lucide-react';
import { hasDetailPages } from '@shared/collections';
import type { Collection } from '@shared/types';
import { getState, setState, useStore } from '../store';
import { guestHeld, viewRole } from '../lib/remote-session';
import { isCalendarDate } from '@shared/dates';
import { MISSING_PICTURE, SOURCE_SYNC_FAILURES, sourceOfCollection, sourceSyncEnded, sourceSyncFailureCode } from '@shared/sources';
import { Segmented, Spinner, dialogOpener, useDialogOpen, useMenu, type MenuItem } from '../components/ui';
import { WindowedRows, type RowBlock, type WindowedRowsApi } from '../components/WindowedRows';
import { Tooltip } from '../components/Tooltip';
import { Marked, found, fold, shortDate } from '../components/ListText';
import { Picture } from '../components/AssetPicture';
import { SourceStaleBadge, syncAgainLabel, SyncTime } from './SourceSyncNote';
import { isImeComposing } from '../lib/ime';
import {
  pickRows,
  postStatuses,
  formatScheduledTime,
  listedCollection,
  postSummarizer,
  type PostRow,
  type PostSort,
  type PostStatus,
  type PostSummary
} from '../lib/posts';
import { entryByline } from '@shared/authors';
import { postTaxonomies, termsOf } from './PostTerms';
import {
  contentBulk,
  contentListSort,
  contentSorts,
  chosenTerms,
  clearScope,
  clearScopeTerms,
  groupKeyOf,
  mainView,
  pickAnchor,
  groupKeyToFilter,
  scopesInSidebar,
  setContentSort,
  setPicked,
  setScopeTerm,
  setScopeQuery,
  setScopeStatus,
  showScopeOnly,
  useContentScope,
  usePicked
} from '../lib/content-scope';
import { useScheduleTick } from '../lib/schedule-tick';
import { entryNounLower, isArticleCollection, isReadOnlyCollection, pluralNoun } from '@shared/content';
import {
  emptyCollectionNote,
  emptyCollectionTitle,
  emptyNeedsFields,
  entryListAnnouncement,
  entryListCountLine,
  entryListNoMatch,
  entryListView,
  firstEntryLabel,
  importHint,
  offersEmptyImport
} from '../lib/entry-list';
import { syncSourceNow, useSyncCooldown } from '../lib/source-sync';
import { cancelNewEntry, dropEmptyNewEntry, newEntryOf, newEntryShownAt, openSaved, startNewEntry, takesNewEntry } from '../lib/new-entry';
import { collectionDesignOffered, openInContent } from '../lib/actions';
import { collectionPages, indexRowId } from '../lib/collection-pages';
import { connectLabel, openConnect, usePendingConnect } from '../lib/connect-pending';
import { openCollectionPage } from './collection-preview';
import { openImport } from './ImportDialog';
import { entryPicture } from './PostsPanel';
import { NewEntryForm } from './NewEntryForm';
import { CollectionSchemaDialog } from './CollectionSchemaDialog';
import { EntryTable, type EntryTableApi } from './EntryTable';
import { useCollectionActions } from './collection-actions';
import {
  ENTRY_VIEWS,
  entryColumns,
  rememberEntryView,
  rememberedEntryView,
  sortEntryRows,
  tableAccess,
  type EntrySort,
  type EntryView
} from '../lib/entry-table';

/** What a find matched besides the title, in the words of the field it matched ("Role: Director", "By Ana Lima"). */
function matchLine(r: PostRow, words: string[]): { node: React.ReactNode; text: string } | null {
  if (!words.length || !r.matched || r.matched === 'title' || !r.matchedText) return null;
  const full = r.matchedText;
  // From a word (or folder) boundary a little before the first hit, so the hit is on the line however long the text.
  const chars = [...full];
  const hit = Math.max(0, found(full, words).indexOf(true));
  const LEAD = 16;
  let from = 0;
  if (hit > LEAD) {
    const stop = r.matched === 'route' ? '/' : ' ';
    const b = chars.slice(hit - LEAD, hit).indexOf(stop);
    from = b >= 0 ? hit - LEAD + b + (r.matched === 'route' ? 0 : 1) : hit - LEAD;
  }
  const lead =
    r.matched === 'author'
      ? 'By '
      : r.matchedLabel
        ? `${r.matchedLabel}: `
        : r.matched === 'route'
          ? 'Address: '
          : r.matched === 'excerpt'
            ? 'Excerpt: '
            : r.matched === 'body'
              ? 'Text: '
              : '';
  return {
    node: (
      <>
        {lead}
        {from > 0 && '…'}
        <Marked text={chars.slice(from).join('')} words={words} />
      </>
    ),
    text: `${lead}${full}`
  };
}

/** A status as the list's filter names it ("Drafts", "Ready"). */
const statusWord = (status: PostStatus) =>
  postStatuses({ all: 1, published: 1, scheduled: 1, drafts: 1 }, status).find((s) => s.id === status)?.label ?? 'All';

/** An entry as the windowed list lays it out: its row, and its place in the list. */
interface EntryShape {
  key: string;
  kind: string;
  size: string;
  r: PostRow;
  i: number;
}

/**
 * Where the list was when it went (its find and filters are the working set's, kept in the store: lib/content-scope): the entry opened from it, or, when another workspace or
 * view only covered it (the collection still the one listed, no entry open), the row keyboard focus was on (if it was
 * in the list) and where the list was scrolled to: the first row under its toolbar, how far down the view it was, and
 * the scroll offset, for when that row is gone meanwhile. Coming back to the collection (the breadcrumb, closing the
 * entry, back to Content) finds the list as it was left: the entry's row in view, or the rows it showed. Anything else
 * (another collection, an entry opened from elsewhere, Content's collections) keeps nothing, so the list starts afresh.
 * Taken by the next list shown, whichever collection it is; only the same collection in the same opening uses it.
 */
let left: {
  opening: string;
  collectionId: string;
  entryId: string | null;
  view?: { entryId: string | null; top: number; scroll: number; across?: number };
  /** The Table view's column of the cell it was left from, by key (null for the way in): the way back lands there (#5723). */
  column?: string | null;
  /** The Table view's sort (#5202). */
  sort?: EntrySort | null;
  /** List or Table, as it was shown: the way back shows it so again, whether or not the choice could be kept (#5308). */
  shownAs?: EntryView;
  /** Left by opening an entry from it: the way back finds the entry last open, wherever the writer moved on to. */
  opened?: boolean;
} | null = null;
// A covered list's place is for showing it again as it was: an entry opened meanwhile (the command menu, the sidebar, a
// new entry made) is shown by the list starting afresh, never under a find or filter that may leave it out. Left by
// opening an entry, moving on to another of the same collection in the writer (#5910) brings the list back at that one.
useStore.subscribe((s, prev) => {
  if (!left || !s.post || s.post === prev.post) return;
  // The Table view's cell it was opened from is for that entry alone: another comes back to its row's way in.
  if (left.opened && s.post.collectionId === left.collectionId)
    left = { ...left, entryId: s.post.entryId, column: s.post.entryId === left.entryId ? left.column : null };
  else if (left.view) left = null;
});

/**
 * A collection's entries in the Content workspace's main area while none is open: the sidebar's list made roomy, with
 * each entry's picture, status and date, a find and a status filter, and New <entry> where the sidebar offers it, whose
 * form opens here, under it (#4078). Choosing an entry opens it as the sidebar does (lib/actions openInContent); an
 * empty collection says how to start. Keyed by the collection (PostWriter), so another collection starts unfiltered, as
 * the sidebar's list does.
 */
export function EntryList({ collection, canAdd }: { collection: Collection; canAdd: boolean }) {
  const state = useStore((s) => s.snapshot?.state);
  // Pictures come from the local preview server, as the sidebar's do; until it runs, rows show their glyph.
  const devUrl = useStore((s) => (s.runtime.state === 'ready' ? s.runtime.url : null));
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  const id = collection.settings.id;
  /** The service Import chose before this collection was made (#6235), which its Connect action opens at. */
  const pendingConnect = usePendingConnect(id);
  /** The seconds before its source may be synced from here again (#4558). */
  const cooldown = useSyncCooldown(state ? sourceOfCollection(state, id)?.id : undefined);
  const [back] = useState(() => {
    const b = left && left.opening === opening && left.collectionId === id ? left : null;
    left = null;
    return b;
  });
  /** The entry last open, come back from: quietly marked, so the eye finds where it was (#5910). */
  const [wasOpen, setWasOpen] = useState(() => (back?.opened ? back.entryId : null));
  // The working set (#5910): the words, status and terms the sidebar's scopes and this list share.
  const { query, status, terms } = useContentScope();
  const setQuery = setScopeQuery;
  const setStatus = setScopeStatus;
  const [schema, setSchema] = useState(false);
  /** The collection's commands, offered here while the Table view has the sidebar, and their menu, away (#6273). */
  // Import begun from there, as from the empty state's button, leaves focus to be placed if that button went meanwhile.
  const collectionActions = useCollectionActions(collection, () => (importedFrom.current = true));
  const options = useMenu();
  /** The sidebar shows the working set's scopes beside this list: status and category are chosen there. */
  const scopesHere = useStore(scopesInSidebar);
  const filterGroups = useMemo(
    () =>
      postTaxonomies(collection)
        .map((g) => ({ ...g, terms: termsOf(collection, g.id) }))
        .filter((g) => g.terms.length > 0),
    [collection]
  );
  // A term renamed, deleted or undone away, or one of another collection, narrows nothing.
  const filed = useMemo(() => chosenTerms(filterGroups, terms), [filterGroups, terms]);
  const filedNames = filed.map((f) => f.label);
  /** The terms chosen, as the list's words name them ("Kalk Bay and Garden"); absent with none. */
  const filedUnderLabel =
    filedNames.length > 1 ? `${filedNames.slice(0, -1).join(', ')} and ${filedNames.at(-1)}` : (filedNames[0] as string | undefined);
  const picked = usePicked();
  /** The order the sidebar's list and this one share (its options' Sort, or the menu on the summary line here), under
   * Scheduled that filter's own (#6009). */
  const listSort = useStore(contentListSort);
  /** Where a Shift pick runs from: the last row picked or let go of by itself. */
  const anchor = pickAnchor;
  /** Something was picked here: letting go of the last is said too. */
  const pickedOnce = useRef(false);
  // What a jump from a section on the page asks of the collection's list (#3018), its drafts or scheduled entries: shown here as in the
  // sidebar, which may be put away for the Table view (#5308). Taken once, as the sidebar takes it.
  const request = useStore((s) => s.contentRequest);
  useEffect(() => {
    if (!request || request.opening !== opening || request.collectionId !== collection.settings.id) return;
    if (getState().contentRequest?.seq === request.seq) setState({ contentRequest: null });
    showScopeOnly(request.kind);
  }, [request?.seq]); // eslint-disable-line react-hooks/exhaustive-deps
  /** List or Table (#5202), as this collection was last shown here. */
  const projectId = useStore((s) => s.snapshot?.state.manifest.projectId);
  const [shownAs, setShownAs] = useState<EntryView>(() => back?.shownAs ?? rememberedEntryView(projectId, collection.settings.id));
  /** The entry the view showed at its top or had focus on, carried to the other view as it changes (#5910). */
  const carry = useRef<{ id: string; at: ScrollLogicalPosition } | null>(null);
  const carried = useRef<string | null>(null);
  const showAs = (to: EntryView) => {
    if (to === shownAs) return;
    // The row keyboard focus last sat on, while it is in sight (focus itself is on the switch by now), else the first row
    // under the toolbar. In sight is below what stays put over the rows (the List's toolbar, the Table's headings).
    const box = (shownAs === 'table' ? listRef.current : scrollRef.current)?.getBoundingClientRect();
    const over = (shownAs === 'table' ? listRef.current?.querySelector('thead') : toolsRef.current)?.getBoundingClientRect();
    const from = Math.max(box?.top ?? 0, over?.bottom ?? 0);
    const was = focusedRef.current ? listRef.current?.querySelector<HTMLElement>(`[data-entry="${CSS.escape(focusedRef.current)}"]`) : null;
    const r = was?.getBoundingClientRect();
    const seen = !!box && !!r && r.height > 0 && r.top >= from - 1 && r.bottom <= box.bottom + 1;
    const top = measure(shownAs === 'table').entryId;
    carry.current = seen ? { id: focusedRef.current!, at: 'nearest' } : top ? { id: top, at: 'start' } : null;
    // The other view's way in is that row too, so Tab lands where the eye is (kept for the Table, which may draw later).
    carried.current = carry.current?.id ?? null;
    if (carry.current) setFocused(carry.current.id);
    // The Table view picks nothing: a pick it can't show is let go of, never kept out of sight.
    if (to === 'table') setPicked(null);
    setShownAs(to);
    rememberEntryView(projectId, collection.settings.id, to);
  };
  const tabled = shownAs === 'table';
  /** The Table view's sort: by a column, or the list's own order. */
  const [sort, setSort] = useState<EntrySort | null>(back?.sort ?? null);
  const tableApi = useRef<EntryTableApi | null>(null);
  /** The Table view's cell keyboard focus last sat on: its entry and its column's key (null for the way in). */
  const tableCell = useRef<{ entryId: string; column: string | null } | null>(null);
  /** The Table view's column to come back to (#5723), until the way back has landed on it. */
  const backColumn = useRef(back?.column ?? null);
  /** The column of an entry's cell keyboard focus last sat on in the Table view, to come back to it there. */
  const columnOf = (entryId: string | null, table: boolean) => {
    if (!table || !entryId || tableCell.current?.entryId !== entryId) return null;
    // Only while focus is in that row still: opened from the find, or after the view changed, it is its way in.
    const row = document.activeElement?.closest<HTMLElement>('tr[data-entry]');
    return row?.dataset.entry === entryId && !!listRef.current?.contains(row) ? tableCell.current.column : null;
  };
  const uid = useId();
  const findInput = useRef<HTMLInputElement>(null);
  const newRef = useRef<HTMLButtonElement>(null);
  /**
   * The new entry being named (lib/new-entry), when its form shows here: begun from a main list, this collection's or
   * another's (its heading then names its own, as the sidebar's does over another collection's entries).
   */
  const draft = useStore((s) => (newEntryShownAt(s) === 'list' ? newEntryOf(s) : null));
  /** The form shown here is this collection's own: its New opens and closes it. */
  const adding = draft?.collectionId === collection.settings.id;
  /** The sidebar's form, on screen, stands in its empty state's place, Import… with it: this one's goes too. */
  const sidebarAdding = useStore((s) => s.leftTab === 'posts' && newEntryShownAt(s) === 'sidebar');
  // A main list on screen: a new entry begun in one shows its form here while it is, else the sidebar's does. Left with
  // nothing typed in it, the form goes with this list (another collection's list starts without it).
  useLayoutEffect(() => {
    if (!opening) return;
    setState({ entryListShown: opening });
    return () => {
      const s = getState();
      if (s.snapshot?.workspaceKey !== opening) return;
      if (s.entryListShown === opening) setState({ entryListShown: null });
      if (newEntryOf(s)?.at === 'list') dropEmptyNewEntry();
    };
  }, [opening, collection.settings.id]);
  const listRef = useRef<HTMLDivElement>(null);
  const rowsApi = useRef<WindowedRowsApi | null>(null);
  /** A row, put in the page first if the list has left it out (not while React renders or runs effects). */
  const rowAt = (entryId: string) =>
    tabled
      ? (tableApi.current?.cell(entryId) ?? null)
      : (rowsApi.current?.reveal(entryId) ?? listRef.current?.querySelector<HTMLElement>(`[data-entry="${CSS.escape(entryId)}"]`) ?? null);
  /** `rowAt` as the list is drawn now, for a change that finishes after it switched between List and Table. */
  const rowAtNow = useRef(rowAt);
  rowAtNow.current = rowAt;
  const revealNow = (entryId: string) => rowAtNow.current(entryId);
  /** The row keyboard focus last sat on, which keeps the list's one tab stop. */
  const [focused, setFocused] = useState<string | null>(back?.entryId ?? null);
  const focusedRef = useRef(focused);
  focusedRef.current = focused;
  /** The row the list showed first when it went, drawn until it is back in its place. */
  const [hold, setHold] = useState(back?.view?.entryId ?? null);
  /** What the list shows now, for where it is when it goes. */
  const shows = useRef({ opening, id, focused, sort, tabled, shownAs });
  shows.current = { opening, id, focused, sort, tabled, shownAs };
  // Covered without an entry opened from it (another workspace, the canvas): where it was is kept for when it shows
  // again. Measured while it is still laid out: the views around it hide after it is gone.
  useLayoutEffect(
    () => () => {
      const { opening, id, focused, sort, tabled, shownAs } = shows.current;
      if (!opening || (left && left.opening === opening && left.collectionId === id)) return;
      const s = getState();
      if (!s.snapshot || s.snapshot.workspaceKey !== opening || s.contentIndex) return;
      // An entry of this collection opened some other way than a row's click or Enter (its options' Open, the sidebar,
      // New): the way back still finds the list as it was, at that entry (#5910).
      if (s.post) {
        if (s.post.collectionId === id)
          left = { opening, collectionId: id, entryId: s.post.entryId, view: measure(tabled), sort, shownAs, opened: true };
        return;
      }
      if (listedCollection(s.snapshot.state, s.contentCollection, s.post)?.settings.id !== id) return;
      const view = measure(tabled);
      const list = listRef.current;
      const inList = !!list && list.contains(document.activeElement);
      left = {
        opening,
        collectionId: id,
        entryId: inList ? focused : null,
        view,
        sort,
        shownAs,
        column: inList ? columnOf(focused, tabled) : null
      };
    },
    []
  );
  /** Where the list is scrolled to: its first row under the toolbar, how far down the view it is, and the offset. */
  const measure = (tabled: boolean) => {
    // The Table view scrolls in its own sheet, under its headings.
    const box = tabled ? listRef.current : scrollRef.current;
    const list = listRef.current;
    const view = { entryId: null as string | null, top: 0, scroll: box?.scrollTop ?? 0, across: tabled ? (box?.scrollLeft ?? 0) : 0 };
    if (box && list && box.clientHeight && box.scrollTop > 0) {
      const top = box.getBoundingClientRect().top + box.clientTop;
      const under = (tabled ? list?.querySelector('thead') : toolsRef.current)?.getBoundingClientRect().bottom ?? top;
      for (const row of list.querySelectorAll<HTMLElement>('[data-entry]')) {
        const r = row.getBoundingClientRect();
        if (!r.height || r.bottom <= under) continue;
        view.entryId = row.dataset.entry!;
        view.top = r.top - top;
        break;
      }
    }
    return view;
  };
  const collections = state?.collections;
  const authors = state?.authors;
  // Made again once a scheduled entry's time comes (#5504): it leaves Scheduled for Published.
  const scheduleTick = useScheduleTick();
  const view = useMemo(
    () => entryListView(collection, query, status, collections, { authors }, filed, listSort),
    [collection, query, status, filed, listSort, collections, authors, scheduleTick] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const columns = useMemo(() => entryColumns(collection), [collection]);
  /** The rows as shown: the list's, or in the Table view, in its sort's order. */
  const shownRows = useMemo(
    () => (tabled && state && sort ? sortEntryRows(state, collection, view.rows, columns, sort) : view.rows),
    [tabled, state, collection, view.rows, columns, sort]
  );
  // A record's facts under its title (#2869), read for the rows the list draws, each once while the project is the
  // same, so a find or a scroll only looks them up.
  const summaryOf = useMemo(() => {
    if (!state) return (): PostSummary | undefined => undefined;
    const summary = postSummarizer(state, collection);
    const seen = new Map<string, PostSummary | undefined>();
    return (entryId: string) => {
      if (!seen.has(entryId)) seen.set(entryId, summary(entryId));
      return seen.get(entryId);
    };
  }, [state, collection]);
  /** The rows as the windowed list lays them out: rows of one size are about one height until drawn, a row with a
   *  second line (its facts, excerpt, address, or what a find matched) taller than one without, a found title wrapping. */
  const shapes = useMemo(() => {
    const article = isArticleCollection(collection);
    const lines = (r: PostRow) =>
      (!!r.matched && r.matched !== 'title') ||
      !!r.route ||
      !!(article ? collection.entries[r.id]?.excerpt?.trim() : summaryOf(r.id)?.text);
    const facts = (r: PostRow) => {
      const e = article && state ? collection.entries[r.id] : undefined;
      return !!e && (!!entryByline(state!, e) || (!!e.terms && Object.values(e.terms).some((ids) => Array.isArray(ids) && ids.length > 0)));
    };
    return view.rows.map((r, i): EntryShape => ({
      key: r.id,
      kind: 'entry',
      size: `${lines(r) ? 'two' : 'one'}${facts(r) ? '+facts' : ''}${r.missingPicture ? '+missing' : ''}${r.matched === 'title' ? ':found' : ''}`,
      r,
      i
    }));
  }, [view.rows, collection, summaryOf, state]);
  // Pictures and dates are the collection's, not the find's: the slots stay as they are however the list is narrowed.
  const pictured = useMemo(
    () => !!state && Object.keys(collection.entries).some((e) => !!entryPicture(state, collection, e)),
    [state, collection]
  );
  const storedDates = useMemo(
    () => Object.values(collection.entries).some((e) => isCalendarDate(isArticleCollection(collection) ? e.publishedAt : e.updatedAt)),
    [collection]
  );
  // A scheduled entry's time takes the column too, while it waits.
  const datedRows = storedDates || view.totals.scheduled > 0;
  // Turned to Scheduled, or its order changed there, the list starts at its top, where the next release is; returned
  // to, it stays where it was.
  const orderedAs = useRef(`${status} ${listSort}`);
  useLayoutEffect(() => {
    if (orderedAs.current === `${status} ${listSort}`) return;
    orderedAs.current = `${status} ${listSort}`;
    const box = tabled ? listRef.current : scrollRef.current;
    if (status === 'scheduled' && box) box.scrollTop = 0;
  }, [status, listSort, tabled]);
  /** The list is scrolled under its find and filter: a rule then says rows run on underneath, as the sidebar's does. */
  const [scrolled, setScrolled] = useState(false);
  /** A find or filter narrowed the list since it showed: its status region then says when the whole list is back. */
  const narrowed = useRef(false);
  if (view.filtered) narrowed.current = true;
  /** The focused row's place, so a row taken away under keyboard focus (an Undo, a sync, a collaborator) hands it on. */
  const focusAt = useRef<number | null>(null);
  /** How many were picked when last drawn: a pick emptied (by Actions, a change that moved them out) is noticed. */
  const pickedCount = useRef(0);
  const role = useStore(viewRole);
  const canDesign = useStore(collectionDesignOffered);
  const readOnlyProject = useStore((s) => !!s.snapshot?.readOnly);
  /** The project is open read-only, not for a copy editor's grant, which still writes its words. */
  const lockedProject = useStore((s) => !!s.snapshot?.readOnly && !s.snapshot.readOnly.copyOnly);
  const paused = useStore(guestHeld);
  const syncing = useStore((s) => s.sourceSyncing);
  const syncStatus = useStore((s) => s.snapshot?.sourceSyncStatus);
  const scrollRef = useRef<HTMLDivElement>(null);
  const toolsRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  /** Where focus goes when nothing it was on is left: an empty collection's first action, else its heading. */
  const emptyFocus = () =>
    scrollRef.current?.querySelector<HTMLElement>('.entry-list-empty :is(.entry-list-add .input, .btn:not(:disabled))') ??
    headingRef.current;
  // The find and filter may wrap to two or three lines in a narrow pane: a row moved to by keyboard keeps clear of all
  // of them (WCAG 2.4.11), whatever their height.
  useLayoutEffect(() => {
    const tools = toolsRef.current;
    const scroller = scrollRef.current;
    if (!tools || !scroller) return;
    const fit = () => (scroller.style.scrollPaddingTop = `${Math.ceil(tools.getBoundingClientRect().height) + 8}px`);
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(tools);
    return () => watch.disconnect();
  });
  // A first sync asked for here brings the entries in: the Sync now it was on goes with the empty state, so focus
  // moves on to the find over them. A collection emptied under a find or filter lets go of them, so its next entry
  // is never hidden by one no longer on screen.
  const hadNone = useRef(collection && Object.keys(collection.entries).length === 0);
  useEffect(() => {
    const none = Object.keys(collection.entries).length === 0;
    if (none !== hadNone.current) narrowed.current = true;
    if (none) clearScope();
    else if (hadNone.current && (!document.activeElement || document.activeElement === document.body))
      // A new entry's title being typed moves from the empty state to under the toolbar: typing carries on there.
      (scrollRef.current?.querySelector<HTMLInputElement>('.entry-list-add .input') ?? findInput.current)?.focus();
    hadNone.current = none;
  }, [collection]);
  // Import begun here: its button may be gone by the time its dialogs close (entries came in, or none can now), and
  // focus with it. After their own return of focus, it goes on to the find, or the empty state's first action.
  const dialogOpen = useDialogOpen();
  const importedFrom = useRef(false);
  useEffect(() => {
    if (dialogOpen || !importedFrom.current) return;
    const raf = requestAnimationFrame(() => {
      importedFrom.current = false;
      if (document.activeElement && document.activeElement !== document.body) return;
      (findInput.current ?? emptyFocus())?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [dialogOpen]);
  // Back from an entry: its row in view and, where focus fell with the way back (the breadcrumb goes as the list
  // comes), on it, so the keyboard carries on from there. Focus put by a click shows no ring; the find stands in for a
  // row the find or filter no longer shows.
  // Its row is kept in the page from the first frame, as the list's tab stop, wherever it sits in a long list.
  // Back to where it was scrolled, instead: its first row as far down the view as it was.
  useLayoutEffect(() => {
    if (!back) return;
    const put = (row: HTMLElement | null) => {
      const box = tabled ? listRef.current : scrollRef.current;
      if (!back.view) return row?.scrollIntoView({ block: 'nearest' });
      if (!box) return;
      // Its first row gone meanwhile (a sync, a collaborator), or none under the toolbar: scrolled as far as it was.
      if (!row) return void (box.scrollTop = back.view.scroll);
      box.scrollTop += row.getBoundingClientRect().top - (box.getBoundingClientRect().top + box.clientTop) - back.view.top;
    };
    const first = back.view ? back.view.entryId : back.entryId;
    put(first ? (listRef.current?.querySelector<HTMLElement>(`[data-entry="${CSS.escape(first)}"]`) ?? null) : null);
    const raf = requestAnimationFrame(() => {
      // Once the list has measured the rows it drew, where it was put first by guessed heights is made exact.
      put(first ? (tabled && back.view ? (tableApi.current?.row(first) ?? null) : rowAt(first)) : null);
      // The entry last open, moved on to in the writer, out of the view it was left with: brought into it.
      if (back.view && back.entryId)
        (tabled ? tableApi.current?.row(back.entryId) : rowAt(back.entryId))?.scrollIntoView({ block: 'nearest' });
      setHold(null);
      // Once: a table drawn afresh later (a find that matched nothing, cleared) starts at its rows' way in.
      backColumn.current = null;
      if (back.entryId && (!document.activeElement || document.activeElement === document.body))
        (rowAt(back.entryId) ?? findInput.current ?? emptyFocus())?.focus({ preventScroll: true });
      // Then, focus put, the Table view scrolled across as it was, its row's title pinned beside the cell it was left
      // from (#5723), so a wide cell scrolled across to read the rest of it is left so; and that cell brought into view
      // should the sheet have narrowed or its columns changed meanwhile.
      if (tabled && back.view && listRef.current) listRef.current.scrollLeft = back.view.across ?? 0;
      if (tabled && back.entryId) tableApi.current?.show(back.entryId);
    });
    return () => cancelAnimationFrame(raf);
  }, [back]);
  // The Table view picks nothing, however it came to show (remembered, or come back to): a pick it can't show is let go of.
  useEffect(() => {
    if (tabled && picked) setPicked(null);
  }, [tabled, picked]);
  useEffect(() => {
    mainView.tabled = tabled;
    return () => void (mainView.tabled = false);
  }, [tabled]);
  // The view changed (List or Table): the entry it showed or had focus on is brought into the other at once.
  useLayoutEffect(() => {
    const to = carry.current;
    if (!to) return;
    carry.current = null;
    // For a few frames, while the other view draws and measures its rows: the row is put in sight, and kept there.
    let raf = 0;
    let frames = 0;
    const keep = () => {
      const row = tabled ? (tableApi.current?.row(to.id) ?? null) : rowAt(to.id);
      const box = (tabled ? listRef.current : scrollRef.current)?.getBoundingClientRect();
      const over = (tabled ? listRef.current?.querySelector('thead') : toolsRef.current)?.getBoundingClientRect();
      const r = row?.getBoundingClientRect();
      const from = Math.max(box?.top ?? 0, over?.bottom ?? 0);
      if (row && r && box && (frames === 0 || r.top < from - 1 || r.bottom > box.bottom + 1)) row.scrollIntoView({ block: to.at });
      if (++frames < 6) raf = requestAnimationFrame(keep);
    };
    raf = requestAnimationFrame(keep);
    return () => cancelAnimationFrame(raf);
  }, [tabled]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const at = focusAt.current;
    if (at === null || !focused || shownRows.some((r) => r.id === focused)) return;
    // Only while focus fell with the row: never taken from wherever the author has since put it.
    if (document.activeElement && document.activeElement !== document.body) return;
    // The row now in its place, drawn or not, once the list has committed (it is put in the page outside React's
    // effects). The last row gone with it: the find, or once the collection is empty, its first action or its heading.
    const rows = shownRows;
    const raf = requestAnimationFrame(() => {
      focusAt.current = null;
      if (document.activeElement && document.activeElement !== document.body) return;
      const next = rows.length ? rowAt(rows[Math.min(at, rows.length - 1)].id) : (findInput.current ?? emptyFocus());
      next?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [shownRows, focused]);
  // The Table view on screen, with rows to show (an empty collection's start shows none): the sidebar, which lists the
  // same entries, gives it its width while it does (#5308). Let go of with List, and with this list. Only a sidebar
  // showing as the table comes is put away: one hidden then, and shown again later, shows beside the table.
  const wide = tabled && !!state && view.totals.all > 0;
  useLayoutEffect(() => {
    if (!opening || !wide || getState().leftTab !== 'posts') return;
    setState({ entryTableShown: opening });
    // The sidebar hidden some other way meanwhile (its shortcut, a small window giving its room to the right side):
    // nothing is put away any longer, so asking for the sidebar again shows it at once.
    const off = useStore.subscribe((s) => {
      if (s.entryTableShown === opening && s.leftTab !== 'posts') setState({ entryTableShown: null });
    });
    return () => {
      off();
      if (getState().entryTableShown === opening) setState({ entryTableShown: null });
    };
  }, [opening, wide]);
  if (!state) return null;

  const language = state.site.language;
  const dated = isArticleCollection(collection);
  const noun = entryNounLower(collection);
  const plural = pluralNoun(noun);
  // Synced, or connected to a source whose first sync hasn't come in yet: its entries come from there, never added here.
  const fromSource = isReadOnlyCollection(collection) || !!sourceOfCollection(state, id);
  const canNew = canAdd && !fromSource;
  const source = sourceOfCollection(state, id);
  const synced = isReadOnlyCollection(collection);
  const syncingHere = !!syncing && syncing.opening === opening && syncing.collectionId === id;
  const failure = source && syncStatus && Object.hasOwn(syncStatus, source.id) ? syncStatus[source.id].lastFailure : undefined;
  const canSync = !!source && !syncing && !readOnlyProject && role === null;
  const lastSynced = source && syncStatus && Object.hasOwn(syncStatus, source.id) ? syncStatus[source.id].lastSuccessAt : undefined;
  // Why there is no New: the entries come from a source, or this person can only look (a viewer, a project open read-only).
  const lock = synced ? 'Read-only' : !canAdd ? (role !== null ? 'View only' : 'Read-only') : null;
  /** Who may change the Table view's cells in place (lib/entry-table). */
  const access = tableAccess({ role, readOnly: lockedProject, paused, fromSource });
  const hasStatus = view.totals.drafts > 0 || view.totals.scheduled > 0;
  const total = view.totals.all;
  const page = collectionPages(state).get(indexRowId(id));
  const needle = fold(query.trim());
  const words = needle ? [needle] : [];
  const Glyph = dated ? Newspaper : FileText;
  const tabStop = view.rows.some((r) => r.id === focused) ? focused : view.rows[0]?.id;
  /**
   * The sidebar's Content tab is on screen beside this list, live: its actions (Actions, a row's options) act on what is
   * picked and shown here. Hidden, it is held as it last drew (lib/hideable), or was never mounted, so it offers none.
   */
  const sidebarActs = scopesHere;
  /**
   * Entries are picked here to change together (#5910), as the sidebar picked them: in the List, of a collection this
   * person can change, while the sidebar's actions are there to act on them.
   */
  const canPick = sidebarActs && !tabled && !synced && role === null && !readOnlyProject;
  /** The grouping a story's row names it filed under: its categories, or the collection's first grouping. */
  const filingGroup = filterGroups.find((g) => g.id === 'categories') ?? filterGroups[0];
  const filedLabels = (entry: { terms?: Record<string, string[]> }, g: (typeof filterGroups)[number]) => {
    const ids: unknown = entry.terms && Object.hasOwn(entry.terms, g.id) ? entry.terms[g.id] : undefined;
    const labels = Array.isArray(ids) ? g.terms.filter((t) => ids.includes(t.id)).map((t) => t.label) : [];
    return labels.length > 1 ? `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}` : (labels[0] ?? '');
  };
  /** The picked entries the list shows, in its order: what Actions changes. */
  const chosen = canPick && picked ? shownRows.filter((r) => picked.has(r.id)).map((r) => r.id) : [];
  // The pick emptied with focus on what went with it (Actions, Clear selection): back to the row last on, never nowhere.
  if (pickedCount.current > 0 && !chosen.length) refocusList();
  pickedCount.current = chosen.length;
  const pick = (entryId: string, how: 'range' | 'toggle') => {
    if (!canPick) return;
    const shown = shownRows.map((r) => r.id);
    const from = anchor.current && shown.includes(anchor.current) ? anchor.current : null;
    if (how === 'toggle' || !from) anchor.current = entryId;
    setPicked((was) => {
      const next = pickRows(shown, was ?? new Set(), from, entryId, how);
      return next.size ? next : null;
    });
  };
  const pickAll = () => {
    if (!canPick || !shownRows.length) return;
    anchor.current = shownRows[0].id;
    setPicked(new Set(shownRows.map((r) => r.id)));
  };
  const unpick = () => {
    anchor.current = null;
    setPicked(null);
  };
  if (chosen.length) pickedOnce.current = true;
  /** Focus left with nothing (its control went): the row last on, or the list's first, else the find. */
  function refocusList() {
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const at = document.activeElement;
        if (at && at !== document.body && at.isConnected) return;
        const on = listRef.current?.querySelector<HTMLElement>('[role="option"][tabindex="0"]');
        (on ?? findInput.current)?.focus();
      })
    );
  }
  /** After a filter's token goes with its button: on to the token left, else the find, never to nowhere. */
  const refocus = () =>
    requestAnimationFrame(() => (toolsRef.current?.querySelector<HTMLElement>('.entry-list-token') ?? findInput.current)?.focus());
  /** The sidebar's actions for the picked entries, opened under Actions here. */
  const actions = (el: HTMLElement) => contentBulk.current?.menu(el, chosen);
  /**
   * Open an entry as the sidebar does. The list goes once it opens, taking the focused row or find with it: focus goes
   * on to the entry's title, unless it was put somewhere else meanwhile.
   */
  const open = (entryId: string) => {
    const from = document.activeElement;
    // Where the list is scrolled, measured while it is still laid out: the way back shows it so (#5910).
    const view = measure(tabled);
    // Opened from a cell of the Table view (Enter on one only read here): the way back lands on that cell (#5723).
    const column = columnOf(entryId, tabled);
    // The sidebar hidden beside the list: the writer shows its navigator, and the way back hides it again.
    const hid = getState().leftTab === null;
    void openInContent(id, entryId).then((opened) => {
      if (!opened) return;
      mainView.hidSidebar = hid && opening ? { opening, collectionId: id } : null;
      // Opening an entry ends a group pick: the writer works on one.
      setPicked(null);
      if (opening) left = { opening, collectionId: id, entryId, view, sort, shownAs, opened: true, column };
      requestAnimationFrame(() => {
        const now = document.activeElement;
        if (now && now !== document.body && now !== from && now.isConnected) return;
        const s = getState();
        if (s.post?.entryId !== entryId) return;
        // Its title, or where it can't be changed (a synced entry, a read-only project), the way back to this list.
        const title = document.querySelector<HTMLInputElement | HTMLTextAreaElement>('.post-writer:not([hidden]) .post-title-input');
        (title && !title.matches(':disabled')
          ? title
          : document.querySelector<HTMLElement>('.post-writer:not([hidden]) .post-crumbs li:nth-child(2) button')
        )?.focus();
      });
    });
  };
  const noMatch = entryListNoMatch(collection, query, status, view.counts, filedUnderLabel, view.found);
  /** Clear the find; a filter that keeps nothing even unfound goes too, or it would only be a second no-match. */
  const clearFind = () => {
    setQuery('');
    if (view.totals[status] === 0) setStatus('all');
  };
  const recover = () => {
    if (noMatch.action.to === 'all') setStatus('all');
    else if (noMatch.action.to === 'unfile') clearScopeTerms();
    else clearFind();
    findInput.current?.focus();
  };
  const onFindKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(e)) return;
    // Unmodified only: Shift, Option or Cmd with an arrow still selects and moves within the find's words.
    if (
      (e.key === 'ArrowDown' || (e.key === 'Enter' && needle)) &&
      shownRows.length &&
      !e.shiftKey &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey
    ) {
      // Into the list: the first entry found (Enter opens it straight away, as a find's first answer).
      e.preventDefault();
      if (e.key === 'Enter') return open(shownRows[0].id);
      rowAt(shownRows[0].id)?.focus();
    } else if (e.key === 'Escape' && query) {
      e.preventDefault();
      e.stopPropagation();
      clearFind();
    }
  };
  /** Cancel and Escape: the form goes, and focus goes back to the New that opened it. */
  const cancelAdd = () => {
    cancelNewEntry();
    requestAnimationFrame(() => (newRef.current ?? headingRef.current)?.focus());
  };
  // New <entry> opens its form here, under it, ready and focused; pressed again with nothing typed, it puts it away. A
  // title typed is resumed as it is, from the sidebar's form too (lib/new-entry).
  const newButton = (label: string, primary = true) =>
    canNew && (
      <button
        ref={newRef}
        type="button"
        className={`btn${primary ? ' btn-primary' : ''} entry-list-new`}
        aria-expanded={adding}
        aria-controls={adding ? `${uid}-add` : undefined}
        onClick={() => (draft && draft.collectionId === id && !draft.title.trim() && !draft.busy ? cancelAdd() : startNewEntry(id, 'list'))}
      >
        <Plus aria-hidden="true" /> {label}
      </button>
    );
  // What it makes in: never one synced from a source meanwhile, whose form stays to be cancelled with its title in view.
  const target = draft && Object.hasOwn(state.collections, draft.collectionId) ? state.collections[draft.collectionId] : undefined;
  const addForm = draft && (
    <NewEntryForm
      draft={draft}
      target={target}
      shown={collection}
      canDraft={canAdd && takesNewEntry(state, target)}
      place="list"
      id={`${uid}-add`}
      onCancel={cancelAdd}
    />
  );
  // Content mode and writing guests can add entries without being able to change the collection.
  const needsFields = canDesign && emptyNeedsFields(collection, canAdd, fromSource);
  // Import (#3695) into this collection, as the sidebar's empty state offers it: reviewed in its dialog.
  const startImport = async () => {
    const opener = dialogOpener();
    if (opening && (await openSaved()) && openImport({ collectionId: id }, opening, opener)) importedFrom.current = true;
  };
  const sourceName = source?.name;
  const canImportHere = !sidebarAdding && offersEmptyImport(state, collection, { guest: role !== null, readOnlyProject });
  const canConnectHere = !sidebarAdding && canDesign && !source && collection.settings.sourceId === undefined && !!opening;
  // The sidebar's options, without what only its list has (its sort, its full titles) or the table lacks (picking).
  const commands = collectionActions.commands();
  const optionsItems: MenuItem[] = [
    ...commands.main,
    ...(commands.order.length ? [...commands.order, { separator: true } as MenuItem] : []),
    ...commands.terms,
    ...(commands.terms.length && commands.source.length ? [{ separator: true } as MenuItem] : []),
    ...commands.source
  ];
  // Never a separator with nothing under it.
  const lastItem = optionsItems.at(-1);
  if (lastItem && 'separator' in lastItem) optionsItems.pop();
  const optionsLabel = `${collection.settings.name} options`;
  // A failure is old news while a sync is trying again.
  const shownFailure = syncingHere ? undefined : failure;
  const emptyNote = shownFailure
    ? `${synced ? 'The last sync' : 'The first sync'} from ${sourceName ?? 'its source'} ${sourceSyncEnded(shownFailure.code)}. ${SOURCE_SYNC_FAILURES[sourceSyncFailureCode(shownFailure.code)]}`
    : synced && !source
      ? `Synced from a source no longer in the project. Detach it in Collection settings to add ${plural} here.`
      : synced && sourceName
        ? `${sourceName} sent no ${plural} at its last sync; they are added and changed there.`
        : emptyCollectionNote(collection, canAdd, fromSource, sourceName, canDesign);
  // Syncing stays a button through the sync, so focus on it is never dropped; it only says what it is doing. The
  // first sync is an empty collection's one action; over a synced list it is a quiet one at the toolbar's end.
  const syncButton = (primary: boolean) =>
    source &&
    (canSync || syncingHere) && (
      <button
        type="button"
        className={`btn${syncingHere || !primary ? '' : ' btn-primary'}${primary ? '' : ' entry-list-new'}`}
        aria-disabled={!canSync || cooldown > 0 || undefined}
        onClick={() => canSync && !cooldown && void syncSourceNow(id, source.id, source.name)}
      >
        {syncingHere ? <Spinner decorative /> : <RefreshCw aria-hidden="true" />}{' '}
        {syncingHere ? 'Syncing…' : cooldown > 0 ? syncAgainLabel(cooldown) : shownFailure ? 'Try again' : 'Sync now'}
      </button>
    );

  /** ↑/↓ to the entry before or after, Home/End to the list's first or last, over every entry it holds, drawn or not;
   *  up from the first goes back to the find. Focus only: opening is Enter or Space. Modified arrows are left alone. */
  const stepKeys = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) || e.metaKey || e.ctrlKey || e.altKey) return;
    // Shift with ↑/↓ picks on to the entry before or after, from where the picking started (#5910).
    const ranging = e.shiftKey && canPick && (e.key === 'ArrowDown' || e.key === 'ArrowUp');
    if (e.shiftKey && !ranging) return;
    const at = (e.target as HTMLElement).closest<HTMLElement>('[role="option"]')?.dataset.entry;
    const i = at ? view.rows.findIndex((r) => r.id === at) : -1;
    if (i < 0) return;
    if (ranging) {
      const n = e.key === 'ArrowDown' ? Math.min(view.rows.length - 1, i + 1) : Math.max(0, i - 1);
      e.preventDefault();
      if (!anchor.current || !picked?.has(anchor.current)) {
        anchor.current = at!;
        if (n === i) return pick(at!, 'range');
      }
      pick(view.rows[n].id, 'range');
      return rowAt(view.rows[n].id)?.focus();
    }
    if (e.key === 'ArrowUp' && i === 0) {
      e.preventDefault();
      return findInput.current?.focus();
    }
    const n =
      e.key === 'Home' ? 0 : e.key === 'End' ? view.rows.length - 1 : e.key === 'ArrowDown' ? Math.min(view.rows.length - 1, i + 1) : i - 1;
    if (n === i) return;
    e.preventDefault();
    rowAt(view.rows[n].id)?.focus();
  };
  const listBlocks: Array<RowBlock<EntryShape>> = [
    {
      key: 'entries',
      rows: shapes,
      props: {
        id: `${uid}-list`,
        className: `entry-list-rows${pictured ? ' pictured' : ''}${hasStatus ? ' has-status' : ''}${datedRows ? ' has-dates' : ''}${canPick ? ' picking' : ''}`,
        role: 'listbox',
        'aria-multiselectable': canPick || undefined,
        'aria-description': `Enter opens a ${noun}${sidebarActs ? '; Shift+F10 opens its options' : ''}.${canPick ? ' Space picks it to change with others, Shift+Space or Shift+Up or Down picks a range.' : ''}`,
        'aria-label': collection.settings.name,
        onKeyDown: stepKeys
      }
    }
  ];
  /** One entry's row, as the windowed list draws it: what it shows is worked out only for the rows drawn. */
  const drawRow = ({ r, i }: EntryShape) => {
    const entry = Object.hasOwn(collection.entries, r.id) ? collection.entries[r.id] : undefined;
    const pic = entryPicture(state, collection, r.id);
    // Said in words, as one phrase: "By Tess Rhodes in Small spaces" (docs/ui-copy.md, rule 1).
    const byline = dated && entry ? entryByline(state, entry) : '';
    const filed = dated && entry && filingGroup ? filedLabels(entry, filingGroup) : '';
    const credit = byline && filed ? `By ${byline} in ${filed}` : byline ? `By ${byline}` : filed ? `In ${filed}` : '';
    // A hit the credit line shows (an author, a category) is marked there, never said a second time in the excerpt's place.
    const why = credit && words.length && found(credit, words).includes(true) && r.matched !== 'title' ? null : matchLine(r, words);
    const updated = isCalendarDate(entry?.updatedAt) ? entry.updatedAt : null;
    // An article is dated by its publication; a record by when it was last revised, where it says. Only a
    // real calendar day is shown: one written wrong by hand is left out, never a crash. A scheduled entry is dated by
    // when it is released instead (#6009).
    const release = r.scheduled ? formatScheduledTime(r.publishAt, language, true) : '';
    const when = r.scheduled
      ? release
        ? { at: r.publishAt!, text: release, label: '' }
        : null
      : dated && isCalendarDate(r.date)
        ? { at: r.date, text: shortDate(r.date, language, { withYear: true }), label: '' }
        : updated
          ? { at: updated, text: shortDate(updated, language, { withYear: true }), label: 'Updated ' }
          : null;
    const excerpt = dated ? entry?.excerpt?.trim() : undefined;
    // A hit already in the row's own line is marked there, keeping its other facts ("Senior Architect,
    // Civic"); one in a field the line leaves out is said with its field's name.
    const own = dated ? excerpt : summaryOf(r.id)?.text;
    // Marked wherever the words are in it, whatever else matched (the title, too).
    const inOwn = words.length > 0 && !!own && found(own, words).includes(true);
    // Kept to a window round the hit when it sits late in a long line, so the ellipsis never hides it.
    const ownHit = inOwn ? found(own!, words).indexOf(true) : -1;
    const ownFrom = ownHit > 48 ? ownHit - 16 + Math.max(0, own!.slice(ownHit - 16, ownHit).indexOf(' ') + 1) : 0;
    const second = inOwn ? (
      <>
        {ownFrom > 0 && '…'}
        <Marked text={own!.slice(ownFrom)} words={words} />
      </>
    ) : (
      (why?.node ?? own)
    );
    const spoken = r.scheduled
      ? release
        ? `scheduled for ${formatScheduledTime(r.publishAt, language)}`
        : 'scheduled'
      : [r.draft ? 'draft' : 'ready', when && `${when.label.toLowerCase()}${when.text}`].filter(Boolean).join(', ');
    // Synced without a picture that would not load (#6238): the collection's note says which and why.
    const flagged = r.missingPicture ? `${spoken}, missing a picture` : spoken;
    // Who wrote it and where it is filed, quiet under its text (#5910): what tells one story from another at a glance.
    const on = canPick && !!picked?.has(r.id);
    return (
      <div
        key={r.id}
        className={`entry-list-row${r.draft ? ' draft' : ''}${on ? ' picked' : ''}${wasOpen === r.id ? ' was-open' : ''}`}
        role="option"
        aria-selected={canPick ? on : false}
        data-entry={r.id}
        data-row={r.id}
        aria-posinset={i + 1}
        aria-setsize={view.rows.length}
        aria-label={`${r.title}, ${flagged}`}
        aria-description={
          [
            (inOwn ? undefined : why?.text) ?? (dated ? excerpt : summaryOf(r.id)?.spoken),
            r.matched === 'route' ? undefined : r.route,
            credit
          ]
            .filter(Boolean)
            .join('. ') || undefined
        }
        tabIndex={r.id === tabStop ? 0 : -1}
        onFocus={() => {
          setFocused(r.id);
          focusAt.current = i;
          // Where it was has been found once the keyboard is elsewhere in the list.
          if (wasOpen && wasOpen !== r.id) setWasOpen(null);
        }}
        onBlur={(e) => {
          // Focus put somewhere else on purpose lets go of the row; a row taken away has nowhere it went.
          if (e.relatedTarget && !listRef.current?.contains(e.relatedTarget)) focusAt.current = null;
        }}
        onContextMenu={(e) => {
          if (!sidebarActs || !contentBulk.current) return;
          e.preventDefault();
          contentBulk.current.rowMenu(r.id, { x: e.clientX, y: e.clientY, row: e.currentTarget }, open, revealNow);
        }}
        aria-keyshortcuts={sidebarActs ? 'Shift+F10' : undefined}
        onClick={(e) => {
          // Its check, or Cmd/Ctrl, picks it (Shift the range to it); anywhere else opens it.
          if (canPick && (e.shiftKey || e.metaKey || e.ctrlKey || (e.target as HTMLElement).closest('.entry-list-pick'))) {
            e.preventDefault();
            return pick(r.id, e.shiftKey ? 'range' : 'toggle');
          }
          open(r.id);
        }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          // Space picks (Shift+Space the range), Enter opens, as a list that picks many has it; Cmd/Ctrl+A picks all.
          // Cmd/Ctrl+Space picks too, as it does in the sidebar: never an open that would end the pick.
          if (canPick && e.key === ' ' && !e.altKey) {
            e.preventDefault();
            pick(r.id, e.shiftKey ? 'range' : 'toggle');
          } else if (sidebarActs && ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu')) {
            e.preventDefault();
            const b = e.currentTarget.getBoundingClientRect();
            contentBulk.current?.rowMenu(r.id, { x: b.left + 48, y: b.bottom, row: e.currentTarget }, open, revealNow);
          } else if (canPick && e.key.toLowerCase() === 'a' && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
            e.preventDefault();
            pickAll();
          } else if (e.key === 'Escape' && chosen.length) {
            e.preventDefault();
            e.stopPropagation();
            unpick();
          } else if (e.key === 'Enter' || e.key === ' ') (e.preventDefault(), open(r.id));
          // Escape leaves the find and keeps this row, now in its place in the whole list.
          else if (e.key === 'Escape' && query) {
            e.preventDefault();
            e.stopPropagation();
            clearFind();
            requestAnimationFrame(() => {
              // Not once focus has moved on (to the find, another row) meanwhile.
              const now = document.activeElement as HTMLElement | null;
              if (now && now !== document.body && now.closest<HTMLElement>('[data-entry]')?.dataset.entry !== r.id) return;
              const row = rowAt(r.id);
              // Rows put back above it would push it out of view: brought back into it.
              row?.scrollIntoView({ block: 'nearest' });
              row?.focus({ preventScroll: true });
            });
          }
        }}
      >
        {canPick && (
          <span className="entry-list-pick" aria-hidden="true">
            <span className="entry-list-check">{on && <Check />}</span>
          </span>
        )}
        <span className={`entry-list-thumb${pic ? ' pictured' : ''}`} aria-hidden="true">
          {pic && pictured ? <Picture a={pic} devUrl={devUrl} lazy fallback={<Glyph />} /> : <Glyph />}
        </span>
        <span className="entry-list-text">
          <span className="entry-list-title">
            <Marked text={r.title} words={words} />
          </span>
          {second && <span className={`entry-list-sub${why && !inOwn ? ' found' : ''}`}>{second}</span>}
          {!second && r.route && <span className="entry-list-sub route">{r.route}</span>}
          {credit && (
            <span className="entry-list-facts">
              <Marked text={credit} words={words} />
            </span>
          )}
          {r.missingPicture && (
            <span className="entry-list-flag" aria-hidden="true">
              <span className="badge amber" data-testid="entry-missing-picture">
                {MISSING_PICTURE}
              </span>
            </span>
          )}
        </span>
        {/* Draft is marked, Ready is not (as the sidebar has it); the row's name says both. Each sits in a
            column of its own, shared by every row, so drafts and dates read down the list. */}
        {(hasStatus || datedRows) && (
          <span className="entry-list-meta">
            {hasStatus && (
              <span className="entry-list-status">
                {r.scheduled ? (
                  // Out of drafts, but left out of the website until its time (#5504).
                  <span className="badge">Scheduled</span>
                ) : (
                  // Ready holds the column's widest word, so rows never shift as a scheduled one scrolls away.
                  <span className={`badge${r.draft ? '' : ' held'}`} aria-hidden={r.draft ? undefined : true}>
                    {r.draft || !view.totals.scheduled ? 'Draft' : 'Scheduled'}
                  </span>
                )}
              </span>
            )}
            {datedRows && (
              <span className="entry-list-when">
                {when && (
                  <time className="entry-list-date" dateTime={when.at}>
                    {when.label}
                    {when.text}
                  </time>
                )}
              </span>
            )}
          </span>
        )}
        <ChevronRight className="entry-list-go" aria-hidden="true" />
      </div>
    );
  };

  return (
    <div
      ref={scrollRef}
      className={`post-scroll entry-list-scroll${scrolled ? ' scrolled' : ''}${tabled && total > 0 ? ' table-view' : ''}`}
      onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)}
    >
      <section className="entry-list" aria-labelledby={`${uid}-title`}>
        <header className="entry-list-head">
          <div className="entry-list-heading">
            <div className="entry-list-name">
              <h2 id={`${uid}-title`} ref={headingRef} tabIndex={-1}>
                {collection.settings.name}
              </h2>
              {lock && <span className="badge">{lock}</span>}
              <SourceStaleBadge
                attached={synced && !!source}
                status={source && syncStatus && Object.hasOwn(syncStatus, source.id) ? syncStatus[source.id] : undefined}
              />
            </div>
            {total > 0 && (
              <p className="entry-list-count">
                {entryListCountLine(collection, view.totals)}
                {fromSource && (
                  <span className="entry-list-source">
                    <span className="sr-only">. </span>
                    {shownFailure ? <AlertTriangle aria-hidden="true" className="failed" /> : <Plug aria-hidden="true" />}
                    <span>
                      {!sourceName ? (
                        'Synced from a source no longer in the project; detach it in Collection settings to edit here'
                      ) : !synced && !shownFailure ? (
                        `Connected to ${sourceName}; its first sync brings its ${plural} in`
                      ) : shownFailure ? (
                        <>
                          {synced ? 'The last sync' : 'The first sync'} from {sourceName} {sourceSyncEnded(shownFailure.code)} on{' '}
                          <SyncTime at={shownFailure.at} />. {SOURCE_SYNC_FAILURES[sourceSyncFailureCode(shownFailure.code)]}
                        </>
                      ) : (
                        <>
                          Synced from {sourceName}
                          {lastSynced && (
                            <>
                              {' '}
                              on <SyncTime at={lastSynced} />
                            </>
                          )}
                          ; change {total === 1 ? 'it' : 'them'} there
                        </>
                      )}
                    </span>
                  </span>
                )}
              </p>
            )}
            {!page && (
              <p className="entry-list-count">
                {hasDetailPages(collection.settings)
                  ? 'Each entry has its own page. There’s no page listing them together.'
                  : 'Other pages can list these entries. They have no pages of their own.'}
              </p>
            )}
          </div>
          {page && (
            <Tooltip label={`View ${page.title} page`} state="Preview the page that lists published entries">
              <button
                type="button"
                className="btn entry-list-view-page"
                aria-label={`View page for ${page.title}`}
                onClick={() => void openCollectionPage(id)}
              >
                <Eye aria-hidden="true" /> View page{' '}
                <bdi dir="ltr" className="ellipsis">
                  {page.route}
                </bdi>
              </button>
            </Tooltip>
          )}
        </header>
        {/* Kept through the empty and listed states, so a change between them is said too. */}
        <p className="sr-only" role="status">
          {entryListAnnouncement(
            collection,
            query,
            status,
            view.counts,
            view.rows.length,
            total,
            narrowed.current,
            filedUnderLabel,
            view.found
          )}
        </p>
        {total === 0 ? (
          <div className="entry-list-empty">
            <span className={`entry-list-empty-ico${shownFailure ? ' failed' : ''}`} aria-hidden="true">
              {shownFailure ? <AlertTriangle /> : fromSource ? <Plug /> : <Glyph />}
            </span>
            <h3>{emptyCollectionTitle(collection)}</h3>
            {emptyNote && <p>{emptyNote}</p>}
            {addForm}
            {/* With no fields yet, Add fields leads, as the note says to; the first entry is then the other way in (#5230). */}
            {needsFields && !adding && (
              <button
                type="button"
                className="btn btn-primary"
                data-testid="entry-list-add-fields"
                onClick={() => void openSaved().then((ok) => ok && setSchema(true))}
              >
                <Settings2 aria-hidden="true" /> Add fields
              </button>
            )}
            {/* Its first action, in the form's place while its own form shows; beside another collection's. */}
            {!adding && newButton(firstEntryLabel(collection), !needsFields)}
            {(canImportHere || canConnectHere) && (
              // A one-time copy and a collection kept in sync, side by side (#5458): an empty collection is the one a
              // source can be connected to, so the choice is offered where it is made.
              <div className="entry-list-empty-ways">
                {canImportHere && (
                  <Tooltip state={importHint(collection)}>
                    <button
                      type="button"
                      className="btn"
                      data-testid="entry-list-import"
                      aria-haspopup="dialog"
                      aria-label={`Import into ${collection.settings.name}…`}
                      onClick={() => void startImport()}
                    >
                      <FileDown aria-hidden="true" /> Import…
                    </button>
                  </Tooltip>
                )}
                {canConnectHere && (
                  <Tooltip state="Keep it in sync with a CMS, sheet, feed or API">
                    <button
                      type="button"
                      className="btn"
                      data-testid="entry-list-connect"
                      aria-haspopup="dialog"
                      onClick={() => void openSaved().then((ok) => ok && opening && openConnect(id, opening))}
                    >
                      <Plug aria-hidden="true" /> {connectLabel(pendingConnect)}
                    </button>
                  </Tooltip>
                )}
              </div>
            )}
            {syncButton(true)}
          </div>
        ) : (
          <>
            <div className="entry-list-tools" ref={toolsRef}>
              <div className={`search entry-list-find${query ? ' has-query' : ''}`}>
                <Search aria-hidden="true" />
                <input
                  ref={findInput}
                  className="input"
                  type="text"
                  placeholder={`Find ${plural}`}
                  aria-label={`Find ${plural} by title, address or fields`}
                  aria-controls={view.rows.length && !tabled ? `${uid}-list` : undefined}
                  value={query}
                  spellCheck={false}
                  // Emptied, its Escape steps back or leaves Content (Editor's key handler).
                  data-escape-exits
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={onFindKey}
                />
                {query && (
                  <Tooltip label="Clear">
                    <button
                      type="button"
                      className="icon-btn sm search-clear"
                      aria-label="Clear find"
                      onClick={() => (clearFind(), findInput.current?.focus())}
                    >
                      <X />
                    </button>
                  </Tooltip>
                )}
              </div>
              {view.showStatus && !scopesHere && (
                <Segmented
                  radio
                  label={`Show ${plural}`}
                  value={status}
                  onChange={setStatus}
                  options={postStatuses(view.totals, status).map((s) => ({
                    value: s.id,
                    name: `${s.label}, ${view.counts[s.id]}`,
                    label: (
                      <span className="entry-list-filter">
                        <span className="seg-label" data-label={s.label}>
                          {s.label}
                        </span>
                        <span className="entry-list-filter-count">{view.counts[s.id]}</span>
                      </span>
                    )
                  }))}
                />
              )}
              {/* With the sidebar's scopes away (put away for the Table view, or hidden), terms are chosen here, one of
                  each grouping. */}
              {!scopesHere &&
                filterGroups.map((g) => (
                  <select
                    key={g.id}
                    className="select entry-list-category"
                    aria-label={`Show ${plural} filed under${filterGroups.length > 1 ? ` ${g.label}` : ''}`}
                    value={filed.find((f) => f.taxonomyId === g.id)?.key ?? ''}
                    data-escape-exits
                    onChange={(e) => setScopeTerm(g.id, groupKeyToFilter(e.target.value)?.termId ?? '')}
                  >
                    <option value="">All {g.label.toLowerCase()}</option>
                    {g.terms.map((t) => (
                      <option key={t.id} value={groupKeyOf(g.id, t.id)}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                ))}
              {/* List or Table, beside New at the toolbar's end in either view, so the switch stays under the pointer. */}
              <div className="entry-list-views">
                {/* Before the switch, at the toolbar's end, so coming to the Table view never moves the switch. */}
                {tabled && optionsItems.length > 0 && (
                  <Tooltip label={optionsLabel}>
                    <button
                      type="button"
                      className="icon-btn md"
                      aria-label={optionsLabel}
                      {...options.triggerProps('options')}
                      data-testid="entry-table-options"
                      onClick={(e) => options.openAt(e.currentTarget, optionsItems, optionsLabel, { end: true })}
                    >
                      <MoreHorizontal />
                    </button>
                  </Tooltip>
                )}
                <Segmented
                  radio
                  label={`Show ${plural} as`}
                  value={shownAs}
                  onChange={showAs}
                  options={ENTRY_VIEWS.map((v) => ({ value: v.value, label: v.label }))}
                />
              </div>
              {newButton(`New ${noun}`)}
              {fromSource && sourceName && <span className="entry-list-found entry-list-where">Edited in {sourceName}</span>}
              {fromSource && syncButton(false)}
              {/* What the list shows and what is picked from it, on a line of its own that is always there, so neither
                  a filter nor the first pick moves a row (#5910). The Table view says it in its own toolbar (status
                  counts, the category menu) and picks nothing: no line, unless the sidebar holds those scopes. */}
              {(!tabled || scopesHere) && (
                <div className="entry-list-summary">
                  {/* How many of the collection are shown, once something narrows it: whole, its heading says. */}
                  {view.filtered && (
                    <span className="entry-list-shown">
                      {view.rows.length} of {total} {total === 1 ? noun : plural}
                    </span>
                  )}
                  {status !== 'all' && (
                    <button
                      type="button"
                      className="entry-list-token"
                      aria-label={`Stop showing only ${statusWord(status).toLowerCase()}`}
                      onClick={() => (setStatus('all'), refocus())}
                    >
                      {statusWord(status)} <X aria-hidden="true" />
                    </button>
                  )}
                  {filed.map((f) => (
                    <button
                      key={f.key}
                      type="button"
                      className="entry-list-token"
                      aria-label={`Stop showing only ${f.label}`}
                      onClick={() => (setScopeTerm(f.taxonomyId, ''), refocus())}
                    >
                      {f.label} <X aria-hidden="true" />
                    </button>
                  ))}
                  {/* Every filter at once, where there are several; the find keeps its words (its own × clears them). */}
                  {filed.length + (status !== 'all' ? 1 : 0) > 1 && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost entry-list-clear"
                      data-scope-clear
                      onClick={() => (setStatus('all'), clearScopeTerms(), refocus())}
                    >
                      Clear filters
                    </button>
                  )}
                  {chosen.length > 0 && (
                    <div className="entry-list-picked" role="group" aria-label={`${chosen.length} selected`}>
                      <span className="entry-list-picked-count">{chosen.length} selected</span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        data-testid="entry-list-bulk-actions"
                        aria-haspopup="menu"
                        onClick={(e) => actions(e.currentTarget)}
                      >
                        Actions <ChevronDown aria-hidden="true" />
                      </button>
                      <Tooltip label="Clear selection">
                        <button type="button" className="icon-btn md" aria-label="Clear selection" onClick={unpick}>
                          <X />
                        </button>
                      </Tooltip>
                    </div>
                  )}
                  {/* The order both lists share; the Table view sorts by its own columns. */}
                  {!tabled && (
                    <label className="entry-list-order">
                      <span className="sr-only">Order {plural}</span>
                      <select className="select sm" value={listSort} onChange={(e) => setContentSort(e.target.value as PostSort)}>
                        {contentSorts(status).map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              )}
            </div>
            <p className="sr-only" role="status">
              {chosen.length ? `${chosen.length} selected` : pickedOnce.current ? 'Selection cleared' : ''}
            </p>
            {addForm}
            {view.rows.length === 0 ? (
              <div className="entry-list-nomatch">
                <Search aria-hidden="true" />
                <p>{noMatch.text}</p>
                <button type="button" className="btn btn-sm" onClick={recover}>
                  {noMatch.action.label}
                </button>
              </div>
            ) : tabled ? (
              <div ref={listRef} className="entry-table-wrap">
                <EntryTable
                  state={state}
                  collection={collection}
                  columns={columns}
                  rows={shownRows}
                  access={access}
                  sort={sort}
                  onSort={setSort}
                  words={words}
                  scroller={listRef}
                  opening={opening ?? ''}
                  noun={noun}
                  onOpen={open}
                  onFocusRow={(entryId, i, column) => {
                    setFocused(entryId);
                    focusAt.current = i;
                    tableCell.current = { entryId, column };
                  }}
                  onUp={() => findInput.current?.focus()}
                  onEscape={() => {
                    if (!query) return false;
                    clearFind();
                    return true;
                  }}
                  initial={carried.current ?? back?.entryId ?? null}
                  initialColumn={carried.current ? null : backColumn.current}
                  api={tableApi}
                />
              </div>
            ) : (
              <div ref={listRef} className="entry-list-window">
                <WindowedRows scroller={scrollRef} blocks={listBlocks} row={drawRow} keep={[tabStop, hold]} api={rowsApi} />
              </div>
            )}
          </>
        )}
      </section>
      {schema && <CollectionSchemaDialog collectionId={id} at="fields" onClose={() => setSchema(false)} />}
      {options.node}
      {collectionActions.dialogs}
    </div>
  );
}
