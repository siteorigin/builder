import { selectedVariants, selectedVariantStyles, designStyles, designLayers } from '@shared/variants';
import { type ReactNode, useMemo, useState, useEffect } from 'react';
import {
  Pencil,
  ArrowRightLeft,
  Split,
  Sparkles,
  Copy,
  Component,
  Unlink,
  Code,
  FileCode2,
  BookmarkPlus,
  Download,
  Trash2,
  PanelBottom,
  PanelTop,
  ArrowDown,
  ClipboardCopy
} from 'lucide-react';
import type {
  ComponentDefinition,
  ImageValue,
  ListItem,
  ProjectState,
  OwnerRef,
  InstanceNode,
  ElementRef,
  StyleValue,
  StyleState
} from '@shared/types';
import { isBinding, refKey, styleScopeKey } from '@shared/types';
import { placementHiddenProps } from '@engine/unused-props';
import { placementRuleFields } from '@shared/prop-rules';
import { footerLogoNote, logoUndescribed } from '@shared/header-logo';
import { isVideoContract, videoFieldNotes, checkVideoValue } from '@shared/video';
import { isMapContract, mapFieldNotes, MAP_PLACE_PROPS, pastedMapProps, showsWithGoogle, type MapPlaceProp } from '@shared/map';
import { isEmbedContract, embedBookingDefaults, embedBookingOps, embedFieldNotes, calendlyLink, calcomLink } from '@shared/embed';
import { CalendlyOptions } from './calendly-options';
import { CalcomOptions } from './calcom-options';
import { listsEntries, entryQuery } from '@shared/entry-feed';
import { SHOW_OWN_STYLE_EVENT, showItemStyle } from '../../lib/open-destination';
import { sizesTagText } from '../../lib/layer-rows';
import { SCREEN_SIZES } from '@shared/responsive-scopes';
import { scopeForWidth, placementStyleControls, partStacksInCode } from '@shared/styles';
import { codePartImage, codePartImageProps, footerSocialUnlinked, shippedCode, type UnlinkedButton } from '@generator/checks';
import { photoVariants } from '@generator/photo-tone';
import { itemStylesOf, repeatedPartList } from '@shared/item-styles';
import { catalogueComponent } from '@catalogue/index';
import {
  formFieldsAsSent,
  formKeyNote,
  formLimitNote,
  hintsEveryField,
  type FormServiceSetup,
  formServiceSetup,
  newsletterPasted,
  namesFormFields,
  TURNSTILE_PROP,
  siteKeyTooLong,
  offersFormChoices,
  formFieldSettingsHidden,
  formFieldSummary,
  isFormDefinition
} from '@shared/form-contract';
import { takesChoiceSources, CHOICE_SOURCE_TYPES, choiceSourceOf } from '@shared/form-choice-sources';
import { FormChoiceSource } from '../FormChoiceSource';
import {
  instancesOf,
  codeTakesOverrides,
  codeImportantProps,
  entranceCapable,
  shellMenus,
  itemLinkPairs,
  anchorCapable
} from '@engine/tree';
import { itemActionHiddenFields } from '@engine/item-actions';
import { importedNote } from '../../lib/component-overview';
import { themeOriginLabel } from '../../lib/theme-source';
import { refTo, fieldLabel, styleLabel, subjectWords, forLabel, editLabel } from '../../lib/edit-label';
import { getState, commitOps, toast, undoAction, useStore, setState, type PendingEdit, applyWith, applyOps } from '../../store';
import { Tooltip } from '../../components/Tooltip';
import { FormServiceText } from '../../components/LinkedText';
import { detailNote, rowDetailPlace } from './detail-note';
import { openSection, FieldHome, Field, InfoTip, DraftInput } from '../../components/ui';
import { VariantField } from './variant-field';
import { FooterNewsletterSection } from './footer-newsletter';
import { contentMode } from '../../lib/content-mode';
import { usePanelHidden } from '../../lib/hideable';
import { contentModeOn } from '@shared/content-mode';
import { gridAreasAround, gridAround, isGridChild, isOrderedChild } from '../../lib/grid-child';
import { countsLinks } from '@shared/link-count';
import {
  type ListItemHidden,
  type ListItemNote,
  type ListItemNotes,
  type ListFill,
  groupFields,
  CountsLinks,
  FieldGroups,
  FEED_QUERY_PICKS,
  FeedQueryField,
  type FeedQueryPick,
  PropField,
  credentialProp
} from '../PropEditors';
import { propWords } from '../prop-editors/shared';
import { asCodeTakes } from '../../lib/richtext';
import { StyleControls } from '../StyleControls';
import { whereName } from '../StyleProvenance';
import { designLayerInfo } from './definition-parts';
import { appearSummary, EntranceField } from '../EntranceControls';
import { FormToolFields } from '../FormToolFields';
import { webMcpOn, isWebMcpForm } from '@shared/webmcp';
import { useStyleCopyItems, useGroupStyleItems } from '../StylePaste';
import { layerRef } from '../../lib/layer-set';
import { useCopyPasteItems } from '../CopyPaste';
import { copyComponent } from '../../lib/clipboard';
import { editReach, everyCount, sharedReach, placementReach, emptyContentWays, emptyContentNote } from '../../lib/component-reach';
import { slotOverviews } from '../../lib/slot-overview';
import { isRemoteShell } from '../../lib/remote-session';
import { treeFor, createComponentTarget } from '@shared/model';
import { partInInteractionGroup } from '@shared/interaction-groups';
import { canDuplicate } from '../../lib/duplicate-component';
import { REBUILD_LABEL, openRebuild, rebuildSaid } from '../../lib/theme-rebuild';
import { openSwitch, switchVersions } from '../../lib/switch-placements';
import { isThemeCode } from '../../lib/editable-copy';
import { carriesAcross, saveToLibrary, exportComponentFile } from '../../lib/saved-components';
import {
  liveGroup,
  planLayers,
  groupCount,
  asPlanned,
  detachable,
  detachPlacement,
  duplicateLayers,
  heldByLock,
  deleteLayers
} from '../../lib/actions';
import {
  unlinkedAt,
  unlabelledAt,
  unlabelledNote,
  hideButtonOp,
  hideAt,
  unlinkedNote,
  unlinkedField,
  SOCIAL_UNLINKED_NOTE,
  UNLABELLED_NOTE
} from '../../lib/unlinked';
import { pickImagesField } from '../../lib/gallery-picks';
import { hiddenItemParts, hiddenItemScope } from '../../lib/list-visibility';
import { itemFocusScope, itemHasOwnFocus, listPictureParts } from '../../lib/list-pictures';
import { footerCopyPlan } from '../../lib/page-navigation';
import { followsPageOrder } from '@engine/header-order';
import { inheritsDefault } from '@engine/install';
import { contentModeRefusal } from '@pipeline/content-mode';
import { detailPlaces } from '@engine/business-details';
import { FOLLOWING_MOVE_NOTE } from '../../lib/header-menu-order';
import { menuLinkSummary } from '../../lib/menu-links';
import { HeaderMenuOrderSelect } from '../../components/HeaderMenuOrder';
import { appliesLanded } from '../../lib/pending';
import { PlacedSlotsSection } from '../PlacedSlotsSection';
import { EntryFieldsSection, EntryBoundNote } from '../EntryFields';
import { FormEndpointPicks } from '../FormEndpointPicks';
import { ListSourceSwitch } from '../CollectionListControls';
import { loopMembers } from '@engine/collection-sources';
import { formServiceHostWarning } from '@pipeline/website-forms';
import { placementOrder, isHeadingLevel, motionLast } from '../../lib/component-contract';
import { HeadingTextNote, LevelReach, LevelReachField, headingTextProp, secondTitleAhead, useLevelGroup } from './heading-level';
import { groupAdvice } from '@shared/outline';
import {
  CodeImportantNote,
  codeDefault,
  contentEntries,
  Header,
  LEVEL,
  Problem,
  Problems,
  PropDefaultState,
  redirectHint,
  Section,
  sectionHidden,
  siteNameHint,
  type Tokens
} from './chrome';
import { partChangeCounts } from './part-changes';
import {
  changes,
  codePartPicture,
  focusImage,
  inGroupAt,
  placementNoun,
  presetsAt,
  pointStyle,
  previewStyle,
  renderedCode,
  resetWords,
  savedWithPreview,
  shownDesign,
  shownImage,
  shownLayers,
  styleAt,
  styleKey,
  styleResets,
  useDevUrl,
  type StyleSaveOptions
} from './styling';
import { itemTitle, revealContentField, revealListField, selectAndFocus, useFieldRefusals, useFieldReveal } from './reveal';
import { clipboardActions, groupedItems, lockMenu, SelectionActions, useVisibilityMenu, wrapMenu } from './selection-actions';
import { offeredDesignAxes } from './design-axes';
import { ColumnLayout, GroupScope, OwnerScope, PartsButton } from './scopes';
import { EntryNoteSection } from './element-controls';
import { offeredVariables } from '@shared/part-variables';
import { applyListOp, applyTableEdit, nodeAlive, propAlive, readProp, rowAlive } from './edits';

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
      <FormServiceText text={service.setup} links={service.links} />
      {service.files && <span className="field-hint-note">{service.files}</span>}
      {service.projectEndpoints && pick && !isBinding(value) && <FormEndpointPicks value={value} onPick={pick} />}
    </>
  );
}

