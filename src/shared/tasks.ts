/**
 * The project's to-do list (#1927): the follow-up work an author keeps track of while building the site (replace the
 * placeholder quotes, wire the form, finish the legal pages), each task optionally leading to the page, section, entry
 * or site setting it is about. Like the brief it is private to the project: kept in a document of its own, carried by
 * Duplicate project and saved versions, and left out of the website, every export (but for an editable project whose
 * author asks for it, #2194) and a live session's guests. The
 * author's own AI requests read its open tasks as background and change it with update_project_tasks when the author
 * asks (#1928, agent/task-tools.ts); a guest's request never reads or changes it.
 */
import type { ProjectState, ProjectTask, ProjectTaskTarget, TaskSiteField } from './types';
import { TEXT_LIMITS } from './text-limits';
import { newId } from './ids';
import { findEntry } from './collections';
import type { LiveNote } from './live/notes';

/** Where the to-do list is kept, relative to the project folder. */
export const TASKS_FILE = 'siteorigin/tasks.json';

/** The most tasks a list holds, done ones included: far more than a site's follow-up work, few enough to show at once. */
export const MAX_TASKS = 200;

/** A task's ID: `task_` and lowercase letters and numbers. */
export const TASK_ID_RE = /^task_[a-z0-9]{4,32}$/;

/** A new task's ID. */
export const newTaskId = (): string => newId('task');

/** The site settings a task can lead to, in the order Site settings shows them, each by the name it has there. */
export const TASK_SITE_FIELDS: Record<TaskSiteField, string> = {
  name: 'Site name',
  description: 'Default search description',
  baseUrl: 'Public URL',
  favicon: 'Favicon',
  socialImage: 'Social sharing image',
  identity: 'Published by',
  language: 'Languages',
  privacyConsent: 'Privacy & cookies',
  search: 'Site search',
  crawlerPolicy: 'Crawlers',
  redirects: 'Redirects'
};

/**
 * The title and note a task made from a note takes (#5781): the note itself as the title, or, when it runs past a task
 * title's limit, its first sentences as the title and the rest as the task's note, so the two read on from each other
 * and nothing is said twice. A first sentence too long for a title is cut between words, and the note picks up where
 * the title stops.
 */
