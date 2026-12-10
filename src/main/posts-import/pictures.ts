/**
 * Where an import's pictures come from (#3692): the folder the chosen file is in, or the members of the ZIP file it
 * came in (#3702) or of a backup of the whole site (Duplicator's, #3704, or All-in-One WP Migration's, #3703), read in
 * place. The import reader looks each picture up there (PictureLookup, in its own process), and the review records
 * where each was found (SourceMedia.path, .stamp) and where the pictures are (ParsedSource.pictures). When the author
 * clicks Import, that record is opened again (openPictures), each picture read from it only when it is the very file
 * the review found, and closed once the import has read them. A review holds nothing open, so letting go of one leaves
 * nothing of its pictures to clean up beyond the downloads it asked for (download.ts).
 */
import { promises as fs } from 'node:fs';
import { basename } from 'node:path';
import { openRegularFile } from '../regular-file';
import { isSystemClutter } from '../unzip';
import { isDupArchive, readDupArchive } from '../dup-archive';
import { readZipArchive, type IndexProgress, type ZipArchive, type ZipMember, type ZipSource } from '../zip-members';
import {
  WpressKey,
  WpressTooLarge,
  fileSource,
  readWpressMember,
  wpressMemberAt,
  wpressMemberSize,
  type WpressMember,
  type WpressSource
} from '../wpress';
import { archiveStamp, containedFile, fileStamp, oversizeFile, readContained } from './files';
import type { PictureOrigin } from './source';
import type { NetworkPlace } from './wordpress-site';

/** How the review speaks of where pictures were looked for. */
export interface PictureWording {
  /** Where a picture is looked for: "the chosen folder", "the backup". */
  place: string;
  /** How to bring in a picture that is not there and whose old address no download may reach. */
  restore: string;
}

/** A folder's wording: the export or the Markdown posts are in it, and pictures can be copied beside them. */
export const FOLDER_WORDING: PictureWording = {
  place: 'the chosen folder',
  restore:
    'copy it into the chosen folder at the path its address names (a WordPress site’s uploads folder can go there whole), or add it in Assets'
};

/** A ZIP file's wording (#3702): the export came in it, and a picture missing from it can be added to it. */
export const ZIP_WORDING: PictureWording = {
  place: 'the ZIP file',
  restore:
    'add it to the ZIP file at the path its address names (a WordPress site’s uploads folder can go there whole) and import the ZIP file again, or add it in Assets'
};

/**
 * A website ZIP file's wording (#5391): its files were extracted from it for the review, and one missing from it can be
 * added to it.
 */
export const SITE_ZIP_WORDING: PictureWording = {
  place: 'the ZIP file',
  restore: 'add it to the ZIP file at the path its address names and import the ZIP file again, or add it in Assets'
};

/**
 * A backup's wording (#3704): the site's uploads are in it as the site kept them, and a picture missing from it is
 * downloaded from the old site, when it can be, or added in Assets.
 */
export const BACKUP_WORDING: PictureWording = {
  place: 'the backup',
  restore: 'add it in Assets'
};

/** Where the import reader looks for pictures, while it reads the posts that show them. */
export interface PictureLookup extends PictureWording {
  /** The record of where the pictures are, kept with the review. */
  origin: PictureOrigin;
  /**
   * The file at `segments` from the pictures' root, when it is one the import may read (no larger than `maxBytes`):
   * where it is (its last segment its name) and what it was when found, for the import to read only that very file.
   */
  find(segments: string[], maxBytes: number): Promise<{ path: string; stamp?: string } | null>;
  /** The size of the file at `segments` when it is there but larger than `maxBytes` (what `find` refuses for its size), else null (#3651). */
  oversize?(segments: string[], maxBytes: number): Promise<number | null>;
  /** Why the file at `segments`, there but not one `find` gives, can't be read at all (an encrypted member), else null. */
  unreadable?(segments: string[]): Promise<string | null>;
}

/** Pictures looked for under folder `root` (whose real path is `realRoot`), never outside it or through a link. */
export function folderLookup(root: string, realRoot: string, wording: PictureWording = FOLDER_WORDING): PictureLookup {
  return {
    ...wording,
    origin: { kind: 'folder', place: wording.place, root, realRoot },
    find: (segments, maxBytes) => containedFile(realRoot, root, segments, maxBytes),
    oversize: (segments, maxBytes) => oversizeFile(realRoot, root, segments, maxBytes)
  };
}

