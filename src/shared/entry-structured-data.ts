/**
 * What each entry's page is about for search engines and AI answer engines (#1913): the Schema.org entity a
 * collection's entries are (`CollectionDoc.structuredData.type`, or one entry's own `EntrySeo.structuredType`), and the
 * custom fields that state its facts for each type (a product's price, an event's start, a team member's role): an
 * entry set to another type than its collection's reads that type's own fields, so a gallery's address and the address
 * of an event held elsewhere can come from fields of their own. The entity is named
 * by the entry's title. A blog's posts are blog postings and another editorial collection's entries articles, as they
 * always were; a structured collection's records are plain web pages until the author says what they are, since a
 * product, a person or a course is no article.
 *
 * The facts are read from the entry's own values (a field it leaves empty has the field's default, but for a number
 * field's 0, which every number field starts with and so says nothing), each checked as a
 * page's are (shared/page-structured-data.ts). The entity is written only once the facts it needs are there; the SEO
 * audit and the editor say which are missing.
 */
import { checkPaymentLink } from './payment-links';
import type {
  CollectionDoc,
  CollectionFieldSchema,
  CollectionStructuredData,
  EntryDoc,
  EntryStructuredFact,
  EntryStructuredType,
  ProjectState
} from './types';
import { POSTS_COLLECTION_ID, collectionKind, entryRoute, findEntry, isDraftEntry, isEntryPath } from './collections';
import { publicUrl } from './public-url';
import { routeUrl } from './routes';
import { isShopifyConnection } from './shopify/connection';
import { storefrontPath } from './storefront/routes';
import { linkQuery } from './richtext';
import {
  checkAvailability,
  checkCurrency,
  checkEventDate,
  checkPrice,
  endsBeforeStart,
  PRODUCT_AVAILABILITY,
  STRUCTURED_LIMITS
} from './page-structured-data';
import { checkProfileUrl, checkTelephone, type Checked } from './site-identity';

export const ENTRY_STRUCTURED_TYPES = [
  'Article',
  'BlogPosting',
  'Product',
  'Service',
  'Event',
  'Person',
  'Course',
  'LocalBusiness',
  'CreativeWork',
  'WebPage'
] as const satisfies readonly EntryStructuredType[];
export const ENTRY_STRUCTURED_TYPE_LABELS: Record<EntryStructuredType, string> = {
  Article: 'Article',
  BlogPosting: 'Blog post',
  Product: 'Product',
  Service: 'Service',
  Event: 'Event',
  Person: 'Person',
  Course: 'Course',
  LocalBusiness: 'Local business',
  CreativeWork: 'Creative work / Project',
  WebPage: 'Web page'
};
export const isEntryStructuredType = (v: unknown): v is EntryStructuredType =>
  typeof v === 'string' && (ENTRY_STRUCTURED_TYPES as readonly string[]).includes(v);

export const ENTRY_STRUCTURED_FACTS = [
  'price',
  'availability',
  'offerUrl',
  'serviceType',
  'areaServed',
  'startDate',
  'endDate',
  'venue',
  'address',
  'telephone',
  'jobTitle',
  'courseCode'
] as const satisfies readonly EntryStructuredFact[];
export const isEntryStructuredFact = (v: unknown): v is EntryStructuredFact =>
  typeof v === 'string' && (ENTRY_STRUCTURED_FACTS as readonly string[]).includes(v);

/** The facts each type states, in the order the editor shows them. A fact names the same thing whichever type reads it. */
export const ENTRY_TYPE_FACTS: Record<EntryStructuredType, readonly EntryStructuredFact[]> = {
  Article: [],
  BlogPosting: [],
  CreativeWork: [],
  WebPage: [],
  Product: ['price', 'availability', 'offerUrl'],
  Service: ['serviceType', 'areaServed'],
  Event: ['startDate', 'endDate', 'venue', 'address', 'price', 'availability', 'offerUrl'],
  Person: ['jobTitle'],
  Course: ['courseCode', 'price', 'availability', 'offerUrl'],
  LocalBusiness: ['address', 'telephone']
};

/**
 * What the site's publisher is to an entry of each type, once its collection says the entries are the publisher's own
 * (`CollectionStructuredData.byPublisher`): the seller of a product's offer, the provider of a service or a course, the
 * organizer of an event.
 */
export const PUBLISHER_ROLES: Partial<Record<EntryStructuredType, 'seller' | 'provider' | 'organizer'>> = {
  Product: 'seller',
  Service: 'provider',
  Course: 'provider',
  Event: 'organizer'
};

