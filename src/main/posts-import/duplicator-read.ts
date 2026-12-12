/**
 * A Duplicator backup read in the import reader (#3704): its description read for the two things the import needs of it
 * (duplicator.ts), its database read into the WordPress site model straight out of its ZIP file (wordpress-dump.ts),
 * and its pictures looked for among the site's uploads in the same ZIP file, all in place, nothing unpacked. A backup
 * saved as a DupArchive (`.daf`, #3707) is read the same way, its headers walked for its list of contents. The ZIP
 * file is opened once for a read and closed however the read ends. It is read only when it is the very file Import
 * looked at, and a review read again reads the very file its first read did (`stamp`, pictures.ts openImportZip). A
 * backup of a WordPress network (#3710) offers its sites as its description lists them, and the one chosen is read
 * alone: its own tables (`<prefix><id>_…`), the network's users, and its own uploads.
 *
 * A backup protected by a password (Duplicator's archive encryption, #3711) is read only with it, checked before any of
 * the backup is read: a DupArchive's against the hash its header keeps, a ZIP file's against the password verifier of
 * one of its encrypted files (its description, else its database, else any). With none, or another, the read ends in
 * a BackupLocked, and Import asks for it. The password opens the archive and goes nowhere else.
 */
import { basename } from 'node:path';
import type { RichPages } from '@shared/richtext';
import { DupArchiveLocked } from '../dup-archive';
import { ZipError } from '../unzip';
import { ArchivePasswordWrong, type ZipArchive, type ZipMember } from '../zip-members';
import {
  dafWithoutBackup,
  damagedBackup,
  dumpOrder,
  duplicatorFiles,
  duplicatorProblem,
  MAX_DESCRIPTION_BYTES,
  multisiteRefusal,
  partialBackup,
  readDescription,
  savedFile,
  type DuplicatorDescription,
  type DuplicatorRefusal
} from './duplicator';
import { keepSite, keptSite } from './kept-site';
import { blogPrefix, offeredSite } from './network';
import { ArchiveChanged, BACKUP_WORDING, networkScoped, openImportZip, zipLookup } from './pictures';
import { BackupLocked, type KnownPosts, type NetworkRead, type ReportProgress, type SourcePost } from './source';
import { DumpError } from './sql-dump';
import { readDumpSite, type DumpSiteOptions } from './wordpress-dump';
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
  } catch (e) {
    throw Object.assign(refused(damagedBackup(name)), { cause: e });
  }
  const read = readDescription(text);
  if (!read) throw refused(damagedBackup(name));
  return read;
}

/**
 * The site in database `dumps` of `archive` (the backup `label`): its files read one after another as one dump, each
 * gzipped or not, twice (readDumpSite), with `progress` told how many of their bytes have been read, after the `before`
 * bytes the ZIP file's list of contents took. `at`: where its tables are (the description's prefix, or a network's site's
 * own, #3710). `ended`: each file must end with Duplicator's end marker (its files of a table, each of which Duplicator
 * closes with it).
 */
async function readBackupDump(
  archive: ZipArchive,
  dumps: readonly ZipMember[],
  at: Pick<DumpSiteOptions, 'prefix' | 'addresses' | 'network'>,
  label: string,
  before: number,
  ended: boolean,
  progress?: ReportProgress
): Promise<WordPressSite> {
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
    const site = await readDumpSite(() => dumps.map(bytes), { ...at, ended });
    // The site's own files are the backup's: WordPress's own uploads folder, when it names no other, is where its uploads
    // are, before any other place an export's may be (an `uploads` folder of something else at the site's top).
    if (site.uploads && !site.uploads.folders.length) site.uploads.folders = [['wp-content', 'uploads']];
    return site;
  } catch (e) {
    // The dump's own errors say where it went wrong and never what a row held; the ZIP file's, which of its files is
    // damaged. Anything else is never quoted, in case it does.
    if (e instanceof ZipError)
      throw new Error(
        `${label} can’t be read: ${e.message.replace(/ in that ZIP file /, ' in the backup ').replace(/ Download or copy the ZIP file again/, ' Download or copy the backup again')}`,
        { cause: e }
      );
    throw new Error(`${label} holds a WordPress database that can’t be read: ${e instanceof DumpError ? e.message : 'it is damaged.'}`, {
      cause: e
    });
  }
}

