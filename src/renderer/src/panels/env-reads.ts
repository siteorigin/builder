/** A read of a target's variables that is still on its way: what it asked, and the number it was given. */
export interface EnvReadFlight {
  /** The target, review kind and connection it asked (#4242). */
  sig: string;
  n: number;
  /** When it started, in ms. */
  at: number;
}

/** How long a read still counts as on its way: a host that stopped answering doesn't hold every later focus off. */
export const ENV_READ_JOIN_MS = 30_000;

/**
 * Whether a read for `sig` is already on its way and still counts: a further trigger nobody asked for (the window
 * regaining focus) then opens no second connection, since the answer to come is the one it would bring. A read overtaken since
 * (`current` moved past its number: a variable was set, the target changed) doesn't count, as its answer is dropped.
 */
export function readInFlight(flight: EnvReadFlight | null, current: number, sig: string, now: number): boolean {
  return flight !== null && flight.n === current && flight.sig === sig && now - flight.at < ENV_READ_JOIN_MS;
}
