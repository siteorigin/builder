/**
 * The website's own Shopify endpoints (#3218): `/api/shopify/products`, `/api/shopify/product` and `/api/shopify/cart`,
 * which Site settings > Shopify installs in a site with a server as three short `+server.ts` files of the site's own,
 * each handing its request to one of these handlers. They run on the server, so they can sign in with the store's
 * private token (SHOPIFY_STOREFRONT_PRIVATE_TOKEN in the server's environment), which never reaches a browser.
 *
 * What a visitor can ask is fixed: a page of products, one product, and changes to their own cart. No GraphQL, address,
 * header or token comes from the request. SHOPIFY_STORE_DOMAIN names the store the server's private token is for: while
 * it names another store (a demo the site was switched from), or a private token is set with no store named, each
 * handler answers 503 rather than anything of that store. With neither set, the server asks the site's own store as a
 * browser would, with its public token or none (#3222), as endpoints the assistant installed do until a token is given. A cart's ID holds its secret key, and so does each of its lines': the cart's
 * is kept in an HttpOnly cookie, and neither is ever in an answer, nor in the words of an error Shopify gives. Lines are
 * named by the variant they hold. A demo store has no real checkout, so a demo site's cart never gives a checkout
 * address, and a live store's is given only as an https address. A change Shopify refuses keeps the visitor's cart: only
 * a cart the store says it no longer has is let go.
 *
 * This file is copied into the website as it is (src/lib/siteorigin/shopify/), so it imports nothing outside its folder.
 */
import { createStorefrontClient, type StorefrontClient } from './client';
import { createServerStorefrontClient } from './client.server';
import { isShopifyHandle, type ShopifyConnection } from './connection';
import { isShopifyGid } from './gid';
import type { Cart, CartMutationResult } from './operations';
import { StorefrontError } from './transport';

/** What the server's environment says: the store's address, and its private token when it has one. */
export interface ShopifyProxyEnv {
  domain: string | undefined;
  privateToken?: string | undefined;
}

/** The part of a SvelteKit request event a handler reads. */
export interface ShopifyProxyEvent {
  request: Request;
  url: URL;
  getClientAddress?: () => string;
}

export type ShopifyProxyHandler = (event: ShopifyProxyEvent) => Promise<Response>;

/** A cart as an answer gives it: no cart or line ID, and no checkout address for a demo store. */
export interface ProxyCart {
  totalQuantity: number;
  cost: Cart['cost'];
  discountCodes: Cart['discountCodes'];
  lines: Array<{
    merchandiseId: string;
    quantity: number;
    merchandise: Omit<Cart['lines']['nodes'][number]['merchandise'], 'id'>;
    cost: Cart['lines']['nodes'][number]['cost'];
  }>;
  /** Shopify's checkout for this cart; null for a demo store, which has none. */
  checkoutUrl: string | null;
}

const MAX_BODY = 16 * 1024;
const MAX_LINES = 50;
/** The most pages of 50 lines a cart is read in: past them, its lines are not answered or changed here. */
const MAX_LINE_PAGES = 10;
const MAX_QUANTITY = 999;
const MAX_CURSOR = 512;
const COOKIE_DAYS = 14;
const NO_STORE = { 'cache-control': 'no-store' };

const answer = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...NO_STORE, ...headers } });
const refuse = (status: number, error: string) => answer({ error }, status);

/** What a Storefront failure answers with: fixed words, never Shopify's own. */
function failed(e: unknown): Response {
  if (e instanceof StorefrontError) {
    if (e.kind === 'throttled') return refuse(429, 'The store is busy. Try again in a moment.');
    if (e.kind === 'unauthorized') return refuse(503, 'The store refused this site’s access token.');
    if (e.kind === 'storefront-locked') return refuse(503, 'The store is password-protected and not open yet.');
    if (e.kind === 'aborted') return refuse(499, 'The request was canceled.');
  }
  return refuse(502, 'The store could not be reached.');
}

/** The start of every cart cookie's name. */
const COOKIE_PREFIX = 'so_shopify_cart_';

/** The cart cookie's name: one per store, so a cart of another store's is never sent on. */
const cookieName = (connection: ShopifyConnection) => `${COOKIE_PREFIX}${connection.connectionId.replace(/-/g, '_')}`;

