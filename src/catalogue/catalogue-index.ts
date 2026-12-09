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
 * release. These are the rules the app applies with the revocations of the newest index it has verified
 * (main/packs/catalogue-index.ts), at every install and every load:
 *
 * - catalogue installs: a revoked release is never offered or installed, listed or archived (catalogueRelease,
 *   offeredReleases);
 * - copies already installed: a release with a revoked digest stops loading, signed or not, and so does the app's own
 *   copy of it (a committed or bundled release is byte for byte a published one), so a project that pins it is
 *   offered a release it may move to instead (packRevocation);
 * - `.sopack` files installed by hand: the same rule, at install and at every load, since the digest is the release;
 * - code other releases reuse: an unsigned installed release may reuse code only a first-party release brings
 *   (loader.ts reusesBeyond), and a revoked release no longer vouches for any (reviewedCode). Code another first-party
 *   release that is not revoked brings stays reviewed, so one bad release does not withdraw code it shares.
 *
 * A theme author's development release (dev-packs.ts) is trusted for the launch that names its folder, which is that
 * person's own decision, so no revocation reaches it.
 *
 * Revocations never lapse. An app that cannot fetch a fresh index keeps applying every revocation of the newest index
 * it verified, expired or not; it offers and installs nothing from an expired one (discoveryProblem), and keeps
 * loading the installed releases those rules leave alone, so its projects open as they did.
 */

/** The revocation that names this release (its manifest digest), if any. */
export function revocationOf(revoked: readonly RevokedRelease[], release: { digest?: string }): RevokedRelease | null {
  return (release.digest && revoked.find((r) => r.digest === release.digest)) || null;
}

/**
 * The revocation that stops a loaded release: one that names its digest, whether the release was installed from the
 * catalogue or a file, signed or not, or is the app's own copy of it. A development release is never revoked.
 */
export function packRevocation(revoked: readonly RevokedRelease[], pack: Pick<ThemePack, 'source' | 'digest'>): RevokedRelease | null {
  return pack.source === 'dev' ? null : revocationOf(revoked, pack);
}

/**
 * The code an unsigned installed release may reuse unchanged: what the first-party releases that are not revoked
 * bring. A revoked first-party release vouches for nothing, but code another one also brings stays reviewed. `packs`
 * is every release the main process's scan read (loader.ts scanPacks), not only those that won their ID.
 */
export function reviewedCode(
  packs: readonly Pick<ThemePack, 'source' | 'digest' | 'firstParty' | 'components'>[],
  revoked: readonly RevokedRelease[]
): Set<string> {
  const reviewed = new Set<string>();
  for (const pack of packs) {
    if (!pack.firstParty || packRevocation(revoked, pack)) continue;
    for (const c of pack.components) if (c.kind === 'code' && c.source) reviewed.add(c.source);
  }
  return reviewed;
}

/** How far behind an index's issue time the clock may read before it is taken to be wrong. */
const CLOCK_SLACK_MS = 5 * 60 * 1000;

/**
 * Why the index may not be used to discover and install themes now: it has expired, or the clock reads before the
 * index was issued, so it can't tell whether it has. Null while it may. Its revocations apply either way, so a caller
 * holding an index asks again each time it offers or installs.
 */
