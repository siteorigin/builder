import type { AttachmentMediaType } from '../../src/shared/editorial/limits';

/**
 * A picture's size read from its file's header, before anything decodes it (a small file can describe an enormous
 * picture), as the owner's Builder reads it (src/main/project/media.ts): a JPEG's first frame, a PNG's header (and
 * whether it is animated), a WebP's canvas and how many frames it holds. No DOM: the writer's page and Node read it
 * alike.
 */

/** One frame's size and how many frames, from a picture's header. */
export interface PictureHeader {
  width: number;
  height: number;
  frames: number;
}

const u16be = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1];
const u32be = (b: Uint8Array, i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const u16le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u24le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const u32le = (b: Uint8Array, i: number) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
const ascii = (b: Uint8Array, i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));

/** A JPEG's frame size, from its first start-of-frame segment. */
function jpegHeader(b: Uint8Array): PictureHeader | null {
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xff) {
      i++;
      continue;
    }
    // Markers without a length: the start of the image, restarts, and the standalone TEM.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = u16be(b, i + 2);
    if (length < 2) return null;
    // Every start-of-frame marker: C0-CF but for DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (i + 9 > b.length) return null;
      return { height: u16be(b, i + 5), width: u16be(b, i + 7), frames: 1 };
    }
    i += 2 + length;
  }
  return null;
}

/** A PNG's size, or 'animated' for one with an animation control chunk before its image data. */
function pngHeader(b: Uint8Array): PictureHeader | 'animated' | null {
  if (b.length < 24 || ascii(b, 12, 4) !== 'IHDR') return null;
  const header = { width: u32be(b, 16), height: u32be(b, 20), frames: 1 };
  for (let i = 8; i + 8 <= b.length;) {
    const type = ascii(b, i + 4, 4);
    if (type === 'acTL') return 'animated';
    if (type === 'IDAT' || type === 'IEND') return header;
    i += 12 + u32be(b, i);
  }
  return header;
}

/** A WebP's canvas and, for an animation, how many frames it holds. */
function webpHeader(b: Uint8Array): PictureHeader | null {
  if (b.length < 30 || ascii(b, 0, 4) !== 'RIFF' || ascii(b, 8, 4) !== 'WEBP') return null;
  const first = ascii(b, 12, 4);
  if (first === 'VP8 ') return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff, frames: 1 };
  if (first === 'VP8L') {
    const bits = u32le(b, 21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1, frames: 1 };
  }
  if (first !== 'VP8X') return null;
  const width = 1 + u24le(b, 24);
  const height = 1 + u24le(b, 27);
  if (!(b[20] & 0x02)) return { width, height, frames: 1 };
  let frames = 0;
  for (let i = 12; i + 8 <= b.length;) {
    if (ascii(b, i, 4) === 'ANMF') frames++;
    const size = u32le(b, i + 4);
    i += 8 + size + (size & 1);
  }
  return { width, height, frames: Math.max(frames, 1) };
}

/** A picture's size from its header, 'animated' for an animated PNG, or null when the header cannot be read. */
export function pictureHeader(bytes: Uint8Array, type: AttachmentMediaType): PictureHeader | 'animated' | null {
  try {
    const header = type === 'image/jpeg' ? jpegHeader(bytes) : type === 'image/png' ? pngHeader(bytes) : webpHeader(bytes);
    if (header === 'animated' || header === null) return header;
    return header.width > 0 && header.height > 0 ? header : null;
  } catch {
    return null;
  }
}

/** A file name as a submission may carry it: no control characters or slashes, at most 200 characters. */
export function attachmentName(name: string, type: AttachmentMediaType): string {
  const clean = name
    .replace(/[\u0000-\u001f\u007f/\\]/g, '_')
    .trim()
    .slice(0, 200);
  return clean || `photo.${type === 'image/jpeg' ? 'jpg' : type === 'image/png' ? 'png' : 'webp'}`;
}
