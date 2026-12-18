import { nodeSetStylePresets, stylePresetCreate, stylePresetRemove, stylePresetRename, stylePresetSetStyle } from '@engine/element-presets';
import { newAuthorReferencesProblem } from '@shared/authors';
import type { ProjectState, ListItem, ValuePlace, OwnerRef } from '@shared/types';
import { type EditOperation, propertiesHash } from '@shared/ops';
import { parentFirstOrder, type RouteMove } from '@shared/page-tree';
import { reviewBaseline, settleTranslationReview } from '@engine/translation-review';
import { collectionTranslationClashes, collectionClashMessage } from '@shared/languages';
import { sourceUpsert, sourceRemove, finishSourceSync } from '@engine/sources';
import { remapShopifyBinding } from '@engine/shopify-bindings';
import { shopifyConnectionProblem, type ShopifyConnection, type ShopifyBinding } from '@shared/shopify/connection';
import {
  collectionCreate,
  collectionUpdate,
  collectionRemove,
  entryCreate,
  entryUpdate,
  entryReorder,
  entryRemove,
  entryAddressesInUse,
  archivesAtStartOf,
  syncedEntryChange
} from '@engine/collections';
import { termCreate, termRename, termRemove } from '@engine/terms';
import { siteTheme } from '@catalogue/index';
import { batchTagProblem } from '@engine/semantic-tags';
import { menuBefore, keepHeaderOrder, pageHeaderMenu, dropPageHeaderLinks, followsPageOrder } from '@engine/header-order';
import { instanceSetListSource, instanceSetChoiceSource, nodeSetRepeatSource, collectionSourceProblems } from '@engine/collection-sources';
import {
  shellMenus,
  isSubItem,
  fail,
  settledRoot,
  subtreeIds,
  getNode,
  getTree,
  instancesOf,
  EngineError,
  displayName
} from '@engine/tree';
import { refuseLocked, lockedViews, refuseLockedDrift, lockableOwner } from '@engine/locks';
import { ordersPages } from '@shared/operation-policy';
import { findEntry } from '@shared/collections';
import { carriedStarterEntries, isStarterEntry, starterEntryMark } from '@shared/starter-entries';
import { placedItemIndex, installedDefinition } from '@engine/install';
import { refuseTopLevelGrowth, requireValue } from '@engine/values';
import { itemStateProblems } from '@engine/schema';
import { applyVariation } from '@engine/theme-content';
import {
  nodeSetBinding,
  nodeSetStateAction,
  replaceProperties,
  declareCodeNames,
  componentRemove,
  setPropSchema,
  removePropSchema,
  orderProperties,
  setPropDefault,
  setPart,
  removePart,
  setVariant,
  removeVariant,
  setSlot,
  removeSlot,
  setState,
  removeState,
  directDependencies
} from '@engine/definitions';
import { removePartVariable, setPartVariable } from '@engine/layout-controls';
import { themeRefresh } from '@engine/theme-updates';
import { detachInstance } from './detach';
import { containerToSlot } from './container-to-slot';
import { importComponentPackage } from '@engine/component-package';
import { componentUpsert } from '@engine/upsert';
import { peek, draftOf, finished } from '@engine/draft';
import type { ApplyContext, OpResult } from '@engine/apply-types';
import {
  editableTree,
  instanceTarget,
  listTarget,
  own,
  projectDef,
  refuseBound,
  removeNode,
  sourceHash,
  variantOption
} from '@engine/apply-helpers';
import { redirectAdd, redirectRemove, redirectUpdate } from '@engine/apply-redirects';
import {
  addIndexToMenus,
  addToHeaderNavigation,
  copySubtree,
  indexNavLabel,
  pageCreate,
  pageSetHome,
  pageUpdate,
  relabelIndexLinks,
  shellLocalize,
  shellUnlocalize
} from '@engine/apply-pages';
import { pageDuplicate, pageRemove, pointDraftLinks } from './page-edits';
import { pageIds } from '@generator/checks';
import {
  ROOT_IS_COMPONENT,
  dependsOn,
  dropDepartedItemStyles,
  dropRemovedFromDesign,
  followRoot,
  instanceSwap,
  nodeCopy,
  nodeDuplicate,
  nodeInsert,
  nodeMove,
  nodePaste,
  nodeRemoveKeepContent,
  nodeResetStyles,
  nodeSetContent,
  nodeSetHoverPreset,
  nodeSetScrollMotion,
  nodeSetStyle,
  nodeUnwrap,
  nodeWrap,
  patternInsert
} from '@engine/apply-nodes';
import { explicitItemFields, instanceResetProp, instanceSetProp, keepingFormKeys, listInsert, tableEdit } from '@engine/apply-instances';
import {
  briefUpdate,
  customToken,
  dropNotFoundLinks,
  handoverUpdate,
  healthSetRule,
  siteUpdate,
  taskOp,
  tokenCreate,
  tokenRemove,
  tokenReplace,
  tokenResetAll,
  assertNoTokenCycles,
  tokenSet,
  tokenSetColorScheme,
  tokenSetDark,
  tokenSetFontDisplay,
  tokenSetElementDefault,
  tokenSetMotion
} from '@engine/apply-site';
import { authorOp } from '@engine/apply-authors';
import { wordpressMigrationOp } from '@engine/apply-wordpress-migration';
import { settleOldUrls } from '@engine/old-urls';
import {
  componentCreate,
  copyDefinition,
  createCode,
  createFromNode,
  ensureProjectOwned,
  forkPlacements,
  makeUnique,
  mayPlaceClass,
  storefrontCustomize
} from '@engine/apply-components';
import { convertToCode } from './convert-to-code';
import { themeApply } from '@engine/apply-themes';
import { assetAdd, assetRelink, assetRemove, assetReplace, assetUpdate } from '@engine/apply-assets';
import { editAsset } from './edit-asset';
import { convertAsset } from './convert-asset';
import { assetFillAlt } from '@engine/alt-fill';
import { applyStylePreset } from '@engine/style-preset';
import { applyColorScheme } from '@engine/own-color-scheme';
import { isSavedStyleId, readPresetStyles, readSchemeColors } from '@shared/style-preset';

