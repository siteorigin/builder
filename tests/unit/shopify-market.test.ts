/**
 * The buyer's market (#3223, Shopify Markets), offline: the word a market is kept as and the cookie that keeps it, the
 * market a store's `localization` offers closest to the one a buyer wants, and what moving a cart to another market did
 * to it, as the buyer is told.
 */
import { describe, expect, it } from 'vitest';
import type { CartLineView, CartView } from '@shared/shopify/cart';
import {
  countryLanguages,
  lineName,
  marketCartChanges,
  marketCookie,
  marketFromCookies,
  marketText,
  marketWithin,
  offersMarkets,
  parseMarketText,
  sameMarket
} from '@shared/shopify/market';
import type { CountryInfo, LanguageInfo, Localization } from '@shared/shopify/operations';
import mockLocalization from './fixtures/shopify/localization.json';

const lang = (isoCode: string, name = isoCode): LanguageInfo => ({ isoCode, name, endonymName: name });
const country = (isoCode: string, currency: string, languages: string[], defaultLanguage?: string): CountryInfo => ({
  isoCode,
  name: isoCode,
  currency: { isoCode: currency, name: currency, symbol: '$' },
  availableLanguages: languages.map((l) => lang(l)),
  ...(defaultLanguage ? { defaultLanguage: lang(defaultLanguage) } : {})
});
/** A store selling in the US (English), Canada (English and French, French first) and Brazil (Brazilian Portuguese). */
const STORE: Localization = {
  country: country('US', 'USD', ['EN']),
  language: lang('EN'),
  availableCountries: [country('US', 'USD', ['EN'], 'EN'), country('CA', 'CAD', ['EN', 'FR'], 'FR'), country('BR', 'BRL', ['PT_BR'])],
  availableLanguages: [lang('EN'), lang('FR'), lang('PT_BR')]
};

describe('a market as the website keeps it', () => {
  it('is one word, read back only when Shopify knows its country and language', () => {
    expect(marketText({ country: 'CA', language: 'FR' })).toBe('CA-FR');
    expect(parseMarketText('BR-PT_BR')).toEqual({ country: 'BR', language: 'PT_BR' });
    for (const wrong of [
      '',
      'CA',
      '-FR',
      'CA-',
      'ca-fr',
      'XX-EN',
      'CA-XX',
      'CA-FR-EN',
      'CA-FR; Path=/',
      42,
      null,
      undefined,
      'C'.repeat(40)
    ])
      expect(parseMarketText(wrong), String(wrong)).toBeNull();
  });

  it('is read from a cookie by its name alone, and never from another cookie', () => {
    const name = 'so-market-abc';
    expect(marketFromCookies('theme=dark; so-market-abc=CA-FR; so-cart=x', name)).toEqual({ country: 'CA', language: 'FR' });
    expect(marketFromCookies('so-market-abcd=CA-FR; xso-market-abc=GB-EN', name)).toBeNull();
    expect(marketFromCookies('so-market-abc=nowhere', name)).toBeNull();
    expect(marketFromCookies('', name)).toBeNull();
    expect(marketFromCookies(undefined, name)).toBeNull();
  });

  it('is kept a year, for the website’s own path, its own site’s requests, and over https where the site is', () => {
    const market = { country: 'CA', language: 'FR' };
    expect(marketCookie('m', market, '/', true)).toBe('m=CA-FR; Path=/; Max-Age=31536000; SameSite=Lax; Secure');
    // A site under a sub-path: every page under it, and no other site of the host.
    expect(marketCookie('m', market, '/venue/', false)).toBe('m=CA-FR; Path=/venue; Max-Age=31536000; SameSite=Lax');
  });

  it('is the same market only when both halves are', () => {
    expect(sameMarket({ country: 'CA', language: 'FR' }, { country: 'CA', language: 'FR' })).toBe(true);
    expect(sameMarket({ country: 'CA', language: 'FR' }, { country: 'CA', language: 'EN' })).toBe(false);
    expect(sameMarket({ country: 'CA', language: 'EN' }, { country: 'US', language: 'EN' })).toBe(false);
    expect(sameMarket(null, null)).toBe(false);
    expect(sameMarket(undefined, { country: 'CA', language: 'FR' })).toBe(false);
  });
});

