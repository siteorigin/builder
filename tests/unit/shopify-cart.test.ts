/**
 * The buyer's cart (#3221), offline: the cart service against an in-memory store that can hold an answer back, lose it
 * after making the change, or forget a cart, and against the frozen Mock.shop fixtures through the real client; and
 * the controller that queues the buyer's changes, so rapid presses, a change whose answer never came, an expired cart
 * and checkout all come out as Shopify has the cart.
 */
import { describe, expect, it, vi } from 'vitest';
import { cartController, cartService, cartView, checkoutDestination, isUnconfirmed, parseCartCommand, type CartIdStore, type CartResponse, type CartRunner, type CartState } from '@shared/shopify/cart';
import { createStorefrontClient, type StorefrontClient } from '@shared/shopify/client';
import type { ShopifyConnection } from '@shared/shopify/connection';
import { operationName, type Cart, type CartLine, type CartMutationResult } from '@shared/shopify/operations';
import { StorefrontError } from '@shared/shopify/transport';
import cartCreate from './fixtures/shopify/cart.create.json';
import cartGet from './fixtures/shopify/cart.get.json';
import cartLinesAddUserErrors from './fixtures/shopify/cart.lines-add.user-errors.json';
import cartCheckoutUrl from './fixtures/shopify/cart.checkout-url.json';
import cartNotFound from './fixtures/shopify/cart.not-found.json';

const LIVE: ShopifyConnection = { connectionId: 'store', provider: 'shopify', mode: 'live', shopDomain: 'riverside-studio.myshopify.com', apiVersion: '2026-10' };
const MOCK: ShopifyConnection = { connectionId: 'demo', provider: 'shopify', mode: 'mock', shopDomain: 'candles.mock.shop', apiVersion: '2026-10' };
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
 * A Shopify store in memory, with what a test needs to break: a request can wait for `release()`, fail before or after
 * making its change (`fault`), and a cart can be forgotten (expired or checked out). Totals are worked out exactly,
 * in cents, as Shopify would.
 */
