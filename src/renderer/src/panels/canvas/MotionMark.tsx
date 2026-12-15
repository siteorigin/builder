import { travels, type ScrollMotion } from '@shared/scroll-motion';
import type { ScrollMotionJump } from '../../lib/scroll-motion-preview';
import { pointAt, sits } from '../ScrollMotionControls';
import type { GraphNode } from '@shared/types';

/** The first words of the first heading (else the first plain text) inside container `id`, up to `max` characters. */
export function firstWords(nodes: Readonly<Record<string, GraphNode>>, id: string, max = 36): string | undefined {
  let fallback: string | undefined;
  const queue = [id];
  for (let i = 0; i < queue.length && i < 200; i++) {
    const n = Object.hasOwn(nodes, queue[i]) ? nodes[queue[i]] : undefined;
    if (!n) continue;
    if (n.kind === 'text' && typeof n.text === 'string' && n.text.trim()) {
      const words = n.text.trim().replace(/\s+/g, ' ');
      const cut = words.length > max ? `${words.slice(0, max - 1).trimEnd()}…` : words;
      if (typeof n.tag === 'string' && /^h[1-6]$/.test(n.tag)) return cut;
      fallback ??= cut;
    }
    if ('children' in n && Array.isArray(n.children)) queue.push(...n.children);
  }
  return fallback;
}

/** The key the canvas asks the page to measure a jump's container under (usePageTracking, syncTrack). */
export const MOTION_MARK_KEY = 'scroll-motion-jump';

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
type Box = { left: number; top: number; width: number; height: number };

const POINT_LABELS = { start: 'Start', midpoint: 'Midpoint', end: 'End' } as const;

/** How far past an edge of the canvas a box is, or nothing while some of it shows. */
function pastEdge(b: Box, height: number): 'below' | 'above' | null {
  if (b.top >= height - 2) return 'below';
  if (b.top + b.height <= 2) return 'above';
  return null;
}

/**
 * The container a scroll motion jump (#5056, #5936) left the page at, marked in Preview as the Inspector's figure draws
 * the motion: the container where it is now solid (the selection's outline), the place it comes to rest dashed, the
 * strip between them it has still to travel tinted with an arrow the way it goes, and a label naming it and saying where
 * it is. When the container is past the bottom or top of the canvas (a Start, where its top is just reaching the
 * screen), a dashed line along that edge marks where it is about to come in, and the label says so. Editor chrome only:
 * the page measures both boxes (bridge/rects.js, motionRestBox) and nothing is drawn on it. Gone once the page scrolls.
 */
