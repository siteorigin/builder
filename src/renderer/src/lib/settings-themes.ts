/**
 * What App settings › Themes shows (#4989), apart from the panel that draws it (panels/MyThemes.tsx), so it imports
 * nothing of React or the editor's store:
 * - an installed theme's update, and whether the catalogue withdrew the release installed (#4997);
 * - what the catalogue's state means for those updates when it isn't fresh;
 * - what to say about an install under way, here and in the Themes view, where the themes the catalogue offers are found
 *   and installed since #5148;
 * - where each installed theme came from.
 */
import { packRevocation, type RevokedRelease } from '@catalogue/catalogue-index';
import { comparePackVersions, type ThemePack } from '@catalogue/pack';
import {
  type ThemeCatalogueEntry,
  type ThemeCatalogueRelease,
  type ThemeCatalogueView,
  type ThemeInstallProgress
} from '@catalogue/theme-catalogue';
import { formatBytes } from './storage';
import { dayAndTime, lowerDay } from './when';

/** A theme the catalogue offers, with the release an install or update downloads: its newest. */
export interface AvailableTheme {
  entry: ThemeCatalogueEntry;
  release: ThemeCatalogueRelease;
}

/**
 * What the catalogue says of an installed theme (#4997):
 * - `revoked`: SiteOrigin withdrew the release installed, and why (from the newest index verified, expired or not, since
 *   revocations never lapse); a development release is never revoked;
 * - `update`: the release Update installs, the newest one a fresh catalogue or a saved copy offers, only when it is newer
 *   than the one installed, and only for SiteOrigin's own release (`firstParty`) installed in the person's themes folder
 *   (`user`), which is all the installer replaces. An older or equal release would be a downgrade the installer refuses,
 *   and one a project made with the installed release doesn't accept. An unsigned release under the theme's ID is
 *   someone's own theme, never one the catalogue's release replaces.
 * - `checked`: whether the catalogue's releases were read at all (fresh, or a saved copy): an expired or unreachable one
 *   says nothing of a release to replace a withdrawn one.
 * Null when it says neither. Worked out from the editor's loaded themes, which `packs:changed` replaces the moment an
 * update lands, so the offer goes then, whatever the catalogue last said of the theme.
 */
export interface InstalledThemeNews {
  revoked: RevokedRelease | null;
  update: AvailableTheme | null;
  checked: boolean;
}

export function installedThemeNews(
  theme: Pick<ThemePack, 'id' | 'version' | 'source' | 'digest' | 'firstParty'>,
  view: ThemeCatalogueView | null
): InstalledThemeNews | null {
  if (!view) return null;
  const revoked = packRevocation(view.revoked, theme);
  const checked = view.state === 'fresh' || view.state === 'stale';
  const entry = checked ? view.themes.find((e) => e.id === theme.id) : undefined;
  const release = entry?.releases[0];
  const update =
    theme.source === 'user' && theme.firstParty === true && entry && release && comparePackVersions(release.version, theme.version) > 0
      ? { entry, release }
      : null;
  return revoked || update ? { revoked, update, checked } : null;
}

/**
 * What Settings says about the catalogue's updates for the installed themes, or null while it is fresh:
 * - `reading`: it hasn't answered yet (Settings says nothing then);
 * - `offline`: a saved copy (stale) is what the updates shown come from, because the catalogue couldn't be checked
 *   (offline, mostly) or hasn't been yet;
 * - `expired`: the newest copy is past its expiry, so no update is offered from it;
 * - `unavailable`: there is no catalogue to check, and why (it can't be reached, or this launch has none).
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
        message: `The updates shown are from the theme catalog as it was last checked, ${lowerDay(dayAndTime(view.checkedAt, now))}.`,
        reason: view.reason,
        canRetry
      };
    case 'expired':
      return {
        kind: 'expired',
        label: 'Expired',
        message: 'Updates can’t be checked for until a current copy of the theme catalog is fetched.',
        reason: view.reason,
        canRetry
      };
    case 'unavailable':
      return {
        kind: 'unavailable',
        label: 'Unavailable',
        message: 'The theme catalog can’t be reached, so updates can’t be checked for.',
        reason: view.reason,
        canRetry
      };
  }
}

/**
 * Where an install from the catalogue has got to, in words: `progress` is null until the first report comes. `update`:
 * it updates an installed theme (#4997).
 */
export function installProgressText(
  progress: Pick<ThemeInstallProgress, 'phase' | 'received' | 'total'> | null,
  canceling = false,
  update = false
): string {
  if (canceling) return 'Canceling…';
  if (!progress || progress.phase === 'queued') return update ? 'Waiting to update…' : 'Waiting to install…';
  if (progress.phase === 'installing') return update ? 'Updating…' : 'Installing…';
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
    return theme.installOrigin === 'catalog' ? 'From the theme catalog' : theme.installOrigin === 'file' ? 'From a file' : 'Source unknown';
  return 'Repository release';
}
