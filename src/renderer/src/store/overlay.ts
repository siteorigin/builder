/** What the canvas draws over the page from moment to moment, kept in a store of its own (see OverlayState). */
import { createContext, useContext } from 'react';
import { create, useStore as useStoreOf, type StoreApi } from 'zustand';
import type { FrameEmptyArea, FrameHandlePart, FrameHandleRow, FrameSpacing, SlotBox } from '../lib/payload';
import { refKey, type ElementRef, type OwnerRef } from '@shared/types';
import type { SlotTarget } from '@shared/slot-target';
import { perfOn, perfSelector } from '../lib/perf';
import type { Rect } from './types';
import type { State } from './state';

/**
 * What the canvas draws over the page from moment to moment: what the pointer is over, and where the page's outlines
 * are. Kept apart from the editor's store, which runs the selector of every component reading it on each change: the
 * page reports where its outlines are every frame while it scrolls, and the pointer reaches another element many times
 * a second, so only what reads these hears of them (#969).
 */
export interface OverlayState {
  /** What the pointer is over on the page, or a Layers row is. */
  hover: ElementRef | null;
  /** `revealed`: the list item open in the inspector, outlined on the page (see revealedItem). `headers`: the shared
   *  header, which the canvas's Add buttons keep off. `front`: the selection is drawn in front of that header. `nearby`:
   *  text and pictures above and below the hovered element, which its name keeps off (#4940). `within`: its own text and
   *  pictures near the top and foot of what shows of it, which the name a tall container carries inside keeps off.
   *  `selNearby` and `selWithin`: the same for the first selected box, text alone, which the grip on its outline and the
   *  outline of a thin design root keep off. `marginNearby`: the text its margin handles keep off, as far out as they
   *  reach (#6725). */
  rects: {
    selected: Rect[];
    hovered: Rect[];
    revealed: Rect[];
    headers: Rect[];
    nearby?: Rect[];
    within?: Rect[];
    selNearby?: Rect[];
    selWithin?: Rect[];
    marginNearby?: Rect[];
    front?: boolean;
  };
  /** What else the page measures with its outlines, each kept only when it changes (the page reports every frame while
   *  it scrolls): the selected element's padding, border, margin and layout, for its spacing handles; the boxes of the
   *  selected placement's empty slots, for their Add buttons (#657); each of the others' marks in a live session, by key
   *  (#768), and the part whose picture is framed (framedKey); and where an empty page keeps room for its first step. */
  spacing: FrameSpacing | null;
  slots: SlotBox[];
  marks: Record<string, Rect>;
  empty: FrameEmptyArea | null;
  /** Every box of the selected code placement's part its Style edits (the store's `stylePart`, #4179), under the key
   *  of what it was measured for (stylePartKey), so a report for an earlier selection or part is never drawn. */
  stylePart: { key: string; boxes: Rect[] } | null;
  /** The parts the selected code placement's split handles name (shared/part-variables.ts), as the page measured them
   *  for the selection it names (`key`, the selection as the page names it), for their dividers, and the rows its splits
   *  between two parts repeated for each item of a list stand in (`rows`, by their two part IDs; null where none was
   *  asked for). */
  handleParts: { key: string; parts: Record<string, FrameHandlePart>; rows: Record<string, FrameHandleRow> | null } | null;
  /** How wide the nearest query container around the selection is on the page (`width` null: there is none), with the
   *  selection it was measured for (queryKey): whether the Style section's container widths reach it here (#4139). */
  queryWidth: { key: string; width: number | null } | null;
  /** How tall the page's own window was when it last measured its boxes (null: not yet said): the frame's height in the
   *  page's pixels, which a zoom changes, so a box can be read as the frame now shows it (#6978). */
  pageHeight: number | null;
  /** The place a drag over Layers points at (#4655), drawn on the page while it does: see TreeDrop. */
  treeDrop: TreeDrop | null;
  /** The slot whose row in Layers the pointer is over (#6066): its region is drawn on the page, as the picked one is. */
  slotHover: SlotTarget | null;
  /** The headings one section setting chooses the level of (#6256), marked on the page while that setting is in view:
   *  its row chosen in Headings, or the setting itself pointed at or focused in the Inspector (lib/level-scope.ts). */
  levelScope: ElementRef[];
}

