import { useSyncExternalStore } from 'react';
import type { ElementRef, ProjectState } from '@shared/types';
import { scopeForWidth } from '@shared/styles';
import type { FrameSpacing } from '../lib/payload';
import { chosenReach, reachVersion, subscribeReach } from '../lib/item-reach';
import { groupTokens, spacingTarget } from '../lib/spacing-drag';
import { shownSpacing } from '../lib/layout-drag';
import {
  clipBand,
  hintBand,
  hintSides,
  hintText,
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
  clip,
  spacing,
  zoom,
  viewport
}: {
  state: ProjectState;
  selection: ElementRef;
  /** The selected element's border box on screen, inside the overlay. */
  box: Rect;
  /** What the canvas shows of the page, from the overlay's origin: bands and their tags are kept inside it. */
  clip: Clip;
  spacing: FrameSpacing;
  zoom: number;
  viewport: number;
}) {
  useSyncExternalStore(subscribeSpacingHint, spacingHintVersion);
  useSyncExternalStore(subscribeReach, reachVersion);
  const prop = spacingHint();
  if (!prop) return null;
  const sides = hintSides(prop, spacing.rtl);
  if (!sides.length) return null;
  const target = spacingTarget(state, selection, chosenReach);
  const shown = scopeForWidth(viewport);
  const names = [...groupTokens(state, 'space'), ...groupTokens(state, 'container')];
  return (
    <div className="ov-space-hints" data-testid="spacing-hints" aria-hidden="true">
      {sides.map((s) => {
        const band = clipBand(hintBand(box, spacing, zoom, s), clip);
        if (!band) return null;
        const px = s.box === 'padding' ? spacing.padding[s.side] : spacing.margin[s.side];
        const text = hintText(target ? shownSpacing(state, target, shown, s.properties) : undefined, px, names);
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
