import { placeholderHost } from './public-url';

/**
 * Hosted payment links (#5508): a button or link that hands the visitor to a checkout page a payment provider hosts
 * (a Stripe Payment Link, a PayPal payment link or invoice, a Square payment link, a Gumroad product, a Polar Checkout
 * Link, a Creem product's payment link, a Paddle hosted checkout, a Patreon tier's checkout, or a creator's Ko-fi or
 * Buy Me a Coffee page), so a small business or a creator can take a deposit, an invoice, a tip, a single sale, a
 * subscription or a membership without a store. The site holds nothing but the address: no cart, no keys, no script of
 * the provider's.
 *
 * An address is read for what it is, never fetched. Only an https:// address on one of the providers' own checkout
 * hosts is a payment link; anything else (another scheme, another host, a lookalike) is refused, and a web address link
 * takes it instead. A stand-in (an example host, `TODO`, `xxx`, `YOUR_LINK`) or a test-mode link is kept, so a site
 * can be laid out before the real link exists, and Project health says so before the site goes out.
 */

export type PaymentProvider =
  'stripe' | 'paypal' | 'square' | 'gumroad' | 'polar' | 'paddle' | 'creem' | 'patreon' | 'kofi' | 'buymeacoffee';

/** The providers' names as authors know them, in the order the editor lists them. */
export const PAYMENT_PROVIDERS: Record<PaymentProvider, string> = {
  stripe: 'Stripe',
  paypal: 'PayPal',
  square: 'Square',
  gumroad: 'Gumroad',
  polar: 'Polar',
  paddle: 'Paddle',
  creem: 'Creem',
  patreon: 'Patreon',
  kofi: 'Ko-fi',
  buymeacoffee: 'Buy Me a Coffee'
};

/** The longest price label a payment link keeps (`USD 50 deposit`, `From €120`). */
export const PAYMENT_PRICE_MAX = 40;

/**
 * What an address is as a payment link:
 * - `ok`: a live checkout address of a provider's;
 * - `test`: a provider's test-mode checkout (a Stripe `test_` link, a PayPal, Polar or Paddle sandbox, Creem's `/test/`
 *   link), which takes no real payment;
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
  /^(?:x{2,}|0{3,}|todo|tbd|tba|example|sample|placeholder|changeme|change[-_]me|replace[-_]?me|your|your[-_]?(?:link|checkout|button|invoice|url|id|code|slug|handle|store|shop|product|item|email|account|name|username|newname|user|page|creator|extra)|your[-_][a-z0-9_-]*[-_](?:link|checkout|button|invoice|url|id|code|slug|handle|store|shop|product|item|email|account|name|username)|username|link[-_]?id|id|\.{2,}|…)$/i;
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

/** One label under a provider's own domain (`shop.gumroad.com`), never deeper or a lookalike (`gumroad.com.evil`). */
const subdomainOf = (host: string, domain: string): string | null => {
  if (!host.endsWith(`.${domain}`)) return null;
  const label = host.slice(0, -domain.length - 1);
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label) ? label : null;
};

// Ko-fi and Buy Me a Coffee take a tip on the creator's own page, at the root of the site, beside the site's own pages
// (its home page aside, which has no segment): these are those pages' names, never a creator's.
const KOFI_PAGES = new Set(
  (
    'about account api blog c commissions community-guidelines contact cookies creators discord discover explore faq features gold ' +
    'help home identity login manage memberships messages pricing privacy qrcode register s search settings shop signin signup ' +
    'summary terms tiers widget widgets'
  ).split(' ')
);
// Checked live: `studio`, `features`, `help` or `privacy` at Buy Me a Coffee's root are creators' pages, not its own.
const BMC_PAGES = new Set(
  (
    'about api app blog brand commissions community-guidelines contact dashboard email-coffee explore explore-creators extras faq ' +
    'home login mcp membership oauth posts pricing privacy-policy register search settings signin signup terms terms-of-use'
  ).split(' ')
);
// The forms the providers' item IDs take; a mistyped one leads nowhere. A stand-in is let through, to be flagged as one.
const KOFI_ITEM = /^[0-9a-f]{10}$/i;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const itemId = (id: string, form: RegExp) => form.test(id) || STAND_IN.test(id) || TEMPLATE.test(id);

