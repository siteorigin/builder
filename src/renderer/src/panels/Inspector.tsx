import './Inspector.css';
import { axesOf, designLayers, designStyles, selectedVariants, selectedVariantStyles, startingVariants } from '@shared/variants';
import { structuralLooks, structuralResets } from '../lib/structural-styles';
import { propBindingSchema } from '@shared/bindings';
import { Children, Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRightLeft,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Code,
  Component,
  Copy,
  Ellipsis,
  Eye,
  FileCode2,
  FileText,
  Heading,
  House,
  Image as ImageIcon,
  Layers,
  Link as LinkIcon,
  List,
  MousePointerClick,
  Newspaper,
  Palette,
  PanelBottom,
  PanelTop,
  Pencil,
  Pilcrow,
  Shapes,
  Sparkles,
  Split,
  SquareDashed,
  Trash2,
  Unlink,
  Users,
  BookmarkPlus,
  Download,
  Repeat,
  CheckCheck,
  LayoutTemplate,
  Lock,
  LockOpen,
  ClipboardCopy
} from 'lucide-react';
import type { CopyOnlyGrant } from '@shared/api';
import type { ComponentDefinition, DividerNode, ElementNode, ElementRef, GraphNode, ImageNode, ImageValue, NodeTree, InstanceNode, LinkValue, ListItem, ListProp, OwnerRef, PageDoc, ProjectState, PropSchema, ResponsiveStyles, ScalarPropSchema, StyleScope, StyleState, StyleValue, TextNode } from '@shared/types';
import { DIVIDER_ICON, DIVIDER_SHAPES, isBinding, isCollectionLoop, isEntryBinding, isEntryListLoop, isRowLoop, isStateRef, parseStyleScopeKey, styleScopeKey } from '@shared/types';
import { followNote } from '@shared/site-name';
import { contentHiddenProps } from '@shared/hidden-fields';
import { isShellPart, showsPart, type ShellPart } from '@shared/page-shell';
import { englishLanguageName, shellLanguage, shellLanguageMark, shellLanguages, shellMarkFor, shellMarkOf, shownShellRoots } from '@shared/shell-languages';
import { pageParents, pageRows, pagesWithin, planRouteMove, routeLeaf } from '@shared/page-tree';
import { validateRoute } from '@shared/routes';
import { checkVideoValue, isVideoContract, videoFieldNotes } from '@shared/video';
import { MAP_PLACE_PROPS, isMapContract, mapFieldNotes, pastedMapProps, type MapPlaceProp } from '@shared/map';
import { embedFieldNotes, isEmbedContract } from '@shared/embed';
import { findEntry } from '@shared/collections';
import { entryQuery, listsEntries } from '@shared/entry-feed';
import { postAt, postShown } from '../lib/posts';
import { entryNounLower, isArticleCollection, isReadOnlyCollection, previewShowingNote } from '../lib/content';
import { activeWorkspace } from '../lib/workspace';
import { focusInspector, recoverInspectorFocus } from '../lib/inspector-focus';
import { SHOW_OWN_STYLE_EVENT } from '../lib/open-destination';
import { findField, revealField } from '../lib/field-reveal';
import { usePanelHidden } from '../lib/hideable';
import { MEDIA_QUERIES, STATE_WORDS, STYLE_BINDING_KINDS, cascadeStyles, columnLayoutPart, partStyleControls, placementStyleControls, scopeForWidth, styleSetFor } from '@shared/styles';
import { endPick, handOverShown, pickRef, previewPick, stylePreviewDecls } from '../lib/style-preview';
import { richTextToMarkdown, toRichText } from '@shared/richtext';
import { RichTextField } from '../components/RichTextField';
import { ContentLanguageContext, contentLanguageOf } from '../lib/content-language';
import type { EditOperation } from '@shared/ops';
import { isCarouselTrack } from '@generator/card-links';
import { effectiveTokens, isDraftPage } from '@generator/index';
import { staticHtmlReason, staticHtmlVerdict, staticPageModule } from '@generator/static-pages';
import { codePartImage, codePartImageProps, codePartLinkProps, type UnlinkedButton } from '@generator/checks';
import { catalogueComponent } from '@catalogue/index';
import { TURNSTILE_PROP, formFieldSettingsHidden, siteKeyTooLong, formFieldsAsSent, formKeyNote, formServiceSetup, isFormDefinition, namesFormFields, offersFormChoices, type FormServiceSetup } from '@shared/form-contract';
import { CHOICE_SOURCE_TYPES, takesChoiceSources } from '@shared/form-choice-sources';
import { FormChoiceSource } from './FormChoiceSource';
import { anchorCapable, codeImportantProps, displayName, entranceCapable, codeTakesOverrides, enclosingRepeatProp, getTree, instancesOf, itemLinkPairs, shellMenus } from '@engine/tree';
import { hoverPresetTarget } from '@engine/hover-presets';
import type { HoverPresetsAt } from './HoverPresets';
import { lockCommand, selectionLock, type SelectionLock } from '../lib/locks';
import type { TableEdit } from '@engine/table';
import { templateKindOf } from '@engine/storefront-templates';
import { stateActionRuns, wordsCapable } from '@engine/schema';
import { inferredRole, placementRole, type InsertRole } from '@engine/insert-role';
import { previewedState, studioChoices, studioVariants } from '../lib/studio';
import { codeParents, componentLineage, importedNote, overviewPlaces, showOverviewPlace } from '../lib/component-overview';
import { themeOriginLabel } from '../lib/theme-source';
import { listEditLabel } from '../lib/list-editor';
import { contentLabel, editLabel, fieldLabel, forLabel, refTo, styleLabel, styleWords, subjectWords } from '../lib/edit-label';
import { applyOps, applyWith, claimRefusals, commitOps, getState, renamePage, setState, toast, undoAction, useStore, type InspectorFocus, type PendingEdit } from '../store';
import { isRequiredRefusal } from '@shared/required';
import { CutTip } from '../components/CutTip';
import { quietFocus, Tooltip } from '../components/Tooltip';
import { DraftInput, Field, FieldHome, InfoTip, LockedFields, NoDraftCopies, openSection, Section as PanelSection, Segmented, SwitchRow, useMenu, type MenuItem } from '../components/ui';
import { contentMode } from '../lib/content-mode';
import { copyEditableListsOf, copyEditablePropsOf, copyEditableTablesOf, copyEditableText, copyGrant } from '../lib/copy-only';
import { StructuredDataFields, structuredSummary } from '../components/StructuredDataFields';
import { TEXT_LIMITS } from '@shared/text-limits';
import { itemStylesOf, liveItemStyles, placementItems, repeatedPartList } from '@shared/item-styles';
import { itemReachKey, reachByItem, showReach } from '../lib/item-reach';
import { designGridRef, isGridChild } from '../lib/grid-child';
import { TagField } from './TagField';
import { codePartTextProps } from '../../../shared/code-text';
import { countsLinks } from '@shared/link-count';
import { ContactMismatch, CountsLinks, credentialProp, FEED_QUERY_PICKS, FeedQueryField, FieldGroups, groupFields, ImageEditor, LinkEditor, PropField, ScalarField, IconPicker, useRevealedItem, type FeedQueryPick, type ListFill, type ListItemNote, type ListOp } from './PropEditors';
import { asCodeTakes } from '../lib/richtext';
import { StyleControls } from './StyleControls';
import { ConditionControls } from './ConditionControls';
import { ClickActionSection, OverlaySection, UiStateSection, overlayOffered } from './InteractionControls';
import { EntranceField, ImageEntranceField, StaggerSwitch, appearSummary } from './EntranceControls';
import { FormToolFields } from './FormToolFields';
import { isWebMcpForm, webMcpOn } from '@shared/webmcp';
import { useGroupStyleItems, useStyleCopyItems } from './StylePaste';
import { layerRef } from '../lib/layer-set';
import { useCopyPasteItems, type CopyPasteActions } from './CopyPaste';
import { copyComponent, copySelection, pasteFromMenu } from '../lib/clipboard';
import type { FocusImage } from './FocusEditor';
import { repeatAsListTarget } from '../lib/repeat-as-list';
import { turnIntoSlotItem, turnIntoSlotTarget } from '../lib/turn-into-slot';
import { editReach, emptyContentNote, emptyContentWays, placementReach, sharedReach, type SharedReach } from '../lib/component-reach';
import { slotOverviews } from '../lib/slot-overview';
import { editWithAiOffered, isRemoteShell } from '../lib/remote-session';
import { assetUrl, createComponentTarget, definitionView, isCodePart, ownerLabel, placedFeedRows, placedSlot, placementsOn, refLabel, resolveRef, shellPageNames, shellReach, shownOrDefault, throughPlacement, treeFor, withoutSlot } from '../lib/model';
import { enclosingGroup, partInInteractionGroup, withoutGroupStates } from '@shared/interaction-groups';
import { canDuplicate } from '../lib/duplicate-component';
import { isThemeCode } from '../lib/editable-copy';
import { cardToReturnTo } from '../lib/component-open';
import { carriesAcross, exportComponentFile, saveToLibrary } from '../lib/saved-components';
import { partDeletable } from '../lib/part-delete';
import { askAiAbout, askAiAboutComponent, asPlanned, deleteLayers, deletePart, deleteSelection, detachable, detachPlacement, duplicateLayers, followChange, groupCount, heldByLock, leaveStudioToEdit, liveGroup, openComponentStudio, openPost, openSiteStyles, planFor, planLayers, selectPage, setMode, showStudioVariant, structuralTarget, ungroupLayers, wrapLayers } from '../lib/actions';
import { wrapItems } from './WrapItems';
import { collectionLanguage, isLanguageCode, languageKey, linkClash, linkedGroup, lookAlikePages, pageLanguage, siteLanguage, translationPeers } from '@shared/languages';
import { translationReview } from '@shared/translation-review';
import { languageCodeFor } from './site-details';
import { hideAt, hideButtonOp, unlinkedAt, unlinkedField, unlinkedNote } from '../lib/unlinked';
import { teaserFieldNote } from '../lib/page-teasers';
import { searchSummary } from '../lib/sharing';
import type { SeoSubject } from '@shared/seo';
import { SeoInlineActions, subjectKey, useDocumentPreview, useTypedSeo } from './SeoPreview';
import { PageSearchFields } from './PageSearchFields';
import { PageAddressField } from '../components/PageAddressField';
import { pageAlive, pageUpdater, type PageUpd } from '../lib/page-settings';
import { defaultReach, designContent, designContentOp, forwardedBinding, propDefaultOp, reachText, type ContentField, type DesignContent } from '../lib/design-content';
import { pickImagesField, pickOperations, planChoice } from '../lib/gallery-picks';
import { footerCopyPlan } from '../lib/page-navigation';
import { followsPageOrder } from '@engine/header-order';
import { inheritsDefault } from '@engine/install';
import { contentModeRefusal } from '@engine/content-mode';
import { detailPlaces, placeNote } from '@engine/business-details';
import { FOLLOWING_MOVE_NOTE } from '../lib/header-menu-order';
import { HeaderMenuOrderSelect } from '../components/HeaderMenuOrder';
import { appliesLanded } from '../lib/pending';
import { DefaultTableField } from './DefaultTableField';
import { BindingControl, PartSection, PropertiesSection, SlotsSection, StyleTargetField, TableExposeControl, TagBindingControl, VariantsSection, styleVariant, useVariantStyle } from './ContractControls';
import { PlacedSlotsSection } from './PlacedSlotsSection';
import { LivePreview } from './InsertPanel';
import { EntryBoundNote, EntryFieldsSection } from './EntryFields';
import { FormEndpointPicks } from './FormEndpointPicks';
import { EntrySourceNote, ListSourceSwitch, LoopSourceControls, SectionSources } from './CollectionListControls';
import { connectedListItems } from '@generator/collection-loops';
import { entryAt, listSourceCollection } from '../lib/entry-source';
import { loopMembers } from '@engine/collection-sources';
import { formServiceHostWarning } from '@engine/website-forms';
import { sampleEntries } from '../lib/template-view';
import { MAX_PROPERTIES, isHeadingLevel, newStyleProperty, placementOrder, variantStylable, type StyleTarget } from '../lib/component-contract';
import { unkeptProp } from '@shared/draft-copies';

/**
 * The Inspector's sections that change only the site's design (its styles, a design's choices, columns, a page's
 * header and footer and language, a placement's component and advanced settings): Content mode (#2403) leaves them out.
 */
const DESIGN_SECTIONS: ReadonlySet<string> = new Set(['style', 'prim-style', 'part-style', 'def-style', 'design', 'columns', 'page-shell', 'page-language', 'component', 'advanced', 'prim-advanced']);

function Section(props: Parameters<typeof PanelSection>[0]) {
  const hidden = useStore((s) => !!props.id && DESIGN_SECTIONS.has(props.id) && contentMode(s.snapshot));
  return hidden ? null : <PanelSection {...props} />;
}

type Tokens = ReturnType<typeof effectiveTokens>;
type Tone = 'local' | 'shared' | 'definition';

/** Inspector sections are headings one level below the selection's name. */
const LEVEL = 4;

/** Under each contact form field's name: the key its answer is sent under, or the other fields sent under it too. */
function formKeyNotes(def: ComponentDefinition, value: unknown): ((item: ListItem, index: number) => ListItemNote | undefined) | undefined {
  if (value !== undefined && !Array.isArray(value)) return undefined;
  const fields = formFieldsAsSent(def, value);
  return (_item, i) => ({ field: 'name', ...formKeyNote(fields, i) });
}

/**
 * Under a contact form's service setting: how to get it from the service. A value entered that the service won't
 * take is flagged here, beside it; a setting still empty is said in the problems above the sections. An endpoint that
 * can be one of the site's own lists those it has, to pick (#1879), unless the form can't be changed here.
 */
function formServiceHint(service: FormServiceSetup, value: unknown, pick?: (route: string) => void): ReactNode {
  return (
    <>
      {!!String(value ?? '').trim() && service.problem && <span className="field-warning">{service.problem}</span>}
      {service.setup}
      {service.files && <span className="field-hint-note">{service.files}</span>}
      {service.projectEndpoints && pick && !isBinding(value) && <FormEndpointPicks value={value} onPick={pick} />}
    </>
  );
}

/** Under a form's Turnstile site key: where its secret key goes, and what is wrong with the one entered. */
/** A form's page after sending, with why a visitor without JavaScript never reaches it (#3684), under what it is for. */
function redirectHint(description: string | undefined, note: string): ReactNode {
  return (
    <>
      {description}
      <span className="field-hint-note">{note}</span>
    </>
  );
}

function turnstileHint({ setup, problem }: NonNullable<FormServiceSetup['turnstile']>): ReactNode {
  return (
    <>
      {problem && <span className="field-warning">{problem}</span>}
      {setup}
    </>
  );
}

/** A property choosing a heading's level (Heading 1 to 6): it sets the page outline, not the look. */
const HEADING_LEVEL_HINT = 'Sets the page outline screen readers use, not the look. Use Heading 1 for the page title only.';

/** What the inspector says at one field of a video, a map or an embed: an error replaces its description, a hint adds to it. */
type FieldNote = { hint?: string; error?: string };

/** A video, map or embed field's hint, when it has one. */
const fieldHint = (note: FieldNote | undefined) => note?.hint;

/**
 * Under the shared header's or footer's name and copyright line: whether it follows the site's name, which Site
 * details sets, and for a name of its own a way back to following it (#31).
 */
function siteNameHint(state: ProjectState, node: InstanceNode, prop: string, useSiteName: () => void): ReactNode | undefined {
  const note = followNote(state, node, prop);
  if (!note) return undefined;
  if (note.follows || prop !== 'siteName') return note.text;
  return (
    <>
      {note.text}{' '}
      <button type="button" className="link-btn" onClick={useSiteName}>
        Use the site name
      </button>
    </>
  );
}

const COPY_HEADER_MENU = 'Copy header menu to footer links';
const linkCount = (n: number) => `${n} link${n === 1 ? '' : 's'}`;

/**
 * Under the shared footer's links: copy the header menu's top-level links into them, replacing the footer's own, as
 * one step with an Undo (#575). None when the header has no links to copy.
 */
function footerCopyFill(state: ProjectState, footerId: string): ListFill | undefined {
  const plan = footerCopyPlan(state, footerId);
  if (!plan || plan.op.type !== 'instance.setProp') return undefined;
  const replaces = plan.replaces === 1 ? 'Replaces the link here.' : plan.replaces ? `Replaces the ${plan.replaces} links here.` : null;
  const fits = plan.left ? `Only the first ${plan.count} fit.` : null;
  return {
    id: `footer-links:${plan.op.nodeId}`,
    label: 'Copy from header menu',
    note: [replaces, fits].filter(Boolean).join(' ') || null,
    blocked: plan.matches ? 'These links already match the header menu.' : null,
    run: (refused) => copyHeaderMenuToFooter(refused, footerId)
  };
}

/** A copy on its way, by the opening of its project: asked for again there (from a list editor shown again
 *  meanwhile), it is the same copy. */
let copying: { key: string; run: Promise<void> } | null = null;
/** How long a copy waits for saves already on their way before it is planned without them (and refused, if they
 *  land first): a save that never answers does not hold it. */
const COPY_WAIT_MS = 5000;

/**
 * Copy the header menu into the footer's links. A row edit saved as the author left it for the button lands first;
 * the copy is then planned on the project as it is and applied only to it, and never to a project opened meanwhile.
 * A row's field that has refused its text by then keeps the rows as they are (see ListFill).
 */
function copyHeaderMenuToFooter(refused: () => boolean, footerId: string): Promise<void> {
  const key = `${getState().snapshot?.workspaceKey ?? ''}|${footerId}`;
  if (copying?.key === key) return copying.run;
  const run: Promise<void> = (async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([appliesLanded(), new Promise<void>((r) => (timer = setTimeout(r, COPY_WAIT_MS)))]);
    clearTimeout(timer);
    const now = getState().snapshot;
    if (!now || `${now.workspaceKey}|${footerId}` !== key || refused()) return;
    const plan = footerCopyPlan(now.state, footerId);
    if (!plan || plan.matches) return;
    const r = await commitOps([plan.op], COPY_HEADER_MENU, undefined, now.revision);
    if (!r || getState().snapshot?.workspaceKey !== r.workspaceKey) return;
    toast(`The footer now lists the header menu’s ${linkCount(plan.count)}.`, 'info', undoAction(r));
  })().finally(() => {
    if (copying?.run === run) copying = null;
  });
  copying = { key, run };
  return run;
}

function listOps(owner: OwnerRef, nodeId: string, prop: string, op: Exclude<ListOp, { kind: 'pick' }>): EditOperation {
  switch (op.kind) {
    case 'insert':
      return { type: 'instance.listInsert', owner, nodeId, prop, ...(op.item ? { item: op.item } : {}), ...(op.index !== undefined ? { index: op.index } : {}) };
    case 'remove':
      return { type: 'instance.listRemove', owner, nodeId, prop, itemId: op.itemId };
    case 'move':
      return { type: 'instance.listMove', owner, nodeId, prop, itemId: op.itemId, index: op.index };
    case 'field':
    case 'repair':
      return { type: 'instance.setProp', owner, nodeId, prop, itemId: op.itemId, field: op.field, value: op.value };
  }
}

/**
 * Apply a list edit. A field edit joins the same field's last edit (`coalesceKey`); a repair the inspector offered
 * is its own undo step under its own name, on the project revision it was planned against.
 */
/**
 * A placement's value for a property as the project holds it now, with that revision: read when an edit is built,
 * after the edits before it have landed, rather than as the panel last rendered it.
 */
function readProp(owner: OwnerRef, nodeId: string, prop: string): { value: unknown; revision: number } | undefined {
  const snap = getState().snapshot;
  const node = snap ? treeFor(snap.state, owner)?.nodes[nodeId] : undefined;
  if (!snap || node?.kind !== 'instance') return undefined;
  const schema = snap.state.components[node.definitionId]?.properties[prop];
  return { value: node.props[prop] ?? schema?.default, revision: snap.revision };
}

/** Whether a page, a node, or a list row is still in the project: text kept for a field that belongs to one that
 *  goes is dropped and offered to copy (see DraftInput's keepWhile and FieldHome). */
const nodeAlive = (owner: OwnerRef, id: string) => () => {
  const s = getState().snapshot?.state;
  return !!s && Object.hasOwn(treeFor(s, owner)?.nodes ?? {}, id);
};
/** A placement's property goes when its component no longer has it. */
const propAlive = (owner: OwnerRef, nodeId: string, prop: string) => () => {
  const s = getState().snapshot?.state;
  const node = s ? treeFor(s, owner)?.nodes[nodeId] : undefined;
  return node?.kind !== 'instance' || Object.hasOwn(s!.components[node.definitionId]?.properties ?? {}, prop);
};
/** One field of one row of a placement's list goes with the node, the list property, the row, or the field. */
const rowAlive = (owner: OwnerRef, nodeId: string, prop: string, itemId: string, field: string) => () => {
  const s = getState().snapshot?.state;
  const node = s ? treeFor(s, owner)?.nodes[nodeId] : undefined;
  if (!s || node?.kind !== 'instance') return false;
  const schema = s.components[node.definitionId]?.properties[prop];
  const list = node.props[prop] ?? schema?.default;
  return schema?.type === 'list' && Object.hasOwn(schema.fields, field) && Array.isArray(list) && list.some((x) => (x as ListItem | null)?.id === itemId);
};

/**
 * Add library images to a list in the order chosen, replacing the sample rows the author was shown, as one undo
 * step. It is planned against the project as it is now (see planChoice), and applies only to that revision, so
 * anything that lands in between refuses it and the picker stays open with the choice. Resolves to the rows it
 * added and how many it replaced, or null when nothing changed.
 */
async function applyPicks(owner: OwnerRef, nodeId: string, prop: string, op: Extract<ListOp, { kind: 'pick' }>): Promise<{ added: string[]; replaced: number } | null> {
  const snap = getState().snapshot;
  const node = snap ? treeFor(snap.state, owner)?.nodes[nodeId] : undefined;
  if (!snap || node?.kind !== 'instance') return null;
  const def = snap.state.components[node.definitionId];
  const schema = def?.properties[prop];
  const field = schema ? pickImagesField(def, prop, schema) : null;
  const value = node.props[prop] ?? schema?.default;
  if (schema?.type !== 'list' || !field || !Array.isArray(value)) return null;
  const plan = planChoice(schema, value as ListItem[], field, op.assetIds, op.replace, snap.state.assets.assets);
  if ('error' in plan) {
    toast(plan.error, 'error');
    return null;
  }
  const ops = pickOperations(owner, nodeId, prop, plan.steps);
  const results = await applyOps(ops, plan.label, undefined, snap.revision);
  if (!results) return null;
  const added = ops.flatMap((o, i) => (o.type === 'instance.listInsert' && typeof results[i]?.itemId === 'string' ? [results[i].itemId as string] : []));
  return { added, replaced: plan.steps.filter((st) => st.kind === 'remove').length };
}

function applyListOp(owner: OwnerRef, nodeId: string, prop: string, op: ListOp, label: string, coalesceKey?: string, everywhere = false) {
  if (op.kind === 'pick') return applyPicks(owner, nodeId, prop, op);
  if (op.kind === 'repair') return applyOps([listOps(owner, nodeId, prop, op)], op.label, undefined, op.revision);
  // History and Undo name the row and what was done to it; `label` is the fallback when the project can't say.
  const snap = getState().snapshot;
  const named = snap ? listEditLabel(snap.state, owner, nodeId, prop, op, label, everywhere) : label;
  // A removed row is said in a notice with Undo beside it, as removing a style, font or asset is.
  if (op.kind === 'remove')
    return commitOps([listOps(owner, nodeId, prop, op)], named).then((r) => {
      if (r?.ok && op.title) toast(`Removed ${op.title}.`, 'info', undoAction(r));
      return r ? (r.results ?? []) : null;
    });
  return applyWith(op.kind === 'field' ? op.edit : undefined, [listOps(owner, nodeId, prop, op)], named, op.kind === 'field' ? coalesceKey : undefined);
}

/**
 * Apply one table edit by row and column ID. Typing in one cell (or one column's name) joins that cell's last edit;
 * adding, removing and moving rows or columns are each their own undo step.
 */
function applyTableEdit(owner: OwnerRef, nodeId: string, prop: string, edit: TableEdit, label: string): Promise<boolean> {
  const at = `${owner.kind}:${owner.id}:${nodeId}:${prop}`;
  const coalesceKey = edit.action === 'setCell' ? `${at}:${edit.rowId}:${edit.columnId}` : edit.action === 'renameColumn' ? `${at}:column:${edit.columnId}` : undefined;
  return applyOps([{ type: 'instance.editTable', owner, nodeId, prop, ...edit }], label, coalesceKey).then((r) => r !== null);
}


/**
 * A style edit's history key: changes to one property in a row merge into one Undo step. A focal point is the
 * exception: each drag, typed value or Center is its own step, so Undo goes back one drag at a time.
 */
const styleKey = (property: string, key: string) => (property === 'objectPosition' ? undefined : key);
/** A style change's size or container width, and its interactive state (hover, focus, pressed) when it is for one. */
const styleAt = (scope: StyleScope, inState?: StyleState) => (inState ? { scope, state: inState } : { scope });
/** Set while a code part's style is being sent, so a held step it sends ahead of it shows nothing over it. */
let codeStyleSending = false;
/**
 * A design's rules on one of its nodes as its stylesheet writes them: without the group states no group of the design
 * around that node shows (see interaction-groups), so a dormant one never reads as what a placement starts from.
 */
const shownDesign = (def: ComponentDefinition, nodeId: string, styles: ResponsiveStyles | undefined) => (enclosingGroup(def.tree, nodeId) !== null ? styles : withoutGroupStates(styles));
const shownLayers = <L extends { styles?: ResponsiveStyles }>(def: ComponentDefinition, nodeId: string, layers: L[]): L[] =>
  enclosingGroup(def.tree, nodeId) !== null ? layers : layers.map((l) => ({ ...l, styles: withoutGroupStates(l.styles) }));
/** Whether an interaction group encloses a node of a document, so the node's group states can show. */
const inGroupAt = (state: ProjectState, owner: OwnerRef, nodeId: string) => enclosingGroup(treeFor(state, owner), nodeId) !== null;
/**
 * The resets a Style section asks for, as one step: every change at a size (or at every size), or only the changes
 * of some interactive states there.
 */
function styleResets(op: Omit<Extract<EditOperation, { type: 'node.resetStyles' }>, 'scope' | 'state'>, scope?: StyleScope, states?: StyleState[]): EditOperation[] {
  return states?.length ? states.map((st) => ({ ...op, scope, state: st })) : [{ ...op, scope }];
}
/** A reset's name: `words`, or with only some states reset, which ones ("Reset hover and focus styles"). */
const RESET_STATE_WORDS: Record<StyleState, string> = { groupHover: 'group hover', groupFocus: 'group focus', hover: 'hover', selected: 'selected', focus: 'focus', active: 'active' };
const resetWords = (words: string, states?: StyleState[]) => {
  const names = (states ?? []).map((st) => RESET_STATE_WORDS[st]);
  return names.length ? `Reset ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]} styles` : words;
};

/** Where the preview serves pictures from, once it is running. */
const useDevUrl = () => useStore((s) => (s.runtime.state === 'ready' ? s.runtime.url : null));

/** An image as the page shows it, a repeated item's field default included (`shownOrDefault`). */
const shownImage = shownOrDefault;

/**
 * The picture an image shows, for choosing its focal point, with the style rules under its own. `value` is the
 * image as the page shows it (`shownValue`), undefined when that can't be told; `unknown` then says why.
 */
function focusImage(state: ProjectState, devUrl: string | null, value: unknown, below: FocusImage['below'], unknown: string, own?: ResponsiveStyles): FocusImage {
  if (value === undefined || isBinding(value)) return { src: null, below, own, missing: unknown };
  const assetId = (value as ImageValue | null)?.assetId;
  const asset = assetId && Object.hasOwn(state.assets.assets, assetId) ? state.assets.assets[assetId] : undefined;
  if (!asset) return { src: null, below, own, missing: 'No picture is chosen yet.' };
  return { src: assetUrl(devUrl, asset.file), width: asset.width, height: asset.height, below, own };
}

/**
 * What a single item shows under its own styles: the part's design, then the placement's shared changes, which win
 * over the design at every size (a shared all-sizes value beats the design's phone value). Cascaded the way the
 * stylesheet writes them, so each size carries the whole cascade.
 */
function sharedPartStyles(def: ComponentDefinition, nodeId: string, inst: InstanceNode, partId: string): ResponsiveStyles {
  const design = designLayers(def, nodeId, inst.variants);
  // The shared rule shows again what the node's own styles or its selected options hide, as the stylesheet writes it.
  return cascadeStyles([...design, { styles: inst.overrides?.[partId], strength: 3, wideColumns: true, unhides: design.map((l) => l.styles) }]);
}

/** The selection one level up: the component a part belongs to (what Escape selects). */
function parentOf(sel: ElementRef): ElementRef {
  return { owner: sel.owner, instancePath: sel.instancePath.slice(0, -1), nodeId: sel.instancePath[sel.instancePath.length - 1] };
}

/**
 * Select a list's component, open its Content and land in that list: on one row (expanded when `expand`), or
 * on its Add button when the list is empty.
 */
function openList(parent: ElementRef, listProp: string, rowId: string | undefined, expand: boolean) {
  setState({ selection: parent });
  setTimeout(() => {
    openSection('content');
    setTimeout(() => {
      const list = document.querySelector<HTMLElement>(`#dock-panel-inspect [data-list="${CSS.escape(listProp)}"]`);
      const head = rowId ? list?.querySelector<HTMLElement>(`#list-head-${CSS.escape(rowId)}`) : null;
      if (head && expand && head.getAttribute('aria-expanded') !== 'true') head.click();
      (head ?? list?.querySelector<HTMLElement>('.insp-add'))?.focus({ preventScroll: false });
    }, 250);
  }, 50);
}

/** How long an "Open in inspector" request waits for its component's Inspector, and then for the field to show. */
const REVEAL_MS = 5000;
const REVEAL_FIELD_MS = 1000;

/**
 * Take an "Open in inspector" request meant for this component: open Content (the list item opens through
 * `reveal`), then reveal the field once it shows. The request is used once, found or not.
 */
