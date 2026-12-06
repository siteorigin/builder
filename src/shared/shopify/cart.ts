/**
 * The buyer's cart (#3221): one cart a whole website shares, whose changes go to Shopify one at a time, in the order
 * the buyer made them, and whose view is always the cart Shopify last answered with. Nothing here knows Svelte, the
 * browser's storage, cookies or navigation: the website's own code gives it those.
 *
 * It comes in two parts that the website joins in one of two ways:
 * - a cart service (`cartService`), which runs one command against Shopify with the cart's ID from a CartIdStore, and
 *   answers with a CartResponse: the cart as the buyer may see it (all its lines, never its ID or checkout address)
 *   and what Shopify refused or warned of. A static website runs it in the browser, keeping the ID in the browser's
 *   storage; a website with a server runs it in its cart endpoint, keeping the ID in an HttpOnly cookie the browser's
 *   code never reads;
 * - a cart controller (`cartController`), in the browser, which queues the buyer's changes and sends each to the
 *   service once the one before it has its answer, reconciles a change whose answer never came by reading the cart
 *   again, and keeps the state every part of the page shows.
 *
 * A cart's ID carries its secret key (gid.ts): it is never logged, shown, put in an address or sent anywhere but to the
 * store, and nothing a CartResponse carries holds it.
 *
 * This file is copied into the website as it is (src/lib/siteorigin/shopify/), so it imports nothing outside its folder.
 */
import type { CartBuyerIdentityInput, Cart, CartLine, CartMutationResult, SelectedOption, ShopifyImage } from './operations';
import { SHOPIFY_COUNTRIES, type ShopifyConnection } from './connection';
import type { StorefrontClient } from './client';
import type { MoneyV2 } from './money';
import { isShopifyGid } from './gid';
import { marketCartChanges } from './market';
import { StorefrontError } from './transport';

// ---------------------------------------------------------------------------
// What the buyer sees
// ---------------------------------------------------------------------------

/** One line of the cart, as the buyer sees it. */
export interface CartLineView {
  /** Shopify's ID for the line: what a change to it names. */
  id: string;
  quantity: number;
  /** The product variant the line is for. */
  merchandiseId: string;
  productTitle: string;
  productHandle: string;
  /** The variant's name (`Sand / Matte`), or empty for a product with one variant. */
  variantTitle: string;
  options: SelectedOption[];
  image: ShopifyImage | null;
  availableForSale: boolean;
  /** One item's price, and before a sale when it is on one. */
  price: MoneyV2;
  compareAtPrice: MoneyV2 | null;
  /** The line's total, as Shopify works it out. */
  total: MoneyV2;
}

/** The cart, as the buyer sees it: Shopify's own totals, and every line. */
export interface CartView {
  totalQuantity: number;
  subtotal: MoneyV2;
  total: MoneyV2;
  /** Whether Shopify gives each total as an estimate (taxes or shipping still to be worked out at checkout). */
  subtotalEstimated: boolean;
  totalEstimated: boolean;
  discountCodes: Array<{ code: string; applicable: boolean }>;
  countryCode: string | null;
  lines: CartLineView[];
  /** Whether `lines` holds every line: false when a page of them could not be read, so the list is not the whole cart. */
  complete: boolean;
}

/** What Shopify said of a change, safe to show: never a field path or a cart's ID. */
export interface CartMessage {
  code: string | null;
  message: string;
  /**
   * The line a warning is about, when Shopify names one (a line it could sell none or only some of): a line's ID, as
   * CartLineView's. Absent for anything else it targets, the cart above all.
   */
  target?: string;
}

/** What the service answers a command with. */
export interface CartResponse {
  /** The cart as Shopify now has it, or null when there is none (none yet, or the last one expired or was checked out). */
  cart: CartView | null;
  /** The cart the buyer had is gone (expired, or checked out): its ID was forgotten. */
  expired: boolean;
  /** What Shopify refused: the change was not made. */
  userErrors: CartMessage[];
  /** What Shopify made with a reservation. */
  warnings: CartMessage[];
  /** For `checkout` alone: the checked address to send the buyer to, or null when it could not be checked. */
  checkoutUrl?: string | null;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/** The most of one variant a line holds, and the most lines a command names. */
export const MAX_QUANTITY = 9999;
const MAX_LINES = 50;
const MAX_CODES = 20;
const MAX_CODE = 255;

/** One thing asked of the cart. A new cart is made by the first `add`, never on its own. */
export type CartCommand =
  | { type: 'read' }
  | { type: 'add'; lines: Array<{ merchandiseId: string; quantity: number }> }
  | { type: 'update'; lines: Array<{ id: string; quantity: number }> }
  | { type: 'remove'; lineIds: string[] }
  | { type: 'discounts'; codes: string[] }
  | { type: 'buyer'; buyerIdentity: { countryCode?: string } }
  | { type: 'checkout' };

const isQuantity = (q: unknown, least: number): q is number =>
  typeof q === 'number' && Number.isInteger(q) && q >= least && q <= MAX_QUANTITY;
const isList = (v: unknown): v is unknown[] => Array.isArray(v) && v.length > 0 && v.length <= MAX_LINES;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const hasOnly = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).every((k) => keys.includes(k));

/**
 * A command as a request carries it, checked: the command, or null when it is not one the cart takes. It never names a
 * cart, a store, an address or a query: the service supplies those.
 */
