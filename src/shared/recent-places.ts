/**
 * Where each recent project lives (#31), and the list of them as Welcome orders it, for the menus that offer the same
 * projects (File → Open Recent and the toolbar's App menu, #4146). No Node or DOM import: the main process and the
 * editor both read it.
 */

/** What a recent project needs for its place in a list: Welcome's cards and the menus read the same fields. */
export interface RecentPlace {
  dir: string;
  name: string;
  pinned?: boolean;
  missing?: boolean;
}

/** A recent project as File → Open Recent and the App menu offer it: no brief, icon or layout, which only cards draw. */
export type RecentChoice = RecentPlace;

/** A path with the home folder as "~". */
export function shortPath(dir: string) {
  return dir.replace(/^\/Users\/[^/]+/, '~').replace(/^[A-Z]:\\Users\\[^\\]+/i, '~');
}

/**
 * Each project's folder, with home folders as "~", unless that would make two same-named projects look alike (two
 * people's ~/Websites/studio), when the real path is shown instead.
 */
export function whereLabels(all: readonly RecentPlace[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of all) {
    const short = shortPath(r.dir);
    const alike = all.some((x) => x !== r && x.name === r.name && x.dir !== r.dir && shortPath(x.dir) === short);
    out.set(r.dir, alike ? r.dir : short);
  }
  return out;
}

/**
 * The projects in Welcome's order: the newest on its own first (the one to come back to, pinned or not), then the
 * pinned projects, then the rest (#259), each newest first as listed, and each once.
 */
export function welcomeOrder<T extends RecentPlace>(all: readonly T[]): T[] {
  const [latest, ...rest] = all;
  if (!latest) return [];
  return [latest, ...rest.filter((r) => r.pinned === true), ...rest.filter((r) => r.pinned !== true)];
}

/** One project offered by Open Recent or the App menu: its folder, the words that name it, and whether it is there. */
export interface RecentMenuEntry {
  dir: string;
  label: string;
  missing: boolean;
}

/**
 * The projects a menu offers, in Welcome's order, each by its name, and a name two listed projects share followed by
 * where each lives, so they never read alike. Every listed project is weighed for that, whatever is left out after it:
 * `exclude` (the open project) and anything past `limit`.
 */
export function recentMenuEntries(
  all: readonly RecentPlace[],
  { exclude, limit }: { exclude?: string | null; limit?: number } = {}
): RecentMenuEntry[] {
  const where = whereLabels(all);
  const entries = welcomeOrder(all)
    .filter((r) => r.dir !== exclude)
    .map((r) => ({
      dir: r.dir,
      label: all.some((x) => x !== r && x.name === r.name) ? `${r.name} (${where.get(r.dir) ?? r.dir})` : r.name,
      missing: r.missing === true
    }));
  return limit === undefined ? entries : entries.slice(0, limit);
}
