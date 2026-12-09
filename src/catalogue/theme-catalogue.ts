/**
 * The theme catalogue as the editor sees it (#4985): the themes the app could install or update from the newest signed
 * catalogue index the main process verified (main/packs/theme-catalogue.ts), each with what its releases offer and
 * whether it is installed, and the state of the catalogue as a whole. The editor searches it here, locally, so typing
 * in a search box never makes a request.
 *
 * Like catalogue-index.ts, it imports nothing of Node or the main process, so the editor can import it.
 */
import {
  offeredReleases,
  type AppCompatibility,
  type CatalogueIndex,
  type CatalogueOffers,
  type CatalogueRelease,
  type CatalogueReleaseProblem
} from './catalogue-index';
import { comparePackVersions, type ThemePack } from './pack';

/** A release the app could install: the newest first, each with exactly what it offers. */
export interface ThemeCatalogueRelease {
  version: string;
  /** SHA-256 of the release's `pack.json`: what a project pins it by. */
  digest: string;
  publishedAt: string;
  /** Its site kits (with their site types), style variations, fonts and cover records. */
  offers: CatalogueOffers;
}

/**
 * Whether the theme is installed: not at all; installed, at `version`, from the app's own releases (`bundled`), a
 * development folder (`dev`) or the person's installed themes (`user`); or installed from the person's themes at an
 * older version than the catalogue's newest release that runs here.
 */
export type ThemeCatalogueInstalled =
  | { state: 'not-installed' }
  | { state: 'installed'; version: string; source: NonNullable<ThemePack['source']> }
  | { state: 'update-available'; version: string; source: 'user' };

export interface ThemeCatalogueEntry {
  id: string;
  name: string;
  description: string;
  author: string;
  /** SPDX identifier of its components' licence. */
  license: string;
  tags: string[];
  /**
   * The releases the catalogue offers this app: listed, built for this app, and not withdrawn; the newest first. For a
   * theme the app ships (`installed` from `bundled`) they are listed for what they offer only: the installer never
   * replaces the app's own release.
   */
  releases: ThemeCatalogueRelease[];
  installed: ThemeCatalogueInstalled;
}

/**
 * The catalogue's state:
 * - `fresh`: the newest index, fetched or confirmed unchanged since the last check;
 * - `stale`: a copy saved earlier, shown because the catalogue could not be checked now (`reason` says why), or because
 *   this launch has not checked it yet (`unchecked`: its first check comes once launch has settled);
 * - `expired`: the newest index the app has is past its expiry, so nothing is offered from it until a current one is
 *   fetched;
 * - `unavailable`: no index to show, or none this launch may fetch, and why.
 * `checkedAt` is when the index shown was last fetched or confirmed unchanged.
 */
export type ThemeCatalogueState =
  | { state: 'fresh'; checkedAt: string }
  | { state: 'stale'; checkedAt: string; reason: string; unchecked?: true }
  | { state: 'expired'; reason: string }
  | { state: 'unavailable'; reason: string };

/** What the editor is sent: the catalogue's state, the index it shows, and the themes on offer (none unless fresh or stale). */
export type ThemeCatalogueView = ThemeCatalogueState & {
  /** The index shown, while there is one. */
  index: { sequence: number; issuedAt: string; expiresAt: string } | null;
  themes: ThemeCatalogueEntry[];
};

/**
 * A release to install from the catalogue (#4987): a theme's release as the catalogue view names it, its manifest
 * digest included, so what lands is exactly the release the person chose (or a project pins). `requestId` is the
 * caller's own name for the install, which its progress and its Cancel name.
 */
export interface ThemeInstallRequest {
  requestId: string;
  theme: string;
  version: string;
  digest: string;
}

/**
 * Where an install from the catalogue has got to: waiting for the theme changes queued before it, downloading
 * (`received` of `total` bytes), or checking and putting the release in place.
 */
export interface ThemeInstallProgress {
  requestId: string;
  theme: string;
  version: string;
  phase: 'queued' | 'downloading' | 'installing';
  received: number;
  total: number;
}

/**
 * Why a theme was not installed, for the editor to say what to do about it:
 * - the catalogue may not install it now (catalogueRelease's problems), or there is no catalogue (`no-catalog`);
 * - the download failed (`download`), sent more than the catalogue says the archive is (`too-large`), or sent other
 *   bytes than it names (`size`, `hash`);
 * - the archive is not a release SiteOrigin signed (`unsigned`, `signature`), or not the one the catalogue names
 *   (`mismatch`), or does not load (`refused`);
 * - a project, an AI run or its checkpoint uses the theme (`in-use`), a newer release is installed (`downgrade`), the
 *   same request is already under way (`busy`), or the disk failed (`failed`).
 */
