/**
 * Reading what an imported file is without decoding it: image dimensions and orientation, and the family,
 * weight and style a web font declares. Pure functions over bytes, so they are tested without Electron.
 * Font tables are unpacked on Node's thread pool, never on the editor's main thread.
 */
import { promisify } from 'node:util';
import { brotliDecompress, inflate } from 'node:zlib';
import { fontCoverageOf, type FontCoverage } from '@shared/font-scripts';
import type { FontAxis, FontTypography } from '@shared/font-features';
import { isTag } from '@shared/font-features';
import type { FontCategory } from '@shared/types';

const inflateAsync = promisify(inflate);
const brotliDecompressAsync = promisify(brotliDecompress);

export interface ImageInfo {
  /** Dimensions as the image is displayed (after EXIF orientation or AVIF rotation). */
  width: number;
  height: number;
  /** EXIF orientation (1–8) of a JPEG or PNG; 1 when absent. Orientations 5–8 swap width and height. */
  orientation: number;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Read pixel dimensions from common raster headers without decoding the image. */
export function imageInfo(buf: Buffer, mime: string): ImageInfo | null {
  try {
    // Each format is confirmed by its signature: the decoder goes by the bytes, whatever the file is named.
    if (mime === 'image/png' && buf.subarray(0, 8).equals(PNG_SIGNATURE) && buf.readUInt32BE(12) === 0x49484452) return pngInfo(buf);
    if (mime === 'image/gif' && /^GIF8[79]a$/.test(buf.toString('latin1', 0, 6)))
      return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8), orientation: 1 };
    if (mime === 'image/jpeg' && buf[0] === 0xff && buf[1] === 0xd8) return jpegInfo(buf);
    if (mime === 'image/webp' && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
      const chunk = buf.toString('ascii', 12, 16);
      if (chunk === 'VP8X') {
        // Shown turned as its EXIF says, as a JPEG is: a browser and the decoder both turn it.
        const width = 1 + buf.readUIntLE(24, 3);
        const height = 1 + buf.readUIntLE(27, 3);
        const orientation = webpOrientation(buf);
        return orientation >= 5 ? { width: height, height: width, orientation } : { width, height, orientation };
      }
      if (chunk === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff, orientation: 1 };
      if (chunk === 'VP8L') {
        const b = buf.readUInt32LE(21);
        return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1, orientation: 1 };
      }
    }
    // HEIC shares AVIF's container: the primary item's extent and rotation are read the same way.
    if (mime === 'image/avif' || mime === 'image/heic') return avifInfo(buf);
    if (mime === 'image/svg+xml') return svgInfo(buf.toString('utf8', 0, 2000));
  } catch {
    return null;
  }
  return null;
}

/** CSS pixels in each unit an SVG can give its own size in; percentages and font units name no size of its own. */
const SVG_UNITS: Record<string, number> = { '': 1, px: 1, pt: 4 / 3, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4 };

/**
 * An SVG's size as a browser takes it: the width and height its root element declares, one of them completed from the
 * viewBox's shape; with neither, the viewBox's own numbers.
 */