export function MotionMark({
  jump,
  motion,
  name,
  excerpt,
  boxes,
  toBox,
  width,
  height
}: {
  jump: ScrollMotionJump;
  motion: ScrollMotion;
  /** The container's name, as the canvas names it elsewhere ("Stack"). */
  name: string;
  /** The first words of its first heading, when it has one: a generic name ("Stack") alone may be one of many. */
  excerpt?: string;
  boxes: Record<string, Rect>;
  toBox: (r: Rect) => Box;
  width: number;
  height: number;
}) {
  const nowRect = boxes[MOTION_MARK_KEY];
  if (!nowRect) return null;
  const restRect = boxes[`${MOTION_MARK_KEY}:rest`];
  const now = toBox(nowRect);
  const rest = restRect ? toBox(restRect) : null;
  // Only a rise or a slide travels: a scale grows in place and a fade stays where it is.
  const dx = rest && travels(motion.preset) && motion.preset !== 'rise' ? rest.left - now.left : 0;
  const dy = rest && motion.preset === 'rise' ? rest.top - now.top : 0;
  const differs =
    !!rest && (Math.abs(dx) >= 1 || Math.abs(dy) >= 1 || Math.abs(rest.width - now.width) >= 2 || Math.abs(rest.height - now.height) >= 2);
  // Past an edge only while its resting place is too: a rise whose place already shows is drawn where it is.
  const nowEdge = pastEdge(now, height);
  const edge = nowEdge && (!differs || !rest || pastEdge(rest, height) === nowEdge) ? nowEdge : null;
  // The strip it has still to travel: between its edge now and the same edge at rest.
  const strip =
    dy < -1
      ? { left: now.left, top: rest!.top, width: now.width, height: Math.min(-dy, Math.max(0, height - rest!.top)) }
      : Math.abs(dx) >= 1
        ? { left: dx < 0 ? rest!.left : now.left + now.width, top: now.top, width: Math.abs(dx), height: now.height }
        : null;
  // The arrow, across the strip where it is long enough to show one, near the container's start edge so it never lies
  // over the middle of its content.
  // It starts a little inside the container's leading edge, so even a short way gets an arrow long enough to read,
  // crossing that edge to its resting place.
  const arrow = (() => {
    if (!strip || edge) return null;
    if (dy < -1) {
      const x = now.left + Math.min(28, now.width / 2);
      const y1 = Math.min(now.top + 4, height - 3);
      const y2 = rest!.top + 1;
      // Only an arrow long enough to say which way, once it is cut to the canvas.
      return y1 - y2 >= 6 ? { x1: x, y1, x2: x, y2 } : null;
    }
    if (Math.abs(dx) >= 6) {
      // In the part of it the canvas shows.
      const visTop = Math.max(0, now.top);
      const visH = Math.max(0, Math.min(now.top + now.height, height) - visTop);
      const y = visTop + Math.min(28, visH / 2);
      return dx < 0
        ? { x1: now.left + 4, y1: y, x2: rest!.left + 1, y2: y }
        : { x1: now.left + now.width - 4, y1: y, x2: rest!.left + rest!.width - 1, y2: y };
    }
    return null;
  })();
  const head = (a: NonNullable<typeof arrow>, side: number) => {
    const angle = Math.atan2(a.y2 - a.y1, a.x2 - a.x1);
    return `${a.x2 - 6 * Math.cos(angle + side * 0.55)},${a.y2 - 6 * Math.sin(angle + side * 0.55)}`;
  };
  // The top of what shows of it: its resting place, where that is above it on the canvas.
  const top = Math.min(now.top, differs && rest ? rest.top : now.top);
  const LABEL_H = 40;
  // Above the container where there is room, else inside its top edge; at the edge it is past, when it is.
  const labelTop =
    edge === 'below'
      ? height - LABEL_H - 10
      : edge === 'above'
        ? 10
        : top >= LABEL_H + 8
          ? top - LABEL_H - 6
          : Math.min(Math.max(8, top + 8), height - LABEL_H - 8);
  const labelLeft = Math.max(8, Math.min(now.left, width - 340));
  const where = sits(jump, motion);
  const at = POINT_LABELS[jump.point];
  const detail =
    jump.status === 'clamped'
      ? `As near its ${at.toLowerCase()} as the page scrolls: ${where}`
      : jump.status === 'moved'
        ? `Where the page settled: ${where}`
        : `${at}, ${pointAt(motion, jump.point)}% into view: ${where}`;
  // A rise or a slide shows only the part of its resting place the container doesn't cover: drawn whole, its sides
  // would run beside the container's own as a double line. A scale shows all of it, around the container.
  const restClip =
    dy < -1
      ? `inset(-4px -4px calc(100% - ${-dy}px) -4px)`
      : dx < -1
        ? `inset(-4px calc(100% - ${-dx}px) -4px -4px)`
        : dx > 1
          ? `inset(-4px -4px -4px calc(100% - ${dx}px))`
          : undefined;
  return (
    <div className="motion-mark" aria-hidden="true">
      {/* Past an edge, the line along it stands for all of it. */}
      {!edge && differs && rest && <div className="motion-mark-rest" style={{ ...rest, clipPath: restClip }} />}
      {!edge && strip && <div className="motion-mark-strip" style={strip} />}
      {!edge && <div className="motion-mark-now" style={now} />}
      {edge && (
        <div
          className={`motion-mark-edge ${edge}`}
          style={{ left: Math.max(0, now.left), width: Math.min(now.width, width - Math.max(0, now.left)) }}
        />
      )}
      {arrow && (
        <svg className="motion-mark-way" width={width} height={height}>
          <line x1={arrow.x1} y1={arrow.y1} x2={arrow.x2} y2={arrow.y2} />
          <polyline points={`${head(arrow, -1)} ${arrow.x2},${arrow.y2} ${head(arrow, 1)}`} />
        </svg>
      )}
      <div className="motion-mark-label" style={{ top: labelTop, left: labelLeft }}>
        <span className="name">
          {edge && (
            <svg viewBox="0 0 12 12" width={12} height={12}>
              <path d={edge === 'below' ? 'M6 2v8M2.5 6.5 6 10l3.5-3.5' : 'M6 10V2M2.5 5.5 6 2l3.5 3.5'} />
            </svg>
          )}
          {name}
          {excerpt && <span className="excerpt">{`“${excerpt}”`}</span>}
          {edge && <span className="where">{`is ${edge} the canvas`}</span>}
        </span>
        <span className="detail">{detail}</span>
      </div>
    </div>
  );
}
