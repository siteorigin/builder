/**
 * How a page looks when its link is shared: the title, description and image a link preview shows. The generator
 * writes these into the page's `<head>` and the Inspector's Search & sharing preview shows them, both through
 * `pageSharing`, so what the author reviews is what the exported site carries.
 */
import type { AssetRecord, PageDoc, PageSeo, ProjectState } from './types';
import { pageLanguage } from './languages';
import { siteDescriptionIn, siteNameIn } from './site-text';

/** Whose choice a page's sharing image is: its own, the site's, or nobody's yet. */
export type SharingImageSource = 'page' | 'site' | 'none';

export interface PageSharing {
  /** The browser title, and the title of a link preview. */
  title: string;
  /** The page's description, else the site's in the page's language; empty when neither has one. */
  description: string;
  /** Whose words `description` is: the page's own, or the site's. */
  descriptionSource: 'page' | 'site';
  /** The ID the page is shared with: its own when it has one, else the site's. */
  imageId: string | null;
  /** That image, when the library still has it as a picture (a font or a document is no image to share). */
  image: AssetRecord | undefined;
  /** Where `imageId` comes from. A page's own choice stands even if the library has since lost that image. */
  source: SharingImageSource;
}

/**
 * The title a page gets when it has none of its own for the browser tab: the home page is the site's name. The name is
 * the one for the page's language (shared/site-text.ts), so an Arabic page ends with the site's Arabic name.
 */
export function defaultPageTitle(state: Pick<ProjectState, 'site'>, page: Pick<PageDoc, 'id' | 'title' | 'language'>): string {
  const site = state.site;
  const name = siteNameIn(site, pageLanguage(site, page));
  return page.id === site.homePageId ? name : `${page.title} · ${name}`;
}

/** The title, description and sharing image a page is published with. */
export function pageSharing(state: ProjectState, page: PageDoc): PageSharing {
  const site = state.site;
  // An empty ID is no choice: the engine clears a page's image by deleting it, and a hand-edited "" does the same.
  // A page stored without search and sharing settings (written by hand) has none of its own.
  const seo: PageSeo = page.seo && typeof page.seo === 'object' ? page.seo : {};
  const own = seo.socialImage || undefined;
  const imageId = own ?? (site.socialImage || null);
  const found = imageId && Object.hasOwn(state.assets.assets, imageId) ? state.assets.assets[imageId] : undefined;
  return {
    title: seo.title || defaultPageTitle(state, page),
    description: seo.description || siteDescriptionIn(site, pageLanguage(site, page)),
    descriptionSource: seo.description ? 'page' : 'site',
    imageId,
    image: found?.kind === 'image' ? found : undefined,
    // A page's own choice stands even when its image has gone from the library: the page is not quietly given the site's.
    source: own ? 'page' : imageId ? 'site' : 'none'
  };
}
