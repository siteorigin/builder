/**
 * The designs the startup assistant can recommend for a new site (#5335): every site kit of every theme a project can
 * be made from now, read from the same choices New project's gallery offers (projectThemeChoices, theme-choices.ts), so
 * the assistant never offers a design the gallery wouldn't, nor calls one downloadable when it can't be downloaded.
 * Each design carries only what choosing one takes, as plain data: its theme's and kit's words, its pages, the theme's
 * styles with their colours (and, installed, their fonts), what the theme brings, and an installed kit's collections.
 * Never a component tree, a token's CSS or a picture.
 *
 * A recommendation is checked against an inventory (agent/startup-design-tools.ts recommend_designs) and kept as a
 * RecommendedDesign, which names the release it was checked against, so a card can check it again when it is chosen.
 *
 * Like theme-catalogue.ts, it imports nothing of Node or the main process, so the editor can import it.
 */
import { kitMedia } from '@engine/theme-content';
import type { DesignAvailability } from '@shared/startup-chat';
import { COLLECTION_KINDS, type CollectionKind } from '@shared/types';
import { packRevocation, type CatalogueCounts, type CatalogueFeatured, type CataloguePictures } from './catalogue-index';
import type { SiteKit, SiteType, StyleVariation } from './content';
import { designKey, designRanks, type DesignRanks } from './design-priority';
import { catalogueKitCovers, installedKitCovers, type KitCoverPage } from './kit-covers';
import { isSketch, sheetSections } from './kit-sheets';
import type { ThemePack } from './pack';
import { variationColors, variationFonts, type StyleFont } from './site-look';
import type { ThemeCatalogueEntry, ThemeCatalogueRelease, ThemeCatalogueView } from './theme-catalogue';
import { installedCounts, projectThemeChoices, type ProjectThemeChoice, type ProjectThemeNotice } from './theme-choices';

// What a design's availability is and what a recommendation of one holds are the editor's too (the startup chat, #5337).
export type { DesignAvailability, RecommendedDesign } from '@shared/startup-chat';

/** A font a style sets some of its text in, and what for: headings (`display`), text (`body`) or both. */
export interface InventoryFont {
  role: StyleFont['role'];
  name: string;
}

/** One of a theme's style variations: the colours a picker shows for it, its description, and an installed theme's fonts for it. */
export interface InventoryStyle {
  id: string;
  name: string;
  description?: string;
  swatches: string[];
  /** Only installed tokens give each swatch a known role. The catalogue can list colours in a different order. */
  swatchRoles?: string[];
  /** Read from an installed theme's tokens; a catalogue listing names only its theme's fonts. */
  fonts?: InventoryFont[];
}

/** A collection an installed kit makes, as its settings name it, with how many sample entries it starts with. */
export interface InventoryCollection {
  key: string;
  name?: string;
  singularName?: string;
  kind?: CollectionKind;
  route?: string;
  /** The labels of the groupings its entries are sorted into, such as Categories and Tags. */
  groupings: string[];
  sampleEntries: number;
}

export interface InventoryKit {
  id: string;
  name: string;
  description: string;
  siteTypes: SiteType[];
  tags: string[];
  /** Its pages, Home first; an installed kit's with their addresses. */
  pages: { key: string; title: string; route?: string; components?: string[] }[];
  /** The style variation it is made in, one of its theme's: absent, the theme's default style. */
  variation?: string;
  samplePictures: boolean;
  /** Whether the kit ships storefront sample data (a shop kit). */
  hasShop?: boolean;
  /** The kit's collections (such as a blog); absent when a catalogue listing doesn't name them. */
  collections?: InventoryCollection[];
}

