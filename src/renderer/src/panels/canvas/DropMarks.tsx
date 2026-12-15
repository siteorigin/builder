import { Ban, Info } from 'lucide-react';
import type { Drops } from './useDrops';
import type { ChromeBasis } from './chromeBasis';

/** Where what is being dragged would land, or why it can't. */
export function DropMarks(canvas: { drops: Drops; basis: ChromeBasis }) {
  const { reorder, imageDrop } = canvas.drops;
  const { reasonAt, dropBox, between, sameBox, toBox, treeShown, z } = canvas.basis;

  return (
    <>
      {reorder?.refused &&
        (() => {
          // Why a gap among its siblings can't take it, at the gap (the place a line would be).
          const why = 'Its Order style keeps it out of here at this size.';
          const r = reasonAt(dropBox(reorder.refused, reorder.clip), why, reorder.clip);
          return (
            <div className={`ov-drop-reason ${r.edge}`} style={r.style}>
              <Ban aria-hidden="true" />
              <span>{why}</span>
            </div>
          );
        })()}
      {reorder?.line &&
        (() => {
          const d = dropBox(reorder.line, reorder.clip);
          return (
            <div
              className={`ov-drop${d.vertical ? ' vertical' : ''}`}
              style={{ left: d.left, top: d.top, width: d.width, height: d.height }}
              role="presentation"
            />
          );
        })()}
      {between?.surfaces.map((sf) => (
        <div
          key={sf.key}
          className={`ov-box ov-slot-surface${!between.refused && sameBox(between.outline, sf.box) ? ' aimed' : ''}`}
          style={toBox(sf.box)}
          data-testid="insert-slot-surface"
          data-slot={sf.label}
        >
          <span>{sf.label}</span>
        </div>
      ))}
      {between?.outline && (
        <div
          className={`ov-box ov-drop-target${between.refused ? ' refused' : ''}`}
          style={toBox(between.outline)}
          data-testid="insert-drop-target"
        />
      )}
      {between?.outline &&
        between.refused &&
        (() => {
          // Why it can't go here, said at the place itself while the drag holds it (#652).
          const r = reasonAt(toBox(between.outline), between.refused, between.clip);
          return (
            <div className={`ov-drop-reason ${r.edge}`} style={r.style} data-testid="insert-drop-reason">
              <Ban aria-hidden="true" />
              <span>{between.refused}</span>
            </div>
          );
        })()}
      {between?.closed &&
        (() => {
          // Aimed inside a section that takes nothing new: the section, and why the line is outside it (#6365).
          const { box, why } = between.closed;
          const r = reasonAt(toBox(box), why, between.clip);
          return (
            <>
              <div className="ov-box ov-drop-closed" style={toBox(box)} />
              <div className={`ov-drop-reason closed ${r.edge}`} style={r.style} data-testid="insert-drop-closed">
                <Info aria-hidden="true" />
                <span>{why}</span>
              </div>
            </>
          );
        })()}
      {imageDrop?.outline && <div className="ov-box ov-image-drop" style={toBox(imageDrop.outline)} data-testid="image-drop-target" />}
      {between?.line &&
        (() => {
          const d = dropBox(between.line, between.clip);
          return (
            <div
              className={`ov-drop${d.vertical ? ' vertical' : ''}`}
              style={{ left: d.left, top: d.top, width: d.width, height: d.height }}
              role="presentation"
              data-testid="insert-drop-line"
            />
          );
        })()}
      {/* The place a drag over Layers points at (#4655): its list's outline, at least 4px tall so an empty row
                  shows, and the line at its gap. */}
      {treeShown?.outline && (
        <div
          className={`ov-box ov-drop-target${treeShown.for.refused ? ' refused' : ''}`}
          style={toBox(
            treeShown.outline.height * z < 4 ? { ...treeShown.outline, y: treeShown.outline.y - 2 / z, height: 4 / z } : treeShown.outline
          )}
          data-testid="tree-drop-target"
        />
      )}
      {treeShown?.line &&
        (() => {
          const d = dropBox(treeShown.line, treeShown.clip);
          return (
            <div
              className={`ov-drop${d.vertical ? ' vertical' : ''}`}
              style={{ left: d.left, top: d.top, width: d.width, height: d.height }}
              role="presentation"
              data-testid="tree-drop-line"
            />
          );
        })()}
    </>
  );
}
