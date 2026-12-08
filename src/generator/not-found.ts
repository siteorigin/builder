/**
 * The not-found page: its recovery links and visitor text, the 404 route, and the error page.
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
import { routeDir } from '@shared/routes';
import {
  NOT_FOUND_ENGLISH,
  NOT_FOUND_PIECES,
  NOT_FOUND_ROUTE,
  notFoundEnglish,
  notFoundLinkLabel,
  notFoundLinks,
  notFoundSearch
} from '@shared/not-found';
import {
  languageDirection,
  languageKey,
  pageDirection,
  pageLanguage,
  sameLanguage,
  siteDirection,
  siteLanguage,
  type TextDirection
} from '@shared/languages';
import { visitorTextLanguage, type VisitorTextKey } from '@shared/visitor-text';
import { localizedSiteNames } from '@shared/site-text';
import { collectionIndexRoutes } from '@shared/archives';
import { derived } from './cache';
// checks imports ./index, which re-exports this module: what is read from it here is read at generation time, never while loading.
import { notFoundSectionRoutes } from './checks';
import { searchPageRoute } from './structured-data';
import { js, RUNTIME_DIR, HEADER_NOTE, attrJs, VISITOR_TEXT_FILE, relImport, SEARCH_NOINDEX_META } from './primitives';
import { isDraftPage } from '@engine/published-state';
import { translationVersions } from './translations';
import { languageSections, languagesByRoute, visitorTextCodes } from './route-languages';

/** Where the not-found page sends section links, worked out once per state in a cached run (see notFoundSectionRoutes). */
export const notFoundSections = (state: ProjectState) => derived(state, 'notFoundSections', notFoundSectionRoutes);

/** The route folder of the not-found page. */
export const NOT_FOUND_DIR = `src/routes/${routeDir(NOT_FOUND_ROUTE)}`;

/** The not-found page's content: one component, shown by the 404.html route and by the site's error page. */
export const NOT_FOUND_COMPONENT = `${RUNTIME_DIR}/NotFound.svelte`;

/** The site's error page: SvelteKit shows it, inside the root layout, at an address the site does not have. */
export const ERROR_PAGE_FILE = 'src/routes/+error.svelte';

/** One of the not-found page's recovery links, as it reads in one language. */
export interface NotFoundRecoveryLink {
  label: string;
  route: string;
  /** The language its label is in, and the way that runs, when that is not the language the page reads in. */
  lang?: string;
  dir?: TextDirection;
}

/** Where the not-found page's search box sends words, and where each of its recovery links goes, with its label. */
export interface NotFoundRecovery {
  /** The site's search page for the language, while the author asked for the box and the website has one. */
  search: string | null;
  links: NotFoundRecoveryLink[];
}

/**
 * The not-found page's ways on (src/shared/not-found.ts) as the website has them, for a visitor reading `language` (the
 * site's when not given): the search box only while a published page runs a search from its address, leading to the
 * search page in that language when there is one, and each recovery link only while its page is published or its
 * collection has an index, so the page never sends a visitor who is already lost to another missing address. A link
 * to a page leads to its published version in the language when it has one (#2211), named by that version's title
 * when the author's label is the page's own title; any other label stays the author's, marked with the language of the
 * page it was written for (the site's, for a collection's index) when that is not the language read. The editor's own
 * picture of the page (Site settings, "How the page reads") reads it too.
 */
export function notFoundRecovery(state: ProjectState, language = siteLanguage(state.site)): NotFoundRecovery {
  const search = notFoundSearch(state.site) ? searchPageRoute(state, language) : null;
  const key = languageKey(language);
  const marked = (link: NotFoundRecoveryLink, lang: string, dir: TextDirection): NotFoundRecoveryLink =>
    languageKey(lang) === key ? link : { ...link, lang, dir };
  // The collections' indexes are worked out only for a link to one: listing them walks every archive.
  let indexes: Record<string, string> | undefined;
  const links: NotFoundRecovery['links'] = [];
  for (const { label, link } of notFoundLinks(state.site)) {
    if (link.type === 'collection') {
      indexes ??= collectionIndexRoutes(state);
      if (Object.hasOwn(indexes, link.target))
        links.push(marked({ label, route: indexes[link.target] }, siteLanguage(state.site), siteDirection(state.site)));
      continue;
    }
    const page = Object.hasOwn(state.pages, link.target) ? state.pages[link.target] : undefined;
    if (!page || typeof page.route !== 'string' || isDraftPage(state, page)) continue;
    const version = translationVersions(state, page).find((v) => v.pageId !== page.id && languageKey(v.language) === key);
    const there = version ? state.pages[version.pageId] : undefined;
    const title = there && label === notFoundLinkLabel(page.title) ? notFoundLinkLabel(there.title) : '';
    if (version && title) links.push({ label: title, route: version.route });
    else
      links.push(
        marked({ label, route: version ? version.route : page.route }, pageLanguage(state.site, page), pageDirection(state.site, page))
      );
  }
  return { search, links };
}

