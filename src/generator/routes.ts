/**
 * Page routes and the layout: +page.svelte files, +layout.svelte, app.html, the head a page carries, and the site's favicon and paths.json.
 */
/**
 * Deterministic generator: canonical project documents in, SvelteKit source files out.
 *
 * The same inputs and generator version always produce the same bytes. When `instrument`
 * is set the output additionally carries editor identity attributes; those variants are only
 * ever served in memory to the editor's development server and never written into the
 * portable project source.
 */
import { pageProtected, protectsAnyRoute } from '@shared/route-protection';
import type { ImageValue, InstanceNode, NodeTree, PageDoc, ProjectState } from '@shared/types';
import { tellsPageChanges } from '@shared/integrations';
import { isBinding } from '@shared/types';
import { sitePageTransition } from '@shared/motion';
import { NEW_VERSION_FILE, PAGE_CHANGES_FILE, PAGE_TRANSITION_FILE, STATIC_PAGE_TRANSITION_CSS } from './runtime-files';
import { routeDir, routeUrl } from '@shared/routes';
import { routeHeaders } from './host-redirects';
import { HIDE_FRAME_SCROLLBAR_JS, VITE_OVERLAY_WATCH_JS } from '@shared/preview-frame';
import { EDIT_HOLD_JS, anyRises } from './scroll-motion';
import { NOT_FOUND_ROUTE } from '@shared/not-found';
import { directionIn, languageKey, pageLanguage, siteDirection, siteLanguage } from '@shared/languages';
import { publicUrl } from '@shared/public-url';
import { localizedSiteNames } from '@shared/site-text';
import { siteEntries } from '@shared/collections';
import { prepareLoops } from './collection-loops';
import { archiveFile, collectionArchives } from './archive';
import { archivePages, isIndexArchive } from '@shared/archives';
import { browseControls, browseIndexFile, browseParameters, browsingCollections } from './collection-browse';
import { showsPart, type ShellPart } from '@shared/page-shell';
import { hasMarkdownMirror } from './llms';
import { crawlerRules, NOAI_META, siteMount } from '@shared/crawler-policy';
import { runsOnNode } from '@shared/deploy-target';
import { derived } from './cache';
import { pageMetadata, type SeoMetadata } from './seo-metadata';
import { ogLocale, siteNoindex, twitterHandle } from '@shared/seo';
import { keepsDrafts, keepsSearches } from './kept-history';
import { storefrontPaths } from './storefront';
import { CART_DRAWER_FILE, CART_PAGE_FILE, SHOPIFY_CART_FILE, cartConfigJs, sellsOnline } from './shopify-cart';
import { MARKET_SELECTOR_FILE, SHOPIFY_MARKET_FILE, marketConfigJs } from './shopify-market';
import { isShopifyConnection } from '@shared/shopify/connection';
import { APPEAR_FILE, STATIC_APPEAR_SCRIPT, siteEntrances } from './appear';
import { THEME_TOGGLE_FILE, themeBootstrap, themeStorageKey, usesThemeToggle } from './color-scheme';
import { LANGUAGE_SELECTOR_MARKUP } from './language-selector';
// static-pages imports ./index, which re-exports this module: what is read from it here (functions and constants) is read at generation time, never while loading.
import { HEADER_MENU_SCRIPT, STATIC_HTML_DATA } from './static-pages';
import { siteColors, HEAD_ASSET, HEAD_ASSET_SCRIPT, siteIconLinks, themeColorMeta } from './site-icons';
import { footerFollowsHeaderLogo, headerLogoValue, shellMenus } from '@engine/tree';
import { menuItems } from '@engine/header-order';
import { shellLanguage, shellLanguages, shellMarkFor, shownShellRoots } from '@shared/shell-languages';
import { languageSwitch, type LanguageSwitch } from './language-switcher';
// checks imports ./index, which re-exports this module: what is read from it here is read at generation time, never while loading.
import { codeImageProp, eagerCodeImage, evaluate, firstSectionImages, shippedCode } from './checks';
import { webMcpOn } from '@shared/webmcp';
import { siteGlobalCss } from '@shared/site-code';
import { linkEventsScript } from './link-events';
import { CONSENT_SETTINGS, consentBanner as siteConsentBanner, consentHead, publishedHeadParts, showsConsent } from './privacy-consent';
import { verificationHead } from '@shared/site-verification';
import { pageToolNames, shellToolNames, showsSiteSearch, WEBMCP_SEARCH_FILE } from './webmcp';
import { BREADCRUMB_CONTEXT, documentTrail, graphScript, inGenerationRun, perRun, treeShowsBreadcrumb } from './structured-data';
import type { TrailStep } from './seo-graph';
import { feedLink } from './rss';
import { siteTwitterHandle } from '@shared/site-identity';
import {
  type GenerateOptions,
  js,
  RUNTIME_DIR,
  HEADER_NOTE,
  MARKDOWN_ALTERNATE,
  routeId,
  isShopifyDemo,
  SHOPIFY_DEMO_NOTE,
  SHOPIFY_DEMO_META,
  SEARCH_NOINDEX_META,
  PAGE_NAME_META,
  VISITOR_TEXT_FILE,
  relImport
} from './primitives';
import { translationVersions, languageSelectorSets } from './translations';
import { resolveImage, type ImageSource } from './resolve';
import { preloadUploadedFontFiles } from './tokens';
import { effectiveTokens } from '@engine/effective-tokens';
import { appearPlumbing, routeStyles, SCRIPTS_CLASS, showsAtOwnSize, type RouteStyleOwner } from './style-rules';
import {
  type EmitCtx,
  emitNodes,
  useImport,
  renderImports,
  editingState,
  hotBoundary,
  actionOwner,
  rendersAsCard,
  actionImages,
  imageSizes,
  takesEager,
  emitNode,
  pad
} from './markup';
import {
  archiveRouteIds,
  languageSections,
  languagesByRoute,
  pageAlternates,
  routeDirectionsJs,
  routeLanguagesJs
} from './route-languages';
import { redirectFile, redirectPages } from './redirects';

export function pageFile(page: PageDoc): string {
  const dir = routeDir(page.route);
  return `src/routes/${dir ? dir + '/' : ''}+page.svelte`;
}

// The cache keeps this function between runs. Inside seoHead it would share the locale reader’s
// closure over the project being generated and keep the entire old state alive.
const twitterSite = (state: ProjectState) => siteTwitterHandle(state.site) ?? twitterHandle(state.site.twitterSite);

/**
 * The search and sharing tags of a page's or an entry's `<head>`, from its metadata (see ./seo-metadata): its title
 * and description, what Open Graph, an article and an X (Twitter) card say of it, its canonical address and whether
 * search engines may list it. Each tag is left out when it has nothing to say. `alternates` are the languages of the
 * page's other versions (its own among them). User text is emitted as Svelte string literals, never as template
 * text, so "{" cannot become code.
 */
