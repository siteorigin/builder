/**
 * The day an export is built for (#4227), for everything it does: an index that lists entries by date has the pages,
 * term and author archives and old addresses of that day, so what the export stages, checks, builds and records of
 * them must all be worked out for the same one, even when it runs past midnight or builds a preview's day. Every
 * archive list read outside a generator run while an export runs (generationDay) reads it, through the export's own
 * asynchronous work alone: an edit made meanwhile, and the project's own files, follow today.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { readDaysFrom } from '@generator/collection-query';
import { todayDate } from '@shared/dates';

const exporting = new AsyncLocalStorage<string>();
readDaysFrom(() => exporting.getStore());

/** Runs `work` as an export built for `day` (today when absent), unless it runs inside one already, which keeps its own. */
export function onExportDay<T>(day: string | undefined, work: () => Promise<T>): Promise<T> {
  return exporting.getStore() === undefined ? exporting.run(day ?? todayDate(), work) : work();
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
  return exporting.getStore();
}
