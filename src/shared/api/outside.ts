/** The types `@shared/api` takes from outside `src/shared/`, in one place (scripts/check-boundaries.mjs, ALLOWED). */
export type { ThemeUpdates } from '@engine/theme-updates';
export type { ThemePack } from '@catalogue/pack';
export type {
  CatalogueImage,
  CatalogueImagePriority,
  CataloguePreviewsAnswer,
  DesignMatches,
  DesignSearchScope,
  MissingThemeInstallResult,
  MissingThemeOffer,
  ThemeCatalogueView,
  ThemeInstallFailure,
  CatalogueReleaseInfo,
  ThemeInstallProgress,
  ThemeInstallRequest,
  ThemeInstallResult
} from '@catalogue/theme-catalogue';
export type { FontsourceListing, LibraryFontRef } from '@catalogue/font-library';
