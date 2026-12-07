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
export type MapCheck =
  | { status: 'empty' }
  | { status: 'unsupported'; field: 'latitude' | 'longitude' | 'address'; message: string }
  | { status: 'ok'; place: MapPlace };

const MAX_ADDRESS = 300;
const CONTROL = /[\u0000-\u001f\u007f]/;
const DECIMAL = /^[+-]?(?:\d{1,3}(?:\.\d{1,12})?|\.\d{1,12})$/;
/** How far north or south a web map is drawn: the poles themselves are off the map. */
export const MAX_LAT = 85.05;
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

/**
 * Whether text is a link to a map (or an embed snippet) rather than an address: a map's own host, with or without
 * its scheme. Typed into Address it would be searched for as text, so a map holding one shows no place. The site's
 * reader (MAP_JS) carries the same test.
 */
export function isMapLink(raw: string): boolean {
  const text = raw.trim();
  if (!text || text.length > 8192) return false;
  if (/^<iframe\b/i.test(text) || /^geo:/i.test(text)) return true;
  // A link has no spaces: “osm.org Cafe, 12 Harbour Street” is a place's name and address.
  if (/\s/.test(text)) return false;
  const schemed = /^https?:\/\//i.test(text) || text.startsWith('//');
  if (!schemed && !/^(?:www\.)?(?:maps\.)?(?:google|openstreetmap|osm|bing|maps\.apple|maps\.app\.goo|goo|g)\.[a-z.]+[/?#]/i.test(text))
    return false;
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(text) ? text : text.startsWith('//') ? `https:${text}` : `https://${text}`);
  } catch {
    return false;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const under = (path: string) => u.pathname === path || u.pathname.startsWith(`${path}/`);
  return (
    host === 'maps.app.goo.gl' ||
    (host === 'goo.gl' && under('/maps')) ||
    (host === 'g.co' && under('/kgs')) ||
    host === 'osm.org' ||
    host === 'openstreetmap.org' ||
    host.endsWith('.openstreetmap.org') ||
    host === 'maps.apple.com' ||
    host === 'maps.apple' ||
    (host === 'bing.com' && under('/maps')) ||
    (GOOGLE_HOST.test(host) && (host.startsWith('maps.') || under('/maps')))
  );
}

/** What the inspector says when Address holds a map link: the paste's own message when it has one. */
function mapLinkMessage(address: string): string {
  const read = readPastedPlace(address);
  return read.status === 'refused'
    ? read.message
    : 'A map link is not an address. Paste it into the field to fill in the place, or type the address.';
}

/**
 * What an author can paste into Address, Latitude or Longitude to set the place in one step (pastedMapProps): said
 * wherever a map asks for its place, so no one thinks it takes decimal numbers typed by hand (#4048).
 */
export const MAP_PASTE_HINT =
  'Paste a link to the place from Google Maps or OpenStreetMap, a map’s embed code, or a “latitude, longitude” pair such as 51.4545, -2.5879.';

/** Why an OpenStreetMap map with only an address shows nothing, and the ways out of it: there is no geocoder (#4048). */
const ADDRESS_ONLY =
  'OpenStreetMap can’t find a place from an address alone: it needs the latitude and longitude. Paste a link to the place or a “latitude, longitude” pair into Address, or choose Google Maps under Map from to show the address.';

/**
 * Whether choosing Google Maps alone would show the place: an OpenStreetMap map with an address Google can search
 * for and no coordinates (or none it needs). The inspector offers the switch in place.
 */
export function showsWithGoogle(props: Record<string, unknown>): boolean {
  return props.provider !== 'google' && checkMap(props).status !== 'ok' && checkMap({ ...props, provider: 'google' }).status === 'ok';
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
  if (rawAddress && isMapLink(rawAddress)) return { status: 'unsupported', field: 'address', message: mapLinkMessage(rawAddress) };
  if (rawAddress && !address)
    return { status: 'unsupported', field: 'address', message: `The address is longer than ${MAX_ADDRESS} characters.` };
  const lat = parseCoordinate(props.latitude, MAX_LAT);
  const lon = parseCoordinate(props.longitude, MAX_LON);
  if (!noLat && lat === undefined)
    return {
      status: 'unsupported',
      field: 'latitude',
      message: `The latitude must be a number between -${MAX_LAT} and ${MAX_LAT}, such as 51.5072.`
    };
  if (!noLon && lon === undefined)
    return {
      status: 'unsupported',
      field: 'longitude',
      message: `The longitude must be a number between -${MAX_LON} and ${MAX_LON}, such as -0.1276.`
    };
  if (noLat !== noLon)
    return { status: 'unsupported', field: noLat ? 'latitude' : 'longitude', message: 'A map needs both the latitude and the longitude.' };
  const coords = lat !== undefined && lon !== undefined ? { lat, lon } : {};
  if (provider === 'openstreetmap' && !('lat' in coords))
    return {
      status: 'unsupported',
      field: 'latitude',
      message: ADDRESS_ONLY
    };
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
  if (place.provider === 'openstreetmap' && place.lat !== undefined)
    return `https://www.openstreetmap.org/directions?route=${encodeURIComponent(`;${place.lat},${place.lon}`)}`;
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
  // An empty map says what its place fields take, typed or pasted.
  if (check.status === 'empty')
    return {
      address: {
        hint:
          props.provider === 'google'
            ? 'Type the address, or paste a link to the place from Google Maps or a map’s embed code.'
            : 'Paste a link to the place from Google Maps or OpenStreetMap, or a map’s embed code, to fill in the place.'
      },
      latitude: { hint: 'Or paste a “latitude, longitude” pair, such as 51.4545, -2.5879, into either field.' }
    };
  if (check.status === 'unsupported') return { [check.field]: { error: `${check.message} Visitors see no map until then.` } };
  const name = MAP_PROVIDERS[check.place.provider].name;
  return {
    provider: {
      hint: `Visitors’ browsers load the map from ${name} only when they press Show map, in Preview or on your published site. Edit never loads it. The directions link works without it.`
    }
  };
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
const SHORT_LINK =
  'A short map link does not say where the place is. Open it in a browser and copy the address from the address bar, or paste the latitude and longitude.';

/** A number written out, or undefined: never the zero an empty text would read as. */
const finite = (s: string | undefined): number | undefined => {
  if (s === undefined || !s.trim()) return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
};

type Position = { latitude: number; longitude: number };

/** A position written as two numbers, or undefined. */
function pairOf(text: string | null | undefined): Position | undefined {
  const m = text ? PAIR.exec(text.trim()) : null;
  if (!m) return undefined;
  const latitude = finite(m[1]);
  const longitude = finite(m[2]);
  return latitude !== undefined && longitude !== undefined ? { latitude, longitude } : undefined;
}

/** Character references in an HTML attribute, read back once. */
const unescapeHtml = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|quot|apos|lt|gt);/gi, (all, ref: string) => {
    const named: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };
    if (ref[0] !== '#') return named[ref.toLowerCase()] ?? all;
    const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

/** Percent-escaped text read back, or the text as it is when it is not escaped cleanly. */
function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Path text a link carries as a name: “Table+Mountain” as “Table Mountain”. */
const pathText = (segment: string) => cleanAddress(decoded(segment.replace(/\+/g, ' ')));

/** A place from a search a link carries: its position when it is two numbers, else its words. */
const searched = (q: string | null | undefined): PastedPlace | undefined => {
  if (!q || !q.trim()) return undefined;
  const pair = pairOf(q.replace(/^loc:/i, ''));
  if (pair) return pair;
  const address = cleanAddress(q);
  return address ? { address } : undefined;
};

const positionOf = (p: PastedPlace | undefined): Position | undefined =>
  p?.latitude !== undefined && p.longitude !== undefined ? { latitude: p.latitude, longitude: p.longitude } : undefined;
const placeOf = (pos: Position | undefined, address: string | undefined): PastedPlace | undefined =>
  pos || address ? { ...pos, ...(address ? { address } : {}) } : undefined;

/**
 * A Google Maps link. Where the place is, most sure first: the pin in the `data=` a shared place carries
 * (`!3d<lat>!4d<lon>`), a position searched for or routed to, the middle of an embed's map (`pb`, `!2d<lon>!3d<lat>`),
 * and last the view (`/@lat,lon,zoom`).
 */
function googlePlace(u: URL): PastedPlace | undefined {
  // Path segments stay as written until read: a name is decoded once, by pathText.
  const parts = u.pathname.split('/').filter(Boolean);
  const data = [parts.find((p) => p.startsWith('data=')), u.searchParams.get('data') ?? undefined]
    .map((d) => (d ? decoded(d) : ''))
    .join('');
  const pin = /!3d([+-]?\d+(?:\.\d+)?)!4d([+-]?\d+(?:\.\d+)?)/.exec(data);
  let pos: Position | undefined = pin ? pairOf(`${pin[1]},${pin[2]}`) : undefined;
  let address: string | undefined;
  const i = parts.findIndex((p) => p === 'place' || p === 'search');
  const named =
    i >= 0 && parts[i + 1] && !parts[i + 1].startsWith('@') && !parts[i + 1].startsWith('data=')
      ? searched(pathText(parts[i + 1]))
      : undefined;
  address = named?.address;
  pos ??= positionOf(named);
  for (const key of ['q', 'query', 'destination', 'daddr']) {
    const found = searched(u.searchParams.get(key));
    address ??= found?.address;
    pos ??= positionOf(found);
  }
  const centre = /!2d([+-]?\d+(?:\.\d+)?)!3d([+-]?\d+(?:\.\d+)?)/.exec(u.searchParams.get('pb') ?? '');
  if (centre) pos ??= pairOf(`${centre[2]},${centre[1]}`);
  for (const key of ['ll', 'center', 'sll']) pos ??= pairOf(u.searchParams.get(key));
  const at = parts.find((p) => p.startsWith('@'));
  if (at) pos ??= pairOf(at.slice(1).split(',').slice(0, 2).join(','));
  return placeOf(pos, address);
}

/** An OpenStreetMap link: its marker, a route's end or a position searched for, else the view or an embed's box. */
function osmPlace(u: URL): PastedPlace | undefined {
  const p = u.searchParams;
  let pos =
    pairOf(p.get('mlat') !== null && p.get('mlon') !== null ? `${p.get('mlat')},${p.get('mlon')}` : null) ?? pairOf(p.get('marker'));
  const route = p.get('route');
  if (route) pos ??= pairOf(route.split(';').pop());
  const query = searched(p.get('query'));
  pos ??= positionOf(query);
  // `#map=zoom/lat/lon`: where the view is, the place when nothing marks it.
  const view = /(?:^|[#&])map=\d+(?:\.\d+)?\/([^/&]+)\/([^/&]+)/.exec(u.hash);
  if (view) pos ??= pairOf(`${view[1]},${view[2]}`);
  // An embedded map with no marker shows the middle of its box: west, south, east and north, each given.
  const bbox = (p.get('bbox') ?? '').split(',').map((v) => finite(v));
  if (!pos && bbox.length === 4 && bbox.every((v) => v !== undefined)) {
    const [west, south, east, north] = bbox as number[];
    if (south <= north && west <= east)
      pos = { latitude: Number(((south + north) / 2).toFixed(6)), longitude: Number(((west + east) / 2).toFixed(6)) };
  }
  return placeOf(pos, query?.address);
}

/** An Apple Maps link: `coordinate=`, `ll=` or a position searched for, and its address or search. */
function applePlace(u: URL): PastedPlace | undefined {
  const p = u.searchParams;
  const words = searched(p.get('address') ?? p.get('q') ?? p.get('daddr'));
  const pos = pairOf(p.get('coordinate')) ?? pairOf(p.get('ll')) ?? positionOf(words) ?? pairOf(p.get('daddr')) ?? pairOf(p.get('sll'));
  return placeOf(pos, words?.address);
}

/** A Bing Maps link: a pushpin (`sp=point.lat_lon_name`), else the centre (`cp=lat~lon`), and its search. */
function bingPlace(u: URL): PastedPlace | undefined {
  const p = u.searchParams;
  const point = /(?:^|~)point\.([+-]?[\d.]+)_([+-]?[\d.]+)/.exec(p.get('sp') ?? '');
  const words = searched(p.get('q') ?? p.get('where1'));
  const pos = (point ? pairOf(`${point[1]},${point[2]}`) : undefined) ?? positionOf(words) ?? pairOf(p.get('cp')?.replace('~', ','));
  return placeOf(pos, words?.address);
}

/** The `src` of a pasted `<iframe>` snippet's opening tag (an attribute named so, never text inside another), or ''. */
function frameSource(text: string): string {
  const tag = /^<iframe\b((?:"[^"]*"|'[^']*'|[^'">])*)/i.exec(text)?.[1] ?? '';
  for (const m of tag.matchAll(/([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/g)) {
    if (m[1].toLowerCase() === 'src') return unescapeHtml((m[2] ?? m[3] ?? m[4] ?? '').trim());
  }
  return '';
}

/** Google's own hosts: google.com, google.co.uk, google.com.au, google.de, and maps.google on any of them. */
const GOOGLE_HOST = /^(?:maps\.)?google\.(?:com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/;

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
  const frame = /^<iframe\b/i.test(text);
  const src = frame ? frameSource(text) : text;
  // A link written without its scheme counts only when it names a map's own host.
  const schemed = /^https?:\/\//i.test(src) || src.startsWith('//');
  if (
    !frame &&
    !schemed &&
    !/^(?:www\.)?(?:maps\.)?(?:google|openstreetmap|osm|bing|maps\.apple|maps\.app\.goo|goo|g)\.[a-z.]+[/?#]/i.test(src)
  )
    return { status: 'none' };
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(src) ? src : src.startsWith('//') ? `https:${src}` : `https://${src}`);
  } catch {
    return frame ? { status: 'refused', message: 'This embed snippet has no map address in it.' } : { status: 'none' };
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const under = (path: string) => u.pathname === path || u.pathname.startsWith(`${path}/`);
  if (
    host === 'maps.app.goo.gl' ||
    (host === 'goo.gl' && under('/maps')) ||
    (host === 'g.co' && under('/kgs')) ||
    (host === 'osm.org' && under('/go'))
  )
    return { status: 'refused', message: SHORT_LINK };
  let place: PastedPlace | undefined;
  if (GOOGLE_HOST.test(host) && (host.startsWith('maps.') || u.pathname === '/maps' || u.pathname.startsWith('/maps/')))
    place = googlePlace(u);
  else if (host === 'openstreetmap.org' || host.endsWith('.openstreetmap.org') || host === 'osm.org') place = osmPlace(u);
  else if (host === 'maps.apple.com' || host === 'maps.apple') place = applePlace(u);
  else if (host === 'bing.com' && (u.pathname === '/maps' || u.pathname.startsWith('/maps/'))) place = bingPlace(u);
  else return frame ? { status: 'refused', message: 'This embed snippet is not a Google Maps or OpenStreetMap map.' } : { status: 'none' };
  return place
    ? { status: 'place', place }
    : {
        status: 'refused',
        message:
          'This map link does not say where the place is. Copy the link while the map shows the place, or paste its latitude and longitude.'
      };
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
export function pastedMapProps(
  text: unknown,
  props: Record<string, unknown>,
  into: MapPlaceProp
): Partial<Record<MapPlaceProp, string>> | { problem: string } | null {
  const read = readPastedPlace(text);
  if (read.status === 'none') return null;
  if (read.status === 'refused') return { problem: read.message };
  const { latitude, longitude, address } = read.place;
  // Two whole numbers typed into the address (“021 123”) are more likely part of one than a position.
  if (
    into === 'address' &&
    typeof text === 'string' &&
    !address &&
    !/\./.test(text) &&
    !/^(?:<|geo:|https?:|\/\/|www\.)/i.test(text.trim())
  )
    return null;
  const out: Partial<Record<MapPlaceProp, string>> = {};
  const coords = latitude !== undefined && longitude !== undefined;
  if (coords && (Math.abs(latitude) > MAX_LAT || Math.abs(longitude) > MAX_LON))
    return {
      problem: `That place is off the map: a map shows latitudes from -${MAX_LAT} to ${MAX_LAT} and longitudes from -${MAX_LON} to ${MAX_LON}.`
    };
  if (coords) {
    out.latitude = coordinateText(latitude);
    out.longitude = coordinateText(longitude);
  }
  if (address && (!coords || into === 'address' || blank(props.address))) out.address = address;
  // A map link left in Address would keep the map unset, whichever field the place went into.
  else if (typeof props.address === 'string' && isMapLink(props.address)) out.address = '';
  return out;
}
