/**
 * Where pages sit in the site. A page's place comes from its address: it is inside the page whose address is the
 * nearest folder above its own, so "/lookbook/kitchens/" is inside "/lookbook/", and moving a page means giving it
 * an address in another folder. Home ("/") holds no pages: a page at "/about/" is at the top level. Nothing else
 * records the hierarchy, so a page's address and its place can never disagree.
 */
import { addressesLeft } from './published';
import { keptPublishedAddresses } from './collections';
import type { ProjectState, PublishedDoc } from './types';
import { addressKey } from './routes';

type PageLike = { id: string; route: string };

/** The folder above a route: "/lookbook/kitchens/" → "/lookbook/"; null for a top-level route or Home. */
export function routeFolder(route: string): string | null {
  const cut = route.lastIndexOf('/', route.length - 2);
  return cut > 0 ? route.slice(0, cut + 1) : null;
}

/** The last segment of a route: "/lookbook/kitchens/" → "kitchens"; "" for Home. */
export function routeLeaf(route: string): string {
  return route.slice(route.lastIndexOf('/', route.length - 2) + 1, -1);
}

/** Whether `route` is inside the folder `parent` (at any depth), compared as case-insensitive file systems do. */
export function routeWithin(route: string, parent: string): boolean {
  return parent !== '/' && route.length > parent.length && route.toLowerCase().startsWith(parent.toLowerCase());
}

/** Each page's parent page: the page at the nearest folder above its address, or null at the top level. */
export function pageParents(pages: Iterable<PageLike>): Map<string, string | null> {
  const list = [...pages];
  const byRoute = new Map(list.filter((p) => p.route !== '/').map((p) => [p.route.toLowerCase(), p.id]));
  const out = new Map<string, string | null>();
  for (const p of list) {
    let parent: string | null = null;
    for (let folder = routeFolder(p.route); folder && !parent; folder = routeFolder(folder))
      parent = byRoute.get(folder.toLowerCase()) ?? null;
    out.set(p.id, parent === p.id ? null : parent);
  }
  return out;
}

/** Where the section of the page `id` ends in `order`: past the pages listed straight after it inside it; -1 when it is not listed. */
export function sectionEnd(order: readonly string[], routeOf: (id: string) => string | undefined, id: string): number {
  let end = order.indexOf(id) + 1;
  const route = routeOf(id);
  if (!end || route === undefined) return -1;
  while (end < order.length && routeWithin(routeOf(order[end]) ?? '', route)) end++;
  return end;
}

/**
 * Where a new page at `route` is listed in `order` when no page is named for it to follow (#2693): at the end of the
 * section of the nearest page above its address, so the Pages list draws it inside that page and not apart from it.
 * -1, for last, when no page is above it or that page is not listed.
 */
export function newPageAt(pages: Iterable<PageLike>, order: readonly string[], route: string): number {
  const byRoute = new Map<string, string>();
  for (const p of pages) if (p.route !== '/') byRoute.set(p.route.toLowerCase(), p.id);
  let parent: string | undefined;
  for (let folder = routeFolder(route); folder && !parent; folder = routeFolder(folder)) parent = byRoute.get(folder.toLowerCase());
  if (!parent) return -1;
  const routes = new Map([...byRoute].map(([r, id]) => [id, r]));
  return sectionEnd(order, (id) => routes.get(id), parent);
}

/** One page in the Pages list: its depth below the top level and the page it is inside. */
export interface PageRow {
  id: string;
  depth: number;
  parentId: string | null;
}

/**
 * The pages in `order` as an outline: each page followed by the pages inside it, siblings keeping their order.
 * A page whose parent is not in `order` is shown at the top level.
 */
export function pageRows(pages: Record<string, PageLike>, order: readonly string[]): PageRow[] {
  const ids = order.filter((id) => Object.hasOwn(pages, id));
  const parents = pageParents(ids.map((id) => pages[id]));
  const children = new Map<string | null, string[]>();
  for (const id of ids) {
    const parent = parents.get(id) ?? null;
    const list = children.get(parent);
    if (list) list.push(id);
    else children.set(parent, [id]);
  }
  const rows: PageRow[] = [];
  const visit = (parentId: string | null, depth: number) => {
    for (const id of children.get(parentId) ?? []) {
      rows.push({ id, depth, parentId });
      visit(id, depth + 1);
    }
  };
  visit(null, 0);
  return rows;
}

/**
 * `order` as the Pages list draws it (#2716): each page followed straight away by the pages inside it, at any depth,
 * siblings keeping their order. An ID with no page (`routeOf` gives nothing) keeps its slot. Null when `order` already
 * is that, or lists a page twice, which validation reports and no order can mend.
 */
export function parentFirstOrder(order: readonly string[], routeOf: (id: string) => string | undefined): string[] | null {
  if (new Set(order).size !== order.length) return null;
  const pages: Record<string, PageLike> = Object.create(null);
  const ids: string[] = [];
  for (const id of order) {
    const route = routeOf(id);
    if (route === undefined) continue;
    pages[id] = { id, route };
    ids.push(id);
  }
  const rows = pageRows(pages, ids);
  let k = 0;
  const out = order.map((id) => (Object.hasOwn(pages, id) ? rows[k++].id : id));
  return out.every((id, i) => id === order[i]) ? null : out;
}

