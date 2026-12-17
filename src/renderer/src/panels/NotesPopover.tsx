import './NotesPopover.css';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import {
  ChevronRight,
  Circle,
  CircleCheck,
  Copy,
  Ellipsis,
  File,
  ListChecks,
  ListPlus,
  Lock,
  MapPin,
  Pencil,
  Sparkles,
  StickyNote,
  Trash2,
  Users,
  X
} from 'lucide-react';
import { NOTE_TEXT_MAX, normalizeNoteText } from '@shared/live/note-text';
import type { LiveNote } from '@shared/live/notes';
import { VIEWPORT_PRESETS } from '@shared/styles';
import { MAX_TASKS, newTaskId, noteTaskParts, projectTasks, taskFromNote } from '@shared/tasks';
import { projectDisplayName } from '@shared/project-name';
import { applyOps, getState, projectHistory, setState, toast, useStore } from '../store';
import { quietFocus, Tooltip } from '../components/Tooltip';
import { Facts, openDialogs, openMenus, Segmented, TOOLBAR_MOVED, useDialogOpen, useMenu, type MenuItem } from '../components/ui';
import { shownLive } from '../lib/live-host';
import { focusedSurface } from '../lib/history';
import { aiHandoffOffered, guestAiWaits, isRemoteShell, guestEditorShown } from '../lib/remote-session';
import { openSeoChat } from '../lib/actions';
import { refLabel } from '@shared/model';
import { refreshNotes } from '../lib/notes-feed';
import { sectionOf, showProjectTasks } from '../lib/project-tasks';
import { registerUnsent } from '../lib/pending';
import { jumpToCollectionNote } from './collection-preview';
import {
  addNote,
  canClearResolved,
  clearResolvedNotes,
  copyNotesAsText,
  deleteNote,
  editNote,
  jumpToNote,
  noteAge,
  noteElementKey,
  notePlaceLabel,
  notePlaceNow,
  noteRights,
  noteWidthLabel,
  openNotes,
  resolveNote
} from '../lib/notes';
import { noteHandoff } from '@shared/noteHandoff';
import { isImeComposing } from '../lib/ime';
import { commandHeld } from './canvas/shortcut-text';
import { caretToField, ProjectTasks, type TaskDraft } from './ProjectTasks';

const countOf = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export type NotesView = 'tasks' | 'notes';

/**
 * Where a new note pins, as the composer's foot says it: the selected element on its page, the page shown, or the
 * collection's entry the Posts workspace shows (#4035), which has no part of its own to select. `element` is what a
 * choice of the whole page is made against (#4034); with that choice, `wholePage`, the label is the page's.
 */
function useNoteWhere(wholePage: string | null): { label: string; entry: boolean; element: string | null } | null {
  // One read of the place for all, which in a post's preview gone elsewhere walks every entry's address.
  const [label, entry, element] = useStore(
    useShallow((s): [string | null, boolean, string | null] => {
      const place = notePlaceNow(s);
      const st = s.snapshot?.state;
      if (!place || !st) return [null, false, null];
      if (!('pageId' in place)) return [notePlaceLabel(st, place), true, null];
      const page = st.pages[place.pageId]?.title || 'Untitled page';
      const key = noteElementKey(place);
      return [place.target && key !== wholePage ? `${refLabel(st, place.target)} on ${page}` : page, false, key];
    })
  );
  return label === null ? null : { label, entry, element };
}

/** A note being written, kept while the popover is closed and opened again within the same opening of a project. */
export interface NoteDraft {
  text: string;
  sending: boolean;
  /** The selected element it was chosen to pin to the whole page instead of (lib/notes noteElementKey). */
  wholePage: string | null;
  /** Where the send in flight went, which the selection may have left since. */
  sentTo?: string | null;
}

const NO_NOTE: NoteDraft = { text: '', sending: false, wholePage: null };

/**
 * Notes & tasks in the toolbar, right of Redo (#770, #2890, #2962): the shown project's pinned notes and (for the
 * project's host) its private to-do list, a small app of its own that hangs below the toolbar. Tasks and Notes are two
 * views of it; the tasks stand in three lanes (Up next for AI, To do, Done), and those lined up for the AI go to the AI
 * panel's message box together. Its button counts what is open, and says Notes in place of its glyph where the bar has
 * room (`named`, #6809). In a remote shell a guest sees only the host's Notes,
 * never the host's private tasks.
 */
