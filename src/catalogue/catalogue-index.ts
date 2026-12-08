/**
 * The theme catalogue index (#4979): the one list of published theme releases that builder-themes' CI writes and signs
 * and the app fetches and trusts. It tells the app which releases it may install, and lets a person browse the themes
 * and the kinds of site each one offers before anything downloads.
 *
 * This module holds the index's types and the rules that read a verified index; it imports nothing of Node or the
 * main process, so the editor can read an index the main process has handed it. Reading, verifying and signing the
 * file are main/packs/catalogue-index.ts.
 */
import type { SiteType } from './content';
import { comparePackVersions, type ThemePack } from './pack';

/** The index format this version of the app reads. */
export const CATALOGUE_INDEX_FORMAT = 1;

/**
 * The file builder-themes publishes: the index and its signature as one object, so a cache can never pair an index
 * with another's signature. The signature covers the exact bytes `payload` decodes to, and only those bytes are read.
 */
export interface SignedCatalogueIndex {
  /** Which trusted catalogue key made the signature. */
  keyId: string;
  /** Ed25519 over the payload's bytes, base64. */
  signature: string;
  /** The index as canonical JSON (RFC 8785) in UTF-8, base64. */
  payload: string;
}

/** The index itself: what the signed payload decodes to. */
export interface CatalogueIndex {
  format: typeof CATALOGUE_INDEX_FORMAT;
  /** Rises with every index published: an app never accepts one lower than the highest it has seen. */
  sequence: number;
  /** When it was issued and when it stops being good for offering themes, ISO 8601 in UTC. */
  issuedAt: string;
  expiresAt: string;
  /** Every release SiteOrigin has withdrawn, ever: a release once listed here stays listed. */
  revoked: RevokedRelease[];
  themes: CatalogueTheme[];
}

/** A withdrawn release, named as a project pins it. */
export interface RevokedRelease {
  theme: string;
  version: string;
  /** SHA-256 of the release's `pack.json`: what the revocation matches. */
  digest: string;
  /** Why it was withdrawn, in words a person reads. */
  reason: string;
}

export interface CatalogueTheme {
  id: string;
  name: string;
  description: string;
  author: string;
  /** SPDX identifier of its components' licence. */
  license: string;
  tags: string[];
  /** Every published release of it, newest or not, in any order. */
  releases: CatalogueRelease[];
}

/** A file the index points at: where it is published, and the size and hash it must have. */
export interface CatalogueFile {
  /** An `https:` URL. */
  url: string;
  size: number;
  sha256: string;
}

export interface CatalogueRelease {
  version: string;
  /** The `.sopack` of the release. */
  archive: CatalogueFile;
  /** SHA-256 of the release's `pack.json`: the digest a project pins, and what a revocation names. */
  digest: string;
  /** When it was published, ISO 8601 in UTC. */
  publishedAt: string;
  /** A listed release is offered; an archived one is installed only for a project that pins it. */
  status: 'listed' | 'archived';
  compatibility: CatalogueCompatibility;
  /** What the release contains, so a picker shows exactly what installing it gives. */
  offers: CatalogueOffers;
}

export interface CatalogueCompatibility {
  /** The release format (PACK_FORMAT) and document schema (SCHEMA_VERSION) it was built for: each must match exactly. */
  format: number;
  schemaVersion: number;
  /** The app versions it runs in: from `min`, and before `below` when it is given. */
  app: { min: string; below?: string };
}

export interface CatalogueOffers {
  siteKits: CatalogueKit[];
  /** The kit New project selects first, one of `siteKits`. */
  defaultKit?: string;
  styleVariations: CatalogueVariation[];
  /** The names of the fonts its tokens use, as a person reads them. */
  fonts: string[];
  covers: CatalogueCover[];
}

export interface CatalogueKit {
  id: string;
  name: string;
  description: string;
  siteTypes: SiteType[];
  tags: string[];
  pages: { key: string; title: string }[];
  /** The style variation it applies, one of the release's `styleVariations`. */
  variation?: string;
  /** Whether its pages come with sample pictures. */
  samplePictures: boolean;
}

export interface CatalogueVariation {
  id: string;
  name: string;
  /** CSS colours a picker shows for it. */
  swatches: string[];
}

/** A picture of one of a kit's pages, as the release's own covers are drawn. */
export interface CatalogueCover extends CatalogueFile {
  kit: string;
  page: string;
  viewport: 'desktop' | 'phone';
  width: number;
  height: number;
  alt: string;
}

