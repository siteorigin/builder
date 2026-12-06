/**
 * The pictures an import's posts show. Each reference gets a key while the post is read; afterwards every key is
 * matched to a file where the import's pictures are (a PictureLookup: the chosen folder, #3692), or given the reason it
 * has none. Nothing is fetched from the web here: a WordPress picture is looked for in a copy of the site's uploads
 * folder beside the export, and one that is not there keeps its web address (`download`) for the review to offer
 * fetching, only when the author asks (#2131, download.ts).
 */
import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import type { ReportProgress, SourceMedia } from './source';
import { MAX_PICTURE_BYTES, PICTURE_EXTENSIONS } from './source';
import { safeSegments } from './files';
import { CONVERT_MAX_BYTES } from '@shared/picture-formats';
import { downloadAddressProblem } from './download';
import { FOLDER_WORDING, type PictureLookup, type PictureWording } from './pictures';
import { formatOfExtension, linkedFileFormat, pathExtension } from './file-formats';

/** Why a picture is left out when it was looked for where the import's pictures are (`place`), and was not there. */
export const notThere = (place = FOLDER_WORDING.place) => `it is not in ${place}`;

/**
 * Why a missing picture whose old address is this computer or the local network (a local staging site's
 * `http://127.0.0.1:8080/...`) is not offered for downloading: no download may ever reach such an address
 * (downloadAddressProblem), so the review says so upfront and how to bring the picture in instead (#2783).
 */
export const localAddressProblem = (host: string, offSite = false, { place, restore }: PictureWording = FOLDER_WORDING) =>
  offSite
    ? `it is on this computer or the local network (${host}), which is never downloaded from, and only pictures in ${place} are imported: add it in Assets`
    : `${notThere(place)}, and its old address (${host}) is on this computer or the local network, which is never downloaded from: ${restore}`;

/** Why a file a post links to that is over what an import takes is not imported (#3876). */
export const oversizeFileProblem = (size: number) => `it is ${Math.ceil(size / (1024 * 1024))} MB, and an import takes files up to ${MAX_PICTURE_BYTES / (1024 * 1024)} MB`;

/** Why a file a post links to is not imported when it is not a kind the library takes (#3876): `.exe`, `.mov`. */
export const unsupportedFileProblem = (ext: string) => `it is a .${ext} file, which is not a kind of file the library takes`;

/** Why a picture in the folder that is over what an import takes is left out, and how to bring it (#3651). */
export const oversizeProblem = (size: number, ext: string) => {
  const mb = Math.ceil(size / (1024 * 1024));
  const head = `it is ${mb} MB, and an import takes pictures up to ${MAX_PICTURE_BYTES / (1024 * 1024)} MB`;
  // Assets reads a JPEG or PNG up to 64 MB and keeps a web-sized copy of it.
  return size <= CONVERT_MAX_BYTES && ['jpg', 'jpeg', 'png'].includes(ext) ? `${head}: add it in Assets` : `${head}: make it smaller, then add it in Assets`;
};

/**
 * A reference's path segments from the folder's root, read against `dir` (the segments of the folder the post is
 * in): `..` may climb within the chosen folder, never out of it. Null for anything that could lead elsewhere.
 */
export function segmentsWithin(dir: string[], ref: string): string[] | null {
  if (!ref || ref.length > 1024 || /[\\\0]/.test(ref) || /%(2f|5c|00)/i.test(ref)) return null;
  const out = ref.startsWith('/') ? [] : [...dir];
  for (const raw of ref.split('/')) {
    if (raw === '' || raw === '.') continue;
    if (raw === '..') {
      if (!out.length) return null;
      out.pop();
      continue;
    }
    const seg = safeSegments(raw)?.[0];
    if (!seg || seg !== decodeOnce(raw)) return null;
    out.push(seg);
  }
  return out.length ? out : null;
}

const decodeOnce = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return '';
  }
};

/** WordPress's resized copy of an upload (`photo-300x200.jpg`): the original is `photo.jpg`. */
const RESIZED = /^(.+)-\d{2,5}x\d{2,5}(\.[A-Za-z0-9]+)$/;

interface Pending {
  media: SourceMedia;
  /** Where to look, from the root, in order. */
  candidates: string[][];
  /** The secure web address it may be downloaded from when it is not found (a WordPress export's only). */
  download?: string;
  /** Which picture this is while it has no file to go by (SourceMedia.picture). */
  picture: string;
  /** The host of an old address no download may reach (this computer or the local network), when it has one. */
  local?: string;
  /** A file a post links to (#3876), not a picture it shows: found by the very name it has, never a resized one's original. */
  file?: true;
}

/**
 * The HTTPS address a web picture reference may be downloaded from, or undefined: `//host/...` and `http://` are asked
 * over HTTPS (WordPress never rewrites the addresses in old posts when a site moves to HTTPS), the fragment is dropped.
 */
