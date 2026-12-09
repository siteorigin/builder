import type { ProjectState } from '@shared/types';
import { isShopifyConnection, type ShopifyConnection } from '@shared/shopify/connection';
import { runsOnNode } from '@shared/deploy-target';
import { siteMount } from '@shared/public-url';
import { stableHash } from '@shared/ids';
import { VISITOR_TEXT_KEYS } from '@shared/visitor-text';

/**
 * The buyer's cart on a website connected to a Shopify store (#3221): one cart every page shares, a Cart button in the
 * shared header with the number of items in it, a slide-over Cart drawer, a /cart/ page, and the handoff to Shopify's
 * own checkout. The cart itself is the Shopify library's (src/shared/shopify/cart.ts); this writes the website's side:
 *
 * - RUNTIME_DIR/shopify-cart.svelte.js: the cart of each page, made once by the layout and shared through Svelte's
 *   context, for the header, the drawer, the /cart/ page and the store's product components alike (getShopifyCart());
 * - the drawer, and what it shows (also the /cart/ page's);
 * - on a website with a server, an endpoint that keeps the cart's ID in an HttpOnly cookie, so the browser's code never
 *   holds it; a static website keeps it in the browser's storage, under a key of its own.
 *
 * The editor's preview has a cart of its own (its own key, in the browser, whatever the site runs on) and never checks
 * out; nor does a Mock.shop demo store, whose checkout is labelled a demo.
 */

export const SHOPIFY_CART_FILE = 'shopify-cart.svelte.js';
export const CART_DRAWER_FILE = 'ShopifyCartDrawer.svelte';
export const CART_CONTENTS_FILE = 'ShopifyCartContents.svelte';
/** The cart page, at /cart/ on a site that sells, unless one of the site's own pages is there. */
export const CART_PAGE_FILE = 'src/routes/cart/+page.svelte';
export const CART_ROUTE = '/cart/';
/** The endpoint of a website with a server that keeps the cart's ID. */
export const CART_ENDPOINT_FILE = 'src/routes/api/siteorigin/cart/+server.js';
export const CART_ENDPOINT = '/api/siteorigin/cart';
/** The drawer's ID, which the header's Cart button names as what it opens. */
export const CART_DRAWER_ID = 'so-cart';

/** The visitor text the cart says, which only a site that sells is given. */
export const CART_TEXT_KEYS: readonly string[] = VISITOR_TEXT_KEYS.filter((k) => k.startsWith('cart'));

/** The site's Shopify connection, while it can be used: a site with one sells, and has the cart. */
export const shopifyConnectionOf = (state: ProjectState): ShopifyConnection | null =>
  isShopifyConnection(state.site.shopify) ? state.site.shopify : null;

/** Whether the site sells from a Shopify store, and so has the cart. */
export const sellsOnline = (state: ProjectState): boolean => shopifyConnectionOf(state) !== null;

/** The connection as the website's code holds it: what the check let through, and nothing else. */
export function publicConnection(c: ShopifyConnection): ShopifyConnection {
  return {
    connectionId: c.connectionId,
    provider: 'shopify',
    mode: c.mode,
    shopDomain: c.shopDomain,
    apiVersion: c.apiVersion,
    ...(c.publicToken ? { publicToken: c.publicToken } : {}),
    ...(c.market ? { market: { country: c.market.country, language: c.market.language } } : {})
  };
}

/**
 * Where a static website's browser keeps the cart's ID: one key per project, the path it is published under and the
 * store, so a staging copy at another path of the same origin, or another store, never shares the buyer's cart. The
 * editor's preview keeps its own, apart from any published copy's.
 */
export function cartStorageKey(state: ProjectState, preview: boolean): string {
  const c = shopifyConnectionOf(state);
  return `so-cart${preview ? '-preview' : ''}:${state.manifest.projectId}:${siteMount(state.site)}:${c ? `${c.connectionId}@${c.shopDomain}` : ''}`;
}

/** The cookie a website with a server keeps the cart's ID in: named for the project and the store, as the key is. */
export const cartCookieName = (state: ProjectState): string => `so-cart-${stableHash(cartStorageKey(state, false))}`;

/**
 * The cookie the buyer's market is kept in (#3223, ./shopify-market): named for the project, the path it is published
 * under and the store, as the cart's is, and read by the website's pages and its server alike.
 */
export const marketCookieName = (state: ProjectState): string => `so-market-${stableHash(cartStorageKey(state, false))}`;

/** Whether this website keeps the cart's ID on its server: a published website with a server. */
export const keepsCartOnServer = (state: ProjectState, instrument: boolean): boolean =>
  !instrument && sellsOnline(state) && runsOnNode(state.site);

/**
 * What the layout gives the cart (provideShopifyCart), as JavaScript source: the store, where the ID is kept, how
 * checkout goes, the cart page's address, and (`market`, source of a function) the buyer's market a static website's
 * cart asks in. `resolve` is $app/paths', in scope in the layout.
 */
export function cartConfigJs(state: ProjectState, instrument: boolean, cartPage: boolean, market = 'null'): string {
  const c = shopifyConnectionOf(state)!;
  const checkout = instrument ? 'preview' : c.mode === 'mock' ? 'demo' : 'live';
  const endpoint = keepsCartOnServer(state, instrument) ? `resolve(${JSON.stringify(CART_ENDPOINT)})` : 'null';
  return `{ connection: ${JSON.stringify(publicConnection(c))}, storageKey: ${JSON.stringify(cartStorageKey(state, instrument))}, endpoint: ${endpoint}, checkout: ${JSON.stringify(checkout)}, cartPage: ${cartPage ? `resolve(${JSON.stringify(CART_ROUTE)})` : 'null'}, market: ${market} }`;
}

/**
 * The cart's rules, appended to site.css: the header's Cart button (sized and placed as the Light/Dark switch is, just
 * before it), the drawer, and what it and the /cart/ page show. They add no weight (`:where`), so a theme's own win.
 */