/** The pages inside `pageId`, at any depth: every page whose address is in its folder. */
export function pagesWithin(pages: Record<string, PageLike>, pageId: string): string[] {
  const page = pages[pageId];
  if (!page || page.route === '/') return [];
  return Object.values(pages)
    .filter((p) => p.id !== pageId && routeWithin(p.route, page.route))
    .map((p) => p.id);
}

/** A page's address before and after an edit. */
export type RouteMove = { pageId: string; from: string; to: string };

type MoveSite = {
  pages: Record<string, PageLike & { title: string; draft?: boolean }>;
  site: { homePageId: string; redirects?: unknown; droppedAddresses?: unknown };
  published?: PublishedDoc;
};

const quoteTitle = (p: { title: string }) => `“${p.title}”`;

/**
 * What giving `pageId` the address `to` (already normalized and valid) changes: the page moves, and the pages
 * inside it move with it, each keeping the rest of its address ("/lookbook/kitchens/" follows "/lookbook/" to
 * "/work/lookbook/kitchens/"). Returns why it cannot happen instead, naming the page and address in the way: an
 * address inside the page itself, too deep, or taken by a page that stays put. The page given the address may take
 * over an old address kept working for another page, as an address chosen on purpose always could; a page moved
 * along with it never takes one silently, though a draft may land on one, which it leaves working (#1363). Nothing
 * changes when the address is the one the page already has.
 */
export function planRouteMove(
  state: MoveSite,
  pageId: string,
  to: string,
  validate: (route: string) => string | null
): { moves: RouteMove[] } | { error: string } {
  const page = state.pages[pageId];
  if (!page || page.route === to) return { moves: [] };
  if (page.route === '/') return { moves: [{ pageId, from: page.route, to }] };
  if (routeWithin(to, page.route))
    return { error: `${quoteTitle(page)} cannot move inside itself. Choose an address outside ${page.route}.` };
  const branch = [page, ...pagesWithin(state.pages, pageId).map((id) => state.pages[id])];
  const inBranch = new Set(branch.map((p) => p.id));
  // Where each page of the branch is now: a bookmark to one of those addresses must keep reaching that page.
  const was = new Map(branch.map((p) => [p.route.toLowerCase(), p]));
  // With the addresses exports delivered for pages that have left them, which the site keeps working too (#1382), and
  // for posts, once there are collections to find them in (#1888).
  const left = (state as { collections?: unknown }).collections
    ? keptPublishedAddresses(state as unknown as ProjectState)
    : addressesLeft(state);
  const kept: unknown[] = [...(Array.isArray(state.site.redirects) ? state.site.redirects : []), ...left];
  const moves: RouteMove[] = [];
  for (const p of branch) {
    const next = p.id === pageId ? to : to + p.route.slice(page.route.length);
    if (p.id !== pageId) {
      const err = validate(next);
      if (err) return { error: `Moving ${quoteTitle(page)} would move ${quoteTitle(p)} to ${next}, which is not possible: ${err}` };
    }
    const other = Object.values(state.pages).find((q) => !inBranch.has(q.id) && q.route.toLowerCase() === next.toLowerCase());
    if (other)
      return {
        error:
          p.id === pageId
            ? `Another page already uses ${next}.`
            : `Moving ${quoteTitle(page)} would move ${quoteTitle(p)} to ${next}, which ${quoteTitle(other)} already uses.`
      };
    const before = was.get(next.toLowerCase());
    if (before && before.id !== p.id)
      return {
        error: `Moving ${quoteTitle(page)} would move ${quoteTitle(p)} to ${next}, the address ${quoteTitle(before)} has now, so links to ${quoteTitle(before)} would open ${quoteTitle(p)}.`
      };
    if (p.id !== pageId) {
      const old = kept.find(
        (r): r is { from: string; pageId?: unknown; entryId?: unknown; assetId?: unknown; to?: unknown } =>
          typeof (r as { from?: unknown })?.from === 'string' && addressKey((r as { from: string }).from) === addressKey(next)
      );
      if (old && old.pageId !== p.id && !(p.draft === true && p.id !== state.site.homePageId)) {
        const owner = typeof old.pageId === 'string' && Object.hasOwn(state.pages, old.pageId) ? state.pages[old.pageId] : undefined;
        return {
          error: `Moving ${quoteTitle(page)} would move ${quoteTitle(p)} to ${next}, an old address kept working for ${owner ? quoteTitle(owner) : typeof old.entryId === 'string' ? 'a collection entry' : typeof old.assetId === 'string' ? 'a document in Assets' : typeof old.to === 'string' ? `visitors going to ${old.to}` : 'another page'}.`
        };
      }
    }
    if (next !== p.route) moves.push({ pageId: p.id, from: p.route, to: next });
  }
  return { moves };
}
