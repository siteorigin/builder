/**
 * The buyer's cart (#3221), offline: the cart service against an in-memory store that can hold an answer back, lose it
 * after making the change, or forget a cart, and against the frozen Mock.shop fixtures through the real client; and
 * the controller that queues the buyer's changes, so rapid presses, a change whose answer never came, an expired cart
 * and checkout all come out as Shopify has the cart.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  cartController,
  cartService,
  cartView,
  checkoutDestination,
  isUnconfirmed,
  parseCartCommand,
  type CartCommand,
  type CartIdStore,
  type CartResponse,
  type CartRunner,
  type CartState
} from '@shared/shopify/cart';
import { createStorefrontClient, type StorefrontClient } from '@shared/shopify/client';
import type { ShopifyConnection } from '@shared/shopify/connection';
import { operationName, type Cart, type CartInput, type CartLine, type CartMutationResult } from '@shared/shopify/operations';
import { StorefrontError } from '@shared/shopify/transport';
import cartCreate from './fixtures/shopify/cart.create.json';
import cartGet from './fixtures/shopify/cart.get.json';
import cartLinesAddUserErrors from './fixtures/shopify/cart.lines-add.user-errors.json';
import cartCheckoutUrl from './fixtures/shopify/cart.checkout-url.json';
import cartNotFound from './fixtures/shopify/cart.not-found.json';

const LIVE: ShopifyConnection = {
  connectionId: 'store',
  provider: 'shopify',
  mode: 'live',
  shopDomain: 'riverside-studio.myshopify.com',
  apiVersion: '2026-10'
};
const MOCK: ShopifyConnection = {
  connectionId: 'demo',
  provider: 'shopify',
  mode: 'mock',
  shopDomain: 'candles.mock.shop',
  apiVersion: '2026-10'
};
const SECRET = 'fixturekey0001';

const A = 'gid://shopify/ProductVariant/1001';
const B = 'gid://shopify/ProductVariant/1002';
const C = 'gid://shopify/ProductVariant/1003';
const PRICES: Record<string, string> = { [A]: '25.0', [B]: '10.5', [C]: '3.25' };

/** A store's ID, kept in memory as a browser's storage or a cookie would keep it. */
function memoryIds(initial: string | null = null): CartIdStore & { value: string | null } {
  const ids = {
    value: initial,
    get: () => ids.value,
    set: (id: string) => void (ids.value = id),
    clear: () => void (ids.value = null)
  };
  return ids;
}

type Fault = { kind: 'timeout' | 'network' | 'throttled'; commit: boolean };
/**
 * A country's market in the store: the currency it is priced in, the prices that differ from PRICES, what is not sold
 * there, and what it has none of, which Shopify keeps in a cart at quantity 0 with a warning (#3556).
 */
type Market = { currency: string; prices?: Record<string, string>; unavailable?: string[]; soldOut?: string[]; soldOutCode?: string };

/**
 * A Shopify store in memory, with what a test needs to break: a request can wait for `release()`, fail before or after
 * making its change (`fault`), and a cart can be forgotten (expired or checked out). Totals are worked out exactly,
 * in cents, as Shopify would.
 */
function memoryShop(
  opts: {
    checkoutUrl?: string;
    primaryDomain?: string | null;
    discounts?: string[];
    quiet?: boolean;
    markets?: Record<string, Market>;
  } = {}
) {
  type Line = { id: string; merchandiseId: string; quantity: number };
  const carts = new Map<string, { lines: Line[]; codes: string[]; country: string | null; rev: number }>();
  let made = 0;
  let lineIds = 0;
  const calls: string[] = [];
  const faults: Array<{ op: string } & Fault> = [];
  let held: Array<() => void> | null = null;
  const failPage = { after: null as string | null };
  const betweenPages = { after: null as string | null, change: () => {} };

  const created: CartInput[] = [];
  /** A cart's market: its country's currency, prices and what is not sold there; US dollars at PRICES otherwise. */
  const marketOf = (country: string | null): Market => (country && opts.markets?.[country]) || { currency: 'USD' };
  const money = (cents: number, country: string | null = null) => ({
    amount: (cents / 100).toFixed(2),
    currencyCode: marketOf(country).currency
  });
  const cents = (id: string, country: string | null = null) =>
    Math.round(Number(marketOf(country).prices?.[id] ?? PRICES[id] ?? '1') * 100);

  function view(id: string, after?: string | null): Cart | null {
    const c = carts.get(id);
    if (!c) return null;
    const start = after ? Number(after.slice('cursor-'.length)) : 0;
    const page = c.lines.slice(start, start + 50);
    const at = c.country;
    const total = c.lines.reduce((n, l) => n + cents(l.merchandiseId, at) * l.quantity, 0);
    const off = c.codes.some((code) => (opts.discounts ?? ['SAVE10']).includes(code)) ? Math.round(total / 10) : 0;
    const lines: CartLine[] = page.map((l) => ({
      id: l.id,
      quantity: l.quantity,
      merchandise: {
        id: l.merchandiseId,
        title: `Variant ${l.merchandiseId.slice(-4)}`,
        availableForSale: !marketOf(at).unavailable?.includes(l.merchandiseId),
        selectedOptions: [{ name: 'Size', value: l.merchandiseId.slice(-1) }],
        price: money(cents(l.merchandiseId, at), at),
        image: null,
        product: { id: 'gid://shopify/Product/9', handle: 'candle', title: 'Candle' }
      },
      cost: {
        totalAmount: money(cents(l.merchandiseId, at) * l.quantity, at),
        subtotalAmount: money(cents(l.merchandiseId, at) * l.quantity, at),
        amountPerQuantity: money(cents(l.merchandiseId, at), at),
        compareAtAmountPerQuantity: null
      }
    }));
    return {
      id,
      checkoutUrl: 'https://riverside-studio.myshopify.com/cart/c/x',
      updatedAt: `2026-12-02T00:00:00.${String(c.rev).padStart(3, '0')}Z`,
      totalQuantity: c.lines.reduce((n, l) => n + l.quantity, 0),
      cost: {
        subtotalAmount: money(total, at),
        totalAmount: money(total - off, at),
        subtotalAmountEstimated: false,
        totalAmountEstimated: false
      },
      discountCodes: c.codes.map((code) => ({ code, applicable: (opts.discounts ?? ['SAVE10']).includes(code) })),
      buyerIdentity: { countryCode: c.country },
      lines: { nodes: lines, pageInfo: { hasNextPage: start + 50 < c.lines.length, endCursor: `cursor-${start + page.length}` } }
    };
  }

  /** One request: it waits while requests are held, then fails or answers as the test set it up to. */
  async function request<T>(op: string, change: () => T): Promise<T> {
    calls.push(op);
    if (held) await new Promise<void>((r) => held!.push(r));
    const i = faults.findIndex((f) => f.op === op);
    const fault = i >= 0 ? faults.splice(i, 1)[0] : null;
    if (fault?.kind === 'throttled') throw new StorefrontError('throttled', op, `Shopify ${op}: throttled.`);
    const out = !fault || fault.commit ? change() : (undefined as T);
    if (fault) throw new StorefrontError(fault.kind, op, `Shopify ${op}: no answer.`);
    return out;
  }

  const missing = (): CartMutationResult => ({
    cart: null,
    userErrors: [{ code: 'INVALID', field: ['cartId'], message: 'The specified cart does not exist.' }],
    warnings: []
  });
  /** A cart's lines it has none of in its market, set to none, each with Shopify's warning, as every answer to a change repeats it. */
  function soldOut(id: string): CartMutationResult['warnings'] {
    const c = carts.get(id);
    if (!c) return [];
    const none = c.lines.filter((l) => marketOf(c.country).soldOut?.includes(l.merchandiseId));
    for (const l of none) l.quantity = 0;
    return none.map((l) => ({
      code: marketOf(c.country).soldOutCode ?? 'MERCHANDISE_OUT_OF_STOCK',
      message: `The product 'Candle - Variant ${l.merchandiseId.slice(-4)}' is already sold out.`,
      target: l.id
    }));
  }
  const result = (id: string, userErrors: CartMutationResult['userErrors'] = []): CartMutationResult => {
    const warnings = soldOut(id);
    return { cart: view(id), userErrors, warnings };
  };

  const client: StorefrontClient = {
    getCart: (id, o = {}) =>
      request('getCart', () => {
        if (o.linesAfter && o.linesAfter === failPage.after) throw new StorefrontError('server', 'GetCart', 'Shopify GetCart: server.');
        if (o.linesAfter && o.linesAfter === betweenPages.after) betweenPages.change();
        return view(id, o.linesAfter);
      }),
    createCart: (input = {}) =>
      request('createCart', () => {
        const id = `gid://shopify/Cart/c${++made}?key=secret${made}`;
        created.push(input);
        carts.set(id, { lines: [], codes: [], country: input.buyerIdentity?.countryCode ?? null, rev: 0 });
        for (const l of input.lines ?? [])
          carts.get(id)!.lines.push({
            id: `gid://shopify/CartLine/${++lineIds}?cart=c${made}`,
            merchandiseId: l.merchandiseId,
            quantity: l.quantity ?? 1
          });
        return result(id);
      }),
    addLines: (id, lines) =>
      request('addLines', () => {
        const c = carts.get(id);
        if (!c) return missing();
        if (lines.some((l) => !PRICES[l.merchandiseId]))
          return result(id, [
            { code: 'INVALID_MERCHANDISE_LINE', field: ['lines', '0', 'merchandiseId'], message: 'The merchandise does not exist.' }
          ]);
        c.rev++;
        for (const l of lines) {
          const same = c.lines.find((x) => x.merchandiseId === l.merchandiseId);
          if (same) same.quantity += l.quantity ?? 1;
          else
            c.lines.push({ id: `gid://shopify/CartLine/${++lineIds}?cart=x`, merchandiseId: l.merchandiseId, quantity: l.quantity ?? 1 });
        }
        return result(id);
      }),
    updateLines: (id, lines) =>
      request('updateLines', () => {
        const c = carts.get(id);
        if (!c) return missing();
        c.rev++;
        for (const l of lines) {
          const line = c.lines.find((x) => x.id === l.id);
          if (!line) return result(id, [{ code: 'INVALID', field: ['lines', '0', 'id'], message: 'The line does not exist.' }]);
          if (l.quantity === 0) c.lines = c.lines.filter((x) => x !== line);
          else line.quantity = l.quantity!;
        }
        return result(id);
      }),
    removeLines: (id, lineIdsToGo) =>
      request('removeLines', () => {
        const c = carts.get(id);
        if (!c) return missing();
        c.rev++;
        c.lines = c.lines.filter((x) => !lineIdsToGo.includes(x.id));
        return result(id);
      }),
    applyDiscounts: (id, codes) =>
      request('applyDiscounts', () => {
        const c = carts.get(id);
        if (!c) return missing();
        c.rev++;
        c.codes = [...codes];
        const r = result(id);
        if (opts.quiet) return r;
        return {
          ...r,
          warnings: codes
            .filter((code) => !(opts.discounts ?? ['SAVE10']).includes(code))
            .map(() => ({ code: 'DISCOUNT_NOT_FOUND', message: 'Enter a valid discount code', target: id }))
        };
      }),
    setBuyerIdentity: (id, identity) =>
      request('setBuyerIdentity', () => {
        const c = carts.get(id);
        if (!c) return missing();
        if (identity.countryCode && opts.markets && !opts.markets[identity.countryCode])
          return result(id, [
            { code: 'INVALID', field: ['buyerIdentity', 'countryCode'], message: 'The store does not sell to that country.' }
          ]);
        c.rev++;
        c.country = identity.countryCode ?? null;
        return result(id);
      }),
    getCheckout: (id) =>
      request('getCheckout', () =>
        carts.has(id)
          ? {
              url: opts.checkoutUrl ?? 'https://riverside-studio.myshopify.com/cart/c/abc?key=k',
              primaryDomain: opts.primaryDomain === undefined ? 'shop.riverside.example' : opts.primaryDomain
            }
          : null
      ),
    listProducts: () => Promise.reject(new Error('not here')),
    getProduct: () => Promise.reject(new Error('not here')),
    getProductVariant: () => Promise.reject(new Error('not here')),
    getProductPurchase: () => Promise.reject(new Error('not here')),
    getProductsById: () => Promise.reject(new Error('not here')),
    getCollectionsById: () => Promise.reject(new Error('not here')),
    listCollections: () => Promise.reject(new Error('not here')),
    getCollection: () => Promise.reject(new Error('not here')),
    search: () => Promise.reject(new Error('not here')),
    predictiveSearch: () => Promise.reject(new Error('not here')),
    getLocalization: () => Promise.reject(new Error('not here'))
  };

  return {
    client,
    calls,
    carts,
    /** What each new cart was made with. */
    created,
    /** The next request of `op` fails as `fault` says: after making its change when `commit`. */
    fault: (op: string, fault: Fault) => void faults.push({ op, ...fault }),
    /** Requests wait until released. */
    hold: () => void (held = []),
    release: () => {
      const waiting = held ?? [];
      held = null;
      waiting.forEach((r) => r());
    },
    /** The cart is gone: expired, or checked out. */
    forget: (id: string) => void carts.delete(id),
    failPageAfter: (cursor: string | null) => void (failPage.after = cursor),
    /** Runs `change` just before the page after `cursor` is read: the cart changing while its pages are read. */
    changeBetweenPages: (cursor: string, change: () => void) => Object.assign(betweenPages, { after: cursor, change }),
    addMany: (id: string, n: number) => {
      carts.get(id)!.rev++;
      for (let i = 0; i < n; i++) carts.get(id)!.lines.push({ id: `gid://shopify/CartLine/m${i}`, merchandiseId: C, quantity: 1 });
    }
  };
}

