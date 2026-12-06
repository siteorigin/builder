/**
 * The storefront's pages in the website (#3219), while the site is connected to a Shopify store: one route for every
 * product and one for every collection, whatever the store sells, with the shop's own page and its search. The cart and its page are ./shopify-cart's.
 *
 * Both ways a site is built share the pages, their templates and src/shared/storefront/ (copied into the website): what
 * differs is who asks Shopify. A site with a server asks on each visit (+page.server.js), with the store's private
 * token when its host gives one, so the first answer already holds the product, and an unknown handle is a 404. A static
 * website asks with the public token alone: while it is built, for the pages of the products and collections
 * vite.config.js found, and in the visitor's browser for every other, and for what may have changed since.
 *
 * Everything written here is the site's own code: nothing in it needs SiteOrigin Builder to run.
 */
import type { ComponentDefinition, ProjectState } from '@shared/types';
import type { CatalogueKind } from '@shared/storefront/routes';
import { STOREFRONT_PAGES } from '@shared/storefront/routes';
import { crawlerRules } from '@shared/crawler-policy';
import { CACHE_SECONDS } from '@shared/storefront/cache';
import { publicUrl } from '@shared/public-url';
import { storefrontEndpoint } from '@shared/shopify/connection';
import { siteLanguage } from '@shared/languages';
import { siteNoindex } from '@shared/seo';
import { hasStorefront, storefrontTemplate } from '@engine/storefront-templates';
import { STOREFRONT_LIBRARY } from './shopify-files.generated';
import { marketCookieName } from './shopify-cart';
import { MARKET_DEPENDENCY } from './shopify-market';

export const STOREFRONT_DIR = 'src/lib/siteorigin/storefront';
/** The storefront's own sitemap, beside the site's: its addresses are the store's, known only once it is asked. */
export const STOREFRONT_SITEMAP = 'sitemap-shop.xml';
/** The file beside each product's and collection's page a static website's build makes, with what the store answered for it. */
export const BUILT_FILE = 'built.json';
/** The variable a host gives the store's private Storefront API token in. */
export const PRIVATE_TOKEN_VARIABLE = 'SHOPIFY_STOREFRONT_PRIVATE_TOKEN';
/** The pages of the visitor's text the storefront says, dropped from a site without one. */
export const STOREFRONT_TEXT_PREFIX = 'store';

const NOTE = '// Written by SiteOrigin Builder for the site’s Shopify storefront. Edits are replaced the next time the site is saved.\n';
const PAGE_NOTE =
  '<!-- Written by SiteOrigin Builder for the site’s Shopify storefront. Edits are replaced the next time the site is saved. -->\n';
const js = (v: string) => JSON.stringify(v);

/** Whether the website lists its storefront for search engines: it has a public address and is not hidden from them. */
export const listsStorefront = (state: Pick<ProjectState, 'site'>): boolean =>
  hasStorefront(state.site) && !!publicUrl(state.site) && !siteNoindex(state.site);

/** The connection and the site as every storefront page reads them: nothing in it is secret. */
function config(state: ProjectState, image: string | null, ownShop: boolean): string {
  const { site } = state;
  const own = {
    name: site.name,
    description: typeof site.description === 'string' ? site.description : '',
    url: publicUrl(site)?.replace(/\/+$/, '') ?? null,
    image,
    locale: siteLanguage(site),
    noindex: siteNoindex(site),
    // What the storefront's sitemap leaves out (storefrontSitemap).
    closed: crawlerRules(site).paths,
    ownShop
  };
  const seconds = site.storefront?.cacheSeconds;
  return `${NOTE}// Sent to visitors' browsers: the store's public connection, and never a private token.
export const CONNECTION = ${JSON.stringify(site.shopify, null, '\t')};

export const SITE = ${JSON.stringify(own, null, '\t')};

/** How many seconds a server keeps a catalogue answer; 0 asks Shopify on every visit. */
export const KEEP_SECONDS = ${typeof seconds === 'number' && seconds >= 0 ? seconds : CACHE_SECONDS};

/** The cookie the buyer's market is kept in (runtime/shopify-market.svelte.js), and what the pages' data depends on. */
export const MARKET_COOKIE = ${js(marketCookieName(state))};
export const MARKET_DEPENDENCY = ${js(MARKET_DEPENDENCY)};
`;
}

