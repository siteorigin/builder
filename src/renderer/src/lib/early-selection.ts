/**
 * Selections made of new elements as the canvas shows them, before the project has them (their save on its way), with
 * where the canvas shows each and the save it waits for: the Inspector waits for one quietly (selectedEarly), the
 * canvas outlines its stand-in (earlyDesc), and a snapshot that does not have it yet keeps it while that save is on its
 * way and the page still shows it (earlyPending).
 *
 * Kept apart from stand-ins.ts, which pulls in the pipeline: the store asks earlyPending on every update, and the editor's
 * boot path (renderer-boot-imports) must not load the engine's editing code for it. Type-only imports here.
 */
import type { BridgeDesc } from '@shared/model';
import type { ElementRef } from '@shared/types';

export interface Pending {
  /** Its save is on its way, and the page has not taken its stand-ins away. */
  live: boolean;
}
const early = new WeakMap<ElementRef, { desc: BridgeDesc; save: Pending }>();
/** The save whose `shown` is being told what the page shows: a selection made in it waits for that save. */
let hearing: Pending | null = null;
/** Runs `run` with `pending` as the save being heard: a selection made meanwhile waits for it. */
export function hearingSave<T>(pending: Pending, run: () => T): T {
  const before = hearing;
  hearing = pending;
  try {
    return run();
  } finally {
    hearing = before;
  }
}
export function selectEarly<T extends ElementRef | null>(ref: T, desc: BridgeDesc): T {
  if (ref) early.set(ref, { desc, save: hearing ?? { live: false } });
  return ref;
}
export const selectedEarly = (ref: ElementRef | null | undefined): boolean => !!ref && early.has(ref);
export const earlyDesc = (ref: ElementRef | null | undefined): BridgeDesc | null => (ref && early.get(ref)?.desc) || null;
export const earlyPending = (ref: ElementRef | null | undefined): boolean => !!ref && !!early.get(ref)?.save.live;
