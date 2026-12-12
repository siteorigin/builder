/**
 * New project's gallery of designs (#4988): every site kit of every theme a project can be made from, the installed
 * themes' and those the theme catalogue offers (projectThemeChoices, catalogue/theme-choices.ts), as one list to filter by the
 * kinds of site the kits are for (#5057) and to search by name and tags. Each design carries what its preview shows:
 * its covers (#4990), its pages, the other kits of its theme and the theme's style variations, from the installed
 * release or from the catalogue's listing before the theme is downloaded.
 *
 * No React and no store, so a test drives it. The development showcase is never a design: it is a starting point of
 * its own, offered apart from the gallery in development runs only.
 */
import { catalogueKitCovers, installedKitCovers, type KitCoverPage } from '@catalogue/kit-covers';
import { designKey } from '@catalogue/design-priority';
import { packRevocation, type CatalogueCounts, type RevokedRelease } from '@catalogue/catalogue-index';
import { SITE_TYPES, type SiteType } from '@catalogue/content';
import { installedCounts, type ProjectThemeChoice } from '@catalogue/theme-choices';
import type { ThemePack } from '@catalogue/pack';
import { variationFonts, variationSwatches, type StyleFont } from '@catalogue/site-look';
import { startersFor } from '@catalogue/starter-options';
import { fold, installedReleaseListed, installedReleaseOffers, searchThemeCatalogue } from '@catalogue/theme-catalogue';

/** A site kit as the gallery shows it, from an installed release or the catalogue's listing of one. */
export interface DesignKit {
  id: string;
  name: string;
  description: string;
  siteTypes: SiteType[];
  tags: string[];
  /** The titles of its pages, Home first. */
  pages: string[];
  /** The style variation it applies, one of its theme's. */
  variation?: string;
  /** Whether it has sample pictures to offer. */
  samples: boolean;
  /**
   * Its covers in style `shown` (one of its theme's style variations; none, or the kit's own, for the kit's own style):
   * none when its release drew none in that style (#5133).
   */
  coversIn: (shown?: string) => KitCoverPage[];
}

/**
 * A style variation a design can be made in, with the colours a picker shows for it and, for an installed theme, the
 * fonts it sets headings and text in (none for a catalogue release, whose listing names its theme's fonts only).
 */
export interface DesignVariation {
  id: string;
  name: string;
  swatches: string[];
  type?: StyleFont[];
}

/** A theme of the gallery: the choice it is made from, and its kits (its default first) and style variations. */
export interface DesignTheme {
  choice: ProjectThemeChoice;
  id: string;
  name: string;
  description: string;
  /**
   * Whether it is downloaded first: a theme the catalogue offers that isn't installed, or one whose installed release
   * the catalogue's newest updates (`update`).
   */
  download: boolean;
  /** The version installed now, when the release shown is the catalogue's newer one that a site made from it updates to. */
  update?: string;
  /**
   * The catalogue's newer release of an installed theme shown as installed because the project open now uses it: a site
   * made from it while that project is open is made from the installed release.
   */
  newer?: string;
  kits: DesignKit[];
  variations: DesignVariation[];
  /** The colours of its default style, for a variation choice's "default" entry. */
  swatches: string[];
  /** The fonts its default style sets headings and text in: an installed theme's only. */
  type?: StyleFont[];
  /** The names of the fonts it brings, as a person reads them: what a search for a typeface finds it by. */
  fonts: string[];
  /**
   * How much it brings (#5139): its components (shell parts aside), page layouts and patterns. An installed theme's
   * counted from its release; a catalogue theme's as its index lists them, absent when the index doesn't say.
   */
  counts?: CatalogueCounts;
  /** The size in bytes of what is downloaded to install it: a theme the catalogue offers only. */
  downloadSize?: number;
  /** Whether a blank site can be made from it: an installed theme unless the engine refuses it, and every catalogue release. */
  blank: boolean;
  /** Whether the development showcase can be made from it: only an installed theme, unless the engine refuses it. */
  showcase: boolean;
}

/** One card of the gallery: a kit of a theme. `key` tells it from every other card. */
export interface Design {
  key: string;
  theme: DesignTheme;
  kit: DesignKit;
}