function svgInfo(text: string): ImageInfo | null {
  const root = /<svg(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*/.exec(text)?.[0];
  if (!root) return null;
  // Each attribute read whole, in order, so text inside one value never passes for another attribute.
  const attributes = new Map(
    [...root.matchAll(/\s([^\s=/"'>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((m) => [m[1], (m[2] ?? m[3]).trim()])
  );
  const attribute = (name: string) => attributes.get(name);
  const length = (name: string) => {
    const m = /^\+?((?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)([a-z]*)$/i.exec(attribute(name) ?? '');
    const unit = m?.[2].toLowerCase();
    const px = m && Object.hasOwn(SVG_UNITS, unit!) ? Number(m[1]) * SVG_UNITS[unit!] : 0;
    return Number.isFinite(px) && px > 0 ? px : undefined;
  };
  const box = (attribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
  const ratio = box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0 ? box[2] / box[3] : undefined;
  let width = length('width');
  let height = length('height');
  if (width === undefined && height === undefined && ratio !== undefined) [width, height] = [box[2], box[3]];
  else if (ratio !== undefined) [width, height] = [width ?? height! * ratio, height ?? width! / ratio];
  if (width === undefined || height === undefined) return null;
  return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)), orientation: 1 };
}

/**
 * Is this PNG animated (an APNG)? It has an animation control chunk (acTL) before its image data. Resizing
 * decodes one frame, so a resized copy of such a picture would be a still. Any acTL counts, even a malformed
 * one: wrongly calling a still animated only costs its copies, while missing an animation serves stills.
 * Reads chunk headers only.
 */
export function isAnimatedPng(buf: Buffer): boolean {
  if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) return false;
  for (let i = 8; i + 8 <= buf.length;) {
    const len = buf.readUInt32BE(i);
    const type = buf.toString('ascii', i + 4, i + 8);
    if (type === 'acTL') return true;
    if (type === 'IDAT' || type === 'IEND') return false;
    i += 12 + len;
  }
  return false;
}

/**
 * Whether a picture's file moves, going by its structure: a PNG, GIF or WebP of more than one frame, or an AVIF image
 * sequence. A file of one frame is a still however it is marked. An SVG is a vector whatever it does.
 */
export function isAnimatedImage(buf: Buffer, mime: string): boolean {
  if (mime === 'image/png') return pngFrames(buf) > 1;
  if (mime === 'image/gif') return gifFrames(buf) > 1;
  if (mime === 'image/webp') return webpFrames(buf) > 1;
  return mime === 'image/avif' && heifBrands(buf).includes('avis');
}

/** The frames a PNG's animation control chunk (acTL, before its image data) says it has; 0 without one. */
function pngFrames(buf: Buffer): number {
  if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) return 0;
  for (let i = 8; i + 12 <= buf.length;) {
    const type = buf.toString('ascii', i + 4, i + 8);
    if (type === 'acTL') return buf.readUInt32BE(i + 8);
    if (type === 'IDAT' || type === 'IEND') return 0;
    i += 12 + buf.readUInt32BE(i);
  }
  return 0;
}

/** A WebP's animation frames (its ANMF chunks), counted no further than two. */
function webpFrames(buf: Buffer): number {
  if (buf.length < 12 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WEBP') return 0;
  let frames = 0;
  // A chunk of odd length is followed by a byte of padding.
  for (let p = 12; p + 8 <= buf.length && frames < 2; p += 8 + buf.readUInt32LE(p + 4) + (buf.readUInt32LE(p + 4) % 2))
    if (buf.toString('latin1', p, p + 4) === 'ANMF') frames++;
  return frames;
}

/** A GIF's frames, counted no further than two: whether it moves is all that is asked. */
function gifFrames(buf: Buffer): number {
  if (buf.length < 13 || !/^GIF8[79]a$/.test(buf.toString('latin1', 0, 6))) return 0;
  const table = (flags: number) => (flags & 0x80 ? 3 * (1 << ((flags & 7) + 1)) : 0);
  let p = 13 + table(buf[10]);
  let frames = 0;
  const skipBlocks = () => {
    while (p < buf.length && buf[p]) p += buf[p] + 1;
    p++;
  };
  while (p < buf.length && frames < 2) {
    const block = buf[p++];
    if (block === 0x21) p++;
    else if (block === 0x2c && p + 9 <= buf.length) {
      frames++;
      p += 9 + table(buf[p + 8]) + 1;
    } else break;
    skipBlocks();
  }
  return frames;
}

/**
 * Why a raster image cannot be shown, without decoding it: 'empty' (no bytes), 'incomplete' (cut short: a part its
 * own structure says follows is missing) or 'unreadable' (not the format its type names). null when the file
 * holds a whole picture as far as its structure goes. SVG is checked by the sanitizer instead.
 */
export type ImageProblem = 'empty' | 'incomplete' | 'unreadable';

export function imageProblem(buf: Buffer, mime: string): ImageProblem | null {
  if (!buf.length) return 'empty';
  // An SVG is read whole by the sanitizer, which also notices one cut short.
  if (mime === 'image/svg+xml') return null;
  let problem: ImageProblem | null;
  try {
    problem =
      mime === 'image/jpeg'
        ? jpegProblem(buf)
        : mime === 'image/png'
          ? pngProblem(buf)
          : mime === 'image/gif'
            ? gifProblem(buf)
            : mime === 'image/webp'
              ? webpProblem(buf)
              : mime === 'image/avif' || mime === 'image/heic'
                ? avifProblem(buf)
                : 'unreadable';
  } catch {
    // A read past the end: the structure promised more bytes than the file has.
    return 'incomplete';
  }
  if (problem) return problem;
  const info = imageInfo(buf, mime);
  return info && info.width > 0 && info.height > 0 ? null : 'unreadable';
}

/** Markers up to the first scan, then the end-of-image marker after it. Inside scan data 0xff is always escaped. */
function jpegProblem(buf: Buffer): ImageProblem | null {
  if (buf.length < 2 || buf[0] !== 0xff || buf[1] !== 0xd8) return 'unreadable';
  let i = 2;
  let frame = false;
  for (;;) {
    if (i + 2 > buf.length) return 'incomplete';
    if (buf[i] !== 0xff) return 'unreadable';
    while (buf[i + 1] === 0xff && i + 2 < buf.length) i++;
    const marker = buf[i + 1];
    if (marker === 0xd9) return 'unreadable';
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      i += 2;
      continue;
    }
    if (i + 4 > buf.length) return 'incomplete';
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) return 'unreadable';
    if (i + 2 + len > buf.length) return 'incomplete';
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) frame = true;
    if (marker === 0xda) return !frame ? 'unreadable' : buf.indexOf(JPEG_END, i + 2 + len) >= 0 ? null : 'incomplete';
    i += 2 + len;
  }
}
const JPEG_END = Buffer.from([0xff, 0xd9]);

/** Every chunk whole, from the header through the image data to the end chunk. */
function pngProblem(buf: Buffer): ImageProblem | null {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return 'unreadable';
  let data = false;
  for (let i = 8; ;) {
    if (i + 12 > buf.length) return 'incomplete';
    const len = buf.readUInt32BE(i);
    const type = buf.toString('latin1', i + 4, i + 8);
    if (len > 0x7fffffff || (i === 8) !== (type === 'IHDR')) return 'unreadable';
    if (i + 12 + len > buf.length) return 'incomplete';
    if (type === 'IDAT') data = true;
    if (type === 'IEND') return data ? null : 'unreadable';
    i += 12 + len;
  }
}

/** Blocks from the screen descriptor to the trailer; a file that ends cleanly after a whole picture is accepted. */
function gifProblem(buf: Buffer): ImageProblem | null {
  if (buf.length < 13 || !/^GIF8[79]a$/.test(buf.toString('latin1', 0, 6))) return 'unreadable';
  const table = (flags: number) => (flags & 0x80 ? 3 * (1 << ((flags & 7) + 1)) : 0);
  let p = 13 + table(buf[10]);
  let picture = false;
  /** Data sub-blocks up to their terminator; false when the file ends first. */
  const subBlocks = () => {
    for (;;) {
      if (p >= buf.length) return false;
      const n = buf[p++];
      if (!n) return true;
      p += n;
    }
  };
  for (;;) {
    if (p >= buf.length) return p === buf.length && picture ? null : 'incomplete';
    const block = buf[p++];
    if (block === 0x3b) return picture ? null : 'unreadable';
    if (block === 0x21) {
      p++;
      if (!subBlocks()) return 'incomplete';
    } else if (block === 0x2c) {
      if (p + 9 > buf.length) return 'incomplete';
      p += 9 + table(buf[p + 8]) + 1;
      if (!subBlocks()) return 'incomplete';
      picture = true;
    } else return 'unreadable';
  }
}

