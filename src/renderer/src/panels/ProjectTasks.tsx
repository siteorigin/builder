import './ProjectTasks.css';
/**
 * The project's to-do list (#1927), the Tasks view of the toolbar's Notes & tasks: the follow-up work the author keeps
 * track of while building the site, each task optionally leading to the page, section, entry or site setting it is
 * about. It is the project's own, edited like everything else (undo, History) and never reaching visitors, an export or
 * a collaborator. The author's own AI requests read its open tasks, and change it when asked (#1928).
 *
 * The open tasks stand in two lanes, Up next for AI and To do, with the done ones folded under them. Those lined up for
 * the AI go to the AI panel's message box together, in their order, with Work on with AI (never sent: the author reads
 * the request and sends it), and the AI ticks each off as it finishes it.
 *
 * Typing a task and pressing Enter adds it and leaves the field ready for the next. A task's title and note are edited
 * where they show; ticking, lining up, moving (its menu, or Alt+Up and Alt+Down), linking and removing are gestures,
 * which wait while the project is read-only or the AI is changing it, as every gesture does.
 */
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type RefObject
} from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  Copy,
  Ellipsis,
  GripVertical,
  Link2,
  ListChecks,
  ListFilter,
  Lock,
  Settings,
  Sparkles,
  StickyNote,
  Trash2,
  Unlink,
  X
} from 'lucide-react';
import type { EditOperation } from '@shared/ops';
import type { ProjectTask, ProjectTaskTarget } from '@shared/types';
import { MAX_TASKS, newTaskId, projectTasks, sameTaskTarget } from '@shared/tasks';
import { TEXT_LIMITS } from '@shared/text-limits';
import { applyOps, getState, toast, useStore } from '../store';
import { BlockedNote, BlockedStatus, useProjectBlock } from '../components/BlockedNote';
import { DraftInput, useDialogOpen, useMenu, type MenuItem } from '../components/ui';
import { isImeComposing } from '../lib/ime';
import { isMac } from './canvas/shortcut-text';
import { AI_BATCH_MAX, openTaskTarget, queuedTasksHandoff, taskLanes, taskLinkChoices, taskTargetLabel } from '../lib/project-tasks';
import { aiHandoffOffered } from '../lib/remote-session';
import { copyText, hostPresenceOf } from '../lib/live-host';
import { AiHandoffButton } from '../components/AiHandoff';
import { Tooltip } from '../components/Tooltip';

/** Unsubmitted new-task text and optional target, lifted so closing and reopening a popover keeps it for the opening. */
export interface TaskDraft {
  text: string;
  /** Where the new task leads; null when the author took the link off (so no default link comes back). */
  target?: ProjectTaskTarget | null;
  /** Added straight into Up next for AI. */
  queued?: boolean;
  textRev?: number;
  targetRev?: number;
}

export interface ProjectTasksProps {
  /** The view's ID as a tab panel of Notes & tasks: the Tasks tab is `{panelId}-tab`. */
  panelId?: string;
  /** Identifies the owning popover for portalled link and action menus so clicking inside them does not dismiss it. */
  portalOwner?: string;
  /** Called just before a valid task link navigates away (so a popover closes without taking focus back). */
  onNavigate?: () => void;
  draft?: TaskDraft;
  onDraftChange?: (next: TaskDraft | ((cur: TaskDraft) => TaskDraft)) => void;
  pendingAdd?: MutableRefObject<boolean>;
  /** True when this project opening was writable at least once, so a later takeover keeps fields editable. */
  openedWritable?: boolean;
}

/** "This page only", by opening of a project. */
const pageOnlyFor = new Map<string, boolean>();

export function ProjectTasks(props: ProjectTasksProps = {}) {
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  if (opening === undefined) return null;
  // Keyed by the project's opening: a task typed in one project never shows in the next.
  return <TaskList key={opening} {...props} />;
}

/** What an empty list offers to start with: the jobs nearly every new site has left before it goes out. */
const TASK_STARTERS = ['Replace the placeholder images', 'Write the About page', 'Check every link'];

/** One History step for a change to the list; each label says what was done, never what a task says. */
const change = (ops: EditOperation[], label: string) => applyOps(ops, label);

type Lane = 'next' | 'todo' | 'done';