/** The not-found page's ways on in the site's language (notFoundRecovery). */
const siteRecovery = (state: ProjectState) => notFoundRecovery(state);

/**
 * The not-found page's recovery links in the site's language, and in each language section's (notFoundLanguageSections)
 * where they read differently, by the section's language in lower case: the page shows the section's at a missing
 * address under it.
 */
function notFoundRecoveryLinks(state: ProjectState): { links: NotFoundRecoveryLink[]; languages: Record<string, NotFoundRecoveryLink[]> } {
  const { links } = notFoundRecovery(state);
  const languages: Record<string, NotFoundRecoveryLink[]> = {};
  if (!links.length) return { links, languages };
  const same = JSON.stringify(links);
  for (const section of languageSections(state)) {
    const code = section.language.toLowerCase();
    if (Object.hasOwn(languages, code)) continue;
    const there = notFoundRecovery(state, section.language).links;
    if (JSON.stringify(there) !== same) languages[code] = there;
  }
  return { links, languages };
}

/**
 * The styles of the not-found page's search box and recovery links, in the page only with the markup they style: a rule
 * for markup the page leaves out is a Svelte unused-selector warning in the exported site.
 */
const NOT_FOUND_SEARCH_CSS = `	.so-not-found__search {
		display: flex;
		flex-direction: column;
		gap: var(--so-space-xs, 0.25rem);
		width: 100%;
		margin-block-start: var(--so-space-md, 1rem);
	}
	.so-not-found__search-row {
		display: flex;
		flex-wrap: wrap;
		gap: var(--so-space-sm, 0.5rem);
	}
	.so-not-found__search-input {
		flex: 1 1 12rem;
		min-width: 0;
		padding: 0.6em 0.8em;
		border: 1px solid currentColor;
		border-radius: var(--so-radius-sm, 0.25rem);
		background: transparent;
		color: inherit;
		font: inherit;
	}
`;

const NOT_FOUND_LINKS_CSS = `	.so-not-found__links {
		display: flex;
		flex-wrap: wrap;
		gap: var(--so-space-sm, 0.5rem) var(--so-space-md, 1rem);
		margin: var(--so-space-sm, 0.5rem) 0 0;
		padding: 0;
		list-style: none;
	}
`;

/**
 * The not-found page's search box: a plain form that opens the site's search page with the words typed (`?q=`), where
 * the site's own search runs them: the search page in the language the page reads in (visitorSearch). The page loads
 * afresh, so a search in a shared header that stays mounted between pages still reads the new words. Its wording is
 * the site's visitor text for a search box.
 */
function notFoundSearchForm(route: string | null): string {
  if (!route) return '';
  // A piece in built-in English on a page in another language is marked as English, read left to right.
  const marked = (key: VisitorTextKey) => ` lang={textLang(${js(key)})} dir={textLang(${js(key)}) ? 'ltr' : undefined}`;
  return `
		<form class="so-not-found__search" role="search" aria-label={text().searchLandmark} method="get" action={resolve(searchPage())} data-sveltekit-reload>
			<label class="so-not-found__search-label" for={so_search}${marked('searchLabel')}>{text().searchLabel}</label>
			<div class="so-not-found__search-row">
				<input class="so-not-found__search-input" id={so_search} type="search" name="q" required />
				<button class="so-btn so-btn--secondary" type="submit"${marked('searchButton')}>{text().searchButton}</button>
			</div>
		</form>`;
}

/**
 * The not-found page's recovery links, after its Home link and search box, in the author's order: those for the
 * language it reads in (recoveryLinks), each label marked with its own language when it is in another.
 */
function notFoundLinkList(links: NotFoundRecovery['links']): string {
  if (!links.length) return '';
  return `\n\t\t<ul class="so-not-found__links">\n\t\t\t{#each recoveryLinks as link}<li><a href={resolve(link.route)}>{#if link.lang}<span lang={link.lang} dir={link.dir}>{link.label}</span>{:else}{link.label}{/if}</a></li>{/each}\n\t\t</ul>`;
}

/**
 * The not-found page's pieces in built-in English, by the language (as visitor-text.js names it) whose page would
 * show them: marked on a span of their own so their block still lines up the way the page runs. Those are the pieces
 * of a language without built-in wording, and of English that runs right to left, that the author has no wording for.
 */