export function NotesControl({ compact = false, named = false }: { compact?: boolean; named?: boolean }) {
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? null);
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const notes = useStore((s) => s.notes);
  const open = useStore((s) => s.notesOpen);
  // A guest's Notes, which have no tasks: also while the author views the editor as a copy editor (#5206).
  const remote = useStore(guestEditorShown);
  const focusRequest = useStore((s) => s.notesFocusRequest);
  const openTaskCount = useStore((s) =>
    guestEditorShown(s) || !s.snapshot ? 0 : projectTasks(s.snapshot.state).filter((t) => !t.done).length
  );
  // The notes an open task was made from (#4040), one a line as its ID, a tab and what it said then: the note and its task
  // are one piece of work, counted once, while the note still says that (#5749). A note's words hold no tab or line break.
  const tasked = useStore((s) =>
    guestEditorShown(s) || !s.snapshot
      ? ''
      : projectTasks(s.snapshot.state)
          .flatMap((t) => (!t.done && t.sourceNoteId !== undefined ? [`${t.sourceNoteId}\t${t.sourceNoteText ?? ''}`] : []))
          .join('\n')
  );
  const trigger = useRef<HTMLButtonElement>(null);
  const returnFocusFrame = useRef<number | null>(null);
  const id = useId();

  // Keep an unsubmitted new task and note across popover close/reopen within the same opening; switching projects resets them.
  const [draftByOpening, setDraftByOpening] = useState<{ opening: string | null; draft: TaskDraft }>({
    opening: null,
    draft: { text: '' }
  });
  const taskDraft = draftByOpening.opening === opening ? draftByOpening.draft : { text: '' };
  const setTaskDraft = useCallback(
    (next: TaskDraft | ((cur: TaskDraft) => TaskDraft)) =>
      setDraftByOpening((prev) => {
        const cur = prev.opening === opening ? prev.draft : { text: '' };
        return { opening, draft: typeof next === 'function' ? next(cur) : next };
      }),
    [opening]
  );
  const [noteByOpening, setNoteByOpening] = useState<{ opening: string | null; draft: NoteDraft }>({
    opening: null,
    draft: NO_NOTE
  });
  const noteDraft = noteByOpening.opening === opening ? noteByOpening.draft : NO_NOTE;
  const setNoteDraft = useCallback(
    (next: Partial<NoteDraft>) =>
      setNoteByOpening((prev) => {
        // A send answered after another project took over leaves the note being written there alone.
        if (prev.opening !== opening && prev.opening === (getState().snapshot?.workspaceKey ?? null)) return prev;
        return { opening, draft: { ...(prev.opening === opening ? prev.draft : NO_NOTE), ...next } };
      }),
    [opening]
  );
  const place = useNoteWhere(noteDraft.wholePage);
  // The whole page is chosen for one note on one element: another selection or page, a window closed with nothing
  // written, or Pin a note… on the canvas goes back to the element (#4034).
  if (
    noteDraft.wholePage !== null &&
    (noteDraft.wholePage !== place?.element ||
      (!open && !noteDraft.text.trim()) ||
      (focusRequest?.element && focusRequest.opening === opening))
  )
    setNoteDraft({ wholePage: null });
  // A note being written when the live session ends is offered back to copy (see registerUnsent), open or closed.
  const where = (noteDraft.sending ? noteDraft.sentTo : place?.label) ?? null;
  const unsent = useRef({ draft: noteDraft, where });
  unsent.current = { draft: noteDraft, where };
  useEffect(
    () =>
      registerUnsent(() =>
        unsent.current.draft.text.trim()
          ? {
              label: unsent.current.where ? `Note on ${unsent.current.where}` : 'Note',
              text: unsent.current.draft.text,
              ...(unsent.current.draft.sending ? { uncertain: true } : {})
            }
          : null
      ),
    []
  );

  // Which view shows: Tasks first for the project's own author, kept as last chosen within the opening; a request to
  // open at the notes or at the tasks (the Command Menu, Publish's tasks and notes lines) shows that view.
  const [viewByOpening, setViewByOpening] = useState<{ opening: string | null; view: NotesView }>({ opening: null, view: 'tasks' });
  let view: NotesView = remote ? 'notes' : viewByOpening.opening === opening ? viewByOpening.view : 'tasks';
  const requested: NotesView | null =
    !remote && focusRequest && focusRequest.opening === opening ? (focusRequest.target === 'notes' ? 'notes' : 'tasks') : null;
  if (requested && requested !== view) {
    view = requested;
    setViewByOpening({ opening, view });
  }
  const setView = useCallback((v: NotesView) => setViewByOpening({ opening, view: v }), [opening]);

  const pendingAddByOpening = useRef<{ opening: string | null; ref: MutableRefObject<boolean> }>({
    opening: null,
    ref: { current: false }
  });
  if (pendingAddByOpening.current.opening !== opening) pendingAddByOpening.current = { opening, ref: { current: false } };
  const writableByOpening = useRef<{ opening: string | null; writable: boolean }>({ opening: null, writable: false });
  if (writableByOpening.current.opening !== opening) writableByOpening.current = { opening, writable: open && !readOnly };
  else if (open && !readOnly) writableByOpening.current.writable = true;

  useEffect(
    () => () => {
      if (returnFocusFrame.current !== null) cancelAnimationFrame(returnFocusFrame.current);
    },
    []
  );

  const dismiss = useCallback((mode: 'none' | 'trigger' | 'destination') => {
    const fromOpening = getState().snapshot?.workspaceKey ?? null;
    setState({ notesOpen: false, notesFocusRequest: null });
    if (mode === 'none') return;
    if (returnFocusFrame.current !== null) cancelAnimationFrame(returnFocusFrame.current);
    returnFocusFrame.current = requestAnimationFrame(() => {
      returnFocusFrame.current = null;
      const s = getState();
      if (s.notesOpen || openDialogs.length || (s.snapshot?.workspaceKey ?? null) !== fromOpening) return;
      if (mode === 'trigger') {
        if (trigger.current) quietFocus(trigger.current);
      } else if (!document.activeElement || document.activeElement === document.body) {
        for (const q of [
          '.post-writer :is(input, textarea, [contenteditable="true"]):not(:disabled)',
          '.canvas[tabindex], .canvas [tabindex]',
          '.toolbar button.toolbar-page',
          '.toolbar button.toolbar-project',
          '.toolbar .toolbar-mark'
        ]) {
          const el = [...document.querySelectorAll<HTMLElement>(q)].find((n) => !n.closest('[inert]'));
          if (el) {
            el.focus();
            if (document.activeElement === el) return;
          }
        }
        trigger.current?.focus();
      }
    });
  }, []);

  // A local project always shows the button (even before notes load or with nothing open) so a first task can be added.
  // In the remote shell it is always there too: opening it asks for the host's notes again.
  if (!remote && !opening) return null;
  const shownNotes = notes && (!opening || notes.opening === opening) ? openNotes(notes.notes) : [];
  const openNoteCount = shownNotes.length;
  // An open note made a task is counted as the task to do it is (#4040); the Notes view still lists and counts it. One
  // rewritten since asks for something its task doesn't, and counts on its own (#5749).
  const taskedTexts = new Map(tasked ? tasked.split('\n').map((line) => line.split('\t', 2) as [string, string]) : []);
  const untaskedNoteCount = remote ? openNoteCount : shownNotes.filter((n) => taskedTexts.get(n.id) !== n.text).length;
  const count = remote ? openNoteCount : untaskedNoteCount + openTaskCount;
  const heading = remote ? 'Notes' : 'Notes & tasks';
  // What is open, in words: "3 tasks to do, 2 notes open"; the button shows the total beside its word or glyph.
  const counts = [
    !remote && openTaskCount > 0 && `${countOf(openTaskCount, 'task')} to do`,
    untaskedNoteCount > 0 && `${countOf(untaskedNoteCount, 'note')} open`
  ]
    .filter(Boolean)
    .join(', ');
  const label = count === 0 ? `${heading}, nothing open` : `${heading}, ${counts}`;
  const Glyph = remote ? StickyNote : ListChecks;
  return (
    <>
      <Tooltip label={heading} state={count === 0 ? 'Nothing open' : counts} shortcut={remote ? undefined : 'addTask'}>
        <button
          ref={trigger}
          type="button"
          className={`icon-btn notes-btn${named ? ' named' : ''}${count > 0 && !compact ? ' counted' : ''}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          aria-label={label}
          onClick={() => {
            if (open) return dismiss('none');
            refreshNotes();
            setState({ notesOpen: true, notesFocusRequest: opening ? { opening, target: view === 'notes' ? 'notes' : 'new-task' } : null });
          }}
        >
          {named ? <span className="notes-word">Notes</span> : <Glyph aria-hidden="true" />}
          {/* The total while there is room; a narrow toolbar keeps the glyph and a dot, the words in the tooltip. */}
          {count > 0 &&
            (compact ? (
              <span className="notes-dot" aria-hidden="true" />
            ) : (
              <span className="notes-count-total" aria-hidden="true">
                {count}
              </span>
            ))}
        </button>
      </Tooltip>
      {open && (
        <NotesPopover
          id={id}
          trigger={trigger}
          dismiss={dismiss}
          view={view}
          onViewChange={setView}
          taskDraft={taskDraft}
          onTaskDraftChange={setTaskDraft}
          noteDraft={noteDraft}
          onNoteDraftChange={setNoteDraft}
          pendingAdd={pendingAddByOpening.current.ref}
          openedWritable={writableByOpening.current.writable}
        />
      )}
    </>
  );
}

function NotesPopover({
  id,
  trigger,
  dismiss,
  view,
  onViewChange,
  taskDraft,
  onTaskDraftChange,
  noteDraft,
  onNoteDraftChange,
  pendingAdd,
  openedWritable
}: {
  id: string;
  trigger: React.RefObject<HTMLButtonElement | null>;
  dismiss: (mode: 'none' | 'trigger' | 'destination') => void;
  view: NotesView;
  onViewChange: (v: NotesView) => void;
  taskDraft: TaskDraft;
  onTaskDraftChange: (next: TaskDraft | ((cur: TaskDraft) => TaskDraft)) => void;
  noteDraft: NoteDraft;
  onNoteDraftChange: (next: Partial<NoteDraft>) => void;
  pendingAdd: MutableRefObject<boolean>;
  openedWritable: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  const openTasks = useStore((s) =>
    guestEditorShown(s) || !s.snapshot ? 0 : projectTasks(s.snapshot.state).filter((t) => !t.done).length
  );
  const projectName = useStore((s) => (s.snapshot ? projectDisplayName(s.snapshot.state) : ''));
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? null);
  const leaving = useStore((s) => s.leaving);
  // A guest's Notes, which have no tasks: also while the author views the editor as a copy editor (#5206). Who sees
  // them is still the session's to say.
  const remote = useStore(guestEditorShown);
  const inSession = useStore(isRemoteShell);
  const notes = useStore((s) => s.notes);
  const state = useStore((s) => s.snapshot?.state);
  const focusRequest = useStore((s) => s.notesFocusRequest);
  // Each read as a value of its own: a selector that made a new object every time would never settle.
  const canAdd = useStore((s) => noteRights(s).add);
  const canManage = useStore((s) => noteRights(s).manage);
  const canClear = useStore(canClearResolved);
  const hosting = useStore((s) => shownLive(s).phase !== 'idle');
  const asking = useDialogOpen();
  const wasAsking = useRef(asking);
  const hadFocus = useRef(false);
  const ownedMenu = `[data-menu-owner="${CSS.escape(id)}"]`;
  const didInitialFocus = useRef(false);
  const blurFrame = useRef<number | null>(null);

  // Flush any active DraftInput inside the popover before unmounting it on outside press, Escape, or Close.
  const closeWithFlush = useCallback(
    (mode: 'none' | 'trigger' | 'destination') => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && box.current?.contains(active)) active.blur();
      dismiss(mode);
    },
    [dismiss]
  );

  // While a modal dialog covers the popover, wait behind the scrim and suspend the editor shortcut hold (as SharePopover
  // does). When the modal closes, pull focus back inside the popover if the modal left it on body or behind the popover.
  useEffect(() => {
    if (asking) {
      wasAsking.current = true;
      openMenus.count--;
      return () => void openMenus.count++;
    }
    if (!wasAsking.current) return;
    wasAsking.current = false;
    const frame = requestAnimationFrame(() => {
      const el = box.current;
      if (!el?.isConnected || openDialogs.length || el.contains(document.activeElement)) return;
      const first = el.querySelector<HTMLElement>('textarea:not(:disabled), input:not(:disabled), button:not(:disabled)') ?? el;
      first.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [asking]);

  // If a DOM update (e.g. Undo moving a task row between lanes) unmounts the focused control without firing blur, keep
  // focus on the popover so Redo and Escape still reach it.
  useLayoutEffect(() => {
    const el = box.current;
    if (!hadFocus.current || !el?.isConnected || openDialogs.length || document.querySelector(ownedMenu)) return;
    if (!document.activeElement || document.activeElement === document.body) el.focus({ preventScroll: true });
  });

  // The editor's own shortcuts stay out of the way while the popover is open, as for a menu.
  useEffect(() => {
    openMenus.count++;
    return () => {
      openMenus.count--;
      if (blurFrame.current !== null) cancelAnimationFrame(blurFrame.current);
    };
  }, []);

  // Place focus on the requested part (the notes' composer, the Tasks tab, or the new-task composer) once any closing
  // modal has detached and the requested view shows.
  useEffect(() => {
    if (asking) return;
    if (focusRequest && opening && focusRequest.opening !== opening) {
      if (getState().notesFocusRequest === focusRequest) setState({ notesFocusRequest: null });
      return;
    }
    const target = remote
      ? focusRequest || !didInitialFocus.current
        ? 'notes'
        : null
      : (focusRequest?.target ?? (didInitialFocus.current ? null : view === 'notes' ? 'notes' : 'new-task'));
    if (!target) return;
    didInitialFocus.current = true;
    const req = focusRequest;
    const reqOpening = opening;
    const applyFocus = (): boolean => {
      const el = box.current;
      if (!el?.isConnected || openDialogs.length) return false;
      if ((getState().snapshot?.workspaceKey ?? null) !== reqOpening) return false;
      if (req && getState().notesFocusRequest !== req) return false;
      const tab = el.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      let next: HTMLElement | null = null;
      // One piece of work followed from the other view: its row, brought into view and washed as an arrival is, and
      // its box (or the note's place) focused.
      if (req?.reveal && (target === 'tasks' || target === 'notes')) {
        const row = el.querySelector<HTMLElement>(
          target === 'tasks' ? `[data-task="${CSS.escape(req.reveal)}"]` : `[data-note="${CSS.escape(req.reveal)}"]`
        );
        if (!row) return false;
        next = row.querySelector<HTMLElement>(target === 'tasks' ? '.task-check' : '.note-resolve, .notes-jump');
        row.scrollIntoView({ block: 'nearest' });
        row.classList.remove('revealed');
        void row.offsetWidth;
        row.classList.add('revealed');
        window.setTimeout(() => row.classList.remove('revealed'), 900);
      } else if (target === 'new-task') next = el.querySelector<HTMLElement>('[data-task-composer]') ?? tab;
      else if (target === 'tasks') next = tab ?? el.querySelector<HTMLElement>('[data-tasks]');
      else {
        const scope = el.querySelector<HTMLElement>('[data-notes-part]') ?? el;
        // A note's button in the open list only: one folded away under Resolved cannot take focus.
        next =
          ['textarea:not(:disabled)', '.notes-list[aria-label="Open notes"] .notes-jump']
            .map((q) => scope.querySelector<HTMLElement>(q))
            .find(Boolean) ??
          tab ??
          el.querySelector<HTMLElement>('.notes-head button:not(:disabled)');
      }
      // The view it asks for shows on the next render: wait for it.
      if (!next) return false;
      next.focus({ preventScroll: true });
      if (document.activeElement !== next) return false;
      if (req && getState().notesFocusRequest === req) setState({ notesFocusRequest: null });
      return true;
    };
    if (applyFocus()) return;
    const frame = requestAnimationFrame(() => {
      if (!applyFocus()) box.current?.focus({ preventScroll: true });
      if (req && getState().notesFocusRequest === req) setState({ notesFocusRequest: null });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRequest, asking, remote, opening, view]);

  // A press anywhere else, or focus going into the preview frame, puts it away; the trigger button toggles it itself,
  // and portalled menus owned by this popover count as part of it.
  useEffect(() => {
    let frameTimer: ReturnType<typeof setTimeout> | null = null;
    const away = (e: PointerEvent) => {
      if (openDialogs.length) return;
      const t = e.target instanceof Node ? e.target : null;
      if (!t || box.current?.contains(t) || trigger.current?.contains(t)) return;
      if (t instanceof Element && (t.closest('.overlay-backdrop') || t.closest(ownedMenu))) return;
      // While a modal child menu of this popover is open, let the first outside press close only the menu.
      if (document.querySelector(ownedMenu)) return;
      closeWithFlush('none');
    };
    const intoFrame = () => {
      if (frameTimer !== null) clearTimeout(frameTimer);
      frameTimer = setTimeout(() => {
        frameTimer = null;
        if (document.activeElement instanceof HTMLIFrameElement) dismiss('none');
      });
    };
    document.addEventListener('pointerdown', away, true);
    window.addEventListener('blur', intoFrame);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      window.removeEventListener('blur', intoFrame);
      if (frameTimer !== null) clearTimeout(frameTimer);
    };
  }, [trigger, dismiss, closeWithFlush, ownedMenu]);

  // Below its button in the toolbar, its right edge with the button's, kept 8px inside the window, as Share's popover
  // hangs from Share: it never covers the toolbar, and its height is what the window leaves below the bar (to a cap).
  // Follows resize and the toolbar wrapping.
  useLayoutEffect(() => {
    const place = () => {
      const el = box.current;
      const a = trigger.current?.getBoundingClientRect();
      if (!el || !a) return;
      const w = el.offsetWidth;
      const left = Math.max(8, Math.min(a.right - w, window.innerWidth - w - 8));
      // Hung 6px under its button, as Share's is, so the window reads as the button's.
      const top = Math.round(a.bottom + 6);
      // A window of a steady size, as an app's is: it never grows and shrinks with a fold or a view.
      const maxHeight = Math.min(540, Math.max(280, window.innerHeight - top - 12));
      setPos((p) => (p && p.left === left && p.top === top && p.maxHeight === maxHeight ? p : { left, top, maxHeight }));
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener(TOOLBAR_MOVED, place);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(place);
      if (box.current) ro.observe(box.current);
      if (trigger.current) ro.observe(trigger.current);
    }
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener(TOOLBAR_MOVED, place);
      ro?.disconnect();
    };
  }, [trigger]);

  const currentNotes = notes && (!opening || notes.opening === opening) ? notes : null;
  const list = currentNotes?.notes ?? [];
  const open = list.filter((n) => !n.resolved);
  const done = list.filter((n) => n.resolved);
  const panel = `${id}-${view}`;
  const where = useNoteWhere(noteDraft.wholePage);
  // Who wrote what is worth a face only once more than one person has written.
  const authors = new Set(list.map((n) => n.authorName)).size > 1;
  /**
   * A list's rows, each run of notes left at one place and width (a review of one page at one size) under one quiet
   * head that says where they are, so that is said once rather than on every note (#5781). The heads hold to the top of
   * the list while their notes scroll under them, each giving way to the next, so a note always has its place in view.
   */
  const noteRows = (items: LiveNote[]) => {
    const where = items.map((n) => {
      const place = state ? notePlaceLabel(state, n) : '';
      const width = n.viewportWidth !== undefined && n.viewportWidth !== VIEWPORT_PRESETS.desktop ? noteWidthLabel(n.viewportWidth) : '';
      return { place, width, key: `${place}\n${width}` };
    });
    return items.flatMap((n, i) => {
      const w = where[i];
      const row = (
        <NoteRow key={n.id} note={n} manage={canManage} showAuthor={authors} portalOwner={id} onJump={() => dismiss('destination')} />
      );
      if (i > 0 && where[i - 1].key === w.key) return [row];
      return [
        <li key={`at-${n.id}`} className="notes-group-head" aria-hidden="true">
          <span className="notes-group-bar">
            <MapPin />
            <Facts>
              <span className="notes-group-place">{w.place}</span>
              {w.width}
            </Facts>
          </span>
        </li>,
        row
      ];
    });
  };
  const notesView = (
    <div className="notes-view" data-notes-part {...(remote ? {} : { role: 'tabpanel', id: panel, 'aria-labelledby': `${panel}-tab` })}>
      {remote && !canAdd && (
        <p className="share-quiet notes-locked">
          {currentNotes?.guestNotes === false ? 'The host has turned off notes from guests.' : 'You can read the notes, but not leave one.'}
        </p>
      )}
      {/* Stays mounted while notes are off, so a draft is kept (and still offered back when the session ends). */}
      <NoteForm locked={!canAdd} draft={noteDraft} onDraftChange={onNoteDraftChange} />
      <div className="notes-scroll">
        {!currentNotes ? (
          <p className="notes-empty-line">Reading the notes…</p>
        ) : open.length === 0 && done.length === 0 ? (
          <div className="notes-empty">
            <span className="notes-empty-tile" aria-hidden="true">
              <MapPin />
            </span>
            <p className="notes-empty-title">
              {remote ? 'No notes yet' : where?.entry ? 'Pin a note to this entry' : 'Pin a note to this page'}
            </p>
            <p>
              {remote
                ? 'Notes the host and guests pin to the site show here.'
                : where
                  ? `Type above and press Enter to pin one to ${where.label}.${where.entry || where.element ? '' : ' To pin to part of the page, select it first.'}`
                  : 'Open a page or entry to pin a note to it.'}
            </p>
          </div>
        ) : (
          <>
            {open.length > 0 ? (
              // The Notes tab already counts what is open, so the card has no head of its own: its rows start at once,
              // under the place they were left at.
              <section className="lane-card notes-card">
                <ul className="notes-list" aria-label="Open notes">
                  {noteRows(open)}
                </ul>
              </section>
            ) : (
              <div className="notes-empty all-done">
                <span className="notes-empty-tile done" aria-hidden="true">
                  <CircleCheck />
                </span>
                <p className="notes-empty-title">Every note is resolved</p>
              </div>
            )}
            {done.length > 0 && (
              <details className="notes-fold">
                <summary>
                  <ChevronRight className="notes-fold-mark" aria-hidden="true" />
                  Resolved <span className="notes-lane-count">{done.length}</span>
                </summary>
                <ul className="notes-list lane-card" aria-label="Resolved notes">
                  {noteRows(done)}
                </ul>
              </details>
            )}
          </>
        )}
      </div>
      <div className="notes-foot">
        <span className="notes-foot-note">
          {hosting || inSession ? <Users aria-hidden="true" /> : <Lock aria-hidden="true" />}
          {inSession
            ? 'Everyone in this session sees these'
            : hosting
              ? 'Guests in this session see notes'
              : 'Only you see notes until you share the project'}
        </span>
        {list.length > 0 && <NotesFootMenu portalOwner={id} canClear={canClear} />}
      </div>
    </div>
  );

  return createPortal(
    <div
      ref={box}
      id={id}
      className={`share-popover notes-popover${asking ? ' behind' : ''}`}
      inert={asking || leaving || undefined}
      role="dialog"
      aria-labelledby={`${id}-title`}
      tabIndex={-1}
      style={pos ? { left: pos.left, top: pos.top, height: pos.maxHeight } : { right: 8, top: 52, opacity: 0 }}
      onFocus={() => (hadFocus.current = true)}
      onBlur={(e) => {
        const to = e.relatedTarget as Node | null;
        // Focus that went nowhere (a row resolved, moved or deleted under it) is put back on the popover only if no
        // task or menu focus recovery claimed it by the next frame.
        if (!to) {
          if (blurFrame.current !== null) cancelAnimationFrame(blurFrame.current);
          blurFrame.current = requestAnimationFrame(() => {
            blurFrame.current = null;
            if (!box.current?.isConnected || openDialogs.length || document.querySelector(ownedMenu)) return;
            if (!box.current.contains(document.activeElement) && document.activeElement === document.body)
              box.current.focus({ preventScroll: true });
          });
          return;
        }
        // Tabbing or clicking away into the editor puts it away, so the editor's shortcuts work again; the trigger and
        // any menu owned by this popover stay part of it.
        if (!e.currentTarget.contains(to)) {
          hadFocus.current = false;
          if (!trigger.current?.contains(to) && !(to instanceof Element && (to.closest('.overlay-backdrop') || to.closest(ownedMenu))))
            dismiss('none');
        }
      }}
      onKeyDown={(e) => {
        if (leaving || e.defaultPrevented || isImeComposing(e)) return;
        if (e.key === 'Escape') {
          if (e.repeat) return;
          e.preventDefault();
          e.stopPropagation();
          closeWithFlush('trigger');
          return;
        }
        // Route project Undo/Redo from non-text controls inside the host popover (where openMenus suppresses Editor's
        // global listener), including when Undo unmounts a row and focus settles on the popover itself.
        if (!remote && !openDialogs.length && !document.querySelector(ownedMenu)) {
          const mod = commandHeld(e);
          const key = e.key.toLowerCase();
          if (mod && !e.altKey && (key === 'z' || key === 'y') && focusedSurface(e.target as HTMLElement) !== 'text') {
            e.preventDefault();
            e.stopPropagation();
            projectHistory(key === 'y' || e.shiftKey ? 'redo' : 'undo', e.repeat);
          }
          // The open shortcut again: from the new-task field it puts the window away; from anywhere else it goes there.
          if (mod && e.shiftKey && !e.altKey && key === 't') {
            e.preventDefault();
            e.stopPropagation();
            if ((e.target as HTMLElement).matches('[data-task-composer]')) closeWithFlush('trigger');
            else showProjectTasks(true);
          }
        }
      }}
    >
      {/* The app's identity: its tile, its name over the project's, its two views (the host's), and Close. How much of
          the list is done is said in words in the Tasks view's status line. */}
      <div className="notes-head">
        <span className="notes-app-tile" aria-hidden="true">
          {remote ? <StickyNote /> : <ListChecks />}
        </span>
        <div className="notes-title">
          <h2 id={`${id}-title`}>{remote ? 'Notes' : 'Notes & tasks'}</h2>
          <Tooltip label={projectName} clipped>
            <p className="notes-subtitle" tabIndex={-1}>
              {projectName}
            </p>
          </Tooltip>
        </div>
        {!remote && (
          <Segmented
            tabs
            label="Notes & tasks views"
            value={view}
            onChange={onViewChange}
            options={[
              {
                value: 'tasks',
                label: <TabLabel text="Tasks" count={openTasks} />,
                name: openTasks ? `Tasks, ${openTasks} to do` : 'Tasks',
                controls: `${id}-tasks`
              },
              {
                value: 'notes',
                label: <TabLabel text="Notes" count={open.length} />,
                name: open.length ? `Notes, ${open.length} open` : 'Notes',
                controls: `${id}-notes`
              }
            ]}
          />
        )}
        <Tooltip label="Close" keys="Esc">
          <button type="button" className="icon-btn sm notes-close" aria-label="Close" onClick={() => closeWithFlush('trigger')}>
            <X />
          </button>
        </Tooltip>
      </div>
      {remote || view === 'notes' ? (
        notesView
      ) : (
        <ProjectTasks
          panelId={panel}
          portalOwner={id}
          onNavigate={() => dismiss('destination')}
          draft={taskDraft}
          onDraftChange={onTaskDraftChange}
          pendingAdd={pendingAdd}
          openedWritable={openedWritable}
        />
      )}
    </div>,
    document.body
  );
}

/**
 * The Notes view’s list options (as the Tasks view’s): copy the notes out as text, and, for those who manage notes in a
 * project not open read-only, clear the resolved ones. A component of its own so that closing its menu never re-renders
 * the window, whose focus recovery would otherwise take the focus the menu is returning.
 */
function NotesFootMenu({ portalOwner, canClear }: { portalOwner: string; canClear: boolean }) {
  const menu = useMenu();
  const asking = useDialogOpen();
  // A modal taking over the window dismisses a portalled menu opened from inside it.
  useEffect(() => {
    if (asking) menu.close();
  }, [asking, menu.close]);
  // Its items are read as it opens, so a menu open when what they depend on changes is put away, not left stale.
  const anyResolved = useStore((s) => (s.notes?.notes ?? []).some((n) => n.resolved));
  const lastItems = useRef({ canClear, anyResolved });
  useEffect(() => {
    if (lastItems.current.canClear === canClear && lastItems.current.anyResolved === anyResolved) return;
    lastItems.current = { canClear, anyResolved };
    menu.close();
  }, [canClear, anyResolved, menu.close]);
  return (
    <>
      <Tooltip label="List options">
        <button
          type="button"
          className="icon-btn sm notes-foot-menu"
          aria-label="Notes list options"
          {...menu.triggerProps('list')}
          onClick={(e) => {
            // Read as it opens: what is resolved, and what this editor may do, decide the items.
            const resolved = (getState().notes?.notes ?? []).some((n) => n.resolved);
            menu.openAt(
              e.currentTarget,
              [
                { label: 'Copy notes as text', icon: <Copy />, onSelect: () => void copyNotesAsText() },
                ...(canClear
                  ? [
                      {
                        label: 'Clear resolved',
                        icon: <Trash2 />,
                        disabled: !resolved,
                        onSelect: () => void clearResolvedNotes()
                      } as MenuItem
                    ]
                  : [])
              ],
              'Notes list options',
              { portalOwner, above: true }
            );
          }}
        >
          <Ellipsis />
        </button>
      </Tooltip>
      {menu.node}
    </>
  );
}

/** A view's name with its count beside it (none at zero), each its own width so choosing a view moves nothing. */
function TabLabel({ text, count }: { text: string; count: number }) {
  return (
    <>
      <span className="seg-label" data-label={text}>
        {text}
      </span>
      {count > 0 && <span className="notes-tab-count">{count}</span>}
    </>
  );
}

/** A note to pin to what is selected now, or to the page shown; with something selected, either (#4034). */
function NoteForm({
  locked,
  draft,
  onDraftChange
}: {
  locked: boolean;
  draft: NoteDraft;
  onDraftChange: (next: Partial<NoteDraft>) => void;
}) {
  const { text, sending, wholePage } = draft;
  const formId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const place = useNoteWhere(wholePage);
  const where = place?.label ?? null;
  const element = place?.element ?? null;
  // A guest pins to the host's pages alone, never to an entry it writes or previews.
  const nowhere = useStore(isRemoteShell) ? 'page' : 'page or entry';
  const length = [...text.normalize('NFC').replace(/\s+/gu, ' ').trim()].length;
  const usable = normalizeNoteText(text) !== null;
  const over = length > NOTE_TEXT_MAX;
  // The count shows once the note nears its limit (as the GOV.UK character count does), so an empty field is not a
  // "0/280"; past it, the count becomes the reason the note can't be pinned yet.
  const near = length >= NOTE_TEXT_MAX * 0.8;
  const send = async () => {
    if (locked || !usable || sending) return;
    onDraftChange({ sending: true, sentTo: where });
    const from = document.activeElement;
    const kept = await addNote(text, wholePage);
    onDraftChange(kept ? { sending: false, text: '', wholePage: null } : { sending: false });
    if (!kept) return;
    // Pinned with the button, which goes with the text: the field takes focus for the next, as after Enter.
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (field.current?.isConnected && (!at || at === document.body || at === from || at === field.current.closest('[role="dialog"]')))
        field.current.focus();
    });
  };
  // Nothing to show while notes are off and nothing was written; a draft stays visible, read-only.
  if (locked && !text) return null;
  const typed = text.trim().length > 0;
  return (
    <form
      className={`notes-composer notes-form${typed ? ' typed' : ''}${over ? ' over' : ''}`}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <div className="notes-composer-box" onMouseDown={caretToField}>
        <textarea
          ref={field}
          className="textarea"
          aria-label="New note"
          aria-describedby={`${formId}-where ${formId}-limit${over ? ` ${formId}-over` : ''}`}
          aria-invalid={over || undefined}
          rows={1}
          value={text}
          // What is typed while a note is being sent would be lost when the field empties for it.
          readOnly={sending || locked}
          placeholder={where ? 'New note' : `Open a ${nowhere} to leave a note on it`}
          disabled={!where}
          onChange={(e) => onDraftChange({ text: e.target.value })}
          onKeyDown={(e) => {
            // Enter pins the note; Shift+Enter is the only line break a note keeps (as a space).
            if (e.key === 'Enter' && !e.shiftKey && !isImeComposing(e)) {
              e.preventDefault();
              void send();
            } else if (e.key === 'Escape' && !isImeComposing(e) && text && !sending && !locked) {
              // As the task composer's: the first Escape takes back what was typed; the next puts the window away.
              e.preventDefault();
              e.stopPropagation();
              onDraftChange({ text: '', wholePage: null });
            }
          }}
        />
        <div className="notes-composer-foot">
          <span id={`${formId}-where`} className="notes-where">
            <MapPin aria-hidden="true" />
            {where ? (
              <Tooltip label={`Pins to ${where}`} clipped>
                <span>
                  Pins to <b>{where}</b>
                </span>
              </Tooltip>
            ) : (
              `No ${nowhere} shown`
            )}
          </span>
          {element && !locked && (
            <button
              type="button"
              className="composer-chip"
              aria-pressed={wholePage === element}
              aria-disabled={sending || undefined}
              // A click leaves the caret where it was, so the note is typed on.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                if (!sending) onDraftChange({ wholePage: wholePage === element ? null : element });
              }}
            >
              <File aria-hidden="true" />
              Whole page
            </button>
          )}
          <span id={`${formId}-limit`} className="sr-only">
            Up to {NOTE_TEXT_MAX} characters.
          </span>
          {over ? (
            <span id={`${formId}-over`} className="notes-composer-count over">
              {length - NOTE_TEXT_MAX} too many
            </span>
          ) : (
            near && (
              <span className="notes-composer-count" aria-hidden="true">
                {NOTE_TEXT_MAX - length} left
              </span>
            )
          )}
          {/* Said once the note nears its limit, not at every keystroke from the first. */}
          <span className="sr-only" aria-live="polite">
            {over ? `${length - NOTE_TEXT_MAX} characters too many` : near ? `${NOTE_TEXT_MAX - length} characters left` : ''}
          </span>
          {!typed && where && !locked && (
            <span className="notes-keys" aria-hidden="true">
              <kbd className="kbd">↵</kbd> pin
            </span>
          )}
          {typed && (
            <button
              type="submit"
              className="btn btn-sm btn-primary notes-composer-submit"
              aria-disabled={locked || !where || !usable || sending ? true : undefined}
              aria-describedby={over ? `${formId}-over` : undefined}
            >
              Pin note
            </button>
          )}
        </div>
      </div>
    </form>
  );
}

/**
 * A host's note's text changed in its row (#4036): held to what a new note's is, saved with Enter or the button,
 * put away with Escape. A refused change is toasted and the note stays as it was, the field kept for another try.
 */
function NoteEditor({
  note,
  edit,
  onChange,
  onDone
}: {
  note: LiveNote;
  edit: { text: string; base: string };
  onChange: (text: string) => void;
  onDone: () => void;
}) {
  const { text, base } = edit;
  const formId = useId();
  const [saving, setSaving] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  // The menu that opened this puts its focus back on its button as it closes: taken once that is done.
  useEffect(() => {
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        field.current?.focus({ preventScroll: true });
        // The whole editor in view, its Save and Cancel too, not only the line the caret is on (#5781).
        field.current?.closest('form')?.scrollIntoView({ block: 'nearest' });
      });
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, []);
  const length = [...text.normalize('NFC').replace(/\s+/gu, ' ').trim()].length;
  const over = length > NOTE_TEXT_MAX;
  const usable = normalizeNoteText(text) !== null;
  const save = async () => {
    if (saving || !usable) return;
    // Unchanged from what it began as is nothing to save (and never puts older words over a note saved since).
    if (normalizeNoteText(text) === normalizeNoteText(base)) return onDone();
    setSaving(true);
    const ok = await editNote(note.id, text);
    setSaving(false);
    if (ok) onDone();
  };
  return (
    <form
      className={`notes-edit notes-form${over ? ' over' : ''}`}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      // From any of its controls; not while an IME is choosing, or a save is on its way (it may still land).
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || isImeComposing(e)) return;
        e.preventDefault();
        e.stopPropagation();
        if (!saving) onDone();
      }}
    >
      <textarea
        className="textarea"
        aria-label="Edit note"
        aria-describedby={`${formId}-limit`}
        aria-invalid={over || !usable || undefined}
        rows={2}
        ref={field}
        value={text}
        readOnly={saving}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !isImeComposing(e)) {
            e.preventDefault();
            void save();
          }
        }}
      />
      <div className="notes-edit-foot">
        <span id={`${formId}-limit`} className={`notes-composer-count${over ? ' over' : ''}`} role={over ? 'alert' : undefined}>
          {over ? `${length - NOTE_TEXT_MAX} too many` : usable ? `${NOTE_TEXT_MAX - length} left` : 'Write something first'}
        </span>
        <button type="button" className="btn btn-sm" disabled={saving} onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="btn btn-sm btn-primary" aria-disabled={!usable || saving ? true : undefined}>
          Save
        </button>
      </div>
    </form>
  );
}

function NoteRow({
  note,
  manage,
  showAuthor,
  portalOwner,
  onJump
}: {
  note: LiveNote;
  manage: boolean;
  showAuthor: boolean;
  portalOwner: string;
  onJump: () => void;
}) {
  const menu = useMenu();
  // The host's to-do list takes a note as a task (#1927): never a guest's, whose session has no list.
  const tasksOpen = useStore((s) => !guestEditorShown(s) && !!s.snapshot && !s.snapshot.readOnly);
  // Made a task once (#4040): its task, done or not, is where the work on it goes on.
  const tasked = useStore((s) => !!s.snapshot && !!taskFromNote(s.snapshot.state, note.id));
  // The open task made from it, which the row names and leads to, so one piece of work is followed across the views
  // (#5781). Only the host's own list, and not in a remote shell, where Tasks is not shown.
  const openTask = useStore((s) => {
    if (guestEditorShown(s) || !s.snapshot) return null;
    const t = taskFromNote(s.snapshot.state, note.id);
    return t && !t.done ? t.id : null;
  });
  const taskable = tasksOpen && !note.resolved && !tasked;
  const aiOn = useStore(aiHandoffOffered);
  const aiBusy = useStore((s) => !!s.runStatus || !!guestAiWaits(s));
  /** Fix with AI (#2000): the AI panel opens on the note's element or page with a request about it, never sent; the
   *  list puts itself away once the request is in the message box. */
  const fixWithAi = () => {
    const s = getState();
    const now = s.notes?.notes.find((n) => n.id === note.id);
    const h = s.snapshot && now ? noteHandoff(s.snapshot.state, now, isRemoteShell(s)) : null;
    if (h) void openSeoChat(h).then((ok) => ok && onJump());
  };
  const place = useStore((s) => (s.snapshot ? notePlaceLabel(s.snapshot.state, note) : ''));
  // Who left it says something only when it wasn't the author reading the list: a guest's note, or any note to a guest.
  const byline = useStore((s) => (isRemoteShell(s) || note.authorRole !== 'host' ? note.authorName : null));
  // A collection's index is no request's place, and an entry is the host's to change (#2186): offered only while there is one to ask about.
  const entryAsk = useStore(
    (s) => note.pageId === undefined && !!s.snapshot && noteHandoff(s.snapshot.state, note, isRemoteShell(s)) !== null
  );
  const [busy, setBusy] = useState(false);
  // The host's own note's text, changed in the row (#4036): never a guest's, which stays as it was written.
  const canEdit = manage && tasksOpen && note.authorRole === 'host';
  const [editing, setEditing] = useState<{ text: string; base: string } | null>(null);
  const rowRef = useRef<HTMLLIElement>(null);
  /**
   * Resolve, open again, or delete; then, if the focus went with the row, put it where the keyboard left off: on this
   * note's box in its new list (or the Resolved fold's summary while that is folded), or after a delete on the next
   * note's box, or the composer. Never taken back from wherever the author went meanwhile.
   */
  const run = async (fn: () => Promise<boolean>, then: 'follow' | 'next') => {
    const li = rowRef.current;
    const box = li?.closest<HTMLElement>('[role="dialog"]') ?? null;
    const near = (li?.nextElementSibling ?? li?.previousElementSibling) as HTMLElement | null;
    const nextId = then === 'next' ? near?.dataset.note : note.id;
    setBusy(true);
    const ok = await fn();
    setBusy(false);
    if (!ok || !box) return;
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (!box.isConnected || (at && at !== document.body && at !== box)) return;
      const check = nextId ? box.querySelector<HTMLElement>(`[data-note="${CSS.escape(nextId)}"] .note-resolve`) : null;
      const folded = check?.closest('details:not([open])');
      (folded?.querySelector<HTMLElement>('summary') ?? check ?? box.querySelector<HTMLElement>('.notes-form textarea'))?.focus();
    });
  };
  /**
   * The note as a task on the to-do list, linked to where the note is and to the note itself (#4040), and left open
   * here: resolving it now would tell a guest their feedback was dealt with before any work was done. Ticking the task
   * off resolves it.
   */
  const makeTask = async (forAi: boolean) => {
    const s = getState();
    const now = s.notes?.notes.find((n) => n.id === note.id) ?? note;
    if (!s.snapshot) return;
    if (taskFromNote(s.snapshot.state, now.id)) return void toast('That note is already a task in Tasks.', 'info');
    if (projectTasks(s.snapshot.state).length >= MAX_TASKS)
      return void toast(`The to-do list holds at most ${MAX_TASKS} tasks. Clear done ones or remove some first.`, 'info');
    const { title, note: rest } = noteTaskParts(now.text);
    // Where the note is pinned, as closely as a task can say it: its section of the page, else the page or the entry.
    const pinned =
      now.pageId !== undefined && now.target?.owner.kind === 'page' && now.target.owner.id === now.pageId
        ? sectionOf(s.snapshot.state, now.pageId, now.target.instancePath[0] ?? now.target.nodeId)
        : null;
    const target =
      now.pageId !== undefined
        ? pinned
          ? { kind: 'section' as const, pageId: now.pageId, nodeId: pinned }
          : { kind: 'page' as const, pageId: now.pageId }
        : now.entryId !== undefined
          ? { kind: 'entry' as const, entryId: now.entryId }
          : undefined;
    const ok = await applyOps(
      [
        {
          type: 'task.add',
          taskId: newTaskId(),
          title,
          ...(rest ? { note: rest } : {}),
          ...(target ? { target } : {}),
          ...(forAi ? { queued: true } : {}),
          sourceNoteId: now.id,
          sourceNoteText: now.text
        }
      ],
      'Add project task from note'
    );
    if (ok) toast(forAi ? 'Added to Up next for AI in Tasks' : 'Added to To do in Tasks', 'info');
  };
  const moreMenu = (el: HTMLElement) => {
    const canFix = aiOn && !note.resolved && (note.pageId !== undefined || entryAsk);
    const items: MenuItem[] = [
      ...(canFix
        ? [
            {
              label: 'Fix with AI',
              icon: <Sparkles />,
              disabled: aiBusy,
              description: aiBusy ? 'The AI is busy. Try again when it finishes.' : undefined,
              onSelect: fixWithAi
            } as MenuItem,
            { separator: true } as MenuItem
          ]
        : []),
      ...(taskable
        ? [
            { label: 'Make a task', icon: <ListPlus />, onSelect: () => void makeTask(false) } as MenuItem,
            ...(aiOn ? [{ label: 'Make a task for AI', icon: <Sparkles />, onSelect: () => void makeTask(true) } as MenuItem] : [])
          ]
        : []),
      ...(canEdit
        ? [
            ...(canFix || (tasksOpen && !note.resolved) ? [{ separator: true } as MenuItem] : []),
            {
              label: 'Edit note',
              icon: <Pencil />,
              onSelect: () => setEditing({ text: note.text, base: note.text })
            } as MenuItem
          ]
        : []),
      ...(manage
        ? [
            ...(canEdit || taskable ? [{ separator: true } as MenuItem] : []),
            {
              label: 'Delete note',
              icon: <Trash2 />,
              danger: true,
              onSelect: () => void run(() => deleteNote(note.id), 'next')
            } as MenuItem
          ]
        : [])
    ];
    menu.openAt(el, items, 'Note actions', { portalOwner });
  };
  const offersMore = manage || taskable || (aiOn && !note.resolved && (note.pageId !== undefined || entryAsk));
  const initial = [...note.authorName.trim()][0]?.toUpperCase() ?? '?';
  const width =
    note.viewportWidth !== undefined && note.viewportWidth !== VIEWPORT_PRESETS.desktop ? noteWidthLabel(note.viewportWidth) : '';
  const age = byline ? `${noteAge(note.createdAt)} by ${byline}` : noteAge(note.createdAt);
  return (
    <li
      ref={rowRef}
      className={`notes-row list-row${note.resolved ? ' resolved' : ''}${showAuthor ? ' authored' : ''}`}
      data-note={note.id}
    >
      {/* Resolving is the row's own action, as ticking is a task's, and in the same place: the row's leading column, so
          the eye finds a note's circle where it finds a task's in Tasks (#5781). Always there, never behind a hover. */}
      <span className="note-lead">
        {manage && (
          <Tooltip label={note.resolved ? 'Open again' : 'Resolve'}>
            <button
              type="button"
              className="icon-btn sm note-resolve"
              aria-pressed={note.resolved}
              aria-label={note.resolved ? `Resolved: ${note.text}. Open it again` : `Resolve: ${note.text}`}
              // A note moves between the lists when resolved, which would take its row's draft with it.
              disabled={busy || editing !== null}
              onClick={() => void run(() => resolveNote(note.id, !note.resolved), 'follow')}
            >
              {note.resolved ? (
                <CircleCheck />
              ) : (
                <>
                  <Circle className="resolve-rest" />
                  <CircleCheck className="resolve-hover" />
                </>
              )}
            </button>
          </Tooltip>
        )}
      </span>
      {/* Who left it, as a face, once more than one person has: the author's initial, the host's own in the accent. Said
          in words in the meta line. */}
      {showAuthor && (
        <span className={`note-author${note.authorRole === 'host' ? ' host' : ''}`} aria-hidden="true">
          {initial}
        </span>
      )}
      <div className="notes-main">
        {editing !== null ? (
          <NoteEditor
            note={note}
            edit={editing}
            onChange={(text) => setEditing({ ...editing, text })}
            onDone={() => {
              setEditing(null);
              requestAnimationFrame(() => {
                const row = rowRef.current;
                (row?.querySelector<HTMLElement>('.note-more') ?? row?.querySelector<HTMLElement>('.notes-jump'))?.focus();
              });
            }}
          />
        ) : (
          /* No tooltip: the row already prints where it goes, and one would only cover the next row. */
          <button
            type="button"
            className="notes-jump"
            onClick={() => {
              onJump();
              const now = getState().notes?.notes.find((n) => n.id === note.id) ?? note;
              if (now.pageId === undefined) void jumpToCollectionNote(now);
              else jumpToNote(now);
            }}
          >
            <span className="notes-body">{note.text}</span>
            {/* Under a head that says where it is: said here to a screen reader, for which the head is not there. */}
            <span className="sr-only">{`, on ${place}${width ? `, ${width}` : ''}`}</span>
          </button>
        )}
        {editing === null && (
          <div className="notes-meta-line">
            {/* When, and by whom when not you: where is its head's to say. */}
            <span className="notes-meta">{age}</span>
            {openTask && (
              <Tooltip label="Show its task in Tasks">
                <button
                  type="button"
                  className="row-tag"
                  aria-label="In Tasks, show its task"
                  onClick={() => {
                    const opening = getState().snapshot?.workspaceKey;
                    if (opening) setState({ notesFocusRequest: { opening, target: 'tasks', reveal: openTask } });
                  }}
                >
                  <ListChecks aria-hidden="true" />
                  In Tasks
                </button>
              </Tooltip>
            )}
          </div>
        )}
      </div>
      <div className="row-actions">
        {offersMore && editing === null && (
          <Tooltip label="More">
            <button
              type="button"
              className="icon-btn sm note-more"
              aria-label={`Note actions: ${note.text}`}
              disabled={busy}
              {...menu.triggerProps(`note:${note.id}`)}
              onClick={(e) => moreMenu(e.currentTarget)}
            >
              <Ellipsis />
            </button>
          </Tooltip>
        )}
      </div>
      {menu.node}
    </li>
  );
}
