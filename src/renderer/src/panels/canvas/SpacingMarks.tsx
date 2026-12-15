import { refKey } from '@shared/types';
import type { FrameSpacing } from '../../lib/payload';
import type { BridgeDesc } from '@shared/model';
import { SpacingHandles } from '../SpacingHandles';
import { SpacingHints } from '../SpacingHints';
import { GridHints } from '../GridHints';
import type { OverlayState } from '../../store';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';
import type { PageMeasures } from './usePageMeasures';
import type { Drops } from './useDrops';
import type { FrameLoading } from './useFrameLoad';
import type { CanvasPane } from './useCanvasSize';
import type { FrameLayout } from './useFrameLayout';
import type { ColumnGrid } from './useColumnGrid';
import type { ChromeBasis } from './chromeBasis';
import type { OverlayOutlines } from './overlayOutlines';
import type { OverlayControls } from './overlayControls';

/** No spacing at all, for a box whose handles are only its component's own (SpacingHandles' componentOnly). */
function noSpacing(desc: BridgeDesc): FrameSpacing {
  const none = { top: 0, right: 0, bottom: 0, left: 0 };
  return { padding: none, border: none, margin: none, rtl: false, desc, layout: null };
}

/** The selection's spacing and grid hints, and the handles that change its spacing. */
export function SpacingMarks(canvas: {
  overlay: OverlayState;
  site: CanvasSite;
  frame: FrameSession;
  measures: PageMeasures;
  drops: Drops;
  load: FrameLoading;
  pane: CanvasPane;
  layout: FrameLayout;
  grid: ColumnGrid;
  basis: ChromeBasis;
  outlines: OverlayOutlines;
  controls: OverlayControls;
}) {
  const { spacing } = canvas.overlay;
  const { state, selection, viewport, studioView, pageId, styleScope } = canvas.site;
  const { scrollRef, session, post, canvasRef, applied } = canvas.frame;
  const { measureSpace, tryEdge } = canvas.measures;
  const { reorder, dragging, setDragging } = canvas.drops;
  const { pageBehind } = canvas.load;
  const { scrollView, seamReach } = canvas.pane;
  const { frameH } = canvas.layout;
  const { gridSettings } = canvas.grid;
  const { toBox, z, spaceDesc, gridLayout, frameW } = canvas.basis;
  const { selBoxes, spaceFor } = canvas.outlines;
  const { spaceRect, hintClip, spaceShown, placedAdds, componentOnly, splitParts, splitRows, selHeaders, marginText } = canvas.controls;

  return (
    <>
      {/* A Style panel spacing row's sides, under the handles: on a code component's part too, which the page measures
                  where it declares a size or spacing of its own (#4900). */}
      {selBoxes.length > 0 && spaceFor && !!state && !reorder && !dragging && (
        <SpacingHints
          state={state}
          selection={selection!}
          box={toBox(spaceRect)}
          clipNow={hintClip}
          scroller={scrollRef.current}
          spacing={spacing!}
          zoom={z}
          viewport={viewport}
          studio={studioView?.definitionId ?? null}
        />
      )}
      {/* The grid area the Inspector points at (#5940): in the selected grid, or the grid around the selected item. */}
      {selBoxes.length > 0 && spaceFor && !reorder && !dragging && spacing?.layout && (
        <GridHints spacing={spacing} toBox={toBox} clipNow={hintClip} />
      )}
      {spaceShown && (
        <SpacingHandles
          // A drag belongs to one selection, at one size, zoom and page: any change ends it.
          key={JSON.stringify([
            session,
            pageId,
            refKey(selection!),
            selection!.partId ?? '',
            selection!.itemPath ?? [],
            styleScope,
            viewport,
            z
          ])}
          state={state!}
          selection={selection!}
          desc={spaceDesc!}
          box={toBox(spaceRect)}
          frame={{ width: viewport * z, height: frameH * z }}
          adds={placedAdds.map((a) => a.at)}
          spacing={componentOnly ? noSpacing(spaceDesc!) : spacing!}
          componentOnly={componentOnly}
          zoom={z}
          post={post}
          measureSpace={measureSpace}
          tryEdge={tryEdge}
          onDragging={setDragging}
          focusCanvas={() => canvasRef.current?.focus({ preventScroll: true })}
          pageBehind={pageBehind}
          applied={applied}
          avoid={placedAdds.filter((a) => a.own).map(({ at }) => ({ x: at.left, y: at.top }))}
          // Widths and dividers snap to the column grid only while it is drawn and Snap to grid is on (#4901).
          snapGrid={gridSettings.snap ? gridLayout : null}
          // Only as measured for this selection: a report for the one before never draws its handles here.
          handleParts={splitParts}
          handleRows={splitRows}
          // Where the selection's outline shows: the part of the frame the canvas shows, less a header that stays
          // in view over it. A handle is pressed only there.
          view={{
            left: Math.max(0, scrollView?.left ?? 0),
            right: Math.min(frameW, scrollView?.right ?? frameW),
            top: Math.max(0, scrollView?.top ?? 0),
            bottom: Math.min(frameH * z, scrollView?.bottom ?? frameH * z),
            covers: selHeaders
          }}
          // The words above and below the selection, which a margin handle keeps off (#6725).
          nearbyText={marginText}
          // What the canvas shows across, pasteboard included, short of the panels' seams: where a readout too
          // wide for a narrow page is read beside it.
          pasteboard={
            scrollView
              ? {
                  left: scrollView.left + seamReach.left,
                  right: Math.max(scrollView.left + seamReach.left, scrollView.right - seamReach.right)
                }
              : undefined
          }
        />
      )}
    </>
  );
}
