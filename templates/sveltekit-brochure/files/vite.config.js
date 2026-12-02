import { createHash } from 'node:crypto';
import { closeSync, cpSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
function buildVersion(day) {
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
	hash.update(`${day}\0${process.env.SITEORIGIN_ADAPTER ?? ''}\0${buildingHost() ?? ''}`);
	return hash.digest('hex').slice(0, 20);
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
function vercelStatic(base) {
	const zeroConfig = staticAdapter();
	return {
		name: zeroConfig.name,
		async adapt(builder) {
			await zeroConfig.adapt(builder);
			const file = '.vercel/output/config.json';
			const config = JSON.parse(readFileSync(file, 'utf8'));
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
function staticFiles(folder, base = '', after = () => {}) {
	const files = staticAdapter({ pages: folder, assets: folder, fallback: undefined, strict: true });
	return {
		name: files.name,
		async adapt(builder) {
			await files.adapt(builder);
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
		if (host === 'vercel') return vercelStatic(base);
		if (host === 'netlify') return staticFiles('build', base);
		if (host === 'pages') return staticFiles('.svelte-kit/cloudflare', base);
		if (host === 'workers') return staticFiles('build', base, workerOfFiles);
		return staticAdapter({ pages: 'build', assets: 'build', fallback: undefined, strict: true });
	}
	const target = serverAdapter(host);
	if (target === 'vercel') return (await import('@sveltejs/adapter-vercel')).default();
	if (target === 'netlify') {
		const netlify = (await import('@sveltejs/adapter-netlify')).default();
		// Netlify's own build packages the functions with their packages; any other build bundles them itself.
		return host === 'netlify' && process.env.SITEORIGIN_ADAPTER === undefined ? netlify : netlifyBundled(netlify);
	}
	if (target === 'cloudflare') return (await import('@sveltejs/adapter-cloudflare')).default();
	return nodeAdapter({ out: 'build' });
}

export default defineConfig(async ({ command, mode, isPreview }) => {
	const settings = command === 'build' || isPreview ? published() : {};
	// The project's tests (npm test, which runs Vitest in its own "test" mode) keep SvelteKit's generated files apart
	// from the preview's, which may be running at the same time.
	const testing = mode === 'test';
	const day = buildDay();
	return {
		// A CSS rule the build's minifier cannot read is left out with a warning, as a browser leaves it out, rather than
		// stopping the build: the site's own CSS (Site settings > Custom code) is written by hand.
		css: { lightningcss: { errorRecovery: true } },
		define: { __SO_BUILD_DAY__: JSON.stringify(day) },
		plugins: [
			sveltekit({
				compilerOptions: {
					runes: ({ filename }) => (filename.split(/[/\\]/).includes('node_modules') ? undefined : true)
				},
				adapter: await adapter(settings, command === 'build'),
				paths: { base: publishedBase(settings) },
				...(command === 'build' ? { version: { name: buildVersion(day) } } : {}),
				...(testing ? { outDir: '.svelte-kit/vitest' } : {})
			})
		],
		// Test files are looked for in the project's own code, never in the site's files, a build or the app's folders.
		test: { exclude: ['**/node_modules/**', '**/.git/**', '.siteorigin/**', '.svelte-kit/**', 'build/**', 'static/**', '.vercel/**', '.netlify/**', '.wrangler/**'] }
	};
});
