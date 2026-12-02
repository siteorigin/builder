/**
 * What the shop components share: reading the store, a visitor's view of a collection, and a product's chosen options.
 * Each placement makes its own, and hands it to the controls inside it through Svelte's context, so two placements of
 * one product never change each other, and nothing is shared between visitors on a server.
 *
 * The store is only read in the browser. A page is written with a loading state, and the first render in the browser is
 * the same.
 */
import { getContext, onDestroy, setContext, untrack } from 'svelte';
import { resolve } from '$app/paths';
import {
	COLLECTION_SORTS,
	MAX_SHOWN,
	combinationStates,
	createStorefrontClient,
	formatMoney,
	hasChoices,
	isPriceFilter,
	isProductSort,
	isShopifyHandle,
	readFilter,
	readView,
	startingOptions,
	variantOf,
	withChoice,
	writeView
} from '../shopify/index';
import { connection, samples } from './shop-connection.js';
import { onArrive, replaceAddress, routeHandle } from './shop-address.js';

const inBrowser = typeof window !== 'undefined';
const client = connection ? createStorefrontClient(connection) : null;

/** Whether the shop components show anything: a store is connected, or the editor has samples to show in its place. */
export const shopOn = !!client || !!samples;

// ---------------------------------------------------------------------------
// Reading the store
// ---------------------------------------------------------------------------

/** What was read a moment ago, in this tab only, so going back to a list shows it at once and the page keeps its place. */
const kept = new Map();
const KEEP_FOR = 5 * 60_000;
const KEEP_MOST = 60;

function recall(key) {
	const found = inBrowser ? kept.get(key) : undefined;
	return found && Date.now() - found.at < KEEP_FOR ? found.value : undefined;
}

function keep(key, value) {
	if (!inBrowser) return;
	kept.delete(key);
	kept.set(key, { at: Date.now(), value });
	if (kept.size > KEEP_MOST) kept.delete(kept.keys().next().value);
}

/**
 * Something read from the store, again whenever `ask().key` changes. A read that is no longer wanted is cancelled, and
 * its answer is never shown. `ask` gives null while there is nothing to read, else `{ key, read, sample }`: `read` takes
 * a signal, and `sample` is what the editor shows when there is no store or it cannot be reached.
 *
 * `status` is `idle`, `loading`, `ready`, `none` (the store has no such thing) or `error`.
 */
export function storeRead(ask) {
	const key = $derived(ask()?.key ?? null);
	const start = untrack(() => {
		const q = ask();
		if (!q) return { status: 'idle', value: undefined, sampled: false };
		if (!client) return { status: samples ? 'ready' : 'idle', value: samples ? q.sample : undefined, sampled: !!samples };
		const value = recall(q.key);
		return value === undefined ? { status: 'loading', value, sampled: false } : { status: 'ready', value, sampled: false };
	});
	let now = $state.raw({ ...start, key: untrack(() => key) });
	let tries = $state(0);

	$effect(() => {
		const asked = key;
		void tries;
		return untrack(() => {
			const q = asked === null ? null : ask();
			if (!q) return void (now = { status: 'idle', value: undefined, sampled: false, key: asked });
			if (!client) return void (now = { status: samples ? 'ready' : 'idle', value: samples ? q.sample : undefined, sampled: !!samples, key: asked });
			const before = recall(asked);
			if (before !== undefined) return void (now = { status: 'ready', value: before, sampled: false, key: asked });
			// What is on screen stays, marked as loading, while a new view of it is read.
			now = { ...now, status: 'loading', key: asked };
			const control = new AbortController();
			q.read(control.signal).then(
				(value) => {
					if (control.signal.aborted) return;
					if (value === null || value === undefined) return void (now = { status: 'none', value: undefined, sampled: false, key: asked });
					keep(asked, value);
					now = { status: 'ready', value, sampled: false, key: asked };
				},
				() => {
					if (control.signal.aborted) return;
					now = samples ? { status: 'ready', value: q.sample, sampled: true, key: asked } : { status: 'error', value: undefined, sampled: false, key: asked };
				}
			);
			return () => control.abort();
		});
	});

	return {
		get status() {
			// A changed question is loading from the moment it changes, before its effect runs.
			return now.key === key ? now.status : 'loading';
		},
		get value() {
			return now.value;
		},
		/** The editor is showing sample products in place of the store's. */
		get sampled() {
			return now.sampled;
		},
		/** Shows `value` in place of what was read, under the same key (a longer list, say). */
		put(value) {
			if (now.key !== key) return;
			now = { ...now, value };
		},
		retry() {
			tries++;
		}
	};
}

