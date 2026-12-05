/**
 * The pictures an import's posts show. Each reference gets a key while the post is read; afterwards every key is
 * matched to a file inside the chosen folder, or given the reason it has none. Nothing is fetched from the web here: a
 * WordPress picture is looked for in a copy of the site's uploads folder beside the export, and one that is not there
 * keeps its web address (`download`) for the review to offer fetching, only when the author asks (#2131, download.ts).
 */
import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import type { SourceMedia } from './source';
import { MAX_PICTURE_BYTES, PICTURE_EXTENSIONS } from './source';
import { containedFile, safeSegments } from './files';
import { NOT_IN_FOLDER } from '@shared/api';
import { downloadAddressProblem } from './download';

/**
 * Why a missing picture whose old address is this computer or the local network (a local staging site's
 * `http://127.0.0.1:8080/...`) is not offered for downloading: no download may ever reach such an address
 * (downloadAddressProblem), so the review says so upfront and how to bring the picture in instead (#2783).
 */
export const localAddressProblem = (host: string, offSite = false) =>
  offSite
    ? `it is on this computer or the local network (${host}), which is never downloaded from, and only pictures in the chosen folder are imported: add it in Assets`
    : `it is not in the chosen folder, and its old address (${host}) is on this computer or the local network, which is never downloaded from: copy it beside the export at the path its address names (a WordPress site’s uploads folder can go there whole), or add it in Assets`;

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
    private readonly root: string,
    private readonly realRoot: string,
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
    const id = `${dir.join('/')}\n${ref}`;
    const known = this.byRef.get(id);
    if (known) return known;
    const key = `m${this.pending.length + 1}`;
    this.byRef.set(id, key);
    const media: SourceMedia = { key, ref: ref.slice(0, 500) };
    const where = this.locate(ref.trim(), dir);
    // An address no download may reach is never offered: the picture is left out with why, as soon as it is read.
    const local = this.offerDownloads && where.download && downloadAddressProblem(where.download) ? new URL(where.download).host : undefined;
    const download = this.offerDownloads && !local ? where.download : undefined;
    if ('problem' in where) media.problem = local && where.offSite ? localAddressProblem(local, true) : where.problem;
    const candidates = 'candidates' in where ? where.candidates : [];
    // The address a download would ask, offered or not; else the file it names, as written (a resized copy is a file of
    // its own where there is no original); else the reference, which one with a scheme means alike from any folder.
    const picture = where.download ? `url:${where.download}` : 'file' in where && where.file ? `path:${where.file}` : `ref:${/^[a-z][a-z0-9+.-]*:/i.test(ref.trim()) ? ref.trim() : id}`;
    // Every row of the plan carries it, and an inline picture's address runs to megabytes.
    const short = picture.length > 2100 ? `sha256:${createHash('sha256').update(picture).digest('hex')}` : picture;
    if (media.problem) media.picture = short;
    this.pending.push({ media, candidates, picture: short, ...(download ? { download } : {}), ...(local ? { local } : {}) });
    return key;
  }

  private locate(ref: string, dir: string[]): ({ candidates: string[][]; file: string } | { problem: string }) & { download?: string; offSite?: true } {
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
      if (!this.siteOrigin || url.origin !== this.siteOrigin) return { problem: `it is on the web (${url.host}), and only pictures in the chosen folder are imported`, download, offSite: true };
    } else if (/^[a-z][a-z0-9+.-]*:/i.test(ref)) return { problem: 'it is not a file in the chosen folder' };
    // A path from the site's root (`/wp-content/uploads/...`) is on the old site too.
    else if (ref.startsWith('/') && this.siteOrigin) {
      try {
        download = downloadAddress(new URL(ref, `${this.siteOrigin}/`));
      } catch {
        download = undefined;
      }
    }
    const segs = segmentsWithin(dir, path.split(/[?#]/)[0]);
    if (!segs) return { problem: 'its address leads outside the chosen folder', download };
    const at = segs.findIndex((s, i) => s === 'wp-content' && segs[i + 1] === 'uploads');
    if (at >= 0) return { candidates: uploads(segs.slice(at + 2)), file: ['uploads', ...segs.slice(at + 2)].join('/'), download };
    // A path from the site's root: the folder itself, or a static site's static/ or public/ folder.
    return { candidates: path.startsWith('/') ? [segs, ['static', ...segs], ['public', ...segs]] : [segs], file: segs.join('/'), download };
  }

  /** Find each picture's file. */
  async resolve(): Promise<void> {
    for (const p of this.pending) {
      if (p.media.path) continue;
      // Not in the folder: its web address is kept, for the review to offer downloading it.
      if (p.media.problem) {
        if (p.download) p.media.download = p.download;
        continue;
      }
      let found: string | null = null;
      for (const c of p.candidates) {
        found = await containedFile(this.realRoot, this.root, c, MAX_PICTURE_BYTES);
        if (found) break;
      }
      if (!found) {
        p.media.problem = p.local ? localAddressProblem(p.local) : NOT_IN_FOLDER;
        p.media.picture = p.picture;
        if (p.download) p.media.download = p.download;
      } else {
        const refused = extname(found).toLowerCase() === '.svg' ? 'it is an SVG drawing, which is added in Assets rather than with posts' : !PICTURE_EXTENSIONS.includes(extname(found).slice(1).toLowerCase()) ? 'it is not a picture the library takes (JPEG, PNG, WebP, GIF or AVIF)' : null;
        if (refused) {
          p.media.problem = refused;
          p.media.picture = `file:${found}`;
        } else p.media.path = found;
      }
    }
  }
}

/** Where a WordPress upload (`2019/03/photo-300x200.jpg`) may be beside the export: the original first. */
function uploads(rel: string[]): string[][] {
  if (!rel.length) return [];
  const name = rel[rel.length - 1];
  const original = RESIZED.exec(name);
  const names = original ? [`${original[1]}${original[2]}`, name] : [name];
  const out: string[][] = [];
  for (const n of names) {
    const r = [...rel.slice(0, -1), n];
    out.push(['uploads', ...r], ['wp-content', 'uploads', ...r], r);
  }
  return out;
}