/*
 * Revocation. SiteOrigin withdraws a release by adding it to the index's `revoked` list, which only ever grows, and a
 * revocation matches a release by its manifest digest alone: the SHA-256 of `pack.json`, which names the theme and
 * version, so two copies with one digest are one release however each arrived, and one with another digest is another
 * release. Once the app has verified an index (main/packs/catalogue-index.ts), its revocations apply to:
 *
 * - catalogue installs: a revoked release is never offered or installed, listed or archived (catalogueRelease);
 * - copies already installed: an installed release with a revoked digest stops loading, signed or not, and a project
 *   that pins it is offered the newest release it may move to instead (installedRevocation);
 * - `.sopack` files installed by hand: the same rule, at install and at every load, since the digest is the release;
 * - code other releases reuse: an unsigned installed release may reuse code only a first-party release brings
 *   (loader.ts reusesBeyond), and a revoked release no longer vouches for any (reviewedCode). Code another first-party
 *   release that is not revoked brings stays reviewed, so one bad release does not withdraw code it shares.
 *
 * The app's own releases (a checkout's committed ones) and a theme author's development releases are not installed
 * copies of a published release, so no revocation reaches them.
 *
 * Revocations never lapse. An app that cannot fetch a fresh index keeps applying every revocation of the newest index
 * it verified, expired or not; it offers and installs nothing from an expired one, and keeps loading the installed
 * releases no revocation names, so its projects open as they did.
 */

/** The revocation that names this release (its manifest digest), if any. */
export function revocationOf(revoked: readonly RevokedRelease[], release: { digest?: string }): RevokedRelease | null {
  return (release.digest && revoked.find((r) => r.digest === release.digest)) || null;
}

/**
 * The revocation that stops an installed release loading: one that names its digest, whether it came from the
 * catalogue or a file, signed or not. The app's own and development releases are never revoked.
 */
export function installedRevocation(revoked: readonly RevokedRelease[], pack: Pick<ThemePack, 'source' | 'digest'>): RevokedRelease | null {
  return pack.source === 'user' ? revocationOf(revoked, pack) : null;
}

/**
 * The code an unsigned installed release may reuse unchanged: what the first-party releases that are not revoked
 * bring. A revoked first-party release vouches for nothing, but code another one also brings stays reviewed.
 */
export function reviewedCode(
  packs: readonly Pick<ThemePack, 'source' | 'digest' | 'firstParty' | 'components'>[],
  revoked: readonly RevokedRelease[]
): Set<string> {
  const reviewed = new Set<string>();
  for (const pack of packs) {
    if (!pack.firstParty || installedRevocation(revoked, pack)) continue;
    for (const c of pack.components) if (c.kind === 'code' && c.source) reviewed.add(c.source);
  }
  return reviewed;
}

/**
 * Why the index may no longer be used to discover and install themes: it has expired. Null while it has not. Its
 * revocations apply all the same, so a caller holding an index checks this again each time it offers or installs.
 */
export function expiryProblem(index: Pick<CatalogueIndex, 'expiresAt'>, now: Date): string | null {
  if (now.getTime() < Date.parse(index.expiresAt)) return null;
  return `The theme catalogue is out of date: it expired at ${index.expiresAt.slice(0, 16).replace('T', ' ')} UTC. Themes can be browsed and installed from it again once a current one is fetched.`;
}

/** What this app reads, which a release must have been built for. */
export interface AppCompatibility {
  /** The app's own version. */
  version: string;
  /** PACK_FORMAT and SCHEMA_VERSION. */
  format: number;
  schemaVersion: number;
}

/** Whether this app can load the release: its format and schema exactly, and the app's version within its range. */
export function runsIn(release: Pick<CatalogueRelease, 'compatibility'>, app: AppCompatibility): boolean {
  const c = release.compatibility;
  return (
    c.format === app.format &&
    c.schemaVersion === app.schemaVersion &&
    comparePackVersions(app.version, c.app.min) >= 0 &&
    (c.app.below === undefined || comparePackVersions(app.version, c.app.below) < 0)
  );
}

/**
 * The releases this app may offer, theme by theme in the index's order: each listed release that runs in it and no
 * revocation names, newest first. A theme with none is left out. Each release carries its own offers, so an older
 * release never shows a kit only a newer one has.
 */
export function offeredReleases(index: CatalogueIndex, app: AppCompatibility): { theme: CatalogueTheme; releases: CatalogueRelease[] }[] {
  return index.themes.flatMap((theme) => {
    const releases = theme.releases
      .filter((r) => r.status === 'listed' && runsIn(r, app) && !revocationOf(index.revoked, r))
      .sort((a, b) => comparePackVersions(b.version, a.version));
    return releases.length ? [{ theme, releases }] : [];
  });
}

/**
 * The release of `theme` at `version` the catalogue may install, listed or archived (a project that pins an archived
 * release may still fetch it), or why it may not, in words a person reads.
 */
export function catalogueRelease(
  index: CatalogueIndex,
  theme: string,
  version: string,
  app: AppCompatibility
): { ok: true; theme: CatalogueTheme; release: CatalogueRelease } | { ok: false; reason: string } {
  const t = index.themes.find((x) => x.id === theme);
  const release = t?.releases.find((r) => r.version === version);
  if (!t || !release) return { ok: false, reason: `The theme catalogue has no release ${version} of "${theme}".` };
  const revoked = revocationOf(index.revoked, release);
  if (revoked) return { ok: false, reason: `SiteOrigin withdrew ${t.name} ${version}: ${revoked.reason}` };
  if (!runsIn(release, app)) return { ok: false, reason: `${t.name} ${version} does not run in this version of SiteOrigin Builder.` };
  return { ok: true, theme: t, release };
}