export function seoHead(
  state: ProjectState,
  meta: Omit<SeoMetadata, 'subject'>,
  opts: { article: boolean; alternates: readonly string[] }
): string[] {
  const head: string[] = [`\t<title>{${js(meta.title)}}</title>`];
  if (meta.description) head.push(`\t<meta name="description" content={${js(meta.description)}} />`);
  head.push(`\t<meta property="og:type" content="${opts.article ? 'article' : 'website'}" />`);
  if (opts.article) {
    if (meta.published) head.push(`\t<meta property="article:published_time" content={${js(meta.published)}} />`);
    if (meta.modified) head.push(`\t<meta property="article:modified_time" content={${js(meta.modified)}} />`);
    if (meta.author) head.push(`\t<meta property="article:author" content={${js(meta.author)}} />`);
    if (meta.section) head.push(`\t<meta property="article:section" content={${js(meta.section)}} />`);
    for (const tag of meta.tags) head.push(`\t<meta property="article:tag" content={${js(tag)}} />`);
  }
  head.push(`\t<meta property="og:title" content={${js(meta.socialTitle)}} />`);
  if (meta.socialDescription) head.push(`\t<meta property="og:description" content={${js(meta.socialDescription)}} />`);
  // The language as Open Graph writes it ("fr_FR"), and those of the page's other versions.
  // Resolving a language's territory asks Intl for its likely region. All documents in a run share that answer.
  const localeFor = (language: string) => perRun(state, `og-locale:${language}`, () => ogLocale(language));
  const locale = localeFor(meta.language);
  if (locale) head.push(`\t<meta property="og:locale" content=${js(locale)} />`);
  const others = new Set(opts.alternates.map(localeFor).filter((l): l is string => !!l && l !== locale));
  for (const l of others) head.push(`\t<meta property="og:locale:alternate" content=${js(l)} />`);
  if (meta.canonical) {
    head.push(`\t<link rel="canonical" href={${js(meta.canonical)}} />`);
    head.push(`\t<meta property="og:url" content={${js(meta.canonical)}} />`);
  }
  const image = meta.imageUrl ? meta.image : undefined;
  if (meta.imageUrl && image) {
    head.push(`\t<meta property="og:image" content={${js(meta.imageUrl)}} />`);
    if (image.width && image.height) {
      head.push(`\t<meta property="og:image:width" content=${js(String(image.width))} />`);
      head.push(`\t<meta property="og:image:height" content=${js(String(image.height))} />`);
    }
    if (meta.imageAlt) head.push(`\t<meta property="og:image:alt" content={${js(meta.imageAlt)}} />`);
  }
  head.push(`\t<meta name="twitter:card" content=${js(image ? 'summary_large_image' : 'summary')} />`);
  // Who publishes the site names its account; a handle stored on the site itself is the fallback.
  const handle = derived(state, 'twitterSite', twitterSite);
  if (handle) head.push(`\t<meta name="twitter:site" content=${js(handle)} />`);
  head.push(`\t<meta name="twitter:title" content={${js(meta.socialTitle)}} />`);
  if (meta.socialDescription) head.push(`\t<meta name="twitter:description" content={${js(meta.socialDescription)}} />`);
  if (meta.imageUrl && image) {
    head.push(`\t<meta name="twitter:image" content={${js(meta.imageUrl)}} />`);
    if (meta.imageAlt) head.push(`\t<meta name="twitter:image:alt" content={${js(meta.imageAlt)}} />`);
  }
  // The document's own settings, or the whole site hidden from search engines (shared/seo.ts siteNoindex). Not following
  // its links is a setting of its own (#6158), said beside noindex or alone.
  const robots = [meta.noindex || siteNoindex(state.site) ? 'noindex' : '', meta.nofollow ? 'nofollow' : ''].filter(Boolean);
  if (robots.length) head.push(`\t<meta name="robots" content="${robots.join(', ')}" />`);
  // Left out of site search: search services that index the built site leave the page out too.
  if (meta.searchHidden) head.push(`\t${SEARCH_NOINDEX_META}`);
  return head;
}

/** The page's name for SvelteKit's `asset`, which the hero's preload link makes its addresses with. */
export const HERO_ASSET_IMPORT = `\timport { asset as so_asset } from '$app/paths';`;

/** The picture the head asks for (see heroImage): the image as the body resolves it, and the `sizes` its markup carries. */
type HeroPicture = { image: Record<string, unknown>; sizes: string };

/**
 * The section whose images load eagerly, and the picture the head asks for from it (see heroImage). It is the first
 * section, unless that is the theme's Page introduction, which shows no picture and is short enough that the section
 * after it starts on the first screen: then it is that second section, when the head can ask for its picture. A second
 * section that shows none, or one only its own markup decides, leaves the first in its place, so nothing further down
 * loads eagerly for nothing.
 */
export function eagerSection(ctx: EmitCtx, roots: readonly string[]): { id: string | undefined; hero: HeroPicture | null } {
  const [first, second] = roots;
  const opening = first ? ctx.tree.nodes[first] : undefined;
  const def = opening?.kind === 'instance' ? ctx.state.components[opening.definitionId] : undefined;
  if (second && def && shippedCode(ctx.state, def) === 'intro.page') {
    const hero = heroImage(ctx, second);
    if (hero) return { id: second, hero };
  }
  return { id: first, hero: first ? heroImage(ctx, first) : null };
}

/**
 * The picture a page's section `root` loads first, as the body renders it: the image (resolved as the body resolves
 * it) and the `sizes` its <img> and <source>s carry. It is the first image there that shows a library picture and that
 * the body loads eagerly (see firstSectionImages): a placeholder loads nothing, so the next image is looked at. An
 * image that opens full size shows its thumbnail (see `thumbnail` in the runtime's util), as the emitter decides it for
 * this placement; where the body decides which picture that is only as it renders (two images one card opens), the
 * walk ends with none rather than asking for a picture the page may not show. A code placement's picture counts in its
 * turn when its markup loads it eagerly in a way the head can read, with the `sizes` it writes (see eagerCodeImage).
 */
function heroImage(ctx: EmitCtx, root: string): HeroPicture | null {
  const { state, tree } = ctx;
  let hero: HeroPicture | null = null;
  const sizingParents: EmitCtx['sizingParents'] = new Map();
  firstSectionImages(
    state,
    tree,
    ctx.rctx.entry,
    (n, scope, def) => {
      let value = evaluate(n.image, scope) as ImageValue | null | undefined;
      // A placement's empty value shows the property's default, as the placement passes it (see resolveValue).
      if (value == null && def && isBinding(n.image) && '$prop' in n.image)
        value = def.properties[n.image.$prop]?.default as ImageValue | undefined;
      const id = value && typeof value === 'object' ? value.assetId : null;
      if (typeof id !== 'string' || !Object.hasOwn(state.assets.assets, id) || state.assets.assets[id]?.kind !== 'image') return false;
      let image = resolveImage(value, ctx.rctx);
      if (!image?.src) return false;
      // The image as its own design (or the page) emits it, so its sizes are the ones its markup carries.
      const owner: EmitCtx = {
        state,
        file: '',
        imports: new Map(),
        instrument: false,
        def: def ?? null,
        tree: def?.tree ?? tree,
        ctxExpr: def ? `component:${def.id}` : ctx.ctxExpr,
        items: [],
        rctx: ctx.rctx,
        indent: 0,
        locals: new Map(),
        sizingParents
      };
      const card = actionOwner(owner, n.id);
      if (card && rendersAsCard(owner, card) && (isBinding(card.action) ? evaluate(card.action, scope) : card.action) === 'image') {
        // Which of two images the card opens, and so which shows as a thumbnail, the page works out as it renders.
        if (actionImages(owner, card).length > 1) return true;
        image = thumbnailOf(image);
      }
      const width = showsAtOwnSize(state, owner.def, n) && typeof image.width === 'number' ? `${image.width}px` : null;
      hero = { image, sizes: imageSizes(owner, n) ?? width ?? '100vw' };
      return true;
    },
    (def, props) => {
      // A code placement's picture is its one image property, when its markup shows it as the head can read it (see
      // eagerCodeImage). Outside lists in the first section, it is handed `so_eager` whenever it takes the flag.
      const source = def.source ?? '';
      const prop = codeImageProp(def);
      const value = (prop ? (props[prop] ?? def.properties[prop]?.default) : null) as ImageValue | null | undefined;
      const id = value && typeof value === 'object' ? value.assetId : null;
      const chosen = typeof id === 'string' && Object.hasOwn(state.assets.assets, id) && state.assets.assets[id]?.kind === 'image';
      const shown = prop && chosen ? eagerCodeImage(source, prop, takesEager(state, def)) : null;
      const image = shown ? resolveImage(value!, ctx.rctx) : null;
      // Code that may load a picture eagerly in a way the head cannot read (or a picture of its own, which browsers load
      // eagerly) ends the walk with none, rather than asking for a later picture than the one the page loads first.
      if (!shown || !image?.src)
        return ((chosen || !prop) && /\beager\b/.test(source)) || /<(?:img|picture)\b/i.test(source.replace(/<!--[\s\S]*?-->/g, ''));
      hero = { image: shown.thumbnail ? thumbnailOf(image) : image, sizes: shown.sizes };
      return true;
    },
    root
  );
  return hero;
}

/** The runtime's `thumbnail` (see runtime-files.ts), on a resolved image: what a card that opens it full size shows. */
function thumbnailOf(image: Record<string, unknown>): Record<string, unknown> {
  const width = typeof image.width === 'number' ? image.width : NaN;
  const smaller = (set: string) =>
    set
      .split(', ')
      .map((c) => c.split(' '))
      .filter(([path, w]) => path !== image.src && !(parseInt(w, 10) >= width));
  if (typeof image.srcset !== 'string' || !image.srcset) return image;
  const own = smaller(image.srcset);
  if (!own.length) return image;
  const largest = own.reduce((a, b) => (parseInt(b[1], 10) > parseInt(a[1], 10) ? b : a));
  const { sources, ...rest } = image;
  const kept = Array.isArray(sources)
    ? (sources as ImageSource[])
        .map((x) => ({
          ...x,
          srcset: smaller(x.srcset)
            .map((c) => c.join(' '))
            .join(', ')
        }))
        .filter((x) => x.srcset)
    : [];
  return { ...rest, src: largest[0], srcset: own.map((c) => c.join(' ')).join(', '), ...(kept.length ? { sources: kept } : {}) };
}