/**
 * Under a Signup form's newsletter provider settings (#5775): what is wrong with each one's text, beside it, and at the
 * first the provider's setup words, with their links, and how its form sends. Undefined for a setting with nothing to
 * say, which keeps its own description.
 */
function newsletterHint(service: FormServiceSetup, key: string): ReactNode {
  const newsletter = service.newsletter;
  if (!newsletter?.props.includes(key)) return undefined;
  const error = newsletter.errors[key];
  const first = key === newsletter.props[0];
  if (!error && !first) return undefined;
  return (
    <>
      {error && <span className="field-warning">{error}</span>}
      {first && <FormServiceText text={service.setup} links={service.links} />}
      {first && newsletter.note && <span className="field-hint-note">{newsletter.note}</span>}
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

/** The Style rows that frame a picture in its box, in the order they show: a picture's card goes to the first (#4219). */
const FRAMING_ROWS = ['aspectRatio', 'objectFit', 'objectPosition'];
/** A form question's settings about how its answer is delivered, after what the visitor sees (#5851). */
const FORM_DELIVERY_FIELDS = ['name'];

const COPY_HEADER_MENU = 'Copy header menu to footer links';

/** A footer social link's Profile opens as a web address, ready to type in, while it goes nowhere (#4049). */
const SOCIAL_LINK_STARTS = { link: 'url' } as const;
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

export function InstanceInspector({
  state,
  owner,
  node,
  tokens,
  selection
}: {
  state: ProjectState;
  owner: OwnerRef;
  node: InstanceNode;
  tokens: Tokens;
  selection: ElementRef;
}) {
  // A Heading level that also sets its cards' titles one level below (#6256): what it sets is said under it.
  const levelGroup = useLevelGroup(state, owner, node.id);
  // Its own heading's words at Heading 1 on a page with its main heading already (#6256): empty, what to choose once
  // they are given; given, the second Heading 1 they make. Null where neither applies, or the field isn't known.
  const headingNote = (key: string): { live: boolean } | null => {
    if (!levelGroup || key !== headingTextProp(def, levelGroup.group, levelGroup.outline)) return null;
    if (!String(node.props[key] ?? '').trim()) return secondTitleAhead(levelGroup.group, levelGroup.outline) ? { live: false } : null;
    const advice = groupAdvice(levelGroup.outline, levelGroup.group);
    return advice && advice.row.key === levelGroup.group.own && advice.row.extraTitle ? { live: true } : null;
  };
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
  // Content mode leaves the Style section out (chrome.tsx): its jump goes with it.
  const styleHidden = useStore((s) => sectionHidden('style', s.snapshot));
  // Its Style can't be changed: read-only, or hidden in Content mode. A live session's guest that may edit styles it.
  const styleLocked = useStore((s) => !!s.snapshot?.readOnly || contentMode(s.snapshot));
  const previewSize = useStore((s) => scopeForWidth(s.viewport));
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
  // An item of one of its lists held for it (one a click on the page was made in, or one of its parts was showing)
  // opens in its list, so Content opens for it even when the author had closed it (#4045).
  const selKey = refKey(selection);
  useEffect(() => {
    const r = getState().revealedItem;
    if (r && refKey(r.ref) === selKey) openSection('content', { scroll: false });
  }, [selKey]);
  // With other layers selected with it, Copy style stays this one's, and Paste style goes onto all of them (#2306).
  const styleItems = useStyleCopyItems(selection, !!plan?.several);
  const visibility = useVisibilityMenu(state, selection, !!plan?.several);
  const groupStyle = useGroupStyleItems(
    plan?.several ? plan.group.ids.map((id) => layerRef(plan.group.owner, id)) : null,
    plan?.several ? groupCount(plan.group) : '',
    (open) => asPlanned(plan, async () => open())
  );
  const clipboard = useCopyPasteItems(clipboardActions(owner, plan));
  const def = state.components[node.definitionId];
  // The part the Style section styles (see styledPart below).
  const partStyled = def?.kind === 'code' && def.parts[codePart] ? codePart : 'root';
  // Another part styled (chosen, or the one styled is gone: an Undo, the AI) is styled at rest until a state is chosen
  // for it, and the canvas lets go of the part it showed in a state.
  useEffect(() => {
    const s = getState();
    if (s.styleState && s.styleStatePart !== (partStyled === 'root' ? null : partStyled))
      setState({ styleState: null, styleStatePart: null });
  }, [partStyled]);
  // A part chosen in Style → Part is marked on the canvas apart from the selection, which stays the placement's (#4179):
  // while its Style shows (not in Content mode) and the Inspector is in view. The whole placement marks nothing.
  const panelHidden = usePanelHidden();
  const inContentMode = useStore((s) => contentMode(s.snapshot));
  const markedPart =
    !panelHidden && !inContentMode && partStyled !== 'root' && def?.kind === 'code' && codeTakesOverrides(def) ? partStyled : null;
  const selectionSeen = JSON.stringify(selection);
  useEffect(() => {
    if (!markedPart) return;
    const mine = { selection, part: markedPart };
    setState({ stylePart: mine });
    // Only its own: another Inspector (the next selection's) may have marked its part already.
    return () => {
      if (getState().stylePart === mine) setState({ stylePart: null });
    };
  }, [markedPart, selectionSeen]); // eslint-disable-line react-hooks/exhaustive-deps
  // A live session's guest copies nothing of the host's to paste elsewhere.
  const guest = useStore((s) => isRemoteShell(s));
  // Make it my own (#3478): a design of the author's own, rebuilt from a theme's code section by the AI.
  const rebuildSays = useStore((s) => rebuildSaid(s, def));
  if (!def) return null;
  const title = node.name ?? def.name;
  const shell = owner.kind === 'shell';
  const axes = offeredDesignAxes(def, node);
  const selectedAxes = selectedVariants(def, node.variants);
  // What each axis shows: a Centered hero's light tone shows as its Dark one over a darkened picture (#4089).
  const shownAxes = selectedVariants(def, photoVariants(state, def, node));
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
  const insertCopies = themeCode && catalogueComponent(state, def.componentId)?.id === def.id;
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
  const componentActions =
    copyable || def.kind === 'managed' || canMakeUnique || canDuplicate(def, dev) || dev || detachable(state, selection);
  // An entrance lands on the design's root element, or where code places data-appear={so_appear}.
  const entrance = entranceCapable(state, def);
  const origin = def.owner === 'project' ? (def.kind === 'code' ? 'Code component' : 'Your component') : themeOriginLabel(state, def);
  // Inside a column, container or slot, or made to go inside layouts, a placement is a component, not a section (#661).
  const noun = placementNoun(state, selection);
  const here = refTo(owner, node.id);
  const set = (prop: string, value: unknown, edit?: PendingEdit) =>
    applyWith(
      edit,
      [{ type: 'instance.setProp', owner, nodeId: node.id, prop, value }],
      fieldLabel(state, def.properties[prop]?.label ?? prop, here),
      `${node.id}:${prop}`
    );
  const onStyle =
    (partId: string) =>
    (property: string, value: StyleValue | null, expectedRevision?: number, inState?: StyleState, opts?: StyleSaveOptions) =>
      commitOps(
        [{ type: 'node.setStyle', owner, nodeId: node.id, partId, ...styleAt(scope, inState), property, value }],
        styleLabel(state, property, here, partId === 'root' ? undefined : (def.parts[partId]?.label ?? partId), value, inState),
        styleKey(property, `${node.id}:${partId}:${styleScopeKey(scope, inState)}:${property}`, value, opts),
        expectedRevision
      );
  const onStyles = (partId: string) => (changes: Array<{ property: string; value: StyleValue }>, doing: string) =>
    commitOps(
      changes.map((change) => ({ type: 'node.setStyle' as const, owner, nodeId: node.id, partId, scope, ...change })),
      forLabel(state, doing, here, partId === 'root' ? undefined : (def.parts[partId]?.label ?? partId))
    );
  // A style shows on the canvas the moment it is chosen, before its save (lib/style-preview).
  const onShownStyle = (partId: string) => savedWithPreview({ owner, nodeId: node.id, partId }, scope, onStyle(partId));
  const previewPartStyle = (partId: string) => previewStyle({ owner, nodeId: node.id, partId }, scope);
  const pointPartStyle = (partId: string) => pointStyle({ owner, nodeId: node.id, partId }, scope);
  // A component whose whole design is one image (made from a cropped page image) chooses its focus here.
  const rootNodeId = rootPart?.nodeId ?? def.tree?.rootIds[0];
  const rootNode = rootNodeId ? def.tree?.nodes[rootNodeId] : undefined;
  // The design's rules on that node as stored, weakest first: what the Style section's provenance traces (#4605).
  const rootLayers = rootNodeId && def.tree ? shownLayers(def, rootNodeId, designLayers(def, rootNodeId, node.variants)) : [];
  const rootImage =
    rootNode?.kind === 'image' && rootNodeId
      ? focusImage(
          state,
          devUrl,
          shownImage(state, { owner, instancePath: [node.id], nodeId: rootNodeId }, rootNode.image),
          [selectedVariantStyles(def, node.variants, rootNodeId), [rootNode.styles]],
          'This picture can’t be shown here.'
        )
      : undefined;
  // A code part chosen in Style shows the picture it frames, as the part's own Style does (#4219). The canvas measures
  // the part's box for its crop, since the one it outlines is the whole placement's; a part repeated in a list shows
  // one item's picture, which can't be told until one is selected.
  const styledRef =
    def.kind === 'code' && styledPart !== 'root'
      ? { owner, instancePath: [node.id], nodeId: def.parts[styledPart].nodeId, partId: styledPart }
      : null;
  const styledList = styledRef ? repeatedPartList(def, styledPart) : undefined;
  const styledItems = styledList && !Object.hasOwn(node.listSources ?? {}, styledList) ? def.properties[styledList] : undefined;
  const styledPicture =
    styledRef &&
    codePartPicture(
      state,
      devUrl,
      def,
      styledRef,
      [],
      styledItems?.type === 'list'
        ? `Select one ${styledItems.itemLabel.toLowerCase()} on the page to see its picture here.`
        : 'This picture can’t be shown here.'
    );
  const styledImage = styledPicture && !styledList ? { ...styledPicture, box: styledRef! } : (styledPicture ?? undefined);
  // Per part, so the heading and the Part menu show changes on every part, not only the one being edited.
  const partChanges = partChangeCounts(['root', ...Object.keys(def.parts).filter((p) => p !== 'root')], node.overrides);
  const overrides = Object.values(partChanges).reduce((a, b) => a + b, 0);
  // A managed placement's Style section edits the root alone, so its heading counts the root alone.
  const rootOverrides = partChanges.root ?? 0;
  const selectPart = (p: string) => selectAndFocus({ owner, instancePath: [node.id], nodeId: def.parts[p].nodeId, partId: p });
  const editEverywhere = () => setState({ modal: { kind: 'edit-definition', ref: selection } });
  const makeUnique = () => setState({ modal: { kind: 'make-unique', owner, nodeId: node.id, definitionId: def.id } });
  // A copy of the component alone: this placement stays on the original. Named apart from the layer's own Duplicate.
  const duplicateComponent = () =>
    setState({ modal: { kind: 'duplicate-component', definitionId: def.id, workspaceKey: getState().snapshot?.workspaceKey } });
  // A section (or a card inside one) can show another design where it is, keeping its content (#374). The shared
  // header and footer keep theirs, and a placement inside a design is changed in that design.
  const swappable =
    !shell && !readOnly && !selection.instancePath.length && !selection.partId && (owner.kind === 'page' || owner.kind === 'template');
  const top = swappable && !!treeFor(state, owner)?.rootIds.includes(node.id);
  const swapDesign = () => setState({ modal: { kind: 'swap-component', owner, nodeId: node.id, definitionId: def.id } });
  // A theme component with a design of the author's own made from it (#3479) switches to it here first, and anywhere
  // else they choose; Make it my own asked from here remembers this placement for that switch.
  const placedHere =
    !shell &&
    !selection.instancePath.length &&
    !selection.partId &&
    (owner.kind === 'page' || owner.kind === 'template' || owner.kind === 'archive');
  const startedHere = placedHere ? { owner, nodeId: node.id } : undefined;
  // Not where Content mode protects the site's design, which a switch changes, nor for a live session's guest, whose
  // grant may not reach every placement and who can't undo the host's history.
  const ownVersions = placedHere && !readOnly && !guest && !contentModeOn(state) ? switchVersions(state, def) : [];
  // A section holding content of its own (not a copy of its design, which Make unique makes) becomes a component
  // with that content. Not while other layers are selected with it: the menu's other commands act on them all.
  const create = plan?.several ? null : createComponentTarget({ state, readOnly, workspaceKey }, selection);
  const viewSource = () => setState({ modal: { kind: 'source', definitionId: def.id } });
  // Code of the project's own, changeable from here, has Edit code in the header (#4120), not in the Component section.
  const headerCode = dev && def.kind === 'code' && def.owner === 'project' && !designLocked && !plan?.several;
  // The copy's structure is now edited in source, so offer to open it straight away.
  const convertToCode = async () => {
    const r = await applyOps([{ type: 'component.convertToCode', owner, nodeId: node.id }], 'Convert to code');
    const id = r?.[0]?.definitionId as string | undefined;
    if (id)
      toast('Converted to a code component. Its properties stay editable here.', 'info', {
        label: 'Open code',
        run: () => setState({ modal: { kind: 'source', definitionId: id } })
      });
  };
  // Parts are reached from the Parts menu on the scope line, so this menu keeps to commands.
  const items = groupedItems(
    plan,
    title,
    [
      ...(def.kind === 'managed' ? [{ label: 'Edit everywhere…', icon: <Pencil />, onSelect: editEverywhere }] : []),
      ...(switchAll > 1
        ? [{ label: `Switch ${everyCount(switchAll)} to a copy…`, icon: <Pencil />, hint: needsDev, onSelect: editEverywhere }]
        : []),
      ...(swappable
        ? [
            {
              label: top && noun === 'section' ? 'Change section design…' : 'Change design…',
              icon: <ArrowRightLeft />,
              hint: 'Keeps what fits',
              onSelect: swapDesign
            }
          ]
        : []),
      ...(canMakeUnique ? [{ label: 'Make unique…', icon: <Split />, hint: needsDev, onSelect: makeUnique }] : []),
      ...(canDuplicate(def, dev) && !insertCopies
        ? [{ label: 'Duplicate component…', icon: <Copy />, hint: 'This one keeps the original', onSelect: duplicateComponent }]
        : []),
      ...(ownVersions.length
        ? [
            {
              label: 'Switch to your version…',
              icon: <ArrowRightLeft />,
              hint: ownVersions.length === 1 ? ownVersions[0].name : `${ownVersions.length} of yours`,
              onSelect: () => openSwitch(def.id, ownVersions[0].id, startedHere)
            }
          ]
        : []),
      // Shown when it can't be used too, with why, so the author learns it exists and what stops it.
      ...(rebuildSays !== null && !shell
        ? [
            {
              label: 'Make it my own…',
              icon: <Sparkles />,
              ...(rebuildSays ? { disabled: true, description: rebuildSays, ariaLabel: REBUILD_LABEL } : { hint: 'With the AI' }),
              onSelect: () => openRebuild(def, '', startedHere)
            }
          ]
        : []),
      ...(create
        ? [
            {
              label: 'Create component…',
              icon: <Component />,
              hint: 'With its content',
              onSelect: () => setState({ modal: { kind: 'create-component', ref: create } })
            }
          ]
        : []),
      ...(detachable(state, selection)
        ? [{ label: 'Detach component', icon: <Unlink />, hint: 'Into elements', onSelect: () => void detachPlacement(selection) }]
        : []),
      ...(dev && def.kind === 'managed' ? [{ label: 'Convert to code', icon: <Code />, onSelect: () => void convertToCode() }] : []),
      ...(dev
        ? [
            {
              label: def.kind === 'code' && def.owner === 'project' ? 'Edit code' : 'View source',
              icon: <FileCode2 />,
              onSelect: viewSource
            }
          ]
        : []),
      // Kept for every project, or sent as a file (#372).
      ...(carriesAcross(def) && (dev || def.kind !== 'code')
        ? [
            {
              label: 'Save to personal library',
              icon: <BookmarkPlus />,
              hint: 'For every project',
              onSelect: () => void saveToLibrary(def)
            },
            { label: 'Export component…', icon: <Download />, hint: 'As a file', onSelect: () => void exportComponentFile(def) }
          ]
        : []),
      { separator: true },
      ...styleItems,
      ...visibility,
      ...lockMenu(state, selection)
    ],
    shell
      ? groupStyle
      : [
          ...(groupStyle.length ? [...groupStyle, { separator: true }] : []),
          ...wrapMenu(plan),
          ...clipboard,
          // With layers selected together in Layers, these act on all of them, as their shortcuts do, and say so.
          {
            label: plan?.several ? `Duplicate ${groupCount(plan.group)}` : 'Duplicate',
            icon: <Copy />,
            shortcut: '⌘D',
            onSelect: () => void asPlanned(plan, duplicateLayers)()
          },
          // A group a lock holds (#2404) is not deleted together, so that is not offered.
          ...(plan?.several && heldByLock(state, null, plan.group)
            ? []
            : [
                {
                  label: plan?.several ? `Delete ${groupCount(plan.group)}` : 'Delete',
                  icon: <Trash2 />,
                  shortcut: '⌫',
                  danger: true,
                  onSelect: asPlanned(plan, deleteLayers)
                }
              ])
        ]
  );
  // A contact form shows only the setting its service needs.
  const service = formServiceSetup(def, node.props, state.site);
  // Netlify Forms chosen for a site that publishes elsewhere: said under the menu, as the publish checks say it.
  const hostWarning = formServiceHostWarning({ def, props: node.props }, host, state.site);
  // Settings that change nothing as the others stand are left out, keeping their values for a switch back: a contact
  // form's unused services, a header's logo size without a logo, an embed's height with an aspect ratio, a video's
  // playback unless it is a file, what the Posts section's layout does not use (#2176).
  const hidden = placementHiddenProps(state, def, node.props, node.variants, node.listSources);
  // What the component's property rules decide for this placement (#4531): the default each field shows while it has
  // no value of its own, the rule that chose it, and the fields they require now.
  const ruled = placementRuleFields(def, node);
  // A heading level changes the page outline, not the look: it comes after the content rather than between a
  // heading and the words under it. A motion setting (a heading's entrance) comes after both, in a Motion group.
  const fields = groupFields(
    contentEntries(
      def.properties,
      motionLast(
        def.properties,
        placementOrder(def).filter((key) => !hidden.includes(key))
      ),
      true
    )
  );
  // Buttons with no link are left out of the site: flag each at the field that sets its link. Hide is offered there
  // only when that field and the label belong to the same one button (not a link or label every item shares).
  const unlinked = unlinkedAt(state, owner, node.id);
  // A button whose link is set and whose label is empty is left out too: said under that label.
  const unlabelled = unlabelledAt(state, owner, node.id);
  // The footer's social links that go nowhere, which it leaves out: each says so at its Profile (#4049).
  const footer = shippedCode(state, def) === 'shell.footer';
  const socialUnlinked = new Set(
    footer && !isBinding(node.props.social)
      ? footerSocialUnlinked(state, def, {
          social: Object.hasOwn(node.props, 'social') ? node.props.social : def.properties.social?.default
        }).map((x) => x.itemId)
      : []
  );
  const hideAction = (b: UnlinkedButton | undefined) =>
    b?.hide
      ? {
          label: 'Hide button',
          run: () =>
            void applyOps(
              [hideButtonOp(owner, node.id, b.hide!)],
              `Hide ${b.label ? `“${b.label}” ` : ''}button in ${subjectWords(state, here)}`
            )
        }
      : undefined;
  // A picture property one part shows just as the placement holds it, where that part's Style frames it (aspect ratio,
  // fit, focus): its card goes there in one step, to this placement's Style on that part at rest, where those rows show
  // (#4219). Not where Style is hidden or can't be changed, nor for a card with no picture in it. A list's rows go to
  // their own picture's focus instead (pictureNotes, #4094).
  const framingAction = (prop: string, value: unknown) => {
    if (!codeStyled || styleLocked || !(def.owner === 'theme' || def.provenance?.pack) || !(value as ImageValue | null)?.assetId)
      return undefined;
    const framing = Object.keys(def.parts).flatMap((p) => {
      const pic = codePartImage(def, p);
      const rows = FRAMING_ROWS.filter((r) => placementStyleControls(def, p, codeStyled)?.includes(r));
      return pic &&
        '$prop' in pic &&
        pic.$prop === prop &&
        pic.field === undefined &&
        rows.length &&
        codePartImageProps(def, p).includes(prop)
        ? [{ part: p, row: rows[0] }]
        : [];
    });
    if (framing.length !== 1) return undefined;
    const { part, row } = framing[0];
    return {
      label: 'Adjust framing',
      run: () => {
        setCodePart(part);
        // A state chosen for this same part stays chosen otherwise (another part's goes as Part changes), and hides them.
        setState({ styleState: null, styleStatePart: null });
        openSection('style', {
          focus: `.style-row[data-prop="${row}"] .style-control :is(select, input, textarea, button:not(:disabled))`
        });
      }
    };
  };
  const formNotes = (key: string) => (key === 'fields' && namesFormFields(def) ? formKeyNotes(def, node.props.fields) : undefined);
  // Where this placement shows the site's business details, or their samples, which Site details changes (#1368).
  const detailShown = detailPlaces(state, { owner, node });
  const detailHint = (key: string) => {
    const place = detailShown.find((d) => d.prop === key && d.itemId === undefined && d.field === undefined);
    return place ? detailNote(state.site, place) : undefined;
  };
  // What a row's content says, one note per row: a form field's key, a button link that goes nowhere, a business detail.
  const contentNotes = (key: string) => {
    const form = formNotes(key);
    const details = detailShown.filter((d) => d.prop === key && d.itemId !== undefined && d.field !== undefined);
    const linked = unlinked.some((b) => b.link?.prop === key && b.link.itemId);
    const social = key === 'social' && socialUnlinked.size > 0;
    if (!linked && !details.length && !social) return form;
    return (item: ListItem, i: number): ListItemNote | undefined => {
      if (social && socialUnlinked.has(item.id)) return { field: 'link', error: SOCIAL_UNLINKED_NOTE };
      const b = linked ? unlinked.find((x) => x.link?.prop === key && x.link.itemId === item.id) : undefined;
      const own = hideAt(b, item.id);
      const note =
        form?.(item, i) ??
        (b?.link?.field ? { field: b.link.field, error: unlinkedNote({ hide: own?.hide }), action: hideAction(own) } : undefined);
      if (note) return note;
      const place = rowDetailPlace(details.filter((d) => d.itemId === item.id));
      return place?.field ? { field: place.field, hint: detailNote(state.site, place) } : undefined;
    };
  };
  // A list whose rows each show a picture one part crops (a Gallery's images, a Team's portraits): a row's picture goes
  // in one step to its own Image focus, in that part's Style for this item alone, and a row whose picture has a focus
  // point of its own says so, open or closed (#4094). Not for a list a collection fills, nor in a component's design,
  // where no one item takes styles of its own, nor for a row with no ID to style it by; only for a row showing a
  // picture; and the way there not where Style is hidden or can't be changed. It opens at the size the preview
  // shows when Style is on All sizes and the picture keeps its own point there (itemFocusScope).
  const pictureNotes = (key: string) => {
    const schema = Object.hasOwn(def.properties, key) ? def.properties[key] : undefined;
    if (!codeStyled || owner.kind === 'component' || schema?.type !== 'list' || schema.feed !== undefined) return undefined;
    if (isBinding(node.props[key]) || Object.hasOwn(node.listSources ?? {}, key)) return undefined;
    const parts = listPictureParts(def, key, codeStyled);
    if (!parts.size) return undefined;
    return (item: ListItem): ListItemNotes => {
      const fields: ListItemNote[] = [];
      let own = false;
      if (typeof item.id !== 'string' || !item.id) return { fields };
      for (const [field, partId] of parts) {
        const ref = { owner, instancePath: [node.id], nodeId: def.parts[partId].nodeId, partId, itemPath: [item.id] as [string] };
        const shown = shownImage(state, ref, { $item: field }) as ImageValue | null | undefined;
        const asset = shown?.assetId && Object.hasOwn(state.assets.assets, shown.assetId) ? state.assets.assets[shown.assetId] : undefined;
        if (asset?.kind !== 'image') continue;
        const has = itemHasOwnFocus(def, node, partId, item.id);
        own ||= has;
        const go = () => {
          const now = getState();
          showItemStyle(ref, 'objectPosition', itemFocusScope(def, node, partId, item.id, now.styleScope, scopeForWidth(now.viewport)));
        };
        fields.push({
          field,
          hint: has ? 'This picture has its own focus point.' : undefined,
          action: styleLocked ? undefined : { label: 'Set image focus', run: go }
        });
      }
      return { fields, meta: own ? 'Own focus point' : undefined };
    };
  };
  // A row with a part its own styles hide says so and at which sizes, whatever the preview shows, and leads to that
  // part's Visibility for this item alone (#6434). Not for a list whose items take no styles of their own, as above.
  const hiddenNotes = (key: string) => {
    const schema = Object.hasOwn(def.properties, key) ? def.properties[key] : undefined;
    if ((def.kind === 'code' && !codeStyled) || owner.kind === 'component' || !node.itemOverrides) return undefined;
    if (schema?.type !== 'list' || schema.feed !== undefined) return undefined;
    if (isBinding(node.props[key]) || Object.hasOwn(node.listSources ?? {}, key)) return undefined;
    return (item: ListItem): ListItemHidden[] => {
      if (typeof item.id !== 'string' || !item.id) return [];
      const parts = hiddenItemParts(state, def, node, key, item.id);
      return parts.map(({ partId, sizes, text }) => {
        const part = def.parts[partId];
        const ref = { owner, instancePath: [node.id], nodeId: part.nodeId, partId, itemPath: [item.id] as [string] };
        const own = itemStylesOf(def, node, partId, item.id);
        const go = () => showItemStyle(ref, 'hidden', hiddenItemScope(own, sizes, scopeForWidth(getState().viewport)));
        return {
          partId,
          text,
          tag: sizes.length < SCREEN_SIZES.length ? sizesTagText(sizes) : '',
          here: sizes.includes(previewSize),
          action:
            styleLocked || placementStyleControls(def, partId, codeStyled) === null
              ? undefined
              : { label: parts.length > 1 ? `Edit visibility of ${part.label.toLowerCase()}` : 'Edit visibility', run: go }
        };
      });
    };
  };
  // A form's questions say what each one is while closed, so the list reads as the questionnaire (#5851).
  const formQuestions = (key: string) => key === 'fields' && offersFormChoices(def);
  const choicesFrom = (item: ListItem) => {
    const id = choiceSourceOf(node, item.id)?.query?.collectionId;
    return id ? (state.collections?.[id]?.settings.name ?? 'a collection') : undefined;
  };
  const notes = (key: string) => {
    const content = contentNotes(key);
    const pictures = pictureNotes(key);
    const hiddenParts = hiddenNotes(key);
    const summaries = formQuestions(key);
    // The header menu's links say where they go when their label doesn't (#5926).
    const menuLinks = key === 'links' && !!headerMenuId && headerMenuId === node.id;
    const waiting = unlabelled.filter((b) => b.label.prop === key && b.label.itemId);
    if (!content && !pictures && !hiddenParts && !summaries && !menuLinks && !waiting.length) return undefined;
    // A form field's limits the form cannot read, said under the setting to fix (#4133).
    const limits = key === 'fields' && hintsEveryField(def);
    return (item: ListItem, i: number): ListItemNotes => {
      const note = content?.(item, i);
      const limit = limits ? formLimitNote(item) : undefined;
      const said = pictures?.(item);
      return {
        fields: [
          ...(note ? [note] : []),
          ...(limit ? [limit] : []),
          ...waiting.flatMap((b) => (b.label.itemId === item.id && b.label.field ? [{ field: b.label.field, hint: UNLABELLED_NOTE }] : [])),
          ...(said?.fields ?? [])
        ],
        meta: said?.meta,
        hidden: hiddenParts?.(item),
        summary: summaries ? formFieldSummary(def, item, choicesFrom(item)) : menuLinks ? menuLinkSummary(state, item) : undefined
      };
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
  const map =
    isMapContract(def.componentId) && !bound('provider', 'address', 'latitude', 'longitude') ? mapFieldNotes(node.props) : undefined;
  const embed = isEmbedContract(def.componentId) && !bound('url') ? embedFieldNotes(node.props) : undefined;
  const mediaNotes = (video ?? map ?? embed) as Record<string, FieldNote | undefined> | undefined;
  // The shared footer's menu takes the header menu's links in one step (#575).
  // Each language's own footer copies the menu of the header shown beside it (shared/shell-languages.ts).
  const footerMenuId =
    owner.kind === 'shell' && owner.id === 'footer' ? shellMenus(state, 'footer').find((m) => m.node.id === node.id)?.node.id : undefined;
  // The shared header's menu chooses its order over its links: its own, or the Pages order (#749).
  // Each language's own header has a menu too (shared/shell-languages.ts), and the order applies to every one.
  const headerMenuId =
    owner.kind === 'shell' && owner.id === 'header' ? shellMenus(state, 'header').find((m) => m.node.id === node.id)?.node.id : undefined;
  const fieldNote = (key: string) => (mediaNotes && Object.hasOwn(mediaNotes, key) ? mediaNotes[key] : undefined);
  const videoEmpty = !!video && checkVideoValue(node.props.url, state.assets.assets).status === 'empty';
  const mapEmpty = !!map && !['address', 'latitude', 'longitude'].some((k) => String(node.props[k] ?? '').trim());
  // A place pasted or typed into a map's place field (a map link, an embed snippet, “latitude, longitude”) sets the
  // fields it gives together, as one edit (#2124). A pasted link that says no place says why; null leaves the text to
  // the field.
  const mapPlaceField = (key: string) =>
    isMapContract(def.componentId) && (MAP_PLACE_PROPS as readonly string[]).includes(key) && !bound(key);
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
  // An OpenStreetMap map given only an address shows it once Google Maps draws it: offered here in one step (#4048),
  // where the placement can choose Google Maps (Content mode protects the choice, and a design may not offer it).
  const providerSchema = def.properties.provider;
  const offersGoogle = providerSchema?.type === 'enum' && providerSchema.options.some((o) => o?.value === 'google');
  const mapToGoogle = !!map && !readOnly && !inContentMode && offersGoogle && showsWithGoogle(node.props);
  // Its own step in History, never merged with a choice of Map from made just before.
  const useGoogleMaps = () =>
    applyWith(
      undefined,
      [{ type: 'instance.setProp', owner, nodeId: node.id, prop: 'provider', value: 'google' }],
      `Show ${subjectWords(state, here)} with Google Maps`
    );
  const embedEmpty = !!embed && !String(node.props.url ?? '').trim();
  // A Calendly address, widget or frame code is kept as the scheduling link it names (#5780), and Cal.com's booking link
  // or inline embed code as its booking link with the settings it gives (#5782), once the field is left.
  const storedEmbed = (value: unknown) => calendlyLink(value) ?? calcomLink(value) ?? value;
  // A booking calendar a preset recognises (#5769) is offered the height its month and times need, in place of an
  // aspect ratio that crops it, in one step, where the placement can choose it (Content mode protects the shape).
  const booking = embed && !readOnly && !inContentMode ? embedBookingDefaults(def, node.props) : null;
  // Its own step in History.
  const useBookingHeight = (b: NonNullable<typeof booking>) =>
    applyWith(undefined, embedBookingOps(owner, node.id, b), `Give ${subjectWords(state, here)} a booking calendar’s height`);
  // A renamed section still says what it is: the name is the author's, the kind line the component's.
  const what =
    node.name && node.name !== def.name ? def.name : noun === 'component' ? 'Component' : shell ? `Shared ${owner.id}` : 'Section';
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
        kind={`${what}${origin.startsWith('From ') ? ' ' : ', '}${origin.charAt(0).toLowerCase()}${origin.slice(1)}`}
        tone={shell || owner.kind === 'template' ? 'shared' : 'local'}
        icon={shell ? owner.id === 'footer' ? <PanelBottom /> : <PanelTop /> : <Component />}
        actions={
          <>
            {headerCode && (
              <Tooltip label="Edit code">
                <button className="icon-btn" aria-label="Edit code" data-edit-code onClick={viewSource}>
                  <FileCode2 />
                </button>
              </Tooltip>
            )}
            <SelectionActions
              title={title}
              selection={selection}
              items={items}
              group={plan?.several ? groupCount(plan.group) : undefined}
            />
          </>
        }
      >
        <GroupScope plan={plan} title={title} />
        <OwnerScope
          owner={owner}
          state={state}
          reach={sharedReach(state, def, owner)}
          aside={
            // With Style left out (and Edit everywhere with it), only Parts is left to show here.
            (def.kind === 'managed' || codeStyled) &&
            (!styleHidden || partIds.length > 0) && (
              <span className="insp-mini-row">
                {def.kind === 'managed' && !designLocked && sharedReach(state, def, owner) && (
                  <Tooltip state="Change this component on every page that uses it">
                    <button className="insp-mini" onClick={editEverywhere}>
                      Edit everywhere <Pencil aria-hidden="true" />
                    </button>
                  </Tooltip>
                )}
                {partIds.length > 0 && (
                  <PartsButton title={title} parts={partIds.map((p) => ({ label: def.parts[p].label, select: () => selectPart(p) }))} />
                )}
                {!styleHidden && (
                  <Tooltip state="Go to Style">
                    {/* While one size alone is styled (the preview size chose it), the jump names it, so a change made
                        there is known to reach that size only before it is made. */}
                    <button className="insp-mini" onClick={() => openSection('style')}>
                      {scope === 'base' ? 'Style' : `${whereName(scope)} styles`} <ArrowDown aria-hidden="true" />
                    </button>
                  </Tooltip>
                )}
              </span>
            )
          }
        />
      </Header>
      <Problems>
        {service?.problem && (
          <Problem
            onGo={() => goToField(service.prop)}
            go={`Go to ${(def.properties[service.prop]?.label ?? 'the setting').replace(/^Form /, '')}`}
          >
            <strong>{service.newsletter ? 'This form can’t take sign-ups yet.' : 'This form can’t send messages yet.'}</strong>{' '}
            {service.problem}
          </Problem>
        )}
        {/* A media section just inserted has a step to take, said calmly (#6771); an address that failed is a problem. */}
        {video && (video.url?.error || videoEmpty) && (
          <Problem onGo={() => goToField('url')} go={videoEmpty ? 'Add a video' : 'Go to video'} tone={videoEmpty ? 'todo' : 'danger'}>
            {videoEmpty ? (
              <>
                <strong>Add a video to finish this {noun}.</strong>
              </>
            ) : (
              <>
                <strong>Visitors see no video yet.</strong> The video isn’t one this {noun} can play.
              </>
            )}
          </Problem>
        )}
        {map && (mapError || mapEmpty) && (
          <Problem
            onGo={
              mapToGoogle
                ? () => void claim('provider', {}, useGoogleMaps)
                : () => goToField(mapError ?? (mapEmpty ? 'address' : 'latitude'))
            }
            go={mapToGoogle ? 'Use Google Maps' : mapEmpty ? 'Add the place' : 'Go to the setting'}
            tone={mapEmpty ? 'todo' : 'danger'}
          >
            {mapEmpty ? (
              <>
                <strong>Add the place to finish this {noun}.</strong>
              </>
            ) : (
              <>
                <strong>Visitors see no map yet.</strong>{' '}
                {mapToGoogle
                  ? 'OpenStreetMap needs coordinates for this address.'
                  : `Its settings don’t name a place this ${noun} can show.`}
              </>
            )}
          </Problem>
        )}
        {embed && (embed.url?.error || embedEmpty) && (
          <Problem onGo={() => goToField('url')} go={embedEmpty ? 'Add an address' : 'Go to address'} tone={embedEmpty ? 'todo' : 'danger'}>
            {embedEmpty ? (
              <>
                <strong>Add an address to finish this {noun}.</strong>
              </>
            ) : (
              <>
                <strong>Visitors see nothing embedded yet.</strong> The address isn’t one this {noun} can show.
              </>
            )}
          </Problem>
        )}
        {/* A button whose link this placement sets: one row each, straight to its link, a list item's row opened for it. */}
        {unlinked
          .filter((b) => b.link)
          .map((b, i) => {
            const at = b.link!;
            const where = at.itemId ? itemTitle(def, node.props[at.prop], at.prop, at.itemId) : '';
            return (
              <Problem
                key={`own-${i}`}
                onGo={() => (at.itemId && at.field ? revealListField(at.prop, at.itemId, at.field) : goToField(at.prop, at.field))}
                go="Choose a link"
              >
                <strong>
                  Visitors won’t see “{b.label}”{where ? ` in ${where}` : ''}.
                </strong>{' '}
                It has no link yet.
              </Problem>
            );
          })}
        {fixedUnlinked.map((b, i) => (
          <Problem key={`design-${i}`} onGo={def.kind === 'managed' ? editEverywhere : undefined} go="Edit everywhere…">
            <strong>Visitors won’t see “{b.label}”.</strong> Its link is set in the {noun}’s design: edit it everywhere and select the
            button to give it one.
          </Problem>
        ))}
      </Problems>
      {/* A placement repeated for each entry a collection loop lists: the entry this one is shown for (#3018). */}
      {selection.itemPath?.length ? <EntryNoteSection state={state} selection={selection} /> : null}
      <EntryFieldsSection state={state} owner={owner} node={node} />
      <Section title="Content" id="content" level={LEVEL} remember={fields.length > 0}>
        {/* How far Edit everywhere reaches is worked out only when the note shows: it walks every place the design is used. */}
        {fields.length === 0 &&
          (() => {
            const empty = {
              noun,
              slots: slotRows,
              managed: def.kind === 'managed',
              canMakeUnique,
              locked: designLocked,
              ...placementReach(editReach(state, def))
            };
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
                const found =
                  schema.type === 'object'
                    ? unlinked.find((b) => b.link?.prop === key && b.link.itemId === undefined)
                    : unlinkedField(unlinked, key);
                const own = hideAt(found);
                // A property showing each entry's own value is chosen in Entry content, not typed here.
                if ((owner.kind === 'template' || inCollectionLoop) && isBinding(node.props[key]))
                  return (
                    <EntryBoundNote
                      key={key}
                      state={state}
                      owner={owner}
                      node={node}
                      value={node.props[key]}
                      label={label ?? schema.label}
                    />
                  );
                // A post feed's collection, category and tag are chosen by name from the project's (see FeedQueryField).
                if (listsEntries(def) && schema.type === 'string' && (FEED_QUERY_PICKS as readonly string[]).includes(key))
                  return (
                    <FieldHome key={key} part={`prop:${key}`} alive={propAlive(owner, node.id, key)}>
                      <FeedQueryField
                        prop={key as FeedQueryPick}
                        label={label ?? schema.label}
                        value={node.props[key] ?? schema.default}
                        query={entryQuery(def.properties, node.props as Record<string, unknown>)}
                        layout={
                          owner.kind === 'template' ? { collectionId: owner.id, nodeId: node.id, properties: def.properties } : undefined
                        }
                        state={state}
                        onChange={(v) => void claim(key, {}, () => set(key, v))}
                      />
                    </FieldHome>
                  );
                const field = (
                  <PropField
                    key={key}
                    name={key}
                    secret={credentialProp(state.components, def.id, key)}
                    {...propWords(def, key, (p) => node.props[p] ?? ruled.fallback(p))}
                    schema={asCodeTakes(
                      state,
                      def,
                      key,
                      isHeadingLevel(schema) ? { ...ruled.schema(key, schema), description: HEADING_LEVEL_HINT } : ruled.schema(key, schema)
                    )}
                    label={label}
                    tooLong={key === TURNSTILE_PROP ? (text) => siteKeyTooLong(def, key, text) : undefined}
                    fieldHint={(field) => unlabelledNote(unlabelled, key, undefined, field)}
                    hint={
                      unlabelledNote(unlabelled, key) ??
                      (levelGroup && isHeadingLevel(schema) && key === levelGroup.group.prop ? (
                        <LevelReach
                          state={state}
                          group={levelGroup.group}
                          outline={levelGroup.outline}
                          addHeading={(() => {
                            const text = headingTextProp(def, levelGroup.group, levelGroup.outline);
                            return text ? () => goToField(text) : undefined;
                          })()}
                        />
                      ) : headingNote(key) ? (
                        <HeadingTextNote live={headingNote(key)!.live} toLevel={() => goToField(levelGroup!.group.prop)} />
                      ) : hostWarning && key === 'provider' ? (
                        <span className="field-warning">{hostWarning}</span>
                      ) : service && !service.newsletter && key === service.prop ? (
                        formServiceHint(
                          service,
                          node.props[key] ?? schema.default,
                          readOnly ? undefined : (route) => void claim(key, {}, () => set(key, route))
                        )
                      ) : service?.turnstile && key === TURNSTILE_PROP ? (
                        turnstileHint(service.turnstile)
                      ) : service?.redirect && key === 'redirect' ? (
                        redirectHint(schema.description, service.redirect)
                      ) : booking && key === 'url' ? (
                        <>
                          {fieldHint(fieldNote(key))}{' '}
                          <button
                            type="button"
                            className="link-btn"
                            onClick={() => void claim('size', {}, () => useBookingHeight(booking))}
                          >
                            Use a {booking.height}px height
                          </button>
                        </>
                      ) : (
                        ((service && newsletterHint(service, key)) ??
                        fieldHint(fieldNote(key)) ??
                        siteNameHint(
                          state,
                          node,
                          key,
                          () =>
                            void applyOps(
                              [{ type: 'instance.setProp', owner, nodeId: node.id, prop: key, value: state.site.name }],
                              `Use the site name in ${subjectWords(state, here)}`
                            )
                        ) ??
                        footerLogoNote(state, def, node.props, key) ??
                        detailHint(key))
                      ))
                    }
                    value={node.props[key] ?? ruled.fallback(key)}
                    onChange={(v, edit) =>
                      claim(key, {}, () => mapPlace(key, v, edit, false) ?? set(key, embed && key === 'url' ? storedEmbed(v) : v, edit))
                    }
                    onField={(field, v, edit) =>
                      claim(key, { field }, () =>
                        applyWith(
                          edit,
                          [{ type: 'instance.setProp', owner, nodeId: node.id, prop: key, field, value: v }],
                          fieldLabel(state, schema.label, here),
                          `${node.id}:${key}:${field}`
                        )
                      )
                    }
                    onList={(op) =>
                      claim(key, op.kind === 'field' ? { itemId: op.itemId, field: op.field } : {}, () =>
                        applyListOp(
                          owner,
                          node.id,
                          key,
                          op,
                          fieldLabel(state, schema.label, here),
                          op.kind === 'field' ? `${node.id}:${key}:${op.itemId}:${op.field}` : undefined
                        )
                      )
                    }
                    read={() => readProp(owner, node.id, key)}
                    submenus={key === 'links' && headerMenuId === node.id}
                    linkStarts={footer && key === 'social' ? SOCIAL_LINK_STARTS : undefined}
                    alive={propAlive(owner, node.id, key)}
                    itemAlive={(itemId, field) => rowAlive(owner, node.id, key, itemId, field)}
                    onTable={(edit) =>
                      claim(key, {}, () => applyTableEdit(owner, node.id, key, edit, fieldLabel(state, schema.label, here)))
                    }
                    refused={refused(key)}
                    setProps={
                      schema.type === 'list' && schema.feed
                        ? (patch, words) =>
                            void applyOps(
                              Object.entries(patch).map(([prop, value]) => ({
                                type: 'instance.setProp' as const,
                                owner,
                                nodeId: node.id,
                                prop,
                                value
                              })),
                              words
                            )
                        : undefined
                    }
                    state={state}
                    openItem={reveal?.prop === key && reveal.itemId ? { seq: reveal.seq, itemId: reveal.itemId } : undefined}
                    annotate={notes(key)}
                    hiddenFields={
                      key === 'fields' && offersFormChoices(def)
                        ? (item: ListItem) => formFieldSettingsHidden(item, def)
                        : schema.type === 'list'
                          ? itemActionHiddenFields(def, key)
                          : undefined
                    }
                    lastFields={formQuestions(key) ? FORM_DELIVERY_FIELDS : undefined}
                    itemField={
                      formQuestions(key)
                        ? (it, field, editor) => {
                            if (field !== 'options') return editor;
                            // A question's answers are marked as the visitor sees them: a radio, a checkbox, a dropdown's order.
                            const marked = (
                              <div className="form-choices" data-choice-marker={String(it.type ?? '')}>
                                {editor}
                              </div>
                            );
                            return takesChoiceSources(def) &&
                              (!Object.hasOwn(node.props, key) || Array.isArray(node.props[key])) &&
                              CHOICE_SOURCE_TYPES.includes(it.type as string) ? (
                              <FormChoiceSource state={state} owner={owner} node={node} item={it} manual={marked} readOnly={readOnly} />
                            ) : (
                              marked
                            );
                          }
                        : undefined
                    }
                    sameTab={key === 'redirect' && isFormDefinition(def)}
                    linkPairs={schema.type === 'list' ? itemLinkPairs(def, key) : undefined}
                    error={found ? unlinkedNote({ hide: own?.hide }) : fieldNote(key)?.error}
                    undescribed={logoUndescribed(def, node.props, key)}
                    action={
                      hideAction(own) ?? (schema.type === 'image' ? framingAction(key, node.props[key] ?? schema.default) : undefined)
                    }
                    place={schema.type === 'list' ? { ref: selection, list: key } : undefined}
                    typedAt={def.kind === 'code' ? selection : undefined}
                    pickImages={pickImagesField(def, key, schema)}
                    fill={key === 'links' && footerMenuId === node.id ? footerCopyFill(state, node.id) : undefined}
                    order={
                      key === 'links' && headerMenuId === node.id
                        ? {
                            control: (lockedNoteId) => <HeaderMenuOrderSelect state={state} nodeId={node.id} lockedNoteId={lockedNoteId} />,
                            locked: followsPageOrder(state) ? FOLLOWING_MOVE_NOTE : null
                          }
                        : undefined
                    }
                  />
                );
                // A list of its own items can show a collection's entries instead (see CollectionListControls); one that
                // fills itself (a post feed, or a feed set by hand) has no items of its own to switch from.
                if (schema.type === 'list' && schema.feed === undefined && !isBinding(node.props[key]))
                  return <ListSourceSwitch key={key} state={state} owner={owner} node={node} prop={key} schema={schema} manual={field} />;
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
                    from={ruled.from(key)}
                    varies={ruled.varies(key)}
                    label={label ?? schema.label}
                    reset={
                      canReset
                        ? () =>
                            void applyOps(
                              [resetOp],
                              `Reset ${(label ?? schema.label).toLowerCase()} of ${subjectWords(state, here)} to the default`
                            )
                        : undefined
                    }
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
                        if (!('problem' in props) && input.value !== String(node.props[key] ?? ''))
                          input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
                        void claim(key, {}, () => mapPlace(key, text, undefined, true));
                      }}
                    >
                      {shown}
                    </div>
                  );
                // What a Heading level that sets its cards' titles too reaches is marked on the page while it is in view.
                if (levelGroup && isHeadingLevel(schema) && key === levelGroup.group.prop)
                  return (
                    <LevelReachField key={key} source="field" state={state} group={levelGroup.group} outline={levelGroup.outline}>
                      {shown}
                    </LevelReachField>
                  );
                // A provider's embed code pasted into its setting saves the address it posts to (Kit's, #5793).
                const newsletter = service?.newsletter;
                if (newsletter?.props.includes(key) && !isBinding(node.props[key]))
                  return (
                    <div
                      key={key}
                      style={{ display: 'contents' }}
                      onPasteCapture={(e) => {
                        const input = e.target as HTMLInputElement;
                        if (readOnly || input.readOnly) return;
                        const address = newsletterPasted(newsletter.provider, key, e.clipboardData.getData('text'));
                        if (!address) return;
                        e.preventDefault();
                        e.stopPropagation();
                        // As for a pasted map place: what was typed and not saved yet gives way to the paste.
                        if (input.value !== String(node.props[key] ?? ''))
                          input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
                        void claim(key, {}, () => set(key, address));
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
      {embed && !readOnly && !inContentMode && (
        <CalendlyOptions
          url={node.props.url ?? def.properties.url?.default}
          level={LEVEL}
          onChange={(url, edit) => claim('url', {}, () => set('url', url, edit))}
        />
      )}
      {embed && !readOnly && !inContentMode && (
        <CalcomOptions
          url={node.props.url ?? def.properties.url?.default}
          level={LEVEL}
          onChange={(url, edit) => claim('url', {}, () => set('url', url, edit))}
        />
      )}
      <FooterNewsletterSection state={state} owner={owner} node={node} level={LEVEL} />
      <PlacedSlotsSection state={state} owner={owner} node={node} selection={selection} onSelect={selectAndFocus} level={LEVEL} />
      <ColumnLayout owner={owner} def={def} node={node} variants={node.variants} tokens={tokens} onSet={onShownStyle} />
      {axes.length > 0 && (
        <Section title="Design" id="design" level={LEVEL}>
          {axes.map(([axisId, axis]) => {
            const hint =
              typeof shownAxes[axisId] === 'string' && shownAxes[axisId] !== selectedAxes[axisId]
                ? `Shows as ${axis.options[shownAxes[axisId] as string]?.label ?? shownAxes[axisId]} while the background picture’s overlay darkens it.`
                : undefined;
            const choose = (variant: string) =>
              commitOps(
                [{ type: 'instance.setVariant', owner, nodeId: node.id, axis: axisId, variant }],
                `Change ${axis.label.toLowerCase()} of ${subjectWords(state, here)}`
              );
            // A design's option shows on the canvas as the author points at it, before it is chosen (#4595). Code takes
            // its options as properties, so its options show once chosen and saved.
            if (def.kind === 'managed' && owner.kind !== 'component' && !isBinding(selectedAxes[axisId]))
              return (
                <VariantField
                  key={`${node.id}:${axisId}`}
                  owner={owner}
                  nodeId={node.id}
                  axisId={axisId}
                  axis={axis}
                  value={String(selectedAxes[axisId])}
                  hint={hint}
                  disabled={readOnly}
                  onChoose={choose}
                />
              );
            return (
              <Field key={axisId} label={axis.label} hint={hint}>
                {isBinding(selectedAxes[axisId]) ? (
                  // Chosen by a property of the component this one sits in.
                  <select className="select" value="" disabled>
                    <option value="">Set by a property</option>
                  </select>
                ) : (
                  <select
                    className="select"
                    data-axis={axisId}
                    value={String(selectedAxes[axisId])}
                    disabled={readOnly}
                    onChange={(e) => void choose(e.target.value)}
                  >
                    {Object.entries(axis.options).map(([id, v]) => (
                      <option key={id} value={id}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            );
          })}
        </Section>
      )}
      {def.kind === 'managed' && (
        <Section
          title="Style"
          id="style"
          defaultOpen={false}
          level={LEVEL}
          scope={rootOverrides ? `${whole}, ${changes(rootOverrides)}` : whole}
        >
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
            spacingHints
            styles={node.overrides?.root}
            inherited={shownDesign(
              def,
              rootPart?.nodeId ?? def.tree!.rootIds[0],
              designStyles(def, rootPart?.nodeId ?? def.tree!.rootIds[0], node.variants)
            )}
            layers={rootLayers}
            layerInfo={designLayerInfo(def, rootPart?.nodeId ?? def.tree!.rootIds[0], rootLayers)}
            wideColumns
            allowed={placementStyleControls(def, 'root', codeStyled) ?? undefined}
            gridChild={isGridChild(state, selection, scope)}
            gridAreas={gridAreasAround(state, selection, scope)}
            gridParent={gridAround(state, selection)}
            orderedChild={isOrderedChild(state, selection, scope)}
            measured
            grouped={partInInteractionGroup(def, 'root', inGroupAt(state, owner, node.id))}
            tokens={tokens}
            image={rootImage}
            hoverPresets={presetsAt(state, owner, node, node.overrides?.root, 'root')}
            onSet={onShownStyle('root')}
            onSetMany={onStyles('root')}
            onPreview={previewPartStyle('root')}
            onPoint={pointPartStyle('root')}
            onReset={(sc, states) =>
              void applyOps(
                styleResets({ type: 'node.resetStyles', owner, nodeId: node.id, partId: 'root' }, sc, states),
                forLabel(state, resetWords('Reset overrides', states), refTo(owner, node.id))
              )
            }
            target={`the ${def.name.toLowerCase()} itself`}
          />
        </Section>
      )}
      {codeStyled && (
        // With a Part picker, the picker names the part; the heading keeps only the count.
        <Section
          title="Style"
          id="style"
          defaultOpen={false}
          level={LEVEL}
          scope={
            [
              Object.keys(def.parts).length > 1 ? '' : styledPart === 'root' ? whole : (def.parts[styledPart]?.label ?? whole),
              overrides ? changes(overrides) : ''
            ]
              .filter(Boolean)
              .join(', ') || undefined
          }
        >
          {Object.keys(def.parts).length > 1 && (
            // On the style rows' rail, so the part reads as the first choice of the list rather than a form of its own.
            <div className="style-row style-part">
              <div className="style-label">
                <label htmlFor={`${node.id}-style-part`}>Part</label>
              </div>
              <div className="style-control">
                <select
                  id={`${node.id}-style-part`}
                  className="select sm grow"
                  value={styledPart}
                  onChange={(e) => setCodePart(e.target.value)}
                >
                  {Object.entries(def.parts).map(([id, p]) => (
                    <option key={id} value={id}>
                      {`${id === 'root' ? `Whole ${def.name.toLowerCase()}` : p.label}${partChanges[id] ? `, ${changes(partChanges[id])}` : ''}`}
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
            variables={offeredVariables(def, styledPart, photoVariants(state, def, node))}
            stacksInCode={partStacksInCode(def, styledPart)}
            laidOutInCode={def.kind === 'code'}
            defaultLabel={def.kind === 'code' ? codeDefault(def) : undefined}
            // A part inside the code sits in markup no tree describes: only the whole component can be told apart.
            gridChild={styledPart === 'root' && isGridChild(state, selection, scope)}
            gridAreas={styledPart === 'root' ? gridAreasAround(state, selection, scope) : undefined}
            gridParent={styledPart === 'root' ? gridAround(state, selection) : undefined}
            orderedChild={styledPart === 'root' && isOrderedChild(state, selection, scope)}
            measured={styledPart === 'root'}
            // A code component's stylesheet is its code: what it gives the placement's box is measured on the page.
            measureDefaults={def.kind === 'code' && styledPart === 'root'}
            grouped={partInInteractionGroup(def, styledPart, inGroupAt(state, owner, node.id))}
            tokens={tokens}
            image={styledImage}
            hoverPresets={presetsAt(
              state,
              owner,
              node,
              node.overrides?.[styledPart],
              styledPart,
              undefined,
              styledPart === 'root' ? undefined : def.parts[styledPart]?.label
            )}
            onSet={onShownStyle(styledPart)}
            onSetMany={onStyles(styledPart)}
            onPreview={previewPartStyle(styledPart)}
            onPoint={pointPartStyle(styledPart)}
            onReset={(sc, states) =>
              void applyOps(
                styleResets({ type: 'node.resetStyles', owner, nodeId: node.id, partId: styledPart }, sc, states),
                forLabel(
                  state,
                  resetWords('Reset overrides', states),
                  here,
                  styledPart === 'root' ? undefined : def.parts[styledPart]?.label
                )
              )
            }
            statePart={styledPart === 'root' ? undefined : styledPart}
            target={styledPart === 'root' ? `the ${def.name.toLowerCase()} itself` : `the ${def.parts[styledPart].label.toLowerCase()}`}
          />
        </Section>
      )}
      {/* Only when there is something to do with the component; what it is, on demand beside the section's name. */}
      {(componentActions || imported) && (
        <Section
          title="Component"
          id="component"
          defaultOpen={false}
          level={LEVEL}
          scope={shell ? undefined : `Used ${uses === 1 ? 'once' : `${uses} times`}`}
          actions={def.description ? <InfoTip label={def.name}>{def.description}</InfoTip> : undefined}
        >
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
                  <Pencil /> Switch {everyCount(switchAll)} to a copy…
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
              <Tooltip
                state={`A separate copy for this placement, so its ${def.kind === 'code' ? 'code' : 'design'} can change on its own${needsDev ? '. Needs Developer mode' : ''}`}
              >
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
            {detachable(state, selection) && (
              <Tooltip state="Turn this placement back into plain elements">
                <button className="btn btn-sm" onClick={() => void detachPlacement(selection)}>
                  <Unlink /> Detach component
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
            {dev && !headerCode && (
              <button className="btn btn-sm" onClick={viewSource}>
                <FileCode2 /> {def.kind === 'code' && def.owner === 'project' ? 'Edit code' : 'View source'}
              </button>
            )}
          </div>
        </Section>
      )}
      <Section
        title="Advanced"
        id="advanced"
        defaultOpen={false}
        level={LEVEL}
        scope={[node.anchor && `#${node.anchor}`, entrance && appearSummary(state, owner, node)].filter(Boolean).join(', ') || undefined}
      >
        <Field label="Layer name">
          <DraftInput
            recover={`${owner.kind}:${owner.id}:${node.id}|name`}
            value={node.name ?? ''}
            placeholder={def.name}
            onCommit={(v) =>
              void applyOps(
                [{ type: 'node.rename', owner, nodeId: node.id, name: v }],
                editLabel(state, 'Rename', here, v.trim() ? `to ${v.trim()}` : undefined)
              )
            }
          />
        </Field>
        {(anchorCapable(state, def) || !!node.anchor) && (
          <Field
            label="Anchor ID"
            info={`Lets links jump straight to this ${shell && noun === 'section' ? 'part of every page that shows it' : noun}, as #${node.anchor || 'pricing'}. Choose it in a link’s Section.`}
          >
            <DraftInput
              recover={`${owner.kind}:${owner.id}:${node.id}|anchor`}
              value={node.anchor ?? ''}
              placeholder="e.g. pricing"
              onCommit={(v) =>
                void applyOps(
                  [{ type: 'node.setContent', owner, nodeId: node.id, field: 'anchor', value: v.trim() }],
                  forLabel(state, v.trim() ? 'Set anchor' : 'Clear anchor', here)
                )
              }
            />
          </Field>
        )}
        {/* One left from before the component changed shows, so it can be cleared. */}
        {(entrance || node.appear !== undefined || node.appearFrom !== undefined || node.appearDelay !== undefined) && (
          <EntranceField state={state} owner={owner} node={node} />
        )}
        {webMcpOn(state.site) && isWebMcpForm(def) && <FormToolFields state={state} owner={owner} node={node} def={def} />}
        {dev && (
          <p className="mono faint insp-note" style={{ userSelect: 'text' }}>
            Node {node.id}, component {def.id}
          </p>
        )}
      </Section>
    </>
  );
}