/** The types whose facts include an offer's price, which is in the collection's one currency. */
export const PRICED_TYPES: ReadonlySet<EntryStructuredType> = new Set(['Product', 'Course', 'Event']);

export const ENTRY_FACT_LABELS: Record<EntryStructuredFact, string> = {
  price: 'Price',
  availability: 'Availability',
  offerUrl: 'Offer address',
  serviceType: 'Service type',
  areaServed: 'Area served',
  startDate: 'Starts',
  endDate: 'Ends',
  venue: 'Venue',
  address: 'Address',
  telephone: 'Telephone',
  jobTitle: 'Job title',
  courseCode: 'Course code'
};

/** The kinds of custom field each fact can be read from. */
export const ENTRY_FACT_FIELD_TYPES: Record<EntryStructuredFact, readonly CollectionFieldSchema['type'][]> = {
  price: ['number', 'string'],
  availability: ['enum', 'string'],
  offerUrl: ['link', 'string'],
  serviceType: ['string'],
  areaServed: ['string'],
  startDate: ['date', 'string'],
  endDate: ['date', 'string'],
  venue: ['string'],
  address: ['string'],
  telephone: ['string'],
  jobTitle: ['string'],
  courseCode: ['string']
};

/** The types whose facts are read from fields. */
export type MappedType = Exclude<EntryStructuredType, 'Article' | 'BlogPosting' | 'CreativeWork' | 'WebPage'>;
export const MAPPED_TYPES = ENTRY_STRUCTURED_TYPES.filter((t): t is MappedType => ENTRY_TYPE_FACTS[t].length > 0);

/** A type as a sentence names it: "a product", "an event"; one whose label offers two names by its first ("a creative work"). */
export const typePhrase = (type: EntryStructuredType): string => {
  const label = ENTRY_STRUCTURED_TYPE_LABELS[type].split(' / ')[0].toLowerCase();
  return `${/^[aeio]/.test(label) ? 'an' : 'a'} ${label}`;
};

/** Whether a custom field can state a fact. */
export const fieldStatesFact = (field: CollectionFieldSchema | undefined, fact: EntryStructuredFact): boolean =>
  !!field && typeof field === 'object' && ENTRY_FACT_FIELD_TYPES[fact].includes(field.type);

const own = <T>(o: Record<string, T> | undefined | null, k: string): T | undefined =>
  o && typeof o === 'object' && Object.hasOwn(o, k) ? o[k] : undefined;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const ok = <T>(value: T): Checked<T> => ({ ok: true, value });
const no = <T>(message: string): Checked<T> => ({ ok: false, message });

/** What a collection's entries are when it says nothing: a blog's posts blog postings, other articles articles, records web pages. */
export function defaultEntryType(settings: Pick<CollectionDoc, 'id' | 'kind'>): EntryStructuredType {
  if (collectionKind(settings) === 'structured') return 'WebPage';
  return settings.id === POSTS_COLLECTION_ID ? 'BlogPosting' : 'Article';
}

/** What a collection's entries are, unless one says otherwise: the type it is set to, else its kind's. */
export function collectionEntryType(settings: Pick<CollectionDoc, 'id' | 'kind' | 'structuredData'>): EntryStructuredType {
  const type = isRecord(settings.structuredData) ? settings.structuredData.type : undefined;
  return isEntryStructuredType(type) ? type : defaultEntryType(settings);
}

/** What one entry's page is about: its own type, else its collection's. */
export function entryType(
  settings: Pick<CollectionDoc, 'id' | 'kind' | 'structuredData'>,
  entry: Pick<EntryDoc, 'seo'> | undefined
): EntryStructuredType {
  const own = isRecord(entry?.seo) ? entry.seo.structuredType : undefined;
  return isEntryStructuredType(own) ? own : collectionEntryType(settings);
}

/**
 * A collection's structured-data setting checked against the fields it has: a known type, a currency code, and each
 * fact read from a field of a kind that can state it. Empty, it is no setting at all (undefined).
 */
