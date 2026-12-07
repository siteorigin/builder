/** Which way the canvas's Move commands go for the selection: the way its siblings sit on the page being previewed. */
import type { FrameRect } from '../../lib/payload';

/** `vertical`: the siblings stack. `ltr` / `rtl`: they sit side by side, the earlier one to the left / the right. */
export type MoveAxis = 'vertical' | 'ltr' | 'rtl';

/** A move's words: its label (also its accessible name) and the arrow that shows it. */
export function moveWords(axis: MoveAxis, dir: -1 | 1): { label: string; arrow: 'up' | 'down' | 'left' | 'right' } {
  if (axis === 'vertical') return dir < 0 ? { label: 'Move up', arrow: 'up' } : { label: 'Move down', arrow: 'down' };
  const left = (axis === 'ltr') === dir < 0;
  return left ? { label: 'Move left', arrow: 'left' } : { label: 'Move right', arrow: 'right' };
}

/**
 * The axis from the boxes of the selection's siblings, in document order (null where the page shows nothing, as
 * for one hidden at this width). The nearest shown sibling before the selection says where earlier ones sit; with
 * none before it, the nearest after it. Siblings further across than down are side by side. Anything unmeasured is
 * vertical, the list's own order.
 */
export function moveAxis(rects: ReadonlyArray<Pick<FrameRect, 'x' | 'y' | 'width' | 'height'> | null>, index: number): MoveAxis {
  const me = rects[index];
  if (!me) return 'vertical';
  let before = true;
  let other = null;
  for (let i = index - 1; i >= 0 && !other; i--) other = rects[i] ?? null;
  if (!other) {
    before = false;
    for (let i = index + 1; i < rects.length && !other; i++) other = rects[i] ?? null;
  }
  if (!other) return 'vertical';
  const dx = other.x + other.width / 2 - (me.x + me.width / 2);
  const dy = other.y + other.height / 2 - (me.y + me.height / 2);
  if (Math.abs(dx) <= Math.abs(dy)) return 'vertical';
  // The earlier sibling is on the left: left to right.
  return dx < 0 === before ? 'ltr' : 'rtl';
}