/** The cart cookies of other stores a request brings (a demo the site was switched from): each is let go. */
function otherCartCookies(request: Request, connection: ShopifyConnection): string[] {
  const own = cookieName(connection);
  const names = (request.headers.get('cookie') ?? '').split(';').map((part) => part.slice(0, Math.max(0, part.indexOf('='))).trim());
  return [...new Set(names.filter((n) => n.startsWith(COOKIE_PREFIX) && n !== own && /^[A-Za-z0-9_]+$/.test(n)))];
}

function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) {
      try {
        return decodeURIComponent(part.slice(at + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * The cart cookie. No Path: the browser keeps it for the folder the cart endpoint is in, wherever the site is mounted
 * (/api/shopify, or /shop/api/shopify under a base path), and sends it to that endpoint alone.
 */
function cartCookie(connection: ShopifyConnection, url: URL, cartId: string | null): string {
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return cartId === null
    ? `${cookieName(connection)}=; HttpOnly; SameSite=Lax; Max-Age=0${secure}`
    : `${cookieName(connection)}=${encodeURIComponent(cartId)}; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_DAYS * 86400}${secure}`;
}

/** Shopify's checkout address for a cart, only as an https address with no sign-in in it. */
function checkoutAddress(url: unknown): string | null {
  try {
    const parsed = typeof url === 'string' ? new URL(url) : null;
    return parsed && parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.href : null;
  } catch {
    return null;
  }
}

/**
 * The words of an error Shopify gives, with any cart or line ID in them (each holds the cart's key), as it is or
 * percent-encoded, and any key on its own, taken out.
 */
const withoutCartIds = (message: string) =>
  message
    .replace(/gid(?::|%3A)(?:\/|%2F){2}shopify(?:\/|%2F)(?:Cart|CartLine)(?:\/|%2F)\S*/gi, '(the cart)')
    .replace(/(?:(?<![\w-])|(?<=%3F|%26))(key|cart)(=|%3D)(?:(?!%26)[^\s&])+/gi, '$1$2…');

/** A cart as an answer gives it (ProxyCart). */
function projectCart(cart: Cart, connection: ShopifyConnection): ProxyCart {
  return {
    totalQuantity: cart.totalQuantity,
    cost: cart.cost,
    discountCodes: cart.discountCodes,
    lines: cart.lines.nodes.map(({ merchandise: { id, ...merchandise }, quantity, cost }) => ({
      merchandiseId: id,
      quantity,
      merchandise,
      cost
    })),
    checkoutUrl: connection.mode === 'live' ? checkoutAddress(cart.checkoutUrl) : null
  };
}

/** The carts already read whole: answered as they are, never paged again. */
const readWhole = new WeakSet<Cart>();

/**
 * `cart` with every line it has, read page by page past the first 50 (up to MAX_LINE_PAGES pages). A page that can't
 * be read fails it, unless `partial` (a change already made, answered as made with the lines read so far).
 */
async function wholeCart(client: StorefrontClient, cart: Cart, signal: AbortSignal, partial = false): Promise<Cart> {
  if (readWhole.has(cart)) return cart;
  const nodes = [...cart.lines.nodes];
  let info = cart.lines.pageInfo;
  for (let page = 1; info?.hasNextPage && info.endCursor && page < MAX_LINE_PAGES; page++) {
    const next = await client.getCart(cart.id, { signal, linesAfter: info.endCursor }).catch((e: unknown) => {
      if (partial) return null;
      throw e;
    });
    // Gone between two pages: never its first lines taken for all of it.
    if (!next && !partial) throw new Error('The cart changed while it was read.');
    if (!next) break;
    nodes.push(...next.lines.nodes);
    info = next.lines.pageInfo;
  }
  const out = { ...cart, lines: { nodes, pageInfo: info } };
  readWhole.add(out);
  return out;
}

/** The request's body, read no further than `max` bytes: null when it is longer, or can't be read. */
async function boundedBody(request: Request, max: number): Promise<string | null> {
  if (Number(request.headers.get('content-length') ?? 0) > max) return null;
  if (!request.body) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        // Let go of the rest without waiting on it.
        void reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

const isQuantity = (n: unknown, min: number): n is number => typeof n === 'number' && Number.isInteger(n) && n >= min && n <= MAX_QUANTITY;

/** The variant lines a cart request names, or null when any is not one. */
function variantLines(v: unknown, min: number): Array<{ merchandiseId: string; quantity: number }> | null {
  if (!Array.isArray(v) || !v.length || v.length > MAX_LINES) return null;
  const out: Array<{ merchandiseId: string; quantity: number }> = [];
  for (const line of v) {
    if (!line || typeof line !== 'object') return null;
    const { merchandiseId, quantity = 1 } = line as Record<string, unknown>;
    if (!isShopifyGid(merchandiseId, 'ProductVariant') || !isQuantity(quantity, min)) return null;
    out.push({ merchandiseId, quantity });
  }
  return out;
}

/**
 * The handlers for the site's connection, signing in with the server's private token when it has one (a live store
 * only) and with the connection's public token, or none, otherwise.
 */
export function shopifyProxy(
  connection: ShopifyConnection,
  env: ShopifyProxyEnv
): { products: ShopifyProxyHandler; product: ShopifyProxyHandler; cart: ShopifyProxyHandler } {
  /** The client for one request, or the answer that says why there is none. */
  const clientFor = (event: ShopifyProxyEvent): StorefrontClient | Response => {
    const domain = (env.domain ?? '').trim().toLowerCase();
    const privateToken = env.privateToken?.trim();
    if (domain ? domain !== connection.shopDomain : !!privateToken)
      return refuse(503, 'This site’s server is not set up for its Shopify store: set SHOPIFY_STORE_DOMAIN to the store’s address.');
    try {
      if (privateToken && connection.mode === 'live') {
        let buyerIp: string | undefined;
        try {
          buyerIp = event.getClientAddress?.();
        } catch {
          buyerIp = undefined;
        }
        return createServerStorefrontClient(connection, { privateToken, ...(buyerIp ? { buyerIp } : {}) });
      }
      return createStorefrontClient(connection);
    } catch {
      return refuse(503, 'This site’s Shopify connection cannot be used.');
    }
  };

  const products: ShopifyProxyHandler = async (event) => {
    const client = clientFor(event);
    if (client instanceof Response) return client;
    const q = event.url.searchParams;
    const first = q.has('first') ? Number(q.get('first')) : 20;
    if (!Number.isInteger(first) || first < 1 || first > 50) return refuse(400, 'first is a whole number from 1 to 50.');
    const after = q.get('after');
    if (after !== null && (!after || after.length > MAX_CURSOR)) return refuse(400, 'after is a page’s end cursor.');
    try {
      return answer(await client.listProducts({ first, after, signal: event.request.signal }));
    } catch (e) {
      return failed(e);
    }
  };

  const product: ShopifyProxyHandler = async (event) => {
    const client = clientFor(event);
    if (client instanceof Response) return client;
    const q = event.url.searchParams;
    const handle = q.get('handle');
    const id = q.get('id');
    if ((handle === null) === (id === null)) return refuse(400, 'Name the product by its handle or its id, one of the two.');
    if (handle !== null && !isShopifyHandle(handle)) return refuse(400, 'That is not a product’s handle.');
    if (id !== null && !isShopifyGid(id, 'Product')) return refuse(400, 'That is not a product’s ID.');
    try {
      const found = await client.getProduct(
        handle !== null ? { handle, signal: event.request.signal } : { id: id!, signal: event.request.signal }
      );
      return found ? answer(found) : refuse(404, 'The store has no such product.');
    } catch (e) {
      return failed(e);
    }
  };

  const cart: ShopifyProxyHandler = async (event) => {
    const { request, url } = event;
    // Same site only: a cross-site page can send JSON only once a CORS preflight this never answers lets it.
    if ((request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() !== 'application/json')
      return refuse(415, 'Send JSON.');
    const origin = request.headers.get('origin');
    if (origin !== null && origin !== url.origin) return refuse(403, 'Not from this site.');
    const client = clientFor(event);
    if (client instanceof Response) return client;
    const text = await boundedBody(request, MAX_BODY);
    if (text === null) return refuse(413, 'The request is too large.');
    let body: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      body = parsed as Record<string, unknown>;
    } catch {
      return refuse(400, 'Send a JSON object.');
    }
    const signal = request.signal;
    const kept = readCookie(request, cookieName(connection));
    const cartId = isShopifyGid(kept, 'Cart') ? kept : null;
    const told = (list: CartMutationResult['userErrors'] | CartMutationResult['warnings']) =>
      list.map(({ code, message }) => ({ code, message: withoutCartIds(message) }));
    /**
     * The answer: the cart, with every line, and what Shopify said of the change. The cookie is set to the cart there is,
     * cleared only when the store says it no longer has the visitor's (`gone`), and otherwise left as it is.
     */
    const stale = otherCartCookies(request, connection);
    /** `made`: answering a change already made, which a later page that can't be read never turns into a failure. */
    const reply = async (
      c: Cart | null,
      extra: Pick<CartMutationResult, 'userErrors' | 'warnings'> = { userErrors: [], warnings: [] },
      gone = false,
      made = false
    ) => {
      const whole = c ? await wholeCart(client, c, signal, made) : null;
      const cookie = whole ? cartCookie(connection, url, whole.id) : gone ? cartCookie(connection, url, null) : null;
      const out = answer({
        cart: whole ? projectCart(whole, connection) : null,
        userErrors: told(extra.userErrors),
        warnings: told(extra.warnings)
      });
      if (cookie) out.headers.append('set-cookie', cookie);
      // Another store's cart goes with the first answer that sees it.
      for (const name of stale)
        out.headers.append('set-cookie', `${name}=; HttpOnly; SameSite=Lax; Max-Age=0${url.protocol === 'https:' ? '; Secure' : ''}`);
      return out;
    };
    try {
      switch (body.action) {
        case 'get': {
          if (!cartId) return await reply(null);
          const now = await client.getCart(cartId, { signal });
          return await reply(now, undefined, !now);
        }
        case 'add': {
          const lines = variantLines(body.lines, 1);
          if (!lines) return refuse(400, `lines is a list of up to ${MAX_LINES} { merchandiseId, quantity } of the store’s variants.`);
          if (!cartId) {
            const made = await client.createCart({ lines }, { signal });
            return await reply(made.cart, made, false, true);
          }
          const r = await client.addLines(cartId, lines, { signal });
          if (r.cart) return await reply(r.cart, r, false, true);
          // Refused: the cart stays as it was, unless the store no longer has it, when one starts again.
          const now = await client.getCart(cartId, { signal });
          if (now) return await reply(now, r);
          const made = await client.createCart({ lines }, { signal });
          return await (made.cart ? reply(made.cart, made, false, true) : reply(null, made, true));
        }
        case 'update':
        case 'remove': {
          if (!cartId) return refuse(409, 'There is no cart yet.');
          const wanted =
            body.action === 'update'
              ? variantLines(body.lines, 0)
              : variantLines(
                  Array.isArray(body.merchandiseIds) ? body.merchandiseIds.map((merchandiseId) => ({ merchandiseId, quantity: 0 })) : null,
                  0
                );
          if (!wanted)
            return refuse(
              400,
              body.action === 'update'
                ? 'lines is a list of { merchandiseId, quantity }.'
                : 'merchandiseIds is a list of the store’s variant IDs.'
            );
          const found = await client.getCart(cartId, { signal });
          if (!found) return await reply(null, undefined, true);
          const now = await wholeCart(client, found, signal);
          // Each variant's line in this cart: a line ID (which names its cart's key) never comes from the request.
          const lineOf = new Map(now.lines.nodes.map((l) => [l.merchandise.id, l.id]));
          const missing = wanted.find((w) => !lineOf.has(w.merchandiseId));
          if (missing) return refuse(404, 'The cart has no line for that variant.');
          const r =
            body.action === 'update'
              ? await client.updateLines(
                  cartId,
                  wanted.map((w) => ({ id: lineOf.get(w.merchandiseId)!, quantity: w.quantity })),
                  { signal }
                )
              : await client.removeLines(
                  cartId,
                  wanted.map((w) => lineOf.get(w.merchandiseId)!),
                  { signal }
                );
          // Refused: the cart as it was.
          return await reply(r.cart ?? now, r, false, !!r.cart);
        }
        default:
          return refuse(400, 'action is get, add, update or remove.');
      }
    } catch (e) {
      return failed(e);
    }
  };

  return { products, product, cart };
}
