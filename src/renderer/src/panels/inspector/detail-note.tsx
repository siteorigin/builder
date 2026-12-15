/** The note beside a field that shows one of the site's business details, or its sample, with the way to Site details (#1368). */
import { placeNote, publishesLocalBusiness, type BusinessDetail, type DetailPlace } from '@engine/business-details';
import type { SiteDoc } from '@shared/types';
import { SiteDetailsNote } from '../../components/LinkedText';

/**
 * Where Site details keeps each business detail a note names it for (#4052): opening hours, shown only for a local
 * business, else Published by, which a note without them says to set.
 */
const DETAIL_CONTROLS: Record<BusinessDetail, string | readonly string[]> = {
  address: '#site-identity-address',
  telephone: '#site-identity-telephone',
  email: '#site-identity-email',
  openingHours: ['#site-identity-hours', '#site-identity-kind']
};

export function detailNote(site: SiteDoc, place: DetailPlace) {
  return (
    <SiteDetailsNote text={placeNote(place, { localBusiness: publishesLocalBusiness(site) })} control={DETAIL_CONTROLS[place.detail]} />
  );
}

/**
 * The one place a list row says it at, of those its fields show: a row's text that shows a detail, or else the link of
 * a row whose words are a label of its own.
 */
export function rowDetailPlace(places: readonly DetailPlace[]): DetailPlace | undefined {
  return places.find((d) => d.kind === 'text') ?? places[0];
}
