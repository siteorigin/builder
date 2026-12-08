/**
 * How far a project's first page has got on its way (#4403): a short bar and the phase it is in, in the strip above the
 * page's top-left corner, where another page opening says so (Canvas `frame-status`). Shown over the outline, and over
 * the picture kept of the page or its starter's page standing in for it (#1766, #3832), which look like the page itself
 * while nothing on them can be picked yet.
 *
 * Only a sign: it takes no pointer events, lays nothing out (absolutely placed over the canvas, the frame untouched), and
 * is hidden from screen readers, who hear the opening from the status bar and App's announcement as before. It shows
 * only once the opening's wait has lasted APPEAR_MS (`since`): a project opened again while its preview still runs is
 * ready in about half a second, and a bar that flashed up and went in that time would read as a flicker. A wait that
 * has already lasted that long (the website tools' setup card gave way to the starter's page) shows it at once, so the
 * picture is never left looking live. The bar fills by phase, weighted by how long each usually takes (first-page.ts),
 * and only ever forward while it is shown (a new opening or a restart starts it afresh); with motion allowed it eases
 * to each and a soft sheen crosses what is filled, so a long phase reads as moving, and with motion reduced it steps and
 * stands still.
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { StartupProgress as Progress } from '../lib/first-page';

/** The least of the strip the progress takes, however narrow the page: the bar, shortened, and a few words of its
 *  phase (Canvas.css `.startup-progress`). */
export const PROGRESS_LEAST = 120;

/** How long a wait lasts before its progress shows: longer than a project opened again with its preview running takes. */
export const APPEAR_MS = 600;

export function StartupProgress({
  progress,
  viewport,
  zoom,
  at,
  since
}: {
  progress: Progress;
  viewport: number;
  zoom: number | 'fit';
  /** When the opening's wait began (epoch ms); from the progress's own first showing when not given. */
  since?: number;
  /** Where the frame's left edge is on the canvas, and the strip's room beside the frame's width label, as measured
   *  while the frame holds the place of the picture standing in; otherwise placed as the outline places the page. */
  at?: { left: number; room: number } | null;
}) {
  const [began] = useState(() => since ?? Date.now());
  const [shown, setShown] = useState(() => Date.now() - began >= APPEAR_MS);
  useEffect(() => {
    if (shown) return;
    const t = setTimeout(() => setShown(true), Math.max(0, APPEAR_MS - (Date.now() - began)));
    return () => clearTimeout(t);
  }, [shown, began]);
  // Never back along the bar while it is shown.
  const most = useRef(0);
  most.current = Math.max(most.current, progress.done);
  // Over the page's top-left corner. The outline's page is placed by CSS (EditorSkeleton.css): at Fit the page's own
  // width narrowed to the pasteboard, at a set zoom scaled, centred with the pasteboard's 28px. A frame standing in is
  // measured, so a scrollbar the pasteboard has at a set zoom never sets it off the frame's edge.
  const style = {
    ['--sp-page-w' as string]: zoom === 'fit' ? `min(${viewport}px, 100% - 56px)` : `${viewport * zoom}px`,
    ['--sp-done' as string]: String(most.current),
    // Never past the canvas's own edge (Canvas.css `.startup-progress`).
    ...(at ? { left: at.left, maxWidth: `min(${Math.min(360, Math.max(PROGRESS_LEAST, at.room))}px, 100% - ${at.left + 8}px)` } : {})
  } as CSSProperties;
  return (
    <div
      className={`startup-progress${shown ? ' shown' : ''}`}
      style={style}
      aria-hidden="true"
      data-testid="startup-progress"
      data-phase={progress.phase}
    >
      <span className="startup-progress-track">
        <span className="startup-progress-fill" />
      </span>
      <span className="startup-progress-label">{progress.label}…</span>
    </div>
  );
}
