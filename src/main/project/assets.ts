import { promises as fs } from 'node:fs';
import { availableParallelism } from 'node:os';
import { utilityProcess } from 'electron';
import { basename, dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ImportReviewRow, WebCopyPlan } from '@shared/api';
import type { AssetEditSource, AssetRecord } from '@shared/types';
import { altUnchecked } from '@shared/asset-alt';
import { editProblem, editSourceOf, settleEdit, type ImageEdit } from '@shared/image-edit';
import { newId } from '@shared/ids';
import { nameFromStem } from '@shared/asset-name';
import { FONT_FILE_RE } from '@shared/fonts';
import { slugify } from '@shared/routes';
import { DOCUMENT_EXTENSIONS, DOCUMENT_FORMATS, documentFormat } from '@shared/document-files';
import { VIDEO_EXTENSIONS, VIDEO_FORMATS, videoFormat } from '@shared/video-files';
import { AUDIO_EXTENSIONS, AUDIO_FORMATS, audioFormat } from '@shared/audio-files';
import { audioInfo } from './audio';
import {
  CONVERT_LABELS,
  CONVERT_MAX_BYTES,
  CONVERTED_PICTURE_EXTENSIONS,
  COPY_EXTENSIONS,
  convertTargets,
  copyMime,
  isConvertMime,
  isCopyMime,
  overPixelLimit,
  TIFF_EXTENSIONS,
  type ConvertMime,
  type CopyMime
} from '@shared/picture-formats';
import { safeJoin, sha, withSharedSync } from './fsutil';
import { damagedCopy, IMPORTED_MEDIA_FILE } from './asset-files';
import { countMediaRead, perf } from '../perf';
import { readRegularFile } from '../packs/files';
import { heifBrands, heifHasAlpha, imageInfo, imageProblem, isAnimatedImage, isAnimatedPng, type ImageProblem } from './media';
import {
  CONVERT_MORE_PICTURES,
  CONVERT_NOT_STILL,
  CONVERT_TIMEOUT_MS,
  createVariantClient,
  SVG_CHECK_MS,
  SVG_IMPORT_MS,
  MAX_VARIANT_PIXELS,
  WEB_EDGE,
  webCopySize,
  type FileCheck,
  type CoverCopyResult,
  type ModelCopyResult,
  type WebCopyResult
} from './media-client';
import type { FontInfo } from './media';
import type { SanitizeResult } from '../editorial/picture';
import { sameStamp } from './stable-read';
import type { SiteIconRenderer } from './site-icons';
import { DESKTOP_FONT_EXTENSIONS, FONT_COLLECTION_EXTENSIONS, sfntKind } from './woff2';

export { WEB_EDGE, webCopySize };
import {
  addCredits,
  cleanPhoto,
  hasCredits,
  creditText,
  sniffImageType,
  textCreditsAsTiff,
  tiffFile,
  type PhotoCredits,
  type PhotoMetadata
} from './photo-metadata';
import type { PhotoDecoder } from './photo-convert';
import { isLibraryImageFile } from './library-image';

export { imageSize } from './media';

const MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  ...Object.fromEntries(DOCUMENT_EXTENSIONS.map((ext) => [`.${ext}`, DOCUMENT_FORMATS[ext].mime])),
  ...Object.fromEntries(VIDEO_EXTENSIONS.map((ext) => [`.${ext}`, VIDEO_FORMATS[ext].mime])),
  ...Object.fromEntries(AUDIO_EXTENSIONS.map((ext) => [`.${ext}`, AUDIO_FORMATS[ext].mime]))
};
const MAX_BYTES = 25 * 1024 * 1024;
/** The largest image the library takes as it is. */
export const MAX_IMAGE_BYTES = MAX_BYTES;
/** File extensions of the images the library stores (for file pickers that need one as it is). */
export const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'svg'];
/** The type of a picture the library takes, by its extension (".jpg"), or undefined for anything else. */
export const pictureMime = (ext: string): string | undefined =>
  IMAGE_EXTENSIONS.includes(ext.slice(1).toLowerCase()) ? MIME[ext.toLowerCase()] : undefined;
/** File extensions the font chooser offers: the web fonts the library stores, and the desktop fonts it converts. */
export const FONT_EXTENSIONS = ['woff2', 'woff', ...DESKTOP_FONT_EXTENSIONS];
/**
 * TrueType and OpenType fonts, which a site should not serve as they are: the importer stores a WOFF2 copy of each
 * instead. A font collection (.ttc, .otc) counts as one too, so adding one says why it can't be taken.
 */
const isDesktopFont = (path: string) =>
  [...DESKTOP_FONT_EXTENSIONS, ...FONT_COLLECTION_EXTENSIONS].includes(extname(path).slice(1).toLowerCase());
/** Phone photos and TIFF images browsers can't show: the importer stores a web-sized copy of each instead. */
const PHOTO_EXTENSIONS = CONVERTED_PICTURE_EXTENSIONS;
/** File extensions the import chooser offers: every image the library stores, and the photos it converts. */
export const IMPORT_IMAGE_EXTENSIONS = [...IMAGE_EXTENSIONS, ...PHOTO_EXTENSIONS];
/** Above this a JPEG or PNG is offered a web-sized copy at import: the size Assets flags as a large file. */
export const LARGE_PHOTO_BYTES = 1_500_000;

/** Why a picture over the decode cap (MAX_VARIANT_PIXELS) is not added, as the end of "{file} was not imported because …". */
const TOO_MANY_PIXELS =
  'it is over 100 megapixels, too large to make web-sized copies of. Save a smaller copy of it in an image editor, then add that.';

const isPhotoToConvert = (path: string) => PHOTO_EXTENSIONS.includes(extname(path).slice(1).toLowerCase());
const isTiff = (path: string) => TIFF_EXTENSIONS.includes(extname(path).slice(1).toLowerCase());
export { AUDIO_EXTENSIONS, DOCUMENT_EXTENSIONS, VIDEO_EXTENSIONS };

export type AssetKind = AssetRecord['kind'];
const kindOfMime = (mime: string): AssetKind =>
  mime.startsWith('font/')
    ? 'font'
    : mime.startsWith('image/')
      ? 'image'
      : mime.startsWith('video/')
        ? 'video'
        : mime.startsWith('audio/')
          ? 'audio'
          : 'document';

/** "{file} is larger than 25 MB…": what to do with a recording too large for the library (#1945). */
const largeAudioReason = (sourcePath: string) =>
  `it is larger than 25 MB, the most a recording in Assets can be. ${extname(sourcePath).toLowerCase() === '.wav' ? 'Export it as MP3 or M4A, which is a tenth of the size' : 'Export a shorter clip, or one at a lower bitrate'}, or put the recording on a file host and paste its address instead.`;
const largeAudio = (sourcePath: string) => new Error(`${basename(sourcePath)} ${largeAudioReason(sourcePath).slice('it '.length)}`);

/**
 * What an import of a recording would do, for the import review (#1945): its size, and the reason it can't be added
 * when it can't, said before anything is added, as a picture's is. The bytes are read here, as the import reads them.
 */
export async function reviewAudioFile(sourcePath: string): Promise<ImportReviewRow> {
  const name = basename(sourcePath);
  const stat = await fs.stat(sourcePath).catch(() => null);
  if (!stat?.isFile()) return { path: sourcePath, name, bytes: 0, action: 'import' };
  const row: ImportReviewRow = { path: sourcePath, name, bytes: stat.size, action: 'import' };
  const format = audioFormat(sourcePath)?.label;
  if (stat.size > MAX_BYTES) return { ...row, action: 'refuse', ...(format ? { format } : {}), reason: largeAudioReason(sourcePath) };
  const buf = await fs.readFile(sourcePath).catch(() => null);
  if (!buf) return row;
  countMediaRead(buf.length);
  const fingerprint = sha(buf);
  const refused = (reason: string): ImportReviewRow => ({
    ...row,
    bytes: buf.length,
    action: 'refuse',
    ...(format ? { format } : {}),
    fingerprint,
    reason
  });
  if (!buf.length) return refused('the file is empty. Choose the original file, or export or download it again.');
  const info = audioInfo(buf, extname(sourcePath).slice(1));
  return info.ok ? { ...row, bytes: buf.length, ...(format ? { format } : {}) } : refused(info.problem);
}

