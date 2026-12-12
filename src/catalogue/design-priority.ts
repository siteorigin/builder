/**
 * The one order every surface that offers designs puts them in where nothing else tells them apart (#5566): the Themes
 * gallery and New project's first step (renderer/src/lib/design-order.ts), Welcome, which reads the gallery's order,
 * and the startup finder's search_designs (agent/startup-design-tools.ts). From what the catalogue index says:
 *
 * 1. the designs it features, in its curated order (#5139);
 * 2. then its rated themes, the highest rated first (CatalogueTheme.rating): exact numbers, so 8.92 comes before 8.91;
 *    a rating of 0 is still a rating, and comes before a theme the index doesn't rate;
 * 3. then its themes in its index order, which settles equal ratings and orders the unrated ones;
 * 4. then the themes it doesn't list, as they come.
 *
 * A theme's kits share its rating and its place, so they keep their own order. A search orders by how well a design
 * matches first, and among designs that match as well as each other by rating, then index order (`featured: false`):
 * the featured order is the catalogue's choice of what to lead with, not a closer match, and a rating never lifts a
 * weaker match. An order a person chose (by name, newest first) leaves ratings out (`rated: false`), its ties keeping
 * the featured and index order they always have. The rating is editorial priority, never a score anyone is shown.
 *
 * No React, no store, nothing of Node, so the editor and the agent both import it.
 */
import type { CatalogueFeatured } from './catalogue-index';

/** What tells one design from every other: its theme's ID and its kit's. */
export const designKey = (themeId: string, kitId: string) => `${themeId}\n${kitId}`;

/** What the catalogue says that orders the designs it lists. */
export interface DesignRanks {
  /** A featured design's place in the featured order, by its key. */
  featured: ReadonlyMap<string, number>;
  /** A theme's place in the catalogue's index order, by its ID: the themes the catalogue lists. */
  themes: ReadonlyMap<string, number>;
  /** A theme's rating, by its ID: the themes the catalogue lists and rates. */
  ratings: ReadonlyMap<string, number>;
}

/**
 * The ranks of a catalogue as it was read (ThemeCatalogueView: its featured designs, and every theme its index lists in
 * its order with its rating, `ranked`, else the themes it offers), or none without one.
 */
export function designRanks(
  view:
    | {
        themes: readonly { id: string; rating?: number }[];
        featured: readonly CatalogueFeatured[];
        ranked?: readonly { id: string; rating?: number }[];
      }
    | null
    | undefined
): DesignRanks {
  const featured = new Map<string, number>();
  const themes = new Map<string, number>();
  const ratings = new Map<string, number>();
  if (view) {
    view.featured.forEach((f, i) => {
      const key = designKey(f.theme, f.kit);
      if (!featured.has(key)) featured.set(key, i);
    });
    (view.ranked ?? view.themes).forEach((t, i) => {
      if (themes.has(t.id)) return;
      themes.set(t.id, i);
      if (typeof t.rating === 'number' && Number.isFinite(t.rating)) ratings.set(t.id, t.rating);
    });
  }
  return { featured, themes, ratings };
}

/** Which of the order's steps apply: all of them by default (above). */
export interface DesignOrderOptions {
  /** The featured order leads: false among the designs a search finds as closely as each other. */
  featured?: boolean;
  /** Ratings count: false for an order a person chose, whose ties keep the order they always have. */
  rated?: boolean;
}

/**
 * How two designs (by theme and kit ID) compare in the order above: negative when `a` comes first, 0 when nothing here
 * tells them apart (a stable sort then keeps the order they came in).
 */
export function compareDesigns(
  ranks: DesignRanks,
  a: { theme: string; kit: string },
  b: { theme: string; kit: string },
  { featured: byFeatured = true, rated = true }: DesignOrderOptions = {}
): number {
  const last = Number.MAX_SAFE_INTEGER;
  if (byFeatured) {
    const featured = (ranks.featured.get(designKey(a.theme, a.kit)) ?? last) - (ranks.featured.get(designKey(b.theme, b.kit)) ?? last);
    if (featured) return featured;
  }
  if (rated) {
    const ra = ranks.ratings.get(a.theme);
    const rb = ranks.ratings.get(b.theme);
    // Rated before unrated, then the higher rating first; never subtracted, so two close ratings never round together.
    if (ra !== rb) {
      if (ra === undefined) return 1;
      if (rb === undefined) return -1;
      return ra > rb ? -1 : 1;
    }
  }
  return (ranks.themes.get(a.theme) ?? last) - (ranks.themes.get(b.theme) ?? last);
}

/** `items` in the order above, stable over the order they come in. */
export function sortByPriority<T>(
  items: readonly T[],
  ranks: DesignRanks,
  of: (item: T) => { theme: string; kit: string },
  options?: DesignOrderOptions
): T[] {
  return items
    .map((item, i) => ({ item, i, at: of(item) }))
    .sort((x, y) => compareDesigns(ranks, x.at, y.at, options) || x.i - y.i)
    .map((r) => r.item);
}
