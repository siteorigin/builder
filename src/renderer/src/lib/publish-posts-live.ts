/**
 * Update the live site when publishing posts (#3069): an opt-in project setting (ProjectManifest.publishPostsLive) that
 * makes the writer's Publish and Move to drafts go on to publish the site to its bound host, as Publish changes does,
 * so a post goes live in one click as it would in a CMS. Off by default, since publishing the site publishes every
 * saved change, not just the post. Only explicit Publish and Move to drafts reach it, never a save as the author types,
 * and only on this computer's own project, opened to edit, bound to a host and not already publishing.
 */
import type { ProjectSnapshot } from '@shared/api';
import { api, getState, toast, type State } from '../store';
import { hostingRunBusy } from './hosting-run';
import { publishChanges, publishesInOneClick } from './publish-changes';
import { isRemoteOpening } from './remote-snapshot';
import { isRemoteShell } from './remote-session';

type Snap = Pick<ProjectSnapshot, 'state' | 'workspaceKey'> | null | undefined;

/** Whether the project shown is this computer's own, with the setting on. */
export const publishPostsLive = (snap: Snap): boolean => !!snap && !isRemoteOpening(snap.workspaceKey) && snap.state.manifest.publishPostsLive === true;

/** Whether the setting can be changed here: this computer's own project (a live session's guest never publishes). */
export const canSetPublishPostsLive = (snap: Snap): boolean => !!snap && !!snap.workspaceKey && !isRemoteOpening(snap.workspaceKey);

/** What the setting does, in a line, wherever it can be turned on. */
export const PUBLISH_POSTS_LIVE_HINT = 'When the site is connected to a host, Publish and Move to drafts in the writer also update the live site. Updating it publishes every saved change to the site, not just the post.';

/**
 * Whether Publish and Move to drafts in the writer update the live site now: the setting on, for this computer's own
 * project opened to edit, bound to a host it publishes to in one click, with no publish under way and no dialog open.
 */
export const updatesLiveOnPublish = (s: Pick<State, 'snapshot' | 'remote' | 'modal'>): boolean =>
  publishPostsLive(s.snapshot) && publishesInOneClick(s) && !s.snapshot?.readOnly && !isRemoteShell(s) && !s.modal && !hostingRunBusy();

/**
 * After an entry of `opening` was published or moved to drafts: publish the site, as Publish changes does, when the
 * setting says to and nothing stands in its way. Whether it started; the publish's progress, a blocker (which opens the
 * Publish dialog) and its result are the toolbar's, as for Publish changes.
 */
export function updateLiveAfterPublish(opening: string): boolean {
  const s = getState();
  if (s.snapshot?.workspaceKey !== opening || !updatesLiveOnPublish(s)) return false;
  publishChanges();
  return true;
}

/** Turn the setting on or off for the project shown. Whether it changed: a save refused says so in a toast. */
export async function setPublishPostsLive(on: boolean): Promise<boolean> {
  const snap = getState().snapshot;
  if (!snap || !canSetPublishPostsLive(snap)) return false;
  const r = await api.project.setPublishPostsLive(snap.workspaceKey, on).catch((e: Error) => ({ ok: false, message: e.message }));
  if (!r.ok) toast(r.message ?? 'The setting could not be changed.', 'error');
  return r.ok;
}