/** Conservative SVG check: reject anything executable or externally referenced. */
export function svgProblem(text: string): string | null {
  if (/<script\b/i.test(text)) return 'it contains scripts';
  if (/\son[a-z]+\s*=/i.test(text)) return 'it contains event handlers';
  if (/<foreignObject\b/i.test(text)) return 'it contains embedded HTML';
  if (/(href|src)\s*=\s*["']\s*(?!#|data:image\/(png|jpeg|gif|webp))/i.test(text)) return 'it references external files';
  if (/javascript:/i.test(text)) return 'it contains a javascript: URL';
  if (/<!ENTITY/i.test(text)) return 'it declares XML entities';
  return null;
}

const FORMAT_NAMES: Record<string, string> = {
  'image/jpeg': 'JPEG',
  'image/png': 'PNG',
  'image/webp': 'WebP',
  'image/gif': 'GIF',
  'image/avif': 'AVIF',
  'image/svg+xml': 'SVG'
};

/** The end of "{file} was not imported because …": what is wrong with the file, and what to do about it. */
function unusableReason(problem: ImageProblem | 'damaged', mime: string): string {
  if (problem === 'damaged')
    return 'it is damaged: its picture data cannot be read, so no browser could show it. Open the original in an image editor and save a new copy.';
  if (problem === 'empty') return 'the file is empty. Choose the original file, or save or download it again.';
  if (problem === 'incomplete')
    return 'it is incomplete: the end of the picture is missing, so the copy or download was probably cut short. Copy or download it again, then import the new copy.';
  const format = FORMAT_NAMES[mime] ?? 'picture';
  return `it is not a ${format} image, although its name says it is. Open it in an image editor and save it as JPEG, PNG or WebP.`;
}

/** Is this a file of the given kind, going by its extension? A HEIC or TIFF file is an image: it is imported as a copy. */
export function isAssetOfKind(path: string, kind: AssetKind): boolean {
  if (isPhotoToConvert(path)) return kind === 'image';
  if (isDesktopFont(path)) return kind === 'font';
  const mime = MIME[extname(path).toLowerCase()];
  return !!mime && kindOfMime(mime) === kind;
}

const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const OOXML_PARTS: Record<string, string> = { docx: 'word/', xlsx: 'xl/', pptx: 'ppt/' };

/**
 * Whether a document's bytes are what its name says: a PDF has the PDF header, Office and OpenDocument files are
 * the archives (or, for the older Office formats, the compound files) those formats are, and text has no binary
 * zeros (unless it starts with a UTF-16 byte order mark). The bytes are kept as they are; nothing is converted.
 */
function documentMatches(buf: Buffer, ext: string): boolean {
  switch (ext) {
    case 'pdf':
      return buf.subarray(0, 1024).includes('%PDF-');
    case 'doc':
    case 'xls':
    case 'ppt':
      return buf.subarray(0, OLE.length).equals(OLE);
    case 'txt':
    case 'csv': {
      const head = buf.subarray(0, 8192);
      return (head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff) || !head.includes(0);
    }
    case 'odt':
    case 'ods':
    case 'odp': {
      // An OpenDocument file is an archive whose first entry, stored as it is, is "mimetype" naming the format.
      if (!buf.subarray(0, ZIP.length).equals(ZIP) || buf.subarray(30, 38).toString('latin1') !== 'mimetype') return false;
      const at = 38 + buf.readUInt16LE(28);
      const mime = DOCUMENT_FORMATS[ext].mime;
      return buf.subarray(at, at + mime.length).toString('latin1') === mime;
    }
    case 'docx':
    case 'xlsx':
    case 'pptx':
      // An Office Open XML file is an archive that lists its parts' types, with its main part in the folder of its
      // kind: a workbook renamed .docx is no Word document.
      return buf.subarray(0, ZIP.length).equals(ZIP) && buf.includes('[Content_Types].xml') && buf.includes(OOXML_PARTS[ext]);
    default:
      return buf.subarray(0, ZIP.length).equals(ZIP);
  }
}

/** ISO media brands an MP4 video file names (its own, or one it is compatible with). */
const MP4_BRANDS = new Set([
  'isom',
  'iso2',
  'iso3',
  'iso4',
  'iso5',
  'iso6',
  'iso7',
  'iso8',
  'iso9',
  'avc1',
  'mp41',
  'mp42',
  'mp71',
  'dash',
  'M4V ',
  'M4VH',
  'M4VP',
  'mmp4',
  'msnv',
  'MSNV',
  'NDAS',
  'XAVC',
  'f4v ',
  'cmfc',
  'cmf2',
  'av01'
]);
/** Brands of ISO media files that are not videos: pictures (HEIC, AVIF) and audio. */
const NOT_VIDEO_BRANDS = new Set([
  'heic',
  'heix',
  'hevc',
  'hevx',
  'heim',
  'heis',
  'mif1',
  'mif2',
  'msf1',
  'avif',
  'avis',
  'M4A ',
  'M4B ',
  'M4P ',
  'F4A ',
  'F4B '
]);

/** What an MP4 file's bytes are: an MP4 video, a QuickTime movie (which browsers don't all play), or neither. */
export function mp4Kind(buf: Buffer): 'mp4' | 'quicktime' | null {
  // The file opens with its type box: its size, "ftyp", its brand and version, then the brands it is compatible with.
  if (buf.length < 16 || buf.toString('latin1', 4, 8) !== 'ftyp') return null;
  const size = buf.readUInt32BE(0);
  if (size < 16 || size > buf.length || size > 4096 || (size - 16) % 4) return null;
  const major = buf.toString('latin1', 8, 12);
  if (major === 'qt  ') return 'quicktime';
  if (NOT_VIDEO_BRANDS.has(major)) return null;
  const brands = [major];
  for (let at = 16; at < size; at += 4) brands.push(buf.toString('latin1', at, at + 4));
  return brands.some((b) => MP4_BRANDS.has(b)) ? 'mp4' : brands.includes('qt  ') ? 'quicktime' : null;
}

/** A Matroska number (an element's ID with its marker kept, or a size without it) at `at`, and how many bytes it takes. */
function ebmlNumber(buf: Buffer, at: number, keepMarker: boolean): { value: number; length: number } | null {
  const first = buf[at];
  if (first === undefined || first === 0) return null;
  let length = 1;
  while (!(first & (0x80 >> (length - 1)))) length++;
  if (at + length > buf.length) return null;
  let value = keepMarker ? first : first & (0xff >> length);
  for (let i = 1; i < length; i++) value = value * 256 + buf[at + i];
  return { value, length };
}

/** What a WebM file's bytes are: a WebM video, another Matroska file (an MKV), or neither. */
export function webmKind(buf: Buffer): 'webm' | 'matroska' | null {
  // An EBML header, and in it the DocType element naming the format.
  if (buf.length < 5 || buf.readUInt32BE(0) !== 0x1a45dfa3) return null;
  const size = ebmlNumber(buf, 4, false);
  if (!size) return null;
  let at = 4 + size.length;
  const end = at + size.value;
  if (end > buf.length || end > 4096) return null;
  while (at < end) {
    const id = ebmlNumber(buf, at, true);
    if (!id || id.length > 4) return null;
    const len = ebmlNumber(buf, at + id.length, false);
    if (!len) return null;
    const start = at + id.length + len.length;
    if (start + len.value > end) return null;
    if (id.value === 0x4282) {
      const doc = buf.toString('latin1', start, start + len.value).replace(/\0+$/, '');
      return doc === 'webm' ? 'webm' : doc === 'matroska' ? 'matroska' : null;
    }
    at = start + len.value;
  }
  return null;
}

/**
 * Each box from `start` to `end` of an ISO media file, read one header at a time and handed to `visit` with its type
 * and the span of what it holds, until `visit` returns true. False when a box runs past `end`.
 */
function eachIsoBox(buf: Buffer, start: number, end: number, visit: (type: string, from: number, to: number) => boolean | void): boolean {
  for (let at = start; at < end;) {
    if (at + 8 > end) return false;
    let size = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    let header = 8;
    if (size === 1) {
      if (at + 16 > end) return false;
      const large = buf.readBigUInt64BE(at + 8);
      if (large > BigInt(end - at)) return false;
      size = Number(large);
      header = 16;
    } else if (size === 0) size = end - at;
    // A box of a type of its own names it in 16 more bytes.
    if (type === 'uuid') header += 16;
    if (size < header || at + size > end) return false;
    if (visit(type, at + header, at + size)) return true;
    at += size;
  }
  return true;
}

/**
 * What an MP4's boxes hold: a video track (a track whose media handler is of type "vide") with media to play, sound or
 * other tracks only, or a file cut short (a box runs past its end, or there is no movie box or no media).
 */
export function mp4Tracks(buf: Buffer): 'video' | 'no-video' | 'incomplete' {
  let movie: [number, number] | null = null;
  let media = false;
  const whole = eachIsoBox(buf, 0, buf.length, (type, from, to) => {
    if (type === 'moov') movie ??= [from, to];
    else if (type === 'mdat' && to > from) media = true;
  });
  if (!whole || !movie || !media) return 'incomplete';
  const [mFrom, mTo] = movie as [number, number];
  // A handler counts only inside boxes that are whole, its media box, track and movie alike.
  const holds = (from: number, to: number, type: string, inner: (f: number, t: number) => boolean) => {
    let found = false;
    return eachIsoBox(buf, from, to, (t, f, e) => void (t === type && inner(f, e) && (found = true))) && found;
  };
  const vide = (f: number, e: number) =>
    holds(f, e, 'hdlr', (hf, he) => he - hf >= 12 && buf.toString('latin1', hf + 8, hf + 12) === 'vide');
  return holds(mFrom, mTo, 'trak', (f, e) => holds(f, e, 'mdia', vide)) ? 'video' : 'no-video';
}

/**
 * Each EBML element from `start` to `end`, read one header at a time and handed to `visit` with its ID, the span of
 * what it holds and whether its size is unknown (it then runs to `end`), until `visit` returns true or an element can't
 * be read. True when `visit` asked to stop.
 */
function eachEbml(
  buf: Buffer,
  start: number,
  end: number,
  visit: (id: number, from: number, to: number, unknown: boolean) => boolean | void
): boolean {
  for (let at = start; at < end;) {
    const id = ebmlNumber(buf, at, true);
    if (!id || id.length > 4) return false;
    const size = ebmlNumber(buf, at + id.length, false);
    if (!size) return false;
    const from = at + id.length + size.length;
    // All of a size's bits set is "unknown": it runs on to the end of what holds it.
    const unknown = size.value === 2 ** (7 * size.length) - 1;
    const to = unknown ? end : from + size.value;
    if (to > end) return false;
    if (visit(id.value, from, to, unknown)) return true;
    if (unknown) return false;
    at = to;
  }
  return false;
}

/** An unsigned integer element's value. */
const ebmlUint = (buf: Buffer, from: number, to: number) => {
  let v = 0;
  for (let i = from; i < to; i++) v = v * 256 + buf[i];
  return v;
};

const SEGMENT = 0x18538067;
const TRACKS = 0x1654ae6b;
const CLUSTER = 0x1f43b675;

/**
 * What a WebM's segment holds: a video track (a TrackEntry whose TrackType is 1) and media to play (a cluster), sound
 * or other tracks only, or a file cut short before its media. Its elements are read in order, a sized cluster stepped
 * over whole, so Tracks written after the first clusters are found too.
 */
export function webmTracks(buf: Buffer): 'video' | 'no-video' | 'incomplete' {
  let segment: [number, number] | null = null;
  let first = true;
  eachEbml(buf, 0, buf.length, (id, from, to) => {
    if (first && id !== 0x1a45dfa3) return true;
    first = false;
    if (id === SEGMENT) segment = [from, to];
    return id === SEGMENT;
  });
  if (!segment) return 'incomplete';
  let video: boolean | null = null;
  let media = false;
  const [sFrom, sTo] = segment as [number, number];
  eachEbml(buf, sFrom, sTo, (id, from, to, unknown) => {
    if (id === CLUSTER) {
      if (to > from) media = true;
      // A cluster of unknown size runs to the end: whatever comes after it can't be found by stepping.
      return unknown || (media && video !== null);
    }
    if (id !== TRACKS) return false;
    video = false;
    eachEbml(buf, from, to, (entry, ef, et) => {
      if (entry !== 0xae) return false;
      return eachEbml(buf, ef, et, (field, ff, ft) => field === 0x83 && ft - ff <= 8 && ebmlUint(buf, ff, ft) === 1) && (video = true);
    });
    return media;
  });
  if (video === null) return media ? 'no-video' : 'incomplete';
  if (!video) return 'no-video';
  return media ? 'video' : 'incomplete';
}

const CUT_SHORT =
  'it is incomplete: the end of the video is missing, so the copy or download was probably cut short. Copy or download it again, then add the new copy.';
const SOUND_ONLY = 'it has no picture, only sound. Choose a video file.';

/** Why a video's bytes are not the format its name says, or not a whole video, as the end of "{file} was not imported because …", or null. */
function videoProblem(buf: Buffer, ext: string): string | null {
  if (ext === 'mp4') {
    const kind = mp4Kind(buf);
    if (kind === 'quicktime')
      return 'it is a QuickTime movie, which not every browser plays, although its name says MP4. Export it as an MP4 (H.264) from the app that made it, then add that.';
    if (kind !== 'mp4')
      return 'it is not an MP4 video, although its name says it is. Export it as an MP4 from the app that made it, then add that.';
    const tracks = mp4Tracks(buf);
    return tracks === 'incomplete' ? CUT_SHORT : tracks === 'no-video' ? SOUND_ONLY : null;
  }
  const kind = webmKind(buf);
  if (kind === 'matroska')
    return 'it is a Matroska (MKV) video, which browsers don’t play, although its name says WebM. Export it as a WebM or MP4 video, then add that.';
  if (kind !== 'webm')
    return 'it is not a WebM video, although its name says it is. Export it as a WebM or MP4 video from the app that made it, then add that.';
  const tracks = webmTracks(buf);
  return tracks === 'incomplete' ? CUT_SHORT : tracks === 'no-video' ? SOUND_ONLY : null;
}

/** "{file} is larger than 25 MB…": what to do with a video too large for the library. */
const largeVideo = (sourcePath: string) =>
  new Error(
    `${basename(sourcePath)} is larger than 25 MB, the most a video in Assets can be. Export a shorter or smaller clip, or put the video on a video host or a file host and paste its address instead.`
  );

/**
 * The end of "{file} was not imported because …" for a HEIC photo this computer cannot convert: what to do instead,
 * and `where` to add the JPEG (an imported post's picture is added in Assets).
 */
export function noConverterReason(platform: NodeJS.Platform = process.platform, where = 'here'): string {
  const how =
    platform === 'win32'
      ? `Export it as a JPEG on the phone it came from, or open it in the Photos app (which needs Microsoft’s HEIF Image Extensions and HEVC Video Extensions), choose Save as and pick JPEG. Then add the JPEG ${where}.`
      : `Export it as a JPEG on the phone or computer it came from (on a Mac, open it in Preview and choose File › Export › JPEG), then add the JPEG ${where}.`;
  return `it is a HEIC photo, which browsers can’t show, and this computer has no converter for it. ${how}`;
}

/** The end of "{file} was not imported because …" for a HEIC photo the converter could not turn into a copy. */
const CONVERT_FAILED = 'it could not be converted. Open it in Preview, choose File › Export › JPEG, then add the JPEG here.';

/** Why a TIFF file is not converted, as the end of "{file} was not imported because …" (see tiffFile). */
const TIFF_REASONS = {
  empty: 'the file is empty. Choose the original file, or save or download it again.',
  other: 'it is not a TIFF image this app can read, although its name says it is. Open it in an image editor and save it as JPEG or PNG.',
  damaged: 'it is damaged: its picture data cannot be read. Open the original in an image editor and save a new copy.',
  incomplete:
    'it is incomplete: the end of the picture is missing, so the copy or download was probably cut short. Copy or download it again, then import the new copy.',
  pages: 'it is a TIFF with more than one page. Export the page you want as an image of its own, then add that.',
  preview: 'its first image is only a small preview, as in a camera raw file. Export the full picture as JPEG or PNG, then add that.',
  channels:
    'it has extra channels beside its colors that can’t be converted. Flatten it in an image editor and save it as JPEG or PNG, then add that.',
  samples:
    'it stores its colors as 32-bit or floating-point numbers, which can’t be converted. Save it as 8-bit or 16-bit in an image editor, then add that.'
};

/** The end of "{file} was not imported because …" for a TIFF the decoder refused (an unusual compression, say). */
const TIFF_FAILED = 'it could not be converted. Open it in an image editor and save it as JPEG or PNG, then add that.';

/** A PNG declaring an alpha channel or a transparent colour: whether it really has see-through pixels needs a decode. */
function pngMayBeClear(buf: Buffer): boolean {
  const colourType = buf[25];
  if (colourType === 4 || colourType === 6) return true;
  for (let i = 8; i + 8 <= buf.length;) {
    const type = buf.toString('ascii', i + 4, i + 8);
    if (type === 'tRNS') return true;
    if (type === 'IDAT' || type === 'IEND') return false;
    i += 12 + buf.readUInt32BE(i);
  }
  return false;
}

/**
 * What a HEIC/HEIF file really holds, going by its bytes: a HEVC photo to convert, or a picture the library stores
 * as it is (an AVIF, or a JPEG given a .heic name). An AVIF brand wins over the generic HEIF ones.
 */
export function photoType(buf: Buffer): { stored: string; ext: string } | 'heic' | null {
  const brands = heifBrands(buf);
  if (brands.some((b) => b === 'avif' || b === 'avis')) return { stored: 'image/avif', ext: '.avif' };
  if (brands.length) return 'heic';
  const sniffed = sniffImageType(buf.subarray(0, 64));
  const ext = sniffed && { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp' }[sniffed as string];
  return ext ? { stored: sniffed!, ext } : null;
}

/** A file checked for the library: what it is, and the bytes the project keeps (a rebuilt SVG, say). */
interface PreparedFile {
  source: string;
  /** The source file's name without its extension: the record's name and the stored file's are made from it. */
  stem: string;
  ext: string;
  mime: string;
  buf: Buffer;
  hash: string;
  font?: AssetRecord['font'];
  /** The families a legacy-named font may belong to (FontInfo.joins), for importAssetBatch to settle against the library. */
  fontJoins?: string[];
  /** The bytes are a picture this app just made (a web-sized copy, a converted photo), so they need no check that they decode. */
  made?: true;
  /** For a recording: how long it plays, in seconds, when its headers say. */
  duration?: number;
}

/** "{file} was not imported because …", or "{file} can't be used because …" when locating a library file. */
type Refusal = (reason: string) => Error;
const refusal =
  (sourcePath: string, verb: string): Refusal =>
  (reason) =>
    new Error(`${basename(sourcePath)} ${verb} because ${reason}`);

/** Read and check a file for the library, before anything is written to the project. */
async function prepareFile(sourcePath: string, refuse: Refusal): Promise<PreparedFile> {
  const ext = extname(sourcePath).toLowerCase();
  if (isDesktopFont(sourcePath)) return prepareDesktopFont(sourcePath, refuse);
  const mime = MIME[ext];
  if (!mime)
    throw new Error(
      `${basename(sourcePath)}: only JPEG, PNG, WebP, GIF, AVIF, SVG, HEIC and TIFF images, WOFF2, WOFF, TTF or OTF fonts, PDF, Word, Excel, PowerPoint, OpenDocument, text, CSV or ZIP documents, MP4 or WebM videos, and MP3, M4A, Ogg, Opus or WAV audio can be imported.`
    );
  const stat = await fs.stat(sourcePath);
  if (stat.size > MAX_BYTES)
    throw kindOfMime(mime) === 'video'
      ? largeVideo(sourcePath)
      : kindOfMime(mime) === 'audio'
        ? largeAudio(sourcePath)
        : new Error(`${basename(sourcePath)} is larger than 25 MB.`);
  const bytes = await fs.readFile(sourcePath);
  countMediaRead(bytes.length);
  return prepareBytes(sourcePath, bytes, mime, ext, refuse);
}

/**
 * A TrueType or OpenType font, read and stored as the WOFF2 web font made of it, checked as any WOFF2 font is. A file
 * already holding a WOFF2 or WOFF font under a desktop font's name is stored as the web font it is.
 */
async function prepareDesktopFont(sourcePath: string, refuse: Refusal): Promise<PreparedFile> {
  const stat = await fs.stat(sourcePath);
  if (stat.size > CONVERT_MAX_BYTES) throw new Error(`${basename(sourcePath)} is larger than 64 MB.`);
  const bytes = await fs.readFile(sourcePath);
  countMediaRead(bytes.length);
  return prepareDesktopFontBytes(sourcePath, bytes, refuse);
}

async function prepareDesktopFontBytes(sourcePath: string, bytes: Buffer, refuse: Refusal): Promise<PreparedFile> {
  const kind = sfntKind(bytes);
  if (kind === 'woff' || kind === 'woff2') {
    if (bytes.length > MAX_BYTES) throw new Error(`${basename(sourcePath)} is larger than 25 MB.`);
    return prepareBytes(sourcePath, bytes, `font/${kind}`, `.${kind}`, refuse);
  }
  // Made in the media worker (#4282): Brotli's best quality takes a second or more, never on the editor's own threads.
  const made = await mediaWorker.woff2(bytes);
  if (!made.ok) throw refuse(made.error ?? 'it could not be converted to a web font. Try again.');
  const web = made.value;
  if (web.length > MAX_BYTES) throw refuse('even its web font version is larger than 25 MB.');
  return prepareBytes(sourcePath, web, 'font/woff2', '.woff2', refuse, 'Download the font again, or choose another file of it.');
}

/** Check a file's bytes for the library as `mime`, stored with `ext`. `fontAdvice` follows what is wrong with a font. */
async function prepareBytes(
  sourcePath: string,
  bytes: Buffer,
  mime: string,
  ext: string,
  refuse: Refusal,
  fontAdvice = 'Use a WOFF2 or WOFF web font.'
): Promise<PreparedFile> {
  let buf = bytes;
  // A document is copied as it is, once it is the kind of file its name says.
  if (kindOfMime(mime) === 'document') {
    if (buf.length > MAX_BYTES) throw new Error(`${basename(sourcePath)} is larger than 25 MB.`);
    if (!buf.length) throw refuse('the file is empty. Choose the original file, or save or download it again.');
    const format = documentFormat(sourcePath)!;
    if (!documentMatches(buf, format.ext))
      throw refuse(
        `it is not a${/^[aeiou]/i.test(format.label) ? 'n' : ''} ${format.label}, although its name says it is. Open it in the app that made it and save or export it again.`
      );
    return { source: sourcePath, stem: basename(sourcePath, extname(sourcePath)), ext, mime, buf, hash: sha(buf) };
  }
  // A video is copied as it is too, once it is the kind of file its name says: nothing is converted.
  if (kindOfMime(mime) === 'video') {
    if (buf.length > MAX_BYTES) throw largeVideo(sourcePath);
    if (!buf.length) throw refuse('the file is empty. Choose the original file, or export or download it again.');
    const problem = videoProblem(buf, videoFormat(sourcePath)!.ext);
    if (problem) throw refuse(problem);
    return { source: sourcePath, stem: basename(sourcePath, extname(sourcePath)), ext, mime, buf, hash: sha(buf) };
  }
  // A recording is copied as it is too, once it is the kind of file its name says, with how long it plays.
  if (kindOfMime(mime) === 'audio') {
    if (buf.length > MAX_BYTES) throw largeAudio(sourcePath);
    if (!buf.length) throw refuse('the file is empty. Choose the original file, or export or download it again.');
    const info = audioInfo(buf, ext.slice(1));
    if (!info.ok) throw refuse(info.problem);
    return {
      source: sourcePath,
      stem: basename(sourcePath, extname(sourcePath)),
      ext,
      mime,
      buf,
      hash: sha(buf),
      ...(info.duration !== undefined ? { duration: info.duration } : {})
    };
  }
  // A picture no browser can show never becomes a library image an author could choose.
  const problem = mime.startsWith('image/') ? imageProblem(buf, mime) : buf.length ? null : 'empty';
  if (problem) throw refuse(unusableReason(problem, mime));
  if (mime === 'image/svg+xml') {
    // Save a rebuilt, allowlisted SVG rather than the original bytes, made in the media worker (#4282) within
    // SVG_IMPORT_MS: one made to be slow to read is refused as too complex.
    const clean = await mediaWorker.sanitizeSvg(buf, SVG_IMPORT_MS);
    if (!clean.ok) {
      // A worker that failed says nothing of the file: no advice to change it.
      if (!clean.error) throw refuse('it could not be checked. Try again.');
      const reason = clean.error;
      throw refuse(reason.startsWith('it is incomplete') ? `${reason}.` : `${reason}. Export a plain SVG or use a PNG instead.`);
    }
    buf = Buffer.from(clean.value, 'utf8');
  }
  // A font is only useful with its family, weight and style, so a file that does not declare them is refused.
  let font: AssetRecord['font'];
  let joins: string[] | undefined;
  if (mime.startsWith('font/')) {
    // Its tables are unpacked and read in the media worker (#4282).
    const read = await mediaWorker.fontInfo(buf);
    if (!read.ok) throw refuse(read.error ? `${read.error}. ${fontAdvice}` : 'it could not be read. Try again.');
    ({ joins, ...font } = read.value);
  }
  return {
    source: sourcePath,
    stem: basename(sourcePath, extname(sourcePath)),
    ext,
    mime,
    buf,
    hash: sha(buf),
    ...(font ? { font } : {}),
    ...(joins ? { fontJoins: joins } : {})
  };
}

/** How a file is imported: as it is, or as a web-sized copy, and with what decoder for HEIC photos. */
export interface ImportOptions {
  /** Store a web-sized copy of a JPEG or PNG instead of the original. HEIC and TIFF files always become one. */
  webCopy?: boolean;
  /** The platform's HEIC decoder; without one a HEIC photo is refused with a way forward. */
  decoder?: PhotoDecoder | null;
  /** The file's content as the author's review saw it (its SHA-256): a file that has changed since is skipped. */
  fingerprint?: string;
  /**
   * When the import began. Every file one import adds shares it, so how fast each file was read or converted never
   * decides their order: images added together are listed by name (see compareAssets).
   */
  createdAt?: string;
  /** Hand back the files the import wrote, the picture's copies included (a new project's sample photos keep them). */
  keepFiles?: boolean;
  /**
   * Store a picture's own file and record it as waiting for its copies (copiesPending), which makePendingCopies makes
   * once it has landed (#979), instead of making them first.
   */
  copiesLater?: boolean;
  /**
   * Refuse the import when a file it would write is another's, in the library or kept for Undo. Asked under the fence;
   * `wanted` throws when the import is no longer to land, and is asked last, right before the files are written.
   */
  keepOthers?: { wanted: () => void };
}

/** A web-sized copy as a file for the library, carrying the source's credits (author, copyright) and nothing else. */
function preparedCopy(
  sourcePath: string,
  sourceCredits: PhotoCredits | undefined,
  copy: { data: Buffer; mime: 'image/jpeg' | 'image/png' }
): PreparedFile {
  // The source's credits, as cleanPhoto reads them.
  let credits = sourceCredits;
  // A PNG's author and copyright text has no place in a JPEG but its EXIF, merged field by field with what is there.
  if (credits?.text?.length && copy.mime === 'image/jpeg')
    credits = { ...credits, tiff: textCreditsAsTiff(credits.text, credits.tiff) ?? credits.tiff };
  // Nor has IPTC a place in a PNG (a see-through TIFF's copy): what it says is written as XMP, beside the XMP there is.
  if (credits?.iptc && copy.mime === 'image/png') {
    const { xmp } = creditText(credits);
    if (xmp) credits = { ...credits, xmp: Buffer.from(xmp, 'utf8') };
  }
  const buf = credits && hasCredits(credits) ? addCredits(copy.data, credits) : copy.data;
  return {
    source: sourcePath,
    stem: basename(sourcePath, extname(sourcePath)),
    ext: copy.mime === 'image/png' ? '.png' : '.jpg',
    mime: copy.mime,
    buf,
    hash: sha(buf),
    made: true
  };
}

/** What a file chosen for import is, read once: what the review shows and the import does both come from here. */
type Classified =
  /** Stored as it is (or offered a copy when `offer`). */
  | { kind: 'stored'; mime: string; ext: string; info: ReturnType<typeof imageInfo>; offer: boolean }
  /** A HEIC photo: converted when there is a decoder. */
  | { kind: 'heic'; info: ReturnType<typeof imageInfo> }
  /** A TIFF image of one page: always converted. */
  | { kind: 'tiff'; width: number; height: number; alpha: boolean }
  /** Refused, with the end of "{file} was not imported because …", or a whole message (`whole`). */
  | { kind: 'refuse'; reason: string; whole?: boolean };

/**
 * What a HEIC photo, a TIFF image or a JPEG or PNG read for a web-sized copy is, going by its bytes. A .heic file holding an AVIF
 * or a JPEG is that picture. `converter` says whether this computer can decode HEIC.
 */
function classify(sourcePath: string, buf: Buffer, converter: boolean): Classified {
  const name = basename(sourcePath);
  const tooLarge = { kind: 'refuse' as const, reason: TOO_MANY_PIXELS };
  const over = (info: ReturnType<typeof imageInfo>, mime: string) => !!info && overPixelLimit(mime, info.width, info.height);
  if (buf.length > CONVERT_MAX_BYTES) return { kind: 'refuse', reason: `${name} is larger than 64 MB.`, whole: true };
  if (isTiff(sourcePath)) {
    const file = tiffFile(buf);
    if (!file) return { kind: 'refuse', reason: TIFF_REASONS[buf.length ? 'other' : 'empty'] };
    if ('problem' in file) return { kind: 'refuse', reason: TIFF_REASONS[file.problem] };
    if (overPixelLimit('image/tiff', file.width, file.height)) return tooLarge;
    return { kind: 'tiff', ...file };
  }
  if (isPhotoToConvert(sourcePath)) {
    const type = photoType(buf);
    if (!type)
      return {
        kind: 'refuse',
        reason: buf.length
          ? 'it is not a HEIC photo, although its name says it is. Open it in an image editor and save it as JPEG.'
          : 'the file is empty. Choose the original file, or save or download it again.'
      };
    if (type !== 'heic') {
      if (buf.length > MAX_BYTES) return { kind: 'refuse', reason: `${name} is larger than 25 MB.`, whole: true };
      const problem = imageProblem(buf, type.stored);
      // Its name never said what it holds, so a picture that can't be read is only called damaged.
      if (problem) return { kind: 'refuse', reason: unusableReason(problem === 'unreadable' ? 'damaged' : problem, type.stored) };
      if (over(imageInfo(buf, type.stored), type.stored)) return tooLarge;
      return { kind: 'stored', mime: type.stored, ext: type.ext, info: null, offer: false };
    }
    const problem = imageProblem(buf, 'image/heic');
    if (problem === 'incomplete') return { kind: 'refuse', reason: unusableReason('incomplete', 'image/heic') };
    if (problem)
      return {
        kind: 'refuse',
        reason: 'it is damaged: its picture data cannot be read. Open the original in Photos or Preview and export a new copy as JPEG.'
      };
    if (!converter) return { kind: 'refuse', reason: noConverterReason() };
    const info = imageInfo(buf, 'image/heic');
    if (over(info, 'image/heic')) return tooLarge;
    return { kind: 'heic', info };
  }
  const ext = extname(sourcePath).toLowerCase();
  const mime = MIME[ext];
  const problem = imageProblem(buf, mime);
  if (problem) return { kind: 'refuse', reason: unusableReason(problem, mime) };
  const info = imageInfo(buf, mime);
  // No copy of it can be made, so the library never takes it: a site would send every visitor all of its pixels (#1444).
  if (over(info, mime)) return tooLarge;
  // A resized animation would be one still frame.
  const offer = !!info && !(mime === 'image/png' && isAnimatedPng(buf));
  return { kind: 'stored', mime, ext, info, offer };
}

/**
 * Read and check a file for the library, making the web-sized copy that is stored instead when it is a HEIC photo,
 * a TIFF image or `webCopy` asks for one. `note` says when the original was kept although a copy was asked for.
 */
async function prepareImport(sourcePath: string, refuse: Refusal, opts: ImportOptions): Promise<PreparedFile & { note?: string }> {
  const ext = extname(sourcePath).toLowerCase();
  const photo = isPhotoToConvert(sourcePath);
  const copyOf = opts.webCopy && (MIME[ext] === 'image/jpeg' || MIME[ext] === 'image/png') ? MIME[ext] : null;
  // An ordinary file the author was not asked about is read and checked as before.
  if (!photo && !copyOf && !opts.fingerprint) return prepareFile(sourcePath, refuse);
  const stat = await fs.stat(sourcePath);
  if (stat.size > CONVERT_MAX_BYTES) throw new Error(`${basename(sourcePath)} is larger than 64 MB.`);
  const buf = await fs.readFile(sourcePath);
  countMediaRead(buf.length);
  return prepareRead(sourcePath, buf, refuse, opts);
}

/**
 * Check a file already read (`buf`, the content of the file `sourcePath` names) for the library, as prepareImport does
 * once it has read it: a HEIC photo or a TIFF image becomes its web-sized copy.
 */
async function prepareRead(
  sourcePath: string,
  buf: Buffer,
  refuse: Refusal,
  opts: ImportOptions
): Promise<PreparedFile & { note?: string }> {
  const ext = extname(sourcePath).toLowerCase();
  const photo = isPhotoToConvert(sourcePath);
  const copyOf = opts.webCopy && (MIME[ext] === 'image/jpeg' || MIME[ext] === 'image/png') ? MIME[ext] : null;
  if (opts.fingerprint && sha(buf) !== opts.fingerprint) throw refuse('it changed while it was being reviewed. Add it again.');
  if (!photo && !copyOf) {
    // The very bytes the fingerprint held to, never the file read again.
    if (isDesktopFont(sourcePath)) return prepareDesktopFontBytes(sourcePath, buf, refuse);
    if (!MIME[ext]) return prepareFile(sourcePath, refuse);
    if (buf.length > MAX_BYTES) throw new Error(`${basename(sourcePath)} is larger than 25 MB.`);
    return prepareBytes(sourcePath, buf, MIME[ext], ext, refuse);
  }
  const c = classify(sourcePath, buf, !!opts.decoder);
  if (c.kind === 'refuse') throw c.whole ? new Error(c.reason) : refuse(c.reason);
  let result: WebCopyResult;
  if (c.kind === 'heic') {
    try {
      result = await opts.decoder!.decode(buf, (tiff) =>
        mediaWorker.webCopy({ path: tiff }, WEB_EDGE, c.info ? c.info.width * c.info.height : undefined)
      );
    } catch {
      throw refuse(CONVERT_FAILED);
    }
    if (!result.ok) throw refuse(CONVERT_FAILED);
  } else if (c.kind === 'tiff') {
    // The bytes checked here are what is converted, never the file read again.
    result = await mediaWorker.webCopy({ data: buf, mime: 'image/tiff' }, WEB_EDGE, c.width * c.height);
    if (!result.ok) throw refuse(TIFF_FAILED);
  } else {
    // A .heic holding a JPEG or an AVIF, or a JPEG or PNG no copy can be made of, is stored as it is.
    const keep = (note?: string) =>
      buf.length > MAX_BYTES
        ? Promise.reject(
            note ? refuse(`${note[0].toLowerCase()}${note.slice(1)}`) : new Error(`${basename(sourcePath)} is larger than 25 MB.`)
          )
        : prepareBytes(sourcePath, buf, c.mime, c.ext, refuse).then((p) => ({
            ...p,
            ...(note ? { note: `${basename(sourcePath)} was added as it is: ${note}` } : {})
          }));
    if (photo) return keep();
    if (!c.offer) return keep('a web-sized copy of it can’t be made.');
    result = await mediaWorker.webCopy({ data: buf, mime: c.mime }, WEB_EDGE, c.info ? c.info.width * c.info.height : undefined);
    if (!result.ok) {
      if (result.unreadable) throw refuse(unusableReason('damaged', c.mime));
      return keep('a web-sized copy could not be made.');
    }
    const p = preparedCopy(sourcePath, cleanPhoto(buf)?.credits, result.copy);
    if (p.buf.length >= buf.length) return keep('a web-sized copy would be no smaller.');
    if (p.buf.length > MAX_BYTES) throw refuse('even a web-sized copy of it is larger than 25 MB.');
    return p;
  }
  const p = preparedCopy(sourcePath, c.kind === 'tiff' ? result.copy.credits : cleanPhoto(buf)?.credits, result.copy);
  if (p.buf.length > MAX_BYTES) throw refuse('even a web-sized copy of it is larger than 25 MB.');
  return p;
}

/** The format a web-sized copy takes: JPEG, PNG for see-through pixels, or either when that is not known yet. */
type CopyFormat = 'JPEG' | 'PNG' | 'JPEG or PNG';
const copyFormat = (clear: boolean | null): CopyFormat => (clear === null ? 'JPEG or PNG' : clear ? 'PNG' : 'JPEG');

/**
 * What importing a file would produce, for the author to confirm before anything is converted or written. Reads
 * no more than a file's name and size unless it is a HEIC photo, a TIFF image or a JPEG or PNG large enough to be
 * offered a web-sized copy; `opaque` asks the media worker whether a PNG with an alpha channel really has see-through pixels.
 * The rows the author is asked about carry a fingerprint of the content they describe.
 */
export async function reviewImportFile(
  sourcePath: string,
  opts: { converter: boolean; opaque: (buf: Buffer, mime: string) => Promise<boolean | null> }
): Promise<ImportReviewRow> {
  const name = basename(sourcePath);
  let stat;
  try {
    stat = await fs.stat(sourcePath);
  } catch {
    return { path: sourcePath, name, bytes: 0, action: 'import' };
  }
  const row: ImportReviewRow = { path: sourcePath, name, bytes: stat.size, action: 'import' };
  const photo = isPhotoToConvert(sourcePath);
  const mime = MIME[extname(sourcePath).toLowerCase()];
  const large = (mime === 'image/jpeg' || mime === 'image/png') && stat.size > LARGE_PHOTO_BYTES;
  if (!stat.isFile()) return row;
  // A plain image is read too, so a file that can't be added (a text file named .png, an empty .jpg, one over 25 MB)
  // is counted out here instead of in a count of files added.
  if (!photo && !large && !mime) return row;
  // Named as the format is, not as its extension is spelled: a .jpg file is a JPEG, like the rows that read it.
  const ext = extname(sourcePath).slice(1).toUpperCase();
  const label = photo ? (isTiff(sourcePath) ? 'TIFF' : 'HEIC') : ext === 'JPG' ? 'JPEG' : ext || 'Image';
  if (!photo && !large && stat.size > MAX_BYTES) return { ...row, action: 'refuse', format: label, reason: 'it is larger than 25 MB.' };
  if (stat.size > CONVERT_MAX_BYTES) return { ...row, action: 'refuse', format: label, reason: 'it is larger than 64 MB.' };
  const buf = await fs.readFile(sourcePath).catch(() => null);
  if (!buf) return row;
  countMediaRead(buf.length);
  // Everything the row says is about the bytes just read, which its fingerprint names.
  row.bytes = buf.length;
  const c = classify(sourcePath, buf, opts.converter);
  const fingerprint = sha(buf);
  // What the import would refuse, the review says now, with the same reason.
  const refused = (reason: string) => ({ ...row, action: 'refuse' as const, format: label, fingerprint, reason });
  if (c.kind === 'refuse') return refused(c.whole ? c.reason.replace(`${name} is`, 'it is') : c.reason);
  if (c.kind === 'heic') {
    const size = c.info ? webCopySize(c.info.width, c.info.height) : { width: 0, height: 0 };
    // A HEIC with an alpha plane may or may not have see-through pixels: only its copy will tell.
    const format = heifHasAlpha(buf) ? copyFormat(null) : copyFormat(false);
    return {
      ...row,
      action: 'convert',
      format: 'HEIC',
      fingerprint,
      ...(c.info ? { width: c.info.width, height: c.info.height } : {}),
      copy: { format, ...size }
    };
  }
  if (c.kind === 'tiff') {
    return {
      ...row,
      action: 'convert',
      format: 'TIFF',
      fingerprint,
      width: c.width,
      height: c.height,
      // As for a HEIC: whether its extra channel is see-through anywhere only the copy will tell.
      copy: { format: copyFormat(c.alpha ? null : false), ...webCopySize(c.width, c.height) }
    };
  }
  // An ordinary file that can be read is added as it is: only a large photo is offered a copy.
  if (photo || !large) return row;
  if (!c.offer || !c.info) return buf.length > MAX_BYTES ? refused('it is larger than 25 MB.') : row;
  Object.assign(row, { format: mime === 'image/png' ? 'PNG' : 'JPEG', width: c.info.width, height: c.info.height });
  // Only a PNG that may be see-through is decoded here, so its copy's format is the one the review shows.
  const clear = mime === 'image/png' && pngMayBeClear(buf) ? await opts.opaque(buf, mime).then((o) => (o === null ? null : !o)) : false;
  return {
    ...row,
    action: 'offer',
    fingerprint,
    copy: { format: copyFormat(clear), ...webCopySize(c.info.width, c.info.height) },
    ...(buf.length > MAX_BYTES ? { copyOnly: true } : {})
  };
}

/** Ask the media worker whether a picture is opaque throughout (for an import review). */
export const isOpaquePicture = (buf: Buffer, mime: string) => {
  const info = imageInfo(buf, mime);
  return mediaWorker.opaque(buf, mime, info ? info.width * info.height : undefined);
};

/**
 * The pixels the worker decodes to check a picture: every frame of a GIF or an animated WebP (whose frames are not
 * counted here, so it is given the worker to itself), the one frame of anything else.
 */
export function checkPixels(buf: Buffer, mime: string, info: { width: number; height: number }): number {
  const animatedWebp = mime === 'image/webp' && buf.toString('latin1', 12, 16) === 'VP8X' && (buf[20] & 0x02) !== 0;
  return mime === 'image/gif' || animatedWebp ? MEDIA_PIXEL_BUDGET : info.width * info.height;
}

/** Where a library file lives and what it is: the part of an asset record a new file replaces. */
export type StoredFile = Pick<
  AssetRecord,
  'file' | 'mime' | 'bytes' | 'hash' | 'width' | 'height' | 'variants' | 'originalName' | 'duration' | 'animated'
>;

/** A file to put in the project, made (checked, decoded, resized) before anything is written. */
interface PendingFile {
  rel: string;
  data: Buffer;
  /**
   * Whether the file there may be written over even when only missing files are written, asked just before it is: a
   * damaged copy being made again, or an original cut short.
   */
  replace?: (there: string) => Promise<boolean>;
}

/**
 * Runs the writes into the project only while they may still happen (the project is open and this app owns it),
 * and says whether they ran. The work that can take a while is done before, so a fence is held only briefly.
 */
export type WriteFence = (write: () => Promise<void>) => Promise<boolean>;
const unfenced: WriteFence = async (write) => {
  await write();
  return true;
};
const NOT_WRITTEN = 'the project was closed, or another app took it over, before it could be written';

const isFile = (path: string) =>
  fs.lstat(path).then(
    (s) => s.isFile(),
    () => false
  );

/**
 * Write prepared files into the project, never through a link that leads out of it. `onlyMissing` leaves a file
 * that is already there alone (one put back meanwhile), unless it is one to `replace` that is still damaged. Returns
 * the files written.
 */
async function writeFiles(projectDir: string, files: PendingFile[], onlyMissing = false): Promise<string[]> {
  const written: string[] = [];
  // Write the original and its copies in order inside the fence. Only the final folder flush is shared.
  await withSharedSync(projectDir, async (put) => {
    for (const f of files) {
      // Ask before staging and again before every attempt at the rename. Someone might have put a file back.
      const free = onlyMissing
        ? async () => {
            const at = safeJoin(projectDir, f.rel);
            return !(await isFile(at)) || !!(await f.replace?.(at));
          }
        : undefined;
      if (free && !(await free())) continue;
      if (await put(f.rel, f.data, free)) written.push(f.rel);
    }
  });
  return written;
}

/**
 * Write a planned import. A document's, a video's or a recording's name holds only eight characters of its hash, which another file can share:
 * when a different file already has the name (one kept for undo, say), or another library record claims it (its
 * file moved away for now), this one takes the next free numbered name, so a link never starts serving other bytes.
 * Pictures and fonts keep the name they were planned with. `library` is the records already in the project.
 */
async function writePlanned(projectDir: string, stored: StoredFile, files: PendingFile[], library: AssetRecord[] = []): Promise<void> {
  if (
    files.length === 1 &&
    (kindOfMime(stored.mime) === 'document' || kindOfMime(stored.mime) === 'video' || kindOfMime(stored.mime) === 'audio')
  ) {
    const data = files[0].data;
    const claimed = new Map(library.filter((a) => typeof a?.file === 'string').map((a) => [a.file, a.hash]));
    for (let n = 1; ; n++) {
      const rel = n === 1 ? stored.file : stored.file.replace(/-([a-f0-9]{8})(\.[a-z0-9]+)$/, `-${n}-$1$2`);
      const at = safeJoin(projectDir, rel);
      const other = claimed.has(rel) && claimed.get(rel) !== stored.hash;
      // A file of another size there is another file: only one of the same size is read to compare.
      const sized =
        !other &&
        (await fs.lstat(at).then(
          (st) => st.isFile() && st.size === data.length,
          () => false
        ));
      const there = sized ? await fs.readFile(at).catch(() => null) : null;
      // The same bytes are already in place: nothing to write.
      if (there?.equals(data)) {
        stored.file = rel;
        return;
      }
      if (
        !other &&
        !there &&
        !(await fs.lstat(at).then(
          () => true,
          () => false
        ))
      ) {
        stored.file = files[0].rel = rel;
        break;
      }
      if (n >= 50) throw new Error('every name for this file is taken in the assets folder');
    }
  }
  await writeFiles(projectDir, files);
}

/**
 * A checked file as the importer stores it in static/assets/: its record details, and the files to write, a
 * picture's responsive copies included. A picture the decoder cannot read is refused here.
 */
async function planStore(
  p: PreparedFile,
  refuse: Refusal,
  later = false
): Promise<{ stored: StoredFile; files: PendingFile[]; copiesPending?: true }> {
  const kind = kindOfMime(p.mime);
  if (kind === 'document' || kind === 'video' || kind === 'audio') {
    const file = `static/assets/${slugify(p.stem) || kind}-${p.hash.slice(0, 8)}${p.ext}`;
    return {
      stored: { file, mime: p.mime, bytes: p.buf.length, hash: p.hash, ...(p.duration !== undefined ? { duration: p.duration } : {}) },
      files: [{ rel: file, data: p.buf }]
    };
  }
  const isFont = kind === 'font';
  const info = isFont ? null : imageInfo(p.buf, p.mime);
  // Decoding allocates by pixel count, which a small file can inflate: very large pictures are not decoded at all
  // and keep only the original. A file the author chose is refused before this (refuseOverPixelLimit); one a sync or
  // a package brings is kept, for Project health to name, rather than hold up everything else it brings.
  const decodable = !!info && p.mime !== 'image/svg+xml' && !overPixelLimit(p.mime, info.width, info.height);
  // Copies made later are made of a picture that is first proved to decode, unless this app just made it.
  const pending = later && decodable && isCopyMime(p.mime);
  const pixels = info ? checkPixels(p.buf, p.mime, info) : 0;
  const { unreadable, variants } = !decodable
    ? { unreadable: false, variants: [] }
    : pending
      ? p.made
        ? { unreadable: false, variants: [] }
        : await mediaWorker.check(p.buf, p.mime, pixels)
      : await mediaWorker.inspect(p.buf, p.mime, info.width, pixels);
  if (unreadable) throw refuse(unusableReason('damaged', p.mime));
  const base = slugify(p.stem) || (isFont ? 'font' : 'image');
  const stem = `static/assets/${base}-${p.hash.slice(0, 8)}`;
  const file = `${stem}${p.ext === '.jpeg' ? '.jpg' : p.ext}`;
  const files: PendingFile[] = [{ rel: file, data: p.buf }];
  const copies: Array<{ width: number; file: string }> = [];
  for (const v of variants) {
    const copy = `${stem}-${v.width}w.${COPY_EXTENSIONS[v.mime]}`;
    files.push({ rel: copy, data: v.data });
    copies.push({ width: v.width, file: copy });
  }
  return {
    stored: {
      file,
      mime: p.mime,
      bytes: p.buf.length,
      hash: p.hash,
      ...(info ? { width: info.width, height: info.height } : {}),
      ...(copies.length ? { variants: copies } : {}),
      ...(!isFont && isAnimatedImage(p.buf, p.mime) ? { animated: true as const } : {})
    },
    files,
    ...(pending ? { copiesPending: true as const } : {})
  };
}

/** A library file's responsive copy at `width` in `mime`, as the importer names it: beside the file, by its width. */
const copyFile = (file: string, width: number, mime: CopyMime) => `${file.replace(/\.[a-z0-9]+$/, '')}-${width}w.${COPY_EXTENSIONS[mime]}`;

/**
 * Make the responsive copies of a library image that was added before them (copiesPending, #979), from its file in the
 * project: read, held to the content the record names, its copies made as an import makes them (the same set, sizes and
 * bytes) and written while `fence` allows, leaving any already there alone. Returns the copies, for the session to give
 * the record (ProjectSession.fillCopies); none when the worker could make none, as an import stores a picture then;
 * null when they can't be made from what is in the project (its file is missing or is not the picture recorded, or the
 * project was closed). Rejects when a copy cannot be written.
 */
export async function makePendingCopies(
  projectDir: string,
  record: AssetRecord,
  fence: WriteFence
): Promise<Array<{ width: number; file: string }> | null> {
  if (record.kind !== 'image' || !LIBRARY_FILE.test(record.file)) return null;
  const at = safeJoin(projectDir, record.file);
  const buf = (await isFile(at)) ? await readRegularFile(at, CONVERT_MAX_BYTES).catch(() => null) : null;
  if (!buf || sha(buf) !== record.hash) return null;
  const info = imageInfo(buf, record.mime);
  if (!info || !isCopyMime(record.mime) || info.width * info.height > MAX_VARIANT_PIXELS) return [];
  const made = await mediaWorker.variants(buf, record.mime, info.width, undefined, checkPixels(buf, record.mime, info));
  const files: PendingFile[] = made.map((v) => ({ rel: copyFile(record.file, v.width, v.mime), data: v.data }));
  // A copy already there (written before the app stopped, or put back) is left as it is, as restoring copies leaves it.
  if (files.length && !(await fence(async () => void (await writeFiles(projectDir, files, true))))) return null;
  return made.map((v, i) => ({ width: v.width, file: files[i].rel }));
}

/** The name a file had where it was read from, extension included, as its asset record keeps it. */
export const originalNameOf = (sourcePath: string) => basename(sourcePath).slice(0, 255);

/**
 * `fence` holds the writes while the project may be written to; the starter's own pictures need none. A HEIC
 * photo, or a JPEG or PNG with `opts.webCopy`, is stored as its web-sized copy; `note` says when the original was
 * kept instead. The source file is only read.
 */
export async function importAsset(
  projectDir: string,
  sourcePath: string,
  existing: AssetRecord[],
  fence: WriteFence = unfenced,
  opts: ImportOptions = {}
): Promise<{
  record: AssetRecord;
  existing: boolean;
  restored?: true;
  font?: AssetRecord['font'];
  note?: string;
  files?: ReadonlyArray<{ rel: string; data: Buffer }>;
}> {
  const refuse = refusal(sourcePath, 'was not imported');
  const { note, ...p } = await prepareImport(sourcePath, refuse, opts);
  const noted = note ? { note } : {};
  const dup = sameFile(existing, p);
  if (dup) return { ...(await keptDuplicate(projectDir, dup, p, fence)), ...noted };
  return { ...(await storePrepared(projectDir, sourcePath, p, existing, fence, opts, refuse)), ...noted };
}

/**
 * The library record already holding an imported file's bytes, as the import returns it. A font whose file has left
 * the project folder gets it back from these very bytes (#1425, `restored`): its record, its details and the styles
 * using its family stay as they are. A font imported before metadata was recorded gets it now (`font`).
 */
async function keptDuplicate(
  projectDir: string,
  dup: AssetRecord,
  p: PreparedFile,
  fence: WriteFence,
  restoring?: Promise<boolean>
): Promise<{ record: AssetRecord; existing: true; restored?: true; font?: AssetRecord['font'] }> {
  const restored = dup.kind === 'font' && (await (restoring ?? restoreFontFile(projectDir, dup, p.buf, fence)));
  return {
    record: dup,
    existing: true,
    ...(restored ? { restored: true as const } : {}),
    ...(p.font && !dup.font ? { font: p.font } : {})
  };
}

/**
 * Put a library font's file back where its record names it, from `buf`, which must be that very file (its recorded
 * content). Only a missing file is written, while `fence` allows; a file already there is left alone. True when the
 * file was written.
 */
export async function restoreFontFile(
  projectDir: string,
  record: AssetRecord,
  buf: Buffer,
  fence: WriteFence = unfenced
): Promise<boolean> {
  const name = record.name.trim() || 'This font';
  if (typeof record.file !== 'string' || !FONT_FILE_RE.test(record.file))
    throw new Error(
      `${name} has a file name SiteOrigin Studio did not give it, so its file cannot be put back. Add the font again as a font of its own.`
    );
  if (sha(buf) !== record.hash) throw new Error(`That file is not the one ${name} was made from.`);
  if (await isFile(safeJoin(projectDir, record.file))) return false;
  let written: string[] = [];
  if (!(await fence(async () => void (written = await writeFiles(projectDir, [{ rel: record.file, data: buf }], true)))))
    throw new Error(`${name} was not restored because ${NOT_WRITTEN}.`);
  return written.length > 0;
}

/** The library record already holding a prepared file's bytes. The same bytes under another format's name (a .txt and a .csv) are a file of their own. */
const sameFile = (library: AssetRecord[], p: PreparedFile) => library.find((a) => a.hash === p.hash && a.mime === p.mime);

/**
 * Refuse a picture the author chose that no copy can be made of: stored, it would be sent whole to every visitor,
 * however small its file (#1444).
 */
function refuseOverPixelLimit(p: PreparedFile, refuse: Refusal): void {
  const info = kindOfMime(p.mime) === 'image' ? imageInfo(p.buf, p.mime) : null;
  if (info && overPixelLimit(p.mime, info.width, info.height)) throw refuse(TOO_MANY_PIXELS);
}

/** Store a prepared file the library does not have yet: its copies made, its files written while `fence` allows. */
/**
 * Refuse `files` (a picture's own, then its copies) when one is another picture's: a picture is named by the first of its
 * hash alone. Where its own file is already there, so are its copies, which may have been made by another version.
 */
async function refuseOthersFiles(
  projectDir: string,
  hash: string,
  files: PendingFile[],
  library: AssetRecord[],
  refuse: Refusal
): Promise<void> {
  const taken = () => refuse('it would take the place of another image.');
  const claimed = new Set(
    library
      .filter((a) => a.hash !== hash)
      .flatMap((a) => [a.file, ...(Array.isArray(a.variants) ? a.variants : []).map((v) => v?.file)])
      .filter((f) => typeof f === 'string')
  );
  if (files.some((f) => claimed.has(f.rel))) throw taken();
  for (const [n, f] of files.entries()) {
    const at = safeJoin(projectDir, f.rel);
    if (
      !(await fs.lstat(at).then(
        () => true,
        (e: NodeJS.ErrnoException) => e.code !== 'ENOENT'
      ))
    )
      continue;
    // Anything there that cannot be read as this picture is another's: a link, a pipe, a larger file.
    const there = await readRegularFile(at, f.data.length).catch(() => null);
    if (!there?.equals(f.data)) throw taken();
    if (n === 0) return;
  }
}

async function storePrepared(
  projectDir: string,
  sourcePath: string,
  p: PreparedFile,
  existing: AssetRecord[],
  fence: WriteFence,
  opts: ImportOptions,
  refuse: Refusal
): Promise<{ record: AssetRecord; existing: false; files?: ReadonlyArray<{ rel: string; data: Buffer }> }> {
  const kind = kindOfMime(p.mime);
  refuseOverPixelLimit(p, refuse);
  const { stored, files, copiesPending } = await planStore(p, refuse, !!opts.copiesLater);
  const write = async () => {
    if (opts.keepOthers) {
      await refuseOthersFiles(projectDir, stored.hash, files, existing, refuse);
      opts.keepOthers.wanted();
    }
    await writePlanned(projectDir, stored, files, existing);
  };
  if (!(await fence(write))) throw refuse(`${NOT_WRITTEN}.`);
  const record: AssetRecord = {
    id: newId('a'),
    name: kind === 'font' ? fontName(p.font!) : nameFromStem(p.stem, kind),
    file: stored.file,
    mime: stored.mime,
    bytes: stored.bytes,
    hash: stored.hash,
    kind,
    originalName: originalNameOf(sourcePath),
    createdAt: opts.createdAt ?? new Date().toISOString(),
    ...(stored.width !== undefined ? { width: stored.width, height: stored.height } : {}),
    ...(stored.variants ? { variants: stored.variants } : {}),
    ...(stored.duration !== undefined ? { duration: stored.duration } : {}),
    ...(stored.animated ? { animated: stored.animated } : {}),
    ...(copiesPending ? { copiesPending } : {}),
    ...(p.font ? { font: p.font } : {})
  };
  // The files as written, the picture's copies included, for a caller that keeps them (starter-samples.ts).
  return { record, existing: false, ...(opts.keepFiles ? { files } : {}) };
}

/** One file of a batch, as importAsset returns it, or why it was not imported. */
export type BatchOutcome = Awaited<ReturnType<typeof importAsset>> | { error: Error };

/**
 * Import `files` as importAsset imports each, up to `parallel` at a time (as many pictures as the media worker makes at
 * once), with each file's outcome in its place. Which file stores a picture is settled in the files' order: before
 * storing, a file waits until every file before it has been read and prepared, so the same picture given twice is one
 * asset, stored by the first file that could store it, exactly as when the files are imported one after another.
 * `known` is the library before the batch and gains each record stored. `go` is asked before each file starts; once it
 * says no, no more start, and the files not started have no outcome.
 */
export async function importAssetBatch(
  projectDir: string,
  files: ReadonlyArray<{ path: string; opts: ImportOptions }>,
  known: AssetRecord[],
  fence: WriteFence,
  batch: { parallel: number; go: () => boolean; repair?: (record: AssetRecord) => WriteFence }
): Promise<Array<BatchOutcome | undefined>> {
  const out: Array<BatchOutcome | undefined> = new Array(files.length);
  // The families each legacy-named font may join, settled once every file is in (joinFontFamilies).
  const joins: Array<string[] | undefined> = new Array(files.length);
  // The fonts whose missing file a file of this batch is putting back, by record: the same font given twice writes once.
  const repairs = new Map<string, Promise<boolean>>();
  // Each picture's store so far, by content: the record a later file with the same bytes takes (null when it failed).
  const stores = new Map<string, Promise<AssetRecord | null>>();
  // Settled once the file started last has claimed its picture (or failed before it could), so claims go in order.
  let turn: Promise<void> = Promise.resolve();
  let next = 0;
  let stopped = false;
  const one = async (i: number, after: Promise<void>, claimed: () => void): Promise<BatchOutcome> => {
    const { path, opts } = files[i];
    const refuse = refusal(path, 'was not imported');
    let prepared: Awaited<ReturnType<typeof prepareImport>>;
    try {
      prepared = await prepareImport(path, refuse, opts);
    } catch (e) {
      await after;
      claimed();
      return { error: e as Error };
    }
    await after;
    const { note, ...p } = prepared;
    const noted = note ? { note } : {};
    joins[i] = p.fontJoins;
    const dup = sameFile(known, p);
    if (dup) {
      claimed();
      let restoring: Promise<boolean> | undefined;
      if (dup.kind === 'font') {
        restoring = repairs.get(dup.id) ?? restoreFontFile(projectDir, dup, p.buf, batch.repair?.(dup) ?? fence);
        repairs.set(dup.id, restoring);
      }
      return keptDuplicate(projectDir, dup, p, fence, restoring).then(
        (r) => ({ ...r, ...noted }),
        (e: unknown) => ({ error: e as Error })
      );
    }
    // A file before this one with the same bytes is storing them: its record is this one's too, unless it failed.
    const key = `${p.hash}\0${p.mime}`;
    const earlier = stores.get(key) ?? Promise.resolve(null);
    const mine = earlier.then((record): Promise<BatchOutcome> | BatchOutcome =>
      record
        ? { record, existing: true, ...noted }
        : storePrepared(projectDir, path, p, known, fence, opts, refuse).then((r) => (known.push(r.record), { ...r, ...noted }))
    );
    stores.set(
      key,
      mine.then(
        (r) => ('record' in r ? r.record : null),
        () => null
      )
    );
    claimed();
    return mine.catch((e: unknown) => ({ error: e as Error }));
  };
  const lane = async () => {
    while (!stopped && next < files.length) {
      if (!batch.go()) {
        stopped = true;
        break;
      }
      const i = next++;
      const after = turn;
      let claimed!: () => void;
      turn = new Promise<void>((resolve) => (claimed = resolve));
      const end = perf.span('import.file', { i });
      out[i] = await one(i, after, claimed);
      end();
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(batch.parallel, files.length)) }, lane));
  joinFontFamilies(out, joins, known);
  return out;
}

/**
 * Move each font a batch adds under a legacy family name ("IBM Plex Mono Medium") into the family it is a weight or
 * style of ("IBM Plex Mono"), when the library or the batch has that family (#1469). The fonts are not in the
 * project yet, so their records are settled here, before they land; the files' order never matters. A font with
 * no such family keeps its own name: "Arial Black" imported alone is a family.
 */
function joinFontFamilies(out: Array<BatchOutcome | undefined>, joins: Array<string[] | undefined>, known: AssetRecord[]): void {
  // The family each font of the library and the batch has, by its lowercase name (CSS ignores case); a library record
  // given its details by this batch counts with them.
  const backfilled = new Map<string, NonNullable<AssetRecord['font']>>();
  for (const o of out) if (o && !('error' in o) && o.existing && o.font) backfilled.set(o.record.id, o.font);
  const faces = known
    .map((a) => (a.kind === 'font' ? (a.font ?? backfilled.get(a.id)) : undefined))
    .filter((f): f is NonNullable<AssetRecord['font']> => typeof f?.family === 'string');
  const moves: Array<{ face: NonNullable<AssetRecord['font']>; record?: AssetRecord; to: string }> = [];
  const has = (f: string) => faces.some((face) => face.family.toLowerCase() === f.toLowerCase());
  out.forEach((o, i) => {
    if (!o || 'error' in o || !joins[i]) return;
    const to = joins[i]!.find(has);
    if (!to) return;
    // A new record, or the details an old record without them is given.
    if (!o.existing && o.record.font) moves.push({ face: o.record.font, record: o.record, to });
    else if (o.font) moves.push({ face: o.font, to });
  });
  // A family every face of which moves on is no family to join: follow it to where its faces go ("X Medium Bold"
  // into "X Medium" into "X"). Settled against the families as they were, so the files' order never matters.
  const moving = new Set(moves.map((m) => m.face));
  const stays = new Set(faces.filter((f) => !moving.has(f)).map((f) => f.family.toLowerCase()));
  // Only a family whose faces all go to one place leads anywhere; one whose faces part ways stays where it is named.
  const onward = new Map<string, string | null>();
  for (const m of moves) {
    const from = m.face.family.toLowerCase();
    const was = onward.get(from);
    onward.set(from, was === undefined || was?.toLowerCase() === m.to.toLowerCase() ? m.to : null);
  }
  const named = new Map(
    faces
      .filter((f) => !moving.has(f))
      .reverse()
      .map((f) => [f.family.toLowerCase(), f.family])
  );
  for (const m of moves) {
    let to = m.to;
    for (let hops = 0; !stays.has(to.toLowerCase()) && onward.get(to.toLowerCase()) && hops < moves.length; hops++)
      to = onward.get(to.toLowerCase())!;
    m.to = named.get(to.toLowerCase()) ?? to;
  }
  for (const m of moves) {
    // Named as the library already names the family.
    m.face.family = m.to;
    if (m.record) m.record.name = fontName(m.face);
  }
}

/**
 * Store an image a component package carries, as the library stores a file it imports: checked, resized copies made,
 * and written only while `fence` allows. The same picture already in the library is that record. An SVG is stored
 * only when it is already as the library would rebuild it: one the rebuild would change holds something (a script, an
 * event handler, a remote file) that no site image may, and is refused rather than quietly changed.
 */
export async function importPackageImage(
  projectDir: string,
  image: { name: string; mime: string; ext: string; bytes: Buffer },
  existing: AssetRecord[],
  fence: WriteFence = unfenced,
  createdAt = new Date().toISOString()
): Promise<{ record: AssetRecord; existing: boolean }> {
  const shown = `${image.name.trim().slice(0, 80) || 'Image'}${image.ext}`;
  const refuse = refusal(shown, 'was not imported');
  if (!image.mime.startsWith('image/') || !MIME[image.ext] || MIME[image.ext] !== image.mime)
    throw refuse('it is not a picture the library takes.');
  if (image.bytes.length > MAX_BYTES) throw new Error(`${shown} is larger than 25 MB.`);
  const p = await prepareBytes(shown, image.bytes, image.mime, image.ext, refuse);
  if (image.mime === 'image/svg+xml' && !p.buf.equals(image.bytes))
    throw refuse('it holds scripts, links or other content a site’s images may not have.');
  return storePicture(projectDir, p, image.name, existing, fence, refuse, createdAt);
}

/**
 * Store a HEIC photo or a TIFF image held in memory (a picture an imported post shows, #5603) as the library adds the
 * file `fileName`: as the web-sized copy it makes of it, `decoder` decoding a HEIC photo (without one, that is refused
 * with a way forward), and kept as importPackageImage keeps a picture. A .heic file that holds a JPEG or an AVIF is
 * stored as that picture.
 */
export async function importPhotoBytes(
  projectDir: string,
  fileName: string,
  bytes: Buffer,
  existing: AssetRecord[],
  fence: WriteFence = unfenced,
  opts: { decoder?: PhotoDecoder | null; createdAt?: string } = {}
): Promise<{ record: AssetRecord; existing: boolean }> {
  const refuse = refusal(fileName, 'was not imported');
  if (!isPhotoToConvert(fileName)) throw refuse('it is not a picture the library takes.');
  const p = await prepareRead(fileName, bytes, refuse, { decoder: opts.decoder ?? null });
  return storePicture(projectDir, p, p.stem, existing, fence, refuse, opts.createdAt);
}

/**
 * Store a picture checked for the library (`p`), named `name`: its copies made, and written only while `fence` allows.
 * The same picture already in the library is that record, and nothing is written over a file that is another's.
 */
async function storePicture(
  projectDir: string,
  p: PreparedFile,
  name: string,
  existing: AssetRecord[],
  fence: WriteFence,
  refuse: Refusal,
  createdAt = new Date().toISOString()
): Promise<{ record: AssetRecord; existing: boolean }> {
  // The same picture already in the library is that record, while its file is still the picture. One whose file has
  // gone gets a record of its own; one whose file now holds something else is left alone, never written over.
  let changed: AssetRecord | undefined;
  for (const dup of existing.filter((a) => a.hash === p.hash && a.mime === p.mime)) {
    const at = safeJoin(projectDir, dup.file);
    const there = await fs.lstat(at).then(
      (st) => (st.isFile() ? readRegularFile(at, MAX_BYTES).catch(() => null) : null),
      () => 'missing' as const
    );
    if (Buffer.isBuffer(there) && sha(there) === dup.hash) return { record: dup, existing: true };
    if (there !== 'missing') changed ??= dup;
  }
  if (changed)
    throw refuse(
      `the library's own copy of it (“${changed.name}”) has changed in the project folder. Locate it in Assets, then import again.`
    );
  const { stored, files } = await planStore(p, refuse);
  // A file already at a planned name is never replaced: the same bytes (left by an import that was then refused) are
  // used as they are, and anything else is someone else's file.
  const pending: PendingFile[] = [];
  for (const f of files) {
    const at = safeJoin(projectDir, f.rel);
    const there = await fs.lstat(at).then(
      () => readRegularFile(at, Math.max(f.data.length, 1)).catch(() => null),
      () => 'missing' as const
    );
    if (there === 'missing') pending.push(f);
    else if (!Buffer.isBuffer(there) || !there.equals(f.data))
      throw refuse(`a different file already has its name (${f.rel.split('/').pop()}) in the project folder.`);
  }
  if (!(await fence(() => writePlanned(projectDir, stored, pending, existing)))) throw refuse(`${NOT_WRITTEN}.`);
  const record: AssetRecord = {
    id: newId('a'),
    name: name.trim().slice(0, 200) || 'Image',
    file: stored.file,
    mime: stored.mime,
    bytes: stored.bytes,
    hash: stored.hash,
    kind: 'image',
    createdAt,
    ...(stored.width !== undefined ? { width: stored.width, height: stored.height } : {}),
    ...(stored.variants ? { variants: stored.variants } : {}),
    ...(stored.animated ? { animated: stored.animated } : {})
  };
  return { record, existing: false };
}

/**
 * Import a picture held in memory (one the assistant downloaded, #3272) as importAsset imports the file `fileName`:
 * checked, an SVG rebuilt without what no site image may have, its copies made, and written only while `fence` allows and
 * over no other image's files. `wanted` throws when it is no longer to land, as it is about to be written.
 * The same picture already in the library is that record, given its file back when it left the project folder.
 */
export async function importImageBytes(
  projectDir: string,
  fileName: string,
  bytes: Buffer,
  existing: AssetRecord[],
  fence: WriteFence = unfenced,
  wanted: () => void = () => undefined
): Promise<{ record: AssetRecord; existing: boolean; restored?: true }> {
  if (!pictureMime(extname(fileName).toLowerCase())) throw refusal(fileName, 'was not imported')('it is not a picture the library takes.');
  return importFileBytes(projectDir, fileName, bytes, existing, fence, wanted);
}

/** The kind of library file a name's extension says it is, for a file held in memory: never a font. */
export function libraryFileKind(fileName: string): Exclude<AssetKind, 'font'> | null {
  const ext = extname(fileName).toLowerCase();
  if (pictureMime(ext)) return 'image';
  const kind = MIME[ext] ? kindOfMime(MIME[ext]) : null;
  return kind === 'document' || kind === 'video' || kind === 'audio' ? kind : null;
}

/**
 * Import a file held in memory as importAsset imports the file `fileName`: a picture as importImageBytes says, and a
 * document, video or recording (an imported post's, #3876) checked to be what its name says, copied as it is. Written
 * only while `fence` allows and over no other file's; `createdAt` dates a new record.
 */
export async function importFileBytes(
  projectDir: string,
  fileName: string,
  bytes: Buffer,
  existing: AssetRecord[],
  fence: WriteFence = unfenced,
  wanted: () => void = () => undefined,
  createdAt?: string
): Promise<{ record: AssetRecord; existing: boolean; restored?: true }> {
  const refuse = refusal(fileName, 'was not imported');
  const ext = extname(fileName).toLowerCase();
  if (!libraryFileKind(fileName)) throw refuse('it is not a kind of file the library takes.');
  const mime = MIME[ext];
  if (bytes.length > MAX_BYTES) throw new Error(`${fileName} is larger than 25 MB.`);
  const p = await prepareBytes(fileName, bytes, mime, ext, refuse);
  const dup = sameFile(existing, p);
  if (!dup)
    return storePrepared(projectDir, fileName, p, existing, fence, { keepOthers: { wanted }, ...(createdAt ? { createdAt } : {}) }, refuse);
  if (await isFile(safeJoin(projectDir, dup.file))) return { record: dup, existing: true };
  const { written } = await restoreAssetFiles(projectDir, dup, p.buf, fence);
  if (!written.includes(dup.file)) throw refuse(`${NOT_WRITTEN}.`);
  return { record: dup, existing: true, restored: true };
}

/** A file the importer named, inside static/assets/: the only kind a library image, document, video or recording may be restored to. */
const LIBRARY_FILE = new RegExp(
  `^static/assets/[a-z0-9][a-z0-9-]*\\.(jpg|png|webp|gif|avif|svg|${[...DOCUMENT_EXTENSIONS, ...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS].join('|')})$`
);

/**
 * Put back what a library image is missing in the project folder: its original, from `original` when that is
 * the same picture, and the copies it lists, made again from the original at their recorded widths, formats (their
 * names' extensions) and names. Only the copies that are missing or damaged are made. Files already there are left
 * alone, even ones put back while the copies were being made, but for a damaged copy, which the new one replaces, and
 * an original cut short (#6386), which `original` completes: it holds nothing `original` does not. Any other file in
 * the original's place may be the author's, so it stays, and the author is told how to keep or replace it.
 * Returns the files written and the copies that could not be made.
 */
export async function restoreAssetFiles(
  projectDir: string,
  record: AssetRecord,
  original?: Buffer,
  fence: WriteFence = unfenced
): Promise<{ written: string[]; failed: string[] }> {
  // A document's, a video's or a recording's file is the whole of it: it has no copies to make again.
  const document = record.kind === 'document' || record.kind === 'video' || record.kind === 'audio';
  const noun = record.kind === 'video' ? 'video' : record.kind === 'audio' ? 'recording' : 'document';
  const name = record.name.trim() || (document ? `This ${noun}` : 'This image');
  if (!LIBRARY_FILE.test(record.file))
    throw new Error(
      `${name} has a file name SiteOrigin Studio did not give it, so it cannot be restored. Choose another ${document ? 'file' : 'image'} instead.`
    );
  const at = safeJoin(projectDir, record.file);
  const files: PendingFile[] = [];
  const failed: string[] = [];
  // Copies of a different picture would show the wrong image at smaller sizes, whichever file they are made from.
  const mismatch = () =>
    new Error(
      document
        ? `The file of ${name} in the project folder is not the one the library recorded. Give the ${noun} its file again in Assets.`
        : `The original file of ${name} is not the picture the library recorded, so its copies were not made again. Locate the original, or choose another image.`
    );
  const inPlace = (there?: Buffer) =>
    new Error(
      `${basename(record.file)} in the project folder is not the picture the library recorded for ${name}, so it was left as it is. ${there && imageProblem(there, record.mime) ? '' : 'To keep it, choose that file with Replace file. '}To bring the original back, move it out of the project folder, then locate the original again.`
    );
  const onDisk = (await isFile(at)) ? await fs.readFile(at).catch(() => undefined) : undefined;
  const located = original && sha(original) === record.hash ? original : undefined;
  // Cut short (or emptied), the file there holds only the start of the one located.
  const cutShort = (there: Buffer) => !!located && there.length < located.length && located.subarray(0, there.length).equals(there);
  const complete = !!onDisk && sha(onDisk) !== record.hash && cutShort(onDisk);
  if (onDisk && !complete && sha(onDisk) !== record.hash) throw located && !document ? inPlace(onDisk) : mismatch();
  const buf = complete ? located : (onDisk ?? original);
  if (!buf) throw new Error(`The original file of ${name} is missing. Locate it first.`);
  if (sha(buf) !== record.hash) throw mismatch();
  if (!onDisk) files.push({ rel: record.file, data: buf });
  else if (complete) files.push({ rel: record.file, data: buf, replace: async (there) => fs.readFile(there).then(cutShort, () => false) });
  const missing: Array<{ width: number; file: string; mime: CopyMime; replace?: PendingFile['replace'] }> = [];
  for (const v of record.variants ?? []) {
    const mime = copyMime(v.file);
    if (!LIBRARY_FILE.test(v.file)) {
      failed.push(v.file);
      continue;
    }
    const there = safeJoin(projectDir, v.file);
    // A copy that is there but damaged (#1459) is made again in its place; a whole one is left as it is.
    const present = await isFile(there);
    const damaged = present && (await damagedCopy(there));
    if (present && !damaged) continue;
    // A copy in a format no copy is made in cannot be made again.
    if (!mime) failed.push(v.file);
    else missing.push({ ...v, mime, ...(damaged ? { replace: damagedCopy } : {}) });
  }
  if (missing.length) {
    const info = imageInfo(buf, record.mime);
    const made =
      info && info.width * info.height <= MAX_VARIANT_PIXELS
        ? await mediaWorker.variants(
            buf,
            record.mime,
            info.width,
            missing.map((v) => ({ width: v.width, mime: v.mime })),
            info.width * info.height
          )
        : [];
    for (const v of missing) {
      // By width and format: copies of one width in two formats are two different files.
      const copy = made.find((c) => c.width === v.width && c.mime === v.mime);
      if (copy) files.push({ rel: v.file, data: copy.data, ...(v.replace ? { replace: v.replace } : {}) });
      else failed.push(v.file);
    }
  }
  const out = { written: [] as string[], failed };
  if (files.length && !(await fence(async () => void (out.written = await writeFiles(projectDir, files, true)))))
    throw new Error(`${name} was not restored because ${NOT_WRITTEN}.`);
  // Another file took its place while the copies were being made: it is left there, as one found at first is.
  if ((complete || !onDisk) && !out.written.includes(record.file) && sha(await fs.readFile(at)) !== record.hash)
    throw document ? mismatch() : inPlace();
  return out;
}

/**
 * The file an author located for a library image whose original is missing. The same picture goes back where the
 * library expects it, with its copies, and nothing else changes. A different picture is stored as an import would
 * store it, and what the image record should now say is returned for asset.relink. A document takes any document, a
 * recording any recording, and a font only its very file.
 */
export async function locateAssetFile(
  projectDir: string,
  record: AssetRecord,
  sourcePath: string,
  fence: WriteFence = unfenced,
  library: AssetRecord[] = []
): Promise<{ same: true; written: string[]; failed: string[] } | { same: false; stored: StoredFile }> {
  const refuse = refusal(sourcePath, "can't be used");
  // A font is put back only from its very file: another file is another face, which Add fonts adds as one of its own.
  if (record.kind === 'font') {
    if (!isAssetOfKind(sourcePath, 'font'))
      throw refuse('it is not a font. Choose the WOFF2, WOFF, TTF or OTF file the font was added from.');
    const p = await prepareFile(sourcePath, refuse);
    if (p.hash !== record.hash || p.mime !== record.mime)
      throw refuse(
        `it is not the file of ${record.name.trim() || 'this font'}. Choose the file the font was added from, or add this one with Add fonts.`
      );
    return { same: true, written: (await restoreFontFile(projectDir, record, p.buf, fence)) ? [record.file] : [], failed: [] };
  }
  const document = record.kind === 'document' || record.kind === 'video' || record.kind === 'audio';
  if (record.kind === 'document' && !isAssetOfKind(sourcePath, 'document'))
    throw refuse('it is not a document. Choose a PDF, Word, Excel, PowerPoint, OpenDocument, text, CSV or ZIP file.');
  if (record.kind === 'video' && !isAssetOfKind(sourcePath, 'video')) throw refuse('it is not a video. Choose an MP4 or WebM file.');
  if (record.kind === 'audio' && !isAssetOfKind(sourcePath, 'audio'))
    throw refuse('it is not a recording. Choose an MP3, M4A, Ogg, Opus or WAV file.');
  if (!document && isTiff(sourcePath))
    throw refuse(
      'it is a TIFF image, which browsers can’t show. Add it to Assets with Add images, which converts it, then use Replace everywhere.'
    );
  if (!document && isPhotoToConvert(sourcePath))
    throw refuse(
      'it is a HEIC photo, which browsers can’t show. Add it to Assets with Add images, which makes a JPEG copy, then use Replace everywhere.'
    );
  if (!document && !isAssetOfKind(sourcePath, 'image'))
    throw refuse('it is not an image. Choose a JPEG, PNG, WebP, GIF, AVIF or SVG file.');
  const p = await prepareFile(sourcePath, refuse);
  if (p.hash === record.hash && p.mime === record.mime)
    return { same: true, ...(await restoreAssetFiles(projectDir, record, p.buf, fence)) };
  refuseOverPixelLimit(p, refuse);
  // The image's own file, changed outside the app and chosen to be kept (#6386), goes by the names the image had, not
  // by the hash its file name carries.
  const real = (path: string) => fs.realpath(path).catch(() => null);
  const own =
    record.kind === 'image' && LIBRARY_FILE.test(record.file) && (await real(sourcePath)) === (await real(join(projectDir, record.file)));
  const { stored, files } = await planStore(own ? { ...p, stem: p.stem.replace(/-[a-f0-9]{8}$/, '') } : p, refuse);
  const write = async () => {
    // Never over a picture another image has there, or one changed since outside the app.
    if (!document) await refuseOthersFiles(projectDir, stored.hash, files, library, refuse);
    await writePlanned(projectDir, stored, files, library);
  };
  if (!(await fence(write))) throw refuse(`${NOT_WRITTEN}.`);
  return { same: false, stored: { ...stored, originalName: own ? record.originalName : originalNameOf(sourcePath) } };
}

/**
 * A web-sized copy is worth making only when it is at most this share of the original's bytes. A copy that saves
 * less, such as the app's own web-sized copy made again (which can save a quarter on a sharp-edged picture), would
 * mostly lose detail.
 */
export const LIGHTER_SHARE = 2 / 3;
const worthwhile = (copy: Buffer, originalBytes: number) => copy.length <= originalBytes * LIGHTER_SHARE;

/**
 * Plans measured or being measured, by the original's content: opening the same picture again, or going back to it
 * before its answer came, never encodes it again. Only answers already in are let go to keep the map small: one
 * still queued is never asked for a second time.
 */
const measured = new Map<string, { plan: Promise<WebCopyPlan>; done: boolean }>();
const MEASURED_MAX = 32;

/**
 * What a web-sized copy of a library image (its original's bytes) would be, found by making it and weighing it as it
 * would be stored. A copy that could not be made this time is not remembered, so it is tried again next time.
 */
export async function libraryWebCopyPlan(
  record: AssetRecord,
  buf: Buffer,
  read?: { hash: string; credits: PhotoCredits | undefined }
): Promise<WebCopyPlan> {
  if (record.kind !== 'image' || (record.mime !== 'image/jpeg' && record.mime !== 'image/png')) return null;
  if (record.mime === 'image/png' && isAnimatedPng(buf)) return null;
  const info = imageInfo(buf, record.mime);
  if (!info || imageProblem(buf, record.mime) || info.width * info.height > MAX_VARIANT_PIXELS) return null;
  // `read` is what the caller already found in these very bytes: their SHA-256 and credits.
  const key = `${read?.hash ?? sha(buf)}:${record.mime}`;
  const known = measured.get(key);
  if (known) return known.plan;
  const entry = { plan: measureWebCopy(record, buf, read).catch(() => null), done: false };
  measured.set(key, entry);
  trimMeasured();
  void entry.plan.then((p) => {
    entry.done = true;
    if (p === null && measured.get(key) === entry) measured.delete(key);
    trimMeasured();
  });
  return entry.plan;
}

/**
 * The plan measured (or being measured) for a library image whose bytes hash to `hash`, without its bytes; undefined
 * when there is none. Only bytes that passed libraryWebCopyPlan's checks under the record's type have one, so it is
 * the answer libraryWebCopyPlan gives for them.
 */
export function measuredWebCopyPlan(record: AssetRecord, hash: string): Promise<WebCopyPlan> | undefined {
  if (record.kind !== 'image' || (record.mime !== 'image/jpeg' && record.mime !== 'image/png')) return undefined;
  return measured.get(`${hash}:${record.mime}`)?.plan;
}

/** Lets go of the oldest answers already in until the map is back to its size. */
function trimMeasured() {
  for (const [k, e] of measured) {
    if (measured.size <= MEASURED_MAX) return;
    if (e.done) measured.delete(k);
  }
}

async function measureWebCopy(record: AssetRecord, buf: Buffer, read?: { credits: PhotoCredits | undefined }): Promise<WebCopyPlan> {
  const result = await mediaWorker.webCopy(
    { data: buf, mime: record.mime },
    WEB_EDGE,
    record.width && record.height ? record.width * record.height : undefined
  );
  if (!result.ok) return null;
  return weighCopy(record, buf.length, result.copy, read ? read.credits : cleanPhoto(buf)?.credits);
}

/** What a web-sized copy made of a library image's bytes (`sourceBytes` long, carrying `credits`) would be, as stored. */
function weighCopy(
  record: AssetRecord,
  sourceBytes: number,
  copy: { data: Buffer; mime: 'image/jpeg' | 'image/png'; width: number; height: number },
  credits: PhotoCredits | undefined
): WebCopyPlan {
  const p = preparedCopy(record.file, credits, copy);
  // Checked in the order making the copy checks them, so the two always agree.
  if (!worthwhile(p.buf, sourceBytes)) return { lighter: false };
  return p.buf.length > MAX_BYTES ? null : { format: p.mime === 'image/png' ? 'PNG' : 'JPEG', width: copy.width, height: copy.height };
}

/**
 * A large library photo read and looked at in the media worker, so the editor's main process never holds it (#1046):
 * what its bytes are and say, the stat of the file they were read from, and with `plan` what a web-sized copy of it
 * would be, exactly as libraryWebCopyPlan answers for those bytes (null when they are not the picture the record names).
 * A copy already weighed for the same bytes is not made again. Null when the file could not be read or the worker failed.
 * `early` is told what the bytes say as soon as the worker has read them, before their copy is made.
 */
export async function inspectLibraryImage(
  path: string,
  record: AssetRecord,
  plan: boolean,
  early?: (facts: { hash: string; metadata: PhotoMetadata | null; credits: PhotoCredits | undefined }, stamp: string) => void
): Promise<{
  facts: { hash: string; metadata: PhotoMetadata | null; credits: PhotoCredits | undefined };
  stamp: string;
  plan: WebCopyPlan;
} | null> {
  const weighs = plan && record.kind === 'image' && (record.mime === 'image/jpeg' || record.mime === 'image/png');
  const pixels = record.width && record.height ? record.width * record.height : undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    // The bytes whose copies have been weighed under this type: the worker makes no copy of those.
    const known =
      weighs && attempt === 0
        ? [...measured.keys()].filter((k) => k.endsWith(`:${record.mime}`)).map((k) => k.slice(0, k.indexOf(':')))
        : [];
    const r = await mediaWorker.library(
      path,
      record.mime,
      { expect: record.hash, plan: weighs, known },
      WEB_EDGE,
      pixels,
      early && ((f) => early({ hash: f.hash, metadata: f.metadata, credits: f.credits }, f.stamp))
    );
    if (!r) return null;
    const facts = { hash: r.found.hash, metadata: r.found.metadata, credits: r.found.credits };
    const answer = (p: WebCopyPlan) => ({ facts, stamp: r.found.stamp, plan: p });
    if (!weighs || r.found.hash !== record.hash || !r.found.checked) return answer(null);
    const key = `${r.found.hash}:${record.mime}`;
    const was = measured.get(key);
    if (was) {
      // What the bytes say is not held up by a copy of them still being weighed for another look.
      early?.(facts, r.found.stamp);
      return answer(await was.plan);
    }
    if (r.copy) {
      const p = weighCopy(record, r.found.bytes, r.copy, r.found.credits);
      // As libraryWebCopyPlan keeps them: a copy that could not be made this time is not remembered.
      if (p !== null) {
        measured.set(key, { plan: Promise.resolve(p), done: true });
        trimMeasured();
      }
      return answer(p);
    }
    // No copy: it could not be made, or one weighed meanwhile has been let go since (asked again, without it).
    if (!known.includes(r.found.hash)) return answer(null);
  }
  return null;
}

