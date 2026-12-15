import { getState } from '../../store';
import { selectOnPage } from '../../lib/actions';
import { clickPickPanel } from '../../lib/right-rail';
import { headerClip, outsideRoom, TAG_H, tagBeside, tagInside, tagPlace } from '../../lib/header-clip';
import { TAG_MAX_W, TAG_TALL, tagWidth, kindIcon } from './SelectionChrome';
import type { OverlayState } from '../../store';
import type { CanvasSite } from './useCanvasSite';
import type { HoverMarks } from './useHoverMarks';
import type { FrameLayout } from './useFrameLayout';
import type { PageTracking } from './usePageTracking';
import type { PageVisits } from './usePageVisits';
import type { ChromeBasis } from './chromeBasis';
import type { OverlayOutlines } from './overlayOutlines';
import type { OverlayControls } from './overlayControls';

/** The name of what the pointer is over, on its outline. */
export function HoverName(canvas: {
  overlay: OverlayState;
  site: CanvasSite;
  hovers: HoverMarks;
  layout: FrameLayout;
  tracking: PageTracking;
  visits: PageVisits;
  basis: ChromeBasis;
  outlines: OverlayOutlines;
  controls: OverlayControls;
}) {
  const { hover, rects } = canvas.overlay;
  const { state } = canvas.site;
  const { tagHidden, overTag } = canvas.hovers;
  const { frameH } = canvas.layout;
  const { leaveHoverChrome } = canvas.tracking;
  const { pagePick } = canvas.visits;
  const { z, frameW, hoverLabel, toBox } = canvas.basis;
  const { hovering, hovBoxes, hovLeaf, hovTag } = canvas.outlines;
  const { hovHeaders, placedAdds } = canvas.controls;

  return (
    <>
      {/* The hovered element's name, in a box of its own after the outlines of the selection and its parts, so
                  none of them is drawn across it (#4940). */}
      {hovering &&
        hovBoxes.slice(0, 1).map((b) => {
          // A tall container carries its name inside its top-left corner (kept in view when its top has
          // scrolled out of the page); a short element, and a leaf of any height (text, a button, a picture),
          // whose content the name would cover, above it, or below when it sits at the top of the page (#905).
          // A leaf with no room either side (as tall as the visible page) keeps it inside, so it is still shown.
          const tall = b.height >= TAG_TALL && (!hovLeaf || (b.top < 24 && b.top + b.height + 20 > frameH * z));
          // Near the page's right edge the name is anchored to the element's right, so the page edge never cuts it.
          const nearEdge = b.left + TAG_MAX_W > frameW && b.left + b.width > frameW / 2;
          // Kept off the header too: below it, inside the part of the element that shows, or not shown.
          const placed = !tagHidden ? tagPlace(b, tall, hovHeaders, nearEdge) : null;
          // Only where the whole name fits: a tab that would show as a sliver at the frame's foot, or inside a
          // box too narrow for a readable name, is left out and the outline stands alone.
          const tagTop = placed?.at === 'inside' ? b.top + placed.top : placed?.at === 'below' ? b.top + b.height - 2 : b.top + 2 - TAG_H;
          const span = Math.min(b.left + b.width, frameW) - Math.max(b.left, 0) - 2;
          const fits = placed && (tagTop < 0 || tagTop + TAG_H > frameH * z || (placed.at === 'inside' && span < 48)) ? null : placed;
          // Outside its element, kept off the text and pictures around it too: at the other end of that edge, or
          // on the other side (#4940).
          const beside =
            fits && fits.at !== 'inside' && state && hover
              ? tagBeside(
                  b,
                  tagWidth(hoverLabel(state, hover)),
                  { at: fits.at, right: nearEdge },
                  { width: frameW, height: frameH * z },
                  hovHeaders,
                  (rects.nearby ?? []).map(toBox),
                  // The Add buttons, 22px dots centred where they are placed.
                  placedAdds.map(({ at }) => ({ left: at.left - 11, top: at.top - 11, width: 22, height: 22 }))
                )
              : null;
          // Inside a container, kept off its own words and pictures too: the other corner of its top, a corner of
          // its foot, or no name at all, the outline standing alone. A leaf kept inside (no room either side)
          // is all content, so it keeps its corner.
          const insideAt =
            fits?.at === 'inside' && !hovLeaf && state && hover
              ? tagInside(
                  b,
                  Math.min(TAG_MAX_W, tagWidth(hoverLabel(state, hover))),
                  { top: fits.top, right: nearEdge },
                  { width: frameW, height: frameH * z },
                  hovHeaders,
                  (rects.within ?? []).map(toBox),
                  placedAdds.map(({ at }) => ({ left: at.left - 11, top: at.top - 11, width: 22, height: 22 }))
                )
              : undefined;
          const place = beside
            ? { at: beside.at }
            : insideAt
              ? { at: 'inside' as const, top: insideAt.top }
              : insideAt === null
                ? null
                : fits;
          const right = beside ? beside.right : insideAt ? insideAt.right : nearEdge;
          const inside = place?.at === 'inside';
          // A tab on the outline: its edge lies on the outline's inner (coloured) keyline, 1px in from the box,
          // so the two read as one line. Inside, it hangs from the top edge (or, kept in view under a header,
          // from the side edge alone: pinned); outside, it stands on the top edge or hangs from the bottom one.
          const pinned = place?.at === 'inside' && place.top > 1;
          // A part flush with the frame's edge is outlined a few pixels past it: the tab keeps inside the frame.
          const side = right ? { left: 'auto', right: Math.max(1, b.left + b.width - frameW + 1) } : { left: Math.max(1, 1 - b.left) };
          // Never wider than the frame leaves on its side (nor, inside, than its own box), so a long name ends
          // in an ellipsis, not at an edge.
          const room = Math.min(TAG_MAX_W, inside ? span : outsideRoom(b, right, frameW));
          const tagAt = {
            ...side,
            maxWidth: room,
            top: place?.at === 'inside' ? place.top : place?.at === 'above' ? 2 - TAG_H : b.height - 2
          };
          const tagClass = `ov-label${inside ? (pinned ? ' pinned' : '') : place?.at === 'above' ? ' outside' : ' outside below'}${right ? ' right' : ''}`;
          return (
            place && (
              <div key="name" className="ov-box ov-hover-name" style={{ ...b, clipPath: headerClip(hovHeaders, b) }}>
                {/* Outside its element the name is hoverable (WCAG 1.4.13): the pointer can rest on it without the
                            hover moving on, and a click there selects what it names, as a click on the element would. */}
                <span
                  className={tagClass}
                  style={tagAt}
                  onClick={
                    inside
                      ? undefined
                      : () => {
                          overTag.current = false;
                          pagePick();
                          if (hover) selectOnPage(hover, clickPickPanel(getState()) ?? {});
                        }
                  }
                  onPointerEnter={() => (overTag.current = true)}
                  onPointerLeave={leaveHoverChrome}
                >
                  {state && hover && (
                    <>
                      {kindIcon(state, hover, hovTag)}
                      <span className="ov-label-text">{hoverLabel(state, hover)}</span>
                    </>
                  )}
                </span>
              </div>
            )
          );
        })}
    </>
  );
}
