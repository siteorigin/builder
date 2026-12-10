import { listItemImage, listRowTitle } from '@shared/fields';
import { effectiveItem } from '@shared/page-teasers';
import { placedItemIndex } from '@engine/install';
import { treeFor } from '@shared/model';
import { shownUnder } from '@engine/tree';
import type { ListItem, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';

// What a repeatable list says about its limits and about an item that was just moved. Plain functions, so the
// wording and the focus rule are tested without a renderer.

/** The count shown beside a list's label: with a maximum it reads "3 of 8", otherwise just the count. */
export function countText(count: number, max?: number): string {
  return max === undefined ? String(count) : `${count} of ${max}`;
}

/** The count as a screen reader hears it. Without a maximum it keeps the earlier wording ("3 items", "1 card"). */
export function countLabel(count: number, itemLabel: string, max?: number): string {
  if (max !== undefined) return `${count} of ${max} ${max === 1 ? itemLabel.toLowerCase() : 'items'}`;
  return `${count} ${count === 1 ? itemLabel.toLowerCase() : 'items'}`;
}

/**
 * A menu's count of the links at its top level, shown before its whole count when it limits them apart (#1931): "4 of 10
 * top level", or as a screen reader hears it, "4 of 10 at the top level". The whole count after it says it is the whole
 * ("5 of 40 in all", menuCountText), so neither number is left without a word.
 */
export function topLevelCountText(count: number, max: number): string {
  return `${count} of ${max} top level`;
}
/** The visible counts of a menu that limits its top level apart: "4 of 10 top level, 5 of 40 in all". */
export function menuCountText(topLevel: number, maxTopLevel: number, count: number, max?: number): string {
  return `${topLevelCountText(topLevel, maxTopLevel)}, ${countText(count, max)} in all`;
}
export function topLevelCountLabel(count: number, max: number): string {
  return `${count} of ${max} at the top level`;
}

/**
 * Why Add does nothing in a menu whose top level is full, or null while it has room there. With room in its submenus
 * (`underRoom`), a link can still be added under one at the top level with that link's own Add button.
 */
export function topLevelFullNote(topLevel: number, maxTopLevel: number | undefined, itemLabel: string, underRoom: boolean): string | null {
  if (maxTopLevel === undefined || topLevel < maxTopLevel) return null;
  const what = itemLabel.toLowerCase();
  const most = `${maxTopLevel} ${maxTopLevel === 1 ? what : 'items'}`;
  return underRoom
    ? `The top level holds at most ${most}. Add a ${what} under one of them with its + button, or remove one from the top level.`
    : `Limit reached: the top level holds at most ${most}. Remove one to add another.`;
}

const items = (n: number, itemLabel: string) => `${n} ${n === 1 ? itemLabel.toLowerCase() : 'items'}`;

const fixedSize = (count: number, itemLabel: string, min?: number, max?: number) =>
  min !== undefined && max !== undefined && min === max && count === min;

/** Why Add does nothing, or null while the list has room (or no maximum). */
export function addLimitNote(count: number, itemLabel: string, max?: number, min?: number): string | null {
  if (fixedSize(count, itemLabel, min, max)) return `This list is fixed at ${items(count, itemLabel)}, so items can't be added or removed.`;
  return max !== undefined && count >= max
    ? `Limit reached: this list holds at most ${items(max, itemLabel)}. Remove one to add another.`
    : null;
}

/** Why Remove does nothing, or null while the list is above its minimum (or has none). */
export function removeLimitNote(count: number, itemLabel: string, min?: number, max?: number): string | null {
  if (fixedSize(count, itemLabel, min, max)) return addLimitNote(count, itemLabel, max, min);
  // A minimum of none (0) is no limit: an empty list has nothing to remove, and nothing to explain.
  return min !== undefined && min > 0 && count <= min
    ? `This list needs at least ${items(min, itemLabel)}, so nothing can be removed. Add one first.`
    : null;
}

export type MoveDirection = 'up' | 'down';

/**
 * Where focus goes after an item moved. It stays on the button that was used while that button still works (`again`:
 * where the item would go next that way, moveStep). When the move put the item at the end it was heading for, the
 * button is now disabled and would drop focus to the page, so focus goes to the item's own disclosure instead.
 */
export function moveFocusTarget(direction: MoveDirection, again: number | null): 'up' | 'down' | 'head' {
  return again === null ? 'head' : direction;
}

/**
 * What a screen reader hears after a move: the item and its new place in the list, and the rows that went with it (a
 * menu link's submenu, `under` of them, each an `itemLabel`).
 */
export function moveAnnouncement(title: string, newIndex: number, count: number, under = 0, itemLabel = 'Item'): string {
  const went = under ? `, with the ${under === 1 ? itemLabel.toLowerCase() : `${under} ${itemLabel.toLowerCase()}s`} under it` : '';
  return `${title} moved to position ${newIndex + 1} of ${count}${went}`;
}

// ---------------------------------------------------------------------------
// Moving a row of a menu that groups links (#4084)
// ---------------------------------------------------------------------------

/**
 * The rows that move with each row, by index (`start` is the row itself, `end` is past the last): in a menu that groups
 * links (`groups`), a link shown at the top level takes every link shown under it, as Pages moves a page with its
 * subpages and following the page order moves a link with its submenu. A link in a submenu, and each row of any other
 * list, moves alone.
 */
export function moveRuns(items: ReadonlyArray<unknown>, groups: boolean): Array<{ start: number; end: number }> {
  const under = groups ? shownUnder(items) : items.map(() => false);
  return items.map((_, i) => {
    let end = i + 1;
    if (!under[i]) while (end < items.length && under[end]) end++;
    return { start: i, end };
  });
}

/**
 * Where row `i` lands moving one place up or down, or null at that end of the list. A top-level link of a menu that
 * groups links passes the whole top-level link beside it, with that link's submenu; a submenu link moves one row, into
 * or out of a submenu as the rows around it say.
 */
export function moveStep(items: ReadonlyArray<unknown>, groups: boolean, i: number, direction: MoveDirection): number | null {
  return moveSteps(items, groups)[i]?.[direction] ?? null;
}

/** moveStep for every row at once, as the list's move buttons offer them. */
export function moveSteps(items: ReadonlyArray<unknown>, groups: boolean): Array<Record<MoveDirection, number | null>> {
  const under = groups ? shownUnder(items) : items.map(() => false);
  const runs = moveRuns(items, groups);
  // The top-level link each row is in (itself, for one): a top-level link moving up lands where the one above starts.
  const head: number[] = [];
  items.forEach((_, i) => head.push(under[i] ? head[i - 1] : i));
  return items.map((_, i) => {
    const alone = !groups || under[i];
    const { end } = runs[i];
    return {
      up: i === 0 ? null : alone ? i - 1 : head[i - 1],
      // Below the next top-level link and its submenu.
      down: end >= items.length ? null : alone ? i + 1 : i + (runs[end].end - end)
    };
  });
}

/**
 * Where a held row lands, dropped before the row at `at` (items.length: at the end): `at` is where the line shows,
 * `index` is the row's new place. A link that takes a submenu along (moveRuns) lands only between two top-level links'
 * groups, so it never splits another link's submenu: dropped inside one, at its nearer edge. Null for no move.
 */
export function dropSlot(items: ReadonlyArray<unknown>, groups: boolean, from: number, at: number): { at: number; index: number } | null {
  const runs = moveRuns(items, groups);
  const run = runs[from];
  if (!run || at < 0 || at > items.length) return null;
  const under = groups ? shownUnder(items) : items.map(() => false);
  // A row of a flat list, and a submenu link, goes anywhere, as before.
  if (groups && !under[from]) {
    const edge = (b: number) => b === items.length || !under[b];
    if (!edge(at)) {
      let before = at;
      while (!edge(before)) before--;
      let after = at;
      while (!edge(after)) after++;
      at = at - before < after - at ? before : after;
    }
  }
  if (at >= run.start && at <= run.end) return null;
  return { at, index: at > run.start ? at - (run.end - run.start) : at };
}

/**
 * Moving row `i` (with the rows that go with it, moveRuns) so it lands at `index`: the row, the rows that go with it,
 * and the rows whose "show under the link above" switch goes off so they stay at the top level. A menu's first link
 * shows at the top level even when that switch is on; once a move puts a link above it, or takes it below another, it
 * would join that link's submenu. Null when nothing moves.
 */
export function planRowMove(
  items: ReadonlyArray<ListItem>,
  groups: boolean,
  i: number,
  index: number
): { itemId: string; index: number; with: string[]; top: string[] } | null {
  const run = moveRuns(items, groups)[i];
  const size = run ? run.end - run.start : 0;
  if (!run || index === i || index < 0 || index > items.length - size) return null;
  const rows = items.slice(run.start, run.end);
  const rest = items.filter((_, k) => k < run.start || k >= run.end);
  const next = [...rest.slice(0, index), ...rows, ...rest.slice(index)];
  if (!groups) return { itemId: items[i].id, index, with: [], top: [] };
  // Rows that move together are named by ID: rows without one, or sharing one, can't be told apart (a project
  // diagnostic reports them), so nothing moves.
  const ids = new Set(items.map((it) => it?.id));
  if (ids.size !== items.length || [...ids].some((id) => typeof id !== 'string' || !id)) return null;
  const was = shownUnder(items);
  const now = shownUnder(next);
  // A top-level link lands only between two top-level links' groups: never inside a submenu, which would split it.
  const after = index + size;
  if (!was[i] && after < next.length && was[items.indexOf(next[after])]) return null;
  const top = next.filter((it, k) => now[k] && !was[items.indexOf(it)]).map((it) => it.id);
  return { itemId: items[i].id, index, with: rows.slice(1).map((r) => r.id), top };
}

/**
 * The single-row moves (each a row and the place it lands) that move `rows` (in order, as one run) so the first lands
 * at `index`, in the list whose rows are `order` now: moving up the first row goes first, moving down the last, so each
 * move finds the rows it has not moved yet where they were.
 */
export function runMoves(
  order: ReadonlyArray<string>,
  rows: ReadonlyArray<string>,
  index: number
): Array<{ itemId: string; index: number }> {
  const steps = rows.map((itemId, k) => ({ itemId, index: index + k }));
  const from = order.indexOf(rows[0]);
  return from >= 0 && index > from ? steps.reverse() : steps;
}

/**
 * A list move as the engine's operations, in one step, for a list whose rows are `order` (by ID) now: a menu link with
 * the links under it (`with`) goes as a whole (#4084). Rows that would otherwise join a submenu (`top`) have their `sub`
 * switch turned off first, while the first of them is still first; then each row goes to its place (runMoves), so no
 * operation in between shows more links at the top level than the menu does before and after.
 */
export function moveOperations(
  owner: OwnerRef,
  nodeId: string,
  prop: string,
  order: ReadonlyArray<string>,
  move: { itemId: string; index: number; with?: readonly string[]; top?: readonly string[] }
): EditOperation[] {
  return [
    ...(move.top ?? []).map((itemId): EditOperation => ({
      type: 'instance.setProp',
      owner,
      nodeId,
      prop,
      itemId,
      field: 'sub',
      value: false
    })),
    ...runMoves(order, [move.itemId, ...(move.with ?? [])], move.index).map((m): EditOperation => ({
      type: 'instance.listMove',
      owner,
      nodeId,
      prop,
      itemId: m.itemId,
      index: m.index
    }))
  ];
}

// ---------------------------------------------------------------------------
// History and Undo wording
// ---------------------------------------------------------------------------

/** The kinds of list edit that get their own wording (a pick and a repair carry their own label). */
export type ListEdit =
  | { kind: 'insert'; item?: Record<string, unknown> }
  | { kind: 'remove'; itemId: string }
  | { kind: 'move'; itemId: string; index: number; /** The rows under it that went with it (a menu link's submenu). */ with?: string[] }
  | { kind: 'field'; itemId: string; field: string }
  /** One field emptied, its part (`name`) deleted from the page (lib/part-delete). */
  | { kind: 'clear'; itemId: string; field: string; name: string };

const TITLE_MAX = 32;

/** A row's name for a History line: its title in quotes, cut at a word-ish length. */
function quoted(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return `“${t.length > TITLE_MAX ? `${t.slice(0, TITLE_MAX - 1).trimEnd()}…` : t}”`;
}

/**
 * The History and Undo wording for one list edit, read from the project as it is before the edit lands (so a removed
 * row can still be named): what was done, to which row (by its title, else its place, "card 2"), in which list, and
 * where the list is, the section and the page it is on. `everywhere` is the edit made on a design for every
 * placement, which names the design it was made in, not a page. Falls back to `fallback` when the row or list can't be found.
 */
export function listEditLabel(
  state: ProjectState,
  owner: OwnerRef,
  nodeId: string,
  prop: string,
  op: ListEdit,
  fallback: string,
  everywhere = false
): string {
  const node = treeFor(state, owner)?.nodes[nodeId];
  if (node?.kind !== 'instance') return fallback;
  const def = state.components[node.definitionId];
  const schema = def?.properties[prop];
  if (schema?.type !== 'list') return fallback;
  const items = (Array.isArray(node.props[prop]) ? node.props[prop] : schema.default) as ListItem[];
  const nameAt = (i: number) => {
    const eff = effectiveItem(state, schema, items[i]);
    return quoted(listRowTitle(schema, eff, i, listItemImage(schema, eff, state.assets.assets)?.name));
  };
  const noun = schema.itemLabel.toLowerCase();
  const at = op.kind === 'insert' ? -1 : placedItemIndex(items, owner, nodeId, op.itemId);
  if (op.kind !== 'insert' && at < 0) return fallback;
  const list = schema.label;
  let what: string;
  switch (op.kind) {
    case 'insert': {
      // A card made for a page is named by it; a blank one by its place.
      const own = op.item ? effectiveItem(state, schema, { id: '', ...op.item } as ListItem) : undefined;
      const t = schema.titleField && own ? own[schema.titleField] : undefined;
      what = `Add ${typeof t === 'string' && t.trim() ? quoted(t) : `${noun} ${items.length + 1}`} to ${list}`;
      break;
    }
    case 'remove':
      what = `Remove ${nameAt(at)} from ${list}`;
      break;
    case 'move': {
      const to = Math.min(op.index, items.length - 1);
      // A menu link moved with its submenu says so: "Move “Services” and the link under it".
      const n = op.with?.length ?? 0;
      const moved = n ? `${nameAt(at)} and the ${n === 1 ? noun : `${n} ${noun}s`} under it` : nameAt(at);
      what = to === at ? `Move ${moved} in ${list}` : `Move ${moved} from ${at + 1} to ${to + 1} in ${list}`;
      break;
    }
    case 'field':
    case 'clear':
      what = `${op.kind === 'clear' ? `Delete ${op.name}` : `Edit ${schema.fields[op.field]?.label ?? op.field}`} of ${nameAt(at)} in ${list}`;
      break;
  }
  // Made on a design for every placement: the design it was made in (the one being edited, or the placed one's own).
  if (everywhere) return `${what} in the ${(owner.kind === 'component' ? state.components[owner.id]?.name : undefined) ?? def.name} design`;
  const section = def.name;
  const page =
    owner.kind === 'page' && Object.hasOwn(state.pages, owner.id)
      ? state.pages[owner.id].title
      : owner.kind === 'shell'
        ? `the ${owner.id}`
        : '';
  const where = [section, page && `on ${page}`].filter(Boolean).join(' ');
  return where && where !== list ? `${what} (${where})` : what;
}