/**
 * A library image's small copy for a model to read (#4262), made in the media worker from its file, which the editor's
 * main process never reads: see renderModelCopy. The record names the file, and the project's documents can be edited
 * by hand, so only an image directly in the project's own static/assets/ is read, never through a linked folder (the
 * worker checks the folder again around its read), and only while its bytes are the picture the record names.
 * `signal` cancels it. Never rejects.
 */
export async function modelCopyOfLibraryImage(dir: string, record: AssetRecord, signal?: AbortSignal): Promise<ModelCopyResult> {
  if (!isLibraryImageFile(record)) return { ok: false, unreadable: false };
  try {
    const root = await fs.realpath(dir);
    const assets = join(root, 'static', 'assets');
    if ((await fs.realpath(join(dir, 'static', 'assets'))) !== assets) return { ok: false, unreadable: false };
    const pixels = record.width && record.height ? record.width * record.height : undefined;
    return await mediaWorker.modelCopy(join(assets, basename(record.file)), assets, record.mime, record.hash, pixels, signal);
  } catch {
    return { ok: false, unreadable: false };
  }
}

/**
 * A theme cover's small JPEG for a model to look at (#5338), made in the media worker from bytes already checked
 * against their release or the theme catalogue: see renderCoverCopy. `signal` cancels it. Never rejects.
 */