function TaskList({ panelId, portalOwner, onNavigate, draft, onDraftChange, pendingAdd, openedWritable }: ProjectTasksProps) {
  const state = useStore((s) => s.snapshot?.state);
  const readOnly = useStore((s) => s.snapshot?.readOnly ?? null);
  // As the brief: a project opened read-only shows its tasks read-only, while fields that were editable stay so if it
  // becomes read-only later, so text being typed is never swapped out from under the author.
  const editable = useRef(!!openedWritable);
  if (!readOnly || openedWritable) editable.current = true;
  const locked = !!readOnly && !editable.current;
  // The AI's lane is there while a request could go to it: AI features on and the project writable.
  const ai = useStore(aiHandoffOffered) && !locked;
  const hold = useProjectBlock('change the to-do list');
  const heldId = useId();
  const held = hold ? heldId : undefined;
  const items = state ? projectTasks(state) : [];
  const all = taskLanes(items, ai);
  // "This page only" narrows To do and Done to the tasks that lead to the page in view; the AI's queue is the whole
  // project's, so Up next always shows it whole.
  // Kept for the opening, so it holds across the two views and a trip to a task's page and back.
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? '');
  const [pageOnly, setPageOnlyNow] = useState(() => pageOnlyFor.get(opening) ?? false);
  const setPageOnly = (on: boolean) => {
    pageOnlyFor.set(opening, on);
    setPageOnlyNow(on);
  };
  // The page in view, as guests are told it: none under the writer or in Component Studio. Not a note's place, which
  // is none under the SEO view or Site settings either; the filter, and what Clear done clears, holds there.
  const pageId = useStore((s) => {
    const id = hostPresenceOf(s).pageId;
    return id && s.snapshot && Object.hasOwn(s.snapshot.state.pages, id) ? id : null;
  });
  const pageName = useStore((s) => (pageId && s.snapshot?.state.pages[pageId]?.title) || 'Untitled page');
  const filtering = pageOnly && !!pageId;
  const onPage = (t: ProjectTask) => !!t.target && (t.target.kind === 'page' || t.target.kind === 'section') && t.target.pageId === pageId;
  const lanes = filtering ? { next: all.next, todo: all.todo.filter(onPage), done: all.done.filter(onPage) } : all;
  const openCount = all.next.length + all.todo.length;
  // Rows that just arrived (added, or moved to another lane) wash in, so the eye can follow them.
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set());
  // Tasks ticked off a moment ago, shown checked in place before they go to Done, with the timers that send them.
  const [checking, setChecking] = useState<ReadonlySet<string>>(() => new Set());
  const ticks = useRef(new Map<string, number>());
  // Ends a drag in progress (without dropping), for when the view goes away under it.
  const dragEnd = useRef<((drop: boolean) => void) | null>(null);
  const [dragging, setDragging] = useState(false);
  const freshTimer = useRef<number | null>(null);
  const markFresh = (id: string, reveal = true) => {
    setFresh((cur) => new Set(cur).add(id));
    // A row that lands out of sight (added under a long list) is brought into view, so its arrival is seen.
    if (reveal)
      requestAnimationFrame(() =>
        sectionRef.current
          ?.querySelector<HTMLElement>(`[data-task="${CSS.escape(id)}"]`)
          ?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
      );
    if (freshTimer.current !== null) clearTimeout(freshTimer.current);
    freshTimer.current = window.setTimeout(() => alive.current && setFresh(new Set()), 900);
  };
  const menu = useMenu();
  const asking = useDialogOpen();
  const sectionRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const focusFrame = useRef<number | null>(null);
  const noteFrame = useRef<number | null>(null);
  const linkFrame = useRef<number | null>(null);
  const alive = useRef(true);
  const present = items.map((t) => t.id).join(' ');
  const [noteFor, setNoteFor] = useState<string | null>(null);
  // Done is a fold like the notes' Resolved: out of the way until the author opens it. A task ticked off while it is
  // folded hands the focus to its summary (focusTask).
  const [doneOpen, setDoneOpen] = useState(false);
  // Why each task's title as typed can't be saved (it is empty), by task, shown under it.
  const [titleProblems, setTitleProblems] = useState<Record<string, string>>({});
  // Said when a task moves between lanes, for those who can't see it go.
  const [said, setSaid] = useState('');
  const titleId = useId();
  // A modal taking over the window must also dismiss any portalled child menu opened from inside the popover.
  useEffect(() => {
    if (asking) menu.close();
  }, [asking, menu.close]);
  useEffect(
    () => () => {
      alive.current = false;
      for (const f of [focusFrame, noteFrame, linkFrame]) if (f.current !== null) cancelAnimationFrame(f.current);
      if (freshTimer.current !== null) clearTimeout(freshTimer.current);
      // A tick still in its moment is kept: the view going away (Escape, Notes, a click outside) never loses it.
      for (const [id, timer] of ticks.current) {
        clearTimeout(timer);
        void change([{ type: 'task.setDone', taskId: id, done: true }], 'Complete project task');
      }
      ticks.current.clear();
      dragEnd.current?.(false);
    },
    []
  );
  // A task that leaves the list takes its title's refusal with it: undoing its removal brings back the saved title.
  useEffect(() => {
    const ids = new Set(present.split(' '));
    setTitleProblems((cur) =>
      Object.keys(cur).every((id) => ids.has(id)) ? cur : Object.fromEntries(Object.entries(cur).filter(([id]) => ids.has(id)))
    );
  }, [present]);

  const laneOf = (task: ProjectTask): Lane => (task.done ? 'done' : ai && task.queued ? 'next' : 'todo');
  const laneItems = (lane: Lane) => lanes[lane];

  /**
   * Focus a task's checkbox (or the field for a new task) once a change to the list has landed: the row it was on has
   * moved to another lane, or gone. Only while focus is where the change was asked from (`from`), or was dropped with
   * its row (including to the enclosing dialog fallback when a child menu closes over a removed row), never taken back
   * from wherever the author went meanwhile, in the list or out of it.
   */
  const focusTask = (id: string | undefined, from: Element | null) => {
    if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
    focusFrame.current = requestAnimationFrame(() => {
      focusFrame.current = null;
      const root = sectionRef.current;
      if (!root?.isConnected) return;
      const at = document.activeElement;
      const dialog = root.closest('[role="dialog"]');
      if (at && at !== document.body && at !== from && at !== dialog) return;
      // Still where it was, in the same row (a task moved in its lane keeps its elements): left there.
      if (at && at === from && from.isConnected && id && from.closest(`[data-task="${CSS.escape(id)}"]`)) return;
      const kind =
        from instanceof Element
          ? (['.task-queue', '.task-more', '.task-title'].find((k) => from.matches(k)) ?? '.task-check')
          : '.task-check';
      const row = id ? root.querySelector<HTMLElement>(`[data-task="${CSS.escape(id)}"]`) : null;
      const el = row?.querySelector<HTMLElement>(kind) ?? row?.querySelector<HTMLElement>('.task-check') ?? null;
      // Into a folded Done: its summary, which says where the task went.
      const folded = el?.closest('details:not([open])');
      (folded?.querySelector<HTMLElement>('summary') ?? el ?? composerRef.current)?.focus();
    });
  };

  /**
   * Drag to reorder (the pointer's way; the keyboard's is Alt+arrows and the More menu): an open task picked up by its
   * grip goes before or after another open task, in its lane or the other one, or into an empty Up next for AI. The
   * nearest gap between rows takes it, drawn as a line; the move is one undoable step. Escape puts it back.
   */
  const startDrag = (task: ProjectTask, e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || locked) return;
    if (hold) return void toast(hold.text, 'info');
    const root = sectionRef.current;
    const li = (e.currentTarget as HTMLElement).closest<HTMLElement>('[data-task]');
    if (!root || !li) return;
    e.preventDefault();
    const grip = e.currentTarget;
    grip.setPointerCapture(e.pointerId);
    const scroller = root.closest<HTMLElement>('.tasks-scroll') ?? root;
    const y0 = e.clientY;
    const s0 = scroller.scrollTop;
    let lastY = y0;
    let active = false;
    let edge: number | null = null;
    let slot: { el: Element; side: 'before' | 'after' | 'into'; lane: Lane; anchorId?: string } | null = null;
    const mark = (next: typeof slot) => {
      if (slot?.el === next?.el && slot?.side === next?.side) return;
      slot?.el.classList.remove('drop-before', 'drop-after', 'drop-into');
      slot = next;
      slot?.el.classList.add(`drop-${slot.side}`);
    };
    const slots = () => {
      const out: { el: Element; side: 'before' | 'after' | 'into'; lane: Lane; anchorId?: string; y: number }[] = [];
      for (const lane of ['next', 'todo'] as const) {
        const rows = [...root.querySelectorAll<HTMLElement>(`li[data-lane="${lane}"]`)].filter((r) => r !== li);
        rows.forEach((r) => out.push({ el: r, side: 'before', lane, anchorId: r.dataset.task, y: r.getBoundingClientRect().top }));
        const last = rows[rows.length - 1];
        if (last) out.push({ el: last, side: 'after', lane, anchorId: last.dataset.task, y: last.getBoundingClientRect().bottom });
      }
      for (const [sel, lane] of [
        ['.lane-next-empty', 'next'],
        ['.lane-todo-empty', 'todo']
      ] as const) {
        const empty = root.querySelector(sel);
        if (!empty) continue;
        const r = empty.getBoundingClientRect();
        out.push({ el: empty, side: 'into', lane, y: (r.top + r.bottom) / 2 });
      }
      return out;
    };
    const end = (drop: boolean) => {
      grip.removeEventListener('pointermove', onMove);
      grip.removeEventListener('pointerup', onUp);
      grip.removeEventListener('pointercancel', onCancel);
      grip.removeEventListener('lostpointercapture', onCancel);
      window.removeEventListener('keydown', onKey, true);
      if (edge !== null) clearInterval(edge);
      dragEnd.current = null;
      li.classList.remove('dragging');
      li.style.transform = '';
      const chosen = slot;
      mark(null);
      if (alive.current) setDragging(false);
      if (!drop || !active || !chosen) return;
      const from = laneOf(task);
      // Let go where it already was: nothing to change, and no step in History.
      const group = laneItems(from);
      const at = group.findIndex((t) => t.id === task.id);
      if (
        chosen.lane === from &&
        ((chosen.side === 'before' && group[at + 1]?.id === chosen.anchorId) ||
          (chosen.side === 'after' && group[at - 1]?.id === chosen.anchorId))
      )
        return;
      const ops: EditOperation[] = [];
      if (chosen.lane !== from) ops.push({ type: 'task.update', taskId: task.id, queued: chosen.lane === 'next' });
      if (chosen.anchorId && chosen.anchorId !== task.id)
        ops.push({ type: 'task.move', taskId: task.id, anchorId: chosen.anchorId, side: chosen.side === 'after' ? 'after' : 'before' });
      else if (chosen.side === 'into' && all.next.length)
        ops.push({ type: 'task.move', taskId: task.id, anchorId: all.next[all.next.length - 1].id, side: 'after' });
      if (!ops.length) return;
      void change(ops, 'Move project task').then((ok) => {
        if (!ok || !alive.current) return;
        markFresh(task.id, false);
        setSaid(chosen.lane === from ? 'Moved' : chosen.lane === 'next' ? 'Lined up for AI' : 'Back in To do');
      });
    };
    const place = () => {
      li.style.transform = `translateY(${lastY - y0 + scroller.scrollTop - s0}px)`;
      // Only over the list does a drop mean anything; off it, letting go puts the task back.
      const box = scroller.getBoundingClientRect();
      if (lastX < box.left || lastX > box.right || lastY < box.top - 12 || lastY > box.bottom + 12) return mark(null);
      let best: ReturnType<typeof slots>[number] | null = null;
      for (const c of slots()) if (!best || Math.abs(c.y - lastY) < Math.abs(best.y - lastY)) best = c;
      mark(best);
    };
    let lastX = e.clientX;
    const onMove = (ev: PointerEvent) => {
      lastX = ev.clientX;
      lastY = ev.clientY;
      if (!active && Math.abs(lastY - y0) < 4) return;
      if (!active) {
        active = true;
        li.classList.add('dragging');
        setDragging(true);
      }
      place();
      // Near the list's top or bottom edge, the list scrolls under the row, so a place out of sight can be reached.
      const box = scroller.getBoundingClientRect();
      const by = lastY < box.top + 24 ? -8 : lastY > box.bottom - 24 ? 8 : 0;
      if (by && edge === null)
        edge = window.setInterval(() => {
          const was = scroller.scrollTop;
          scroller.scrollTop +=
            lastY < scroller.getBoundingClientRect().top + 24 ? -8 : lastY > scroller.getBoundingClientRect().bottom - 24 ? 8 : 0;
          if (scroller.scrollTop === was && edge !== null) {
            clearInterval(edge);
            edge = null;
          }
          place();
        }, 16);
      else if (!by && edge !== null) {
        clearInterval(edge);
        edge = null;
      }
    };
    const onUp = () => end(true);
    const onCancel = () => end(false);
    const onKey = (ev: globalThis.KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      end(false);
    };
    grip.addEventListener('pointermove', onMove);
    grip.addEventListener('pointerup', onUp);
    grip.addEventListener('pointercancel', onCancel);
    grip.addEventListener('lostpointercapture', onCancel);
    window.addEventListener('keydown', onKey, true);
    dragEnd.current = end;
  };

  /** A gesture, refused (and the reason said) while the project is held. */
  const gesture = (run: () => unknown) => {
    if (hold) return void toast(hold.text, 'info');
    void run();
  };

  const move = (task: ProjectTask, by: -1 | 1, opener?: Element | null) => {
    const group = laneItems(laneOf(task));
    const i = group.findIndex((t) => t.id === task.id);
    const anchor = group[i + by];
    if (!anchor) return;
    const from = opener ?? document.activeElement;
    gesture(async () => {
      if (
        await change([{ type: 'task.move', taskId: task.id, anchorId: anchor.id, side: by < 0 ? 'before' : 'after' }], 'Move project task')
      )
        focusTask(task.id, from);
    });
  };
  /** Into Up next for AI, at its end (the order the AI takes them in), or back to To do. */
  const setQueued = (task: ProjectTask, queued: boolean, opener?: Element | null) => {
    const from = opener ?? document.activeElement;
    const last = all.next[all.next.length - 1];
    const ops: EditOperation[] = [{ type: 'task.update', taskId: task.id, queued }];
    if (queued && last && last.id !== task.id && items.indexOf(task) < items.indexOf(last))
      ops.push({ type: 'task.move', taskId: task.id, anchorId: last.id, side: 'after' });
    gesture(async () => {
      if (!(await change(ops, queued ? 'Line up project task for AI' : 'Take project task out of AI queue'))) return;
      markFresh(task.id);
      setSaid(queued ? `Lined up for AI, ${all.next.length + 1} of ${all.next.length + 1}` : 'Back in To do');
      focusTask(task.id, from);
    });
  };
  const remove = (task: ProjectTask, opener?: Element | null) => {
    const group = laneItems(laneOf(task));
    const i = group.findIndex((t) => t.id === task.id);
    const next = group[i + 1] ?? group[i - 1];
    const from = opener ?? document.activeElement;
    gesture(async () => {
      if (await change([{ type: 'task.remove', taskId: task.id }], 'Remove project task')) focusTask(next?.id, from);
    });
  };
  const setTarget = (task: ProjectTask, target: ProjectTaskTarget | null) =>
    gesture(() => change([{ type: 'task.update', taskId: task.id, target }], target ? 'Link project task' : 'Unlink project task'));
  const menuOpts = portalOwner ? { portalOwner } : undefined;

  /**
   * Where a task can lead: the place in view, the pages and posts, and the site's settings one level down (a dozen of
   * them would otherwise bury the pages), reached and left again from the same button.
   */
  const linkMenu = (
    current: ProjectTaskTarget | undefined,
    el: HTMLElement,
    choose: (t: ProjectTaskTarget | null) => void,
    level: 'top' | 'site' = 'top'
  ) => {
    const { here, pages, entries, site } = taskLinkChoices();
    const pick = (c: { label: string; hint?: string; target: ProjectTaskTarget }): MenuItem => ({
      label: c.label,
      hint: c.hint,
      checked: (current && sameTaskTarget(current, c.target)) || undefined,
      onSelect: () => choose(c.target)
    });
    const reopen = (to: 'top' | 'site') => () => {
      if (linkFrame.current !== null) cancelAnimationFrame(linkFrame.current);
      linkFrame.current = requestAnimationFrame(() => {
        linkFrame.current = null;
        if (el.isConnected) linkMenu(current, el, choose, to);
      });
    };
    const removal: MenuItem[] = current
      ? [{ separator: true }, { label: 'Remove link', icon: <Unlink />, onSelect: () => choose(null) }]
      : [];
    const items: MenuItem[] =
      level === 'site'
        ? [
            { label: 'Back', icon: <ChevronLeft />, onSelect: reopen('top') },
            { separator: true },
            { heading: 'Site settings' },
            ...site.map(pick),
            ...removal
          ]
        : [
            { heading: 'Link to' },
            ...here.map(pick),
            ...(pages.length ? [{ heading: 'Pages' } as MenuItem, ...pages.map(pick)] : []),
            ...entries.flatMap((g) => [{ heading: g.heading } as MenuItem, ...g.choices.map(pick)]),
            ...(site.length
              ? [
                  { separator: true } as MenuItem,
                  {
                    label: 'Site settings…',
                    icon: <Settings />,
                    hint: current?.kind === 'site' ? 'Linked' : undefined,
                    ariaLabel:
                      current?.kind === 'site'
                        ? 'Site settings, a list of its own; the task is linked to one'
                        : 'Site settings, a list of its own',
                    onSelect: reopen('site')
                  }
                ]
              : []),
            ...removal
          ];
    menu.openAt(el, items, level === 'site' ? 'Link the task to a site setting' : 'Link the task', menuOpts);
  };

  /** The list's own options: narrow it to the page in view, copy it out, clear what is done. */
  /** Clear done acts on what the list shows: every done task, or while narrowed to a page only that page's. */
  const clearDone = () =>
    change(
      filtering ? lanes.done.map((t) => ({ type: 'task.remove' as const, taskId: t.id })) : [{ type: 'task.clearCompleted' }],
      'Clear completed project tasks'
    );
  const listMenu = (el: HTMLElement) => {
    const items2: MenuItem[] = [
      {
        label: pageId ? `Only tasks for ${pageName}` : 'Only tasks for this page',
        toggle: true,
        checked: filtering,
        disabled: !pageId,
        description: !pageId ? 'Open a page first.' : ai ? 'Up next for AI still shows every page.' : undefined,
        onSelect: () => setPageOnly(!filtering)
      },
      { separator: true },
      {
        label: 'Copy list as text',
        icon: <Copy />,
        onSelect: () => {
          const shown = filtering ? [...lanes.next, ...lanes.todo, ...lanes.done] : items;
          const text = shown
            .map((t) => `- [${t.done ? 'x' : ' '}] ${t.title}${ai && t.queued && !t.done ? ' (up next for AI)' : ''}`)
            .join('\n');
          void copyText(text).then((ok) => toast(ok ? 'Copied the to-do list.' : 'Couldn’t copy the to-do list.', ok ? 'info' : 'error'));
        }
      },
      ...(locked
        ? []
        : [{ label: 'Clear done', icon: <Trash2 />, disabled: !lanes.done.length, onSelect: () => gesture(clearDone) } as MenuItem])
    ];
    menu.openAt(el, items2, 'Task list options', { ...menuOpts, above: true });
  };

  const moreMenu = (task: ProjectTask, el: HTMLElement) => {
    const lane = laneOf(task);
    const group = laneItems(lane);
    const i = group.findIndex((t) => t.id === task.id);
    const items: MenuItem[] = [
      ...(ai && !task.done
        ? [
            {
              label: task.queued ? 'Take out of AI queue' : 'Line up for AI',
              icon: <Sparkles />,
              onSelect: () => setQueued(task, !task.queued, el)
            } as MenuItem,
            { separator: true } as MenuItem
          ]
        : []),
      { label: 'Move up', icon: <ArrowUp />, shortcut: isMac ? '⌥↑' : 'Alt+↑', disabled: i <= 0, onSelect: () => move(task, -1, el) },
      {
        label: 'Move down',
        icon: <ArrowDown />,
        shortcut: isMac ? '⌥↓' : 'Alt+↓',
        disabled: i >= group.length - 1,
        onSelect: () => move(task, 1, el)
      },
      { separator: true },
      {
        label: task.target ? 'Change link…' : 'Link to…',
        icon: <Link2 />,
        // The link's own menu, from the same button once this one has closed.
        onSelect: () => {
          if (linkFrame.current !== null) cancelAnimationFrame(linkFrame.current);
          linkFrame.current = requestAnimationFrame(() => {
            linkFrame.current = null;
            if (el.isConnected) linkMenu(task.target, el, (t) => setTarget(task, t));
          });
        }
      },
      ...(task.note || noteFor === task.id
        ? []
        : [
            {
              label: 'Add a note',
              icon: <StickyNote />,
              onSelect: () => {
                setNoteFor(task.id);
                if (noteFrame.current !== null) cancelAnimationFrame(noteFrame.current);
                noteFrame.current = requestAnimationFrame(() => {
                  noteFrame.current = null;
                  sectionRef.current?.querySelector<HTMLElement>(`[data-task="${CSS.escape(task.id)}"] .task-note textarea`)?.focus();
                });
              }
            }
          ]),
      { separator: true },
      { label: 'Remove task', icon: <Trash2 />, danger: true, onSelect: () => remove(task, el) }
    ];
    menu.openAt(el, items, 'Task actions', menuOpts);
  };

  const row = (task: ProjectTask, position?: number) => {
    const link = task.target && state ? taskTargetLabel(state, task.target) : null;
    const showNote = !!task.note || noteFor === task.id;
    const queued = ai && !!task.queued && !task.done;
    const onKeyDown = (e: KeyboardEvent<HTMLLIElement>) => {
      if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      e.preventDefault();
      move(task, e.key === 'ArrowUp' ? -1 : 1);
    };
    return (
      <li
        key={task.id}
        className={`task list-row${task.done ? ' done' : ''}${queued ? ' queued' : ''}${fresh.has(task.id) ? ' fresh' : ''}${checking.has(task.id) ? ' checking' : ''}`}
        data-lane={laneOf(task)}
        data-task={task.id}
        onKeyDown={locked ? undefined : onKeyDown}
      >
        {/* The order the AI takes them in, in the gutter every row keeps so the boxes line up across the lanes. */}
        <span className="task-place" aria-hidden="true">
          <span className="task-place-n">{position}</span>
          {/* The pointer's handle for reordering, in the same gutter, shown with the row. */}
          {!task.done && !locked && (
            // Pressing it leaves the focus where it was: it is a handle, not a control.
            <span className="task-grip" onPointerDown={(e) => startDrag(task, e)} onMouseDown={(e) => e.preventDefault()}>
              <GripVertical />
            </span>
          )}
        </span>
        <input
          type="checkbox"
          className="task-check row-check"
          checked={task.done || checking.has(task.id)}
          aria-label={task.done ? `Done: ${task.title}` : `${queued ? `Up next for AI, ${position}` : 'To do'}: ${task.title}`}
          disabled={locked}
          aria-disabled={hold && !locked ? true : undefined}
          aria-describedby={held}
          onChange={(e) => {
            const value = e.currentTarget.checked;
            const from = e.currentTarget;
            if (hold) return void toast(hold.text, 'info');
            const settle = () =>
              setChecking((cur) => {
                const out = new Set(cur);
                out.delete(task.id);
                return out;
              });
            if (!value) {
              // Unticked again within the moment: nothing was sent, so nothing is undone.
              const pending = ticks.current.get(task.id);
              if (pending !== undefined) {
                clearTimeout(pending);
                ticks.current.delete(task.id);
                settle();
                return;
              }
              // Reopened: the row moves back to its lane, and its checkbox there keeps the focus.
              gesture(async () => {
                if (!(await change([{ type: 'task.setDone', taskId: task.id, done: false }], 'Reopen project task'))) return;
                markFresh(task.id);
                focusTask(task.id, from);
              });
              return;
            }
            // Ticked off: the tick shows where it was made for a moment, then the row goes to Done and the focus stays
            // among the open tasks, on the next one in the lane (as a list app moves on to the next thing to do).
            const group = laneItems(laneOf(task));
            const i = group.findIndex((t) => t.id === task.id);
            const others = [...lanes.next, ...lanes.todo].filter((t) => t.id !== task.id && !ticks.current.has(t.id));
            const next =
              group.slice(i + 1).find((t) => !ticks.current.has(t.id)) ??
              group
                .slice(0, i)
                .reverse()
                .find((t) => !ticks.current.has(t.id)) ??
              others[0];
            setChecking((cur) => new Set(cur).add(task.id));
            const send = async () => {
              ticks.current.delete(task.id);
              const ok = await change([{ type: 'task.setDone', taskId: task.id, done: true }], 'Complete project task');
              if (!alive.current) return;
              settle();
              if (!ok) return;
              markFresh(task.id, false);
              // Nothing open left: the field for a new task, never after the task into Done.
              if (next) focusTask(next.id, from);
              else focusTask(undefined, from);
            };
            ticks.current.set(
              task.id,
              window.setTimeout(() => void send(), matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 280)
            );
          }}
        />
        <div className="task-body">
          {/* One line of text that wraps, as a note does, so a task written as a sentence reads whole at rest and while edited. */}
          <DraftInput
            wrap
            className="textarea task-title"
            ariaLabel="Task"
            value={task.title}
            limit={TEXT_LIMITS.taskTitle}
            quietCount
            keep={`task:${task.id}:title`}
            keepWhile={() => projectTasks(useStore.getState().snapshot?.state ?? {}).some((t) => t.id === task.id)}
            readOnly={locked}
            aria-describedby={
              [titleProblems[task.id] ? `${titleId}-${task.id}-problem` : '', held ?? ''].filter(Boolean).join(' ') || undefined
            }
            aria-invalid={!!titleProblems[task.id] || undefined}
            check={(v) => (v.trim() ? null : { message: 'A task needs a title. To take it off the list, remove it.' })}
            onProblem={(p) =>
              setTitleProblems((cur) => {
                if (p) return { ...cur, [task.id]: p.message };
                const { [task.id]: _gone, ...rest } = cur;
                return rest;
              })
            }
            onCommit={(v) => change([{ type: 'task.update', taskId: task.id, title: v.trim() }], 'Edit project task')}
          />
          {titleProblems[task.id] && (
            <p id={`${titleId}-${task.id}-problem`} className="field-error">
              {titleProblems[task.id]}
            </p>
          )}
          {showNote && (
            <div className="task-note">
              <DraftInput
                multiline
                rows={2}
                className="textarea"
                ariaLabel="Note"
                placeholder="A note about this task"
                value={task.note ?? ''}
                limit={TEXT_LIMITS.taskNote}
                quietCount
                keep={`task:${task.id}:note`}
                keepWhile={() => projectTasks(useStore.getState().snapshot?.state ?? {}).some((t) => t.id === task.id)}
                readOnly={locked}
                aria-describedby={held}
                onCommit={(v) => {
                  if (!v.trim() && !task.note) return setNoteFor(null);
                  return change([{ type: 'task.update', taskId: task.id, note: v.trim() ? v : null }], 'Edit project task note');
                }}
              />
            </div>
          )}
          {link && task.target && (
            <Tooltip label={link.gone ? undefined : link.text} clipped="span">
              <button
                type="button"
                className={`task-link${link.gone ? ' gone' : ''}`}
                onClick={() => {
                  const startOpening = useStore.getState().snapshot?.workspaceKey;
                  const still = () =>
                    alive.current && useStore.getState().snapshot?.workspaceKey === startOpening && !useStore.getState().modal;
                  void openTaskTarget(task.target!, still).then((ok) => {
                    if (ok && still()) onNavigate?.();
                  });
                }}
              >
                {link.gone ? <Unlink aria-hidden="true" /> : <ArrowUpRight aria-hidden="true" />}
                <span>{link.text}</span>
              </button>
            </Tooltip>
          )}
        </div>
        {!locked && (
          // Their own column, the same width at rest and pointed at, so a title never rewraps under them; the queue toggle
          // at its right end, where it stays on a lined-up task.
          <div className="task-actions row-actions">
            <Tooltip label="More">
              <button
                type="button"
                className="icon-btn sm task-more"
                aria-label={`Task actions: ${task.title}`}
                aria-disabled={hold ? true : undefined}
                aria-describedby={held}
                {...menu.triggerProps(`more:${task.id}`)}
                onClick={(e) => (hold ? toast(hold.text, 'info') : moreMenu(task, e.currentTarget))}
              >
                <Ellipsis />
              </button>
            </Tooltip>
            {ai && !task.done && (
              <Tooltip label={queued ? 'Take out of AI queue' : 'Line up for AI'}>
                <button
                  type="button"
                  className="icon-btn sm task-queue"
                  aria-label={queued ? `Take out of AI queue: ${task.title}` : `Line up for AI: ${task.title}`}
                  aria-disabled={hold ? true : undefined}
                  aria-describedby={held}
                  onClick={(e) => setQueued(task, !queued, e.currentTarget)}
                >
                  {queued ? <X /> : <Sparkles />}
                </button>
              </Tooltip>
            )}
          </div>
        )}
      </li>
    );
  };

  const handoff = () => {
    const s = getState().snapshot?.state;
    return s ? queuedTasksHandoff(s, taskLanes(projectTasks(s), true).next) : null;
  };
  const batch = Math.min(all.next.length, AI_BATCH_MAX);

  return (
    <div
      ref={sectionRef}
      className={`tasks-view${ai && !lanes.next.length ? ' queue-empty' : ''}`}
      role={panelId ? 'tabpanel' : undefined}
      id={panelId}
      aria-labelledby={panelId ? `${panelId}-tab` : undefined}
      data-tasks
    >
      <BlockedStatus block={hold} lifted="You can change the to-do list again." />
      {!locked && (
        <Composer
          full={items.length >= MAX_TASKS}
          ai={ai}
          hold={hold?.text ?? null}
          held={held}
          linkMenu={linkMenu}
          triggerProps={menu.triggerProps}
          inputRef={composerRef}
          draft={draft}
          onDraftChange={onDraftChange}
          pendingAdd={pendingAdd}
          onAdded={markFresh}
          defaultTarget={filtering && pageId ? { kind: 'page', pageId } : undefined}
        />
      )}
      {hold && <BlockedNote block={hold} id={heldId} live={false} />}
      <div className="tasks-scroll">
        {!items.length ? (
          <div className="notes-empty">
            <span className="notes-empty-tile" aria-hidden="true">
              <ListChecks />
            </span>
            <p className="notes-empty-title">{locked ? 'This project has no tasks' : 'Your to-do list for this site'}</p>
            {!locked && (
              <p>
                {ai
                  ? 'Private to you. Line tasks up and hand them to the AI together.'
                  : 'Private to you. Link a task to a page to come back to it.'}
              </p>
            )}
            {!locked && onDraftChange && (
              // A start, never a task: a chip only fills the field, where it can be changed before it is added.
              <div className="notes-starters" aria-label="Ideas to start with" role="group">
                {TASK_STARTERS.map((t) => (
                  <button
                    key={t}
                    type="button"
                    className="notes-starter"
                    onClick={() => {
                      onDraftChange((cur) => ({ ...cur, text: t, textRev: (cur.textRev ?? 0) + 1 }));
                      requestAnimationFrame(() => {
                        const el = composerRef.current;
                        if (!el?.isConnected) return;
                        el.focus();
                        el.setSelectionRange(el.value.length, el.value.length);
                      });
                    }}
                  >
                    {t}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <>
            {ai &&
              openCount > 0 &&
              (lanes.next.length ? (
                // The AI's lane is a card of its own that owns its one action: the lined-up tasks, in their order, go to
                // the AI panel's message box, ready to send.
                <section className="task-lane lane-card lane-next" aria-labelledby={`${titleId}-next`}>
                  <div className="notes-lane-head">
                    <Sparkles aria-hidden="true" />
                    <h3 id={`${titleId}-next`}>Up next for AI</h3>
                    <span className="notes-lane-count">{all.next.length}</span>
                    <AiHandoffButton
                      label={all.next.length > AI_BATCH_MAX ? `Work on first ${batch} with AI` : `Work on ${batch} with AI`}
                      className="btn btn-sm tasks-handoff"
                      request={handoff}
                      onOpened={onNavigate}
                    />
                  </div>
                  <ul className="task-list" aria-label="Up next for AI">
                    {lanes.next.map((t, i) => row(t, i + 1))}
                  </ul>
                </section>
              ) : (
                <section className="task-lane lane-next lane-next-empty" aria-labelledby={`${titleId}-next`}>
                  <Sparkles aria-hidden="true" />
                  <h3 id={`${titleId}-next`}>Up next for AI</h3>
                  <p className="lane-empty">
                    Use <Sparkles aria-hidden="true" />
                    <span className="sr-only">Line up for AI</span> beside a task to add it here.
                  </p>
                </section>
              ))}
            {dragging && ai && !lanes.todo.length && !filtering && (
              <section className="task-lane lane-todo-empty" aria-hidden="true">
                Back to To do
              </section>
            )}
            {(lanes.todo.length > 0 || (filtering && !(openCount === 0 && lanes.done.length > 0))) && (
              <section className="task-lane lane-card" aria-labelledby={`${titleId}-todo`}>
                <div className="notes-lane-head">
                  <h3 id={`${titleId}-todo`}>To do</h3>
                  <span className="notes-lane-count">{lanes.todo.length}</span>
                </div>
                {lanes.todo.length ? (
                  <ul className="task-list" aria-label="To do">
                    {lanes.todo.map((t) => row(t))}
                  </ul>
                ) : (
                  <p className="notes-empty-line">Nothing to do on {pageName}.</p>
                )}
              </section>
            )}
            {openCount === 0 && (!filtering || lanes.done.length > 0) && (
              <div className="notes-empty all-done">
                <span className="notes-empty-tile done" aria-hidden="true">
                  <CircleCheck />
                </span>
                <p className="notes-empty-title">{lanes.done.length === 1 ? 'The one task is done' : `All ${lanes.done.length} done`}</p>
              </div>
            )}
            {lanes.done.length > 0 && (
              <details className="notes-fold tasks-done" open={doneOpen} onToggle={(e) => setDoneOpen(e.currentTarget.open)}>
                <summary>
                  <ChevronRight className="notes-fold-mark" aria-hidden="true" />
                  Done <span className="notes-lane-count">{lanes.done.length}</span>
                </summary>
                {!locked && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost tasks-clear"
                    aria-disabled={hold ? true : undefined}
                    aria-describedby={held}
                    onClick={(e) => {
                      const from = e.currentTarget;
                      gesture(() => clearDone().then((r) => r && focusTask(undefined, from)));
                    }}
                  >
                    Clear done
                  </button>
                )}
                <ul className="task-list lane-card" aria-label="Done">
                  {lanes.done.map((t) => row(t))}
                </ul>
              </details>
            )}
          </>
        )}
      </div>
      <div className="notes-foot">
        {filtering ? (
          <span className="notes-foot-note filtering">
            <ListFilter aria-hidden="true" />
            <span>
              To do and Done for <b>{pageName}</b>
            </span>
            <button type="button" className="notes-foot-link" onClick={() => setPageOnly(false)}>
              Show all
            </button>
          </span>
        ) : (
          <span className="notes-foot-note">
            <Lock aria-hidden="true" />
            Only you see tasks
          </span>
        )}
        {items.length > 0 && (
          <Tooltip label="List options">
            <button
              type="button"
              className="icon-btn sm notes-foot-menu"
              aria-label="Task list options"
              {...menu.triggerProps('list')}
              onClick={(e) => listMenu(e.currentTarget)}
            >
              <Ellipsis />
            </button>
          </Tooltip>
        )}
      </div>
      <span className="sr-only" aria-live="polite">
        {said}
      </span>
      {menu.node}
    </div>
  );
}

/** A composer's box puts the caret in its field when it is pressed anywhere that is not a control, as the chat's does. */
export function caretToField(e: React.MouseEvent<HTMLElement>) {
  if ((e.target as Element).closest('button, a, input, textarea, select')) return;
  e.preventDefault();
  e.currentTarget.querySelector<HTMLTextAreaElement>('textarea')?.focus();
}

/** Where a task is typed: Enter adds it, with the link chosen for it, and leaves the field ready for the next. */
function Composer({
  full,
  ai,
  hold,
  held,
  linkMenu,
  triggerProps,
  inputRef,
  draft: controlledDraft,
  onDraftChange,
  pendingAdd,
  onAdded,
  defaultTarget
}: {
  /** A task it added, by ID, to draw arriving. */
  onAdded?: (id: string) => void;
  /** Where a new task leads when the author hasn't linked it: the page the list is narrowed to, so it stays in sight. */
  defaultTarget?: ProjectTaskTarget;
  full: boolean;
  ai: boolean;
  hold: string | null;
  held?: string;
  linkMenu: (current: ProjectTaskTarget | undefined, el: HTMLElement, choose: (t: ProjectTaskTarget | null) => void) => void;
  triggerProps: (key?: string) => object;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  draft?: TaskDraft;
  onDraftChange?: (next: TaskDraft | ((cur: TaskDraft) => TaskDraft)) => void;
  pendingAdd?: MutableRefObject<boolean>;
}) {
  const state = useStore((s) => s.snapshot?.state);
  const [localDraft, setLocalDraft] = useState<TaskDraft>({ text: '' });
  const draft = controlledDraft ?? localDraft;
  const setDraft = onDraftChange ?? setLocalDraft;
  const localPending = useRef(false);
  const pending = pendingAdd ?? localPending;
  const [problem, setProblem] = useState<string | null>(null);
  const problemId = useId();
  const { text } = draft;
  const target = draft.target === undefined ? defaultTarget : (draft.target ?? undefined);
  const queued = ai && !!draft.queued;
  const link = target && state ? taskTargetLabel(state, target) : null;
  const limitId = useId();
  // Counted as the note composer counts: from 80% of the limit, and past it the reason Add can't take it, while typing.
  const length = text.trim().length;
  const over = length > TEXT_LIMITS.taskTitle;
  const near = length >= TEXT_LIMITS.taskTitle * 0.8;
  const overId = useId();

  /** Adds the task to its lane; `forAi` (⌘↵) puts this one in Up next for AI whatever the toggle says. */
  const add = async (forAi = false) => {
    const title = text.trim();
    if (!title || pending.current) return;
    if (hold) return void toast(hold, 'info');
    if (full) return setProblem(`The to-do list holds at most ${MAX_TASKS} tasks. Clear done ones or remove some first.`);
    // Too long already says so in the foot, beside Add.
    if (title.length > TEXT_LIMITS.taskTitle) return;
    pending.current = true;
    const sent = { textRev: draft.textRev ?? 0, targetRev: draft.targetRev ?? 0 };
    const sentOpening = useStore.getState().snapshot?.workspaceKey;
    const from = document.activeElement;
    let r: unknown;
    let addedId = '';
    try {
      r = await applyOps(
        [
          {
            type: 'task.add',
            taskId: (addedId = newTaskId()),
            title,
            ...(target ? { target } : {}),
            ...(queued || (ai && forAi) ? { queued: true } : {})
          }
        ],
        'Add project task'
      );
    } finally {
      pending.current = false;
    }
    if (!r || useStore.getState().snapshot?.workspaceKey !== sentOpening) return;
    onAdded?.(addedId);
    // Only the revision that was sent is cleared: a task typed or retyped, or a link chosen, while it was being added
    // stays. Where it goes (To do, or Up next for AI) stays for the next.
    setDraft((cur) => ({
      ...cur,
      text: (cur.textRev ?? 0) === sent.textRev ? '' : cur.text,
      target: (cur.targetRev ?? 0) === sent.targetRev ? undefined : cur.target
    }));
    setProblem(null);
    // Added with the Add button: the field takes focus for the next task, as Enter leaves it there. Not when the author
    // went elsewhere meanwhile (the link button, another task).
    const at = document.activeElement;
    if (!at || at === document.body || at === from) inputRef.current?.focus();
  };

  // Choosing or dropping the link swaps the chip under the pointer: the field keeps the focus, ready for the task.
  const refocus = () =>
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (inputRef.current?.isConnected && (!at || at === document.body || at.getAttribute('role') === 'dialog')) inputRef.current.focus();
    });
  const setTarget = (t: ProjectTaskTarget | null) => {
    setDraft((cur) => ({ ...cur, target: t, targetRev: (cur.targetRev ?? 0) + 1 }));
    refocus();
  };
  const chooseLink = (e: React.MouseEvent<HTMLButtonElement>) => linkMenu(target, e.currentTarget, setTarget);
  return (
    <div className={`notes-composer task-composer${over ? ' over' : ''}`}>
      {/* The note composer's shape (NotesPopover.tsx): one frame holding a field a line high that grows with its text and,
          under it, a steady foot with where the task goes on the left and, once there is a task, its count and Add. */}
      <div className="notes-composer-box" onMouseDown={caretToField}>
        <textarea
          ref={inputRef}
          data-task-composer
          className="textarea"
          rows={1}
          placeholder={queued ? 'New task for the AI' : 'New task'}
          aria-label="New task"
          autoComplete="off"
          value={text}
          aria-invalid={problem || over ? true : undefined}
          aria-describedby={[limitId, over ? overId : '', problem ? problemId : '', held ?? ''].filter(Boolean).join(' ')}
          onChange={(e) => {
            const value = e.currentTarget.value.replace(/[\r\n]+/g, ' ');
            setDraft((cur) => ({ ...cur, text: value, textRev: (cur.textRev ?? 0) + 1 }));
            if (problem) setProblem(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !isImeComposing(e)) {
              e.preventDefault();
              void add(e.metaKey || e.ctrlKey);
            } else if (e.key === 'Escape' && !isImeComposing(e) && (text || draft.target)) {
              // The first Escape takes back what was typed and linked; the next puts the window away.
              e.preventDefault();
              e.stopPropagation();
              setDraft((cur) => ({
                ...cur,
                text: '',
                target: undefined,
                textRev: (cur.textRev ?? 0) + 1,
                targetRev: (cur.targetRev ?? 0) + 1
              }));
              setProblem(null);
            }
          }}
        />
        <div className="notes-composer-foot">
          {link ? (
            <span className="composer-chip set">
              <Tooltip label="Change link">
                <button
                  type="button"
                  className="composer-chip-main"
                  aria-label={`Change the new task’s link: ${link.text}`}
                  {...triggerProps('link:new')}
                  onClick={chooseLink}
                >
                  <ArrowUpRight aria-hidden="true" />
                  <span>{link.text}</span>
                </button>
              </Tooltip>
              <Tooltip label="Remove link">
                <button type="button" className="composer-chip-x" aria-label="Remove the new task’s link" onClick={() => setTarget(null)}>
                  <X />
                </button>
              </Tooltip>
            </span>
          ) : (
            <button
              type="button"
              className="composer-chip"
              aria-label="Link the new task to a page, post or setting"
              {...triggerProps('link:new')}
              onClick={chooseLink}
            >
              <Link2 aria-hidden="true" />
              Link
            </button>
          )}
          {/* Where the new task goes: To do, or straight into Up next for AI. */}
          {ai && (
            <Tooltip label={queued ? 'New tasks go to Up next for AI' : 'Line new tasks up for AI'}>
              <button
                type="button"
                className={`composer-chip${queued ? ' on' : ''}`}
                aria-pressed={queued}
                onClick={() => setDraft((cur) => ({ ...cur, queued: !cur.queued }))}
              >
                <Sparkles aria-hidden="true" />
                For AI
              </button>
            </Tooltip>
          )}
          <span id={limitId} className="sr-only">
            Up to {TEXT_LIMITS.taskTitle} characters.{ai && ` ${isMac ? 'Command' : 'Control'}+Enter adds it to Up next for AI.`}
          </span>
          {over ? (
            <span id={overId} className="notes-composer-count over">
              {length - TEXT_LIMITS.taskTitle} too many
            </span>
          ) : (
            near && (
              <span className="notes-composer-count" aria-hidden="true">
                {TEXT_LIMITS.taskTitle - length} left
              </span>
            )
          )}
          <span className="sr-only" aria-live="polite">
            {over
              ? `${length - TEXT_LIMITS.taskTitle} characters too many`
              : near
                ? `${TEXT_LIMITS.taskTitle - length} characters left`
                : ''}
          </span>
          {/* At rest, the keys that add; once there is a task, its count and Add in the same place. */}
          {!text.trim() && (
            <span className="notes-keys" aria-hidden="true">
              <kbd className="kbd">↵</kbd> add
              {ai && !queued && (
                <>
                  <kbd className="kbd gap">{isMac ? '⌘' : 'Ctrl'}</kbd>
                  <kbd className="kbd">↵</kbd> for AI
                </>
              )}
            </span>
          )}
          {text.trim() && (
            <button
              type="button"
              className="btn btn-sm btn-primary notes-composer-submit"
              aria-disabled={hold || over ? true : undefined}
              aria-describedby={[held ?? '', over ? overId : ''].filter(Boolean).join(' ') || undefined}
              onClick={() => void add()}
            >
              Add
            </button>
          )}
        </div>
      </div>
      {problem && (
        <p id={problemId} className="field-error" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
