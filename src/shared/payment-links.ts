import { placeholderHost } from './public-url';

/**
 * Hosted payment links (#5508): a button or link that hands the visitor to a checkout page a payment provider hosts
 * (a Stripe Payment Link, a PayPal payment link or invoice, a Square payment link, a Lemon Squeezy checkout or a
 * Gumroad product), so a small business can take a deposit, an invoice or a single sale without a store. The site
 * holds nothing but the address: no cart, no keys, no script of the provider's.
 *
 * An address is read for what it is, never fetched. Only an https:// address on one of the providers' own checkout
 * hosts is a payment link; anything else (another scheme, another host, a lookalike) is refused, and a web address link
 * takes it instead. A stand-in (an example host, `TODO`, `xxx`, `YOUR_LINK`) or a test-mode link is kept, so a site
 * can be laid out before the real link exists, and Project health says so before the site goes out.
 */

export type PaymentProvider = 'stripe' | 'paypal' | 'square' | 'lemonsqueezy' | 'gumroad';

/** The providers' names as authors know them, in the order the editor lists them. */
export const PAYMENT_PROVIDERS: Record<PaymentProvider, string> = {
  stripe: 'Stripe',
  paypal: 'PayPal',
  square: 'Square',
  lemonsqueezy: 'Lemon Squeezy',
  gumroad: 'Gumroad'
};

/** The longest price label a payment link keeps (`USD 50 deposit`, `From €120`). */
export const PAYMENT_PRICE_MAX = 40;

/**
 * What an address is as a payment link:
 * - `ok`: a live checkout address of a provider's;
 * - `test`: a provider's test-mode checkout (a Stripe `test_` link, PayPal's sandbox), which takes no real payment;
 * - `placeholder`: a stand-in for the real link, on a provider's host or an example one;
 * - `missing`: no address yet;
 * - `unsafe`: not an https:// address at all (`javascript:`, `data:`, `http:`), or one with a password, port or spaces;
 * - `unsupported`: an https:// address that is no provider's checkout page.
 */
export type PaymentLinkCheck =
  | { status: 'ok' | 'test'; provider: PaymentProvider }
  | { status: 'placeholder'; provider?: PaymentProvider }
  | { status: 'missing' | 'unsafe' | 'unsupported' };

/** Whether a payment link with this check can be saved and rendered: a live, test or stand-in address of a provider's. */
export const paymentLinkUsable = (c: PaymentLinkCheck): boolean => c.status === 'ok' || c.status === 'test' || c.status === 'placeholder';

// Words that stand in for the real link's identifier: a whole path segment, never part of an opaque ID.
const STAND_IN =
  /^(?:x{2,}|0{3,}|todo|tbd|tba|example|sample|placeholder|changeme|change[-_]me|replace[-_]?me|your|your[-_]?(?:link|checkout|button|invoice|url|id|code|slug|handle|store|shop|product|item|email|account|name)|your[-_][a-z0-9_-]*[-_](?:link|checkout|button|invoice|url|id|code|slug|handle|store|shop|product|item|email|account|name)|link[-_]?id|id|\.{2,}|…)$/i;
// Template braces or angle brackets someone forgot to fill in: `{LINK_ID}`, `<your-link>`, `%7Bid%7D`.
const TEMPLATE = /[{}<>]|%7B|%7D|%3C|%3E/i;

const segmentsOf = (path: string) =>
  path
    .split('/')
    .filter(Boolean)
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });

/** One label under a provider's own domain (`shop.lemonsqueezy.com`), never deeper or a lookalike (`lemonsqueezy.com.evil`). */
const subdomainOf = (host: string, domain: string): string | null => {
  if (!host.endsWith(`.${domain}`)) return null;
  const label = host.slice(0, -domain.length - 1);
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label) ? label : null;
};

/**
 * The provider whose checkout `host` and `path` are, the identifying path segments it reads, and whether it is a test
 * checkout; null when it is no provider's checkout page.
 */