export const SHOPIFY_CART_CSS = `/* The cart (runtime/${SHOPIFY_CART_FILE}): the header's Cart button, the drawer and the /cart/ page. */
:where(.so-cart-button) { position: relative; display: inline-flex; flex: none; align-items: center; justify-content: center; width: 44px; height: 44px; margin: 0; margin-inline-start: auto; padding: 0; border: 0; border-radius: var(--so-radius-md, 8px); background: transparent; color: inherit; cursor: pointer; }
:where(.so-cart-button + .so-theme-toggle) { margin-inline-start: 0; }
:where(.so-cart-button:hover) { background: color-mix(in srgb, currentColor 8%, transparent); }
:where(.so-cart-button:focus-visible) { outline: 2px solid var(--so-color-focus, Highlight); outline-offset: 2px; }
:where(.so-cart-button svg) { width: 22px; height: 22px; }
:where(.so-cart-button__count) { position: absolute; inset-block-start: 2px; inset-inline-end: 0; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; background: var(--so-btn-bg, var(--so-color-text, CanvasText)); color: var(--so-btn-fg, var(--so-color-background, Canvas)); font-size: 11px; font-weight: 600; line-height: 18px; text-align: center; }
:where(.so-cart-button__count:empty) { display: none; }
:where(.so-cart-drawer) { position: fixed; inset: 0 0 0 auto; width: min(26rem, 100vw); max-width: 100vw; height: 100dvh; max-height: 100dvh; margin: 0; margin-inline-start: auto; padding: 0; border: 0; background: var(--so-color-background, Canvas); color: var(--so-color-text, CanvasText); box-shadow: 0 0 2rem rgb(0 0 0 / 0.2); }
:where(.so-cart-drawer::backdrop) { background: rgb(0 0 0 / 0.4); }
:where(.so-cart-drawer__panel) { display: flex; flex-direction: column; min-height: 100%; }
:where(.so-cart-drawer__head) { display: flex; align-items: center; justify-content: space-between; gap: var(--so-space-sm, 0.75rem); padding: var(--so-space-sm, 0.75rem) var(--so-space-md, 1rem); border-block-end: 1px solid var(--so-color-border, color-mix(in srgb, currentColor 20%, transparent)); }
:where(.so-cart-drawer__title) { margin: 0; font-size: 1.25rem; }
:where(.so-cart-drawer__close) { display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px; border: 0; border-radius: var(--so-radius-md, 8px); background: transparent; color: inherit; cursor: pointer; }
:where(.so-cart-drawer__close svg) { width: 20px; height: 20px; }
:where(.so-cart-drawer .so-cart) { flex: 1; padding: var(--so-space-md, 1rem); }
:where(.so-cart) { display: flex; flex-direction: column; gap: var(--so-space-md, 1rem); }
:where(.so-cart-page) { max-width: 48rem; margin-inline: auto; padding: var(--so-space-lg, 2rem) var(--so-space-md, 1rem); }
:where(.so-cart__notice) { margin: 0; padding: 0.5rem 0.75rem; border-inline-start: 3px solid currentColor; background: color-mix(in srgb, currentColor 6%, transparent); }
:where(.so-cart__empty, .so-cart__note) { margin: 0; color: color-mix(in srgb, currentColor 75%, transparent); }
:where(.so-cart__lines) { display: flex; flex-direction: column; gap: var(--so-space-md, 1rem); margin: 0; padding: 0; list-style: none; }
:where(.so-cart__line) { display: grid; grid-template-columns: 4rem 1fr; gap: var(--so-space-sm, 0.75rem); }
:where(.so-cart__image) { display: block; width: 4rem; height: 4rem; border-radius: var(--so-radius-md, 8px); background: color-mix(in srgb, currentColor 8%, transparent); object-fit: cover; }
:where(.so-cart__details) { display: flex; flex-direction: column; gap: 0.25rem; min-width: 0; }
:where(.so-cart__title, .so-cart__variant, .so-cart__price) { margin: 0; }
:where(.so-cart__title) { font-weight: 600; }
:where(.so-cart__variant) { font-size: 0.875rem; color: color-mix(in srgb, currentColor 75%, transparent); }
:where(.so-cart__actions) { display: flex; flex-wrap: wrap; align-items: center; gap: var(--so-space-sm, 0.75rem); }
:where(.so-cart__quantity) { display: inline-flex; align-items: center; border: 1px solid var(--so-color-control-edge, color-mix(in srgb, currentColor 52%, transparent)); border-radius: var(--so-radius-md, 8px); }
:where(.so-cart__quantity button, .so-cart__remove, .so-cart__code button) { min-width: 44px; min-height: 44px; border: 0; background: transparent; color: inherit; font: inherit; cursor: pointer; }
:where(.so-cart__unavailable) { display: flex; flex-direction: column; gap: var(--so-space-sm, 0.75rem); padding-block-start: var(--so-space-md, 1rem); border-block-start: 1px solid var(--so-color-border, color-mix(in srgb, currentColor 20%, transparent)); }
:where(.so-cart__line--unavailable .so-cart__image) { opacity: 0.55; }
:where(.so-cart__status) { margin: 0; font-size: 0.875rem; font-weight: 600; }
:where(.so-cart__remove) { display: inline-flex; align-items: center; justify-content: center; border-radius: var(--so-radius-md, 8px); }
:where(.so-cart__count) { min-width: 2ch; text-align: center; font-variant-numeric: tabular-nums; }
:where(.so-cart__discount) { display: flex; flex-wrap: wrap; align-items: end; gap: var(--so-space-xs, 0.5rem); }
:where(.so-cart__discount label) { flex: 1 0 100%; font-size: 0.875rem; }
:where(.so-cart__discount input) { flex: 1 1 10rem; min-height: 44px; padding: 0.5rem 0.75rem; border: 1px solid var(--so-color-control-edge, color-mix(in srgb, currentColor 52%, transparent)); border-radius: var(--so-radius-md, 8px); background: transparent; color: inherit; font: inherit; }
:where(.so-cart__codes) { display: flex; flex-wrap: wrap; gap: var(--so-space-xs, 0.5rem); margin: 0; padding: 0; list-style: none; }
:where(.so-cart__code) { display: inline-flex; align-items: center; gap: 0.25rem; padding-inline-start: 0.75rem; border-radius: 999px; background: color-mix(in srgb, currentColor 8%, transparent); }
:where(.so-cart__code--refused) { text-decoration: line-through; }
:where(.so-cart__totals) { display: grid; gap: 0.25rem; margin: 0; }
:where(.so-cart__totals div) { display: flex; justify-content: space-between; gap: var(--so-space-sm, 0.75rem); }
:where(.so-cart__totals dt, .so-cart__totals dd) { margin: 0; }
:where(.so-cart__totals .so-cart__total) { font-size: 1.125rem; font-weight: 600; }
:where(.so-cart__checkout) { width: 100%; min-height: 48px; }
:where(.so-cart button:focus-visible, .so-cart a:focus-visible, .so-cart input:focus-visible, .so-cart-drawer__close:focus-visible) { outline: 2px solid var(--so-color-focus, Highlight); outline-offset: 2px; }
:where(.so-cart button:disabled) { cursor: not-allowed; opacity: 0.55; }
@media (prefers-reduced-motion: no-preference) { :where(.so-cart-drawer[open]) { animation: so-cart-in 0.2s ease-out; } }
@keyframes so-cart-in { from { transform: translateX(100%); } }
:where(:dir(rtl) .so-cart-drawer[open]) { animation-name: so-cart-in-rtl; }
@keyframes so-cart-in-rtl { from { transform: translateX(-100%); } }
@media print { .so-cart-button, .so-cart-drawer { display: none !important; } }
`;

