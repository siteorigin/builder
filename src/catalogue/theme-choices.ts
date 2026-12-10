/**
 * The designs a new site can start from, as every surface that offers them reads them: the themes installed and those
 * the last theme catalogue index the app verified offers (projectThemeChoices), with whether a theme that isn't
 * installed can be downloaded now. New project's gallery (renderer/src/lib/design-gallery.ts) and the startup
 * assistant's design inventory (design-inventory.ts) both read them from here, so the assistant never offers a design
 * the gallery wouldn't, or one it would offer as downloadable when it can't be.
 *
 * Like theme-catalogue.ts, it imports nothing of Node or the main process, so the editor can import it.
 */
import type { CatalogueCounts, CatalogueOffers } from './catalogue-index';
import type { ThemePack } from './pack';
import {
  installedReleaseListed,
  installedReleaseOffers,
  type ThemeCatalogueEntry,
  type ThemeCatalogueRelease,
  type ThemeCatalogueView
} from './theme-catalogue';

/**
 * A theme a project can be made from: one installed now, or one the catalogue offers, with the release it would install.
 * An installed theme's `offers` are what the catalogue lists of its release (installedReleaseOffers), which its kits are
 * pictured by where the release carries no covers of its own (#5301): absent when the catalogue offers none of the
 * theme. `exact` when they are the catalogue's copy of the very release installed, not its newest.
 */
export type ProjectThemeChoice =
  | {
      kind: 'installed';
      theme: ThemePack;
      offers?: CatalogueOffers;
      exact?: true;
      /** The catalogue's newer release, not offered because the project open now holds this one: said, never hidden. */
      newer?: string;
    }
  | {
      kind: 'available';
      theme: ThemeCatalogueEntry;
      release: ThemeCatalogueRelease;
      /**
       * The older release of the theme installed now, which `release` updates before a project is made from it: shown
       * and made from the catalogue's newest release, as a theme that isn't installed is.
       */
      installed?: ThemePack;
    };

/**
 * What a picker says about the themes it offers:
 * - `online`: the catalogue is fresh, and every theme it offers can be chosen and downloaded. A check under way (as a
 *   picker opens) says nothing: its answer updates the list in place.
 * - `saved`: the catalogue's themes are those of a copy saved earlier (stale), which can't be checked now: they can be
 *   looked at, and a theme that isn't installed can be downloaded once a check finds the catalogue again;
 * - `offline`: no index can be used now (expired, or none), so only the installed themes are offered, and more are online;
 * - `no-theme`: no theme is installed, and none can be downloaded now (a saved copy's are listed all the same), so one
 *   has to be downloaded first once the catalogue is reached (or installed from a file, which still works).
 * `reason` says why the catalogue can't be used, `canRetry` whether Try again can fetch it, and `checking` whether a
 * check is under way now.
 */
export type ProjectThemeNotice =
  { kind: 'online' } | { kind: 'saved' | 'offline' | 'no-theme'; message: string; reason: string; canRetry: boolean; checking: boolean };

export interface ProjectThemeChoices {
  /** The themes installed, in the order they load, then those the catalogue offers, in its order. */
  choices: ProjectThemeChoice[];
  /**
   * Whether a theme the catalogue offers can be downloaded now: only from a fresh index, a check under way included. A
   * saved copy's themes can be looked at, but a download waits for a check to find the catalogue again (Try again).
   */
  canDownload: boolean;
  notice: ProjectThemeNotice;
}

/** Why the catalogue can't be used now, when its view gives no reason of its own. */
const NOT_CHECKED = 'The theme catalog has not been checked yet.';

/**
 * The release of installed theme `theme` that a project is made from instead, or null: the catalogue's newest, when the
 * catalogue is fresh and it is newer than SiteOrigin's release installed in the person's themes folder, which it
 * updates (ThemeInstallRequest.update). The app's own committed releases and a development folder's are never updated.
 */
function updateOf(view: ThemeCatalogueView, theme: ThemePack): ThemeCatalogueEntry | null {
  if (view.state !== 'fresh' || theme.source !== 'user' || theme.firstParty !== true) return null;
  const entry = view.themes.find((t) => t.id === theme.id);
  return entry?.installed.state === 'update-available' && entry.installed.version === theme.version && entry.releases[0] ? entry : null;
}

