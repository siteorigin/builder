import { createHash } from 'node:crypto';
import { closeSync, cpSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainThread } from 'node:worker_threads';
import nodeAdapter from '@sveltejs/adapter-node';
import staticAdapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

// How the site is published, written by SiteOrigin Builder from Site settings: the sub-path it lives under (for example
// "/my-site" on GitHub Pages), from its public URL, and whether it is built as a static website or a Node.js server.
function published() {
	try {
		const settings = JSON.parse(readFileSync(new URL('./src/lib/siteorigin/paths.json', import.meta.url), 'utf8'));
		return settings && typeof settings === 'object' ? settings : {};
	} catch {
		return {};
	}
}

// The sub-path the site is published under. Development always runs at the root.
function publishedBase(settings) {
	const { base } = settings;
	return typeof base === 'string' && /^(\/[\w.-]+)*$/.test(base) ? base : '';
}

// The date the site is built on, on the building computer's calendar, as YYYY-MM-DD: a list of a collection's entries
// that compares a date with today shows that day's entries in the built pages, until each visitor's own date takes over
// (src/lib/siteorigin/runtime/today.js).
function buildDay(now = new Date()) {
	const pad = (n, w = 2) => String(n).padStart(w, '0');
	return `${pad(now.getFullYear(), 4)}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

// The build's version, as SvelteKit names it (kit.version.name): a digest of everything the site is built from (every
// file of the project but its packages, its builds and its hidden folders, with its .env files; the public variables
// in its environment, the build day and the host), so building the same site again makes the same files, and a host
// already serving them need not be sent them again. Any change gives a new name, which tells pages open in a browser
// to load afresh after it is published.
const UNVERSIONED = new Set(['node_modules', 'build', 'siteorigin', 'siteorigin.project.json']);
function buildVersion(day, catalog) {
	const root = fileURLToPath(new URL('./', import.meta.url));
	const hash = createHash('sha256');
	const chunk = Buffer.alloc(1 << 16);
	// Read a piece at a time: a large video in static/ is never held whole.
	const add = (path) => {
		let fd;
		try {
			fd = openSync(join(root, path), 'r');
			hash.update(`file\0${path}\0${fstatSync(fd).size}\0`);
			for (let n; (n = readSync(fd, chunk, 0, chunk.length, null)) > 0; ) hash.update(chunk.subarray(0, n));
		} catch {
			hash.update(`unreadable\0${path}\0`);
		} finally {
			if (fd !== undefined) closeSync(fd);
		}
	};
	const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
	// What a build writes elsewhere than its usual folders: SvelteKit's output moved to a folder of its own (outDir), a
	// build folder being mounted at the site's sub-path (mount), and the copy of this file Vite writes beside it when it
	// cannot write one in node_modules.
	const generated = (e) => (e.isDirectory() ? e.name === 'build.mounted' || existsSync(join(root, e.name, 'output', 'client', '_app', 'version.json')) : /^vite\.config\.[cm]?[jt]s\.timestamp-/.test(e.name));
	const walk = (dir) => {
		let entries;
		try {
			entries = readdirSync(join(root, dir), { withFileTypes: true });
		} catch {
			return;
		}
		for (const e of entries.sort(byName)) {
			const path = dir ? `${dir}/${e.name}` : e.name;
			if (!dir && (UNVERSIONED.has(e.name) || (e.name.startsWith('.') && !(e.isFile() && e.name.startsWith('.env'))) || generated(e))) continue;
			if (e.isDirectory()) walk(path);
			else if (e.isFile()) add(path);
			else if (e.isSymbolicLink()) hash.update(`link\0${path}\0${readlinkSync(join(root, path))}\0`);
		}
	};
	walk('');
	// The public variables the build is given in its environment, which a static website has built in as it does those
	// its .env files set: SiteOrigin Builder gives a static website's this way, from .env on its own computer.
	for (const name of Object.keys(process.env).filter((n) => n.startsWith('PUBLIC_')).sort()) hash.update(`env\0${name}\0${process.env[name]}\0`);
	// The store's products and collections are part of what is built, and no file of the project names them.
	if (catalog.digest) hash.update(`catalog\0${catalog.digest}\0`);
	hash.update(`${day}\0${process.env.SITEORIGIN_ADAPTER ?? ''}\0${buildingHost() ?? ''}`);
	return hash.digest('hex').slice(0, 20);
}

// The products and collections a static website's build makes pages of: what the Shopify store it is connected to has
// published when it is built, at most CATALOG_LIMIT of each, asked with the store's public token. It is built into the
// server code as `__SO_CATALOG__`. SvelteKit reads this file again in the workers that make the pages: they are given
// the digest alone, so every part of one build has one version, whatever changes in the store meanwhile. A store that does not answer stops nothing: those pages are then made in
// the visitor's browser, as every product added later is until the site is built again. With them goes the market the
// build asks in: the site's own, else the store's default, which a visitor's browser holds its own market up to before
// it shows what the build was answered (null when the store does not say).
const CATALOG_LIMIT = 500;
async function storeCatalog(settings) {
	const none = { products: [], collections: [], market: null, digest: '' };
	const { endpoint, token, market } = settings.deployTarget === 'node' ? {} : (settings.storefront ?? {});
	if (typeof endpoint !== 'string') return none;
	if (!isMainThread && process.env.SITEORIGIN_CATALOG !== undefined) return { ...none, digest: process.env.SITEORIGIN_CATALOG };
	const hash = createHash('sha256');
	const list = async (field) => {
		const handles = new Set();
		// Counted only once the whole list is in: a list given up says nothing of this build.
		const rows = [];
		for (let after = null; handles.size < CATALOG_LIMIT; ) {
			// Which products a store shows depends on the country, so it is asked as the pages ask it.
			const response = await answered(endpoint, {
				method: 'POST',
				headers: { 'content-type': 'application/json', ...(token ? { 'x-shopify-storefront-access-token': token } : {}) },
				body: JSON.stringify({ query: `query ($after: String, $country: CountryCode, $language: LanguageCode) @inContext(country: $country, language: $language) { ${field}(first: 100, after: $after) { nodes { handle updatedAt } pageInfo { hasNextPage endCursor } } }`, variables: { after, country: market?.country, language: market?.language } }),
				redirect: 'error'
			});
			const page = response.data?.[field];
			if (!page) throw new Error('it did not answer with a list');
			for (const { handle, updatedAt } of page.nodes) {
				if (handles.size >= CATALOG_LIMIT || typeof handle !== 'string' || !/^[\p{L}\p{N}\p{M}_-]+$/u.test(handle)) continue;
				handles.add(handle);
				rows.push(`${field}\0${handle}\0${updatedAt}\0`);
			}
			if (!page.pageInfo.hasNextPage || page.pageInfo.endCursor === after) break;
			after = page.pageInfo.endCursor;
		}
		if (handles.size >= CATALOG_LIMIT) console.warn(`The build makes pages of the first ${CATALOG_LIMIT} ${field} of the store. The others are made in the visitor’s browser.`);
		for (const row of rows) hash.update(row);
		return [...handles];
	};
	// One list the store does not give leaves the other's pages as they are.
	const found = {};
	for (const field of ['products', 'collections'])
		try {
			found[field] = await list(field);
		} catch (e) {
			found[field] = [];
			console.warn(`The Shopify store did not give its ${field} (${e.message}), so no ${field} pages are built ahead: each is made in the visitor’s browser.`);
		}
	const built = found.products.length || found.collections.length;
	const asked = built ? (market ?? (await defaultMarket(endpoint, token))) : null;
	if (asked) hash.update(`market\0${asked.country}\0${asked.language}\0`);
	const digest = built ? hash.digest('hex') : '';
	process.env.SITEORIGIN_CATALOG = digest;
	return { ...found, market: asked ? { country: asked.country, language: asked.language } : null, digest };
}

// The market a store answers in when none is asked for (its default country and language), or null when it does not say.
async function defaultMarket(endpoint, token) {
	try {
		const response = await answered(endpoint, {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...(token ? { 'x-shopify-storefront-access-token': token } : {}) },
			body: JSON.stringify({ query: '{ localization { country { isoCode } language { isoCode } } }' }),
			redirect: 'error'
		});
		const { country, language } = response.data?.localization ?? {};
		const market = { country: country?.isoCode, language: language?.isoCode };
		return /^[A-Z]{2}$/.test(market.country ?? '') && /^[A-Z]{2,3}(?:_[A-Z]{2})?$/.test(market.language ?? '') ? market : null;
	} catch {
		return null;
	}
}

// The store's answer, asked for again after a moment when it fails in a way that can pass: a busy store says so with HTTP
// 429 or 5xx, or in the answer itself.
async function answered(endpoint, request) {
	for (let tries = 1; ; tries++) {
		try {
			const response = await fetch(endpoint, { ...request, signal: AbortSignal.timeout(15000) });
			const passing = response.status === 429 || response.status >= 500;
			if (!response.ok) throw Object.assign(new Error(`it answered ${response.status}`), { passing });
			const body = await response.json();
			if (body.errors?.some((e) => e.extensions?.code === 'THROTTLED')) throw Object.assign(new Error('it is busy'), { passing: true });
			return body;
		} catch (e) {
			if (tries === 3 || e.passing === false) throw e;
		}
		await new Promise((done) => setTimeout(done, tries * 500));
	}
}

// A product or collection the build does not make ahead is no broken link: the visitor's browser makes it. Only an address
// a handle can have is one: a missing file there (size-chart.pdf) is a broken link still.
function notAhead(base) {
	return ({ status, path, message }) => {
		let at = path.slice(base.length);
		try {
			at = decodeURI(at);
		} catch {
			// Kept as written: no handle.
		}
		if (status !== 404 || !/^\/(?:products|collections)\/[\p{L}\p{N}\p{M}_-]+\/?$/u.test(at)) throw new Error(message);
	};
}

// The routes a build may find no page of: the store had no product or no collection, or did not answer. Each page's
// built.json is written only with the page.
const CATALOG_ROUTES = ['/products/[handle]', '/collections/[handle]', '/products/[handle]/built.json', '/collections/[handle]/built.json'];
function unseenRoutes({ routes, message }) {
	if (!routes.every((id) => CATALOG_ROUTES.includes(id))) throw new Error(message);
}

// How a static website shows a product or collection it has no page of, as one added since it was built. No host knows
// its address, so it answers with the not-found page (404.html), which sends the visitor on to an empty page of the
// site's own (_shop/) that takes the address back and asks the store. Host rewrites are not used: some hosts would put
// them ahead of the pages the build did make.
const SHELL = '_shop';
async function storefrontShell(builder, folder, base) {
	const missing = `${folder}/404.html`;
	if (!existsSync(missing)) return;
	const address = JSON.stringify(`^${base.replace(/[.]/g, '\\.')}/(?:products|collections)/[^/?#]+/?(?:[?#]|$)`);
	const first = (file, code) => {
		const html = readFileSync(file, 'utf8');
		const at = html.search(/<head[^>]*>/i);
		if (at < 0) throw new Error(`${file} has no <head>.`);
		const end = html.indexOf('>', at) + 1;
		writeFileSync(file, html.slice(0, end) + code + html.slice(end));
	};
	const shell = `${folder}/${SHELL}/index.html`;
	mkdirSync(dirname(shell), { recursive: true });
	await builder.generateFallback(shell);
	first(shell, `<meta name="robots" content="noindex"><script>try{var to=decodeURIComponent(location.hash.slice(1));history.replaceState(null,"",new RegExp(${address}).test(to)?to:${JSON.stringify(`${base}/shop/`)})}catch(e){}</script>`);
	first(missing, `<script>(function(l){var to=l.pathname+l.search+l.hash;if(new RegExp(${address}).test(to))l.replace(${JSON.stringify(`${base}/${SHELL}/#`)}+encodeURIComponent(to))})(location)</script>`);
}

// The hosts a server can be built for, named by SITEORIGIN_ADAPTER for one build (`node` when it is not set).
const SERVER_ADAPTERS = ['node', 'vercel', 'netlify', 'cloudflare'];

// Set by a host while it builds the website from its Git repository. SiteOrigin Builder's own builds never carry them.
const HOST_VARIABLES = [
	['WORKERS_CI', 'workers'],
	['CF_PAGES', 'pages'],
	['NETLIFY', 'netlify'],
	['VERCEL', 'vercel']
];

// The host building the website, or null for any other build.
function buildingHost() {
	return HOST_VARIABLES.find(([name]) => process.env[name])?.[1] ?? null;
}

// The adapter a build of a server is for: what SITEORIGIN_ADAPTER names, else the host that is building it, else Node.js.
function serverAdapter(host) {
	const name = process.env.SITEORIGIN_ADAPTER;
	if (name !== undefined) {
		if (SERVER_ADAPTERS.includes(name)) return name;
		throw new Error(`SITEORIGIN_ADAPTER is "${name}": set it to one of ${SERVER_ADAPTERS.join(', ')}, or leave it unset to build a Node.js server.`);
	}
	if (host === 'pages') throw new Error('Cloudflare Pages cannot run this website’s server code: import the repository into Cloudflare Workers instead (Workers & Pages > Create > Workers).');
	if (host === 'workers') return 'cloudflare';
	return host ?? 'node';
}

// A host serves the folder it publishes at the root of its address. A website under a sub-path has its files at that
// sub-path inside the folder, as each host's server adapter lays them out. The host's rule files stay at the top, and so
// does a copy of the not-found page.
function mount(folder, base) {
	if (!base) return;
	const held = `${folder}.mounted`;
	renameSync(folder, held);
	mkdirSync(dirname(folder + base), { recursive: true });
	renameSync(held, folder + base);
	for (const file of ['_headers', '_redirects']) if (existsSync(`${folder + base}/${file}`)) renameSync(`${folder + base}/${file}`, `${folder}/${file}`);
	if (existsSync(`${folder + base}/404.html`)) cpSync(`${folder + base}/404.html`, `${folder}/404.html`);
}

// Vercel's Build Output API (.vercel/output/), written by adapter-static with no options, with two things it leaves out:
// the files of a website under a sub-path go there, and a missing address shows the not-found page.
function vercelStatic(base, shell = async () => {}) {
	const zeroConfig = staticAdapter();
	return {
		name: zeroConfig.name,
		async adapt(builder) {
			await zeroConfig.adapt(builder);
			const file = '.vercel/output/config.json';
			const config = JSON.parse(readFileSync(file, 'utf8'));
			await shell(builder, '.vercel/output/static');
			mount('.vercel/output/static', base);
			if (base) config.overrides = Object.fromEntries(Object.entries(config.overrides ?? {}).map(([page, to]) => [`${base.slice(1)}/${page}`, to]));
			if (existsSync(`.vercel/output/static${base}/404.html`)) config.routes.push({ src: '/.*', status: 404, dest: '/404.html' });
			writeFileSync(file, JSON.stringify(config, null, '  '));
		}
	};
}

// Netlify's functions, built anywhere but on Netlify (SITEORIGIN_ADAPTER=netlify): adapter-netlify's server code imports
// SvelteKit and its packages by name and leaves finding them to Netlify's own build, which a function sent as it is
// never has, so it would fail on every address it answers. Each function's module the adapter wrote keeps its routing
// (its `export const config`, which Netlify reads) and loads a bundle of everything it imported instead, packages and
// all, in .netlify/v1/bundle/; the server code bundled into it is removed.
function netlifyBundled(netlify) {
	const root = '.netlify/v1';
	const functions = `${root}/functions`;
	return {
		...netlify,
		async adapt(builder) {
			await netlify.adapt(builder);
			if (!existsSync(functions)) return;
			const { build } = await import('rolldown');
			const { parseAst } = await import('rolldown/parseAst');
			const modules = readdirSync(functions).filter((f) => f.endsWith('.mjs'));
			const routing = new Map(modules.map((f) => [f, functionConfig(`${functions}/${f}`, parseAst)]));
			rmSync(`${root}/bundle`, { recursive: true, force: true });
			const { output } = await build({
				input: Object.fromEntries(modules.map((f) => [f.slice(0, -'.mjs'.length), `./${functions}/${f}`])),
				platform: 'node',
				logLevel: 'warn',
				output: { dir: `${root}/bundle`, format: 'esm', entryFileNames: '[name].mjs', chunkFileNames: 'chunks/[name]-[hash].js' }
			});
			// Only the adapter's own server code, never the project's sources or its packages, which were bundled too: a
			// module below .netlify/v1, however its path is spelled (through a link or not), and outside the bundle.
			const roots = [...new Set([resolve(root), realpathSync(root)])];
			const own = (id) =>
				isAbsolute(id) &&
				roots.some((at) => {
					const rel = relative(at, id);
					return !!rel && !rel.startsWith('..') && !isAbsolute(rel) && rel.split(/[/\\]/)[0] !== 'bundle';
				});
			for (const id of new Set(output.flatMap((o) => (o.type === 'chunk' ? o.moduleIds : [])))) if (own(id)) for (const file of [id, `${id}.map`]) rmSync(file, { force: true });
			for (const f of modules) writeFileSync(`${functions}/${f}`, `export { default } from '../bundle/${f}';\n\nexport const config = ${JSON.stringify(routing.get(f), null, '\t')};\n`);
			builder.log.minor('Bundled the server code into each Netlify function');
		}
	};
}

// The routing a Netlify function's module exports (`export const config`), which adapter-netlify writes as plain JSON.
function functionConfig(file, parseAst) {
	const source = readFileSync(file, 'utf8');
	for (const node of parseAst(source).body) {
		const declared = node.type === 'ExportNamedDeclaration' && node.declaration?.type === 'VariableDeclaration' ? node.declaration.declarations : [];
		const config = declared.find((d) => d.id.type === 'Identifier' && d.id.name === 'config' && d.init);
		if (config) return JSON.parse(source.slice(config.init.start, config.init.end));
	}
	throw new Error(`${file} has no routing (export const config) for Netlify.`);
}

// A static website in the folder `folder`.
function staticFiles(folder, base = '', after = () => {}, shell = async () => {}) {
	const files = staticAdapter({ pages: folder, assets: folder, fallback: undefined, strict: true });
	return {
		name: files.name,
		async adapt(builder) {
			await files.adapt(builder);
			await shell(builder, folder);
			mount(folder, base);
			after();
		}
	};
}

// Cloudflare Workers Builds deploys with `npx wrangler deploy`, which reads .wrangler/deploy/config.json to find the
// configuration a build wrote: here, a Worker of static files alone, serving build/.
// Workers Builds gives the name of the Worker the repository was imported as.
function workerOfFiles() {
	const given = process.env.WRANGLER_CI_OVERRIDE_NAME || String(JSON.parse(readFileSync('package.json', 'utf8')).name ?? '');
	const name = given.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 63).replace(/^-+|-+$/g, '') || 'website';
	mkdirSync('.wrangler/deploy', { recursive: true });
	writeFileSync('.wrangler/deploy/wrangler.json', JSON.stringify({ name, compatibility_date: '2026-08-04', previews: {}, assets: { directory: '../../build', not_found_handling: '404-page' } }, null, 2));
	writeFileSync('.wrangler/deploy/config.json', JSON.stringify({ configPath: 'wrangler.json' }));
}

// A static website: every page is prerendered into plain HTML, whatever SITEORIGIN_ADAPTER says, in the build/ folder,
// or where the host building it looks: .vercel/output/ on Vercel, .svelte-kit/cloudflare/ on Cloudflare Pages (its
// SvelteKit preset), and build/ served by a Worker on Cloudflare Workers Builds.
// A server: pages are still prerendered, and it also answers the site's own API endpoints (src/routes/**/+server.js),
// hooks (src/hooks.server.js) and old addresses that redirect. Built for Node.js (node build/index.js) by default, or
// for a host with its own adapter: Vercel (.vercel/output/), Netlify (build/ and .netlify/), or Cloudflare Workers with
// static assets (.svelte-kit/cloudflare/, deployed with wrangler deploy). A host's adapter is loaded only for its build.
async function adapter(settings, build) {
	const host = build ? buildingHost() : null;
	if (!build || settings.deployTarget !== 'node') {
		const base = publishedBase(settings);
		const shell = build && settings.storefront ? (builder, folder) => storefrontShell(builder, folder, base) : undefined;
		if (host === 'vercel') return vercelStatic(base, shell);
		if (host === 'netlify') return staticFiles('build', base, undefined, shell);
		if (host === 'pages') return staticFiles('.svelte-kit/cloudflare', base, undefined, shell);
		if (host === 'workers') return staticFiles('build', base, workerOfFiles, shell);
		if (shell) return staticFiles('build', '', undefined, shell);
		return staticAdapter({ pages: 'build', assets: 'build', fallback: undefined, strict: true });
	}
	const target = serverAdapter(host);
	if (target === 'vercel') return (await hostAdapter('vercel'))();
	if (target === 'netlify') {
		const netlify = (await hostAdapter('netlify'))();
		// Netlify's own build packages the functions with their packages; any other build bundles them itself.
		return host === 'netlify' && process.env.SITEORIGIN_ADAPTER === undefined ? netlify : netlifyBundled(netlify);
	}
	if (target === 'cloudflare') return (await hostAdapter('cloudflare'))();
	return nodeAdapter({ out: 'build' });
}

// A host's adapter is not among the website's own packages until the site is first built for that host (SiteOrigin
// Builder adds it then), so it is imported by a name worked out here: Vite looks for no package the preview never needs.
async function hostAdapter(target) {
	const name = `@sveltejs/adapter-${target}`;
	try {
		return (await import(name)).default;
	} catch (e) {
		if (e?.code !== 'ERR_MODULE_NOT_FOUND' || !String(e.message).includes(`'${name}'`)) throw e;
		const tools = target === 'cloudflare' ? `${name} wrangler` : name;
		throw new Error(`This website's build for ${HOST_NAMES[target]} needs ${name}, which isn't installed: run npm install --save-dev --save-exact ${tools} (README.md says which versions), then build again.`);
	}
}

const HOST_NAMES = { vercel: 'Vercel', netlify: 'Netlify', cloudflare: 'Cloudflare' };

export default defineConfig(async ({ command, mode, isPreview }) => {
	const settings = command === 'build' || isPreview ? published() : {};
	// The project's tests (npm test, which runs Vitest in its own "test" mode; SiteOrigin Builder adds Vitest with a
	// project's first test) keep SvelteKit's generated files apart from the preview's, which may be running at the same time.
	const testing = mode === 'test';
	// A publish may name the day to build for (SITEORIGIN_BUILD_DAY): a preview's, so publishing it live builds the very
	// website previewed, whatever day that is (#3882).
	const pinned = process.env.SITEORIGIN_BUILD_DAY;
	const day = pinned && /^\d{4}-\d{2}-\d{2}$/.test(pinned) ? pinned : buildDay();
	const catalog = command === 'build' ? await storeCatalog(settings) : { products: [], collections: [], market: null, digest: '' };
	return {
		// Vite's cache is the project's own, beside SvelteKit's generated files, wherever its packages are installed.
		cacheDir: '.svelte-kit/cache/vite',
		// A CSS rule the build's minifier cannot read is left out with a warning, as a browser leaves it out, rather than
		// stopping the build: the site's own CSS (Site settings > Custom code) is written by hand.
		css: { lightningcss: { errorRecovery: true } },
		define: { __SO_BUILD_DAY__: JSON.stringify(day), ...(settings.storefront ? { __SO_CATALOG__: JSON.stringify({ products: catalog.products, collections: catalog.collections, market: catalog.market }) } : {}) },
		plugins: [
			sveltekit({
				compilerOptions: {
					runes: ({ filename }) => (filename.split(/[/\\]/).includes('node_modules') ? undefined : true)
				},
				adapter: await adapter(settings, command === 'build'),
				paths: { base: publishedBase(settings) },
				...(command === 'build' ? { version: { name: buildVersion(day, catalog) } } : {}),
				...(command === 'build' && settings.storefront && settings.deployTarget !== 'node' ? { prerender: { handleUnseenRoutes: unseenRoutes, handleHttpError: notAhead(publishedBase(settings)), concurrency: 8 } } : {}),
				...(testing ? { outDir: '.svelte-kit/vitest' } : {})
			})
		],
		// Test files are looked for in the project's own code, never in the site's files, a build or the app's folders.
		test: { exclude: ['**/node_modules/**', '**/.git/**', '.siteorigin/**', '.svelte-kit/**', 'build/**', 'static/**', '.vercel/**', '.netlify/**', '.wrangler/**'] }
	};
});
