import { useCallback, useSyncExternalStore } from 'react';
import { useStore } from '../store';
import { activeWorkspace } from './workspace';

/**
 * Where the post writer's entry details are edited (#5309): the Inspector, beside the writer, so the writer's column
 * holds the title and the text. The writer draws its details into this element (a portal), keeping every field's state,
 * draft and save its own. The Inspector builds it the first time it shows and keeps it from then on, hidden whenever the
 * writer is not what the centre shows, so putting the dock away never takes a field from under the author mid-word.
 */
let host: HTMLElement | null = null;
/** How many entries have their details in the host now: none shows a line saying where they come from. */
let claims = 0;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));

/** The element the open entry's details are drawn into, once the Inspector has been built. */
export function usePostInspectorHost(): HTMLElement | null {
  return useSyncExternalStore(subscribe, () => host);
}

/** Whether an entry's details are in the host now. */
function useClaimed(): boolean {
  return useSyncExternalStore(subscribe, () => claims > 0);
}

/** Marks the host as holding an entry's details while `on`: the entry's editor calls it as it draws them there. */
export function claimPostInspector(): () => void {
  claims++;
  changed();
  return () => {
    claims--;
    changed();
  };
}

/**
 * The Inspector's part for the post writer: the open entry's details, drawn into it by the writer, or, with no entry
 * open (a collection's list), a line saying what shows here. Hidden while anything else is in the centre.
 */
export function PostInspectorHost() {
  const writing = useStore((s) => activeWorkspace(s) === 'write');
  const claimed = useClaimed();
  const ref = useCallback((el: HTMLDivElement) => {
    host = el;
    changed();
    return () => {
      if (host !== el) return;
      host = null;
      changed();
    };
  }, []);
  return (
    <div id="post-inspector" className="panel-body insp post-inspector" hidden={!writing}>
      <div className="post-inspector-entry" ref={ref} />
      {/* F6 lands on the line, the Inspector having nothing else to focus (lib/pane-cycle). */}
      {writing && !claimed && (
        <p className="insp-note muted insp-workspace-note" tabIndex={-1}>
          Open an entry to see its details here.
        </p>
      )}
    </div>
  );
}
