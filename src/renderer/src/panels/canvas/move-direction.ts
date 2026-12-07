/** Which way the canvas's Move commands go for the selection: the way its siblings sit on the page being previewed. */
import type { FrameRect } from '../../lib/payload';

/** `vertical`: the siblings stack (or the page does not say). `ltr` / `rtl`: they sit side by side on one line, the
 *  earlier ones to the left / the right. */
export type MoveAxis = 'vertical' | 'ltr' | 'rtl';

/** A move's words: its label (also its accessible name) and the arrow that shows it. */
export function moveWords(axis: MoveAxis, dir: -1 | 1): { label: string; arrow: 'up' | 'down' | 'left' | 'right' } {
  if (axis === 'vertical') return dir < 0 ? { label: 'Move up', arrow: 'up' } : { label: 'Move down', arrow: 'down' };
  const left = (axis === 'ltr') === dir < 0;
  return left ? { label: 'Move left', arrow: 'left' } : { label: 'Move right', arrow: 'right' };
}

type Box = Pick<FrameRect, 'x' | 'y' | 'width' | 'height'> & { order?: number };

/**
 * The axis from the boxes of the selection's siblings, in document order (null where the page shows nothing, as for
 * one hidden at this width). A move swaps the selection with its neighbours in that order, so it is named for where
 * they are: side by side only when the nearest shown sibling each way sits on the selection's own line, clear of it
 * across, and all on the same side. Wrapped lines, boxes that overlap, an Order style that shows siblings in another
 * order than the document's, and anything unmeasured keep the list's own words, up and down.
 */
export function moveAxis(rects: ReadonlyArray<Box | null>, index: number): MoveAxis {
  const me = rects[index];
  if (!me) return 'vertical';
  const shown = rects.filter((r): r is Box => !!r);
  if (shown.some((r) => (r.order ?? 0) !== (me.order ?? 0))) return 'vertical';
  let before: Box | null = null;
  for (let i = index - 1; i >= 0 && !before; i--) before = rects[i] ?? null;
  let after: Box | null = null;
  for (let i = index + 1; i < rects.length && !after; i++) after = rects[i] ?? null;
  const sides = new Set<MoveAxis>();
  for (const [other, earlier] of [
    [before, true],
    [after, false]
  ] as const) {
    if (!other) continue;
    const across = other.x < me.x + me.width && me.x < other.x + other.width;
    const line = other.y < me.y + me.height && me.y < other.y + other.height;
    if (across || !line) return 'vertical';
    const left = other.x + other.width / 2 < me.x + me.width / 2;
    sides.add(left === earlier ? 'ltr' : 'rtl');
  }
  return sides.size === 1 ? [...sides][0] : 'vertical';
}