export type ThemeInstallFailure =
  | CatalogueReleaseProblem
  | 'no-catalog'
  | 'download'
  | 'too-large'
  | 'size'
  | 'hash'
  | 'unsigned'
  | 'signature'
  | 'mismatch'
  | 'refused'
  | 'in-use'
  | 'downgrade'
  | 'busy'
  | 'failed';

/** What came of an install from the catalogue: the release in place, canceled, or why not, in words a person reads. */
export type ThemeInstallResult =
  | { ok: true; id: string; name: string; version: string; replaced: string | null }
  | { ok: false; canceled: true; message: string }
  | { ok: false; reason: ThemeInstallFailure; message: string };

/** The themes loaded now, as far as the installed state reads them. */
export interface LoadedThemes {
  packs: readonly Pick<ThemePack, 'id' | 'version' | 'source'>[];
  /** The IDs of the app's own releases, which an installed release never replaces. */
  committed: ReadonlySet<string>;
}

/** Whether theme `id` is installed, given the newest release the catalogue offers for it. */
export function installedState(id: string, newest: string | undefined, loaded: LoadedThemes): ThemeCatalogueInstalled {
  const pack = loaded.packs.find((p) => p.id === id);
  if (!pack) return { state: 'not-installed' };
  const source = pack.source ?? 'bundled';
  // The app's own release is the one used whatever the catalogue has, and a development release is its author's own
  // build: neither is offered an update.
  if (source === 'user' && !loaded.committed.has(id) && newest !== undefined && comparePackVersions(newest, pack.version) > 0)
    return { state: 'update-available', version: pack.version, source };
  return { state: 'installed', version: pack.version, source };
}

/**
 * The themes the index offers this app now (offeredReleases: listed, compatible, not revoked, newest first; nothing
 * from an index that may not be used for discovery), with their installed state. The release archives stay in the main
 * process, which alone downloads them.
 */
export function catalogueEntries(index: CatalogueIndex, app: AppCompatibility, now: Date, loaded: LoadedThemes): ThemeCatalogueEntry[] {
  const offered = offeredReleases(index, app, now);
  if (!offered.ok) return [];
  return offered.themes.map(({ theme, releases }) => ({
    id: theme.id,
    name: theme.name,
    description: theme.description,
    author: theme.author,
    license: theme.license,
    tags: [...theme.tags],
    releases: releases.map((r) => ({ version: r.version, digest: r.digest, publishedAt: r.publishedAt, offers: r.offers })),
    installed: installedState(theme.id, releases[0]?.version, loaded)
  }));
}

/** Text folded for matching: lower case, without accents, and with runs of space as one. */
function fold(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase('en').replace(/\s+/g, ' ').trim();
}

/**
 * The entries a search finds, in the catalogue's order: each word of `query` must appear in the theme's name, one of
 * its tags, or its description, ignoring case and accents. An empty query finds every entry.
 */
export function searchThemeCatalogue<T extends Pick<ThemeCatalogueEntry, 'name' | 'tags' | 'description'>>(
  entries: readonly T[],
  query: string
): T[] {
  const words = fold(query).split(' ').filter(Boolean);
  if (!words.length) return [...entries];
  return entries.filter((entry) => {
    const fields = [entry.name, entry.description, ...entry.tags].map(fold);
    return words.every((word) => fields.some((field) => field.includes(word)));
  });
}

/**
 * A theme a picker may offer to start a new project or a redesigned copy from (#4991): one installed, which a project is
 * made from at once with no download, or one from the catalogue, which Create installs first (CreateProjectOptions'
 * `install`, its newest release). `available`: whether it can be chosen now. An installed theme always can; one from the
 * catalogue only while the catalogue can be reached, since choosing it downloads it.
 */
export type ThemeChoice =
  | { id: string; name: string; installed: true; available: true }
  | {
      id: string;
      name: string;
      installed: false;
      available: boolean;
      /** The release Create installs first: the newest the catalogue offers this app. */
      install: { version: string; digest: string };
      /** What that release offers: its site kits and style variations, which the picker offers for it. */
      offers: CatalogueOffers;
    };

/**
 * What a picker says about the themes it offers, with them (#4991):
 * - `more-online`: the catalogue can't be reached now, so only the installed themes can be chosen, and there are more
 *   online;
 * - `needs-download`: no theme is installed and none can be downloaded now, so a theme has to be downloaded first: the
 *   picker offers Try again (app.checkThemeCatalogue) and installing a `.sopack` file (app.installTheme).
 * `reason` is the catalogue's own account of why it can't be used, when it gave one.
 */
export type ThemeChoiceNotice = { kind: 'more-online' | 'needs-download'; message: string; reason?: string };

export interface ThemeChoices {
  /** The installed themes first, in the order given, then those only the catalogue has, in its order. */
  themes: ThemeChoice[];
  notice: ThemeChoiceNotice | null;
}

