/**
 * Telling a project's author that a newer release of its theme exists (#5460). A project keeps the release it adopted
 * (#5351) until its author moves it in Project health (#5353), so on opening, a quiet notice names the newest release
 * there is: one already installed here, which Project health offers as it is, or one the theme catalogue offers, which
 * the notice downloads beside the project's own release before Project health offers it. The project keeps rendering
 * with its adopted release until the author takes the newer one.
 *
 * Dismissed, the notice stays away for that release (and any older one) on this computer, and comes back once a later
 * release appears; Project health lists the update all the while. Nothing is said for a development release, a project
 * on a withdrawn release (its replacement is offered in its place, #4997), or a project open read-only.
 *
 * No React and no store: the editor passes what it knows, so a test drives every case.
 */
import { packRevocation } from '@catalogue/catalogue-index';
import { comparePackVersions, PACK_VERSION_RE, type ThemePack } from '@catalogue/pack';
import type { ThemeCatalogueView } from '@catalogue/theme-catalogue';
import { installedThemeNews, type AvailableTheme } from './settings-themes';

/** The newer release of the open project's theme the author is told of. */
export type ThemeReleaseOffer =
  /** Installed here: Project health's release update (#5353) offers it as it is. */
  | { kind: 'installed'; theme: string; name: string; version: string; digest: string; from: string }
  /** Only in the theme catalogue: downloaded first, then offered as an installed one is. */
  | { kind: 'catalogue'; theme: string; name: string; version: string; digest: string; from: string; available: AvailableTheme };

export interface ThemeReleaseFacts {
  /** The project's theme. */
  themeId: string;
  /**
   * The release its theme lock pins, when it is on this computer (adoptedRelease), and whether the lock pins one by
   * digest at all: a project on the app's own or a development release pins none, and follows the release loaded.
   */
  adopted: Pick<ThemePack, 'version' | 'digest' | 'source'> | undefined;
  pinned: boolean;
  /** The release loaded under the theme's ID (findTheme), which a catalogue update replaces. */
  current: Pick<ThemePack, 'id' | 'version' | 'source' | 'digest' | 'firstParty'> | undefined;
  /** The newer installed release Project health offers (ThemeUpdates.release), as the main process worked it out. */
  installed: { name: string; version: string; digest: string; from: string } | undefined;
  /** The theme catalogue as last verified, or null until it has been read. */
  view: ThemeCatalogueView | null;
  /** Open read-only, or another computer's project open here as a live session's guest. */
  readOnly: boolean;
  remote: boolean;
}

/**
 * The newest release of the project's theme newer than the one it adopted, installed or offered by the theme
 * catalogue, or null: what Project health lists, whether or not the notice was dismissed. Said only once the catalogue
 * has been read, so a release it withdrew is never offered before its revocation is known.
 */
export function newestThemeRelease(f: ThemeReleaseFacts): ThemeReleaseOffer | null {
  const { adopted, current, view } = f;
  if (f.readOnly || f.remote || !view || !f.pinned || !adopted?.digest || adopted.source === 'dev') return null;
  // A withdrawn release is replaced through its own offer (Settings › Themes, or Project health's missing theme).
  if (packRevocation(view.revoked, adopted)) return null;
  const withdrawn = (digest: string) => !!packRevocation(view.revoked, { source: 'user', digest });
  const installed =
    f.installed && comparePackVersions(f.installed.version, adopted.version) > 0 && !withdrawn(f.installed.digest)
      ? ({ kind: 'installed', theme: f.themeId, ...f.installed } as const)
      : null;
  // The catalogue's newest release that an update can install in place of the one loaded: SiteOrigin's own, installed
  // in the person's themes, newer than it (installedThemeNews), and newer than the one installed here.
  const update = current?.id === f.themeId ? (installedThemeNews(current, view)?.update ?? null) : null;
  const catalogue =
    update &&
    comparePackVersions(update.release.version, adopted.version) > 0 &&
    (!installed || comparePackVersions(update.release.version, installed.version) > 0)
      ? ({
          kind: 'catalogue',
          theme: f.themeId,
          name: update.entry.name,
          version: update.release.version,
          digest: update.release.digest,
          from: adopted.version,
          available: update
        } as const)
      : null;
  return catalogue ?? installed;
}

/** The release the notice names, or null: the newest release (newestThemeRelease), unless dismissed at it or a later one. */
export function themeReleaseNotice(f: ThemeReleaseFacts, dismissed: string | undefined): ThemeReleaseOffer | null {
  const offer = newestThemeRelease(f);
  return offer && (!dismissed || comparePackVersions(offer.version, dismissed) > 0) ? offer : null;
}

const STORE_KEY = 'theme-release-notices-dismissed';
/** The most projects' dismissals remembered, the least recent forgotten first. */
const MAX_REMEMBERED = 500;

const noticeKey = (projectId: string, themeId: string) => `${projectId}\n${themeId}`;

/** What is remembered: each project and theme with the release its notice was dismissed at, least recent first. */
function remembered(): Array<[string, string]> {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem(STORE_KEY) ?? '[]') as unknown;
    return Array.isArray(v)
      ? v.filter(
          (e): e is [string, string] =>
            Array.isArray(e) && e.length === 2 && typeof e[0] === 'string' && typeof e[1] === 'string' && PACK_VERSION_RE.test(e[1])
        )
      : [];
  } catch {
    return [];
  }
}

/**
 * The release the notice for project `projectId`'s theme `themeId` was dismissed at on this computer, if it was. Kept in
 * the app's own storage, never in the project, so a copy handed on tells its next author.
 */
export function dismissedThemeRelease(projectId: string, themeId: string): string | undefined {
  const key = noticeKey(projectId, themeId);
  return remembered().find(([k]) => k === key)?.[1];
}

/** Remember the notice as dismissed at `version`: it says nothing more until a later release appears. */
export function dismissThemeRelease(projectId: string, themeId: string, version: string): void {
  const key = noticeKey(projectId, themeId);
  const all = remembered();
  const was = all.find(([k]) => k === key)?.[1];
  // Never lowered: a notice dismissed at a later release stays dismissed for an earlier one.
  const at = was && comparePackVersions(was, version) > 0 ? was : version;
  const next = [...all.filter(([k]) => k !== key), [key, at] as [string, string]].slice(-MAX_REMEMBERED);
  try {
    globalThis.localStorage?.setItem(STORE_KEY, JSON.stringify(next));
  } catch {
    // Storage full or unavailable: the notice may show again next time, which is all that is lost.
  }
}
