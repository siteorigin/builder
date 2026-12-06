/**
 * Deterministic generator: canonical project documents in, SvelteKit source files out.
 *
 * The same inputs and generator version always produce the same bytes. When `instrument`
 * is set the output additionally carries editor identity attributes; those variants are only
 * ever served in memory to the editor's development server and never written into the
 * portable project source.
 */
import type {
  Collection,
  ComponentDefinition,
  EntryDoc,
  GraphNode,
  ImageValue,
  InstanceNode,
  NodeTree,
  PageDoc,
  ProjectState,
  PropSchema,
  SiteRedirect
} from '@shared/types';
import { tellsPageChanges } from '@shared/integrations';
import { GENERATOR_VERSION, isBinding, isEntryBinding } from '@shared/types';
import { sitePageTransition } from '@shared/motion';
import { getTheme } from '@catalogue/index';
import { ACTION_SVELTE, DRAFTS_JS, HISTORY_SCROLL_JS, imageSvelte, PAGE_CHANGES_FILE, PAGE_CHANGES_JS, PAGE_TRANSITION_FILE, PAGE_TRANSITION_JS, SEARCH_HISTORY_JS, NOT_FOUND_JS, RICHTEXT_SVELTE, SHELL_LANGUAGE_SVELTE, UTIL_JS, iconSvelte, iconsJs, linkSvelte } from './runtime-files';
import { isFileAddress, routeDir, routeUrl } from '@shared/routes';
import { encodedSuffix, isExternalRedirect, resolveRedirects, type LiveRedirect } from '@shared/redirects';
import { generateHostHeaders, generateHostRedirects, generateHtaccess, generateServerHeaders, generateVercelConfig, routeHeaders, HOST_HEADERS_FILE, HOST_REDIRECTS_FILE, HTACCESS_FILE, NOJEKYLL_FILE, SERVER_HEADERS_FILE, VERCEL_CONFIG_FILE } from './host-redirects';
import { NOT_FOUND_ENGLISH, NOT_FOUND_PIECES, NOT_FOUND_ROUTE, notFoundEnglish, notFoundLinkLabel, notFoundLinks, notFoundSearch } from '@shared/not-found';
import { collectionDirection, collectionLanguage, directionIn, homeSections, HTML_ATTR, HTML_START, languageDirection, languageKey, pageDirection, pageLanguage, sameLanguage, siteDirection, siteLanguage, translationGroup, type TextDirection } from '@shared/languages';
import { publicUrl } from '@shared/public-url';
import { VISITOR_TEXT_KEYS, resolveVisitorText, siteVisitorText, visitorTextLanguage, type VisitorTextKey } from '@shared/visitor-text';
import { localizedSiteNames } from '@shared/site-text';
import { FONT_LICENSES_FILE } from '@shared/fonts';
import { toRichText } from '@shared/richtext';
import { axesOf } from '@shared/variants';
import { repeatedPartList } from '@shared/item-styles';
import { entryRoute, findEntry, isDraftEntry, siteEntries } from '@shared/collections';
import { entryNeighbours, materializeTemplate } from './entry-template';
import type { EntryNeighbours } from '@shared/entry-fields';
import { prepareLoops } from './collection-loops';
import { TODAY_FILE, TODAY_JS } from './today';
import { SITE_ADDRESS_FILE, siteAddressJs } from './site-address';
import { archiveFile, generateArchive, siteArchives } from './archive';
import { archiveNoindex, archivePages, collectionIndexRoutes, hasArchiveLayout } from '@shared/archives';
import { CAROUSEL_JS, CAROUSEL_SVELTE } from './carousel';
import { TABLE_FILE, TABLE_SVELTE } from './table';
import { showsPart, type ShellPart } from '@shared/page-shell';
import { SEARCH_HELPER_FILE, SEARCH_INDEX_FILE, SEARCH_JS, generateSearchIndex, searchJs, usesSiteSearch } from './search';
import { BROWSE_ADDRESS_FILE, BROWSE_ADDRESS_JS, BROWSE_COMPONENT_FILE, BROWSE_HELPER_FILE, BROWSE_SVELTE, archiveLoopIds, browseIndexFile, browseJs, browsingCollections, generateBrowseIndex, usesBrowse } from './collection-browse';
import { addDiscoveryFiles, hasMarkdownMirror } from './llms';
import { crawlerRules, NOAI_META, siteMount, siteRobotsTxt } from '@shared/crawler-policy';
import { runsOnNode } from '@shared/deploy-target';
import { derived, type GenerationCache } from './cache';
import { createSeoResolver, entryMetadata, pageMetadata, routeClosed, sameAddress, type SeoMetadata } from './seo-metadata';
import { ogLocale, siteNoindex, twitterHandle, type EffectiveSeo } from '@shared/seo';
import { generateHoldingPage, isHoldingWebsite } from './holding';
import { VIDEO_HELPER_FILE, VIDEO_JS, VIDEO_PLAYER_FILE, usesVideo, videoPlayerSvelte } from './video';
import { MAP_FRAME_FILE, MAP_HELPER_FILE, MAP_JS, mapFrameSvelte, usesMap } from './map';
import { EMBED_FRAME_FILE, EMBED_HELPER_FILE, EMBED_JS, embedFrameSvelte, usesEmbed } from './embed';
import { TURNSTILE_HELPER_FILE, TURNSTILE_KEYS, TURNSTILE_WIDGET_FILE, showsTurnstile, turnstileJs, turnstileSvelte, usesTurnstile } from './turnstile';
import { SHOPIFY_LIBRARY } from './shopify-files.generated';
import { SHOP_ADDRESS_FILE, SHOP_CONNECTION_FILE, shopAddressJs, shopConnectionJs, shopRuntime, usesShop } from './commerce';
import { customTemplate, TEMPLATE_KINDS } from '@engine/storefront-templates';
import { addStorefront, CART_LOADER, CART_LOADER_FILE, listsStorefront, STOREFRONT_SITEMAP, STOREFRONT_TEXT_PREFIX, storefrontPaths } from './storefront';
import { CART_CONTENTS_FILE, CART_DRAWER_FILE, CART_ENDPOINT_FILE, CART_PAGE_FILE, CART_TEXT_KEYS, SHOPIFY_CART_FILE, SHOPIFY_CART_JS, cartConfigJs, cartContentsSvelte, cartDrawerSvelte, cartEndpointJs, cartPageSvelte, keepsCartOnServer, sellsOnline } from './shopify-cart';
import { MARKET_ENDPOINT_FILE, MARKET_SELECTOR_FILE, SHOPIFY_MARKET_FILE, SHOPIFY_MARKET_JS, marketConfigJs, marketEndpointJs, marketSelectorSvelte } from './shopify-market';
import { isShopifyConnection } from '@shared/shopify/connection';
import { APPEAR_FILE, appearJs, siteEntrances } from './appear';
import { MOTION_FILE, motionJs, usesMotion } from './motion';
import { THEME_TOGGLE_FILE, themeBootstrap, themeStorageKey, themeToggleJs, usesThemeToggle } from './color-scheme';
import { LANGUAGE_SELECTOR_MARKUP } from './language-selector';
// static-pages imports this module too: only its functions are used here, at generation time, never while loading.
import { HEADER_MENU_SCRIPT, HYDRATED_PAGE_JS, STATIC_HTML_DATA, STATIC_PAGE_JS, staticHeaderPageIds, staticPageIds, staticPageModule } from './static-pages';
import { generateWebManifest, siteColors, HEAD_ASSET, HEAD_ASSET_SCRIPT, siteIconLinks, themeColorMeta } from './site-icons';
import { WEB_MANIFEST } from '@shared/site-icons';
import { liveShell, shellMenus } from '@engine/tree';
import { menuItems } from '@engine/header-order';
import { shellLanguage, shellLanguages, shellMarkFor, shownShellRoots } from '@shared/shell-languages';
import { languageSwitch, type LanguageSwitch } from './language-switcher';
// checks imports this module too: only its functions are used here, at generation time, never while loading.
import { codeImageProp, eagerCodeImage, evaluate, firstSectionImages, notFoundSectionRoutes, shippedCode } from './checks';
import { webMcpOn } from '@shared/webmcp';
import { siteGlobalCss } from '@shared/site-code';
import { linkEventsScript } from './link-events';
import { CONSENT_BANNER, CONSENT_KEYS, CONSENT_SETTINGS, CONSENT_TEMPLATE_ID, consentPolicy, consentScript, consentStorageKey, publishedHeadParts, showsConsent } from './privacy-consent';
import { consentDenials, integrationCookies } from '@shared/integrations';
import { verificationHead } from '@shared/site-verification';
import { adaptedForm, declaresFormTool, pageToolNames, shellToolNames, showsSiteSearch, WEBMCP_SEARCH_FILE, webMcpSearchJs } from './webmcp';
import { BREADCRUMB_CONTEXT, documentTrail, graphScript, inGenerationRun, searchPageRoute, searchPageRoutes, treeShowsBreadcrumb } from './structured-data';
import type { TrailStep } from './seo-graph';
import { RSS_PATH, collectionFeedLink, collectionFeedPath, feedCollectionIds, feedLink, generateCollectionRssFeed, generateRssFeed } from './rss';
import { siteTwitterHandle } from '@shared/site-identity';
import { type GenerateOptions, defFile, propLocals, propKey, js, RUNTIME_DIR, HEADER_NOTE, indentBlock, MARKDOWN_ALTERNATE, routeId, isShopifyDemo, SHOPIFY_DEMO_NOTE, SHOPIFY_DEMO_META, isDraftPage, attrJs, VISITOR_TEXT_FILE, relImport, SHOPIFY_DIR, SHOPIFY_NOTE, SHOPIFY_STORE_FILE, shopifyStoreTs, STYLES_DIR, FONTS_DIR, webMcpFormFile, type FileMap, websiteState, GEN_ROOT } from './primitives';
export { type GenerateOptions, type FileMap, GEN_ROOT, GENERATED_DIR, RUNTIME_DIR, STYLES_DIR, CUSTOM_DIR, SHOPIFY_DIR, isShopifyDemo, SHOPIFY_DEMO_NOTE, SHOPIFY_DEMO_META, SHOPIFY_STORE_FILE, shopifyStoreTs, FONTS_DIR, MARKDOWN_ALTERNATE, HEADER_NOTE, defKey, defFile, designCalled, webMcpFormFile, relImport, js, propKey, propLocals, VISITOR_TEXT_FILE, isDraftPage, routeId } from './primitives';
import { translationVersions, languageSelectorSets, usesLanguageSelector, distinctVersions, publishedVersions } from './translations';
export { translationVersions, languageSelectorSets, usesLanguageSelector } from './translations';
import { type ResolveContext, valueExpr, resolveImage, type ImageSource } from './resolve';
export { type ResolveContext, encodeMailto, resolveLink, resolveAudio, downloadName, type ImageSource, pictureSets, resolveImage, resolveVideo, resolveRichText, resolveTable, codeTakesBlocks, resolveValue, resolveInstanceProps } from './resolve';
import { preloadUploadedFontFiles, preloadFontFiles, effectiveTokens, generateTokensCss, generateFontNotice, generateFontLicenses } from './tokens';
export { effectiveTokens, type PackFileCopy, packFileCopies, preloadFontFiles, preloadUploadedFontFiles, generateTokensCss } from './tokens';
import { stateLocals, repeatFilters, variantProp, appearPlumbing, designFileCss, emitRules, definitionRules, filterCss, drawsBand, bandCss, saysWhenEmpty, listEmptyCss, SCRIPTS_CLASS, parallaxNodes, generateComponentsCss, generateSiteCss, sortedDefs } from './style-rules';
export { groupStateSelector, naturalDisplay, nodeClass, variantClass, nodeAxes, variantProp, overrideClass, nestedStateClass, nestedOverrideClass, pageNodeClass, scrimColorVars, designHasMedia, STATE_OFF_CLASS, CHOICE_OFF_CLASS, SCRIPTS_CLASS, CHOICE_GROUP_CLASS, FILTER_OFF_CLASS, LIST_EMPTY_CLASS, generateComponentsCss, keepWeakerHides, generateSiteCss, LAYOUT_FILL_CSS, sortedBrokenCards } from './style-rules';
import { type EmitCtx, stateWidgets, emitNodes, filterScript, slotLocal, slotIdent, treeTakesEager, treeRowNeeds, overlayScript, useImport, itemListExpr, conditionExpr, renderImports, editingState, hotBoundary, type PlacedEntrance, actionOwner, rendersAsCard, actionImages, imageSizes, takesEager, emitNode, pad, GUEST_HEADER, withEmptyListCue } from './markup';
export { stateActionWorks, keptPanels, optionalTabGates, slotIdent, detachedClasses, type PlacedEntrance, BROWSE_DATA_PREFIX, CODE_EDITING_PROP, RENDER_ERROR_ATTR, ARTICLE_BODY_CLASS } from './markup';

// ---------------------------------------------------------------------------
// Component files
// ---------------------------------------------------------------------------

function propDefaultExpr(name: string, schema: PropSchema, ctx: ResolveContext): string {
  // A computed list is filled by each placement, for its page; the component's own file never holds its rows.
  if (schema.type === 'list' && schema.feed) return '[]';
  return valueExpr(name, schema, schema.default, ctx);
}

export function generateManagedComponent(state: ProjectState, def: ComponentDefinition, opts: GenerateOptions, standalone?: EmitCtx['standalone']): string {
  // One run, also when asked for alone: what every node asks of the whole site is worked out once (perRun).
  return inGenerationRun(() => managedComponent(state, def, opts, standalone));
}

