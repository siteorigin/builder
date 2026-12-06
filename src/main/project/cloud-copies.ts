/**
 * A cloud drive's conflict copies of project documents (#3836). Dropbox, OneDrive, Google Drive and iCloud each keep a
 * second copy of a file two computers changed. Reading the project leaves them where they are (documents.ts); here the
 * author compares one with its original, and whichever is not kept goes to the project's recovery folder.
 */
import { promises as fs } from 'node:fs';
import { randomBytes } from 'node:crypto';
import type { CloudCopy } from '@shared/api';
import { isCanonicalPath } from './documents';
import { ensureDir, safeJoin, sha } from './fsutil';

/** Where the copies settled in Project health go, inside the project. */
export const CLOUD_COPIES_DIR = '.siteorigin/recovery/cloud-copies';

/**
 * The documents a copy holds, as the project document each stands for, by the copy's file (both project-relative): a
 * page's or an entry's one file, or each document in a copied folder. Only plain files: a folder that cannot be read
 * whole, or that holds a link or anything else, throws, so a document it holds is never taken as missing.
 */
export async function cloudCopyFiles(dir: string, copy: CloudCopy): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const st = await fs.lstat(safeJoin(dir, copy.path)).catch(() => null);
  if (copy.kind === 'page' || copy.kind === 'entry') {
    if (st?.isFile()) files.set(copy.original, copy.path);
    return files;
  }
  if (!st?.isDirectory()) return files;
  const walk = async (rel: string): Promise<void> => {
    const at = rel ? `${copy.path}/${rel}` : copy.path;
    for (const e of await fs.readdir(safeJoin(dir, at), { withFileTypes: true })) {
      const inner = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(inner);
      else if (!e.isFile()) throw new Error(`${at}/${e.name} is not a plain file or folder.`);
      else if (isCanonicalPath(`${copy.original}/${inner}`)) files.set(`${copy.original}/${inner}`, `${copy.path}/${inner}`);
    }
  };
  await walk('');
  return files;
}

/**
 * The text to compare a copied folder by: each of its documents under its name in the folder, in order of name. A
 * page's or an entry's one document is compared as it is.
 */
export function comparedText(copy: CloudCopy, docs: Map<string, string>): string {
  if (copy.kind === 'page' || copy.kind === 'entry') return docs.get(copy.original) ?? '';
  return [...docs]
    .map(([path, text]) => [path.slice(copy.original.length + 1), text] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, text]) => `── ${name} ──\n${text.replace(/\n$/, '')}\n`)
    .join('\n');
}

/**
 * What a choice between an original and its copy is made against: the two as compared (`original` null when the
 * original is gone), as the SHA-256 the renderer works out from the same texts.
 */
export function comparedDigest(original: string | null, copy: string): string {
  return sha(`${original ?? ''}\u0000${copy}`);
}

/**
 * The document of a copy that a document of the project could be named like (`home-LAPTOP.json`, `hero-LAPTOP/`):
 * told for a copy only while its original is there, so the original is not removed before the copy is settled. Null
 * for a copy no document could be named like.
 */
export function anchoredOriginal(copy: CloudCopy): string | null {
  const doc = (at: string) => (copy.kind === 'page' || copy.kind === 'entry' ? at : `${at}/${copy.kind}.json`);
  return isCanonicalPath(doc(copy.path)) ? doc(copy.original) : null;
}

/**
 * Move a settled copy, whole, into the recovery folder under a name of its own: the file or folder as the drive left it.
 * Gives where it went, project-relative.
 */
export async function archiveCloudCopy(dir: string, copy: CloudCopy): Promise<string> {
  await ensureDir(safeJoin(dir, CLOUD_COPIES_DIR));
  const name = copy.path.slice(copy.path.lastIndexOf('/') + 1).replace(/[^A-Za-z0-9._ ()-]+/g, '_').slice(-80);
  const to = `${CLOUD_COPIES_DIR}/${Date.now()}-${randomBytes(4).toString('hex')}-${name}`;
  await fs.rename(safeJoin(dir, copy.path), safeJoin(dir, to));
  return to;
}
