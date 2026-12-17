/**
 * The theme catalogue as the editor sees it (#4985): the themes the app could install or update from the newest signed
 * catalogue index the main process verified (main/packs/theme-catalogue.ts), each with what its releases offer and
 * whether it is installed, and the state of the catalogue as a whole. The app searches this verified listing locally, without a network request.
 *
 * Like catalogue-index.ts, it imports nothing of Node or the main process, so the editor can import it.
 */
import {
  offeredReleases,
  type AppCompatibility,
  type CatalogueFeatured,
  type CatalogueIndex,
  type CatalogueKitDebut,
  type CatalogueOffers,
  type CataloguePictures,
  type CatalogueReleaseProblem,
  type RevokedRelease
} from './catalogue-index';
import { comparePackVersions, type ThemePack } from './pack';

/** Use the latest eligible release, prefer installed releases offline, or show only installed releases. */
export type DesignSearchScope = 'all' | 'saved' | 'installed';

export interface DesignMatches {
  /** Design keys grouped by their closest match, from a kit's name, its own tags and its kind of site to the theme it belongs to. */
  ranked: string[][];
  /** Theme IDs matched independently, for themes shown without a design. */
  themes: string[];
}

/** A release the app could install: the newest first, each with exactly what it offers. */
export interface ThemeCatalogueRelease {
  version: string;
  /** SHA-256 of the release's `pack.json`: what a project pins it by. */
  digest: string;
  publishedAt: string;
  /** The size of its `.sopack` in bytes: what installing it downloads. Its address stays in the main process. */
  size: number;
  /**
   * Its site kits (with their site types), style variations, fonts and cover records, and when the index has them, its
   * content counts and full-length page renders (#5139).
   */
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
  /** When it first appeared in the catalogue, when the index says (#5139). */
  firstPublishedAt?: string;
  /** Its editorial priority from 0 to 10, when the index rates it (#5566, CatalogueTheme.rating): never shown. */
  rating?: number;
  /** When each of its site kits first appeared, for the kits the index dates (#5139). */
  kitDebuts?: CatalogueKitDebut[];
}

/**
 * The catalogue's state:
 * - `fresh`: the newest index, fetched or confirmed unchanged since the last check;
 * - `stale`: a copy saved earlier, shown because the catalogue could not be checked now (`reason` says why);
 * - `expired`: the newest index the app has is past its expiry, so nothing is offered from it until a current one is
 *   fetched;
 * - `unavailable`: no index to show, or none this launch may fetch, and why.
 * `checkedAt` is when the index shown was last fetched or confirmed unchanged.
 */
export type ThemeCatalogueState =
  | { state: 'fresh'; checkedAt: string }
  | { state: 'stale'; checkedAt: string; reason: string }
  | { state: 'expired'; reason: string }
  | { state: 'unavailable'; reason: string };

/** A theme of the index, by its ID, and its rating and launch date there when it has them (#5566, #5675). */
export interface CatalogueThemeRank {
  id: string;
  rating?: number;
  firstPublishedAt?: string;
}

/** Every theme an index lists, in its order, with its rating and launch date: ThemeCatalogueView's `ranked`. */
export const catalogueRanks = (index: Pick<CatalogueIndex, 'themes'>): CatalogueThemeRank[] =>
  index.themes.map((t) => ({
    id: t.id,
    ...(t.rating !== undefined ? { rating: t.rating } : {}),
    ...(t.firstPublishedAt !== undefined ? { firstPublishedAt: t.firstPublishedAt } : {})
  }));

