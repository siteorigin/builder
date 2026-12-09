/**
 * What App settings › Themes shows (#4989), apart from the panel that draws it (panels/MyThemes.tsx), so it imports
 * nothing of React or the editor's store:
 * - the themes the theme catalogue offers that aren't installed, each with the release Install downloads;
 * - which of them a search and the chosen tags find, worked out here as a person types, so no keystroke asks anything;
 * - what to say about the catalogue when it isn't fresh, and about an install under way;
 * - where each installed theme came from.
 */
import type { ThemePack } from '@catalogue/pack';
import {
  searchThemeCatalogue,
  type ThemeCatalogueEntry,
  type ThemeCatalogueRelease,
  type ThemeCatalogueView,
  type ThemeInstallProgress
} from '@catalogue/theme-catalogue';
import { formatBytes } from './storage';
import { dayAndTime, lowerDay } from './when';

/** A theme the catalogue offers that isn't installed, with the release Install downloads: its newest. */
export interface AvailableTheme {
  entry: ThemeCatalogueEntry;
  release: ThemeCatalogueRelease;
}

/**
 * The themes on offer: those of a fresh catalogue or a saved copy (stale), in its order, leaving out every theme whose
 * ID is installed now. `installed` is the editor's loaded themes, which `packs:changed` replaces the moment one is
 * installed or removed, so a theme moves between the lists then, whatever the catalogue last said of it. An expired or
 * unavailable catalogue offers none.
 */
export function availableThemes(view: ThemeCatalogueView | null, installed: ReadonlySet<string>): AvailableTheme[] {
  if (!view || (view.state !== 'fresh' && view.state !== 'stale')) return [];
  return view.themes.flatMap((entry) => {
    const release = entry.releases[0];
    return release && !installed.has(entry.id) ? [{ entry, release }] : [];
  });
}

/** Every tag the themes on offer carry, once each, in alphabetical order: the tag filter's choices. */
export function catalogueTags(themes: readonly AvailableTheme[]): string[] {
  const tags = new Set(themes.flatMap((t) => t.entry.tags));
  return [...tags].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
}

/**
 * The IDs of the themes a search finds: each word of `query` in the theme's name, a tag or its description
 * (searchThemeCatalogue), and every chosen tag among its tags. No query and no tag find them all.
 */
export function matchingThemes(themes: readonly AvailableTheme[], query: string, tags: ReadonlySet<string>): Set<string> {
  const found = searchThemeCatalogue(
    themes.map((t) => t.entry),
    query
  );
  return new Set(found.filter((e) => [...tags].every((tag) => e.tags.includes(tag))).map((e) => e.id));
}

/**
 * What the panel says about the catalogue, or null while it is fresh:
 * - `reading`: it hasn't answered yet;
 * - `offline`: a saved copy is shown (stale), because the catalogue couldn't be checked (offline, mostly) or hasn't been
 *   yet; its themes can still be installed once the download can reach them;
 * - `expired`: the newest copy is past its expiry, so nothing is offered from it;
 * - `unavailable`: there is no catalogue to show, and why (it can't be reached, or this launch has none).
 * `canRetry` is whether Try again can fetch it.
 */
export type CatalogueNotice =
  { kind: 'reading' } | { kind: 'offline' | 'expired' | 'unavailable'; label: string; message: string; reason: string; canRetry: boolean };

/** The notice for `view` (null until it has been read), at `now`. */
export function catalogueNotice(view: ThemeCatalogueView | null, now: Date = new Date()): CatalogueNotice | null {
  if (!view) return { kind: 'reading' };
  const canRetry = view.canCheck;
  switch (view.state) {
    case 'fresh':
      return null;
    case 'stale':
      return {
        kind: 'offline',
        // Always true, offline or not: the reason beside it says why the copy wasn't checked.
        label: 'Saved copy',
        message: `Showing the themes the theme catalog listed when it was last checked, ${lowerDay(dayAndTime(view.checkedAt, now))}.`,
        reason: view.reason,
        canRetry
      };
    case 'expired':
      return {
        kind: 'expired',
        label: 'Expired',
        message: 'No themes can be installed from the theme catalog until a current copy is fetched.',
        reason: view.reason,
        canRetry
      };
    case 'unavailable':
      return {
        kind: 'unavailable',
        label: 'Unavailable',
        message: 'The theme catalog can’t be reached, so no other themes can be shown.',
        reason: view.reason,
        canRetry
      };
  }
}

/** Where an install from the catalogue has got to, in words: `progress` is null until the first report comes. */
export function installProgressText(
  progress: Pick<ThemeInstallProgress, 'phase' | 'received' | 'total'> | null,
  canceling = false
): string {
  if (canceling) return 'Canceling…';
  if (!progress || progress.phase === 'queued') return 'Waiting to install…';
  if (progress.phase === 'installing') return 'Installing…';
  return progress.total > 0
    ? `Downloading ${formatBytes(Math.min(progress.received, progress.total))} of ${formatBytes(progress.total)}…`
    : 'Downloading…';
}

/**
 * Where an installed theme came from: the theme catalogue or a file a person chose (as its install recorded it), a
 * development folder the launch named, or a release committed to SiteOrigin Builder's repository (Foundation and its
 * test fixtures), which no installer carries once themes come from the catalogue (#4976). An installed theme whose
 * record can't be read says so rather than guess.
 */
export function themeOrigin(theme: Pick<ThemePack, 'source' | 'installOrigin'>): string {
  if (theme.source === 'dev') return 'From a development folder';
  if (theme.source === 'user')
    return theme.installOrigin === 'catalogue'
      ? 'From the theme catalog'
      : theme.installOrigin === 'file'
        ? 'From a file'
        : 'Source unknown';
  return 'Repository release';
}
