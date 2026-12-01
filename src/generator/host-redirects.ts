/**
 * The hosts' own rules for the old addresses kept working: an HTTP 301 (moved permanently) from each old address
 * straight to where it leads now, which search engines read as the page having moved, or an HTTP 302 for one that is
 * only temporary. Each old address also keeps its
 * page (see generateRedirect), which sends visitors on from any host, but with HTTP 200, as a page that is there.
 *
 * `_redirects` (in static/, so a build puts it at the root of the website) is read by Cloudflare Pages and Netlify,
 * one rule per line. The two read it differently, so it is written for the host the site names (SiteDoc.redirectHost),
 * or for the host a publish goes straight to, whatever the site names (onHost, #2642):
 *
 * - Cloudflare Pages always follows a rule, ahead of any page at the address, but matches the address exactly, so each
 *   old address gets a rule with its trailing slash and one without. It refuses Netlify's forced status (`301!`).
 * - Netlify serves a page that is there ahead of a rule unless the rule is forced (`301!`), and matches an address with
 *   or without its trailing slash, so one forced rule covers both.
 *
 * A file's old address ("/s/brochure.pdf") gets one rule, exactly as it is. It has no page of its own, so the rule is
 * what sends visitors on.
 *
 * Vercel reads neither: with the host set to Vercel, `vercel.json` beside the project's package.json (and at the root
 * of an exported website) gives it the same rules. Addresses are written as browsers send them (percent-encoded), under
 * the site's sub-path when its public URL has one.
 *
 * The hosts' caching rules go beside them (#1487): `_headers` (Cloudflare Pages and Netlify, written for every site)
 * and the `headers` of Vercel's `vercel.json` let browsers and the host's CDN keep the files SvelteKit builds into
 * `_app/immutable/` for a year without asking again. The build names each of those files by its contents, so a file
 * that changes gets a new address. Nothing else is: `static/assets/` keeps an author's own file at the name they gave
 * it, and a responsive copy shares its original's hash, so those addresses keep the host's own caching.
 *
 * A website built as a Node.js server (SiteDoc.deployTarget) is not served by these hosts' own static serving, so it
 * gets neither redirect file: the server answers each old address with the same HTTP 301 or 302 itself, from a route module
 * beside the old address's page (generateRedirectModule), and a file's from the site's server hook
 * (generateSiteHandle).
 */
import { isFileAddress, routeUrl } from '@shared/routes';
import { siteMount } from '@shared/crawler-policy';
import { siteNoindex } from '@shared/seo';
import { encodedSuffix, isExternalRedirect, resolveRedirects } from '@shared/redirects';
import type { ProjectState, RedirectHost, SiteDoc } from '@shared/types';
import { runsOnNode } from '@shared/deploy-target';
import { derived } from './cache';

/** Where the generated project keeps the rules Cloudflare Pages and Netlify read. */
export const HOST_REDIRECTS_FILE = 'static/_redirects';
/** Where it keeps Vercel's, beside package.json; an exported website has it at its root. */
export const VERCEL_CONFIG_FILE = 'vercel.json';
/** Where it keeps the caching rules Cloudflare Pages and Netlify read. */
export const HOST_HEADERS_FILE = 'static/_headers';
/**
 * The empty file that turns off GitHub Pages' Jekyll build (#1905), which would otherwise leave out every file and
 * folder whose name starts with `_`: `_app/` (the site's scripts, styles and fonts), `_headers` and `_redirects`.
 */
export const NOJEKYLL_FILE = 'static/.nojekyll';
/** How long a browser or CDN may keep a file whose address changes with its contents: a year, never asking again. */
export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
/** SvelteKit's folder of built files named by their contents (its default `appDir`, `_app`). */
const IMMUTABLE_DIR = '/_app/immutable/';

/** Browser hardening every route of the site gets: none of it changes how a page renders or what it may embed. */
export const BASELINE_SECURITY_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ['X-Content-Type-Options', 'nosniff'],
  ['Referrer-Policy', 'strict-origin-when-cross-origin'],
  ['X-Frame-Options', 'SAMEORIGIN'],
  ['Permissions-Policy', 'camera=(), microphone=(), geolocation=()']
];