export function parseCartCommand(input: unknown): CartCommand | null {
  if (!isRecord(input)) return null;
  switch (input.type) {
    case 'read':
    case 'checkout':
      return hasOnly(input, ['type']) ? { type: input.type } : null;
    case 'add': {
      if (!hasOnly(input, ['type', 'lines']) || !isList(input.lines)) return null;
      const lines = input.lines.map((l) =>
        isRecord(l) &&
        hasOnly(l, ['merchandiseId', 'quantity']) &&
        isShopifyGid(l.merchandiseId, 'ProductVariant') &&
        isQuantity(l.quantity, 1)
          ? { merchandiseId: l.merchandiseId, quantity: l.quantity }
          : null
      );
      return lines.every((l) => l) ? { type: 'add', lines: lines as Array<{ merchandiseId: string; quantity: number }> } : null;
    }
    case 'update': {
      if (!hasOnly(input, ['type', 'lines']) || !isList(input.lines)) return null;
      const lines = input.lines.map((l) =>
        isRecord(l) && hasOnly(l, ['id', 'quantity']) && isShopifyGid(l.id, 'CartLine') && isQuantity(l.quantity, 0)
          ? { id: l.id, quantity: l.quantity }
          : null
      );
      return lines.every((l) => l) ? { type: 'update', lines: lines as Array<{ id: string; quantity: number }> } : null;
    }
    case 'remove':
      return hasOnly(input, ['type', 'lineIds']) && isList(input.lineIds) && input.lineIds.every((id) => isShopifyGid(id, 'CartLine'))
        ? { type: 'remove', lineIds: input.lineIds as string[] }
        : null;
    case 'discounts':
      return hasOnly(input, ['type', 'codes']) &&
        Array.isArray(input.codes) &&
        input.codes.length <= MAX_CODES &&
        input.codes.every((c) => typeof c === 'string' && c.trim() && c.length <= MAX_CODE)
        ? { type: 'discounts', codes: (input.codes as string[]).map((c) => c.trim()) }
        : null;
    case 'buyer': {
      const b = input.buyerIdentity;
      if (!hasOnly(input, ['type', 'buyerIdentity']) || !isRecord(b) || !hasOnly(b, ['countryCode'])) return null;
      if (b.countryCode !== undefined && (typeof b.countryCode !== 'string' || !SHOPIFY_COUNTRIES.has(b.countryCode))) return null;
      return { type: 'buyer', buyerIdentity: b.countryCode === undefined ? {} : { countryCode: b.countryCode } };
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// The service: one command against Shopify
// ---------------------------------------------------------------------------

/** Where the cart's ID is kept between pages: the browser's storage on a static website, a cookie on a server. */
export interface CartIdStore {
  get(): string | null;
  set(id: string): void;
  clear(): void;
}

export interface CartServiceOptions {
  connection: Pick<ShopifyConnection, 'mode' | 'shopDomain'>;
  /** The website's own host, for a store whose primary domain is the website itself (see checkoutDestination). */
  siteHost?: string | null;
  /**
   * The buyer's country (their market's, see market.ts), which a new cart is made for: Shopify prices it, and checks
   * it out, in that country's market. Absent, Shopify chooses.
   */
  country?: string | null;
}

/** The most pages of lines read for one answer (50 lines each): 1,000 lines. */
const MAX_LINE_PAGES = 20;

/** A cart's ID, as a cart's own text can hold it, plain or in an address's encoding: anything a message carries is taken out. */
const CART_GID = /gid(?::|%3A)(?:\/|%2F){2}shopify(?:\/|%2F)Cart(?:\/|%2F)[^\s"'<>]*/gi;

/** Shopify's words, without a cart ID in them, cut to a length a buyer reads. */
const safeText = (text: unknown): string =>
  typeof text === 'string' ? text.replace(CART_GID, '').replace(/\s+/g, ' ').trim().slice(0, 300) : '';

/** What Shopify said, safe to show, each naming the line it targets when that is one of `lines` (the answer's own). */
function messages(
  list: ReadonlyArray<{ code?: string | null; message?: unknown; target?: unknown }>,
  lines: CartLineView[] = []
): CartMessage[] {
  return list
    .map((m) => ({
      code: typeof m.code === 'string' ? m.code : null,
      message: safeText(m.message),
      ...(isShopifyGid(m.target, 'CartLine') && lines.some((l) => l.id === m.target) ? { target: m.target } : {})
    }))
    .filter((m) => m.message);
}

function lineView(line: CartLine): CartLineView {
  const m = line.merchandise;
  const single = m.title === 'Default Title' && m.selectedOptions.length <= 1;
  return {
    id: line.id,
    quantity: line.quantity,
    merchandiseId: m.id,
    productTitle: m.product.title,
    productHandle: m.product.handle,
    variantTitle: single ? '' : m.title,
    options: single ? [] : m.selectedOptions,
    image: m.image,
    availableForSale: m.availableForSale,
    price: line.cost.amountPerQuantity,
    compareAtPrice: line.cost.compareAtAmountPerQuantity,
    total: line.cost.totalAmount
  };
}

/** The cart as the buyer sees it, from Shopify's cart and every line read. */
export function cartView(cart: Cart, lines: CartLine[] = cart.lines.nodes, complete = true): CartView {
  return {
    totalQuantity: cart.totalQuantity,
    subtotal: cart.cost.subtotalAmount,
    total: cart.cost.totalAmount,
    subtotalEstimated: cart.cost.subtotalAmountEstimated,
    totalEstimated: cart.cost.totalAmountEstimated,
    discountCodes: cart.discountCodes.map((d) => ({ code: d.code, applicable: d.applicable })),
    countryCode: cart.buyerIdentity?.countryCode ?? null,
    lines: lines.map(lineView),
    complete
  };
}

/** A host as one name to compare: lower case, its ASCII form, no trailing dot; null when it is not a host. */
function hostName(host: string | null | undefined): string | null {
  if (!host || /[\s/\\?#@:]/.test(host)) return null;
  try {
    return new URL(`https://${host}`).hostname.replace(/\.$/, '') || null;
  } catch {
    return null;
  }
}

/**
 * Where to send the buyer to check out, from the address Shopify gave the cart, or null when it is not an address on
 * the store: an https address on the store's own `*.myshopify.com` host or on its primary domain as Shopify named it
 * in the same answer, with no credentials and no port. A store whose primary domain is the website itself has no
 * checkout to send the buyer to: Shopify's checkout is not there, and the store's `*.myshopify.com` address sends
 * them straight back to it. Shopify's way for a store with a website of its own is a checkout subdomain set as the
 * primary domain (checkout.example.com), which is followed. A demo store's checkout is never one to send a buyer to.
 */
export function checkoutDestination(
  url: string,
  connection: Pick<ShopifyConnection, 'mode' | 'shopDomain'>,
  primaryDomain: string | null,
  siteHost?: string | null
): string | null {
  if (connection.mode !== 'live') return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  const host = hostName(u.hostname);
  const primary = hostName(primaryDomain);
  // The store's own host redirects to its primary domain, so neither leads anywhere when that domain is this website.
  if (!host || (primary && primary === hostName(siteHost))) return null;
  if (host === hostName(connection.shopDomain)) return u.href;
  return primary && host === primary ? u.href : null;
}

/**
 * Runs one command against Shopify, keeping the cart's ID in `ids`: the first `add` makes the cart, and a cart Shopify
 * no longer has (expired, or checked out) is forgotten, its `add` starting a new one with the same lines. Failures to
 * reach Shopify are thrown, as the client's StorefrontError.
 */
export function cartService(client: StorefrontClient, ids: CartIdStore, opts: CartServiceOptions) {
  /** Every line of `cart`, reading the pages after the first; not all of them when a page cannot be read. */
  async function whole(cart: Cart, signal?: AbortSignal): Promise<CartView> {
    const lines = [...cart.lines.nodes];
    let info = cart.lines.pageInfo;
    const cursors = new Set<string>();
    let complete = true;
    for (let pages = 1; info.hasNextPage; pages++) {
      const after = info.endCursor;
      if (!after || cursors.has(after) || pages >= MAX_LINE_PAGES) {
        complete = false;
        break;
      }
      cursors.add(after);
      let next: Cart | null;
      try {
        next = await client.getCart(cart.id, { linesAfter: after, signal });
      } catch (e) {
        if (e instanceof StorefrontError && e.kind === 'aborted') throw e;
        complete = false;
        break;
      }
      // A cart gone, or changed since its first page was read, is not one cart across its pages.
      if (!next || next.updatedAt !== cart.updatedAt) {
        complete = false;
        break;
      }
      lines.push(...next.lines.nodes);
      info = next.lines.pageInfo;
    }
    // A line read twice means the cart moved between pages: the list is not one cart.
    const seen = new Set<string>();
    for (const l of lines) {
      if (seen.has(l.id)) complete = false;
      seen.add(l.id);
    }
    return cartView(cart, complete ? lines : lines.filter((l, i) => lines.findIndex((o) => o.id === l.id) === i), complete);
  }

  const none = (expired = false): CartResponse => ({ cart: null, expired, userErrors: [], warnings: [] });

  async function answer(r: CartMutationResult, expired: boolean, signal?: AbortSignal): Promise<CartResponse> {
    if (r.cart) ids.set(r.cart.id);
    const cart = r.cart ? await whole(r.cart, signal) : null;
    return { cart, expired, userErrors: messages(r.userErrors), warnings: messages(r.warnings, cart?.lines) };
  }

  /**
   * A change Shopify answered without a cart: it refused it, or the cart is gone. Read again to tell, so a refusal still
   * shows the cart as it is; null when the cart is gone.
   */
  async function withCart(id: string, r: CartMutationResult, signal?: AbortSignal): Promise<CartMutationResult | null> {
    if (r.cart) return r;
    const cart = await client.getCart(id, { signal });
    return cart ? { ...r, cart } : null;
  }

  /**
   * A change to the cart with this ID, or `none(true)` when Shopify no longer has it, or its ID is gone (forgotten in
   * another tab, or its cookie ran out): a change to a cart is never made to none, or to another.
   */
  async function change(id: string | null, send: (id: string) => Promise<CartMutationResult>, signal?: AbortSignal): Promise<CartResponse> {
    if (!id) return none(true);
    const r = await withCart(id, await send(id), signal);
    if (!r) {
      ids.clear();
      return none(true);
    }
    return answer(r, false, signal);
  }

  return async function run(command: CartCommand, signal?: AbortSignal): Promise<CartResponse> {
    const id = ids.get();
    const o = { signal };
    switch (command.type) {
      case 'read': {
        if (!id) return none();
        const cart = await client.getCart(id, o);
        if (!cart) {
          ids.clear();
          return none(true);
        }
        return { ...none(), cart: await whole(cart, signal) };
      }
      case 'add': {
        if (id) {
          const r = await withCart(id, await client.addLines(id, command.lines, o), signal);
          if (r) return answer(r, false, signal);
          ids.clear();
        }
        // The first add makes the cart, with its lines, in the buyer's country; one after the last cart expired starts the next.
        const buyer = opts.country && SHOPIFY_COUNTRIES.has(opts.country) ? { buyerIdentity: { countryCode: opts.country } } : {};
        return answer(await client.createCart({ lines: command.lines, ...buyer }, o), !!id, signal);
      }
      case 'update':
        return change(id, (cart) => client.updateLines(cart, command.lines, o), signal);
      case 'remove':
        return change(id, (cart) => client.removeLines(cart, command.lineIds, o), signal);
      case 'discounts':
        return change(id, (cart) => client.applyDiscounts(cart, command.codes, o), signal);
      case 'buyer':
        return change(id, (cart) => client.setBuyerIdentity(cart, command.buyerIdentity as CartBuyerIdentityInput, o), signal);
      case 'checkout': {
        if (!id) return none(true);
        const checkout = await client.getCheckout(id, o);
        if (!checkout) {
          ids.clear();
          return none(true);
        }
        // The cart as it is checked out, read with the address so the buyer is never sent off with another.
        const cart = await client.getCart(id, o);
        if (!cart) {
          ids.clear();
          return none(true);
        }
        return {
          ...none(),
          cart: await whole(cart, signal),
          checkoutUrl: checkoutDestination(checkout.url, opts.connection, checkout.primaryDomain, opts.siteHost)
        };
      }
    }
  };
}

export type CartRunner = (command: CartCommand, signal?: AbortSignal) => Promise<CartResponse>;

// ---------------------------------------------------------------------------
// The controller: the buyer's changes, one at a time
// ---------------------------------------------------------------------------

/** What the buyer is told, last thing first: each kind is a piece of the website's visitor text. */
export type CartNotice =
  | {
      kind:
        | 'added'
        | 'updated'
        | 'removed'
        | 'expired'
        | 'failed'
        | 'unconfirmed'
        | 'incomplete'
        | 'checkout-failed'
        | 'demo-checkout'
        | 'preview-checkout';
    }
  | { kind: 'refused' | 'warning'; messages: string[] }
  | { kind: 'discount-applied'; codes: string[] }
  | { kind: 'discount-refused'; codes: string[] }
  /** The cart moved to another market: the currency it is priced in now, the lines that cannot be bought there or cost another amount, and what Shopify said of it. */
  | { kind: 'market'; currency: string | null; unavailable: string[]; repriced: string[]; messages: string[] };

export interface CartState {
  /** The cart has been read once since the page started (or there is none to read). */
  ready: boolean;
  cart: CartView | null;
  /** Changes asked for and not yet answered, the one being sent included. */
  pending: number;
  /** The last reading failed or could not be confirmed: the cart shown may not be Shopify's. A refresh tries again. */
  stale: boolean;
  /** The buyer is being sent to checkout. */
  checkingOut: boolean;
  notice: CartNotice | null;
  /**
   * The lines a move to another market left at none (Shopify keeps a line it can't sell at quantity 0), by ID, with the
   * country they aren't sold in: each is kept while its line is still at none in a cart in that country.
   */
  unsold: Record<string, string>;
  /** Counts each new state, so a notice repeated is still news. */
  revision: number;
}

/** How a change the buyer asked for came out. */
export type CartOutcome =
  | { ok: true; warnings: string[] }
  | {
      ok: false;
      reason: 'refused' | 'unconfirmed' | 'failed' | 'expired' | 'invalid' | 'checking-out' | 'demo' | 'preview';
      messages: string[];
    };

/** How checkout goes: to Shopify's, a demo store's simulated one, or none in the editor's preview. */
export type CheckoutMode = 'live' | 'demo' | 'preview';

export interface CartControllerOptions {
  run: CartRunner;
  checkout: CheckoutMode;
  /** Sends the whole page to the checkout address (`location.assign`). */
  navigate?: (url: string) => void;
  /**
   * Runs one piece of the cart's work while no other tab of the website runs one (a Web Lock), where the browser can:
   * two tabs never make two carts, or change the same line at once.
   */
  exclusive?: <T>(work: () => Promise<T>) => Promise<T>;
  /** Whether another tab changed the cart since this one last read it: a change then waits for a fresh reading. */
  changedElsewhere?: () => boolean;
  /**
   * How long the page stays held for checkout once the browser was told to leave, in ms (30 seconds unless given): a
   * navigation the page cancels (a "leave this page?" prompt the buyer declines) gives no sign of it, so the cart is
   * given back after this.
   */
  checkoutHold?: number;
}

/** A failure that leaves it unknown whether Shopify made the change: the request may have arrived. */
export const isUnconfirmed = (e: unknown): boolean =>
  e instanceof StorefrontError && (e.kind === 'timeout' || e.kind === 'network' || e.kind === 'server' || e.kind === 'invalid-response');

/** How many of a variant the cart holds, over every line of it. */
const held = (cart: CartView | null, merchandiseId: string) =>
  cart ? cart.lines.filter((l) => l.merchandiseId === merchandiseId).reduce((n, l) => n + l.quantity, 0) : 0;
const lineOf = (cart: CartView | null, id: string) => cart?.lines.find((l) => l.id === id) ?? null;

/**
 * Whether the cart as answered says what a warning of Shopify's does, so the buyer isn't told it twice: the line it is
 * about is there at none, which the cart shows as a line that can't be bought. A warning about what the buyer just
 * added (`adding`, its variants) is always said: it is why the add did not come out as asked.
 */
const shownInCart = (w: CartMessage, cart: CartView | null, adding: string[]): boolean => {
  const line = w.target ? lineOf(cart, w.target) : null;
  return !!line && line.quantity === 0 && !adding.includes(line.merchandiseId);
};

/** The warning Shopify gives a line it doesn't sell where the buyer is: the line is not sold in the cart's country. */
const NOT_SOLD_HERE = 'PRODUCT_UNAVAILABLE_IN_BUYER_LOCATION';

/** Whether a cart holds something to buy: a line Shopify kept at none is not one. */
const buyable = (cart: CartView | null): boolean => !!cart && cart.lines.some((l) => l.quantity > 0);
const sameCodes = (a: string[], b: string[]) => a.length === b.length && a.every((c) => b.some((d) => d.toLowerCase() === c.toLowerCase()));

/** Discount codes as the buyer gave them, each once and trimmed; null when there are too many, or one is too long. */
function codesOf(codes: unknown): string[] | null {
  const wanted = [...new Set((Array.isArray(codes) ? codes : []).map((c) => (typeof c === 'string' ? c.trim() : '')).filter(Boolean))];
  return wanted.length > MAX_CODES || wanted.some((c) => c.length > MAX_CODE) ? null : wanted;
}

const INVALID: CartOutcome = Object.freeze({ ok: false, reason: 'invalid', messages: [] });
const CHECKING_OUT: CartOutcome = Object.freeze({ ok: false, reason: 'checking-out', messages: [] });

/**
 * The cart for one page of the website: its state, which the page shows, and the changes the buyer makes, each sent
 * once the change before it has its answer. A change is worked out when its turn comes, from the cart as it is then: a
 * second press of + adds to the quantity the first press left. A change Shopify refused leaves the cart as Shopify
 * answered it; one whose answer never came is checked by reading the cart again, and is only sent again where sending
 * it twice cannot add twice. Once checkout starts, no change is taken until the buyer is back.
 */
export function cartController(opts: CartControllerOptions) {
  let state: CartState = { ready: false, cart: null, pending: 0, stale: false, checkingOut: false, notice: null, unsold: {}, revision: 0 };
  const listeners = new Set<(s: CartState) => void>();
  let tail: Promise<unknown> = Promise.resolve();
  let disposed = false;
  /** How many pieces of work were ever queued: a reading joins one still waiting only when nothing came after it. */
  let queued = 0;
  /** Which checkout is the latest, so what an earlier one leaves behind (its hold) never gives back a later one. */
  let handoffs = 0;
  let hold: ReturnType<typeof setTimeout> | null = null;
  const unhold = () => {
    if (hold) clearTimeout(hold);
    hold = null;
  };

  function set(patch: Partial<CartState>) {
    if (disposed) return;
    state = { ...state, ...patch, revision: state.revision + 1 };
    for (const l of listeners) {
      try {
        l(state);
      } catch (e) {
        // A listener's failure is its own: the cart's bookkeeping goes on, and the error still reaches the page.
        queueMicrotask(() => {
          throw e;
        });
      }
    }
  }

  /** The notice a fresh reading keeps: the last one, unless it said the cart was not wholly read. */
  const kept = () => (state.notice?.kind === 'incomplete' ? null : state.notice);

  /**
   * Takes in the service's answer: the cart, and that a cart which expired was replaced or forgotten. A line kept as not
   * sold in a country stays so while the cart is in it and the line is there at none, or may be, on a page not read.
   */
  function take(r: CartResponse, notice: CartNotice | null): CartNotice | null {
    const told = r.expired ? { kind: 'expired' as const } : r.cart && !r.cart.complete ? { kind: 'incomplete' as const } : notice;
    const cart = r.cart;
    const unsold = Object.fromEntries(
      Object.entries(state.unsold).filter(([id, country]) => {
        const line = lineOf(cart, id);
        return !!cart && cart.countryCode === country && (line ? line.quantity === 0 : !cart.complete);
      })
    );
    set({ cart, ready: true, stale: false, notice: told, unsold });
    return told;
  }

  /** Reads the cart again; null when it cannot be read either. */
  async function reread(): Promise<CartResponse | null> {
    try {
      const r = await opts.run({ type: 'read' });
      take(r, kept());
      return r;
    } catch {
      set({ stale: true });
      return null;
    }
  }

  /**
   * Queues `work`: it runs once every change before it has its answer (and, with `exclusive`, while no other tab runs
   * any), and the queue goes on whatever it comes to. A change waits for a fresh reading when another tab changed the
   * cart; a reading (`reads`) needs none.
   */
  function queue(work: () => Promise<CartOutcome>, reads = false): Promise<CartOutcome> {
    queued++;
    const step = async () => {
      // Worked out from a cart another tab changed, a change could undo that tab's: without a fresh reading it waits.
      if (!reads && opts.changedElsewhere?.() && !(await reread())) return failed('failed');
      return work();
    };
    const done = tail.then(() => (opts.exclusive ? opts.exclusive(step) : step()));
    tail = done.then(
      () => undefined,
      () => undefined
    );
    // Counted once the work is in line, so a listener that queues more on hearing of it queues behind it.
    set({ pending: state.pending + 1 });
    return done.finally(() => set({ pending: state.pending - 1 }));
  }

  /** A change that did not happen; the buyer is told, unless it was never one to send (`invalid`). */
  const failed = (
    reason: 'failed' | 'unconfirmed' | 'invalid',
    notice: 'failed' | 'unconfirmed' | 'checkout-failed' | 'incomplete' = reason === 'unconfirmed' ? 'unconfirmed' : 'failed'
  ): CartOutcome => {
    if (reason !== 'invalid') set({ notice: { kind: notice } });
    return { ok: false, reason, messages: [] };
  };

  /**
   * Sends a change and settles how it came out: refused, made (with any warnings), or, when its answer never came,
   * whatever reading the cart again shows (`landed` says whether it shows the change made). `again` sends it once
   * more when the reading shows it was not, for a change that cannot add twice. Only a whole cart shows that: a line
   * on a page that could not be read is not a line taken out. A cart found gone took the change with it.
   */
  async function send(
    command: CartCommand,
    done: CartNotice,
    landed: (cart: CartView | null) => boolean,
    again: boolean
  ): Promise<CartOutcome> {
    for (let attempt = 0; ; attempt++) {
      let r: CartResponse;
      try {
        r = await opts.run(command);
      } catch (e) {
        if (!isUnconfirmed(e)) return failed('failed');
        const seen = await reread();
        if (!seen) return failed('unconfirmed');
        if (seen.expired && command.type !== 'add') return { ok: false, reason: 'expired', messages: [] };
        if (seen.cart && !seen.cart.complete) return failed('unconfirmed');
        if (landed(seen.cart)) {
          set({ notice: done });
          return { ok: true, warnings: [] };
        }
        if (again && attempt === 0) continue;
        return failed('unconfirmed');
      }
      if (r.expired && command.type !== 'add') {
        take(r, null);
        return { ok: false, reason: 'expired', messages: [] };
      }
      const adding = command.type === 'add' ? command.lines.map((l) => l.merchandiseId) : [];
      const warnings = r.warnings.filter((w) => !shownInCart(w, r.cart, adding)).map((w) => w.message);
      // A line Shopify says it doesn't sell where the buyer is reads as not sold in the cart's country, not sold out.
      const here = r.cart?.countryCode;
      const notSold = here
        ? r.warnings
            .filter((w) => w.code === NOT_SOLD_HERE && w.target && lineOf(r.cart, w.target)?.quantity === 0)
            .map((w) => [w.target!, here] as const)
        : [];
      if (r.userErrors.length) {
        const refused = r.userErrors.map((u) => u.message);
        take(r, { kind: 'refused', messages: refused });
        return { ok: false, reason: 'refused', messages: refused };
      }
      take(r, warnings.length ? { kind: 'warning', messages: warnings } : done);
      if (notSold.length) set({ unsold: { ...state.unsold, ...Object.fromEntries(notSold) } });
      return { ok: true, warnings };
    }
  }

  /** A line's new quantity, sent as itself (0 takes the line out); not sent when the line is no longer in the cart. */
  function setLine(id: string, quantity: () => number | null): Promise<CartOutcome> {
    if (state.checkingOut) return Promise.resolve(CHECKING_OUT);
    return queue(async () => {
      const q = quantity();
      if (q === null || !lineOf(state.cart, id)) return failed('invalid');
      const target = Math.min(MAX_QUANTITY, Math.max(0, q));
      if (target === 0) return send({ type: 'remove', lineIds: [id] }, { kind: 'removed' }, (cart) => !lineOf(cart, id), true);
      return send(
        { type: 'update', lines: [{ id, quantity: target }] },
        { kind: 'updated' },
        (cart) => lineOf(cart, id)?.quantity === target,
        true
      );
    });
  }

  /**
   * Changes the cart's discount codes to what `next` makes of them when the change's turn comes (null: none to send).
   * Whether each applies is Shopify's to say: the notice names the codes it took and those it did not, unless Shopify
   * said more of them itself, or the cart was not wholly read.
   */
  function discounts(next: (codes: string[]) => string[] | null): Promise<CartOutcome> {
    if (state.checkingOut) return Promise.resolve(CHECKING_OUT);
    return queue(async () => {
      if (!state.cart) return failed('invalid');
      const wanted = next(state.cart.discountCodes.map((d) => d.code));
      if (!wanted) return failed('invalid');
      const outcome = await send(
        { type: 'discounts', codes: wanted },
        { kind: 'updated' },
        (cart) =>
          !!cart &&
          sameCodes(
            wanted,
            cart.discountCodes.map((d) => d.code)
          ),
        true
      );
      if (!outcome.ok || !wanted.length) return outcome;
      // Each code the buyer gave, as Shopify says of it: a code it does not list, or lists as not applicable, did not apply.
      const listed = state.cart?.discountCodes ?? [];
      const applies = (c: string) => listed.some((d) => d.code.toLowerCase() === c.toLowerCase() && d.applicable);
      const refused = wanted.filter((c) => !applies(c));
      if (state.notice?.kind === 'updated')
        set({ notice: refused.length ? { kind: 'discount-refused', codes: refused } : { kind: 'discount-applied', codes: wanted } });
      return refused.length ? { ok: false, reason: 'refused', messages: outcome.warnings } : outcome;
    });
  }

  /** The reading waiting for its turn, and how much was queued with it, which another asked for meanwhile joins. */
  let waiting: { reading: Promise<CartOutcome>; at: number } | null = null;

  /**
   * Reads the cart again, after every change asked for before it. Readings asked for together are one, unless a change
   * was asked for between them: the later reading then comes after it.
   */
  function refresh(): Promise<CartOutcome> {
    if (waiting && waiting.at === queued) return waiting.reading;
    const reading = queue(async (): Promise<CartOutcome> => {
      if (waiting?.reading === reading) waiting = null;
      try {
        take(await opts.run({ type: 'read' }), kept());
        return { ok: true, warnings: [] };
      } catch {
        set({ ready: true, stale: true });
        return { ok: false, reason: 'failed', messages: [] };
      }
    }, true);
    waiting = { reading, at: queued };
    // A reading that never ran (its turn failed) is not one to join.
    reading
      .finally(() => {
        if (waiting?.reading === reading) waiting = null;
      })
      .catch(() => {});
    return reading;
  }

  let restored: Promise<CartOutcome> | null = null;

  return {
    get state(): CartState {
      return state;
    },

    /** Calls `listener` with each new state, starting with this one. The returned function stops it. */
    subscribe(listener: (s: CartState) => void): () => void {
      listeners.add(listener);
      listener(state);
      return () => listeners.delete(listener);
    },

    /** Reads the cart the buyer had, once: later calls get the same reading. */
    restore(): Promise<CartOutcome> {
      return (restored ??= refresh());
    },

    refresh,

    /** Adds `quantity` of a variant (a ProductVariant ID), making the cart with it when there is none yet. */
    add(merchandiseId: string, quantity = 1): Promise<CartOutcome> {
      if (!isShopifyGid(merchandiseId, 'ProductVariant') || !isQuantity(quantity, 1)) return Promise.resolve(INVALID);
      if (state.checkingOut) return Promise.resolve(CHECKING_OUT);
      return queue(async () => {
        // What the cart held before, when the cart shown is Shopify's, whole: with a reading that failed, or one missing a
        // page of lines, there is nothing to compare with, so an answer that never came is never taken for the add made.
        const before = state.ready && !state.stale && (!state.cart || state.cart.complete) ? held(state.cart, merchandiseId) : null;
        // Never sent twice: a reading that shows it missing may come before the change itself lands.
        return send(
          { type: 'add', lines: [{ merchandiseId, quantity }] },
          { kind: 'added' },
          (cart) => before !== null && held(cart, merchandiseId) >= before + quantity,
          false
        );
      });
    },

    /** Sets a line's quantity; 0 takes it out. */
    setQuantity(lineId: string, quantity: number): Promise<CartOutcome> {
      if (!isQuantity(quantity, 0)) return Promise.resolve(INVALID);
      return setLine(lineId, () => quantity);
    },

    /** Changes a line's quantity by `delta` from what it is when the change's turn comes. */
    changeQuantity(lineId: string, delta: number): Promise<CartOutcome> {
      if (!Number.isInteger(delta) || delta === 0) return Promise.resolve(INVALID);
      return setLine(lineId, () => {
        const line = lineOf(state.cart, lineId);
        return line ? line.quantity + delta : null;
      });
    },

    remove(lineId: string): Promise<CartOutcome> {
      return setLine(lineId, () => 0);
    },

    /** Replaces the cart's discount codes with `codes` (none removes them all). */
    setDiscountCodes(codes: string[]): Promise<CartOutcome> {
      const wanted = codesOf(codes);
      if (!wanted) return Promise.resolve(INVALID);
      return discounts(() => wanted);
    },

    /** Adds a discount code to those the cart has when the change's turn comes. */
    applyDiscountCode(code: string): Promise<CartOutcome> {
      const c = typeof code === 'string' ? code.trim() : '';
      if (!c || c.length > MAX_CODE) return Promise.resolve(INVALID);
      return discounts((now) => codesOf([...now.filter((d) => d.toLowerCase() !== c.toLowerCase()), c]));
    },

    /** Takes a discount code off, from those the cart has when the change's turn comes. */
    removeDiscountCode(code: string): Promise<CartOutcome> {
      if (typeof code !== 'string' || !code) return Promise.resolve(INVALID);
      return discounts((now) => now.filter((d) => d !== code));
    },

    /** Sets the buyer's country, for prices and checkout in it. Never their email or phone: those are checkout's. */
    setBuyerIdentity(identity: { countryCode?: string }): Promise<CartOutcome> {
      const command = parseCartCommand({ type: 'buyer', buyerIdentity: identity });
      if (!command) return Promise.resolve(INVALID);
      if (state.checkingOut) return Promise.resolve(CHECKING_OUT);
      return queue(async () => {
        if (!state.cart) return failed('invalid');
        return send(
          command,
          { kind: 'updated' },
          (cart) => identity.countryCode === undefined || cart?.countryCode === identity.countryCode,
          true
        );
      });
    },

    /**
     * Moves the cart to the market of `countryCode` (Shopify's cartBuyerIdentityUpdate) once every change before it has
     * its answer, and tells the buyer what that did to it: the currency it is priced in now, and the lines that cannot be
     * bought there or whose price changed (market.ts, marketCartChanges). `moved` runs in the same turn once the cart is
     * in that country, or there is no cart to move (none yet, or it expired): where the buyer's new market is kept, so a
     * change queued after this one is made in it. A cart Shopify does not move keeps its country, and `moved` never runs.
     * `still`, asked once the turn has come, says whether the move is still wanted: one queued for a market the buyer has
     * since left (in another tab, say) is dropped, sending nothing and running no `moved`.
     */
    changeCountry(countryCode: string, moved?: () => void, still?: () => boolean): Promise<CartOutcome> {
      const command = parseCartCommand({ type: 'buyer', buyerIdentity: { countryCode } });
      if (!command) return Promise.resolve(INVALID);
      if (state.checkingOut) return Promise.resolve(CHECKING_OUT);
      return queue(async () => {
        // A move no longer wanted is dropped before anything is read or said of it.
        if (still && !still()) return { ok: true, warnings: [] };
        // A cart that could not be read may be one to move: it is read first, and nothing is kept while it cannot be.
        if ((!state.ready || state.stale) && !(await reread())) return still && !still() ? { ok: true, warnings: [] } : failed('failed');
        if (still && !still()) return { ok: true, warnings: [] };
        const before = state.cart;
        if (!before || before.countryCode === countryCode) {
          moved?.();
          return { ok: true, warnings: [] };
        }
        const outcome = await send(command, { kind: 'updated' }, (cart) => cart?.countryCode === countryCode, true);
        // A cart that went meanwhile has nothing left to move: the next add makes one in the new market.
        if (!outcome.ok && outcome.reason === 'expired') {
          moved?.();
          return { ok: true, warnings: [] };
        }
        if (!outcome.ok) return outcome;
        // An answer that leaves the cart in its country did not move it, whatever else it says.
        if (state.cart?.countryCode !== countryCode) return failed('failed');
        moved?.();
        const { zeroed, ...changes } = marketCartChanges(before, state.cart);
        set({
          notice: { kind: 'market', ...changes, messages: outcome.warnings },
          unsold: { ...state.unsold, ...Object.fromEntries(zeroed.map((id) => [id, countryCode])) }
        });
        return outcome;
      });
    },

    /**
     * Sends the buyer to Shopify's checkout, once every change before it has its answer: the cart and its checkout
     * address are read afresh, and only an address on the store itself is followed (checkoutDestination). No change is
     * taken from then on, so none can be left behind. A demo store's checkout and the editor's preview say so instead.
     */
    checkout(): Promise<CartOutcome> {
      if (state.checkingOut) return Promise.resolve(INVALID);
      if (opts.checkout !== 'live') {
        set({ notice: { kind: opts.checkout === 'demo' ? 'demo-checkout' : 'preview-checkout' } });
        return Promise.resolve({ ok: false, reason: opts.checkout, messages: [] });
      }
      set({ checkingOut: true });
      const attempt = ++handoffs;
      // A later checkout (after Back) is never given back by what this one leaves behind.
      const giveBack = () => {
        if (attempt === handoffs && state.checkingOut) set({ checkingOut: false });
      };
      const handoff = queue(async () => {
        let r: CartResponse;
        try {
          r = await opts.run({ type: 'checkout' });
        } catch {
          giveBack();
          return failed('failed', 'checkout-failed');
        }
        take(r, null);
        if (r.expired) {
          giveBack();
          return { ok: false, reason: 'expired', messages: [] };
        }
        if (!r.cart || !buyable(r.cart) || !r.cart.complete || !r.checkoutUrl || !opts.navigate) {
          giveBack();
          return failed('failed', r.cart && !r.cart.complete ? 'incomplete' : 'checkout-failed');
        }
        // The page stays held (checkingOut) while the browser leaves it, and is given back if it is still here after
        // the hold: a page the browser left never sees that (Back from checkout resumes it).
        try {
          opts.navigate(r.checkoutUrl);
        } catch {
          giveBack();
          return failed('failed', 'checkout-failed');
        }
        if (disposed) return { ok: true, warnings: [] };
        unhold();
        hold = setTimeout(() => {
          hold = null;
          if (attempt === handoffs && state.checkingOut) set({ checkingOut: false });
        }, opts.checkoutHold ?? 30_000);
        return { ok: true, warnings: [] };
      });
      // However its turn ended short of the browser leaving (its own failures, a fresh reading refused before it, a
      // turn that threw), the cart is given back.
      return handoff.then(
        (outcome) => {
          if (!outcome.ok && attempt === handoffs && state.checkingOut) set({ checkingOut: false });
          return outcome;
        },
        () => {
          if (attempt === handoffs) set({ checkingOut: false });
          return failed('failed', 'checkout-failed');
        }
      );
    },

    /** The page is shown again (Back from checkout): it lets the buyer change the cart again, and reads it afresh. */
    resume(): Promise<CartOutcome> {
      unhold();
      handoffs++;
      if (state.checkingOut) set({ checkingOut: false });
      return refresh();
    },

    /** Whether checkout can be asked for now: a whole cart with something to buy, nothing waiting, not on the way already. */
    canCheckout(s: CartState = state): boolean {
      return s.ready && !s.stale && s.pending === 0 && !s.checkingOut && buyable(s.cart) && !!s.cart && s.cart.complete;
    },

    /** Stops telling anyone of new states. */
    dispose() {
      disposed = true;
      unhold();
      listeners.clear();
    }
  };
}

export type CartController = ReturnType<typeof cartController>;
