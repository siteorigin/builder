import { MotionMark } from './MotionMark';
import { levelScopeKey } from '../../lib/level-scope';
import { sameRef } from '@shared/types';
import { LivePeerCursors, OwnCursorChat, PeerMarks } from '../CanvasMarks';
import { chromeLabel, OutlineGrip } from './SelectionChrome';
import { ColumnGridOverlay } from './ColumnGridOverlay';
import type { OverlayState } from '../../store';
import type { CanvasSite } from './useCanvasSite';
import type { HoverMarks } from './useHoverMarks';
import type { FrameLayout } from './useFrameLayout';
import type { ColumnGrid } from './useColumnGrid';
import type { PageTracking } from './usePageTracking';
import type { TrackingUpdates } from './useTrackingUpdates';
import type { SelectionMoves } from './useSelectionMoves';
import type { PageIssue } from './pageIssue';
import type { ChromeBasis } from './chromeBasis';
import type { OverlayControls } from './overlayControls';

/**
 * What lies under the editor's own outlines: the column grid, the others in a live session, scroll motion and
 * heading marks, the move grip.
 */
export function PageMarks(canvas: {
  overlay: OverlayState;
  site: CanvasSite;
  hovers: HoverMarks;
  layout: FrameLayout;
  grid: ColumnGrid;
  tracking: PageTracking;
  updates: TrackingUpdates;
  moves: SelectionMoves;
  issue: PageIssue;
  basis: ChromeBasis;
  controls: OverlayControls;
}) {
  const { marks: markBoxes, levelScope } = canvas.overlay;
  const { mode, selection, snapshot } = canvas.site;
  const { peerMarks } = canvas.hovers;
  const { frameH } = canvas.layout;
  const { gridSettings } = canvas.grid;
  const { marksOnFrame } = canvas.tracking;
  const { jumpShown, motionJump } = canvas.updates;
  const { onGrip } = canvas.moves;
  const { staleFrame } = canvas.issue;
  const { gridLayout, z, snap, toBox, frameW, jumpMotion, jumpExcerpt } = canvas.basis;
  const { placeGrip, handlesCrowd } = canvas.controls;

  return (
    <>
      {/* The column grid (#4514), under everything else: the page's chrome is drawn over it. */}
      {gridLayout && (
        <ColumnGridOverlay
          layout={gridLayout}
          color={gridSettings.color}
          opacity={gridSettings.opacity}
          numbers={gridSettings.numbers}
          scale={z}
          snap={snap}
        />
      )}
      {/* The others in a live session, under everything of the editor's own. */}
      {!staleFrame && peerMarks.marks.length > 0 && marksOnFrame() && (
        <PeerMarks marks={peerMarks.marks} boxes={markBoxes} toBox={toBox} width={frameW} height={frameH * z} />
      )}
      {!staleFrame && marksOnFrame() && <LivePeerCursors boxes={markBoxes} toBox={toBox} width={frameW} height={frameH * z} />}
      {!staleFrame && marksOnFrame() && <OwnCursorChat boxes={markBoxes} toBox={toBox} width={frameW} height={frameH * z} />}
      {!staleFrame && mode === 'preview' && jumpShown && motionJump && jumpMotion && (
        <MotionMark
          jump={motionJump}
          motion={jumpMotion}
          name={selection && snapshot?.state ? chromeLabel(snapshot.state, selection) : 'Container'}
          excerpt={jumpExcerpt}
          boxes={markBoxes}
          toBox={toBox}
          width={frameW}
          height={frameH * z}
        />
      )}
      {/* The headings a section's Heading level sets (#6256), while it is in view: a dashed ring around each, as
                  related items are marked, a little outside its words; the selected one keeps its own outline. */}
      {!staleFrame &&
        mode === 'edit' &&
        levelScope.map((ref, i) => {
          // The selected heading keeps its own solid outline alone.
          if (sameRef(ref, selection)) return null;
          const box = Object.hasOwn(markBoxes, levelScopeKey(i)) ? toBox(markBoxes[levelScopeKey(i)]) : null;
          return box ? (
            <div
              key={`level-scope-${i}`}
              className="ov-box ov-level-scope"
              style={{ left: box.left - 3, top: box.top - 3, width: box.width + 6, height: box.height + 6 }}
            />
          ) : null;
        })}
      {/* Under the rest of the editor's marks, so a hover's name, an Add button or a spacing handle it meets keeps
                  its press. */}
      {placeGrip && !handlesCrowd && <OutlineGrip place={placeGrip} onGrip={onGrip} />}
    </>
  );
}
