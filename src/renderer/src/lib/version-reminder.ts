import type { UnversionedWork } from '@shared/api';

/** How long work may go without a saved version before one is due (#4621). */
export const VERSION_DUE_MS = 60 * 60 * 1000;
/** How many History steps of work no version holds make one due however recent they are. */
export const VERSION_DUE_EDITS = 40;

/**
 * The toolbar's reminder to save a version (#4621): `pending` once work no saved version holds is made, `due` once the
 * oldest of it is an hour old or it takes VERSION_DUE_EDITS steps. `text` is what its tooltip and description say, and
 * `dueAt` when a pending reminder turns due by the clock alone (ms since the epoch).
 */
export interface VersionReminder {
  tier: 'pending' | 'due';
  text: string;
  dueAt: number | null;
}

export const VERSION_PENDING_TEXT = 'Edits not in a saved version yet.';
export const VERSION_DUE_TEXT = 'A saved version is due.';

/** The reminder for `work` at `now`, or null when there is none (the site matches a saved version, or `work` is unknown). */
export function versionReminder(work: UnversionedWork | null | undefined, now: number): VersionReminder | null {
  if (!work) return null;
  const since = Date.parse(work.since);
  const dueAt = Number.isFinite(since) ? since + VERSION_DUE_MS : null;
  if (work.edits >= VERSION_DUE_EDITS || (dueAt !== null && now >= dueAt)) return { tier: 'due', text: VERSION_DUE_TEXT, dueAt: null };
  return { tier: 'pending', text: VERSION_PENDING_TEXT, dueAt };
}
