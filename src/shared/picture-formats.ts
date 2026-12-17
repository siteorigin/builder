/**
 * The formats a library picture's responsive copies are stored in. A copy's format is its file's extension (the
 * importer names every copy), so an asset record lists only each copy's width and file.
 */

export type CopyMime = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/avif';

/** The extension a copy in each format is stored under. */
export const COPY_EXTENSIONS: Record<CopyMime, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif'
};

/** Whether a picture of this type can have responsive copies at all. */
export const isCopyMime = (mime: unknown): mime is CopyMime => typeof mime === 'string' && Object.hasOwn(COPY_EXTENSIONS, mime);

/** The format a copy's file is in, by its extension; null for a file that is no copy's. */
export function copyMime(file: unknown): CopyMime | null {
  const ext = typeof file === 'string' ? /\.([a-z0-9]+)$/i.exec(file)?.[1]?.toLowerCase() : undefined;
  if (!ext) return null;
  return (Object.keys(COPY_EXTENSIONS) as CopyMime[]).find((m) => COPY_EXTENSIONS[m] === ext) ?? null;
}

/** The formats a page offers before a picture's own, best first: a browser takes the first it can show. */
export const MODERN_FORMATS = ['image/avif', 'image/webp'] as const satisfies readonly CopyMime[];

/**
 * Decoding allocates by pixel count, which a small file can inflate: a picture larger than this is never decoded, so
 * no web-sized or responsive copy can be made of it and the library refuses it.
 */
export const MAX_VARIANT_PIXELS = 100_000_000;

/** The largest photo the library reads to make a web-sized copy of; what it stores is still held to 25 MB. */
export const CONVERT_MAX_BYTES = 64 * 1024 * 1024;

/** TIFF images, converted by the media worker itself (#4639). */
export const TIFF_EXTENSIONS = ['tif', 'tiff'];

/** Phone photos, which only the platform's own converter decodes (photo-convert.ts): there is none but on macOS. */
export const HEIC_EXTENSIONS = ['heic', 'heif'];

/**
 * Pictures browsers can't show, by extension, that the library stores a web-sized JPEG or PNG copy of instead (#230):
 * phone photos (HEIC) and TIFF images. Adding one to Assets and importing a post that shows one both convert it (#5603).
 */
export const CONVERTED_PICTURE_EXTENSIONS = [...HEIC_EXTENSIONS, ...TIFF_EXTENSIONS];

/** The same picture choices in Assets and a page folder attached to Chat. */
export const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'svg'];
export const IMPORT_IMAGE_EXTENSIONS = [...IMAGE_EXTENSIONS, ...CONVERTED_PICTURE_EXTENSIONS];

/** Whether a file, by its name or its extension (".heic" or "heic"), is a picture the library converts. */
export const isConvertedPicture = (name: string): boolean =>
  CONVERTED_PICTURE_EXTENSIONS.includes(/(?:^|\.)([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '');

/** Whether a picture of these recorded dimensions is too large for the library to make copies of (an SVG never is). */
export const overPixelLimit = (mime: unknown, width: unknown, height: unknown): boolean =>
  mime !== 'image/svg+xml' && typeof width === 'number' && typeof height === 'number' && width * height > MAX_VARIANT_PIXELS;

/** The formats a library image can be converted to in place (#4635), best first: AVIF is the default choice. */
export type ConvertMime = (typeof MODERN_FORMATS)[number];

export const CONVERT_LABELS: Record<ConvertMime, string> = { 'image/avif': 'AVIF', 'image/webp': 'WebP' };

export const isConvertMime = (mime: unknown): mime is ConvertMime => mime === 'image/avif' || mime === 'image/webp';

/**
 * The formats a library image could be converted to in place (#4635), as far as its record tells: a JPEG, PNG, WebP
 * or AVIF picture of a known size directly in static/assets/, within the pixels the library decodes, offered every
 * modern format but its own. Whether it is a still picture is only known from its bytes, which the conversion checks.
 */
export function convertTargets(a: { kind?: string; mime: string; file: string; width?: number; height?: number }): ConvertMime[] {
  if (
    a.kind !== 'image' ||
    !isCopyMime(a.mime) ||
    !/^static\/assets\/[^/\\]+$/.test(a.file) ||
    !(typeof a.width === 'number' && a.width > 0 && typeof a.height === 'number' && a.height > 0) ||
    overPixelLimit(a.mime, a.width, a.height)
  )
    return [];
  // A WebP is at most 16,383 pixels on either side.
  return MODERN_FORMATS.filter((m) => m !== a.mime && (m !== 'image/webp' || Math.max(a.width!, a.height!) <= WEBP_MAX_SIDE));
}

/** The longest side a WebP can have. */
export const WEBP_MAX_SIDE = 16_383;
