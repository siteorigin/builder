/**
 * The theme catalogue index (#4979): the one list of published theme releases that studio-themes' CI writes and signs
 * and the app fetches and trusts. It tells the app which releases it may install, and lets a person browse the themes
 * and the kinds of site each one offers before anything downloads.
 *
 * This module holds the index's types and the rules that read a verified index; it imports nothing of Node or the
 * main process, so the editor can read an index the main process has handed it. Reading, verifying and signing the
 * file are main/packs/catalogue-index.ts.
 */
import type { CollectionKind } from '@shared/types';
import { CAPTURE_VIEWPORTS, type SiteType } from './content';
import { comparePackVersions, type ThemePack } from './pack';

/** The index format this version of the app reads. */
export const CATALOGUE_INDEX_FORMAT = 1;
/**
 * The most covers of one kit the index lists for a release whose pictures are in a previews file (#5877): openingCovers
 * (kit-covers.ts) picks three, and one more leaves room to pick another without an app refusing the index.
 */
export const CATALOGUE_OPENING_COVERS_MAX = 4;
/** The format of a release's previews file (CataloguePreviews) this version of the app reads. */
export const CATALOGUE_PREVIEWS_FORMAT = 1;

/**
 * The most the pictures an index lists may be (#5139), which the picture fetcher (main/packs/catalogue-images.ts) reads
 * no more than:
 * - `bytes`: any picture, a cover or a render. The fetcher refuses a heavier cover when it is asked for; the index
 *   refuses a heavier render, so studio-themes can never publish one too heavy for the app to fetch;
 * - a render is a whole page at its viewport's capture width in pixels (`renderWidth`: its CSS width times its
 *   density, CAPTURE_VIEWPORTS, #5211) and at most `renderHeight` pixels tall, the most a WebP picture can be: a page
 *   taller than that is cut there.
 */
export const CATALOGUE_PICTURE_LIMITS = {
  bytes: 4 * 1024 * 1024,
  renderWidth: {
    desktop: CAPTURE_VIEWPORTS.desktop.width * CAPTURE_VIEWPORTS.desktop.deviceScaleFactor,
    phone: CAPTURE_VIEWPORTS.phone.width * CAPTURE_VIEWPORTS.phone.deviceScaleFactor
  },
  renderHeight: 16383
} as const;

/**
 * The file studio-themes publishes: the index and its signature as one object, so a cache can never pair an index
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
  /**
   * The designs a gallery leads with, in SiteOrigin's order (#5139): each a site kit of a theme in `themes` that one of
   * its releases offers. SiteOrigin changes it by publishing a new index, with no new release of any theme. A design
   * the app can't offer (its releases don't run here, or are withdrawn) is passed over. Absent when there is none.
   */
  featured?: CatalogueFeatured[];
}

/** A featured design: a theme's site kit. */
export interface CatalogueFeatured {
  theme: string;
  kit: string;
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
  /**
   * Its releases, in any order. The format takes any number, listed or archived; studio-themes publishes each theme's
   * current release alone, so a new release replaces the one before it (docs/themes.md, "What studio-themes publishes").
   */
  releases: CatalogueRelease[];
  /**
   * When it first appeared in the catalogue, ISO 8601 in UTC (#5139): unlike a release's `publishedAt`, a fix release
   * doesn't move it. Absent when the index doesn't say.
   */
  firstPublishedAt?: string;
  /**
   * Its editorial priority (#5566), from 0 to 10, higher first, as studio-themes' `catalogue/ratings.json` gives it:
   * what orders the catalogue's themes after its featured designs, and settles ties between designs a search finds as
   * closely. Any finite decimal in that range, kept at full precision. Never a review score, and never shown. Absent
   * when the index doesn't rate the theme. On the theme rather than a release, so a new index can move a theme without
   * a new release.
   */
  rating?: number;
  /**
   * When each of its site kits first appeared, each a kit one of its releases offers, at most once (#5139). On the
   * theme rather than its releases, so every release that offers a kit agrees on it. A kit left out has no date.
   */
  kitDebuts?: CatalogueKitDebut[];
}

/** When a theme's site kit first appeared in the catalogue, ISO 8601 in UTC. */
export interface CatalogueKitDebut {
  kit: string;
  firstPublishedAt: string;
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
  /** Its covers: every one of them, or with `previews` only those a gallery opens with (openingCovers, kit-covers.ts). */
  covers: CatalogueCover[];
  /**
   * The file that lists every picture of the release (#5877, CataloguePreviews), fetched when a person looks past a
   * kit's opening covers, so the index grows with the number of kits and not with their pages, styles and screens. With
   * it, the index lists no `renders`. Absent when the index itself lists all the pictures the release has.
   */
  previews?: CatalogueFile;
  /**
   * What the release brings, counted (#5139): its components (shell parts aside, as Settings → Themes counts an
   * installed theme's), page layouts and patterns. Absent when the index doesn't say; a zero is a count.
   */
  counts?: CatalogueCounts;
  /**
   * Pictures of its kits' pages from top to bottom, beside the covers' first screens (#5139), within
   * CATALOGUE_PICTURE_LIMITS: at most one of each page on each viewport in each style (`variation`, #5283). A page may
   * have a render, a cover, both or neither. Absent when it has none.
   */
  renders?: CatalogueRender[];
}

