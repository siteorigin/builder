import './NotesPopover.css';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowUpRight, ChevronRight, StickyNote, Trash2, X } from 'lucide-react';
import { NOTE_TEXT_MAX, normalizeNoteText, type LiveNote } from '@shared/live/notes';
import { VIEWPORT_PRESETS } from '@shared/styles';
import { projectTasks } from '@shared/tasks';
import { getState, projectHistory, setState, useStore } from '../store';
import { quietFocus, Tooltip } from '../components/Tooltip';
import { openDialogs, openMenus, TOOLBAR_MOVED, useDialogOpen } from '../components/ui';
import { focusedSurface } from '../lib/history';
import { isRemoteShell } from '../lib/remote-session';
import { refLabel } from '@shared/model';
import { refreshNotes } from '../lib/notes-feed';
import { registerUnsent } from '../lib/pending';
import { jumpToCollectionNote } from './collection-preview';
import { addNote, deleteNote, jumpToNote, noteAge, notePlaceLabel, notePlaceNow, noteRights, noteWidthLabel, openNotes, resolveNote } from '../lib/notes';
import { noteHandoff } from '@shared/noteHandoff';
import { isImeComposing } from '../lib/ime';
import { AiHandoffButton } from '../components/AiHandoff';
import { ProjectTasks, type TaskDraft } from './ProjectTasks';