export function checkCollectionStructuredData(
  input: unknown,
  fields: Record<string, CollectionFieldSchema>
): Checked<CollectionStructuredData | undefined> {
  if (input === undefined || input === null) return ok(undefined);
  if (!isRecord(input)) return no('The structured data setting is an object: { type?, currency?, byPublisher?, fields? }.');
  const unknownKey = Object.keys(input).find((k) => k !== 'type' && k !== 'currency' && k !== 'byPublisher' && k !== 'fields');
  if (unknownKey)
    return no(`“${unknownKey.slice(0, 40)}” is not part of the structured data setting: give type, currency, byPublisher or fields.`);
  const out: CollectionStructuredData = {};
  if (input.type !== undefined) {
    if (!isEntryStructuredType(input.type))
      return no(`“${String(input.type).slice(0, 40)}” is not an entry type: choose one of ${ENTRY_STRUCTURED_TYPES.join(', ')}.`);
    out.type = input.type;
  }
  if (input.currency !== undefined) {
    if (typeof input.currency !== 'string') return no('The currency is a three-letter code, such as USD.');
    const c = checkCurrency(input.currency);
    if (!c.ok) return c;
    if (c.value) out.currency = c.value;
  }
  if (input.byPublisher !== undefined) {
    if (typeof input.byPublisher !== 'boolean') return no('byPublisher is true when the entries are the publisher’s own, or false.');
    if (input.byPublisher) out.byPublisher = true;
  }
  if (input.fields !== undefined) {
    if (!isRecord(input.fields))
      return no(
        'The fields are an object of types, each naming the custom field each of its facts is read from: { "Product": { "price": "retailPrice" } }.'
      );
    const mapped: NonNullable<CollectionStructuredData['fields']> = {};
    for (const [type, facts] of Object.entries(input.fields)) {
      if (!isEntryStructuredType(type) || !ENTRY_TYPE_FACTS[type].length)
        return no(`“${type.slice(0, 40)}” is not a type whose facts are read from fields: use one of ${MAPPED_TYPES.join(', ')}.`);
      if (facts === null) continue;
      if (!isRecord(facts))
        return no(
          `The ${ENTRY_STRUCTURED_TYPE_LABELS[type].toLowerCase()} fields are an object of facts, each naming a custom field: { "${ENTRY_TYPE_FACTS[type][0]}": "fieldName" }.`
        );
      const own_: Partial<Record<EntryStructuredFact, string>> = {};
      for (const [fact, name] of Object.entries(facts)) {
        if (!isEntryStructuredFact(fact) || !ENTRY_TYPE_FACTS[type].includes(fact))
          return no(`“${fact.slice(0, 40)}” is not a fact of ${typePhrase(type)}: use ${ENTRY_TYPE_FACTS[type].join(', ')}.`);
        if (name === '' || name === null) continue;
        if (typeof name !== 'string') return no(`${ENTRY_FACT_LABELS[fact]} names a custom field by its name.`);
        const field = own(fields, name);
        if (!field)
          return no(`${ENTRY_FACT_LABELS[fact]} is read from “${name.slice(0, 60)}”, which is not one of the collection’s fields.`);
        if (!fieldStatesFact(field, fact))
          return no(
            `${ENTRY_FACT_LABELS[fact]} can’t be read from ${field.label || name}, a ${field.type} field: use a ${ENTRY_FACT_FIELD_TYPES[fact].join(' or ')} field.`
          );
        own_[fact] = name;
      }
      if (Object.keys(own_).length) mapped[type as MappedType] = own_;
    }
    if (Object.keys(mapped).length) out.fields = mapped;
  }
  return ok(Object.keys(out).length ? out : undefined);
}

/**
 * The setting as it stands once a collection's fields change: a fact read from a field that has gone, or that is now
 * of a kind that can't state it, is read from nothing. The type and currency stay.
 */
