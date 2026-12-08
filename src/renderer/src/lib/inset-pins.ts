/**
 * The Position box's one-click pins and arrow-key steps. A pin sets the sides it names to 0 and frees the others, so
 * nothing left from an earlier choice stretches the element; it stays chosen while those same sides hold any offset.
 */
import type { StyleValue } from '@shared/types';
import { INSET_SIDES, type InsetSide } from '@shared/styles';

export interface InsetPin {
  id: string;
  /** Its name in a button, a History step ("Pin top left") and a screen reader. */
  label: string;
  sides: readonly InsetSide[];
}

/** Row by row, as the pins sit: corners, edges, and Fill in the middle. */
export const INSET_PINS: readonly InsetPin[] = [
  { id: 'top-left', label: 'Top left', sides: ['top', 'left'] },
  { id: 'top', label: 'Top', sides: ['top'] },
  { id: 'top-right', label: 'Top right', sides: ['top', 'right'] },
  { id: 'left', label: 'Left', sides: ['left'] },
  { id: 'fill', label: 'Fill', sides: INSET_SIDES },
  { id: 'right', label: 'Right', sides: ['right'] },
  { id: 'bottom-left', label: 'Bottom left', sides: ['bottom', 'left'] },
  { id: 'bottom', label: 'Bottom', sides: ['bottom'] },
  { id: 'bottom-right', label: 'Bottom right', sides: ['right', 'bottom'] }
];

/** What choosing a pin writes: every side, so a side from another size or the design is freed too. */
export function pinValues(pin: InsetPin): Array<{ property: InsetSide; value: string }> {
  return INSET_SIDES.map((property) => ({ property, value: pin.sides.includes(property) ? '0' : 'auto' }));
}

/** The pin whose sides are exactly the ones holding an offset, whatever the offsets are. */
export function activePin(offsets: Partial<Record<InsetSide, StyleValue>>): InsetPin | undefined {
  const held = INSET_SIDES.filter((side) => offsets[side] !== undefined && String(offsets[side]).trim() !== 'auto');
  return INSET_PINS.find((pin) => pin.sides.length === held.length && held.every((side) => pin.sides.includes(side)));
}

const OFFSET = /^(-?(?:\d+(?:\.\d+)?|\.\d+))(px|rem|em|%|vw|vh|svh|dvh|ch|ex)?$/;
const EM_STEP = 0.25;

/**
 * An offset after an arrow key: one step (ten with Shift) in the unit it is written in. An empty field starts at the
 * offset showing through; auto, which frees the side from it, starts at 0px. Null for math such as calc(), which is
 * only edited as text.
 */
export function stepOffset(text: string, shown: StyleValue | undefined, steps: number): string | null {
  const own = text.trim();
  const start = own === '' ? String(shown ?? '0').trim() : own;
  const read = OFFSET.exec(start === 'auto' ? '0' : start);
  if (!read) return null;
  const unit = read[2] ?? 'px';
  // A number with no unit is only ever zero.
  if (!read[2] && Number(read[1]) !== 0) return null;
  const size = unit === 'rem' || unit === 'em' ? EM_STEP : 1;
  return `${Math.round((Number(read[1]) + steps * size) * 1000) / 1000}${unit}`;
}
