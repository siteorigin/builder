/** What waits, or is refused, while main opens another conversation and the site may change with it. */
import type { State } from './state';
import { setState } from './instance';

/** Count `key` in `counts` until the release returned is called, which counts once; `said` hears of each change. */
export function counted(counts: Map<string, number>, key: string, said?: () => void): () => void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
  said?.();
  let on = true;
  return () => {
    if (!on) return;
    on = false;
    const left = (counts.get(key) ?? 1) - 1;
    if (left) counts.set(key, left);
    else counts.delete(key);
    said?.();
  };
}

/** Holds of the site, by opening (holdSite). */
const siteHolds = new Map<string, number>();
/**
 * Hold the site of opening `opening` while main opens another conversation (#5403): what was typed has landed on the
 * branch it was made on, and the canvas, the views that edit the site and the toolbar take nothing more until the
 * conversation is open and its design shows. The chat stays as it is, and so does another project opened meanwhile.
 * Anything that still reaches the site meanwhile (a key, a menu command, a dialog) is refused once main has been asked
 * (switchingIn). Returns the release, which counts once.
 */
export const holdSite = (opening: string): (() => void) => counted(siteHolds, opening, () => setState({ siteHeld: [...siteHolds.keys()] }));

/** Openings in which main has been asked to open another conversation whose design the editor may not show yet. */
export const switching = new Map<string, number>();
/**
 * Whether an edit made in opening `opening` now would be made on a design the site may no longer have (#5403): main is
 * opening another conversation there, and the editor has not shown what that did. Such an edit is refused, never sent.
 */
export const switchingIn = (opening: string | undefined): boolean => !!opening && switching.has(opening);
/** Whether main is opening another conversation in the opening on screen (switchingIn), as the store has it. */
export const switchingHere = (s: State): boolean => !!s.snapshot && s.conversationsOpening.includes(s.snapshot.workspaceKey);
/** Why an edit made while main opens another conversation was not sent (switchingIn). */
export const SWITCHING = 'Nothing was changed, because another conversation is being opened. Make the change again once it shows.';

/** Whether the site on screen is held while main opens another conversation (holdSite): nothing may change it. */
export const siteHeldHere = (s: State): boolean => !!s.snapshot && s.siteHeld.includes(s.snapshot.workspaceKey);
