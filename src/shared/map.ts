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

/**
 * A place an author pasted (#2124): a “latitude, longitude” pair, a link to the place on Google Maps, OpenStreetMap or
 * Apple Maps, a `geo:` link, or a map's `<iframe>` snippet. The coordinates are numbers as written, checked only as
 * numbers; the address is the place's name or search when the link carries one.
 */
export interface PastedPlace {
  latitude?: number;
  longitude?: number;
  address?: string;
}

/** What a paste amounts to: a place, a link this cannot read (and why), or text that is no map link at all. */
export type PastedPlaceRead = { status: 'place'; place: PastedPlace } | { status: 'refused'; message: string } | { status: 'none' };

const NUMBER = String.raw`[+-]?(?:\d{1,3}(?:\.\d+)?|\.\d+)`;
/** Two numbers, as a link or an author writes a position: “-33.9285,18.4112”, “51.45 -2.58”, “(51.45, -2.58)”. */
const PAIR = new RegExp(String.raw`^\(?\s*(${NUMBER})\s*(?:[,;]\s*|\s+)(${NUMBER})\s*\)?$`);
const SHORT_LINK = /^(?:maps\.app\.goo\.gl|goo\.gl|g\.co|osm\.org)$/;

const finite = (s: string): number | undefined => {
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
};

/** A position written as two numbers, or undefined. */
function pairOf(text: string | null | undefined): { latitude: number; longitude: number } | undefined {
  const m = text ? PAIR.exec(text.trim()) : null;
  if (!m) return undefined;
  const latitude = finite(m[1]);
  const longitude = finite(m[2]);
  return latitude !== undefined && longitude !== undefined ? { latitude, longitude } : undefined;
}

