import { type ElementRef, isContainerScope } from '@shared/types';
import { resolveRef, type BridgeDesc } from '@shared/model';
import { lineShown, seenAcross } from '../../lib/selection-view';
import { EMPTY_LABEL, MOVE_GRIP, emptyLabelAvoid, placeMoveGrip } from '../../lib/move-grip-place';
import { selectedFrameLabel } from '@engine/card-links';
import { structuralTarget, liveGroup } from '../../lib/actions';
import { selectionLock } from '../../lib/locks';
import { addPoints, type AddPoint } from '../../lib/inline-insert';
import { placeAdds, type AddBox } from '../../lib/add-place';
import { inHeader, shownTop } from '../../lib/header-clip';
import { gripOffered, siblings } from './SelectionChrome';
import type { OverlayState } from '../../store';
import type { CanvasSite } from './useCanvasSite';
import type { PageMeasures } from './usePageMeasures';
import type { SelectionAids } from './useSelectionAids';
import type { OpenEdits } from './useOpenEdits';
import type { HoverMarks } from './useHoverMarks';
import type { Drops } from './useDrops';
import type { CanvasPane } from './useCanvasSize';
import type { FrameLayout } from './useFrameLayout';
import type { TrackingUpdates } from './useTrackingUpdates';
import type { FrameResize } from './useFrameResize';
import type { ChromeBasis } from './chromeBasis';
import type { OverlayOutlines } from './overlayOutlines';

/** Below this zoom, a selected box shorter on screen than HANDLE_MIN_H pixels draws no spacing handles or move grip (#5922). */
const HANDLE_ZOOM = 0.75;
const HANDLE_MIN_H = 64;
/** The room on screen a spacing handle needs between the selected box and the words beside it, below HANDLE_ZOOM. */
const HANDLE_CLEAR = 16;
const NO_TEXT: OverlayOutlines['selNear'] = [];

/** The width of an empty container's frame name in page pixels, measured in the font the page writes it in (see
 *  EMPTY_LABEL); none where the editor can't measure text. */
let labelContext: CanvasRenderingContext2D | null | undefined;

function labelWidth(text: string): number {
  if (labelContext === undefined) labelContext = document.createElement('canvas').getContext('2d');
  if (!labelContext) return 0;
  labelContext.font = EMPTY_LABEL.font;
  return labelContext.measureText(text).width;
}

/**
 * The controls on the selection and the hover: the spacing handles, the Add buttons and the move grip, each where
 * it fits.
 */
