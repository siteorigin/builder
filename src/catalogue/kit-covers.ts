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

/** The two screens a kit's pages are pictured on. */
export type KitViewport = 'desktop' | 'phone';

/**
 * One of the kit's pages, with the covers drawn of it (its first screen) and, from a catalogue release that lists them,
 * its full-length renders (the whole page, top to bottom, #5139): none of a viewport the release didn't draw.
 */
export interface KitCoverPage {
  key: string;
  title: string;
  desktop?: KitCoverShot;
  phone?: KitCoverShot;
  /** The whole page on each screen it was rendered on. */
  full?: Partial<Record<KitViewport, KitCoverShot>>;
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
 * The pages in the kit's order with Home (`home`, when the kit names one) moved first, each with its covers and its
 * full-length `renders` in style `variation` (coverVariation), and only the pages that have at least one picture; none
 * when the release drew none of the kit in that style.
 */
function coverPages<C extends CoverRecord>(
  pages: readonly { key: string; title: string }[],
  home: string | undefined,
  covers: readonly C[],
  variation: string | undefined,
  sourceOf: (cover: C) => KitCoverSource,
  renders: readonly C[] = []
): KitCoverPage[] {
  const ordered = home === undefined ? [...pages] : [...pages.filter((p) => p.key === home), ...pages.filter((p) => p.key !== home)];
  return ordered.flatMap((p) => {
    const shot = (from: readonly C[], viewport: CoverViewport): KitCoverShot | undefined => {
      const c = from.find((x) => x.page === p.key && x.viewport === viewport && x.variation === variation);
      return c && { source: sourceOf(c), width: c.width, height: c.height, alt: c.alt };
    };
    const desktop = shot(covers, 'desktop');
    const phone = shot(covers, 'phone');
    const fullDesktop = shot(renders, 'desktop');
    const fullPhone = shot(renders, 'phone');
    if (!desktop && !phone && !fullDesktop && !fullPhone) return [];
    return [
      {
        key: p.key,
        title: p.title,
        ...(desktop ? { desktop } : {}),
        ...(phone ? { phone } : {}),
        ...(fullDesktop || fullPhone
          ? { full: { ...(fullDesktop ? { desktop: fullDesktop } : {}), ...(fullPhone ? { phone: fullPhone } : {}) } }
          : {})
      }
    ];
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
 * A kit's covers and full-length renders (#5139) in style `shown` as a catalogue release lists them, before it is
 * downloaded: Home is the page the catalogue names.
 */
export function catalogueKitCovers(
  offers: Pick<CatalogueOffers, 'siteKits' | 'covers' | 'renders'>,
  kitId: string,
  shown?: string
): KitCoverPage[] {
  const kit = offers.siteKits.find((k) => k.id === kitId);
  if (!kit) return [];
  return coverPages(
    kit.pages,
    kit.home,
    offers.covers.filter((c) => c.kit === kitId),
    coverVariation(kit.variation, shown),
    (c) => ({ from: 'catalog', sha256: c.sha256 }),
    (offers.renders ?? []).filter((r) => r.kit === kitId)
  );
}

/** What the stage shows a page on: a desktop, a phone, or both side by side. */
export type StageDevice = 'desktop' | 'phone' | 'both';

/** Whether a page has a picture on a screen: its first screen, or the whole of it. */
const pictured = (page: KitCoverPage, viewport: 'desktop' | 'phone') => !!(page[viewport] || page.full?.[viewport]);

/**
 * The device a kit's stage shows `page` on. `chosen`, while the kit has a picture on it (a device carried from another
 * kit, that this one wasn't pictured on, never opens it on an empty stage); else a desktop, unless the page, or failing
 * that the whole kit, was pictured only on a phone.
 */
export function stageDeviceFor(pages: readonly KitCoverPage[], page: KitCoverPage | undefined, chosen?: StageDevice | null): StageDevice {
  if (chosen === 'both' || (chosen && pages.some((p) => pictured(p, chosen)))) return chosen;
  if (page && (pictured(page, 'desktop') || pictured(page, 'phone'))) return pictured(page, 'desktop') ? 'desktop' : 'phone';
  return pages.some((p) => pictured(p, 'desktop')) ? 'desktop' : 'phone';
}

/** The pages with a first screen to show: a page the catalogue rendered whole and drew no cover of has none. */
export const withFirstScreens = (pages: readonly KitCoverPage[]) => pages.filter((p) => p.desktop || p.phone);

/**
 * The cover a kit is shown by at a glance: the desktop cover of its Home page, or when the release drew none of Home,
 * of its first page that has one. Undefined when it has no desktop cover at all, and the picker falls back to drawing
 * the kit (StarterArt).
 */
export function leadCover(pages: readonly KitCoverPage[]): { page: KitCoverPage; shot: KitCoverShot } | undefined {
  const page = pages.find((p) => p.desktop);
  return page && { page, shot: page.desktop! };
}