function notFoundEnglishPieces(state: ProjectState): Record<string, string[]> {
  const site = siteLanguage(state.site);
  const out: Record<string, string[]> = {};
  for (const code of visitorTextCodes(state)) {
    const marked = notFoundEnglish(state.site, code, sameLanguage(code, site) ? siteDirection(state.site) : languageDirection(code));
    const keys = (Object.keys(NOT_FOUND_PIECES) as Array<keyof typeof NOT_FOUND_PIECES>)
      .filter((part) => marked[part])
      .map((part) => NOT_FOUND_PIECES[part]);
    if (keys.length) out[code] = keys;
  }
  return out;
}

/**
 * The page visitors see at an address the site does not have: the author's heading and message inside the site's
 * own header and footer, then a link to the Home page that is always there, whatever the wording. It is one
 * component (NOT_FOUND_COMPONENT), shown by the 404.html route, built to 404.html at the root of the website, the file
 * static hosts serve for a missing address, and by the site's error page, which the dev server and the built site's
 * preview show there. Search engines are asked not to list it. Its wording is visitor text, in the language of the
 * page around it: the site's, or, once it has started in the browser at an address under a translated Home (a
 * language section, notFoundLanguageSections), that Home's, with its link leading there.
 */
export function generateNotFound(state: ProjectState): string {
  // Worked out on its own, so new wording of the author's remakes visitor-text.js alone, and this page only when which
  // pieces are built-in English changes.
  const english = derived(state, 'notFoundEnglishPieces', notFoundEnglishPieces);
  const { search } = derived(state, 'notFoundRecovery', siteRecovery, { opaque: true });
  const { links, languages } = derived(state, 'notFoundRecoveryLinks', notFoundRecoveryLinks, { opaque: true });
  // The sections the header and footer link to "on this page": the build sends those links to the page that has
  // each (see generateSiteHandle), and these targets keep the page buildable for a project with a hook of its own.
  // The languages that name the site otherwise (shared/site-text.ts), by the lower-case code visitorLanguage() gives: a
  // missing address's language section, or the page whose own load said it was not found.
  const sectionNames = localizedSiteNames(
    state.site,
    [...languagesByRoute(state).map(([, language]) => language), ...languageSections(state).map((s) => s.language)].map(visitorTextLanguage)
  );
  const targets = Object.keys(notFoundSections(state))
    .map((id) => `\n\t\t<span id=${attrJs(id)}></span>`)
    .join('');
  return (
    HEADER_NOTE('siteorigin/site.json') +
    `<script>
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { missingSection, tellMissing, visitorLanguage${search ? ', visitorSearch' : ''}, visitorText${search ? ', visitorTextLang' : ''} } from './${VISITOR_TEXT_FILE}';

	/** The site's name, after the heading in the browser's tab. */
	const SITE_NAME = ${js(typeof state.site.name === 'string' ? state.site.name : '')};${
    Object.keys(sectionNames).length
      ? `
	/** The site's name in each language section that names it otherwise, by lower-case code. */
	const SITE_NAMES = ${js(sectionNames)};`
      : ''
  }

	/** The pieces of the page in built-in English, by the language whose page shows them in English. */
	const ENGLISH = ${JSON.stringify(english)};

	const text = visitorText();
	const language = visitorLanguage();
	const tell = tellMissing();
	const english = (key) => ENGLISH[language()]?.includes(key) ?? false;${
    search
      ? `
	const textLang = visitorTextLang();
	// Where the search box sends the words: the search page in the language the page reads in.
	const searchPage = visitorSearch();
	// The search box's own ID, unique on the page, and kept apart by its prefix from the IDs sections link to.
	const so_uid = $props.id();
	const so_search = \`so-not-found-search-\${so_uid}\`;`
      : ''
  }

	// Hosts show this one page at every missing address. Once it has started in the browser, it finds the language
	// section the address is under (a translated Home's): the page, with the header and footer, then reads in that
	// language, and its link leads to that Home. Anywhere else it reads in the site's language and leads to Home.
	let section = $state(null);
	$effect(() => {
		void page.url.pathname;
		section = missingSection(location.pathname, resolve);
	});
	$effect(() => {
		tell(section);
		return () => tell(null);
	});${
    links.length
      ? `

	/** The recovery links in the site's language, and in each language section's where they read differently. */
	const LINKS = ${js(links)};
	const LINKS_IN = ${js(languages)};
	const recoveryLinks = $derived(section && Object.hasOwn(LINKS_IN, section.language.toLowerCase()) ? LINKS_IN[section.language.toLowerCase()] : LINKS);`
      : ''
  }
</script>

<svelte:head>
	<title>{text().notFoundHeading + ' · ' + ${Object.keys(sectionNames).length ? '(Object.hasOwn(SITE_NAMES, language()) ? SITE_NAMES[language()] : SITE_NAME)' : 'SITE_NAME'}}</title>
	<meta name="robots" content="noindex" />
	${SEARCH_NOINDEX_META}
</svelte:head>

{#snippet phrase(key)}{#if english(key)}<span lang="${NOT_FOUND_ENGLISH.lang}" dir="${NOT_FOUND_ENGLISH.dir}">{text()[key]}</span>{:else}{text()[key]}{/if}{/snippet}

<section class="so-not-found">
	<div class="so-container so-not-found__inner">${targets}
		<h1 class="so-not-found__heading">{@render phrase('notFoundHeading')}</h1>
		<p class="so-not-found__message">{@render phrase('notFoundMessage')}</p>
		<a class="so-btn so-btn--primary" href={resolve(section ? section.route : '/')}>{@render phrase('notFoundLinkLabel')}</a>${notFoundSearchForm(search)}${notFoundLinkList(links)}
	</div>
</section>

<style>
	.so-not-found {
		padding-block: var(--so-space-section, 5rem);
	}
	.so-not-found__inner {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: var(--so-space-md, 1rem);
		max-width: calc(var(--so-container-reading, 42rem) + 2 * var(--so-container-gutter, 1.5rem));
	}
	.so-not-found__heading {
		font-family: var(--so-text-h1-family, inherit);
		font-size: var(--so-text-h1-size, 2.5rem);
		line-height: var(--so-text-h1-line-height, 1.1);
		font-weight: var(--so-text-h1-weight, 600);
		letter-spacing: var(--so-text-h1-tracking, normal);
		font-feature-settings: var(--so-text-h1-features, normal);
		font-variation-settings: var(--so-text-h1-variations, normal);
		text-transform: var(--so-text-h1-transform, none);
	}
	.so-not-found__message {
		margin-block-end: var(--so-space-sm, 0.5rem);
		font-family: var(--so-text-lead-family, inherit);
		font-size: var(--so-text-lead-size, 1.25rem);
		line-height: var(--so-text-lead-line-height, 1.5);
		font-weight: var(--so-text-lead-weight, 400);
		letter-spacing: var(--so-text-lead-tracking, normal);
		font-feature-settings: var(--so-text-lead-features, normal);
		font-variation-settings: var(--so-text-lead-variations, normal);
		text-transform: var(--so-text-lead-transform, none);
	}
${search ? NOT_FOUND_SEARCH_CSS : ''}${links.length ? NOT_FOUND_LINKS_CSS : ''}</style>
`
  );
}

/** The 404.html route: the not-found page alone, built as the file static hosts serve for a missing address. */
export const NOT_FOUND_ROUTE_SVELTE =
  HEADER_NOTE('siteorigin/site.json') +
  `<script>
	import NotFound from '${relImport(`${NOT_FOUND_DIR}/+page.svelte`, NOT_FOUND_COMPONENT)}';
</script>

<NotFound />
`;

/**
 * The class of the section the site's error page shows for any error but a missing address: in the layout's main
 * element, in place of the page's content. The website export looks for it in each built page once it has started in
 * a browser (main/page-check).
 */
export const ERROR_SECTION_CLASS = 'so-error';

/**
 * The site's error page. A missing address shows the not-found page, as 404.html does on a host; any other error
 * says what went wrong, in the same place, and is not listed by search engines either.
 */
export const ERROR_PAGE_SVELTE =
  HEADER_NOTE('siteorigin/site.json') +
  `<script>
	import { page } from '$app/state';
	import NotFound from '${relImport(ERROR_PAGE_FILE, NOT_FOUND_COMPONENT)}';
</script>

<svelte:head>
	{#if page.status !== 404}
		<title>Error {page.status}</title>
		<meta name="robots" content="noindex" />
	{/if}
</svelte:head>

{#if page.status === 404}
	<NotFound />
{:else}
	<section class="${ERROR_SECTION_CLASS}">
		<div class="so-container">
			<h1>Error {page.status}</h1>
			<p>{page.error?.message || 'Something went wrong.'}</p>
		</div>
	</section>
{/if}

<style>
	.${ERROR_SECTION_CLASS} {
		padding-block: var(--so-space-section, 5rem);
	}
</style>
`;

/** Builds the not-found page as 404.html rather than 404.html/index.html. */
export const NOT_FOUND_PAGE_JS = `// Generated by SiteOrigin Builder. The page static hosts show at an address the site does not have,
// built as 404.html at the root of the website.
export const trailingSlash = 'never';
`;