export function downloadAddress(url: URL): string | undefined {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
  if (url.username || url.password) return undefined;
  const u = new URL(url.href);
  // An http:// address's port 80 is its scheme's own: over HTTPS it is 443. Any other port stays as written.
  if (u.protocol === 'http:') {
    u.protocol = 'https:';
    if (u.port === '80') u.port = '';
  }
  u.hash = '';
  return u.href.length <= 2048 ? u.href : undefined;
}

export class MediaTable {
  private pending: Pending[] = [];
  private byRef = new Map<string, string>();

  constructor(
    /** Where the pictures are looked for. */
    private readonly lookup: PictureLookup,
    /** The old site's origin (https://example.com), for a WordPress export's absolute picture addresses. */
    private readonly siteOrigin?: string,
    /** Keep a missing web picture's address for the review to offer downloading (a WordPress export). */
    private readonly offerDownloads = false
  ) {}

  get items(): SourceMedia[] {
    return this.pending.map((p) => p.media);
  }

  /** The key for a picture `ref` shown by a post in the folder `dir` (segments from the root). */
  key(ref: string, dir: string[] = []): string {
    return this.add(ref, dir);
  }

  /**
   * The key for a file of the old site a post links to (#3876), `ref` its address, and `fallback` the whole address its
   * links keep when it is not imported. A kind the library does not take is left out at once, with why.
   */
  fileKey(ref: string, fallback?: string): string {
    return this.add(ref, [], fallback ?? null);
  }

  /** `fallback`: for a file a post links to, its old address (null when it has none a link can keep). */
  private add(ref: string, dir: string[], fallback?: string | null): string {
    const file = fallback !== undefined;
    const id = `${file ? 'file\n' : ''}${dir.join('/')}\n${ref}`;
    const known = this.byRef.get(id);
    if (known) return known;
    const key = `m${this.pending.length + 1}`;
    this.byRef.set(id, key);
    const media: SourceMedia = { key, ref: ref.slice(0, 500), ...(file ? { file: true as const } : {}), ...(fallback ? { fallback } : {}) };
    const where = this.locate(ref.trim(), dir, file);
    // A kind of file the library does not take is never looked for, nor offered for downloading.
    const ext = file ? pathExtension(ref) : '';
    if (file && !linkedFileFormat(ref) && !('problem' in where)) Object.assign(where, { problem: unsupportedFileProblem(ext), download: undefined });
    // An address no download may reach is never offered: the picture is left out with why, as soon as it is read.
    const local = this.offerDownloads && where.download && downloadAddressProblem(where.download) ? new URL(where.download).host : undefined;
    const download = this.offerDownloads && !local ? where.download : undefined;
    if ('problem' in where) media.problem = local && where.offSite ? localAddressProblem(local, true, this.lookup) : where.problem;
    const candidates = 'candidates' in where ? where.candidates : [];
    // The address a download would ask, offered or not; else the file it names, as written (a resized copy is a file of
    // its own where there is no original); else the reference, which one with a scheme means alike from any folder.
    const picture = where.download ? `url:${where.download}` : 'file' in where && where.file ? `path:${where.file}` : `ref:${/^[a-z][a-z0-9+.-]*:/i.test(ref.trim()) ? ref.trim() : id}`;
    // Every row of the plan carries it, and an inline picture's address runs to megabytes.
    const short = picture.length > 2100 ? `sha256:${createHash('sha256').update(picture).digest('hex')}` : picture;
    if (media.problem) media.picture = short;
    this.pending.push({ media, candidates, picture: short, ...(download ? { download } : {}), ...(local ? { local } : {}), ...(file ? { file: true as const } : {}) });
    return key;
  }