const HEAD_SVELTE = `${PAGE_NOTE}<script>
	import { SITE } from './config.js';
	import { storefrontHead } from './pages';
	import { visitorText } from '../runtime/visitor-text.js';

	// \`title\`: what a page that cannot show its product or collection keeps of it.
	let { data, title = '' } = $props();
	const text = visitorText();
	const head = $derived(storefrontHead(data, SITE, text(), title));
	// The structured data as a script of its own: storefrontHead writes it so that no product's text can end it.
	const graph = $derived(head.graph ? \`<script type="application/ld+json">\${head.graph}<\${'/'}script>\` : '');
</script>

<svelte:head>
	<title>{head.title}</title>
	{#if head.description}
		<meta name="description" content={head.description} />
		<meta property="og:description" content={head.description} />
		<meta name="twitter:description" content={head.description} />
	{/if}
	<meta property="og:type" content={head.type} />
	<meta property="og:title" content={head.title} />
	<meta name="twitter:card" content={head.image ? 'summary_large_image' : 'summary'} />
	<meta name="twitter:title" content={head.title} />
	{#if head.canonical}
		<link rel="canonical" href={head.canonical} />
		<meta property="og:url" content={head.canonical} />
	{/if}
	{#if head.image}
		<meta property="og:image" content={head.image} />
		<meta name="twitter:image" content={head.image} />
		{#if head.imageAlt}
			<meta property="og:image:alt" content={head.imageAlt} />
			<meta name="twitter:image:alt" content={head.imageAlt} />
		{/if}
	{/if}
	{#if head.noindex}
		<meta name="robots" content="noindex" />
	{/if}
	{#if graph}
		{@html graph}
	{/if}
</svelte:head>
`;

/** One storefront page: its data as the route's loader gave it, and on a static website what the store says now. */
const pageSvelte = (product: string, collection: string) => `${PAGE_NOTE}<script>
	import { onMount, setContext } from 'svelte';
	import { afterNavigate, invalidate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import NotFound from '../runtime/NotFound.svelte';
	import Product from '../${product}';
	import List from '../${collection}';
	import Head from './Head.svelte';
	import { MARKET_DEPENDENCY, SITE } from './config.js';
	import { cataloguePath, listProps, productProps } from './index';
	import { visitorText } from '../runtime/visitor-text.js';

	// \`again\` asks the store for the same page once more, and says whether the buyer's market is still the one it asked in
	// (static websites: see ask.js).
	let { data, again = false } = $props();
	const text = visitorText();

	// A page built earlier shows what the store said then until the browser has asked again. A store that does not answer
	// changes nothing on a page that has its product; a product the store no longer has is not found.
	let asked = $state.raw(null);
	const shown = $derived(asked && asked.of === data ? asked.now : data.storefront);
	const missing = $derived(!!asked && asked.of === data && asked.now === null && !asked.failed);
	const failed = $derived(!shown && (data.failed || (!!asked && asked.of === data && asked.failed)));
	// What a page that cannot show its product keeps of it, whatever market it was answered in: its title, above the note.
	const held = $derived.by(() => {
		const kept = failed ? (data.held ?? data.storefront) : null;
		return kept?.kind === 'product' ? kept.product : kept?.kind === 'collection' ? kept.collection : null;
	});
	// A Product details left unchosen in the template starts with this page's product, so the first answer has it. Not
	// one built in another market than the buyer's, which it asks for in theirs instead.
	setContext(Symbol.for('siteorigin.storefront-product'), {
		get product() {
			return shown?.kind === 'product' && !(shown === data.storefront && data.foreign) ? shown.product : undefined;
		}
	});

	const stop = new AbortController();
	onMount(() => () => stop.abort());
	// Asks the store again, as the page's address does, in the buyer's market.
	let trying = $state(false);
	async function retry() {
		trying = true;
		try {
			await invalidate(MARKET_DEPENDENCY);
		} finally {
			trying = false;
		}
	}
	// Only the page a visitor arrives at was built earlier: one they go on to has just asked.
	afterNavigate(({ type }) => {
		if (!again || type !== 'enter') return;
		const of = data;
		again(stop.signal).then(
			({ now, still }) => {
				if (stop.signal.aborted) return;
				// Asked in a market the buyer has since left: never shown, and the page asks again in theirs unless its load
				// already has.
				if (still()) asked = { of, now, failed: false };
				else if (of === data) retry();
			},
			() => {
				// A page built in another market than the buyer's never keeps showing that market's prices.
				if (!stop.signal.aborted && (!of.storefront || of.foreign)) asked = { of, now: null, failed: true };
			}
		);
	});
</script>

{#if missing}
	<NotFound />
{:else}
	<Head data={shown} title={held?.seo?.title || held?.title || ''} />
	{#if !shown}
		<section class="so-container so-store" aria-live="polite" aria-busy={!failed || trying}>
			<h1>{held?.title || text().storeShop}</h1>
			{#if failed}
				<p>{text().storeFailed}</p>
				<button type="button" class="so-btn so-btn--secondary" disabled={trying} onclick={retry}>{text().browseRetry}</button>
			{/if}
		</section>
	{:else if shown.kind === 'product'}
		{#key shown.product.id}<Product {...productProps(shown, SITE, text())} so_eager />{/key}
	{:else}
		{#if shown.kind === 'search'}
			<form class="so-container so-store-search" method="get" action={resolve('/search/')} role="search" data-so-store-search>
				<label for="so-store-q">{text().searchLabel}</label>
				<input id="so-store-q" name="q" type="search" maxlength="200" value={shown.query} />
				<button type="submit">{text().searchButton}</button>
			</form>
		{/if}
		<List {...listProps(shown, SITE, text())} />
		{#if shown.kind === 'shop' && shown.collections.length}
			<nav class="so-container so-store" aria-labelledby="so-store-collections">
				<h2 id="so-store-collections">{text().storeCollections}</h2>
				<ul>
					{#each shown.collections as collection (collection.id)}
						<li><a href={resolve(cataloguePath('collection', collection.handle) ?? '/shop/')}>{collection.title}</a></li>
					{/each}
				</ul>
			</nav>
		{/if}
	{/if}
{/if}

<style>
	.so-store {
		padding-block: var(--so-space-xl, 3rem);
	}
	.so-store-search {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		align-items: center;
		padding-block-start: var(--so-space-xl, 3rem);
	}
	.so-store-search input {
		flex: 1 1 14rem;
		min-inline-size: 0;
		padding: 0.6rem 0.8rem;
		font: inherit;
	}
	.so-store-search button {
		padding: 0.6rem 1.2rem;
		font: inherit;
		cursor: pointer;
	}
</style>
`;

