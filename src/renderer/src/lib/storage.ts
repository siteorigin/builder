import type { ReclaimPlan, StorageInfo } from '@shared/api';

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function formatBytes(b: number): string {
  if (b < 1024) return plural(b, 'byte', 'bytes');
  if (b < 1024 * 1024) return `${Math.round(b / 1024)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}

/** One row of the Storage breakdown in the Assets panel's footer: what it is, its count, and what it takes. */
export interface StorageRow {
  label: string;
  count: string;
  bytes: number;
}

/**
 * The footer's Storage breakdown: a row for every part of what the project takes, and the total, which is their sum. It
 * has a row for each thing Free up space deletes (removed files kept for Undo, and the Undo history only they need),
 * so the amount on Free can be read off the rows.
 */
export function storageBreakdown(info: StorageInfo): { rows: StorageRow[]; total: number } {
  const rows: StorageRow[] = [{ label: 'In Assets', count: plural(info.media.files, 'file', 'files'), bytes: info.media.bytes }];
  if (info.kept.files > 0) rows.push({ label: 'Kept for Undo', count: plural(info.kept.files, 'file', 'files'), bytes: info.kept.bytes });
  if (info.history.bytes > 0)
    rows.push({ label: 'Undo history', count: plural(info.history.steps, 'step', 'steps'), bytes: info.history.bytes });
  if (info.versions.count > 0 || !!info.versions.historyBytes)
    rows.push({
      label: 'Versions',
      count: info.versions.count > 0 ? plural(info.versions.count, 'version', 'versions') : 'Version history',
      bytes: info.versions.bytes
    });
  return { rows, total: rows.reduce((n, r) => n + r.bytes, 0) };
}

/**
 * What Free takes from the breakdown's rows, said under them while there is space to free: the removed files kept for
 * Undo it deletes and the Undo history it trims, each in its row's words. Freeing can take only part of a row (steps
 * that stay keep what they need), so its parts are named, and add up to the amount on Free.
 */
export function freeingNote(plan: Pick<ReclaimPlan, 'files' | 'historyBytes'>): string {
  const total = formatBytes(plan.files.bytes + plan.historyBytes);
  if (!plan.historyBytes) return `Freeing ${total} deletes files kept for Undo.`;
  if (!plan.files.bytes) return `Freeing ${total} trims Undo history.`;
  return `Freeing ${total} deletes ${formatBytes(plan.files.bytes)} of files kept for Undo and trims ${formatBytes(plan.historyBytes)} of Undo history.`;
}

/**
 * The note above Remove on the Unused filter of Assets: how many images nothing uses (those matching the search, or in
 * one series, when it is narrowed), and that removing them can be undone, said before anything has been removed.
 */
export function unusedImagesNote(count: number, narrowed: { search?: boolean; series?: string; one?: string; many?: string } = {}): string {
  const { search, series, one = 'image', many = 'images' } = narrowed;
  const which = search
    ? `${plural(count, `unused ${one} matches`, `unused ${many} match`)} your search${series ? ` in ${series}` : ''}.`
    : series
      ? `${plural(count, one, many)} in ${series} ${count === 1 ? 'isn’t' : 'aren’t'} used anywhere.`
      : `${plural(count, `${one} isn’t`, `${many} aren’t`)} used anywhere.`;
  return `${which} You can undo removing ${count === 1 ? 'it' : 'them'}.`;
}

/** At most this many history steps are named; the rest are counted. */
const SHOWN_STEPS = 4;

/** One side of history that freeing space trims: what is said before the steps, the steps named, and after. */
export interface TrimmedSide {
  lead: string;
  steps: string[];
  more: string | null;
  after: string;
}

/**
 * What freeing up space does to Undo and Redo, in the dialog's words. Undo loses its oldest steps, newest of those
 * named first, since those are the ones the author remembers; Redo loses its furthest steps, nearest named first.
 */
export function describeTrim(plan: ReclaimPlan): { undo: TrimmedSide | null; redo: TrimmedSide | null } {
  const side = (labels: string[], verb: 'undone' | 'redone', kept: number, earlier: string): TrimmedSide | null => {
    if (!labels.length) return null;
    const noun = verb === 'undone' ? 'Undo' : 'Redo';
    const n = labels.length;
    const rest = n - SHOWN_STEPS;
    return {
      lead: n === 1 ? `The ${noun} step you’ll lose:` : `${noun} steps you’ll lose (${n}):`,
      steps: labels.slice(0, SHOWN_STEPS),
      more: rest > 0 ? `and ${plural(rest, `${earlier} step`, `${earlier} steps`)}` : null,
      after:
        verb === 'undone'
          ? kept > 1
            ? `Your ${kept} latest steps can still be undone.`
            : kept
              ? 'Your latest step can still be undone.'
              : 'Nothing will be left to undo.'
          : kept
            ? `${plural(kept, 'step', 'steps')} before ${n === 1 ? 'it' : 'them'} can still be redone.`
            : 'Nothing will be left to redo.'
    };
  };
  return {
    undo: side([...plan.undo].reverse(), 'undone', plan.keptUndo, 'earlier'),
    redo: side(plan.redo, 'redone', plan.keptRedo, 'later')
  };
}
