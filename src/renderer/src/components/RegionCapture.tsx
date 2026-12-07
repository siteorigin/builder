/**
 * The region selector of a canvas screenshot (#4538), opened by lib/canvas-capture: it covers the window, outlines the
 * page on the canvas, and takes the region dragged out over it. Escape, a right click, a press of the shortcut again,
 * leaving the window or using the application menu closes it without a capture; a click without a drag takes nothing
 * and leaves it open.
 */
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { clipRect, dragRect, takesRegion, type ScreenshotRect } from '@shared/chat-screenshots';
import { api, useStore } from '../store';
import { cancelRegionCapture, canvasArea, captureRegion } from '../lib/canvas-capture';
import './RegionCapture.css';

export function RegionCapture() {
  const asked = useStore((s) => s.regionCapture);
  return asked ? <Selector key={`${asked.workspaceKey}:${asked.conversationId}`} /> : null;
}

const px = (r: ScreenshotRect) => ({ left: r.x, top: r.y, width: r.width, height: r.height });

function Selector() {
  const ref = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState<ScreenshotRect | null>(() => canvasArea());
  const [start, setStart] = useState<{ x: number; y: number } | null>(null);
  const [rect, setRect] = useState<ScreenshotRect | null>(null);
  const [taking, setTaking] = useState(false);
  const busy = useRef(false);

  // The keyboard comes here, out of the page frame or the field that had it, so Escape reaches the selector.
  useEffect(() => ref.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    const measure = () => setArea(canvasArea());
    // The keyboard is the selector's while it is open, as a dialog's is: no key reaches the editor under it (a Tab or
    // F6 would move into it, Cmd/Ctrl+K open the command menu). Escape, or the shortcut pressed again, closes it.
    const key = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const toggle = (e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 's';
      if ((e.key === 'Escape' || toggle) && !e.repeat && !busy.current) cancelRegionCapture();
    };
    // Leaving the window closes it too: a region dragged out after coming back would start from a stale press.
    const blur = () => !busy.current && cancelRegionCapture();
    window.addEventListener('resize', measure);
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', blur);
    // So does the application menu, whose keys and bar never come through here (F10's menu, a menu bar command or
    // shortcut, Undo and Redo): what it does, it does with the selector gone, as after a click elsewhere.
    const off = [api.on('menu:command', blur), api.on('menu:open', blur), api.on('menu:history', blur)];
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', blur);
      for (const stop of off) stop();
    };
  }, []);

  const at = (e: React.PointerEvent) => ({ x: e.clientX, y: e.clientY });
  const clipped = (from: { x: number; y: number }, to: { x: number; y: number }) => (area ? clipRect(dragRect(from, to), area) : null);

  return (
    <div
      ref={ref}
      className={`region-capture${rect ? ' dragging' : ''}${taking ? ' taking' : ''}`}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label="Capture a region of the page for the AI"
      data-testid="region-capture"
      onContextMenu={(e) => {
        e.preventDefault();
        if (!busy.current) cancelRegionCapture();
      }}
      onPointerDown={(e) => {
        if (busy.current || e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        const p = at(e);
        setArea(canvasArea());
        setStart(p);
        setRect(null);
      }}
      onPointerMove={(e) => {
        if (!start || busy.current) return;
        setRect(clipped(start, at(e)));
      }}
      onPointerUp={(e) => {
        if (!start || busy.current) return;
        const drag = dragRect(start, at(e));
        setStart(null);
        if (!takesRegion(clipped(start, at(e)))) return setRect(null);
        busy.current = true;
        void captureRegion(
          drag,
          // Gone from the window at once, before the frames the capture waits for.
          () => flushSync(() => setTaking(true)),
          () => setTaking(false)
        ).finally(() => {
          busy.current = false;
          setRect(null);
        });
      }}
      onPointerCancel={() => {
        setStart(null);
        setRect(null);
      }}
    >
      {!taking && (
        <>
          {area && <div className="region-capture-area" style={px(area)} />}
          {rect && (
            <div className="region-capture-rect" style={px(rect)}>
              <span className="region-capture-size">
                {Math.round(rect.width)} × {Math.round(rect.height)}
              </span>
            </div>
          )}
          <div className="region-capture-hint" role="status">
            {area
              ? 'Drag over the page to capture it for the AI, or press Esc to cancel'
              : 'No page shows on the canvas. Press Esc to cancel'}
          </div>
        </>
      )}
    </div>
  );
}
