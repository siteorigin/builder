import type { SavedVersionPageInfo, VersionReview } from './api';
import type { ProjectState } from './types';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The longest name a version can have. */
export const VERSION_NAME_MAX = 80;

/** A version's name as names are compared: “Launch ” and “launch” are one name (#1457). */
export const versionNameKey = (name: string) => name.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();

/** At most this many page titles are named on a line; the rest are counted. */
const SHOWN = 4;

/** “Home”, “About” and 2 more. */
function titles(list: string[]): string {
  const shown = list.slice(0, SHOWN).map((t) => `“${t}”`);
  const rest = list.length - shown.length;
  if (rest > 0) return `${shown.join(', ')} and ${rest} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : (shown[0] ?? '');
}

/** What restoring a version changes in the site as it is now, one line each, pages first. */
export function describeReview(r: VersionReview): string[] {
  const lines: string[] = [];
  const { back, gone, changed } = r.pages;
  if (back.length) lines.push(`Brings back ${plural(back.length, 'page', 'pages')}: ${titles(back)}`);
  if (gone.length) lines.push(`Removes ${plural(gone.length, 'page', 'pages')} it doesn’t have: ${titles(gone)}`);
  if (changed.length) lines.push(`Changes ${plural(changed.length, 'page', 'pages')}: ${titles(changed)}`);
  const e = r.entries;
  if (e.back.length) lines.push(`Brings back ${plural(e.back.length, 'entry', 'entries')}: ${titles(e.back)}`);
  if (e.gone.length) lines.push(`Removes ${plural(e.gone.length, 'entry', 'entries')} it doesn’t have: ${titles(e.gone)}`);
  if (e.changed.length) lines.push(`Changes ${plural(e.changed.length, 'entry', 'entries')}: ${titles(e.changed)}`);
  const c = r.collections;
  if (c.back.length) lines.push(`Brings back ${plural(c.back.length, 'collection', 'collections')}: ${titles(c.back)}`);
  if (c.gone.length) lines.push(`Removes ${plural(c.gone.length, 'collection', 'collections')} it doesn’t have: ${titles(c.gone)}`);
  if (c.changed.length)
    lines.push(`Changes the settings of ${plural(c.changed.length, 'collection', 'collections')}: ${titles(c.changed)}`);
  const d = r.sources;
  if (d.back.length) lines.push(`Brings back ${plural(d.back.length, 'external data source', 'external data sources')}: ${titles(d.back)}`);
  if (d.gone.length)
    lines.push(`Removes ${plural(d.gone.length, 'external data source', 'external data sources')} it doesn’t have: ${titles(d.gone)}`);
  if (d.changed.length)
    lines.push(`Changes ${plural(d.changed.length, 'external data source', 'external data sources')}: ${titles(d.changed)}`);
  if (r.site) lines.push('Changes site settings: the name, header, footer or page order');
  if (r.styles) lines.push('Changes site styles: colors, fonts and spacing');
  if (r.components) lines.push(`Changes ${plural(r.components, 'component', 'components')}`);
  if (r.library) lines.push('Changes the images and fonts in the library');
  if (r.tasks) lines.push('Replaces the project’s to-do list with the one it saved');
  if (r.authors) lines.push('Replaces the site’s author profiles with the ones it saved');
  if (r.other) lines.push('Changes other project settings');
  const missing = r.files.length - r.replaced.length;
  if (missing) lines.push(`Puts back ${plural(missing, 'file', 'files')} the site uses`);
  if (r.replaced.length)
    lines.push(`Replaces ${plural(r.replaced.length, 'file', 'files')} changed since it was saved: ${r.replaced.map(fileName).join(', ')}`);
  if (r.left.length) lines.push(leftLine(r.left));
  if (r.others.length) {
    const one = r.others.length === 1;
    lines.push(
      `Doesn’t copy ${plural(r.others.length, 'other file', 'other files')} from it, which ${one ? 'stays as it is' : 'stay as they are'} now, or as Builder generates ${one ? 'it (removed if it no longer does)' : 'them (removed where it no longer does)'}: ${r.others.join(', ')}`
    );
  }
  return lines;
}

/** A review with no change to make, of a version whose other files differ all the same (#1396): what it says instead. */
export function othersOnly(others: string[]): string[] {
  const one = others.length === 1;
  return [
    'Your pages, settings and media already match this version.',
    `${plural(others.length, 'other file differs', 'other files differ')} from it, and restoring doesn’t copy ${one ? 'it' : 'them'}: ${others.join(', ')}.`
  ];
}

/**
 * Project paths in full, since files of different folders share names (every route’s +page.svelte): every one in a
 * review, at most four in a notice, the rest counted.
 */
function paths(list: string[]): string {
  const rest = list.length - SHOWN;
  return rest > 0 ? `${list.slice(0, SHOWN).join(', ')} and ${rest} more` : list.join(', ');
}

/**
 * The notice after a restore: what came back, and that the work it replaced is kept. Undo takes back documents only,
 * so files the restore put over others are pointed to the saved work from before.
 */
export function restoredNotice(name: string, kept: boolean, replaced = 0, left: string[] = [], others: string[] = []): string {
  const parts = [`Restored “${name}”.`];
  if (kept && !replaced) parts.push('Your work from before is kept in Saved versions.');
  if (kept && replaced)
    parts.push(
      `Undo won’t bring back the ${plural(replaced, 'file', 'files')} it replaced, but your work from before, kept in Saved versions, has ${replaced === 1 ? 'it' : 'them'}.`
    );
  if (left.length) parts.push(`${leftLine(left)}.`);
  if (others.length)
    parts.push(
      `${plural(others.length, 'other file', 'other files')} ${others.length === 1 ? 'wasn’t' : 'weren’t'} copied from it: ${paths(others)}.`
    );
  return parts.join(' ');
}

/** Files an earlier restore put back that restoring the work from before leaves in the project folder. */
function leftLine(left: string[]): string {
  return `${plural(left.length, 'file', 'files')} the earlier restore put back ${left.length === 1 ? 'stays' : 'stay'} in the project folder, since its Undo needs ${left.length === 1 ? 'it' : 'them'}: ${left.map(fileName).join(', ')}`;
}

/** A file named by its own name, for lists of missing files. */
export const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/**
 * A saved version's pages, as its view lists them to choose from (#4062): in the site's page order, then any page the
 * order leaves out, by title.
 */
export function savedVersionPages(state: Pick<ProjectState, 'pages' | 'site'>): SavedVersionPageInfo[] {
  const info = (id: string): SavedVersionPageInfo => ({
    id,
    title: state.pages[id].title?.trim() || 'Untitled page',
    route: state.pages[id].route
  });
  const ordered = [...new Set(state.site.pageOrder)].filter((id) => Object.hasOwn(state.pages, id));
  const listed = new Set(ordered);
  const rest = Object.keys(state.pages)
    .filter((id) => !listed.has(id))
    .map(info)
    .sort((a, b) => a.title.localeCompare(b.title) || a.route.localeCompare(b.route));
  return [...ordered.map(info), ...rest];
}

/** The page a saved version's view opens on (#4062): its Home, else its first page; null when it has none. */
export function savedVersionFirstPage(pages: readonly SavedVersionPageInfo[]): string | null {
  return (pages.find((p) => p.route === '/') ?? pages[0])?.id ?? null;
}
