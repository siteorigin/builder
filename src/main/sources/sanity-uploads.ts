/**
 * A local file an author uploads to a Sanity source's assets (#4653), as the main process reads and checks it before
 * the sync worker sends it: a regular file, never a link, of a kind the detail holds by its name and by its first bytes
 * alike, within a size, and holding none of the user's secrets in its name or its bytes. What is sent is exactly the
 * bytes checked.
 */
import { basename, extname } from 'node:path';
import { openRegularFile, readAtMost } from '../regular-file';
import { headIs } from '../media-hosts/service';
import {
  MAX_SANITY_FILE_BYTES,
  MAX_SANITY_IMAGE_BYTES,
  SANITY_FILE_UPLOADS,
  SANITY_IMAGE_UPLOADS,
  type SanityAssetKind
} from '@shared/sanity-assets';
import { holdsSecret, pictureHoldsSecret } from './sync';

/** A file read and checked, ready to upload. */
interface CheckedUpload {
  asset: SanityAssetKind;
  /** The file's own name, as Sanity keeps it. */
  name: string;
  /** The media type it is, by its name and its bytes. */
  type: string;
  bytes: Buffer;
}

/** The longest file name sent. */
const MAX_NAME = 200;

/** What the chooser offers for a detail of `asset`. */
export const uploadFilters = (asset: SanityAssetKind) => [
  asset === 'image'
    ? { name: 'Pictures', extensions: Object.keys(SANITY_IMAGE_UPLOADS) }
    : { name: 'Recordings', extensions: Object.keys(SANITY_FILE_UPLOADS) }
];

/** Whether `bytes` are a file of extension `ext`, by the signature its kind starts with. */
function bytesAre(ext: string, bytes: Buffer): boolean {
  const head = bytes.subarray(0, 64);
  const as = ext === 'jpeg' ? 'jpg' : ext === 'oga' || ext === 'opus' ? 'ogg' : ext;
  return headIs(as, head) === true;
}

/**
 * The file at `path` read and checked as an upload for a detail of `asset`, against the user's secrets `secrets`; or
 * why it cannot be uploaded, in the author's words.
 */
export async function readUpload(
  path: string,
  asset: SanityAssetKind,
  secrets: readonly string[]
): Promise<{ ok: true; upload: CheckedUpload } | { ok: false; message: string }> {
  const name = basename(path).normalize('NFC');
  const ext = extname(name).slice(1).toLowerCase();
  const types = asset === 'image' ? SANITY_IMAGE_UPLOADS : SANITY_FILE_UPLOADS;
  const kinds = asset === 'image' ? 'JPEG, PNG, GIF and WebP' : 'MP3, M4A, WAV, Ogg, Opus and FLAC';
  // A drawing is never uploaded from here: the collection's sync takes only photos' kinds of picture, so a document
  // naming one would stop the collection syncing once it is published.
  if (asset === 'image' && ext === 'svg')
    return {
      ok: false,
      message: `SVG drawings are not uploaded here: the collection’s sync takes ${kinds} pictures. Choose one of those.`
    };
  if (!Object.hasOwn(types, ext)) return { ok: false, message: `Choose ${asset === 'image' ? 'a picture' : 'a recording'}: ${kinds}.` };
  if (!name || name.length > MAX_NAME || /[\0-\x1f\x7f]/.test(name))
    return { ok: false, message: 'Its file name is too long, or holds characters that cannot be sent. Rename it and try again.' };
  const max = asset === 'image' ? MAX_SANITY_IMAGE_BYTES : MAX_SANITY_FILE_BYTES;
  const tooLarge = `It is larger than ${max / 1024 / 1024} MB, the most uploaded from here. Make it smaller, or upload it in Sanity Studio.`;
  let bytes: Buffer;
  try {
    const { handle, stat } = await openRegularFile(path);
    try {
      if (stat.size > max) return { ok: false, message: tooLarge };
      const read = await readAtMost(handle, stat.size, max);
      if (!read) return { ok: false, message: tooLarge };
      if (read.length !== stat.size) return { ok: false, message: 'It changed while it was being read. Try again.' };
      bytes = read;
    } finally {
      await handle.close().catch(() => undefined);
    }
  } catch {
    return { ok: false, message: 'It could not be read. Check it is a file you can open, and try again.' };
  }
  if (!bytes.length) return { ok: false, message: 'It is empty.' };
  if (!bytesAre(ext, bytes)) return { ok: false, message: `It is not the ${ext.toUpperCase()} file its name says it is.` };
  const upload: CheckedUpload = { asset, name, type: types[ext], bytes };
  return uploadHoldsSecret(upload, secrets) ? { ok: false, message: HOLDS_SECRET } : { ok: true, upload };
}

/** What an upload holding a secret is told. */
export const HOLDS_SECRET = 'It holds one of your secrets, in its name or its contents, so it is not uploaded.';

/**
 * Whether an upload holds one of `secrets`: in its name, in its bytes as they are and in a PNG's text (as a sync's
 * pictures are checked), and in its bytes as UTF-16 text, as a picture's or a recording's metadata may write it.
 */
export function uploadHoldsSecret(upload: Pick<CheckedUpload, 'name' | 'bytes'>, secrets: readonly string[]): boolean {
  if (holdsSecret(upload.name, secrets) || pictureHoldsSecret(upload.bytes, secrets)) return true;
  return secrets.some(
    (v) =>
      v.length >= MIN_SECRET &&
      (upload.bytes.includes(Buffer.from(v, 'utf16le')) || upload.bytes.includes(Buffer.from(v, 'utf16le').swap16()))
  );
}

/** The shortest secret looked for in a file's bytes as UTF-16, as the other checks look for one. */
const MIN_SECRET = 8;
