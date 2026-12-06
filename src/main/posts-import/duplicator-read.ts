/**
 * A Duplicator backup read in the import reader (#3704): its description read for the two things the import needs of it
 * (duplicator.ts), its database read into the WordPress site model straight out of its ZIP file (wordpress-dump.ts),
 * and its pictures looked for among the site's uploads in the same ZIP file, all in place, nothing unpacked. A backup
 * saved as a DupArchive (`.daf`, #3707) is read the same way, its headers walked for its list of contents. The ZIP
 * file is opened once for a read and closed however the read ends. It is read only when it is the very file Import
 * looked at, and a review read again reads the very file its first read did (`stamp`, pictures.ts openImportZip).
 */
import { basename } from 'node:path';
import type { RichPages } from '@shared/richtext';
import { ZipError } from '../unzip';
import type { ZipArchive, ZipMember } from '../zip-members';
import { dafWithoutBackup, damagedBackup, dumpOrder, duplicatorFiles, duplicatorProblem, MAX_DESCRIPTION_BYTES, multisiteRefusal, partialBackup, readDescription, savedFile, type DuplicatorDescription, type DuplicatorRefusal } from './duplicator';
import { keepSite, keptSite } from './kept-site';
import { ArchiveChanged, BACKUP_WORDING, openImportZip, zipLookup } from './pictures';
import type { KnownPosts, ReportProgress, SourcePost } from './source';
import { DumpError } from './sql-dump';
import { readDumpSite } from './wordpress-dump';
import type { WordPressSite } from './wordpress-site';
import { wordpressSource } from './wordpress-source';
import type { SiteKeeping, WordPressRead } from './wxr';

/** A refusal as the reader says it: what the backup is, and what to do instead. */
const refused = (r: DuplicatorRefusal) => new Error(`${r.looks} ${r.instead}`);

/**
 * What description `member` of `archive` (the backup `name`) says the import needs. Its text, holding the site's
 * `wp-config.php`, goes no further than this: a description that can't be read is called damaged, never quoted.
 */
async function description(archive: ZipArchive, member: ZipMember, name: string): Promise<DuplicatorDescription> {
  let text: string;
  try {
    text = await archive.readText(member, { maxBytes: MAX_DESCRIPTION_BYTES });
  } catch {
    throw refused(damagedBackup(name));
  }
  const read = readDescription(text);
  if (!read) throw refused(damagedBackup(name));
  return read;
}

/**
 * The site in database `dumps` of `archive` (the backup `label`): its files read one after another as one dump, each
 * gzipped or not, twice (readDumpSite), with `progress` told how many of their bytes have been read, after the `before`
 * bytes the ZIP file's list of contents took. `prefix`: the description's. `ended`: each file must end with Duplicator's
 * end marker (its files of a table, each of which Duplicator closes with it).
 */
async function readBackupDump(archive: ZipArchive, dumps: readonly ZipMember[], prefix: string | undefined, label: string, before: number, ended: boolean, progress?: ReportProgress): Promise<WordPressSite> {
  // Read twice: its bytes count twice.
  const total = before + dumps.reduce((sum, m) => sum + m.size, 0) * 2;
  let done = before;
  progress?.({ phase: 'file', done, total });
  // Each file opened only when its turn comes: a database can have a file for each of hundreds of tables.
  async function* bytes(m: ZipMember): AsyncGenerator<Uint8Array> {
    for await (const chunk of archive.open(m) as AsyncIterable<Buffer>) {
      done += chunk.length;
      progress?.({ phase: 'file', done, total });
      yield chunk;
    }
  }
  try {
    return await readDumpSite(() => dumps.map(bytes), { ...(prefix === undefined ? {} : { prefix }), ended });
  } catch (e) {
    // The dump's own errors say where it went wrong and never what a row held; the ZIP file's, which of its files is
    // damaged. Anything else is never quoted, in case it does.
    if (e instanceof ZipError) throw new Error(`${label} can’t be read: ${e.message.replace(/ in that ZIP file /, ' in the backup ').replace(/ Download or copy the ZIP file again/, ' Download or copy the backup again')}`);
    throw new Error(`${label} holds a WordPress database that can’t be read: ${e instanceof DumpError ? e.message : 'it is damaged.'}`);
  }
}

