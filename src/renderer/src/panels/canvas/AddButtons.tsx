import { Plus } from 'lucide-react';
import { Tooltip } from '../../components/Tooltip';
import { pointLabel } from '../../lib/inline-insert';
import { underHeader } from '../../lib/add-place';
import type { FrameSession } from './useFrameSession';
import type { HoverMarks } from './useHoverMarks';
import type { Drops } from './useDrops';
import type { PageTracking } from './usePageTracking';
import type { InsertDrags } from './useInsertDrag';
import type { OverlayControls } from './overlayControls';

/** The Add buttons on the selection and the hover, and where each would add. */
export function AddButtons(canvas: {
  frame: FrameSession;
  hovers: HoverMarks;
  drops: Drops;
  tracking: PageTracking;
  inserts: InsertDrags;
  controls: OverlayControls;
}) {
  const { canvasRef } = canvas.frame;
  const { overTag } = canvas.hovers;
  const { adding, addFocused } = canvas.drops;
  const { leaveHoverChrome } = canvas.tracking;
  const { closeAdd, openAdd } = canvas.inserts;
  const { placedAdds, headerBoxes } = canvas.controls;

  return (
    <>
      {placedAdds.map(({ p, box, at }) => {
        const label = pointLabel(p);
        return (
          <span key={p.key} className="ov-add-at">
            {/* Below a bottom edge's +, on the side the new section lands. */}
            <Tooltip label={label} side={p.side === 'after' ? 'bottom' : undefined}>
              <button
                type="button"
                className={`ov-add ${p.side}`}
                style={at}
                aria-label={label}
                aria-haspopup="dialog"
                aria-expanded={!!adding}
                data-testid="canvas-add"
                data-side={p.side}
                data-node={p.nodeId}
                data-slot={p.slot}
                onPointerEnter={() => (overTag.current = true)}
                onPointerLeave={leaveHoverChrome}
                onFocus={() => (addFocused.current = true)}
                onBlur={(e) => {
                  addFocused.current = false;
                  // Gone with its focus (its hover moved on): focus goes to the canvas.
                  const el = e.currentTarget;
                  requestAnimationFrame(() => {
                    const a = document.activeElement;
                    if (!el.isConnected && (!a || a === document.body)) canvasRef.current?.focus({ preventScroll: true });
                  });
                }}
                onClick={(e) => (adding ? closeAdd(true) : openAdd(p, e.currentTarget, at, box))}
              >
                <Plus aria-hidden="true" />
              </button>
            </Tooltip>
            {/* Where it lands, shown while the button is pointed at, focused or open: the edge it adds at, or the box it adds into. */}
            {p.side === 'inside' ? (
              <span className="ov-add-mark zone" style={box} aria-hidden="true" />
            ) : underHeader(p.side === 'before' ? box.top : box.top + box.height, box, headerBoxes) ? null : (
              <span
                className="ov-add-mark line"
                style={{ left: box.left, top: p.side === 'before' ? box.top : box.top + box.height, width: box.width }}
                aria-hidden="true"
              />
            )}
          </span>
        );
      })}
    </>
  );
}
