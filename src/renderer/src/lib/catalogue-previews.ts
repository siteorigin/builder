/**
 * Every picture of a release the theme catalogue lists in a previews file of its own (#5877), for a surface that shows
 * more than a kit's opening covers: its other pages and styles, its phone screens and its whole pages. Asked of the main
 * process by the file's SHA-256 (main/packs/catalogue-images.ts) once a surface wants it, and shared by all that do.
 */
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import type { CatalogueOffers } from '@catalogue/catalogue-index';
import { api } from '../store';
import { createCataloguePreviewsCache, type PreviewsState } from './catalogue-previews-cache';
import type { DesignTheme } from './design-gallery';

const previews = createCataloguePreviewsCache({ load: (sha256) => api.app.cataloguePreviews(sha256) });

/** How a release's previews file stands, `none` for a release that has none: its listing already says all it has. */
export type CataloguePreviews = ({ state: 'none' } | PreviewsState) & { retry: () => void };

const NONE = { state: 'none' } as const;

/**
 * The previews file with this SHA-256 (undefined for a release without one), asked for while `wanted`. One held already,
 * for another surface, is given to all. One that failed for want of a connection is asked for again once it is back.
 */
export function useCataloguePreviews(sha256: string | undefined, wanted: boolean): CataloguePreviews {
  const state = useSyncExternalStore(previews.subscribe, () => (sha256 === undefined ? NONE : previews.get(sha256)));
  useEffect(() => (sha256 !== undefined && wanted ? previews.want(sha256) : undefined), [sha256, wanted]);
  const retry = useCallback(() => {
    if (sha256 !== undefined) previews.retry(sha256);
  }, [sha256]);
  const offline = wanted && state.state === 'offline';
  useEffect(() => {
    if (!offline) return;
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [offline, retry]);
  return useMemo(() => ({ ...state, retry }), [state, retry]);
}

/** What a release offers with every picture it has, once its previews file is held; else as the index lists it. */
export const withPreviews = (offers: CatalogueOffers | null, held: CataloguePreviews): CatalogueOffers | null =>
  offers && held.state === 'ready' ? { ...offers, ...held.pictures } : offers;

/**
 * A gallery theme whose kits are drawn from every picture of its release, once its previews file is held (`wanted` asks
 * for it), and until then from the covers the index lists.
 */
export function useThemePictures(theme: DesignTheme, wanted: boolean): { theme: DesignTheme; previews: CataloguePreviews } {
  const held = useCataloguePreviews(theme.previews, wanted);
  const pictures = held.state === 'ready' ? held.pictures : null;
  const pictured = useMemo(
    () =>
      pictures
        ? { ...theme, kits: theme.kits.map((kit) => ({ ...kit, coversIn: (shown?: string) => kit.coversIn(shown, pictures) })) }
        : theme,
    [theme, pictures]
  );
  return { theme: pictured, previews: held };
}
