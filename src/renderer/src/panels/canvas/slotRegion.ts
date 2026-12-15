/**
 * A component's slot marked on the page (#6066): which slots show, what is measured for one, and the box that
 * makes.
 */
import { scopeForWidth } from '@shared/styles';
import { treeFor } from '@shared/model';
import { sameSlotTarget, type SlotTarget } from '@shared/slot-target';
import { gapLine } from '../../lib/reorder';
import type { ElementRef, OwnerRef, ProjectState } from '@shared/types';
import { ownVisibility } from '@shared/layers';
import type { Rect } from '../../store';

/** The most layers of a slot measured for its region (#6066), its last always among them: what a page's limit on marks
 *  always leaves room for, two slots at once. */
const SLOT_REGION_MAX = 24;
/** What a slot's region is measured under among the page's marks: the slot, then each layer's index in it, or `empty`. */
export const slotRegionKey = (t: SlotTarget) => `slot-region\u0000${t.owner.kind}:${t.owner.id}\u0000${t.parentId}\u0000${t.slot}\u0000`;

/**
 * The slots whose regions the page shows (#6066): the one picked in Layers for Insert, while nothing is selected, and
 * the one whose row the pointer is over, when that is another (so comparing two never hides where things go now). Only
 * while editing the page or layout itself, not a component everywhere.
 */
export function shownSlotsOf(
  hover: SlotTarget | null,
  picked: SlotTarget | null,
  selection: ElementRef | null,
  mode: string,
  defining: boolean
): { picked: SlotTarget | null; hover: SlotTarget | null } {
  if (mode !== 'edit' || defining) return { picked: null, hover: null };
  const on = selection ? null : picked;
  return { picked: on, hover: hover && !sameSlotTarget(hover, on) ? hover : null };
}

/** The indexes of a slot's layers measured for its region: all of them, or the first ones and always the last. */
export const regionIndexes = (count: number, end: number): number[] =>
  count <= SLOT_REGION_MAX
    ? Array.from({ length: count }, (_, i) => i)
    : [...Array.from({ length: SLOT_REGION_MAX - 1 }, (_, i) => i), ...(end >= SLOT_REGION_MAX - 1 ? [end] : [])];

/** The last of a slot's layers the page shows at this screen size: the next thing goes after it on the page, though it
 *  goes after any hidden here in the slot. -1 when none shows. */
export function shownEnd(state: ProjectState, owner: OwnerRef, ids: readonly string[], viewport: number): number {
  const size = scopeForWidth(viewport);
  for (let i = ids.length - 1; i >= 0; i--) {
    const n = treeFor(state, owner)?.nodes[ids[i]];
    if (n && !ownVisibility(state, n).hiddenAt.includes(size)) return i;
  }
  return -1;
}

/**
 * A slot's region as the page measured it (#6066): round every layer it holds that shows, or its placeholder while it is
 * empty (at least 48 page pixels tall, as a collapsed column's is not), and where the next thing put in it goes: the
 * line after its last layer, only when that layer shows (a slot longer than is measured is otherwise ended wrongly).
 * Null until the page has measured it.
 */
export function slotRegionOf(t: SlotTarget, end: number, marks: Record<string, Rect>): { box: Rect; line: Rect | null } | null {
  const key = slotRegionKey(t);
  const empty = marks[`${key}empty`];
  if (empty) return { box: { ...empty, height: Math.max(empty.height, 48) }, line: null };
  const found = Object.entries(marks)
    .flatMap(([k, r]) => (k.startsWith(key) && (r.width > 0 || r.height > 0) ? [[Number(k.slice(key.length)), r] as const] : []))
    .sort((a, b) => a[0] - b[0]);
  const boxes = found.map(([, r]) => r);
  if (!boxes.length) return null;
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const box = { x, y, width: Math.max(...boxes.map((b) => b.x + b.width)) - x, height: Math.max(...boxes.map((b) => b.y + b.height)) - y };
  // The line only after the last layer shown here, once measured: never after one that only happens to be measured last.
  return { box, line: found[found.length - 1][0] === end ? gapLine(boxes, boxes.length) : null };
}