/** A static website's loaders: the same questions, asked with the public token while it is built and by the browser. */
const ASK_JS = `${NOTE}import { building, dev } from '$app/env';
import { error } from '@sveltejs/kit';
import { createStorefrontClient } from '../shopify/client';
import { marketFromCookies, sameMarket } from '../shopify/market';
import { CONNECTION, MARKET_COOKIE, MARKET_DEPENDENCY } from './config.js';
import { loadCollection, loadProduct, loadSearch, loadShop } from './pages';

// The handles the build makes pages of, and the market it asks in, in the build alone: a browser's code never holds them.
const LISTED = import.meta.env.SSR && typeof __SO_CATALOG__ !== 'undefined' ? __SO_CATALOG__ : null;

/**
 * Whether the page a visitor arrived at holds what the build was answered, which SvelteKit reads again in place of asking.
 * Looked for as this module loads, before the page starts and takes it out.
 */
export const replayed = !building && typeof document !== 'undefined' && !!document.querySelector('script[data-sveltekit-fetched]');

/** The page the visitor arrived at, which the build made in the site's own market. */
let arrived = replayed ? location.pathname : null;

/** The market the buyer chose (runtime/shopify-market.svelte.js), or null while they chose none. Never while it is built. */
const chosenMarket = () => (building || typeof document === 'undefined' ? null : marketFromCookies(document.cookie, MARKET_COOKIE));

/**
 * What the store says of one page now, or null for a product or collection it does not have: in the buyer's market, or
 * with \`own\` in the site's own, set or not, as the build asks.
 */
export function ask(kind, { handle, url, fetch, signal, own = false }) {
	const client = createStorefrontClient(CONNECTION, { fetch, market: own ? CONNECTION.market : (chosenMarket() ?? CONNECTION.market) });
	// While it is built, a page has no query: the browser reads its own.
	const query = building ? new URLSearchParams() : url.searchParams;
	const list = { after: query.get('after'), signal };
	if (kind === 'product') return loadProduct(client, handle, list);
	if (kind === 'collection') return loadCollection(client, handle, list);
	if (kind === 'search') return loadSearch(client, query.get('q') ?? '', list);
	return loadShop(client, list);
}

/**
 * StorefrontPage's \`again\`: the page the visitor arrived at, asked for in the buyer's market once it has started, and
 * \`still()\`, whether that is their market yet when the page takes the answer: they may have chosen another meanwhile.
 */
export async function refresh(kind, { handle, url, signal }) {
	const before = chosenMarket();
	const now = await ask(kind, { handle, url, signal });
	return {
		now,
		still: () => {
			const after = chosenMarket();
			return before || after ? sameMarket(before, after) : true;
		}
	};
}

/**
 * What the build was answered for one product's or collection's page, written beside it (${BUILT_FILE}/+server.js), with
 * the market it asked in: the site's own, else the store's default as the build found it, else null for one unknown.
 */
export async function built(kind, { params, url, fetch }) {
	if (!LISTED?.[kind + 's'].includes(params.handle)) error(404, 'Not built ahead');
	const storefront = await ask(kind, { handle: params.handle, url, fetch, own: true }).catch(() => null);
	return { kind, handle: params.handle, market: CONNECTION.market ?? LISTED.market ?? null, storefront };
}

/** Where a product's or collection's page keeps what the build was answered: beside it, whatever the site's path. */
const builtAt = (url) => url.pathname.replace(/\\/?$/, '/') + ${js(BUILT_FILE)};

/** What the build was answered for this page, or null: no page of it was built, or the host answered with something else. */
async function builtFor(kind, handle, url, fetch) {
	// While a site is developed, nothing is built ahead; a collection's later products are not in its first answer. A page
	// being built has no query (and may not read one).
	if (dev || (kind !== 'product' && kind !== 'collection') || (kind === 'collection' && !building && url.searchParams.has('after'))) return null;
	try {
		const response = await fetch(builtAt(url));
		const answer = response.ok ? await response.json() : null;
		return answer?.kind === kind && answer.handle === handle && 'storefront' in answer ? answer : null;
	} catch {
		return null;
	}
}

/** Whether what the build was answered is in the market the buyer asks in: theirs when they chose none. */
const theirs = (answer) => {
	const chosen = chosenMarket();
	return !chosen || sameMarket(chosen, answer.market);
};

/**
 * A page's data. One the store does not answer for while the site is built is left for the browser to ask: the build
 * goes on without the store.
 */
export async function page(kind, { params, url, fetch, depends }) {
	depends(MARKET_DEPENDENCY);
	const about = { handle: params.handle, url, fetch };
	if (building) {
		if (kind === 'product' || kind === 'collection') {
			// Only the pages the build was told to make, whatever links to others: those are made in the visitor's browser.
			if (!LISTED?.[kind + 's'].includes(params.handle)) error(404, 'Not built ahead');
			// Asked through the file beside the page, which the build writes, so a visit that cannot reach the store reads it too.
			return { storefront: (await builtFor(kind, params.handle, url, fetch))?.storefront ?? null };
		}
		return { storefront: await ask(kind, { ...about, own: true }).catch(() => null) };
	}
	// The page the visitor arrived at starts with what the build was answered, in the site's own market, as its HTML
	// shows it; once it has started it asks again in the buyer's (StorefrontPage's \`again\`). Every later page asks in theirs.
	const replay = arrived !== null && url.pathname === arrived;
	if (replay) arrived = null;
	const kept = replay ? await builtFor(kind, params.handle, url, fetch) : null;
	// Whether what this page shows first is another market's than the buyer's: never left on screen should asking again fail.
	if (kept) return kept.storefront ? { storefront: kept.storefront, foreign: !theirs(kept) } : { storefront: null };
	const storefront = await ask(kind, { ...about, own: replay }).catch(() => undefined);
	if (storefront === undefined) {
		// The store did not answer: a page the build made shows what it was answered then, in the buyer's market alone, and
		// keeps its title in any other.
		const answer = await builtFor(kind, params.handle, url, fetch);
		if (answer?.storefront && theirs(answer)) return { storefront: answer.storefront };
		return { storefront: null, failed: true, held: answer?.storefront ?? null };
	}
	// A page built while the store had no such product starts as its HTML does; once it has started it asks again, in the
	// buyer's market (which may sell what the site's own does not), and the store's word then is the last one.
	if (storefront === null && replay) return { storefront: null };
	if (storefront === null) error(404, 'Not found');
	const chosen = chosenMarket();
	return { storefront, foreign: replay && !!chosen && !sameMarket(CONNECTION.market, chosen) };
}
`;

