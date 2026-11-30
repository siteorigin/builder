/**
 * The name an image, document, video or recording takes from its file: what an import gives its record, and what a
 * new file gives one still named for its old file (asset.relink). A font is named for its face instead (fontName).
 */
import type { AssetRecord } from './types';

const PLAIN: Partial<Record<NonNullable<AssetRecord['kind']>, string>> = { document: 'Document', video: 'Video', audio: 'Recording' };

/** The default name for a file whose name without its extension is `stem`. */
export const nameFromStem = (stem: string, kind: AssetRecord['kind']): string =>
  stem.replace(/[-_]+/g, ' ').trim().slice(0, 200) || (kind && PLAIN[kind]) || 'Image';

/**
 * The default name for a record's file: from the name it was imported under, or, for a record without one, from its
 * stored file's, less the start of its content hash, which the library ends it with. Other digits are part of the name.
 */
export function defaultAssetName({ originalName, file, hash, kind }: Pick<AssetRecord, 'originalName' | 'file' | 'hash' | 'kind'>): string {
  const name = originalName || file.slice(file.lastIndexOf('/') + 1);
  // As Node's extname splits it: a name that is all extension (".notes") is its own stem.
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const suffix = `-${hash.slice(0, 8)}`;
  return nameFromStem(!originalName && stem.endsWith(suffix) ? stem.slice(0, -suffix.length) : stem, kind);
}
