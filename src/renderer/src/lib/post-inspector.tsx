import { useCallback, useSyncExternalStore } from 'react';
import { useStore } from '../store';
import { activeWorkspace } from './workspace';
import {
  claimPostInspector,
  postInspectorClaimed,
  postInspectorHost,
  setPostInspectorHost,
  subscribePostInspector
} from './post-inspector-host';

export { claimPostInspector };

/**
 * Where the post writer's entry details are edited (#5309): the Inspector, beside the writer, so the writer's column
 * holds the title and the text. The writer draws its details into this element (a portal), keeping every field's state,
 * draft and save its own. The Inspector builds it the first time it shows and keeps it from then on, hidden whenever the
 * writer is not what the centre shows, so putting the dock away never takes a field from under the author mid-word.
 */
export function usePostInspectorHost(): HTMLElement | null {
  return useSyncExternalStore(subscribePostInspector, postInspectorHost, () => null);
}

/**
 * The Inspector's part for the post writer: the open entry's details, drawn into it by the writer, or, with no entry
 * open (a collection's list), a line saying what shows here. Hidden while anything else is in the centre.
 */
export function PostInspectorHost() {
  const writing = useStore((s) => activeWorkspace(s) === 'write');
  const claimed = useSyncExternalStore(subscribePostInspector, postInspectorClaimed, () => false);
  const ref = useCallback((el: HTMLDivElement) => setPostInspectorHost(el), []);
  return (
    <div id="post-inspector" className={writing ? 'panel-body insp post-inspector' : 'post-inspector'} hidden={!writing}>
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