/** A picture's bytes as the import reads them, and its file's name as the source spells it. */
export interface PictureBytes {
  bytes: Buffer;
  name: string;
}

/** The import's pictures, opened again when the author clicks Import. */
export interface PictureReader {
  /**
   * The picture at `path` (SourceMedia.path), refused with a reason the author can read unless it is the one the
   * review found (`stamp`), or when it holds more than `maxBytes`.
   */
  read(path: string, stamp: string | undefined, maxBytes: number): Promise<PictureBytes>;
  /** Let go of whatever opening it held. */
  close(): Promise<void>;
}

/** The files of folder `realRoot` (a real path), each read only when it is a regular file inside it. */
export function folderReader(realRoot: string): PictureReader {
  return {
    async read(path, stamp, maxBytes) {
      const bytes = await readContained(realRoot, path, maxBytes, stamp);
      // As the disk spells it: a post can name loaf.jpg and find Loaf.JPG where names ignore case.
      return { bytes, name: basename(await fs.realpath(path).catch(() => path)) };
    },
    close: async () => undefined
  };
}

type ZipOrigin = Extract<PictureOrigin, { kind: 'zip' }>;

/** Said of a ZIP file replaced or written to since a review read it. */
export const ZIP_CHANGED = 'the ZIP file changed after the review.';

/** Thrown by openImportZip for a file replaced or written to since it was stamped. */
export class ArchiveChanged extends Error {}

/** The first `length` bytes of `source` (fewer only when it is shorter). */
async function readStart(source: ZipSource, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(Math.min(length, source.size));
  let done = 0;
  for (let n = -1; n !== 0 && done < buf.length; done += n) n = await source.read(buf.subarray(done), done);
  return buf.subarray(0, done);
}

/**
 * The ZIP file at `file` indexed for reading members in place (zip-members.ts), opened as the imports open a file
 * (never through a link), with what it was when opened (fileStamp). With `stamp`, only the very file stamped so: one
 * replaced or written to since is refused with ArchiveChanged, saying `changed` (ZIP_CHANGED unless given), before
 * anything in it is read. With `dupArchive`, a Duplicator backup saved as a DupArchive (`.daf`, #3707) is told by its
 * start and read the same way (dup-archive.ts): its headers walked for its list of contents (`index`), or only its own
 * header read and each member found where the review found it (`locate`, ZipArchive.locate). Without it, one is only
 * ever a ZIP file that can't be read. `password` opens a Duplicator backup protected by one (#3711). The caller closes
 * the archive.
 */
export async function openImportZip(
  file: string,
  opts: {
    stamp?: string;
    changed?: string;
    signal?: AbortSignal;
    onIndex?: IndexProgress;
    dupArchive?: 'index' | 'locate';
    password?: string;
  } = {}
): Promise<{ archive: ZipArchive; stamp: string }> {
  const { handle, stat } = await openRegularFile(file);
  // Closed by the archive, and by its reading when that fails.
  const source: ZipSource = {
    size: stat.size,
    read: async (buffer, position) => (await handle.read(buffer, 0, buffer.length, position)).bytesRead,
    close: () => handle.close()
  };
  let stamp: string;
  let daf = false;
  try {
    stamp = fileStamp(await handle.stat({ bigint: true }));
    if (opts.stamp !== undefined && stamp !== opts.stamp) throw new ArchiveChanged(opts.changed ?? ZIP_CHANGED);
    if (opts.dupArchive) daf = isDupArchive(await readStart(source, 6));
  } catch (e) {
    await handle.close().catch(() => undefined);
    throw e;
  }
  const password = opts.password === undefined ? {} : { password: opts.password };
  const archive = daf
    ? await readDupArchive(source, { signal: opts.signal, onIndex: opts.onIndex, locate: opts.dupArchive === 'locate', ...password })
    : await readZipArchive(source, { signal: opts.signal, onIndex: opts.onIndex, ...password });
  return { archive, stamp };
}

/** A member as the review found it: another written in its place (the ZIP file made again) has another. */
const memberStamp = (m: ZipMember) => `${m.offset}:${m.size}:${m.crc >>> 0}`;

/** Where a picture is, as its problems say it: in the ZIP file, or in a DupArchive backup (#3707). */
const inArchive = (archive: ZipArchive) => (archive.format === 'daf' ? 'in the backup' : 'in the ZIP file');

