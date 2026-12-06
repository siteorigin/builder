/**
 * An All-in-One WP Migration backup (`.wpress`, #3703) read for the import, in the import reader's process: the site in
 * its `database.sql` read into the WordPress site model by the dump reader (wordpress-dump.ts), as a WXR export of the
 * same site is, and its pictures looked for among its `uploads/` members, read in place when the author imports.
 * Nothing is unpacked.
 *
 * The backup is walked header by header first (wpress.ts), and only then is anything read: a backup this import
 * doesn't cover is refused before its database or any picture is, saying why. Its `package.json` (always its first
 * member) says whether it is encrypted or compressed, and whether the site ran on SQLite; a `multisite.json` member
 * marks a network's. A compressed backup's members are decompressed as they are read (#3708); the others come later in
 * #3689. What the backup holds beyond the dump reader's allowlist (its
 * `package.json`'s other fields, its plugins' and themes' files, every other table) is never kept.
 */
import type { FileHandle } from 'node:fs/promises';
import { basename } from 'node:path';
import type { RichPages } from '@shared/richtext';
import { openRegularFile } from '../regular-file';
import { WpressError, fileSource, readWpressMember, scanWpress, wpressMemberBytes, type WpressCompression, type WpressMember, type WpressSource } from '../wpress';
import { archiveStamp } from './files';
import { keepSite, keptSite } from './kept-site';
import { BACKUP_WORDING, wpressLookup } from './pictures';
import { DumpError, SERVMASK_PREFIX } from './sql-dump';
import { readDumpSite } from './wordpress-dump';
import type { WordPressSite } from './wordpress-site';
import { wordpressSource } from './wordpress-source';
import type { KnownPosts, PictureOrigin, ReportProgress, SourcePost } from './source';
import type { SiteKeeping, WordPressRead } from './wxr';

/** The most a backup's `package.json` may hold: the plugin writes a few kilobytes. */
const MAX_PACKAGE_BYTES = 1024 * 1024;
/** The most of a `db.php` drop-in read to tell whether it is SQLite's, from its start: SQLite's says so in its first lines. */
const MAX_DROPIN_BYTES = 256 * 1024;
/** The most members under `uploads/` a backup's pictures are looked for among, and the most their paths may hold. */
export const MAX_UPLOADS = 1_000_000;
const MAX_UPLOAD_NAME_BYTES = 256 * 1024 * 1024;

