/** The selection's mark where it has no room for its ring (#4515): an element with no height, no width or neither. */

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** How thick the hairline is, and how long it is drawn for an element with no size either way, in canvas pixels. */
export const HAIR = 2;
export const TICK = 16;

/**
 * The hairline drawn for a selected box `b` (on the canvas, before the outline's room around it) with no height or no
 * width: a line along the side it has, centred on where it sits; for one with neither, a short tick from its place. Null
 * for a box with room for the ordinary ring, which takes over as soon as the element has both.
 */
export function hairlineBox(b: Box): Box | null {
  const flat = b.height < 1;
  const thin = b.width < 1;
  if (!flat && !thin) return null;
  if (flat && thin) return { left: b.left, top: b.top - HAIR / 2, width: TICK, height: HAIR };
  if (flat) return { left: b.left, top: b.top - HAIR / 2, width: b.width, height: HAIR };
  return { left: b.left - HAIR / 2, top: b.top, width: HAIR, height: b.height };
}
