/**
 * The mark of a project handed over (#2405): a small file at the top of an editable export, and of a folder Builder
 * has just unpacked from a project ZIP file. The first writable opening saves the project as it was delivered, pinned,
 * and removes the mark. No copy of the project (an export, Duplicate project) ever takes it along, and no saved
 * version holds it.
 *
 * The first attempt to save writes a digest of the project's documents and media into the mark: a later one calls the
 * project the original only while they are still those. History can't say so (Free up space drops its steps, and a
 * change made outside the app while it was closed has none).
 */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { atomicWrite, sha } from './fsutil';

export const HANDOVER_MARKER = '.siteorigin-handover';

const TEXT = 'SiteOrigin Builder saves this project as it was handed over, then removes this file, the first time it opens it.\n';

/** Mark the project in `dir` as just delivered: a mark that came with it, and what it noted, is replaced. */
export async function markHandover(dir: string): Promise<void> {
  // A folder by the mark's name (a ZIP can hold one) is replaced too, rather than stopping the unpacking.
  await fs.rm(join(dir, HANDOVER_MARKER), { recursive: true, force: true });
  await atomicWrite(join(dir, HANDOVER_MARKER), TEXT, { replaceEntry: true });
}

/** Whether the project in `dir` is marked: by a plain file only, never a link or a folder of that name. */
export async function handoverMarked(dir: string): Promise<boolean> {
  return fs.lstat(join(dir, HANDOVER_MARKER)).then(
    (st) => st.isFile(),
    () => false
  );
}

export async function clearHandoverMark(dir: string): Promise<void> {
  await fs.rm(join(dir, HANDOVER_MARKER), { force: true });
}

const STAMP = /^documents: ([a-f0-9]{64})$/m;

/**
 * Whether the project in `dir`, holding `contents` (each document with its text, each media file with the hash of its
 * bytes), is still as the first attempt to save it found it, noting them in the mark when this is the first. A mark
 * that can't take the note is removed, so no later attempt calls a project it cannot compare the original; this one
 * still may.
 */
export async function stampHandover(dir: string, contents: Iterable<readonly [string, string]>): Promise<boolean> {
  const digest = sha(JSON.stringify([...contents].sort(([a], [b]) => (a < b ? -1 : 1))));
  const path = join(dir, HANDOVER_MARKER);
  const noted = STAMP.exec(await fs.readFile(path, 'utf8'))?.[1];
  if (noted) return noted === digest;
  // The mark is the app's own: a link in its place (a project can come with one) is replaced, never written through.
  await atomicWrite(path, `${TEXT}documents: ${digest}\n`, { replaceEntry: true }).catch(() => clearHandoverMark(dir));
  return true;
}
