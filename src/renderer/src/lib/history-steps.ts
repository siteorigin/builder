import type { HistoryInfo } from '@shared/api';

type Entry = HistoryInfo['entries'][number];

/**
 * What choosing an entry in History does (#199): an applied one is undone with every applied change after it, an
 * undone one is redone with every undone change before it. `text` is the short action shown on the row, `name` says
 * the whole of it for a screen reader, and `done` says what happened once it has.
 */
export interface HistoryStep {
  direction: 'undo' | 'redo';
  /** How many changes it undoes or redoes. */
  count: number;
  text: string;
  name: string;
  done: string;
}

const changes = (n: number) => `${n} change${n === 1 ? '' : 's'}`;

/** The step for `entries[index]` (entries oldest first, as History keeps them). */
export function historyStep(entries: readonly Entry[], index: number): HistoryStep {
  const cursor = appliedCount(entries);
  const label = `“${entries[index].label}”`;
  if (index < cursor) {
    const count = cursor - index;
    return count === 1
      ? { direction: 'undo', count, text: 'Undo', name: `Undo ${label}`, done: `Undid ${label}.` }
      : { direction: 'undo', count, text: `Undo ${changes(count)}`, name: `Undo ${label} and ${changes(count - 1)} after it`, done: `Undid ${changes(count)}, back to before ${label}.` };
  }
  const count = index + 1 - cursor;
  return count === 1
    ? { direction: 'redo', count, text: 'Redo', name: `Redo ${label}`, done: `Redid ${label}.` }
    : { direction: 'redo', count, text: `Redo ${changes(count)}`, name: `Redo ${changes(count)}, up to ${label}`, done: `Redid ${changes(count)}, up to ${label}.` };
}

/** How many entries are applied: they come first, so this is History's undo position. */
export function appliedCount(entries: readonly Entry[]): number {
  const i = entries.findIndex((e) => !e.applied);
  return i < 0 ? entries.length : i;
}

/**
 * A live-session guest's step that Undo would take back next (#2192), from History as it is shown: its id and revision
 * (what the author confirms), and the question that names it. Null when the next Undo takes back the author's own
 * step, or nothing. `live`: a live session is running now, so taking it back reaches everyone in it.
 */
export function guestUndo(entries: readonly Entry[], live: boolean): { entryId: string; revision: number; title: string; body: string; label: string } | null {
  const entry = entries[appliedCount(entries) - 1];
  const guest = entry?.guestName;
  if (!guest) return null;
  const ai = entry.source === 'ai';
  const whose = ai ? `the AI’s change for ${guest}` : `${guest}’s change`;
  const body = `The latest change is ${ai ? `the AI’s, made for ${guest}` : `${guest}’s`}, not yours. Undo takes it back${live ? ` for everyone in the live session, and tells ${guest} if they are still in it` : ''}. Redo puts it back.`;
  return { entryId: entry.id, revision: entry.revision, title: `Undo ${whose}?`, body, label: entry.label };
}