/**
 * Every picture of one release (#5877): the file the index names as its `offers.previews`, published once under its
 * SHA-256 and never changed. It carries no signature of its own: the signed index gives its size and SHA-256, and the
 * theme, version and manifest digest in it must be those of the release that names it (readCataloguePreviews,
 * main/packs/catalogue-index.ts).
 */
export interface CataloguePreviews {
  format: typeof CATALOGUE_PREVIEWS_FORMAT;
  theme: string;
  version: string;
  /** SHA-256 of the release's `pack.json`. */
  digest: string;
  /** Every cover, those the index lists included. */
  covers: CatalogueCover[];
  renders?: CatalogueRender[];
}

/** The pictures of a release: its own listing's, or its previews file's. */
export type CataloguePictures = Pick<CatalogueOffers, 'covers' | 'renders'>;

/** Every file of `pictures`, each cover and render at its full size and in each of its smaller ones (#5652). */
export const pictureFiles = ({ covers, renders = [] }: CataloguePictures): CatalogueFile[] =>
  [...covers, ...renders].flatMap((p) => [p, ...(p.sizes ?? [])]).map(({ url, size, sha256 }) => ({ url, size, sha256 }));

/** How much a release brings: each a count of what installing it adds. */
export interface CatalogueCounts {
  components: number;
  pageLayouts: number;
  patterns: number;
}

export interface CatalogueKit {
  id: string;
  name: string;
  description: string;
  siteTypes: SiteType[];
  tags: string[];
  /** Its pages in the kit's order. */
  pages: { key: string; title: string }[];
  /** The key of its Home page (the page at `/`), one of `pages`: a picker leads with that page's cover. */
  home: string;
  /** The style variation it applies, one of the release's `styleVariations`. */
  variation?: string;
  /** Whether its pages come with sample pictures. */
  samplePictures: boolean;
  /** Whether the kit ships sample storefront data (a shop kit). */
  hasShop?: boolean;
  /** The collections (such as a blog) the kit makes. */
  collections?: { key: string; name?: string; kind?: CollectionKind }[];
}

export interface CatalogueVariation {
  id: string;
  name: string;
  /** A short description of the style's mood, palette and typography. */
  description?: string;
  /** CSS colours a picker shows for it. */
  swatches: string[];
}

/** One of the smaller sizes a picture is published in (#5652): its own file, and its size in pixels. */
export interface CataloguePictureSize extends CatalogueFile {
  width: number;
  height: number;
}

/**
 * A picture of one of a kit's pages on a viewport, with its size in pixels and what it shows, in words. Its own file is
 * the full size; `sizes` are the same picture smaller, so a place fetches the width it fills (kit-covers.ts pickWidth).
 */
export interface CataloguePicture extends CatalogueFile {
  kit: string;
  page: string;
  viewport: 'desktop' | 'phone';
  /**
   * The style variation it is drawn in when not the kit's own (#5133): one of `styleVariations`, never the kit's own
   * `variation`. Absent for the kit's own style.
   */
  variation?: string;
  width: number;
  height: number;
  /**
   * The same picture at each smaller width it is published in, narrowest first, at least one: each narrower than
   * `width`, and as tall as that makes it (heightAtWidth). Absent when it is published at its full size alone, as every
   * release published before pictures came in sizes is.
   */
  sizes?: CataloguePictureSize[];
  alt: string;
}

/** The first screen of one of a kit's pages, as the release's own covers are drawn. */
export type CatalogueCover = CataloguePicture;

/**
 * One of a kit's pages from top to bottom (#5139): CATALOGUE_PICTURE_LIMITS.renderWidth pixels wide (its viewport's
 * CSS width at its capture's density, #5211), as tall as the page up to CATALOGUE_PICTURE_LIMITS.renderHeight, and no
 * heavier than CATALOGUE_PICTURE_LIMITS.bytes. `width` and `height` are the picture's pixels, not the page's CSS ones.
 */
