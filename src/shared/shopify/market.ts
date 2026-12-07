/**
 * The buyer's market (#3223, Shopify Markets): the country and language a visitor shops in, chosen from those the store
 * sells in (its `localization`), and what moving their cart to another one did to it. The website keeps the choice in
 * a cookie its server and its pages both read, so a server's page, a static page's browser and the cart all ask Shopify
 * in the same market, and Shopify answers every price in that market's currency. Prices are never converted here.
 *
 * A cart carries its own country (its buyer identity), which Shopify puts before the market a request asks in: the
 * cart is moved to a new market with cartBuyerIdentityUpdate (cart.ts, changeCountry), never by asking in another.
 *
 * This file is copied into the website as it is (src/lib/siteorigin/shopify/), so it imports nothing outside its folder.
 */
import { marketProblem, type ShopifyMarket } from './connection';
import type { CartLineView, CartView } from './cart';
import { compareMoney, isMoney } from './money';
import type { CountryInfo, LanguageInfo, Localization } from './operations';

/** How long the website keeps a buyer's market: a year. */
export const MARKET_COOKIE_SECONDS = 60 * 60 * 24 * 365;

/** A market as the one word the website keeps it as: `CA-FR`, `BR-PT_BR`. */
export const marketText = (market: ShopifyMarket): string => `${market.country}-${market.language}`;

/** The market `text` names (marketText's form), or null when it is not one Shopify knows. */
export function parseMarketText(text: unknown): ShopifyMarket | null {
  if (typeof text !== 'string' || text.length > 12) return null;
  const at = text.indexOf('-');
  if (at < 1) return null;
  const market = { country: text.slice(0, at), language: text.slice(at + 1) };
  return marketProblem(market) ? null : market;
}

/** Whether two markets are the same one; never for a missing one. */
export const sameMarket = (a: ShopifyMarket | null | undefined, b: ShopifyMarket | null | undefined): boolean =>
  !!a && !!b && a.country === b.country && a.language === b.language;

/** The market a request's cookies (`document.cookie`, or a Cookie header) keep under `name`, or null for none that is one. */
export function marketFromCookies(cookies: string | null | undefined, name: string): ShopifyMarket | null {
  for (const part of (cookies ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return parseMarketText(part.slice(at + 1).trim());
  }
  return null;
}

/**
 * The cookie that keeps `market` under `name`, as `document.cookie` takes it: sent to every page under `path` (the
 * website's own path, so a site published under a sub-path never reads another's), the same site's requests alone, and
 * over https alone where the site is.
 */
export function marketCookie(name: string, market: ShopifyMarket, path: string, secure: boolean): string {
  const at = path.replace(/\/+$/, '') || '/';
  return `${name}=${marketText(market)}; Path=${at}; Max-Age=${MARKET_COOKIE_SECONDS}; SameSite=Lax${secure ? '; Secure' : ''}`;
}

/** The languages `country` is sold in, or none when the store does not sell there. */
export function countryLanguages(localization: Localization, country: string): LanguageInfo[] {
  return localization.availableCountries.find((c) => c.isoCode === country)?.availableLanguages ?? [];
}

/** The country of the store's `localization` by its code, or null when the store does not sell there. */
export const countryOf = (localization: Localization, country: string): CountryInfo | null =>
  localization.availableCountries.find((c) => c.isoCode === country) ?? null;

/**
 * The market the store sells in that comes closest to `wanted`: its country when the store sells there, else
 * `fallback`'s (the site's own market), else the one Shopify answered in; and its language when that country is offered
 * in it, else `fallback`'s, else the country's own default, else its first.
 */
export function marketWithin(
  localization: Localization,
  wanted: Partial<ShopifyMarket> | null | undefined,
  fallback?: ShopifyMarket | null
): ShopifyMarket {
  const country =
    (wanted?.country && countryOf(localization, wanted.country)) ||
    (fallback && countryOf(localization, fallback.country)) ||
    countryOf(localization, localization.country.isoCode) ||
    localization.country;
  const languages = country.availableLanguages?.length ? country.availableLanguages : [localization.language];
  const offered = (code: string | undefined | null) => languages.find((l) => l.isoCode === code);
  const language = offered(wanted?.language) ?? offered(fallback?.language) ?? offered(country.defaultLanguage?.isoCode) ?? languages[0];
  return { country: country.isoCode, language: language.isoCode };
}

/** Whether the store offers the buyer a choice: more than one country, or more than one language in one. */
export const offersMarkets = (localization: Localization | null | undefined): boolean =>
  !!localization &&
  (localization.availableCountries.length > 1 || localization.availableCountries.some((c) => (c.availableLanguages?.length ?? 0) > 1));

/** What moving a cart to another market did to it, as the buyer is told. */
export interface MarketCartChanges {
  /** The currency the cart is priced in now, when it was priced in another before; null when it is the same. */
  currency: string | null;
  /** The lines that could be bought before and cannot be now, or that Shopify took out or set to none, by name. */
  unavailable: string[];
  /** The lines whose price for one item changed, in the same currency, by name. */
  repriced: string[];
  /** The lines Shopify kept in the cart with none of them left (quantity 0, from more before), by their ID now. */
  zeroed: string[];
}

/** A line as the buyer reads its name: its product, and its variant when it has one. */
export const lineName = (line: Pick<CartLineView, 'productTitle' | 'variantTitle'>): string =>
  line.variantTitle ? `${line.productTitle} (${line.variantTitle})` : line.productTitle;

/**
 * What changed in the cart between `before` and `after`, Shopify's answers from either side of the move: each line is
 * matched by its ID, else, when both readings are whole, by its variant when only one line on each side holds it. A line
 * is gone only when no line of its variant is left in a cart read whole, and an amount in another currency is not a
 * price change: the currency is told once.
 */
export function marketCartChanges(before: CartView, after: CartView): MarketCartChanges {
  const currency =
    isMoney(before.total) && isMoney(after.total) && before.total.currencyCode !== after.total.currencyCode
      ? after.total.currencyCode
      : null;
  const only = (lines: CartLineView[], variant: string) => {
    const found = lines.filter((l) => l.merchandiseId === variant);
    return found.length === 1 ? found[0] : null;
  };
  const unavailable = new Set<string>();
  const repriced = new Set<string>();
  const zeroed: string[] = [];
  // A variant's one line in a part of the cart may be one of several in the whole of it.
  const whole = before.complete && after.complete;
  for (const was of before.lines) {
    const now =
      after.lines.find((l) => l.id === was.id) ??
      (whole && only(before.lines, was.merchandiseId) ? only(after.lines, was.merchandiseId) : null);
    if (!now) {
      // Gone from a cart read whole, its variant with it: Shopify took it out. Lines it cannot tell apart are not gone.
      if (after.complete && !after.lines.some((l) => l.merchandiseId === was.merchandiseId)) unavailable.add(lineName(was));
      continue;
    }
    // Shopify keeps a line it can no longer sell any of, at quantity 0, with a warning: it is as gone as one taken out.
    if (was.quantity > 0 && now.quantity === 0) {
      unavailable.add(lineName(now));
      zeroed.push(now.id);
    } else if (was.availableForSale && !now.availableForSale) unavailable.add(lineName(now));
    else if (
      isMoney(was.price) &&
      isMoney(now.price) &&
      was.price.currencyCode === now.price.currencyCode &&
      compareMoney(was.price, now.price) !== 0
    )
      repriced.add(lineName(now));
  }
  return { currency, unavailable: [...unavailable], repriced: [...repriced], zeroed };
}
