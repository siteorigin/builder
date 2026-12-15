/** The theme packs loaded into the app. Part of `@shared/api`. */
import type { ThemePack } from './outside';

/** A theme pack that was found but not loaded, and why. */
export interface PackRefusal {
  dir: string;
  packId?: string;
  reason: string;
  /** Found in a development folder (#3781): rebuilt and reloaded, never reinstalled. */
  dev?: true;
}

/** The theme packs loaded at startup, and those refused. */
export interface PackCatalogue {
  packs: ThemePack[];
  /**
   * Earlier releases of installed themes, kept for the projects that adopted them (#5350): never listed or offered, only
   * found by the exact release a project's theme lock records (catalogue/index.ts themeRelease).
   */
  kept: ThemePack[];
  refused: PackRefusal[];
  /** Where a person installs packs. */
  userDir: string;
  /**
   * The development theme folders this launch named (#3781, main/packs/dev-packs.ts), whose releases are trusted as the
   * app's own: empty for every other launch. The editor says so while there are any, and offers to reload them.
   */
  devDirs: string[];
}
