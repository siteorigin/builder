/** The packages a new project is made with (templates/sveltekit-brochure): the website's own tools. */
export const STARTER_PACKAGES: ReadonlySet<string> = new Set(['@sveltejs/adapter-cloudflare', '@sveltejs/adapter-netlify', '@sveltejs/adapter-node', '@sveltejs/adapter-static', '@sveltejs/adapter-vercel', '@sveltejs/kit', '@sveltejs/vite-plugin-svelte', 'rolldown', 'svelte', 'vite', 'vitest', 'wrangler']);

/** The public npm registry, where the starter's packages come from (#3820). */
export const PUBLIC_NPM_REGISTRY = 'https://registry.npmjs.org/';
