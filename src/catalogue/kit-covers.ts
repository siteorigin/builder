/**
 * A site kit's covers as a picker shows them (#4990): one list of the kit's pages, Home first, each with the picture of
 * it on a desktop and on a phone screen (#5058), in the style chosen: the kit's own, or another of its theme's style
 * variations (#5133), and with the whole page from top to bottom where the catalogue lists one (#5139).
 *
 * They come from the theme catalogue, whether the theme is installed or not: a release's pictures are published beside
 * it (themes.siteorigin.com), and the main process fetches each by its SHA-256 and checks it against the index
 * (#5062). An installed theme is pictured by the catalogue's copy of its release, or when the catalogue no longer lists
 * that one, by its newest release (installedReleaseOffers); and first by the covers the release carries itself, where
 * it carries any (#5301), which need no catalogue at all.
 *
 * Like catalogue-index.ts, it imports nothing of Node or the main process, so the editor can import it.
 */
import type { CatalogueCover, CatalogueOffers, CataloguePicture } from './catalogue-index';
import type { CoverViewport, KitCover } from './content';

/** One width a catalogue picture is published in: its own digest, and how many pixels wide it is. */
export interface PictureWidth {
  sha256: string;
  width: number;
}

/**
 * Where one cover's picture comes from: the catalogue picture of this SHA-256 at its full size, with the smaller widths
 * it is also published in, narrowest first (#5652); or a file of the installed release `pack` (its `covers/` folder),
 * which main reads from the release itself (#5301), in its one size.
 */
export type KitCoverSource = { sha256: string; sizes: PictureWidth[] } | { pack: string; file: string };

/** One cover's picture, named so two of them are told apart: its digest, or its release's file. */
export const coverSourceKey = (source: KitCoverSource) => ('sha256' in source ? source.sha256 : `${source.pack}\n${source.file}`);

/** One cover: its picture, its size in pixels and what it shows, in words. */
export interface KitCoverShot {
  source: KitCoverSource;
  width: number;
  height: number;
  alt: string;
}

/** Every width a catalogue picture can be fetched at, narrowest first, its full size last; null for a release's own file. */
export function pictureWidths(shot: Pick<KitCoverShot, 'source' | 'width'>): PictureWidth[] | null {
  return 'sha256' in shot.source ? [...shot.source.sizes, { sha256: shot.source.sha256, width: shot.width }] : null;
}

/**
 * Which of a picture's `widths` (narrowest first) to draw where `need` device pixels are to be filled (#5652): the
 * narrowest that fills them without being enlarged, else the widest there is. One wide enough that is `held` already is
 * drawn rather than another fetched.
 */
export function pickWidth(widths: readonly PictureWidth[], need: number, held: (sha256: string) => boolean = () => false): PictureWidth {
  const enough = widths.filter((w) => w.width >= need);
  return enough.find((w) => held(w.sha256)) ?? enough[0] ?? widths[widths.length - 1];
}

/** The two screens a kit's pages are pictured on. */
export type KitViewport = 'desktop' | 'phone';

/**
 * One of the kit's pages, with the covers drawn of it (its first screen) and, where the catalogue lists them, its
 * full-length renders (the whole page, top to bottom, #5139): none of a viewport the release wasn't pictured on.
 */
export interface KitCoverPage {
  key: string;
  title: string;
  desktop?: KitCoverShot;
  phone?: KitCoverShot;
  /** The whole page on each screen it was rendered on. */
  full?: Partial<Record<KitViewport, KitCoverShot>>;
}

/**
 * The style variation a kit's covers in style `shown` are listed under: none for the kit's own style (none chosen, or
 * the one the kit is made in), else `shown`.
 */
export function coverVariation(kitVariation: string | undefined, shown: string | undefined): string | undefined {
  return !shown || shown === kitVariation ? undefined : shown;
}

/**
 * A kit's covers and full-length renders (#5139) in style `shown`, as a catalogue release lists them: the pages in the
 * kit's order with its Home page first, each with its pictures in that style, and only the pages that have at least
 * one; none when the release was pictured in none of them in that style, or has no such kit.
 */