export function coverCopyInWorker(bytes: Buffer, mime: string, signal?: AbortSignal): Promise<CoverCopyResult> {
  return mediaWorker.coverCopy(bytes, mime, signal);
}

/**
 * Make a web-sized copy of a library image from its original's bytes and store it in the project, with its
 * responsive copies, as an import of it would be. A copy that would hardly be lighter (see LIGHTER_SHARE) is not
 * made (`lighter: false`).
 * The record returned is new (named after the image, with its description and suggested alt text) or the library
 * image that already has those bytes (`existing`).
 */
export async function storeLibraryWebCopy(
  projectDir: string,
  record: AssetRecord,
  buf: Buffer,
  existing: AssetRecord[],
  fence: WriteFence = unfenced
): Promise<{ record: AssetRecord; existing: boolean } | { lighter: false }> {
  const name = record.name.trim() || 'Image';
  const refuse = refusal(`${name}.${record.file.split('.').pop()}`, "couldn't be copied");
  if (sha(buf) !== record.hash) throw refuse('its file is not the picture the library recorded. Locate the original first.');
  const result = await mediaWorker.webCopy(
    { data: buf, mime: record.mime },
    WEB_EDGE,
    record.width && record.height ? record.width * record.height : undefined
  );
  if (!result.ok)
    throw refuse(result.unreadable ? unusableReason('damaged', record.mime) : 'the web-sized copy could not be made. Try again.');
  const p = { ...preparedCopy(`${name} web`, cleanPhoto(buf)?.credits, result.copy), stem: `${name} web` };
  if (!worthwhile(p.buf, buf.length)) return { lighter: false };
  if (p.buf.length > MAX_BYTES) throw refuse('even its web-sized copy is larger than 25 MB.');
  const dup = existing.find((a) => a.hash === p.hash);
  if (dup) {
    // The same copy is already in the library: its files are put back first if they have left the project folder,
    // so the places it is about to fill never point at a missing file.
    const back = await restoreAssetFiles(projectDir, dup, p.buf, fence);
    const there = await fs.readFile(safeJoin(projectDir, dup.file)).catch(() => null);
    if (back.failed.length || !there || sha(there) !== dup.hash)
      throw refuse(
        `its web-sized copy is already in Assets as ${dup.name.trim() || 'another image'}, whose files could not be put back. Make its copies again in Assets.`
      );
    return { record: dup, existing: true };
  }
  const { stored, files } = await planStore(p, refuse);
  if (!(await fence(async () => void (await writeFiles(projectDir, files))))) throw refuse(`${NOT_WRITTEN}.`);
  const copy: AssetRecord = {
    id: newId('a'),
    name: `${name} (web-sized)`,
    file: stored.file,
    mime: stored.mime,
    bytes: stored.bytes,
    hash: stored.hash,
    kind: 'image',
    createdAt: new Date().toISOString(),
    ...(stored.width !== undefined ? { width: stored.width, height: stored.height } : {}),
    ...(stored.variants ? { variants: stored.variants } : {}),
    ...(stored.animated ? { animated: stored.animated } : {}),
    ...(record.description ? { description: record.description } : {}),
    ...(record.altSuggestion ? { altSuggestion: record.altSuggestion } : {}),
    ...(altUnchecked(record) ? { altSuggestionUnchecked: true as const } : {}),
    // The same photo, made smaller: its stock credit (#5205) goes with it.
    ...(record.stockSource ? { stockSource: record.stockSource } : {})
  };
  return { record: copy, existing: false };
}