function providerOf(url: URL, path: string[]): { provider: PaymentProvider; ids: string[]; test?: boolean } | null {
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const [first = '', second = '', third = ''] = path;
  const lower = path.map((s) => s.toLowerCase());
  // Stripe Payment Links (buy.), their booking and donation forms: one link token, `test_…` in test mode.
  if (host === 'buy.stripe.com' || host === 'donate.stripe.com' || host === 'book.stripe.com')
    return path.length >= 1 ? { provider: 'stripe', ids: [first], test: /^test_/i.test(first) } : null;
  // PayPal: a payment link (/ncp/payment/<id>), an invoice (/invoice/p/#<id>, /invoice/payerView/details/<id>), a
  // hosted donation or payment button (by its hosted_button_id), or a PayPal.Me page (/paypalme/<handle> or
  // paypal.me/<handle>). PayPal's other pages (its button setup page, a sign-in) take no payment.
  const sandbox = host === 'www.sandbox.paypal.com' || host === 'sandbox.paypal.com';
  if (host === 'paypal.com' || host === 'www.paypal.com' || sandbox) {
    const test = sandbox;
    if (lower[0] === 'ncp' && lower[1] === 'payment') return third ? { provider: 'paypal', ids: [third], test } : null;
    // An invoice's ID is the fragment of /invoice/p/#<id>, or the last part of a longer path; never both read as one.
    if (lower[0] === 'invoice') {
      const id = lower[1] === 'p' && path.length === 2 ? url.hash.replace(/^#/, '') : path.length >= 3 ? path[path.length - 1] : '';
      return id ? { provider: 'paypal', ids: [id], test } : null;
    }
    if (lower[0] === 'paypalme') return second ? { provider: 'paypal', ids: [second], test } : null;
    // A hosted button by its ID, or (the older form) a donation or Buy Now link naming the account it pays.
    const button = url.searchParams.get('hosted_button_id') ?? '';
    const page = lower.join('/');
    if ((page === 'donate' || page === 'cgi-bin/webscr') && button) return { provider: 'paypal', ids: [button], test };
    const business = url.searchParams.get('business') ?? '';
    const cmd = url.searchParams.get('cmd') ?? '';
    // The account is an email address or PayPal's merchant ID: anything else is a template left unfilled.
    const account = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(business) || /^[A-Z0-9]{8,20}$/.test(business);
    if (page === 'cgi-bin/webscr' && account && (cmd === '_donations' || cmd === '_xclick'))
      return { provider: 'paypal', ids: [business], test };
    return null;
  }
  if (host === 'paypal.me' || host === 'www.paypal.me') return first ? { provider: 'paypal', ids: [first] } : null;
  // Square: a payment link (square.link/u/<id>), its long form on checkout.square.site, or an invoice.
  if (host === 'square.link' || host === 'sandbox.square.link')
    return lower[0] === 'u' && second ? { provider: 'square', ids: [second], test: host === 'sandbox.square.link' } : null;
  if (host === 'checkout.square.site')
    return lower[0] === 'merchant' && path.length >= 4 ? { provider: 'square', ids: path.slice(1) } : null;
  if (host === 'squareup.com' || host === 'app.squareup.com')
    return lower[0] === 'pay-invoice' && second ? { provider: 'square', ids: [second] } : null;
  if (host === 'squareupsandbox.com' || host === 'app.squareupsandbox.com')
    return lower[0] === 'pay-invoice' && second ? { provider: 'square', ids: [second], test: true } : null;
  // Lemon Squeezy: a store's shareable checkout (<store>.lemonsqueezy.com/checkout/buy/<id>, /buy/<id>).
  const store = subdomainOf(host, 'lemonsqueezy.com');
  if (store && store !== 'www' && store !== 'app' && store !== 'api') {
    if (lower[0] === 'checkout' && (lower[1] === 'buy' || lower[1] === 'custom'))
      return third ? { provider: 'lemonsqueezy', ids: [store, third] } : null;
    if (lower[0] === 'buy') return second ? { provider: 'lemonsqueezy', ids: [store, second] } : null;
    return null;
  }
  // Gumroad: a product's page (gumroad.com/l/<product>, <creator>.gumroad.com/l/<product>), or its short gum.co link.
  if (host === 'gumroad.com' || host === 'www.gumroad.com' || host === 'app.gumroad.com')
    return lower[0] === 'l' && second ? { provider: 'gumroad', ids: [second] } : null;
  const creator = subdomainOf(host, 'gumroad.com');
  if (creator) return lower[0] === 'l' && second ? { provider: 'gumroad', ids: [creator, second] } : null;
  if (host === 'gum.co') return first ? { provider: 'gumroad', ids: [first] } : null;
  return null;
}

/** What `address` is as a hosted payment link (see PaymentLinkCheck). */
export function checkPaymentLink(address: unknown): PaymentLinkCheck {
  if (typeof address !== 'string' || !address.trim()) return { status: 'missing' };
  const text = address.trim();
  const bare = text.toLowerCase();
  if (bare === 'todo' || bare === 'tbd' || /^x{2,}$/.test(bare)) return { status: 'placeholder' };
  // Only https://, spelled out, with nothing in it a browser would quietly repair (spaces, controls, backslashes).
  if (!/^https:\/\//i.test(text) || /[\s\\\u0000-\u001f\u007f]/.test(text)) return { status: 'unsafe' };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { status: 'unsafe' };
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return { status: 'unsafe' };
  // This computer is no checkout any visitor can reach; a reserved example host is a stand-in for one.
  const stand = placeholderHost(text);
  if (stand) return stand.kind === 'local' ? { status: 'unsafe' } : { status: 'placeholder' };
  const found = providerOf(url, segmentsOf(url.pathname));
  if (!found) return { status: 'unsupported' };
  // A stand-in for the link's own identifier, or a template left unfilled anywhere in it.
  if (found.ids.some((id) => STAND_IN.test(id) || TEMPLATE.test(id)) || TEMPLATE.test(url.pathname + url.hash))
    return { status: 'placeholder', provider: found.provider };
  return { status: found.test ? 'test' : 'ok', provider: found.provider };
}

/** Why a payment link can't be used, for an author: null when it can (it may still be a test or stand-in link). */
export function paymentLinkProblem(address: unknown): string | null {
  const c = checkPaymentLink(address);
  switch (c.status) {
    case 'missing':
      return 'Paste the checkout link from your payment provider.';
    case 'unsafe':
      return 'Use the full https:// checkout link your payment provider gives you.';
    case 'unsupported':
      return `Use a checkout link from ${providerList()}. For any other address, choose Web address.`;
    default:
      return null;
  }
}

/** Why a payment link should be seen to before the site goes out: a stand-in or a test-mode link. Null otherwise. */
export function paymentLinkCaution(address: unknown): string | null {
  const c = checkPaymentLink(address);
  if (c.status === 'placeholder') return 'This is a placeholder, not a real checkout link. Replace it before publishing.';
  if (c.status === 'test')
    return `This is a ${PAYMENT_PROVIDERS[c.provider]} test-mode link, which takes no real payment. Replace it with the live link before publishing.`;
  return null;
}

/** The supported providers, as a sentence lists them. */
export function providerList(): string {
  const names = Object.values(PAYMENT_PROVIDERS);
  return `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
}

/** A price label as a payment link keeps it: one line, spacing made tidy, empty when there is none. */
export const priceText = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
