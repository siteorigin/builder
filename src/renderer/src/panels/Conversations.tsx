import './Conversations.css';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode
} from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  ChevronRight,
  CircleAlert,
  FolderPlus,
  MessagesSquare,
  Pencil,
  Pin,
  PinOff,
  Search,
  SearchX,
  Trash2
} from 'lucide-react';
import type { Conversation, ConversationSummary, RunState } from '@shared/api';
import { cleanTitle, TITLE_MAX } from '@shared/conversations';
import {
  addSection,
  arrange,
  cleanSectionName,
  collapseSection,
  cycleFrom,
  narrowing,
  placeConversation,
  pruneOrganization,
  removeSection,
  renameSection,
  SECTION_NAME_MAX,
  SECTIONS_MAX,
  stepConversation,
  stepSection,
  visibleIds,
  withArchived,
  withPinned,
  type ArrangedGroup,
  type ArrangedRow,
  type ConversationOrganization,
  UNSECTIONED
} from '@shared/conversation-organization';
import { newId } from '@shared/ids';
import {
  api,
  claimNavigation,
  EditsNotSaved,
  errorText,
  getState,
  noteUnread,
  openConversationAfterEdits,
  recoverOpened,
  toast,
  useStore
} from '../store';
import { Modal, Spinner } from '../components/ui';
import { RunBadge } from './chat/RunBadge';
import { Tooltip } from '../components/Tooltip';
import {
  askDeleteConversation,
  conversationEditHeld,
  conversationEditHeldNow,
  flat,
  forgetConversation,
  missingFile,
  renamedConversation,
  shownTitle
} from '../lib/conversation-edits';
import { activityPhrase, cutFromRequest, matchExcerpt, runLabel } from '../lib/conversations';
import { isImeComposing } from '../lib/ime';
import { shortcutLabel } from '../lib/shortcut-keys';
import { plural } from '../lib/storage';
import { fullWhen } from '../lib/when';
import { HistoryNote } from './SavedVersions';
import { lineageNote } from '../lib/branch-tree';
import { familyOf, hasBranches } from '../lib/design-variations';
import { DesignGlance, designSummary } from '../components/DesignGlance';
import { BlockedNote, BlockedStatus, aiRunning } from '../components/BlockedNote';

/** The conversations as main lists them, how the author organized them, and the revision that organization was read at. */
export interface ConversationListing {
  list: ConversationSummary[];
  organization: ConversationOrganization;
  revision: number;
}

/**
 * A row's actions, in the order Left and Right move through them: a conversation's, or a section heading's.
 */
type Col =
  | 'open'
  | 'compare'
  | 'pin'
  | 'archive'
  | 'rename'
  | 'delete'
  | 'fold'
  | 'rename-section'
  | 'section-up'
  | 'section-down'
  | 'remove-section';

/**
 * Saves of the organization, one after another, across every opening of the manager: one closed with a save still
 * under way saves it, and the next is read once it has (afterOrganizing), so it never starts from an older revision.
 */
let organizing: Promise<void> = Promise.resolve();
/** Settles once every save of the organization already asked for has. */
export const afterOrganizing = (): Promise<void> => organizing;

/**
 * What opening a branch does beyond the chat (#5433), said before it is done, in the same words by the conversation
 * manager and the chat title's switcher, either of which opens one.
 */
export const branchCanvasNote = (): string =>
  `Opening a branch or a conversation with branches, here or with ${shortcutLabel('⌃⇥', api.platform)}, puts its design on the canvas.`;

/** Where a dragged conversation would land: in group `group` (null: no section), before conversation `before` (null: at its end). */
interface Drop {
  group: string | null;
  before: string | null;
}

/** No request going: one object, so the store's selector returns the same value each time it is asked. */
const NO_RUNS: Record<string, RunState> = {};
/** What Rename starts from: a cut title without its ellipsis, so text added to it reads on. */
const startName = (c: ConversationSummary) => (cutFromRequest(c) ? c.title.slice(0, -1) : c.title);

/**
 * Earlier conversations, managed (issue 235, #4546): find one by its name or by anything asked in it, open it, name it,
 * pin it, archive it, sort it into sections, or delete just that one. The site and its undo history never change here,
 * and Clear history stays in the menu. `opening` is the opening of the project the list was read from: every change is
 * made in that one or not at all.
 *
 * Each section in the author's order, then the conversations in no section; pinned ones lead each group. The list is
 * one Tab stop: the arrow keys move between rows (Up and Down, keeping the action) and along a row's actions (Left and
 * Right); Alt+Up and Alt+Down move a conversation or a section; Ctrl+Tab and Ctrl+Shift+Tab open the next or previous
 * conversation listed, the manager staying open.
 */