/**
 * The posts of Duplicator backup `file` (#3704), and with `withPages` its ordinary pages, as readWordPress reads an
 * export's: its database read from the ZIP file, its pictures looked for among the site's uploads in it. `keeping` is
 * readWordPress's (#3699). `stamp`: what the ZIP file was when Import looked at it, or when the review's first read read
 * it (PictureOrigin.stamp); one replaced or written to since is not read.
 */
export async function readDuplicator(
  file: string,
  pages: RichPages,
  emit?: (posts: SourcePost[]) => void,
  known?: KnownPosts,
  withPages = false,
  postTypes?: readonly string[],
  progress?: ReportProgress,
  keeping?: SiteKeeping,
  stamp?: string
): Promise<WordPressRead> {
  const label = basename(file);
  const name = `“${label}”`;
  // The ZIP file's list of contents is read first, which on a slow disk takes a while: how far it has got is said.
  let listed = 0;
  const onIndex = (done: number) => {
    listed = done;
    progress?.({ phase: 'file', done });
  };
  const opened = await openImportZip(file, { onIndex, dupArchive: 'index', ...(stamp === undefined ? {} : { stamp }) }).catch((e: Error) => {
    throw new Error(e instanceof ArchiveChanged ? `${label} changed after it was chosen. Choose Import… again.` : `${label} can’t be read: ${e instanceof ZipError ? e.message.replace(/^That (?:ZIP file|backup)/, 'the backup') : e.message}`);
  });
  const { archive } = opened;
  try {
    const files = duplicatorFiles(archive);
    // A DupArchive is taken by its header alone (import-kind.ts): its files are first listed here.
    if (!files) throw archive.format === 'daf' ? refused(dafWithoutBackup(name)) : new Error(`${name} is no longer a Duplicator backup. Choose Import… again.`);
    const problem = duplicatorProblem(archive, files, name);
    if (problem || files === 'ambiguous') throw refused(problem ?? damagedBackup(name));
    const read = await description(archive, files.description, name);
    if (read.multisite) throw refused(multisiteRefusal(name));
    const dumps = dumpOrder(files, read.dumpFiles);
    if (dumps === 'partial') throw refused(partialBackup(name, savedFile(archive)));
    if (!dumps) throw refused(damagedBackup(name));
    // What the review kept is read on from where the ZIP file's list of contents left off, so how far it has got only goes forward.
    const after: ReportProgress | undefined = progress && ((p) => progress(p.phase === 'file' ? { ...p, done: listed + p.done, ...(p.total === undefined ? {} : { total: listed + p.total }) } : p));
    const site = keeping && 'from' in keeping ? await keptSite(keeping.from, after) : await readBackupDump(archive, dumps, read.prefix, label, listed, !!read.dumpFiles?.length && files.dumpFolder !== undefined, progress);
    let kept: WordPressRead['kept'];
    if (keeping && 'keep' in keeping) {
      // Kept before it is converted, which lets go of its items.
      kept = await keepSite(site, keeping.keep, progress).catch(() => {
        throw new Error(`${label} was read, but the review could not keep what was read on this computer. Check that there is space on the disk, then try again.`);
      });
    }
    // The site's own files are at the top of the ZIP file, as Duplicator writes them.
    const pictures = zipLookup(archive, { kind: 'zip', place: BACKUP_WORDING.place, file, stamp: opened.stamp, prefix: '' }, BACKUP_WORDING);
    const source = await wordpressSource(site, { label, pictures, pages, emit, known, withPages, postTypes, consume: true, progress });
    return kept ? { ...source, kept } : source;
  } finally {
    await archive.close();
  }
}
