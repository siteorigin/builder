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

/**
 * What the theme catalogue offers a project open read-only for want of its theme (#4993), whose lock pins `pinned` (and
 * which has `installed` here instead, an older release or another copy, when it has one):
 * - `offer`: the release to download, by name, with its archive's size: the pinned release itself, or (when that one is
 *   withdrawn or no longer to be had, `instead` saying why) the newest release newer than it, which the pin accepts;
 * - `installed`: the release the project needs is installed now, so it can be reopened for editing;
 * - `offline`: the catalogue could not be reached, so nothing can be downloaded until it can;
 * - `refused`: the catalogue has nothing this app may install for it, and why, with what to do instead (a withdrawn pin
 *   with nothing newer, a theme it does not have, an out-of-date catalogue);
 * - `unavailable`: there is no catalogue to ask (`reason` says why, or is null when this launch uses none);
 * - `none`: the project open now is not one open read-only for want of its theme.
 */
export type MissingThemeOffer =
  | {
      state: 'offer';
      theme: string;
      name: string;
      version: string;
      digest: string;
      /** Bytes of the release's archive. */
      size: number;
      pinned: string;
      installed: string | null;
      instead: string | null;
    }
  | { state: 'installed' }
  | { state: 'offline'; reason: string }
  | { state: 'refused'; reason: string }
  | { state: 'unavailable'; reason: string | null }
  | { state: 'none' };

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
 * One of the catalogue's pictures (a release's cover) as the main process hands it to the editor (#5062), which never
 * fetches one itself:
 * - `ready`: the picture, checked against the size and SHA-256 the index lists, with its MIME type;
 * - `offline`: the catalogue's server could not be reached and no copy is kept;
 * - `failed`: the picture is not one the catalogue offers now, or what came was not it, and why.
 * Each reason is in words a person reads. A picker shows its own loading state until the answer comes.
 */
export type CatalogueImage =
  { state: 'ready'; type: string; bytes: Uint8Array } | { state: 'offline'; reason: string } | { state: 'failed'; reason: string };