/** A site with a server: the catalogue, asked for by the server alone and kept a few seconds. */
const SERVER_JS = `${NOTE}import * as env from '$app/env/private';
import { error } from '@sveltejs/kit';
import { createServerStorefrontClient } from '../shopify/client.server';
import { createStorefrontClient } from '../shopify/client';
import { parseMarketText } from '../shopify/market';
import { CONNECTION, KEEP_SECONDS, MARKET_COOKIE, MARKET_DEPENDENCY } from './config.js';
import { catalogueCache } from './cache';
import { catalogueHandles, loadCollection, loadProduct, loadSearch, loadShop } from './pages';

/** Catalogue answers every visitor gets alike: never a cart, nor what a visitor searched for. */
const kept = catalogueCache(KEEP_SECONDS);

// Set where the site runs, and read there whether or not src/env.js declares it. Without it the server asks with the
// store's public token. Shopify admin shows the private token under Sales channels > Headless > your storefront >
// Storefront API > Manage > Credentials.
const TOKEN = ${js(PRIVATE_TOKEN_VARIABLE)};

/** The buyer's market, as their cookie keeps it (runtime/shopify-market.svelte.js), else the site's own. */
const marketOf = (event) => parseMarketText(event.cookies.get(MARKET_COOKIE)) ?? CONNECTION.market;

/** A client asking in \`market\`, with the store's private token where the host has one. */
function client(event, market) {
	const privateToken = env[TOKEN] || globalThis.process?.env?.[TOKEN];
	if (!privateToken || CONNECTION.mode === 'mock') return createStorefrontClient(CONNECTION, { market });
	let buyerIp;
	try {
		buyerIp = event.getClientAddress();
	} catch {
		// A host that does not say who asks.
	}
	return createServerStorefrontClient(CONNECTION, { privateToken, buyerIp, market });
}

/** What a kept answer is kept under: the store, its API version, the market it was asked in, and the question. */
const scope = (market, operation, variables) => ({ shop: CONNECTION.shopDomain, apiVersion: CONNECTION.apiVersion, market, operation, variables });

/** What the store says, or the page that says it cannot be reached: never what it answered, which may name the store's setup. */
async function answer(event, load) {
	try {
		return await load();
	} catch (e) {
		console.error('The Shopify store did not answer:', e?.kind ?? e?.name ?? 'unknown error');
		event.setHeaders({ 'cache-control': 'private, no-store' });
		error(e?.kind === 'throttled' ? 503 : 502, 'The store could not be reached.');
	}
}

export async function page(kind, event) {
	event.depends(MARKET_DEPENDENCY);
	const { handle } = event.params;
	const after = event.url.searchParams.get('after')?.slice(0, 1000) || null;
	// One market for the whole answer: the client asks in it, and the answer is kept under it, so a price asked for one
	// country is never shown in another.
	const market = marketOf(event);
	if (kind === 'search') {
		const storefront = await answer(event, () => loadSearch(client(event, market), event.url.searchParams.get('q') ?? '', { after }));
		event.setHeaders({ 'cache-control': 'private, no-store' });
		return { storefront };
	}
	const load = { product: () => loadProduct(client(event, market), handle), collection: () => loadCollection(client(event, market), handle, { after }), shop: () => loadShop(client(event, market), { after }) }[kind];
	const storefront = await answer(event, () => kept.read(scope(market, kind, kind === 'product' ? { handle } : { handle, after }), load));
	if (!storefront) {
		// Never kept on the way: the product may be published a moment later.
		event.setHeaders({ 'cache-control': 'private, no-store' });
		error(404, 'Not found');
	}
	// The server keeps the answer: a browser asks again, so a price it shows is at most that old.
	event.setHeaders({ 'cache-control': 'private, no-cache' });
	return { storefront };
}

/** Every product and collection, for the storefront's sitemap: in the site's own market, whatever the visitor chose. */
export const handles = (event, limit) => answer(event, () => kept.read(scope(CONNECTION.market, 'handles', { limit }), () => catalogueHandles(client(event, CONNECTION.market), limit)));
`;