/** What the editor is sent: the catalogue's state, the index it shows, and the themes on offer (none unless fresh or stale). */
export type ThemeCatalogueView = ThemeCatalogueState & {
  /** The index shown, while there is one. */
  index: { sequence: number; issuedAt: string; expiresAt: string } | null;
  themes: ThemeCatalogueEntry[];
  /**
   * Every release the index shown has withdrawn (#4997), while there is one, expired or not: revocations never lapse,
   * so an installed release they name is flagged even when nothing can be offered in its place.
   */
  revoked: RevokedRelease[];
  /**
   * The designs a gallery leads with, in SiteOrigin's order (#5139), while themes are offered from the index shown:
   * each a theme's site kit, which a picker matches against the designs it shows (one it doesn't show is passed over).
   * Empty when the index has none, or may not be used now (discoveryProblem: it has expired, or the clock reads more than
   * five minutes before it was issued).
   */
  featured: CatalogueFeatured[];
  /**
   * Every theme the index shown lists, in its order, with its rating (#5566), while themes are offered from it: also a
   * theme none of whose releases this app can use, so an installed release of it keeps its place and rating
   * (catalogue/design-priority.ts). Absent, the order of `themes` is the index's, and their ratings theirs.
   */
  ranked?: CatalogueThemeRank[];
  /**
   * Whether asking for the catalogue again can fetch it (BuilderApi.app.checkThemeCatalogue, #4991): false for a launch
   * that names no catalogue, and for one that reads only a test's fixture, so a picker offers no Try again that can't work.
   */
  canCheck: boolean;
  /** The last check could not reach the server. Prefer local designs, even on a network with no internet. */
  unreachable?: true;
  /**
   * Whether this launch's first check of the catalogue is still to answer, where one can be made (#5151): a surface that
   * shows the catalogue's designs (Welcome's showcase) waits for it rather than saying there are none while it runs.
   */
  unanswered?: boolean;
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
  /**
   * Only when the theme is not installed (#4991): a project made from a theme the catalogue offers installs it first,
   * and when its turn comes, the theme may have been installed meanwhile (from a file, say). Any release of it loaded
   * then is the one used, so nothing is downloaded and none is replaced: the answer is `ok` with `already`.
   */
  ifMissing?: boolean;
  /**
   * An update a person asked for in App settings › Themes (#4997): it replaces an older release of the theme. When its
   * turn comes, a release of the theme at this version or a newer one may have been installed meanwhile (from a file,
   * say): that one is kept, nothing is downloaded, and the answer is `ok` with `already`.
   */
  update?: boolean;
  /**
   * For a live session's guest, the release its host names (#4995, catalogue/host-themes.ts): installed only while no
   * release of the theme is loaded, or an older first-party one that it updates; done already when that very release is
   * loaded; refused (`clash`) when another release is loaded that it must not replace.
   */
  guest?: boolean;
}

/**
 * Whether the catalogue can install a release now (#4995): the size of its download and the theme's name as the index
 * lists it, or why not (catalogueRelease's problems, or `no-catalog` when there is no index to look in), in words a
 * person reads. Found listed or archived.
 */
export type CatalogueReleaseInfo =
  { ok: true; size: number; name?: string } | { ok: false; reason: CatalogueReleaseProblem | 'no-catalog'; message: string };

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
 * - a project, an AI run or its checkpoint uses the theme (`in-use`), a newer release is installed (`downgrade`),
 *   another release a live session's guest must not replace is loaded (`clash`), the same request is already under way
 *   (`busy`), or the disk failed (`failed`).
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
  | 'clash'
  | 'busy'
  | 'failed';

/** What came of an install from the catalogue: the release in place, canceled, or why not, in words a person reads. */
export type ThemeInstallResult =
  /**
   * `already`: asked for `ifMissing`, the theme was installed by its turn, or asked for as an `update`, that release or a
   * newer one was; this is the release loaded.
   */
  | { ok: true; id: string; name: string; version: string; replaced: string | null; already?: true }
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
    releases: releases.map((r) => ({
      version: r.version,
      digest: r.digest,
      publishedAt: r.publishedAt,
      size: r.archive.size,
      offers: r.offers
    })),
    installed: installedState(theme.id, releases[0]?.version, loaded),
    ...(theme.firstPublishedAt !== undefined ? { firstPublishedAt: theme.firstPublishedAt } : {}),
    ...(theme.rating !== undefined ? { rating: theme.rating } : {}),
    ...(theme.kitDebuts ? { kitDebuts: theme.kitDebuts.map((d) => ({ ...d })) } : {})
  }));
}