function memoryShop(opts: { checkoutUrl?: string; primaryDomain?: string | null; discounts?: string[] } = {}) {
  type Line = { id: string; merchandiseId: string; quantity: number };
  const carts = new Map<string, { lines: Line[]; codes: string[]; country: string | null }>();
  let made = 0;
  let lineIds = 0;
  const calls: string[] = [];
  const faults: Array<{ op: string } & Fault> = [];
  let held: Array<() => void> | null = null;
  const failPage = { after: null as string | null };

  const money = (cents: number) => ({ amount: (cents / 100).toFixed(2), currencyCode: 'USD' });
  const cents = (id: string) => Math.round(Number(PRICES[id] ?? '1') * 100);

  function view(id: string, after?: string | null): Cart | null {
    const c = carts.get(id);
    if (!c) return null;
    const start = after ? Number(after.slice('cursor-'.length)) : 0;
    const page = c.lines.slice(start, start + 50);
    const total = c.lines.reduce((n, l) => n + cents(l.merchandiseId) * l.quantity, 0);
    const off = c.codes.some((code) => (opts.discounts ?? ['SAVE10']).includes(code)) ? Math.round(total / 10) : 0;
    const lines: CartLine[] = page.map((l) => ({
      id: l.id,
      quantity: l.quantity,
      merchandise: { id: l.merchandiseId, title: `Variant ${l.merchandiseId.slice(-4)}`, availableForSale: true, selectedOptions: [{ name: 'Size', value: l.merchandiseId.slice(-1) }], price: money(cents(l.merchandiseId)), image: null, product: { id: 'gid://shopify/Product/9', handle: 'candle', title: 'Candle' } },
      cost: { totalAmount: money(cents(l.merchandiseId) * l.quantity), subtotalAmount: money(cents(l.merchandiseId) * l.quantity), amountPerQuantity: money(cents(l.merchandiseId)), compareAtAmountPerQuantity: null }
    }));
    return {
      id,
      checkoutUrl: 'https://riverside-studio.myshopify.com/cart/c/x',
      totalQuantity: c.lines.reduce((n, l) => n + l.quantity, 0),
      cost: { subtotalAmount: money(total), totalAmount: money(total - off), subtotalAmountEstimated: false, totalAmountEstimated: false },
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

  const missing = (): CartMutationResult => ({ cart: null, userErrors: [{ code: 'INVALID', field: ['cartId'], message: 'The specified cart does not exist.' }], warnings: [] });
  const result = (id: string, userErrors: CartMutationResult['userErrors'] = []): CartMutationResult => ({ cart: view(id), userErrors, warnings: [] });

  const client: StorefrontClient = {
    getCart: (id, o = {}) =>
      request('getCart', () => {
        if (o.linesAfter && o.linesAfter === failPage.after) throw new StorefrontError('server', 'GetCart', 'Shopify GetCart: server.');
        return view(id, o.linesAfter);
      }),
    createCart: (input = {}) =>
      request('createCart', () => {
        const id = `gid://shopify/Cart/c${++made}?key=secret${made}`;
        carts.set(id, { lines: [], codes: [], country: null });
        for (const l of input.lines ?? []) carts.get(id)!.lines.push({ id: `gid://shopify/CartLine/${++lineIds}?cart=c${made}`, merchandiseId: l.merchandiseId, quantity: l.quantity ?? 1 });
        return result(id);
      }),
    addLines: (id, lines) =>
      request('addLines', () => {
        const c = carts.get(id);
        if (!c) return missing();
        if (lines.some((l) => !PRICES[l.merchandiseId])) return result(id, [{ code: 'INVALID_MERCHANDISE_LINE', field: ['lines', '0', 'merchandiseId'], message: 'The merchandise does not exist.' }]);
        for (const l of lines) {
          const same = c.lines.find((x) => x.merchandiseId === l.merchandiseId);
          if (same) same.quantity += l.quantity ?? 1;
          else c.lines.push({ id: `gid://shopify/CartLine/${++lineIds}?cart=x`, merchandiseId: l.merchandiseId, quantity: l.quantity ?? 1 });
        }
        return result(id);
      }),
    updateLines: (id, lines) =>
      request('updateLines', () => {
        const c = carts.get(id);
        if (!c) return missing();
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
        c.lines = c.lines.filter((x) => !lineIdsToGo.includes(x.id));
        return result(id);
      }),
    applyDiscounts: (id, codes) =>
      request('applyDiscounts', () => {
        const c = carts.get(id);
        if (!c) return missing();
        c.codes = [...codes];
        const r = result(id);
        return { ...r, warnings: codes.filter((code) => !(opts.discounts ?? ['SAVE10']).includes(code)).map(() => ({ code: 'DISCOUNT_NOT_FOUND', message: 'Enter a valid discount code', target: id })) };
      }),
    setBuyerIdentity: (id, identity) =>
      request('setBuyerIdentity', () => {
        const c = carts.get(id);
        if (!c) return missing();
        c.country = identity.countryCode ?? null;
        return result(id);
      }),
    getCheckout: (id) => request('getCheckout', () => (carts.has(id) ? { url: opts.checkoutUrl ?? 'https://riverside-studio.myshopify.com/cart/c/abc?key=k', primaryDomain: opts.primaryDomain === undefined ? 'shop.riverside.example' : opts.primaryDomain } : null)),
    listProducts: () => Promise.reject(new Error('not here')),
    getProduct: () => Promise.reject(new Error('not here')),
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
    addMany: (id: string, n: number) => {
      for (let i = 0; i < n; i++) carts.get(id)!.lines.push({ id: `gid://shopify/CartLine/m${i}`, merchandiseId: C, quantity: 1 });
    }
  };
}

/** A controller over the in-memory store, as a static website runs it, with every state it went through. */
function setup(opts: Parameters<typeof memoryShop>[0] & { ids?: string | null; checkout?: 'live' | 'demo' | 'preview'; siteHost?: string } = {}) {
  const shop = memoryShop(opts);
  const ids = memoryIds(opts.ids ?? null);
  const run = cartService(shop.client, ids, { connection: LIVE, siteHost: opts.siteHost });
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
    const presses = [cart.changeQuantity(line, 1), cart.changeQuantity(line, 1), cart.changeQuantity(line, -1), cart.changeQuantity(line, 1)];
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
  });

  it('sends a quantity again once, when the reading shows it was not set: setting it twice cannot add twice', async () => {
    const { shop, cart } = setup();
    await cart.add(A);
    const line = cart.state.cart!.lines[0].id;
    shop.fault('updateLines', { kind: 'timeout', commit: false });
    expect(await cart.setQuantity(line, 5)).toEqual({ ok: true, warnings: [] });
    expect(shop.calls.filter((c) => c === 'updateLines')).toHaveLength(2);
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
    for (const kind of ['timeout', 'network', 'server', 'invalid-response'] as const) expect(isUnconfirmed(new StorefrontError(kind, 'X', 'x')), kind).toBe(true);
    for (const kind of ['throttled', 'unauthorized', 'graphql', 'aborted', 'http'] as const) expect(isUnconfirmed(new StorefrontError(kind, 'X', 'x')), kind).toBe(false);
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
    expect(await cart.setDiscountCodes(['NOPE'])).toEqual({ ok: false, reason: 'refused', messages: [] });
    expect(cart.state.notice).toEqual({ kind: 'discount-refused', codes: ['NOPE'] });
    expect(cart.state.cart!.discountCodes).toEqual([{ code: 'NOPE', applicable: false }]);
    expect(cart.state.cart!.total.amount).toBe('100.00');
    expect((await cart.setDiscountCodes([])).ok).toBe(true);
    expect(cart.state.cart!.discountCodes).toEqual([]);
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
  });

  it('never follows an address that is not on the store', async () => {
    const { cart, navigate } = setup({ checkoutUrl: 'https://evil.example/cart/c/abc' });
    await cart.add(A);
    expect(await cart.checkout()).toEqual({ ok: false, reason: 'failed', messages: [] });
    expect(cart.state).toMatchObject({ checkingOut: false, notice: { kind: 'checkout-failed' } });
    expect(navigate).not.toHaveBeenCalled();
  });

  it('follows the store’s primary domain as Shopify names it, and swaps in the store’s own host where that domain is this website', async () => {
    const custom = setup({ checkoutUrl: 'https://shop.riverside.example/cart/c/abc', primaryDomain: 'shop.riverside.example' });
    await custom.cart.add(A);
    await custom.cart.checkout();
    expect(custom.navigate).toHaveBeenCalledWith('https://shop.riverside.example/cart/c/abc');
    const headless = setup({ checkoutUrl: 'https://www.riverside.example/cart/c/abc?key=k', primaryDomain: 'www.riverside.example', siteHost: 'www.riverside.example' });
    await headless.cart.add(A);
    await headless.cart.checkout();
    expect(headless.navigate).toHaveBeenCalledWith('https://riverside-studio.myshopify.com/cart/c/abc?key=k');
  });

  it('simulates a demo store’s checkout and the preview’s, sending nothing and going nowhere', async () => {
    for (const mode of ['demo', 'preview'] as const) {
      const { shop, cart, navigate } = setup({ checkout: mode });
      await cart.add(A);
      expect(await cart.checkout()).toEqual({ ok: false, reason: mode, messages: [] });
      expect(cart.state.notice).toEqual({ kind: mode === 'demo' ? 'demo-checkout' : 'preview-checkout' });
      expect(shop.calls).toEqual(['createCart']);
      expect(navigate).not.toHaveBeenCalled();
    }
  });

  it('tells the buyer when the cart went before checkout', async () => {
    const { shop, cart, ids, navigate } = setup();
    await cart.add(A);
    shop.forget(ids.value!);
    expect(await cart.checkout()).toEqual({ ok: false, reason: 'expired', messages: [] });
    expect(cart.state).toMatchObject({ cart: null, checkingOut: false, notice: { kind: 'expired' } });
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe('checkoutDestination', () => {
  const primary = 'shop.riverside.example';
  it('takes only https addresses on the store’s own host or its primary domain', () => {
    expect(checkoutDestination('https://riverside-studio.myshopify.com/cart/c/1?key=a', LIVE, null)).toBe('https://riverside-studio.myshopify.com/cart/c/1?key=a');
    expect(checkoutDestination('https://SHOP.riverside.example/cart/c/1', LIVE, primary)).toBe('https://shop.riverside.example/cart/c/1');
    for (const url of ['http://riverside-studio.myshopify.com/c', 'https://user:pw@riverside-studio.myshopify.com/c', 'https://riverside-studio.myshopify.com:8443/c', 'https://other.myshopify.com/c', 'https://shop.riverside.example.evil.test/c', 'javascript:alert(1)', 'not a url']) {
      expect(checkoutDestination(url, LIVE, primary), url).toBeNull();
    }
    // A primary domain Shopify did not name is not taken on the address's word.
    expect(checkoutDestination('https://shop.riverside.example/c', LIVE, null)).toBeNull();
  });

  it('sends a headless store’s checkout to the store’s own host, and never a demo store’s anywhere', () => {
    expect(checkoutDestination('https://www.riverside.example/cart/c/1?key=a', LIVE, 'www.riverside.example', 'WWW.riverside.example')).toBe('https://riverside-studio.myshopify.com/cart/c/1?key=a');
    expect(checkoutDestination('https://candles.hydrogen.mock.shop/checkout', MOCK, 'candles.hydrogen.mock.shop')).toBeNull();
  });
});

describe('parseCartCommand', () => {
  it('takes the commands the cart knows, and nothing that names a cart, a store or a query', () => {
    expect(parseCartCommand({ type: 'read' })).toEqual({ type: 'read' });
    expect(parseCartCommand({ type: 'add', lines: [{ merchandiseId: A, quantity: 2 }] })).toEqual({ type: 'add', lines: [{ merchandiseId: A, quantity: 2 }] });
    expect(parseCartCommand({ type: 'update', lines: [{ id: 'gid://shopify/CartLine/1?cart=x', quantity: 0 }] })).toEqual({ type: 'update', lines: [{ id: 'gid://shopify/CartLine/1?cart=x', quantity: 0 }] });
    expect(parseCartCommand({ type: 'discounts', codes: [' SAVE10 '] })).toEqual({ type: 'discounts', codes: ['SAVE10'] });
    expect(parseCartCommand({ type: 'buyer', buyerIdentity: { countryCode: 'CA' } })).toEqual({ type: 'buyer', buyerIdentity: { countryCode: 'CA' } });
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
    expect(refused.userErrors).toEqual([{ code: 'INVALID_MERCHANDISE_LINE', message: 'The merchandise with id gid://shopify/ProductVariant/1 does not exist.' }]);
    expect(refused.warnings).toEqual([{ code: 'DISCOUNT_NOT_FOUND', message: 'Enter a valid discount code' }]);
    for (const r of [made, refused]) {
      const text = JSON.stringify(r);
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain('gid://shopify/Cart/');
      expect(text).not.toContain('checkout');
    }
  });

  it('takes a cart ID out of anything Shopify says', async () => {
    const said = { data: { cartLinesAdd: { ...cartLinesAddUserErrors.data.cartLinesAdd, userErrors: [{ code: 'INVALID', field: ['cartId'], message: `Cart ${CART_ID} is closed.` }] } } };
    const { run } = fixtureService([['AddCartLines', said]], memoryIds(CART_ID));
    const r = await run({ type: 'add', lines: [{ merchandiseId: 'gid://shopify/ProductVariant/24460', quantity: 1 }] });
    expect(r.userErrors).toEqual([{ code: 'INVALID', message: 'Cart is closed.' }]);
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

  it('reads nothing when there is no cart yet', async () => {
    const { run, sent } = fixtureService([]);
    for (const command of [{ type: 'read' }, { type: 'checkout' }, { type: 'remove', lineIds: ['gid://shopify/CartLine/1'] }] as const) expect(await run(command)).toEqual({ cart: null, expired: false, userErrors: [], warnings: [] });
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
    cart.dispose();
    const after = cart.state.revision;
    await cart.refresh();
    expect(cart.state.revision).toBe(after);
  });
});
