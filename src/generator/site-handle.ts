/**
 * The site's server hook: SvelteKit's `handle`, the redirects of moved files and the header, language and not-found answers it gives.
 */
/**
 * Deterministic generator: canonical project documents in, SvelteKit source files out.
 *
 * The same inputs and generator version always produce the same bytes. When `instrument`
 * is set the output additionally carries editor identity attributes; those variants are only
 * ever served in memory to the editor's development server and never written into the
 * portable project source.
 */
import type { ProjectState } from '@shared/types';
import { isFileAddress, routeUrl } from '@shared/routes';
import { encodedSuffix, isExternalRedirect } from '@shared/redirects';
import { routeHeaders } from './host-redirects';
import { NOT_FOUND_ROUTE } from '@shared/not-found';
import { HTML_ATTR, HTML_START } from '@shared/languages';
import { siteMount } from '@shared/crawler-policy';
import { derived } from './cache';
import { js, RUNTIME_DIR } from './primitives';
import { VITE_OVERLAY_WATCH_JS } from '@shared/preview-frame';
import { preloadFontFiles } from './tokens';
import { GUEST_HEADER } from './markup';
import { nodeRedirectLocation } from './redirects';
import { liveRedirects } from '@shared/redirects';
import { notFoundSections } from './not-found';
import { languagesByRoute, routeDirectionsJs, routeLanguagesJs } from './route-languages';

/** The project file of the generated server hook. SvelteKit runs one: a project's own takes its place. */
export const SERVER_HOOK_FILE = 'src/hooks.server.js';

/** The library file, under RUNTIME_DIR, that exports the site's server hook as SITE_HANDLE for any hook to run. */
export const SITE_HANDLE_FILE = 'handle.server.js';

/** The name the site's server hook goes by in SITE_HANDLE_FILE. */
export const SITE_HANDLE = 'siteoriginHandle';

/** The site's server hook as a project's own src/hooks.server.ts runs it, beside its own `handle`. */
export const SITE_HANDLE_USAGE = `import { sequence } from '@sveltejs/kit/hooks';
import { ${SITE_HANDLE} } from '#lib/siteorigin/runtime/${SITE_HANDLE_FILE}';

export const handle = sequence(${SITE_HANDLE}, yourHandle);`;

/** SITE_HANDLE_USAGE as a comment in a generated file. */
const commentedUsage = () => SITE_HANDLE_USAGE.replace(/^(?=.)/gm, '// ').replace(/^$/gm, '//');

/**
 * src/hooks.server.js, while the project has no server hook of its own: it runs the site's (generateSiteHandle) as
 * SvelteKit's `handle`. In the editor's preview it also keeps a page's render error for the editor to say.
 */
export function generateServerHook(instrument = false): string {
  // The editor's preview only: an error a page meets while it renders keeps its own message beside SvelteKit's
  // "Internal Error", for the note a code placement shows in its place and the editor's page problem (#1526). A live
  // session's guest is given SvelteKit's own words.
  const handleError = instrument
    ? `
/** The editor's preview only: what went wrong while a page rendered, for the editor to say. */
export function handleError({ error, event, kind }) {
	// A guest of a live session is shown the site, not what went wrong on the host's machine. A page the server fetches
	// for another while rendering it is sent without the guest's mark, so says nothing either.
	if (kind !== 'unknown' || event?.isSubRequest || event?.request?.headers?.has(${js(GUEST_HEADER)})) return;
	return { soRenderError: String((error && error.message) || error).slice(0, 2000) };
}
`
    : '';
  const from = `'./lib/siteorigin/runtime/${SITE_HANDLE_FILE}'`;
  // The editor's preview only: SvelteKit's own error page, the one it answers with when the site's layout cannot load,
  // has no layout to carry the watch for Vite's overlay that the site's pages do (VITE_OVERLAY_WATCH_JS, #4509).
  const handle = instrument
    ? `import { ${SITE_HANDLE} } from ${from};

const OVERLAY_WATCH = ${js(`<script>${VITE_OVERLAY_WATCH_JS}</script>`)};
const VITE_CLIENT = '<script type="module" src="/@vite/client"></script>';

/** The editor's preview only: SvelteKit's own error page watches for Vite's overlay as the site's pages do. */
export function handle(input) {
	const response = ${SITE_HANDLE}(input);
	return typeof response?.then === 'function' ? response.then(watchErrorPage) : watchErrorPage(response);
}

/** Every other answer is passed on as it came. */
function watchErrorPage(response) {
	if (!(response instanceof Response) || response.status < 400 || !response.headers.get('content-type')?.startsWith('text/html'))
		return response;
	return response.text().then((html) => {
		const page =
			html.includes(VITE_CLIENT) && !html.includes('__siteoriginBuildError') ? html.replace(VITE_CLIENT, OVERLAY_WATCH + VITE_CLIENT) : html;
		const headers = new Headers(response.headers);
		headers.delete('content-length');
		return new Response(page, { status: response.status, statusText: response.statusText, headers });
	});
}
`
    : `export { ${SITE_HANDLE} as handle } from ${from};
`;
  return `// Generated by SiteOrigin Builder. Runs the site's server hook (${RUNTIME_DIR.slice('src/'.length)}/${SITE_HANDLE_FILE}).
// A project that needs a server hook of its own replaces this file with src/hooks.server.ts and runs the site's
// beside its own:
//
${commentedUsage()}
${handle}${handleError}`;
}