/**
 * The themes a project can be made from now. A project is made from a theme's newest release: an installed theme the
 * fresh catalogue has a newer release of is offered as that release, which updates it first (`installed`). Otherwise an
 * installed theme is made from as it is installed, its own kits and styles: the catalogue out of reach, its release the
 * newest, or `held` by the project open now, whose theme's release is never replaced under it (the main process refuses
 * that update): then it is shown and made as installed, never as the newer release, which it names (`newer`) so the
 * preview can say why. A theme that isn't installed is offered, with its newest
 * release, from the last index the app verified, fresh or a saved copy (stale), and while it is being checked again: a
 * person can look at anything the app has verified. Only a fresh one lets it be downloaded (`canDownload`). An expired
 * index offers nothing (its themes may have been withdrawn since), and neither does none at all. Development fixtures
 * make no project, so they are never offered.
 */
export function projectThemeChoices(
  view: ThemeCatalogueView,
  installed: readonly ThemePack[],
  checking = false,
  held: ReadonlySet<string> = new Set()
): ProjectThemeChoices {
  const own = installed.filter((t) => !t.devOnly);
  const choices: ProjectThemeChoice[] = own.map((theme) => {
    const update = updateOf(view, theme);
    if (update && !held.has(theme.id)) return { kind: 'available', theme: update, release: update.releases[0]!, installed: theme };
    const offers = installedReleaseOffers(view, theme);
    const exact = !!offers && installedReleaseListed(view, theme);
    return {
      kind: 'installed',
      theme,
      ...(offers ? { offers } : {}),
      ...(exact ? { exact: true as const } : {}),
      ...(update ? { newer: update.releases[0]!.version } : {})
    };
  });
  const listed = view.state === 'fresh' || view.state === 'stale';
  if (listed) {
    const have = new Set(installed.map((t) => t.id));
    for (const entry of view.themes) {
      const release = entry.releases[0];
      if (release && !have.has(entry.id)) choices.push({ kind: 'available', theme: entry, release });
    }
  }
  if (view.state === 'fresh') return { choices, canDownload: true, notice: { kind: 'online' } };
  const reason = view.reason || NOT_CHECKED;
  const canRetry = view.canCheck;
  // An expired copy can be out of date with a connection, too (its server may confirm it unchanged): what replaces it is
  // a current one, which Try again fetches.
  const expired = view.state === 'expired';
  const notice: ProjectThemeNotice = !own.length
    ? {
        kind: 'no-theme',
        message: !canRetry
          ? 'A theme has to be downloaded before you can make a site. Install a theme from a file to start.'
          : expired
            ? 'A theme has to be downloaded before you can make a site. The saved theme catalog has expired: try again to fetch a current one, or install a theme from a file.'
            : 'A theme has to be downloaded before you can make a site. Connect to the internet, then try again, or install a theme from a file.',
        reason,
        canRetry,
        checking
      }
    : listed
      ? {
          kind: 'saved',
          message: canRetry
            ? 'Showing the themes the theme catalog listed when it was last checked. Connect to the internet, then try again to download one.'
            : 'Showing the themes the theme catalog listed when it was last checked.',
          reason,
          canRetry,
          checking
        }
      : {
          kind: 'offline',
          message: expired
            ? canRetry
              ? 'The saved theme catalog has expired, so only your installed themes are shown. Try again to fetch a current one.'
              : 'The saved theme catalog has expired, so only your installed themes are shown.'
            : canRetry
              ? 'Your installed themes are ready to use. Connect to the internet, then try again to see more from the theme catalog.'
              : 'Your installed themes are ready to use. More are available from the theme catalog online.',
          reason,
          canRetry,
          checking
        };
  return { choices, canDownload: false, notice };
}

/** What an installed release brings, counted as the catalogue counts a release (#5139): its shell parts aren't components. */
export function installedCounts(theme: Pick<ThemePack, 'components' | 'pageLayouts' | 'patterns'>): CatalogueCounts {
  return {
    components: theme.components.filter((c) => c.category !== 'shell').length,
    pageLayouts: theme.pageLayouts?.length ?? 0,
    patterns: theme.patterns?.length ?? 0
  };
}
