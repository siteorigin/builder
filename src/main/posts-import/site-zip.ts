/**
 * A plain static website packed in a ZIP file (#5391), a Webflow code export say, extracted for its review: the files
 * under the folder Import found its home page in (SiteZip.root) are written into a new private folder of their own,
 * which the static website's reader then reads as it reads a folder (static-site.ts), and from which its pictures and
 * files come when the author imports it. The folder belongs to the review: it is removed when the review is imported,
 * cancelled or replaced, or its project closes, and what a crash left is swept with the reviews' plans
 * (review-store.ts sweepPlans).
 *
 * The archive is untrusted, so nothing in it decides where a file lands. Its members' names were checked as it was
 * indexed (zip-members.ts): one that would leave the folder refuses the whole archive, and one this computer can't name
 * is never listed. Only regular files are written, never links, each new (a name another file already took, told apart
 * only by its capitals on this disk, is passed over, never written over), and no more of them, or larger, than an import
 * reads. Every member's size and CRC-32 are checked as it is read. What was passed over is named for the review.
 */
import { createWriteStream, promises as fs } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { isLocalState, isSystemClutter, ZipError } from '../unzip';
import { foldName } from '../project/snapshot-inventory';
import type { ZipMember } from '../zip-members';
import { openImportZip } from './pictures';
import { MAX_PICTURE_BYTES, type SiteZip } from './source';

/** The most files extracted: a website with more is no hand-made one (static-site.ts looks through no more). */
export const MAX_SITE_FILES = 20_000;
/** The most bytes extracted in all. */
export const MAX_SITE_BYTES = 1024 ** 3;
/** The largest file extracted: no page, stylesheet, picture or file the import brings is larger. */
export const MAX_SITE_FILE_BYTES = MAX_PICTURE_BYTES;
/** The most files a line of the review names. */
const NAMED = 5;
const MB = 1024 * 1024;

const named = (files: readonly string[]) =>
  files.length > NAMED ? `${files.slice(0, NAMED).join(', ')} and ${(files.length - NAMED).toLocaleString('en')} more` : files.join(', ');
const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

/** A folder extracted: its name as the ZIP file spells it, and the folders and files made in it, by foldName. */
interface Folder {
  spelling: string;
  children: Map<string, Folder>;
  files?: Set<string>;
}

/** A website's ZIP file holding more than an import extracts. */
export class SiteZipTooLarge extends Error {}

/** A website extracted from its ZIP file: the folder it is in, and what was passed over, for the review to say. */
export interface ExtractedSite {
  dir: string;
  skipped: string[];
}

/**
 * Extract the website in ZIP file `file` (where `zip` says, and only while the file is still the one Import looked at)
 * into a new folder inside `parent`. `onProgress` hears how many files of how many are written; `signal` stops it. The
 * folder is removed when anything fails or the signal aborts, so it is the caller's only once this returns.
 */
