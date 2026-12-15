/**
 * Deterministic generator: canonical project documents in, SvelteKit source files out.
 *
 * The same inputs and generator version always produce the same bytes. When `instrument`
 * is set the output additionally carries editor identity attributes; those variants are only
 * ever served in memory to the editor's development server and never written into the
 * portable project source.
 */
import { BUTTON_ACTION_FILE, buttonActionSvelte } from './button-action';
import type { ProjectState } from '@shared/types';
import { tellsPageChanges } from '@shared/integrations';
import { GENERATOR_VERSION } from '@shared/types';
import { getTheme, NO_THEME } from '@catalogue/index';
import {
  ACTION_SVELTE,
  DRAFTS_JS,
  HISTORY_SCROLL_JS,
  imageSvelte,
  NEW_VERSION_FILE,
  NEW_VERSION_JS,
  PAGE_CHANGES_FILE,
  PAGE_CHANGES_JS,
  PAGE_TRANSITION_FILE,
  PAGE_TRANSITION_JS,
  SEARCH_HISTORY_JS,
  NOT_FOUND_JS,
  RICHTEXT_SVELTE,
  SHELL_LANGUAGE_SVELTE,
  UTIL_JS,
  iconSvelte,
  iconsJs,
  linkSvelte
} from './runtime-files';
import { isExternalRedirect } from '@shared/redirects';
import {
  generateHostHeaders,
  generateHostRedirects,
  generateHtaccess,
  generateServerHeaders,
  generateVercelConfig,
  HOST_HEADERS_FILE,
  HOST_REDIRECTS_FILE,
  HTACCESS_FILE,
  NOJEKYLL_FILE,
  SERVER_HEADERS_FILE,
  VERCEL_CONFIG_FILE
} from './host-redirects';
import { FONT_LICENSES_FILE } from '@shared/fonts';
import { entryRoute, scheduleClock, siteEntries } from '@shared/collections';
import { atMoment } from './moment';
import { TODAY_FILE, TODAY_JS } from './today';
import { SITE_ADDRESS_FILE, siteAddressJs } from './site-address';
import {
  BUILTIN_FORM_ENDPOINT_FILE,
  builtinFormEndpointJs,
  builtinFormRuntimeJs,
  readsBuiltinAction,
  servesBuiltinForms
} from './builtin-forms';
import { BUILTIN_FORM_RUNTIME_FILE, NEWSLETTER_FORM_FILE, NEWSLETTER_RUNTIME_FILE } from '@shared/form-contract';
import { archiveFile, generateArchive } from './archive';
import { archivePages, hasArchiveLayout } from '@shared/archives';
import { CAROUSEL_JS, CAROUSEL_SVELTE } from './carousel';
import { TABLE_FILE, TABLE_SVELTE } from './table';
import { SEARCH_HELPER_FILE, SEARCH_INDEX_FILE, SEARCH_JS, generateSearchIndex, searchJs, usesSiteSearch } from './search';
import {
  BROWSE_ADDRESS_FILE,
  BROWSE_ADDRESS_JS,
  BROWSE_COMPONENT_FILE,
  BROWSE_HELPER_FILE,
  BROWSE_SVELTE,
  browseIndexFile,
  browseJs,
  browsingCollections,
  generateBrowseIndex,
  usesBrowse
} from './collection-browse';
import { addDiscoveryFiles } from './llms';
import { runsOnNode } from '@shared/deploy-target';
import { type GenerationCache } from './cache';
import { generateHoldingPage, isHoldingWebsite } from './holding';
import { VIDEO_HELPER_FILE, VIDEO_JS, VIDEO_PLAYER_FILE, usesVideo, videoPlayerSvelte } from './video';
import { MAP_FRAME_FILE, MAP_HELPER_FILE, MAP_JS, mapFrameSvelte, usesMap } from './map';
import { EMBED_FRAME_FILE, EMBED_HELPER_FILE, embedFrameSvelte, siteEmbedJs, usesEmbed } from './embed';
import { COMMENT_REGION_FILE, commentClientFiles, commentRegionSvelte, siteCommentRegionSvelte, writesCommentRegion } from './comments';
import { TURNSTILE_HELPER_FILE, TURNSTILE_WIDGET_FILE, turnstileJs, turnstileSvelte, usesTurnstile } from './turnstile';
import { newsletterFormSvelte, newsletterJs, readsNewsletter, readsNewsletterForm } from './newsletter';
import { SHOPIFY_LIBRARY } from './shopify-files.generated';
import { SHOP_ADDRESS_FILE, SHOP_CONNECTION_FILE, shopAddressJs, shopConnectionJs, shopRuntime, usesShop } from './commerce';
import { addStorefront, CART_LOADER, CART_LOADER_FILE } from './storefront';
import {
  CART_CONTENTS_FILE,
  CART_DRAWER_FILE,
  CART_ENDPOINT_FILE,
  CART_PAGE_FILE,
  SHOPIFY_CART_FILE,
  SHOPIFY_CART_JS,
  cartContentsSvelte,
  cartDrawerSvelte,
  cartEndpointJs,
  cartPageSvelte,
  keepsCartOnServer,
  sellsOnline
} from './shopify-cart';
import {
  MARKET_ENDPOINT_FILE,
  MARKET_SELECTOR_FILE,
  SHOPIFY_MARKET_FILE,
  SHOPIFY_MARKET_JS,
  marketEndpointJs,
  marketSelectorSvelte
} from './shopify-market';
import { isShopifyConnection } from '@shared/shopify/connection';
import { APPEAR_FILE, appearJs } from './appear';
import { MOTION_FILE, motionJs, usesMotion } from './motion';
import { THEME_TOGGLE_FILE, themeStorageKey, themeToggleJs, usesThemeToggle } from './color-scheme';
// static-pages imports this module too: only its functions are used here, at generation time, never while loading.
import { HYDRATED_PAGE_JS, staticRouteModules } from './static-pages';
import { generateWebManifest } from './site-icons';
import { WEB_MANIFEST } from '@shared/site-icons';
import { webMcpOn } from '@shared/webmcp';
import { adaptedForm, declaresFormTool, WEBMCP_SEARCH_FILE, webMcpSearchJs } from './webmcp';
import { inGenerationRun } from './structured-data';
import { inGenerationDay, scheduleNow } from '@shared/generation-day';
import { todayDate } from '@shared/dates';
import { RSS_PATH, collectionFeedPath, feedCollectionIds, generateCollectionRssFeed, generateRssFeed } from './rss';
import {
  type GenerateOptions,
  RUNTIME_DIR,
  VISITOR_TEXT_FILE,
  SHOPIFY_DIR,
  SHOPIFY_NOTE,
  SHOPIFY_STORE_FILE,
  shopifyStoreTs,
  STYLES_DIR,
  FONTS_DIR,
  webMcpFormFile,
  type FileMap,
  websiteState
} from './primitives';
import { defFile, GEN_ROOT } from '@shared/component-paths';
export {
  type GenerateOptions,
  type FileMap,
  RUNTIME_DIR,
  STYLES_DIR,
  SHOPIFY_DIR,
  isShopifyDemo,
  SEARCH_NOINDEX_META,
  SHOPIFY_DEMO_NOTE,
  SHOPIFY_DEMO_META,
  SHOPIFY_STORE_FILE,
  shopifyStoreTs,
  FONTS_DIR,
  MARKDOWN_ALTERNATE,
  HEADER_NOTE,
  designCalled,
  webMcpFormFile,
  relImport,
  js,
  propKey,
  propLocals,
  VISITOR_TEXT_FILE,
  routeId
} from './primitives';
export { translationVersions, languageSelectorSets, usesLanguageSelector } from './translations';
export {
  type ResolveContext,
  encodeMailto,
  resolveLink,
  resolveAudio,
  downloadName,
  type ImageSource,
  pictureSets,
  resolveImage,
  resolveVideo,
  resolveRichText,
  resolveTable,
  resolveValue,
  resolveInstanceProps
} from './resolve';
import { generateTokensCss, generateFontNotice, generateFontLicenses } from './tokens';
import { themeCss } from './element-defaults';
export { type PackFileCopy, packFileCopies, preloadFontFiles, preloadUploadedFontFiles, generateTokensCss } from './tokens';
import {
  appearPlumbing,
  parallaxNodes,
  generateComponentsCss,
  generateRouteCss,
  generateSharedSiteCss,
  generateSiteCss,
  hasZoomFrames,
  routeCssFile,
  sortedDefs,
  splitsRouteCss,
  type RouteStyleOwner
} from './style-rules';
export { themeCss } from './element-defaults';
export {
  groupStateSelector,
  nestedStateClass,
  nestedOverrideClass,
  STATE_OFF_CLASS,
  CHOICE_OFF_CLASS,
  SCRIPTS_CLASS,
  CHOICE_GROUP_CLASS,
  FILTER_OFF_CLASS,
  LIST_EMPTY_CLASS,
  generateComponentsCss,
  generateRouteCss,
  generateSharedSiteCss,
  generateSiteCss,
  LAYOUT_FILL_CSS,
  ROUTE_CSS_PREFIX,
  routeCssFile,
  routeStyles,
  type RouteStyleOwner,
  sortedBrokenCards,
  splitsRouteCss
} from './style-rules';
import { withEmptyListCue } from './markup';
export {
  stateActionWorks,
  keptPanels,
  optionalTabGates,
  type PlacedEntrance,
  BROWSE_DATA_PREFIX,
  CODE_EDITING_PROP,
  RENDER_ERROR_ATTR,
  ARTICLE_BODY_CLASS
} from './markup';
export type { LiveRedirect } from '@shared/redirects';
// ---------------------------------------------------------------------------
// Collection entries
// ---------------------------------------------------------------------------

