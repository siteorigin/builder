import { useEffect, useReducer, useSyncExternalStore } from 'react';
import type { ElementRef, ProjectState } from '@shared/types';
import { scopeForWidth } from '@shared/styles';
import { boundaryOf, refExists, refFromDesc, studioRef, studioRefFromDesc } from '@shared/model';
import type { FrameCollapse, FrameSpacing } from '../lib/payload';
import { groupTokens, spacingTarget } from '../lib/spacing-drag';
import {
  clipBand,
  collapseEdge,
  collapseText,
  hintBand,
  hintCollapse,
  hintSides,
  hintText,
  shownSide,
  spacingHint,
  spacingHintVersion,
  subscribeSpacingHint,
  tagAt,
  type Clip,
  type Rect
} from '../lib/spacing-hint';
import { chromeLabel } from './canvas/SelectionChrome';

/** A size tag's height, and roughly how wide each of its characters is, with its padding (see .ov-space-tag). */
const TAG_H = 20;
const TAG_CHAR = 7;
const TAG_PAD = 14;
/** Room kept between a tag and either side of what the canvas shows (as tagAt keeps it), and between a collapsed
 *  margin's line and its tag. */
const TAG_ROOM = 8;
const TAG_GAP = 4;

/**
 * Where a collapsed margin's tag is centred, across its line at `y`: past it on the margin's side (`dir` -1 above, 1
 * below), clear of the line by a gap, or on the other side where what the canvas shows has no room for it there; null
 * where it has room on neither (the line is shown alone).
 */
function beside(y: number, dir: -1 | 1, clip: Clip): number | null {
  const off = TAG_H / 2 + TAG_GAP + 1;
  const fits = (c: number) => c - TAG_H / 2 >= clip.top + TAG_ROOM / 2 && c + TAG_H / 2 <= clip.bottom - TAG_ROOM / 2;
  const want = y + dir * off;
  return fits(want) ? want : fits(y - dir * off) ? y - dir * off : null;
}

/**
 * The name the canvas gives the box whose margin wins, when the page names it and it is still in the project: as the
 * selection chip would name it (a placed section by its placement, not the element its design draws it with), and in
 * Component Studio as one of the edited component's own nodes.
 */
function winnerName(state: ProjectState, c: FrameCollapse, studio: string | null): string | null {
  if (!c.desc) return null;
  const found = studio ? studioRefFromDesc(state, studio, c.desc) : refFromDesc(state, c.desc);
  const ref = found && studio ? studioRef(state, studio, found) : found;
  return ref && refExists(state, ref) ? chromeLabel(state, boundaryOf(state, ref)) : null;
}

/**
 * The sides a Style panel spacing row sets (#4512), marked on the selected box while the row is pointed at or focused:
 * a band for each, as the canvas's spacing handles draw them, with its size as the page computes it and the site style
 * it is set to, as the size the canvas shows has it. Drawn over the page only; it changes nothing.
 */
export function SpacingHints({
  state,
  selection,
  box,
  clipNow,
  scroller,
  spacing,
  zoom,
  viewport,
  studio = null
}: {
  state: ProjectState;
  selection: ElementRef;
  /** The selected element's border box on screen, inside the overlay. */
  box: Rect;
  /** What the canvas shows of the page now, from the overlay's origin: bands and their tags are kept inside it. */
  clipNow: () => Clip;
  /** The canvas's scrolling area: what it shows of the page changes as it scrolls, without a new report from the page. */
  scroller: HTMLElement | null;
  spacing: FrameSpacing;
  zoom: number;
  viewport: number;
  /** In Component Studio, the component being edited: the preview names its nodes in a context of its own. */
  studio?: string | null;
}) {
  useSyncExternalStore(subscribeSpacingHint, spacingHintVersion);
  const prop = spacingHint();
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!prop || !scroller) return;
    scroller.addEventListener('scroll', redraw, { passive: true });
    return () => scroller.removeEventListener('scroll', redraw);
  }, [prop, scroller]);
  if (!prop) return null;
  const clip = clipNow();
  const sides = hintSides(prop, spacing.rtl);
  if (!sides.length) return null;
  // The copy the page measured: a card picked in a list shows its own styles over the shared ones, whichever reach
  // the inspector writes at.
  const target = spacingTarget(state, selection, () => 'item');
  const shown = scopeForWidth(viewport);
  const names = [...groupTokens(state, 'space'), ...groupTokens(state, 'container')];
  return (
    <div className="ov-space-hints" data-testid="spacing-hints" aria-hidden="true">
      {sides.map((s) => {
        // A vertical margin that collapses into a larger one (#4513) takes no room of its own: its edge is marked, and
        // the tag says which margin the page shows instead.
        const collapse = hintCollapse(spacing, s);
        const band = clipBand(collapse ? collapseEdge(box, s.side as 'top' | 'bottom') : hintBand(box, spacing, zoom, s), clip);
        if (!band) return null;
        const px = s.box === 'padding' ? spacing.padding[s.side] : spacing.margin[s.side];
        const text = collapse
          ? collapseText(collapse, winnerName(state, collapse, studio))
          : hintText(target ? shownSide(state, target, shown, s) : undefined, px, names);
        // A side with no space is drawn as a line along its edge, as the handles draw one; a collapsed margin's always
        // runs along the edge, however little of it is on screen.
        const edge = collapse
          ? { ...band, top: band.top - 1, height: 2 }
          : band.width < 2
            ? { ...band, left: band.left - 1, width: 2 }
            : band.height < 2
              ? { ...band, top: band.top - 1, height: 2 }
              : null;
        // A long tag is cut short to what the canvas shows, rather than running off it.
        const room = Math.max(0, clip.right - clip.left - TAG_ROOM);
        const width = Math.min(text.length * TAG_CHAR + TAG_PAD, room);
        // A collapsed margin's tag sits beside its line, never over it: in the margin's own space, or on the box's side
        // of the line where the canvas has no room past it.
        const centre = collapse ? beside(band.top, s.side === 'top' ? -1 : 1, clip) : band.top;
        const tag = centre === null ? null : tagAt(collapse ? { ...band, top: centre } : band, clip, { width, height: TAG_H });
        return (
          <div key={`${s.box}-${s.side}`} data-side={`${s.box}-${s.side}`} data-collapsed={collapse ? '' : undefined}>
            <div className={`ov-space-band hint ${s.box}${edge ? ' edge' : ''}${collapse ? ' collapsed' : ''}`} style={edge ?? band} />
            {tag && (
              <div className="ov-space-tag" style={{ ...tag, maxWidth: Math.max(0, Math.min(room, clip.right - TAG_ROOM / 2 - tag.left)) }}>
                {text}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
