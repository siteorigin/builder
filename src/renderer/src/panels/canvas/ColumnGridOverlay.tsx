import type { CSSProperties } from 'react';
import { gridFill, gridNumberInk, type ColumnGridLayout } from '../../lib/column-grid';

/** The least room, in the canvas's pixels, from one column's start to the next's for each to carry its number. */
const NUMBER_ROOM = 22;

/**
 * The canvas's column grid (#4514): a band for each column over the whole height of the frame, in the frame's own
 * pixels (`scale`: the zoom), each edge snapped to a device pixel on its own so the bands keep their place at any zoom.
 * Never in the way: nothing in it can be pointed at or focused, and assistive technology passes over it. Numbers too
 * close together to read (many narrow columns, zoomed out) are left off, all of them, rather than drawn over each other.
 */
export function ColumnGridOverlay({
  layout,
  color,
  opacity,
  numbers,
  scale,
  snap
}: {
  layout: ColumnGridLayout;
  color: string;
  /** In percent. */
  opacity: number;
  numbers: boolean;
  scale: number;
  snap: (v: number) => number;
}) {
  const fill = gridFill(color, opacity / 100);
  const [first, second] = layout.columns;
  const numbered = numbers && (!second || (second.left - first.left) * scale >= NUMBER_ROOM);
  return (
    <div
      className="ov-grid"
      aria-hidden="true"
      data-testid="column-grid"
      style={{ '--grid-ink': color, '--grid-num-ink': gridNumberInk(color) } as CSSProperties}
    >
      {layout.columns.map((c, i) => {
        const left = snap(c.left * scale);
        const width = snap((c.left + c.width) * scale) - left;
        return (
          <div key={i} className="ov-grid-col" style={{ left, width, background: fill }}>
            {numbered && <span className="ov-grid-num">{i + 1}</span>}
          </div>
        );
      })}
    </div>
  );
}
