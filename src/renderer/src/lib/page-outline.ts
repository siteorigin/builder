/**
 * The outline the Pages list draws from the page order, and the moves it allows: pure, so they are tested apart from
 * the panel (panels/PagesPanel.tsx).
 */

/** Is `route` inside the section whose address is `parent`? The home page ("/") is no one's section. */
export const isInside = (route: string, parent: string) => parent !== '/' && route !== parent && route.startsWith(parent);

/** All the outline reads of a project: each page's address. */
export type Sited = { pages: Record<string, { route: string } | undefined> };
export type Place = { depth: number; parent?: string };
/**
 * The outline the page order draws: a page sits one step in under the page before it whose address contains its
 * own (/about/team/ under /about/), as long as the pages between them are inside that section too. A page whose
 * section is elsewhere in the order stays at the top level, so the outline never shows an order the site lacks.
 */
export function outline(st: Sited, order: string[]): Map<string, Place> {
  const place = new Map<string, Place>();
  const open: string[] = [];
  for (const id of order) {
    const route = st.pages[id]?.route ?? '';
    while (open.length && !isInside(route, st.pages[open[open.length - 1]]!.route)) open.pop();
    place.set(id, { depth: open.length, parent: open[open.length - 1] });
    if (route !== '/') open.push(id);
  }
  return place;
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
 * The order with `id` and its pages moved to before (or after) `target`, or null when that changes nothing or would
 * move any page in or out of a section: a move changes where a page is listed, never which section it is drawn in.
 * `into` is the one exception, for Move under: the page joins that section, and no other page changes.
 */
export function moved(st: Sited, order: string[], place: Map<string, Place>, id: string, target: string, after: boolean, into?: string): string[] | null {
  const block = blockOf(order, place, id);
  if (block.includes(target)) return null;
  const rest = order.filter((x) => !block.includes(x));
  rest.splice(rest.indexOf(target) + (after ? 1 : 0), 0, ...block);
  if (rest.every((x, k) => x === order[k])) return null;
  const next = outline(st, rest);
  for (const x of order) {
    if (x !== id && block.includes(x)) continue;
    const a = x === id && into ? { depth: (place.get(into)?.depth ?? 0) + 1, parent: into } : place.get(x);
    const b = next.get(x);
    if (a?.depth !== b?.depth || a?.parent !== b?.parent) return null;
  }
  return rest;
}

/**
 * Move up or down past the next page at its level (a section with its pages), or null at the end. A place where the
 * page would join a section it is not in is passed over: it goes on to the one beyond.
 */
export function stepped(st: Sited, order: string[], place: Map<string, Place>, id: string, by: -1 | 1): string[] | null {
  const d = place.get(id)?.depth ?? 0;
  const at = (x: string) => place.get(x)?.depth ?? 0;
  let k = order.indexOf(id);
  for (;;) {
    if (by < 0) {
      k--;
      while (k >= 0 && at(order[k]) > d) k--;
      if (k < 0 || at(order[k]) < d) return null;
      const o = moved(st, order, place, id, order[k], false);
      if (o) return o;
    } else {
      k += blockOf(order, place, order[k]).length;
      if (k >= order.length || at(order[k]) < d) return null;
      const next = blockOf(order, place, order[k]);
      const o = moved(st, order, place, id, next[next.length - 1], true);
      if (o) return o;
    }
  }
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