export interface InventoryTheme {
  id: string;
  name: string;
  description: string;
  /** The catalogue's tags for it, when the catalogue lists it. */
  tags: string[];
  /**
   * Its place in the catalogue's index order, its rating there (#5566) and when it launched there, in milliseconds
   * (#5675), when the catalogue lists it: an installed theme's too, by its ID, whichever release is installed. What
   * orders it among designs found as closely as each other (inventoryRanks); never said to the model or the author.
   */
  listed?: number;
  rating?: number;
  launched?: number;
  availability: DesignAvailability;
  /** The release a site would be made from: the one installed, else the newest the catalogue offers. */
  version: string;
  digest?: string;
  /** What installing it downloads, in bytes: a theme that isn't installed only. */
  downloadSize?: number;
  /** The names of the fonts it brings. */
  fonts: string[];
  /** Its own style, without a variation: an installed theme's only, read from its tokens. */
  defaultStyle?: Omit<InventoryStyle, 'id' | 'name'>;
  styles: InventoryStyle[];
  /** Its components (shell parts aside), page layouts and patterns: absent when a catalogue listing doesn't say. */
  counts?: CatalogueCounts;
  /** Its site kits, its default first. */
  kits: InventoryKit[];
}

/**
 * The theme catalogue as the gallery would describe it now: its view's state, the gallery notice's kind, whether a
 * theme that isn't installed can be downloaded, and whether a check is under way. `message` is the notice's own words
 * when the catalogue can't be used for downloads.
 */
export interface DesignCatalogueStatus {
  state: ThemeCatalogueView['state'];
  notice: ProjectThemeNotice['kind'];
  canDownload: boolean;
  checking: boolean;
  message?: string;
}

export interface DesignInventory {
  /** The themes with at least one site kit, installed first, then the catalogue's, in its order. */
  themes: InventoryTheme[];
  catalogue: DesignCatalogueStatus;
  /**
   * The designs the catalogue features while it can be used, which may name a kit no release on offer has any more: a
   * recommendation of one is refused as no longer offered.
   */
  featured: CatalogueFeatured[];
}

/** The starting points that aren't kits (src/catalogue/starters.ts): never a design, as in the gallery. */
const NOT_KITS: ReadonlySet<string> = new Set(['blank', 'showcase']);

/** Kits in their theme's order with its default first, without the starting points that aren't kits. */
function ordered<K extends { id: string }>(kits: readonly K[], first: string | undefined): K[] {
  return kits.filter((k) => !NOT_KITS.has(k.id)).sort((a, b) => Number(b.id === first) - Number(a.id === first));
}

const fontsOf = (fonts: readonly StyleFont[]): InventoryFont[] => fonts.map((f) => ({ role: f.role, name: f.name }));

/** A setting's words, when it holds some. */
const words = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined);

/**
 * An installed kit's collections. A release's collection settings are checked only when a site is made from it (the
 * loader takes any values there), so each setting is read only when it has the shape it should: one release's odd
 * setting never stops the designs of every theme being read.
 */
function installedCollections(kit: SiteKit): InventoryCollection[] {
  return (kit.collections ?? []).map((c) => {
    const settings = (c.settings && typeof c.settings === 'object' ? c.settings : {}) as Record<string, unknown>;
    const name = words(settings.name);
    const singularName = words(settings.singularName);
    const route = words(settings.route);
    const kind = COLLECTION_KINDS.find((k) => k === settings.kind);
    const taxonomies = settings.taxonomies && typeof settings.taxonomies === 'object' ? Object.values(settings.taxonomies) : [];
    return {
      key: c.key,
      ...(name ? { name } : {}),
      ...(singularName ? { singularName } : {}),
      ...(kind ? { kind } : {}),
      ...(route ? { route } : {}),
      groupings: taxonomies.flatMap((t) => {
        const label = t && typeof t === 'object' ? words((t as { label?: unknown }).label) : undefined;
        return label ? [label] : [];
      }),
      sampleEntries: Array.isArray(c.entries) ? c.entries.length : 0
    };
  });
}

/**
 * An installed theme, as its own release says: its kits, less any the engine refused to make (`refused`, as the gallery
 * leaves them out), its styles, fonts and counts, whatever the catalogue lists of it.
 */