const countOf = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Notes & tasks at the right end of the status bar (#770, #2890, #2962): the shown project's pinned notes and (for the
 * project's host) its private to-do list in one popover that opens upward, with the open notes and open tasks counted
 * the way Project health counts its own. Always shown for a local project so a first task can be added from it; in a
 * remote shell a guest sees only the host's Notes as before, never the host's private tasks.
 */
export function NotesControl() {
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? null);
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const notes = useStore((s) => s.notes);
  const open = useStore((s) => s.notesOpen);
  const remote = useStore(isRemoteShell);
  const openTaskCount = useStore((s) => (isRemoteShell(s) || !s.snapshot ? 0 : projectTasks(s.snapshot.state).filter((t) => !t.done).length));
  const trigger = useRef<HTMLButtonElement>(null);
  const returnFocusFrame = useRef<number | null>(null);
  const id = useId();

  // Keep an unsubmitted new-task draft across popover close/reopen within the same opening; switching projects resets it.
  const [draftByOpening, setDraftByOpening] = useState<{ opening: string | null; draft: TaskDraft }>({ opening: null, draft: { text: '' } });
  const taskDraft = draftByOpening.opening === opening ? draftByOpening.draft : { text: '' };
  const setTaskDraft = useCallback(
    (next: TaskDraft | ((cur: TaskDraft) => TaskDraft)) =>
      setDraftByOpening((prev) => {
        const cur = prev.opening === opening ? prev.draft : { text: '' };
        return { opening, draft: typeof next === 'function' ? next(cur) : next };
      }),
    [opening]
  );
  const pendingAddByOpening = useRef<{ opening: string | null; ref: MutableRefObject<boolean> }>({ opening: null, ref: { current: false } });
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
        for (const q of ['.post-writer :is(input, textarea, [contenteditable="true"]):not(:disabled)', '.canvas[tabindex], .canvas [tabindex]', '.toolbar button.toolbar-page', '.toolbar button.toolbar-project', '.toolbar .toolbar-mark']) {
          const el = [...document.querySelectorAll<HTMLElement>(q)].find((n) => !n.closest('[inert]'));
          if (el) { el.focus(); if (document.activeElement === el) return; }
        }
        trigger.current?.focus();
      }
    });
  }, []);

  // A local project always shows the button (even before notes load or with nothing open) so a first task can be added.
  // In the remote shell it is always there too: opening it asks for the host's notes again.
  if (!remote && !opening) return null;
  const openNoteCount = notes && (!opening || notes.opening === opening) ? openNotes(notes.notes).length : 0;
  const count = remote ? openNoteCount : openNoteCount + openTaskCount;
  const heading = remote ? 'Notes' : 'Notes & tasks';
  // Quiet with nothing open (no zero); otherwise only what is open, e.g. "2 notes · 4 tasks".
  const counts = [openNoteCount > 0 && countOf(openNoteCount, 'note'), !remote && openTaskCount > 0 && countOf(openTaskCount, 'task')].filter(Boolean).join(' · ');
  const label = count === 0 ? `${heading}: none open` : `${heading}: ${counts} open`;
  return (
    <>
      <Tooltip side="top" label={`${heading}, ${count === 0 ? 'none open' : `${counts} open`}`}>
        <button
          ref={trigger}
          type="button"
          className="notes-btn"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          aria-label={label}
          onClick={() => {
            if (open) return dismiss('none');
            refreshNotes();
            setState({ notesOpen: true, notesFocusRequest: opening ? { opening, target: 'notes' } : null });
          }}
        >
          <StickyNote aria-hidden="true" />
          <span className="notes-text">{count === 0 ? heading : counts}</span>
        </button>
      </Tooltip>
      {open && (
        <NotesPopover
          id={id}
          trigger={trigger}
          dismiss={dismiss}
          taskDraft={taskDraft}
          onTaskDraftChange={setTaskDraft}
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
  taskDraft,
  onTaskDraftChange,
  pendingAdd,
  openedWritable
}: {
  id: string;
  trigger: React.RefObject<HTMLButtonElement | null>;
  dismiss: (mode: 'none' | 'trigger' | 'destination') => void;
  taskDraft: TaskDraft;
  onTaskDraftChange: (next: TaskDraft | ((cur: TaskDraft) => TaskDraft)) => void;
  pendingAdd: MutableRefObject<boolean>;
  openedWritable: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  // Tasks below the fold, once the notes above them grow: the head offers the way down, with what is still to do.
  const [tasksBelow, setTasksBelow] = useState(false);
  const openTasks = useStore((s) => (isRemoteShell(s) || !s.snapshot ? 0 : projectTasks(s.snapshot.state).filter((t) => !t.done).length));
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? null);
  const leaving = useStore((s) => s.leaving);
  const remote = useStore(isRemoteShell);
  const notes = useStore((s) => s.notes);
  const focusRequest = useStore((s) => s.notesFocusRequest);
  // Each read as a value of its own: a selector that made a new object every time would never settle.
  const canAdd = useStore((s) => noteRights(s).add);
  const canManage = useStore((s) => noteRights(s).manage);
  const asking = useDialogOpen();
  const wasAsking = useRef(asking);
  useEffect(() => {
    const root = scroller.current;
    // Shown until the first thing to act on in Project tasks is in view: the composer, or the heading when it is locked.
    const heading = root?.querySelector('[data-task-composer]') ?? root?.querySelector('[data-tasks-heading]');
    if (!root || !heading || typeof IntersectionObserver === 'undefined') return;
    const watch = new IntersectionObserver(([e]) => setTasksBelow(e.intersectionRatio < 1 && e.boundingClientRect.bottom > (e.rootBounds?.bottom ?? 0)), { root, threshold: [0, 1] });
    watch.observe(heading);
    return () => watch.disconnect();
  }, [remote, pos]);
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

  // If a DOM update (e.g. Undo moving a task row between To do and Completed) unmounts the focused control without
  // firing blur, keep focus on the popover so Redo and Escape still reach it.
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

  // Place focus on the requested part (notes, tasks heading, or new-task composer) once any closing modal has detached.
  useEffect(() => {
    if (asking) return;
    if (focusRequest && opening && focusRequest.opening !== opening) {
      if (getState().notesFocusRequest === focusRequest) setState({ notesFocusRequest: null });
      return;
    }
    const target = remote ? (focusRequest || !didInitialFocus.current ? 'notes' : null) : focusRequest?.target ?? (didInitialFocus.current ? null : 'notes');
    if (!target) return;
    didInitialFocus.current = true;
    const req = focusRequest;
    const reqOpening = opening;
    const applyFocus = (): boolean => {
      const el = box.current;
      if (!el?.isConnected || openDialogs.length) return false;
      if ((getState().snapshot?.workspaceKey ?? null) !== reqOpening) return false;
      if (req && getState().notesFocusRequest !== req) return false;
      let next: HTMLElement | null = null;
      if (target === 'new-task') {
        next = el.querySelector<HTMLElement>('[data-task-composer]') ?? el.querySelector<HTMLElement>('[data-tasks-heading]');
      } else if (target === 'tasks') {
        next = el.querySelector<HTMLElement>('[data-tasks-heading]');
      } else {
        const scope = el.querySelector<HTMLElement>('[data-notes-part]') ?? el;
        // A note's button in the open list only: one folded away under Resolved cannot take focus.
        next =
          ['textarea:not(:disabled)', '.notes-list[aria-label="Open notes"] .notes-jump', 'button:not(:disabled)'].map((q) => scope.querySelector<HTMLElement>(q)).find(Boolean) ??
          el.querySelector<HTMLElement>('.share-head button:not(:disabled)') ??
          el;
      }
      const dest = next ?? el;
      if (next && (target === 'tasks' || target === 'new-task')) next.scrollIntoView?.({ block: 'nearest' });
      dest.focus({ preventScroll: true });
      if (document.activeElement !== dest) return false;
      if (req && getState().notesFocusRequest === req) setState({ notesFocusRequest: null });
      return true;
    };
    if (applyFocus()) return;
    const frame = requestAnimationFrame(() => {
      applyFocus();
      if (req && getState().notesFocusRequest === req) setState({ notesFocusRequest: null });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRequest, asking, remote, opening]);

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

  // Above the status bar's right end, its right edge with the end of Project health (the last of the bar's own items),
  // so it rises over the Inspector rather than the canvas being worked on, kept 8px inside the window. Follows resize
  // and the buttons' widths as the counts change.
  useLayoutEffect(() => {
    const place = () => {
      const el = box.current;
      const a = trigger.current?.getBoundingClientRect();
      if (!el || !a) return;
      const end = trigger.current?.parentElement?.querySelector('.problems')?.getBoundingClientRect().right ?? a.right;
      const w = el.offsetWidth;
      const left = Math.max(8, Math.min(Math.max(a.right, end) - w, window.innerWidth - w - 8));
      const top = Math.max(8, a.top - el.offsetHeight - 6);
      setPos((p) => (p && p.left === left && p.top === top ? p : { left, top }));
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener(TOOLBAR_MOVED, place);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(place);
      if (box.current) ro.observe(box.current);
      if (trigger.current) ro.observe(trigger.current);
      // A neighbour widening (Project health's tallies) moves the button without resizing it.
      for (const sib of trigger.current?.parentElement?.children ?? []) ro.observe(sib);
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
  const notesList = !currentNotes ? (
    <p className="share-quiet notes-empty">Reading the notes…</p>
  ) : open.length === 0 && done.length === 0 ? (
    // The host's composer above says where a note goes; a guest, who may not be able to leave one, is told there are none.
    remote ? <p className="share-quiet notes-empty">No notes yet.</p> : null
  ) : (
    <>
      <ul className="notes-list" aria-label="Open notes">
        {open.length === 0 ? <li className="share-quiet notes-empty">Every note is resolved.</li> : open.map((n) => <NoteRow key={n.id} note={n} manage={canManage} onJump={() => dismiss('destination')} />)}
      </ul>
      {done.length > 0 && (
        <details className="notes-done">
          <summary>
            <ChevronRight className="notes-done-mark" aria-hidden="true" />
            Resolved ({done.length})
          </summary>
          <ul className="notes-list" aria-label="Resolved notes">
            {done.map((n) => (
              <NoteRow key={n.id} note={n} manage={canManage} onJump={() => dismiss('destination')} />
            ))}
          </ul>
        </details>
      )}
    </>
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
      style={pos ?? { right: 8, bottom: 32, opacity: 0 }}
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
            if (!box.current.contains(document.activeElement) && document.activeElement === document.body) box.current.focus({ preventScroll: true });
          });
          return;
        }
        // Tabbing or clicking away into the editor puts it away, so the editor's shortcuts work again; the trigger and
        // any menu owned by this popover stay part of it.
        if (!e.currentTarget.contains(to)) {
          hadFocus.current = false;
          if (!trigger.current?.contains(to) && !(to instanceof Element && (to.closest('.overlay-backdrop') || to.closest(ownedMenu)))) dismiss('none');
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
          const mod = e.metaKey || e.ctrlKey;
          const key = e.key.toLowerCase();
          if (mod && !e.altKey && (key === 'z' || key === 'y') && focusedSurface(e.target as HTMLElement) !== 'text') {
            e.preventDefault();
            e.stopPropagation();
            projectHistory(key === 'y' || e.shiftKey ? 'redo' : 'undo');
          }
        }
      }}
    >
      <div className="share-head">
        <h2 id={`${id}-title`}>{remote ? 'Notes' : 'Notes & tasks'}</h2>
        {!remote && tasksBelow && (
          <button
            type="button"
            className="notes-tasks-jump"
            aria-label={openTasks ? `Go to Project tasks, ${openTasks} to do` : 'Go to Project tasks'}
            onClick={() => {
              const heading = scroller.current?.querySelector<HTMLElement>('[data-tasks-heading]');
              heading?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
              heading?.focus({ preventScroll: true });
            }}
          >
            {openTasks ? `Tasks · ${openTasks} to do` : 'Tasks'}
            <ArrowDown aria-hidden="true" />
          </button>
        )}
        <Tooltip label="Close">
          <button type="button" className="icon-btn" aria-label="Close" onClick={() => closeWithFlush('trigger')}>
            <X />
          </button>
        </Tooltip>
      </div>
      {remote ? (
        <div className="share-body">
          {!canAdd && <p className="share-quiet">{currentNotes?.guestNotes === false ? 'The host has turned off notes from guests.' : 'You can read the notes, but not leave one.'}</p>}
          {/* Stays mounted while notes are off, so a draft is kept (and still offered back when the session ends). */}
          <NoteForm locked={!canAdd} />
          <div className="share-scroll notes-scroll">{notesList}</div>
        </div>
      ) : (
        <div className="share-body notes-combined-body">
          <div ref={scroller} className="share-scroll notes-combined-scroll">
            <section className="notes-part" aria-labelledby={`${id}-notes-heading`} data-notes-part>
              <div className="notes-part-head">
                <StickyNote aria-hidden="true" />
                <h3 id={`${id}-notes-heading`}>Pinned notes</h3>
                {currentNotes && list.length > 0 && <span className="notes-part-count">{open.length > 0 ? `${open.length} open` : 'All resolved'}</span>}
              </div>
              <NoteForm locked={!canAdd} />
              {notesList && <div className="notes-part-list">{notesList}</div>}
            </section>
            <ProjectTasks
              heading="Project tasks"
              portalOwner={id}
              onNavigate={() => dismiss('destination')}
              draft={taskDraft}
              onDraftChange={onTaskDraftChange}
              pendingAdd={pendingAdd}
              openedWritable={openedWritable}
            />
          </div>
        </div>
      )}
    </div>,
    document.body
  );
}

/** A note to pin to what is selected now, or to the page shown. */
function NoteForm({ locked }: { locked: boolean }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const formId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const where = useStore((s) => {
    const place = notePlaceNow(s);
    const st = s.snapshot?.state;
    if (!place || !st) return null;
    const page = st.pages[place.pageId]?.title || 'Untitled page';
    return place.target ? `${refLabel(st, place.target)} on ${page}` : page;
  });
  // A note being written when the live session ends is offered back to copy (see registerUnsent).
  const unsent = useRef({ text, where, sending });
  unsent.current = { text, where, sending };
  // One being pinned may have reached the host.
  useEffect(() => registerUnsent(() => (unsent.current.text.trim() ? { label: unsent.current.where ? `Note on ${unsent.current.where}` : 'Note', text: unsent.current.text, ...(unsent.current.sending ? { uncertain: true } : {}) } : null)), []);
  const length = [...text.normalize('NFC').replace(/\s+/gu, ' ').trim()].length;
  const usable = normalizeNoteText(text) !== null;
  const over = length > NOTE_TEXT_MAX;
  // The count shows once the note nears its limit (as the GOV.UK character count does), so an empty field is not a
  // "0/280"; past it, the count becomes the reason the note can't be pinned yet.
  const near = length >= NOTE_TEXT_MAX * 0.8;
  const send = async () => {
    if (locked || !usable || sending) return;
    setSending(true);
    const from = document.activeElement;
    const kept = await addNote(text);
    setSending(false);
    if (!kept) return;
    setText('');
    // Pinned with the button, which goes with the text: the field takes focus for the next, as after Enter.
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (field.current?.isConnected && (!at || at === document.body || at === from || at === field.current.closest('[role="dialog"]'))) field.current.focus();
    });
  };
  // Nothing to show while notes are off and nothing was written; a draft stays visible, read-only.
  if (locked && !text) return null;
  const typed = text.trim().length > 0;
  return (
    <form
      className={`notes-form${typed ? ' typed' : ''}`}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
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
        placeholder={where ? 'Add a note' : 'Open a page to leave a note on it'}
        disabled={!where}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          // Enter pins the note; Shift+Enter is the only line break a note keeps (as a space).
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <div className="notes-form-foot">
        <span id={`${formId}-where`} className="share-quiet notes-where">
          {where ? `Pins to ${where}` : 'No page shown'}
        </span>
        <span id={`${formId}-limit`} className="sr-only">
          Up to {NOTE_TEXT_MAX} characters.
        </span>
        {over ? (
          <span id={`${formId}-over`} className="notes-count over">
            {length - NOTE_TEXT_MAX} too many
          </span>
        ) : (
          near && (
            <span className="share-quiet notes-count" aria-hidden="true">
              {length} / {NOTE_TEXT_MAX}
            </span>
          )
        )}
        {/* Said once the note nears its limit, not at every keystroke from the first. */}
        <span className="sr-only" aria-live="polite">
          {over ? `${length - NOTE_TEXT_MAX} characters too many` : near ? `${NOTE_TEXT_MAX - length} characters left` : ''}
        </span>
        {typed && (
          <button type="submit" className="btn btn-sm" aria-disabled={locked || !where || !usable || sending ? true : undefined} aria-describedby={over ? `${formId}-over` : undefined}>
            Pin note
          </button>
        )}
      </div>
    </form>
  );
}

