/**
 * The outline the Pages list draws, and the moves it allows: pure, so they are tested apart from the panel
 * (panels/PagesPanel.tsx). A page is drawn under the page its address is inside (shared/page-tree.ts), whatever the
 * saved order holds between them; the saved order only says how siblings follow one another.
 */
import { pageRows } from '@shared/page-tree';
import type { PageDoc } from '@shared/types';

/** All the outline reads of a project: each page's address. */
export type Sited = { pages: Record<string, Pick<PageDoc, 'id' | 'route'>> };
export type Place = { depth: number; parent?: string };
/** The pages as Pages lists them, each followed by the pages inside it, and where each sits. */
export type Outline = { order: string[]; place: Map<string, Place> };

export function outline(st: Sited, saved: readonly string[]): Outline {
  const rows = pageRows(st.pages, saved);
  return { order: rows.map((r) => r.id), place: new Map(rows.map((r) => [r.id, { depth: r.depth, parent: r.parentId ?? undefined }])) };
}

/** A page and the pages drawn under it: they move together. */
export function blockOf(order: string[], place: Map<string, Place>, id: string): string[] {
  const i = order.indexOf(id);
  const d = place.get(id)?.depth ?? 0;
  let j = i + 1;
  while (j < order.length && (place.get(order[j])?.depth ?? 0) > d) j++;
  return order.slice(i, j);
}

/**
 * The listed order with `id` and its pages moved to before (or after) `target`, or null when that changes nothing or
 * is no place among its siblings: a move reorders a page among the pages beside it, and never changes which page it
 * is under, since that is its address. `order` and what this returns are listed orders (see `outline`).
 */
export function moved(st: Sited, order: string[], place: Map<string, Place>, id: string, target: string, after: boolean): string[] | null {
  const block = blockOf(order, place, id);
  if (block.includes(target)) return null;
  const rest = order.filter((x) => !block.includes(x));
  rest.splice(rest.indexOf(target) + (after ? 1 : 0), 0, ...block);
  if (rest.every((x, k) => x === order[k])) return null;
  // Anywhere else, the outline would draw the pages in another order than this one.
  return outline(st, rest).order.every((x, k) => x === rest[k]) ? rest : null;
}

/** Move up or down past the next of its siblings (with that page's own pages), or null at the end. */
export function stepped(st: Sited, order: string[], place: Map<string, Place>, id: string, by: -1 | 1): string[] | null {
  const parent = place.get(id)?.parent;
  const siblings = order.filter((x) => place.get(x)?.parent === parent);
  const next = siblings[siblings.indexOf(id) + by];
  if (!next) return null;
  if (by < 0) return moved(st, order, place, id, next, false);
  const block = blockOf(order, place, next);
  return moved(st, order, place, id, block[block.length - 1], true);
}

/** The pages `id` is drawn under, nearest first. */
export function ancestorsOf(place: Map<string, Place>, id: string): string[] {
  const out: string[] = [];
  for (let p = place.get(id)?.parent; p; p = place.get(p)?.parent) out.push(p);
  return out;
}

/** The order's pages that show: those drawn under no collapsed page. */
export function visiblePages(order: string[], place: Map<string, Place>, collapsed: ReadonlySet<string>): string[] {
  return order.filter((id) => !ancestorsOf(place, id).some((a) => collapsed.has(a)));
}

/**
 * Where a drop on `target` lands: after a collapsed page is after everything drawn under it, since none of that is
 * on screen to drop between.
 */
export function dropOn(order: string[], place: Map<string, Place>, collapsed: ReadonlySet<string>, target: string, after: boolean): string {
  if (!after || !collapsed.has(target)) return target;
  const block = blockOf(order, place, target);
  return block[block.length - 1];
}

/** The order menu's hint for a page that carries subpages when it moves: "with its subpage", "with its 3 subpages". */
export function movesWithHint(under: number): string | undefined {
  return under ? `with ${under === 1 ? 'its subpage' : `its ${under} subpages`}` : undefined;
}