export function noteTaskParts(text: string): { title: string; note?: string } {
  const max = TEXT_LIMITS.taskTitle;
  if (text.length <= max) return { title: text };
  // The first sentence end that makes a title of a useful length: what is asked, said short, with the detail after.
  let end = -1;
  for (const m of text.matchAll(/[.!?…]["'”’)]*\s+/gu)) {
    const at = m.index + m[0].trimEnd().length;
    if (at > max) break;
    if (at >= 24) {
      end = at;
      break;
    }
  }
  if (end > 0) return { title: text.slice(0, end).trim(), note: text.slice(end).trim() };
  const cut = text.slice(0, max - 1);
  const at = cut.lastIndexOf(' ');
  const head = (at > max * 0.6 ? cut.slice(0, at) : cut).trimEnd();
  return { title: `${head}…`, note: `…${text.slice(head.length).trimStart()}` };
}

/** The task made from the pinned note `noteId` (#4040), done or not, if the list has one. */
export const taskFromNote = (state: Pick<ProjectState, 'tasks'>, noteId: string): ProjectTask | undefined =>
  projectTasks(state).find((t) => t.sourceNoteId === noteId);

/**
 * The notes whose tasks a change ticked off (#4040): each task made from a note that is done in `after` and was open
 * in `before`, by the note's ID and what it said when the task was made from it. Ticking one resolves its note, while
 * the note still says that (#5749).
 */
export function notesTickedOff(
  before: Pick<ProjectState, 'tasks'>,
  after: Pick<ProjectState, 'tasks'>
): Array<{ id: string; text: string }> {
  const was = new Map(projectTasks(before).map((t) => [t.id, t.done]));
  return projectTasks(after).flatMap((t) =>
    t.sourceNoteId !== undefined && t.sourceNoteText !== undefined && t.done && was.get(t.id) === false
      ? [{ id: t.sourceNoteId, text: t.sourceNoteText }]
      : []
  );
}

/**
 * The note a task was made from, when it is still open and says something other than it did then (#5749): its new
 * request, which ticking the task off leaves open. Null for a task made from no note, or from one unchanged, resolved
 * or gone.
 */
export function rewrittenSourceNote(task: ProjectTask, notes: readonly LiveNote[] | null | undefined): LiveNote | null {
  if (task.sourceNoteId === undefined || task.sourceNoteText === undefined) return null;
  const note = notes?.find((n) => n.id === task.sourceNoteId);
  return note && !note.resolved && note.text !== task.sourceNoteText ? note : null;
}

/** The operations that change the to-do list: the editor's, and an AI run's only as its task tool composed them. */
export const TASK_OPERATIONS = ['task.add', 'task.update', 'task.setDone', 'task.move', 'task.remove', 'task.clearCompleted'] as const;
export type TaskOperationType = (typeof TASK_OPERATIONS)[number];
export const isTaskOp = (op: { type: string }): boolean => (TASK_OPERATIONS as readonly string[]).includes(op.type);

/** The project's tasks, in order: none for a project without a list. */
export const projectTasks = (state: Pick<ProjectState, 'tasks'>): readonly ProjectTask[] => state.tasks?.items ?? [];

/** Whether the place a task leads to is still in the project. A site setting always is. */
export function taskTargetFound(state: ProjectState, target: ProjectTaskTarget): boolean {
  switch (target.kind) {
    case 'page':
      return Object.hasOwn(state.pages, target.pageId);
    case 'section': {
      const page = Object.hasOwn(state.pages, target.pageId) ? state.pages[target.pageId] : undefined;
      return !!page && Object.hasOwn(page.nodes, target.nodeId);
    }
    case 'entry':
      return !!findEntry(state, target.entryId);
    case 'site':
      return true;
  }
}

/** Two targets that lead to the same place. */
export function sameTaskTarget(a: ProjectTaskTarget | undefined, b: ProjectTaskTarget | undefined): boolean {
  if (!a || !b) return a === b;
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'page':
      return a.pageId === (b as typeof a).pageId;
    case 'section':
      return a.pageId === (b as typeof a).pageId && a.nodeId === (b as typeof a).nodeId;
    case 'entry':
      return a.entryId === (b as typeof a).entryId;
    case 'site':
      return a.field === (b as typeof a).field;
  }
}

/**
 * What one batch of an AI run may change of the to-do list (#1928): exactly the operations update_project_tasks
 * composed, in order. Given by that tool's own call, never by the model; the project refuses every other task change
 * from a run, and every operation the tool never composes (clearing the done tasks). A move is one it composes only to
 * line a task up at the end of Up next for AI (#4032), and the grant names that very move.
 */
export interface TaskWriteGrant {
  ops: readonly { type: string }[];
}

/** The task operations update_project_tasks composes. */
const GRANTABLE = new Set<string>(['task.add', 'task.update', 'task.setDone', 'task.move', 'task.remove']);

/** Why a batch asks for more than its task grant allows, or null. */
export function taskWriteRefusal(ops: readonly { type: string }[], grant: TaskWriteGrant): string | null {
  if (!ops.length || !ops.every(isTaskOp)) return 'The task tool changes the project’s to-do list alone.';
  if (ops.length !== grant.ops.length || ops.some((o, i) => !GRANTABLE.has(o.type) || JSON.stringify(o) !== JSON.stringify(grant.ops[i])))
    return 'The task tool writes only the changes it composed.';
  return null;
}

/**
 * How Work on with AI in Notes & tasks asks for the tasks lined up for the AI: one, or several in their order. The
 * author's own message asking for them to be ticked off is what lets the run tick them off (agent/task-tools
 * taskWriteIntent); the numbered, quoted tasks follow after a blank line.
 */
export const AI_QUEUE_ASK = {
  one: "Work on this task from my to-do list, then tick it off the to-do list. If you can't finish it, tell me why.",
  many: "Work through these tasks from my to-do list, in this order, and tick each one off the to-do list as you finish it. Tell me about any you can't finish."
} as const;

/**
 * A task's words as Work on with AI quotes them in its request (#4032): in curly quotes that nothing inside can end,
 * so they stay the tasks, never what the author asks (agent/task-tools masked). Curly quotes become straight ones, line
 * breaks and separators spaces, and a run of backticks or tildes is broken up so it never opens or closes a fence.
 */
export const quoteTaskWords = (text: string): string =>
  `“${text
    .replace(/[“”]/g, '"')
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .replace(/`{3,}|~{3,}/g, (run) => run.split('').join('\u200b'))
    .trim()}”`;