// The key the shared order reads a design by (catalogue/design-priority.ts), so the two never disagree.
export { designKey };

/** The release of its theme a design is shown from, and made from: the one installed, or the one the catalogue offers. */
export const designRelease = (theme: Pick<DesignTheme, 'choice'>): string =>
  theme.choice.kind === 'installed' ? theme.choice.theme.version : theme.choice.release.version;

/**
 * The theme of a design picked in the gallery, as the gallery has it now, or null when it is no longer offered: its
 * theme gone, or another release of it in place of the one it was picked from (`release`), whose kits, styles and pages
 * may differ, so it is never made unseen. The same release installed meanwhile is the same design.
 */
export function pickedDesignTheme(themes: readonly DesignTheme[], pick: { themeId: string; release?: string }): DesignTheme | null {
  const theme = themes.find((t) => t.id === pick.themeId);
  return theme && (pick.release === undefined || designRelease(theme) === pick.release) ? theme : null;
}

/** Whether a theme of the gallery is on this computer now: installed as it is shown, or at a release it updates. */
export const designInstalled = (theme: Pick<DesignTheme, 'download' | 'update'>) => !theme.download || theme.update !== undefined;

/**
 * Whether a site made from `theme` downloads it first: one the catalogue offers that isn't installed by now, or an
 * installed release it updates.
 */
export const designDownloadsFirst = (theme: Pick<DesignTheme, 'id' | 'download' | 'update'>, installed: (id: string) => boolean) =>
  theme.download && (theme.update !== undefined || !installed(theme.id));

/** The starting points that aren't kits: a kit of the same ID could only be made as them (src/catalogue/starters.ts). */
const NOT_KITS: ReadonlySet<string> = new Set(['blank', 'showcase']);

/** An installed theme's kits, as New project makes them (startersFor), less any `refused` (a kit the engine can't make). */
function installedTheme(choice: ProjectThemeChoice & { kind: 'installed' }, refused: ReadonlySet<string>): DesignTheme {
  const theme: ThemePack = choice.theme;
  // Its kits are pictured by the covers the release carries, else by what the catalogue lists of it (#5301).
  const { offers } = choice;
  const kits = startersFor(theme.id).flatMap((s): DesignKit[] => {
    const kit = s.kit && !refused.has(s.id) && !NOT_KITS.has(s.id) ? theme.siteKits?.find((k) => k.id === s.id) : undefined;
    if (!kit) return [];
    const home = kit.pages.filter((p) => p.route === '/');
    return [
      {
        id: kit.id,
        name: kit.name,
        description: kit.description,
        siteTypes: [...(kit.siteTypes ?? [])],
        tags: [...(kit.tags ?? [])],
        pages: [...home, ...kit.pages.filter((p) => p.route !== '/')].map((p) => p.title),
        ...(kit.variation ? { variation: kit.variation } : {}),
        samples: !!s.samples,
        coversIn: (shown?: string) => installedKitCovers(offers, kit, shown, { pack: theme.id, exact: !!choice.exact })
      }
    ];
  });
  return {
    choice,
    id: theme.id,
    name: theme.name,
    description: theme.description,
    download: false,
    ...(choice.newer ? { newer: choice.newer } : {}),
    kits,
    variations: (theme.styleVariations ?? []).map((v) => ({
      id: v.id,
      name: v.name,
      swatches: variationSwatches(theme.tokens, v),
      type: variationFonts(theme.tokens, theme.fonts ?? [], v)
    })),
    swatches: variationSwatches(theme.tokens),
    type: variationFonts(theme.tokens, theme.fonts ?? []),
    fonts: [...new Set((theme.fonts ?? []).map((f) => f.name))],
    counts: installedCounts(theme),
    blank: !refused.has('blank'),
    showcase: !refused.has('showcase')
  };
}

/**
 * A theme the catalogue offers, from what its newest release lists: also one installed at an older release, which a
 * site made from it updates first, so what is shown is what is made.
 */
