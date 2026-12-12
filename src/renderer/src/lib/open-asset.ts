/**
 * The file whose details are open in Assets, for an image field's chooser to offer first: a picture already found
 * there is used in one choice rather than found again in the chooser's own grid. Assets says which file it has open as
 * that changes, and nothing once it closes it or goes; the chooser offers it only where it is one of the library's own
 * images it lists itself.
 */
import { useSyncExternalStore } from 'react';

let open: string | null = null;
const listeners = new Set<() => void>();

/** Assets has `id`'s details open (null: none). */
export function setOpenAsset(id: string | null): void {
  if (id === open) return;
  open = id;
  for (const l of listeners) l();
}

/** The ID of the file whose details are open in Assets, or null. */
export function useOpenAsset(): string | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => open
  );
}