// A Polar Checkout Link's secret: its prefix and 43 characters. Polar now ends one with a checksum, but links made
// before 2025 are URL-safe base64 (`-`, `_`) with none, so only the shape is read.
const POLAR_SECRET = /^polar_cl_[0-9A-Za-z_-]{43}$/;

// A Paddle hosted checkout's ID: its prefix, 26 characters, then a key whose length Paddle doesn't give.
const PADDLE_CHECKOUT = /^hsc_[0-9a-z]{26}_[0-9a-zA-Z]+$/;
// The query Paddle documents for a hosted checkout, each with the prefix its ID takes, if it is one. Any other name
// (Paddle.js's `_ptxn`, a guessed `prices[]`) isn't known to open the checkout meant, so an address with one is refused.
const PADDLE_QUERY = new Map([
  ['price_id', 'pri'],
  ['transaction_id', 'txn'],
  ['discount_id', 'dsc'],
  ['paddle_customer_id', 'ctm'],
  ...'discount_code user_email country_code postal_code app_user_id locale theme allowed_payment_methods show_add_tax_id variant'
    .split(' ')
    .map((name): [string, string] => [name, ''])
]);

/** A Paddle ID's parts after its prefix when each stands in for the real one (`pri_xxxx`, `YOUR_PRICE_ID`), else null. */
const paddleStandIn = (id: string, prefix: string): string[] | null => {
  const body = id.startsWith(`${prefix}_`) ? id.slice(prefix.length + 1) : id;
  if (STAND_IN.test(body) || TEMPLATE.test(body)) return [body];
  const parts = body.split('_');
  return parts.every((part) => STAND_IN.test(part)) ? parts : null;
};

/** The parts of a hosted checkout's ID and query to read for a stand-in; null when they aren't as Paddle documents them. */
function paddleIds(checkout: string, query: URLSearchParams): string[] | null {
  const standIn = paddleStandIn(checkout, 'hsc');
  if (!standIn && !PADDLE_CHECKOUT.test(checkout)) return null;
  // A real-looking ID can still end in a stand-in for its key (`hsc_01jt…_xxxx`).
  const found = standIn ?? checkout.split('_').slice(1);
  for (const [name, value] of query) {
    const prefix = PADDLE_QUERY.get(name);
    if (prefix === undefined || query.getAll(name).length > 1) return null;
    if (!prefix) continue;
    // Several items are one `price_id`, its IDs separated by commas.
    for (const id of name === 'price_id' ? value.split(',') : [value]) {
      const stand = paddleStandIn(id, prefix);
      if (!stand && !new RegExp(`^${prefix}_[0-9a-z]{26}$`).test(id)) return null;
      found.push(...(stand ?? []));
    }
  }
  return found;
}

/** Whether a root path segment is a creator's handle: none of the site's own pages, nor a file (`robots.txt`). */
const creatorHandle = (segment: string, sitePages: Set<string>) =>
  !!segment && !sitePages.has(segment.toLowerCase()) && !/\.[a-z0-9]+$/i.test(segment);

/** A provider's checkout, as an address is read: its identifying parts, and what it is known to be beside a live one. */
type Checkout = { provider: PaymentProvider; ids: string[]; test?: boolean; standIn?: boolean };

// A Creem product ID (Creem documents no length for one), and the stand-in written for it without its prefix.
const CREEM_PRODUCT = /^prod_[A-Za-z0-9]+$/;
const CREEM_STAND_IN = /^(?:your[-_]?)?product[-_]?id(?:[-_]here)?$/i;

/**
 * A Creem product's payment link: /payment/<product>, or /test/payment/<product> in test mode. A product page, a
 * checkout session (checkout.creem.io/ch_…, made for one visit) and a short link (l.creem.io/<slug>, which can lead
 * anywhere, a test checkout included) are not read as one.
 */
