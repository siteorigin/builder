/**
 * Moving a site onto the newer release of its theme it is offered (#5353), as the one operation that does it. Project
 * health sends it, and the comparison of the site's pages before and after it (#6335) is prepared from it, so the pages
 * compared are the pages the update leaves.
 */
import type { Op } from './ops';

/** What the operation takes of an offer (ThemeReleaseUpdate, @engine/theme-updates.ts): the two releases and the updates. */
interface ReleaseOffer {
  from: string;
  fromDigest: string;
  version: string;
  digest: string;
  available: ReadonlyArray<{ id: string; from: string; to: string }>;
}

/**
 * The update as it was offered: between the two releases the offer names, taking the components it lists, each at the
 * version it lists. Another release installed since, or another set of updates, makes it an operation the project refuses.
 */
export function themeReleaseOperation(offer: ReleaseOffer): Op<'theme.refresh'> {
  return {
    type: 'theme.refresh',
    release: { from: { version: offer.from, digest: offer.fromDigest }, to: { version: offer.version, digest: offer.digest } },
    expected: Object.fromEntries(offer.available.map((u) => [u.id, { from: u.from, to: u.to }]))
  };
}
