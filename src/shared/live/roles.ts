import type { GuestRole } from './limits';

/**
 * The editor methods each guest role may call, by their dotted `BuilderApi` names. It imports nothing of the app, so
 * the relay can turn a call away before it reaches the host; the host checks again, with the arguments, in
 * capabilities.ts (which also checks these names still exist in the app's API).
 */

/**
 * A viewer follows the host's preview, reads the project's pinned notes and leaves notes of its own; the preview, the
 * others' presence and the editor events that carry no documents come with admission. It is never sent the project's
 * documents (#4324): those hold every collection entry, drafts not yet published among them, and a viewer has nothing
 * to edit them with.
 */
export const VIEWER_METHODS = ['notes.list', 'notes.add'] as const;
/**
 * A copy editor edits through the same method as a collaborator: which edits it may make is the host's to check, with
 * the arguments (capabilities.ts) and against the project the edit would leave (engine/copy-editor.ts). It never asks
 * the host's AI. Like a viewer, it reads and leaves notes, but resolving and deleting them stays with the host and
 * collaborators. It reads the project to edit it: the host answers `project.snapshot`, and sends `project:changed`,
 * with a copy made safe to share (snapshot.ts), never the editor's own snapshot, which names the project's folder and
 * holds private state. It undoes and redoes its own edits (#4648): only the steps of its own admission, each taken
 * back or put back on its own as a new step of the host's History, never the host's or another guest's.
 */
export const COPY_EDITOR_METHODS = ['project.snapshot', ...VIEWER_METHODS, 'project.apply', 'project.undo', 'project.redo'] as const;
/**
 * A collaborator also makes visual edits, resolves and deletes the project's pinned notes (#770), and shares its own
 * presence (the relay passes on no viewer's). A collaborator may also ask the host's AI to edit, and stop or answer its
 * own request (#769): the relay passes those on for any collaborator, and the host refuses each one unless it has
 * allowed that collaborator AI editing, which it never does by itself. It claims what it selects to edit, and takes
 * over an element someone else is editing (#4647).
 */
export const COLLABORATOR_METHODS = [
  ...COPY_EDITOR_METHODS,
  'notes.resolve',
  'notes.delete',
  'ai.send',
  'ai.stop',
  'ai.answer',
  'live.elementLock'
] as const;
/** Every method any guest may call: all a forwarded call or the host's answer can name. */
export const LIVE_METHODS = COLLABORATOR_METHODS;
export type LiveMethod = (typeof LIVE_METHODS)[number];

const METHODS: Record<GuestRole, readonly string[]> = {
  viewer: VIEWER_METHODS,
  'copy-editor': COPY_EDITOR_METHODS,
  collaborator: COLLABORATOR_METHODS
};

/** Whether a guest holding `role` may call the dotted `BuilderApi` method. Unknown roles and names are refused. */
export function canCall(role: GuestRole, method: string): method is LiveMethod {
  return Object.hasOwn(METHODS, role) && METHODS[role].includes(method);
}

/**
 * Whether a guest holding `role` is sent the host's project documents (#4324): it may ask for them (`project.snapshot`)
 * and is sent each change of them (`project:changed`). A viewer is not: it follows the preview and the notes alone.
 */
export const readsProject = (role: GuestRole): boolean => canCall(role, 'project.snapshot');
