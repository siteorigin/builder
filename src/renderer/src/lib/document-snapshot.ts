import { useShallow } from 'zustand/react/shallow';
import { useStore } from '../store';

/**
 * The document a panel draws. A new project snapshot can just report preview progress, diagnostics or history.
 * Keep the panel's view stable then, but follow a new document even within a revision and a change of permissions
 * even within an opening. Commands that need the latest snapshot still read it when they run.
 */
export function useDocumentSnapshot() {
  return useStore(
    useShallow(({ snapshot }) => {
      if (!snapshot) return null;
      const { state, revision, workspaceKey, dir, readOnly } = snapshot;
      return { state, revision, workspaceKey, dir, readOnly };
    })
  );
}
