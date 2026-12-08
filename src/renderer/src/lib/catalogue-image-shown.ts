/**
 * What a picker shows for one of the catalogue's covers (#5062), apart from the hook that asks for it
 * (catalogue-image.ts), so it imports nothing of the editor's store.
 */

export type CatalogueImageState =
  { state: 'loading' } | { state: 'ready'; url: string } | { state: 'offline'; reason: string } | { state: 'failed'; reason: string };

/** An answer, held with the ask it answers: the digest and which attempt at it. */
export interface HeldCatalogueImage {
  sha256: string;
  attempt: number;
  image: CatalogueImageState;
}

/**
 * What a picker shows for `sha256` at `attempt`: the answer held only when it answers exactly that ask, else `loading`.
 * A retry is a new ask, so the render that starts it already drops the old picture's URL, before the old ask's cleanup
 * revokes it: a URL is never revoked while it is still drawn.
 */
export function catalogueImageShown(held: HeldCatalogueImage | null, sha256: string | null, attempt: number): CatalogueImageState {
  if (!sha256) return { state: 'failed', reason: 'The theme catalog lists no picture for this.' };
  return held && held.sha256 === sha256 && held.attempt === attempt ? held.image : { state: 'loading' };
}
