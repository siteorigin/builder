/** A read of a target's variables that is still on its way: what it asked, and the number it was given. */
export interface EnvReadFlight {
  /** The target, review kind and connection it asked (#4242). */
  sig: string;
  n: number;
}

/**
 * Whether a read for `sig` is already on its way and still counts: a further trigger (the window regaining focus,
 * say) then opens no second connection, since the answer to come is the one it would bring. A read overtaken since
 * (`current` moved past its number: a variable was set, the target changed) doesn't count, as its answer is dropped.
 */
export function readInFlight(flight: EnvReadFlight | null, current: number, sig: string): boolean {
  return flight !== null && flight.n === current && flight.sig === sig;
}