/**
 * The head's request for the page's hero picture (see eagerSection), so it loads before the body is read: the set the
 * browser takes from the body's <picture> (its first source, typed so a browser that cannot show the format skips the
 * request and takes the next one from the body), with the same widths and sizes, or its <img>'s own srcset, or its
 * file. Its addresses are made by `so_asset` (HERO_ASSET_IMPORT), as the image's own are, so they match under any
 * base path. Null when the page has no hero to ask for.
 */
export function heroPreload(hero: HeroPicture | null): string | null {
  if (!hero) return null;
  const { image, sizes } = hero;
  const url = (path: string) => (path.startsWith('/') && !path.startsWith('//') ? `so_asset(${js(path.slice(1))})` : js(path));
  const set = (srcset: string) =>
    `[${srcset
      .split(', ')
      .map((candidate) => {
        const [path, width] = candidate.split(' ');
        return `${url(path)} + ${js(` ${width}`)}`;
      })
      .join(', ')}].join(', ')`;
  const sources = Array.isArray(image.sources) ? (image.sources as ImageSource[]) : [];
  const chosen = sources[0] ?? (typeof image.srcset === 'string' ? { srcset: image.srcset } : null);
  const attrs = chosen
    ? `${'type' in chosen ? ` type=${js(chosen.type)}` : ''} imagesrcset={${set(chosen.srcset)}} imagesizes=${js(sizes)}`
    : ` href={${url(String(image.src))}}`;
  return `\t<link rel="preload" as="image" fetchpriority="high"${attrs} />`;
}

/**
 * The lines of a document's script that hand its trail from Home (structured-data.ts documentTrail) to the sections
 * that show it, as the Svelte context BREADCRUMB_CONTEXT: only while `tree` shows a component that reads it, and the
 * document has somewhere above it to lead back to. Empty otherwise, so every other page is written as before.
 */
export function breadcrumbContext(
  state: ProjectState,
  tree: NodeTree,
  steps: (state: ProjectState) => TrailStep[]
): { imports: string; script: string } | null {
  if (!treeShowsBreadcrumb(state, tree)) return null;
  const trail = steps(state);
  if (!trail.length) return null;
  return {
    imports: `\timport { setContext as so_setContext } from 'svelte';`,
    script: `\tso_setContext(${js(BREADCRUMB_CONTEXT)}, ${js(trail)});`
  };
}

export function generatePage(state: ProjectState, page: PageDoc, opts: GenerateOptions): string {
  return inGenerationRun(() => pageSource(state, page, opts));
}

/**
 * The import of a route's own stylesheet on the website (routeStyles, generateRouteCss) from the route's file, first
 * of its script, or '' without one. None in the editor's preview, whose site.css has every page's rules.
 */
export function routeCssImport(state: ProjectState, file: string, owner: RouteStyleOwner, opts: GenerateOptions): string {
  const styles = opts.instrument ? undefined : routeStyles(state, owner);
  return styles ? `\timport ${js(relImport(file, styles))};` : '';
}

function pageSource(state: ProjectState, page: PageDoc, opts: GenerateOptions): string {
  const file = pageFile(page);
  // A password protected page (#5515) may list a protected collection's entries, which every public page leaves out.
  const rctx = pageProtected(state, page) ? { state, private: true as const } : { state };
  const { tree, loops } = prepareLoops(state, page, rctx);
  const ctx: EmitCtx = {
    state,
    file,
    imports: new Map(),
    instrument: !!opts.instrument,
    def: null,
    tree,
    loops,
    ctxExpr: `page:${page.id}`,
    items: [],
    rctx,
    indent: 0,
    locals: new Map(),
    // The sections that come in as the site's motion style says, unless the page is served as plain HTML.
    siteAppear: siteEntrances(state, { kind: 'page', id: page.id })
  };
  if (!opts.instrument && webMcpOn(state.site)) ctx.toolNames = pageToolNames(state, page, shellTools(state).names);
  // The first section is usually what fills the first screen; its images load eagerly (see eagerSection).
  const eager = eagerSection(ctx, page.rootIds);
  const markup = page.rootIds
    .map((id) => {
      ctx.firstSection = id === eager.id;
      return emitNode(ctx, id);
    })
    .filter(Boolean)
    .join('\n');
  ctx.firstSection = false;
  const site = state.site;
  // What the page says about itself when its link is shared, as the SEO audit and the editor's preview read it.
  const meta = pageMetadata(state, page)!;
  const base = publicUrl(site);
  const alternates = pageAlternates(state, page);
  // Open Graph names every published language, whether or not search engines may list that version.
  const head = seoHead(state, meta, { article: false, alternates: translationVersions(state, page).map((a) => a.language) });
  // The eager section's main picture, asked for straight after the title so it starts loading first.
  const hero = heroPreload(eager.hero);
  if (hero) head.splice(1, 0, hero);
  // The page's Markdown copy beside it, for AI agents, while the site writes one (see generator/llms.ts).
  if (hasMarkdownMirror(state, { kind: 'page', pageId: page.id })) head.push(MARKDOWN_ALTERNATE);
  // The same page in other languages, and this one among them: each version lists the same set. Search engines read
  // only full addresses here, so without a public address there are none, as there are no canonical links.
  if (base)
    for (const alt of alternates)
      head.push(`\t<link rel="alternate" hreflang=${js(alt.language)} href={${js(base + routeUrl(alt.route))}} />`);
  // Structured data: one connected graph of who publishes the site, the website, this page and its trail from Home,
  // its FAQ and contact sections. A page search engines are asked not to list, or one with no public URL, has none.
  const graph = graphScript(state, { kind: 'page', pageId: page.id });
  if (graph) head.push(`\t{@html ${js(graph)}}`);
  // What the author calls the page, which a live session's browser guest is told instead of its title for search.
  if (opts.instrument && page.title.trim()) head.push(`\t<meta name=${js(PAGE_NAME_META)} content={${js(page.title.trim())}} />`);
  // The trail from Home, for a breadcrumb the page shows (intro.page's).
  const crumbs = breadcrumbContext(state, page, (s) => documentTrail(s, { kind: 'page', pageId: page.id }));
  const imports = [
    routeCssImport(state, file, { kind: 'page', id: page.id }, opts),
    renderImports(ctx.imports),
    hero ? HERO_ASSET_IMPORT : '',
    crumbs?.imports ?? ''
  ]
    .filter(Boolean)
    .join('\n');
  const script = [imports, crumbs?.script ?? '', editingState(ctx).trimEnd()].filter(Boolean).join('\n\n');
  return (
    HEADER_NOTE(`siteorigin/pages/${page.id}.json`) +
    (script ? `<script>\n${script}\n</script>\n\n` : '') +
    `<svelte:head>\n${head.join('\n')}\n</svelte:head>\n\n${opts.instrument ? hotBoundary(markup, page.rootIds.length) : markup}\n`
  );
}

/**
 * One instance on its own, as the editor's isolated preview shows it: a Svelte module at `file` that renders the
 * instance inside a <main> of its own, as a page renders its first section, with no header or footer. Its props,
 * variants and identity attributes are emitted as a page placement's are, under the identity context `ctx`.
 * Editor-only: generateProject never makes one. Its breadcrumb shows the trail of `pageId` when it shows a placement
 * of that page.
 */
export function generateIsolatedInstance(state: ProjectState, file: string, node: InstanceNode, ctx: string, pageId?: string): string {
  const ectx: EmitCtx = {
    state,
    file,
    imports: new Map(),
    instrument: true,
    def: null,
    tree: { rootIds: [node.id], nodes: { [node.id]: node } },
    ctxExpr: ctx,
    items: [],
    rctx: { state },
    indent: 1,
    locals: new Map(),
    firstSection: true,
    fallbackShown: node.id
  };
  const markup = emitNode(ectx, node.id);
  // A placement on a page shows that page's breadcrumb, as the page does.
  const crumbs = pageId ? breadcrumbContext(state, ectx.tree, (s) => documentTrail(s, { kind: 'page', pageId })) : null;
  const imports = [renderImports(ectx.imports), crumbs?.imports ?? ''].filter(Boolean).join('\n');
  return `<!-- SiteOrigin Studio's isolated preview of one component. Editor-only: never part of the website. -->\n<script>\n${imports}\n${crumbs ? `${crumbs.script}\n` : ''}${editingState(ectx)}</script>\n\n<main id="main">\n${markup}\n</main>\n`;
}

/**
 * A page of a saved version as the editor's view of it shows it (#4062): a Svelte module at `file` that places the
 * page's own module (`pageModule`, generated at the page's own path, so its imports resolve as on the site) inside a
 * <main> of its own, between the shared header and footer the page shows (the set its language picks), in the
 * structure the site's layout gives them (body > div > main#main), so the site's styles find each where they expect
 * it. What the layout runs on its own (the cart, the visitor's Light/Dark switch, the language switcher's links,
 * analytics) is left out: the view shows how the page looked, not a site to use. A collection entry's own page (#5897)
 * is placed the same way, `page` then saying its collection's language and that it shows both. Editor-only:
 * generateProject never makes one.
 */
