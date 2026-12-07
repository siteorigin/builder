/**
 * What a page's Search & sharing settings say about how a shared link to it looks: the preview's values, whose
 * sharing image it is, and the words that go with each case. All of it comes from `pageSharing`, which the
 * generator also writes the page's `<head>` from, so the preview can't show what the exported site doesn't carry.
 */
import type { EntryDoc, EntrySeo, PageDoc, PageSeo, ProjectState } from '@shared/types';
import { entryMetadata } from '@generator/seo-metadata';
import { storedCanonical } from '@shared/seo';
import { publicUrl } from '@shared/public-url';
import { assetLabels } from '@shared/asset-order';
import { pageSharing, type SharingImageSource } from '@shared/sharing';

/** The shape a sharing picture is best in, said under the picker: the apps crop to about 1.91:1 (see SeoView's Link preview). */
export const SHARING_IMAGE_SHAPE = 'A wide picture, about 1200 × 630 pixels, suits most apps.';

/**
 * What a picture-only image picker needs to stand for another image while its field has none of its own: `inherited`
 * is the library image it falls back to (null when there is none), `from` says whose it is, `none` is said when there
 * is no image at all, and `back` names the button that returns to the fallback in place of Remove.
 */
export interface PictureStandIn {
  inherited: string | null;
  from: string;
  none: string;
  back: string;
  /** The picker's button while it shows an image that isn't this one's own, naming whose image it will set. */
  choose?: string;
}

export interface SharingView {
  title: string;
  description: string;
  imageSource: SharingImageSource;
  /** The image's name in the library, as the pickers label it, when it shows. */
  imageName: string | undefined;
  /** The host of the site's public URL, for the line a link preview carries. */
  host: string | undefined;
  picker: PictureStandIn;
  /** What the sharing image's field says about whose image it is and where else it shows. */
  imageNote: string;
  /** One line under the picker for what it can't show itself: the site's image standing in, or a chosen file that can't be used. */
  imageStatus: string | null;
  /** Said under the preview while the site has no public URL (an exported site writes no image address without one). */
  addressNote: string | null;
}

/** The name of a library image as the pickers show it. */
export function nameOf(state: ProjectState, id: string | null | undefined): string | undefined {
  if (!id || !Object.hasOwn(state.assets.assets, id)) return undefined;
  const images = Object.values(state.assets.assets).filter((a) => a.kind === 'image');
  return assetLabels(images).get(id)?.label ?? state.assets.assets[id].name;
}

/** The page as a shared link shows it, with the words for it. */
export function sharingView(state: ProjectState, page: PageDoc): SharingView {
  const shared = pageSharing(state, page);
  const siteId = state.site.socialImage || null;
  const siteName = nameOf(state, siteId);
  const siteHas = !!siteName && state.assets.assets[siteId!].kind === 'image';
  const base = publicUrl(state.site);
  const own = shared.source === 'page';
  // A saved ID can name a file that is not a picture, which is not the same as one that has gone.
  const notPicture = (id: string | null) => !!id && Object.hasOwn(state.assets.assets, id) && state.assets.assets[id].kind !== 'image';
  const imageName = shared.image?.kind === 'image' ? nameOf(state, shared.imageId) : undefined;
  let imageNote: string;
  let imageStatus: string | null = null;
  if (own) {
    if (!shared.image)
      imageStatus = notPicture(shared.imageId) ? 'The chosen file is not an image' : 'The chosen image is no longer in Assets';
    imageNote = shared.image
      ? 'Shown in link previews, and on this page’s card in page lists that follow it.'
      : `${notPicture(shared.imageId) ? 'The file chosen for this page is not an image' : 'The image chosen for this page is no longer in Assets'}, so a shared link to it shows no picture. Choose another image, or ${siteHas ? 'return to the site’s image' : 'remove it'}.`;
  } else if (shared.source === 'site') {
    // The picker says the image is the site's, so a working one needs no second line.
    imageStatus = shared.image
      ? null
      : notPicture(shared.imageId)
        ? 'The site’s sharing image is not an image'
        : 'The site’s sharing image is no longer in Assets';
    imageNote = shared.image
      ? 'Shown in link previews, and on this page’s card in page lists that follow it. Choose an image to use a different one for this page.'
      : `${notPicture(shared.imageId) ? 'The site’s sharing image is not an image' : 'The site’s sharing image is no longer in Assets'}, so a shared link to this page shows no picture. Choose one for this page, or another one in Site details.`;
  } else {
    imageNote = 'Shown in link previews, and on this page’s card in page lists that follow it. Without one, shared links show no picture.';
  }
  return {
    title: shared.title,
    description: shared.description,
    imageSource: shared.source,
    imageName,
    host: base ? new URL(base).host : undefined,
    picker: {
      inherited: siteHas ? siteId : null,
      from: 'The site’s sharing image.',
      none: 'No sharing image',
      back: siteHas ? 'Use the site’s image' : 'Remove image',
      choose: shared.source === 'site' && shared.image ? 'Choose for this page…' : undefined
    },
    imageNote,
    imageStatus,
    addressNote: base
      ? null
      : 'The site has no usable public URL yet, so the exported site writes no page or image addresses into its sharing tags. Set the Public URL in Site details.'
  };
}