/** How many of a ZIP file's encrypted files must say a password is theirs: each verifier lets another through once in 65,536. */
const VERIFIERS = 3;

/**
 * Whether ZIP file `archive`, the Duplicator backup `files`, was protected with `password` (#3711), as the password
 * verifiers of its encrypted files tell: its description's, its database's, then any other's, up to VERIFIERS of them
 * (each its own salt, so each its own check), since Duplicator protects every file of a backup with the one password.
 * Nothing of what they protect is read. A BackupLocked when it needs one and has none, or has another; nothing when none
 * of its files is encrypted. A file of the backup's own that can't be checked is damage; another (a picture) is passed
 * over for the next, and left to be named when it is read, as a damaged picture is.
 */
async function unlockZip(
  archive: ZipArchive,
  files: { description: ZipMember; dumps: readonly ZipMember[] },
  password: string | undefined,
  name: string
): Promise<void> {
  const sealed = (m: ZipMember) => m.encrypted === 'aes' && !m.directory && !m.special;
  const own = new Set<ZipMember>([files.description, ...files.dumps]);
  const candidates = [...new Set([...own, ...archive.members])].filter(sealed);
  if (!candidates.length) return;
  if (password === undefined || !archive.unlocks) throw new BackupLocked(false);
  let told = 0;
  for (const m of candidates) {
    if (told >= VERIFIERS) break;
    const opens = await archive.unlocks(m).catch(() => {
      if (own.has(m)) throw refused(damagedBackup(name));
      return null;
    });
    if (opens === false) throw new BackupLocked(true);
    if (opens) told++;
  }
  // Not one of them could tell the password.
  if (!told) throw refused(damagedBackup(name));
}