export function overlayControls(canvas: {
  overlay: OverlayState;
  site: CanvasSite;
  measures: PageMeasures;
  aids: SelectionAids;
  edits: OpenEdits;
  hovers: HoverMarks;
  drops: Drops;
  pane: CanvasPane;
  layout: FrameLayout;
  updates: TrackingUpdates;
  resize: FrameResize;
  basis: ChromeBasis;
  outlines: OverlayOutlines;
}) {
  const { handleParts, spacing, rects, slots: slotRects, hover } = canvas.overlay;
  const { selection, state, definitionMode, snapshot, styleScope, viewport, frameReady, layerSet } = canvas.site;
  const { shownFrame, descFor } = canvas.measures;
  const { menu, structure } = canvas.aids;
  const { editing } = canvas.edits;
  const { rectsFor } = canvas.hovers;
  const { dragging, reorder, insertDrop, imageDrop, adding } = canvas.drops;
  const { scrollView } = canvas.pane;
  const { frameH } = canvas.layout;
  const { styleStepShown } = canvas.updates;
  const { resizing } = canvas.resize;
  const { spaceDesc, toBox, z, selPad, measuredFor, addReady, addOwner, frameW, canMoveSelection } = canvas.basis;
  const { firstSel, spaceFor, selNear, selBoxes, selRtl, hovering, selShown, selHair, selWords } = canvas.outlines;

  // The selection's chip is parked in the strip above the page (see chipLeft). A collection layout's band is a row of
  // its own above that strip, so the chip always has the strip's whole width.
  const chipShown = !!firstSel && !!selection;
  // A drag reads and previews the box at the canvas's screen size, so it has no handles while a container width is
  // being edited: that width's value shows wherever the element sits in a container that wide, not where it is dragged.
  // The parts the selection's component handles name, as measured for it: a report for the one before draws nothing here.
  const splitMeasures = handleParts && handleParts.key === JSON.stringify(spaceDesc) ? handleParts : null;
  const splitParts = splitMeasures?.parts ?? null;
  const splitRows = splitMeasures?.rows ?? null;
  // A code placement's own box is measured on its code's root element (the bridge's ownBoxOf); where the page gives no
  // report for it (its root lays out nothing either), only its component's handles (dividers, edges) are drawn.
  // Rows asked for count even while the page finds none: a divider being dragged keeps the row it began in (SpacingHandles).
  const componentOnly = !spaceFor && !!splitMeasures && (Object.keys(splitMeasures.parts).length > 0 || splitMeasures.rows !== null);
  // Where the handles are drawn: the box the page measured for them (a code placement's root element, which its wrapper's
  // outline may be larger than), else the selection's.
  const spaceRect = (spaceFor && spacing?.layout?.box) || rects.selected[0];
  // Zoomed well out, a short box (a line or two of text) is smaller on screen than its handles: drawn, they cover the
  // words above and below it and outweigh what they belong to (#5922). The Style panel's spacing rows still set it,
  // and its handles return at a zoom where they fit.
  // Its own height on screen, without the room its outline keeps around text; or words above or below it closer
  // than a handle needs, which the handles on that edge would cover.
  const ownBox = rects.selected[0] ? toBox(rects.selected[0]) : null;
  const tightNeighbours =
    !!ownBox &&
    selNear.some(
      (b) =>
        b.left < ownBox.left + ownBox.width &&
        b.left + b.width > ownBox.left &&
        Math.max(b.top - (ownBox.top + ownBox.height), ownBox.top - (b.top + b.height)) < HANDLE_CLEAR
    );
  // A box this small also takes the chip at its quietest; words close by only move the handles aside.
  const boxSmall = z < HANDLE_ZOOM && selBoxes.length > 0 && selBoxes[0].height - selPad * 2 < HANDLE_MIN_H;
  // A handle being dragged or stepped from the keyboard stays, whatever the box shrinks to: taking it away mid-change
  // would end the change unsaved.
  const handleHeld = dragging || !!document.activeElement?.closest('.ov-space-group');
  const handlesCrowd = !handleHeld && (boxSmall || (z < HANDLE_ZOOM && selBoxes.length > 0 && tightNeighbours));
  // The words a margin handle keeps off (#6725): at HANDLE_ZOOM and closer, where its handles show however near the
  // words are. Further out, words this near take the handles away altogether (above).
  const marginText = z >= HANDLE_ZOOM ? selNear : NO_TEXT;
  const spaceShown =
    selBoxes.length > 0 &&
    !handlesCrowd &&
    (spaceFor || componentOnly) &&
    !!state &&
    !editing &&
    !reorder &&
    !insertDrop &&
    !imageDrop &&
    !resizing &&
    !styleStepShown &&
    !definitionMode &&
    !snapshot?.aiBusy &&
    !snapshot?.readOnly &&
    !isContainerScope(styleScope) &&
    !selectionLock(state, selection);
  /** What the canvas shows of the page, from the overlay's origin: the frame, less what the canvas has scrolled away. */
  const hintClip = () => {
    const c = shownFrame()?.clip;
    const w = viewport * z;
    const h = frameH * z;
    return c
      ? { left: Math.max(0, c.left), top: Math.max(0, c.top), right: Math.min(w, c.right), bottom: Math.min(h, c.bottom) }
      : { left: 0, top: 0, right: w, bottom: h };
  };
  /** Where a selected placement's Add button is drawn: on the selection's box, or on its own slot's (onSlot), once the
   *  page has measured that slot for it. */
  const selectedBox = (p: AddPoint): AddBox | null => {
    if (!p.onSlot) return toBox(rects.selected[0]);
    const d = selection ? descFor({ ...selection, slot: p.slot }) : null;
    const hit = slotRects.find((r) => measuredFor(r.desc, d));
    return hit ? toBox(hit.box) : null;
  };
  const addButtons: Array<{ p: AddPoint; box: AddBox; rtl?: boolean; own?: boolean }> = adding
    ? [{ p: adding.point, box: adding.box }]
    : !addReady
      ? []
      : [
          // Not on where a selection with no size sits (#4515): it has no box to add before, after or into. Its empty
          // copies, marked after the one with a box, leave that one's buttons as they were.
          ...(!rects.selected[0]?.anchor &&
          rects.selected.filter((r) => !r.anchor).length === 1 &&
          measuredFor(rectsFor.current.selected, spaceDesc)
            ? addPoints(state!, addOwner!, selection).flatMap((p) => {
                const box = selectedBox(p);
                return box ? [{ p, box, rtl: selRtl, own: true }] : [];
              })
            : []),
          ...(hovering && rects.hovered.length === 1 && measuredFor(rectsFor.current.hovered, descFor(hover))
            ? addPoints(state!, addOwner!, hover, true).map((p) => ({ p, box: toBox(rects.hovered[0]) }))
            : [])
        ].filter((b, i, all) => all.findIndex((o) => o.p.key === b.p.key) === i);
  // The shared header's boxes as the page shows them now: an edge's Add button keeps off them (see placeAdd).
  const headerBoxes = rects.headers.map(toBox);
  // The page's own elements are neither outlined nor named on the shared header (#1315): one scrolled under a header
  // that stays in view shows its outline only where the element shows. The header's own elements are outlined whole.
  // Told by what the boxes were measured for (a part of a header placement can be a component's in Edit Everywhere),
  // not what is picked now: until the page measures a new pick, the boxes drawn are still the last one's.
  const headerOwned = (desc: BridgeDesc | null, ref: ElementRef | null) =>
    desc ? inHeader(desc.ctx) : ref?.owner.kind === 'shell' && ref.owner.id === 'header';
  const selHeaders = rects.front || headerOwned(rectsFor.current.selected, selection) ? [] : headerBoxes;
  const hovHeaders = headerOwned(rectsFor.current.hovered, hover) ? [] : headerBoxes;
  // Whether the selection shows enough of itself to be worked on beside its fields: of the room the canvas shows below
  // a header that stays in view, at least three quarters of what it could fill (all of a short one, most of the room
  // for one taller than it), and as much across the part of the frame in view, which a zoom past Fit scrolls sideways.
  // Less, the selection's toolbar offers Show, which brings it back.
  const sideView = { left: Math.max(0, scrollView?.left ?? 0), right: Math.min(frameW, scrollView?.right ?? frameW) };
  const selUseful = (() => {
    const r = rects.selected[0];
    if (!r) return selShown;
    const b = toBox(r);
    const viewTop = Math.max(0, scrollView?.top ?? 0);
    const viewBottom = Math.min(frameH * z, scrollView?.bottom ?? frameH * z);
    // A box with no height (an empty line) or no width is still somewhere across the frame: one scrolled out of
    // sight sideways offers Show as any other does (seenAcross takes a zero width as a line that is in view or not).
    // Down the page, its line shows only in the room the canvas shows and clear of a header that stays in view, where
    // its hairline is cut away: one under the header has no mark to see, so it offers Show too.
    if (!r.height)
      return selShown && lineShown(selHair[0] ?? b, { top: viewTop, bottom: viewBottom }, selHeaders) && seenAcross(b, sideView);
    const roomTop = shownTop({ left: b.left, top: viewTop, width: b.width, height: 0 }, selHeaders);
    const seen = Math.min(b.top + b.height, viewBottom) - Math.max(shownTop(b, selHeaders), viewTop);
    return seen >= 0.75 * Math.min(b.height, viewBottom - roomTop) && seenAcross(b, sideView);
  })();
  // A container's own Add button keeps off the header too (#5224), unless the container is the header's own, or one
  // drawn in front of it, which holds its button where it shows.
  const placedAdds = placeAdds(
    addButtons.map((b) => ({
      ...b,
      key: b.p.key,
      side: b.p.side,
      ...(b.p.side === 'inside' ? { headers: b.own ? selHeaders : hovHeaders } : {})
    })),
    { width: frameW, height: frameH * z },
    headerBoxes,
    adding?.at
  );
  // The grip on the selection's outline (#4074): the selection picked up where it is, as by the toolbar's grip parked
  // in the strip above the page (onGrip), at its outline's leading top corner (see placeMoveGrip), clear of the Add
  // buttons and of a header that stays in view. Only on one box measured for this selection (a repeated item's part
  // shows on every item, and a grip on one would read as moving that one), and only while nothing else is in hand.
  const frameName = state && selection ? selectedFrameLabel(state, resolveRef(state, selection).node) : null;
  const placeGrip =
    firstSel &&
    selBoxes.length === 1 &&
    // Not on an anchor that only marks where a selection with no box of its own sits (#4515): it moves by the arrows.
    !rects.selected[0]?.anchor &&
    selection &&
    state &&
    !selection.itemPath?.length &&
    frameReady &&
    !editing &&
    !reorder &&
    !insertDrop &&
    !resizing &&
    !imageDrop &&
    !dragging &&
    !adding &&
    !menu.isOpen &&
    !snapshot?.readOnly &&
    !snapshot?.aiBusy &&
    measuredFor(rectsFor.current.selected, descFor(selection)) &&
    gripOffered(structure, state, selection, siblings(state, structuralTarget(selection)), canMoveSelection, layerSet ? liveGroup() : null)
      ? (handles: AddBox[]) =>
          placeMoveGrip(
            firstSel,
            // The part of the frame the canvas shows (a frame larger than the canvas runs on under the panels beside it).
            {
              left: Math.max(0, scrollView?.left ?? 0),
              right: Math.min(frameW, scrollView?.right ?? frameW),
              top: Math.max(0, scrollView?.top ?? 0),
              bottom: Math.min(frameH * z, scrollView?.bottom ?? frameH * z)
            },
            selRtl,
            // The selection's own Add buttons only: the hover's come and go as the pointer travels to the grip, which
            // stays where it is under the pointer (and under them). A header that stays in view keeps it off its whole
            // height beside it too, where the outline it would stand by is hidden. The spacing handles as drawn (see
            // OutlineGrip): they go round each other along their edges.
            [
              ...selHeaders.map((h) => ({ ...h, left: h.left - MOVE_GRIP, width: h.width + MOVE_GRIP * 2 })),
              ...handles,
              // The name written in an empty container's frame (#4942): the grip keeps off it, and off the edge above it.
              ...(frameName === null ? [] : emptyLabelAvoid(firstSel, labelWidth(frameName), z, selRtl)),
              ...placedAdds.filter((a) => a.own).map(({ at }) => ({ left: at.left - 16, top: at.top - 16, width: 32, height: 32 }))
            ],
            // The words in and around the selection, as the page measured them for it: the grip never covers a letter.
            [...selWords, ...selNear]
          )
      : null;

  return {
    chipShown,
    marginText,
    splitParts,
    splitRows,
    componentOnly,
    spaceRect,
    boxSmall,
    handlesCrowd,
    spaceShown,
    hintClip,
    headerBoxes,
    selHeaders,
    hovHeaders,
    sideView,
    selUseful,
    placedAdds,
    placeGrip
  };
}

export type OverlayControls = ReturnType<typeof overlayControls>;