/** What a static website's build makes pages of: in a server module, so the list is never sent to a browser. */
const CATALOG_JS = `${NOTE}// The handles vite.config.js found in the store when the website is built; none while it is developed.
export const CATALOG = typeof __SO_CATALOG__ === 'undefined' ? { products: [], collections: [] } : __SO_CATALOG__;
`;

const SITEMAP_LIMIT = 10000;

/** The sitemap's route: written once when a static website is built, and answered as the store is now by a server. */
const sitemapRoute = (node: boolean) =>
  `${NOTE}${
    node
      ? `import { SITE } from 'LIB/config.js';
import { storefrontSitemap } from 'LIB/pages';
import { handles } from 'LIB/storefront.server.js';

export const prerender = false;

export async function GET(event) {
	const listed = await handles(event, ${SITEMAP_LIMIT});
	return new Response(storefrontSitemap(SITE.url, listed, SITE), { headers: { 'content-type': 'application/xml', 'cache-control': 'private, no-cache' } });
}
`
      : `import { SITE } from 'LIB/config.js';
import { CATALOG } from 'LIB/catalog.server.js';
import { storefrontSitemap } from 'LIB/pages';

export const prerender = true;

// The products and collections this build made pages of.
export const GET = () => new Response(storefrontSitemap(SITE.url, CATALOG, SITE), { headers: { 'content-type': 'application/xml' } });
`
  }`;