  private locate(ref: string, dir: string[], file = false): ({ candidates: string[][]; file: string } | { problem: string }) & { download?: string; offSite?: true } {
    const uploads = (rel: string[]) => uploadPlaces(rel, !file);
    if (!ref) return { problem: 'it names no file' };
    let path = ref;
    const web = /^(https?:)?\/\//i.test(ref);
    let download: string | undefined;
    if (web) {
      let url: URL;
      try {
        url = new URL(ref.startsWith('//') ? `https:${ref}` : ref);
      } catch {
        return { problem: 'its address cannot be read' };
      }
      path = url.pathname;
      download = downloadAddress(url);
      const segs = segmentsWithin([], path);
      const at = segs ? segs.findIndex((s, i) => s === 'wp-content' && segs[i + 1] === 'uploads') : -1;
      if (segs && at >= 0) return { candidates: uploads(segs.slice(at + 2)), file: ['uploads', ...segs.slice(at + 2)].join('/'), download };
      if (!this.siteOrigin || url.origin !== this.siteOrigin) return { problem: `it is on the web (${url.host}), and only pictures in ${this.lookup.place} are imported`, download, offSite: true };
    } else if (/^[a-z][a-z0-9+.-]*:/i.test(ref)) return { problem: `it is not a file in ${this.lookup.place}` };
    // A path from the site's root (`/wp-content/uploads/...`) is on the old site too.
    else if (ref.startsWith('/') && this.siteOrigin) {
      try {
        download = downloadAddress(new URL(ref, `${this.siteOrigin}/`));
      } catch {
        download = undefined;
      }
    }
    const segs = segmentsWithin(dir, path.split(/[?#]/)[0]);
    if (!segs) return { problem: `its address leads outside ${this.lookup.place}`, download };
    const at = segs.findIndex((s, i) => s === 'wp-content' && segs[i + 1] === 'uploads');
    if (at >= 0) return { candidates: uploads(segs.slice(at + 2)), file: ['uploads', ...segs.slice(at + 2)].join('/'), download };
    // A path from the site's root: the folder itself, or a static site's static/ or public/ folder.
    return { candidates: path.startsWith('/') ? [segs, ['static', ...segs], ['public', ...segs]] : [segs], file: segs.join('/'), download };
  }

  /** Find each picture's file, saying to `progress` how many have been looked for. */
  async resolve(progress?: ReportProgress): Promise<void> {
    const total = this.pending.length;
    let done = 0;
    for (const p of this.pending) {
      // Before each, so a lookup that never ends is the last thing said.
      progress?.({ phase: 'pictures', done: done++, total });
      if (p.media.path) continue;
      // Not in the folder: its web address is kept, for the review to offer downloading it.
      if (p.media.problem) {
        if (p.download) p.media.download = p.download;
        continue;
      }
      let found: { path: string; stamp?: string } | null = null;
      for (const c of p.candidates) {
        found = await this.lookup.find(c, MAX_PICTURE_BYTES);
        if (found) break;
      }
      if (!found) {
        // Only when no candidate fits at all: the original is tried before its resized name, so a smaller copy is still used.
        let big: { size: number; ext: string; named: boolean } | null = null;
        // The file the reference itself names is its last candidate; a download of it is as large as the file is.
        const own = p.candidates.at(-1)?.at(-1);
        if (this.lookup.oversize) {
          for (const c of p.candidates) {
            const size = await this.lookup.oversize(c, MAX_PICTURE_BYTES);
            if (size !== null) {
              big = { size, ext: extname(c[c.length - 1]).slice(1).toLowerCase(), named: c[c.length - 1] === own };
              break;
            }
          }
        }
        if (big && p.file) {
          p.media.problem = oversizeFileProblem(big.size);
          p.media.picture = p.picture;
          continue;
        }
        if (big && PICTURE_PLACES.includes(big.ext)) {
          p.media.problem = oversizeProblem(big.size, big.ext);
          p.media.picture = p.picture;
          // The old site's copy of that same file is as large; a resized name's address may still serve a smaller one.
          if (p.download && !big.named) p.media.download = p.download;
          continue;
        }
        // There, but not a file it can read at all (an encrypted member of a ZIP file, #3702): said so, not missing.
        let unread: string | null = null;
        if (this.lookup.unreadable) for (const c of p.candidates) if ((unread = await this.lookup.unreadable(c))) break;
        if (unread) {
          p.media.problem = unread;
          p.media.picture = p.picture;
          if (p.download) p.media.download = p.download;
          continue;
        }
        if (p.local) p.media.problem = localAddressProblem(p.local, false, this.lookup);
        else {
          p.media.problem = notThere(this.lookup.place);
          p.media.notFound = true;
        }
        p.media.picture = p.picture;
        if (p.download) p.media.download = p.download;
      } else {
        const ext = extname(found.path).toLowerCase();
        // A file is the kind its link's address names (add); a picture is one the library takes, an SVG drawing included.
        const refused = p.file ? (formatOfExtension(ext) ? null : unsupportedFileProblem(ext.slice(1))) : !PICTURE_PLACES.includes(ext.slice(1)) ? 'it is not a picture the library takes (JPEG, PNG, WebP, GIF, AVIF or SVG)' : null;
        if (refused) {
          p.media.problem = refused;
          p.media.picture = `file:${found.path}`;
        } else {
          p.media.path = found.path;
          if (found.stamp !== undefined) p.media.stamp = found.stamp;
        }
      }
    }
  }
}

/** The pictures an import takes, by extension: an SVG drawing is stored as the library rebuilds it. */
const PICTURE_PLACES = [...PICTURE_EXTENSIONS, 'svg'];

/**
 * Where a WordPress upload (`2019/03/photo-300x200.jpg`) may be beside the export: the original first, when `resized`
 * says its name may be a resized copy's (a picture's; a file a post links to is the one its name names).
 */
function uploadPlaces(rel: string[], resized = true): string[][] {
  if (!rel.length) return [];
  const name = rel[rel.length - 1];
  const original = resized ? RESIZED.exec(name) : null;
  const names = original ? [`${original[1]}${original[2]}`, name] : [name];
  const out: string[][] = [];
  for (const n of names) {
    const r = [...rel.slice(0, -1), n];
    out.push(['uploads', ...r], ['wp-content', 'uploads', ...r], r);
  }
  return out;
}