function installedTheme(
  theme: ThemePack,
  listed: ThemeCatalogueEntry | undefined,
  ranks: DesignRanks,
  refused: ReadonlySet<string>
): InventoryTheme {
  const fonts = theme.fonts ?? [];
  const palette = (variation?: StyleVariation) => {
    const colors = variationColors(theme.tokens, variation);
    const swatchRoles = (['background', 'text', 'brand', 'accent'] as const).filter((role) => !!colors[role]);
    return { swatchRoles, swatches: swatchRoles.map((role) => colors[role]!) };
  };
  return {
    id: theme.id,
    name: theme.name,
    description: theme.description,
    tags: [...new Set([...(theme.tags ?? []), ...(listed?.tags ?? [])])],
    ...catalogued(ranks, theme.id),
    availability: 'installed',
    version: theme.version,
    ...(theme.digest !== undefined ? { digest: theme.digest } : {}),
    fonts: [...new Set(fonts.map((f) => f.name))],
    defaultStyle: { ...palette(), fonts: fontsOf(variationFonts(theme.tokens, fonts)) },
    styles: (theme.styleVariations ?? []).map((v) => ({
      id: v.id,
      name: v.name,
      ...(v.description ? { description: v.description } : {}),
      ...palette(v),
      fonts: fontsOf(variationFonts(theme.tokens, fonts, v))
    })),
    counts: installedCounts(theme),
    kits: ordered(
      (theme.siteKits ?? []).filter((k) => !refused.has(k.id)),
      theme.defaults?.siteKit
    ).map((kit) => {
      const home = kit.pages.filter((p) => p.route === '/');
      return {
        id: kit.id,
        name: kit.name,
        description: kit.description,
        siteTypes: [...(kit.siteTypes ?? [])],
        tags: [...(kit.tags ?? [])],
        pages: [...home, ...kit.pages.filter((p) => p.route !== '/')].map((p) => {
          // Unlike a gallery picture, a design read covers pages beyond the first three too.
          const tree = p.layout ? theme.pageLayouts?.find((l) => l.id === p.layout)?.tree : p.tree;
          const ids = sheetSections(theme, tree).flatMap((s) => (isSketch(s) ? [] : [s.componentId]));
          return { key: p.key, title: p.title, route: p.route, ...(ids.length ? { components: [...new Set(ids)] } : {}) };
        }),
        ...(kit.variation ? { variation: kit.variation } : {}),
        samplePictures: kitMedia(theme, kit).length > 0,
        ...(kit.shopSamples ? { hasShop: true } : {}),
        collections: installedCollections(kit)
      };
    })
  };
}

/**
 * Where the catalogue lists a theme, its rating and when it launched there, by its ID (designRanks): nothing when it
 * doesn't list it.
 */
function catalogued(ranks: DesignRanks, id: string): Pick<InventoryTheme, 'listed' | 'rating' | 'launched'> {
  const listed = ranks.themes.get(id);
  const rating = ranks.ratings.get(id);
  const launched = ranks.launches.get(id);
  return {
    ...(listed !== undefined ? { listed } : {}),
    ...(rating !== undefined ? { rating } : {}),
    ...(launched !== undefined ? { launched } : {})
  };
}