/**
 * Each old file address kept working, as the server hook looks it up: its decoded path, then where it goes, with what
 * nodeRedirectAnswer adds there: the query asked for unless the redirect names its own, then its section.
 */
function fileRedirects(
  state: ProjectState
): Array<[path: string, answer: [location: string, keepsQuery: boolean, hash: string, status: 301 | 302]]> {
  const mount = siteMount(state.site);
  return liveRedirects(state)
    .filter((r) => isFileAddress(r.from))
    .map((r) => [
      decodeURI(mount + routeUrl(r.from)),
      [
        nodeRedirectLocation(state, r.to) + encodedSuffix(r.query, ''),
        !isExternalRedirect(r.to) && !r.query,
        encodedSuffix('', r.hash),
        r.temporary ? 302 : 301
      ]
    ]);
}

/**
 * The site's server hook, exported as SITE_HANDLE from RUNTIME_DIR/SITE_HANDLE_FILE: the generated src/hooks.server.js
 * runs it, and a project's own hook runs it beside its own with SvelteKit's sequence(). Hosts serve 404.html at
 * whatever address was missing, however deep, where addresses relative to the page lead nowhere. While the site is built, this makes every address in the not-found page start
 * from the site's root, under the sub-path SvelteKit builds it for: the page is built at that sub-path's /404.html.
 * The shared header and footer's links to sections the page does not have go to a page that has them. That part
 * only runs during a build: the dev server serves the page where it was built.
 *
 * On a site in more than one language it also gives each page, prerendered or previewed, the language it is written
 * in: app.html names the site's, and the opening <html> tag of a page in another language gets that page's lang
 * instead, and its dir when that language runs the other way from the site's. The hook carries its own list of
 * languages, so it never depends on another generated file for them. A site in one language has the not-found part
 * alone.
 *
 * While the site keeps a file's old address (isFileAddress), the hook also answers it with its redirect (HTTP 301, or
 * 302 for a temporary one), as a Node.js server needs: it has no page to send visitors on from.
 *
 * Every answer the server makes once the site is live also carries the headers the host's rules give the files it
 * serves (host-redirects.ts, routeHeaders: the baseline security headers, and noindex while the site is hidden from
 * search engines), each only where the answer sets none of its own (#2956).
 */
