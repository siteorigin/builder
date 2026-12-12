import './EntryList.css';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { AlertTriangle, ChevronRight, Eye, FileDown, FileText, Newspaper, Plug, Plus, RefreshCw, Search, Settings2, X } from 'lucide-react';
import { hasDetailPages } from '@shared/collections';
import type { Collection } from '@shared/types';
import { getState, setState, useStore } from '../store';
import { guestHeld, viewRole } from '../lib/remote-session';
import { isCalendarDate } from '@shared/dates';
import { SOURCE_SYNC_FAILURES, sourceOfCollection, sourceSyncFailureCode } from '@shared/sources';
import { Segmented, Spinner, dialogOpener, useDialogOpen } from '../components/ui';
import { WindowedRows, type RowBlock, type WindowedRowsApi } from '../components/WindowedRows';
import { Tooltip } from '../components/Tooltip';
import { Marked, found, fold, shortDate } from '../components/ListText';
import { Picture } from '../components/AssetPicture';
import { SourceStaleBadge, syncAgainLabel, SyncTime } from './SourceSyncNote';
import { isImeComposing } from '../lib/ime';
import { postStatuses, listedCollection, postSummarizer, type PostRow, type PostStatus, type PostSummary } from '../lib/posts';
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
import { openCollectionPage } from './collection-preview';
import { openImport } from './ImportDialog';
import { entryPicture } from './PostsPanel';
import { NewEntryForm } from './NewEntryForm';
import { CollectionSchemaDialog } from './CollectionSchemaDialog';
import { EntryTable, type EntryTableApi } from './EntryTable';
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

/** An entry as the windowed list lays it out: its row, and its place in the list. */
interface EntryShape {
  key: string;
  kind: string;
  size: string;
  r: PostRow;
  i: number;
}

