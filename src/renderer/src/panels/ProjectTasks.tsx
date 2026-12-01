import './ProjectTasks.css';
/**
 * The project's to-do list (#1927, moved into the toolbar's Notes & tasks popover in #2890): the follow-up work the
 * author keeps track of while building the site, each task optionally leading to the page, section, entry or site
 * setting it is about. It is the project's own, edited like everything else (undo, History) and never reaching
 * visitors, an export or a collaborator. The author's own AI requests read its open tasks, and change it when asked
 * (#1928).
 *
 * Typing a task and pressing Enter adds it and leaves the field ready for the next. A task's title and note are edited
 * where they show; ticking, moving (its menu, or Alt+Up and Alt+Down), linking and removing are gestures, which wait
 * while the project is read-only or the AI is changing it, as every gesture does.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type MutableRefObject, type RefObject } from 'react';
import { ArrowDown, ArrowUp, ArrowUpRight, Ellipsis, Link2, ListTodo, StickyNote, Trash2, Unlink, X } from 'lucide-react';
import type { EditOperation } from '@shared/ops';
import type { ProjectTask, ProjectTaskTarget } from '@shared/types';
import { MAX_TASKS, newTaskId, projectTasks } from '@shared/tasks';
import { TEXT_LIMITS, tooLongMessage } from '@shared/text-limits';
import { applyOps, projectHistory, toast, useStore } from '../store';
import { BlockedNote, BlockedStatus, useProjectBlock } from '../components/BlockedNote';
import { DraftInput, openDialogs, useDialogOpen, useMenu, type MenuItem } from '../components/ui';
import { focusedSurface } from '../lib/history';
import { isImeComposing } from '../lib/ime';
import { openTaskTarget, taskGroups, taskLinkChoices, taskTargetLabel } from '../lib/project-tasks';

/** Unsubmitted new-task text and optional target, lifted so closing and reopening a popover keeps it for the opening. */
export interface TaskDraft {
  text: string;
  target?: ProjectTaskTarget;
  textRev?: number;
  targetRev?: number;
}

