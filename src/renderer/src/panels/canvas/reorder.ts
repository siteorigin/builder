/** The selection chip's grip, where a drop can only take the selection among its siblings: a live line where it would land. */
import type { Dispatch, RefObject, SetStateAction } from 'react';
import { findParent } from '@engine/tree';
import type { commitOps } from '../../store';
import { treeFor } from '@shared/model';
import { editLabel } from '../../lib/edit-label';
import { refKey, type ElementRef } from '@shared/types';
import { getState, toast, type Rect } from '../../store';
import { measuredRects } from '../../lib/payload';
import { dropAt, dropReaches, moveIndex, shownOrder } from '../../lib/reorder';
import type { EdgeView } from '../../lib/edge-scroll';
import type { BridgeDesc } from '@shared/model';
import { structuralTarget } from '../../lib/actions';
import { structuralLockWhy } from '../../lib/locks';
import { type DragPoint, chromeLabel } from './SelectionChrome';
import type { NodeMove } from '../../lib/move-preview';

/** What startSiblingReorder reaches in the canvas, bound for the render that calls it. */
export interface ReorderContext {
  canvasRef: RefObject<HTMLElement | null>;
  insertPoint: RefObject<DragPoint>;
  measureWaiters: RefObject<Map<string, (rects: unknown) => void>>;
  setDragging: Dispatch<SetStateAction<boolean>>;
  setReorder: Dispatch<SetStateAction<{ line: Rect | null; name: string; clip?: EdgeView | null; refused?: Rect | null } | null>>;
  pageBehind: () => boolean;
  post: (type: string, payload?: unknown) => void;
  descFor: (ref: ElementRef | null, via?: ElementRef | null) => BridgeDesc | null;
  shownFrame: () => {
    wrap: DOMRect;
    scroller: { left: number; top: number; right: number; bottom: number };
    view: { left: number; top: number; right: number; bottom: number };
    clip: { left: number; top: number; right: number; bottom: number };
  } | null;
  currentZoom: () => number;
  announcedMove: (move: () => Promise<unknown>) => Promise<void>;
  /** Save the move, shown on the page in its new place until the page renders it (see commitCanvasMove). */
  commitMove: (op: NodeMove, label: string, revision: number, itemPath?: string[]) => ReturnType<typeof commitOps>;
}

/** The press whose siblings are being measured, which holds the page's pointer (see html.insert-dragging) until it is
 *  let go or its drag starts: a press meanwhile takes it over, and only the holder lets it go. */
let shield: object | null = null;
const shieldOn = (holder: object) => {
  shield = holder;
  document.documentElement.classList.add('insert-dragging');
};
const shieldOff = (holder: object) => {
  if (shield !== holder) return;
  shield = null;
  document.documentElement.classList.remove('insert-dragging');
};
/** Another drag holds the page's pointer from now (see startCanvasDrop): a press still being measured starts nothing,
 *  and its letting go leaves the page as that drag has it. */
export function takePageShield() {
  shield = null;
}

