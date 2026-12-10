/**
 * Where the post writer's entry details are drawn (#5309), apart from React and the store so the store can find the
 * fields an author leaves as the details go out of sight (store.ts).
 */
let host: HTMLElement | null = null;
/** How many entries have their details in the host now: none shows a line saying where they come from. */
let claims = 0;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

export const subscribePostInspector = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));

/** The element the open entry's details are drawn into, once the Inspector has been built. */
export const postInspectorHost = (): HTMLElement | null => host;

/** Whether an entry's details are in the host now. */
export const postInspectorClaimed = (): boolean => claims > 0;

/** Registers the host element, returning what takes it away again (unless another has replaced it since). */
export function setPostInspectorHost(el: HTMLElement): () => void {
  host = el;
  changed();
  return () => {
    if (host !== el) return;
    host = null;
    changed();
  };
}

/** Marks the host as holding an entry's details: the entry's editor calls it as it draws them there. */
export function claimPostInspector(): () => void {
  claims++;
  changed();
  return () => {
    claims--;
    changed();
  };
}