// The cart page at /cart/ is ./shopify-cart's.
type RouteKind = CatalogueKind | 'shop' | 'search';
const ROUTES: ReadonlyArray<{ kind: RouteKind; dir: string }> = [
  { kind: 'product', dir: 'src/routes/products/[handle]' },
  { kind: 'collection', dir: 'src/routes/collections/[handle]' },
  ...(['shop', 'search'] as const).map((kind) => ({ kind, dir: `src/routes${STOREFRONT_PAGES[kind].replace(/\/$/, '')}` }))
];

/**
 * Whether a route file is one the storefront wrote (its note says so, whatever else was edited) or imports its library,
 * which goes when the store does or the site is built another way.
 */
export const importsStorefront = (path: string, text: string): boolean =>
  /^src\/routes\/(?:[^/]+\/)+\+(?:page|server)(?:\.server)?\.(?:js|svelte)$/.test(path) &&
  (text.includes('lib/siteorigin/storefront/') || text.includes('for the site’s Shopify storefront'));

const routePage = (kind: RouteKind, node: boolean) =>
  node
    ? `${PAGE_NOTE}<script>
	import StorefrontPage from 'LIB/StorefrontPage.svelte';

	let { data } = $props();
</script>

<StorefrontPage {data} />
`
    : `${PAGE_NOTE}<script>
	import { page } from '$app/state';
	import StorefrontPage from 'LIB/StorefrontPage.svelte';
	import { refresh, replayed } from 'LIB/ask.js';

	let { data } = $props();
	// A page made by the build asks the store again once it has started; one that has just asked does not.
	const again = replayed && ((signal) => refresh(${js(kind)}, { handle: page.params.handle, url: page.url, signal }));
</script>

<StorefrontPage {data} {again} />
`;

/**
 * What the build was answered for a page, written as a file beside it once the page asks for it while it is made: one
 * question to the store for both, and what a visit that cannot reach the store reads (ask.js).
 */
const builtRoute = (kind: CatalogueKind) => `${NOTE}import { json } from '@sveltejs/kit';
import { built } from 'LIB/ask.js';

export const prerender = true;
export const trailingSlash = 'never';

export const GET = async (event) => json(await built(${js(kind)}, event));
`;

function routeModules(kind: RouteKind, node: boolean): Array<[file: string, source: string]> {
  if (node)
    return [
      [
        '+page.server.js',
        `${NOTE}import { page } from 'LIB/storefront.server.js';\n\nexport const prerender = false;\n\nexport const load = (event) => page(${js(kind)}, event);\n`
      ]
    ];
  const out: Array<[string, string]> = [
    ['+page.js', `${NOTE}import { page } from 'LIB/ask.js';\n\nexport const load = (event) => page(${js(kind)}, event);\n`]
  ];
  if (kind === 'product' || kind === 'collection') {
    // The handles are the build's alone: in a module of their own, they are never sent to a browser.
    out.push([
      '+page.server.js',
      `${NOTE}import { CATALOG } from 'LIB/catalog.server.js';\n\n// The pages this build makes.\nexport const prerender = true;\n\nexport const entries = () => CATALOG.${kind}s.map((handle) => ({ handle }));\n`
    ]);
    out.push([`${BUILT_FILE}/+server.js`, builtRoute(kind)]);
  }
  return out;
}

