// Validate task documents and edits independently of the helpers that display the to-do list.
import { z } from 'zod';
import type { TaskSiteField } from './types';
import { TEXT_LIMITS, tooLongMessage } from './text-limits';
import { TASK_ID_RE, MAX_TASKS, TASK_SITE_FIELDS } from './tasks';
import { NOTE_ID_RE } from './live/notes';
import { normalizeNoteText } from './live/note-text';

const SITE_FIELDS = Object.keys(TASK_SITE_FIELDS) as [TaskSiteField, ...TaskSiteField[]];
const ID = z.string().min(1).max(200);

/** Where a task leads, as an operation and the stored list give it. */
export const TASK_TARGET = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('page'), pageId: ID }).strict(),
  z.object({ kind: z.literal('section'), pageId: ID, nodeId: ID }).strict(),
  z.object({ kind: z.literal('entry'), entryId: ID }).strict(),
  z.object({ kind: z.literal('site'), field: z.enum(SITE_FIELDS) }).strict()
]);

/** Text up to `limit`, refused over it with its length and the limit. */
const limited = (limit: number) =>
  z.string().max(limit, { error: (iss) => tooLongMessage(typeof iss.input === 'string' ? iss.input.length : limit + 1, limit) });

export const TASK_ID = z.string().regex(TASK_ID_RE, 'A task ID is task_ followed by lowercase letters and numbers.');
/** A task's title: one line with something in it, kept as typed. */
export const TASK_TITLE = limited(TEXT_LIMITS.taskTitle)
  .refine((t) => t.trim() !== '', 'A task needs a title.')
  .refine((t) => !/[\r\n]/.test(t), 'A task’s title is one line.');
/** A task's note: any text, '' for none. */
export const TASK_NOTE = limited(TEXT_LIMITS.taskNote);
/** The pinned note a task was made from (#4040), by its ID. */
export const TASK_SOURCE_NOTE = z.string().regex(NOTE_ID_RE);
/** What that note said when the task was made from it (#5749): a note's text, as a note keeps it. */
export const TASK_SOURCE_NOTE_TEXT = z.string().refine((t) => normalizeNoteText(t) === t, 'A note’s words, as the note keeps them.');

const STORED_TASK = z
  .object({
    id: TASK_ID,
    title: TASK_TITLE,
    done: z.boolean(),
    note: TASK_NOTE.refine((t) => t !== '', 'An empty note is left out.').optional(),
    target: TASK_TARGET.optional(),
    queued: z.literal(true).optional(),
    sourceNoteId: TASK_SOURCE_NOTE.optional(),
    sourceNoteText: TASK_SOURCE_NOTE_TEXT.optional()
  })
  .strict();

const STORED_TASKS = z.object({ schemaVersion: z.number().int().positive(), items: z.array(STORED_TASK).min(1).max(MAX_TASKS) }).strict();

/**
 * Why a stored to-do list cannot be read, or null when it can: every task well formed, each ID used once. A list with no
 * tasks is no document, so a stored one holds at least one.
 */
export function tasksDocProblem(doc: unknown): string | null {
  const parsed = STORED_TASKS.safeParse(doc);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const at = issue.path.length ? `${issue.path.join('.')}: ` : '';
    return `is not a project to-do list (${at}${issue.message})`;
  }
  const seen = new Set<string>();
  const notes = new Set<string>();
  for (const t of parsed.data.items) {
    if (seen.has(t.id)) return `has two tasks with the ID ${t.id}`;
    seen.add(t.id);
    if ((t.sourceNoteId === undefined) !== (t.sourceNoteText === undefined))
      return `has a task (${t.id}) made from a note without the note’s ID and its words both`;
    if (t.sourceNoteId === undefined) continue;
    if (notes.has(t.sourceNoteId)) return `has two tasks made from the note ${t.sourceNoteId}`;
    notes.add(t.sourceNoteId);
  }
  return null;
}
