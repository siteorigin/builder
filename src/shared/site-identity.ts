/**
 * Who publishes the site (`SiteDoc.identity`): an organization, a local business or a person, with the name, logo,
 * profiles elsewhere and contact details search engines and AI answer engines read from the pages' structured data
 * (generator/seo-graph.ts). Every value is checked here, the same way when Site details saves it, when the engine
 * applies `site.update`, and when the website is built from a file edited by hand, which keeps only what passes.
 */
import type { EntityKind, SiteDoc, SiteIdentity } from './types';
import { dialString, listsTwoNumbers } from './contact-links';
import { readPastedPlace } from './map';

export const ENTITY_KINDS: readonly EntityKind[] = ['Organization', 'LocalBusiness', 'Person'];
export const ENTITY_KIND_LABELS: Record<EntityKind, string> = {
  Organization: 'Organization',
  LocalBusiness: 'Local business',
  Person: 'Person'
};
/** How an unset kind reads. Search engines are still told it is an organization (see sitePublisher). */
export const ENTITY_KIND_UNSET_LABEL = 'Not chosen';
export const isEntityKind = (v: unknown): v is EntityKind => typeof v === 'string' && (ENTITY_KINDS as readonly string[]).includes(v);

/**
 * The Schema.org subtypes of LocalBusiness a local business can be, as [type, label, whether it serves food or drink].
 * The ones with food take a cuisine, a menu and reservations.
 */
export const BUSINESS_TYPES = [
  ['Restaurant', 'Restaurant', true],
  ['CafeOrCoffeeShop', 'Cafe or coffee shop', true],
  ['Bakery', 'Bakery', true],
  ['BarOrPub', 'Bar or pub', true],
  ['FastFoodRestaurant', 'Fast food restaurant', true],
  ['IceCreamShop', 'Ice cream shop', true],
  ['Brewery', 'Brewery', true],
  ['Winery', 'Winery', true],
  ['Distillery', 'Distillery', true],
  ['FoodEstablishment', 'Other food or drink business', true],
  ['LodgingBusiness', 'Lodging', false],
  ['Hotel', 'Hotel', false],
  ['BedAndBreakfast', 'Bed and breakfast', false],
  ['BeautySalon', 'Beauty salon', false],
  ['HairSalon', 'Hair salon', false],
  ['DaySpa', 'Day spa', false],
  ['HealthAndBeautyBusiness', 'Health and beauty', false],
  ['MedicalBusiness', 'Medical business', false],
  ['Dentist', 'Dentist', false],
  ['Physician', 'Physician', false],
  ['LegalService', 'Legal service', false],
  ['AccountingService', 'Accounting service', false],
  ['RealEstateAgent', 'Real estate agent', false],
  ['HomeAndConstructionBusiness', 'Home and construction', false],
  ['Electrician', 'Electrician', false],
  ['Plumber', 'Plumber', false],
  ['AutomotiveBusiness', 'Automotive business', false],
  ['Store', 'Store', false],
  ['SportsActivityLocation', 'Sports or fitness', false],
  ['EntertainmentBusiness', 'Entertainment business', false]
] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number][0];
/** The subtypes as a list a schema's enum takes. */
export const BUSINESS_TYPE_IDS = BUSINESS_TYPES.map(([t]) => t) as unknown as [BusinessType, ...BusinessType[]];
export const BUSINESS_TYPE_LABELS: Record<string, string> = Object.fromEntries(BUSINESS_TYPES.map(([t, label]) => [t, label]));
export const isBusinessType = (v: unknown): v is BusinessType => typeof v === 'string' && Object.hasOwn(BUSINESS_TYPE_LABELS, v);
/** Whether a subtype serves food or drink, and so takes a cuisine, a menu and reservations. */
export const isFoodBusiness = (v: unknown): boolean => BUSINESS_TYPES.some(([t, , food]) => t === v && food);

/** The most each identity field holds. */
export const IDENTITY_LIMITS = {
  cuisines: 10,
  cuisineLine: 60,
  name: 120,
  url: 300,
  profiles: 20,
  twitterSite: 16,
  address: 300,
  streetAddress: 200,
  addressLocality: 100,
  addressRegion: 100,
  postalCode: 20,
  addressCountry: 60,
  telephone: 40,
  email: 254,
  hours: 14,
  hoursLine: 60,
  hoursTyped: 160,
  hoursNote: 120,
  areas: 20,
  areaLine: 100,
  priceRange: 40
} as const;

/** The identity fields, in the order Site details shows them. */
export const IDENTITY_FIELDS = [
  'kind',
  'name',
  'url',
  'logo',
  'sameAs',
  'twitterSite',
  'address',
  'telephone',
  'email',
  'streetAddress',
  'addressLocality',
  'addressRegion',
  'postalCode',
  'addressCountry',
  'areaServed',
  'openingHours',
  'hoursNote',
  'priceRange',
  'geo',
  'businessType',
  'servesCuisine',
  'hasMenu',
  'acceptsReservations'
] as const satisfies ReadonlyArray<keyof SiteIdentity>;

