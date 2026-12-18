/**
 * A tile dragged out of the Insert panel onto the canvas or into Layers (#4655). The panel notices the drag; the canvas,
 * which can measure the page, runs it: it shows where it would land on the page and inserts it there on release. Over
 * Layers' tree it asks Layers instead, which names the exact place in the tree (a gap between rows, or the inside of a
 * container or slot), checked by the same rules as a drop on the page.
 */
import type { InsertSpec } from '@shared/insert-search';
import type { InsertAt, InsertRole } from '@shared/insert-at';
import type { PlaceCheck } from './insert-drop';
import type { ProjectSnapshot } from '@shared/api';

/** What is being dragged: what it inserts, and its name ("Gallery", "Centered hero (Dark)"). */
export interface InsertDrag {
  spec: InsertSpec;
  name: string;
  /** The tile pressed, which keeps focus through the drag (see claimForInsert). */
  tile?: unknown;
  /**
   * A component from the personal library, dragged from its Components card (#6828): not in the project until it is
   * dropped, so the drag places it by its role alone and the drop hands the place to `drop`, which imports and places it
   * as one change. `spec` is then unused.
   */
  saved?: { role: InsertRole; drop: (at: InsertAt, planned: ProjectSnapshot) => void };
}

/** Where the drag is in the window, and the pointer that is dragging it. */
type At = { x: number; y: number; pointerId: number };
type Begin = (drag: InsertDrag, at: At) => boolean;
let begin: Begin | null = null;

/** The canvas takes drags from Insert while it is on screen. */
export function setInsertDropTarget(fn: Begin | null) {
  begin = fn;
}

/** Hand a drag to the canvas, from the pointer's place in the window. False when the canvas cannot take one now
 *  (Preview, a component edited everywhere, no page showing): the press stays a click. */
export function beginInsertDrag(drag: InsertDrag, at: At): boolean {
  return begin ? begin(drag, at) : false;
}

/** The drag as the tree sees it: its name, and the check of a place in the project it was planned on. */
export interface TreeInsertDrag {
  name: string;
  /** The owner the drag places in (the page, or the layout being edited): the only tree it can go in. */
  owner: InsertAt['owner'];
  /** How it is placed: among the page's sections (or in an empty slot), or as an element. */
  role: InsertRole;
  /** Whether a place takes it, by the canvas's own rules (see insertDestination's `place`). */
  place: (at: InsertAt) => PlaceCheck;
  /** Its CSS order (see incomingOrder): where among a flex or grid container's items the page shows it. */
  own: number | null;
  /** Aim again where the pointer is now (a branch opened under it, say). */
  refresh: () => void;
}

/** Where a release over the tree puts it: the place, or why it can't go there; `label` says which, for the drag. */
export interface TreeInsertAim {
  at: InsertAt | null;
  refused: string | null;
  label: string;
}

/** Layers, while it shows its tree: where a drag at a point in the window lands in it (null: the point is not over a
 *  row of it), and the end of the drag, which clears what it shows. */
export interface InsertTreeTarget {
  aim: (point: { x: number; y: number }, drag: TreeInsertDrag) => TreeInsertAim | null;
  clear: () => void;
}
let tree: InsertTreeTarget | null = null;

/** Layers takes drags from Insert while it is mounted; it lets go of only its own registration. */
export function setInsertTreeTarget(t: InsertTreeTarget | null, was?: InsertTreeTarget) {
  if (t || !was || tree === was) tree = t;
}

/** The tree that takes drags from Insert, if Layers is mounted. */
export const insertTreeTarget = (): InsertTreeTarget | null => tree;

/** The Insert drag running now, from its start until it is dropped or cancelled (the canvas sets it). The Layers rail
 *  button opens Layers when the drag is held over it. */
let active = false;
export const setInsertDragging = (on: boolean) => {
  active = on;
};
export const insertDragging = (): boolean => active;

/** How far, in pixels, a pressed tile or card moves before it is dragged rather than clicked. */
export const DRAG_START = 5;

/**
 * Watch a press for a drag: once the pointer that pressed moves DRAG_START pixels, `start` is asked to begin one from
 * where it is now (beginInsertDrag, say), and the watch ends. Releasing first, cancelling, or the window losing focus
 * ends it too: the press stays a click. Only the primary button of a mouse or pen starts one.
 */
export function watchPress(
  e: { button: number; isPrimary: boolean; pointerType: string; clientX: number; clientY: number; pointerId: number },
  start: (at: At) => void
): void {
  if (e.button !== 0 || !e.isPrimary || e.pointerType === 'touch') return;
  const from = { x: e.clientX, y: e.clientY, pointer: e.pointerId };
  const stop = () => {
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', stop, true);
    window.removeEventListener('pointercancel', stop, true);
    window.removeEventListener('blur', stop);
  };
  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== from.pointer || Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < DRAG_START) return;
    stop();
    start({ x: ev.clientX, y: ev.clientY, pointerId: ev.pointerId });
  };
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', stop, true);
  window.addEventListener('pointercancel', stop, true);
  window.addEventListener('blur', stop);
}