function useFieldReveal(selection: ElementRef, section = 'content'): InspectorFocus | null {
  const req = useStore((s) => {
    const f = s.inspectorFocus;
    const here = f && f.owner.kind === selection.owner.kind && f.owner.id === selection.owner.id && f.nodeId === selection.nodeId;
    return here && !selection.instancePath.length && !selection.partId && f.opening === s.snapshot?.workspaceKey ? f : null;
  });
  useEffect(() => {
    if (!req) return;
    const done = () => {
      if (getState().inspectorFocus?.seq === req.seq) setState({ inspectorFocus: null });
    };
    // Too late: the author has moved on since asking for it.
    if (Date.now() - req.at > REVEAL_MS) return done();
    openSection(section, { scroll: false });
    const until = Date.now() + REVEAL_FIELD_MS;
    let frame = 0;
    const step = () => {
      const el = findField(document.getElementById('dock-panel-inspect'), req);
      if (el) {
        revealField(el, req.control);
        done();
      } else if (Date.now() < until) frame = requestAnimationFrame(step);
      else {
        // It was there when the button was pressed, and has gone since (or is not shown here): say so, with focus in
        // the Inspector rather than nowhere.
        done();
        toast(`${req.label} is no longer in the Inspector.`, 'info');
        if (!document.activeElement || document.activeElement === document.body) focusInspector(0);
      }
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [req?.seq]); // eslint-disable-line react-hooks/exhaustive-deps
  return req;
}

/** Number of style values set across sizes. */
function countStyles(styles: ResponsiveStyles | undefined): number {
  return Object.values(styles ?? {}).reduce((n, sc) => n + Object.keys(sc ?? {}).length, 0);
}
const changes = (n: number) => `${n} change${n === 1 ? '' : 's'}`;


/** The nearest repeat enclosing a node in a definition tree, if any. */
const enclosingRepeat = enclosingRepeatProp;

const focusName = () => requestAnimationFrame(() => requestAnimationFrame(() => { const name = document.querySelector<HTMLElement>('#dock-panel-inspect .insp-name h3'); if (name) quietFocus(name); }));

/** Change the selection from inside the Inspector, then put focus on the new selection's name. */
function selectAndFocus(ref: ElementRef) {
  setState({ selection: ref });
  focusName();
}

/** Leave Edit everywhere for the page it was entered from; focus lands on that page's name, not the body. */
const doneEditing = () => {
  const dm = useStore.getState().definitionMode;
  if (!dm) return;
  // Entered from a card in the Components tab (#3470), focus goes back to that card.
  const card = dm.studio ? cardToReturnTo(dm.definitionId) : null;
  if (dm.studio) leaveStudioToEdit();
  else setState({ definitionMode: null, pageId: dm.returnPageId, selection: null });
  if (card) requestAnimationFrame(() => card.isConnected && card.focus());
  else focusName();
};

/** What kind of basic element a node is, in words and as an icon. */
function elementKind(node: GraphNode): { name: string; icon: ReactNode } {
  switch (node.kind) {
    case 'text':
      if (node.rich) return { name: 'Rich text', icon: <Pilcrow /> };
      if (typeof node.tag === 'string' && /^h[1-6]$/.test(node.tag)) return { name: 'Heading', icon: <Heading /> };
      return node.tag === 'p' ? { name: 'Paragraph', icon: <Pilcrow /> } : { name: 'Text', icon: <Pilcrow /> };
    case 'image':
      return { name: 'Image', icon: <ImageIcon /> };
    case 'link':
      return node.appearance === 'primary' || node.appearance === 'secondary' ? { name: 'Button', icon: <MousePointerClick /> } : { name: 'Link', icon: <LinkIcon /> };
    case 'icon':
      return { name: 'Icon', icon: <Shapes /> };
    case 'element':
      return { name: 'Container', icon: <SquareDashed /> };
    default:
      return { name: 'Element', icon: <SquareDashed /> };
  }
}

/**
 * The Inspector, with one status line that outlives every selection's panel: problems a selection brings are said
 * through it as the selection arrives.
 */
/**
 * A project component's property on a placement (#2831): the field, and under it whether the placement shows the
 * component's default (and follows it when it changes) or a value set here, which Reset gives up.
 */
function PropDefaultState({ own, label, reset, children }: { own: boolean; label: string; reset?: () => void; children: ReactNode }) {
  return (
    <div className="insp-prop-default">
      {children}
      <div className="insp-prop-default-state field-hint" data-default-state={own ? 'own' : 'default'}>
        <span>{own ? 'Set on this placement.' : 'Uses the component’s default.'}</span>
        {own && reset && (
          <button type="button" className="btn btn-sm insp-inline-btn" aria-label={`Reset to default: ${label}`} onClick={reset}>
            Reset to default
          </button>
        )}
      </div>
    </div>
  );
}

export function Inspector() {
  useFocusRecovery();
  return (
    <>
      <p id="insp-announce" className="sr-only" role="status" aria-live="polite" />
      <ContentLanguageScope>
        <InspectorBody />
      </ContentLanguageScope>
    </>
  );
}

/**
 * The language of what the Inspector shows (the selection's page or header version, or the page shown), so its prose
 * fields are typed in it: Arabic copy runs right to left beside the right-to-left canvas (#2215).
 */
function ContentLanguageScope({ children }: { children: ReactNode }) {
  const state = useStore((s) => s.snapshot?.state);
  const selection = useStore((s) => s.selection);
  const pageId = useStore((s) => s.pageId);
  const everywhere = useStore((s) => !!s.definitionMode);
  const content = state ? contentLanguageOf(state, selection, pageId, everywhere) : null;
  const lang = content?.lang;
  const dir = content?.dir;
  const value = useMemo(() => (lang && dir ? { lang, dir } : null), [lang, dir]);
  return <ContentLanguageContext.Provider value={value}>{children}</ContentLanguageContext.Provider>;
}

/** Focus taken out of the Inspector with its control goes to the selection's name (lib/inspector-focus). */
function useFocusRecovery() {
  useEffect(() => {
    const panel = document.getElementById('dock-panel-inspect');
    return panel ? recoverInspectorFocus(panel) : undefined;
  }, []);
}

function InspectorBody() {
  const snap = useStore((s) => s.snapshot);
  // Text handed to a page's settings from elsewhere (an inline rename too long to save) is shown by them afresh.
  const handoff = useStore((s) => s.keptHandoff);
  const selection = useStore((s) => s.selection);
  const pageId = useStore((s) => s.pageId);
  const definitionMode = useStore((s) => s.definitionMode);
  const templateMode = useStore((s) => s.templateMode);
  const workspace = useStore(activeWorkspace);
  const tokens = useMemo(() => (snap ? effectiveTokens(snap.state) : []), [snap?.state.tokens, snap?.state.site.themeId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!snap) return null;
  const st = snap.state;
  // The SEO view, Site settings and the post writer cover the canvas and edit what they show themselves: nothing here is
  // theirs, nor the page or selection under them (#700, #2894, #578). The dock steps aside for them (#2899); shown anyway,
  // it says so in a line.
  if (workspace === 'seo' || workspace === 'site' || workspace === 'write') return <WorkspaceNote workspace={workspace} />;
  // A post previewed is on the canvas: the post, or where a visitor went on to, never the page under it.
  if (workspace) return <PostOverview state={st} />;
  // A live session's copy editor (#1318) is shown only what it can change: the words and pictures of what is selected.
  const grant = copyGrant(snap);
  if (grant) return <CopyInspector key={`${snap.workspaceKey}:${selection ? JSON.stringify(selection) : `page:${pageId}`}`} state={st} grant={grant} selection={selection} pageId={pageId} reason={snap.readOnly!.reason} />;
  const editingDef = definitionMode ? st.components[definitionMode.definitionId] : undefined;
  // While editing a component everywhere, every route (canvas, Layers, nothing selected) shows that component.
  const throughPlacement = !!selection && selection.instancePath.length > 0 && (() => {
    const inst = resolveRef(st, { owner: selection.owner, instancePath: [], nodeId: selection.instancePath[0] }).node;
    return inst?.kind === 'instance' && inst.definitionId === editingDef?.id;
  })();
  if (editingDef && (!selection || (selection.owner.kind === 'component' && selection.owner.id === editingDef.id) || !throughPlacement)) {
    // Outside picks (another section) show the overview: the mode edits this component only. A part of a component
    // placed in the design (its row in Layers) shows that part, as this design sets it.
    const view = definitionView(st, editingDef.id, selection);
    return (
      <div className="panel-body insp" key={selection ? JSON.stringify(selection) : `def-overview:${editingDef.id}`}>
        {view.kind === 'node' ? (
          <DefinitionNodeInspector state={st} def={editingDef} node={view.node} tokens={tokens} />
        ) : view.kind === 'nested-part' ? (
          <PartInspector state={st} selection={selection!} tokens={tokens} everywhere={editingDef} />
        ) : (
          <DefinitionOverview state={st} def={editingDef} />
        )}
      </div>
    );
  }
  // A collection's layout with nothing selected: what it is, the entry it is shown on, and the way back.
  if (!selection && templateMode && st.collections[templateMode.collectionId])
    return (
      <div className="panel-body insp" key={`layout:${templateMode.collectionId}`}>
        <LayoutOverview state={st} collectionId={templateMode.collectionId} entryId={templateMode.entryId} archive={!!templateMode.archive} />
      </div>
    );
  // Keyed by page: fields being typed in belong to their page, never to the one shown after it.
  if (!selection) return pageId ? <PageSettings key={`${pageId}:${handoff}`} page={st.pages[pageId]} state={st} /> : null;
  const r = resolveRef(st, selection);
  // A part a code component's author marked: the code has no nodes, so the part is named by its contract alone.
  // Locked, or inside a locked section (#2404): what it is shows, unchangeable, under the way to unlock it.
  const lock = selectionLock(st, selection);
  if (!r.node && isCodePart(st, selection))
    return (
      <div className="panel-body insp" key={JSON.stringify(selection)}>
        {lock && <LockNotice state={st} selection={selection} lock={lock} />}
        <div className={lock ? 'insp-locked' : 'insp-open'} inert={!!lock || undefined}>
          <CodePartInspector state={st} selection={selection} tokens={tokens} />
        </div>
      </div>
    );
  if (!r.node)
    return (
      <div className="empty-insp">
        <MousePointerClick />
        <span>The selected element no longer exists.</span>
      </div>
    );
  // A slot picked on the canvas by its empty box: what it is for, and its placement a click away (#652).
  const slot = placedSlot(st, selection);
  if (slot)
    return (
      <div className="panel-body insp" key={JSON.stringify(selection)}>
        <SlotInspector label={slot.label} description={slot.def.slots?.[slot.slot]?.description} placement={withoutSlot(selection)} placementName={refLabel(st, withoutSlot(selection))} />
      </div>
    );
  // Deeper inside the placement being edited (a component nested in it): stay in the design's own view.
  if (editingDef && throughPlacement && selection.instancePath.length > 1)
    return (
      <div className="panel-body insp" key={JSON.stringify(selection)}>
        <DefinitionOverview state={st} def={editingDef} nested />
      </div>
    );
  return (
    <div className="panel-body insp" key={JSON.stringify(selection)}>
      {lock && <LockNotice state={st} selection={selection} lock={lock} />}
      <div className={lock ? 'insp-locked' : 'insp-open'} inert={!!lock || undefined}>
        {definitionMode && selection.instancePath.length === 1 && r.def?.id === definitionMode.definitionId ? (
          <DefinitionNodeInspector state={st} def={r.def} node={r.node} tokens={tokens} />
        ) : !selection.instancePath.length && r.node.kind === 'instance' ? (
          <InstanceInspector state={st} owner={selection.owner} node={r.node} tokens={tokens} selection={selection} />
        ) : selection.instancePath.length ? (
          <PartInspector state={st} selection={selection} tokens={tokens} />
        ) : (
          <PrimitiveInspector state={st} owner={selection.owner} node={r.node} tokens={tokens} selection={selection} />
        )}
      </div>
    </div>
  );
}

/** Says the selection is locked (#2404), by its own lock or the section it sits in, with the one change it takes. */
function LockNotice({ state, selection, lock }: { state: ProjectState; selection: ElementRef; lock: SelectionLock }) {
  const cmd = lockCommand(state, selection);
  const name = displayName(state, lock.node);
  return (
    <div className="scope-note info blocked-note insp-lock" role="status">
      <Lock aria-hidden="true" />
      <span>
        {lock.own ? 'Locked: it can’t be changed, moved or deleted until it is unlocked.' : `Inside “${name}”, which is locked: nothing in it can be changed until it is unlocked.`}{' '}
        {cmd?.locked && (
          <button type="button" className="btn btn-sm insp-inline-btn" onClick={() => void cmd.run()}>
            <LockOpen aria-hidden="true" /> {lock.own ? 'Unlock' : `Unlock “${name}”`}
          </button>
        )}
      </span>
    </div>
  );
}

/**
 * The Inspector of a live session's copy editor (#1318): the words of a page's own text element, or the copy and
 * pictures of a component placed on a page that the host lets a copy editor change, and nothing else. A part picked
 * inside a placement shows its placement's. With nothing selected, the page's search title and description (#2187).
 * While editing is paused the fields stay, locked, with why.
 */
function CopyInspector({ state, grant, selection, pageId, reason }: { state: ProjectState; grant: CopyOnlyGrant; selection: ElementRef | null; pageId: string | null; reason: string }) {
  // Inside a component placed on a page, what a copy editor can change is its placement's own.
  const ref = selection && selection.owner.kind === 'page' && selection.instancePath.length ? { owner: selection.owner, instancePath: [], nodeId: selection.instancePath[0] } : selection;
  const node = ref && !ref.slot ? resolveRef(state, ref).node : undefined;
  const props = ref && node?.kind === 'instance' ? copyEditablePropsOf(state, grant, ref) : [];
  const tables = ref && node?.kind === 'instance' ? copyEditableTablesOf(state, grant, ref) : [];
  const lists = ref && node?.kind === 'instance' ? copyEditableListsOf(state, grant, ref) : [];
  const text = !!ref && node?.kind === 'text' && copyEditableText(state, ref);
  const note = grant.paused ? <p className="insp-note">{reason}</p> : null;
  const page = !ref && pageId && Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  if (page)
    return (
      <div className="panel-body insp">
        <Header title={page.title} kind="Page · copy editing" icon={<FileText />} />
        {note}
        <LockedFields value={grant.paused}>
          <Section title="Search & sharing" id="page-seo" level={LEVEL} scope={searchSummary(page)}>
            <PageSearchSettings page={page} state={state} draft={isDraftPage(state, page)} upd={pageUpdater(page)} />
          </Section>
        </LockedFields>
        <p className="faint insp-note">Select text or a section on the page to change its words and pictures. Everything else is the host’s to change.</p>
      </div>
    );
  if (!ref || !node)
    return (
      <div className="panel-body insp">
        <div className="empty-insp">
          <MousePointerClick />
          <span>Select text or a section on the page to change its words and pictures. Everything else is the host’s to change.</span>
        </div>
        {note}
      </div>
    );
  const title = refLabel(state, ref);
  const def = node.kind === 'instance' ? state.components[node.definitionId] : undefined;
  return (
    <div className="panel-body insp">
      <Header title={title} kind={def ? `${def.name} · copy editing` : `${elementKind(node).name} · copy editing`} icon={def ? <Component /> : elementKind(node).icon} />
      {note}
      <LockedFields value={grant.paused}>
        <Section title="Content" id="copy-content" level={LEVEL}>
          {text && node.kind === 'text' ? <CopyTextField state={state} owner={ref.owner} node={node} /> : null}
          {node.kind === 'instance' && def && (props.length || tables.length) ? <CopyPropFields state={state} owner={ref.owner} node={node} def={def} props={props} tables={tables} /> : null}
          {node.kind === 'instance' && def && lists.length ? <CopyListFields state={state} owner={ref.owner} node={node} def={def} lists={lists} /> : null}
          {!text && !props.length && !tables.length && !lists.length && <p className="faint insp-note">Only the host can change this. As a copy editor, you change the words of the text on the site’s pages, and the copy and pictures of the sections the host lets you.</p>}
        </Section>
      </LockedFields>
      {/* The collections the section shows, and the entry a card shows, are written in Content, which a copy editor has (#3018). */}
      {selection?.itemPath?.length ? <EntrySourceNote state={state} selection={selection} /> : null}
      <SectionSources state={state} owner={ref.owner} node={node} />
    </div>
  );
}

/** A page's own text element's words, as a copy editor types them in the Inspector. */
function CopyTextField({ state, owner, node }: { state: ProjectState; owner: OwnerRef; node: TextNode }) {
  const content = (value: unknown, edit?: PendingEdit) => void applyWith(edit, [{ type: 'node.setContent', owner, nodeId: node.id, field: 'text', value }], contentLabel(state, 'text', refTo(owner, node.id)), `${node.id}:text`);
  return (
    <div data-field="text">
      <FieldHome root={`${owner.kind}:${owner.id}:${node.id}`} alive={nodeAlive(owner, node.id)}>
        {node.rich ? (
          <Field label="Text" hint="Or double-click the text on the page to edit it there." controlId={`${node.id}-copy-text`}>
            <RichTextField id={`${node.id}-copy-text`} value={richTextToMarkdown(toRichText(node.text), state.pages)} onCommit={(v, edit) => content(v, edit)} pages={state.pages} copyOnly />
          </Field>
        ) : (
          <Field label="Text" hint="Or double-click the text on the page to edit it there.">
            <DraftInput prose multiline rows={2} recover={`${owner.kind}:${owner.id}:${node.id}|text`} value={String(node.text)} onCommit={(v) => content(v)} />
          </Field>
        )}
      </FieldHome>
    </div>
  );
}

/**
 * The copy and pictures of a placement that the host lets a copy editor change, each a whole property, and the tables
 * whose cells' words and columns' names it may change one at a time (#3458), in the design's order.
 */
function CopyPropFields({ state, owner, node, def, props, tables }: { state: ProjectState; owner: OwnerRef; node: InstanceNode; def: ComponentDefinition; props: string[]; tables: string[] }) {
  const here = refTo(owner, node.id);
  const { claim, refused } = useFieldRefusals(`${owner.kind}:${owner.id}:${node.id}`);
  const set = (prop: string, value: unknown, edit?: PendingEdit) => applyWith(edit, [{ type: 'instance.setProp', owner, nodeId: node.id, prop, value }], fieldLabel(state, def.properties[prop]?.label ?? prop, here), `${node.id}:${prop}`);
  const shown = Object.keys(def.properties).filter((key) => props.includes(key) || tables.includes(key));
  return (
    <FieldHome root={`${owner.kind}:${owner.id}:${node.id}`} alive={nodeAlive(owner, node.id)}>
      {shown.map((key) => {
        const schema = def.properties[key];
        // Named by its property, as a placement's own Content names it, so Find and replace's Open lands on it.
        return (
          <div key={key} data-field={key}>
            <CountsLinks.Provider value={countsLinks(def)}>
            <PropField
              name={key}
              schema={schema}
              value={node.props[key] ?? schema.default}
              onChange={(v, edit) => claim(key, {}, () => set(key, v, edit))}
              onList={() => undefined}
              onTable={tables.includes(key) ? (edit) => claim(key, {}, () => applyTableEdit(owner, node.id, key, edit, fieldLabel(state, schema.label, here))) : async () => false}
              read={() => readProp(owner, node.id, key)}
              alive={propAlive(owner, node.id, key)}
              refused={refused(key)}
              state={state}
              typedAt={def.kind === 'code' ? here : undefined}
              copyOnly
            />
            </CountsLinks.Provider>
          </div>
        );
      })}
    </FieldHome>
  );
}

/**
 * The copy and pictures of the items of a placement's lists that the host lets a copy editor change (#2191): each item
 * in the list's order, under its name, with only those fields. The list keeps its items: none is added, removed or
 * moved here. Laid out as findField reads a list item's field, so Find and replace's Open and a double-click on the
 * page land on it.
 */
function CopyListFields({ state, owner, node, def, lists }: { state: ProjectState; owner: OwnerRef; node: InstanceNode; def: ComponentDefinition; lists: { prop: string; fields: string[] }[] }) {
  const here = refTo(owner, node.id);
  const { claim, refused } = useFieldRefusals(`${owner.kind}:${owner.id}:${node.id}`);
  return (
    <FieldHome root={`${owner.kind}:${owner.id}:${node.id}`} alive={nodeAlive(owner, node.id)}>
      {lists.map(({ prop, fields }) => {
        const schema = asCodeTakes(state, def, prop, def.properties[prop] as ListProp);
        const items = (Array.isArray(node.props[prop]) ? node.props[prop] : schema.default) as ListItem[];
        return (
          <div key={prop} data-field={prop} className="copy-list">
            <p className="copy-list-title">{schema.label}</p>
            {items.map((item, i) => (
              <div key={item.id} id={`list-item-${item.id}`} className="insp-group" role="group" aria-label={`${schema.itemLabel} ${i + 1}`}>
                <p className="copy-list-item-title faint">{itemTitle(def, items, prop, item.id).replace(/^./, (c) => c.toUpperCase())}</p>
                <FieldHome part={`prop:${prop}`} alive={propAlive(owner, node.id, prop)}>
                  {fields.map((field) => {
                    const f = schema.fields[field];
                    const value = Object.hasOwn(item, field) ? item[field] : f.default;
                    // A picture is replaced from the library, never added: an item without one has none to change.
                    const id = f.type === 'image' ? (value as ImageValue | null)?.assetId : undefined;
                    if (f.type === 'image' && !(typeof id === 'string' && Object.hasOwn(state.assets.assets, id) && state.assets.assets[id].kind === 'image')) return null;
                    const at = { itemId: item.id, field };
                    const set = (value: unknown, edit?: PendingEdit) => claim(prop, at, () => applyListOp(owner, node.id, prop, { kind: 'field', itemId: item.id, field, value, edit }, fieldLabel(state, schema.label, here), `${node.id}:${prop}:${item.id}:${field}`));
                    return (
                      <div key={field} data-field={field}>
                        <FieldHome part={`item:${item.id}:${field}`} alive={rowAlive(owner, node.id, prop, item.id, field)}>
                          <CountsLinks.Provider value={countsLinks(def)}>
                          <ScalarField schema={f} value={value} state={state} onChange={set} copyOnly {...(refused(prop)(at) ? { error: refused(prop)(at) } : {})} />
                          </CountsLinks.Provider>
                        </FieldHome>
                      </div>
                    );
                  })}
                </FieldHome>
              </div>
            ))}
          </div>
        );
      })}
    </FieldHome>
  );
}

/**
 * A slot of a placement, picked by its empty box (#652). It has no settings or styles of its own: what is clicked in
 * Insert, or dragged onto it, goes in it. Its placement's own settings are one click away.
 */
function SlotInspector({ label, description, placement, placementName }: { label: string; description?: string; placement: ElementRef; placementName: string }) {
  return (
    <>
      <Header
        title={label}
        icon={<SquareDashed />}
        kind={
          <>
            Place for content in{' '}
            <Tooltip state="Select the whole component" shortcut="stepOut">
              <button className="link-btn" onClick={() => selectAndFocus(placement)}>
                {placementName}
              </button>
            </Tooltip>
          </>
        }
      />
      {description?.trim() ? <p className="insp-note">{description.trim()}</p> : null}
      <p className="insp-note muted">Click an element or component in Insert, or drag one onto this place, to put it here.</p>
    </>
  );
}

/**
 * Sticky inspector header, the same anatomy for every selection: a kind tile, the name, what kind of thing it
 * is, then who a change affects. Commands for the selection sit at the right of the name.
 */
function Header({ title, kind, icon, tone = 'local', actions, children }: { title: string; kind: ReactNode; icon: ReactNode; tone?: Tone; actions?: ReactNode; children?: ReactNode }) {
  // The name takes focus (not a tab stop) when an Inspector link changes the selection, so focus stays here.
  // Keyboard focus scrolls fields clear of this header at whatever height it wraps to.
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    const body = el?.closest<HTMLElement>('.panel-body');
    if (!el || !body) return;
    // Written only when the height changes. The style controls measure this header for their own allowance.
    const ro = new ResizeObserver(() => {
      // Room for the label above a focused field as well as the field.
      const h = `${Math.ceil(el.offsetHeight) + 32}px`;
      if (body.style.getPropertyValue('--insp-head-h') !== h) body.style.setProperty('--insp-head-h', h);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div className="insp-head insp-sel" ref={ref}>
      <div className="insp-id">
        <span className={`insp-kind ${tone}`} aria-hidden="true">
          {icon}
        </span>
        <div className="insp-name">
          <CutTip text={title}>
            <h3 tabIndex={-1}>{title}</h3>
          </CutTip>
          <span className="insp-kind-label">{kind}</span>
        </div>
        {actions && <div className="insp-actions">{actions}</div>}
      </div>
      {children}
    </div>
  );
}

/** One line saying who a change affects. Ordinary page-only edits stay quiet; shared and definition scopes keep their hue. */
function Scope({ tone, icon, children, aside }: { tone: Tone; icon: ReactNode; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className={`insp-scope ${tone}`}>
      {icon}
      <span className="grow">{children}</span>
      {aside}
    </div>
  );
}

/**
 * Setup problems that stop something working on the site, between the header and the sections, so a closed Content
 * can't hide them. The strip is always mounted, so a problem that appears while the panel is open is announced.
 */
function Problems({ children }: { children: ReactNode }) {
  const rows = Children.toArray(children);
  const [all, setAll] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const said = useRef<string | null>(null);
  // Said through the Inspector's lasting status line, so a problem is heard when its selection arrives, not only
  // when it appears while the panel is already open. Each selection says its problems once; leaving clears them.
  useEffect(() => {
    const text = [...(ref.current?.querySelectorAll('.grow') ?? [])].map((el) => el.textContent ?? '').join(' ');
    if (text !== said.current) announce((said.current = text));
  });
  useEffect(() => () => announce(''), []);
  // Many broken list items would push Content out of view: the first stays, the rest are one click away.
  const shown = all || rows.length <= 2 ? rows : rows.slice(0, 1);
  return (
    <div className={rows.length ? 'insp-problems' : 'insp-problems empty'} ref={ref}>
      {shown}
      {shown.length < rows.length && (
        <button className="insp-mini insp-more" onClick={() => setAll(true)}>
          Show {rows.length - shown.length} more {rows.length - shown.length === 1 ? 'problem' : 'problems'}
        </button>
      )}
    </div>
  );
}

/** A list item by its title (“Planning & layout”), else by its place ("card 2"), for a problem row. */
function itemTitle(def: ComponentDefinition, value: unknown, prop: string, itemId: string): string {
  const schema = def.properties[prop];
  if (schema?.type !== 'list') return '';
  const items = (Array.isArray(value) ? value : schema.default) as ListItem[] | undefined;
  const i = Array.isArray(items) ? items.findIndex((it) => it?.id === itemId) : -1;
  if (i < 0) return '';
  const t = schema.titleField ? (items![i] as Record<string, unknown>)[schema.titleField] : undefined;
  return typeof t === 'string' && t.trim() ? `“${t.trim()}”` : `${schema.itemLabel.toLowerCase()} ${i + 1}`;
}

/**
 * The Inspector's status line, outside every selection's panel. Emptied first, so the same words said for the next
 * selection are heard again.
 */
function announce(text: string) {
  const el = document.getElementById('insp-announce');
  if (!el) return;
  el.textContent = '';
  if (text) requestAnimationFrame(() => (el.textContent = text));
}

/** One problem: what visitors will experience, then what is missing, with a way to the field when it is here. */
function Problem({ children, onGo, go = 'Go to field' }: { children: ReactNode; onGo?: () => void; go?: string }) {
  return (
    <div className="insp-scope danger">
      <CircleAlert />
      <span className="grow">{children}</span>
      {onGo && (
        <button className="insp-mini" onClick={onGo}>
          {go}
        </button>
      )}
    </div>
  );
}

/**
 * Open a section if it is closed, then bring one of its own fields (not a list item's) into view and focus it: for
 * an object, the one field of it named.
 */
function revealContentField(section: string, prop: string, field?: string) {
  openSection(section, { scroll: false });
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const slots = document.querySelectorAll<HTMLElement>(`#dock-panel-inspect [data-field="${CSS.escape(prop)}"]`);
      const slot = [...slots].find((el) => !el.parentElement?.closest('.list-editor-body'));
      const inner = slot && field !== undefined ? slot.querySelector<HTMLElement>(`[data-object-field="${CSS.escape(field)}"]`) : null;
      if (slot) revealField(inner ?? slot);
    })
  );
}

/** Open Content, open one list item's row, then bring one of its fields into view and focus it. */
function revealListField(prop: string, itemId: string, field: string) {
  openSection('content', { scroll: false });
  setTimeout(() => {
    const list = document.querySelector<HTMLElement>(`#dock-panel-inspect [data-list="${CSS.escape(prop)}"]`);
    const head = list?.querySelector<HTMLElement>(`#list-head-${CSS.escape(itemId)}`);
    if (head && head.getAttribute('aria-expanded') !== 'true') head.click();
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const slot = document.querySelector<HTMLElement>(`#list-item-${CSS.escape(itemId)} [data-field="${CSS.escape(field)}"]`);
        if (slot) revealField(slot);
        else head?.focus();
      })
    );
  }, 60);
}

/** "both" for two, "all 3" for more. */
const allOf = (n: number) => (n === 2 ? 'both' : `all ${n}`);

/**
 * Several layers selected together in Layers: the fields below belong to the one everything follows, while
 * Duplicate and Delete (and their shortcuts) act on all of them. Said first, so neither surprises.
 */
function GroupScope({ plan, title }: { plan: ReturnType<typeof planLayers>; title: string }) {
  if (!plan?.several) return null;
  // Quiet like the page scope, with the selection blue on its icon alone: this is the live selection, not a reach.
  return (
    <div className="insp-scope local group">
      <Layers />
      <span className="grow">
        <strong>{groupCount(plan.group)} selected.</strong> Editing {title}. Duplicate and Delete affect {allOf(plan.group.ids.length)}.
      </span>
    </div>
  );
}

/**
 * The selection's commands, grouped by what they reach when several layers are selected together: the ones for
 * the selected layer alone under its name, then Duplicate and Delete under the count they act on.
 */
/**
 * Wrap in Stack, Row or Grid, and Ungroup, for what the Inspector's menu acts on (the layers selected together, or the
 * selection), followed by a separator unless `trail` is false: planned again as one is chosen, as Duplicate and Delete are.
 */
function wrapMenu(plan: ReturnType<typeof planLayers>, trail = true): MenuItem[] {
  const items = wrapItems(
    plan,
    {
      wrap: (k) => void asPlanned(plan, async (p) => void (await wrapLayers(k, p)))(),
      ungroup: () => void asPlanned(plan, async (p) => void (await ungroupLayers(p)))()
    },
    plan?.several ? groupCount(plan.group) : undefined
  );
  return items.length && trail ? [...items, { separator: true }] : items;
}

/** Lock the selection against every change (#2404); a locked one is unlocked from the notice above its fields. */
function lockMenu(state: ProjectState, selection: ElementRef | null): MenuItem[] {
  const cmd = lockCommand(state, selection);
  return cmd && !cmd.locked ? [{ separator: true }, { label: 'Lock', icon: <Lock />, hint: 'Against changes', onSelect: () => void cmd.run() }] : [];
}

/** Delete for a part of a placed section that shows an optional property (#3356), as the canvas's menu offers it. */
function useDeletePartItems(selection: ElementRef): MenuItem[] {
  const seen = useStore((s) => partDeletable(s, selection));
  return seen !== null ? [{ separator: true }, { label: 'Delete', icon: <Trash2 />, shortcut: '⌫', danger: true, onSelect: () => void deletePart(selection, seen) }] : [];
}

function groupedItems(plan: ReturnType<typeof planLayers>, title: string, own: MenuItem[], batch: MenuItem[]): MenuItem[] {
  const ownItems = own.filter((it, i, all) => !(it.separator && (i === 0 || i === all.length - 1 || all[i - 1]?.separator)));
  if (!plan?.several) return [...ownItems, ...(ownItems.length && batch.length ? [{ separator: true }] : []), ...batch];
  return [...(ownItems.length ? [{ heading: title }, ...ownItems, { separator: true }] : []), { heading: groupCount(plan.group) }, ...batch];
}

/**
 * A language's own version of the shared header or footer (shared/shell-languages.ts): on a page in another language
 * than the site's that shows the shared one, a version of its own to translate; on a language's own, going back to the
 * shared one. Nothing for a site in one language.
 */
function ShellLanguageAction({ state, part, nodeId, pageId, collectionId }: { state: ProjectState; part: ShellPart; nodeId: string; pageId: string | null; collectionId?: string | null }) {
  const tree = state.site.shell[part];
  const mark = shellMarkOf(tree, nodeId);
  if (mark === undefined) return null;
  const site = siteLanguage(state.site);
  const page = pageId && Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
  // A collection's layout on screen shows the version its collection's language picks (#2126); a page, its own.
  const collection = collectionId && Object.hasOwn(state.collections, collectionId) ? state.collections[collectionId] : undefined;
  const shown = collection ? collectionLanguage(state, collection.settings) : page && showsPart(page, part) ? pageLanguage(state.site, page) : undefined;
  // The page on screen shows this version in a language that can have one of its own: not the site's, which shows the
  // shared one, nor the version's own (pages in "es-MX" showing the Spanish one can have one of their own).
  const own = shown !== undefined && shellMarkFor(shellLanguages(tree), shown, site) === mark && languageKey(shown) !== languageKey(site) && (!mark || languageKey(mark) !== languageKey(shown)) ? shown : undefined;
  const unlocalize = mark ? `Use the shared ${part} on ${englishLanguageName(mark)} pages` : null;
  const localize = own ? `Give ${englishLanguageName(own)} pages their own ${part}` : null;
  if (!unlocalize && !localize) return null;
  const makeOwn = async () => {
    const before = getState().selection;
    const results = await applyOps([{ type: 'shell.localize', part, language: shellLanguageMark(own!) }], localize!);
    const copies = Array.isArray(results) ? (results[0] as { copies?: unknown } | undefined)?.copies : undefined;
    const now = getState().selection;
    // The copy of what was selected is selected in its place, ready to translate: only while nothing else has been
    // chosen since. Its list items have IDs of their own, so a single item is given up for the element holding it.
    if (!copies || typeof copies !== 'object' || !now || JSON.stringify(now) !== JSON.stringify(before) || now.owner.kind !== 'shell' || now.owner.id !== part) return;
    const map = copies as Record<string, string>;
    const top = now.instancePath[0] ?? now.nodeId;
    if (!Object.hasOwn(map, top)) return;
    const { itemPath: _items, ...ref } = now;
    void _items;
    setState({ selection: now.instancePath.length ? { ...ref, instancePath: [map[top], ...now.instancePath.slice(1)] } : { ...ref, nodeId: map[top] } });
  };
  const useShared = async () => {
    const watch = followChange(getState().snapshot!.workspaceKey);
    const r = await commitOps([{ type: 'shell.unlocalize', part, language: mark! }], unlocalize!).finally(watch.stop);
    if (!r?.ok || !watch.still()) return;
    // The one those pages show now is selected, so the Inspector stays on this part. Read from the project as it is
    // when the answer lands (it may not show the removal yet): an Undo meanwhile can have taken what was there.
    const now = getState().snapshot!.state;
    const live = now.site.shell[part];
    const [root] = shownShellRoots({ ...live, rootIds: live.rootIds.filter((id) => shellLanguage(live.nodes[id]) !== mark) }, mark!, siteLanguage(now.site));
    if (root) setState({ selection: { owner: { kind: 'shell', id: part }, instancePath: [], nodeId: root } });
  };
  return (
    <div className="insp-scope-action">
      {localize && (
        <Tooltip state={`A copy only ${englishLanguageName(own!)} pages show, to translate its links, action and words`}>
          <button type="button" className="btn btn-sm insp-inline-btn" onClick={() => void makeOwn()}>
            {localize}
          </button>
        </Tooltip>
      )}
      {unlocalize && (
        <Tooltip state={`${englishLanguageName(mark)} pages show the ${part} every other language shows`}>
          <button type="button" className="btn btn-sm insp-inline-btn" onClick={() => void useShared()}>
            {unlocalize}
          </button>
        </Tooltip>
      )}
    </div>
  );
}

/**
 * Who a change affects. `reach`: where else a placed project component's shared design shows (see sharedReach), said
 * first, so a placement on one page never reads as page-only (#2147).
 */