/** The key everything read is kept under: the store's own, so another store or market is never shown what this one said. */
const keyOf = (...parts) => JSON.stringify([connection?.shopDomain, connection?.market, ...parts]);

/** How a binding is asked for: by its ID, which stays when its handle changes. One of another store names nothing here. */
function lookup(binding, kind) {
	if (binding && typeof binding === 'object' && binding.kind === kind) {
		if (connection && binding.connectionId !== connection.connectionId) return null;
		return { id: binding.id };
	}
	const handle = routeHandle(kind === 'product' ? 'products' : 'collections');
	return isShopifyHandle(handle) ? { handle } : null;
}

// ---------------------------------------------------------------------------
// Words and addresses
// ---------------------------------------------------------------------------

/** An amount as the page's own language writes it, or nothing when it cannot be read. */
export function price(money) {
	try {
		return money ? formatMoney(money, (inBrowser && document.documentElement.lang) || undefined) : '';
	} catch {
		return '';
	}
}

export const productHref = (handle) => resolve(`/products/${encodeURIComponent(handle)}`);
export const collectionHref = (handle) => resolve(`/collections/${encodeURIComponent(handle)}`);

/** An image's address at a width, from Shopify's image service; a picture held anywhere else is used as it is. */
function imageAt(url, width) {
	try {
		const at = new URL(url);
		if (at.protocol !== 'https:' || at.hostname !== 'cdn.shopify.com') return url;
		at.searchParams.set('width', String(width));
		return at.href;
	} catch {
		return url;
	}
}

const WIDTHS = [240, 480, 720, 960, 1280, 1600];

