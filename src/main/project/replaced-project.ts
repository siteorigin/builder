/**
 * A different project found where the open one's folder was (#6368): a sync or a move put another project, often a copy
 * under the same name, at its path. How it is found, and what the open project then says. The open project never
 * unlocks, reloads, copies or reopens it in its own place.
 */
import { isSafeId, MANIFEST_FILE } from './documents';
import { safeJoin } from './fsutil';
import { readFileAt } from './stable-read';
import type { ProjectManifest } from '@shared/types';
import type { ReadOnlyInfo } from './session-types';

/**
 * How a different project now in the open project's folder is named: a copy under the same name is said to be
 * one, so two projects called the same are never taken for each other.
 */
function otherNamed(other: string, own: string): string {
  if (!other) return 'A different project';
  return other === own ? `A different project, also called “${other}”,` : `A different project, “${other}”,`;
}

/**
 * Why a project whose folder now holds a different project is read-only (#6368): a sync or a move put another project
 * where this one was. There is nothing to unlock, which would edit the other project, and no preview, which would show it.
 */
export function replacedInfo(other: string, own: string): ReadOnlyInfo {
  return {
    reason: `${otherNamed(other, own)} is now in this project’s folder, so this one is read-only here. Close it, then open it from where it was moved to, or open the other project to edit that one instead.`,
    preview: 'There is no preview: a different project is now in this project’s folder.',
    canUnlock: false
  };
}

/**
 * Why a backup wasn't made (#6449): a different project was put in the folder while its files were copied, so the copy
 * may be of that one. It is never kept as this project's backup, nor counted with its backups and pruned for.
 */
export function replacedBackupMessage(other: string, own: string): string {
  return `${otherNamed(other, own)} was put in this project’s folder during the backup, so this project wasn’t backed up. The backups already made are kept as they are.`;
}

/**
 * Why Duplicate project made no copy (#6454): a different project was put in the folder while its files were copied,
 * so the copy may hold that one's work under the new name. Neither project is changed.
 */
export function replacedDuplicateMessage(other: string, own: string): string {
  return `${otherNamed(other, own)} was put in this project’s folder while it was copied, so no copy was made. Both projects are as they were: open this project from where it was moved to, then duplicate it again.`;
}

/**
 * Why Duplicate project made no copy when the folder itself was moved or replaced while its files were copied (#6454),
 * by an older copy of this project among others: the copy may not be of the project open here.
 */
export const DUPLICATE_FOLDER_REPLACED =
  'This project’s folder was moved or replaced while it was copied, so no copy was made. Open this project from where it is now, then duplicate it again.';

/** What a reopening (Unlock, or once a missing theme is installed) says when a different project is in the folder (#6368). */
export function replacedReopenMessage(other: string, own: string): string {
  return `${otherNamed(other, own)} is now in this project’s folder, so nothing was reopened in its place: that would edit the other project. Open this project from where it was moved to, or open the other project to edit that one instead.`;
}

/**
 * The project in `dir` when it is not the one `projectId` names (#6368), with its name as Recent projects shows it ('' for
 * none). Null when it is that project, or when its manifest cannot be read or names no project: a folder gone, or a
 * manifest part way through being written, is for the other checks to judge.
 */
export async function otherProjectIn(dir: string, projectId: string): Promise<{ name: string } | null> {
  let manifest: unknown;
  try {
    // Only a regular file in the folder is read: a pipe could block a check that holds the lock's claim.
    const read = await readFileAt(safeJoin(dir, MANIFEST_FILE));
    if (typeof read === 'string') return null;
    manifest = JSON.parse(read.bytes.toString('utf8'));
  } catch {
    return null;
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return null;
  const { projectId: id, name, workingCopyName } = manifest as Partial<Record<keyof ProjectManifest, unknown>>;
  if (!isSafeId(id) || id === projectId) return null;
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  return { name: text(workingCopyName) || text(name) };
}
