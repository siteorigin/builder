/**
 * Places a map can show. A map is always the provider's own embedded map, which a visitor's browser loads from that
 * provider only when the visitor presses Show map: OpenStreetMap from coordinates, or Google Maps from an address
 * (or coordinates). Neither needs a key. The directions link beside it is an ordinary link, there before anything
 * loads. The editor reads places here; the exported site runs its own copy of this reader (MAP_JS in
 * src/generator/map.ts), which tests keep in step with this one.
 */

export type MapProviderId = 'openstreetmap' | 'google';

export interface MapProvider {
  id: MapProviderId;
  /** The provider's name, as authors and visitors know it. */
  name: string;
  /** Where a visitor's browser loads the map from when they show it. */
  frameOrigin: string;
}

export const MAP_PROVIDERS: Record<MapProviderId, MapProvider> = {
  openstreetmap: { id: 'openstreetmap', name: 'OpenStreetMap', frameOrigin: 'https://www.openstreetmap.org' },
  google: { id: 'google', name: 'Google Maps', frameOrigin: 'https://www.google.com' }
};

/** A place a map can show, read from a map's settings. */
export interface MapPlace {
  provider: MapProviderId;
  /** The address as visitors read it, on one line; empty when the map has only coordinates. */
  address: string;
  /** Coordinates, written as the frame's address writes them; both or neither. */
  lat?: string;
  lon?: string;
}

/** What a map's settings amount to. */
export type MapCheck = { status: 'empty' } | { status: 'unsupported'; field: 'latitude' | 'longitude' | 'address'; message: string } | { status: 'ok'; place: MapPlace };

const MAX_ADDRESS = 300;
const CONTROL = /[\u0000-\u001f\u007f]/;
const DECIMAL = /^[+-]?(?:\d{1,3}(?:\.\d{1,12})?|\.\d{1,12})$/;
/** How far north or south a web map is drawn: the poles themselves are off the map. */
const MAX_LAT = 85.05;
const MAX_LON = 180;
/** Half the map's height and width in degrees around the place: a few streets each way. */
const SPAN_LAT = 0.004;
const SPAN_LON = 0.008;
/** How close Google's map starts. */
const GOOGLE_ZOOM = '15';

/** A number written with at most six decimals (about 10 cm) and no trailing zeros, the same way every time. */
const fixed = (n: number): string => String(Number(n.toFixed(6)) || 0);

/** A coordinate as an author types it ("51.5072", "-0.1276"), within `limit` either way, written canonically. */
export function parseCoordinate(raw: unknown, limit: number): string | undefined {
  const s = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  if (!DECIMAL.test(s)) return undefined;
  const n = Number(s);
  return Number.isFinite(n) && Math.abs(n) <= limit ? fixed(n) : undefined;
}

/** The address on one line, or '' when it has none a map can use. */
export function cleanAddress(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const s = raw.replace(/\s+/g, ' ').trim();
  return s.length <= MAX_ADDRESS && !CONTROL.test(s) ? s : '';
}

const blank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && !v.trim());

/** Whether a map's settings name a place it can show, and if not, which setting to fix. */
export function checkMap(props: Record<string, unknown>): MapCheck {
  const provider: MapProviderId = props.provider === 'google' ? 'google' : 'openstreetmap';
  const rawAddress = typeof props.address === 'string' ? props.address.trim() : '';
  const address = cleanAddress(props.address);
  const noLat = blank(props.latitude);
  const noLon = blank(props.longitude);
  if (!rawAddress && noLat && noLon) return { status: 'empty' };
  if (rawAddress && !address) return { status: 'unsupported', field: 'address', message: `The address is longer than ${MAX_ADDRESS} characters.` };
  const lat = parseCoordinate(props.latitude, MAX_LAT);
  const lon = parseCoordinate(props.longitude, MAX_LON);
  if (!noLat && lat === undefined) return { status: 'unsupported', field: 'latitude', message: `The latitude must be a number between -${MAX_LAT} and ${MAX_LAT}, such as 51.5072.` };
  if (!noLon && lon === undefined) return { status: 'unsupported', field: 'longitude', message: `The longitude must be a number between -${MAX_LON} and ${MAX_LON}, such as -0.1276.` };
  if (noLat !== noLon) return { status: 'unsupported', field: noLat ? 'latitude' : 'longitude', message: 'A map needs both the latitude and the longitude.' };
  const coords = lat !== undefined && lon !== undefined ? { lat, lon } : {};
  if (provider === 'openstreetmap' && !('lat' in coords))
    return { status: 'unsupported', field: 'latitude', message: 'An OpenStreetMap map needs the place’s latitude and longitude. Copy them from the map’s Share panel, or choose Google Maps to show the address.' };
  return { status: 'ok', place: { provider, address, ...coords } };
}

