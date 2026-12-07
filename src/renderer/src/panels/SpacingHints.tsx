import { useEffect, useReducer, useSyncExternalStore } from 'react';
import type { ElementRef, ProjectState } from '@shared/types';
import { scopeForWidth } from '@shared/styles';
import type { FrameSpacing } from '../lib/payload';
import { groupTokens, spacingTarget } from '../lib/spacing-drag';
import {
  clipBand,
  hintBand,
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

/** A size tag's height, and roughly how wide each of its characters is, with its padding (see .ov-space-tag). */
const TAG_H = 20;
const TAG_CHAR = 7;
const TAG_PAD = 14;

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
  viewport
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
        const band = clipBand(hintBand(box, spacing, zoom, s), clip);
        if (!band) return null;
        const px = s.box === 'padding' ? spacing.padding[s.side] : spacing.margin[s.side];
        const text = hintText(target ? shownSide(state, target, shown, s) : undefined, px, names);
        // A side with no space is drawn as a line along its edge, as the handles draw one.
        const edge =
          band.width < 2 ? { ...band, left: band.left - 1, width: 2 } : band.height < 2 ? { ...band, top: band.top - 1, height: 2 } : null;
        const tag = tagAt(band, clip, { width: text.length * TAG_CHAR + TAG_PAD, height: TAG_H });
        return (
          <div key={`${s.box}-${s.side}`} data-side={`${s.box}-${s.side}`}>
            <div className={`ov-space-band hint ${s.box}${edge ? ' edge' : ''}`} style={edge ?? band} />
            <div className="ov-space-tag" style={tag}>
              {text}
            </div>
          </div>
        );
      })}
    </div>
  );
}