/**
 * The cart's module, as plain portable source: the cart each page shares (provideShopifyCart, getShopifyCart), the
 * header's Cart button (startCartButton), and the words for what the cart tells the buyer (cartNoticeText).
 */
export const SHOPIFY_CART_JS = `// Generated by SiteOrigin Builder. Do not edit: changes are overwritten.
/**
 * The buyer's cart, which every page of the website shares (#3221). The layout makes it once (provideShopifyCart),
 * and every component on the page reaches it with getShopifyCart() while it starts: the header's Cart button, the
 * drawer, the /cart/ page, and the store's product components. Its changes go to Shopify one at a time, in the order
 * they were asked for (../shopify/cart.ts), and \`cart.state\` is always the cart Shopify last answered with.
 *
 * A product component adds to it from a click:
 *
 *	const cart = getShopifyCart();
 *	async function add() {
 *		const outcome = await cart.add(variantId, quantity);
 *		if (outcome.ok) cart.show();
 *	}
 *
 * The cart's ID never reaches this code on a website with a server: its endpoint keeps it in an HttpOnly cookie. A
 * static website keeps it, and only it, in the browser's storage.
 */
import { getContext, onMount, setContext } from 'svelte';
import { cartController, cartService, createStorefrontClient, StorefrontError } from '../shopify/index';
import { fill } from './visitor-text.js';

const KEY = Symbol.for('siteorigin.shopify-cart');

/** The cart of the page, or undefined on a site that sells nothing. Called while a component starts. */
export function getShopifyCart() {
	return getContext(KEY);
}

const START = Object.freeze({ ready: false, cart: null, pending: 0, stale: false, checkingOut: false, notice: null, unsold: {}, revision: 0 });
const NOT_YET = Object.freeze({ ok: false, reason: 'failed', messages: [] });

/**
 * The browser's storage, for the cart's ID and its mark (tabs, below), as the tabs of the website last left them. The
 * Web Lock that lets a tab change the cart can reach it a moment before what the tab before it wrote to localStorage
 * does (they travel apart), and read then, localStorage shows no cart where one was just made: a second would be made
 * beside it, and the buyer would lose the other tab's lines. So, while it holds the lock, a tab also keeps what it
 * writes in IndexedDB, whose transactions every tab sees in order, and lets go only once that is done; the next tab
 * reads it there first (begin) and goes by it until it lets go (end). Where IndexedDB can't be used, or answers too
 * slowly, it is localStorage alone. The mark counts the cart's changes (\`{count}.{random word}\`), so a record behind
 * what the page's localStorage shows, left by a turn that could not keep it there (IndexedDB failed, or the tab closed
 * first), is told apart and goes unused. Calls throw as localStorage's do.
 */
/** How many changes a mark counts (0 for none). */
const changeCount = (mark) => parseInt(mark ?? '', 10) || 0;

function sharedStorage(key) {
	const WAIT = 2000;
	const MARK = key + ':changed';
	/** The database, opened once (null: none to use), whether a turn is using it, and whether the page is done with it. */
	let db = null;
	let active = false;
	let closed = false;
	/** During a turn: what the database holds, with what this turn wrote over it (null: localStorage alone). */
	let held = null;
	let writes = Promise.resolve();
	/**
	 * What \`start\` comes to, or \`fallback\` if it throws, fails or takes longer than WAIT. \`start\` is given \`done\`, which
	 * says whether the value given it was taken, and \`fail\`.
	 */
	const settle = (start, fallback) =>
		new Promise((resolve) => {
			let over = false;
			const done = (value) => {
				if (over) return false;
				over = true;
				clearTimeout(timer);
				resolve(value);
				return true;
			};
			const timer = setTimeout(() => done(fallback), WAIT);
			try {
				start(done, () => done(fallback));
			} catch {
				done(fallback);
			}
		});
	// One that can't be opened stays so for the page: its turns go by localStorage alone, without waiting on it again.
	const open = () =>
		(db ??= settle((done, fail) => {
			const request = indexedDB.open('so-cart', 1);
			request.onupgradeneeded = () => request.result.createObjectStore('tabs');
			request.onsuccess = () => {
				const opened = request.result;
				if (done(opened)) {
					opened.onversionchange = () => {
						opened.close();
						db = null;
					};
					return;
				}
				// Opened after it was given up on: not kept.
				opened.close();
			};
			request.onerror = fail;
			request.onblocked = fail;
		}, null));
	/** What the database holds for this cart: an object (empty: nothing yet), or null when it can't be read. */
	const read = async () => {
		const opened = await open();
		if (!opened) return null;
		return settle((done, fail) => {
			const request = opened.transaction('tabs', 'readonly').objectStore('tabs').get(key);
			request.onsuccess = () => done({ ...(request.result ?? {}) });
			request.onerror = fail;
		}, null);
	};
	/** Keeps \`values\` as this cart's, once the transaction is done; one that fails leaves none, so no tab goes by it. */
	const write = async (values) => {
		const opened = await open();
		if (!opened) return;
		const kept = await settle((done, fail) => {
			const t = opened.transaction('tabs', 'readwrite');
			t.objectStore('tabs').put(values, key);
			t.oncomplete = () => done(true);
			t.onerror = t.onabort = fail;
		}, false);
		if (!kept)
			await settle((done, fail) => {
				const t = opened.transaction('tabs', 'readwrite');
				t.objectStore('tabs').delete(key);
				t.oncomplete = () => done(true);
				t.onerror = t.onabort = fail;
			}, false);
	};
	const keep = () => {
		const values = { ...held };
		writes = writes.then(() => write(values));
	};
	const shut = () => {
		db?.then((opened) => opened?.close());
		db = null;
	};
	return {
		// An ID the record does not hold is taken from localStorage when it has one: one cleared is a cart Shopify said is
		// gone, so it costs one request more at most, where a record that missed a newer ID would make a second cart.
		getItem(name) {
			return held?.[name] ?? localStorage.getItem(name);
		},
		setItem(name, value) {
			localStorage.setItem(name, value);
			if (!held) return;
			held[name] = value;
			keep();
		},
		removeItem(name) {
			localStorage.removeItem(name);
			if (!held) return;
			held[name] = null;
			keep();
		},
		/** The lock is this tab's: what the tab before it kept is read, unless the page's own localStorage is later. */
		async begin() {
			active = true;
			const record = await read();
			let mine = null;
			try {
				mine = localStorage.getItem(MARK);
			} catch {
				// No storage: the record alone.
			}
			// A record behind localStorage is replaced by what this turn writes.
			held = record && (changeCount(record[MARK]) >= changeCount(mine) ? record : {});
		},
		/** The lock is about to go: what this tab wrote is kept first. */
		async end() {
			await writes;
			held = null;
			active = false;
			if (closed) shut();
		},
		/** The page is done: the database is closed once no turn is using it (one still queued opens it again). */
		close() {
			closed = true;
			if (!active) shut();
		}
	};
}

/**
 * Where the browser keeps the cart's ID: in its storage, or for this page alone where storage is refused. Once storage
 * refuses a change (full), the page keeps its cart to itself until the key is free or its own again: it never goes
 * back to an ID it has moved on from, and never writes its own over a cart another tab has kept there since.
 */
function storedId(key, storage) {
	let kept = null;
	let own = false;
	return {
		get() {
			if (own) return kept;
			try {
				return storage.getItem(key);
			} catch {
				return kept;
			}
		},
		set(id) {
			kept = id;
			try {
				const there = storage.getItem(key);
				if (own && there !== null && there !== id) return;
				storage.setItem(key, id);
				own = false;
			} catch {
				own = true;
			}
		},
		clear() {
			kept = null;
			if (own) return;
			try {
				storage.removeItem(key);
			} catch {
				own = true;
			}
		}
	};
}

/**
 * How the website's tabs keep to one cart: each piece of the cart's work runs while no other tab runs one (a Web
 * Lock, where the browser has them), and a change leaves a mark in the browser's storage, a random word with nothing
 * of the cart in it. Another tab sees the mark change (the storage event) and reads the cart again, and a tab about to
 * change the cart reads it first when the mark is not the one it last saw. While a tab holds the lock, it reads the
 * cart's ID and mark as the tab before it left them (sharedStorage), however late localStorage brings them.
 */
function tabs(key, storage) {
	const MARK = key + ':changed';
	const mark = () => {
		try {
			return storage.getItem(MARK);
		} catch {
			return null;
		}
	};
	let seen = mark();
	const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
	return {
		mark: MARK,
		// A lock the browser refuses (a sandboxed frame) leaves the work to run on its own, as without locks.
		exclusive: locks
			? (work) => {
					let entered = false;
					return locks
						.request(key, async () => {
							entered = true;
							await storage.begin();
							try {
								return await work();
							} finally {
								await storage.end();
							}
						})
						.catch((e) => {
							if (entered) throw e;
							return work();
						});
				}
			: undefined,
		changedElsewhere: () => mark() !== seen,
		/** Wraps the cart's runner: a change leaves a new mark, and a reading means this tab has seen the latest. */
		wrap: (run) => async (command) => {
			const changes = command.type !== 'read' && command.type !== 'checkout';
			const before = mark();
			try {
				const answer = await run(command);
				// A reading that came back has seen the cart as the mark before it says; one that failed has seen nothing.
				if (!changes) seen = before;
				return answer;
			} finally {
				// A change, answered or not, may have been made: the other tabs are told.
				if (changes) {
					seen = \`\${changeCount(mark()) + 1}.\${Math.random().toString(36).slice(2)}\`;
					try {
						storage.setItem(MARK, seen);
					} catch {
						// No storage: the tab keeps to itself.
					}
				}
			}
		}
	};
}

const KINDS = new Set(['aborted', 'timeout', 'network', 'throttled', 'security-rejection', 'unauthorized', 'shop-unavailable', 'storefront-locked', 'not-found', 'server', 'http', 'graphql', 'invalid-response']);

/** The cart's commands, sent to the website's own endpoint, which keeps the cart's ID. */
function endpointRunner(endpoint) {
	return async (command) => {
		let response;
		try {
			response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(command), credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(20000) });
		} catch (e) {
			throw new StorefrontError(e && e.name === 'TimeoutError' ? 'timeout' : 'network', 'Cart', 'The cart could not be reached.');
		}
		let body = null;
		try {
			body = await response.json();
		} catch {
			body = null;
		}
		if (response.ok && body && typeof body === 'object' && 'cart' in body) return body;
		const kind = body && KINDS.has(body.error) ? body.error : response.status >= 500 ? 'server' : response.status === 429 ? 'throttled' : response.ok ? 'invalid-response' : 'http';
		throw new StorefrontError(kind, 'Cart', 'The cart could not be changed.');
	};
}

/**
 * Makes the page's cart and shares it with every component inside the layout: called once, while the layout starts.
 * It reads the buyer's cart once the page runs in the browser, and keeps up with it as the buyer comes back to the
 * page (Back from checkout, another tab).
 */
export function provideShopifyCart(config) {
	let state = $state.raw(START);
	let open = $state(false);
	let controller = null;
	const call = (f) => (controller ? f(controller) : Promise.resolve(NOT_YET));
	const cart = {
		/** The cart as Shopify last answered with it, and what is waiting (see ../shopify/cart.ts, CartState). */
		get state() {
			return state;
		},
		/** Whether the drawer is open. */
		get isOpen() {
			return open;
		},
		/** Whether checkout can be asked for now: a whole cart with items to buy, nothing waiting. */
		get canCheckout() {
			return !!controller && controller.canCheckout(state);
		},
		/** How checkout goes: 'live' (Shopify's), 'demo' (a Mock.shop store's, simulated) or 'preview' (none, in the editor). */
		checkoutMode: config.checkout,
		/** The cart page's address, or null when the site has a page of its own there. */
		cartPage: config.cartPage,
		add: (merchandiseId, quantity = 1) => call((c) => c.add(merchandiseId, quantity)),
		setQuantity: (lineId, quantity) => call((c) => c.setQuantity(lineId, quantity)),
		changeQuantity: (lineId, delta) => call((c) => c.changeQuantity(lineId, delta)),
		remove: (lineId) => call((c) => c.remove(lineId)),
		setDiscountCodes: (codes) => call((c) => c.setDiscountCodes(codes)),
		applyDiscountCode: (code) => call((c) => c.applyDiscountCode(code)),
		removeDiscountCode: (code) => call((c) => c.removeDiscountCode(code)),
		setBuyerIdentity: (identity) => call((c) => c.setBuyerIdentity(identity)),
		/** Moves the cart to another country's market (see ../shopify/cart.ts, changeCountry); \`moved\` runs once it is there. */
		changeCountry: (countryCode, moved, still) => call((c) => c.changeCountry(countryCode, moved, still)),
		refresh: () => call((c) => c.refresh()),
		checkout: () => call((c) => c.checkout()),
		show() {
			open = true;
		},
		hide() {
			open = false;
		}
	};
	setContext(KEY, cart);
	onMount(() => {
		// A static website's cart asks Shopify itself, in the buyer's market when each command is sent, and makes a new cart
		// in that market's country; a website with a server's endpoint reads the market from its cookie.
		const storage = sharedStorage(config.storageKey);
		const ids = storedId(config.storageKey, storage);
		const run = config.endpoint
			? endpointRunner(config.endpoint)
			: (command, signal) => {
					const market = config.market?.() ?? undefined;
					return cartService(createStorefrontClient(config.connection, { market }), ids, { connection: config.connection, siteHost: location.hostname, country: market?.country })(command, signal);
				};
		const shared = tabs(config.storageKey, storage);
		controller = cartController({ run: shared.wrap(run), checkout: config.checkout, navigate: (url) => location.assign(url), exclusive: shared.exclusive, changedElsewhere: shared.changedElsewhere });
		const own = controller;
		const stop = own.subscribe((s) => (state = s));
		own.restore();
		// The cart changed in another tab of the site (its mark, or a static website's cart ID, changed in storage), or
		// the buyer comes back to this one: read it again.
		const stored = (event) => {
			if (event.key !== null && event.key !== shared.mark && event.key !== config.storageKey) return;
			try {
				if (event.storageArea !== localStorage) return;
			} catch {
				return;
			}
			own.refresh();
		};
		const shown = () => {
			if (document.visibilityState === 'visible') own.refresh();
		};
		// Back from checkout to a page the browser kept: the cart may have been checked out.
		const returned = (event) => {
			if (event.persisted) own.resume();
		};
		addEventListener('storage', stored);
		document.addEventListener('visibilitychange', shown);
		addEventListener('pageshow', returned);
		return () => {
			removeEventListener('storage', stored);
			document.removeEventListener('visibilitychange', shown);
			removeEventListener('pageshow', returned);
			stop();
			own.dispose();
			storage.close();
			if (controller === own) controller = null;
		};
	});
	return cart;
}

/** What the cart tells the buyer of \`notice\` (CartState's), in the page's words \`text\`; empty for none. */
export function cartNoticeText(notice, text) {
	if (!notice) return '';
	switch (notice.kind) {
		case 'added':
			return text.cartAdded;
		case 'updated':
			return text.cartUpdated;
		case 'removed':
			return text.cartRemoved;
		case 'expired':
			return text.cartExpired;
		case 'unconfirmed':
			return text.cartUnconfirmed;
		case 'incomplete':
			return text.cartIncomplete;
		case 'checkout-failed':
			return text.cartCheckoutFailed;
		case 'demo-checkout':
			return text.cartDemoNote;
		case 'preview-checkout':
			return text.cartPreviewNote;
		case 'discount-applied':
			return notice.codes.map((code) => fill(text.cartDiscountApplied, { code })).join(' ');
		case 'discount-refused':
			return notice.codes.map((code) => fill(text.cartDiscountRefused, { code })).join(' ');
		case 'refused':
		case 'warning':
			return notice.messages.join(' ') || text.cartFailed;
		case 'market':
			return (
				[
					notice.currency ? fill(text.cartMarketCurrency, { currency: notice.currency }) : '',
					...notice.unavailable.map((item) => fill(text.cartMarketUnavailable, { item })),
					...notice.repriced.map((item) => fill(text.cartMarketRepriced, { item })),
					...notice.messages
				]
					.filter(Boolean)
					.join(' ') || text.cartUpdated
			);
		default:
			return text.cartFailed;
	}
}

const ICON =
	'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
	'<path d="M5 8h14l-1.2 12H6.2L5 8z" /><path d="M9 8V7a3 3 0 0 1 6 0v1" />' +
	'</svg>';

/** The shared header: the first header landmark before the page's main content. A page's own header is inside it. */
function sharedHeader() {
	const main = document.getElementById('main');
	for (const el of document.querySelectorAll('header, [role="banner"]')) {
		if (!main || (!main.contains(el) && el.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING)) return el;
	}
	return null;
}

/**
 * Puts the Cart button in the shared header, with the number of items in the cart, and keeps it there; \`label(n)\`
 * gives its name for n items in the language of the page. It opens the drawer. The returned function takes it away.
 * Nothing shows on a page without the header.
 */
export function startCartButton(cart, label) {
	const button = document.createElement('button');
	button.type = 'button';
	button.className = 'so-cart-button';
	button.setAttribute('aria-haspopup', 'dialog');
	button.setAttribute('aria-controls', ${JSON.stringify(CART_DRAWER_ID)});
	button.innerHTML = ICON + '<span class="so-cart-button__count" aria-hidden="true"></span>';
	const count = button.lastChild;
	// In a header with a brand row, it sits just before the Light/Dark switch, else before the phone menu button;
	// otherwise at the end. Each keeps its own place, so neither moves the other.
	const place = () => {
		const header = sharedHeader();
		if (!header) return button.remove();
		const row = header.querySelector('.so-header__inner');
		const next = row?.querySelector(':scope > .so-theme-toggle') ?? row?.querySelector(':scope > .so-header__menu');
		if (row && next) {
			if (button.nextElementSibling !== next) row.insertBefore(button, next);
		} else if (!header.contains(button)) (row ?? header).append(button);
	};
	place();
	// A header drawn afresh takes the button with it: it goes into the new one.
	const watch = new MutationObserver(() => {
		if (!button.isConnected) place();
	});
	watch.observe(document.body, { childList: true, subtree: true });
	const press = () => cart.show();
	button.addEventListener('click', press);
	// The count and the name follow the cart; the page's own state is only read here, never written.
	const stop = $effect.root(() => {
		$effect(() => {
			const n = cart.state.cart?.totalQuantity ?? 0;
			button.setAttribute('aria-label', label(n));
			button.setAttribute('aria-expanded', String(cart.isOpen));
			count.textContent = n > 99 ? '99+' : n > 0 ? String(n) : '';
		});
	});
	return () => {
		stop();
		watch.disconnect();
		button.removeEventListener('click', press);
		button.remove();
	};
}
`;

