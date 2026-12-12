/**
 * The order the gallery shows its designs in, and which of them it marks New (#5149), from what the catalogue index says
 * of them (#5139): its featured designs, its themes' order, and when each theme and kit first appeared.
 *
 * - **Featured**, the default: the order every surface shares (catalogue/design-priority.ts, #5566): the catalogue's
 *   featured designs in its order, then the rest of its themes, the highest rated first and the rest in its index order,
 *   then the themes it doesn't list (installed from a file, or shipped with a development run) in the order they load.
 *   Whether a theme is installed has no say: an installed design isn't pinned above a better one. A search keeps the
 *   designs it finds as closely as each other in rating, then index order (`search`): the featured order is for browsing.
 * - **Newest**: by when a design first appeared, its kit's date or else (when the index dates none of its theme's kits)
 *   its theme's, newest first; the designs the catalogue doesn't date follow, in the featured and index order.
 * - **Name**: by the kit's name, then its theme's.
 * An order chosen by hand leaves ratings out: its ties keep the featured and index order they always have. Within any of
 * them, a theme's kits keep their own order where nothing else tells them apart.
 *
 * A design is New when it appeared since the person last opened the Themes view (its key isn't among those seen then),
 * or recently (within NEW_DESIGN_DAYS, and not more than a day ahead of the clock). Before the Themes view has ever been opened nothing has been seen, so only the
 * recent rule applies: a fresh install doesn't mark the whole catalogue New. Only the catalogue's designs are ever New:
 * a theme installed from a file, or a kit only an installed release has, is the person's own.
 *
 * No React and no store, so a test drives it. What has been seen is kept by design-seen.ts.
 */
import { packRevocation, type CatalogueFeatured, type RevokedRelease } from '@catalogue/catalogue-index';
import { compareDesigns, designRanks, type DesignRanks } from '@catalogue/design-priority';
import type { CatalogueThemeRank, ThemeCatalogueEntry } from '@catalogue/theme-catalogue';
import { designKey, type Design } from './design-gallery';

/** How the gallery orders its designs. */
export type DesignSort = 'featured' | 'newest' | 'name';

export const DESIGN_SORTS: readonly DesignSort[] = ['featured', 'newest', 'name'];

/** How long a design stays New after it first appeared, however often it has been seen. */
export const NEW_DESIGN_DAYS = 14;
const DAY = 24 * 60 * 60 * 1000;

/**
 * What the catalogue says of the designs it lists: what the gallery sorts and marks them by. Its featured designs' places,
 * its themes' places and its themes' ratings are the shared order's (DesignRanks).
 */
export interface DesignDiscovery extends DesignRanks {
  /** When a design first appeared, in milliseconds, by its key: its kit's date, else its theme's. */
  debuts: ReadonlyMap<string, number>;
  /**
   * When a theme first appeared, in milliseconds, by its ID, for a theme whose kits the index doesn't date at all: the
   * date of each of its kits. Where the index dates any kit of a theme, one it leaves out has no date (it may have come
   * after the theme did).
   */
  themeDebuts: ReadonlyMap<string, number>;
  /**
   * The designs the catalogue lists, by key: a kit one of its theme's releases on offer has, one it dates, or one it
   * features. A kit of an
   * installed theme that the catalogue doesn't list (a release of its own) takes no date of the catalogue's, and is
   * never New.
   */
  listed: ReadonlySet<string>;
  /**
   * The releases the catalogue has withdrawn: an installed one the gallery still shows (its preview says why) takes no
   * place or rating of the catalogue's (#5566), so a withdrawn release is never led with.
   */
  revoked: readonly RevokedRelease[];
}

const time = (iso: string | undefined): number | undefined => {
  if (iso === undefined) return undefined;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : undefined;
};

/**
 * The discovery details of the catalogue as it was read (ThemeCatalogueView's `themes` and `featured`, index order), or
 * none without one: the gallery then keeps the order its designs come in, and marks nothing New.
 */
export function designDiscovery(
  view:
    | {
        themes: readonly ThemeCatalogueEntry[];
        featured: readonly CatalogueFeatured[];
        ranked?: readonly CatalogueThemeRank[];
        revoked?: readonly RevokedRelease[];
      }
    | null
    | undefined
): DesignDiscovery {
  const debuts = new Map<string, number>();
  const themeDebuts = new Map<string, number>();
  const listed = new Set<string>();
  if (view) {
    const indexed = new Set(view.themes.map((t) => t.id));
    // A featured design is one the index verified its theme offers, in some release.
    for (const f of view.featured) if (indexed.has(f.theme)) listed.add(designKey(f.theme, f.kit));
    view.themes.forEach((t) => {
      for (const r of t.releases) for (const k of r.offers.siteKits) listed.add(designKey(t.id, k.id));
      for (const d of t.kitDebuts ?? []) listed.add(designKey(t.id, d.kit));
      const own = time(t.firstPublishedAt);
      if (own !== undefined && !t.kitDebuts?.length) themeDebuts.set(t.id, own);
      for (const d of t.kitDebuts ?? []) {
        const at = time(d.firstPublishedAt);
        if (at !== undefined) debuts.set(designKey(t.id, d.kit), at);
      }
    });
  }
  return { ...designRanks(view), debuts, themeDebuts, listed, revoked: view?.revoked ?? [] };
}