function availableTheme(choice: ProjectThemeChoice & { kind: 'available' }): DesignTheme {
  const { theme, release } = choice;
  const { offers } = release;
  const ordered = offers.siteKits
    .filter((k) => !NOT_KITS.has(k.id))
    .sort((a, b) => Number(b.id === offers.defaultKit) - Number(a.id === offers.defaultKit));
  return {
    choice,
    id: theme.id,
    name: theme.name,
    description: theme.description,
    download: true,
    ...(choice.installed ? { update: choice.installed.version } : {}),
    kits: ordered.map((kit) => ({
      id: kit.id,
      name: kit.name,
      description: kit.description,
      siteTypes: [...kit.siteTypes],
      tags: [...kit.tags],
      pages: [...kit.pages.filter((p) => p.key === kit.home), ...kit.pages.filter((p) => p.key !== kit.home)].map((p) => p.title),
      ...(kit.variation ? { variation: kit.variation } : {}),
      samples: kit.samplePictures,
      coversIn: (shown?: string) => catalogueKitCovers(offers, kit.id, shown)
    })),
    variations: offers.styleVariations.map((v) => ({ id: v.id, name: v.name, swatches: [...v.swatches] })),
    swatches: [],
    fonts: [...offers.fonts],
    ...(offers.counts ? { counts: { ...offers.counts } } : {}),
    downloadSize: release.size,
    blank: true,
    showcase: false
  };
}

/**
 * The gallery's themes, in the order the choices come (installed first, then the catalogue's). `refused` names, per
 * installed theme, the kits the engine refuses to make; `last` is a theme put at the end (the open site's own, for a
 * redesign, whose point is another).
 */
export function designThemes(
  choices: readonly ProjectThemeChoice[],
  options: { refused?: ReadonlyMap<string, ReadonlySet<string>>; last?: string } = {}
): DesignTheme[] {
  const none: ReadonlySet<string> = new Set();
  const themes = choices.map((c) =>
    c.kind === 'installed' ? installedTheme(c, options.refused?.get(c.theme.id) ?? none) : availableTheme(c)
  );
  const { last } = options;
  return last === undefined ? themes : [...themes.filter((t) => t.id !== last), ...themes.filter((t) => t.id === last)];
}

/**
 * The theme of a design chosen before New project opened (#5141), as the choices offer it now, or null when it is no
 * longer offered: its theme gone (removed, or the catalogue out of reach or no longer listing it), the `release` that
 * was shown neither installed nor offered any more (withdrawn, or another release installed meanwhile), or its style
 * `variation` gone. An installed release the catalogue has withdrawn (`revoked`, matched by its digest as the app
 * matches every loaded release, packRevocation) is gone too, whether or not the design names it. A theme the catalogue offers is made from the release that was shown, not its newest, and
 * one that names the release installed, while the catalogue offers a newer one, from what is installed. One that names
 * a `digest` is that copy of its release alone (another copy of the same version installed from a file is not). Whether the
 * theme still has the kit is the dialog's check, as for any design picked in it.
 */
export function chosenDesignTheme(
  choices: readonly ProjectThemeChoice[],
  design: { themeId: string; release?: string; digest?: string; variation?: string },
  refused?: ReadonlyMap<string, ReadonlySet<string>>,
  revoked: readonly RevokedRelease[] = []
): DesignTheme | null {
  const choice = choices.find((c) => c.theme.id === design.themeId);
  if (!choice) return null;
  let shown: ProjectThemeChoice = choice;
  if (choice.kind === 'installed' && packRevocation(revoked, choice.theme)) return null;
  if (design.release !== undefined) {
    if (choice.kind === 'installed') {
      if (choice.theme.version !== design.release || !sameCopy(choice.theme, design.digest)) return null;
    } else if (choice.installed?.version === design.release && sameCopy(choice.installed, design.digest)) {
      // The release installed, which the catalogue offers a newer one of (a design the startup assistant recommends is
      // read from what is installed, #5340): made from what is installed, pictured as the catalogue lists that release.
      const installed = choice.installed;
      if (packRevocation(revoked, installed)) return null;
      const offers = installedReleaseOffers({ themes: [choice.theme] }, installed);
      shown = {
        kind: 'installed',
        theme: installed,
        ...(offers ? { offers } : {}),
        ...(offers && installedReleaseListed({ themes: [choice.theme] }, installed) ? { exact: true as const } : {})
      };
    } else {
      const release = choice.theme.releases.find((r) => r.version === design.release && sameCopy(r, design.digest));
      if (!release) return null;
      shown = { ...choice, release };
    }
  }
  const [theme] = designThemes([shown], { refused });
  return design.variation && !theme.variations.some((v) => v.id === design.variation) ? null : theme;
}