/** The characters an HTML attribute escapes, read back. */
const unescapeHtml = (s: string) =>
  s.replace(/&(?:amp|#0*38|#x0*26);/gi, '&').replace(/&(?:quot|#0*34|#x0*22);/gi, '"').replace(/&(?:#0*39|#x0*27|apos);/gi, "'").replace(/&lt;/gi, '<').replace(/&gt;/gi, '>');

/** Path text a link carries as a name: “Table+Mountain” as “Table Mountain”. */
function pathText(segment: string): string {
  try {
    return cleanAddress(decodeURIComponent(segment.replace(/\+/g, ' ')));
  } catch {
    return cleanAddress(segment.replace(/\+/g, ' '));
  }
}

/** A place from a search a link carries: its position when it is two numbers, else its words. */
const searched = (q: string | null | undefined): PastedPlace | undefined => {
  if (!q || !q.trim()) return undefined;
  const pair = pairOf(q.replace(/^loc:/i, ''));
  if (pair) return pair;
  const address = cleanAddress(q);
  return address ? { address } : undefined;
};

function googlePlace(u: URL): PastedPlace | undefined {
  const parts = u.pathname.split('/').filter(Boolean);
  let address: string | undefined;
  let pos: { latitude: number; longitude: number } | undefined;
  // The place's own pin (`!3d…!4d…` in the data a shared link carries) is where it is; `@…` is where the view is.
  const pin = /!3d([+-]?\d+(?:\.\d+)?)!4d([+-]?\d+(?:\.\d+)?)/.exec(u.pathname + u.search);
  if (pin) pos = pairOf(`${pin[1]},${pin[2]}`);
  // An embed snippet's `pb` data gives the middle of its map as `!2d<longitude>!3d<latitude>`.
  const centre = pos ? null : /!2d([+-]?\d+(?:\.\d+)?)!3d([+-]?\d+(?:\.\d+)?)/.exec(u.searchParams.get('pb') ?? '');
  if (centre) pos = pairOf(`${centre[2]},${centre[1]}`);
  const at = parts.find((p) => p.startsWith('@'));
  if (!pos && at) pos = pairOf(at.slice(1).split(',').slice(0, 2).join(','));
  const i = parts.findIndex((p) => p === 'place' || p === 'search' || p === 'dir');
  if (i >= 0 && parts[i] !== 'dir' && parts[i + 1] && !parts[i + 1].startsWith('@') && !parts[i + 1].startsWith('data=')) {
    const named = searched(pathText(parts[i + 1]));
    if (named?.address) address = named.address;
    else if (!pos && named?.latitude !== undefined) pos = { latitude: named.latitude, longitude: named.longitude! };
  }
  for (const key of ['q', 'query', 'destination', 'daddr', 'll', 'center', 'sll']) {
    const found = searched(u.searchParams.get(key));
    if (!found) continue;
    if (found.address) address ??= key === 'll' || key === 'center' || key === 'sll' ? undefined : found.address;
    else pos ??= { latitude: found.latitude!, longitude: found.longitude! };
  }
  return pos || address ? { ...pos, ...(address ? { address } : {}) } : undefined;
}

function osmPlace(u: URL): PastedPlace | undefined {
  const p = u.searchParams;
  let pos = pairOf(p.get('mlat') !== null && p.get('mlon') !== null ? `${p.get('mlat')},${p.get('mlon')}` : null) ?? pairOf(p.get('marker'));
  // `#map=zoom/lat/lon`: where the view is, the place when nothing marks it.
  const view = /(?:^|[#&])map=\d+(?:\.\d+)?\/([^/&]+)\/([^/&]+)/.exec(u.hash);
  if (!pos && view) pos = pairOf(`${view[1]},${view[2]}`);
  // An embedded map with no marker shows the middle of its box.
  const bbox = (p.get('bbox') ?? '').split(',').map((v) => finite(v.trim()));
  if (!pos && bbox.length === 4 && bbox.every((v) => v !== undefined)) {
    const [west, south, east, north] = bbox as number[];
    pos = { latitude: Number(((south + north) / 2).toFixed(6)), longitude: Number(((west + east) / 2).toFixed(6)) };
  }
  if (!pos) {
    const route = p.get('route');
    const to = route ? route.split(';').pop() : undefined;
    pos = pairOf(to);
  }
  const query = searched(p.get('query'));
  if (!pos && query?.latitude !== undefined) pos = { latitude: query.latitude, longitude: query.longitude! };
  const address = query?.address;
  return pos || address ? { ...pos, ...(address ? { address } : {}) } : undefined;
}

function appleOrBingPlace(u: URL): PastedPlace | undefined {
  const p = u.searchParams;
  const pos = pairOf(p.get('ll')) ?? pairOf(p.get('cp')?.replace('~', ',')) ?? pairOf(p.get('sll')) ?? pairOf(p.get('daddr'));
  const words = searched(p.get('address') ?? p.get('q') ?? p.get('daddr') ?? p.get('where1'));
  const address = words?.address;
  const at = pos ?? (words?.latitude !== undefined ? { latitude: words.latitude, longitude: words.longitude! } : undefined);
  return at || address ? { ...at, ...(address ? { address } : {}) } : undefined;
}

/** The link in a pasted `<iframe>` snippet, or the text as it is. */
function frameSource(text: string): string {
  if (!/^<iframe[\s>]/i.test(text)) return text;
  const m = /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(text);
  return m ? unescapeHtml((m[1] ?? m[2] ?? m[3] ?? '').trim()) : '';
}

/** Reads a pasted map link, embed snippet or coordinate pair (see `PastedPlace`). */
export function readPastedPlace(raw: unknown): PastedPlaceRead {
  if (typeof raw !== 'string') return { status: 'none' };
  const text = raw.trim();
  if (!text || text.length > 8192) return { status: 'none' };
  const pair = pairOf(text);
  if (pair) return { status: 'place', place: pair };
  const geo = /^geo:([^?;]+)/i.exec(text);
  if (geo) {
    const pos = pairOf(geo[1]);
    return pos ? { status: 'place', place: pos } : { status: 'none' };
  }
  const frame = /^<iframe[\s>]/i.test(text);
  const src = frameSource(text);
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(src) ? src : src.startsWith('//') ? `https:${src}` : `https://${src}`);
  } catch {
    return frame ? { status: 'refused', message: 'This embed snippet has no map address in it.' } : { status: 'none' };
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) || (!frame && !/^https?:\/\//i.test(src) && !/^(?:www\.)?(?:[a-z0-9-]+\.)*(?:google|openstreetmap|osm|apple|bing|goo)\./i.test(src))) return { status: 'none' };
  if (SHORT_LINK.test(host) || (host === 'goo.gl' && u.pathname.startsWith('/maps'))) {
    return { status: 'refused', message: 'A short map link does not say where the place is. Open it in a browser and copy the address from the address bar, or paste the latitude and longitude.' };
  }
  let place: PastedPlace | undefined;
  if (/^(?:maps\.)?google\.[a-z.]+$/.test(host) && (host.startsWith('maps.') || u.pathname.startsWith('/maps'))) place = googlePlace(u);
  else if (host === 'openstreetmap.org' || host.endsWith('.openstreetmap.org')) place = osmPlace(u);
  else if (host === 'maps.apple.com' || (host === 'bing.com' && u.pathname.startsWith('/maps'))) place = appleOrBingPlace(u);
  else return frame ? { status: 'refused', message: 'This embed snippet is not a Google Maps or OpenStreetMap map.' } : { status: 'none' };
  return place ? { status: 'place', place } : { status: 'refused', message: 'This map link does not say where the place is. Copy the link while the map shows the place, or paste its latitude and longitude.' };
}

/** A coordinate as a map's settings store it (`51.4545`), from a number. */
export const coordinateText = (n: number): string => fixed(n);

/** The map settings that place a map. */
export const MAP_PLACE_PROPS = ['address', 'latitude', 'longitude'] as const;
export type MapPlaceProp = (typeof MAP_PLACE_PROPS)[number];

/**
 * The map settings a place pasted or typed into one of a map's place fields (`into`) gives it: its latitude and
 * longitude together, and its address when the link names one and the paste went into the address or the map has
 * none yet. Null when the text is no place (an address typed as it is); a problem when it is a link that says no place.
 */
export function pastedMapProps(text: unknown, props: Record<string, unknown>, into: MapPlaceProp): Partial<Record<MapPlaceProp, string>> | { problem: string } | null {
  const read = readPastedPlace(text);
  if (read.status === 'none') return null;
  if (read.status === 'refused') return { problem: read.message };
  const { latitude, longitude, address } = read.place;
  const out: Partial<Record<MapPlaceProp, string>> = {};
  const coords = latitude !== undefined && longitude !== undefined;
  if (coords) {
    out.latitude = coordinateText(latitude);
    out.longitude = coordinateText(longitude);
  }
  if (address && (!coords || into === 'address' || blank(props.address))) out.address = address;
  return out;
}
