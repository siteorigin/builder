/**
 * What the shop components share: reading the store, a visitor's view of a collection, and a product's chosen options.
 * Each placement makes its own, and hands it to the controls inside it through Svelte's context, so two placements of
 * one product never change each other, and nothing is shared between visitors on a server.
 *
 * The store is only read in the browser. A page is written with a loading state, and the first render in the browser is
 * the same, except on a storefront product's page, where Product details starts with the product its route read.
 */
import { getContext, onDestroy, setContext, untrack } from 'svelte';
import { asset, resolve } from '$app/paths';
import {
  COLLECTION_SORTS,
  MAX_FILTERS,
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
import { currentSearch, onArrive, replaceAddress, routeHandle } from './shop-address.js';

const inBrowser = typeof window !== 'undefined';
const client = connection ? createStorefrontClient(connection) : null;

/**
 * The buyer's market (#3223): what the layout's Market Selector gives (getShopifyMarket() in shopify-market.svelte.js),
 * reached by the same context key, since that file is written only for a site connected to a store. Its `active` is the
 * country and language every read asks in, so Shopify answers each price in that market's currency; undefined on a site
 * with no selector, which asks in its own. Called while a component starts.
 */
export const marketAround = () => getContext(Symbol.for('siteorigin.shopify-market'));

const clients = new Map();
/** What a read is kept under: the buyer's `market` (marketAround's), and what it asks. */
const marketKey = (market, key) => JSON.stringify([market?.active ?? null, key]);

/** The client that asks in `market`, or in the site's own without one. */
function clientIn(market) {
  if (!connection || !market) return client;
  const at = `${market.country}-${market.language}`;
  if (!clients.has(at)) {
    try {
      clients.set(at, createStorefrontClient(connection, { market }));
    } catch {
      // Not a market Shopify takes: the site's own is asked.
      return client;
    }
  }
  return clients.get(at);
}

/** Whether the shop components show anything: a store is connected, or the editor has samples to show in its place. */
export const shopOn = !!client || !!samples;

/**
 * The site's own sample shop (#5045), on a site with no store to read that supplies one: its collections and products,
 * each null when it supplies none, so that kind shows the built-in samples. A binding, or the page's address, names one
 * of them by ID, then handle; one it does not have shows nothing, never a built-in sample in its place.
 */
const ownProducts = samples?.site?.products ?? null;
const ownCollections = samples?.site?.collections ?? null;

/** The sample in `list` that a binding of `kind` names, or the page's address does: undefined when neither names one, null when `list` has no such one. */
function sampleNamed(list, binding, kind) {
  let id;
  let handle;
  if (binding && typeof binding === 'object' && binding.kind === kind) ({ id, handle } = binding);
  else handle = routeHandle(kind === 'product' ? 'products' : 'collections');
  if (id === undefined && handle === undefined) return undefined;
  return list.find((x) => x.id === id) ?? list.find((x) => x.handle === handle) ?? null;
}

/** The samples the bindings name, in their order, each once; those the site's samples do not have are left out. */
function samplesNamed(list, bindings, kind) {
  const found = bindings.map((b) => sampleNamed(list, b, kind)).filter(Boolean);
  return found.filter((x, i) => found.indexOf(x) === i);
}

const productsOf = (ids) => ids.map((id) => ownProducts.find((p) => p.id === id)).filter(Boolean);

/** How a list of sample products is sorted: by price or title; the others keep the site's own order. */
const amountOf = (p) => Number(p.priceRange.minVariantPrice.amount);
const SAMPLE_SORTS = {
  'price-up': (a, b) => amountOf(a) - amountOf(b),
  'price-down': (a, b) => amountOf(b) - amountOf(a),
  'title-up': (a, b) => a.title.localeCompare(b.title),
  'title-down': (a, b) => b.title.localeCompare(a.title)
};
const sortedSamples = (nodes, sort) => (Object.hasOwn(SAMPLE_SORTS, sort) ? [...nodes].sort(SAMPLE_SORTS[sort]) : nodes);

/** The Availability filter of a list of sample products, with its counts. */
const availabilityOf = (nodes) => {
  const sells = nodes.filter((p) => p.availableForSale).length;
  return [
    {
      id: 'filter.v.availability',
      label: 'Availability',
      type: 'LIST',
      values: [
        { id: 'in', label: 'In stock', count: sells, input: '{"available":true}' },
        { id: 'out', label: 'Out of stock', count: nodes.length - sells, input: '{"available":false}' }
      ]
    }
  ];
};
const NO_MORE = { hasNextPage: false, endCursor: null };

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
 * Something read from the store, again whenever `ask().key` or the buyer's market changes. A read that is no longer
 * wanted is cancelled, and its answer is never shown. `ask` gives null while there is nothing to read, else
 * `{ key, read, sample }`: `read` takes a signal and the client to ask (the buyer's market's), and `sample` is what the
 * editor shows when there is no store or it cannot be reached. `sampled` in it says
 * nothing is chosen, so the editor shows the sample and asks nothing. `fresh` reads again what a visitor comes back to,
 * showing what was read before meanwhile: a price or stock is not trusted for long.
 *
 * What was read is dropped the moment the key changes, so one product's answer is never used for another. `hold` keeps
 * it on screen, marked as loading, while a new view of the same thing is read. `seed` is what the page already holds for
 * the first question, in the market it was first asked in: shown from the first render, on a server too, and read again
 * like anything read before.
 *
 * `status` is `idle`, `loading`, `ready`, `none` (the store has no such thing) or `error`.
 */
export function storeRead(ask, { hold = false } = {}) {
  const market = marketAround();
  // Each answer is kept under the market it was asked in: one market's prices are never shown in another, not even
  // held on screen while the new market's are read.
  const keyFor = (q) => (q ? marketKey(market, q.key) : null);
  const key = $derived(keyFor(ask()));
  const marketOf = () => JSON.stringify(market?.active ?? null);
  const asksStore = (q) => !!client && !q.sampled;
  // A sample of nothing is the site's samples not having what was asked for.
  const sampleFor = (q) => ({
    status: samples ? (q.sample == null ? 'none' : 'ready') : 'idle',
    value: samples ? (q.sample ?? undefined) : undefined,
    sampled: !!samples,
    unreached: false
  });
  const NOTHING = { status: 'idle', value: undefined, sampled: false, unreached: false };
  const start = untrack(() => {
    const q = ask();
    if (!q) return NOTHING;
    if (!asksStore(q)) return sampleFor(q);
    const value = recall(keyFor(q)) ?? q.seed;
    return { ...NOTHING, status: value === undefined ? 'loading' : 'ready', value };
  });
  /** The question a seed answers: the first, in the market it was asked in, and no other; and the seed as it was then. */
  const seeded = untrack(() => key);
  const seed = untrack(() => ask()?.seed);
  let now = $state.raw({ ...start, key: untrack(() => key), market: untrack(marketOf) });
  let tries = $state(0);

  $effect(() => {
    const asked = key;
    void tries;
    return untrack(() => {
      const at = marketOf();
      const q = asked === null ? null : ask();
      if (!q) return void (now = { ...NOTHING, key: asked, market: at });
      if (!asksStore(q)) return void (now = { ...sampleFor(q), key: asked, market: at });
      const before = recall(asked) ?? (asked === seeded ? seed : undefined);
      if (before !== undefined) {
        now = { ...NOTHING, status: 'ready', value: before, key: asked, market: at };
        if (!q.fresh) return;
      } else {
        now = { ...now, value: hold && now.market === at ? now.value : undefined, status: 'loading', key: asked, market: at };
      }
      const control = new AbortController();
      q.read(control.signal, clientIn(market?.active)).then(
        (value) => {
          if (control.signal.aborted) return;
          // Gone from the store: what was read of it is not to come back.
          if (value === null || value === undefined) {
            kept.delete(asked);
            return void (now = { ...NOTHING, status: 'none', key: asked, market: at });
          }
          keep(asked, value);
          now = { ...NOTHING, status: 'ready', value, key: asked, market: at };
        },
        () => {
          // What was read before stays, when there is any: a page that could be read a moment ago still can be used.
          if (control.signal.aborted || before !== undefined) return;
          now =
            samples && q.sample
              ? { status: 'ready', value: q.sample, sampled: true, unreached: true, key: asked, market: at }
              : { ...NOTHING, status: 'error', key: asked, market: at };
        }
      );
      return () => control.abort();
    });
  });

  const current = () => now.key === key;
  return {
    get key() {
      return key;
    },
    get status() {
      // A changed question is loading from the moment it changes, before its effect runs.
      return current() ? now.status : 'loading';
    },
    get value() {
      return current() || (hold && now.market === marketOf()) ? now.value : undefined;
    },
    /** The editor is showing sample products, which nothing can be bought from. */
    get sampled() {
      return now.sampled;
    },
    /** The samples stand in for a store that could not be reached. */
    get unreached() {
      return current() && now.unreached;
    },
    /** Shows `value` in place of what was read, under the same key (a longer list, say). */
    put(value) {
      if (current()) now = { ...now, value };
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
  // The editor's own samples are drawn pictures, not addresses; the site's are its own images, at their place in it.
  if (samples && url.startsWith('data:image/svg+xml')) return { src: url, sizes };
  if (samples && !connection && url.startsWith('/') && !url.startsWith('//'))
    return { src: asset(url.slice(1)), sizes, width: image.width || undefined, height: image.height || undefined };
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
 * `pageSize`, `sort`, and `address`: the section's own anchor, which names its view in the page's address, so two lists
 * of one collection on a page keep their own. Without one it is the collection's handle. Filters, sort and how many are
 * shown are the visitor's, kept there for a collection. Filters and their counts are Shopify's answer for all of it.
 */
export function productGrid(props) {
  const market = marketAround();
  const size = () => Math.min(48, Math.max(1, Math.round(Number(props().pageSize)) || 12));
  const firstSort = () => (isProductSort(props().sort) ? props().sort : 'featured');
  const start = $derived({ sort: firstSort(), filters: [], shown: size() });
  const isManual = $derived(props().source === 'manual');
  const where = $derived(isManual ? null : lookup(props().collection, 'collection'));
  const name = $derived(props().address || (isManual ? '' : (props().collection?.handle ?? routeHandle('collections') ?? '')));
  const read = () => (name ? readView(new URLSearchParams(currentSearch()), name, start) : start);
  const listed = (v) => JSON.stringify([v.sort, v.filters]);

  // The first render, on a server and in the browser alike, is the list as it starts; the address is read as it mounts.
  let view = $state.raw(untrack(() => start));
  /** How many the current list was first asked for: more come a page at a time. */
  let asked = $state.raw(untrack(() => start.shown));
  $effect(() => {
    void name;
    void start;
    untrack(() => {
      view = read();
      asked = view.shown;
    });
  });

  const chosen = $derived([
    ...new Set(
      (Array.isArray(props().products) ? props().products : [])
        .map((p) => p?.product)
        .filter((b) => b?.kind === 'product' && (!connection || b.connectionId === connection.connectionId))
        .map((b) => b.id)
    )
  ]);
  const filtersOf = (v) => v.filters.map(readFilter).filter(Boolean);

  /** The first `count` products of a view, in requests of at most 250. */
  async function readList(client, v, count, signal, from = null) {
    let list = from;
    const most = (from?.nodes.length ?? 0) + count;
    do {
      const page = await client.getCollection({
        ...where,
        first: Math.min(250, most - (list?.nodes.length ?? 0)),
        ...(list ? { after: list.pageInfo.endCursor } : {}),
        ...COLLECTION_SORTS[v.sort],
        filters: filtersOf(v),
        signal
      });
      if (!page) return list ?? null;
      const seen = new Set(list?.nodes.map((p) => p.id));
      list = {
        title: page.title,
        filters: list?.filters ?? page.products.filters,
        pageInfo: page.products.pageInfo,
        nodes: [...(list?.nodes ?? []), ...page.products.nodes.filter((p) => !seen.has(p.id))]
      };
      if (!page.products.nodes.length) break;
    } while (list.pageInfo.hasNextPage && list.nodes.length < most);
    return list;
  }

  /**
   * The site's own samples this grid shows: the products chosen, or its collection's (unbound, the first that has any),
   * filtered and sorted as the visitor chose; null for a collection they do not have. A site that supplies collections
   * and no products shows the built-in products in one it has.
   */
  function siteGrid() {
    if (isManual) {
      const rows = (Array.isArray(props().products) ? props().products : []).map((p) => p?.product).filter((b) => b?.kind === 'product');
      const nodes = rows.length ? samplesNamed(ownProducts, rows, 'product') : ownProducts;
      return { title: '', filters: [], pageInfo: NO_MORE, nodes: nodes.slice(0, size()) };
    }
    let nodes = ownProducts;
    let title = '';
    if (ownCollections) {
      const named = sampleNamed(ownCollections, props().collection, 'collection');
      if (named === null) return null;
      const shown = named ?? ownCollections.find((c) => c.products.length) ?? ownCollections[0];
      title = shown.title;
      if (!ownProducts) return { ...samples.grid, title };
      nodes = productsOf(shown.products);
    }
    const wanted = filtersOf(view).flatMap((f) => (typeof f.available === 'boolean' ? [f.available] : []));
    const matching = wanted.length ? nodes.filter((p) => wanted.includes(p.availableForSale)) : nodes;
    return {
      title,
      filters: availabilityOf(nodes),
      pageInfo: NO_MORE,
      nodes: sortedSamples(matching, view.sort).slice(0, size())
    };
  }

  const list = storeRead(
    () => {
      if (ownProducts || (ownCollections && !isManual)) {
        const sample = siteGrid();
        return { key: keyOf('site grid', sample && [sample.title, sample.nodes.map((p) => p.id), sample.filters]), sampled: true, sample };
      }
      if (isManual) {
        if (!chosen.length) return samples ? { key: keyOf('sample grid'), sampled: true, sample: samples.grid } : null;
        return {
          key: keyOf('products', chosen),
          read: async (signal, client) => ({
            title: '',
            filters: [],
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: (await client.getProductsById(chosen, { signal })).filter(Boolean)
          }),
          sample: samples?.grid
        };
      }
      if (!where) return samples ? { key: keyOf('sample grid'), sampled: true, sample: samples.grid } : null;
      return {
        key: keyOf('collection', where, view.sort, view.filters, asked),
        read: (signal, client) => readList(client, view, asked, signal),
        sample: samples?.grid
      };
    },
    { hold: true }
  );

  function show(next, again = true) {
    view = next;
    if (again) asked = next.shown;
    if (name) replaceAddress((url) => writeView(url, name, next, start));
  }
  /** Another sort or other filters, from the start of the list; what is already chosen changes nothing. */
  function change(next) {
    if (listed(next) !== listed(view)) show({ ...next, shown: start.shown });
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
  // Another list, or leaving, drops the page of products on its way.
  $effect(() => {
    void list.key;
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
    get unreached() {
      return list.unreached;
    },
    get title() {
      return list.value?.title ?? '';
    },
    get products() {
      const nodes = list.value?.nodes ?? [];
      return isManual && !list.sampled ? nodes.slice(0, view.shown) : nodes;
    },
    /** Shopify's filters for the collection, each with its counts. */
    get filters() {
      return list.value?.filters ?? [];
    },
    get view() {
      return view;
    },
    get canSort() {
      return !isManual;
    },
    get hasMore() {
      return isManual
        ? !list.sampled && (list.value?.nodes.length ?? 0) > view.shown
        : !!list.value?.pageInfo?.hasNextPage && list.value.nodes.length < MAX_SHOWN;
    },
    /** '', 'loading' or 'error', for the Show more button. */
    get more() {
      return more;
    },
    sort(value) {
      if (isProductSort(value)) change({ ...view, sort: value });
    },
    /** Puts a filter on or takes it off. There is one price range at a time. */
    toggle(input) {
      const rest = view.filters.filter((f) => f !== input && !(isPriceFilter(f) && isPriceFilter(input)));
      if (view.filters.includes(input)) change({ ...view, filters: rest });
      else if (rest.length < MAX_FILTERS && readFilter(input)) change({ ...view, filters: [...rest, input] });
    },
    /** The price range as a filter, or none. */
    price(input) {
      if (
        input &&
        view.filters.some((f) => isPriceFilter(f) && ['min', 'max'].every((k) => readFilter(f).price[k] === readFilter(input).price[k]))
      )
        return;
      const rest = view.filters.filter((f) => !isPriceFilter(f));
      if (!input || rest.length < MAX_FILTERS) change({ ...view, filters: input ? [...rest, input] : rest });
    },
    clear() {
      change({ ...view, filters: [] });
    },
    retry: () => list.retry(),
    async showMore() {
      if (isManual) return show({ ...view, shown: view.shown + size() }, false);
      const from = list.value;
      // Never while the list is being replaced: its end is then another view's.
      if (more === 'loading' || list.status !== 'ready' || list.sampled || !from?.pageInfo?.hasNextPage || !where) return;
      const of = list.key;
      const seen = view;
      const mine = new AbortController();
      control = mine;
      more = 'loading';
      try {
        const next = await readList(clientIn(market?.active), seen, Math.min(size(), MAX_SHOWN - from.nodes.length), mine.signal, from);
        if (mine.signal.aborted || list.key !== of) return;
        list.put(next);
        more = '';
        const shown = Math.min(MAX_SHOWN, next.nodes.length);
        // The list an address with this many names, so coming back shows it at once, in its place, and an address with fewer its own.
        keep(marketKey(market, keyOf('collection', where, seen.sort, seen.filters, shown)), next);
        show({ ...seen, shown });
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

/** What a single product's section reads: the one chosen, or the one the page's address names; in the editor, else the sample. */
function productAsked(props) {
  if (ownProducts) {
    const named = sampleNamed(ownProducts, props().product, 'product');
    const sample = named === undefined ? ownProducts[0] : named;
    return { key: keyOf('site product', sample?.id ?? null), sampled: true, sample };
  }
  const where = lookup(props().product, 'product');
  if (!where) return samples ? { key: keyOf('sample product'), sampled: true, sample: samples.product } : null;
  return {
    key: keyOf('product', where),
    fresh: true,
    read: (signal, client) => client.getProduct({ ...where, signal }),
    sample: samples?.product
  };
}

/** One product as a card shows it. */
export const productCard = (props) => storeRead(() => productAsked(props));

/** The collections chosen, or the store's own list while none is. */
export function collectionList(props) {
  return storeRead(() => {
    const first = Math.min(48, Math.max(1, Math.round(Number(props().count)) || 6));
    if (ownCollections) {
      const rows = (Array.isArray(props().collections) ? props().collections : [])
        .map((c) => c?.collection)
        .filter((b) => b?.kind === 'collection');
      const sample = rows.length ? samplesNamed(ownCollections, rows, 'collection') : ownCollections.slice(0, first);
      return {
        key: keyOf(
          'site collections',
          sample.map((c) => c.id)
        ),
        sampled: true,
        sample
      };
    }
    const ids = [
      ...new Set(
        (Array.isArray(props().collections) ? props().collections : [])
          .map((c) => c?.collection)
          .filter((b) => b?.kind === 'collection' && (!connection || b.connectionId === connection.connectionId))
          .map((b) => b.id)
      )
    ];
    return {
      key: keyOf('collections', ids, first),
      read: async (signal, client) =>
        ids.length
          ? (await client.getCollectionsById(ids, { signal })).filter(Boolean)
          : (await client.listCollections({ first, signal })).nodes,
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
  const asQuery = (text) => text.trim().slice(0, 200);
  const settle = (text) => {
    clearTimeout(timer);
    query = asQuery(text);
  };
  onDestroy(() => clearTimeout(timer));

  const enough = $derived(query.length >= 2);
  /** The site's own sample products and collections whose titles have the words in them. */
  const found = (list) => list.filter((x) => x.title.toLowerCase().includes(query.toLowerCase()));
  const suggestions = storeRead(() =>
    enough && props().suggest
      ? {
          key: keyOf('suggest', query),
          read: (signal, client) => client.predictiveSearch({ query, limit: 6, signal }),
          sample:
            ownProducts || ownCollections
              ? {
                  products: ownProducts ? found(ownProducts).slice(0, 6) : samples.suggestions.products,
                  collections: ownCollections ? found(ownCollections).slice(0, 6) : samples.suggestions.collections,
                  queries: []
                }
              : samples?.suggestions
        }
      : null
  );
  const results = storeRead(() =>
    enough && !props().suggest
      ? {
          key: keyOf('search', query, props().count),
          read: (signal, client) =>
            client.search({ query, first: Math.min(48, Math.max(1, Math.round(Number(props().count)) || 12)), signal }),
          sample: ownProducts
            ? {
                title: '',
                filters: [],
                productFilters: [],
                pageInfo: NO_MORE,
                nodes: found(ownProducts).slice(0, Math.min(48, Math.max(1, Math.round(Number(props().count)) || 12))),
                totalCount: found(ownProducts).length
              }
            : samples && { ...samples.grid, totalCount: samples.grid.nodes.length }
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
      // What was found for other words goes at once, and a search for them is dropped.
      if (asQuery(text) !== query) query = '';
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
    },
    /** For the site's search history: Back brings the words back, and what they found (runtime/search-history.js). */
    history: {
      capture: () => ({ typed }),
      restore(kept) {
        if (typeof kept?.typed !== 'string') return;
        typed = kept.typed;
        settle(typed);
      }
    }
  };
}

// ---------------------------------------------------------------------------
// A product's own page: its options, the variant they make, and buying it
// ---------------------------------------------------------------------------

const PRODUCT = Symbol('shop product');
/** A storefront product page's own product, as its route read it (generator/storefront.ts, StorefrontPage). */
const PAGE_PRODUCT = Symbol.for('siteorigin.storefront-product');

/**
 * A product, the options chosen and the variant they make. `props()` gives `product`, a binding; without one it is the
 * product the page's address names (/products/<handle>). `state` is `available`, `sold-out`, `missing` (the product does
 * not come in that combination), `checking` while Shopify is asked, `failed` when it could not be, or `unsupported` for
 * a product sold only as a subscription.
 */
export function productDetails(props) {
  const page = getContext(PAGE_PRODUCT);
  // Left unchosen on a product's own page, it starts with the product the page read for its address, so the first
  // answer the server or the build gives has it; the browser then reads it again, as it reads any product.
  const details = storeRead(() => {
    const asked = productAsked(props);
    const own = props().product == null ? page?.product : undefined;
    return asked && !asked.sampled && own ? { ...asked, seed: own } : asked;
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
          fresh: true,
          read: (signal, client) =>
            client
              .getProductVariant({ id: product.id, selectedOptions: selected, signal })
              .then((v) => (v === 'no-product' ? null : (v ?? { missing: true })))
        }
      : null
  );
  const variant = $derived(local ?? (exact.status === 'ready' && exact.value?.id ? exact.value : undefined));
  const state = $derived.by(() => {
    if (!product || details.status !== 'ready') return 'checking';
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
    get unreached() {
      return details.unreached;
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

/**
 * The retry of the Product details a note is inside, if any: a note given it says what came of reading its product, which
 * is the store not answering, not a list. Called while a component starts.
 */
export const productRetry = () => getContext(PRODUCT)?.retry;

/** The product a control is inside, or null; on its own in the editor, the sample one, as for gridAround. */
export const productAround = () => getContext(PRODUCT) ?? (samples?.alone ? productDetails(() => ({ product: null })) : null);

/**
 * The page's shared cart (#3221), or undefined on a site that sells nothing: what getShopifyCart() in
 * shopify-cart.svelte.js gives, reached by the same context key, since that file is written only for a site connected to
 * a store. Called while a component starts.
 */
export const cartAround = () => getContext(Symbol.for('siteorigin.shopify-cart'));

/**
 * Adds a variant to `cart` (from cartAround) and opens the cart's drawer once it is in. Gives `added`, `failed`, or
 * `no-cart` when the site has no cart.
 */
export async function addToCart(cart, merchandiseId, quantity) {
  if (!cart) return 'no-cart';
  let outcome;
  try {
    outcome = await cart.add(merchandiseId, quantity);
  } catch {
    return 'failed';
  }
  if (!outcome?.ok) return 'failed';
  cart.show();
  return 'added';
}

/**
 * What a Quick add of a product would do, in the buyer's `market` (marketAround's `active`): its one variant's ID,
 * `choose` when there is a choice to make, or `sold-out`.
 */
export async function quickAdd(productId, signal, market) {
  const asking = clientIn(market);
  if (!asking) return { state: 'choose' };
  const found = await asking.getProductPurchase({ id: productId, signal });
  const variants = found?.variants.nodes ?? [];
  if (!found || found.requiresSellingPlan || found.variants.pageInfo.hasNextPage || variants.length !== 1)
    return { state: found && !variants.length ? 'sold-out' : 'choose' };
  return variants[0].availableForSale ? { state: 'add', id: variants[0].id } : { state: 'sold-out' };
}