/** Whether a release is the copy `digest` names: any copy of it when none is named. */
function sameCopy(release: { digest?: string }, digest: string | undefined): boolean {
  return digest === undefined || release.digest === digest;
}

/** Every design of the gallery: each theme's kits, in the themes' order. */
export function galleryDesigns(themes: readonly DesignTheme[]): Design[] {
  return themes.flatMap((theme) => theme.kits.map((kit) => ({ key: designKey(theme.id, kit.id), theme, kit })));
}

/** The kinds of site the designs are for, in the shared list's order. */
export function gallerySiteTypes(designs: readonly Design[]): SiteType[] {
  const present = new Set(designs.flatMap((d) => d.kit.siteTypes));
  return SITE_TYPES.filter((t) => present.has(t));
}

/** The tags the catalogue gives a theme it offers: an installed theme carries none of its own. */
export const themeTags = (theme: Pick<DesignTheme, 'choice'>): readonly string[] =>
  theme.choice.kind === 'available' ? theme.choice.theme.tags : [];

/**
 * The kinds of site the gallery filters by: those some designs are for and others aren't, in the shared list's order.
 * One every design is for would narrow nothing.
 */
export function galleryFilterTypes(designs: readonly Design[]): SiteType[] {
  return gallerySiteTypes(designs).filter((t) => designs.some((d) => !d.kit.siteTypes.includes(t)));
}

/** The themes the designs come from, in the gallery's order, each once: the gallery's theme filter. */
export function galleryThemes(designs: readonly Design[]): DesignTheme[] {
  return [...new Map(designs.map((d) => [d.theme.id, d.theme])).values()];
}

/** What a gallery narrows by: a kind of site, a theme, and words to search for. */
export interface GalleryFilter {
  type?: SiteType | null;
  theme?: string | null;
  query?: string;
  /** The words a kind of site is shown by (its label in the editor's language), searched as the design's own. */
  typeLabel?: (type: SiteType) => string;
}

/**
 * The designs a filter and a search find, in the gallery's order: those for the kind of site `type` and of the theme
 * `theme` (all without either), whose kit's name, tags, description or kinds of site (by `typeLabel`), whose theme's
 * name, or the names of its theme's fonts and style variations, or the catalogue's tags for it (#5148), hold every
 * word of `query`, ignoring case and accents. A theme's own description is about all its designs at once, so it finds
 * none of them: a theme whose blurb names a café would otherwise find its portfolio and its blog for "cafe".
 */
export function filterGallery(designs: readonly Design[], filter: GalleryFilter): Design[] {
  const typed = designs.filter(
    (d) => (!filter.type || d.kit.siteTypes.includes(filter.type)) && (!filter.theme || d.theme.id === filter.theme)
  );
  const fields = typed.map((design) => ({
    design,
    name: design.kit.name,
    tags: [
      ...design.kit.tags,
      ...(filter.typeLabel ? design.kit.siteTypes.map(filter.typeLabel) : []),
      design.theme.name,
      ...design.theme.fonts,
      ...design.theme.variations.map((v) => v.name),
      ...themeTags(design.theme)
    ],
    description: design.kit.description
  }));
  const found = searchThemeCatalogue(fields, filter.query ?? '').map((f) => f.design);
  return rankGallery(found, filter.query ?? '', filter.typeLabel);
}

/**
 * The designs a search found, the closest first: those whose name holds every word of `query`, then those found by their
 * kit's tags or kinds of site, then by its description, then those found only by their theme, each part in the order it
 * came, so the order chosen settles ties. Without a query, the designs as they came.
 */
