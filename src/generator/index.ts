/**
 * Deterministic generator: canonical project documents in, SvelteKit source files out.
 *
 * The same inputs and generator version always produce the same bytes. When `instrument`
 * is set the output additionally carries editor identity attributes; those variants are only
 * ever served in memory to the editor's development server and never written into the
 * portable project source.
 */
import type {
  AppearDelay,
  AppearFrom,
  AppearPreset,
  AssetRecord,
  Binding,
  Collection,
  ComponentDefinition,
  ElementNode,
  EntryDoc,
  GraphNode,
  ImageValue,
  InstanceNode,
  LinkValue,
  ListFeed,
  LinkNode,
  ListProp,
  NodeTree,
  OverlayMode,
  OwnerRef,
  PageDoc,
  ProjectState,
  PropSchema,
  RepeatNode,
  RepeatSource,
  ResolvedLink,
  ResolvedTableValue,
  ListConnection,
  ResponsiveScope,
  StyleProps,
  StyleState,
  ResponsiveStyles,
  SiteRedirect,
  SlotDef,
  TextStyleValue,
  StateAction,
  StyleValue,
  TokenDef,
  TokenValue,
  UiStateSchema
} from '@shared/types';
import { COPYRIGHT_PROP, copyrightYearParts } from '@shared/site-name';
import { CODE_TEXT_HOOK, CODE_TEXT_HOOK_JS } from '@shared/code-text';
import { tellsPageChanges } from '@shared/integrations';
import { audioAssetPath, audioUrlProblem, isAudioValue, type ResolvedAudio } from '@shared/audio';
import { isCollectionLoop, isRowLoop, repeatProp, CONTAINER_SCOPES, DIVIDER_ICON, ELEMENT_TAGS, GENERATOR_VERSION, LIST_FEEDS, STYLE_SCOPES, STYLE_STATES, TEXT_TAGS, conditionRef, isAppearDelay, isAppearFrom, isAppearPreset, isImageAppearPreset, isBinding, isBindingRef, isHeadingTag, revealsWords, isComparison, isContainerScope, isEntryBinding, isGroupStyleState, isStateRef, parseStyleScopeKey, slotChildren, slotFallback, stateInitial, styleScopeKey, type Condition, type ContainerScope, type GroupStyleState, type StyleScope } from '@shared/types';
import { sitePageTransition } from '@shared/motion';
import { INTERACTION_GROUP_CLASS, groupLookup, isInteractionGroup, partInInteractionGroup } from '@shared/interaction-groups';
import {
  CONTAINER_QUERIES,
  MEDIA_QUERIES,
  containerStyleError,
  REDUCED_MOTION_QUERY,
  MOTION_OK_QUERY,
  STATE_MOTION_PROPS,
  TRANSLATE_DECL,
  gridTemplateShares,
  hasStateStyles,
  isSafeCssValue,
  isStateStyleProp,
  isValidGradient,
  backgroundImageLayers,
  customDisplay,
  displayWinner,
  linkOf,
  resolveVisibility,
  styleDeclOrder,
  COLUMN_START_DECL,
  styleFallbackCss,
  styleReducedMotionCss,
  styleToCss,
  followedText,
  textLinkLeadsToText,
  textMetrics,
  textStyleValue,
  tokenVar,
  validateStyleValue,
  wideOnlyStyle,
  withColumnSizes,
  hasStylePropRef,
  isStylePropRef,
  styleBindingProblem,
  stylePropVar,
  STYLE_BINDING_KINDS
} from '@shared/styles';
import { RANGE_WIDTHS, SCRIM_PROPERTY_CSS, SCRIM_VAR, backgroundImageAt, backgroundImageDecls, paintDecls, resetDecls } from './background';
import { hasBackgroundImage } from '@shared/background-image';
import { getTheme, packsGeneration } from '@catalogue/index';
import { fontFamilies, usedPackFonts } from '@catalogue/fonts';
import { ICONS } from '@shared/icons';
import { resolveAssetIcon } from '@shared/asset-icons';
import { ACTION_SVELTE, DRAFT_NOTE_CSS, DRAFTS_JS, HISTORY_SCROLL_JS, imageSvelte, PAGE_CHANGES_FILE, PAGE_CHANGES_JS, PAGE_TRANSITION_CSS, PAGE_TRANSITION_FILE, PAGE_TRANSITION_JS, SEARCH_HISTORY_JS, NOT_FOUND_JS, RICHTEXT_SVELTE, SHELL_LANGUAGE_SVELTE, UTIL_JS, iconSvelte, iconsJs, linkSvelte } from './runtime-files';
import { isFileAddress, routeDir, routeUrl, validateRoute, validateSegment } from '@shared/routes';
import { encodedSuffix, isExternalRedirect, resolveRedirects, type LiveRedirect } from '@shared/redirects';
import { generateHostHeaders, generateHostRedirects, generateHtaccess, generateServerHeaders, generateVercelConfig, routeHeaders, HOST_HEADERS_FILE, HOST_REDIRECTS_FILE, HTACCESS_FILE, NOJEKYLL_FILE, SERVER_HEADERS_FILE, VERCEL_CONFIG_FILE } from './host-redirects';
import { sha256Hex } from '@shared/sha256';
import { NOT_FOUND_ENGLISH, NOT_FOUND_PIECES, NOT_FOUND_ROUTE, notFoundEnglish, notFoundLinkLabel, notFoundLinks, notFoundSearch } from '@shared/not-found';
import { pickImagesField } from '@shared/image-lists';
import { dialString } from '@shared/contact-links';
import { collectionDirection, collectionLanguage, directionIn, homeSections, HTML_ATTR, HTML_START, languageDirection, languageKey, pageDirection, pageLanguage, sameLanguage, siteDirection, siteLanguage, translationGroup, translationMembers, type TextDirection } from '@shared/languages';
import { publicUrl } from '@shared/public-url';
import { VISITOR_TEXT_KEYS, resolveVisitorText, siteVisitorText, visitorTextLanguage, type VisitorTextKey } from '@shared/visitor-text';
import { localizedSiteNames } from '@shared/site-text';
import { stableHash } from '@shared/ids';
import { FONT_LICENSES_FILE, fontFaceCss, fontLicenseNotice, fontsInUse, fontUnicodeRange, projectFontFamilies } from '@shared/fonts';
import { colorSchemeMode, darkValue, withDarkPalette, type PaletteScheme } from '@shared/color-scheme';
import { linkQuery, isImageBlock, isTelephone, mapRuns, richTextToParagraphs, richTextToPlain, toRichText, type RichListType, type RichSpan } from '@shared/richtext';
import { cellSpans, columnAlign } from '@shared/table-cells';
import { linkRels, relAttribute } from '@shared/link-rel';
import { linkCount } from '@shared/link-count';
import { axesOf, codeAxisProps, selectedVariants, selectedVariantStyles } from '@shared/variants';
import { copyMime, MODERN_FORMATS } from '@shared/picture-formats';
import { itemOverrideClass, liveItemStyles, placementItems, repeatedPartList } from '@shared/item-styles';
import { effectiveItem } from '@shared/page-teasers';
import { propBindingSchema } from '@shared/bindings';
import { isCalendarDate } from '@shared/dates';
import { NO_QUERY, codeEntryQueries, entryQuery, entryQueryKey, feedLimit, feedRowFields, feedRows, type EntryQuery } from '@shared/entry-feed';
import { withChoiceSources } from '@shared/form-choice-sources';
import { entryRoute, findEntry, isDraftEntry, isEntryPath, orderedEntries, siteEntries, type SiteEntry } from '@shared/collections';
import { listEmptyMessage } from '@shared/collection-rows';
import { entryNeighbours, materializeTemplate } from './entry-template';
import type { EntryNeighbours } from '@shared/entry-fields';
import { connectedList, connectedListItems, loopBrowses, prepareLoops, type LoopRows, type OnDay } from './collection-loops';
import { TODAY_FILE, TODAY_IMPORT, TODAY_JS } from './today';
import { SITE_ADDRESS_FILE, siteAddressJs } from './site-address';
import { archiveFile, generateArchive, siteArchives } from './archive';
import { archiveNoindex, archivePages, collectionIndexRoutes, hasArchiveLayout, termArchiveKey, termArchiveRoutes } from '@shared/archives';
import { actionWraps, brokenCardKeys, cardKey, isCardLink, isCarouselTrack } from './card-links';
import { booleanStateGuard, declaredState, overlayProblem, repeatFilterProblem, stateActionProblem } from '@engine/schema';
import { CAROUSEL_JS, CAROUSEL_SVELTE } from './carousel';
import { TABLE_FILE, TABLE_SVELTE } from './table';
import { showsPart, type ShellPart } from '@shared/page-shell';
import { SEARCH_HELPER_FILE, SEARCH_INDEX_FILE, SEARCH_JS, generateSearchIndex, hiddenEverywhere, searchJs, usesSiteSearch } from './search';
import { BROWSE_ADDRESS_FILE, BROWSE_ADDRESS_JS, BROWSE_COMPONENT_FILE, BROWSE_HELPER_FILE, BROWSE_SVELTE, archiveLoopIds, browseIndexFile, browseJs, browsingCollections, generateBrowseIndex, listingBrowse, usesBrowse, type BrowseControls } from './collection-browse';
import { addDiscoveryFiles, hasMarkdownMirror } from './llms';
import { MARKDOWN_MIRROR_FILE } from '@shared/llms';
import { crawlerRules, NOAI_META, siteMount, siteRobotsTxt } from '@shared/crawler-policy';
import { runsOnNode } from '@shared/deploy-target';
import { derived, isTracked, type GenerationCache } from './cache';
import { createSeoResolver, entryMetadata, pageMetadata, routeClosed, sameAddress, type SeoMetadata } from './seo-metadata';
import { ogLocale, siteNoindex, twitterHandle, type EffectiveSeo } from '@shared/seo';
import { generateHoldingPage, isHoldingWebsite } from './holding';
import { VIDEO_HELPER_FILE, VIDEO_JS, VIDEO_PLAYER_FILE, usesVideo, videoPlayerSvelte } from './video';
import { MAP_FRAME_FILE, MAP_HELPER_FILE, MAP_JS, mapFrameSvelte, usesMap } from './map';
import { EMBED_FRAME_FILE, EMBED_HELPER_FILE, EMBED_JS, embedFrameSvelte, usesEmbed } from './embed';
import { TURNSTILE_HELPER_FILE, TURNSTILE_KEYS, TURNSTILE_WIDGET_FILE, showsTurnstile, turnstileJs, turnstileSvelte, usesTurnstile } from './turnstile';
import { SHOPIFY_LIBRARY } from './shopify-files.generated';
import { SHOP_ADDRESS_FILE, SHOP_CONNECTION_FILE, shopAddressJs, shopConnectionJs, shopRuntime, usesShop } from './commerce';
import { storefrontPath } from '@shared/storefront/routes';
import { customTemplate, TEMPLATE_KINDS, withStorefrontTemplates } from '@engine/storefront-templates';
import { addStorefront, CART_LOADER, CART_LOADER_FILE, listsStorefront, STOREFRONT_SITEMAP, STOREFRONT_TEXT_PREFIX, storefrontPaths } from './storefront';
import { CART_CONTENTS_FILE, CART_DRAWER_FILE, CART_ENDPOINT_FILE, CART_PAGE_FILE, CART_TEXT_KEYS, SHOPIFY_CART_CSS, SHOPIFY_CART_FILE, SHOPIFY_CART_JS, cartConfigJs, cartContentsSvelte, cartDrawerSvelte, cartEndpointJs, cartPageSvelte, keepsCartOnServer, sellsOnline } from './shopify-cart';
import { MARKET_ENDPOINT_FILE, MARKET_SELECTOR_FILE, SHOPIFY_MARKET_CSS, SHOPIFY_MARKET_FILE, SHOPIFY_MARKET_JS, marketConfigJs, marketEndpointJs, marketSelectorSvelte } from './shopify-market';
import { isShopifyConnection, shopifyBindingProblem, type ShopifyBinding, type ShopifyConnection } from '@shared/shopify/connection';
import { isVideoValue, parseVideoUrl, videoAssetPath } from '@shared/video';
import { APPEAR_FILE, appearJs, siteAppearCss, siteEntrances, usesAppear } from './appear';
import { PARALLAX_CSS, PARALLAX_HOST_CLASS, parallaxLayerMarkup, setsParallax, whereMoving } from './parallax';
import { MOTION_FILE, motionHelpers, motionJs, siteMotionCss, usesMotion } from './motion';
import { THEME_TOGGLE_CSS, THEME_TOGGLE_FILE, themeBootstrap, themeStorageKey, themeToggleJs, usesThemeToggle } from './color-scheme';
import { LANGUAGE_SELECTOR_CSS, LANGUAGE_SELECTOR_MARKUP, languageChoice, type LanguageChoice } from './language-selector';
// static-pages imports this module too: only its functions are used here, at generation time, never while loading.
import { HEADER_MENU_SCRIPT, HYDRATED_PAGE_JS, STATIC_HTML_DATA, STATIC_PAGE_JS, staticHeaderPageIds, staticPageIds, staticPageModule } from './static-pages';
import { generateWebManifest, siteColors, HEAD_ASSET, HEAD_ASSET_SCRIPT, siteIconLinks, themeColorMeta } from './site-icons';
import { WEB_MANIFEST } from '@shared/site-icons';
import { SO_STAGGER_ATTR, childLists, elementKind, entranceCapable, entranceModifiers, isEmptyLayout, liveShell, shellMenus } from '@engine/tree';
import { menuItems } from '@engine/header-order';
import { rendersAsShipped } from '@engine/shipped-copy';
import { shellLanguage, shellLanguages, shellMarkFor, shownShellRoots } from '@shared/shell-languages';
import { languageSwitch, type LanguageSwitch } from './language-switcher';
// checks imports this module too: only its functions are used here, at generation time, never while loading.
import { codeImageProp, eagerCodeImage, evaluate, firstSectionImages, notFoundSectionRoutes, shippedCode } from './checks';
import { webMcpOn } from '@shared/webmcp';
import { siteGlobalCss } from '@shared/site-code';
import { linkEventsScript } from './link-events';
import { CONSENT_BANNER, CONSENT_CSS, CONSENT_KEYS, CONSENT_SETTINGS, CONSENT_TEMPLATE_ID, consentPolicy, consentScript, consentStorageKey, publishedHeadParts, showsConsent } from './privacy-consent';
import { consentDenials, integrationCookies } from '@shared/integrations';
import { verificationHead } from '@shared/site-verification';
import { adaptedForm, declaresFormTool, formTool, pageToolNames, shellToolNames, showsSiteSearch, WEBMCP_SEARCH_FILE, webMcpSearchJs } from './webmcp';
import { BREADCRUMB_CONTEXT, documentTrail, graphScript, inGenerationRun, perRun, searchPageRoute, searchPageRoutes, treeShowsBreadcrumb } from './structured-data';
import type { TrailStep } from './seo-graph';
import { RSS_HREF, RSS_PATH, collectionFeedLink, collectionFeedPath, feedCollectionIds, feedLink, hasSiteFeed, generateCollectionRssFeed, generateRssFeed } from './rss';
import { siteTwitterHandle } from '@shared/site-identity';

export interface GenerateOptions {
  instrument?: boolean;
  /**
   * The editor's isolated component preview only (Component Studio, with `instrument`): the definition whose UI state
   * the studio previews. Its dialogs and drawers whose state is at the open value show in place while editing, as one
   * the author shows does, so they are on the canvas to select and style. Every other design (a component placed
   * inside it, a page's placements) keeps the author's own Show to edit.
   */
  previewOpen?: string;
  /** Sample products in the shop components, also in a block drawn outside its section: a pack's thumbnails and a component's isolated preview. */
  shopSamples?: boolean;
}

export type FileMap = Map<string, string>;

export const GEN_ROOT = 'src/lib/siteorigin';
export const GENERATED_DIR = `${GEN_ROOT}/generated`;
export const RUNTIME_DIR = `${GEN_ROOT}/runtime`;
export const STYLES_DIR = `${GEN_ROOT}/styles`;
export const CUSTOM_DIR = `${GEN_ROOT}/custom`;
/** The Shopify Storefront library (src/shared/shopify/), while the site is connected to a store (#3217). */
export const SHOPIFY_DIR = `${GEN_ROOT}/shopify`;
/** The first line of each file of the Shopify library in a website. */
const SHOPIFY_NOTE = '// Generated by SiteOrigin Builder. Do not edit: changes are overwritten.\n';
/** Whether the site sells from a Mock.shop demo store: a connection that can be used, to one of Shopify's demo catalogues. */
export const isShopifyDemo = (state: ProjectState): boolean => isShopifyConnection(state.site.shopify) && state.site.shopify.mode === 'mock';
/** What every page of a demo store's website says, at its top (#3218), and the tag that says it to a machine. */
export const SHOPIFY_DEMO_NOTE =
  '<p class="so-shopify-demo" role="note" data-siteorigin-shopify="demo" style="margin:0;padding:0.5rem 1rem;background:#1f2937;color:#fff;font:600 0.875rem/1.4 system-ui,sans-serif;text-align:center">Demo store: these products are Shopify’s samples, and nothing here can be bought.</p>';
export const SHOPIFY_DEMO_META = '<meta name="siteorigin:shopify" content="demo" />';
/** The site's Shopify connection, for the website's own code, while it has one that can be used (#3218). */
export const SHOPIFY_STORE_FILE = `${GEN_ROOT}/shopify-store.ts`;

/** The store file's text: the connection as the project keeps it, which never holds a private token. */
export function shopifyStoreTs(connection: ShopifyConnection): string {
  return `${SHOPIFY_NOTE}// The Shopify store the site sells from (Site settings > Shopify, saved in siteorigin/site.json). A private token is never
// here: a server reads the store's from its environment (SHOPIFY_STOREFRONT_PRIVATE_TOKEN).
import type { ShopifyConnection } from './shopify/index';

export const SHOPIFY_CONNECTION: ShopifyConnection = ${JSON.stringify(connection, null, '\t')};
`;
}
/** The theme's font files, copied from its pack, and their licences. */
export const FONTS_DIR = `${GEN_ROOT}/fonts`;

/**
 * A page's or entry's link to its Markdown copy, which sits beside its index.html: relative, so it holds under any
 * sub-path and in the editor's preview, wherever the public URL points.
 */
export const MARKDOWN_ALTERNATE = `\t<link rel="alternate" type="text/markdown" href="./${MARKDOWN_MIRROR_FILE}" />`;

export const HEADER_NOTE = (source: string) =>
  `<!-- Generated by SiteOrigin Builder from ${source}. Changes made here are detected and preserved, but are not read back into the editor. -->\n`;

/** An ID written the usual way: lowercase letters and digits, with single dots and dashes between them. */
const PLAIN_DEF_ID = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
/**
 * The name a definition's generated file and classes take from its ID, a different one for every ID (#3799): themes
 * mixed on one site may name components that differ only in punctuation or case. A usual ID reads as itself, a dot
 * as `-` and a dash as `_`; any other is spelled out whole, its UTF-8 bytes as one base-36 number after `x-_`, which no
 * usual ID's name contains. Either way the name starts and ends with a letter or digit and never doubles `-` or `_`,
 * so the `__` before a node and the `--` before a variant or size in a class stay unambiguous.
 */
export function defKey(defId: string): string {
  if (PLAIN_DEF_ID.test(defId)) return defId.replace(/[.-]/g, (c) => (c === '.' ? '-' : '_'));
  let n = BigInt(1);
  for (const b of new TextEncoder().encode(defId)) n = n * BigInt(256) + BigInt(b);
  return `x-_${n.toString(36)}`;
}
export function defFile(def: ComponentDefinition): string {
  if (def.kind === 'code' && def.sourcePath) return def.sourcePath;
  return `${GENERATED_DIR}/${defKey(def.id)}.svelte`;
}
/**
 * The design whose generated file a code component is, edited outside the app and converted (`generatedFrom`): its
 * placements give it what they give that design's file, and its styles are that design's. Undefined for any other
 * component, and once the design is gone (the code is then called as code).
 */
export function designCalled(state: Pick<ProjectState, 'components'>, def: ComponentDefinition | undefined): ComponentDefinition | undefined {
  if (def?.kind !== 'code' || !def.generatedFrom || !Object.hasOwn(state.components, def.generatedFrom)) return undefined;
  const design = state.components[def.generatedFrom];
  return design.kind === 'managed' && design.tree ? design : undefined;
}
/** Whose part `partId` of a placement is, for its styles: the design's (see designCalled), or the code's own when only the code has it. */
function calledFor(placed: ComponentDefinition, design: ComponentDefinition | undefined, partId: string): ComponentDefinition {
  return design && (partId === 'root' || Object.hasOwn(design.parts, partId)) ? design : placed;
}
/**
 * The copy of a contact form's code that declares its WebMCP tool (generator/webmcp.ts), beside the theme's generated
 * components whatever folder the form's own code is in: both are one folder below the library, so its imports lead
 * where they did. Written only while the site declares tools.
 */
export function webMcpFormFile(def: ComponentDefinition): string {
  return `${GENERATED_DIR}/${defKey(def.id)}.webmcp.svelte`;
}
/** Import identifiers come from the definition ID, so they are always valid whatever the display name is. */
function importName(def: ComponentDefinition): string {
  // `_` doubled and `-` as `_` keep it one per definition, as defKey is: its names never hold `_-` or a doubled separator.
  return `C_${defKey(def.id).replace(/[_-]/g, (c) => (c === '_' ? '__' : '_'))}_${stableHash(def.id)}`;
}
export function relImport(fromFile: string, toFile: string): string {
  const from = fromFile.split('/').slice(0, -1);
  const to = toFile.split('/');
  let i = 0;
  while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
  const up = from.length - i;
  const rel = [...Array(up).fill('..'), ...to.slice(i)].join('/');
  return rel.startsWith('.') ? rel : `./${rel}`;
}
/**
 * A JavaScript literal for generated Svelte. `<` is escaped so that text such as "</script>" can never end
 * the surrounding <script> element early.
 */
export const js = (v: unknown) => JSON.stringify(v ?? null).replace(/</g, '\\u003c');
const attrJs = (v: unknown) => `{${js(v)}}`;

/**
 * A property's stored value as generated code. A copyright line that says `{year}` reads the year when the site is
 * built or shown (#828): plain JavaScript in the property's value, so the site needs nothing of the Builder for it.
 */
function valueExpr(propName: string, schema: PropSchema, value: unknown, ctx: ResolveContext): string {
  const parts = propName === COPYRIGHT_PROP && schema.type === 'string' && typeof value === 'string' ? copyrightYearParts(value) : null;
  // `globalThis` so that a property the design names `Date` cannot stand in for the clock.
  return parts ? `${js(parts[0])} + new globalThis.Date().getFullYear() + ${js(parts[1])}` : js(resolveValue(schema, value, ctx));
}

const RESERVED_WORDS = new Set(
  (
    'break case catch class const continue debugger default delete do else enum export extends false finally for function if import in ' +
    'instanceof new null return super switch this throw true try typeof var void while with yield let static implements interface ' +
    'package private protected public await async of arguments eval undefined NaN Infinity'
  ).split(' ')
);
/** Names a generated managed component declares itself. Properties never use them as local variables. */
const INTERNAL_LOCALS = new Set(['variant', 'className', 'so_o', 'so_oi', 'so_id', 'so_appear', 'so_appear_from', 'so_appear_delay', 'so_stagger', 'so_eager', 'so_pages', 'so_editing', 'globalThis', '__so', '__so_at', 'has', 'isDate', 'uid', 'children', 'SoImage', 'SoLink', 'SoRichText', 'SoIcon', 'SoAction', 'SoCarousel', 'richParagraphs', 'thumbnail', 'stepState', 'tabKey', 'activeItem', 'stepItem', 'itemKey', 'filterKey', 'filterCategories', 'so_text', 'so_fill', 'so_visitorText', 'so_rememberSearch', 'overlayOpen', 'overlayDismissal', 'overlayClosed', 'beforeNavigate', 'so_previewing', 'SoBrowse', 'so_address', 'browseAddress', 'so_bar', 'so_more', 'so_matches', 'so_m', 'so_e', 'so_i', 'soOnDay', 'soPickOnDay', 'soToday', 'soBuiltOn']);
/**
 * Svelte's runes, by the name a local would hide them under: a property local named `state` would make `$state(...)`
 * read it as a store, so properties never take these names as locals either.
 */
const RUNE_NAMES = new Set(['state', 'derived', 'effect', 'props', 'bindable', 'inspect', 'host']);
/** Prop keys a generated managed component already receives; a property with one of these names is renamed. */
const INTERNAL_KEYS = new Set(['class', 'variant', 'so_o', 'so_oi', 'so_id', 'so_appear', 'so_appear_from', 'so_appear_delay', 'so_stagger', 'so_eager', 'so_pages', '__so', '__so_at', 'children']);

/**
 * The key a managed component's property is passed under (instance attribute and `$props()` key). Names the
 * component already uses for itself are renamed, avoiding the names of the definition's other properties.
 */
export function propKey(def: ComponentDefinition, name: string): string {
  if (def.kind !== 'managed' || !(INTERNAL_KEYS.has(name) || name.startsWith('slot_') || name.startsWith('variant_'))) return name;
  let key = `prop_${name}`;
  while (Object.hasOwn(def.properties, key)) key = `prop_${key}`;
  return key;
}

/** Local variable names for a managed component's properties: valid, not reserved, unique and collision-free. */
export function propLocals(def: ComponentDefinition): Map<string, string> {
  const out = new Map<string, string>();
  const taken = new Set<string>();
  for (const name of Object.keys(def.properties).sort()) {
    let local = /^[a-zA-Z_$][\w$]*$/.test(name) ? name : `_${name.replace(/[^\w$]/g, '_')}`;
    if (RESERVED_WORDS.has(local) || INTERNAL_LOCALS.has(local) || RUNE_NAMES.has(local) || /^(\$|slot_|so_given_|variant_|so_slot_|so_children_|so_state_|so_filter_|so_dialog_|so_opener_|so_overlay_|so_rows_|so_all_|so_pick_|so_browse_|so_matches_|so_listing_|C_|item\d*$)/.test(local)) local = `prop_${local.replace(/^\$/, '_')}`;
    let unique = local;
    for (let i = 2; taken.has(unique); i++) unique = `${local}_${i}`;
    taken.add(unique);
    out.set(name, unique);
  }
  return out;
}

/** A Svelte attribute for a component prop; names that cannot be written as attributes are spread. */
function propAttr(key: string, expr: string): string {
  return /^[a-zA-Z_$][\w$-]*$/.test(key) ? `${key}={${expr}}` : `{...{ ${js(key)}: ${expr} }}`;
}

/** Property access on a repeated item. */
function itemField(itemVar: string, field: string): string {
  return /^[a-zA-Z_$][\w$]*$/.test(field) ? `${itemVar}.${field}` : `${itemVar}[${js(field)}]`;
}

// ---------------------------------------------------------------------------
// Value resolution
// ---------------------------------------------------------------------------

export interface ResolveContext {
  state: ProjectState;
  /** The value goes to a code component, which takes each rich text property in the form it declares. */
  forCode?: boolean;
  /** The collection entry whose page is being written: an entry feed there defaults to its collection and leaves it out. */
  entry?: { collectionId: string; entryId: string };
  /** The archive page being written: the collection whose page it is, and the entries it lists, in order. */
  archive?: { collectionId: string; entryIds: readonly string[] };
}

/**
 * The rows a computed list holds where it is placed (see shared/entry-feed.ts), `query` being what the placement
 * chose. In a cached run the rows are worked out once per state, so a page depends on the rows it lists and not on
 * every entry of the project.
 */
function placedRows(ctx: ResolveContext, schema: Pick<ListProp, 'feed' | 'max'>, query?: EntryQuery): Array<Record<string, unknown>> {
  if (schema.feed !== 'entries') return [];
  const q = query ?? NO_QUERY;
  const limit = feedLimit(schema);
  const max = Number.isFinite(limit) ? limit : undefined;
  const entry = ctx.entry;
  const key = `entryRows:${entryQueryKey(q, max)}:${entry ? `${entry.collectionId}/${entry.entryId}` : ''}`;
  // One for each entry's page a layout's feed is on, each reading its whole collection: worked out for every state.
  return derived(ctx.state, key, (s) => feedRows(s, { feed: 'entries', ...(max !== undefined ? { max } : {}) }, { entry, query: q }), { opaque: true });
}

/**
 * An email target as a valid mailto: URL. Addresses are percent-encoded (keeping "@", "+" and the commas between
 * recipients readable); an optional ?subject=… keeps its existing escapes and gains the ones it is missing.
 */
export function encodeMailto(target: string): string {
  const q = target.indexOf('?');
  const address = (q < 0 ? target : target.slice(0, q)).trim();
  const encoded = encodeURIComponent(address).replace(/%40/g, '@').replace(/%2B/g, '+').replace(/%2C/g, ',');
  if (q < 0) return encoded;
  const query = target.slice(q + 1).replace(/%(?![0-9a-f]{2})/gi, '%25').replace(/[\s"<>#]/g, (c) => encodeURIComponent(c));
  return `${encoded}?${query}`;
}

/** Every category's and tag's archive address, worked out once per run outside a cached one too: every post's terms read it. */
function termArchiveRoutesOf(state: ProjectState): Record<string, string> {
  if (isTracked(state)) return termArchiveRoutes(derived(state, 'archivePages', archivePages));
  return perRun(state, 'termArchiveRoutes', (s) => termArchiveRoutes(archivePages(s)));
}

/**
 * A link as the site's components take it: where it goes, whether it opens a new tab, a document's download name,
 * and `rel` (the whole attribute, security tokens first) only when the author declared a relationship, so a link
 * without one is the object it always was and each component adds `noopener noreferrer` for a new tab itself. A link
 * whose clicks are counted has `event` (see ResolvedLink), which the anchor carries as LINK_EVENT_ATTR.
 */
export function resolveLink(link: LinkValue | null | undefined, ctx: ResolveContext): ResolvedLink | null {
  // A destination that is not text (a hand edit, a theme pack's layout) goes nowhere rather than failing the build.
  if (!link || link.type === 'none' || !link.target || typeof link.target !== 'string') return null;
  let href = '';
  switch (link.type) {
    case 'document': {
      // The file itself, from the site's own folder, saved under the name it was imported with.
      const doc = Object.hasOwn(ctx.state.assets.assets, link.target) ? ctx.state.assets.assets[link.target] : undefined;
      if (doc?.kind !== 'document' || typeof doc.file !== 'string' || !doc.file.startsWith('static/')) return null;
      return counted({ href: '/' + doc.file.slice('static/'.length), download: downloadName(doc) }, link);
    }
    case 'page': {
      const page = ctx.state.pages[link.target];
      if (!page) return null;
      href = page.route + (link.anchor ? `#${link.anchor}` : '');
      break;
    }
    case 'url':
      if (!/^https?:\/\//i.test(link.target)) return null;
      href = link.target;
      break;
    case 'email':
      href = `mailto:${encodeMailto(link.target)}`;
      break;
    case 'tel':
      // A number saved before numbers needed three digits dials nothing: it shows its words alone.
      // Nor does one that is only a country code and its trunk zero ("+358 (0)").
      if (!isTelephone(link.target) || !isTelephone(dialString(link.target))) return null;
      href = `tel:${dialString(link.target)}`;
      break;
    case 'anchor':
      href = `#${link.target.replace(/^#/, '')}`;
      break;
    case 'entry': {
      // An entry's page, at its current address: a link to an entry the site does not publish shows its words alone.
      const found = findEntry(ctx.state, link.target);
      if (!found || !isEntryPath(found.collection, found.entry)) return null;
      href = entryRoute(found.collection, found.entry)! + (typeof link.query === 'string' && link.query.startsWith('?') ? linkQuery(link.query) : '');
      break;
    }
    case 'collection': {
      // A category's or tag's archive, at its current address, while it has one (an entry's linked terms); otherwise
      // its words alone.
      if (link.term) {
        const terms = derived(ctx.state, 'termArchiveRoutes', termArchiveRoutesOf);
        const key = termArchiveKey(link.target, link.term);
        if (!Object.hasOwn(terms, key)) return null;
        href = terms[key];
        break;
      }
      // The first page of the collection's list, at its current address: one the website has no index for shows its
      // words alone, as a link to an entry it does not publish does.
      const routes = derived(ctx.state, 'collectionIndexRoutes', collectionIndexRoutes);
      if (!Object.hasOwn(routes, link.target)) return null;
      href = routes[link.target];
      break;
    }
    case 'feed':
      // The site's RSS feed, at its address on this site so Preview opens the one it builds (#3139), while the site has
      // one: without a Public URL, or with no published entry listed in it, there is no feed, and the link shows its
      // words alone.
      if (link.target !== RSS_HREF || !hasSiteFeed(ctx.state)) return null;
      href = RSS_HREF;
      break;
    case 'storefront': {
      // A page of the storefront (#3219), while the website has one: its words alone without a store it can reach.
      const path = isShopifyConnection(ctx.state.site.shopify) ? storefrontPath(link.target) : null;
      if (!path) return null;
      href = path;
      break;
    }
  }
  const rels = linkRels(link);
  const out: ResolvedLink = link.newTab ? { href, newTab: true } : { href };
  if (rels.length) out.rel = relAttribute(link.newTab, rels);
  return counted(out, link);
}

/** A resolved link with `event` when its clicks are counted (LinkValue.count): the name, or "" for its own words. */
function counted(out: ResolvedLink, link: LinkValue): ResolvedLink {
  const count = linkCount(link);
  return count ? { ...out, event: count.event ?? '' } : out;
}

/**
 * An audio property's value as a code component takes it (#1945): the address its player plays and, for a library
 * recording, the name a download of it is saved under. A library recording is its file in the site, root-relative
 * ("/assets/interview-1a2b3c4d.m4a", which the component puts under the site's base path), while it is a recording
 * in Assets; one that has gone plays nothing. A pasted address reaches the code only when it is an https:// one.
 * Nothing to play is null.
 */
export function resolveAudio(value: unknown, ctx: Pick<ResolveContext, 'state'>): ResolvedAudio | null {
  if (!isAudioValue(value)) return null;
  if ('assetId' in value) {
    const a = Object.hasOwn(ctx.state.assets.assets, value.assetId) ? ctx.state.assets.assets[value.assetId] : undefined;
    const src = audioAssetPath(a);
    return src ? { src, download: downloadName(a!) } : null;
  }
  const url = value.url.trim();
  return url && !audioUrlProblem(url) ? { src: url } : null;
}

/**
 * The name a visitor's download is saved under: the file the document (or recording) was imported from, else its
 * library name, with the stored file's extension. Characters file systems refuse are left out.
 */
export function downloadName(doc: AssetRecord): string {
  const ext = /\.[a-z0-9]+$/i.exec(doc.file)?.[0] ?? '';
  const clean = (s: unknown) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, ' ').replace(/\s+/g, ' ').trim() : '');
  const noun = doc.kind === 'audio' ? 'recording' : 'document';
  // Cut to length first, so the end of a cut name is checked as the rest is.
  let base = (clean(doc.originalName).replace(/\.[a-z0-9]+$/i, '') || clean(doc.name) || noun).slice(0, 120);
  // A name shaped like a stored file's ("guide-1a2b3c4d") would make the website build keep that file for it.
  if (/^[a-z0-9-]*-[a-f0-9]{8}$/i.test(base)) base = base.replace(/-/g, ' ');
  // Nor may one hold a stored file's name inside it ("interview-1a2b3c4d.mp3 (edited)"): a page names its download
  // even where the download is not offered.
  base = base.replace(/(?<=[a-z0-9])-(?=[a-f0-9]{8}(?![a-z0-9]))/gi, ' ');
  return `${base.replace(/[. ]+$/, '') || noun}${ext.toLowerCase()}`;
}

/** A WebP or AVIF set of a picture's copies, as a page's <picture> offers it before the picture's own format. */
export interface ImageSource {
  type: string;
  srcset: string;
}

/**
 * A library image's copies as a page offers them (see renderVariants): `srcset`, the copies in its own format with the
 * original at its full width, for its <img>; and `sources`, its WebP and AVIF sets, best first, for the <source>s of a
 * <picture>. Each set lists each width once, narrowest first, the original at its own width. A modern set is offered
 * only when it reaches the picture's full width, so a wide screen never gets a smaller picture than the <img> would
 * give it. A picture's own format is a source only while another follows it (an AVIF's, before its WebP set); the
 * <img> offers it otherwise. An image whose record lists only copies in its own format (as every image imported
 * before WebP and AVIF copies were made does) gets the srcset it always had, and no sources.
 */
export function pictureSets(asset: AssetRecord): { srcset?: string; sources: ImageSource[] } {
  const own = asset.mime;
  const full = asset.width;
  if (typeof full !== 'number' || !Number.isInteger(full) || full <= 0 || !Array.isArray(asset.variants) || !asset.variants.length) return { sources: [] };
  const url = (file: string) => `/${file.replace(/^static\//, '')}`;
  const sets = new Map<string, Map<number, string>>();
  const add = (mime: string, width: number, file: string) => {
    const set = sets.get(mime) ?? sets.set(mime, new Map()).get(mime)!;
    if (!set.has(width)) set.set(width, url(file));
  };
  add(own, full, asset.file);
  // A width a browser would not read, or one wider than the picture itself, is no copy of it.
  for (const v of asset.variants) {
    const mime = copyMime(v?.file);
    if (mime && Number.isInteger(v.width) && v.width > 0 && v.width <= full) add(mime, v.width, v.file);
  }
  const listed = (set: Map<number, string>) =>
    [...set]
      .sort(([a], [b]) => a - b)
      .map(([w, u]) => `${u} ${w}w`)
      .join(', ');
  const ownSet = sets.get(own)!;
  const sources: ImageSource[] = MODERN_FORMATS.flatMap((type) => {
    const set = sets.get(type);
    return set?.has(full) ? [{ type, srcset: listed(set) }] : [];
  });
  while (sources.at(-1)?.type === own) sources.pop();
  return { ...(ownSet.size > 1 ? { srcset: listed(ownSet) } : {}), sources };
}

export function resolveImage(img: ImageValue | null | undefined, ctx: ResolveContext) {
  if (!img) return null;
  const asset = img.assetId ? ctx.state.assets.assets[img.assetId] : undefined;
  const out: Record<string, unknown> = { src: asset ? '/' + asset.file.replace(/^static\//, '') : null, alt: img.alt ?? '' };
  if (asset?.width) out.width = asset.width;
  if (asset?.height) out.height = asset.height;
  if (asset) {
    const { srcset, sources } = pictureSets(asset);
    if (srcset) out.srcset = srcset;
    if (sources.length) out.sources = sources;
  }
  if (img.decorative) out.decorative = true;
  return out;
}

/**
 * A video property's value as a code component takes it (#1899): the address its VideoPlayer reads. A library video is
 * its file in the site, root-relative ("/assets/tour-1a2b3c4d.mp4", which the player puts under the site's base path),
 * while it is a video in Assets; one that has gone plays nothing. A pasted address reaches the code as written, so the
 * editor's player can say why one it can't play shows nothing, except a path in the site: only a library video may
 * name one, so the file it plays is counted as used.
 */
export function resolveVideo(value: unknown, ctx: Pick<ResolveContext, 'state'>): string {
  if (!isVideoValue(value)) return '';
  if ('assetId' in value) return videoAssetPath(Object.hasOwn(ctx.state.assets.assets, value.assetId) ? ctx.state.assets.assets[value.assetId] : undefined) ?? '';
  const url = value.url.trim();
  return parseVideoUrl(url) || !url.startsWith('/') ? url : '';
}

/**
 * Rich text ready to render: page links become their current routes, and a link that cannot resolve is plain text.
 * A picture in an article becomes the image to show (a placeholder when it is no longer a library image) and its caption.
 */
export function resolveRichText(value: unknown, ctx: ResolveContext, plainAs?: RichListType) {
  const spans = (list: RichSpan[]) =>
    list.map(({ link, ...s }) => {
      const resolved = link ? resolveLink(link, ctx) : null;
      return resolved ? { ...s, link: resolved } : s;
    });
  return toRichText(value, plainAs).map((b) => {
    if (isImageBlock(b)) {
      const asset = Object.hasOwn(ctx.state.assets.assets, b.assetId) ? ctx.state.assets.assets[b.assetId] : undefined;
      const image = resolveImage({ assetId: asset?.kind === 'image' ? b.assetId : null, alt: b.alt, ...(b.decorative ? { decorative: true } : {}) }, ctx);
      return { type: b.type, image, ...(b.caption ? { caption: b.caption } : {}) };
    }
    // Each run's links resolved to where they go now, the block's shape (a table's cells, a list's depth) kept.
    return mapRuns(b, spans as unknown as (run: RichSpan[]) => RichSpan[]);
  });
}

/**
 * A table as a component shows it: each column's ID, name and alignment (`center` or `end`; none at the start), and each row's
 * cells by column ID, as spans whose links are their current destinations (`{ href, newTab?, rel?, download? }`). A
 * link that goes nowhere now (a page made a draft, say) leaves its words. A damaged saved value shows what it can.
 */
export function resolveTable(value: unknown, ctx: ResolveContext): ResolvedTableValue {
  const t = value && typeof value === 'object' && !Array.isArray(value) ? (value as { columns?: unknown; rows?: unknown }) : {};
  const entry = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  // A column at the start says nothing: a table without links reaches code as it is stored.
  const columns = (Array.isArray(t.columns) ? t.columns : [])
    .filter((c): c is Record<string, unknown> & { id: string } => entry(c) && typeof c.id === 'string')
    .map((c) => {
    const align = columnAlign(c);
    return { id: c.id, label: typeof c.label === 'string' ? c.label : '', ...(align === 'start' ? {} : { align }) };
  });
  const rows = (Array.isArray(t.rows) ? t.rows : []).filter(entry).map((r) => ({
    id: typeof r.id === 'string' ? r.id : '',
    cells: Object.fromEntries(
      columns.map((c) => [
        c.id,
        cellSpans(entry(r.cells) && Object.hasOwn(r.cells, c.id) ? r.cells[c.id] : []).map(({ link, ...s }) => {
          const resolved = link ? resolveLink(link, ctx) : null;
          return resolved ? { ...s, link: resolved } : s;
        })
      ])
    )
  }));
  return { columns, rows };
}

/**
 * Whether a code component receives a rich text property or list field as blocks, declared with `codeForm`, for its
 * RichText helper to render with links, lists and headings. Otherwise it gets the paragraph strings code components
 * have always been given.
 */
export const codeTakesBlocks = (schema: PropSchema | undefined): boolean => schema?.type === 'richtext' && schema.codeForm === 'blocks';

/** The rich text fields of a list a code component takes as paragraph strings. */
const paragraphFields = (schema: PropSchema): string[] => (schema.type === 'list' || schema.type === 'object' ? Object.entries(schema.fields).filter(([, f]) => f.type === 'richtext' && !codeTakesBlocks(f)).map(([k]) => k) : []);

export function resolveValue(schema: PropSchema | undefined, value: unknown, ctx: ResolveContext, query?: EntryQuery): unknown {
  if (!schema) return value;
  switch (schema.type) {
    case 'link':
      return resolveLink((value as LinkValue) ?? schema.default, ctx);
    case 'image':
      return resolveImage((value as ImageValue) ?? schema.default, ctx);
    case 'video':
      return resolveVideo(value ?? schema.default, ctx);
    case 'audio':
      return resolveAudio(value ?? schema.default, ctx);
    case 'richtext':
      return ctx.forCode && !codeTakesBlocks(schema)
        ? richTextToParagraphs(toRichText(value ?? schema.default, schema.plainAs))
        : resolveRichText(value ?? schema.default, ctx, schema.plainAs);
    case 'list': {
      // A computed list holds what a collection's entries give it where it is placed, whatever is stored: what its
      // placement's `query` chose.
      const items: Array<Record<string, unknown>> = schema.feed
        ? placedRows(ctx, schema, query)
        : Array.isArray(value)
          ? value
          : schema.default;
      return items.map((raw: Record<string, unknown>) => {
        // A page list's empty fields show the linked page's own values, as they are when the site is generated.
        const it = effectiveItem(ctx.state, schema, raw);
        const out: Record<string, unknown> = { id: it.id };
        for (const [k, f] of Object.entries(schema.fields)) out[k] = resolveValue(f, it[k] ?? f.default, ctx);
        return out;
      });
    }
    case 'table':
      return resolveTable(value ?? schema.default, ctx);
    case 'number':
      return typeof value === 'number' ? value : Number(value ?? schema.default);
    case 'boolean':
      return typeof value === 'boolean' ? value : schema.default;
    case 'object': {
      // Each field as a property of its type shows it: a page link as its address, rich text as its blocks.
      const v = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : schema.default;
      const out: Record<string, unknown> = {};
      for (const [k, f] of Object.entries(schema.fields)) out[k] = resolveValue(f, Object.hasOwn(v, k) ? v[k] : Object.hasOwn(schema.default, k) ? schema.default[k] : f.default, ctx);
      return out;
    }
    case 'token': {
      // A token choice is the token's CSS variable, so a placement follows later edits to the token itself.
      const ref = value && typeof value === 'object' && typeof (value as { token?: unknown }).token === 'string' ? (value as { token: string }).token : schema.default.token;
      return `var(${tokenVar(ref)})`;
    }
    case 'shopify': {
      // Only what a binding holds, and only one of the property's kind: a hand edit's anything else is nothing chosen.
      const b = value as ShopifyBinding | null | undefined;
      return b && shopifyBindingProblem(b) === null && b.kind === schema.bindingKind ? { kind: b.kind, connectionId: b.connectionId, id: b.id, handle: b.handle } : null;
    }
    default:
      return value ?? schema.default;
  }
}

/** A list as one holding the items it is given: a connected list that would fill itself shows the collection's entries. */
const ownItems = (schema: PropSchema): PropSchema => (schema.type === 'list' && schema.feed ? { ...schema, feed: undefined } : schema);

export function resolveInstanceProps(def: ComponentDefinition, node: InstanceNode, ctx: ResolveContext): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const rctx = def.kind === 'code' ? { ...ctx, forCode: true } : ctx;
  const query = entryQuery(def.properties, node.props);
  for (const [name, schema] of Object.entries(def.properties)) {
    // A list connected to a collection shows the entries it finds (see ./collection-loops), not its own items.
    const connected = connectedListItems(ctx.state, def, node, name, ctx);
    // A form's questions connected to a collection offer its entries (see shared/form-choice-sources.ts).
    const raw = connected ?? withChoiceSources(ctx.state, def, node, name, Object.hasOwn(node.props, name) ? node.props[name] : schema.default);
    out[name] = resolveValue(connected ? ownItems(schema) : schema, raw, rctx, query);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

/**
 * The site's tokens: the theme's and the project's own, with the project's values. The dark palette (see
 * shared/color-scheme.ts) lays its own colours over them, whether or not visitors can see it.
 */
export function effectiveTokens(state: ProjectState, scheme: PaletteScheme = 'light'): TokenDef[] {
  const theme = getTheme(state.site.themeId);
  const list: TokenDef[] = [...theme.tokens, ...state.tokens.custom];
  const light = list.map((t) => (t.id in state.tokens.overrides ? { ...t, value: state.tokens.overrides[t.id] } : t));
  return scheme === 'dark' ? withDarkPalette(light, state.tokens.darkOverrides) : light;
}

function tokenCssValue(v: TokenValue | unknown): string {
  if (v && typeof v === 'object' && 'token' in (v as object)) return `var(${tokenVar((v as { token: string }).token)})`;
  return String(v);
}

/** Text placed inside a CSS comment, which must not be able to end it. */
const inComment = (text: string) => text.replace(/\*\//g, '* /');

/** The theme's font tokens, which name the families a site's text is set in without being called font.*. */
const themeFontTokens = (state: ProjectState) => new Set(getTheme(state.site.themeId).tokens.filter((t) => t.group === 'font').map((t) => t.id));

const USED_FONTS = 'fonts';
/** The theme fonts this site uses, which the editor copies into the project from the theme's pack. */
function usedFonts(state: ProjectState) {
  // Any string in any document may name a font: a file that depends on the answer, not on every document. Its reads
  // are every document whole, so it is searched for every state (each frozen document once, usedPackFonts).
  return derived(state, USED_FONTS, (s) => usedPackFonts(s, effectiveTokens(s).map((t) => t.value)), { opaque: true });
}

/** The pack files a site needs beside its generated source: project path → the file inside the theme's pack. */
export interface PackFileCopy {
  path: string;
  pack: string;
  file: string;
}

/**
 * Binary files the generated source refers to: the faces of every theme font the site uses. They come byte for
 * byte from the theme's pack, so the editor copies them rather than generating them. With the `cache` a run over this
 * very state used, the fonts it worked out for the state are taken as they are, rather than worked out again.
 */
export function packFileCopies(state: ProjectState, cache?: GenerationCache): PackFileCopy[] {
  const pack = getTheme(state.site.themeId).id;
  const fonts = cache?.derivedFor<ReturnType<typeof usedFonts>>(websiteState(state), USED_FONTS) ?? usedFonts(state);
  return fonts.flatMap((f) => f.faces.map((face) => ({ path: `${FONTS_DIR}/${face.file.slice('fonts/'.length)}`, pack, file: face.file })));
}

/** @font-face rules for the theme fonts the site uses, served from the copies under FONTS_DIR. */
function packFontFaceCss(state: ProjectState): string {
  const fonts = usedFonts(state);
  if (!fonts.length) return '';
  const rules = fonts.flatMap((f) =>
    f.faces.map(
      (face) =>
        `@font-face {\n\tfont-family: '${f.family}';\n\tfont-style: ${face.style};\n\tfont-display: swap;\n\tfont-weight: ${face.weight};\n\tsrc: url('../fonts/${face.file.slice('fonts/'.length)}') format('${face.format}');${face.unicodeRange ? `\n\tunicode-range: ${face.unicodeRange};` : ''}\n}`
    )
  );
  return `/* Fonts from the ${inComment(getTheme(state.site.themeId).name)} theme. Licences: ../fonts/NOTICE.txt */\n${rules.join('\n')}\n\n`;
}

/** The range of a face that covers basic Latin, the space among it: a page showing the family loads that file whatever its language. */
const BASIC_LATIN_RANGE = /(^|,)\s*U\+0000-00FF\s*(,|$)/i;
/** The heading styles whose fonts a page's first view shows: the hero's display heading, and the main heading. */
const HEADING_STYLES = ['text.display', 'text.h1'];

/** Whether a face's weight (`400`, or a variable range such as `100 900`) draws `weight`. */
function faceDraws(face: { weight: string }, weight: number): boolean {
  const [low, high = low] = face.weight.trim().split(/\s+/).map(Number);
  return weight >= low && weight <= high;
}

/**
 * The project files of the theme font faces every page loads first (#1487), which the server hook asks the browser
 * to fetch from <head> rather than once the stylesheet that names them has arrived. One file serves every page, so
 * each is a face every page shows: the body font's, which the page's body, its navigation and buttons are set in,
 * at the normal weight; and the headings', while the display heading and the main heading are set in the same face,
 * so a page with only one of them never fetches a face it does not show. Each is the upright .woff2 face covering
 * basic Latin of the family the stack leads with, the one drawing the weight where the family has several (otherwise
 * the browser draws the nearest weight from the one it has). None for a stack that leads with a system font, or with a
 * family a project font of the same name may stand in for.
 */
export function preloadFontFiles(state: ProjectState): string[] {
  const fonts = usedFonts(state);
  if (!fonts.length) return [];
  // The project's own fonts are read only for a stack that leads with a theme font, so most edits to the media
  // library leave the server hook as it is.
  let own: Set<string> | undefined;
  return firstViewFaces(state, (stack, weight) => {
    const lead = fontFamilies(stack)[0];
    const font = lead && fonts.find((f) => familyKey(f.family) === familyKey(lead));
    if (!font || (own ??= new Set(projectFontFamilies(state).map((f) => familyKey(f.family)))).has(familyKey(lead))) return undefined;
    const latin = font.faces.filter((f) => f.style === 'normal' && f.file.endsWith('.woff2') && (!f.unicodeRange || BASIC_LATIN_RANGE.test(f.unicodeRange)));
    const face = latin.find((f) => faceDraws(f, weight)) ?? (latin.length === 1 ? latin[0] : undefined);
    return face && `${FONTS_DIR}/${face.file.slice('fonts/'.length)}`;
  });
}

/** CSS reads family names without regard to case, as the font token's validation does (resolveFontStack). */
const familyKey = (family: string) => family.replace(/\s+/g, ' ').toLowerCase();

/**
 * The files `faceFor` picks for the faces every page shows first: the body font's at the normal weight, and the
 * headings' when the display heading and the main heading are set in the same face.
 */
function firstViewFaces(state: ProjectState, faceFor: (stack: string, weight: number) => string | undefined): string[] {
  const tokens = effectiveTokens(state);
  const theme = getTheme(state.site.themeId);
  const headings = HEADING_STYLES.map((id) => {
    const metrics = textMetrics(tokens, id, theme.tokens.find((t) => t.id === id)?.value);
    if (!metrics) return undefined;
    const link = linkOf(metrics.family);
    return faceFor(link ? followedText(tokens, link) : typeof metrics.family === 'string' ? metrics.family : '', metrics.weight);
  });
  const files = new Set([faceFor(followedText(tokens, 'font.body'), 400), headings.every((f) => f === headings[0]) ? headings[0] : undefined]);
  return [...files].filter((f): f is string => !!f);
}

/**
 * The project files (`static/assets/...`) of the uploaded fonts every page loads first (#2203), which app.html asks
 * the browser to fetch from <head>: the upright .woff2 file covering basic Latin of the family the body font and the
 * headings lead with, by the rules of preloadFontFiles. Only a family the site's @font-face rules carry (fontFaceCss),
 * and only when the file the browser would draw the weight with is that .woff2.
 */
export function preloadUploadedFontFiles(state: ProjectState): string[] {
  const families = projectFontFamilies(state);
  if (!families.length) return [];
  const used = fontsInUse(state, themeFontTokens(state));
  return firstViewFaces(state, (stack, weight) => {
    const lead = fontFamilies(stack)[0];
    const own = lead && families.find((f) => familyKey(f.family) === familyKey(lead));
    if (!own || !own.faces.some((a) => used[a.id])) return undefined;
    const latin = own.faces
      .filter((a) => a.font!.style === 'normal' && (!fontUnicodeRange(a) || BASIC_LATIN_RANGE.test(fontUnicodeRange(a)!)))
      .sort((x, y) => (x.file < y.file ? -1 : x.file > y.file ? 1 : 0));
    const face = latin.find((a) => faceDraws(a.font!, weight)) ?? (latin.length === 1 ? latin[0] : undefined);
    return face?.file.endsWith('.woff2') ? face.file : undefined;
  });
}

/** The licence notice of each theme font the site ships, one section per font; null when it ships none. */
function themeFontSections(state: ProjectState): string | null {
  const fonts = usedFonts(state);
  if (!fonts.length) return null;
  return fonts.map((f) => `${f.name} (${f.license})\n${'-'.repeat(f.name.length + f.license.length + 3)}\n\n${f.notice.trim()}\n`).join('\n');
}

/** The licence notices of the theme fonts the site ships, beside their files in the source. */
function generateFontNotice(state: ProjectState): string | null {
  const sections = themeFontSections(state);
  return sections && `Fonts in this folder come with the ${getTheme(state.site.themeId).name} theme.\n\n${sections}`;
}

/**
 * The licence notices of every font file the website serves (#2258), for FONT_LICENSES_FILE, which the build publishes
 * with the site: the theme's fonts, whose files the build bundles without their NOTICE.txt, then those the project
 * added from the font library. Null when it serves none.
 */
function generateFontLicenses(state: ProjectState): string | null {
  const theme = themeFontSections(state);
  const library = fontLicenseNotice(state, themeFontTokens(state));
  const parts = [theme && `Fonts this site serves that come with the ${getTheme(state.site.themeId).name} theme, with the license each comes with.\n\n${theme}`, library];
  return parts.filter((p): p is string => !!p).join('\n') || null;
}

export function generateTokensCss(state: ProjectState): string {
  // Web fonts come first, so the tokens below can name their families: the theme's, then the project's own.
  const lines: string[] = [packFontFaceCss(state) + fontFaceCss(state, themeFontTokens(state)) + '/* Site tokens. Generated from the theme defaults and siteorigin/tokens.json. */', ':root {'];
  const tokens = effectiveTokens(state);
  const theme = getTheme(state.site.themeId);
  for (const t of tokens) {
    const name = tokenVar(t.id);
    let value = t.value;
    let link = t.group === 'text' ? linkOf(value, 'text') : null;
    // A text style linked to another (by hand, or by an older version) that leads nowhere keeps the theme's metrics.
    if (link && !textLinkLeadsToText(tokens, t.id)) {
      const own = textStyleValue(tokens, t.id, theme.tokens.find((x) => x.id === t.id)?.value);
      if (!own) continue;
      (value = own as unknown as TokenValue), (link = null);
    }
    if (link) {
      // Text styles are read metric by metric, so one that follows another follows each metric.
      for (const k of ['family', 'size', 'line-height', 'weight', 'tracking', 'transform']) lines.push(`\t${name}-${k}: var(${tokenVar(link)}-${k});`);
    } else if (t.group === 'text' && value && typeof value === 'object') {
      // A stray `token` beside the metrics (written by an older version) is ignored: the metrics are the style.
      const ts = value as TextStyleValue;
      lines.push(`\t${name}-family: ${tokenCssValue(ts.family)};`);
      lines.push(`\t${name}-size: ${ts.size};`);
      lines.push(`\t${name}-line-height: ${ts.lineHeight};`);
      lines.push(`\t${name}-weight: ${ts.weight};`);
      lines.push(`\t${name}-tracking: ${ts.tracking};`);
      lines.push(`\t${name}-transform: ${ts.transform ?? 'none'};`);
    } else {
      lines.push(`\t${name}: ${tokenCssValue(t.value)};`);
    }
  }
  // A site with a dark palette says which palette each rule paints, so the browser's own controls and scrollbars match.
  const mode = colorSchemeMode(state.tokens);
  if (mode !== 'single') lines.push('\tcolor-scheme: light;');
  lines.push('}', '');
  // Values come from validated documents, but a hand-edited document must still not break out of :root.
  const css = lines.filter((l) => !l.startsWith('\t--') || safeDecl(l.slice(1, -1))).join('\n');
  return mode === 'single' ? css : css + darkPaletteCss(state, mode, tokens);
}

/**
 * The dark palette's rules: its colours on screen while the visitor's device asks for dark (`system`), or while it
 * does and the visitor has not switched to light, and whenever they have switched to dark (`toggle`, from the
 * `data-so-theme` attribute the header's switch sets). Print always takes the light palette, which every theme
 * prints in; a dark section keeps its own colours there as it always has.
 */
function darkPaletteCss(state: ProjectState, mode: 'system' | 'toggle', light: TokenDef[]): string {
  const dark = state.tokens.darkOverrides ?? {};
  const decls = ['\t\tcolor-scheme: dark;'];
  for (const t of light) {
    if (t.group !== 'color' || !Object.hasOwn(dark, t.id)) continue;
    const v = darkValue(dark[t.id]);
    // A link must name a colour token, as the light palette's do; anything else (a hand edit) is left out.
    const target = v && typeof v === 'object' ? light.find((x) => x.id === v.token) : null;
    if (v === null || (typeof v === 'object' && target?.group !== 'color') || (typeof v === 'string' && validateStyleValue('color', v))) continue;
    const decl = `${tokenVar(t.id)}: ${tokenCssValue(v)}`;
    if (safeDecl(decl)) decls.push(`\t\t${decl};`);
  }
  const block = decls.join('\n');
  const rules =
    mode === 'system'
      ? ['@media screen and (prefers-color-scheme: dark) {', '\t:root {', block, '\t}', '}']
      : ['@media screen and (prefers-color-scheme: dark) {', '\t:root:not([data-so-theme="light"]) {', block, '\t}', '}', '@media screen {', '\t:root[data-so-theme="dark"] {', block, '\t}', '}'];
  const print = ['@media print {', '\t:root {', '\t\tcolor-scheme: light;', '\t}', ...(mode === 'toggle' ? ['\t.so-theme-toggle {', '\t\tdisplay: none !important;', '\t}'] : []), '}'];
  return `/* The dark palette, from siteorigin/tokens.json. Print always uses the palette above. */\n${[...rules, ...print].join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// Style rules
// ---------------------------------------------------------------------------

/**
 * `wide` holds rules for tablet and desktop together (everything above phone width); `reduced`, the rules for
 * visitors who ask for reduced motion; `states`, the rules for each interactive state at each size.
 */
type RuleSet = {
  base: string[];
  wide: string[];
  phone: string[];
  tablet: string[];
  desktop: string[];
  /** Rules for each width range of the query container around the element, written after every screen size's. */
  container: Record<ContainerScope, string[]>;
  reduced: string[];
  states: Record<StyleState, Record<StyleScope, string[]>>;
  /**
   * The copy of a picture a phone's or tablet's screen takes, for a rule written for every size (see
   * addBackgroundImage): first in that size's block, so it beats every rule for all sizes, as later layers' own copies
   * beat it, and never a rule written for that size.
   */
  copies: Record<StyleState | 'rest', { phone: string[]; tablet: string[] }>;
};
const containerLists = (): Record<ContainerScope, string[]> => ({ 'cq-narrow': [], 'cq-medium': [], 'cq-wide': [] });
const sizeLists = (): Record<StyleScope, string[]> => ({ base: [], phone: [], tablet: [], desktop: [], ...containerLists() });
const copyLists = () => ({ phone: [] as string[], tablet: [] as string[] });
const newRules = (): RuleSet => ({ base: [], wide: [], phone: [], tablet: [], desktop: [], container: containerLists(), reduced: [], states: { groupHover: sizeLists(), groupFocus: sizeLists(), hover: sizeLists(), selected: sizeLists(), focus: sizeLists(), active: sizeLists() }, copies: { rest: copyLists(), groupHover: copyLists(), groupFocus: copyLists(), hover: copyLists(), selected: copyLists(), focus: copyLists(), active: copyLists() } });
const WIDE_QUERY = '(min-width: 768px)';
/**
 * Where each interactive state applies. `:where()` adds no weight, so a state rule is exactly as strong as the rule it
 * changes, and wins by coming after every resting rule. Focus is the keyboard's (`:focus-visible`), not a click's. A
 * card with an action is wrapped in the runtime's link (`.so-action`), which is what takes focus and is pressed with the
 * keyboard, so the card it wraps (its one child) shows those states with it. A card that is a link itself takes them
 * on its own element. Keyboard focus anywhere inside an element counts as its focus too, as the pointer anywhere over
 * it counts as its hover: a card whose link inside it is tabbed to shows its focus style (#3492). A box that holds
 * content takes no focus of its own, so this gives its focus style a meaning rather than changing one.
 */
const STATE_PSEUDO: Record<Exclude<StyleState, GroupStyleState>, string> = { hover: ':hover', selected: '[aria-selected="true"], [aria-pressed="true"], [aria-expanded="true"]', focus: ':focus-visible, .so-action:focus-visible > *, :has(:focus-visible)', active: ':active, .so-action:active > *' };
/**
 * A `selected` rule is written six pseudo-classes heavier than its element's own selector (`:not(:root)` holds for
 * every element but the page's root and weighs a class), in every layer alike. The theme styles a chosen tab, segment
 * or toggle itself, with rules as heavy as three or four classes (a segmented control's chosen button, a tab's chosen
 * label), and what the author sets for it must win over them, and over every layer's resting values and hover, focus
 * and pressed rules: a chosen button looks chosen wherever its colours are set at rest. The layers keep their order
 * among themselves (a variant's, placement's or item's over the design's), and written last of the states. The styles the Inspector shows and the
 * folds of detaching and pasting rank a selected rule above every resting one to match (SELECTED_STATE_BOOST).
 */
const SELECTED_WEIGHT = ':not(:root)'.repeat(6);
/** Hover rules apply only where a pointer can hover, so a tap on a touch screen never leaves one stuck on. */
const HOVER_QUERY = '(hover: hover)';
/**
 * When an interaction group counts as hovered, or as holding focus: itself, or the action link that wraps it (a card
 * with an action is that link's one child, and the link is what takes focus and can be hovered around it).
 */
const GROUP_PSEUDO: Record<GroupStyleState, string> = { groupHover: ':hover, .so-action:hover > *', groupFocus: ':focus-within, .so-action:focus-within > *' };

/**
 * The selector of a group state rule for the element `subject` names. It applies while a group around the element is
 * hovered or holds focus, unless a group between that one and the element is not: `:hover` and `:focus-within` hold on
 * every element around the one pointed at or focused, so a group that does not, inside one that does, is a nearer group
 * the visitor is outside of. An outer card never shows what an inner card holds, and a group with no hovered group
 * around it (a card in a dialog, over the page) still shows its own. Everything around the subject is `:where()`, so the
 * rule is exactly as strong as the subject's resting rule.
 */
export function groupStateSelector(subject: string, state: GroupStyleState): string {
  const on = `.${INTERACTION_GROUP_CLASS}:is(${GROUP_PSEUDO[state]})`;
  const off = `.${INTERACTION_GROUP_CLASS}:not(${GROUP_PSEUDO[state]})`;
  // A subject that reaches its element through another (a placement's root, then its part) is matched whole.
  let top = subject;
  for (let i = 0; i < 20 && /\([^()]*\)/.test(top); i++) top = top.replace(/\([^()]*\)/g, '');
  const own = /[\s>+~,]/.test(top) ? `:is(${subject})` : subject;
  return `:where(${on}) ${own}:not(:where(${on} ${off} *))`;
}

/** Declarations that could escape their rule or load remote content are never written. */
function safeDecl(decl: string): boolean {
  const i = decl.indexOf(':');
  return i > 0 && isSafeCssValue(decl.slice(i + 1).trim());
}

interface RuleOpts {
  /** Link nodes: colours also set --so-btn-bg / --so-btn-fg so button hover states follow them. */
  link?: boolean;
  /**
   * Variants and instance overrides: a multi-column value set for all sizes applies from tablet up, so the
   * component's own phone layout (usually one column) still applies unless a phone value is set explicitly.
   */
  wideColumns?: boolean;
  /** Variants and instance overrides: the display value that shows a part a weaker layer hides, for `hidden: false`. */
  unhide?: (scope: ResponsiveScope) => string | null;
  /** Finishes each selector written (a component's own <style> block makes them `:global()`). */
  wrap?: (sel: string) => string;
  /**
   * The weaker rules on the same element, weakest first (a design's node rules and options under a placement's): the
   * container layout a show here keeps (see restoreContainerLayouts).
   */
  under?: ResponsiveStyles[];
  /** Converted code's own stylesheet: the marker each hide is gated on (see `shownGate`). */
  gateHides?: string;
  /**
   * Set for an element that can carry a background image (its own rules or a weaker layer's give it one): the library
   * its pictures are written from, and where the declarations naming a file go instead of this stylesheet (a design's
   * own .svelte file, so a design that only drafts place never makes the website ship its picture). See background.ts.
   */
  media?: MediaOpts;
  /**
   * Set for a node whose picture drifts in its frame (see parallaxFrame): an image's styles land on its frame, where
   * Auto width keeps the picture's own width, and a box's picture paints for its moving layer, which an explicit
   * Normal position would cut loose from the box (a relative one sits where a normal one does).
   */
  frame?: ParallaxFrame;
  /**
   * Overrides of what a code component renders: its own scoped styles can be more specific than any number of
   * classes (an id, a long descendant chain), so every declaration is important. Only its own important ones win.
   */
  important?: boolean;
  /**
   * The selector interactive state rules are written for, when not the resting rules' own: one that names only the
   * styled element, where the resting selector reaches it through an ancestor (and so could also reach a copy of it
   * nested inside). `null` writes no state rules.
   */
  stateSelector?: string | null;
  /**
   * Whether an interaction group encloses the styled element in its own document, so its group state rules can apply.
   * Without one they are written nothing for (validation says why).
   */
  grouped?: boolean;
}

/** A declaration made important, unless it already is (custom CSS may say so itself). */
const important = (decl: string) => (/!\s*important\s*$/i.test(decl) ? decl : `${decl} !important`);

function nodeDisplay(layout: unknown): string | null {
  return layout === 'stack' || layout === 'row' ? 'flex' : layout === 'grid' ? 'grid' : layout === 'block' ? 'block' : null;
}

/**
 * The display that shows a design's node again where nothing else sets one: what the theme gives this kind of
 * element (a bound appearance counts as a button); `revert` would fall back to the browser's default instead.
 */
export function naturalDisplay(node: GraphNode | undefined): string {
  // A picture entering is its frame, which lays the picture out as a flex box (see SoImage).
  if (node?.kind === 'image' && isImageAppearPreset(node.appear)) return 'flex';
  return node?.kind === 'image' || node?.kind === 'icon' ? 'block' : node?.kind === 'link' ? (node.appearance === 'link' || node.appearance === 'plain' ? 'inline' : 'inline-flex') : 'revert';
}

/**
 * For a part shown again by an instance (`hidden: false`), the display value that undoes the definition's or
 * variant's `display: none` at that scope, or null when nothing hides it there.
 */
function unhider(def: ComponentDefinition, nodeId: string, variants: InstanceNode['variants'] | null, override: ResponsiveStyles, earlier: ResponsiveStyles[] = [], later: ResponsiveStyles[] = []) {
  const natural = naturalDisplay(def.tree?.nodes[nodeId]);
  const layers = [def.tree?.nodes[nodeId]?.styles, ...earlier, ...(variants === null ? [] : selectedVariantStyles(def, variants, nodeId)), ...later].filter(Boolean) as ResponsiveStyles[];
  return (scope: ResponsiveScope): string | null => {
    const scopes: ResponsiveScope[] = scope === 'base' ? ['base', 'phone', 'tablet', 'desktop'] : ['base', scope];
    if (!layers.some((l) => scopes.some((s) => l[s]?.hidden === true))) return null;
    let layout: unknown;
    for (const l of [...layers, override]) for (const s of ['base', scope] as const) if (l[s]?.layout !== undefined) layout = l[s]!.layout;
    return nodeDisplay(layout) ?? natural;
  };
}

/** The marker a placement of converted code `def` sets where it shows a part again (see `shownGate`). */
const shownMark = (def: Pick<ComponentDefinition, 'id'>) => `so-shown--${defKey(def.id)}`;

/**
 * Classes a placement of converted code takes on a part it shows again (`hidden: false`), at all sizes or one. Only
 * code whose stylesheet gates its hides on them gets any, so other code keeps one class per part.
 */
function shownClasses(def: ComponentDefinition, override: ResponsiveStyles | undefined): string {
  const mark = shownMark(def);
  if (!override || def.kind !== 'code' || !def.source?.includes(mark)) return '';
  const out = override.base?.hidden === false ? [` ${mark}`] : [];
  for (const size of ['phone', 'tablet', 'desktop'] as const) if (override[size]?.hidden === false) out.push(` ${mark}--${size}`);
  return out.join('');
}

/**
 * Code made from a managed design keeps that design's hides in its own stylesheet, where a placement's overrides can
 * no longer see them. Each hide is written for an element not marked shown at that size by a placement of this very
 * component (its marker for every size, or for that size): `:where()` adds no weight, so the hide keeps its place in
 * the cascade, and a marked element simply takes whatever display its other rules give it. A nested component's
 * marker names that component, so it never lifts a hide its container sets on the same element.
 */
const shownGate = (raw: string, size: 'phone' | 'tablet' | 'desktop', mark: string) => `${raw}:not(:where(.${mark}, .${mark}--${size}))`;

/**
 * Declaration order inside a rule. Composite values come first so the specific ones win (`gap` before `columnGap`,
 * which would otherwise sort ahead of it); custom CSS follows the named properties and visibility has the last word.
 */
const ORDER = styleDeclOrder;


/** What a background image is written from (see RuleOpts.media). */
interface MediaOpts {
  assets: Record<string, AssetRecord>;
  /**
   * A design's rules: each picture is named by its file variable (see background.ts), whose value is kept here for
   * the design's own file to define. Without it (page rules, in site.css), each rule names its file.
   */
  files?: Map<string, string>;
}

/**
 * A background image in one rule: its declarations into `decls`, and, for a rule at every size, the copy a phone's
 * and a tablet's screen need, in those sizes' own rules. Written by the generator from the library, never through
 * safeDecl, which refuses url() everywhere else.
 */
function addBackgroundImage(rules: RuleSet, selector: string, value: StyleValue, scope: StyleScope, state: StyleState | null, media: MediaOpts, decls: string[], strong?: boolean, parallax = false) {
  const span = scope === 'phone' ? RANGE_WIDTHS.phone : scope === 'tablet' ? RANGE_WIDTHS.tablet : undefined;
  const own = backgroundImageDecls(value, media.assets, span, media.files, parallax);
  if (!own.length) return;
  decls.push(...own);
  if (scope !== 'base') return;
  for (const size of ['phone', 'tablet'] as const) {
    const at = backgroundImageAt(value, media.assets, RANGE_WIDTHS[size], media.files, parallax);
    if (at) rules.copies[state ?? 'rest'][size].push(`${selector} {\n${at.map((d) => `\t${strong ? important(d) : d};`).join('\n')}\n}`);
  }
}

/** A framed node's declarations for one style (see RuleOpts.frame). */
function framedDecls(frame: ParallaxFrame | undefined, decls: string[]): string[] {
  return frame === 'image' ? decls.map((d) => (d === 'width: auto' ? 'width: fit-content' : d)) : decls;
}

/**
 * A box set to Normal position that carries a moving picture is positioned only where the picture moves, so its layer
 * stays inside it there. Offsets kept from another position stay as idle as Normal leaves them, unless some size (or a
 * weaker layer) places the box another way, which may need them. Its layer (z-index) is left alone: a flex or grid
 * parent honours it at Normal. Anywhere else (print, reduced motion, an older browser) it is Normal, as the author set it.
 */
const movesNormal = (frame: ParallaxFrame | undefined, decls: string[]) => frame === 'box' && decls.includes('position: static');
function movingNormal(input: ResponsiveStyles, opts: RuleOpts): string[] {
  const placed = [input, ...(opts.under ?? [])].some((layer) => Object.values(layer ?? {}).some((p) => !!p && typeof p === 'object' && p.position !== undefined && p.position !== 'static'));
  return placed ? ['position: relative'] : ['position: relative', 'inset: auto'];
}

/** A framed image is its frame, a flex box (see SoImage): shown again, it is laid out as one. */
const framedUnhide = (unhide: NonNullable<RuleOpts['unhide']>): NonNullable<RuleOpts['unhide']> => (scope) => {
  const d = unhide(scope);
  return d === 'block' ? 'flex' : d;
};

/** Each declaration once, at its last place in the rule: for the generated declarations the builder writes itself. */
const lastCopies = (decls: string[]) => decls.filter((d, i) => decls.lastIndexOf(d) === i);
/** Both shift axes write the same translate: once is enough. Nothing else is touched, so no value can shift onto another. */
const oneTranslate = (decls: string[]) => decls.filter((d, i) => d !== TRANSLATE_DECL || decls.lastIndexOf(d) === i);
/** A rule that sets both a column start and a span composes the start line once. */
const oneStartLine = (decls: string[]) => decls.filter((d, i) => d !== COLUMN_START_DECL || decls.lastIndexOf(d) === i);

function addRules(rules: RuleSet, raw: string, input: ResponsiveStyles | undefined, opts: RuleOpts = {}) {
  if (!input) return;
  if (opts.frame === 'image' && opts.unhide) opts = { ...opts, unhide: framedUnhide(opts.unhide) };
  const wrap = opts.wrap ?? ((sel: string) => sel);
  const selector = wrap(raw);
  // Starting values for the element itself at zero specificity, which every rule naming it overrides.
  const quiet = wrap(`:where(${raw})`);
  const styles = resolveVisibility(withColumnSizes(input));
  const rule = (decls: string[]) => `${selector} {\n${decls.map((d) => `\t${opts.important ? important(d) : d};`).join('\n')}\n}`;
  const media = opts.link ? undefined : opts.media;
  // A picture's variables never come from an element around this one.
  if (media) rules.base.push(`${quiet} {\n${resetDecls().map((d) => `\t${d};`).join('\n')}\n}`);
  for (const scope of ['base', 'phone', 'tablet', 'desktop'] as const) {
    // Showing a part a weaker layer hides needs an explicit display value, decided before visibility folding, and
    // only in the ranges where it is hidden: anywhere else the weaker layer's own layout must keep applying.
    const shown = scope !== 'base' && input[scope]?.hidden === false && opts.unhide ? opts.unhide(scope) : null;
    const props = styles[scope] ?? (shown ? {} : undefined);
    if (!props) continue;
    const decls: string[] = shown ? [`display: ${shown}`] : [];
    const wide: string[] = [];
    const fallback: string[] = [];
    const reduced: string[] = [];
    // Composite text styles first so explicit typography wins; visibility last so it can override display.
    const keys = Object.keys(props).sort((a, b) => ORDER(a) - ORDER(b) || a.localeCompare(b));
    const gated = !!opts.gateHides && props.hidden === true;
    for (const k of keys) {
      if (gated && k === 'hidden') continue;
      if (k === 'backgroundImage') {
        if (media) addBackgroundImage(rules, selector, props[k], scope, null, media, decls, opts.important, opts.frame === 'box');
        continue;
      }
      const out = framedDecls(opts.frame, styleToCss(k, props[k]));
      // Links and buttons paint from --so-btn-bg / --so-btn-fg, so a styled button keeps its hover state
      // whatever the specificity of the rule that styles it.
      // A gradient cannot go through the hover state's color-mix(), so it stays as it is on hover.
      if (opts.link && k === 'background' && out.length) {
        const v = props[k];
        out.splice(0, out.length, ...out.map((d) => d.replace(/^background:/, '--so-btn-bg:')), `--so-btn-bg-hover: ${typeof v === 'string' && isValidGradient(v) ? v.trim() : 'initial'}`);
      }
      if (opts.link && k === 'color') out.push(...out.map((d) => d.replace(/^color:/, '--so-btn-fg:')));
      const target = scope === 'base' && wideOnlyStyle(k, props[k], opts.wideColumns) ? wide : decls;
      const safe = out.filter(safeDecl);
      target.push(...safe);
      // The background shorthand resets the picture's longhands: they paint it again, from wherever it is set.
      if (media && k === 'background' && safe.length) target.push(...paintDecls(backgroundImageLayers(props[k])));
      fallback.push(...styleFallbackCss(k, props[k]).filter(safeDecl));
      reduced.push(...styleReducedMotionCss(k, props[k]).filter(safeDecl));
    }
    if (fallback.length) rules[scope].push(`${quiet} {\n${lastCopies(fallback).map((d) => `\t${d};`).join('\n')}\n}`);
    if (decls.length) rules[scope].push(rule(oneStartLine(oneTranslate(decls))));
    if (movesNormal(opts.frame, decls)) rules[scope].push(whereMoving(rule(movingNormal(input, opts))));
    // The hide right after the rule it came from, per size, so it keeps its place in the cascade.
    if (gated && scope === 'base') for (const size of ['phone', 'tablet', 'desktop'] as const) rules.base.push(`@media ${MEDIA_QUERIES[size]} {\n\t${wrap(shownGate(raw, size, opts.gateHides!))} {\n\t\tdisplay: none;\n\t}\n}`);
    else if (gated && scope !== 'base') rules[scope].push(`${wrap(shownGate(raw, scope, opts.gateHides!))} {\n\tdisplay: none;\n}`);
    // At every size: a transition set for one size is turned off wherever the element is. Against important styles
    // (a code component's placement) it takes their own selector, and wins by coming last.
    if (reduced.length) rules.reduced.push(`${opts.important ? selector : quiet} {\n${lastCopies(reduced).map((d) => `\t${d};`).join('\n')}\n}`);
    // Shown at all sizes: each range where it is hidden gets the display its own layout gives it.
    if (scope === 'base' && input.base?.hidden === false && opts.unhide)
      for (const r of ['phone', 'tablet', 'desktop'] as const) {
        const d = input[r]?.hidden === undefined ? opts.unhide(r) : null;
        if (d) rules[r].push(rule([`display: ${d}`]));
      }
    // Custom CSS has the last word in the wide range too, where these values land after the base rule.
    if (wide.length && props.customCss !== undefined) wide.push(...styleToCss('customCss', props.customCss).filter(safeDecl));
    if (wide.length) rules.wide.push(rule(oneStartLine(wide)));
  }
  addContainerRules(rules, raw, styles, input, opts);
  addStateRules(rules, raw, input, opts);
}

/**
 * The resting rules for each width range of the query container around the element, in their own blocks after every
 * screen size's, so they win over a screen size's value of the same layer. They never show what the same layer hides
 * at a screen size: a layout (or custom CSS) setting a display is followed, in the same block, by the hide at each
 * screen size where the display that wins there among this layer's resting rules is a hide. `styles` is `input`
 * folded, as the stylesheet writes its hides.
 */
function addContainerRules(rules: RuleSet, raw: string, styles: ResponsiveStyles, input: ResponsiveStyles, opts: RuleOpts) {
  const wrap = opts.wrap ?? ((sel: string) => sel);
  const selector = wrap(raw);
  const quiet = wrap(`:where(${raw})`);
  const media = opts.link ? undefined : opts.media;
  const mark = (d: string) => (opts.important ? important(d) : d);
  for (const scope of CONTAINER_SCOPES) {
    const props = styles[scope];
    if (!props || typeof props !== 'object') continue;
    const decls: string[] = [];
    const fallback: string[] = [];
    const reduced: string[] = [];
    for (const k of Object.keys(props).sort((a, b) => ORDER(a) - ORDER(b) || a.localeCompare(b))) {
      // Validation reports what a container range cannot hold (visibility); nothing is written for it.
      if (containerStyleError(k)) continue;
      if (k === 'backgroundImage') {
        if (media) addBackgroundImage(rules, selector, props[k], scope, null, media, decls, opts.important, opts.frame === 'box');
        continue;
      }
      const out = framedDecls(opts.frame, styleToCss(k, props[k]));
      if (opts.link && k === 'background' && out.length) {
        const v = props[k];
        out.splice(0, out.length, ...out.map((d) => d.replace(/^background:/, '--so-btn-bg:')), `--so-btn-bg-hover: ${typeof v === 'string' && isValidGradient(v) ? v.trim() : 'initial'}`);
      }
      if (opts.link && k === 'color') out.push(...out.map((d) => d.replace(/^color:/, '--so-btn-fg:')));
      const safe = out.filter(safeDecl);
      decls.push(...safe);
      if (media && k === 'background' && safe.length) decls.push(...paintDecls(backgroundImageLayers(props[k])));
      fallback.push(...styleFallbackCss(k, props[k]).filter(safeDecl));
      reduced.push(...styleReducedMotionCss(k, props[k]).filter(safeDecl));
    }
    const list = rules.container[scope];
    if (fallback.length) list.push(`${quiet} {\n${lastCopies(fallback).map((d) => `\t${d};`).join('\n')}\n}`);
    if (decls.length) list.push(`${selector} {\n${oneStartLine(oneTranslate(decls)).map((d) => `\t${mark(d)};`).join('\n')}\n}`);
    if (movesNormal(opts.frame, decls)) list.push(whereMoving(`${selector} {\n${movingNormal(input, opts).map((d) => `\t${mark(d)};`).join('\n')}\n}`));
    if (reduced.length) rules.reduced.push(`${opts.important ? selector : quiet} {\n${lastCopies(reduced).map((d) => `\t${d};`).join('\n')}\n}`);
    if (decls.some((d) => /^display\s*:/i.test(d))) {
      // Hidden at a screen size by this layer's own rules there: hidden in every container too. A stronger layer's
      // display shows what a weaker one hides, at a container width as at a screen size.
      const hidden = (['phone', 'tablet', 'desktop'] as const).filter((size) => displayWinner([input], size) === 'none');
      const hide = (size: 'phone' | 'tablet' | 'desktop') => (opts.gateHides ? wrap(shownGate(raw, size, opts.gateHides)) : selector);
      if (hidden.length === 3 && !opts.gateHides) list.push(`${selector} {\n\t${mark('display: none')};\n}`);
      else for (const size of hidden) list.push(`@media ${MEDIA_QUERIES[size]} {\n\t${hide(size)} {\n\t\t${mark('display: none')};\n\t}\n}`);
    }
  }
  restoreContainerLayouts(rules, selector, input, opts);
}

/**
 * Where this layer shows the element again (`hidden: false`), the display it writes beats a weaker layer's container
 * layout too: in each container range a weaker layer lays it out in (and this one does not), the display that layout
 * writes is written again over it, at the sizes this layer shows it.
 */
function restoreContainerLayouts(rules: RuleSet, selector: string, styles: ResponsiveStyles, opts: RuleOpts) {
  const unhide = opts.unhide;
  if (!unhide || !opts.under?.length) return;
  const sizes = ['phone', 'tablet', 'desktop'] as const;
  const shown = sizes.filter((size) => (styles[size]?.hidden === false || (styles.base?.hidden === false && styles[size]?.hidden === undefined)) && unhide(size) !== null);
  if (!shown.length) return;
  const mark = (d: string) => (opts.important ? important(d) : d);
  for (const scope of CONTAINER_SCOPES) {
    // A display of this layer's own for the range keeps its place.
    if (styles[scope]?.layout !== undefined || customDisplay(styles[scope]?.customCss) !== undefined) continue;
    let layout: unknown;
    for (const l of opts.under) if (l?.[scope]?.layout !== undefined) layout = l[scope]!.layout;
    const display = nodeDisplay(layout);
    if (!display) continue;
    const rule = `${selector} {\n\t${mark(`display: ${display}`)};\n}`;
    if (shown.length === 3) rules.container[scope].push(rule);
    else for (const size of shown) rules.container[scope].push(`@media ${MEDIA_QUERIES[size]} {\n${rule.replace(/^/gm, '\t')}\n}`);
  }
}


/**
 * The rules for each interactive state at each size, on the element itself. Only appearance properties are written
 * (validation reports any other). A link's or button's background also goes through its own variables, so the theme's
 * hover rule for a button, which is stronger, paints the same colour.
 */
function addStateRules(rules: RuleSet, raw: string, input: ResponsiveStyles, opts: RuleOpts) {
  if (opts.stateSelector === null) return;
  const wrap = opts.wrap ?? ((sel: string) => sel);
  const base = opts.stateSelector ?? raw;
  const fallback: string[] = [];
  for (const state of STYLE_STATES) {
    const group = isGroupStyleState(state);
    if (group && !opts.grouped) continue;
    for (const scope of STYLE_SCOPES) {
      const props = input[styleScopeKey(scope, state)];
      if (!props || typeof props !== 'object') continue;
      const decls: string[] = [];
      // A shift, scale or turn, written apart so it moves the element only for visitors who have not asked for less motion.
      const motion: string[] = [];
      const media = opts.link ? undefined : opts.media;
      const selector = wrap(group ? groupStateSelector(base, state) : `${base}:where(${STATE_PSEUDO[state]})${state === 'selected' ? SELECTED_WEIGHT : ''}`);
      for (const k of Object.keys(props).sort((a, b) => ORDER(a) - ORDER(b) || a.localeCompare(b))) {
        if (!isStateStyleProp(k, state)) continue;
        if (k === 'backgroundImage') {
          if (media) addBackgroundImage(rules, selector, props[k], scope, state, media, decls, opts.important, opts.frame === 'box');
          continue;
        }
        const out = styleToCss(k, props[k]);
        // A shift on one axis keeps the other where the element's own rules put it, not where an ancestor's shift
        // (the variables are inherited) would: both start at zero, at no weight, as a resting shift's do.
        fallback.push(...styleFallbackCss(k, props[k]).filter(safeDecl));
        // It paints through the variable too, so a stronger layer's resting colour (which sets only the variable)
        // still wins, as it does over every other state value; a text button paints no background of its own.
        if (opts.link && k === 'background')
          out.splice(0, out.length, ...out.flatMap((d) => (d.startsWith('background:') ? [d.replace(/^background:/, '--so-btn-bg:'), d.replace(/^background:/, '--so-btn-bg-hover:'), 'background: var(--so-btn-bg)'] : [d])));
        if (opts.link && k === 'color') out.push(...out.map((d) => d.replace(/^color:/, '--so-btn-fg:')));
        const safe = out.filter(safeDecl);
        if (STATE_MOTION_PROPS.has(k)) {
          motion.push(...safe);
          continue;
        }
        decls.push(...safe);
        if (media && k === 'background' && safe.length && safe.some((d) => d.startsWith('background:'))) decls.push(...paintDecls(backgroundImageLayers(props[k])));
      }
      const rule = (list: string[]) => `${selector} {\n${lastCopies(list).map((d) => `\t${opts.important ? important(d) : d};`).join('\n')}\n}`;
      if (decls.length) rules.states[state][scope].push(rule(decls));
      // Right after the state's other rule, so it keeps its place among the states and sizes.
      if (motion.length) rules.states[state][scope].push(`@media ${MOTION_OK_QUERY} {\n${rule(motion).replace(/^/gm, '\t')}\n}`);
    }
  }
  if (fallback.length) rules.base.push(`${wrap(`:where(${base})`)} {\n${lastCopies(fallback).map((d) => `\t${d};`).join('\n')}\n}`);
}

const containerBlock = (query: string, list: string[]) => `@container ${query} {\n${list.map((r) => r.replace(/^/gm, '\t')).join('\n')}\n}`;

function emitRules(rules: RuleSet): string {
  const out: string[] = [...rules.base];
  const block = (query: string, list: string[]) => `@media ${query} {\n${list.map((r) => r.replace(/^/gm, '\t')).join('\n')}\n}`;
  if (rules.wide.length) out.push(block(WIDE_QUERY, rules.wide));
  for (const scope of ['phone', 'tablet', 'desktop'] as const) {
    const list = scope === 'desktop' ? rules[scope] : [...rules.copies.rest[scope], ...rules[scope]];
    if (!list.length) continue;
    out.push(block(MEDIA_QUERIES[scope], list));
  }
  // Each container width range after every screen size, so it wins over a screen size's value in the same layer.
  for (const scope of CONTAINER_SCOPES) if (rules.container[scope].length) out.push(containerBlock(CONTAINER_QUERIES[scope], rules.container[scope]));
  // Every state after every resting rule, so a state beats the resting style at every size, as hand-written `:hover`
  // does; within a state, a size's own rule after the rule for all sizes; and the element's own states after its
  // group's, active after focus after hover, so the state a visitor is in last, and nearest, wins while several hold.
  for (const state of STYLE_STATES)
    for (const scope of STYLE_SCOPES) {
      const list = scope === 'phone' || scope === 'tablet' ? [...rules.copies[state][scope], ...rules.states[state][scope]] : rules.states[state][scope];
      if (!list.length) continue;
      const cq = isContainerScope(scope);
      const query = [scope === 'base' || cq ? null : MEDIA_QUERIES[scope], state === 'hover' || state === 'groupHover' ? HOVER_QUERY : null].filter(Boolean).join(' and ');
      // A container range's state rules sit in its container block, inside the hover query where there is one.
      const body = cq ? [containerBlock(CONTAINER_QUERIES[scope], list)] : list;
      if (query) out.push(block(query, body));
      else out.push(...body);
    }
  // Last, and with !important as the theme's own rule has, so no duration set for any size outlasts it.
  if (rules.reduced.length) out.push(block(REDUCED_MOTION_QUERY, [...new Set(rules.reduced)]));
  return out.join('\n');
}

export function nodeClass(def: ComponentDefinition, nodeId: string): string {
  return `so-${defKey(def.id)}__${nodeId}`;
}
/** The class a definition's root carries for one option of a variant axis. */
export function variantClass(def: ComponentDefinition, axis: string, option: string): string {
  return `so-${defKey(def.id)}--${axis}-${option}`;
}
/**
 * The axes with an option that styles a node other than the root, in axis order. Such a node carries the root's
 * class for that axis's selected option too, and variant rules match the two classes on the node itself, never through
 * the root above it: a placement of the same component inside this one (in a slot) has roots of its own between, and
 * must keep its own options.
 */
export function nodeAxes(def: ComponentDefinition, nodeId: string): string[] {
  if (nodeId === def.tree?.rootIds[0]) return [];
  return axesOf(def).flatMap(([axis, a]) => (Object.values(a.options).some((o) => !!o.styles && Object.hasOwn(o.styles, nodeId)) ? [axis] : []));
}
/** The prop a design's generated file receives an axis's selected option through. */
export const variantProp = (axis: string) => `variant_${safeIdent(axis)}`;
export function overrideClass(instanceId: string, partId: string): string {
  return `so-o-${instanceId}-${partId}`.replace(/[^a-zA-Z0-9_-]/g, '-');
}
/**
 * The class an inner part of a code component placed in a design takes (through `so_o`) for that design's override:
 * node IDs recur across designs (a copy keeps them), so the design names it too.
 */
/**
 * The class an inner part of a managed component placed in a design takes (through `so_o`) for that design's state
 * rules on it (see nestedStateMarker). Hashed, so no two placements' parts share one however their IDs run together.
 */
export function nestedStateClass(owner: ComponentDefinition, instanceId: string, partId: string): string {
  return `so-os-${sha256Hex(JSON.stringify([owner.id, instanceId, partId])).slice(0, 16)}`;
}
export function nestedOverrideClass(owner: ComponentDefinition, instanceId: string, partId: string): string {
  return `so-o-${defKey(owner.id)}--${instanceId}-${partId}`.replace(/[^a-zA-Z0-9_-]/g, '-');
}
export function pageNodeClass(nodeId: string): string {
  return `so-n-${nodeId}`.replace(/[^a-zA-Z0-9_-]/g, '-');
}

/**
 * Whether a design's element has a background image from the design itself: in its own rules or a variant option's,
 * or, for a component placed as that element, the placement's own root styles and that component's root, and so on in.
 */
function designMedia(state: ProjectState, def: ComponentDefinition | undefined, nodeId: string, seen = new Set<string>()): boolean {
  const tree = def?.tree;
  if (!def || !tree || !Object.hasOwn(tree.nodes, nodeId) || seen.has(`${def.id}/${nodeId}`)) return false;
  seen.add(`${def.id}/${nodeId}`);
  const n = tree.nodes[nodeId];
  if (hasBackgroundImage(n.styles) || axesOf(def).some(([, a]) => Object.values(a.options).some((o) => !!o.styles && Object.hasOwn(o.styles, nodeId) && hasBackgroundImage(o.styles[nodeId])))) return true;
  if (n.kind !== 'instance') return false;
  if (hasBackgroundImage(n.overrides?.root)) return true;
  const inner = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
  return !!inner?.tree && designMedia(state, inner, inner.tree.rootIds[0], seen);
}

/** How a node's picture is framed for parallax: an image inside a frame, or a box with a moving layer. */
type ParallaxFrame = 'image' | 'box';

/**
 * Where some style anywhere in the project turns parallax on (see generator/parallax.ts): a design's node, as
 * "{definition ID}/{node ID}", from its own rules, a variant option's, or any placement's override or item styles for
 * its part; a page's node (or the shell's, or a layout's), as "/{node ID}", from its own rules. Only those nodes are
 * framed, so every other image and box is written as before, and a design is framed wherever any placement needs it.
 */
function parallaxNodes(state: ProjectState): ReadonlySet<string> {
  const keys = isTracked(state) ? derived(state, 'parallaxNodes', findParallaxNodes) : perRun(state, 'parallaxNodes', findParallaxNodes);
  let set = PARALLAX_SETS.get(keys);
  if (!set) PARALLAX_SETS.set(keys, (set = new Set(keys)));
  return set;
}

/** Each list of framed nodes as a set to look in, made once per list. */
const PARALLAX_SETS = new WeakMap<readonly string[], ReadonlySet<string>>();

/**
 * The framed nodes, sorted: a list, which the tracked cache compares by value, so an edit that leaves the same nodes
 * framed (any other style) leaves every file that asked where they are as it was.
 */
function findParallaxNodes(state: ProjectState): readonly string[] {
  const out = new Set<string>();
  const placed = (n: InstanceNode) => {
    const placedDef = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
    if (!placedDef) return;
    const design = designCalled(state, placedDef);
    const mark = (partId: string, styles: ResponsiveStyles | undefined, item = false) => {
      if (!setsParallax(styles)) return;
      const def = calledFor(placedDef, design, partId);
      // A code component's part is framed by its own code, told per placement (see codeParallaxFrame); never per item.
      if (def.kind === 'code') {
        if (!item && codeParallaxFrame(def, partId, styles)) out.add(`${def.id}/${partId}`);
        return;
      }
      const nodeId = Object.hasOwn(def.parts, partId) ? def.parts[partId].nodeId : partId === 'root' ? def.tree?.rootIds[0] : undefined;
      if (def.tree && nodeId) out.add(`${def.id}/${nodeId}`);
    };
    for (const partId of Object.keys(n.overrides ?? {})) mark(partId, n.overrides![partId]);
    for (const partId of Object.keys(n.itemOverrides ?? {})) {
      const items = n.itemOverrides![partId]?.items;
      if (items && typeof items === 'object') for (const own of Object.values(items)) mark(partId, own, true);
    }
  };
  const walk = (tree: NodeTree, defId = '') => {
    for (const id of Object.keys(tree.nodes ?? {})) {
      const n = tree.nodes[id];
      if (n.kind === 'instance') placed(n);
      else if ('styles' in n && setsParallax(n.styles)) out.add(`${defId}/${id}`);
    }
  };
  for (const { tree } of treeOwners(state)) walk(tree);
  for (const def of Object.values(state.components)) {
    // Code that hands a placement its parts to frame itself (a design converted to code keeps what it passed) needs
    // the rules and the image's frame as much as the design did, whether or not the design is still there.
    if (def.kind === 'code' && /\bso_px\s*=\s*\{/.test(def.source ?? '')) out.add(`${def.id}/so_px`);
    if (!def.tree) continue;
    walk(def.tree, def.id);
    for (const [, axis] of axesOf(def))
      for (const option of Object.values(axis.options)) for (const nodeId of Object.keys(option.styles ?? {})) if (setsParallax(option.styles![nodeId])) out.add(`${def.id}/${nodeId}`);
  }
  return [...out].sort();
}

/**
 * How a node's picture is framed for parallax, when some style gives it parallax: an image always, and a box (an
 * element) unless it is a carousel's track, whose children are its slides. A component placed in a design is framed
 * as the code component at the root of it is, through any designs between (see instanceFrame). Undefined for every other node.
 */
function parallaxFrame(state: ProjectState, def: ComponentDefinition | null | undefined, node: GraphNode | undefined): ParallaxFrame | undefined {
  if (node?.kind === 'instance') return instanceFrame(state, node);
  if (!node || (node.kind !== 'image' && node.kind !== 'element')) return undefined;
  if (!parallaxNodes(state).has(`${def?.id ?? ''}/${node.id}`)) return undefined;
  return node.kind === 'image' ? 'image' : isCarouselTrack(node) ? undefined : 'box';
}

/**
 * How a part of a code component frames its picture for parallax, as its manifest says: only a part whose manifest
 * lists `parallax` (the code draws that frame itself, told which parts through `so_px`, see emitInstance), as a box
 * when the manifest also lists `backgroundImage` (the host class, and the moving layer as its first child) and as an
 * image otherwise (given `frame`). Read from the manifest alone, never from what the editor adds to a release's list.
 */
function codeFrameKind(def: ComponentDefinition, partId: string): ParallaxFrame | undefined {
  const list = Object.hasOwn(def.parts, partId) ? def.parts[partId].styleControls : undefined;
  if (def.kind !== 'code' || !list?.includes('parallax')) return undefined;
  return list.includes('backgroundImage') ? 'box' : 'image';
}

/**
 * How a placed component's root is framed: as the code component it is, or that the designs it places at their roots
 * lead to, frames its root where that code's own placement turns Parallax on for it. A design passes nothing on to the
 * code it places, so only that placement can; a placement of a design around it styles the same root, and its picture
 * (a background image it puts in place of the code's own) moves in the same frame rather than lying still beneath it.
 */
function instanceFrame(state: ProjectState, node: InstanceNode): ParallaxFrame | undefined {
  const seen = new Set<string>();
  for (let at: InstanceNode | undefined = node; at && !seen.has(at.definitionId); ) {
    seen.add(at.definitionId);
    const placed: ComponentDefinition | undefined = Object.hasOwn(state.components, at.definitionId) ? state.components[at.definitionId] : undefined;
    // Code converted from a design is styled as its design (calledFor), whose rules frame it there.
    if (placed?.kind === 'code') return designCalled(state, placed) ? undefined : codeParallaxFrame(placed, 'root', at.overrides?.root);
    const root: GraphNode | undefined = placed?.kind === 'managed' && placed.tree ? placed.tree.nodes[placed.tree.rootIds[0]] : undefined;
    at = root?.kind === 'instance' ? root : undefined;
  }
  return undefined;
}

/** How a part of a code component's placement is framed, where the placement's own override turns Parallax on for it. */
function codeParallaxFrame(def: ComponentDefinition, partId: string, styles: ResponsiveStyles | undefined): ParallaxFrame | undefined {
  return setsParallax(styles) ? codeFrameKind(def, partId) : undefined;
}

/** The background image options for an element that can carry one (see RuleOpts.media). */
function mediaFor(state: ProjectState, capable: boolean, files?: Map<string, string>): MediaOpts | undefined {
  return capable ? { assets: state.assets.assets, ...(files ? { files } : {}) } : undefined;
}

/**
 * The variables of the site's colours, which a background image's scrim may follow (`--so-color-background`). One
 * whose value a browser can't paint leaves the scrim transparent, never the picture gone (see SCRIM_PROPERTY_CSS).
 */
export function scrimColorVars(state: ProjectState): ReadonlySet<string> {
  return new Set(effectiveTokens(state).flatMap((t) => (t.group === 'color' ? [tokenVar(t.id)] : [])));
}

/** Whether a design, or a placement in it, sets a background image anywhere. */
export function designHasMedia(def: ComponentDefinition): boolean {
  const tree = def.tree;
  if (!tree) return false;
  return Object.values(tree.nodes).some((n) => hasBackgroundImage(n.styles) || (n.kind === 'instance' && Object.values(n.overrides ?? {}).some((o) => hasBackgroundImage(o)))) || axesOf(def).some(([, a]) => Object.values(a.options).some((o) => Object.values(o.styles ?? {}).some((st) => hasBackgroundImage(st))));
}

/**
 * The files a design's pictures are drawn from, for its own .svelte file's <style> block: each picture's variable (see
 * background.ts), defined on :root. The site loads them only where a page imports the design, and the website's export
 * ships only what the files it builds name, so a design that only drafts place never brings its picture.
 */
function designFileCss(state: ProjectState, def: ComponentDefinition): string {
  if (!designHasMedia(def)) return '';
  const files = new Map<string, string>();
  definitionRules(state, def, false, files);
  if (!files.size) return '';
  return `:global(:root) {\n${[...files].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `\t${k}: ${v};`).join('\n')}\n}`;
}

/**
 * A design node's rules with each one that follows a component property reading the variable the element carries its
 * placement's site style in (see propVarAttr). One that cannot follow it (a property gone or of another group, a
 * nested placement's) writes nothing, rather than reading a variable an element around it may carry.
 */
function boundStyles(def: ComponentDefinition, node: GraphNode | undefined, rs: ResponsiveStyles | undefined): ResponsiveStyles | undefined {
  if (!rs || !hasStylePropRef(rs)) return rs;
  const out: ResponsiveStyles = {};
  for (const [key, props] of Object.entries(rs)) {
    if (!props || typeof props !== 'object') {
      (out as Record<string, unknown>)[key] = props;
      continue;
    }
    const next: Record<string, StyleValue> = {};
    for (const [prop, v] of Object.entries(props as Record<string, StyleValue>)) {
      if (!isStylePropRef(v)) next[prop] = v;
      else if (!styleBindingProblem(def, node, prop, v)) next[prop] = `var(${stylePropVar(v.$prop)})`;
    }
    (out as Record<string, unknown>)[key] = next;
  }
  return out;
}

/**
 * The properties a design node's rules follow, its own and every option's, each once: whichever option a placement
 * chooses, its element carries what they read.
 */
function boundProps(def: ComponentDefinition, node: GraphNode): string[] {
  const out = new Set<string>();
  const add = (rs: ResponsiveStyles | undefined) => {
    if (!hasStylePropRef(rs)) return;
    for (const [key, props] of Object.entries(rs!)) {
      if (!parseStyleScopeKey(key) || !props || typeof props !== 'object') continue;
      for (const [prop, v] of Object.entries(props as Record<string, StyleValue>)) if (isStylePropRef(v) && !styleBindingProblem(def, node, prop, v)) out.add(v.$prop);
    }
  };
  add((node as { styles?: ResponsiveStyles }).styles);
  for (const [, a] of axesOf(def)) for (const o of Object.values(a.options)) add(o.styles && Object.hasOwn(o.styles, node.id) ? o.styles[node.id] : undefined);
  return [...out].sort();
}

/**
 * The site styles a design's element carries for the rules of it that follow component properties (boundStyles), as
 * a style attribute: each property's variable, set to the placement's choice. Every element sets its own, so an
 * element of another design nested inside, or around it, never reads this one's.
 */
function propVarAttr(ctx: EmitCtx, node: GraphNode): string {
  if (!ctx.def || !STYLE_BINDING_KINDS.has(node.kind)) return '';
  const names = boundProps(ctx.def, node);
  if (!names.length) return '';
  return ` style="${names.map((name) => `${stylePropVar(name)}: {${ctx.locals.get(name) ?? 'undefined'}}`).join('; ')}"`;
}

/**
 * A managed definition's node, nested-override and variant rules. `standalone` emits them for a component's own
 * <style> block: selectors are global (the class prefix already makes them unique, and parts rendered by child
 * components must match). Specificity matches components.css, so variant rules still beat node rules at every
 * range; site.css gives code-component overrides one more class so they win wherever this stylesheet lands.
 */
function definitionRules(state: ProjectState, def: ComponentDefinition, standalone = false, files?: Map<string, string>): RuleSet {
  const rules = newRules();
  if (!def.tree) return rules;
  const wrap = (sel: string) => (standalone ? `:global(${sel})` : sel);
  // Which nodes an interaction group of the design encloses, and so can show their group states.
  const group = groupLookup(def.tree);
  const lookups = new Map<string, (nodeId: string) => string | null>();
  for (const id of Object.keys(def.tree.nodes).sort()) {
    const n = def.tree.nodes[id];
    addRules(rules, `.${nodeClass(def, id)}`, boundStyles(def, n, n.styles), { link: n.kind === 'link', wrap, gateHides: standalone ? shownMark(def) : undefined, media: mediaFor(state, designMedia(state, def, id), files), frame: parallaxFrame(state, def, n), grouped: group(id) !== null });
    if (n.kind === 'instance' && n.overrides) addOverrideRules(rules, state, def, n, `.${nodeClass(def, id)}`, wrap, files, group(id) !== null, lookups);
  }
  const axes = axesOf(def);
  axes.forEach(([axis, a], index) => {
    for (const vid of Object.keys(a.options).sort()) {
      const v = a.options[vid];
      const vc = `.${variantClass(def, axis, vid)}`;
      for (const nid of Object.keys(v.styles ?? {}).sort()) {
        // Styles for a node the tree no longer has match nothing, and a stray key must never reach a selector.
        if (!Object.hasOwn(def.tree!.nodes, nid)) continue;
        // The option's class and the node's, on the node itself: variant rules beat node rules and lose to overrides.
        const sel = `${vc}.${nodeClass(def, nid)}`;
        // An axis earlier in the cascade may be what hides this node, so showing it again has to undo that too.
        const earlier = axes.slice(0, index).flatMap(([, x]) => Object.values(x.options).flatMap((o) => (o.styles?.[nid] ? [o.styles[nid]] : [])));
        // No container layout is restored for an option's show (see restoreContainerLayouts): its options and the other
        // axes' share one stylesheet block, where it would come after another option's hide.
        const opts = { link: def.tree!.nodes[nid]?.kind === 'link', wideColumns: true, unhide: unhider(def, nid, null, v.styles![nid], earlier), wrap, gateHides: standalone ? shownMark(def) : undefined, media: mediaFor(state, designMedia(state, def, nid), files), frame: parallaxFrame(state, def, def.tree!.nodes[nid]), grouped: group(nid) !== null };
        const styles = boundStyles(def, def.tree!.nodes[nid], v.styles![nid]);
        addRules(rules, sel, styles, opts);
      }
    }
  });
  return rules;
}

/**
 * The class a panel kept in the page takes while its component's state hides it (see stateWidgets). It hides on screen
 * while scripts run (SCRIPTS_CLASS): printed, or where nothing would ever show it, every panel shows.
 */
export const STATE_OFF_CLASS = 'so-state-off';
/**
 * The class an option's content kept in the page takes while another option of its choice is chosen (a billing
 * period's price, StatePanel.choice). It hides while scripts run, printed too: a page prints the option chosen.
 */
export const CHOICE_OFF_CLASS = 'so-choice-off';
/**
 * The class <html> takes as the page starts, from a script of its own at the top of its head (see generateLayout): while
 * it is missing, the buttons that change a component's state would do nothing, so all the content they choose between
 * shows. A page served as plain HTML (see ./static-pages) has no such script and nothing that needs it.
 */
export const SCRIPTS_CLASS = 'so-js';
/**
 * The class of a group of a choice's buttons (see stateWidgets). Its labels may say something the page does not say
 * again, so print keeps it; a theme leaves out of print the groups of its own designs that repeat nothing.
 */
export const CHOICE_GROUP_CLASS = 'so-choice-group';
/** The class an item of a list takes while its category filter hides it (see FilterGen). */
export const FILTER_OFF_CLASS = 'so-filter-off';

/**
 * The screen-only hiding and print rules of category filters (see FilterGen), as generated CSS: the items a filter
 * hides, its buttons, which print leaves out, and its status, read out but not shown, whatever the theme's own CSS has.
 * `global` for a component's own <style> block, where an item a helper renders (a card's link) is outside its scope.
 */
function filterCss(global = false): string {
  const g = (sel: string) => (global ? `:global(${sel})` : sel);
  return [
    `/* Items a list's category filter hides on screen, its buttons, which print leaves out, and its status, read out only. */`,
    `@media not print {\n\t${g(`.${FILTER_OFF_CLASS}:not(#so-print)`)} { display: none !important; }\n}`,
    `@media print {\n\t${g('.so-filter:not(#so-print)')} { display: none !important; }\n}`,
    `${g('.so-filter__status')} { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }`
  ].join('\n');
}

/**
 * The decorative rules, each one long line of its shape in a 3584 × 14 box: a fine wave with a crest every 56 units,
 * or a zigzag with a peak every 32, both 6 units deep and a crest at the middle. Drawn at the divider's height and cut
 * to its width about the middle (`xMidYMid slice`), a rule keeps its shape at any width and ends the same way at both
 * edges; a taller divider draws the shape larger.
 */
const BAND_PATHS = {
  wave: `M-14 7Q0 1 14 7${'t28 0'.repeat(128)}`,
  angle: `M-16 10L0 4${'l16 6 16-6'.repeat(113)}`
} as const;

/**
 * The decorative divider shapes' own look, whatever the theme's CSS has. Wave and Angle are fine wavy and zigzag
 * rules across their container, Line with icon an icon between two hairlines. All are drawn in the divider's text
 * color (the text color around it until the design gives it one, which a theme keeps readable on any section's
 * background), the lines as fine at any size: a rule is that color faded until the design gives it its own, Line with
 * icon's hairlines are fainter than its icon. Sizes and colors stay the design's own (zero specificity); the strokes
 * are the band's own, so a theme's rules for icons or plain spans leave them be. `global` for a component's own
 * <style> block, where the icon a helper renders is outside its scope.
 */
function bandCss(global = false): string {
  const g = (sel: string) => (global ? `:global(${sel})` : sel);
  return [
    '/* Decorative divider shapes. */',
    // Faint by default: the text color around it at 35%. A color the design gives the divider shows as given.
    `${g(':where(.so-band)')} { display: block; width: 100%; height: 0.875rem; color: color-mix(in srgb, currentColor 35%, transparent); }`,
    `${g('.so-band > path')} { fill: none; stroke: currentColor; stroke-width: 1.5px; vector-effect: non-scaling-stroke; }`,
    `${g(':where(.so-band-icon)')} { display: flex; align-items: center; gap: 0.75rem; width: 100%; }`,
    // The hairlines are the band's own, never styled by the design: a theme's resets of plain spans leave them be.
    `${g('.so-band-icon > .so-band-icon__rule')} { display: block; flex: 1 1 0; min-width: 0; height: 0; border: 0; border-top: 1px solid currentColor; opacity: 0.35; }`,
    `${g(':where(.so-band-icon > .so-icon)')} { flex: none; width: 1.25em; height: 1.25em; }`,
    // Forced colors draw every line in the system's text color, as they draw a plain rule. A rule's faded color is
    // mixed from its section's own text color before the system's palette applies, so on a dark section it would be
    // light on the system's light background; a hairline's faintness would leave it a non-system grey.
    `@media (forced-colors: active) {\n\t${g('.so-band > path')} { stroke: CanvasText; }\n\t${g('.so-band-icon > .so-band-icon__rule')} { opacity: 1; }\n}`
  ].join('\n');
}

/**
 * A collection loop's empty-state message (#2870): only a query's loop has one, the trimmed text it keeps, or undefined
 * when it has none.
 */
function loopEmptyMessage(node: GraphNode): string | undefined {
  if (node.kind !== 'repeat' || !isCollectionLoop(node)) return undefined;
  const list = node.list as { $query?: unknown; empty?: unknown };
  return Object.hasOwn(list, '$query') ? listEmptyMessage(list.empty) : undefined;
}

/** Tags whose content is text and phrasing only, where an empty-state message is a span rather than a paragraph. */
const PHRASING_HOSTS = new Set(['p', 'span', 'a', 'button', 'label', 'strong', 'em', 'small', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'dt', 'figcaption', 'legend', 'summary', 'caption']);

/**
 * A collection list's empty-state message where `nodeId` renders (#2870), as the element it is rendered in can hold
 * it: a list item inside a bulleted or numbered list, a span inside text, else a paragraph. Plain text, escaped as any
 * text expression. The rendered parent is the nearest element above, past any repeat; inside a component's slot it is
 * unknown, and a paragraph.
 */
function emptyMessage(ctx: EmitCtx, nodeId: string, text: string): string {
  const parents = (ctx.parents ??= parentMap(ctx.tree));
  let at = parents.get(nodeId);
  for (let hops = 0; at !== undefined && ctx.tree.nodes[at]?.kind === 'repeat' && hops < 200; hops++) at = parents.get(at);
  const parent = at !== undefined ? ctx.tree.nodes[at] : undefined;
  const tag = parent?.kind === 'element' || parent?.kind === 'text' ? (parent as { tag?: unknown }).tag : undefined;
  const el = tag === 'ul' || tag === 'ol' ? 'li' : typeof tag === 'string' && PHRASING_HOSTS.has(tag) ? 'span' : 'p';
  return `${pad(ctx)}<${el} class="${LIST_EMPTY_CLASS}">{${js(text)}}</${el}>`;
}

/**
 * A placed section's connected list's empty-state message, just after the placement (#2870): its component's own
 * markup holds the list, so the message follows it, in the site's container when the placement is one of the page's
 * sections. `when`: the condition it shows under, for a list picked on the visitor's date.
 */
function placementEmptyMessage(ctx: EmitCtx, nodeId: string, text: string, when?: string): string {
  const p = pad(ctx);
  const section = !ctx.def && Array.isArray(ctx.tree.rootIds) && ctx.tree.rootIds.includes(nodeId);
  const message = section ? `${p}<div class="so-container">\n${p}\t<p class="${LIST_EMPTY_CLASS}">{${js(text)}}</p>\n${p}</div>` : emptyMessage(ctx, nodeId, text);
  return when ? `${p}{#if ${when}}\n${indentBlock(message)}\n${p}{/if}` : message;
}

/** The class of a collection list's empty-state message (#2870). */
export const LIST_EMPTY_CLASS = 'so-collection-empty';

/** Whether a tree holds a collection loop, or a placement's connected list, with an empty-state message (#2870). */
const saysWhenEmpty = (tree: NodeTree | undefined) =>
  Object.values(tree?.nodes ?? {}).some((n) => !!n && (loopEmptyMessage(n) !== undefined || (n.kind === 'instance' && Object.values(n.listSources ?? {}).some((c) => listEmptyMessage((c as { empty?: unknown } | undefined)?.empty) !== undefined))));

/** Whether any page, layout, shared header or footer, or design has a collection list that says when it finds nothing. */
function usesListEmpty(state: ProjectState): boolean {
  return treeOwners(state).some((t) => saysWhenEmpty(t.tree)) || sortedDefs(state).some((d) => d.kind === 'managed' && saysWhenEmpty(d.tree));
}

/**
 * A collection loop's empty-state message across the whole of its rows' grid or flex row, so it never sits in one
 * cell. Its look is otherwise the theme's (zero specificity). `global` for a component's own <style> block.
 */
function listEmptyCss(global = false): string {
  const g = (sel: string) => (global ? `:global(${sel})` : sel);
  return [`/* A collection list's message for when it finds nothing. */`, `${g(`:where(.${LIST_EMPTY_CLASS})`)} { grid-column: 1 / -1; flex: 1 1 100%; }`].join('\n');
}

/** Whether a tree holds a decorative divider shape the generator draws. */
const drawsBand = (tree: NodeTree | undefined) => Object.values(tree?.nodes ?? {}).some((n) => n?.kind === 'divider' && (n.shape === 'angle' || n.shape === 'wave' || n.shape === 'icon'));

/** Whether any page, layout, shared header or footer, or design shows a decorative divider shape. */
function usesDividerShapes(state: ProjectState): boolean {
  return treeOwners(state).some((t) => drawsBand(t.tree)) || sortedDefs(state).some((d) => d.kind === 'managed' && drawsBand(d.tree));
}

/** Whether a design has a dialog or drawer that works (see stateWidgets). */
function hasOverlays(def: ComponentDefinition): boolean {
  return def.kind === 'managed' && !!def.tree && Object.values(def.tree.nodes).some((n) => n?.kind === 'element' && n.overlay !== undefined && !overlayProblem(def, n));
}

/**
 * Components' dialogs and drawers (see emitOverlay), whatever the theme's own CSS has: hidden while closed, whatever
 * display their own styles give them; the page behind an open one held still, its scrollbar's room kept so nothing
 * moves; each one along its edge or in the middle (start and end follow the text's direction), scrolling inside
 * itself; and none printed, open or closed, nor the backdrop. Placed sizes stay the design's own (zero specificity).
 */
const OVERLAY_CSS = `/* Components' dialogs and drawers. */
@media not print {
\tdialog.so-overlay:not([open]):not(#so-print) { display: none !important; }
\thtml:has(dialog.so-overlay) { scrollbar-gutter: stable; }
\thtml:has(dialog.so-overlay:modal) { overflow: hidden; }
}
:where(dialog.so-overlay:modal) { box-sizing: border-box; max-width: calc(100vw - 2rem); max-height: calc(100vh - 2rem); max-height: calc(100dvh - 2rem); overflow: auto; overscroll-behavior: contain; }
:where(dialog.so-overlay--drawer-start:modal, dialog.so-overlay--drawer-end:modal) { width: min(26rem, 100vw - 3rem); max-width: none; height: 100vh; height: 100dvh; max-height: none; margin-block: 0; }
:where(dialog.so-overlay--drawer-start:modal) { margin-inline: 0 auto; }
:where(dialog.so-overlay--drawer-end:modal) { margin-inline: auto 0; }
:where(dialog.so-overlay--drawer-bottom:modal) { width: 100%; max-width: none; max-height: 85vh; max-height: 85dvh; margin: auto 0 0; }
@media print {
\tdialog.so-overlay:not(#so-print), dialog.so-overlay:not(#so-print)::backdrop { display: none !important; }
}`;

export function generateComponentsCss(state: ProjectState): string {
  const parts: string[] = ['/* Component definition styles. Generated from siteorigin/components. */'];
  // A tab's panel while another tab is chosen, or a closed disclosure's content, stays in the page hidden on screen
  // only, so printing shows it with its own layout. An id no element has (#so-print) outweighs a placement's styles.
  if (sortedDefs(state).some((def) => def.kind === 'managed' && stateLocals(def).size))
    parts.push(
      `/* Content a component's state hides on screen, while scripts run (without them, its buttons do nothing). */\n@media not print {\n\t.${SCRIPTS_CLASS} .${STATE_OFF_CLASS}:not(#so-print) { display: none !important; }\n}\n.${SCRIPTS_CLASS} .${CHOICE_OFF_CLASS}:not(#so-print) { display: none !important; }`
    );
  if (sortedDefs(state).some(hasOverlays)) parts.push(OVERLAY_CSS);
  // Items a list's category filter hides stay in the page, hidden on screen only, so printing shows them all; the
  // row of category buttons is left out of print.
  if (sortedDefs(state).some((def) => def.kind === 'managed' && repeatFilters(def).length)) parts.push(filterCss());
  // Asked as one answer, so a change to a page's content makes this file again only when the answer changes.
  if (derived(state, 'dividerShapes', usesDividerShapes)) parts.push(bandCss());
  if (derived(state, 'listEmpty', usesListEmpty)) parts.push(listEmptyCss());
  // The motion helpers' rules at the site's speed, while some code imports them (see generator/motion.ts): here rather
  // than in site.css, so a code component previewed alone moves as it does on its page.
  if (motionHelpers(state)) parts.push(siteMotionCss(state).trimEnd());
  for (const def of sortedDefs(state)) {
    if (def.kind !== 'managed' || !def.tree) continue;
    // A design's pictures are named in its own .svelte file (see designFileCss), never here.
    const css = emitRules(definitionRules(state, def, false, new Map()));
    if (css) parts.push(`/* ${inComment(def.name)} (${inComment(def.id)}) */\n${css}`);
  }
  return withScrimProperty(parts.join('\n\n') + '\n');
}

/** A stylesheet that paints a background image's scrim, with the scrim's variable registered ahead of its rules. */
const withScrimProperty = (css: string) => (css.includes(`${SCRIM_VAR}:`) ? `${SCRIM_PROPERTY_CSS}${css}` : css);

/**
 * Overrides set on an instance that sits inside a definition (`owner`) use descendant selectors from the nested
 * instance root; a code component's inner parts take classes of the design's own instead.
 */
function addOverrideRules(
  rules: RuleSet,
  state: ProjectState,
  owner: ComponentDefinition,
  inst: InstanceNode,
  rootSelector: string,
  wrap = (sel: string) => sel,
  files?: Map<string, string>,
  placed = false,
  lookups?: Map<string, (nodeId: string) => string | null>
) {
  const placedDef = state.components[inst.definitionId];
  if (!placedDef) return;
  const design = designCalled(state, placedDef);
  for (const partId of Object.keys(inst.overrides ?? {}).sort()) {
    // Code converted from a design's file takes overrides as that design does, through the design's own classes; a
    // part its code added since is reached as any code component's is.
    const def = calledFor(placedDef, design, partId);
    const part = def.parts[partId];
    // An override for a part the definition no longer declares styles nothing.
    if (partId !== 'root' && !part) continue;
    // A group around the placement in the design, or one in its own design around the part, can show its group states.
    const grouped = partInInteractionGroup(def, partId, placed, lookups);
    // A code component's own styles are scoped, so its inner parts are reached only by the classes it is given.
    if (def.kind === 'code' && partId !== 'root') {
      const cls = nestedOverrideClass(owner, inst.id, partId);
      addRules(rules, `.${cls}.${cls}.${cls}`, inst.overrides![partId], { ...overrideOpts(state, def, inst, partId, files), wrap, grouped });
      continue;
    }
    // Doubled root selector: nested overrides must beat the nested definition's variant rules.
    const isRoot = partId === 'root' || !part || part.nodeId === def.tree?.rootIds[0];
    const sel = isRoot ? `${rootSelector}${rootSelector}${rootSelector}` : `${rootSelector}${rootSelector} .${nodeClass(def, part.nodeId)}`;
    // An inner part is reached through the placement's root, which also reaches that part in a copy of the component
    // placed inside this one (in its slot). Its state rules name the class the part takes for this override instead,
    // as strong as the resting rule.
    const marker = nestedStateMarker(owner, def, inst, partId);
    addRules(rules, sel, inst.overrides![partId], { ...overrideOpts(state, def, inst, partId, files), wrap, grouped, ...(marker ? { stateSelector: `.${marker}`.repeat(3) } : {}) });
  }
}

/**
 * The class an inner part of a managed component placed in a design takes (through `so_o`) for the design's state
 * rules on it: none for its root, which the design's own class reaches directly, or a part with no state rules.
 */
function nestedStateMarker(owner: ComponentDefinition, def: ComponentDefinition, inst: InstanceNode, partId: string): string | undefined {
  if (def.kind !== 'managed' || partId === 'root' || !Object.hasOwn(def.parts, partId) || def.parts[partId].nodeId === def.tree?.rootIds[0]) return undefined;
  return hasStateStyles(inst.overrides?.[partId]) ? nestedStateClass(owner, inst.id, partId) : undefined;
}

/**
 * Whether a placement's part is something a code component renders: its own part, or a code component placed as it,
 * directly or as the root of the designs placed there.
 */
function stylesCode(state: ProjectState, placed: ComponentDefinition, partId: string): boolean {
  // A design's file converted to code renders the design's parts as the design did, styled from the shared stylesheet;
  // a part its code added is its code's own.
  const def = calledFor(placed, designCalled(state, placed), partId);
  if (def.kind === 'code') return true;
  let target = def.tree?.nodes[def.parts[partId]?.nodeId ?? def.tree.rootIds[0]];
  for (const seen = new Set<string>(); target?.kind === 'instance' && !seen.has(target.definitionId); ) {
    seen.add(target.definitionId);
    const inner = designCalled(state, state.components[target.definitionId]) ?? state.components[target.definitionId];
    if (inner?.kind === 'code') return true;
    target = inner?.tree?.nodes[inner.tree.rootIds[0]];
  }
  return false;
}

function overrideOpts(state: ProjectState, def: ComponentDefinition, inst: InstanceNode, partId: string, files?: Map<string, string>): RuleOpts {
  const nodeId = def.parts[partId]?.nodeId ?? def.tree?.rootIds[0] ?? '';
  return {
    link: def.tree?.nodes[nodeId]?.kind === 'link',
    wideColumns: true,
    unhide: unhider(def, nodeId, inst.variants, inst.overrides?.[partId] ?? {}),
    under: [def.tree?.nodes[nodeId]?.styles, ...selectedVariantStyles(def, inst.variants, nodeId)].filter(Boolean) as ResponsiveStyles[],
    important: stylesCode(state, def, partId),
    media: mediaFor(state, designMedia(state, def, nodeId) || hasBackgroundImage(inst.overrides?.[partId]), files),
    frame: parallaxFrame(state, def, def.tree?.nodes[nodeId]) ?? codeParallaxFrame(def, partId, inst.overrides?.[partId])
  };
}

/**
 * An item's own rule is stronger than the part's design and shared rules, so a display it sets (its layout) would
 * also show it where those hide every item. In each size range where a weaker layer hides the part and the item says
 * nothing about its own visibility, the item stays hidden too.
 */
export function keepWeakerHides(def: ComponentDefinition, inst: InstanceNode, partId: string, own: ResponsiveStyles): ResponsiveStyles {
  const nodeId = def.parts[partId].nodeId;
  const layers = [def.tree?.nodes[nodeId]?.styles, ...selectedVariantStyles(def, inst.variants, nodeId), inst.overrides?.[partId]].filter(Boolean) as ResponsiveStyles[];
  // What the weaker rules end on in a range, in cascade order: a hide, or a display that shows the part. Hides are
  // read folded, as the stylesheet writes them (see resolveVisibility); an explicit show writes a display of its own
  // (see unhider), and so does a layout. Within one rule visibility has the last word.
  const hiddenAt = (range: Exclude<ResponsiveScope, 'base'>) => {
    let hidden = false;
    for (const raw of layers) {
      const folded = resolveVisibility(raw);
      for (const s of ['base', range] as const) {
        if (folded[s]?.hidden === true) hidden = true;
        else if (raw[s]?.hidden === false || raw[s]?.layout !== undefined) hidden = false;
      }
    }
    return hidden;
  };
  // An item that sets no display of its own shows wherever the weaker rules show the part. Where they lay it out by the
  // container's width, a hide for a whole screen size would hide it where the rest are shown: it is left to them.
  const writesDisplay = (rs: ResponsiveStyles | undefined) => Object.entries(rs ?? {}).some(([k, r]) => !parseStyleScopeKey(k)?.state && !!r && typeof r === 'object' && (r.layout !== undefined || r.hidden === false || customDisplay(r.customCss) !== undefined));
  if (!writesDisplay(own) && layers.some((l) => CONTAINER_SCOPES.some((c) => l[c]?.layout !== undefined || customDisplay(l[c]?.customCss) !== undefined))) return own;
  let out = own;
  for (const range of ['phone', 'tablet', 'desktop'] as const) {
    if (!hiddenAt(range) || own.base?.hidden !== undefined || own[range]?.hidden !== undefined) continue;
    if (out === own) out = structuredClone(own);
    out[range] = { ...(out[range] ?? {}), hidden: true };
  }
  return out;
}

/**
 * Rule options for one item's styles: what it shows again undoes the definition, variants and shared override. A part
 * that is a code component placed in the design takes them as important, as its shared override does.
 */
function itemOverrideOpts(state: ProjectState, def: ComponentDefinition, inst: InstanceNode, partId: string, own: ResponsiveStyles): RuleOpts {
  const nodeId = def.parts[partId].nodeId;
  return {
    link: def.tree?.nodes[nodeId]?.kind === 'link',
    wideColumns: true,
    unhide: unhider(def, nodeId, inst.variants, own, [], inst.overrides?.[partId] ? [inst.overrides[partId]] : []),
    under: [def.tree?.nodes[nodeId]?.styles, ...selectedVariantStyles(def, inst.variants, nodeId), inst.overrides?.[partId]].filter(Boolean) as ResponsiveStyles[],
    important: stylesCode(state, def, partId),
    media: mediaFor(state, designMedia(state, def, nodeId) || hasBackgroundImage(inst.overrides?.[partId]) || hasBackgroundImage(own)),
    frame: parallaxFrame(state, def, def.tree?.nodes[nodeId])
  };
}

function treeOwners(state: ProjectState): Array<{ owner: OwnerRef; tree: NodeTree }> {
  const out: Array<{ owner: OwnerRef; tree: NodeTree }> = [
    { owner: { kind: 'shell', id: 'header' }, tree: state.site.shell.header },
    { owner: { kind: 'shell', id: 'footer' }, tree: state.site.shell.footer }
  ];
  for (const id of state.site.pageOrder) if (state.pages[id]) out.push({ owner: { kind: 'page', id }, tree: state.pages[id] });
  // Each collection's layout, whose elements style every entry's page; its node IDs are its own (see themeArticleTemplate).
  for (const id of Object.keys(state.collections ?? {}).sort()) {
    const t = state.collections[id]?.settings?.template;
    if (t?.nodes && typeof t.nodes === 'object') out.push({ owner: { kind: 'template', id }, tree: t });
    // And its archive pages' layout, whose node IDs are its own too.
    const a = state.collections[id]?.settings?.archiveTemplate;
    if (a?.nodes && typeof a.nodes === 'object') out.push({ owner: { kind: 'archive', id }, tree: a });
  }
  return out;
}

/**
 * A page shorter than the window still fills it, so the shared footer sits at the foot of the window rather than
 * halfway up it with empty page below (#3768): the page is a column, and <main> takes the room left over. Only while a
 * footer (a <footer>, or what says it is one with role="contentinfo") follows <main>, straight after it or inside what
 * comes after (the display: contents wrappers a footer in another language, and the editor's preview, give it, or a
 * shell's own markup): a page without one (hidden on it, none in its language, a holding page) flows as it always has.
 * A taller page flows as before too. On screen only, and with no specificity, so the site's own CSS wins wherever it
 * says otherwise. <main>'s share does nothing while the page is not a column.
 */
export const LAYOUT_FILL_CSS = `/* A short page with a footer fills the window: the footer sits at its foot. */
@media screen {
  :where(body:has(> div > main#main ~ :is(footer, [role='contentinfo']), > div > main#main ~ * :is(footer, [role='contentinfo']))) { display: flex; flex-direction: column; min-block-size: 100vh; min-block-size: 100dvh; }
  :where(body > div > main#main) { flex: 1 0 auto; }
}`;

export function generateSiteCss(state: ProjectState): string {
  const rules = newRules();
  const lookups = new Map<string, (nodeId: string) => string | null>();
  for (const { tree } of treeOwners(state)) {
    // Which nodes an interaction group of the page encloses, and so can show their group states.
    const group = groupLookup(tree);
    for (const id of Object.keys(tree.nodes).sort()) {
      const n = tree.nodes[id];
      if (n.kind === 'instance') {
        const placedDef = state.components[n.definitionId];
        const design = designCalled(state, placedDef);
        // Code converted from a design's file is styled as that design's placements are (see designCalled).
        const def = design ?? placedDef;
        const placed = group(id) !== null;
        for (const partId of Object.keys(n.overrides ?? {}).sort()) {
          if (!placedDef) continue;
          const def = calledFor(placedDef, design, partId);
          const cls = overrideClass(n.id, partId);
          // A code component's own styles are scoped (one class plus Svelte's hash class), so its overrides
          // take one more class to win whatever order the stylesheets load in.
          // A part that is itself a nested instance also carries its definition's three-class override rule.
          const target = def.tree?.nodes[def.parts[partId]?.nodeId ?? def.tree.rootIds[0]];
          const sel = target?.kind === 'instance' ? `.${cls}.${cls}.${cls}.${cls}` : def.kind === 'code' ? `.${cls}.${cls}.${cls}` : `.${cls}.${cls}`;
          addRules(rules, sel, n.overrides![partId], { ...overrideOpts(state, def, n, partId), grouped: partInInteractionGroup(def, partId, placed, lookups) });
        }
        for (const partId of Object.keys(n.itemOverrides ?? {}).sort()) {
          // A part the code converted from a design added is its code's own (see calledFor).
          const def = placedDef ? calledFor(placedDef, design, partId) : undefined;
          const entry = liveItemStyles(def, n, partId);
          if (!entry) continue;
          // A code component's list connected to a collection shows its entries, which take no item classes.
          if (def!.kind === 'code' && Object.hasOwn(n.listSources ?? {}, entry.list)) continue;
          // A code component has no tree: its part is an element of its own markup.
          const target = def!.tree?.nodes[def!.parts[partId].nodeId];
          // One class more than the part's shared override, so an item's own value wins over it at every size.
          const times = target?.kind === 'instance' ? 5 : def!.kind === 'code' ? 4 : 3;
          for (const itemId of Object.keys(entry.items).sort()) {
            const cls = itemOverrideClass(n.id, partId, itemId);
            const own = entry.items[itemId];
            // A hand-edited record that holds no styles writes nothing (validation reports it).
            if (!own || typeof own !== 'object') continue;
            addRules(rules, `.${cls}`.repeat(times), keepWeakerHides(def!, n, partId, own), { ...itemOverrideOpts(state, def!, n, partId, own), grouped: partInInteractionGroup(def, partId, placed, lookups) });
          }
        }
      } else {
        addRules(rules, `.${pageNodeClass(id)}`, n.styles, { link: n.kind === 'link', media: mediaFor(state, hasBackgroundImage(n.styles)), frame: parallaxFrame(state, undefined, n), grouped: group(id) !== null });
      }
    }
  }
  // The entrance rules, while the site has entrances, at its speed: they only ever animate what the observer arms.
  const appear = appearPlumbing(state) ? `\n${siteAppearCss(state)}` : '';
  // The parallax rules, while some node has parallax.
  const parallax = parallaxNodes(state).size ? `\n${PARALLAX_CSS}` : '';
  // The cross-fade between pages, while the site's motion style asks for it (inert in the editor's preview, which
  // never starts one).
  const pageFade = sitePageTransition(state.tokens) === 'cross-fade' ? `\n${PAGE_TRANSITION_CSS}` : '';
  // The visitor's Light/Dark switch, while the site has one.
  const toggle = usesThemeToggle(state) ? `\n${THEME_TOGGLE_CSS}` : '';
  // The consent banner and its Privacy settings button, while the site asks visitors before analytics load.
  const consent = showsConsent(state) ? `\n${CONSENT_CSS}` : '';
  // The visitor's language selector, while some page shows it.
  const selector = usesLanguageSelector(state) ? `\n${LANGUAGE_SELECTOR_CSS}` : '';
  // The buyer's cart, its header button and drawer, while the site sells from a Shopify store.
  const cart = sellsOnline(state) ? `\n${SHOPIFY_CART_CSS}${SHOPIFY_MARKET_CSS}` : '';
  // The draft keeper's note, which every site has with the keeper (see DRAFTS_JS), and the page filling the window.
  return withScrimProperty(`/* Page content styles and instance overrides. Generated from siteorigin/pages and siteorigin/site.json. */\n${emitRules(rules)}\n${appear}${pageFade}${parallax}${toggle}${consent}${selector}${cart}\n${DRAFT_NOTE_CSS}\n${LAYOUT_FILL_CSS}\n`);
}

/** The cards that must render as their plain container, in a stable order so an unchanged answer compares equal. */
export const sortedBrokenCards = (state: ProjectState) => [...brokenCardKeys(state)].sort();

function sortedDefs(state: ProjectState): ComponentDefinition[] {
  return Object.values(state.components).sort((a, b) => a.id.localeCompare(b.id));
}

// ---------------------------------------------------------------------------
// Markup emission
// ---------------------------------------------------------------------------

interface EmitCtx {
  /** On an entry's page: the layout's rich texts that show the entry's own text, which ARTICLE_STYLE styles. */
  articleBody?: ReadonlySet<string>;
  /** On an entry's page: the layout's links to the entries beside it and the nav naming them, by node ID (ENTRY_NAV_CLASS). */
  entryNav?: ReadonlySet<string>;
  /**
   * In the shared header: the placements whose menu ends with the language switcher's links (see ./language-switcher),
   * and the expression that gives those links for the page shown.
   */
  menuSwitch?: { nodeIds: ReadonlySet<string>; expr: string };
  state: ProjectState;
  file: string;
  imports: Map<string, string>; // import name -> path
  instrument: boolean;
  /** Definition being emitted, or null for page/shell trees. */
  def: ComponentDefinition | null;
  tree: NodeTree;
  /** Expression (definitions) or literal (pages) giving the identity context. */
  ctxExpr: string;
  /** Names of repeat item variables currently in scope (outermost first). */
  items: string[];
  rctx: ResolveContext;
  indent: number;
  /** Property name -> local variable (definitions only). */
  locals: Map<string, string>;
  /** Page-level: the root currently emitted is the section whose images load eagerly, usually the first (see eagerSection). */
  firstSection?: boolean;
  /** Set when the markup refers to the per-instance `uid` from `$props.id()`. */
  usesUid?: boolean;
  /** Editor variants: set when the markup shows something only while editing (`so_editing`, see `editingState`). */
  usesEditing?: boolean;
  /** The placement whose empty slots show its design's fallback while editing too: Component Studio's preview of it. */
  fallbackShown?: string;
  /** The isolated preview's editor variant: dialogs and drawers open in their state show in place (GenerateOptions.previewOpen). */
  previewOpen?: boolean;
  /** The list properties of the repeats currently open (outermost first), for the schema of an item field. */
  lists?: PropSchema[];
  /** Cards that render as their plain container because something interactive renders inside them. */
  brokenCards?: Set<string>;
  /** Snippets this file declares, for unique names. */
  snippets?: number;
  /** Parent maps of the trees images are sized through, built once per emit. */
  sizingParents?: Map<NodeTree, Map<string, { id: string; slot?: string }>>;
  /** The repeats currently open (outermost first), by node ID, beside `items`. */
  repeats?: string[];
  /** Whether the tree has an element with an action, and each node's parent, worked out once per file. */
  actions?: boolean;
  parents?: Map<string, string>;
  /** The direct children of the repeat being emitted, while it staggers its items' entrances (`appearStagger`). */
  staggered?: Set<string>;
  /**
   * The top-level sections of a page, or of a collection's entry or archive layout, that take their entrance from the
   * site's motion style, with that entrance, by node ID (see siteEntrances in ./appear). Set only while one is written.
   */
  siteAppear?: Readonly<Record<string, AppearPreset>>;
  /**
   * A design written as a code component of its own (generateStandaloneComponent): its root shows the entrance its one
   * placement chose (`appear`, or the design's own while that is unset), written in, since code takes none.
   */
  standalone?: PlacedEntrance;
  /** The definition's UI state, by name, with the `$state` local each one lives in (definitions only). */
  states?: Map<string, UiStateLocal>;
  /** The tab lists, disclosures and choice buttons the design's state makes (see stateWidgets). */
  widgets?: StateWidgets;
  /** The design's working category filters (see repeatFilters). */
  filters?: FilterGen[];
  /**
   * While the site declares WebMCP tools (visitors' website only): the tool name of each contact form the page or
   * shell tree places directly, by node ID (see generator/webmcp.ts). A form not in it names itself as it renders.
   */
  toolNames?: ReadonlyMap<string, string>;
  /** The collection loops' rows, by repeat ID, and how many loops are open around the node emitted (see ./collection-loops). */
  loops?: Map<string, LoopRows>;
  inLoop?: number;
  /** The listings visitors browse whose host is being emitted, by listing (see browseListings). */
  browse?: Map<string, BrowseSlot>;
  /** The listings visitors may browse in the tree, by the node they are placed around (see browseListings). */
  browseHosts?: Map<string, string[]>;
  /** The script's declarations of what each browsed listing shows and what its controls read, and how many listings are numbered. */
  browseData?: string[];
  browseCount?: number;
  /**
   * An index's own design that visitors browse (see generateArchive): the snippet parameter holding the entries that
   * match, and the place of each loop over the page's entries in their rows of the browse index.
   */
  archiveBrowse?: { matches: string; slots: Map<string, number> };
}

/** One browsed listing while its host is emitted: its number in the file, and once the listing is written, what it browses. */
interface BrowseSlot {
  n: number;
  /** `only`: the places of the rows listed, when not every row the file holds is (see browsedRows). */
  browse?: { controls: BrowseControls; size: number; name: string; only?: string };
}

/** One UI state variable of the definition being emitted: the local holding it and its well-formed declaration. */
interface UiStateLocal {
  local: string;
  schema: UiStateSchema;
  /** An enum's values in order, which `next` and `prev` step through; empty for a yes/no state. */
  values: string[];
  /**
   * An item state's active item: the ID of the item its list shows as active, worked out from the item a visitor chose
   * (held in `local`, null until one does) and the list as it is now (see the generated util's activeItem).
   */
  item?: string;
}

/**
 * A definition's UI state the generated component can hold, by name: each well-formed declaration (as validation
 * judges it), in a `$state` local of its own (`so_state_<name>`, a prefix no property's local takes). A declaration a
 * hand edit damaged is left out, and reads of it show the value it starts at, as validation reports it.
 */
function stateLocals(def: ComponentDefinition): Map<string, UiStateLocal> {
  const out = new Map<string, UiStateLocal>();
  if (def.kind !== 'managed' || !def.state || typeof def.state !== 'object' || Array.isArray(def.state)) return out;
  for (const name of Object.keys(def.state).sort()) {
    const schema = declaredState(def, name);
    if (schema) out.set(name, { local: `so_state_${name}`, schema, values: schema.type === 'enum' ? schema.options.map((o) => o.value) : [], ...(schema.type === 'item' ? { item: `so_state_${name}_item` } : {}) });
  }
  return out;
}

/**
 * What a button's click does to the state, as an event handler, or null when the action names state the design
 * cannot hold or a change that state cannot make (validation reports both). A button that opens a dialog or drawer
 * also notes itself as the one to give the focus back to when it closes.
 */
function stateActionHandler(ctx: EmitCtx, nodeId: string, action: StateAction | undefined, opens?: OverlayGen): string | null {
  const s = ctx.def ? actionState(ctx.def, ctx.states, action, nodeId) : null;
  if (!action || !s) return null;
  let change: string;
  switch (action.op) {
    case 'toggle':
      change = `${s.local} = !${s.local}`;
      break;
    case 'set':
      change = `${s.local} = ${js(action.value)}`;
      break;
    case 'select': {
      // Validation keeps a select inside a repeat of the state's list, where the nearest item is the button's own.
      const item = ctx.items.at(-1);
      if (!item) return null;
      change = `${s.local} = ${item}.id`;
      break;
    }
    default: {
      if (s.item) {
        useImport(ctx, '{ stepItem }', `${RUNTIME_DIR}/util.js`);
        change = `${s.local} = stepItem(${itemListExpr(ctx, s)}, ${s.item}, ${action.op === 'next' ? 1 : -1}, ${action.wrap === true})`;
        break;
      }
      useImport(ctx, '{ stepState }', `${RUNTIME_DIR}/util.js`);
      // A choice with optional tabs steps through the options whose tabs are there.
      const gates = ctx.widgets?.gates.get(action.state);
      const options = gates
        ? `[${s.values.map((v) => {
            const g = gates.find((x) => x.value === v);
            return g ? `...(${conditionExpr(ctx, g.gate, false)} ? [${js(v)}] : [])` : js(v);
          }).join(', ')}]`
        : js(s.values);
      change = `${s.local} = stepState(${options}, ${stateRead(ctx, action.state)}, ${action.op === 'next' ? 1 : -1}, ${action.wrap === true})`;
    }
  }
  return opens ? `(event) => {\n${pad(ctx)}\t${opens.opener} = event.currentTarget;\n${pad(ctx)}\t${change};\n${pad(ctx)}}` : `() => (${change})`;
}

/**
 * The expression a design reads a state's value through: its \`$state\` local, or for a choice a tab list with optional
 * tabs chooses, the option it shows (the starting one while the tab chosen is not there).
 */
function stateRead(ctx: EmitCtx, name: string): string {
  const local = ctx.states!.get(name)!.local;
  return ctx.widgets?.gates.has(name) ? `${local}_shown` : local;
}

/**
 * The state a button's action changes, when the design holds that state and validation accepts the action (an action
 * a hand edit damaged does nothing, as validation reports it).
 */
function actionState(def: ComponentDefinition, states: Map<string, UiStateLocal> | undefined, action: unknown, nodeId: string | undefined): UiStateLocal | null {
  if (!action || typeof action !== 'object' || Array.isArray(action)) return null;
  const name = (action as { state?: unknown }).state;
  const s = typeof name === 'string' ? states?.get(name) : undefined;
  return s && !stateActionProblem(def, action, nodeId) ? s : null;
}

/** The items of an item state's list, as an expression in the component's script or markup. */
function itemListExpr(ctx: EmitCtx, s: UiStateLocal): string {
  return `(${bindExpr(ctx, { $prop: (s.schema as { list: string }).list })} ?? [])`;
}

/**
 * Whether a button's state action works in the generated site: the design holds the state and the action is one it can
 * make. Such a button renders even with nowhere to go, as a real button (the checks use this to tell).
 */
export function stateActionWorks(def: ComponentDefinition | null | undefined, action: unknown, nodeId?: string): boolean {
  return !!def && action !== undefined && !!actionState(def, stateLocals(def), action, nodeId);
}

/** A panel kept in the page while its state hides it: the state and the value it shows for, and its tab in a tab list. */
interface StatePanel {
  state: string;
  shows: boolean | string;
  tab?: string;
  /** Shown once per item of a list, while its item is an item state's active one: named by its item too. */
  perItem?: boolean;
  /**
   * Content of one option of a choice whose buttons make a group (a billing period's price): kept in the page, perhaps
   * once per item of a list, with no ID, as no button names it. It hides whenever scripts run, in print too.
   */
  choice?: true;
}
/** What a button that changes state, and goes nowhere, tells assistive technology about what it does. */
type StateButton =
  | { role: 'tab'; state: string; value: string; panel: string }
  | { role: 'disclosure'; state: string; open: boolean; panels: string[] }
  | { role: 'pressed'; state: string; value: boolean | string }
  | { role: 'dialog'; state: string; overlay: string }
  | { role: 'item'; state: string; panels: string[] };
/**
 * A container shown over the page as a dialog or drawer (ElementNode.overlay): the yes/no state that opens it and the
 * value it is open at, how it shows, and the locals holding its <dialog>, the button that last opened it and (in the
 * editor's variant) its content, rendered in one of two places.
 */
interface OverlayGen {
  state: string;
  shows: boolean;
  mode: OverlayMode;
  dialog: string;
  opener: string;
  snippet: string;
}
interface StateWidgets {
  panels: Map<string, StatePanel>;
  /** Tab lists, by node ID: the state their tabs choose. */
  lists: Map<string, string>;
  buttons: Map<string, StateButton>;
  /** Dialogs and drawers, by node ID. */
  overlays: Map<string, OverlayGen>;
  /** Groups of a choice's buttons that say whether they are pressed, by node ID: the state they set. */
  groups: Map<string, string>;
  /**
   * The optional tabs of each tab list, by the state it chooses: the option each one sets and the property condition it
   * shows on. A placement whose chosen tab is not there shows the state's starting option instead.
   */
  gates: Map<string, Array<{ value: string; gate: Condition }>>;
}

/**
 * A condition that reads a property and nothing else (an optional tab's), as a key the same condition written again
 * shares; null for any other.
 */
function gateKey(c: Condition | undefined): string | null {
  const ref = c === undefined ? undefined : conditionRef(c);
  if (!isBinding(ref) || !('$prop' in ref) || typeof ref.$prop !== 'string') return null;
  const test = isComparison(c) ? ('eq' in c ? ['eq', c.eq] : ['ne', c.ne]) : ['has'];
  return JSON.stringify([ref.$prop, ref.field ?? null, ...test]);
}

/**
 * The accessible patterns a design's state makes, worked out once per definition from the shape of its tree:
 *
 * - A tab list: a plain \`div\` whose children are exactly one "set" button for each option of a choice, with a plain
 *   \`div\` for each option elsewhere that shows only while that option is chosen (its one condition). The panels stay in
 *   the page, hidden on screen while another tab is chosen, so every tab's \`aria-controls\` finds its panel and printing
 *   shows them all. A tab other than the starting option's may be optional: shown only on a condition that reads a
 *   property (a label being filled in), with its panel the only child of an element shown on the same condition, so a
 *   placement has the tab and its panel together or neither.
 * - A group: a plain \`div\` whose children are all "set" buttons of one choice, two or more, which do not make a tab
 *   list. Its buttons say whether they are pressed, and the group is named as a tab list is.
 * - A disclosure: a button that toggles a yes/no state, and the elements that show only while it is on (or, failing
 *   those, only while it is off). They stay in the page the same way, and the button says whether they are expanded.
 * - A dialog or drawer: a plain \`div\` shown by a yes/no state that works as one (see overlayProblem). It stays in the
 *   page, closed, so its buttons always find it and what is inside it is rendered once too. A button outside it that
 *   toggles the state, or sets it to the value that shows it, opens it and says so; one inside it (a close button) is a
 *   command.
 * - Anything else that sets a state to one value says whether it is pressed (the state has that value), and a toggle
 *   with nothing to disclose likewise; next and previous buttons are commands.
 *
 * Only buttons that go nowhere take part (a link that also changes state stays a link), and only content rendered once
 * per placement: not inside a list or in content handed to a nested component's slot, which may show it more than once,
 * where one ID could not name it. Such content keeps its condition, so it is simply shown and hidden.
 */
function stateWidgets(ctx: EmitCtx): StateWidgets {
  const out: StateWidgets = { panels: new Map(), lists: new Map(), buttons: new Map(), overlays: new Map(), groups: new Map(), gates: new Map() };
  const def = ctx.def;
  const tree = def?.tree;
  if (!def || !tree || !ctx.states?.size) return out;
  const roots = new Set(tree.rootIds);
  // Rendered once per placement and whenever the placement is: reached from a root through elements alone, none of
  // them (below the root) shown only on a condition or rendered by a runtime helper. Content under a condition could
  // be missing while its tab or button is there, leaving a reference to nothing.
  const once = new Set<string>();
  const parent = new Map<string, string>();
  // The only child of an element rendered once but shown only on a condition: rendered once while that condition
  // holds, as an optional tab's panel is (by the element holding it).
  const gatedChild = new Map<string, string>();
  const reach = (id: string) => {
    const n = tree.nodes[id];
    if (!n || once.has(id)) return;
    once.add(id);
    if (n.kind !== 'element' || rendersAsCard(ctx, n) || isCarouselTrack(n)) return;
    if (!roots.has(id) && (n.when || n.unless)) {
      if (n.children.length === 1) gatedChild.set(n.children[0], id);
      return;
    }
    for (const c of n.children) {
      if (!parent.has(c)) parent.set(c, id);
      reach(c);
    }
  };
  tree.rootIds.forEach(reach);
  // A dialog or drawer is always in the page, once (overlayProblem rules out every way it could not be), and so is what
  // is inside it.
  const hosts = Object.values(tree.nodes)
    .filter((n): n is GraphNode & { kind: 'element'; overlay: OverlayMode } => !!n && typeof n === 'object' && n.kind === 'element' && n.overlay !== undefined && once.has(n.id) && !overlayProblem(def, n))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  hosts.forEach((n, i) => {
    const g = booleanStateGuard(def, n)!;
    out.overlays.set(n.id, { state: g.state, shows: g.shows, mode: n.overlay, dialog: `so_dialog_${i + 1}`, opener: `so_opener_${i + 1}`, snippet: `so_overlay_${i + 1}` });
    for (const c of n.children) {
      if (!parent.has(c)) parent.set(c, n.id);
      reach(c);
    }
  });
  /** What a node's one condition shows it for: a yes/no state's value or one option of a choice; null for anything else. */
  const guard = (n: GraphNode): { state: string; shows: boolean | string } | null => {
    if (!n.when === !n.unless) return null;
    const c = (n.when ?? n.unless) as Condition;
    const negate = !n.when;
    const ref = conditionRef(c);
    const state = isStateRef(ref) ? ref.$state : '';
    const s = ctx.states!.get(state);
    if (!s) return null;
    if (isComparison(c)) {
      const equal = 'eq' in c !== negate;
      const value = 'eq' in c ? c.eq : c.ne;
      if (s.schema.type === 'boolean') return typeof value === 'boolean' ? { state, shows: equal ? value : !value } : null;
      return equal && typeof value === 'string' && s.values.includes(value) ? { state, shows: value } : null;
    }
    return s.schema.type === 'boolean' ? { state, shows: !negate } : null;
  };
  /**
   * Content that can stay in the page hidden: rendered once, always in the page itself (not collapsing), and not a
   * runtime helper's host. A tab list and its panels are plain elements of \`tag\` without an anchor of their own
   * (which two placements would share, where a tab and its panel must name each other); a disclosure's content may
   * also be plain text, and keeps an anchor, though its button names only the content without one.
   */
  const panelHost = (n: GraphNode | undefined, tag?: string): n is GraphNode & { kind: 'element' | 'text' } => {
    // One marked as a dialog or drawer that cannot be one stays an ordinary container with its condition: in the page
    // only while it shows (a kept panel would print what it holds).
    if (!n || !once.has(n.id) || roots.has(n.id) || (tag && n.anchor) || (n as { overlay?: unknown }).overlay !== undefined) return false;
    if (n.kind === 'text') return !tag && !n.rich;
    return n.kind === 'element' && !n.collapseEmpty && !rendersAsCard(ctx, n) && !isCarouselTrack(n) && (tag ? isBareTag(ctx, n, tag) : true);
  };
  // Reached from a root through elements and lists alone, whatever their conditions: content this file's own markup
  // renders, as many times as its lists do (never a card's or a carousel's runtime helper, or a collection loop).
  const plain = new Set<string>();
  const walk = (id: string) => {
    const n = tree.nodes[id];
    if (!n || plain.has(id)) return;
    plain.add(id);
    if ((n.kind === 'element' && !rendersAsCard(ctx, n) && !isCarouselTrack(n)) || (n.kind === 'repeat' && !isRowLoop(n))) n.children.forEach(walk);
  };
  tree.rootIds.forEach(walk);
  /**
   * Content a choice keeps in the page while another option is chosen: an element or plain text, wherever it renders,
   * but never one whose mere presence matters to the browser however it is styled (the first summary of a disclosure
   * is its control, hidden or not).
   */
  const choiceHost = (n: GraphNode): boolean => {
    if (!plain.has(n.id) || roots.has(n.id) || (n as { overlay?: unknown }).overlay !== undefined) return false;
    if (n.kind !== 'text' && n.kind !== 'element') return false;
    if (n.kind === 'text' ? n.rich : rendersAsCard(ctx, n) || isCarouselTrack(n)) return false;
    // A tag a list item chooses is only known item by item, so it could be any of them.
    if (isBinding(n.tag) && !('$prop' in n.tag)) return false;
    return !tagChoices(ctx, n).tags.some((t) => PRESENCE_TAGS.has(t));
  };
  /** A button that changes state and goes nowhere: always a real button. */
  const stateButton = (n: GraphNode): n is GraphNode & { kind: 'link'; stateAction: StateAction } =>
    n.kind === 'link' && !!actionState(def, ctx.states, n.stateAction, n.id) && !isBinding(n.link) && !resolveLink(n.link as LinkValue, ctx.rctx);
  const nodes = Object.values(tree.nodes).filter((n): n is GraphNode => !!n && typeof n === 'object');
  const guarded = nodes.map((n) => ({ n, g: guard(n) })).filter((x): x is { n: GraphNode; g: { state: string; shows: boolean | string } } => !!x.g);
  const insidePanel = (id: string, panels: Set<string>) => {
    for (let at = parent.get(id), seen = 0; at && seen < 1000; at = parent.get(at), seen++) if (panels.has(at)) return true;
    return false;
  };
  // Every node's container, slot content included, to tell a button inside a dialog from one outside it.
  const within = new Map<string, string>();
  for (const n of nodes) {
    const lists = n.kind === 'element' || n.kind === 'repeat' ? [n.children] : n.kind === 'instance' ? Object.values(n.slots ?? {}) : n.kind === 'slot' ? [slotFallback(n)] : [];
    for (const list of lists) if (Array.isArray(list)) for (const c of list) within.set(c, n.id);
  }
  const inside = (id: string, host: string) => {
    for (let at = within.get(id), seen = 0; at && seen < 1000; at = within.get(at), seen++) if (at === host) return true;
    return false;
  };
  /** An optional tab's panel: a plain \`div\` without an anchor, the only child of an element shown on the tab's own condition. */
  const optionalPanel = (n: GraphNode, gate: Condition): boolean => {
    const holder = tree.nodes[gatedChild.get(n.id) ?? ''];
    if (holder?.kind !== 'element' || holder.unless || gateKey(holder.when) !== gateKey(gate)) return false;
    return n.kind === 'element' && !n.anchor && !n.collapseEmpty && !rendersAsCard(ctx, n) && !isCarouselTrack(n) && isBareTag(ctx, n, 'div');
  };
  const setValue = (id: string) => {
    const a = (tree.nodes[id] as LinkNode | undefined)?.stateAction;
    return a?.op === 'set' && typeof a.value === 'string' ? a.value : undefined;
  };
  for (const [name, s] of [...ctx.states].sort(([a], [b]) => a.localeCompare(b))) {
    const buttons = nodes.filter((n) => stateButton(n) && n.stateAction.state === name) as Array<GraphNode & { kind: 'link'; stateAction: StateAction }>;
    if (s.schema.type === 'item') {
      const list = s.schema.list;
      // Rendered once in every item of a repeat of the list that shows them all and is itself in the page whenever the
      // placement is (rendered once, unconditionally): reached from it through elements alone, none of them shown only
      // on a condition. Every item of the list has such content in each of those repeats, so a button can name it.
      const perItem = new Set<string>();
      const reachItem = (id: string) => {
        const n = tree.nodes[id];
        if (!n || perItem.has(id)) return;
        perItem.add(id);
        if (n.kind !== 'element' || n.when || n.unless || rendersAsCard(ctx, n) || isCarouselTrack(n)) return;
        for (const c of n.children) reachItem(c);
      };
      for (const r of nodes) if (r.kind === 'repeat' && repeatProp(r) === list && once.has(r.id) && !r.when && !r.unless && r.filter === undefined) r.children.forEach(reachItem);
      // The content shown only while its item is the active one (its one condition), which stays in the page, hidden on
      // screen while another item is active, so printing shows every item's.
      const panels = nodes
        .filter((n) => {
          if (!perItem.has(n.id) || n.unless !== undefined || !isStateRef(n.when) || n.when.$state !== name || n.anchor || (n as { overlay?: unknown }).overlay !== undefined) return false;
          if (n.kind === 'text') return !n.rich;
          return n.kind === 'element' && !n.collapseEmpty && !rendersAsCard(ctx, n) && !isCarouselTrack(n);
        })
        .map((n) => n.id);
      for (const p of panels) out.panels.set(p, { state: name, shows: true, perItem: true });
      // A button that selects its own item says whether that item's content is expanded, and names it in every repeat;
      // one that could be missing from its item, or with nothing to show, says whether its item is the active one.
      for (const b of buttons) {
        if (b.stateAction.op !== 'select') continue;
        out.buttons.set(b.id, panels.length && perItem.has(b.id) && !b.when && !b.unless ? { role: 'item', state: name, panels } : { role: 'pressed', state: name, value: true });
      }
      continue;
    }
    const overlay = [...out.overlays].find(([, o]) => o.state === name);
    if (overlay) {
      const [host, o] = overlay;
      for (const b of buttons) {
        const a = b.stateAction;
        if (!inside(b.id, host) && (a.op === 'toggle' || (a.op === 'set' && a.value === o.shows))) out.buttons.set(b.id, { role: 'dialog', state: name, overlay: host });
      }
      continue;
    }
    if (s.schema.type === 'enum') {
      // One list whose children are exactly one "set" button per option, all rendered once: always, or (an optional
      // tab, any but the starting option's) only on a condition that reads a property.
      const initial = s.schema.initial;
      const setters = buttons.filter((b) => b.stateAction.op === 'set' && once.has(b.id) && !b.unless && !b.anchor && (!b.when || (gateKey(b.when) !== null && b.stateAction.value !== initial)));
      const lists = [...new Set(setters.map((b) => parent.get(b.id)).filter((p): p is string => !!p))].filter((id) => {
        const list = tree.nodes[id];
        if (!panelHost(list, 'div') || list.kind !== 'element' || list.when || list.unless || list.children.length !== s.values.length) return false;
        const values = list.children.map((c) => (setters.some((b) => b.id === c) ? setValue(c) : undefined));
        return s.values.every((v) => values.includes(v));
      });
      // Each candidate's panels, one per option: an optional tab's is the one wrapped on its own condition. Only a
      // candidate whose every panel is found is a tab list, and only one may be: another row of the same buttons
      // (whose optional tabs have no panels of their own) leaves the list that has them alone.
      const resolved = lists
        .map((id) => {
          const list = tree.nodes[id] as GraphNode & { kind: 'element' };
          const panels = s.values.map((v) => {
            const gate = tree.nodes[list.children.find((c) => setValue(c) === v)!].when;
            return guarded.filter(({ n, g }) => g.state === name && g.shows === v && (gate ? optionalPanel(n, gate) : panelHost(n, 'div'))).map(({ n }) => n.id);
          });
          return { list, panels };
        })
        .filter(({ list, panels }) => panels.every((p) => p.length === 1) && !insidePanel(list.id, new Set(panels.flat())));
      if (resolved.length === 1) {
        const { list, panels } = resolved[0];
        out.lists.set(list.id, name);
        const gates: Array<{ value: string; gate: Condition }> = [];
        for (const c of list.children) {
          const value = setValue(c)!;
          const panel = panels[s.values.indexOf(value)][0];
          out.buttons.set(c, { role: 'tab', state: name, value, panel });
          out.panels.set(panel, { state: name, shows: value, tab: c });
          const gate = tree.nodes[c].when;
          if (gate) gates.push({ value, gate });
        }
        if (gates.length) out.gates.set(name, gates);
      }
      for (const b of buttons) if (b.stateAction.op === 'set' && !out.buttons.has(b.id)) out.buttons.set(b.id, { role: 'pressed', state: name, value: (b.stateAction as { value: string }).value });
      // A plain div holding only this choice's "set" buttons, each always shown, that make no tab list: a group.
      for (const id of new Set(setters.map((b) => parent.get(b.id)).filter((p): p is string => !!p))) {
        const group = tree.nodes[id];
        if (out.lists.has(id) || !panelHost(group, 'div') || group.kind !== 'element' || group.when || group.unless || group.children.length < 2) continue;
        if (group.children.every((c) => setters.some((b) => b.id === c && !b.when))) out.groups.set(id, name);
      }
      // With a group, what each option its buttons choose shows stays in the page, so a visitor whose browser runs no
      // scripts (whose buttons do nothing) reads every one of those options' (see CHOICE_OFF_CLASS). An option no
      // button of a group chooses is never offered there, so its content keeps its condition.
      // A choice that is also a tab list's (tabs, perhaps optional, with a row of shortcuts besides) keeps its panels'
      // rules alone.
      const offered = [...out.lists.values()].includes(name) ? new Set<string | undefined>() : new Set([...out.groups].filter(([, st]) => st === name).flatMap(([id]) => (tree.nodes[id] as GraphNode & { kind: 'element' }).children.map(setValue)));
      for (const { n, g } of guarded) if (g.state === name && typeof g.shows === 'string' && offered.has(g.shows) && !out.panels.has(n.id) && choiceHost(n)) out.panels.set(n.id, { state: name, shows: g.shows, choice: true });
      continue;
    }
    const toggles = buttons.filter((b) => b.stateAction.op === 'toggle');
    if (!toggles.length) continue;
    const hosts = (open: boolean) => guarded.filter(({ n, g }) => g.state === name && g.shows === open && panelHost(n)).map(({ n }) => n.id);
    const open = hosts(true).length ? true : hosts(false).length ? false : null;
    const panels = open === null ? [] : hosts(open);
    for (const p of panels) out.panels.set(p, { state: name, shows: open! });
    // All of the content stays in the page together, so a jump from one part to another works once it shows.
    const named = panels.filter((p) => !tree.nodes[p]?.anchor);
    for (const b of toggles) out.buttons.set(b.id, open === null ? { role: 'pressed', state: name, value: true } : { role: 'disclosure', state: name, open, panels: named });
  }
  return out;
}

/**
 * The nodes of a design kept in the page while its UI state hides them (see stateWidgets), closed dialogs and drawers
 * included: markup the page holds besides what the state shows at first, for the checks that read what a page ships.
 */
export function keptPanels(state: ProjectState, def: ComponentDefinition, memo: { brokenCards?: Set<string> } = {}): ReadonlySet<string> {
  const states = def.kind === 'managed' && def.tree ? stateLocals(def) : new Map<string, UiStateLocal>();
  if (!states.size) return new Set();
  // \`memo\` carries the site's card analysis from one definition to the next within a check.
  const ctx: EmitCtx = { state, file: defFile(def), imports: new Map(), instrument: false, def, tree: def.tree!, ctxExpr: '', items: [], rctx: { state }, indent: 0, locals: propLocals(def), states, brokenCards: memo.brokenCards };
  const widgets = stateWidgets(ctx);
  memo.brokenCards = ctx.brokenCards;
  return new Set([...widgets.panels.keys(), ...widgets.overlays.keys()]);
}

/**
 * The options of a design's choices that only an optional tab sets, by state, with the property condition the tab
 * shows on (see stateWidgets): a placement where that condition fails can never show the option.
 */
export function optionalTabGates(state: ProjectState, def: ComponentDefinition, memo: { brokenCards?: Set<string> } = {}): ReadonlyMap<string, ReadonlyArray<{ value: string; gate: Condition }>> {
  const states = def.kind === 'managed' && def.tree ? stateLocals(def) : new Map<string, UiStateLocal>();
  if (!states.size) return new Map();
  const ctx: EmitCtx = { state, file: defFile(def), imports: new Map(), instrument: false, def, tree: def.tree!, ctxExpr: '', items: [], rctx: { state }, indent: 0, locals: propLocals(def), states, brokenCards: memo.brokenCards };
  const gates = stateWidgets(ctx).gates;
  memo.brokenCards = ctx.brokenCards;
  return gates;
}

/** Tags the browser acts on by their place in the page, whatever their styles: never kept in it hidden. */
const PRESENCE_TAGS = new Set(['summary', 'legend', 'caption', 'figcaption', 'option', 'optgroup', 'source', 'track', 'title', 'base', 'meta', 'link', 'style', 'script']);

/** Whether an element always renders as \`tag\` (no property chooses its tag). */
function isBareTag(ctx: EmitCtx, node: GraphNode & { kind: 'element' }, tag: string): boolean {
  const { tags } = tagChoices(ctx, node);
  return tags.length === 1 && tags[0] === tag;
}

/**
 * The ID a tab or panel is named by, unique to the placement from \`$props.id()\`. The dots keep it apart from the
 * IDs a placement's headings take (\`uid-node\`).
 */
function widgetId(ctx: EmitCtx, nodeId: string, role: 'tab' | 'panel' | 'dialog', perItem = false): string {
  ctx.usesUid = true;
  // Content shown once per item of a list is named by its item too, encoded so no ID holds a space (see itemKey).
  const item = perItem ? ctx.items.at(-1) : undefined;
  if (item) useImport(ctx, '{ itemKey }', `${RUNTIME_DIR}/util.js`);
  return `\`\${uid}.${role}.${nodeId.replace(/[^A-Za-z0-9_-]/g, '_')}${item ? `.\${itemKey(${item}.id)}` : ''}\``;
}

/** A state's local compared with a value, as an expression. An item state is on for the item being emitted while it is the active one. */
function stateIs(ctx: EmitCtx, state: string, value: boolean | string): string {
  const s = ctx.states!.get(state)!;
  if (s.item) return value === false ? `!(${itemActiveExpr(ctx, s)})` : itemActiveExpr(ctx, s);
  const local = stateRead(ctx, state);
  return value === true ? local : value === false ? `!${local}` : `${local} === ${js(value)}`;
}

/**
 * Whether the item being emitted is an item state's active one. Validation keeps what reads it inside a repeat of its
 * list, where the nearest item is one of that list's; anywhere else it is never active.
 */
function itemActiveExpr(ctx: EmitCtx, s: UiStateLocal): string {
  const item = ctx.items.at(-1);
  return item ? `${s.item} === ${item}.id` : 'false';
}

/** The ARIA a button that changes state takes, from its part in the design (see stateWidgets). */
function stateButtonAttrs(ctx: EmitCtx, node: GraphNode & { kind: 'link' }): string {
  const role = ctx.widgets?.buttons.get(node.id);
  if (!role) return '';
  switch (role.role) {
    case 'tab': {
      useImport(ctx, '{ tabKey }', `${RUNTIME_DIR}/util.js`);
      const chosen = stateIs(ctx, role.state, role.value);
      const id = ` id={${widgetId(ctx, node.id, 'tab')}}`;
      return ` role="tab"${id} aria-selected={${chosen}} aria-controls={${widgetId(ctx, role.panel, 'panel')}} tabindex={${chosen} ? 0 : -1} onkeydown={tabKey}`;
    }
    case 'disclosure': {
      const ids = role.panels.map((p) => widgetId(ctx, p, 'panel'));
      const controls = !ids.length ? '' : ` aria-controls={${ids.length === 1 ? ids[0] : `[${ids.join(', ')}].join(' ')`}}`;
      return ` aria-expanded={${stateIs(ctx, role.state, role.open)}}${controls}`;
    }
    case 'pressed':
      return ` aria-pressed={${stateIs(ctx, role.state, role.value)}}`;
    case 'item': {
      // Its item's content in every repeat of the list, each named by the item.
      const ids = role.panels.map((p) => widgetId(ctx, p, 'panel', true));
      const controls = !ids.length ? '' : ` aria-controls={${ids.length === 1 ? ids[0] : `[${ids.join(', ')}].join(' ')`}}`;
      return ` aria-expanded={${stateIs(ctx, role.state, true)}}${controls}`;
    }
    case 'dialog': {
      const o = ctx.widgets!.overlays.get(role.overlay)!;
      return ` aria-haspopup="dialog" aria-expanded={${stateIs(ctx, role.state, o.shows)}} aria-controls={${widgetId(ctx, role.overlay, 'dialog')}}`;
    }
  }
}

/**
 * The ARIA of content that is a tab list or kept in the page (see stateWidgets). A tab list is named by its own label,
 * or the state's while that is blank; a tab's panel by its tab, unless it has a label of its own. (A tab list's own
 * label is written here, in place of elementLabelAttrs.)
 */
function stateElementAttrs(ctx: EmitCtx, node: GraphNode & { kind: 'element' | 'text' }): string {
  const own = node.kind === 'element' ? node.ariaLabel : undefined;
  const ownBlank = own === undefined || (!isBinding(own) && !String(own).trim());
  const list = ctx.widgets?.lists.get(node.id);
  const group = list === undefined ? ctx.widgets?.groups.get(node.id) : undefined;
  const named = list ?? group;
  if (named !== undefined) {
    const role = list !== undefined ? 'tablist' : 'group';
    const fallback = js(ctx.states!.get(named)!.schema.label);
    if (ownBlank) return ` role="${role}" aria-label={${fallback}}`;
    if (!isBinding(own)) return ` role="${role}" aria-label=${attrJs(String(own).trim())}`;
    useImport(ctx, '{ has }', `${RUNTIME_DIR}/util.js`);
    const value = bindExpr(ctx, own);
    return ` role="${role}" aria-label={has(${value}) ? ${value} : ${fallback}}`;
  }
  const panel = ctx.widgets?.panels.get(node.id);
  if (!panel || panel.choice) return '';
  // Content with an anchor keeps it as its id (anchorAttr), and no button names it.
  const id = node.anchor ? '' : ` id={${widgetId(ctx, node.id, 'panel', panel.perItem)}}`;
  if (!panel.tab) return id;
  const by = widgetId(ctx, panel.tab, 'tab');
  let labelledBy = ` aria-labelledby={${by}}`;
  if (!ownBlank && !isBinding(own)) labelledBy = '';
  else if (!ownBlank) {
    useImport(ctx, '{ has }', `${RUNTIME_DIR}/util.js`);
    labelledBy = ` aria-labelledby={has(${bindExpr(ctx, own)}) ? undefined : ${by}}`;
  }
  // Printed, every panel shows at once, under its tab's label (the tab list itself is left out).
  return `${id} role="tabpanel"${labelledBy} tabindex="0" data-tab-label={${choiceLabel(ctx, panel.tab)}}`;
}

/**
 * What a button that chooses one option of a choice says (a tab, or a pressed button such as a billing period's): its
 * label, or while that is blank, the label of the option it chooses, so no such button (and no printed panel) goes
 * unnamed.
 */
function choiceLabel(ctx: EmitCtx, buttonId: string): string {
  const tab = ctx.tree.nodes[buttonId] as LinkNode;
  const role = ctx.widgets?.buttons.get(buttonId);
  const chooses = role?.role === 'tab' || (role?.role === 'pressed' && typeof role.value === 'string') ? role : undefined;
  const s = chooses ? ctx.states?.get(chooses.state) : undefined;
  const option = chooses && s?.schema.type === 'enum' ? s.schema.options.find((o) => o.value === chooses.value)?.label : undefined;
  if (option === undefined) return bindExpr(ctx, tab.label);
  if (!isBinding(tab.label)) return js(String(tab.label ?? '').trim() ? tab.label : option);
  useImport(ctx, '{ has }', `${RUNTIME_DIR}/util.js`);
  const value = bindExpr(ctx, tab.label);
  return `has(${value}) ? ${value} : ${js(option)}`;
}

/**
 * A list's category filter (RepeatNode.filter) as a generated component runs it. Each placement holds the category
 * chosen (`local`, null for All) and works out from its list the items that render, the categories they name, whether
 * the pills show, the category in effect and how many items show, in locals named after it.
 */
interface FilterGen {
  /** The repeat. */
  repeat: RepeatNode;
  /** The element holding the repeat alone, which the pills go just above. */
  host: string;
  local: string;
  field: string;
  /** A choice field's options, as the generated helpers take them; undefined for a text field. */
  options?: Array<{ value: string; label: string }>;
}

/**
 * The design's working category filters, in the order of their repeats' IDs. A filter validation reports
 * (repeatFilterProblem) is left out, so its items render as a plain list, every one showing.
 */
function repeatFilters(def: ComponentDefinition): FilterGen[] {
  // Any design with a tree: a copy being converted to code is generated from its design before it is stored.
  const tree = def.tree;
  if (!tree) return [];
  const out: FilterGen[] = [];
  const parents = parentMap(tree);
  for (const id of Object.keys(tree.nodes).sort()) {
    const n = tree.nodes[id];
    if (n?.kind !== 'repeat' || n.filter === undefined || repeatFilterProblem(def, n)) continue;
    const list = def.properties[repeatProp(n)!] as ListProp;
    const field = list.fields[n.filter.field];
    out.push({ repeat: n, host: parents.get(n.id)!, local: `so_filter_${out.length}`, field: n.filter.field, options: field.type === 'enum' ? field.options.map((o) => ({ value: o.value, label: o.label })) : undefined });
  }
  return out;
}

/** The helpers' arguments after an item's category: a choice field's options, or none for text. */
const filterOptionsArg = (f: FilterGen) => (f.options ? `, ${js(f.options)}` : '');

/**
 * The script of a design's category filters: per filter, the category chosen (null, All, at first) and what follows
 * from it. Only items that render count: a page list's card whose page has gone names no category and is not counted.
 * The pills show while the filter is on, the repeat renders and its items name two categories or more; otherwise
 * every item shows. A category chosen that no item names any more shows every item, until it is named again.
 */
function filterScript(ctx: EmitCtx): string {
  if (!ctx.filters?.length) return '';
  useImport(ctx, '{ filterCategories }', `${RUNTIME_DIR}/util.js`);
  useImport(ctx, '{ filterKey }', `${RUNTIME_DIR}/util.js`);
  const lines: string[] = [];
  for (const f of ctx.filters) {
    const r = f.repeat;
    const shown = renderCondition(ctx, r, new Set());
    // The items' own conditions, read for each item as the list renders it.
    const listSchema = bindingSchema(ctx, r.list);
    ctx.items.push('item');
    ctx.repeats = [...(ctx.repeats ?? []), r.id];
    ctx.lists = [...(ctx.lists ?? []), ...(listSchema ? [listSchema] : [])];
    const conds = r.children.map((c) => (ctx.tree.nodes[c] ? renderCondition(ctx, ctx.tree.nodes[c], new Set()) : 'false'));
    ctx.items.pop();
    ctx.repeats = ctx.repeats.slice(0, -1);
    if (listSchema) ctx.lists = ctx.lists.slice(0, -1);
    const renders = conds.some((c) => c === null) ? null : conds.join(' || ');
    const rows = `(${bindExpr(ctx, r.list)} ?? [])${renders ? `.filter((item) => ${renders})` : ''}`;
    const on = [r.filter!.when ? conditionExpr(ctx, r.filter!.when, false) : null, `${f.local}_options.length > 1`].filter(Boolean).join(' && ');
    const key = `filterKey(${itemField('item', f.field)}${filterOptionsArg(f)})`;
    lines.push(
      `\tlet ${f.local} = $state(null);`,
      `\tconst ${f.local}_rows = $derived(${shown ? `${shown} ? ${rows} : []` : rows});`,
      `\tconst ${f.local}_options = $derived(filterCategories(${f.local}_rows, ${js(f.field)}${filterOptionsArg(f)}));`,
      `\tconst ${f.local}_on = $derived(${on});`,
      `\tconst ${f.local}_active = $derived(${f.local}_on && ${f.local}_options.some((o) => o.key === ${f.local}) ? ${f.local} : null);`,
      `\tconst ${f.local}_count = $derived(${f.local}_active === null ? ${f.local}_rows.length : ${f.local}_rows.filter((item) => ${key} === ${f.local}_active).length);`
    );
  }
  useImport(ctx, '{ visitorText as so_visitorText }', `${RUNTIME_DIR}/${VISITOR_TEXT_FILE}`);
  // The pills work once the page's script runs: before that (and without it) every item shows and they are disabled.
  lines.push(`\tconst so_text = so_visitorText();`, `\tlet so_filter_ready = $state(false);`, `\t$effect(() => {`, `\t\tso_filter_ready = true;`, `\t});`);
  return lines.join('\n') + '\n';
}

/**
 * The row of category pills a filter shows just above the element holding its repeat: All, then each category its
 * items name, as buttons that say whether they are pressed, and a status saying how many items show, which screen
 * readers announce when it changes. Printed, the row is left out (see generateComponentsCss). Back and Forward bring
 * the category back as the visitor left it in that history entry. In the editor the row also takes the bridge's
 * request to show every item again, so an item the filter hides can be revealed.
 */
function filterBar(ctx: EmitCtx, f: FilterGen, hidden: string | null): string {
  const p = pad(ctx);
  useImport(ctx, '{ fill as so_fill }', `${RUNTIME_DIR}/${VISITOR_TEXT_FILE}`);
  const cls = hidden ? `{['so-filter', ${hidden}]}` : '"so-filter"';
  const editor = ctx.instrument ? ` data-so-filter onsofilterreset={() => (${f.local} = null)}` : '';
  useImport(ctx, '{ rememberSearch as so_rememberSearch }', `${RUNTIME_DIR}/search-history.js`);
  const keep = ` {@attach (bar) => so_rememberSearch(bar, { capture: () => ({ category: ${f.local} }), restore: (saved) => (${f.local} = typeof saved.category === 'string' ? saved.category : null) })}`;
  const pill = (pressed: string, set: string, label: string) =>
    `<button type="button" class="so-filter__pill" aria-pressed={${pressed}} disabled={!so_filter_ready} onclick={() => (${f.local} = ${set})}>{${label}}</button>`;
  const option = `${f.local}_option`;
  return [
    `${p}{#if ${f.local}_on}`,
    `${p}\t<div class=${cls} role="group" aria-label={so_text().filterLabel}${editor}${keep}>`,
    `${p}\t\t${pill(`${f.local}_active === null`, 'null', 'so_text().filterAll')}`,
    `${p}\t\t{#each ${f.local}_options as ${option} (${option}.key)}`,
    `${p}\t\t\t${pill(`${f.local}_active === ${option}.key`, `${option}.key`, `${option}.label`)}`,
    `${p}\t\t{/each}`,
    `${p}\t\t<p class="so-filter__status so-visually-hidden" role="status">{so_fill(${f.local}_count === 1 ? so_text().filterOne : so_text().filterMany, { count: ${f.local}_count })}</p>`,
    `${p}\t</div>`,
    `${p}{/if}`
  ].join('\n');
}

/** The class an item of a filtered list takes while the category chosen is not its own (see FilterGen). */
function filterItemClass(ctx: EmitCtx, node: GraphNode): string | null {
  const f = ctx.items.length === 1 ? ctx.filters?.find((x) => x.repeat.children.includes(node.id) && ctx.repeats?.at(-1) === x.repeat.id) : undefined;
  if (!f) return null;
  const item = ctx.items[0];
  return `${f.local}_active !== null && filterKey(${itemField(item, f.field)}${filterOptionsArg(f)}) !== ${f.local}_active && ${js(FILTER_OFF_CLASS)}`;
}

/**
 * The classes that hide an element while it stays in the page, as class-list expressions: a panel's while its own
 * condition fails, and a collapsing element's while only kept content would keep it there (none of its children shows),
 * hiding where that content hides: an option's content (CHOICE_OFF_CLASS) in print too, the rest on screen only.
 */
function offClasses(ctx: EmitCtx, node: GraphNode): string[] {
  if (!ctx.widgets?.panels.size) return [];
  const out: string[] = [];
  const panel = ctx.widgets.panels.get(node.id);
  if (panel) out.push(`!(${conditionExpr(ctx, (node.when ?? node.unless) as Condition, !node.when)}) && ${js(panel.choice ? CHOICE_OFF_CLASS : STATE_OFF_CLASS)}`);
  if (node.kind !== 'element' || !node.collapseEmpty) return out;
  const present = childrenCondition(ctx, node, new Set(), true);
  const printed = childrenCondition(ctx, node, new Set(), 'print');
  const shown = childrenCondition(ctx, node, new Set());
  if (printed !== present && printed) out.push(`!(${printed}) && ${js(CHOICE_OFF_CLASS)}`);
  if (shown !== printed && shown) out.push(`!(${shown}) && ${js(STATE_OFF_CLASS)}`);
  return out;
}

function useImport(ctx: EmitCtx, name: string, path: string) {
  ctx.imports.set(name, relImport(ctx.file, path));
}

function bindExpr(ctx: EmitCtx, v: unknown, schema?: PropSchema): string {
  // UI state reads the placement's own `$state` local, so what reads it follows the design's buttons. State the design
  // cannot hold (a damaged declaration) shows the value it starts at.
  if (isStateRef(v)) {
    const s = ctx.states?.get(v.$state);
    // An item state reads, in a repeat of its list, as whether this item is the active one.
    if (s?.item) return itemActiveExpr(ctx, s);
    return s ? stateRead(ctx, v.$state) : js(stateInitial(ctx.def ?? undefined, v.$state) ?? null);
  }
  if (isBinding(v)) {
    if ('$prop' in v) {
      const local = ctx.locals.get(v.$prop);
      if (!local) return 'undefined';
      // One field of an object property; a name the object lacks reads as nothing (validation reports it).
      return v.field === undefined ? local : `${local}?.[${js(v.field)}]`;
    }
    // An entry's field is read before a layout is written (see ./entry-template); anywhere else it reads nothing.
    if (!('$item' in v)) return 'undefined';
    // Outside every list there is no item to read (validation reports it), so the field is empty.
    const itemVar = ctx.items[ctx.items.length - 1];
    return itemVar ? itemField(itemVar, v.$item) : 'undefined';
  }
  return js(schema ? resolveValue(schema, v, ctx.rctx) : v);
}

/** Identifier suffix for slot snippet names (always prefixed, so reserved words are safe). */
function safeIdent(name: string): string {
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name) ? name : `_${name.replace(/[^a-zA-Z0-9_]/g, '_')}`;
}

/** The identifier a slot's snippet is generated under. */
export const slotIdent = (slot: string) => `slot_${safeIdent(slot)}`;

/**
 * The local a managed component reads a slot's content from: the prop's own name, unless a component placed in its
 * design has a slot generated under that same name. The design gives such a component a snippet of that name for its
 * slot (empty ones too, in the editor's preview), and inside those snippets the name means the snippet: a slot of this
 * design shown there would render that snippet instead, or itself, forever.
 */
function slotLocal(state: ProjectState, def: ComponentDefinition | null | undefined, slot: string): string {
  const ident = slotIdent(slot);
  const shadowed = Object.values(def?.tree?.nodes ?? {}).some((n) => {
    if (n.kind !== 'instance') return false;
    const inner = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
    return [...Object.keys(inner?.slots ?? {}), ...Object.keys(n.slots ?? {})].some((k) => slotIdent(k) === ident);
  });
  return shadowed ? `so_given_${safeIdent(slot)}` : ident;
}

function idAttrs(ctx: EmitCtx, nodeId: string): string {
  if (!ctx.instrument) return '';
  const c = ctx.def ? `data-so-ctx={__so}` : `data-so-ctx=${attrJs(ctx.ctxExpr)}`;
  return ` ${c} data-so-node="${nodeId}"${itemsAttr(ctx, nodeId)}`;
}

/**
 * Editor variants: the repeated items a node is rendered for, as the expression of their IDs joined by commas, or
 * null outside every repeat. A definition's root is never inside a repeat of its own: it is rendered for the items
 * its placement sits in, in the design around it (`__so_at`), so selecting a placement in the second item of a list
 * finds only that one.
 */
function itemsExpr(ctx: EmitCtx, nodeId: string): string | null {
  // Each item ID escapes "%" and ",", so an ID with a comma still reads back as one item (see model.ts itemPathOf).
  // Plain string methods: no global a property's name could hide, and nothing that can throw on odd characters.
  if (ctx.items.length) return `[${ctx.items.map((i) => `(${i}.id + '').replaceAll('%', '%25').replaceAll(',', '%2C')`).join(', ')}].join(',')`;
  return ctx.def && nodeId === ctx.def.tree?.rootIds[0] ? '__so_at' : null;
}
function itemsAttr(ctx: EmitCtx, nodeId: string): string {
  const items = itemsExpr(ctx, nodeId);
  return items === null ? '' : items === '__so_at' ? ' data-so-items={__so_at || undefined}' : ` data-so-items={${items}}`;
}

/** Names safe to write into a class: what `defKey`, node IDs and variant IDs are made of. */
const CLASS_PART = /^[A-Za-z0-9_-]{1,80}$/;
/** A `defKey`, which spells out an unusual ID whole and so runs longer. */
const CLASS_KEY = /^[A-Za-z0-9_-]{1,400}$/;

/**
 * Inert copies of the classes a detached node had in its design (`so--d-…`). No definition's class can start that
 * way (`defKey` trims leading punctuation), so no component rule matches them, while the theme's hooks on class
 * endings (a dark section's colours, print rules) read them as before.
 */
export function detachedClasses(node: Pick<GraphNode, 'detachedFrom'>): string[] {
  const d = node.detachedFrom;
  if (!d || typeof d !== 'object' || !CLASS_KEY.test(String(d.component)) || !CLASS_PART.test(String(d.node))) return [];
  const out = [`so--d-${d.component}__${d.node}`];
  const options = d.options && typeof d.options === 'object' ? d.options : {};
  for (const axis of Object.keys(options).sort()) if (CLASS_PART.test(axis) && CLASS_PART.test(String(options[axis]))) out.push(`so--d-${d.component}--${axis}-${options[axis]}`);
  return out;
}

function classExpr(ctx: EmitCtx, node: GraphNode, extra: string[] = []): string {
  // An interaction group's element carries the class its group state rules name (see groupStateSelector).
  const detached = [...(isInteractionGroup(node) ? [js(INTERACTION_GROUP_CLASS)] : []), ...detachedClasses(node).map(js)];
  if (ctx.def) {
    const parts = [js(nodeClass(ctx.def, node.id)), ...detached, ...extra];
    for (const [pid, p] of Object.entries(ctx.def.parts)) {
      if (p.nodeId !== node.id) continue;
      parts.push(`so_o?.[${js(pid)}]`);
      // A part shown once per list item also takes the class of its own item's styles.
      if (ctx.items.length && repeatedPartList(ctx.def, pid)) parts.push(`so_oi?.[${ctx.items[ctx.items.length - 1]}.id]?.[${js(pid)}]`);
    }
    const root = node.id === ctx.def.tree?.rootIds[0];
    for (const [axis] of root ? axesOf(ctx.def) : nodeAxes(ctx.def, node.id).map((a) => [a])) parts.push(`\`so-${defKey(ctx.def.id)}--${axis}-\${${variantProp(axis)}}\``);
    if (root) parts.push('className');
    // Kept in the page while its state hides it: hidden on screen, shown in print (see stateWidgets).
    parts.push(...offClasses(ctx, node));
    // An item whose category is not the one chosen, likewise (see FilterGen).
    const filtered = filterItemClass(ctx, node);
    if (filtered) parts.push(filtered);
    return `{[${parts.join(', ')}]}`;
  }
  const parts = [js(pageNodeClass(node.id)), ...detached, ...extra];
  if (ctx.entryNav?.has(node.id)) parts.push(js(ENTRY_NAV_CLASS));
  return `{[${parts.join(', ')}]}`;
}

/** True for the root node of the definition being emitted. */
function isDefRoot(ctx: EmitCtx, node: GraphNode): boolean {
  return !!ctx.def && node.id === ctx.def.tree?.rootIds[0];
}

/** The anchor as an id. A definition's root takes the anchor its placement gives it (`so_id`) first. */
function anchorAttr(ctx: EmitCtx, node: GraphNode): string {
  if (isDefRoot(ctx, node)) return node.anchor ? ` id={so_id ?? ${js(node.anchor)}}` : ' id={so_id}';
  return node.anchor ? ` id=${attrJs(node.anchor)}` : '';
}

/**
 * Whether the site has entrances (see generator/appear.ts). Only then do designs take one from their placements
 * (`so_appear`) and an item's place in a staggered list (`so_stagger`), so a site without them is generated as
 * before.
 */
function appearPlumbing(state: ProjectState): boolean {
  // Asked of every node written, and answering reads the collections' pages: once per state in a cached run, and
  // once per run without a cache.
  return isTracked(state) ? derived(state, 'usesAppear', usesAppear) : perRun(state, 'usesAppear', usesAppear);
}

/**
 * The key an item of a staggered list enters by (see generator/appear.ts): the list, then a space, then the item. The
 * list is the placement (\`$props.id()\`), the repeat and the item of each list around it, so two placements of one
 * design, two lists in one section and the copies of a list inside each item of another all count their own steps.
 */
function staggerKey(ctx: EmitCtx): string {
  // A page or layout (an archive layout given whole can hold a staggered list) is shown once per page, with no
  // placement to tell apart and no \`uid\`: its keys start with a dot, which no placement's \`uid\` leaves empty.
  if (ctx.def) ctx.usesUid = true;
  const items = ctx.items;
  const outer = items.slice(0, -1);
  if (outer.length) useImport(ctx, '{ itemKey }', `${RUNTIME_DIR}/util.js`);
  const repeat = (ctx.repeats?.at(-1) ?? '').replace(/[^A-Za-z0-9_-]/g, '_');
  return `{\`${ctx.def ? '${uid}' : ''}.${repeat}${outer.map((v) => `.\${itemKey(${v}.id)}`).join('')} \${${items[items.length - 1]}.id}\`}`;
}

/** The entrance a top-level section of a page or collection layout takes from the site's motion style, when that is where its entrance comes from. */
function siteAppearOf(ctx: EmitCtx, nodeId: string): AppearPreset | undefined {
  return ctx.siteAppear && Object.hasOwn(ctx.siteAppear, nodeId) ? ctx.siteAppear[nodeId] : undefined;
}

/**
 * The entrance a placement chose for its design's root, as a design converted to code writes it in (EmitCtx.standalone):
 * its preset, the way its lift travels and its wait, each unset where the placement follows the design.
 */
export type PlacedEntrance = { appear?: AppearPreset | 'none'; from?: AppearFrom; delay?: AppearDelay };

/** A node's own lift direction and wait (`appearFrom`, `appearDelay`), each only while it is one the editor knows. */
function ownModifiers(node: GraphNode): { from?: AppearFrom; delay?: AppearDelay } {
  const from = (node.kind === 'element' || node.kind === 'instance') && isAppearFrom(node.appearFrom) ? node.appearFrom : undefined;
  const delay = (node.kind === 'element' || node.kind === 'instance' || node.kind === 'text' || node.kind === 'image') && isAppearDelay(node.appearDelay) ? node.appearDelay : undefined;
  return { from, delay };
}

/** The data attributes a chosen preset's lift direction and wait add: only a lift travels, and no wait says nothing. */
function modifierAttrs(preset: string | undefined, from: AppearFrom | undefined, delay: AppearDelay | undefined): string {
  if (!preset) return '';
  return `${preset === 'lift' && from === 'above' ? ' data-appear-from="above"' : ''}${delay ? ` data-appear-delay="${delay}"` : ''}`;
}

/**
 * The entrance as data attributes (see generator/appear.ts): the container's own preset (or, for a top-level section
 * of a page or collection layout that chooses none, the site's), and, for an item of a staggered list, the item it belongs to. A
 * definition's root takes what its placement gives it first; `none` there turns the design's own entrance off. Its
 * lift direction and wait follow the same way, each on its own.
 */
function appearAttrs(ctx: EmitCtx, node: GraphNode): string {
  // A site no visitor can meet an entrance on (a design's only placement turned it off, nothing places it) shows none.
  if (!ctx.standalone && !appearPlumbing(ctx.state)) return '';
  if (node.kind === 'image') {
    // An image enters by its own choice, at a design's root too, where its placements follow it (entranceCapable):
    // SoImage frames it, so the picture settles or uncovers inside a box that stays where it is. In a staggered list
    // its key names the list and the item, as a container's does, so the list's photos count their steps together.
    if (!isImageAppearPreset(node.appear)) return '';
    const out = ` data-appear=${js(node.appear)}${modifierAttrs(node.appear, undefined, ownModifiers(node).delay)}`;
    if (isDefRoot(ctx, node)) return ctx.standalone ? out : `${out} data-appear-stagger={so_stagger}`;
    return ctx.staggered?.has(node.id) ? `${out} data-appear-stagger=${staggerKey(ctx)}` : out;
  }
  // A heading reveals its words or lines only while every tag it can render is a heading (a choice of tags may have changed);
  // rich text that is one heading (a link in it) fades in whole.
  const words = node.kind === 'text' && revealsWords(node) && (node.rich || tagChoices(ctx, node).tags.every(isHeadingTag));
  const own = node.kind === 'element' && isAppearPreset(node.appear) ? node.appear : words && node.kind === 'text' ? (node.rich ? 'fade' : node.appear) : undefined;
  const mods = ownModifiers(node);
  let out = '';
  if (isDefRoot(ctx, node) && ctx.standalone) {
    const chosen = ctx.standalone.appear === 'none' ? undefined : isAppearPreset(ctx.standalone.appear) ? ctx.standalone.appear : own;
    if (chosen) out = ` data-appear=${js(chosen)}${modifierAttrs(chosen, ctx.standalone.from ?? mods.from, ctx.standalone.delay ?? mods.delay)}`;
  } else if (isDefRoot(ctx, node)) {
    out = ` data-appear={so_appear === 'none' ? undefined : so_appear${own ? ` ?? ${js(own)}` : ''}} data-appear-stagger={so_stagger}`;
    // Its placement's lift direction and wait, else its own: the observer reads them only beside an entrance, and only
    // a lift travels (a root heading has no direction of its own, but its placement's lift has one).
    out += ` data-appear-from={so_appear_from${mods.from ? ` ?? ${js(mods.from)}` : ''}}`;
    out += ` data-appear-delay={so_appear_delay${mods.delay !== undefined ? ` ?? ${js(mods.delay)}` : ''}}`;
  } else {
    const shown = own ?? siteAppearOf(ctx, node.id);
    if (shown) out = ` data-appear=${js(shown)}${modifierAttrs(shown, mods.from, mods.delay)}`;
  }
  if (own && ctx.staggered?.has(node.id)) out += ` data-appear-stagger=${staggerKey(ctx)}`;
  return out;
}

function pad(ctx: EmitCtx): string {
  return '\t'.repeat(ctx.indent);
}

function emitNodes(ctx: EmitCtx, ids: string[]): string {
  return ids.map((id) => emitNode(ctx, id)).filter(Boolean).join('\n');
}

function propSchemaFor(ctx: EmitCtx, v: unknown): PropSchema | undefined {
  if (!ctx.def || !isBinding(v) || !('$prop' in v)) return undefined;
  return propBindingSchema(ctx.def.properties, v);
}

/** Elements browse controls cannot be placed directly inside: lists, text, and a summary (their content is not flow). */
const NO_FORM_INSIDE = new Set(['ul', 'ol', 'dl', 'p', 'span', 'summary']);

/**
 * The listings visitors may browse in the emitted tree, each by the node its controls are placed around (see
 * browseWrap): a connected list's placement (`prop:<node>|<prop>`), and the element holding a collection query's
 * loop (`repeat:<node>`), or the loop itself when nothing holds it. From there the controls go up past whatever
 * cannot hold them beside it: a list, text, a summary, a row or grid (whose items they would become), a tag a
 * property chooses, and anything inside a linked card (controls inside a link). They never leave what shows and
 * hides the listing: a slot's own content, a placement's slot content, a disclosure, a dialog or drawer, a tab panel,
 * another list's items, or an element shown only while a condition holds or at some screen sizes. Held directly by
 * one of those, the loop itself is wrapped, so the controls show and hide with its rows. Kept from going higher, they
 * stay where a list or text can still hold them; a listing that could only have them inside a link has none.
 */
function browseListings(ctx: EmitCtx): Map<string, string[]> {
  if (ctx.browseHosts) return ctx.browseHosts;
  const hosts = new Map<string, string[]>();
  const add = (host: string, key: string) => hosts.set(host, [...(hosts.get(host) ?? []), key]);
  const nodes = ctx.tree.nodes && typeof ctx.tree.nodes === 'object' ? ctx.tree.nodes : {};
  const parents = new Map<string, GraphNode>();
  for (const n of Object.values(nodes)) if (n && typeof n === 'object') for (const cl of childLists(n)) for (const c of cl.ids) parents.set(c, n);
  // What shows and hides what it holds on its own: a slot's own content, a placement's slot content (which its
  // design places where it likes), a list's items, a disclosure, an element hidden at some screen size, a dialog or
  // drawer, a tab panel.
  const boundary = (n: GraphNode) =>
    n.kind === 'slot' || n.kind === 'repeat' || n.kind === 'instance' || (n.kind === 'element' && n.tag === 'details') || Object.values((n as { styles?: Record<string, unknown> }).styles ?? {}).some((sc) => (sc as { hidden?: unknown } | null)?.hidden === true) || !!ctx.widgets?.panels.has(n.id) || !!ctx.widgets?.overlays.has(n.id);
  // A node shown only while a condition holds keeps the controls with it: the condition encloses them both.
  const gated = (n: GraphNode) => n.when !== undefined || n.unless !== undefined || (n.kind === 'element' && !!n.collapseEmpty);
  // Elements a browse landmark cannot be a child of (a tag a property chooses may be one), and those whose items it
  // would only become one of.
  const invalidParent = (n: GraphNode | undefined) => n?.kind === 'element' && (isBinding(n.tag) || NO_FORM_INSIDE.has(n.tag));
  const holdsNoForm = (n: GraphNode) => invalidParent(n) || (n.kind === 'element' && (n.styles?.base?.layout === 'row' || n.styles?.base?.layout === 'grid'));
  const inLink = (n: GraphNode | undefined) => {
    for (let at = n, hops = 0; at && hops < 200; at = parents.get(at.id), hops++) if (isCardLink(at)) return true;
    return false;
  };
  /**
   * Where the controls go for a listing starting at `start`, or undefined when there is nowhere they may (only
   * inside a link, a list or text): the listing then shows without them.
   */
  const hostOf = (start: GraphNode): string | undefined => {
    const chain = [start];
    // Never onto an item a list repeats, where the controls would be one more item each time.
    for (let host = start, up = parents.get(host.id), hops = 0; up && !gated(host) && !boundary(up) && parents.get(up.id)?.kind !== 'repeat' && (holdsNoForm(up) || inLink(up)) && hops < 200; host = up, up = parents.get(host.id), hops++) chain.push(up);
    // The highest of them whose parent may hold the controls; none, when none may.
    return [...chain].reverse().find((h) => !invalidParent(parents.get(h.id)) && !inLink(parents.get(h.id)))?.id;
  };
  for (const id of Object.keys(nodes).sort()) {
    const n = nodes[id];
    if (n?.kind === 'instance') {
      const host = hostOf(n);
      if (host) for (const prop of Object.keys(n.listSources ?? {}).sort()) add(host, `prop:${n.id}|${prop}`);
    } else if (n?.kind === 'repeat' && isCollectionLoop(n) && loopBrowses(n)) {
      const holder = parents.get(n.id);
      const host = hostOf(holder && !boundary(holder) ? holder : n);
      if (host) add(host, `repeat:${n.id}`);
    }
  }
  return (ctx.browseHosts = hosts);
}

/**
 * A browsed listing's rows as the place showing them reads them: every row, until a visitor uses a control and the
 * rows that match are known, in the order chosen. The rows and what the controls read of each are declared once in
 * the script; the slot is told what the listing browses, so its host is placed in the controls (see browseWrap).
 */
function browsedRows(ctx: EmitCtx, slot: BrowseSlot, rows: string, listing: NonNullable<ReturnType<typeof listingBrowse>>, name: string, today?: OnDay): string {
  const n = slot.n;
  // On one line, which export reads past (see main/export.ts): a line or paragraph separator in an entry's text is
  // written as its escape.
  const data = js(listing.rows).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  if (today) {
    // A listing picked on the visitor's date (see ./today.ts) holds every row it could list, the controls' rows by
    // their place among them; the controls find only among those listed on the day it is, and show the rows they match.
    useImport(ctx, TODAY_IMPORT, `${RUNTIME_DIR}/${TODAY_FILE}`);
    (ctx.browseData ??= []).push(
      `\tconst so_all_${n} = ${rows};`,
      `\tconst so_pick_${n} = $derived(soPickOnDay(${js(today.dates)}, ${js(today.sel)}, ${dayExpr(today)}));`,
      `\tconst so_rows_${n} = $derived(so_pick_${n}.map((so_i) => so_all_${n}[so_i]));`,
      `\t${BROWSE_DATA_PREFIX}${n} = ${data};`
    );
    slot.browse = { controls: listing.controls, size: listing.rows.length, name, only: `so_pick_${n}` };
    return `(so_matches_${n} ? so_matches_${n}.map((so_m) => so_all_${n}[so_m.i]) : so_rows_${n})`;
  }
  (ctx.browseData ??= []).push(`\tconst so_rows_${n} = ${rows};`, `\t${BROWSE_DATA_PREFIX}${n} = ${data};`);
  slot.browse = { controls: listing.controls, size: listing.rows.length, name };
  return `(so_matches_${n} ? so_matches_${n}.map((so_m) => so_rows_${n}[so_m.i]) : so_rows_${n})`;
}

/**
 * How the declaration of what a browsed listing's controls read starts, on a line of its own in the script: the
 * words and values of its entries, which name no file (see main/export.ts).
 */
export const BROWSE_DATA_PREFIX = 'const so_browse_';

/**
 * A browsed listing's host, placed in its controls: the controls just above it (in the site's container when it is a
 * page's section), and the host given the rows that match through the content snippet (see BROWSE_SVELTE).
 */
function browseWrap(ctx: EmitCtx, slot: BrowseSlot, inner: string, section: boolean): string {
  const p = pad(ctx);
  const { controls, size, name, only } = slot.browse!;
  const n = slot.n;
  useImport(ctx, 'SoBrowse', `${RUNTIME_DIR}/${BROWSE_COMPONENT_FILE}`);
  // Snippets of names no property's local takes, passed by name: inside a snippet called `content`, a design's own
  // property `content` would read the snippet.
  return [
    ...(section ? [`${p}{#snippet so_listing_frame_${n}(so_bar)}`, `${p}\t<div class="so-container">{@render so_bar()}</div>`, `${p}{/snippet}`] : []),
    `${p}{#snippet so_listing_${n}(so_matches_${n})}`,
    indentBlock(inner),
    `${p}{/snippet}`,
    `${p}<SoBrowse controls={${js(controls)}} load={() => ({ default: so_browse_${n} })}${only ? ` only={${only}}` : ''} size={${size}} name={${js(name)}} content={so_listing_${n}}${section ? ` frame={so_listing_frame_${n}}` : ''} />`
  ].join('\n');
}

/**
 * A list whose query compares a date with today, as the page lists it on the visitor's date (see ./today.ts): `rows`
 * are every row it could list; until the visitor's date is known, those listed on the date the site was generated.
 */
function onDayRows(ctx: EmitCtx, rows: string, today: OnDay): string {
  useImport(ctx, TODAY_IMPORT, `${RUNTIME_DIR}/${TODAY_FILE}`);
  return `soOnDay(${rows}, ${js(today.dates)}, ${js(today.sel)}, ${dayExpr(today)})`;
}

/** The date a list picked by day is shown for: the visitor's, else the day the site was built, else generated. */
const dayExpr = (today: OnDay): string => `$soToday ?? soBuiltOn ?? ${js(today.day)}`;

function emitNode(ctx: EmitCtx, id: string): string {
  const node = ctx.tree.nodes[id];
  if (!node) return '';
  const p = pad(ctx);
  // The listings visitors may browse around this node, each with a number of its own in the file.
  const keys = browseListings(ctx).get(node.id) ?? [];
  const slots = keys.map((key) => {
    const slot: BrowseSlot = { n: (ctx.browseCount = (ctx.browseCount ?? 0) + 1) - 1 };
    (ctx.browse ??= new Map()).set(key, slot);
    return slot;
  });
  let out = emitNodeInner(ctx, node);
  for (const key of keys) ctx.browse!.delete(key);
  // Each listing that turned out to browse something places the node in its controls.
  const section = !ctx.def && Array.isArray(ctx.tree.rootIds) && ctx.tree.rootIds.includes(node.id);
  for (const slot of slots) if (slot.browse) out = browseWrap(ctx, slot, out, section);
  // A list's category pills go just above the element holding it, shown and hidden with it.
  const filter = ctx.filters?.find((f) => f.host === node.id);
  if (filter) {
    const off = offClasses(ctx, node);
    out = `${filterBar(ctx, filter, off.length ? off.join(', ') : null)}\n${out}`;
  }
  // A collapsing element stays while any child is in the page: a hidden panel inside keeps it, hidden too (offClasses).
  const children = node.kind === 'element' && node.collapseEmpty && ctx.def ? childrenCondition(ctx, node, new Set(), true) : null;
  if (children) {
    useImport(ctx, '{ has }', `${RUNTIME_DIR}/util.js`);
    // An empty list of images (a Gallery's, a Carousel's) shows the author where they will go, only while editing.
    const marker = node.kind === 'element' ? emptyImageListMarker(ctx, node) : '';
    if (marker) ctx.usesEditing = true;
    out = `${p}{#if ${children}}\n${indentBlock(out)}\n${p}${marker ? `{:else if so_editing}\n${p}\t${marker}\n${p}` : ''}{/if}`;
  }
  // A panel kept in the page shows and hides by its condition through a class instead, and a dialog or drawer opens
  // and closes by it (see stateWidgets).
  if (ctx.widgets?.panels.has(node.id) || ctx.widgets?.overlays.has(node.id)) return out;
  // A page's elements show what they hold; inside a collection loop each row decides its own conditions.
  if (node.when && (ctx.def || ctx.inLoop)) out = `${p}{#if ${conditionExpr(ctx, node.when, false)}}\n${indentBlock(out)}\n${p}{/if}`;
  if (node.unless && (ctx.def || ctx.inLoop)) out = `${p}{#if ${conditionExpr(ctx, node.unless, true)}}\n${indentBlock(out)}\n${p}{/if}`;
  return out;
}

/**
 * A condition as a Svelte expression: `has(value)` for a plain binding (negated for `unless`), or a strict
 * comparison with the literal, so a property set to `"video"` or an item whose `featured` is `true` decides it.
 */
function conditionExpr(ctx: EmitCtx, c: Condition, negate: boolean): string {
  // Whether this item is an item state's active one is already true or false.
  const item = isStateRef(c) ? ctx.states?.get(c.$state) : undefined;
  if (item?.item) return `${negate ? '!' : ''}(${itemActiveExpr(ctx, item)})`;
  if (isComparison(c)) {
    const equal = 'eq' in c;
    const value = equal ? c.eq : c.ne;
    return `${bindExpr(ctx, c.ref)} ${equal !== negate ? '===' : '!=='} ${js(value)}`;
  }
  useImport(ctx, '{ has }', `${RUNTIME_DIR}/util.js`);
  return `${negate ? '!' : ''}has(${bindExpr(ctx, c)})`;
}

function indentBlock(s: string): string {
  return s.replace(/^/gm, '\t');
}

/**
 * What a render condition asks (see renderCondition): whether a node shows on screen (false), whether it is in the
 * page at all (true), or whether it shows when printed while scripts run ('print': a kept panel does, an option's
 * content not chosen does not).
 */
type Presence = boolean | 'print';

/**
 * The condition under which a node renders, from its own `when`/`unless`, a repeat's list and a collapsing
 * element's children; null when it always renders. Definitions only, in the scope the node is emitted in. With
 * `present`, whether it is in the page at all: a panel kept there while its state hides it always is.
 */
function renderCondition(ctx: EmitCtx, node: GraphNode, seen: Set<string>, present: Presence = false): string | null {
  const parts: string[] = [];
  const panel = ctx.widgets?.panels.get(node.id);
  const kept = present === 'print' ? !!panel && !panel.choice : present && (!!panel || !!ctx.widgets?.overlays.has(node.id));
  if (node.when && !kept) parts.push(conditionExpr(ctx, node.when, false));
  if (node.unless && !kept) parts.push(conditionExpr(ctx, node.unless, true));
  // A loop that says when it finds nothing is always there to say it.
  if (node.kind === 'repeat' && isCollectionLoop(node) && loopEmptyMessage(node) !== undefined) {
    // Nothing to add.
  } else if (node.kind === 'repeat' && isRowLoop(node)) {
    const loop = ctx.loops?.get(node.id);
    // One picked on the visitor's date shows while it lists any row that day.
    if (loop?.today && loop.rows.length) {
      useImport(ctx, TODAY_IMPORT, `${RUNTIME_DIR}/${TODAY_FILE}`);
      parts.push(`soPickOnDay(${js(loop.today.dates)}, ${js(loop.today.sel)}, ${dayExpr(loop.today)}).length > 0`);
    } else parts.push(js(!!loop?.rows.length));
  }
  else if (node.kind === 'repeat') {
    useImport(ctx, '{ has }', `${RUNTIME_DIR}/util.js`);
    parts.push(`has(${bindExpr(ctx, node.list)})`);
  }
  const inner = node.kind === 'element' && node.collapseEmpty ? childrenCondition(ctx, node, seen, present) : null;
  if (inner) parts.push(`(${inner})`);
  return parts.length ? parts.join(' && ') : null;
}

/** A collapsing element renders while any child does; a child that always renders (or no children) keeps it. */
function childrenCondition(ctx: EmitCtx, node: GraphNode & { kind: 'element' }, seen: Set<string>, present: Presence = false): string | null {
  if (seen.has(node.id)) return null;
  seen.add(node.id);
  const conds: string[] = [];
  for (const id of node.children) {
    const child = ctx.tree.nodes[id];
    if (!child) continue;
    const cond = renderCondition(ctx, child, seen, present);
    if (cond === null) return null;
    conds.push(cond);
  }
  return conds.length ? conds.join(' || ') : null;
}

/**
 * A navigation landmark whose first child is a heading is labelled by that heading, so screen readers can
 * tell several navigation regions apart. Only outside repeats, where the generated ID stays unique. A heading
 * shown only while its own text is set still labels the landmark whenever it is there.
 */
function labellingHeading(ctx: EmitCtx, node: GraphNode): (GraphNode & { kind: 'text' }) | null {
  const overlay = !!ctx.widgets?.overlays.has(node.id);
  if (!ctx.def || ctx.items.length || node.kind !== 'element' || (node.tag !== 'nav' && !overlay)) return null;
  const first = ctx.tree.nodes[node.children[0]];
  // A heading whose level a property chooses still labels the landmark, whichever level it renders at.
  if (first?.kind !== 'text' || first.rich || !tagChoices(ctx, first).tags.every((t) => /^h[1-6]$/.test(t) && (overlay || t !== 'h1')) || first.unless) return null;
  // A dialog is named by a heading that is always there, or by its own name (see overlayLabelAttrs).
  return !first.when || (!overlay && headingGuardedByOwnText(first)) ? first : null;
}

/** A heading whose condition is its own bound text: it renders exactly when that text is set. */
function headingGuardedByOwnText(heading: GraphNode & { kind: 'text' }): boolean {
  return !!heading.when && isBinding(heading.text) && JSON.stringify(heading.when) === JSON.stringify(heading.text);
}

/**
 * The landmark's name: its heading, and while a conditional heading is not shown, the heading property's
 * default text (so several landmarks stay distinguishable), or no name when that default is blank.
 */
function landmarkLabelAttrs(ctx: EmitCtx, heading: GraphNode & { kind: 'text' }): string {
  const { by, label } = landmarkLabel(ctx, heading);
  return ` aria-labelledby={${by}}${label ? ` aria-label={${label}}` : ''}`;
}

/** The landmark's heading reference and, while a conditional heading is hidden, its fallback name, as expressions. */
function landmarkLabel(ctx: EmitCtx, heading: GraphNode & { kind: 'text' }): { by: string; label?: string } {
  const ref = headingIdExpr(ctx, heading);
  if (!heading.when) return { by: ref };
  useImport(ctx, '{ has }', `${RUNTIME_DIR}/util.js`);
  const shown = `has(${bindExpr(ctx, heading.when as Binding)})`;
  const def = propSchemaFor(ctx, heading.text)?.default;
  return { by: `${shown} ? ${ref} : undefined`, label: typeof def === 'string' && def.trim() ? `${shown} ? undefined : ${js(def.trim())}` : undefined };
}

/**
 * An element's accessible name. An explicit name wins; a bound one left blank falls back to the navigation
 * heading that would otherwise name the landmark, so clearing it never leaves the region unnamed.
 */
function elementLabelAttrs(ctx: EmitCtx, node: GraphNode & { kind: 'element' }): string {
  const heading = labellingHeading(ctx, node);
  const own = node.ariaLabel;
  if (own === undefined || (!isBinding(own) && !String(own).trim())) return heading ? landmarkLabelAttrs(ctx, heading) : '';
  if (!isBinding(own)) return ` aria-label=${attrJs(String(own).trim())}`;
  useImport(ctx, '{ has }', `${RUNTIME_DIR}/util.js`);
  const value = bindExpr(ctx, own);
  if (!heading) return ` aria-label={has(${value}) ? ${value} : undefined}`;
  const { by, label } = landmarkLabel(ctx, heading);
  return ` aria-label={has(${value}) ? ${value} : ${label ?? 'undefined'}} aria-labelledby={has(${value}) ? undefined : ${by}}`;
}

/** An accessible name passed straight to a runtime helper (`label` on icons, `aria-label` on links). */
function nameAttr(ctx: EmitCtx, attr: string, v: unknown): string {
  if (v === undefined) return '';
  if (!isBinding(v)) return String(v).trim() ? ` ${attr}=${attrJs(String(v).trim())}` : '';
  useImport(ctx, '{ has }', `${RUNTIME_DIR}/util.js`);
  const value = bindExpr(ctx, v);
  return ` ${attr}={has(${value}) ? ${value} : undefined}`;
}

/** The schema a binding reads in this scope: a property of the definition, or a field of the innermost list. */
function bindingSchema(ctx: EmitCtx, b: RepeatSource | Binding): PropSchema | undefined {
  // An item field of a collection loop is one of its rows' (see emitLoop), on a page as in a design.
  if ('$prop' in b) return ctx.def ? propBindingSchema(ctx.def.properties, b) : undefined;
  if (!('$item' in b)) return undefined;
  const list = ctx.lists?.at(-1);
  return list?.type === 'list' && Object.hasOwn(list.fields, b.$item) ? list.fields[b.$item] : undefined;
}

const TEXT_TAG_SET = new Set<string>(TEXT_TAGS);
const ELEMENT_TAG_SET = new Set<string>(ELEMENT_TAGS);

/**
 * The tags a node can render: its literal tag, or for a bound tag the choice's options that are tags of its kind,
 * with the one shown for any other value last (the choice's default, or the kind's plain tag when nothing fits).
 */
function tagChoices(ctx: EmitCtx, node: GraphNode & { kind: 'text' | 'element' }): { value?: string; tags: string[] } {
  const allowed = node.kind === 'text' ? TEXT_TAG_SET : ELEMENT_TAG_SET;
  const plain = node.kind === 'text' ? 'p' : 'div';
  if (!isBinding(node.tag)) return { tags: [allowed.has(node.tag) ? node.tag : plain] };
  const schema = bindingSchema(ctx, node.tag);
  const options = schema?.type === 'enum' ? schema.options.map((o) => o.value).filter((o) => allowed.has(o)) : [];
  const fallback = schema?.type === 'enum' && options.includes(schema.default) ? schema.default : (options[0] ?? plain);
  return { value: bindExpr(ctx, node.tag), tags: [...options.filter((o) => o !== fallback), fallback] };
}

/** Markup for each tag a node can render, chosen at runtime when the tag is bound. */
function perTag(ctx: EmitCtx, choices: { value?: string; tags: string[] }, render: (tag: string) => string): string {
  const p = pad(ctx);
  if (choices.tags.length === 1) return render(choices.tags[0]);
  ctx.indent++;
  const branches = choices.tags.map((tag) => render(tag));
  ctx.indent--;
  const last = choices.tags.length - 1;
  return choices.tags
    .map((tag, i) => (i === 0 ? `${p}{#if ${choices.value} === ${js(tag)}}` : i === last ? `${p}{:else}` : `${p}{:else if ${choices.value} === ${js(tag)}}`) + `\n${branches[i]}`)
    .join('\n') + `\n${p}{/if}`;
}

/** Whether an element renders as a card link: it has a destination and nothing interactive renders inside it. */
function rendersAsCard(ctx: EmitCtx, node: GraphNode): boolean {
  if (!isCardLink(node)) return false;
  ctx.brokenCards ??= new Set(derived(ctx.state, 'brokenCards', sortedBrokenCards));
  const owner = ctx.def ? { kind: 'component' as const, id: ctx.def.id } : { kind: ctx.ctxExpr.split(':')[0] as 'page' | 'shell', id: ctx.ctxExpr.split(':').slice(1).join(':') };
  return !ctx.brokenCards.has(cardKey({ owner, cardId: node.id }));
}

/** Whether an element carries an action (`ElementNode.action`), whatever it is set to. */
function hasAction(node: GraphNode): node is GraphNode & { kind: 'element'; action: NonNullable<ElementNode['action']> } {
  return node.kind === 'element' && node.action !== undefined && node.action !== null;
}

function actionExpr(ctx: EmitCtx, node: ElementNode): string {
  return isBinding(node.action) ? bindExpr(ctx, node.action) : js(node.action ?? 'none');
}

/**
 * The images an action element opens, in document order, each with the elements between them: its image descendants
 * in the same scope (not inside a list or another component).
 */
function actionImages(ctx: EmitCtx, node: ElementNode): Array<{ image: GraphNode & { kind: 'image' }; between: GraphNode[] }> {
  const out: Array<{ image: GraphNode & { kind: 'image' }; between: GraphNode[] }> = [];
  // A hand-edited tree can list a node twice; each is walked once.
  const seen = new Set<string>([node.id]);
  const walk = (ids: string[], between: GraphNode[]) => {
    for (const id of ids) {
      const n = ctx.tree.nodes[id];
      if (!n || seen.has(id)) continue;
      seen.add(id);
      if (n.kind === 'image') out.push({ image: n, between });
      else if (n.kind === 'element') walk(n.children, [...between, n]);
    }
  };
  walk(node.children, []);
  return out;
}

/**
 * The image an action element opens full size: the first of its images that shows a picture where it renders (its
 * own conditions and those of the elements around it holding), with the words it is known by as `label`.
 */
function actionImage(ctx: EmitCtx, node: ElementNode): string {
  const exprs = actionImages(ctx, node).map(({ image, between }) => {
    let val = isBinding(image.image) ? bindExpr(ctx, image.image) : js(resolveImage(image.image, ctx.rctx));
    // What the image stands for when it has no words of its own, as its thumbnail says.
    if (image.fallbackAlt !== undefined) val = `(${val} ? { ...${val}, fallbackAlt: ${bindExpr(ctx, image.fallbackAlt)} } : null)`;
    const conds = ctx.def ? [...between, image].map((n) => renderCondition(ctx, n, new Set())).filter((c): c is string => !!c) : [];
    return conds.length ? `(${conds.join(' && ')} ? ${val} : null)` : val;
  });
  if (!exprs.length) return 'null';
  return exprs.length === 1 ? exprs[0] : `[${exprs.join(', ')}].find((i) => i?.src) ?? null`;
}

/** The nearest element above an image (see `actionImages`) whose action may open it, or null. */
function actionOwner(ctx: EmitCtx, nodeId: string): ElementNode | null {
  ctx.actions ??= Object.values(ctx.tree.nodes).some(hasAction);
  if (!ctx.actions) return null;
  const parents = (ctx.parents ??= parentMap(ctx.tree));
  const seen = new Set<string>([nodeId]);
  for (let id = parents.get(nodeId); id && !seen.has(id); id = parents.get(id)) {
    seen.add(id);
    const n = ctx.tree.nodes[id];
    if (!n || n.kind !== 'element') return null;
    if (hasAction(n) && actionWraps(n) && (isBinding(n.action) || n.action === 'image')) return n;
  }
  return null;
}

/**
 * Which images the viewer moves through together: one list's items in one placement (a gallery), or the element
 * alone outside a list. Items of an outer list each make their own group.
 */
function actionGroup(ctx: EmitCtx, node: GraphNode): string {
  // A detached gallery's items keep moving through the viewer together, as they did in the component.
  if (!ctx.def) return js([ctx.ctxExpr, typeof node.detachedFrom?.group === 'string' ? node.detachedFrom.group : node.id]);
  ctx.usesUid = true;
  const repeat = ctx.repeats?.at(-1);
  const parts = repeat ? [js(repeat), ...ctx.items.slice(0, -1).map((v) => `${v}.id`)] : [js(node.id)];
  return `[uid, ${parts.join(', ')}]`;
}

function headingIdExpr(ctx: EmitCtx, heading: GraphNode): string {
  if (heading.anchor) return js(heading.anchor);
  ctx.usesUid = true;
  return `\`\${uid}-${heading.id}\``;
}

function parentMap(tree: NodeTree): Map<string, string> {
  const out = new Map<string, string>();
  for (const n of Object.values(tree.nodes)) {
    const kids = n.kind === 'element' || n.kind === 'repeat' ? n.children : n.kind === 'slot' ? slotFallback(n) : [];
    for (const c of kids) out.set(c, n.id);
  }
  return out;
}

type SizeRange = 'phone' | 'tablet' | 'desktop';
/**
 * The widest viewport each range covers, rounded up past the fractional edges of MEDIA_QUERIES, and the narrowest
 * (for phones, the narrowest in common use).
 */
const RANGE_MAX: Record<SizeRange, number> = { phone: 768, tablet: 1024, desktop: Infinity };
const RANGE_MIN: Record<SizeRange, number> = { phone: 280, tablet: 768, desktop: 1024 };

/**
 * One style layer of a rendered element. `tier` is how strongly its rules bind in the generated CSS: the element's
 * own styles (0), the selected variant options of the placement it belongs to (1), that placement's overrides (2).
 */
interface SizingLayer {
  styles: ResponsiveStyles;
  tier: number;
}
type SizingBox = SizingLayer[];

/**
 * The value a box takes for one style property in one range, as the generated CSS settles it: a stronger tier
 * wins; within a tier a value for the range beats a tablet-up base value, which beats a base value (the order of
 * the media blocks), and a later layer beats an earlier one.
 */
function boxStyle(box: SizingBox, prop: string, range: SizeRange): unknown {
  let best: unknown;
  let rank = -1;
  box.forEach(({ styles: own, tier }, order) => {
    // A column count its own column sizes override is never written.
    const styles = withColumnSizes(own);
    let block = -1;
    let value: unknown;
    if (styles[range]?.[prop] !== undefined) {
      block = 2;
      value = styles[range]![prop];
    } else if (styles.base?.[prop] !== undefined) {
      value = styles.base[prop];
      block = wideOnlyStyle(prop, value, tier > 0) ? (range === 'phone' ? -1 : 1) : 0;
    }
    const r = block < 0 ? -1 : (tier * 3 + block) * 1000 + order;
    if (r > rank) [rank, best] = [r, value];
  });
  return best;
}

/** Each node's parent in a tree, and the slot it fills when that parent is a component placement. */
function slotParentMap(tree: NodeTree): Map<string, { id: string; slot?: string }> {
  const out = new Map<string, { id: string; slot?: string }>();
  for (const n of Object.values(tree.nodes)) {
    if (n.kind === 'element' || n.kind === 'repeat') for (const c of n.children) out.set(c, { id: n.id });
    else if (n.kind === 'slot') for (const c of slotFallback(n)) out.set(c, { id: n.id });
    else if (n.kind === 'instance') for (const slot of Object.keys(n.slots ?? {})) for (const c of slotChildren(n, slot)) out.set(c, { id: n.id, slot });
  }
  return out;
}

interface SizingWalk {
  state: ProjectState;
  parents: Map<NodeTree, Map<string, { id: string; slot?: string }>>;
  seen: Set<string>;
  /** Set when something on the way decides the width in a way this estimate cannot read. */
  unknown: boolean;
}

/**
 * The rendered elements around a node, innermost first, up to its tree's root. Content placed in a slot continues
 * through the elements the placement's definition wraps that slot in, with the placement's own variant styles and
 * overrides, and then outside the placement. Repeats and slots render no element of their own. A code component's
 * slots, a slot rendered in two places and an option chosen by a bound property are unknown.
 */
function sizingBoxes(walk: SizingWalk, tree: NodeTree, nodeId: string, placement: InstanceNode | null, path: string, out: SizingBox[]): void {
  const def = placement ? walk.state.components[placement.definitionId] : undefined;
  const layers = (id: string, n: GraphNode): SizingBox => {
    const box: SizingBox = [{ styles: n.styles ?? {}, tier: 0 }];
    if (!placement || !def) return box;
    for (const [axis, a] of axesOf(def)) if (isBindingRef(placement.variants?.[axis]) && Object.values(a.options).some((o) => o.styles?.[id])) walk.unknown = true;
    for (const styles of selectedVariantStyles(def, placement.variants, id)) box.push({ styles, tier: 1 });
    const rootId = def.tree?.rootIds[0];
    for (const partId of Object.keys(placement.overrides ?? {}).sort()) {
      const target = partId === 'root' ? rootId : def.parts[partId]?.nodeId;
      if (target === id) box.push({ styles: placement.overrides![partId], tier: 2 });
    }
    return box;
  };
  let parents = walk.parents.get(tree);
  if (!parents) walk.parents.set(tree, (parents = slotParentMap(tree)));
  for (let at = parents.get(nodeId); at; at = parents.get(at.id)) {
    // Node IDs repeat across definitions, so each is told apart by the placements walked through to reach it.
    const key = `${path}|${at.id}`;
    const n = tree.nodes[at.id];
    if (walk.seen.has(key) || !n) return void (walk.unknown = true);
    walk.seen.add(key);
    if (n.kind === 'element') out.push(layers(at.id, n));
    if (n.kind !== 'instance' || at.slot === undefined) continue;
    const inner = walk.state.components[n.definitionId];
    const slots = inner?.kind === 'managed' && inner.tree ? Object.values(inner.tree.nodes).filter((x) => x.kind === 'slot' && x.slot === at.slot) : [];
    if (slots.length !== 1 || path.split('/').length > 16) return void (walk.unknown = true);
    sizingBoxes(walk, inner!.tree!, slots[0].id, n, `${path}/${n.id}`, out);
    // What this tree gives the placement (its class, variant styles and overrides) lands on the definition's root,
    // competing with that definition's own rules from another stylesheet: sizing styles there are not read.
    if (layers(at.id, n).some((l) => Object.values(l.styles).some((st) => st && SIZING_PROPS.some((k) => st[k] !== undefined)))) return void (walk.unknown = true);
  }
}

/**
 * The fraction of a grid's content width one of its items takes in a range: an equal share for each column it
 * spans, or for uneven columns the widest run it could sit in. Columns that fit as many as they can, or that mix fr
 * shares with fixed or content widths, stay whole, since how wide each one is is unknown here (columns wider than
 * the grid overflow the page, which no estimate covers). With both columns and column sizes set, the wider reading wins: a stronger rule this walk cannot see (a
 * placement's, an item's) may decide which one applies.
 */
function trackShare(grid: SizingBox, item: SizingBox | undefined, range: SizeRange): number {
  const raw = item ? boxStyle(item, 'columnSpan', range) : undefined;
  const spanValue = typeof raw === 'string' ? raw.trim() : raw;
  const start = Number(item ? boxStyle(item, 'columnStart', range) : undefined) || 1;
  const span = (tracks: number[]): number => {
    // Shares are read against their own total, even below one: gaps and implicit columns other items add can
    // widen a share past its part of the whole, so this stays the upper estimate.
    const total = tracks.reduce((a, b) => a + b, 0);
    if (!(total > 0) || spanValue === 'full') return 1;
    const count = typeof spanValue === 'number' || typeof spanValue === 'string' ? Number(spanValue) : NaN;
    const k = Math.max(1, Math.floor(count) || 1);
    // Spanning (or starting) past the last column adds implicit ones, which can stretch into whatever the shares leave.
    if (k >= tracks.length || start - 1 + k > tracks.length) return 1;
    let widest = 0;
    for (let i = 0; i + k <= tracks.length; i++) widest = Math.max(widest, tracks.slice(i, i + k).reduce((a, b) => a + b, 0));
    return widest / total;
  };
  const shares: number[] = [];
  const columns = boxStyle(grid, 'columns', range);
  // A column count that is not a whole number makes no columns in CSS: one implicit column holds everything.
  if (typeof columns === 'number' && columns >= 1) shares.push(Number.isInteger(columns) ? span(Array.from({ length: columns }, () => 1)) : 1);
  const template = boxStyle(grid, 'gridTemplate', range);
  if (typeof template === 'string') {
    // Only fr shares divide the grid in known parts; with a column of fixed or content width, any may be the widest.
    const fr = gridTemplateShares(template);
    shares.push(fr ? span(fr) : 1);
  }
  return shares.length ? Math.max(...shares) : 1;
}

/** Custom CSS properties that only paint: they never change how wide anything is laid out. */
const PAINT_ONLY_CSS = /^(filter|backdrop-filter|opacity|color|background(-[a-z]+)*|border(-[a-z]+)*|box-shadow|outline(-[a-z]+)*|mix-blend-mode|isolation|transition(-[a-z]+)*|cursor|text-[a-z-]+|font(-[a-z]+)*|letter-spacing|word-spacing|line-height|object-position|image-rendering|pointer-events|user-select|visibility|z-index|caret-color|accent-color|clip-path)$/;
/** The styles of an image that decide how much of its picture a crop needs. */
const CROP_PROPS = ['height', 'minHeight', 'maxHeight', 'aspectRatio', 'objectFit'];
/** The styles that decide how wide an element, or the elements inside it, can be. */
const SIZING_PROPS = ['layout', 'columns', 'gridTemplate', 'columnStart', 'columnSpan', 'width', 'minWidth', 'maxWidth', 'flexGrow', 'position', 'inset', 'marginInlineStart', 'marginInlineEnd', 'customCss'];

/**
 * A realistic `sizes` hint for an image: in each range, its share of the grids around it (through the
 * placements whose slots hold it), capped by the narrowest fixed width or container among them, and widened for a
 * cropped picture. Each value is an upper estimate, so the browser never picks a copy smaller than the image shows;
 * gaps and padding are left out. It reads only plain layouts: anything else on the way (a minimum width, a
 * percentage, positioning, custom CSS that lays out) leaves the runtime default (100vw), as does null.
 * An image in a definition stops at the definition's root: a placement can widen any container there, so only a
 * grid's share or the image's own width counts.
 */
function imageSizes(ctx: EmitCtx, node: GraphNode): string | null {
  const tokens = effectiveTokens(ctx.state);
  /** A length as a number and unit (px, vw or %); a token resolves to its value; 0 is 0px. */
  const length = (v: unknown): { n: number; unit: string } | null => {
    const raw = v && typeof v === 'object' && 'token' in v ? tokens.find((t) => t.id === (v as { token: string }).token)?.value : v;
    if (raw === 0 || raw === '0') return { n: 0, unit: 'px' };
    const m = typeof raw === 'string' ? raw.trim().match(/^(\d+(?:\.\d+)?)(px|vw|%)$/) : null;
    return m ? { n: Number(m[1]), unit: m[2] } : null;
  };
  const px = (v: unknown) => (length(v)?.unit === 'px' ? length(v)!.n : null);
  const walk: SizingWalk = { state: ctx.state, parents: (ctx.sizingParents ??= new Map()), seen: new Set(), unknown: false };
  const boxes: SizingBox[] = [[{ styles: node.styles ?? {}, tier: 0 }]];
  sizingBoxes(walk, ctx.tree, node.id, null, '', boxes);
  if (walk.unknown) return null;
  // A container width range can change how wide a box on the way is, or how much of the picture a crop needs, at a
  // width no screen size tells: the default holds.
  const inContainer = (box: SizingBox, props: string[]) => box.some(({ styles }) => CONTAINER_SCOPES.some((scope) => props.some((prop) => styles[scope]?.[prop] !== undefined)));
  if (boxes.some((box) => inContainer(box, SIZING_PROPS)) || inContainer(boxes[0], CROP_PROPS)) return null;
  // A cropped picture (cover) fills its box both ways, so it can need more width than the box has.
  const asset = node.kind === 'image' && !isBinding(node.image) && node.image?.assetId ? ctx.state.assets.assets[node.image.assetId] : undefined;
  const aspect = asset?.width && asset.height ? asset.width / asset.height : null;
  let gridded = false;
  let ownBound = false;
  const at = (['desktop', 'tablet', 'phone'] as const).map((range): string | null => {
    // `share` of the viewport the image can take and `cap` the most it can take in pixels; `frozen` once a box's
    // own width decides it, after which outer boxes are only checked.
    let share = 1;
    let cap = Infinity;
    let frozen = false;
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      const get = (prop: string) => boxStyle(box, prop, range);
      if (!['static', 'relative', 'sticky', undefined].includes(get('position') as string | undefined)) return null;
      for (const l of box)
        for (const css of [l.styles.base?.customCss, l.styles[range]?.customCss])
          if (typeof css === 'string' && css.split(';').some((d) => d.trim() && !PAINT_ONLY_CSS.test(d.split(':')[0].trim().toLowerCase()))) return null;
      for (const side of ['marginInlineStart', 'marginInlineEnd']) if (get(side) !== undefined && get(side) !== 'auto' && px(get(side)) === null) return null;
      const minWidth = get('minWidth');
      if (minWidth !== undefined && minWidth !== 'auto' && px(minWidth) !== 0) return null;
      const rawWidth = get('width');
      const width = length(rawWidth);
      const maxPx = px(get('maxWidth'));
      const parentLayout = boxes[i + 1] ? boxStyle(boxes[i + 1], 'layout', range) : undefined;
      const sized = rawWidth === undefined || rawWidth === 'fill' || (width?.unit === '%' && width.n === 100);
      // Growing in a row or stack, a declared width is only where the box starts.
      if (!sized && (parentLayout === 'row' || parentLayout === 'stack') && Number(get('flexGrow')) > 0) return null;
      // An image sized by its own picture stays inside its parent only through the theme's max-width: 100%, which a
      // max width of its own replaces.
      const intrinsic = i === 0 && (rawWidth === 'auto' || rawWidth === 'fit');
      if (!sized && !intrinsic && width?.unit !== 'px' && width?.unit !== 'vw' && !(i > 0 && (rawWidth === 'auto' || rawWidth === 'fit'))) return null;
      if (intrinsic && get('maxWidth') !== undefined && maxPx === null && !(length(get('maxWidth'))?.unit === '%' && length(get('maxWidth'))!.n <= 100)) return null;
      if (frozen) continue;
      if (i > 0 && get('layout') === 'grid') {
        const t = trackShare(box, boxes[i - 1], range);
        if (t < 1) gridded = true;
        share *= t;
      }
      if (i === 0 && (width?.unit === 'px' || width?.unit === 'vw' || maxPx !== null)) ownBound = true;
      if (maxPx !== null) cap = Math.min(cap, share * maxPx);
      if (width?.unit === 'px') {
        // A fixed width holds whatever its parent's track is (it can overflow it).
        cap = Math.min(cap, share * width.n);
        share = Infinity;
        frozen = true;
      } else if (width?.unit === 'vw') {
        // A viewport width is measured from the screen, not the parent.
        share *= width.n / 100;
        frozen = true;
      } else if (intrinsic && maxPx !== null) {
        share = Infinity;
        frozen = true;
      }
      // In a row, an element is at least as wide as its content needs (a wide sibling of the image can hold it open),
      // so nothing further out bounds it: only a cap from inside it does. The image itself needs nothing of its own.
      if (!frozen && i > 0 && parentLayout === 'row') {
        share = Infinity;
        frozen = true;
      }
    }
    // A cropped picture: a fixed height needs the width that height gives the picture; otherwise the aspect ratio
    // its box is cut to does.
    let floor = 0;
    const fit = boxStyle(boxes[0], 'objectFit', range) ?? 'cover';
    const height = boxStyle(boxes[0], 'height', range) === 'auto' ? undefined : boxStyle(boxes[0], 'height', range);
    const minHeight = boxStyle(boxes[0], 'minHeight', range);
    if (fit === 'cover' && aspect) {
      // In a row the image stretches to the row's height, which is not known here.
      if (height === undefined && boxes[1] && boxStyle(boxes[1], 'layout', range) === 'row') return null;
      for (const h of [height, minHeight]) {
        if (h === undefined || h === 'auto' || px(h) === 0) continue;
        if (px(h) === null) return null;
        floor = Math.max(floor, aspect * px(h)!);
      }
      const ratio = String(boxStyle(boxes[0], 'aspectRatio', range) ?? '').match(/^\s*(\d+(?:\.\d+)?)\s*(?:\/\s*(\d+(?:\.\d+)?))?\s*$/);
      if (ratio && height === undefined) {
        const crop = Math.max(1, aspect / (Number(ratio[1]) / Number(ratio[2] ?? 1)));
        [share, cap] = [share * crop, cap * crop];
      }
    }
    // Both are upper estimates; a fixed cap is the closer one when it is narrower than the range's widest screen.
    // A floor wider than the share on the range's narrowest screen is covered by the share on its widest, or on
    // desktops (which have no widest) by a larger share. Rounded up, never down, past float noise.
    const toPx = (v: number) => `${Math.ceil(v - 1e-6)}px`;
    if (cap < Infinity && cap <= share * RANGE_MAX[range]) return toPx(Math.max(cap, floor));
    if (!Number.isFinite(share)) return null;
    if (floor > share * RANGE_MIN[range] && RANGE_MAX[range] < Infinity) return toPx(Math.max(floor, Math.min(cap, share * RANGE_MAX[range])));
    return `${Math.ceil(Math.max(share, floor / RANGE_MIN[range]) * 10000 - 1e-6) / 100}vw`;
  });
  if (at.includes(null) || (ctx.def && !gridded && !ownBound)) return null;
  const [desktop, tablet, phone] = at;
  if (desktop === tablet && tablet === phone) return phone === '100vw' ? null : phone;
  return `(min-width: 1024px) ${desktop}, (min-width: 768px) ${tablet}, ${phone}`;
}

/** Part IDs the editor's preview can name in a class (see the part marks given to a code placement). */
const PART_CLASS_ID = /^[A-Za-z][A-Za-z0-9_-]{0,80}$/;

function emitNodeInner(ctx: EmitCtx, node: GraphNode): string {
  const p = pad(ctx);
  // A page's or the shared header's or footer's layer hidden at every size shows visitors nothing, so search services
  // that index the built site leave it out, as the site's own index does (see generator/search.ts). A design's own
  // layer is never marked: a placement or a variant can show it again, and its markup is every placement's.
  const unseen = !ctx.def && 'styles' in node && hiddenEverywhere(node.styles) ? ' data-search-ignore' : '';
  const ids = appearAttrs(ctx, node) + idAttrs(ctx, node.id) + unseen + propVarAttr(ctx, node);
  switch (node.kind) {
    case 'element': {
      const overlay = ctx.widgets?.overlays.get(node.id);
      if (overlay) return emitOverlay(ctx, node, overlay);
      const card = rendersAsCard(ctx, node);
      // A working action wraps the element, which keeps its own tag, in the runtime helper's one link.
      const acting = card && hasAction(node);
      if (acting) ctx.indent++;
      const q = pad(ctx);
      ctx.indent++;
      // A box whose background picture drifts paints it in a layer of its own, beneath its content.
      const drifts = parallaxFrame(ctx.state, ctx.def, node) === 'box';
      const children = [...(drifts ? [parallaxLayerMarkup(pad(ctx))] : []), emitNodes(ctx, node.children)].filter(Boolean).join('\n');
      ctx.indent--;
      const list = !!ctx.widgets?.lists.has(node.id);
      const group = !list && !!ctx.widgets?.groups.has(node.id);
      // A tab list or a group of a choice's buttons is named by stateElementAttrs.
      const label = list || group ? '' : elementLabelAttrs(ctx, node);
      const choices = tagChoices(ctx, node);
      const attrs = `class=${classExpr(ctx, node, [...(list ? [js('so-tablist')] : group ? [js(CHOICE_GROUP_CLASS)] : []), ...(drifts ? [js(PARALLAX_HOST_CLASS)] : [])])}${anchorAttr(ctx, node)}${label}${stateElementAttrs(ctx, node)}${ids}${emptyFrameAttr(ctx, node)}`;
      let markup: string;
      if (card && !acting) {
        // One link around the whole card; the runtime helper renders the container's own tag without a destination.
        useImport(ctx, 'SoLink', `${RUNTIME_DIR}/Link.svelte`);
        const link = isBinding(node.link) ? bindExpr(ctx, node.link) : js(resolveLink(node.link as LinkValue, ctx.rctx));
        const fallback = choices.tags[choices.tags.length - 1];
        const tag = choices.tags.length === 1 ? js(fallback) : `${js(choices.tags.slice(0, -1))}.includes(${choices.value}) ? ${choices.value} : ${js(fallback)}`;
        return `${p}<SoLink link={${link}} card={${tag}} ${attrs}>${children ? `\n${children}\n${p}` : ''}</SoLink>`;
      }
      // A carousel's list is rendered by the runtime helper, which puts its buttons beside it.
      if (!card && isCarouselTrack(node)) {
        useImport(ctx, 'SoCarousel', `${RUNTIME_DIR}/Carousel.svelte`);
        return `${p}<SoCarousel ${attrs}>${children ? `\n${children}\n${p}` : ''}</SoCarousel>`;
      }
      if (choices.tags.length === 1) markup = `${q}<${choices.tags[0]} ${attrs}>${children ? `\n${children}\n${q}` : ''}</${choices.tags[0]}>`;
      else {
        // A bound tag renders the children once, from a snippet each possible tag renders.
        ctx.snippets = (ctx.snippets ?? 0) + 1;
        const snippet = `so_children_${ctx.snippets}`;
        const body = children ? `${q}{#snippet ${snippet}()}\n${children}\n${q}{/snippet}\n` : '';
        markup = body + perTag(ctx, choices, (tag) => `${pad(ctx)}<${tag} ${attrs}>${children ? `{@render ${snippet}()}` : ''}</${tag}>`);
      }
      if (!acting) return markup;
      ctx.indent--;
      useImport(ctx, 'SoAction', `${RUNTIME_DIR}/Action.svelte`);
      const link = node.link === undefined || node.link === null ? 'null' : isBinding(node.link) ? bindExpr(ctx, node.link) : js(resolveLink(node.link as LinkValue, ctx.rctx));
      return `${p}<SoAction mode={${actionExpr(ctx, node)}} link={${link}} image={${actionImage(ctx, node)}} group={${actionGroup(ctx, node)}}>\n${markup}\n${p}</SoAction>`;
    }
    case 'text': {
      if (node.rich) {
        useImport(ctx, 'SoRichText', `${RUNTIME_DIR}/RichText.svelte`);
        const val = isBinding(node.text) ? bindExpr(ctx, node.text) : js(resolveRichText(node.text, ctx.rctx));
        // An entry's own text (its layout's `{ $entry: 'body' }`) is marked, so the article's rules reach it alone.
        const body = ctx.articleBody?.has(node.id) ? [js(ARTICLE_BODY_CLASS)] : [];
        return `${p}<SoRichText value={${val}} class=${classExpr(ctx, node, body)}${anchorAttr(ctx, node)}${ids} />`;
      }
      const val = isBinding(node.text) ? bindExpr(ctx, node.text) : js(Array.isArray(node.text) ? richTextToPlain(toRichText(node.text)) : node.text);
      const parentId = parentMap(ctx.tree).get(node.id);
      const parent = parentId ? ctx.tree.nodes[parentId] : undefined;
      const labels = !node.anchor && parent && labellingHeading(ctx, parent)?.id === node.id;
      const idAttr = labels ? ` id={${headingIdExpr(ctx, node)}}` : anchorAttr(ctx, node);
      const attrs = `class=${classExpr(ctx, node)}${idAttr}${stateElementAttrs(ctx, node)}${ids}`;
      const content = timeContent(ctx, node, val);
      return perTag(ctx, tagChoices(ctx, node), (tag) => `${pad(ctx)}<${tag} ${attrs}>${content}</${tag}>`);
    }
    case 'image': {
      useImport(ctx, 'SoImage', `${RUNTIME_DIR}/Image.svelte`);
      let val = isBinding(node.image) ? bindExpr(ctx, node.image) : js(resolveImage(node.image, ctx.rctx));
      // A thumbnail that opens full size shows only the smaller copies, so the full-size file loads when it opens.
      const owner = actionOwner(ctx, node.id);
      if (owner && rendersAsCard(ctx, owner) && (isBinding(owner.action) || owner.action === 'image')) {
        useImport(ctx, '{ thumbnail }', `${RUNTIME_DIR}/util.js`);
        // Only the picture the viewer opens: beside others, the one that shows first (see `actionImage`).
        const tests = [
          ...(isBinding(owner.action) ? [`${actionExpr(ctx, owner)} === 'image'`] : []),
          ...(actionImages(ctx, owner).length > 1 ? [`(${actionImage(ctx, owner)})?.src === (${val})?.src`] : [])
        ];
        val = tests.length ? `${tests.join(' && ')} ? thumbnail(${val}) : ${val}` : `thumbnail(${val})`;
      }
      // The first section's images (outside lists) are usually the largest content: load them eagerly.
      const eager = ctx.def ? (ctx.items.length ? '' : ' eager={so_eager}') : ctx.firstSection ? ' eager' : '';
      const sizes = imageSizes(ctx, node);
      const fallback = node.fallbackAlt !== undefined ? ` fallbackAlt={${bindExpr(ctx, node.fallbackAlt)}}` : '';
      // A picture that drifts in its frame sits in one, which takes the image's classes and attributes.
      const frame = parallaxFrame(ctx.state, ctx.def, node) === 'image' ? ' frame' : '';
      return `${p}<SoImage image={${val}}${eager}${sizes ? ` sizes=${js(sizes)}` : ''}${fallback}${frame} class=${classExpr(ctx, node)}${anchorAttr(ctx, node)}${ids} />`;
    }
    case 'link': {
      useImport(ctx, 'SoLink', `${RUNTIME_DIR}/Link.svelte`);
      const link = isBinding(node.link) ? bindExpr(ctx, node.link) : js(resolveLink(node.link as LinkValue, ctx.rctx));
      // A button choosing an option may fall back to the option's label: a conditional, so it is wrapped.
      const choice = ctx.widgets?.buttons.has(node.id) ? choiceLabel(ctx, node.id) : bindExpr(ctx, node.label);
      const label = choice.startsWith('has(') ? `(${choice})` : choice;
      const appearance = bindExpr(ctx, node.appearance);
      const name = nameAttr(ctx, 'aria-label', node.ariaLabel);
      // A button that changes UI state is a real button wherever it has nowhere to go (see the Link helper).
      const role = ctx.widgets?.buttons.get(node.id);
      const handler = ctx.def ? stateActionHandler(ctx, node.id, node.stateAction, role?.role === 'dialog' ? ctx.widgets!.overlays.get(role.overlay) : undefined) : null;
      const click = handler ? ` so_control onclick={${handler}}${stateButtonAttrs(ctx, node)}` : '';
      return `${p}<SoLink link={${link}} appearance={${appearance}} class=${classExpr(ctx, node)}${anchorAttr(ctx, node)}${name}${click}${ids}>${linkContent(ctx, node, label)}</SoLink>`;
    }
    case 'icon': {
      useImport(ctx, 'SoIcon', `${RUNTIME_DIR}/Icon.svelte`);
      return `${p}<SoIcon name={${bindExpr(ctx, node.icon)}}${nameAttr(ctx, 'label', node.ariaLabel)} class=${classExpr(ctx, node)}${anchorAttr(ctx, node)}${ids} />`;
    }
    case 'divider': {
      // A decorative rule is drawn, not read: hidden from assistive technology, in the divider's own text color (see
      // BAND_PATHS and bandCss).
      const shape = node.shape;
      if (shape === 'angle' || shape === 'wave')
        return `${p}<svg class=${classExpr(ctx, node, [js('so-band'), js(`so-band--${shape}`)])} viewBox="0 0 3584 14" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false"${anchorAttr(ctx, node)}${ids}><path d="${BAND_PATHS[shape]}" fill="none" stroke="currentColor" /></svg>`;
      if (shape === 'icon') {
        useImport(ctx, 'SoIcon', `${RUNTIME_DIR}/Icon.svelte`);
        const icon = typeof node.icon === 'string' && (Object.hasOwn(ICONS, node.icon) || resolveAssetIcon(ctx.state.assets.assets, node.icon)) ? node.icon : DIVIDER_ICON;
        return `${p}<div class=${classExpr(ctx, node, [js('so-band-icon')])} aria-hidden="true"${anchorAttr(ctx, node)}${ids}><span class="so-band-icon__rule"></span><SoIcon name={${js(icon)}} /><span class="so-band-icon__rule"></span></div>`;
      }
      // A plain rule is a real separator; a shape there is no drawing for (validation reports it) shows as one.
      return `${p}<hr class=${classExpr(ctx, node, [js('so-divider')])}${anchorAttr(ctx, node)}${ids} />`;
    }
    case 'repeat': {
      const v = `item${ctx.items.length ? ctx.items.length + 1 : ''}`;
      // A collection loop's rows are written in (see ./collection-loops); one with none prepared shows nothing.
      const loop = isRowLoop(node) ? ctx.loops?.get(node.id) : undefined;
      let list = isRowLoop(node) ? js(loop?.rows ?? []) : bindExpr(ctx, node.list);
      const rows = list;
      if (loop?.today) list = onDayRows(ctx, rows, loop.today);
      // In an index's own design that visitors browse, a loop over the page's entries shows the rows that match once
      // a visitor uses a control, each entry's row for this loop from the browse index (see buildLayoutBrowseIndex).
      const archive = loop ? ctx.archiveBrowse?.slots.get(node.id) : undefined;
      if (archive !== undefined) list = `(${ctx.archiveBrowse!.matches} ? ${ctx.archiveBrowse!.matches}.map((so_e) => so_e.loops[${archive}]) : ${list})`;
      // A query's loop that visitors browse shows the rows of its own that match.
      const slot = loop && loopBrowses(node) ? ctx.browse?.get(`repeat:${node.id}`) : undefined;
      const browsed = slot ? listingBrowse(ctx.state, loop!.collection, loop!.entries) : undefined;
      if (slot && browsed) list = browsedRows(ctx, slot, loop!.today ? rows : list, browsed, loop!.collection!.settings.name, loop!.today);
      const listSchema = loop ? loop.schema : isRowLoop(node) ? undefined : bindingSchema(ctx, node.list);
      if (isRowLoop(node)) ctx.inLoop = (ctx.inLoop ?? 0) + 1;
      ctx.items.push(v);
      ctx.repeats = [...(ctx.repeats ?? []), node.id];
      ctx.lists = [...(ctx.lists ?? []), ...(listSchema ? [listSchema] : [])];
      const outer = ctx.staggered;
      ctx.staggered = node.appearStagger === true ? new Set(node.children) : undefined;
      ctx.indent++;
      const children = emitNodes(ctx, node.children);
      ctx.indent--;
      ctx.staggered = outer;
      ctx.items.pop();
      ctx.repeats = ctx.repeats.slice(0, -1);
      if (listSchema) ctx.lists = ctx.lists.slice(0, -1);
      if (isRowLoop(node)) ctx.inLoop! -= 1;
      // A query's loop that finds nothing says so in its rows' place, if the author gave it words (#2870). One that
      // visitors browse is only ever empty on a date it lists nothing, never because of what a visitor searched for:
      // the controls say that themselves.
      const empty = loopEmptyMessage(node);
      const none = empty === undefined || (slot && browsed && !loop!.today) ? '' : emptyMessage(ctx, node.id, empty);
      const otherwise = none ? `${p}{:else}\n${slot && browsed ? `${p}\t{#if so_rows_${slot.n}.length === 0}\n${indentBlock(indentBlock(none))}\n${p}\t{/if}` : indentBlock(none)}\n` : '';
      return `${p}{#each ${list} ?? [] as ${v} (${v}.id)}\n${children}\n${otherwise}${p}{/each}`;
    }
    case 'slot': {
      const local = slotLocal(ctx.state, ctx.def, node.slot);
      const fallback = slotFallback(node);
      if (!fallback.length) return `${p}{@render ${local}?.()}`;
      // The slot's local, never its prop's name: a snippet passing it on to a component placed here takes that name.
      // The design's own content for the slot, while the placement gives it none.
      ctx.indent++;
      const inner = emitNodes(ctx, fallback);
      ctx.indent--;
      return `${p}{#if ${local}}\n${p}\t{@render ${local}()}\n${p}{:else}\n${inner}\n${p}{/if}`;
    }
    case 'instance':
      return emitInstance(ctx, node);
  }
}

/**
 * A dialog or drawer (see stateWidgets): a native <dialog>, closed in the page's own markup, which its state opens as a
 * modal (overlayScript). Escape, a click on its backdrop, or a close of its own sets the state to closed, and the
 * button that opened it gets the focus back; a jump from a link inside it to somewhere else on the page closes it too,
 * leaving the focus where the jump puts it. A close event from a copy since replaced, or one the dialog has since
 * reopened from, changes nothing. In the editor's variant, while editing, its content renders in a plain
 * container in its place instead, hidden until the author shows it with a button of the editor's own beside it (the
 * preview bridge keeps which ones are shown, through hot updates), so what is inside can be selected and edited there.
 */
function emitOverlay(ctx: EmitCtx, node: GraphNode & { kind: 'element' }, o: OverlayGen): string {
  const p = pad(ctx);
  const util = `${RUNTIME_DIR}/util.js`;
  useImport(ctx, '{ overlayDismissal }', util);
  useImport(ctx, '{ overlayClosed }', util);
  const id = widgetId(ctx, node.id, 'dialog');
  const cls = classExpr(ctx, node, [js('so-overlay'), js(`so-overlay--${o.mode}`)]);
  // On the dialog and on the editor's stand-in for it alike: whichever shows carries the design's classes.
  const ids = idAttrs(ctx, node.id) + propVarAttr(ctx, node);
  const closed = `${ctx.states!.get(o.state)!.local} = ${js(!o.shows)}`;
  const dialog = (q: string, inner: string) =>
    [
      `${q}<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->`,
      `${q}<dialog`,
      `${q}\tbind:this={${o.dialog}}`,
      `${q}\tid={${id}}`,
      `${q}\tclass=${cls}${overlayLabelAttrs(ctx, node, o)}${ids}`,
      `${q}\toncancel={(event) => {`,
      `${q}\t\tevent.preventDefault();`,
      `${q}\t\t${closed};`,
      `${q}\t}}`,
      `${q}\tonclose={(event) => {`,
      `${q}\t\tif (event.currentTarget !== ${o.dialog} || event.currentTarget.open) return;`,
      `${q}\t\t${closed};`,
      `${q}\t\t${o.opener} = overlayClosed(${o.opener});`,
      `${q}\t}}`,
      `${q}\tonclick={(event) => {`,
      `${q}\t\tconst away = overlayDismissal(event);`,
      `${q}\t\tif (away === 'link') ${o.opener} = null;`,
      `${q}\t\tif (away) ${closed};`,
      `${q}\t}}`,
      `${q}>${inner}</dialog>`
    ].join('\n');
  ctx.indent++;
  const children = emitNodes(ctx, node.children);
  ctx.indent--;
  if (!ctx.instrument) return dialog(p, children ? `\n${children}\n${p}` : '');
  ctx.usesEditing = true;
  const name = overlayName(ctx, o);
  const peekButton = (q: string) => `${q}<button type="button" class="so-overlay-peek" data-so-editor-only="" data-so-overlay-peek="" aria-controls={${id}} aria-expanded="false">{${js(`${o.mode === 'dialog' ? 'Dialog' : 'Drawer'}: ${name}`)}}</button>`;
  const render = `\n${p}\t\t{@render ${o.snippet}()}\n${p}\t`;
  // In Component Studio a state previewed open shows the content in place (data-so-overlay-open, which the bridge's
  // styles show), with no button of the editor's own beside it: it closes as the studio previews it closed.
  const open = ctx.previewOpen ? stateIs(ctx, o.state, o.shows) : null;
  const peek = open ? [`${p}\t{#if !(${open})}`, peekButton(`${p}\t\t`), `${p}\t{/if}`].join('\n') : peekButton(`${p}\t`);
  const opened = open ? ` data-so-overlay-open={${open} ? '' : undefined}` : '';
  return [
    `${p}{#snippet ${o.snippet}()}`,
    ...(children ? [children] : []),
    `${p}{/snippet}`,
    `${p}{#if so_editing}`,
    peek,
    `${p}\t<div id={${id}} class=${cls} data-so-overlay=${js(o.mode)}${opened}${ids}${emptyFrameAttr(ctx, node)}>${render}</div>`,
    `${p}{:else}`,
    dialog(`${p}\t`, render),
    `${p}{/if}`
  ].join('\n');
}

/** What a dialog or drawer is called when nothing else names it: the label of the state that opens it. */
function overlayName(ctx: EmitCtx, o: OverlayGen): string {
  return ctx.states!.get(o.state)!.schema.label.trim() || o.state;
}

/**
 * A dialog's accessible name: its own name while it has one, else the heading it starts with (one that is always
 * there) while it has words (a placement can leave a bound one empty), else the label of the state that opens it, so
 * it is never left unnamed.
 */
function overlayLabelAttrs(ctx: EmitCtx, node: GraphNode & { kind: 'element' }, o: OverlayGen): string {
  let heading = labellingHeading(ctx, node);
  // A heading left without words names nothing.
  if (heading && !isBinding(heading.text) && !(Array.isArray(heading.text) ? richTextToPlain(toRichText(heading.text)) : String(heading.text ?? '')).trim()) heading = null;
  const fallback = js(overlayName(ctx, o));
  const own = node.ariaLabel;
  if (own !== undefined && !isBinding(own) && String(own).trim()) return ` aria-label=${attrJs(String(own).trim())}`;
  const has = (v: unknown) => {
    useImport(ctx, '{ has }', `${RUNTIME_DIR}/util.js`);
    return `has(${bindExpr(ctx, v)})`;
  };
  const value = isBinding(own) ? bindExpr(ctx, own) : null;
  const named = value ? has(own) : null;
  if (!heading) return ` aria-label={${named ? `${named} ? ${value} : ${fallback}` : fallback}}`;
  const by = headingIdExpr(ctx, heading);
  const worded = isBinding(heading.text) ? has(heading.text) : null;
  if (!named && !worded) return ` aria-labelledby={${by}}`;
  const label = named ? `${named} ? ${value} : ${worded ? `${worded} ? undefined : ${fallback}` : 'undefined'}` : `${worded} ? undefined : ${fallback}`;
  return ` aria-label={${label}} aria-labelledby={${[named && `!${named}`, worded].filter(Boolean).join(' && ')} ? ${by} : undefined}`;
}

/**
 * The script of a design's dialogs and drawers (see emitOverlay): each one's <dialog> and the button that last opened
 * it, and an effect opening it as a modal while its state says so. Leaving the page closes them, without taking the
 * focus back: a header or footer stays while the page changes. In the editor's variant one opens only while the page
 * is previewed as visitors see it (the bridge marks <html> with `data-so-bridge="preview"`), never while it is edited
 * or before the editor has said which.
 */
function overlayScript(ctx: EmitCtx): string {
  const overlays = [...(ctx.widgets?.overlays.values() ?? [])];
  if (!overlays.length) return '';
  useImport(ctx, '{ overlayOpen }', `${RUNTIME_DIR}/util.js`);
  ctx.imports.set('{ beforeNavigate }', '$app/navigation');
  const lines: string[] = [];
  if (ctx.instrument)
    lines.push(
      `\tlet so_previewing = $state(false);`,
      `\t$effect(() => {`,
      `\t\tconst html = globalThis.document.documentElement;`,
      `\t\tconst sync = () => (so_previewing = html.getAttribute('data-so-bridge') === 'preview');`,
      `\t\tsync();`,
      `\t\tconst watch = new globalThis.MutationObserver(sync);`,
      `\t\twatch.observe(html, { attributes: true, attributeFilter: ['data-so-bridge'] });`,
      `\t\treturn () => watch.disconnect();`,
      `\t});`
    );
  for (const o of overlays) {
    const open = stateIs(ctx, o.state, o.shows);
    lines.push(`\tlet ${o.dialog} = $state();`, `\tlet ${o.opener} = null;`, `\t$effect(() => overlayOpen(${o.dialog}, ${ctx.instrument ? `so_previewing && ${open}` : open}));`);
  }
  lines.push(`\tbeforeNavigate(() => {`);
  for (const o of overlays) lines.push(`\t\t${o.opener} = null;`, `\t\t${ctx.states!.get(o.state)!.local} = ${js(!o.shows)};`);
  lines.push(`\t});`);
  return lines.join('\n') + '\n';
}

/**
 * A plain text's words, inside a `<time>` element while it states a date: its `datetime` (a YYYY-MM-DD date, bound
 * or literal) is the machine-readable form of the words. A date that is empty or not a calendar day leaves the words
 * as they are.
 */
function timeContent(ctx: EmitCtx, node: GraphNode & { kind: 'text' }, val: string): string {
  const dt = node.datetime;
  if (dt === undefined || node.rich) return `{${val}}`;
  if (!isBinding(dt)) return typeof dt === 'string' && isCalendarDate(dt.trim()) ? `<time datetime={${js(dt.trim())}}>{${val}}</time>` : `{${val}}`;
  // A bound value is only a date when it is one: a placement's text that is not leaves the words plain.
  useImport(ctx, '{ isDate }', `${RUNTIME_DIR}/util.js`);
  const expr = bindExpr(ctx, dt);
  return `{#if isDate(${expr})}<time datetime={${expr}}>{${val}}</time>{:else}{${val}}{/if}`;
}

/**
 * What a link shows: its label, and its icon (decorative, since the label names the link) on the chosen side.
 * A bound icon shows only while it is set, and a bound side is read at runtime.
 */
function linkContent(ctx: EmitCtx, node: GraphNode & { kind: 'link' }, label: string): string {
  const icon = node.icon;
  if (icon === undefined || (!isBinding(icon) && !String(icon).trim())) return `{${label}}`;
  useImport(ctx, 'SoIcon', `${RUNTIME_DIR}/Icon.svelte`);
  const name = isBinding(icon) ? bindExpr(ctx, icon) : js(String(icon));
  const mark = (side: string) => {
    const svg = `<SoIcon name={${name}} class=${js(`so-link__icon so-link__icon--${side}`)} />`;
    if (!isBinding(icon)) return svg;
    useImport(ctx, '{ has }', `${RUNTIME_DIR}/util.js`);
    return `{#if has(${name})}${svg}{/if}`;
  };
  const at = (side: string) => (side === 'end' ? `{${label}}${mark('end')}` : `${mark('start')}{${label}}`);
  const position = node.iconPosition;
  if (!isBinding(position)) return at(position === 'end' ? 'end' : 'start');
  return `{#if ${bindExpr(ctx, position)} === 'end'}${at('end')}{:else}${at('start')}{/if}`;
}

function emitInstance(ctx: EmitCtx, node: InstanceNode): string {
  const p = pad(ctx);
  const def = ctx.state.components[node.definitionId];
  if (!def) return `${p}<!-- Missing component definition ${node.definitionId} -->`;
  const name = importName(def);
  // Code converted from a design's edited file is given what the design's file was given (see designCalled): its
  // properties under the same keys, every chosen axis, its entrance and its items' styles, never the code-only extras.
  const design = designCalled(ctx.state, def);
  const code = def.kind === 'code' && !design;
  // While the site declares WebMCP tools, a contact form in the visitor's website is the copy of its code that declares
  // its tool, told its name. The editor's preview, and code written from a design, keep the form's own code.
  const tool = !ctx.instrument && !ctx.standalone && webMcpOn(ctx.state.site) && declaresFormTool(def) ? formTool(ctx.state, node, ctx.def ? undefined : ctx.toolNames?.get(node.id)) : null;
  useImport(ctx, name, tool ? webMcpFormFile(def) : defFile(def));
  const attrs: string[] = [];
  if (tool) attrs.push(`so_webmcp={${js(tool)}}`);
  // Class: definitions pass their node class; pages pass nothing (overrides use so_o). A code placement inside a
  // definition shows its root again through the same markers a page's code placement takes (see shownClasses).
  const rootShown = shownClasses(def, node.overrides?.root).trim();
  if (ctx.def) attrs.push(`class=${classExpr(ctx, node, rootShown ? [js(rootShown)] : [])}`);
  // A page placement kept from a detached design still hands its root the inert classes it had there, for the theme
  // (with a code component's root override class, below). A code component with a property of that name takes none.
  const pageClasses = ctx.def || (code && Object.hasOwn(def.properties, 'class')) ? [] : detachedClasses(node);
  /** The key each property is passed under: a design's file takes its names as the design renamed them (propKey). */
  const keyed: ComponentDefinition = design ? { ...def, kind: 'managed' } : def;
  /** The empty-state messages of its connected lists that show no entry, each with when it shows, if not always. */
  const empties: Array<{ text: string; when?: string }> = [];
  for (const [propName, schema] of Object.entries(def.properties).sort(([a], [b]) => a.localeCompare(b))) {
    // A form's questions connected to a collection offer the entries it has as the site is written, as plain choices.
    const raw = withChoiceSources(ctx.state, def, node, propName, Object.hasOwn(node.props, propName) ? node.props[propName] : schema.default);
    const rctx = code ? { ...ctx.rctx, forCode: true } : ctx.rctx;
    // A computed list is never bound or stored: on a page it is worked out for that page, and inside a design (which
    // every page shares) it takes the rows the page handed down (`so_pages`).
    const feed = schema.type === 'list' && schema.feed;
    // A list connected to a collection holds the entries its query finds where it is written (see ./collection-loops).
    const listing = connectedList(ctx.state, def, node, propName, ctx.rctx, { onDay: true });
    const connected = listing?.items;
    const items = connected ? js(resolveValue(ownItems(schema), connected, rctx)) : '';
    // What the list says beside the placement while it shows no entry (#2870): only ever on a day it lists none, for
    // one picked on the visitor's date.
    // The shared header's menu, which ends with the links to the site's other languages, says it only while it has none.
    if (listing?.empty !== undefined) {
      const appended = propName === 'links' && !ctx.def && ctx.menuSwitch?.nodeIds.has(node.id) ? `${ctx.menuSwitch.expr}.length === 0` : undefined;
      if (listing.today) {
        useImport(ctx, TODAY_IMPORT, `${RUNTIME_DIR}/${TODAY_FILE}`);
        const none = `soPickOnDay(${js(listing.today.dates)}, ${js(listing.today.sel)}, ${dayExpr(listing.today)}).length === 0`;
        empties.push({ text: listing.empty, when: appended ? `${none} && ${appended}` : none });
      } else if (!listing.items.length) empties.push({ text: listing.empty, ...(appended ? { when: appended } : {}) });
    }
    let expr = connected
      ? listing!.today
        ? onDayRows(ctx, items, listing!.today)
        : items
      : feed
      ? ctx.def
        ? designRowsExpr(schema, rctx, entryQuery(def.properties, node.props))
        : js(resolveValue(schema, [], rctx, entryQuery(def.properties, node.props)))
      : isBinding(raw)
        ? bindExpr(ctx, raw)
        : valueExpr(propName, schema, raw, rctx);
    // One visitors browse shows the items of its own that match.
    const slot = listing?.browse ? ctx.browse?.get(`prop:${node.id}|${propName}`) : undefined;
    const browsed = slot ? listingBrowse(ctx.state, listing!.collection, listing!.entries) : undefined;
    if (slot && browsed) expr = browsedRows(ctx, slot, listing!.today ? items : expr, browsed, listing!.collection!.settings.name, listing!.today);
    // A value bound from the design arrives as blocks; each field the code takes as paragraph strings is converted.
    const fields = code && isBinding(raw) ? paragraphFields(schema) : [];
    if (code && isBinding(raw) && ((schema.type === 'richtext' && !codeTakesBlocks(schema)) || fields.length)) {
      useImport(ctx, '{ richParagraphs }', `${RUNTIME_DIR}/util.js`);
      // An object is converted as the one item of a list.
      expr = schema.type === 'richtext' ? `richParagraphs(${expr})` : schema.type === 'object' ? `richParagraphs([${expr}], ${js(fields)})[0]` : `richParagraphs(${expr}, ${js(fields)})`;
    }
    // The shared header's menu ends with the links to the site's other languages, for the page shown.
    if (propName === 'links' && !ctx.def && ctx.menuSwitch?.nodeIds.has(node.id)) expr = `[...(${expr} ?? []), ...${ctx.menuSwitch.expr}]`;
    attrs.push(propAttr(propKey(keyed, propName), expr));
  }
  const chosen = Object.entries(selectedVariants(def, node.variants));
  const axes = new Map(axesOf(def));
  // A bound axis shows its default for any value that is not one of its options.
  const variantExpr = (v: unknown, axis: string) => {
    if (!isBindingRef(v)) return js(v);
    const a = axes.get(axis)!;
    const value = bindExpr(ctx, v);
    return `{${js(Object.keys(a.options))}.includes(${value}) ? ${value} : ${js(a.default)}}`;
  };
  // A code placement whose own choice names none of the options is given nothing on that axis, so the code's own
  // fallback shows, as it did before axes (a first-format value naming no variant passed no `variant`).
  const stale = (axis: string) => {
    const own = code && node.variants && Object.hasOwn(node.variants, axis) ? node.variants[axis] : undefined;
    return typeof own === 'string' && !Object.hasOwn(axes.get(axis)!.options, own);
  };
  // Code takes each axis through the property its manifest declares for it (a design's edited file included, whose
  // declared props are its design's), and nothing more; a design takes each through the prop its file declares.
  const codeProps = def.kind === 'code' ? new Map(codeAxisProps(def)) : null;
  for (const [axis, value] of chosen) {
    const prop = codeProps ? codeProps.get(axis) : variantProp(axis);
    if (!prop || stale(axis)) continue;
    attrs.push(`${prop}=${variantExpr(value, axis)}`);
  }
  // A section's anchor lands on its component's root element.
  if (isDefRoot(ctx, node)) attrs.push(node.anchor ? `so_id={so_id ?? ${js(node.anchor)}}` : 'so_id={so_id}');
  else if (node.anchor) attrs.push(`so_id=${attrJs(node.anchor)}`);
  // So does its entrance, and its place in a staggered list, when the site has entrances.
  const ownAppear = node.appear === 'none' || isAppearPreset(node.appear) ? node.appear : undefined;
  const mods = ownModifiers(node);
  const takesAppear = def.kind === 'managed' || !!design;
  // Its lift direction and wait, as the props the design (or code placing them) takes: a written-in choice, or at a
  // design's root what its own placement gives first.
  const modifierProps = (from: boolean, delay: boolean, chosen?: { from?: AppearFrom; delay?: AppearDelay }) => {
    const pass = (prop: string, own: unknown) => {
      if (chosen) {
        if (own !== undefined) attrs.push(`${prop}=${attrJs(own)}`);
      } else if (isDefRoot(ctx, node)) attrs.push(own !== undefined ? `${prop}={${prop} ?? ${js(own)}}` : `${prop}={${prop}}`);
      else if (own !== undefined) attrs.push(`${prop}=${attrJs(own)}`);
    };
    if (from) pass('so_appear_from', chosen ? chosen.from : mods.from);
    if (delay) pass('so_appear_delay', chosen ? chosen.delay : mods.delay);
  };
  if (takesAppear && isDefRoot(ctx, node) && ctx.standalone) {
    // Written in: the code copy passes its one placement's choice (or its root's own) straight to the design inside.
    const chosen = ctx.standalone.appear ?? ownAppear;
    if (chosen) attrs.push(`so_appear=${attrJs(chosen)}`);
    modifierProps(true, true, { from: ctx.standalone.from ?? mods.from, delay: ctx.standalone.delay ?? mods.delay });
  } else if (takesAppear && (ctx.standalone || appearPlumbing(ctx.state))) {
    // A code copy writes in what every placement inside it chose, whatever the site uses today.
    const own = ownAppear;
    if (isDefRoot(ctx, node)) attrs.push(own ? `so_appear={so_appear ?? ${js(own)}}` : 'so_appear={so_appear}', 'so_stagger={so_stagger}');
    else {
      // A top-level section of a page or layout the design and its placement leave to the site takes the site's entrance.
      const placed = own ?? siteAppearOf(ctx, node.id);
      if (placed) attrs.push(`so_appear=${attrJs(placed)}`);
      if (ctx.staggered?.has(node.id)) attrs.push(`so_stagger=${staggerKey(ctx)}`);
    }
    const takes = entranceModifiers(ctx.state, def);
    modifierProps(takes.from, takes.delay);
  } else if (code && (ctx.standalone || appearPlumbing(ctx.state)) && entranceCapable(ctx.state, def)) {
    // Code that places data-appear={so_appear} takes a preset only: it has no entrance of its own for `none` to turn
    // off, so `none` (the placement's, or a design's placement's for the code at its root) passes nothing. Its place
    // in a staggered list goes only to code that places that too (data-appear-stagger={so_stagger}).
    const own = isAppearPreset(node.appear) ? node.appear : undefined;
    const staggers = SO_STAGGER_ATTR.test(def.source ?? '');
    const takes = entranceModifiers(ctx.state, def);
    if (isDefRoot(ctx, node) && ctx.standalone) {
      const chosen = ctx.standalone.appear ?? node.appear;
      if (isAppearPreset(chosen)) attrs.push(`so_appear=${attrJs(chosen)}`);
      modifierProps(takes.from, takes.delay, { from: ctx.standalone.from ?? mods.from, delay: ctx.standalone.delay ?? mods.delay });
    } else if (isDefRoot(ctx, node)) {
      attrs.push(`so_appear={so_appear === 'none' ? undefined : so_appear${own ? ` ?? ${js(own)}` : ''}}`);
      if (staggers) attrs.push('so_stagger={so_stagger}');
      modifierProps(takes.from, takes.delay);
    } else {
      const placed = own ?? siteAppearOf(ctx, node.id);
      if (placed) attrs.push(`so_appear=${attrJs(placed)}`);
      if (staggers && ctx.staggered?.has(node.id)) attrs.push(`so_stagger=${staggerKey(ctx)}`);
      modifierProps(takes.from, takes.delay);
    }
  }
  // A design with a computed list somewhere inside gets the page's rows: worked out here for a page (or, in the
  // shared header and footer, for none), and passed on unchanged by every design in between.
  const needs = pageRowNeeds(ctx.state, def);
  if (needs) attrs.push(ctx.def ? 'so_pages={so_pages}' : `so_pages={${js(pageRows(ctx.rctx, needs))}}`);
  // The first section's images load eagerly through every definition between the page and the image.
  if (takesEager(ctx.state, def)) {
    if (!ctx.items.length && (ctx.def || ctx.firstSection)) attrs.push(ctx.def ? 'so_eager={so_eager}' : 'so_eager={true}');
  }
  // A code placement that turns Parallax on for a part its code frames tells the code which, on a page or in a design.
  if (def.kind === 'code') {
    const drifting = Object.keys(node.overrides ?? {}).filter((pid) => codeParallaxFrame(calledFor(def, design, pid), pid, node.overrides![pid])).sort();
    if (drifting.length) attrs.push(`so_px={${js(Object.fromEntries(drifting.map((pid) => [pid, true])))}}`);
  }
  // Instance overrides at page level are applied through generated override classes. Code components get the
  // same map, and their root override also through `class`, which every code component places on its root.
  // The editor's preview finds each declared part of a code placement by a class of its own (`so-part--total`), given
  // through the same hook its styles take, so a part is picked on the canvas without the code carrying any marker.
  const partMarks = ctx.instrument && !ctx.def && def.kind === 'code' ? Object.keys(def.parts).filter((pid) => pid !== 'root' && PART_CLASS_ID.test(pid)).sort() : [];
  if (!ctx.def && ((node.overrides && Object.keys(node.overrides).length) || partMarks.length)) {
    const map: Record<string, string> = {};
    // A code placement shows a part its code hides through classes, since its stylesheet cannot see those hides.
    for (const partId of Object.keys(node.overrides ?? {}).sort()) map[partId] = overrideClass(node.id, partId) + shownClasses(def, node.overrides![partId]);
    for (const pid of partMarks) map[pid] = Object.hasOwn(map, pid) ? `${map[pid]} so-part--${pid}` : `so-part--${pid}`;
    attrs.push(`so_o={${js(Object.fromEntries(Object.keys(map).sort().map((k) => [k, map[k]])))}}`);
    if (code && map.root && !Object.hasOwn(def.properties, 'class')) pageClasses.unshift(map.root);
  }
  if (pageClasses.length) attrs.push(`class=${attrJs(pageClasses.join(' '))}`);
  // The editor's preview gives a code placement the hook its code marks typed-over text with (see shared/code-text),
  // where the placement's own properties are what the page edits. The website is given none, so it carries no marker.
  if (ctx.instrument && !ctx.def && def.kind === 'code' && !Object.hasOwn(def.properties, CODE_TEXT_HOOK) && new RegExp(`\\b${CODE_TEXT_HOOK}\\b`).test(def.source ?? '')) attrs.push(`${CODE_TEXT_HOOK}={${CODE_TEXT_HOOK_JS}}`);
  // It also tells code that takes it whether the editor shows the page in Edit (`so_editing`), so motion of the code's
  // own holds still there; the website is given none, so the code never reads the editor's marks on the page.
  if (ctx.instrument && takesEditing(def)) {
    ctx.usesEditing = true;
    attrs.push(`${CODE_EDITING_PROP}={so_editing}`);
  }
  // Styles of single list items: each item's parts get a class of their own, looked up by the item's ID.
  /** In the editor's preview, the item each class names for a code placement's repeated parts (see codeItemMarks). */
  let partItems: Record<string, [string, string]> | undefined;
  if (!ctx.def && (node.itemOverrides || (ctx.instrument && def.kind === 'code'))) {
    const byItem: Record<string, Record<string, string>> = {};
    const give = (partId: string, itemId: string) => {
      // Own keys only: an item ID can be any word, "toString" included.
      if (!Object.hasOwn(byItem, itemId)) byItem[itemId] = {};
      byItem[itemId][partId] = itemOverrideClass(node.id, partId, itemId);
    };
    for (const partId of Object.keys(node.itemOverrides ?? {}).sort()) {
      const owner = calledFor(def, design, partId);
      const entry = liveItemStyles(owner, node, partId);
      // A code placement's list connected to a collection shows its entries, not the items these were set for.
      if (owner.kind === 'code' && entry && Object.hasOwn(node.listSources ?? {}, entry.list)) continue;
      for (const itemId of Object.keys(entry?.items ?? {}).sort()) {
        if (!entry!.items[itemId] || typeof entry!.items[itemId] !== 'object') continue;
        give(partId, itemId);
      }
    }
    if (ctx.instrument && def.kind === 'code') {
      partItems = codeItemMarks(def, node, design, ctx);
      for (const [partId, itemId] of Object.values(partItems)) give(partId, itemId);
    }
    if (Object.keys(byItem).length) attrs.push(`so_oi={${js(byItem)}}`);
  }
  // Inside a design, a code component's inner parts take the design's override classes the same way; its root is
  // reached through the node class `class` already passes.
  if (ctx.def && (code || design)) {
    const map: Record<string, string> = {};
    // A part its code hides is shown again through the same marker classes a page's placement passes. Code converted
    // from a design's file takes these for the parts its code added only; the design's own are below.
    for (const partId of Object.keys(node.overrides ?? {}).sort())
      if (partId !== 'root' && Object.hasOwn(def.parts, partId) && calledFor(def, design, partId) === def) map[partId] = nestedOverrideClass(ctx.def, node.id, partId) + shownClasses(def, node.overrides![partId]);
    // A managed component's inner parts take a class of the design's only for its state rules (see nestedStateMarker).
    if (design)
      for (const partId of Object.keys(node.overrides ?? {}).sort()) {
        const marker = calledFor(def, design, partId) === design ? nestedStateMarker(ctx.def, design, node, partId) : undefined;
        if (marker) map[partId] = marker;
      }
    if (Object.keys(map).length) attrs.push(`so_o={${js(Object.fromEntries(Object.keys(map).sort().map((k) => [k, map[k]])))}}`);
  }
  // A managed component's inner parts take a class of the design's only for its state rules (see nestedStateMarker).
  if (ctx.def && def.kind === 'managed') {
    const map: Record<string, string> = {};
    for (const partId of Object.keys(node.overrides ?? {}).sort()) {
      const marker = nestedStateMarker(ctx.def, def, node, partId);
      if (marker) map[partId] = marker;
    }
    if (Object.keys(map).length) attrs.push(`so_o={${js(map)}}`);
  }
  if (ctx.instrument && def.kind === 'managed') {
    const childCtx = ctx.def ? `__so + ${js('|' + node.id)}` : js(`${ctx.ctxExpr}|${node.id}`);
    attrs.push(`__so={${childCtx}}`);
    const at = itemsExpr(ctx, node.id);
    if (at) attrs.push(`__so_at={${at}}`);
  }
  // Slots
  let slotContent = '';
  /** Snippets declared beside the placement rather than given to it, each passed only while editing. */
  const beside: string[] = [];
  if (def.slots) {
    const snippets: string[] = [];
    for (const slotName of Object.keys(def.slots).sort()) {
      // A list damaged by hand is no content (validation reports it).
      const placed = node.slots?.[slotName];
      const childIds = Array.isArray(placed) ? placed : [];
      if (!childIds.length) {
        // The editor's preview marks an empty slot where content can go. Visitors, and every export, see what the
        // component shows there of its own: a code component's `{#if slot_x}…{:else}…`, a design's fallback.
        // Component Studio's preview of a design shows that fallback while editing too, where it is edited.
        const studio = ctx.fallbackShown === node.id && designFallback(def, slotName);
        const marker = ctx.instrument && !studio ? emptySlotMarker(def.slots[slotName], slotName, ctx.def ? '' : slotAddress(ctx, node.id)) : '';
        if (!marker) continue;
        // Given only while editing, so Preview shows what visitors see.
        ctx.usesEditing = true;
        ctx.snippets = (ctx.snippets ?? 0) + 1;
        const snippet = `so_slot_empty_${ctx.snippets}`;
        beside.push(`${p}{#snippet ${snippet}()}\n${p}\t${marker}\n${p}{/snippet}`);
        attrs.push(`${slotIdent(slotName)}={so_editing ? ${snippet} : undefined}`);
        continue;
      }
      // A design handing a slot of its own straight on hands on what its placement gave it, nothing when nothing,
      // so the component placed here shows its own fallback then.
      const handed = handedSlot(ctx, childIds);
      if (handed !== undefined) {
        attrs.push(`${slotIdent(slotName)}={${slotLocal(ctx.state, ctx.def, handed)}}`);
        continue;
      }
      ctx.indent += 2;
      const inner = emitNodes(ctx, childIds);
      ctx.indent -= 2;
      snippets.push(`${p}\t{#snippet ${slotIdent(slotName)}()}\n${inner}\n${p}\t{/snippet}`);
    }
    slotContent = snippets.join('\n');
  }
  const open = `${p}<${name}\n${attrs.map((a) => `${p}\t${a}`).join('\n')}\n${p}`;
  let markup = [...beside, slotContent ? `${open}>\n${slotContent}\n${p}</${name}>` : `${open}/>`, ...empties.map((e) => placementEmptyMessage(ctx, node.id, e.text, e.when))].join('\n');
  if (ctx.instrument && def.kind === 'code') {
    const c = ctx.def ? '{__so}' : attrJs(ctx.ctxExpr);
    // Which item of which repeated part each item class names, so the canvas picks one card (see codeItemMarks).
    const marks = partItems && Object.keys(partItems).length ? ` data-so-part-items=${attrJs(JSON.stringify(partItems))}` : '';
    markup = `${p}<div style="display: contents" data-so-ctx=${c} data-so-node="${node.id}"${itemsAttr(ctx, node.id)}${marks} data-so-code="true">\n${renderErrorBoundary(ctx, def, indentBlock(markup), `${p}\t`)}\n${p}</div>`;
  }
  return markup;
}

/**
 * The editor's preview gives every item of a code placement's repeated parts its item class (`so_oi`), styled or not,
 * so the canvas can tell one card from the next by the class alone: the class each item's part takes, with the part
 * and the item it names. The classes are the ones the item's own styles use, so they follow the item when the list
 * is reordered. A list connected to a collection shows entries: each is marked by its entry's ID (every entry it could
 * show, for one picked on the visitor's date), so a card picked on the canvas names the entry it shows (#3018). The
 * website is given none of these, and an entry's card takes no style of its own.
 */
function codeItemMarks(def: ComponentDefinition, node: InstanceNode, design: ComponentDefinition | undefined, ctx: EmitCtx): Record<string, [string, string]> {
  const out: Record<string, [string, string]> = {};
  // Code converted from a design's file shows the design's own parts as the design did; only its code's own are marked.
  for (const partId of Object.keys(def.parts).sort()) {
    if (calledFor(def, design, partId) !== def) continue;
    const list = repeatedPartList(def, partId);
    if (!list) continue;
    const items = Object.hasOwn(node.listSources ?? {}, list) ? (connectedList(ctx.state, def, node, list, ctx.rctx, { onDay: true })?.items ?? []) : placementItems(def, node, list);
    for (const item of items) if (typeof item.id === 'string') out[itemOverrideClass(node.id, partId, item.id)] = [partId, item.id];
  }
  return out;
}

/** Whether a managed design shows content of its own in a slot a placement leaves empty. */
function designFallback(def: ComponentDefinition, slot: string): boolean {
  return def.kind === 'managed' && Object.values(def.tree?.nodes ?? {}).some((n) => n.kind === 'slot' && n.slot === slot && slotFallback(n).length > 0);
}

/**
 * The design's own slot that a placement's slot content is, when it is only that, shown as it is: no fallback of its
 * own, and no condition.
 */
function handedSlot(ctx: EmitCtx, ids: string[]): string | undefined {
  const n = ids.length === 1 && ctx.def ? ctx.tree.nodes[ids[0]] : undefined;
  if (n?.kind !== 'slot' || slotFallback(n).length || n.when || n.unless || !Object.hasOwn(ctx.def!.slots ?? {}, n.slot)) return undefined;
  return n.slot;
}

/**
 * The placeholder an empty slot shows in the editor: its label, and what belongs there. Editor-only (rendered only
 * while editing, and styled by the bridge), and never written into a clean file. A slot closed to content (max 0)
 * shows none. `address` names the placement it belongs to (see slotAddress), so the canvas can pick it and drop into it.
 */
function emptySlotMarker(decl: SlotDef | undefined, slotName: string, address = ''): string {
  if (!decl || decl.max === 0) return '';
  const label = typeof decl.label === 'string' && decl.label.trim() ? decl.label.trim() : slotName;
  const description = typeof decl.description === 'string' ? decl.description.trim() : '';
  // Phrasing content only, so it is valid wherever the slot sits (a paragraph included); the bridge lays it out as a box.
  return `<span class="so-slot-empty" data-so-editor-only="" data-so-slot-empty={${js(slotName)}}${address}><strong>{${js(label)}}</strong>${description ? `<span>{${js(description)}}</span>` : ''}</span>`;
}

/**
 * Where an empty slot's placeholder says it belongs (#652): the placement, in the context it is placed in, and the
 * list items it is shown for. Its own attributes, never the editor's element markers, so the placeholder is never
 * taken for the placement itself. Only for a placement of a page, the shared header or footer, or a layout: one in a
 * component's design is filled in that design, not where the component is placed.
 */
function slotAddress(ctx: EmitCtx, nodeId: string): string {
  const items = itemsExpr(ctx, nodeId);
  return ` data-so-slot-ctx=${attrJs(ctx.ctxExpr)} data-so-slot-node=${attrJs(nodeId)}${items ? ` data-so-slot-items={${items}}` : ''}`;
}

/** The tags a hiding list may have for its placeholder to stand in its place: block content, valid where a list is. */
const LIST_PLACEHOLDER_TAGS = new Set(['ul', 'ol', 'div']);

/**
 * The placeholder that stands in for a hiding element (`collapseEmpty`) while its list of images is empty: a Gallery's
 * grid, a Carousel's track. It names the list, says where its images come from and that visitors never see it. Only
 * for a list that takes several images from Assets (see pickImagesField) and is not filled by a feed, repeated as the element's one child with no
 * condition of its own, so the element hides exactly while the list is empty. Editor variants only (rendered only
 * while editing, styled by the bridge); a clean file never has one.
 */
function emptyImageListMarker(ctx: EmitCtx, node: GraphNode & { kind: 'element' }): string {
  if (!ctx.instrument || !ctx.def || typeof node.tag !== 'string' || !LIST_PLACEHOLDER_TAGS.has(node.tag) || node.children.length !== 1) return '';
  const child = ctx.tree.nodes[node.children[0]];
  if (child?.kind !== 'repeat' || child.when || child.unless) return '';
  const schema = propSchemaFor(ctx, child.list);
  // A list a feed fills has no images to choose: the Inspector shows its entries instead.
  const listProp = repeatProp(child);
  if (schema?.type !== 'list' || schema.feed || listProp === undefined || !pickImagesField(ctx.def, listProp, schema)) return '';
  return imageListPlaceholder(listProp, schema);
}

/** The placeholder for an empty list of images from Assets (see emptyImageListMarker and withEmptyListCue). */
function imageListPlaceholder(listProp: string, schema: PropSchema): string {
  // A definition saved by hand may have lost its label.
  const label = ((typeof schema.label === 'string' && schema.label.trim()) || 'Images').toLowerCase();
  return `<div class="so-list-empty" data-so-editor-only="" data-so-list-empty={${js(listProp)}}><strong>{${js(`No ${label} yet`)}}</strong><span>{${js('Choose images from Assets in the inspector. Visitors won’t see this box.')}}</span></div>`;
}

/**
 * The editor's variant of a code Gallery or Carousel as Foundation ships it (rendersAsShipped), whose markup shows
 * nothing at all while its list of images is empty (`{#if has(slides)}`), so the canvas showed its heading over blank
 * space (#2334). Its code has no tree to write the placeholder into, so the editor's copy of the file gains the same
 * `{:else if so_editing}` branch a managed design's list has, in the section where the list goes. Only the release's
 * own markup is read this way: code changed from it decides for itself what it shows, and the website's copy is the
 * code as written.
 */
function withEmptyListCue(def: ComponentDefinition, source: string): string {
  if (def.kind !== 'code' || !rendersAsShipped(def)) return source;
  let out = source;
  for (const [prop, schema] of Object.entries(def.properties)) {
    if (schema.type !== 'list' || schema.feed || !pickImagesField(def, prop, schema)) continue;
    const open = `{#if has(${prop})}`;
    const at = out.indexOf(open);
    if (at < 0 || out.indexOf(open, at + 1) >= 0) continue;
    const close = matchingIfClose(out, at + open.length);
    if (close < 0) continue;
    const indent = /[\t ]*$/.exec(out.slice(0, at))![0];
    out = `${out.slice(0, close)}{:else if so_editing}\n${indent}\t${imageListPlaceholder(prop, schema)}\n${indent}${out.slice(close)}`;
  }
  if (out === source) return out;
  // Code that takes the editor's own `so_editing` is given it by its placement (see takesEditing).
  if (takesEditing(def)) return out;
  // The component's own script, never a module script before it.
  const end = out.indexOf('</script>');
  if (end < 0 || /<script\b[^>]*\b(module|context=)/.test(out.slice(0, end))) return source;
  const state = [
    '\t// The editor\'s preview only: whether the editor shows the page in Edit, for the empty list\'s placeholder.',
    '\tlet so_editing = $state(false);',
    '\t$effect(() => {',
    '\t\tconst html = globalThis.document.documentElement;',
    "\t\tconst sync = () => (so_editing = html.hasAttribute('data-so-editing'));",
    '\t\tsync();',
    '\t\tconst watch = new globalThis.MutationObserver(sync);',
    "\t\twatch.observe(html, { attributes: true, attributeFilter: ['data-so-editing'] });",
    '\t\treturn () => watch.disconnect();',
    '\t});'
  ].join('\n');
  return `${out.slice(0, end)}${state}\n${out.slice(end)}`;
}

/** The prop a code component takes to know whether the editor's preview shows the page in Edit. */
export const CODE_EDITING_PROP = 'so_editing';

/**
 * Whether a code component takes `so_editing`, which only the editor's preview gives it: true in Edit, false in
 * Preview (see editingState). A property of its own by that name is its own.
 */
function takesEditing(def: ComponentDefinition): boolean {
  return def.kind === 'code' && !Object.hasOwn(def.properties, CODE_EDITING_PROP) && new RegExp(`\\b${CODE_EDITING_PROP}\\b`).test(def.source ?? '');
}

/** Where the `{/if}` that closes an `{#if}` block opened just before `from` starts, when the block has no `{:else}` of its own; -1 otherwise. */
function matchingIfClose(source: string, from: number): number {
  const tag = /\{#if\b|\{:else\b|\{\/if\}/g;
  tag.lastIndex = from;
  let depth = 0;
  for (let m = tag.exec(source); m; m = tag.exec(source)) {
    if (m[0] === '{#if') depth++;
    else if (m[0] === '{:else') {
      if (!depth) return -1;
    } else if (!depth) return m.index;
    else depth--;
  }
  return -1;
}

/**
 * Editor variants: an empty container (see isEmptyLayout) is named for the frame the bridge draws while editing, as
 * Layers names it (its own name, such as a Columns cell's "Column 1", or else its kind), with a grid's columns ruled
 * in its gaps. Only an attribute: the page has no element more, and Preview,
 * which the bridge leaves unstyled, shows the container exactly as visitors get it. A carousel's track is left to
 * its own helper.
 */
function emptyFrameAttr(ctx: EmitCtx, node: GraphNode & { kind: 'element' }): string {
  if (!ctx.instrument || !isEmptyLayout(node) || isCarouselTrack(node)) return '';
  return ` data-so-empty-layout={${js(node.name?.trim() || elementKind(node))}}`;
}

/**
 * The script's own declarations, after its imports and properties: what each browsed listing shows (see browsedRows)
 * and, in editor variants, `so_editing`, whether the editor shows the page in Edit (the bridge marks <html> with
 * `data-so-editing`), for what the markup shows only then. False until mounted, so the server's render and the
 * first paint have none of it, as Preview has none. The page's globals are reached through `globalThis`, which no
 * property's local takes (see INTERNAL_LOCALS): a component's own property may be called `document`.
 */
function editingState(ctx: EmitCtx): string {
  // What the file's browsed listings show, and what their controls read (see browsedRows).
  const data = ctx.browseData?.length ? `${ctx.browseData.join('\n')}\n` : '';
  if (!ctx.usesEditing) return data;
  return data + [
    `\tlet so_editing = $state(false);`,
    `\t$effect(() => {`,
    `\t\tconst html = globalThis.document.documentElement;`,
    `\t\tconst sync = () => (so_editing = html.hasAttribute('data-so-editing'));`,
    `\t\tsync();`,
    `\t\tconst watch = new globalThis.MutationObserver(sync);`,
    `\t\twatch.observe(html, { attributes: true, attributeFilter: ['data-so-editing'] });`,
    `\t\treturn () => watch.disconnect();`,
    `\t});`
  ].join('\n') + '\n';
}

/**
 * Markup of an editor variant, between boundary comments of its own. The preview swaps a changed file in place,
 * and Svelte removes the old copy by walking from the first DOM node it recorded for it. Hydrated markup that
 * starts with another component (or a block or snippet holding one) records that component's first element,
 * which a hot update of the component alone replaces; the next update of this file then removes nothing and
 * the old copy stays above the new one (#14). A constant key block renders its contents once and adds an empty
 * comment before and after them. One native element already starts and ends on nodes of its own, so it is left
 * as it is. Editor variants only: the exported site is never hot-updated and stays free of it.
 */
/** The editor's preview: the attribute that marks a code placement which threw while it rendered (see renderErrorBoundary). */
export const RENDER_ERROR_ATTR = 'data-so-render-error';

/**
 * The editor's preview: a code placement that throws while it renders (on the server or in the browser) shows a note
 * in its place, naming its file and the error, and the rest of the page goes on showing (#1526). Without it the throw
 * reaches SvelteKit's own boundary and the whole page becomes the site's error page, which the editor never hears
 * of. The bridge reports each note as the page's problem, and retries the component once the page takes a change, so a
 * fixed component comes back. The message is the one the preview's error hooks keep (`soRenderError`: see
 * generateServerHook and the dev plugin); the website has neither the note nor the hooks.
 */
function renderErrorBoundary(ctx: EmitCtx, def: ComponentDefinition, markup: string, p: string): string {
  ctx.snippets = (ctx.snippets ?? 0) + 1;
  const snippet = `${RENDER_ERROR_SNIPPET}_${ctx.snippets}`;
  const message = `so_failure?.soRenderError || so_failure?.message || 'Something went wrong.'`;
  const note =
    `${p}\t<div ${RENDER_ERROR_ATTR}={${message}} data-so-error-file=${attrJs(defFile(def))} data-so-editor-only {@attach (el) => { el.__soRetry = so_retry; }}>` +
    `<strong>{${js(`${def.name || 'This component'} couldn’t be shown`)}}</strong> <span>{${message}}</span></div>`;
  // Declared beside the boundary under a name of the editor's own, one per placement in the file (Svelte lifts a
  // snippet that uses nothing of the component's to the file), never as `failed` inside it, where it would stand in
  // for a design's own property of that name in the placement's values.
  return `${p}{#snippet ${snippet}(so_failure, so_retry)}\n${note}\n${p}{/snippet}\n${p}<svelte:boundary failed={${snippet}}>\n${indentBlock(markup)}\n${p}</svelte:boundary>`;
}

/** The header a live session guest's preview requests carry: LIVE_GUEST_HEADER in src/runtime/policy.ts (Node only). */
const GUEST_HEADER = 'x-siteorigin-live-guest';

/** The snippet a code placement's boundary shows when it throws (see renderErrorBoundary). */
const RENDER_ERROR_SNIPPET = 'so_render_failed';

function hotBoundary(markup: string, roots: number): string {
  if (roots === 1 && /^<[a-z][a-z0-9-]*[\s/>]/.test(markup.trimStart())) return markup;
  return `{#key 'siteorigin'}\n${markup}\n{/key}`;
}

function renderImports(imports: Map<string, string>): string {
  return [...imports.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, path]) => `\timport ${name} from ${js(path)};`)
    .join('\n');
}

// ---------------------------------------------------------------------------
// Component files
// ---------------------------------------------------------------------------

function propDefaultExpr(name: string, schema: PropSchema, ctx: ResolveContext): string {
  // A computed list is filled by each placement, for its page; the component's own file never holds its rows.
  if (schema.type === 'list' && schema.feed) return '[]';
  return valueExpr(name, schema, schema.default, ctx);
}

/** Whether a node sits inside a list, where items are repeated and never take the page's `so_eager` flag. */
function insideRepeat(def: ComponentDefinition, parents: Map<string, string>, nodeId: string): boolean {
  const seen = new Set<string>();
  for (let id = parents.get(nodeId); id && !seen.has(id); id = parents.get(id)) {
    seen.add(id);
    if (def.tree!.nodes[id]?.kind === 'repeat') return true;
  }
  return false;
}

/**
 * Whether a definition takes the page's `so_eager` flag: code components whose source mentions it, such as
 * a copy converted to code, and managed ones with images (or with instances that take the flag themselves)
 * outside lists. A code component that declares the property itself owns it and is never handed the flag.
 */
function takesEager(state: ProjectState, def: ComponentDefinition, memo: Map<string, boolean> = new Map()): boolean {
  // A design's file converted to code takes the flag as the design's file did (a property of that name went by another).
  // Judged once: a design edited to place its own copy is a cycle, which takes nothing more.
  const design = designCalled(state, def);
  if (design) {
    if (memo.has(def.id)) return memo.get(def.id)!;
    memo.set(def.id, false);
    const takes = takesEager(state, design, memo);
    memo.set(def.id, takes);
    return takes;
  }
  // A plain token test: linear in the source, and blind to how the author writes the destructuring.
  if (def.kind === 'code') return !Object.hasOwn(def.properties, 'so_eager') && /\bso_eager\b/.test(def.source ?? '');
  return treeTakesEager(state, def, memo, new Set());
}

/**
 * Whether a definition's tree has an image, or an instance that takes the flag, outside every list. Each
 * definition is judged once (`memo`) however many times it is placed; `path` only cuts a definition that contains
 * itself, which validation rejects.
 */
function treeTakesEager(state: ProjectState, def: ComponentDefinition, memo: Map<string, boolean>, path: Set<string>): boolean {
  if (!def.tree || path.has(def.id)) return false;
  const known = memo.get(def.id);
  if (known !== undefined) return known;
  path.add(def.id);
  const parents = parentMap(def.tree);
  const found = Object.values(def.tree.nodes).some((n) => {
    if (n.kind !== 'image' && n.kind !== 'instance') return false;
    if (insideRepeat(def, parents, n.id)) return false;
    if (n.kind === 'image') return true;
    const child = state.components[n.definitionId];
    return !!child && (child.kind === 'code' ? takesEager(state, child, memo) : treeTakesEager(state, child, memo, path));
  });
  path.delete(def.id);
  memo.set(def.id, found);
  return found;
}

/** What a design needs of its page's rows: each entry feed inside it, by the key of what its placement chose (see shared/entry-feed.ts). */
interface RowNeeds {
  entries: Map<string, { query: EntryQuery; max?: number }>;
}

/**
 * What of its page's rows a definition needs handed down (`so_pages`), or null for none: the entry feeds placed
 * anywhere in its tree (a list of posts inside a group made into a component), and what any design or converted code
 * inside it needs in turn. Code gets the entry feeds its source reads by key (code converted from a design keeps its
 * design's reads), since a placement's properties, which choose a feed's entries, are not code's to read.
 */
function pageRowNeeds(state: ProjectState, def: ComponentDefinition, memo: Map<string, RowNeeds | null> = new Map(), path: Set<string> = new Set()): RowNeeds | null {
  // A design's file converted to code needs the rows the design's file needed, given as the design's were (a design
  // edited to place its own copy is a cycle, which needs nothing more).
  const design = designCalled(state, def);
  if (design) {
    if (path.has(def.id)) return null;
    path.add(def.id);
    try {
      return pageRowNeeds(state, design, memo, path);
    } finally {
      path.delete(def.id);
    }
  }
  if (def.kind === 'code') {
    const source = def.source ?? '';
    if (Object.hasOwn(def.properties, 'so_pages') || !/\bso_pages\b/.test(source) || path.has(def.id)) return null;
    // Worked out once per definition, however many components place it.
    if (memo.has(def.id)) return memo.get(def.id)!;
    const entries = codeEntryNeeds(source);
    // And what the components it places need in turn: code converted from a design imports the designs (or code made
    // from them) inside it, by their files' names.
    path.add(def.id);
    for (const d of Object.values(state.components)) {
      if (d.id === def.id || !source.includes(`/${defFile(d).split('/').pop()}`)) continue;
      for (const [k, q] of pageRowNeeds(state, d, memo, path)?.entries ?? []) entries.set(k, q);
    }
    path.delete(def.id);
    const needs = entries.size ? { entries } : null;
    memo.set(def.id, needs);
    return needs;
  }
  return treeRowNeeds(state, def, memo, path);
}

/**
 * The entry feeds code reads from `so_pages`, by the keys its source names: code converted from a design keeps the
 * reads its design's feeds were written with (`so_pages?.entries?.["…"]`), each naming what its placement chose.
 */
function codeEntryNeeds(source: string): RowNeeds['entries'] {
  return new Map(codeEntryQueries(source).map(({ key, query, max }) => [key, { query, ...(max !== undefined ? { max } : {}) }]));
}

/** What a definition's tree needs of its page's rows, whatever kind the definition is (a copy being converted to code is written from its tree). */
function treeRowNeeds(state: ProjectState, def: ComponentDefinition, memo: Map<string, RowNeeds | null> = new Map(), path: Set<string> = new Set()): RowNeeds | null {
  if (!def.tree || path.has(def.id)) return null;
  if (memo.has(def.id)) return memo.get(def.id)!;
  path.add(def.id);
  const out: RowNeeds = { entries: new Map() };
  const add = (n: RowNeeds | null) => {
    if (!n) return;
    for (const [key, q] of n.entries) out.entries.set(key, q);
  };
  for (const n of Object.values(def.tree.nodes)) {
    if (n.kind !== 'instance') continue;
    const child = state.components[n.definitionId];
    if (!child) continue;
    for (const p of Object.values(child.properties)) {
      if (p.type !== 'list' || p.feed !== 'entries') continue;
      if (feedLimit(p) === 0) continue;
      // What the placement inside the design chose: its own values, the same on every page that places the design.
      const query = entryQuery(child.properties, n.props);
      const max = Number.isFinite(feedLimit(p)) ? feedLimit(p) : undefined;
      out.entries.set(entryQueryKey(query, max), { query, ...(max !== undefined ? { max } : {}) });
    }
    add(pageRowNeeds(state, child, memo, path));
  }
  path.delete(def.id);
  const found = out.entries.size ? out : null;
  memo.set(def.id, found);
  return found;
}

/**
 * The rows a page hands to a design, resolved as list items are (a page or entry link becomes its address, a picture
 * the files to show), and no more than it needs: entry feeds' rows by the key of each query.
 */
function pageRows(rctx: ResolveContext, needs: RowNeeds): Record<string, unknown> {
  const entries = [...needs.entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    ...(entries.length
      ? {
          entries: Object.fromEntries(
            entries.map(([key, { query, max }]) => [
              key,
              placedRows(rctx, { feed: 'entries', ...(max !== undefined ? { max } : {}) }, query).map((r) => ({ ...r, pageLink: resolveLink(r.pageLink as LinkValue, rctx), image: resolveImage(r.image as ImageValue, rctx) }))
            ])
          )
        }
      : {})
  };
}

/**
 * A computed list inside a design: the rows its page handed down (for an entry feed, those of what this placement
 * chose), cut to its own limit and shaped as a directly placed list's items (its declared fields only, a field rows
 * do not fill set to its default).
 */
function designRowsExpr(schema: ListProp, rctx: ResolveContext, query: EntryQuery): string {
  const feed = (LIST_FEEDS as readonly string[]).includes(schema.feed as string) ? (schema.feed as ListFeed) : null;
  const limit = feedLimit(schema);
  // Nothing to show needs nothing handed down (and reads no `so_pages`, which the design then does not declare).
  if (!feed || limit === 0) return '[]';
  // Each row as a directly placed list's item: its ID and the list's own fields, a row's value or the field's default.
  const filled = feedRowFields(feed);
  const fields = Object.entries(schema.fields).filter(([k]) => k !== 'id').map(([k, f]) => `${js(k)}: ${Object.hasOwn(filled, k) ? `row[${js(k)}]` : js(resolveValue(f, f.default, rctx))}`);
  let expr = `(so_pages?.entries?.[${js(entryQueryKey(query, Number.isFinite(limit) ? limit : undefined))}] ?? [])`;
  if (Number.isFinite(limit)) expr += `.slice(0, ${limit})`;
  return `${expr}.map((row) => ({ id: row.id${fields.map((f) => `, ${f}`).join('')} }))`;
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

/** The file of what the site says on its own (generateVisitorTextJs). */
export const VISITOR_TEXT_FILE = 'visitor-text.js';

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
 * The versions of a published page in each language it has, itself among them, in page order. None for a draft, for a
 * page without translations, and for a set whose pages clash on language (which the editor never lets happen).
 */
export function translationVersions(state: ProjectState, page: PageDoc): Array<{ language: string; route: string; pageId: string }> {
  return distinctVersions(publishedVersions(state, page));
}

/**
 * Every published version of a page in its translation set, itself among them, in page order, clashing or not. A page
 * listed twice in a hand-edited page order is still one version, as the website has it once.
 */
function publishedVersions(state: ProjectState, page: PageDoc): Array<{ language: string; route: string; pageId: string }> {
  const group = translationGroup(page);
  if (!group || isDraftPage(state, page)) return [];
  return [...new Set(translationMembers(state, group))]
    .filter((p) => state.site.pageOrder.includes(p.id) && !isDraftPage(state, p))
    .map((p) => ({ language: pageLanguage(state.site, p), route: p.route, pageId: p.id }));
}

/**
 * The sets of versions the visitor's language selector lists (generator/language-selector.ts), while the site shows
 * it: each published translation set once, in page order, its versions as translationVersions has them. None while
 * the site does not show it, none for a set whose versions cannot name each other, and none for one whose versions
 * all hide the shared header, which the bar is shown with (a version that hides it is still listed on the others').
 */
export function languageSelectorSets(state: ProjectState): LanguageChoice[][] {
  if (state.site.languageSelector !== true) return [];
  const seen = new Set<string>();
  const sets: LanguageChoice[][] = [];
  for (const id of state.site.pageOrder) {
    const page = Object.hasOwn(state.pages, id) ? state.pages[id] : undefined;
    const group = page && translationGroup(page);
    // A draft has no versions of its own, though its published ones do: it never speaks for its set.
    if (!page || !group || seen.has(group) || isDraftPage(state, page)) continue;
    seen.add(group);
    const versions = translationVersions(state, page);
    // A set none of whose versions shows the shared header shows the bar nowhere.
    if (versions.some((v) => showsPart(state.pages[v.pageId], 'header'))) sets.push(versions.map((v) => languageChoice(v, routeId(v.route))));
  }
  return sets;
}

/** Whether some page shows the visitor's language selector. */
export const usesLanguageSelector = (state: ProjectState): boolean => derived(state, 'languageSelectorSets', languageSelectorSets).length > 0;

/** Versions that can name each other: at least two, no two in the same language. Otherwise none. */
function distinctVersions<T extends { language: string }>(members: T[]): T[] {
  const languages = new Set(members.map((m) => languageKey(m.language)));
  return members.length < 2 || languages.size < members.length ? [] : members;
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

/** The class of an entry's own text on its page, which ARTICLE_STYLE styles. */
export const ARTICLE_BODY_CLASS = 'so-article-body';

/** The rich texts of a collection's layout that show an entry's own text (`{ $entry: 'body' }`), by node ID. */
function articleBodyIds(collection: { settings: { template?: unknown } }): Set<string> {
  const nodes = (collection.settings.template as { nodes?: Record<string, GraphNode> } | undefined)?.nodes;
  const ids = new Set<string>();
  for (const n of Object.values(nodes && typeof nodes === 'object' ? nodes : {}))
    if (n && n.kind === 'text' && n.rich && isBinding(n.text) && (n.text as { $entry?: unknown }).$entry === 'body') ids.add(n.id);
  return ids;
}

/**
 * The class of an entry page's links to the entries listed beside it, and of a nav holding nothing else: ways around
 * the site that a theme can leave out of print.
 */
const ENTRY_NAV_CLASS = 'so-entry-nav';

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

/** Is the page a draft, left out of the website? The Home page never is, whatever its document says. */
export function isDraftPage(state: ProjectState, page: PageDoc): boolean {
  return page.draft === true && page.id !== state.site.homePageId;
}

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

/** SvelteKit route ID for a page route: "/about/" -> "/about". */
export function routeId(route: string): string {
  return '/' + routeDir(route);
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

/**
 * The state the website is made from: the project brief (#518) and to-do list (#1927) are the author's own, and
 * nothing that makes the website is ever handed them. One object for each state (states never change), so every run over a state, and
 * whatever asks a cache what a run worked out for it, sees the same one.
 */
const withoutBriefs = new WeakMap<ProjectState, { packs: number; site: ProjectState }>();
function websiteState(state: ProjectState): ProjectState {
  if (!state.brief && !state.tasks && !isShopifyConnection(state.site.shopify)) return state;
  // The default Product template places a theme's Product details, so it is worked out again when the packs change.
  const packs = packsGeneration();
  let made = withoutBriefs.get(state);
  if (made?.packs !== packs) {
    const { brief: _brief, tasks: _tasks, ...rest } = state;
    // A connected store's pages are made from a template's default design until the author makes it the project's own.
    withoutBriefs.set(state, (made = { packs, site: withStorefrontTemplates(rest) }));
  }
  return made.site;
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
