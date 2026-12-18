import type { CSSProperties } from 'react';
import type { InsertSpec } from '@shared/insert-search';
import { layoutShape } from '../lib/layout-shape';

/** A pushpin drawn solid, once on a 12px grid and once on whole pixels of an 8px one, so each holds its shape at its
 *  size where an outlined glyph, or one shape scaled to both, blurs. The host shows the one its size takes. */
const PIN = (
  <>
    <svg className="pin-lg" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M3.5 1h5v1.2h-1v3.3l2 2.1v1h-7v-1l2-2.1V2.2h-1zM5.4 8.6h1.2L6 11.8z" />
    </svg>
    <svg className="pin-sm" viewBox="0 0 8 8" aria-hidden="true">
      <path d="M2 0h4v1H5v3h2v1H1V4h2V1H2zM3 5h2v1L4 8 3 6z" />
    </svg>
  </>
);

/**
 * A wireframe of a column layout, in the manner of Insert's section sketches; nothing for what is not a layout. It is
 * the picture of a layout wherever one is offered (Insert's Column layouts and its search, the canvas's + popover),
 * each host setting only its size. Its shape is said in words by layoutWords, for anyone who can't see it. `off`: the
 * place a click would put it refuses it, so it is drawn unavailable.
 */
export function LayoutSketch({ spec, off = false }: { spec: InsertSpec; off?: boolean }) {
  const shape = layoutShape(spec);
  if (!shape) return null;
  // A Row's items are as wide as their content, packed at the start with the rest of the row empty, so it never reads
  // as columns that fill it.
  if (shape.kind === 'row')
    return (
      <span className={`layout-sketch row${off ? ' off' : ''}`} aria-hidden="true">
        <i style={{ width: '26%' }} />
        <i style={{ width: '16%' }} />
        <i style={{ width: '21%' }} />
      </span>
    );
  // One row of cells takes a track each, as wide as its share, so the gaps fall only between cells: on twelve tracks the
  // eleven gaps would eat a small sketch's width and even out a 5 / 7 split.
  const flat = shape.rows === 1 && !shape.tracks;
  return (
    <span
      className={`layout-sketch${shape.tracks ? ' tracks' : ''}${shape.empty ? ' empty' : ''}${off ? ' off' : ''}`}
      aria-hidden="true"
      // The tracks, when drawn, are a thin rule of ticks under the cells, as tall as the host sets (--layout-ticks).
      style={
        {
          gridTemplateColumns: flat ? shape.cells.map((c) => `${c.across}fr`).join(' ') : `repeat(${shape.columns}, 1fr)`,
          gridTemplateRows: shape.tracks ? '1fr var(--layout-ticks, 3px)' : `repeat(${shape.rows}, 1fr)`
        } as CSSProperties
      }
    >
      {shape.cells.map((c, i) => (
        <i
          key={i}
          className={c.pinned ? 'pinned' : undefined}
          style={flat ? undefined : { gridColumn: `span ${c.across}`, gridRow: `span ${c.down}` }}
        >
          {/* Where the sketch is large enough to hold it (a host shows it), a pin on the block that stays in view. */}
          {c.pinned && PIN}
        </i>
      ))}
      {shape.tracks && [...Array(shape.columns)].map((_, i) => <i key={`t${i}`} className="track" />)}
    </span>
  );
}
