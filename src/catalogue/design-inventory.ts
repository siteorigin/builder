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
import { COLLECTION_KINDS, type CollectionKind } from '@shared/types';
import { packRevocation, type CatalogueCounts, type CatalogueFeatured } from './catalogue-index';
import type { SiteKit, SiteType } from './content';
import type { ThemePack } from './pack';
import { variationFonts, variationSwatches, type StyleFont } from './site-look';
import type { ThemeCatalogueEntry, ThemeCatalogueRelease, ThemeCatalogueView } from './theme-catalogue';
import { installedCounts, projectThemeChoices, type ProjectThemeNotice } from './theme-choices';

/**
 * Whether a design can be started from now:
 * - `installed`: its theme is installed, so a site is made from it at once, with no connection;
 * - `download`: its theme is downloaded from the theme catalogue first, which can be done now;
 * - `saved-only`: a copy of the catalogue saved earlier lists it, but the catalogue can't be reached now, so it can be
 *   looked at and chosen, and its theme downloads once the catalogue is reached again.
 */
export type DesignAvailability = 'installed' | 'download' | 'saved-only';

/** A font a style sets some of its text in, and what for: headings (`display`), text (`body`) or both. */
export interface InventoryFont {
  role: StyleFont['role'];
  name: string;
}

/** One of a theme's style variations: the colours a picker shows for it, and an installed theme's fonts for it. */
export interface InventoryStyle {
  id: string;
  name: string;
  swatches: string[];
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
  pages: { key: string; title: string; route?: string }[];
  /** The style variation it is made in, one of its theme's: absent, the theme's default style. */
  variation?: string;
  samplePictures: boolean;
  /** An installed kit's collections, none included; absent for a kit the catalogue lists, whose listing doesn't name them. */
  collections?: InventoryCollection[];
}

export interface InventoryTheme {
  id: string;
  name: string;
  description: string;
  /** The catalogue's tags for it, when the catalogue lists it. */
  tags: string[];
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

/**
 * A design the startup assistant recommends, checked against the inventory it was chosen from: a kit of a theme on
 * offer, in the kit's own style or another of the theme's (`variation`), with why it fits and a name for the site when
 * the author gave one. `version` and `digest` name the release it was checked against, and `availability` whether it is
 * installed, downloaded first, or can only be downloaded once the catalogue is reached again.
 */
export interface RecommendedDesign {
  themeId: string;
  themeName: string;
  kitId: string;
  kitName: string;
  /** One of the theme's style variations; absent, the kit's own style. */
  variation?: string;
  variationName?: string;
  availability: DesignAvailability;
  version: string;
  digest?: string;
  downloadSize?: number;
  rationale: string;
  suggestedSiteName?: string;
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
function installedTheme(theme: ThemePack, listed: ThemeCatalogueEntry | undefined, refused: ReadonlySet<string>): InventoryTheme {
  const fonts = theme.fonts ?? [];
  return {
    id: theme.id,
    name: theme.name,
    description: theme.description,
    tags: [...(listed?.tags ?? [])],
    availability: 'installed',
    version: theme.version,
    ...(theme.digest !== undefined ? { digest: theme.digest } : {}),
    fonts: [...new Set(fonts.map((f) => f.name))],
    defaultStyle: { swatches: variationSwatches(theme.tokens), fonts: fontsOf(variationFonts(theme.tokens, fonts)) },
    styles: (theme.styleVariations ?? []).map((v) => ({
      id: v.id,
      name: v.name,
      swatches: variationSwatches(theme.tokens, v),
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
        pages: [...home, ...kit.pages.filter((p) => p.route !== '/')].map((p) => ({ key: p.key, title: p.title, route: p.route })),
        ...(kit.variation ? { variation: kit.variation } : {}),
        samplePictures: kitMedia(theme, kit).length > 0,
        collections: installedCollections(kit)
      };
    })
  };
}

/** A theme the catalogue offers, from what the release a site would be made from lists. */
function catalogueTheme(entry: ThemeCatalogueEntry, release: ThemeCatalogueRelease, availability: DesignAvailability): InventoryTheme {
  const { offers } = release;
  return {
    id: entry.id,
    name: entry.name,
    description: entry.description,
    tags: [...entry.tags],
    availability,
    version: release.version,
    digest: release.digest,
    downloadSize: release.size,
    fonts: [...offers.fonts],
    styles: offers.styleVariations.map((v) => ({ id: v.id, name: v.name, swatches: [...v.swatches] })),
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
      samplePictures: kit.samplePictures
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
export function designInventory(
  view: ThemeCatalogueView,
  installed: readonly ThemePack[],
  options: DesignInventoryOptions = {}
): DesignInventory {
  const checking = options.checking ?? false;
  const none: ReadonlySet<string> = new Set();
  // The assistant reads an installed theme as installed (every one is held), never as the newer release the gallery
  // updates it to: what it describes is what is on this computer.
  const { choices, canDownload, notice } = projectThemeChoices(view, installed, checking, new Set(installed.map((t) => t.id)));
  const themes = choices
    .flatMap((choice): InventoryTheme[] => {
      if (choice.kind === 'available') return [catalogueTheme(choice.theme, choice.release, canDownload ? 'download' : 'saved-only')];
      if (packRevocation(view.revoked, choice.theme)) return [];
      return [
        installedTheme(
          choice.theme,
          view.themes.find((t) => t.id === choice.theme.id),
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