export function ConversationsModal({
  listing,
  opening,
  onOpened,
  onSwitched,
  onCompare,
  onClose,
  opener
}: {
  listing: ConversationListing;
  opening: string;
  /** What focus goes back to as the manager closes: the switcher's title it was chosen under, gone from the screen while the list was read. */
  opener?: HTMLElement | null;
  onOpened: (c: Conversation) => void;
  /**
   * Compare a family of branches in Design Variations (#5433), the manager put away: the conversation opened for it,
   * the one the chat shows when that is of the family, else the family's row Compare was pressed on.
   */
  onCompare?: (c: Conversation) => void;
  /** A conversation opened with Ctrl+Tab: shown behind the manager, which stays open. */
  onSwitched: (c: Conversation) => void;
  onClose: () => void;
}) {
  const [items, setItems] = useState(listing.list);
  const [org, setOrg] = useState(listing.organization);
  const revision = useRef(listing.revision);
  const [query, setQuery] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  // The conversations unread when Unread was turned on: one read since stays listed until the filter changes.
  const [unreadKept, setUnreadKept] = useState<string[]>([]);
  // The conversation being renamed, the name typed so far, and the name it started from.
  const [renaming, setRenaming] = useState<{ id: string; text: string; from: string } | null>(null);
  // The section being named: an existing one, or (null) a new one.
  const [naming, setNaming] = useState<{ id: string | null; text: string } | null>(null);
  // The row and action under way: the manager waits for it, and stays open until it has answered.
  const [busy, setBusy] = useState<{ id: string; what: 'open' | 'compare' | 'rename' | 'delete' } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // What the last move did, said to a screen reader.
  const [moved, setMoved] = useState('');
  // The list's one Tab stop: a row (a conversation, or a section's heading) and one of its actions.
  const [stop, setStop] = useState<{ id: string; col: Col } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const openId = useStore((s) => s.conversation?.id);
  const openFamily = useStore((s) => (s.conversation ? familyOf(s.conversation) : null));
  const unread = useStore((s) => s.chatUnread);
  const readOnly = useStore((s) => s.snapshot?.readOnly?.reason ?? null);
  const runStatus = useStore((s) => s.runStatus);
  // Every request in the project, going or waiting its turn (#5169): each row shows its own thread's.
  const runs = useStore((s) => s.aiRuns ?? NO_RUNS);
  // Renaming and deleting wait for every request, one still waiting its turn too: each saves its thread when it ends.
  const running = !!runStatus || Object.keys(runs).length > 0;
  // Why an action can't be taken now, each said once above the list. Open never waits: a request goes on in its own
  // conversation while another is read (#1125). Renaming and deleting wait for the AI (a request saves its thread when
  // it ends) and for a project that is read-only here. Pinning, archiving and sorting never touch a conversation's own
  // file, so only a read-only project holds them.
  const editBlocked = conversationEditHeld(readOnly, runStatus, runs);
  const orgBlocked = readOnly ? 'this project is read-only here.' : null;
  // Said only when it is the AI that holds them: a read-only project holds them anyway.
  const aiHolds = running && !readOnly;
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const ids = useId();
  const readOnlyNote = `${ids}-read-only`;
  const runningNote = `${ids}-running`;
  const stillOpen = () => getState().snapshot?.workspaceKey === opening;
  // Closed while main read what a delete would lose (#5429): nothing is asked then.
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => void (shown.current = false);
  }, []);
  const alt = api.platform === 'darwin' ? 'Option' : 'Alt';

  // Opened from a menu, the menu holds on to focus until it has gone: the search field takes it then.
  useEffect(() => {
    const t = setTimeout(() => {
      const field = searchRef.current;
      if (field && !field.closest('.modal')?.contains(document.activeElement)) field.focus();
    }, 0);
    return () => clearTimeout(t);
  }, []);

  // The open conversation is in sight from the start, wherever it is listed.
  useEffect(() => {
    const t = requestAnimationFrame(() => listRef.current?.querySelector('li[aria-current="true"]')?.scrollIntoView({ block: 'nearest' }));
    return () => cancelAnimationFrame(t);
  }, []);

  /**
   * Changes to the organization are saved one after another, each at the revision the last one left; one that fails
   * reads the list again, and every change queued behind it is dropped with it.
   */
  const generation = useRef(0);
  // The organization as main last said it was saved: what a failed save goes back to.
  const savedOrg = useRef(listing.organization);
  // A save failed and the organization is being read again: nothing is changed until it has been.
  const recovering = useRef(false);
  /**
   * Change the organization here at once, and save it after every save already asked for. This manager is the only
   * place it changes while it is open (Clear history waits for the manager to close), so what it shows is what it has
   * saved, or is saving. False, changing nothing, while a failed save is still being recovered from.
   */
  const organize = (next: ConversationOrganization): boolean => {
    if (recovering.current) return false;
    const saved = pruneOrganization(
      next,
      items.map((c) => c.id)
    );
    setOrg(saved);
    // Read-only here, a section is still folded or unfolded for a look; nothing is saved.
    if (readOnly) return true;
    const mine = generation.current;
    organizing = organizing.then(async () => {
      if (mine !== generation.current || !stillOpen()) return;
      try {
        const r = await api.ai.organizeConversations(saved, revision.current, opening);
        revision.current = r.revision;
        savedOrg.current = r.organization;
      } catch (err) {
        if (!stillOpen()) return;
        // Every change asked for after it goes with it: each was made on top of this one.
        generation.current++;
        recovering.current = true;
        setError(`That change wasn’t saved. ${errorText(err) || 'Try again.'}`);
        setOrg(savedOrg.current);
        const r = await api.ai.conversations({ design: true }).catch(() => null);
        if (r && stillOpen()) {
          setItems(r.list);
          setOrg(r.organization);
          savedOrg.current = r.organization;
          revision.current = r.revision;
        }
        recovering.current = false;
      }
    });
    return true;
  };

  // A request that ended may have added a conversation, or replies to search: the list is read again, as each one ends
  // whatever else goes on (#5169). The organization is this manager's own, so only the conversations are taken from it.
  const runIds = Object.keys(runs).sort().join(' ');
  const wasRunning = useRef(runIds);
  const listRead = useRef(0);
  // A read still out, which a rename or delete made here since it was asked for overtakes (#5433).
  const reading = useRef(false);
  /** Read the conversations again, each with its design: only the latest read is shown. */
  const readAgain = () => {
    // An older one answering last never puts back what a newer one dropped, or a name or row changed here since.
    const read = ++listRead.current;
    reading.current = true;
    void api.ai.conversations({ design: true }).then(
      (r) => {
        if (!stillOpen() || read !== listRead.current) return;
        reading.current = false;
        setItems(r.list);
        // What main says has something new to read, a request whose end this window never heard included.
        noteUnread(r.list);
      },
      () => void (read === listRead.current && (reading.current = false))
    );
  };
  /** After a rename or delete here: a read still out was asked for before it, so it is asked for again. */
  const changedHere = () => reading.current && readAgain();
  useEffect(() => {
    const now = new Set(runIds ? runIds.split(' ') : []);
    if (wasRunning.current && wasRunning.current.split(' ').some((id) => !now.has(id))) readAgain();
    wasRunning.current = runIds;
  }, [runIds]); // eslint-disable-line react-hooks/exhaustive-deps

  const searching = !!query.trim();
  const filters = { query, unreadOnly, pinnedOnly, showArchived };
  const narrowed = narrowing(filters);
  const groups: ArrangedGroup[] = useMemo(
    () => arrange(items, org, filters, new Set([...Object.keys(unread), ...(unreadOnly ? unreadKept : [])])),
    [items, org, query, unreadOnly, pinnedOnly, showArchived, unread, unreadKept] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const sectioned = org.sections.length > 0;
  // Every group while nothing narrows the list (an empty section is somewhere to drop); only those with a match after.
  const shownGroups = groups.filter((g) => (narrowed ? g.rows.length > 0 : g.id !== null || g.rows.length > 0 || sectioned));
  // The conversations listed now, in order, none from a folded section.
  const rows: Array<ArrangedRow & { index: number }> = shownGroups
    .flatMap((g) => (g.collapsed ? [] : g.rows))
    .map((r, index) => ({ ...r, index }));
  const total = groups.reduce((n, g) => n + g.total, 0);
  const found = groups.reduce((n, g) => n + g.rows.length, 0);
  const archivedCount = showArchived ? 0 : items.filter((c) => org.archived.includes(c.id)).length;
  // Moving by hand waits while the list is narrowed: a drop between the rows shown would land among ones hidden.
  const canMove = !narrowed && !orgBlocked && !busy;
  // The families with branches to compare (#5433), as the whole list has them: a search, a folded section or the
  // archive never takes Compare away from a row still listed.
  const branchedFamilies = useMemo(() => {
    const families = new Map<string, ConversationSummary[]>();
    for (const c of items) families.set(familyOf(c), [...(families.get(familyOf(c)) ?? []), c]);
    return new Set([...families].filter(([, members]) => hasBranches(members)).map(([family]) => family));
  }, [items]);
  const canvasNote = `${ids}-canvas`;

  // The Tab stop stays on a row that is listed: the one last used, else the open conversation, else the first.
  const rowIds = [...shownGroups.flatMap((g) => (g.id ? [g.id] : [])), ...rows.map((r) => r.c.id)];
  const firstStop = shownGroups[0]?.id ? { id: shownGroups[0].id, col: 'fold' as Col } : null;
  // Compare goes from a row whose family has no branches left (#5433): its Tab stop goes back to Open.
  const stopHolds = (st: { id: string; col: Col }) =>
    st.col !== 'compare' || branchedFamilies.has(familyOf(items.find((c) => c.id === st.id) ?? { id: st.id }));
  const tabStop =
    stop && rowIds.includes(stop.id)
      ? stopHolds(stop)
        ? stop
        : { id: stop.id, col: 'open' as Col }
      : rows.some((r) => r.c.id === openId)
        ? { id: openId!, col: 'open' as Col }
        : rows.length
          ? { id: rows[0].c.id, col: 'open' as Col }
          : (firstStop ?? { id: '', col: 'open' as Col });

  // How many there are, said once typing pauses rather than on every key.
  const count = narrowed
    ? found
      ? `Showing ${found} of ${plural(total, 'conversation', 'conversations')}`
      : ''
    : `${plural(total, 'conversation', 'conversations')}${archivedCount ? `, ${archivedCount} archived` : ''}`;
  const noMatch = searching
    ? `No conversation has “${query.trim()}” in its name, requests, replies or changes.`
    : 'No conversation matches these filters.';
  const spoken = narrowed && !found ? noMatch : count;
  const [said, setSaid] = useState(spoken);
  useEffect(() => {
    const t = setTimeout(() => setSaid(spoken), 450);
    return () => clearTimeout(t);
  }, [spoken]);

  /** Focus after a row has gone: the next row's Open, else the last one's, else the search field. */
  const focusRow = (index: number) =>
    requestAnimationFrame(() => {
      const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>('.conversation-open');
      const target = buttons?.length ? buttons[Math.min(index, buttons.length - 1)] : searchRef.current;
      target?.focus();
    });
  /** Back to a row's action once it has moved or redrawn: the search field when it is no longer listed. */
  const focusAction = (id: string, col: Col, scroll = false) =>
    requestAnimationFrame(() => {
      const row = listRef.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`);
      const button =
        row?.querySelector<HTMLButtonElement>(`button[data-col="${col}"]`) ?? row?.querySelector<HTMLButtonElement>('button[data-col]');
      if (scroll) row?.scrollIntoView({ block: 'nearest' });
      (button ?? searchRef.current)?.focus();
    });
  /** Back to a row's Rename button once its name field has gone; the search field when a search no longer shows it. */
  const focusRename = (id: string) => focusAction(id, 'rename');
  /** Back into a row's name field, after a rename that failed: the name typed is kept. */
  const focusField = (id: string) =>
    requestAnimationFrame(() =>
      listRef.current?.querySelector<HTMLInputElement>(`li[data-conversation-id="${CSS.escape(id)}"] .conversation-rename input`)?.focus()
    );
  /** A conversation whose file has gone can't be opened, named or deleted from here: it leaves the list, and says so. */
  const gone = (c: ConversationSummary, what: string) => {
    const index = rows.findIndex((row) => row.c.id === c.id);
    setItems((all) => all.filter((x) => x.id !== c.id));
    if (renaming?.id === c.id) setRenaming(null);
    setError(`“${shownTitle(c)}” couldn’t be ${what}: its saved file is missing, so it’s been taken off this list.`);
    focusRow(index < 0 ? rows.length : index);
  };

  const clearSearch = () => {
    setQuery('');
    searchRef.current?.focus();
  };
  const clearFilters = () => {
    setQuery('');
    setUnreadOnly(false);
    setPinnedOnly(false);
    searchRef.current?.focus();
  };

  /**
   * Open `c` for the chat, the manager waiting until it is ready: for Open (`what` 'open'), or for Compare ('compare',
   * #5433), which then shows its family in Design Variations.
   */
  const open = async (c: ConversationSummary, what: 'open' | 'compare' = 'open') => {
    if (busy) return;
    setBusy({ id: c.id, what });
    setError(null);
    // The manager stays until the conversation is ready, so nothing is typed into, or sent from, the one before it. A move
    // of its own from the press: Ctrl+Tab pressed before it gives way, and a move asked for after it goes instead.
    const claim = claimNavigation(opening);
    const mine = ++cycles.current;
    const r = await openConversationAfterEdits(c.id, () => claim() && mine === cycles.current).then(
      (conv) => ({ ok: true as const, conv }),
      (err: unknown) => ({ ok: false as const, message: errorText(err), refused: err instanceof EditsNotSaved })
    );
    setBusy(null);
    const latest = () => claim() && mine === cycles.current;
    if (!latest()) return;
    if (!r.ok) {
      // The screen goes back to what main last opened, should a move this one overtook have opened it unseen.
      recoverOpened(opening, latest);
      // Refused for an edit that can't be saved, main never heard of it: whatever that edit's problem says, the
      // conversation is still there.
      if (!r.refused && missingFile(r.message)) return gone(c, 'opened');
      const index = rows.findIndex((row) => row.c.id === c.id);
      setError(`“${shownTitle(c)}” couldn’t be ${what === 'compare' ? 'opened to compare' : 'opened'}. ${r.message || 'Try again.'}`);
      // Its button was disabled while loading: focus goes back to it, or to the search field.
      if (what === 'compare' && index >= 0) return focusAction(c.id, 'compare');
      return focusRow(index < 0 ? rows.length : index);
    }
    if (what === 'compare' && onCompare) return onCompare(r.conv);
    onOpened(r.conv);
  };

  /**
   * Compare `c`'s family of branches in Design Variations (#5433), as a move of its own like Open, so a Ctrl+Tab still on
   * its way gives way to it. The family the chat shows is compared as it is, nothing put on the canvas: the conversation
   * main shows once its moves under way are done, should that still be of the family. Another family's conversation is
   * opened first, as Open would (its edits settled, its design put on the canvas).
   */
  const compare = async (c: ConversationSummary) => {
    if (busy || !onCompare) return;
    const shownNow = getState().conversation;
    if (!shownNow || familyOf(shownNow) !== familyOf(c)) return void open(c, 'compare');
    setBusy({ id: c.id, what: 'compare' });
    setError(null);
    const claim = claimNavigation(opening);
    const mine = ++cycles.current;
    const read = await Promise.resolve()
      .then(() => api.ai.shownConversation(opening))
      .then(
        (conv) => ({ conv }),
        (err: unknown) => ({ conv: null, message: errorText(err) })
      );
    const latest = () => claim() && mine === cycles.current;
    // Put away meanwhile: the chat shows what main does, should a Ctrl+Tab this overtook have reached it.
    if (!shown.current) return void (claim() && recoverOpened(opening, claim));
    setBusy(null);
    if (!latest()) return;
    const onScreen = read.conv;
    if (!onScreen) {
      recoverOpened(opening, latest);
      setError(`“${shownTitle(c)}” couldn’t be compared. ${('message' in read && read.message) || 'Try again.'}`);
      return focusAction(c.id, 'compare');
    }
    // Its design is the family's own business on the stage: what the site has is not said again here.
    if (familyOf(onScreen) === familyOf(c)) return onCompare({ ...onScreen, checkout: undefined });
    // Main moved on to another family meanwhile (a Ctrl+Tab that reached it first): this one is opened.
    void open(c, 'compare');
  };

  /**
   * Ctrl+Tab and Ctrl+Shift+Tab: the next or previous conversation listed opens behind the manager, and its row comes
   * into sight with focus. Pressed again before it shows, it goes on from the one asked for; only the latest shows.
   */
  const cursor = useRef<string | null>(null);
  const cycles = useRef(0);
  useEffect(() => {
    if (cursor.current === openId) cursor.current = null;
  }, [openId]);
  const cycle = (delta: 1 | -1) => {
    if (busy) return;
    const from = cursor.current ?? openId;
    const to = cycleFrom(visibleIds(shownGroups), from, delta);
    if (!to || to === from) return;
    const c = items.find((x) => x.id === to)!;
    const mine = ++cycles.current;
    // A move of its own from the press: one asked for after it, here or in the chat once this has closed, goes instead.
    const claim = claimNavigation(opening);
    const latest = () => mine === cycles.current && claim();
    cursor.current = to;
    setStop({ id: to, col: 'open' });
    focusAction(to, 'open', true);
    void openConversationAfterEdits(to, latest).then(
      (conv) => latest() && onSwitched(conv),
      (err: unknown) => {
        // Overtaken by a later press: that one shows.
        if (!latest()) return;
        recoverOpened(opening, latest);
        cursor.current = null;
        const message = errorText(err);
        if (!(err instanceof EditsNotSaved) && missingFile(message)) return gone(c, 'opened');
        setError(`“${shownTitle(c)}” couldn’t be opened. ${message || 'Try again.'}`);
      }
    );
  };

  const cancelRename = () => {
    const id = renaming?.id;
    setRenaming(null);
    setError(null);
    if (id) focusRename(id);
  };

  const rename = async (e: FormEvent) => {
    e.preventDefault();
    if (!renaming || busy || editBlocked) return;
    const { id, text, from } = renaming;
    const before = items.find((c) => c.id === id);
    if (!before) return setRenaming(null);
    const title = cleanTitle(text);
    if (!title) return setError(`A conversation’s name needs some text, up to ${TITLE_MAX} characters.`);
    // Unchanged, from what it was or from what the field started with: nothing to save.
    if (title === before.title || title === cleanTitle(from)) return (setRenaming(null), setError(null), focusRename(id));
    setBusy({ id, what: 'rename' });
    setError(null);
    const r = await api.ai.renameConversation(id, title, opening).then(
      (v) => ({ ok: true as const, title: v.title }),
      (err: unknown) => ({ ok: false as const, message: errorText(err) })
    );
    setBusy(null);
    if (!stillOpen()) return;
    if (!r.ok) {
      if (missingFile(r.message)) return gone(before, 'renamed');
      setError(`“${shownTitle(before)}” couldn’t be renamed. ${r.message || 'Try again.'}`);
      return focusField(id);
    }
    setItems((all) => all.map((c) => (c.id === id ? { ...c, title: r.title, named: true } : c)));
    changedHere();
    setRenaming(null);
    // The conversation on screen shows its new name at once, with whatever messages it has now.
    renamedConversation(id, r.title);
    focusRename(id);
  };

  const remove = async (c: ConversationSummary, index: number) => {
    if (busy || editBlocked) return;
    const yes = await askDeleteConversation(c, items, opening, { still: () => shown.current });
    // Cancelled: the question hands focus back to the Delete button it was asked from.
    if (!yes || !stillOpen()) return;
    // A hold that came while the question was open stops it here: the manager's note, back in view, says why.
    if (conversationEditHeldNow()) return;
    setBusy({ id: c.id, what: 'delete' });
    setError(null);
    const r = await api.ai.deleteConversation(c.id, opening, yes.designKept).then(
      (active) => ({ ok: true as const, active }),
      (err: unknown) => ({ ok: false as const, message: errorText(err) })
    );
    setBusy(null);
    if (!stillOpen()) return;
    if (!r.ok) {
      if (missingFile(r.message)) return gone(c, 'deleted');
      setError(`“${shownTitle(c)}” couldn’t be deleted. ${r.message || 'Try again.'}`);
      return focusAction(c.id, 'delete');
    }
    setItems((all) => all.filter((x) => x.id !== c.id));
    changedHere();
    if (renaming?.id === c.id) setRenaming(null);
    // Its unsent message and images go with it, images still being added included; the one on screen gives way to the
    // conversation main left open.
    forgetConversation(c.id, r.active);
    toast(`Deleted “${shownTitle(c)}”.`, 'info');
    focusRow(index);
  };

  const togglePin = (c: ConversationSummary, pinned: boolean) => {
    if (orgBlocked || !organize(withPinned(org, c.id, !pinned))) return;
    setMoved(pinned ? `Unpinned “${shownTitle(c)}”.` : `Pinned “${shownTitle(c)}” to the top of its section.`);
    focusAction(c.id, 'pin');
  };
  const toggleArchive = (c: ConversationSummary, archived: boolean, index: number) => {
    if (orgBlocked || !organize(withArchived(org, c.id, !archived))) return;
    if (archived) {
      setMoved(`Unarchived “${shownTitle(c)}”.`);
      return focusAction(c.id, 'archive');
    }
    toast(`Archived “${shownTitle(c)}”.${showArchived ? '' : ' Show archived lists it again.'}`, 'info');
    if (showArchived) focusAction(c.id, 'archive');
    else focusRow(index);
  };

  const groupName = (id: string | null) => (id === null ? UNSECTIONED : (org.sections.find((s) => s.id === id)?.name ?? ''));
  /** Say where a conversation went, and keep focus on the action it was moved from. */
  const placed = (next: ConversationOrganization, c: ConversationSummary, to: string | null, col: Col) => {
    // One moved into a folded section unfolds it, so it stays in sight.
    const shown = to && next.sections.find((s) => s.id === to)?.collapsed ? collapseSection(next, to, false) : next;
    if (!organize(shown)) return;
    const order = arrange(items, shown, { showArchived }).find((g) => g.id === to)?.rows ?? [];
    const at = order.findIndex((r) => r.c.id === c.id);
    setMoved(`Moved “${shownTitle(c)}” to ${sectioned ? `${groupName(to)}, ` : ''}${at + 1} of ${order.length}.`);
    setStop({ id: c.id, col });
    focusAction(c.id, col, true);
  };
  const step = (c: ConversationSummary, delta: 1 | -1, col: Col) => {
    if (orgBlocked) return;
    if (narrowed) return setMoved('Clear the search and filters to move a conversation.');
    const hidden = new Set(showArchived ? [] : org.archived);
    const r = stepConversation(org, items, c.id, delta, hidden);
    if (!r && rows.find((x) => x.c.id === c.id)?.depth)
      return setMoved(`It’s already the ${delta < 0 ? 'first' : 'last'} branch listed under the conversation it was forked from.`);
    if (!r) return setMoved(delta < 0 ? 'It’s already at the top.' : 'It’s already at the bottom.');
    placed(r.org, c, r.to, col);
  };
  const stepGroup = (id: string, delta: 1 | -1, col: Col) => {
    if (orgBlocked) return;
    const next = stepSection(org, id, delta);
    if (!next) return setMoved(delta < 0 ? 'It’s already the first section.' : 'It’s already the last section.');
    if (!organize(next)) return;
    setMoved(`Moved the section “${groupName(id)}” ${delta < 0 ? 'up' : 'down'}.`);
    setStop({ id, col });
    focusAction(id, col, true);
  };
  const fold = (g: ArrangedGroup) => {
    if (!g.id) return;
    organize(collapseSection(org, g.id, !g.collapsed));
  };
  const nameSection = (e: FormEvent) => {
    e.preventDefault();
    if (!naming || orgBlocked) return;
    const name = cleanSectionName(naming.text);
    if (!name) return setError(`A section’s name needs some text, up to ${SECTION_NAME_MAX} characters.`);
    setError(null);
    if (naming.id === null) {
      const id = newId('s');
      if (!organize(addSection(org, name, id))) return;
      setNaming(null);
      setMoved(`Added the section “${name}”. Drag conversations into it, or move them with ${alt}+Up and ${alt}+Down.`);
      setStop({ id, col: 'fold' });
      return focusAction(id, 'fold', true);
    }
    const id = naming.id;
    if (name !== groupName(id) && !organize(renameSection(org, id, name))) return;
    setNaming(null);
    focusAction(id, 'rename-section');
  };
  const cancelNaming = () => {
    const id = naming?.id;
    setNaming(null);
    setError(null);
    if (id) focusAction(id, 'rename-section');
  };
  const dropSection = (g: ArrangedGroup) => {
    if (!g.id || orgBlocked) return;
    const index = shownGroups.findIndex((x) => x.id === g.id);
    if (!organize(removeSection(org, g.id))) return;
    toast(`Removed the section “${g.name}”. Its conversations are under Other conversations now.`, 'info');
    const next = shownGroups[index + 1]?.id ?? shownGroups[index - 1]?.id;
    if (next) focusAction(next, 'fold');
    else focusRow(0);
  };

  /** Where a conversation dragged over row `c` of group `g` would land: before it, or before the one after it. */
  const dropAt = (e: DragEvent<HTMLElement>, g: ArrangedGroup, c: ConversationSummary | null): Drop => {
    if (!c) return { group: g.id, before: null };
    const box = e.currentTarget.getBoundingClientRect();
    if (e.clientY < box.top + box.height / 2) return { group: g.id, before: c.id };
    const at = g.rows.findIndex((r) => r.c.id === c.id);
    return { group: g.id, before: g.rows[at + 1]?.c.id ?? null };
  };
  /** Where the drop last checked would land, and whether it holds there (#5173: a branch stays under its parent). */
  const dropChecked = useRef<{ at: Drop; ok: boolean } | null>(null);
  const dragOver = (e: DragEvent<HTMLElement>, g: ArrangedGroup, c: ConversationSummary | null) => {
    if (!dragging || !canMove) return;
    const at = dropAt(e, g, c);
    const last = dropChecked.current;
    const ok =
      last && last.at.group === at.group && last.at.before === at.before
        ? last.ok
        : !!placeConversation(org, items, dragging, at.group, at.before, new Set(showArchived ? [] : org.archived));
    dropChecked.current = { at, ok };
    // Nowhere it would hold shows a line, nor takes the drop.
    if (!ok) return drop && setDrop(null);
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (at.group !== drop?.group || at.before !== drop?.before) setDrop(at);
  };
  const dropped = (e: DragEvent<HTMLElement>, g: ArrangedGroup, c: ConversationSummary | null) => {
    e.preventDefault();
    const id = dragging;
    setDragging(null);
    setDrop(null);
    dropChecked.current = null;
    // A search or filter that began during the drag stops it here.
    if (!id || !canMove) return;
    const at = dropAt(e, g, c);
    // Dropped where it already shows (onto itself, or just above the row after it): hidden archived ones between
    // them stay where they are.
    const shown = g.rows.map((r) => r.c.id);
    const here = shown.indexOf(id);
    if (at.before === id || (here >= 0 && (shown[here + 1] ?? null) === at.before)) return;
    const what = items.find((x) => x.id === id);
    const next = what && placeConversation(org, items, id, at.group, at.before, new Set(showArchived ? [] : org.archived));
    if (what && next) placed(next, what, at.group, 'open');
  };

  /**
   * Escape from a row being renamed (its field, Save or Cancel) cancels the rename, and from a section's name field
   * cancels naming it. Anywhere else it empties a search first, then closes the dialog as usual. Ctrl+Tab and
   * Ctrl+Shift+Tab, anywhere in the manager, open the next or previous conversation listed.
   */
  const cycleKey = useRef<(e: globalThis.KeyboardEvent) => void>(() => {});
  cycleKey.current = (e) => {
    if (e.key !== 'Tab' || !e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    // Anywhere in this dialog, its own Close button included.
    const dialog = searchRef.current?.closest('.modal');
    if (!dialog || !(e.target instanceof Node) || !dialog.contains(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    cycle(e.shiftKey ? -1 : 1);
  };
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => cycleKey.current(e);
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  const bodyKeys = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'Escape' || isImeComposing(e)) return;
    if (renaming && (e.target as HTMLElement).closest('li.renaming')) return (e.preventDefault(), e.stopPropagation(), cancelRename());
    if (naming && (e.target as HTMLElement).closest('.section-naming')) return (e.preventDefault(), e.stopPropagation(), cancelNaming());
    if (!searching) return;
    e.preventDefault();
    e.stopPropagation();
    clearSearch();
  };

  /**
   * The roving Tab stop: Up and Down keep the action, Left and Right move along the row, Home and End reach its ends.
   * Alt+Up and Alt+Down move the conversation, or the section, the row is.
   */
  const listKeys = (e: KeyboardEvent<HTMLDivElement>) => {
    const from = e.target as HTMLElement;
    // A name being typed keeps its own keys.
    if (from.tagName === 'INPUT' || e.metaKey || e.shiftKey) return;
    const row = from.closest<HTMLElement>('[data-row]');
    if (!row || !listRef.current) return;
    const col = from.dataset.col as Col | undefined;
    if (e.altKey) {
      if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || e.ctrlKey || !col) return;
      e.preventDefault();
      const delta = e.key === 'ArrowUp' ? -1 : 1;
      const id = row.dataset.row!;
      if (row.dataset.section) return stepGroup(id, delta, col);
      const c = items.find((x) => x.id === id);
      if (c) step(c, delta, col);
      return;
    }
    // A row being renamed has no actions to land on: the keys pass over it.
    const actions = (r: HTMLElement) => [...r.querySelectorAll<HTMLButtonElement>('button[data-col]')];
    const rowEls = [...listRef.current.querySelectorAll<HTMLElement>('[data-row]')].filter((r) => r === row || actions(r).length);
    const here = actions(row);
    const at = rowEls.indexOf(row);
    const inRow = (r: HTMLElement | undefined) => r && (actions(r).find((b) => b.dataset.col === col) ?? actions(r)[0]);
    let to: HTMLButtonElement | undefined;
    if (e.key === 'ArrowDown') to = inRow(rowEls[at + 1]);
    else if (e.key === 'ArrowUp') to = at === 0 ? undefined : inRow(rowEls[at - 1]);
    else if (e.key === 'ArrowRight') to = here[here.indexOf(from as HTMLButtonElement) + 1];
    else if (e.key === 'ArrowLeft') to = here[here.indexOf(from as HTMLButtonElement) - 1];
    else if (e.key === 'Home') to = e.ctrlKey ? actions(rowEls[0])[0] : here[0];
    else if (e.key === 'End') to = e.ctrlKey ? actions(rowEls.at(-1)!).at(-1) : here.at(-1);
    else return;
    e.preventDefault();
    // Up from the first row goes back to the search field.
    if (e.key === 'ArrowUp' && at === 0) return searchRef.current?.focus();
    to?.focus();
  };

  const tab = (id: string, col: Col) => (tabStop.id === id && tabStop.col === col ? 0 : -1);
  const focused = (id: string, col: Col) => () => setStop({ id, col });
  const editNote = readOnly ? readOnlyNote : running ? runningNote : null;
  // A blocked action is described by the note that says why, as well as by its row.
  const describedBy = (about: string, note: string | null) => (note ? `${about} ${note}` : about);

  // Counted as the name is kept: composed, on one line.
  const nameLength = renaming ? Array.from(flat(renaming.text.normalize('NFC'))).length : 0;
  const tooLong = nameLength > TITLE_MAX;
  const filterButton = (label: string, on: boolean, set: (on: boolean) => void) => (
    <button type="button" className={`btn btn-sm conversation-filter${on ? ' on' : ''}`} aria-pressed={on} onClick={() => set(!on)}>
      {label}
    </button>
  );
  const sectionForm = (id: string | null) =>
    naming && naming.id === id ? (
      <form className="section-naming" onSubmit={nameSection}>
        <input
          className="input"
          aria-label={id === null ? 'Name for the new section' : `Name for the section “${groupName(id)}”`}
          placeholder="Section name"
          autoFocus
          maxLength={SECTION_NAME_MAX * 2}
          value={naming.text}
          onChange={(e) => setNaming((n) => n && { ...n, text: e.target.value })}
          onFocus={(e) => e.currentTarget.select()}
        />
        <button className="btn btn-sm btn-primary" type="submit" disabled={!naming.text.trim()}>
          {id === null ? 'Add section' : 'Save'}
        </button>
        <button className="btn btn-sm btn-ghost" type="button" onClick={cancelNaming}>
          Cancel
        </button>
      </form>
    ) : null;

  /** Whether Compare on `c` shows the family on screen now, with nothing opened first. */
  const comparesHere = (c: ConversationSummary) => openFamily === familyOf(c);
  const compareOpens = 'Opens this conversation, putting its design on the canvas, then compares its family’s branches side by side';

  const renderRow = ({ c, match, index, pinned, archived, depth }: ArrangedRow & { index: number }, g: ArrangedGroup) => {
    const editing = renaming?.id === c.id;
    const current = c.id === openId;
    const first = c.prompts[0] ?? '';
    // A fork's requests start after those it took from its parent (#5433): its own first one tells it from its siblings.
    const fork = !!c.lineage;
    const own = fork ? c.prompts.slice(c.inherited ?? 0) : c.prompts;
    const glance = c.design ? designSummary(c.design) : null;
    // Opening a conversation of a family with branches puts its design on the canvas; Compare shows the family.
    const branched = branchedFamilies.has(familyOf(c));
    // A fork left alone in its family still has a design of its own to put on the canvas.
    const switchesCanvas = branched || fork;
    // A search's match when it is in a request, reply or change; otherwise the first request, when the title doesn't
    // already say all of it. A title cut from that request gives way to the request itself.
    const shown = match && match.in !== 'title' ? matchExcerpt(match) : null;
    const shownKind = match?.in === 'reply' ? 'Reply' : match?.in === 'change' ? 'Change' : null;
    const titleHit = match?.in === 'title' ? match : null;
    const cutFrom = !shown && cutFromRequest(c);
    const name = shownTitle(c);
    const titleText =
      cutFrom && (!titleHit || flat(first).slice(titleHit.start, titleHit.end) === c.title.slice(titleHit.start, titleHit.end))
        ? flat(first)
        : c.title;
    // While it is renamed, the whole request stays in sight to name it by. A fork shows its own first request instead,
    // or says it has none yet.
    const showFirst = !shown && !fork && first && flat(first) !== c.title && (editing || titleText === c.title);
    const ownFirst = !shown && fork && own[0] && (editing || flat(own[0]) !== c.title) ? own[0] : null;
    const noneOwn = !shown && fork && !own.length;
    // The row's controls are described by what tells it apart: its request and when it was last used.
    const about = `${ids}-${index}`;
    const errorId = `${ids}-${index}-error`;
    const thread = Object.values(runs).find((r) => r.conversationId === c.id);
    const run = thread ? runLabel(c.id, thread) : null;
    // A request working or waiting in it, and something new to read, lead the row as the switcher's status does, so a
    // long name cut short never hides them. While it is renamed they go with its other facts, under the name field.
    // They are read first in the Open control's name too, ahead of the title, rather than in a description a screen
    // reader may give last or not at all; the row's other controls are still described by them.
    const isUnread = !!unread[c.id] && !current;
    const status =
      run || isUnread ? (
        <>
          {/* A request in it says so as every branch surface does (RunBadge); something new to read is plain status. */}
          {run && <RunBadge id={c.id} run={thread} data-testid="conversation-run" />}
          {isUnread && (
            <span className="badge" data-testid="conversation-unread">
              Unread
            </span>
          )}
        </>
      ) : null;
    const statusId = `${about}-status`;
    const tells = status && !editing ? `${statusId} ${about}` : about;
    const dropHere = dragging && drop?.group === g.id && drop.before === c.id;
    // Where it sits in its family of branches (#5173): forked from which conversation, and how many were forked from it.
    const family = lineageNote(c, items);
    return (
      <li
        key={c.id}
        aria-current={current ? 'true' : undefined}
        data-conversation-id={c.id}
        data-row={c.id}
        // Listed under the conversation it was forked from (#5173).
        data-depth={depth || undefined}
        style={depth ? ({ '--conversation-depth': Math.min(depth, 4) } as CSSProperties) : undefined}
        className={
          [editing && 'renaming', dragging === c.id && 'dragging', dropHere && 'drop-before'].filter(Boolean).join(' ') || undefined
        }
        draggable={canMove && !editing}
        onDragStart={(e) => {
          if (!canMove) return e.preventDefault();
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', name);
          setDragging(c.id);
        }}
        onDragEnd={() => (setDragging(null), setDrop(null), (dropChecked.current = null))}
        onDragOver={(e) => dragOver(e, g, c)}
        onDrop={(e) => dropped(e, g, c)}
      >
        <span className="grow conversation-text">
          {editing ? (
            <>
              <form id={`${ids}-${index}-form`} className="conversation-rename" onSubmit={(e) => void rename(e)}>
                <input
                  className="input"
                  aria-label={`Name for “${name}”`}
                  aria-invalid={tooLong || undefined}
                  aria-describedby={tooLong ? errorId : undefined}
                  autoFocus
                  value={renaming.text}
                  disabled={busy?.id === c.id}
                  onChange={(e) => setRenaming((r) => r && { ...r, text: e.target.value })}
                  onFocus={(e) => e.currentTarget.select()}
                />
              </form>
              {tooLong && (
                <small id={errorId} className="conversation-error">
                  <CircleAlert aria-hidden="true" /> Up to {TITLE_MAX} characters. This name has {nameLength}.
                </small>
              )}
            </>
          ) : (
            <span className="conversation-title-row">
              {status && (
                <span id={statusId} className="conversation-status">
                  {status}
                </span>
              )}
              {/* A name that matched wraps, so the match is never cut off at the row's end. */}
              <Tooltip label={titleHit ? undefined : titleText}>
                <span className={`conversation-title${titleHit ? '' : ' ellipsis'}`}>
                  {titleHit && titleText.slice(titleHit.start, titleHit.end) === c.title.slice(titleHit.start, titleHit.end) ? (
                    <>
                      {titleText.slice(0, titleHit.start)}
                      <mark>{titleText.slice(titleHit.start, titleHit.end)}</mark>
                      {titleText.slice(titleHit.end)}
                    </>
                  ) : (
                    titleText
                  )}
                </span>
              </Tooltip>
            </span>
          )}
          <span id={about} className="conversation-about">
            {shown ? (
              <span className="conversation-prompt" data-testid="conversation-match">
                {shownKind && <span className="conversation-match-kind">{shownKind}: </span>}
                {shown.before}
                <mark>{shown.hit}</mark>
                {shown.after}
              </span>
            ) : showFirst ? (
              <span className="conversation-prompt">{first}</span>
            ) : ownFirst ? (
              <span className="conversation-prompt" data-testid="conversation-own-prompt">
                {ownFirst}
              </span>
            ) : noneOwn ? (
              <span className="conversation-prompt conversation-no-prompt" data-testid="conversation-own-prompt">
                No requests since it was forked
              </span>
            ) : null}
            <span className="conversation-meta">
              {current && <span className="badge accent">Current</span>}
              {editing && status}
              {pinned && (
                <span className="badge" data-testid="conversation-pinned">
                  Pinned
                </span>
              )}
              {archived && (
                <span className="badge" data-testid="conversation-archived">
                  Archived
                </span>
              )}
              {family.branches > 0 && (
                <span className="badge" data-testid="conversation-branches">
                  {plural(family.branches, 'branch', 'branches')}
                </span>
              )}

              <span>
                {fork ? `${plural(own.length, 'request', 'requests')} since the fork` : plural(c.prompts.length, 'request', 'requests')},
                last active{' '}
                <Tooltip label={fullWhen(c.updatedAt)}>
                  <time dateTime={c.updatedAt}>{activityPhrase(c.updatedAt)}</time>
                </Tooltip>
              </span>
            </span>
            {family.from && (
              <span className="conversation-lineage" data-testid="conversation-lineage">
                {family.from}
              </span>
            )}
            {/* Its design at a glance since the fork (#5433), as the switcher shows it (#5431). */}
            {c.design && glance && <DesignGlance design={c.design} summary={glance} />}
          </span>
        </span>
        <span className="conversation-actions">
          {editing ? (
            <>
              <Tooltip state={editBlocked ? `Can’t save: ${editBlocked}` : undefined}>
                <button
                  className="btn btn-sm btn-primary"
                  type="submit"
                  form={`${ids}-${index}-form`}
                  aria-disabled={!!editBlocked || undefined}
                  aria-describedby={editNote ?? undefined}
                  disabled={!!busy || !renaming.text.trim() || tooLong}
                >
                  {busy?.what === 'rename' && busy.id === c.id ? <Spinner decorative /> : null} Save
                </button>
              </Tooltip>
              <button className="btn btn-sm btn-ghost" type="button" onClick={cancelRename} disabled={busy?.id === c.id}>
                Cancel
              </button>
            </>
          ) : (
            <>
              <button
                className="btn btn-sm conversation-open"
                data-col="open"
                tabIndex={tab(c.id, 'open')}
                onFocus={focused(c.id, 'open')}
                id={`${about}-open`}
                aria-label={`Open “${name}”`}
                // The status, then the button's own words: a label that names the button itself reads its aria-label.
                aria-labelledby={status ? `${statusId} ${about}-open` : undefined}
                aria-describedby={describedBy(about, switchesCanvas ? canvasNote : null)}
                onClick={() => void open(c)}
                disabled={!!busy}
              >
                {busy?.what === 'open' && busy.id === c.id ? <Spinner decorative /> : null} Open
              </button>
              {branched && onCompare && (
                // Its family side by side in Design Variations (#5433): another family's conversation is opened first.
                <Tooltip label={comparesHere(c) ? 'Compare this family’s branches side by side' : compareOpens}>
                  <button
                    className="btn btn-sm conversation-compare"
                    data-col="compare"
                    tabIndex={tab(c.id, 'compare')}
                    onFocus={focused(c.id, 'compare')}
                    aria-label={`Compare the family of “${name}” in Design Variations`}
                    aria-describedby={describedBy(tells, comparesHere(c) ? null : canvasNote)}
                    onClick={() => void compare(c)}
                    disabled={!!busy}
                  >
                    {busy?.what === 'compare' && busy.id === c.id ? <Spinner decorative /> : null} Compare
                  </button>
                </Tooltip>
              )}
              <span className="conversation-tools">
                <Tooltip
                  label={pinned ? 'Unpin' : 'Pin'}
                  state={orgBlocked ? `Can’t ${pinned ? 'unpin' : 'pin'}: ${orgBlocked}` : undefined}
                >
                  <button
                    className="icon-btn conversation-pin"
                    data-col="pin"
                    tabIndex={tab(c.id, 'pin')}
                    onFocus={focused(c.id, 'pin')}
                    aria-label={`${pinned ? 'Unpin' : 'Pin'} “${name}”`}
                    aria-describedby={describedBy(tells, readOnly ? readOnlyNote : null)}
                    aria-disabled={!!orgBlocked || undefined}
                    disabled={!!busy}
                    onClick={() => togglePin(c, pinned)}
                  >
                    {pinned ? <PinOff /> : <Pin />}
                  </button>
                </Tooltip>
                <Tooltip
                  label={archived ? 'Unarchive' : 'Archive'}
                  state={orgBlocked ? `Can’t ${archived ? 'unarchive' : 'archive'}: ${orgBlocked}` : undefined}
                >
                  <button
                    className="icon-btn conversation-archive"
                    data-col="archive"
                    tabIndex={tab(c.id, 'archive')}
                    onFocus={focused(c.id, 'archive')}
                    aria-label={`${archived ? 'Unarchive' : 'Archive'} “${name}”`}
                    aria-describedby={describedBy(tells, readOnly ? readOnlyNote : null)}
                    aria-disabled={!!orgBlocked || undefined}
                    disabled={!!busy}
                    onClick={() => toggleArchive(c, archived, index)}
                  >
                    {archived ? <ArchiveRestore /> : <Archive />}
                  </button>
                </Tooltip>
                <Tooltip label="Rename" state={editBlocked ? `Can’t rename: ${editBlocked}` : undefined}>
                  <button
                    className="icon-btn"
                    data-col="rename"
                    data-rename={c.id}
                    tabIndex={tab(c.id, 'rename')}
                    onFocus={focused(c.id, 'rename')}
                    aria-label={`Rename “${name}”`}
                    aria-describedby={describedBy(tells, editNote)}
                    aria-disabled={!!editBlocked || undefined}
                    disabled={!!busy}
                    onClick={() => {
                      if (editBlocked) return;
                      setError(null);
                      setRenaming({ id: c.id, text: startName(c), from: startName(c) });
                    }}
                  >
                    <Pencil />
                  </button>
                </Tooltip>
                <Tooltip label="Delete" state={editBlocked ? `Can’t delete: ${editBlocked}` : undefined}>
                  <button
                    className="icon-btn conversation-delete"
                    data-col="delete"
                    tabIndex={tab(c.id, 'delete')}
                    onFocus={focused(c.id, 'delete')}
                    aria-label={`Delete “${name}”`}
                    aria-describedby={describedBy(tells, editNote)}
                    aria-disabled={!!editBlocked || undefined}
                    disabled={!!busy}
                    onClick={() => void remove(c, index)}
                  >
                    {busy?.what === 'delete' && busy.id === c.id ? <Spinner decorative /> : <Trash2 />}
                  </button>
                </Tooltip>
              </span>
            </>
          )}
        </span>
      </li>
    );
  };

  /** A section's heading: fold it, name it, move it, or remove it (its conversations stay). */
  const renderHead = (g: ArrangedGroup, at: number) => {
    const headId = `${ids}-group-${g.id ?? 'none'}`;
    if (!g.id)
      return (
        <h3
          className="history-day-head conversation-section-head"
          id={headId}
          onDragOver={(e) => dragOver(e, g, null)}
          onDrop={(e) => dropped(e, g, null)}
        >
          {g.name}
        </h3>
      );
    const id = g.id;
    const count = plural(g.total, 'conversation', 'conversations');
    const sectionTool = (col: Col, label: string, icon: ReactNode, act: () => void, off = false) => (
      <Tooltip label={label} state={orgBlocked ? `Can’t change sections: ${orgBlocked}` : undefined}>
        <button
          type="button"
          className="icon-btn"
          data-col={col}
          tabIndex={tab(id, col)}
          onFocus={focused(id, col)}
          aria-label={`${label}: “${g.name}”`}
          aria-describedby={readOnly ? readOnlyNote : undefined}
          aria-disabled={!!orgBlocked || off || undefined}
          onClick={() => !orgBlocked && !off && act()}
        >
          {icon}
        </button>
      </Tooltip>
    );
    return (
      <h3
        className="history-day-head conversation-section-head"
        id={headId}
        data-row={id}
        data-section="true"
        onDragOver={(e) => dragOver(e, g, null)}
        onDrop={(e) => dropped(e, g, null)}
      >
        {naming?.id === id ? (
          sectionForm(id)
        ) : (
          <>
            <button
              type="button"
              className="conversation-section-fold"
              data-col="fold"
              tabIndex={tab(id, 'fold')}
              onFocus={focused(id, 'fold')}
              aria-expanded={!g.collapsed}
              aria-disabled={narrowed || undefined}
              onClick={() => !narrowed && fold(g)}
            >
              <ChevronRight aria-hidden="true" />
              <span className="ellipsis">{g.name}</span>
              <span className="conversation-section-count">{count}</span>
            </button>
            <span className="conversation-section-tools">
              {sectionTool('rename-section', 'Rename section', <Pencil />, () => (setError(null), setNaming({ id, text: g.name })))}
              {sectionTool('section-up', 'Move section up', <ArrowUp />, () => stepGroup(id, -1, 'section-up'), at === 0)}
              {sectionTool(
                'section-down',
                'Move section down',
                <ArrowDown />,
                () => stepGroup(id, 1, 'section-down'),
                at === org.sections.length - 1
              )}
              {sectionTool('remove-section', 'Remove section', <Trash2 />, () => dropSection(g))}
            </span>
          </>
        )}
      </h3>
    );
  };

  const sectionIndex = (id: string | null) => org.sections.findIndex((s) => s.id === id);
  const allArchived = !narrowed && !rows.length && !sectioned && items.length > 0;
  return (
    <Modal
      title="AI conversations"
      icon={<MessagesSquare />}
      onClose={onClose}
      opener={opener}
      describedBy={[readOnly && readOnlyNote, aiHolds && runningNote].filter(Boolean).join(' ') || undefined}
      busy={!!busy}
      wide
      footer={
        <span className="conversation-body" onKeyDown={bodyKeys}>
          <span className="muted conversation-count" aria-hidden="true">
            {count}
          </span>
          <span className="sr-only" role="status">
            {said}
          </span>
          <span className="sr-only" role="status">
            {moved}
          </span>
          <span className="spacer" />
          <button className="btn" onClick={onClose} disabled={!!busy}>
            Close
          </button>
        </span>
      }
    >
      <div className="conversation-body" data-conversations-manager onKeyDown={bodyKeys}>
        <label className="conversation-search">
          <Search aria-hidden="true" />
          <input
            ref={searchRef}
            className="input"
            type="search"
            aria-label="Find a conversation"
            placeholder="Find by name, request, reply or change"
            data-autofocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              // Down goes into the list, to its Tab stop (the first row's Open when that row is being renamed).
              if (e.key === 'ArrowDown' && !isImeComposing(e) && listRef.current) {
                const target =
                  listRef.current.querySelector<HTMLButtonElement>('button[data-col][tabindex="0"]') ??
                  listRef.current.querySelector<HTMLButtonElement>('button[data-col]');
                if (target) (e.preventDefault(), target.focus());
              }
            }}
          />
        </label>
        <div className="conversation-filters" role="group" aria-label="Filters">
          {filterButton('Unread', unreadOnly, (on) => (setUnreadKept(on ? Object.keys(getState().chatUnread) : []), setUnreadOnly(on)))}
          {filterButton('Pinned', pinnedOnly, setPinnedOnly)}
          {filterButton('Show archived', showArchived, setShowArchived)}
          <span className="spacer" />
          {naming?.id === null && items.length > 0
            ? sectionForm(null)
            : !orgBlocked &&
              items.length > 0 &&
              org.sections.length < SECTIONS_MAX && (
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => (setError(null), setNaming({ id: null, text: '' }))}>
                  <FolderPlus aria-hidden="true" /> New section
                </button>
              )}
        </div>
        {/* Each hold is said as it comes and goes: the AI's often while the manager is open, read-only rarely. */}
        <BlockedStatus
          block={readOnly ? { kind: 'read-only', text: readOnly } : null}
          lifted="You can rename, delete and organize conversations now."
        />
        <BlockedStatus
          block={aiHolds ? { kind: 'ai', text: aiRunning(runStatus, 'rename or delete a conversation') } : null}
          lifted="You can rename or delete a conversation now."
        />
        {readOnly && <BlockedNote block={{ kind: 'read-only', text: readOnly }} id={readOnlyNote} live={false} />}
        {aiHolds && (
          <BlockedNote
            block={{ kind: 'ai', text: aiRunning(runStatus, 'rename or delete a conversation') }}
            id={runningNote}
            live={false}
          />
        )}
        {error && (
          <HistoryNote tone="danger" icon={<CircleAlert aria-hidden="true" />}>
            {error}
          </HistoryNote>
        )}
        {narrowed && found > 0 && !orgBlocked && (
          <p className="muted conversation-moves-off">Clear the search and filters to move conversations.</p>
        )}
        {/* What opening a branch does beyond the chat (#5433), said before it is done, by Open or by Ctrl+Tab. */}
        {(branchedFamilies.size > 0 || items.some((c) => !!c.lineage)) && (
          <p className="muted conversation-canvas-note" id={canvasNote} data-testid="conversation-canvas-note">
            {branchCanvasNote()}
          </p>
        )}
        {!items.length || (narrowed && !found) || allArchived ? (
          <div className="empty-insp conversation-empty">
            {!items.length ? (
              <>
                <MessagesSquare aria-hidden="true" />
                <span>No saved conversations.</span>
              </>
            ) : allArchived ? (
              <>
                <Archive aria-hidden="true" />
                <span>Every conversation here is archived.</span>
                <button type="button" className="link-btn" onClick={() => setShowArchived(true)}>
                  Show archived
                </button>
              </>
            ) : (
              <>
                <SearchX aria-hidden="true" />
                <span>{noMatch}</span>
                <button type="button" className="link-btn" onClick={unreadOnly || pinnedOnly ? clearFilters : clearSearch}>
                  {unreadOnly || pinnedOnly ? 'Clear search and filters' : 'Clear search'}
                </button>
              </>
            )}
          </div>
        ) : (
          <div
            ref={listRef}
            className={`conversation-days${dragging ? ' is-dragging' : ''}`}
            role="group"
            aria-label="Conversations"
            aria-describedby={`${ids}-keys`}
            onKeyDown={listKeys}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null);
            }}
          >
            <span id={`${ids}-keys`} className="sr-only">
              Arrow keys move between conversations, and along a conversation’s actions. {alt} with Up or Down moves a conversation or a
              section one place. Control with Tab opens the next conversation listed.
            </span>
            {shownGroups.map((g) => (
              <section
                key={g.id ?? 'none'}
                className={`history-day conversation-section${g.collapsed ? ' collapsed' : ''}`}
                aria-labelledby={`${ids}-group-${g.id ?? 'none'}`}
              >
                {sectioned && renderHead(g, sectionIndex(g.id))}
                {!g.collapsed && (
                  <ul
                    className={`history-list conversation-list${dragging && drop?.group === g.id && drop.before === null ? ' drop-end' : ''}`}
                    onDragOver={(e) => e.target === e.currentTarget && dragOver(e, g, null)}
                    onDrop={(e) => e.target === e.currentTarget && dropped(e, g, null)}
                  >
                    {g.rows.map((r) =>
                      renderRow(
                        rows.find((x) => x.c.id === r.c.id)!,
                        g
                      )
                    )}
                    {!g.rows.length && (
                      <li
                        className="conversation-section-empty muted"
                        onDragOver={(e) => dragOver(e, g, null)}
                        onDrop={(e) => dropped(e, g, null)}
                      >
                        {g.id
                          ? `No conversations in this section. Drag one here, or move one with ${alt}+Up and ${alt}+Down.`
                          : 'Every conversation is in a section.'}
                      </li>
                    )}
                  </ul>
                )}
              </section>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