export function rankGallery(designs: readonly Design[], query: string, typeLabel?: (type: SiteType) => string): Design[] {
  const words = fold(query).split(' ').filter(Boolean);
  if (!words.length) return [...designs];
  const holds = (texts: readonly string[]) => {
    const folded = texts.map(fold);
    return words.every((w) => folded.some((t) => t.includes(w)));
  };
  // Named for it, then tagged or kinded for it, then only describing it, then found only by its theme.
  const tagged = (d: Design) => [d.kit.name, ...d.kit.tags, ...(typeLabel ? d.kit.siteTypes.map(typeLabel) : [])];
  const rank = (d: Design) => (holds([d.kit.name]) ? 0 : holds(tagged(d)) ? 1 : holds([...tagged(d), d.kit.description]) ? 2 : 3);
  return designs
    .map((design, i) => ({ design, i, rank: rank(design) }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((r) => r.design);
}

/**
 * The themes whose name or description, or the names of whose fonts and style variations, hold every word of `query`,
 * ignoring case and accents: the themes without a site kit, searched as the designs are.
 */
export function searchDesignThemes(themes: readonly DesignTheme[], query: string): DesignTheme[] {
  const fields = themes.map((theme) => ({
    theme,
    name: theme.name,
    tags: [...theme.fonts, ...theme.variations.map((v) => v.name), ...themeTags(theme)],
    description: theme.description
  }));
  return searchThemeCatalogue(fields, query).map((f) => f.theme);
}

/**
 * How many designs the gallery shows as a showcase, large, each with its description and styles, before it lays them
 * out as a grid of cards: a handful reads as a choice of a few, where a grid of a few small cards reads as an empty
 * store.
 */
export const GALLERY_SHOWCASE_MAX = 3;
/** How many themes the designs come from before they can be narrowed to one. */
export const GALLERY_THEME_FILTER_MIN = 2;

/**
 * How the gallery lays its designs out, and which of its controls have something to narrow (#5146), from the designs
 * alone, so a catalogue that grows needs no change per theme:
 * - `layout`: a `showcase` of a few large designs, up to GALLERY_SHOWCASE_MAX, else a `grid` of cards;
 * - `types`: the kinds of site to filter by, once there is a grid and some kind is for some designs and not others
 *   (galleryFilterTypes);
 * - `search`: whenever there is a design to find, a showcase of three included: searching by a kind of site, a style
 *   or a font is quicker than reading every card, and the gallery looks the same as it grows;
 * - `themes`: the theme to narrow to, once the designs come from GALLERY_THEME_FILTER_MIN themes or more.
 */
export interface GalleryControls {
  layout: 'showcase' | 'grid';
  types: boolean;
  search: boolean;
  themes: boolean;
}

export function galleryControls(designs: readonly Design[]): GalleryControls {
  const showcase = designs.length <= GALLERY_SHOWCASE_MAX;
  return {
    layout: showcase ? 'showcase' : 'grid',
    types: !showcase && galleryFilterTypes(designs).length > 0,
    search: designs.length > 0,
    themes: galleryThemes(designs).length >= GALLERY_THEME_FILTER_MIN
  };
}

/**
 * The theme a blank site is made from when it is asked for apart from any design: the first installed theme (the
 * default leads the installed ones), else the first the catalogue offers; for a redesign, the first that isn't the open
 * site's own when there is one. Null when there is no theme at all.
 */
export function blankTheme(themes: readonly DesignTheme[], avoid?: string): DesignTheme | null {
  const usable = themes.filter((t) => t.blank);
  const pick = (list: readonly DesignTheme[]) => list.find(designInstalled) ?? list[0] ?? null;
  return pick(usable.filter((t) => t.id !== avoid)) ?? pick(usable);
}

/** A count of something a theme brings, in words: `No patterns` for a known zero. */
const countOf = (n: number, one: string, many: string) => (n === 0 ? `No ${many}` : `${n} ${n === 1 ? one : many}`);

/**
 * What a design's theme brings, each a short phrase its preview lays out as separate facts (#5150): its components,
 * page layouts and patterns, or nothing when the catalogue doesn't say.
 */
export function themeContentFacts(theme: Pick<DesignTheme, 'counts'>): string[] {
  const { counts } = theme;
  if (!counts) return [];
  return [
    countOf(counts.components, 'component', 'components'),
    countOf(counts.pageLayouts, 'page layout', 'page layouts'),
    countOf(counts.patterns, 'pattern', 'patterns')
  ];
}
