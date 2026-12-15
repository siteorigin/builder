/**
 * The sample content the author reviewed and kept as it is (LocalWorkspaceState.keptSampleContent), carried into an
 * exported editable project (#6374). What an author keeps is remembered in their own workspace, which no copy of the
 * project takes along, so whoever received it was asked to review all of it again. The export writes what was kept in
 * `siteorigin/sample-reviews.json`, and the project's first writable opening takes it into that computer's workspace and
 * removes the file. Nothing else of the workspace goes.
 *
 * Each key names one value at one place (keptSampleKey), so a sample changed or added since is still named.
 */
import { promises as fs } from 'node:fs';
import { SCHEMA_VERSION } from '@shared/types';
import { linkOnTheWay } from './draft-assets';
import { readIfExists, safeJoin, toJson } from './fsutil';

/** Where an exported editable project keeps the sample content its author reviewed. */
export const SAMPLE_REVIEWS_FILE = 'siteorigin/sample-reviews.json';

/** More than any export writes: a larger file (a ZIP file can hold one) is not read. */
const MAX_BYTES = 4 * 1024 * 1024;

interface HeldReviews {
  schemaVersion: number;
  kept: string[];
}

/** Write the sample content kept (`keys`) into the exported project staged at `dir`; nothing when there is none. */
export async function holdSampleReviews(dir: string, keys: readonly string[]): Promise<void> {
  if (!keys.length) return;
  const held: HeldReviews = { schemaVersion: SCHEMA_VERSION, kept: [...keys] };
  await fs.writeFile(safeJoin(dir, SAMPLE_REVIEWS_FILE), toJson(held));
}

/**
 * The sample content the project at `dir` says its author kept, or none when it has no such file this app wrote: never
 * read through a link, nor from anything but a plain file. Never throws, since an opening goes on without it.
 */
export async function heldSampleReviews(dir: string): Promise<string[]> {
  try {
    if (await linkOnTheWay(dir, SAMPLE_REVIEWS_FILE)) return [];
    const file = safeJoin(dir, SAMPLE_REVIEWS_FILE);
    const st = await fs.lstat(file).catch(() => null);
    if (!st?.isFile() || st.size > MAX_BYTES) return [];
    const doc = JSON.parse((await readIfExists(file)) ?? 'null') as Partial<HeldReviews> | null;
    if (doc?.schemaVersion !== SCHEMA_VERSION || !Array.isArray(doc.kept)) return [];
    return doc.kept.filter((k): k is string => typeof k === 'string');
  } catch {
    return [];
  }
}

/** Remove the file once what it says is in this computer's workspace. */
export async function clearSampleReviews(dir: string): Promise<void> {
  if (await linkOnTheWay(dir, SAMPLE_REVIEWS_FILE)) return;
  await fs.rm(safeJoin(dir, SAMPLE_REVIEWS_FILE), { force: true });
}
