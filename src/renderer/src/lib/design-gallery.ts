/**
 * New project's gallery of designs (#4988): every site kit of every theme a project can be made from, the installed
 * themes' and those the theme catalogue offers (projectThemeChoices, catalogue-project.ts), as one list to filter by the
 * kinds of site the kits are for (#5057) and to search by name and tags. Each design carries what its preview shows:
 * its covers (#4990), its pages, the other kits of its theme and the theme's style variations, from the installed
 * release or from the catalogue's listing before the theme is downloaded.
 *
 * No React and no store, so a test drives it. The development showcase is never a design: it is a starting point of
 * its own, offered apart from the gallery in development runs only.
 */
import { catalogueKitCovers, installedKitCovers, type KitCoverPage } from '@catalogue/kit-covers';
import { packRevocation, type RevokedRelease } from '@catalogue/catalogue-index';
import { SITE_TYPES, type SiteType } from '@catalogue/content';
import type { ThemePack } from '@catalogue/pack';
import { startersFor } from '@catalogue/starter-options';
import { searchThemeCatalogue } from '@catalogue/theme-catalogue';
import type { ProjectThemeChoice } from './catalogue-project';
import { variationSwatches } from './site-look';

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

/** A style variation a design can be made in, with the colours a picker shows for it. */
export interface DesignVariation {
  id: string;
  name: string;
  swatches: string[];
}

/** A theme of the gallery: the choice it is made from, and its kits (its default first) and style variations. */
export interface DesignTheme {
  choice: ProjectThemeChoice;
  id: string;
  name: string;
  description: string;
  /** Whether it is downloaded first: a theme the catalogue offers that isn't installed. */
  download: boolean;
  kits: DesignKit[];
  variations: DesignVariation[];
  /** The colours of its default style, for a variation choice's "default" entry. */
  swatches: string[];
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

export const designKey = (themeId: string, kitId: string) => `${themeId}\n${kitId}`;

/** The starting points that aren't kits: a kit of the same ID could only be made as them (src/catalogue/starters.ts). */
const NOT_KITS: ReadonlySet<string> = new Set(['blank', 'showcase']);

/** An installed theme's kits, as New project makes them (startersFor), less any `refused` (a kit the engine can't make). */
function installedTheme(choice: ProjectThemeChoice & { kind: 'installed' }, refused: ReadonlySet<string>): DesignTheme {
  const theme: ThemePack = choice.theme;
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
        coversIn: (shown?: string) => installedKitCovers(theme.id, kit, shown)
      }
    ];
  });
  return {
    choice,
    id: theme.id,
    name: theme.name,
    description: theme.description,
    download: false,
    kits,
    variations: (theme.styleVariations ?? []).map((v) => ({ id: v.id, name: v.name, swatches: variationSwatches(theme.tokens, v) })),
    swatches: variationSwatches(theme.tokens),
    blank: !refused.has('blank'),
    showcase: !refused.has('showcase')
  };
}

/** A theme the catalogue offers, from what its newest release lists. */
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
 * matches every loaded release, packRevocation) is gone too, whether or not the design names it. A theme the catalogue offers is made from the release that was shown, not its newest. Whether the theme still
 * has the kit is the dialog's check, as for any design picked in it.
 */
export function chosenDesignTheme(
  choices: readonly ProjectThemeChoice[],
  design: { themeId: string; release?: string; variation?: string },
  refused?: ReadonlyMap<string, ReadonlySet<string>>,
  revoked: readonly RevokedRelease[] = []
): DesignTheme | null {
  const choice = choices.find((c) => c.theme.id === design.themeId);
  if (!choice) return null;
  let shown: ProjectThemeChoice = choice;
  if (choice.kind === 'installed' && packRevocation(revoked, choice.theme)) return null;
  if (design.release !== undefined) {
    if (choice.kind === 'installed') {
      if (choice.theme.version !== design.release) return null;
    } else {
      const release = choice.theme.releases.find((r) => r.version === design.release);
      if (!release) return null;
      shown = { ...choice, release };
    }
  }
  const [theme] = designThemes([shown], { refused });
  return design.variation && !theme.variations.some((v) => v.id === design.variation) ? null : theme;
}

/** Every design of the gallery: each theme's kits, in the themes' order. */
export function galleryDesigns(themes: readonly DesignTheme[]): Design[] {
  return themes.flatMap((theme) => theme.kits.map((kit) => ({ key: designKey(theme.id, kit.id), theme, kit })));
}

/** The kinds of site the designs are for, in the shared list's order: the gallery's filters. */
export function gallerySiteTypes(designs: readonly Design[]): SiteType[] {
  const present = new Set(designs.flatMap((d) => d.kit.siteTypes));
  return SITE_TYPES.filter((t) => present.has(t));
}

/**
 * The designs a filter and a search find, in the gallery's order: those for the kind of site `type` (all without
 * one), whose kit's name, tags or description, or whose theme's name or description, hold every word of `query`,
 * ignoring case and accents.
 */
export function filterGallery(designs: readonly Design[], filter: { type?: SiteType | null; query?: string }): Design[] {
  const typed = filter.type ? designs.filter((d) => d.kit.siteTypes.includes(filter.type!)) : [...designs];
  const fields = typed.map((design) => ({
    design,
    name: design.kit.name,
    tags: [...design.kit.tags, design.theme.name],
    description: `${design.kit.description} ${design.theme.description}`
  }));
  return searchThemeCatalogue(fields, filter.query ?? '').map((f) => f.design);
}

/**
 * The theme a blank site is made from when it is asked for apart from any design: the first installed theme (the
 * default leads the installed ones), else the first the catalogue offers; for a redesign, the first that isn't the open
 * site's own when there is one. Null when there is no theme at all.
 */
export function blankTheme(themes: readonly DesignTheme[], avoid?: string): DesignTheme | null {
  const usable = themes.filter((t) => t.blank);
  const pick = (list: readonly DesignTheme[]) => list.find((t) => !t.download) ?? list[0] ?? null;
  return pick(usable.filter((t) => t.id !== avoid)) ?? pick(usable);
}
