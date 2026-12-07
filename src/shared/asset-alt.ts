/**
 * What a library picture says to people who can't see it, wherever the site publishes it without words of its own:
 * its suggested alt text. Its description is the library's note about the file, and is never published.
 */
import type { AssetRecord } from './types';

export function libraryAlt(asset: Pick<AssetRecord, 'altSuggestion'> | undefined): string {
  return typeof asset?.altSuggestion === 'string' ? asset.altSuggestion.trim() : '';
}

/**
 * Whether a library image's suggested alt text was written by AI and no one has checked it yet (#4263). Only words a
 * picture has can be unchecked: a mark anywhere else means nothing.
 */
export function altUnchecked(asset: Pick<AssetRecord, 'kind' | 'altSuggestion' | 'altSuggestionUnchecked'> | undefined): boolean {
  return asset?.kind === 'image' && asset.altSuggestionUnchecked === true && libraryAlt(asset) !== '';
}

/** The code of Project health's note about a library image whose suggested alt text is AI's, unchecked (#4263). */
export const ASSET_ALT_UNCHECKED = 'ASSET_ALT_UNCHECKED';