function OwnerScope({ owner, state, aside, reach }: { owner: OwnerRef; state: ProjectState; aside?: ReactNode; reach?: SharedReach | null }) {
  const pageId = useStore((s) => s.pageId);
  const selection = useStore((s) => s.selection);
  const layoutOf = useStore((s) => s.templateMode?.collectionId ?? null);
  if (owner.kind === 'shell') {
    // The selected node of this part, as its own tree holds it: a language's own version reaches that language's pages.
    const nodeId = selection?.owner.kind === 'shell' && selection.owner.id === owner.id ? (selection.instancePath[0] ?? selection.nodeId) : undefined;
    const { pages: n, here } = shellReach(state, owner.id, pageId, nodeId);
    // Which pages inherit it, by name: one edit here (a notice, a menu link) reaches every one of them.
    const names = shellPageNames(state, owner.id, 5, nodeId);
    const mark = isShellPart(owner.id) && nodeId !== undefined ? shellMarkOf(state.site.shell[owner.id], nodeId) : undefined;
    return (
      <Scope tone="shared" icon={<Users />} aside={aside}>
        <strong>
          Shared {owner.id}
          {mark ? ` for ${englishLanguageName(mark)} pages` : ''}.
        </strong>{' '}
        {here ? '' : 'Not shown on this page. '}
        {n === 0 ? (
          'No page shows it.'
        ) : (
          <>
            Changes show on {n === 1 ? 'the 1 page' : `all ${n} pages`} that use it:{' '}
            <Tooltip label={names.all} silent={names.all === names.text}>
              <span className="insp-scope-pages">
                {/* Each name is isolated, so an RTL page title keeps the commas and "and" between names in place. */}
                {names.listed.map((name, i) => (
                  <Fragment key={i}>
                    {i === 0 ? '' : i === names.listed.length - 1 ? ' and ' : ', '}
                    <bdi>{name}</bdi>
                  </Fragment>
                ))}
              </span>
            </Tooltip>
            .
          </>
        )}
        {isShellPart(owner.id) && nodeId !== undefined && <ShellLanguageAction state={state} part={owner.id} nodeId={nodeId} pageId={pageId} collectionId={layoutOf} />}
      </Scope>
    );
  }
  if (owner.kind === 'component')
    return (
      <Scope tone="definition" icon={<Pencil />}>
        <strong>Component design.</strong> Changes apply everywhere {state.components[owner.id]?.name ?? 'it'} is used.
      </Scope>
    );
  if (owner.kind === 'template') {
    const c = state.collections[owner.id];
    const n = c ? Object.keys(c.entries).length : 0;
    return (
      <Scope tone="shared" icon={<Users />} aside={aside}>
        <strong>{c?.settings.name ?? 'Collection'} layout.</strong> Changes show on {n === 1 ? 'its 1 entry' : `all ${n} of its entries`}.
      </Scope>
    );
  }
  if (owner.kind === 'archive')
    return (
      <Scope tone="shared" icon={<Users />} aside={aside}>
        <strong>{state.collections[owner.id]?.settings.name ?? 'Collection'} index layout.</strong> Changes show on its index and its category and tag pages.
      </Scope>
    );
  if (reach)
    return (
      <Scope tone="shared" icon={<Users />} aside={aside}>
        <strong>{reach.title}</strong> {reach.text} Settings here are only on the {ownerLabel(state, owner)} page.
      </Scope>
    );
  return (
    <Scope tone="local" icon={<FileText />} aside={aside}>
      Only on the {ownerLabel(state, owner)} page
    </Scope>
  );
}

/**
 * A compact "Parts" menu: the way from a section down to one of its parts, beside the Style jump, and from one part
 * across to another (the current one checked).
 */
function PartsButton({ title, parts }: { title: string; parts: Array<{ label: string; select: () => void; current?: boolean }> }) {
  const menu = useMenu();
  return (
    <>
      <Tooltip state={`Select a part of ${title}`}>
        <button className="insp-mini" {...menu.triggerProps()} onClick={(e) => menu.openAt(e.currentTarget, parts.map((p) => ({ label: p.label, onSelect: p.select, ...(p.current !== undefined ? { checked: p.current } : {}) })), `Parts of ${title}`)}>
          Parts <ChevronDown aria-hidden="true" />
        </button>
      </Tooltip>
      {menu.node}
    </>
  );
}

/** What the Copy and Paste of the Inspector's actions do: Copy takes content from a page (the layers selected together
 *  with it, as planned when the menu was built), Paste goes after or inside the selection, on a page or in a component
 *  edited everywhere. */
function clipboardActions(owner: OwnerRef, plan: ReturnType<typeof planLayers>): CopyPasteActions {
  return { copy: plan && owner.kind === 'page' ? asPlanned(plan, async (p) => void copySelection(p)) : null, paste: () => void pasteFromMenu() };
}

/** Edit with AI, plus a menu of everything else that can be done to the selection. */
function SelectionActions({ title, selection, items, group, ask = true }: { title: string; selection: ElementRef; items: MenuItem[]; group?: string; ask?: boolean }) {
  const menu = useMenu();
  // A live session's viewer has no AI, and a collaborator only while the host allows it (#2778).
  const offered = useStore(editWithAiOffered);
  // A collection layout's request is about the whole layout, as one of its layers' is: never named as about these alone.
  const together = !!group && selection.owner.kind !== 'template' && selection.owner.kind !== 'archive';
  return (
    <>
      {ask && offered && (
        <Tooltip label="Edit with AI" shortcut="askAi">
          <button className="icon-btn" aria-label={`Edit ${together ? `the ${group} selected` : title} with AI…`} onClick={() => askAiAbout(selection, true)}>
            <Sparkles />
          </button>
        </Tooltip>
      )}
      {items.length > 0 && (
        <Tooltip label="More actions">
          <button
            className="icon-btn"
            {...menu.triggerProps()}
            aria-label={group ? `More actions for ${title} and the ${group} selected` : `More actions for ${title}`}
            onClick={(e) => menu.openAt(e.currentTarget, items, group ? `Actions for ${title} and the ${group} selected` : `Actions for ${title}`)}
          >
            <Ellipsis />
          </button>
        </Tooltip>
      )}
      {menu.node}
    </>
  );
}

/**
 * A Section's columns, arranged where the Section is selected rather than through Parts: its Container's Arrange,
 * Columns, Column sizes and gaps (see columnLayoutPart). Any other change made to the Container shows here too, so
 * nothing that outranks a column change (a Custom CSS rule, say) is out of sight while the columns are set. Nothing for
 * a component that is no Section.
 */
/** A History label worked out from the project as it is now, or `fallback` while none is open. */
const named = (label: (st: ProjectState) => string, fallback: string) => {
  const st = getState().snapshot?.state;
  return st ? label(st) : fallback;
};

function ColumnLayout({ owner, def, node, variants, tokens, onSet }: { owner: OwnerRef; def: ComponentDefinition; node: InstanceNode; variants: Parameters<typeof designStyles>[2]; tokens: Tokens; onSet: (partId: string) => (property: string, value: StyleValue | null, expectedRevision?: number) => unknown }) {
  const columns = columnLayoutPart(def);
  const part = columns ? def.parts[columns.partId] : undefined;
  if (!columns || !part) return null;
  const set = countStyles(node.overrides?.[columns.partId]);
  return (
    <Section title="Column layout" id="columns" level={LEVEL} scope={[part.label, set ? changes(set) : ''].filter(Boolean).join(' · ')}>
      <StyleControls
        styles={node.overrides?.[columns.partId]}
        inherited={designStyles(def, part.nodeId, variants)}
        wideColumns
        allowed={columns.controls}
        tokens={tokens}
        onSet={onSet(columns.partId)}
        onReset={(sc) => void applyOps([{ type: 'node.resetStyles', owner, nodeId: node.id, partId: columns.partId, scope: sc }], named((st) => forLabel(st, `Reset ${part.label.toLowerCase()}`, refTo(owner, node.id)), `Reset ${part.label.toLowerCase()}`))}
        // Column layout styles a part inside the selection, which the canvas does not show in a state.
        states={false}
        target={`the ${part.label.toLowerCase()}`}
      />
    </Section>
  );
}

/** Where a refused edit of a placement's content was made: a property, one field of an object, or one field of a list item. */
type RefusedAt = { field?: string; itemId?: string };

/**
 * Refused edits of the selected placement's content, said at the field they were made in rather than in a toast: one
 * that would empty a value the component requires (see claimRefusals). Each stays until that field is edited again or
 * another element is selected. A refusal that arrives once its field has gone, or while the Inspector is hidden, is a
 * toast, as any other.
 */
function useFieldRefusals(scope: string) {
  const [refusals, setRefusals] = useState<Record<string, string>>({});
  const live = useRef(scope);
  live.current = scope;
  // Hidden, the Inspector is held as it was (lib/hideable): its field is out of sight, and may no longer be the one
  // the selection would show.
  const hidden = usePanelHidden();
  const out = useRef(hidden);
  out.current = hidden;
  useEffect(() => {
    setRefusals({});
    attempts.current.clear();
    return () => {
      live.current = '';
    };
  }, [scope]);
  const keyOf = (prop: string, at: RefusedAt) => `${prop}|${at.itemId ?? ''}|${at.field ?? ''}`;
  // The latest edit of each field: a reply to an older one, which a newer edit has replaced, says nothing.
  const attempts = useRef(new Map<string, number>());
  /** Commit an edit of one field, whose refusal (if it would empty a required value) is said at that field. */
  const claim = <T,>(prop: string, at: RefusedAt, commit: () => T): T => {
    const key = keyOf(prop, at);
    const attempt = (attempts.current.get(key) ?? 0) + 1;
    attempts.current.set(key, attempt);
    setRefusals((r) => {
      if (!Object.hasOwn(r, key)) return r;
      const { [key]: _gone, ...rest } = r;
      return rest;
    });
    return claimRefusals((e) => {
      if (!isRequiredRefusal(e.details) || live.current !== scope || out.current) return false;
      if (attempts.current.get(key) === attempt) setRefusals((r) => ({ ...r, [key]: e.message }));
      return true;
    }, commit);
  };
  const refused = (prop: string) => (at: RefusedAt) => refusals[keyOf(prop, at)];
  return { claim, refused };
}

