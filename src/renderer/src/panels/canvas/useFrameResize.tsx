import { useEffect, useRef, useState } from 'react';
import type { StyleScope } from '@shared/types';
import { getState, saveLocal, scopeAtWidth, setState } from '../../store';
import { Tooltip } from '../../components/Tooltip';
import { clampViewport, frameKeyResize, VIEWPORT_LIMITS, type FrameSide } from '../../lib/layout';
import type { CanvasSite } from './useCanvasSite';
import type { Drops } from './useDrops';
import type { FrameLoading } from './useFrameLoad';
import type { CanvasPane } from './useCanvasSize';

/** Resizes the frame by the handles at its sides. */
export function useFrameResize(canvas: { site: CanvasSite; drops: Drops; load: FrameLoading; pane: CanvasPane }) {
  const { url, viewport } = canvas.site;
  const { resizeDrag, dragging, setDragging } = canvas.drops;
  const { initialSrc } = canvas.load;
  const { zoom } = canvas.pane;

  /** Resizing the frame by a handle, which alone lights the handles (a section drag does not). */
  const [resizing, setResizing] = useState<'left' | 'right' | null>(null);

  // Drag-to-resize viewport. The frame stays centered, so both edges follow the pointer, within the widths the
  // toolbar's width field accepts. The handle captures the pointer (as the panel splitters do), so the drag always
  // hears its release; the width is remembered once, for the opening it was made in. One drag at a time: a second
  // pointer, or one pressed during a block reorder, is ignored.
  const startResize = (e: React.PointerEvent<HTMLDivElement>, side: FrameSide) => {
    if (e.button !== 0 || resizeDrag.current || dragging) return;
    e.preventDefault();
    // A drag takes over from arrow keys on the handle: it is the one resize Escape puts back.
    endKeyResize();
    e.currentTarget.setPointerCapture(e.pointerId);
    // Escape puts the width back where the drag found it, and what the Style section styled with it (#4139).
    const onKey = (ev: KeyboardEvent) => {
      const d = resizeDrag.current;
      if (ev.key !== 'Escape' || !d) return;
      ev.preventDefault();
      ev.stopPropagation();
      d.changed = false;
      setState({ viewport: d.from, styleScope: d.scope });
      endResize();
    };
    window.addEventListener('keydown', onKey, true);
    resizeDrag.current = {
      el: e.currentTarget,
      pointer: e.pointerId,
      x: e.clientX,
      from: getState().viewport,
      scope: getState().styleScope,
      zoom,
      opening: getState().snapshot?.workspaceKey,
      changed: false,
      onKey
    };
    setDragging(true);
    setResizing(side);
  };
  const moveResize = (e: React.PointerEvent<HTMLDivElement>, side: FrameSide) => {
    const d = resizeDrag.current;
    if (d?.pointer !== e.pointerId) return;
    // Another project opened under the drag: it is not this one's to resize.
    if (getState().snapshot?.workspaceKey !== d.opening) return endResize();
    const w = clampViewport(d.from + ((e.clientX - d.x) / d.zoom) * 2 * (side === 'right' ? 1 : -1));
    if (w === getState().viewport) return;
    // One size styled follows the width from the size the drag began in, so crossing into another size and back
    // returns to it rather than to All sizes.
    setState({ viewport: w, styleScope: scopeAtWidth(d.scope, w) });
    d.changed = true;
  };
  /** End the resize in progress, if any (only `pointer`'s, when given): on release, or when its handle goes away. */
  const endResize = (pointer?: number) => {
    const d = resizeDrag.current;
    if (!d || (pointer !== undefined && d.pointer !== pointer)) return;
    resizeDrag.current = null;
    window.removeEventListener('keydown', d.onKey, true);
    setDragging(false);
    setResizing(null);
    if (d.el.isConnected && d.el.hasPointerCapture(d.pointer)) d.el.releasePointerCapture(d.pointer);
    if (d.changed && getState().snapshot?.workspaceKey === d.opening) saveLocal({ viewport: getState().viewport });
  };
  // The handles go with the frame (the preview restarting, the project closing) and the canvas: a drag they held
  // ends where it is, so the frame never stays unclickable behind a drag nobody can release.
  const frameShown = !!(url && initialSrc);
  useEffect(() => {
    if (!frameShown) {
      endResize();
      endKeyResize();
    }
  }, [frameShown]); // eslint-disable-line react-hooks/exhaustive-deps
  // Arrow keys on a handle make one resize, as a drag does (#4139): it holds the width and the scope it began with
  // until the handle loses focus (or Enter), so stepping across a size and back returns to the size it started in, and
  // Escape puts both back.
  const keyResize = useRef<{ from: number; scope: StyleScope; onKey: (ev: KeyboardEvent) => void } | null>(null);
  const endKeyResize = () => {
    const k = keyResize.current;
    if (!k) return;
    keyResize.current = null;
    window.removeEventListener('keydown', k.onKey, true);
  };
  const keyResizeStep = (side: FrameSide, key: string) => {
    const w = frameKeyResize(side, key, getState().viewport);
    if (w === null) return;
    if (!keyResize.current) {
      const onKey = (ev: KeyboardEvent) => {
        const k = keyResize.current;
        if (ev.key !== 'Escape' || !k) return;
        ev.preventDefault();
        ev.stopPropagation();
        setState({ viewport: k.from, styleScope: k.scope });
        saveLocal({ viewport: k.from });
        endKeyResize();
      };
      window.addEventListener('keydown', onKey, true);
      keyResize.current = { from: getState().viewport, scope: getState().styleScope, onKey };
    }
    setState({ viewport: w, styleScope: scopeAtWidth(keyResize.current.scope, w) });
    saveLocal({ viewport: w });
  };
  const endResizes = () => {
    endResize();
    endKeyResize();
  };
  useEffect(() => endResizes, []); // eslint-disable-line react-hooks/exhaustive-deps
  const frameHandle = (side: FrameSide) => (
    <Tooltip label="Resize the preview" state="Drag, or use the arrow keys" side="top">
      <div
        // Only the edge being dragged lights up (a block reorder lights neither).
        className={`frame-handle ${side}${resizing === side ? ' dragging' : ''}`}
        tabIndex={0}
        role="separator"
        aria-orientation="vertical"
        aria-valuenow={viewport}
        aria-valuemin={VIEWPORT_LIMITS.min}
        aria-valuemax={VIEWPORT_LIMITS.max}
        aria-valuetext={`${viewport} pixels`}
        aria-label={`Preview width, ${side} edge`}
        onPointerDown={(e) => startResize(e, side)}
        onPointerMove={(e) => moveResize(e, side)}
        onPointerUp={(e) => endResize(e.pointerId)}
        onPointerCancel={(e) => endResize(e.pointerId)}
        onLostPointerCapture={(e) => endResize(e.pointerId)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') return endKeyResize();
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          // Not under a drag: the pointer has the width.
          if (!resizeDrag.current) keyResizeStep(side, e.key);
        }}
        onBlur={endKeyResize}
      />
    </Tooltip>
  );

  return { resizing, frameShown, frameHandle };
}

export type FrameResize = ReturnType<typeof useFrameResize>;
