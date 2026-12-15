import { headerClip } from '../../lib/header-clip';
import type { CanvasSite } from './useCanvasSite';
import type { OpenEdits } from './useOpenEdits';
import type { ArrivalCue } from './useArrivalCue';
import type { Drops } from './useDrops';
import type { ChromeBasis } from './chromeBasis';
import type { OverlayOutlines } from './overlayOutlines';
import type { OverlayControls } from './overlayControls';

/** The outlines of the hover, the revealed item, the selection and the part being styled. */
export function OutlineMarks(canvas: {
  site: CanvasSite;
  edits: OpenEdits;
  cues: ArrivalCue;
  drops: Drops;
  basis: ChromeBasis;
  outlines: OverlayOutlines;
  controls: OverlayControls;
}) {
  const { selection } = canvas.site;
  const { editing } = canvas.edits;
  const { arrival } = canvas.cues;
  const { insertDrop, imageDrop, reorder } = canvas.drops;
  const { arriving } = canvas.basis;
  const { hovering, hovBoxes, revBoxes, selBoxes, selHair, inkPaged, partBoxes } = canvas.outlines;
  const { hovHeaders, selHeaders } = canvas.controls;

  return (
    <>
      {hovering &&
        hovBoxes.map((b, i) => <div key={`h${i}`} className="ov-box ov-hover" style={{ ...b, clipPath: headerClip(hovHeaders, b) }} />)}
      {revBoxes.map((b, i) => (
        <div key={`r${i}`} className="ov-box ov-revealed" style={{ ...b, clipPath: headerClip(selHeaders, b) }} />
      ))}
      {/* Placing something new, the selection steps aside: the marks are where it goes, not what is picked. */}
      {!(insertDrop && !insertDrop.moving) &&
        !imageDrop &&
        selBoxes.map((b, i) => {
          const hair = selHair[i];
          const drawn = hair ?? b;
          return (
            // The arrival cue's box is a new one, so the next insertion's cue starts from its beginning. A hairline
            // keeps its key, so the ring takes its place when the element gains a size (#4515).
            <div
              key={i === 0 && arriving && !hair ? `s0-${arrival!.n}` : `s${i}`}
              className={`ov-box ov-selected${hair ? ' hairline' : ''}${i > 0 && selection?.itemPath?.length ? ' dim' : ''}${i === 0 && (reorder || insertDrop?.moving) ? ' moving' : ''}${i === 0 && editing ? ' editing' : ''}${i === 0 && arriving && !hair ? ' arriving' : ''}${inkPaged ? ' paged' : ''}`}
              style={{ ...drawn, clipPath: headerClip(selHeaders, drawn) }}
            />
          );
        })}
      {/* Over the selection's ring, so a part as large as the placement (its container) still shows apart from it. */}
      {partBoxes.map((b, i) => (
        <div key={`p${i}`} className="ov-box ov-style-part" style={{ ...b, clipPath: headerClip(selHeaders, b) }} />
      ))}
    </>
  );
}
