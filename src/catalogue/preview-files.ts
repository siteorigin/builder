/** A theme installation includes everything needed to build a site. Its extra pictures are for browsing designs. */
import { pictureFiles, type CatalogueFile, type CatalogueOffers } from './catalogue-index';
import { installedKitCovers, type InstalledCoverKit } from './kit-covers';
import type { ThemeCatalogueView } from './theme-catalogue';

/** What the catalogue lists of exactly the release of `theme` installed, or undefined when it lists another, or none. */
export const listedOffers = (theme: { id: string; digest?: string }, view: Pick<ThemeCatalogueView, 'themes'> | null) =>
  view?.themes.find((t) => t.id === theme.id)?.releases.find((r) => r.digest === theme.digest)?.offers;

/**
 * Only what the gallery can actually show for this installed release. Skip first screens carried by the pack,
 * count each picture once across pages, devices and styles, and never save a different release's pictures for it.
 * `offers` are listedOffers with every picture of the release: those of its previews file (#5877) once it is read. That
 * file is saved with them, since without it the pictures it lists can't be found again offline.
 */
export function previewFiles(
  theme: { id: string; siteKits?: readonly InstalledCoverKit[]; styleVariations?: readonly { id: string }[] },
  offers: CatalogueOffers
): CatalogueFile[] {
  const wanted = new Set<string>();
  const variations = [undefined, ...(theme.styleVariations ?? []).map((v) => v.id)];
  for (const kit of theme.siteKits ?? []) {
    for (const variation of variations) {
      const pages = installedKitCovers(offers, kit, variation, { pack: theme.id, exact: true });
      for (const page of pages)
        for (const shot of [page.desktop, page.phone, page.full?.desktop, page.full?.phone])
          if (shot && 'sha256' in shot.source) wanted.add(shot.source.sha256);
    }
  }
  if (!wanted.size) return [];
  // The size picked by a card or a stage can change with a window resize or a move to a different display.
  const files = new Map<string, CatalogueFile>();
  if (offers.previews) files.set(offers.previews.sha256, offers.previews);
  for (const picture of [...offers.covers, ...(offers.renders ?? [])])
    if (wanted.has(picture.sha256)) for (const file of pictureFiles({ covers: [picture] })) files.set(file.sha256, file);
  return [...files.values()];
}