export interface ProjectTasksProps {
  heading?: string;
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

export function ProjectTasks(props: ProjectTasksProps = {}) {
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  if (opening === undefined) return null;
  // Keyed by the project's opening: a task typed in one project never shows in the next.
  return <TaskList key={opening} {...props} />;
}

/** One History step for a change to the list; each label says what was done, never what a task says. */
const change = (ops: EditOperation[], label: string) => applyOps(ops, label);

function TaskList({ heading = 'Project tasks', portalOwner, onNavigate, draft, onDraftChange, pendingAdd, openedWritable }: ProjectTasksProps) {
  const state = useStore((s) => s.snapshot?.state);
  const readOnly = useStore((s) => s.snapshot?.readOnly ?? null);
  // As the brief: a project opened read-only shows its tasks read-only, while fields that were editable stay so if it
  // becomes read-only later, so text being typed is never swapped out from under the author.
  const editable = useRef(!!openedWritable);
  if (!readOnly || openedWritable) editable.current = true;
  const locked = !!readOnly && !editable.current;
  const hold = useProjectBlock('change the to-do list');
  const heldId = useId();
  const held = hold ? heldId : undefined;
  const items = state ? projectTasks(state) : [];
  const { open, done } = taskGroups(items);
  const menu = useMenu();
  const asking = useDialogOpen();
  const sectionRef = useRef<HTMLElement>(null);
  const composerRef = useRef<HTMLInputElement>(null);
  const focusFrame = useRef<number | null>(null);
  const noteFrame = useRef<number | null>(null);
  const present = items.map((t) => t.id).join(' ');
  const [noteFor, setNoteFor] = useState<string | null>(null);
  // Why each task's title as typed can't be saved (it is empty), by task, shown under it.
  const [titleProblems, setTitleProblems] = useState<Record<string, string>>({});
  const titleId = useId();
  // A modal taking over the window must also dismiss any portalled child menu opened from inside the popover.
  useEffect(() => {
    if (asking) menu.close();
  }, [asking, menu.close]);
  useEffect(
    () => () => {
      if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
      if (noteFrame.current !== null) cancelAnimationFrame(noteFrame.current);
    },
    []
  );
  // A task that leaves the list takes its title's refusal with it: undoing its removal brings back the saved title.
  useEffect(() => {
    const ids = new Set(present.split(' '));
    setTitleProblems((cur) => (Object.keys(cur).every((id) => ids.has(id)) ? cur : Object.fromEntries(Object.entries(cur).filter(([id]) => ids.has(id)))));
  }, [present]);

  /**
   * Focus a task's checkbox (or the field for a new task) once a change to the list has landed: the row it was on has
   * moved to the other group, or gone. Only while focus is where the change was asked from (`from`), or was dropped with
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
      const el = id ? root.querySelector<HTMLElement>(`[data-task="${CSS.escape(id)}"] .task-check`) : null;
      (el ?? composerRef.current)?.focus();
    });
  };

  /** A gesture, refused (and the reason said) while the project is held. */
  const gesture = (run: () => unknown) => {
    if (hold) return void toast(hold.text, 'info');
    void run();
  };

  const move = (task: ProjectTask, by: -1 | 1, opener?: Element | null) => {
    const group = task.done ? done : open;
    const i = group.findIndex((t) => t.id === task.id);
    const anchor = group[i + by];
    if (!anchor) return;
    const from = opener ?? document.activeElement;
    gesture(async () => {
      if (await change([{ type: 'task.move', taskId: task.id, anchorId: anchor.id, side: by < 0 ? 'before' : 'after' }], 'Move project task')) focusTask(task.id, from);
    });
  };
  const remove = (task: ProjectTask, opener?: Element | null) => {
    const group = task.done ? done : open;
    const i = group.findIndex((t) => t.id === task.id);
    const next = group[i + 1] ?? group[i - 1];
    const from = opener ?? document.activeElement;
    gesture(async () => {
      if (await change([{ type: 'task.remove', taskId: task.id }], 'Remove project task')) focusTask(next?.id, from);
    });
  };
  const setTarget = (task: ProjectTask, target: ProjectTaskTarget | null) => gesture(() => change([{ type: 'task.update', taskId: task.id, target }], target ? 'Link project task' : 'Unlink project task'));
  const menuOpts = portalOwner ? { portalOwner } : undefined;

  const moreMenu = (task: ProjectTask, el: HTMLElement) => {
    const group = task.done ? done : open;
    const i = group.findIndex((t) => t.id === task.id);
    const items: MenuItem[] = [
      { label: 'Move up', icon: <ArrowUp />, shortcut: '⌥↑', disabled: i <= 0, onSelect: () => move(task, -1, el) },
      { label: 'Move down', icon: <ArrowDown />, shortcut: '⌥↓', disabled: i >= group.length - 1, onSelect: () => move(task, 1, el) },
      { separator: true },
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
      { label: 'Remove task', icon: <Trash2 />, danger: true, onSelect: () => remove(task, el) }
    ];
    menu.openAt(el, items, 'Task actions', menuOpts);
  };

  const linkMenu = (current: ProjectTaskTarget | undefined, el: HTMLElement, choose: (t: ProjectTaskTarget | null) => void) => {
    const { here, pages, entries, site } = taskLinkChoices();
    const pick = (c: { label: string; hint?: string; target: ProjectTaskTarget }): MenuItem => ({ label: c.label, hint: c.hint, onSelect: () => choose(c.target) });
    const items: MenuItem[] = [
      ...(here.length ? [{ heading: 'Link to' } as MenuItem, ...here.map(pick)] : []),
      ...(pages.length ? [{ heading: 'Pages' } as MenuItem, ...pages.map(pick)] : []),
      ...entries.flatMap((g) => [{ heading: g.heading } as MenuItem, ...g.choices.map(pick)]),
      { heading: 'Site settings' },
      ...site.map(pick),
      ...(current ? [{ separator: true } as MenuItem, { label: 'Remove link', icon: <Unlink />, onSelect: () => choose(null) }] : [])
    ];
    menu.openAt(el, items, 'Link the task', menuOpts);
  };

  const row = (task: ProjectTask) => {
    const link = task.target && state ? taskTargetLabel(state, task.target) : null;
    const showNote = !!task.note || noteFor === task.id;
    const onKeyDown = (e: KeyboardEvent<HTMLLIElement>) => {
      if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      e.preventDefault();
      move(task, e.key === 'ArrowUp' ? -1 : 1);
    };
    return (
      <li key={task.id} className={`task${task.done ? ' done' : ''}`} data-task={task.id} onKeyDown={locked ? undefined : onKeyDown}>
        <input
          type="checkbox"
          className="task-check"
          checked={task.done}
          aria-label={task.done ? `Done: ${task.title}` : `To do: ${task.title}`}
          disabled={locked}
          aria-disabled={hold && !locked ? true : undefined}
          aria-describedby={held}
          onChange={(e) => {
            const value = e.currentTarget.checked;
            const from = e.currentTarget;
            // The row moves to the other group: its checkbox there keeps the focus.
            gesture(async () => (await change([{ type: 'task.setDone', taskId: task.id, done: value }], value ? 'Complete project task' : 'Reopen project task')) && focusTask(task.id, from));
          }}
        />
        <div className="task-body">
          <DraftInput
            className="input task-title"
            ariaLabel="Task"
            value={task.title}
            limit={TEXT_LIMITS.taskTitle}
            quietCount
            keep={`task:${task.id}:title`}
            keepWhile={() => projectTasks(useStore.getState().snapshot?.state ?? {}).some((t) => t.id === task.id)}
            readOnly={locked}
            aria-describedby={[titleProblems[task.id] ? `${titleId}-${task.id}-problem` : '', held ?? ''].filter(Boolean).join(' ') || undefined}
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
            <button
              type="button"
              className={`task-link${link.gone ? ' gone' : ''}`}
              title={link.gone ? undefined : `Open ${link.text}`}
              onClick={() =>
                void openTaskTarget(task.target!).then((ok) => {
                  if (ok) onNavigate?.();
                })
              }
            >
              {link.gone ? <Unlink aria-hidden="true" /> : <ArrowUpRight aria-hidden="true" />}
              <span>{link.text}</span>
            </button>
          )}
        </div>
        {!locked && (
          <div className="task-actions">
            <button
              type="button"
              className="icon-btn sm"
              aria-label={task.target ? 'Change link' : 'Link to a page, post or setting'}
              title={task.target ? 'Change link' : 'Link'}
              aria-disabled={hold ? true : undefined}
              aria-describedby={held}
              {...menu.triggerProps(`link:${task.id}`)}
              onClick={(e) => (hold ? toast(hold.text, 'info') : linkMenu(task.target, e.currentTarget, (t) => setTarget(task, t)))}
            >
              <Link2 />
            </button>
            <button type="button" className="icon-btn sm" aria-label="Task actions" title="More" aria-disabled={hold ? true : undefined} aria-describedby={held} {...menu.triggerProps(`more:${task.id}`)} onClick={(e) => (hold ? toast(hold.text, 'info') : moreMenu(task, e.currentTarget))}>
              <Ellipsis />
            </button>
          </div>
        )}
      </li>
    );
  };

  // Undo and Redo from non-text task controls (checkboxes, buttons, links) undo the project even while hosted inside
  // the toolbar popover, where `openMenus.count` suppresses Editor's global listener. Text fields keep native Undo.
  const onSectionKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.defaultPrevented || isImeComposing(e) || menu.isOpen || openDialogs.length) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (!mod || e.altKey || (key !== 'z' && key !== 'y')) return;
    if (focusedSurface(e.target as HTMLElement) === 'text') return;
    e.preventDefault();
    e.stopPropagation();
    projectHistory(key === 'y' || e.shiftKey ? 'redo' : 'undo');
  };

  return (
    <section ref={sectionRef} className="tasks" aria-labelledby={titleId} data-tasks onKeyDown={onSectionKeyDown}>
      <div className="tasks-head">
        <ListTodo aria-hidden="true" />
        <h3 id={titleId} tabIndex={-1} data-tasks-heading>
          {heading}
        </h3>
        <span className="tasks-count">{items.length ? `${open.length} to do` : 'Private · not in website'}</span>
      </div>
      <BlockedStatus block={hold} lifted="You can change the to-do list again." />
      {hold && <BlockedNote block={hold} id={heldId} live={false} />}
      {!locked && <Composer full={items.length >= MAX_TASKS} hold={hold?.text ?? null} held={held} linkMenu={linkMenu} triggerProps={menu.triggerProps} inputRef={composerRef} draft={draft} onDraftChange={onDraftChange} pendingAdd={pendingAdd} />}
      {open.length > 0 && (
        <ul className="task-list" aria-label="To do">
          {open.map(row)}
        </ul>
      )}
      {!items.length && <p className="tasks-empty">{locked ? 'This project has no tasks.' : 'Follow-up work for this site, such as replacing a placeholder quote or finishing a legal page. Link a task to where it’s done.'}</p>}
      {done.length > 0 && (
        <>
          <div className="tasks-done-head">
            <h4>Completed ({done.length})</h4>
            {!locked && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                aria-disabled={hold ? true : undefined}
                aria-describedby={held}
                onClick={(e) => {
                  const from = e.currentTarget;
                  gesture(() => change([{ type: 'task.clearCompleted' }], 'Clear completed project tasks').then((r) => r && focusTask(undefined, from)));
                }}
              >
                Clear completed
              </button>
            )}
          </div>
          <ul className="task-list" aria-label="Completed">
            {done.map(row)}
          </ul>
        </>
      )}
      {menu.node}
    </section>
  );
}