export type CatalogueRender = CataloguePicture;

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
    return "This computer's clock can't be read, so the theme catalog can't be checked for being current.";
  if (now.getTime() < Date.parse(index.issuedAt) - CLOCK_SLACK_MS)
    return `This computer's clock is behind: the theme catalog was issued at ${at(index.issuedAt)}. Themes can be browsed and installed once the clock is right.`;
  if (now.getTime() >= Date.parse(index.expiresAt))
    return `The theme catalog is out of date: it expired at ${at(index.expiresAt)}. Themes can be browsed and installed again once a current catalog is fetched.`;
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
  return { ok: true, themes: listedReleases(index, app) };
}

/**
 * The releases `index` lists for an app like `app`, newest first, by theme: offeredReleases without asking whether the
 * index may be used now, which is all of it that moves with the clock. A caller that keeps what it makes of them asks
 * discoveryProblem each time it uses them.
 */
export function listedReleases(index: CatalogueIndex, app: AppCompatibility): { theme: CatalogueTheme; releases: CatalogueRelease[] }[] {
  return index.themes.flatMap((theme) => {
    const releases = theme.releases
      .filter((r) => r.status === 'listed' && runsIn(r, app) && !revocationOf(index.revoked, r))
      .sort((a, b) => comparePackVersions(b.version, a.version));
    return releases.length ? [{ theme, releases }] : [];
  });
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
      reason: `The theme catalog's ${label} is not the copy this project was made with: their contents differ.`
    };
  const revoked = release
    ? revocationOf(index.revoked, release)
    : want.digest === undefined
      ? (index.revoked.find((r) => r.theme === want.theme && r.version === want.version) ?? null)
      : null;
  if (revoked) return withdrawn(revoked);
  if (!t || !release) return { ok: false, code: 'missing', reason: `The theme catalog has no release ${want.version} of "${want.theme}".` };
  if (!runsIn(release, app))
    return { ok: false, code: 'incompatible', reason: `${label} does not run in this version of SiteOrigin Studio.` };
  return { ok: true, theme: t, release };
}

/**
 * The release that repairs a project whose theme is not installed here (#4993), from what its pin names (a theme and
 * version, and the digest when the lock records one):
 * - the exact release first, listed or archived (catalogueRelease);
 * - only when that one is withdrawn, or the catalogue no longer has it for this app (none, another copy, or one that
 *   does not run here), the newest listed release that runs here, no revocation names, and is newer than the pin, which
 *   accepts a newer release (themePinProblem). `instead` says why the exact release is not the one;
 * - otherwise why none can be fetched, and what to do instead, in words a person reads. An index that may not be used
 *   now (`not-current`) offers nothing in its place.
 */
export function releaseForPin(
  index: CatalogueIndex,
  pin: { theme: string; version: string; digest?: string },
  app: AppCompatibility,
  now: Date
):
  | { ok: true; theme: CatalogueTheme; release: CatalogueRelease; exact: true }
  | { ok: true; theme: CatalogueTheme; release: CatalogueRelease; exact: false; instead: string }
  | { ok: false; code: CatalogueReleaseProblem; reason: string } {
  const exact = catalogueRelease(index, pin, app, now);
  if (exact.ok) return { ...exact, exact: true };
  if (exact.code === 'not-current') {
    // Revocations never lapse: a withdrawn pin says so whether or not the index may be used now.
    const own = pin.digest === undefined ? null : revocationOf(index.revoked, pin);
    const name = index.themes.find((x) => x.id === pin.theme)?.name ?? `"${pin.theme}"`;
    return own ? { ...exact, reason: `SiteOrigin withdrew ${name} ${pin.version}: ${own.reason} ${exact.reason}` } : exact;
  }
  const t = index.themes.find((x) => x.id === pin.theme);
  const newer = t?.releases
    .filter(
      (r) => r.status === 'listed' && runsIn(r, app) && !revocationOf(index.revoked, r) && comparePackVersions(r.version, pin.version) > 0
    )
    .sort((a, b) => comparePackVersions(b.version, a.version))[0];
  if (t && newer) return { ok: true, theme: t, release: newer, exact: false, instead: exact.reason };
  const name = t?.name ?? `"${pin.theme}"`;
  // A newer release built for another version of the app: updating SiteOrigin Studio may bring one in reach.
  const later = t?.releases.some(
    (r) =>
      r.status === 'listed' &&
      !revocationOf(index.revoked, r) &&
      comparePackVersions(r.version, pin.version) > 0 &&
      (r.compatibility.app.below === undefined || comparePackVersions(app.version, r.compatibility.app.below) < 0)
  );
  const what = later
    ? `No newer release of ${name} runs in this version of SiteOrigin Studio either: update SiteOrigin Studio, then download it.`
    : `The theme catalog has no newer release of ${name}: open the project where ${name} is installed and switch it to another theme to edit it here.`;
  return { ok: false, code: exact.code, reason: `${exact.reason} ${what}` };
}