const REMOVE_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></svg>';
const CLOSE_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>';

/**
 * The drawer: a modal dialog the header's Cart button opens, which keeps focus inside it while open (the browser's own
 * modal dialog), closes with Escape, the close button or a press outside it, and gives focus back to what opened it.
 * What the cart says goes to one live region: the page's while the drawer is closed, so a buyer adding from a product
 * hears it, and the drawer's own while it is open (the rest of the page is out of reach then). Its contents are drawn
 * only while it is open.
 */
export function cartDrawerSvelte(): string {
  return `<script>
	import { afterNavigate } from '$app/navigation';
	import CartContents from './${CART_CONTENTS_FILE}';
	import { cartNoticeText } from './${SHOPIFY_CART_FILE}';
	import { visitorText } from './visitor-text.js';
	let { cart } = $props();
	const text = visitorText();
	let dialog = $state();
	/** What had focus when the drawer opened, to give it back. */
	let opener = null;
	// The drawer follows the cart's isOpen; the dialog's own close (Escape) tells the cart in turn.
	$effect(() => {
		if (!dialog) return;
		if (cart.isOpen && !dialog.open) {
			opener = document.activeElement;
			dialog.showModal();
		} else if (!cart.isOpen && dialog.open) dialog.close();
	});
	function closed() {
		// The close of a drawer opened again meanwhile (an add that opens it) is not the buyer's: it stays open.
		if (dialog.open) return;
		cart.hide();
		const back = opener && opener.isConnected ? opener : document.querySelector('.so-cart-button');
		opener = null;
		back?.focus?.();
	}
	// A press on the backdrop, outside the panel, closes it: one that starts there and ends there, never a drag out of
	// the panel.
	let pressedOutside = false;
	const pressed = (event) => {
		pressedOutside = event.target === dialog;
	};
	const outside = (event) => {
		if (event.target === dialog && pressedOutside) cart.hide();
		pressedOutside = false;
	};
	// Another page closes it; the cart stays as it is.
	afterNavigate(() => cart.hide());
	// Each new notice is said once, even the same words again.
	let said = $state('');
	let last = null;
	let again = false;
	$effect(() => {
		const notice = cart.state.notice;
		if (notice === last) return;
		last = notice;
		again = !again;
		said = cartNoticeText(notice, text()) + (again ? '\\u00a0' : '');
	});
</script>

<p class="so-visually-hidden" role="status">{cart.isOpen ? '' : said}</p>
<dialog bind:this={dialog} id="${CART_DRAWER_ID}" class="so-cart-drawer" aria-labelledby="${CART_DRAWER_ID}-title" onclose={closed} onpointerdown={pressed} onclick={outside}>
	<p class="so-visually-hidden" role="status">{cart.isOpen ? said : ''}</p>
	<div class="so-cart-drawer__panel">
		<div class="so-cart-drawer__head">
			<h2 id="${CART_DRAWER_ID}-title" class="so-cart-drawer__title">{text().cart}</h2>
			<button type="button" class="so-cart-drawer__close" aria-label={text().cartClose} onclick={() => cart.hide()}>${CLOSE_ICON}</button>
		</div>
		{#if cart.isOpen}
			<CartContents {cart} />
		{/if}
	</div>
</dialog>
`;
}