import { generateVisitorTextJs } from './route-languages';
import {
  DEFAULT_FAVICON,
  writesDefaultFavicon,
  GLOBAL_CSS_FILE,
  LAYOUT_TS,
  SHELL_LANGUAGE_FILE,
  cartAddressTaken,
  crossFadesPages,
  entryFile,
  generateAppHtml,
  generateFaviconSvg,
  generateGlobalCss,
  generateLayout,
  generatePage,
  generatePathsJson,
  pageFile,
  showsForeignShell,
  storefrontImage
} from './routes';
import { generateManagedComponent } from './components';
import { generateEntry } from './entries';
import {
  generateExternalRedirect,
  generateRedirect,
  generateRedirectModule,
  redirectFile,
  redirectModuleFile,
  redirectPages,
  redirectSaid
} from './redirects';
import {
  ERROR_PAGE_FILE,
  ERROR_PAGE_SVELTE,
  NOT_FOUND_COMPONENT,
  NOT_FOUND_DIR,
  NOT_FOUND_PAGE_JS,
  NOT_FOUND_ROUTE_SVELTE,
  generateNotFound
} from './not-found';
import { SERVER_HOOK_FILE, SITE_HANDLE_FILE, generateServerHook, generateSiteHandle } from './site-handle';
import { generateRobots, generateSitemap } from './sitemap';
export { draftOnlyComponents } from './published';
export { generateManagedComponent, generateStandaloneComponent } from './components';
export {
  routeLanguages,
  routeDirections,
  homeRoutes,
  type LanguageSection,
  notFoundLanguageSections,
  generateVisitorTextJs,
  pageAlternates,
  type CollectionVersion,
  collectionVersions,
  collectionVersionsOf,
  collectionAlternates,
  collectionAlternateTags
} from './route-languages';
export {
  redirectPages,
  redirectFile,
  generateRedirect,
  generateExternalRedirect,
  redirectModuleFile,
  nodeRedirectLocation,
  nodeRedirectAnswer,
  generateRedirectModule
} from './redirects';
export { generateRobots, generateSitemap } from './sitemap';
export {
  pageFile,
  seoHead,
  breadcrumbContext,
  generatePage,
  generateIsolatedInstance,
  generateSavedPageView,
  SHELL_LANGUAGE_FILE,
  generateLayout,
  crossFadesPages,
  GLOBAL_CSS_FILE,
  generateGlobalCss,
  globalCssFile,
  publishedHead,
  cartAddressTaken,
  LAYOUT_TS,
  generateAppHtml,
  entryFile,
  DEFAULT_FAVICON,
  generateFaviconSvg,
  basePath,
  generatePathsJson,
  offersSearchTool
} from './routes';
export { generateEntry, collectionFeedTag, emitArchiveLayout, ARTICLE_RULES } from './entries';
export {
  NOT_FOUND_DIR,
  NOT_FOUND_COMPONENT,
  ERROR_PAGE_FILE,
  type NotFoundRecoveryLink,
  type NotFoundRecovery,
  notFoundRecovery,
  generateNotFound,
  NOT_FOUND_ROUTE_SVELTE,
  ERROR_SECTION_CLASS,
  ERROR_PAGE_SVELTE,
  NOT_FOUND_PAGE_JS
} from './not-found';
export { SERVER_HOOK_FILE, SITE_HANDLE_FILE, SITE_HANDLE, SITE_HANDLE_USAGE, generateServerHook, generateSiteHandle } from './site-handle';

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
  const mode = opts.instrument ? '#dev' : '#clean';
  // Two definitions whose files share a path (IDs a hand edit made alike) are both made, the later one kept, as ever.
  const put = (path: string, make: LibraryFile) => {
    const before = files.get(path);
    files.set(path, before ? () => (before(), make()) : make);
  };
  // What the site says on its own, ahead of every helper and component that imports it.
  put(`${RUNTIME_DIR}/${VISITOR_TEXT_FILE}`, () => file('visitor-text.js', generateVisitorTextJs));
  put(`${RUNTIME_DIR}/Link.svelte`, () => linkSvelte(!!opts.instrument));
  put(`${RUNTIME_DIR}/${BUTTON_ACTION_FILE}`, () => buttonActionSvelte(!!opts.instrument));
  // A site with entrances gets the picture that frames an image settling in; any other, the plain one.
  put(`${RUNTIME_DIR}/Image.svelte`, () => imageSvelte(appearPlumbing(state), parallaxNodes(state).size > 0, hasZoomFrames(state)));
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
  // Where the site's built-in forms send (./builtin-forms), while a form of the site can send with its handler.
  if (readsBuiltinAction(state))
    put(`${RUNTIME_DIR}/${BUILTIN_FORM_RUNTIME_FILE}`, () =>
      file(BUILTIN_FORM_RUNTIME_FILE, (s) => builtinFormRuntimeJs(servesBuiltinForms(s)))
    );
  // Where the site's Signup forms send with a newsletter provider (./newsletter), and the provider's own form, while a
  // form of the site imports them. The editor's never posts to a provider, nor loads its form.
  if (readsNewsletter(state)) {
    put(`${RUNTIME_DIR}/${NEWSLETTER_RUNTIME_FILE}`, () =>
      file(`${NEWSLETTER_RUNTIME_FILE}${mode}`, (s) => newsletterJs(s, !!opts.instrument))
    );
    if (readsNewsletterForm(state)) put(`${RUNTIME_DIR}/${NEWSLETTER_FORM_FILE}`, () => newsletterFormSvelte(!!opts.instrument));
  }
  put(`${RUNTIME_DIR}/drafts.js`, () => DRAFTS_JS);
  put(`${RUNTIME_DIR}/history-scroll.js`, () => HISTORY_SCROLL_JS);
  // A page a visitor moves to loads again once a newer build is published (#6452), on the published website alone.
  if (!opts.instrument) put(`${RUNTIME_DIR}/${NEW_VERSION_FILE}`, () => NEW_VERSION_JS);
  // Telling the integrations that ask of each page change, on the published website alone, while one is added.
  if (!opts.instrument && tellsPageChanges(state.site)) put(`${RUNTIME_DIR}/${PAGE_CHANGES_FILE}`, () => PAGE_CHANGES_JS);
  if (crossFadesPages(state, opts)) put(`${RUNTIME_DIR}/${PAGE_TRANSITION_FILE}`, () => PAGE_TRANSITION_JS);
  put(`${RUNTIME_DIR}/search-history.js`, () => SEARCH_HISTORY_JS);
  // Site search and the pages it finds, while a component of the site searches. Written before the components and
  // pages that import them, so a preview never loads a component whose search code is not there yet. Whether the
  // site searches decides only which files exist, so it is asked of the plain state, as for redirects and the favicon.
  // The website asks the SearchSocket service its settings name, if any; the editor's preview always searches the
  // site's own index, since its form practice answers requests that carry what a visitor typed (runtime/bridge/forms.js).
  if (usesSiteSearch(state)) {
    put(`${RUNTIME_DIR}/${SEARCH_HELPER_FILE}`, () => (opts.instrument ? SEARCH_JS : file('site-search.js#clean', searchJs)));
    put(`${RUNTIME_DIR}/${SEARCH_INDEX_FILE}`, () => file('search-index.js', generateSearchIndex));
  }
  // Search, filters and sorting on a collection's index, with each browsing collection's index of entries, while one
  // browses (see generator/collection-browse.ts). Written ahead of the archive pages that import them.
  if (usesBrowse(state)) {
    put(`${RUNTIME_DIR}/${BROWSE_HELPER_FILE}`, () => browseJs());
    put(`${RUNTIME_DIR}/${BROWSE_COMPONENT_FILE}`, () => BROWSE_SVELTE);
    put(`${RUNTIME_DIR}/${BROWSE_ADDRESS_FILE}`, () => BROWSE_ADDRESS_JS);
    for (const id of browsingCollections(state))
      put(`${RUNTIME_DIR}/${browseIndexFile(id)}`, () => file(`browse:${id}`, (s) => generateBrowseIndex(s, id)));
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
    // The reader knows the site's widgets (#5511), so it is written again when one changes.
    put(`${RUNTIME_DIR}/${EMBED_HELPER_FILE}`, () => file('embed.js', siteEmbedJs));
    put(`${RUNTIME_DIR}/${EMBED_FRAME_FILE}`, () => embedFrameSvelte(!!opts.instrument));
  }
  // The comment region of the entry pages that show comments (#5779), and each provider's client, which the region
  // loads only once the visitor may see them. The editor's region loads no provider, so it has none of their clients.
  // The region is written in both alike, for every entry page that shows comments, a draft's too (writesCommentRegion).
  if (writesCommentRegion(state)) {
    if (opts.instrument) put(`${RUNTIME_DIR}/${COMMENT_REGION_FILE}`, () => commentRegionSvelte(false, true));
    else {
      put(`${RUNTIME_DIR}/${COMMENT_REGION_FILE}`, () => file(COMMENT_REGION_FILE, siteCommentRegionSvelte));
      for (const [name, source] of commentClientFiles(state)) put(`${RUNTIME_DIR}/${name}`, () => source);
    }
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
  if (shop || isShopifyConnection(state.site.shopify))
    for (const [name, source] of SHOPIFY_LIBRARY) put(`${SHOPIFY_DIR}/${name}`, () => SHOPIFY_NOTE + source);
  // The connection itself, for the site's own code: the endpoints Site settings > Shopify installs read it (#3218).
  if (isShopifyConnection(state.site.shopify)) {
    const connection = state.site.shopify;
    put(SHOPIFY_STORE_FILE, () => shopifyStoreTs(connection));
  }
  if (shop) {
    const samples = opts.shopSamples ? 'alone' : opts.instrument ? 'page' : false;
    put(`${RUNTIME_DIR}/${SHOP_CONNECTION_FILE}`, () =>
      file(`${SHOP_CONNECTION_FILE}#${samples || 'clean'}`, (s) => shopConnectionJs(s, samples))
    );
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
  // The theme's base styles, then the site's defaults for its elements (generator/element-defaults.ts).
  put(`${STYLES_DIR}/theme.css`, () => file('theme.css', themeCss));
  put(`${STYLES_DIR}/components.css`, () => file(`components.css${mode}`, (s) => generateComponentsCss(s, !!opts.instrument)));
  // The editor's preview loads every rule of the site's own here; the website, while it has no Custom CSS, the shared
  // header's and footer's (and the site-wide rules), each page loading its own in a stylesheet of its route's (see
  // splitsRouteCss, generateRouteCss and generateFiles).
  put(`${STYLES_DIR}/site.css`, () =>
    file(`site.css${mode}`, (s) =>
      opts.instrument || !splitsRouteCss(s) ? generateSiteCss(s, !!opts.instrument) : generateSharedSiteCss(s)
    )
  );
  // The author's own stylesheet, after every other (empty while there is none, so adding one changes no imports).
  put(`${STYLES_DIR}/${GLOBAL_CSS_FILE}`, () => file(GLOBAL_CSS_FILE, generateGlobalCss));
  for (const def of sortedDefs(state)) {
    if (def.kind === 'managed' && def.tree)
      put(defFile(def), () => file(`component:${def.id}${mode}`, (s) => generateManagedComponent(s, s.components[def.id], opts)));
    else if (def.kind === 'code' && def.source)
      put(defFile(def), () => (opts.instrument ? withEmptyListCue(def, def.source!) : def.source!));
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
  // With no theme installed at all (#5060) a project is only ever read, with the empty stand-in: a site generated from
  // it would lose every style, so nothing is ever written from it.
  if (getTheme(state.site.themeId) === NO_THEME)
    throw new Error(`The theme "${state.site.themeId}" is not installed, so the website can't be generated from the project.`);
  // One day for the whole run, so every file lists dated entries alike (#4227), even when it runs past midnight.
  const day = opts.today ?? todayDate();
  // One moment too, so every file agrees on which scheduled entries are on the website (#5504), as a time passes during it.
  const at = opts.at ?? scheduleNow();
  const site = atMoment(websiteState(state), at);
  // Every page's and entry's structured data reads the same documents: the run works them out once (structured-data.ts).
  return inGenerationDay(day, () => inGenerationRun(() => generateFiles(site, opts, day, at, cache)), at);
}

function generateFiles(state: ProjectState, opts: GenerateOptions, day: string, at: number, cache?: GenerationCache): FileMap {
  const files: FileMap = new Map();
  const run = cache?.run(state, !!opts.instrument, day, scheduleClock(state, at));
  // Content that differs between the clean and instrumented output is kept apart by its key; the rest is shared.
  const mode = opts.instrument ? '#dev' : '#clean';
  const file = (key: string, make: (state: ProjectState) => string): string => (run ? run.file(key, make) : make(state));
  addLibrary(state, opts, files, file);
  files.set(
    'src/routes/+layout.svelte',
    file(`layout${mode}`, (s) => generateLayout(s, opts))
  );
  files.set('src/routes/+layout.js', LAYOUT_TS);
  files.set('src/app.html', file('app.html', generateAppHtml));
  // A holding website (Coming soon or Maintenance, ./holding) has one page, the holding page, at its Home.
  const holding = isHoldingWebsite(state);
  // On the website of a site with no Custom CSS, each page, and each collection layout, has its own rules in a
  // stylesheet of its own, which its routes import (#5314, routeStyles and generateRouteCss). It is written while it has
  // rules (the same answer the module reads, from the same function) and a route module written here still imports it:
  // never where an archive page took over the address of the only page or entry importing it. Its key is its owner's,
  // so a change to one page's styles makes that page's stylesheet again and no other.
  const splits = !opts.instrument && splitsRouteCss(state);
  const sheets = new Map<string, { css: string; importers: Set<string> }>();
  const sheetOf = new Map<string, string>();
  const scripts = staticRouteModules(state);
  /** Writes a route's module, made for `owner` (and importing its stylesheet, when it has one), or for none. */
  const routeModule = (path: string, content: string, owner?: RouteStyleOwner, plain?: string) => {
    // A later route taking over the same address also replaces the earlier route's choice of scripts.
    const module = path.replace(/\+page\.svelte$/, '+page.js');
    if (plain) files.set(module, opts.instrument ? HYDRATED_PAGE_JS : plain);
    else if (files.has(path)) files.delete(module);
    files.set(path, content);
    const before = sheetOf.get(path);
    if (before) sheets.get(before)!.importers.delete(path);
    sheetOf.delete(path);
    if (!splits || !owner) return;
    const sheet = routeCssFile(owner);
    let made = sheets.get(sheet);
    if (!made)
      sheets.set(
        sheet,
        (made = { css: file(`route-css:${owner.kind}:${owner.id}${mode}`, (s) => generateRouteCss(s, owner)), importers: new Set() })
      );
    if (!made.css) return;
    made.importers.add(path);
    sheetOf.set(path, sheet);
  };
  for (const id of state.site.pageOrder) {
    const page = state.pages[id];
    if (!page) continue;
    if (holding) routeModule(pageFile(page), generateHoldingPage(state, 'home'), undefined, scripts.page(id));
    else
      routeModule(
        pageFile(page),
        file(`page:${id}${mode}`, (s) => generatePage(s, s.pages[id], opts)),
        { kind: 'page', id },
        scripts.page(id)
      );
  }
  // Each entry's page reads that entry, its collection's settings (its layout among them), the entries listed beside
  // it and the site's, so one post's change makes its own file and its neighbours' again, and no other.
  for (const item of siteEntries(state)) {
    const { collection, entry, route } = item;
    const cid = collection.settings.id;
    routeModule(
      entryFile(route),
      file(`entry:${cid}:${entry.id}${mode}`, (s) => generateEntry(s, cid, entry.id, opts)),
      { kind: 'template', id: cid },
      scripts.entry(item)
    );
  }
  // Each old address goes straight to where it leads in the end, past any other old address on the way.
  for (const { from, to, page, entry, asset, query, hash, temporary } of redirectPages(state)) {
    // What the redirect itself says goes into each key: the tracked state is not read for it.
    const rule = { query, hash, temporary };
    const said = redirectSaid({ query, hash, temporary });
    if (page)
      routeModule(
        redirectFile(from),
        file(`redirect:${page.id}:${said}${from}`, (s) => generateRedirect(s, from, s.pages[page.id], rule))
      );
    else if (entry) {
      const cid = entry.collection.settings.id;
      const eid = entry.entry.id;
      // The entry's address is read from the tracked state, so a later rename of the entry makes this file again.
      routeModule(
        redirectFile(from),
        file(`redirect:${cid}:${eid}:${said}${from}`, (s) =>
          generateRedirect(s, from, { route: entryRoute(s.collections[cid], s.collections[cid].entries[eid])! }, rule)
        )
      );
    }
    // A page of a collection's archive, at an address that never moves, or a document's file: the address is in the key.
    else
      routeModule(
        redirectFile(from),
        file(`redirect:to:${said}${from}:${to}`, (s) =>
          isExternalRedirect(to)
            ? generateExternalRedirect(s, from, to)
            : generateRedirect(s, from, { route: to, ...(asset ? { file: true as const } : {}) }, rule)
        )
      );
  }
  // Each collection's index and category archives. A page of one reads its series (which entries it lists, and the
  // pages before and after it) and those entries, so a post published, backdated or turned back into a draft makes
  // again only the pages it moves across. Written after everything else: where a draft made before archive pages sits
  // at one's address, the archive page is what the website has there, in the preview too.
  const archived = new Set<string>();
  for (const archive of archivePages(state)) {
    const { collectionId, route } = archive;
    archived.add(archiveFile(route));
    const layout = hasArchiveLayout(state.collections[collectionId].settings);
    routeModule(
      archiveFile(route),
      file(`archive:${collectionId}:${route}${layout ? mode : ''}`, (s) => generateArchive(s, collectionId, route, opts)),
      layout ? { kind: 'archive', id: collectionId } : undefined,
      scripts.archive(archive)
    );
  }
  // A Node.js server answers each old address with a permanent redirect, from a route module beside its page (see
  // generateRedirectModule); a static host reads the same moves from its rules (./host-redirects). Not where an
  // archive page took the address over.
  if (runsOnNode(state.site))
    for (const r of redirectPages(state))
      if (!archived.has(redirectFile(r.from)))
        files.set(
          redirectModuleFile(r.from),
          file(`redirect-module:${redirectSaid(r)}${r.from}:${r.to}`, (s) => generateRedirectModule(s, r.from, r))
        );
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
  // The site's built-in form handler, on a site with a server whose forms send with it (./builtin-forms). The editor's
  // preview runs it too: its forms practise their sends, and a live test reaches it.
  if (servesBuiltinForms(state)) files.set(BUILTIN_FORM_ENDPOINT_FILE, file('builtin-forms-endpoint', builtinFormEndpointJs));
  // The not-found page and the site's server hook (in the library) that makes it work at any address both read the
  // whole site's sections; the hook also gives each page in another language than the site's its own <html lang>.
  // A holding website shows its holding page at every address it does not have too.
  files.set(NOT_FOUND_COMPONENT, holding ? generateHoldingPage(state, 'missing') : file('not-found', generateNotFound));
  routeModule(`${NOT_FOUND_DIR}/+page.svelte`, NOT_FOUND_ROUTE_SVELTE);
  // Every route module is written: each stylesheet one still imports with it.
  for (const [path, { css, importers }] of sheets) if (importers.size) files.set(path, css);
  files.set(ERROR_PAGE_FILE, ERROR_PAGE_SVELTE);
  files.set(`${NOT_FOUND_DIR}/+page.js`, NOT_FOUND_PAGE_JS);
  // The site's server hook is a library file of its own, for a project's own server hook to run beside its own; the
  // generated src/hooks.server.js runs it alone, and is left out when the project has its own.
  files.set(`${RUNTIME_DIR}/${SITE_HANDLE_FILE}`, file('site-handle', generateSiteHandle));
  files.set(SERVER_HOOK_FILE, generateServerHook(!!opts.instrument));
  files.set(`${GEN_ROOT}/paths.json`, file('paths.json', generatePathsJson));
  if (writesDefaultFavicon(state))
    files.set(
      `static/${DEFAULT_FAVICON}`,
      file('favicon', (s) => generateFaviconSvg(s))
    );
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
  addStorefront(state, files, file, {
    template: (def) => defFile(def).slice(`${GEN_ROOT}/`.length),
    image: storefrontImage,
    pageFile: entryFile,
    node: runsOnNode(state.site)
  });
  run?.finish();
  return files;
}

export { GENERATOR_VERSION };