/** What an image's record says once it is cropped and turned, or shown as it was (#1932): the details asset.edit takes. */
export type StoredEdit = Pick<AssetEditSource, 'file' | 'mime' | 'bytes' | 'hash' | 'width' | 'height'> & { copiesPending?: true };

/**
 * Crop and turn a library image (#1932), or with `edit` null show it as it was. Its source (the picture its edits are
 * made from: its own file before any) is read from the project and held to the content recorded for it. The picture
 * the edit makes of it, with its credits, is stored as an import stores a picture and written while `fence` allows, its
 * copies to be made once it lands (copiesPending). Going back writes nothing: the source is already there, its copies
 * made again once it shows. Returns what the image's record should now say, for asset.edit. Rejects, saying why, when
 * the source is missing or another picture, the edit can't be made of it, or the project could not be written.
 */
/** A picture that moves, which no crop or turn can be made of (#1932): the edit is refused whatever it is. */
export class MovingPicture extends Error {}

export async function storeImageEdit(
  projectDir: string,
  record: AssetRecord,
  edit: ImageEdit | null,
  fence: WriteFence = unfenced
): Promise<StoredEdit> {
  const name = record.name.trim() || 'This image';
  const source = editSourceOf(record);
  // Only a file the importer named: a website export leaves out a source by that name, as it does every library file
  // the website does not show.
  if (
    record.kind !== 'image' ||
    !isCopyMime(source.mime) ||
    !LIBRARY_FILE.test(source.file) ||
    !IMPORTED_MEDIA_FILE.test(basename(source.file)) ||
    !(source.width > 0 && source.height > 0)
  )
    throw new Error(`${name} can't be cropped or turned: only a JPEG, PNG, WebP or AVIF picture the library added can.`);
  const settled = edit && settleEdit(edit, source);
  const problem = settled && editProblem(settled, source);
  if (problem) throw new Error(problem);
  const at = safeJoin(projectDir, source.file);
  const buf = (await isFile(at)) ? await readRegularFile(at, CONVERT_MAX_BYTES).catch(() => null) : null;
  const which = record.edit ? 'The original picture' : 'The file';
  if (!buf)
    throw new Error(
      `${which} of ${name} is missing from the project folder, so it can't be ${settled ? 'cropped or turned' : 'shown as it was'}. ${record.edit ? 'Locate the original in Crop and rotate first.' : 'Locate it first.'}`
    );
  if (sha(buf) !== source.hash)
    throw new Error(
      `${which} of ${name} is not the picture the library recorded, so it can't be ${settled ? 'cropped or turned' : 'shown as it was'}.`
    );
  const copies = !overPixelLimit(source.mime, source.width, source.height) ? { copiesPending: true as const } : {};
  if (!settled) {
    // Nothing is written, but the image goes back only while the project may be written, the image is as it was shown
    // (`fence` checks), and its source is still there.
    const gone = new Error(
      `${which} of ${name} is missing from the project folder, so it can't be shown as it was. Locate the original in Crop and rotate first.`
    );
    const there = await fence(async () => {
      if (
        !(await fs.lstat(at).then(
          (st) => st.isFile() && st.size === source.bytes,
          () => false
        ))
      )
        throw gone;
    });
    if (!there) throw new Error(`${name} was not shown as it was because ${NOT_WRITTEN}.`);
    return {
      file: source.file,
      mime: source.mime,
      bytes: source.bytes,
      hash: source.hash,
      width: source.width,
      height: source.height,
      ...copies
    };
  }
  const made = await mediaWorker.edit(buf, source.mime, settled, source.width * source.height);
  if (!made.ok) {
    if (made.unreadable) throw new Error(`${name} could not be cropped or turned because ${unusableReason('damaged', source.mime)}`);
    // A moving picture is refused whatever the crop: trying again would not help.
    if (made.error && /still JPEG/.test(made.error))
      throw new MovingPicture(`${name} can't be cropped or turned: it moves, and only a still JPEG, PNG, WebP or AVIF picture can be.`);
    throw new Error(
      `${name} could not be cropped or turned${made.error && /outside/.test(made.error) ? ': the crop goes outside the picture' : ''}. Try again.`
    );
  }
  // The worker's own reading of the source: a crop chosen on a picture of another size would cut the wrong part.
  if (made.picture.source.width !== source.width || made.picture.source.height !== source.height)
    throw new Error(
      `${name} is not the size the library recorded for it, so it was not cropped or turned. Locate its file again in Assets.`
    );
  // Its source's credits (author, copyright), as a web-sized copy carries them; a WebP or AVIF has them from the worker.
  const credits = source.mime === 'image/jpeg' || source.mime === 'image/png' ? cleanPhoto(buf)?.credits : undefined;
  const data = credits && hasCredits(credits) ? addCredits(made.picture.data, credits) : made.picture.data;
  if (data.length > MAX_BYTES) throw new Error(`${name} was not cropped or turned because the picture it made is larger than 25 MB.`);
  // Named as the source is, so its files stay together in the folder: "team-1a2b3c4d.jpg" makes "team-5e6f7a8b.jpg".
  const stem = basename(source.file)
    .replace(/-[a-f0-9]{8}\.[a-z0-9]+$/, '')
    .replace(/\.[a-z0-9]+$/, '');
  const ext = `.${COPY_EXTENSIONS[source.mime]}`;
  const p: PreparedFile = { source: source.file, stem, ext, mime: source.mime, buf: data, hash: sha(data), made: true };
  const { stored, files, copiesPending } = await planStore(p, refusal(`${name}${ext}`, "couldn't be cropped or turned"), true);
  const written = await fence(() =>
    writeMadePicture(
      projectDir,
      stored,
      files[0],
      data,
      `${name} was not cropped or turned because every name for its picture is taken in the assets folder.`
    )
  );
  if (!written) throw new Error(`${name} was not cropped or turned because ${NOT_WRITTEN}.`);
  return {
    file: stored.file,
    mime: stored.mime,
    bytes: stored.bytes,
    hash: stored.hash,
    width: made.picture.width,
    height: made.picture.height,
    ...(copiesPending ? { copiesPending } : {})
  };
}

