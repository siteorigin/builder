/**
 * The region selector of a canvas screenshot (#4538), opened by lib/canvas-capture: it covers the window, outlines the
 * page on the canvas, and takes the region dragged out over it. Escape, a right click, a press of the shortcut again,
 * leaving the window or using the application menu closes it without a capture; a click without a drag takes nothing
 * and leaves it open. Its Record choice (#4539) records the region instead (lib/canvas-recording): the page then shows
 * in Preview, so the author can work it while it records.
 */
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { clipRect, dragRect, takesRegion, type ScreenshotRect } from '@shared/chat-screenshots';
import { Camera, Video } from 'lucide-react';
import { api, getState, useStore } from '../store';
import { cancelRegionCapture, canvasArea, captureRegion, frameSettled } from '../lib/canvas-capture';
import { startRecording } from '../lib/canvas-recording';
import { setMode } from '../lib/actions';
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
  const [mode, setCaptureMode] = useState<'screenshot' | 'record'>('screenshot');
  const busy = useRef(false);
  const modes = useRef<HTMLDivElement>(null);
  /** Record the region rather than take it: the page shows in Preview, where it can be worked, before the drag. */
  const choose = (next: 'screenshot' | 'record') => {
    setCaptureMode(next);
    if (next !== 'record' || getState().mode !== 'edit') return;
    setMode('preview');
    // The canvas takes the room Preview gives it: the page is outlined where it shows once it holds still.
    void frameSettled().then(() => setArea(canvasArea()));
  };

  // The keyboard comes here, out of the page frame or the field that had it, so Escape reaches the selector.
  useEffect(() => ref.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    const measure = () => setArea(canvasArea());
    // The keyboard is the selector's while it is open, as a dialog's is: no key reaches the editor under it (a Tab or
    // F6 would move into it, Cmd/Ctrl+K open the command menu). Escape, or the shortcut pressed again, closes it.
    const key = (e: KeyboardEvent) => {
      // The Screenshot and Record choices take Tab between them, and arrows, Enter and Space as a button does.
      const own = e.target instanceof HTMLButtonElement && modes.current?.contains(e.target) ? e.target : null;
      e.stopPropagation();
      if (own && (e.key === 'Enter' || e.key === ' ') && !e.repeat) {
        e.preventDefault();
        return own.click();
      }
      if (e.key === 'Tab' || ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && own)) {
        e.preventDefault();
        const buttons = [...(modes.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
        const other = buttons.find((b) => b !== own) ?? buttons[0];
        other?.focus({ preventScroll: true });
        if (e.key !== 'Tab') other?.click();
        return;
      }
      e.preventDefault();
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
        if (mode === 'record')
          return void startRecording(drag).finally(() => {
            busy.current = false;
            setRect(null);
          });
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
          <div className="region-capture-bar">
            <div
              ref={modes}
              className="region-capture-modes"
              role="radiogroup"
              aria-label="Capture"
              onPointerDown={(e) => e.stopPropagation()}
              onPointerUp={(e) => e.stopPropagation()}
            >
              {(['screenshot', 'record'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={mode === m}
                  tabIndex={mode === m ? 0 : -1}
                  className={mode === m ? 'on' : undefined}
                  onClick={() => choose(m)}
                >
                  {m === 'screenshot' ? <Camera /> : <Video />}
                  {m === 'screenshot' ? 'Screenshot' : 'Record'}
                </button>
              ))}
            </div>
            <div className="region-capture-hint" role="status">
              {!area
                ? 'No page shows on the canvas. Press Esc to cancel'
                : mode === 'record'
                  ? 'Drag over the part of the page to record, or press Esc to cancel'
                  : 'Drag over the page to capture it for the AI, or press Esc to cancel'}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
