/**
 * What a paste into Assets brings (#4641): pictures on the clipboard (a screenshot, an image copied from a browser, a
 * picture file copied in the system's file manager), or the web addresses of pictures, one a line. The panel imports them as
 * it imports a drop or an import from URL; anything else is said, and nothing is added.
 */
import { MAX_URL_IMAGES } from '@shared/api';

/** The most a paste into Assets brings at once: as many as one import from the web takes. */
export const MAX_ASSETS_PASTE = MAX_URL_IMAGES;

/** The largest picture with no file of its own that is written for the importer (MAX_PASTED_BYTES, pasted-images.ts). */
export const MAX_PASTE_BYTES = 64 * 1024 * 1024;

/** The pictures with no file of their own the staging in the main process writes (pasted-images.ts). */
const STAGED_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']);

/** As much of a paste's clipboard data (a DataTransfer) as readAssetsPaste reads. */
export interface AssetsPasteData<F> {
  files: ArrayLike<F>;
  items: ArrayLike<{ kind: string; type: string; getAsFile(): F | null }>;
  getData(format: string): string;
}

/**
 * The paste as Assets takes it: pictures (each copied one by its path, and each with no file of its own) or web
 * addresses, or why there is nothing to import. `pathOf` gives a copied file's path, or '' for a picture with no file.
 */
export type AssetsPaste<F> =
  { kind: 'files'; files: Array<{ file: F; path: string }> } | { kind: 'urls'; urls: string[] } | { kind: 'problem'; message: string };

/** A picture file the importer takes, by its extension. */
const PICTURE_FILE = /\.(?:jpe?g|png|gif|webp|avif|svg|heic|heif)$/i;

const NOTHING = 'There’s no image to paste. Copy an image, or the web address of one, and paste it here.';

export function readAssetsPaste<F extends { type: string; size?: number }>(
  data: AssetsPasteData<F>,
  pathOf: (f: F) => string
): AssetsPaste<F> {
  let files = Array.from(data.files);
  // Some pictures come only as clipboard items, never in the file list.
  if (!files.length)
    files = Array.from(data.items).flatMap((i) => {
      const f = i.kind === 'file' ? i.getAsFile() : null;
      return f ? [f] : [];
    });
  if (files.length) {
    if (files.length > MAX_ASSETS_PASTE)
      return {
        kind: 'problem',
        message: `Paste up to ${MAX_ASSETS_PASTE} images at a time. ${files.length} were pasted, so none were added.`
      };
    const found = files.map((file) => ({ file, path: pathOf(file) || '' }));
    // A copied picture is imported where it is; one with no file is written for the importer first. Assets takes only
    // pictures by paste: a copied document or font is added with its own tab's Add, or dropped. A copied file the
    // system gives no picture type (a HEIC, at times) is known by its extension, and the importer checks what it holds.
    if (found.some((f) => !f.file.type.startsWith('image/') && !(f.path && PICTURE_FILE.test(f.path))))
      return { kind: 'problem', message: 'Only images can be pasted into Assets. Add other files with Add, or drop them here.' };
    if (found.some((f) => !f.path && !STAGED_TYPES.has(f.file.type)))
      return {
        kind: 'problem',
        message: 'Only PNG, JPEG, GIF, WebP and AVIF images can be pasted. Save the image as a file, then add it.'
      };
    // Refused before a byte of it is read: the main process would refuse it anyway.
    if (found.some((f) => !f.path && (f.file.size ?? 0) > MAX_PASTE_BYTES))
      return {
        kind: 'problem',
        message: `The pasted image is larger than ${MAX_PASTE_BYTES / 1024 / 1024} MB. Save it as a file, then add it.`
      };
    return { kind: 'files', files: found };
  }
  // Some apps give a link only as a URI list, whose lines starting with # are comments.
  const text =
    data.getData('text/plain').trim() ||
    data
      .getData('text/uri-list')
      .split(/\r?\n/)
      .filter((l) => !l.startsWith('#'))
      .join('\n')
      .trim();
  if (!text) return { kind: 'problem', message: NOTHING };
  const lines = [
    ...new Set(
      text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
    )
  ];
  if (!lines.every(isWebAddress))
    return {
      kind: 'problem',
      message:
        lines.length === 1 && /^[a-z][a-z\d+.-]*:/i.test(lines[0]) && !/^https?:/i.test(lines[0])
          ? 'Only addresses starting with https:// or http:// can be pasted into Assets.'
          : 'Only images, and the web addresses of images (one a line), can be pasted into Assets.'
    };
  if (lines.length > MAX_ASSETS_PASTE)
    return {
      kind: 'problem',
      message: `Paste up to ${MAX_ASSETS_PASTE} addresses at a time. ${lines.length} were pasted, so none were added.`
    };
  return { kind: 'urls', urls: lines };
}

/** A whole http(s) address, written out, with no space or bracket in it: never a sentence that starts with one. */
function isWebAddress(line: string): boolean {
  if (!/^https?:\/\//i.test(line) || /[\s<>"]/.test(line) || !URL.canParse(line)) return false;
  const { protocol } = new URL(line);
  return protocol === 'https:' || protocol === 'http:';
}

/** Input types whose paste is not text: a paste there is the panel's. */
const NOT_TEXT = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit']);

/** As much of an element as editsText reads: the DOM's, without needing its types where none are. */
type Place = { closest?: (selector: string) => { tagName: string; type?: string } | null } | null;

/**
 * Whether a paste aimed at `el` edits text (the search, a name, a description, alt text, any field in a dialog): left
 * to the browser, never taken for Assets.
 */
export function editsText(el: unknown): boolean {
  const at = el as Place;
  if (typeof at?.closest !== 'function') return false;
  const field = at.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
  if (!field) return false;
  return field.tagName !== 'INPUT' || !NOT_TEXT.has(field.type ?? 'text');
}