/** Where a task is typed: Enter adds it, with the link chosen for it, and leaves the field ready for the next. */
function Composer({
  full,
  hold,
  held,
  linkMenu,
  triggerProps,
  inputRef,
  draft: controlledDraft,
  onDraftChange,
  pendingAdd
}: {
  full: boolean;
  hold: string | null;
  held?: string;
  linkMenu: (current: ProjectTaskTarget | undefined, el: HTMLElement, choose: (t: ProjectTaskTarget | null) => void) => void;
  triggerProps: (key?: string) => object;
  inputRef: RefObject<HTMLInputElement | null>;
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
  const { text, target } = draft;
  const link = target && state ? taskTargetLabel(state, target) : null;

  const add = async () => {
    const title = text.trim();
    if (!title || pending.current) return;
    if (hold) return void toast(hold, 'info');
    if (full) return setProblem(`The to-do list holds at most ${MAX_TASKS} tasks. Clear completed ones or remove some first.`);
    if (title.length > TEXT_LIMITS.taskTitle) return setProblem(tooLongMessage(title.length, TEXT_LIMITS.taskTitle));
    pending.current = true;
    const sent = { textRev: draft.textRev ?? 0, targetRev: draft.targetRev ?? 0 };
    const sentOpening = useStore.getState().snapshot?.workspaceKey;
    const from = document.activeElement;
    let r: unknown;
    try {
      r = await applyOps([{ type: 'task.add', taskId: newTaskId(), title, ...(target ? { target } : {}) }], 'Add project task');
    } finally {
      pending.current = false;
    }
    if (!r || useStore.getState().snapshot?.workspaceKey !== sentOpening) return;
    // Only the revision that was sent is cleared: a task typed or retyped, or a link chosen, while it was being added stays.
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

  return (
    <div className="task-composer">
      <div className="task-composer-row">
        <input
          ref={inputRef}
          data-task-composer
          className="input"
          type="text"
          placeholder="Add a task"
          aria-label="New task"
          autoComplete="off"
          value={text}
          aria-invalid={problem ? true : undefined}
          aria-describedby={[problem ? problemId : '', held ?? ''].filter(Boolean).join(' ') || undefined}
          onChange={(e) => {
            const value = e.currentTarget.value.replace(/[\r\n]+/g, ' ');
            setDraft((cur) => ({ ...cur, text: value, textRev: (cur.textRev ?? 0) + 1 }));
            if (problem) setProblem(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !isImeComposing(e)) {
              e.preventDefault();
              void add();
            } else if (e.key === 'Escape' && !isImeComposing(e) && (text || target)) {
              e.preventDefault();
              e.stopPropagation();
              setDraft((cur) => ({ text: '', target: undefined, textRev: (cur.textRev ?? 0) + 1, targetRev: (cur.targetRev ?? 0) + 1 }));
              setProblem(null);
            }
          }}
        />
        <button
          type="button"
          className="icon-btn sm"
          aria-label={target ? 'Change the new task’s link' : 'Link the new task to a page, post or setting'}
          title="Link"
          {...triggerProps('link:new')}
          onClick={(e) => linkMenu(target, e.currentTarget, (t) => setDraft((cur) => ({ ...cur, target: t ?? undefined, targetRev: (cur.targetRev ?? 0) + 1 })))}
        >
          <Link2 />
        </button>
        <button type="button" className="btn btn-sm" aria-disabled={hold || !text.trim() ? true : undefined} aria-describedby={held} onClick={() => void add()}>
          Add
        </button>
      </div>
      {link && (
        <div className="task-composer-link">
          <ArrowUpRight aria-hidden="true" />
          <span>{link.text}</span>
          <button type="button" className="icon-btn sm" aria-label="Remove the new task’s link" title="Remove link" onClick={() => setDraft((cur) => ({ ...cur, target: undefined, targetRev: (cur.targetRev ?? 0) + 1 }))}>
            <X />
          </button>
        </div>
      )}
      {problem && (
        <p id={problemId} className="field-error" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