/** Why a member that is there can't be read at all, as a picture's problem says it. */
function memberProblem(archive: ZipArchive, m: ZipMember): string | null {
  if (!archive.unreadable(m)) return null;
  if (m.encrypted) return `it is protected by a password ${inArchive(archive)}, so it can’t be read`;
  if (m.special) return `it is a link ${inArchive(archive)}, which is never read`;
  return `it is kept ${inArchive(archive)} in a way SiteOrigin Builder can’t read`;
}

/**
 * Pictures looked for among the members of the open ZIP file `archive` (#3702), under the folder its uploads are in
 * (`origin.prefix`): only by their exact names, as the ZIP file spells them, the same on every computer. `wording`: how
 * the review speaks of it (a backup's, #3704).
 */
export function zipLookup(archive: ZipArchive, origin: ZipOrigin, wording: PictureWording = ZIP_WORDING): PictureLookup {
  const at = (segments: string[]) => {
    const m = archive.get(`${origin.prefix}${segments.join('/')}`);
    return m && !m.directory ? m : undefined;
  };
  return {
    ...wording,
    origin,
    async find(segments, maxBytes) {
      const m = at(segments);
      return m && !archive.unreadable(m) && m.size <= maxBytes ? { path: m.path, stamp: memberStamp(m) } : null;
    },
    async oversize(segments, maxBytes) {
      const m = at(segments);
      return m && !archive.unreadable(m) && m.size > maxBytes ? m.size : null;
    },
    async unreadable(segments) {
      const m = at(segments);
      return m ? memberProblem(archive, m) : null;
    }
  };
}

/**
 * The folder of ZIP file `archive` its uploads are in, for the WordPress export at `exportMember` (#3702): the export's
 * own folder when its uploads are beside it (`uploads/…` or `wp-content/uploads/…`), else the ZIP file's top when they
 * are there, else the one folder at its top that holds them. With none of those, the export's folder, where a picture
 * is then not found.
 */
export function zipUploadsPrefix(archive: ZipArchive, exportMember: string): string {
  const parent = exportMember.slice(0, exportMember.lastIndexOf('/') + 1);
  const holders = new Set<string>();
  for (const m of archive.members) {
    // The computer's own files beside what was zipped (.DS_Store, __MACOSX) hold none of the site's.
    if (m.directory || m.special || isSystemClutter(m.path)) continue;
    const parts = m.path.split('/');
    for (const depth of [0, 1]) {
      const rest = parts.slice(depth);
      if ((rest[0] === 'uploads' && rest.length > 1) || (rest[0] === 'wp-content' && rest[1] === 'uploads' && rest.length > 2))
        holders.add(depth ? `${parts[0]}/` : '');
    }
  }
  if (holders.has(parent)) return parent;
  if (holders.has('')) return '';
  return holders.size === 1 ? [...holders][0] : parent;
}

/**
 * The members of the ZIP file `origin` records, each read only when it is the very member the review found. A backup's
 * DupArchive (#3707) is not walked again for them: each is found where its stamp says the review found it. A backup
 * protected by a password (#3711) is opened with `password`, the one its review was read with.
 */
export async function zipReader(origin: ZipOrigin, password?: string): Promise<PictureReader> {
  if (origin.encrypted && password === undefined) throw new Error('the backup’s password is no longer known. Choose Import… again.');
  const { archive } = await openImportZip(origin.file, {
    stamp: origin.stamp,
    changed: `${origin.place} changed after the review.`,
    dupArchive: 'locate',
    ...(origin.encrypted ? { password } : {})
  });
  return {
    async read(path, stamp, maxBytes) {
      // Where the review found it, as its stamp says (memberStamp): a DupArchive is found by it.
      const colon = stamp?.indexOf(':') ?? -1;
      const at = colon > 0 ? Number(stamp!.slice(0, colon)) : Number.NaN;
      const m = !path.startsWith(origin.prefix) ? undefined : archive.locate ? await archive.locate(path, at) : archive.get(path);
      if (!m || m.directory) throw new Error(`it is no longer ${inArchive(archive)}.`);
      if (stamp !== undefined && memberStamp(m) !== stamp) throw new Error('it changed after the review.');
      const problem = memberProblem(archive, m);
      if (problem) throw new Error(`${problem}.`);
      if (m.size > maxBytes) throw new Error(`it is larger than ${Math.round(maxBytes / (1024 * 1024))} MB.`);
      const bytes = await archive.readBuffer(m, { maxBytes }).catch(() => {
        throw new Error(`it is damaged ${inArchive(archive)}.`);
      });
      return { bytes, name: m.path.slice(m.path.lastIndexOf('/') + 1) };
    },
    close: () => archive.close()
  };
}