/**
 * Write a picture this app just made (a crop, a conversion) under the name planStore gave it, and record in `stored`
 * the name it went under. A file already at that name with other bytes (an earlier picture, changed by hand since) is
 * never written over: it takes the next free numbered name. One with these very bytes is this picture, there already.
 */
async function writeMadePicture(projectDir: string, stored: StoredFile, file: PendingFile, data: Buffer, full: string): Promise<void> {
  for (let n = 1; ; n++) {
    const rel = n === 1 ? stored.file : stored.file.replace(/-([a-f0-9]{8})(\.[a-z0-9]+)$/, `-${n}-$1$2`);
    const at = safeJoin(projectDir, rel);
    if (
      !(await fs.lstat(at).then(
        () => true,
        () => false
      ))
    ) {
      await writeFiles(projectDir, [{ ...file, rel }]);
      stored.file = rel;
      return;
    }
    if ((await isFile(at)) && (await fs.readFile(at).catch(() => null))?.equals(data)) {
      stored.file = rel;
      return;
    }
    if (n >= 50) throw new Error(full);
  }
}

/** What an image's record says once it is converted in place (#4635): the details asset.convert takes. */
export type StoredConversion = {
  file: string;
  mime: ConvertMime;
  bytes: number;
  hash: string;
  width: number;
  height: number;
  copiesPending?: true;
};

