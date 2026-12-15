import { useLayoutEffect, useRef, useState } from 'react';
import { scopeForWidth } from '@shared/styles';
import type { StyleScope } from '@shared/types';
import { useOverlay, useStore, type TreeDrop, type Rect } from '../../store';
import type { EdgeView } from '../../lib/edge-scroll';
import type { Closed, SlotSurface } from '../../lib/insert-drop';
import type { AddPoint, QuickItem } from '../../lib/inline-insert';
import type { AddBox } from '../../lib/add-place';
import type { DragPoint } from './SelectionChrome';
import type { FrameSession } from './useFrameSession';

/** What is being dragged over the page or added to it, and where it would land. */
export function useDrops(canvas: { frame: FrameSession }) {
  const { canvasRef } = canvas.frame;

  const [dragging, setDragging] = useState(false);
  /** A frame resize in progress: the pointer, where it started, and the opening its width belongs to. */
  const resizeDrag = useRef<{
    el: HTMLDivElement;
    pointer: number;
    x: number;
    from: number;
    /** What the Style section styled when the drag began: the size it follows from (scopeAtWidth), and Escape's. */
    scope: StyleScope;
    zoom: number;
    opening: string | undefined;
    changed: boolean;
    onKey: (e: KeyboardEvent) => void;
  } | null>(null);
  /** While dragging to reorder: the insertion line in page pixels (null where the drop would change nothing) and
   *  the name of what is moving. */
  const [reorder, setReorder] = useState<{ line: Rect | null; name: string; clip?: EdgeView | null; refused?: Rect | null } | null>(null);
  /** While a tile from Insert, or the selection by its grip (`moving`), is dragged onto the page: what dropping where
   *  the pointer is does (in page pixels, the gap's line and the outline of the container it goes into; `refused` says
   *  why it can't go there). It changes only when what it draws does: the pointer itself is `insertPoint`. */
  const [insertDrop, setInsertDrop] = useState<{
    name: string;
    moving?: boolean;
    over: boolean;
    line: Rect | null;
    outline: Rect | null;
    label: string;
    refused: string | null;
    closed?: Closed;
    surfaces: SlotSurface[];
    clip?: EdgeView | null;
  } | null>(null);
  /** Where the pointer of a drag onto the page is, for what it carries beside the pointer (DragGhost), which follows it
   *  without the canvas rendering again. */
  const insertPoint = useRef<DragPoint>({ x: 0, y: 0, moved: null });
  /** The place a drag over Layers points at (#4655), and what the page measured of it: the outline of its list and the
   *  line at its gap, in page pixels. Drawn only while the overlay still names that place (`for`), so it goes as soon
   *  as the drag drops, is cancelled or leaves the row. */
  const treeDrop = useOverlay((o) => o.treeDrop);
  /** The slot picked in Layers as where Insert puts the next thing (#6066): its region is drawn on the page. */
  const slotTarget = useStore((s) => s.slotTarget);
  const screenSize = useStore((s) => scopeForWidth(s.viewport));
  const [treeMark, setTreeMark] = useState<{
    for: TreeDrop;
    outline: Rect | null;
    line: Rect | null;
    clip: EdgeView | null;
  } | null>(null);
  /** The drag onto the page that is running (see startCanvasDrop); `source`: the selection a move drags. */
  const insertDrag = useRef<{ end: (commit: boolean) => void; remeasure: () => void; lost: () => void; source?: string } | null>(null);
  /**
   * The Add button whose list is open (#387): its place, its button, where the button was drawn (in the overlay) and
   * its box on screen as it opened, what it offers, and the project, page and revision it was opened on (any change
   * puts it away). `empty`: why nothing fits, when its place is a slot that is full or takes nothing. `refused`: why the
   * last choice can't go there.
   */
  const [adding, setAdding] = useState<{
    point: AddPoint;
    trigger: HTMLElement;
    at: { left: number; top: number };
    box: AddBox;
    anchor: { left: number; top: number; width: number; height: number };
    items: QuickItem[];
    empty: string | null;
    opening: string;
    view: string;
    revision: number;
    packs: object;
    refused: string | null;
  } | null>(null);
  /** Set while a choice from it is being added, so a second Enter adds nothing more. */
  const choosing = useRef(false);
  /** An Add button has keyboard focus. One that goes away with it (its hover moved on, its section scrolled out of
   *  view) hands focus to the canvas rather than dropping it on the document. */
  const addFocused = useRef(false);
  const keepAddFocus = () => {
    if (!addFocused.current || canvasRef.current?.querySelector('.ov-add:focus')) return;
    addFocused.current = false;
    const a = document.activeElement;
    if (!a || a === document.body) canvasRef.current?.focus({ preventScroll: true });
  };
  useLayoutEffect(keepAddFocus);
  /** While an image from Assets is dragged: where the pointer is, the image a drop there changes (outlined, in page
   *  pixels; none where no image takes it), and what the strip says. */
  const [imageDrop, setImageDrop] = useState<{
    name: string;
    x: number;
    y: number;
    over: boolean;
    idle: boolean;
    outline: Rect | null;
    line: Rect | null;
    list: Rect | null;
    label: string;
    refused: string | null;
    closed?: Closed;
    surfaces: SlotSurface[];
    clip: EdgeView | null;
  } | null>(null);
  const assetDrag = useRef<{ end: (commit: boolean) => void; remeasure: () => void } | null>(null);

  return {
    dragging,
    setDragging,
    resizeDrag,
    reorder,
    setReorder,
    insertDrop,
    setInsertDrop,
    insertPoint,
    treeDrop,
    slotTarget,
    screenSize,
    treeMark,
    setTreeMark,
    insertDrag,
    adding,
    setAdding,
    choosing,
    addFocused,
    keepAddFocus,
    imageDrop,
    setImageDrop,
    assetDrag
  };
}

export type Drops = ReturnType<typeof useDrops>;
