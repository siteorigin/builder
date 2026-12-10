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
  for (const r of rows) kids.set(r.parentId, [...(kids.get(r.parentId) ?? []), r.id]);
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
      if (f) members.set(f, [...(members.get(f) ?? []), id]);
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

/**
 * The saved order for a move whose listed order is `next` (#5315). Folder rows draw pages together that the saved
 * order may hold apart, so the pages that move are taken out of the saved order and put back just before the first
 * page listed after them, leaving every other page in its slot (a header menu that follows page order keeps its
 * order). Without folder rows, or where that would not draw `next`, the listed order is saved, as it always was.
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
  const block = blockOf(order, place, id);
  const moving = new Set(pagesOf(block));
  const known = saved.filter((x) => Object.hasOwn(st.pages, x));
  const rest = known.filter((x) => !moving.has(x));
  const parent = place.get(id)?.parent;
  const siblings = next.filter((x) => place.get(x)?.parent === parent);
  const slots = (x: string | undefined) =>
    x
      ? pagesOf(blockOf(order, place, x))
          .map((p) => rest.indexOf(p))
          .filter((k) => k >= 0)
      : [];
  const after = slots(siblings[siblings.indexOf(id) + 1]);
  const before = slots(siblings[siblings.indexOf(id) - 1]);
  // Just before the sibling now after it, or else just after the one now before it.
  for (const at of [after.length ? Math.min(...after) : -1, before.length ? Math.max(...before) + 1 : -1]) {
    if (at < 0) continue;
    const out = [...rest.slice(0, at), ...known.filter((x) => moving.has(x)), ...rest.slice(at)];
    const drawn = outline(st, out).order;
    if (drawn.length === next.length && drawn.every((x, k) => x === next[k])) return out;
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
