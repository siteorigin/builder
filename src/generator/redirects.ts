/**
 * Old addresses kept working: the redirect pages, external redirects and Node.js route modules written for each.
 */
/**
 * Deterministic generator: canonical project documents in, SvelteKit source files out.
 *
 * The same inputs and generator version always produce the same bytes. When `instrument`
 * is set the output additionally carries editor identity attributes; those variants are only
 * ever served in memory to the editor's development server and never written into the
 * portable project source.
 */
import type { PageDoc, ProjectState } from '@shared/types';
import { isFileAddress, routeDir, routeUrl } from '@shared/routes';
import { encodedSuffix, isExternalRedirect, resolveRedirects, type LiveRedirect } from '@shared/redirects';
import { languageDirection, pageDirection, pageLanguage, sameLanguage, siteDirection, siteLanguage } from '@shared/languages';
import { publicUrl } from '@shared/public-url';
import { resolveVisitorText, siteVisitorText } from '@shared/visitor-text';
import { siteMount } from '@shared/crawler-policy';
import { js, HEADER_NOTE, SEARCH_NOINDEX_META } from './primitives';

/**
 * Old addresses kept working, each followed to the page, entry or archive page it sends visitors to, in the order they
 * were kept (see shared/redirects.ts). One that a page or an entry uses now, that is not a valid route, whose page or
 * entry is gone, or that leads to itself, into a loop or nowhere, is left out: a page or entry always wins its route.
 */
export function liveRedirects(state: ProjectState): LiveRedirect[] {
  return resolveRedirects(state).live;
}

/**
 * The old addresses that have a page of their own to send visitors on: every one kept working but a file's
 * ("/s/brochure.pdf", see isFileAddress). A page there would be a folder named as the file, which some systems merge
 * with a page's folder spelled in other capitals, so the host's rules or the server hook alone send it on.
 */
export function redirectPages(state: ProjectState): LiveRedirect[] {
  return liveRedirects(state).filter((r) => !isFileAddress(r.from));
}

/** What a redirect says beyond where it leads, for its files' keys: "" for a permanent one with no query or section. */
export const redirectSaid = (r: Pick<LiveRedirect, 'query' | 'hash' | 'temporary'>) => (r.temporary || r.query || r.hash ? `${r.temporary ? 302 : 301}${r.query}${r.hash}:` : '');

export function redirectFile(from: string): string {
  return `src/routes/${routeDir(from)}/+page.svelte`;
}

/**
 * The page at an old address: it sends visitors on to the page's current address. It is written where a page
 * at that address would be, so a page given the address back simply replaces it. Read with scripts on, it goes
 * as soon as its link has been read, and keeps the query and the section the old link asked for; without them, a
 * meta refresh goes to the page. Either way it works from the prerendered HTML alone, on any static host.
 *
 * A query or section the redirect names is used in place of the old link's. A temporary redirect names no canonical
 * address, since the old one is to be asked for again.
 *
 * The script that goes sits in the body, after the link, never in the head (#1502): WebKit can stop reading the old
 * document once the navigation starts, so a script in the head could leave a page with no body at all while the new
 * page was slow to come. The link it leaves behind already carries the query and the section.
 */
export function generateRedirect(state: ProjectState, from: string, page: Pick<PageDoc, 'route'> & Partial<Pick<PageDoc, 'language'>>, rule: Partial<Pick<LiveRedirect, 'query' | 'hash' | 'temporary'>> = {}): string {
  const base = publicUrl(state.site);
  const query = encodedSuffix(rule.query ?? '', '');
  const hash = encodedSuffix('', rule.hash ?? '');
  const canonical = base && !rule.temporary ? `\n\t<link rel="canonical" href={${js(base + routeUrl(page.route) + query)}} />` : '';
  // Where the script goes: `to` unless the redirect names a query or section, which then replaces the old link's.
  const named = query || hash;
  const resolved = `resolve(${js(page.route)})`;
  const declared = !named ? `const to = ${resolved};` : `const address = ${resolved};\n\tconst to = address + ${js(query + hash)};`;
  const start = !named ? 'to' : query ? `address + ${js(query)}` : 'address';
  // Written into a string of its own, so the section is quoted with double quotes (it can hold none itself).
  const inScript = `${query ? '' : ' + location.search'}${hash ? ` + ${JSON.stringify(hash)}` : ' + location.hash'}`;
  const onGo = `${query ? '' : ' + location.search'}${hash ? ` + ${js(hash)}` : ' + location.hash'}`;
  // The link says where it leads in the language of the page it leads to. The address itself is the site's language's
  // (it is no page), so the link is marked with its own language and direction when they differ from the site's.
  const language = pageLanguage(state.site, page);
  const { words, english } = resolveVisitorText(state.site, language);
  const spoken = english.includes('redirect') ? 'en' : language;
  const dir = spoken === language ? pageDirection(state.site, page) : languageDirection(spoken);
  const marked = (sameLanguage(spoken, siteLanguage(state.site)) ? '' : ` lang=${js(spoken)}`) + (dir === siteDirection(state.site) ? '' : ` dir=${js(dir)}`);
  return (
    HEADER_NOTE('siteorigin/site.json') +
    `<script>
	// ${from} is an old address of a page, kept working for old links and bookmarks.
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';

	${declared}
	/** @type {HTMLAnchorElement} */
	let link;
	// Runs while the HTML is read, just after the link: the link takes the query and section, then the page goes.
	const go = '<' + 'script>var u = ' + JSON.stringify(${start}).replace(/</g, '\\\\u003c') + '${inScript}; document.currentScript.previousElementSibling.href = u; location.replace(u);</' + 'script>';
	// Reached by a link inside the running site instead, the script above never runs: go from here.
	onMount(() => {
		const u = ${start}${onGo};
		link.href = u;
		location.replace(u);
	});
</script>

<svelte:head>
	<meta http-equiv="refresh" content={'0; url=' + to} />
	<meta name="robots" content="noindex" />
	${SEARCH_NOINDEX_META}${canonical}
</svelte:head>

<p><a bind:this={link} href={to}${marked}>{${js(words.redirect)}}</a>{@html go}</p>
`
  );
}

