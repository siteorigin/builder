/**
 * Content mode (#2403) in the editor: a project handed to a client opens with its design protected, its words,
 * pictures, search details and posts editable. The project keeps the setting (ProjectManifest.editingMode); the main
 * process refuses every design change while it is on (pipeline/content-mode.ts), and the editor hides the views that only
 * change the design (Insert, Site styles) and says why. Only this computer's own projects have it: a live session's
 * guest edits by the role the host gave it.
 */
import type { ProjectSnapshot } from '@shared/api';
import { contentModeOn } from '@shared/content-mode';
import { api, confirmDialog, getState, toast } from '../store';
import { isRemoteOpening } from '@shared/remote-snapshot';
import { viewAsRefusal, viewAsRole } from './view-as';

type Snap = Pick<ProjectSnapshot, 'state' | 'workspaceKey'> | null | undefined;

/** Whether the project shown is this computer's own, in Content mode. */
export const contentMode = (snap: Snap): boolean => !!snap && !isRemoteOpening(snap.workspaceKey) && contentModeOn(snap.state);

/** Whether the project shown is this computer's own, so its editing mode can be changed here. */
export const canSetContentMode = (snap: Snap): boolean => !!snap && !!snap.workspaceKey && !isRemoteOpening(snap.workspaceKey);

/** What the design lock does, in plain words, wherever it can be turned on. */
export const CONTENT_MODE_HINT =
  'Saved with the project for everyone who opens it. People can still change words, pictures, SEO and posts, but not the layout or styles.';

/**
 * Turn Content mode on, or off once the author confirms that design changes alter what was set up for the site.
 * Whether it changed: a question dismissed, or a save refused (said in a toast), leaves it as it was.
 */
export async function setContentMode(on: boolean): Promise<boolean> {
  const snap = getState().snapshot;
  if (!snap || !canSetContentMode(snap)) return false;
  // Viewing the editor as another role (#5206) changes no setting of the project's: the author's own editor does.
  const viewing = viewAsRole(getState());
  if (viewing) {
    toast(viewAsRefusal(viewing), 'info');
    return false;
  }
  if (!on) {
    const ok = await confirmDialog({
      title: 'Unlock design editing?',
      body: 'Design changes can alter the layout and branding set up for this site.',
      details: [
        { kind: 'risk', text: 'Site styles, sections and the header and footer can be changed, moved or deleted.' },
        { kind: 'keep', text: 'Unlocking changes nothing on the site by itself.' },
        { kind: 'undo', text: 'Lock the design again from the Project menu, or in Site settings › Project.' }
      ],
      confirmLabel: 'Unlock design editing',
      cancelLabel: 'Keep design locked',
      tone: 'caution',
      icon: 'unlock'
    });
    if (ok !== true) return false;
  }
  // The project the question was asked about: one opened since is never changed by it.
  const r = await api.project
    .setEditingMode(snap.workspaceKey, on ? 'content' : 'full')
    .catch((e: Error) => ({ ok: false, message: e.message }));
  if (!r.ok) toast(r.message ?? 'The design lock could not be changed.', 'error');
  return r.ok;
}