/** A heading's short run of facts, as a phrase: "Own sharing image, not in search engines" (sentence case after a comma). */
const factRun = (facts: readonly string[]): string => facts.map((f, i) => (i ? f.charAt(0).toLowerCase() + f.slice(1) : f)).join(', ');

/** What a page's Search & sharing heading says while it is closed: where it is kept out of search, then its own settings. */
export function searchSummary(page: PageDoc): string | undefined {
  return seoSummary(page.seo);
}

/** Where a page's or a post's search and sharing settings stand, for the heading over them; nothing when all are as they fall back. */
export function seoSummary(seo: PageSeo | EntrySeo | undefined): string | undefined {
  const own: PageSeo | EntrySeo = seo && typeof seo === 'object' ? seo : {};
  const noindex = !!own.noindex;
  const siteSearch = !!own.searchHidden;
  const hidden =
    noindex && siteSearch ? 'Hidden from all search' : noindex ? 'Not in search engines' : siteSearch ? 'Not in site search' : undefined;
  // Where it is kept out of search leads, as in an entry's: a narrow heading cuts the end of the line, never that.
  const parts = [hidden, own.canonical ? 'Own canonical URL' : undefined, own.socialImage ? 'Own sharing image' : undefined].filter(
    (f): f is string => !!f
  );
  return parts.length ? factRun(parts) : undefined;
}

/**
 * What an entry's Search & sharing heading says while it is closed, in the writer: where it is kept out of search, then
 * whose words search results show, then whose picture a shared link shows (its own, its featured image, the site's, or
 * none), each as the exported page has it (generator/seo-metadata), so the heading is never blank and never promises
 * what the website will not show.
 */
export function entrySeoSummary(state: ProjectState, collectionId: string, entry: Pick<EntryDoc, 'id' | 'seo'>): string {
  const own: EntrySeo = entry.seo && typeof entry.seo === 'object' ? entry.seo : {};
  const meta = entryMetadata(state, collectionId, entry.id);
  const noindex = !!own.noindex;
  const siteSearch = !!own.searchHidden;
  const hidden =
    noindex && siteSearch ? 'Hidden from all search' : noindex ? 'Not in search engines' : siteSearch ? 'Not in site search' : undefined;
  const ownText = (v: unknown) => typeof v === 'string' && !!v.trim();
  const words = ownText(own.title) || ownText(own.description) ? 'Own search text' : 'Default search text';
  const source = meta?.imageSource ?? 'none';
  const image = !meta?.image
    ? 'No sharing image'
    : source === 'own'
      ? 'Own sharing image'
      : source === 'featured'
        ? 'Shared with its featured image'
        : source === 'field'
          ? 'Shared with its card picture'
          : 'Site’s sharing image';
  return factRun([hidden, storedCanonical(own.canonical) ? 'Own canonical URL' : undefined, words, image].filter((f): f is string => !!f));
}
