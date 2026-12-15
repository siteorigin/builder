/**
 * What opening, creating and repairing projects share: this run of the app's lock owner ID, what is remembered of an
 * opening until it is attached, and the plain words for a file system failure.
 */
import { randomUUID } from 'node:crypto';
import type { ProjectSession } from '../project/session';
import { defaultProjectsFolder } from './support';

/**
 * Openings whose saved workspace state could not be read, and so stands in as none: their unsent messages' screenshots
 * are unknown, so none are removed as unnamed (#4538).
 */
export const workspaceUnread = new WeakSet<ProjectSession>();
/** The openings that took in the sample content the project's sender kept (#6374), still to be saved with their own. */
export const reviewsTaken = new WeakSet<ProjectSession>();

export const INSTANCE_ID = randomUUID();

/** A failure message that says which project folder it is about, as a sentence of its own. */
export const inFolder = (message: string, dir: string) =>
  `${/[.!?]["'”’)]*$/.test(message) ? message : `${message}.`} Project folder: "${dir}".`;

/** A file system failure a person can act on, by its cause; null for any other, which is reported as it is. */
export function actionable(e: unknown): 'full' | 'denied' | 'fault' | null {
  const code = (e as NodeJS.ErrnoException | null)?.code;
  if (code === 'ENOSPC') return 'full';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return 'denied';
  if (code === 'EIO') return 'fault';
  return null;
}

/** Why a project could not be opened, in plain words and with what to do, when the cause is one a person can fix. */
export function openFailure(e: unknown, dir?: string): string | null {
  const cause = actionable(e);
  if (cause === 'full') return 'Your disk is full. Free up some space, then open the project again.';
  if (cause === 'denied')
    return `SiteOrigin Studio does not have permission to open the files in ${dir || 'that folder'}. Move the project folder somewhere you own, such as your projects folder (${defaultProjectsFolder()}), then open it again.`;
  // A read that failed part way (#6469): what opening had found missing stays to be offered the next time.
  if (cause === 'fault')
    return `The disk reported an error while SiteOrigin Studio was reading ${dir || 'the project folder'}, so the project was not opened. Check that the drive is connected, then open the project again.`;
  return null;
}
