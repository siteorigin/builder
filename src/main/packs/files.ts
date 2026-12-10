/**
 * The files of the loaded packs (fonts and previews), read only through their validated inventory: every read
 * checks the file's size and SHA-256 again, so a file replaced on disk after the pack was loaded is never used.
 */
import { sha } from '../project/fsutil';
import { readRegularBytes } from '../regular-file';
import { perf } from '../perf';

export interface PackFileSource {
  /** Where the bytes are on this computer. */
  abs: string;
  size: number;
  sha256: string;
}

/** Each loaded pack's files by its ID, and each release's (current or kept, #5350) by its ID and digest too. */
const sources = new Map<string, Map<string, PackFileSource>>();
const byRelease = new Map<string, Map<string, PackFileSource>>();
const releaseKey = (packId: string, digest: string) => `${packId}\n${digest}`;

/**
 * A regular file's bytes, never through a link and never more than `maxBytes`: a file that grew or was swapped for
 * something larger after it was checked is refused before it is read whole.
 */
export async function readRegularFile(abs: string, maxBytes: number): Promise<Buffer> {
  const bytes = await readRegularBytes(abs, maxBytes);
  perf.count('files.read');
  return bytes;
}

/**
 * Make a loaded pack's files readable, replacing whatever was registered for that pack before: under its ID when it is
 * the release loaded under it, and under its digest when it has one. A kept release (#5350) is registered by its digest
 * alone (`current: false`).
 */
export function registerPackFiles(packId: string, files: Map<string, PackFileSource>, digest?: string, current = true): void {
  const inventory = new Map(files);
  if (current) sources.set(packId, inventory);
  if (digest) byRelease.set(releaseKey(packId, digest), inventory);
}

export function clearPackFiles(): void {
  sources.clear();
  byRelease.clear();
}

/**
 * The registered inventory entry of a pack file, if the pack ships it: of the release loaded under the ID, or of the
 * exact release `digest` names (themeRelease), loaded or kept.
 */
export function packFileInfo(packId: string, file: string, digest?: string): PackFileSource | undefined {
  return (digest === undefined ? sources.get(packId) : byRelease.get(releaseKey(packId, digest)))?.get(file);
}

/** The bytes of one of a loaded pack's files (or of the exact release `digest` names), exactly as validated. */
export async function readPackFile(packId: string, file: string, digest?: string): Promise<Buffer> {
  const src = packFileInfo(packId, file, digest);
  if (!src) throw new Error(`The ${packId} theme has no file ${file}.`);
  const bytes = await readRegularFile(src.abs, src.size).catch(() => null);
  if (bytes && bytes.length === src.size) {
    perf.count('files.hashed');
    perf.count('files.hashedBytes', bytes.length);
  }
  if (!bytes || bytes.length !== src.size || sha(bytes) !== src.sha256)
    throw new Error(`The ${packId} theme's file ${file} changed after it was loaded. Restart SiteOrigin Builder to load the theme again.`);
  return bytes;
}