/** A controller over the in-memory store, as a static website runs it, with every state it went through. */
function setup(
  opts: Parameters<typeof memoryShop>[0] & {
    ids?: string | null;
    checkout?: 'live' | 'demo' | 'preview';
    siteHost?: string;
    country?: () => string | null;
  } = {}
) {
  const shop = memoryShop(opts);
  const ids = memoryIds(opts.ids ?? null);
  // As the website runs it: a service for each command, in the buyer's country when it is sent.
  const run: CartRunner = (command, signal) =>
    cartService(shop.client, ids, { connection: LIVE, siteHost: opts.siteHost, country: opts.country?.() })(command, signal);
  const navigate = vi.fn();
  const cart = cartController({ run, checkout: opts.checkout ?? 'live', navigate });
  const states: CartState[] = [];
  cart.subscribe((s) => states.push(s));
  return { shop, ids, cart, navigate, states, run };
}

const quantities = (s: CartState) => Object.fromEntries((s.cart?.lines ?? []).map((l) => [l.merchandiseId, l.quantity]));

describe('the controller, one change at a time', () => {
  it('makes one cart for two first adds pressed together, and adds the second to it', async () => {
    const { shop, cart, ids } = setup();
    shop.hold();
    const first = cart.add(A);
    const second = cart.add(B, 2);
    expect(cart.state.pending).toBe(2);
    shop.release();
    expect(await first).toEqual({ ok: true, warnings: [] });
    expect(await second).toEqual({ ok: true, warnings: [] });
    expect(shop.calls).toEqual(['createCart', 'addLines']);
    expect(shop.carts.size).toBe(1);
    expect(quantities(cart.state)).toEqual({ [A]: 1, [B]: 2 });
    expect(cart.state.cart!.totalQuantity).toBe(3);
    // Shopify's totals, exactly: 25.00 + 2 × 10.50.
    expect(cart.state.cart!.total).toEqual({ amount: '46.00', currencyCode: 'USD' });
    expect(cart.state.pending).toBe(0);
    expect(ids.value).toMatch(/^gid:\/\/shopify\/Cart\/c1\?key=secret1$/);
  });

  it('works out each + from the quantity the press before it left', async () => {
    const { shop, cart } = setup();
    await cart.add(A);
    const line = cart.state.cart!.lines[0].id;
    shop.hold();
    const presses = [
      cart.changeQuantity(line, 1),
      cart.changeQuantity(line, 1),
      cart.changeQuantity(line, -1),
      cart.changeQuantity(line, 1)
    ];
    shop.release();
    for (const p of presses) expect((await p).ok).toBe(true);
    expect(quantities(cart.state)).toEqual({ [A]: 3 });
    expect(shop.calls.filter((c) => c === 'updateLines')).toHaveLength(4);
  });

  it('runs a mix of adds, quantity changes and removals in the order they were asked for, and ends as Shopify has the cart', async () => {
    const { shop, cart, states } = setup();
    await cart.add(A);
    const a = cart.state.cart!.lines[0].id;
    shop.hold();
    const all = [cart.add(B), cart.setQuantity(a, 4), cart.add(C, 3), cart.remove(a), cart.add(A, 2)];
    expect(cart.canCheckout()).toBe(false);
    shop.release();
    await Promise.all(all);
    expect(quantities(cart.state)).toEqual({ [B]: 1, [C]: 3, [A]: 2 });
    const kept = [...shop.carts.values()][0];
    expect(cart.state.cart!.totalQuantity).toBe(kept.lines.reduce((n, l) => n + l.quantity, 0));
    expect(cart.state.cart!.total.amount).toBe('70.25');
    // Checkout was held while changes waited, and is offered once they all have their answers.
    expect(states.some((s) => s.pending > 0 && !cart.canCheckout(s))).toBe(true);
    expect(cart.canCheckout()).toBe(true);
  });

  it('shows what Shopify refused, keeps the cart it has, and goes on with the next change', async () => {
    const { cart } = setup();
    await cart.add(A);
    const refused = cart.add('gid://shopify/ProductVariant/404');
    const next = cart.add(B);
    expect(await refused).toEqual({ ok: false, reason: 'refused', messages: ['The merchandise does not exist.'] });
    expect(await next).toEqual({ ok: true, warnings: [] });
    expect(quantities(cart.state)).toEqual({ [A]: 1, [B]: 1 });
  });

  it('refuses what is not a change before sending anything', async () => {
    const { shop, cart } = setup();
    expect(await cart.add('gid://shopify/Product/1')).toMatchObject({ ok: false, reason: 'invalid' });
    expect(await cart.add(A, 0)).toMatchObject({ ok: false, reason: 'invalid' });
    expect(await cart.add(A, 1.5)).toMatchObject({ ok: false, reason: 'invalid' });
    expect(await cart.setQuantity('gid://shopify/CartLine/1', -1)).toMatchObject({ ok: false, reason: 'invalid' });
    expect(await cart.changeQuantity('gid://shopify/CartLine/1', 1)).toMatchObject({ ok: false, reason: 'invalid' });
    expect(shop.calls).toEqual([]);
  });
});

