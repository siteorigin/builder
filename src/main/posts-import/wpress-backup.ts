/**
 * An All-in-One WP Migration backup (`.wpress`, #3703) read for the import, in the import reader's process: the site in
 * its `database.sql` read into the WordPress site model by the dump reader (wordpress-dump.ts), as a WXR export of the
 * same site is, and its pictures looked for among its `uploads/` members, read in place when the author imports.
 * Nothing is unpacked.
 *
 * The backup is walked header by header first (wpress.ts), and only then is anything read: a backup this import
 * doesn't cover is refused before its database or any picture is, saying why. Its `package.json` (always its first
 * member) says whether it is encrypted or compressed, and whether the site ran on SQLite. A compressed backup's members
 * are decompressed as they are read (#3708), and an encrypted one's opened with its password (#3709), checked against
 * the signature its package.json carries before anything else of it is read; the others come later in #3689. A
 * `multisite.json` member marks a backup of a WordPress network (#3710): its sites are offered by name and address, and
 * the one chosen is read alone, its own tables (`SERVMASK_PREFIX_<id>_…`) and its own uploads. What the backup holds beyond the dump reader's allowlist (its
 * `package.json`'s other fields, its plugins' and themes' files, every other table) is never kept.
 */
import type { FileHandle } from 'node:fs/promises';
import { basename } from 'node:path';
import type { RichPages } from '@shared/richtext';
import { openRegularFile } from '../regular-file';
import {
  WpressError,
  WpressKey,
  fileSource,
  readWpressMember,
  scanWpress,
  wpressMemberBytes,
  type WpressCompression,
  type WpressMember,
  type WpressSource
} from '../wpress';
import { archiveStamp } from './files';
import { keepSite, keptSite } from './kept-site';
import { blogId, blogPrefix, offeredSite, siteAddress } from './network';
import { BACKUP_WORDING, isWpressPicturePath, networkScoped, wpressLookup } from './pictures';
import { DumpError, SERVMASK_PREFIX } from './sql-dump';
import { readDumpSite, readNetworkNames } from './wordpress-dump';
import type { WordPressSite } from './wordpress-site';
import { wordpressSource } from './wordpress-source';
import {
  BackupLocked,
  MAX_NETWORK_SITES,
  type KnownPosts,
  type NetworkRead,
  type PictureOrigin,
  type ReportProgress,
  type SourcePost
} from './source';
import type { SiteKeeping, WordPressRead } from './wxr';