/**
 * Convert a library image in place to AVIF or WebP (#4635): the picture it shows, read from the project and held to the
 * content recorded for it, made again in the media worker at its full size (see renderConvert) and stored as an import
 * stores a picture, beside the old file, which stays for Undo. Written while `fence` allows, and only while the old file
 * is still the one read; its copies are made once it lands (copiesPending). A conversion no lighter than the file it
 * would replace is not stored (`lighter: false`, with the bytes it would have). Rejects, saying why, when the file is
 * missing or another picture, can't be converted (it moves, or holds more than one picture), the worker failed or took
 * longer than CONVERT_TIMEOUT_MS, the result is over 25 MB, or the project could not be written. Nothing is written then.
 */
export async function storeImageConversion(
  projectDir: string,
  record: AssetRecord,
  target: ConvertMime,
  fence: WriteFence = unfenced
): Promise<StoredConversion | { lighter: false; bytes: number }> {
  const name = record.name.trim() || 'This image';
  const format = CONVERT_LABELS[target] ?? 'that format';
  if (!isConvertMime(target) || !convertTargets(record).includes(target) || !isLibraryImageFile(record))
    throw new Error(`${name} can't be converted to ${format}: only a JPEG, PNG, WebP or AVIF picture in another format can.`);
  const at = safeJoin(projectDir, record.file);
  const before = await fs.lstat(at, { bigint: true }).catch(() => null);
  const buf = before?.isFile() ? await readRegularFile(at, CONVERT_MAX_BYTES).catch(() => null) : null;
  if (!before || !buf)
    throw new Error(`The file of ${name} is missing from the project folder, so it can't be converted. Locate it first.`);
  if (sha(buf) !== record.hash) throw new Error(`The file of ${name} is not the picture the library recorded, so it can't be converted.`);
  const made = await mediaWorker.convert(buf, record.mime, target, record.width! * record.height!);
  if (!made.ok) {
    if (made.unreadable) throw new Error(`${name} could not be converted because ${unusableReason('damaged', record.mime)}`);
    // A moving picture, or one holding more, is refused whatever the format: trying again would not help.
    if (made.error === CONVERT_NOT_STILL)
      throw new Error(`${name} can't be converted: it moves or has several pages, and only a single still picture can be.`);
    if (made.error === CONVERT_MORE_PICTURES)
      throw new Error(
        `${name} can't be converted: its file holds more than one picture (such as an HDR gain map), which ${format} would leave out.`
      );
    // The converter answered with an error of its own (the encoder refused the picture): the other format may still take it.
    if (made.error) throw new Error(`${name} could not be converted to ${format}. It was left as it is.`);
    throw new Error(
      `${name} could not be converted to ${format}: it took longer than ${CONVERT_TIMEOUT_MS / 1000} seconds, or the converter stopped. It was left as it is.`
    );
  }
  // The worker's own reading of the picture: one of another size is not the picture the library recorded.
  if (made.picture.width !== record.width || made.picture.height !== record.height)
    throw new Error(`${name} is not the size the library recorded for it, so it was not converted. Locate its file again in Assets.`);
  const data = made.picture.data;
  if (data.length > MAX_BYTES) throw new Error(`${name} was not converted because its ${format} file would be larger than 25 MB.`);
  if (data.length >= buf.length) return { lighter: false, bytes: data.length };
  // Named as the old file is, so the two stay together in the folder: "team-1a2b3c4d.jpg" makes "team-5e6f7a8b.avif".
  const stem = basename(record.file)
    .replace(/-[a-f0-9]{8}(-\d+)?\.[a-z0-9]+$/, '')
    .replace(/\.[a-z0-9]+$/, '');
  const ext = `.${COPY_EXTENSIONS[target]}`;
  const p: PreparedFile = { source: record.file, stem, ext, mime: target, buf: data, hash: sha(data), made: true };
  const { stored, files, copiesPending } = await planStore(p, refusal(`${name}${ext}`, "couldn't be converted"), true);
  const gone = new Error(`The file of ${name} changed while it was being converted, so it was left as it is. Try again.`);
  const written = await fence(async () => {
    // The old file stays for Undo: it must still be the one the picture was made from.
    const now = await fs.lstat(at, { bigint: true }).catch(() => null);
    if (!now?.isFile() || !sameStamp(now, before)) throw gone;
    await writeMadePicture(
      projectDir,
      stored,
      files[0],
      data,
      `${name} was not converted because every name for its file is taken in the assets folder.`
    );
  });
  if (!written) throw new Error(`${name} was not converted because ${NOT_WRITTEN}.`);
  return {
    file: stored.file,
    mime: target,
    bytes: stored.bytes,
    hash: stored.hash,
    width: made.picture.width,
    height: made.picture.height,
    ...(copiesPending ? { copiesPending } : {})
  };
}