export function generateSavedPageView(
  state: ProjectState,
  file: string,
  page: Pick<PageDoc, 'language' | 'showHeader' | 'showFooter'>,
  pageModule: string
): string {
  const language = pageLanguage(state.site, page);
  const site = siteLanguage(state.site);
  const mk = (part: ShellPart): EmitCtx => ({
    state,
    file,
    imports: new Map(),
    instrument: true,
    def: null,
    ...(({ tree, loops }) => ({ tree, loops }))(prepareLoops(state, state.site.shell[part], { state })),
    ctxExpr: `shell:${part}`,
    items: [],
    rctx: { state },
    indent: 1,
    locals: new Map()
  });
  const shown = (ctx: EmitCtx, part: ShellPart): string => {
    if (!showsPart(page, part)) return '';
    const tree = state.site.shell[part];
    const ids = shownShellRoots(tree, language, site);
    if (!ids.length) return '';
    const markup = emitNodes(ctx, ids);
    // The site's own part on a page in a language with none of its own says it is in the site's language, as the
    // layout's ShellLanguage does.
    const foreign =
      !shellMarkFor(shellLanguages(tree), language, site) &&
      (languageKey(language) !== languageKey(site) || directionIn(state.site, language) !== siteDirection(state.site));
    if (!foreign || !showsForeignShell(state)) return markup;
    useImport(ctx, 'SoShellLanguage', `${RUNTIME_DIR}/${SHELL_LANGUAGE_FILE}`);
    return `\t<SoShellLanguage lang=${js(site)} dir=${js(siteDirection(state.site))}>\n${markup}\n\t</SoShellLanguage>`;
  };
  const hctx = mk('header');
  const header = shown(hctx, 'header');
  // The header's and footer's imports and browsed listings are declared together, as the layout declares them.
  const fctx = mk('footer');
  fctx.imports = hctx.imports;
  fctx.browseData = hctx.browseData ??= [];
  fctx.browseCount = hctx.browseCount;
  if (footerFollowsHeaderLogo(state)) fctx.footerLogo = { value: headerLogoValue(state, language) };
  const footer = shown(fctx, 'footer');
  useImport(hctx, 'SoSavedPage', pageModule);
  hctx.usesEditing ||= fctx.usesEditing;
  // On a site in more than one language, the header and footer speak the page's, as the layout has them speak the
  // language of the page shown: their search links and listings' controls in its words.
  const speaks = languagesByRoute(state).length
    ? `\timport { speak } from ${js(relImport(file, `${RUNTIME_DIR}/${VISITOR_TEXT_FILE}`))};\n\tspeak(() => ${js(language)});\n`
    : '';
  return `<!-- SiteOrigin Studio's view of a page of a saved version. Editor-only: never part of the website. -->\n<script>\n${renderImports(hctx.imports)}\n${speaks}${editingState(hctx)}</script>\n\n<div style="display: contents">\n${header ? `${header}\n` : ''}<main id="main">\n\t<SoSavedPage />\n</main>\n${footer ? `${footer}\n` : ''}</div>\n`;
}

/**
 * The routes of the old addresses that only send visitors on. A function of its own, as every derived value's working
 * out should be: one made inside a generator shares that call's scope, and the cache keeps it (cache.ts derived).
 */
const redirectRouteIds = (state: ProjectState): string[] => redirectPages(state).map((r) => routeId(r.from));

/**
 * The sets of a shared part's top-level nodes the layout can show (shared/shell-languages.ts): each language's own that a
 * page's language picks, then the unmarked ones every other page shows, last; and which set (by its mark) each language
 * the site's pages are in picks, by lower-case code, for those that pick one of their own. A site in one language
 * shows one set, the one its language picks. `foreign` lists, by lower-case code, the languages whose pages show the
 * unmarked set though it is in another language or runs the other way: the site's own, on a page in a language with
 * no version of its own (ShellLanguage.svelte says so around it).
 */
interface ShellSets {
  sets: Array<{ mark: string; ids: string[] }>;
  byLanguage: Record<string, string>;
  foreign: string[];
}

function shellSets(state: ProjectState, part: ShellPart, multilingual: boolean): ShellSets {
  const tree = state.site.shell[part];
  const site = siteLanguage(state.site);
  if (!multilingual) return { sets: [{ mark: '', ids: shownShellRoots(tree, site, site) }], byLanguage: {}, foreign: [] };
  const marks = shellLanguages(tree);
  const byLanguage: Record<string, string> = {};
  const foreign: string[] = [];
  const codes = new Set([site, ...languagesByRoute(state).map(([, language]) => language)].map((code) => code.toLowerCase()));
  for (const code of [...codes].sort()) {
    const mark = shellMarkFor(marks, code, site);
    if (mark) byLanguage[code] = mark;
    else if (languageKey(code) !== languageKey(site) || directionIn(state.site, code) !== siteDirection(state.site)) foreign.push(code);
  }
  const marked = (mark: string) =>
    tree.rootIds.filter((id) => (shellLanguage(Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined) ?? '') === mark);
  // A language's own nodes that no page shows (its pages all gone) are left out of the website.
  const used = [...new Set(Object.values(byLanguage))].sort();
  const unmarked = marked('');
  return {
    sets: [...used.map((mark) => ({ mark, ids: marked(mark) })), { mark: '', ids: unmarked }],
    byLanguage,
    foreign: unmarked.length ? foreign : []
  };
}

/**
 * The shared header's logo the layout hands a shared footer that shows it (#4082, EmitCtx.footerLogo): the site's
 * header's, or on a site in more than one language each language's header's, by the language every page names.
 */
function footerLogoOf(state: ProjectState, multilingual: boolean): EmitCtx['footerLogo'] {
  if (!footerFollowsHeaderLogo(state)) return undefined;
  const site = siteLanguage(state.site);
  if (!multilingual) return { value: headerLogoValue(state, site) };
  const codes = new Set([site, ...languagesByRoute(state).map(([, language]) => language)].map((code) => code.toLowerCase()));
  const byLanguage = Object.fromEntries([...codes].sort().map((code) => [code, headerLogoValue(state, code)]));
  const values = new Set(Object.values(byLanguage).map((v) => JSON.stringify(v)));
  return values.size === 1 ? { value: byLanguage[site.toLowerCase()] } : { byLanguage, site: site.toLowerCase() };
}

/** The component a shared part shown in another language than the page's goes in (ShellLanguage.svelte). */
export const SHELL_LANGUAGE_FILE = 'ShellLanguage.svelte';

/** The variable that says the language of a shared part shown in another language than the page's (ShellSets.foreign). */
const shellLangName = (part: ShellPart) => (part === 'header' ? 'shellHeaderLang' : 'shellFooterLang');

/** Whether the layout shows the site's header or footer on a page in another language (ShellLanguage.svelte). */
export function showsForeignShell(state: ProjectState): boolean {
  const multilingual = languagesByRoute(state).length > 0;
  return multilingual && (['header', 'footer'] as const).some((part) => shellSets(state, part, true).foreign.length > 0);
}

/**
 * A part's markup inside ShellLanguage.svelte, which says the site's language and direction on the pages whose
 * language shows it though it is not theirs (ShellSets.foreign); the markup as it is on a site with none.
 */
function shellLanguageAround(state: ProjectState, { foreign }: ShellSets, part: ShellPart, markup: string): string {
  if (!foreign.length) return markup;
  const name = shellLangName(part);
  return `\t<SoShellLanguage lang={${name}} dir={${name} ? ${js(siteDirection(state.site))} : undefined}>\n${markup}\n\t</SoShellLanguage>`;
}

/** The script that works out a part's language for the page shown, where it can differ from the page's. */
function shellLanguageJs(state: ProjectState, { foreign }: ShellSets, part: ShellPart): string {
  if (!foreign.length) return '';
  const name = shellLangName(part);
  return `\n\t// The site's own ${part} on a page in a language with no ${part} of its own says it is in the site's language.\n\tconst ${name}Foreign = new Set(${js(foreign)});\n\tconst ${name} = $derived(${name}Foreign.has(language.toLowerCase()) ? ${js(siteLanguage(state.site))} : undefined);`;
}

/** A shared part's markup: its one set of top-level nodes, or each language's own and the rest, by `name`'s language. */
function emitShellSets(ctx: EmitCtx, { sets }: ShellSets, name: string): string {
  if (sets.length === 1) return emitNodes(ctx, sets[0].ids);
  const p = pad(ctx);
  const own = sets.slice(0, -1).map((s, i) => `${p}${i ? '{:else if' : '{#if'} ${name} === ${js(s.mark)}}\n${emitNodes(ctx, s.ids)}`);
  return `${own.join('\n')}\n${p}{:else}\n${emitNodes(ctx, sets[sets.length - 1].ids)}\n${p}{/if}`;
}

