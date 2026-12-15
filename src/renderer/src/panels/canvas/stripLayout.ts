import { chipLeft } from '../../lib/chip-place';
import { PROGRESS_LEAST } from '../StartupProgress';
import type { CanvasSite } from './useCanvasSite';
import type { Drops } from './useDrops';
import type { CanvasPane } from './useCanvasSize';
import type { FrameLayout } from './useFrameLayout';
import type { FrameResize } from './useFrameResize';
import type { FirstPage } from './useFirstPage';
import type { PageIssue } from './pageIssue';
import type { ChromeBasis } from './chromeBasis';
import type { OverlayOutlines } from './overlayOutlines';
import type { OverlayControls } from './overlayControls';

/** The room the size styled alone keeps from the page, and from the canvas's edge, drawn beside the page (Canvas.css,
 *  .frame-width-label.beside), in screen pixels. */
const SCOPE_BESIDE_GAP = 12;
/** The strip the selection's toolbar takes in its full form (a card's: name, parent, steps and actions), in screen
 *  pixels. A frame that shows less of the strip than this lends the toolbar the pasteboard beside it. */
const CHIP_ROOM = 360;

/**
 * Who has which part of the strip above the page: the selection's toolbar, the frame's width, the size styled
 * alone.
 */
export function stripLayout(canvas: {
  site: CanvasSite;
  drops: Drops;
  pane: CanvasPane;
  layout: FrameLayout;
  resize: FrameResize;
  firstPage: FirstPage;
  issue: PageIssue;
  basis: ChromeBasis;
  outlines: OverlayOutlines;
  controls: OverlayControls;
}) {
  const { inspectorShown } = canvas.site;
  const { reorder, insertDrop, imageDrop } = canvas.drops;
  const { scrollView, seamReach } = canvas.pane;
  const { labelW, chipLeastW, chipW, stripLeftW, emptyPage, titleOnly } = canvas.layout;
  const { resizing } = canvas.resize;
  const { keptShown, progress, outlined } = canvas.firstPage;
  const { staleFrame } = canvas.issue;
  const { scopeLabel, frameW, customWidth } = canvas.basis;
  const { firstSel, emptyAt, emptyFits } = canvas.outlines;
  const { chipShown } = canvas.controls;

  // The toolbar already gives the width, the preset and the zoom with the scale it draws at (#2887): the label adds
  // only what it does not, the screen size a width between the presets is laid out for, beside a parked chip if that
  // fits. While the frame is being resized it always shows the live width in full. What the strip says on its left (a
  // page opening, a section moving) never takes the room the label needs.
  // The toolbar's part of the strip: what the canvas shows, short of the open panels' seams (seamReach).
  const chipView = scrollView && {
    ...scrollView,
    left: scrollView.left + seamReach.left,
    right: Math.max(scrollView.left + seamReach.left, scrollView.right - seamReach.right)
  };
  // The size styled alone, with the Inspector hidden, is said wherever the selection's toolbar is, however little
  // room the strip has: on the strip when the toolbar leaves room for it; else on the pasteboard beside the page, at
  // the strip's height, where the canvas shows enough of it; else on the strip all the same, the toolbar giving way to
  // it (`scopeReserve`: the toolbar is kept to the rest of the strip, and steps down to its compact forms to fit).
  // Decided from the frame and the canvas alone, never from the toolbar's width, which the room it is left changes.
  const scopeWanted = scopeLabel !== null && !inspectorShown && !resizing;
  // The strip as the canvas shows it, from the frame's left: where it starts, and where the frame's part of it ends
  // (short of the frame's end where the canvas cuts it off, so what is said there stays in view).
  const stripFrom = Math.max(0, chipView?.left ?? 0);
  const frameEnd = Math.max(stripFrom, Math.min(frameW, chipView?.right ?? frameW));
  // A frame that shows less of the strip than the toolbar's full form takes (a phone at a small zoom) lends it the
  // pasteboard beside the page, on both sides, as far as the canvas shows, so its name and actions are not squeezed off
  // a strip with room to spare beside it. So does one that leaves the toolbar's compact form (chipLeastW) too little
  // beside the size styled alone, where that has no room beside the page. The size styled alone then goes at the end
  // of that longer strip, not beside the page.
  const pasteFrom = (chipView?.left ?? 0) + SCOPE_BESIDE_GAP;
  const pasteEnd = (chipView?.right ?? frameW) - SCOPE_BESIDE_GAP;
  const besideRoom = labelW.scope + 2 * SCOPE_BESIDE_GAP;
  const besideSide: 'right' | 'left' | null =
    (scrollView?.right ?? frameW) - frameW >= besideRoom ? 'right' : -(scrollView?.left ?? 0) >= besideRoom ? 'left' : null;
  const frameRoom = frameEnd - stripFrom;
  const lent =
    (pasteEnd > frameEnd || pasteFrom < stripFrom) &&
    (frameRoom < CHIP_ROOM || (scopeWanted && !besideSide && frameRoom - labelW.scope - 12 < chipLeastW));
  const toolbarFrom = lent ? Math.min(stripFrom, pasteFrom) : stripFrom;
  const stripEnd = lent ? Math.max(frameEnd, pasteEnd) : frameEnd;
  const scopeBeside = !scopeWanted || lent ? null : besideSide;
  const stripView = stripEnd - toolbarFrom;
  const scopeReserve = scopeWanted && !scopeBeside && stripView - labelW.scope - 12 >= chipLeastW ? labelW.scope + 12 : 0;
  // The toolbar's own stretch of the strip: from its start to its end, short of what the size styled alone keeps there.
  const toolbarWidth = stripEnd - scopeReserve;
  const toolbarView = chipView && { ...chipView, right: Math.max(chipView.left, toolbarWidth) };
  const chipEnd =
    chipShown && !reorder && !resizing && !insertDrop && !imageDrop && firstSel
      ? chipLeft(firstSel.left, chipW, toolbarWidth, toolbarView, toolbarFrom) + chipW + 12
      : 0;
  // The first page's progress over the picture standing in for it keeps its least room (StartupProgress).
  const leftEnd = chipEnd || (stripLeftW ? stripLeftW + 12 : 0) || (keptShown && progress ? PROGRESS_LEAST + 12 : 0);
  // The size styled alone says more than a custom width's screen size, which it implies.
  const labelMode = resizing
    ? 'full'
    : scopeWanted && (scopeReserve || leftEnd + labelW.scope <= stripEnd)
      ? 'scope'
      : scopeBeside
        ? 'beside'
        : customWidth && leftEnd + labelW.note <= frameEnd
          ? 'note'
          : 'gone';
  // Where the label on the strip ends: the size styled alone at the strip's end, beside the toolbar; what describes
  // the frame (its width, its screen size) at the frame's end as the canvas shows it.
  const labelEnd = labelMode === 'scope' ? stripEnd : frameEnd;
  const stripRoom = Math.max(
    80,
    labelEnd -
      (resizing ? labelW.short : labelMode === 'scope' ? labelW.scope : labelMode === 'beside' ? 0 : customWidth ? labelW.note : 0) -
      12
  );
  // Not while the first page is on its way: its actions would be out of reach (the frame is inert under the outline).
  const stripStart =
    !staleFrame &&
    !outlined &&
    !resizing &&
    !reorder &&
    !insertDrop &&
    !imageDrop &&
    !chipShown &&
    ((emptyPage && emptyAt !== null && !emptyFits) || titleOnly);

  return { toolbarFrom, scopeBeside, toolbarWidth, toolbarView, labelMode, labelEnd, stripRoom, stripStart };
}

export type StripLayout = ReturnType<typeof stripLayout>;
