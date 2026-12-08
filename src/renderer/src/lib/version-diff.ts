import type { FileText } from '@shared/api';
import { pairDiff } from './conflict-versions';
import { formatBytes } from './storage';

/** One row of a saved version's diff (#4620): a line restoring removes, adds or leaves, or unchanged lines left out. */
export type DiffRow =
  | {
      kind: 'removed' | 'added' | 'same';
      text: string;
      /** Its line number on its side: now for removed and same, saved for added. */ line: number;
    }
  | { kind: 'skipped'; lines: number };

/** How the site now differs from a saved version, line by line, as its review shows it. */
export interface VersionLineDiff {
  rows: DiffRow[];
  /** Lines restoring removes, and lines it adds. */
  removed: number;
  added: number;
  /** Lines left out past the row limit, changed and unchanged. */
  hidden: number;
  /** The files were too long to match line by line: everything between their shared start and end is marked. */
  approximate: boolean;
  /** A side has more lines than are compared (DIFF_LINES): nothing is matched, and no rows are shown. */
  tooLong: boolean;
}

/** Unchanged lines shown around each difference. */
export const DIFF_CONTEXT = 3;
/** At most this many rows of a diff are shown; the rest are counted. */
export const DIFF_ROWS = 300;
/** Past this many lines on a side, two files aren't compared line by line, so a long file never holds up the panel. */
export const DIFF_LINES = 20_000;

/** A file's lines; an empty file has none, rather than one empty line, and a final line break ends the last line. */
const linesOf = (text: string) => (text === '' ? [] : (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n'));

/**
 * How `now` (the site as it is) differs from `saved` (the version), as rows to show: what restoring removes, what it
 * adds, and up to `context` unchanged lines around each difference, the rest counted. At most `limit` rows.
 */
export function versionLineDiff(now: string, saved: string, context = DIFF_CONTEXT, limit = DIFF_ROWS): VersionLineDiff {
  const a = linesOf(now);
  const b = linesOf(saved);
  if (a.length > DIFF_LINES || b.length > DIFF_LINES)
    return { rows: [], removed: 0, added: 0, hidden: 0, approximate: false, tooLong: true };
  // An empty side has no lines to match: pairDiff would read it as one empty line, and might match that.
  const d = a.length && b.length ? pairDiff(a.join('\n'), b.join('\n')) : null;
  const hunks = d ? d.hunks : a.length || b.length ? [{ a: 0, aLines: a.length, b: 0, bLines: b.length }] : [];
  const all: DiffRow[] = [];
  let removed = 0;
  let added = 0;
  let i = 0;
  // Unchanged lines a[from..to): `context` of them beside a difference on either side, the rest counted.
  const same = (from: number, to: number, before: boolean, after: boolean) => {
    const n = to - from;
    if (n <= 0) return;
    const head = before ? context : 0;
    const tail = after ? context : 0;
    if (n <= head + tail) {
      for (let k = from; k < to; k++) all.push({ kind: 'same', text: a[k], line: k + 1 });
      return;
    }
    for (let k = from; k < from + head; k++) all.push({ kind: 'same', text: a[k], line: k + 1 });
    all.push({ kind: 'skipped', lines: n - head - tail });
    for (let k = to - tail; k < to; k++) all.push({ kind: 'same', text: a[k], line: k + 1 });
  };
  hunks.forEach((h, n) => {
    same(i, h.a, n > 0, true);
    for (let k = h.a; k < h.a + h.aLines; k++) all.push({ kind: 'removed', text: a[k], line: k + 1 });
    for (let k = h.b; k < h.b + h.bLines; k++) all.push({ kind: 'added', text: b[k], line: k + 1 });
    removed += h.aLines;
    added += h.bLines;
    i = h.a + h.aLines;
  });
  same(i, a.length, hunks.length > 0, false);
  const rows = all.length > limit ? all.slice(0, limit) : all;
  // Past the limit, every line left out is counted, unchanged ones too.
  const hidden = all.slice(rows.length).reduce((n, r) => n + (r.kind === 'skipped' ? r.lines : 1), 0);
  return { rows, removed, added, hidden, approximate: !!d?.a.approximate, tooLong: false };
}

/** What one side of a diff that isn't shown as text holds, as the review says it. */
export function sideSummary(side: FileText): string {
  switch (side.state) {
    case 'missing':
      return 'no file';
    case 'binary':
      return side.size === undefined ? 'a file that isn’t text' : `a file that isn’t text, ${formatBytes(side.size)}`;
    case 'too-large':
      return side.size === undefined ? 'a file too large to compare' : `a file too large to compare, ${formatBytes(side.size)}`;
    case 'unreadable':
      return 'a file that couldn’t be read';
    case 'text':
      return `text, ${formatBytes(new TextEncoder().encode(side.text).length)}`;
  }
}
