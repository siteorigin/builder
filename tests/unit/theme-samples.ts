/**
 * A theme's sample pictures for tests: the media its committed release ships, each as the asset a new project gets for
 * it (themeSamples) with its file under `resources/packs/<theme>/`. Foundation's unless another theme is named.
 */
import { join } from 'node:path';
import { getTheme } from '@catalogue/index';
import { themeSamples, type StarterAsset } from '@catalogue/starters';
import { sampleAssetId } from '@engine/theme-content';

export interface ThemeSampleFile extends StarterAsset {
  /** The media's ID in the theme, such as `hero`. */
  mediaId: string;
  /** Its file in the committed release (a WebP for Foundation's). */
  path: string;
}

const PACKS = join(process.cwd(), 'resources', 'packs');

/** The theme's sample pictures in the order it lists them, each with its file. */
export function themeSampleFiles(themeId = 'foundation'): ThemeSampleFile[] {
  const media = getTheme(themeId).media ?? [];
  return themeSamples(themeId).map((asset, i) => ({ ...asset, mediaId: media[i].id, path: join(PACKS, themeId, media[i].file) }));
}

/** The asset ID a project gives the theme's sample picture `mediaId`. */
export const sampleId = (mediaId: string, themeId = 'foundation'): string => sampleAssetId(themeId, mediaId);
