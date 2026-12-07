/**
 * Shopify's amounts (`MoneyV2`: a decimal string and an ISO 4217 currency code), shown and compared exactly. An
 * amount is never turned into a floating-point number: it is formatted from its decimal text by Intl.NumberFormat,
 * and added or compared as a whole number of its smallest unit. Totals a buyer pays always come from Shopify (a cart's
 * `cost`); what is here is for showing prices and telling a sale price from a regular one.
 *
 * This file is copied into the website as it is (src/lib/siteorigin/shopify/), so it imports nothing outside its folder.
 */

export interface MoneyV2 {
  /** A decimal amount, as Shopify writes it: `"19.99"`, `"20.0"`. */
  amount: string;
  /** Its ISO 4217 currency code: `"USD"`. */
  currencyCode: string;
}

const AMOUNT = /^(-)?(\d{1,15})(?:\.(\d{1,12}))?$/;
const CURRENCY = /^[A-Z]{3}$/;

/** Whether `v` is an amount these helpers can read. */
export function isMoney(v: unknown): v is MoneyV2 {
  if (!v || typeof v !== 'object') return false;
  const { amount, currencyCode } = v as Record<string, unknown>;
  return typeof amount === 'string' && AMOUNT.test(amount) && typeof currencyCode === 'string' && CURRENCY.test(currencyCode);
}

/** An amount's digits as a whole number at `scale` decimal places (19.99 at 2: 1999n). */
function units(amount: string, scale: number): bigint {
  const m = AMOUNT.exec(amount);
  if (!m) throw new RangeError(`Not a Shopify amount: ${JSON.stringify(amount.slice(0, 40))}`);
  const fraction = (m[3] ?? '').padEnd(scale, '0');
  const n = BigInt(m[2] + fraction);
  return m[1] ? -n : n;
}

/** The decimal places two amounts are compared or added at: the longer of the two. */
const scaleOf = (...amounts: string[]) => Math.max(0, ...amounts.map((a) => AMOUNT.exec(a)?.[3]?.length ?? 0));

/**
 * A whole number of units at `scale` places as decimal text. Throws when the result is larger than an amount these
 * helpers read (15 digits before the point), so a sum or product is never one that formatMoney then refuses.
 */
function decimal(n: bigint, scale: number): string {
  const negative = n < 0n;
  const digits = (negative ? -n : n).toString().padStart(scale + 1, '0');
  const whole = scale ? digits.slice(0, -scale) : digits;
  const fraction = scale ? digits.slice(-scale) : '';
  const out = `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
  if (!AMOUNT.test(out)) throw new RangeError('The amount is too large');
  return out;
}

function sameCurrency(a: MoneyV2, b: MoneyV2): void {
  if (a.currencyCode !== b.currencyCode) throw new RangeError(`Cannot combine ${a.currencyCode} with ${b.currencyCode}`);
}

/**
 * How `a` compares with `b`, in the same currency: negative, zero or positive. Throws when the currencies differ:
 * prices in two currencies are never compared.
 */
export function compareMoney(a: MoneyV2, b: MoneyV2): number {
  sameCurrency(a, b);
  const scale = scaleOf(a.amount, b.amount);
  const d = units(a.amount, scale) - units(b.amount, scale);
  return d < 0n ? -1 : d > 0n ? 1 : 0;
}

/** The sum of amounts in one currency, exactly. Throws when they are in more than one, or there are none. */
export function addMoney(...amounts: MoneyV2[]): MoneyV2 {
  if (!amounts.length) throw new RangeError('No amounts to add');
  for (const m of amounts) sameCurrency(amounts[0], m);
  const scale = scaleOf(...amounts.map((m) => m.amount));
  return {
    amount: decimal(
      amounts.reduce((sum, m) => sum + units(m.amount, scale), 0n),
      scale
    ),
    currencyCode: amounts[0].currencyCode
  };
}

/** An amount times a whole quantity, exactly (a line's price for its quantity, when Shopify has not given its cost). */
export function multiplyMoney(money: MoneyV2, quantity: number): MoneyV2 {
  if (!Number.isSafeInteger(quantity)) throw new RangeError('A quantity is a whole number');
  const scale = scaleOf(money.amount);
  return { amount: decimal(units(money.amount, scale) * BigInt(quantity), scale), currencyCode: money.currencyCode };
}

/**
 * Whether `compareAt` shows `price` is a sale: it is in the same currency and strictly higher. A compare-at price in
 * another currency, equal or lower, or missing is no sale.
 */
export function isSalePrice(price: MoneyV2 | null | undefined, compareAt: MoneyV2 | null | undefined): boolean {
  if (!isMoney(price) || !isMoney(compareAt) || price.currencyCode !== compareAt.currencyCode) return false;
  return compareMoney(compareAt, price) > 0;
}

/**
 * An amount as a buyer reads it in `locale` (`$19.99`, `19,99 €`), from its decimal text, so no digit is lost to
 * floating point. `locale` is a BCP 47 tag; absent, the visitor's own.
 */
export function formatMoney(money: MoneyV2, locale?: string | string[], options: Intl.NumberFormatOptions = {}): string {
  if (!isMoney(money)) throw new RangeError('Not a Shopify amount');
  const format = new Intl.NumberFormat(locale, { ...options, style: 'currency', currency: money.currencyCode });
  // Intl.NumberFormat reads a decimal string exactly (ECMA-402's "Intl.NumberFormat v3"); the cast is for older type
  // libraries that list only number and bigint.
  return format.format(money.amount as unknown as number);
}