export function catalogueKitCovers(
  offers: Pick<CatalogueOffers, 'siteKits' | 'covers' | 'renders'>,
  kitId: string,
  shown?: string
): KitCoverPage[] {
  const kit = offers.siteKits.find((k) => k.id === kitId);
  if (!kit) return [];
  const variation = coverVariation(kit.variation, shown);
  const covers = offers.covers.filter((c) => c.kit === kitId);
  const renders = (offers.renders ?? []).filter((r) => r.kit === kitId);
  const ordered = [...kit.pages.filter((p) => p.key === kit.home), ...kit.pages.filter((p) => p.key !== kit.home)];
  return ordered.flatMap((p) => {
    const shot = (from: readonly CataloguePicture[], viewport: CoverViewport): KitCoverShot | undefined => {
      const c = from.find((x) => x.page === p.key && x.viewport === viewport && x.variation === variation);
      if (!c) return undefined;
      // Published at its full size alone: that is the one width there is to pick.
      const sizes = (c.sizes ?? []).map(({ sha256, width }) => ({ sha256, width }));
      return { source: { sha256: c.sha256, sizes }, width: c.width, height: c.height, alt: c.alt };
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
 * Of each of a theme's kits, the pages that tell it from the others (#5807): past its Home, the ones no other kit of the
 * theme has, that it has a desktop cover of (`covered`), in its order. `kits` are the keys of each kit's pages, Home first.
 */
export function ownPages(kits: readonly (readonly string[])[], covered: (kit: number, page: string) => boolean): string[][] {
  return kits.map((keys, i) =>
    keys
      .slice(1)
      .filter((key) => !kits.some((other, j) => j !== i && other.includes(key)))
      .filter((key) => covered(i, key))
  );
}

/**
 * The covers a gallery opens with, which the index lists for a release whose pictures are in a previews file (#5877): of
 * each kit, on a desktop, the cover its card shows (its Home, else the first page that has one; in its own style, else in
 * the first of the theme's that has any) and the first page of its own (ownPages), which Welcome pictures it by beside its
 * theme's other kits; and on a phone, its Home (else the first page that has one). Three covers a kit, however many pages
 * and styles it has.
 */
export function openingCovers({
  siteKits,
  styleVariations,
  covers
}: Pick<CatalogueOffers, 'siteKits' | 'styleVariations' | 'covers'>): CatalogueCover[] {
  const at = (kit: string, page: string, viewport: CoverViewport, variation?: string) =>
    covers.find((c) => c.kit === kit && c.page === page && c.viewport === viewport && c.variation === variation);
  const keys = siteKits.map((k) => [k.home, ...k.pages.map((p) => p.key).filter((key) => key !== k.home)]);
  const own = ownPages(keys, (kit, page) => !!at(siteKits[kit].id, page, 'desktop'));
  const opens = siteKits.flatMap((kit, i) => {
    const desktop = (style?: string) => keys[i].map((page) => at(kit.id, page, 'desktop', style)).find(Boolean);
    const style = [undefined, ...styleVariations.map((v) => v.id)].find((s) => desktop(s));
    const phone = keys[i].map((page) => at(kit.id, page, 'phone', style)).find(Boolean);
    return [desktop(style), own[i][0] && at(kit.id, own[i][0], 'desktop'), phone];
  });
  return covers.filter((c) => opens.includes(c));
}

/** An installed kit as its covers are worked out: its ID, its style, its pages and the covers its release carries. */
export interface InstalledCoverKit {
  id: string;
  variation?: string;
  pages: readonly { key: string; title?: string; route?: string }[];
  covers?: readonly Omit<KitCover, 'kit' | 'sizes'>[];
}

/**
 * The covers an installed release carries of its kit in style `shown` (none: the kit's own), read from release `pack`
 * (#5301): its pages with Home first, each with its desktop and phone covers in that style, and only the pages that
 * have one. None when the release drew none in that style, or carries no covers at all.
 */
export function releaseKitCovers(pack: string, kit: InstalledCoverKit, shown?: string): KitCoverPage[] {
  const variation = coverVariation(kit.variation, shown);
  const drawn = (kit.covers ?? []).filter((c) => c.variation === variation);
  if (!drawn.length) return [];
  const ordered = [...kit.pages.filter((p) => p.route === '/'), ...kit.pages.filter((p) => p.route !== '/')];
  return ordered.flatMap((p) => {
    const shot = (viewport: CoverViewport): KitCoverShot | undefined => {
      const c = drawn.find((x) => x.page === p.key && x.viewport === viewport);
      return c && { source: { pack, file: c.file }, width: c.width, height: c.height, alt: c.alt };
    };
    const desktop = shot('desktop');
    const phone = shot('phone');
    if (!desktop && !phone) return [];
    return [{ key: p.key, title: p.title ?? p.key, ...(desktop ? { desktop } : {}), ...(phone ? { phone } : {}) }];
  });
}

/**
 * An installed kit's covers in style `shown` (none: the kit's own). The covers its release `pack` carries come first
 * (#5301): they picture exactly the release installed, and are there with no catalogue to ask (a launch that reads
 * none, an index expired, a theme the catalogue doesn't list). Each such page keeps the catalogue's full-length renders
 * of it only when `offers` are of that very release (`exact`): a newer release's would replace the installed page's
 * first screen with another release's page on the stage. Without covers of its own in that style, the kit is pictured by what the
 * catalogue lists of its release (`offers`, installedReleaseOffers): catalogueKitCovers, held to what the installed
 * kit is. When the catalogue lists another release than the one installed (only its newest), a page the installed kit
 * doesn't have is left out, and a kit the catalogue lists as made in another style than the installed one has no
 * pictures from it, since its own style's would be another style's under this one's name.
 */
export function installedKitCovers(
  offers: Pick<CatalogueOffers, 'siteKits' | 'covers' | 'renders'> | null | undefined,
  kit: InstalledCoverKit,
  shown?: string,
  { pack, exact = false }: { pack?: string; exact?: boolean } = {}
): KitCoverPage[] {
  const listed = offers?.siteKits.find((k) => k.id === kit.id);
  const keys = new Set(kit.pages.map((p) => p.key));
  const catalogue =
    !offers || !listed || listed.variation !== kit.variation
      ? []
      : catalogueKitCovers(offers, kit.id, shown).filter((p) => keys.has(p.key));
  const own = pack === undefined ? [] : releaseKitCovers(pack, kit, shown);
  if (!own.length) return catalogue;
  if (!exact) return own;
  return own.map((p) => {
    const full = catalogue.find((c) => c.key === p.key)?.full;
    return full ? { ...p, full } : p;
  });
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
 * the kit (StarterArt). `lead`: the key of a page to show it by instead (Welcome's pick of the page that tells a design
 * from its theme's others, #5807), where the release drew a desktop cover of that page; else the usual one.
 */
export function leadCover(pages: readonly KitCoverPage[], lead?: string): { page: KitCoverPage; shot: KitCoverShot } | undefined {
  const page = (lead !== undefined ? pages.find((p) => p.key === lead && p.desktop) : undefined) ?? pages.find((p) => p.desktop);
  return page && { page, shot: page.desktop! };
}