export function prunedStructuredData(
  sd: CollectionStructuredData | undefined,
  fields: Record<string, CollectionFieldSchema>
): CollectionStructuredData | undefined {
  if (!isRecord(sd)) return undefined;
  const out: CollectionStructuredData = { ...sd };
  if (isRecord(sd.fields)) {
    const kept: NonNullable<CollectionStructuredData['fields']> = {};
    for (const [type, facts] of Object.entries(sd.fields)) {
      if (!isRecord(facts)) continue;
      const left = Object.fromEntries(
        Object.entries(facts).filter(
          ([fact, name]) => isEntryStructuredFact(fact) && typeof name === 'string' && fieldStatesFact(own(fields, name), fact)
        )
      );
      if (Object.keys(left).length) kept[type as MappedType] = left;
    }
    if (Object.keys(kept).length) out.fields = kept;
    else delete out.fields;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Something about an entry's structured data the author should put right. */
export interface EntryStructuredIssue {
  fact: EntryStructuredFact | 'currency' | 'type' | 'title';
  message: string;
  /** Whether it keeps the entity out of the page's structured data. */
  blocking: boolean;
  /** Whether it is the collection's to put right (a fact read from no field, no currency) rather than this entry's. */
  collection: boolean;
}

/** An entry's structured data as the website reads it. */
export interface EntryStructuredInspection {
  type: EntryStructuredType;
  /** The facts the entry states, checked, as written in the structured data. */
  facts: Partial<Record<EntryStructuredFact | 'currency', string>>;
  issues: EntryStructuredIssue[];
  /** Whether its entity is written: nothing it needs is missing. */
  ready: boolean;
}

/** The facts each type needs, and what is said while one is missing. */
const NEEDED: Partial<Record<EntryStructuredType, Array<{ facts: EntryStructuredFact[]; message: string }>>> = {
  Product: [{ facts: ['price'], message: 'Add the price.' }],
  Service: [{ facts: ['serviceType'], message: 'Say what kind of service it is.' }],
  Event: [
    { facts: ['startDate'], message: 'Add when it starts.' },
    { facts: ['venue', 'address'], message: 'Add where it takes place: a venue or an address.' }
  ],
  LocalBusiness: [{ facts: ['address'], message: 'Add its address.' }]
};

/** One line of text, its runs of spaces closed up, at most `limit` characters. */
function checkLine(value: string, limit: number, what: string): Checked<string> {
  const text = value.replace(/\s+/g, ' ').trim();
  return [...text].length > limit ? no(`${what} can be at most ${limit} characters.`) : ok(text);
}

/** What an entry's facts are read against: the site's public URL and what it publishes, for an offer address that links to one of its pages. */
export type EntrySite = Pick<ProjectState, 'site' | 'pages' | 'collections'>;

/**
 * Where a link to a page or entry of the site goes, as a full web address: undefined while the site has no public
 * URL (its pages state no structured data then), null when it goes to nothing the site publishes.
 */
function siteLinkUrl(site: EntrySite, link: Record<string, unknown>): string | null | undefined {
  const base = publicUrl(site.site);
  if (!base) return undefined;
  const target = link.target as string;
  if (link.type === 'page') {
    const page = Object.hasOwn(site.pages, target) ? site.pages[target] : undefined;
    if (!page || typeof page.route !== 'string' || (page.draft === true && page.id !== site.site.homePageId)) return null;
    if (typeof link.anchor !== 'string' || !link.anchor) return base + routeUrl(page.route);
    // A section's ID as an address spells it; one that can't be spelled (a hand edit) goes nowhere.
    try {
      return `${base}${routeUrl(page.route)}#${encodeURIComponent(link.anchor)}`;
    } catch {
      return null;
    }
  }
  const found = findEntry(site as ProjectState, target);
  if (!found || !found.entry || typeof found.entry !== 'object' || isDraftEntry(found.entry) || !isEntryPath(found.collection, found.entry))
    return null;
  return (
    base +
    routeUrl(entryRoute(found.collection, found.entry)!) +
    (typeof link.query === 'string' && link.query.startsWith('?') ? linkQuery(link.query) : '')
  );
}

/** A fact as an entry's field holds it, checked: "" when it holds nothing. */
function checkEntryFact(fact: EntryStructuredFact, value: unknown, site: EntrySite): Checked<string> {
  if (value === undefined || value === null || value === '') return ok('');
  // A number as it is written, checked as a typed price is: one too small or too large to write without an exponent
  // (1e-7) is refused rather than rounded, and -0 is 0.
  if (fact === 'price' && typeof value === 'number')
    return Number.isFinite(value) && value >= 0
      ? checkPrice(String(value === 0 ? 0 : value))
      : no(`“${value}” is not a price: a price is zero or more.`);
  if (fact === 'offerUrl' && isRecord(value)) {
    // A link field: only an address on the web is an offer's address. One that goes nowhere says nothing.
    if (typeof value.target !== 'string' || !value.target.trim()) return ok('');
    if (value.type === 'page' || value.type === 'entry') {
      // A page or entry of the site, at its address on the web.
      const url = siteLinkUrl(site, value);
      if (url === undefined) return ok('');
      if (url === null) return no('The offer address links to a page the site doesn’t publish: link to a published page or entry instead.');
      // The site's own address for it, as its pages name it: no limit an address typed by hand is held to.
      return ok(url);
    }
    if (value.type === 'storefront') {
      // A page of the connected store's storefront (#3219).
      const base = publicUrl(site.site);
      const path = isShopifyConnection(site.site.shopify) ? storefrontPath(value.target) : null;
      return base === null
        ? ok('')
        : path
          ? ok(base + path)
          : no(
              'The offer address links to a store page the site doesn’t have: connect the site to its store, or link to a published page instead.'
            );
    }
    // A checkout is held to the payment link's rules: one that takes no real payment is no offer to publish.
    if (value.type === 'payment')
      return checkPaymentLink(value.target).status === 'ok'
        ? ok(value.target.trim())
        : no('The offer address is a payment link that takes no real payment yet: paste the live checkout link.');
    if (value.type !== 'url')
      return no('The offer address is a web page: link to a page or entry of this site, or to a full web address (https://…).');
    return checkProfileUrl(value.target, 'The offer address');
  }
  if (typeof value !== 'string') return no(`${ENTRY_FACT_LABELS[fact]} is text.`);
  switch (fact) {
    case 'price':
      return checkPrice(value);
    case 'availability':
      // A choice saves its option as a slug of its label ("in-stock" of In stock), which names the same availability.
      return checkAvailability(
        PRODUCT_AVAILABILITY.find(
          (a) =>
            a.toLowerCase() ===
            value
              .trim()
              .replace(/[\s_-]+/g, '')
              .toLowerCase()
        ) ?? value
      );
    case 'telephone':
      return checkTelephone(value);
    case 'offerUrl':
      return checkProfileUrl(value, 'The offer address');
    case 'startDate':
      return checkEventDate(value, 'The start');
    case 'endDate':
      return checkEventDate(value, 'The end');
    case 'address':
      return checkLine(value, STRUCTURED_LIMITS.address, ENTRY_FACT_LABELS[fact]);
    default:
      return checkLine(value, STRUCTURED_LIMITS.text, ENTRY_FACT_LABELS[fact]);
  }
}

/**
 * An entry's structured data as the website, the editor and the SEO audit all read it: what it is, the facts its
 * fields state that pass their checks, and what keeps its entity from being written (a fact read from no field, a
 * needed value left empty, an end before the start, a title left blank).
 */
export function inspectEntryStructuredData(site: EntrySite, settings: CollectionDoc, entry: EntryDoc): EntryStructuredInspection {
  const type = entryType(settings, entry);
  const facts: EntryStructuredInspection['facts'] = {};
  const issues: EntryStructuredIssue[] = [];
  const sd = isRecord(settings.structuredData) ? settings.structuredData : undefined;
  const byType = isRecord(sd?.fields) ? own(sd.fields as Record<string, unknown>, type) : undefined;
  const mapping = isRecord(byType) ? (byType as Record<string, unknown>) : {};
  const unmapped = new Set<EntryStructuredFact>();
  for (const fact of ENTRY_TYPE_FACTS[type]) {
    const name = own(mapping, fact);
    const field = typeof name === 'string' ? own(settings.fields, name) : undefined;
    if (typeof name !== 'string' || !field || !fieldStatesFact(field, fact)) {
      unmapped.add(fact);
      continue;
    }
    const stored = own(entry.values, name);
    // A number field is never empty, so a default of 0 says nothing of an entry that gives no number: a product without
    // its price is not free. A default the author chose is what such an entry shows, and states.
    const value = stored !== undefined ? stored : field.type === 'number' && field.default === 0 ? undefined : field.default;
    const c = checkEntryFact(fact, value, site);
    if (!c.ok) issues.push({ fact, message: `${field.label || name}: ${c.message}`, blocking: false, collection: false });
    else if (c.value) facts[fact] = c.value;
  }
  // A product is no product to compare without its currency, which is said at once, beside a price still to come; a
  // course is still a course without its price, so its currency is asked for once it has one.
  if (type === 'Product' || ((type === 'Course' || type === 'Event') && facts.price)) {
    const c = checkCurrency(typeof sd?.currency === 'string' ? sd.currency : '');
    if (c.ok && c.value) facts.currency = c.value;
    else
      issues.push({ fact: 'currency', message: 'Choose the currency its prices are in.', blocking: type === 'Product', collection: true });
  }
  if ((type === 'Course' || type === 'Event') && !facts.currency) delete facts.price;
  for (const need of NEEDED[type] ?? []) {
    if (need.facts.some((f) => facts[f])) continue;
    const fromNothing = need.facts.every((f) => unmapped.has(f));
    const message = fromNothing
      ? `${need.message.replace(/\.$/, '')}: choose the field ${need.facts.length > 1 ? 'they are' : 'it is'} read from.`
      : need.message;
    issues.push({ fact: need.facts[0], message, blocking: true, collection: fromNothing });
  }
  if (type === 'Event' && facts.startDate && facts.endDate && endsBeforeStart(facts.startDate, facts.endDate))
    issues.push({ fact: 'endDate', message: 'It ends before it starts: correct the start or the end.', blocking: true, collection: false });
  if (type !== 'WebPage' && typeof entry.title === 'string' && !entry.title.trim())
    issues.push({ fact: 'title', message: 'Give it a title: the entity is named by it.', blocking: true, collection: false });
  return { type, facts, issues, ready: !issues.some((i) => i.blocking) };
}