export async function extractSiteZip(
  file: string,
  zip: SiteZip,
  parent: string,
  opts: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {}
): Promise<ExtractedSite> {
  const { signal } = opts;
  signal?.throwIfAborted();
  const { archive } = await openImportZip(file, { stamp: zip.stamp, signal });
  let dir: string | null = null;
  try {
    await fs.mkdir(parent, { recursive: true, mode: 0o700 });
    dir = await fs.mkdtemp(join(parent, 'site-'));
    const skipped: string[] = [];
    const locked: string[] = [];
    const tooLarge: string[] = [];
    const clash: string[] = [];
    let links = 0;
    // Its files, as the folder holds them: never another project's state, nor the system's clutter.
    const members: ZipMember[] = [];
    for (const m of archive.members) {
      if (!m.path.startsWith(zip.root) || m.directory || isSystemClutter(m.path)) continue;
      const rel = m.path.slice(zip.root.length);
      if (!rel || isLocalState(rel)) continue;
      if (m.special) links++;
      else members.push(m);
    }
    // What is extracted, all told before anything is written: an archive holding more is refused whole, never read in
    // part (its home page may come last).
    const wanted: ZipMember[] = [];
    let bytes = 0;
    for (const m of members) {
      const rel = m.path.slice(zip.root.length);
      if (archive.unreadable(m)) locked.push(rel);
      else if (m.size > MAX_SITE_FILE_BYTES) tooLarge.push(`${rel}: ${(m.size / MB).toFixed(1)} MB`);
      else {
        wanted.push(m);
        bytes += m.size;
      }
    }
    const tooMuch = () =>
      new SiteZipTooLarge(
        `${basename(file)} holds more than an import extracts: at most ${MAX_SITE_FILES.toLocaleString('en')} files, ${MAX_SITE_BYTES / MB / 1024} GB in all. Extract it with your computer’s own tools and import the website’s folder.`
      );
    if (wanted.length > MAX_SITE_FILES || bytes > MAX_SITE_BYTES) throw tooMuch();
    let written = 0;
    // The folders made and files written, a name at a time, each by its name as a disk that ignores capitals and
    // spelling compares it (foldName), with its spelling: two that differ only so would be one there (a page's folder
    // another page's), so the second is passed over, on every computer alike. A folder is made, and taken, only once
    // it is on the disk.
    const top: Folder = { spelling: '', children: new Map() };
    // Folders made: no more than an import extracts files, so a ZIP file of deep, empty branches is no website.
    let folders = 0;
    const unusable: string[] = [];
    /** Why a name can't be given here (EINVAL, too long, `?` on Windows, which says it isn't there), while `dir` is. */
    const nameRefused = async (e: unknown) => {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'EINVAL' && code !== 'ENAMETOOLONG' && code !== 'EILSEQ' && code !== 'ENOENT') return false;
      return !!(await fs.stat(dir!).catch(() => null))?.isDirectory();
    };
    opts.onProgress?.(0, wanted.length);
    members: for (const m of wanted) {
      signal?.throwIfAborted();
      const rel = m.path.slice(zip.root.length);
      const parts = rel.split('/');
      const name = parts.pop()!;
      // Its folders, made one at a time, each where the first of its spellings was made.
      let at = top;
      for (const [i, part] of parts.entries()) {
        const key = foldName(part);
        let next = at.children.get(key);
        // Another spelling of a folder made, or a file's name.
        if ((next && next.spelling !== part) || at.files?.has(key)) {
          clash.push(rel);
          continue members;
        }
        if (!next) {
          if (++folders > MAX_SITE_FILES) throw tooMuch();
          // Its path joined once, as it is made: nothing keeps it after.
          const path = join(dir, ...parts.slice(0, i + 1));
          try {
            await fs.mkdir(path, { mode: 0o700 });
          } catch (e) {
            signal?.throwIfAborted();
            // A file took its name.
            if ((e as NodeJS.ErrnoException).code === 'EEXIST') clash.push(rel);
            else if (await nameRefused(e)) unusable.push(rel);
            else throw e;
            continue members;
          }
          next = { spelling: part, children: new Map() };
          at.children.set(key, next);
        }
        at = next;
      }
      const key = foldName(name);
      if (at.children.has(key) || at.files?.has(key)) {
        clash.push(rel);
        continue;
      }
      const target = join(dir, ...parts, name);
      // Checked as it was indexed; checked again here, where it is written.
      const inside = relative(dir, target);
      if (!inside || inside.startsWith(`..${sep}`) || inside === '..') {
        clash.push(rel);
        continue;
      }
      try {
        await pipeline(
          archive.open(m, { signal, maxBytes: MAX_SITE_FILE_BYTES }),
          createWriteStream(target, { flags: 'wx', mode: 0o600 }),
          { signal }
        );
      } catch (e) {
        signal?.throwIfAborted();
        // The member itself damaged: the ZIP file is.
        if (e instanceof ZipError) throw e;
        const code = (e as NodeJS.ErrnoException).code;
        // A name another file or folder took already. Nothing was written: the file there stays as it is.
        if (code === 'EEXIST' || code === 'EISDIR') clash.push(rel);
        else if (await nameRefused(e)) unusable.push(rel);
        else throw e;
        continue;
      }
      (at.files ??= new Set()).add(key);
      written++;
      opts.onProgress?.(written, wanted.length);
    }
    signal?.throwIfAborted();
    if (links) skipped.push(`${plural(links, 'link', 'links')} in the ZIP file: links are not followed.`);
    if (locked.length)
      skipped.push(
        `${plural(locked.length, 'file', 'files')} in the ZIP file that can’t be read, protected by a password or compressed in a way SiteOrigin Builder can’t read (${named(locked)}).`
      );
    if (tooLarge.length)
      skipped.push(
        `${plural(tooLarge.length, 'file', 'files')} in the ZIP file larger than an import takes (${named(tooLarge)}): a file can be at most ${MAX_SITE_FILE_BYTES / MB} MB.`
      );
    if (clash.length)
      skipped.push(
        `${plural(clash.length, 'file', 'files')} in the ZIP file whose names, or their folders’, differ from another’s only in capitals, or are taken by a folder (${named(clash)}).`
      );
    if (unusable.length)
      skipped.push(
        `${plural(unusable.length, 'file', 'files')} in the ZIP file whose names can’t be used on this computer (${named(unusable)}).`
      );
    const made = dir;
    dir = null;
    return { dir: made, skipped };
  } finally {
    await archive.close().catch(() => undefined);
    if (dir) await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
  }
}