/**
 * Where the list was when it went: its find and filter, with the entry opened from it, or, when another workspace or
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
  query: string;
  status: PostStatus;
  entryId: string | null;
  view?: { entryId: string | null; top: number; scroll: number };
  /** The Table view's sort (#5202). */
  sort?: EntrySort | null;
  /** List or Table, as it was shown: the way back shows it so again, whether or not the choice could be kept (#5308). */
  shownAs?: EntryView;
} | null = null;
// A covered list's place is for showing it again as it was: an entry opened meanwhile (the command menu, the sidebar, a
// new entry made) is shown by the list starting afresh, never under a find or filter that may leave it out.
useStore.subscribe((s, prev) => {
  if (left?.view && s.post && s.post !== prev.post) left = null;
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
  /** The seconds before its source may be synced from here again (#4558). */
  const cooldown = useSyncCooldown(state ? sourceOfCollection(state, id)?.id : undefined);
  const [back] = useState(() => {
    const b = left && left.opening === opening && left.collectionId === id ? left : null;
    left = null;
    return b;
  });
  const [query, setQuery] = useState(back?.query ?? '');
  const [schema, setSchema] = useState(false);
  const [status, setStatus] = useState<PostStatus>(back?.status ?? 'all');
  // What a jump from a section on the page asks of the collection's list (#3018), its drafts: shown here as in the
  // sidebar, which may be put away for the Table view (#5308). Taken once, as the sidebar takes it.
  const request = useStore((s) => s.contentRequest);
  useEffect(() => {
    if (!request || request.opening !== opening || request.collectionId !== collection.settings.id) return;
    if (getState().contentRequest?.seq === request.seq) setState({ contentRequest: null });
    setQuery('');
    setStatus('drafts');
  }, [request?.seq]); // eslint-disable-line react-hooks/exhaustive-deps
  /** List or Table (#5202), as this collection was last shown here. */
  const projectId = useStore((s) => s.snapshot?.state.manifest.projectId);
  const [shownAs, setShownAs] = useState<EntryView>(() => back?.shownAs ?? rememberedEntryView(projectId, collection.settings.id));
  const showAs = (to: EntryView) => {
    setShownAs(to);
    rememberEntryView(projectId, collection.settings.id, to);
  };
  const tabled = shownAs === 'table';
  /** The Table view's sort: by a column, or the list's own order. */
  const [sort, setSort] = useState<EntrySort | null>(back?.sort ?? null);
  const tableApi = useRef<EntryTableApi | null>(null);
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
  /** The row keyboard focus last sat on, which keeps the list's one tab stop. */
  const [focused, setFocused] = useState<string | null>(back?.entryId ?? null);
  /** The row the list showed first when it went, drawn until it is back in its place. */
  const [hold, setHold] = useState(back?.view?.entryId ?? null);
  /** What the list shows now, for where it is when it goes. */
  const shows = useRef({ opening, id, query, status, focused, sort, tabled, shownAs });
  shows.current = { opening, id, query, status, focused, sort, tabled, shownAs };
  // Covered without an entry opened from it (another workspace, the canvas): where it was is kept for when it shows
  // again. Measured while it is still laid out: the views around it hide after it is gone.
  useLayoutEffect(
    () => () => {
      const { opening, id, query, status, focused, sort, tabled, shownAs } = shows.current;
      if (!opening || (left && left.opening === opening && left.collectionId === id)) return;
      const s = getState();
      if (
        !s.snapshot ||
        s.snapshot.workspaceKey !== opening ||
        s.post ||
        s.contentIndex ||
        listedCollection(s.snapshot.state, s.contentCollection, s.post)?.settings.id !== id
      )
        return;
      // The Table view scrolls in its own sheet, under its headings.
      const box = tabled ? listRef.current : scrollRef.current;
      const list = listRef.current;
      const view = { entryId: null as string | null, top: 0, scroll: box?.scrollTop ?? 0 };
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
      const inList = !!list && list.contains(document.activeElement);
      left = { opening, collectionId: id, query, status, entryId: inList ? focused : null, view, sort, shownAs };
    },
    []
  );
  const collections = state?.collections;
  const authors = state?.authors;
  // Made again once a scheduled entry's time comes (#5504): it leaves Scheduled for Published.
  const scheduleTick = useScheduleTick();
  const view = useMemo(
    () => entryListView(collection, query, status, collections, { authors }),
    [collection, query, status, collections, authors, scheduleTick]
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
    return view.rows.map((r, i): EntryShape => ({
      key: r.id,
      kind: 'entry',
      size: `${lines(r) ? 'two' : 'one'}${r.matched === 'title' ? ':found' : ''}`,
      r,
      i
    }));
  }, [view.rows, collection, summaryOf]);
  // Pictures and dates are the collection's, not the find's: the slots stay as they are however the list is narrowed.
  const pictured = useMemo(
    () => !!state && Object.keys(collection.entries).some((e) => !!entryPicture(state, collection, e)),
    [state, collection]
  );
  const datedRows = useMemo(
    () => Object.values(collection.entries).some((e) => isCalendarDate(isArticleCollection(collection) ? e.publishedAt : e.updatedAt)),
    [collection]
  );
  /** The list is scrolled under its find and filter: a rule then says rows run on underneath, as the sidebar's does. */
  const [scrolled, setScrolled] = useState(false);
  /** A find or filter narrowed the list since it showed: its status region then says when the whole list is back. */
  const narrowed = useRef(false);
  if (view.filtered) narrowed.current = true;
  /** The focused row's place, so a row taken away under keyboard focus (an Undo, a sync, a collaborator) hands it on. */
  const focusAt = useRef<number | null>(null);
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
  // moves on to the find over them. A collection emptied under a find or filter lets go of both, so its next entry
  // is never hidden by one no longer on screen.
  const hadNone = useRef(collection && Object.keys(collection.entries).length === 0);
  useEffect(() => {
    const none = Object.keys(collection.entries).length === 0;
    if (none !== hadNone.current) narrowed.current = true;
    if (none) {
      setQuery('');
      setStatus('all');
    } else if (hadNone.current && (!document.activeElement || document.activeElement === document.body))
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
      setHold(null);
      if (!back.entryId || (document.activeElement && document.activeElement !== document.body)) return;
      (rowAt(back.entryId) ?? findInput.current ?? emptyFocus())?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [back]);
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
   * Open an entry as the sidebar does. The list goes once it opens, taking the focused row or find with it: focus goes
   * on to the entry's title, unless it was put somewhere else meanwhile.
   */
  const open = (entryId: string) => {
    const from = document.activeElement;
    void openInContent(id, entryId).then((opened) => {
      if (!opened) return;
      if (opening) left = { opening, collectionId: id, query, status, entryId, sort, shownAs };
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
  const noMatch = entryListNoMatch(collection, query, status, view.counts);
  /** Clear the find; a filter that keeps nothing even unfound goes too, or it would only be a second no-match. */
  const clearFind = () => {
    setQuery('');
    if (view.totals[status] === 0) setStatus('all');
  };
  const recover = () => {
    if (noMatch.action.to === 'all') setStatus('all');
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
  // A failure is old news while a sync is trying again.
  const shownFailure = syncingHere ? undefined : failure;
  const emptyNote = shownFailure
    ? `${synced ? 'The last sync' : 'The first sync'} from ${sourceName ?? 'its source'} failed. ${SOURCE_SYNC_FAILURES[sourceSyncFailureCode(shownFailure.code)]}`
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
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const at = (e.target as HTMLElement).closest<HTMLElement>('[role="option"]')?.dataset.entry;
    const i = at ? view.rows.findIndex((r) => r.id === at) : -1;
    if (i < 0) return;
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
        className: `entry-list-rows${pictured ? ' pictured' : ''}${hasStatus ? ' has-status' : ''}${datedRows ? ' has-dates' : ''}`,
        role: 'listbox',
        'aria-label': collection.settings.name,
        onKeyDown: stepKeys
      }
    }
  ];
  /** One entry's row, as the windowed list draws it: what it shows is worked out only for the rows drawn. */
  const drawRow = ({ r, i }: EntryShape) => {
    const entry = Object.hasOwn(collection.entries, r.id) ? collection.entries[r.id] : undefined;
    const pic = entryPicture(state, collection, r.id);
    const why = matchLine(r, words);
    const updated = isCalendarDate(entry?.updatedAt) ? entry.updatedAt : null;
    // An article is dated by its publication; a record by when it was last revised, where it says. Only a
    // real calendar day is shown: one written wrong by hand is left out, never a crash.
    const when =
      dated && isCalendarDate(r.date)
        ? { at: r.date, text: shortDate(r.date, language, { withYear: true }), label: '' }
        : updated
          ? { at: updated, text: shortDate(updated, language, { withYear: true }), label: 'Updated ' }
          : null;
    const excerpt = dated ? entry?.excerpt?.trim() : undefined;
    // A hit already in the row's own line is marked there, keeping its other facts ("Senior Architect,
    // Civic"); one in a field the line leaves out is said with its field's name.
    const own = dated ? excerpt : summaryOf(r.id)?.text;
    const inOwn = !!why && !!own && found(own, words).includes(true);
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
    const spoken = [r.draft ? 'draft' : r.scheduled ? 'scheduled' : 'ready', when && `${when.label.toLowerCase()}${when.text}`]
      .filter(Boolean)
      .join(', ');
    return (
      <div
        key={r.id}
        className={`entry-list-row${r.draft ? ' draft' : ''}`}
        role="option"
        aria-selected={false}
        data-entry={r.id}
        data-row={r.id}
        aria-posinset={i + 1}
        aria-setsize={view.rows.length}
        aria-label={`${r.title}, ${spoken}`}
        aria-description={
          [(inOwn ? undefined : why?.text) ?? (dated ? excerpt : summaryOf(r.id)?.spoken), r.matched === 'route' ? undefined : r.route]
            .filter(Boolean)
            .join('. ') || undefined
        }
        tabIndex={r.id === tabStop ? 0 : -1}
        onFocus={() => (setFocused(r.id), (focusAt.current = i))}
        onBlur={(e) => {
          // Focus put somewhere else on purpose lets go of the row; a row taken away has nowhere it went.
          if (e.relatedTarget && !listRef.current?.contains(e.relatedTarget)) focusAt.current = null;
        }}
        onClick={() => open(r.id)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') (e.preventDefault(), open(r.id));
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
        <span className={`entry-list-thumb${pic ? ' pictured' : ''}`} aria-hidden="true">
          {pic && pictured ? <Picture a={pic} devUrl={devUrl} lazy fallback={<Glyph />} /> : <Glyph />}
        </span>
        <span className="entry-list-text">
          <span className="entry-list-title">
            <Marked text={r.title} words={words} />
          </span>
          {second && <span className={`entry-list-sub${why && !inOwn ? ' found' : ''}`}>{second}</span>}
          {!second && r.route && <span className="entry-list-sub route">{r.route}</span>}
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
                  <span className={`badge${r.draft ? '' : ' held'}`} aria-hidden={r.draft ? undefined : true}>
                    Draft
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
                          {synced ? 'The last sync' : 'The first sync'} from {sourceName} failed on <SyncTime at={shownFailure.at} />.{' '}
                          {SOURCE_SYNC_FAILURES[sourceSyncFailureCode(shownFailure.code)]}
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
          {entryListAnnouncement(collection, query, status, view.counts, view.rows.length, total, narrowed.current)}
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
                      onClick={() =>
                        void openSaved().then(
                          (ok) => ok && opening && setState({ modal: { kind: 'source-settings', collectionId: id, opening } })
                        )
                      }
                    >
                      <Plug aria-hidden="true" /> Connect external source…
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
                  aria-controls={view.rows.length ? `${uid}-list` : undefined}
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
              {needle && !view.showStatus && view.rows.length > 0 && (
                <span className="entry-list-found" aria-hidden="true">
                  {view.rows.length} {view.rows.length === 1 ? 'match' : 'matches'}
                </span>
              )}
              {view.showStatus && (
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
              <Segmented
                radio
                label={`Show ${plural} as`}
                value={shownAs}
                onChange={showAs}
                options={ENTRY_VIEWS.map((v) => ({ value: v.value, label: v.label }))}
              />
              {newButton(`New ${noun}`)}
              {fromSource && sourceName && <span className="entry-list-found entry-list-where">Edited in {sourceName}</span>}
              {fromSource && syncButton(false)}
            </div>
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
                  onFocusRow={(entryId, i) => (setFocused(entryId), (focusAt.current = i))}
                  onUp={() => findInput.current?.focus()}
                  onEscape={() => {
                    if (!query) return false;
                    clearFind();
                    return true;
                  }}
                  initial={back?.entryId ?? null}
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
    </div>
  );
}