/** What a site hidden from search engines as a whole (SiteDoc.noindex) sends with every file, PDFs and images too. */
export const NOINDEX_HEADER: readonly [string, string] = ['X-Robots-Tag', 'noindex'];

/** The headers every route of the site gets: the baseline, and noindex while the whole site is hidden from search. */
function routeHeaders(site: Pick<SiteDoc, 'noindex'>): ReadonlyArray<readonly [string, string]> {
  return siteNoindex(site) ? [...BASELINE_SECURITY_HEADERS, NOINDEX_HEADER] : BASELINE_SECURITY_HEADERS;
}

/** The host the site's redirect rules are written for: Cloudflare Pages unless it names another. */
export function redirectHost(site: Pick<SiteDoc, 'redirectHost'>): RedirectHost {
  return site.redirectHost === 'netlify' || site.redirectHost === 'vercel' ? site.redirectHost : 'cloudflare';
}

/**
 * `state` with its rules written for `host` (#2642): a site published straight to a host gets that host's own rules,
 * whatever the Redirects setting names, which decides only for a website or project exported as files. The same state
 * when no host is given or it already names that one.
 */
export function onHost(state: ProjectState, host: RedirectHost | null | undefined): ProjectState {
  if (!host || redirectHost(state.site) === host) return state;
  const { redirectHost: _setting, ...site } = state.site;
  void _setting;
  return { ...state, site: host === 'cloudflare' ? site : { ...site, redirectHost: host } };
}

/** An old address the website keeps, where it sends visitors in the end, and the status that sends them. */
type Rule = { from: string; to: string; suffix: string; status: 301 | 302 };

function redirectRules(state: ProjectState): Rule[] {
  return derived(state, 'redirectRules', (s) => resolveRedirects(s).live.map((r): Rule => ({ from: r.from, to: r.to, suffix: encodedSuffix(r.query, r.hash), status: r.temporary ? 302 : 301 })));
}

/** An address as the website has it: under its sub-path, escaped as a browser sends it. */
const publicPath = (mount: string, route: string) => mount + routeUrl(route);

/** Where a rule sends visitors, as the host writes it: another site's address as it is kept. */
const destinationOf = (mount: string, r: Rule) => (isExternalRedirect(r.to) ? r.to : publicPath(mount, r.to) + r.suffix);

/**
 * The paths an old address is asked for at, for a host that matches them exactly: a route with its trailing slash and
 * without, and a file's as it is, the only way its old website answered.
 */
const spellings = (from: string, path: string): string[] => (isFileAddress(from) ? [path] : [path, path.replace(/\/$/, '')]);

/** The longest line Cloudflare Pages reads in `_redirects`: it ignores a longer one. */
const CLOUDFLARE_LINE_MAX = 1000;

/**
 * The old addresses whose rule is too long for Cloudflare Pages, which would leave it out without a word: a long
 * address sent on with the queries and sections of a chain. Empty for another host, and for a Node.js server.
 */
export function overlongHostRules(state: ProjectState): string[] {
  if (runsOnNode(state.site) || redirectHost(state.site) !== 'cloudflare') return [];
  const mount = siteMount(state.site);
  return redirectRules(state).flatMap((r) => (`${publicPath(mount, r.from)} ${destinationOf(mount, r)} ${r.status}`.length > CLOUDFLARE_LINE_MAX ? [r.from] : []));
}

/** What Project health and the export say about one of them. */
export const overlongRuleMessage = (from: string) => `The rule for the old address ${from} is too long for Cloudflare Pages, which leaves it out. Shorten where it sends visitors (its query or section, say) in Site settings, under Redirects.`;

/**
 * The site's `_redirects`, for the host it names (see the top of this file): null while it keeps no old address.
 * Rules keep the order the old addresses were kept in.
 */
