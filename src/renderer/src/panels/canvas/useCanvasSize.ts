import { useEffect, useLayoutEffect, useState } from 'react';
import { getState, setState } from '../../store';
import type { CanvasSite } from './useCanvasSite';
import type { FrameSession } from './useFrameSession';

/** The room the canvas has, the part of the page it shows, and the scale that is drawn at. */
export function useCanvasSize(canvas: { site: CanvasSite; frame: FrameSession }) {
  const { zoomSetting, viewport } = canvas.site;
  const { scrollRef, wrapRef } = canvas.frame;

  const [size, setSize] = useState({ w: 800, h: 600 });
  // The part of the frame in view sideways, from the frame's left, so the selection chip can stay in view (#2741).
  // Up and down too, for the grip on the selection's outline (#4074), which keeps to what the canvas shows.
  const [scrollView, setScrollView] = useState<{ left: number; right: number; top: number; bottom: number } | null>(null);
  // How far each open panel's seam (its splitter and grip, Editor.tsx Seam) reaches over the canvas from its edges, in
  // screen pixels: the seam stands over the canvas, so the selection's toolbar keeps out of that reach rather than put
  // a button where a press would resize the panel instead.
  const [seamReach, setSeamReach] = useState({ left: 0, right: 0 });
  const measureScrollView = () => {
    const el = scrollRef.current;
    const wrap = wrapRef.current;
    if (el) {
      const r = el.getBoundingClientRect();
      const from = r.left + el.clientLeft;
      const to = from + el.clientWidth;
      let left = 0;
      let right = 0;
      for (const g of document.querySelectorAll('.seam:not(.collapsed) :is(.resizer, .split-grip)')) {
        const b = g.getBoundingClientRect();
        if (b.right <= from || b.left >= to || !b.width) continue;
        if (b.left + b.width / 2 < (from + to) / 2) left = Math.max(left, Math.ceil(b.right - from));
        else right = Math.max(right, Math.ceil(to - b.left));
      }
      setSeamReach((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
    }
    // The wrap's offsets already count its nudge (a relative offset, on Canvas.tsx's .frame-wrap).
    const left = el && wrap ? el.scrollLeft - wrap.offsetLeft : 0;
    const top = el && wrap ? el.scrollTop - wrap.offsetTop : 0;
    const next = el && wrap ? { left, right: left + el.clientWidth, top, bottom: top + el.clientHeight } : null;
    setScrollView((prev) =>
      prev === next ||
      (prev && next && prev.left === next.left && prev.right === next.right && prev.top === next.top && prev.bottom === next.bottom)
        ? prev
        : next
    );
  };

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // Measured before the first paint too: the frame is drawn at its own size from the start, and a page kept from the
    // last opening is shown at once when it fits it (#1766).
    // The width laid out, floored, less the scrollbar: zoomed, a canvas lands on fractions of a pixel, and clientWidth
    // rounds up past them, so Fit would draw the page a pixel too wide and the canvas would scroll sideways.
    const measure = () =>
      setSize({ w: Math.floor(el.getBoundingClientRect().width - Math.max(0, el.offsetWidth - el.clientWidth)), h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const zoom = zoomSetting === 'fit' ? Math.min(1, (size.w - 56) / viewport) : zoomSetting;
  // The scale Fit to window draws the page at, for the toolbar's Zoom to name: it depends on the canvas's width. Not before the
  // canvas has measured itself, and nothing once it has gone (a workspace covering it takes Zoom away too).
  const fitScale = size.w > 56 ? Math.round(Math.min(1, (size.w - 56) / viewport) * 100) : null;
  useEffect(() => setState({ fitScale }), [fitScale]);
  useEffect(() => () => setState({ fitScale: null }), []);

  const currentZoom = () => {
    const s = getState();
    return s.zoom === 'fit' ? Math.min(1, (size.w - 56) / s.viewport) : s.zoom;
  };

  return { size, scrollView, seamReach, measureScrollView, zoom, currentZoom };
}

export type CanvasPane = ReturnType<typeof useCanvasSize>;
