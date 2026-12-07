import { newId } from '../../src/shared/editorial/bytes';
import { sniffImageType } from '../../src/shared/editorial/envelope';
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_PIXELS,
  MAX_ATTACHMENT_TOTAL_BYTES,
  MAX_ATTACHMENTS,
  type AttachmentMediaType
} from '../../src/shared/editorial/limits';
import type { DraftAttachment } from './db';

/**
 * A writer's photos, checked here as the owner's Builder will check them (src/main/editorial/picture.ts) so a photo
 * this page takes is one the owner can stage: a JPEG, PNG or WebP by its own bytes, within the protocol's counts and
 * sizes, and at most 24 megapixels counting every frame of an animation, read from the file's header before anything
 * is decoded (a small file can describe an enormous picture). An animated PNG is refused outright, as Builder refuses
 * it. The photo's bytes are kept exactly as the writer chose them; only the sealed copy ever leaves the browser.
 */

export const MB = 1024 * 1024;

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

export type PhotoCheck = { ok: true; attachment: DraftAttachment; blob: Blob } | { ok: false; problem: string };

/**
 * Check one file the writer chose against the photos the draft already holds, and read what the draft keeps of it.
 * Decodes it once (after its header passed) to be sure this browser can show it, then lets the decoded copy go.
 */
export async function checkPhoto(file: File, held: readonly DraftAttachment[]): Promise<PhotoCheck> {
  const label = file.name || 'The picture';
  if (held.length >= MAX_ATTACHMENTS) return { ok: false, problem: `A submission carries at most ${MAX_ATTACHMENTS} photos.` };
  if (file.size === 0) return { ok: false, problem: `${label} is empty.` };
  if (file.size > MAX_ATTACHMENT_BYTES) return { ok: false, problem: `${label} is larger than ${MAX_ATTACHMENT_BYTES / MB} MB.` };
  const total = held.reduce((n, a) => n + a.bytes, 0) + file.size;
  if (total > MAX_ATTACHMENT_TOTAL_BYTES)
    return { ok: false, problem: `The photos would come to more than ${MAX_ATTACHMENT_TOTAL_BYTES / MB} MB together.` };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = sniffImageType(bytes);
  if (!type) return { ok: false, problem: `${label} is not a JPEG, PNG or WebP picture.` };
  const header = pictureHeader(bytes, type);
  if (header === 'animated') return { ok: false, problem: `${label} is an animated PNG, which cannot be attached.` };
  if (!header) return { ok: false, problem: `${label} is damaged or incomplete.` };
  if (header.width * header.height * header.frames > MAX_ATTACHMENT_PIXELS)
    return { ok: false, problem: `${label} is larger than ${MAX_ATTACHMENT_PIXELS / 1_000_000} megapixels.` };
  const blob = new Blob([bytes], { type });
  let width = header.width;
  let height = header.height;
  try {
    // As it is shown: turned as its EXIF says.
    const bitmap = await createImageBitmap(blob);
    width = bitmap.width;
    height = bitmap.height;
    bitmap.close();
  } catch {
    return { ok: false, problem: `${label} could not be read by this browser.` };
  }
  return {
    ok: true,
    blob,
    attachment: { attachmentId: newId(), name: attachmentName(file.name, type), mediaType: type, bytes: bytes.length, width, height }
  };
}