export function generateHostRedirects(state: ProjectState): string | null {
  // A Node.js server reads no host's rules: it answers its old addresses itself (generateRedirectModule).
  if (runsOnNode(state.site)) return null;
  const rules = redirectRules(state);
  if (!rules.length) return null;
  const mount = siteMount(state.site);
  const netlify = redirectHost(state.site) === 'netlify';
  const lines = rules.flatMap((r) => {
    const source = publicPath(mount, r.from);
    const target = destinationOf(mount, r);
    return netlify ? [`${source} ${target} ${r.status}!`] : spellings(r.from, source).map((s) => `${s} ${target} ${r.status}`);
  });
  const kinds = rules.some((r) => r.status === 302) ? 'a permanent (HTTP 301) or temporary (HTTP 302) redirect' : 'a permanent redirect (HTTP 301)';
  const header = [
    `# Old addresses of this website, each sent on to where it is now with ${kinds}.`,
    `# Written for ${netlify ? 'Netlify' : 'Cloudflare Pages'} by SiteOrigin Builder from siteorigin/site.json.`
  ];
  return [...header, ...lines].join('\n') + '\n';
}

/**
 * The site's `_headers`, which Cloudflare Pages and Netlify read the same way: the built files named by their
 * contents (see the top of this file) cached for a year, under the site's sub-path when it has one. Written whatever
 * the host, as `_redirects` is, so moving the built website to either host keeps it.
 */
export function generateHostHeaders(state: ProjectState): string {
  return [
    '# Files the build names by their contents, which browsers and the host may keep for a year without asking again.',
    '# Written for Cloudflare Pages and Netlify by SiteOrigin Builder.',
    `${siteMount(state.site)}${IMMUTABLE_DIR}*`,
    `  Cache-Control: ${IMMUTABLE_CACHE_CONTROL}`,
    '',
    siteNoindex(state.site) ? '# Baseline browser security and privacy headers for every route of the site, and the site hidden from search engines.' : '# Baseline browser security and privacy headers for every route of the site.',
    `${siteMount(state.site)}/*`,
    ...routeHeaders(state.site).map(([key, value]) => `  ${key}: ${value}`)
  ].join('\n') + '\n';
}

/**
 * Whether a generated file only tunes caching (#1487) or the host's build, so that a file of the author's own at its
 * path takes its place without a word: `_headers`, `.nojekyll`, and a `vercel.json` with no redirect in it. Redirect rules are not given up that way,
 * since an old address would then answer as a page that is there.
 */
export function yieldsToOwnFile(path: string, content: string | Uint8Array): boolean {
  if (path === HOST_HEADERS_FILE || path === NOJEKYLL_FILE) return true;
  if (path !== VERCEL_CONFIG_FILE || typeof content !== 'string') return false;
  try {
    return !Object.hasOwn(JSON.parse(content) as object, 'redirects');
  } catch {
    return false;
  }
}

/**
 * The site's `vercel.json` while its host is Vercel, null otherwise: the caching rule of `_headers` (see
 * generateHostHeaders), and the HTTP 301 and 302 rules while the site keeps an old address.
 */
export function generateVercelConfig(state: ProjectState): string | null {
  if (redirectHost(state.site) !== 'vercel' || runsOnNode(state.site)) return null;
  const rules = redirectRules(state);
  const mount = siteMount(state.site);
  const headers = [{ source: `${mount}${IMMUTABLE_DIR}(.*)`, headers: [{ key: 'Cache-Control', value: IMMUTABLE_CACHE_CONTROL }] },
    // Under a sub-path the mount's own address, served without a trailing slash, takes the headers too.
    { source: mount ? `${mount}(/.*)?` : '/(.*)', headers: routeHeaders(state.site).map(([key, value]) => ({ key, value })) }
  ];
  if (!rules.length) return JSON.stringify({ headers }, null, '\t') + '\n';
  // Vercel matches the address as given, so each old address has a rule for each way it is asked for (spellings).
  const redirects = rules.flatMap((r) => {
    const source = publicPath(mount, r.from);
    return spellings(r.from, source).map((s) => ({ source: s, destination: destinationOf(mount, r), statusCode: r.status }));
  });
  return JSON.stringify({ headers, redirects }, null, '\t') + '\n';
}