describe('the markets a store offers', () => {
  it('keeps what the buyer wants when the store sells it', () => {
    expect(marketWithin(STORE, { country: 'CA', language: 'EN' })).toEqual({ country: 'CA', language: 'EN' });
    expect(marketWithin(STORE, { country: 'BR', language: 'PT_BR' })).toEqual({ country: 'BR', language: 'PT_BR' });
  });

  it('takes a country’s own language when it is not sold in the one wanted: the site’s, then the merchant’s first', () => {
    // Canada in German: French is the merchant's first language there.
    expect(marketWithin(STORE, { country: 'CA', language: 'DE' })).toEqual({ country: 'CA', language: 'FR' });
    // The site's own language comes before it.
    expect(marketWithin(STORE, { country: 'CA', language: 'DE' }, { country: 'US', language: 'EN' })).toEqual({
      country: 'CA',
      language: 'EN'
    });
    // A country without a default named: its first.
    expect(marketWithin(STORE, { country: 'BR', language: 'EN' })).toEqual({ country: 'BR', language: 'PT_BR' });
  });

  it('moves a buyer from a country the store no longer sells in to the site’s own market, else the store’s', () => {
    // The buyer's language comes with them where the site's country is sold in it; the site's own language otherwise.
    expect(marketWithin(STORE, { country: 'GB', language: 'EN' }, { country: 'CA', language: 'FR' })).toEqual({
      country: 'CA',
      language: 'EN'
    });
    expect(marketWithin(STORE, { country: 'GB', language: 'DE' }, { country: 'CA', language: 'FR' })).toEqual({
      country: 'CA',
      language: 'FR'
    });
    expect(marketWithin(STORE, { country: 'GB', language: 'EN' })).toEqual({ country: 'US', language: 'EN' });
    expect(marketWithin(STORE, null)).toEqual({ country: 'US', language: 'EN' });
  });

  it('lists a country’s languages, and none for one it does not sell in', () => {
    expect(countryLanguages(STORE, 'CA').map((l) => l.isoCode)).toEqual(['EN', 'FR']);
    expect(countryLanguages(STORE, 'GB')).toEqual([]);
  });

  it('offers a choice only with more than one country, or a country in more than one language', () => {
    expect(offersMarkets(STORE)).toBe(true);
    expect(offersMarkets({ ...STORE, availableCountries: [country('CA', 'CAD', ['EN', 'FR'])] })).toBe(true);
    // Mock.shop sells in the US alone, in English: no choice to offer.
    const mock = (mockLocalization as { data: { localization: Localization } }).data.localization;
    expect(offersMarkets(mock)).toBe(false);
    expect(marketWithin(mock, { country: 'CA', language: 'FR' })).toEqual({ country: 'US', language: 'EN' });
    expect(offersMarkets(null)).toBe(false);
  });
});

