/**
 * The outline the Pages list draws, and the moves it allows: pure, so they are tested apart from the panel
 * (panels/PagesPanel.tsx). A page is drawn under the page its address is inside (shared/page-tree.ts), whatever the
 * saved order holds between them; the saved order only says how siblings follow one another.
 */
import { pageRows, parentFirstOrder } from '@shared/page-tree';
import type { PageDoc } from '@shared/types';

/** All the outline reads of a project: each page's address. */
export type Sited = { pages: Record<string, Pick<PageDoc, 'id' | 'route'>> };
export type Place = { depth: number; parent?: string };
/** The pages as Pages lists them, each followed by the pages inside it, and where each sits. */
export type Outline = { order: string[]; place: Map<string, Place> };

/**
 * A folder row (#5315): pages beside one another whose addresses share a folder with no page at it (two or more
 * "/services/…/" pages with no "/services/" page) are drawn under it, so a large site's nested addresses fold away
 * together. It is the list's alone: no page, nothing saved, and its ID never reaches the project.
 */
const FOLDER = 'folder:';
export const isFolder = (id: string) => id.startsWith(FOLDER);
/** The pages of a listed order, without its folder rows. */
export const pagesOf = (order: readonly string[]) => order.filter((id) => !isFolder(id));

/** What a folder row shows: its address as its first page writes it ("/services/"). */
export function folderLabel(st: Sited, order: readonly string[], place: Map<string, Place>, id: string): string {
  const first = order.find((x) => place.get(x)?.parent === id);
  const route = first ? st.pages[first]?.route : undefined;
  const key = id.slice(FOLDER.length);
  return route ? route.slice(0, key.length) : key;
}

export function outline(st: Sited, saved: readonly string[]): Outline {
  const rows = pageRows(st.pages, saved);
  const kids = new Map<string | null, string[]>();
  for (const r of rows) {
    const list = kids.get(r.parentId);
    if (list) list.push(r.id);
    else kids.set(r.parentId, [r.id]);
  }
  const order: string[] = [];
  const place = new Map<string, Place>();
  const visit = (parentId: string | null, depth: number, parent?: string) => {
    const list = kids.get(parentId) ?? [];
    const above = parentId ? st.pages[parentId].route : '/';
    // The folder just inside the parent's address each page's address goes on through, when there is one: the page
    // at it would be their parent, so there is none.
    const folderOf = (id: string) => {
      const rest = st.pages[id].route.slice(above.length).split('/').filter(Boolean);
      return rest.length > 1 ? `${FOLDER}${above}${rest[0]}/`.toLowerCase() : null;
    };
    const members = new Map<string, string[]>();
    for (const id of list) {
      const f = folderOf(id);
      if (!f) continue;
      const list = members.get(f);
      if (list) list.push(id);
      else members.set(f, [id]);
    }
    const drawn = new Set<string>();
    for (const id of list) {
      const f = folderOf(id);
      const group = f ? members.get(f)! : [];
      if (!f || group.length < 2) {
        order.push(id);
        place.set(id, { depth, parent });
        visit(id, depth + 1, id);
        continue;
      }
      // Drawn where its first page is listed, with all of its pages under it in their order.
      if (drawn.has(f)) continue;
      drawn.add(f);
      order.push(f);
      place.set(f, { depth, parent });
      for (const m of group) {
        order.push(m);
        place.set(m, { depth: depth + 1, parent: f });
        visit(m, depth + 2, m);
      }
    }
  };
  visit(null, 0);
  return { order, place };
}

/** How many saved orders a move tries before it saves the listed order. */
export const MOVE_TRIES = 200;

/**
 * The saved order for a move whose listed order is `next` (#5315). Folder rows draw pages together that the saved
 * order may hold apart, so as few pages as can be change places: first the page moved and the siblings it went past,
 * each with what is drawn under it, taking one another's slots in their new order; else the fewest of the moved
 * row's own pages, at the nearest place in the saved order that draws the move. Every other page keeps its slot, so a header
 * menu that follows page order keeps its order. Each is saved as the project saves an order, subpages straight after
 * their page. Without folder rows, or where neither draws `next`, the listed order is saved, as it always was.
 */
export function savedOrderFor(
  st: Sited,
  saved: readonly string[],
  order: string[],
  place: Map<string, Place>,
  id: string,
  next: string[]
): string[] {
  const listed = pagesOf(next);
  if (!order.some(isFolder)) return listed;
  const draws = (o: string[]) => {
    const as = parentFirstOrder(o, (x) => st.pages[x]?.route) ?? o;
    const drawn = outline(st, as).order;
    return drawn.length === next.length && drawn.every((x, j) => x === next[j]) ? as : null;
  };
  const known = saved.filter((x) => Object.hasOwn(st.pages, x));
  const parent = place.get(id)?.parent;
  const was = order.filter((x) => place.get(x)?.parent === parent);
  const now = next.filter((x) => place.get(x)?.parent === parent);
  const before = (list: string[], x: string) => list.indexOf(x) < list.indexOf(id);
  const passed = was.filter((x) => x !== id && before(was, x) !== before(now, x));
  const moving = new Set([id, ...passed].flatMap((x) => pagesOf(blockOf(order, place, x))));
  const into = listed.filter((x) => moving.has(x));
  let k = 0;
  const swapped = draws(known.map((x) => (moving.has(x) ? into[k++] : x)));
  if (swapped) return swapped;
  // The fewest of the block's pages, in saved order, that draw it where it goes: a folder is drawn where its first page
  // is, and a page's subpages follow it however they are saved.
  // The search stops after a fixed number of tries, so a move on a large site stays as quick as a click (#5315); past
  // it, the listed order is saved.
  const own = new Set(pagesOf(blockOf(order, place, id)));
  const block = known.filter((x) => own.has(x));
  const from = known.indexOf(block[0]);
  let tries = MOVE_TRIES;
  search: for (let n = 1; n <= block.length; n++) {
    const go = new Set(block.slice(0, n));
    const rest = known.filter((x) => !go.has(x));
    const at = Array.from({ length: rest.length + 1 }, (_, j) => j).sort((x, y) => Math.abs(x - from) - Math.abs(y - from));
    for (const j of at) {
      if (tries-- <= 0) break search;
      const alone = draws([...rest.slice(0, j), ...go, ...rest.slice(j)]);
      if (alone) return alone;
    }
  }
  // Then the whole row, put right after the pages of the sibling now above it or right before those of the one below:
  // every other page still keeps its order.
  const rest = known.filter((x) => !own.has(x));
  const here = now.indexOf(id);
  const pagesAt = (x: string | undefined) => (x === undefined ? [] : pagesOf(blockOf(order, place, x)));
  const above = pagesAt(now[here - 1]).map((x) => rest.indexOf(x));
  const below = pagesAt(now[here + 1]).map((x) => rest.indexOf(x));
  for (const j of [above.length ? Math.max(...above) + 1 : -1, below.length ? Math.min(...below) : -1]) {
    if (j < 0) continue;
    const whole = draws([...rest.slice(0, j), ...block, ...rest.slice(j)]);
    if (whole) return whole;
  }
  return listed;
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
