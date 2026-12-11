/**
 * The day an export is built for (#4227), for everything it does: an index that lists entries by date has the pages,
 * term and author archives and old addresses of that day, so what the export stages, checks, builds and records of
 * them must all be worked out for the same one, even when it runs past midnight or builds a preview's day. Every
 * archive list read outside a generator run while an export runs (generationDay) reads it, through the export's own
 * asynchronous work alone: an edit made meanwhile, and the project's own files, follow today.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { readDaysFrom, readMomentsFrom } from '@shared/generation-day';
import { todayDate } from '@shared/dates';

/** The export's day, and the moment it publishes scheduled entries as of (#5504): read once, as it starts. */
const exporting = new AsyncLocalStorage<{ day: string; at: number }>();
readDaysFrom(() => exporting.getStore()?.day);
readMomentsFrom(() => exporting.getStore()?.at);

/**
 * Runs `work` as an export built for `day` (today when absent) and for the moment `at` (now when absent: a preview's
 * when it is published live), unless it runs inside one already, which keeps its own. A scheduled entry whose time
 * comes while it runs (#5504) is left out of all of it, staged copy, checks and the record of what it delivered alike,
 * and goes out with the next.
 */
export function onExportDay<T>(day: string | undefined, work: () => Promise<T>, at?: number): Promise<T> {
  return exporting.getStore() === undefined ? exporting.run({ day: day ?? todayDate(), at: at ?? Date.now() }, work) : work();
}

/**
 * Runs `work` outside any export, and everything it starts: the project's own saves, its files and what the editor is
 * told of them follow today, whatever export queued them.
 */
export function outsideExportDay<T>(work: () => T): T {
  return exporting.exit(work);
}

/** The day of the export in progress, if any. */
export function exportDay(): string | undefined {
  return exporting.getStore()?.day;
}