describe('a change whose answer never came', () => {
  it('reads the cart again, and counts an add the reading shows made, without sending it twice', async () => {
    const { shop, cart } = setup();
    await cart.add(A);
    shop.fault('addLines', { kind: 'timeout', commit: true });
    expect(await cart.add(A, 2)).toEqual({ ok: true, warnings: [] });
    expect(shop.calls.filter((c) => c === 'addLines')).toHaveLength(1);
    expect(quantities(cart.state)).toEqual({ [A]: 3 });
  });

  it('never sends an add again when the reading does not show it: the buyer is told it is unconfirmed', async () => {
    const { shop, cart } = setup();
    await cart.add(A);
    shop.fault('addLines', { kind: 'network', commit: false });
    const checkout = vi.fn();
    expect(await cart.add(B)).toEqual({ ok: false, reason: 'unconfirmed', messages: [] });
    expect(shop.calls.filter((c) => c === 'addLines')).toHaveLength(1);
    // The cart was read again to look for it.
    expect(shop.calls.slice(-2)).toEqual(['addLines', 'getCart']);
    expect(cart.state.notice).toEqual({ kind: 'unconfirmed' });
    expect(quantities(cart.state)).toEqual({ [A]: 1 });
    expect(checkout).not.toHaveBeenCalled();
  });

  it('cannot tell a first add that was lost, so asks the buyer again rather than making a second cart', async () => {
    const { shop, cart, ids } = setup();
    shop.fault('createCart', { kind: 'timeout', commit: true });
    expect(await cart.add(A)).toEqual({ ok: false, reason: 'unconfirmed', messages: [] });
    expect(shop.calls.filter((c) => c === 'createCart')).toHaveLength(1);
    expect(ids.value).toBeNull();
    // Shopify made it, but its ID never came: there is nothing to find it by.
    expect(shop.carts.size).toBe(1);
  });

  it('sends a quantity again once, when the reading shows it was not set: setting it twice cannot add twice', async () => {
    const { shop, cart } = setup();
    await cart.add(A);
    const line = cart.state.cart!.lines[0].id;
    shop.fault('updateLines', { kind: 'timeout', commit: false });
    expect(await cart.setQuantity(line, 5)).toEqual({ ok: true, warnings: [] });
    expect(shop.calls.filter((c) => c === 'updateLines')).toHaveLength(2);
    expect(quantities(cart.state)).toEqual({ [A]: 5 });
    // Once only: a second answer that never comes leaves it unconfirmed.
    shop.fault('updateLines', { kind: 'timeout', commit: false });
    shop.fault('updateLines', { kind: 'timeout', commit: false });
    expect(await cart.setQuantity(line, 7)).toEqual({ ok: false, reason: 'unconfirmed', messages: [] });
    expect(shop.calls.filter((c) => c === 'updateLines')).toHaveLength(4);
    expect(quantities(cart.state)).toEqual({ [A]: 5 });
  });

  it('does not count a change Shopify turned away for being too many as unconfirmed', async () => {
    const { shop, cart } = setup();
    await cart.add(A);
    shop.fault('addLines', { kind: 'throttled', commit: false });
    expect(await cart.add(A)).toEqual({ ok: false, reason: 'failed', messages: [] });
    expect(cart.state.notice).toEqual({ kind: 'failed' });
    expect(shop.calls.filter((c) => c === 'getCart')).toHaveLength(0);
  });

  it('classes failures that may have reached Shopify', () => {
    for (const kind of ['timeout', 'network', 'server', 'invalid-response'] as const)
      expect(isUnconfirmed(new StorefrontError(kind, 'X', 'x')), kind).toBe(true);
    for (const kind of [
      'throttled',
      'unauthorized',
      'graphql',
      'aborted',
      'http',
      'security-rejection',
      'shop-unavailable',
      'not-found'
    ] as const)
      expect(isUnconfirmed(new StorefrontError(kind, 'X', 'x')), kind).toBe(false);
    expect(isUnconfirmed(new Error('x'))).toBe(false);
  });
});

describe('a cart that expired or was checked out', () => {
  it('is forgotten when the page starts, with a notice, and the next add starts a new cart', async () => {
    const { shop, cart, ids } = setup({ ids: 'gid://shopify/Cart/gone?key=old' });
    await cart.restore();
    expect(ids.value).toBeNull();
    expect(cart.state).toMatchObject({ ready: true, cart: null, notice: { kind: 'expired' } });
    expect(await cart.add(A)).toEqual({ ok: true, warnings: [] });
    expect(shop.calls).toEqual(['getCart', 'createCart']);
    expect(ids.value).toMatch(/Cart\/c1/);
  });

  it('starts a new cart with the variant an add was for, when the cart went while the buyer shopped', async () => {
    const { shop, cart, ids } = setup();
    await cart.add(A);
    const old = ids.value!;
    const line = cart.state.cart!.lines[0].id;
    shop.forget(old);
    shop.hold();
    const added = cart.add(B, 2);
    // A change queued for a line of the old cart is never applied to the new one.
    const stale = cart.changeQuantity(line, 1);
    shop.release();
    expect(await added).toEqual({ ok: true, warnings: [] });
    expect(await stale).toEqual({ ok: false, reason: 'invalid', messages: [] });
    expect(cart.state.notice).toEqual({ kind: 'expired' });
    expect(ids.value).not.toBe(old);
    expect(quantities(cart.state)).toEqual({ [B]: 2 });
    expect(shop.calls.filter((c) => c === 'updateLines')).toHaveLength(0);
  });

  it('empties the cart shown, with a notice, when a quantity change finds the cart gone', async () => {
    const { shop, cart, ids } = setup();
    await cart.add(A);
    const line = cart.state.cart!.lines[0].id;
    shop.forget(ids.value!);
    expect(await cart.setQuantity(line, 2)).toEqual({ ok: false, reason: 'expired', messages: [] });
    expect(cart.state).toMatchObject({ cart: null, notice: { kind: 'expired' } });
    expect(ids.value).toBeNull();
  });
});

describe('discount codes', () => {
  it('says which codes applied and which did not, from what Shopify answered, never assuming', async () => {
    const { cart } = setup({ discounts: ['SAVE10'] });
    expect((await cart.setDiscountCodes(['SAVE10'])).ok).toBe(false);
    await cart.add(A, 4);
    expect(await cart.setDiscountCodes([' SAVE10 '])).toEqual({ ok: true, warnings: [] });
    expect(cart.state.notice).toEqual({ kind: 'discount-applied', codes: ['SAVE10'] });
    expect(cart.state.cart!.total.amount).toBe('90.00');
    // Shopify's own words for a code it did not take say more than the cart's: they are what the buyer is told.
    expect(await cart.setDiscountCodes(['NOPE'])).toEqual({ ok: false, reason: 'refused', messages: ['Enter a valid discount code'] });
    expect(cart.state.notice).toEqual({ kind: 'warning', messages: ['Enter a valid discount code'] });
    expect(cart.state.cart!.discountCodes).toEqual([{ code: 'NOPE', applicable: false }]);
    expect(cart.state.cart!.total.amount).toBe('100.00');
    expect((await cart.setDiscountCodes([])).ok).toBe(true);
    expect(cart.state.cart!.discountCodes).toEqual([]);
  });

  it('names a code Shopify lists as not applicable when it says nothing more', async () => {
    const { cart } = setup({ discounts: ['SAVE10'], quiet: true });
    await cart.add(A);
    expect(await cart.setDiscountCodes(['SAVE10', 'NOPE'])).toEqual({ ok: false, reason: 'refused', messages: [] });
    expect(cart.state.notice).toEqual({ kind: 'discount-refused', codes: ['NOPE'] });
  });

  it('adds and takes off each code from the codes the cart has when its turn comes, so quick changes keep each other', async () => {
    const { shop, cart } = setup({ discounts: ['SAVE10', 'VIP'], quiet: true });
    await cart.add(A);
    expect((await cart.applyDiscountCode('SAVE10')).ok).toBe(true);
    shop.hold();
    const off = cart.removeDiscountCode('SAVE10');
    const on = cart.applyDiscountCode(' VIP ');
    shop.release();
    expect((await off).ok).toBe(true);
    expect(await on).toEqual({ ok: true, warnings: [] });
    expect(cart.state.cart!.discountCodes).toEqual([{ code: 'VIP', applicable: true }]);
    expect(cart.state.notice).toEqual({ kind: 'discount-applied', codes: ['VIP'] });
    expect(await cart.applyDiscountCode('')).toMatchObject({ ok: false, reason: 'invalid' });
  });
});

