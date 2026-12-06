/**
 * A Duplicator backup (#3704): the ZIP file Duplicator (Lite or Pro) saves beside its `installer.php`, holding the
 * site's own folder (`wp-admin`, `wp-content/…`) and a `dup-installer/` folder that describes the backup and holds the
 * site's database. `installer.php` is never needed. Duplicator has named those files three ways over the years:
 *
 * - `dup-installer/dup_descriptors_<hash>/archive.txt`, the database in `…/db_dumps/`, from Duplicator 5 and Duplicator
 *   Pro 4.5.20: one file (`<date>-dump.sql`, or `.sql.gz`), or from Duplicator 5.2 `schema.sql.gz` and a gzipped file
 *   for each table, read in the order the description lists them (`dbInfo.dumpFiles`);
 * - `dup-installer/dup-archive__<hash>.txt` and `dup-installer/dup-database__<hash>.sql` (or `.sql.gz`) before that;
 * - `dup-installer/archive.txt` and `database.sql` (in `dup-installer/`, or at the top) in the oldest.
 *
 * Where the host has no ZIP, or its author picks it, Duplicator saves the same files in its own archive format instead,
 * a DupArchive (`.daf`, #3707), which is read in place as a ZIP file is (dup-archive.ts) and taken the same way.
 *
 * Import tells a backup by those names alone, in the main process (duplicatorFiles, duplicatorProblem). The description
 * (`archive.txt`) is JSON holding the site's `wp-config.php` (its database password, keys and salts), so it is read only
 * in the import reader (duplicator-read.ts), and of it only the table prefix, whether the site is a multisite network
 * and which sites it has (#3710), and the order of its database's files are taken (readDescription): nothing else of it
 * is kept, said, or passed on.
 *
 * Nothing here depends on Electron, so it is unit tested directly.
 */
import type { ZipArchive, ZipMember } from '../zip-members';
import { blogId, siteAddress } from './network';
import { MAX_NETWORK_SITES } from './source';

/** The largest description read. A large site's lists its plugins, themes and tables, well inside this. */
export const MAX_DESCRIPTION_BYTES = 16 * 1024 * 1024;

/** A table prefix as WordPress takes one (`wp-config.php`'s `$table_prefix`): letters, digits and underscores. */
const PREFIX = /^[A-Za-z0-9_]{1,64}$/;

/** Duplicator 5's folder of descriptions, the hashed names before it, and the oldest names. */
const FOLDERED = /^dup-installer\/dup_descriptors_([^/]+)\/archive\.txt$/;
const HASHED = /^dup-installer\/dup-archive__([^/]+)\.txt$/;
const OLDEST = 'dup-installer/archive.txt';
const OLDEST_DUMPS = ['dup-installer/database.sql', 'dup-installer/database.sql.gz', 'database.sql', 'database.sql.gz'];
/** A file of a database dump, gzipped or not, in Duplicator 5's folder of them: its folder. */
const DUMP_FOLDER = /^(dup-installer\/dup_descriptors_[^/]+\/db_dumps\/)[^/]+\.sql(?:\.gz)?$/i;
/** The one file of a dump not made a table at a time (`<date>-dump.sql`, or `.sql.gz`). */
const WHOLE_DUMP = /-dump\.sql(\.gz)?$/i;
/** A dump file the description lists (`schema.sql`, `wp_posts-h<digest>.sql`): Duplicator's own names are only these characters. */
const LISTED_NAME = /^[A-Za-z0-9._-]{1,255}$/;
/** The most dump files a description is taken to list: a file a table, and a database has far fewer tables. */
const MAX_LISTED = 100_000;

/** Where a Duplicator backup's description and database are in its ZIP file. */
export interface DuplicatorFiles {
  description: ZipMember;
  /**
   * The database dump's files, in no order: one, or Duplicator 5's schema and a file for each table, which
   * dumpOrder puts in the order the description lists them. Empty: none was found.
   */
  dumps: ZipMember[];
  /** Duplicator 5's folder of the dump's files (`…/db_dumps/`), whose names the description lists. */
  dumpFolder?: string;
}

/**
 * Where the description and database of Duplicator backup `archive` are, by their names: null when it is no Duplicator
 * backup (no description in `dup-installer/` at the top of the ZIP file), `ambiguous` when it holds more than one
 * backup with its database. A description whose database is not there has no `dumps`, and is the answer only when no
 * description has one.
 */