/** The RIFF container says how long the file is. */
function webpProblem(buf: Buffer): ImageProblem | null {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') return 'unreadable';
  return buf.readUInt32LE(4) + 8 > buf.length ? 'incomplete' : null;
}

/** Top-level boxes, starting with the file type, each ending inside the file. */
function avifProblem(buf: Buffer): ImageProblem | null {
  if (buf.length < 12 || buf.toString('ascii', 4, 8) !== 'ftyp') return 'unreadable';
  for (let p = 0; p < buf.length;) {
    if (p + 8 > buf.length) return 'incomplete';
    let size = buf.readUInt32BE(p);
    if (size === 1) {
      if (p + 16 > buf.length) return 'incomplete';
      size = Number(buf.readBigUInt64BE(p + 8));
    } else if (size === 0) size = buf.length - p;
    if (size < 8) return 'unreadable';
    if (p + size > buf.length) return 'incomplete';
    p += size;
  }
  return null;
}

/** The brands a HEIF-family file (AVIF, HEIC) declares in its file-type box: its major brand, then the compatible ones. */
export function heifBrands(buf: Buffer): string[] {
  if (buf.length < 16 || buf.toString('latin1', 4, 8) !== 'ftyp') return [];
  // No real file declares more than a few dozen: a box claiming the whole file is not read as millions of them.
  const end = Math.min(buf.readUInt32BE(0), buf.length, 4096);
  const brands = [buf.toString('latin1', 8, 12)];
  for (let p = 16; p + 4 <= end; p += 4) brands.push(buf.toString('latin1', p, p + 4));
  return brands;
}

/** Whether a HEIF file holds an alpha plane (an auxiliary image naming itself alpha), going by its metadata box. */
export function heifHasAlpha(buf: Buffer): boolean {
  const meta = metaBox(buf);
  if (!meta) return false;
  const text = buf.toString('latin1', meta.body, meta.end);
  return text.includes('auxiliary:alpha') || text.includes('auxid:1');
}

/** Back-compatible dimensions only. */
export function imageSize(buf: Buffer, mime: string): { width: number; height: number } | null {
  const info = imageInfo(buf, mime);
  return info ? { width: info.width, height: info.height } : null;
}

/** PNG: the header's size, turned by the orientation in an eXIf chunk (before the image data) if there is one. */
function pngInfo(buf: Buffer): ImageInfo {
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  let orientation = 1;
  for (let i = 8; i + 8 <= buf.length;) {
    const len = buf.readUInt32BE(i);
    const type = buf.toString('ascii', i + 4, i + 8);
    if (type === 'IDAT' || type === 'IEND' || i + 12 + len > buf.length) break;
    if (type === 'eXIf') {
      try {
        orientation = exifOrientation(buf.subarray(i + 8, i + 8 + len)) ?? 1;
      } catch {
        // Damaged metadata does not make the picture unreadable.
      }
      break;
    }
    i += 12 + len;
  }
  return orientation >= 5 ? { width: height, height: width, orientation } : { width, height, orientation };
}

function jpegInfo(buf: Buffer): ImageInfo | null {
  let i = 2;
  let orientation = 1;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) return null;
    // A marker may be padded with any number of 0xff fill bytes.
    while (buf[i + 1] === 0xff && i + 4 < buf.length) i++;
    const marker = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) return null;
    // APP1 "Exif\0\0": a TIFF block whose first directory may hold the orientation tag (0x0112).
    if (marker === 0xe1 && buf.toString('ascii', i + 4, i + 10) === 'Exif\0\0') {
      try {
        orientation = exifOrientation(buf.subarray(i + 10, i + 2 + len)) ?? orientation;
      } catch {
        // Damaged metadata does not make the picture unreadable.
      }
    }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const height = buf.readUInt16BE(i + 5);
      const width = buf.readUInt16BE(i + 7);
      return orientation >= 5 ? { width: height, height: width, orientation } : { width, height, orientation };
    }
    i += 2 + len;
  }
  return null;
}

/** The orientation in an extended WebP's EXIF chunk, which its header flags; 1 when it has none. */
function webpOrientation(buf: Buffer): number {
  if (!(buf[20] & 0x08)) return 1;
  // Within the RIFF container as it says it is, and only a chunk that is whole.
  const end = Math.min(buf.length, buf.readUInt32LE(4) + 8);
  for (let p = 12; p + 8 <= end;) {
    const size = buf.readUInt32LE(p + 4);
    if (p + 8 + size > end) return 1;
    if (buf.toString('ascii', p, p + 4) === 'EXIF') {
      let tiff = buf.subarray(p + 8, p + 8 + size);
      // Some writers keep JPEG's "Exif\0\0" before the TIFF block.
      if (tiff.toString('latin1', 0, 6) === 'Exif\0\0') tiff = tiff.subarray(6);
      try {
        return exifOrientation(tiff) ?? 1;
      } catch {
        // Damaged metadata does not make the picture unreadable.
        return 1;
      }
    }
    // Chunks are padded to an even length.
    p += 8 + size + (size & 1);
  }
  return 1;
}

