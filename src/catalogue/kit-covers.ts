/**
 * A site kit's covers as a picker shows them (#4990): one list of the kit's pages, Home first, each with the picture of
 * it on a desktop and on a phone screen that the kit's release drew (#5058), in the style chosen: the kit's own, or
 * another of its theme's style variations, which the release draws apart (#5133). The pictures come from either of two
 * places, and a picker shows both the same way:
 * - an installed release, whose own files the main process reads (`release`: the pack and the file in it);
 * - the theme catalogue, before the theme is downloaded (`catalogue`: the picture's SHA-256, which the main process
 *   fetches and checks against the index, #5062).
 *
 * Like catalogue-index.ts, it imports nothing of Node or the main process, so the editor can import it.
 */
import type { CatalogueOffers } from './catalogue-index';
import type { CoverViewport, SiteKit } from './content';

/** Where one cover's picture comes from. */
export type KitCoverSource = { from: 'release'; packId: string; file: string } | { from: 'catalog'; sha256: string };

/** One cover: its picture, its size in pixels and what it shows, in words. */
export interface KitCoverShot {
  source: KitCoverSource;
  width: number;
  height: number;
  alt: string;
}

/** One of the kit's pages, with the covers drawn of it: none of a viewport the release didn't draw. */
export interface KitCoverPage {
  key: string;
  title: string;
  desktop?: KitCoverShot;
  phone?: KitCoverShot;
}

interface CoverRecord {
  page: string;
  viewport: CoverViewport;
  variation?: string;
  width: number;
  height: number;
  alt: string;
}

/**
 * The style variation a kit's covers in style `shown` are listed under: none for the kit's own style (none chosen, or
 * the one the kit is made in), else `shown`.
 */
export function coverVariation(kitVariation: string | undefined, shown: string | undefined): string | undefined {
  return !shown || shown === kitVariation ? undefined : shown;
}

/**
 * The pages in the kit's order with Home (`home`, when the kit names one) moved first, each with its covers in style
 * `variation` (coverVariation), and only the pages that have at least one; none when the release drew no covers of the
 * kit in that style.
 */
function coverPages<C extends CoverRecord>(
  pages: readonly { key: string; title: string }[],
  home: string | undefined,
  covers: readonly C[],
  variation: string | undefined,
  sourceOf: (cover: C) => KitCoverSource
): KitCoverPage[] {
  const ordered = home === undefined ? [...pages] : [...pages.filter((p) => p.key === home), ...pages.filter((p) => p.key !== home)];
  return ordered.flatMap((p) => {
    const shot = (viewport: CoverViewport): KitCoverShot | undefined => {
      const c = covers.find((x) => x.page === p.key && x.viewport === viewport && x.variation === variation);
      return c && { source: sourceOf(c), width: c.width, height: c.height, alt: c.alt };
    };
    const desktop = shot('desktop');
    const phone = shot('phone');
    if (!desktop && !phone) return [];
    return [{ key: p.key, title: p.title, ...(desktop ? { desktop } : {}), ...(phone ? { phone } : {}) }];
  });
}

/**
 * An installed kit's covers in style `shown` (a style variation's ID; none for the kit's own), read from release
 * `packId`. Home is the kit's first page at `/`.
 */
export function installedKitCovers(packId: string, kit: Pick<SiteKit, 'pages' | 'covers' | 'variation'>, shown?: string): KitCoverPage[] {
  return coverPages(
    kit.pages,
    kit.pages.find((p) => p.route === '/')?.key,
    kit.covers ?? [],
    coverVariation(kit.variation, shown),
    (c) => ({ from: 'release', packId, file: c.file })
  );
}

/**
 * A kit's covers in style `shown` as a catalogue release lists them, before it is downloaded: Home is the page the
 * catalogue names.
 */
export function catalogueKitCovers(offers: Pick<CatalogueOffers, 'siteKits' | 'covers'>, kitId: string, shown?: string): KitCoverPage[] {
  const kit = offers.siteKits.find((k) => k.id === kitId);
  if (!kit) return [];
  return coverPages(
    kit.pages,
    kit.home,
    offers.covers.filter((c) => c.kit === kitId),
    coverVariation(kit.variation, shown),
    (c) => ({ from: 'catalog', sha256: c.sha256 })
  );
}

/**
 * The cover a kit is shown by at a glance: the desktop cover of its Home page, or when the release drew none of Home,
 * of its first page that has one. Undefined when it has no desktop cover at all, and the picker falls back to drawing
 * the kit (StarterArt).
 */
export function leadCover(pages: readonly KitCoverPage[]): { page: KitCoverPage; shot: KitCoverShot } | undefined {
  const page = pages.find((p) => p.desktop);
  return page && { page, shot: page.desktop! };
}
