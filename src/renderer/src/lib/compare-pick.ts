/**
 * Picks made in Compare sizes (#5506): a press or double-click on one size's page selects there and edits there, through
 * the canvas. The sizes' frames stay passive measuring frames (lib/size-compare): the pane asks the size's page what is
 * under the pointer and hands the answer here, and the canvas, which registers to take it, puts that size on itself (its
 * width, and the Style section's scope with it), selects what was picked with its own pick, and begins a text edit there
 * for a double-click. The canvas is the one frame that edits, keeps the history and answers the preview server, so an
 * edit made from a size is the canvas's own edit, Undo included, and every size shows it as it shows any saved edit.
 *
 * The other way, the canvas says here what its selection is on the page (the element it tracks), so each size outlines
 * the same element at its own width.
 */
import { useSyncExternalStore } from 'react';
import type { BridgeDesc } from '@shared/model';
import type { CompareSize } from './size-compare';

/** A press on a size's page, or the double-click it ended in: what the page named there. */
export interface ComparePick {
  size: CompareSize;
  /** The double-click a press ended in, which edits the text under it. */
  double: boolean;
  /** The editor's elements at the point, innermost first, as a click there names them (the bridge's chainFrom). */
  chain: unknown;
  /** Which copy on the page each element of `chain` is (the bridge's findAll order). */
  nths?: unknown;
  /** Text a code placement marks at the point (the bridge's textBindAt), and which copy of it the point is on. */
  bind?: unknown;
  bindNth?: unknown;
  /** The word under the point, by its words (the bridge's textAt), for a double-click's edit to begin on. */
  place?: unknown;
  /** Alt or Cmd/Ctrl held: the pick goes as deep as a click with them does on the canvas. */
  deep: boolean;
  /** Where focus was in the editor as the press was made: a double-click's edit takes focus only from there. */
  focus?: Element | null;
}

type Taker = (pick: ComparePick) => boolean;
let taker: Taker | null = null;

/** The canvas takes the sizes' picks while it is there. Returns the way to stop. */
export function takeComparePicks(take: Taker): () => void {
  taker = take;
  return () => {
    if (taker === take) taker = null;
  };
}

/** Hand a size's pick to the canvas: whether it took it (false with no canvas, or one that would not take a pick now). */
export function comparePick(pick: ComparePick): boolean {
  return taker ? taker(pick) : false;
}

let selected: BridgeDesc | null = null;
let selectedKey = 'null';
const listeners = new Set<() => void>();

/** The canvas's selection as the page names it (what it tracks), or null: said whenever the canvas tracks it anew. */
export function shareCompareSelection(desc: BridgeDesc | null) {
  const key = JSON.stringify(desc ?? null);
  if (key === selectedKey) return;
  selected = desc ?? null;
  selectedKey = key;
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
/** The canvas's selection as the page names it, as it last said. */
export const compareSelection = (): BridgeDesc | null => selected;
const read = compareSelection;

/** The canvas's selection as the page names it, for each size to outline. */
export function useCompareSelection(): BridgeDesc | null {
  return useSyncExternalStore(subscribe, read, read);
}
