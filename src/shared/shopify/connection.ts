/**
 * A site's Shopify connection (#3217): which store the website sells from, and how it reaches the store's Storefront
 * API. It is part of the project and travels with it, so it never holds a private token: only the store's address, the
 * API version every request is pinned to, a public Storefront token when the store has one, and the market prices are
 * shown in. A private token lives in the website's server environment (SHOPIFY_STOREFRONT_PRIVATE_TOKEN), never here.
 *
 * Two kinds of store are reached:
 * - a live store, by its permanent `{shop}.myshopify.com` address, at `https://{shop}.myshopify.com/api/2026-10/graphql.json`;
 * - one of Mock.shop's demo stores (Shopify's own demo catalogues: `mock.shop` and the themed stores in MOCK_SHOP_STORES),
 *   at `https://{domain}/api`, which needs no token and has no real checkout.
 *
 * Nothing else is ever called: no other host, no port, path, credentials or IP address, so a connection a hand edit or
 * a pasted link got wrong can never send a request (or a token) anywhere but Shopify.
 *
 * This file is copied into the website as it is (src/lib/siteorigin/shopify/), so it imports nothing outside its folder.
 */
import { isShopifyGid } from './gid';

/** The Storefront API version every live request is pinned to. */
export const SHOPIFY_API_VERSION = '2026-10';
export type ShopifyApiVersion = typeof SHOPIFY_API_VERSION;

/** A live store, or a Mock.shop demo store. */
export type ShopifyMode = 'mock' | 'live';

/**
 * The market prices and text are asked for in (Shopify Markets): a country's ISO 3166-1 alpha-2 code (`US`, `GB`) and
 * a Storefront API language code (`EN`, `PT_BR`).
 */
export interface ShopifyMarket {
  country: string;
  language: string;
}

/** A site's connection to one Shopify store, as the project keeps it. */
export interface ShopifyConnection {
  /** Its ID, which every binding to a product or collection of the store names: a lowercase slug. */
  connectionId: string;
  provider: 'shopify';
  mode: ShopifyMode;
  /**
   * The store's address, as a bare lowercase host name: `{shop}.myshopify.com` for a live store, `mock.shop` or
   * `{store}.mock.shop` for a demo store.
   */
  shopDomain: string;
  apiVersion: ShopifyApiVersion;
  /**
   * The store's public Storefront API token (Headless sales channel), sent as `X-Shopify-Storefront-Access-Token`.
   * Public by design: it may be in the website's pages. Absent, requests go without a token.
   */
  publicToken?: string;
  market?: ShopifyMarket;
}

/** A product a component shows, by its store, its ID (an opaque GID) and its handle when it was bound. */
export interface ProductBinding {
  kind: 'product';
  connectionId: string;
  /** Its Storefront ID, `gid://shopify/Product/…`, kept exactly as Shopify gave it. */
  id: string;
  handle: string;
}

/** A collection a component shows, the same way. */
export interface CollectionBinding {
  kind: 'collection';
  connectionId: string;
  /** Its Storefront ID, `gid://shopify/Collection/…`. */
  id: string;
  handle: string;
}

export type ShopifyBinding = ProductBinding | CollectionBinding;

/** The Mock.shop demo stores a connection can name, by address: the only `mock.shop` hosts a request ever goes to. */
export const MOCK_SHOP_STORES: ReadonlyArray<{ domain: string; name: string }> = Object.freeze([
  { domain: 'mock.shop', name: 'Apparel' },
  { domain: 'candles.mock.shop', name: 'Candles' },
  { domain: 'coffee.mock.shop', name: 'Coffee' },
  { domain: 'pets.mock.shop', name: 'Pets' }
]);

const CONNECTION_KEYS = new Set(['connectionId', 'provider', 'mode', 'shopDomain', 'apiVersion', 'publicToken', 'market']);
const BINDING_KEYS = new Set(['kind', 'connectionId', 'id', 'handle']);
const CONNECTION_ID = /^[a-z][a-z0-9-]{0,39}$/;
/**
 * One DNS label as a store's name can be: lowercase letters, digits and inner hyphens, at most 63 characters. An
 * internationalized label (`xn--`) is never a store's name, and is refused so no lookalike passes.
 */
const LABEL = /^(?!xn--)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const LIVE_SUFFIX = '.myshopify.com';
/** A public token as Shopify issues one: 32 hexadecimal characters; or `public`, which Mock.shop takes. */
const PUBLIC_TOKEN = /^(?:[0-9a-f]{32}|public)$/;
const HANDLE = /^[\p{Ll}\p{Lo}\p{Nd}_-][\p{Ll}\p{Lo}\p{Nd}\p{M}_-]{0,254}$/u;