/**
 * Put back the source of a cropped or turned library image (#1932) that has left the project folder, from the file an
 * author located: only its very bytes, written where its edit names it while `fence` allows. True when it was written;
 * false when it was there already. A different file in its place is never written over.
 */
export async function restoreEditSource(
  projectDir: string,
  record: AssetRecord,
  sourcePath: string,
  fence: WriteFence = unfenced
): Promise<boolean> {
  const name = record.name.trim() || 'this image';
  const source = record.edit?.source;
  if (record.kind !== 'image' || !source || !LIBRARY_FILE.test(source.file))
    throw new Error(`${name} has not been cropped or turned, so it has no original to locate.`);
  const refuse = refusal(sourcePath, "can't be used");
  const p = await prepareFile(sourcePath, refuse);
  if (p.hash !== source.hash || p.mime !== source.mime)
    throw refuse(`it is not the original picture of ${name}. Choose the file the image was added from.`);
  const at = safeJoin(projectDir, source.file);
  // Looked at and written while `fence` allows, so what it says is of the image as it is then.
  let written = false;
  const ran = await fence(async () => {
    const there = (await isFile(at)) ? await fs.readFile(at).catch(() => null) : null;
    if (there?.equals(p.buf)) return;
    if (there)
      throw new Error(
        `Another file is where the original of ${name} belongs, ${source.file}. Move it away, then locate the original again.`
      );
    written = (await writeFiles(projectDir, [{ rel: source.file, data: p.buf }], true)).length > 0;
  });
  if (!ran) throw new Error(`The original of ${name} was not put back because ${NOT_WRITTEN}.`);
  return written;
}

const WEIGHT_NAMES: Record<string, string> = {
  '100': 'Thin',
  '200': 'Extra Light',
  '300': 'Light',
  '400': 'Regular',
  '500': 'Medium',
  '600': 'Semibold',
  '700': 'Bold',
  '800': 'Extra Bold',
  '900': 'Black'
};
/** "Inter Bold Italic", "Inter Variable". */
export function fontName(f: NonNullable<AssetRecord['font']>): string {
  const weight = f.weight.includes(' ') ? 'Variable' : (WEIGHT_NAMES[f.weight] ?? f.weight);
  return [f.family, weight === 'Regular' && f.style === 'italic' ? '' : weight, f.style === 'italic' ? 'Italic' : '']
    .filter(Boolean)
    .join(' ');
}

/**
 * Only the editor's own code runs in the media worker, but it decodes files from anywhere: it gets no secrets.
 * The map is never empty, because Electron passes the whole environment on when it is.
 */
function workerEnv(): Record<string, string> {
  const env: Record<string, string> = { SITEORIGIN_MEDIA_WORKER: '1' };
  for (const k of ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR']) if (process.env[k]) env[k] = process.env[k]!;
  return env;
}

/** Decoding and resizing happen in a utility process: on the main process a large photo freezes the window. */
const spawnMediaWorker = () =>
  utilityProcess.fork(join(dirname(fileURLToPath(import.meta.url)), 'media-worker.js'), [], {
    serviceName: 'SiteOrigin media',
    env: workerEnv()
  });
/**
 * How many pictures the media worker makes at once: about one for every four cores (each keeps two or three of them
 * busy, AVIF encoding being threaded), at most four. An import goes through its files as many at a time.
 */
export const MEDIA_PARALLEL = Math.min(4, Math.max(1, Math.round(availableParallelism() / 4)));
/**
 * The pixels the pictures in flight may add up to: 16 megapixels for each. A larger picture waits for the others and is
 * made with the worker to itself, so a batch of very large ones holds no more in memory than one does.
 */
const MEDIA_PIXEL_BUDGET = MEDIA_PARALLEL * 16_000_000;

/**
 * With marks on, each request the worker answers is marked with what it cost there (scripts/perf/README.md, the `import`
 * scenario): its time, CPU, the worker's peak memory, and its decodes and encodes.
 */
const mediaWorker = createVariantClient(spawnMediaWorker, {
  parallel: MEDIA_PARALLEL,
  pixelBudget: MEDIA_PIXEL_BUDGET,
  ...(perf.on
    ? {
        onStats: (kind, s, ms) =>
          perf.mark('media.request', {
            kind,
            ms,
            workMs: s.ms,
            cpuMs: s.cpuMs,
            cpuStart: s.cpuStartMs,
            cpuEnd: s.cpuEndMs,
            peakRss: s.peakRss,
            worker: s.pid,
            decodes: s.decodes,
            encodes: s.encodes,
            decodeMs: s.decodeMs,
            webCopyMs: s.webCopyMs,
            jpegMs: s.formatMs['image/jpeg'] ?? 0,
            pngMs: s.formatMs['image/png'] ?? 0,
            webpMs: s.formatMs['image/webp'] ?? 0,
            avifMs: s.formatMs['image/avif'] ?? 0,
            readBytes: s.readBytes
          })
      }
    : {})
});
/**
 * The website's icons (see site-icons.ts) are drawn by a worker of their own: a save that needs new ones never waits
 * behind the photos of an import in progress. It starts when icons are first needed and stops once idle.
 */
const iconWorker = createVariantClient(spawnMediaWorker);

/** Draws the website's icons in the media worker: the renderer the app registers with setSiteIconRenderer. */
export const renderSiteIconsInWorker: SiteIconRenderer = (data, mime, icons, opts) => iconWorker.icons(data, mime, icons, opts);

/**
 * A contributor's attached picture made safe to stage (#4329), in the media worker: the editor's main process never
 * decodes what a stranger sent. Never rejects.
 */
export const sanitizeContributorPictureInWorker = (data: Buffer, mediaType: string): Promise<SanitizeResult> =>
  mediaWorker.editorial(data, mediaType);

/**
 * A WOFF or WOFF2 font's family, weight and style, read in the media worker (#4282): fontInfo's reason when it is not a
 * font the site can use, none when the worker failed. Never rejects.
 */
export const fontInfoInWorker = (data: Buffer): Promise<FileCheck<FontInfo>> => mediaWorker.fontInfo(data);

/**
 * Check a downloaded SVG in the media worker (#4282), within SVG_CHECK_MS: its rebuilt markup, or why not (`timedOut`
 * when it took longer). `signal` skips one still waiting for the worker. Never rejects.
 */
export const sanitizeSvgInWorker = (data: Buffer, signal?: AbortSignal): Promise<FileCheck<string>> =>
  mediaWorker.sanitizeSvg(data, SVG_CHECK_MS, signal);

/**
 * End the media workers once they have nothing left to do (a project closed), so none waits out its idle time at
 * Welcome. Work already asked for still finishes (a project being created beside the one closing makes its pictures
 * here), and the next request starts a worker again.
 */
export const releaseMediaWorkers = () => {
  mediaWorker.release();
  iconWorker.release();
};

/** Stop the media workers (when the app quits). */
export const stopMediaWorker = () => {
  mediaWorker.stop();
  iconWorker.stop();
};