/** The place a map's settings name, or null when it can show none. */
export function readMap(props: Record<string, unknown>): MapPlace | null {
  const check = checkMap(props);
  return check.status === 'ok' ? check.place : null;
}

/** A span of `half` either side of `at`, moved inward at the edge of the map so it keeps its size and holds `at`. */
function span(at: number, half: number, limit: number): [string, string] {
  let lo = at - half;
  let hi = at + half;
  if (hi > limit) [lo, hi] = [limit - 2 * half, limit];
  if (lo < -limit) [lo, hi] = [-limit, -limit + 2 * half];
  return [fixed(lo), fixed(hi)];
}

/** The embedded map's address, built from the place's parts only. */
export function mapFrameUrl(place: MapPlace): string {
  if (place.provider === 'openstreetmap' && place.lat !== undefined && place.lon !== undefined) {
    const [south, north] = span(Number(place.lat), SPAN_LAT, MAX_LAT);
    const [west, east] = span(Number(place.lon), SPAN_LON, MAX_LON);
    const params = new URLSearchParams({ bbox: `${west},${south},${east},${north}`, layer: 'mapnik', marker: `${place.lat},${place.lon}` });
    return `${MAP_PROVIDERS.openstreetmap.frameOrigin}/export/embed.html?${params.toString()}`;
  }
  const params = new URLSearchParams({ q: googleQuery(place), z: GOOGLE_ZOOM, output: 'embed' });
  return `${MAP_PROVIDERS.google.frameOrigin}/maps?${params.toString()}`;
}

/** What Google is asked to find: the address when there is one, else the coordinates. */
const googleQuery = (place: MapPlace): string => place.address || `${place.lat},${place.lon}`;

/** Directions to the place on the provider's own site, the visitor's starting point left for them to choose. */
export function mapDirectionsUrl(place: MapPlace): string {
  if (place.provider === 'openstreetmap' && place.lat !== undefined) return `https://www.openstreetmap.org/directions?route=${encodeURIComponent(`;${place.lat},${place.lon}`)}`;
  return `https://www.google.com/maps/dir/?${new URLSearchParams({ api: '1', destination: googleQuery(place) }).toString()}`;
}

/**
 * Whether a frame address is exactly a map address this builder writes, so the editor's preview may load it inside
 * the previewed page. The place is read back from the address and the address built again: any other parameter,
 * path, host or span is refused.
 */
export function isMapFrameUrl(raw: unknown): boolean {
  // Long enough for the longest address percent-encoded, as non-Latin script is.
  if (typeof raw !== 'string' || raw.length > 8192) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  let place: MapPlace | null = null;
  if (u.origin === MAP_PROVIDERS.openstreetmap.frameOrigin && u.pathname === '/export/embed.html') {
    const [latitude, longitude, extra] = (u.searchParams.get('marker') ?? '').split(',');
    if (extra === undefined) place = readMap({ provider: 'openstreetmap', latitude, longitude });
  } else if (u.origin === MAP_PROVIDERS.google.frameOrigin && u.pathname === '/maps') {
    place = readMap({ provider: 'google', address: u.searchParams.get('q') ?? '' });
  }
  return !!place && mapFrameUrl(place) === raw;
}

/** What the inspector says at a map's fields: an error replaces the field's description, a hint adds to what it says. */
export type MapFieldNotes = Partial<Record<'address' | 'latitude' | 'longitude' | 'provider', { hint?: string; error?: string }>>;

/** The inspector's word on a map: whether its settings name a place it can show, and where the map loads from. */
export function mapFieldNotes(props: Record<string, unknown>): MapFieldNotes {
  const check = checkMap(props);
  if (check.status === 'empty') return {};
  if (check.status === 'unsupported') return { [check.field]: { error: `${check.message} Visitors see no map until then.` } };
  const name = MAP_PROVIDERS[check.place.provider].name;
  return { provider: { hint: `Visitors’ browsers load the map from ${name} only when they press Show map. The directions link works without it.` } };
}

/** The theme's maps: the Map section and the Compact map block, which show the same map. */
export const isMapContract = (componentId: string | undefined): boolean => componentId === 'media.map' || componentId === 'block.map';