/**
 * What the drawer and the /cart/ page show: every line (its picture, product, variant, quantity with − and +, total
 * and a Remove button), the discount codes and whether each applies, Shopify's own subtotal and total, and Checkout.
 * Checkout waits while a change does; a demo store's says it is a demo. A line Shopify kept at none, since it can no
 * longer sell it (#3556), is listed apart, after a note that lasts as long as such a line does: why it can't be bought
 * (sold out, or not sold in the country the cart moved to), and Remove, with no price or quantity.
 */
export function cartContentsSvelte(): string {
  return `<script>
	import { formatMoney } from '../shopify/index';
	import { cartNoticeText } from './${SHOPIFY_CART_FILE}';
	import { fill, visitorText } from './visitor-text.js';
	/** \`page\`: on the /cart/ page itself, which needs no link to it. */
	let { cart, page = false } = $props();
	const text = visitorText();
	const view = $derived(cart.state.cart);
	const lines = $derived(view?.lines ?? []);
	const buying = $derived(lines.filter((line) => line.quantity > 0));
	const unavailable = $derived(lines.filter((line) => line.quantity === 0));
	const notice = $derived(cartNoticeText(cart.state.notice, text()));
	/** A country's name in the page's language, or its code where the browser has none. */
	function countryName(code) {
		try {
			return new Intl.DisplayNames([document.documentElement.lang || 'en'], { type: 'region' }).of(code) || code;
		} catch {
			return code;
		}
	}
	/** Why a line at none can't be bought: not sold in the country the cart moved to, or sold out. */
	const why = (line) => (cart.state.unsold?.[line.id] ? fill(text().cartNotSoldIn, { country: countryName(cart.state.unsold[line.id]) }) : text().cartSoldOut);
	/** An amount in the page's language, as Shopify gives it. */
	const money = (m) => formatMoney(m, document.documentElement.lang || undefined);
	/** A small copy of a picture from Shopify's CDN. */
	function thumb(url) {
		try {
			const u = new URL(url);
			u.searchParams.set('width', '128');
			return u.href;
		} catch {
			return url;
		}
	}
	const named = (line) => (line.variantTitle ? line.productTitle + ' (' + line.variantTitle + ')' : line.productTitle);
	let code = $state('');
	// Each code is added to, or taken from, the codes the cart has when its turn comes, so quick changes keep each other.
	async function apply(event) {
		event.preventDefault();
		const sent = code;
		if (!sent.trim()) return;
		const outcome = await cart.applyDiscountCode(sent);
		// Only the code sent is cleared: one typed meanwhile stays.
		if (outcome.ok && code === sent) code = '';
	}
	const drop = (gone) => cart.removeDiscountCode(gone);
</script>

<div class="so-cart" aria-busy={cart.state.pending > 0}>
	{#if notice}
		<p class="so-cart__notice">{notice}</p>
	{/if}
	{#if cart.state.stale || (view && !view.complete)}
		<button type="button" class="so-cart__retry" onclick={() => cart.refresh()}>{text().cartRetry}</button>
	{/if}
	{#if !cart.state.ready}
		<p class="so-cart__empty">{text().cartLoading}</p>
	{:else if !lines.length}
		<p class="so-cart__empty">{text().cartEmpty}</p>
	{:else}
		{#if buying.length}
			<ul class="so-cart__lines">
				{#each buying as line (line.id)}
					<li class="so-cart__line">
						{#if line.image}
							<img class="so-cart__image" src={thumb(line.image.url)} alt="" width="64" height="64" loading="lazy" />
						{:else}
							<span class="so-cart__image" aria-hidden="true"></span>
						{/if}
						<div class="so-cart__details">
							<p class="so-cart__title">{line.productTitle}</p>
							{#if line.variantTitle}
								<p class="so-cart__variant">{line.variantTitle}</p>
							{/if}
							<p class="so-cart__price">{money(line.total)}</p>
							<div class="so-cart__actions">
								<div class="so-cart__quantity" role="group" aria-label={fill(text().cartQuantity, { item: named(line) })}>
									<button type="button" aria-label={fill(text().cartDecrease, { item: named(line) })} disabled={cart.state.checkingOut} onclick={() => cart.changeQuantity(line.id, -1)}>−</button>
									<span class="so-cart__count">{line.quantity}</span>
									<button type="button" aria-label={fill(text().cartIncrease, { item: named(line) })} disabled={cart.state.checkingOut} onclick={() => cart.changeQuantity(line.id, 1)}>+</button>
								</div>
								<button type="button" class="so-cart__remove" aria-label={fill(text().cartRemove, { item: named(line) })} disabled={cart.state.checkingOut} onclick={() => cart.remove(line.id)}>${REMOVE_ICON}</button>
							</div>
						</div>
					</li>
				{/each}
			</ul>
		{/if}
		{#if unavailable.length}
			<div class="so-cart__unavailable">
				<p id="so-cart-unavailable{page ? '-page' : ''}" class="so-cart__note">{text().cartUnavailableNote}</p>
				<ul class="so-cart__lines" role="list" aria-labelledby="so-cart-unavailable{page ? '-page' : ''}">
					{#each unavailable as line (line.id)}
						<li class="so-cart__line so-cart__line--unavailable">
							{#if line.image}
								<img class="so-cart__image" src={thumb(line.image.url)} alt="" width="64" height="64" loading="lazy" />
							{:else}
								<span class="so-cart__image" aria-hidden="true"></span>
							{/if}
							<div class="so-cart__details">
								<p class="so-cart__title">{line.productTitle}</p>
								{#if line.variantTitle}
									<p class="so-cart__variant">{line.variantTitle}</p>
								{/if}
								<p class="so-cart__status">{why(line)}</p>
								<div class="so-cart__actions">
									<button type="button" class="so-cart__remove" aria-label={fill(text().cartRemove, { item: named(line) })} disabled={cart.state.checkingOut} onclick={() => cart.remove(line.id)}>${REMOVE_ICON}</button>
								</div>
							</div>
						</li>
					{/each}
				</ul>
			</div>
		{/if}
		<form class="so-cart__discount" onsubmit={apply}>
			<label for="so-cart-code{page ? '-page' : ''}">{text().cartDiscountLabel}</label>
			<input id="so-cart-code{page ? '-page' : ''}" bind:value={code} autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="255" />
			<button type="submit" class="so-btn so-btn--secondary" disabled={cart.state.checkingOut}>{text().cartDiscountApply}</button>
		</form>
		{#if view.discountCodes.length}
			<ul class="so-cart__codes">
				{#each view.discountCodes as d (d.code)}
					<li class={['so-cart__code', !d.applicable && 'so-cart__code--refused']}>
						<span>{d.code}</span>
						<button type="button" aria-label={fill(text().cartDiscountRemove, { code: d.code })} onclick={() => drop(d.code)}>×</button>
					</li>
				{/each}
			</ul>
		{/if}
		<dl class="so-cart__totals">
			<div>
				<dt>{text().cartSubtotal}</dt>
				<dd>{money(view.subtotal)}{#if view.subtotalEstimated}{' '}<span class="so-cart__estimate">({text().cartEstimated})</span>{/if}</dd>
			</div>
			<div class="so-cart__total">
				<dt>{text().cartTotal}</dt>
				<dd>{money(view.total)}{#if view.totalEstimated}{' '}<span class="so-cart__estimate">({text().cartEstimated})</span>{/if}</dd>
			</div>
		</dl>
		<p class="so-cart__note">{text().cartTaxNote}</p>
		{#if cart.checkoutMode === 'demo'}
			<p class="so-cart__note">{text().cartDemoNote}</p>
		{/if}
		<button type="button" class="so-btn so-btn--primary so-cart__checkout" disabled={!cart.canCheckout} onclick={() => cart.checkout()}>{cart.checkoutMode === 'demo' ? text().cartDemoCheckout : text().cartCheckout}</button>
	{/if}
	{#if !page && cart.cartPage}
		<a class="so-cart__page" href={cart.cartPage}>{text().cartViewCart}</a>
	{/if}
</div>
`;
}