function InstanceInspector({ state, owner, node, tokens, selection }: { state: ProjectState; owner: OwnerRef; node: InstanceNode; tokens: Tokens; selection: ElementRef }) {
  // A section repeated by a collection loop shows each entry's fields where they are bound (see EntryFields).
  const inCollectionLoop = useMemo(() => {
    const tree = treeFor(state, owner);
    return !!tree && loopMembers(tree).has(node.id);
  }, [state, owner, node.id]);
  // Layers selected together with this one (the menu's Duplicate and Delete act on them all): followed so the menu
  // is rebuilt when they change, and planned with it, so what the menu says is what it does.
  useStore((s) => {
    const g = s.layerSet ? liveGroup(s) : null;
    return g ? g.ids.join(' ') : null;
  });
  const plan = planLayers();
  const scope = useStore((s) => s.styleScope);
  const dev = useStore((s) => !!s.settings?.developerMode);
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const workspaceKey = useStore((s) => s.snapshot?.workspaceKey);
  // The host the site is bound to: a form whose service can't work there says so under its Form service menu (#2989).
  const host = useStore((s) => s.snapshot?.publishStatus?.hostTarget?.provider);
  // Its design can't be changed from here: read-only, in Content mode (#2403), or as a live session's guest.
  const designLocked = useStore((s) => !!s.snapshot?.readOnly || contentMode(s.snapshot) || isRemoteShell(s));
  const devUrl = useDevUrl();
  // Which declared part of a code component the Style section edits.
  const [codePart, setCodePart] = useState('root');
  // A way to the placement's own Style (a contrast finding's colour) styles the placement itself, whichever part was chosen.
  useEffect(() => {
    const own = (e: Event) => (e as CustomEvent<{ owner: OwnerRef; nodeId: string }>).detail?.nodeId === node.id && setCodePart('root');
    window.addEventListener(SHOW_OWN_STYLE_EVENT, own);
    return () => window.removeEventListener(SHOW_OWN_STYLE_EVENT, own);
  }, [node.id]);
  const reveal = useFieldReveal(selection);
  // With other layers selected with it, Copy style stays this one's, and Paste style goes onto all of them (#2306).
  const styleItems = useStyleCopyItems(selection, !!plan?.several);
  const groupStyle = useGroupStyleItems(plan?.several ? plan.group.ids.map((id) => layerRef(plan.group.owner, id)) : null, plan?.several ? groupCount(plan.group) : '', (open) => asPlanned(plan, async () => open()));
  const clipboard = useCopyPasteItems(clipboardActions(owner, plan));
  const def = state.components[node.definitionId];
  // The part the Style section styles (see styledPart below).
  const partStyled = def?.kind === 'code' && def.parts[codePart] ? codePart : 'root';
  // Another part styled (chosen, or the one styled is gone: an Undo, the AI) is styled at rest until a state is chosen
  // for it, and the canvas lets go of the part it showed in a state.
  useEffect(() => {
    const s = getState();
    if (s.styleState && s.styleStatePart !== (partStyled === 'root' ? null : partStyled)) setState({ styleState: null, styleStatePart: null });
  }, [partStyled]);
  // A live session's guest copies nothing of the host's to paste elsewhere.
  const guest = useStore((s) => isRemoteShell(s));
  if (!def) return null;
  const title = node.name ?? def.name;
  const shell = owner.kind === 'shell';
  // An axis with one option is not a choice. Every kind of component offers its axes, code components included.
  const axes = axesOf(def).filter(([, a]) => Object.keys(a.options).length > 1);
  const selectedAxes = selectedVariants(def, node.variants);
  const uses = instancesOf(state, def.id).length;
  const partIds = def.kind === 'managed' ? Object.keys(def.parts).filter((p) => p !== 'root') : [];
  const rootPart = def.parts.root;
  // A code component takes style changes only when it places the classes it is given.
  const codeStyled = def.kind === 'code' && codeTakesOverrides(def);
  // Styles set here beat any selector of the component's own, but not a value its code marks important.
  const codeImportant = codeStyled ? codeImportantProps(def) : [];
  // A design whose root is a placed code component: its whole-section styles land on that code's root.
  const rootCode = def.kind === 'managed' ? renderedCode(state, node) : undefined;
  const styledPart = partStyled;
  // Making a code component unique copies its source into the project, which is only editable in developer mode. A
  // theme's code component offers its copies either way: without Developer mode, they say that is what they need (#3463).
  // A copy made from a placement switches that placement (Make unique), or every one (Switch all); a copy that moves
  // nothing is made from the theme's section in Insert.
  const themeCode = isThemeCode(def);
  // The site's theme's own section: Insert makes its copy that moves nothing. Another installed theme's (placed with
  // one of its patterns) has no tile there, so its Duplicate stays here.
  const insertCopies = themeCode && catalogueComponent(state.site.themeId, def.componentId)?.id === def.id;
  const canMakeUnique = def.kind === 'managed' || dev || themeCode;
  // A theme code component's copy for every placement, a choice of its own that names how many switch (editReach).
  const switchAll = themeCode && !shell ? editReach(state, def).count : 0;
  const needsDev = themeCode && !dev ? 'Needs Developer mode' : undefined;
  // The component itself, for a Paste to add another placement of it (#3467). Not the shared header or footer, which
  // no page places, nor for a live session's guest.
  const copyable = def.category !== 'shell' && !guest;
  // Brought in from another site (#3475): said in the Component section, which then shows even with nothing to offer.
  const imported = importedNote(def);
  // Whether the Component section has anything to offer beyond its name and use count.
  const componentActions = copyable || def.kind === 'managed' || canMakeUnique || canDuplicate(def, dev) || dev;
  // An entrance lands on the design's root element, or where code places data-appear={so_appear}.
  const entrance = entranceCapable(state, def);
  const origin = def.owner === 'project' ? (def.kind === 'code' ? 'Code component' : 'Your component') : themeOriginLabel(state, def);
  // Inside a column, container or slot, or made to go inside layouts, a placement is a component, not a section (#661).
  const noun = placementNoun(state, selection);
  const here = refTo(owner, node.id);
  const set = (prop: string, value: unknown, edit?: PendingEdit) => applyWith(edit, [{ type: 'instance.setProp', owner, nodeId: node.id, prop, value }], fieldLabel(state, def.properties[prop]?.label ?? prop, here), `${node.id}:${prop}`);
  const onStyle = (partId: string) => (property: string, value: StyleValue | null, expectedRevision?: number, inState?: StyleState) =>
    commitOps([{ type: 'node.setStyle', owner, nodeId: node.id, partId, ...styleAt(scope, inState), property, value }], styleLabel(state, property, here, partId === 'root' ? undefined : (def.parts[partId]?.label ?? partId), value, inState), styleKey(property, `${node.id}:${partId}:${styleScopeKey(scope, inState)}:${property}`), expectedRevision);
  // A code placement's part shows a style the moment it is chosen, before its save (lib/style-preview).
  const showCodeStyle = (partId: string, property: string, value: StyleValue | null, inState?: StyleState) => {
    const s = getState();
    const size = scopeForWidth(s.viewport);
    const decls = partId === 'root' || s.snapshot?.aiBusy || s.styleState ? null : stylePreviewDecls({ state, owner, nodeId: node.id, partId, scope, inState, property, value, size });
    return decls ? previewPick(`${node.id}:${partId}:${property}`, pickRef(owner, node.id, partId, state), decls, MEDIA_QUERIES[size]) : null;
  };
  const onCodeStyle = (partId: string) => {
    const save = onStyle(partId);
    return (property: string, value: StyleValue | null, expectedRevision?: number, inState?: StyleState) => {
      const id = `${node.id}:${partId}:${property}`;
      // A colour step held for the save before it, sent now because a newer edit is being sent (see pick-gate): the
      // newer one is what shows; this step only saves.
      if (codeStyleSending) {
        const held = save(property, value, expectedRevision, inState);
        // The step it showed as it was picked is this one (the newest held): handed to this save.
        handOverShown(id, held);
        return held;
      }
      const handOver = showCodeStyle(partId, property, value, inState);
      // One that cannot show early takes the control's last step off the canvas, so the save shows.
      if (!handOver) endPick(id);
      codeStyleSending = true;
      let saved: unknown;
      try {
        saved = save(property, value, expectedRevision, inState);
      } finally {
        codeStyleSending = false;
      }
      handOver?.(saved);
      return saved;
    };
  };
  // A colour dragged in its picker shows each step at once; the step saved last is the one handed to its save.
  const previewCodeStyle = (partId: string) => (property: string, value: StyleValue) => void showCodeStyle(partId, property, value);
  // A component whose whole design is one image (made from a cropped page image) chooses its focus here.
  const rootNodeId = rootPart?.nodeId ?? def.tree?.rootIds[0];
  const rootNode = rootNodeId ? def.tree?.nodes[rootNodeId] : undefined;
  const rootImage =
    rootNode?.kind === 'image' && rootNodeId
      ? focusImage(state, devUrl, shownImage(state, { owner, instancePath: [node.id], nodeId: rootNodeId }, rootNode.image), [selectedVariantStyles(def, node.variants, rootNodeId), [rootNode.styles]], 'This picture can’t be shown here.')
      : undefined;
  const overrides = countStyles(node.overrides?.[styledPart]);
  const selectPart = (p: string) => selectAndFocus({ owner, instancePath: [node.id], nodeId: def.parts[p].nodeId, partId: p });
  const editEverywhere = () => setState({ modal: { kind: 'edit-definition', ref: selection } });
  const makeUnique = () => setState({ modal: { kind: 'make-unique', owner, nodeId: node.id, definitionId: def.id } });
  // A copy of the component alone: this placement stays on the original. Named apart from the layer's own Duplicate.
  const duplicateComponent = () => setState({ modal: { kind: 'duplicate-component', definitionId: def.id, workspaceKey: getState().snapshot?.workspaceKey } });
  // A section (or a card inside one) can show another design where it is, keeping its content (#374). The shared
  // header and footer keep theirs, and a placement inside a design is changed in that design.
  const swappable = !shell && !readOnly && !selection.instancePath.length && !selection.partId && (owner.kind === 'page' || owner.kind === 'template');
  const top = swappable && !!treeFor(state, owner)?.rootIds.includes(node.id);
  const swapDesign = () => setState({ modal: { kind: 'swap-component', owner, nodeId: node.id, definitionId: def.id } });
  // A section holding content of its own (not a copy of its design, which Make unique makes) becomes a component
  // with that content. Not while other layers are selected with it: the menu's other commands act on them all.
  const create = plan?.several ? null : createComponentTarget({ state, readOnly, workspaceKey }, selection);
  const viewSource = () => setState({ modal: { kind: 'source', definitionId: def.id } });
  // The copy's structure is now edited in source, so offer to open it straight away.
  const convertToCode = async () => {
    const r = await applyOps([{ type: 'component.convertToCode', owner, nodeId: node.id }], 'Convert to code');
    const id = r?.[0]?.definitionId as string | undefined;
    if (id) toast('Converted to a code component. Its properties stay editable here.', 'info', { label: 'Open code', run: () => setState({ modal: { kind: 'source', definitionId: id } }) });
  };
  // Parts are reached from the Parts menu on the scope line, so this menu keeps to commands.
  const items = groupedItems(
    plan,
    title,
    [
      ...(def.kind === 'managed' ? [{ label: 'Edit everywhere…', icon: <Pencil />, onSelect: editEverywhere }] : []),
      ...(switchAll > 1 ? [{ label: `Switch all ${switchAll} to a copy…`, icon: <Pencil />, hint: needsDev, onSelect: editEverywhere }] : []),
      ...(swappable ? [{ label: top && noun === 'section' ? 'Change section design…' : 'Change design…', icon: <ArrowRightLeft />, hint: 'Keeps what fits', onSelect: swapDesign }] : []),
      ...(canMakeUnique ? [{ label: 'Make unique…', icon: <Split />, hint: needsDev, onSelect: makeUnique }] : []),
      ...(canDuplicate(def, dev) && !insertCopies ? [{ label: 'Duplicate component…', icon: <Copy />, hint: 'This one keeps the original', onSelect: duplicateComponent }] : []),
      ...(create ? [{ label: 'Create component…', icon: <Component />, hint: 'With its content', onSelect: () => setState({ modal: { kind: 'create-component', ref: create } }) }] : []),
      ...(detachable(state, selection) ? [{ label: 'Detach component', icon: <Unlink />, hint: 'Into elements', onSelect: () => void detachPlacement(selection) }] : []),
      ...(dev && def.kind === 'managed' ? [{ label: 'Convert to code', icon: <Code />, onSelect: () => void convertToCode() }] : []),
      ...(dev ? [{ label: def.kind === 'code' && def.owner === 'project' ? 'Edit code' : 'View source', icon: <FileCode2 />, onSelect: viewSource }] : []),
      // Kept for every project, or sent as a file (#372).
      ...(carriesAcross(def) && (dev || def.kind !== 'code')
        ? [
            { label: 'Save to personal library', icon: <BookmarkPlus />, hint: 'For every project', onSelect: () => void saveToLibrary(def) },
            { label: 'Export component…', icon: <Download />, hint: 'As a file', onSelect: () => void exportComponentFile(def) }
          ]
        : []),
      { separator: true },
      ...styleItems,
      ...lockMenu(state, selection)
    ],
    shell
      ? groupStyle
      : [
          ...(groupStyle.length ? [...groupStyle, { separator: true }] : []),
          ...wrapMenu(plan),
          ...clipboard,
          // With layers selected together in Layers, these act on all of them, as their shortcuts do, and say so.
          { label: plan?.several ? `Duplicate ${groupCount(plan.group)}` : 'Duplicate', icon: <Copy />, shortcut: '⌘D', onSelect: asPlanned(plan, duplicateLayers) },
          // A group a lock holds (#2404) is not deleted together, so that is not offered.
          ...(plan?.several && heldByLock(state, null, plan.group) ? [] : [{ label: plan?.several ? `Delete ${groupCount(plan.group)}` : 'Delete', icon: <Trash2 />, shortcut: '⌫', danger: true, onSelect: asPlanned(plan, deleteLayers) }])
        ]
  );
  // A contact form shows only the setting its service needs.
  const service = formServiceSetup(def, node.props, state.site);
  // Netlify Forms chosen for a site that publishes elsewhere: said under the menu, as the publish checks say it.
  const hostWarning = formServiceHostWarning({ def, props: node.props }, host);
  // Settings that change nothing as the others stand are left out, keeping their values for a switch back: a contact
  // form's unused services, a header's logo size without a logo, an embed's height with an aspect ratio, a video's
  // playback unless it is a file, what the Posts section's layout does not use (#2176).
  const hidden = contentHiddenProps(state, def, node.props, node.variants);
  // A heading level changes the page outline, not the look: it comes after the content rather than between a
  // heading and the words under it.
  const fields = groupFields(contentEntries(def.properties, placementOrder(def).filter((key) => !hidden.includes(key)), true));
  // Buttons with no link are left out of the site: flag each at the field that sets its link. Hide is offered there
  // only when that field and the label belong to the same one button (not a link or label every item shares).
  const unlinked = unlinkedAt(state, owner, node.id);
  const hideAction = (b: UnlinkedButton | undefined) => (b?.hide ? { label: 'Hide button', run: () => void applyOps([hideButtonOp(owner, node.id, b.hide!)], `Hide ${b.label ? `“${b.label}” ` : ''}button in ${subjectWords(state, here)}`) } : undefined);
  const formNotes = (key: string) => (key === 'fields' && namesFormFields(def) ? formKeyNotes(def, node.props.fields) : undefined);
  // Where this placement shows the site's business details, or their samples, which Site details changes (#1368).
  const detailShown = detailPlaces(state, { owner, node });
  const detailHint = (key: string) => {
    const place = detailShown.find((d) => d.prop === key && d.itemId === undefined && d.field === undefined);
    return place ? placeNote(place) : undefined;
  };
  const notes = (key: string) => {
    const form = formNotes(key);
    const details = detailShown.filter((d) => d.prop === key && d.itemId !== undefined && d.field !== undefined);
    const linked = unlinked.some((b) => b.link?.prop === key && b.link.itemId);
    if (!linked && !details.length) return form;
    return (item: ListItem, i: number): ListItemNote | undefined => {
      const b = linked ? unlinked.find((x) => x.link?.prop === key && x.link.itemId === item.id) : undefined;
      const own = hideAt(b, item.id);
      const note = form?.(item, i) ?? (b?.link?.field ? { field: b.link.field, error: unlinkedNote({ hide: own?.hide }), action: hideAction(own) } : undefined);
      if (note) return note;
      // A row's text that shows a detail says so; a row whose words are a label of its own, its link.
      const place = details.find((d) => d.itemId === item.id && d.kind === 'text') ?? details.find((d) => d.itemId === item.id);
      return place?.field ? { field: place.field, hint: placeNote(place) } : undefined;
    };
  };
  // Buttons whose link this placement cannot set (it comes from the design or a component inside it).
  const fixedUnlinked = unlinked.filter((b) => !b.link);
  // A video (the section or the compact block) says whether its address is a video visitors can play, where it loads
  // from, and when it needs a title. A map says whether its settings name a place it can show, and an embed whether
  // its address is content it can show; both say where they load from.
  // A field bound to data is read when the page renders, so nothing is said of a map or embed until then.
  const bound = (...keys: string[]) => keys.some((k) => isBinding(node.props[k]));
  const video = isVideoContract(def.componentId) ? videoFieldNotes(node.props, state.assets.assets) : undefined;
  const map = isMapContract(def.componentId) && !bound('provider', 'address', 'latitude', 'longitude') ? mapFieldNotes(node.props) : undefined;
  const embed = isEmbedContract(def.componentId) && !bound('url') ? embedFieldNotes(node.props) : undefined;
  const mediaNotes = (video ?? map ?? embed) as Record<string, FieldNote | undefined> | undefined;
  // The shared footer's menu takes the header menu's links in one step (#575).
  // Each language's own footer copies the menu of the header shown beside it (shared/shell-languages.ts).
  const footerMenuId = owner.kind === 'shell' && owner.id === 'footer' ? shellMenus(state, 'footer').find((m) => m.node.id === node.id)?.node.id : undefined;
  // The shared header's menu chooses its order over its links: its own, or the Pages order (#749).
  // Each language's own header has a menu too (shared/shell-languages.ts), and the order applies to every one.
  const headerMenuId = owner.kind === 'shell' && owner.id === 'header' ? shellMenus(state, 'header').find((m) => m.node.id === node.id)?.node.id : undefined;
  const fieldNote = (key: string) => (mediaNotes && Object.hasOwn(mediaNotes, key) ? mediaNotes[key] : undefined);
  const videoEmpty = !!video && checkVideoValue(node.props.url, state.assets.assets).status === 'empty';
  const mapEmpty = !!map && !['address', 'latitude', 'longitude'].some((k) => String(node.props[k] ?? '').trim());
  // A place pasted or typed into a map's place field (a map link, an embed snippet, “latitude, longitude”) sets the
  // fields it gives together, as one edit (#2124). A pasted link that says no place says why; null leaves the text to
  // the field.
  const mapPlaceField = (key: string) => isMapContract(def.componentId) && (MAP_PLACE_PROPS as readonly string[]).includes(key) && !bound(key);
  const mapPlaceProps = (key: string, text: unknown) => {
    const props = mapPlaceField(key) ? pastedMapProps(text, node.props, key as MapPlaceProp) : null;
    // A field bound to data is not the author's to set here.
    return props && ('problem' in props || !Object.keys(props).some((k) => bound(k))) ? props : null;
  };
  const mapPlace = (key: string, text: unknown, edit: PendingEdit | undefined, pasted: boolean) => {
    const props = mapPlaceProps(key, text);
    if (!props) return null;
    if ('problem' in props) {
      if (!pasted) return null;
      toast(props.problem, 'error');
      return Promise.resolve();
    }
    const ops = Object.entries(props).map(([prop, value]) => ({ type: 'instance.setProp' as const, owner, nodeId: node.id, prop, value }));
    // Each paste its own step in History: two places pasted in a row undo one at a time.
    return applyWith(edit, ops, `Set the place of ${subjectWords(state, here)}`);
  };
  const mapError = map && Object.entries(map).find(([, n]) => n?.error)?.[0];
  const embedEmpty = !!embed && !String(node.props.url ?? '').trim();
  // A renamed section still says what it is: the name is the author's, the kind line the component's.
  const what = node.name && node.name !== def.name ? def.name : noun === 'component' ? 'Component' : shell ? `Shared ${owner.id}` : 'Section';
  const whole = `Whole ${noun}`;
  const goToField = (prop: string, field?: string) => revealContentField('content', prop, field);
  // A refused edit that would empty a required value is said at its field, not in a toast.
  const { claim, refused } = useFieldRefusals(`${owner.kind}:${owner.id}:${node.id}`);
  // Only read when Content has nothing else to show.
  const slotRows = fields.length === 0 ? slotOverviews(state, owner, node) : [];
  return (
    <>
      <Header
        title={title}
        kind={`${what} · ${origin.charAt(0).toLowerCase()}${origin.slice(1)}`}
        tone={shell || owner.kind === 'template' ? 'shared' : 'local'}
        icon={shell ? owner.id === 'footer' ? <PanelBottom /> : <PanelTop /> : <Component />}
        actions={<SelectionActions title={title} selection={selection} items={items} group={plan?.several ? groupCount(plan.group) : undefined} />}
      >
        <GroupScope plan={plan} title={title} />
        <OwnerScope
          owner={owner}
          state={state}
          reach={sharedReach(state, def, owner)}
          aside={
            (def.kind === 'managed' || codeStyled) && (
              <span className="insp-mini-row">
                {partIds.length > 0 && <PartsButton title={title} parts={partIds.map((p) => ({ label: def.parts[p].label, select: () => selectPart(p) }))} />}
                <Tooltip state="Go to Style">
                  <button className="insp-mini" onClick={() => openSection('style')}>
                    Style <ArrowDown aria-hidden="true" />
                  </button>
                </Tooltip>
              </span>
            )
          }
        />
      </Header>
      <Problems>
        {service?.problem && (
          <Problem onGo={() => goToField(service.prop)} go={`Go to ${(def.properties[service.prop]?.label ?? 'the setting').replace(/^Form /, '')}`}>
            <strong>This form can’t send messages yet.</strong> {service.problem}
          </Problem>
        )}
        {video && (video.url?.error || videoEmpty) && (
          <Problem onGo={() => goToField('url')} go={videoEmpty ? 'Add a video' : 'Go to video'}>
            <strong>Visitors see no video yet.</strong> {videoEmpty ? 'Choose a video from Assets, or paste the address of a YouTube or Vimeo video or an MP4 or WebM file.' : `The video isn’t one this ${noun} can play.`}
          </Problem>
        )}
        {map && (mapError || mapEmpty) && (
          <Problem onGo={() => goToField(mapError ?? (node.props.provider === 'google' ? 'address' : 'latitude'))} go={mapEmpty ? 'Add the place' : 'Go to the setting'}>
            <strong>Visitors see no map yet.</strong> {mapEmpty ? (node.props.provider === 'google' ? 'Enter the address of the place.' : 'Enter the latitude and longitude of the place.') : `Its settings don’t name a place this ${noun} can show.`}
          </Problem>
        )}
        {embed && (embed.url?.error || embedEmpty) && (
          <Problem onGo={() => goToField('url')} go={embedEmpty ? 'Add an address' : 'Go to address'}>
            <strong>Visitors see nothing embedded yet.</strong> {embedEmpty ? 'Paste the address or embed code of the content.' : `The address isn’t one this ${noun} can show.`}
          </Problem>
        )}
        {/* A button whose link this placement sets: one row each, straight to its link, a list item's row opened for it. */}
        {unlinked
          .filter((b) => b.link)
          .map((b, i) => {
            const at = b.link!;
            const where = at.itemId ? itemTitle(def, node.props[at.prop], at.prop, at.itemId) : '';
            return (
              <Problem key={`own-${i}`} onGo={() => (at.itemId && at.field ? revealListField(at.prop, at.itemId, at.field) : goToField(at.prop, at.field))} go="Choose a link">
                <strong>Visitors won’t see “{b.label}”{where ? ` in ${where}` : ''}.</strong> It has no link yet.
              </Problem>
            );
          })}
        {fixedUnlinked.map((b, i) => (
          <Problem key={`design-${i}`} onGo={def.kind === 'managed' ? editEverywhere : undefined} go="Edit everywhere…">
            <strong>Visitors won’t see “{b.label}”.</strong> Its link is set in the {noun}’s design: edit it everywhere and select the button to give it one.
          </Problem>
        ))}
      </Problems>
      {/* A placement repeated for each entry a collection loop lists: the entry this one is shown for (#3018). */}
      {selection.itemPath?.length ? <EntryNoteSection state={state} selection={selection} /> : null}
      <EntryFieldsSection state={state} owner={owner} node={node} />
      <Section title="Content" id="content" level={LEVEL} remember={fields.length > 0}>
        {/* How far Edit everywhere reaches is worked out only when the note shows: it walks every place the design is used. */}
        {fields.length === 0 && (() => {
          const empty = { noun, slots: slotRows, managed: def.kind === 'managed', canMakeUnique, locked: designLocked, ...placementReach(editReach(state, def)) };
          const ways = emptyContentWays(empty);
          return (
            <>
              <p className="faint insp-note">{emptyContentNote(empty)}</p>
              {(ways.everywhere || ways.unique) && (
                <div className="action-grid">
                  {ways.everywhere && (
                    <button className="btn btn-sm" onClick={editEverywhere}>
                      <Pencil /> Edit everywhere…
                    </button>
                  )}
                  {ways.unique && (
                    <button className="btn btn-sm" onClick={makeUnique}>
                      <Split /> Make unique…
                    </button>
                  )}
                </div>
              )}
            </>
          );
        })()}
        {/* A component whose own code draws its links without the attribute that counts them offers no count (#3614). */}
        <CountsLinks.Provider value={countsLinks(def)}>
        <FieldHome root={`${owner.kind}:${owner.id}:${node.id}`} alive={nodeAlive(owner, node.id)}>
          <FieldGroups
            groups={fields}
            render={({ key, schema, label }) => {
              // An object's button is flagged at the object, whichever of its fields holds the missing link.
              const found = schema.type === 'object' ? unlinked.find((b) => b.link?.prop === key && b.link.itemId === undefined) : unlinkedField(unlinked, key);
              const own = hideAt(found);
              // A property showing each entry's own value is chosen in Entry content, not typed here.
              if ((owner.kind === 'template' || inCollectionLoop) && isBinding(node.props[key])) return <EntryBoundNote key={key} state={state} owner={owner} node={node} value={node.props[key]} label={label ?? schema.label} />;
              // A post feed's collection, category and tag are chosen by name from the project's (see FeedQueryField).
              if (listsEntries(def) && schema.type === 'string' && (FEED_QUERY_PICKS as readonly string[]).includes(key))
                return (
                  <FieldHome key={key} part={`prop:${key}`} alive={propAlive(owner, node.id, key)}>
                    <FeedQueryField prop={key as FeedQueryPick} label={label ?? schema.label} value={node.props[key] ?? schema.default} query={entryQuery(def.properties, node.props as Record<string, unknown>)} layout={owner.kind === 'template' ? { collectionId: owner.id, nodeId: node.id, properties: def.properties } : undefined} state={state} onChange={(v) => void claim(key, {}, () => set(key, v))} />
                  </FieldHome>
                );
              const field = (
                <PropField
                  key={key}
                  name={key}
                  secret={credentialProp(state.components, def.id, key)}
                  schema={asCodeTakes(state, def, key, isHeadingLevel(schema) ? { ...schema, description: HEADING_LEVEL_HINT } : schema)}
                  label={label}
                  tooLong={key === TURNSTILE_PROP ? (text) => siteKeyTooLong(def, key, text) : undefined}
                  hint={hostWarning && key === 'provider' ? <span className="field-warning">{hostWarning}</span> : service && key === service.prop ? formServiceHint(service, node.props[key] ?? schema.default, readOnly ? undefined : (route) => void claim(key, {}, () => set(key, route))) : service?.turnstile && key === TURNSTILE_PROP ? turnstileHint(service.turnstile) : service?.redirect && key === 'redirect' ? redirectHint(schema.description, service.redirect) : (fieldHint(fieldNote(key)) ?? siteNameHint(state, node, key, () => void applyOps([{ type: 'instance.setProp', owner, nodeId: node.id, prop: key, value: state.site.name }], `Use the site name in ${subjectWords(state, here)}`)) ?? detailHint(key))}
                  value={node.props[key] ?? schema.default}
                  onChange={(v, edit) => claim(key, {}, () => mapPlace(key, v, edit, false) ?? set(key, v, edit))}
                  onField={(field, v, edit) => claim(key, { field }, () => applyWith(edit, [{ type: 'instance.setProp', owner, nodeId: node.id, prop: key, field, value: v }], fieldLabel(state, schema.label, here), `${node.id}:${key}:${field}`))}
                  onList={(op) => claim(key, op.kind === 'field' ? { itemId: op.itemId, field: op.field } : {}, () => applyListOp(owner, node.id, key, op, fieldLabel(state, schema.label, here), op.kind === 'field' ? `${node.id}:${key}:${op.itemId}:${op.field}` : undefined))}
                  read={() => readProp(owner, node.id, key)}
                  alive={propAlive(owner, node.id, key)}
                  itemAlive={(itemId, field) => rowAlive(owner, node.id, key, itemId, field)}
                  onTable={(edit) => claim(key, {}, () => applyTableEdit(owner, node.id, key, edit, fieldLabel(state, schema.label, here)))}
                  refused={refused(key)}
                  setProps={schema.type === 'list' && schema.feed ? (patch, words) => void applyOps(Object.entries(patch).map(([prop, value]) => ({ type: 'instance.setProp' as const, owner, nodeId: node.id, prop, value })), words) : undefined}
                  state={state}
                  openItem={reveal?.prop === key && reveal.itemId ? { seq: reveal.seq, itemId: reveal.itemId } : undefined}
                  annotate={notes(key)}
                  hiddenFields={key === 'fields' && offersFormChoices(def) ? formFieldSettingsHidden : undefined}
                  itemField={key === 'fields' && takesChoiceSources(def) && (!Object.hasOwn(node.props, key) || Array.isArray(node.props[key])) ? (it, field, editor) => (field === 'options' && CHOICE_SOURCE_TYPES.includes(it.type as string) ? <FormChoiceSource state={state} owner={owner} node={node} item={it} manual={editor} readOnly={readOnly} /> : editor) : undefined}
                  sameTab={key === 'redirect' && isFormDefinition(def)}
                  linkPairs={schema.type === 'list' ? itemLinkPairs(def, key) : undefined}
                  error={found ? unlinkedNote({ hide: own?.hide }) : fieldNote(key)?.error}
                  action={hideAction(own)}
                  place={schema.type === 'list' ? { ref: selection, list: key } : undefined}
                  typedAt={def.kind === 'code' ? selection : undefined}
                  pickImages={pickImagesField(def, key, schema)}
                  fill={key === 'links' && footerMenuId === node.id ? footerCopyFill(state, node.id) : undefined}
                  order={key === 'links' && headerMenuId === node.id ? { control: <HeaderMenuOrderSelect state={state} />, locked: followsPageOrder(state) ? FOLLOWING_MOVE_NOTE : null } : undefined}
                />
              );
              // A list of its own items can show a collection's entries instead (see CollectionListControls); one that
              // fills itself (a post feed, or a feed set by hand) has no items of its own to switch from.
              if (schema.type === 'list' && schema.feed === undefined && !isBinding(node.props[key])) return <ListSourceSwitch key={key} state={state} owner={owner} node={node} prop={key} schema={schema} manual={field} />;
              // A project component's placement follows the component's default until it sets its own (#2831). Reset is
              // offered only where it would be taken: not read-only, and not where Content mode refuses it.
              const resetOp = { type: 'instance.resetProp' as const, owner, nodeId: node.id, prop: key };
              const inherits = inheritsDefault(def, key, node.props);
              // Content mode's check is the costly one, so it runs last, for a value the placement set.
              const canReset = inherits && !readOnly && Object.hasOwn(node.props, key) && !contentModeRefusal(state, [resetOp]);
              const shown = inherits ? (
                <PropDefaultState
                  key={key}
                  own={Object.hasOwn(node.props, key)}
                  label={label ?? schema.label}
                  reset={canReset ? () => void applyOps([resetOp], `Reset ${(label ?? schema.label).toLowerCase()} of ${subjectWords(state, here)} to the default`) : undefined}
                >
                  {field}
                </PropDefaultState>
              ) : (
                field
              );
              // A map link or embed snippet is longer than a coordinate field holds: it is read as it is pasted.
              if (mapPlaceField(key))
                return (
                  <div
                    key={key}
                    style={{ display: 'contents' }}
                    onPasteCapture={(e) => {
                      const input = e.target as HTMLInputElement;
                      if (readOnly || input.readOnly) return;
                      const text = e.clipboardData.getData('text');
                      const props = mapPlaceProps(key, text);
                      if (!props) return;
                      e.preventDefault();
                      e.stopPropagation();
                      // Text typed here and not saved yet gives way to the pasted place: put back as Escape puts it
                      // back, so neither leaving the field nor its autosave saves it over the paste.
                      if (!('problem' in props) && input.value !== String(node.props[key] ?? '')) input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
                      void claim(key, {}, () => mapPlace(key, text, undefined, true));
                    }}
                  >
                    {shown}
                  </div>
                );
              return shown;
            }}
          />
        </FieldHome>
        </CountsLinks.Provider>
      </Section>
      <PlacedSlotsSection state={state} owner={owner} node={node} selection={selection} onSelect={selectAndFocus} level={LEVEL} />
      <ColumnLayout owner={owner} def={def} node={node} variants={node.variants} tokens={tokens} onSet={onStyle} />
      {axes.length > 0 && (
        <Section title="Design" id="design" level={LEVEL}>
          {axes.map(([axisId, axis]) => (
            <Field key={axisId} label={axis.label}>
              {isBinding(selectedAxes[axisId]) ? (
                // Chosen by a property of the component this one sits in.
                <select className="select" value="" disabled>
                  <option value="">Set by a property</option>
                </select>
              ) : (
                <select className="select" value={String(selectedAxes[axisId])} onChange={(e) => void applyOps([{ type: 'instance.setVariant', owner, nodeId: node.id, axis: axisId, variant: e.target.value }], `Change ${axis.label.toLowerCase()} of ${subjectWords(state, here)}`)}>
                  {Object.entries(axis.options).map(([id, v]) => (
                    <option key={id} value={id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          ))}
        </Section>
      )}
      {def.kind === 'managed' && (
        <Section title="Style" id="style" defaultOpen={false} level={LEVEL} scope={overrides ? `${whole} · ${changes(overrides)}` : whole}>
          {rootCode && <CodeImportantNote name={rootCode.name} props={codeImportantProps(rootCode)} />}
          {partIds.length > 0 && (
            <div className="insp-parts" role="group" aria-label="Style one part instead">
              <span className="faint">Style one part:</span>
              {partIds.map((p) => (
                <button key={p} className="insp-mini" onClick={() => selectPart(p)}>
                  {def.parts[p].label}
                </button>
              ))}
            </div>
          )}
          <StyleControls
            styles={node.overrides?.root}
            inherited={shownDesign(def, rootPart?.nodeId ?? def.tree!.rootIds[0], designStyles(def, rootPart?.nodeId ?? def.tree!.rootIds[0], node.variants))}
            layers={shownLayers(def, rootPart?.nodeId ?? def.tree!.rootIds[0], designLayers(def, rootPart?.nodeId ?? def.tree!.rootIds[0], node.variants))}
            wideColumns
            allowed={placementStyleControls(def, 'root', codeStyled) ?? undefined}
            gridChild={isGridChild(state, selection, scope)}
            grouped={partInInteractionGroup(def, 'root', inGroupAt(state, owner, node.id))}
            tokens={tokens}
            image={rootImage}
            hoverPresets={presetsAt(state, owner, node, node.overrides?.root, 'root')}
            onSet={onStyle('root')}
            onReset={(sc, states) => void applyOps(styleResets({ type: 'node.resetStyles', owner, nodeId: node.id, partId: 'root' }, sc, states), forLabel(state, resetWords('Reset overrides', states), refTo(owner, node.id)))}
            target={`the ${def.name.toLowerCase()} itself`}
          />
        </Section>
      )}
      {codeStyled && (
        // With a Part picker, the picker names the part; the heading keeps only the count.
        <Section title="Style" id="style" defaultOpen={false} level={LEVEL} scope={[Object.keys(def.parts).length > 1 ? '' : styledPart === 'root' ? whole : (def.parts[styledPart]?.label ?? whole), overrides ? changes(overrides) : ''].filter(Boolean).join(' · ') || undefined}>
          {Object.keys(def.parts).length > 1 && (
            // On the style rows' rail, so the part reads as the first choice of the list rather than a form of its own.
            <div className="style-row style-part">
              <div className="style-label">
                <label htmlFor={`${node.id}-style-part`}>Part</label>
              </div>
              <div className="style-control">
                <select id={`${node.id}-style-part`} className="select sm grow" value={styledPart} onChange={(e) => setCodePart(e.target.value)}>
                  {Object.entries(def.parts).map(([id, p]) => (
                    <option key={id} value={id}>
                      {id === 'root' ? `Whole ${def.name.toLowerCase()}` : p.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
          <CodeImportantNote name={def.name} props={codeImportant} />
          <StyleControls
            key={styledPart}
            styles={node.overrides?.[styledPart]}
            inherited={undefined}
            wideColumns
            allowed={placementStyleControls(def, styledPart, codeStyled) ?? undefined}
            // A part inside the code sits in markup no tree describes: only the whole component can be told apart.
            gridChild={styledPart === 'root' && isGridChild(state, selection, scope)}
            grouped={partInInteractionGroup(def, styledPart, inGroupAt(state, owner, node.id))}
            tokens={tokens}
            hoverPresets={presetsAt(state, owner, node, node.overrides?.[styledPart], styledPart, undefined, styledPart === 'root' ? undefined : def.parts[styledPart]?.label)}
            onSet={onCodeStyle(styledPart)}
            onPreview={previewCodeStyle(styledPart)}
            onReset={(sc, states) => void applyOps(styleResets({ type: 'node.resetStyles', owner, nodeId: node.id, partId: styledPart }, sc, states), forLabel(state, resetWords('Reset overrides', states), here, styledPart === 'root' ? undefined : def.parts[styledPart]?.label))}
            statePart={styledPart === 'root' ? undefined : styledPart}
            target={styledPart === 'root' ? `the ${def.name.toLowerCase()} itself` : `the ${def.parts[styledPart].label.toLowerCase()}`}
          />
        </Section>
      )}
      {/* Only when there is something to do with the component; what it is, on demand beside the section's name. */}
      {(componentActions || imported) && (
      <Section title="Component" id="component" defaultOpen={false} level={LEVEL} scope={shell ? undefined : `Used ${uses === 1 ? 'once' : `${uses} times`}`} actions={def.description ? <InfoTip label={def.name}>{def.description}</InfoTip> : undefined}>
        {imported && (
          <p className="insp-note muted" data-component-imported>
            {imported}
          </p>
        )}
        <div className="action-grid">
          {def.kind === 'managed' && (
            <button className="btn btn-sm" onClick={editEverywhere}>
              <Pencil /> Edit everywhere…
            </button>
          )}
          {switchAll > 1 && (
            <Tooltip state={`Every placement switches to one copy of its code${needsDev ? '. Needs Developer mode' : ''}`}>
              <button className="btn btn-sm" onClick={editEverywhere}>
                <Pencil /> Switch all {switchAll} to a copy…
              </button>
            </Tooltip>
          )}
          {copyable && (
            <Tooltip state="Then paste it to add another placement">
              <button className="btn btn-sm" onClick={() => void copyComponent(def.id)}>
                <ClipboardCopy /> Copy component
              </button>
            </Tooltip>
          )}
          {canMakeUnique && (
            <Tooltip state={`A separate copy for this placement, so its ${def.kind === 'code' ? 'code' : 'design'} can change on its own${needsDev ? '. Needs Developer mode' : ''}`}>
              <button className="btn btn-sm" onClick={makeUnique}>
                <Split /> Make unique…
              </button>
            </Tooltip>
          )}
          {canDuplicate(def, dev) && !insertCopies && (
            <Tooltip state="A new component; this placement keeps the original">
              <button className="btn btn-sm" onClick={duplicateComponent}>
                <Copy /> Duplicate component…
              </button>
            </Tooltip>
          )}
          {dev && def.kind === 'managed' && (
            <Tooltip state="An editable Svelte copy">
              <button className="btn btn-sm" onClick={() => void convertToCode()}>
                <Code /> Convert to code
              </button>
            </Tooltip>
          )}
          {dev && (
            <button className="btn btn-sm" onClick={viewSource}>
              <FileCode2 /> {def.kind === 'code' && def.owner === 'project' ? 'Edit code' : 'View source'}
            </button>
          )}
        </div>
      </Section>
      )}
      <Section title="Advanced" id="advanced" defaultOpen={false} level={LEVEL} scope={[node.anchor && `#${node.anchor}`, entrance && appearSummary(state, owner, node)].filter(Boolean).join(' · ') || undefined}>
        <Field label="Layer name">
          <DraftInput recover={`${owner.kind}:${owner.id}:${node.id}|name`} value={node.name ?? ''} placeholder={def.name} onCommit={(v) => void applyOps([{ type: 'node.rename', owner, nodeId: node.id, name: v }], editLabel(state, 'Rename', here, v.trim() ? `to ${v.trim()}` : undefined))} />
        </Field>
        {(anchorCapable(state, def) || !!node.anchor) && (
          <Field label="Anchor ID" info={`Lets links jump straight to this ${shell && noun === 'section' ? 'part of every page that shows it' : noun}, as #${node.anchor || 'pricing'}. Choose it in a link’s Section.`}>
            <DraftInput recover={`${owner.kind}:${owner.id}:${node.id}|anchor`} value={node.anchor ?? ''} placeholder="e.g. pricing" onCommit={(v) => void applyOps([{ type: 'node.setContent', owner, nodeId: node.id, field: 'anchor', value: v.trim() }], forLabel(state, v.trim() ? 'Set anchor' : 'Clear anchor', here))} />
          </Field>
        )}
        {/* One left from before the component changed shows, so it can be cleared. */}
        {(entrance || node.appear !== undefined || node.appearFrom !== undefined || node.appearDelay !== undefined) && <EntranceField state={state} owner={owner} node={node} />}
        {webMcpOn(state.site) && isWebMcpForm(def) && <FormToolFields state={state} owner={owner} node={node} def={def} />}
        {dev && (
          <p className="mono faint insp-note" style={{ userSelect: 'text' }}>
            {node.id} · {def.id}
          </p>
        )}
      </Section>
    </>
  );
}

/** Says which properties a code component's own code marks important, which styles set here cannot beat. */
/** Whether the Inspector offers a container the Carousel switch: a bulleted list, or any element left with the mark, so it can be taken off. */
const carouselOffered = (node: GraphNode): node is ElementNode => node.kind === 'element' && (node.tag === 'ul' || node.carousel !== undefined);

/** Makes a bulleted list a carousel (`ElementNode.carousel`). */
function CarouselSwitch({ state, owner, node }: { state: ProjectState; owner: OwnerRef; node: ElementNode }) {
  // Any mark shows as on, so a damaged one (`false` or text in a hand-edited document) can be taken off too.
  const on = node.carousel !== undefined;
  // Turning it off is always open; turning it on is not while the list is itself a link.
  const blocked = !on && !isCarouselTrack({ ...node, carousel: true });
  return (
    <SwitchRow
      checked={on}
      disabled={blocked}
      label="Carousel"
      hint={blocked ? 'Only a bulleted list (ul) that is not itself a link or opens something when clicked can be a carousel.' : undefined}
      info="The list scrolls sideways a slide at a time, with Previous and Next buttons when its slides don’t all fit. Use a Horizontal stack layout that doesn’t wrap, or leave Layout unset: any other layout keeps its own arrangement."
      onChange={(v) => void applyOps([{ type: 'node.setContent', owner, nodeId: node.id, field: 'carousel', value: v }], forLabel(state, v ? 'Turn on carousel' : 'Turn off carousel', refTo(owner, node.id)))}
    />
  );
}

/**
 * Marks a container as an interaction group (a card): hovering it, or focus inside it, shows the group states of the
 * elements inside it.
 */
function GroupSwitch({ owner, node }: { owner: OwnerRef; node: ElementNode }) {
  return (
    <SwitchRow
      checked={node.interactionGroup === true}
      label="Interaction group"
      info="Hovering it, or focus anywhere inside it, shows the Group hover and Group focus styles of the elements inside it. A group inside it is a group of its own: what that one holds follows it instead."
      onChange={(v) => void applyOps([{ type: 'node.setContent', owner, nodeId: node.id, field: 'interactionGroup', value: v }], v ? 'Make interaction group' : 'Turn off interaction group')}
    />
  );
}

function CodeImportantNote({ name, props }: { name: string; props: string[] }) {
  if (!props.length) return null;
  return (
    <p className="insp-note muted">
      {name}’s own code marks {props.map((p) => `“${p}”`).join(', ')} as !important, so a style set here for {props.length === 1 ? 'it' : 'those'} may not show. Remove !important from the component’s source to let these styles win.
    </p>
  );
}

/** The code component a placement renders: its own, or the one at the root of the designs it places. */
function renderedCode(state: ProjectState, node: GraphNode): ComponentDefinition | undefined {
  for (let n: GraphNode | undefined = node, seen = new Set<string>(); n?.kind === 'instance' && !seen.has(n.definitionId); ) {
    seen.add(n.definitionId);
    const def: ComponentDefinition | undefined = state.components[n.definitionId];
    if (def?.kind === 'code') return def;
    n = def?.tree?.nodes[def.tree.rootIds[0]];
  }
  return undefined;
}

/**
 * A part of a placed component. `everywhere` is the component being edited everywhere when the part belongs to a
 * component placed in its design: changes then go to that design, for every placement of it.
 */
/**
 * What the placement a selection belongs to is called (#661): a component when it sits inside another component, a
 * layout or a slot, or is made to go inside layouts; otherwise one of the page's sections.
 */
function placementNoun(state: ProjectState, sel: ElementRef): 'section' | 'component' {
  return sel.instancePath.length > 1 || placementRole(state, sel.owner, sel.instancePath[0] ?? sel.nodeId) === 'element' ? 'component' : 'section';
}

/** Where the Inspector's hover presets go for `node` (or its part, or one item of it), or nowhere when its tree is gone. */
function presetsAt(state: ProjectState, owner: OwnerRef, node: GraphNode, styles: ResponsiveStyles | undefined, partId?: string, itemId?: string, subject?: string): HoverPresetsAt | undefined {
  let tree: NodeTree;
  try {
    tree = getTree(state, owner);
  } catch {
    return undefined;
  }
  return { owner, nodeId: node.id, ...(partId !== undefined ? { partId } : {}), ...(itemId !== undefined ? { itemId } : {}), target: hoverPresetTarget(state.components, tree, node, partId), styles, ...(subject ? { subject } : {}) };
}

function PartInspector({ state, selection, tokens, everywhere }: { state: ProjectState; selection: ElementRef; tokens: Tokens; everywhere?: ComponentDefinition }) {
  const templateMode = useStore((s) => s.templateMode);
  const scope = useStore((s) => s.styleScope);
  const styleItems = useStyleCopyItems(selection);
  const deleteItems = useDeletePartItems(selection);
  const devUrl = useDevUrl();
  const r = resolveRef(state, selection);
  const def = r.def!;
  const inst = r.instance!;
  const node = r.node!;
  const nested = selection.instancePath.length > 1;
  const owner = selection.owner;
  const partId = selection.partId;
  const part = partId ? def.parts[partId] : undefined;
  const parent = parentOf(selection);
  const noun = placementNoun(state, selection);
  const itemId = selection.itemPath?.[selection.itemPath.length - 1];
  const title = part?.label ?? refLabel(state, selection);

  // Content bound to this part
  const bindings: Array<{ prop?: string; item?: string; kind: string }> = [];
  const pushB = (v: unknown, kind: string) => {
    if (!isBinding(v) || '$entry' in v) return;
    const b = '$prop' in v ? { prop: v.$prop, kind } : { item: v.$item, kind };
    const seen = bindings.find((x) => x.prop === b.prop && x.item === b.item);
    if (!seen) bindings.push(b);
    // One object can hold a button's label and its link: it is flagged where the link is.
    else if (kind === 'link') seen.kind = 'link';
  };
  if (node.kind === 'text') pushB(node.text, 'text');
  // A heading's level, when its placement chooses it, sits beside its words: it changes the outline, never the look.
  // A level shared by every item is left to the section when the words are each item's own, so neither says "this one only" wrongly.
  if (node.kind === 'text' && !(isBinding(node.text) && '$item' in node.text && isBinding(node.tag) && '$prop' in node.tag)) pushB(node.tag, 'tag');
  if (node.kind === 'image') pushB(node.image, 'image');
  if (node.kind === 'link') (pushB(node.label, 'label'), pushB(node.link, 'link'), pushB(node.icon, 'icon'));
  if (node.kind === 'element') pushB(node.link, 'link');
  if (node.kind === 'icon') pushB(node.icon, 'icon');
  // A component placed in the design (in one of its lists, say) shows what its values are bound to: the selected
  // item's own fields, or the section's properties.
  if (node.kind === 'instance') for (const v of Object.values(node.props)) pushB(v, 'value');
  const contentList = Object.entries(def.properties).find(([, p]) => p.type === 'list' && bindings.some((b) => b.item && b.item in (p as { fields: object }).fields))?.[0];
  // A structural part (a card itself) has no content binding, but it still repeats once per list item:
  // find the list from the repeat that encloses it, so its Style scope says "All 3 cards" too.
  const repeatList = enclosingRepeatProp(def, node.id);
  // The repeat that encloses the part names its list exactly; a field-name match is only a fallback.
  const listProp = (repeatList && def.properties[repeatList]?.type === 'list' ? repeatList : undefined) ?? contentList;
  const listSchema = listProp ? (def.properties[listProp] as Extract<ComponentDefinition['properties'][string], { type: 'list' }>) : undefined;
  // A computed list's items are the pages it shows where it is placed (each row's ID is its page's).
  // In a collection's layout, the rows of the entry the canvas shows it on.
  const sample = templateMode && parent.owner.kind === 'template' && !parent.instancePath.length ? { entryId: templateMode.entryId, nodeId: parent.nodeId } : undefined;
  const feedRows = listSchema?.feed ? placedFeedRows(state, listSchema, parent?.owner, def.properties, inst.props as Record<string, unknown>, sample) : undefined;
  // A list the outer design fills in from one of its own properties is not this placement's to list here.
  const ownList = listProp ? (inst.props[listProp] ?? listSchema?.default) : undefined;
  // A list connected to a collection shows its entries (#3018): each card is one entry, changed in Content's writer, so
  // none has fields, a style or a place in the list of its own here.
  const connectedRows = !nested && !feedRows && listProp && Object.hasOwn(inst.listSources ?? {}, listProp) ? (connectedListItems(state, def, inst, listProp, owner.kind === 'template' || owner.kind === 'archive' ? { entry: { collectionId: owner.id, entryId: owner.kind === 'template' ? (templateMode?.entryId ?? '') : '' } } : {}) ?? []) : undefined;
  const listItems = feedRows ?? connectedRows ?? (Array.isArray(ownList) ? (ownList as Array<Record<string, unknown>>) : []);
  // The entry the selected card or row shows, when it shows one.
  const fromEntry = !everywhere ? entryAt(state, selection, templateMode && !templateMode.archive ? templateMode.entryId : null) : null;
  const itemLabel = listSchema?.itemLabel.toLowerCase() ?? 'item';
  const listLabel = listSchema?.label.toLowerCase() ?? 'items';
  const itemIndex = itemId ? listItems.findIndex((x) => x.id === itemId) : -1;
  const partName = (part?.label ?? 'part').toLowerCase();
  const n = listItems.length;
  const instOwner = owner;
  const instNodeId = selection.instancePath[0];
  // Edits join the same field's last edit. In a component's design the same node IDs can recur in another design
  // copied from it, so the key names the design too, as its row in Layers does.
  const keyAt = everywhere ? `${everywhere.id}:${instNodeId}` : instNodeId;
  // A refused edit that would empty a required value is said at its field, not in a toast.
  const { claim, refused } = useFieldRefusals(`${instOwner.kind}:${instOwner.id}:${instNodeId}`);
  // A part shown once per item of the list (a card) can also be styled for the selected item alone.
  const itemList = !nested && partId && owner.kind !== 'component' ? repeatedPartList(def, partId) : undefined;
  const canStyleItem = !!itemList && itemList === listProp && !!itemId && itemIndex >= 0 && !connectedRows;
  // The selected item has left the list (removed, or an undo took it back): neither its own style nor the shared
  // one is what the author picked, so nothing is offered until they select again. An entry's card is never one.
  const itemGone = !!itemList && itemList === listProp && !!itemId && itemIndex < 0 && !connectedRows;
  const ownItemStyles = canStyleItem ? itemStylesOf(def, inst, partId!, itemId!) : undefined;
  // Another part of the same card keeps the choice made there: "This card" stays this card.
  const reachKey = canStyleItem ? itemReachKey(owner, selection.instancePath[0], itemId!) : '';
  const [reach, setReachState] = useState<'all' | 'item'>(() => (reachKey && reachByItem.get(reachKey)) || (ownItemStyles ? 'item' : 'all'));
  const setReach = (r: 'all' | 'item') => {
    if (reachKey) reachByItem.set(reachKey, r);
    setReachState(r);
  };
  // The canvas's spacing handles write where this says, while the Inspector shows it: hidden, it says nothing, and the
  // handles follow the card's remembered reach, as they do with nothing open here (lib/hideable).
  const hidden = usePanelHidden();
  useEffect(() => (reachKey && !hidden ? showReach(reachKey, reach) : undefined), [reachKey, reach, hidden]);
  const oneItem = canStyleItem && reach === 'item';
  const itemName = (it: Record<string, unknown> | undefined, i: number) => {
    const t = listSchema?.titleField ? it?.[listSchema.titleField] : undefined;
    return typeof t === 'string' && t.trim() ? `“${t.trim()}”` : `${listSchema?.itemLabel ?? 'Item'} ${i + 1}`;
  };
  const thisItem = itemIndex >= 0 ? itemName(listItems[itemIndex], itemIndex) : '';
  // Items of this placement that keep styles of their own, listed under the shared style so they can be found again.
  const styledItems = itemList && itemList === listProp && partId && !connectedRows ? Object.keys(liveItemStyles(def, inst, partId)?.items ?? {}).map((id) => ({ id, index: listItems.findIndex((x) => x.id === id) })).filter((x) => x.index >= 0) : [];
  // Style reach, worded the same in the header and on the Style heading.
  const styleReach = oneItem ? `this ${partName} only` : n === 1 ? `the 1 ${partName}` : `all ${n} ${partName}s`;
  const kind = elementKind(node);
  const parentName = inst.name ?? def.name;
  // Which item of the list this part is in, or that it is in every one: said once, beside the section it belongs to.
  const itemPos = !listSchema || nested ? '' : itemIndex >= 0 ? `${itemLabel} ${itemIndex + 1} of ${n}` : itemId ? '' : n === 1 ? `the one ${itemLabel}` : `every ${itemLabel}`;
  const parentLink = (
    <>
      Part of{' '}
      <Tooltip state={`Select the whole ${noun}`} shortcut="stepOut">
        <button className="link-btn" onClick={() => selectAndFocus(parent)}>
          {parentName}
        </button>
      </Tooltip>
      {itemPos ? (
        <>
          {' '}
          <span className="insp-kind-pos">· {itemPos}</span>
        </>
      ) : null}
    </>
  );
  // The section's other parts, one click away; this one checked. A part repeated over the same list as this one stays
  // on the same item, so moving from one card's title to its icon never widens the edit to every card.
  const siblings = !nested && !everywhere && def.kind === 'managed' ? Object.keys(def.parts).filter((p) => p !== 'root') : [];
  const selectSibling = (p: string) => {
    if (p === partId) return focusName();
    const sameItem = !!selection.itemPath?.length && !!repeatList && enclosingRepeatProp(def, def.parts[p].nodeId) === repeatList;
    selectAndFocus({ owner, instancePath: selection.instancePath, nodeId: def.parts[p].nodeId, partId: p, ...(sameItem ? { itemPath: selection.itemPath } : {}) });
  };
  const reachId = useId();
  const hasContent = !nested && bindings.length > 0;
  // A repeated link whose visible text and destination are two fields of the selected item (a contact method).
  const textField = node.kind === 'link' && isBinding(node.label) && '$item' in node.label ? node.label.$item : undefined;
  const linkField = node.kind === 'link' && isBinding(node.link) && '$item' in node.link ? node.link.$item : undefined;
  const linkPair = !nested && listProp && textField && linkField ? itemLinkPairs(def, listProp).find((p) => p.text === textField && p.link === linkField) : undefined;
  const pairedItem = linkPair && itemId ? listItems.find((x) => x.id === itemId) : undefined;
  // A clicked button with no link (the one rendered for this item): flag its link field and offer to hide it, then
  // select the section, since the button is gone.
  const at = (selection.itemPath ?? []).join(',');
  const unlinked = node.kind === 'link' && !nested ? unlinkedAt(state, instOwner, instNodeId).find((b) => b.defNodeId === node.id && (b.itemPath ?? []).join(',') === at) : undefined;
  const hideAction = unlinked?.hide
    ? {
        label: 'Hide button',
        run: async () => {
          if (await applyOps([hideButtonOp(instOwner, instNodeId, unlinked.hide!)], `Hide ${unlinked.label ? `“${unlinked.label}” ` : ''}button in ${subjectWords(state, refTo(instOwner, instNodeId))}`)) selectAndFocus(parent);
        }
      }
    : undefined;
  const flagged = (kind: string) => (kind === 'link' && unlinked?.link ? { error: unlinkedNote(unlinked), action: hideAction } : {});
  // The field that sets the flagged button's link, for the problem row's way to it.
  const linkBinding = bindings.find((b) => b.kind === 'link');
  const linkSlot = linkBinding?.prop ?? linkBinding?.item;
  // Content reach comes from the binding: an item field is per item, a section property is shared by every item.
  const perItem = bindings.some((b) => b.item);
  // A placed component can read both an item's fields and the section's properties: no one reach covers them all.
  const mixedReach = !!listSchema && !nested && perItem && bindings.some((b) => b.prop);
  // The item this part belongs to stays revealed on the page while it is selected: picking an answer inside a question
  // the inspector opened must not close that question under the pointer.
  const reveal = useRevealedItem(!nested && listProp && !feedRows && !connectedRows && itemIndex >= 0 ? { ref: parent, list: listProp } : undefined, itemIndex >= 0 ? (listItems[itemIndex] as ListItem) : undefined, true);
  // A cropped image part chooses its focal point on its own picture (the selected item's, for a repeated one),
  // over the rules the exported site puts under this placement's: the selected variants, then the design.
  const partImage =
    part && node.kind === 'image'
      ? focusImage(state, devUrl, shownImage(state, selection, node.image), [selectedVariantStyles(def, inst.variants, part.nodeId), [def.tree?.nodes[part.nodeId]?.styles]], listSchema && !itemId ? `Select one ${itemLabel} on the page to see its picture here.` : 'This picture can’t be shown here.')
      : undefined;
  // One item's picture: the style every item shares is the strongest rule under the item's own.
  const itemImage =
    part && node.kind === 'image' && oneItem
      ? focusImage(state, devUrl, shownImage(state, selection, node.image), [[inst.overrides?.[partId!]], selectedVariantStyles(def, inst.variants, part.nodeId), [def.tree?.nodes[part.nodeId]?.styles]], 'This picture can’t be shown here.')
      : undefined;
  // Rows the shared style uses show for one item too, so the item can change what every item was given.
  // Resting values only: a hover, focus or pressed value has no control of its own here.
  const sharedRows = (controls: string[] | undefined) =>
    controls && [...new Set([...controls, ...Object.entries(inst.overrides?.[partId!] ?? {}).flatMap(([k, sc]) => (parseStyleScopeKey(k)?.state === undefined ? Object.keys(sc ?? {}) : []))])];

  return (
    <>
      <Header
        title={title}
        kind={parentLink}
        tone={everywhere ? 'definition' : owner.kind === 'shell' || owner.kind === 'template' ? 'shared' : 'local'}
        icon={kind.icon}
        actions={everywhere ? <DoneButton /> : <SelectionActions title={title} selection={selection} items={[{ label: `Select ${parentName}`, icon: <Component />, shortcut: 'Esc', onSelect: () => selectAndFocus(parent) }, ...(styleItems.length ? [{ separator: true }, ...styleItems] : []), ...deleteItems]} />}
      >
        {everywhere ? (
          <EverywhereScope state={state} def={everywhere} />
        ) : (
          <OwnerScope
            owner={owner}
            state={state}
            aside={
              siblings.length > 1 && (
                <span className="insp-mini-row">
                  <PartsButton title={parentName} parts={siblings.map((p) => ({ label: def.parts[p].label, current: p === partId, select: () => selectSibling(p) }))} />
                </span>
              )
            }
          />
        )}
      </Header>
      <Problems>
        {unlinked?.link && linkSlot && (
          <Problem onGo={() => revealContentField('part-content', linkSlot)} go="Choose a link">
            <strong>Visitors won’t see this button.</strong> It has no link yet.
          </Problem>
        )}
        {unlinked && !unlinked.link && !everywhere && (
          <Problem onGo={def.kind === 'managed' ? () => setState({ modal: { kind: 'edit-definition', ref: parent } }) : undefined} go="Edit everywhere…">
            <strong>Visitors won’t see this button.</strong> Its link is set in the {noun}’s design: edit it everywhere and select the button to give it one.
          </Problem>
        )}
      </Problems>
      {fromEntry && (
        <Section title="Entry" id="part-entry" level={LEVEL}>
          <EntrySourceNote state={state} selection={selection} />
        </Section>
      )}
      {nested ? (
        <Section title="Content" id="part-content" level={LEVEL}>
          <p className="muted insp-note">This belongs to a component inside {def.name}. Change it with Edit everywhere on that component, or make {def.name} unique.</p>
        </Section>
      ) : fromEntry && connectedRows && !bindings.some((b) => b.prop) ? null : bindings.length ? (
        // When some of this part's words are the card's own and some every card shares, each field says which instead.
        <Section title="Content" id="part-content" level={LEVEL} scope={mixedReach ? undefined : listSchema ? (perItem ? (itemId ? `This ${itemLabel} only` : `Each ${itemLabel}`) : `Every ${itemLabel}`) : everywhere ? 'Same in every placement' : undefined}>
          {/* The placement this part belongs to: the same place its whole-section fields have. */}
          <FieldHome root={`${instOwner.kind}:${instOwner.id}:${instNodeId}`} alive={nodeAlive(instOwner, instNodeId)}>
            {bindings.map((b, i) => {
              if (b.prop) {
                const schema = def.properties[b.prop];
                if (!schema) return null;
                // Filled in from a property of the design this component sits in: that property's default.
                const forwarded = everywhere ? forwardedBinding(inst.props[b.prop]) : null;
                if (forwarded) return <ForwardedDefault key={i} state={state} def={everywhere!} binding={forwarded} input={b.prop} />;
                // Filled in from each item of a list the design repeats it over.
                if (isBinding(inst.props[b.prop]))
                  return (
                    <p key={i} className="muted insp-note">
                      {schema.label}: each item of the list it repeats over has its own.
                    </p>
                  );
                return (
                  <div key={i} data-field={b.prop}>
                  <CountsLinks.Provider value={countsLinks(def)}>
                  <PropField
                    name={b.prop}
                    schema={asCodeTakes(state, def, b.prop, schema)}
                    value={inst.props[b.prop] ?? schema.default}
                    state={state}
                    hint={mixedReach ? `Same in every ${itemLabel}.` : everywhere ? undefined : siteNameHint(state, inst, b.prop, () => void applyOps([{ type: 'instance.setProp', owner: instOwner, nodeId: instNodeId, prop: b.prop!, value: state.site.name }], `Use the site name in ${subjectWords(state, refTo(instOwner, instNodeId))}`))}
                    everywhere={!!everywhere}
                    template={everywhere && instOwner.kind === 'component' && instOwner.id === everywhere.id ? templateKindOf(state, everywhere.id) : null}
                    onChange={(v, edit) => void claim(b.prop!, {}, () => applyWith(edit, [{ type: 'instance.setProp', owner: instOwner, nodeId: instNodeId, prop: b.prop!, value: v }], fieldLabel(state, schema.label, refTo(instOwner, instNodeId)), `${keyAt}:${b.prop}`))}
                    onField={(field, v, edit) => void claim(b.prop!, { field }, () => applyWith(edit, [{ type: 'instance.setProp', owner: instOwner, nodeId: instNodeId, prop: b.prop!, field, value: v }], fieldLabel(state, schema.label, refTo(instOwner, instNodeId)), `${keyAt}:${b.prop}:${field}`))}
                    onList={(op) => claim(b.prop!, op.kind === 'field' ? { itemId: op.itemId, field: op.field } : {}, () => applyListOp(instOwner, instNodeId, b.prop!, op, fieldLabel(state, schema.label, refTo(instOwner, instNodeId)), undefined, !!everywhere))}
                    refused={refused(b.prop!)}
                    read={() => readProp(instOwner, instNodeId, b.prop!)}
                    alive={propAlive(instOwner, instNodeId, b.prop!)}
                    itemAlive={(itemId, field) => rowAlive(instOwner, instNodeId, b.prop!, itemId, field)}
                    onTable={(edit) => claim(b.prop!, {}, () => applyTableEdit(instOwner, instNodeId, b.prop!, edit, fieldLabel(state, schema.label, refTo(instOwner, instNodeId))))}
                    linkPairs={schema.type === 'list' ? itemLinkPairs(def, b.prop!) : undefined}
                    {...flagged(b.kind)}
                    place={schema.type === 'list' ? { ref: parent, list: b.prop! } : undefined}
                    pickImages={pickImagesField(def, b.prop, schema)}
                  />
                  </CountsLinks.Provider>
                  </div>
                );
              }
              // A computed row's fields come from its page, and an entry's card's from its entry: said once, below.
              if (feedRows || connectedRows) return null;
              if (listProp && listSchema && itemId) {
                const field = listSchema.fields[b.item!];
                const item = listItems.find((x) => x.id === itemId);
                if (!field || !item) return null;
                const edit = (v: unknown, pending?: PendingEdit) =>
                  void claim(listProp, { itemId, field: b.item! }, () => applyWith(pending, [{ type: 'instance.setProp', owner: instOwner, nodeId: instNodeId, prop: listProp, itemId, field: b.item!, value: v }], listEditLabel(getState().snapshot?.state ?? state, instOwner, instNodeId, listProp, { kind: 'field', itemId, field: b.item! }, `Edit ${field.label}`, !!everywhere), `${keyAt}:${listProp}:${itemId}:${b.item}`));
                // A page list's card says where an empty field's text comes from.
                const teaser = teaserFieldNote(state, listSchema, item, b.item!);
                // An item without its own value for the field shows the field's default, on the site and here.
                const value = Object.hasOwn(item, b.item!) ? item[b.item!] : field.default;
                return (
                  <div key={`${itemId}:${b.item}`} data-field={b.item} {...reveal.handlers}>
                    {/* The same place as this row's field in the section's own list, so text kept there is found here too. */}
                    <FieldHome part={`prop:${listProp}|item:${itemId}:${b.item}`} alive={rowAlive(instOwner, instNodeId, listProp, itemId, b.item!)}>
                      <CountsLinks.Provider value={countsLinks(def)}>
                      <ScalarField schema={asCodeTakes(state, def, listProp, field, b.item!)} value={value} state={state} onChange={edit} hint={teaser?.hint ?? (mixedReach ? `This ${itemLabel} only.` : undefined)} placeholder={teaser?.placeholder} onLive={field.type === 'string' ? reveal.typed(b.item!) : undefined} onRevert={field.type === 'string' ? reveal.reverted(b.item!) : undefined} {...flagged(b.kind)} {...(refused(listProp)({ itemId, field: b.item! }) ? { error: refused(listProp)({ itemId, field: b.item! }) } : {})} />
                      </CountsLinks.Provider>
                    </FieldHome>
                  </div>
                );
              }
              return null;
            })}
          </FieldHome>
          {linkPair && pairedItem && itemId && (
            <ContactMismatch text={pairedItem[linkPair.text]} link={pairedItem[linkPair.link]} onRepair={(link, label, revision) => applyListOp(instOwner, instNodeId, listProp!, { kind: 'repair', itemId, field: linkPair.link, value: link, label, revision }, label)} />
          )}
          {feedRows && perItem && <ComputedItemNote state={state} entryId={itemId && feedRows.some((r) => r.id === itemId) ? itemId : undefined} listLabel={listLabel} />}
          {connectedRows && perItem && !fromEntry && <p className="muted insp-note">Each {itemLabel} shows one entry of {listSourceCollection(state, owner, inst, listProp!)?.settings.name ?? 'a collection'}, and is changed in that entry. Click one on the page to see which.</p>}
          {listSchema && !feedRows && !connectedRows && perItem && !itemId && <p className="muted insp-note">Each {itemLabel} has its own text. {everywhere ? (Array.isArray(ownList) ? 'Open the list to edit them.' : `Each placement of ${everywhere.name} fills them in.`) : 'Click one on the page to change it, or open the list to edit them all.'}</p>}
          {listSchema && !feedRows && !connectedRows && Array.isArray(ownList) && (
            <button className="btn btn-sm insp-inline-btn" onClick={() => openList(parent, listProp!, itemId ?? (listItems[0]?.id as string | undefined), !!itemId)}>
              <List /> {itemId ? `Show in ${listLabel} list` : `Open ${listLabel} list`}
            </button>
          )}
        </Section>
      ) : node.kind === 'element' ? null : (
        // A structural part (a container) has nothing to write in, so it opens on Style. Fixed words or pictures say where they are set.
        <Section title="Content" id="part-content" level={LEVEL}>
          <p className="muted insp-note">
            {everywhere
              ? `This is fixed in the ${def.name} design. To change it, click Done editing, then edit ${def.name} everywhere.`
              : `This is fixed in the ${noun}’s design. To change it, select ${parentName} and choose Edit everywhere, or Make unique for just this placement.`}
          </p>
        </Section>
      )}
      {part && !nested && def.kind === 'managed' && (
        <Section
          title="Style"
          id="part-style"
          level={LEVEL}
          // Said here even with the choice below, so a closed Style still says which cards it changes.
          scope={[listSchema ? styleReach.charAt(0).toUpperCase() + styleReach.slice(1) : '', countStyles(oneItem ? ownItemStyles : inst.overrides?.[partId!]) ? changes(countStyles(oneItem ? ownItemStyles : inst.overrides?.[partId!])) : ''].filter(Boolean).join(' · ') || undefined}
        >
          {canStyleItem && (
            <div className="field">
              {/* Named "Apply to: style which plan cards", so the choice says what it is for when heard on its own. */}
              <div className="field-label" id={reachId}>
                Apply to<span className="sr-only">: style which {partName}s</span>
              </div>
              <Segmented
                radio
                full
                labelledBy={reachId}
                value={reach}
                onChange={setReach}
                options={[
                  // Named by their visible text: a title would replace it as the accessible name.
                  { value: 'all', label: n === 1 ? `The ${partName}` : `All ${n} ${partName}s` },
                  { value: 'item', label: `This ${partName}` }
                ]}
                describedBy={oneItem ? `${reachId}-note` : undefined}
              />
              {oneItem && (
                <div className="field-hint" id={`${reachId}-note`}>
                  Only {thisItem} changes. Anything it doesn’t set follows the style all {listLabel} share.
                </div>
              )}
            </div>
          )}
          {(() => {
            // A part that is a code component placed in the design: styles beat its selectors, not its important values.
            const code = renderedCode(state, node);
            return code && codeTakesOverrides(code) ? <CodeImportantNote name={code.name} props={codeImportantProps(code)} /> : null;
          })()}
          {itemGone ? (
            <p className="muted insp-note">
              This {itemLabel} is no longer in the list. Select another {itemLabel}, or{' '}
              <button className="link-btn" onClick={() => selectAndFocus(parent)}>
                select {parentName}
              </button>
              .
            </p>
          ) : oneItem ? (
            <>
              <StyleControls
                key={`item:${itemId}`}
                styles={ownItemStyles}
                inherited={sharedPartStyles(def, part.nodeId, inst, partId!)}
                wideColumns
                // Rows the shared style uses show here too, so the item can change what every item was given.
                allowed={sharedRows(partStyleControls(def, partId!))}
                gridChild={isGridChild(state, selection, scope)}
                grouped={partInInteractionGroup(def, partId!, inGroupAt(state, owner, inst.id))}
                tokens={tokens}
                image={itemImage}
                resetLabel="Reset to shared style"
                target={thisItem}
                layers={[...designLayers(def, part.nodeId, inst.variants), { styles: inst.overrides?.[partId!], strength: 3 }]}
                hoverPresets={nested ? undefined : presetsAt(state, instOwner, inst, ownItemStyles, partId, itemId, thisItem)}
                onSet={(property, value, expectedRevision, inState) =>
                  commitOps(
                    [{ type: 'node.setStyle', owner: instOwner, nodeId: instNodeId, partId, itemId, ...styleAt(scope, inState), property, value }],
                    styleLabel(state, property, refTo(instOwner, instNodeId), thisItem, value, inState),
                    styleKey(property, JSON.stringify([keyAt, partId, itemId, styleScopeKey(scope, inState), property])),
                    expectedRevision
                  )
                }
                onReset={(sc, states) =>
                  void applyOps(
                    styleResets({ type: 'node.resetStyles', owner: instOwner, nodeId: instNodeId, partId, itemId }, sc, states),
                    states?.length ? forLabel(state, resetWords('', states), refTo(instOwner, instNodeId), thisItem) : `Reset ${thisItem} to shared style in ${subjectWords(state, refTo(instOwner, instNodeId))}`
                  )
                }
              />
            </>
          ) : (
            <>
              {styledItems.length > 0 && (
                <p className="muted insp-note">
                  {styledItems.length === 1 ? 'Styled on its own: ' : 'Styled on their own: '}
                  {styledItems.map((x, i) => (
                    <span key={x.id}>
                      {i > 0 ? ', ' : ''}
                      <Tooltip state="Show its own style, to change or reset it">
                        <button
                          className="link-btn"
                          // The selected card's own style is one choice away; any other card is selected.
                          onClick={() => {
                            if (x.id !== itemId || !canStyleItem) return selectAndFocus({ ...selection, itemPath: [x.id] });
                            // This link goes with the switch: focus moves to the choice it made.
                            setReach('item');
                            requestAnimationFrame(() => document.querySelector<HTMLElement>(`#dock-panel-inspect [aria-labelledby="${CSS.escape(reachId)}"] button[aria-pressed="true"]`)?.focus());
                          }}
                        >
                          {itemName(listItems[x.index], x.index)}
                        </button>
                      </Tooltip>
                    </span>
                  ))}
                  . Their own changes win over the shared style.
                </p>
              )}
              <StyleControls
                key="all"
                styles={inst.overrides?.[partId!]}
                inherited={shownDesign(def, part.nodeId, designStyles(def, part.nodeId, inst.variants))}
                layers={shownLayers(def, part.nodeId, designLayers(def, part.nodeId, inst.variants))}
                wideColumns
                allowed={partStyleControls(def, partId!)}
                // The style every item shares: no one item's own styles decide the box around it.
                gridChild={isGridChild(state, { ...selection, itemPath: undefined }, scope)}
                grouped={partInInteractionGroup(def, partId!, inGroupAt(state, owner, inst.id))}
                tokens={tokens}
                image={partImage}
                hoverPresets={nested ? undefined : presetsAt(state, instOwner, inst, inst.overrides?.[partId!], partId, undefined, part.label)}
                onSet={(property, value, expectedRevision, inState) =>
                  commitOps([{ type: 'node.setStyle', owner: instOwner, nodeId: instNodeId, partId, ...styleAt(scope, inState), property, value }], styleLabel(state, property, refTo(instOwner, instNodeId), part.label, value, inState), styleKey(property, `${keyAt}:${partId}:${styleScopeKey(scope, inState)}:${property}`), expectedRevision)
                }
                onReset={(sc, states) => void applyOps(styleResets({ type: 'node.resetStyles', owner: instOwner, nodeId: instNodeId, partId }, sc, states), forLabel(state, resetWords('Reset overrides', states), refTo(instOwner, instNodeId), part.label))}
              />
            </>
          )}
        </Section>
      )}
    </>
  );
}

/**
 * A part of a code placement that its author marked in the code (`data-so-part`): styled for this placement through
 * the part classes the code places, as the placement's own Part choice does.
 */
function CodePartInspector({ state, selection, tokens }: { state: ProjectState; selection: ElementRef & { partId: string }; tokens: Tokens }) {
  const scope = useStore((s) => s.styleScope);
  const styleItems = useStyleCopyItems(selection);
  const deleteItems = useDeletePartItems(selection);
  const r = resolveRef(state, selection);
  const def = r.def!;
  const inst = r.instance!;
  const owner = selection.owner;
  const partId = selection.partId;
  const part = def.parts[partId];
  const parent: ElementRef = { owner, instancePath: [], nodeId: inst.id };
  const parentName = inst.name ?? def.name;
  const noun = placementNoun(state, parent);
  const here = refTo(owner, inst.id);
  // Styles reach the part only through the classes the code places on it (so_o).
  const codeStyled = codeTakesOverrides(def);
  const allowed = placementStyleControls(def, partId, codeStyled);
  // A part its code shows once per item of a list (a card) can also be styled for the item it was picked in alone.
  // A list connected to a collection shows its entries, which are styled together (see codeItemMarks).
  const repeated = repeatedPartList(def, partId);
  const itemList = repeated && !Object.hasOwn(inst.listSources ?? {}, repeated) ? repeated : undefined;
  // The entry the selected card shows, for one of a list connected to a collection (#3018).
  const sample = useStore((s) => (s.templateMode && !s.templateMode.archive ? s.templateMode.entryId : null));
  const fromEntry = repeated && !itemList ? entryAt(state, selection, sample) : null;
  const listSchema = itemList ? (def.properties[itemList] as ListProp) : undefined;
  const listItems = itemList ? placementItems(def, inst, itemList) : [];
  const itemId = itemList && selection.itemPath?.length === 1 ? selection.itemPath[0] : undefined;
  const itemIndex = itemId ? listItems.findIndex((x) => x.id === itemId) : -1;
  const canStyleItem = itemIndex >= 0;
  const ownItemStyles = canStyleItem ? itemStylesOf(def, inst, partId, itemId!) : undefined;
  // Another part of the same card keeps the choice made there: "This card" stays this card.
  const reachKey = canStyleItem ? itemReachKey(owner, inst.id, itemId!) : '';
  const [reach, setReachState] = useState<'all' | 'item'>(() => (reachKey && reachByItem.get(reachKey)) || (ownItemStyles ? 'item' : 'all'));
  const setReach = (next: 'all' | 'item') => {
    if (reachKey) reachByItem.set(reachKey, next);
    setReachState(next);
  };
  const hidden = usePanelHidden();
  useEffect(() => (reachKey && !hidden ? showReach(reachKey, reach) : undefined), [reachKey, reach, hidden]);
  const oneItem = canStyleItem && reach === 'item';
  const reachId = useId();
  const partName = part.label.toLowerCase();
  const n = listItems.length;
  const itemLabel = listSchema?.itemLabel.toLowerCase() ?? 'item';
  const itemName = (it: ListItem | undefined, i: number) => {
    const t = listSchema?.titleField ? it?.[listSchema.titleField] : undefined;
    return typeof t === 'string' && t.trim() ? `“${t.trim()}”` : `${listSchema?.itemLabel ?? 'Item'} ${i + 1}`;
  };
  const thisItem = canStyleItem ? itemName(listItems[itemIndex], itemIndex) : '';
  // A picture the code crops chooses its focus on the picture itself (the selected item's, for a repeated one). The
  // code's own rules are no style record, so nothing lies under the placement's; the release's code always crops its
  // pictures to a shape of its own, which the canvas measures (see FocusImage.codeBox).
  // Only a release's code (or a Make unique copy of it, which keeps its pack) is known to crop its pictures that way.
  const devUrl = useDevUrl();
  const partImage = codePartImage(def, partId);
  const pictureOf = def.owner === 'theme' || def.provenance?.pack ? partImage : null;
  const codeImage = (below: FocusImage['below'], note?: string): FocusImage | undefined =>
    pictureOf
      ? {
          ...focusImage(state, devUrl, shownImage(state, selection, pictureOf), below, itemList && !itemId ? `Select one ${itemLabel} on the page to see its picture here.` : 'This picture can’t be shown here.'),
          codeBox: true,
          ...(note ? { note } : {})
        }
      : undefined;
  // The picture shown for every item is the selected one's, as the canvas draws it: under its own styles, if any.
  const itemOwnNote = canStyleItem && countStyles(ownItemStyles) ? `${thisItem} has its own style, so its crop may differ.` : undefined;
  // Style reach, worded as a managed part's is.
  const styleReach = oneItem ? `this ${partName} only` : n === 1 ? `the 1 ${partName}` : `all ${n} ${partName}s`;
  const overrides = countStyles(oneItem ? ownItemStyles : inst.overrides?.[partId]);
  // The properties the part shows, each set here as in the placement's Content and only where this placement keeps its
  // own value (not one an entry or a collection gives it): the text, so it can be typed back in when the code leaves
  // the part out while it is empty (#2145), and a picture's image or a button's link, which a click on the part reaches
  // first (#3761).
  const ownProp = (prop: string, types: readonly PropSchema['type'][]) => {
    const schema = Object.hasOwn(def.properties, prop) ? def.properties[prop] : undefined;
    const placed = Object.hasOwn(inst.props ?? {}, prop) ? inst.props[prop] : undefined;
    return schema && types.includes(schema.type) && !isBinding(placed) && !isEntryBinding(placed) ? [{ prop, schema }] : [];
  };
  const textProps = (def.source ? codePartTextProps(def.source, partId) : []).flatMap((prop) => ownProp(prop, ['string', 'richtext']));
  // A picture the part's one SoImage shows as the placement holds it: a whole property, passed as it is, so its
  // description is the one visitors get. One of a group's or a list item's fields, or a copy the code changes
  // (`{ ...photo, alt: '…' }`), is set in Content.
  const imageProps = partImage && '$prop' in partImage && partImage.field === undefined && codePartImageProps(def, partId).includes(partImage.$prop) ? ownProp(partImage.$prop, ['image']) : [];
  const linkProps = codePartLinkProps(def, partId).flatMap((prop) => ownProp(prop, ['link']));
  const contentProps = [...imageProps, ...textProps, ...linkProps];
  // A button whose link is set here and goes nowhere: said under its link, as in the placement's Content.
  const unlinked = linkProps.length ? unlinkedAt(state, owner, inst.id) : [];
  const unlinkedOf = (prop: string) => {
    const found = unlinkedField(unlinked, prop);
    if (!found) return {};
    const own = hideAt(found);
    return {
      error: unlinkedNote({ hide: own?.hide }),
      action: own ? { label: 'Hide button', run: () => void applyOps([hideButtonOp(owner, inst.id, own.hide!)], `Hide ${own.label ? `“${own.label}” ` : ''}button in ${subjectWords(state, here)}`) } : undefined
    };
  };
  const siblings = Object.keys(def.parts).filter((p) => p !== 'root');
  // A part repeated over the same list stays on the same item, so moving from one card's title to its price never
  // widens the edit to every card.
  const selectSibling = (p: string) => {
    if (p === partId) return focusName();
    const sameItem = !!itemId && repeatedPartList(def, p) === itemList;
    selectAndFocus({ owner, instancePath: [inst.id], nodeId: def.parts[p].nodeId, partId: p, ...(sameItem ? { itemPath: [itemId!] } : {}) });
  };
  return (
    <>
      <Header
        title={part.label}
        kind={
          <>
            Part of{' '}
            <Tooltip state={`Select the whole ${noun}`} shortcut="stepOut">
              <button className="link-btn" onClick={() => selectAndFocus(parent)}>
                {parentName}
              </button>
            </Tooltip>
            {listSchema && (canStyleItem || !itemId) ? (
              <>
                {' '}
                <span className="insp-kind-pos">· {canStyleItem ? `${itemLabel} ${itemIndex + 1} of ${n}` : n === 1 ? `the one ${itemLabel}` : `every ${itemLabel}`}</span>
              </>
            ) : null}
          </>
        }
        tone={owner.kind === 'shell' || owner.kind === 'template' ? 'shared' : 'local'}
        icon={<Code />}
        actions={<SelectionActions title={part.label} selection={selection} items={[{ label: `Select ${parentName}`, icon: <Component />, shortcut: 'Esc', onSelect: () => selectAndFocus(parent) }, ...(styleItems.length ? [{ separator: true }, ...styleItems] : []), ...deleteItems]} />}
      >
        <OwnerScope
          owner={owner}
          state={state}
          aside={
            siblings.length > 1 && (
              <span className="insp-mini-row">
                <PartsButton title={parentName} parts={siblings.map((p) => ({ label: def.parts[p].label, current: p === partId, select: () => selectSibling(p) }))} />
              </span>
            )
          }
        />
      </Header>
      {fromEntry && (
        <Section title="Entry" id="part-entry" level={LEVEL}>
          <EntrySourceNote state={state} selection={selection} />
        </Section>
      )}
      {contentProps.length > 0 && (
        <Section {...(imageProps.length || linkProps.length ? { title: 'Content', id: 'part-content' } : { title: 'Text', id: 'part-text' })} level={LEVEL}>
          {/* The placement's own fields: text kept in one (a description too long to save) is found again in its Content. */}
          <FieldHome root={`${owner.kind}:${owner.id}:${inst.id}`} alive={nodeAlive(owner, inst.id)}>
            {contentProps.map(({ prop, schema }) => (
              <div key={prop} data-field={prop}>
                <CountsLinks.Provider value={countsLinks(def)}>
                  <PropField
                    name={prop}
                    schema={asCodeTakes(state, def, prop, schema)}
                    tooLong={prop === TURNSTILE_PROP ? (text) => siteKeyTooLong(def, prop, text) : undefined}
                    value={inst.props[prop] ?? schema.default}
                    state={state}
                    onChange={(v, edit) => void applyWith(edit, [{ type: 'instance.setProp', owner, nodeId: inst.id, prop, value: v }], fieldLabel(state, schema.label, here), `${inst.id}:${prop}`)}
                    onList={() => undefined}
                    onTable={() => Promise.resolve(false)}
                    read={() => readProp(owner, inst.id, prop)}
                    alive={propAlive(owner, inst.id, prop)}
                    typedAt={parent}
                    {...(schema.type === 'link' ? unlinkedOf(prop) : {})}
                  />
                </CountsLinks.Provider>
              </div>
            ))}
          </FieldHome>
        </Section>
      )}
      <Section title="Style" id="part-style" level={LEVEL} scope={[listSchema ? styleReach.charAt(0).toUpperCase() + styleReach.slice(1) : '', overrides ? changes(overrides) : ''].filter(Boolean).join(' · ') || undefined}>
        {allowed !== null && canStyleItem && (
          <div className="field">
            {/* Named "Apply to: style which plan cards", so the choice says what it is for when heard on its own. */}
            <div className="field-label" id={reachId}>
              Apply to<span className="sr-only">: style which {partName}s</span>
            </div>
            <Segmented
              radio
              full
              labelledBy={reachId}
              value={reach}
              onChange={setReach}
              options={[
                { value: 'all', label: n === 1 ? `The ${partName}` : `All ${n} ${partName}s` },
                { value: 'item', label: `This ${partName}` }
              ]}
              describedBy={oneItem ? `${reachId}-note` : undefined}
            />
            {oneItem && (
              <div className="field-hint" id={`${reachId}-note`}>
                Only {thisItem} changes. Anything it doesn’t set follows the style all {listSchema!.label.toLowerCase()} share.
              </div>
            )}
          </div>
        )}
        {allowed === null ? (
          <p className="muted insp-note">
            {def.name}’s code doesn’t place the classes it is given, so styles set here can’t reach {part.label.toLowerCase()}. Add <code>{`class={so_o?.${/^[A-Za-z_$][\w$]*$/.test(partId) ? partId : `[${JSON.stringify(partId)}]`}}`}</code> to the element in its code.
          </p>
        ) : (
          <>
            <CodeImportantNote name={def.name} props={codeImportantProps(def)} />
            {oneItem ? (
              <StyleControls
                key={`item:${itemId}`}
                styles={ownItemStyles}
                // What every item shares shows through wherever the item sets nothing of its own.
                inherited={inst.overrides?.[partId]}
                wideColumns
                allowed={allowed}
                grouped={partInInteractionGroup(def, partId, inGroupAt(state, owner, inst.id))}
                tokens={tokens}
                // One item's picture: the style every item shares is the strongest rule under the item's own.
                image={codeImage([[inst.overrides?.[partId]]])}
                hoverPresets={presetsAt(state, owner, inst, ownItemStyles, partId, itemId, thisItem)}
                resetLabel="Reset to shared style"
                target={thisItem}
                onSet={(property, value, expectedRevision, inState) =>
                  commitOps(
                    [{ type: 'node.setStyle', owner, nodeId: inst.id, partId, itemId, ...styleAt(scope, inState), property, value }],
                    styleLabel(state, property, here, thisItem, value, inState),
                    styleKey(property, JSON.stringify([inst.id, partId, itemId, styleScopeKey(scope, inState), property])),
                    expectedRevision
                  )
                }
                onReset={(sc, states) =>
                  void applyOps(
                    styleResets({ type: 'node.resetStyles', owner, nodeId: inst.id, partId, itemId }, sc, states),
                    states?.length ? forLabel(state, resetWords('', states), here, thisItem) : `Reset ${thisItem} to shared style in ${subjectWords(state, here)}`
                  )
                }
              />
            ) : (
              <StyleControls
                key="all"
                styles={inst.overrides?.[partId]}
                inherited={undefined}
                wideColumns
                allowed={allowed}
                grouped={partInInteractionGroup(def, partId, inGroupAt(state, owner, inst.id))}
                tokens={tokens}
                image={codeImage([], itemOwnNote)}
                hoverPresets={presetsAt(state, owner, inst, inst.overrides?.[partId], partId, undefined, part.label)}
                onSet={(property, value, expectedRevision, inState) =>
                  commitOps(
                    [{ type: 'node.setStyle', owner, nodeId: inst.id, partId, ...styleAt(scope, inState), property, value }],
                    styleLabel(state, property, here, part.label, value, inState),
                    styleKey(property, `${inst.id}:${partId}:${styleScopeKey(scope, inState)}:${property}`),
                    expectedRevision
                  )
                }
                onReset={(sc, states) => void applyOps(styleResets({ type: 'node.resetStyles', owner, nodeId: inst.id, partId }, sc, states), forLabel(state, resetWords('Reset overrides', states), here, part.label))}
                target={`the ${part.label.toLowerCase()}`}
              />
            )}
          </>
        )}
      </Section>
    </>
  );
}

/** The entry a selected element is shown for, in a section of its own, when it is one row of a collection loop (#3018). */
function EntryNoteSection({ state, selection }: { state: ProjectState; selection: ElementRef }) {
  const sample = useStore((s) => (s.templateMode && !s.templateMode.archive ? s.templateMode.entryId : null));
  if (!entryAt(state, selection, sample)) return null;
  return (
    <Section title="Entry" id="prim-entry" level={LEVEL}>
      <EntrySourceNote state={state} selection={selection} />
    </Section>
  );
}

function PrimitiveInspector({ state, owner, node, tokens, selection }: { state: ProjectState; owner: OwnerRef; node: GraphNode; tokens: Tokens; selection: ElementRef }) {
  // Layers selected together with this one (the menu's Duplicate and Delete act on them all): followed so the menu
  // is rebuilt when they change, and planned with it, so what the menu says is what it does.
  useStore((s) => {
    const g = s.layerSet ? liveGroup(s) : null;
    return g ? g.ids.join(' ') : null;
  });
  const plan = planLayers();
  const scope = useStore((s) => s.styleScope);
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const workspaceKey = useStore((s) => s.snapshot?.workspaceKey);
  const devUrl = useDevUrl();
  // A way to its image, link or text from elsewhere (Project health): Content opens at the field.
  useFieldReveal(selection, 'prim-content');
  const content = (field: Extract<EditOperation, { type: 'node.setContent' }>['field'], value: unknown, edit?: PendingEdit) => void applyWith(edit, [{ type: 'node.setContent', owner, nodeId: node.id, field, value }], contentLabel(state, field, refTo(owner, node.id)), `${node.id}:${field}`);
  const t = structuralTarget(selection);
  const title = refLabel(state, selection);
  const kind = elementKind(node);
  const iconId = useId();
  // A plain-text heading can reveal its words; one left with it after it stopped being a heading can still clear it.
  const headingEntrance = node.kind === 'text' && (wordsCapable(owner.kind === 'component' ? state.components[owner.id] : undefined, node) || node.appear !== undefined || node.appearDelay !== undefined);
  // A button with no link is left out of the site: say so under its link, and offer to remove it.
  const unlinked = node.kind === 'link' && unlinkedAt(state, owner, node.id).some((b) => !b.defNodeId);
  // A button with an anchor may be where another link goes: removing it would take that target away.
  const removable = !!t && owner.kind !== 'shell' && !node.anchor;
  // With other layers selected with it, Copy style stays this one's, and Paste style goes onto all of them (#2306).
  const styleItems = useStyleCopyItems(selection, !!plan?.several);
  const groupStyle = useGroupStyleItems(plan?.several ? plan.group.ids.map((id) => layerRef(plan.group.owner, id)) : null, plan?.several ? groupCount(plan.group) : '', (open) => asPlanned(plan, async () => open()));
  const clipboard = useCopyPasteItems(clipboardActions(owner, plan));
  const structural = !!t && owner.kind !== 'shell';
  // Not while other layers are selected with this one: the menu's other commands act on them all.
  const create = plan?.several ? null : createComponentTarget({ state, readOnly, workspaceKey }, selection);
  const items = groupedItems(
    plan,
    title,
    [...(create ? [{ label: 'Create component…', icon: <Component />, onSelect: () => setState({ modal: { kind: 'create-component', ref: create } }) }, { separator: true }] : []), ...styleItems, ...lockMenu(state, selection)],
    structural
      ? [
          ...(groupStyle.length ? [...groupStyle, { separator: true }] : []),
          ...wrapMenu(plan),
          ...clipboard,
          // With layers selected together in Layers, these act on all of them, as their shortcuts do, and say so.
          { label: plan?.several ? `Duplicate ${groupCount(plan.group)}` : 'Duplicate', icon: <Copy />, shortcut: '⌘D', onSelect: asPlanned(plan, duplicateLayers) },
          // A group a lock holds (#2404) is not deleted together, so that is not offered.
          ...(plan?.several && heldByLock(state, null, plan.group) ? [] : [{ label: plan?.several ? `Delete ${groupCount(plan.group)}` : 'Delete', icon: <Trash2 />, shortcut: '⌫', danger: true, onSelect: asPlanned(plan, deleteLayers) }])
        ]
      : groupStyle
  );
  return (
    <>
      <Header title={title} kind={title.toLowerCase().startsWith(kind.name.toLowerCase()) ? 'Basic element' : `${kind.name} · basic element`} tone={owner.kind === 'shell' || owner.kind === 'template' ? 'shared' : owner.kind === 'component' ? 'definition' : 'local'} icon={kind.icon} actions={<SelectionActions title={title} selection={selection} items={items} group={plan?.several ? groupCount(plan.group) : undefined} />}>
        <GroupScope plan={plan} title={title} />
        <OwnerScope owner={owner} state={state} />
      </Header>
      <Problems>
        {unlinked && (
          <Problem onGo={() => revealContentField('prim-content', 'link')} go="Choose a link">
            <strong>Visitors won’t see this button.</strong> It has no link yet.
          </Problem>
        )}
      </Problems>
      {/* One row of a collection loop, picked on the canvas: the entry it shows, changed in Content (#3018). */}
      {selection.itemPath?.length ? (
        <EntryNoteSection state={state} selection={selection} />
      ) : null}
      {node.kind === 'repeat' && isRowLoop(node) && (
        <Section title={isEntryListLoop(node) ? 'Rows' : 'Entries'} id="loop-source" level={LEVEL}>
          <LoopSourceControls state={state} owner={owner} node={node} />
        </Section>
      )}
      <EntryFieldsSection state={state} owner={owner} node={node} />
      <Section title="Content" id="prim-content" level={LEVEL}>
        <EntryBoundNote state={state} owner={owner} node={node} value={node.kind === 'text' ? node.text : node.kind === 'image' ? node.image : undefined} label={node.kind === 'image' ? 'Image' : 'Text'} />
        {node.kind === 'text' && !node.rich && !isBinding(node.tag) && <TagField state={state} owner={owner} node={node} onChange={(v) => content('tag', v)} />}
        {node.kind === 'text' && !isBinding(node.text) && (
          <>
            <div data-field="text">
              {/* The node's place, as its copy-text field has it: what is typed here is kept for a crash (#3838). */}
              <FieldHome root={`${owner.kind}:${owner.id}:${node.id}`} alive={nodeAlive(owner, node.id)}>
              {node.rich && !isBinding(node.text) ? (
                <Field label="Text" hint="Or double-click the text on the page to edit it there." controlId={`${node.id}-text`}>
                  <RichTextField id={`${node.id}-text`} describedBy={`${node.id}-text-note`} value={richTextToMarkdown(toRichText(node.text), state.pages)} onCommit={(v, edit) => content('text', v, edit)} pages={state.pages} />
                </Field>
              ) : (
                <Field label="Text" hint="Or double-click the text on the page to edit it there.">
                  <DraftInput prose multiline rows={2} recover={`${owner.kind}:${owner.id}:${node.id}|text`} value={Array.isArray(node.text) ? richTextToMarkdown(toRichText(node.text), state.pages) : isBinding(node.text) ? '' : String(node.text)} onCommit={(v) => content('text', v)} />
                </Field>
              )}
              </FieldHome>
            </div>
          </>
        )}
        {node.kind === 'image' && !isBinding(node.image) && (
          <div className="field" role="group" aria-label="Image" data-field="image">
            <FieldHome root={`${owner.kind}:${owner.id}:${node.id}:image`} alive={nodeAlive(owner, node.id)}>
              <ImageEditor value={node.image} onChange={(v) => content('image', v)} state={state} />
            </FieldHome>
          </div>
        )}
        {node.kind === 'link' && (
          <>
            {isBinding(node.label) ? (
              <EntryBoundNote state={state} owner={owner} node={node} value={node.label} label="Label" />
            ) : (
              <div data-field="label">
                <FieldHome root={`${owner.kind}:${owner.id}:${node.id}`} alive={nodeAlive(owner, node.id)}>
                  <Field label="Label">
                    <DraftInput prose wrap className="input input-wrap" recover={`${owner.kind}:${owner.id}:${node.id}|label`} value={String(node.label)} onCommit={(v) => content('label', v)} />
                  </Field>
                </FieldHome>
              </div>
            )}
            <EntryBoundNote state={state} owner={owner} node={node} value={node.link} label="Link" />
            {!isBinding(node.link) && (
              <div className="field" data-field="link" role="group" aria-labelledby={`${node.id}-dest`}>
                <label className="field-label" id={`${node.id}-dest`} htmlFor={`${node.id}-link-kind`}>
                  Link
                </label>
                <LinkEditor value={node.link} onChange={(v, edit) => content('link', v, edit)} state={state} label={kind.name} kindId={`${node.id}-link-kind`} words={isBinding(node.label) ? undefined : String(node.label ?? '')} />
              </div>
            )}
            <Field label="Appearance">
              <select className="select" value={String(node.appearance)} onChange={(e) => content('appearance', e.target.value)}>
                <option value="primary">Primary button</option>
                <option value="secondary">Secondary button</option>
                <option value="text">Text with arrow</option>
                <option value="link">Underlined link</option>
              </select>
            </Field>
            {/* The problem itself is said once, above the sections; the other way out removes the whole button, so it
                sits after all of the button's fields, set apart, rather than inside its link. */}
            {unlinked && removable && !isBinding(node.link) && (
              <div className="insp-remove-element">
                <button className="btn btn-sm insp-inline-btn" onClick={() => void deleteSelection()}>
                  <Trash2 /> Remove button
                </button>
              </div>
            )}
          </>
        )}
        {node.kind === 'icon' && (
          <Field label="Icon" controlId={iconId}>
            <IconPicker id={iconId} value={isBinding(node.icon) ? 'sparkles' : String(node.icon)} onChange={(v) => content('icon', v)} />
          </Field>
        )}
        {node.kind === 'divider' && <DividerShapeFields node={node} onChange={(field, v) => content(field, v)} />}
        {node.kind === 'element' && (
          <>
            {!isBinding(node.tag) && <TagField state={state} owner={owner} node={node} onChange={(v) => content('tag', v)} />}
            {carouselOffered(node) && <CarouselSwitch state={state} owner={owner} node={node} />}
            <GroupSwitch owner={owner} node={node} />
            <p className="faint insp-note">
              A container with {node.children.length} item{node.children.length === 1 ? '' : 's'}. With it selected, add elements inside it from Insert.
            </p>
          </>
        )}
      </Section>
      {node.kind === 'repeat' || node.kind === 'slot' ? (
        <UnstyledStructure node={node} id="prim-style" stored={node.styles != null} onClear={() => void applyOps([{ type: 'node.resetStyles', owner, nodeId: node.id }], forLabel(state, 'Clear styles', refTo(owner, node.id)))} />
      ) : (
      <Section title="Style" id="prim-style" level={LEVEL} scope={countStyles(node.styles) ? changes(countStyles(node.styles)) : undefined}>
        <StyleControls
          styles={node.styles}
          inherited={undefined}
          allowed={styleSetFor(node)}
          gridChild={isGridChild(state, selection, scope)}
          grouped={inGroupAt(state, owner, node.id)}
          tokens={tokens}
          image={node.kind === 'image' ? focusImage(state, devUrl, shownImage(state, selection, node.image), [], 'This picture can’t be shown here.') : undefined}
          hoverPresets={presetsAt(state, owner, node, node.styles)}
          onSet={(property, value, expectedRevision, inState) =>
            commitOps([{ type: 'node.setStyle', owner, nodeId: node.id, ...styleAt(scope, inState), property, value }], styleLabel(state, property, refTo(owner, node.id), undefined, value, inState), styleKey(property, `${node.id}:${styleScopeKey(scope, inState)}:${property}`), expectedRevision)
          }
          onReset={(sc, states) => void applyOps(styleResets({ type: 'node.resetStyles', owner, nodeId: node.id }, sc, states), forLabel(state, resetWords('Reset styles', states), refTo(owner, node.id)))}
        />
      </Section>
      )}
      <Section title="Advanced" id="prim-advanced" defaultOpen={false} level={LEVEL} scope={[node.anchor && `#${node.anchor}`, (node.kind === 'element' || node.kind === 'image' || headingEntrance) && appearSummary(state, owner, node as ElementNode | ImageNode | TextNode)].filter(Boolean).join(' · ') || undefined}>
        <Field label="Anchor ID" hint="Lets links jump straight to this element, as #services.">
          <DraftInput value={node.anchor ?? ''} placeholder="e.g. services" onCommit={(v) => content('anchor', v)} />
        </Field>
        {(node.kind === 'element' || headingEntrance) && <EntranceField state={state} owner={owner} node={node as ElementNode | TextNode} />}
        {node.kind === 'image' && <ImageEntranceField state={state} owner={owner} node={node} />}
      </Section>
    </>
  );
}

/** What each divider shape draws, as the Inspector says it under the Shape choice. */
const SHAPE_HINTS: Record<(typeof DIVIDER_SHAPES)[number], string> = {
  line: 'A plain line, which screen readers announce as a separator.',
  wave: 'Decorative: a fine wavy line in this divider’s text color, hidden from screen readers.',
  angle: 'Decorative: a fine zigzag line in this divider’s text color, hidden from screen readers.',
  icon: 'Decorative: fine lines either side of an icon, in this divider’s text color, hidden from screen readers.'
};

/** A divider's shape, and the icon of one drawn around an icon: part of the design, never bound to a property. */
function DividerShapeFields({ node, onChange }: { node: DividerNode; onChange: (field: 'shape' | 'icon', value: string) => void }) {
  const shapeId = useId();
  const iconId = useId();
  // As the site shows it: a shape or icon a hand-edited document names that cannot be drawn shows as a line, or the
  // default icon (validation reports it).
  const shape = (DIVIDER_SHAPES as readonly unknown[]).includes(node.shape) ? (node.shape ?? 'line') : 'line';
  return (
    <>
      <Field label="Shape" controlId={shapeId} hint={SHAPE_HINTS[shape]}>
        <select id={shapeId} className="select" value={shape} onChange={(e) => onChange('shape', e.target.value)}>
          <option value="line">Line</option>
          <option value="angle">Angle</option>
          <option value="wave">Wave</option>
          <option value="icon">Line with icon</option>
        </select>
      </Field>
      {shape === 'icon' && (
        <Field label="Icon" controlId={iconId}>
          <IconPicker id={iconId} value={typeof node.icon === 'string' ? node.icon : DIVIDER_ICON} onChange={(v) => onChange('icon', v)} />
        </Field>
      )}
    </>
  );
}

/** Where a component is used, in words: "Home and About", "Home, About and 3 more". */
function placesText(state: ProjectState, def: ComponentDefinition): string {
  const places = [...new Set(instancesOf(state, def.id).map((u) => u.label))];
  if (!places.length) return 'nowhere yet';
  if (places.length === 1) return places[0];
  if (places.length <= 3) return `${places.slice(0, -1).join(', ')} and ${places[places.length - 1]}`;
  return `${places.slice(0, 2).join(', ')} and ${places.length - 2} more`;
}

const DoneButton = () => (
  <button className="btn btn-sm" onClick={doneEditing}>
    Done editing
  </button>
);

/** Component editing with nothing selected: what is being edited, where it is used, and how to start. */
function DefinitionOverview({ state, def, nested }: { state: ProjectState; def: ComponentDefinition; nested?: boolean }) {
  const studio = useStore((s) => !!s.definitionMode?.studio);
  // Previewing, a click in the studio's preview uses the component rather than choosing a part of it.
  const trying = useStore((s) => !!s.definitionMode?.studio && s.mode === 'preview');
  return (
    <>
      <Header title={def.name} kind="Component design" tone="definition" icon={<Component />} actions={<DoneButton />}>
        <EverywhereScope state={state} def={def} />
      </Header>
      <StudioOverview state={state} def={def} />
      <div className="insp-empty">
        <MousePointerClick aria-hidden="true" />
        {def.kind === 'code' ? (
          <CodeOverview state={state} def={def} />
        ) : (
          <p>
            {nested ? `That belongs to a component inside ${def.name}, so it can’t be changed here. ` : ''}
            {trying ? `Previewing: clicks use ${def.name} as a visitor would. Choose a part to change it:` : `Click a part of ${def.name} ${studio ? 'in the preview' : 'on the page'}, or choose one:`}
          </p>
        )}
        <div className="insp-part-list" role="group" aria-label={`Parts of ${def.name}`}>
          {def.tree?.rootIds[0] && (
            <button className="btn btn-sm" onClick={() => selectAndFocus({ owner: { kind: 'component', id: def.id }, instancePath: [], nodeId: def.tree!.rootIds[0] })}>
              Whole {def.name}
            </button>
          )}
          {Object.entries(def.parts)
            .filter(([id]) => id !== 'root' && def.kind === 'managed')
            .map(([id, p]) => (
              <button key={id} className="btn btn-sm" onClick={() => selectAndFocus({ owner: { kind: 'component', id: def.id }, instancePath: [], nodeId: p.nodeId, partId: id })}>
                {p.label}
              </button>
            ))}
        </div>
      </div>
      <PlacementRoleSection state={state} def={def} />
      {def.kind === 'managed' && def.tree && (
        <>
          <PropertiesSection def={def} level={LEVEL} />
          <SlotsSection def={def} level={LEVEL} />
          <VariantsSection def={def} level={LEVEL} onStyle={(target) => styleLook(def, target)} />
          <UiStateSection def={def} level={LEVEL} />
        </>
      )}
    </>
  );
}

/**
 * Component Studio with nothing inside the component selected (#3462): the component as a whole. Where it is used,
 * each placement a way to go there; its variants, each choice shown in the preview (never saved); where it came from,
 * when the project records it; and Edit with AI, about all of it.
 */
function StudioOverview({ state, def }: { state: ProjectState; def: ComponentDefinition }) {
  const uid = useId();
  const view = useStore((s) => (s.definitionMode?.definitionId === def.id ? s.definitionMode.studio : undefined));
  const none = useStore((s) => s.selection === null);
  const styled = useStore((s) => s.variantStyle);
  const offered = useStore(editWithAiOffered);
  const places = useMemo(() => overviewPlaces(state, def), [state, def]);
  const coded = useMemo(() => codeParents(state, def), [state, def]);
  if (!view || !none) return null;
  const lineage = componentLineage(state, def);
  const axes = axesOf(def);
  const shown = studioVariants(def, view, styled);
  return (
    <div className="studio-overview" data-studio-overview>
      {offered && (
        <button type="button" className="btn btn-sm studio-overview-ai" data-studio-overview-ai onClick={() => askAiAboutComponent(def.id)}>
          <Sparkles aria-hidden="true" /> Edit {def.name} with AI…
        </button>
      )}
      <section className="studio-overview-group" aria-labelledby={`${uid}-used`}>
        <h3 id={`${uid}-used`} className="studio-overview-head">
          Where used
        </h3>
        {places.length || coded.length ? (
          <ul className="studio-overview-places" data-studio-overview-places>
            {places.map((p) => (
              <li key={`${p.owner.kind}:${p.owner.id}`}>
                <Tooltip label={p.unavailable ?? (p.count > 1 ? 'Go to the first placement here' : 'Go to this placement')}>
                  <button type="button" className="insp-mini" data-place={`${p.owner.kind}:${p.owner.id}:${p.nodeId}`} aria-disabled={p.unavailable ? true : undefined} onClick={() => (p.unavailable ? toast(p.unavailable, 'info') : void showOverviewPlace(def.id, p))}>
                    {p.owner.kind === 'shell' ? p.owner.id === 'footer' ? <PanelBottom aria-hidden="true" /> : <PanelTop aria-hidden="true" /> : p.owner.kind === 'component' ? <Component aria-hidden="true" /> : p.owner.kind === 'page' ? <FileText aria-hidden="true" /> : <LayoutTemplate aria-hidden="true" />}
                    <span>{p.label}</span>
                  </button>
                </Tooltip>
              </li>
            ))}
            {/* Code that places it has no node of its own for it: the way there is that component's studio. */}
            {coded.map((d) => (
              <li key={`code:${d.id}`}>
                <Tooltip label={`Open ${d.name} in Component Studio`}>
                  <button type="button" className="insp-mini" data-place={`code:${d.id}`} onClick={() => void openComponentStudio(d.id)}>
                    <FileCode2 aria-hidden="true" />
                    <span>In the code of {d.name}</span>
                  </button>
                </Tooltip>
              </li>
            ))}
          </ul>
        ) : (
          <p className="insp-note muted">Not placed anywhere yet.</p>
        )}
      </section>
      {axes.length > 0 && (
        <section className="studio-overview-group" aria-labelledby={`${uid}-variants`}>
          <h3 id={`${uid}-variants`} className="studio-overview-head">
            Variants <span className="faint">· preview only</span>
          </h3>
          {axes.map(([axis, a]) => (
            <Field key={axis} label={a.label || axis} controlId={`${uid}-axis-${axis}`}>
              <select id={`${uid}-axis-${axis}`} className="select" data-overview-axis={axis} value={shown[axis]} onChange={(e) => showStudioVariant(def.id, axis, e.target.value)}>
                {Object.entries(a.options).map(([id, o]) => (
                  <option key={id} value={id}>
                    {(o.label || id) + (id === a.default ? ' (default)' : '')}
                  </option>
                ))}
              </select>
            </Field>
          ))}
        </section>
      )}
      {lineage.length > 0 && (
        <section className="studio-overview-group" aria-labelledby={`${uid}-lineage`}>
          <h3 id={`${uid}-lineage`} className="studio-overview-head">
            Lineage
          </h3>
          <ul className="studio-overview-lineage" data-studio-overview-lineage>
            {lineage.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/**
 * What Component Studio offers a code component, in words that name only the choices the preview bar really has
 * (variants, property values, sample content), and in Developer mode the way into its code.
 */
function CodeOverview({ state, def }: { state: ProjectState; def: ComponentDefinition }) {
  const dev = useStore((s) => !!s.settings?.developerMode);
  const view = useStore((s) => (s.definitionMode?.definitionId === def.id ? s.definitionMode.studio : undefined));
  const studio = !!view;
  const choices = view ? studioChoices(state, def, view) : [];
  const words = choices.length < 2 ? choices.join('') : `${choices.slice(0, -1).join(', ')} and ${choices[choices.length - 1]}`;
  return (
    <>
      <p>
        {def.name} is a code component: its layout and styles are in its code.{' '}
        {!studio ? '' : choices.length ? `Try ${words} above to see how it looks; nothing chosen there is saved.` : 'It has no variants, properties or sample content to try in the preview.'}
      </p>
      {dev && (
        <div className="insp-part-list">
          <button className="btn btn-sm" data-edit-code onClick={() => setState({ modal: { kind: 'source', definitionId: def.id } })}>
            <FileCode2 /> {def.owner === 'project' ? 'Edit code' : 'View source'}
          </button>
        </div>
      )}
      {/* A project code component's default tables, edited as a design's are (#3452): its other defaults are set in its code. */}
      {def.owner === 'project' &&
        Object.entries(def.properties)
          .filter(([, schema]) => schema.type === 'table')
          .map(([prop, schema]) => (
            <Section key={prop} title={`Default ${schema.label.toLowerCase()}`} id={`def-table-${prop}`} level={LEVEL} scope="Filled in on each placement">
              <DefaultTableField state={state} def={def} prop={prop} />
            </Section>
          ))}
    </>
  );
}

const ROLE_WORDS: Record<InsertRole, string> = { section: 'Page section', element: 'Subcomponent / inside layouts' };

/**
 * Where Insert and + put a new placement of a project component (#661): one of a page's sections, or inside a column,
 * container or slot. Automatic leaves it to the editor, which tells from the design (inferredRole) and says which.
 */
function PlacementRoleSection({ state, def }: { state: ProjectState; def: ComponentDefinition }) {
  if (def.owner !== 'project' || def.category === 'shell') return null;
  const automatic = inferredRole(state, def.id);
  const chosen = def.insertAs === 'section' || def.insertAs === 'element' ? def.insertAs : null;
  const choose = (value: string) => {
    const insertAs = value === 'section' || value === 'element' ? value : null;
    if (insertAs === chosen) return;
    void applyOps(
      [{ type: 'component.setInsertAs', definitionId: def.id, insertAs }],
      insertAs ? `Insert ${def.name} as ${insertAs === 'section' ? 'a page section' : 'a subcomponent'}` : `Let the editor choose where ${def.name} is inserted`
    );
  };
  return (
    <Section title="Placement" id="def-placement" level={LEVEL} scope={ROLE_WORDS[chosen ?? automatic]}>
      <Field label="Placement role" hint="Where Insert and + put it: among a page’s sections, or inside a column, container or slot. Placements already made stay where they are.">
        <select className="select" data-placement-role value={chosen ?? ''} onChange={(e) => choose(e.target.value)}>
          <option value="">Automatic ({ROLE_WORDS[automatic].toLowerCase()})</option>
          <option value="section">{ROLE_WORDS.section}</option>
          <option value="element">{ROLE_WORDS.element}</option>
        </select>
      </Field>
    </Section>
  );
}

/**
 * Style one look of a component (or its base design again). From the overview, the whole design is selected so its
 * Style section is there to open; Style then opens once, where focus goes.
 */
function styleLook(def: ComponentDefinition, target: StyleTarget) {
  styleVariant(def, target);
  if (!target) return;
  const rootId = def.tree?.rootIds[0];
  const snap = getState().snapshot;
  const onNode = !!snap && definitionView(snap.state, def.id, getState().selection).kind === 'node';
  if (!onNode && rootId) setState({ selection: { owner: { kind: 'component', id: def.id }, instancePath: [], nodeId: rootId } });
  const chosen = getState().selection;
  setTimeout(() => {
    if (getState().selection === chosen) openSection('def-style', { scroll: true });
  });
}

/** Who a change made while editing a component everywhere reaches. */
function EverywhereScope({ state, def, aside }: { state: ProjectState; def: ComponentDefinition; aside?: ReactNode }) {
  const uses = instancesOf(state, def.id).length;
  const template = templateKindOf(state, def.id);
  return (
    <Scope tone="definition" icon={<Pencil />} aside={aside}>
      <strong>Editing everywhere.</strong>{' '}
      {template
        ? `The storefront’s ${template} pages all show this design.`
        : uses === 0
        ? 'Not placed on any page yet. Changes apply wherever you add it.'
        : uses === 1
          ? `Used on ${placesText(state, def)} and wherever you add it later. A placement’s own changes still win.`
          : `Used ${uses} times, on ${placesText(state, def)}. A placement’s own changes still win.`}
    </Scope>
  );
}

const FIELD_NAME: Record<ContentField, string> = { text: 'text', label: 'button text', link: 'link', image: 'image', icon: 'icon' };

/** A property default's field: its editor, then which placements show it. `content`: the node's field it fills in. */
function DefaultField({ state, def, prop, field, part = field, schema, onChange, label, content, secret }: { state: ProjectState; def: ComponentDefinition; prop: string; /** The field of an object property it is. */ field?: string; /** The field of an object property it shows, for its place alone (a node bound to that field). */ part?: string; /** It fills in a credential (a nested form's access key). */ secret?: boolean; schema: ScalarPropSchema; onChange: (v: unknown, edit?: PendingEdit) => void; label?: string; content?: ContentField }) {
  const shown = (
    <div data-field={prop} data-content={content}>
      <FieldHome root={`default:${def.id}:${prop}${part === undefined ? '' : `:${part}`}`} alive={() => Object.hasOwn(getState().snapshot?.state.components[def.id]?.properties ?? {}, prop)}>
        <CountsLinks.Provider value={countsLinks(def)}>
        <ScalarField schema={asCodeTakes(state, def, prop, schema, field)} value={schema.default} state={state} label={label ?? schema.label} hint={`Each placement fills this in. ${reachText(defaultReach(state, def.id, prop))}`} onChange={onChange} everywhere />
        </CountsLinks.Provider>
      </FieldHome>
    </div>
  );
  // A default that holds a credential (a form's access key passed on) is never kept outside its field (#3838).
  return secret || credentialProp(state.components, def.id, prop) || (part !== undefined && unkeptProp(part)) ? <NoDraftCopies>{shown}</NoDraftCopies> : shown;
}

/**
 * A nested component's input that the design fills in from one of its own properties: that property's default,
 * which every placement without its own value shows.
 */
function ForwardedDefault({ state, def, binding, input }: { state: ProjectState; def: ComponentDefinition; binding: { $prop: string; field?: string }; /** The nested component's input it fills in. */ input: string }) {
  const prop = binding.$prop;
  // One field of an object reads that field, with the object's default for it.
  const schema = propBindingSchema(def.properties, binding);
  if (!schema) return null;
  // A whole table passed on is the design's default table, edited here as it is under Properties.
  if (schema.type === 'table' && binding.field === undefined) return <DefaultTableField state={state} def={def} prop={prop} />;
  if (schema.type === 'list' || schema.type === 'table' || schema.type === 'object') return <p className="muted insp-note">Each placement of {def.name} fills this in, as its {schema.label.toLowerCase()}.</p>;
  const field = binding.field;
  const change = (v: unknown, edit?: PendingEdit) =>
    void applyWith(edit, [propDefaultOp(def.id, prop, field === undefined ? v : { [field]: v })], `Edit ${schema.label} default in the ${def.name} design`, `${def.id}:default:${prop}${field === undefined ? '' : `:${field}`}`);
  return <DefaultField state={state} def={def} prop={prop} field={field} schema={schema} onChange={change} secret={unkeptProp(input)} />;
}

/** The content a node of the design holds: defaults each placement fills in, values fixed in the design, per-item notes. */
function DesignContentSection({ state, def, node }: { state: ProjectState; def: ComponentDefinition; node: GraphNode }) {
  const iconId = useId();
  const fields = designContent(def, node);
  const tag = designTag(def, node);
  // A tag each placement chooses, through whatever property: it can be made the design's own again.
  const tagBinding = (node.kind === 'element' || (node.kind === 'text' && !node.rich)) && isBinding(node.tag) && '$prop' in node.tag ? node.tag : null;
  if (!fields.length && !tag && !tagBinding && node.kind !== 'divider' && !carouselOffered(node)) return null;
  const kind = elementKind(node).name;
  const set = (f: DesignContent, label: string) => (v: unknown, edit?: PendingEdit) => void applyWith(edit, [designContentOp(def, node.id, f.field, v)], label, `${def.id}:${node.id}:${f.field}`);
  // The node in its design, for History: "Heading in the Pricing card design".
  const here = refTo({ kind: 'component', id: def.id }, node.id);
  // The design's own tag, or the default of the choice each placement makes: either way the node's tag edit.
  const setTag = (v: unknown, edit?: PendingEdit) => void applyWith(edit, [{ type: 'node.setContent', owner: { kind: 'component', id: def.id }, nodeId: node.id, field: 'tag', value: v }], fieldLabel(state, 'tag', here, true), `${def.id}:${node.id}:tag`);
  const items = fields.filter((f): f is Extract<DesignContent, { source: 'item' }> => f.source === 'item');
  const list = items[0]?.list ? (def.properties[items[0].list] as ListProp | undefined) : undefined;
  const sources = new Set([...fields.map((f) => f.source), ...(tag ? [tag.source] : [])]);
  // A divider's shape is the design's own: the same in every placement.
  const scope = sources.size > 1 ? undefined : sources.has('design') || (!sources.size && node.kind === 'divider') ? 'Same in every placement' : sources.has('default') ? 'Filled in on each placement' : `Each ${list?.itemLabel.toLowerCase() ?? 'item'}`;
  return (
    <Section title="Content" id="def-content" level={LEVEL} scope={scope}>
      {tag?.source === 'design' && <TagField state={state} owner={{ kind: 'component', id: def.id }} node={tag.node} onChange={(v) => setTag(v)} hint={sources.size > 1 ? 'Same in every placement.' : undefined} />}
      {tag?.source === 'default' && <DefaultField state={state} def={def} prop={tag.prop} schema={tag.schema} label="Default tag" onChange={setTag} />}
      {tagBinding && <TagBindingControl key={`${tagBinding.$prop}:${tagBinding.field ?? ''}`} def={def} node={node} binding={tagBinding} />}
      {carouselOffered(node) && <CarouselSwitch state={state} owner={{ kind: 'component', id: def.id }} node={node} />}
      {node.kind === 'divider' && (
        <DividerShapeFields
          node={node}
          onChange={(field, v) => void applyOps([{ type: 'node.setContent', owner: { kind: 'component', id: def.id }, nodeId: node.id, field, value: v }], fieldLabel(state, field, here, true), `${def.id}:${node.id}:${field}`)}
        />
      )}
      {fields.map((f) => {
        if (f.source === 'item') return null;
        return (
          <Fragment key={f.field}>
            {editor(f)}
            {/* Keyed by where the field's content comes from, so a form opened for one never shows for the other. */}
            <BindingControl key={f.source === 'default' ? `default:${f.prop}` : f.source} def={def} node={node} content={f} />
          </Fragment>
        );
      })}
      {items.length > 0 && (
        <p className="muted insp-note">
          Each {list?.itemLabel.toLowerCase() ?? 'item'} has its own {listJoin(items.map((f) => FIELD_NAME[f.field]))}. Change {items.length === 1 ? 'it' : 'them'} in the {list?.label.toLowerCase() ?? 'items'} list of each placement.
        </p>
      )}
    </Section>
  );

  /** The editor of one field: its property's default, or the value fixed in the design. */
  function editor(f: Exclude<DesignContent, { source: 'item' }>) {
    if (f.source === 'default') return <DefaultField key={f.field} state={state} def={def} prop={f.prop} part={f.part} schema={f.schema} label={f.field === 'label' ? `${kind} text` : undefined} content={f.field} onChange={set(f, `Edit ${f.schema.label} default in the ${def.name} design`)} />;
    const hint = sources.size > 1 ? 'Same in every placement.' : undefined;
    switch (f.field) {
      case 'text':
        return (
          <div key={f.field} data-field="text">
            {/* The node's place in its design: what is typed here is kept for a crash (#3838). */}
            <FieldHome root={`component:${def.id}:${node.id}`} alive={nodeAlive({ kind: 'component', id: def.id }, node.id)}>
            {node.kind === 'text' && node.rich ? (
              <Field label="Text" hint={hint} controlId={`${def.id}-${node.id}-text`}>
                <RichTextField id={`${def.id}-${node.id}-text`} describedBy={hint ? `${def.id}-${node.id}-text-note` : undefined} value={richTextToMarkdown(toRichText(f.value), state.pages)} onCommit={(v, edit) => void applyWith(edit, [designContentOp(def, node.id, 'text', v)], editLabel(state, 'Edit', here), `${def.id}:${node.id}:text`)} pages={state.pages} />
              </Field>
            ) : (
              <Field label="Text" hint={hint}>
                <DraftInput prose multiline rows={2} recover={`component:${def.id}:${node.id}|text`} value={Array.isArray(f.value) ? richTextToMarkdown(toRichText(f.value), state.pages) : String(f.value ?? '')} onCommit={(v) => void applyOps([designContentOp(def, node.id, 'text', v)], editLabel(state, 'Edit', here), `${def.id}:${node.id}:text`)} />
              </Field>
            )}
            </FieldHome>
          </div>
        );
      case 'label':
        return (
          <div key={f.field} data-field="label">
            <Field label={`${kind} text`} hint={hint}>
              <DraftInput prose wrap className="input input-wrap" recover={`component:${def.id}:${node.id}|label`} value={String(f.value ?? '')} onCommit={(v) => void applyOps([designContentOp(def, node.id, 'label', v)], editLabel(state, 'Edit', here), `${def.id}:${node.id}:label`)} />
            </Field>
          </div>
        );
      case 'link':
        // A destination fixed in the design: a button without one is left out of every placement.
        return (
          <div key={f.field} className="field" data-field="link" role="group" aria-labelledby={`${node.id}-def-dest`}>
            <label className="field-label" id={`${node.id}-def-dest`} htmlFor={`${node.id}-def-link-kind`}>
              Link
            </label>
            <LinkEditor value={f.value as LinkValue} onChange={set(f, fieldLabel(state, 'link', here, true))} state={state} label={kind} kindId={`${node.id}-def-link-kind`} everywhere />
            {hint && <div className="field-hint">{hint}</div>}
          </div>
        );
      case 'image':
        return (
          <div key={f.field} className="field" data-field="image" role="group" aria-label="Image">
            <FieldHome root={`component:${def.id}:${node.id}:image`} alive={nodeAlive({ kind: 'component', id: def.id }, node.id)}>
              <ImageEditor value={f.value as ImageValue} onChange={set(f, editLabel(state, 'Edit', here))} state={state} />
            </FieldHome>
            {hint && <div className="field-hint">{hint}</div>}
          </div>
        );
      case 'icon':
        return (
          <div key={f.field} data-field="icon">
            <Field label="Icon" controlId={iconId} hint={hint}>
              <IconPicker id={iconId} value={String(f.value ?? '')} onChange={set(f, fieldLabel(state, 'icon', here, true))} />
            </Field>
          </div>
        );
    }
  }
}

/**
 * The tag of a container or plain text in a component's design, and who owns it: fixed in the design, or the default
 * of the choice it is bound to (each placement chooses its own). A tag each list item sets is changed with the list.
 */
function designTag(def: ComponentDefinition, node: GraphNode): { source: 'design'; node: ElementNode | TextNode } | { source: 'default'; prop: string; schema: ScalarPropSchema } | null {
  if (node.kind !== 'element' && !(node.kind === 'text' && !node.rich)) return null;
  if (!isBinding(node.tag)) return { source: 'design', node };
  if (!('$prop' in node.tag)) return null;
  const schema = Object.hasOwn(def.properties, node.tag.$prop) ? def.properties[node.tag.$prop] : undefined;
  return schema?.type === 'enum' ? { source: 'default', prop: node.tag.$prop, schema } : null;
}

/**
 * A component placed in the design: its design choices (a tone, a layout), the same in every placement. A theme's
 * section made into a component keeps the choices it was placed with, and changes them here (#2148).
 */
function NestedDesign({ state, def, node, placedDef }: { state: ProjectState; def: ComponentDefinition; node: InstanceNode; placedDef: ComponentDefinition }) {
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  // The project as these choices were read from it: a change made only to it, so a choice that has since come to follow
  // a property or the component's UI state (a Redo, another window's edit) is never replaced unseen.
  const revision = useStore((s) => s.snapshot?.revision);
  const owner: OwnerRef = { kind: 'component', id: def.id };
  const axes = axesOf(placedDef).filter(([, a]) => Object.keys(a.options).length > 1);
  if (!axes.length) return null;
  const chosen = selectedVariants(placedDef, node.variants);
  const followed = (v: unknown) => (isStateRef(v) ? 'Follows the component’s UI state' : isBinding(v) && '$item' in v ? 'Set by each list item' : 'Set by a property');
  return (
    <Section title="Design" id="design" level={LEVEL} scope="Same in every placement">
      {axes.map(([axisId, axis]) => (
        <Field key={axisId} label={axis.label}>
          {typeof chosen[axisId] !== 'string' ? (
            // Chosen by a property of this component, which each placement picks, by a list item, or by its UI state (a
            // monthly or yearly toggle): a fixed choice here would replace it.
            <select className="select" value="" disabled>
              <option value="">{followed(chosen[axisId])}</option>
            </select>
          ) : (
            <select className="select" value={String(chosen[axisId])} disabled={readOnly} onChange={(e) => void applyOps([{ type: 'instance.setVariant', owner, nodeId: node.id, axis: axisId, variant: e.target.value }], `Change ${axis.label.toLowerCase()} of ${subjectWords(state, refTo(owner, node.id))}`, undefined, revision)}>
              {Object.entries(axis.options).map(([id, v]) => (
                <option key={id} value={id}>
                  {v.label}
                </option>
              ))}
            </select>
          )}
        </Field>
      ))}
    </Section>
  );
}

/** A component placed in the design: the inputs the design gives it, the same in every placement. */
function NestedInputs({ state, def, node, placedDef }: { state: ProjectState; def: ComponentDefinition; node: InstanceNode; placedDef: ComponentDefinition }) {
  const owner: OwnerRef = { kind: 'component', id: def.id };
  // A Project health finding about a form in the design (Go to form) opens its setting here, as on a page.
  const reveal = useFieldReveal({ owner, instancePath: [], nodeId: node.id });
  // A refused edit that would empty a required value is said at its field, not in a toast.
  const { claim, refused } = useFieldRefusals(`${owner.kind}:${owner.id}:${node.id}`);
  // A form in the design set to Netlify Forms, on a site published elsewhere: said under its menu, as on a page (#2989).
  const host = useStore((s) => s.snapshot?.publishStatus?.hostTarget?.provider);
  const hostWarning = formServiceHostWarning({ def: placedDef, props: node.props }, host);
  // Why a visitor without JavaScript stays on Web3Forms' page after sending, as on a page (#3684).
  const redirectNote = formServiceSetup(placedDef, node.props, state.site)?.redirect;
  // The settings that change nothing as the others stand are left out here too, as on a page (#2176).
  const hidden = contentHiddenProps(state, placedDef, node.props, node.variants);
  const fields = groupFields(contentEntries(placedDef.properties, Object.keys(placedDef.properties).filter((key) => !hidden.includes(key))));
  // In a storefront template, a product or collection left empty is each page's own (#3533).
  const template = templateKindOf(state, def.id);
  if (!fields.length) return null;
  // An input the design passes one of its own properties to is filled in on each placement (a table exposed, #3455).
  const forwards = Object.keys(placedDef.properties).some((key) => !hidden.includes(key) && forwardedBinding(node.props[key]));
  return (
    <Section title="Content" id="content" level={LEVEL} scope={forwards ? undefined : 'Same in every placement'}>
      <FieldHome root={`${owner.kind}:${owner.id}:${node.id}`} alive={nodeAlive(owner, node.id)}>
        <FieldGroups
          groups={fields}
          render={({ key, schema, label }) => {
            const raw = node.props[key];
            const forwarded = forwardedBinding(raw);
            if (forwarded) return <ForwardedDefault key={key} state={state} def={def} binding={forwarded} input={key} />;
            if (isBinding(raw))
              return (
                <p key={key} className="muted insp-note">
                  {label ?? schema.label}: each item of the list has its own.
                </p>
              );
            // A post feed's collection, category and tag are chosen by name here too (see FeedQueryField).
            if (listsEntries(placedDef) && schema.type === 'string' && (FEED_QUERY_PICKS as readonly string[]).includes(key))
              return (
                <FieldHome key={key} part={`prop:${key}`} alive={propAlive(owner, node.id, key)}>
                  <FeedQueryField prop={key as FeedQueryPick} label={label ?? schema.label} value={raw ?? schema.default} query={entryQuery(placedDef.properties, node.props as Record<string, unknown>)} state={state} onChange={(v) => void claim(key, {}, () => applyWith(undefined, [{ type: 'instance.setProp', owner, nodeId: node.id, prop: key, value: v }], fieldLabel(state, schema.label, refTo(owner, node.id)), `${def.id}:${node.id}:${key}`))} />
                </FieldHome>
              );
            const input = (
              <CountsLinks.Provider value={countsLinks(placedDef)}>
              <PropField
                key={key}
                name={key}
                schema={asCodeTakes(state, placedDef, key, schema)}
                label={label}
                tooLong={key === TURNSTILE_PROP ? (text) => siteKeyTooLong(placedDef, key, text) : undefined}
                hint={hostWarning && key === 'provider' ? <span className="field-warning">{hostWarning}</span> : redirectNote && key === 'redirect' ? redirectHint(schema.description, redirectNote) : undefined}
                value={raw ?? schema.default}
                onChange={(v, edit) => void claim(key, {}, () => applyWith(edit, [{ type: 'instance.setProp', owner, nodeId: node.id, prop: key, value: v }], fieldLabel(state, schema.label, refTo(owner, node.id)), `${def.id}:${node.id}:${key}`))}
                onField={(field, v, edit) => void claim(key, { field }, () => applyWith(edit, [{ type: 'instance.setProp', owner, nodeId: node.id, prop: key, field, value: v }], fieldLabel(state, schema.label, refTo(owner, node.id)), `${def.id}:${node.id}:${key}:${field}`))}
                onList={(op) => claim(key, op.kind === 'field' ? { itemId: op.itemId, field: op.field } : {}, () => applyListOp(owner, node.id, key, op, fieldLabel(state, schema.label, refTo(owner, node.id)), op.kind === 'field' ? `${def.id}:${node.id}:${key}:${op.itemId}:${op.field}` : undefined, true))}
                refused={refused(key)}
                read={() => readProp(owner, node.id, key)}
                alive={propAlive(owner, node.id, key)}
                itemAlive={(itemId, field) => rowAlive(owner, node.id, key, itemId, field)}
                onTable={(edit) => claim(key, {}, () => applyTableEdit(owner, node.id, key, edit, fieldLabel(state, schema.label, refTo(owner, node.id))))}
                // A computed list here shows what this placement in the design lists, and its empty state can change it.
                place={schema.type === 'list' && schema.feed ? { ref: { owner, instancePath: [], nodeId: node.id }, list: key } : undefined}
                setProps={schema.type === 'list' && schema.feed ? (patch, words) => void applyOps(Object.entries(patch).map(([prop, value]) => ({ type: 'instance.setProp' as const, owner, nodeId: node.id, prop, value })), words) : undefined}
                state={state}
                linkPairs={schema.type === 'list' ? itemLinkPairs(placedDef, key) : undefined}
                openItem={reveal?.prop === key && reveal.itemId ? { seq: reveal.seq, itemId: reveal.itemId } : undefined}
                everywhere
                template={template}
                pickImages={pickImagesField(placedDef, key, schema)}
              />
              </CountsLinks.Provider>
            );
            // A table the placement holds itself can become one each placement of the design fills in (#3455).
            if (schema.type !== 'table') return input;
            return (
              <Fragment key={key}>
                {input}
                <TableExposeControl def={def} node={node} prop={key} />
              </Fragment>
            );
          }}
        />
      </FieldHome>
    </Section>
  );
}

const listJoin = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

function DefinitionNodeInspector({ state, def, node, tokens }: { state: ProjectState; def: ComponentDefinition; node: GraphNode; tokens: Tokens }) {
  const scope = useStore((s) => s.styleScope);
  const devUrl = useDevUrl();
  // In Component Studio the canvas shows the component on its own, never through a placement on the page.
  const pageId = useStore((s) => (s.definitionMode?.studio ? null : s.pageId));
  const studio = useStore((s) => !!s.definitionMode?.studio);
  const selection = useStore((s) => s.selection);
  const owner: OwnerRef = { kind: 'component', id: def.id };
  const uses = instancesOf(state, def.id).length;
  const partId = Object.entries(def.parts).find(([, p]) => p.nodeId === node.id)?.[0];
  const isRoot = def.tree?.rootIds[0] === node.id;
  // A managed design's own element may follow its component's site style properties in its styles.
  const followable = def.kind === 'managed' && STYLE_BINDING_KINDS.has(node.kind) ? def.properties : undefined;
  /**
   * A new site style property the style (of the base design, or of a look) follows, made and followed in one change:
   * every placement starts on the site style the element shows now.
   */
  const followNew = (option?: { axis: string; variant: string }) => (property: string, start: StyleValue | undefined, inState?: StyleState) => {
    // Planned on the project as it is now, and applied only to that revision: a name taken meanwhile is never reused.
    const snap = getState().snapshot;
    const now = snap?.state.components[def.id];
    const at = now?.tree?.nodes[node.id];
    const plan = snap && now && at ? newStyleProperty(snap.state, now, at, property, start) : null;
    if (!plan) return;
    void applyOps(
      [plan.operation, { type: 'node.setStyle', owner, nodeId: node.id, ...(option ? { variant: option.variant, axis: option.axis } : {}), ...styleAt(scope, inState), property, value: { $prop: plan.prop } }],
      `Let each placement choose ${styleWords(property)}${inState ? ` ${STATE_WORDS[inState]}` : ''} of ${subjectWords(state, refTo(owner, node.id))}`,
      undefined,
      snap!.revision
    );
  };
  // At the most properties a component can have, no new one is offered.
  const canAddProperty = Object.keys(def.properties).length < MAX_PROPERTIES;
  // The look the Style section styles: one option of a choice placements make, or the base design.
  const target = useVariantStyle(def);
  const lookable = variantStylable(def, node);
  const look = target && lookable ? target : null;
  const lookAxis = look ? def.variantAxes![look.axis] : undefined;
  const lookOption = look ? lookAxis!.options[look.variant] : undefined;
  // Component Studio previews the design's UI state at the values its toolbar shows: a component placed in the design
  // whose variant follows that state is styled as the canvas shows it.
  const studioView = useStore((s) => (s.definitionMode?.definitionId === def.id ? s.definitionMode.studio : undefined));
  const stateShown = previewedState(def, studioView);
  // A component placed in the design: its choices as the site starts them. One this design's state or property sets
  // shows that one's default.
  const startChoices: InstanceNode['variants'] =
    node.kind === 'instance'
      ? Object.fromEntries(
          Object.entries(startingVariants(node.variants, stateShown) ?? {}).map(([axis, v]) => [axis, isBinding(v) && '$prop' in v ? ((propBindingSchema(def.properties, v)?.default as string | undefined) ?? v) : v])
        )
      : undefined;
  // Under a look's own rules: what the design gives this element at each size without them (its own styles and the
  // default of every other choice), and for a component placed in the design, that component's design and the
  // changes this design makes to it.
  // Every rule on this element with the look chosen, the look's own included, weakest first: what a hover, focus or
  // pressed state of the look shows through is worked out among them (see stateUnder).
  const lookLayers = look
    ? node.kind === 'instance'
      ? (() => {
          const placed = state.components[node.definitionId];
          const rootId = placed?.parts.root?.nodeId ?? placed?.tree?.rootIds[0];
          const inner = placed?.kind === 'managed' && rootId ? designLayers(placed, rootId, startChoices) : [];
          // The other choices of this design style the placed component too, as their defaults. Their rules and the
          // placed design's own are equally specific, so the stylesheet's order decides: definitions by ID.
          // Each definition's stylesheet is written whole, its states included, before the next: its block.
          const outerFirst = def.id.localeCompare(node.definitionId) < 0;
          const outer = designLayers(def, node.id, { [look.axis]: look.variant })
            .filter((l) => l.styles)
            .map((l) => ({ ...l, block: outerFirst ? 0 : 1 }));
          const innerBlocks = inner.map((l) => ({ ...l, block: outerFirst ? 1 : 0 }));
          const layers = outerFirst ? [...outer, ...innerBlocks] : [...innerBlocks, ...outer];
          return [...layers, { styles: node.overrides?.root, strength: 3, wideColumns: true, unhides: inner.map((l) => l.styles) }];
        })()
      : designLayers(def, node.id, { [look.axis]: look.variant })
    : undefined;
  // Whether this element is in a grid as the canvas shows it, or in the look being styled.
  const gridChild = isGridChild(state, designGridRef(selection, owner, node.id, studio || !!look), scope, look ?? undefined);
  const lookInherited = lookLayers ? cascadeStyles(lookLayers.filter((l) => l.styles !== lookOption!.styles?.[node.id])) : undefined;
  // The look's preview renders only while the Inspector is on screen: a hidden one would prepare it again on every change.
  const inspecting = useStore((s) => s.dockOpen && s.rightTab === 'inspect');
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const workspaceKey = useStore((s) => s.snapshot?.workspaceKey);
  // Several layers selected together in Layers: Create would package only this one, so it is not offered.
  const several = useStore((s) => (s.layerSet ? (liveGroup(s)?.ids.length ?? 0) > 1 : false));
  // The design's own node, even when it was reached through a placement on the page.
  const create = several ? null : createComponentTarget({ state, readOnly, workspaceKey }, { owner, instancePath: [], nodeId: node.id });
  // A container of the design becomes the item of a new list: the same as the canvas and Layers.
  // Worked out once for each version of the project, not on every render: it reads the design (and, for rich text, every placement).
  const repeat = useMemo(() => (several ? null : repeatAsListTarget({ state, readOnly }, { owner: { kind: 'component', id: def.id }, instancePath: [], nodeId: node.id })), [several, state, readOnly, def.id, node.id]);
  // A container of the design becomes a slot each placement fills, or says why it can't: the same as the canvas and Layers.
  const slot = useMemo(() => (several ? null : turnIntoSlotTarget({ state, readOnly }, { owner: { kind: 'component', id: def.id }, instancePath: [], nodeId: node.id })), [several, state, readOnly, def.id, node.id]);
  // Wrap and Ungroup act on the design's own node, also when it was reached through a placement on the page, or on the
  // layers selected with it in Layers: followed, so the menu is rebuilt when they change.
  useStore((s) => {
    const g = s.layerSet ? liveGroup(s) : null;
    return g ? g.ids.join(' ') : null;
  });
  const designRef: ElementRef = { owner, instancePath: [], nodeId: node.id };
  const designPlan = isRoot ? null : planFor(designRef);
  const designWraps = wrapMenu(designPlan, false);
  const designItems: MenuItem[] = [
    ...(create ? [{ label: 'Create component…', icon: <Component />, onSelect: () => setState({ modal: { kind: 'create-component', ref: create } }) }] : []),
    ...(repeat ? [{ label: 'Repeat as list…', icon: <Repeat />, onSelect: () => setState({ modal: { kind: 'repeat-as-list', ref: repeat, workspaceKey: getState().snapshot?.workspaceKey } }) }] : []),
    ...(slot ? [{ ...turnIntoSlotItem(slot, (ref) => setState({ modal: { kind: 'turn-into-slot' as const, ref, workspaceKey: getState().snapshot?.workspaceKey } })), icon: <SquareDashed /> }] : []),
    ...((create || repeat || slot) && designWraps.length ? [{ separator: true }] : []),
    ...designWraps
  ];
  const title = partId && partId !== 'root' ? def.parts[partId].label : isRoot ? def.name : refLabel(state, { owner, instancePath: [], nodeId: node.id });
  // A copy of a theme component compares against the theme's design, so only real changes show as changes.
  const original = def.componentId ? catalogueComponent(state.site.themeId, def.componentId)?.tree?.nodes[node.id]?.styles : undefined;
  const changed: ResponsiveStyles | undefined = original
    ? Object.fromEntries(
        Object.entries(node.styles ?? {})
          .map(([sc, vals]) => [sc, Object.fromEntries(Object.entries(vals ?? {}).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify((original as ResponsiveStyles)[sc as keyof ResponsiveStyles]?.[k])))])
          .filter(([, vals]) => Object.keys(vals as object).length)
      )
    : node.styles;
  // A part inside a repeat is styled once for every item, in every placement.
  const repeated = enclosingRepeat(def, node.id);
  // The picture as the canvas shows it, through this component's one placement on the page (with the item
  // picked there); else the design's own picture, or its default for one each placement chooses. With several
  // placements on the page the canvas's choice isn't known here, so the default stands. The crop follows the
  // node's complete styles: `changed` lists only what differs from the theme's design.
  const onPage = pageId ? placementsOn(state, def.id, pageId) : [];
  const placement = onPage.length === 1 ? onPage[0] : undefined;
  const bound = node.kind === 'image' && isBinding(node.image) ? node.image : undefined;
  const ownRef = selection?.owner.kind === 'component' && selection.owner.id === def.id && selection.nodeId === node.id ? selection : undefined;
  const placedImage = node.kind === 'image' && bound && placement && ownRef ? shownImage(state, throughPlacement(ownRef, placement), bound) : undefined;
  // That placement (or the variants it picks) may set its own crop over the design's.
  const placed = placement ? resolveRef(state, placement).node : undefined;
  const cropKeys = ['aspectRatio', 'objectFit', 'objectPosition'];
  const setsCrop = (rs: ResponsiveStyles | undefined) => Object.values(rs ?? {}).some((sc) => cropKeys.some((k) => sc?.[k] !== undefined));
  const placementCrops =
    placed?.kind === 'instance' && ((partId !== undefined && setsCrop(placed.overrides?.[partId])) || selectedVariantStyles(def, placed.variants, node.id).some(setsCrop));
  const defImage =
    node.kind === 'image'
      ? {
          ...focusImage(
            state,
            devUrl,
            placedImage ?? (!bound ? node.image : '$prop' in bound ? propBindingSchema(def.properties, bound)?.default : undefined),
            [],
            'Each one shows its own picture. Select one on the page to see it here.',
            node.styles ?? {}
          ),
          note: placementCrops ? 'The placement on this page sets its own crop, so the canvas may differ.' : undefined
        }
      : undefined;
  const placedDef = node.kind === 'instance' ? state.components[node.definitionId] : undefined;
  // A button with words and no destination in the design: the site leaves it out of every placement, unless it changes
  // the component's UI state (a tab, a toggle), which makes it a real button.
  const fixedLink = node.kind === 'link' && !isBinding(node.link) ? (node.link as LinkValue | null | undefined) : undefined;
  const designUnlinked =
    node.kind === 'link' &&
    !isBinding(node.link) &&
    !stateActionRuns(def, node.stateAction, node.id) &&
    (node.appearance === 'primary' || node.appearance === 'secondary') &&
    typeof node.label === 'string' &&
    !!node.label.trim() &&
    (!fixedLink || fixedLink.type === 'none' || !fixedLink.target);
  const itemWord = repeated ? (def.properties[repeated] as { itemLabel?: string } | undefined)?.itemLabel?.toLowerCase() : undefined;
  const placements = uses === 1 ? '1 placement' : `${uses} placements`;
  // The design's parts, the whole design first, this one checked: across to another part without the overview.
  const rootId = def.tree?.rootIds[0];
  const designParts = [
    ...(rootId ? [{ label: `Whole ${def.name}`, current: isRoot, select: () => selectAndFocus({ owner, instancePath: [], nodeId: rootId }) }] : []),
    ...Object.entries(def.parts)
      .filter(([id]) => id !== 'root')
      .map(([id, p]) => ({ label: p.label, current: p.nodeId === node.id, select: () => selectAndFocus({ owner, instancePath: [], nodeId: p.nodeId, partId: id }) }))
  ];
  const kindLine = isRoot ? (
    'Component design'
  ) : (
    <>
      Part of{' '}
      {/* Back to the design's parts, as Esc goes: the whole design is one of them. */}
      <Tooltip state={`Show the parts of ${def.name}`} shortcut="stepOut">
        <button
          className="link-btn"
          onClick={() => {
            setState({ selection: null });
            focusName();
          }}
        >
          {def.name}
        </button>
      </Tooltip>
      {repeated ? (
        <>
          {' '}
          <span className="insp-kind-pos">· every {itemWord ?? 'item'}</span>
        </>
      ) : null}
    </>
  );
  return (
    <>
      <Header
        title={title}
        kind={kindLine}
        tone="definition"
        icon={isRoot ? <Component /> : elementKind(node).icon}
        actions={
          <>
            {designItems.length > 0 && <SelectionActions title={title} selection={create ?? designRef} ask={false} items={designItems} group={several ? groupCount(designPlan!.group) : undefined} />}
            <DoneButton />
          </>
        }
      >
        <EverywhereScope
          state={state}
          def={def}
          aside={
            designParts.length > 1 && (
              <span className="insp-mini-row">
                <PartsButton title={def.name} parts={designParts} />
              </span>
            )
          }
        />
      </Header>
      <Problems>
        {designUnlinked && (
          <Problem onGo={() => revealContentField('def-content', 'link')} go="Choose a link">
            <strong>Visitors won’t see this button.</strong> It has no link in the design, so no placement shows it.
          </Problem>
        )}
      </Problems>
      {/* A collection loop in the design, and what its elements show of each entry. */}
      {node.kind === 'repeat' && isCollectionLoop(node) && (
        <Section title="Entries" id="def-loop-source" level={LEVEL}>
          <LoopSourceControls state={state} owner={owner} node={node} />
        </Section>
      )}
      <EntryFieldsSection state={state} owner={owner} node={node} />
      <DesignContentSection state={state} def={def} node={node} />
      {/* A component placed in the design: what it is given here, the same in every placement. */}
      {node.kind === 'instance' && placedDef && <NestedInputs state={state} def={def} node={node} placedDef={placedDef} />}
      {node.kind === 'instance' && placedDef && <NestedDesign state={state} def={def} node={node} placedDef={placedDef} />}
      <PartSection def={def} node={node} level={LEVEL} />
      {isRoot && <PlacementRoleSection state={state} def={def} />}
      {isRoot && <PropertiesSection def={def} level={LEVEL} />}
      <SlotsSection def={def} node={node} level={LEVEL} />
      {isRoot && <VariantsSection def={def} level={LEVEL} onStyle={(t) => styleLook(def, t)} />}
      {isRoot && <UiStateSection def={def} level={LEVEL} />}
      <ConditionControls def={def} node={node} level={LEVEL} />
      {node.kind === 'element' && (
        <Section title="Interaction group" id="def-group" defaultOpen={false} level={LEVEL} scope={node.interactionGroup ? 'On' : undefined}>
          <GroupSwitch owner={owner} node={node} />
        </Section>
      )}
      {node.kind === 'link' && <ClickActionSection def={def} node={node} level={LEVEL} />}
      {overlayOffered(def, node) && <OverlaySection def={def} node={node} level={LEVEL} />}
      {node.kind === 'instance' && webMcpOn(state.site) && isWebMcpForm(placedDef) && (
        <Section title="Agent tool" id="def-webmcp" defaultOpen={false} level={LEVEL}>
          <FormToolFields state={state} owner={owner} node={node} def={placedDef} />
        </Section>
      )}
      {(node.kind === 'element' || node.kind === 'repeat' || node.kind === 'image' || (node.kind === 'text' && (wordsCapable(def, node) || node.appear !== undefined || node.appearDelay !== undefined)) || (node.kind === 'instance' && (entranceCapable(state, placedDef) || node.appear !== undefined || node.appearFrom !== undefined || node.appearDelay !== undefined))) && (
        <Section
          title="Entrance"
          id="def-entrance"
          defaultOpen={false}
          level={LEVEL}
          scope={node.kind === 'repeat' ? (node.appearStagger ? 'Staggered' : undefined) : appearSummary(state, owner, node)}
        >
          {node.kind === 'repeat' ? (
            <StaggerSwitch owner={owner} node={node} />
          ) : node.kind === 'image' ? (
            <ImageEntranceField state={state} owner={owner} node={node} />
          ) : (
            <EntranceField state={state} owner={owner} node={node} />
          )}
        </Section>
      )}
      {/* The placed Section's own columns, for every look: hidden while a look is styled, which they would not follow. */}
      {node.kind === 'instance' && placedDef?.kind === 'managed' && !look && (
        <ColumnLayout
          owner={owner}
          def={placedDef}
          node={node}
          variants={startChoices}
          tokens={tokens}
          onSet={(partId) => (property, value, expectedRevision) =>
            commitOps([{ type: 'node.setStyle', owner, nodeId: node.id, partId, scope, property, value }], styleLabel(state, property, refTo(owner, node.id), placedDef?.parts[partId]?.label, value), styleKey(property, `${def.id}:${node.id}:${partId}:${scope}:${property}`), expectedRevision)
          }
        />
      )}
      {node.kind === 'repeat' || node.kind === 'slot' ? (
        <UnstyledStructure node={node} id="def-style" stored={node.styles != null || structuralLooks(def, node.id).length > 0} onClear={() => void applyOps(structuralResets(def, owner, node.id), forLabel(state, 'Clear styles', refTo(owner, node.id)))} />
      ) : (
      <Section title="Style" id="def-style" level={LEVEL} scope={[look ? `${lookAxis!.label}: ${lookOption!.label}` : '', repeated ? `Every ${itemWord ?? 'item'}` : '', placements].filter(Boolean).join(' · ')}>
        <StyleTargetField def={def} target={look} disabledReason={lookable ? undefined : 'A look styles the elements inside this, not this itself.'} />
        {look ? (
          <>
            {inspecting && !studio && (
              <div className="contract-preview" aria-label={`${def.name} with ${lookOption!.label}`}>
                <LivePreview spec={{ definitionId: def.id, variants: { [look.axis]: look.variant } }} label={lookOption!.label} maxH={180} fallback={<span className="faint insp-note">{def.name}</span>} />
              </div>
            )}
            <StyleControls
              key={`${look.axis}:${look.variant}`}
              styles={lookOption!.styles?.[node.id]}
              inherited={lookInherited}
              layers={lookLayers}
              wideColumns
              tokens={tokens}
              allowed={node.kind === 'instance' ? (placedDef?.parts.root?.styleControls ?? styleSetFor(node))?.filter((c) => c !== 'parallax') : styleSetFor(node)}
              gridChild={gridChild}
              grouped={inGroupAt(state, owner, node.id)}
              properties={followable}
              onNewProperty={canAddProperty ? followNew(look) : undefined}
              onSet={(property, value, expectedRevision, inState) =>
                commitOps(
                  [{ type: 'node.setStyle', owner, nodeId: node.id, variant: look.variant, axis: look.axis, ...styleAt(scope, inState), property, value }],
                  `${value === null ? 'Reset' : 'Set'} ${styleWords(property)}${inState ? ` ${STATE_WORDS[inState]}` : ''} for the ${lookOption!.label} look of ${subjectWords(state, refTo(owner, node.id))}`,
                  styleKey(property, `${def.id}:${node.id}:${look.axis}:${look.variant}:${styleScopeKey(scope, inState)}:${property}`),
                  expectedRevision
                )
              }
              onReset={(sc, states) =>
                void applyOps(
                  styleResets({ type: 'node.resetStyles', owner, nodeId: node.id, variant: look.variant, axis: look.axis }, sc, states),
                  states?.length ? `${resetWords('', states)} of the ${lookOption!.label} look of ${subjectWords(state, refTo(owner, node.id))}` : `Clear the ${lookOption!.label} look of ${subjectWords(state, refTo(owner, node.id))}`
                )
              }
              resetLabel={`Clear the ${lookOption!.label} look here`}
              target={`the ${lookOption!.label} look of this element`}
            />
          </>
        ) : node.kind === 'instance' ? (
          <StyleControls
            styles={node.overrides?.root}
            inherited={placedDef?.kind === 'managed' && placedDef.tree ? designStyles(placedDef, placedDef.parts.root?.nodeId ?? placedDef.tree.rootIds[0], startingVariants(node.variants, stateShown)) : undefined}
            wideColumns
            tokens={tokens}
            allowed={(placedDef && partStyleControls(placedDef, 'root')) ?? styleSetFor(node)}
            gridChild={gridChild}
            grouped={inGroupAt(state, owner, node.id)}
            layers={placedDef?.kind === 'managed' && placedDef.tree ? designLayers(placedDef, placedDef.parts.root?.nodeId ?? placedDef.tree.rootIds[0], startingVariants(node.variants, stateShown)) : undefined}
            hoverPresets={presetsAt(state, owner, node, node.overrides?.root, 'root')}
            onSet={(property, value, expectedRevision, inState) =>
              commitOps([{ type: 'node.setStyle', owner, nodeId: node.id, partId: 'root', ...styleAt(scope, inState), property, value }], styleLabel(state, property, refTo(owner, node.id), undefined, value, inState), styleKey(property, `${def.id}:${node.id}:root:${styleScopeKey(scope, inState)}:${property}`), expectedRevision)
            }
            onReset={(sc, states) => void applyOps(styleResets({ type: 'node.resetStyles', owner, nodeId: node.id, partId: 'root' }, sc, states), forLabel(state, resetWords('Reset overrides', states), refTo(owner, node.id)))}
            target={`the ${(node.name ?? placedDef?.name ?? 'component').toLowerCase()} itself`}
          />
        ) : (
        <StyleControls
          styles={changed}
          inherited={original}
          designSizesWin
          stored={node.styles}
          tokens={tokens}
          allowed={styleSetFor(node)}
          gridChild={gridChild}
          grouped={inGroupAt(state, owner, node.id)}
          image={defImage}
          hoverPresets={presetsAt(state, owner, node, node.styles)}
          properties={followable}
          onNewProperty={canAddProperty ? followNew() : undefined}
          onSet={(property, value, expectedRevision, inState) => {
            // Resetting a value restores the original design's value, when there is one.
            const restore = value === null ? original?.[styleScopeKey(scope, inState)]?.[property] : undefined;
            return commitOps(
              [{ type: 'node.setStyle', owner, nodeId: node.id, ...styleAt(scope, inState), property, value: restore ?? value }],
              styleLabel(state, property, refTo(owner, node.id), undefined, restore ?? value, inState),
              styleKey(property, `${def.id}:${node.id}:${styleScopeKey(scope, inState)}:${property}`),
              expectedRevision
            );
          }}
          onReset={
            original
              ? (only, states) => {
                  const ops: EditOperation[] = [];
                  // A size restores its resting style and its states; without one, every rule that changed. With
                  // states, only their rules.
                  for (const key of Object.keys(changed ?? {}) as Array<keyof ResponsiveStyles>) {
                    const at = parseStyleScopeKey(key);
                    if (!at || (only && at.scope !== only) || (states?.length && !(at.state && states.includes(at.state)))) continue;
                    for (const prop of Object.keys(changed?.[key] ?? {})) ops.push({ type: 'node.setStyle', owner, nodeId: node.id, scope: at.scope, ...(at.state ? { state: at.state } : {}), property: prop, value: (original[key]?.[prop] ?? null) as StyleValue | null });
                  }
                  if (ops.length) void applyOps(ops, forLabel(state, states?.length ? resetWords('', states) : 'Restore the design’s styles', refTo(owner, node.id)));
                }
              : (sc, states) => void applyOps(styleResets({ type: 'node.resetStyles', owner, nodeId: node.id }, sc, states), forLabel(state, resetWords('Clear styles', states), refTo(owner, node.id)))
          }
          resetLabel={original ? 'Restore original design' : 'Clear styles on this element'}
        />
        )}
      </Section>
      )}
    </>
  );
}

/**
 * The Style section of a list or a slot: each renders what it holds and no element of its own, so nothing styled on it
 * would show (#3091). It says where the styles go instead, and clears any a hand edit left on it.
 */
function UnstyledStructure({ node, id, stored, onClear }: { node: GraphNode & { kind: 'repeat' | 'slot' }; id: string; stored: boolean; onClear: () => void }) {
  return (
    <Section title="Style" id={id} level={LEVEL}>
      <p className="faint insp-note">
        {node.kind === 'repeat' ? 'A list' : 'A slot'} shows what it holds with no element of its own, so it has no styles. Select the container around it to lay out its{' '}
        {node.kind === 'repeat' ? 'items' : 'content'}, or an element inside it to style that.
      </p>
      {stored && (
        <button className="insp-mini" onClick={onClear}>
          Clear the styles stored on it
        </button>
      )}
    </Section>
  );
}

/** The language a page is written in, and the same page in other languages. */
function PageLanguage({ page, state }: { page: PageDoc; state: ProjectState }) {
  const site = siteLanguage(state.site);
  const peers = translationPeers(state, page);
  const group = linkedGroup(state, page);
  const own = typeof page.language === 'string' ? page.language : '';
  const menu = useMenu();
  const linkButton = useRef<HTMLButtonElement>(null);
  // Set by Unlink (true) or by linking a page (its ID): once the rows have changed, focus moves on to the button for
  // linking another version, or, when that has gone with the last page it could link, to the page just linked.
  const refocus = useRef<string | boolean>(false);
  useEffect(() => {
    const to = refocus.current;
    if (!to) return;
    refocus.current = false;
    // With nothing left to link (the line said why in its place), the section's own field takes focus.
    const panel = '#dock-panel-inspect';
    (linkButton.current ?? (typeof to === 'string' ? document.querySelector<HTMLElement>(`${panel} [data-translation="${CSS.escape(to)}"]`) : null) ?? document.querySelector<HTMLElement>(`${panel} [aria-label="Page language"]`))?.focus();
  }, [peers.length]);
  // Two sets of translations are never merged: a page with translations joins only pages without any of their own.
  // A page that can't join is offered refused, with the reason under it: it is in another set, or a language this
  // set already has would be there twice.
  const mine = new Set([page.id, ...peers.map((p) => p.id)]);
  const candidates = state.site.pageOrder
    .map((id) => state.pages[id])
    .filter((p) => p && !mine.has(p.id))
    .map((p) => (group && linkedGroup(state, p) ? { page: p, reason: 'In another set of translations', direct: null } : { page: p, ...clashReason(state, page, p, mine) }));
  // A link the project refuses changes no rows: nothing to move focus on from.
  const link = (pageId: string, to: string | null, label: string) => void applyOps([{ type: 'page.update', pageId, linkTranslationTo: to }], label).then((r) => !r && (refocus.current = false));
  // Closed until wanted: its heading says what the page is written in and how many versions it has.
  const name = languageName(own || site);
  const summary = peers.length ? `${name} · ${peers.length} translation${peers.length === 1 ? '' : 's'}` : own ? name : `${name} · site language`;
  // When nothing can be linked only because every other page is in a language this set has (a site in one language,
  // the usual case), one line says so in place of the button: a menu of refusals would say it once a row.
  const open = candidates.filter((c) => !c.reason);
  const refused = candidates.filter((c) => c.reason);
  const twins = new Set(refused.map((c) => c.direct));
  const n = refused.length;
  const others = n === 1 ? 'The other page is' : n === 2 ? 'Both other pages are' : `All ${n} other pages are`;
  const give = peers.length ? 'Give one a language none of these versions has yet' : 'Give one another language';
  const sameAll = open.length || !n || twins.has(null) ? null : twins.size === 1 ? `${others} in ${languageName([...twins][0]!)} too. ${give}, then link it here.` : `${others} in a language one of these versions already has. ${give}, then link it here.`;
  // A page with versions of its own brings them along: said on its row, before it is chosen.
  const joins = (p: PageDoc) => {
    const theirs = translationPeers(state, p).map((t) => pageLanguageName(state, t));
    return theirs.length ? ` · Also links its ${theirs.join(' and ')} version${theirs.length === 1 ? '' : 's'}` : '';
  };
  // Two rows that read alike (same title, same language) each add the page's address, so the one meant can be told.
  const alike = lookAlikePages(state, candidates.map((c) => c.page));
  const at = (p: PageDoc) => (alike.has(p.id) ? ` · ${p.route}` : '');
  // The pages that can be linked first, each with its language; then those that can't, each saying why.
  const items = (): MenuItem[] => {
    return [
      ...(open.length ? [] : [{ info: true, label: 'No page can be linked yet. Each one says why.' }]),
      ...open.map(({ page: p }) => ({ id: p.id, label: p.title, description: `${pageLanguageName(state, p)}${isDraftPage(state, p) ? ' · Draft' : ''}${at(p)}${joins(p)}`, onSelect: () => ((refocus.current = p.id), link(page.id, p.id, 'Link translation')) })),
      ...(open.length && refused.length ? [{ heading: 'Can’t be linked' }] : []),
      ...refused.map(({ page: p, reason }) => ({ id: p.id, label: p.title, description: `${reason!}${at(p)}`, disabled: true }))
    ];
  };
  return (
    <Section title="Language" id="page-language" level={LEVEL} defaultOpen={false} scope={summary}>
      <PageLanguageField page={page} state={state} />
      {/* One line under the field: why there is no Link button when there isn't one, else what linking does. */}
      <Field
        label="Translations"
        hint={!candidates.length ? (peers.length ? 'Every other page is already linked' : 'No other pages yet') : sameAll ? (peers.length ? 'No more translations to link' : 'No page in another language yet') : undefined}
        info={`The same page in another language, so search engines show each visitor theirs. ${!candidates.length && !peers.length ? 'Duplicate this page, give the copy its language, then link it here.' : (sameAll ?? 'To let visitors switch, link to the other version from the page.')}`}
      >
        {peers.length > 0 && (
          <ul className="insp-translations" aria-label="Translations of this page">
            {peers.map((p) => (
              <li key={p.id}>
                <button
                  className="insp-translation"
                  data-translation={p.id}
                  onClick={() => {
                    selectPage(p.id);
                    focusName();
                  }}
                  aria-label={`Open ${p.title}, ${pageLanguageName(state, p)}${isDraftPage(state, p) ? ', draft' : ''}`}
                >
                  <span className="insp-translation-title">{p.title}</span>
                  <span className="insp-translation-meta">
                    {pageLanguageName(state, p)}
                    {isDraftPage(state, p) ? ' · Draft' : ''}
                  </span>
                </button>
                <button
                  className="btn btn-sm btn-ghost"
                  onClick={() => {
                    refocus.current = true;
                    link(p.id, null, 'Unlink translation');
                  }}
                  aria-label={`Unlink ${p.title}`}
                >
                  Unlink
                </button>
              </li>
            ))}
          </ul>
        )}
        {candidates.length > 0 && !sameAll ? (
          <button ref={linkButton} className="btn btn-sm insp-inline-btn" data-link-translation {...menu.triggerProps()} onClick={(e) => menu.openAt(e.currentTarget, items, 'Link a translation')}>
            <LinkIcon aria-hidden="true" /> Link a translation
          </button>
        ) : null}
        {menu.node}
      </Field>
    </Section>
  );
}

/**
 * Why `other` can't join `page`'s translations, or no reason: a language would be there twice. Named from where the author
 * stands: "English, like this page", or, when the clash is with a page `other` is already linked to, "Its English
 * version, Home, would clash with About".
 */
function clashReason(state: ProjectState, page: PageDoc, other: PageDoc, mine: Set<string>): { reason: string | null; direct: string | null } {
  const clash = linkClash(state, page, other);
  if (!clash) return { reason: null, direct: null };
  const lang = languageName(clash.language);
  const ours = mine.has(clash.a.id) ? clash.a : clash.b;
  const theirs = ours === clash.a ? clash.b : clash.a;
  const here = ours.id === page.id ? 'this page' : ours.title;
  // `direct`: the page itself is in a language this set has, the one refusal a single line can speak for.
  if (theirs.id === other.id) return { reason: `${lang}, like ${here}`, direct: languageKey(clash.language) };
  if (!mine.has(theirs.id)) return { reason: `Its ${lang} version, ${theirs.title}, would clash with ${here}`, direct: null };
  return { reason: `${lang} twice already: ${clash.a.title} and ${clash.b.title}`, direct: null };
}

/**
 * The versions in other languages that changed since this page was last brought up to date (#2127): each one opens,
 * and the page is marked up to date once it has been checked against them. Shown only while there is something to
 * review, and in Content mode too, where the Language section is not: keeping words in step is content work.
 */
function TranslationReview({ page, state }: { page: PageDoc; state: ProjectState }) {
  const revision = useStore((s) => s.snapshot?.revision);
  const entries = translationReview(state, page);
  if (!entries.length) return null;
  const pending = entries.filter((e) => e.state === 'pending').map((e) => e.page.title);
  const names = (titles: string[]) => (titles.length > 1 ? `${titles.slice(0, -1).join(', ')} and ${titles[titles.length - 1]}` : titles[0]);
  return (
    <Section title="Translation review" id="page-translation-review" level={LEVEL} scope={pending.length ? 'Needs review' : 'Edited since'}>
      <p className="muted insp-note">
        {pending.length
          ? `${names(pending)} changed since this version was last updated. Check that this page still says the same, then mark it up to date.`
          : `This page has been edited since ${names(entries.map((e) => e.page.title))} changed. Mark it up to date once it says the same.`}
      </p>
      <ul className="insp-translations" aria-label="Versions changed since this page was updated">
        {entries.map(({ page: p, state: at }) => (
          <li key={p.id}>
            <button
              className="insp-translation"
              data-translation-review={p.id}
              data-review-state={at}
              onClick={() => {
                selectPage(p.id);
                focusName();
              }}
              aria-label={`Open ${p.title}, ${pageLanguageName(state, p)}, ${at === 'pending' ? 'changed since this page was updated' : 'this page edited since'}`}
            >
              <span className="insp-translation-title">{p.title}</span>
              <span className="insp-translation-meta">
                {pageLanguageName(state, p)} · {at === 'pending' ? 'Changed' : 'Edited since'}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <button id="page-translation-up-to-date" className="btn btn-sm insp-inline-btn" onClick={() => void applyOps([{ type: 'page.update', pageId: page.id, translationUpToDate: true }], `Mark ${page.title} up to date`, undefined, revision)}>
        <CheckCheck aria-hidden="true" /> Mark up to date
      </button>
    </Section>
  );
}

/** A page's language by name ("French"), its own or the site's. */
const pageLanguageName = (state: ProjectState, p: PageDoc) => languageName(pageLanguage(state.site, p));

/** The longest language code a page can save, as the site's. */
const PAGE_LANGUAGE_MAX = 20;

/**
 * The page's own language, typed as a language's name ("French") or a code ("fr-CA") and saved as the code, as the
 * site's Language field takes it. Empty uses the site language, named in the hint.
 */
function PageLanguageField({ page, state }: { page: PageDoc; state: ProjectState }) {
  const site = siteLanguage(state.site);
  const peers = translationPeers(state, page);
  const own = typeof page.language === 'string' ? page.language : '';
  const [error, setError] = useState<string | null>(null);
  const shown = languageName(own || site);
  return (
    <Field
      label="Page language"
      error={error}
      hint={
        own ? (
          <>
            <strong className="insp-lang-name">{shown}</strong> · clear for the site language
          </>
        ) : undefined
      }
    >
      <DraftInput
        value={own}
        placeholder={languageName(site)}
        keep={`page:${page.id}:language`}
        keepWhile={pageAlive(page.id)}
        check={(v) => {
          const code = languageCodeFor(v) ?? v.trim();
          if (code && !isLanguageCode(code)) return { message: 'Type a language, such as French, or a code, such as fr-CA.' };
          if (code.length > PAGE_LANGUAGE_MAX) return { message: `A language code can be at most ${PAGE_LANGUAGE_MAX} characters.` };
          // A language one of its translations already has (or, cleared, the site's) would be there twice.
          const twin = peers.find((p) => languageKey(pageLanguage(state.site, p)) === languageKey(code || site));
          return twin ? { message: `${twin.title} is already the ${languageName(code || site)} version. Give it another language first, or unlink it.` } : null;
        }}
        onProblem={(p) => setError(p?.message ?? null)}
        onCommit={(v) => void applyOps([{ type: 'page.update', pageId: page.id, language: languageCodeFor(v) ?? v.trim() }], `Change page language (${page.title})`)}
        ariaLabel="Page language"
      />
    </Field>
  );
}

/** What a part of a computed list shows, and where to change it: the post it comes from. */
function ComputedItemNote({ state, entryId, listLabel }: { state: ProjectState; entryId?: string; listLabel: string }) {
  const post = entryId ? findEntry(state, entryId) : undefined;
  if (!post) return <p className="muted insp-note">The {listLabel} come from a collection’s entries. Click one on the page to see where it comes from.</p>;
  return (
    <>
      <p className="muted insp-note">
        From “{post.entry.title}” in {post.collection.settings.name}, and follows it: its title, date, author, excerpt, featured image and categories are changed there, and every feed shows the change.
      </p>
      <button className="btn btn-sm insp-inline-btn" onClick={() => void openPost(post.collection.settings.id, post.entry.id)}>
        Edit {post.entry.title}
      </button>
    </>
  );
}

/**
 * Which page this page is inside, chosen from a list: the page moves into that page's folder, keeping the last part
 * of its address ("/kitchens/" inside Lookbook becomes "/lookbook/kitchens/"), with the pages inside it. A page that
 * could not move there (too deep, or onto an address in use) is offered disabled. Where its link sits in the header
 * menu is chosen in the menu itself.
 */
function PageLocation({ page, state }: { page: PageDoc; state: ProjectState }) {
  // The version of the project these choices come from: a move is sent against it, so a page that moved meanwhile
  // asks the author to choose again rather than landing somewhere else.
  const revision = useStore((s) => s.snapshot?.revision);
  const rows = pageRows(state.pages, state.site.pageOrder);
  const parentId = pageParents(Object.values(state.pages)).get(page.id) ?? '';
  const leaf = routeLeaf(page.route);
  const branch = new Set([page.id, ...pagesWithin(state.pages, page.id)]);
  /** Why the page cannot move to `to`, or null. */
  const problem = (to: string) => (to === page.route ? null : (validateRoute(to) ?? (planRouteMove(state, page.id, to, validateRoute) as { error?: string }).error ?? null));
  const choices = rows
    .filter((r) => r.id !== state.site.homePageId && !branch.has(r.id))
    .map((r) => {
      const to = `${state.pages[r.id].route}${leaf}/`;
      return { ...r, to, err: problem(to) };
    });
  const atTop = `/${leaf}/`;
  const topErr = problem(atTop);
  // An address with folders no page uses ("/lookbook/2026/kitchens/") is shown as it is, so its parent (or the top
  // level) can still be chosen to move it straight there.
  const exact = (parentId ? `${state.pages[parentId].route}${leaf}/` : atTop) === page.route;
  const move = (id: string) => {
    const to = id ? choices.find((c) => c.id === id)?.to : atTop;
    if (!to || to === page.route) return;
    void applyOps([{ type: 'page.update', pageId: page.id, route: to }], id ? `Move page ${page.title} into ${state.pages[id].title}` : `Move page ${page.title} to the top level`, undefined, revision);
  };
  const menu = useMenu();
  const controlId = useId();
  const current = exact ? (parentId ? state.pages[parentId].title : 'Top level') : parentId ? `${state.pages[parentId].title}, at ${page.route}` : `Top level, at ${page.route}`;
  // Each choice says the address the page would take there, or, refused, why it can't go there.
  // An address with folders of its own is where it is now, checked first; choosing its parent moves it straight inside.
  const items = (): MenuItem[] => [
    ...(exact ? [] : [{ id: ':here', label: `${parentId ? state.pages[parentId].title : 'Top level'}, as it is`, description: page.route, checked: true, onSelect: () => {} }]),
    { id: ':top', label: 'Top level', description: topErr ?? atTop, disabled: !!topErr, checked: exact && !parentId, onSelect: () => move('') },
    ...choices.map((c) => ({
      id: c.id,
      label: state.pages[c.id].title,
      description: c.err ?? c.to,
      disabled: !!c.err,
      checked: exact && parentId === c.id,
      onSelect: () => move(c.id)
    }))
  ];
  return (
    <Field
      label="Inside"
      controlId={controlId}
      info={`Moves the page’s address inside the page you choose. ${followsPageOrder(state) ? 'Its link stays in the same part of the header menu, in the order the pages are listed.' : 'Its link in the header menu stays where it is.'}`}
    >
      <button
        id={controlId}
        type="button"
        className="select insp-inside"
        aria-label={`Inside page: ${current}`}
        aria-describedby={`${controlId}-info`}
        {...menu.triggerProps()}
        onClick={(e) => menu.openAt(e.currentTarget, items, `Move ${page.title} inside`)}
      >
        {current}
      </button>
      {menu.node}
    </Field>
  );
}

/** A language code by name ("fr" → "French"), or the code itself when it isn't one the system knows. */
function languageName(code: string): string {
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(code);
    return name && name !== code ? name : code;
  } catch {
    return code;
  }
}

/**
 * Whether the website serves a page as plain HTML, without SvelteKit's scripts (generator/static-pages.ts): the author's
 * preference, and while it is on, whether the page gets it or the first thing that keeps its scripts. The preference
 * stays as the author set it when something that needs scripts is added, and takes effect again once that is gone.
 */
function PageStaticHtml({ page, state, upd }: { page: PageDoc; state: ProjectState; upd: PageUpd }) {
  const on = page.preferStaticHtml === true;
  const verdict = useMemo(() => (on ? staticHtmlVerdict(state, page.id) : null), [on, state, page.id]);
  // What the project's files on disk decide, which the documents cannot say: its own route files win.
  const kept = useStore((s) => !!s.snapshot?.keptPageModules?.includes(staticPageModule(page)));
  const hint = !verdict ? undefined : verdict.static ? (
    kept ? (
      'Still loads SvelteKit’s scripts: the project’s own route files, client hooks or edited generated code decide how this page runs.'
    ) : (
      'Served as plain HTML, without SvelteKit’s scripts'
    )
  ) : (
    <>
      Still loads JavaScript. {staticHtmlReason(verdict)}
      {verdict.part && ` Hide the shared ${verdict.part} here to leave it out.`}
    </>
  );
  return (
    <SwitchRow
      checked={on}
      onChange={(v) => upd({ preferStaticHtml: v }, v ? 'Prefer static HTML for page' : 'Load scripts on page')}
      label="Prefer static HTML"
      hint={hint}
      info="The website serves the page as plain HTML, without SvelteKit’s scripts, while nothing on it needs them: no form, search, tabs, carousel, entrance or submenu. The site’s own head code and integrations still load. The editor’s preview always runs the scripts."
    />
  );
}

/** Which shared parts a page shows, for its closed section's heading. */
const shellSummary = (header: boolean, footer: boolean) => (header && footer ? 'Both shown' : header ? 'Header only' : footer ? 'Footer only' : 'Both hidden');

/**
 * A page's Search & sharing settings, under Open in SEO view, where its previews are (#708), with Write or Improve
 * with AI on its search title and description (#3109). The title and description meters, and those actions, follow
 * what is typed before it is saved. Its own component, so typing re-renders only this.
 */
function PageSearchSettings({ page, state, draft, upd }: { page: PageDoc; state: ProjectState; draft: boolean; upd: PageUpd }) {
  const subject = useMemo<SeoSubject>(() => ({ kind: 'page', pageId: page.id }), [page.id]);
  const { typed, on: typedOn } = useTypedSeo(subjectKey(subject));
  const { doc: seoDoc } = useDocumentPreview(state, subject, typed);
  const ai = useMemo(() => ({ typed, from: 'inline' as const }), [typed]);
  return (
    <>
      <SeoInlineActions subject={subject} />
      <PageSearchFields page={page} state={state} draft={draft} upd={upd} on={typedOn} doc={seoDoc} ai={ai} />
    </>
  );
}

function PageSettings({ page, state }: { page: PageDoc; state: ProjectState }) {
  const previewing = useStore((s) => s.mode === 'preview');
  const dev = useStore((s) => !!s.settings?.developerMode);
  const [titleError, setTitleError] = useState<string | null>(null);
  if (!page) return null;
  // History says which page each setting was changed on: "Change browser title (About)".
  const upd = pageUpdater(page);
  const isHome = page.id === state.site.homePageId;
  const draft = isDraftPage(state, page);
  return (
    <div className="panel-body insp">
      <Header title={page.title} kind={`${isHome ? 'Home page' : draft ? 'Draft page' : 'Page'} · ${isHome ? '/' : page.route}`} icon={isHome ? <House /> : <FileText />}>
        {previewing ? (
          <Scope
            tone="local"
            icon={<Eye />}
            aside={
              // The button goes with Preview, so focus moves on to the page's name.
              <span className="insp-mini-row">
                <button
                  className="insp-mini"
                  onClick={() => {
                    setMode('edit');
                    focusName();
                  }}
                >
                  Back to Edit
                </button>
              </span>
            }
          >
            <strong>Previewing.</strong> Page settings stay editable.
          </Scope>
        ) : null}
      </Header>
      <Section title="Page" id="page-basic" level={LEVEL} scope={!isHome && draft ? 'Draft' : undefined}>
        {/* Reached by name from a finding about the title (openEditorDestination). */}
        <div data-seo-field="pageTitle">
          <Field label="Title" error={titleError}>
            {/* An empty title is refused as Address refuses an address: the field stays empty with the reason beside
                it until a title is typed (or Escape brings the saved one back). */}
            <DraftInput prose
              value={page.title}
              limit={TEXT_LIMITS.pageTitle}
              keep={`page:${page.id}:title`}
              keepWhile={pageAlive(page.id)}
              check={(v) => (v.trim() ? null : { message: `A page needs a title. The saved title is still “${page.title}”.` })}
              onProblem={(p) => setTitleError(p?.message ?? null)}
              // The labels that still say the old title are offered alongside once the rename is saved.
              onCommit={(v) => void renamePage(page.id, page.title, v.trim())}
            />
          </Field>
        </div>
        <PageAddressField page={page} state={state} upd={upd} />
        {!isHome && <PageLocation page={page} state={state} />}
        {/* The Home page is the website's front door: it is always published. */}
        {!isHome && (
          <SwitchRow
            id="page-draft"
            checked={draft}
            onChange={(v) => upd({ draft: v }, v ? 'Keep page as draft' : 'Publish page')}
            label="Keep as draft"
            hint={draft ? 'Left out of the export' : undefined}
          />
        )}
      </Section>
      {/* Settings most pages leave alone sit closed, each heading saying where it stands, so Search & sharing is in reach. */}
      <TranslationReview page={page} state={state} />
      <PageLanguage page={page} state={state} />
      <Section title="Header & footer" id="page-shell" level={LEVEL} defaultOpen={false} scope={shellSummary(showsPart(page, 'header'), showsPart(page, 'footer'))}>
        <div className="insp-shell" role="group" aria-label="Shared header and footer on this page">
          <SwitchRow id="page-show-header" checked={showsPart(page, 'header')} onChange={(v) => upd({ showHeader: v }, v ? 'Show shared header on page' : 'Hide shared header on page')} label="Show shared header" />
          <SwitchRow id="page-show-footer" checked={showsPart(page, 'footer')} onChange={(v) => upd({ showFooter: v }, v ? 'Show shared footer on page' : 'Hide shared footer on page')} label="Show shared footer" />
        </div>
        <PageStaticHtml page={page} state={state} upd={upd} />
      </Section>
      <Section title="Search & sharing" id="page-seo" level={LEVEL} defaultOpen={false} scope={searchSummary(page)}>
        <PageSearchSettings page={page} state={state} draft={draft} upd={upd} />
      </Section>
      {/* What the page is for search engines: a service, product or event of the publisher's, with its facts. */}
      <Section title="Structured data" id="page-structured-data" level={LEVEL} defaultOpen={false} keepMounted scope={structuredSummary(page)}>
        <StructuredDataFields page={page} upd={upd} />
      </Section>
      {dev && (
        <Section title="Advanced" id="page-adv" defaultOpen={false} level={LEVEL}>
          <button className="btn btn-sm insp-inline-btn" onClick={() => setState({ modal: { kind: 'page-source', pageId: page.id } })}>
            <FileCode2 aria-hidden="true" /> View generated source
          </button>
          <p className="muted insp-note">
            Page ID <span className="mono insp-page-id">{page.id}</span>
          </p>
        </Section>
      )}
      <button className="insp-goto" onClick={() => openSiteStyles()}>
        <span className="insp-kind local" aria-hidden="true">
          <Palette />
        </span>
        <span className="grow">
          <strong>Site styles</strong>
          <span>Colors, fonts and spacing</span>
        </span>
        <ChevronRight aria-hidden="true" className="chev" />
      </button>
    </div>
  );
}

/** The workspaces that cover the canvas, by name, for the Inspector's line beside them. */
const COVERING: Record<'seo' | 'site' | 'write', string> = { seo: 'the SEO view', site: 'Site settings', write: 'the writer' };

/** While the SEO view, Site settings or the post writer covers the canvas (#2899): nothing to inspect, in one line. */
function WorkspaceNote({ workspace }: { workspace: 'seo' | 'site' | 'write' }) {
  return (
    <div className="panel-body insp" key={`covered:${workspace}`}>
      {/* F6 lands on the line, the Inspector having nothing else to focus (lib/pane-cycle). The canvas is covered, so a
          click that focuses it takes nothing from a selection on the page. */}
      <p className="insp-note muted insp-workspace-note" tabIndex={-1}>
        Nothing to inspect in {COVERING[workspace]}.
      </p>
    </div>
  );
}

/**
 * The Inspector while a post is previewed in the site (#578): the post previewed, or where a visitor went on to from it.
 * The page under the preview, its sections and its settings stay out of reach until it shows again, so nothing changed
 * here lands on it. The post's own details are edited in the writer.
 */
function PostOverview({ state }: { state: ProjectState }) {
  const post = useStore((s) => s.post);
  const at = useStore((s) => s.postPreviewAt);
  const listed = useStore((s) => s.contentCollection);
  const shown = postShown(state, 'preview', post, at, listed);
  const opened = postAt(state, post);
  // The entry the writer has open, by its own collection's noun: a visitor's link may go on to another's.
  const openedCollection = post ? state.collections[post.collectionId] : undefined;
  const openedTitle = opened ? `“${opened.title || 'Untitled'}”` : `the ${openedCollection ? entryNounLower(openedCollection) : 'entry'}`;
  // The writer shows again even when the sidebar was hidden or showed another panel during the preview.
  const back = (
    <button className="btn btn-sm" onClick={() => setState({ postView: 'write', leftTab: 'posts' })}>
      <ArrowLeft aria-hidden="true" /> Back to writing
    </button>
  );
  const key = `post:preview:${post?.collectionId ?? ''}:${post?.entryId ?? ''}`;
  if (shown.kind === 'post') {
    // The entry previewed, or, gone since (deleted elsewhere), the collection it was in: never another collection listed.
    const collection = shown.ref ? state.collections[shown.ref.collectionId] : undefined;
    if (!shown.ref || !collection)
      return (
        <div className="panel-body insp" key={key}>
          <Header title={openedCollection?.settings.name ?? 'Preview'} kind="Preview" icon={<Eye />} actions={back} />
          <p className="insp-note muted insp-workspace-note">Nothing to inspect.</p>
        </div>
      );
    const other = !!post && (shown.ref.entryId !== post.entryId || shown.ref.collectionId !== post.collectionId);
    return (
      <div className="panel-body insp" key={key}>
        <Header title={shown.title} kind={`${shown.draft ? 'Draft' : 'Published'} ${entryNounLower(collection)} · preview`} icon={isArticleCollection(collection) ? <Newspaper /> : <FileText />} actions={back} />
        <div className="insp-empty">
          {isArticleCollection(collection) ? <Newspaper aria-hidden="true" /> : <FileText aria-hidden="true" />}
          <p>{other ? `A visitor’s link went on from ${openedTitle}. Back to writing returns to it.` : `${previewShowingNote(collection, !!shown.draft)}${isReadOnlyCollection(collection) ? '' : ' Back to writing to change it.'}`}</p>
        </div>
      </div>
    );
  }
  const page = shown.kind === 'page' && Object.hasOwn(state.pages, shown.pageId) ? state.pages[shown.pageId] : undefined;
  const home = !!page && page.id === state.site.homePageId;
  return (
    <div className="panel-body insp" key={key}>
      <Header title={page ? page.title : shown.kind === 'address' ? shown.path : ''} kind={page ? (home ? 'Home page · preview' : 'Page · preview') : 'Preview'} icon={home ? <House /> : page ? <FileText /> : <Eye />} actions={back} />
      <div className="insp-empty">
        <Eye aria-hidden="true" />
        <p>A visitor’s link went on from {openedTitle}. Back to writing returns to it; pages are changed once the preview ends.</p>
      </div>
    </div>
  );
}

/** A collection's layout with nothing selected: whose layout it is, what it changes, the entry it is shown on, and Done. */
function LayoutOverview({ state, collectionId, entryId, archive }: { state: ProjectState; collectionId: string; entryId: string | null; archive?: boolean }) {
  const c = state.collections[collectionId];
  const samples = archive ? [] : sampleEntries(state, collectionId);
  if (archive)
    return (
      <>
        <Header
          title={`${c.settings.name} index layout`}
          kind="Collection index layout"
          tone="shared"
          icon={<FileText />}
          actions={
            <button className="btn btn-sm" onClick={() => setState({ templateMode: null, selection: null })}>
              Done
            </button>
          }
        >
          <OwnerScope owner={{ kind: 'archive', id: collectionId }} state={state} />
        </Header>
        <div className="insp-empty">
          <MousePointerClick aria-hidden="true" />
          <p>The {c.settings.name} index and its category and tag pages are shown with this layout, below their heading and above their page links. Its list repeats once for each entry a page lists. Click part of it on the page, or in Layers, to change it.</p>
        </div>
      </>
    );
  return (
    <>
      <Header
        title={`${c.settings.name} layout`}
        kind="Collection layout"
        tone="shared"
        icon={<FileText />}
        actions={
          <button className="btn btn-sm" onClick={() => setState({ templateMode: null, selection: null })}>
            Done
          </button>
        }
      >
        <OwnerScope owner={{ kind: 'template', id: collectionId }} state={state} />
      </Header>
      <div className="insp-empty">
        <MousePointerClick aria-hidden="true" />
        <p>Every entry of {c.settings.name} is shown with this layout, each with its own title, text, pictures and details. Click part of it on the page, or in Layers, to change it for all of them.</p>
      </div>
      {samples.length > 0 && (
        <Section title="Preview" id="layout-preview" level={LEVEL}>
          <Field label="Shown on" hint="The layout with this entry’s words and pictures. Switch to see it with another." controlId="layout-sample">
            <select id="layout-sample" className="select" value={entryId ?? ''} onChange={(e) => setState({ templateMode: { collectionId, entryId: e.target.value } })}>
              {samples.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.title || e.slug}
                  {e.draft !== false ? ' (draft)' : ''}
                </option>
              ))}
            </select>
          </Field>
        </Section>
      )}
    </>
  );
}

/**
 * Content's fields, in the order given, as groupFields takes them. A heading level moved after the content
 * (`levelsLast`, placementOrder) leaves the group it was declared in, rather than drawing a second group of that name around itself. A leading group named
 * "Text" holds the section's own opening words: under Content they are the section's first fields, as they are in a
 * section that declares no groups, not a second heading that adds nothing.
 */
function contentEntries(properties: Record<string, PropSchema>, keys: string[], levelsLast = false) {
  const lead = keys.length ? properties[keys[0]].group : undefined;
  let leading = lead?.trim().toLowerCase() === 'text';
  return keys.map((key) => {
    const schema = properties[key];
    const inLead = leading && schema.group === lead;
    if (!inLead) leading = false;
    return { key, schema: (inLead || (levelsLast && isHeadingLevel(schema))) && schema.group ? { ...schema, group: undefined } : schema, data: null };
  });
}