function NoteRow({ note, manage, onJump }: { note: LiveNote; manage: boolean; onJump: () => void }) {
  const place = useStore((s) => (s.snapshot ? notePlaceLabel(s.snapshot.state, note) : ''));
  // Who left it says something only when it wasn't the author reading the list: a guest's note, or any note to a guest.
  const byline = useStore((s) => (isRemoteShell(s) || note.authorRole !== 'host' ? note.authorName : null));
  // A collection's index is no request's place, and an entry is the host's to change (#2186): offered only while there is one to ask about.
  const entryAsk = useStore((s) => note.pageId === undefined && !!s.snapshot && noteHandoff(s.snapshot.state, note, isRemoteShell(s)) !== null);
  const [busy, setBusy] = useState(false);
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
      const check = nextId ? box.querySelector<HTMLElement>(`[data-note="${CSS.escape(nextId)}"] input[type='checkbox']`) : null;
      const folded = check?.closest('details:not([open])');
      (folded?.querySelector<HTMLElement>('summary') ?? check ?? box.querySelector<HTMLElement>('.notes-form textarea'))?.focus();
    });
  };
  return (
    <li ref={rowRef} className={`notes-row list-row${note.resolved ? ' resolved' : ''}`} data-note={note.id}>
      {manage && (
        <Tooltip label={note.resolved ? 'Open again' : 'Resolve'}>
          <input type="checkbox" className="row-check" aria-label={note.resolved ? `Resolved: ${note.text}. Open it again` : `Resolve: ${note.text}`} checked={note.resolved} disabled={busy} onChange={(e) => void run(() => resolveNote(note.id, e.target.checked), 'follow')} />
        </Tooltip>
      )}
      {/* No tooltip: the row already prints where it goes, and one would only cover the next row. */}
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
        {/* Where it leads first, as a task's link does; then when, who (if not you), and a width other than the desktop's. */}
        <span className="notes-meta">
          <span className="notes-place">
            <ArrowUpRight aria-hidden="true" />
            {place}
          </span>
          {` · ${noteAge(note.createdAt)}`}
          {byline && ` · ${byline}`}
          {note.viewportWidth !== undefined && note.viewportWidth !== VIEWPORT_PRESETS.desktop && ` · ${noteWidthLabel(note.viewportWidth)}`}
        </span>
      </button>
      <div className="row-actions">
        {/* Fix with AI (#2000): the AI panel opens on the note's element or page with a request about it, never sent. */}
        {!note.resolved && (note.pageId !== undefined || entryAsk) && (
          <AiHandoffButton
            label="Fix with AI"
            iconOnly
            className="icon-btn sm notes-ai"
            request={() => {
              // The note as it is now: one deleted or resolved since this row was drawn asks for nothing.
              const s = getState();
              const now = s.notes?.notes.find((n) => n.id === note.id);
              const h = s.snapshot && now ? noteHandoff(s.snapshot.state, now, isRemoteShell(s)) : null;
              if (h) onJump();
              return h;
            }}
          />
        )}
        {manage && (
          <Tooltip label="Delete note">
            <button type="button" className="icon-btn sm notes-delete" aria-label={`Delete note: ${note.text}`} disabled={busy} onClick={() => void run(() => deleteNote(note.id), 'next')}>
              <Trash2 />
            </button>
          </Tooltip>
        )}
      </div>
    </li>
  );
}