/** A theme the catalogue offers, from what the release a site would be made from lists. */
function catalogueTheme(
  entry: ThemeCatalogueEntry,
  ranks: DesignRanks,
  release: ThemeCatalogueRelease,
  availability: DesignAvailability
): InventoryTheme {
  const { offers } = release;
  return {
    id: entry.id,
    name: entry.name,
    description: entry.description,
    tags: [...entry.tags],
    ...catalogued(ranks, entry.id),
    availability,
    version: release.version,
    digest: release.digest,
    downloadSize: release.size,
    fonts: [...offers.fonts],
    styles: offers.styleVariations.map((v) => ({
      id: v.id,
      name: v.name,
      ...(v.description ? { description: v.description } : {}),
      swatches: [...v.swatches]
    })),
    ...(offers.counts ? { counts: { ...offers.counts } } : {}),
    kits: ordered(offers.siteKits, offers.defaultKit).map((kit) => ({
      id: kit.id,
      name: kit.name,
      description: kit.description,
      siteTypes: [...kit.siteTypes],
      tags: [...kit.tags],
      pages: [...kit.pages.filter((p) => p.key === kit.home), ...kit.pages.filter((p) => p.key !== kit.home)].map((p) => ({
        key: p.key,
        title: p.title
      })),
      ...(kit.variation ? { variation: kit.variation } : {}),
      samplePictures: kit.samplePictures,
      ...(kit.hasShop ? { hasShop: true } : {}),
      ...(kit.collections
        ? {
            collections: kit.collections.map((c) => ({
              key: c.key,
              ...(c.name ? { name: c.name } : {}),
              ...(c.kind ? { kind: c.kind } : {}),
              groupings: [],
              sampleEntries: 0
            }))
          }
        : {})
    }))
  };
}

/** What else an inventory is read with: whether a check of the catalogue is under way, and the kits the engine refused. */
export interface DesignInventoryOptions {
  checking?: boolean;
  /**
   * The starting points the engine refused to make, by installed theme (New project's `refused`, design-gallery-state.ts),
   * left out as the gallery leaves them out.
   */
  refused?: ReadonlyMap<string, ReadonlySet<string>>;
}

/**
 * The designs a new site can start from now, from the catalogue's view and the themes installed (projectThemeChoices).
 * An installed theme is read from its own release, also when the catalogue offers a newer one; one the catalogue offers
 * is read from its newest release, `download` from a fresh view and `saved-only` from a saved copy. An installed release
 * the view has withdrawn is left out, and its theme isn't offered from the catalogue in its place: the assistant never
 * recommends a withdrawn release. A theme without a site kit is no design.
 */
/**
 * The theme choices the assistant reads designs from: every installed theme read as installed (every one is held), never
 * as the newer release the gallery updates it to, since what it describes is what is on this computer; and an installed
 * release the view has withdrawn left out.
 */
function inventoryChoices(view: ThemeCatalogueView, installed: readonly ThemePack[], checking: boolean) {
  const read = projectThemeChoices(view, installed, checking, new Set(installed.map((t) => t.id)));
  return { ...read, choices: read.choices.filter((c) => c.kind === 'available' || !packRevocation(view.revoked, c.theme)) };
}

export function designInventory(
  view: ThemeCatalogueView,
  installed: readonly ThemePack[],
  options: DesignInventoryOptions = {}
): DesignInventory {
  const checking = options.checking ?? false;
  const none: ReadonlySet<string> = new Set();
  const { choices, canDownload, notice } = inventoryChoices(view, installed, checking);
  // The same ranks the gallery reads (design-order.ts), so the finder and the gallery order a theme alike.
  const ranks = designRanks(view);
  const themes = choices
    .flatMap((choice): InventoryTheme[] => {
      if (choice.kind === 'available')
        return [catalogueTheme(choice.theme, ranks, choice.release, canDownload ? 'download' : 'saved-only')];
      return [
        installedTheme(
          choice.theme,
          view.themes.find((t) => t.id === choice.theme.id),
          ranks,
          options.refused?.get(choice.theme.id) ?? none
        )
      ];
    })
    .filter((t) => t.kits.length > 0);
  return {
    themes,
    catalogue: {
      state: view.state,
      notice: notice.kind,
      canDownload,
      checking,
      ...(notice.kind !== 'online' ? { message: notice.message } : {})
    },
    featured: view.featured.map((f) => ({ ...f }))
  };
}