describe('what moving a cart did to it', () => {
  const money = (amount: string, currencyCode = 'USD') => ({ amount, currencyCode });
  const line = (id: string, variant: string, price: ReturnType<typeof money>, more: Partial<CartLineView> = {}): CartLineView => ({
    id,
    quantity: 1,
    merchandiseId: variant,
    productTitle: 'Candle',
    productHandle: 'candle',
    variantTitle: variant.slice(-4),
    options: [],
    image: null,
    availableForSale: true,
    price,
    compareAtPrice: null,
    total: price,
    ...more
  });
  const cart = (lines: CartLineView[], currency = 'USD', complete = true): CartView => ({
    totalQuantity: lines.length,
    subtotal: money('1.00', currency),
    total: money('1.00', currency),
    subtotalEstimated: false,
    totalEstimated: false,
    discountCodes: [],
    countryCode: null,
    lines,
    complete
  });
  const V1 = 'gid://shopify/ProductVariant/1001';
  const V2 = 'gid://shopify/ProductVariant/1002';
  const V3 = 'gid://shopify/ProductVariant/1003';

  it('says the currency once, not every price, when the cart is priced in another', () => {
    const before = cart([line('l1', V1, money('25.0')), line('l2', V2, money('10.5'))]);
    const after = cart([line('l1', V1, money('34.00', 'CAD')), line('l2', V2, money('14.00', 'CAD'))], 'CAD');
    expect(marketCartChanges(before, after)).toEqual({ currency: 'CAD', unavailable: [], repriced: [], zeroed: [] });
  });

  it('names the lines that cannot be bought now, or that Shopify took out of a cart read whole', () => {
    const before = cart([
      line('l1', V1, money('25.0')),
      line('l2', V2, money('10.5')),
      line('l3', V3, money('3.25'), { availableForSale: false })
    ]);
    const after = cart([
      line('l1', V1, money('25.0'), { availableForSale: false }),
      line('l3', V3, money('3.25'), { availableForSale: false })
    ]);
    expect(marketCartChanges(before, after)).toEqual({
      currency: null,
      unavailable: ['Candle (1001)', 'Candle (1002)'],
      repriced: [],
      zeroed: []
    });
    // A line missing from a cart not wholly read says nothing.
    expect(marketCartChanges(before, { ...after, complete: false }).unavailable).toEqual(['Candle (1001)']);
  });

  it('names a line Shopify kept with none of it left (#3556), and gives its ID now, still for sale or not', () => {
    const before = cart([
      line('l1', V1, money('25.0')),
      line('l2', V2, money('10.5')),
      line('l3', V3, money('3.25'), { quantity: 0, total: money('0.00') })
    ]);
    const after = cart([
      line('l1', V1, money('25.0'), { quantity: 0, total: money('0.00') }),
      line('n2', V2, money('11.0'), { quantity: 0, total: money('0.00'), availableForSale: false }),
      line('l3', V3, money('3.25'), { quantity: 0, total: money('0.00') })
    ]);
    // l3 had none before the move either: the move did nothing to it. l2 is followed by its variant, and not called repriced.
    expect(marketCartChanges(before, after)).toEqual({
      currency: null,
      unavailable: ['Candle (1001)', 'Candle (1002)'],
      repriced: [],
      zeroed: ['l1', 'n2']
    });
  });

  it('names a line whose price for one changed in the same currency, whatever its quantity or the decimals', () => {
    const before = cart([line('l1', V1, money('25.0')), line('l2', V2, money('10.5'))]);
    const after = cart([line('l1', V1, money('25.00'), { quantity: 3, total: money('75.00') }), line('l2', V2, money('11.00'))]);
    expect(marketCartChanges(before, after)).toEqual({ currency: null, unavailable: [], repriced: ['Candle (1002)'], zeroed: [] });
    // The same price for one is no change, wherever it goes.
    expect(marketCartChanges(before, cart([line('l1', V1, money('25.00')), line('l2', V2, money('10.50'))]))).toEqual({
      currency: null,
      unavailable: [],
      repriced: [],
      zeroed: []
    });
  });

  it('follows a line Shopify gave a new ID by its variant, when only one line holds it', () => {
    const before = cart([line('l1', V1, money('25.0')), line('l2', V2, money('10.5')), line('l3', V2, money('12.0'))]);
    const after = cart([line('n1', V1, money('26.0')), line('n2', V2, money('11.0')), line('n3', V2, money('13.0'))]);
    // V1 is followed; the two V2 lines cannot be told apart, and are still there, so nothing is said of them.
    expect(marketCartChanges(before, after)).toEqual({ currency: null, unavailable: [], repriced: ['Candle (1001)'], zeroed: [] });
  });

  it('follows a variant by its line only when both readings are whole, and a line by its own ID always', () => {
    // Line l1 (V1 at $10) is on a page the reading after the move did not reach; l2, another line of V1, is on the one it did.
    const before = cart([line('l1', V1, money('10.0'))]);
    const after = cart([line('l2', V1, money('15.0'))], 'USD', false);
    expect(marketCartChanges(before, after)).toEqual({ currency: null, unavailable: [], repriced: [], zeroed: [] });
    expect(marketCartChanges(before, { ...after, complete: true })).toEqual({
      currency: null,
      unavailable: [],
      repriced: ['Candle (1001)'],
      zeroed: []
    });
    // Two lines of one variant, one kept by its ID with a new price.
    const two = cart([line('l1', V1, money('10.0')), line('l2', V1, money('10.0'))]);
    expect(marketCartChanges(two, cart([line('l1', V1, money('12.0')), line('l2', V1, money('10.0'))]))).toEqual({
      currency: null,
      unavailable: [],
      repriced: ['Candle (1001)'],
      zeroed: []
    });
  });

  it('names a line by its product and its variant, when it has one', () => {
    expect(lineName({ productTitle: 'Candle', variantTitle: 'Sand' })).toBe('Candle (Sand)');
    expect(lineName({ productTitle: 'Candle', variantTitle: '' })).toBe('Candle');
  });
});
