import { propBindingSchema, withProp } from '@shared/bindings';
import type {
  DividerNode,
  AltReview,
  AssetEdit,
  AssetRecord,
  Collection,
  CollectionFieldSchema,
  ComponentDefinition,
  ElementNode,
  ImageNode,
  TextNode,
  GraphNode,
  ImageValue,
  InstanceNode,
  LinkValue,
  ListItem,
  NodeTree,
  OwnerRef,
  PageDoc,
  ProjectState,
  ProjectTask,
  PropSchema,
  ResponsiveStyles,
  StyleScope,
  StyleScopeKey,
  StyleState,
  StyleValue,
  TokenDef,
  TokenGroup,
  TokenValue,
  RichSpan,
  RichText,
  VariantAxis
} from '@shared/types';
import type { BackgroundImageValue, Binding, ScalarPropSchema, EntryDoc, EntryPlace, NotFoundLink, SiteIntegrations, SiteRedirect, SiteSearchSettings, SiteTextFields, ValuePlace } from '@shared/types';
import { SITE_TEXT_KEYS, SITE_TEXT_LIMITS, isSiteLanguage, ownSiteText, ownSiteTextFor, siteTextLanguage } from '@shared/site-text';
import { tooLongMessage } from '@shared/text-limits';
import { notFoundLinkLabel, notFoundLinks } from '@shared/not-found';
import { handoverPublication } from '@shared/handover-note';
import { groupLookup, hasGroupStyles, partInInteractionGroup } from '@shared/interaction-groups';
import { repeatProp, APPEAR_DELAYS, APPEAR_FROMS, isAppearDelay, isAppearFrom, APPEAR_PRESETS, IMAGE_APPEAR_PRESETS, isImageAppearPreset, DIVIDER_SHAPES, ELEMENT_ACTIONS, ICON_POSITIONS, MOTION_SPEEDS, OVERLAY_MODES, PAGE_TRANSITIONS, SCHEMA_VERSION, conditionRef, isContainerScope, parseStyleScopeKey, styleScopeKey, isAppearPreset, isHeadingTag, isTextAppearPreset, TEXT_APPEAR_PRESETS, isBinding, isBindingRef, isComparison, isEntryBinding, slotChildren, type AppearPreset, type ElementAction, type ElementTag, type IconPosition, type OverlayMode, type SiteMotion, type TextTag } from '@shared/types';
import { isMotionSpeed, isPageTransition } from '@shared/motion';
import { propertiesHash, type EditOperation, type Op } from '@shared/ops';
import { editedPoint, editProblem, editSourceOf, sameEdit, settleEdit, turnedSize } from '@shared/image-edit';
import { moveImageFocus } from './focus-remap';
import { copyMime, isCopyMime } from '@shared/picture-formats';
import { normalizeColorText } from '@shared/color-names';
import { STYLE_PROP_MAP, canonicalStyleValue, containerStyleError, hasStylePropRef, isSafeCssValue, isStylePropRef, styleBindingProblem, stateStyleError, isTokenLength, linkOf, partStyleControls, styleSetFor, textStyleValue, textWeight, tokenVar, validateStyleValue } from '@shared/styles';
import { normalizeFileAddress, normalizeRoute, slugify, suggestRoute, validateRoute } from '@shared/routes';
import { newPageAt, pageParents, pageRows, parentFirstOrder, planRouteMove, routeFolder, routeWithin, sectionEnd as sectionEndOf, type RouteMove } from '@shared/page-tree';
import { CACHE_SECONDS } from '@shared/storefront/cache';
import { customTemplate, customizedDefault, hasStorefront, setTemplate } from './storefront-templates';
import { VISITOR_TEXT_KEYS, isVisitorTextKey, ownVisitorText, ownVisitorTextFor, visitorTextLanguage } from '@shared/visitor-text';
import { settleTranslationReview } from './translation-review';
import { LANGUAGE_CODE_ERROR, collectionClashMessage, collectionLanguage, collectionTranslationClashes, isLanguageCode, languageKey, linkedGroup, pageLanguage, siteLanguage, siteLanguageProblem, translationClash, translationClashMessage, translationGroup, translationMembers } from '@shared/languages';
import { englishLanguageName, isShellLanguageMark, shellLanguage, shellLanguageMark, shellLanguages, shellMarkFor, shownShellRoots } from '@shared/shell-languages';
import { newId } from '@shared/ids';
import { defaultAssetName } from '@shared/asset-name';
import { ELEMENT_STUBS } from '@shared/element-stubs';
import { PROJECT_DEFINITION_ID, projectDefinitionId } from '@shared/component-ids';
import { checkSiteUrl, publicUrl } from '@shared/public-url';
import { patchIdentity } from '@shared/site-identity';
import { patchPageStructuredData } from '@shared/page-structured-data';
import { blocksAiReaders, crawlerRules, patchCrawlerPolicy } from '@shared/crawler-policy';
import { isCalendarDate } from '@shared/dates';
import { checkCanonicalUrl } from '@shared/seo';
import { isSitePassword, shownPageMode } from '@shared/site-visibility';
import { isWebMcpForm, toolOverrides, WEBMCP_DESCRIPTION_MAX, WEBMCP_TYPED_NAME_MAX, webMcpToolName } from '@shared/webmcp';
import { checkSearchEndpoint, checkSearchPathPrefix } from '@shared/site-search';
import { codeProblemText, globalCssProblem, hasCode, headCodeProblem } from '@shared/site-code';
import { integration, integrationFieldProblem, isIntegrationId } from '@shared/integrations';
import { readVerification, VERIFICATION_SERVICES, verificationService } from '@shared/site-verification';
import { feedRowFields } from '@shared/entry-feed';
import { POSTS_COLLECTION_ID, archiveRouteOwner, collectionKind, collectionRouteOwner, findEntry, hasArchivePages, keptPublishedAddresses, siteEntries } from '@shared/collections';
import { defaultLayout, installLayoutComponents, isDefaultLayout } from './collection-layouts';
import { collectionIndexRoutes } from '@shared/archives';
import { externalRedirectProblem, isExternalRedirect, libraryFileAt, loopText, normalizeExternalRedirect, redirectSourceProblem, redirectTargetKey, redirectTargetProblem, resolveRedirects, splitRedirectTarget } from '@shared/redirects';
import { type AddressOwner, keptOwnerAt, wasPublishedFor, withDroppedAddress } from '@shared/published';
import { planPageAddress } from '@shared/page-address';
import { finishSourceSync, sourceRemove, sourceUpsert, type SourceSyncGrant } from './sources';
import { remapShopifyBinding } from './shopify-bindings';
import { shopifyConnectionProblem, type ShopifyBinding, type ShopifyConnection } from '@shared/shopify/connection';
import { POSTS_PRESET_NAME, archivesAtStartOf, collectionCreate, isArchiveAddressOf, collectionRemove, collectionUpdate, entryAddressesInUse, entryCreate, entryRemove, entryReorder, entryUpdate, refuseSyncedHolders, syncedEntryChange, type ArchivesAtStart, type EntryAddress } from './collections';
import { termCreate, termRemove, termRename } from './terms';
import { isListBlock } from '@shared/richtext';
import { axesOf, findVariant, variantOptions } from '@shared/variants';
import { teaserFields } from '@shared/page-teasers';
import { dropFontFamily, familyUses, fontAssetUsages, isValidFontAsset, projectFontFamilies, renameFontFamily, sameFontFamily, siteChoosesFamily, stackLeadsWith, withoutFamily } from '@shared/fonts';
import { documentFormat, isDocumentMime } from '@shared/document-files';
import { isVideoMime, videoFormat } from '@shared/video-files';
import { videoAssetId } from '@shared/video';
import { audioFormat, isAudioMime } from '@shared/audio-files';
import { audioAssetId } from '@shared/audio';
import { listCellDefaults, listFieldCells } from '@shared/list-field';
import { GALLERY_ITEM_ID } from '@shared/gallery-field';
import { getTheme, listThemes, themeLockEntry } from '@catalogue/index';
import { resolveFontStack } from '@catalogue/fonts';
import { codeTakesBlocks, designHasMedia, effectiveTokens, generateStandaloneComponent, isDraftPage, variantProp, CUSTOM_DIR } from '@generator/index';
import { isCarouselTrack, slotsInsideCards } from '@generator/card-links';
import { chosenUses, definitionIconTokens, iconTokenPlaces, imageUses, variantBackgrounds } from './image-uses';
import { isPictureAsset } from '@shared/background-image';
import { NO_SHELL_IDS, labelKeyFor, pageIds, type CheckParts } from '@generator/checks';
import { designPublishesTable } from '@generator/table-content';
import { pageLinkUses, type PageLinkUse } from './page-links';
import { batchTagProblem, insertsInline, tagKindProblem } from './semantic-tags';
import { dropHeaderLinks, dropOwnMenuLinks, dropPageHeaderLinks, pageHeaderMenu, followingSlot, followsPageOrder, keepHeaderOrder, menuBefore } from './header-order';
import { collectionSourceProblems, instanceSetChoiceSource, instanceSetListSource, loopMembers, loopNode, nodeSetRepeatSource, pruneChoiceSources, showsCollection } from './collection-sources';
import { takesChoiceSources } from '@shared/form-choice-sources';
import { HOVER_PRESET_LABELS, hoverPresetHeld, hoverPresetProblem, hoverPresetRules } from '@shared/hover-presets';
import { hoverPresetTarget } from './hover-presets';
import { EngineError, RESERVED_ANCHORS, anchorCapable, anchorsInUse, entranceCapable, entranceModifiers, childLists, codePlacesClass, displayName, enclosingRepeatProp, fail, findParent, getNode, getTree, headerMenuSlot, instancesOf, isSubItem, shellFor, shellMenu, shellMenuRoom, shellMenus, shellRootOf, itemLinkPairs, settledRoot, subtreeIds, allTrees, type MenuRoom, type ParentInfo } from './tree';
import { lockableOwner, lockedAt, lockedViews, refuseLocked, refuseLockedDrift } from './locks';
import { definitionRole } from './insert-role';
import { itemStyleRecords, liveItemStyles, placementItems, repeatedPartList } from '@shared/item-styles';
import { followText, joinedLines } from '@shared/contact-links';
import { TAGLINE_PROP, carrySiteDescription, carrySiteName, releaseKept, siteNameText } from '@shared/site-name';
import { carryBusinessDetails, detailTexts, dropDetailKeeps, fillBusinessDetails, namedDetails, remapDetailKeeps, watchDetailKeeps } from './business-details';
import { briefFilled, briefText } from '@shared/brief';
import { MAX_TASKS, projectTasks } from '@shared/tasks';
import { clone, definitionHash, freshListIds, installComponent, installedDefinition, makeInstance, placedItemId, placedItemIndex } from './install';
import { assetIconValue, isSvgIconAsset } from '@shared/asset-icons';
import { countsLinks, linkCount } from '@shared/link-count';
import { iconProblem, normalizeImage, normalizeItem, normalizeLink, normalizePlacedProp, normalizeProp, normalizeRichText, normalizeScalar, itemPath, refuseTopLevelGrowth, requireValue, storedAlt, tableCell } from './values';
import { editTable } from './table';
import { acceptedTypes, bindingProblem, bindingSlots, boundSchema, checkPropName, enclosingList, isProtoKey, itemStateProblems, normalizeProperties, usesState, wordsCapable } from './schema';
import { darkBlocksKeep, declaredTokens, findTokenCycle, findTokenCycleIn, forEachTokenRef, literalTokenUses, missingScrimColor, tokenPropUsageCounts, tokenUsageCounts } from './tokens';
import { deriveDarkPalette, hasDarkPalette } from '@shared/color-scheme';
import { slotAccepts, slotDecl, slotFill, slotLandingProblem, takesComponent } from './slots';
import { formDefaults, settleFormKeys } from './form-keys';
import { namesFormFields, type FormField } from '@shared/form-contract';
import { addPageLayout, applyVariation, contentPack, findPattern, placeTree } from './theme-content';
import { codeImports } from './code-imports';
import {
  componentRemove,
  declareCodeNames,
  dependentsOf,
  directDependencies,
  dropPartOverrides,
  nodeSetBinding,
  nodeSetStateAction,
  orderProperties,
  removePart,
  removePropSchema,
  setPropDefault,
  removeSlot,
  removeState,
  removeVariant,
  replaceProperties,
  setPart,
  setPropSchema,
  setSlot,
  setState,
  setVariant,
  uniqueCopyName
} from './definitions';
import { contractConflicts, hiddenSlotContent, themeRefresh } from './theme-updates';
import { detachInstance } from './detach';
import { containerToSlot } from './container-to-slot';
import { importComponentPackage, type ComponentImport } from './component-package';
import { componentUpsert } from './upsert';
import { draftOf, finished, peek } from './draft';
import { planSwap, swapTarget } from './swap';

export type OpResult = Record<string, unknown>;

/**
 * What the editor's Copy holds: a detached copy of one page subtree as it was when copied, with the names of
 * the components, pages, images and site styles it refers to, so a paste can say which one has gone since.
 * The open session keeps it in memory; it is never saved.
 */
export interface Clipboard {
  id: string;
  /** The page it was copied from. */
  pageId: string;
  /** The copied subtrees; its roots are the copied nodes (siblings, when several were copied together), in page order. */
  tree: NodeTree;
  /** Placed components: name, and the property schema and slots the copied content was written for. */
  components: Record<string, { name: string; contract: string }>;
  pages: Record<string, string>;
  assets: Record<string, string>;
  /** Library documents its links go to, by name. */
  documents?: Record<string, string>;
  /** The library videos it plays (#1899), by ID, each with its name when copied. */
  videos?: Record<string, string>;
  /** The library recordings its audio players play (#1945), by ID, each with its name when copied. */
  recordings?: Record<string, string>;
  /** Collections whose index its links go to, by name. */
  collections?: Record<string, string>;
  /** Collection entries its links go to (#2764), in text or a link field, each with its title when copied. */
  entries?: Record<string, string>;
  /** The library SVGs it shows as icons (#2112), by ID, each with its name when copied. */
  icons?: Record<string, string>;
}

/** State an operation can read that is not part of the project: what the editor has recently copied. */
export interface ApplyContext {
  clipboards?: readonly Clipboard[];
  /**
   * The operations are the batch's own to keep and change: the caller made them for this batch alone, holds nothing
   * in them it will read again, and none of them holds anything of the state (a check of an import's plan that is
   * thrown away after). applyOperations then takes them as they are rather than copying them first. The state it is
   * given is never changed either way.
   */
  ownOperations?: boolean;
  /** List item fields the batch sets itself (see explicitItemFields). applyOperations fills it. */
  explicitItemFields?: ReadonlySet<string>;
  /**
   * The batch's asset use counts (assetUsages), shared by a run of removals so a bulk cleanup walks the site once.
   * Deleting an image record changes no count; any other edit may, so applyOperations forgets the counts before
   * every operation that is not a removal, and a font removal forgets them after it. The counts are kept only for
   * the draft they were made from. applyOperations fills it.
   */
  assetUses?: { state?: ProjectState; counts?: Record<string, number> };
  /**
   * The addresses in use when the batch began, lowercased: page routes and old addresses kept working. A page moved
   * from an address outside it only passed through (a swap through a spare address, a parent moved before its
   * child), was never served there, and keeps nothing at it. applyOperations fills it.
   */
  addressesAtStart?: ReadonlySet<string>;
  /** A component package the editor read and checked, which a `component.import` in the batch names (see component-package.ts). */
  componentImport?: ComponentImport;
  /**
   * The parts and slots each code source of the batch shows, as the code check reads them from its syntax tree (the
   * session reads them before it applies the batch): createCode and updateSource declare them at once, so later
   * operations of the same batch can fill a slot or style a part the code just gained. Without it, none are declared.
   * A theme switch reads it for the code components of both themes too (`shown`: the slot props the code renders or
   * hands on), to report content a placement holds in a slot the new code would not show; without it, code is not judged.
   */
  codeNames?: (source: string) => { parts: readonly string[]; slots: readonly string[]; shown: readonly string[]; lists?: Readonly<Record<string, string>> } | null | undefined;
  /**
   * The addresses visitors reached each collection entry at when the batch began, lowercased, with that entry's ID
   * (see entryAddressesInUse): an entry keeps an old address working only when it was one of these. An entry removed
   * for another hands its old addresses on to it here, for the rest of the batch. applyOperations fills it.
   */
  entryAddressesAtStart?: Map<string, EntryAddress>;
  /**
   * The addresses of collections' archive pages visitors had when the batch began (see archiveAddressesInUse), worked
   * out the first time a collection moves: a collection that moves keeps only these old addresses working, not ones it
   * passed through in the batch. A collection removed in the batch takes its own out. applyOperations fills it.
   */
  archivesAtStart?: ArchivesAtStart;
  /**
   * A sync of an external source (see engine/sources.ts), which only the main process's sync gives: never an edit,
   * never the assistant. The batch's entry operations may write that one synced collection's entries.
   */
  sourceSync?: SourceSyncGrant;
  /**
   * Times a step of the batch (the main process's timing marks, scripts/perf): called as the step starts, and what it
   * returns as it ends. Unset, nothing is timed.
   */
  span?: (name: string) => () => void;
  /**
   * Who made the batch: the main process's word, from the trusted source of the commit (an AI run is 'ai'), never
   * anything an operation says. Each project component the batch creates records it as its provenance's createdBy;
   * a component that was already in the project keeps what it has. Unset, the batch is the user's.
   */
  author?: 'user' | 'ai';
}

const UNTIMED = () => {};

/** Own-property lookup: externally supplied keys must never resolve to inherited prototype members. */
function own<T>(rec: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
}

/**
 * Apply one operation to a mutable draft. Throws EngineError on invalid input. A header menu that follows the pages
 * is put back in Pages order after it, so the edit and the menu's new order are one change.
 */
export function applyOperation(state: ProjectState, op: EditOperation, ctx: ApplyContext = {}): OpResult {
  const before = menuBefore(state);
  const shown = headerTopLevelMarks(state);
  // A locked node takes no change but its unlock (#2404), whoever asks: read against the state the operation finds.
  refuseLocked(state, op);
  // Nor as a consequence of what it does elsewhere (a menu following the pages, a list losing a deleted page's card).
  const locked = lockedViews(state, op);
  // Whatever a page edit does to the pages' order or addresses, each page's subpages follow it (#2716), before a header
  // menu that follows the pages takes that order. A project saved with a section split is brought together first, so the
  // edit places pages among whole sections. A page's other settings leave the order as it is: a title or SEO edit never
  // moves a page, nor a header menu that follows them.
  const moves = op.type.startsWith('page.') && (op.type !== 'page.update' || op.route !== undefined);
  if (moves) keepSectionsTogether(state);
  const result = applyOne(state, op, ctx);
  if (moves) keepSectionsTogether(state);
  keepHeaderOrder(state, before);
  if (locked) refuseLockedDrift(state, locked);
  // Each menu's links as it now shows them, in their new order too, must not show more at its top level than it
  // takes: the edit's own check counted them before the order was kept (#1931). Each language's own header has its own.
  for (const menu of shellMenus(state, 'header')) {
    const was = shown.get(menu.node.id);
    const links = menu.node.props.links;
    if (was && Array.isArray(links)) refuseTopLevelGrowth(menu.schema, was, links, `${state.components[menu.node.definitionId]?.name ?? 'Header'} → ${menu.schema.label}`);
  }
  return result;
}

/**
 * List each page's subpages, at any depth, straight after it (#2716): an order that splits a section shows its pages
 * listed apart in Pages and breaks folding them. Siblings keep their order, so a page named to follow one in another
 * section, a reorder that lists subpages apart, or an address change that gives pages a new parent leaves each section
 * whole. Pages are read without copying them.
 */
function keepSectionsTogether(state: ProjectState) {
  const pages = state.pages;
  const order = parentFirstOrder(state.site.pageOrder, (id) => (Object.hasOwn(pages, id) ? peek(pages, id)?.route : undefined));
  if (order) state.site.pageOrder = order;
}

/**
 * Which links of each header menu (by its placement's ID) are marked to show under another, for each whose top level
 * has a limit.
 */
function headerTopLevelMarks(state: ProjectState): Map<string, Array<{ sub: boolean }>> {
  const out = new Map<string, Array<{ sub: boolean }>>();
  for (const menu of shellMenus(state, 'header')) {
    if (menu.schema.maxTopLevel === undefined) continue;
    const links = menu.node.props.links ?? menu.schema.default;
    if (Array.isArray(links)) out.set(menu.node.id, links.map((it) => ({ sub: isSubItem(it) })));
  }
  return out;
}

function applyOne(state: ProjectState, op: EditOperation, ctx: ApplyContext): OpResult {
  switch (op.type) {
    case 'page.create':
      return pageCreate(state, op);
    case 'page.update':
      return pageUpdate(state, op, ctx);
    case 'page.duplicate':
      return pageDuplicate(state, op);
    case 'page.reorder': {
      const ids = op.pageIds;
      // Read without copying every page: the engine then lists each page's subpages straight after it (#2716).
      if (ids.length !== state.site.pageOrder.length || !ids.every((id) => Object.hasOwn(state.pages, id)) || new Set(ids).size !== ids.length)
        fail('page.reorder must list every existing page exactly once.');
      state.site.pageOrder = [...ids];
      return {};
    }
    case 'page.remove':
      return pageRemove(state, op);
    case 'page.setHeaderMenu': {
      const page = own(state.pages, op.pageId) ?? fail(`Page "${op.pageId}" does not exist.`);
      const now = pageHeaderMenu(state, page);
      if (op.inMenu) {
        if (now.linked) fail(`"${page.title}" is already in the header menu.`);
        if (now.blocked) fail(now.blocked);
        if (!addToHeaderNavigation(state, page)) fail(`The header menu cannot take a link to "${page.title}".`);
      } else {
        if (!now.linked) fail(`"${page.title}" is not in the header menu.`);
        if (now.removeBlocked) fail(now.removeBlocked);
        if (!dropPageHeaderLinks(state, page).length) fail(`The header menu cannot lose its link to "${page.title}".`);
      }
      return { pageId: page.id, inHeaderMenu: op.inMenu };
    }
    case 'page.setHome':
      return pageSetHome(state, op.pageId, op.keepOldAddress !== false, ctx.addressesAtStart);
    case 'node.insert':
      return nodeInsert(state, op);
    case 'node.remove': {
      const tree = editableTree(state, op.owner);
      const settled = settledRoot(tree);
      if (op.owner.kind === 'component' && settled && tree.rootIds[0] === op.nodeId) fail(ROOT_IS_COMPONENT('removed'));
      const removed = new Set(subtreeIds(tree, op.nodeId));
      removeNode(tree, op.nodeId);
      if (op.owner.kind === 'component' && !settled) followRoot(state.components[op.owner.id]);
      if (op.owner.kind === 'component') dropRemovedFromDesign(state, state.components[op.owner.id], removed);
      return {};
    }
    case 'node.removeKeepContent':
      return nodeRemoveKeepContent(state, op);
    case 'node.move':
      return nodeMove(state, op);
    case 'node.wrap':
      return nodeWrap(state, op);
    case 'node.unwrap':
      return nodeUnwrap(state, op);
    case 'node.duplicate':
      return nodeDuplicate(state, op);
    case 'node.copy':
      return nodeCopy(state, op);
    case 'node.paste':
      return nodePaste(state, op, ctx.clipboards?.find((c) => c.id === op.clipboardId));
    case 'node.rename': {
      const n = getNode(editableTree(state, op.owner), op.nodeId);
      if (op.name.trim()) n.name = op.name.trim();
      else delete n.name;
      return {};
    }
    case 'node.setLocked': {
      if (!lockableOwner(op.owner)) fail('Only sections and elements of a page or the shared header or footer can be locked.');
      const n = getNode(getTree(state, op.owner), op.nodeId);
      if (op.locked) n.locked = true;
      else delete n.locked;
      return {};
    }
    case 'node.setStyle':
      return nodeSetStyle(state, op);
    case 'node.resetStyles':
      return nodeResetStyles(state, op);
    case 'node.setHoverPreset':
      return nodeSetHoverPreset(state, op);
    case 'node.setContent':
      return nodeSetContent(state, op);
    case 'node.setBinding':
      return nodeSetBinding(state, op);
    case 'node.setStateAction':
      return nodeSetStateAction(state, op);
    case 'instance.setProp':
      return keepingFormKeys(state, op, () => instanceSetProp(state, op, ctx));
    case 'instance.resetProp':
      return instanceResetProp(state, op);
    case 'instance.setListSource':
      return instanceSetListSource(state, editableTree(state, op.owner), op);
    case 'instance.setChoiceSource':
      return instanceSetChoiceSource(state, editableTree(state, op.owner), op);
    case 'node.setRepeatSource':
      return nodeSetRepeatSource(state, editableTree(state, op.owner), op);
    case 'instance.listInsert':
      return keepingFormKeys(state, op, () => listInsert(state, op));
    case 'instance.listRemove':
      return keepingFormKeys(state, op, () => {
        const { node, schema } = listTarget(state, op.owner, op.nodeId, op.prop);
        const list = (node.props[op.prop] as ListItem[]) ?? [];
        const at = placedItemIndex(list, op.owner, node.id, op.itemId);
        if (at < 0) fail(`Item "${op.itemId}" not found in ${schema.label}.`);
        if (schema.min !== undefined && list.length <= schema.min) fail(`${schema.label} needs at least ${schema.min} items.`);
        node.props[op.prop] = requireValue(schema, list.filter((_, i) => i !== at), `${state.components[node.definitionId]?.name ?? 'The component'} → ${schema.label}`);
        return {};
      });
    case 'instance.listMove':
      return keepingFormKeys(state, op, () => {
        const { node, schema } = listTarget(state, op.owner, op.nodeId, op.prop);
        // A link moved by hand in a menu that follows the pages would be put back by the next edit: it is refused.
        if (followsPageOrder(state) && op.owner.kind === 'shell' && op.owner.id === 'header' && op.prop === 'links' && shellMenus(state, 'header').some((m) => m.node.id === node.id))
          fail('The header menu follows the page order, so its links move with the pages. Set the header menu order to "own" (site.update headerMenuOrder) to move its links by hand.');
        const list = [...((node.props[op.prop] as ListItem[]) ?? [])];
        const from = placedItemIndex(list, op.owner, node.id, op.itemId);
        if (from < 0) fail(`Item "${op.itemId}" not found in ${schema.label}.`);
        const before = [...list];
        const [it] = list.splice(from, 1);
        list.splice(Math.min(op.index, list.length), 0, it);
        // A link moved to the top of the menu shows at its top level, whatever it is marked.
        refuseTopLevelGrowth(schema, before, list, `${state.components[node.definitionId]?.name ?? 'The component'} → ${schema.label}`);
        node.props[op.prop] = list;
        return {};
      });
    case 'instance.editTable':
      return tableEdit(state, op);
    case 'instance.setVariant': {
      const { node, def } = instanceTarget(state, op.owner, op.nodeId);
      const found = variantOption(def, op.variant, op.axis);
      // A choice the design passes down from the enclosing component's property is not replaced by a fixed one.
      const chosen = node.variants && Object.hasOwn(node.variants, found.axis) ? node.variants[found.axis] : undefined;
      refuseBound(state, op.owner, chosen, def.variantAxes?.[found.axis]?.label ?? found.axis);
      node.variants = { ...node.variants, [found.axis]: found.id };
      return {};
    }
    case 'instance.swapComponent':
      return instanceSwap(state, op);
    case 'token.set':
      return op.scheme === 'dark' ? tokenSetDark(state, op) : tokenSet(state, op);
    case 'token.setColorScheme':
      return tokenSetColorScheme(state, op);
    case 'token.setMotion':
      return tokenSetMotion(state, op);
    case 'token.resetAll':
      return tokenResetAll(state);
    case 'token.create':
      return tokenCreate(state, op);
    case 'token.rename': {
      const t = customToken(state, op.tokenId);
      t.label = op.label.trim();
      if (op.description !== undefined) {
        if (op.description.trim()) t.description = op.description.trim();
        else delete t.description;
      }
      return {};
    }
    case 'token.remove':
      return tokenRemove(state, op);
    case 'token.replace':
      return tokenReplace(state, op.tokenId, op.withTokenId);
    case 'site.update':
      return siteUpdate(state, op);
    case 'redirect.add':
      return redirectAdd(state, op);
    case 'redirect.update':
      return redirectUpdate(state, op, ctx.entryAddressesAtStart);
    case 'redirect.remove':
      return redirectRemove(state, op.from, ctx.entryAddressesAtStart);
    case 'shell.localize':
      return shellLocalize(state, op);
    case 'shell.unlocalize':
      return shellUnlocalize(state, op);
    case 'brief.update':
      return briefUpdate(state, op);
    case 'handover.update':
      return handoverUpdate(state, op);
    case 'task.add':
    case 'task.update':
    case 'task.setDone':
    case 'task.move':
    case 'task.remove':
    case 'task.clearCompleted':
      return taskOp(state, op);
    case 'storefront.customize':
      return storefrontCustomize(state, op);
    case 'component.create':
      return componentCreate(state, op);
    case 'component.upsert':
      return componentUpsert(state, op, { setStyle: (st, o) => void nodeSetStyle(st, o), dependsOn: (st, defId, targetId) => dependsOn(st, defId, targetId), placesClass: (d) => mayPlaceClass(d) });
    case 'component.createFromNode':
      return createFromNode(state, op);
    case 'component.makeUnique':
      return makeUnique(state, op);
    case 'component.detachInstance':
      return detachInstance(state, op, (tree, id) => copySubtree(tree, tree, id, state));
    case 'component.duplicate': {
      // A theme component the project hasn't placed yet is installed with its copy, so both are one step to undo.
      const def = installedDefinition(state, op.definitionId) ?? fail(`Component "${op.definitionId}" does not exist.`);
      const copy = copyDefinition(state, def, op.name);
      return { definitionId: copy.id };
    }
    case 'component.rename': {
      const def = projectDef(state, op.definitionId);
      def.name = op.name;
      if (op.description !== undefined) def.description = op.description;
      return {};
    }
    case 'component.setInsertAs': {
      const def = projectDef(state, op.definitionId);
      if (op.insertAs === null) delete def.insertAs;
      else def.insertAs = op.insertAs;
      return {};
    }
    case 'component.fork': {
      if (op.placements) return forkPlacements(state, op);
      // How many placements the copy took, of how many the original had, as the fork found them.
      const of = instancesOf(state, op.definitionId).length;
      const id = ensureProjectOwned(state, op.definitionId);
      return id === op.definitionId ? { definitionId: id } : { definitionId: id, moved: instancesOf(state, id).length, of };
    }
    case 'component.convertToCode':
      return convertToCode(state, op);
    case 'component.createCode':
      return createCode(state, op, ctx);
    case 'component.updateSource': {
      const def = projectDef(state, op.definitionId);
      if (def.kind !== 'code') fail(`"${def.name}" is a managed component. Convert a copy to code before editing source.`);
      if (op.expectedHash && op.expectedHash !== sourceHash(def.source ?? '')) throw new EngineError('CONFLICT', 'The source changed since it was read. Read it again before patching.');
      if (op.renames?.length && !op.properties) fail('renames needs the whole new schema in properties.');
      // A whole schema edited from an older one (undo or an outside edit landed meanwhile) would silently replace the newer.
      if (op.expectedPropertiesHash !== undefined && op.expectedPropertiesHash !== propertiesHash(def.properties))
        throw new EngineError('CONFLICT', `The properties of "${def.name}" changed since they were opened. Review them again before saving.`);
      if (op.properties) replaceProperties(state, def, op.properties, op.renames);
      def.source = op.source;
      const names = ctx.codeNames?.(op.source);
      if (names && def.owner === 'project') declareCodeNames(def, names);
      return { hash: sourceHash(op.source) };
    }
    case 'component.remove':
      return componentRemove(state, op);
    case 'component.import': {
      const input = ctx.componentImport;
      if (!input || input.id !== op.importId) fail('That component package is no longer open. Import it again.');
      // A site style may name a font the package's own project has, whose file stays there (#1418): it lands as it is.
      const r = importComponentPackage(state, input, { setToken: (st, tokenId, value) => void tokenSet(st, { type: 'token.set', tokenId, value }, input.pkg.fonts) });
      const place = input.place;
      if (!place) return r;
      // Placed in the same change (a saved component inserted from the personal library): where Insert would put it,
      // an element going onto a page in a new section of its own, as Insert's own tiles do (insertOps).
      const definitionId = r.definitionId as string;
      const at = { owner: place.owner, parentId: place.parentId, slot: place.slot, index: place.index };
      if (place.role === 'element' && place.owner.kind === 'page' && !place.parentId) {
        const section = nodeInsert(state, { type: 'node.insert', owner: place.owner, parentId: null, index: place.index, componentId: 'layout.section' });
        nodeInsert(state, { type: 'node.insert', newNodeId: place.nodeId, owner: place.owner, parentId: section.nodeId as string, slot: 'content', definitionId });
      } else nodeInsert(state, { type: 'node.insert', newNodeId: place.nodeId, ...at, definitionId });
      return { ...r, nodeId: place.nodeId };
    }
    case 'component.setPropSchema':
      return setPropSchema(state, op);
    case 'component.removePropSchema':
      return removePropSchema(state, op);
    case 'component.orderProperties':
      return orderProperties(state, op);
    case 'component.setPropDefault':
      return setPropDefault(state, op);
    case 'component.setPart':
      return setPart(state, op);
    case 'component.removePart':
      return removePart(state, op);
    case 'component.setVariant':
      return setVariant(state, op);
    case 'component.removeVariant':
      return removeVariant(state, op);
    case 'component.setSlot':
      return setSlot(state, op);
    case 'component.removeSlot':
      return removeSlot(state, op);
    case 'component.containerToSlot':
      return containerToSlot(state, op, (tree, id) => copySubtree(tree, tree, id, state));
    case 'component.setState':
      return setState(state, op);
    case 'component.removeState':
      return removeState(state, op);
    case 'theme.apply':
      return themeApply(state, op.themeId, ctx);
    case 'theme.applyVariation': {
      const pack = getTheme(state.site.themeId);
      applyVariation(state, pack, op.variationId);
      return {};
    }
    case 'pattern.insert':
      return patternInsert(state, op);
    case 'theme.refresh':
      return themeRefresh(state, op);
    case 'asset.add': {
      if (state.assets.assets[op.asset.id]) fail(`Asset "${op.asset.id}" already exists.`);
      // A document, a video or a recording is a file of its own formats, its name and MIME type agreeing; nothing else may be one.
      const a = op.asset;
      const fits =
        a.kind === 'document'
          ? isDocumentFile(a.file, a.mime) && a.duration === undefined
          : a.kind === 'video'
            ? isVideoFile(a.file, a.mime) && !a.width && !a.height && !a.variants?.length && a.duration === undefined
            : a.kind === 'audio'
              ? isAudioFile(a.file, a.mime) && a.width === undefined && a.height === undefined && !a.variants?.length && !a.font
              : !isDocumentMime(a.mime) && !documentFormat(a.file) && !isVideoMime(a.mime) && !videoFormat(a.file) && !isAudioMime(a.mime) && !audioFormat(a.file) && a.duration === undefined;
      if (!fits) fail(`"${a.name}" is not ${a.kind === 'document' ? 'a document the library takes' : a.kind === 'video' ? 'an MP4 or WebM video' : a.kind === 'audio' ? 'an MP3, M4A, Ogg, Opus or WAV recording' : `an ${a.kind}`}.`);
      // Only a picture's copies are made after it lands, and never beside copies it already has.
      if (op.asset.copiesPending && (op.asset.kind !== 'image' || op.asset.variants?.length)) fail(`"${op.asset.name}" has no copies to wait for.`);
      if (op.asset.fontSource && op.asset.kind !== 'font') fail(`"${op.asset.name}" is not a font.`);
      state.assets.assets[op.asset.id] = clone(op.asset);
      return { assetId: op.asset.id };
    }
    case 'asset.update': {
      const a = own(state.assets.assets, op.assetId) ?? fail(`Asset "${op.assetId}" does not exist.`);
      if (op.name !== undefined) a.name = op.name;
      if (op.description !== undefined) a.description = op.description;
      if (op.altSuggestion !== undefined) a.altSuggestion = op.altSuggestion;
      if (op.fontSource !== undefined) {
        if (a.kind !== 'font') fail(`"${a.name}" is not a font.`);
        a.fontSource = clone(op.fontSource);
      }
      if (op.font !== undefined) {
        if (a.kind !== 'font') fail(`"${a.name}" is not a font.`);
        const from = a.font?.family;
        // The kind of face is the file's own: an update that does not say keeps it (#1490).
        const category = op.font.category ?? a.font?.category;
        a.font = { family: op.font.family, weight: op.font.weight, style: op.font.style, ...(category ? { category } : {}) };
        // Once no file provides the old family name, styles that named it follow the rename.
        if (from && from !== op.font.family && !projectFontFamilies(state).some((f) => f.family.toLowerCase() === from.toLowerCase())) renameFontFamily(state, from, op.font.family);
      }
      return {};
    }
    case 'collection.create': {
      const made = collectionCreate(state, op);
      return op.addToNavigation ? { ...made, ...addIndexToMenus(state, op.collectionId) } : made;
    }
    case 'collection.update': {
      const before = own(state.collections, op.collectionId)?.settings.name;
      const made = collectionUpdate(state, op, ctx.entryAddressesAtStart, ctx.archivesAtStart);
      const after = state.collections[op.collectionId].settings.name;
      if (before !== undefined && after !== before) relabelIndexLinks(state, op.collectionId, indexNavLabel(op.collectionId, before), indexNavLabel(op.collectionId, after));
      return made;
    }
    case 'collection.remove': {
      const result = collectionRemove(state, op, ctx.entryAddressesAtStart, ctx.archivesAtStart);
      // A collection made later with the same ID is another collection: the not-found page's link to this one goes.
      dropNotFoundLinks(state, 'collection', op.collectionId);
      return result;
    }
    case 'collection.createTerm':
      return termCreate(state, op);
    case 'collection.renameTerm':
      return termRename(state, op);
    case 'collection.removeTerm':
      return termRemove(state, op);
    case 'entry.create':
      return entryCreate(state, op, ctx.sourceSync);
    case 'entry.update':
      return entryUpdate(state, op, ctx.entryAddressesAtStart, ctx.sourceSync);
    case 'entry.reorder':
      return entryReorder(state, op, ctx.sourceSync);
    case 'entry.remove':
      return entryRemove(state, op, ctx.entryAddressesAtStart, ctx.sourceSync);
    case 'source.upsert':
      return sourceUpsert(state, op);
    case 'source.remove':
      return sourceRemove(state, op);
    case 'shopify.connect': {
      // Checked whole, in words that never repeat what it holds: a private token pasted into it never lands.
      const problem = shopifyConnectionProblem(op.connection);
      if (problem) fail(`The Shopify connection cannot be saved: ${problem}`);
      const c = op.connection as unknown as ShopifyConnection;
      state.site.shopify = { connectionId: c.connectionId, provider: c.provider, mode: c.mode, shopDomain: c.shopDomain, apiVersion: c.apiVersion, ...(c.publicToken !== undefined ? { publicToken: c.publicToken } : {}), ...(c.market !== undefined ? { market: { country: c.market.country, language: c.market.language } } : {}) };
      return {};
    }
    case 'shopify.disconnect':
      delete state.site.shopify;
      return {};
    case 'shopify.remapBinding':
      remapShopifyBinding(state, op.place as ValuePlace, op.from as ShopifyBinding, op.to as ShopifyBinding);
      return {};
    case 'asset.remove': {
      const removing = own(state.assets.assets, op.assetId);
      if (!removing) fail(`Asset "${op.assetId}" does not exist.`);
      if (removing!.kind === 'font' && isValidFontAsset(removing!)) {
        removeUsedFontFace(state, op.assetId, removing!, op.fontUses);
        delete state.assets.assets[op.assetId];
        if (ctx.assetUses) ctx.assetUses.counts = undefined;
        return {};
      }
      const uses = batchAssetUsages(state, ctx)[op.assetId] ?? 0;
      const times = `${uses} time${uses === 1 ? '' : 's'}`;
      if (uses && removing!.kind === 'document') fail(`This document is linked ${times}. Point those links somewhere else first, or give the document a new file instead.`);
      if (uses && removing!.kind === 'video') fail(`This video is used ${times}. Choose another video for those places first, or give the video a new file instead.`);
      if (uses && removing!.kind === 'audio') fail(`This recording is used ${times}. Choose another recording for those players first, or give the recording a new file instead.`);
      if (uses) fail(`This ${removing!.kind === 'font' ? 'font' : 'image'} is used ${times}. Replace or remove those uses first.`);
      delete state.assets.assets[op.assetId];
      // Fonts are counted by family, from the records themselves: count again once one has gone.
      if (removing!.kind === 'font' && ctx.assetUses) ctx.assetUses.counts = undefined;
      return {};
    }
    case 'asset.replace': {
      if (!own(state.assets.assets, op.assetId) || !own(state.assets.assets, op.withAssetId)) fail('Both assets must exist.');
      const kind = state.assets.assets[op.assetId].kind;
      if (kind === 'document') {
        if (state.assets.assets[op.withAssetId].kind !== 'document') fail('Only a document can replace a document.');
        if (op.uses) fail('A document is replaced in every place it is linked from.');
        // Every link to the document goes to the other one instead.
        walkValues(state, (v) => {
          if (isDocumentLink(v) && v.target === op.assetId) v.target = op.withAssetId;
        });
        return {};
      }
      if (kind === 'video') {
        if (state.assets.assets[op.withAssetId].kind !== 'video') fail('Only a video can replace a video.');
        if (op.uses) fail('A video is replaced in every place it plays.');
        // Every place that plays the video plays the other one instead.
        walkValues(state, (v) => {
          if (videoAssetId(v) === op.assetId) (v as { assetId: string }).assetId = op.withAssetId;
        });
        return {};
      }
      if (kind === 'audio') {
        if (state.assets.assets[op.withAssetId].kind !== 'audio') fail('Only a recording can replace a recording.');
        if (op.uses) fail('A recording is replaced in every player that plays it.');
        // Every player of the recording plays the other one instead: only an audio value, { assetId } alone, names one.
        walkValues(state, (v) => {
          if (audioAssetId(v) === op.assetId) (v as { assetId: string }).assetId = op.withAssetId;
        });
        return {};
      }
      if (kind !== 'image' || state.assets.assets[op.withAssetId].kind !== 'image') fail('Only an image can replace an image.');
      // Every use, or only the ones chosen: all of those must still show the image, or nothing is replaced.
      let uses = imageUses(state, op.assetId);
      if (op.uses) {
        const chosen = chosenUses(uses, op.uses);
        if ('error' in chosen) fail(`${chosen.error} Nothing was replaced: choose the places again.`);
        uses = chosen.uses;
      }
      // An icon is drawn from an SVG (#2112): a picture that is none can't take its place there, so nothing is replaced.
      const icons = uses.filter((u) => u.icon).length;
      if (icons && !isSvgIconAsset(state.assets.assets[op.withAssetId]))
        fail(`"${state.assets.assets[op.assetId].name}" is used as an icon ${icons === 1 ? 'once' : `${icons} times`}, and "${state.assets.assets[op.withAssetId].name}" is not an SVG, so it can't be an icon. Replace it with an SVG, or choose only the places that show it as a picture.`);
      if (op.assetId === op.withAssetId) return { altReview: [] };
      // A use that still has the old image's suggested description takes the new one's; a decorative use stays as it
      // is; a description of the use's own is kept, for the author to check against the new picture. A copy of the
      // same picture (`keepAlt`) leaves every description as it is.
      const was = state.assets.assets[op.assetId].altSuggestion?.trim() ?? '';
      const now = state.assets.assets[op.withAssetId].altSuggestion?.trim() ?? '';
      const altReview: AltReview[] = [];
      for (const u of uses) {
        const t = u.target;
        // An icon names its SVG and describes nothing of it: only the name changes.
        if (u.icon) {
          (u.icon.in as Record<string | number, unknown>)[u.icon.key] = assetIconValue(op.withAssetId);
          continue;
        }
        // A picture behind an element's content describes nothing: only the image changes, never a description, and
        // its size, focus and scrim stay as they are.
        if (u.background && u.value) {
          // A value of its own at that rule: another rule holding the same object (a copy made by detaching) keeps its picture.
          const next = { ...(u.value as unknown as Record<string, unknown>), assetId: op.withAssetId };
          if (u.holder) u.holder.backgroundImage = next;
          else u.value.assetId = op.withAssetId;
          continue;
        }
        if (!u.value) {
          if (t?.kind === 'pageSharing') state.pages[t.pageId].seo.socialImage = op.withAssetId;
          else if (t?.kind === 'site') {
            if (t.field === 'logo') state.site.identity = { ...state.site.identity, logo: op.withAssetId };
            else state.site[t.field] = op.withAssetId;
          }
          continue;
        }
        const v = u.value;
        v.assetId = op.withAssetId;
        if (op.keepAlt || v.decorative) continue;
        const alt = typeof v.alt === 'string' ? v.alt.trim() : '';
        if (alt === was) v.alt = now;
        // A use left with no description at all is listed too, however it came to have none.
        if (!(alt === was ? now : alt)) altReview.push({ ...u.place, reason: 'missing', alt: typeof v.alt === 'string' ? v.alt : '' });
        else if (alt !== was && alt !== now) altReview.push({ ...u.place, reason: 'custom', alt: v.alt });
      }
      // Collections' uses have no place a replacement can name yet, so they change only with every other use: each
      // entry's featured image and the pictures in its text, their picture fields' defaults, each entry's value and
      // each photo of its galleries.
      // A description that was the old image's suggestion follows the new one, as above. A picture in a post's text is
      // listed for the author to check as a page's is (#1862), and so are an entry's featured image and the pictures of
      // its picture fields, galleries and lists (#3115); a field's default, in no one entry, is not.
      if (!op.uses) {
        // An entry's description of its featured image is always its own words, never a copy of a suggestion, so it
        // is kept for the author to check, as a picture field's own is; without one, the new image's suggestion shows,
        // and with no suggestion either it has none (#3115).
        for (const { entry: e, place } of entryFeaturedImages(state, op.assetId)) {
          e.featuredImage = op.withAssetId;
          if (op.keepAlt || e.featuredImageDecorative === true) continue;
          // Kept on one line, as the entry stores it: compared that way.
          const left = typeof e.featuredImageAlt === 'string' ? e.featuredImageAlt : '';
          if (!left.trim()) {
            if (!now) altReview.push({ ...place, reason: 'missing', alt: left });
          } else if (oneLine(left) !== oneLine(now)) altReview.push({ ...place, reason: 'custom', alt: left });
        }
        for (const e of collectionEntries(state)) if (entrySharingImage(e) === op.assetId) e.seo!.socialImage = op.withAssetId;
        // A picture field's value left with no words of its own shows the new image's suggestion, as the featured image
        // does: listed as having none only when there is none to show (#3115).
        for (const { value: v, place } of collectionImageValues(state, op.assetId)) {
          v.assetId = op.withAssetId;
          if (op.keepAlt || v.decorative) continue;
          const alt = typeof v.alt === 'string' ? v.alt.trim() : '';
          if (alt === was) v.alt = now;
          if (!place) continue;
          const left = typeof v.alt === 'string' ? v.alt : '';
          if (!left.trim()) {
            if (!now) altReview.push({ ...place, reason: 'missing', alt: left });
          } else if (alt !== was && alt !== now) altReview.push({ ...place, reason: 'custom', alt: left });
        }
        // A picture in an article keeps its description on one line, as it stores it: compared and written that way.
        const line = oneLine;
        for (const { value: v, place } of entryBodyImages(state, op.assetId)) {
          v.assetId = op.withAssetId;
          if (op.keepAlt || v.decorative) continue;
          const alt = line(typeof v.alt === 'string' ? v.alt : '');
          if (alt === line(was)) v.alt = line(now);
          const left = typeof v.alt === 'string' ? v.alt : '';
          if (!line(left)) altReview.push({ ...place, reason: 'missing', alt: left });
          else if (alt !== line(was) && alt !== line(now)) altReview.push({ ...place, reason: 'custom', alt: left });
        }
      }
      return { altReview };
    }
    case 'asset.relink': {
      const a = own(state.assets.assets, op.assetId) ?? fail(`Asset "${op.assetId}" does not exist.`);
      if (a.kind === 'document') {
        // A document's new file is any document the library takes; it has no picture details.
        if (!isDocumentFile(op.file, op.mime) || op.width !== undefined || op.height !== undefined || op.variants?.length || op.duration !== undefined) fail(`The new file for "${a.name}" is not a document the library takes.`);
      } else if (a.kind === 'video') {
        // A video's new file is any video the library takes, MP4 or WebM; it has no picture details.
        if (!isVideoFile(op.file, op.mime) || op.width !== undefined || op.height !== undefined || op.variants?.length || op.duration !== undefined) fail(`The new file for "${a.name}" is not an MP4 or WebM video.`);
      } else if (a.kind === 'audio') {
        // A recording's new file is any recording the library takes; it has no picture details.
        if (!isAudioFile(op.file, op.mime) || op.width !== undefined || op.height !== undefined || op.variants?.length) fail(`The new file for "${a.name}" is not an MP3, M4A, Ogg, Opus or WAV recording.`);
      } else if (op.duration !== undefined) fail(`"${a.name}" is not a recording.`);
      else if (a.kind !== 'image' || !op.mime.startsWith('image/') || documentFormat(op.file) || videoFormat(op.file) || audioFormat(op.file)) fail(`"${a.name}" is not an image.`);
      // An SVG shown as an icon (#2112) keeps being one: its new file must be an SVG too.
      if (a.kind === 'image' && !isSvgIconAsset({ kind: 'image', mime: op.mime, file: op.file })) {
        const icons = imageUses(state, op.assetId).filter((u) => u.icon).length;
        if (icons) fail(`"${a.name}" is used as an icon ${icons === 1 ? 'once' : `${icons} times`}, and only an SVG can be an icon. Choose an SVG file for it, or replace those icons first.`);
      }
      // A name still the one the old file gave follows the new file (#2261); one the author chose stays.
      const namedForFile = a.name === defaultAssetName(a);
      a.file = op.file;
      a.mime = op.mime;
      a.bytes = op.bytes;
      a.hash = op.hash;
      // Details the new file does not have are dropped, never left over from the old one: copies still being made of the
      // old file are no longer this image's, and a crop and turn (#1932) was made of another picture.
      for (const k of ['width', 'height', 'variants', 'copiesPending', 'originalName', 'edit', 'duration'] as const) delete a[k];
      if (op.width !== undefined) a.width = op.width;
      if (op.height !== undefined) a.height = op.height;
      if (op.variants?.length) a.variants = clone(op.variants);
      if (op.originalName) a.originalName = op.originalName;
      if (op.duration !== undefined) a.duration = op.duration;
      if (namedForFile) a.name = defaultAssetName(a);
      if (a.kind !== 'image') return {};
      // Another picture now shows wherever the image is used, so its suggested alt text, written for the old one, goes.
      // Every description a use carries over is listed for the author to check against the new picture (one with none
      // too), as a replacement lists them; a decorative use and a background describe nothing. The uses in collection
      // entries are listed too, but a picture field's default, in no one entry.
      delete a.altSuggestion;
      const altReview: AltReview[] = [];
      for (const u of imageUses(state, op.assetId)) {
        const v = u.value;
        if (!u.place || !v || u.background || v.decorative) continue;
        const alt = typeof v.alt === 'string' ? v.alt : '';
        altReview.push({ ...u.place, reason: alt.trim() ? 'custom' : 'missing', alt });
      }
      // An entry's featured image and its picture fields' values (#3115): words of their own are carried over, and one
      // with none has none to show now, the suggestion having gone.
      for (const { entry: e, place } of entryFeaturedImages(state, op.assetId)) {
        if (e.featuredImageDecorative === true) continue;
        const alt = typeof e.featuredImageAlt === 'string' ? e.featuredImageAlt : '';
        altReview.push({ ...place, reason: alt.trim() ? 'custom' : 'missing', alt });
      }
      for (const { value: v, place } of collectionImageValues(state, op.assetId)) {
        if (!place || v.decorative) continue;
        const alt = typeof v.alt === 'string' ? v.alt : '';
        altReview.push({ ...place, reason: alt.trim() ? 'custom' : 'missing', alt });
      }
      for (const { value: v, place } of entryBodyImages(state, op.assetId)) {
        if (v.decorative) continue;
        const alt = typeof v.alt === 'string' ? v.alt : '';
        altReview.push({ ...place, reason: alt.trim() ? 'custom' : 'missing', alt });
      }
      return { altReview };
    }
    case 'asset.edit':
      return editAsset(state, op);
  }
  fail(`Unsupported operation "${(op as { type: string }).type}".`);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function sourceHash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Returns the tree for an owner, forking theme-owned definitions before a shared edit. */
function editableTree(state: ProjectState, owner: OwnerRef): NodeTree {
  if (owner.kind === 'component') {
    const def = state.components[owner.id];
    if (def?.owner === 'theme') {
      throw new EngineError(
        'SCOPE_MISMATCH',
        `"${def.name}" is a theme component. Fork it first with component.fork, then edit the returned project definition.`
      );
    }
  }
  return getTree(state, owner);
}

function variantOption(def: ComponentDefinition, id: string, axis?: string) {
  const found = findVariant(def, id, axis);
  if ('error' in found) fail(found.error);
  return found;
}

function projectDef(state: ProjectState, id: string): ComponentDefinition {
  const def = own(state.components, id) ?? fail(`Component "${id}" does not exist.`);
  if (def.owner !== 'project') fail(`"${def.name}" belongs to the theme. Use component.fork or component.duplicate first.`);
  return def;
}

function instanceTarget(state: ProjectState, owner: OwnerRef, nodeId: string): { node: InstanceNode; def: ComponentDefinition; tree: NodeTree } {
  const tree = editableTree(state, owner);
  const node = getNode(tree, nodeId);
  if (node.kind !== 'instance') fail(`Node "${nodeId}" is not a component instance.`);
  const def = state.components[node.definitionId] ?? fail(`Missing definition "${node.definitionId}".`);
  return { node, def, tree };
}

/** A computed list's items are a collection's entries: they change with those entries, never one at a time here. */
function refuseFeed(schema: PropSchema) {
  if (schema.type !== 'list' || !schema.feed) return;
  fail(`${schema.label} shows a collection’s published entries (in collection order when set, otherwise newest first) and changes with them. Edit a post in Posts, or choose which posts show with the section’s Collection, Category, Tag and Number of entries.`);
}

/**
 * A nested component's property that its design fills in, from the enclosing component's own property or from each
 * item of a list the design repeats, takes no value of its own: writing one would drop that link without a word.
 */
function refuseBound(state: ProjectState, owner: OwnerRef, value: unknown, label: string) {
  if (!isBinding(value)) return;
  if ('$item' in value) fail(`${label} is filled in from each item of the list the design repeats. Edit those items, or unbind it in the design first.`);
  if ('$entry' in value) fail(`${label} shows each entry's own ${value.$entry}. Edit it in the entry, or unbind it in the layout first.`);
  const parent = owner.kind === 'component' ? state.components[owner.id] : undefined;
  const from = parent && Object.hasOwn(parent.properties, value.$prop) ? parent.properties[value.$prop].label : value.$prop;
  fail(`${label} comes from the enclosing component's "${from}" property. Change it there, or unbind it in the design first.`);
}

function listTarget(state: ProjectState, owner: OwnerRef, nodeId: string, prop: string) {
  const { node, def } = instanceTarget(state, owner, nodeId);
  const schema = def.properties[prop];
  if (!schema) fail(`"${def.name}" has no property "${prop}".`);
  if (schema.type !== 'list') fail(`"${prop}" is not a list property.`);
  refuseFeed(schema);
  refuseBound(state, owner, node.props[prop], schema.label);
  if (!Array.isArray(node.props[prop])) node.props[prop] = clone(schema.default);
  return { node, def, schema };
}

function walkValues(state: ProjectState, fn: (v: unknown) => void) {
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      fn(v);
      Object.values(v).forEach(walk);
    }
  };
  for (const t of allTrees(state)) walk(t.tree.nodes);
  for (const d of Object.values(state.components)) walk(d.properties);
  // A design's variant options style its elements, a background image among them.
  for (const v of variantBackgrounds(state)) fn(v.value);
  for (const p of Object.values(state.pages)) walk(p.seo);
  for (const c of Object.values(state.collections ?? {})) for (const v of collectionAssetValues(c)) walk(v.value);
}

/**
 * A value of a collection that can hold a picture, a recording or a link to a document: a custom field's default (no `entry`), an
 * entry's value of a field, or an entry's text (no `field`).
 */
export type CollectionAssetValue = { value: unknown } & (
  | { entry?: undefined; name: string; field: CollectionFieldSchema }
  | { entry: EntryDoc; name: string; field: CollectionFieldSchema }
  | { entry: EntryDoc; name?: undefined; field?: undefined }
);

/**
 * Every such value of a collection: each picture, gallery, link, rich text, recording or list field's default (only those hold one),
 * then, entry by entry, its values of those fields and its text. What counts, replaces and lists uses all read it.
 * A list field's are its picture, link, rich text and recording cells (#2935): each such cell's default, then each
 * row's own value of it (listFieldCells), every one the stored value itself, so a replacement changes it. Its other
 * cells are plain values, whatever they are named.
 */
export function collectionAssetValues(c: Collection, entries: readonly EntryDoc[] = Object.values(c.entries)): CollectionAssetValue[] {
  const holding = Object.entries(c.settings.fields ?? {}).filter(([, f]) => f?.type === 'image' || f?.type === 'gallery' || f?.type === 'link' || f?.type === 'richtext' || f?.type === 'audio' || f?.type === 'list');
  const out: CollectionAssetValue[] = holding.map(([name, field]) => ({ name, field, value: field.type === 'list' ? listCellDefaults(field).map(([, cell]) => cell.default) : field.default }));
  for (const entry of entries) {
    for (const [name, field] of holding)
      if (Object.hasOwn(entry.values ?? {}, name)) out.push({ entry, name, field, value: field.type === 'list' ? listFieldCells(field, entry.values[name]).map((cell) => cell.value) : entry.values[name] });
    out.push({ entry, value: entry.body });
  }
  return out;
}

/** The assets a value uses (walkValues): each picture, and each document a link goes to, as often as it is used. */
function valueUses(root: unknown, out = new Map<string, number>()): Map<string, number> {
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      countUse(out, v);
      Object.values(v).forEach(walk);
    }
  };
  walk(root);
  return out;
}

/** The assets a tree uses: its values' (valueUses), and each library SVG an icon of it shows (#2112, see iconTokenPlaces). */
function treeUses(state: ProjectState, nodes: NodeTree['nodes']): Map<string, number> {
  const out = valueUses(nodes);
  for (const n of Object.values(nodes)) iconTokenPlaces(n, (id) => out.set(id, (out.get(id) ?? 0) + 1), state);
  return out;
}

function countUse(out: Map<string, number>, v: unknown) {
  const id = (v as { assetId?: unknown }).assetId;
  if (typeof id === 'string') out.set(id, (out.get(id) ?? 0) + 1);
  // A document is in use while a link goes to it.
  if (isDocumentLink(v)) out.set(v.target, (out.get(v.target) ?? 0) + 1);
}

/** The site's own pictures, each page's sharing image, then each entry's featured and sharing images. */
function pictureUses(state: ProjectState): Map<string, number> {
  const out = new Map<string, number>();
  const count = (id: string) => out.set(id, (out.get(id) ?? 0) + 1);
  for (const k of [state.site.favicon, state.site.socialImage, state.site.identity?.logo]) if (typeof k === 'string' && k) count(k);
  for (const p of Object.values(state.pages)) if (p.seo.socialImage) count(p.seo.socialImage);
  for (const e of collectionEntries(state)) {
    if (typeof e.featuredImage === 'string' && e.featuredImage) count(e.featuredImage);
    const sharing = entrySharingImage(e);
    if (sharing) count(sharing);
  }
  return out;
}

/** The assets the components' properties use, then the backgrounds of their designs' variant options. */
function componentUses(state: ProjectState): Map<string, number> {
  const out = new Map<string, number>();
  for (const d of Object.values(state.components)) {
    valueUses(d.properties, out);
    // Each library SVG a property starts with as an icon (#2112).
    definitionIconTokens(state, d, (id) => out.set(id, (out.get(id) ?? 0) + 1));
  }
  for (const v of variantBackgrounds(state)) countUse(out, v.value);
  return out;
}

/** The assets the collections' fields use: each picture, gallery, link or rich text field's default, and each entry's value and text. */
function collectionUses(state: ProjectState): Map<string, number> {
  const out = new Map<string, number>();
  for (const c of Object.values(state.collections ?? {})) for (const v of collectionAssetValues(c)) valueUses(v.value, out);
  return out;
}

/** Text as one line, its runs of spaces and line breaks single spaces, as an entry stores a picture's description. */
const oneLine = (t: string) => t.replace(/\s+/g, ' ').trim();

/** Every entry of every collection. */
const collectionEntries = (state: ProjectState) => Object.values(state.collections ?? {}).flatMap((c) => Object.values(c.entries));

/** The image an entry chose to be shared with, when it chose one. */
const entrySharingImage = (e: EntryDoc): string | undefined => {
  const id = e && typeof e === 'object' && e.seo && typeof e.seo === 'object' ? e.seo.socialImage : undefined;
  return typeof id === 'string' && id ? id : undefined;
};

/** The pictures in entries' text showing `assetId`, as the values a replacement changes, each with its place. */
function entryBodyImages(state: ProjectState, assetId: string): Array<{ value: { assetId: string | null; alt: string; decorative?: boolean }; place: EntryPlace }> {
  const out: Array<{ value: { assetId: string | null; alt: string; decorative?: boolean }; place: EntryPlace }> = [];
  for (const [collectionId, c] of Object.entries(state.collections ?? {}))
    for (const [entryId, e] of Object.entries(c.entries))
      (Array.isArray(e.body) ? e.body : []).forEach((b, i) => {
        if (b && typeof b === 'object' && b.type === 'image' && b.assetId === assetId) out.push({ value: b, place: { collectionId, entryId, path: ['body', i] } });
      });
  return out;
}

/**
 * The picture values of collections' image and gallery fields showing `assetId`: each picture field's default and each
 * entry's value, the picture of each photo of each entry's gallery, and each picture cell of a list field: its default,
 * and each row's own (#2935). An entry's own value comes with its place there (#3115); a default, which no one entry
 * holds, and a photo or row with no ID to find it by have none.
 */
function collectionImageValues(state: ProjectState, assetId: string): Array<{ value: ImageValue; place?: EntryPlace }> {
  const out: Array<{ value: ImageValue; place?: EntryPlace }> = [];
  const pick = (v: unknown, place?: EntryPlace) => {
    if (v && typeof v === 'object' && (v as ImageValue).assetId === assetId) out.push({ value: v as ImageValue, ...(place ? { place } : {}) });
  };
  for (const [collectionId, c] of Object.entries(state.collections ?? {}))
    for (const [name, f] of Object.entries(c.settings.fields ?? {})) {
      const at = (entryId: string, path: Array<string | number>): EntryPlace => ({ collectionId, entryId, path: ['values', name, ...path] });
      if (f?.type === 'gallery') {
        // The photo's own picture value, so its ID, place, caption and description stay as they are.
        for (const [entryId, e] of Object.entries(c.entries))
          if (Object.hasOwn(e.values ?? {}, name) && Array.isArray(e.values[name]))
            (e.values[name] as unknown[]).forEach((row, i, rows) => {
              // Found again by its ID, which finds the first photo holding it: only that one, with a valid ID, has a place.
              const id = (row as { id?: unknown } | null)?.id;
              const first = typeof id === 'string' && GALLERY_ITEM_ID.test(id) && rows.findIndex((r) => (r as { id?: unknown } | null)?.id === id) === i;
              pick((row as { image?: unknown } | null)?.image, first ? at(entryId, [id, 'image']) : undefined);
            });
        continue;
      }
      if (f?.type === 'list') {
        // The row's own picture value, so its row, the row's other cells and its description stay as they are.
        for (const [, cell] of listCellDefaults(f, ['image'])) pick(cell.default);
        for (const [entryId, e] of Object.entries(c.entries)) if (Object.hasOwn(e.values ?? {}, name)) for (const cell of listFieldCells(f, e.values[name], ['image'])) pick(cell.value, at(entryId, [cell.rowId, cell.key]));
        continue;
      }
      if (f?.type !== 'image') continue;
      pick(f.default);
      for (const [entryId, e] of Object.entries(c.entries)) if (Object.hasOwn(e.values ?? {}, name)) pick(e.values[name], at(entryId, []));
    }
  return out;
}

/** Each entry whose featured image is `assetId`, with its place in the alt text checks (see entryFeaturedPicture). */
function entryFeaturedImages(state: ProjectState, assetId: string): Array<{ entry: EntryDoc; place: EntryPlace }> {
  const out: Array<{ entry: EntryDoc; place: EntryPlace }> = [];
  for (const [collectionId, c] of Object.entries(state.collections ?? {}))
    for (const [entryId, e] of Object.entries(c.entries)) if (e && typeof e === 'object' && e.featuredImage === assetId) out.push({ entry: e, place: { collectionId, entryId, path: ['featuredImage'] } });
  return out;
}

/** A stored link to a library document (see LinkValue). */
export function isDocumentLink(v: unknown): v is LinkValue & { type: 'document' } {
  return !!v && typeof v === 'object' && (v as { type?: unknown }).type === 'document' && typeof (v as { target?: unknown }).target === 'string';
}

/**
 * A library image cropped and turned in Assets (#1932), or (`edit` null) shown again as it was. The picture shown is the
 * one the op names, already written. The picture it was made from is kept as the edit's source: the image's own file
 * at its first edit, and that same source at every edit after, so no edit is ever made of another's result. Going back
 * names that source again. Its uses, name, descriptions and alt text stay as they are: it is the same picture.
 */
function editAsset(state: ProjectState, op: Op<'asset.edit'>): Record<string, never> {
  const a = own(state.assets.assets, op.assetId) ?? fail(`Asset "${op.assetId}" does not exist.`);
  const name = a.name.trim() || 'This image';
  if (a.kind !== 'image') fail(`"${name}" is not an image.`);
  const source = editSourceOf(a);
  if (!isCopyMime(source.mime) || !(source.width > 0) || !(source.height > 0)) fail(`${name} can't be cropped or turned: only a JPEG, PNG, WebP or AVIF picture of a known size can.`);
  // The edited picture is written in its source's format, under a name that says so.
  if (op.mime !== source.mime || copyMime(op.file) !== source.mime) fail(`The edited picture of ${name} must keep the format of the one it was made from.`);
  let edit: AssetEdit | undefined;
  if (op.edit === null) {
    if (!a.edit) fail(`${name} has not been cropped or turned.`);
    if (op.file !== source.file || op.hash !== source.hash || op.bytes !== source.bytes || op.width !== source.width || op.height !== source.height) fail(`${name} can only go back to the picture it was made from.`);
  } else {
    const problem = editProblem(op.edit, source);
    if (problem) fail(problem);
    const settled = settleEdit(op.edit, source) ?? fail(`That leaves ${name} as it was: show it as it was instead.`);
    const shown = settled.crop ?? turnedSize(source, settled.rotate);
    if (op.width !== shown.width || op.height !== shown.height) fail(`The edited picture of ${name} is not the size its crop and turn make.`);
    edit = { ...settled, source: { ...source } };
  }
  // Each focal point set for the picture follows the part of it it was on (#2171).
  const before = a.edit;
  if (!sameEdit(before, edit)) {
    moveImageFocus(state, op.assetId, (p) => {
      const [x, y] = editedPoint(p.x / 100, p.y / 100, before, edit, source);
      return { x: x * 100, y: y * 100 };
    });
  }
  a.file = op.file;
  a.mime = op.mime;
  a.bytes = op.bytes;
  a.hash = op.hash;
  a.width = op.width;
  a.height = op.height;
  // The copies of the picture shown before are not this one's: its own are made once it lands.
  for (const k of ['variants', 'copiesPending', 'edit'] as const) delete a[k];
  if (op.copiesPending) a.copiesPending = true;
  if (edit) a.edit = edit;
  return {};
}

/** Whether a file is one of the document formats, its name and MIME type agreeing. */
const isDocumentFile = (file: string, mime: string) => isDocumentMime(mime) && documentFormat(file)?.mime === mime;

/** Whether a file is an MP4 or WebM video, its name and MIME type agreeing. */
const isVideoFile = (file: string, mime: string) => isVideoMime(mime) && videoFormat(file)?.mime === mime;
/** Whether a file is an MP3, M4A, Ogg, Opus or WAV recording, its name and MIME type agreeing. */
const isAudioFile = (file: string, mime: string) => isAudioMime(mime) && audioFormat(file)?.mime === mime;

/**
 * How many places use each library asset. With `parts` (a session's validation keeper), each document's own count is
 * kept between states, so an edit counts again only what it changed (#966); the totals, and the order assets are named
 * in, are the same either way.
 */
export function assetUsages(state: ProjectState, parts?: CheckParts): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (counts: ReadonlyMap<string, number>) => {
    for (const [id, n] of counts) out[id] = (Object.hasOwn(out, id) ? out[id] : 0) + n;
  };
  const shared = (key: string, compute: () => Map<string, number>) => (parts ? parts.shared(key, compute) : compute());
  // The uses walkValues finds, part by part in its order: each tree, the components, each page's sharing settings,
  // then the collections.
  for (const t of allTrees(state)) add(parts ? parts.tree(t, 'assetUses', () => treeUses(state, t.tree.nodes)) : treeUses(state, t.tree.nodes));
  add(shared('componentAssetUses', () => componentUses(state)));
  for (const [id, p] of Object.entries(state.pages)) add(parts ? parts.tree({ owner: { kind: 'page', id }, tree: p, label: p.title }, 'seoAssetUses', () => valueUses(p.seo)) : valueUses(p.seo));
  add(shared('collectionAssetUses', () => collectionUses(state)));
  add(shared('pictureAssetUses', () => pictureUses(state)));
  // An imported font is in use while a token or style names its family.
  for (const [id, n] of Object.entries(fontAssetUsages(state, themeFontTokens(state)))) out[id] = (out[id] ?? 0) + n;
  return out;
}

/**
 * Settle the uses of a font file's family before the file goes. Any file of a family the site uses changes how
 * some text is drawn (a lone italic left to draw upright text, a Cyrillic file whose letters fall back), so it only
 * goes with the author's choice for those uses, made after seeing what changes: keep the family on its other
 * files, fall back (the family leaves every style), or put another font in its place.
 */
function removeUsedFontFace(state: ProjectState, assetId: string, removing: AssetRecord, choice: Extract<EditOperation, { type: 'asset.remove' }>['fontUses']) {
  const family = removing.font!.family;
  const fontTokens = themeFontTokens(state);
  const uses = familyUses(state, family, fontTokens).length;
  if (!uses) return;
  const times = `${uses} time${uses === 1 ? '' : 's'}`;
  const others = Object.entries(state.assets.assets).some(([k, x]) => k !== assetId && sameFontFamily(x, removing));
  if (!choice)
    fail(
      `This font is used ${times}. ${others ? `Text drawn with this file of ${family} would be drawn with another of its files, or a fallback font. ` : ''}Replace or remove those uses first, or remove the file in Assets, which shows what changes.`
    );
  if (choice === 'keep') {
    if (!others) fail(`This font is used ${times}, and it is the last file of ${family}. Choose another font for its uses, or let them fall back.`);
    return;
  }
  if (choice === 'fallback') return dropFontFamily(state, family, null, fontTokens);
  const stack = choice!.replaceWith;
  if (!/^[\p{L}\p{N}_\s'",.-]+$/u.test(stack) || !isSafeCssValue(stack) || stack.split(',').some((part) => !part.trim())) fail('Font stacks may contain names, quotes, commas and hyphens only.');
  const font = resolveFontStack(state, stack);
  if ('error' in font) fail(font.error);
  if (stackLeadsWith(font.stack, family)) fail(`Choose a font other than ${family} to put in its place.`);
  // A font that lists this family as a backup (a theme's own copy of it) keeps the rest of its stack.
  const rest = withoutFamily(font.stack, family);
  if (!rest) fail(`Choose a font other than ${family} to put in its place.`);
  dropFontFamily(state, family, rest, fontTokens);
}

/** The theme's font tokens, which may be named other than font.*: a site's choice in one is a use of its family. */
const themeFontTokens = (state: ProjectState) => new Set(getTheme(state.site.themeId).tokens.filter((t) => t.group === 'font').map((t) => t.id));

/** assetUsages, kept for the rest of a run of removals when the batch holds the counts (ApplyContext.assetUses). */
function batchAssetUsages(state: ProjectState, ctx: ApplyContext): Record<string, number> {
  const held = ctx.assetUses;
  if (!held) return assetUsages(state);
  if (!held.counts || held.state !== state) Object.assign(held, { state, counts: assetUsages(state) });
  return held.counts!;
}

/** How many links from the rest of the site go to a page: the links deleting it would move to a replacement (page lists' cards for it go with it). */
export function pageLinkReferences(state: ProjectState, pageId: string): number {
  // A header menu that follows the pages lets go of its links to the page instead, as pageRemove does.
  const view = clone(state);
  if (pageId !== state.site.homePageId) dropOwnMenuLinks(view, pageId);
  else if (followsPageOrder(state)) dropHeaderLinks(view, pageId);
  return pageLinkUses(view, pageId).filter((u) => !u.card).length;
}

function routeTaken(state: ProjectState, route: string, exceptPageId?: string): boolean {
  return Object.values(state.pages).some((p) => p.id !== exceptPageId && p.route.toLowerCase() === route.toLowerCase());
}

/** Where the old address `route` is kept working, compared as case-insensitive filesystems do; -1 when it is not. */
function redirectIndex(state: ProjectState, route: string): number {
  const list: unknown = state.site.redirects;
  return Array.isArray(list) ? list.findIndex((r) => typeof r?.from === 'string' && r.from.toLowerCase() === route.toLowerCase()) : -1;
}

/**
 * Whether a route chosen automatically for `forPageId` (or a new page) would collide: with another page, or with
 * an old address kept working for another page or for an entry. A page may take back an old address of its own.
 */
function routeReserved(state: ProjectState, route: string, forPageId?: string): boolean {
  if (routeTaken(state, route, forPageId) || collectionRouteOwner(state, route)) return true;
  const i = redirectIndex(state, route);
  const kept = i >= 0 ? state.site.redirects![i] : keptPublishedAt(state, route);
  return !!kept && !(forPageId !== undefined && kept.pageId === forPageId);
}

/** The address an export delivered for a page that has left it, kept working at `route` (see shared/published). */
function keptPublishedAt(state: ProjectState, route: string): SiteRedirect | undefined {
  const key = route.toLowerCase();
  return keptPublishedAddresses(state).find((r) => r.from === key);
}

/**
 * Stop keeping `address` working for the page, or the entry's own page, an export delivered it for (or a page was live
 * at before it was imported, #3092), should it leave it (or have left it).
 */
function dropAddress(state: ProjectState, address: string, owner: AddressOwner | undefined = keptOwnerAt(state, address)) {
  const live = owner && ('pageId' in owner ? Object.hasOwn(state.pages, owner.pageId) : !!findEntry(state, owner.entryId));
  const dropped = withDroppedAddress(state, address, live ? owner : undefined);
  if (dropped) state.site.droppedAddresses = dropped;
}

/**
 * The route a page titled `title` gets automatically: its slug (made valid when it is a reserved name), with a
 * numbered suffix when it is taken, kept within the 60-character segment limit. The Pages panel previews new
 * pages' routes the same way.
 */
function autoRoute(state: ProjectState, title: string, fallback: string, forPageId?: string, folder = '/'): string {
  // Inside a collection's archive folders every address is kept for its archive pages: no number would free one.
  const archive = folder !== '/' ? archiveRouteOwner(state, `${folder}${slugify(title) || fallback}/`) : undefined;
  if (archive) fail(`Pages inside ${folder} would use addresses kept for ${archive.label}. Move the page there to another address first.`);
  const route = suggestRoute(title, (r) => routeReserved(state, r, forPageId), fallback, folder).route;
  // The search is bounded: where every numbered address is taken, none is given out twice.
  if (routeReserved(state, route, forPageId)) fail(`Every address for “${title.slice(0, 80)}” in ${folder} is taken. Give the page an address of its own.`);
  return route;
}

/** Refuses an address a collection or one of its entries holds: a page can never take it over. */
function refuseCollectionRoute(state: ProjectState, route: string) {
  const owner = collectionRouteOwner(state, route);
  if (owner) fail(`${route} is the address of ${owner.label}. Choose another address for the page.`);
}

/**
 * A published page now uses `route`: an old address kept working there stops redirecting, because the page takes it
 * over. A draft never does: the website leaves it out and keeps sending visitors on from there until it is published.
 */
function claimRoute(state: ProjectState, route: string) {
  const i = redirectIndex(state, route);
  if (i < 0) return;
  state.site.redirects!.splice(i, 1);
  if (!state.site.redirects!.length) delete state.site.redirects;
}

// ---------------------------------------------------------------------------
// Redirects the author keeps (Site settings, under Redirects)
// ---------------------------------------------------------------------------

/**
 * An address the author typed for a redirect, as routes are kept ("/Old Services" is "/old-services/"). Only a path
 * of this site: never another site's ("//host/", "https://"), a query, a section or a backslash, which would name
 * somewhere else once written as a route. A destination's query and section are split off first (redirectTarget).
 */
function typedSitePath(input: string, what: string, opts: { oldAddress?: boolean } = {}): string {
  const text = input.trim();
  if (!text.startsWith('/') || text.startsWith('//')) fail(`${what} must be an address of this site starting with "/", such as /old-services/.`);
  if (/[?#]/.test(text)) fail(`${what} cannot hold a query (“?”) or a section (“#”): write only the path, such as /old-services/.`);
  if (/\\|%2f|%5c/i.test(text)) fail(`${what} cannot hold a backslash, or a “/” written as an escape. Separate its parts with “/”.`);
  return normalizeRoute(text, opts);
}

/**
 * The old address the author typed for a redirect: as typedSitePath, but with no letter spelled out (see
 * normalizeRoute). A file's ("/s/Brochure.pdf") is kept as typed (see normalizeFileAddress).
 */
function typedOldPath(input: string): string {
  const route = typedSitePath(input, 'The old address', { oldAddress: true });
  return normalizeFileAddress(input) ?? route;
}

/** Where a redirect from `from` sends visitors, as `op` names it: exactly one page, collection entry or address. */
function redirectTarget(state: ProjectState, op: Op<'redirect.add'> | Op<'redirect.update'>, from: string): Pick<SiteRedirect, 'pageId' | 'entryId' | 'to'> {
  const given = [op.pageId, op.entryId, op.to].filter((v) => v !== undefined);
  if (given.length !== 1) fail('Choose where the old address sends visitors: a page, a post, or an address (of the site, or another site’s https:// address).');
  if (op.pageId !== undefined) {
    own(state.pages, op.pageId) ?? fail('The page to send visitors to does not exist.');
    return { pageId: op.pageId };
  }
  if (op.entryId !== undefined) {
    if (!siteEntries(state).some((e) => e.entry.id === op.entryId)) fail(findEntry(state, op.entryId) ? 'That post has no page on the website, so nothing can be sent to it.' : 'The post to send visitors to does not exist.');
    return { entryId: op.entryId };
  }
  const typed = op.to!.trim();
  if (isExternalRedirect(typed)) {
    const bad = externalRedirectProblem(typed);
    if (bad) fail(`${typed}: ${bad}`);
    const kept = normalizeExternalRedirect(typed);
    // The site's own published address is an address of the site: a loop could not be told from there.
    const own = publicUrl(state.site);
    const ownUrl = own ? new URL(own) : null;
    const under = ownUrl && ownUrl.origin === new URL(kept).origin && (ownUrl.pathname === '/' || new URL(kept).pathname.startsWith(ownUrl.pathname.replace(/\/?$/, '/')));
    if (under) fail(`${typed}: That is an address of this site. Type it as an address starting with "/", such as /services/.`);
    return { to: kept };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(typed)) fail(`${typed}: Another site’s address must start with https://, such as https://shop.example.com/.`);
  const { path, query, hash } = splitRedirectTarget(typed);
  const route = typedSitePath(path, 'Where it goes');
  const to = route + query + hash;
  const err = redirectTargetProblem(to);
  if (err) fail(`${to}: ${err}`);
  if (route.toLowerCase() === from.toLowerCase()) fail(`${from} cannot send visitors to itself. Choose another address.`);
  return { to };
}

/**
 * Refuses a redirect that would never arrive anywhere: one leading to itself, or round a loop of old addresses, as the
 * website has them (one kept at a draft's address included, see resolveRedirects).
 */
function refuseRedirectLoop(state: ProjectState, from: string) {
  const problem = resolveRedirects(state, 'website').problems.find((p) => p.from.toLowerCase() === from.toLowerCase());
  if (problem?.kind === 'loop') fail(`Sending ${from} there would make a loop of old addresses (${loopText(problem.cycle, from)}) that never arrives anywhere. Choose another address.`);
  if (problem?.kind === 'self') fail(`${from} would only lead back to itself. Choose another address.`);
}

/** Keep an old address working: an author's own redirect, refused at an address the site already has. */
function redirectAdd(state: ProjectState, op: Op<'redirect.add'>): OpResult {
  const from = typedOldPath(op.from);
  if (from === '/') fail('The Home page address cannot send visitors elsewhere.');
  const err = redirectSourceProblem(from);
  if (err) fail(`${from}: ${err}`);
  const page = Object.values(state.pages).find((p) => p.route.toLowerCase() === from.toLowerCase());
  if (page) fail(`${from} is the address of the page “${page.title}”. Move the page first, or choose another address.`);
  const owner = collectionRouteOwner(state, from);
  // Imported category aliases within their own archive folder can use paths the collection never generates.
  const ownedAlias = owner?.kind === 'collection' && owner.collectionId === op.archiveOf && !isArchiveAddressOf(state.collections[owner.collectionId], from);
  if (owner && !ownedAlias) fail(`${from} is the address of ${owner.label}. Choose another address.`);
  const asset = libraryFileAt(state, from);
  if (asset) fail(`${from} is the address of “${asset.name}” in Assets. Choose another address.`);
  if (redirectIndex(state, from) >= 0 || keptPublishedAt(state, from)) fail(`${from} already sends visitors on. Change where it goes instead.`);
  const target = redirectTarget(state, op, from);
  // One leading to a collection's archive page can be the collection's (an import's old category and tag addresses),
  // which follows it when it moves (see SiteRedirect.archiveOf). An archive page's address is never an old address, so
  // it ends a chain there and is no loop.
  let archiveOf: { archiveOf: string } | undefined;
  if (op.archiveOf !== undefined) {
    const c = own(state.collections, op.archiveOf) ?? fail('The collection whose archive the old address leads to does not exist.');
    if (target.to === undefined || !isArchiveAddressOf(c, splitRedirectTarget(target.to).path)) fail(`${target.to ?? 'That'} is not an address of the ${c.settings.name} collection's archive pages.`);
    archiveOf = { archiveOf: c.settings.id };
  }
  const temporary = op.temporary ? { temporary: true as const } : {};
  state.site.redirects = [...(Array.isArray(state.site.redirects) ? state.site.redirects : []), { from, custom: true, ...target, ...temporary, ...archiveOf } as SiteRedirect];
  if (!archiveOf) refuseRedirectLoop(state, from);
  return { from, ...target, ...temporary };
}

/**
 * Where the redirect the author named is kept: the one written exactly so first (a hand-written one may not be spelled
 * as routes are, beside one that is), else the one at that address as routes spell it.
 */
function namedRedirect(state: ProjectState, input: string): number {
  const list: unknown = state.site.redirects;
  const exact = Array.isArray(list) ? list.findIndex((r) => r?.from === input.trim()) : -1;
  const i = exact >= 0 ? exact : redirectIndex(state, typedOldPath(input));
  if (i < 0) fail(`${input.trim()} is not an old address the site keeps.`);
  return i;
}

/**
 * The address an export delivered for a page that has left it, as the author named it, when the site keeps no
 * redirect of its own there (see shared/published).
 */
function namedKeptAddress(state: ProjectState, input: string): SiteRedirect | undefined {
  const list: unknown = state.site.redirects;
  if (Array.isArray(list) && list.some((r) => r?.from === input.trim())) return undefined;
  const from = typedOldPath(input);
  return redirectIndex(state, from) < 0 ? keptPublishedAt(state, from) : undefined;
}

/**
 * Send an old address somewhere else; it stays the author's own, or recorded by a move, as it was. One an export
 * delivered for a page that has left it becomes a redirect of the site's own, recorded as a move's are.
 */
function redirectUpdate(state: ProjectState, op: Op<'redirect.update'>, entriesAtStart?: Map<string, EntryAddress>): OpResult {
  const kept = namedKeptAddress(state, op.from);
  if (kept) state.site.redirects = [...(Array.isArray(state.site.redirects) ? state.site.redirects : []), kept];
  const i = kept ? state.site.redirects!.length - 1 : namedRedirect(state, op.from);
  const was = state.site.redirects![i];
  const target = redirectTarget(state, op, was.from);
  // An imported address inside its collection's archive folders still belongs to that archive.
  const owner = was.archiveOf === undefined ? undefined : archiveRouteOwner(state, was.from);
  const ownFolder = owner?.kind === 'collection' && owner.collectionId === was.archiveOf;
  if (ownFolder && (target.to === undefined || !isArchiveAddressOf(state.collections[owner.collectionId], splitRedirectTarget(target.to).path))) {
    fail(`${was.from} is inside the collection's archive folders. Choose an address in that archive, or remove the redirect.`);
  }
  const sameArchivePage = target.to !== undefined && was.to !== undefined && redirectTargetKey(target.to) === redirectTargetKey(was.to);
  const archiveOf = was.archiveOf !== undefined && target.to !== undefined && (sameArchivePage || ownFolder) ? { archiveOf: was.archiveOf } : {};
  const temporary = (op.temporary ?? was.temporary) ? { temporary: true as const } : {};
  state.site.redirects![i] = { from: was.from, ...(was.custom ? { custom: true } : {}), ...target, ...temporary, ...archiveOf } as SiteRedirect;
  // Sent somewhere else, it never goes back to the page an export delivered it for, should this redirect go later.
  const recorded = keptOwnerAt(state, was.from, was.pageId !== undefined ? { pageId: was.pageId } : was.entryId !== undefined ? { entryId: was.entryId } : undefined);
  const same = recorded && ('pageId' in recorded ? target.pageId === recorded.pageId : target.entryId === recorded.entryId);
  if (!same) dropAddress(state, was.from, recorded);
  // For the rest of the batch it is an old address of the entry it now sends visitors to, or of none.
  if (target.entryId === undefined) forgetEntryAddress(entriesAtStart, was.from);
  else entriesAtStart?.set(was.from.toLowerCase(), { entryId: target.entryId, old: true });
  refuseRedirectLoop(state, was.from);
  return { from: was.from, ...target, ...temporary };
}

/** An address the batch began with as an old address of an entry's, forgotten as one: it keeps nothing for it later. */
function forgetEntryAddress(entriesAtStart: Map<string, EntryAddress> | undefined, address: string) {
  const key = address.toLowerCase();
  if (entriesAtStart?.get(key)?.old) entriesAtStart.delete(key);
}

/**
 * Stop keeping an old address working. One an export delivered for a page stays gone however the page leaves it later
 * (an undone move, say), until this is undone.
 */
function redirectRemove(state: ProjectState, input: string, entriesAtStart?: Map<string, EntryAddress>): OpResult {
  const kept = namedKeptAddress(state, input);
  if (kept) {
    dropAddress(state, kept.from, kept.pageId !== undefined ? { pageId: kept.pageId } : kept.entryId !== undefined ? { entryId: kept.entryId } : undefined);
    // Removed, it is no old address of an entry's for the rest of the batch: an entry passing through it keeps nothing.
    forgetEntryAddress(entriesAtStart, kept.from);
    return { from: kept.from };
  }
  const i = namedRedirect(state, input);
  const [gone] = state.site.redirects!.splice(i, 1);
  if (!state.site.redirects!.length) delete state.site.redirects;
  dropAddress(state, gone.from, keptOwnerAt(state, gone.from, gone.pageId !== undefined ? { pageId: gone.pageId } : gone.entryId !== undefined ? { entryId: gone.entryId } : undefined));
  forgetEntryAddress(entriesAtStart, gone.from);
  return { from: gone.from };
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

function pageCreate(state: ProjectState, op: Op<'page.create'>): OpResult {
  let route: string;
  if (op.route) {
    route = normalizeRoute(op.route);
    const err = validateRoute(route);
    if (err) fail(err);
    if (route === '/') fail('The "/" route belongs to the Home page.');
    if (routeTaken(state, route)) fail(`Another page already uses ${route}.`);
    refuseCollectionRoute(state, route);
  } else route = autoRoute(state, op.title, 'page');
  if (op.pageId && Object.hasOwn(state.pages, op.pageId)) fail(`Page "${op.pageId}" already exists.`);
  // A new draft leaves an old address kept at its route working, as a draft moved there does (#1363).
  if (!op.draft) claimRoute(state, route);
  const id = op.pageId ?? newId('pg');
  const page: PageDoc = { schemaVersion: SCHEMA_VERSION, id, title: op.title.trim(), route, seo: {}, showHeader: true, showFooter: true, rootIds: [], nodes: {}, ...(op.draft ? { draft: true } : {}) };
  // Its language comes first, so its menu links go to the header and footer pages in it show (shared/shell-languages.ts).
  const language = op.language?.trim();
  if (language && !isLanguageCode(language)) fail(LANGUAGE_CODE_ERROR);
  if (language) page.language = language;
  // An imported page's address, live on the website it came from: kept working once the page moves (#3092).
  if (op.liveAddress) page.liveAddress = route.toLowerCase();
  // The layout's sections, from the theme that ships it (engine/theme-content.ts). The page is in the project first,
  // so a link in the layout to the page itself finds it.
  state.pages[id] = page;
  if (op.layoutId) addPageLayout(state, page, contentPack(state, op.layoutTheme), op.layoutId);
  // Listed after the page named, else at the end of the section of the page it is inside (#2693), so the Pages list
  // draws it there and not apart from it; a page inside none (or in one not listed) goes last.
  const order = state.site.pageOrder;
  const after = op.afterPageId ? order.indexOf(op.afterPageId) : -1;
  const at = after >= 0 ? after + 1 : newPageAt(Object.values(state.pages), order, route);
  if (at >= 0) order.splice(at, 0, id);
  else order.push(id);
  const nav = op.addToNavigation ? addPageToMenus(state, page) : {};
  return { pageId: id, route, ...nav };
}

/**
 * A shared menu a new link can join: the header's or footer's own `links` list (a copy of its design's while it has
 * none), while that list is the menu's own and has room at some level. Null when there is no such menu, it is filled
 * from somewhere else (a binding, or a list connected to a collection), or it is full.
 */
function openMenu(state: ProjectState, part: 'header' | 'footer', language?: string): { node: InstanceNode; schema: NonNullable<ReturnType<typeof shellMenu>>['schema']; list: Array<Record<string, unknown>>; room: MenuRoom } | null {
  // The menu of the header or footer pages in `language` show (shared/shell-languages.ts), else the site's language.
  const menu = shellMenu(state, part, language);
  const room = shellMenuRoom(state, part, language);
  // The top level and the submenus have room of their own (#1931): each caller checks the level its link goes at.
  if (!menu || !room || !(room.top || room.sub)) return null;
  // A menu its author locked (#2404) takes no link, as a full one takes none: the page is made without it.
  if (lockedAt(state.site.shell[part], menu.node.id)) return null;
  // A list still on its design's links starts from a copy of them: the design keeps its own.
  return { node: menu.node, schema: menu.schema, list: menu.node.props.links == null ? structuredClone(room.links) : room.links, room };
}

/** A new row of a menu, normalized as its list's rows are; null when its rows can't hold it (a short label limit, say). */
function menuRow(state: ProjectState, schema: NonNullable<ReturnType<typeof shellMenu>>['schema'], row: Record<string, unknown>): Record<string, unknown> | null {
  try {
    return normalizeItem(schema, row, state, schema.label) as Record<string, unknown>;
  } catch (e) {
    if (e instanceof EngineError) return null;
    throw e;
  }
}

/**
 * Append a top-level link to the shared footer's links (#1882), after the others: a page or a collection's index the
 * author asked to add to the site's menus. The footer keeps its own order. False (and nothing changed) when there is
 * no such list, it is full or filled from somewhere else, or its rows can't hold the link.
 */
function addToFooterLinks(state: ProjectState, label: string, link: LinkValue, language?: string): boolean {
  const menu = openMenu(state, 'footer', language);
  if (!menu?.room.top) return false;
  const { node, schema, list } = menu;
  // A top-level link, whatever a new row of a list that groups links starts as.
  const item = menuRow(state, schema, { label, link, ...(schema.fields.sub?.type === 'boolean' ? { sub: false } : {}) });
  if (!item) return false;
  node.props.links = [...list, item];
  return true;
}

/**
 * Add a new page to the site's menus: the header's, where its place in the menu says (a page inside another under
 * that page's link), and the footer's links for a page at the top level of Pages. Each menu takes it on its own, so a
 * full header still lets the footer take it; `addedToFooter` is left out for a page inside another, which the footer's
 * flat list doesn't take.
 */
function addPageToMenus(state: ProjectState, page: PageDoc): { addedToNavigation: boolean; addedToFooter?: boolean } {
  const addedToNavigation = addToHeaderNavigation(state, page);
  if (pageParents(Object.values(state.pages)).get(page.id)) return { addedToNavigation };
  return { addedToNavigation, addedToFooter: addToFooterLinks(state, page.navLabel || page.title, { type: 'page', target: page.id }, pageLanguage(state.site, page)) };
}

/**
 * Append a link to a page to the shared header's navigation list: its `links` list whose items are a label and
 * a link. Returns false (and changes nothing) when there is no such list, it is full or filled from somewhere else,
 * or its rows can't hold the link.
 */
function addToHeaderNavigation(state: ProjectState, page: PageDoc): boolean {
  // The menu of the header the page shows, in its language (shared/shell-languages.ts).
  const menu = openMenu(state, 'header', pageLanguage(state.site, page));
  if (!menu) return false;
  const { node, schema, list, room } = menu;
  // A page inside another goes under the link to that page, when the menu has one and groups links.
  const slot = headerMenuSlot(state, list, page.id, { node, schema });
  // The bar and its submenus have room of their own: a full bar still takes a link in a submenu (#1931).
  if (!(slot.sub ? room.sub : room.top)) return false;
  // A menu that follows the pages takes it at its place in their order, at that level.
  const at = followsPageOrder(state) ? followingSlot(state, list, page.id, slot, undefined, { node, schema }) : slot.index;
  const item = menuRow(state, schema, { label: page.navLabel || page.title, link: { type: 'page', target: page.id }, ...(slot.sub ? { sub: true } : {}) });
  if (!item) return false;
  node.props.links = [...list.slice(0, at), item, ...list.slice(at)];
  return true;
}

/**
 * Add a link to a collection's index to the shared header's navigation list and to the footer's links, each as a
 * top-level link after the others, named by the collection's name, or "Blog" for the blog still under its ready-made
 * name ("Posts"). Each menu takes it on its own; false for one (and it unchanged) when it has no such list, it is
 * full or filled from somewhere else, or the collection has no index for the link to go to.
 */
function addIndexToMenus(state: ProjectState, collectionId: string): { addedToNavigation: boolean; addedToFooter: boolean } {
  const c = own(state.collections, collectionId);
  if (!c || !hasArchivePages(c.settings)) return { addedToNavigation: false, addedToFooter: false };
  // A renamed blog ("Journal") keeps its own name in the menu (#1311).
  const label = indexNavLabel(collectionId, c.settings.name);
  const link: LinkValue = { type: 'collection', target: collectionId };
  return { addedToNavigation: addIndexToHeaderNavigation(state, label, link), addedToFooter: addToFooterLinks(state, label, link) };
}

function addIndexToHeaderNavigation(state: ProjectState, label: string, link: LinkValue): boolean {
  const menu = openMenu(state, 'header');
  // The link goes at the top level, so it needs room there (#1931).
  if (!menu?.room.top) return false;
  const { node, schema, list } = menu;
  // A top-level link, whatever a new row of a menu that groups links starts as.
  const item = menuRow(state, schema, { label, link, ...(schema.fields.sub?.type === 'boolean' ? { sub: false } : {}) });
  if (!item) return false;
  node.props.links = [...list, item];
  return true;
}

/** The words a menu link to a collection's index starts with: its name, or "Blog" for the blog under its ready-made name. */
function indexNavLabel(collectionId: string, name: string): string {
  return collectionId === POSTS_COLLECTION_ID && (name === POSTS_PRESET_NAME || !name) ? 'Blog' : name;
}

/**
 * After a collection is renamed, the shared header's and footer's menu links to its index that still read as the link
 * it was given (`from`) take the new name's words (`to`), as the rest of the editor does (#1792). A link the author
 * worded themselves keeps its words, and so does one whose menu can't hold the new ones (a short label limit).
 */
function relabelIndexLinks(state: ProjectState, collectionId: string, from: string, to: string) {
  if (from === to) return;
  // A menu label keeps a line break in a name as a space, so labels are compared word for word.
  const words = (t: string) => t.replace(/\s+/g, ' ').trim();
  // Every language's own header and footer too (shared/shell-languages.ts).
  for (const menu of [...shellMenus(state, 'header'), ...shellMenus(state, 'footer')]) {
    const { node, schema } = menu;
    const list = node.props.links;
    // A menu filled from somewhere else shows no links of its own; one still on its design's defaults links no index.
    if (!Array.isArray(list) || (node.listSources && Object.hasOwn(node.listSources, 'links'))) continue;
    let changed = false;
    const next = list.map((item: Record<string, unknown>) => {
      const link = item?.link as { type?: unknown; target?: unknown; term?: unknown } | undefined;
      // A link to one of its terms' archives reads as the term, not the collection (#3140).
      if (link?.type !== 'collection' || link.target !== collectionId || link.term || typeof item.label !== 'string' || words(item.label) !== words(from)) return item;
      let label: unknown;
      try {
        label = normalizeScalar(schema.fields.label, to, state, `${schema.label} → ${schema.fields.label.label}`, item.label);
      } catch (e) {
        if (e instanceof EngineError) return item;
        throw e;
      }
      changed = true;
      return { ...item, label };
    });
    if (changed) node.props.links = next;
  }
}

function pageUpdate(state: ProjectState, op: Op<'page.update'>, ctx: ApplyContext = {}): OpResult {
  const page = own(state.pages, op.pageId) ?? fail(`Page "${op.pageId}" does not exist.`);
  let moved: RouteMove[] | undefined;
  if (op.title !== undefined) page.title = op.title.trim();
  // Whether the page is a draft is settled before it moves: a draft keeps an old address kept at its new one working.
  const wasDraft = isDraftPage(state, page);
  if (op.draft !== undefined) {
    if (op.draft && page.id === state.site.homePageId) fail('The Home page cannot be a draft. Make another page Home first.');
    if (op.draft) page.draft = true;
    else delete page.draft;
  }
  if (op.route !== undefined) {
    const plan = planPageAddress(state, page.id, op.route);
    if ('error' in plan) fail(plan.error);
    const was = pageAncestors(state, page.route);
    // The pages inside it move with it, and every exported address left behind keeps working for its page.
    movePages(state, plan.moves, ctx.addressesAtStart);
    relistMovedPages(state, page.id, plan.moves, was);
    if (plan.moves.length > 1) moved = plan.moves;
  }
  // A draft published takes over an old address kept where it is now (one it moved to has been taken over already).
  if (wasDraft && !isDraftPage(state, page)) claimRoute(state, page.route);
  if (op.importedFrom !== undefined) page.importedFrom = op.importedFrom;
  // An imported page's address, live on the website it came from (#3092), as a new one's is on page.create (#3097).
  if (op.liveAddress) page.liveAddress = page.route.toLowerCase();
  if (op.navLabel !== undefined) page.navLabel = op.navLabel || undefined;
  // A page whose search settings were written by hand as something else starts them afresh before any is set, so what
  // this edit saves there (its structured data, and a search setting beside it) keeps.
  if (op.structuredData !== undefined && (!page.seo || typeof page.seo !== 'object' || Array.isArray(page.seo))) page.seo = {};
  if (op.seoTitle !== undefined) page.seo.title = op.seoTitle || undefined;
  if (op.description !== undefined) page.seo.description = op.description || undefined;
  if (op.noindex !== undefined) page.seo.noindex = op.noindex || undefined;
  if (op.searchHidden !== undefined) page.seo.searchHidden = op.searchHidden || undefined;
  if (op.showHeader !== undefined) page.showHeader = op.showHeader;
  if (op.showFooter !== undefined) page.showFooter = op.showFooter;
  if (op.preferStaticHtml !== undefined) {
    if (op.preferStaticHtml) page.preferStaticHtml = true;
    else delete page.preferStaticHtml;
  }
  if (op.language !== undefined) {
    const language = op.language.trim();
    if (language && !isLanguageCode(language)) fail(LANGUAGE_CODE_ERROR);
    if (language) page.language = language;
    else delete page.language;
  }
  // Reviewed against its other versions' newer changes: nothing is left to review until one changes again.
  if (op.translationUpToDate) delete page.translationReview;
  if (op.linkTranslationTo !== undefined) {
    if (op.linkTranslationTo === null) leaveTranslations(state, page);
    else linkTranslation(state, page, op.linkTranslationTo);
  }
  // The language and the link are checked together, so one edit can both set a copy's language and link it.
  if (op.language !== undefined || op.linkTranslationTo) {
    const group = translationGroup(page);
    const clash = group ? translationClash(state, group) : null;
    if (clash) fail(translationClashMessage(clash));
  }
  if (op.socialImage !== undefined) {
    if (op.socialImage && own(state.assets.assets, op.socialImage)?.kind !== 'image') fail('Social image asset not found.');
    if (op.socialImage) page.seo.socialImage = op.socialImage;
    else delete page.seo.socialImage;
  }
  if (op.canonical !== undefined) {
    const canonical = checkCanonicalUrl(op.canonical);
    if (!canonical.ok) fail(`“${page.title}”: ${canonical.message}`);
    else if (canonical.url) page.seo.canonical = canonical.url;
    else delete page.seo.canonical;
  }
  if (op.updatedAt === null) delete page.updatedAt;
  else if (op.updatedAt !== undefined) {
    if (!isCalendarDate(op.updatedAt)) fail(`The revision date "${op.updatedAt}" is not a calendar date written YYYY-MM-DD.`);
    page.updatedAt = op.updatedAt;
  }
  if (op.structuredData !== undefined) {
    const next = patchPageStructuredData(page.seo.structuredData, op.structuredData);
    if (!next.ok) fail(`“${page.title}”: ${next.message}`);
    else if (next.value) page.seo.structuredData = next.value;
    else delete page.seo.structuredData;
  }
  return moved ? { route: page.route, moved } : { route: page.route };
}

/**
 * Give pages the addresses `moves` plans. Each published one takes over any old address kept at its new one (a draft
 * leaves it working, see claimRoute), and each exported address a page left that no page now uses is kept working for
 * it, so old links and bookmarks still arrive (a page moved again keeps every earlier address leading to where it is
 * now, because kept addresses name the page). An address no export delivered for the page was never given to anyone:
 * correcting it leaves nothing behind.
 */
function movePages(state: ProjectState, moves: RouteMove[], atStart?: ReadonlySet<string>) {
  for (const m of moves) state.pages[m.pageId].route = m.to;
  for (const m of moves) if (!isDraftPage(state, state.pages[m.pageId])) claimRoute(state, m.to);
  const used = new Set(Object.values(state.pages).map((p) => p.route.toLowerCase()));
  // Not an address the page only passed through in this batch, nor one that is not a valid route (a hand-written
  // one), which could not be kept working.
  const keep = (m: RouteMove) => !used.has(m.from.toLowerCase()) && redirectIndex(state, m.from) < 0 && (!atStart || atStart.has(m.from.toLowerCase())) && !validateRoute(m.from) && wasPublishedFor(state, m.from, m.pageId);
  const kept = moves.filter(keep).map((m) => ({ from: m.from, pageId: m.pageId }));
  if (kept.length) state.site.redirects = [...(Array.isArray(state.site.redirects) ? state.site.redirects : []), ...kept];
}

/** The pages whose addresses are folders above `route`, nearest first. Home ("/") holds no pages. */
function pageAncestors(state: ProjectState, route: string): string[] {
  const byRoute = new Map(Object.values(state.pages).filter((p) => p.route !== '/').map((p) => [p.route.toLowerCase(), p.id]));
  const out: string[] = [];
  for (let folder = routeFolder(route); folder; folder = routeFolder(folder)) {
    const id = byRoute.get(folder.toLowerCase());
    if (id) out.push(id);
  }
  return out;
}

/**
 * A page that moved into another page's folder is listed with that page's section, and the pages inside it follow
 * it there in their order: listed where it was, it would sit inside a section it is no longer in, and the Pages list
 * would draw it (and every page after it in that section) apart from its section (#2294). A page taken out to a
 * section above is listed straight after the section it left, so the pages beside it keep their places, unless that
 * section is drawn apart from the one it joins. Pages already in the folder it moved to are inside it now, and join
 * it. A page that keeps its parent, with no pages joining it, stays where it is listed.
 */
function relistMovedPages(state: ProjectState, pageId: string, moves: RouteMove[], was: string[]) {
  const order = state.site.pageOrder;
  if (!moves.length || !order.includes(pageId)) return;
  const route = state.pages[pageId].route;
  const parent = pageAncestors(state, route)[0];
  const moving = new Set(moves.map((m) => m.pageId));
  for (const id of order) if (!moving.has(id) && routeWithin(state.pages[id]?.route ?? '', route)) moving.add(id);
  const stays = parent === was[0];
  if (stays && moving.size === moves.length) return;
  // Each page of the branch after the page it is inside, even one listed before it, the rest in their order.
  const ids = order.filter((id) => moving.has(id));
  const block = pageRows(Object.fromEntries(ids.map((id) => [id, state.pages[id]])), ids).map((r) => r.id);
  const rest = order.filter((id) => !moving.has(id));
  const sectionEnd = (id: string) => sectionEndOf(rest, (x) => state.pages[x]?.route, id);
  let at: number;
  if (stays) at = order.slice(0, order.indexOf(pageId)).filter((id) => !moving.has(id)).length;
  else {
    // Out to a section it was inside (or the top level): after the section it left at that level, when that is drawn
    // inside the section it joins. Into another page, or a section left apart from it: at the end of that section.
    const left = was[parent === undefined ? was.length - 1 : was.indexOf(parent) - 1];
    const start = parent === undefined ? -1 : rest.indexOf(parent);
    const end = parent === undefined ? -1 : sectionEnd(parent);
    const from = left === undefined ? -1 : rest.indexOf(left);
    at = from >= 0 && (parent === undefined || (from > start && from < end)) ? sectionEnd(left!) : end;
  }
  if (at < 0) return;
  rest.splice(at, 0, ...block);
  state.site.pageOrder = rest;
}

/** Make two pages versions of each other: one joins the other's translations, or the two start a set of their own. */
function linkTranslation(state: ProjectState, page: PageDoc, otherId: string) {
  if (otherId === page.id) fail('Choose another page as its translation.');
  const other = own(state.pages, otherId) ?? fail('The page to link as a translation does not exist.');
  // A key left on one page alone (in a document written by hand) is no set: the page joins as if it had none.
  const mine = linkedGroup(state, page);
  const theirs = linkedGroup(state, other);
  if (mine && theirs && mine !== theirs) fail(`“${page.title}” and “${other.title}” each already have other translations. Unlink one of them first.`);
  const group = mine ?? theirs ?? newId('tr');
  page.translationGroup = group;
  other.translationGroup = group;
}

/** Take a page out of its translations. A page left on its own is no longer a translation of anything. */
function leaveTranslations(state: ProjectState, page: PageDoc) {
  const group = translationGroup(page);
  delete page.translationGroup;
  // Nothing it was behind, nor anything behind it, follows it out: joining a set again starts afresh (#2127).
  delete page.translationReview;
  if (!group) return;
  const rest = translationMembers(state, group);
  for (const p of rest) {
    const review: unknown = p.translationReview;
    if (review && typeof review === 'object' && !Array.isArray(review) && Object.hasOwn(review, page.id)) delete (review as Record<string, unknown>)[page.id];
  }
  if (rest.length === 1) delete rest[0].translationGroup;
}

/**
 * Give a shared part a version of its own for a language (src/shared/shell-languages.ts): a copy of the top-level nodes
 * that language's pages show now, marked with it. The copy keeps their anchors, as no page shows both.
 */
function shellLocalize(state: ProjectState, op: Op<'shell.localize'>): OpResult {
  const tree = state.site.shell[op.part];
  const language = shellLanguageMark(op.language);
  if (!isShellLanguageMark(language)) fail(LANGUAGE_CODE_ERROR);
  const what = op.part === 'header' ? 'header' : 'footer';
  const name = languageLabel(language);
  if (languageKey(language) === languageKey(siteLanguage(state.site)))
    fail(`Pages in the site's language (${siteLanguage(state.site)}) show the ${what} every language without one of its own shows: change that one instead.`);
  const inLanguage = (code: string) => shellMarkFor([language], code, siteLanguage(state.site)) === language;
  // A collection's pages show it too, in the collection's language.
  if (!Object.values(state.pages).some((p) => inLanguage(pageLanguage(state.site, p))) && !Object.values(state.collections ?? {}).some((c) => c?.settings && inLanguage(collectionLanguage(state, c.settings))))
    fail(`No page or collection is in ${name} yet: set a page's language to it first (page.update language).`);
  if (shellLanguages(tree).includes(language)) fail(`The ${what} already has a version of its own for ${name}. Edit that one.`);
  const shown = shownShellRoots(tree, language, siteLanguage(state.site));
  if (!shown.length) fail(`The ${what} has nothing for ${name} pages to show yet.`);
  const groups = new Map<string, string>();
  // Each node copied, by the ID it was copied from: the editor selects the copy of what was selected.
  const copies = new Map<string, string>();
  const nodeIds = shown.map((id) => {
    const copy = copySubtree(tree, tree, id, state, groups, true, copies);
    tree.nodes[copy].language = language;
    return copy;
  });
  tree.rootIds.push(...nodeIds);
  return { nodeIds, copies: Object.fromEntries(copies) };
}

/**
 * After content moves in the shared header or footer: `roots` (now at its top level) show in `language` (none: in every
 * language without its own), and the rest of `moved` sit inside other nodes, where nothing is marked.
 */
function markShellRoots(tree: NodeTree, roots: readonly string[], language: string | undefined, moved: readonly string[]) {
  for (const id of moved) {
    const node = own(tree.nodes, id);
    if (!node) continue;
    if (language && roots.includes(id)) node.language = language;
    else delete node.language;
  }
}

/** Remove a shared part's version of its own for a language: its pages show the one every other language shows again. */
function shellUnlocalize(state: ProjectState, op: Op<'shell.unlocalize'>): OpResult {
  const tree = state.site.shell[op.part];
  const language = shellLanguageMark(op.language);
  const marked = tree.rootIds.filter((id) => shellLanguage(own(tree.nodes, id)) === language);
  if (!marked.length) fail(`The ${op.part} has no version of its own for ${languageLabel(language)}.`);
  for (const id of marked) removeNode(tree, id);
  // Its pages show the shared version now, beside the other part they showed: an anchor in both would be one ID twice.
  const site = siteLanguage(state.site);
  // Only languages with a page that shows both parts; the site's own on an entry's and the not-found page too.
  const both = Object.values(state.pages).filter((p) => p.showHeader !== false && p.showFooter !== false);
  for (const shown of new Set([site, ...both.map((p) => pageLanguage(state.site, p))])) {
    const header = new Set(Object.values(shellFor(state.site.shell.header, shown, site).nodes).flatMap((n) => (n.anchor ? [n.anchor] : [])));
    const twice = Object.values(shellFor(state.site.shell.footer, shown, site).nodes).find((n) => n.anchor && header.has(n.anchor));
    if (twice) fail(`${englishLanguageName(shown)} pages would then show the anchor “${twice.anchor}” in both the header and the footer. Give one of them another anchor first.`);
  }
  return { removed: marked };
}

/** A language as an author reads it: "Spanish (es)", or the code alone. */
function languageLabel(code: string): string {
  const name = englishLanguageName(code);
  return name !== code ? `${name} (${code})` : code;
}

/** Copy a node subtree from one tree into another, allocating new IDs. Returns the new root ID. */
function copySubtree(from: NodeTree, to: NodeTree, nodeId: string, state: ProjectState, groups = new Map<string, string>(), keepAnchors = false, copied?: Map<string, string>): string {
  const idMap = new Map<string, string>();
  for (const id of subtreeIds(from, nodeId)) idMap.set(id, newId('n'));
  for (const [id, nid] of idMap) copied?.set(id, nid);
  // A copied detached gallery is a gallery of its own: its images move through the viewer together, apart. Copies made
  // together (a page's sections) share one map, so a gallery spread over them stays one.
  for (const [oldId, nid] of idMap) {
    const n = clone(from.nodes[oldId]);
    n.id = nid;
    const group = n.detachedFrom?.group;
    if (typeof group === 'string') {
      if (!groups.has(group)) groups.set(group, `${newId('g')}${group.includes('|') ? group.slice(group.indexOf('|')) : ''}`);
      n.detachedFrom!.group = groups.get(group);
    }
    // Copies never reuse an anchor: HTML IDs must stay unique. A language's own header or footer keeps them, as no page
    // shows it beside the one it was copied from (shellLocalize).
    if (from === to && !keepAnchors) delete n.anchor;
    // A copy is the author's to change: it is never locked. A language's own header or footer keeps the lock, as it
    // takes the original's place on that language's pages (#2404).
    if (!keepAnchors) delete n.locked;
    if (n.kind === 'element' || n.kind === 'repeat') n.children = n.children.map((c) => idMap.get(c) ?? c);
    if (n.kind === 'slot' && Array.isArray(n.children)) n.children = n.children.map((c) => idMap.get(c) ?? c);
    if (n.kind === 'instance') {
      if (n.slots) for (const k of Object.keys(n.slots)) n.slots[k] = slotChildren(n, k).map((c) => idMap.get(c) ?? c);
      const def = state.components[n.definitionId];
      if (def) {
        const before = n.props;
        n.props = freshListIds(def.properties, n.props);
        remapItemStyles(n, before);
        remapDetailKeeps(n, before);
        remapChoiceSources(n, before);
      }
    }
    to.nodes[nid] = n;
  }
  return idMap.get(nodeId)!;
}

/**
 * A copy's list items get new IDs; its item styles move to the new IDs of the same items. A list the placement does
 * not hold itself (the definition's defaults) keeps its IDs, and so do the styles of its items.
 */
function remapItemStyles(n: InstanceNode, before: Record<string, unknown>) {
  if (!n.itemOverrides) return;
  for (const entry of Object.values(n.itemOverrides)) {
    const from = before[entry.list];
    const to = n.props[entry.list];
    if (!Array.isArray(from) || !Array.isArray(to) || from === to) continue;
    const ids = new Map<string, string>();
    from.forEach((it, i) => {
      const old = (it as ListItem | undefined)?.id;
      const next = (to[i] as ListItem | undefined)?.id;
      if (typeof old === 'string' && typeof next === 'string' && !ids.has(old)) ids.set(old, next);
    });
    entry.items = Object.fromEntries(Object.entries(entry.items ?? {}).flatMap(([id, rs]) => (ids.has(id) ? [[ids.get(id)!, rs]] : [])));
  }
  pruneEmptyItemStyles(n);
}

/** A copy's form questions get new IDs; the collections their choices come from follow them to the new IDs. */
function remapChoiceSources(n: InstanceNode, before: Record<string, unknown>) {
  if (!n.choiceSources) return;
  const from = before.fields;
  const to = n.props.fields;
  if (!Array.isArray(from) || !Array.isArray(to) || from === to) return;
  const ids = new Map<string, string>();
  from.forEach((it, i) => {
    const old = (it as ListItem | undefined)?.id;
    const next = (to[i] as ListItem | undefined)?.id;
    if (typeof old === 'string' && typeof next === 'string' && !ids.has(old)) ids.set(old, next);
  });
  n.choiceSources = Object.fromEntries(Object.entries(n.choiceSources).flatMap(([id, c]) => (ids.has(id) ? [[ids.get(id)!, c]] : [])));
  if (!Object.keys(n.choiceSources).length) delete n.choiceSources;
}

/** Item styles in a subtree about to become part of a component definition, where every placement shares its items. */
function refuseItemStylesInto(state: ProjectState, tree: NodeTree, ids: string[], what: string) {
  for (const id of ids) {
    const n = tree.nodes[id];
    if (n?.kind !== 'instance' || !n.itemOverrides) continue;
    const def = own(state.components, n.definitionId);
    const styled = Object.keys(n.itemOverrides).find((p) => liveItemStyles(def, n, p));
    if (!styled || !def) continue;
    const list = def.properties[n.itemOverrides[styled].list];
    const items = list?.type === 'list' ? list.itemLabel.toLowerCase() : 'item';
    fail(`"${n.name ?? def.name}" has a ${items} styled on its own. Reset it to the shared style first: ${what}`);
  }
}

function pageDuplicate(state: ProjectState, op: Op<'page.duplicate'>): OpResult {
  const src = own(state.pages, op.pageId) ?? fail(`Page "${op.pageId}" does not exist.`);
  const title = op.title?.trim() || `${src.title} copy`;
  const id = newId('pg');
  // A copy sits beside its original, in the same folder.
  const page: PageDoc = { ...clone(src), id, title, route: autoRoute(state, title, 'page', undefined, routeFolder(src.route) ?? '/'), rootIds: [], nodes: {} };
  // A copy is in the same language until it is translated: it is nobody's translation yet.
  delete page.translationGroup;
  // Nor is it the page a WordPress import filled: a later import updates the original.
  delete page.importedFrom;
  // Nor was it ever live at the original's old address.
  delete page.liveAddress;
  // Its own browser title and canonical URL say which page it is, so the copy starts without them, as a copied post
  // does: a kept canonical URL would tell search engines the copy is the original. A navigation label names the
  // original's title, so a copy under another title starts without it too.
  page.seo = { ...page.seo };
  delete page.seo.title;
  delete page.seo.canonical;
  if (title !== src.title) delete page.navLabel;
  // The copy keeps the original's publication unless the caller asks for a working draft copy.
  if (op.draft) page.draft = true;
  const groups = new Map<string, string>();
  for (const rid of src.rootIds) page.rootIds.push(copySubtree(src, page, rid, state, groups));
  state.pages[id] = page;
  keepSectionLinksOnCopy(state, src.id, page);
  // After the original's whole section: a copy spliced between it and its first child would break the children out of it.
  const order = state.site.pageOrder;
  let at = order.indexOf(src.id) + 1;
  while (src.route !== '/' && at < order.length && state.pages[order[at]]?.route.startsWith(src.route) && order[at] !== src.id) at++;
  order.splice(at, 0, id);
  return { pageId: id, route: page.route };
}

/**
 * A copied link to one of the source page's own sections would send visitors back to the original. The copy has the
 * same section IDs, so those links move to the copy. Links to another page, to the shared header or footer, and to
 * the source page as a whole stay as they were: a link back to the source is one the author chooses.
 */
function keepSectionLinksOnCopy(state: ProjectState, sourceId: string, copy: PageDoc) {
  // No shell IDs leaves the header and footer's IDs out: those are shared, so their links stay where they were. A
  // section in a panel kept in the page hidden is the copy's too.
  const ids = pageIds(state, copy.id, NO_SHELL_IDS, true);
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== 'object') return;
    const l = v as Partial<LinkValue>;
    if (l.type === 'page' && l.target === sourceId && l.anchor && ids.has(l.anchor)) l.target = copy.id;
    Object.values(v).forEach(walk);
  };
  walk(copy.nodes);
}

/**
 * Where each link to a section of a removed page goes on its replacement: the same section when the replacement has
 * one with that ID, else the section chosen for it, else the top of the replacement page. A link is never left
 * pointing at a section its new page does not have, and never moved off a section its new page does have.
 */
function sectionsOnReplacement(state: ProjectState, page: PageDoc, replacementId: string, uses: PageLinkUse[], choices: Op<'page.remove'>['sectionReplacements']): (anchor: string) => string {
  const ids = pageIds(state, replacementId);
  const title = state.pages[replacementId].title;
  const incoming = new Set(uses.map((u) => u.link.anchor).filter(Boolean));
  const chosen = new Map<string, string>();
  for (const c of choices ?? []) {
    const from = c.from.replace(/^#/, '');
    const to = c.to.replace(/^#/, '');
    if (!incoming.has(from)) fail(`No link to "${page.title}" goes to #${from}.`);
    if (chosen.has(from)) fail(`Links to #${from} were given more than one section.`);
    if (to && !ids.has(to)) fail(`"${title}" has no section with the ID "${to}". Choose one of its sections, or "" for the top of the page.`);
    chosen.set(from, to);
  }
  return (anchor) => (ids.has(anchor) ? anchor : (chosen.get(anchor) ?? ''));
}

function pageRemove(state: ProjectState, op: Op<'page.remove'>): OpResult {
  const page = own(state.pages, op.pageId) ?? fail(`Page "${op.pageId}" does not exist.`);
  const isHome = page.id === state.site.homePageId;
  if (op.newHome) {
    if (!isHome) fail('Only the Home page leaves a new blank Home page behind.');
    if (op.replacementPageId !== undefined) fail('Choose a replacement page or a new blank Home page, not both.');
    if (op.sectionReplacements !== undefined) fail('Links to the Home page open the top of the new blank Home page: no sections can be chosen.');
  }
  // A blank Home takes the removed Home's place, so even the only page can go.
  if (state.site.pageOrder.length <= 1 && !op.newHome) fail('A site needs at least one page.');
  // A header menu that follows the pages loses its links to the page rather than pointing them at another. A new
  // blank Home stands in the removed Home's place in the pages, so its menu links follow to it like every other link.
  // A page's own items in the header and footer menus leave with it, whatever order the header keeps. Home's stay as
  // the way in, pointed at the page that takes its place.
  // The not-found page's recovery links to it go with it: they are a short list of ways on, not links to follow it.
  dropNotFoundLinks(state, 'page', page.id);
  if (!isHome && !op.newHome) dropOwnMenuLinks(state, page.id);
  else if (followsPageOrder(state) && !op.newHome) dropHeaderLinks(state, page.id);
  // Removing Home: a menu with its own order that already links to the page taking its place drops Home's plain link
  // instead of pointing it at the same page a second time.
  else if (isHome && op.replacementPageId && op.replacementPageId !== page.id && own(state.pages, op.replacementPageId)) dropHeaderLinks(state, page.id, op.replacementPageId);
  const all = pageLinkUses(state, page.id);
  // Page lists' cards for this page go with it; every other link is pointed at the replacement.
  const cards = all.filter((u) => u.card);
  const uses = all.filter((u) => !u.card);
  const refs = uses.length;
  if (op.replacementPageId && !own(state.pages, op.replacementPageId)) fail('The replacement page does not exist.');
  if (op.replacementPageId === page.id) fail('The replacement must be a different page.');
  if (refs && !op.replacementPageId && !op.newHome)
    throw new EngineError('VALIDATION_FAILED', `${refs} link${refs === 1 ? '' : 's'} point to "${page.title}". Choose a replacement page for them.`, { references: refs });
  // A synced entry's links are its source's: pointed elsewhere here, the next sync would bring back one going nowhere.
  refuseSyncedHolders(state, uses, `"${page.title}"`);
  if (op.sectionReplacements?.length && !op.replacementPageId) fail('Sections for links can only be chosen on a replacement page.');
  // The cards go first: a section on the replacement page that only they kept showing is gone for the links too.
  for (const { card } of cards) {
    const at = card!.items.indexOf(card!.item);
    if (at >= 0) card!.items.splice(at, 1);
  }
  // Sections are looked up before anything else moves: the replacement page's IDs do not depend on the page going.
  const section = op.replacementPageId ? sectionsOnReplacement(state, page, op.replacementPageId, uses, op.sectionReplacements) : null;
  // The new blank Home, made in the removed Home's place: every link and kept address follows to it, at its top.
  const blank = op.newHome ? blankHome(state) : undefined;
  const heir = op.replacementPageId ?? blank?.id;
  if (blank) {
    for (const { link } of uses) {
      link.target = blank.id;
      delete link.anchor;
    }
  } else if (isHome) {
    // The page replacing Home moves to "/". Its old address is not kept: this removes a page, it moves none.
    // Home is never a draft, so the first published page takes over unless another is chosen.
    const next = op.replacementPageId ?? state.site.pageOrder.find((id) => id !== page.id && state.pages[id]?.draft !== true);
    if (!next) fail('Every other page is a draft. Publish one before removing the Home page, or leave a new blank Home page.');
    if (state.pages[next].draft === true) fail(`"${state.pages[next].title}" is a draft and cannot become the Home page. Publish it first, or choose a published page.`);
    dropAddress(state, state.pages[next].route, { pageId: next });
    state.pages[next].route = '/';
    state.site.homePageId = next;
  }
  if (op.replacementPageId && section)
    for (const { link } of uses) {
      link.target = op.replacementPageId;
      const anchor = link.anchor ? section(link.anchor) : '';
      if (anchor) link.anchor = anchor;
      else delete link.anchor;
    }
  // Old addresses kept for the removed page follow its links to the replacement, or go with it: those exports delivered
  // for it that it has left too (see shared/published), which name no page once it is gone.
  const left = keptPublishedAddresses(state).filter((r) => r.pageId === page.id);
  if (heir && left.length) state.site.redirects = [...(Array.isArray(state.site.redirects) ? state.site.redirects : []), ...left];
  if (Array.isArray(state.site.redirects)) {
    state.site.redirects = state.site.redirects.flatMap((r) => (r.pageId !== page.id ? [r] : heir ? [{ ...r, pageId: heir }] : []));
    if (!state.site.redirects.length) delete state.site.redirects;
  }
  // Its translations stay linked to each other; they are never handed to the replacement page.
  delete state.pages[page.id];
  leaveTranslations(state, page);
  // Its starter mark goes with it (#3097): a removed page leaves no reference behind.
  const marks = state.manifest.starterPages;
  if (marks && typeof marks === 'object' && Object.hasOwn(marks, page.id)) {
    delete marks[page.id];
    if (!Object.keys(marks).length) delete state.manifest.starterPages;
  }
  // The blank Home stands where the removed Home stood in the list.
  state.site.pageOrder = state.site.pageOrder.flatMap((id) => (id !== page.id ? [id] : blank ? [blank.id] : []));
  // Where each removed card was, for the change summary: what this removal did, not what the batch started with.
  return { ...(cards.length ? { removedCards: cards.map((u) => u.where) } : {}), ...(blank ? { newHomePageId: blank.id } : {}) };
}

/**
 * An empty, published Home page at "/" with the header and footer shown, made Home in place of the Home page being
 * removed. No kept address can use "/", so there is none to claim.
 */
function blankHome(state: ProjectState): PageDoc {
  const id = newId('pg');
  const page: PageDoc = { schemaVersion: SCHEMA_VERSION, id, title: 'Home', route: '/', seo: {}, showHeader: true, showFooter: true, rootIds: [], nodes: {} };
  state.pages[id] = page;
  state.site.homePageId = id;
  return page;
}

export type { RouteMove };

/** What making a page Home changes: the addresses that move, and the old address kept working, if any. */
export type HomeChange = { moved: RouteMove[]; kept?: string };

/**
 * Make `pageId` the Home page. It moves to "/" and the previous Home page moves to an address of its own. With
 * `keepOldAddress`, the page's old address keeps working and sends visitors on, so old links and bookmarks still
 * reach it. That address is kept before the previous Home's is chosen, so the previous Home can never take it.
 */
function pageSetHome(state: ProjectState, pageId: string, keepOldAddress: boolean, atStart?: ReadonlySet<string>): HomeChange {
  const page = own(state.pages, pageId) ?? fail(`Page "${pageId}" does not exist.`);
  if (state.site.homePageId === pageId) return { moved: [] };
  if (page.draft === true) fail(`"${page.title}" is a draft. Publish it before making it the Home page.`);
  const old = own(state.pages, state.site.homePageId);
  const vacated = page.route;
  const moved: RouteMove[] = [{ pageId, from: vacated, to: '/' }];
  page.route = '/';
  state.site.homePageId = pageId;
  // Only an exported address the page was served at when the batch began, as a move keeps (see movePages).
  const keep = keepOldAddress && (!atStart || atStart.has(vacated.toLowerCase())) && !validateRoute(vacated) && wasPublishedFor(state, vacated, pageId);
  if (keep) state.site.redirects = [...(Array.isArray(state.site.redirects) ? state.site.redirects : []), { from: vacated, pageId }];
  // Told not to keep it, it stays gone, however the page leaves Home later.
  else if (!keepOldAddress) dropAddress(state, vacated, { pageId });
  if (old) {
    // Home was published whatever its document said: it stays published at its new address.
    delete old.draft;
    const from = old.route;
    old.route = autoRoute(state, old.title, 'previous-home', old.id);
    claimRoute(state, old.route);
    moved.push({ pageId: old.id, from, to: old.route });
  }
  return keep ? { moved, kept: vacated } : { moved };
}

/** What making `pageId` Home would change, without changing anything. */
export function planHomeChange(state: ProjectState, pageId: string, keepOldAddress: boolean): HomeChange {
  const draft: ProjectState = { ...state, site: clone(state.site), pages: Object.fromEntries(Object.entries(state.pages).map(([id, p]) => [id, { ...p }])) };
  return pageSetHome(draft, pageId, keepOldAddress);
}

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

/** What a basic element starts with besides its kind: its text, a divider's shape, and a badge's or divider's icon. */
type PrimitiveStart = Pick<Op<'node.insert'>, 'text' | 'shape' | 'icon'>;

/** An icon named for a basic element: one of the bundled icons or a library SVG (#2112), or none when the name is empty. */
function startIcon(state: ProjectState, icon: string | undefined): string | undefined {
  const name = icon?.trim();
  if (!name) return undefined;
  const problem = iconProblem(state, name);
  if (problem) fail(problem);
  return name;
}

/**
 * A basic element as it is inserted: the node itself first, then any nodes inside it (a badge's icon and label, a
 * figure's image and caption), each with an ID of its own.
 */
function primitiveNode(state: ProjectState, kind: NonNullable<Op<'node.insert'>['primitive']>, start: PrimitiveStart = {}): GraphNode[] {
  const id = newId('n');
  const space = (t: string) => ({ token: t });
  const { text } = start;
  // A badge's and a figure's site styles: those the site's theme (or its own tokens) declare, of a kind the property
  // takes, so a theme without one, or with one of another kind, still takes them, with the rest of their styles.
  let groups: Map<string, string> | undefined;
  const declared = <T extends Record<string, unknown>>(styles: T): T => {
    groups ??= new Map(declaredTokens(state).map((t) => [t.id, t.group]));
    const known = groups;
    const fits = (prop: string, v: unknown) => {
      if (!v || typeof v !== 'object' || !('token' in v)) return true;
      const group = known.get((v as { token: string }).token);
      const want = Object.hasOwn(STYLE_PROP_MAP, prop) ? STYLE_PROP_MAP[prop].tokenGroup : undefined;
      const takes: readonly string[] = Array.isArray(want) ? want : want === undefined ? [] : [want];
      return group !== undefined && takes.includes(group);
    };
    return Object.fromEntries(Object.entries(styles).filter(([prop, v]) => fits(prop, v))) as T;
  };
  if (start.shape !== undefined && kind !== 'divider') fail('Only a divider has a shape.');
  if (start.icon !== undefined && kind !== 'badge' && !(kind === 'divider' && start.shape === 'icon')) fail('Only a badge, or a divider of shape "icon", starts with an icon.');
  switch (kind) {
    case 'container':
      return [{ id, kind: 'element', tag: 'div', children: [], styles: { base: { layout: 'stack', gap: space('space.md'), paddingBlock: space('space.lg') } } }];
    case 'stack':
      return [{ id, kind: 'element', tag: 'div', children: [], styles: { base: { layout: 'stack', gap: space('space.md') } } }];
    case 'row':
      return [{ id, kind: 'element', tag: 'div', children: [], styles: { base: { layout: 'row', gap: space('space.md'), wrap: true, align: 'center' } } }];
    case 'grid':
      return [{ id, kind: 'element', tag: 'div', children: [], styles: { base: { layout: 'grid', columns: 1, gap: space('space.lg') }, desktop: { columns: 3 } } }];
    case 'heading':
      return [{ id, kind: 'text', tag: 'h2', text: text ?? ELEMENT_STUBS.heading, styles: { base: { textStyle: space('text.h2') } } }];
    case 'paragraph':
      return [{ id, kind: 'text', tag: 'p', text: text ?? ELEMENT_STUBS.paragraph, styles: { base: { textStyle: space('text.body') } } }];
    case 'richtext':
      return [{ id, kind: 'text', tag: 'div', rich: true, text: normalizeRichText(text ?? ELEMENT_STUBS.paragraph, state, 'Rich text'), styles: { base: { textStyle: space('text.body') } } }];
    case 'slot':
    case 'repeat':
      fail(`A ${kind} needs a component definition and "bind".`);
    case 'image':
      return [{ id, kind: 'image', image: { assetId: null, alt: '' }, styles: { base: { radius: space('radius.md') } } }];
    case 'button':
      return [{ id, kind: 'link', link: { type: 'none', target: '' }, label: text ?? ELEMENT_STUBS.button, appearance: 'primary' }];
    case 'icon':
      return [{ id, kind: 'icon', icon: 'sparkles', styles: { base: { color: space('color.brand'), fontSize: '1.5rem' } } }];
    case 'divider': {
      const shape = start.shape ?? 'line';
      if (shape === 'line') return [{ id, kind: 'divider' }];
      // Drawn in the text color around it until the author picks another, so it shows on whatever background the
      // section it sits in has.
      const icon = startIcon(state, start.icon);
      return [{ id, kind: 'divider', shape, ...(icon ? { icon } : {}) }];
    }
    case 'badge': {
      // A pill that sits in a line of text as well as above a heading: inline, as wide as its label.
      const icon = startIcon(state, start.icon);
      const label: GraphNode = { id: newId('n'), kind: 'text', tag: 'span', text: text ?? ELEMENT_STUBS.badge, name: 'Label', styles: { base: declared({ textStyle: space('text.eyebrow') }) } };
      const lead: GraphNode[] = icon ? [{ id: newId('n'), kind: 'icon', icon, styles: { base: { fontSize: '1em' } } }] : [];
      const styles = {
        base: declared({
          layout: 'row',
          align: 'center',
          gap: space('space.2xs'),
          width: 'fit',
          maxWidth: '100%',
          paddingBlock: space('space.2xs'),
          paddingInline: space('space.sm'),
          radius: space('radius.pill'),
          background: space('color.surface-alt'),
          color: space('color.text'),
          customCss: 'display: inline-flex'
        })
      };
      return [{ id, kind: 'element', tag: 'span', name: 'Badge', children: [...lead.map((n) => n.id), label.id], styles }, ...lead, label];
    }
    case 'figure': {
      const image: GraphNode = { id: newId('n'), kind: 'image', image: { assetId: null, alt: '' }, styles: { base: declared({ radius: space('radius.md') }) } };
      // An empty caption leaves it out; one can be added (or removed) later like any text.
      const caption: GraphNode[] =
        text === '' ? [] : [{ id: newId('n'), kind: 'text', tag: 'figcaption', name: 'Caption', text: text ?? ELEMENT_STUBS.caption, styles: { base: declared({ textStyle: space('text.small'), color: space('color.muted') }) } }];
      const children = [image.id, ...caption.map((n) => n.id)];
      return [{ id, kind: 'element', tag: 'figure', name: 'Figure', children, styles: { base: declared({ layout: 'stack', gap: space('space.xs') }) } }, image, ...caption];
    }
  }
}

function insertionList(tree: NodeTree, parentId: string | null | undefined, slot: string | undefined, state: ProjectState): string[] {
  if (!parentId) return tree.rootIds;
  const parent = getNode(tree, parentId);
  if (parent.kind === 'element' || parent.kind === 'repeat') {
    if (slot) fail('Elements do not have slots.');
    return parent.children;
  }
  // Inside a slot outlet of a design: its fallback, shown while a placement leaves that slot empty.
  if (parent.kind === 'slot') {
    if (slot) fail('A slot’s fallback content has no slots of its own.');
    // A list damaged by hand shows nothing (validation reports it): new content starts it again.
    if (!Array.isArray(parent.children) || parent.children.some((c) => typeof c !== 'string')) parent.children = [];
    return parent.children;
  }
  if (parent.kind === 'instance') {
    const def = state.components[parent.definitionId];
    const slots = Object.keys(def?.slots ?? {});
    if (!slots.length) fail(`"${def?.name ?? 'This component'}" has no slots. Insert before or after it instead.`);
    const name = slot ?? slots[0];
    if (!slots.includes(name)) fail(`Unknown slot "${name}". Slots: ${slots.join(', ')}.`);
    parent.slots ??= {};
    // A list damaged by hand holds nothing that can be shown (validation reports it): new content starts it again.
    if (!Array.isArray(parent.slots[name])) parent.slots[name] = [];
    return parent.slots[name];
  }
  fail(`Cannot insert inside a ${parent.kind} node.`);
}

/** The placement and slot a child list belongs to, when it is one of a placement's slots. */
function slotAt(tree: NodeTree, parentId: string | null | undefined, list: string[]): { inst: InstanceNode; slot: string } | null {
  const parent = parentId && Object.hasOwn(tree.nodes, parentId) ? tree.nodes[parentId] : undefined;
  if (parent?.kind !== 'instance') return null;
  const slot = Object.keys(parent.slots ?? {}).find((k) => parent.slots![k] === list);
  return slot === undefined ? null : { inst: parent, slot };
}

/**
 * Content about to land in `list`: what its slot shows now (for the limit check after the edit), and a check to run
 * once it has landed that refuses content the slot does not take, or more than it holds. Lists that are no slot pass.
 */
function slotLanding(state: ProjectState, owner: OwnerRef, tree: NodeTree, parentId: string | null | undefined, list: string[]): (added: string[]) => void {
  const at = slotAt(tree, parentId, list);
  if (!at) return () => {};
  const design = owner.kind === 'component' ? state.components[owner.id] : undefined;
  const decl = slotDecl(state, at.inst, at.slot);
  const before = decl ? slotFill(state, tree, list, decl, design).count : 0;
  return (added) => {
    const problem = slotLandingProblem(state, tree, at.inst, at.slot, added, before, design);
    if (problem) fail(problem);
  };
}

function nodeInsert(state: ProjectState, op: Op<'node.insert'>): OpResult {
  const tree = editableTree(state, op.owner);
  if (op.newNodeId && Object.hasOwn(tree.nodes, op.newNodeId)) fail(`Node "${op.newNodeId}" already exists.`);
  const list = insertionList(tree, op.parentId, op.slot, state);
  const settled = settledRoot(tree);
  if (op.owner.kind === 'component' && list === tree.rootIds) {
    if (settled) fail('Insert inside the component, not beside its root.');
    if (!op.primitive || !HOLDERS.has(op.primitive)) fail(UNSETTLED);
  }
  const landed = slotLanding(state, op.owner, tree, op.parentId, list);
  let nodes: GraphNode[];
  if ((op.shape !== undefined || op.icon !== undefined) && (!op.primitive || op.primitive === 'slot' || op.primitive === 'repeat')) fail('Only a divider has a shape, and only a badge or a divider of shape "icon" starts with an icon.');
  if ((op.query !== undefined || op.archive || op.entryList !== undefined) && (op.primitive !== 'repeat' || op.bind !== undefined)) fail('A query (the archive page\'s entries, or an entry\'s list field) is what a collection loop repeats: insert a "repeat" with it, and no "bind".');
  if (op.primitive === 'repeat' && (op.query !== undefined || op.archive || op.entryList !== undefined)) {
    // A collection loop shows entries anywhere: a page, the header or footer, a layout or a component's design. A
    // repeat over an entry's list field, only in a collection's layout.
    nodes = [loopNode(state, op.owner, { query: op.query, archive: op.archive, entryList: op.entryList })];
  } else if (op.primitive === 'slot' || op.primitive === 'repeat') {
    nodes = [structuralNode(state, op.owner, op.primitive, op.bind)];
  } else if (op.primitive) {
    nodes = primitiveNode(state, op.primitive, { text: op.text, shape: op.shape, icon: op.icon });
    // A paragraph or span container holds only inline content, so text inserted there is inline text.
    const text = nodes[0];
    const holder = op.parentId && Object.hasOwn(tree.nodes, op.parentId) ? tree.nodes[op.parentId] : undefined;
    // Content placed in a component without naming a slot goes in its first one (see insertionList).
    const slot = op.slot ?? (holder?.kind === 'instance' ? Object.keys(state.components[holder.definitionId]?.slots ?? {})[0] : undefined);
    if (text.kind === 'text' && !text.rich && op.parentId && insertsInline(state, op.owner, op.parentId, slot)) text.tag = 'span';
  } else {
    let def: ComponentDefinition;
    if (op.definitionId) def = state.components[op.definitionId] ?? fail(`Component definition "${op.definitionId}" is not installed.`);
    else if (op.componentId) {
      // Always the active theme's implementation (older theme definitions may be retained for existing uses).
      def = state.components[installComponent(state, op.componentId)];
    } else fail('node.insert needs componentId, definitionId or primitive.');
    if (def.category === 'shell') fail('Header and footer are shared across pages and cannot be inserted.');
    if (op.owner.kind === 'component' && (def.id === op.owner.id || dependsOn(state, def.id, op.owner.id))) fail('A component cannot contain itself.');
    const chosen: Record<string, string> = {};
    if (op.variant) {
      const found = variantOption(def, op.variant);
      chosen[found.axis] = found.id;
    }
    for (const [axis, id] of Object.entries(op.variants ?? {})) chosen[axis] = variantOption(def, id, axis).id;
    const inst = makeInstance(def, {}, chosen);
    if (op.props) {
      for (const [k, v] of Object.entries(op.props)) {
        const schema = def.properties[k];
        if (!schema) fail(`"${def.name}" has no property "${k}". Properties: ${Object.keys(def.properties).join(', ')}.`);
        inst.props[k] = normalizePlacedProp(def, k, schema, v, state, `${def.name} → ${schema.label}`);
      }
      // Every field of a new form is new, so each gets a key of its own unless its name already decides one.
      if (Array.isArray(inst.props.fields) && 'fields' in op.props && namesFormFields(def)) inst.props.fields = settleFormKeys([], inst.props.fields as ListItem[], new Set(), formDefaults(def));
    }
    // A section placed once Site details has the business's details shows them where its design shows the samples;
    // the values the insert gives are the placement's own.
    if (op.owner.kind !== 'component') fillBusinessDetails(state, op.owner, inst, op.props);
    nodes = [inst];
  }
  // The editor names the node it inserts when the same batch goes on to fill it (an image and its picture).
  if (op.newNodeId) nodes[0].id = op.newNodeId;
  for (const n of nodes) tree.nodes[n.id] = n;
  const index = op.index === undefined ? list.length : Math.min(op.index, list.length);
  list.splice(index, 0, nodes[0].id);
  landed([nodes[0].id]);
  if (op.owner.kind === 'component' && !settled) followRoot(state.components[op.owner.id]);
  return { nodeId: nodes[0].id };
}

/**
 * Insert one of a theme's patterns where Insert puts a section or element: its nodes placed as new content, the
 * components it uses installed from the theme that ships it, its sample pictures shown once they are in the library.
 */
function patternInsert(state: ProjectState, op: Op<'pattern.insert'>): OpResult {
  if (op.owner.kind === 'shell') fail('Patterns go on a page. The shared header and footer are edited where they are.');
  const tree = editableTree(state, op.owner);
  const list = insertionList(tree, op.parentId, op.slot, state);
  if (op.owner.kind === 'component' && list === tree.rootIds) fail('Insert inside the component, not beside its root.');
  const pack = contentPack(state, op.packId);
  const pattern = findPattern(pack, op.patternId);
  const pageTitle = op.owner.kind === 'page' ? own(state.pages, op.owner.id)?.title : undefined;
  const placed = placeTree(state, pack, pattern.tree, { owner: op.owner, siteName: state.site.name, pageTitle }, `Pattern ${pattern.name}`);
  if (op.owner.kind === 'component')
    for (const n of Object.values(placed.nodes)) if (n.kind === 'instance' && (n.definitionId === op.owner.id || dependsOn(state, n.definitionId, op.owner.id))) fail('A component cannot contain itself.');
  const landed = slotLanding(state, op.owner, tree, op.parentId, list);
  Object.assign(tree.nodes, placed.nodes);
  const index = op.index === undefined ? list.length : Math.min(op.index, list.length);
  list.splice(index, 0, ...placed.rootIds);
  landed(placed.rootIds);
  return { nodeId: placed.rootIds[0], nodeIds: placed.rootIds };
}

/**
 * Show a placement as another design where it is (#374): its node, position, anchor and name stay, and its content
 * moves to the new design's properties by name and meaning (see swap.ts). Content with no place there is refused
 * unless `allowDrops` says to let it go.
 */
function instanceSwap(state: ProjectState, op: Op<'instance.swapComponent'>): OpResult {
  const { node, def, tree } = instanceTarget(state, op.owner, op.nodeId);
  if ((op.componentId === undefined) === (op.definitionId === undefined)) fail('instance.swapComponent needs either componentId or definitionId.');
  const found = swapTarget(state, op) ?? fail(op.definitionId !== undefined ? `Component definition "${op.definitionId}" is not installed.` : `The theme has no component "${op.componentId}".`);
  if (op.owner.kind === 'component' && (found.id === op.owner.id || dependsOn(state, found.id, op.owner.id))) fail('A component cannot contain itself.');
  // Planned against the definition as installed, with the components it places: a refusal leaves the batch's copy, never the project.
  const target = op.componentId !== undefined ? state.components[installComponent(state, op.componentId)] : found;
  const plan = planSwap(state, op.owner, tree, node, target);
  if (plan.problems.length) fail(plan.problems[0]);
  if (plan.dropped.length && !op.allowDrops) {
    const lost = plan.dropped.map((d) => (d.reason ? `${d.label} (${d.reason})` : d.label));
    fail(`Changing “${node.name ?? def.name}” to “${target.name}” would drop ${lost.join('; ')}: the new design has no place for ${lost.length === 1 ? 'it' : 'them'}. Pick another design, or remove that content first if it should go.`);
  }
  // A form's fields keep the keys their answers were sent under, and fields new to the form get keys of their own.
  if (namesFormFields(target) && Array.isArray(plan.props.fields))
    plan.props.fields = settleFormKeys(namesFormFields(def) ? oldFormFields(def, node) : [], plan.props.fields as ListItem[], new Set(), formDefaults(target));
  node.definitionId = target.id;
  node.props = plan.props;
  if (plan.anchor) node.anchor = plan.anchor;
  if (plan.variants) node.variants = plan.variants;
  else delete node.variants;
  if (plan.overrides) node.overrides = plan.overrides;
  else delete node.overrides;
  if (plan.itemOverrides) node.itemOverrides = plan.itemOverrides;
  else delete node.itemOverrides;
  if (plan.slots) node.slots = plan.slots;
  else delete node.slots;
  if (plan.listSources) node.listSources = plan.listSources;
  else delete node.listSources;
  if (!plan.keepAppear) delete node.appear;
  // Its lift direction and wait stay only where the new component places each.
  const takes = entranceModifiers(state, state.components[node.definitionId]);
  if (!takes.from) delete node.appearFrom;
  if (!takes.delay) delete node.appearDelay;
  // A form's tool name and description stay with it when it becomes another form, and go when it becomes something else.
  if (!isWebMcpForm(target)) delete node.webmcp;
  // So do the questions that take their choices from a collection: those the new form still asks, as dropdowns or
  // single choices, keep where their choices come from; the rest go with the old design.
  if (!takesChoiceSources(target) || isBinding(node.props.fields)) delete node.choiceSources;
  else pruneChoiceSources(node, Array.isArray(node.props.fields) ? (node.props.fields as ListItem[]) : []);
  // Text kept through a site rename or a change of its details names the old design's fields: the new one follows.
  delete node.keepsText;
  return { nodeId: node.id, from: node.name ?? def.name, definitionId: target.id, kept: plan.kept.map((k) => k.to), dropped: plan.dropped.map((d) => d.label), restyled: plan.restyled };
}

/** A form placement's fields as it sends them: its own list, or the one its design gives every placement. */
function oldFormFields(def: ComponentDefinition, node: InstanceNode): ListItem[] {
  if (Array.isArray(node.props.fields)) return node.props.fields as ListItem[];
  const schema = def.properties.fields;
  return schema?.type === 'list' && Array.isArray(schema.default) ? schema.default : [];
}

/** Slots and repeats belong to component definitions: a slot renders a declared slot, a repeat a list property. */
function structuralNode(state: ProjectState, owner: OwnerRef, kind: 'slot' | 'repeat', bind: string | undefined): GraphNode {
  if (owner.kind !== 'component') fail(`A ${kind} can only be added while editing a component definition.`);
  const def = state.components[owner.id];
  if (!bind) fail(kind === 'slot' ? 'Name the slot to render with "bind".' : 'Name the list property to repeat with "bind".');
  if (kind === 'slot') {
    if (!own(def.slots ?? {}, bind)) fail(`"${def.name}" has no slot "${bind}". Declare it with component.setSlot first.`);
    if (Object.values(def.tree!.nodes).some((n) => n.kind === 'slot' && n.slot === bind)) fail(`The "${bind}" slot is already placed in this design.`);
    return { id: newId('n'), kind: 'slot', slot: bind };
  }
  const schema = own(def.properties, bind);
  if (schema?.type !== 'list') fail(`"${bind}" is not a list property of "${def.name}".`);
  // A repeat renders no element of its own, so it has no styles: the container around it lays out its items.
  return { id: newId('n'), kind: 'repeat', list: { $prop: bind }, children: [] };
}

/** Whether component `defId` renders `targetId` somewhere inside it, directly or through the components it holds, so
 *  `defId` cannot be inserted into `targetId`. */
export function dependsOn(state: ProjectState, defId: string, targetId: string, seen = new Set<string>()): boolean {
  if (seen.has(defId)) return false;
  seen.add(defId);
  const def = state.components[defId];
  // Code that imports another component's file renders it, whatever it declares.
  if (def?.kind === 'code') for (const other of Object.values(state.components)) if (codeImports(state, def, other.id) && (other.id === targetId || dependsOn(state, other.id, targetId, seen))) return true;
  // Code converted from a managed component still imports what that design used.
  const tree = def?.tree ?? (def?.provenance?.forkedFrom ? state.components[def.provenance.forkedFrom]?.tree : undefined);
  if (!tree) return false;
  for (const n of Object.values(tree.nodes)) {
    if (n.kind === 'instance' && (n.definitionId === targetId || dependsOn(state, n.definitionId, targetId, seen))) return true;
  }
  return false;
}

/**
 * A managed definition renders through its one root: the generator gives `rootIds[0]` the component's classes, its
 * anchor and its variant rules, so nothing may replace it, move it or stand beside it.
 */
const ROOT_IS_COMPONENT = (what: string) => `This is the component itself, so it cannot be ${what}. Change what is inside it instead.`;

/*
 * A definition without its one root (see `settledRoot`) can have its top level put right, and only that: an element
 * that holds others inserted there, the top level reordered, and the old roots (the first included) moved into it or
 * removed.
 */

/** The elements that can hold a design's old top-level elements while it is put right. */
const HOLDERS: ReadonlySet<string> = new Set(['container', 'stack', 'row', 'grid']);
const UNSETTLED = 'This design has no single top-level element yet. Insert a container at the top level to hold the others, then move them into it.';

/** The definition's `root` part is its first top-level element, whichever that is while its top level is put right. */
function followRoot(def: ComponentDefinition) {
  const first = def.tree?.rootIds[0];
  if (first && def.parts.root && def.parts.root.nodeId !== first) def.parts.root = { ...def.parts.root, nodeId: first };
}

/** In definition editing, parts and variant rules for removed elements go with them (the root part stays: it follows the root). */
function dropRemovedFromDesign(state: ProjectState, def: ComponentDefinition, removed: ReadonlySet<string>) {
  for (const [pid, part] of Object.entries(def.parts))
    if (pid !== 'root' && removed.has(part.nodeId)) {
      delete def.parts[pid];
      dropPartOverrides(state, def.id, pid);
    }
  for (const { option: v } of variantOptions(def)) for (const nid of Object.keys(v.styles ?? {})) if (removed.has(nid)) delete v.styles![nid];
}

function removeNode(tree: NodeTree, nodeId: string) {
  const info = findParent(tree, nodeId) ?? fail(`Node "${nodeId}" is not attached.`);
  info.list.splice(info.index, 1);
  for (const id of subtreeIds(tree, nodeId)) delete tree.nodes[id];
}

function nodeMove(state: ProjectState, op: Op<'node.move'>): OpResult {
  const tree = editableTree(state, op.owner);
  getNode(tree, op.nodeId);
  if (op.parentId && subtreeIds(tree, op.nodeId).includes(op.parentId)) fail('Cannot move a node inside itself.');
  const info = findParent(tree, op.nodeId) ?? fail('Node is not attached.');
  const def = op.owner.kind === 'component' ? state.components[op.owner.id] : undefined;
  const settled = settledRoot(tree);
  if (def && settled && tree.rootIds[0] === op.nodeId) fail(ROOT_IS_COMPONENT('moved'));
  const target = insertionList(tree, op.parentId, op.slot, state);
  // Until the design has its one root, its top level can be reordered, but nothing more can join it.
  if (def && target === tree.rootIds && (settled || info.list !== tree.rootIds)) fail(settled ? 'Move it inside the component, not beside its root.' : UNSETTLED);
  // Only what shows list items, or repeats one, depends on the repeat around it.
  const listed = def ? subtreeIds(tree, op.nodeId).filter((id) => tree.nodes[id].kind === 'repeat' || showsItemField(tree.nodes[id])) : [];
  const listsBefore = def ? new Map(listed.map((id) => [id, enclosingRepeatProp(def, id)])) : undefined;
  // A move within one slot changes nothing it holds; into another, the slot must take it.
  const landed = target === info.list ? () => {} : slotLanding(state, op.owner, tree, op.parentId, target);
  // In the shared header or footer, what moves keeps showing in the language it showed in (shared/shell-languages.ts).
  const language = op.owner.kind === 'shell' ? shellLanguage(own(tree.nodes, shellRootOf(tree, op.nodeId) ?? '')) : undefined;
  info.list.splice(info.index, 1);
  target.splice(Math.min(op.index, target.length), 0, op.nodeId);
  if (op.owner.kind === 'shell') markShellRoots(tree, target === tree.rootIds ? [op.nodeId] : [], language, [op.nodeId]);
  landed([op.nodeId]);
  if (def && listsBefore) checkMovedItemFields(state, def, listsBefore);
  if (def && !settled) followRoot(def);
  return {};
}

/** A run of side-by-side siblings named in any order: their list, where it starts, and the nodes in list order. */
interface SiblingRun {
  parentId: string | null;
  list: string[];
  start: number;
  ids: string[];
}

/**
 * The siblings a wrap or an ungroup acts on (`verb`: "wrapped", "ungrouped"): each named once, all in one list, with
 * nothing between them. A page's (or layout's, or the shared header's) top level holds its sections, which are not
 * wrapped or ungrouped there.
 */
function siblingRun(tree: NodeTree, owner: OwnerRef, ids: readonly string[], verb: string): SiblingRun {
  if (new Set(ids).size !== ids.length) fail('Name each element once.');
  const at = ids.map((id) => {
    getNode(tree, id);
    return findParent(tree, id) ?? fail(`Node "${id}" is not attached.`);
  });
  const { list, parentId } = at[0];
  if (at.some((p) => p.list !== list)) fail(`Only elements side by side in one place can be ${verb} together. Pick elements that share a parent.`);
  const indexes = at.map((p) => p.index).sort((a, b) => a - b);
  if (indexes[indexes.length - 1] - indexes[0] + 1 !== indexes.length) fail(`Only elements next to each other can be ${verb} together. Pick a run of them with nothing between.`);
  if (owner.kind !== 'component' && list === tree.rootIds) fail(`Sections at the top of a ${owner.kind === 'template' ? 'layout' : owner.kind === 'shell' ? 'header or footer' : 'page'} can’t be ${verb}. Pick elements inside a section.`);
  return { parentId, list, start: indexes[0], ids: indexes.map((i) => list[i]) };
}

/**
 * Wrap siblings in a new Stack, Row or Grid where they are, in one step: the container takes their place, so a slot
 * that holds them holds it (what the slot showed is measured first, so replacing two with one never counts three), and
 * what they show of a repeat's items stays in that repeat. A component's own root stays its root.
 */
function nodeWrap(state: ProjectState, op: Op<'node.wrap'>): OpResult {
  const tree = editableTree(state, op.owner);
  const def = op.owner.kind === 'component' ? state.components[op.owner.id] : undefined;
  const settled = settledRoot(tree);
  const run = siblingRun(tree, op.owner, op.nodeIds, 'wrapped');
  if (def && settled && run.list === tree.rootIds) fail(ROOT_IS_COMPONENT('wrapped'));
  const parent = run.parentId !== null && Object.hasOwn(tree.nodes, run.parentId) ? tree.nodes[run.parentId] : undefined;
  const hides = def && parent?.kind === 'element' && parent.collapseEmpty;
  for (const id of run.ids) {
    const n = tree.nodes[id];
    const name = `“${displayName(state, n, def)}”`;
    if (choosesState(n)) fail(`${name} is one of the buttons that choose what the component shows (its tabs), which are known by the list holding them, so it can’t be wrapped.`);
    // Items enter in turn as the list's own children: one inside a container would enter on its own.
    if (parent?.kind === 'repeat' && parent.appearStagger) fail(`${name} is an item of a list whose items enter in turn, which a container around it would stop, so it can’t be wrapped.`);
    // A list, or what hides with it, is where the editor shows where its images go while it is empty: a container
    // between it and a group that hides too would hide that.
    const list = n.kind === 'repeat' || (n.kind === 'element' && n.collapseEmpty && n.children.some((c) => tree.nodes[c]?.kind === 'repeat'));
    if (hides && list) fail(`${name} is a list, or hides while its list is empty, inside a group that hides when empty too, so it can’t be wrapped there.`);
  }
  const landed = slotLanding(state, op.owner, tree, run.parentId, run.list);
  const wrapper = primitiveNode(state, op.primitive)[0] as ElementNode;
  wrapper.children = run.ids;
  // Inside a group that hides when everything in it is hidden, the new container hides with what it holds, so the group
  // still hides (and a list's placeholder for its images moves to it).
  // A collection's layout hides its containers the same way (by the entry's own values).
  if ((def || (op.owner.kind === 'template' && !loopMembers(tree).has(parent?.id ?? ''))) && parent?.kind === 'element' && parent.collapseEmpty) wrapper.collapseEmpty = true;
  tree.nodes[wrapper.id] = wrapper;
  run.list.splice(run.start, run.ids.length, wrapper.id);
  landed([wrapper.id]);
  // An older design's top level, wrapped whole, has its one root.
  if (def && !settled) followRoot(def);
  return { nodeId: wrapper.id };
}

/** A button that picks one option of a choice the component shows (a tab), known by the list that holds exactly those buttons. */
const choosesState = (n: GraphNode | undefined) => n?.kind === 'link' && n.stateAction?.op === 'set' && typeof n.stateAction.value === 'string';

/**
 * Why a node can't be ungrouped, or null when it is a plain container: one that only lays out what it holds, so taking
 * it away loses nothing but its own layout and styles (hiding when empty among them: what it held hides by itself). One
 * that links, shows under a condition, has an entrance, is jumped to, is named for assistive technology, or gives its
 * content meaning by its tag does more, and so does a component's part or a node its variants style (every placement
 * styles those), one hiding while a list inside it is empty (the editor shows where the list's images go there), and a
 * detached node that keeps its design's option classes (the theme colours what it holds by them).
 */
function unwrapProblem(state: ProjectState, def: ComponentDefinition | undefined, tree: NodeTree, n: GraphNode): string | null {
  const name = `“${displayName(state, n, def)}”`;
  if (n.kind === 'instance') return `${name} is a component. Use Detach component to turn it into elements first.`;
  if (n.kind === 'repeat') return `${name} shows what it holds once per list item, so it can’t be ungrouped.`;
  if (n.kind !== 'element') return `${name} holds nothing to ungroup. Pick a Stack, Row, Grid or Container.`;
  if (!n.children.length) return `${name} is empty, so there is nothing to ungroup. Delete it instead.`;
  if (n.carousel) return `${name} is a carousel, so it can’t be ungrouped. Turn the carousel off first.`;
  if (isBinding(n.tag)) return `${name} takes its tag from a property, so it can’t be ungrouped.`;
  if (n.tag !== 'div') return `${name} is a ${n.tag} element, which gives what it holds its meaning, so it can’t be ungrouped. Change its tag to div first.`;
  if (n.link !== undefined || n.action !== undefined) return `${name} is a link or opens something when clicked, so it can’t be ungrouped. Remove its link first.`;
  if (n.when !== undefined || n.unless !== undefined) return `${name} shows only under a condition, which what it holds would lose, so it can’t be ungrouped. Remove the condition first.`;
  if (n.anchor) return `Links can jump to ${name} by its anchor “${n.anchor}”, so it can’t be ungrouped. Remove the anchor first.`;
  if (n.ariaLabel !== undefined) return `${name} has an accessible name, so it can’t be ungrouped. Remove it first.`;
  // What it holds would follow an outer group, or none, instead of this one.
  if (n.interactionGroup) return `${name} is an interaction group, whose hover and focus the elements inside it respond to, so it can’t be ungrouped. Turn the group off first.`;
  if (isAppearPreset(n.appear)) return `${name} has an entrance effect, which what it holds would lose, so it can’t be ungrouped. Remove the effect first.`;
  const held = n.children.map((c) => (Object.hasOwn(tree.nodes, c) ? tree.nodes[c] : undefined));
  // Hiding while the list inside it is empty is what shows the author where a list's images go meanwhile.
  if (n.collapseEmpty && held.some((c) => c?.kind === 'repeat')) return `${name} hides while the list inside it is empty, so it can’t be ungrouped. Turn off its hiding when empty first.`;
  // A list's category pills go just above the element holding it alone.
  if (held.some((c) => c?.kind === 'repeat' && !!c.filter)) return `${name} holds a list with category filter pills, which go just above it, so it can’t be ungrouped.`;
  if (held.some(choosesState)) return `${name} holds the buttons that choose what the component shows (its tabs), which are known by this list, so it can’t be ungrouped.`;
  // A detached design's option classes (its tone) are what the theme's colours inside it read, as variant styles are.
  const axes = Object.keys(n.detachedFrom?.options ?? {});
  if (axes.length) return `${name} keeps the “${axes[0]}” look of the component it was detached from, which what it holds takes its colors from, so it can’t be ungrouped.`;
  if (def) {
    const part = Object.values(def.parts).find((p) => p.nodeId === n.id);
    if (part) return `${name} is the “${part.label}” part of this component, which placements can style, so it can’t be ungrouped. Remove the part first.`;
    const variant = variantOptions(def).find(({ option }) => option.styles && Object.hasOwn(option.styles, n.id));
    if (variant) return `The “${variant.option.label}” variant styles ${name}, so it can’t be ungrouped. Remove those variant styles first.`;
  }
  return null;
}

/** The run of containers `nodeIds` names, when each can be ungrouped where it is (see unwrapProblem); fails otherwise. */
function ungroupable(state: ProjectState, owner: OwnerRef, tree: NodeTree, nodeIds: readonly string[]): SiblingRun {
  const def = owner.kind === 'component' ? state.components[owner.id] : undefined;
  const run = siblingRun(tree, owner, nodeIds, 'ungrouped');
  if (def && run.list === tree.rootIds) fail(settledRoot(tree) ? ROOT_IS_COMPONENT('ungrouped') : UNSETTLED);
  for (const id of run.ids) {
    const why = unwrapProblem(state, def, tree, tree.nodes[id]);
    if (why) fail(why);
  }
  return run;
}

/**
 * Why the containers `nodeIds` of `owner` can't be ungrouped, by what they are and where they sit, or null: what the
 * editor's menus offer, read without copying the project. Where what they hold lands (a slot's contract, nesting) is
 * checked by the edit itself.
 */
export function ungroupRefusal(state: ProjectState, owner: OwnerRef, nodeIds: readonly string[]): string | null {
  try {
    ungroupable(state, owner, getTree(state, owner), nodeIds);
    return null;
  } catch (e) {
    if (e instanceof EngineError) return e.message;
    throw e;
  }
}

/**
 * Ungroup plain containers side by side: what each holds takes its place, in order, and the container goes with its
 * own layout and styles. What they hold keeps its IDs, styles, bindings and repeat (a plain container is never one).
 * A slot that holds them must take what they held (measured as for a wrap). A component's own root is never ungrouped,
 * and its top level gains nothing.
 */
function nodeUnwrap(state: ProjectState, op: Op<'node.unwrap'>): OpResult {
  const tree = editableTree(state, op.owner);
  const run = ungroupable(state, op.owner, tree, op.nodeIds);
  const children = run.ids.flatMap((id) => (tree.nodes[id] as ElementNode).children);
  const landed = slotLanding(state, op.owner, tree, run.parentId, run.list);
  run.list.splice(run.start, run.ids.length, ...children);
  for (const id of run.ids) delete tree.nodes[id];
  landed(children);
  return { nodeId: children[0], nodeIds: children };
}

const KEEP_SHELL = 'The shared header and footer cannot be removed. Edit what they hold instead.';

/**
 * What a node deleted by removeKeepContent holds, in the order it takes the node's place: a container's children, or a
 * placement's slot content, slot by slot in the order its component declares them (the component's own design is not
 * the placement's to keep). Fails with why when the node holds nothing of its own, or what it holds can't do without it.
 */
function keptContent(state: ProjectState, owner: OwnerRef, def: ComponentDefinition | undefined, tree: NodeTree, n: GraphNode, at: ParentInfo): string[] {
  const name = `“${displayName(state, n, def)}”`;
  // A design keeps its one root, and nothing joins its top level (see nodeMove).
  if (def && at.list === tree.rootIds) fail(settledRoot(tree) ? ROOT_IS_COMPONENT('removed') : UNSETTLED);
  if (owner.kind === 'shell' && at.list === tree.rootIds) fail(KEEP_SHELL);
  let held: string[];
  if (n.kind === 'element') held = [...n.children];
  else if (n.kind === 'instance') {
    const d = own(state.components, n.definitionId) ?? fail(`Component definition "${n.definitionId}" is missing.`);
    if (d.category === 'shell') fail(KEEP_SHELL);
    const declared = Object.keys(d.slots ?? {});
    if (!declared.length) fail(`${name} has no slots, so it holds no content of its own to keep. Delete it instead.`);
    for (const [slot, ids] of Object.entries(n.slots ?? {})) {
      // Content left in a slot the component no longer has shows nowhere: kept, it would show again unasked.
      if (!declared.includes(slot) && (!Array.isArray(ids) || ids.length))
        fail(`${name} holds content in “${slot}”, a slot its component no longer has, so it can’t be kept. Move that content out, or delete ${name} with what it holds.`);
      if (declared.includes(slot) && ids !== undefined && !Array.isArray(ids)) fail(`The “${slot}” slot of ${name} is damaged, so what it holds can’t be kept. Delete ${name} with what it holds instead.`);
    }
    held = declared.flatMap((slot) => slotChildren(n, slot));
  } else if (n.kind === 'repeat') fail(`${name} shows what it holds once per list item, so what it holds can’t be kept without it. Delete it with what it holds instead.`);
  else fail(`${name} holds nothing to keep. Delete it instead.`);
  // Listed twice, under itself, or missing: kept, it would be shown twice or point at nothing.
  if (new Set(held).size !== held.length || held.includes(n.id) || held.some((c) => !Object.hasOwn(tree.nodes, c)))
    fail(`What ${name} holds is damaged (listed twice, or missing), so it can’t be kept. Delete ${name} with what it holds instead.`);
  const nodes = held.map((c) => tree.nodes[c]);
  // Both are known by the element that holds them: put among others, the tabs would lose their list (or a stray one
  // join another's) and the category pills their place above the list.
  if (nodes.some(choosesState)) fail(`${name} holds buttons that choose what the component shows (its tabs), which are known by the element holding them, so they can’t be kept without it.`);
  if (nodes.some((c) => c?.kind === 'repeat' && !!c.filter)) fail(`${name} holds a list with category filter pills, which go just above the element holding the list, so the list can’t be kept without it.`);
  return held;
}

/**
 * Delete a container, or a placement of a component with slots, and keep what it holds (#656): its children take its
 * place, in order, with their IDs, anchors, styles and everything inside them, while the node goes with its own
 * styles, properties, anchor and link, as a deletion does. A slot that held it must take what it held (measured as for
 * an ungroup). A page's top level holds sections: a section lands there as it is, and each run of anything else goes
 * into a new Section. One edit, so one Undo puts the node back with its slots as they were.
 */
function nodeRemoveKeepContent(state: ProjectState, op: Op<'node.removeKeepContent'>): OpResult {
  const tree = editableTree(state, op.owner);
  const def = op.owner.kind === 'component' ? state.components[op.owner.id] : undefined;
  const n = getNode(tree, op.nodeId);
  const at = findParent(tree, op.nodeId) ?? fail(`Node "${op.nodeId}" is not attached.`);
  const held = keptContent(state, op.owner, def, tree, n, at);
  const name = `“${displayName(state, n, def)}”`;
  const refused = (e: unknown): never => {
    if (e instanceof EngineError) e.message = `${e.message} Delete ${name} with what it holds instead, or move that content out of it first.`;
    throw e;
  };
  let placed: string[];
  if (op.owner.kind === 'page' && at.parentId === null) {
    // Read before anything moves: a component's role can follow from where it is placed (see definitionRole).
    const runs: Array<{ section: boolean; ids: string[] }> = [];
    for (const id of held) {
      const c = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
      const section = c?.kind === 'instance' && definitionRole(state, c.definitionId) === 'section';
      const last = runs[runs.length - 1];
      if (!section && last && !last.section) last.ids.push(id);
      else runs.push({ section, ids: [id] });
    }
    at.list.splice(at.index, 1);
    delete tree.nodes[n.id];
    placed = [];
    for (const run of runs) {
      const index = at.index + placed.length;
      if (run.section) {
        at.list.splice(index, 0, run.ids[0]);
        placed.push(run.ids[0]);
        continue;
      }
      // As Insert places an element on a page's top level (insertOps): in a new Section of the theme's.
      try {
        const sectionId = nodeInsert(state, { type: 'node.insert', owner: op.owner, parentId: null, index, componentId: 'layout.section' }).nodeId as string;
        const list = insertionList(tree, sectionId, 'content', state);
        const landed = slotLanding(state, op.owner, tree, sectionId, list);
        list.push(...run.ids);
        landed(run.ids);
        placed.push(sectionId);
      } catch (e) {
        refused(e);
      }
    }
  } else {
    const landed = slotLanding(state, op.owner, tree, at.parentId, at.list);
    at.list.splice(at.index, 1, ...held);
    // What the shared header's or footer's top-level node held shows in the language it showed in.
    if (op.owner.kind === 'shell' && at.list === tree.rootIds) markShellRoots(tree, held, shellLanguage(n), held);
    delete tree.nodes[n.id];
    try {
      landed(held);
    } catch (e) {
      refused(e);
    }
    placed = held;
  }
  if (def) dropRemovedFromDesign(state, def, new Set([n.id]));
  return placed.length ? { nodeId: placed[0], nodeIds: placed } : { nodeIds: [] };
}

/** The bindings a node holds, conditions included (the binding a comparison reads). */
function nodeBindings(n: GraphNode) {
  return bindingSlots(n).flatMap((slot) => {
    const condition = slot.field === 'when' || slot.field === 'unless';
    const b = condition ? conditionRef(slot.value) : isBinding(slot.value) ? slot.value : undefined;
    return b ? [{ slot, b, comparison: condition && isComparison(slot.value) ? slot.value : undefined }] : [];
  });
}

const showsItemField = (n: GraphNode) => nodeBindings(n).some(({ b }) => '$item' in b);

/**
 * Moved definition content must still find the list items it shows. Where a node's nearest repeat now goes over
 * another list (or there is none), each item field it shows has to be a field of that list, of a type that fits
 * where it is shown; a repeat cannot land inside a repeat over its own list. A move between two repeats over the
 * same list changes nothing it shows.
 */
function checkMovedItemFields(state: ProjectState, def: ComponentDefinition, listsBefore: Map<string, string | undefined>) {
  for (const [id, before] of listsBefore) {
    const n = def.tree!.nodes[id];
    const list = enclosingRepeatProp(def, id);
    if (list === before) continue;
    if (n.kind === 'repeat' && list !== undefined && repeatProp(n) === list) fail('A repeat cannot repeat the list it is already inside.');
    for (const { slot, b, comparison } of nodeBindings(n)) {
      if (!('$item' in b)) continue;
      const what = `${displayName(state, n, def)} shows the list item field "${b.$item}"`;
      if (list === undefined) fail(`${what}, so it has to stay inside a repeat over its list.`);
      const schema = boundSchema(def, id, b);
      const nested = slot.field === 'prop' && n.kind === 'instance' ? state.components[n.definitionId]?.properties[slot.prop!] : undefined;
      const ok = acceptedTypes(n, slot.field, nested);
      if (!schema || (ok && !ok.includes(schema.type)) || bindingProblem(state, { node: n, field: slot.field, prop: slot.prop, comparison }, schema))
        fail(`${what}, which "${list}" items do not have${schema ? ' in a fitting type' : ''}.`);
    }
  }
}

function nodeDuplicate(state: ProjectState, op: Op<'node.duplicate'>): OpResult {
  const tree = editableTree(state, op.owner);
  const info = findParent(tree, op.nodeId) ?? fail('Node is not attached.');
  if (op.owner.kind === 'component' && info.list === tree.rootIds) fail(ROOT_IS_COMPONENT('duplicated'));
  // The copy goes right after the original, or (the editor duplicating several siblings) where `index` says in the
  // same list, so the copies stay together after the last of them.
  const at = op.index ?? info.index + 1;
  if (at > info.list.length) fail(`index ${at} is past the end of the list, which has ${info.list.length} items.`);
  const landed = slotLanding(state, op.owner, tree, info.parentId, info.list);
  const nid = copySubtree(tree, tree, op.nodeId, state);
  info.list.splice(at, 0, nid);
  landed([nid]);
  return { nodeId: nid };
}

/**
 * Copy page content to a position in any editable document (another page, usually). The copy gets new node
 * and list item IDs; an anchor stays only while nothing in the destination already uses it.
 */
function nodeCopy(state: ProjectState, op: Op<'node.copy'>): OpResult {
  // Only page content is self-contained: a definition's nodes carry bindings to its own properties.
  if (op.owner.kind !== 'page') fail('Only content on a page can be copied. Copy the section that holds it instead.');
  const from = getTree(state, op.owner);
  getNode(from, op.nodeId);
  if (!findParent(from, op.nodeId)) fail('Node is not attached.');
  return placeCopy(state, from, op.nodeId, op);
}

/** What copied content relies on a component for: its property schema and slots. Its look can change freely. */
function contentContract(def: ComponentDefinition): string {
  return JSON.stringify({ properties: Object.keys(def.properties).sort().map((k) => [k, def.properties[k]]), slots: Object.keys(def.slots ?? {}).sort() });
}

function styleTokens(n: GraphNode): string[] {
  const out: string[] = [];
  const all = [n.styles, ...(n.kind === 'instance' ? Object.values(n.overrides ?? {}) : []), ...itemStyleRecords(n)];
  for (const rs of all)
    for (const scope of Object.values(rs ?? {}))
      for (const v of Object.values(scope ?? {})) if (v && typeof v === 'object' && typeof (v as { token?: unknown }).token === 'string') out.push((v as { token: string }).token);
  return out;
}

/**
 * Take a copy of page content as it is now, for a later paste that must not depend on the original. Several nodes
 * are copied together only when they are siblings (one list of one parent), and are kept in the page's order.
 */
export function captureClipboard(state: ProjectState, pageId: string, nodeIds: string | readonly string[]): Clipboard {
  const page = getTree(state, { kind: 'page', id: pageId });
  const wanted = typeof nodeIds === 'string' ? [nodeIds] : [...nodeIds];
  if (!wanted.length) fail('Nothing was chosen to copy.');
  if (new Set(wanted).size !== wanted.length) fail('The same content was named twice.');
  for (const id of wanted) getNode(page, id);
  const info = findParent(page, wanted[0]) ?? fail('Node is not attached.');
  if (!wanted.every((id) => info.list.includes(id))) fail('Only sections or elements side by side in one place can be copied together.');
  const roots = info.list.filter((id) => wanted.includes(id));
  const clip: Clipboard = { id: newId('clip'), pageId, tree: { rootIds: roots, nodes: {} }, components: {}, pages: {}, assets: {} };
  for (const id of roots.flatMap((root) => subtreeIds(page, root))) {
    const n = clone(page.nodes[id]);
    for (const cl of childLists(n)) if (cl.ids.some((c) => !own(page.nodes, c))) fail('Part of this content is missing from the page, so it cannot be copied.');
    if (n.kind === 'instance') {
      const def = own(state.components, n.definitionId) ?? fail(`Component definition "${n.definitionId}" is missing.`);
      if (def.category === 'shell') fail('The shared header and footer cannot be copied.');
      clip.components[def.id] = { name: def.name, contract: contentContract(def) };
    }
    clip.tree.nodes[id] = n;
  }
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== 'object') return;
    const o = v as Record<string, unknown>;
    if (o.type === 'page' && typeof o.target === 'string') clip.pages[o.target] = own(state.pages, o.target)?.title ?? o.target;
    // A library video a video property plays, or a recording an audio player plays; a lone { assetId } is a background
    // picture too, so the library says which.
    if (videoAssetId(o) !== undefined && own(state.assets.assets, o.assetId as string)?.kind === 'video') (clip.videos ??= {})[o.assetId as string] = state.assets.assets[o.assetId as string].name;
    else if (audioAssetId(o) !== undefined && own(state.assets.assets, o.assetId as string)?.kind === 'audio') (clip.recordings ??= {})[o.assetId as string] = state.assets.assets[o.assetId as string].name;
    else if (typeof o.assetId === 'string') clip.assets[o.assetId] = own(state.assets.assets, o.assetId)?.name ?? o.assetId;
    if (isDocumentLink(o)) (clip.documents ??= {})[o.target] = own(state.assets.assets, o.target)?.name ?? o.target;
    if (o.type === 'collection' && typeof o.target === 'string') (clip.collections ??= {})[o.target] = own(state.collections ?? {}, o.target)?.settings.name ?? o.target;
    if (o.type === 'entry' && typeof o.target === 'string') (clip.entries ??= {})[o.target] = findEntry(state, o.target)?.entry.title ?? o.target;
    Object.values(o).forEach(walk);
  };
  walk(clip.tree.nodes);
  for (const n of Object.values(clip.tree.nodes)) iconTokenPlaces(n, (id) => ((clip.icons ??= {})[id] = own(state.assets.assets, id)?.name ?? id), state);
  return clip;
}

/**
 * Paste what was copied, as it was when copied: the original may since have been edited or removed. What it
 * refers to must still be in the project, and the components it places must still take the same content.
 */
function nodePaste(state: ProjectState, op: Op<'node.paste'>, clip: Clipboard | undefined): OpResult {
  if (!clip) fail('Nothing copied is available to paste. Copy it again.');
  // The editor pastes onto a page, or inside a component it is editing everywhere (placeCopy checks that: inside its root,
  // never the component itself). The shared header and footer are not pasted into.
  if (op.toOwner.kind === 'shell') fail('Paste onto a page, or inside a component. The shared header and footer take no pasted content.');
  const gone = (what: string) => fail(`Nothing was pasted: the copy ${what}, which has been removed since it was copied.`);
  for (const [id, c] of Object.entries(clip.components)) {
    const def = own(state.components, id);
    if (!def) gone(`uses the "${c.name}" component`);
    if (contentContract(def!) !== c.contract) fail(`Nothing was pasted: the content "${c.name}" takes has changed since it was copied. Copy it again.`);
  }
  for (const [id, title] of Object.entries(clip.pages)) if (!own(state.pages, id)) gone(`links to the "${title}" page`);
  for (const [id, name] of Object.entries(clip.assets)) if (!own(state.assets.assets, id)) gone(`shows the image "${name}"`);
  for (const [id, name] of Object.entries(clip.recordings ?? {})) if (own(state.assets.assets, id)?.kind !== 'audio') gone(`plays the recording "${name}"`);
  for (const [id, name] of Object.entries(clip.documents ?? {})) if (own(state.assets.assets, id)?.kind !== 'document') gone(`links to the document "${name}"`);
  for (const [id, name] of Object.entries(clip.videos ?? {})) if (own(state.assets.assets, id)?.kind !== 'video') gone(`plays the video "${name}"`);
  // An SVG shown as an icon must still be one: a new file that is no SVG would leave the icon blank.
  for (const [id, name] of Object.entries(clip.icons ?? {})) if (!isSvgIconAsset(own(state.assets.assets, id))) gone(`shows the SVG "${name}" as an icon`);
  // An index turned off since would show the pasted link as words alone, which the next edit of them on the page drops.
  const indexes = clip.collections ? collectionIndexRoutes(state) : {};
  for (const [id, name] of Object.entries(clip.collections ?? {})) if (!Object.hasOwn(indexes, id)) gone(`links to the ${name} index`);
  for (const [id, title] of Object.entries(clip.entries ?? {})) if (!findEntry(state, id)) gone(`links to the "${title}" entry`);
  // Variant options and parts removed since copying are dropped, as they were from every live placement;
  // only then is what remains checked for site styles.
  const tree = clone(clip.tree);
  // Links to terms' archives, in text or a link field (#2278, #3140): a term renamed or removed since leaves its link
  // going to the collection's index, as the live links to it went.
  const links = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(links);
    if (!v || typeof v !== 'object') return;
    const l = v as Partial<LinkValue>;
    if (l.type === 'collection' && typeof l.target === 'string' && l.term && typeof l.term === 'object' && typeof l.term.taxonomy === 'string' && typeof l.term.id === 'string') {
      const t = own(state.collections ?? {}, l.target)?.settings.taxonomies;
      if (!t || !own(t, l.term.taxonomy) || !Object.hasOwn(t[l.term.taxonomy].terms ?? {}, l.term.id)) delete l.term;
    }
    Object.values(v).forEach(links);
  };
  links(tree.nodes);
  const tokens = new Set(effectiveTokens(state).map((t) => t.id));
  for (const n of Object.values(tree.nodes)) {
    if (n.kind === 'instance') {
      const def = state.components[n.definitionId];
      for (const [axis, v] of Object.entries(n.variants ?? {})) {
        const a = def.variantAxes && own(def.variantAxes, axis);
        if (!a || typeof v !== 'string' || !own(a.options, v)) delete n.variants![axis];
      }
      if (n.variants && !Object.keys(n.variants).length) delete n.variants;
      for (const part of Object.keys(n.overrides ?? {})) if (part !== 'root' && !own(def.parts, part)) delete n.overrides![part];
      if (n.overrides && !Object.keys(n.overrides).length) delete n.overrides;
      for (const part of Object.keys(n.itemOverrides ?? {})) if (!own(def.parts, part)) delete n.itemOverrides![part];
      if (n.itemOverrides && !Object.keys(n.itemOverrides).length) delete n.itemOverrides;
    }
    for (const t of styleTokens(n)) if (!tokens.has(t)) gone(`uses the site style "${t}"`);
  }
  // Several copied together go in their order, from the place asked for (or each at the end).
  const nodeIds = tree.rootIds.map((root, i) => placeCopy(state, tree, root, { ...op, index: op.index === undefined ? undefined : op.index + i, dropAnchors: op.toOwner.kind === 'component' }).nodeId as string);
  return { nodeId: nodeIds[0], nodeIds };
}

/** Place a copy of `from`'s subtree at `op`'s destination, with new IDs; shared by copy and paste. */
function placeCopy(state: ProjectState, from: NodeTree, nodeId: string, op: { toOwner: OwnerRef; parentId?: string | null; slot?: string; index?: number; dropAnchors?: boolean }): OpResult {
  const to = editableTree(state, op.toOwner);
  for (const id of subtreeIds(from, nodeId)) {
    const n = from.nodes[id];
    if (n.kind !== 'instance') continue;
    const def = state.components[n.definitionId] ?? fail(`Component definition "${n.definitionId}" is missing.`);
    if (def.category === 'shell') fail('The shared header and footer cannot be copied.');
    if (op.toOwner.kind === 'component' && (def.id === op.toOwner.id || dependsOn(state, def.id, op.toOwner.id))) fail('A component cannot contain itself.');
  }
  // A definition keeps its one designated root; a slot belongs to an instance parent.
  if (op.toOwner.kind === 'component' && !op.parentId) fail('Paste inside the component, not beside its root.');
  if (op.toOwner.kind === 'component') refuseItemStylesInto(state, from, subtreeIds(from, nodeId), 'inside a component every placement shares its items.');
  if (op.slot && !op.parentId) fail('A slot needs the instance that has it as parentId.');
  const list = insertionList(to, op.parentId, op.slot, state);
  const landed = slotLanding(state, op.toOwner, to, op.parentId, list);
  const taken = anchorsInUse(state, op.toOwner);
  const nid = copySubtree(from, to, nodeId, state);
  for (const id of subtreeIds(to, nid)) {
    const n = to.nodes[id];
    // A pasted copy in a component (placed many times) keeps no page-unique anchor: each placement would repeat it.
    if (n.anchor && (taken.has(n.anchor) || op.dropAnchors)) delete n.anchor;
    else if (n.anchor) taken.add(n.anchor);
  }
  list.splice(op.index === undefined ? list.length : Math.min(op.index, list.length), 0, nid);
  landed([nid]);
  return { nodeId: nid };
}

function checkTokenRef(state: ProjectState, value: StyleValue) {
  if (value && typeof value === 'object' && 'token' in value) {
    if (!effectiveTokens(state).some((t) => t.id === value.token)) fail(`Token "${value.token}" does not exist.`);
  }
}

/** A background image names a library image, never a font, a document or an asset the library no longer has. */
function checkBackgroundAsset(state: ProjectState, value: BackgroundImageValue) {
  const a = own(state.assets.assets, value.assetId);
  if (!a) fail(`Background image: asset "${value.assetId}" does not exist.`);
  if (!isPictureAsset(a)) fail(`Background image: "${a!.name}" is not an image.`);
  // A scrim may follow a site colour by its variable, but only one the site has: one naming anything else would paint
  // nothing (see the generator's SCRIM_PROPERTY_CSS).
  const missing = typeof value.scrim === 'string' ? missingScrimColor(state, value.scrim) : undefined;
  if (missing) fail(`Background image scrim names ${missing}, which is not one of the site's colors. Use a site color's variable, such as var(${tokenVar('color.background')}), or a color written out.`);
}

const STRUCTURAL_STYLE = 'Lists and slots render no element of their own, so a style on one would show nowhere. Style the container around it to lay out its items, or an element inside it to style each one.';

/** Style rules a definition's variant sets on one of its nodes. */
function variantStyles(state: ProjectState, owner: OwnerRef, nodeId: string, variant: string, partId?: string, axis?: string, clearing = false) {
  if (owner.kind !== 'component') fail('Variants belong to component definitions. Edit the component to style a variant.');
  const tree = editableTree(state, owner);
  const node = getNode(tree, nodeId);
  if (partId) fail('partId does not apply to variant rules; target the node itself.');
  // Clearing a rule a hand edit or an import left on one is always allowed, so the design can be cleaned up.
  if (!clearing && (node.kind === 'repeat' || node.kind === 'slot')) fail(STRUCTURAL_STYLE);
  if (tree.rootIds.indexOf(nodeId) > 0) fail('Only the first top-level element carries the variant; style an element inside it.');
  const def = state.components[owner.id];
  const found = variantOption(def, variant, axis);
  const v = def.variantAxes![found.axis].options[found.id];
  v.styles ??= {};
  return v;
}

/**
 * The placement and part one repeated item is styled on (`itemId`): a part inside exactly one repeat of a managed
 * definition, or one a code component declares repeats over a list, placed on a page or in the shared header or
 * footer, and an item its list shows now.
 */
function itemStyleTarget(state: ProjectState, owner: OwnerRef, node: GraphNode, partId: string | undefined, itemId: string): { node: InstanceNode; partId: string; list: string; itemId: string } {
  if (node.kind !== 'instance') fail('"itemId" styles one item of a repeated part of a component; this node is not a component.');
  if (owner.kind === 'component') fail('Only a placement on a page or in the shared header or footer can style one item on its own.');
  const def = own(state.components, node.definitionId) ?? fail(`Component definition "${node.definitionId}" is missing.`);
  if (partId === undefined) fail('"itemId" needs a "partId": name the repeated part to style, such as the card.');
  if (!own(def.parts, partId)) fail(`"${def.name}" has no part "${partId}". Parts: ${Object.keys(def.parts).join(', ')}.`);
  const list = repeatedPartList(def, partId);
  if (!list) fail(`"${def.parts[partId].label}" in "${def.name}" is not shown once per list item, so it has no single item to style. Leave out itemId to style it everywhere.`);
  // A code placement's list connected to a collection shows its entries, which take no item classes of their own.
  if (def.kind === 'code' && Object.hasOwn(node.listSources ?? {}, list)) fail(`${def.properties[list].label} shows a collection's entries here, so its items are styled together. Leave out itemId, or disconnect the list first.`);
  const items = placementItems(def, node, list);
  // An item copied from the definition's defaults is found by the default's ID too (see placedItemIndex).
  const at = placedItemIndex(items, owner, node.id, itemId);
  if (at < 0) fail(`${def.properties[list].label} has no item "${itemId}". Items: ${items.map((i) => i.id).join(', ') || 'none'}.`);
  return { node, partId, list, itemId: items[at].id };
}

/**
 * Remove empty records left behind in a placement's item styles, then the map itself once it is empty. A record
 * that is not an object (a hand-edited document) holds no styles and goes the same way.
 */
function pruneEmptyItemStyles(node: InstanceNode) {
  const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  for (const [partId, entry] of Object.entries(node.itemOverrides ?? {})) {
    if (!isObject(entry) || !isObject(entry.items)) continue;
    for (const [itemId, rs] of Object.entries(entry.items)) {
      if (isObject(rs)) for (const scope of Object.keys(rs) as StyleScopeKey[]) if (!isObject(rs[scope]) || !Object.keys(rs[scope]!).length) delete rs[scope];
      if (!isObject(rs) || !Object.keys(rs).length) delete entry.items[itemId];
    }
    if (!Object.keys(entry.items).length) delete node.itemOverrides![partId];
  }
  if (node.itemOverrides && !Object.keys(node.itemOverrides).length) delete node.itemOverrides;
}

/**
 * Item styles belong to their item: once it leaves the placement's own list (removed, or the whole list replaced
 * without it), its styles go too, so later operations in the same batch (a token removal) no longer see them. This
 * holds whether or not the part still repeats over that list. A placement still showing the definition's default
 * items has no list of its own to leave: a theme change can give those defaults other IDs, so their styles are kept.
 */
function dropDepartedItemStyles(state: ProjectState) {
  // Looked at without copying them (see ./draft): only a tree with item styles to drop is changed, so copied.
  const site = peek(state as unknown as Record<string, ProjectState['site']>, 'site');
  if (itemStylesToDrop(site.shell.header) || itemStylesToDrop(site.shell.footer)) for (const tree of [state.site.shell.header, state.site.shell.footer]) dropItemStyles(tree);
  for (const id of Object.keys(state.pages)) if (itemStylesToDrop(peek(state.pages, id))) dropItemStyles(state.pages[id]);
}

/** Whether dropItemStyles might change `tree`: it has an item style that has no item, or one with nothing in it. */
function itemStylesToDrop(tree: NodeTree): boolean {
  const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  for (const n of Object.values(tree.nodes)) {
    if (n.kind !== 'instance' || !n.itemOverrides) continue;
    if (!Object.keys(n.itemOverrides).length) return true;
    for (const entry of Object.values(n.itemOverrides)) {
      // An item no longer in the list, as dropItemStyles finds one.
      if (entry && typeof entry === 'object' && entry.items && typeof entry.items === 'object' && typeof entry.list === 'string') {
        const stored = Object.hasOwn(n.props, entry.list) ? n.props[entry.list] : undefined;
        if (Array.isArray(stored)) {
          const present = new Set(stored.map((i) => (i && typeof i === 'object' ? (i as ListItem).id : undefined)));
          if (Object.keys(entry.items).some((itemId) => !present.has(itemId))) return true;
        }
      }
      // Something empty, as pruneEmptyItemStyles finds it.
      if (!isObject(entry) || !isObject(entry.items)) continue;
      if (!Object.keys(entry.items).length) return true;
      for (const rs of Object.values(entry.items)) if (!isObject(rs) || !Object.keys(rs).length || Object.values(rs).some((v) => !isObject(v) || !Object.keys(v).length)) return true;
    }
  }
  return false;
}

function dropItemStyles(tree: NodeTree) {
  for (const n of Object.values(tree.nodes)) {
    if (n.kind !== 'instance' || !n.itemOverrides) continue;
    for (const entry of Object.values(n.itemOverrides)) {
      if (!entry || typeof entry !== 'object' || !entry.items || typeof entry.items !== 'object' || typeof entry.list !== 'string') continue;
      const stored = Object.hasOwn(n.props, entry.list) ? n.props[entry.list] : undefined;
      if (!Array.isArray(stored)) continue;
      const present = new Set(stored.map((i) => (i && typeof i === 'object' ? (i as ListItem).id : undefined)));
      for (const itemId of Object.keys(entry.items)) if (!present.has(itemId)) delete entry.items[itemId];
    }
    pruneEmptyItemStyles(n);
  }
}

function nodeSetStyle(state: ProjectState, op: Op<'node.setStyle'>): OpResult {
  if (op.axis !== undefined && op.variant === undefined) fail('"axis" needs a "variant": name the option to style.');
  if (op.itemId !== undefined && op.variant !== undefined) fail('"itemId" styles one item of a placement; variant rules belong to the component definition and apply to every item.');
  const tree = editableTree(state, op.owner);
  const node = getNode(tree, op.nodeId);
  // A list or a slot renders what it holds and no element of its own, so a style on it would show nowhere (#3091).
  // Clearing one is always allowed, so a hand-edited document can be cleaned up.
  if (op.value !== null && (node.kind === 'repeat' || node.kind === 'slot')) fail(STRUCTURAL_STYLE);
  const itemTarget = op.itemId !== undefined ? itemStyleTarget(state, op.owner, node, op.partId, op.itemId) : undefined;
  if (!own(STYLE_PROP_MAP, op.property)) fail(`Unknown style property "${op.property}". Valid: ${Object.keys(STYLE_PROP_MAP).join(', ')}.`);
  // Clearing a value a state cannot hold is always allowed, so a hand-edited document can be cleaned up.
  if (op.state !== undefined && op.value !== null) {
    const err = stateStyleError(op.property, op.state);
    if (err) fail(err);
  }
  // Code is told which picture to frame by its own placement only (the generator's instanceFrame), so a look's Parallax on
  // a placed component would be saved and move nothing. Clearing one is always allowed.
  if (op.property === 'parallax' && op.value !== null && op.variant !== undefined && node.kind === 'instance')
    fail('Parallax on a placed component is set on that placement itself, not in a look: set it on the placement, with no variant.');
  // A hex colour typed without its # is saved with one.
  if (STYLE_PROP_MAP[op.property].kind === 'color' && typeof op.value === 'string') op = { ...op, value: normalizeColorText(op.value) };
  if (isStylePropRef(op.value)) {
    // Only a design's own element follows its component's property: a page has none, and a placement's part or item is
    // another component's element, painted by its own rules.
    const def = op.owner.kind === 'component' ? own(state.components, op.owner.id) : undefined;
    if (!def) fail('Only an element of a managed component\'s design can follow a component property in its styles; a page or the shared header and footer has no properties.');
    if (op.itemId !== undefined || op.partId !== undefined) fail('A placement\'s part or item cannot follow a component property; style the element in that component\'s own design instead.');
    const problem = styleBindingProblem(def!, node, op.property, op.value);
    if (problem) fail(problem);
    op = { ...op, value: { $prop: op.value.$prop } };
  } else if (op.value !== null) {
    // Clearing one is always allowed, as for a state, so a hand-edited document can be cleaned up.
    const inContainer = isContainerScope(op.scope) ? containerStyleError(op.property) : null;
    if (inContainer) fail(inContainer);
    const err = validateStyleValue(op.property, op.value);
    if (err) fail(err);
    checkTokenRef(state, op.value);
    if (STYLE_PROP_MAP[op.property].kind === 'media') checkBackgroundAsset(state, op.value as BackgroundImageValue);
    // A link is stored token first, its strength only when below full, so equal links compare equal.
    if (typeof op.value === 'object') op = { ...op, value: canonicalStyleValue(op.value) };
    // Column sizes are kept on one line with single spaces, as the inspector's field shows them.
    if (STYLE_PROP_MAP[op.property].kind === 'tracks' && typeof op.value === 'string') op = { ...op, value: op.value.trim().replace(/\s+/g, ' ') };
    // A literal family on an element follows the same rule as a font token; keywords and var() name no family.
    if (op.property === 'fontFamily' && typeof op.value === 'string' && !/^(inherit|initial|unset|revert|revert-layer|var\(.*)$/i.test(op.value.trim())) {
      const font = resolveFontStack(state, op.value);
      if ('error' in font) fail(font.error);
      op = { ...op, value: font.stack };
    }
  }
  const scope = styleScopeKey(op.scope, op.state);
  if (op.variant !== undefined) {
    const v = variantStyles(state, op.owner, op.nodeId, op.variant, op.partId, op.axis, op.value === null);
    v.styles![op.nodeId] ??= {};
    setStyle(v.styles![op.nodeId] as Record<string, Record<string, StyleValue>>, scope, op.property, op.value);
    if (!Object.keys(v.styles![op.nodeId]).length) delete v.styles![op.nodeId];
    if (!Object.keys(v.styles!).length) delete v.styles;
    return {};
  }
  if (itemTarget) {
    const { node: inst, partId, list, itemId } = itemTarget;
    const entry = inst.itemOverrides && Object.hasOwn(inst.itemOverrides, partId) ? inst.itemOverrides[partId] : undefined;
    const current = entry?.list === list && entry.items && typeof entry.items === 'object';
    // Clearing a value this item does not have changes nothing, and must not discard styles kept for another list.
    if (op.value === null && !current) return {};
    inst.itemOverrides ??= {};
    // Styles kept for a list the part no longer repeats over style nothing; the item's first new value replaces them.
    if (!current) inst.itemOverrides[partId] = { list, items: {} };
    const items = inst.itemOverrides[partId].items;
    // Own keys only: an item ID can be any word, "toString" included.
    if (!Object.hasOwn(items, itemId) || !items[itemId] || typeof items[itemId] !== 'object') items[itemId] = {};
    setStyle(items[itemId] as Record<string, Record<string, StyleValue>>, scope, op.property, op.value);
    pruneEmptyItemStyles(inst);
    return {};
  }
  let target: { styles?: Record<string, Record<string, StyleValue>> };
  if (node.kind === 'instance') {
    const def = state.components[node.definitionId] ?? fail('Missing definition.');
    const partId = op.partId ?? 'root';
    if (partId !== 'root' && !own(def.parts, partId)) fail(`"${def.name}" has no part "${partId}". Parts: ${Object.keys(def.parts).join(', ')}.`);
    // Code components take overrides on their root and on parts they declare: the generator hands them the
    // override classes (root through `class`, every part through `so_o`) to place in their markup.
    node.overrides ??= {};
    node.overrides[partId] ??= {};
    target = { styles: node.overrides[partId] as Record<string, Record<string, StyleValue>> };
    setStyle(target.styles!, scope, op.property, op.value);
    if (!Object.keys(node.overrides[partId]).length) delete node.overrides[partId];
    if (!Object.keys(node.overrides).length) delete node.overrides;
  } else {
    if (op.partId) fail('partId only applies to component instances.');
    node.styles ??= {};
    setStyle(node.styles as Record<string, Record<string, StyleValue>>, scope, op.property, op.value);
    if (!Object.keys(node.styles).length) delete node.styles;
  }
  return {};
}

/**
 * A hover preset (#3492) on or off: its recipe written as ordinary styles through node.setStyle, all or nothing in the
 * batch, or those of its rules that still hold its values cleared. Every other style stays as it was.
 */
function nodeSetHoverPreset(state: ProjectState, op: Op<'node.setHoverPreset'>): OpResult {
  const scope = op.scope ?? 'base';
  if (isContainerScope(scope)) fail('A hover preset is written for all sizes or one screen size, not a container width.');
  const tree = editableTree(state, op.owner);
  const node = getNode(tree, op.nodeId);
  if (node.kind !== 'instance' && op.partId !== undefined) fail('partId only applies to component instances.');
  const at = { owner: op.owner, nodeId: op.nodeId, ...(op.partId !== undefined ? { partId: op.partId } : {}), ...(op.itemId !== undefined ? { itemId: op.itemId } : {}), scope };
  const rules = hoverPresetRules(op.preset);
  if (op.on) {
    const target = hoverPresetTarget(state.components, tree, node, op.partId);
    if (!target) fail(`This placement has no part "${op.partId ?? 'root'}" to apply ${HOVER_PRESET_LABELS[op.preset]} to.`);
    const problem = hoverPresetProblem(op.preset, target!);
    if (problem) fail(problem);
    for (const r of rules) nodeSetStyle(state, { type: 'node.setStyle', ...at, ...(r.state ? { state: r.state } : {}), property: r.property, value: r.value });
    return {};
  }
  // Only what still holds the preset's values: a rule changed since keeps its new value.
  const held = hoverPresetHeld(presetStylesOf(state, op, node), op.preset, scope);
  for (const r of held) nodeSetStyle(state, { type: 'node.setStyle', ...at, ...(r.state ? { state: r.state } : {}), property: r.property, value: null });
  return {};
}

/** The styles a hover preset's rules are stored in: one item's own, a placement part's, or the element's. */
function presetStylesOf(state: ProjectState, op: Op<'node.setHoverPreset'>, node: GraphNode): ResponsiveStyles | undefined {
  if (op.itemId !== undefined) {
    const { node: inst, partId, list, itemId } = itemStyleTarget(state, op.owner, node, op.partId, op.itemId);
    const entry = inst.itemOverrides && Object.hasOwn(inst.itemOverrides, partId) ? inst.itemOverrides[partId] : undefined;
    return entry?.list === list && entry.items && Object.hasOwn(entry.items, itemId) ? entry.items[itemId] : undefined;
  }
  if (node.kind === 'instance') return node.overrides && Object.hasOwn(node.overrides, op.partId ?? 'root') ? node.overrides[op.partId ?? 'root'] : undefined;
  return 'styles' in node ? node.styles : undefined;
}

function setStyle(styles: Record<string, Record<string, StyleValue>>, scope: string, prop: string, value: StyleValue | null) {
  if (value === null) {
    if (styles[scope]) {
      delete styles[scope][prop];
      if (!Object.keys(styles[scope]).length) delete styles[scope];
    }
  } else {
    styles[scope] ??= {};
    styles[scope][prop] = value;
  }
}

function nodeResetStyles(state: ProjectState, op: Op<'node.resetStyles'>): OpResult {
  if (op.axis !== undefined && op.variant === undefined) fail('"axis" needs a "variant": name the option to reset.');
  if (op.itemId !== undefined && op.variant !== undefined) fail('"itemId" resets one item of a placement; variant rules belong to the component definition.');
  const node = getNode(editableTree(state, op.owner), op.nodeId);
  // A size or a state limits the reset to the rules it names; with neither, every rule goes.
  const filtered = op.scope !== undefined || op.state !== undefined;
  if (op.itemId !== undefined) {
    // Back to the shared style: the item's own values go, and the part's shared values show through again.
    const { node: inst, partId, list, itemId } = itemStyleTarget(state, op.owner, node, op.partId, op.itemId);
    const entry = inst.itemOverrides?.[partId];
    const rs = entry?.list === list && Object.hasOwn(entry.items, itemId) ? entry.items[itemId] : undefined;
    if (rs && filtered) clearStyles(rs, op);
    else if (rs) delete entry!.items[itemId];
    pruneEmptyItemStyles(inst);
    return {};
  }
  if (op.variant !== undefined) {
    const v = variantStyles(state, op.owner, op.nodeId, op.variant, op.partId, op.axis, true);
    const rules = v.styles![op.nodeId];
    if (rules && filtered) clearStyles(rules, op);
    if (rules && (!filtered || !Object.keys(rules).length)) delete v.styles![op.nodeId];
    if (!Object.keys(v.styles!).length) delete v.styles;
    return {};
  }
  if (node.kind === 'instance') {
    // Resetting every part of the placement takes its item styles with it; resetting one part keeps them.
    if (!op.partId && node.itemOverrides) {
      for (const entry of Object.values(node.itemOverrides))
        for (const rs of Object.values(entry?.items ?? {})) if (rs && typeof rs === 'object') clearStyles(rs, op);
      pruneEmptyItemStyles(node);
    }
    if (!node.overrides) return {};
    const parts = op.partId ? [op.partId] : Object.keys(node.overrides);
    for (const p of parts) {
      if (!node.overrides[p]) continue;
      if (filtered) clearStyles(node.overrides[p], op);
      else delete node.overrides[p];
      if (node.overrides[p] && !Object.keys(node.overrides[p]).length) delete node.overrides[p];
    }
    if (!Object.keys(node.overrides).length) delete node.overrides;
  } else if (node.styles) {
    if (filtered) clearStyles(node.styles, op);
    if (!filtered || !Object.keys(node.styles).length) delete node.styles;
  }
  return {};
}

/**
 * Remove the rules a reset names from one set of styles: those of its size (resting and every state) and of its state
 * (at every size), or the one rule of both. A key naming neither a size nor a state goes only with every rule.
 */
function clearStyles(styles: ResponsiveStyles, filter: { scope?: StyleScope; state?: StyleState }) {
  for (const key of Object.keys(styles) as StyleScopeKey[]) {
    const at = parseStyleScopeKey(key);
    const named = at ? (filter.scope === undefined || at.scope === filter.scope) && (filter.state === undefined || at.state === filter.state) : filter.scope === undefined && filter.state === undefined;
    if (named) delete styles[key];
  }
}

function nodeSetContent(state: ProjectState, op: Op<'node.setContent'>): OpResult {
  const owner = op.owner;
  const tree = editableTree(state, owner);
  const node = getNode(tree, op.nodeId);
  const def = owner.kind === 'component' ? state.components[owner.id] : undefined;
  const label = node.name ?? node.kind;
  // In definition mode, editing bound content edits the property default.
  const setBound = (field: unknown, schemaFix: (s: PropSchema) => unknown): boolean => {
    if (!isBinding(field)) return false;
    // Typing a value over an entry's field would show one entry's words on every entry's page.
    if ('$entry' in field) fail(`This shows each entry's own ${field.$entry}. Edit it in the entry, or unbind it in the layout first.`);
    if (!def || !('$prop' in field)) fail('This content is bound to a repeated item; edit the list item instead.');
    const schema = own(def.properties, field.$prop);
    if (!schema) fail(`Missing property ${field.$prop}.`);
    if (field.field !== undefined) {
      // One field of an object's default; its other fields keep theirs.
      const f = propBindingSchema(def.properties, field) ?? fail(`Missing field ${field.field} of ${field.$prop}.`);
      (schema as { default: unknown }).default = normalizeProp(schema, { [field.field]: schemaFix(f) }, state, `${def.name} → ${schema.label}`, schema.default);
      return true;
    }
    // The default must still fit its schema (a number or choice can be bound to text); an image's description saved
    // before the limit stays while it is not changed.
    const saved = schema.type === 'image' ? (schema as { default: unknown }).default : undefined;
    (schema as { default: unknown }).default = normalizeProp(schema, schemaFix(schema), state, `${def.name} → ${schema.label}`, saved);
    return true;
  };
  const v = op.value;
  switch (op.field) {
    case 'text': {
      if (node.kind !== 'text') fail('Only text nodes have text.');
      // A bound field is read by its property's schema, which knows how plain lines are shown there.
      if (setBound(node.text, () => (node.rich ? (v ?? '') : String(v ?? '')))) return {};
      node.text = node.rich ? normalizeRichText(v ?? '', state, label) : String(v ?? '');
      return {};
    }
    case 'image': {
      if (node.kind !== 'image') fail('Only image nodes have an image.');
      // A description saved before the limit stays while it is not changed: the node's own, or the default of the
      // property (or the object field) it is bound to.
      const bound = isBinding(node.image) && def && '$prop' in node.image ? propBindingSchema(def.properties, node.image) : undefined;
      const val = normalizeImage(v, state, label, storedAlt(bound ? (bound as { default?: unknown }).default : node.image));
      if (!setBound(node.image, () => val)) node.image = val;
      return {};
    }
    case 'link': {
      if (node.kind !== 'link' && node.kind !== 'element') fail('Only buttons, links and containers have a destination.');
      // A count sent back as it was, from the node or the property default it is bound to, is read rather than checked.
      const was = isBinding(node.link) && def && '$prop' in node.link ? (propBindingSchema(def.properties, node.link) as { default?: unknown } | undefined)?.default : node.link;
      const val = normalizeLink(v, state, label, { was });
      if (setBound(node.link, () => val)) return {};
      // A container with no destination is no longer a card.
      if (node.kind === 'element' && val.type === 'none') delete node.link;
      else node.link = val;
      return {};
    }
    case 'label': {
      if (node.kind !== 'link') fail('Only buttons have a label.');
      if (!setBound(node.label, () => String(v ?? ''))) node.label = String(v ?? '');
      return {};
    }
    case 'appearance': {
      if (node.kind !== 'link') fail('Only buttons have an appearance.');
      if (!['primary', 'secondary', 'text', 'light', 'link', 'plain'].includes(String(v))) fail('Appearance must be primary, secondary, text, light, link or plain.');
      node.appearance = String(v);
      return {};
    }
    case 'shape': {
      if (node.kind !== 'divider') fail('Only dividers have a shape.');
      const shape = v === null || v === undefined ? 'line' : v;
      if (typeof shape !== 'string' || !(DIVIDER_SHAPES as readonly string[]).includes(shape)) fail(`A divider's shape must be ${DIVIDER_SHAPES.join(', ')}.`);
      // A plain rule is stored without a shape; only an icon divider keeps its icon.
      if (shape === 'line') delete node.shape;
      else node.shape = shape as NonNullable<DividerNode['shape']>;
      if (shape !== 'icon') delete node.icon;
      return {};
    }
    case 'icon': {
      if (node.kind === 'divider') {
        if (node.shape !== 'icon') fail('Only a divider of shape "icon" shows an icon.');
        // An icon divider's icon is part of the design: a name, or nothing for the default, never bound.
        if (v !== null && v !== undefined && typeof v !== 'string') fail('A divider\'s icon is the name of an icon.');
        const icon = startIcon(state, typeof v === 'string' ? v : undefined);
        if (icon) node.icon = icon;
        else delete node.icon;
        return {};
      }
      if (node.kind !== 'icon' && node.kind !== 'link') fail('Only icons, buttons and links have an icon.');
      if (setBound(node.icon, () => String(v ?? ''))) return {};
      // A button without an icon simply leaves it out.
      if (node.kind === 'link' && !String(v ?? '').trim()) delete node.icon;
      else {
        // A new icon is one there is a drawing for: a bundled icon or a library SVG (#2112), never a stand-in.
        const icon = String(v ?? '');
        if (icon !== node.icon) {
          const problem = iconProblem(state, icon);
          if (problem) fail(problem);
        }
        node.icon = icon;
      }
      return {};
    }
    case 'iconPosition': {
      if (node.kind !== 'link') fail('Only buttons and links have an icon position.');
      if (!(ICON_POSITIONS as string[]).includes(String(v))) fail(`Icon position must be ${ICON_POSITIONS.join(' or ')}.`);
      if (!setBound(node.iconPosition, () => String(v))) node.iconPosition = String(v) as IconPosition;
      return {};
    }
    case 'action': {
      if (node.kind !== 'element') fail('Only containers do something when clicked.');
      if (typeof v !== 'string' || !(ELEMENT_ACTIONS as string[]).includes(v)) fail(`What a click does must be ${ELEMENT_ACTIONS.join(', ')}.`);
      if (!setBound(node.action, () => String(v))) node.action = String(v) as ElementAction;
      return {};
    }
    case 'ariaLabel': {
      if (node.kind !== 'element' && node.kind !== 'icon' && node.kind !== 'link') fail('Only containers, icons, buttons and links have an accessible name.');
      const text = String(v ?? '').trim().slice(0, 200);
      if (setBound(node.ariaLabel, () => text)) return {};
      if (text) node.ariaLabel = text;
      else delete node.ariaLabel;
      return {};
    }
    case 'tag': {
      if (node.kind !== 'text' && node.kind !== 'element') fail('Only text and containers have a tag.');
      if (node.kind === 'text' && node.rich) fail('Rich text keeps its paragraph structure.');
      // A bound tag is the choice's default, which must stay one of the choice's options.
      if (isBinding(node.tag) && typeof v !== 'string') fail('A tag is the name of one, such as "h2" or "section".');
      if (setBound(node.tag, () => String(v))) return {};
      // Any tag of its kind. Whether it fits where it sits (a list item in a list, only inline content in a
      // paragraph) is judged once the whole batch is applied, so a list and its items can change together.
      const problem = tagKindProblem(node, v);
      if (problem) fail(problem);
      if (node.kind === 'text') {
        node.tag = v as TextTag;
        // Only a heading reveals its words or lines: text that stops being one simply shows.
        if (!isHeadingTag(node.tag)) {
          delete node.appear;
          delete node.appearDelay;
        }
      } else node.tag = v as ElementTag;
      return {};
    }
    case 'anchor': {
      if (node.kind === 'repeat' || node.kind === 'slot') fail('Anchors can be set on sections, elements, text, images, buttons, icons and dividers.');
      const a = String(v ?? '').replace(/^#/, '');
      // A section's anchor becomes the id of its component's root element, or where its code places id={so_id}. One
      // its code no longer places can still be cleared.
      if (a && node.kind === 'instance' && !anchorCapable(state, state.components[node.definitionId])) fail('Anchors can only be set on sections built in the editor, or on code components whose markup places id={so_id}.');
      if (a && !/^[A-Za-z][\w-]{0,60}$/.test(a)) fail('Anchors start with a letter and use letters, numbers, - and _.');
      if (a && anchorsInUse(state, owner, node.id).has(a)) fail(RESERVED_ANCHORS.has(a) ? `"${a}" is used by the site itself. Choose another anchor.` : `Another element on this page already uses the anchor "${a}".`);
      if (a) node.anchor = a;
      else delete node.anchor;
      return {};
    }
    case 'interactionGroup': {
      if (node.kind !== 'element') fail('Only containers can be interaction groups. Pick the card, row or container around what should respond.');
      if (typeof v !== 'boolean') fail('interactionGroup is true or false.');
      if (v) node.interactionGroup = true;
      else delete node.interactionGroup;
      return {};
    }
    case 'carousel': {
      if (typeof v !== 'boolean') fail('carousel is true or false.');
      // Turned off wherever the mark is, so one a retagged or hand-edited node was left with can be cleared.
      if (!v) {
        delete (node as { carousel?: unknown }).carousel;
        return {};
      }
      if (node.kind !== 'element' || !isCarouselTrack({ ...node, carousel: true })) fail('Only a bulleted list (ul) that is not itself a link can be a carousel.');
      node.carousel = true;
      return {};
    }
    case 'collapseEmpty': {
      // A component's design leaves a container out by the conditions inside it (generator childrenCondition), and a
      // collection's layout by its entry's (entry-template materializeTemplate). A row of a collection loop is decided
      // only as the page renders, after the layout's containers are settled, so its containers never collapse.
      if (node.kind !== 'element' || !(def || owner.kind === 'template')) fail('Only containers in a component’s design or a collection’s layout can hide when every item inside is hidden.');
      // One already set there (moved in) can always be turned off.
      if (v === true && !def && loopMembers(tree).has(node.id)) fail('A container repeated for each entry of a collection list can’t hide when everything inside is hidden. Set it on a container of the layout outside the list.');
      if (typeof v !== 'boolean') fail('collapseEmpty is true or false.');
      if (v) node.collapseEmpty = true;
      else delete node.collapseEmpty;
      return {};
    }
    case 'appear': {
      if (node.kind === 'image') {
        // An image settles in or simply shows: it has no design underneath whose entrance `none` could turn off.
        if (v === null || v === undefined || v === '' || v === 'none') delete node.appear;
        else if (isImageAppearPreset(v)) node.appear = v;
        else fail(`An image's entrance is ${IMAGE_APPEAR_PRESETS.join(', ')}, or none.`);
        return {};
      }
      if (node.kind !== 'element' && node.kind !== 'instance' && node.kind !== 'text') fail('Only sections, containers, images and headings have an entrance.');
      const a = v === null || v === undefined || v === '' ? null : v;
      // A heading reveals its words or lines, or simply shows. One left behind when it stopped being a heading can be cleared.
      if (node.kind === 'text') {
        if (a === null || a === 'none') delete node.appear;
        else if (!isTextAppearPreset(a)) fail(`A heading’s entrance is ${TEXT_APPEAR_PRESETS.join(', ')} or none: sections and containers fade, lift or scale.`);
        else if (!wordsCapable(def, node)) fail('Only a heading (h1 to h6, or rich text that is one heading) can reveal its words or lines, never body text.');
        else node.appear = a;
        return {};
      }
      // A section's entrance lands on its component's root element, which managed components place, and code where
      // its markup puts data-appear={so_appear}. One left behind when the component changed can still be cleared.
      if (a !== null && node.kind === 'instance' && !entranceCapable(state, state.components[node.definitionId])) fail('Entrances can only be set on sections built in the editor, or on code components whose markup places data-appear={so_appear}.');
      if (a !== null && a !== 'none' && !isAppearPreset(a)) fail(`An entrance is ${APPEAR_PRESETS.join(', ')} or none.`);
      // `none` is kept: it turns a design's own entrance off, and the site's motion style for one of a page's top-level
      // sections (engine/entrance.ts). Clearing it goes back to what the design or the site chooses.
      if (a === null) delete node.appear;
      else node.appear = a as AppearPreset | 'none';
      return {};
    }
    case 'appearFrom':
    case 'appearDelay': {
      const from = op.field === 'appearFrom';
      const clear = v === null || v === undefined || v === '';
      if (from ? node.kind !== 'element' && node.kind !== 'instance' : node.kind !== 'element' && node.kind !== 'instance' && node.kind !== 'text' && node.kind !== 'image') fail(from ? 'Only sections and containers choose which way their lift travels.' : 'Only sections, containers, images and headings have an entrance to delay.');
      // A section's options land with its entrance on its component's root element: managed components place both,
      // code each one its markup places. One left behind when the component changed can still be cleared.
      if (!clear && node.kind === 'instance' && !entranceModifiers(state, state.components[node.definitionId])[from ? 'from' : 'delay'])
        fail(from ? 'A lift’s direction can only be set on sections built in the editor, or on code components whose markup places data-appear-from={so_appear_from}.' : 'A delay can only be set on sections built in the editor, or on code components whose markup places data-appear-delay={so_appear_delay}.');
      if (!clear && node.kind === 'text' && !wordsCapable(def, node)) fail('Only a heading (h1 to h6, or rich text that is one heading) has an entrance to delay, never body text.');
      if (from) {
        if (clear) delete (node as ElementNode | InstanceNode).appearFrom;
        else if (isAppearFrom(v)) (node as ElementNode | InstanceNode).appearFrom = v;
        else fail(`A lift comes from ${APPEAR_FROMS.join(' or ')}.`);
        return {};
      }
      const target = node as ElementNode | InstanceNode | TextNode | ImageNode;
      if (clear) delete target.appearDelay;
      else if (isAppearDelay(v)) target.appearDelay = v;
      else fail(`A delay is ${APPEAR_DELAYS.join(', ')} steps.`);
      return {};
    }
    case 'overlay': {
      // Whether it can be one (its condition, where it sits) is judged once the whole batch is applied (overlayProblem),
      // so the state, its buttons and the condition can be set in the same batch.
      if (!def || def.kind !== 'managed' || node.kind !== 'element') fail('Only a container in a component’s design can show over the page as a dialog or drawer.');
      if (v === null || v === undefined || v === '') delete node.overlay;
      else if (typeof v === 'string' && (OVERLAY_MODES as readonly string[]).includes(v)) node.overlay = v as OverlayMode;
      else fail(`A dialog or drawer is ${OVERLAY_MODES.join(', ')}, or null to show the container in its place again.`);
      return {};
    }
    case 'webmcpToolName':
    case 'webmcpToolDescription': {
      if (node.kind !== 'instance' || !isWebMcpForm(own(state.components, node.definitionId))) fail('Only a contact or signup form has a WebMCP tool name and description.');
      const key = op.field === 'webmcpToolName' ? 'toolName' : 'toolDescription';
      if (v !== null && v !== undefined && typeof v !== 'string') fail(`${op.field} is text, or null for the default.`);
      const text = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
      if (key === 'toolName' && text) {
        // Counted as the Inspector's field counts it, so what it lets the author type is never refused.
        if (text.length > WEBMCP_TYPED_NAME_MAX) fail(`A tool name can be at most ${WEBMCP_TYPED_NAME_MAX} characters.`);
        if (!webMcpToolName(text)) fail('A tool name needs at least one letter or digit.');
      }
      if (key === 'toolDescription' && text.length > WEBMCP_DESCRIPTION_MAX) fail(`A tool description can be at most ${WEBMCP_DESCRIPTION_MAX} characters.`);
      // Each is kept only while it holds something, and the pair only while either does.
      const kept = { ...toolOverrides(node) };
      if (text) kept[key] = text;
      else kept[key] = '';
      const next = Object.fromEntries(Object.entries(kept).filter(([, t]) => t));
      if (Object.keys(next).length) node.webmcp = next;
      else delete node.webmcp;
      return {};
    }
    case 'appearStagger': {
      if (!def || node.kind !== 'repeat') fail('Only a repeated list in a component’s design staggers its items’ entrances.');
      if (typeof v !== 'boolean') fail('appearStagger is true or false.');
      if (v) node.appearStagger = true;
      else delete node.appearStagger;
      return {};
    }
  }
}

// ---------------------------------------------------------------------------
// Instance properties
// ---------------------------------------------------------------------------

/** The key of one field of one list item, for the fields a batch sets itself. */
const itemFieldKey = (owner: OwnerRef, nodeId: string, prop: string, itemId: string, field: string) => JSON.stringify([owner.kind, owner.id, nodeId, prop, itemId, field]);

/**
 * The list item fields a batch sets by name: a field edit, the fields of an item patch, and the fields of the
 * items a whole list carries. A link set this way is the caller's choice, whatever order the batch puts it in,
 * so an edit to its visible text in the same batch never moves it.
 */
function explicitItemFields(ops: EditOperation[]): Set<string> {
  const out = new Set<string>();
  const row = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  for (const op of ops) {
    if (op.type !== 'instance.setProp') continue;
    const add = (itemId: string, fields: string[]) => fields.forEach((f) => out.add(itemFieldKey(op.owner, op.nodeId, op.prop, itemId, f)));
    if (op.itemId && op.field) add(op.itemId, [op.field]);
    else if (op.itemId && row(op.value)) add(op.itemId, Object.keys(op.value));
    else if (!op.itemId && Array.isArray(op.value)) for (const it of op.value) if (row(it) && typeof it.id === 'string') add(it.id, Object.keys(it));
  }
  return out;
}

/**
 * Keep an item's email or phone link with the visible text an edit changed (`sent` holds the fields the edit
 * names): when the old text showed what the link opens and the new text is an address or number too, the link
 * opens the new one. A deliberate label ("Call reception"), a link the edit sets itself, and a pair that already
 * disagreed stay as they are. Returns the link fields that moved.
 */
function followItemLinks(state: ProjectState, def: ComponentDefinition, op: Op<'instance.setProp'>, before: ListItem, next: ListItem, sent: Record<string, unknown>, ctx: ApplyContext): string[] {
  const moved: string[] = [];
  const pairs = itemLinkPairs(def, op.prop);
  if (!pairs.length) return moved;
  // The batch may name the item by its own ID or by the ID of the default it was copied from (see placedItemIndex).
  const schema = def.properties[op.prop];
  const defaults = schema?.type === 'list' && Array.isArray(schema.default) ? (schema.default as unknown[]) : [];
  const copiedFrom = defaults.flatMap((d) => (d && typeof d === 'object' && typeof (d as ListItem).id === 'string' && placedItemId(op.owner, op.nodeId, (d as ListItem).id) === before.id ? [(d as ListItem).id] : []));
  const names = [before.id, ...(op.itemId ? [op.itemId] : []), ...copiedFrom];
  for (const { text, link } of pairs) {
    const explicit = names.some((id) => ctx.explicitItemFields?.has(itemFieldKey(op.owner, op.nodeId, op.prop, id, link)));
    if (!Object.hasOwn(sent, text) || Object.hasOwn(sent, link) || explicit) continue;
    // Lines that are each a number are a list, even once a one-line field joins them.
    const to = joinedLines(sent[text]) === null ? null : followText(before[text], next[text], before[link]);
    if (!to) continue;
    try {
      next[link] = normalizeLink(to, state, `${def.name} → ${link}`);
    } catch (e) {
      // A link that cannot carry the new text (an old subject this version refuses) stays as it was.
      if (e instanceof EngineError) continue;
      throw e;
    }
    moved.push(link);
  }
  return moved;
}

/** What countedLinks reads of a property's schema: its type, and a list item's or an object's fields. */
type LinkShape = { type: string; fields?: Record<string, { type: string }> };

/** Where a value is: a list's item by its ID, so a moved item is where it was. */
const placeOf = (x: unknown, i: number): string => (typeof (x as { id?: unknown } | null)?.id === 'string' ? (x as { id: string }).id : String(i));

/**
 * The counted links in a property's value, as they are stored, each by where it is, as its schema says: `L` for a link
 * field, `T` for a link on words (rich text, a table's cells).
 */
function countedLinks(schema: LinkShape, v: unknown, at = '', out = new Map<string, string>()): Map<string, string> {
  const fields = (x: unknown, here: string) => {
    if (x && typeof x === 'object' && !Array.isArray(x)) for (const [k, f] of Object.entries(schema.fields ?? {})) countedLinks(f, (x as Record<string, unknown>)[k], `${here}.${k}`, out);
  };
  if (schema.type === 'link') {
    if (linkCount(v)) out.set(`L${at}`, JSON.stringify(v));
  } else if (schema.type === 'object') fields(v, at);
  else if (schema.type === 'list') {
    if (Array.isArray(v)) v.forEach((x, i) => fields(x, `${at}/${placeOf(x, i)}`));
  } else if (schema.type === 'richtext' || schema.type === 'table') wordLinks(v, at, out);
  return out;
}

function wordLinks(v: unknown, at: string, out: Map<string, string>): void {
  if (Array.isArray(v)) v.forEach((x, i) => wordLinks(x, `${at}/${placeOf(x, i)}`, out));
  else if (v && typeof v === 'object') {
    if (linkCount(v)) out.set(`T${at}`, JSON.stringify(v));
    else for (const [k, x] of Object.entries(v)) wordLinks(x, `${at}.${k}`, out);
  }
}

/**
 * A component whose own code draws its links without the attribute that counts them (countsLinks) has no click to
 * count: a count an edit brings to one of its links is refused, saying so, rather than stored to do nothing (#3614).
 */
function refuseUncounted(def: ComponentDefinition, schema: LinkShape, before: unknown, after: unknown, label: string): void {
  const fields = countsLinks(def);
  const text = countsLinks(def, true);
  if (fields && text) return;
  const had = countedLinks(schema, before);
  if ([...countedLinks(schema, after)].some(([at, l]) => had.get(at) !== l && !(at.startsWith('T') ? text : fields))) fail(`${label}: ${def.name} draws its own links, so a click on one cannot be counted yet. Send the link without count.`);
}

function instanceSetProp(state: ProjectState, op: Op<'instance.setProp'>, ctx: ApplyContext = {}): OpResult {
  const { node, def } = instanceTarget(state, op.owner, op.nodeId);
  const schema = def.properties[op.prop];
  if (!schema) fail(`"${def.name}" has no property "${op.prop}". Properties: ${Object.keys(def.properties).join(', ')}.`);
  refuseBound(state, op.owner, node.props[op.prop], schema.label);
  // What the edit changes of a value kept through changes of the site's details is the author's again (#1368).
  const settleKeeps = watchDetailKeeps(node, op.prop, Object.hasOwn(node.props, op.prop) ? node.props[op.prop] : schema.default, schema);
  if (op.itemId) {
    if (schema.type !== 'list') fail(`"${op.prop}" is not a list.`);
    refuseFeed(schema);
    // A placement without its own list shows the definition's items, so an edit to one of them starts from those.
    const own = node.props[op.prop];
    const list = (Array.isArray(own) ? own : clone(schema.default)) as Array<ListItem>;
    const idx = placedItemIndex(list, op.owner, node.id, op.itemId);
    if (idx < 0) fail(`Item "${op.itemId}" not found in ${schema.label}.`);
    const before = list[idx];
    let next: ListItem;
    let sent: Record<string, unknown>;
    if (op.field) {
      const f = schema.fields[op.field];
      if (!f) fail(`${schema.itemLabel} has no field "${op.field}". Fields: ${Object.keys(schema.fields).join(', ')}.`);
      next = normalizeItem(schema, { ...before, [op.field]: op.value }, state, itemPath(schema, `${def.name} → ${schema.label}`, idx), { id: before.id } as never, before);
      sent = { [op.field]: op.value };
    } else {
      if (!op.value || typeof op.value !== 'object' || Array.isArray(op.value)) fail(`${schema.itemLabel}: send the item's fields as an object, or name one field.`);
      next = normalizeItem(schema, op.value as Record<string, unknown>, state, itemPath(schema, `${def.name} → ${schema.label}`, idx), before, before);
      sent = op.value && typeof op.value === 'object' && !Array.isArray(op.value) ? (op.value as Record<string, unknown>) : {};
    }
    refuseUncounted(def, { type: 'object', fields: schema.fields }, before, next, `${def.name} → ${schema.label}`);
    const followed = followItemLinks(state, def, op, before, next, sent, ctx);
    const was = [...list];
    list[idx] = next;
    // Turning off "show under the link above" puts a link at the menu's top level.
    refuseTopLevelGrowth(schema, was, list, `${def.name} → ${schema.label}`);
    node.props[op.prop] = [...list];
    settleKeeps(node.props[op.prop]);
    return followed.length ? { followed } : {};
  }
  if (op.field !== undefined) {
    // One field of an object: the rest keep what the placement shows now (its own value, or the definition's).
    if (schema.type !== 'object') fail(`"${op.prop}" is not an object or a list; leave out field.`);
    if (!Object.hasOwn(schema.fields, op.field)) fail(`${schema.label} has no field "${op.field}". Fields: ${Object.keys(schema.fields).join(', ')}.`);
    const own = node.props[op.prop];
    if (isBinding(own)) fail(`${schema.label} comes from the enclosing component's own property; edit it there.`);
    const current = own && typeof own === 'object' && !Array.isArray(own) ? own : schema.default;
    const value = normalizeProp(schema, { [op.field]: op.value }, state, `${def.name} → ${schema.label}`, current);
    refuseUncounted(def, schema, current, value, `${def.name} → ${schema.label}`);
    node.props[op.prop] = value;
    settleKeeps(node.props[op.prop]);
    return {};
  }
  const value = normalizePlacedProp(def, op.prop, schema, op.value, state, `${def.name} → ${schema.label}`, node.props[op.prop]);
  refuseUncounted(def, schema, Object.hasOwn(node.props, op.prop) ? node.props[op.prop] : schema.default, value, `${def.name} → ${schema.label}`);
  node.props[op.prop] = value;
  releaseKept(node, op.prop);
  settleKeeps(node.props[op.prop]);
  return {};
}

/**
 * Drops a placement's own value for a property, so it shows the component's current default and follows it from then
 * on (#2831). A list stays the placement's own: its items carry IDs that its styles and edits find them by.
 */
function instanceResetProp(state: ProjectState, op: Op<'instance.resetProp'>): OpResult {
  const { node, def } = instanceTarget(state, op.owner, op.nodeId);
  const schema = def.properties[op.prop];
  if (!schema) fail(`"${def.name}" has no property "${op.prop}". Properties: ${Object.keys(def.properties).join(', ')}.`);
  if (schema.type === 'list') fail(`${schema.label} is a list: a placement keeps its own items. Edit, add or remove them instead.`);
  refuseBound(state, op.owner, node.props[op.prop], schema.label);
  if (!Object.hasOwn(node.props, op.prop)) return {};
  delete node.props[op.prop];
  releaseKept(node, op.prop);
  dropDetailKeeps(node, op.prop);
  return {};
}

/**
 * Runs an edit of an instance's property and, when it edits a contact form's fields, settles their submission
 * keys so no answer moves to another key as a side effect (see form-keys.ts).
 */
function keepingFormKeys(state: ProjectState, op: Op<'instance.setProp' | 'instance.listInsert' | 'instance.listRemove' | 'instance.listMove'>, run: () => OpResult): OpResult {
  const { node, def } = instanceTarget(state, op.owner, op.nodeId);
  if (op.prop !== 'fields') return run();
  if (!namesFormFields(def)) {
    const result = run();
    // A copy of the form (made unique) names its own keys, but its questions still let go of their collections.
    if (node.choiceSources) pruneChoiceSources(node, Array.isArray(node.props.fields) ? (node.props.fields as ListItem[]) : []);
    return result;
  }
  const stored = node.props.fields;
  // An instance without its own list shows the definition's; a list bound from outside has no keys to keep.
  const before = clone(stored === undefined ? def.properties.fields.default : Array.isArray(stored) ? stored : []) as FormField[];
  const result = run();
  const after = node.props.fields;
  if (Array.isArray(after)) {
    const at = op.type === 'instance.setProp' && op.itemId && op.field === 'name' ? placedItemIndex(after as ListItem[], op.owner, node.id, op.itemId) : -1;
    const cleared = at >= 0 ? [(after as ListItem[])[at].id] : [];
    node.props.fields = settleFormKeys(before, after as ListItem[], new Set(cleared), formDefaults(def));
    // A question removed, or no longer a dropdown or single choice, takes its collection connection with it.
    pruneChoiceSources(node, node.props.fields as ListItem[]);
  }
  return result;
}

/**
 * One step of a table edit, by row and column ID, on the table the placement shows now (its own, or the
 * definition's while it has none). A step whose row or column has gone is refused.
 */
function tableEdit(state: ProjectState, op: Op<'instance.editTable'>): OpResult {
  const { node, def } = instanceTarget(state, op.owner, op.nodeId);
  const schema = def.properties[op.prop];
  if (!schema) fail(`"${def.name}" has no property "${op.prop}". Properties: ${Object.keys(def.properties).join(', ')}.`);
  if (schema.type !== 'table') fail(`"${op.prop}" is not a table property.`);
  refuseBound(state, op.owner, node.props[op.prop], schema.label);
  const current = Object.hasOwn(node.props, op.prop) ? node.props[op.prop] : clone(schema.default);
  const r = editTable(current, op, `${def.name} → ${schema.label}`, tableCell(state));
  node.props[op.prop] = requireValue(schema, r.value, `${def.name} → ${schema.label}`, current);
  return r.rowId ? { rowId: r.rowId } : r.columnId ? { columnId: r.columnId } : {};
}

function listInsert(state: ProjectState, op: Op<'instance.listInsert'>): OpResult {
  const { node, schema } = listTarget(state, op.owner, op.nodeId, op.prop);
  const list = [...(node.props[op.prop] as Array<{ id: string }>)];
  if (schema.max !== undefined && list.length >= schema.max) fail(`${schema.label} allows at most ${schema.max} items.`);
  const at = op.index === undefined ? list.length : Math.min(op.index, list.length);
  // New items start from the schema's field defaults, never from another item's content.
  const item = normalizeItem(schema, op.item, state, itemPath(schema, `${state.components[node.definitionId]?.name ?? 'The component'} → ${schema.label}`, at));
  item.id = newId('i');
  const def = state.components[node.definitionId];
  if (def) refuseUncounted(def, { type: 'object', fields: schema.fields }, undefined, item, `${def.name} → ${schema.label}`);
  const before = [...list];
  list.splice(at, 0, item);
  refuseTopLevelGrowth(schema, before, list, `${state.components[node.definitionId]?.name ?? 'The component'} → ${schema.label}`);
  node.props[op.prop] = list;
  return { itemId: item.id };
}

// ---------------------------------------------------------------------------
// Tokens and site
// ---------------------------------------------------------------------------

function assertNoTokenCycles(state: ProjectState) {
  if (findTokenCycleIn(state, 'light')) fail('That change would make site styles refer to each other in a loop.');
  const dark = findTokenCycleIn(state, 'dark');
  if (dark) fail(`That change would make the dark palette's colors refer to each other in a loop, through "${declaredTokens(state).find((t) => t.id === dark)?.label ?? dark}". Give one of them a color of its own in the dark palette.`);
}

/** What each kind of site style is called in messages. */
const TOKEN_KIND: Record<TokenGroup, string> = { color: 'color', font: 'font', text: 'text', space: 'spacing', container: 'page width', radius: 'corner', shadow: 'shadow', border: 'border' };

/** `carried` are font families a value may lead with though the project has no file for them (see resolveFontStack). */
function tokenSet(state: ProjectState, op: Op<'token.set'>, carried?: readonly string[]): OpResult {
  const tdef = declaredTokens(state).find((t) => t.id === op.tokenId) ?? fail(`Token "${op.tokenId}" does not exist.`);
  const custom = state.tokens.custom.find((t) => t.id === op.tokenId);
  if (op.value === null) {
    // A custom style's value is its own: there is no theme default under it to go back to.
    if (custom) fail(`"${custom.label}" is one of your own site styles, so it has no theme default to go back to. Give it a new value, or remove it.`);
    delete state.tokens.overrides[op.tokenId];
    // The theme's own value can link to a style that now links back.
    assertNoTokenCycles(state);
    return {};
  }
  const v = op.value as Record<string, unknown>;
  if (v && typeof v === 'object' && !Array.isArray(v) && 'token' in v) state.tokens.overrides[op.tokenId] = { token: tokenLinkTarget(effectiveTokens(state), tdef, v) };
  else tokenSetLiteral(state, tdef, op.value, carried);
  // A custom style has no theme default to return to: its value is its own, not an override.
  if (custom && Object.hasOwn(state.tokens.overrides, op.tokenId)) {
    custom.value = state.tokens.overrides[op.tokenId];
    delete state.tokens.overrides[op.tokenId];
  }
  assertNoTokenCycles(state);
  return {};
}

/** The style a link names, checked: exactly { token }, an existing style of the same kind, leading to a value in `tokens`. */
function tokenLinkTarget(tokens: TokenDef[], tdef: TokenDef, v: Record<string, unknown>): string {
  // A reference is exactly { token } naming an existing style of the same kind.
  if (typeof v.token !== 'string' || Object.keys(v).length !== 1) fail('A site style reference must be { "token": "group.name" }.');
  // Text styles are written out metric by metric, so one cannot stand in for another as a whole.
  if (tdef.group === 'text') fail(`"${tdef.label}" is a text style, and a text style cannot follow another text style. Change its font, size or spacing instead.`);
  const target = tokens.find((t) => t.id === v.token) ?? fail(`Token "${v.token}" does not exist.`);
  if (target.group !== tdef.group) fail(`"${tdef.label}" can only follow another ${TOKEN_KIND[tdef.group]} style, and "${target.label}" is a ${TOKEN_KIND[target.group]} style.`);
  // The style followed must lead to a value: every style further along it exists and is the same kind.
  const seen = new Set([target.id, tdef.id]);
  for (let cur = linkOf(target.value, target.group); cur && !seen.has(cur); ) {
    seen.add(cur);
    const next = tokens.find((t) => t.id === cur) ?? fail(`"${target.label}" follows "${cur}", which does not exist. Link to another style, or give "${target.label}" its own value first.`);
    if (next.group !== tdef.group) fail(`"${target.label}" follows "${next.label}", which is a ${TOKEN_KIND[next.group]} style.`);
    cur = linkOf(next.value, next.group);
  }
  return target.id;
}

/**
 * A colour of the dark palette: a colour, a link to another colour (followed within the dark palette), or null to
 * show its light colour again. The site must have a dark palette turned on.
 */
function tokenSetDark(state: ProjectState, op: Op<'token.set'>): OpResult {
  const tdef = declaredTokens(state).find((t) => t.id === op.tokenId) ?? fail(`Token "${op.tokenId}" does not exist.`);
  if (tdef.group !== 'color') fail(`Only colors have a dark palette, and "${tdef.label}" is a ${TOKEN_KIND[tdef.group]} style.`);
  if (!hasDarkPalette(state.tokens)) fail('This site has one palette. Give it a dark palette first, in Site styles > Colors.');
  const dark = (state.tokens.darkOverrides ??= {});
  if (op.value === null) delete dark[op.tokenId];
  else {
    const v = op.value as Record<string, unknown>;
    if (v && typeof v === 'object' && !Array.isArray(v) && 'token' in v) dark[op.tokenId] = { token: tokenLinkTarget(effectiveTokens(state, 'dark'), tdef, v) };
    else {
      const color = typeof op.value === 'string' ? normalizeColorText(op.value) : undefined;
      const err = color !== undefined ? validateStyleValue('color', color) : `"${String(op.value)}" is not a color.`;
      if (err) fail(err);
      dark[op.tokenId] = color!;
    }
  }
  assertNoTokenCycles(state);
  return {};
}

/** A dark palette made from the light one as it stands. */
function madeDarkPalette(state: ProjectState) {
  const theme = getTheme(state.site.themeId);
  return deriveDarkPalette(effectiveTokens(state), theme.tokens, theme.contrastPairs ?? []);
}

/**
 * Every theme style back to its theme value, with a dark palette made from the light one (shown or kept while the site
 * has one palette) made again from the restored colours; colours only staged for a first one stay staged. It is one
 * step because no order of single changes is safe: a light reset can loop through the old dark palette's links, and a
 * palette made before the resets has the old colours. Only the end state is checked. The site's own motion style goes
 * too, so it shows its theme's again (catalogue/motion.ts).
 */
function tokenResetAll(state: ProjectState): OpResult {
  for (const t of getTheme(state.site.themeId).tokens) delete state.tokens.overrides[t.id];
  delete state.tokens.motion;
  if (state.tokens.darkOverrides && !state.tokens.darkPending) state.tokens.darkOverrides = madeDarkPalette(state);
  assertNoTokenCycles(state);
  return {};
}

/**
 * Which palettes visitors get. The dark palette is made from the light one the first time it is turned on (or again,
 * on request), and kept while the site goes back to one palette, so turning it on again restores it as it was.
 */
function tokenSetColorScheme(state: ProjectState, op: Op<'token.setColorScheme'>): OpResult {
  const t = state.tokens;
  if (op.mode === 'single') {
    if (op.regenerate) fail('A site with one palette has no dark palette to make. Choose a mode with a dark palette.');
    delete t.colorSchemeMode;
    return {};
  }
  t.colorSchemeMode = op.mode;
  const staged = t.darkPending && t.darkOverrides && typeof t.darkOverrides === 'object' ? t.darkOverrides : null;
  if (op.regenerate || staged || !t.darkOverrides || typeof t.darkOverrides !== 'object') {
    // The dark colours imported components brought before it was ever on are their own, beside the theme's made ones.
    t.darkOverrides = { ...madeDarkPalette(state), ...staged };
  }
  delete t.darkPending;
  assertNoTokenCycles(state);
  return {};
}

/**
 * The site's motion style (see shared/motion.ts), or none (`null`). It is the site's to choose, so it reaches every
 * page at once; which sections take it is engine/entrance.ts's to say.
 */
function tokenSetMotion(state: ProjectState, op: Op<'token.setMotion'>): OpResult {
  const m: unknown = op.motion;
  if (m === null) {
    delete state.tokens.motion;
    return {};
  }
  if (!m || typeof m !== 'object' || Array.isArray(m)) fail('Give the site\'s motion style an entrance and a speed, or null to remove it.');
  const { entrance, speed, pageTransition, ...extra } = m as Record<string, unknown>;
  if (Object.keys(extra).length) fail(`A motion style has an entrance, a speed and a page transition only, not ${Object.keys(extra).join(', ')}.`);
  if (!(entrance === 'none' || isAppearPreset(entrance))) fail(`A site's entrance is none, ${APPEAR_PRESETS.join(', ')}.`);
  if (!isMotionSpeed(speed)) fail(`A site's motion speed is ${MOTION_SPEEDS.join(', ')}.`);
  if (pageTransition !== undefined && !isPageTransition(pageTransition)) fail(`A site's page transition is ${PAGE_TRANSITIONS.join(', ')}.`);
  // Pages change at once unless the style says otherwise, so only a cross-fade is stored.
  const next: SiteMotion = { entrance, speed, ...(pageTransition === 'cross-fade' ? { pageTransition } : {}) };
  // The style it has already (stored in any key order) is no change, so it records no History step.
  const was = state.tokens.motion as Record<string, unknown> | undefined;
  if (was && Object.keys(was).length === Object.keys(next).length && was.entrance === entrance && was.speed === speed && was.pageTransition === next.pageTransition) return {};
  state.tokens.motion = next;
  return {};
}

const TEXT_KEYS = ['family', 'size', 'lineHeight', 'weight', 'tracking', 'transform'] as const;

/** Check a literal value for a style's kind and store it as the style's override. */
function tokenSetLiteral(state: ProjectState, tdef: TokenDef, v: unknown, carried?: readonly string[]) {
  const id = tdef.id;
  if (tdef.group === 'color') {
    if (typeof v !== 'string') fail(`"${String(v)}" is not a color.`);
    const color = normalizeColorText(v);
    const err = validateStyleValue('color', color);
    if (err) fail(err);
    state.tokens.overrides[id] = color;
  } else if (tdef.group === 'text') {
    if (!v || typeof v !== 'object' || Array.isArray(v)) fail('Text styles need { family, size, lineHeight, weight, tracking }.');
    // A text style saved as a link to another (hand-edited, or from an older version) starts from what it is
    // written out with: the text style it follows, or the theme's own metrics when the link leads nowhere.
    const declared = getTheme(state.site.themeId).tokens.find((t) => t.id === id)?.value;
    const cur = textStyleValue(effectiveTokens(state), id, declared) ?? undefined;
    // Only the text-style keys are kept, so nothing else can change how the style is written out.
    const merged: Record<string, unknown> = Object.fromEntries(TEXT_KEYS.map((k) => [k, Object.hasOwn(v, k) ? (v as Record<string, unknown>)[k] : cur?.[k]]).filter(([, x]) => x !== undefined));
    if (merged.family === undefined || merged.family === null || merged.family === '') fail('Text styles need a font family.');
    for (const k of ['size', 'lineHeight', 'tracking'] as const) {
      const x = merged[k];
      const s = typeof x === 'number' && Number.isFinite(x) ? String(x) : typeof x === 'string' ? x : '';
      if (!s.trim() || !/^[0-9a-z.,%+\-*/ ()]+$/i.test(s) || !isSafeCssValue(s)) fail(`Invalid ${k} "${x === undefined ? '' : String(x)}".`);
    }
    const w = textWeight(merged.weight);
    if (!Number.isFinite(w) || w < 100 || w > 900) fail('Weight must be between 100 and 900.');
    merged.weight = w;
    const fam = merged.family as unknown;
    if (fam && typeof fam === 'object') {
      const ref = (fam as { token?: unknown }).token;
      if (typeof ref !== 'string' || !effectiveTokens(state).some((t) => t.id === ref && t.group === 'font')) fail('A text style font must reference an existing font token.');
    } else if (Object.hasOwn(v, 'family')) {
      // Only a family being set now is checked, so an older value never blocks an unrelated change.
      if (!/^[\p{L}\p{N}_\s'",.-]{1,200}$/u.test(String(fam)) || !isSafeCssValue(String(fam))) fail('Font names may contain letters, numbers, spaces, quotes, commas and hyphens only.');
      const font = resolveFontStack(state, String(fam), carried);
      if ('error' in font) fail(font.error);
      merged.family = font.stack;
    }
    if (merged.transform !== undefined && !['none', 'uppercase', 'lowercase', 'capitalize'].includes(String(merged.transform))) fail('Text transform must be none, uppercase, lowercase or capitalize.');
    state.tokens.overrides[id] = merged as unknown as TokenValue;
  } else if (tdef.group === 'font') {
    const s = String(v);
    if (!/^[\p{L}\p{N}_\s'",.-]+$/u.test(s) || s.length > 200 || !isSafeCssValue(s)) fail('Font stacks may contain names, quotes, commas and hyphens only.');
    const font = resolveFontStack(state, s, carried);
    if ('error' in font) fail(font.error);
    state.tokens.overrides[id] = font.stack;
  } else if (tdef.group === 'space' || tdef.group === 'container' || tdef.group === 'radius') {
    const s = typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
    const negative = tdef.group === 'space';
    if (!isTokenLength(s, { negative }) || s.length > 200 || !isSafeCssValue(s))
      fail(`"${(s || String(v)).slice(0, 60)}" is not a valid length for ${tdef.label}. Use a ${negative ? '' : 'positive '}value such as 24px, 1.5rem, 50% or clamp(1rem, 2vw, 2rem).`);
    state.tokens.overrides[id] = s;
  } else {
    const s = String(v);
    if (!/^[0-9a-z.,%+\-*/ ()#]+$/i.test(s) || s.length > 200 || !isSafeCssValue(s)) fail(`Invalid value "${s}".`);
    state.tokens.overrides[id] = v as TokenValue;
  }
}

function customToken(state: ProjectState, tokenId: string): TokenDef {
  const t = state.tokens.custom.find((x) => x.id === tokenId);
  if (t) return t;
  if (getTheme(state.site.themeId).tokens.some((x) => x.id === tokenId)) fail(`"${tokenId}" belongs to the theme. Only your own site styles can be renamed or removed.`);
  fail(`Token "${tokenId}" does not exist.`);
}

function tokenCreate(state: ProjectState, op: Op<'token.create'>): OpResult {
  if (state.tokens.custom.length >= 200) fail('A project can have at most 200 custom site styles.');
  if (op.value === null || op.value === undefined || op.value === '') fail('A new site style needs a value.');
  if (op.group === 'text') {
    const v = op.value as Record<string, unknown>;
    if (v && typeof v === 'object' && 'token' in v) fail('A text style cannot follow another text style. Start it from one instead, and change its font, size or spacing.');
    const missing = ['family', 'size', 'lineHeight', 'weight', 'tracking'].filter((k) => !v || typeof v !== 'object' || v[k] === undefined || v[k] === '');
    if (missing.length) fail(`A text style needs ${missing.join(', ')}.`);
    // Only the text-style keys are kept, so nothing else can change how the style is generated.
    op = { ...op, value: Object.fromEntries(['family', 'size', 'lineHeight', 'weight', 'tracking', 'transform'].filter((k) => v[k] !== undefined).map((k) => [k, v[k]])) };
  }
  // Custom IDs carry a "custom-" step so a later theme token can never take the same name.
  const base = `${op.group}.custom-${slugify(op.label) || 'style'}`;
  const taken = new Set(effectiveTokens(state).map((t) => t.id));
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
  const def: TokenDef = { id, label: op.label.trim(), group: op.group, value: op.value as TokenValue };
  if (op.description?.trim()) def.description = op.description.trim();
  state.tokens.custom.push(def);
  // The value passes the same checks as token.set, which keeps it as the style's own value.
  tokenSet(state, { type: 'token.set', tokenId: id, value: op.value });
  return { tokenId: id };
}

/** A token's value with references followed, for turning its uses into explicit values. */
function resolvedTokenValue(state: ProjectState, tokenId: string, scheme: 'light' | 'dark' = 'light'): TokenValue | undefined {
  const tokens = effectiveTokens(state, scheme);
  let v = tokens.find((t) => t.id === tokenId)?.value;
  const seen = new Set([tokenId]);
  while (v && typeof v === 'object' && 'token' in v) {
    const ref = (v as { token: string }).token;
    if (seen.has(ref)) fail('That site style refers to itself in a loop.');
    seen.add(ref);
    v = tokens.find((t) => t.id === ref)?.value;
  }
  if (v === undefined) fail('That site style refers to a style that does not exist.');
  return v;
}

function tokenRemove(state: ProjectState, op: Op<'token.remove'>): OpResult {
  const t = customToken(state, op.tokenId);
  const uses = tokenUsageCounts(state)[t.id] ?? 0;
  // CSS text (code component sources, literal values) can name the variable; it cannot be rewritten safely.
  const literal = literalTokenUses(state, t.id);
  if (literal.length) fail(`"${t.label}" is written into ${literal.join(', ')}. Change those first.`);
  if (op.replacementTokenId) tokenReplace(state, t.id, op.replacementTokenId);
  else if (uses) {
    if (!op.detach)
      throw new EngineError('VALIDATION_FAILED', `"${t.label}" is used ${uses} time${uses === 1 ? '' : 's'}. Choose a replacement style, or keep its current value where it is used.`, { references: uses });
    if (t.group === 'text') fail('A text style cannot be kept as a plain value. Choose a replacement text style.');
    // A token property always holds a token, so its uses can only move to another one.
    const props = tokenPropUsageCounts(state)[t.id] ?? 0;
    if (props) fail(`"${t.label}" is chosen by ${props} component propert${props === 1 ? 'y' : 'ies'}, which can only hold a site style. Choose a replacement style.`);
    const literal = resolvedTokenValue(state, t.id);
    // A colour can look different in the dark palette. Where it is used directly, one value cannot keep both; a
    // colour that follows it keeps each palette's value in that palette.
    const dark = t.group === 'color' && state.tokens.darkOverrides ? resolvedTokenValue(state, t.id, 'dark') : literal;
    const differs = JSON.stringify(dark) !== JSON.stringify(literal);
    // Kept while the dark palette is turned off too: turning it back on must find each use as it was.
    if (darkBlocksKeep(state, t))
      fail(`"${t.label}" has a different color in the dark palette${hasDarkPalette(state.tokens) ? '' : ' (kept for when it is turned back on)'}, so the places that use it cannot keep one color for both. Choose a replacement color.`);
    const darkMap = state.tokens.darkOverrides;
    // A dark palette never made yet makes the theme's own colours when it is first turned on: none is kept for them.
    const theme = state.tokens.darkPending ? new Set(getTheme(state.site.themeId).tokens.map((x) => x.id)) : null;
    forEachTokenRef(state, (id, site) => {
      if (id !== t.id) return;
      // A colour whose light value followed it, and has no dark value of its own, followed it in the dark palette too.
      if (differs && darkMap && typeof dark === 'string' && site.kind === 'token' && site.scheme === 'light' && site.tokenId && !Object.hasOwn(darkMap, site.tokenId) && !theme?.has(site.tokenId))
        darkMap[site.tokenId] = dark;
      site.replace(clone(site.scheme === 'dark' ? dark : literal));
    });
  }
  state.tokens.custom = state.tokens.custom.filter((x) => x.id !== t.id);
  delete state.tokens.overrides[t.id];
  if (state.tokens.darkOverrides) delete state.tokens.darkOverrides[t.id];
  return {};
}

function tokenReplace(state: ProjectState, fromId: string, toId: string): OpResult {
  const tokens = effectiveTokens(state);
  const from = tokens.find((t) => t.id === fromId) ?? fail(`Token "${fromId}" does not exist.`);
  const to = tokens.find((t) => t.id === toId) ?? fail(`Token "${toId}" does not exist.`);
  if (from.id === to.id) fail('Choose a different site style to replace it with.');
  if (from.group !== to.group) fail(`"${from.label}" is a ${from.group} style and "${to.label}" is a ${to.group} style; replace it with a ${from.group} style.`);
  let replaced = 0;
  forEachTokenRef(state, (id, site) => {
    if (id !== from.id) return;
    const only = site.kind === 'style' && site.property && Object.hasOwn(STYLE_PROP_MAP, site.property) ? STYLE_PROP_MAP[site.property].containerTokens : undefined;
    if (only && to.group === 'container' && !only.includes(to.id)) fail(`"${to.label}" is a page width, and ${STYLE_PROP_MAP[site.property!].label} uses "${from.label}" in ${site.label}: padding of that size would push the page sideways. Replace it with another spacing size or the page gutter.`);
    site.replace({ token: to.id });
    replaced++;
  });
  assertNoTokenCycles(state);
  return { replaced };
}

/**
 * The project's private brief (#518): only the fields given change, kept as typed. A brief left with nothing in
 * either field is no document at all, as for a project that never had one.
 */
function briefUpdate(state: ProjectState, op: Op<'brief.update'>): OpResult {
  if (op.description === undefined && op.notes === undefined) fail('brief.update needs a description or notes to change.');
  const description = op.description ?? briefText(state.brief, 'description');
  const notes = op.notes ?? briefText(state.brief, 'notes');
  if (!briefFilled(description) && !briefFilled(notes)) delete state.brief;
  else state.brief = { schemaVersion: state.brief?.schemaVersion ?? SCHEMA_VERSION, description, notes };
  return {};
}

/** The client handover note (#2406), kept as typed. A note of nothing but spaces is no document at all. */
function handoverUpdate(state: ProjectState, op: Op<'handover.update'>): OpResult {
  const published = handoverPublication(state.handover) ?? undefined;
  // The note cleared leaves no document, unless it still says where the site is published (#2655).
  if (!op.note.trim() && !published) delete state.handover;
  else state.handover = { schemaVersion: state.handover?.schemaVersion ?? SCHEMA_VERSION, note: op.note.trim() ? op.note : '', ...(published ? { published } : {}) };
  return {};
}

/**
 * The project's private to-do list (#1927). Each operation names its task by ID; the list keeps the author's order, done
 * and to-do together, and is no document at all once it holds no task, as for a project that never had one.
 */
function taskOp(state: ProjectState, op: Op<'task.add' | 'task.update' | 'task.setDone' | 'task.move' | 'task.remove' | 'task.clearCompleted'>): OpResult {
  const items = [...projectTasks(state)];
  const at = (id: string): number => {
    const i = items.findIndex((t) => t.id === id);
    if (i < 0) fail(`There is no task ${id} in the project's to-do list.`);
    return i;
  };
  switch (op.type) {
    case 'task.add': {
      if (items.some((t) => t.id === op.taskId)) fail(`The to-do list already has a task ${op.taskId}.`);
      if (items.length >= MAX_TASKS) fail(`The to-do list holds at most ${MAX_TASKS} tasks. Remove or clear some first.`);
      const task: ProjectTask = { id: op.taskId, title: op.title, done: false };
      if (op.note) task.note = op.note;
      if (op.target) task.target = op.target;
      items.splice(op.beforeId === undefined ? items.length : at(op.beforeId), 0, task);
      break;
    }
    case 'task.update': {
      if (op.title === undefined && op.note === undefined && op.target === undefined) fail('task.update needs a title, note or link to change.');
      const i = at(op.taskId);
      const task = { ...items[i] };
      if (op.title !== undefined) task.title = op.title;
      if (op.note === null || op.note === '') delete task.note;
      else if (op.note !== undefined) task.note = op.note;
      if (op.target === null) delete task.target;
      else if (op.target !== undefined) task.target = op.target;
      items[i] = task;
      break;
    }
    case 'task.setDone': {
      const i = at(op.taskId);
      if (items[i].done === op.done) return {};
      items[i] = { ...items[i], done: op.done };
      break;
    }
    case 'task.move': {
      // Within its group (to do, or completed), in the places that group holds in the list: the other group's tasks
      // keep theirs, so moving a task down and back up leaves the list as it was.
      if (op.anchorId === op.taskId) fail('A task cannot move beside itself.');
      const done = items[at(op.taskId)].done;
      if (items[at(op.anchorId)].done !== done) fail('A task moves among the tasks to do, or among the completed ones, not from one to the other.');
      const slots = items.flatMap((t, i) => (t.done === done ? [i] : []));
      const group = slots.map((i) => items[i]);
      const [task] = group.splice(group.findIndex((t) => t.id === op.taskId), 1);
      const anchor = group.findIndex((t) => t.id === op.anchorId);
      group.splice(op.side === 'before' ? anchor : anchor + 1, 0, task);
      slots.forEach((slot, k) => (items[slot] = group[k]));
      break;
    }
    case 'task.remove':
      items.splice(at(op.taskId), 1);
      break;
    case 'task.clearCompleted': {
      const left = items.filter((t) => !t.done);
      if (left.length === items.length) return {};
      items.splice(0, items.length, ...left);
      break;
    }
  }
  if (items.length) state.tasks = { schemaVersion: state.tasks?.schemaVersion ?? SCHEMA_VERSION, items };
  else delete state.tasks;
  return {};
}

/**
 * Change the site's search settings (shared/site-search.ts): only the fields given, each checked as the website will
 * use it. The site's own index is no setting, so it is stored as none; the SearchSocket fields stay for a switch back.
 */
function setSiteSearch(s: ProjectState['site'], patch: NonNullable<Op<'site.update'>['search']> | null): void {
  if (patch === null) {
    delete s.search;
    return;
  }
  const next: SiteSearchSettings = s.search && typeof s.search === 'object' && !Array.isArray(s.search) ? { ...s.search } : {};
  if (patch.provider !== undefined) {
    if (patch.provider === 'searchsocket') next.provider = 'searchsocket';
    else delete next.provider;
  }
  if (patch.endpoint !== undefined) {
    const check = checkSearchEndpoint(patch.endpoint);
    if (!check.ok) fail(check.message);
    if (check.value) next.endpoint = check.value;
    else delete next.endpoint;
  }
  if (patch.pathPrefix !== undefined) {
    const check = checkSearchPathPrefix(patch.pathPrefix);
    if (!check.ok) fail(check.message);
    if (check.value) next.pathPrefix = check.value;
    else delete next.pathPrefix;
  }
  if (patch.scrollToText !== undefined) {
    if (patch.scrollToText) delete next.scrollToText;
    else next.scrollToText = false;
  }
  if (Object.keys(next).length) s.search = next;
  else delete s.search;
}

/**
 * One recovery link's label, changed alone: the link to that target keeps its place, and the other links stay as they
 * are, whatever changed them since the label was typed.
 */
function relabelNotFoundLink(state: ProjectState, change: NonNullable<Op<'site.update'>['notFoundLinkText']>) {
  const label = notFoundLinkLabel(change.label);
  if (!label) fail('A not-found page link needs a label.');
  const links = notFoundLinks(state.site);
  const at = links.findIndex((l) => l.link.type === change.link.type && l.link.target === change.link.target);
  if (at < 0) fail('The not-found page no longer has that link.');
  links[at] = { ...links[at], label };
  state.site.notFoundLinks = links;
}

/** Takes the not-found page's recovery links to a page or collection that is going out of the list. */
function dropNotFoundLinks(state: ProjectState, type: NotFoundLink['link']['type'], target: string) {
  const links = notFoundLinks(state.site);
  const kept = links.filter((l) => !(l.link.type === type && l.link.target === target));
  if (kept.length === links.length) return;
  if (kept.length) state.site.notFoundLinks = kept;
  else delete state.site.notFoundLinks;
}

/**
 * The not-found page's recovery links, replaced whole. A new link must lead somewhere the website has: a published
 * page, or a collection with an index. A link to a target the list already had stays even if its page has since become
 * a draft (the page leaves it out meanwhile), so editing another link, or its own label, never fails on it.
 */
function setNotFoundLinks(state: ProjectState, rows: NonNullable<Op<'site.update'>['notFoundLinks']>) {
  const kept = notFoundLinks(state.site);
  const next: NotFoundLink[] = rows.map((row, i) => {
    const label = notFoundLinkLabel(row.label);
    const at = `Not-found page link ${i + 1}`;
    if (!label) fail(`${at} needs a label.`);
    const link: NotFoundLink = { label, link: { type: row.link.type, target: row.link.target } };
    if (kept.some((k) => k.link.type === link.link.type && k.link.target === link.link.target)) return link;
    if (link.link.type === 'page') {
      const page = own(state.pages, link.link.target);
      if (!page) fail(`${at}: page "${link.link.target.slice(0, 60)}" does not exist.`);
      if (isDraftPage(state, page)) fail(`${at}: "${page.title}" is a draft, so visitors can't open it. Publish it first, or choose another page.`);
    } else if (!Object.hasOwn(collectionIndexRoutes(state), link.link.target)) {
      fail(`${at}: the website has no index page for collection "${link.link.target.slice(0, 60)}".`);
    }
    return link;
  });
  if (next.length) state.site.notFoundLinks = next;
  else delete state.site.notFoundLinks;
}

function siteUpdate(state: ProjectState, op: Op<'site.update'>): OpResult {
  const s = state.site;
  // The site's business details as its sections show them before the change (the hours are written in its language).
  const details = detailTexts(s);
  if (op.name !== undefined) {
    // One line, as the header, the footer and the browser title show it.
    const name = siteNameText(op.name);
    if (!name) fail('The site needs a name.');
    // The shared header and footer that showed the old name show the new one; a label of the author's own stays.
    const problem = carrySiteName(state, s.name, name);
    if (problem) fail(problem);
    s.name = name;
    // The project's own file names it as the site is called (#2755): the trust prompt, and a copy handed on, read it there.
    state.manifest.name = name;
  }
  if (op.language !== undefined) {
    const problem = siteLanguageProblem(state, op.language);
    if (problem) fail(problem);
    s.language = op.language;
  }
  // Automatic is no choice at all: the language decides.
  if (op.direction !== undefined) {
    if (op.direction === 'auto') delete s.direction;
    else s.direction = op.direction;
  }
  if (op.description !== undefined) {
    // The footer's tagline that showed the old description shows the new one; a tagline of the author's own stays.
    const problem = carrySiteDescription(state, s.description, op.description, (def, node, text) => {
      try {
        return { value: normalizeScalar(def.properties[TAGLINE_PROP] as ScalarPropSchema, text, state, `${def.name} → ${def.properties[TAGLINE_PROP].label}`, node.props[TAGLINE_PROP]) as string };
      } catch (e) {
        if (e instanceof EngineError) return { problem: e.message };
        throw e;
      }
    });
    if (problem) fail(problem);
    s.description = op.description;
  }
  if (op.baseUrl !== undefined) {
    // Checked and stored the way browsers and the site build read it, so every generated link agrees with it.
    const check = checkSiteUrl(op.baseUrl);
    if (!check.ok) fail(check.message);
    s.baseUrl = check.url || undefined;
  }
  if (op.favicon !== undefined) {
    if (op.favicon && own(state.assets.assets, op.favicon)?.kind !== 'image') fail('Favicon asset not found.');
    s.favicon = op.favicon;
  }
  if (op.socialImage !== undefined) {
    if (op.socialImage && own(state.assets.assets, op.socialImage)?.kind !== 'image') fail('Social image asset not found.');
    s.socialImage = op.socialImage;
  }
  // The not-found page's search box (shared/not-found.ts) is stored only while on; it waits for a search page if none.
  if (op.notFoundSearch !== undefined) {
    if (op.notFoundSearch) s.notFoundSearch = true;
    else delete s.notFoundSearch;
  }
  if (op.notFoundLinks !== undefined) setNotFoundLinks(state, op.notFoundLinks);
  if (op.notFoundLinkText) relabelNotFoundLink(state, op.notFoundLinkText);
  // Who can see the site (shared/site-visibility.ts): a holding mode is stored only while on, and the holding page's
  // text only while it is the author's own. Set before noindex, which says the mode the site is left in.
  if (op.visibility !== undefined) {
    if (op.visibility === 'public') delete s.visibility;
    else s.visibility = op.visibility;
  }
  // The password a Password protected site asks for (#2618), as its salted hash alone; kept while the site is Public.
  if (op.password !== undefined) {
    if (op.password === null) delete s.password;
    else if (!isSitePassword(op.password)) fail('The password record is not one a server can check.');
    else s.password = { iterations: op.password.iterations, salt: op.password.salt, hash: op.password.hash };
  }
  if (op.holdingTitle !== undefined || op.holdingMessage !== undefined) {
    const page = { ...s.holdingPage };
    if (op.holdingTitle !== undefined) {
      const title = op.holdingTitle.replace(/\s+/g, ' ').trim();
      if (title) page.title = title;
      else delete page.title;
    }
    if (op.holdingMessage !== undefined) {
      const message = op.holdingMessage.replace(/\r\n?/g, '\n').trim();
      if (message) page.message = message;
      else delete page.message;
    }
    s.holdingPage = page;
  }
  // The site-wide Hide from search engines (shared/seo.ts siteNoindex) is stored only while on; pages keep their own.
  // In a holding mode or Password protected it is those modes' own setting, on unless turned off, so Public's is kept
  // for the return.
  if (op.noindex !== undefined) {
    if (shownPageMode(s)) {
      const page = { ...s.holdingPage };
      if (op.noindex) delete page.noindex;
      else page.noindex = false;
      s.holdingPage = page;
    } else if (op.noindex) s.noindex = true;
    else delete s.noindex;
  }
  if (s.holdingPage && !Object.keys(s.holdingPage).length) delete s.holdingPage;
  // Agentic discovery (shared/llms.ts): each setting is stored only while it differs from its default (llmsTxt below).
  if (op.llmsFull !== undefined) {
    if (op.llmsFull) s.llmsFull = true;
    else delete s.llmsFull;
  }
  if (op.markdownMirrors !== undefined) {
    if (op.markdownMirrors) s.markdownMirrors = true;
    else delete s.markdownMirrors;
  }
  if (op.llmsSummary !== undefined) {
    const summary = op.llmsSummary.replace(/\s+/g, ' ').trim();
    if (summary) s.llmsSummary = summary;
    else delete s.llmsSummary;
  }
  // WebMCP (shared/webmcp.ts) is stored only while it is on.
  if (op.webmcp !== undefined) {
    if (op.webmcp) s.webmcp = true;
    else delete s.webmcp;
  }
  // The visitor's language selector (generator/language-selector.ts) is stored only while it is on.
  if (op.languageSelector !== undefined) {
    if (op.languageSelector) s.languageSelector = true;
    else delete s.languageSelector;
  }
  if (op.search !== undefined) setSiteSearch(s, op.search);
  // The site's own code (shared/site-code.ts), kept exactly as typed once it passes its check; nothing but space is none.
  if (op.headCode !== undefined) {
    if (!hasCode(op.headCode)) delete s.headCode;
    else {
      const problem = headCodeProblem(op.headCode);
      if (problem) fail(codeProblemText('Head code', problem));
      s.headCode = op.headCode;
    }
  }
  if (op.globalCss !== undefined) {
    if (!hasCode(op.globalCss)) delete s.globalCss;
    else {
      const problem = globalCssProblem(op.globalCss);
      if (problem) fail(codeProblemText('Custom CSS', problem));
      s.globalCss = op.globalCss;
    }
  }
  if (op.integrations !== undefined) setIntegrations(s, op.integrations);
  if (op.privacyConsent === true) s.privacyConsent = true;
  else if (op.privacyConsent === false) delete s.privacyConsent;
  if (op.verification !== undefined) setVerification(s, op.verification);
  // The header's links to the site's other languages (shared/language-switcher.ts), stored only while on.
  if (op.languageSwitcher !== undefined) {
    if (op.languageSwitcher) s.languageSwitcher = true;
    else delete s.languageSwitcher;
  }
  // The header menu keeps its own order unless it follows the pages (engine/header-order.ts): stored only then.
  if (op.headerMenuOrder !== undefined) {
    if (op.headerMenuOrder === 'follow') s.headerMenuOrder = 'follow';
    else delete s.headerMenuOrder;
  }
  // How the website is built (shared/deploy-target.ts): null puts back the default, picked when it is published (#2798).
  if (op.deployTarget !== undefined) {
    if (op.deployTarget === null) delete s.deployTarget;
    else s.deployTarget = op.deployTarget;
  }
  // The storefront's own settings (#3219) are kept only while they differ from the defaults; its templates stay.
  if (op.storefront) {
    const next = { ...s.storefront };
    if (op.storefront.cacheSeconds === null || op.storefront.cacheSeconds === CACHE_SECONDS) delete next.cacheSeconds;
    else if (op.storefront.cacheSeconds !== undefined) next.cacheSeconds = op.storefront.cacheSeconds;
    if (op.storefront.prerender === false) next.prerender = false;
    else if (op.storefront.prerender) delete next.prerender;
    if (Object.keys(next).length) s.storefront = next;
    else delete s.storefront;
  }
  if (op.visitorText) setVisitorText(s, op.visitorText.language, op.visitorText.text);
  if (op.siteText) setSiteText(s, op.siteText);
  // The crawler policy (shared/crawler-policy.ts) is kept only while it differs from the default.
  if (op.crawlerPolicy !== undefined) {
    const next = patchCrawlerPolicy(s.crawlerPolicy, op.crawlerPolicy);
    if (!next.ok) fail(next.message);
    if (next.value) s.crawlerPolicy = next.value;
    else delete s.crawlerPolicy;
  }
  // The llms.txt index (shared/llms.ts) follows the policy set just above while unset: on, or off while Crawlers keeps AI
  // search and AI assistants out. Turned off, it stays off whatever the policy becomes; turned on, it is kept only
  // against a policy whose default is off.
  if (op.llmsTxt !== undefined) {
    if (!op.llmsTxt) s.llmsTxt = false;
    else if (blocksAiReaders(crawlerRules(s))) s.llmsTxt = true;
    else delete s.llmsTxt;
  }
  if (op.identity !== undefined) {
    const next = patchIdentity(s.identity, op.identity, (id) => own(state.assets.assets, id)?.kind === 'image');
    if (!next.ok) fail(next.message);
    if (next.value) s.identity = next.value;
    else delete s.identity;
  }
  // The sections, links and footer that showed a detail (or its sample) show its new value (#1368); their own stay.
  // An edit of a detail also replaces a sample still shown of it when it leaves its value as it was (a section pasted in).
  const named = namedDetails(op.identity);
  const problem = carryBusinessDetails(state, details, named);
  if (problem) fail(problem);
  return {};
}

/**
 * Adds, changes or removes the integrations given (shared/integrations.ts), leaving the others as they are. Of one
 * given, only the settings given change, each checked: a new one needs every setting it cannot work without, and an
 * optional one given as "" is left out. One a hand edit left unusable keeps its other settings as they are, so they
 * can be corrected one at a time (the diagnostics say which). The integrations are stored only while one is added.
 */
function setIntegrations(site: ProjectState['site'], patch: NonNullable<Op<'site.update'>['integrations']>): void {
  const next: Record<string, unknown> = site.integrations && typeof site.integrations === 'object' && !Array.isArray(site.integrations) ? { ...site.integrations } : {};
  for (const [id, given] of Object.entries(patch)) {
    if (!isIntegrationId(id) || given === undefined) continue;
    if (given === null) {
      delete next[id];
      continue;
    }
    const { name, fields } = integration(id);
    const existing = !!next[id] && typeof next[id] === 'object' && !Array.isArray(next[id]);
    const before = existing ? (next[id] as Record<string, unknown>) : {};
    // Its own settings as stored, broken ones too (each corrected on its own); any it does not have (a hand edit's
    // misspelling) go, so correcting it in Site settings leaves nothing behind that keeps it from running.
    const settings: Record<string, unknown> = Object.fromEntries(fields.filter((f) => before[f.key] !== undefined).map((f) => [f.key, before[f.key]]));
    for (const field of fields) {
      if (given[field.key] === undefined) {
        // Not given: kept as stored. A new one needs every setting it cannot work without; one already added (a hand
        // edit left without one) is corrected a setting at a time, in any order.
        if (before[field.key] === undefined && !field.optional && !existing) fail(`${name}: ${integrationFieldProblem(field, '')}`);
        continue;
      }
      const problem = integrationFieldProblem(field, given[field.key]);
      if (problem) fail(`${name}: ${problem}`);
      const kept = field.text(given[field.key]);
      // What belongs to the value it had goes with it, unless this change gives it too.
      if (existing && kept !== field.text(before[field.key])) for (const key of field.resets ?? []) if (given[key] === undefined) delete settings[key];
      if (kept) settings[field.key] = kept;
      else delete settings[field.key];
    }
    next[id] = settings;
  }
  if (Object.keys(next).length) site.integrations = next as SiteIntegrations;
  else delete site.integrations;
}

/**
 * Sets or removes the search engine verification codes given (shared/site-verification.ts), leaving the others as they
 * are. A pasted <meta> tag keeps only its code. The codes are stored only while one is set.
 */
function setVerification(site: ProjectState['site'], patch: NonNullable<Op<'site.update'>['verification']>): void {
  const own: unknown = site.verification;
  const next: Record<string, string> = own && typeof own === 'object' && !Array.isArray(own) ? { ...(own as Record<string, string>) } : {};
  for (const { id } of VERIFICATION_SERVICES) {
    const input = patch[id];
    if (input === undefined) continue;
    const read = readVerification(id, input);
    if ('problem' in read) fail(`${verificationService(id).name}: ${read.problem}`);
    else if (read.code) next[id] = read.code;
    else delete next[id];
  }
  if (Object.keys(next).length) site.verification = next;
  else delete site.verification;
}

/**
 * Sets the author's wording for pieces of visitor text in one language. Empty wording restores the built-in one, and
 * a language left with none of its own is dropped, as is the whole map once it is empty.
 */
function setVisitorText(site: ProjectState['site'], language: string, text: Record<string, string>): void {
  if (!isLanguageCode(language)) fail(LANGUAGE_CODE_ERROR);
  const unknown = Object.keys(text).filter((key) => !isVisitorTextKey(key));
  if (unknown.length) fail(`“${unknown[0]}” is not a piece of visitor text. Use one of: ${VISITOR_TEXT_KEYS.join(', ')}.`);
  const code = visitorTextLanguage(language);
  const all = site.visitorText && typeof site.visitorText === 'object' && !Array.isArray(site.visitorText) ? { ...site.visitorText } : {};
  // The language's wording as the site reads it, under its lower-case code: a key written by hand in another case is
  // folded in, and pieces that say nothing are dropped.
  const own: Record<string, string> = ownVisitorTextFor({ visitorText: all }, code);
  for (const key of Object.keys(all)) if (visitorTextLanguage(key) === code) delete all[key];
  for (const key of VISITOR_TEXT_KEYS) {
    if (!Object.hasOwn(text, key) || text[key] === undefined) continue;
    const value = ownVisitorText(text[key], key);
    if (value) own[key] = value;
    else delete own[key];
  }
  if (Object.keys(own).length) all[code] = own;
  else delete all[code];
  if (Object.keys(all).length) site.visitorText = all;
  else delete site.visitorText;
}

/**
 * Sets the site's name and default search description in one of its other languages (shared/site-text.ts). Only the
 * pieces given change; "" puts back the site's own. A language left with neither is dropped, as is the whole map once it
 * is empty. The site's own language has no entry: its name and description are the site's.
 */
function setSiteText(site: ProjectState['site'], patch: NonNullable<Op<'site.update'>['siteText']>): void {
  const { language } = patch;
  if (!isLanguageCode(language)) fail(LANGUAGE_CODE_ERROR);
  if (isSiteLanguage(site, language)) fail(`${language} is the site's own language: set its name and description with name and description.`);
  const code = siteTextLanguage(language);
  const all: Record<string, SiteTextFields> = site.siteText && typeof site.siteText === 'object' && !Array.isArray(site.siteText) ? { ...site.siteText } : {};
  // The language's wording as the site reads it, under its lower-case code: a key written by hand in another case is
  // folded in, and pieces that say nothing are dropped.
  const own = ownSiteTextFor({ siteText: all }, code);
  for (const key of Object.keys(all)) if (siteTextLanguage(key) === code) delete all[key];
  for (const piece of SITE_TEXT_KEYS) {
    const given = patch[piece];
    if (given === undefined) continue;
    // A name is one line, as the site's own is.
    const text = piece === 'name' ? siteNameText(ownSiteText(given)) : ownSiteText(given);
    if (text.length > SITE_TEXT_LIMITS[piece]) fail(tooLongMessage(text.length, SITE_TEXT_LIMITS[piece]));
    if (text) own[piece] = text;
    else delete own[piece];
  }
  if (Object.keys(own).length) all[code] = own;
  else delete all[code];
  if (Object.keys(all).length) site.siteText = all;
  else delete site.siteText;
}

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

function projectDefId(name: string, prefix = 'proj'): string {
  return projectDefinitionId(name, prefix);
}

/**
 * A new managed project component holding one empty container, its root, ready for elements inserted into it. The
 * editor may name its ID, so the batch that creates it can also place it; any other ID is the engine's own.
 */
function componentCreate(state: ProjectState, op: Op<'component.create'>): OpResult {
  const name = op.name.trim();
  if (!name) fail('A component needs a name.');
  if (op.definitionId !== undefined) {
    if (!PROJECT_DEFINITION_ID.test(op.definitionId)) fail(`"${op.definitionId}" is not a project component ID.`);
    if (Object.hasOwn(state.components, op.definitionId)) fail(`Component "${op.definitionId}" already exists.`);
  }
  let id = op.definitionId ?? projectDefId(name);
  // A random suffix can repeat one already in use: never put the new design in place of an existing one.
  while (Object.hasOwn(state.components, id)) id = projectDefId(name);
  const [root] = primitiveNode(state, 'container');
  const def: ComponentDefinition = {
    schemaVersion: SCHEMA_VERSION,
    id,
    componentId: `project.${slugify(name) || 'component'}`,
    contractVersion: 1,
    kind: 'managed',
    owner: 'project',
    name,
    description: op.description?.trim() || 'Project component.',
    category: 'custom',
    tags: ['custom', 'project'],
    icon: 'component',
    properties: {},
    parts: { root: { nodeId: root.id, label: 'Root', ...withControls(root) } },
    tree: { rootIds: [root.id], nodes: { [root.id]: root } },
    provenance: { createdBy: 'user' },
    license: 'Project'
  };
  state.components[id] = def;
  return { definitionId: id, rootNodeId: root.id };
}

/** A storefront template made the project's own (engine/storefront-templates.ts): the one it already has, when it has one. */
function storefrontCustomize(state: ProjectState, op: Op<'storefront.customize'>): OpResult {
  if (!hasStorefront(state.site)) fail('The site is not connected to a Shopify store, so it has no storefront templates.');
  const own = customTemplate(state, op.kind);
  if (own) return { definitionId: own.id, rootNodeId: own.tree!.rootIds[0] };
  const def = customizedDefault(state, op.kind);
  do def.id = projectDefId(def.name);
  while (Object.hasOwn(state.components, def.id));
  state.components[def.id] = def;
  setTemplate(state.site, op.kind, def.id);
  return { definitionId: def.id, rootNodeId: def.tree!.rootIds[0] };
}

function copyDefinition(state: ProjectState, def: ComponentDefinition, name: string): ComponentDefinition {
  const copy = clone(def);
  copy.id = projectDefId(name);
  copy.owner = 'project';
  copy.name = name;
  copy.componentId = `project.${slugify(name) || 'component'}`;
  copy.category = def.category === 'shell' ? 'shell' : 'custom';
  copy.provenance = { ...copiedProvenance(def), forkedFrom: def.id, createdBy: 'user' };
  if (copy.kind === 'code') {
    copy.sourcePath = `${CUSTOM_DIR}/${pascal(name)}-${copy.id.slice(-5).replace(/[^A-Za-z0-9]/g, '')}.svelte`;
    copy.source ??= '';
    // The controls a release part offers are partly derived from its being the release's (partStyleControls): the copy
    // keeps them, written into its parts, since no tree says what its code draws.
    if (def.owner === 'theme') {
      for (const [k, part] of Object.entries(copy.parts)) {
        const offered = partStyleControls(def, k);
        if (offered) part.styleControls = offered;
      }
    }
  }
  state.components[copy.id] = copy;
  return copy;
}

function pascal(name: string): string {
  const words = name.replace(/[^a-zA-Z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  const out = words.map((w) => w[0].toUpperCase() + w.slice(1)).join('');
  return /^[A-Za-z]/.test(out) ? out : `Component${out}`;
}

/** Fork a theme-owned definition and rebind every use to the project-owned copy. */
export function ensureProjectOwned(state: ProjectState, defId: string): string {
  const def = own(state.components, defId) ?? fail(`Component "${defId}" does not exist.`);
  if (def.owner === 'project') return def.id;
  const copy = copyDefinition(state, def, def.name);
  copy.componentId = def.componentId;
  copy.category = def.category;
  // Theme-owned definitions are fixed theme data: uses inside them stay on the theme original.
  for (const { node, owner } of instancesOf(state, def.id)) {
    if (owner.kind === 'component' && state.components[owner.id]?.owner !== 'project') continue;
    node.definitionId = copy.id;
  }
  return copy.id;
}

function makeUnique(state: ProjectState, op: Op<'component.makeUnique'>): OpResult {
  const { node, def, tree } = instanceTarget(state, op.owner, op.nodeId);
  const copy = copyDefinition(state, def, op.name?.trim() || uniqueCopyName(state, def.name));
  rebindTo(state, tree, node, def, copy);
  return { definitionId: copy.id };
}

/**
 * A copy of a definition for some of its placements: the placements a change covers move to one project copy
 * they share, and every other keeps the original, which stays available to insert.
 */
function forkPlacements(state: ProjectState, op: Op<'component.fork'>): OpResult {
  const def = own(state.components, op.definitionId) ?? fail(`Component "${op.definitionId}" does not exist.`);
  const seen = new Set<string>();
  const uses = (op.placements ?? []).map(({ owner, nodeId }) => {
    const key = JSON.stringify([owner.kind, owner.id, nodeId]);
    if (seen.has(key)) fail(`"${nodeId}" is listed twice in placements.`);
    seen.add(key);
    const { node, tree } = instanceTarget(state, owner, nodeId);
    if (node.definitionId !== def.id) fail(`"${nodeId}" is not a placement of “${def.name}”.`);
    return { node, tree };
  });
  const of = instancesOf(state, def.id).length;
  const copy = copyDefinition(state, def, uniqueCopyName(state, def.name));
  for (const { node, tree } of uses) rebindTo(state, tree, node, def, copy);
  return { definitionId: copy.id, moved: uses.length, of };
}

/** Move one placement to a copy of its definition. The slot it sits in must take the copy too: one that names the
 *  original by its ID takes only the original. */
function rebindTo(state: ProjectState, tree: NodeTree, node: InstanceNode, def: ComponentDefinition, copy: ComponentDefinition) {
  const at = findParent(tree, node.id);
  const holder = at?.parentId && Object.hasOwn(tree.nodes, at.parentId) ? tree.nodes[at.parentId] : undefined;
  const decl = holder?.kind === 'instance' && at?.slot !== undefined ? slotDecl(state, holder, at.slot) : undefined;
  if (decl && !takesComponent(decl, copy))
    fail(`The “${decl.label}” slot of “${state.components[(holder as InstanceNode).definitionId]?.name ?? 'its component'}” takes ${slotAccepts(decl, state)}, not a copy of “${def.name}”. Move it out of the slot first.`);
  node.definitionId = copy.id;
}

/**
 * A component made of part of a document keeps what it holds, but not the interaction groups around it: a group state
 * a group outside it shows now would no longer show (a design's own rules follow only its own groups). Refused, naming
 * the element, rather than turning the effect off unseen.
 */
function refuseGroupStylesOut(state: ProjectState, tree: NodeTree, rootId: string) {
  const ids = new Set(subtreeIds(tree, rootId));
  const nearest = groupLookup(tree);
  const lookups = new Map<string, (nodeId: string) => string | null>();
  // The ancestors of a node inside what is taken come before those outside it, so the nearest group decides.
  const inside = (id: string) => {
    const g = nearest(id);
    return g !== null && ids.has(g);
  };
  for (const id of ids) {
    const n = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
    if (!n) continue;
    const before = nearest(id) !== null;
    const lost = (hasGroupStyles(n.styles) && before && !inside(id)) ||
      (n.kind === 'instance' &&
        Object.entries(n.overrides ?? {}).some(([pid, o]) => hasGroupStyles(o) && partInInteractionGroup(state.components[n.definitionId], pid, before, lookups) && !partInInteractionGroup(state.components[n.definitionId], pid, inside(id), lookups)));
    if (lost)
      fail(`“${displayName(state, n)}” has styles for while its card is hovered or has focus, from an interaction group around what the component would hold, which it would no longer follow. Make the component from the card itself, or reset those styles first.`);
  }
}

function createFromNode(state: ProjectState, op: Op<'component.createFromNode'>): OpResult {
  const tree = editableTree(state, op.owner);
  const root = getNode(tree, op.nodeId);
  const info = findParent(tree, op.nodeId) ?? fail('Node is not attached.');
  if (root.kind === 'slot' || root.kind === 'repeat') fail('Select an element rather than a slot or repeat to create a component.');
  refuseItemStylesInto(state, tree, subtreeIds(tree, op.nodeId), 'every placement of a component shares its items.');
  if (op.owner.kind !== 'component') refuseCodeRootStylesInto(state, tree, subtreeIds(tree, op.nodeId));
  refuseGroupStylesOut(state, tree, op.nodeId);
  // UI state belongs to the design that declares it; the new component would read or change state it does not have.
  if (usesState(subtreeIds(tree, op.nodeId).flatMap((id) => (tree.nodes[id] ? [tree.nodes[id]] : []))))
    fail('Part of this content reads or changes the UI state of the component around it, which a component of its own would not have. Remove those conditions and button actions first.');
  const ownerDef = op.owner.kind === 'component' ? state.components[op.owner.id] : undefined;
  const defTree: NodeTree = { rootIds: [], nodes: {} };
  const properties: Record<string, PropSchema> = {};
  const props: Record<string, unknown> = {};
  const slots: NonNullable<ComponentDefinition['slots']> = {};
  const instSlots: NonNullable<InstanceNode['slots']> = {};
  const used = new Set<string>();
  const propName = (base: string) => {
    let n = base;
    let i = 2;
    while (used.has(n)) n = `${base}${i++}`;
    used.add(n);
    return n;
  };
  const parts: ComponentDefinition['parts'] = {};
  const rootCopy = copySubtree(tree, defTree, op.nodeId, state);
  defTree.rootIds = [rootCopy];
  // An entry's fields are a layout's alone: a component has no entry to read them from.
  if (Object.values(defTree.nodes).some((n) => bindingSlots(n).some((sl) => isEntryBinding(conditionRef(sl.value) ?? sl.value))))
    fail('This shows fields of the entry, which a component cannot read. Unbind them first, or keep it in the layout.');
  const rootNode = defTree.nodes[rootCopy];
  // A component can be placed many times, so its root cannot hold a page-unique anchor: the placement keeps it.
  const anchor = rootNode.anchor;
  delete rootNode.anchor;
  // So does a language's own header or footer: the placement shows on that language's pages (shared/shell-languages.ts).
  const language = shellLanguage(rootNode);
  delete rootNode.language;
  // The root's entrance stays with the placement too, so the section enters as before and the next one chooses its own.
  const appear = rootNode.kind === 'element' || rootNode.kind === 'instance' ? rootNode.appear : undefined;
  // Its lift direction and wait go with it, so the placement shows the entrance the element had.
  const appearFrom = rootNode.kind === 'element' || rootNode.kind === 'instance' ? rootNode.appearFrom : undefined;
  const appearDelay = rootNode.kind === 'element' || rootNode.kind === 'instance' ? rootNode.appearDelay : undefined;
  if (rootNode.kind === 'element' || rootNode.kind === 'instance') {
    delete rootNode.appear;
    delete rootNode.appearFrom;
    delete rootNode.appearDelay;
  }
  // A section made into a component (with the content in its slots) is still called what it was, and its placements
  // offer the styles the section's own root offers.
  const named = root.name ?? (root.kind === 'instance' ? displayName(state, root) : undefined);
  parts.root = { nodeId: rootCopy, label: named ?? 'Root', ...(rootNode.kind === 'instance' ? rootControls(state, rootNode) : withControls(rootNode)) };

  if (ownerDef) {
    // Inside a definition the selection may already show the owner's properties, list item fields and slots.
    // They become properties and slots of the new component, passed straight through by the new instance.
    const outerList = enclosingList(ownerDef, op.nodeId);
    const hoisted = new Map<string, string>();
    const hoist = (b: Binding): Binding => {
      if ('$entry' in b) fail('A component cannot show an entry field: only a collection layout can.');
      const isProp = '$prop' in b;
      const key = isProp ? `p:${b.$prop}` : `i:${b.$item}`;
      let name = hoisted.get(key);
      if (!name) {
        const src = isProp ? b.$prop : b.$item;
        const schema = isProp ? own(ownerDef.properties, b.$prop) : outerList ? own(outerList.fields, b.$item) : undefined;
        if (!schema) fail(`The selection uses "${src}", which "${ownerDef.name}" does not define.`);
        name = propName(src);
        properties[name] = clone(schema);
        // An object field moves with its whole object, which the new component reads the same field of.
        props[name] = isProp ? { $prop: b.$prop } : clone(b);
        hoisted.set(key, name);
      }
      return isProp ? withProp(b, name) : { $prop: name };
    };
    const walk = (id: string, innerRepeat: boolean) => {
      const n = defTree.nodes[id];
      if (!n) return;
      // List item fields inside a repeat that is part of the selection still belong to that repeat.
      const fix = <T,>(v: T): T => (isBinding(v) && !('$item' in v && innerRepeat) ? (hoist(v) as T) : v);
      // A compared condition keeps its comparison; only the value it reads moves to the new property.
      for (const slot of bindingSlots(n)) {
        if (isComparison(slot.value)) slot.set({ ...slot.value, ref: fix(slot.value.ref) });
        else if (isBinding(slot.value)) slot.set(fix(slot.value));
      }
      // A style that follows one of the owner's properties follows the new component's copy of it, passed straight through.
      if (hasStylePropRef(n.styles))
        for (const rules of Object.values(n.styles!)) for (const [k, v] of Object.entries(rules ?? {})) if (isStylePropRef(v)) rules[k] = hoist(v) as StyleValue;
      if (n.kind === 'slot') {
        const decl = own(ownerDef.slots ?? {}, n.slot);
        if (decl && !slots[n.slot]) {
          slots[n.slot] = clone(decl);
          const through: GraphNode = { id: newId('n'), kind: 'slot', slot: n.slot };
          tree.nodes[through.id] = through;
          instSlots[n.slot] = [through.id];
        }
      }
      for (const cl of childLists(n)) cl.ids.forEach((c) => walk(c, innerRepeat || n.kind === 'repeat'));
    };
    walk(rootCopy, false);
  }

  for (const n of Object.values(defTree.nodes)) {
    // A component made from one element (a heading, an image) is that element: the root part already names it, and an
    // element is only ever one part. Its content still becomes a property.
    const part = (name: string) => {
      if (n.id !== rootCopy) parts[name] = { nodeId: n.id, label: titleCase(name), ...withControls(n) };
    };
    if (n.kind === 'text' && !isBinding(n.text)) {
      const isHeading = typeof n.tag === 'string' ? /^h\d$/.test(n.tag) : true;
      const name = propName(n.rich ? 'body' : isHeading ? 'heading' : 'text');
      properties[name] = n.rich
        ? { type: 'richtext', label: titleCase(name), default: clone(n.text as RichText) }
        : { type: 'string', label: titleCase(name), default: String(n.text), multiline: !isHeading };
      n.text = { $prop: name };
      part(name);
    } else if (n.kind === 'image' && !isBinding(n.image)) {
      const name = propName('image');
      properties[name] = { type: 'image', label: titleCase(name), default: clone(n.image) };
      n.image = { $prop: name };
      part(name);
    } else if (n.kind === 'link' && (!isBinding(n.label) || !isBinding(n.link))) {
      const name = propName('button');
      if (!isBinding(n.label)) {
        const key = propName(`${name}Label`);
        properties[key] = { type: 'string', label: `${titleCase(name)} label`, default: String(n.label) };
        n.label = { $prop: key };
      }
      if (!isBinding(n.link)) {
        const key = propName(`${name}Link`);
        properties[key] = { type: 'link', label: `${titleCase(name)} link`, default: clone(n.link) };
        n.link = { $prop: key };
      }
      part(name);
    } else if (n.kind === 'icon' && !isBinding(n.icon)) {
      const name = propName('icon');
      properties[name] = { type: 'icon', label: titleCase(name), default: String(n.icon) };
      n.icon = { $prop: name };
      part(name);
    }
  }
  const def: ComponentDefinition = {
    schemaVersion: SCHEMA_VERSION,
    id: projectDefId(op.name),
    componentId: `project.${slugify(op.name) || 'component'}`,
    contractVersion: 1,
    kind: 'managed',
    owner: 'project',
    name: op.name.trim(),
    description: `Project component created from ${named ?? 'a selection'}.`,
    category: 'custom',
    tags: ['custom', 'project'],
    icon: 'component',
    properties,
    parts,
    tree: defTree,
    provenance: { createdBy: 'user' },
    license: 'Project',
    // Inserted again where the source sat: one of a page's sections, or an element inside a layout (a card in a grid).
    insertAs: op.owner.kind !== 'component' && info.parentId === null ? 'section' : 'element'
  };
  if (Object.keys(slots).length) def.slots = slots;
  const deps = directDependencies(def);
  if (deps.length) def.dependencies = deps;
  state.components[def.id] = def;
  // Replace the subtree with an instance. The content the selection held is the new component's defaults, which the
  // placement follows as every new one does (#2831); only what passes through from an enclosing design is its own.
  const inst: InstanceNode = { id: newId('n'), kind: 'instance', definitionId: def.id, props };
  if (anchor) inst.anchor = anchor;
  if (language) inst.language = language;
  if (appear) inst.appear = appear;
  if (appearFrom) inst.appearFrom = appearFrom;
  if (appearDelay !== undefined) inst.appearDelay = appearDelay;
  if (Object.keys(instSlots).length) inst.slots = instSlots;
  const removed = new Set(subtreeIds(tree, op.nodeId));
  if (ownerDef) {
    // The owner's parts and variant rules on the selection's root now target the new instance; those deeper
    // inside move into the new component, so placements must not still be styling them.
    for (const [pid, p] of Object.entries(ownerDef.parts)) {
      if (p.nodeId === op.nodeId) p.nodeId = inst.id;
      else if (removed.has(p.nodeId)) {
        const styled = instancesOf(state, ownerDef.id).filter((u) => u.node.overrides?.[pid] || u.node.itemOverrides?.[pid]);
        if (styled.length) fail(`"${p.label}" has its own styles in ${styled.length} placement${styled.length === 1 ? '' : 's'}. Reset them first, or create the component from a different element.`);
        delete ownerDef.parts[pid];
      }
    }
    for (const { option: v } of variantOptions(ownerDef)) {
      if (!v.styles) continue;
      // Variant rules inside the selection would need the new component to know the owner's variant.
      const inner = Object.keys(v.styles).filter((nid) => nid !== op.nodeId && removed.has(nid));
      if (inner.length) fail(`The "${v.label}" variant styles elements inside the selection. Remove those variant styles first, or create the component from a different element.`);
      // The new placement takes the option's rules, and a placement cannot follow a property in its styles.
      if (hasStylePropRef(v.styles[op.nodeId])) fail(`The "${v.label}" variant makes the selection's styles follow a component property, which the placement that takes its place cannot. Give those styles values of their own first, or create the component from a different element.`);
      if (v.styles[op.nodeId]) v.styles[inst.id] = v.styles[op.nodeId];
      delete v.styles[op.nodeId];
    }
  }
  // In a slot, the new component takes the selection's place: the slot must take a component of its category. What
  // the slot shows is measured while the selection is still there, so taking its place adds nothing.
  const landed = slotLanding(state, op.owner, tree, info.parentId, info.list);
  for (const id of removed) delete tree.nodes[id];
  tree.nodes[inst.id] = inst;
  info.list.splice(info.index, 1, inst.id);
  landed([inst.id]);
  return { definitionId: def.id, nodeId: inst.id };
}

/** The style controls a part offers: only those that do something on its kind of node. */
function withControls(node: GraphNode): { styleControls?: string[] } {
  const controls = styleSetFor(node);
  return controls ? { styleControls: controls } : {};
}

/**
 * A component placed at the root of a new one: the root offers what that component's own root offers, but Parallax,
 * which the code that frames the picture is told of by its own placement only (the generator's codeFrameKind): the new
 * component's placements pass nothing on to it.
 */
function rootControls(state: ProjectState, node: InstanceNode): { styleControls?: string[] } {
  // A design's root keeps it: its own element is framed by its own rules, which every placement's class reaches.
  const def = own(state.components, node.definitionId);
  const listed = def ? partStyleControls(def, 'root') : undefined;
  const controls = def?.kind === 'code' ? listed?.filter((c) => c !== 'parallax') : listed;
  // Kept as listed, an empty list included: it offers only Hidden on a placement, never every property.
  return controls ? { styleControls: [...controls] } : {};
}

/**
 * Inside a component's design, a code component's root takes styles only through the class it places (its inner parts
 * take theirs through the part classes): root styles that would no longer apply are refused rather than quietly lost.
 * Code may place its class in ways not read here (from its props object, or passed on with the rest of them), so it is
 * refused only when it plainly does not.
 */
function mayPlaceClass(def: ComponentDefinition): boolean {
  if (codePlacesClass(def)) return true;
  const src = (def.source ?? '').replace(/<style\b[\s\S]*?<\/style>/g, '');
  if (/\.\s*class\b|\[\s*['"`]class['"`]\s*\]|\$\$(rest)?props\b/.test(src)) return true;
  // Passed on with the rest of its props (`let { …, ...rest } = $props()`, then `{...rest}` on an element).
  const rest = src.match(/\.\.\.\s*([A-Za-z_$][\w$]*)\s*\}\s*=\s*\$props\(\)/)?.[1];
  return !!rest && new RegExp(`\\{\\s*\\.\\.\\.\\s*${rest.replace(/\$/g, '\\$')}\\s*\\}`).test(src);
}

function refuseCodeRootStylesInto(state: ProjectState, tree: NodeTree, ids: string[]) {
  for (const id of ids) {
    const n = tree.nodes[id];
    const root = n?.kind === 'instance' ? n.overrides?.root : undefined;
    if (!root || !Object.values(root).some((scope) => !!scope && Object.keys(scope).length > 0)) continue;
    const def = own(state.components, (n as InstanceNode).definitionId);
    if (def?.kind === 'code' && !mayPlaceClass(def)) fail(`"${n!.name ?? def.name}" has its own styles on its root, which this code component takes only on a page. Reset them first, or create the component from a different element.`);
  }
}

function titleCase(s: string): string {
  return s.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()).replace(/(\d+)$/, ' $1');
}

function convertToCode(state: ProjectState, op: Op<'component.convertToCode'>): OpResult {
  const { node, def } = instanceTarget(state, op.owner, op.nodeId);
  if (def.kind !== 'managed' || !def.tree) fail(`"${def.name}" is already a code component.`);
  refuseItemStylesInto(state, getTree(state, op.owner), [op.nodeId], 'a code component styles its items together.');
  // The code would show only the state's starting values, and its buttons would no longer change them.
  if (Object.keys(def.state ?? {}).length) fail(`"${def.name}" has UI state its buttons change, which a code copy would not keep. Remove its UI state first.`);
  // Code holds what it shows for good: a collection's entries would stay as they are now, however they change.
  if (showsCollection(state, def, node)) fail(`"${def.name}" shows a collection's entries, which a code copy would hold as they are now, never changing with the collection. Show its own items instead first.`);
  // Content placed in such a slot could no longer be checked for links inside the card's own link.
  const carded = slotsInsideCards(state, def);
  if (carded.length) fail(`"${def.name}" places its ${carded.map((s) => `“${def.slots?.[s]?.label ?? s}”`).join(', ')} content inside a card that links somewhere, which a code component cannot keep free of other links. Remove the card's link first.`);
  // Source holds a picture's address for good: the library could no longer count, replace or keep that use.
  if (designHasMedia(def)) fail(`"${def.name}" shows a background image from the library, which a code copy would hold only as a file address the library no longer tracks. Remove the background image from its design first.`);
  // So would an SVG its design shows as an icon (#2112); one a property gives stays a property the library counts.
  let svgIcon: string | undefined;
  for (const n of Object.values(def.tree.nodes)) iconTokenPlaces(n, (id) => (svgIcon ??= id), state);
  if (svgIcon !== undefined) fail(`"${def.name}" shows ${own(state.assets.assets, svgIcon) ? `"${state.assets.assets[svgIcon].name}"` : 'an SVG'} from Assets as an icon in its design, which a code copy would hold only as text the library no longer tracks. Give it an icon property for that icon first, or choose a bundled icon.`);
  const name = op.name?.trim() || `${def.name} (code)`;
  const newId = projectDefId(name, 'code');
  const sourcePath = `${CUSTOM_DIR}/${pascal(name)}-${newId.slice(-5).replace(/[^A-Za-z0-9]/g, '')}.svelte`;
  // One working copy is both generated and stored, so the source shows exactly the properties the copy declares.
  const work: ComponentDefinition = { ...clone(def), id: newId, kind: 'code', sourcePath };
  // An empty state map (all it can be here) means nothing to a code component, which keeps its own state.
  delete work.state;
  // A code component takes `class` for its root's classes, so a property of that name (older documents may have
  // one) moves to a name of its own first, with the placement's value and every binding to it.
  moveCodeReservedProps(work, node);
  promotePageLinks(state, work);
  // With every property the copy will have, each bound where its markup shows it.
  markPublishedTables(state, work);
  // The source renders rich text through the RichText helper, which takes blocks.
  for (const schema of Object.values(work.properties)) {
    if (schema.type === 'richtext') schema.codeForm = 'blocks';
    if (schema.type === 'list' || schema.type === 'object') for (const f of Object.values(schema.fields)) if (f.type === 'richtext') f.codeForm = 'blocks';
  }
  // Generate as if the file already lives at its final path under its own ID, so relative imports resolve and
  // the markup and its <style> block use the new component's class names: the code no longer depends on the
  // original definition's stylesheet. Every placement passes every property, so the source's own fallbacks are
  // only for other callers, and keep no page's address of today.
  // A list's field defaults included, since its items fill in from them.
  const forSource = { ...clone(work), properties: Object.fromEntries(Object.entries(work.properties).map(([k, schema]) => [k, sourceFallback(schema)])) } as ComponentDefinition;
  // The copy takes no entrance from its placement: the placement's own is written into its source.
  const appear = node.appear === 'none' || isAppearPreset(node.appear) ? node.appear : undefined;
  const from = isAppearFrom(node.appearFrom) ? node.appearFrom : undefined;
  const delay = isAppearDelay(node.appearDelay) ? node.appearDelay : undefined;
  const source = generateStandaloneComponent(state, forSource, { appear, from, delay }).replace(
    /^<!-- Generated by[^\n]*\n/,
    `<!-- Code component converted from "${def.name}". Edit freely; declared properties stay editable in SiteOrigin Builder. -->\n`
  );
  const deps = [...new Set([...(def.dependencies ?? []), ...directDependencies(def)])].sort();
  const copy: ComponentDefinition = {
    ...work,
    id: newId,
    componentId: `project.${slugify(name)}`,
    kind: 'code',
    owner: 'project',
    name,
    category: 'custom',
    tree: undefined,
    source,
    provenance: { ...copiedProvenance(def), forkedFrom: def.id, createdBy: 'user' }
  };
  copy.sourcePath = sourcePath;
  // Parts keep their node IDs: the converted source keeps each part's class and so_o hook, so existing
  // placement overrides still reach the same elements.
  // Variant styles now live in the source; the variant names remain the component's contract.
  // The source takes each axis as a design's file does, which its manifest now declares.
  if (copy.variantAxes) copy.variantAxes = Object.fromEntries(Object.entries(copy.variantAxes).map(([axis, a]) => [axis, { ...a, prop: variantProp(axis), options: Object.fromEntries(Object.entries(a.options).map(([k, v]) => [k, { label: v.label }])) }]));
  if (deps.length) copy.dependencies = deps;
  else delete copy.dependencies;
  state.components[copy.id] = copy;
  node.definitionId = copy.id;
  delete node.appear;
  delete node.appearFrom;
  delete node.appearDelay;
  return { definitionId: copy.id, sourcePath: copy.sourcePath };
}

/**
 * The table properties a design shows in full (designPublishesTable), marked on its code copy (still holding the
 * design's tree), whose markup now draws those tables itself (TableProp.published).
 */
function markPublishedTables(state: ProjectState, copy: ComponentDefinition): void {
  for (const [k, schema] of Object.entries(copy.properties)) if (schema.type === 'table' && designPublishesTable(state, copy, k)) schema.published = true;
}

/**
 * A design's generated file, edited outside the app, made a project code component (#737), on `state` in place:
 * `source` (the edited file, relocated to the custom folder) is its code, and every placement of the design places it
 * instead, keeping its values and overrides. It declares what the design declares (properties, slots, parts, variant
 * names), and is called as the design's file is (`generatedFrom`). The design stays: the shared stylesheet's rules for
 * it are the ones the file's classes name, and as a dependency it stays while the code needs it. Uses inside a theme's
 * own designs stay on the design, as for Edit everywhere: those are the theme's.
 */
export function convertEditedDesign(state: ProjectState, definitionId: string, source: string): { definitionId: string; sourcePath: string } {
  const def = own(state.components, definitionId);
  if (!def || def.kind !== 'managed' || !def.tree) return fail('That file is not a component design SiteOrigin Builder makes.');
  const name = `${def.name} (code)`;
  let id = projectDefId(name, 'code');
  // Compared case-folded: on a case-insensitive disk two such names are one file.
  const paths = new Set(Object.values(state.components).flatMap((d) => (d.sourcePath ? [d.sourcePath.toLowerCase()] : [])));
  const pathOf = (i: string) => `${CUSTOM_DIR}/${pascal(name)}-${i.slice(-5).replace(/[^A-Za-z0-9]/g, '')}.svelte`;
  // A random suffix can repeat one already in use: never put the new code in place of existing code.
  while (Object.hasOwn(state.components, id) || paths.has(pathOf(id).toLowerCase())) id = projectDefId(name, 'code');
  const copy: ComponentDefinition = {
    ...clone(def),
    id,
    // The design's contract: a slot that takes the design by it takes the code too, as for Edit everywhere's copy.
    componentId: def.componentId,
    kind: 'code',
    owner: 'project',
    name,
    source,
    sourcePath: pathOf(id),
    generatedFrom: def.id,
    dependencies: [...new Set([def.id, ...(def.dependencies ?? []), ...directDependencies(def)])].sort(),
    provenance: { ...copiedProvenance(def), forkedFrom: def.id, createdBy: 'user' }
  };
  markPublishedTables(state, copy);
  // The design's markup and UI state live on in the file itself.
  delete copy.tree;
  delete copy.state;
  // The file renders rich text through the RichText helper, which takes blocks, as every design's file does.
  for (const schema of Object.values(copy.properties)) {
    if (schema.type === 'richtext') schema.codeForm = 'blocks';
    if (schema.type === 'list' || schema.type === 'object') for (const f of Object.values(schema.fields)) if (f.type === 'richtext') f.codeForm = 'blocks';
  }
  // Variant styles are the design's, in the shared stylesheet; the variant names (and what else an option says of
  // itself) remain the component's contract, and the file takes each axis through the prop the design's file does.
  if (copy.variantAxes)
    copy.variantAxes = Object.fromEntries(
      Object.entries(copy.variantAxes).map(([axis, a]) => [
        axis,
        {
          ...a,
          prop: variantProp(axis),
          options: Object.fromEntries(
            Object.entries(a.options).map(([k, v]) => {
              const { styles: _styles, ...rest } = v;
              return [k, rest];
            })
          )
        }
      ])
    );
  state.components[id] = copy;
  for (const { node, owner } of instancesOf(state, def.id)) {
    if (owner.kind === 'component' && state.components[owner.id]?.owner !== 'project') continue;
    node.definitionId = id;
  }
  return { definitionId: id, sourcePath: copy.sourcePath! };
}

/** A link whose address the site works out as it is generated, so it follows a page or collection that moves. */
const sitesLink = (l: LinkValue | undefined) => l?.type === 'page' || l?.type === 'collection' || l?.type === 'entry';

const holdsPageLink = (v: unknown): boolean => {
  if (Array.isArray(v)) return v.some(holdsPageLink);
  if (!v || typeof v !== 'object' || isBinding(v)) return false;
  return sitesLink(v as LinkValue) || Object.values(v).some(holdsPageLink);
};

/** A value with each page link in it replaced by no link, read as its schema stores it: words stay, no address. */
function withoutPageLinks(schema: PropSchema, v: unknown): unknown {
  if (!v || typeof v !== 'object' || isBinding(v)) return v;
  switch (schema.type) {
    case 'link':
      return sitesLink(v as LinkValue) ? { type: 'none', target: '' } : v;
    case 'richtext':
      // Older strings and malformed blocks hold no links and pass through as they are.
      return Array.isArray(v)
        ? v.map((b) => {
            if (!b || typeof b !== 'object') return b;
            const run = (it: unknown) => (Array.isArray(it) ? it.map(unlinked) : it);
            if (Array.isArray(b.items)) return { ...b, items: b.items.map(run) };
            // A table's cells, each a run of its own.
            if (Array.isArray(b.rows)) return { ...b, rows: b.rows.map((r: unknown) => (Array.isArray(r) ? r.map(run) : r)) };
            return Array.isArray(b.spans) ? { ...b, spans: b.spans.map(unlinked) } : b;
          })
        : v;
    case 'list':
      return Array.isArray(v)
        ? v.map((it) => (it && typeof it === 'object' ? { ...it, ...Object.fromEntries(Object.entries(schema.fields).filter(([f]) => Object.hasOwn(it, f)).map(([f, fs]) => [f, withoutPageLinks(fs, (it as Record<string, unknown>)[f])])) } : it))
        : v;
    case 'object':
      return Array.isArray(v) ? v : { ...v, ...Object.fromEntries(Object.entries(schema.fields).filter(([f]) => Object.hasOwn(v, f)).map(([f, fs]) => [f, withoutPageLinks(fs, (v as Record<string, unknown>)[f])])) };
    default:
      return v;
  }
}
const unlinked = (s: RichSpan): RichSpan => (s && typeof s === 'object' && sitesLink(s.link) ? { ...s, link: { type: 'none', target: '' } } : s);

/** A property as the converted source's own fallback holds it: its default, and a list's field defaults, unlinked from pages. */
function sourceFallback(schema: PropSchema): PropSchema {
  const out = { ...schema, default: withoutPageLinks(schema, schema.default) } as PropSchema;
  if (out.type === 'list' || out.type === 'object') out.fields = Object.fromEntries(Object.entries(out.fields).map(([f, fs]) => [f, { ...fs, default: withoutPageLinks(fs, fs.default) } as typeof fs]));
  return out;
}

/**
 * Before a design becomes source: each literal value in its tree that holds a page link (rich text, a link, or a
 * nested component's property, given or left at its default) becomes a property of its own, with that value as its
 * default. Source keeps only the address a page had when it was written, while a default is a link the project
 * counts, moves with its page and checks, and every placement is given it as the page is now.
 */
function promotePageLinks(state: ProjectState, def: ComponentDefinition) {
  const used = new Set(Object.keys(def.properties));
  // Names the generated code reads for itself (a variant axis, the class); every numbered form of one is too.
  const internal = (n: string) => isProtoKey(n) || /^(variant(_.*)?|class|children|__so|so_.*)$/.test(n);
  const valid = (n: string) => {
    try {
      checkPropName(n);
      return !internal(n);
    } catch {
      return false;
    }
  };
  /** A name the copy's property schema accepts: camelCase, not reserved, with room for a number. */
  const propName = (base: string) => {
    const words = base.split(/[^a-zA-Z0-9]+/).filter(Boolean);
    const camel = words.map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w)).join('').replace(/^[^a-zA-Z]+/, '').replace(/^./, (c) => c.toLowerCase()).slice(0, 30);
    const root = camel && valid(camel) && !/^item$/.test(camel) ? camel : `${(camel || 'page').slice(0, 26)}Link`;
    // A name whose label property exists would look as if that label decided whether the link shows.
    for (let i = 1; i < 1000; i++) {
      const n = i === 1 ? root : `${root}${i}`;
      if (!used.has(n) && valid(n) && !used.has(labelKeyFor(n))) {
        used.add(n);
        return n;
      }
    }
    return fail(`"${def.name}" has no free name left for a property that keeps a page link.`);
  };
  const promote = (schema: PropSchema, base: string, value: unknown) => {
    if (used.size >= 60) fail(`"${def.name}" has too many properties to keep its page links as properties of a code copy. Remove a property first.`);
    const name = propName(base);
    def.properties[name] = { ...clone(schema), label: schema.label || titleCase(name), default: clone(value) } as PropSchema;
    return { $prop: name };
  };
  for (const n of Object.values(def.tree?.nodes ?? {})) {
    const nested = n.kind === 'instance' ? state.components[n.definitionId] : undefined;
    const code = nested?.kind === 'code';
    for (const slot of bindingSlots(n)) {
      if (isBindingRef(slot.value) || isComparison(slot.value)) continue;
      // An element that does nothing on click renders no link (see isCardLink), so its destination stays out of the
      // properties, where the site's link checks would count it.
      if (slot.field === 'link' && n.kind === 'element' && n.action === 'none') continue;
      if (slot.field === 'text' && n.kind === 'text' && n.rich) {
        if (holdsPageLink(slot.value)) slot.set(promote({ type: 'richtext', label: '', default: [] }, 'body', slot.value));
      } else if (slot.field === 'link') {
        if (holdsPageLink(slot.value)) slot.set(promote({ type: 'link', label: '', default: { type: 'none', target: '' } }, 'link', slot.value));
      } else if (slot.field === 'prop' && nested && Object.hasOwn(nested.properties, slot.prop!)) {
        const schema = nested.properties[slot.prop!];
        // The value moves as it is: the copied schema keeps the field defaults its items are filled from.
        if (showsPageLink(schema, slot.value, code)) slot.set(promote(schema, slot.prop!, slot.value));
      }
    }
    if (n.kind === 'instance' && nested)
      for (const [k, schema] of Object.entries(nested.properties)) {
        // A list worked out from a collection's entries takes no value, so its fields' defaults would be written into the code.
        // Fields every row supplies itself (a story's own page link) never show their default.
        if (schema.type === 'list' && schema.feed && Object.entries(schema.fields).some(([f, fs]) => !Object.hasOwn(feedRowFields(schema.feed), f) && showsPageLink(fs, fs.default, code)))
          fail(`"${def.name}" shows “${schema.label}”, a list that fills itself from a collection's entries, with a page link in a field's default. A code copy would keep that page's address of today: remove the link first.`);
        if (!Object.hasOwn(n.props, k) && showsPageLink(schema, schema.default, code)) n.props[k] = promote(schema, k, schema.default);
      }
  }
}

/**
 * Whether a nested component's property value shows a link to a page, read as its schema stores it: a link, rich
 * text (unless the nested component is code that takes it as paragraph strings, which keep no links), and list items,
 * whose missing fields show the field's default.
 */
function showsPageLink(schema: PropSchema, v: unknown, code: boolean): boolean {
  if (!v || typeof v !== 'object' || isBinding(v)) return false;
  switch (schema.type) {
    case 'link':
      return sitesLink(v as LinkValue);
    case 'richtext':
      return (!code || codeTakesBlocks(schema)) && holdsPageLink(v);
    case 'list':
      return Array.isArray(v) && v.some((it) => !!it && typeof it === 'object' && Object.entries(schema.fields).some(([f, fs]) => showsPageLink(fs, Object.hasOwn(it, f) ? (it as Record<string, unknown>)[f] : fs.default, code)));
    case 'string':
    case 'number':
    case 'boolean':
    case 'enum':
    case 'icon':
    case 'image':
      return false;
    default:
      return holdsPageLink(v);
  }
}

/**
 * Names a converted code component cannot keep: a placement passes `class` as its root's classes, and a code
 * component's manifest refuses it as a property or list field name.
 */
const CODE_RESERVED_PROPS = ['class'];

/**
 * Renames what a definition converted to code cannot keep (CODE_RESERVED_PROPS): its properties of those names, and
 * its lists' fields of those names, each to a free name of its own (`classValue`, `classValue2`…, also clear of keys
 * saved values still hold). Its schema, list defaults, examples and design follow, and so do the values `placed` (the
 * placement being converted) gives it, so nothing it shows changes. A list whose rows are handed in from the design
 * around it, or handed whole to a component inside it, keeps its fields: its rows carry their keys.
 */
function moveCodeReservedProps(def: ComponentDefinition, placed: InstanceNode) {
  const free = (taken: Set<string>, from: string) => {
    let to = `${from}Value`;
    for (let i = 2; taken.has(to); i++) to = `${from}Value${i}`;
    taken.add(to);
    return to;
  };
  const keyed = <T>(o: Record<string, T>, rename: (k: string) => string) => Object.fromEntries(Object.entries(o).map(([k, v]) => [rename(k), v]));
  const examples = def.examples ?? [];
  const takenProps = new Set([...Object.keys(def.properties), ...Object.keys(placed.props), ...examples.flatMap((e) => Object.keys(e.props))]);
  const props = new Map<string, string>();
  for (const from of CODE_RESERVED_PROPS) if (Object.hasOwn(def.properties, from)) props.set(from, free(takenProps, from));
  const prop = (k: string) => props.get(k) ?? k;
  // Each list's moved fields, by the list's new name. A list whose rows come with their keys from outside (handed in
  // by the design around the placement) or go out with them (handed whole to a component inside the design, which
  // reads those keys) keeps its fields' names.
  const handedOn = new Set(Object.values(def.tree?.nodes ?? {}).flatMap((n) => (n.kind === 'instance' ? Object.values(n.props).flatMap((v) => (isBinding(v) && '$prop' in v ? [v.$prop] : [])) : [])));
  const fields = new Map<string, Map<string, string>>();
  for (const [name, schema] of Object.entries(def.properties)) {
    if (schema.type !== 'list' || isBinding(placed.props[name]) || handedOn.has(name)) continue;
    const saved = [schema.default, placed.props[name], ...examples.map((e) => e.props[name])].flatMap((v) => (Array.isArray(v) ? v : []));
    const taken = new Set([...Object.keys(schema.fields), ...saved.flatMap((it) => (it && typeof it === 'object' ? Object.keys(it) : []))]);
    const moved = new Map<string, string>();
    for (const from of CODE_RESERVED_PROPS) if (Object.hasOwn(schema.fields, from)) moved.set(from, free(taken, from));
    if (moved.size) fields.set(prop(name), moved);
  }
  if (!props.size && !fields.size) return;
  const items = (list: string, v: unknown) => {
    const moved = fields.get(list);
    return moved && Array.isArray(v) ? v.map((it) => (it && typeof it === 'object' && !isBinding(it) ? keyed(it as Record<string, unknown>, (k) => moved.get(k) ?? k) : it)) : v;
  };
  def.properties = Object.fromEntries(
    Object.entries(def.properties).map(([k, schema]): [string, PropSchema] => {
      const name = prop(k);
      const moved = fields.get(name);
      if (schema.type !== 'list' || !moved) return [name, schema];
      const f = (x: string) => moved.get(x) ?? x;
      const teaser = schema.pageTeaser ? (Object.fromEntries(Object.entries(schema.pageTeaser).map(([t, v]) => [t, typeof v === 'string' ? f(v) : v])) as typeof schema.pageTeaser) : undefined;
      return [name, { ...schema, fields: keyed(schema.fields, f), default: items(name, schema.default) as ListItem[], ...(schema.titleField ? { titleField: f(schema.titleField) } : {}), ...(teaser ? { pageTeaser: teaser } : {}) }];
    })
  );
  const values = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [prop(k), items(prop(k), v)]));
  for (const ex of examples) ex.props = values(ex.props);
  placed.props = values(placed.props);
  if (!def.tree) return;
  // Bindings sit anywhere in a node (text, conditions and their comparisons, a nested component's values and
  // variants): a property anywhere, and an item field in what a repeat over that list shows.
  const rebind = (v: unknown, list?: string): unknown => {
    if (Array.isArray(v)) return v.map((x) => rebind(x, list));
    if (!v || typeof v !== 'object') return v;
    if (isBinding(v)) {
      if ('$prop' in v && typeof v.$prop === 'string') return { ...v, $prop: prop(v.$prop) };
      if ('$item' in v && typeof v.$item === 'string' && list) return { ...v, $item: fields.get(list)?.get(v.$item) ?? v.$item };
      return v;
    }
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, rebind(x, list)]));
  };
  const tree = def.tree;
  const seen = new Set<string>();
  const walk = (id: string, list?: string) => {
    const n = tree.nodes[id];
    if (!n || seen.has(id)) return;
    seen.add(id);
    const next = (tree.nodes[id] = rebind(n, list) as GraphNode);
    const inner = n.kind === 'repeat' && isBinding(n.list) && '$prop' in n.list ? prop(n.list.$prop) : list;
    // A category filter names its item field plainly, not as a binding: it moves with the field.
    const to = next.kind === 'repeat' && next.filter && inner ? fields.get(inner)?.get(next.filter.field) : undefined;
    if (to && next.kind === 'repeat' && next.filter) next.filter = { ...next.filter, field: to };
    for (const cl of childLists(n)) for (const c of cl.ids) walk(c, inner);
  };
  tree.rootIds.forEach((r) => walk(r));
  // A node not attached to the tree still follows the renamed properties.
  for (const [id, n] of Object.entries(tree.nodes)) if (!seen.has(id)) tree.nodes[id] = rebind(n) as GraphNode;
  // So does an option's rule that follows one (see isStylePropRef): it is kept with the option, not the node.
  for (const a of Object.values(def.variantAxes ?? {})) for (const o of Object.values(a?.options ?? {})) if (o?.styles) o.styles = rebind(o.styles) as typeof o.styles;
}

function createCode(state: ProjectState, op: Op<'component.createCode'>, ctx: ApplyContext): OpResult {
  const properties = normalizeProperties(op.properties, state);
  // Source safety (imports, module scripts, raw HTML) is checked from the syntax tree when the session saves it.
  const id = projectDefId(op.name, 'code');
  const def: ComponentDefinition = {
    schemaVersion: SCHEMA_VERSION,
    id,
    componentId: `project.${slugify(op.name)}`,
    contractVersion: 1,
    kind: 'code',
    owner: 'project',
    name: op.name.trim(),
    description: op.description ?? 'Custom code component.',
    category: 'custom',
    tags: ['custom', 'code'],
    icon: 'code',
    properties,
    parts: { root: { nodeId: 'root', label: 'Root' } },
    source: op.source,
    sourcePath: `${CUSTOM_DIR}/${pascal(op.name)}-${id.slice(-5).replace(/[^A-Za-z0-9]/g, '')}.svelte`,
    provenance: { createdBy: 'user' },
    license: 'Project'
  };
  const names = ctx.codeNames?.(op.source);
  if (names) declareCodeNames(def, names);
  state.components[id] = def;
  return { definitionId: id, sourcePath: def.sourcePath, hash: sourceHash(op.source) };
}

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isItem = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Whether the generator shows a schema's default for what a placement (or a list item) stores: nothing, null, or a
 * value of the wrong kind where `resolveValue` falls back (a boolean that is not one, a list that is not an array).
 */
function showsDefault(schema: PropSchema, has: boolean, v: unknown): boolean {
  if (!has || v == null) return true;
  if (schema.type === 'boolean') return typeof v !== 'boolean';
  if (schema.type === 'list') return !Array.isArray(v);
  return false;
}

/**
 * The values a placement shows from `was` without setting them, wherever `next` would show something else: properties
 * it leaves unset, list item fields left empty, and variant axes it has not chosen on. Each is written as `was`
 * stores it (never resolved). An item field that follows its linked page is left alone unless it is missing, where
 * the old default decides whether it follows. A value `next` cannot hold is a conflict, named for the placement.
 */
function inheritedValues(state: ProjectState, node: InstanceNode, was: ComponentDefinition, next: ComponentDefinition, label: string) {
  const props: Record<string, unknown> = {};
  const variants: Record<string, string> = {};
  const conflicts: string[] = [];
  const check = (schema: PropSchema, value: unknown, what: string) => {
    try {
      // Stored as the old theme has it, so a value only the editor would refuse to take in afresh still counts.
      normalizeProp(schema, value, state, `${label}: ${was.name} → ${what}`, value);
      return true;
    } catch (e) {
      conflicts.push(e instanceof EngineError ? e.message : `${label}: ${was.name} shows a “${what}” the new theme cannot keep.`);
      return false;
    }
  };
  for (const [name, schema] of Object.entries(was.properties)) {
    const now = own(next.properties, name);
    // A list that fills itself (a collection's entries) ignores what is stored, so nothing is kept for it.
    if (!now || isBinding(node.props[name]) || (schema.type === 'list' && schema.feed)) continue;
    const inherited = showsDefault(schema, Object.hasOwn(node.props, name), node.props[name]);
    let value = inherited ? schema.default : node.props[name];
    if (inherited && value !== undefined && !sameValue(value, now.default)) {
      if (!check(now, value, now.label)) continue;
      // Styles a placement keeps for items its inherited list does not show now wait for them; once the list is its
      // own, they would be dropped as styles of removed items.
      const rows = new Set((Array.isArray(value) ? value : []).map((it) => (isItem(it) ? it.id : undefined)));
      const waiting = Object.values(node.itemOverrides ?? {}).some((e) => e?.list === name && Object.keys(e.items ?? {}).some((id) => !rows.has(id)));
      if (schema.type === 'list' && waiting) {
        conflicts.push(`${label}: ${was.name} keeps styles for “${now.label}” items its list does not show now, which the switch would drop.`);
        continue;
      }
      value = props[name] = clone(value);
    }
    // Item fields left empty show their field's default, which the new version may have changed too.
    if (schema.type !== 'list' || now.type !== 'list' || !Array.isArray(value)) continue;
    const follows = new Set(schema.pageTeaser ? teaserFields(schema.pageTeaser).map(([f]) => f) : []);
    const empty = (it: Record<string, unknown>, f: string, field: PropSchema) => (follows.has(f) ? !Object.hasOwn(it, f) : showsDefault(field, Object.hasOwn(it, f), it[f]));
    const fill = Object.entries(schema.fields).filter(([f, field]) => {
      const nf = own(now.fields, f);
      return nf && field.default !== undefined && !sameValue(field.default, nf.default) && value.some((it: unknown) => isItem(it) && empty(it, f, field));
    });
    if (!fill.length || !fill.every(([f, field]) => check(now.fields[f], field.default, `${now.label} → ${now.fields[f].label}`))) continue;
    const items = (props[name] ?? clone(value)) as unknown[];
    for (const it of items) if (isItem(it)) for (const [f, field] of fill) if (empty(it, f, field)) it[f] = clone(field.default);
    props[name] = items;
  }
  const nextAxes = new Map(axesOf(next));
  for (const [axis, a] of axesOf(was)) {
    const chosen = node.variants && Object.hasOwn(node.variants, axis) ? node.variants[axis] : undefined;
    // A bound axis is the placement's own; a code placement's choice naming no option passes nothing at all.
    if (isBindingRef(chosen) || (was.kind === 'code' && typeof chosen === 'string' && !Object.hasOwn(a.options, chosen))) continue;
    const now = nextAxes.get(axis);
    if (!now) continue;
    const pick = (x: VariantAxis) => (typeof chosen === 'string' && Object.hasOwn(x.options, chosen) ? chosen : x.default);
    const shown = pick(a);
    if (pick(now) !== shown && Object.hasOwn(now.options, shown)) variants[axis] = shown;
  }
  return { props, variants, conflicts };
}

/**
 * Switch to a compatible theme: theme-owned definitions are replaced by the new theme's implementation of the
 * same public contract and every use is rebound. Project-owned components, content, list IDs, overrides and
 * token overrides are preserved. Incompatible contracts block the switch with a conflict report.
 */
function themeApply(state: ProjectState, themeId: string, ctx: ApplyContext): OpResult {
  const theme = listThemes().find((t) => t.id === themeId) ?? fail(`Unknown theme "${themeId}".`);
  if (state.site.themeId === themeId) return {};
  // Only themes made as one family (the same component contracts, another look) take each other's place in a project.
  // Any other theme is a different design: a redesign starts a new project from it, carrying the content over.
  const current = getTheme(state.site.themeId);
  if (!current.switchFamily || current.switchFamily !== theme.switchFamily)
    throw new EngineError('CONFLICT', `${theme.name} is a different design from ${current.name}, so this project cannot switch to it in place. Use Redesign with ${theme.name} to start a new project from one of its site kits, with your site details, collections and pictures carried over.`, { conflicts: [`${theme.name} is not in the same theme family as ${current.name}.`] });
  const conflicts: string[] = [];
  const mapping = new Map<string, ComponentDefinition>();
  for (const def of Object.values(state.components)) {
    if (def.owner !== 'theme') continue;
    // A component placed from another installed theme stays that theme's: it reads the site's tokens, whatever they are.
    if (def.provenance?.pack && def.provenance.pack !== state.site.themeId) continue;
    const next = theme.components.find((c) => c.componentId === def.componentId);
    if (!next) {
      conflicts.push(`${def.name}: not provided by ${theme.name}.`);
      continue;
    }
    conflicts.push(...contractConflicts(state, def, next));
    mapping.set(def.id, next);
  }
  // What placements on pages and in the shell show without setting it themselves (a property, an item's field, a
  // variant) comes from their definition. The new theme's defaults would silently change it, so those placements
  // are given the value they show now, wherever the new default differs.
  const kept = new Map<InstanceNode, ReturnType<typeof inheritedValues>>();
  for (const t of allTrees(state)) {
    if (t.owner.kind === 'component') continue;
    for (const n of Object.values(t.tree.nodes)) {
      if (n.kind !== 'instance' || !mapping.has(n.definitionId)) continue;
      const next = mapping.get(n.definitionId)!;
      const values = inheritedValues(state, n, state.components[n.definitionId], next, t.label);
      conflicts.push(...values.conflicts);
      // Content in a slot the new version shows only inside a list this placement leaves empty, or whose code never
      // renders it, would disappear.
      conflicts.push(...hiddenSlotContent(state.components[n.definitionId], next, { ...n, props: { ...n.props, ...values.props } }, t.label, ctx.codeNames));
      kept.set(n, values);
    }
  }
  // Fonts ship with their theme. One the site chose itself (a site style, a text style, an element's font, a project
  // component's code) would silently fall back to a system font under a theme without it.
  const fontTokens = new Set(current.tokens.filter((t) => t.group === 'font').map((t) => t.id));
  for (const f of current.fonts)
    // A font the project imported itself stays whatever the theme.
    if (!theme.fonts.some((n) => n.family.toLowerCase() === f.family.toLowerCase()) && !projectFontFamilies(state).some((p) => p.family.toLowerCase() === f.family.toLowerCase()) && siteChoosesFamily(state, f.family, fontTokens))
      conflicts.push(`${f.name}: your site uses this font, which ${theme.name} does not include. Choose another font first.`);
  if (conflicts.length) throw new EngineError('CONFLICT', `${theme.name} is not compatible with this project: ${conflicts.join(' ')}`, { conflicts });
  const install = (next: ComponentDefinition) => {
    const existing = own(state.components, next.id);
    if (existing?.owner === 'project') fail(`"${next.id}" is already a project component.`);
    // A definition kept for a project component must not change under it.
    if (existing && definitionHash(existing) !== definitionHash(next) && (instancesOf(state, next.id).length || dependentsOf(state, next.id).length))
      throw new EngineError('CONFLICT', `${theme.name} has a different "${next.name}" than the one your components use.`);
    state.components[next.id] = clone(next);
    state.themeLock.components[next.id] = { componentId: next.componentId, version: theme.version, hash: definitionHash(next) };
    for (const dep of next.dependencies ?? []) {
      const d = theme.components.find((c) => c.id === dep) ?? fail(`${theme.name} is missing "${dep}", which "${next.name}" needs.`);
      if (!own(state.components, d.id) || definitionHash(state.components[d.id]) !== definitionHash(d)) install(d);
    }
  };
  for (const next of mapping.values()) install(next);
  // A records layout nobody has edited is the new theme's record layout, as a collection made now would start with:
  // judged before its sections move to the new theme's, against the layout the old theme would give it.
  const untouched = Object.values(state.collections).filter((c) => collectionKind(c.settings) === 'structured' && isDefaultLayout(state, c.settings));
  // Only pages and the shared shell move to the new theme. Project components keep their pinned theme
  // dependencies, and theme definitions retained for them stay exactly as they were.
  for (const t of allTrees(state)) {
    if (t.owner.kind === 'component') continue;
    for (const n of Object.values(t.tree.nodes)) {
      if (n.kind !== 'instance' || !mapping.has(n.definitionId)) continue;
      const values = kept.get(n);
      if (values) {
        Object.assign(n.props, values.props);
        if (Object.keys(values.variants).length) n.variants = { ...(n.variants ?? {}), ...values.variants };
      }
      n.definitionId = mapping.get(n.definitionId)!.id;
    }
  }
  // Old theme definitions are dropped once nothing places or needs them, repeating until the set is stable
  // because dropping one can free the definitions it placed.
  let dropped = true;
  while (dropped) {
    dropped = false;
    for (const oldId of mapping.keys()) {
      const old = state.components[oldId];
      if (!old || old.owner !== 'theme' || mapping.get(oldId)!.id === oldId) continue;
      if (instancesOf(state, oldId).length || dependentsOf(state, oldId).length) continue;
      delete state.components[oldId];
      delete state.themeLock.components[oldId];
      dropped = true;
    }
  }
  state.site.themeId = theme.id;
  state.themeLock.theme = themeLockEntry(theme);
  for (const c of untouched) {
    c.settings.template = defaultLayout(state, c.settings);
    installLayoutComponents(state, c.settings.template);
  }
  return { rebound: mapping.size };
}

/**
 * Walk a batch as applyOperations applies it, asking `check` about each operation against the project as the operations
 * before it leave it. Returns the first reason `check` gives, or null: also where the engine refuses the batch, which
 * then applies nothing anyway. The project is copied only when there is a later operation to check.
 */
export function walkOperations(state: ProjectState, ops: EditOperation[], check: (state: ProjectState, op: EditOperation) => string | null, ctx: ApplyContext = {}): string | null {
  return walkChecks(state, ops, [check], ctx)[0];
}

/**
 * `walkOperations` for several checks at once, in one walk of the batch: each check is given exactly what a walk of
 * its own would give it, and its first reason (or null) is in its place in what is returned.
 */
export function walkChecks(state: ProjectState, given: EditOperation[], checks: ReadonlyArray<(state: ProjectState, op: EditOperation) => string | null>, ctx: ApplyContext = {}): Array<string | null> {
  // The batch's own copy: what an operation brings is put in the project as it is, and a later one may change it there.
  const ops = structuredClone(given);
  const reasons: Array<string | null> = checks.map(() => null);
  const open = new Set(checks.keys());
  let draft: ProjectState | null = null;
  const assetUses: NonNullable<ApplyContext['assetUses']> = {};
  const batch: ApplyContext = { ...ctx, explicitItemFields: explicitItemFields(ops), assetUses, addressesAtStart: ctx.addressesAtStart ?? addressesInUse(state), entryAddressesAtStart: new Map(ctx.entryAddressesAtStart ?? entryAddressesInUse(state)), archivesAtStart: ctx.archivesAtStart ?? archivesAtStartOf(state) };
  for (const [i, op] of ops.entries()) {
    for (const c of [...open]) {
      const reason = checks[c](draft ?? state, op);
      if (reason) {
        reasons[c] = reason;
        open.delete(c);
      }
    }
    if (!open.size || i === ops.length - 1) break;
    draft ??= draftOf(state);
    if (op.type !== 'asset.remove') assetUses.counts = undefined;
    try {
      applyOperation(draft, op, batch);
      dropDepartedItemStyles(draft);
    } catch {
      break;
    }
  }
  return reasons;
}

/** The addresses in use in `state`, lowercased: its pages' routes and the old addresses it keeps working. */
function addressesInUse(state: ProjectState): Set<string> {
  const out = new Set<string>(Object.values(state.pages).map((p) => p.route.toLowerCase()));
  for (const r of Array.isArray(state.site.redirects) ? (state.site.redirects as unknown[]) : []) if (typeof (r as { from?: unknown })?.from === 'string') out.add((r as { from: string }).from.toLowerCase());
  return out;
}

/** What a copy of a component keeps of where it came from: not the import it landed as (#2204), as it is a component of its own. */
/**
 * Each project component the batch created records who made it (ApplyContext.author). One imported from a package
 * keeps what the package says of it, and a component the project already had keeps its own, whoever edits it now.
 */
function recordCreator(before: ProjectState, draft: ProjectState, author: 'user' | 'ai'): void {
  // The very map the project had: the batch added no component.
  if (draft.components === before.components) return;
  for (const [id, def] of Object.entries(draft.components)) {
    if (Object.hasOwn(before.components, id) || def.owner !== 'project' || def.provenance?.importedFrom) continue;
    if (def.provenance?.createdBy === author) continue;
    draft.components[id] = { ...def, provenance: { ...def.provenance, createdBy: author } };
  }
}

function copiedProvenance(def: ComponentDefinition): ComponentDefinition['provenance'] {
  // A copy is a component of its own: no later import is the one it came from (#3468).
  const { importedFrom: _imported, importedFromProject: _project, importedHash: _hash, landedHash: _landed, ...rest } = def.provenance ?? {};
  return rest;
}

export function applyOperations(state: ProjectState, given: EditOperation[], ctx: ApplyContext = {}): { state: ProjectState; results: OpResult[] } {
  // The batch's own copy: what an operation brings is put in the project as it is, and a later one may change it
  // there, so it must not be an object the caller (or the state, which the new one shares) still holds.
  const ops = ctx.ownOperations ? given : structuredClone(given);
  // Documents are copied as the batch reaches them: the rest of the state it leaves is the very objects `state` holds.
  const working = draftOf(state);
  const results: OpResult[] = [];
  const assetUses: NonNullable<ApplyContext['assetUses']> = {};
  const batch: ApplyContext = { ...ctx, explicitItemFields: explicitItemFields(ops), assetUses, addressesAtStart: ctx.addressesAtStart ?? addressesInUse(state), entryAddressesAtStart: new Map(ctx.entryAddressesAtStart ?? entryAddressesInUse(state)), archivesAtStart: ctx.archivesAtStart ?? archivesAtStartOf(state) };
  const span = ctx.span ?? (() => UNTIMED);
  for (const [i, op] of ops.entries()) {
    // Any edit but a removal may move an asset's uses: the next removal counts them again.
    if (op.type !== 'asset.remove') assetUses.counts = undefined;
    try {
      results.push(applyOperation(working, op, batch));
      const itemStyles = span('apply.itemStyles');
      dropDepartedItemStyles(working);
      itemStyles();
    } catch (e) {
      if (e instanceof EngineError) {
        e.message = ops.length > 1 ? `Operation ${i + 1} (${op.type}): ${e.message}` : e.message;
      }
      throw e;
    }
  }
  // The checks of the whole batch, once it is applied (each timed on its own too; a refused batch ends no span).
  const checks = span('apply.batchChecks');
  // A sync attaches its collection and says where each entry it wrote came from.
  if (ctx.sourceSync) finishSourceSync(working, ctx.sourceSync, state);
  const draft = finished(working);
  recordCreator(state, draft, ctx.author ?? 'user');
  // What the batch changed on a page linked to versions in other languages marks those for review (#2127).
  let step = span('apply.translationReview');
  settleTranslationReview(state, draft);
  step();
  // Synced collections' entries are what the batch began with, unless it detached them (see syncedEntryChange), or
  // the batch is the sync of the one collection it writes.
  step = span('apply.syncedEntries');
  const synced = syncedEntryChange(state, draft, ctx.sourceSync?.collectionId);
  if (synced) throw new EngineError('VALIDATION_FAILED', `This ${synced}`);
  step();
  // Linked collections, and linked entries, stay one version a language, whichever operation would put two in one: a
  // collection's own language or address, or a translated Home (whose language collections under it take) drafted,
  // moved or relinked, or the site's language. Clashes the project already had (a hand edit) are left to validation.
  step = span('apply.collectionLanguages');
  const languageClashes = collectionTranslationClashes(draft);
  if (languageClashes.length) {
    const before = new Set(collectionTranslationClashes(state).map((c) => c.key));
    const added = languageClashes.find((c) => !before.has(c.key));
    if (added) throw new EngineError('VALIDATION_FAILED', collectionClashMessage(added.clash));
  }
  step();
  // Retagged nodes must fit where they render once the batch is done (a list item in a list, say), and so must every
  // node of a design built whole, what a wrap, an ungroup or a removal that keeps content put in a new place (list items
  // wrapped out of their list), and a placement shown as another design.
  const retagged = ops.flatMap((op, i): Array<{ owner: OwnerRef; nodeId?: string; i: number; type: string }> =>
    op.type === 'node.setContent' && op.field === 'tag'
      ? [{ owner: op.owner, nodeId: op.nodeId, i, type: op.type }]
      : op.type === 'component.upsert'
        ? [{ owner: { kind: 'component', id: String(results[i].definitionId) }, i, type: op.type }]
        : op.type === 'node.wrap' || op.type === 'node.unwrap' || op.type === 'node.removeKeepContent' || op.type === 'instance.swapComponent'
          ? [{ owner: op.owner, i, type: op.type }]
          : // What a container held now renders as each placement's own content, through the design's new slot.
            op.type === 'component.containerToSlot'
            ? [{ owner: { kind: 'component', id: op.definitionId }, i, type: op.type }]
            : []
  );
  if (retagged.length) {
    const problem = batchTagProblem(state, draft, retagged.map(({ owner }) => owner));
    // Named by the edit that retagged the node out of place (or built the design it is in), when one did; else it is
    // where the batch leaves it.
    const sameOwner = (o: unknown) => !!o && typeof o === 'object' && (o as OwnerRef).kind === problem?.owner.kind && (o as OwnerRef).id === problem?.owner.id;
    // A design built whole is named only while no later operation of the batch edits it.
    const editedAfter = (i: number) =>
      ops.slice(i + 1).some((o) => {
        const r = o as { owner?: unknown; toOwner?: unknown; definitionId?: unknown };
        return sameOwner(r.owner) || sameOwner(r.toOwner) || (typeof r.definitionId === 'string' && sameOwner({ kind: 'component', id: r.definitionId }));
      });
    const by = problem ? retagged.findLast((r) => (r.nodeId === undefined ? !editedAfter(r.i) : r.nodeId === problem.nodeId) && sameOwner(r.owner)) : undefined;
    // The node is named in details too, so a caller that built the design can point at the node it described.
    if (problem) throw new EngineError('INVALID_ARGUMENT', ops.length > 1 && by ? `Operation ${by.i + 1} (${by.type}): ${problem.message}` : problem.message, { owner: problem.owner, nodeId: problem.nodeId });
  }
  // An item state's buttons and what they show must stay inside repeats of its list, and the list must stay one: an
  // edit that moves them out, repeats another list there, or removes or retypes the list is refused, whichever
  // operation did it. Problems a design already had (a hand edit) are left for validation to report.
  step = span('apply.itemStates');
  for (const d of Object.values(draft.components)) {
    // A design the batch did not change is the state's own object, with the problems it had.
    if (Object.hasOwn(state.components, d.id) && state.components[d.id] === d) continue;
    const after = itemStateProblems(d);
    if (!after.size) continue;
    const was = Object.hasOwn(state.components, d.id) ? itemStateProblems(state.components[d.id]) : new Map<string, unknown>();
    const added = [...after].find(([key]) => !was.has(key))?.[1];
    if (added) throw new EngineError('INVALID_ARGUMENT', `${d.name}: ${added.message}`, { owner: { kind: 'component', id: d.id }, ...(added.nodeId ? { nodeId: added.nodeId } : {}) });
  }
  // A list connected to a collection, a collection loop or what its elements read that the batch leaves broken (its
  // collection removed, a field it reads retyped, the list property renamed) is refused, whichever operation did it.
  // Problems the project already had (a hand edit) are left for validation to report. Adding, describing or removing
  // assets changes no tree, list or collection, so a batch of only those skips the walk.
  step();
  step = span('apply.collectionSources');
  const sourcesAfter = ops.every((op) => op.type === 'asset.add' || op.type === 'asset.update' || op.type === 'asset.remove') ? [] : collectionSourceProblems(draft);
  if (sourcesAfter.length) {
    const before = new Set(collectionSourceProblems(state).map((p) => p.key));
    const added = sourcesAfter.find((p) => !before.has(p.key));
    if (added) throw new EngineError('INVALID_ARGUMENT', `${added.label}: ${displayName(draft, added.node)} ${added.message}`, { owner: added.owner, nodeId: added.nodeId });
  }
  step();
  // A theme update changes no project component, not even this derived field.
  if (ops.every((op) => op.type === 'theme.refresh')) {
    checks();
    return { state: draft, results };
  }
  // A managed project component's dependencies are the components its tree places: keep them current. One the batch
  // did not change may still be the state's own object, so a copy is changed.
  step = span('apply.dependencies');
  let components = draft.components;
  for (const [key, d] of Object.entries(draft.components)) {
    if (d.owner !== 'project' || d.kind !== 'managed' || !d.tree) continue;
    const deps = directDependencies(d);
    if (JSON.stringify(deps) === JSON.stringify(d.dependencies ?? [])) continue;
    const own = { ...d };
    if (deps.length) own.dependencies = deps;
    else delete own.dependencies;
    if (components === state.components) components = draft.components = { ...components };
    components[key] = own;
  }
  step();
  checks();
  return { state: draft, results };
}
