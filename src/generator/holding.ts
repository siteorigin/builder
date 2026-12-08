/**
 * The holding-page website (#2616): what Coming soon and Maintenance (shared/site-visibility.ts) deliver in place of the
 * whole site. The website holds one page, the holding page, at Home, and shows the same page at every address it does
 * not have (404.html and the site's error page). Every other page, entry, archive, feed, search index, Markdown copy and
 * old address is left out, so nothing else answers.
 *
 * It is made from a projection of the published site (holdingState), never from the project itself: the project, the
 * editor's preview and its checks keep every page, and only the exported and published website is held. The projection
 * keeps what the holding page is drawn with (the theme, the site's styles and fonts, its favicon and logo, its public
 * address and crawler rules) and empties the rest, so the generator, the export's checks and the host's smoke check
 * all read a site of one page. It is marked in memory only (never in a document), so the generator writes the holding
 * page for its Home and its not-found page.
 */
import type { NodeTree, PageDoc, ProjectState, SiteDoc } from '@shared/types';
import { holdingMode, holdingNoindex, holdingText } from '@shared/site-visibility';
import { siteNoindex } from '@shared/seo';
import { HEADER_NOTE, js } from './index';

/** The in-memory mark of a holding projection: a symbol, so no document can carry it and every copy of the state keeps it. */
const HOLDING = Symbol('holding website');
/** The logo the holding page shows, found on the published site before its shared header is emptied. */
const LOGO = Symbol('holding logo');
type HoldingLogo = { file: string; width?: number; height?: number; alt: string };
type Marked = ProjectState & { [HOLDING]?: true; [LOGO]?: HoldingLogo | null };

/** Whether `state` is a holding projection (holdingState): its website is the holding page alone. */
export function isHoldingWebsite(state: ProjectState): boolean {
  return (state as Marked)[HOLDING] === true;
}

const EMPTY: NodeTree = { rootIds: [], nodes: {} };

/** One projection for each published state (states never change), so every check over it reads the same object. */
const projections = new WeakMap<ProjectState, ProjectState>();

/**
 * The website a site in Coming soon or Maintenance delivers, from its published state (engine publishedState): its
 * Home page alone, emptied and without the shared header and footer, with no collections, components or old addresses.
 * A Public site is returned as it is.
 */
export function holdingState(live: ProjectState): ProjectState {
  if (!holdingMode(live.site) || isHoldingWebsite(live)) return live;
  const known = projections.get(live);
  if (known) return known;
  const homeId = live.site.homePageId;
  const home: PageDoc | undefined = live.pages[homeId];
  const { title } = holdingText(live.site);
  const page: PageDoc = {
    schemaVersion: home?.schemaVersion ?? 1,
    id: homeId,
    title,
    route: '/',
    seo: {},
    showHeader: false,
    showFooter: false,
    // Nothing on it needs scripts.
    preferStaticHtml: true,
    ...EMPTY
  };
  const {
    redirects: _redirects,
    languageSelector: _selector,
    languageSwitcher: _switcher,
    search: _search,
    notFoundSearch: _notFoundSearch,
    notFoundLinks: _notFoundLinks,
    llmsTxt: _llmsTxt,
    llmsFull: _llmsFull,
    markdownMirrors: _mirrors,
    webmcp: _webmcp,
    noindex: _noindex,
    // Nothing is sold while the site is held: its holding page has no cart and no storefront (#3219).
    shopify: _shopify,
    storefront: _storefront,
    ...site
  } = live.site;
  // Hidden from search engines as the holding modes say, on unless the author turned it off; Public's is the project's.
  const held: SiteDoc = {
    ...site,
    pageOrder: [homeId],
    shell: { header: EMPTY, footer: EMPTY },
    llmsTxt: false,
    ...(holdingNoindex(live.site) ? { noindex: true } : {})
  };
  const { brief: _brief, tasks: _tasks, handover: _handover, published: _published, ...rest } = live;
  const projected: Marked = {
    ...rest,
    site: held,
    pages: { [homeId]: page },
    collections: {},
    components: {},
    [HOLDING]: true,
    [LOGO]: holdingLogo(live)
  };
  projections.set(live, projected);
  return projected;
}

/** The library image the holding page shows above its title: the publisher's logo, else the shared header's. */
export function holdingLogo(state: ProjectState): HoldingLogo | null {
  // A projection has no shared header left to read: its logo was found on the site it was made from.
  if (Object.hasOwn(state, LOGO)) return (state as Marked)[LOGO] ?? null;
  const assets = state.assets.assets;
  const image = (id: unknown) => (typeof id === 'string' && Object.hasOwn(assets, id) && assets[id].kind === 'image' ? assets[id] : null);
  const name = typeof state.site.name === 'string' ? state.site.name : '';
  const own = image(state.site.identity?.logo);
  if (own) return { file: own.file, width: own.width, height: own.height, alt: name };
  // The shared header's logo, as its placement sets it or its design gives it.
  for (const node of Object.values(state.site.shell.header.nodes)) {
    if (node.kind !== 'instance') continue;
    const def = state.components[node.definitionId];
    if (def?.properties.logo?.type !== 'image') continue;
    const value = (Object.hasOwn(node.props, 'logo') ? node.props.logo : undefined) ?? def.properties.logo.default;
    if (!value || typeof value !== 'object') continue;
    const found = image((value as { assetId?: unknown }).assetId);
    if (!found) continue;
    const alt = (value as { alt?: unknown }).alt;
    return { file: found.file, width: found.width, height: found.height, alt: typeof alt === 'string' && alt.trim() ? alt : name };
  }
  return null;
}