export function generateSiteHandle(state: ProjectState): string {
  const usage = `// src/hooks.server.js runs it; a server hook of the project's own (src/hooks.server.ts) runs it beside its own:
//
${commentedUsage()}`;
  const sections = `/** Sections the shared header and footer link to "on this page", with the page that has each. */
const SECTIONS = ${js(notFoundSections(state))};
`;
  // The website's pages ask for the theme fonts they show first from <head> (#1487). The editor's preview has the
  // same hook: SvelteKit's dev server lists no fonts to preload, so it is never asked about one there.
  // Worked out on its own, so a font used for the first time elsewhere remakes the hook only when the list changes.
  const fonts = derived(state, 'preloadFontFiles', preloadFontFiles);
  const preload = fonts.length
    ? `
/** The theme font faces every page shows first (body text, headings), as project files. */
const FONTS = new Set(${js(fonts)});

/** What each page's <head> asks the browser for early: SvelteKit's scripts and styles, and the fonts above. */
const preload = ({ type, filename }) => type === 'js' || type === 'css' || (type === 'font' && FONTS.has(filename));
`
    : '';
  const plain = fonts.length ? 'resolve(event, { preload })' : 'resolve(event)';
  const withPreload = fonts.length ? 'preload, ' : '';
  // A file's old address has no page: the hook is what sends it on, where no host rule did first.
  const moved = derived(state, 'fileRedirects', fileRedirects);
  const redirects = moved.length
    ? `
/**
 * Old addresses of files, as a browser's path reads once decoded: where each goes, whether the query goes along, the
 * section that follows it, and the redirect's status.
 * Each is matched exactly, capitals included.
 */
const FILES = new Map(${js(moved)});

/**
 * The answer to a request for one of those, or null for any other. While the site is built, a link to one is given an
 * empty answer, which writes no file: the host's rules (or this hook, on a Node.js server) send it on. The development
 * server answers as it does any address without a page.
 */
function fileRedirect(event) {
	if (dev || (event.request.method !== 'GET' && event.request.method !== 'HEAD')) return null;
	let path = event.url.pathname;
	try {
		path = decodeURI(path);
	} catch {
		// A path that does not decode is none of these.
	}
	const found = FILES.get(path);
	if (!found) return null;
	if (building) return new Response(null, { status: 204 });
	const [location, keepsQuery, hash, status] = found;
	return new Response(null, { status, headers: { location: location + (keepsQuery ? event.url.search : '') + hash } });
}
`
    : '';
  const answerFiles = moved.length
    ? `	const moved = fileRedirect(event);
	if (moved) return withSiteHeaders(moved);
`
    : '';
  const imports = `import { building, dev } from '$app/env';
import { publishNotFound } from './not-found.js';
`;
  // Every answer the site's server makes carries the headers its host's rules give the files it serves (#2956).
  const headers = `
/** The headers every answer of the site's server carries, as the host's rules give each file it serves. */
const SITE_HEADERS = ${js(routeHeaders(state.site))};

/**
 * \`answer\` (a response, or one to come) with each of SITE_HEADERS it does not set itself, whatever the case of its
 * name: what a page, an endpoint or a hook after this one sets stays as it is. Nothing is added while the site is built,
 * since its pages are written as files the host serves with its own rules, nor on the development server.
 */
function withSiteHeaders(answer) {
	if (building || dev) return answer;
	return typeof answer?.then === 'function' ? answer.then(siteHeaders) : siteHeaders(answer);
}

function siteHeaders(response) {
	// Anything but a final answer (a switch to another protocol, say) is left as it is.
	if (!(response instanceof Response) || response.status < 200) return response;
	let out = response;
	for (const [name, value] of SITE_HEADERS) {
		if (out.headers.has(name)) continue;
		try {
			out.headers.set(name, value);
		} catch {
			// One whose headers cannot change (as fetch() or Response.redirect() makes it) is copied first, body and all.
			out = new Response(out.body, out);
			out.headers.set(name, value);
		}
	}
	return out;
}
`;
  if (!languagesByRoute(state).length)
    return `// Generated by SiteOrigin Builder. Makes 404.html, the not-found page, work at any missing address.
${usage}
${imports}
${sections}${preload}${headers}${redirects}
export function ${SITE_HANDLE}({ event, resolve }) {
${answerFiles}	if (!building || event.route.id !== ${js(NOT_FOUND_ROUTE)}) return withSiteHeaders(${plain});
	const path = event.url.pathname;
	const base = path.endsWith(${js(NOT_FOUND_ROUTE)}) ? path.slice(0, -${NOT_FOUND_ROUTE.length}) : '';
	return resolve(event, { ${withPreload}transformPageChunk: ({ html }) => publishNotFound(html, base, SECTIONS) });
}
`;
  return `// Generated by SiteOrigin Builder from siteorigin/site.json and siteorigin/pages/*.json. Makes 404.html, the
// not-found page, work at any missing address, and gives each page's <html lang> the language the page is written
// in, and its dir the way that language runs: pages not listed in LANGUAGES are in the site's language, and pages not
// listed in DIRECTIONS run the site's way, both of which src/app.html names.
${usage}
${imports}
${sections}${preload}${headers}
/** Pages written in another language than the site's, by route, with that language. */
const LANGUAGES = ${routeLanguagesJs(state)};

/** Pages whose text runs the other way from the site's (each also in LANGUAGES), by route, with their direction. */
const DIRECTIONS = ${routeDirectionsJs(state)};

// The document's opening <html> tag, after any doctype and comments, and each of its attributes.
const START = new RegExp(${js(HTML_START.source)}, 'i');
const ATTR = new RegExp(${js(HTML_ATTR.source)}, 'g');

/** The start of a page with these attributes of its opening <html> tag replaced, or added where it has none. */
function withLanguage(html, values) {
	// Only the start of the document is read, however long the page.
	const start = html.slice(0, 65536).replace(START, (_, before, tag, attrs, end) => {
		const found = new Set();
		const own = attrs.replace(ATTR, (attr, space, name) => {
			const key = name.toLowerCase();
			if (!Object.hasOwn(values, key)) return attr;
			found.add(key);
			return \`\${space}\${key}="\${values[key]}"\`;
		});
		const added = Object.keys(values)
			.filter((key) => !found.has(key))
			.map((key) => \` \${key}="\${values[key]}"\`)
			.join('');
		return \`\${before}<\${tag}\${own}\${added}\${end}\`;
	});
	return start + html.slice(65536);
}
${redirects}
export function ${SITE_HANDLE}({ event, resolve }) {
${answerFiles}	const id = event.route.id;
	const notFound = building && id === ${js(NOT_FOUND_ROUTE)};
	const lang = id && Object.hasOwn(LANGUAGES, id) ? LANGUAGES[id] : null;
	if (!notFound && !lang) return withSiteHeaders(${plain});
	const root = lang ? (Object.hasOwn(DIRECTIONS, id) ? { lang, dir: DIRECTIONS[id] } : { lang }) : null;
	const path = notFound ? event.url.pathname : '';
	const base = path.endsWith(${js(NOT_FOUND_ROUTE)}) ? path.slice(0, -${NOT_FOUND_ROUTE.length}) : '';
	let first = true;
	return withSiteHeaders(
		resolve(event, {
			${withPreload}transformPageChunk: ({ html }) => {
				// The opening <html> tag comes first: only the first chunk can hold it.
				const page = root && first ? withLanguage(html, root) : html;
				first = false;
				return notFound ? publishNotFound(page, base, SECTIONS) : page;
			}
		})
	);
}
`;
}