export function duplicatorFiles(archive: ZipArchive): DuplicatorFiles | 'ambiguous' | null {
  const files = archive.members.filter((m) => !m.directory && !m.special);
  const byPath = new Map(files.map((m) => [m.path, m]));
  // Each folder's dump files, gathered in one pass however many descriptions the ZIP file holds.
  const inFolder = new Map<string, ZipMember[]>();
  for (const m of files) {
    const folder = DUMP_FOLDER.exec(m.path)?.[1];
    if (folder === undefined) continue;
    const list = inFolder.get(folder);
    if (list) list.push(m);
    else inFolder.set(folder, [m]);
  }
  // Newest first, so a backup whose database is missing is answered for by the newest description.
  const found: DuplicatorFiles[] = [];
  for (const description of files) {
    if (!FOLDERED.test(description.path)) continue;
    const dumpFolder = `${description.path.slice(0, -'archive.txt'.length)}db_dumps/`;
    found.push({ description, dumpFolder, dumps: inFolder.get(dumpFolder) ?? [] });
  }
  for (const description of files) {
    const hash = HASHED.exec(description.path)?.[1];
    if (hash === undefined) continue;
    // Only the database of the same backup: one of another hash is another backup's.
    const dump = byPath.get(`dup-installer/dup-database__${hash}.sql`) ?? byPath.get(`dup-installer/dup-database__${hash}.sql.gz`);
    found.push({ description, dumps: dump ? [dump] : [] });
  }
  const oldest = byPath.get(OLDEST);
  if (oldest) {
    const dump = OLDEST_DUMPS.map((p) => byPath.get(p)).find((m) => m !== undefined);
    found.push({ description: oldest, dumps: dump ? [dump] : [] });
  }
  if (!found.length) return null;
  // A description left from another backup beside this one's is passed over; two whole backups can't be told apart.
  const whole = found.filter((f) => f.dumps.length);
  if (whole.length > 1) return 'ambiguous';
  return whole[0] ?? found[0];
}

/**
 * The files of backup `files`' database in the order they are read: those its description lists (`listed`, Duplicator
 * 5's schema and then each table's), or its one dump file. `partial` when a file listed is not in the backup, null when
 * which to read can't be told.
 */
export function dumpOrder(files: DuplicatorFiles, listed: readonly string[] | undefined): ZipMember[] | 'partial' | null {
  const { dumps, dumpFolder } = files;
  if (dumpFolder === undefined) return dumps.length === 1 ? dumps : null;
  if (listed?.length) {
    const byPath = new Map(dumps.map((m) => [m.path, m]));
    const ordered: ZipMember[] = [];
    for (const name of listed) {
      // Kept gzipped, as Duplicator keeps them, or not.
      const member = byPath.get(`${dumpFolder}${name}.gz`) ?? byPath.get(`${dumpFolder}${name}`);
      if (!member) return 'partial';
      ordered.push(member);
    }
    return ordered;
  }
  if (dumps.length === 1) return dumps;
  const whole = dumps.filter((m) => WHOLE_DUMP.test(m.path));
  return whole.length === 1 ? whole : null;
}

/** How the refusals name the file Duplicator saved a backup in: its ZIP file, or its DupArchive (#3707). */
export const savedFile = (archive: Pick<ZipArchive, 'format'>) => (archive.format === 'daf' ? '.daf file' : 'ZIP file');

/** Why Import can't take a Duplicator backup: what it is (said of `name`), and what to do instead. */
export interface DuplicatorRefusal {
  looks: string;
  instead: string;
}

/** A backup that is damaged, in the words Import uses for one. */
export const damagedBackup = (name: string): DuplicatorRefusal => ({
  looks: `${name} is a Duplicator backup that is damaged, so it can’t be read.`,
  instead: 'Download or copy the backup again, then try again.'
});

/** A backup (saved as a `file`, savedFile) that holds only part of its database (some of its tables' files left out of it). */
export const partialBackup = (name: string, file = 'ZIP file'): DuplicatorRefusal => ({
  looks: `${name} is a Duplicator backup that holds only part of the site’s database.`,
  instead: `In Duplicator, make a full backup of the site, then import its ${file}.`
});

/**
 * A backup (saved as a `file`, savedFile) protected by a password in a way Import can't open: encrypted other than as
 * Duplicator's archive encryption encrypts it (WinZip AES), which Import opens with the backup's password (#3711).
 */
export const lockedBackup = (name: string, file = 'ZIP file'): DuplicatorRefusal => ({
  looks: `${name} is a Duplicator backup protected by a password in a way Import can’t open.`,
  instead: `In Duplicator, make the backup again, with or without its archive encryption, then import its ${file} as Duplicator saved it.`
});

/**
 * Whether `member` of `archive` can be read, once any password it needs is given: one encrypted as Duplicator's archive
 * encryption encrypts it (WinZip AES, #3711) is, when it is kept in a way Import reads.
 */
const readable = (archive: ZipArchive, member: ZipMember) =>
  member.encrypted === 'aes' && member.aesBits !== null && !member.directory && !member.special
    ? member.method === 0 || member.method === 8
    : !archive.unreadable(member);

/**
 * Why Import can't take the Duplicator backup `files` of `archive` (named `name`, quoted) as its list of contents shows
 * it, or null when it may: protected by a password in a way Import can't open, with no database, or holding more than
 * one backup. Nothing in it is read; one protected by Duplicator's own archive encryption asks for its password as it is
 * read (#3711).
 */