/**
 * A place in a tree that a drag over Layers points at (#4655): the list (its owner, its holder, null for the top level,
 * and the slot) and the layer it goes before (null: the list's end). `skip`: the layers a move takes out of the list,
 * which leave their place. `own`: the CSS order of what lands there (null: not known). `refused`: the place won't take
 * it, so only its list is outlined, as refused. `lineOnly`: the place a click in Insert would put something (#6828),
 * marked by its line alone, and by its list's outline only where the list is empty and has no gap to draw.
 */
export interface TreeDrop {
  owner: OwnerRef;
  parentId: string | null;
  slot?: string;
  before: string | null;
  skip?: string[];
  own?: number | null;
  refused?: boolean;
  lineOnly?: boolean;
}
/** Whether two tree drops name the same place, drawn the same way. */
export const sameTreeDrop = (a: TreeDrop | null, b: TreeDrop | null): boolean => JSON.stringify(a) === JSON.stringify(b);
/** What the page measures besides its outlines, as it is before the page says anything. */
export const NO_MEASURES: Pick<
  OverlayState,
  'spacing' | 'slots' | 'marks' | 'empty' | 'stylePart' | 'handleParts' | 'queryWidth' | 'pageHeight'
> = {
  spacing: null,
  slots: [],
  marks: {},
  empty: null,
  stylePart: null,
  handleParts: null,
  queryWidth: null,
  pageHeight: null
};
/** What the page measures a styled part's boxes for: the selection as the page names it, and the part. */
export const stylePartKey = (selected: unknown, part: string) => JSON.stringify([selected ?? null, part]);
/** What a measure of the selection is kept under: the element and the part of it, which `refKey` leaves out. */
export const queryKey = (ref: ElementRef) => `${refKey(ref)}|${ref.partId ?? ''}`;
export const overlay = create<OverlayState>(() => ({
  hover: null,
  rects: { selected: [], hovered: [], revealed: [], headers: [] },
  treeDrop: null,
  slotHover: null,
  levelScope: [],
  ...NO_MEASURES
}));
export const getOverlay = overlay.getState;
export const setOverlay = (p: Partial<OverlayState>) => overlay.setState(p);
/** The shape of the selection's first box on the canvas (its width over its height), or null with none to measure: what
 *  the Inspector reads of it, which a scroll leaves as it is. */
export const selectedRatio = (s: OverlayState): number | null => {
  const box = s.rects.selected[0];
  return box && box.width > 0 && box.height > 0 ? box.width / box.height : null;
};

/**
 * What the page is asked to measure for `framedPart`, among the tracked marks: a key of its own, which no live mark's
 * is. It names the part too, which `refKey` leaves out, since two parts of a code placement can share a node.
 */
export const framedKey = (ref: ElementRef) => `framed:${refKey(ref)}|${ref.partId ?? ''}`;
/** The shape of the box the page last measured under `key` (see framedKey), as `selectedRatio` is the selection's. */
export const framedRatio = (s: OverlayState, key: string): number | null => {
  const box = Object.hasOwn(s.marks, key) ? s.marks[key] : undefined;
  return box && box.width > 0 && box.height > 0 ? box.width / box.height : null;
};

/** A view of the overlay's state, as a hidden panel holds it. */
export type OverlayView = Pick<StoreApi<OverlayState>, 'getState' | 'getInitialState' | 'subscribe'>;
/** The overlay's own view, for what reads it outside a component's hook (the performance harness's panel probes). */
export const overlayView: OverlayView = overlay;
/** What the editor's components read the store through: the store itself, or a hidden panel's view of it (with its
 *  view of the overlay's state). */
export type StoreView = Pick<StoreApi<State>, 'getState' | 'getInitialState' | 'subscribe'> & { overlay?: OverlayView };
/**
 * The view of the store for the components inside it, when that is not the store itself: a panel that can be hidden
 * gives its contents one that holds still while it is (lib/hideable.tsx).
 */
export const StoreViewContext = createContext<StoreView | null>(null);
/** The part of the overlay's state `selector` picks (OverlayState), re-rendering when it changes, as the component's
 *  view of the store has it: a hidden panel's holds still. */
export function useOverlay<T>(selector: (s: OverlayState) => T): T {
  return useStoreOf(useContext(StoreViewContext)?.overlay ?? overlay, perfOn ? perfSelector(selector) : selector);
}
