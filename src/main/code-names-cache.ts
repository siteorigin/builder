/**
 * The code check's reading of code sources (codeContractNames), kept for the callers that must answer at once: a theme
 * update's offer is worked out with every project snapshot and by the assistant, and asks about the same installed and
 * released sources again and again. Keyed by the source text, so an edited source or a new release is read afresh,
 * and bounded, the least recently asked let go first.
 */
import { codeContractNamesNow, type CodeContractNames } from './codecheck';

// Both versions of every code component of a few installed themes, with room to spare.
const MAX_SOURCES = 1024;
const MAX_CHARS = 16 * 1024 * 1024;

const kept = new Map<string, CodeContractNames | null>();
let chars = 0;

/** What the code check reads of `source`: its parts, slots and the ones it shows. Null when the code cannot be parsed. */
export function cachedCodeNames(source: string): CodeContractNames | null {
  const hit = kept.get(source);
  if (hit !== undefined) {
    // Asked again: the last to be let go.
    kept.delete(source);
    kept.set(source, hit);
    return hit;
  }
  const names = codeContractNamesNow(source);
  // A source too large to keep is read each time it is asked about.
  if (source.length > MAX_CHARS) return names;
  kept.set(source, names);
  chars += source.length;
  for (const [old] of kept) {
    if (kept.size <= MAX_SOURCES && chars <= MAX_CHARS) break;
    kept.delete(old);
    chars -= old.length;
  }
  return names;
}
