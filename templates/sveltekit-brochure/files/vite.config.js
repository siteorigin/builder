import { readFileSync } from 'node:fs';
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

// The hosts a server can be built for, named by SITEORIGIN_ADAPTER for one build (`node` when it is not set).
const SERVER_ADAPTERS = ['node', 'vercel', 'netlify', 'cloudflare'];

// The host a build of a server is for: a site built as a server is built for any of them without changing its settings.
function serverAdapter() {
	const name = process.env.SITEORIGIN_ADAPTER;
	if (name === undefined) return 'node';
	if (SERVER_ADAPTERS.includes(name)) return name;
	throw new Error(`SITEORIGIN_ADAPTER is "${name}": set it to one of ${SERVER_ADAPTERS.join(', ')}, or leave it unset to build a Node.js server.`);
}

// A static website: every page is prerendered into plain HTML in the build/ folder, whatever SITEORIGIN_ADAPTER says.
// A server: pages are still prerendered, and it also answers the site's own API endpoints (src/routes/**/+server.js),
// hooks (src/hooks.server.js) and old addresses that redirect. Built for Node.js (node build/index.js) by default, or
// for a host with its own adapter: Vercel (.vercel/output/), Netlify (build/ and .netlify/), or Cloudflare Workers with
// static assets (.svelte-kit/cloudflare/, deployed with wrangler deploy). A host's adapter is loaded only for its build.
async function adapter(settings, build) {
	if (!build || settings.deployTarget !== 'node') return staticAdapter({ pages: 'build', assets: 'build', fallback: undefined, strict: true });
	const host = serverAdapter();
	if (host === 'vercel') return (await import('@sveltejs/adapter-vercel')).default();
	if (host === 'netlify') return (await import('@sveltejs/adapter-netlify')).default();
	if (host === 'cloudflare') return (await import('@sveltejs/adapter-cloudflare')).default();
	return nodeAdapter({ out: 'build' });
}

export default defineConfig(async ({ command, mode, isPreview }) => {
	const settings = command === 'build' || isPreview ? published() : {};
	// The project's tests (npm test, which runs Vitest in its own "test" mode) keep SvelteKit's generated files apart
	// from the preview's, which may be running at the same time.
	const testing = mode === 'test';
	return {
		// A CSS rule the build's minifier cannot read is left out with a warning, as a browser leaves it out, rather than
		// stopping the build: the site's own CSS (Site settings > Custom code) is written by hand.
		css: { lightningcss: { errorRecovery: true } },
		define: { __SO_BUILD_DAY__: JSON.stringify(buildDay()) },
		plugins: [
			sveltekit({
				compilerOptions: {
					runes: ({ filename }) => (filename.split(/[/\\]/).includes('node_modules') ? undefined : true)
				},
				adapter: await adapter(settings, command === 'build'),
				paths: { base: publishedBase(settings) },
				...(testing ? { outDir: '.svelte-kit/vitest' } : {})
			})
		],
		// Test files are looked for in the project's own code, never in the site's files, a build or the app's folders.
		test: { exclude: ['**/node_modules/**', '**/.git/**', '.siteorigin/**', '.svelte-kit/**', 'build/**', 'static/**', '.vercel/**', '.netlify/**', '.wrangler/**'] }
	};
});
