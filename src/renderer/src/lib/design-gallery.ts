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
import { packRevocation, type CatalogueCounts, type CataloguePictures, type RevokedRelease } from '@catalogue/catalogue-index';
import { SITE_TYPES, type SiteType } from '@catalogue/content';
import { installedChoice, installedCounts, type ProjectThemeChoice } from '@catalogue/theme-choices';
import { comparePackVersions, type ThemePack } from '@catalogue/pack';
import { variationFonts, variationSwatches, type StyleFont } from '@catalogue/site-look';
import { startersFor } from '@catalogue/starter-options';
import { fold, type DesignMatches } from '@catalogue/theme-catalogue';

/** A site kit as the gallery shows it, from an installed release or the catalogue's listing of one. */
export interface DesignKit {
  id: string;
  name: string;
  description: string;
  siteTypes: SiteType[];
  tags: string[];
  /** The titles of its pages, Home first. */
  pages: string[];
  /** Its pages' keys, in the order of `pages` (Home first), where the kit's release or listing gives them. */
  pageKeys?: string[];
  /** The names of the collections it makes (a journal's posts), where its release or listing names them. */
  collections?: string[];
  /** The style variation it applies, one of its theme's. */
  variation?: string;
  /** Whether it has sample pictures to offer. */
  samples: boolean;
  /**
   * Its covers in style `shown` (one of its theme's style variations; none, or the kit's own, for the kit's own style):
   * none when its release drew none in that style (#5133). `pictures`: every picture of its release, once its previews
   * file is read (DesignTheme.previews); without them, the ones the catalogue's index lists.
   */
  coversIn: (shown?: string, pictures?: CataloguePictures) => KitCoverPage[];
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
  /**
   * The SHA-256 of the file that lists every picture of the catalogue's release its kits are pictured by (#5877), when
   * the index lists only the covers a gallery opens with: useThemePictures (catalogue-previews.ts) reads it.
   */
  previews?: string;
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

/** A kit's named collections, as `DesignKit.collections`: absent when none is named. */
function collectionNames(names: unknown[]): { collections?: string[] } {
  const named = names.filter((n): n is string => typeof n === 'string' && n.trim() !== '');
  return named.length ? { collections: named } : {};
}

/** An installed theme's kits, as New project makes them (startersFor), less any `refused` (a kit the engine can't make). */
function installedTheme(choice: ProjectThemeChoice & { kind: 'installed' }, refused: ReadonlySet<string>): DesignTheme {
  const theme: ThemePack = choice.theme;
  // Its kits are pictured by the covers the release carries, else by what the catalogue lists of it (#5301).
  const { offers } = choice;
  const kits = startersFor(theme.id).flatMap((s): DesignKit[] => {
    const kit = s.kit && !refused.has(s.id) && !NOT_KITS.has(s.id) ? theme.siteKits?.find((k) => k.id === s.id) : undefined;
    if (!kit) return [];
    const home = kit.pages.filter((p) => p.route === '/');
    const pages = [...home, ...kit.pages.filter((p) => p.route !== '/')];
    return [
      {
        id: kit.id,
        name: kit.name,
        description: kit.description,
        siteTypes: [...(kit.siteTypes ?? [])],
        tags: [...(kit.tags ?? [])],
        pages: pages.map((p) => p.title),
        pageKeys: pages.map((p) => p.key),
        ...collectionNames((kit.collections ?? []).map((c) => (c.settings as { name?: unknown } | undefined)?.name)),
        ...(kit.variation ? { variation: kit.variation } : {}),
        samples: !!s.samples,
        coversIn: (shown, pictures) =>
          installedKitCovers(offers && pictures ? { ...offers, ...pictures } : offers, kit, shown, {
            pack: theme.id,
            exact: !!choice.exact
          })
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
    ...(offers?.previews ? { previews: offers.previews.sha256 } : {}),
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
    ...(offers.previews ? { previews: offers.previews.sha256 } : {}),
    kits: ordered.map((kit) => {
      const pages = [...kit.pages.filter((p) => p.key === kit.home), ...kit.pages.filter((p) => p.key !== kit.home)];
      return {
        id: kit.id,
        name: kit.name,
        description: kit.description,
        siteTypes: [...kit.siteTypes],
        tags: [...kit.tags],
        pages: pages.map((p) => p.title),
        pageKeys: pages.map((p) => p.key),
        ...collectionNames((kit.collections ?? []).map((c) => c.name)),
        ...(kit.variation ? { variation: kit.variation } : {}),
        samples: kit.samplePictures,
        coversIn: (shown, pictures) => catalogueKitCovers(pictures ? { ...offers, ...pictures } : offers, kit.id, shown)
      };
    }),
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
 * redesign, whose point is another). For the local filter, keep the kits of the releases on disk in place of any
 * updates. The caller still needs the other themes to keep an open preview in place when the connection drops.
 */
export function designThemes(
  choices: readonly ProjectThemeChoice[],
  options: { refused?: ReadonlyMap<string, ReadonlySet<string>>; last?: string; preferInstalled?: boolean } = {}
): DesignTheme[] {
  const none: ReadonlySet<string> = new Set();
  const themes = choices.map((choice) => {
    const c =
      options.preferInstalled && choice.kind === 'available' && choice.installed
        ? installedChoice({ themes: [choice.theme] }, choice.installed)
        : choice;
    return c.kind === 'installed' ? installedTheme(c, options.refused?.get(c.theme.id) ?? none) : availableTheme(c);
  });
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
      shown = installedChoice({ themes: [choice.theme] }, installed);
    } else {
      const release = choice.theme.releases.find((r) => r.version === design.release && sameCopy(r, design.digest));
      if (!release) return null;
      // An install never replaces a release with an older one, or with another copy of its version: the site would be made
      // from the one installed, which is not the one named.
      if (choice.installed && comparePackVersions(release.version, choice.installed.version) <= 0) return null;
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

/** Where a design previewed stands among the results it was opened from, and the ones either side of it (#6988). */
export interface DesignSteps {
  /** Its place among them, from 1. */
  position: number;
  count: number;
  previous: Design | null;
  next: Design | null;
}

/**
 * The steps from design `current` through `results`, the keys of the designs the gallery showed, in its order, as one of
 * them was opened. The order stays the one that was seen however the catalogue changes meanwhile; a design no longer on
 * offer (`designs`) is passed over. Null with nowhere to go: a lone result, or a design that is none of them.
 */
export function designSteps(results: readonly string[], designs: readonly Design[], current: string): DesignSteps | null {
  const offered = new Map(designs.map((d) => [d.key, d]));
  const shown = results.flatMap((key) => offered.get(key) ?? []);
  const at = shown.findIndex((d) => d.key === current);
  if (at < 0 || shown.length < 2) return null;
  return { position: at + 1, count: shown.length, previous: shown[at - 1] ?? null, next: shown[at + 1] ?? null };
}

/** The kinds of site the designs are for, in the shared list's order. */
export function gallerySiteTypes(designs: readonly Design[]): SiteType[] {
  const present = new Set(designs.flatMap((d) => d.kit.siteTypes));
  return SITE_TYPES.filter((t) => present.has(t));
}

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

/** Turn the compact reply into lookups once per search, shared by filtering, sorting and the kitless list. */
export function galleryMatches(result: DesignMatches) {
  const ranks = new Map<string, number>();
  result.ranked.forEach((keys, rank) => {
    for (const key of keys) ranks.set(key, rank);
  });
  return { ranks, themes: new Set(result.themes) };
}
export type GalleryMatches = ReturnType<typeof galleryMatches>;

/** Intersect main's matches with this gallery's own choices, never adding a design the gallery refused. */
export function filterGallery(
  designs: readonly Design[],
  { type, theme, matches }: { type?: SiteType | null; theme?: string | null; matches?: GalleryMatches | null }
): readonly Design[] {
  if (!type && !theme && !matches) return designs;
  const found = designs.filter(
    (d) => (!type || d.kit.siteTypes.includes(type)) && (!theme || d.theme.id === theme) && (!matches || matches.ranks.has(d.key))
  );
  return matches ? rankGallery(found, matches) : found;
}

/**
 * How many designs each kind of site and each theme would leave (#5145): each counted with the other filters and the
 * search applied but not its own, so the choices beside the one made say what choosing them instead would show.
 */
export function galleryFacetCounts(
  designs: readonly Design[],
  { type, theme, matches }: { type: SiteType | null; theme: string | null; matches: GalleryMatches | null }
): { kinds: ReadonlyMap<SiteType | null, number>; themes: ReadonlyMap<string | null, number> } {
  const byKind = filterGallery(designs, { theme, matches });
  const kinds = new Map<SiteType | null, number>([[null, byKind.length]]);
  for (const d of byKind) for (const t of new Set(d.kit.siteTypes)) kinds.set(t, (kinds.get(t) ?? 0) + 1);
  const byTheme = filterGallery(designs, { type, matches });
  const themes = new Map<string | null, number>([[null, byTheme.length]]);
  for (const d of byTheme) themes.set(d.theme.id, (themes.get(d.theme.id) ?? 0) + 1);
  return { kinds, themes };
}

const foldTag = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim();

/**
 * The tags a search can be finished with (#5145): those of `designs` that hold what is typed, a tag starting with it or
 * with a word of it first, then the tags most designs have. The catalogue's tags are many and mostly a design's own (a
 * plumber, a bakery), so they are found by typing rather than listed; and since one design often has several that hold
 * the same words (wedding catering, wedding packages), a tag only that design has is suggested once for it, so one
 * design never takes every place. A tag that is already the whole search is not suggested again; under two letters,
 * nothing is. How many designs have a tag orders them, never shown: the search a suggestion runs finds more than its tag.
 */
export function galleryTagSuggestions(designs: readonly Design[], query: string, limit = 6): Array<{ tag: string; count: number }> {
  const q = foldTag(query);
  if (q.length < 2) return [];
  const tags = new Map<string, { tag: string; keys: string[]; start: boolean }>();
  for (const d of designs)
    for (const tag of new Set(d.kit.tags.map((t) => t.trim()).filter(Boolean))) {
      const key = foldTag(tag);
      if (key === q || !key.includes(q)) continue;
      const seen = tags.get(key);
      if (seen) {
        if (!seen.keys.includes(d.key)) seen.keys.push(d.key);
      } else tags.set(key, { tag, keys: [d.key], start: key.startsWith(q) || key.includes(` ${q}`) });
    }
  const ranked = [...tags.values()].sort(
    (a, b) => Number(b.start) - Number(a.start) || b.keys.length - a.keys.length || a.tag.localeCompare(b.tag)
  );
  const alone = new Set<string>();
  const found: Array<{ tag: string; count: number }> = [];
  for (const t of ranked) {
    if (found.length >= limit) break;
    if (t.keys.length === 1) {
      if (alone.has(t.keys[0])) continue;
      alone.add(t.keys[0]);
    }
    found.push({ tag: t.tag, count: t.keys.length });
  }
  return found;
}

/** Rank first by relevance, retaining the caller's order (including ratings) for ties. */
export function rankGallery(designs: readonly Design[], matches: GalleryMatches): Design[] {
  return [...designs].sort((a, b) => matches.ranks.get(a.key)! - matches.ranks.get(b.key)!);
}

/** The most words a search can have for a shorter one to be worked out (#6818): each is searched alone. */
export const SHORTER_SEARCH_TERMS = 16;
/** How many shorter searches an empty gallery offers at most. */
export const SHORTER_SEARCH_MAX = 3;

/**
 * The words of a search as the search tells them apart (searchDesigns: the folded query split at its spaces, each word
 * once), each with the text the author typed for it, so a shorter search offered reads in their own words. A typed
 * word that folds into several ("a¨b") is each of those, as folded.
 */
export function searchTerms(query: string): { word: string; typed: string }[] {
  const terms = new Map<string, string>();
  for (const typed of query.trim().split(/\s+/)) {
    const words = fold(typed).split(' ').filter(Boolean);
    for (const word of words) if (!terms.has(word)) terms.set(word, words.length === 1 ? typed : word);
  }
  return [...terms].map(([word, typed]) => ({ word, typed }));
}

/** A shorter search an empty gallery offers: what to search for, the words it leaves out, and how many designs it finds. */
export interface ShorterSearch {
  query: string;
  dropped: string[];
  count: number;
}

/**
 * A word of one or two Latin letters or digits ("in", "a", "3"), or of no letter or digit at all ("-"): found inside
 * nearly every design's text ("in" inside "plumbing"), so keeping it would only seem to narrow a search. Two characters
 * of another script ("商店") are a word.
 */
const slightWord = (word: string) => /^[\p{Script=Latin}\p{Nd}]{1,2}$/u.test(word) || !/[\p{L}\p{N}]/u.test(word);

/**
 * The searches with fewer of its words that find designs when every word together finds none (#6818): "plumbing"
 * for "emergency plumbing". A design is found by a search only if it holds every word (searchDesigns), so what a set of
 * the words finds is the designs every one of them finds alone: `matched` is what each of `terms` found alone, in
 * order. Counted within the kind of site and theme chosen, which a shorter search keeps. A search of more than
 * SHORTER_SEARCH_TERMS words is offered none.
 *
 * Only the most words that still find anything are offered: those finding a design by its name or tags before those
 * finding one only by its theme's fonts or styles, then leaving out the earliest words first (the last word of
 * "wedding photographer" is usually what it is). A slight word is never kept.
 */
export function shorterSearches(
  designs: readonly Design[],
  { type, theme }: { type?: SiteType | null; theme?: string | null },
  terms: readonly { word: string; typed: string }[],
  matched: readonly GalleryMatches[]
): ShorterSearch[] {
  if (terms.length < 2 || terms.length > SHORTER_SEARCH_TERMS || matched.length !== terms.length) return [];
  const all = (1 << terms.length) - 1;
  const keepable = terms.reduce((mask, t, i) => (slightWord(t.word) ? mask : mask | (1 << i)), 0);
  // The words each design holds that could be kept (bit i for terms[i]), and how closely it holds each. Every set of
  // words that finds a design is some design's words or fewer, so the most words that find any are the words of the
  // designs that hold the most: no other set of words needs trying.
  const sets = new Map<number, { rank: number; count: number }>();
  let most = 0;
  for (const d of filterGallery(designs, { type, theme })) {
    let mask = 0;
    let rank = 0;
    matched.forEach((m, i) => {
      const r = m.ranks.get(d.key);
      if (r === undefined || !(keepable & (1 << i))) return;
      mask |= 1 << i;
      // As closely as it holds the word it holds least closely (searchDesigns).
      rank = Math.max(rank, r);
    });
    // Every word: the whole search finds this design after all, so nothing shorter is wanted for it.
    const size = popCount(mask);
    if (!mask || mask === all || size < most) continue;
    if (size > most) {
      most = size;
      sets.clear();
    }
    const set = sets.get(mask);
    if (set) {
      set.count++;
      set.rank = Math.min(set.rank, rank);
    } else sets.set(mask, { rank, count: 1 });
  }
  return [...sets]
    .sort(([a, x], [b, y]) => x.rank - y.rank || droppedOrder(all & ~a, all & ~b))
    .slice(0, SHORTER_SEARCH_MAX)
    .map(([kept, { count }]) => ({
      query: terms
        .filter((_, i) => kept & (1 << i))
        .map((t) => t.typed)
        .join(' '),
      dropped: terms.filter((_, i) => !(kept & (1 << i))).map((t) => t.typed),
      count
    }));
}

function popCount(mask: number): number {
  let count = 0;
  for (; mask; mask &= mask - 1) count++;
  return count;
}

/** Sets of words left out compared by their positions, earliest first: (0) before (1), (0, 1) before (0, 2). */
function droppedOrder(a: number, b: number): number {
  for (let bit = 1; a || b; bit <<= 1) {
    if ((a & bit) !== (b & bit)) return a & bit ? -1 : 1;
    a &= ~bit;
    b &= ~bit;
  }
  return 0;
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
 * site's own when there is one. A saved catalog is still browsable offline, but can't supply a blank site.
 * `chosen`, the theme the designs are narrowed to, comes before all of that while it can make one (#6175).
 */
export function blankTheme(themes: readonly DesignTheme[], avoid?: string, canDownload = true, chosen?: string | null): DesignTheme | null {
  const usable = themes.filter((t) => t.blank && (canDownload || !t.download));
  const narrowed = usable.find((t) => t.id === chosen);
  if (narrowed) return narrowed;
  const pick = (list: readonly DesignTheme[]) => list.find(designInstalled) ?? list[0] ?? null;
  return pick(usable.filter((t) => t.id !== avoid)) ?? pick(usable);
}

/**
 * The theme the development showcase is made from: the one the designs are narrowed to (`chosen`, #6175) while it can
 * make it, else the first that can. Only an installed theme can.
 */
export function showcaseTheme(themes: readonly DesignTheme[], chosen?: string | null): DesignTheme | null {
  const usable = themes.filter((t) => !t.download && t.showcase);
  return usable.find((t) => t.id === chosen) ?? usable[0] ?? null;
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