function managedComponent(state: ProjectState, def: ComponentDefinition, opts: GenerateOptions, standalone?: EmitCtx['standalone']): string {
  const file = defFile(def);
  // A collection loop in a design shows the same entries wherever the design is placed: its rows are written in.
  const { tree, loops } = prepareLoops(state, def.tree!, { state }, true);
  const locals = propLocals(def);
  const ctx: EmitCtx = {
    state,
    file,
    imports: new Map(),
    instrument: !!opts.instrument,
    def,
    tree,
    loops,
    ctxExpr: '',
    items: [],
    rctx: { state },
    indent: 0,
    locals,
    standalone,
    states: stateLocals(def),
    previewOpen: !!opts.instrument && opts.previewOpen === def.id
  };
  ctx.widgets = stateWidgets(ctx);
  ctx.filters = repeatFilters(def);
  const markup = emitNodes(ctx, tree.rootIds);
  const filters = filterScript(ctx);
  const propDecls = Object.entries(def.properties)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, schema]) => {
      const key = propKey(def, name);
      const local = locals.get(name)!;
      const head = key === local ? local : `${/^[a-zA-Z_$][\w$]*$/.test(key) ? key : js(key)}: ${local}`;
      return `\t\t${head} = ${propDefaultExpr(name, schema, ctx.rctx)},`;
    });
  for (const [axis, a] of axesOf(def)) propDecls.push(`\t\t${variantProp(axis)} = ${js(a.default)},`);
  for (const slotName of Object.keys(def.slots ?? {}).sort()) {
    const local = slotLocal(state, def, slotName);
    propDecls.push(local === slotIdent(slotName) ? `\t\t${local} = undefined,` : `\t\t${slotIdent(slotName)}: ${local} = undefined,`);
  }
  propDecls.push(`\t\tso_o = undefined,`);
  if (Object.keys(def.parts).some((pid) => repeatedPartList(def, pid))) propDecls.push(`\t\tso_oi = undefined,`);
  propDecls.push(`\t\tso_id = undefined,`);
  if (appearPlumbing(state) && !standalone) propDecls.push(`\t\tso_appear = undefined,`, `\t\tso_appear_from = undefined,`, `\t\tso_appear_delay = undefined,`, `\t\tso_stagger = undefined,`);
  // A converted copy is generated before its source exists, so its markup decides, not the source.
  if (treeTakesEager(state, def, new Map(), new Set())) propDecls.push(`\t\tso_eager = false,`);
  // A converted copy is generated before its source exists, so its tree decides, as for `so_eager`.
  if (treeRowNeeds(state, def)) propDecls.push(`\t\tso_pages = undefined,`);
  if (opts.instrument) propDecls.push(`\t\t__so = '',`, `\t\t__so_at = '',`);
  propDecls.push(`\t\tclass: className = ''`);
  const overlays = overlayScript(ctx);
  const uid = ctx.usesUid ? `\tconst uid = $props.id();\n` : '';
  // Each placement holds its own UI state, starting where the design says. A tab list with optional tabs shows its
  // starting option while the tab chosen is not there (a change to the placement's properties took it away).
  // An item state holds the item a visitor chose (none at first), and works out the active item from it and the list:
  // the chosen one while the list has it, else the one at the position the design starts at.
  const states = [...ctx.states!]
    .map(([name, s]) => {
      if (s.item) {
        useImport(ctx, '{ activeItem }', `${RUNTIME_DIR}/util.js`);
        return `\tlet ${s.local} = $state(null);\n\tconst ${s.item} = $derived(activeItem(${itemListExpr(ctx, s)}, ${s.local}, ${js(s.schema.initial)}));\n`;
      }
      const gone = ctx.widgets?.gates.get(name)?.map(({ value, gate }) => `(${s.local} === ${js(value)} && !(${conditionExpr(ctx, gate, false)}))`);
      const shown = gone?.length ? `\tconst ${s.local}_shown = $derived(${gone.join(' || ')} ? ${js(s.schema.initial)} : ${s.local});\n` : '';
      return `\tlet ${s.local} = $state(${js(s.schema.initial)});\n${shown}`;
    })
    .join('');
  // A design's own pictures: a converted copy's <style> block holds every rule already.
  const pictures = standalone ? '' : designFileCss(state, def);
  const imports = renderImports(ctx.imports);
  return (
    HEADER_NOTE(`siteorigin/components/${def.id}/component.json`) +
    `<script>\n${imports ? imports + '\n\n' : ''}\tlet {\n${propDecls.join('\n')}\n\t} = $props();\n${uid}${states}${filters}${editingState(ctx)}${overlays}</script>\n\n${opts.instrument ? hotBoundary(markup, tree.rootIds.length) : markup}\n` +
    (pictures ? `\n<style>\n${indentBlock(pictures)}\n</style>\n` : '')
  );
}

/**
 * A managed definition as one self-contained Svelte file: its markup plus a <style> block with every node,
 * responsive, nested-override and variant rule, under the definition's own class names. Used to convert a copy
 * to code, so the result keeps its appearance without the original definition's stylesheet. `appear` is the entrance
 * the placement being converted chose for the root (see EmitCtx.standalone), since a code component takes none.
 */