export function discoveryProblem(index: Pick<CatalogueIndex, 'issuedAt' | 'expiresAt'>, now: Date): string | null {
  const at = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;
  if (!Number.isFinite(now.getTime()))
    return "This computer's clock can't be read, so the theme catalogue can't be checked for being current.";
  if (now.getTime() < Date.parse(index.issuedAt) - CLOCK_SLACK_MS)
    return `This computer's clock is behind: the theme catalogue was issued at ${at(index.issuedAt)}. Themes can be browsed and installed once the clock is right.`;
  if (now.getTime() >= Date.parse(index.expiresAt))
    return `The theme catalogue is out of date: it expired at ${at(index.expiresAt)}. Themes can be browsed and installed again once a current catalogue is fetched.`;
  return null;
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
 * The releases this app may offer now, theme by theme in the index's order: each listed release that runs in it and no
 * revocation names, newest first, and a theme with none left out. Each release carries its own offers, so an older
 * release never shows a kit only a newer one has. Nothing is offered from an index that has expired.
 */
export function offeredReleases(
  index: CatalogueIndex,
  app: AppCompatibility,
  now: Date
): { ok: true; themes: { theme: CatalogueTheme; releases: CatalogueRelease[] }[] } | { ok: false; reason: string } {
  const problem = discoveryProblem(index, now);
  if (problem) return { ok: false, reason: problem };
  const themes = index.themes.flatMap((theme) => {
    const releases = theme.releases
      .filter((r) => r.status === 'listed' && runsIn(r, app) && !revocationOf(index.revoked, r))
      .sort((a, b) => comparePackVersions(b.version, a.version));
    return releases.length ? [{ theme, releases }] : [];
  });
  return { ok: true, themes };
}

/**
 * Why the catalogue may not install a release now: the index may not be used to install anything (discoveryProblem),
 * SiteOrigin withdrew the release, the catalogue's copy is not the one the project pins, the index has no such release,
 * or it does not run in this app.
 */
export type CatalogueReleaseProblem = 'not-current' | 'withdrawn' | 'other-copy' | 'missing' | 'incompatible';

/**
 * The release the catalogue may install now for `want` (a theme and version, and the digest a project pins when there
 * is one), listed or archived, since a project that pins an archived release may still fetch it; or why it may not, in
 * words a person reads. Choosing another release in its place is the caller's.
 */
export function catalogueRelease(
  index: CatalogueIndex,
  want: { theme: string; version: string; digest?: string },
  app: AppCompatibility,
  now: Date
): { ok: true; theme: CatalogueTheme; release: CatalogueRelease } | { ok: false; code: CatalogueReleaseProblem; reason: string } {
  const problem = discoveryProblem(index, now);
  if (problem) return { ok: false, code: 'not-current', reason: problem };
  const t = index.themes.find((x) => x.id === want.theme);
  const release = t?.releases.find((r) => r.version === want.version);
  const label = `${t?.name ?? `"${want.theme}"`} ${want.version}`;
  // The project's own copy withdrawn, or the catalogue's copy another one; then the catalogue's copy withdrawn, or (with
  // no copy of its own to compare) a revocation of that theme and version.
  const withdrawn = (r: RevokedRelease) => ({
    ok: false as const,
    code: 'withdrawn' as const,
    reason: `SiteOrigin withdrew ${label}: ${r.reason}`
  });
  const own = want.digest === undefined ? null : revocationOf(index.revoked, want);
  if (own) return withdrawn(own);
  if (release && want.digest !== undefined && want.digest !== release.digest)
    return {
      ok: false,
      code: 'other-copy',
      reason: `The theme catalogue's ${label} is not the copy this project was made with: their contents differ.`
    };
  const revoked = release
    ? revocationOf(index.revoked, release)
    : want.digest === undefined
      ? (index.revoked.find((r) => r.theme === want.theme && r.version === want.version) ?? null)
      : null;
  if (revoked) return withdrawn(revoked);
  if (!t || !release)
    return { ok: false, code: 'missing', reason: `The theme catalogue has no release ${want.version} of "${want.theme}".` };
  if (!runsIn(release, app))
    return { ok: false, code: 'incompatible', reason: `${label} does not run in this version of SiteOrigin Builder.` };
  return { ok: true, theme: t, release };
}

/**
 * The release that repairs a project whose theme is missing here (#4993), for its pin (the theme, and the version and
 * digest its theme lock records, when it records them): the exact release first, listed or archived (catalogueRelease).
 * Only when that one is withdrawn or no longer to be had (the catalogue has no such release, its copy is another one,
 * or it does not run in this app) is the newest release it offers that is newer than the pin taken instead, since the
 * pin accepts a newer one; `instead` then says why the pinned release can't be fetched. A pin with no version takes the
 * newest release offered. An index that may not be used to install anything offers nothing in its place.
 */
export function pinnedRelease(
  index: CatalogueIndex,
  pin: { theme: string; version?: string; digest?: string },
  app: AppCompatibility,
  now: Date
):
  | { ok: true; theme: CatalogueTheme; release: CatalogueRelease; instead: string | null }
  | { ok: false; code: CatalogueReleaseProblem; reason: string } {
  let problem: { code: Exclude<CatalogueReleaseProblem, 'not-current'>; reason: string } | null = null;
  if (pin.version !== undefined) {
    const exact = catalogueRelease(index, { theme: pin.theme, version: pin.version, ...(pin.digest ? { digest: pin.digest } : {}) }, app, now);
    if (exact.ok) return { ok: true, theme: exact.theme, release: exact.release, instead: null };
    if (exact.code === 'not-current') return exact;
    problem = { code: exact.code, reason: exact.reason };
  } else {
    const stale = discoveryProblem(index, now);
    if (stale) return { ok: false, code: 'not-current', reason: stale };
  }
  const t = index.themes.find((x) => x.id === pin.theme);
  const newer = (t?.releases ?? [])
    .filter(
      (r) =>
        r.status === 'listed' &&
        runsIn(r, app) &&
        !revocationOf(index.revoked, r) &&
        (pin.version === undefined || comparePackVersions(r.version, pin.version) > 0)
    )
    .sort((a, b) => comparePackVersions(b.version, a.version))[0];
  if (t && newer) return { ok: true, theme: t, release: newer, instead: problem?.reason ?? null };
  const name = t?.name ?? `"${pin.theme}"`;
  if (!problem)
    return { ok: false, code: 'missing', reason: `The theme catalog has no release of ${name} that runs in this version of SiteOrigin Builder.` };
  // What to do instead, when the catalogue has nothing newer to offer in its place.
  const next: Record<typeof problem.code, string> = {
    withdrawn: `It can't be downloaded, and the theme catalog has no newer release of ${name} for this version of SiteOrigin Builder yet. Check again once SiteOrigin publishes one, or update SiteOrigin Builder.`,
    'other-copy': `Install the copy it was made with from the theme's file, or a newer release once one is published.`,
    missing: `Install the theme from its file: ask whoever shared the project for it.`,
    incompatible: `Update SiteOrigin Builder, or open the project in a version of SiteOrigin Builder that the release runs in.`
  };
  return { ok: false, code: problem.code, reason: `${problem.reason} ${next[problem.code]}` };
}