/** Which of a part's sets the page shown picks, as the layout's script works it out from the page's language. */
function shellSetsJs({ sets, byLanguage }: ShellSets, name: string): string {
  if (sets.length < 2) return '';
  return `\n\t// The ${name === 'shellHeaderLanguage' ? 'header' : 'footer'} the page shows: its language's own, or the one every other language shows.\n\tconst ${name}s = ${js(byLanguage)};\n\tconst ${name} = $derived(Object.hasOwn(${name}s, language.toLowerCase()) ? ${name}s[language.toLowerCase()] : '');`;
}

/** The language switcher's links for the page shown, as the layout's script works them out (see ./language-switcher). */
function switcherJs({ routes, homes }: LanguageSwitch): string {
  return `\n\t// The links that end the header's menu, to the site's other languages: from a page to its version in each, else to\n\t// that language's Home.\n\tconst switchRoutes = ${js(routes)};\n\tconst switchHomes = ${js(homes)};\n\tconst otherLanguages = $derived(page.route.id && Object.hasOwn(switchRoutes, page.route.id) ? switchRoutes[page.route.id] : Object.hasOwn(switchHomes, language.toLowerCase()) ? switchHomes[language.toLowerCase()] : []);`;
}

/** Where the language switcher leads (./language-switcher), its links' IDs kept apart from every header menu's own. */
function languageSwitchOf(state: ProjectState): LanguageSwitch | null {
  const taken = new Set<string>();
  for (const menu of shellMenus(state, 'header'))
    for (const item of menuItems(menu) ?? []) if (typeof item?.id === 'string') taken.add(item.id);
  return languageSwitch(state, archiveRouteIds(state), taken);
}