/** What an <img> needs of a Shopify picture: nothing for one whose address is not a web or sample image. */
export function picture(image, sizes) {
	const url = typeof image?.url === 'string' ? image.url : '';
	// The editor's own samples are drawn pictures, not addresses.
	if (samples && url.startsWith('data:image/svg+xml')) return { src: url, sizes };
	if (!/^https:\/\//i.test(url)) return null;
	const set = WIDTHS.filter((w) => !image.width || w <= image.width);
	const shopify = imageAt(url, 720) !== url;
	return {
		src: imageAt(url, 720),
		srcset: shopify && set.length ? set.map((w) => `${imageAt(url, w)} ${w}w`).join(', ') : undefined,
		sizes,
		width: image.width || undefined,
		height: image.height || undefined
	};
}

// ---------------------------------------------------------------------------
// A collection's products
// ---------------------------------------------------------------------------

const GRID = Symbol('shop grid');

/**
 * The products a grid shows. `props()` gives `source` ('collection' or 'manual'), `collection` and `products` (bindings),
 * `pageSize` and `sort`. Filters, sort and how many are shown are the visitor's, kept in the page's address for a
 * collection. Filters and their counts are Shopify's answer for the whole collection.
 */
export function productGrid(props) {
	const size = () => Math.min(48, Math.max(1, Math.round(Number(props().pageSize)) || 12));
	const firstSort = () => (isProductSort(props().sort) ? props().sort : 'featured');
	const start = $derived({ sort: firstSort(), filters: [], shown: size() });
	const where = $derived(props().source === 'manual' ? null : lookup(props().collection, 'collection'));
	// The view is named in the address by the collection's handle, so two lists on a page keep their own.
	const name = $derived(props().collection?.handle ?? routeHandle('collections') ?? '');
	const read = () => (inBrowser && name ? readView(new URLSearchParams(window.location.search), name, start) : start);

	let view = $state.raw(untrack(read));
	/** How many the current list was first asked for: more come a page at a time. */
	let asked = $state.raw(untrack(() => view.shown));

	const manual = $derived((Array.isArray(props().products) ? props().products : []).map((p) => p?.product).filter((b) => b?.kind === 'product' && (!connection || b.connectionId === connection.connectionId)));
	const list = storeRead(() => {
		if (props().source === 'manual') {
			const ids = manual.map((b) => b.id);
			if (!ids.length && client && !samples) return null;
			return {
				key: keyOf('products', ids),
				read: async (signal) => (ids.length ? { title: '', filters: [], pageInfo: { hasNextPage: false, endCursor: null }, nodes: (await client.getProductsById(ids, { signal })).filter(Boolean) } : samples?.grid),
				sample: samples?.grid
			};
		}
		if (!where && !samples) return null;
		return {
			key: keyOf('collection', where, view.sort, view.filters, asked),
			read: async (signal) => {
				if (!where) return samples.grid;
				const found = await client.getCollection({ ...where, first: asked, ...COLLECTION_SORTS[view.sort], filters: view.filters.map(readFilter).filter(Boolean), signal });
				return found && { title: found.title, filters: found.products.filters, pageInfo: found.products.pageInfo, nodes: found.products.nodes };
			},
			sample: samples?.grid
		};
	});

	function show(next, again = true) {
		view = next;
		if (again) asked = next.shown;
		if (name) replaceAddress((url) => writeView(url, name, next, start));
	}

	// A link to this page with another view, or Back and Forward, shows the view the address now names.
	onArrive(() => {
		if (!name) return;
		const next = read();
		if (JSON.stringify(next) === JSON.stringify(view)) return;
		view = next;
		asked = next.shown;
	});

	let more = $state.raw('');
	let control = null;
	// Another view, or leaving, drops the page of products on its way.
	$effect(() => {
		void view.sort;
		void view.filters;
		void where;
		return () => {
			control?.abort();
			more = '';
		};
	});

	const grid = {
		get status() {
			return list.status;
		},
		get sampled() {
			return list.sampled;
		},
		get title() {
			return list.value?.title ?? '';
		},
		get products() {
			return list.value?.nodes ?? [];
		},
		/** Shopify's filters for the collection, each with its counts. */
		get filters() {
			return list.value?.filters ?? [];
		},
		get view() {
			return view;
		},
		get canSort() {
			return props().source !== 'manual';
		},
		get hasMore() {
			return !!list.value?.pageInfo?.hasNextPage;
		},
		/** '', 'loading' or 'error', for the Show more button. */
		get more() {
			return more;
		},
		sort(value) {
			if (isProductSort(value)) show({ ...view, sort: value, shown: start.shown });
		},
		/** Puts a filter on or takes it off. There is one price range at a time. */
		toggle(input) {
			const on = view.filters.includes(input);
			const rest = view.filters.filter((f) => f !== input && !(isPriceFilter(f) && isPriceFilter(input)));
			show({ ...view, filters: on ? rest : [...rest, input], shown: start.shown });
		},
		/** The price range as a filter, or none. */
		price(input) {
			const rest = view.filters.filter((f) => !isPriceFilter(f));
			show({ ...view, filters: input ? [...rest, input] : rest, shown: start.shown });
		},
		clear() {
			show({ ...view, filters: [], shown: start.shown });
		},
		retry: () => list.retry(),
		async showMore() {
			const from = list.value;
			if (more === 'loading' || !from?.pageInfo?.hasNextPage || !where) return;
			const mine = new AbortController();
			control = mine;
			more = 'loading';
			try {
				const found = await client.getCollection({ ...where, first: size(), after: from.pageInfo.endCursor, ...COLLECTION_SORTS[view.sort], filters: view.filters.map(readFilter).filter(Boolean), signal: mine.signal });
				if (mine.signal.aborted) return;
				const seen = new Set(from.nodes.map((p) => p.id));
				const next = { ...from, pageInfo: found?.products.pageInfo ?? { hasNextPage: false, endCursor: null }, nodes: [...from.nodes, ...(found?.products.nodes ?? []).filter((p) => !seen.has(p.id))] };
				list.put(next);
				more = '';
				const shown = Math.min(MAX_SHOWN, next.nodes.length);
				// Kept as the list an address with this many names, so coming back shows it at once, in its place.
				keep(keyOf('collection', where, view.sort, view.filters, shown), next);
				show({ ...view, shown }, false);
			} catch {
				if (!mine.signal.aborted) more = 'error';
			}
		}
	};
	setContext(GRID, grid);
	return grid;
}

/** The grid a filter is inside, or null. A block the editor draws on its own (a thumbnail, its design) has the sample one. */
export const gridAround = () => getContext(GRID) ?? (samples?.alone ? productGrid(() => ({ source: 'collection' })) : null);

// ---------------------------------------------------------------------------
// Single products, collections and search
// ---------------------------------------------------------------------------

/** One product as a card shows it. */
export function productCard(props) {
	return storeRead(() => {
		const where = lookup(props().product, 'product');
		if (!where && !samples) return null;
		return {
			key: keyOf('card', where),
			read: async (signal) => (where ? client.getProduct({ ...where, signal }) : samples.product),
			sample: samples?.product
		};
	});
}

/** The collections chosen, or the store's own list while none is. */
export function collectionList(props) {
	return storeRead(() => {
		const ids = (Array.isArray(props().collections) ? props().collections : []).map((c) => c?.collection).filter((b) => b?.kind === 'collection' && (!connection || b.connectionId === connection.connectionId)).map((b) => b.id);
		const first = Math.min(48, Math.max(1, Math.round(Number(props().count)) || 6));
		return {
			key: keyOf('collections', ids, first),
			read: async (signal) => (ids.length ? (await client.getCollectionsById(ids, { signal })).filter(Boolean) : (await client.listCollections({ first, signal })).nodes),
			sample: samples?.collections
		};
	});
}

/**
 * A search of the store's products as a visitor types. `suggest` is Shopify's predictive search; `results` the whole
 * search, a page at a time. Both wait for a pause in typing, and a search that is no longer the one typed is cancelled.
 */
export function productSearch(props) {
	let typed = $state('');
	let query = $state('');
	let timer;
	const settle = (text) => {
		clearTimeout(timer);
		query = text.trim().slice(0, 200);
	};
	onDestroy(() => clearTimeout(timer));

	const enough = $derived(query.length >= 2);
	const suggestions = storeRead(() =>
		enough && props().suggest
			? {
					key: keyOf('suggest', query),
					read: (signal) => client.predictiveSearch({ query, limit: 6, signal }),
					sample: samples?.suggestions
				}
			: null
	);
	const results = storeRead(() =>
		enough && !props().suggest
			? {
					key: keyOf('search', query, props().count),
					read: (signal) => client.search({ query, first: Math.min(48, Math.max(1, Math.round(Number(props().count)) || 12)), signal }),
					sample: samples && { ...samples.grid, totalCount: samples.grid.nodes.length }
				}
			: null
	);

	return {
		get typed() {
			return typed;
		},
		set typed(text) {
			typed = text;
			clearTimeout(timer);
			timer = setTimeout(() => settle(text), 250);
		},
		get query() {
			return query;
		},
		get suggestions() {
			return suggestions;
		},
		get results() {
			return results;
		},
		/** Searches for what is typed now, without waiting. */
		submit() {
			settle(typed);
		},
		clear() {
			typed = '';
			settle('');
		}
	};
}

// ---------------------------------------------------------------------------
// A product's own page: its options, the variant they make, and buying it
// ---------------------------------------------------------------------------

const PRODUCT = Symbol('shop product');

/**
 * A product, the options chosen and the variant they make. `props()` gives `product`, a binding; without one it is the
 * product the page's address names (/products/<handle>). `state` is `available`, `sold-out`, `missing` (the product does
 * not come in that combination), `checking` while Shopify is asked, `failed` when it could not be, or `unsupported` for
 * a product sold only as a subscription.
 */
export function productDetails(props) {
	const details = storeRead(() => {
		const where = lookup(props().product, 'product');
		if (!where && !samples) return null;
		return {
			key: keyOf('product', where),
			read: async (signal) => (where ? client.getProduct({ ...where, signal }) : samples.product),
			sample: samples?.product
		};
	});
	/** The visitor's choices, for the product they were made on only. */
	let chosen = $state.raw({ id: '', values: {} });

	const product = $derived(details.value);
	const states = $derived(product ? combinationStates(product) : () => 'unknown');
	const selected = $derived(product ? startingOptions(product, chosen.id === product.id ? chosen.values : {}) : []);
	const local = $derived.by(() => {
		if (!product) return undefined;
		const offered = product.selectedOrFirstAvailableVariant;
		return variantOf(offered ? [offered, ...product.variants.nodes] : product.variants.nodes, selected);
	});
	// A combination neither the variants read nor Shopify's own list of them settles is asked for, exactly.
	const exact = storeRead(() =>
		product && client && !details.sampled && !local && states(selected) !== 'missing'
			? {
					key: keyOf('variant', product.id, selected),
					read: (signal) => client.getProductVariant({ id: product.id, selectedOptions: selected, signal }).then((v) => (v === 'no-product' ? null : (v ?? { missing: true })))
				}
			: null
	);
	const variant = $derived(local ?? (exact.status === 'ready' && exact.value?.id ? exact.value : undefined));
	const state = $derived.by(() => {
		if (!product) return 'checking';
		if (product.requiresSellingPlan) return 'unsupported';
		if (variant) return variant.availableForSale ? 'available' : 'sold-out';
		if (details.sampled || states(selected) === 'missing') return 'missing';
		if (exact.status === 'error') return 'failed';
		return exact.status === 'ready' || exact.status === 'none' ? 'missing' : 'checking';
	});

	const scope = {
		get status() {
			return details.status;
		},
		get sampled() {
			return details.sampled;
		},
		get product() {
			return product;
		},
		get selected() {
			return selected;
		},
		get variant() {
			return variant;
		},
		get state() {
			return state;
		},
		get hasChoices() {
			return !!product && hasChoices(product);
		},
		/** What choosing a value beside the other options chosen would make. */
		valueState: (name, value) => states(withChoice(selected, name, value)),
		choose(name, value) {
			if (!product) return;
			chosen = { id: product.id, values: { ...Object.fromEntries(selected.map((s) => [s.name, s.value])), [name]: value } };
		},
		retry() {
			if (details.status === 'ready') exact.retry();
			else details.retry();
		}
	};
	setContext(PRODUCT, scope);
	return scope;
}

/** The product a control is inside, or null; on its own in the editor, the sample one, as for gridAround. */
export const productAround = () => getContext(PRODUCT) ?? (samples?.alone ? productDetails(() => ({ product: null })) : null);

/**
 * Asks the site's cart to add a variant, by a `so:cart-add` event from the button pressed. The cart answers by calling
 * `event.detail.respondWith(promise)` while it hears the event; the first answer counts, and a promise that fails is a
 * failed add. Gives `added`, `failed`, or `no-cart` when nothing on the site answered.
 */
export async function addToCart(from, merchandiseId, quantity) {
	let answer;
	const detail = {
		merchandiseId,
		quantity,
		respondWith(promise) {
			answer ??= Promise.resolve(promise);
		}
	};
	from.dispatchEvent(new CustomEvent('so:cart-add', { bubbles: true, cancelable: true, detail }));
	if (!answer) return 'no-cart';
	try {
		await answer;
		return 'added';
	} catch {
		return 'failed';
	}
}

/** What a Quick add of a product would do: its one variant's ID, `choose` when there is a choice to make, or `sold-out`. */
export async function quickAdd(productId, signal) {
	if (!client) return { state: 'choose' };
	const found = await client.getProductPurchase({ id: productId, signal });
	const variants = found?.variants.nodes ?? [];
	if (!found || found.requiresSellingPlan || found.variants.pageInfo.hasNextPage || variants.length !== 1) return { state: found && !variants.length ? 'sold-out' : 'choose' };
	return variants[0].availableForSale ? { state: 'add', id: variants[0].id } : { state: 'sold-out' };
}