const MOCK_DOMAINS: ReadonlySet<string> = new Set(MOCK_SHOP_STORES.map((s) => s.domain));

/** Shopify's countries (its CountryCode values in the 2026-10 Storefront API): a market names one of these. */
export const SHOPIFY_COUNTRIES: ReadonlySet<string> = new Set(
  `AF AX AL DZ AD AO AI AG AR AM AW AC AU AT AZ BS BH BD BB BY BE BZ BJ BM BT BO BA BW BV BR IO BN BG BF BI KH CA
   CV BQ KY CF TD CL CN CX CC CO KM CG CD CK CR HR CU CW CY CZ CI DK DJ DM DO EC EG SV GQ ER EE SZ ET FK FO FJ FI
   FR GF PF TF GA GM GE DE GH GI GR GL GD GP GT GG GN GW GY HT HM VA HN HK HU IS IN ID IR IQ IE IM IL IT JM JP JE
   JO KZ KE KI KP XK KW KG LA LV LB LS LR LY LI LT LU MO MG MW MY MV ML MT MQ MR MU YT MX MD MC MN ME MS MA MZ MM
   NA NR NP NL AN NC NZ NI NE NG NU NF MK NO OM PK PS PA PG PY PE PH PN PL PT QA CM RE RO RU RW BL SH KN LC MF PM
   WS SM ST SA SN RS SC SL SG SX SK SI SB SO ZA GS KR SS ES LK VC SD SR SJ SE CH SY TW TJ TZ TH TL TG TK TO TT TA
   TN TR TM TC TV UG UA AE GB US UM UY UZ VU VE VN VG WF EH YE ZM ZW ZZ`.split(/\s+/)
);
/** Shopify's languages (its LanguageCode values in the 2026-10 Storefront API): a market names one of these. */
export const SHOPIFY_LANGUAGES: ReadonlySet<string> = new Set(
  `AF AK AM AR AS AZ BE BG BM BN BO BR BS CA CE CKB CS CY DA DE DZ EE EL EN EO ES ET EU FA FF FI FIL FO FR FY GA GD
   GL GU GV HA HE HI HR HU HY IA ID IG II IS IT JA JV KA KI KK KL KM KN KO KS KU KW KY LB LG LN LO LT LU LV MG MI
   MK ML MN MR MS MT MY NB ND NE NL NN NO OM OR OS PA PL PS PT_BR PT_PT QU RM RN RO RU RW SA SC SD SE SG SI SK SL
   SN SO SQ SR SU SV SW TA TE TG TH TI TK TO TR TT UG UK UR UZ VI WO XH YI YO ZH_CN ZH_TW ZU ZH PT CU VO LA SH MO`.split(/\s+/)
);

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Whether `id` can name a connection: a lowercase slug, as a collection's ID is. */
export const isConnectionId = (id: unknown): id is string => typeof id === 'string' && CONNECTION_ID.test(id);

/** The mode a store's address belongs to, or null when it is neither a live store's nor a demo store's. */
export function shopDomainMode(domain: unknown): ShopifyMode | null {
  if (typeof domain !== 'string' || domain.length > 253) return null;
  if (MOCK_DOMAINS.has(domain)) return 'mock';
  if (domain.endsWith(LIVE_SUFFIX)) return LABEL.test(domain.slice(0, -LIVE_SUFFIX.length)) ? 'live' : null;
  return null;
}

/**
 * A store's address as the author typed or pasted it (`My-Shop.myshopify.com`, `https://my-shop.myshopify.com/`) in the
 * form a connection keeps: a bare lowercase host name. Only the address itself is read, with at most an `https://`
 * before it and a `/` after it: anything else (a path, port, credentials, query, an escaped character) makes it null,
 * never a guess, since a URL parser would quietly drop or decode those parts.
 */
export function parseShopDomain(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 300) return null;
  const typed = input
    .trim()
    .replace(/^https:\/\//i, '')
    .replace(/\/$/, '');
  // ASCII before lowercasing: a look-alike letter (the Kelvin sign, K) would otherwise fold into a real one.
  if (!/^[A-Za-z0-9.-]+$/.test(typed)) return null;
  const host = typed.toLowerCase();
  return shopDomainMode(host) ? host : null;
}

/** The Storefront API address a connection's requests go to, or null when its store or version cannot be used. */
export function storefrontEndpoint(connection: Pick<ShopifyConnection, 'mode' | 'shopDomain' | 'apiVersion'>): string | null {
  const mode = shopDomainMode(connection.shopDomain);
  if (!mode || mode !== connection.mode || connection.apiVersion !== SHOPIFY_API_VERSION) return null;
  return mode === 'mock'
    ? `https://${connection.shopDomain}/api`
    : `https://${connection.shopDomain}/api/${SHOPIFY_API_VERSION}/graphql.json`;
}

