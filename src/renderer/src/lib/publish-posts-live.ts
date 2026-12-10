/**
 * Update the live site when publishing posts (#3069): an opt-in project setting (ProjectManifest.publishPostsLive) that
 * makes the writer's Publish and Move to drafts go on to publish the site to its bound host, as Publish changes does,
 * so a post goes live in one click as it would in a CMS. Off by default, since publishing the site publishes every
 * saved change, not just the post. Only explicit Publish and Move to drafts reach it, never a save as the author types,
 * and only on this computer's own project, opened to edit, bound to a host and not already publishing.
 */
import type { ProjectSnapshot } from '@shared/api';
import { api, getState, shownAt, toast, type State } from '../store';
import { hostingRunBusy } from './hosting-run';
import { DESIGN_CHANGED } from './canvas-branch';
import { publishChanges, publishesInOneClick } from './publish-changes';
import { isRemoteOpening } from '@shared/remote-snapshot';
import { isRemoteShell } from './remote-session';
import { viewAsRole } from './view-as';

type Snap = Pick<ProjectSnapshot, 'state' | 'workspaceKey'> | null | undefined;

/** Whether the project shown is this computer's own, with the setting on. */
export const publishPostsLive = (snap: Snap): boolean =>
  !!snap && !isRemoteOpening(snap.workspaceKey) && snap.state.manifest.publishPostsLive === true;

/** Whether the setting can be changed here: this computer's own project (a live session's guest never publishes). */
export const canSetPublishPostsLive = (snap: Snap): boolean => !!snap && !!snap.workspaceKey && !isRemoteOpening(snap.workspaceKey);

/** What the setting does, in a line, wherever it can be turned on. */
export const PUBLISH_POSTS_LIVE_HINT =
  'When the site is connected to a host, the writer’s Add to next publish becomes Publish post and site, and Move to drafts publishes the site too. Publishing the site sends every saved change, not just the post.';

/** How to turn the setting on, said in the writer's Publish tooltip while it is off and a host is bound. */
export const PUBLISH_POSTS_LIVE_CUE =
  'To publish the site in the same click, turn on Publish the site with each post in Site settings › Project.';

/**
 * The bound site the writer's Publish and Move to drafts go on to update, by its binding: the setting on, for this
 * computer's own project opened to edit, bound to a host it publishes to in one click. Null otherwise, and in a View as
 * preview (#5206), whose publishing waits for Author view.
 */
export const liveBinding = (s: Pick<State, 'snapshot' | 'remote'> & Partial<Pick<State, 'viewAs'>>): string | null =>
  s.snapshot && publishPostsLive(s.snapshot) && publishesInOneClick(s) && !s.snapshot.readOnly && !isRemoteShell(s) && !viewAsRole(s)
    ? (s.snapshot.publishStatus?.hostTarget?.bindingId ?? null)
    : null;

/**
 * After an entry of `opening` was published or moved to drafts at `revision`, with `bindingId` the site the writer said
 * it would update when it was clicked: publish the site, as Publish changes does, once that revision is shown and while
 * the same site is still the one to update. Its progress, a later blocker and its result are the toolbar's popover's,
 * and the entry's change is saved whatever it comes to. `started`: a publish is under way; `review`: something stops
 * it now, and the Publish dialog is open at it; `busy`: this project's publish already under way, which is never
 * interrupted or queued behind; `skipped`: the project, its target or the setting changed meanwhile, or a dialog is open.
 */
export async function updateLiveAfterPublish(
  opening: string,
  bindingId: string,
  revision: number,
  designSeen?: number
): Promise<'started' | 'review' | 'busy' | 'skipped'> {
  if (!(await shownAt(revision, opening))) return 'skipped';
  const s = getState();
  if (s.snapshot?.workspaceKey !== opening || liveBinding(s) !== bindingId || s.modal) return 'skipped';
  // Another design put on the canvas since it was clicked (#5406): the site it would publish is not the one shown then.
  if (designSeen !== undefined && s.snapshot.designPuts !== designSeen) {
    toast(DESIGN_CHANGED, 'info');
    return 'skipped';
  }
  // Only a publish of this project's: one a project closed since left behind is let go when the next starts.
  if (hostingRunBusy() && s.hostingRun?.opening === opening) return 'busy';
  publishChanges();
  const now = getState();
  return now.hostingRun?.opening === opening && now.hostingRun.busy ? 'started' : now.modal?.kind === 'export' ? 'review' : 'skipped';
}

/** Turn the setting on or off for the project shown. Whether it changed: a save refused says so in a toast. */
export async function setPublishPostsLive(on: boolean): Promise<boolean> {
  const snap = getState().snapshot;
  if (!snap || !canSetPublishPostsLive(snap)) return false;
  const r = await api.project.setPublishPostsLive(snap.workspaceKey, on).catch((e: Error) => ({ ok: false, message: e.message }));
  if (!r.ok) toast(r.message ?? 'The setting could not be changed.', 'error');
  return r.ok;
}