/**
 * When a design first appeared, in milliseconds: its kit's date, else its theme's when the index dates none of the theme's
 * kits; undefined when the catalogue doesn't say.
 */
export function designDebut(design: Design, discovery: DesignDiscovery): number | undefined {
  if (!discovery.listed.has(design.key)) return undefined;
  return discovery.debuts.get(design.key) ?? discovery.themeDebuts.get(design.theme.id);
}

/** Whether any of the designs has a date to sort by: the Newest order is offered only then. */
export function hasDesignDates(designs: readonly Design[], discovery: DesignDiscovery): boolean {
  return designs.some((d) => designDebut(d, discovery) !== undefined);
}

/**
 * The designs in `sort` order (above); `search` when they are what a search found, for the gallery to rank by how well
 * each matches next (rankGallery), keeping this order among those that match as well as each other. The sort is stable
 * over the order they come in, so a theme's kits keep theirs.
 */
export function sortDesigns(
  designs: readonly Design[],
  sort: DesignSort,
  discovery: DesignDiscovery,
  { search = false }: { search?: boolean } = {}
): Design[] {
  const at = new Map(designs.map((d, i) => [d.key, i]));
  // A withdrawn installed release is read by no theme ID ('' is never one), so it follows every design the catalogue ranks.
  const withdrawn = (d: Design) => d.theme.choice.kind === 'installed' && !!packRevocation(discovery.revoked, d.theme.choice.theme);
  const pairs = new Map(designs.map((d) => [d.key, { theme: withdrawn(d) ? '' : d.theme.id, kit: d.kit.id }]));
  const pair = (d: Design) => pairs.get(d.key)!;
  // Featured: the shared order (catalogue/design-priority.ts), then the rest as they come.
  const featured = (a: Design, b: Design) =>
    compareDesigns(discovery, pair(a), pair(b), { featured: !search }) || at.get(a.key)! - at.get(b.key)!;
  // Ties of an order chosen by hand: the featured and index order, as they always were, never a rating.
  const settled = (a: Design, b: Design) =>
    compareDesigns(discovery, pair(a), pair(b), { rated: false }) || at.get(a.key)! - at.get(b.key)!;
  const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
  const order =
    sort === 'newest'
      ? (a: Design, b: Design) => {
          const da = designDebut(a, discovery);
          const db = designDebut(b, discovery);
          if (da !== db) {
            if (da === undefined) return 1;
            if (db === undefined) return -1;
            return db - da;
          }
          return settled(a, b);
        }
      : sort === 'name'
        ? (a: Design, b: Design) => byName(a.kit.name, b.kit.name) || byName(a.theme.name, b.theme.name) || settled(a, b)
        : featured;
  return [...designs].sort(order);
}

/** The keys of the designs the catalogue lists: what the Themes view records as seen when it shows them. */
export function listedDesignKeys(designs: readonly Design[], discovery: DesignDiscovery): string[] {
  return designs.filter((d) => discovery.listed.has(d.key)).map((d) => d.key);
}

/**
 * The designs to mark New (above), by key: those the catalogue lists that weren't `seen` the last time the Themes view
 * was opened (`seen` null: it never has been), and those that first appeared within NEW_DESIGN_DAYS of `now`, or up to
 * a day after it (a clock behind the catalogue's).
 */
export function newDesignKeys(
  designs: readonly Design[],
  discovery: DesignDiscovery,
  seen: ReadonlySet<string> | null,
  now: number
): Set<string> {
  const keys = new Set<string>();
  for (const d of designs) {
    if (!discovery.listed.has(d.key)) continue;
    const debut = designDebut(d, discovery);
    // A day's grace for a clock behind the catalogue's; a date further ahead than that is no arrival.
    const recent = debut !== undefined && now - debut > -DAY && now - debut < NEW_DESIGN_DAYS * DAY;
    if (recent || (seen !== null && !seen.has(d.key))) keys.add(d.key);
  }
  return keys;
}

/**
 * Whether there are New designs the person hasn't seen in the Themes view yet: what a surface outside it (Welcome's
 * Themes entry) says, and stops saying once the view has shown them.
 */
export function hasUnseenDesigns(
  designs: readonly Design[],
  discovery: DesignDiscovery,
  seen: ReadonlySet<string> | null,
  now: number
): boolean {
  const fresh = newDesignKeys(designs, discovery, seen, now);
  return designs.some((d) => fresh.has(d.key) && !seen?.has(d.key));
}