export function duplicatorProblem(archive: ZipArchive, files: DuplicatorFiles | 'ambiguous', name: string): DuplicatorRefusal | null {
  const file = savedFile(archive);
  if (files === 'ambiguous')
    return {
      looks: `${name} holds more than one Duplicator backup.`,
      instead: `Import the ${file} Duplicator saved for the one backup, as it saved it.`
    };
  const { description, dumps } = files;
  // Duplicator's archive encryption encrypts every file of the backup with WinZip AES; any other is not its own.
  if ([description, ...dumps].some((m) => m.encrypted && (m.encrypted !== 'aes' || m.aesBits === null))) return lockedBackup(name, file);
  if (!dumps.length)
    return {
      looks: `${name} is a Duplicator backup without the site’s database.`,
      instead: `In Duplicator, make the backup again with its database, then import its ${file}.`
    };
  if (!readable(archive, description) || description.size > MAX_DESCRIPTION_BYTES || dumps.some((m) => !readable(archive, m)))
    return damagedBackup(name);
  return null;
}

/** A site of a network as a backup's description lists it (#3710): its blog ID, and its name and addresses when it gives them. */
export interface DescribedSite {
  id: string;
  name?: string;
  home?: string;
  siteurl?: string;
}

/** What a backup's description says that the import needs: never anything else of it. */
export interface DuplicatorDescription {
  /** The site's table prefix, when it gives one WordPress takes: a network's base prefix. */
  prefix?: string;
  multisite: boolean;
  /**
   * A network's sites (`subsites`, #3710), and which is its main site (`main_site_id`, the first when it names none):
   * absent when the description lists none that can be read, or too many to offer.
   */
  network?: { main: string; sites: DescribedSite[] };
  /** Duplicator 5's database files in the order they are read (`dbInfo.dumpFiles`): its schema, then each table's. */
  dumpFiles?: string[];
}

/** A network's sites as description field `subsites` lists them, each by a blog ID of its own; null when they can't be read. */
function describedSites(listed: unknown): DescribedSite[] | null {
  if (!Array.isArray(listed) || !listed.length || listed.length > MAX_NETWORK_SITES) return null;
  const ids = new Set<string>();
  const sites: DescribedSite[] = [];
  for (const x of listed) {
    const site = x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null;
    const id = blogId(site?.id);
    if (!site || id === null || ids.has(id)) return null;
    ids.add(id);
    const home = siteAddress(site.fullHomeUrl);
    const siteurl = siteAddress(site.fullSiteUrl);
    sites.push({
      id,
      ...(typeof site.blogname === 'string' ? { name: site.blogname.slice(0, 1000) } : {}),
      ...(home ? { home } : {}),
      ...(siteurl ? { siteurl } : {})
    });
  }
  return sites;
}

/** The fields of description `text` the import reads; null when it isn't a description that can be read. */
export function readDescription(text: string): DuplicatorDescription | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const { wp_tableprefix: prefix, mu_mode: mode, dbInfo, subsites, main_site_id: mainId } = parsed as Record<string, unknown>;
  // A network is `mu_mode` 1 (subdomains) or 2 (folders), as a number or its digits; a single site's is 0, or none.
  const multisite = (typeof mode === 'number' && mode > 0) || (typeof mode === 'string' && /^\s*\d+\s*$/.test(mode) && Number(mode) > 0);
  // Empty, or none, when the database is one file. A list that isn't one of file names can't say which files to read.
  const listed = dbInfo && typeof dbInfo === 'object' ? (dbInfo as Record<string, unknown>).dumpFiles : undefined;
  if (
    listed !== undefined &&
    listed !== null &&
    !(
      Array.isArray(listed) &&
      listed.length <= MAX_LISTED &&
      listed.every((f) => typeof f === 'string' && LISTED_NAME.test(f) && f !== '.' && f !== '..') &&
      new Set(listed).size === listed.length
    )
  )
    return null;
  const dumpFiles = Array.isArray(listed) && listed.length ? (listed as string[]) : undefined;
  // Only a network's sites are offered; a single site's description lists it alone.
  const sites = multisite ? describedSites(subsites) : null;
  const network = sites ? { main: blogId(mainId) ?? '1', sites } : undefined;
  return {
    ...(typeof prefix === 'string' && PREFIX.test(prefix) ? { prefix } : {}),
    multisite,
    ...(network ? { network } : {}),
    ...(dumpFiles ? { dumpFiles } : {})
  };
}

/** A DupArchive (#3707) whose headers, walked to the end, name no backup's description: Duplicator's archive of something else. */
export const dafWithoutBackup = (name: string): DuplicatorRefusal => ({
  looks: `${name} is an archive in Duplicator’s own format (.daf) that holds no backup of a WordPress site.`,
  instead: 'Import takes the .daf file Duplicator saves for a backup of the whole site, as it saved it.'
});

/** Why Import can't take a backup of a multisite network whose sites it can't tell (#3710), and what to do instead. */
export const multisiteRefusal = (name: string): DuplicatorRefusal => ({
  looks: `${name} is a Duplicator backup of a WordPress multisite network that doesn’t list its sites in a way Import can read.`,
  instead:
    'Make the backup again with the latest Duplicator, or in WordPress choose Tools → Export on the site to import, then import the file it saves.'
});