/** The holding page's logo, title and message, the same at Home and at a missing address. */
function holdingBody(state: ProjectState, logo: ReturnType<typeof holdingLogo>): string {
  const { title, message } = holdingText(state.site);
  const paragraphs = message
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const img = logo
    ? `\n\t\t<img class="so-holding__logo" src={so_asset(${js(logo.file.replace(/^static\//, ''))})} alt={${js(logo.alt)}}${logo.width ? ` width="${logo.width}"` : ''}${logo.height ? ` height="${logo.height}"` : ''} />`
    : '';
  // A single line break is kept as one inside its paragraph.
  const para = (p: string) =>
    `\n\t\t<p class="so-holding__message">${p
      .split('\n')
      .map((line) => `{${js(line.trim())}}`)
      .join('<br />')}</p>`;
  return `<section class="so-holding">
	<div class="so-container so-holding__inner">${img}
		<h1 class="so-holding__title">{${js(title)}}</h1>${paragraphs.map(para).join('')}
	</div>
</section>`;
}

/** The holding page's own rules, which the lock page of a Password protected site (main/password-gate.ts) shares. */
export const HOLDING_RULES = `
	.so-holding {
		display: grid;
		align-items: center;
		min-height: 100svh;
		padding-block: var(--so-space-section, 5rem);
	}
	.so-holding__inner {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: var(--so-space-md, 1rem);
		max-width: calc(var(--so-container-reading, 42rem) + 2 * var(--so-container-gutter, 1.5rem));
		text-align: center;
	}
	.so-holding__logo {
		width: auto;
		max-width: min(16rem, 100%);
		height: auto;
		max-height: 6rem;
		margin-block-end: var(--so-space-md, 1rem);
		object-fit: contain;
	}
	.so-holding__title {
		font-family: var(--so-text-h1-family, inherit);
		font-size: var(--so-text-h1-size, 2.5rem);
		line-height: var(--so-text-h1-line-height, 1.1);
		font-weight: var(--so-text-h1-weight, 600);
		letter-spacing: var(--so-text-h1-tracking, normal);
		font-feature-settings: var(--so-text-h1-features, normal);
		font-variation-settings: var(--so-text-h1-variations, normal);
		text-transform: var(--so-text-h1-transform, none);
	}
	.so-holding__message {
		font-family: var(--so-text-lead-family, inherit);
		font-size: var(--so-text-lead-size, 1.25rem);
		line-height: var(--so-text-lead-line-height, 1.5);
		font-weight: var(--so-text-lead-weight, 400);
		letter-spacing: var(--so-text-lead-tracking, normal);
		font-feature-settings: var(--so-text-lead-features, normal);
		font-variation-settings: var(--so-text-lead-variations, normal);
		text-transform: var(--so-text-lead-transform, none);
	}
`;

const HOLDING_CSS = `<style>${HOLDING_RULES}</style>
`;

/** The class the holding page's section carries: what the export and the host's smoke check know it by. */
export const HOLDING_PAGE_CLASS = 'so-holding';

/**
 * The holding page, drawn in the site's own styles with its logo: at Home (`home`), where it asks search engines not to
 * list it while the site says so (shared/seo.ts siteNoindex), or at a missing address (`missing`, 404.html and the
 * error page), which never asks to be listed.
 */
export function generateHoldingPage(state: ProjectState, at: 'home' | 'missing'): string {
  const { title, message } = holdingText(state.site);
  const name = typeof state.site.name === 'string' ? state.site.name.trim() : '';
  const logo = holdingLogo(state);
  const head = [
    `\t<title>{${js(name && name !== title ? `${title} · ${name}` : title)}}</title>`,
    `\t<meta name="description" content={${js(message.replace(/\s+/g, ' ').trim())}} />`,
    ...(at === 'missing' || siteNoindex(state.site) ? ['\t<meta name="robots" content="noindex" />'] : [])
  ];
  const script = logo ? `<script>\n\timport { asset as so_asset } from '$app/paths';\n</script>\n\n` : '';
  return (
    HEADER_NOTE('siteorigin/site.json') +
    script +
    `<svelte:head>\n${head.join('\n')}\n</svelte:head>\n\n${holdingBody(state, logo)}\n\n${HOLDING_CSS}`
  );
}