describe('a cart of many lines', () => {
  it('reads every page of lines, so the list is the whole cart', async () => {
    const { shop, cart, ids } = setup();
    await cart.add(A);
    shop.addMany(ids.value!, 119);
    await cart.refresh();
    expect(cart.state.cart!.lines).toHaveLength(120);
    expect(cart.state.cart!.complete).toBe(true);
    expect(new Set(cart.state.cart!.lines.map((l) => l.id)).size).toBe(120);
    // A change to a line past the first page is read back with every page too.
    const last = cart.state.cart!.lines[119];
    await cart.setQuantity(last.id, 2);
    expect(cart.state.cart!.lines).toHaveLength(120);
    expect(cart.state.cart!.lines[119].quantity).toBe(2);
    expect(cart.state.cart!.totalQuantity).toBe(121);
  });

  it('marks the list incomplete when the cart changes while its pages are read', async () => {
    const { shop, cart, ids } = setup();
    await cart.add(A);
    shop.addMany(ids.value!, 59);
    // Every line ID and cursor stays unique: only the cart's revision says the two pages are of different carts.
    shop.changeBetweenPages('cursor-50', () => {
      const c = shop.carts.get(ids.value!)!;
      c.lines[59].quantity = 4;
      c.rev++;
    });
    await cart.refresh();
    expect(cart.state.cart!.complete).toBe(false);
    expect(cart.state.notice).toEqual({ kind: 'incomplete' });
    expect(cart.canCheckout()).toBe(false);
  });

  it('marks the list incomplete, and holds checkout, when a page cannot be read', async () => {
    const { shop, cart, ids, navigate } = setup();
    await cart.add(A);
    shop.addMany(ids.value!, 79);
    shop.failPageAfter('cursor-50');
    await cart.refresh();
    expect(cart.state.cart!.lines).toHaveLength(50);
    expect(cart.state.cart!.complete).toBe(false);
    expect(cart.state.cart!.totalQuantity).toBe(80);
    expect(cart.state.notice).toEqual({ kind: 'incomplete' });
    expect(cart.canCheckout()).toBe(false);
    expect((await cart.checkout()).ok).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe('the buyer’s market (#3223)', () => {
  /** A store selling in the US (dollars), Canada (dollars of its own, with A dearer and B not sold) and Britain (US dollars, C dearer). */
  const MARKETS = {
    US: { currency: 'USD' },
    CA: { currency: 'CAD', prices: { [A]: '34.0' }, unavailable: [B] },
    GB: { currency: 'USD', prices: { [C]: '4.00' } },
    MX: { currency: 'USD' }
  };
  const name = (variant: string) => `Candle (Variant ${variant.slice(-4)})`;

  it('makes a new cart in the buyer’s country, and the next one after it expired', async () => {
    let country: string | null = 'CA';
    const { cart, shop } = setup({ markets: MARKETS, country: () => country });
    await cart.restore();
    await cart.add(A);
    expect(shop.created[0]).toEqual({ lines: [{ merchandiseId: A, quantity: 1 }], buyerIdentity: { countryCode: 'CA' } });
    expect(cart.state.cart).toMatchObject({ countryCode: 'CA', total: { amount: '34.00', currencyCode: 'CAD' } });
    shop.forget([...shop.carts.keys()][0]);
    country = 'GB';
    await cart.add(C);
    expect(shop.created[1].buyerIdentity).toEqual({ countryCode: 'GB' });
    // With no market chosen, Shopify chooses.
    country = null;
    shop.forget([...shop.carts.keys()][0]);
    await cart.add(C);
    expect(shop.created[2]).not.toHaveProperty('buyerIdentity');
  });

  it('moves the cart with cartBuyerIdentityUpdate once every change before it has its answer, then keeps the market, and says what the move did', async () => {
    const { cart, shop } = setup({ markets: MARKETS, country: () => 'US' });
    await cart.restore();
    shop.hold();
    const order: string[] = [];
    const adds = [cart.add(A), cart.add(B, 2)];
    const moved = cart.changeCountry('CA', () => order.push(`moved after ${shop.calls.join(',')}`));
    shop.release();
    await Promise.all(adds);
    // The move is sent, and held: the market is not kept until Shopify answers.
    shop.hold();
    await vi.waitFor(() => expect(shop.calls).toContain('setBuyerIdentity'));
    expect(order).toEqual([]);
    shop.release();
    expect(await moved).toEqual({ ok: true, warnings: [] });
    expect(shop.calls).toEqual(['createCart', 'addLines', 'setBuyerIdentity']);
    expect(order).toEqual(['moved after createCart,addLines,setBuyerIdentity']);
    expect(cart.state.cart).toMatchObject({ countryCode: 'CA', total: { currencyCode: 'CAD' } });
    // Prices in another currency are not "changed": the currency is said once, and B cannot be bought there.
    expect(cart.state.notice).toEqual({ kind: 'market', currency: 'CAD', unavailable: [name(B)], repriced: [], messages: [] });
  });

  it('names a line whose price changed in the same currency, and nothing for a move that changed nothing', async () => {
    const { cart } = setup({ markets: MARKETS, country: () => 'US' });
    await cart.restore();
    await cart.add(A);
    await cart.add(C);
    expect((await cart.changeCountry('GB')).ok).toBe(true);
    expect(cart.state.notice).toEqual({ kind: 'market', currency: null, unavailable: [], repriced: [name(C)], messages: [] });
    expect((await cart.changeCountry('US')).ok).toBe(true);
    // Mexico prices both in dollars, as the US does.
    expect((await cart.changeCountry('MX')).ok).toBe(true);
    expect(cart.state.cart?.countryCode).toBe('MX');
    expect(cart.state.notice).toEqual({ kind: 'market', currency: null, unavailable: [], repriced: [], messages: [] });
  });

  it('keeps a line Shopify can no longer sell in the new country at none apart, as not sold there, until it is gone or back, and says no stale warning of it (#3556)', async () => {
    const markets: Record<string, Market> = { US: { currency: 'USD' }, CA: { currency: 'CAD', soldOut: [A, B] } };
    const { cart, run } = setup({ markets, country: () => 'US' });
    await cart.restore();
    await cart.add(A);
    await cart.add(B);
    await cart.add(C);
    expect((await cart.changeCountry('CA')).ok).toBe(true);
    const [a, b] = [A, B].map((v) => cart.state.cart!.lines.find((l) => l.merchandiseId === v)!.id);
    expect(quantities(cart.state)).toEqual({ [A]: 0, [B]: 0, [C]: 1 });
    // The move names both lines as not sold there, in the site's words; Shopify's own sentences about them are not repeated.
    expect(cart.state.notice).toEqual({ kind: 'market', currency: 'CAD', unavailable: [name(A), name(B)], repriced: [], messages: [] });
    expect(cart.state.unsold).toEqual({ [a]: 'CA', [b]: 'CA' });
    expect(cart.canCheckout()).toBe(true);
    // The service keeps a warning's line, as the line's own ID, and never a cart's.
    expect((await run({ type: 'buyer', buyerIdentity: { countryCode: 'CA' } })).warnings).toEqual([
      { code: 'MERCHANDISE_OUT_OF_STOCK', message: "The product 'Candle - Variant 1001' is already sold out.", target: a },
      { code: 'MERCHANDISE_OUT_OF_STOCK', message: "The product 'Candle - Variant 1002' is already sold out.", target: b }
    ]);
    // Taking one out leaves the other as it was, and Shopify's warning about the other, repeated, is not said.
    expect((await cart.remove(a)).ok).toBe(true);
    expect(cart.state.notice).toEqual({ kind: 'removed' });
    expect(cart.state.unsold).toEqual({ [b]: 'CA' });
    await cart.refresh();
    expect(cart.state.unsold).toEqual({ [b]: 'CA' });
    // Adding more of it says why none went in, in Shopify's words; adding another line says nothing of it.
    expect(await cart.add(B)).toEqual({ ok: true, warnings: ["The product 'Candle - Variant 1002' is already sold out."] });
    expect(cart.state.notice).toEqual({ kind: 'warning', messages: ["The product 'Candle - Variant 1002' is already sold out."] });
    expect(await cart.add(C)).toEqual({ ok: true, warnings: [] });
    expect(cart.state.notice).toEqual({ kind: 'added' });
    // Once the store can sell it there again, + brings it back as a line to buy.
    markets.CA.soldOut = [];
    expect((await cart.changeQuantity(b, 1)).ok).toBe(true);
    expect(quantities(cart.state)).toEqual({ [B]: 1, [C]: 2 });
    expect(cart.state.notice).toEqual({ kind: 'updated' });
    expect(cart.state.unsold).toEqual({});
  });

  it('forgets a line as not sold in a country once another tab takes it out, and reads a line Shopify doesn’t sell where the buyer is as not sold there (#3556)', async () => {
    const markets: Record<string, Market> = { US: { currency: 'USD' }, CA: { currency: 'CAD', soldOut: [A] } };
    const { cart, run } = setup({ markets, country: () => 'US' });
    await cart.restore();
    await cart.add(A);
    await cart.add(C);
    await cart.changeCountry('CA');
    const a = cart.state.cart!.lines.find((l) => l.merchandiseId === A)!.id;
    await cart.refresh();
    expect(cart.state.unsold).toEqual({ [a]: 'CA' });
    // Another tab takes it out.
    await run({ type: 'remove', lineIds: [a] });
    await cart.refresh();
    expect(cart.state.unsold).toEqual({});
    // Shopify's warning that it doesn't sell B in Canada: B reads as not sold there, Shopify's words said for the add.
    markets.CA.soldOut = [B];
    markets.CA.soldOutCode = 'PRODUCT_UNAVAILABLE_IN_BUYER_LOCATION';
    expect(await cart.add(B)).toEqual({ ok: true, warnings: ["The product 'Candle - Variant 1002' is already sold out."] });
    const b = cart.state.cart!.lines.find((l) => l.merchandiseId === B)!.id;
    expect(cart.state.unsold).toEqual({ [b]: 'CA' });
  });

  it('never checks out a cart holding only lines at none, and keeps no line as not sold in a country the cart left (#3556)', async () => {
    const markets: Record<string, Market> = { US: { currency: 'USD' }, CA: { currency: 'CAD', soldOut: [A] } };
    const { cart, navigate } = setup({ markets, country: () => 'US' });
    await cart.restore();
    await cart.add(A);
    await cart.changeCountry('CA');
    const a = cart.state.cart!.lines[0].id;
    expect(cart.state.unsold).toEqual({ [a]: 'CA' });
    expect(cart.canCheckout()).toBe(false);
    expect((await cart.checkout()).ok).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
    // Sold out of it in the US too: the move back keeps it at none, now as sold out rather than not sold in Canada.
    markets.US.soldOut = [A];
    await cart.changeCountry('US');
    expect(quantities(cart.state)).toEqual({ [A]: 0 });
    expect(cart.state.unsold).toEqual({});
  });

  it('keeps nothing when Shopify answers without moving the cart', async () => {
    const { cart, shop } = setup({ markets: MARKETS, country: () => 'US' });
    await cart.restore();
    await cart.add(A);
    // An answer that says nothing went wrong, and leaves the cart where it was.
    const identity = shop.client.setBuyerIdentity;
    shop.client.setBuyerIdentity = (id, _wanted, opts) => identity(id, { countryCode: 'US' }, opts);
    const moved = vi.fn();
    expect((await cart.changeCountry('CA', moved)).ok).toBe(false);
    expect(moved).not.toHaveBeenCalled();
    expect(cart.state.cart?.countryCode).toBe('US');
  });

  it('drops a move the buyer has left behind by the time its turn comes, sending nothing', async () => {
    const { cart, shop } = setup({ markets: MARKETS, country: () => 'US' });
    await cart.restore();
    await cart.add(A);
    let wanted = 'CA';
    shop.hold();
    const behind = cart.add(C);
    const moved = vi.fn();
    const move = cart.changeCountry('CA', moved, () => wanted === 'CA');
    // Another tab chose Britain while the move waited.
    wanted = 'GB';
    shop.release();
    await behind;
    expect(await move).toEqual({ ok: true, warnings: [] });
    expect(moved).not.toHaveBeenCalled();
    expect(shop.calls).not.toContain('setBuyerIdentity');
    expect(cart.state.cart?.countryCode).toBe('US');
  });

  it('keeps the market as it was when Shopify will not move the cart, and says why', async () => {
    const { cart, shop } = setup({ markets: MARKETS, country: () => 'US' });
    await cart.restore();
    await cart.add(A);
    const moved = vi.fn();
    expect(await cart.changeCountry('FR', moved)).toEqual({
      ok: false,
      reason: 'refused',
      messages: ['The store does not sell to that country.']
    });
    expect(moved).not.toHaveBeenCalled();
    expect(cart.state.notice).toMatchObject({ messages: ['The store does not sell to that country.'] });
    expect(cart.state.cart?.countryCode).toBe('US');
    expect(shop.calls.filter((c) => c === 'setBuyerIdentity')).toHaveLength(1);
  });

  it('keeps the market at once, sending nothing, with no cart to move or one already there', async () => {
    const { cart, shop } = setup({ markets: MARKETS, country: () => 'CA' });
    await cart.restore();
    const moved = vi.fn();
    expect((await cart.changeCountry('GB', moved)).ok).toBe(true);
    expect(moved).toHaveBeenCalledTimes(1);
    await cart.add(A);
    expect((await cart.changeCountry('CA', moved)).ok).toBe(true);
    expect(moved).toHaveBeenCalledTimes(2);
    expect(shop.calls).not.toContain('setBuyerIdentity');
    expect(await cart.changeCountry('Canada', moved)).toEqual({ ok: false, reason: 'invalid', messages: [] });
  });

  it('counts a move whose answer never came when the reading shows it made, and sends it once more when it was not', async () => {
    const { cart, shop } = setup({ markets: MARKETS, country: () => 'US' });
    await cart.restore();
    await cart.add(A);
    shop.fault('setBuyerIdentity', { kind: 'timeout', commit: true });
    const moved = vi.fn();
    expect((await cart.changeCountry('CA', moved)).ok).toBe(true);
    expect(moved).toHaveBeenCalledTimes(1);
    expect(shop.calls.filter((c) => c === 'setBuyerIdentity')).toHaveLength(1);
    shop.fault('setBuyerIdentity', { kind: 'network', commit: false });
    expect((await cart.changeCountry('GB', moved)).ok).toBe(true);
    expect(moved).toHaveBeenCalledTimes(2);
    expect(shop.calls.filter((c) => c === 'setBuyerIdentity')).toHaveLength(3);
    expect(cart.state.cart?.countryCode).toBe('GB');
  });

  it('reads a cart it has not read yet before moving it, and keeps nothing while it cannot', async () => {
    const first = setup({ markets: MARKETS, country: () => 'US' });
    await first.cart.restore();
    await first.cart.add(A);
    // Another page of the website, whose cart has not been read: the cart it would move is Shopify's, not none.
    const run: CartRunner = (command, signal) =>
      cartService(first.shop.client, first.ids, { connection: LIVE, country: 'US' })(command, signal);
    const page = cartController({ run, checkout: 'live' });
    const moved = vi.fn();
    first.shop.calls.length = 0;
    expect((await page.changeCountry('CA', moved)).ok).toBe(true);
    expect(first.shop.calls).toEqual(['getCart', 'setBuyerIdentity']);
    expect(moved).toHaveBeenCalledTimes(1);
    const again = cartController({ run, checkout: 'live' });
    first.shop.fault('getCart', { kind: 'throttled', commit: false });
    expect((await again.changeCountry('GB', moved)).ok).toBe(false);
    expect(moved).toHaveBeenCalledTimes(1);
    expect([...first.shop.carts.values()][0].country).toBe('CA');
    // A move no longer wanted by its turn is dropped, not said to have failed, whether or not the cart can be read.
    const later = cartController({ run, checkout: 'live' });
    first.shop.fault('getCart', { kind: 'throttled', commit: false });
    first.shop.calls.length = 0;
    expect(await later.changeCountry('GB', moved, () => false)).toEqual({ ok: true, warnings: [] });
    expect(first.shop.calls).toEqual([]);
    expect(moved).toHaveBeenCalledTimes(1);
    // Wanted when its turn came, and left behind while the cart was read, which failed: dropped too.
    const last = cartController({ run, checkout: 'live' });
    let wanted = true;
    first.shop.hold();
    first.shop.fault('getCart', { kind: 'throttled', commit: false });
    const move = last.changeCountry('GB', moved, () => wanted);
    await vi.waitFor(() => expect(first.shop.calls).toContain('getCart'));
    wanted = false;
    first.shop.release();
    expect(await move).toEqual({ ok: true, warnings: [] });
    expect(first.shop.calls).not.toContain('setBuyerIdentity');
  });
});

describe('checkout', () => {
  it('sends the whole page to the checked address once every change before it has its answer', async () => {
    const { shop, cart, navigate } = setup();
    shop.hold();
    const added = cart.add(A);
    const out = cart.checkout();
    expect(cart.state.checkingOut).toBe(true);
    // A second press while it is on its way does nothing.
    expect(await cart.checkout()).toMatchObject({ ok: false, reason: 'invalid' });
    shop.release();
    await added;
    expect(await out).toEqual({ ok: true, warnings: [] });
    expect(shop.calls).toEqual(['createCart', 'getCheckout', 'getCart']);
    expect(navigate).toHaveBeenCalledExactlyOnceWith('https://riverside-studio.myshopify.com/cart/c/abc?key=k');
    expect(cart.state.checkingOut).toBe(true);
    // Back from checkout: the cart can be changed again, and is read afresh.
    await cart.resume();
    expect(cart.state.checkingOut).toBe(false);
    expect(shop.calls.at(-1)).toBe('getCart');
    expect(shop.calls).toHaveLength(4);
  });

  it('never follows an address that is not on the store', async () => {
    const { cart, navigate } = setup({ checkoutUrl: 'https://evil.example/cart/c/abc' });
    await cart.add(A);
    expect(await cart.checkout()).toEqual({ ok: false, reason: 'failed', messages: [] });
    expect(cart.state).toMatchObject({ checkingOut: false, notice: { kind: 'checkout-failed' } });
    expect(navigate).not.toHaveBeenCalled();
  });

  it('follows the store’s primary domain as Shopify names it, but not when that domain is this website', async () => {
    // A checkout subdomain as the primary domain, beside the website's own host: Shopify's way for a store with a website of its own.
    const custom = setup({
      checkoutUrl: 'https://checkout.riverside.example/cart/c/abc',
      primaryDomain: 'checkout.riverside.example',
      siteHost: 'www.riverside.example'
    });
    await custom.cart.add(A);
    expect((await custom.cart.checkout()).ok).toBe(true);
    expect(custom.navigate).toHaveBeenCalledWith('https://checkout.riverside.example/cart/c/abc');
    // The primary domain is the website itself: Shopify's checkout is not there, and its myshopify.com host sends the
    // buyer straight back to it, so the buyer is told checkout could not be opened.
    const headless = setup({
      checkoutUrl: 'https://www.riverside.example/cart/c/abc?key=k',
      primaryDomain: 'www.riverside.example',
      siteHost: 'www.riverside.example'
    });
    await headless.cart.add(A);
    expect(await headless.cart.checkout()).toEqual({ ok: false, reason: 'failed', messages: [] });
    expect(headless.cart.state).toMatchObject({ checkingOut: false, notice: { kind: 'checkout-failed' } });
    expect(headless.navigate).not.toHaveBeenCalled();
  });

  it('takes no change once checkout has started, so none is left behind as the page leaves', async () => {
    const { shop, cart, navigate } = setup({ discounts: ['SAVE10'] });
    await cart.add(A);
    const line = cart.state.cart!.lines[0].id;
    shop.hold();
    const out = cart.checkout();
    for (const late of [
      cart.add(B),
      cart.changeQuantity(line, 1),
      cart.remove(line),
      cart.setDiscountCodes(['SAVE10']),
      cart.applyDiscountCode('SAVE10'),
      cart.setBuyerIdentity({ countryCode: 'CA' })
    ]) {
      expect(await late).toEqual({ ok: false, reason: 'checking-out', messages: [] });
    }
    shop.release();
    expect(await out).toEqual({ ok: true, warnings: [] });
    expect(navigate).toHaveBeenCalledOnce();
    expect(shop.calls).toEqual(['createCart', 'getCheckout', 'getCart']);
  });

  it('gives the cart back when the page is still here after the hold, as when the buyer stays on a "leave this page?" prompt', async () => {
    const shop = memoryShop();
    const run = cartService(shop.client, memoryIds(), { connection: LIVE });
    const navigate = vi.fn();
    const cart = cartController({ run, checkout: 'live', navigate, checkoutHold: 5 });
    await cart.add(A);
    expect((await cart.checkout()).ok).toBe(true);
    expect(navigate).toHaveBeenCalledOnce();
    expect(cart.state.checkingOut).toBe(true);
    await expect.poll(() => cart.state.checkingOut).toBe(false);
    expect(cart.canCheckout()).toBe(true);
    expect((await cart.add(B)).ok).toBe(true);
  });

  it('never lets the hold of a checkout the buyer came back from give back a later one still on its way', async () => {
    const shop = memoryShop();
    const run = cartService(shop.client, memoryIds(), { connection: LIVE });
    const navigate = vi.fn();
    const cart = cartController({ run, checkout: 'live', navigate, checkoutHold: 30 });
    await cart.add(A);
    expect((await cart.checkout()).ok).toBe(true);
    // Back from checkout before the hold is up, and checkout again, still reading the cart after the first hold.
    await cart.resume();
    shop.hold();
    const second = cart.checkout();
    await new Promise((r) => setTimeout(r, 60));
    expect(cart.state.checkingOut).toBe(true);
    shop.release();
    expect((await second).ok).toBe(true);
    expect(navigate).toHaveBeenCalledTimes(2);
  });

  it('never lets a checkout the buyer came back from give back a later one when it fails', async () => {
    const shop = memoryShop();
    const run = cartService(shop.client, memoryIds(), { connection: LIVE });
    const navigate = vi.fn();
    const cart = cartController({ run, checkout: 'live', navigate });
    await cart.add(A);
    shop.hold();
    shop.fault('getCheckout', { kind: 'network', commit: false });
    const first = cart.checkout();
    void cart.resume();
    const second = cart.checkout();
    shop.release();
    expect((await first).ok).toBe(false);
    // The second is still on its way: the page stays held for it.
    expect(cart.state.checkingOut).toBe(true);
    expect(await cart.add(B)).toMatchObject({ ok: false, reason: 'checking-out' });
    expect((await second).ok).toBe(true);
    expect(navigate).toHaveBeenCalledOnce();
    cart.dispose();
  });

  it('gives the cart back when the browser cannot leave for checkout', async () => {
    const { cart, navigate } = setup();
    await cart.add(A);
    navigate.mockImplementation(() => {
      throw new Error('navigation refused');
    });
    expect(await cart.checkout()).toEqual({ ok: false, reason: 'failed', messages: [] });
    expect(cart.state).toMatchObject({ checkingOut: false, notice: { kind: 'checkout-failed' } });
    expect((await cart.add(A)).ok).toBe(true);
  });

  it('simulates a demo store’s checkout and the preview’s, sending nothing and going nowhere', async () => {
    for (const mode of ['demo', 'preview'] as const) {
      const { shop, cart, navigate } = setup({ checkout: mode });
      await cart.add(A);
      expect(await cart.checkout()).toEqual({ ok: false, reason: mode, messages: [] });
      expect(cart.state.notice).toEqual({ kind: mode === 'demo' ? 'demo-checkout' : 'preview-checkout' });
      expect(shop.calls).toEqual(['createCart']);
      expect(navigate).not.toHaveBeenCalled();
      // The cart goes on as before.
      expect(cart.state.checkingOut).toBe(false);
      expect((await cart.add(B)).ok).toBe(true);
    }
  });

  it('tells the buyer when the cart went before checkout', async () => {
    const { shop, cart, ids, navigate } = setup();
    await cart.add(A);
    shop.forget(ids.value!);
    expect(await cart.checkout()).toEqual({ ok: false, reason: 'expired', messages: [] });
    expect(cart.state).toMatchObject({ cart: null, checkingOut: false, notice: { kind: 'expired' } });
    expect(ids.value).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe('checkoutDestination', () => {
  const primary = 'shop.riverside.example';
  it('takes only https addresses on the store’s own host or its primary domain', () => {
    expect(checkoutDestination('https://riverside-studio.myshopify.com/cart/c/1?key=a', LIVE, null)).toBe(
      'https://riverside-studio.myshopify.com/cart/c/1?key=a'
    );
    expect(checkoutDestination('https://SHOP.riverside.example/cart/c/1', LIVE, primary)).toBe('https://shop.riverside.example/cart/c/1');
    for (const url of [
      'http://riverside-studio.myshopify.com/c',
      'https://user:pw@riverside-studio.myshopify.com/c',
      'https://user@riverside-studio.myshopify.com/c',
      'https://riverside-studio.myshopify.com:8443/c',
      'https://other.myshopify.com/c',
      'https://shop.riverside.example.evil.test/c',
      'javascript:alert(1)',
      'not a url'
    ]) {
      expect(checkoutDestination(url, LIVE, primary), url).toBeNull();
    }
    // A primary domain Shopify did not name is not taken on the address's word.
    expect(checkoutDestination('https://shop.riverside.example/c', LIVE, null)).toBeNull();
  });

  it('takes no checkout on the website’s own host, and never a demo store’s anywhere', () => {
    expect(
      checkoutDestination('https://www.riverside.example/cart/c/1?key=a', LIVE, 'www.riverside.example', 'WWW.riverside.example.')
    ).toBeNull();
    expect(
      checkoutDestination('https://checkout.riverside.example/cart/c/1', LIVE, 'checkout.riverside.example', 'www.riverside.example')
    ).toBe('https://checkout.riverside.example/cart/c/1');
    // Nor on the store's own host then: Shopify redirects it to the primary domain, which is this website.
    expect(
      checkoutDestination('https://riverside-studio.myshopify.com/cart/c/1?key=a', LIVE, 'www.riverside.example', 'www.riverside.example')
    ).toBeNull();
    expect(
      checkoutDestination(
        'https://riverside-studio.myshopify.com/cart/c/1?key=a',
        LIVE,
        'checkout.riverside.example',
        'www.riverside.example'
      )
    ).toBe('https://riverside-studio.myshopify.com/cart/c/1?key=a');
    expect(checkoutDestination('https://candles.hydrogen.mock.shop/checkout', MOCK, 'candles.hydrogen.mock.shop')).toBeNull();
  });

  it('compares hosts as one name, whatever their case, trailing dot or script', () => {
    expect(checkoutDestination('https://riverside-studio.myshopify.com./cart/c/1', LIVE, null)).toBe(
      'https://riverside-studio.myshopify.com./cart/c/1'
    );
    expect(checkoutDestination('https://shop.riverside.example/cart/c/1', LIVE, 'Shop.Riverside.Example.')).toBe(
      'https://shop.riverside.example/cart/c/1'
    );
    expect(checkoutDestination('https://xn--bcher-kva.example/cart/c/1', LIVE, 'bücher.example')).toBe(
      'https://xn--bcher-kva.example/cart/c/1'
    );
    // A primary domain that is not a host at all matches nothing.
    for (const odd of ['evil.example/shop.riverside.example', 'user@shop.riverside.example', 'shop.riverside.example:443', ''])
      expect(checkoutDestination('https://shop.riverside.example/c', LIVE, odd), odd).toBeNull();
  });
});

describe('parseCartCommand', () => {
  it('takes the commands the cart knows, and nothing that names a cart, a store or a query', () => {
    expect(parseCartCommand({ type: 'read' })).toEqual({ type: 'read' });
    expect(parseCartCommand({ type: 'add', lines: [{ merchandiseId: A, quantity: 2 }] })).toEqual({
      type: 'add',
      lines: [{ merchandiseId: A, quantity: 2 }]
    });
    expect(parseCartCommand({ type: 'update', lines: [{ id: 'gid://shopify/CartLine/1?cart=x', quantity: 0 }] })).toEqual({
      type: 'update',
      lines: [{ id: 'gid://shopify/CartLine/1?cart=x', quantity: 0 }]
    });
    expect(parseCartCommand({ type: 'discounts', codes: [' SAVE10 '] })).toEqual({ type: 'discounts', codes: ['SAVE10'] });
    expect(parseCartCommand({ type: 'buyer', buyerIdentity: { countryCode: 'CA' } })).toEqual({
      type: 'buyer',
      buyerIdentity: { countryCode: 'CA' }
    });
    expect(parseCartCommand({ type: 'remove', lineIds: ['gid://shopify/CartLine/1?cart=x'] })).toEqual({
      type: 'remove',
      lineIds: ['gid://shopify/CartLine/1?cart=x']
    });
    expect(parseCartCommand({ type: 'checkout' })).toEqual({ type: 'checkout' });
    for (const bad of [
      null,
      'read',
      { type: 'read', cartId: 'gid://shopify/Cart/x?key=y' },
      { type: 'checkout', url: 'https://evil.example' },
      { type: 'add', lines: [] },
      { type: 'add', lines: [{ merchandiseId: 'gid://shopify/Product/1', quantity: 1 }] },
      { type: 'add', lines: [{ merchandiseId: A, quantity: 0 }] },
      { type: 'add', lines: [{ merchandiseId: A, quantity: 1, attributes: [] }] },
      { type: 'add', lines: Array.from({ length: 51 }, () => ({ merchandiseId: A, quantity: 1 })) },
      { type: 'update', lines: [{ id: A, quantity: 1 }] },
      { type: 'remove', lineIds: ['x'] },
      { type: 'discounts', codes: [''] },
      { type: 'discounts', codes: ['x'.repeat(256)] },
      { type: 'buyer', buyerIdentity: { email: 'a@b.example' } },
      { type: 'buyer', buyerIdentity: { countryCode: 'Canada' } },
      { type: 'buyer', buyerIdentity: { countryCode: 'XX' } },
      { type: 'query', document: '{ shop { name } }' }
    ]) {
      expect(parseCartCommand(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe('the service against the Mock.shop fixtures', () => {
  const CART_ID = 'gid://shopify/Cart/c1-fixture0001?key=fixturekey0001';
  /** The real client, answered from fixtures by operation name. */
  function fixtureService(answers: Array<[string, unknown]>, ids = memoryIds()) {
    const sent: string[] = [];
    const fetch = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { query: string };
      const op = operationName(body.query);
      sent.push(op);
      const next = answers.shift();
      if (!next || next[0] !== op) throw new Error(`${op} was not expected`);
      return new Response(JSON.stringify(next[1]), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;
    return { run: cartService(createStorefrontClient(MOCK, { fetch }), ids, { connection: MOCK }), sent, ids };
  }

  it('answers with the cart as the buyer sees it, and never its ID, its secret or the warnings’ targets', async () => {
    const { run, ids } = fixtureService([
      ['CreateCart', cartCreate],
      ['AddCartLines', cartLinesAddUserErrors]
    ]);
    const made = await run({ type: 'add', lines: [{ merchandiseId: 'gid://shopify/ProductVariant/24460', quantity: 1 }] });
    expect(ids.value).toBe(CART_ID);
    expect(made.cart).toEqual(cartView(cartCreate.data.cartCreate.cart as unknown as Cart));
    expect(made.cart!.lines[0]).toMatchObject({ productTitle: expect.any(String), variantTitle: 'Sand / Matte', quantity: 1 });
    const refused: CartResponse = await run({ type: 'add', lines: [{ merchandiseId: 'gid://shopify/ProductVariant/1', quantity: 1 }] });
    expect(refused.userErrors).toEqual([
      { code: 'INVALID_MERCHANDISE_LINE', message: 'The merchandise with id gid://shopify/ProductVariant/1 does not exist.' }
    ]);
    expect(refused.warnings).toEqual([{ code: 'DISCOUNT_NOT_FOUND', message: 'Enter a valid discount code' }]);
    for (const r of [made, refused]) {
      const text = JSON.stringify(r);
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain('gid://shopify/Cart/');
      expect(text).not.toContain('checkout');
    }
  });

  it('takes a cart ID out of anything Shopify says', async () => {
    const said = {
      data: {
        cartLinesAdd: {
          ...cartLinesAddUserErrors.data.cartLinesAdd,
          userErrors: [{ code: 'INVALID', field: ['cartId'], message: `Cart ${CART_ID} is closed.` }],
          warnings: [
            {
              code: 'MERCHANDISE_NOT_ENOUGH_STOCK',
              message: `Only some of it went into ${encodeURIComponent(CART_ID)} for now.`,
              target: CART_ID
            }
          ]
        }
      }
    };
    const { run } = fixtureService([['AddCartLines', said]], memoryIds(CART_ID));
    const r = await run({ type: 'add', lines: [{ merchandiseId: 'gid://shopify/ProductVariant/24460', quantity: 1 }] });
    expect(r.userErrors).toEqual([{ code: 'INVALID', message: 'Cart is closed.' }]);
    expect(r.warnings).toEqual([{ code: 'MERCHANDISE_NOT_ENOUGH_STOCK', message: 'Only some of it went into for now.' }]);
    expect(JSON.stringify(r)).not.toContain(SECRET);
  });

  it('forgets a cart Shopify no longer has, and gives a demo store’s checkout no address', async () => {
    const gone = fixtureService([['GetCart', cartNotFound]], memoryIds(CART_ID));
    expect(await gone.run({ type: 'read' })).toEqual({ cart: null, expired: true, userErrors: [], warnings: [] });
    expect(gone.ids.value).toBeNull();
    const demo = fixtureService(
      [
        ['GetCheckout', cartCheckoutUrl],
        ['GetCart', cartGet]
      ],
      memoryIds(CART_ID)
    );
    const r = await demo.run({ type: 'checkout' });
    expect(r.checkoutUrl).toBeNull();
    expect(r.cart!.discountCodes).toEqual([{ code: 'NOPE', applicable: false }]);
  });

  it('sends nothing without a cart ID, and takes a change or checkout without one for a cart that is gone', async () => {
    const { run, sent } = fixtureService([]);
    expect(await run({ type: 'read' })).toEqual({ cart: null, expired: false, userErrors: [], warnings: [] });
    const commands: CartCommand[] = [
      { type: 'checkout' },
      { type: 'remove', lineIds: ['gid://shopify/CartLine/1'] },
      { type: 'update', lines: [{ id: 'gid://shopify/CartLine/1', quantity: 2 }] },
      { type: 'discounts', codes: ['SAVE10'] },
      { type: 'buyer', buyerIdentity: { countryCode: 'CA' } }
    ];
    for (const command of commands)
      expect(await run(command), command.type).toEqual({ cart: null, expired: true, userErrors: [], warnings: [] });
    expect(sent).toEqual([]);
  });
});

describe('subscribers', () => {
  it('hears every state from the one it has now, and nothing after it stops or the cart is disposed', async () => {
    const run: CartRunner = async () => ({ cart: null, expired: false, userErrors: [], warnings: [] });
    const cart = cartController({ run, checkout: 'live' });
    const seen: number[] = [];
    const stop = cart.subscribe((s) => seen.push(s.revision));
    await cart.restore();
    // One reading however often it is asked for.
    await cart.restore();
    stop();
    await cart.refresh();
    expect(seen).toEqual([0, 1, 2, 3]);
    const still = vi.fn();
    cart.subscribe(still);
    still.mockClear();
    cart.dispose();
    const after = cart.state.revision;
    await cart.refresh();
    expect(cart.state.revision).toBe(after);
    expect(still).not.toHaveBeenCalled();
  });

  it('keeps its order and its count when a listener queues a change on hearing of one, or throws', async () => {
    const { shop, cart } = setup();
    let queued: Promise<unknown> | null = null;
    cart.subscribe((s) => {
      if (s.pending === 1 && !queued) queued = cart.add(B);
    });
    await cart.add(A);
    await queued;
    expect(shop.calls).toEqual(['createCart', 'addLines']);
    const thrown: Array<() => void> = [];
    vi.stubGlobal('queueMicrotask', (f: () => void) => thrown.push(f));
    try {
      const stop = cart.subscribe((s) => {
        if (s.pending) throw new Error('a listener broke');
      });
      expect((await cart.add(C)).ok).toBe(true);
      stop();
      expect(cart.state.pending).toBe(0);
      // The listener's error still reaches the page, apart from the cart's bookkeeping.
      expect(thrown.length).toBeGreaterThan(0);
      expect(() => thrown[0]()).toThrow('a listener broke');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('reconciling with what a reading cannot show', () => {
  it('never takes an add for made when the cart shown could not be read first', async () => {
    const { shop, ids, run } = setup();
    const first = cartController({ run, checkout: 'live' });
    await first.add(A, 5);
    // The next page: its first reading fails, so it has no cart to compare with.
    const page = cartController({ run, checkout: 'live' });
    shop.fault('getCart', { kind: 'network', commit: false });
    await page.restore();
    expect(page.state.stale).toBe(true);
    shop.fault('addLines', { kind: 'network', commit: false });
    expect(await page.add(A)).toEqual({ ok: false, reason: 'unconfirmed', messages: [] });
    expect(quantities(page.state)).toEqual({ [A]: 5 });
    expect(ids.value).not.toBeNull();
  });

  it('tells the buyer of a cart found gone while checking a change, and sends nothing more', async () => {
    const { shop, cart, ids } = setup();
    await cart.add(A);
    const line = cart.state.cart!.lines[0].id;
    shop.forget(ids.value!);
    shop.fault('updateLines', { kind: 'timeout', commit: false });
    expect(await cart.setQuantity(line, 3)).toEqual({ ok: false, reason: 'expired', messages: [] });
    expect(cart.state).toMatchObject({ cart: null, notice: { kind: 'expired' } });
    expect(shop.calls.filter((c) => c === 'updateLines')).toHaveLength(1);
    // Nor is a removal counted made for its line being missing from a cart that is gone.
    expect(shop.calls.filter((c) => c === 'removeLines')).toHaveLength(0);
  });

  it('does not take a line missing from a partly read cart for a line taken out', async () => {
    const { shop, cart, ids } = setup();
    await cart.add(A);
    shop.addMany(ids.value!, 79);
    await cart.refresh();
    const last = cart.state.cart!.lines[79];
    shop.failPageAfter('cursor-50');
    shop.fault('removeLines', { kind: 'timeout', commit: false });
    expect(await cart.remove(last.id)).toEqual({ ok: false, reason: 'unconfirmed', messages: [] });
    expect(shop.calls.filter((c) => c === 'removeLines')).toHaveLength(1);
    expect(shop.carts.get(ids.value!)!.lines).toHaveLength(80);
  });

  it('never takes an add for made from a cart that was only partly read', async () => {
    const { shop, ids, run } = setup();
    const first = cartController({ run, checkout: 'live' });
    await first.add(B);
    shop.addMany(ids.value!, 55);
    // Five of A, on the second page of lines.
    await first.add(A, 5);
    const page = cartController({ run, checkout: 'live' });
    shop.failPageAfter('cursor-50');
    await page.restore();
    expect(page.state.cart!.complete).toBe(false);
    shop.failPageAfter(null);
    shop.fault('addLines', { kind: 'network', commit: false });
    // The reading after it finds the five that were always there: not the one asked for.
    expect(await page.add(A)).toEqual({ ok: false, reason: 'unconfirmed', messages: [] });
    expect(shop.carts.get(ids.value!)!.lines.find((l) => l.merchandiseId === A)!.quantity).toBe(5);
  });

  it('reads again for a reading asked for after a change, rather than joining one from before it', async () => {
    const { shop, cart } = setup();
    await cart.add(A);
    shop.hold();
    const before = cart.refresh();
    const added = cart.add(B);
    const after = cart.refresh();
    expect(after).not.toBe(before);
    shop.release();
    await Promise.all([before, added, after]);
    expect(shop.calls.slice(-3)).toEqual(['getCart', 'addLines', 'getCart']);
  });

  it('does not join a reading whose turn failed', async () => {
    let refuse = true;
    const run: CartRunner = async () => ({ cart: null, expired: false, userErrors: [], warnings: [] });
    const cart = cartController({ run, checkout: 'live', exclusive: (work) => (refuse ? Promise.reject(new Error('no lock')) : work()) });
    const failedTurn = cart.refresh();
    await expect(failedTurn).rejects.toThrow('no lock');
    refuse = false;
    const next = cart.refresh();
    expect(next).not.toBe(failedTurn);
    expect((await next).ok).toBe(true);
  });

  it('keeps one reading for readings asked for together, and the notice of a cart gone through the next', async () => {
    const { shop, cart } = setup({ ids: 'gid://shopify/Cart/gone?key=old' });
    const back = cart.resume();
    const shown = cart.refresh();
    expect(shown).toBe(back);
    await back;
    expect(shop.calls).toEqual(['getCart']);
    expect(cart.state.notice).toEqual({ kind: 'expired' });
    await cart.refresh();
    expect(cart.state.notice).toEqual({ kind: 'expired' });
  });
});

describe('two tabs of one website', () => {
  /** Two pages of the same website: one store, one stored ID, one lock between them and one mark of the last change. */
  function twoTabs() {
    const shop = memoryShop();
    const ids = memoryIds();
    const service = cartService(shop.client, ids, { connection: LIVE });
    let lock: Promise<unknown> = Promise.resolve();
    const exclusive = <T>(work: () => Promise<T>): Promise<T> => {
      const done = lock.then(work);
      lock = done.then(
        () => undefined,
        () => undefined
      );
      return done;
    };
    let mark = 0;
    const tab = () => {
      let seen = mark;
      const run: CartRunner = async (command) => {
        try {
          return await service(command);
        } finally {
          if (command.type !== 'read' && command.type !== 'checkout') seen = ++mark;
          else seen = mark;
        }
      };
      return cartController({ run, checkout: 'live', exclusive, changedElsewhere: () => mark !== seen });
    };
    return { shop, ids, one: tab(), two: tab() };
  }

  it('makes one cart when both add at once, before either has one', async () => {
    const { shop, one, two } = twoTabs();
    shop.hold();
    const a = one.add(A);
    const b = two.add(B);
    shop.release();
    // The second waits for the first, then reads what it made before adding to it.
    expect((await a).ok).toBe(true);
    expect((await b).ok).toBe(true);
    expect(shop.carts.size).toBe(1);
    expect(shop.calls).toEqual(['createCart', 'getCart', 'addLines']);
    expect(quantities(two.state)).toEqual({ [A]: 1, [B]: 1 });
  });

  it('sends no change worked out from a cart another tab changed when it cannot be read first', async () => {
    const { shop, one, two } = twoTabs();
    await one.add(A);
    await two.restore();
    const line = two.state.cart!.lines[0].id;
    await one.changeQuantity(line, 1);
    shop.fault('getCart', { kind: 'network', commit: false });
    expect(await two.changeQuantity(line, 1)).toEqual({ ok: false, reason: 'failed', messages: [] });
    expect(two.state).toMatchObject({ stale: true, notice: { kind: 'failed' } });
    expect(shop.calls.filter((c) => c === 'updateLines')).toHaveLength(1);
    expect(quantities(one.state)).toEqual({ [A]: 2 });
  });

  it('gives the cart back when checkout cannot first read a cart another tab changed', async () => {
    const { shop, one, two } = twoTabs();
    await one.add(A);
    await two.restore();
    await one.add(B);
    shop.fault('getCart', { kind: 'network', commit: false });
    expect(await two.checkout()).toEqual({ ok: false, reason: 'failed', messages: [] });
    expect(two.state).toMatchObject({ checkingOut: false, pending: 0, stale: true });
    // Retry reads it, and checkout can be asked for again.
    expect((await two.refresh()).ok).toBe(true);
    expect(two.canCheckout()).toBe(true);
    expect(shop.calls).not.toContain('getCheckout');
  });

  it('works out a + from the quantity another tab left', async () => {
    const { one, two } = twoTabs();
    await one.add(A);
    await two.restore();
    const line = two.state.cart!.lines[0].id;
    await one.changeQuantity(line, 1);
    // The second tab still shows 1; its + reads the cart first, so it makes 3, not 2.
    expect(quantities(two.state)).toEqual({ [A]: 1 });
    expect((await two.changeQuantity(line, 1)).ok).toBe(true);
    expect(quantities(two.state)).toEqual({ [A]: 3 });
  });
});