/**
 * The parts of a local business's postal address, named as Schema.org's PostalAddress names them, in the order Site
 * details shows them. They are said only to search engines, beside the address line the site shows (`address`), which
 * the author writes as their country writes addresses: the parts never make up that line, nor it them (#4107).
 */
export const ADDRESS_PARTS = ['streetAddress', 'addressLocality', 'addressRegion', 'postalCode', 'addressCountry'] as const;
export type AddressPart = (typeof ADDRESS_PARTS)[number];
/** Each part as the editor names it. */
export const ADDRESS_PART_NAMES: Record<AddressPart, string> = {
  streetAddress: 'street address',
  addressLocality: 'city or locality',
  addressRegion: 'region',
  postalCode: 'postal code',
  addressCountry: 'country'
};

/** A change to the identity: a field given a value takes it; one given null, "" or an empty list is cleared. */
export type IdentityPatch = { [K in keyof SiteIdentity]?: (K extends 'businessType' ? string : SiteIdentity[K]) | null };

export type Checked<T> = { ok: true; value: T } | { ok: false; message: string };
const ok = <T>(value: T): Checked<T> => ({ ok: true, value });
const no = <T>(message: string): Checked<T> => ({ ok: false, message });

/** Text on one line, with runs of spaces closed up. */
const oneLine = (v: string) => v.replace(/\s+/g, ' ').trim();

/**
 * A web address of the publisher or one of its profiles ("https://www.wikidata.org/wiki/Q42"): http or https with a
 * host, and nothing a browser would have to repair. Kept as the parser writes it. Empty text is no address.
 */
