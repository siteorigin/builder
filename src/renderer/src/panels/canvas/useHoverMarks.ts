import { commentModeOn, shownPins } from '../../lib/comment-pins';
import { useEffect, useRef, useState } from 'react';
import { scopeForWidth } from '@shared/styles';
import { type ElementRef, sameRef } from '@shared/types';
import { framedKey, getOverlay, NO_MEASURES, setOverlay, useStore, type State } from '../../store';
import { useCanvasMarks } from '../CanvasMarks';
import type { BridgeDesc } from '@shared/model';
import { openMenus } from '../../components/ui';

/**
 * The part of the selected code placement its Style → Part edits, for the page to mark apart from the selection's
 * outline (#4179): only while editing with the Inspector showing that selection. Its Content stays where it is.
 */
export function shownStylePart(s: State): string | null {
  const sp = s.stylePart;
  return sp && s.mode === 'edit' && s.dockOpen && s.rightTab === 'inspect' && sameRef(sp.selection, s.selection) ? sp.part : null;
}

/**
 * What the pointer is over, and what else is marked on the page: the others in a live session, comment pins, a
 * framed part.
 */
export function useHoverMarks() {
  /** The element chain under the pointer in the page, so hover can be re-resolved when the selection changes. */
  const hoverChain = useRef<BridgeDesc[] | null>(null);
  const shownHover = useRef<ElementRef | null>(null);
  const canvasHover = useRef<ElementRef | null>(null);
  /** The pointer is on the name of a short hovered element, which sits outside it, off the page, or on one of the
   *  hover's Add buttons. */
  const overTag = useRef(false);
  /** The page said the pointer left it while the pointer rested on the hover's name or Add button, and the hover was
   *  kept (see the 'hover' report). */
  const heldHover = useRef(false);
  /** Escape hides the hover tag (WCAG 1.4.13) until the pointer moves to another element. */
  const [tagHidden, setTagHiddenState] = useState(false);
  // Set only when it changes: it is cleared for each element the pointer reaches (see useTrackingUpdates).
  const tagHiddenNow = useRef(false);
  const setTagHidden = (hidden: boolean) => {
    if (hidden === tagHiddenNow.current) return;
    tagHiddenNow.current = hidden;
    setTagHiddenState(hidden);
  };
  // A name that goes away under the pointer (dismissed, or its element no longer hovered: see useTrackingUpdates)
  // fires no pointer leave.
  useEffect(() => {
    overTag.current = false;
  }, [tagHidden]);
  useEffect(() => {
    // An open menu or Add list takes its own Escape.
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !openMenus.count && getOverlay().hover && setTagHidden(true);
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  /** What the page measured the selected and hovered boxes for, so an Add button is drawn only on the box of what it
   *  belongs to, never on one measured for the selection before. */
  const rectsFor = useRef<{ selected: BridgeDesc | null; hovered: BridgeDesc | null }>({ selected: null, hovered: null });
  /** With timing marks on: the last report from the page as it came, and the hover whose outline is still to be painted,
   *  with when the pointer moved onto it in the page (the `canvas` scenario). */
  const lastReport = useRef('');
  const hoverTimed = useRef<{ key: string; at: number } | null>(null);
  /** The boxes of the empty slots a selected placement shows several of, each with what it was measured for, for their
   *  Add buttons (the overlay's `slots`, #657), as JSON: kept only when they change, since the page reports every frame
   *  while it scrolls. */
  const slotRectsSeen = useRef('[]');
  /** The others in a live session on this page (#768), and each one's box as the page last measured it, by key. */
  const peerMarks = useCanvasMarks();
  // What the page is asked to measure, so the page is asked again whenever any of it changes.
  const peerMarksKey = JSON.stringify(peerMarks.marks.map((m) => [m.key, m.ref, m.point]));
  /** The comment pins the page is asked to track (#4547): asked again whenever the mode, the pins or the width change. */
  // Out of the mode, its sent pins not done yet still show (#4548).
  const pinsTracked = useStore((s) => (commentModeOn(s) || shownPins(s).length ? s.commentPins : null));
  const pinsWhere = useStore((s) =>
    commentModeOn(s) || shownPins(s).length ? `${s.pageId}|${scopeForWidth(s.viewport)}|${commentModeOn(s)}` : ''
  );
  /** The part whose picture is framed while its placement is selected (the store's `framedPart`), measured with them. */
  const framed = useStore((s) => (s.framedPart ? framedKey(s.framedPart) : null));
  /** The part of the selection its Style edits, when the page is to mark it (see shownStylePart). */
  const stylePartShown = useStore((s) => shownStylePart(s));
  /** Each one's box as the page last measured it, by key (the overlay's `marks`), as JSON. */
  const markBoxesSeen = useRef('{}');
  // What the page last measured is the overlay's, which outlives the canvas: a canvas that opens starts from nothing
  // measured, as what it keeps of the reports does.
  useEffect(() => {
    setOverlay(NO_MEASURES);
    return () => setOverlay(NO_MEASURES);
  }, []);

  return {
    hoverChain,
    shownHover,
    canvasHover,
    overTag,
    heldHover,
    tagHidden,
    setTagHidden,
    rectsFor,
    lastReport,
    hoverTimed,
    slotRectsSeen,
    peerMarks,
    peerMarksKey,
    pinsTracked,
    pinsWhere,
    framed,
    stylePartShown,
    markBoxesSeen
  };
}

export type HoverMarks = ReturnType<typeof useHoverMarks>;