/** The SQLite Database Integration plugin, which a site on SQLite runs (#3689 leaves those sites out). */
const SQLITE_PLUGIN = 'sqlite-database-integration/load.php';
/** WordPress Playground's must-use plugins that load SQLite, as a backup of a Playground site holds them. */
const isSqliteMember = (name: string) => name === 'mu-plugins/0-sqlite.php' || name.startsWith('mu-plugins/sqlite-database-integration/');
/** A `db.php` drop-in that makes WordPress keep its content in SQLite: SQLite Database Integration's, or wp-sqlite-db's. */
const SQLITE_DROPIN = /define\(\s*['"](?:DB_ENGINE|DATABASE_TYPE)['"]\s*,\s*['"]sqlite['"]|SQLite integration \(Drop-in\)|\bWP_SQLite_DB\b/i;

/** Why a backup can't be imported: said as it is, never as a fault in the file. */
export class WpressRefusal extends Error {}

/** What a backup's `package.json` says that the import uses: never any of the rest of it. */
interface Package {
  encrypted: boolean;
  /** How its members are compressed; `unknown` for a way the plugin doesn't write. */
  compression: WpressCompression | 'unknown' | null;
  sqlite: boolean;
  noDatabase: boolean;
  /** The site's addresses, for a site whose database names none. */
  home?: string;
  siteurl?: string;
}

/** An http(s) address, without anything but its scheme, host, port and path, or undefined. */
function address(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length > 2048 || !v.trim()) return undefined;
  try {
    const url = new URL(v.trim());
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return undefined;
    return `${url.origin}${url.pathname}`;
  } catch {
    return undefined;
  }
}

/** PHP's empty(): false, 0, '', '0', null, an empty array (a JSON object, decoded as one, too). */
const phpEmpty = (v: unknown) => !v || v === '0' || (typeof v === 'object' && Object.keys(v).length === 0);

function readPackage(bytes: Buffer, label: string): Package {
  let json: unknown;
  try {
    json = JSON.parse(bytes.toString('utf8'));
  } catch {
    json = null;
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new WpressRefusal(`${label} isn’t an All-in-One WP Migration backup that can be read: its package.json is damaged.`);
  const p = json as Record<string, unknown>;
  const compression = p.Compression && typeof p.Compression === 'object' ? (p.Compression as Record<string, unknown>) : {};
  // As the plugin reads it: compressed only when it is on and names a type (neither is empty(), as PHP says).
  const type = compression.Type;
  const on = !phpEmpty(compression.Enabled) && !phpEmpty(type);
  const plugins = Array.isArray(p.Plugins) ? p.Plugins : p.Plugins && typeof p.Plugins === 'object' ? Object.values(p.Plugins) : [];
  return {
    encrypted: !!p.Encrypted,
    compression: !on ? null : type === 'gzip' || type === 'bzip2' ? type : 'unknown',
    sqlite: plugins.some((name) => name === SQLITE_PLUGIN),
    noDatabase: !!p.NoDatabase,
    home: address(p.HomeURL),
    siteurl: address(p.SiteURL)
  };
}

/** Each reason a backup is refused, in words, naming the file (`label`). */
const refusals = {
  encrypted: (label: string) => `${label} is protected by a password, and Import can’t open an encrypted backup yet. In All-in-One WP Migration, export the site again without a password, then import that file.`,
  compression: (label: string) => `${label} is compressed in a way Import can’t open. In All-in-One WP Migration, export the site again with gzip or bzip2 compression, or none, then import that file.`,
  multisite: (label: string) => `${label} is a backup of a WordPress network (multisite), and Import can’t take one yet. Export a single site of the network, then import that file.`,
  sqlite: (label: string) => `${label} is a backup of a WordPress site that keeps its content in SQLite (as WordPress Playground does), which Import can’t read. In WordPress, choose Tools → Export, then import the file it saves.`,
  noDatabase: (label: string) => `${label} holds no database, so it has none of the site’s posts or pages. In All-in-One WP Migration, export the site again with its database, then import that file.`,
  notBackup: (label: string) => `${label} isn’t an All-in-One WP Migration backup that can be read: it holds no package.json.`
};

/** What walking a backup's headers found: its database, its pictures by path, and what its package.json says. */
interface Walked {
  database?: WpressMember;
  pictures: Map<string, WpressMember>;
  pkg?: Package;
}

/** A member path a picture can be looked up by: under `uploads/`, each segment a plain name. */
const isPicturePath = (name: string) => name.startsWith('uploads/') && name.split('/').every((s) => s !== '' && s !== '.' && s !== '..' && !/[\\\0]/.test(s));

/**
 * Walk the backup's headers, refusing it the moment it shows it is one this import doesn't cover. With `check` false
 * (a review read again, from a backup already checked), only its pictures are indexed.
 */
async function walk(source: WpressSource, label: string, { check, signal, progress }: { check: boolean; signal?: AbortSignal; progress?: ReportProgress }): Promise<Walked> {
  const out: Walked = { pictures: new Map() };
  let nameBytes = 0;
  let dropin: WpressMember | undefined;
  let sqlite = false;
  const once = (m: WpressMember, seen: unknown) => {
    // Two of a member the import reads: which one the plugin would use is not for the import to guess.
    if (seen) throw new WpressError('it is damaged or incomplete. Download or copy it again, then try again.');
    return m;
  };
  for await (const m of scanWpress(source, { signal, onProgress: (done, total) => progress?.({ phase: 'archive', done, total }) })) {
    if (isPicturePath(m.name)) {
      if (!out.pictures.has(m.name)) {
        nameBytes += m.name.length;
        if (out.pictures.size >= MAX_UPLOADS || nameBytes > MAX_UPLOAD_NAME_BYTES) throw new WpressRefusal(`${label} holds more files in its uploads folder than Import can look through.`);
      }
      // A file written twice is the later one, as the plugin restores it.
      out.pictures.set(m.name, m);
      continue;
    }
    if (m.name === 'database.sql') out.database = once(m, out.database);
    // Read again too, for how the pictures are compressed: never compressed itself.
    if (m.name === 'package.json') {
      once(m, out.pkg);
      out.pkg = readPackage(await readWpressMember(source, m, { maxBytes: MAX_PACKAGE_BYTES, signal }), label);
      if (!check) continue;
      if (out.pkg.encrypted) throw new WpressRefusal(refusals.encrypted(label));
      if (out.pkg.compression === 'unknown') throw new WpressRefusal(refusals.compression(label));
      if (out.pkg.sqlite) throw new WpressRefusal(refusals.sqlite(label));
      continue;
    }
    if (!check) continue;
    if (m.name === 'multisite.json') throw new WpressRefusal(refusals.multisite(label));
    else if (m.name === 'db.php') dropin = once(m, dropin);
    else if (isSqliteMember(m.name)) sqlite = true;
  }
  if (!out.pkg) throw new WpressRefusal(refusals.notBackup(label));
  if (!check) return out;
  if (sqlite) throw new WpressRefusal(refusals.sqlite(label));
  // Its start read only as text, to tell whose it is: never run, never kept.
  if (dropin && SQLITE_DROPIN.test((await memberStart(source, dropin, MAX_DROPIN_BYTES, compressionOf(out.pkg), signal)).toString('latin1'))) throw new WpressRefusal(refusals.sqlite(label));
  if (out.pkg.noDatabase || !out.database) throw new WpressRefusal(refusals.noDatabase(label));
  return out;
}

/** How a backup's members are stored, as its package.json (when it has been read) says. */
const compressionOf = (pkg: Package | undefined): WpressCompression | null => (pkg?.compression === 'gzip' || pkg?.compression === 'bzip2' ? pkg.compression : null);

/**
 * The first `max` bytes of `member` (all of it when it is shorter), decompressed as `compression` says: to tell what it
 * is, never to keep. A member that can't be read (damaged, as a whole one whose CRC-32 is wrong) refuses the backup as
 * damaged: what it would have said is not known.
 */
async function memberStart(source: WpressSource, member: WpressMember, max: number, compression: WpressCompression | null, signal?: AbortSignal): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let read = 0;
  for await (const chunk of wpressMemberBytes(source, member, { compression, signal })) {
    chunks.push(chunk.subarray(0, max - read));
    if ((read += chunk.length) >= max) break;
  }
  return Buffer.concat(chunks);
}

/** What a backup file is, as a stamp: the review's pictures are read only from that very file (pictures.ts). */
const stampOf = async (handle: FileHandle) => archiveStamp(await handle.stat({ bigint: true }));

/**
 * The posts of All-in-One WP Migration backup `file`, and with `withPages` its ordinary pages, as wordpressSource
 * converts them, as `readWordPress` reads an export's: the same arguments, and `keeping` likewise (#3699). A review
 * read again (`keeping.from`) converts the site it kept (where its uploads are served from with it) and walks the
 * backup only for its pictures. `expected`: what the backup was when Import looked at it, or when the review's first read
 * read it (archiveStamp, PictureOrigin.stamp); one replaced or written to since is not read. `progress` is told how far
 * the walk, then the database's two reads, have got. Rejects, saying why, for a backup that can't be imported.
 */
export async function readWpressBackup(
  file: string,
  pages: RichPages,
  emit?: (posts: SourcePost[]) => void,
  known?: KnownPosts,
  withPages = false,
  postTypes?: readonly string[],
  progress?: ReportProgress,
  keeping?: SiteKeeping,
  expected?: string,
  signal?: AbortSignal
): Promise<WordPressRead> {
  const label = basename(file);
  const again = keeping && 'from' in keeping ? keeping.from : undefined;
  const { handle } = await openRegularFile(file).catch((e: Error) => {
    throw new Error(`${label} can’t be read: ${e.message}`);
  });
  try {
    // Its stamp and the size it is walked to, from one look at it.
    const st = await handle.stat({ bigint: true });
    const stamp = archiveStamp(st);
    const changed = () => new Error(`${label} changed after it was read. Choose Import… again.`);
    if (expected !== undefined && expected !== stamp) throw changed();
    const source = fileSource(handle, Number(st.size));
    // A review read again converts the site its first read kept, which says for itself when it is not what was kept.
    const keptBefore = again ? await keptSite(again, progress) : null;
    let site: WordPressSite;
    let walked: Walked;
    try {
      if (keptBefore) {
        site = keptBefore;
        walked = await walk(source, label, { check: false, signal, progress });
      } else {
        walked = await walk(source, label, { check: true, signal, progress });
        const database = walked.database!;
        const compression = compressionOf(walked.pkg);
        // Both reads count, by how much of the backup each has read: the database is read twice (readDumpSite).
        const total = database.size * 2;
        let done = 0;
        progress?.({ phase: 'database', done, total });
        site = await readDumpSite(
          async function* () {
            const before = done;
            for await (const chunk of wpressMemberBytes(source, database, { compression, signal, onRead: (read) => (done = before + read) })) {
              progress?.({ phase: 'database', done, total });
              yield chunk;
            }
          },
          { prefix: SERVMASK_PREFIX, addresses: { home: walked.pkg?.home, siteurl: walked.pkg?.siteurl }, ...(signal ? { signal } : {}) }
        );
      }
      // Every read was of one backup.
      if ((await stampOf(handle)) !== stamp) throw new WpressRefusal(changed().message);
      signal?.throwIfAborted();
    } catch (e) {
      // Stopped: however the read in hand ended, the reason is the stop.
      if (signal?.aborted) throw signal.reason;
      if (e instanceof WpressRefusal) throw e;
      // The backup's and the dump's own errors say where it went wrong and never what it held; anything else is never quoted.
      throw new Error(`${label} can’t be read: ${e instanceof WpressError ? e.message : e instanceof DumpError ? `its database can’t be read, because ${e.message}` : 'it is damaged.'}`);
    }
    let kept: WordPressRead['kept'];
    if (keeping && 'keep' in keeping) {
      // Kept before it is converted, which lets go of its items.
      kept = await keepSite(site, keeping.keep, progress).catch(() => {
        throw new Error(`${label} was read, but the review could not keep what was read on this computer. Check that there is space on the disk, then try again.`);
      });
    }
    signal?.throwIfAborted();
    const origin: PictureOrigin = { kind: 'wpress', place: BACKUP_WORDING.place, file, stamp, compression: compressionOf(walked.pkg) };
    const read = await wordpressSource(site, { label, pictures: wpressLookup(walked.pictures, origin, source), pages, emit, known, withPages, postTypes, consume: true, progress });
    signal?.throwIfAborted();
    return kept ? { ...read, kept } : read;
  } finally {
    await handle.close().catch(() => undefined);
  }
}
