/**
 * The handles the Clip shape editor draws over its sample (#4523), and what dragging one does to the shape. Positions are
 * percentages of the sample, which has the element's own shape (`ratio`, its width over its height), so a handle sits
 * where the shape's edge is on the element. A circle's radius is a percentage of the box's diagonal over √2, as CSS
 * reads it, so it is measured against the sample's real proportions.
 */
import { MAX_POLYGON_POINTS, MIN_POLYGON_POINTS, type ClipShape } from '@shared/clip-path';

export interface ClipHandle {
  id: string;
  /** What the handle moves, as its button names it. */
  name: string;
  /** Where it is, in percent of the sample across and down; a radius can reach past the sample's edge. */
  x: number;
  y: number;
  /** A center or a vertex: the point itself, not a size around one. */
  point: boolean;
}

/** The smallest gap a drag leaves between two edges of an inset, and the smallest radius it leaves a circle or ellipse. */
const MIN_SIZE = 1;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
/** Handle positions are kept to a tenth of a percent: finer than a pointer can place them. */
const tenth = (n: number) => Math.round(n * 10) / 10;

/** What a circle's percentage radius is measured against, in the sample's units (its height is 1). */
const circleBase = (ratio: number) => Math.hypot(ratio, 1) / Math.SQRT2;

/** A circle's radius in the sample's units (its height is 1), `closest-side` worked out from its center. */
export function circleRadius(shape: Extract<ClipShape, { kind: 'circle' }>, ratio: number): number {
  if (shape.r !== 'closest-side') return (shape.r / 100) * circleBase(ratio);
  const cx = (shape.x / 100) * ratio;
  const cy = shape.y / 100;
  return Math.max(0, Math.min(cx, ratio - cx, cy, 1 - cy));
}

/** The handles a shape has, in the order the keyboard reaches them. */
export function clipHandles(shape: ClipShape, ratio: number): ClipHandle[] {
  switch (shape.kind) {
    case 'none':
      return [];
    case 'inset': {
      const midX = (shape.left + 100 - shape.right) / 2;
      const midY = (shape.top + 100 - shape.bottom) / 2;
      return [
        { id: 'top', name: 'Top edge', x: midX, y: shape.top, point: false },
        { id: 'right', name: 'Right edge', x: 100 - shape.right, y: midY, point: false },
        { id: 'bottom', name: 'Bottom edge', x: midX, y: 100 - shape.bottom, point: false },
        { id: 'left', name: 'Left edge', x: shape.left, y: midY, point: false }
      ];
    }
    case 'circle': {
      const r = circleRadius(shape, ratio);
      return [
        { id: 'center', name: 'Center', x: shape.x, y: shape.y, point: true },
        { id: 'r', name: 'Radius', x: shape.x + (r / ratio) * 100, y: shape.y, point: false }
      ];
    }
    case 'ellipse':
      return [
        { id: 'center', name: 'Center', x: shape.x, y: shape.y, point: true },
        { id: 'rx', name: 'Width', x: shape.x + shape.rx, y: shape.y, point: false },
        { id: 'ry', name: 'Height', x: shape.x, y: shape.y + shape.ry, point: false }
      ];
    case 'polygon':
      return shape.points.map(([x, y], i) => ({ id: `p${i}`, name: `Point ${i + 1}`, x, y, point: true }));
  }
}

/**
 * The shape with one handle moved to (`x`, `y`), in percent of the sample: an edge stops short of the one across from
 * it, a point stays inside the box, and a radius never shrinks to nothing.
 */
export function moveClipHandle(shape: ClipShape, id: string, x: number, y: number, ratio: number): ClipShape {
  const px = tenth(clamp(x, 0, 100));
  const py = tenth(clamp(y, 0, 100));
  switch (shape.kind) {
    case 'none':
      return shape;
    case 'inset':
      switch (id) {
        // Never past the edge across from it, nor below 0 where that edge is already nearer than the gap.
        case 'top':
          return { ...shape, top: clamp(py, 0, Math.max(0, 100 - shape.bottom - MIN_SIZE)) };
        case 'bottom':
          return { ...shape, bottom: clamp(tenth(100 - py), 0, Math.max(0, 100 - shape.top - MIN_SIZE)) };
        case 'left':
          return { ...shape, left: clamp(px, 0, Math.max(0, 100 - shape.right - MIN_SIZE)) };
        case 'right':
          return { ...shape, right: clamp(tenth(100 - px), 0, Math.max(0, 100 - shape.left - MIN_SIZE)) };
      }
      return shape;
    case 'circle': {
      // A fitted circle moved keeps the size it has: fitted to the sides it nears, it would shrink to nothing at an edge.
      if (id === 'center')
        return shape.r === 'closest-side'
          ? { kind: 'circle', r: clamp(tenth((circleRadius(shape, ratio) / circleBase(ratio)) * 100), MIN_SIZE, 100), x: px, y: py }
          : { ...shape, x: px, y: py };
      if (id !== 'r') return shape;
      // The pointer's distance from the center, in the sample's own units, wherever the pointer is.
      const d = Math.hypot(((x - shape.x) / 100) * ratio, (y - shape.y) / 100);
      return { ...shape, r: clamp(tenth((d / circleBase(ratio)) * 100), MIN_SIZE, 100) };
    }
    case 'ellipse':
      if (id === 'center') return { ...shape, x: px, y: py };
      if (id === 'rx') return { ...shape, rx: clamp(tenth(Math.abs(x - shape.x)), MIN_SIZE, 100) };
      if (id === 'ry') return { ...shape, ry: clamp(tenth(Math.abs(y - shape.y)), MIN_SIZE, 100) };
      return shape;
    case 'polygon': {
      const at = Number(id.slice(1));
      if (!/^p\d+$/.test(id) || at >= shape.points.length) return shape;
      return { ...shape, points: shape.points.map((p, i) => (i === at ? [px, py] : p)) };
    }
  }
}

/** The shape with a handle moved by (`dx`, `dy`) percent from where it is: what an arrow key does. */
export function nudgeClipHandle(shape: ClipShape, id: string, dx: number, dy: number, ratio: number): ClipShape {
  const h = clipHandles(shape, ratio).find((c) => c.id === id);
  return h ? moveClipHandle(shape, id, h.x + dx, h.y + dy, ratio) : shape;
}

/** A polygon with a new point halfway along the edge after point `after` (to the next, or back to the first). */
export function addPolygonPoint(shape: Extract<ClipShape, { kind: 'polygon' }>, after: number): ClipShape {
  if (shape.points.length >= MAX_POLYGON_POINTS) return shape;
  const i = clamp(after, 0, shape.points.length - 1);
  const [ax, ay] = shape.points[i];
  const [bx, by] = shape.points[(i + 1) % shape.points.length];
  const mid: [number, number] = [tenth((ax + bx) / 2), tenth((ay + by) / 2)];
  return { ...shape, points: [...shape.points.slice(0, i + 1), mid, ...shape.points.slice(i + 1)] };
}

/** A polygon without point `at`, while it keeps enough to be a shape. */
export function removePolygonPoint(shape: Extract<ClipShape, { kind: 'polygon' }>, at: number): ClipShape {
  if (shape.points.length <= MIN_POLYGON_POINTS || at < 0 || at >= shape.points.length) return shape;
  return { ...shape, points: shape.points.filter((_, i) => i !== at) };
}