export type { OpResult, Clipboard, ApplyContext } from '@engine/apply-types';
export type { CollectionAssetValue } from '@engine/apply-helpers';
export {
  sourceHash,
  collectionAssetValues,
  isDocumentLink,
  assetUsages,
  mediaUses,
  documentRedirects,
  mediaUseCounts,
  pageLinkReferences
} from '@engine/apply-helpers';
export type { HomeChange } from '@engine/apply-pages';
export { planHomeChange } from '@engine/apply-pages';
export type { RouteMove };
export { dependsOn, ungroupRefusal, captureClipboard } from '@engine/apply-nodes';
export { ensureProjectOwned, convertEditedDesign } from '@engine/apply-components';

const UNTIMED = () => {};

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
  const moves = ordersPages(op);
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
    if (was && Array.isArray(links))
      refuseTopLevelGrowth(menu.schema, was, links, `${state.components[menu.node.definitionId]?.name ?? 'Header'} → ${menu.schema.label}`);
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
    if (Array.isArray(links))
      out.set(
        menu.node.id,
        links.map((it) => ({ sub: isSubItem(it) }))
      );
  }
  return out;
}

function applyOne(state: ProjectState, op: EditOperation, ctx: ApplyContext): OpResult {
  switch (op.type) {
    case 'page.create':
      return pageCreate(state, op);
    case 'page.update': {
      const done = pageUpdate(state, op, ctx);
      pointDraftLinks(state, op, ctx.reviewBaseline);
      return done;
    }
    case 'page.duplicate':
      return pageDuplicate(state, op);
    case 'page.reorder': {
      const ids = op.pageIds;
      // Read without copying every page: the engine then lists each page's subpages straight after it (#2716).
      if (
        ids.length !== state.site.pageOrder.length ||
        !ids.every((id) => Object.hasOwn(state.pages, id)) ||
        new Set(ids).size !== ids.length
      )
        fail('page.reorder must list every existing page exactly once.');
      state.site.pageOrder = [...ids];
      return {};
    }
    case 'page.remove':
      return pageRemove(state, op, ctx.reviewBaseline);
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
      return nodePaste(
        state,
        op,
        ctx.clipboards?.find((c) => c.id === op.clipboardId)
      );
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
    case 'node.setStylePresets':
      return nodeSetStylePresets(state, op);
    case 'node.setHoverPreset':
      return nodeSetHoverPreset(state, op);
    case 'node.setScrollMotion':
      return nodeSetScrollMotion(state, op);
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
        node.props[op.prop] = requireValue(
          schema,
          list.filter((_, i) => i !== at),
          `${state.components[node.definitionId]?.name ?? 'The component'} → ${schema.label}`
        );
        return {};
      });
    case 'instance.listMove':
      return keepingFormKeys(state, op, () => {
        const { node, schema } = listTarget(state, op.owner, op.nodeId, op.prop);
        // A link moved by hand in a menu that follows the pages would be put back by the next edit: it is refused.
        if (
          followsPageOrder(state) &&
          op.owner.kind === 'shell' &&
          op.owner.id === 'header' &&
          op.prop === 'links' &&
          shellMenus(state, 'header').some((m) => m.node.id === node.id)
        )
          fail(
            'The header menu follows the page order, so its links move with the pages. Set the header menu order to "own" (site.update headerMenuOrder) to move its links by hand.'
          );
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
    case 'token.setFontDisplay':
      return tokenSetFontDisplay(state, op);
    case 'token.setElementDefault':
      return tokenSetElementDefault(state, op);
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
    case 'token.applyPreset': {
      const styles = readPresetStyles(op.styles) ?? fail('Those site styles are damaged, so nothing was applied.');
      const update = op.update ?? {};
      const plan = applyStylePreset(state, styles, update);
      // A style the author chose to update is never added beside it instead: the review showed it updated.
      for (const [id, to] of Object.entries(update))
        if (!plan.matches.some((m) => m.id === id && m.to === to))
          fail(
            `"${styles.custom.find((t) => t.id === id)?.label ?? id}" can't update "${to}": only a style an earlier file brought from the same place in it, with another value, can be updated. Nothing was applied.`
          );
      return {
        added: plan.added.map((a) => a.id),
        skipped: plan.skipped.length,
        // One whose new value the site can't take is left as it was, and counted with the skipped.
        ...(Object.keys(update).length
          ? { updated: plan.matches.flatMap((m) => (m.to && !plan.skipped.some((x) => x.id === m.id && !x.scheme) ? [m.to] : [])) }
          : {})
      };
    }
    case 'token.applyColorScheme': {
      if (!isSavedStyleId(op.schemeId)) fail('That color scheme is not one from your library, so nothing was applied.');
      const colors = readSchemeColors(op.colors) ?? fail('That color scheme is damaged, so nothing was applied.');
      const name = op.name.replace(/\s+/g, ' ').trim() || fail('A color scheme needs a name.');
      applyColorScheme(state, { id: op.schemeId, name, colors });
      return {};
    }
    case 'stylePreset.create':
      return stylePresetCreate(state, op);
    case 'stylePreset.setStyle':
      return stylePresetSetStyle(state, op);
    case 'stylePreset.rename':
      return stylePresetRename(state, op);
    case 'stylePreset.remove':
      return stylePresetRemove(state, op);
    case 'site.update': {
      const result = siteUpdate(state, op);
      // What comes after it in the batch finds the imported old addresses where the new Public URL has them.
      if (op.baseUrl !== undefined) settleOldUrls(state);
      return result;
    }
    case 'redirect.add':
      return redirectAdd(state, op);
    case 'redirect.update':
      return redirectUpdate(state, op, ctx.entryAddressesAtStart);
    case 'redirect.remove':
      return redirectRemove(state, op.from, ctx.entryAddressesAtStart);
    case 'shell.localize':
      return shellLocalize(state, op, (pageId) => pageIds(state, pageId));
    case 'shell.unlocalize':
      return shellUnlocalize(state, op);
    case 'brief.update':
      return briefUpdate(state, op);
    case 'handover.update':
      return handoverUpdate(state, op);
    case 'health.setRule':
      return healthSetRule(state, op);
    case 'task.add':
    case 'task.update':
    case 'task.setDone':
    case 'task.move':
    case 'task.remove':
    case 'task.clearCompleted':
      return taskOp(state, op);
    case 'author.create':
    case 'author.update':
    case 'author.remove':
      return authorOp(state, op);
    case 'wordpressMigration.record':
    case 'wordpressMigration.manage':
    case 'wordpressMigration.resolve':
      return wordpressMigrationOp(state, op);
    case 'storefront.customize':
      return storefrontCustomize(state, op);
    case 'component.create':
      return componentCreate(state, op);
    case 'component.upsert':
      return componentUpsert(state, op, {
        setStyle: (st, o) => void nodeSetStyle(st, o),
        dependsOn: (st, defId, targetId) => dependsOn(st, defId, targetId),
        placesClass: (d) => mayPlaceClass(d)
      });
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
      if (op.expectedHash && op.expectedHash !== sourceHash(def.source ?? ''))
        throw new EngineError('CONFLICT', 'The source changed since it was read. Read it again before patching.');
      if (op.renames?.length && !op.properties) fail('renames needs the whole new schema in properties.');
      // A whole schema edited from an older one (undo or an outside edit landed meanwhile) would silently replace the newer.
      if (op.expectedPropertiesHash !== undefined && op.expectedPropertiesHash !== propertiesHash(def.properties))
        throw new EngineError(
          'CONFLICT',
          `The properties of "${def.name}" changed since they were opened. Review them again before saving.`
        );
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
      const r = importComponentPackage(state, input, {
        setToken: (st, tokenId, value) => void tokenSet(st, { type: 'token.set', tokenId, value }, input.pkg.fonts)
      });
      const place = input.place;
      if (!place) return r;
      // Placed in the same change (a saved component inserted from the personal library): where Insert would put it,
      // an element going onto a page in a new section of its own, as Insert's own tiles do (insertOps).
      const definitionId = r.definitionId as string;
      const at = { owner: place.owner, parentId: place.parentId, slot: place.slot, index: place.index };
      if (place.role === 'element' && place.owner.kind === 'page' && !place.parentId) {
        const section = nodeInsert(state, {
          type: 'node.insert',
          owner: place.owner,
          parentId: null,
          index: place.index,
          componentId: 'layout.section'
        });
        nodeInsert(state, {
          type: 'node.insert',
          newNodeId: place.nodeId,
          owner: place.owner,
          parentId: section.nodeId as string,
          slot: 'content',
          definitionId
        });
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
    case 'component.setPartVariable':
      return setPartVariable(state, op);
    case 'component.removePartVariable':
      return removePartVariable(state, op);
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
      const pack = siteTheme(state);
      applyVariation(state, pack, op.variationId);
      // The theme's own value of a token a variation set can link to a style that now links back.
      assertNoTokenCycles(state);
      return {};
    }
    case 'pattern.insert':
      return patternInsert(state, op);
    case 'theme.refresh':
      return themeRefresh(state, op, ctx.codeNames);
    case 'asset.add':
      return assetAdd(state, op);
    case 'asset.update':
      return assetUpdate(state, op);
    case 'collection.create': {
      const made = collectionCreate(state, op);
      return op.addToNavigation ? { ...made, ...addIndexToMenus(state, op.collectionId) } : made;
    }
    case 'collection.update': {
      const before = own(state.collections, op.collectionId)?.settings.name;
      const made = collectionUpdate(state, op, ctx.entryAddressesAtStart, ctx.archivesAtStart, ctx.reviewBaseline);
      const after = state.collections[op.collectionId].settings.name;
      if (before !== undefined && after !== before)
        relabelIndexLinks(state, op.collectionId, indexNavLabel(op.collectionId, before), indexNavLabel(op.collectionId, after));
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
      return entryCreate(state, op, ctx.sourceSync, { guest: ctx.guest });
    case 'entry.update':
      return entryUpdate(state, op, ctx.entryAddressesAtStart, ctx.sourceSync, { guest: ctx.guest || ctx.editorial });
    case 'entry.reorder':
      return entryReorder(state, op, ctx.sourceSync);
    case 'entry.remove':
      return entryRemove(state, op, ctx.entryAddressesAtStart, ctx.sourceSync, ctx.reviewBaseline);
    case 'source.upsert':
      return sourceUpsert(state, op);
    case 'source.remove':
      return sourceRemove(state, op);
    case 'shopify.connect': {
      // Checked whole, in words that never repeat what it holds: a private token pasted into it never lands.
      const problem = shopifyConnectionProblem(op.connection);
      if (problem) fail(`The Shopify connection cannot be saved: ${problem}`);
      const c = op.connection as unknown as ShopifyConnection;
      state.site.shopify = {
        connectionId: c.connectionId,
        provider: c.provider,
        mode: c.mode,
        shopDomain: c.shopDomain,
        apiVersion: c.apiVersion,
        ...(c.publicToken !== undefined ? { publicToken: c.publicToken } : {}),
        ...(c.market !== undefined ? { market: { country: c.market.country, language: c.market.language } } : {})
      };
      return {};
    }
    case 'shopify.disconnect':
      delete state.site.shopify;
      return {};
    case 'shopify.remapBinding':
      remapShopifyBinding(state, op.place as ValuePlace, op.from as ShopifyBinding, op.to as ShopifyBinding);
      return {};
    case 'asset.remove':
      return assetRemove(state, op, ctx);
    case 'asset.replace':
      return assetReplace(state, op);
    case 'asset.relink':
      return assetRelink(state, op);
    case 'asset.edit':
      return editAsset(state, op);
    case 'asset.convert':
      return convertAsset(state, op);
    case 'asset.fillAlt':
      return assetFillAlt(state, op);
  }
  fail(`Unsupported operation "${(op as { type: string }).type}".`);
}

/**
 * Walk a batch as applyOperations applies it, asking `check` about each operation against the project as the operations
 * before it leave it. Returns the first reason `check` gives, or null: also where the engine refuses the batch, which
 * then applies nothing anyway. The project is copied only when there is a later operation to check.
 */
export function walkOperations(
  state: ProjectState,
  ops: EditOperation[],
  check: (state: ProjectState, op: EditOperation) => string | null,
  ctx: ApplyContext = {}
): string | null {
  return walkChecks(state, ops, [check], ctx)[0];
}

/**
 * `walkOperations` for several checks at once, in one walk of the batch: each check is given exactly what a walk of
 * its own would give it, and its first reason (or null) is in its place in what is returned.
 */
export function walkChecks(
  state: ProjectState,
  given: EditOperation[],
  checks: ReadonlyArray<(state: ProjectState, op: EditOperation) => string | null>,
  ctx: ApplyContext = {}
): Array<string | null> {
  // The batch's own copy: what an operation brings is put in the project as it is, and a later one may change it there.
  const ops = structuredClone(given);
  const reasons: Array<string | null> = checks.map(() => null);
  const open = new Set(checks.keys());
  let draft: ProjectState | null = null;
  const assetUses: NonNullable<ApplyContext['assetUses']> = {};
  const batch: ApplyContext = {
    ...ctx,
    explicitItemFields: explicitItemFields(ops),
    assetUses,
    addressesAtStart: ctx.addressesAtStart ?? addressesInUse(state),
    entryAddressesAtStart: new Map(ctx.entryAddressesAtStart ?? entryAddressesInUse(state)),
    archivesAtStart: ctx.archivesAtStart ?? archivesAtStartOf(state)
  };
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
  for (const r of Array.isArray(state.site.redirects) ? (state.site.redirects as unknown[]) : [])
    if (typeof (r as { from?: unknown })?.from === 'string') out.add((r as { from: string }).from.toLowerCase());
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

export function applyOperations(
  state: ProjectState,
  given: EditOperation[],
  ctx: ApplyContext = {}
): { state: ProjectState; results: OpResult[] } {
  // The batch's own copy: what an operation brings is put in the project as it is, and a later one may change it
  // there, so it must not be an object the caller (or the state, which the new one shares) still holds.
  const ops = ctx.ownOperations ? given : structuredClone(given);
  // Documents are copied as the batch reaches them: the rest of the state it leaves is the very objects `state` holds.
  const working = draftOf(state);
  const results: OpResult[] = [];
  const assetUses: NonNullable<ApplyContext['assetUses']> = {};
  const batch: ApplyContext = {
    ...ctx,
    explicitItemFields: explicitItemFields(ops),
    assetUses,
    reviewBaseline: reviewBaseline(state),
    addressesAtStart: ctx.addressesAtStart ?? addressesInUse(state),
    entryAddressesAtStart: new Map(ctx.entryAddressesAtStart ?? entryAddressesInUse(state)),
    archivesAtStart: ctx.archivesAtStart ?? archivesAtStartOf(state)
  };
  const span = ctx.span ?? (() => UNTIMED);
  // The kit's entries the batch edits themselves, apart from those another change rewrites (#6443).
  const editedEntries = new Set<string>();
  const entryMark = (op: EditOperation): string | null => {
    if ((op.type !== 'entry.update' && op.type !== 'entry.create') || !op.entryId || !isStarterEntry(state, op.entryId)) return null;
    const entry = findEntry(working, op.entryId)?.entry;
    return entry ? starterEntryMark(entry) : null;
  };
  for (const [i, op] of ops.entries()) {
    const wasMark = entryMark(op);
    // Any edit but a removal may move an asset's uses: the next removal counts them again.
    if (op.type !== 'asset.remove') assetUses.counts = undefined;
    try {
      results.push(applyOperation(working, op, batch));
      const itemStyles = span('apply.itemStyles');
      dropDepartedItemStyles(working);
      itemStyles();
      if (entryMark(op) !== wasMark) editedEntries.add((op as { entryId: string }).entryId);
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
  settleOldUrls(working);
  const draft = finished(working);
  recordCreator(state, draft, ctx.author ?? 'user');
  // An entry of the kit's that the batch rewrote without editing it is still the kit's.
  const starterEntries = carriedStarterEntries(state, draft, editedEntries);
  if (starterEntries && starterEntries !== state.manifest.starterEntries) draft.manifest = { ...draft.manifest, starterEntries };
  // What the batch changed on a page linked to versions in other languages marks those for review (#2127).
  let step = span('apply.translationReview');
  // A theme update keeps what every page shows, though it may store on a page a value it showed from its definition.
  if (!ops.every((op) => op.type === 'theme.refresh')) settleTranslationReview(state, draft, batch.reviewBaseline);
  step();
  // Synced collections' entries are what the batch began with, unless it detached them (see syncedEntryChange), or
  // the batch is the sync of the one collection it writes.
  step = span('apply.syncedEntries');
  const synced = syncedEntryChange(state, draft, ctx.sourceSync?.collectionId);
  if (synced) throw new EngineError('VALIDATION_FAILED', `This ${synced}`);
  step();
  // An author the project names (a post's credit, a collection's default for new posts) stays in the directory (#4327):
  // a batch that removes one credits their posts elsewhere, whichever order its operations take, or is refused whole.
  // Names the project already had of authors it lacks (a hand edit) are left to validation to report.
  step = span('apply.authorReferences');
  const unnamed = newAuthorReferencesProblem(state, draft);
  if (unnamed) throw new EngineError('VALIDATION_FAILED', unnamed);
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
        : op.type === 'node.wrap' ||
            op.type === 'node.unwrap' ||
            op.type === 'node.removeKeepContent' ||
            op.type === 'instance.swapComponent'
          ? [{ owner: op.owner, i, type: op.type }]
          : // What a container held now renders as each placement's own content, through the design's new slot.
            op.type === 'component.containerToSlot'
            ? [{ owner: { kind: 'component', id: op.definitionId }, i, type: op.type }]
            : []
  );
  if (retagged.length) {
    const problem = batchTagProblem(
      state,
      draft,
      retagged.map(({ owner }) => owner)
    );
    // Named by the edit that retagged the node out of place (or built the design it is in), when one did; else it is
    // where the batch leaves it.
    const sameOwner = (o: unknown) =>
      !!o && typeof o === 'object' && (o as OwnerRef).kind === problem?.owner.kind && (o as OwnerRef).id === problem?.owner.id;
    // A design built whole is named only while no later operation of the batch edits it.
    const editedAfter = (i: number) =>
      ops.slice(i + 1).some((o) => {
        const r = o as { owner?: unknown; toOwner?: unknown; definitionId?: unknown };
        return (
          sameOwner(r.owner) ||
          sameOwner(r.toOwner) ||
          (typeof r.definitionId === 'string' && sameOwner({ kind: 'component', id: r.definitionId }))
        );
      });
    const by = problem
      ? retagged.findLast((r) => (r.nodeId === undefined ? !editedAfter(r.i) : r.nodeId === problem.nodeId) && sameOwner(r.owner))
      : undefined;
    // The node is named in details too, so a caller that built the design can point at the node it described.
    if (problem)
      throw new EngineError(
        'INVALID_ARGUMENT',
        ops.length > 1 && by ? `Operation ${by.i + 1} (${by.type}): ${problem.message}` : problem.message,
        { owner: problem.owner, nodeId: problem.nodeId }
      );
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
    if (added)
      throw new EngineError('INVALID_ARGUMENT', `${d.name}: ${added.message}`, {
        owner: { kind: 'component', id: d.id },
        ...(added.nodeId ? { nodeId: added.nodeId } : {})
      });
  }
  // A list connected to a collection, a collection loop or what its elements read that the batch leaves broken (its
  // collection removed, a field it reads retyped, the list property renamed) is refused, whichever operation did it.
  // Problems the project already had (a hand edit) are left for validation to report. Adding, describing or removing
  // assets changes no tree, list or collection, so a batch of only those skips the walk.
  step();
  step = span('apply.collectionSources');
  const sourcesAfter = ops.every((op) => op.type === 'asset.add' || op.type === 'asset.update' || op.type === 'asset.remove')
    ? []
    : collectionSourceProblems(draft);
  if (sourcesAfter.length) {
    const before = new Set(collectionSourceProblems(state).map((p) => p.key));
    const added = sourcesAfter.find((p) => !before.has(p.key));
    if (added)
      throw new EngineError('INVALID_ARGUMENT', `${added.label}: ${displayName(draft, added.node)} ${added.message}`, {
        owner: added.owner,
        nodeId: added.nodeId
      });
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
