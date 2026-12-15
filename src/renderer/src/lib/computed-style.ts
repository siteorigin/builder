/**
 * What the browser computes for the selected element on the canvas, for the Style provenance popover (#4605). The
 * canvas registers how it asks its page (`provideComputedStyle`); without a canvas, nothing is measured.
 */
export type ComputedStyleReader = (names: string[]) => Promise<ComputedReading | null>;

/**
 * What the page computed, and the project revision the canvas showed when it answered: null where the canvas cannot
 * say (a live session's guest, whose page follows the host's revisions).
 */
export interface ComputedReading {
  values: Record<string, string>;
  revision: number | null;
  /** The pointer was on the element or in the section around it, so what the element computed may be its hovered look. */
  hovered?: boolean;
}

let reader: ComputedStyleReader | null = null;

/** Make `read` how the selected element's computed style is asked; the function returned takes it away again. */
export function provideComputedStyle(read: ComputedStyleReader): () => void {
  reader = read;
  return () => {
    if (reader === read) reader = null;
  };
}

/** The computed value of each CSS property named on the selected element, or null when it can't be measured. */
export function readComputedStyle(names: string[]): Promise<Record<string, string> | null> {
  return readComputedReading(names).then((got) => got?.values ?? null);
}

/** `readComputedStyle` with the revision the page showed as it answered, for a reading that must be of the latest. */
export function readComputedReading(names: string[]): Promise<ComputedReading | null> {
  return names.length && reader ? reader(names) : Promise.resolve(null);
}

/** An answer from the page as a map of property names to values, or null when it is not one. */
export function computedValues(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) if (typeof v === 'string') out[k] = v;
  return out;
}