/**
 * `lookup` with only the pictures of network site `place` (#3710): a backup of a whole WordPress network holds every
 * site's uploads, and a site takes none of another's, whatever address its posts name a picture at. A folder marked as a
 * site's (`…/sites/<id>/`, as WordPress names a site's uploads in whatever folder they are kept, or an old network's
 * `blogs.dir/<id>/`) is that site's alone, the main site's included. The network's own uploads (`uploads/…` in the folder
 * `content` names: the site's `wp-content`, as path segments from where the lookup looks) are the main site's. Anything
 * else (a theme's file) is no site's of its own, and is looked up as before.
 */
export function networkScoped(
  lookup: PictureLookup,
  place: NetworkPlace,
  content: readonly string[],
  /** Folders compared without regard to case, as a disk that ignores it opens them (a dump's folder beside it, #4438). */
  anyCase = false
): PictureLookup {
  const mine = (given: string[]) => {
    const segments = anyCase ? given.map((s) => s.toLowerCase()) : given;
    // Whose folder it is in, when a site's: the first mark of one, as the site's own address would name it.
    for (let i = 0; i + 1 < segments.length; i++) {
      if ((segments[i] === 'sites' || segments[i] === 'blogs.dir') && /^\d+$/.test(segments[i + 1]))
        return segments[i + 1].replace(/^0+(?=\d)/, '') === place.id;
    }
    if (place.main) return true;
    // Unmarked, in the network's own uploads: the main site's.
    const inContent = content.every((s, i) => segments[i] === (anyCase ? s.toLowerCase() : s));
    return !(inContent && (segments[content.length] === 'uploads' || segments[content.length] === 'blogs.dir'));
  };
  return {
    ...lookup,
    find: (segments, maxBytes) => (mine(segments) ? lookup.find(segments, maxBytes) : Promise.resolve(null)),
    ...(lookup.oversize
      ? {
          oversize: (segments: string[], maxBytes: number) =>
            mine(segments) ? lookup.oversize!(segments, maxBytes) : Promise.resolve(null)
        }
      : {}),
    ...(lookup.unreadable
      ? { unreadable: (segments: string[]) => (mine(segments) ? lookup.unreadable!(segments) : Promise.resolve(null)) }
      : {})
  };
}

type WpressOrigin = Extract<PictureOrigin, { kind: 'wpress' }>;

/**
 * Whether a `.wpress` backup's member at `name` is one a picture may be (#3703): under `uploads/`, or an old network's
 * `blogs.dir/` (#3710), each segment a plain name.
 */
export const isWpressPicturePath = (name: string) =>
  (name.startsWith('uploads/') || name.startsWith('blogs.dir/')) &&
  name.split('/').every((s) => s !== '' && s !== '.' && s !== '..' && !/[\\\0]/.test(s));

/** What a `.wpress` backup's member was when the review found it: where its header is, its size and its CRC-32. */
const wpressMemberStamp = (m: WpressMember) => `${m.offset}:${m.size}:${m.crc ?? ''}`;

/**
 * Pictures looked for among an All-in-One WP Migration backup's members under `uploads/` (#3703), or an old network's
 * `blogs.dir/` (#3710), indexed by their paths as the reader walked the backup: nothing is read until the import reads it. In a compressed backup (#3708) a
 * picture's size is what it gives once decompressed, as wpressMemberSize tells from `source` (the backup, open while
 * the review looks): a picture that compresses well can be too large however little it takes in the backup. In an
 * encrypted one (#3709) it is opened with `key` to tell.
 */