function creemCheckout(url: URL, path: string[]): Checkout | null {
  const test = path[0]?.toLowerCase() === 'test';
  const [page = '', id = '', ...more] = test ? path.slice(1) : path;
  if (page.toLowerCase() !== 'payment' || !id || more.length || url.pathname.includes('//')) return null;
  const body = id.replace(/^prod_/i, '');
  const standIn = STAND_IN.test(body) || CREEM_STAND_IN.test(body);
  if (!standIn && !itemId(id, CREEM_PRODUCT)) return null;
  // The query (a discount code, a theme, metadata) is read for an unfilled template too.
  return { provider: 'creem', ids: [id, url.search], test, standIn };
}

// The stand-ins Patreon's creator and tier IDs are written as (`TIER_ID`, `CREATOR_NAME_HERE`, `YOUR_CAMPAIGN_ID`).
const PATREON_STAND_IN = /^(?:your[-_]?)?(?:tier|reward|campaign|creator|user)[-_]?(?:id|name)(?:[-_]here)?$/i;

/**
 * A Patreon tier's checkout: /checkout/<creator>?rid=<tier>, the older /join/<creator>/checkout?rid=<tier>, or the
 * legacy /bePatron?u=<user>&rid=<tier> (or c=<campaign>). A creator's page, tier list (/join/<creator>, /membership)
 * and posts enter no checkout. Tier 0 is a pledge of the visitor's own amount.
 */
function patreonCheckout(url: URL, path: string[]): Checkout | null {
  const lower = path.map((s) => s.toLowerCase());
  const legacy = path.length === 1 && lower[0] === 'bepatron';
  const creator =
    path.length === 2 && lower[0] === 'checkout'
      ? path[1]
      : path.length === 3 && lower[0] === 'join' && lower[2] === 'checkout'
        ? path[1]
        : '';
  // A doubled slash, which the address would keep on the website, is no route of Patreon's.
  if ((!legacy && !creator) || url.pathname.includes('//')) return null;
  // Each ID once: a repeated one, or both a user and a campaign, leaves it open which is meant.
  const account = legacy ? [...url.searchParams.getAll('u'), ...url.searchParams.getAll('c')] : [];
  const tier = url.searchParams.getAll('rid');
  if (tier.length !== 1 || (legacy && account.length !== 1)) return null;
  // A creator's name or number (never a space or a slash), a user or campaign number, and a tier's.
  const read = (id: string, form: RegExp) => itemId(id, form) || PATREON_STAND_IN.test(id);
  if (creator && !read(creator, /^[\p{L}\p{N}_.-]+$/u)) return null;
  if (!account.every((id) => read(id, /^[1-9]\d*$/)) || !read(tier[0], /^\d+$/)) return null;
  const ids = [creator, ...account, ...tier];
  // The query is read for an unfilled template too.
  return { provider: 'patreon', ids: [...ids, url.search], standIn: ids.some((id) => PATREON_STAND_IN.test(id)) };
}

/**
 * The provider whose checkout `host` and `path` are, the identifying path segments it reads, and whether it is a test
 * checkout; null when it is no provider's checkout page.
 */
