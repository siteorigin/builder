/**
 * Sanity's assets (#4653): a picture or a file a document names by its asset's ID (`asset: { _ref }`), where it is on
 * Sanity's CDN, how the editor previews it, and which local files may be uploaded as one.
 */

/** A Sanity image asset's ID (`image-<hash>-<width>x<height>-<ext>`): where the file is on Sanity's CDN follows from it. */
const SANITY_IMAGE_REF = /^image-([A-Za-z0-9]+)-(\d{1,6}x\d{1,6})-([a-z0-9]{1,8})$/;
/** A Sanity file asset's ID (`file-<hash>-<ext>`). */
const SANITY_FILE_REF = /^file-([A-Za-z0-9]+)-([a-z0-9]{1,8})$/;
/** The longest asset ID taken. */
const MAX_REF = 200;

/** What an asset holds: a picture, or any other file (a recording). */
export type SanityAssetKind = 'image' | 'file';

/** Whether `ref` is the ID of an asset of `kind`. */
export const isSanityAssetRef = (ref: unknown, kind: SanityAssetKind): ref is string =>
  typeof ref === 'string' && ref.length <= MAX_REF && (kind === 'image' ? SANITY_IMAGE_REF : SANITY_FILE_REF).test(ref);

/** The asset `ref`'s address on Sanity's CDN for project `projectId`'s dataset `dataset`, or null when it is no asset's ID. */
export function sanityAssetUrl(ref: string, projectId: string, dataset: string): string | null {
  if (ref.length > MAX_REF) return null;
  const at = `${encodeURIComponent(projectId)}/${encodeURIComponent(dataset)}`;
  const image = SANITY_IMAGE_REF.exec(ref);
  if (image) return `https://cdn.sanity.io/images/${at}/${image[1]}-${image[2]}.${image[3]}`;
  const file = SANITY_FILE_REF.exec(ref);
  return file ? `https://cdn.sanity.io/files/${at}/${file[1]}.${file[2]}` : null;
}

/**
 * The address the editor previews picture `ref` at: a raster picture made small by Sanity's image pipeline, an SVG as
 * it is (a drawing is never rasterized, so no transform is asked of it). Null when it is no picture's ID.
 */
export function sanityPreviewUrl(ref: string, projectId: string, dataset: string): string | null {
  const m = SANITY_IMAGE_REF.exec(ref);
  const url = m ? sanityAssetUrl(ref, projectId, dataset) : null;
  if (!m || !url) return null;
  return m[3] === 'svg' ? url : `${url}?w=640&h=360&fit=max&auto=format`;
}

/** An asset in words, from its ID alone: its kind of file and, for a picture, its size. */
export function sanityAssetLabel(ref: string): string {
  const image = SANITY_IMAGE_REF.exec(ref);
  if (image) {
    const [w, h] = image[2].split('x');
    return image[3] === 'svg' ? 'An SVG drawing' : `A ${image[3].toUpperCase()} picture, ${w} × ${h} pixels`;
  }
  const file = SANITY_FILE_REF.exec(ref);
  return file ? `A ${file[2].toUpperCase()} file` : 'A file';
}

/** The local files uploaded as a picture, by extension, with the type Sanity is told. */
export const SANITY_IMAGE_UPLOADS: Readonly<Record<string, string>> = Object.freeze({
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml'
});

/** The local files uploaded as a file: a recording, as the collection's audio field holds one. */
export const SANITY_FILE_UPLOADS: Readonly<Record<string, string>> = Object.freeze({
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  flac: 'audio/flac'
});

/** The largest picture, and the largest file, uploaded from here. */
export const MAX_SANITY_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_SANITY_FILE_BYTES = 50 * 1024 * 1024;