/**
 * The shared order's ranks (catalogue/design-priority.ts) of an inventory's designs: its featured designs, and its
 * themes' places in the catalogue, ratings and launches there, for an installed theme as for one the catalogue offers.
 */
export function inventoryRanks(inventory: Pick<DesignInventory, 'themes' | 'featured'>): DesignRanks {
  const featured = new Map<string, number>();
  inventory.featured.forEach((f, i) => {
    const key = designKey(f.theme, f.kit);
    if (!featured.has(key)) featured.set(key, i);
  });
  const themes = new Map<string, number>();
  const ratings = new Map<string, number>();
  const launches = new Map<string, number>();
  for (const t of inventory.themes) {
    if (t.listed !== undefined && !themes.has(t.id)) themes.set(t.id, t.listed);
    if (t.rating !== undefined && !ratings.has(t.id)) ratings.set(t.id, t.rating);
    if (t.launched !== undefined && !launches.has(t.id)) launches.set(t.id, t.launched);
  }
  return { featured, themes, ratings, launches };
}

/**
 * The SHA-256 of the file that lists every picture of the catalogue's release theme `themeId` is pictured by (#5877),
 * when the index lists only the covers a gallery opens with; undefined when there is none to read.
 */
export function designPreviews(view: ThemeCatalogueView, installed: readonly ThemePack[], themeId: string): string | undefined {
  const choice = inventoryChoices(view, installed, false).choices.find((c) => c.theme.id === themeId);
  return (choice?.kind === 'available' ? choice.release.offers : choice?.offers)?.previews?.sha256;
}

/**
 * The covers of design `kitId` of theme `themeId` in style `shown` (none: the kit's own), exactly as New project's
 * gallery pictures it (renderer/src/lib/design-gallery.ts), for the design as designInventory reads it from the same
 * view and themes: an installed kit by the covers its release carries, else by what the catalogue lists of that release
 * (installedKitCovers), and a kit the catalogue offers by its release's (catalogueKitCovers). With the release they
 * picture (`version`, `digest`). An installed kit whose release carries no covers of its own is pictured, as in the
 * gallery, by the catalogue's newest release of its theme when the catalogue lists no copy of the one installed:
 * `catalogueRelease` names that release then, as a cover of it may differ from the kit installed. Null when the design
 * isn't one designInventory offers: its theme withdrawn or not on offer, or without that kit. `pictures`: every picture
 * of the catalogue's release, once the previews file that lists them is read (designPreviews).
 */
export function designCovers(
  view: ThemeCatalogueView,
  installed: readonly ThemePack[],
  themeId: string,
  kitId: string,
  shown?: string,
  pictures?: CataloguePictures
): { version: string; digest?: string; pages: KitCoverPage[]; catalogueRelease?: string } | null {
  if (NOT_KITS.has(kitId)) return null;
  const choice: ProjectThemeChoice | undefined = inventoryChoices(view, installed, false).choices.find((c) => c.theme.id === themeId);
  if (!choice) return null;
  if (choice.kind === 'available') {
    const { release } = choice;
    if (!release.offers.siteKits.some((k) => k.id === kitId)) return null;
    return {
      version: release.version,
      digest: release.digest,
      pages: catalogueKitCovers({ ...release.offers, ...pictures }, kitId, shown)
    };
  }
  const theme = choice.theme;
  const kit = theme.siteKits?.find((k) => k.id === kitId);
  if (!kit) return null;
  // Not the catalogue's copy of the release installed: its newest (installedReleaseOffers).
  const newest = choice.offers && !choice.exact ? view.themes.find((t) => t.id === theme.id)?.releases[0]?.version : undefined;
  return {
    version: theme.version,
    ...(theme.digest !== undefined ? { digest: theme.digest } : {}),
    pages: installedKitCovers(choice.offers && { ...choice.offers, ...pictures }, kit, shown, { pack: theme.id, exact: !!choice.exact }),
    ...(newest !== undefined ? { catalogueRelease: newest } : {})
  };
}