/** Said when no theme is installed and none can be downloaded now. */
export const NEEDS_DOWNLOAD =
  'A theme has to be downloaded before you can create a project. Connect to the internet and try again, or install a theme from a file.';
/** Said when the catalogue can be reached but offers no theme this app can install, and none is installed. */
export const NOTHING_TO_DOWNLOAD =
  'A theme has to be installed before you can create a project, and the theme catalog has none for this version of SiteOrigin Builder. Install a theme from a file, or try again later.';
/** Said when the catalogue can't be reached and themes are installed. */
export const MORE_ONLINE = 'More themes are available online. Only the installed themes can be chosen until you’re connected.';

/**
 * The themes a picker offers now, and what it says about them (#4991), from the catalogue as the main process last
 * sent it and the themes installed (the editor's loaded packs; development fixtures, which never start a project, are
 * left out). The catalogue counts as reachable while it is `fresh`, or a saved copy this launch has not checked yet,
 * and the computer is not known to be offline (`online`). A copy whose check failed, an expired one or none means the
 * catalogue's themes are listed, when it lists them, but can't be chosen. A theme installed at any version is the
 * installed one, whatever the catalogue's newest is: creating from it needs no network.
 */
export function themeChoices(
  view: Pick<ThemeCatalogueView, 'state' | 'themes'> & { reason?: string; unchecked?: true },
  installed: readonly Pick<ThemePack, 'id' | 'name' | 'devOnly'>[],
  opts: { online?: boolean } = {}
): ThemeChoices {
  const reachable = (view.state === 'fresh' || (view.state === 'stale' && !!view.unchecked)) && opts.online !== false;
  const loaded = new Set(installed.map((p) => p.id));
  const own: ThemeChoice[] = installed.filter((p) => !p.devOnly).map((p) => ({ id: p.id, name: p.name, installed: true, available: true }));
  const online: ThemeChoice[] = view.themes.flatMap((entry) => {
    const newest = entry.releases[0];
    if (loaded.has(entry.id) || !newest) return [];
    return [
      {
        id: entry.id,
        name: entry.name,
        installed: false,
        available: reachable,
        install: { version: newest.version, digest: newest.digest },
        offers: newest.offers
      }
    ];
  });
  const reason = view.state === 'fresh' ? undefined : view.reason;
  const why = reason ? { reason } : {};
  // Whether there may be more online than is installed: the copy lists some, or there is no copy to say.
  const more = online.length > 0 || view.state === 'unavailable' || view.state === 'expired';
  let notice: ThemeChoiceNotice | null = null;
  if (!own.length && !reachable) notice = { kind: 'needs-download', message: NEEDS_DOWNLOAD, ...why };
  else if (!own.length && !online.length) notice = { kind: 'needs-download', message: NOTHING_TO_DOWNLOAD };
  else if (!reachable && more) notice = { kind: 'more-online', message: MORE_ONLINE, ...why };
  return { themes: [...own, ...online], notice };
}

/**
 * Why a project can't be made from catalogue release `release` with `starter` and `variation` (#4991), or null: checked
 * before the release is downloaded, so a choice it doesn't offer downloads nothing. Only a listed release starts a new
 * project (an archived one is kept for the projects that pin it), and only with one of its site kits or an empty site
 * (`blank`; `showcase` in a development build), and one of its style variations or none.
 */
export function catalogueChoiceProblem(
  release: Pick<CatalogueRelease, 'status' | 'offers'>,
  starter: string,
  variation: string | null | undefined,
  themeName: string
): string | null {
  if (release.status !== 'listed') return `This release of ${themeName} is no longer offered. Choose the theme again.`;
  if (starter !== 'blank' && starter !== 'showcase' && !release.offers.siteKits.some((k) => k.id === starter))
    return `The ${themeName} theme has no starting point "${starter}". Choose another.`;
  if (variation && starter !== 'showcase' && !release.offers.styleVariations.some((v) => v.id === variation))
    return `The ${themeName} theme has no style "${variation}". Choose another.`;
  return null;
}

/**
 * One of the catalogue's pictures (a release's cover) as the main process hands it to the editor (#5062), which never
 * fetches one itself:
 * - `ready`: the picture, checked against the size and SHA-256 the index lists, with its MIME type;
 * - `offline`: the catalogue's server could not be reached and no copy is kept;
 * - `failed`: the picture is not one the catalogue offers now, or what came was not it, and why.
 * Each reason is in words a person reads. A picker shows its own loading state until the answer comes.
 */
export type CatalogueImage =
  { state: 'ready'; type: string; bytes: Uint8Array } | { state: 'offline'; reason: string } | { state: 'failed'; reason: string };
