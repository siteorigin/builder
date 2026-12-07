import type { CSSProperties } from 'react';
import type { ColumnGridLayout } from '../../lib/column-grid';

/** `#rrggbb` at `alpha` (0 to 1), as `rgb(r g b / a)`. */
export function gridFill(color: string, alpha: number): string {
  const n = Number.parseInt(color.slice(1), 16);
  return `rgb(${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255} / ${Math.round(alpha * 1000) / 1000})`;
}

/**
 * The canvas's column grid (#4514): a band for each column over the whole height of the frame, in the frame's own
 * pixels (`scale`: the zoom), each edge snapped to a device pixel on its own so the bands keep their place at any zoom.
 * Never in the way: nothing in it can be pointed at or focused, and assistive technology passes over it.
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
  return (
    <div className="ov-grid" aria-hidden="true" data-testid="column-grid" style={{ '--grid-ink': color } as CSSProperties}>
      {layout.columns.map((c, i) => {
        const left = snap(c.left * scale);
        const width = snap((c.left + c.width) * scale) - left;
        return (
          <div key={i} className="ov-grid-col" style={{ left, width, background: fill }}>
            {numbers && <span className="ov-grid-num">{i + 1}</span>}
          </div>
        );
      })}
    </div>
  );
}