/**
 * The page at an old address that sends visitors to another site (an `https://` address): the same fallback as
 * generateRedirect, without the query and section, which are this site's and not for another's. Read with scripts off, a
 * meta refresh goes there.
 */
export function generateExternalRedirect(state: ProjectState, from: string, url: string): string {
  return (
    HEADER_NOTE('siteorigin/site.json') +
    `<script>
	// ${from} is an old address, kept working for old links and bookmarks: it sends visitors to another site.
	import { onMount } from 'svelte';

	const to = ${js(url)};
	/** @type {HTMLAnchorElement} */
	let link;
	// Runs while the HTML is read, just after the link: the link is set, then the visitor goes.
	const go = '<' + 'script>var u = ' + JSON.stringify(to).replace(/</g, '\\\\u003c') + '; document.currentScript.previousElementSibling.href = u; location.replace(u);</' + 'script>';
	// Reached by a link inside the running site instead, the script above never runs: go from here.
	onMount(() => {
		link.href = to;
		location.replace(to);
	});
</script>

<svelte:head>
	<meta http-equiv="refresh" content={'0; url=' + to} />
	<meta name="robots" content="noindex" />
	${SEARCH_NOINDEX_META}
</svelte:head>

<p><a bind:this={link} href={to}>{${js(siteVisitorText(state.site).redirect)}}</a>{@html go}</p>
`
  );
}

/** The route module beside an old address's page, which a Node.js server answers it with (generateRedirectModule). */
export function redirectModuleFile(from: string): string {
  return `src/routes/${routeDir(from)}/+page.js`;
}

/**
 * Where a Node.js server's permanent redirect from an old address sends visitors (generateRedirectModule), before the
 * query of a move within the site: the address under the site's sub-path, escaped as a browser sends it. Another site's
 * address goes as written, escaped as a header carries it, and names a section (an empty one when it has none) so the
 * browser never carries the old link's section across to that site, as the page at the old address never did.
 */
export function nodeRedirectLocation(state: ProjectState, to: string): string {
  if (!isExternalRedirect(to)) return siteMount(state.site) + routeUrl(to);
  const href = new URL(to).href;
  return href.includes('#') ? href : `${href}#`;
}

/**
 * Where that server sends a request for the old address with the query `asked` ("?…" or ""): a move within the site
 * takes the query along unless the redirect names its own, then goes to the section the redirect names.
 */
export function nodeRedirectAnswer(state: ProjectState, r: Pick<LiveRedirect, 'to' | 'query' | 'hash'>, asked: string): string {
  const location = nodeRedirectLocation(state, r.to);
  return isExternalRedirect(r.to) ? location : location + (encodedSuffix(r.query, '') || asked) + encodedSuffix('', r.hash);
}

/**
 * The route module beside an old address's page on a website built as a Node.js server (shared/deploy-target.ts): the
 * server answers the address with a redirect to where it leads now, permanent (HTTP 301) or temporary (302), as the
 * static hosts' rules do (./host-redirects), instead of with the page. The address is not prerendered, so adapter-node
 * passes it to SvelteKit rather than sending a file, and answers it with or without its trailing slash. Within the
 * site the query goes along unless the redirect names one, and a browser keeps the section the old link asked for
 * unless the redirect names one. Another site's address is sent as written, without them (nodeRedirectLocation).
 *
 * The editor's preview, and a link followed inside the running site, still show the page, which sends visitors on.
 */
export function generateRedirectModule(state: ProjectState, from: string, r: Pick<LiveRedirect, 'to' | 'query' | 'hash' | 'temporary'>): string {
  const location = nodeRedirectLocation(state, r.to);
  const query = encodedSuffix(r.query, '');
  const hash = encodedSuffix('', r.hash);
  const target = isExternalRedirect(r.to)
    ? `${js(location)}, { external: [${js(new URL(r.to).origin)}] }`
    : query
      ? js(location + query + hash)
      : `${js(location)} + url.search${hash ? ` + ${js(hash)}` : ''}`;
  const status = r.temporary ? 302 : 301;
  return `// Generated by SiteOrigin Builder from siteorigin/site.json. ${from} is an old address, kept working for old links
// and bookmarks: the Node.js server answers it with a ${r.temporary ? 'temporary redirect (HTTP 302)' : 'permanent redirect (HTTP 301)'} to where it leads now.
import { redirect } from '@sveltejs/kit';
import { browser, dev } from '$app/env';

export const prerender = false;
export const trailingSlash = 'ignore';

export function load(${isExternalRedirect(r.to) || query ? '' : '{ url }'}) {
	// The editor's preview, and a link followed inside the running site, show the page, which sends visitors on.
	if (dev || browser) return;
	redirect(${status}, ${target});
}
`;
}