/**
 * The posts of Duplicator backup `file` (#3704), and with `withPages` its ordinary pages, as readWordPress reads an
 * export's: its database read from the ZIP file, its pictures looked for among the site's uploads in it. `keeping` is
 * readWordPress's (#3699). `stamp`: what the ZIP file was when Import looked at it, or when the review's first read read
 * it (PictureOrigin.stamp); one replaced or written to since is not read. A backup of a WordPress network (#3710) is read
 * for the site `site` names, by its blog ID; with none named, its sites are what is read (NetworkRead), as its
 * description lists them. A network of one site is that site's. `password`: the one the author gave for a backup
 * protected by one (#3711), which only ever opens it; with none, or the wrong one, rejects with a BackupLocked before
 * anything but what tells it is read.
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
  stamp?: string,
  site?: string,
  password?: string
): Promise<WordPressRead | NetworkRead> {
  const label = basename(file);
  const name = `“${label}”`;
  // The ZIP file's list of contents is read first, which on a slow disk takes a while: how far it has got is said.
  let listed = 0;
  const onIndex = (done: number) => {
    listed = done;
    progress?.({ phase: 'file', done });
  };
  const opened = await openImportZip(file, {
    onIndex,
    dupArchive: 'index',
    ...(stamp === undefined ? {} : { stamp }),
    ...(password === undefined ? {} : { password })
  }).catch((e: Error) => {
    // A DupArchive's password, missing or not the one its header's hash was made from (#3711): asked for.
    if (e instanceof DupArchiveLocked || e instanceof ArchivePasswordWrong) throw new BackupLocked(e instanceof ArchivePasswordWrong);
    throw new Error(
      e instanceof ArchiveChanged
        ? `${label} changed after it was chosen. Choose Import… again.`
        : `${label} can’t be read: ${e instanceof ZipError ? e.message.replace(/^That (?:ZIP file|backup)/, 'the backup') : e.message}`,
      { cause: e }
    );
  });
  const { archive } = opened;
  try {
    const files = duplicatorFiles(archive);
    // A DupArchive is taken by its header alone (import-kind.ts): its files are first listed here.
    if (!files)
      throw archive.format === 'daf'
        ? refused(dafWithoutBackup(name))
        : new Error(`${name} is no longer a Duplicator backup. Choose Import… again.`);
    const problem = duplicatorProblem(archive, files, name);
    if (problem || files === 'ambiguous') throw refused(problem ?? damagedBackup(name));
    // A ZIP file's password (#3711), told before its description or anything else of it is read.
    if (archive.format === 'zip') await unlockZip(archive, files, password, name);
    const read = await description(archive, files.description, name);
    const dumps = dumpOrder(files, read.dumpFiles);
    if (dumps === 'partial') throw refused(partialBackup(name, savedFile(archive)));
    if (!dumps) throw refused(damagedBackup(name));
    let at: Pick<DumpSiteOptions, 'prefix' | 'addresses' | 'network'> = read.prefix === undefined ? {} : { prefix: read.prefix };
    if (read.multisite) {
      // A network's (#3710): the site chosen, or its one site; with neither, its sites, as its description lists them.
      const { network, prefix: base } = read;
      if (!network || base === undefined) throw refused(multisiteRefusal(name));
      const chosen =
        site !== undefined ? network.sites.find((s) => s.id === site) : network.sites.length === 1 ? network.sites[0] : undefined;
      if (site !== undefined && !chosen) throw new Error(`${name} no longer holds the site chosen. Choose Import… again.`);
      if (!chosen) return { sites: network.sites.map((s) => offeredSite(s.id, s.name, [s.home, s.siteurl], s.id === network.main)) };
      // Its own tables and addresses, and the network's users.
      at = {
        prefix: blogPrefix(base, chosen.id),
        addresses: { home: chosen.home, siteurl: chosen.siteurl },
        network: { id: chosen.id, main: chosen.id === network.main, base }
      };
    }
    // What the review kept is read on from where the ZIP file's list of contents left off, so how far it has got only goes forward.
    const after: ReportProgress | undefined =
      progress &&
      ((p) =>
        progress(p.phase === 'file' ? { ...p, done: listed + p.done, ...(p.total === undefined ? {} : { total: listed + p.total }) } : p));
    const wp =
      keeping && 'from' in keeping
        ? await keptSite(keeping.from, after)
        : await readBackupDump(archive, dumps, at, label, listed, !!read.dumpFiles?.length && files.dumpFolder !== undefined, progress);
    let kept: WordPressRead['kept'];
    if (keeping && 'keep' in keeping) {
      // Kept before it is converted, which lets go of its items.
      kept = await keepSite(wp, keeping.keep, progress).catch(() => {
        throw new Error(
          `${label} was read, but the review could not keep what was read on this computer. Check that there is space on the disk, then try again.`
        );
      });
    }
    // The site's own files are at the top of the ZIP file, as Duplicator writes them; a network's site takes only its own pictures (#3710).
    // One protected by a password (#3711) is opened again for its pictures only with it, which its review holds.
    const lookup = zipLookup(
      archive,
      {
        kind: 'zip',
        place: BACKUP_WORDING.place,
        file,
        stamp: opened.stamp,
        prefix: '',
        ...(archive.sealed ? { encrypted: true as const } : {})
      },
      BACKUP_WORDING
    );
    const place = wp.uploads?.network;
    const pictures = place ? networkScoped(lookup, place, ['wp-content']) : lookup;
    const source = await wordpressSource(wp, {
      label,
      pictures,
      pages,
      emit,
      known,
      withPages,
      postTypes,
      consume: true,
      progress,
      readFrom: 'backup'
    });
    return kept ? { ...source, kept } : source;
  } finally {
    await archive.close();
  }
}
