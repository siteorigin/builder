import { join } from 'node:path';
import { z } from 'zod';
import { MAX_NOTES, MAX_NOTES_BYTES, NOTE_SCHEMA } from '@shared/live/notes';
import { tasksDocProblem } from '@shared/task-schemas';
import { TASKS_FILE } from '@shared/tasks';
import type { ProjectTasksDoc } from '@shared/types';
import { readRegularFile } from './packs/files';

/**
 * What is open in a project's Notes & tasks, read from its folder for its Welcome card (#5310) without opening it: its
 * to-do list (`siteorigin/tasks.json`) and its pinned notes (`.siteorigin/notes.json`), counted as the toolbar counts
 * them. A note an open task was made from is that task's, and counted once, as the task.
 */
export interface OpenWork {
  tasks: number;
  notes: number;
}

/** The most of either file a card reads: past the most either can hold (MAX_TASKS tasks, each note at its longest in any script). */
const MAX_TASKS_BYTES = 8 * 1024 * 1024;
const MAX_NOTES_FILE_BYTES = MAX_NOTES_BYTES * 2;

const NOTES_FILE = z.object({ notes: z.array(NOTE_SCHEMA).max(MAX_NOTES) }).strict();

/** The file at `abs` as JSON, or undefined when there is none, or none that is a plain file within `max` bytes and JSON. */
async function readJson(abs: string, max: number): Promise<unknown> {
  try {
    return JSON.parse((await readRegularFile(abs, max)).toString('utf8'));
  } catch {
    return undefined;
  }
}

/** The tasks to do and notes open in the project in `dir`: none of either the editor wouldn't read as the project's. */
export async function openWork(dir: string): Promise<OpenWork> {
  const [tasksDoc, notesDoc] = await Promise.all([
    readJson(join(dir, TASKS_FILE), MAX_TASKS_BYTES),
    readJson(join(dir, '.siteorigin', 'notes.json'), MAX_NOTES_FILE_BYTES)
  ]);
  const open =
    tasksDoc !== undefined && tasksDocProblem(tasksDoc) === null ? (tasksDoc as ProjectTasksDoc).items.filter((t) => !t.done) : [];
  // A note an open task was made from is that task's work, while it still says what it did then (#5749).
  const tasked = new Map(open.flatMap((t) => (t.sourceNoteId === undefined ? [] : [[t.sourceNoteId, t.sourceNoteText] as const])));
  const notes = NOTES_FILE.safeParse(notesDoc);
  return {
    tasks: open.length,
    notes: notes.success ? notes.data.notes.filter((n) => !n.resolved && tasked.get(n.id) !== n.text).length : 0
  };
}