/** The /cart/ page: the cart as the drawer shows it, kept out of search engines' results. */
export function cartPageSvelte(): string {
  return `<!-- Generated by SiteOrigin Builder. The buyer's cart (#3221), on a site connected to a Shopify store. -->
<script>
	import { getShopifyCart } from '../../lib/siteorigin/runtime/${SHOPIFY_CART_FILE}';
	import CartContents from '../../lib/siteorigin/runtime/${CART_CONTENTS_FILE}';
	import { visitorText } from '../../lib/siteorigin/runtime/visitor-text.js';
	const cart = getShopifyCart();
	const text = visitorText();
</script>

<svelte:head>
	<title>{text().cart}</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<section class="so-cart-page">
	<h1>{text().cart}</h1>
	{#if cart}
		<CartContents {cart} page />
	{/if}
</section>
`;
}

/**
 * The endpoint of a website with a server that keeps the cart's ID (POST, JSON): it takes one of the cart's commands
 * (parseCartCommand), from a page of the same website alone, runs it against the store with the ID from its cookie,
 * and answers with the cart as the buyer sees it, never the ID. The cookie is HttpOnly, Secure (but on
 * http://localhost), SameSite=Lax, and sent to this endpoint alone; it lasts 30 days from the cart's last change, as a
 * cart does at Shopify.
 */
