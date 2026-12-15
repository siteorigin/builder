import { SquareDashed } from 'lucide-react';
import { treeFor } from '@shared/model';
import { slotLabel, type SlotTarget } from '@shared/slot-target';
import { dropLineBox } from '../../lib/edge-scroll';
import { headerClip, shownTop } from '../../lib/header-clip';
import { shownSlotsOf, slotRegionOf, shownEnd } from './slotRegion';
import type { OverlayState } from '../../store';
import type { CanvasSite } from './useCanvasSite';
import type { Drops } from './useDrops';
import type { FrameLayout } from './useFrameLayout';
import type { PageIssue } from './pageIssue';
import type { ChromeBasis } from './chromeBasis';
import type { OverlayControls } from './overlayControls';

/** The slots Layers points at, ringed on the page. */
export function SlotRegions(canvas: {
  overlay: OverlayState;
  site: CanvasSite;
  drops: Drops;
  layout: FrameLayout;
  issue: PageIssue;
  basis: ChromeBasis;
  controls: OverlayControls;
}) {
  const { slotHover, marks: markBoxes } = canvas.overlay;
  const { state, selection, mode, definitionMode, viewport } = canvas.site;
  const { slotTarget } = canvas.drops;
  const { frameH } = canvas.layout;
  const { staleFrame } = canvas.issue;
  const { between, treeShown, frameW, z, toBox, snap } = canvas.basis;
  const { headerBoxes } = canvas.controls;

  return (
    <>
      {/* The slots Layers points at (#6066), while nothing is being dragged: a dashed ring round what each holds,
                  kept clear of it, named on a tab. The one picked for Insert says so on a solid tab, with a line where
                  the next thing goes; a row the pointer is over shows its own quietly beside it. Never handles or a
                  solid outline: a slot is a place, not an element to style. */}
      {!between &&
        !treeShown &&
        !staleFrame &&
        state &&
        (() => {
          const shown = shownSlotsOf(slotHover, slotTarget, selection, mode, !!definitionMode);
          const frame = { left: 0, top: 0, right: frameW, bottom: frameH * z };
          const draw = (t: SlotTarget | null, picked: boolean) => {
            const n = t ? treeFor(state, t.owner)?.nodes[t.parentId] : undefined;
            const region =
              t && n?.kind === 'instance' ? slotRegionOf(t, shownEnd(state, t.owner, n.slots?.[t.slot] ?? [], viewport), markBoxes) : null;
            if (!t || !region) return null;
            const b = toBox(region.box);
            // The line after the last layer, when picked, gets a band of its own on that edge: centred in it, clear
            // of the layer above and the ring below, so the two never read as one heavy edge.
            const raw = picked && region.line ? toBox(region.line) : null;
            const vertical = !!raw && raw.height > raw.width;
            const band = 22;
            const after = raw ? (vertical ? (raw.left > b.left + b.width / 2 ? 'right' : 'left') : 'bottom') : null;
            // Kept clear of what it holds, a little further when picked.
            const pad = picked ? 8 : 6;
            const box = {
              left: b.left - (after === 'left' ? band : pad),
              top: b.top - pad,
              width: b.width + pad + (after === 'left' || after === 'right' ? band : pad),
              height: b.height + pad + (after === 'bottom' ? band : pad)
            };
            const mid = band / 2;
            const at =
              raw &&
              (after === 'bottom'
                ? { ...raw, top: b.top + b.height + mid - raw.height / 2 }
                : after === 'right'
                  ? { ...raw, left: b.left + b.width + mid - raw.width / 2 }
                  : { ...raw, left: b.left - mid - raw.width / 2 });
            // Left out while that end of the slot is out of sight: clamped to the frame's edge it would mark a wrong place.
            // Nor while a site header that stays in view covers it: pinned to the header's foot it would mark a wrong place too.
            const seen =
              !!at &&
              (vertical ? at.left >= 0 && at.left <= frameW : at.top >= 0 && at.top <= frameH * z) &&
              shownTop(at, headerBoxes) <= at.top;
            const line = at && seen ? dropLineBox(at, frame, snap) : null;
            const name = slotLabel(state, t);
            // The tab stands on the ring's top edge; with no room above it (the frame's top, or a site header that
            // stays in view) it hangs inside, and on a region whose top has gone under them it stays at the top of
            // what shows of it, so a tall slot keeps its name in view. The ring itself goes under the header.
            const shown = shownTop(box, headerBoxes);
            const above = shownTop({ ...box, top: box.top - 22, height: 22 }, headerBoxes) <= box.top - 22;
            const inside = !above;
            const pinned = shown > box.top && box.top + box.height - shown > 48 ? { top: shown - box.top } : undefined;
            return (
              <>
                <div
                  className={`ov-slot-region${picked ? ' picked' : ''}`}
                  style={{ ...box, clipPath: headerClip(headerBoxes, box) }}
                  data-testid={picked ? 'slot-region' : 'slot-region-hover'}
                  data-slot={name}
                >
                  <span className={`ov-slot-region-tag${inside ? ' inside' : ''}`} style={pinned}>
                    <SquareDashed aria-hidden="true" />
                    <span className="ov-label-text">{picked ? `Adding to ${name}` : name}</span>
                  </span>
                </div>
                {line && (
                  <div
                    className={`ov-drop${line.vertical ? ' vertical' : ''}`}
                    style={{ left: line.left, top: line.top, width: line.width, height: line.height }}
                    role="presentation"
                    data-testid="slot-region-line"
                  />
                )}
              </>
            );
          };
          return (
            <>
              {draw(shown.hover, false)}
              {draw(shown.picked, true)}
            </>
          );
        })()}
    </>
  );
}
