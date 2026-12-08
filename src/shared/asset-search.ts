import { assetFormat } from './asset-order';
import { fold } from './fold';
import type { AssetRecord } from './types';

// Finding and narrowing library files, the same way in Assets and in every image picker.

/** The words a search is for, folded (case and accents aside). A search of spaces alone is no search. */
export const searchTerms = (query: string): string[] => fold(query).split(/\s+/u).filter(Boolean);

const text = (v: unknown) => (typeof v === 'string' ? v : '');

// Folded once per record, not once per keystroke. A change to any file brings the editor every record as a new object,
// so a file's words are also kept by its ID, and folded again only when they changed.
const index = new WeakMap<AssetRecord, string>();
const byId = new Map<string, { words: string; folded: string }>();

/** Everything a search reads of a file, folded, a field to a line so no word runs from one field into the next. */
function indexed(a: AssetRecord): string {
  let found = index.get(a);
  if (found === undefined) {
    const file = text(a.file);
    const extension = file.slice(file.lastIndexOf('.') + 1);
    // A file that did not come from the author's disk is known by the name it has in the project.
    const fileName = text(a.originalName) || file.slice(file.lastIndexOf('/') + 1);
    const fields = [a.name, fileName, assetFormat(a), extension, a.description, a.altSuggestion, a.font?.family];
    const words = fields.map(text).join('\n');
    let kept = byId.get(a.id);
    if (kept?.words !== words) byId.set(a.id, (kept = { words, folded: fold(words) }));
    index.set(a, (found = kept.folded));
  }
  return found;
}

/**
 * Whether every word is somewhere in the file's name, file name, format, private note or suggested alt text, in any
 * order. `also` is what a list shows besides that can be searched for (the ID telling two same-named images apart).
 */
export function matchesSearch(a: AssetRecord, terms: readonly string[], also = ''): boolean {
  if (!terms.length) return true;
  const own = indexed(a);
  const extra = also ? fold(also) : '';
  return terms.every((t) => own.includes(t) || extra.includes(t));
}

export type ImageFormat = 'all' | 'photos' | 'vectors' | 'animated';

/** The formats images can be narrowed to, and what a sentence calls the images of each. */
export const IMAGE_FORMATS: ReadonlyArray<{ value: ImageFormat; label: string; one: string; many: string }> = [
  { value: 'all', label: 'All', one: 'image', many: 'images' },
  { value: 'photos', label: 'Photos', one: 'photo', many: 'photos' },
  { value: 'vectors', label: 'Vectors (SVG)', one: 'vector image', many: 'vector images' },
  { value: 'animated', label: 'Animated', one: 'animated image', many: 'animated images' }
];

export const isImageFormat = (v: unknown): v is ImageFormat => IMAGE_FORMATS.some((f) => f.value === v);

export const imageFormatWords = (format: ImageFormat) => IMAGE_FORMATS.find((f) => f.value === format)!;

/** A photo is any still picture that is not a vector. */
export function inImageFormat(a: AssetRecord, format: ImageFormat): boolean {
  if (format === 'all') return true;
  const vector = a.mime === 'image/svg+xml';
  if (format === 'vectors') return vector;
  return format === 'animated' ? a.animated === true : !vector && !a.animated;
}