export function cartEndpointJs(state: ProjectState): string {
  const connection = publicConnection(shopifyConnectionOf(state)!);
  return `// Generated by SiteOrigin Builder. Do not edit: changes are overwritten.
// The buyer's cart (#3221): runs one command of the cart (../../../../lib/siteorigin/shopify/cart.ts) for a page of
// this website, keeping the cart's ID in an HttpOnly cookie the page's code never reads.
import { json } from '@sveltejs/kit';
import { cartService, createStorefrontClient, parseCartCommand, parseMarketText, StorefrontError } from '../../../../lib/siteorigin/shopify/index';

export const prerender = false;
export const trailingSlash = 'never';

const CONNECTION = ${JSON.stringify(connection)};
const COOKIE = ${JSON.stringify(cartCookieName(state))};
/** The cookie the buyer's market is kept in (runtime/shopify-market.svelte.js). */
const MARKET_COOKIE = ${JSON.stringify(marketCookieName(state))};
/** The largest command, in bytes. */
const MAX_BODY = 16384;
/**
 * How long one command may take, from its arrival: less than the page waits (20 seconds), so the page's next reading
 * starts after this ends. A page that stops waiting ends it too.
 */
const DEADLINE = 15000;
/** How long the cookie lasts after the cart's last change: as long as Shopify keeps a cart. */
const MAX_AGE = 60 * 60 * 24 * 30;
const HEADERS = { 'cache-control': 'private, no-store' };

const refuse = (status, error) => json({ error }, { status, headers: HEADERS });

/**
 * The request's body as text, read no further than MAX_BODY bytes (null when it is longer), and no later than
 * \`signal\` allows: a body still arriving then throws.
 */
async function body(request, signal) {
	if (Number(request.headers.get('content-length')) > MAX_BODY) return null;
	if (signal.aborted) throw new Error('The command did not arrive in time.');
	if (!request.body) return '';
	const reader = request.body.getReader();
	const stop = () => reader.cancel().catch(() => {});
	signal.addEventListener('abort', stop, { once: true });
	const chunks = [];
	let size = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > MAX_BODY) {
				stop();
				return null;
			}
			chunks.push(value);
		}
	} finally {
		signal.removeEventListener('abort', stop);
	}
	if (signal.aborted) throw new Error('The command did not arrive in time.');
	const all = new Uint8Array(size);
	let at = 0;
	for (const c of chunks) {
		all.set(c, at);
		at += c.byteLength;
	}
	return new TextDecoder().decode(all);
}

export async function POST({ request, cookies, url }) {
	// From the moment the request arrives, and no longer than the page that sent it waits.
	const deadline = AbortSignal.timeout(DEADLINE);
	const signal = request.signal && AbortSignal.any ? AbortSignal.any([deadline, request.signal]) : deadline;
	// A page of this website alone: a request from another site never changes the buyer's cart.
	if (request.headers.get('origin') !== url.origin) return refuse(403, 'origin');
	if (!/^application\\/json(;|$)/.test(request.headers.get('content-type') ?? '')) return refuse(415, 'type');
	let text;
	try {
		text = await body(request, signal);
	} catch {
		// Never run: the page that stopped waiting for it reads the cart again.
		return signal.aborted ? refuse(502, 'timeout') : refuse(400, 'body');
	}
	if (text === null) return refuse(413, 'size');
	let command = null;
	try {
		command = parseCartCommand(JSON.parse(text));
	} catch {
		command = null;
	}
	if (!command) return refuse(400, 'command');
	const path = url.pathname;
	const ids = {
		get: () => cookies.get(COOKIE) ?? null,
		set: (id) => cookies.set(COOKIE, id, { path, httpOnly: true, sameSite: 'lax', maxAge: MAX_AGE }),
		clear: () => cookies.delete(COOKIE, { path, httpOnly: true, sameSite: 'lax' })
	};
	// The buyer's market, as the page's own requests ask in it: a new cart is made in its country.
	const market = parseMarketText(cookies.get(MARKET_COOKIE)) ?? CONNECTION.market;
	const run = cartService(createStorefrontClient(CONNECTION, { market }), ids, { connection: CONNECTION, siteHost: url.hostname, country: market?.country });
	if (signal.aborted) return refuse(502, 'timeout');
	try {
		return json(await run(command, signal), { headers: HEADERS });
	} catch (e) {
		// What kind of failure it was, and nothing of the cart: the page decides whether the change may have been made.
		// One cut short at the deadline may have been made, as one whose answer never came.
		return refuse(502, e instanceof StorefrontError ? (e.kind === 'aborted' ? 'timeout' : e.kind) : 'server');
	}
}
`;
}
