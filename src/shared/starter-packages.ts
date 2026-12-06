/**
 * The packages a new project is made with (templates/sveltekit-brochure): the website's own tools for its preview and
 * for a static or Node.js build (#3823).
 */
export const STARTER_PACKAGES: ReadonlySet<string> = new Set([
  '@sveltejs/adapter-node',
  '@sveltejs/adapter-static',
  '@sveltejs/kit',
  '@sveltejs/vite-plugin-svelte',
  'rolldown',
  'svelte',
  'vite'
]);

/**
 * The packages a site with a server needs to be built for a host with its own adapter, each at the exact version
 * SiteOrigin Builder adds it at, before the site's first build for that host (#3820, #3823). Cloudflare's adapter has
 * Wrangler as its peer. A new project carries none of them: static websites and the Node.js server need none.
 */
export const HOST_TOOL_VERSIONS = {
  vercel: { '@sveltejs/adapter-vercel': '7.0.5' },
  netlify: { '@sveltejs/adapter-netlify': '7.1.1' },
  cloudflare: { '@sveltejs/adapter-cloudflare': '9.0.1', wrangler: '4.171.0' }
} as const satisfies Record<string, Readonly<Record<string, string>>>;

/** The hosts whose build of a site with a server needs packages a new project lacks. */
export type HostToolsHost = keyof typeof HOST_TOOL_VERSIONS;

/** Every host's build tools, by name, at the version each is added at. */
export const HOST_TOOL_PINS: Readonly<Record<string, string>> = Object.assign({}, ...Object.values(HOST_TOOL_VERSIONS));

/** The packages SiteOrigin Builder manages in a project: the starter's, and the hosts' build tools once added. */
export const WEBSITE_TOOL_PACKAGES: ReadonlySet<string> = new Set([...STARTER_PACKAGES, ...Object.keys(HOST_TOOL_PINS)]);

/** The public npm registry, where the starter's packages come from (#3820). */
export const PUBLIC_NPM_REGISTRY = 'https://registry.npmjs.org/';
