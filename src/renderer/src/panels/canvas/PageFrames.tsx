import { KeptPage } from '../KeptPage';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';
import type { Drops } from './useDrops';
import type { FrameLoading } from './useFrameLoad';
import type { FrameLayout } from './useFrameLayout';
import type { FirstPage } from './useFirstPage';
import type { PageIssue } from './pageIssue';
import type { ChromeBasis } from './chromeBasis';

/** The page with what stands in for it: the frame, the one it replaces, and the picture kept of the first page. */
export function PageFrames(canvas: {
  site: CanvasSite;
  frame: FrameSession;
  drops: Drops;
  load: FrameLoading;
  layout: FrameLayout;
  firstPage: FirstPage;
  issue: PageIssue;
  basis: ChromeBasis;
}) {
  const { viewport, frameScheme, mode, frameReady } = canvas.site;
  const { session, frameRef, keptHolding, nav } = canvas.frame;
  const { dragging } = canvas.drops;
  const { leavingFrame, initialSrc } = canvas.load;
  const { frameH } = canvas.layout;
  const { keptShown, standingBitmap, keptNow } = canvas.firstPage;
  const { staleFrame, noEntries } = canvas.issue;
  const { z } = canvas.basis;

  // A page being left is out of reach in Preview too, while the one the editor asked for is on its way (#6937).
  const outOfReach = staleFrame || !!leavingFrame || (mode === 'preview' && !frameReady && !!nav.current.request);
  // The page with what is laid over it: the frame and the picture kept of it, as this render has them.
  const frameBox = { width: viewport, height: frameH, transform: `scale(${z})` };
  return (
    <>
      <div className="page-frames">
        {/* The page shown before, kept on screen while the frame after it loads (#4508): the same frame, in the same
          place, so its page stays as it was drawn, out of reach and unheard (its reports are another session's). */}
        {leavingFrame && (
          <div key={leavingFrame.session} className="frame-leaving" style={frameBox} inert aria-hidden="true">
            <iframe
              name={leavingFrame.session}
              title="Website preview, leaving"
              src={leavingFrame.src}
              sandbox="allow-scripts allow-same-origin allow-forms"
              style={{ pointerEvents: 'none', colorScheme: frameScheme }}
              tabIndex={-1}
            />
          </div>
        )}
        {/* The keyed frame stays in place when it becomes the one leaving. Once the new document is
          ready, let it paint behind that page. At opacity zero Chromium can throttle the very frames
          firstScreen waits for after the fonts and pictures arrive. */}
        <div key={session} className="frame-box" style={leavingFrame && !keptHolding ? { ...frameBox, opacity: 0 } : frameBox}>
          {/* Given its page once the preview has one to give: until then the box holds the place of the picture
            kept of it. */}
          {initialSrc && (
            <iframe
              ref={frameRef}
              name={session}
              title="Website preview"
              src={initialSrc}
              sandbox="allow-scripts allow-same-origin allow-forms"
              // While a drag runs, and while another page is on its way, picks on the page would act on what is leaving.
              style={{ pointerEvents: dragging || outOfReach ? 'none' : undefined, colorScheme: frameScheme }}
              tabIndex={noEntries || outOfReach ? -1 : undefined}
            />
          )}
        </div>
      </div>
      {keptShown && standingBitmap && <KeptPage bitmap={standingBitmap} width={viewport} height={frameH} zoom={z} route={keptNow!.route} />}
    </>
  );
}