export function generateLayout(state: ProjectState, opts: GenerateOptions): string {
  const file = 'src/routes/+layout.svelte';
  const mk = (shell: NodeTree, part: 'header' | 'footer'): EmitCtx => ({
    state,
    file,
    imports: new Map(),
    instrument: !!opts.instrument,
    def: null,
    ...(({ tree, loops }) => ({ tree, loops }))(prepareLoops(state, shell, { state })),
    ctxExpr: `shell:${part}`,
    items: [],
    rctx: { state },
    indent: 1,
    locals: new Map()
  });
  const hctx = mk(state.site.shell.header, 'header');
  const fctx = mk(state.site.shell.footer, 'footer');
  // The header's and footer's forms are named once, together, and every page names its own around them.
  if (!opts.instrument && webMcpOn(state.site)) {
    const shell = shellTools(state);
    hctx.toolNames = shell.header;
    fctx.toolNames = shell.footer;
  }
  // A site in more than one language: each page names its language, and the header and footer it shows follow it.
  const multilingual = languagesByRoute(state).length > 0;
  fctx.footerLogo = footerLogoOf(state, multilingual);
  const headerSets = shellSets(state, 'header', multilingual);
  const footerSets = shellSets(state, 'footer', multilingual);
  // The language switcher's links end the menu of each header a page can show (see ./language-switcher).
  const switcher = multilingual && state.site.languageSwitcher === true ? derived(state, 'languageSwitch', languageSwitchOf) : null;
  if (switcher) {
    const shown = new Set(headerSets.sets.flatMap((s) => s.ids));
    const menus = shellMenus(state, 'header').filter((m) => shown.has(m.node.id));
    if (menus.length) hctx.menuSwitch = { nodeIds: new Set(menus.map((m) => m.node.id)), expr: 'otherLanguages' };
  }
  const header = shellLanguageAround(state, headerSets, 'header', emitShellSets(hctx, headerSets, 'shellHeaderLanguage'));
  if (headerSets.foreign.length || footerSets.foreign.length) useImport(hctx, 'SoShellLanguage', `${RUNTIME_DIR}/${SHELL_LANGUAGE_FILE}`);
  fctx.imports = hctx.imports;
  // So do their browsed listings, numbered apart and declared together (see browsedRows).
  fctx.browseData = hctx.browseData ??= [];
  fctx.browseCount = hctx.browseCount;
  const footer = shellLanguageAround(state, footerSets, 'footer', emitShellSets(fctx, footerSets, 'shellFooterLanguage'));
  const imports = renderImports(hctx.imports);
  // The header's and footer's empty slots share one `so_editing`.
  hctx.usesEditing ||= fctx.usesEditing;
  const editing = editingState(hctx);
  // An old address only sends visitors on: it shows no header or footer while it does. Worked out once per state in a
  // cached run, so the layout follows the list of old addresses, not every entry's details that decide it.
  const redirects = derived(state, 'redirectRouteIds', redirectRouteIds);
  // Every page asks AI services not to train on it while the crawler policy says so (shared/crawler-policy.ts).
  const noAi = crawlerRules(state.site).noAiMeta ? `\n\t${NOAI_META}` : '';
  // Every page names the site's RSS feed, while it has one, so a feed reader finds it from any address on the site.
  const feed = feedLink(state);
  const feedTag = feed ? `\n\t<link rel="alternate" type="application/rss+xml" title={${js(feed.title)}} href={${js(feed.url)}} />` : '';
  // An archive page shows both parts, even at the address of a draft made before archive pages.
  const archived = archiveRouteIds(state);
  const without = (part: ShellPart) => {
    const hidden = state.site.pageOrder
      .filter((id) => Object.hasOwn(state.pages, id) && !showsPart(state.pages[id], part))
      .map((id) => routeId(state.pages[id].route))
      .concat(redirects)
      .filter((id) => !archived.has(id));
    // The not-found page shows the part when a page does. Served at a missing address, it starts with no route at all.
    const shown = state.site.pageOrder.some((id) => Object.hasOwn(state.pages, id) && showsPart(state.pages[id], part));
    return (shown ? hidden : hidden.concat(routeId(NOT_FOUND_ROUTE), '')).sort();
  };
  // A page in another language names the site as that language does (shared/site-text.ts): the layout looks the name up
  // by the language of the page it is on, or of the language section a missing address is in.
  const siteNames = multilingual
    ? localizedSiteNames(state.site, [
        ...languagesByRoute(state).map(([, language]) => language),
        ...languageSections(state).map((s) => s.language)
      ])
    : {};
  const siteNameJs = Object.keys(siteNames).length
    ? `Object.hasOwn(SITE_NAMES, language) ? SITE_NAMES[language] : ${js(state.site.name)}`
    : js(state.site.name);
  const favicon = state.site.favicon && state.assets.assets[state.site.favicon];
  const iconHref = favicon ? favicon.file.replace(/^static\//, '') : DEFAULT_FAVICON;
  const iconType = favicon ? favicon.mime : 'image/svg+xml';
  // A site in more than one language keeps <html lang> and dir right as visitors move between its pages, and what
  // the site says on its own in the language of the page they are on. The editor's preview of a site in one language
  // keeps them right as the author changes them: app.html names them only when the page first loads, and a hot update
  // never loads it again, so the canvas takes a new language or direction from this layout instead, in place.
  const shellLanguagesJs = [
    shellSetsJs(headerSets, 'shellHeaderLanguage'),
    shellSetsJs(footerSets, 'shellFooterLanguage'),
    shellLanguageJs(state, headerSets, 'header'),
    shellLanguageJs(state, footerSets, 'footer'),
    switcher && hctx.menuSwitch ? switcherJs(switcher) : ''
  ].join('');
  const languages = multilingual
    ? `\n\tconst pageLanguages = ${routeLanguagesJs(state, '\t')};\n\tconst pageDirections = ${routeDirectionsJs(state, '\t')};\n\t// The not-found page, at a missing address under a translated Home, says which language section it is in.\n\tlet missing = $state(null);\n\thearMissing((section) => (missing = section));\n\tconst language = $derived(missing ? missing.language : page.route.id && Object.hasOwn(pageLanguages, page.route.id) ? pageLanguages[page.route.id] : ${js(siteLanguage(state.site))});\n\tspeak(() => language);\n\tconst updateLanguage = () => {\n\t\tconst id = page.route.id;\n\t\tdocument.documentElement.lang = language;\n\t\tdocument.documentElement.dir = missing ? missing.dir : id && Object.hasOwn(pageDirections, id) ? pageDirections[id] : ${js(siteDirection(state.site))};\n\t};\n\t$effect(updateLanguage);\n\tafterNavigate(updateLanguage);${Object.keys(siteNames).length ? `\n\t// The site's name in each language that names it otherwise than the site's own.\n\tconst SITE_NAMES = ${js(siteNames)};` : ''}${shellLanguagesJs}`
    : opts.instrument
      ? `\n\t// The site's language and direction, as the author last chose them: app.html names them only on the first load.\n\t$effect.pre(() => {\n\t\tdocument.documentElement.lang = ${js(siteLanguage(state.site))};\n\t\tdocument.documentElement.dir = ${js(siteDirection(state.site))};\n\t});`
      : '';
  // Until the bridge is running, no form on the page can be sent: the editor never sends a message from the site on
  // the author's behalf (issue #193). The hold is in place before any form's own code, and the bridge removes it.
  // Sections and containers with an entrance come in as they first scroll into view (see generator/appear.ts). The
  // editor's layout already imports onMount for its bridge.
  const appear = appearPlumbing(state);
  // The site's search, offered to AI agents in the visitor's browser while the site declares WebMCP tools (see
  // generator/webmcp.ts). Never in the editor's preview.
  const offerSearch = !opts.instrument && offersSearchTool(state);
  // The visitor's language selector, above the shared header on each page with published versions in other languages
  // (see generator/language-selector.ts): each set of versions once, and the set each version is in, by route ID.
  const languageSets = derived(state, 'languageSelectorSets', languageSelectorSets);
  const selector = languageSets.length > 0;
  const languageSetOf = Object.fromEntries(languageSets.flatMap((set, i) => set.map((choice) => [choice.id, i])));
  const selectorDecl = selector
    ? `\n\t// The page in each language it has a published version in, for the visitor's language selector.\n\tconst languageSets = ${js(languageSets)};\n\tconst languageSetOf = ${js(languageSetOf)};\n\tconst languageChoices = $derived(page.route.id && Object.hasOwn(languageSetOf, page.route.id) ? languageSets[languageSetOf[page.route.id]] : null);`
    : '';
  // One page cross-fades into the next on the website, while the site's motion style asks for it (see
  // runtime-files.ts PAGE_TRANSITION_JS). The editor's preview changes pages at once: its overlays and pictures of the
  // page follow each change as soon as it is made.
  const crossFade = crossFadesPages(state, opts);
  // A page a visitor moves to loads again once a newer build of the website is published, rather than staying what the
  // browser kept of the old one (#6452, runtime-files.ts NEW_VERSION_JS). The editor's preview is always the site as
  // it is.
  const newVersionImport = opts.instrument ? '' : `\n\timport { loadNewVersion } from '../lib/siteorigin/runtime/${NEW_VERSION_FILE}';`;
  const newVersionStart = opts.instrument
    ? ''
    : `\n\t// A page the visitor moves to loads again once a newer build of the site is published.\n\tloadNewVersion();`;
  const fadeImport = crossFade ? `\n\timport { crossFadePages } from '../lib/siteorigin/runtime/${PAGE_TRANSITION_FILE}';` : '';
  const fadeStart = crossFade ? `\n\t// One page cross-fades into the next as a visitor follows a link.\n\tcrossFadePages();` : '';
  const appearImport = appear
    ? `${opts.instrument ? '' : `\n\timport { onMount } from 'svelte';`}\n\timport { observeAppear } from '../lib/siteorigin/runtime/${APPEAR_FILE}';`
    : '';
  const appearStart = appear
    ? `\n\t// Sections and containers with an entrance fade or lift in as they first scroll into view.\n\tonMount(observeAppear);`
    : '';
  const searchImport = offerSearch
    ? `${appear ? '' : `\n\timport { onMount } from 'svelte';`}\n\timport { offerSearch } from '../lib/siteorigin/runtime/${WEBMCP_SEARCH_FILE}';`
    : '';
  const searchStart = offerSearch
    ? `\n\t// AI agents in the visitor's browser can search the site (WebMCP), in browsers that offer them tools.\n\tonMount(() => offerSearch(resolve));`
    : '';
  // The visitor's Light/Dark switch goes in the shared header while the page shows it (see generator/color-scheme.ts).
  // The website also applies a remembered choice before anything is drawn; the editor's preview remembers none.
  const toggle = usesThemeToggle(state);
  const follow = toggle && !opts.instrument;
  const toggleImport = toggle
    ? `\n\timport { ${follow ? 'followThemeChoice, ' : ''}startThemeToggle } from '../lib/siteorigin/runtime/${THEME_TOGGLE_FILE}';`
    : '';
  // The browser's own colour (theme-color) follows the visitor's choice too, on every page, header or not.
  const toggleStart = toggle
    ? `${follow ? `\n\t// Every page, header or not, follows a choice made in another tab of the site.\n\t$effect(() => followThemeChoice());` : ''}${headerSets.foreign.length ? `\n\t// Its name, in the page's language, says so inside the site's own header on a page in another.\n\tconst toggleLang = visitorTextLang(() => shellHeaderLang);` : ''}\n\t// The visitor's Light/Dark switch, in the shared header while the page shows it.\n\t$effect(() => {\n\t\tif (!showHeader) return;\n\t\treturn startThemeToggle(() => text().themeToggle${headerSets.foreign.length ? `, () => toggleLang('themeToggle')` : ''});\n\t});\n\t// The colour the browser shows around the page follows the visitor's choice, not only the device's setting.\n\tlet chosenScheme = $state(null);\n\t$effect(() => {\n\t\tconst root = document.documentElement;\n\t\tconst read = () => (chosenScheme = root.dataset.soTheme ?? null);\n\t\tread();\n\t\tconst watch = new MutationObserver(read);\n\t\twatch.observe(root, { attributes: true, attributeFilter: ['data-so-theme'] });\n\t\treturn () => watch.disconnect();\n\t});`
    : '';
  const bootstrap = toggle && !opts.instrument ? `\n\t${themeBootstrap(themeStorageKey(state))}` : '';
  // The buyer's cart, made once here for every page, with its Cart button in the shared header while the page shows
  // it, and its drawer after the footer (see generator/shopify-cart.ts).
  const sells = sellsOnline(state);
  const cartImport = sells
    ? `\n\timport { provideShopifyCart, startCartButton } from '../lib/siteorigin/runtime/${SHOPIFY_CART_FILE}';\n\timport ShopifyCartDrawer from '../lib/siteorigin/runtime/${CART_DRAWER_FILE}';\n\timport { provideShopifyMarket } from '../lib/siteorigin/runtime/${SHOPIFY_MARKET_FILE}';\n\timport ShopifyMarketSelector from '../lib/siteorigin/runtime/${MARKET_SELECTOR_FILE}';`
    : '';
  // The buyer's market (./shopify-market), beside the cart: the cart asks in it, and moves to a new one first.
  const cartStart = sells
    ? `\n\t// The buyer's cart, which every page shares, and its Cart button in the shared header while the page shows it.\n\tconst shopifyCart = provideShopifyCart(${cartConfigJs(state, !!opts.instrument, !cartAddressTaken(state), '() => shopifyMarket.current()')});\n\t// The buyer's market (country and language), which every price is asked in, with its selector after the footer.\n\tconst shopifyMarket = provideShopifyMarket(${marketConfigJs(state, !!opts.instrument, runsOnNode(state.site))}, shopifyCart);\n\t$effect(() => {\n\t\tif (!showHeader) return;\n\t\treturn startCartButton(shopifyCart, (n) => (n ? text().cart + ', ' + (n === 1 ? text().cartItemsOne : fill(text().cartItemsMany, { count: n })) : text().cart));\n\t});`
    : '';
  const cartDrawer = sells ? '<ShopifyCartDrawer cart={shopifyCart} />\n' : '';
  // The page says its scripts run (SCRIPTS_CLASS) before any of it is drawn, as a classic script in its head, after the
  // remembered theme: on every page but one served as plain HTML, whose route module says so in its data (see
  // ./static-pages), and which loads no script and shows nothing that needs one. The editor's preview runs every page's
  // scripts. In the editor's own frames it also lays the page out at the frame's whole width, its scrollbar taking no
  // room, as on a phone (#4138, HIDE_FRAME_SCROLLBAR_JS): before the site's own code measures it as it starts.
  const marker = `<script>document.documentElement.classList.add(${js(SCRIPTS_CLASS)});</script>`;
  // It also tells the editor of Vite's error overlay before the bridge runs, or when it never does (#4509,
  // VITE_OVERLAY_WATCH_JS): as markup, since its braces would be read as Svelte's.
  const scriptsMark = opts.instrument
    ? `\n\t${marker}\n\t<script>${HIDE_FRAME_SCROLLBAR_JS}</script>${derived(state, 'anyRises', anyRises) ? `\n\t<script>${EDIT_HOLD_JS}</script>` : ''}\n\t{@html ${js(`<script>${VITE_OVERLAY_WATCH_JS}</script>`)}}`
    : `\n\t{#if !page.data?.${STATIC_HTML_DATA}}${marker}{/if}`;
  // These tiny enhancements run only in the built document. During client navigation the hydrated layout already
  // handles the menu and entrances. Keep both scripts out of the client bundle.
  const menu = !opts.instrument ? `\n\t{#if import.meta.env.SSR && page.data?.soStaticHeader}{@html ${js(HEADER_MENU_SCRIPT)}}{/if}` : '';
  const entrances =
    !opts.instrument && appear ? `\n\t{#if import.meta.env.SSR && page.data?.soStaticAppear}{@html ${js(STATIC_APPEAR_SCRIPT)}}{/if}` : '';
  // A page served as plain HTML cross-fades into the next with the browser's own cross-document transition, without a
  // script (STATIC_PAGE_TRANSITION_CSS): both pages opt in, so it plays only from one such page to another.
  const staticFade = crossFade
    ? `\n\t{#if page.data?.${STATIC_HTML_DATA}}{@html ${js(`<style>${STATIC_PAGE_TRANSITION_CSS}</style>`)}}{/if}`
    : '';
  // The site's verification tags, its integrations' tags and its own head code (shared/site-verification.ts,
  // shared/integrations.ts, shared/site-code.ts), on the published website alone: never in the editor's preview, and
  // never under `vite dev`, which the editor's canvas runs, so the author's scripts never run while they edit and their
  // analytics never count their own visits. Prerendered, so a search engine checking a page finds its tag.
  // A site that asks visitors before analytics and marketing load shows them its banner, and a button to change their
  // choice, on the published website alone too (./privacy-consent).
  const published = opts.instrument ? '' : publishedHead(state);
  // The head code's fallbacks for visitors without scripts that would end the head early, at the start of the body.
  const fallbacks = opts.instrument ? '' : publishedHeadParts(state.site).body;
  const consent = !opts.instrument && showsConsent(state);
  // An integration that counts only the first page a visitor opens hears of each page after it (shared/integrations.ts,
  // Integration.pageChanges), on the published website alone, like its tags.
  const pageChanges = !opts.instrument && tellsPageChanges(state.site);
  const publishedImport =
    published || fallbacks || pageChanges
      ? `\n\timport { dev } from '$app/env';${pageChanges ? `\n\timport { tellPageChanges } from '../lib/siteorigin/runtime/${PAGE_CHANGES_FILE}';` : ''}`
      : '';
  const pageChangesStart = pageChanges
    ? `\n\t// The analytics services that count only the first page hear of each page after it.\n\tif (!dev) tellPageChanges();`
    : '';
  const publishedTags = published ? `\n\t{#if !dev}{@html ${js(published)}}{/if}` : '';
  // After the skip link, which stays the first thing a keyboard reaches.
  const fallbackTags = fallbacks ? `{#if !dev}{@html ${js(fallbacks)}}{/if}\n` : '';
  // One answer, or a box for each purpose on a site with an advertising service (./privacy-consent, consentBanner).
  const consentBanner = consent ? `{#if !dev}\n${siteConsentBanner(state)}\n{/if}\n` : '';
  // A site selling from a Mock.shop demo store says so on every page of the website (#3218): its products are Shopify's
  // samples and nothing can be bought. Never in the editor's preview. A website of such a site is built only once the
  // author has chosen to deliver a demo (shared/shopify-setup.ts, shopifyDeliveryStop).
  const demoStore = !opts.instrument && isShopifyDemo(state);
  const demoNote = demoStore ? `${SHOPIFY_DEMO_NOTE}\n` : '';
  const demoMeta = demoStore ? `\n\t${SHOPIFY_DEMO_META}` : '';
  // What a visitor's browser kept of another store's (a demo the site was switched from: its catalogue and cart) is
  // let go as each page opens, in the editor's preview too, so nothing of it is shown or bought from this store.
  const forgetsStores = isShopifyConnection(state.site.shopify);
  const storesImport = forgetsStores
    ? `\n\timport { SHOPIFY_CONNECTION } from '../lib/siteorigin/shopify-store';\n\timport { forgetOtherStores } from '../lib/siteorigin/shopify/storage';`
    : '';
  const storesStart = forgetsStores
    ? `\n\t// What the browser kept of any other Shopify store's goes: this site sells from its own alone.\n\t$effect(() => {\n\t\ttry {\n\t\t\tforgetOtherStores(localStorage, SHOPIFY_CONNECTION);\n\t\t\tforgetOtherStores(sessionStorage, SHOPIFY_CONNECTION);\n\t\t} catch {\n\t\t\t// A browser that keeps nothing has nothing to forget.\n\t\t}\n\t});`
    : '';
  const consentSettings = consent ? `{#if !dev}\n${CONSENT_SETTINGS}\n{/if}\n` : '';
  // A message typed into a form and not sent, and the page's searches, come back with Back, while the site places a
  // form or a search that hands them over (./kept-history): a site with neither loads no keeper.
  const drafts = keepsDrafts(state);
  const searches = keepsSearches(state);
  const draftsImport = drafts ? `\n\timport { keepDrafts } from '../lib/siteorigin/runtime/drafts.js';` : '';
  const draftsStart = drafts
    ? `\n\t// A message typed into a form and not sent comes back when the visitor returns with Back, which says whether one\n\t// they left while it was sending went.\n\tkeepDrafts(text);`
    : '';
  const navigation = [...(searches ? ['snapshot'] : []), ...(multilingual || opts.instrument ? ['afterNavigate'] : [])];
  const navigationImport = navigation.length ? `\n\timport { ${navigation.join(', ')} } from '$app/navigation';` : '';
  const searchesImport = searches ? `\n\timport { keptSearches } from '../lib/siteorigin/runtime/search-history.js';` : '';
  const searchesStart = searches
    ? `\n\t// A search comes back with Back as the visitor left it, its results ready to open another.\n\tsnapshot(keptSearches);`
    : '';
  const devBridge = opts.instrument
    ? `\n\timport { onMount } from 'svelte';\n\t// Opened by itself in a browser (Open in browser, #3775) the page is the site as visitors use it: no editor, so no bridge and no hold on its forms.\n\tconst standalone = typeof window !== 'undefined' && window.parent === window && !/Electron\\//.test(navigator.userAgent);\n\tif (typeof window !== 'undefined' && !standalone && !window.__siteoriginLiveViewer && !window.__siteoriginBridge && !window.__siteoriginHold) {\n\t\twindow.__siteoriginHold = (e) => (e.preventDefault(), e.stopImmediatePropagation());\n\t\tdocument.addEventListener('submit', window.__siteoriginHold, true);\n\t}\n\tonMount(() => {\n\t\tif (!standalone && !window.__siteoriginLiveViewer) {\n\t\t\t// A live guest can lose access while this request is in flight. The editor handles a frame that never becomes ready.\n\t\t\timport('virtual:siteorigin-bridge').catch((error) => console.error('The editor preview bridge could not load.', error));\n\t\t}\n\t});\n\tafterNavigate(() => { if (!standalone && !window.__siteoriginLiveViewer) window.dispatchEvent(new CustomEvent('siteorigin:navigated')); });`
    : '';
  return (
    HEADER_NOTE('siteorigin/site.json') +
    `<script>
	import '../lib/siteorigin/styles/tokens.css';
	import '../lib/siteorigin/styles/theme.css';
	import '../lib/siteorigin/styles/components.css';
	import '../lib/siteorigin/styles/site.css';
	import '../lib/siteorigin/styles/${GLOBAL_CSS_FILE}';
	import { page } from '$app/state';
	import { asset${offerSearch || selector || sells ? ', resolve' : ''} } from '$app/paths';${draftsImport}
	import { keepHistoryScroll } from '../lib/siteorigin/runtime/history-scroll.js';${newVersionImport}${fadeImport}${navigationImport}${searchesImport}${appearImport}${searchImport}${toggleImport}${cartImport}${publishedImport}${storesImport}
	import { ${sells ? 'fill, ' : ''}${multilingual ? 'hearMissing, speak, ' : ''}visitorText, visitorTextLang } from '../lib/siteorigin/runtime/visitor-text.js';
${imports}${languages}${devBridge}

	let { children } = $props();
	const text = visitorText();
	const textLang = visitorTextLang();${HEAD_ASSET_SCRIPT}${draftsStart}
	// Back and Forward put the page back where the visitor left it at once, even with a theme's smooth scrolling.
	keepHistoryScroll();${newVersionStart}${fadeStart}${searchesStart}${pageChangesStart}${appearStart}${searchStart}${storesStart}
	// Each page chooses the shared header and footer on its own.
	const pagesWithoutHeader = new Set(${js(without('header'))});
	const pagesWithoutFooter = new Set(${js(without('footer'))});
	const showHeader = $derived(!pagesWithoutHeader.has(page.route.id ?? ''));
	const showFooter = $derived(!pagesWithoutFooter.has(page.route.id ?? ''));${selectorDecl}${toggleStart}${cartStart}
${editing}</script>

<svelte:head>${bootstrap}${scriptsMark}${menu}${entrances}${staticFade}
	<link rel="icon" href={${HEAD_ASSET}(${js(iconHref)})} type=${js(iconType)} />
	${siteIconLinks()}
	${themeColorMeta(state, toggle ? 'chosenScheme' : undefined)}
	<meta property="og:site_name" content={${siteNameJs}} />${feedTag}${noAi}${demoMeta}${publishedTags}
</svelte:head>

<a class="so-skip-link" href="#main" lang={textLang('skipLink')} data-search-ignore>{text().skipLink}</a>
${fallbackTags}${demoNote}${consentBanner}{#if showHeader}${selector ? `\n${LANGUAGE_SELECTOR_MARKUP}` : ''}
${header}
{/if}
<main id="main">
	{@render children()}
</main>
{#if showFooter}
${footer}${sells ? '\n<ShopifyMarketSelector market={shopifyMarket} />' : ''}
{/if}
${cartDrawer}${consentSettings}`
  );
}

/** Whether the website's pages cross-fade into one another: the site's motion style asks for it, never in the editor's preview. */
export function crossFadesPages(state: ProjectState, opts: Pick<GenerateOptions, 'instrument'>): boolean {
  return !opts.instrument && sitePageTransition(state.tokens) === 'cross-fade';
}

/** The author's own stylesheet, beside the generated ones, imported after them all (see SiteDoc.globalCss). */
export const GLOBAL_CSS_FILE = 'global.css';

/** The site's own stylesheet as a file: a line that says where it comes from, then the author's CSS as typed. */
export function generateGlobalCss(state: ProjectState): string {
  return globalCssFile(siteGlobalCss(state.site));
}

/** The site's stylesheet file holding `css`, the Custom CSS as siteGlobalCss gives it (see generateGlobalCss). */
export function globalCssFile(css: string): string {
  return `/* The site's own CSS, from Site settings > Custom code (siteorigin/site.json). Loaded after every other stylesheet. */\n${css}${css && !css.endsWith('\n') ? '\n' : ''}`;
}

/**
 * What the published website adds to every page's <head>: its search engine verification tags, which never wait for
 * a visitor's consent (a search engine checking the page must find them), then its integrations' tags and the author's
 * head code without its comments (see headCodeWithoutComments). On a site that asks visitors for consent, what waits
 * for each purpose is held in a <template> instead, with the script that adds it once they accept that purpose
 * (./privacy-consent, consentHead). Last, the
 * script that counts clicks on the site's counted links, while a service it has added records events (./link-events).
 */
export function publishedHead(state: ProjectState): string {
  const { now } = publishedHeadParts(state.site);
  // Clicks on counted links, recorded only while the visitor accepts when the site asks (./link-events).
  return [verificationHead(state.site), now, consentHead(state), linkEventsScript(state.site)].filter(Boolean).join('\n');
}

/**
 * Whether one of the site's own pages, entries, archive pages or old addresses is at /cart/, where a site that sells
 * has its cart page otherwise: the site's own wins, and the cart has no page of its own (its drawer stays).
 */
export function cartAddressTaken(state: ProjectState): boolean {
  const at = (file: string) => file === CART_PAGE_FILE;
  return (
    state.site.pageOrder.some((id) => Object.hasOwn(state.pages, id) && at(pageFile(state.pages[id]))) ||
    siteEntries(state).some((e) => at(entryFile(e.route))) ||
    redirectPages(state).some((r) => at(redirectFile(r.from))) ||
    archivePages(state).some((a) => at(archiveFile(a.route)))
  );
}

export const LAYOUT_TS = `// Generated by SiteOrigin Studio. Pages inherit prerendering unless a route opts out.
export const prerender = true;
export const trailingSlash = 'always';
`;

export function generateAppHtml(state: ProjectState): string {
  const lang = siteLanguage(state.site);
  // A site with password protected pages (#5515) opens every link as a whole new page, so the way to one always reaches
  // the server's check, which shows its lock page, rather than a script of the site that can't load past it.
  const reload = protectsAnyRoute(state) ? ' data-sveltekit-reload' : '';
  return `<!doctype html>
<html lang="${lang}" dir="${siteDirection(state.site)}">
	<head>
		<meta charset="utf-8" />
		<meta name="viewport" content="width=device-width, initial-scale=1" />
${preloadUploadedFontFiles(state)
  .map((f) => `\t\t<link rel="preload" as="font" type="font/woff2" crossorigin href="%sveltekit.assets%/${f.slice('static/'.length)}" />\n`)
  .join('')}		%sveltekit.head%
	</head>
	<body data-sveltekit-preload-data="hover"${reload}>
		<div style="display: contents">%sveltekit.body%</div>
	</body>
</html>
`;
}

/** The route file of an entry's page. */
export function entryFile(route: string): string {
  return `src/routes/${routeDir(route)}/+page.svelte`;
}

/** Served path of the generated favicon used until a favicon image is chosen. */
export const DEFAULT_FAVICON = 'favicon.svg';

/** Whether the generator writes the default favicon: no favicon image is chosen, or the one chosen is gone. */
export const writesDefaultFavicon = (state: Pick<ProjectState, 'site' | 'assets'>): boolean =>
  !state.site.favicon || !state.assets.assets[state.site.favicon];

/**
 * A simple monogram favicon in the site's brand colours, for the tab while no favicon picture is chosen. `square`
 * leaves its corners square, for the home-screen icons made from it (see site-icons.ts), which home screens round.
 */
export function generateFaviconSvg(state: ProjectState, opts: { square?: boolean } = {}): string {
  const { brand, onBrand } = siteColors(effectiveTokens(state));
  // The documents can be edited by hand: a name that is not text gives the default letter.
  const letter = ([...(typeof state.site.name === 'string' ? state.site.name.trim() : '')][0] ?? 'S').toUpperCase();
  const esc = letter.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64"${opts.square ? '' : ' rx="14"'} fill="${brand}"/><text x="32" y="43" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="34" font-weight="600" fill="${onBrand}">${esc}</text></svg>\n`;
}

/** Sub-path the site is published under, from the public URL ("https://example.com/my-site" -> "/my-site"). */
export function basePath(state: ProjectState): string {
  // A public URL is only used once checked, and its path then has segments SvelteKit takes as they are.
  return siteMount(state.site);
}

/** The site's sharing image's public address, for a product without a picture. */
export const storefrontImage = (state: ProjectState): string | null => {
  const base = publicUrl(state.site);
  const id = state.site.socialImage;
  const asset = typeof id === 'string' && Object.hasOwn(state.assets.assets, id) ? state.assets.assets[id] : undefined;
  return base && asset?.kind === 'image' && asset.file ? `${base}/${asset.file.replace(/^static\//, '')}` : null;
};

/**
 * Production settings for vite.config.js. A collection's browse index is a dynamic import: give the build its
 * source and the pages with controls so it can hint the built chunk on direct visits to a shared view.
 */
export function generatePathsJson(state: ProjectState): string {
  const browse = browsingCollections(state).flatMap((id) => {
    const pages = collectionArchives(state, id)
      .filter((a) => isIndexArchive(a) && a.entryIds.length)
      .map((a) => a.route);
    const params = browseParameters(browseControls(state, id));
    return pages.length && params.length ? [{ pages, source: `${RUNTIME_DIR}/${browseIndexFile(id)}`, params }] : [];
  });
  return (
    JSON.stringify(
      {
        base: basePath(state),
        ...(runsOnNode(state.site) ? { deployTarget: 'node', headers: routeHeaders(state.site) } : {}),
        ...(browse.length ? { browse } : {}),
        ...storefrontPaths(state)
      },
      null,
      '\t'
    ) + '\n'
  );
}

/**
 * Whether the visitor's website offers its search to AI agents as the WebMCP `search_site` tool: the site declares its
 * tools, writes the search code, and a page it publishes shows a component that searches (one only installed, or only
 * on drafts, offers nothing).
 */
export function offersSearchTool(state: ProjectState): boolean {
  return webMcpOn(state.site) && derived(state, 'webmcpSearch', showsSiteSearch);
}

/** The forms' tool names the shared header and footer take, while the site declares WebMCP tools: each part's, by node ID. */
export function shellTools(state: ProjectState): {
  header: ReadonlyMap<string, string>;
  footer: ReadonlyMap<string, string>;
  names: string[];
} {
  const [header, footer] = derived(state, 'webmcpShellNames', shellToolNames);
  return { header: new Map(header), footer: new Map(footer), names: [...header, ...footer].map(([, name]) => name) };
}
