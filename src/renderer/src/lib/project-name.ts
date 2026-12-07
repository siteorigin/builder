/**
 * A project's own name (#4144): what Recent projects, the toolbar and the window title call it, given here without
 * renaming the site its visitors see (ProjectManifest.workingCopyName). Cleared, the project follows its site's name
 * again. Private to the author: never exported, published or shared with a live session.
 */
import type { ProjectSnapshot } from '@shared/api';
import { isRemoteOpening } from '@shared/remote-snapshot';
import { api, getState, toast } from '../store';

type Snap = Pick<ProjectSnapshot, 'workspaceKey'> | null | undefined;

/** Whether the project shown can be renamed here: this computer's own (a live session's guest never sees the name). */
export const canRenameProject = (snap: Snap): boolean => !!snap && !!snap.workspaceKey && !isRemoteOpening(snap.workspaceKey);

/** What the name is for, in a line, where it is given. */
export const PROJECT_NAME_HINT =
  'Shown in Recent projects, the toolbar and the window title, never on the website. Leave it empty to use the site’s name.';

/** Give the project shown `name` as its own, or follow the site's name again with an empty one. Whether it was saved. */
export async function renameProject(name: string): Promise<boolean> {
  const snap = getState().snapshot;
  if (!snap || !canRenameProject(snap)) return false;
  const r = await api.project.setProjectName(snap.workspaceKey, name).catch((e: Error) => ({ ok: false, message: e.message }));
  if (!r.ok) toast(r.message ?? 'The project could not be renamed.', 'error');
  return r.ok;
}