/** The most a backup's `package.json` may hold: the plugin writes a few kilobytes. */
const MAX_PACKAGE_BYTES = 1024 * 1024;
/** The most a network's `multisite.json` may hold: a few hundred bytes for each of its sites. */
const MAX_MULTISITE_BYTES = 8 * 1024 * 1024;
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
const SQLITE_DROPIN =
  /define\(\s*['"](?:DB_ENGINE|DATABASE_TYPE)['"]\s*,\s*['"]sqlite['"]|SQLite integration \(Drop-in\)|\bWP_SQLite_DB\b/i;

/** Why a backup can't be imported: said as it is, never as a fault in the file. */
export class WpressRefusal extends Error {}

/** What a backup's `package.json` says that the import uses: never any of the rest of it. */
interface Package {
  encrypted: boolean;
  /** Its `EncryptedSignature`, which tells its password (WpressKey.signs). */
  signature?: unknown;
  /** How its members are compressed; `unknown` for a way the plugin doesn't write. */
  compression: WpressCompression | 'unknown' | null;
  sqlite: boolean;
  noDatabase: boolean;
  /** The site's addresses, for a site whose database names none. */
  home?: string;
  siteurl?: string;
  /** The active theme's stylesheet and the active plugins, which its database leaves blank (#4104). */
  stylesheet?: string;
  plugins: string[];
  /** Where the site served its uploads from (`WordPress.UploadsURL`, from `wp_upload_dir`), for a site whose database names no address for them. */
  uploads?: string;
}

/** PHP's empty(): false, 0, '', '0', null, an empty array (a JSON object, decoded as one, too). */
const phpEmpty = (v: unknown) => !v || v === '0' || (typeof v === 'object' && Object.keys(v).length === 0);

/** The plugin files a `Plugins` list names, a list or an object of them. */
const pluginList = (v: unknown): string[] =>
  (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : []).filter((a): a is string => typeof a === 'string');

function readPackage(bytes: Buffer, label: string): Package {
  let json: unknown;
  try {
    json = JSON.parse(bytes.toString('utf8'));
  } catch {
    json = null;
  }
  if (!json || typeof json !== 'object' || Array.isArray(json))
    throw new WpressRefusal(`${label} isn’t an All-in-One WP Migration backup that can be read: its package.json is damaged.`);
  const p = json as Record<string, unknown>;
  const compression = p.Compression && typeof p.Compression === 'object' ? (p.Compression as Record<string, unknown>) : {};
  // As the plugin reads it: compressed only when it is on and names a type (neither is empty(), as PHP says).
  const type = compression.Type;
  const on = !phpEmpty(compression.Enabled) && !phpEmpty(type);
  const plugins = pluginList(p.Plugins);
  const wordpress = p.WordPress && typeof p.WordPress === 'object' ? (p.WordPress as Record<string, unknown>) : {};
  return {
    encrypted: !!p.Encrypted,
    signature: p.EncryptedSignature,
    compression: !on ? null : type === 'gzip' || type === 'bzip2' ? type : 'unknown',
    sqlite: plugins.some((name) => name === SQLITE_PLUGIN),
    plugins,
    stylesheet: typeof p.Stylesheet === 'string' ? p.Stylesheet.trim() : undefined,
    noDatabase: !!p.NoDatabase,
    home: siteAddress(p.HomeURL),
    siteurl: siteAddress(p.SiteURL),
    uploads: siteAddress(wordpress.UploadsURL)
  };
}

/** Each reason a backup is refused, in words, naming the file (`label`). */
const refusals = {
  compression: (label: string) =>
    `${label} is compressed in a way Import can’t open. In All-in-One WP Migration, export the site again with gzip or bzip2 compression, or none, then import that file.`,
  multisite: (label: string) =>
    `${label} is a backup of a WordPress network (multisite) whose list of sites is damaged, so none of them can be read. In All-in-One WP Migration, export the network again, or export the one site, then import that file.`,
  manySites: (label: string) =>
    `${label} is a backup of a WordPress network of more than ${MAX_NETWORK_SITES.toLocaleString('en')} sites, more than Import can offer to choose from. In All-in-One WP Migration, export the one site, then import that file.`,
  noSites: (label: string) =>
    `${label} is a backup of a WordPress network, but it holds none of its sites’ databases. In All-in-One WP Migration, export the network again with its database, then import that file.`,
  siteGone: (label: string) => `${label} no longer holds the site chosen. Choose Import… again.`,
  sqlite: (label: string) =>
    `${label} is a backup of a WordPress site that keeps its content in SQLite (as WordPress Playground does), which Import can’t read. In WordPress, choose Tools → Export, then import the file it saves.`,
  noDatabase: (label: string) =>
    `${label} holds no database, so it has none of the site’s posts or pages. In All-in-One WP Migration, export the site again with its database, then import that file.`,
  notBackup: (label: string) => `${label} isn’t an All-in-One WP Migration backup that can be read: it holds no package.json.`
};

/** What walking a backup's headers found: its database, its pictures by path, what its package.json says, a network's list of sites, and the key its password makes. */
interface Walked {
  database?: WpressMember;
  pictures: Map<string, WpressMember>;
  pkg?: Package;
  multisite?: WpressMember;
  key?: WpressKey;
}

/**
 * The key `password` makes for a backup whose package.json says it is encrypted, once its signature says it is the
 * backup's; a BackupLocked with none, or with another; a refusal, as damaged, for one whose signature isn't one.
 */
function unlock(pkg: Package, password: string | undefined, label: string): WpressKey | undefined {
  if (!pkg.encrypted) return undefined;
  if (typeof pkg.signature !== 'string' || !pkg.signature)
    throw new WpressRefusal(`${label} isn’t an All-in-One WP Migration backup that can be read: its package.json is damaged.`);
  if (password === undefined) throw new BackupLocked(false);
  const key = new WpressKey(password);
  if (!key.signs(pkg.signature)) throw new BackupLocked(true);
  return key;
}

/** A site of a network as its backup's `multisite.json` lists it (#3710): its blog ID, and its addresses when it gives them. */
interface ListedSite {
  id: string;
  home?: string;
  siteurl?: string;
  stylesheet?: string;
  plugins: string[];
}

/**
 * What a network's `multisite.json` says the import uses (#3710): whether it is the whole network (`Network`), and each
 * of its sites (`Sites`) by its blog ID and addresses. Nothing else of it is kept.
 */
function readMultisite(bytes: Buffer, label: string): { network: boolean; sites: ListedSite[] } {
  let json: unknown;
  try {
    json = JSON.parse(bytes.toString('utf8'));
  } catch {
    json = null;
  }
  const damaged = () => new WpressRefusal(refusals.multisite(label));
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw damaged();
  const { Network: network, Sites: listed } = json as Record<string, unknown>;
  if (!Array.isArray(listed) || !listed.length) throw damaged();
  if (listed.length > MAX_NETWORK_SITES) throw new WpressRefusal(refusals.manySites(label));
  const ids = new Set<string>();
  const sites = listed.map((x): ListedSite => {
    const site = x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null;
    const id = blogId(site?.BlogID);
    if (!site || id === null || ids.has(id)) throw damaged();
    ids.add(id);
    const home = siteAddress(site.HomeURL);
    const siteurl = siteAddress(site.SiteURL);
    const stylesheet = typeof site.Stylesheet === 'string' ? site.Stylesheet.trim() : '';
    return {
      id,
      ...(home ? { home } : {}),
      ...(siteurl ? { siteurl } : {}),
      ...(stylesheet ? { stylesheet } : {}),
      plugins: pluginList(site.Plugins)
    };
  });
  return { network: !!network, sites };
}

/**
 * Walk the backup's headers, refusing it the moment it shows it is one this import doesn't cover. With `check` false
 * (a review read again, from a backup already checked), only its pictures are indexed.
 */
async function walk(
  source: WpressSource,
  label: string,
  { check, signal, progress, password }: { check: boolean; signal?: AbortSignal; progress?: ReportProgress; password?: string }
): Promise<Walked> {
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
    if (isWpressPicturePath(m.name)) {
      if (!out.pictures.has(m.name)) {
        nameBytes += m.name.length;
        if (out.pictures.size >= MAX_UPLOADS || nameBytes > MAX_UPLOAD_NAME_BYTES)
          throw new WpressRefusal(`${label} holds more files in its uploads folder than Import can look through.`);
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
      // Always its first member: the password is checked before any other is read, a review read again's too.
      out.key = unlock(out.pkg, password, label);
      if (!check) continue;
      if (out.pkg.compression === 'unknown') throw new WpressRefusal(refusals.compression(label));
      if (out.pkg.sqlite) throw new WpressRefusal(refusals.sqlite(label));
      continue;
    }
    if (!check) continue;
    if (m.name === 'multisite.json') out.multisite = once(m, out.multisite);
    else if (m.name === 'db.php') dropin = once(m, dropin);
    else if (isSqliteMember(m.name)) sqlite = true;
  }
  if (!out.pkg) throw new WpressRefusal(refusals.notBackup(label));
  if (!check) return out;
  if (sqlite) throw new WpressRefusal(refusals.sqlite(label));
  // Its start read only as text, to tell whose it is: never run, never kept.
  if (
    dropin &&
    SQLITE_DROPIN.test((await memberStart(source, dropin, MAX_DROPIN_BYTES, compressionOf(out.pkg), out.key, signal)).toString('latin1'))
  )
    throw new WpressRefusal(refusals.sqlite(label));
  if (out.pkg.noDatabase || !out.database) throw new WpressRefusal(refusals.noDatabase(label));
  return out;
}

/** How a backup's members are stored, as its package.json (when it has been read) says. */
const compressionOf = (pkg: Package | undefined): WpressCompression | null =>
  pkg?.compression === 'gzip' || pkg?.compression === 'bzip2' ? pkg.compression : null;

/**
 * The first `max` bytes of `member` (all of it when it is shorter), decompressed as `compression` says: to tell what it
 * is, never to keep. A member that can't be read (damaged, as a whole one whose CRC-32 is wrong) refuses the backup as
 * damaged: what it would have said is not known.
 */
async function memberStart(
  source: WpressSource,
  member: WpressMember,
  max: number,
  compression: WpressCompression | null,
  key: WpressKey | undefined,
  signal?: AbortSignal
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let read = 0;
  for await (const chunk of wpressMemberBytes(source, member, { compression, key, signal })) {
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
 * the walk, then the database's two reads, have got. `password`: the one the author gave for an encrypted backup
 * (#3709), which only ever makes its key; with none, or the wrong one, rejects with a BackupLocked before anything but
 * its package.json is read. Rejects, saying why, for a backup that can't be imported.
 *
 * A backup of a WordPress network (#3710) is read for the site `site` names, by its blog ID, as a backup of that site
 * alone would be. With none named, its sites are what is read (NetworkRead): each one's name and address, from one read
 * of its database. A backup of one site of a network is that site's.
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
  signal?: AbortSignal,
  site?: string,
  password?: string
): Promise<WordPressRead | NetworkRead> {
  const label = basename(file);
  const again = keeping && 'from' in keeping ? keeping.from : undefined;
  const { handle } = await openRegularFile(file).catch((e: Error) => {
    throw new Error(`${label} can’t be read: ${e.message}`, { cause: e });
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
    let read: WordPressSite | NetworkRead;
    let walked: Walked;
    try {
      if (keptBefore) {
        read = keptBefore;
        walked = await walk(source, label, { check: false, signal, progress, password });
      } else {
        walked = await walk(source, label, { check: true, signal, progress, password });
        const database = walked.database!;
        const compression = compressionOf(walked.pkg);
        // The database's bytes, afresh for each read of it, with how much of the backup the reads have read.
        let done = 0;
        let total = 0;
        const bytes = async function* () {
          const before = done;
          for await (const chunk of wpressMemberBytes(source, database, {
            compression,
            key: walked.key,
            signal,
            onRead: (n) => (done = before + n)
          })) {
            progress?.({ phase: 'database', done, total });
            yield chunk;
          }
        };
        // A network's (#3710): the site chosen, or the one site of it the backup holds; with neither, its sites.
        const network = walked.multisite
          ? readMultisite(
              await readWpressMember(source, walked.multisite, { maxBytes: MAX_MULTISITE_BYTES, compression, key: walked.key, signal }),
              label
            )
          : null;
        const chosen = !network
          ? undefined
          : site !== undefined
            ? network.sites.find((s) => s.id === site)
            : !network.network && network.sites.length === 1
              ? network.sites[0]
              : undefined;
        if (network && site !== undefined && !chosen) throw new WpressRefusal(refusals.siteGone(label));
        if (network && !chosen) {
          // Read once, for each site's name and addresses.
          total = database.size;
          progress?.({ phase: 'database', done, total });
          const prefixes = network.sites.map((s) => ({ id: s.id, prefix: blogPrefix(SERVMASK_PREFIX, s.id) }));
          const names = await readNetworkNames(bytes, prefixes, signal);
          // A site whose options the database doesn't hold has no tables in it to read.
          const sites = network.sites
            .filter((s) => names.has(s.id))
            .map((s) => {
              const own = names.get(s.id)!;
              return offeredSite(s.id, own.blogname, [own.home, s.home, own.siteurl, s.siteurl], s.id === '1');
            });
          if (!sites.length) throw new WpressRefusal(refusals.noSites(label));
          read = { sites };
        } else {
          // Both reads count: the database is read twice (readDumpSite).
          total = database.size * 2;
          progress?.({ phase: 'database', done, total });
          // A network's site has its own tables and addresses, and shares the network's users (#3710).
          const at = chosen
            ? {
                prefix: blogPrefix(SERVMASK_PREFIX, chosen.id),
                addresses: { home: chosen.home, siteurl: chosen.siteurl },
                active: { stylesheet: chosen.stylesheet, plugins: chosen.plugins },
                network: { id: chosen.id, main: chosen.id === '1', base: SERVMASK_PREFIX }
              }
            : {
                prefix: SERVMASK_PREFIX,
                addresses: { home: walked.pkg?.home, siteurl: walked.pkg?.siteurl, uploads: walked.pkg?.uploads },
                active: { stylesheet: walked.pkg?.stylesheet, plugins: walked.pkg?.plugins }
              };
          read = await readDumpSite(bytes, { ...at, ...(signal ? { signal } : {}) });
        }
      }
      // Every read was of one backup.
      if ((await stampOf(handle)) !== stamp) throw new WpressRefusal(changed().message);
      signal?.throwIfAborted();
    } catch (e) {
      // Stopped: however the read in hand ended, the reason is the stop.
      if (signal?.aborted) throw signal.reason;
      if (e instanceof WpressRefusal || e instanceof BackupLocked) throw e;
      // The backup's and the dump's own errors say where it went wrong and never what it held; anything else is never quoted.
      throw new Error(
        `${label} can’t be read: ${e instanceof WpressError ? e.message : e instanceof DumpError ? `its database can’t be read, because ${e.message}` : 'it is damaged.'}`,
        { cause: e }
      );
    }
    if ('sites' in read) return read;
    let kept: WordPressRead['kept'];
    if (keeping && 'keep' in keeping) {
      // Kept before it is converted, which lets go of its items.
      kept = await keepSite(read, keeping.keep, progress).catch(() => {
        throw new Error(
          `${label} was read, but the review could not keep what was read on this computer. Check that there is space on the disk, then try again.`
        );
      });
    }
    signal?.throwIfAborted();
    const origin: PictureOrigin = {
      kind: 'wpress',
      place: BACKUP_WORDING.place,
      file,
      stamp,
      compression: compressionOf(walked.pkg),
      encrypted: !!walked.key
    };
    // A network's site takes only its own pictures (#3710): the backup's members are what its `wp-content` holds.
    const lookup = wpressLookup(walked.pictures, origin, source, walked.key);
    const place = read.uploads?.network;
    const converted = await wordpressSource(read, {
      label,
      pictures: place ? networkScoped(lookup, place, []) : lookup,
      pages,
      emit,
      known,
      withPages,
      postTypes,
      consume: true,
      progress,
      readFrom: 'backup'
    });
    signal?.throwIfAborted();
    return kept ? { ...converted, kept } : converted;
  } finally {
    await handle.close().catch(() => undefined);
  }
}