export function checkProfileUrl(input: string, what = 'The address'): Checked<string> {
  const text = input.trim();
  if (!text) return ok('');
  if (text.length > IDENTITY_LIMITS.url) return no(`${what} can be at most ${IDENTITY_LIMITS.url} characters.`);
  if (/[\s\u0000-\u001f\u007f\\]/.test(text)) return no(`${what} can’t contain spaces or backslashes.`);
  if (!/^[a-z][a-z\d+.-]*:/i.test(text) || /^[^/:]+:\d/.test(text))
    return no(`${what} needs https:// before it, such as https://${text.replace(/^\/+/, '')}.`);
  if (!/^https?:\/\/[^/?#]/i.test(text)) return no(`${what} must start with https:// and a host name.`);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return no(`${what} is not one browsers can open.`);
  }
  if (!url.hostname) return no(`${what} needs a host name after https://.`);
  if (url.username || url.password) return no(`Leave the user name and password out of ${what[0].toLowerCase()}${what.slice(1)}.`);
  // The limit is on the address as it is kept, so one saved is never refused when the website reads it again.
  if (url.href.length > IDENTITY_LIMITS.url)
    return no(`${what} can be at most ${IDENTITY_LIMITS.url} characters, written as browsers send it.`);
  return ok(url.href);
}

/** An X (Twitter) handle, written with its @ ("riverside" and "@riverside" are "@riverside"). */
export function checkTwitterHandle(input: string): Checked<string> {
  const text = input.trim();
  if (!text) return ok('');
  const body = text.replace(/^@/, '');
  if (!/^[A-Za-z0-9_]{1,15}$/.test(body)) return no('An X handle is up to 15 letters, numbers and underscores, such as @riverside.');
  return ok(`@${body}`);
}

/**
 * An email address: one mailbox, nothing around it. A ? in it would end the address in the email links that open it
 * (mailto:), so none is taken.
 */
export function checkEmail(input: string): Checked<string> {
  const text = input.trim();
  if (!text) return ok('');
  if (text.length > IDENTITY_LIMITS.email || !/^[^\s@<>()",;:\\?]+@(?:[^\s@<>()",;:/\\?#.]+\.)+[^\s@<>()",;:/\\?#.]+$/.test(text))
    return no(`“${text}” is not an email address, such as hello@example.com.`);
  return ok(text);
}

/**
 * A telephone number as people dial it: digits, with spaces, “+”, brackets, dots or dashes between them, and at least
 * three of them left to dial once a bracketed trunk zero is dropped (“+358 (0)” dials nothing).
 */
export function checkTelephone(input: string): Checked<string> {
  const text = oneLine(input);
  if (!text) return ok('');
  if (text.length > IDENTITY_LIMITS.telephone || !/^\+?[\d\s().\-/]+$/.test(text) || (dialString(text).match(/\d/g) ?? []).length < 3)
    return no(`“${text}” is not a telephone number, such as +27 21 555 0134.`);
  if (listsTwoNumbers(text)) return no('Enter one telephone number. A second number can go in the page text, not here.');
  return ok(text);
}

const DAY_CODES = ['mo', 'tu', 'we', 'th', 'fr', 'sa', 'su'] as const;
const ENGLISH_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** Each way a day is written ("mo", "mon", "monday", "tues", "thurs"), to its Schema.org code. */
const DAY_WORDS = new Map<string, string>(
  ENGLISH_DAYS.flatMap((name, i) => {
    const code = DAY_CODES[i];
    const forms = [
      code,
      name.slice(0, 3).toLowerCase(),
      name.toLowerCase(),
      ...(code === 'tu' ? ['tues'] : code === 'th' ? ['thu', 'thur', 'thurs'] : [])
    ];
    return forms.map((f) => [f, `${code[0].toUpperCase()}${code[1]}`] as [string, string]);
  })
);
const DAY_RANGE = new Set(['-', 'to', 'through', 'thru']);
const DAY_LIST = new Set([',', '&', 'and']);
const EVERY_DAY = /^(?:daily|all week)$/;
const ALL_DAY = /^(?:open )?(?:all day|24 ?(?:hours|hrs|h)|24\/7)$/;
const TIME = String.raw`(?:(\d{1,2})(?:[:.](\d{2}))? ?([ap]m)?|(noon|midnight))`;
const TIMES = new RegExp(`^${TIME} ?(?:-|to|until|till) ?${TIME}$`);

/** The days of a period as Schema.org writes them ("Mo-Fr,Sa"), from days as people write them, or null. */
function periodDays(text: string): string | null {
  if (EVERY_DAY.test(text)) return 'Mo-Su';
  const tokens = text.match(/[a-z]+|[-,&]|\S/g) ?? [];
  const groups: string[] = [];
  let i = 0;
  const day = () => DAY_WORDS.get(tokens[i++] ?? '');
  while (i < tokens.length) {
    if (groups.length) {
      if (!DAY_LIST.has(tokens[i++])) return null;
      // "Mo, Tu and We": a comma before "and" is the same list.
      if (tokens[i - 1] === ',' && tokens[i] === 'and') i++;
    }
    const from = day();
    if (!from) return null;
    if (DAY_RANGE.has(tokens[i])) {
      i++;
      const to = day();
      if (!to) return null;
      groups.push(`${from}-${to}`);
    } else groups.push(from);
  }
  return groups.length ? groups.join(',') : null;
}

interface ClockTime {
  h: number;
  min: number;
  /** am or pm, when written. */
  half?: 'am' | 'pm';
  word?: 'noon' | 'midnight';
  /** Whether minutes were written ("5:30"). */
  minutes: boolean;
  /** Whether the hour was written with a leading zero ("09"), which only a 24-hour clock does. */
  padded: boolean;
}

/** Minutes into the day, `half` given or not: 12am is the day's start, and an end at midnight is its end (24:00). */
function minutesOf(t: ClockTime, half: 'am' | 'pm' | undefined, end: boolean): number | null {
  if (t.word) return t.word === 'noon' ? 720 : end ? 1440 : 0;
  if (t.min > 59) return null;
  if (!half) return t.h > 24 || (t.h === 24 && t.min) ? null : t.h * 60 + t.min;
  if (t.h < 1 || t.h > 12) return null;
  return ((t.h % 12) + (half === 'pm' ? 12 : 0)) * 60 + t.min;
}

/**
 * The hours of a period on a 24-hour clock ("09:00-17:00"), from hours as people write them: "9am-5pm",
 * "9:30am to 5:30pm", "10-2pm", "9am-5", "09:00-17:00", "noon to 6pm". An hour written alone, with no minutes and no
 * am or pm ("9-5"), takes its half of the day from the other end; with neither end saying one, it is no answer. Nor
 * is a range with minutes that either clock reads and that would only fit overnight on a 24-hour one ("9-5:30").
 */
function periodHours(text: string): string | null {
  const m = TIMES.exec(text);
  if (!m) return null;
  const read = (h?: string, min?: string, half?: string, word?: string): ClockTime =>
    word
      ? { h: 0, min: 0, word: word as ClockTime['word'], minutes: false, padded: false }
      : {
          h: Number(h),
          min: Number(min ?? 0),
          half: half as ClockTime['half'],
          minutes: min !== undefined,
          padded: h!.length > 1 && h![0] === '0'
        };
  const from = read(m[1], m[2], m[3], m[4]);
  const to = read(m[5], m[6], m[7], m[8]);
  // The half of the day an end says: its am or pm, or noon's afternoon. Midnight says none: "10:00-midnight" is a
  // 24-hour clock's.
  const said = (t: ClockTime): ClockTime['half'] => t.half ?? (t.word === 'noon' ? 'pm' : undefined);
  // An hour from 1 to 12 with no am or pm and no leading zero ("5", "5:30") can be read on either clock.
  const either = (t: ClockTime) => !t.half && !t.word && !t.padded && t.h >= 1 && t.h <= 12;
  const fromHalf = said(from);
  const toHalf = said(to);
  const flip = (half: 'am' | 'pm') => (half === 'am' ? 'pm' : 'am');
  let a: number | null;
  let b: number | null;
  if (either(from) && toHalf) {
    // "10-2pm" opens at 10am, "1-5pm" at 1pm, "8-2am" at 8pm: the half that opens before it closes, or the evening
    // before a close after midnight.
    b = minutesOf(to, to.half, true);
    a = minutesOf(from, toHalf, false);
    if (a !== null && b !== null && a >= b) a = minutesOf(from, flip(toHalf), false);
  } else if (either(to) && fromHalf) {
    // "9am-5" and "9am-5:30" close in the afternoon, "noon-5" at 5pm: the half that closes after it opens.
    a = minutesOf(from, from.half, false);
    b = minutesOf(to, fromHalf, true);
    if (a !== null && b !== null && b <= a) b = minutesOf(to, flip(fromHalf), true);
  } else {
    // Neither end says a half: a 24-hour clock, unless both are bare hours ("9-5"), which could be either.
    if (either(from) && either(to) && !from.minutes && !to.minutes) return null;
    a = minutesOf(from, from.half, false);
    b = minutesOf(to, to.half, true);
  }
  if (a === null || b === null) return null;
  // "9-5:30" closes before it opens on a 24-hour clock, so ask which was meant. Hours written exactly as a period keeps
  // them are taken as overnight ("11am-10am" is kept as "11:00-10:00" and read again from there).
  if (either(from) && either(to) && b <= a && !/^\d\d:\d\d-\d\d:\d\d$/.test(text)) return null;
  const hhmm = (n: number) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
  return `${hhmm(a)}-${hhmm(b)}`;
}

/**
 * One period a business is open, written as Schema.org writes it ("Mo-Fr 09:00-17:00", "Sa 10:00-14:00") from the
 * way people write it: two- and three-letter days and whole day names, ranges with "-" or "to" and lists with ","
 * or "and" ("Mon-Fri", "Tuesday to Saturday", "Mon, Wed and Fri", "daily"), then the hours on a 24-hour clock or
 * with am and pm ("9am-5pm", "9:30am - 5:30pm", "noon to 6pm"). Days alone ("Sa", "Saturday, all day") mean open all
 * day. Every period openingHoursText writes in English is taken back as the period it came from.
 */
export function checkOpeningHours(input: string): Checked<string> {
  const shown = oneLine(input);
  if (!shown) return ok('');
  if (shown.length > IDENTITY_LIMITS.hoursTyped)
    return no(`An opening period can be at most ${IDENTITY_LIMITS.hoursTyped} characters, such as Mon-Fri 9am-5pm.`);
  const refused = no<string>(`“${shown}” is not a period such as Mon-Fri 9am-5pm or Mo-Fr 09:00-17:00: the days, then the hours.`);
  const text = shown
    .toLowerCase()
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/(\d) ?([ap])\.? ?m\b\.?/g, '$1$2m')
    .replace(/\b(mon|tues?|wed|thu(?:rs?)?|fri|sat|sun)\./g, '$1')
    .replace(/ ?- ?/g, '-')
    .replace(/ ?, ?/g, ', ')
    .replace(/\b(?:7 days(?: a week)?|every ?day)\b/g, 'daily');
  // The days end where the hours begin: the first figure, or a word that says when.
  const at = text.search(/\d|\b(?:noon|midnight|all day|open)\b/);
  // A separator before the hours is no part of the days; one with no hours after it ("Mon,", "Monday-") leaves them
  // unfinished.
  const days = periodDays(at < 0 ? text : text.slice(0, at).replace(/[\s,:]+$/, ''));
  if (!days) return refused;
  const timePart = at < 0 ? '' : text.slice(at).trim();
  let period: string;
  if (!timePart || ALL_DAY.test(timePart)) period = days;
  else {
    const hours = periodHours(timePart);
    if (!hours) return refused;
    period = `${days} ${hours}`;
  }
  // The limit is on the period as it is kept (hours padded), so one saved is never dropped when the website reads it.
  return period.length <= IDENTITY_LIMITS.hoursLine ? ok(period) : refused;
}

/** "9am", "9:30am", "12pm" at noon, "12am" at its start and "midnight" at its end, as English writes opening hours. */
function englishTime(h: number, min: number): string {
  if (h === 24) return 'midnight';
  const shown = `${h % 12 || 12}${min ? `:${String(min).padStart(2, '0')}` : ''}`;
  return `${shown}${h < 12 ? 'am' : 'pm'}`;
}

/** "Monday, Wednesday and Friday": the last two joined by "and". */
const englishList = (parts: string[]) =>
  parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;

/** How one language names the days and the hours, from the platform's own names for them. */
interface LocalWords {
  locale: string;
  day: (i: number) => string;
  time: (h: number, min: number) => string;
  list: (parts: string[]) => string;
}

/**
 * The platform's words for `language`, or for its language alone when the platform takes no more of it ("zh" for
 * "zh-cmn-Hans"); null for English, which says hours its own way, and for a language the platform does not know.
 */
function localWords(language: string): LocalWords | null {
  for (const tag of [language, language.split('-')[0]]) {
    let locale: string;
    try {
      locale = new Intl.DateTimeFormat(tag).resolvedOptions().locale;
    } catch {
      continue;
    }
    // A language the platform has no words for resolves to its own default, which is no answer. An old name for a
    // language ("iw") resolves to its own ("he").
    let asked: string;
    try {
      asked = Intl.getCanonicalLocales(tag)[0];
    } catch {
      continue;
    }
    if (locale.split('-')[0].toLowerCase() !== asked.split('-')[0].toLowerCase()) continue;
    if (/^en\b/i.test(locale)) return null;
    const day = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' });
    const clock = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' });
    // The end of the day is 24:00, which a clock that starts the day at 0:00 cannot say.
    const end = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', hourCycle: 'h24', timeZone: 'UTC' });
    const list = new Intl.ListFormat(locale, { type: 'conjunction' });
    // 2024-01-01 was a Monday.
    return {
      locale,
      day: (i) => day.format(Date.UTC(2024, 0, 1 + i)),
      time: (h, min) => (h === 24 ? end : clock).format(Date.UTC(2024, 0, 1, h % 24, min)),
      list: (parts) => list.format(parts)
    };
  }
  return null;
}

/**
 * Opening hours as visitors read them, in the site's language: “Monday to Friday, 9am – 5pm” for Schema.org's
 * “Mo-Fr 09:00-17:00”, the periods joined with semicolons. A period of days alone is open all day: “all day” in
 * English, the whole day's hours in another language. Each period is checked as Site details keeps it, and one that
 * is not usable is left out. A language the platform does not know is written in English.
 */
export function openingHoursText(periods: readonly string[], language = 'en'): string {
  const words = localWords(language);
  const dayName = (code: string) => {
    const i = DAY_CODES.indexOf(code.toLowerCase() as (typeof DAY_CODES)[number]);
    return words ? words.day(i) : ENGLISH_DAYS[i];
  };
  const time = words ? words.time : englishTime;
  const out: string[] = [];
  for (const raw of periods) {
    const c = checkOpeningHours(raw);
    if (!c.ok || !c.value) continue;
    const [days, hours] = c.value.split(' ');
    const groups = days.split(',').map((g) => {
      const [from, to] = g.split('-');
      return to ? `${dayName(from)}${words ? ' – ' : ' to '}${dayName(to)}` : dayName(from);
    });
    const named = words ? words.list(groups) : englishList(groups);
    let text: string;
    if (!hours) text = words ? `${named}, ${time(0, 0)} – ${time(24, 0)}` : `${named}, all day`;
    else {
      const [from, to] = hours.split('-').map((t) => t.split(':').map(Number));
      text = `${named}, ${time(from[0], from[1])} – ${time(to[0], to[1])}`;
    }
    out.push(text.charAt(0).toLocaleUpperCase(words?.locale ?? 'en') + text.slice(1));
  }
  return out.join('; ');
}

/**
 * A map position typed as “latitude, longitude” (“-33.92, 18.42”), or pasted as a link to the place on a map or a
 * map's embed snippet (shared/map.ts). Empty text is none.
 */
export function checkCoordinates(input: string): Checked<{ latitude: number; longitude: number } | null> {
  const text = input.trim();
  if (!text) return ok(null);
  const pasted = readPastedPlace(text);
  if (pasted.status === 'refused') return no(pasted.message);
  if (pasted.status === 'place') {
    const { latitude, longitude } = pasted.place;
    if (latitude === undefined || longitude === undefined)
      return no(
        'This map link names the place but not its position. Copy the link while the map shows the place, or enter the latitude and longitude, such as -33.92, 18.42.'
      );
    return checkGeo({ latitude, longitude });
  }
  const parts = text.split(/\s*[,;]\s*|\s+/).filter(Boolean);
  if (parts.length !== 2 || parts.some((p) => !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(p)))
    return no('Enter the latitude and the longitude as two numbers, such as -33.92, 18.42.');
  return checkGeo({ latitude: Number(parts[0]), longitude: Number(parts[1]) });
}

/** A map position: a latitude from -90 to 90 and a longitude from -180 to 180. */
export function checkGeo(geo: unknown): Checked<{ latitude: number; longitude: number } | null> {
  const g = (geo && typeof geo === 'object' ? geo : {}) as { latitude?: unknown; longitude?: unknown };
  const { latitude, longitude } = g;
  if (typeof latitude !== 'number' || typeof longitude !== 'number' || !Number.isFinite(latitude) || !Number.isFinite(longitude))
    return no('A map position needs both a latitude and a longitude.');
  if (latitude < -90 || latitude > 90) return no(`The latitude ${latitude} is not on the map: it runs from -90 to 90.`);
  if (longitude < -180 || longitude > 180) return no(`The longitude ${longitude} is not on the map: it runs from -180 to 180.`);
  return ok({ latitude, longitude });
}

/** Map positions as Site details shows them: “latitude, longitude”. */
export const coordinatesText = (geo: SiteIdentity['geo']): string =>
  geo && typeof geo.latitude === 'number' && typeof geo.longitude === 'number' ? `${geo.latitude}, ${geo.longitude}` : '';

/** Profile addresses, one per line or a list, checked and each kept once, in order. A refusal names the line. */
export function checkProfiles(input: string | readonly unknown[]): Checked<string[]> {
  if (typeof input !== 'string' && input.some((v) => typeof v !== 'string'))
    return no('Each profile address is text, such as https://www.wikidata.org/wiki/Q42.');
  const lines = typeof input === 'string' ? input.split(/\r?\n/) : (input as string[]);
  const out: string[] = [];
  for (const [i, line] of lines.entries()) {
    const c = checkProfileUrl(line, lines.length > 1 ? `The profile address on line ${i + 1}` : 'The profile address');
    if (!c.ok) return c;
    if (c.value && !out.includes(c.value)) out.push(c.value);
  }
  if (out.length > IDENTITY_LIMITS.profiles) return no(`List at most ${IDENTITY_LIMITS.profiles} profile addresses.`);
  return ok(out);
}

/** Opening hours, one period per line or a list, each checked and kept once, in order. */
export function checkHoursList(input: string | readonly unknown[]): Checked<string[]> {
  if (typeof input !== 'string' && input.some((v) => typeof v !== 'string'))
    return no('Each opening period is text, such as Mo-Fr 09:00-17:00.');
  // Periods written on one line are parted by semicolons, as the website writes them out; one left out between them
  // ("Mon-Fri;") is refused rather than read as the line without it.
  const lines: string[] = [];
  for (const line of typeof input === 'string' ? input.split(/\r?\n/) : (input as string[])) {
    const parts = typeof input === 'string' ? line.split(';') : [line];
    if (parts.length > 1 && parts.some((p) => !p.trim()))
      return no(`“${oneLine(line)}” has a semicolon with no period after it, such as Mon-Fri 9am-5pm; Sat 10am-2pm.`);
    lines.push(...parts);
  }
  const out: string[] = [];
  for (const line of lines) {
    const c = checkOpeningHours(line);
    if (!c.ok) return c;
    if (c.value && !out.includes(c.value)) out.push(c.value);
  }
  if (out.length > IDENTITY_LIMITS.hours) return no(`List at most ${IDENTITY_LIMITS.hours} opening periods.`);
  return ok(out);
}

/**
 * Where a local business works, one area per line or a list ("Cape Town Southern Suburbs"), each on one line and
 * kept once, in order. A refusal names the line.
 */
export function checkAreaList(input: string | readonly unknown[]): Checked<string[]> {
  if (typeof input !== 'string' && input.some((v) => typeof v !== 'string'))
    return no('Each service area is text, such as Cape Town Southern Suburbs.');
  const lines = typeof input === 'string' ? input.split(/\r?\n/) : (input as string[]);
  const out: string[] = [];
  for (const [i, line] of lines.entries()) {
    const c = checkArea(line, lines.length > 1 ? `The service area on line ${i + 1}` : 'The service area');
    if (!c.ok) return c;
    if (c.value && !out.includes(c.value)) out.push(c.value);
  }
  if (out.length > IDENTITY_LIMITS.areas) return no(`List at most ${IDENTITY_LIMITS.areas} service areas.`);
  return ok(out);
}

/** One service area, on one line. */
const checkArea = (value: string, what = 'The service area') => checkLine(value, IDENTITY_LIMITS.areaLine, what);

/** What a food business serves, one per line or a list, each on one line and kept once, in order. */
export function checkCuisineList(input: string | readonly unknown[]): Checked<string[]> {
  if (typeof input !== 'string' && input.some((v) => typeof v !== 'string')) return no('Each cuisine is text, such as Italian.');
  const lines = typeof input === 'string' ? input.split(/\r?\n/) : (input as string[]);
  const out: string[] = [];
  for (const [i, line] of lines.entries()) {
    const c = checkLine(line, IDENTITY_LIMITS.cuisineLine, lines.length > 1 ? `The cuisine on line ${i + 1}` : 'The cuisine');
    if (!c.ok) return c;
    if (c.value && !out.includes(c.value)) out.push(c.value);
  }
  if (out.length > IDENTITY_LIMITS.cuisines) return no(`List at most ${IDENTITY_LIMITS.cuisines} cuisines.`);
  return ok(out);
}

/** Short text on one line, up to `max` characters. */
function checkLine(value: string, max: number, what: string): Checked<string> {
  const text = oneLine(value);
  return text.length > max ? no(`${what} can be at most ${max} characters.`) : ok(text);
}

/** Checks one field's new value: what to store (empty: clear it), or why it can't be. */
function checkField(key: keyof SiteIdentity, value: unknown, isImage: (id: string) => boolean): Checked<unknown> {
  const text = typeof value === 'string' ? value : '';
  switch (key) {
    case 'kind':
      return isEntityKind(value) ? ok(value) : no(`Choose who publishes the site: ${ENTITY_KINDS.join(', ')}.`);
    case 'name':
      return checkLine(text, IDENTITY_LIMITS.name, 'The name');
    case 'url':
      return checkProfileUrl(text, 'The home page address');
    case 'logo':
      return text && !isImage(text) ? no('Logo image not found.') : ok(text);
    case 'sameAs':
      return Array.isArray(value) ? checkProfiles(value) : no('Profile addresses are a list.');
    case 'twitterSite':
      return checkTwitterHandle(text);
    case 'address':
      return checkLine(text, IDENTITY_LIMITS.address, 'The address');
    case 'streetAddress':
    case 'addressLocality':
    case 'addressRegion':
    case 'postalCode':
    case 'addressCountry':
      return checkLine(text, IDENTITY_LIMITS[key], `The ${ADDRESS_PART_NAMES[key]}`);
    case 'telephone':
      return checkTelephone(text);
    case 'email':
      return checkEmail(text);
    case 'areaServed':
      return Array.isArray(value) ? checkAreaList(value) : no('Service areas are a list.');
    case 'openingHours':
      return Array.isArray(value) ? checkHoursList(value) : no('Opening hours are a list.');
    case 'hoursNote':
      return checkLine(text, IDENTITY_LIMITS.hoursNote, 'The hours note');
    case 'priceRange':
      return checkLine(text, IDENTITY_LIMITS.priceRange, 'The price range');
    case 'geo':
      return checkGeo(value);
    case 'businessType':
      return isBusinessType(value) ? ok(value) : no(`Choose one of the business types: ${BUSINESS_TYPES.map(([t]) => t).join(', ')}.`);
    case 'servesCuisine':
      return Array.isArray(value) ? checkCuisineList(value) : no('Cuisines are a list.');
    case 'hasMenu':
      return checkProfileUrl(text, 'The menu address');
    case 'acceptsReservations':
      return typeof value === 'boolean' ? ok(value) : no('Whether reservations are taken is yes or no.');
  }
}

const isEmpty = (v: unknown) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

/** What only a local business has: kept only while the identity is one, so nothing hidden comes back with a later switch. */
export const BUSINESS_FIELDS = [
  'streetAddress',
  'addressLocality',
  'addressRegion',
  'postalCode',
  'addressCountry',
  'areaServed',
  'openingHours',
  'hoursNote',
  'priceRange',
  'geo',
  'businessType',
  'servesCuisine',
  'hasMenu',
  'acceptsReservations'
] as const satisfies ReadonlyArray<keyof SiteIdentity>;
/** What only a food or drink business has: kept only while the business type serves food or drink. */
export const FOOD_FIELDS = ['servesCuisine', 'hasMenu', 'acceptsReservations'] as const satisfies ReadonlyArray<keyof SiteIdentity>;

/**
 * The identity once `patch` is applied to `current` (whatever was stored, even something edited into another shape
 * by hand), or why it can't be: each field given a value is checked, and one given null, "" or an empty list is
 * cleared. A patch of null clears the whole identity. Undefined when nothing is left. The postal address's parts,
 * service areas, opening hours, price range and map position belong to a local business: another kind clears them, and
 * refuses them in the same patch.
 */
export function patchIdentity(
  current: unknown,
  patch: IdentityPatch | null,
  isImage: (id: string) => boolean
): Checked<SiteIdentity | undefined> {
  if (patch === null) return ok(undefined);
  const next: Record<string, unknown> =
    current && typeof current === 'object' && !Array.isArray(current) ? { ...(current as Record<string, unknown>) } : {};
  const was = next.kind;
  for (const key of IDENTITY_FIELDS) {
    if (!Object.hasOwn(patch, key) || patch[key] === undefined) continue;
    const value = patch[key];
    if (isEmpty(value)) {
      delete next[key];
      continue;
    }
    const c = checkField(key, value, isImage);
    if (!c.ok) return c;
    if (isEmpty(c.value)) delete next[key];
    else next[key] = c.value;
  }
  if (next.kind !== 'LocalBusiness') {
    const given = BUSINESS_FIELDS.filter((key) => Object.hasOwn(patch, key) && patch[key] !== undefined && !isEmpty(next[key]));
    if (given.length)
      return no(
        'The parts of a postal address, service areas, opening hours and their note, a price range and a map position are said of a local business: choose Local business as who publishes the site first.'
      );
    // Choosing another kind clears them; an edit of another field, or the same kind again, leaves whatever is stored alone.
    if (next.kind !== was) for (const key of BUSINESS_FIELDS) delete next[key];
  }
  if (next.kind === 'LocalBusiness' && !isFoodBusiness(next.businessType)) {
    const given = FOOD_FIELDS.filter((key) => Object.hasOwn(patch, key) && patch[key] !== undefined && !isEmpty(next[key]));
    if (given.length)
      return no('A cuisine, a menu and reservations are said of a food or drink business: choose a type such as Restaurant or Cafe first.');
    // Choosing a type that serves no food clears them; a patch of something else leaves what is stored alone.
    if (Object.hasOwn(patch, 'businessType') || next.kind !== was) for (const key of FOOD_FIELDS) delete next[key];
  }
  return ok(Object.keys(next).length ? (next as SiteIdentity) : undefined);
}

/** The site's X (Twitter) handle, when its identity has a usable one. */
export function siteTwitterHandle(site: SiteDoc): string | undefined {
  const raw: unknown = site.identity;
  const v = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).twitterSite : undefined;
  const c = typeof v === 'string' ? checkTwitterHandle(v) : undefined;
  return c?.ok && c.value ? c.value : undefined;
}

/** The publisher as the website describes it: every value checked as the editor saves it, and anything else left out. */
export interface Publisher {
  kind: EntityKind;
  /** Whether the author chose the kind; the website describes an organization until then. */
  chosen: boolean;
  /** Its own name, when the identity gives one: the site's name otherwise. */
  name: string;
  url?: string;
  /** The logo's asset ID, when it is a picture in the library. */
  logo?: string;
  sameAs: string[];
  twitterSite?: string;
  /** The address line the site shows, as the author wrote it. */
  address?: string;
  telephone?: string;
  email?: string;
  /** A local business's postal address for search engines: the parts it was given, when it was given any. */
  postalAddress?: Partial<Record<AddressPart, string>>;
  /** Said of a local business only. */
  areaServed: string[];
  openingHours: string[];
  /** How the opening hours are said beyond the periods ("By appointment only"): shown with them, never in structured data. */
  hoursNote?: string;
  priceRange?: string;
  geo?: { latitude: number; longitude: number };
  /** The Schema.org subtype of a local business; absent: a plain local business. */
  businessType?: BusinessType;
  /** Said of a food or drink business only. */
  servesCuisine: string[];
  hasMenu?: string;
  acceptsReservations?: boolean;
}

/** The usable value of one field as stored, if it has one. */
function usable<T>(key: keyof SiteIdentity, stored: Record<string, unknown>, isImage: (id: string) => boolean): T | undefined {
  if (!Object.hasOwn(stored, key) || isEmpty(stored[key])) return undefined;
  const c = checkField(key, stored[key], isImage);
  return c.ok && !isEmpty(c.value) ? (c.value as T) : undefined;
}

/**
 * The usable members of a list as stored, each checked on its own: one value edited in by hand where a list belongs
 * counts as a list of one, and a member that is not usable text is left out without the rest.
 */
function usableList(value: unknown, check: (text: string) => Checked<string>): string[] {
  const out: string[] = [];
  for (const v of Array.isArray(value) ? value : [value]) {
    const c = typeof v === 'string' ? check(v) : undefined;
    if (c?.ok && c.value && !out.includes(c.value)) out.push(c.value);
  }
  return out;
}

/**
 * Who publishes the site, as its pages describe it: the identity's values that are usable (a value edited by hand
 * that Site details would refuse is left out on its own), and the site's name when the identity names no one.
 * `isImage` says whether an asset ID is a picture in the library.
 */
export function sitePublisher(site: SiteDoc, isImage: (id: string) => boolean): Publisher {
  const raw: unknown = site.identity;
  const stored = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const kind = usable<EntityKind>('kind', stored, isImage);
  const siteName = typeof site.name === 'string' ? oneLine(site.name) : '';
  const local = kind === 'LocalBusiness';
  const businessType = local ? usable<BusinessType>('businessType', stored, isImage) : undefined;
  const food = local && isFoodBusiness(businessType);
  const opt = <K extends keyof Publisher>(k: K, v: Publisher[K] | undefined): Partial<Publisher> =>
    v === undefined ? {} : ({ [k]: v } as Partial<Publisher>);
  // Each part on its own: one a hand edit damaged is left out without the rest.
  const parts = local
    ? Object.fromEntries(
        ADDRESS_PARTS.flatMap((k) => (usable<string>(k, stored, isImage) ? [[k, usable<string>(k, stored, isImage)!]] : []))
      )
    : {};
  return {
    kind: kind ?? 'Organization',
    chosen: !!kind,
    name: usable<string>('name', stored, isImage) || siteName,
    ...opt('url', usable<string>('url', stored, isImage)),
    ...opt('logo', usable<string>('logo', stored, isImage)),
    sameAs: usableList(stored.sameAs, (v) => checkProfileUrl(v)).slice(0, IDENTITY_LIMITS.profiles),
    ...opt('twitterSite', usable<string>('twitterSite', stored, isImage)),
    ...opt('address', usable<string>('address', stored, isImage)),
    ...opt('telephone', usable<string>('telephone', stored, isImage)),
    ...opt('email', usable<string>('email', stored, isImage)),
    ...opt('postalAddress', Object.keys(parts).length ? parts : undefined),
    areaServed: local ? usableList(stored.areaServed, (v) => checkArea(v)).slice(0, IDENTITY_LIMITS.areas) : [],
    openingHours: local ? usableList(stored.openingHours, checkOpeningHours).slice(0, IDENTITY_LIMITS.hours) : [],
    ...opt('hoursNote', local ? usable<string>('hoursNote', stored, isImage) : undefined),
    ...opt('priceRange', local ? usable<string>('priceRange', stored, isImage) : undefined),
    ...opt('geo', local ? usable<{ latitude: number; longitude: number }>('geo', stored, isImage) : undefined),
    ...opt('businessType', businessType),
    servesCuisine: food
      ? usableList(stored.servesCuisine, (v) => checkLine(v, IDENTITY_LIMITS.cuisineLine, 'The cuisine')).slice(0, IDENTITY_LIMITS.cuisines)
      : [],
    ...opt('hasMenu', food ? usable<string>('hasMenu', stored, isImage) : undefined),
    ...opt('acceptsReservations', food ? usable<boolean>('acceptsReservations', stored, isImage) : undefined)
  };
}