/** Drag a selected element to reorder it among its siblings, with a live insertion indicator. */
export async function startSiblingReorder(ctx: ReorderContext, e: React.PointerEvent) {
  const {
    canvasRef,
    insertPoint,
    measureWaiters,
    setDragging,
    setReorder,
    pageBehind,
    post,
    descFor,
    shownFrame,
    currentZoom,
    announcedMove,
    commitMove
  } = ctx;
  e.preventDefault();
  const s = getState();
  const t = structuralTarget(s.selection);
  const st = s.snapshot?.state;
  if (!t || !st || pageBehind() || structuralLockWhy(st, t)) return;
  const revision = s.snapshot!.revision;
  const workspaceKey = s.snapshot!.workspaceKey;
  const source = refKey(s.selection!);
  const tree = treeFor(st, t.owner);
  const info = tree && findParent(tree, t.nodeId);
  if (!info || info.list.length < 2) return;
  // A quick press can be released before the siblings are measured: catch it, so the drag never starts. The page stops
  // taking the pointer from the press on (see html.insert-dragging), so a release over it, right beside a grip on the
  // selection's outline (#4074), still reaches this window; and Escape meanwhile cancels as it does once it runs, with
  // the keys this window's from the press on. Let go, the page has the pointer back at once.
  const holder = {};
  const source = s.selection ? refKey(s.selection) : '';
  let released = false;
  const unlisten = () => {
    window.removeEventListener('pointerup', earlyUp);
    window.removeEventListener('pointercancel', earlyUp);
    window.removeEventListener('blur', early);
    window.removeEventListener('keydown', earlyKey, true);
    window.removeEventListener('pointermove', follow);
  };
  // Once let go, it listens no further: a second Escape is the editor's again.
  const early = () => {
    released = true;
    unlisten();
    shieldOff(holder);
  };
  // Only the pointer that pressed it lets it go.
  const earlyUp = (ev: PointerEvent) => ev.pointerId === e.pointerId && early();
  const earlyKey = (ev: KeyboardEvent) => {
    if (ev.key !== 'Escape') return;
    ev.preventDefault();
    ev.stopPropagation();
    early();
  };
  shieldOn(holder);
  canvasRef.current?.focus({ preventScroll: true });
  window.addEventListener('pointerup', earlyUp);
  window.addEventListener('pointercancel', earlyUp);
  window.addEventListener('blur', early);
  window.addEventListener('keydown', earlyKey, true);
  // Where the pointer is while they are measured, so what it carries first shows beside it.
  const pointer = { x: e.clientX, y: e.clientY };
  const start = { x: e.clientX, y: e.clientY };
  const follow = (ev: PointerEvent) => {
    if (ev.pointerId !== e.pointerId) return;
    pointer.x = ev.clientX;
    pointer.y = ev.clientY;
  };
  window.addEventListener('pointermove', follow);
  const requestId = Math.random().toString(36).slice(2);
  const rects = await new Promise<Array<(Rect & { order: number }) | null> | null>((resolve) => {
    measureWaiters.current.set(requestId, (raw) => resolve(measuredRects(raw, info.list.length)));
    // A sibling the page cannot show (no placement) is asked for by a descriptor that matches nothing.
    // Siblings share the selection's repeated item, so every box comes from the same copy of the list.
    const itemPath = s.selection?.itemPath;
    post('measure', {
      requestId,
      descs: info.list.map(
        (id) =>
          descFor({ owner: t.owner, instancePath: [], nodeId: id, ...(itemPath?.length ? { itemPath } : {}) }) ?? {
            ctx: '',
            node: '',
            items: ''
          }
      )
    });
    setTimeout(() => resolve(null), 1500);
  });
  unlisten();
  const from = info.index;
  // Siblings hidden at this width take no space on the page: the drag moves among the visible ones, in the
  // order the page shows them (an Order style can show one before siblings the document puts first).
  const visible = rects ? rects.flatMap((r, i) => (r ? [i] : [])) : [];
  // Let go, pressed again, or another selection meanwhile: this press starts nothing.
  const now = getState().selection;
  if (released || shield !== holder || !now || refKey(now) !== source || !rects?.[from] || visible.length < 2)
    return void shieldOff(holder);
  // The drag holds the page's pointer from here, until it ends.
  shield = null;
  const order = (i: number) => rects[i]?.order ?? 0;
  const shown = shownOrder(visible, order);
  const boxes = shown.map((i) => rects[i]!);
  const name = chromeLabel(st, t);
  let to: number | null = null;
  setDragging(true);
  // Keys reach this window, not the page, while dragging: Escape cancels.
  canvasRef.current?.focus({ preventScroll: true });
  insertPoint.current.x = pointer.x;
  insertPoint.current.y = pointer.y;
  // The line shows only where a drop would change the order; over the element's own place there is none.
  setReorder({ line: null, name });
  // Only the pointer that pressed it moves it, drops it or lets it go: another (a second finger, the mouse) does nothing.
  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== e.pointerId) return;
    const seen = shownFrame();
    if (!seen) return;
    const box = seen.wrap;
    const z = currentZoom();
    // On the part of the page the canvas shows: a frame larger than the canvas runs on under the panels beside it.
    const v = seen.view;
    const inside = ev.clientX >= v.left && ev.clientX <= v.right && ev.clientY >= v.top && ev.clientY <= v.bottom;
    const drop = dropAt(boxes, (ev.clientX - box.left) / z, (ev.clientY - box.top) / z);
    // Let go where it was picked up (a grip on the outline sits over a neighbour's half of the page), nothing moves.
    const still = Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 4;
    // Outside the page, or over the element's own place, a release moves nothing. A gap among siblings of
    // another order is one no move reaches: no line shows there either.
    to = inside && !still ? drop.to : null;
    // A gap its Order style keeps it out of says so while it is held there, as a refused place does: no line, the
    // strip and what it carries in the refusal's red, the no-drop pointer, and why, hung from the gap. Its own place
    // stays quiet.
    const refused = to !== null && !dropReaches(shown, from, to, order) ? drop.line : null;
    document.documentElement.classList.toggle('drop-refused', !!refused);
    const p = insertPoint.current;
    p.x = ev.clientX;
    p.y = ev.clientY;
    p.moved?.();
    setReorder({ line: to !== null && moveIndex(shown, from, to, order) !== null ? drop.line : null, name, clip: seen.clip, refused });
  };
  const end = (commit: boolean) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancelPointer);
    window.removeEventListener('blur', cancel);
    window.removeEventListener('keydown', key, true);
    setDragging(false);
    setReorder(null);
    document.documentElement.classList.remove('insert-dragging', 'drop-refused');
    if (commit && to !== null && !dropReaches(shown, from, to, order)) {
      toast(
        'Its Order style keeps it out of that spot at this size, so it stays where it was. Change Order in its styles to move it there.',
        'info'
      );
      return;
    }
    const index = commit && to !== null ? moveIndex(shown, from, to, order) : null;
    if (index === null) return;
    // The siblings were measured on the page before a save that has since reached the editor (#755): where it would
    // go was read from the page before the save.
    const now = getState();
    if (now.snapshot?.revision !== revision || pageBehind())
      return void toast(`${name} wasn’t moved: the page was still updating. Drag it again.`, 'info');
    // Planned for what was selected when the drag began, in the project it began in: another selection takes none of it.
    if (now.snapshot?.workspaceKey !== workspaceKey || !now.selection || refKey(now.selection) !== source) return;
    // Shown in its new place at once, in every copy of a repeated list, the one dragged in included.
    void announcedMove(() =>
      commitMove(
        { type: 'node.move', owner: t.owner, nodeId: t.nodeId, parentId: info.parentId, slot: info.slot, index },
        editLabel(st, 'Move', t),
        revision,
        s.selection?.itemPath
      )
    );
  };
  // Let go where it was picked up, nothing moves, whatever the last move aimed at.
  const up = (ev: PointerEvent) => {
    if (ev.pointerId !== e.pointerId) return;
    if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 4) to = null;
    end(true);
  };
  const cancel = () => end(false);
  const cancelPointer = (ev: PointerEvent) => ev.pointerId === e.pointerId && end(false);
  const key = (ev: KeyboardEvent) => {
    if (ev.key !== 'Escape') return;
    ev.preventDefault();
    ev.stopPropagation();
    end(false);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', cancelPointer);
  window.addEventListener('blur', cancel);
  window.addEventListener('keydown', key, true);
}