export function wpressLookup(
  members: ReadonlyMap<string, WpressMember>,
  origin: WpressOrigin,
  source: WpressSource,
  key?: WpressKey
): PictureLookup {
  const member = (segments: string[]) =>
    segments[0] === 'uploads' || segments[0] === 'blogs.dir' ? members.get(segments.join('/')) : undefined;
  const sizes = new Map<string, Promise<number | null>>();
  /** The members whose chunks can't be read, as sizing them found. */
  const damaged = new Set<string>();
  /** Its size once read, or null when its chunks are damaged: neither found nor too large, so a resized copy is still used. */
  const sizeOf = (m: WpressMember, maxBytes: number) => {
    const asked = `${m.name}\0${maxBytes}`;
    let size = sizes.get(asked);
    if (!size) {
      size = wpressMemberSize(source, m, maxBytes, { compression: origin.compression, key }).catch(() => {
        damaged.add(m.name);
        return null;
      });
      sizes.set(asked, size);
    }
    return size;
  };
  return {
    ...BACKUP_WORDING,
    origin,
    find: async (segments, maxBytes) => {
      const m = member(segments);
      const size = m ? await sizeOf(m, maxBytes) : null;
      return m && size !== null && size <= maxBytes ? { path: m.name, stamp: wpressMemberStamp(m) } : null;
    },
    oversize: async (segments, maxBytes) => {
      const m = member(segments);
      const size = m ? await sizeOf(m, maxBytes) : null;
      return size !== null && size > maxBytes ? size : null;
    },
    unreadable: async (segments) => {
      const m = member(segments);
      // Asked only once find() has sized every candidate.
      return m && damaged.has(m.name) ? 'it is damaged in the backup' : null;
    }
  };
}

/**
 * An All-in-One WP Migration backup's pictures (#3703), from the very backup the review read (its stamp), each only the
 * member the review found at the place it found it, and checked against its CRC-32 as it is read. An encrypted one's
 * (#3709) are opened with `password`, the one its review was read with: the very backup, by its stamp, whose signature
 * the review checked it against.
 */
export async function wpressReader(origin: WpressOrigin, password?: string): Promise<PictureReader> {
  if (origin.encrypted && password === undefined) throw new Error('the backup’s password is no longer known. Choose Import… again.');
  const key = origin.encrypted ? new WpressKey(password!) : undefined;
  const { handle } = await openRegularFile(origin.file).catch(() => {
    throw new Error('the backup can no longer be opened.');
  });
  const changed = async () => archiveStamp(await handle.stat({ bigint: true })) !== origin.stamp;
  let size: number;
  try {
    // Its size as the stamp says it, from the one look at the file the stamp is checked by.
    const st = await handle.stat({ bigint: true });
    if (archiveStamp(st) !== origin.stamp) throw new Error('the backup changed after the review.');
    size = Number(st.size);
  } catch (e) {
    await handle.close().catch(() => undefined);
    throw e;
  }
  const source = fileSource(handle, size);
  const notFound = () => new Error('it is not the picture the review found in the backup.');
  return {
    async read(path, stamp, maxBytes) {
      const at = /^(\d{1,15}):(\d{1,15}):([0-9]*)$/.exec(stamp ?? '');
      if (!at || !isWpressPicturePath(path)) throw notFound();
      const [offset, size, crc] = [Number(at[1]), Number(at[2]), at[3] === '' ? null : Number(at[3])];
      const larger = () => new Error(`it is larger than ${Math.round(maxBytes / (1024 * 1024))} MB.`);
      // Compressed (#3708) or encrypted (#3709), its size is what it gives once read, which reading it says.
      if (!origin.compression && !origin.encrypted && size > maxBytes) throw larger();
      const member = await wpressMemberAt(source, offset).catch(() => null);
      if (!member || member.name !== path || member.size !== size || member.crc !== crc) throw notFound();
      const bytes = await readWpressMember(source, member, { maxBytes, compression: origin.compression, key }).catch((e: unknown) => {
        throw e instanceof WpressTooLarge ? larger() : new Error('it is damaged in the backup.');
      });
      if (await changed()) throw new Error('the backup changed after the review.');
      return { bytes, name: basename(path) };
    },
    close: () => handle.close()
  };
}

/** Open the pictures `origin` records, for an import to read: an encrypted backup's with `password`, its review's (#3709, #3711). */
export async function openPictures(origin: PictureOrigin, password?: string): Promise<PictureReader> {
  switch (origin.kind) {
    case 'none':
      throw new Error('it was not downloaded.');
    case 'folder':
      return folderReader(origin.realRoot);
    case 'zip':
      return zipReader(origin, password);
    case 'wpress':
      return wpressReader(origin, password);
  }
}