function providerOf(url: URL, path: string[]): Checkout | null {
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
  // Gumroad: a product's page (gumroad.com/l/<product>, <creator>.gumroad.com/l/<product>), or its short gum.co link.
  if (host === 'gumroad.com' || host === 'www.gumroad.com' || host === 'app.gumroad.com')
    return lower[0] === 'l' && second ? { provider: 'gumroad', ids: [second] } : null;
  const creator = subdomainOf(host, 'gumroad.com');
  if (creator) return lower[0] === 'l' && second ? { provider: 'gumroad', ids: [creator, second] } : null;
  if (host === 'gum.co') return first ? { provider: 'gumroad', ids: [first] } : null;
  // Polar: a Checkout Link as its dashboard and API give it (buy.polar.sh/<secret>; the sandbox's is the API's
  // redirect, which the live API serves too). A storefront, a product page and a checkout session (which expires,
  // polar.sh/checkout/polar_c_…) are not one.
  if (host === 'buy.polar.sh' || host === 'api.polar.sh' || host === 'sandbox-api.polar.sh') {
    const redirect = path.length === 4 && first === 'v1' && second === 'checkout-links' && path[3] === 'redirect';
    const secret = host === 'buy.polar.sh' ? (path.length === 1 ? first : '') : redirect ? third : '';
    // Polar's routes take no doubled slash, which the address would keep on the website.
    if (url.pathname.includes('//')) return null;
    // The part after the prefix is read for a stand-in too (`polar_cl_xxxx`), and the query for an unfilled template.
    const body = secret.replace(/^polar_cl_/, '');
    if (!itemId(secret, POLAR_SECRET) && !STAND_IN.test(body)) return null;
    return { provider: 'polar', ids: [secret, body, url.search], test: host === 'sandbox-api.polar.sh' };
  }
  // Paddle: a hosted checkout, on Paddle's own host (pay.paddle.io/checkout/<id>) or the seller's subdomain of it
  // (<name>.paddle.io/pay/<id>, <name>.sandbox.paddle.io/pay/<id>). Paddle's guide spells the sandbox host
  // sandbox.pay.paddle.io, which doesn't resolve; its changelog's sandbox-pay.paddle.io does. Either is a sandbox. A
  // default payment link (?_ptxn=…) is the seller's own page running Paddle.js, not a checkout Paddle hosts.
  if (host.endsWith('.paddle.io')) {
    const sandboxHost = host === 'sandbox-pay.paddle.io' || host === 'sandbox.pay.paddle.io';
    const own = host === 'pay.paddle.io' || sandboxHost;
    const sandboxSeller = subdomainOf(host, 'sandbox.paddle.io');
    const seller = own ? null : (sandboxSeller ?? subdomainOf(host, 'paddle.io'));
    if ((!own && (!seller || seller === 'sandbox' || seller === 'www')) || url.pathname.includes('//')) return null;
    if (path.length !== 2 || first !== (own ? 'checkout' : 'pay')) return null;
    const ids = paddleIds(second, url.searchParams);
    if (!ids) return null;
    return { provider: 'paddle', ids: [...(seller ? [seller] : []), ...ids, url.search], test: sandboxHost || !!sandboxSeller };
  }
  if (host === 'creem.io' || host === 'www.creem.io') return creemCheckout(url, path);
  if (host === 'patreon.com' || host === 'www.patreon.com') return patreonCheckout(url, path);
  // Ko-fi: a creator's page (the tip form), its shop, commissions and membership tabs, a shop item (/s/<id>), a
  // commission (/c/<id>) or a membership's checkout (/summary/<id>).
  if (host === 'ko-fi.com' || host === 'www.ko-fi.com') {
    if (lower[0] === 's' || lower[0] === 'c' || lower[0] === 'summary')
      return path.length === 2 && itemId(second, lower[0] === 'summary' ? UUID : KOFI_ITEM) ? { provider: 'kofi', ids: [second] } : null;
    if (!creatorHandle(first, KOFI_PAGES)) return null;
    const tab = path.length === 1 || (path.length === 2 && ['shop', 'commissions', 'tiers'].includes(lower[1]));
    // A shop's category (/<handle>/shop/<category>) is the shop, narrowed.
    return tab || (path.length === 3 && lower[1] === 'shop') ? { provider: 'kofi', ids: [first] } : null;
  }
  // Buy Me a Coffee: a creator's page (the support form), its extras, membership and commissions tabs, a digital
  // extra (/<handle>/e/<id>), or the bmc.link and coff.ee short links that lead to a creator's page.
  if (host === 'buymeacoffee.com' || host === 'www.buymeacoffee.com') {
    if (!creatorHandle(first, BMC_PAGES)) return null;
    if (lower[1] === 'e') return path.length === 3 && itemId(third, /^\d+$/) ? { provider: 'buymeacoffee', ids: [first, third] } : null;
    const tab = path.length === 1 || (path.length === 2 && ['extras', 'membership', 'commissions'].includes(lower[1]));
    return tab ? { provider: 'buymeacoffee', ids: [first] } : null;
  }
  if (host === 'bmc.link' || host === 'coff.ee')
    return path.length === 1 && creatorHandle(first, BMC_PAGES) ? { provider: 'buymeacoffee', ids: [first] } : null;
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
  if (found.standIn || found.ids.some((id) => STAND_IN.test(id) || TEMPLATE.test(id)) || TEMPLATE.test(url.pathname + url.hash))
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
