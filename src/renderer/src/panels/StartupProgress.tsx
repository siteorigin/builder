/**
 * How far a project's first page has got on its way (#4403): a short bar and the phase it is in, in the strip above the
 * page's top-left corner, where another page opening says so (Canvas `frame-status`). Shown over the outline, and over
 * the picture kept of the page or its starter's page standing in for it (#1766, #3832), which look like the page itself
 * while nothing on them can be picked yet.
 *
 * Only a sign: it takes no pointer events, lays nothing out (absolutely placed over the canvas, the frame untouched), and
 * is hidden from screen readers, who hear the opening from the status bar and App's announcement as before. The bar
 * fills by phase, at once (a new opening or a restart starts at its own phase, never easing back); with motion allowed
 * a soft sheen crosses what is filled, so a long phase reads as moving, and with motion reduced it stands still.
 */
import type { CSSProperties } from 'react';
import type { StartupProgress as Progress } from '../lib/first-page';

/** The least of the strip the progress takes, however narrow the page: the bar, shortened, and a few words of its
 *  phase (Canvas.css `.startup-progress`). */
export const PROGRESS_LEAST = 120;

export function StartupProgress({
  progress,
  viewport,
  zoom,
  at
}: {
  progress: Progress;
  viewport: number;
  zoom: number | 'fit';
  /** Where the frame's left edge is on the canvas, and the strip's room beside the frame's width label, as measured
   *  while the frame holds the place of the picture standing in; otherwise placed as the outline places the page. */
  at?: { left: number; room: number } | null;
}) {
  // Over the page's top-left corner. The outline's page is placed by CSS (EditorSkeleton.css): at Fit the page's own
  // width narrowed to the pasteboard, at a set zoom scaled, centred with the pasteboard's 28px. A frame standing in is
  // measured, so a scrollbar the pasteboard has at a set zoom never sets it off the frame's edge.
  const style = {
    ['--sp-page-w' as string]: zoom === 'fit' ? `min(${viewport}px, 100% - 56px)` : `${viewport * zoom}px`,
    ['--sp-done' as string]: String(progress.done),
    // Never past the canvas's own edge (Canvas.css `.startup-progress`).
    ...(at ? { left: at.left, maxWidth: `min(${Math.min(360, Math.max(PROGRESS_LEAST, at.room))}px, 100% - ${at.left + 8}px)` } : {})
  } as CSSProperties;
  return (
    <div className="startup-progress" style={style} aria-hidden="true" data-testid="startup-progress" data-phase={progress.phase}>
      <span className="startup-progress-track">
        <span className="startup-progress-fill" />
      </span>
      <span className="startup-progress-label">{progress.label}…</span>
    </div>
  );
}