/** Text folded for matching: lower case, without accents, and with runs of space as one. */
export function fold(text: string): string {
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
 * One of the catalogue's pictures (a release's cover or full-length render) as the main process hands it to the editor (#5062), which never
 * fetches one itself:
 * - `ready`: the picture, checked against the size and SHA-256 the index lists, with its MIME type;
 * - `offline`: the catalogue's server could not be reached and no copy is kept;
 * - `failed`: the picture is not one the catalogue offers now, or what came was not it, and why.
 * Each reason is in words a person reads. A picker shows its own loading state until the answer comes.
 */
export type CatalogueImage =
  { state: 'ready'; type: string; bytes: Uint8Array } | { state: 'offline'; reason: string } | { state: 'failed'; reason: string };

/**
 * A release's previews file (#5877) as the main process hands it to the editor: every cover and full-length render of the
 * release, checked as the index is, or why not, as for a picture (CatalogueImage). Each of its pictures is then asked for
 * by its own digest.
 */
export type CataloguePreviewsAnswer = ({ state: 'ready' } & CataloguePictures) | Exclude<CatalogueImage, { state: 'ready' }>;

/**
 * Whose turn a picture waits for when it has to be fetched (#5144): `open` for the design a person has open, whose
 * pictures go ahead of every `gallery` card's still waiting; within each, in the order they came to wait.
 */
export type CatalogueImagePriority = 'open' | 'gallery';

/**
 * What a project open read-only for want of its theme (#4993) can do about it, as Project health offers it:
 * - `download`: the release that repairs it, `exact` when it is the very release the project pins, else the newest one
 *   the pin accepts (`instead` says why not the exact one), with the archive's size;
 * - `installed`: the release it needs is installed now, so reopening it edits it;
 * - `offline`: there is no theme catalog to download it from now (`reason`), so it can be downloaded once online;
 * - `unavailable`: the catalog has no release that repairs it, and why, with what to do instead.
 */
export type MissingThemeOffer =
  | {
      state: 'download';
      theme: string;
      name: string;
      /** The release the project pins. */
      pinned: string;
      version: string;
      digest: string;
      /** The archive's size in bytes. */
      size: number;
      exact: boolean;
      instead?: string;
    }
  /** `pinned` and `digest` are the lock's, which a reopening names. */
  | { state: 'installed'; theme: string; pinned: string; digest: string }
  /**
   * The release the project adopted can't be downloaded (`reason` says why), and a newer release of its theme is
   * installed (#5350): the project may be updated to it, explicitly, which records it in its theme lock and reopens it
   * to edit. `version` and `digest` are the installed release's. `committed`: that release is a checkout's committed one
   * SiteOrigin signed (#5459), which comes with this copy of SiteOrigin Studio rather than being installed.
   */
  | {
      state: 'update';
      theme: string;
      name: string;
      pinned: string;
      version: string;
      digest: string;
      reason: string;
      committed?: true;
    }
  | { state: 'offline'; theme: string; pinned: string; reason: string }
  | { state: 'unavailable'; theme: string; pinned: string; reason: string };

/** What came of downloading a project's missing theme and reopening it to edit (#4993). */
export type MissingThemeInstallResult =
  | { ok: true }
  | {
      ok: false;
      message: string;
      canceled?: true;
      /** The theme was installed, but the project was not reopened (`message` says why). */
      installed?: true;
      /** What the catalogue offers changed since the offer shown: ask again before downloading. */
      changed?: true;
    };

/**
 * Whether the catalogue lists the very release installed (its manifest digest), rather than only a newer one of its
 * theme: then what it pictures of it is that release's (installedKitCovers keeps its full-length renders, #5301).
 */
export function installedReleaseListed(
  view: Pick<ThemeCatalogueView, 'themes'> | null | undefined,
  theme: { id: string; digest?: string }
): boolean {
  if (theme.digest === undefined) return false;
  return !!view?.themes.find((t) => t.id === theme.id)?.releases.some((r) => r.digest === theme.digest);
}

/**
 * What the catalogue says an installed release offers, for its pictures (kit-covers.ts): the catalogue's copy of that
 * very release (its manifest digest), else, since the catalogue lists only a theme's current release, the newest one it
 * offers of the theme, whose kits picture the installed ones by kit and page. Null when the catalogue offers none of
 * the theme: then it has no pictures to show.
 */
export function installedReleaseOffers(
  view: Pick<ThemeCatalogueView, 'themes'> | null | undefined,
  theme: { id: string; digest?: string }
): CatalogueOffers | null {
  const entry = view?.themes.find((t) => t.id === theme.id);
  if (!entry) return null;
  return ((theme.digest !== undefined && entry.releases.find((r) => r.digest === theme.digest)) || entry.releases[0])?.offers ?? null;
}