function exifOrientation(tiff: Buffer): number | null {
  const le = tiff.toString('ascii', 0, 2) === 'II';
  if (!le && tiff.toString('ascii', 0, 2) !== 'MM') return null;
  const u16 = (o: number) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
  const u32 = (o: number) => (le ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
  const ifd = u32(4);
  const count = u16(ifd);
  for (let k = 0; k < count; k++) {
    const e = ifd + 2 + k * 12;
    if (u16(e) === 0x0112) {
      const v = u16(e + 8);
      return v >= 1 && v <= 8 ? v : null;
    }
  }
  return null;
}

/** ISO-BMFF boxes between `start` and `end`. */
function* boxes(buf: Buffer, start: number, end: number): Generator<{ type: string; body: number; end: number }> {
  let p = start;
  while (p + 8 <= end) {
    let size = buf.readUInt32BE(p);
    const type = buf.toString('ascii', p + 4, p + 8);
    let body = p + 8;
    if (size === 1) {
      if (p + 16 > end) return;
      size = Number(buf.readBigUInt64BE(p + 8));
      body = p + 16;
    } else if (size === 0) size = end - p;
    if (size < 8 || p + size > end) return;
    yield { type, body, end: p + size };
    p += size;
  }
}

/** The file's metadata box. Its boxes are walked one at a time, never gathered: a file can be made of millions of them. */
function metaBox(buf: Buffer) {
  for (const b of boxes(buf, 0, buf.length)) if (b.type === 'meta') return b;
  return undefined;
}

/**
 * Whether a HEIF-family file (AVIF, HEIC) holds image data: a media data box ('mdat') with something in it, or data
 * inside its metadata ('idat'). A file cut short just before its media data is otherwise whole as far as its boxes go.
 */
export function heifHasImageData(buf: Buffer): boolean {
  for (const b of boxes(buf, 0, buf.length)) {
    if (b.type === 'mdat' && b.end > b.body) return true;
    // The metadata box is a full box: its children follow its version and flags.
    if (b.type === 'meta') for (const c of boxes(buf, b.body + 4, b.end)) if (c.type === 'idat' && c.end > c.body) return true;
  }
  return false;
}

/** AVIF: the primary item's image spatial extent ('ispe'), turned by its rotation ('irot') if it has one. */
function avifInfo(buf: Buffer): ImageInfo | null {
  const meta = metaBox(buf);
  if (!meta) return null;
  let primary: number | null = null;
  const props: Array<{ type: string; body: number; end: number }> = [];
  const assoc = new Map<number, number[]>();
  for (const b of boxes(buf, meta.body + 4, meta.end)) {
    if (b.type === 'pitm') {
      const wide = buf[b.body] !== 0;
      if (b.body + (wide ? 8 : 6) > b.end) return null;
      primary = wide ? buf.readUInt32BE(b.body + 4) : buf.readUInt16BE(b.body + 4);
    }
    if (b.type !== 'iprp') continue;
    for (const c of boxes(buf, b.body, b.end)) {
      if (c.type === 'ipco')
        for (const p of boxes(buf, c.body, c.end)) {
          // Real files have a few dozen properties; a file claiming far more is not worth walking.
          if (props.length >= 4096) return null;
          props.push({ type: p.type, body: p.body, end: p.end });
        }
      if (c.type === 'ipma') {
        if (c.body + 8 > c.end) return null;
        const version = buf[c.body];
        const flags = buf.readUIntBE(c.body + 1, 3);
        let p = c.body + 4;
        const entries = buf.readUInt32BE(p);
        p += 4;
        // As with the properties: no real file has this many items.
        if (entries > 65536) return null;
        for (let e = 0; e < entries; e++) {
          if (p + (version < 1 ? 3 : 5) > c.end) return null;
          const item = version < 1 ? buf.readUInt16BE(p) : buf.readUInt32BE(p);
          p += version < 1 ? 2 : 4;
          const n = buf[p++];
          if (p + n * (flags & 1 ? 2 : 1) > c.end) return null;
          const list: number[] = [];
          for (let k = 0; k < n; k++) {
            const index = flags & 1 ? buf.readUInt16BE(p) & 0x7fff : buf[p] & 0x7f;
            p += flags & 1 ? 2 : 1;
            list.push(index);
          }
          assoc.set(item, list);
        }
      }
    }
  }
  // Only the primary item's own properties count: another item's extent may be a thumbnail.
  if (primary === null || !assoc.has(primary)) return null;
  const mine = assoc
    .get(primary)!
    .map((i) => props[i - 1])
    .filter(Boolean);
  const ispe = mine.find((p) => p.type === 'ispe');
  if (!ispe || ispe.body + 12 > ispe.end) return null;
  const width = buf.readUInt32BE(ispe.body + 4);
  const height = buf.readUInt32BE(ispe.body + 8);
  if (!width || !height) return null;
  const irot = mine.find((p) => p.type === 'irot' && p.body < p.end);
  const quarterTurns = irot ? buf[irot.body] & 3 : 0;
  return quarterTurns % 2 ? { width: height, height: width, orientation: 1 } : { width, height, orientation: 1 };
}

// ---------------------------------------------------------------------------
// Web fonts
// ---------------------------------------------------------------------------

export interface FontInfo {
  family: string;
  /** A CSS font-weight: one weight ("700") or a variable font's range ("100 900"). */
  weight: string;
  style: 'normal' | 'italic';
  /** The kind of face, as the file describes it, which picks the fallback a stack using it ends in. Absent when the file does not say. */
  category?: FontCategory;
  /**
   * The families a static font named the legacy way may belong to, most likely first: its name ID 1 with the trailing
   * weight and style words its OS/2 table agrees with taken off ("IBM Plex Mono Medium" at 500 → "IBM Plex Mono").
   * Only a hint: the importer moves the file into one only when the project already has that family (#1469), since a
   * name like "Arial Black" is also a family of its own.
   */
  joins?: string[];
}

/** The tags a WOFF2 table directory names by index (its "known table tags"). */
export const WOFF2_TAGS = [
  'cmap',
  'head',
  'hhea',
  'hmtx',
  'maxp',
  'name',
  'OS/2',
  'post',
  'cvt ',
  'fpgm',
  'glyf',
  'loca',
  'prep',
  'CFF ',
  'VORG',
  'EBDT',
  'EBLC',
  'gasp',
  'hdmx',
  'kern',
  'LTSH',
  'PCLT',
  'VDMX',
  'vhea',
  'vmtx',
  'BASE',
  'GDEF',
  'GPOS',
  'GSUB',
  'EBSC',
  'JSTF',
  'MATH',
  'CBDT',
  'CBLC',
  'COLR',
  'CPAL',
  'SVG ',
  'sbix',
  'acnt',
  'avar',
  'bdat',
  'bloc',
  'bsln',
  'cvar',
  'fdsc',
  'feat',
  'fmtx',
  'fvar',
  'gvar',
  'hsty',
  'just',
  'lcar',
  'mort',
  'morx',
  'opbd',
  'prop',
  'trak',
  'Zapf',
  'Silf',
  'Glat',
  'Gloc',
  'Feat',
  'Sill'
];

/** The metadata tables are small; anything larger is not a real font's. */
const MAX_META_TABLE = 2 * 1024 * 1024;
/** What a WOFF2 stream may expand to. It holds the whole font, and real web fonts are far smaller. */
const MAX_WOFF2_OUTPUT = 64 * 1024 * 1024;

/** Tables read when they are there and sound, and skipped otherwise. */
const OPTIONAL_TABLES = new Set(['cmap', 'post', 'GSUB', 'GPOS']);
/** The tables a font's family, weight, style, kind and coverage come from. */
const META_TABLES = ['name', 'OS/2', 'fvar', 'cmap', 'post'];
/** A font's layout tables can run to megabytes (a CJK font's GSUB); only their feature lists are read. */
const MAX_LAYOUT_TABLE = 16 * 1024 * 1024;
const tableLimit = (tag: string) => (tag === 'GSUB' || tag === 'GPOS' ? MAX_LAYOUT_TABLE : MAX_META_TABLE);

/** A message the import dialog can show. Anything else thrown while parsing means the file is damaged. */
class FontFileError extends Error {}

/** The sfnt tables a font's metadata comes from, out of a WOFF or WOFF2 file. */
async function fontTables(buf: Buffer, tags: readonly string[] = META_TABLES): Promise<Map<string, Buffer>> {
  const want = new Set(tags);
  const tables = new Map<string, Buffer>();
  const sig = buf.toString('ascii', 0, 4);
  if (sig === 'wOFF') {
    // An optional table is inflated once at most, though the file list it again and again and every try fail.
    const tried = new Set<string>();
    const n = buf.readUInt16BE(12);
    if (44 + n * 20 > buf.length) throw new FontFileError('it is damaged');
    for (let k = 0; k < n; k++) {
      const e = 44 + k * 20;
      const tag = buf.toString('ascii', e, e + 4);
      if (!want.has(tag)) continue;
      const offset = buf.readUInt32BE(e + 4);
      const comp = buf.readUInt32BE(e + 8);
      const orig = buf.readUInt32BE(e + 12);
      // The character map only adds what a file covers: a font is never refused over it.
      if (OPTIONAL_TABLES.has(tag) && (tried.has(tag) || orig > tableLimit(tag) || comp > orig || offset + comp > buf.length)) continue;
      tried.add(tag);
      if (tables.has(tag)) throw new FontFileError('it is damaged');
      if (orig > tableLimit(tag) || comp > orig || offset + comp > buf.length) throw new FontFileError('it is damaged');
      const raw = buf.subarray(offset, offset + comp);
      const inflated = comp < orig ? inflateAsync(raw, { maxOutputLength: orig }) : Promise.resolve(raw);
      const table = OPTIONAL_TABLES.has(tag) ? await inflated.catch(() => null) : await inflated;
      if (!table || table.length !== orig) {
        if (OPTIONAL_TABLES.has(tag)) continue;
        throw new FontFileError('it is damaged');
      }
      tables.set(tag, table);
    }
    return tables;
  }
  if (sig !== 'wOF2') throw new FontFileError('it is not a WOFF or WOFF2 font');
  if (buf.length < 48) throw new FontFileError('it is damaged');
  if (buf.toString('latin1', 4, 8) === 'ttcf') throw new FontFileError('it is a font collection; use a single font file');
  const n = buf.readUInt16BE(12);
  const compressed = buf.readUInt32BE(20);
  let p = 48;
  const base128 = () => {
    let v = 0;
    for (let k = 0; k < 5; k++) {
      const b = buf[p++];
      v = v * 128 + (b & 0x7f);
      if (!(b & 0x80)) return v;
    }
    throw new FontFileError('it is damaged');
  };
  const dir: Array<{ tag: string; length: number }> = [];
  for (let k = 0; k < n; k++) {
    const flags = buf[p++];
    let tag = WOFF2_TAGS[flags & 0x3f];
    if ((flags & 0x3f) === 63) {
      tag = buf.toString('ascii', p, p + 4);
      p += 4;
    }
    const version = flags >> 6;
    const orig = base128();
    // glyf and loca are transformed unless marked 3; any other table is transformed when marked non-zero.
    const transformed = tag === 'glyf' || tag === 'loca' ? version !== 3 : version !== 0;
    const length = transformed ? base128() : orig;
    dir.push({ tag, length });
  }
  if (p + compressed > buf.length) throw new FontFileError('it is damaged');
  const data = await brotliDecompressAsync(buf.subarray(p, p + compressed), { maxOutputLength: MAX_WOFF2_OUTPUT });
  let at = 0;
  for (const t of dir) {
    if (at + t.length > data.length) throw new FontFileError('it is damaged');
    if (want.has(t.tag) && !(OPTIONAL_TABLES.has(t.tag) && (tables.has(t.tag) || t.length > tableLimit(t.tag)))) {
      if (tables.has(t.tag) || t.length > tableLimit(t.tag)) throw new FontFileError('it is damaged');
      tables.set(t.tag, data.subarray(at, at + t.length));
    }
    at += t.length;
  }
  return tables;
}

function nameString(name: Buffer, ids: number[]): string | null {
  const count = name.readUInt16BE(2);
  const strings = name.readUInt16BE(4);
  for (const id of ids) {
    let mac: string | null = null;
    for (let k = 0; k < count; k++) {
      const r = 6 + k * 12;
      const platform = name.readUInt16BE(r);
      const nameId = name.readUInt16BE(r + 6);
      if (nameId !== id) continue;
      const length = name.readUInt16BE(r + 8);
      const offset = strings + name.readUInt16BE(r + 10);
      const raw = name.subarray(offset, offset + length);
      if (platform === 3 || platform === 0) {
        const swapped = Buffer.from(raw);
        swapped.swap16();
        return swapped.toString('utf16le').trim();
      }
      if (platform === 1) mac = raw.toString('latin1').trim();
    }
    if (mac) return mac;
  }
  return null;
}

/** Family, weight and style declared by a WOFF or WOFF2 font. Throws with a user-facing reason. */
export async function fontInfo(buf: Buffer): Promise<FontInfo> {
  try {
    return await readFontInfo(buf);
  } catch (e) {
    if (e instanceof FontFileError) throw e;
    if ((e as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw new FontFileError('it is too large once unpacked');
    // Out-of-range reads and failed decompression: the file is not what its header claims.
    throw new FontFileError('it is damaged');
  }
}

async function readFontInfo(buf: Buffer): Promise<FontInfo> {
  const tables = await fontTables(buf);
  const name = tables.get('name');
  // Typographic family (16) first: "Inter", not "Inter Bold".
  const family = name ? nameString(name, [16, 1]) : null;
  if (!family) throw new FontFileError('it does not name its font family');
  const os2 = tables.get('OS/2');
  let weight = os2 && os2.length >= 6 ? String(os2.readUInt16BE(4) || 400) : '400';
  const italic =
    os2 && os2.length >= 64 ? (os2.readUInt16BE(62) & 0x201) !== 0 : /italic|oblique/i.test(name ? (nameString(name, [17, 2]) ?? '') : '');
  // A variable font with a weight axis covers a range of weights.
  const fvar = tables.get('fvar');
  let varied = false;
  if (fvar && fvar.length >= 16) {
    const axes = fvar.readUInt16BE(4);
    const count = fvar.readUInt16BE(8);
    const size = fvar.readUInt16BE(10);
    for (let k = 0; k < count; k++) {
      const a = axes + k * size;
      if (fvar.toString('ascii', a, a + 4) !== 'wght') continue;
      const min = Math.round(fvar.readInt32BE(a + 4) / 65536);
      const max = Math.round(fvar.readInt32BE(a + 12) / 65536);
      if (min > 0 && max >= min) {
        weight = min === max ? String(min) : `${min} ${max}`;
        varied = min < max;
      }
    }
  }
  const cleanAll = (f: string) =>
    f
      .replace(/[^\p{L}\p{N} _-]/gu, '')
      .replace(/\s+/g, ' ')
      .trim();
  const clean = (f: string) => cleanAll(f).slice(0, 60);
  let shown = clean(family) || 'Custom font';
  // A variable font that spans weights and has no typographic family (16) names its default instance in the legacy
  // family ("Meridian Sans Light"): the family is the name without that word, the default's weight and slant agreeing.
  if (varied && name && !nameString(name, [16]) && os2 && os2.length >= 6 && os2.readUInt16BE(4) !== 0) {
    // Read the whole name, so a long one's cut can neither hide its weight word nor leave a family word looking like one.
    const bare = legacyFamilies(cleanAll(family), os2.readUInt16BE(4), italic)[0];
    if (bare && clean(bare)) shown = clean(bare);
  }
  // A typographic family (16) is already the whole family, a variable font's name holds no single weight or slant, and
  // a font without an OS/2 table has no weight of its own to bear a weight word out.
  const declared = !!os2 && os2.length >= 64 && os2.readUInt16BE(4) !== 0 && !fvar;
  const joins = name && declared && !nameString(name, [16]) ? legacyFamilies(shown, Number(weight), italic).map(clean).filter(Boolean) : [];
  const category = fontCategory(os2, tables.get('post'));
  return {
    family: shown,
    weight,
    style: italic ? 'italic' : 'normal',
    ...(category ? { category } : {}),
    ...(joins.length ? { joins } : {})
  };
}

/**
 * The kind of face a font is, from what its tables say: fixed pitch in `post` (or a monospaced PANOSE proportion) is
 * monospace; otherwise the OS/2 family class, then the PANOSE serif style, tell serif from sans. Undefined when none of
 * them says (class 0 and PANOSE "any", as many fonts ship), or when they describe a script, ornamental or symbol face.
 */
export function fontCategory(os2: Buffer | undefined, post: Buffer | undefined): FontCategory | undefined {
  // PANOSE's ten bytes start at 32. Its other bytes describe Latin text (family kind 2), or nothing in particular
  // when the kind is 0 ("any"): Roboto Mono sets only its monospaced proportion (9).
  const panose = os2 && os2.length >= 42 && (os2[32] === 2 || os2[32] === 0) ? os2.subarray(32, 42) : undefined;
  if ((post && post.length >= 16 && post.readUInt32BE(12) !== 0) || panose?.[3] === 9) return 'monospace';
  const familyClass = os2 && os2.length >= 32 ? os2[30] : 0;
  if ([1, 2, 3, 4, 5, 7].includes(familyClass)) return 'serif';
  if (familyClass === 8) return 'sans-serif';
  if (familyClass) return undefined;
  // The serif style means this only for Latin text.
  const serifStyle = panose?.[0] === 2 ? panose[1] : 0;
  if (serifStyle >= 2 && serifStyle <= 10) return 'serif';
  if (serifStyle >= 11 && serifStyle <= 15) return 'sans-serif';
  return undefined;
}

/**
 * The OS/2 weight classes each weight word in a legacy family name (name ID 1) stands for: its CSS weight, and for Thin
 * and Extra Light the 250 and 275 that older Windows-compatible fonts use. Words for the regular weight ("Regular",
 * "Normal", "Book") are left out: a family already has a regular face, so such a file is another design, not a face
 * the family lacks.
 */
const WEIGHT_WORDS: Record<string, number[]> = {
  thin: [100, 250],
  hairline: [100],
  extralight: [200, 275],
  ultralight: [200, 275],
  light: [300],
  medium: [500],
  semibold: [600],
  demibold: [600],
  demi: [600],
  bold: [700],
  extrabold: [800],
  ultrabold: [800],
  heavy: [800, 900],
  black: [800, 900],
  extrablack: [900],
  ultrablack: [900]
};

/**
 * The family a legacy-named static font may really belong to: `family` without its trailing style word ("Italic",
 * "Oblique") and weight word ("Medium", "Semi Bold"), each taken off only when the font's own weight and slant agree,
 * the fullest strip first ("X Medium Italic" → "X", then "X Medium"). None when no trailing word agrees.
 */
function legacyFamilies(family: string, weight: number, italic: boolean): string[] {
  let words = family.split(' ');
  const out: string[] = [];
  if (words.length > 1 && /^(italic|oblique)$/i.test(words[words.length - 1])) {
    if (!italic) return [];
    words = words.slice(0, -1);
    out.push(words.join(' '));
  }
  // "SemiBold", "Semi Bold" and "Semi-Bold" are one word.
  for (const n of [2, 1]) {
    if (words.length <= n) continue;
    const word = words.slice(-n).join('').replace(/-/g, '').toLowerCase();
    if (!Object.hasOwn(WEIGHT_WORDS, word) || !WEIGHT_WORDS[word].includes(weight)) continue;
    out.unshift(words.slice(0, -n).join(' '));
    break;
  }
  return out;
}

/**
 * The alphabets a WOFF or WOFF2 font covers and a few characters to show it in, from its character map. Null when it
 * has none that can be read: coverage is only ever shown, never a reason to refuse a font.
 */
export async function fontCoverage(buf: Buffer): Promise<FontCoverage | null> {
  try {
    const cmap = (await fontTables(buf)).get('cmap');
    const has = cmap ? cmapLookup(cmap) : null;
    return has ? fontCoverageOf(has) : null;
  } catch {
    return null;
  }
}

/** Most feature records a layout table's feature list is read for: real fonts list a few hundred at most. */
const MAX_FEATURE_RECORDS = 4096;
/** Most axes a font's fvar is read for: real fonts have a handful, and the registered and custom ones together a few dozen. */
const MAX_AXES = 64;

/** The feature tags a GSUB or GPOS table (version 1) lists. Empty when it has none that can be read. */
function layoutFeatures(table: Buffer | undefined): string[] {
  if (!table || table.length < 10 || table.readUInt16BE(0) !== 1) return [];
  const list = table.readUInt16BE(6);
  // The list sits after the table's header (version 1.1's is four bytes longer), never inside it.
  const header = table.readUInt16BE(2) >= 1 ? 14 : 10;
  if (list < header || list + 2 > table.length) return [];
  const count = Math.min(table.readUInt16BE(list), MAX_FEATURE_RECORDS);
  const out = new Set<string>();
  for (let k = 0; k < count; k++) {
    const r = list + 2 + k * 6;
    if (r + 6 > table.length) break;
    const tag = table.toString('latin1', r, r + 4);
    if (isTag(tag)) out.add(tag);
  }
  return [...out];
}

/** The most of one name string read: an axis's name is a word or two. */
const MAX_NAME_BYTES = 200;

/**
 * A font's name records by ID, found once and decoded only when asked for: the first a Windows or Unicode record gives,
 * else a Macintosh one, at most MAX_NAME_BYTES of it.
 */
function nameIndex(name: Buffer | undefined): (id: number) => string | null {
  if (!name || name.length < 6) return () => null;
  const count = Math.min(name.readUInt16BE(2), Math.floor((name.length - 6) / 12));
  const strings = name.readUInt16BE(4);
  const unicode = new Map<number, [number, number]>();
  const mac = new Map<number, [number, number]>();
  for (let k = 0; k < count; k++) {
    const r = 6 + k * 12;
    const platform = name.readUInt16BE(r);
    const id = name.readUInt16BE(r + 6);
    const length = name.readUInt16BE(r + 8);
    const offset = strings + name.readUInt16BE(r + 10);
    if (offset + length > name.length) continue;
    if ((platform === 3 || platform === 0) && !unicode.has(id) && length % 2 === 0) unicode.set(id, [offset, length]);
    else if (platform === 1 && !mac.has(id)) mac.set(id, [offset, length]);
  }
  return (id) => {
    const u = unicode.get(id);
    if (u) {
      const raw = Buffer.from(name.subarray(u[0], u[0] + Math.min(u[1], MAX_NAME_BYTES)));
      raw.swap16();
      return raw.toString('utf16le').trim();
    }
    const m = mac.get(id);
    return m ? name.toString('latin1', m[0], m[0] + Math.min(m[1], MAX_NAME_BYTES)).trim() : null;
  };
}

/**
 * A variable font's axes, from its `fvar` table, named from its `name` table where it names them. An axis the font
 * marks hidden (flag 1), one it means to be set only through another, is kept marked, so a saved value on it is known
 * to be the font's, but offered no slider.
 */
function fontAxes(fvar: Buffer | undefined, name: Buffer | undefined): FontAxis[] {
  if (!fvar || fvar.length < 16) return [];
  const at = fvar.readUInt16BE(4);
  const count = Math.min(fvar.readUInt16BE(8), MAX_AXES);
  const size = fvar.readUInt16BE(10);
  if (size < 20) return [];
  const named = nameIndex(name);
  const fixed = (o: number) => fvar.readInt32BE(o) / 65536;
  const seen = new Set<string>();
  const out: FontAxis[] = [];
  for (let k = 0; k < count; k++) {
    const a = at + k * size;
    if (a + 20 > fvar.length) break;
    const tag = fvar.toString('latin1', a, a + 4);
    if (!isTag(tag) || seen.has(tag)) continue;
    seen.add(tag);
    const min = fixed(a + 4);
    const def = fixed(a + 8);
    const max = fixed(a + 12);
    if (!(min <= def && def <= max) || min === max) continue;
    const clean = named(fvar.readUInt16BE(a + 18))
      ?.replace(/[^\p{L}\p{N} _-]/gu, '')
      .trim()
      .slice(0, 40);
    const hidden = (fvar.readUInt16BE(a + 16) & 1) === 1;
    out.push({ tag, min, max, default: def, ...(clean ? { name: clean } : {}), ...(hidden ? { hidden: true as const } : {}) });
  }
  return out;
}

/**
 * The OpenType features a WOFF or WOFF2 font's layout tables (GSUB and GPOS) list and its variable axes (#4527). Null
 * when its tables cannot be read: like coverage, it is only ever shown, never a reason to refuse a font.
 */
export async function fontTypography(buf: Buffer): Promise<FontTypography | null> {
  try {
    const tables = await fontTables(buf, ['name', 'fvar', 'GSUB', 'GPOS']);
    const features = [...new Set([...layoutFeatures(tables.get('GSUB')), ...layoutFeatures(tables.get('GPOS'))])].sort();
    return { features, axes: fontAxes(tables.get('fvar'), tables.get('name')) };
  } catch {
    return null;
  }
}

/** The Unicode subtables of a character map that are read. */
const MAX_SUBTABLES = 4;

/**
 * Whether a font's character map (`cmap`) gives a code point a glyph, from its Unicode subtables in format 4 (the
 * Basic Multilingual Plane) or 12 (every plane). Null when it has neither, or they are malformed.
 */
export function cmapLookup(cmap: Buffer): ((codePoint: number) => boolean) | null {
  const lookups: Array<(cp: number) => boolean> = [];
  try {
    const count = cmap.readUInt16BE(2);
    const seen = new Set<number>();
    for (let k = 0; k < count; k++) {
      const platform = cmap.readUInt16BE(4 + k * 8);
      const encoding = cmap.readUInt16BE(6 + k * 8);
      const at = cmap.readUInt32BE(8 + k * 8);
      // Unicode (0), or Windows Unicode BMP (3, 1) and full repertoire (3, 10); several records may share a subtable.
      if (!(platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10))) || seen.has(at)) continue;
      // Real fonts have a few; each one read is asked about every character a sample looks for.
      if (seen.size === MAX_SUBTABLES) break;
      seen.add(at);
      const format = cmap.readUInt16BE(at);
      if (format === 4) lookups.push(format4(cmap, at));
      else if (format === 12) lookups.push(format12(cmap, at));
    }
  } catch {
    return null;
  }
  if (!lookups.length) return null;
  return (cp) => lookups.some((has) => has(cp));
}

/** Segments ending at `endCode[i]`, each mapping by a delta or through the glyph ID array, read within the subtable. */
function format4(t: Buffer, at: number): (cp: number) => boolean {
  const segs = t.readUInt16BE(at + 6) / 2;
  const ends = at + 14;
  const starts = ends + segs * 2 + 2;
  const deltas = starts + segs * 2;
  const offsets = deltas + segs * 2;
  if (offsets + segs * 2 > t.length) throw new RangeError('cmap format 4 is cut short');
  // Its length is 16 bits, which a large subtable wraps: one too short for its own arrays is read to the table's end.
  const declared = at + t.readUInt16BE(at + 2);
  const end = declared >= offsets + segs * 2 ? Math.min(t.length, declared) : t.length;
  return (cp) => {
    if (cp > 0xffff) return false;
    // The first segment ending at or after the code point (end codes rise).
    let lo = 0;
    let hi = segs;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (t.readUInt16BE(ends + mid * 2) < cp) lo = mid + 1;
      else hi = mid;
    }
    if (lo === segs) return false;
    const start = t.readUInt16BE(starts + lo * 2);
    if (start > cp) return false;
    const delta = t.readUInt16BE(deltas + lo * 2);
    const offsetAt = offsets + lo * 2;
    const offset = t.readUInt16BE(offsetAt);
    if (!offset) return ((cp + delta) & 0xffff) !== 0;
    const glyphAt = offsetAt + offset + (cp - start) * 2;
    if (glyphAt + 2 > end) return false;
    const glyph = t.readUInt16BE(glyphAt);
    return glyph !== 0 && ((glyph + delta) & 0xffff) !== 0;
  };
}

/** Groups of consecutive code points mapped to consecutive glyphs, read within the subtable. */
function format12(t: Buffer, at: number): (cp: number) => boolean {
  const groups = t.readUInt32BE(at + 12);
  if (at + 16 + groups * 12 > Math.min(t.length, at + t.readUInt32BE(at + 4))) throw new RangeError('cmap format 12 is cut short');
  return (cp) => {
    // The last group starting at or before the code point (start codes rise).
    let lo = 0;
    let hi = groups;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (t.readUInt32BE(at + 16 + mid * 12) <= cp) lo = mid + 1;
      else hi = mid;
    }
    if (!lo) return false;
    const e = at + 16 + (lo - 1) * 12;
    const start = t.readUInt32BE(e);
    return cp <= t.readUInt32BE(e + 4) && t.readUInt32BE(e + 8) + (cp - start) !== 0;
  };
}
