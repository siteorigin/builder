import { newId } from '../../src/shared/editorial/bytes';
import { sniffImageType } from '../../src/shared/editorial/envelope';
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_PIXELS,
  MAX_ATTACHMENT_TOTAL_BYTES,
  MAX_ATTACHMENTS
} from '../../src/shared/editorial/limits';
import type { DraftAttachment } from './db';
import { attachmentName, pictureHeader } from './picture-header';

/**
 * A writer's photos, checked here as the owner's Builder will check them (src/main/editorial/picture.ts) so a photo
 * this page takes is one the owner can stage: a JPEG, PNG or WebP by its own bytes, within the protocol's counts and
 * sizes, and at most 24 megapixels counting every frame of an animation, read from the file's header before anything
 * is decoded (a small file can describe an enormous picture). An animated PNG is refused outright, as Builder refuses
 * it. The photo's bytes are kept exactly as the writer chose them; only the sealed copy ever leaves the browser.
 */

export const MB = 1024 * 1024;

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
  // A file moved, deleted or locked since it was chosen can no longer be read: said like any other problem with it.
  const read = await file.arrayBuffer().catch(() => null);
  if (!read) return { ok: false, problem: `${label} could not be read. Choose it again.` };
  const bytes = new Uint8Array(read);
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