/** The route module of the cart page (./shopify-cart) on a site with a server: never kept by a cache on the way (#3219). */
export const CART_LOADER_FILE = 'src/routes/cart/+page.server.js';
export const CART_LOADER = `${NOTE}export const prerender = false;\n\nexport function load({ setHeaders }) {\n\tsetHeaders({ 'cache-control': 'private, no-store' });\n}\n`;

/** What the storefront's files need of the generator: each template's file under src/lib/siteorigin/, and the site's sharing image. */
export interface StorefrontParts {
  template: (def: ComponentDefinition) => string;
  image: (state: ProjectState) => string | null;
  /** The file a page at `route` is, as any page of the site's. */
  pageFile: (route: string) => string;
  node: boolean;
}

/** A route's file with its imports of the storefront's library (`LIB/`) written from where it is. */
const fromRoute = (dir: string, source: string) =>
  source.replaceAll("'LIB/", `'${'../'.repeat(dir.split('/').length - 1)}lib/siteorigin/storefront/`);

/** The storefront's library and routes, by project path. A page the site already has at /shop/ or /search/ stands. */
export function addStorefront(
  state: ProjectState,
  files: Map<string, string>,
  file: (key: string, make: (state: ProjectState) => string) => string,
  parts: StorefrontParts
): void {
  if (!hasStorefront(state.site)) return;
  const { node } = parts;
  for (const [name, source] of STOREFRONT_LIBRARY) files.set(`${STOREFRONT_DIR}/${name}`, NOTE + source);
  // Part of what the kept text is kept under: it depends on a page, and not on the site's settings alone.
  const ownShop = files.has(parts.pageFile(STOREFRONT_PAGES.shop));
  files.set(
    `${STOREFRONT_DIR}/config.js`,
    file(ownShop ? 'storefront-config-own-shop' : 'storefront-config', (s) => config(s, parts.image(s), ownShop))
  );
  files.set(`${STOREFRONT_DIR}/Head.svelte`, HEAD_SVELTE);
  files.set(
    `${STOREFRONT_DIR}/StorefrontPage.svelte`,
    pageSvelte(parts.template(storefrontTemplate(state, 'product')), parts.template(storefrontTemplate(state, 'collection')))
  );
  if (node) files.set(`${STOREFRONT_DIR}/storefront.server.js`, SERVER_JS);
  else {
    files.set(`${STOREFRONT_DIR}/ask.js`, ASK_JS);
    files.set(`${STOREFRONT_DIR}/catalog.server.js`, CATALOG_JS);
  }
  for (const { kind, dir } of ROUTES) {
    if (kind in STOREFRONT_PAGES && files.has(parts.pageFile(STOREFRONT_PAGES[kind as keyof typeof STOREFRONT_PAGES]))) continue;
    const route = (name: string, source: string) =>
      files.set(`${dir}/${name}`, fromRoute(`${dir}/${name}`.replace(/\/[^/]+$/, ''), source));
    route('+page.svelte', routePage(kind, node));
    for (const [name, source] of routeModules(kind, node)) route(name, source);
  }
  if (listsStorefront(state))
    files.set(`src/routes/${STOREFRONT_SITEMAP}/+server.js`, fromRoute(`src/routes/${STOREFRONT_SITEMAP}`, sitemapRoute(node)));
}

/**
 * What vite.config.js reads of the storefront in paths.json: that there is one, and, for a static website that builds
 * its products' pages, where to ask for them. Only the public token is here, which every visitor's browser has too.
 */
export function storefrontPaths(state: ProjectState): { storefront?: object } {
  const { shopify, storefront } = state.site;
  if (!hasStorefront(state.site) || !shopify) return {};
  return {
    storefront:
      storefront?.prerender === false
        ? {}
        : {
            endpoint: storefrontEndpoint(shopify),
            ...(shopify.publicToken ? { token: shopify.publicToken } : {}),
            ...(shopify.market ? { market: shopify.market } : {})
          }
  };
}
