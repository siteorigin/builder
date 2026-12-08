/**
 * A drawing of each CSS cursor the Cursor style offers (shared/styles CURSORS), at 16px in the current color: the
 * system's own cursors differ by platform and can't be shown in a list, so each keyword has its own mark here.
 */
import type { ReactNode } from 'react';

/** An arrow pointer, filling the square. */
const ARROW = 'M3.5 2v10.5l2.6-2.5 1.8 4 1.7-.75-1.8-3.9H11.5z';
/** A smaller arrow at the top left, for a cursor that is an arrow with a sign beside it. */
const SMALL_ARROW = 'M2 1.5v8.25l2-1.9 1.35 3.05 1.3-.6-1.35-3H8.25z';
/** An arrow pointing up at an edge, turned for each side and corner. */
const TO_EDGE = 'M3.5 2.5h9M8 14V5M5 8l3-3 3 3';
/** A two-headed arrow, turned for each axis. */
const BOTH_WAYS = 'M8 1.75v12.5M5.5 4.25 8 1.75l2.5 2.5M5.5 11.75 8 14.25l2.5-2.5';
/** Two lines with an arrow out from each, turned for rows. */
const SPLIT = 'M7 2.5v11M9 2.5v11M1.75 8h3.5M10.75 8h3.5M3.25 6.5 1.75 8l1.5 1.5M12.75 6.5l1.5 1.5-1.5 1.5';

const turned = (d: string, deg: number): ReactNode => <path d={d} transform={deg ? `rotate(${deg} 8 8)` : undefined} />;

const GLYPHS: Record<string, ReactNode> = {
  auto: (
    <>
      <path d={SMALL_ARROW} />
      <path d="M10.5 6h3.5M10.5 14.5h3.5M12.25 6v8.5" />
    </>
  ),
  default: <path d={ARROW} />,
  none: <path d={ARROW} strokeDasharray="1.6 1.6" />,
  pointer: (
    <path d="M6.25 9.25V3.25a1.25 1.25 0 0 1 2.5 0V8M8.75 7.5a1.25 1.25 0 0 1 2.5 0v1M11.25 8a1.25 1.25 0 0 1 2.5 0v2.5a4.25 4.25 0 0 1-4.25 4.25H9A4 4 0 0 1 5.7 13L3.3 10a1.2 1.2 0 0 1 1.85-1.5l1.1 1.25" />
  ),
  help: (
    <>
      <path d={SMALL_ARROW} />
      <path d="M10.25 9a1.9 1.9 0 1 1 2.5 1.8c-.45.17-.6.45-.6.95M12.15 14.25v.01" />
    </>
  ),
  wait: <path d="M4.5 1.75h7M4.5 14.25h7M5.5 1.75V4.5L8 8l2.5-3.5V1.75M5.5 14.25V11.5L8 8l2.5 3.5v2.75" />,
  progress: (
    <>
      <path d={SMALL_ARROW} />
      <path d="M14.25 11.75a2.5 2.5 0 1 1-2.5-2.5" />
    </>
  ),
  'not-allowed': (
    <>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M3.95 12.05l8.1-8.1" />
    </>
  ),
  text: <path d="M6 2.25h4M6 13.75h4M8 2.25v11.5" />,
  crosshair: <path d="M8 1.5v4.75M8 9.75v4.75M1.5 8h4.75M9.75 8h4.75" />,
  cell: <path d="M6 2h4v4h4v4h-4v4H6v-4H2V6h4z" />,
  copy: (
    <>
      <path d={SMALL_ARROW} />
      <rect x="9.5" y="9" width="5" height="5" rx="1" />
      <path d="M12 10.25v2.5M10.75 11.5h2.5" />
    </>
  ),
  move: <path d="M8 1.5v13M1.5 8h13M6 3.5l2-2 2 2M6 12.5l2 2 2-2M3.5 6l-2 2 2 2M12.5 6l2 2-2 2" />,
  grab: (
    <path d="M5 8.5V4.25a1 1 0 0 1 2 0V8M7 7.75V3a1 1 0 0 1 2 0v4.75M9 7.75V3.5a1 1 0 0 1 2 0v4.5M11 8V5.5a1 1 0 0 1 2 0V10a4.5 4.5 0 0 1-4.5 4.5h-.75a4 4 0 0 1-3.2-1.6L2.8 10.6a1.1 1.1 0 0 1 1.75-1.35L5 9.8" />
  ),
  grabbing: (
    <path d="M4.5 9V7a1 1 0 0 1 2 0v.75M6.5 7.5V6.5a1 1 0 0 1 2 0v1.25M8.5 7.5V6.75a1 1 0 0 1 2 0V8M10.5 8a1 1 0 0 1 2 0v2.25a4.25 4.25 0 0 1-4.25 4.25h-.5A3.25 3.25 0 0 1 4.5 11.25V9a1 1 0 0 0-1.5.85" />
  ),
  'zoom-in': (
    <>
      <circle cx="7" cy="7" r="4.75" />
      <path d="M10.4 10.4l4 4M4.75 7h4.5M7 4.75v4.5" />
    </>
  ),
  'zoom-out': (
    <>
      <circle cx="7" cy="7" r="4.75" />
      <path d="M10.4 10.4l4 4M4.75 7h4.5" />
    </>
  ),
  'n-resize': turned(TO_EDGE, 0),
  'ne-resize': turned(TO_EDGE, 45),
  'e-resize': turned(TO_EDGE, 90),
  'se-resize': turned(TO_EDGE, 135),
  's-resize': turned(TO_EDGE, 180),
  'sw-resize': turned(TO_EDGE, 225),
  'w-resize': turned(TO_EDGE, 270),
  'nw-resize': turned(TO_EDGE, 315),
  'ns-resize': turned(BOTH_WAYS, 0),
  'nesw-resize': turned(BOTH_WAYS, 45),
  'ew-resize': turned(BOTH_WAYS, 90),
  'nwse-resize': turned(BOTH_WAYS, 135),
  'col-resize': turned(SPLIT, 0),
  'row-resize': turned(SPLIT, 90)
};

/** Whether this cursor keyword has a drawing of its own. */
export const hasCursorGlyph = (cursor: string): boolean => Object.hasOwn(GLYPHS, cursor);

export function CursorGlyph({ cursor, size = 16 }: { cursor: string; size?: number }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.25}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-cursor={cursor}
    >
      {hasCursorGlyph(cursor) ? GLYPHS[cursor] : <path d={ARROW} />}
    </svg>
  );
}
