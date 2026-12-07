/**
 * Where each Recent projects card says its project lives (#31). Each card names the project's own folder, so two
 * projects kept side by side (~/Websites/kloof-light-studio and ~/Websites/new-site) never read alike, whatever
 * their names.
 */
import type { RecentProject } from '@shared/api';

/** A path with the home folder as "~". */
export function shortPath(dir: string) {
  return dir.replace(/^\/Users\/[^/]+/, '~').replace(/^[A-Z]:\\Users\\[^\\]+/i, '~');
}

/**
 * Each project's folder, with home folders as "~", unless that would make two same-named projects look alike (two
 * people's ~/Websites/studio), when the real path is shown instead.
 */
export function whereLabels(all: RecentProject[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of all) {
    const short = shortPath(r.dir);
    const alike = all.some((x) => x !== r && x.name === r.name && x.dir !== r.dir && shortPath(x.dir) === short);
    out.set(r.dir, alike ? r.dir : short);
  }
  return out;
}

/**
 * Whether a recent project matches a filter (already trimmed and lower-cased): by its name, where it lives, or its
 * brief's description (#518), all of it, past what its card has room to show.
 */
export function matchesFilter(r: RecentProject, filter: string): boolean {
  return `${r.name}\n${shortPath(r.dir)}\n${r.dir}\n${r.description ?? ''}`.toLowerCase().includes(filter);
}

/**
 * The cards Welcome shows, in two groups (#259): the pinned projects, then the rest, each newest first as listed, and
 * each project once. A filter ('' for none) narrows both groups alike.
 */
export function recentGroups(all: RecentProject[], filter: string): { pinned: RecentProject[]; recent: RecentProject[] } {
  const shown = filter ? all.filter((r) => matchesFilter(r, filter)) : all;
  return { pinned: shown.filter((r) => r.pinned === true), recent: shown.filter((r) => r.pinned !== true) };
}

/**
 * A path short enough to read on a card: folders dropped whole (each run shown as one ellipsis), never part of one.
 * What stays, in order: where it starts, the folder itself, any segment that tells it apart from a same-named
 * project's path, the folder it sits in, then the first real folders while room allows.
 */
export function compactPath(path: string, others: string[] = [], max = 34): string {
  if (path.length <= max) return path;
  const sep = path.includes('\\') && !path.includes('/') ? '\\' : '/';
  const parts = path.split(sep);
  const last = parts.length - 1;
  const keep = new Set([0, last]);
  for (const o of others) {
    const op = o.split(sep);
    const at = parts.findIndex((seg, i) => op[i] !== seg);
    if (at > 0) keep.add(at);
  }
  const order: number[] = [];
  if (last - 1 > 0) order.push(last - 1);
  if (parts[0] === '' && parts.length > 2) order.push(1);
  if (parts[0] === '' && parts[1] === 'Volumes' && parts.length > 3) order.push(2);
  for (let i = 1; i < last; i++) order.push(i);
  for (const i of order) {
    if (keep.has(i)) continue;
    if (joinKept(parts, new Set(keep).add(i), sep).length > max) continue;
    keep.add(i);
  }
  return joinKept(parts, keep, sep);
}
function joinKept(parts: string[], keep: Set<number>, sep: string) {
  const out: string[] = [];
  parts.forEach((seg, i) => {
    if (keep.has(i)) out.push(seg);
    else if (out[out.length - 1] !== '…') out.push('…');
  });
  return out.join(sep);
}