/**
 * What is wrong with a public token for a store in `mode`, or null: one that is a private or Admin API token (Shopify
 * starts those `shpat_`, `shpss_`, …), one of another shape, or Mock.shop's `public` for a live store.
 */
export function publicTokenProblem(token: unknown, mode: ShopifyMode): 'private' | 'malformed' | 'mock-only' | null {
  if (typeof token !== 'string' || !PUBLIC_TOKEN.test(token))
    return typeof token === 'string' && /^shp[a-z]{2}_/i.test(token) ? 'private' : 'malformed';
  return token === 'public' && mode !== 'mock' ? 'mock-only' : null;
}

/** What is wrong with a market, or null. */
export function marketProblem(market: unknown): string | null {
  if (!isPlain(market)) return 'its market is not a country and a language.';
  for (const k of Object.keys(market)) if (k !== 'country' && k !== 'language') return 'its market has a setting a market does not have.';
  if (typeof market.country !== 'string' || !SHOPIFY_COUNTRIES.has(market.country))
    return 'its market’s country is not a country code Shopify knows, such as US or GB.';
  if (typeof market.language !== 'string' || !SHOPIFY_LANGUAGES.has(market.language))
    return 'its market’s language is not a language code Shopify knows, such as EN or PT_BR.';
  return null;
}

/**
 * What is wrong with a connection as a project keeps it, or null when it can be used. Read strictly: a setting it does
 * not have (a private token above all) is a problem, not something to pass over. The words never repeat what the
 * connection holds, so they are safe to show and log whatever was written into it.
 */
export function shopifyConnectionProblem(connection: unknown): string | null {
  if (!isPlain(connection)) return 'it is not a set of settings.';
  for (const k of Object.keys(connection)) {
    if (CONNECTION_KEYS.has(k)) continue;
    if (/private|secret|password|admin/i.test(k))
      return 'it holds a private setting, which belongs in the website’s server environment, never in the project.';
    return 'it has a setting a Shopify connection does not have.';
  }
  if (!isConnectionId(connection.connectionId)) return 'its ID is not a lowercase name of letters, digits and hyphens.';
  if (connection.provider !== 'shopify') return 'it is not a Shopify connection.';
  if (connection.mode !== 'mock' && connection.mode !== 'live') return 'its mode is neither mock nor live.';
  const domain = connection.shopDomain;
  const mode = shopDomainMode(domain);
  if (!mode)
    return connection.mode === 'live'
      ? 'its store address is not a store’s permanent myshopify.com address, such as your-store.myshopify.com.'
      : `its store address is not one of Mock.shop’s demo stores (${MOCK_SHOP_STORES.map((s) => s.domain).join(', ')}).`;
  if (mode !== connection.mode)
    return mode === 'mock' ? 'it is a live connection to a Mock.shop demo store.' : 'it is a demo connection to a live store.';
  if (connection.apiVersion !== SHOPIFY_API_VERSION) return `its API version is not ${SHOPIFY_API_VERSION}.`;
  const token = connection.publicToken === undefined ? null : publicTokenProblem(connection.publicToken, mode);
  if (token === 'private') return 'its public token is a private or Admin API token, which must never be in the project.';
  if (token === 'malformed') return 'its public token is not a Storefront API public token (32 letters and digits).';
  if (token === 'mock-only') return 'its public token is Mock.shop’s, not the store’s.';
  if (connection.market !== undefined) {
    const problem = marketProblem(connection.market);
    if (problem) return problem;
  }
  return null;
}

/** Whether `v` is a connection that can be used. */
export const isShopifyConnection = (v: unknown): v is ShopifyConnection => shopifyConnectionProblem(v) === null;

/** Whether `handle` can be a product's or collection's handle: lowercase words joined by hyphens. */
export const isShopifyHandle = (handle: unknown): handle is string => typeof handle === 'string' && HANDLE.test(handle);

/** What is wrong with a binding to a product or collection, or null. */
export function shopifyBindingProblem(binding: unknown): string | null {
  if (!isPlain(binding)) return 'it is not a product or collection.';
  for (const k of Object.keys(binding)) if (!BINDING_KEYS.has(k)) return 'it has a setting a binding does not have.';
  if (binding.kind !== 'product' && binding.kind !== 'collection') return 'it is neither a product nor a collection.';
  if (!isConnectionId(binding.connectionId)) return 'it names no store connection.';
  const type = binding.kind === 'product' ? 'Product' : 'Collection';
  if (!isShopifyGid(binding.id, type)) return `its ID is not a Shopify ${binding.kind} ID (gid://shopify/${type}/…).`;
  if (!isShopifyHandle(binding.handle)) return 'its handle is not a Shopify handle.';
  return null;
}
