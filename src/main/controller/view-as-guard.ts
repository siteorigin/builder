import type { EditOperation, ToolError } from '@shared/ops';
import type { ViewAsRole } from '@shared/view-as';
import { contentModeRefusal } from '@pipeline/content-mode';
import { guestEditProblem } from '@engine/guest-edits';
import { copyEditorBatchProblem } from '@engine/copy-editor';
import type { ProjectSession } from '../project/session';
import type { CommitOptions } from '../project/session-types';

/**
 * What an edit made while the author views the editor as `role` (#5206) is held to, besides the project's own rules:
 * Content mode's, against the project as it is when the edit's turn comes, as if the project were in it; or a live
 * session copy editor's, against the project as the edit would leave it, as a guest's edit is (SnapshotFeed.applyGuest).
 * Nothing of the project's own settings changes, and a refusal leaves the project, its files and History as they were.
 */
export function viewAsGuard(
  session: Pick<ProjectSession, 'state'>,
  operations: readonly EditOperation[],
  role: ViewAsRole | undefined
): CommitOptions['guard'] | undefined {
  if (!role) return undefined;
  const refusal = (message: string, operationIndex?: number): ToolError => ({
    code: 'SCOPE_MISMATCH',
    message,
    recoverable: true,
    ...(operationIndex !== undefined && operations.length > 1 ? { details: { operationIndex } } : {})
  });
  if (role === 'content')
    return (next) => {
      if (next !== null) return null;
      const state = session.state;
      const locked = contentModeRefusal({ ...state, manifest: { ...state.manifest, editingMode: 'content' } }, operations);
      return locked ? refusal(locked.message, locked.operationIndex) : null;
    };
  return (next) => {
    if (next === null) return null;
    const message = guestEditProblem(session.state, next);
    if (message) return refusal(message);
    const problem = copyEditorBatchProblem(session.state, next, operations);
    return problem ? refusal(problem.message, problem.operationIndex) : null;
  };
}