export function generateStandaloneComponent(state: ProjectState, def: ComponentDefinition, entrance: PlacedEntrance = {}): string {
  const body = generateManagedComponent(state, def, { instrument: false }, entrance);
  // A category filter's hiding and print rules, and the decorative dividers' layout, come along, as the site's own
  // stylesheet has them only for designs.
  const css = [emitRules(definitionRules(state, def, true)), repeatFilters(def).length ? filterCss(true) : '', drawsBand(def.tree) ? bandCss(true) : '', saysWhenEmpty(def.tree) ? listEmptyCss(true) : ''].filter(Boolean).join('\n');
  return css ? `${body}\n<style>\n${indentBlock(css)}\n</style>\n` : body;
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export function pageFile(page: PageDoc): string {
  const dir = routeDir(page.route);
  return `src/routes/${dir ? dir + '/' : ''}+page.svelte`;
}

function escapeHtmlAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/**
 * The search and sharing tags of a page's or an entry's `<head>`, from its metadata (see ./seo-metadata): its title
 * and description, what Open Graph, an article and an X (Twitter) card say of it, its canonical address and whether
 * search engines may list it. Each tag is left out when it has nothing to say. `alternates` are the languages of the
 * page's other versions (its own among them). User text is emitted as Svelte string literals, never as template
 * text, so "{" cannot become code.
 */
export function seoHead(state: ProjectState, meta: Omit<SeoMetadata, 'subject'>, opts: { article: boolean; alternates: readonly string[] }): string[] {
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
  if (meta.description) head.push(`\t<meta property="og:description" content={${js(meta.description)}} />`);
  // The language as Open Graph writes it ("fr_FR"), and those of the page's other versions.
  const locale = ogLocale(meta.language);
  if (locale) head.push(`\t<meta property="og:locale" content=${js(locale)} />`);
  const others = new Set(opts.alternates.map(ogLocale).filter((l): l is string => !!l && l !== locale));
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
  const handle = derived(state, 'twitterSite', (s) => siteTwitterHandle(s.site) ?? twitterHandle(s.site.twitterSite));
  if (handle) head.push(`\t<meta name="twitter:site" content=${js(handle)} />`);
  head.push(`\t<meta name="twitter:title" content={${js(meta.socialTitle)}} />`);
  if (meta.description) head.push(`\t<meta name="twitter:description" content={${js(meta.description)}} />`);
  if (meta.imageUrl && image) {
    head.push(`\t<meta name="twitter:image" content={${js(meta.imageUrl)}} />`);
    if (meta.imageAlt) head.push(`\t<meta name="twitter:image:alt" content={${js(meta.imageAlt)}} />`);
  }
  // The document's own setting, or the whole site hidden from search engines (shared/seo.ts siteNoindex).
  if (meta.noindex || siteNoindex(state.site)) head.push(`\t<meta name="robots" content="noindex" />`);
  // Left out of site search: search services that index the built site leave the page out too.
  if (meta.searchHidden) head.push(`\t${SEARCH_NOINDEX_META}`);
  return head;
}

/**
 * What leaves a page out of the search services that index the built site, whatever search engines are told:
 * SearchSocket reads its own meta tag, and any element with data-search-noindex. A Source export's SearchSocket
 * configuration reads only this, not robots noindex, so site search follows the site's own switch for it.
 */
export const SEARCH_NOINDEX_META = '<meta name="searchsocket:noindex" content="true" data-search-noindex />';

/** The page's name for SvelteKit's `asset`, which the hero's preload link makes its addresses with. */
const HERO_ASSET_IMPORT = `\timport { asset as so_asset } from '$app/paths';`;

/** The picture the head asks for (see heroImage): the image as the body resolves it, and the `sizes` its markup carries. */
type HeroPicture = { image: Record<string, unknown>; sizes: string };

/**
 * The section whose images load eagerly, and the picture the head asks for from it (see heroImage). It is the first
 * section, unless that is the theme's Page introduction, which shows no picture and is short enough that the section
 * after it starts on the first screen: then it is that second section, when the head can ask for its picture. A second
 * section that shows none, or one only its own markup decides, leaves the first in its place, so nothing further down
 * loads eagerly for nothing.
 */
function eagerSection(ctx: EmitCtx, roots: readonly string[]): { id: string | undefined; hero: HeroPicture | null } {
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
  firstSectionImages(state, tree, ctx.rctx.entry, (n, scope, def) => {
    let value = evaluate(n.image, scope) as ImageValue | null | undefined;
    // A placement's empty value shows the property's default, as the placement passes it (see resolveValue).
    if (value == null && def && isBinding(n.image) && '$prop' in n.image) value = def.properties[n.image.$prop]?.default as ImageValue | undefined;
    const id = value && typeof value === 'object' ? value.assetId : null;
    if (typeof id !== 'string' || !Object.hasOwn(state.assets.assets, id) || state.assets.assets[id]?.kind !== 'image') return false;
    let image = resolveImage(value, ctx.rctx);
    if (!image?.src) return false;
    // The image as its own design (or the page) emits it, so its sizes are the ones its markup carries.
    const owner: EmitCtx = { state, file: '', imports: new Map(), instrument: false, def: def ?? null, tree: def?.tree ?? tree, ctxExpr: def ? `component:${def.id}` : ctx.ctxExpr, items: [], rctx: ctx.rctx, indent: 0, locals: new Map(), sizingParents };
    const card = actionOwner(owner, n.id);
    if (card && rendersAsCard(owner, card) && (isBinding(card.action) ? evaluate(card.action, scope) : card.action) === 'image') {
      // Which of two images the card opens, and so which shows as a thumbnail, the page works out as it renders.
      if (actionImages(owner, card).length > 1) return true;
      image = thumbnailOf(image);
    }
    hero = { image, sizes: imageSizes(owner, n) ?? '100vw' };
    return true;
  }, (def, props) => {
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
    if (!shown || !image?.src) return ((chosen || !prop) && /\beager\b/.test(source)) || /<(?:img|picture)\b/i.test(source.replace(/<!--[\s\S]*?-->/g, ''));
    hero = { image: shown.thumbnail ? thumbnailOf(image) : image, sizes: shown.sizes };
    return true;
  }, root);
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
    ? (sources as ImageSource[]).map((x) => ({ ...x, srcset: smaller(x.srcset).map((c) => c.join(' ')).join(', ') })).filter((x) => x.srcset)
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
function heroPreload(hero: HeroPicture | null): string | null {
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
  const attrs = chosen ? `${'type' in chosen ? ` type=${js(chosen.type)}` : ''} imagesrcset={${set(chosen.srcset)}} imagesizes=${js(sizes)}` : ` href={${url(String(image.src))}}`;
  return `\t<link rel="preload" as="image" fetchpriority="high"${attrs} />`;
}

/**
 * The lines of a document's script that hand its trail from Home (structured-data.ts documentTrail) to the sections
 * that show it, as the Svelte context BREADCRUMB_CONTEXT: only while `tree` shows a component that reads it, and the
 * document has somewhere above it to lead back to. Empty otherwise, so every other page is written as before.
 */
export function breadcrumbContext(state: ProjectState, tree: NodeTree, steps: (state: ProjectState) => TrailStep[]): { imports: string; script: string } | null {
  if (!treeShowsBreadcrumb(state, tree)) return null;
  const trail = steps(state);
  if (!trail.length) return null;
  return { imports: `\timport { setContext as so_setContext } from 'svelte';`, script: `\tso_setContext(${js(BREADCRUMB_CONTEXT)}, ${js(trail)});` };
}

export function generatePage(state: ProjectState, page: PageDoc, opts: GenerateOptions): string {
  return inGenerationRun(() => pageSource(state, page, opts));
}

function pageSource(state: ProjectState, page: PageDoc, opts: GenerateOptions): string {
  const file = pageFile(page);
  const { tree, loops } = prepareLoops(state, page, { state });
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
    rctx: { state },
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
  if (base) for (const alt of alternates) head.push(`\t<link rel="alternate" hreflang=${js(alt.language)} href={${js(base + routeUrl(alt.route))}} />`);
  // Structured data: one connected graph of who publishes the site, the website, this page and its trail from Home,
  // its FAQ and contact sections. A page search engines are asked not to list, or one with no public URL, has none.
  const graph = graphScript(state, { kind: 'page', pageId: page.id });
  if (graph) head.push(`\t{@html ${js(graph)}}`);
  // The trail from Home, for a breadcrumb the page shows (intro.page's).
  const crumbs = breadcrumbContext(state, page, (s) => documentTrail(s, { kind: 'page', pageId: page.id }));
  const imports = [renderImports(ctx.imports), hero ? HERO_ASSET_IMPORT : '', crumbs?.imports ?? ''].filter(Boolean).join('\n');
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
  return `<!-- SiteOrigin Builder's isolated preview of one component. Editor-only: never part of the website. -->\n<script>\n${imports}\n${crumbs ? `${crumbs.script}\n` : ''}${editingState(ectx)}</script>\n\n<main id="main">\n${markup}\n</main>\n`;
}

/**
 * The routes of the old addresses that only send visitors on. A function of its own, as every derived value's working
 * out should be: one made inside a generator shares that call's scope, and the cache keeps it (cache.ts derived).
 */
const redirectRouteIds = (state: ProjectState): string[] => redirectPages(state).map((r) => routeId(r.from));
/** The routes of the pages served as plain HTML that show the theme's header (see ./static-pages). */
const staticHeaderRouteIds = (state: ProjectState): string[] => staticHeaderPageIds(state).map((id) => routeId(state.pages[id].route));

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
  const marked = (mark: string) => tree.rootIds.filter((id) => (shellLanguage(Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined) ?? '') === mark);
  // A language's own nodes that no page shows (its pages all gone) are left out of the website.
  const used = [...new Set(Object.values(byLanguage))].sort();
  const unmarked = marked('');
  return { sets: [...used.map((mark) => ({ mark, ids: marked(mark) })), { mark: '', ids: unmarked }], byLanguage, foreign: unmarked.length ? foreign : [] };
}

/** The component a shared part shown in another language than the page's goes in (ShellLanguage.svelte). */
export const SHELL_LANGUAGE_FILE = 'ShellLanguage.svelte';

/** The variable that says the language of a shared part shown in another language than the page's (ShellSets.foreign). */
const shellLangName = (part: ShellPart) => (part === 'header' ? 'shellHeaderLang' : 'shellFooterLang');

/** Whether the layout shows the site's header or footer on a page in another language (ShellLanguage.svelte). */
function showsForeignShell(state: ProjectState): boolean {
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
  for (const menu of shellMenus(state, 'header')) for (const item of menuItems(menu) ?? []) if (typeof item?.id === 'string') taken.add(item.id);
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
  const siteNames = multilingual ? localizedSiteNames(state.site, [...languagesByRoute(state).map(([, language]) => language), ...languageSections(state).map((s) => s.language)]) : {};
  const siteNameJs = Object.keys(siteNames).length ? `Object.hasOwn(SITE_NAMES, language) ? SITE_NAMES[language] : ${js(state.site.name)}` : js(state.site.name);
  const favicon = state.site.favicon && state.assets.assets[state.site.favicon];
  const iconHref = favicon ? favicon.file.replace(/^static\//, '') : DEFAULT_FAVICON;
  const iconType = favicon ? favicon.mime : 'image/svg+xml';
  // A site in more than one language keeps <html lang> and dir right as visitors move between its pages, and what
  // the site says on its own in the language of the page they are on. The editor's preview of a site in one language
  // keeps them right as the author changes them: app.html names them only when the page first loads, and a hot update
  // never loads it again, so the canvas takes a new language or direction from this layout instead, in place.
  const shellLanguagesJs = [shellSetsJs(headerSets, 'shellHeaderLanguage'), shellSetsJs(footerSets, 'shellFooterLanguage'), shellLanguageJs(state, headerSets, 'header'), shellLanguageJs(state, footerSets, 'footer'), switcher && hctx.menuSwitch ? switcherJs(switcher) : ''].join('');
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
  const fadeImport = crossFade ? `\n\timport { crossFadePages } from '../lib/siteorigin/runtime/${PAGE_TRANSITION_FILE}';` : '';
  const fadeStart = crossFade ? `\n\t// One page cross-fades into the next as a visitor follows a link.\n\tcrossFadePages();` : '';
  const appearImport = appear ? `${opts.instrument ? '' : `\n\timport { onMount } from 'svelte';`}\n\timport { observeAppear } from '../lib/siteorigin/runtime/${APPEAR_FILE}';` : '';
  const appearStart = appear ? `\n\t// Sections and containers with an entrance fade or lift in as they first scroll into view.\n\tonMount(observeAppear);` : '';
  const searchImport = offerSearch ? `${appear ? '' : `\n\timport { onMount } from 'svelte';`}\n\timport { offerSearch } from '../lib/siteorigin/runtime/${WEBMCP_SEARCH_FILE}';` : '';
  const searchStart = offerSearch ? `\n\t// AI agents in the visitor's browser can search the site (WebMCP), in browsers that offer them tools.\n\tonMount(() => offerSearch(resolve));` : '';
  // The visitor's Light/Dark switch goes in the shared header while the page shows it (see generator/color-scheme.ts).
  // The website also applies a remembered choice before anything is drawn; the editor's preview remembers none.
  const toggle = usesThemeToggle(state);
  const follow = toggle && !opts.instrument;
  const toggleImport = toggle ? `\n\timport { ${follow ? 'followThemeChoice, ' : ''}startThemeToggle } from '../lib/siteorigin/runtime/${THEME_TOGGLE_FILE}';` : '';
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
  // scripts.
  const marker = `<script>document.documentElement.classList.add(${js(SCRIPTS_CLASS)});</script>`;
  const scriptsMark = opts.instrument ? `\n\t${marker}` : `\n\t{#if !page.data?.${STATIC_HTML_DATA}}${marker}{/if}`;
  // A page served as plain HTML that shows the theme's header closes its phone menu as the header's own script would
  // (see ./static-pages). Inserted by a hydrated page's client, as on arriving from one, the script never runs: the
  // header's own script is running there.
  const menuRoutes = opts.instrument ? [] : derived(state, 'staticHeaderRoutes', staticHeaderRouteIds);
  const menuScript = menuRoutes.length ? `\n\t{#if page.data?.${STATIC_HTML_DATA} && staticHeaderRoutes.has(page.route.id ?? '')}{@html ${js(HEADER_MENU_SCRIPT)}}{/if}` : '';
  const menuRoutesDecl = menuRoutes.length ? `\n\t// The pages served as plain HTML that close the header's phone menu without its script.\n\tconst staticHeaderRoutes = new Set(${js(menuRoutes)});` : '';
  // The site's verification tags, its integrations' tags and its own head code (shared/site-verification.ts,
  // shared/integrations.ts, shared/site-code.ts), on the published website alone: never in the editor's preview, and
  // never under `vite dev`, which the editor's canvas runs, so the author's scripts never run while they edit and their
  // analytics never count their own visits. Prerendered, so a search engine checking a page finds its tag.
  // A site that asks visitors before analytics and marketing load shows them its banner, and a button to change their
  // choice, on the published website alone too (./privacy-consent).
  const published = opts.instrument ? '' : publishedHead(state);
  const consent = !opts.instrument && showsConsent(state);
  // An integration that counts only the first page a visitor opens hears of each page after it (shared/integrations.ts,
  // Integration.pageChanges), on the published website alone, like its tags.
  const pageChanges = !opts.instrument && tellsPageChanges(state.site);
  const publishedImport = published || pageChanges ? `\n\timport { dev } from '$app/env';${pageChanges ? `\n\timport { tellPageChanges } from '../lib/siteorigin/runtime/${PAGE_CHANGES_FILE}';` : ''}` : '';
  const pageChangesStart = pageChanges ? `\n\t// The analytics services that count only the first page hear of each page after it.\n\tif (!dev) tellPageChanges();` : '';
  const publishedTags = published ? `\n\t{#if !dev}{@html ${js(published)}}{/if}` : '';
  const consentBanner = consent ? `{#if !dev}\n${CONSENT_BANNER}\n{/if}\n` : '';
  // A site selling from a Mock.shop demo store says so on every page of the website (#3218): its products are Shopify's
  // samples and nothing can be bought. Never in the editor's preview. A website of such a site is built only once the
  // author has chosen to deliver a demo (shared/shopify-setup.ts, shopifyDeliveryStop).
  const demoStore = !opts.instrument && isShopifyDemo(state);
  const demoNote = demoStore ? `${SHOPIFY_DEMO_NOTE}\n` : '';
  const demoMeta = demoStore ? `\n\t${SHOPIFY_DEMO_META}` : '';
  // What a visitor's browser kept of another store's (a demo the site was switched from: its catalogue and cart) is
  // let go as each page opens, in the editor's preview too, so nothing of it is shown or bought from this store.
  const forgetsStores = isShopifyConnection(state.site.shopify);
  const storesImport = forgetsStores ? `\n\timport { SHOPIFY_CONNECTION } from '../lib/siteorigin/shopify-store';\n\timport { forgetOtherStores } from '../lib/siteorigin/shopify/storage';` : '';
  const storesStart = forgetsStores
    ? `\n\t// What the browser kept of any other Shopify store's goes: this site sells from its own alone.\n\t$effect(() => {\n\t\ttry {\n\t\t\tforgetOtherStores(localStorage, SHOPIFY_CONNECTION);\n\t\t\tforgetOtherStores(sessionStorage, SHOPIFY_CONNECTION);\n\t\t} catch {\n\t\t\t// A browser that keeps nothing has nothing to forget.\n\t\t}\n\t});`
    : '';
  const consentSettings = consent ? `{#if !dev}\n${CONSENT_SETTINGS}\n{/if}\n` : '';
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
	import { asset${offerSearch || selector || sells ? ', resolve' : ''} } from '$app/paths';
	import { keepDrafts } from '../lib/siteorigin/runtime/drafts.js';
	import { keepHistoryScroll } from '../lib/siteorigin/runtime/history-scroll.js';${fadeImport}
	import { snapshot${multilingual || opts.instrument ? ', afterNavigate' : ''} } from '$app/navigation';
	import { keptSearches } from '../lib/siteorigin/runtime/search-history.js';${appearImport}${searchImport}${toggleImport}${cartImport}${publishedImport}${storesImport}
	import { ${sells ? 'fill, ' : ''}${multilingual ? 'hearMissing, speak, ' : ''}visitorText, visitorTextLang } from '../lib/siteorigin/runtime/visitor-text.js';
${imports}${languages}${devBridge}

	let { children } = $props();
	const text = visitorText();
	const textLang = visitorTextLang();${HEAD_ASSET_SCRIPT}
	// A message typed into a form and not sent comes back when the visitor returns with Back, which says whether one
	// they left while it was sending went.
	keepDrafts(text);
	// Back and Forward put the page back where the visitor left it at once, even with a theme's smooth scrolling.
	keepHistoryScroll();${fadeStart}
	// A search comes back with Back as the visitor left it, its results ready to open another.
	snapshot(keptSearches);${pageChangesStart}${appearStart}${searchStart}${storesStart}
	// Each page chooses the shared header and footer on its own.
	const pagesWithoutHeader = new Set(${js(without('header'))});
	const pagesWithoutFooter = new Set(${js(without('footer'))});
	const showHeader = $derived(!pagesWithoutHeader.has(page.route.id ?? ''));
	const showFooter = $derived(!pagesWithoutFooter.has(page.route.id ?? ''));${menuRoutesDecl}${selectorDecl}${toggleStart}${cartStart}
${editing}</script>

<svelte:head>${bootstrap}${scriptsMark}${menuScript}
	<link rel="icon" href={${HEAD_ASSET}(${js(iconHref)})} type=${js(iconType)} />
	${siteIconLinks()}
	${themeColorMeta(state, toggle ? 'chosenScheme' : undefined)}
	<meta property="og:site_name" content={${siteNameJs}} />${feedTag}${noAi}${demoMeta}${publishedTags}
</svelte:head>

<a class="so-skip-link" href="#main" lang={textLang('skipLink')} data-search-ignore>{text().skipLink}</a>
${demoNote}${consentBanner}{#if showHeader}${selector ? `\n${LANGUAGE_SELECTOR_MARKUP}` : ''}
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
 * for it is held in a <template> instead, with the script that adds it once they accept (./privacy-consent). Last, the
 * script that counts clicks on the site's counted links, while a service it has added records events (./link-events).
 */
export function publishedHead(state: ProjectState): string {
  const { now, waits } = publishedHeadParts(state.site);
  const held = showsConsent(state) ? `<template id="${CONSENT_TEMPLATE_ID}">\n${waits}\n</template>\n${consentScript(consentStorageKey(state), consentPolicy(waits, showsTurnstile(state)), integrationCookies(state.site), consentDenials(state.site))}` : '';
  // Clicks on counted links, recorded only while the visitor accepts when the site asks (./link-events).
  return [verificationHead(state.site), now, held, linkEventsScript(state.site)].filter(Boolean).join('\n');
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

export const LAYOUT_TS = `// Generated by SiteOrigin Builder. Every page is prerendered to static HTML.
export const prerender = true;
export const trailingSlash = 'always';
`;

export function generateAppHtml(state: ProjectState): string {
  const lang = siteLanguage(state.site);
  return `<!doctype html>
<html lang="${lang}" dir="${siteDirection(state.site)}">
	<head>
		<meta charset="utf-8" />
		<meta name="viewport" content="width=device-width, initial-scale=1" />
${preloadUploadedFontFiles(state).map((f) => `\t\t<link rel="preload" as="font" type="font/woff2" crossorigin href="%sveltekit.assets%/${f.slice('static/'.length)}" />\n`).join('')}		%sveltekit.head%
	</head>
	<body data-sveltekit-preload-data="hover">
		<div style="display: contents">%sveltekit.body%</div>
	</body>
</html>
`;
}

/**
 * Route IDs of the pages written in another language than the site's, with that language, sorted by route. Empty
 * for a site in one language: it then has no page-language files at all.
 */
export function routeLanguages(state: ProjectState): Array<[string, string]> {
  const site = siteLanguage(state.site);
  const out: Array<[string, string]> = [];
  const archived = archiveRouteIds(state);
  for (const id of state.site.pageOrder) {
    const page = state.pages[id];
    // A draft whose address an archive page has is not what shows there.
    if (!page || archived.has(routeId(page.route))) continue;
    const language = pageLanguage(state.site, page);
    if (!sameLanguage(language, site)) out.push([routeId(page.route), language]);
  }
  for (const [id, language] of collectionRouteLanguages(state)) if (!sameLanguage(language, site)) out.push([id, language]);
  return out.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * The route ID of every page a collection has (each page of its index and its terms' archives, and each entry's), with
 * the collection's language and the way its text runs (shared/languages.ts collectionLanguage).
 */
function collectionRouteLanguages(state: ProjectState): Array<[string, string, TextDirection]> {
  const of = new Map<string, [string, TextDirection]>();
  const locale = (c: Collection): [string, TextDirection] => {
    let found = of.get(c.settings.id);
    if (!found) of.set(c.settings.id, (found = [collectionLanguage(state, c.settings), collectionDirection(state, c.settings)]));
    return found;
  };
  const out: Array<[string, string, TextDirection]> = [];
  for (const a of siteArchives(state)) out.push([routeId(a.route), ...locale(state.collections[a.collectionId])]);
  for (const { collection, route } of siteEntries(state)) out.push([routeId(route), ...locale(collection)]);
  return out;
}

/** The languages of pages in another language than the site's, by route ID, as a script expression. */
function routeLanguagesJs(state: ProjectState, indent = ''): string {
  return JSON.stringify(Object.fromEntries(languagesByRoute(state)), null, '\t').replace(/\n/g, '\n' + indent);
}

/** The route IDs of the site's archive pages (see shared/archives.ts), worked out once per state in a cached run. */
const archiveRouteIds = (state: ProjectState): ReadonlySet<string> => new Set(derived(state, 'archiveRouteIds', (s) => siteArchives(s).map((p) => routeId(p.route))));

/** routeLanguages as a file depends on it: on the list alone, not on every page that goes into it. */
const languagesByRoute = (state: ProjectState) => derived(state, 'routeLanguages', routeLanguages);

/**
 * Route IDs of the pages whose text runs the other way from the site's, with their direction, sorted by route: pages
 * in a language written the other way. Each is also a page in another language than the site's (routeLanguages).
 */
export function routeDirections(state: ProjectState): Array<[string, string]> {
  const site = siteDirection(state.site);
  const out: Array<[string, string]> = [];
  const archived = archiveRouteIds(state);
  for (const id of state.site.pageOrder) {
    const page = state.pages[id];
    if (!page || archived.has(routeId(page.route))) continue;
    const dir = pageDirection(state.site, page);
    if (dir !== site) out.push([routeId(page.route), dir]);
  }
  for (const [id, , dir] of collectionRouteLanguages(state)) if (dir !== site) out.push([id, dir]);
  return out.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The directions of pages whose text runs the other way from the site's, by route ID, as a script expression. */
function routeDirectionsJs(state: ProjectState, indent = ''): string {
  return JSON.stringify(Object.fromEntries(derived(state, 'routeDirections', routeDirections)), null, '\t').replace(/\n/g, '\n' + indent);
}

/**
 * What the site says on its own (the skip link, the menu button, a form's progress) in every language its pages are
 * in, with the way components get the wording for the page they are on. The site's layout tells the components
 * below it which language that is (speak); a component shown without the layout, as in the editor's preview of one
 * component, speaks the site's language.
 */
/**
 * Home in each language the site's pages are in, where Home has a published version in it other than the default
 * Home: by the language's code in lower case, as the site's layout names a page's language (issue #1845). The shared
 * header's brand leads there from a page in that language, and to the default Home from every other page.
 */
export function homeRoutes(state: ProjectState): Record<string, string> {
  const home = Object.hasOwn(state.pages, state.site.homePageId) ? state.pages[state.site.homePageId] : undefined;
  const versions = home ? translationVersions(state, home) : [];
  const out: Record<string, string> = {};
  if (!home || !versions.length) return out;
  for (const code of [siteLanguage(state.site), ...languagesByRoute(state).map(([, language]) => language)]) {
    const version = versions.find((v) => languageKey(v.language) === languageKey(code));
    if (version && version.route !== home.route) out[code.toLowerCase()] = version.route;
  }
  return out;
}

/** A language section of the website: a published version of Home other than the default Home, at its own address. */
export interface LanguageSection {
  /** The version's route ("/ar"): every address under it is in the section. */
  route: string;
  /** Its language, as the page names it. */
  language: string;
  /** The way its text runs. */
  dir: TextDirection;
}

/**
 * The website's language sections (LanguageSection), deepest first, so the first one an address is under is the one it
 * belongs to: a missing address there gets the not-found page in the section's language, leading to its Home (#1910).
 * Only a translated Home makes a section: a translated page elsewhere says nothing about the addresses beside it, and
 * a version of Home at the root is the default Home's own place, which every other address is under.
 */
export function notFoundLanguageSections(state: ProjectState): LanguageSection[] {
  return homeSections(state).map((s) => ({ route: s.route, language: s.language, dir: pageDirection(state.site, state.pages[s.pageId]) }));
}

/** notFoundLanguageSections as a file depends on it: on the list alone. */
const languageSections = (state: ProjectState) => derived(state, 'notFoundLanguageSections', notFoundLanguageSections);

/** The languages visitor-text.js has wording for, by lower-case code, sorted: the site's and every page's. */
function visitorTextCodes(state: ProjectState): string[] {
  return [...new Set([siteLanguage(state.site), ...languagesByRoute(state).map(([, language]) => language)].map(visitorTextLanguage))].sort();
}

const withoutKeys = <T extends object>(o: T, keys: string[]): Partial<T> => (keys.length ? (Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k))) as Partial<T>) : o);

export function generateVisitorTextJs(state: ProjectState): string {
  const site = siteLanguage(state.site);
  const codes = visitorTextCodes(state);
  // The Light/Dark switch's name goes only to a site that has the switch, and the consent banner's words only to a site
  // that shows it.
  const toggle = usesThemeToggle(state);
  // So do the words of a form's Turnstile check, to a site with a form that shows one.
  // So does the language selector's, to a site that shows one.
  // And the cart's and the storefront's, to a site that sells.
  const dropped = [...(toggle ? [] : ['themeToggle']), ...(showsConsent(state) ? [] : CONSENT_KEYS), ...(showsTurnstile(state) ? [] : TURNSTILE_KEYS), ...(usesLanguageSelector(state) ? [] : ['languages']), ...(sellsOnline(state) ? [] : [...CART_TEXT_KEYS, ...VISITOR_TEXT_KEYS.filter((k) => k.startsWith(STOREFRONT_TEXT_PREFIX))])];
  const resolved = codes.map((code) => [code, resolveVisitorText(state.site, code)] as const);
  const text = Object.fromEntries(resolved.map(([code, { words }]) => [code, withoutKeys(words, dropped)]));
  const english = Object.fromEntries(resolved.map(([code, r]) => [code, r.english.filter((key) => !dropped.includes(key))] as const).filter(([, keys]) => keys.length));
  const home = derived(state, 'homeRoutes', homeRoutes);
  const search = searchPageRoutes(state);
  return `// Generated by SiteOrigin Builder from siteorigin/site.json and siteorigin/pages/*.json. What the site says on its
// own, around its content, in each language its pages are in. Site settings > Visitor text and not-found page > Visitor text changes the wording.
import { getContext, setContext } from 'svelte';

/** The site's language, which pages without a language of their own are in. */
const SITE = ${js(visitorTextLanguage(site))};

/** The wording in each language, by lower-case language code. */
const TEXT = ${JSON.stringify(text, null, '\t')};

/** The pieces of each language's wording that are English, because the site has no wording of that language for them. */
const ENGLISH = ${JSON.stringify(english)};

/** Home in each language it has a version in besides the default Home, by lower-case language code. */
const HOME = ${JSON.stringify(home, null, '\t')};

/**
 * The page that searches the site for the words in its address ("?q="), where the header's search link leads, or null;
 * and, by lower-case language code, the one for visitors reading each language that has its own.
 */
const SEARCH = ${js(search.route)};
const SEARCH_IN = ${JSON.stringify(search.languages, null, '\t')};

/**
 * The website's language sections, deepest first: the address of each version of Home besides the default Home, with
 * its language and the way that runs. A missing address under one is in its section (missingSection).
 */
const SECTIONS = ${JSON.stringify(languageSections(state), null, '\t')};

const LANGUAGE = 'siteorigin:visitor-language';
const AROUND = 'siteorigin:language-around';
const MISSING = 'siteorigin:missing-section';

/** Makes the components below the caller speak the language \`language()\` gives. The site's layout calls it. */
export function speak(language) {
	setContext(LANGUAGE, language);
}

/**
 * Tells the components below the caller that the markup around them says it is in the language \`language()\` gives,
 * or in the page's while it gives none: a shared header or footer in the site's language on a page in another
 * (ShellLanguage.svelte).
 */
export function speakAround(language) {
	setContext(AROUND, language);
}

/**
 * The wording for the page a component is on, as a function to call wherever the wording is used, so it follows the
 * visitor from page to page. Like getContext, visitorText() itself is called while the component starts.
 */
export function visitorText() {
	const language = getContext(LANGUAGE);
	return () => TEXT[current(language)];
}

/**
 * The language a piece of the wording is in when it is not the one the markup around it says: 'en' for a piece in
 * English on a page in another language, the page's language for its wording inside a shared header in the site's
 * language (speakAround), to mark it with (lang={textLang('menu')}); and undefined otherwise, which leaves the
 * attribute out. \`around()\` gives that language instead, for markup outside the components (the theme switch).
 * Called while the component starts, like visitorText().
 */
export function visitorTextLang(around = getContext(AROUND)) {
	const language = getContext(LANGUAGE);
	return (key) => {
		const code = current(language);
		const said = ENGLISH[code]?.includes(key) ? 'en' : code;
		const declared = around?.();
		return said === (declared ? String(declared).toLowerCase() : code) ? undefined : said;
	};
}

/**
 * The address of Home for the page a component is on, as a function to call wherever it is used, so it follows the
 * visitor from page to page: Home in the page's language when it has a version in it, and the default Home otherwise.
 * Called while the component starts, like visitorText(); the address goes through resolve() from $app/paths.
 */
export function visitorHome() {
	const language = getContext(LANGUAGE);
	return () => {
		const code = String(language?.() ?? SITE).toLowerCase();
		return Object.hasOwn(HOME, code) ? HOME[code] : '/';
	};
}

/**
 * The address of the search page for the page a component is on (structured-data.ts searchPageRoutes), as a function to
 * call wherever it is used, so it follows the visitor from page to page: the search page in the page's language when
 * the site has one, else the first page in site order that shows a search reading the words in its address, or null
 * while there is none. Called while the component starts, like visitorText(); the address goes through resolve()
 * from $app/paths.
 */
export function visitorSearch() {
	const language = getContext(LANGUAGE);
	return () => {
		const code = String(language?.() ?? SITE).toLowerCase();
		return Object.hasOwn(SEARCH_IN, code) ? SEARCH_IN[code] : SEARCH;
	};
}

/**
 * The language the page's wording is in, by lower-case code, as a function to call wherever it is used. Called while
 * the component starts, like visitorText().
 */
export function visitorLanguage() {
	const language = getContext(LANGUAGE);
	return () => current(language);
}

/**
 * The site's layout: \`show(section)\` is called by the not-found page with the language section the missing address is
 * in, to show the page around it in that section's language, and with null once the page has gone.
 */
export function hearMissing(show) {
	setContext(MISSING, show);
}

/**
 * The not-found page: a function that tells the site's layout which language section the missing address is in (or
 * null). Called while the component starts, like visitorText(); does nothing outside the layout.
 */
export function tellMissing() {
	const show = getContext(MISSING);
	return (section) => show?.(section);
}

/** An address segment as the page's route names it: decoded, or as it is when it is not valid percent-encoding. */
function segment(part) {
	try {
		return decodeURIComponent(part);
	} catch {
		return part;
	}
}

/**
 * The language section (from SECTIONS) a missing address is in, or null: the deepest whose address, as \`resolve\`
 * gives it under the site's root, starts the path whole segment by whole segment. \`/ar-news/x\` is not under \`/ar\`.
 */
export function missingSection(pathname, resolve) {
	// Only the slashes at either end are dropped (and a leading "." of an address relative to the page): an empty
	// segment inside the path (\`/ar//eg/\`) is part of the address, as the host has it.
	const parts = (path) => String(path).replace(/^[.]?[/]+|[/]+$/g, '').split('/').map(segment);
	const path = parts(pathname);
	for (const section of SECTIONS) {
		const prefix = parts(resolve(section.route));
		if (prefix.length <= path.length && prefix.every((part, i) => part === path[i])) return section;
	}
	return null;
}

/** The language whose wording the page uses: its own, or the site's when the site has none in it. */
function current(language) {
	const code = String(language?.() ?? SITE).toLowerCase();
	return Object.hasOwn(TEXT, code) ? code : SITE;
}

/** Wording with each {name} in it replaced by that value. What goes in is never read for names itself. */
export function fill(text, values) {
	return text.replace(/\\{(\\w+)\\}/g, (whole, name) => (Object.hasOwn(values, name) ? String(values[name]) : whole));
}

/**
 * Wording filled in as fill() does, in pieces: its own words, and each value with the name it filled, so markup can
 * set a value apart (in a <bdi>, to keep its own direction).
 */
export function fillParts(text, values) {
	const parts = [];
	let at = 0;
	for (const match of text.matchAll(/\\{(\\w+)\\}/g)) {
		if (!Object.hasOwn(values, match[1])) continue;
		if (match.index > at) parts.push({ text: text.slice(at, match.index) });
		parts.push({ text: String(values[match[1]]), name: match[1] });
		at = match.index + match[0].length;
	}
	if (at < text.length) parts.push({ text: text.slice(at) });
	return parts;
}
`;
}

/**
 * The versions a page's alternate-language links name, in its head and in the sitemap alike: the published versions
 * that search engines may list, each naming the same set (itself among them), then `x-default` naming the version in
 * the site's language when that one is among them. A version hidden from search engines, a copy of another address,
 * or one under a path robots.txt closes to every crawler is named by none, and a page that is one lists none, so a set left with one version has no links, and a set whose
 * listed versions clash on language has none either.
 */
export function pageAlternates(state: ProjectState, page: PageDoc): Array<{ language: string; route: string; pageId: string }> {
  const searchable = (id: string) => {
    const meta = pageMetadata(state, id);
    // A version under a path robots.txt closes is one no crawler may fetch, so no other version points crawlers to it.
    return !!meta && !meta.noindex && !siteNoindex(state.site) && (!meta.url || sameAddress(meta.canonical, meta.url)) && !routeClosed(state, meta.route);
  };
  if (!searchable(page.id)) return [];
  const members = distinctVersions(publishedVersions(state, page).filter((m) => searchable(m.pageId)));
  const fallback = members.find((m) => languageKey(m.language) === languageKey(siteLanguage(state.site)));
  return fallback ? [...members, { ...fallback, language: 'x-default' }] : members;
}

/** One version, in one language, of a collection's index or of an entry's page. */
export interface CollectionVersion {
  language: string;
  route: string;
  /** What it is a version of: `collection:<id>` for a collection's index, `entry:<id>` for an entry's page. */
  key: string;
}

/**
 * The published versions of each linked collection's index and of each linked entry's page, by the key of each version
 * (CollectionVersion): every version of its set, itself among them, in the order of the collections' IDs. A collection
 * without an index, a draft entry and an entry without a page of its own are none, and a set left without two versions
 * that can name each other (as for pages, no two in one language) has none.
 */
export function collectionVersions(state: ProjectState): Record<string, CollectionVersion[]> {
  // Most sites link none: nothing to work out, and an index is looked for only where a collection is linked.
  const collections = Object.values(state.collections ?? {});
  const linkedCollections = collections.some((c) => !!c?.settings && !!translationGroup(c.settings));
  const linkedEntries = collections.some((c) => Object.values(c?.entries ?? {}).some((e) => !!e && typeof e === 'object' && !!translationGroup(e)));
  if (!linkedCollections && !linkedEntries) return {};
  const sets = new Map<string, CollectionVersion[]>();
  const add = (set: string, v: CollectionVersion) => sets.set(set, [...(sets.get(set) ?? []), v]);
  if (linkedCollections) {
    const indexes = collectionIndexRoutes(state);
    for (const id of Object.keys(state.collections).sort()) {
      const settings = state.collections[id]?.settings;
      const group = settings && translationGroup(settings);
      if (group && Object.hasOwn(indexes, id)) add(`collection\n${group}`, { language: collectionLanguage(state, settings), route: indexes[id], key: `collection:${id}` });
    }
  }
  if (linkedEntries)
    for (const { collection, entry, route } of siteEntries(state)) {
      const group = translationGroup(entry);
      if (group && !isDraftEntry(entry)) add(`entry\n${group}`, { language: collectionLanguage(state, collection.settings), route, key: `entry:${entry.id}` });
    }
  const out: Record<string, CollectionVersion[]> = {};
  for (const members of sets.values()) {
    const versions = distinctVersions(members);
    for (const m of versions) out[m.key] = versions;
  }
  return out;
}

/** collectionVersions as a file depends on it: on the sets alone, not on every entry that goes into them. */
export const collectionVersionsOf = (state: ProjectState): Record<string, CollectionVersion[]> => derived(state, 'collectionVersions', collectionVersions);

/**
 * The versions a collection's index (`collection:<id>`) or an entry's page (`entry:<id>`) names in its alternate-language
 * links, in its head and in the sitemap alike, as pageAlternates has them for a page: the versions search engines may
 * list, then `x-default` naming the one in the site's language when that one is among them.
 */
export function collectionAlternates(state: ProjectState, key: string): CollectionVersion[] {
  const [kind, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
  // One that is linked to nothing names nothing: the site's versions are not worked out for it.
  const found = kind === 'entry' ? findEntry(state, id) : undefined;
  const linked = kind === 'entry' ? !!found && !!translationGroup(found.entry) : Object.hasOwn(state.collections ?? {}, id) && !!translationGroup(state.collections[id].settings);
  if (!linked) return [];
  const versions = collectionVersionsOf(state);
  const all = Object.hasOwn(versions, key) ? versions[key] : undefined;
  if (!all) return [];
  const searchable = (v: CollectionVersion) => {
    if (v.key.startsWith('collection:')) return !routeClosed(state, v.route);
    const entryId = v.key.slice('entry:'.length);
    const at = v.key === key ? found : findEntry(state, entryId);
    const meta = at && entryMetadata(state, at.collection.settings.id, entryId, v.route);
    return !!meta && !meta.noindex && (!meta.url || sameAddress(meta.canonical, meta.url)) && !routeClosed(state, meta.route);
  };
  if (!searchable(all.find((v) => v.key === key)!)) return [];
  const members = distinctVersions(all.filter(searchable));
  const fallback = members.find((m) => languageKey(m.language) === languageKey(siteLanguage(state.site)));
  return fallback ? [...members, { ...fallback, language: 'x-default' }] : members;
}

/** A collection's index's or an entry's alternate-language links, as its head names them while the site has a public URL. */
export function collectionAlternateTags(state: ProjectState, key: string): string[] {
  const base = publicUrl(state.site);
  return base ? collectionAlternates(state, key).map((alt) => `\t<link rel="alternate" hreflang=${js(alt.language)} href={${js(base + routeUrl(alt.route))}} />`) : [];
}

export type { LiveRedirect } from '@shared/redirects';

/**
 * Old addresses kept working, each followed to the page, entry or archive page it sends visitors to, in the order they
 * were kept (see shared/redirects.ts). One that a page or an entry uses now, that is not a valid route, whose page or
 * entry is gone, or that leads to itself, into a loop or nowhere, is left out: a page or entry always wins its route.
 */
export function liveRedirects(state: ProjectState): LiveRedirect[] {
  return resolveRedirects(state).live;
}

// ---------------------------------------------------------------------------
// Collection entries
// ---------------------------------------------------------------------------

export { isDraftEntry, siteEntries, type SiteEntry } from '@shared/collections';

/** The route file of an entry's page. */
export function entryFile(route: string): string {
  return `src/routes/${routeDir(route)}/+page.svelte`;
}

/**
 * An entry's page: its collection's layout template read for the entry (see ./entry-template), inside the site's
 * own header and footer. Its head carries what a page's does, and says it is a dated article. Only what the entry,
 * its collection (with its template), the entries listed beside it and the site settings say is read, so a change to
 * one post makes its page again, and a change to the template makes every entry's.
 */
export function generateEntry(state: ProjectState, collectionId: string, entryId: string, opts: GenerateOptions = {}): string {
  const collection = state.collections[collectionId];
  const entry = collection.entries[entryId];
  // Only an entry the site has a page for is written (see siteEntries), so it has an address.
  const route = entryRoute(collection, entry)!;
  const file = entryFile(route);
  const here = { collectionId, entryId };
  const neighbours = entryNeighbours(state, collectionId, entryId);
  const { tree, loops } = prepareLoops(state, materializeTemplate(state, collection, entry, neighbours), { state, entry: here });
  const ctx: EmitCtx = {
    state,
    file,
    imports: new Map(),
    instrument: !!opts.instrument,
    def: null,
    tree,
    loops,
    ctxExpr: `template:${collectionId}`,
    items: [],
    rctx: { state, entry: { collectionId, entryId } },
    indent: 0,
    locals: new Map(),
    articleBody: articleBodyIds(collection),
    entryNav: entryNavIds(collection, neighbours),
    // The layout's sections that come in as the site's motion style says (#3506).
    siteAppear: siteEntrances(state, { kind: 'template', id: collectionId })
  };
  if (!opts.instrument && webMcpOn(state.site)) ctx.toolNames = pageToolNames(state, tree, shellTools(state).names);
  // The first section is usually what fills the first screen; its images load eagerly (see eagerSection).
  const eager = eagerSection(ctx, tree.rootIds);
  const markup = tree.rootIds
    .map((id) => {
      ctx.firstSection = id === eager.id;
      return emitNode(ctx, id);
    })
    .filter(Boolean)
    .join('\n');
  ctx.firstSection = false;
  // What the entry says about itself to search engines and link previews: its own search settings, else its title,
  // excerpt and featured image, as the SEO audit reads them.
  // Open Graph names every published language of the entry; search engines are led to the versions they may list.
  const versions = translationGroup(entry) ? (collectionVersionsOf(state)[`entry:${entryId}`] ?? []) : [];
  const head = seoHead(state, entryMetadata(state, collectionId, entryId, route)!, { article: true, alternates: versions.map((v) => v.language) });
  head.push(...collectionAlternateTags(state, `entry:${entryId}`));
  const hero = heroPreload(eager.hero);
  if (hero) head.splice(1, 0, hero);
  // The same connected graph as a page's: who publishes the site, the website, this entry and its trail from Home.
  const graph = graphScript(state, { kind: 'entry', collectionId, entryId });
  if (graph) head.push(`\t{@html ${js(graph)}}`);
  if (hasMarkdownMirror(state, { kind: 'entry', collectionId, entryId })) head.push(MARKDOWN_ALTERNATE);
  const ownFeed = collectionFeedTag(state, collectionId);
  if (ownFeed) head.push(ownFeed);
  const crumbs = breadcrumbContext(state, tree, (s) => documentTrail(s, { kind: 'entry', collectionId, entryId }));
  const imports = [renderImports(ctx.imports), hero ? HERO_ASSET_IMPORT : '', crumbs?.imports ?? ''].filter(Boolean).join('\n');
  const script = [imports, crumbs?.script ?? '', editingState(ctx).trimEnd()].filter(Boolean).join('\n\n');
  // An entry's text, whatever it holds, gets the article's rules.
  const article = toRichText(entry.body).length > 0;
  return (
    HEADER_NOTE(`siteorigin/collections/${collection.settings.id}/entries/${entry.id}.json`) +
    (script ? `<script>\n${script}\n</script>\n\n` : '') +
    `<svelte:head>\n${head.join('\n')}\n</svelte:head>\n\n${opts.instrument ? hotBoundary(markup, tree.rootIds.length) : markup}\n` +
    (article ? `\n${ARTICLE_STYLE}` : '')
  );
}

/**
 * The link a collection's pages (its entries' and its archives') name its own feed with in their `<head>`, beside the
 * site's in the shared layout, or '' when it has none.
 */
export function collectionFeedTag(state: ProjectState, collectionId: string): string {
  const feed = collectionFeedLink(state, collectionId);
  return feed ? `\t<link rel="alternate" type="application/rss+xml" title={${js(feed.title)}} href={${js(feed.url)}} />` : '';
}

/**
 * A collection's archive layout (`archiveTemplate`) as one archive page shows it: its sections written as a page's are,
 * the loops over the page's entries (`{ $archive: true }`) repeating once for each entry it lists, in order. Its
 * imports and script go in the page's script; its markup in place of the ready-made cards.
 */
export function emitArchiveLayout(state: ProjectState, collectionId: string, entryIds: readonly string[], file: string, opts: GenerateOptions = {}, browse?: { matches: string }): { imports: string[]; script: string; markup: string } {
  const layout = state.collections[collectionId]?.settings.archiveTemplate;
  const rctx: ResolveContext = { state, archive: { collectionId, entryIds } };
  const { tree, loops } = prepareLoops(state, layout && typeof layout === 'object' ? layout : { rootIds: [], nodes: {} }, rctx);
  const ctx: EmitCtx = {
    state,
    file,
    imports: new Map(),
    instrument: !!opts.instrument,
    def: null,
    tree,
    loops,
    ctxExpr: `archive:${collectionId}`,
    items: [],
    rctx,
    indent: 0,
    locals: new Map(),
    // The layout's sections that come in as the site's motion style says (#3506).
    siteAppear: siteEntrances(state, { kind: 'archive', id: collectionId }),
    // While visitors browse the index, its loops over the page's entries show the ones that match (see generateArchive).
    ...(browse ? { archiveBrowse: { matches: browse.matches, slots: new Map(archiveLoopIds(layout).map((id, i) => [id, i])) } } : {})
  };
  // Its forms are named as a page's are, around the shell's (see generatePage).
  if (!opts.instrument && webMcpOn(state.site)) ctx.toolNames = pageToolNames(state, tree, shellTools(state).names);
  const roots = Array.isArray(tree.rootIds) ? tree.rootIds : [];
  const markup = roots
    .map((id, i) => {
      ctx.firstSection = i === 0;
      return emitNode(ctx, id);
    })
    .filter(Boolean)
    .join('\n');
  const imports = renderImports(ctx.imports);
  return { imports: imports ? imports.split('\n') : [], script: editingState(ctx).trimEnd(), markup: opts.instrument ? hotBoundary(markup, roots.length) : markup };
}

/** The rich texts of a collection's layout that show an entry's own text (`{ $entry: 'body' }`), by node ID. */
function articleBodyIds(collection: { settings: { template?: unknown } }): Set<string> {
  const nodes = (collection.settings.template as { nodes?: Record<string, GraphNode> } | undefined)?.nodes;
  const ids = new Set<string>();
  for (const n of Object.values(nodes && typeof nodes === 'object' ? nodes : {}))
    if (n && n.kind === 'text' && n.rich && isBinding(n.text) && (n.text as { $entry?: unknown }).$entry === 'body') ids.add(n.id);
  return ids;
}

/**
 * The nodes of a collection's layout that take ENTRY_NAV_CLASS on one entry's page, by node ID: links and cards to the
 * previous or next entry (`{ $entry: 'prevEntry' }`, `{ $entry: 'nextEntry' }`), wherever the author put them, and an
 * element named for them (`ariaLabel: { $entry: 'entryNavLabel' }`) while everything in it is one of those. A card
 * takes it only while it is a link (an entry beside this one, and no action other than following it): otherwise it is
 * a plain container whose content prints. A note or link of the author's own inside the named element keeps it, and
 * only the entry links in it take the class.
 */
function entryNavIds(collection: { settings: { template?: unknown } }, neighbours: EntryNeighbours): Set<string> {
  const raw = (collection.settings.template as { nodes?: Record<string, GraphNode> } | undefined)?.nodes;
  const nodes = raw && typeof raw === 'object' ? raw : {};
  const ids = new Set<string>();
  const bound = (v: unknown, fields: readonly string[]) => isEntryBinding(v) && fields.includes(v.$entry);
  // A card is a link only while the entry it names exists and no other action is set.
  const linked = (n: GraphNode) => n.kind === 'link' || (n.kind === 'element' && (n.action === undefined || n.action === 'link') && !!neighbours[(n.link as { $entry: string }).$entry === 'prevEntry' ? 'prev' : 'next']);
  for (const n of Object.values(nodes)) if ((n?.kind === 'link' || n?.kind === 'element') && bound(n.link, ['prevEntry', 'nextEntry']) && linked(n)) ids.add(n.id);
  // Only entry links, directly or in elements of nothing else (a layout's row); `seen` stops a malformed cycle.
  const only = (id: string, seen: Set<string>): boolean => {
    if (ids.has(id)) return true;
    const n = Object.hasOwn(nodes, id) ? nodes[id] : undefined;
    if (n?.kind !== 'element' || seen.has(id) || !Array.isArray(n.children) || !n.children.length) return false;
    seen.add(id);
    return n.children.every((c) => only(c, seen));
  };
  for (const n of Object.values(nodes)) if (n?.kind === 'element' && bound(n.ariaLabel, ['entryNavLabel']) && only(n.id, new Set())) ids.add(n.id);
  return ids;
}

/**
 * How an entry's text reads: its lines kept to a comfortable measure, about 72 characters (its pictures keep the
 * column's width), its section headings with room above them and close to what they introduce, and its pictures with
 * a caption. The rules reach the entry's own text alone (ARTICLE_BODY_CLASS), not a text section of its layout.
 */
export const ARTICLE_RULES = `	:global(.so-rich.so-article-body > :is(p, h2, h3, h4, blockquote, ul, ol)) {
		max-inline-size: 56ch;
	}
	:global(.so-rich.so-article-body > :is(h3, h4)) {
		margin-top: var(--so-space-lg, 1.5rem);
	}
	:global(.so-rich.so-article-body > :is(h2, h3, h4) + *) {
		margin-top: var(--so-space-xs, 0.5rem);
	}
	:global(.so-rich.so-article-body h2) {
		margin-top: var(--so-space-xl, 2rem);
		font-family: var(--so-text-h2-family, inherit);
		font-size: var(--so-text-h2-size, 2rem);
		line-height: var(--so-text-h2-line-height, 1.2);
		font-weight: var(--so-text-h2-weight, 600);
		letter-spacing: var(--so-text-h2-tracking, normal);
	}
	:global(.so-article-body .so-rich__figure) {
		margin-block: var(--so-space-xl, 2rem);
	}
	:global(.so-article-body .so-rich__figure img) {
		display: block;
		width: 100%;
		height: auto;
		border-radius: var(--so-radius-md, 0);
	}
	:global(.so-article-body .so-rich__figure figcaption) {
		margin-top: var(--so-space-xs, 0.5rem);
		font-family: var(--so-text-small-family, inherit);
		font-size: var(--so-text-small-size, 0.875rem);
		line-height: var(--so-text-small-line-height, 1.5);
		max-inline-size: 56ch;
		color: var(--so-color-muted, inherit);
	}
	:global(.so-article-body :is(code, pre)) {
		font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
		font-size: 0.9em;
	}
	:global(.so-article-body :not(pre) > code) {
		padding: 0.1em 0.3em;
		border-radius: var(--so-radius-sm, 0.25rem);
		background: color-mix(in srgb, currentColor 8%, transparent);
	}
	:global(.so-article-body .so-rich__code) {
		margin-block: var(--so-space-md, 1rem);
		padding: var(--so-space-sm, 0.75rem) var(--so-space-md, 1rem);
		overflow-x: auto;
		white-space: pre;
		tab-size: 4;
		line-height: 1.5;
		border-radius: var(--so-radius-md, 0.375rem);
		background: color-mix(in srgb, currentColor 6%, transparent);
	}
	:global(.so-article-body .so-rich__table) {
		margin-block: var(--so-space-md, 1rem);
		max-inline-size: 100%;
		overflow-x: auto;
		/* The box takes its column's width and never asks for its table's: a table of whole words wider than the column
		   scrolls here, and can't widen a row or grid the entry's text sits in. Where the text sizes to its content (a
		   stack that doesn't grow, a fit-content box), the box asks for 16rem, narrower than any phone's column. */
		contain: inline-size;
		contain-intrinsic-inline-size: 16rem;
	}
	:global(.so-article-body .so-rich__table table) {
		border-collapse: collapse;
		min-inline-size: min(100%, 32rem);
	}
	:global(.so-article-body .so-rich__table :is(th, td)) {
		padding: 0.5em 0.75em;
		text-align: start;
		vertical-align: top;
		overflow-wrap: break-word;
		border-bottom: 1px solid color-mix(in srgb, currentColor 18%, transparent);
	}
	:global(.so-article-body .so-rich__table th) {
		font-weight: 600;
		border-bottom-width: 2px;
	}
	:global(.so-article-body hr) {
		margin-block: var(--so-space-xl, 2rem);
		border: 0;
		border-top: 1px solid color-mix(in srgb, currentColor 20%, transparent);
	}
`;
const ARTICLE_STYLE = `<style>
${ARTICLE_RULES}</style>
`;

/**
 * The site as visitors get it: every draft page and draft entry left out, with the old addresses that lead to one.
 * The old addresses are worked out as the website has them: an old address kept at a draft page's address keeps
 * sending visitors on until the draft is published (#1363), and one leading there goes on through it. Links to a draft
 * resolve as links to a missing page. A site without drafts is returned as it is.
 */
export function publishedState(state: ProjectState): ProjectState {
  const drafts = new Set(Object.values(state.pages).filter((p) => isDraftPage(state, p)).map((p) => p.id));
  // A damaged entry is never published either.
  const unpublished = (e: EntryDoc | undefined) => !e || typeof e !== 'object' || isDraftEntry(e);
  const entriesOf = (c: Collection | undefined) => (c?.entries && typeof c.entries === 'object' ? c.entries : {});
  const draftEntries = Object.values(state.collections ?? {}).some((c) => Object.values(entriesOf(c)).some(unpublished));
  // A language's own header or footer that only drafts show (shared/shell-languages.ts) is left out with them.
  const shell = liveShell(state, state.site.pageOrder.flatMap((id) => (Object.hasOwn(state.pages, id) && !drafts.has(id) ? [state.pages[id]] : [])));
  if (!drafts.size && !draftEntries && !shell) return state;
  // Each followed to where it ends, so one leading to a draft through other old addresses is left out with it, and kept
  // as leading straight there: what is left of a chain still arrives.
  // One that sends visitors on with a query or a section keeps them, so it names the address rather than what is there.
  const redirects = resolveRedirects(state, 'website').live.flatMap((r): SiteRedirect[] => {
    if (r.page ? drafts.has(r.page.id) : r.entry && unpublished(r.entry.entry)) return [];
    const temporary = r.temporary ? { temporary: true as const } : {};
    if (!r.query && !r.hash && r.page) return [{ from: r.from, pageId: r.page.id, ...temporary }];
    if (!r.query && !r.hash && r.entry) return [{ from: r.from, entryId: r.entry.entry.id, ...temporary }];
    return [{ from: r.from, to: r.to + r.query + r.hash, ...temporary, ...(r.rule.archiveOf !== undefined ? { archiveOf: r.rule.archiveOf } : {}) }];
  });
  const site = { ...state.site, pageOrder: state.site.pageOrder.filter((id) => !drafts.has(id)), ...(shell ? { shell } : {}) };
  if (redirects.length) site.redirects = redirects;
  else delete site.redirects;
  const collections = !draftEntries
    ? state.collections
    : Object.fromEntries(
        Object.entries(state.collections).map(([id, c]) => {
          const entries = Object.fromEntries(Object.entries(entriesOf(c)).filter(([, e]) => !unpublished(e)));
          const order = c?.settings?.entryOrder;
          const settings = Array.isArray(order) ? { ...c.settings, entryOrder: order.filter((e): e is string => typeof e === 'string' && Object.hasOwn(entries, e)) } : c?.settings;
          return [id, { ...c, settings, entries }];
        })
      );
  // Its redirects are every one the site keeps, worked out already: those an export delivered for a page that left them
  // among them (see shared/published). Worked out again from the record without the drafts, an address the author sent
  // to a draft would go back to the page it was exported for.
  const { published: _published, ...rest } = state;
  void _published;
  return { ...rest, site, collections, pages: Object.fromEntries(Object.entries(state.pages).filter(([id]) => !drafts.has(id))) };
}

/**
 * Managed components that only drafts place, directly or inside another component. The published site never imports
 * them, so what their files name (a default image, say) is nothing visitors are shown. A site without drafts has none.
 */
export function draftOnlyComponents(state: ProjectState): ComponentDefinition[] {
  const live = publishedState(state);
  if (live === state) return [];
  const placed = (s: ProjectState) => {
    const seen = new Set<string>();
    const walk = (tree: NodeTree) => {
      for (const n of Object.values(tree.nodes)) {
        if (n.kind !== 'instance' || seen.has(n.definitionId)) continue;
        seen.add(n.definitionId);
        const def = s.components[n.definitionId];
        if (def?.kind === 'managed' && def.tree) walk(def.tree);
      }
    };
    for (const id of s.site.pageOrder) if (s.pages[id]) walk(s.pages[id]);
    walk(s.site.shell.header);
    walk(s.site.shell.footer);
    // The storefront's templates are pages of the website too (#3219).
    for (const kind of TEMPLATE_KINDS) {
      const def = isShopifyConnection(s.site.shopify) ? customTemplate(s, kind) : null;
      if (def) seen.add(def.id), walk(def.tree!);
    }
    // A collection's layout is part of the site while it has an entry the site shows.
    for (const c of Object.values(s.collections ?? {})) if (c?.settings?.template?.nodes && Object.keys(c.entries ?? {}).length) walk(c.settings.template);
    for (const c of Object.values(s.collections ?? {})) if (c?.settings?.archiveTemplate?.nodes) walk(c.settings.archiveTemplate);
    return seen;
  };
  const published = placed(live);
  return [...placed(state)].filter((id) => !published.has(id)).map((id) => state.components[id]).filter((d) => d?.kind === 'managed');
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
const redirectSaid = (r: Pick<LiveRedirect, 'query' | 'hash' | 'temporary'>) => (r.temporary || r.query || r.hash ? `${r.temporary ? 302 : 301}${r.query}${r.hash}:` : '');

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

/**
 * The site's robots.txt, from its crawler policy (shared/crawler-policy.ts): the crawlers it keeps out and the paths
 * the author closed. Hidden pages are never disallowed here: they carry a noindex meta tag and are left out of the
 * sitemap, and disallowing them would stop crawlers from ever reading that tag. Drafts are not pages of the website at all.
 */
export function generateRobots(state: ProjectState): string {
  const robots = siteRobotsTxt(state.site);
  // The storefront's addresses are the store's, so its own sitemap lists them (./storefront).
  return listsStorefront(state) ? `${robots.trimEnd()}\nSitemap: ${publicUrl(state.site)}/${STOREFRONT_SITEMAP}\n` : robots;
}

export function generateSitemap(state: ProjectState): string | null {
  const base = publicUrl(state.site);
  // A site hidden from search engines as a whole has no sitemap: it would list nothing.
  if (!base || siteNoindex(state.site)) return null;
  // The pages and entries the sitemap lists by the shared visibility rule: published, not hidden from search engines,
  // and their own canonical address. Pages come first in site order, then entries. Each says the day it last changed when that is known: its
  // revision date, or else the day it was published (an entry's).
  const listed = createSeoResolver(state)
    .published()
    .filter((meta): meta is EffectiveSeo & { url: string } => meta.visibility.sitemap && !!meta.url);
  const alternates = sitemapAlternates(state, listed);
  // A linked entry's and a linked collection's index's, as their heads name them.
  const fullLinks = (key: string) => collectionAlternates(state, key).map((a) => ({ language: a.language, url: base + routeUrl(a.route) }));
  const entryLinks = (entryId: string) => fullLinks(`entry:${entryId}`);
  let linked = alternates.size > 0;
  const urls: string[] = [];
  for (const meta of listed) {
    const changed = meta.modified ?? meta.published;
    const links = (meta.subject.kind === 'page' ? alternates.get(meta.subject.pageId) : meta.subject.kind === 'entry' ? entryLinks(meta.subject.entryId) : undefined) || [];
    if (links.length) linked = true;
    const inner = [`<loc>${escapeHtmlAttr(meta.url)}</loc>`, changed ? `<lastmod>${changed}</lastmod>` : '', ...links.map((l) => `\n\t\t<xhtml:link rel="alternate" hreflang="${escapeHtmlAttr(l.language)}" href="${escapeHtmlAttr(l.url)}"/>`)];
    urls.push(`\t<url>${inner.join('')}${links.length ? '\n\t' : ''}</url>`);
  }
  // Then each collection's index and category archives, every page of each.
  for (const archive of siteArchives(state)) {
    if (archiveNoindex(state, archive) || routeClosed(state, archive.route)) continue;
    const { route } = archive;
    const links = !archive.term && archive.page === 1 ? fullLinks(`collection:${archive.collectionId}`) : [];
    if (links.length) linked = true;
    const inner = links.map((l) => `\n\t\t<xhtml:link rel="alternate" hreflang="${escapeHtmlAttr(l.language)}" href="${escapeHtmlAttr(l.url)}"/>`).join('');
    urls.push(`\t<url><loc>${escapeHtmlAttr(base + routeUrl(route))}</loc>${inner}${links.length ? '\n\t' : ''}</url>`);
  }
  const xhtml = linked ? ' xmlns:xhtml="http://www.w3.org/1999/xhtml"' : '';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${xhtml}>\n${urls.join('\n')}\n</urlset>\n`;
}

/**
 * The alternate-language links each listed page carries in the sitemap, by page ID: the ones its head carries
 * (see pageAlternates), at their full addresses, so the two never disagree. Every listed version of a set names the
 * same links, so they are worked out once per set.
 */
function sitemapAlternates(state: ProjectState, listed: Array<EffectiveSeo & { url: string }>): Map<string, Array<{ language: string; url: string }>> {
  const base = publicUrl(state.site);
  const out = new Map<string, Array<{ language: string; url: string }>>();
  if (!base) return out;
  const sets = new Map<string, Array<{ language: string; url: string }>>();
  for (const meta of listed) {
    if (meta.subject.kind !== 'page') continue;
    const page = state.pages[meta.subject.pageId];
    const group = translationGroup(page);
    if (!group) continue;
    if (!sets.has(group)) sets.set(group, pageAlternates(state, page).map((a) => ({ language: a.language, url: base + routeUrl(a.route) })));
    const links = sets.get(group)!;
    if (links.length) out.set(meta.subject.pageId, links);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Not-found page
// ---------------------------------------------------------------------------

/** Where the not-found page sends section links, worked out once per state in a cached run (see notFoundSectionRoutes). */
const notFoundSections = (state: ProjectState) => derived(state, 'notFoundSections', notFoundSectionRoutes);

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
  const marked = (link: NotFoundRecoveryLink, lang: string, dir: TextDirection): NotFoundRecoveryLink => (languageKey(lang) === key ? link : { ...link, lang, dir });
  // The collections' indexes are worked out only for a link to one: listing them walks every archive.
  let indexes: Record<string, string> | undefined;
  const links: NotFoundRecovery['links'] = [];
  for (const { label, link } of notFoundLinks(state.site)) {
    if (link.type === 'collection') {
      indexes ??= collectionIndexRoutes(state);
      if (Object.hasOwn(indexes, link.target)) links.push(marked({ label, route: indexes[link.target] }, siteLanguage(state.site), siteDirection(state.site)));
      continue;
    }
    const page = Object.hasOwn(state.pages, link.target) ? state.pages[link.target] : undefined;
    if (!page || typeof page.route !== 'string' || isDraftPage(state, page)) continue;
    const version = translationVersions(state, page).find((v) => v.pageId !== page.id && languageKey(v.language) === key);
    const there = version ? state.pages[version.pageId] : undefined;
    const title = there && label === notFoundLinkLabel(page.title) ? notFoundLinkLabel(there.title) : '';
    if (version && title) links.push({ label: title, route: version.route });
    else links.push(marked({ label, route: version ? version.route : page.route }, pageLanguage(state.site, page), pageDirection(state.site, page)));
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
    const keys = (Object.keys(NOT_FOUND_PIECES) as Array<keyof typeof NOT_FOUND_PIECES>).filter((part) => marked[part]).map((part) => NOT_FOUND_PIECES[part]);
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
  const sectionNames = localizedSiteNames(state.site, [...languagesByRoute(state).map(([, language]) => language), ...languageSections(state).map((s) => s.language)].map(visitorTextLanguage));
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
		text-transform: var(--so-text-h1-transform, none);
	}
	.so-not-found__message {
		margin-block-end: var(--so-space-sm, 0.5rem);
		font-family: var(--so-text-lead-family, inherit);
		font-size: var(--so-text-lead-size, 1.25rem);
		line-height: var(--so-text-lead-line-height, 1.5);
		font-weight: var(--so-text-lead-weight, 400);
		letter-spacing: var(--so-text-lead-tracking, normal);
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
  return `// Generated by SiteOrigin Builder. Runs the site's server hook (${RUNTIME_DIR.slice('src/'.length)}/${SITE_HANDLE_FILE}).
// A project that needs a server hook of its own replaces this file with src/hooks.server.ts and runs the site's
// beside its own:
//
${commentedUsage()}
export { ${SITE_HANDLE} as handle } from './lib/siteorigin/runtime/${SITE_HANDLE_FILE}';
${handleError}`;
}

/**
 * Each old file address kept working, as the server hook looks it up: its decoded path, then where it goes, with what
 * nodeRedirectAnswer adds there: the query asked for unless the redirect names its own, then its section.
 */
function fileRedirects(state: ProjectState): Array<[path: string, answer: [location: string, keepsQuery: boolean, hash: string, status: 301 | 302]]> {
  const mount = siteMount(state.site);
  return liveRedirects(state)
    .filter((r) => isFileAddress(r.from))
    .map((r) => [decodeURI(mount + routeUrl(r.from)), [nodeRedirectLocation(state, r.to) + encodedSuffix(r.query, ''), !isExternalRedirect(r.to) && !r.query, encodedSuffix('', r.hash), r.temporary ? 302 : 301]]);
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

/** Served path of the generated favicon used until a favicon image is chosen. */
export const DEFAULT_FAVICON = 'favicon.svg';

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
const storefrontImage = (state: ProjectState): string | null => {
  const base = publicUrl(state.site);
  const id = state.site.socialImage;
  const asset = typeof id === 'string' && Object.hasOwn(state.assets.assets, id) ? state.assets.assets[id] : undefined;
  return base && asset?.kind === 'image' && asset.file ? `${base}/${asset.file.replace(/^static\//, '')}` : null;
};

/**
 * Read by vite.config.js for production builds: SvelteKit's paths.base, and the adapter the website is built with
 * (`deployTarget`, named only for a Node.js server; shared/deploy-target.ts).
 */
export function generatePathsJson(state: ProjectState): string {
  return JSON.stringify({ base: basePath(state), ...(runsOnNode(state.site) ? { deployTarget: 'node' } : {}), ...storefrontPaths(state) }, null, '\t') + '\n';
}

// ---------------------------------------------------------------------------
// Whole project
// ---------------------------------------------------------------------------

/** Makes a state-dependent file under a cache key, or gives back the copy an earlier run made from the same inputs. */
export type FileMaker = (key: string, make: (state: ProjectState) => string) => string;

/** One file of the library, made only when asked for; null when the site has no such file. */
export type LibraryFile = () => string | null;

/**
 * The library every page reads, under src/lib/siteorigin: the runtime helpers, the styles and a file for every
 * component definition, whether a page places it or not. Each file is made only when its maker is called, so a caller
 * that needs a few of them (a component's isolated preview) makes those alone; addLibrary makes them all, in order.
 */
export function libraryFiles(state: ProjectState, opts: GenerateOptions, file: FileMaker): Map<string, LibraryFile> {
  const files = new Map<string, LibraryFile>();
  const theme = getTheme(state.site.themeId);
  const mode = opts.instrument ? '#dev' : '#clean';
  // Two definitions whose files share a path (IDs a hand edit made alike) are both made, the later one kept, as ever.
  const put = (path: string, make: LibraryFile) => {
    const before = files.get(path);
    files.set(path, before ? () => (before(), make()) : make);
  };
  // What the site says on its own, ahead of every helper and component that imports it.
  put(`${RUNTIME_DIR}/${VISITOR_TEXT_FILE}`, () => file('visitor-text.js', generateVisitorTextJs));
  put(`${RUNTIME_DIR}/Link.svelte`, () => linkSvelte(!!opts.instrument));
  // A site with entrances gets the picture that frames an image settling in; any other, the plain one.
  put(`${RUNTIME_DIR}/Image.svelte`, () => imageSvelte(appearPlumbing(state), parallaxNodes(state).size > 0));
  put(`${RUNTIME_DIR}/Action.svelte`, () => ACTION_SVELTE);
  put(`${RUNTIME_DIR}/Carousel.svelte`, () => CAROUSEL_SVELTE);
  put(`${RUNTIME_DIR}/carousel.js`, () => CAROUSEL_JS);
  put(`${RUNTIME_DIR}/${TODAY_FILE}`, () => TODAY_JS);
  put(`${RUNTIME_DIR}/RichText.svelte`, () => RICHTEXT_SVELTE);
  put(`${RUNTIME_DIR}/${TABLE_FILE}`, () => TABLE_SVELTE);
  if (showsForeignShell(state)) put(`${RUNTIME_DIR}/${SHELL_LANGUAGE_FILE}`, () => SHELL_LANGUAGE_SVELTE);
  put(`${RUNTIME_DIR}/Icon.svelte`, () => iconSvelte());
  put(`${RUNTIME_DIR}/icons.js`, () => file('icons.js', iconsJs));
  put(`${RUNTIME_DIR}/util.js`, () => UTIL_JS);
  // The site's address, for a page's full address where a path won't do (Web3Forms' page after sending).
  put(`${RUNTIME_DIR}/${SITE_ADDRESS_FILE}`, () => file(SITE_ADDRESS_FILE, (s) => siteAddressJs(s.site)));
  put(`${RUNTIME_DIR}/drafts.js`, () => DRAFTS_JS);
  put(`${RUNTIME_DIR}/history-scroll.js`, () => HISTORY_SCROLL_JS);
  // Telling the integrations that ask of each page change, on the published website alone, while one is added.
  if (!opts.instrument && tellsPageChanges(state.site)) put(`${RUNTIME_DIR}/${PAGE_CHANGES_FILE}`, () => PAGE_CHANGES_JS);
  if (crossFadesPages(state, opts)) put(`${RUNTIME_DIR}/${PAGE_TRANSITION_FILE}`, () => PAGE_TRANSITION_JS);
  put(`${RUNTIME_DIR}/search-history.js`, () => SEARCH_HISTORY_JS);
  // Site search and the pages it finds, while a component of the site searches. Written before the components and
  // pages that import them, so a preview never loads a component whose search code is not there yet. Whether the
  // site searches decides only which files exist, so it is asked of the plain state, as for redirects and the favicon.
  // The website asks the SearchSocket service its settings name, if any; the editor's preview always searches the
  // site's own index, since its form practice answers requests that carry what a visitor typed (runtime/bridge.client.js).
  if (usesSiteSearch(state)) {
    put(`${RUNTIME_DIR}/${SEARCH_HELPER_FILE}`, () => (opts.instrument ? SEARCH_JS : file('site-search.js#clean', searchJs)));
    put(`${RUNTIME_DIR}/${SEARCH_INDEX_FILE}`, () => file('search-index.js', generateSearchIndex));
  }
  // Search, filters and sorting on a collection's index, with each browsing collection's index of entries, while one
  // browses (see generator/collection-browse.ts). Written ahead of the archive pages that import them.
  if (usesBrowse(state)) {
    put(`${RUNTIME_DIR}/${BROWSE_HELPER_FILE}`, () => browseJs());
    put(`${RUNTIME_DIR}/${BROWSE_COMPONENT_FILE}`, () => BROWSE_SVELTE);
    const indexes = browsingCollections(state);
    if (indexes.length) put(`${RUNTIME_DIR}/${BROWSE_ADDRESS_FILE}`, () => BROWSE_ADDRESS_JS);
    for (const id of indexes) put(`${RUNTIME_DIR}/${browseIndexFile(id)}`, () => file(`browse:${id}`, (s) => generateBrowseIndex(s, id)));
  }
  // The video player, while a component of the site shows a video; also written ahead of what imports it. Like
  // search, whether the site shows one decides only which files exist, and the files themselves read nothing else.
  if (usesVideo(state)) {
    put(`${RUNTIME_DIR}/${VIDEO_HELPER_FILE}`, () => VIDEO_JS);
    put(`${RUNTIME_DIR}/${VIDEO_PLAYER_FILE}`, () => videoPlayerSvelte(!!opts.instrument));
  }
  // The map and the embedded content frame, each while a component of the site shows one, the same way.
  if (usesMap(state)) {
    put(`${RUNTIME_DIR}/${MAP_HELPER_FILE}`, () => MAP_JS);
    put(`${RUNTIME_DIR}/${MAP_FRAME_FILE}`, () => mapFrameSvelte(!!opts.instrument));
  }
  if (usesEmbed(state)) {
    put(`${RUNTIME_DIR}/${EMBED_HELPER_FILE}`, () => EMBED_JS);
    put(`${RUNTIME_DIR}/${EMBED_FRAME_FILE}`, () => embedFrameSvelte(!!opts.instrument));
  }
  // The Turnstile check of a form, while one of the site's can ask for it. The editor's has no loader.
  if (usesTurnstile(state)) {
    if (!opts.instrument) put(`${RUNTIME_DIR}/${TURNSTILE_HELPER_FILE}`, () => file('turnstile.js', turnstileJs));
    put(`${RUNTIME_DIR}/${TURNSTILE_WIDGET_FILE}`, () => turnstileSvelte(!!opts.instrument));
  }
  // The Shopify Storefront library, as the editor itself runs it, while the site's Shopify connection can be used: a
  // connection a hand edit broke writes none (its diagnostic says so), so nothing can call a store it does not name.
  // A shop component reads it too (a price's format, a description), so the site has it while it has one.
  const shop = usesShop(state);
  if (shop || isShopifyConnection(state.site.shopify)) for (const [name, source] of SHOPIFY_LIBRARY) put(`${SHOPIFY_DIR}/${name}`, () => SHOPIFY_NOTE + source);
  // The connection itself, for the site's own code: the endpoints Site settings > Shopify installs read it (#3218).
  if (isShopifyConnection(state.site.shopify)) {
    const connection = state.site.shopify;
    put(SHOPIFY_STORE_FILE, () => shopifyStoreTs(connection));
  }
  if (shop) {
    const samples = opts.shopSamples ? 'alone' : opts.instrument ? 'page' : false;
    put(`${RUNTIME_DIR}/${SHOP_CONNECTION_FILE}`, () => file(`${SHOP_CONNECTION_FILE}#${samples || 'clean'}`, (s) => shopConnectionJs(s, samples)));
    put(`${RUNTIME_DIR}/${SHOP_ADDRESS_FILE}`, () => shopAddressJs(!!opts.instrument));
    for (const [name, source] of shopRuntime(!!opts.instrument)) put(`${RUNTIME_DIR}/${name}`, () => source);
  }
  // The buyer's cart, its drawer and what they show, with the library (see generator/shopify-cart.ts); the layout that
  // makes the cart, and the /cart/ page, are written after them.
  if (sellsOnline(state)) {
    put(`${RUNTIME_DIR}/${SHOPIFY_CART_FILE}`, () => SHOPIFY_CART_JS);
    put(`${RUNTIME_DIR}/${CART_CONTENTS_FILE}`, () => cartContentsSvelte());
    put(`${RUNTIME_DIR}/${CART_DRAWER_FILE}`, () => cartDrawerSvelte());
    put(`${RUNTIME_DIR}/${SHOPIFY_MARKET_FILE}`, () => SHOPIFY_MARKET_JS);
    put(`${RUNTIME_DIR}/${MARKET_SELECTOR_FILE}`, () => marketSelectorSvelte());
  }
  // The entrance observer, while a page of the site can show an entrance (see generator/appear.ts); the layout that
  // starts it is written after it. Like search, asked of the plain state: it decides only whether the file exists.
  if (appearPlumbing(state)) put(`${RUNTIME_DIR}/${APPEAR_FILE}`, () => appearJs(!!opts.instrument));
  // The motion helpers, while some code component imports them, written ahead of the components that do. Like the
  // video player, asked of the plain state: whether some code names the module decides only whether the file exists.
  if (usesMotion(state)) put(`${RUNTIME_DIR}/${MOTION_FILE}`, () => motionJs(!!opts.instrument));
  // The visitor's Light/Dark switch, while the site's palettes have one; the layout that starts it is written after it.
  if (usesThemeToggle(state)) put(`${RUNTIME_DIR}/${THEME_TOGGLE_FILE}`, () => themeToggleJs(themeStorageKey(state), !!opts.instrument));
  put(`${RUNTIME_DIR}/not-found.js`, () => NOT_FOUND_JS);
  put(`${STYLES_DIR}/tokens.css`, () => file('tokens.css', generateTokensCss));
  put(`${FONTS_DIR}/NOTICE.txt`, () => file('fonts/NOTICE.txt', (s) => generateFontNotice(s) ?? '') || null);
  put(`${STYLES_DIR}/theme.css`, () => theme.baseCss);
  put(`${STYLES_DIR}/components.css`, () => file('components.css', generateComponentsCss));
  put(`${STYLES_DIR}/site.css`, () => file('site.css', generateSiteCss));
  // The author's own stylesheet, after every other (empty while there is none, so adding one changes no imports).
  put(`${STYLES_DIR}/${GLOBAL_CSS_FILE}`, () => file(GLOBAL_CSS_FILE, generateGlobalCss));
  for (const def of sortedDefs(state)) {
    if (def.kind === 'managed' && def.tree) put(defFile(def), () => file(`component:${def.id}${mode}`, (s) => generateManagedComponent(s, s.components[def.id], opts)));
    else if (def.kind === 'code' && def.source) put(defFile(def), () => (opts.instrument ? withEmptyListCue(def, def.source!) : def.source!));
  }
  // While the site declares WebMCP tools, each contact form's code that can declare one has a copy that does, which the
  // visitor's website places (see generator/webmcp.ts). Never in the editor's preview, and never with WebMCP off.
  if (!opts.instrument && webMcpOn(state.site)) {
    for (const def of sortedDefs(state)) if (declaresFormTool(def)) put(webMcpFormFile(def), () => adaptedForm(def.source!)!);
    // The search tool, beside the search code. Whether the layout starts it depends on what published pages show, which
    // leaving drafts out of an export can change; whether the file is there depends only on the components, as the
    // search code's own does, so the layout never names a file a draft-free copy of the site lacks.
    if (usesSiteSearch(state)) put(`${RUNTIME_DIR}/${WEBMCP_SEARCH_FILE}`, () => webMcpSearchJs());
  }
  return files;
}

/** Every file of the library (see libraryFiles), made in order. */
function addLibrary(state: ProjectState, opts: GenerateOptions, files: FileMap, file: FileMaker): void {
  for (const [path, make] of libraryFiles(state, opts, file)) {
    const content = make();
    if (content !== null) files.set(path, content);
  }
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
function shellTools(state: ProjectState): { header: ReadonlyMap<string, string>; footer: ReadonlyMap<string, string>; names: string[] } {
  const [header, footer] = derived(state, 'webmcpShellNames', shellToolNames);
  return { header: new Map(header), footer: new Map(footer), names: [...header, ...footer].map(([, name]) => name) };
}


/** The library alone (see addLibrary), as generateProject makes it, without the routes that use it. */
export function generateLibrary(state: ProjectState, opts: GenerateOptions = {}): FileMap {
  const files: FileMap = new Map();
  const site = websiteState(state);
  inGenerationRun(() => addLibrary(site, opts, files, (_key, make) => make(site)));
  return files;
}

/**
 * Generate every derived file. Paths are project-relative with forward slashes. With a `cache` from earlier runs on
 * this project, a file whose inputs are unchanged since then is given back instead of being made again; the result
 * is the same bytes either way.
 */
export function generateProject(state: ProjectState, opts: GenerateOptions = {}, cache?: GenerationCache): FileMap {
  const site = websiteState(state);
  // Every page's and entry's structured data reads the same documents: the run works them out once (structured-data.ts).
  return inGenerationRun(() => generateFiles(site, opts, cache));
}

function generateFiles(state: ProjectState, opts: GenerateOptions, cache?: GenerationCache): FileMap {
  const files: FileMap = new Map();
  const run = cache?.run(state, !!opts.instrument);
  // Content that differs between the clean and instrumented output is kept apart by its key; the rest is shared.
  const mode = opts.instrument ? '#dev' : '#clean';
  const file = (key: string, make: (state: ProjectState) => string): string => (run ? run.file(key, make) : make(state));
  addLibrary(state, opts, files, file);
  files.set('src/routes/+layout.svelte', file(`layout${mode}`, (s) => generateLayout(s, opts)));
  files.set('src/routes/+layout.js', LAYOUT_TS);
  files.set('src/app.html', file('app.html', generateAppHtml));
  // A holding website (Coming soon or Maintenance, ./holding) has one page, the holding page, at its Home.
  const holding = isHoldingWebsite(state);
  for (const id of state.site.pageOrder) {
    const page = state.pages[id];
    if (page) files.set(pageFile(page), holding ? generateHoldingPage(state, 'home') : file(`page:${id}${mode}`, (s) => generatePage(s, s.pages[id], opts)));
  }
  // Each entry's page reads that entry, its collection's settings (its layout among them), the entries listed beside
  // it and the site's, so one post's change makes its own file and its neighbours' again, and no other.
  for (const { collection, entry, route } of siteEntries(state)) {
    const cid = collection.settings.id;
    files.set(entryFile(route), file(`entry:${cid}:${entry.id}${mode}`, (s) => generateEntry(s, cid, entry.id, opts)));
  }
  // Each old address goes straight to where it leads in the end, past any other old address on the way.
  for (const { from, to, page, entry, query, hash, temporary } of redirectPages(state)) {
    // What the redirect itself says goes into each key: the tracked state is not read for it.
    const rule = { query, hash, temporary };
    const said = redirectSaid({ query, hash, temporary });
    if (page) files.set(redirectFile(from), file(`redirect:${page.id}:${said}${from}`, (s) => generateRedirect(s, from, s.pages[page.id], rule)));
    else if (entry) {
      const cid = entry.collection.settings.id;
      const eid = entry.entry.id;
      // The entry's address is read from the tracked state, so a later rename of the entry makes this file again.
      files.set(redirectFile(from), file(`redirect:${cid}:${eid}:${said}${from}`, (s) => generateRedirect(s, from, { route: entryRoute(s.collections[cid], s.collections[cid].entries[eid])! }, rule)));
    }
    // A page of a collection's archive, at an address that never moves: the address is in the key.
    else files.set(redirectFile(from), file(`redirect:to:${said}${from}:${to}`, (s) => (isExternalRedirect(to) ? generateExternalRedirect(s, from, to) : generateRedirect(s, from, { route: to }, rule))));
  }
  // Each collection's index and category archives. A page of one reads its series (which entries it lists, and the
  // pages before and after it) and those entries, so a post published, backdated or turned back into a draft makes
  // again only the pages it moves across. Written after everything else: where a draft made before archive pages sits
  // at one's address, the archive page is what the website has there, in the preview too.
  const archived = new Set<string>();
  for (const { collectionId, route } of archivePages(state)) {
    archived.add(archiveFile(route));
    files.set(archiveFile(route), file(`archive:${collectionId}:${route}${hasArchiveLayout(state.collections[collectionId].settings) ? mode : ''}`, (s) => generateArchive(s, collectionId, route, opts)));
  }
  // A Node.js server answers each old address with a permanent redirect, from a route module beside its page (see
  // generateRedirectModule); a static host reads the same moves from its rules (./host-redirects). Not where an
  // archive page took the address over.
  if (runsOnNode(state.site))
    for (const r of redirectPages(state)) if (!archived.has(redirectFile(r.from))) files.set(redirectModuleFile(r.from), file(`redirect-module:${redirectSaid(r)}${r.from}:${r.to}`, (s) => generateRedirectModule(s, r.from, r)));
  // The cart page, on a site that sells, where none of the site's own pages, entries or old addresses is; and the
  // endpoint that keeps the cart's ID, on a published website with a server (see ./shopify-cart).
  if (sellsOnline(state) && !cartAddressTaken(state)) {
    files.set(CART_PAGE_FILE, cartPageSvelte());
    if (runsOnNode(state.site)) files.set(CART_LOADER_FILE, CART_LOADER);
  }
  if (keepsCartOnServer(state, !!opts.instrument)) {
    files.set(CART_ENDPOINT_FILE, file('cart-endpoint', cartEndpointJs));
    files.set(MARKET_ENDPOINT_FILE, file('market-endpoint', marketEndpointJs));
  }
  // A page served as plain HTML says so in a route module beside its file (see ./static-pages): only one whose file
  // nothing written above took over. The editor's preview runs its scripts. Which pages those are decides only which
  // files exist, so it is asked of the plain state, as for search; the layout reads the module's data, not the list.
  for (const id of staticPageIds(state)) files.set(staticPageModule(state.pages[id]), opts.instrument ? HYDRATED_PAGE_JS : STATIC_PAGE_JS);
  // The not-found page and the site's server hook (in the library) that makes it work at any address both read the
  // whole site's sections; the hook also gives each page in another language than the site's its own <html lang>.
  // A holding website shows its holding page at every address it does not have too.
  files.set(NOT_FOUND_COMPONENT, holding ? generateHoldingPage(state, 'missing') : file('not-found', generateNotFound));
  files.set(`${NOT_FOUND_DIR}/+page.svelte`, NOT_FOUND_ROUTE_SVELTE);
  files.set(ERROR_PAGE_FILE, ERROR_PAGE_SVELTE);
  files.set(`${NOT_FOUND_DIR}/+page.js`, NOT_FOUND_PAGE_JS);
  // The site's server hook is a library file of its own, for a project's own server hook to run beside its own; the
  // generated src/hooks.server.js runs it alone, and is left out when the project has its own.
  files.set(`${RUNTIME_DIR}/${SITE_HANDLE_FILE}`, file('site-handle', generateSiteHandle));
  files.set(SERVER_HOOK_FILE, generateServerHook(!!opts.instrument));
  files.set(`${GEN_ROOT}/paths.json`, file('paths.json', generatePathsJson));
  if (!state.site.favicon || !state.assets.assets[state.site.favicon]) files.set(`static/${DEFAULT_FAVICON}`, file('favicon', (s) => generateFaviconSvg(s)));
  // The web app manifest; the PNG icons it names are pictures the editor renders (siteIconSet).
  files.set(`static/${WEB_MANIFEST}`, file('manifest.webmanifest', generateWebManifest));
  files.set('static/robots.txt', file('robots.txt', generateRobots));
  // The licences of every font the site serves, the theme's (#2258) and those added from the font library (#1916).
  const fontLicenses = file('font-licenses.txt', (s) => generateFontLicenses(s) ?? '');
  if (fontLicenses) files.set(FONT_LICENSES_FILE, fontLicenses);
  const sitemap = file('sitemap.xml', (s) => generateSitemap(s) ?? '');
  if (sitemap) files.set('static/sitemap.xml', sitemap);
  // The same old addresses as HTTP 301 rules every host reads, ahead of their pages: Cloudflare Pages' and Netlify's
  // here, Vercel's and Apache's below (see ./host-redirects).
  const hostRedirects = file('_redirects', (s) => generateHostRedirects(s) ?? '');
  if (hostRedirects) files.set(HOST_REDIRECTS_FILE, hostRedirects);
  // How long browsers and the host's CDN keep the built files named by their contents (see ./host-redirects).
  // A Node.js server reads no host's rules, and caches its hashed files itself (shared/deploy-target.ts).
  // And GitHub Pages publishes those files and _app/ only with Jekyll turned off (see ./host-redirects).
  if (!runsOnNode(state.site)) {
    files.set(HOST_HEADERS_FILE, file('_headers', generateHostHeaders));
    files.set(NOJEKYLL_FILE, '');
  }
  // A site with a server: the headers of the files its host serves as they are, at the project's top, where the
  // Cloudflare and Netlify adapters read them (#2956); its server hook sends them with what it makes.
  else files.set(SERVER_HEADERS_FILE, file('server-headers', generateServerHeaders));
  const vercelConfig = file('vercel.json', (s) => generateVercelConfig(s) ?? '');
  if (vercelConfig) files.set(VERCEL_CONFIG_FILE, vercelConfig);
  // Apache's and LiteSpeed's: the same rules and the not-found page (see ./host-redirects).
  const htaccess = file('.htaccess', (s) => generateHtaccess(s) ?? '');
  if (htaccess) files.set(HTACCESS_FILE, htaccess);
  // The RSS feed of the published posts, once the site has a public URL to give their full addresses (see ./rss).
  const rss = file('rss.xml', (s) => generateRssFeed(s) ?? '');
  if (rss) files.set(RSS_PATH, rss);
  // And each collection in it has a feed of its own, beside it (see ./rss).
  for (const id of feedCollectionIds(state)) {
    const own = file(`rss/${id}.xml`, (s) => generateCollectionRssFeed(s, id) ?? '');
    if (own) files.set(collectionFeedPath(id), own);
  }
  // What the site tells AI agents: llms.txt, and the Markdown of its pages and entries when the author asks for it.
  addDiscoveryFiles(state, files, file);
  // The connected store's pages (./storefront), after every page of the site's own, which stands where it is.
  addStorefront(state, files, file, { template: (def) => defFile(def).slice(`${GEN_ROOT}/`.length), image: storefrontImage, pageFile: entryFile, node: runsOnNode(state.site) });
  run?.finish();
  return files;
}

export { GENERATOR_VERSION };
