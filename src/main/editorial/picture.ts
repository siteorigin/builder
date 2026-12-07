/**
 * A contributor's attached picture made safe to stage (#4329): run in the media worker, so the editor's main process
 * never decodes what a stranger sent. Only a JPEG, PNG or WebP that is the kind it says, by its bytes, whose structure
 * is whole, whose private metadata (where it was taken, the camera and software that made it) cleanPhoto can take out,
 * and whose cleaned bytes decode whole, every pixel of every frame, to no more than MAX_ATTACHMENT_PIXELS. What is
 * staged is exactly the bytes that were decoded: nothing is changed after the check. So the decoder sees every picture
 * the file holds, an animated PNG (whose frames it would not read) is refused, and a JPEG's gain map and any other
 * image its Multi-Picture index lists are left out.
 */
import sharp from 'sharp';
import { ATTACHMENT_MEDIA_TYPES, MAX_ATTACHMENT_PIXELS, type AttachmentMediaType } from '@shared/editorial/limits';
import { imageInfo, imageProblem, isAnimatedPng } from '../project/media';
import { cleanPhoto, sniffImageType } from '../project/photo-metadata';

/** A picture ready to stage: its cleaned bytes, their kind and size (one frame's), and what private metadata was taken out. */
export interface SanitizedPicture {
  data: Buffer;
  mediaType: AttachmentMediaType;
  width: number;
  height: number;
  location: boolean;
  device: boolean;
}

/** A picture made safe, or why it is refused, in the author's words. */
export type SanitizeResult = { ok: true; picture: SanitizedPicture } | { ok: false; reason: string };

const FORMATS: Record<AttachmentMediaType, string> = { 'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp' };
const isAttachmentType = (t: unknown): t is AttachmentMediaType => (ATTACHMENT_MEDIA_TYPES as readonly unknown[]).includes(t);
const refuse = (reason: string): SanitizeResult => ({ ok: false, reason });
const TOO_LARGE = `The picture is larger than ${MAX_ATTACHMENT_PIXELS / 1_000_000} megapixels.`;

/** The pixels of one frame and how many frames, by the decoder's reading of the header: null when they are not plausible. */
async function frames(buf: Buffer, mediaType: AttachmentMediaType): Promise<{ width: number; height: number; pages: number } | null> {
  // Header only: no pixel is decoded, so the limit that guards a decode is not needed yet.
  const meta = await sharp(buf, { limitInputPixels: false, pages: -1 }).metadata();
  if (meta.format !== FORMATS[mediaType]) return null;
  const pages = meta.pages ?? 1;
  const width = meta.width;
  const height = meta.pageHeight ?? meta.height;
  const ok = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
  return ok(width) && ok(height) && ok(pages) ? { width, height, pages } : null;
}

/** Whether two readings of a picture's size agree, whichever way round its EXIF turns it. */
const sameSize = (a: { width: number; height: number }, b: { width: number; height: number }) =>
  Math.min(a.width, a.height) === Math.min(b.width, b.height) && Math.max(a.width, a.height) === Math.max(b.width, b.height);

/** `buf`, attached as `mediaType`, made safe to stage, or why not. Never throws. */
export async function sanitizeContributorPicture(buf: Buffer, mediaType: string): Promise<SanitizeResult> {
  try {
    if (!isAttachmentType(mediaType)) return refuse('Only JPEG, PNG and WebP pictures can be attached.');
    if (sniffImageType(buf) !== mediaType) return refuse('The picture is not the kind of file it says it is.');
    if (imageProblem(buf, mediaType)) return refuse('The picture is damaged or incomplete.');
    if (mediaType === 'image/png' && isAnimatedPng(buf)) return refuse('Animated PNG pictures cannot be attached.');
    // Measured by the file's own header before the decoder is given it: a small file can describe an enormous picture,
    // and the decoder sets aside an animated WebP's whole canvas just reading its header.
    const header = imageInfo(buf, mediaType);
    if (!header) return refuse('The picture could not be read.');
    if (header.width * header.height > MAX_ATTACHMENT_PIXELS) return refuse(TOO_LARGE);
    // Cleaned before the decoder reads anything of it, so it never sees what is taken out (a gain map included).
    const cleaned = cleanPhoto(buf, { embedded: false });
    // Null never means there was nothing to remove: such a file is never staged as it is.
    if (!cleaned) return refuse('The picture’s private details, such as where it was taken, could not be removed.');
    const data = cleaned.data;
    const kept = imageInfo(data, mediaType);
    if (
      sniffImageType(data) !== mediaType ||
      imageProblem(data, mediaType) ||
      (mediaType === 'image/png' && isAnimatedPng(data)) ||
      !kept ||
      !sameSize(kept, header)
    )
      return refuse('The picture could not be read.');
    const after = await frames(data, mediaType).catch(() => null);
    if (!after) return refuse('The picture could not be read.');
    // Every frame counted before anything is decoded.
    if (after.width * after.height * after.pages > MAX_ATTACHMENT_PIXELS) return refuse(TOO_LARGE);
    // Every pixel of every frame of the very bytes to be staged, at full size: never a shrunk decode, which reads less
    // of a JPEG than is there, nor the first frame alone. The decoder holds to the same ceiling itself. A JPEG decoder
    // only warns of a scan that ends early, and makes up the rest: for a stranger's picture, that is a failure too.
    const failOn = mediaType === 'image/jpeg' ? 'warning' : 'error';
    const decoded = await sharp(data, { limitInputPixels: MAX_ATTACHMENT_PIXELS, failOn, pages: -1 })
      .raw()
      .toBuffer({ resolveWithObject: true })
      .catch((e: unknown) => e as Error);
    if (decoded instanceof Error) return refuse(/pixel limit/i.test(decoded.message) ? TOO_LARGE : 'The picture could not be decoded.');
    const { width, height } = decoded.info;
    if (width !== after.width || height !== after.height * after.pages || width * height > MAX_ATTACHMENT_PIXELS)
      return refuse('The picture could not be decoded.');
    return {
      ok: true,
      picture: { data, mediaType, width: after.width, height: after.height, location: cleaned.location, device: cleaned.device }
    };
  } catch {
    return refuse('The picture could not be read.');
  }
}
