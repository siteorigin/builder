/**
 * Checks on what a page will actually show, evaluated with the same rules the generated components use.
 */
import { workingClickAction } from '@shared/button-actions';
import { braceEnd, tagAttrs, type TagAttr } from '@shared/component-tag';
import { withEnclosingParts } from '@shared/code-part-nesting';
import { responsiveScopesAt } from '@shared/responsive-scopes';
import { hasConditionalDefaults, placementDefault, propRuleState, UNKNOWN } from '@shared/prop-rules';
import { FORM_ROUTING_PROPS, formPlacing } from '@engine/form-destinations';
import { backgroundAssetIds, backgroundPaints } from '@shared/background-image';
import type {
  ListItem,
  Binding,
  Collection,
  CollectionDoc,
  ComponentDefinition,
  EntryDoc,
  GraphNode,
  ImageValue,
  InstanceNode,
  LinkValue,
  NodeTree,
  OwnerRef,
  PageDoc,
  ProjectState,
  PropSchema,
  ResponsiveStyles,
  TextShownWhen
} from '@shared/types';
import { propBindingSchema, propBindingValue } from '@shared/bindings';
import {
  repeatProp,
  CONTAINER_SCOPES,
  conditionHolds,
  conditionRef,
  isBinding,
  isComparison,
  isContainerScope,
  isEntryBinding,
  isStateRef,
  slotChildren,
  slotFallback,
  stateInitial,
  type Condition
} from '@shared/types';
import {
  linkRuns,
  isRichBlock,
  richTextToPlain,
  sameRichText,
  spanRuns,
  textPlaces,
  toRichText,
  blockId,
  type RichBlock,
  type RichSpan,
  type RichText
} from '@shared/richtext';
import { cellSpans, publishesTable } from '@shared/table-cells';
import { itemActionHidden } from '@engine/item-actions';
import type { EditOperation } from '@shared/ops';
import { slugify } from '@shared/routes';
import { displayWinner, rangeDisplay } from '@shared/styles';
import { partHiddenAt, renderedVisibility } from '@shared/layers';
import { keepWeakerHides } from '@engine/design-styles';
import { checkSiteUrl, publicUrl } from '@shared/public-url';
import { entryRoute, findEntry, hasArchivePages, hasDetailPages, isEntryPath, type SiteEntry } from '@shared/collections';
import { resolveArchivePreset } from '@shared/archive-presets';
import { listCellLabel, listCellText, listFieldRows } from '@shared/list-field';
import { archivePages, hasArchiveLayout } from '@shared/archives';
import {
  choosesEntries,
  ENTRY_QUERY_PROPS,
  entryQuery,
  entriesLackPages,
  feedCollection,
  feedLimit,
  feedRows,
  listedEntries,
  listsEntries,
  pinState,
  pinnedAlone,
  LEAVE_OUT_PROP,
  placedQuery,
  SKIP_SHOWN_PROP
} from '@shared/entry-feed';
import { withChoiceSources } from '@shared/form-choice-sources';
import {
  SO_ID_ATTR,
  anchorCapable,
  anchorsInUse,
  childLists,
  displayName,
  findParent,
  itemLinkPairs,
  pageShell,
  shellFor,
  shellVersions,
  shownUnder,
  websiteShellMarks
} from '@engine/tree';
import { englishLanguageName, shellLanguages, shellMarkFor } from '@shared/shell-languages';
import { instantMs, isCalendarDate, scheduledMoment } from '@shared/dates';
import type { Diagnostic, ExportNote } from '@shared/api';
import { sameValue } from '@shared/same';
import { pageAlternates } from './route-languages';
import { hasFeedEntries } from '@shared/rss-files';
import { collectionLanguage, pageLanguage, siteLanguage } from '@shared/languages';
import { declaredState } from '@engine/schema';
import { contentFieldsHolding, type ContentField } from '@engine/content-field';
import {
  FORM_OWN_PROPS,
  formFieldSettingsHidden,
  isFormContract,
  namesFormFields,
  netlifyFormName,
  offersFormChoices
} from '@shared/form-contract';
import { inGenerationRun } from './structured-data';
import { keptPanels, optionalTabGates, resolveAudio, resolveLink, resolveVideo, stateActionWorks } from './index';
import { codeTakesBlocks } from '@shared/component-props';
import { isDraftEntry, siteEntries } from '@shared/collections';
import { liveRedirects } from '@shared/redirects';
import { isDraftPage } from '@engine/published-state';
import { publishedState } from '@engine/published-state';
import { defFile } from '@shared/component-paths';
import { effectiveItem, followsPage, teaserFields } from '@shared/page-teasers';
import { pagesShowing, partsShown, SHELL_PARTS, showsPart, type ShellPart } from '@shared/page-shell';
import { actionWraps, cardKey } from '@engine/card-links';
import { checkVideoValue, isVideoContract, isVideoValue, videoFieldNotes } from '@shared/video';
import { checkMap, isMapContract, mapFieldNotes, readMap } from '@shared/map';
import { embedFieldNotes, isEmbedContract, parseEmbedUrl } from '@shared/embed';
import { isAudioContract } from '@shared/audio';
import { derived } from './cache';
import { entryConditions, type EntryCondition, type EntryFieldType } from '@shared/entry-conditions';
import { entryNeighbours, materializeTemplate, showsBody } from './entry-template';
import { connectedListItems, keptBack, type LoopRows } from './collection-loops';
import { selectedVariants, selectedVariantStyles, startingVariants } from '@shared/variants';
import { itemStylesOf, liveItemStyles, repeatedPartList } from '@shared/item-styles';
import { CODE_TEXT_ATTR, codePartTags, codePartTextProps, codeTextField, parseCodeTextPath } from '@shared/code-text';
import { findTheme } from '@catalogue/index';
import { bundledRendering, rendersAsShipped, shippedOnceSlots } from '@engine/shipped-copy';
import { isMenuSection, menuSection } from './menu-section';
import { isScheduleSection, scheduleSection } from './schedule-section';
import { COMPARE_PLANS, comparePlanValue } from './compare-plans';
import { shippedButtonsOutline, shippedOutline } from './shipped-outlines';
import { labelKeyFor } from '@shared/component-props';
import { shownImages } from './shown-images';
import { SIZES, showsAt, hiddenEverywhere, mayHide } from './heading-outlines';
export {
  SIZES as HEADING_SIZES,
  headingOutline,
  headingSizes,
  layoutHeadings,
  layoutOutline,
  pageHeadings,
  partHeadings,
  renderedTag,
  reviewHeadings,
  showTogether,
  type HeadingLevelSource,
  type HeadingReview,
  type HeadingTextSource,
  type OutlineHeading
} from './heading-outlines';
import type { CheckParts } from '@engine/validation-cache';

const BUTTONS = new Set(['primary', 'secondary', 'text', 'light']);

export interface Scope {
  props: Record<string, unknown>;
  /** Inside a loop walked without rows (Visit.loopsOnce): what a row would decide is unknown, so nothing is left out. */
  unrowed?: boolean;
  /** The UI state of the definition being walked, at the values every placement starts with. */
  ui?: Record<string, unknown>;
  /** Every value the UI state can take, not only the one it starts at: a condition on it lets content render. */
  everyState?: boolean;
  /**
   * With `everyState`, the options of the definition's choices that only an optional tab sets, with the condition the
   * tab shows on: a placement without the tab can never reach the option (see optionalTabGates).
   */
  gates?: ReadonlyMap<string, ReadonlyArray<{ value: string; gate: Condition }>>;
  /** Inside a panel kept in the page while its component's state hides it (a `kept` walk): in the HTML, not on screen. */
  keptHidden?: boolean;
  /** The placement's variant choices, with axes bound to the enclosing design's UI state at the option it starts at. */
  chosen?: InstanceNode['variants'];
  /** The placements this scope sits in, from the page down, to tell their links apart. */
  trail?: string;
  item?: Record<string, unknown>;
  /** Fields of the list the current item comes from, for their defaults. */
  fields?: Record<string, PropSchema>;
  /** The property holding that list, when the definition's own property is the list. */
  list?: string;
  /** The placement in the page or shell tree, while walking the definition it places directly. */
  placement?: string;
  /** Inside a component placed in another's design: which of its properties the placement's own fields fill. */
  forwarded?: Record<string, PlacementField>;
  /** How many lists were entered since the placement, and the item of the first, which this rendering is part of. */
  repeats?: number;
  occurrence?: string;
  /** The items of the lists entered in this definition, outermost first (what the editor's selection names). */
  path?: string[];
  /** Walked once but rendered more than once: slot content the receiving component places inside a list. */
  multiple?: boolean;
  /** The slots this content is shown through, outermost first, each named by the frame supplying it and the slot. */
  slots?: string[];
  /** Shown through a code component's slot: counted as shown more than once, though its markup may show it once. */
  codeSlot?: boolean;
  /** Inside a computed list's item (a post card): words that come from an entry. */
  computed?: boolean;
  /** The definition's computed lists, by property: a binding to one is never a field of the placement. */
  feedProps?: Set<string>;
  /** The definition's own lists the design around it fills from one of its computed lists. */
  fedLists?: Set<string>;
  /** The instance node rendering the definition walked, wherever it is placed (the page, the shell or a design). */
  instance?: GraphNode & { kind: 'instance' };
  /** The placements entered from the page or shell tree down to the definition walked (an ElementRef's instancePath). */
  instances?: string[];
  /**
   * For slot content: the design that shows it, where the slot is (its placements from the tree, the lists around the
   * slot in that design and their items). The content belongs to the frame that supplied it; this is where it shows.
   */
  shownIn?: { instances: string[]; repeats: string[]; path: string[] };
  /** In a collection's layout (Visit.entryValues): what the node walked, and everything around it, asks of the entry to show. */
  conditions?: readonly EntryCondition[];
}

export function evaluate(v: unknown, scope: Scope): unknown {
  if (isStateRef(v)) {
    const at = scope.ui && Object.hasOwn(scope.ui, v.$state) ? scope.ui[v.$state] : undefined;
    // An item state reads as whether the item walked is the active one.
    return at instanceof ActiveItem ? at.id !== null && scope.item?.id === at.id : at;
  }
  if (!isBinding(v)) return v;
  const b = v as Binding;
  if ('$prop' in b) return propBindingValue(scope.props[b.$prop], b);
  if (!('$item' in b)) return undefined;
  const item = scope.item ?? {};
  return Object.hasOwn(item, b.$item) ? item[b.$item] : (scope.fields?.[b.$item] as { default?: unknown } | undefined)?.default;
}

/** The item an item state starts at in one placement, by ID (null for an empty list), as the scope's `ui` holds it. */
class ActiveItem {
  constructor(readonly id: unknown) {}
}

/**
 * Where a placement's UI state starts: its declared starting value, or for an item state the item at its starting
 * position in the placement's list (the last when the list is shorter), as the generated site's activeItem works it out.
 */
function startingState(def: ComponentDefinition, name: string, props: Record<string, unknown>): unknown {
  const declared = declaredState(def, name);
  if (declared?.type !== 'item') return stateInitial(def, name);
  const rows = Array.isArray(props[declared.list]) ? (props[declared.list] as unknown[]) : [];
  const row = rows.length ? rows[Math.min(declared.initial, rows.length - 1)] : undefined;
  return new ActiveItem(row && typeof row === 'object' ? ((row as { id?: unknown }).id ?? null) : null);
}

/** Mirrors the generated `has()` helper, on unresolved values. */
export function shown(v: unknown, state: ProjectState): boolean {
  if (typeof v === 'string') return v.trim().length > 0;
  if (Array.isArray(v)) return v.length > 0;
  // A video reaches the code as the address its player reads (see resolveVideo).
  if (isVideoValue(v)) return !!resolveVideo(v, { state });
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if ('type' in o && 'target' in o) return !!resolveLink(o as unknown as LinkValue, { state });
    if ('assetId' in o) return !!o.assetId && !!state.assets.assets[String(o.assetId)];
    return true;
  }
  return !!v;
}

export interface Visit {
  /** The tree's top-level nodes to walk, in order (all of them when absent): `[rootIds[0]]` walks its first section. */
  roots?: readonly string[];
  /** The entry whose page the tree is, for its feeds (see generateEntry); otherwise as these checks registered the tree. */
  entry?: { collectionId: string; entryId: string };
  /** The collection whose archive layout the tree is, for its lists (see archiveLayout); otherwise as these checks registered it. */
  archive?: { collectionId: string };
  /**
   * The rows of the tree's own lists of a collection's entries (or of an entry's list field), by the list's node, as
   * prepareLoops works them out for the tree it returns, which is the one walked: each such list is walked once per
   * row, with the conditions and values each row decides. Without it those lists are not walked at all.
   */
  loops?: ReadonlyMap<string, Pick<LoopRows, 'rows' | 'schema'>>;
  /**
   * Walk what a page's loop repeats once when given no rows for it, no condition inside leaving anything out: for a
   * check of what is placed there (#4555).
   */
  loopsOnce?: boolean;
  /**
   * Walk what a visitor can reach by changing a component's UI state too (a tab not chosen at first, a closed
   * disclosure), not only what shows at first.
   */
  everyState?: boolean;
  /**
   * Walk the markup a page ships: what shows at first, and the panels a component keeps in the page while its state
   * hides them (see keptPanels). For checks of the HTML itself (its IDs, its forms, the links the build follows);
   * what visitors see at first is walked without it.
   */
  kept?: boolean;
  /** Every node about to render, before its kind's own callback; `def` is the definition it belongs to, for a component's node. */
  node?: (n: GraphNode, scope: Scope, reportId: string, inDef: boolean, def?: ComponentDefinition) => void;
  /**
   * A link node about to render; `inDef` when it is a component definition's node rather than the tree's own, and
   * `ownId` the id its markup carries.
   */
  link?: (
    n: GraphNode & { kind: 'link' },
    scope: Scope,
    reportId: string,
    inDef: boolean,
    ownId: string | undefined,
    def: ComponentDefinition | undefined
  ) => void;
  /** Content of the slot named (as in `Scope.slots`) is shown again, by another slot of the same name, in this scope. */
  again?: (slot: string, scope: Scope) => void;
  /** An image node about to render; `inDef` when it is a component definition's node rather than the tree's own. */
  image?: (n: GraphNode & { kind: 'image' }, scope: Scope, reportId: string, inDef: boolean) => void;
  /**
   * A design's image node left out of the page only because it has no image yet: its sole condition is its own image
   * (`when` reads the value the image shows, with no `unless`). Everything around it renders.
   */
  hiddenImage?: (n: GraphNode & { kind: 'image' }, scope: Scope, reportId: string) => void;
  /** A text node about to render; `def` is the definition it belongs to, for a component's node. */
  text?: (n: GraphNode & { kind: 'text' }, scope: Scope, reportId: string, inDef: boolean, def?: ComponentDefinition) => void;
  /** An `id` attribute the generated markup will carry. */
  id?: (id: string, reportId: string) => void;
  /**
   * A code component placement about to render, with its effective property values; `n` is its instance node,
   * `scope` where it is placed, and `inDef` when that is inside another component's design.
   */
  code?: (
    def: ComponentDefinition,
    props: Record<string, unknown>,
    reportId: string,
    placement: string,
    n: GraphNode & { kind: 'instance' },
    scope: Scope,
    inDef: boolean
  ) => void;
  /**
   * A managed design to walk in place of a code component, standing for what its markup shows (the Markdown copies
   * read Foundation's sections through one, generator/shipped-outlines.ts); undefined walks it as code.
   */
  outline?: (def: ComponentDefinition) => ComponentDefinition | undefined;
  /** A page-level node (page or shell tree) about to render, before anything inside it. */
  enter?: (n: GraphNode, scope: Scope) => void;
  /** After everything inside a page-level node has been visited. */
  leave?: (n: GraphNode) => void;
  /** After everything inside any node `node` was called for has been visited: page and component nodes alike, in pairs. */
  done?: (n: GraphNode, scope: Scope, reportId: string) => void;
  /**
   * A node to leave out with everything inside it, decided before it is visited (`node` is not called for it), so
   * nothing in it counts as shown: a slot it holds is still walked where it is shown next.
   */
  prune?: (n: GraphNode, scope: Scope, reportId: string, def: ComponentDefinition | undefined) => boolean;
  /**
   * Which documents the walk may show of others: the rows of a computed list (posts) and the cards of a page
   * list whose link fails it are left out where the list is filled, before any design hands the list on.
   */
  listed?: (link: unknown) => boolean;
  /**
   * Walk a collection's layout as filled in by an entry: words a placement binds to an entry's field are that binding,
   * which shows as any words do, so the text given them renders and names its field. Without it they are empty, and
   * what shows only with them is left out. Given as what each of the entry's fields holds.
   */
  entryValues?: EntryFieldType;
}

/** Where the walk is: the tree being read and, inside a component, the placement that put it there. */
/**
 * Whether a placement gives a slot nothing (as the generator hands it on): no content, or only the supplying design's
 * own slot handed on as it is, given nothing in turn.
 */
function suppliesNothing(from: Frame['slots'], slot: string, depth = 0): boolean {
  if (!from) return true;
  const ids = slotChildren({ slots: from.content }, slot);
  if (!ids.length) return true;
  const n = ids.length === 1 && from.frame.def ? from.frame.tree.nodes[ids[0]] : undefined;
  if (
    n?.kind !== 'slot' ||
    slotFallback(n).length ||
    n.when ||
    n.unless ||
    depth > 1000 ||
    !Object.hasOwn(from.frame.def!.slots ?? {}, n.slot)
  )
    return false;
  return suppliesNothing(from.frame.slots, n.slot, depth + 1);
}

interface Frame {
  tree: NodeTree;
  /** The definition being walked; none for a page or shell tree. */
  def?: ComponentDefinition;
  /**
   * Its nodes kept in the page while its UI state hides them (a tab not chosen, a closed disclosure): they are in the
   * markup the page ships, so they count as rendered (see keptPanels).
   */
  kept?: ReadonlySet<string>;
  scope: Scope;
  /** The id the placement gives the definition's root (`so_id`). */
  soId?: string;
  /** The placement's slot content, rendered where the definition places each slot, in the placement's frame. */
  slots?: { content: Record<string, string[]>; frame: Frame; owner: string };
  /** The page or shell node findings report against. */
  reportId?: string;
  /** Tells frames apart, so the same definition can render inside itself through slot content. */
  n: number;
  /** Definitions being expanded through definition trees on the way here: one that places itself stops. */
  defs: Set<string>;
  /** The frame this one is a copy of (with a scope marking how its slot content is shown): one frame for dedupe. */
  origin?: Frame;
}

/** Each property's effective value for a placement: its own (evaluated where it is placed) or the default. */
export function effectiveProps(
  state: ProjectState,
  def: ComponentDefinition,
  n: GraphNode & { kind: 'instance' },
  scope: Scope,
  entry?: { collectionId: string; entryId: string },
  listed?: (link: unknown) => boolean,
  archive?: { collectionId: string },
  tree?: NodeTree
): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  // An archive page's lists read its collection as `$current`, as the generator writes them (its entry feeds, none).
  const place = entry ? { entry } : archive ? { archive: { collectionId: archive.collectionId, entryIds: [] } } : {};
  let placing: boolean | undefined;
  for (const [name, schema] of Object.entries(def.properties)) {
    // A list connected to a collection shows its entries, as the generator writes them, never its own items.
    const connected = connectedListItems(state, def, n, name, place);
    if (connected) {
      // Each item is one of the collection's entries, by its ID. One with a page of its own is a document: one the walk
      // may not show is left out, all of it. A data-only collection's entries are no documents, only what lists show.
      const document = (id: unknown) => typeof id === 'string' && hasDetailPages(findEntry(state, id)?.collection.settings);
      props[name] = listed ? connected.filter((item) => !document(item.id) || listed({ type: 'entry', target: item.id })) : connected;
      continue;
    }
    const own = Object.hasOwn(n.props, name);
    // A computed list holds what a collection's entries give it where it is placed, as the generator writes it: it is
    // never bound or stored. It shows what the placement's own values chose.
    if (schema.type === 'list' && schema.feed) {
      // Shaped as the list's own items, as the generator writes them: its ID and declared fields only.
      // On the page itself (`tree`), leaving out what the feeds above it list when it asks to, as the generator does (#5748).
      // What the placement chose, by the definition it places (a shipped section is walked as its outline).
      const chose = entryQuery(
        (Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : def).properties,
        n.props
      );
      const query = placedQuery(state, tree, n.id, chose, { entry });
      // A password protected collection's entries are left out where the generator leaves them out (#5515).
      const rows = keptBack(state, feedCollection(state, query, { entry }), place) ? [] : feedRows(state, schema, { entry, query });
      props[name] = (listed ? rows.filter((row) => listed(row.pageLink)) : rows).map((row) => ({
        ...Object.fromEntries(Object.entries(schema.fields).map(([k, f]) => [k, Object.hasOwn(row, k) ? row[k] : f.default])),
        id: row.id
      }));
      continue;
    }
    // A form's questions connected to a collection offer its entries, as the generator writes them: only in a list of
    // the placement's own, never one bound from the design around it, which the website hands over as it is.
    // Without a value of its own, the default: the conditional one that holds where it is placed, if any (#4531).
    const evaluated = own
      ? evaluate(n.props[name], scope)
      : // A contact form, or a design that places one, is given its own default, as the generator writes it.
        hasConditionalDefaults(schema) && (placing ??= formPlacing(state).has(def.id))
        ? schema.default
        : placementDefault(def, name, {
            props: n.props,
            variants: n.variants,
            resolve: (ref) => (isEntryBinding(ref) ? UNKNOWN : evaluate(ref, scope))
          });
    const value = own && isBinding(n.props[name]) ? evaluated : withChoiceSources(state, def, n, name, evaluated);
    // A page list's own (or default) items show the linked pages' values, which the generator fills in where the list
    // is placed. A list bound from the design around this one arrives as that design was given it.
    const teaser = schema.type === 'list' && Array.isArray(value) ? schema.pageTeaser : undefined;
    const filled = !!teaser && !(own && isBinding(n.props[name]));
    // A card whose page the walk may not show is left out, before its fields are filled from that page, whether the
    // list is the placement's own or handed in by the design around it.
    const items =
      teaser && listed
        ? (value as unknown[]).filter((it) => !it || typeof it !== 'object' || listed((it as Record<string, unknown>)[teaser.link]))
        : value;
    props[name] = filled
      ? (items as unknown[]).map((it) =>
          it && typeof it === 'object'
            ? effectiveItem(state, schema as Extract<PropSchema, { type: 'list' }>, it as Record<string, unknown>)
            : it
        )
      : items;
    // An object's field it has no value for shows the property's own default for it (or the field's), as the
    // generator fills it in.
    if (schema.type === 'object' && value && typeof value === 'object' && !Array.isArray(value)) {
      const v = value as Record<string, unknown>;
      const d = (schema.default ?? {}) as Record<string, unknown>;
      props[name] = {
        ...v,
        ...Object.fromEntries(
          Object.entries(schema.fields)
            .filter(([k]) => !Object.hasOwn(v, k))
            .map(([k, f]) => [k, Object.hasOwn(d, k) ? d[k] : f.default])
        )
      };
    }
  }
  return props;
}

/**
 * Walk what a page or shell tree renders, the way the generated components render it: page nodes, and inside
 * each managed component the nodes whose conditions hold (once per list item), its nested components with their
 * evaluated properties, and the placement's slot content where the definition places that slot. Callbacks
 * report against the page node (the outermost instance for anything inside a component).
 */

/**
 * Whether a property holds words, plain or rich, which an entry's field fills in. Any other (a picture, a list, a
 * yes/no choice) may have nothing in some entries, and what shows only with one is not known to show.
 */
const holdsWords = (schema: PropSchema | undefined) => schema?.type === 'string' || schema?.type === 'richtext';

/** Whether a property is a computed list (a list of posts). */
const isFeed = (schema: PropSchema | undefined) => schema?.type === 'list' && !!schema.feed;

/** Whether a `when` or `unless` condition holds in a scope, as the generated `{#if}` decides it. */
function holds(c: Condition, scope: Scope, state: ProjectState): boolean {
  return conditionHolds(c, evaluate(conditionRef(c), scope), (v) => shown(v, state));
}

/**
 * Whether a node's `when` (or, `negate`d, its `unless`) lets it render; on UI state, with `everyState`, it may, unless
 * it asks for an option only an optional tab sets and the placement leaves that tab out.
 */
function lets(c: Condition, negate: boolean, scope: Scope, state: ProjectState): boolean {
  const ref = conditionRef(c);
  if (scope.everyState && isStateRef(ref)) {
    // Shown only while the state is one option: `when` it equals it, or `unless` it differs from it.
    const only = isComparison(c) ? (!negate && 'eq' in c ? c.eq : negate && 'ne' in c ? c.ne : undefined) : undefined;
    const gate = only === undefined ? undefined : scope.gates?.get(ref.$state)?.find((g) => g.value === only)?.gate;
    return !gate || holds(gate, scope, state);
  }
  // What shows only without an entry's field (Visit.entryValues) may show: an entry may leave any but its title empty.
  if (negate && !isComparison(c)) {
    const v = evaluate(ref, scope);
    if (isEntryBinding(v) && v.$entry !== 'title') return true;
  }
  return holds(c, scope, state) !== negate;
}

/** Mirrors the generator's render conditions inside a definition: a node's own conditions, a repeat's list, a collapsing element's children. */
function nodeRenders(state: ProjectState, frame: Frame, n: GraphNode, seen: Set<string>): boolean {
  const kept = !!frame.kept?.has(n.id);
  if (n.when && !kept && !lets(n.when, false, frame.scope, state)) return false;
  if (n.unless && !kept && !lets(n.unless, true, frame.scope, state)) return false;
  if (n.kind === 'repeat') return shown(evaluate(n.list, frame.scope), state);
  return n.kind !== 'element' || !n.collapseEmpty || childRenders(state, frame, n, seen);
}

/** Whether a node of a definition's tree renders in a scope: its conditions, a repeat's list, a collapsing element's children. */
export function rendersIn(state: ProjectState, tree: NodeTree, scope: Scope, n: GraphNode): boolean {
  return nodeRenders(state, { tree, scope, n: 0, defs: new Set() }, n, new Set());
}

/**
 * Whether a list's category filter (RepeatNode.filter) shows its pills in one placement (`scope`, its values as
 * effectiveProps gives them), as the generated component decides: its switch on, or none, the list rendering, and the
 * items that render naming two categories or more, told apart as the site's filterKey tells them (a choice by its exact
 * value, text by its trimmed, lower-case words).
 */
export function filterShowsAt(state: ProjectState, def: ComponentDefinition, repeat: GraphNode, scope: Scope): boolean {
  const tree = def.tree;
  const f: unknown = repeat.kind === 'repeat' ? repeat.filter : undefined;
  if (!tree || repeat.kind !== 'repeat' || !f || typeof f !== 'object' || typeof (f as { field?: unknown }).field !== 'string')
    return false;
  const { field, when } = f as { field: string; when?: unknown };
  if (when !== undefined) {
    // As the site reads a yes/no property: a value that is not true or false shows its default.
    const on = evaluate(when, scope);
    const prop = isBinding(when) && '$prop' in when && Object.hasOwn(def.properties, when.$prop) ? def.properties[when.$prop] : undefined;
    if ((typeof on === 'boolean' ? on : prop?.type === 'boolean' ? prop.default : on) !== true) return false;
  }
  if (!rendersIn(state, tree, scope, repeat)) return false;
  const listProp = repeatProp(repeat);
  const list = listProp !== undefined && Object.hasOwn(def.properties, listProp) ? def.properties[listProp] : undefined;
  if (list?.type !== 'list') return false;
  const schema = Object.hasOwn(list.fields, field) ? list.fields[field] : undefined;
  const options = schema?.type === 'enum' && Array.isArray(schema.options) ? schema.options.map((o) => o?.value) : undefined;
  const rows = evaluate(repeat.list, scope);
  const keys = new Set<string>();
  for (const item of Array.isArray(rows) ? rows : []) {
    if (!item || typeof item !== 'object') continue;
    const inner: Scope = { ...scope, item: item as Record<string, unknown>, fields: list.fields };
    if (!repeat.children.some((c) => Object.hasOwn(tree.nodes, c) && rendersIn(state, tree, inner, tree.nodes[c]))) continue;
    const v = (item as Record<string, unknown>)[field];
    const key = typeof v !== 'string' ? '' : options ? (options.includes(v) ? v : '') : v.trim().toLowerCase();
    if (key) keys.add(key);
  }
  return keys.size > 1;
}

/** A collapsing element renders while any child does; with no children it stays. */
function childRenders(state: ProjectState, frame: Frame, n: GraphNode & { kind: 'element' }, seen: Set<string>): boolean {
  if (seen.has(n.id)) return true;
  seen.add(n.id);
  const kids = n.children.map((id) => frame.tree.nodes[id]).filter((k): k is GraphNode => !!k);
  return !kids.length || kids.some((k) => nodeRenders(state, frame, k, seen));
}

/** The IDs the headings of a rich text value render (see RichTextBlock.id), as often as they do. */
const headingIds = (value: unknown): string[] =>
  (Array.isArray(value) ? (value as RichBlock[]) : []).flatMap((b) => {
    const id = b && typeof b === 'object' ? blockId(b) : undefined;
    return id ? [id] : [];
  });

export function walkRendered(state: ProjectState, tree: NodeTree, visit: Visit) {
  let frames = 0;
  // An entry's page: its feeds default to its collection and leave it out, as the generator writes them.
  const entry = visit.entry ?? entryTrees.get(tree);
  // A collection's archive layout: its lists connected to the current collection read that collection.
  const archive = entry ? undefined : (visit.archive ?? archiveTrees.get(tree));
  // A slot a definition renders once per list item shows the same content, in the same frame, each time: it is
  // walked once per frame, which keeps nested placements of such a component from multiplying the walk.
  const slotsWalked = new WeakMap<Frame, Set<string>>();
  // Worked out once per definition per walk, sharing the site's card analysis between definitions.
  const keptIn = new Map<string, ReadonlySet<string>>();
  const keptMemo = {};
  const keptOf = (def: ComponentDefinition) => keptIn.get(def.id) ?? keptIn.set(def.id, keptPanels(state, def, keptMemo)).get(def.id)!;
  const gatesIn = new Map<string, ReturnType<typeof optionalTabGates>>();
  const gatesOf = (def: ComponentDefinition) =>
    gatesIn.get(def.id) ?? gatesIn.set(def.id, optionalTabGates(state, def, keptMemo)).get(def.id)!;
  // The walk is synchronous. Keep just the current chain, so a deeply nested page does not
  // copy all of its ancestors for each child. Siblings and repeated rows can visit a node anew.
  const active = new Set<string>();
  const walk = (frame: Frame, id: string) => {
    const n = frame.tree.nodes[id];
    const key = `${frame.n}:${id}`;
    if (!n || active.has(key)) return;
    const kept = !!frame.kept?.has(id);
    // A page's own nodes always render, but for what a row of one of its lists decides (Visit.loops).
    const shows =
      (!frame.def && !frame.scope.item) ||
      !!frame.scope.unrowed ||
      ((!n.when || lets(n.when, false, frame.scope, state)) && (!n.unless || lets(n.unless, true, frame.scope, state)));
    if (!shows && !kept) {
      // An image its own condition leaves out while no image is chosen (a team member with no portrait yet).
      if (visit.hiddenImage && n.kind === 'image' && hidesWhileEmpty(n)) visit.hiddenImage(n, frame.scope, frame.reportId ?? n.id);
      return;
    }
    // A kept panel its state hides is walked as hidden content, and so is everything inside it.
    if (!shows && !frame.scope.keptHidden) frame = { ...frame, scope: { ...frame.scope, keptHidden: true } };
    if (frame.def && !frame.scope.unrowed && n.kind === 'element' && n.collapseEmpty && !childRenders(state, frame, n, new Set())) return;
    if (visit.prune?.(n, frame.scope, frame.reportId ?? n.id, frame.def)) return;
    if (visit.entryValues && (n.when || n.unless)) {
      const { scope } = frame;
      const asked = entryConditions(n, !!frame.def, (ref) => evaluate(ref, scope), visit.entryValues);
      if (asked.length) frame = { ...frame, scope: { ...scope, conditions: [...(scope.conditions ?? []), ...asked] } };
    }
    active.add(key);
    const reportId = frame.reportId ?? n.id;
    const page = !frame.def;
    if (page) visit.enter?.(n, frame.scope);
    // A definition's root takes the id its placement gives it first (`so_id ?? anchor`).
    const ownId = frame.def && frame.def.tree?.rootIds[0] === id ? (frame.soId ?? n.anchor) : n.anchor;
    visit.node?.(n, frame.scope, reportId, !!frame.def, frame.def);
    switch (n.kind) {
      case 'link':
        visit.link?.(n, frame.scope, reportId, !!frame.def, ownId, frame.def);
        break;
      case 'image':
        visit.image?.(n, frame.scope, reportId, !!frame.def);
        break;
      case 'text':
        visit.text?.(n, frame.scope, reportId, !!frame.def, frame.def);
        // Its headings' own IDs render with it (#6258).
        if (n.rich && visit.id) for (const id of headingIds(evaluate(n.text, frame.scope))) visit.id(id, reportId);
        break;
      case 'element':
        for (const c of n.children) walk(frame, c);
        break;
      case 'repeat': {
        if (!frame.def) {
          // A page's own list of a collection's entries, once per row, when the walk was given its rows. Each row is a
          // frame of its own, also inside a code component's slot: what a row decides, its slots show for that row.
          const rows = visit.loops?.get(n.id);
          const repeats = (frame.scope.repeats ?? 0) + 1;
          if (!rows && visit.loopsOnce)
            for (const c of n.children) walk({ ...frame, origin: undefined, scope: { ...frame.scope, repeats, unrowed: true } }, c);
          for (const item of rows?.rows ?? [])
            for (const c of n.children)
              walk(
                { ...frame, origin: undefined, scope: { ...frame.scope, item, fields: rows!.schema.fields, repeats, computed: true } },
                c
              );
          break;
        }
        const items = evaluate(n.list, frame.scope);
        const schema = isBinding(n.list) && '$prop' in n.list ? frame.def.properties[n.list.$prop] : undefined;
        const fields = schema?.type === 'list' ? schema.fields : undefined;
        // A computed list's items are pages, not stored items: nothing shown from them is a field to edit here.
        const list = schema?.type === 'list' && !schema.feed && isBinding(n.list) && '$prop' in n.list ? n.list.$prop : undefined;
        const repeats = (frame.scope.repeats ?? 0) + 1;
        for (const item of Array.isArray(items) ? (items as Array<Record<string, unknown>>) : []) {
          const occurrence = repeats === 1 && typeof item?.id === 'string' ? item.id : frame.scope.occurrence;
          const path = [...(frame.scope.path ?? []), String(item?.id ?? '')];
          // Each list decides for its own items: a computed one (or one a design fills from one) holds pages' rows,
          // an ordinary list inside such a row holds the placement's own items.
          const listName = isBinding(n.list) && '$prop' in n.list ? n.list.$prop : undefined;
          const computed = (schema?.type === 'list' && !!schema.feed) || (!!listName && !!frame.scope.fedLists?.has(listName)) || undefined;
          for (const c of n.children)
            walk({ ...frame, scope: { ...frame.scope, item, fields, list, repeats, occurrence, path, computed } }, c);
        }
        break;
      }
      case 'slot': {
        const from = frame.slots;
        // Left empty by the placement, the slot shows the design's own fallback for it, as part of the design.
        if (suppliesNothing(from, n.slot)) {
          for (const c of slotFallback(n)) walk(frame, c);
          break;
        }
        if (!from) break;
        const k = `${from.owner}:${n.slot}`;
        const supplier = from.frame.origin ?? from.frame;
        const walked = slotsWalked.get(supplier) ?? new Set<string>();
        // Named by the supplying frame and the item it renders for: rows of one list copy one frame, each its own slot.
        const slot = JSON.stringify([from.frame.n, from.owner, n.slot, from.frame.scope.path ?? []]);
        if (walked.has(k)) {
          visit.again?.(slot, frame.scope);
          break;
        }
        slotsWalked.set(supplier, walked.add(k));
        // Content a slot inside a list shows once per item, though it is walked once, in the frame that supplied it.
        const multiple = from.frame.scope.multiple || frame.scope.multiple || (frame.scope.repeats ?? 0) > (from.frame.scope.repeats ?? 0);
        // Shown through this slot and every slot the receiving frame is itself shown through (a slot handed on into
        // another design's slot shows again wherever that one does).
        const slots = [...new Set([...(from.frame.scope.slots ?? []), ...(frame.scope.slots ?? []), slot])];
        // A slot handed on into another design's slot shows its content in that other design (the innermost one).
        const shownIn =
          frame.scope.shownIn ??
          (frame.def?.tree
            ? { instances: frame.scope.instances ?? [], repeats: repeatsAbove(frame.def.tree, n.id), path: frame.scope.path ?? [] }
            : undefined);
        // Shown where the slot is: inside a panel or dialog its state keeps hidden, the content is hidden with it.
        const keptHidden = from.frame.scope.keptHidden || frame.scope.keptHidden;
        // Handed on into code, it is shown as that code likes, however the supplier shows it.
        const codeSlot = from.frame.scope.codeSlot || frame.scope.codeSlot;
        // It shows only where both what supplies it and the design around the slot do.
        const conditions = [...new Set([...(from.frame.scope.conditions ?? []), ...(frame.scope.conditions ?? [])])];
        const target = {
          ...from.frame,
          origin: supplier,
          scope: {
            ...from.frame.scope,
            multiple,
            slots,
            ...(shownIn ? { shownIn } : {}),
            ...(keptHidden ? { keptHidden } : {}),
            ...(codeSlot ? { codeSlot } : {}),
            ...(conditions.length ? { conditions } : {})
          }
        };
        for (const c of slotChildren({ slots: from.content }, n.slot)) walk(target, c);
        break;
      }
      case 'instance': {
        const placed = state.components[n.definitionId];
        const def = placed?.kind === 'code' ? (visit.outline?.(placed) ?? placed) : placed;
        if (!def || frame.defs.has(def.id)) break;
        // Designs placed from a page get that page's rows handed down (`so_pages`), as the generator writes them.
        const props = effectiveProps(state, def, n, frame.scope, entry, visit.listed, archive, frame.def ? undefined : frame.tree);
        if (visit.entryValues && !frame.def)
          for (const [k, v] of Object.entries(n.props))
            if (isEntryBinding(v) && Object.hasOwn(props, k) && props[k] === undefined && holdsWords(def.properties[k])) props[k] = v;
        if (def.kind === 'managed' && def.tree) {
          const trail = `${frame.scope.trail ?? ''}/${n.id}${frame.scope.item ? `[${String(frame.scope.item.id ?? '')}]` : ''}`;
          // A component inside a design reads the placement's own fields only through the bindings it is given.
          const forwarded: Record<string, PlacementField> = {};
          const fedLists = new Set<string>();
          // A list connected to a collection holds its entries' rows: nothing in it is a field of the placement.
          for (const k of Object.keys(n.listSources ?? {})) fedLists.add(k);
          if (frame.def)
            for (const [k, v] of Object.entries(n.props)) {
              // A computed list handed on is still the pages' rows: nothing in it is a field of the placement.
              if (isBinding(v) && '$prop' in v && isFeed(frame.def.properties[v.$prop])) {
                fedLists.add(k);
                continue;
              }
              // So is a connected list handed on, or a value of one of its rows: still the collection's, however far down.
              if (isBinding(v) && (('$prop' in v && frame.scope.fedLists?.has(v.$prop)) || ('$item' in v && frame.scope.computed)))
                fedLists.add(k);
              const f = placementField(v, frame.scope);
              if (f) forwarded[k] = f;
            }
          const feedProps = new Set(
            Object.entries(def.properties)
              .filter(([, p]) => isFeed(p))
              .map(([k]) => k)
          );
          const carried = {
            multiple: frame.scope.multiple,
            slots: frame.scope.slots,
            codeSlot: frame.scope.codeSlot,
            conditions: frame.scope.conditions,
            ...(frame.scope.keptHidden ? { keptHidden: true } : {})
          };
          const where = frame.def
            ? { forwarded, repeats: frame.scope.repeats, occurrence: frame.scope.occurrence, ...carried }
            : { placement: n.id, ...carried };
          const ui = def.state ? Object.fromEntries(Object.keys(def.state).map((k) => [k, startingState(def, k, props)])) : undefined;
          const chosen = startingVariants(n.variants, frame.def);
          const child: Frame = {
            tree: def.tree,
            def,
            ...(visit.kept ? { kept: keptOf(def) } : {}),
            scope: {
              props,
              trail,
              instance: n,
              instances: [...(frame.scope.instances ?? []), n.id],
              ...(ui ? { ui } : {}),
              ...(visit.everyState ? { everyState: true, ...(gatesOf(def).size ? { gates: gatesOf(def) } : {}) } : {}),
              ...(chosen !== n.variants ? { chosen } : {}),
              ...(frame.scope.unrowed ? { unrowed: true } : {}),
              ...where,
              ...(feedProps.size ? { feedProps } : {}),
              ...(fedLists.size ? { fedLists } : {})
            },
            soId: ownId,
            slots: { content: n.slots ?? {}, frame, owner: n.id },
            reportId,
            n: ++frames,
            defs: new Set(frame.defs).add(def.id)
          };
          for (const r of def.tree.rootIds) walk(child, r);
        } else {
          visit.code?.(
            def,
            props,
            reportId,
            `${frame.scope.trail ?? ''}/${n.id}${frame.scope.item ? `[${String(frame.scope.item.id ?? '')}]` : ''}`,
            n,
            frame.scope,
            !!frame.def
          );
          // Code that places `so_id` as an id (a converted section does, on its root) carries the placement's id.
          if (ownId && SO_ID_ATTR.test(def.source ?? '')) visit.id?.(ownId, reportId);
          // So do the headings of the rich text it is given, each with its own ID (#6258).
          if (visit.id)
            for (const [k, p] of Object.entries(def.properties))
              if (p.type === 'richtext') for (const id of headingIds(props[k])) visit.id(id, reportId);
          // Code places its slot content where its own markup says; count all of it as rendered, as often as it likes,
          // but what a layout SiteOrigin Studio ships shows once (shippedOnceSlots) shows as often as the placement does, within
          // it (the component the pointer is in, for a drop anywhere in it). Placed in a list's item, it is shown within
          // that item, which the layout's own scope would not tell apart from the others.
          const placed = frame.scope.multiple
            ? frame
            : { ...frame, origin: frame.origin ?? frame, scope: { ...frame.scope, multiple: true, codeSlot: true } };
          const once = shippedOnceSlots(def);
          const inItem = !!(frame.scope.repeats || frame.scope.path?.length || frame.scope.shownIn?.repeats.length);
          const within =
            once.length && !inItem
              ? {
                  ...frame,
                  scope: { ...frame.scope, shownIn: { instances: [...(frame.scope.instances ?? []), n.id], repeats: [], path: [] } }
                }
              : frame;
          for (const slot of Object.keys(n.slots ?? {}))
            for (const c of slotChildren(n, slot)) walk(once.includes(slot) ? within : placed, c);
        }
        break;
      }
      case 'divider':
      case 'icon':
        // Seen by visit.node alone.
        break;
    }
    // An instance hands its id to the definition's root, which reports it there.
    if (ownId && n.kind !== 'instance' && n.kind !== 'repeat' && n.kind !== 'slot') visit.id?.(ownId, reportId);
    visit.done?.(n, frame.scope, reportId);
    if (page) visit.leave?.(n);
    active.delete(key);
  };
  const top: Frame = { tree, scope: { props: {} }, n: 0, defs: new Set() };
  for (const r of visit.roots ?? tree.rootIds) walk(top, r);
}

/** A question and its answer, as an FAQ on a page shows them. */
export interface FaqEntry {
  question: string;
  answer: string;
}

/** The contact facts one contact section shows, as the page writes them. */
export interface BusinessFacts {
  email: string[];
  telephone: string[];
  address: string[];
}

/**
 * A plain text's words as its link is named by them, read as the generator decides whether to link them (markup.ts
 * linkedContent): bound words as they print, stored words as a number or a flattened block list. '' when none show.
 */
const linkWords = (text: unknown, v: unknown) =>
  isBinding(text) ? String(v ?? '').trim() : typeof v === 'number' ? String(v) : plainText(v);

/** Icons a contact method shows beside an address. */
const ADDRESS_ICONS = new Set(['map-pin', 'map-pinned', 'map', 'building', 'building-2', 'house', 'store', 'navigation']);

/** Whether a definition is a catalogue component, or a project copy made from one. */
const isComponent = (def: ComponentDefinition | undefined, componentId: string) =>
  !!def && (def.componentId === componentId || def.provenance?.componentId === componentId);

/** Text as a visitor reads it: rich text (a rich node's string included) as its plain words, any run of whitespace as one space. */
const plainText = (v: unknown, rich = false) =>
  (typeof v === 'string' && !rich ? v : typeof v === 'string' || Array.isArray(v) ? richTextToPlain(toRichText(v)) : '')
    .replace(/\s+/g, ' ')
    .trim();

/** A label that is itself a telephone number, as opposed to words such as "Call reception". */
const phoneLike = (s: string) => /^[+(\d][\d\s().\-/+]*$/.test(s) && (s.match(/\d/g)?.length ?? 0) >= 6;

type Size = (typeof SIZES)[number];

/**
 * The sizes at which layers of styles, weaker first, hide an element, as the stylesheet decides: within a layer a
 * size's own value beats its all-sizes value, and a stronger layer's all-sizes value (a hide, or a layout or display
 * that shows it) beats a weaker layer's values at every size.
 */
function hiddenSizes(layers: Array<ResponsiveStyles | undefined>): Set<Size> {
  const hidden = new Map<Size, boolean>(SIZES.map((z) => [z, false]));
  for (const l of layers) {
    if (!l || typeof l !== 'object') continue;
    const base = l.base && typeof l.base === 'object' ? (l.base as Record<string, unknown>) : undefined;
    if (base?.hidden === true) for (const z of SIZES) hidden.set(z, true);
    else if (showsAt(base)) for (const z of SIZES) hidden.set(z, false);
    // Each size's own rule, after the narrower ones reaching it (Desktop's, on a Wide screen).
    for (const z of SIZES)
      for (const sc of responsiveScopesAt(z)) {
        if (sc === 'base') continue;
        const at = l[sc] as Record<string, unknown> | undefined;
        if (at && typeof at === 'object' && at.hidden === true) hidden.set(z, true);
        else if (showsAt(at)) hidden.set(z, false);
      }
    // A display for a container width shows it there, at every size where this layer does not hide it itself (the
    // stylesheet hides it again after that display where it does): it may be shown, so it is kept.
    if (CONTAINER_SCOPES.some((c) => rangeDisplay(l[c]) === 'shown'))
      for (const z of SIZES) if (displayWinner([l], z) !== 'none') hidden.set(z, false);
  }
  return new Set(SIZES.filter((z) => hidden.get(z)));
}

/** Whether what sits inside every one of these is hidden at every size: each size hidden by one of them at least. */
const hiddenEverySize = (sets: Array<Set<Size>>) => SIZES.every((z) => sets.some((s) => s.has(z)));

/**
 * The sizes at which a design's node is hidden, by itself or one of its ancestors in the design: by the design, the
 * options its placement chose, the placement's styles for that part, or the current item's own. A placement made in
 * the page or inside another design is read the same way; whether that design hides the placement itself is not
 * known here.
 */
function hiddenInDesign(def: ComponentDefinition, nodeId: string, scope: Scope, variants = true): Array<Set<Size>> {
  if (!def.tree) return [];
  const inst = scope.instance;
  const itemId = typeof scope.item?.id === 'string' ? scope.item.id : undefined;
  const out: Array<Set<Size>> = [];
  const seen = new Set<string>();
  for (let id: string | null | undefined = nodeId; id && !seen.has(id); id = findParent(def.tree, id)?.parentId) {
    seen.add(id);
    out.push(ownHiddenInDesign(def, id, scope, variants, inst, itemId));
  }
  return out;
}

/**
 * The sizes at which a design's node is hidden by itself alone (see hiddenInDesign), its ancestors aside: for the
 * current item, or for `itemId` (null: no item's own styles).
 */
function ownHiddenInDesign(
  def: ComponentDefinition,
  id: string,
  scope: Scope,
  variants: boolean,
  inst = scope.instance,
  row?: string | null
): Set<Size> {
  const itemId = row === undefined ? (typeof scope.item?.id === 'string' ? scope.item.id : undefined) : (row ?? undefined);
  const part = Object.entries(def.parts).find(([, p]) => p.nodeId === id)?.[0];
  const own = part && inst ? [inst.overrides?.[part], itemId ? itemStylesOf(def, inst, part, itemId) : undefined] : [];
  return hiddenSizes([
    def.tree?.nodes[id]?.styles,
    ...(variants ? selectedVariantStyles(def, scope.chosen ?? inst?.variants, id) : []),
    ...own
  ]);
}

/**
 * Whether a design's node is surely hidden at every size, by itself or one of its ancestors in the design: hidden
 * both as its own styles and its placement's say and with its variant options read too. Where variants decide it
 * either way (their rules and bound choices are read only roughly here), the part is kept, in doubt, rather than
 * visible words lost.
 */
export function hiddenInDesignEverywhere(def: ComponentDefinition, nodeId: string, scope: Scope): boolean {
  return hiddenEverySize(hiddenInDesign(def, nodeId, scope, false)) && hiddenEverySize(hiddenInDesign(def, nodeId, scope));
}

/**
 * Whether a placement surely hides a code component's part at every size, by its styles for the parts `around` it
 * (outermost first, the part itself last), every part its markup puts around those (a wrapper such as `container` or
 * `intro`, hidden, hides all it holds), and, with `itemId`, that item's own: a code component's markup is all there is
 * to say what is inside what (shared/code-part-nesting.ts).
 */
export function codePartsHidden(def: ComponentDefinition, inst: InstanceNode, around: readonly string[], itemId?: string): boolean {
  return hiddenEverySize(
    withEnclosingParts(def, around).map((part) =>
      hiddenSizes([inst.overrides?.[part], itemId ? itemStylesOf(def, inst, part, itemId) : undefined])
    )
  );
}

/**
 * The images the first section of a page (or an entry's page, `entry`), or the section `root`, renders where its markup
 * loads them eagerly, in the order the page renders them, until `each` returns true. Left out: images authored inside a list, which load
 * lazily (an image the page supplies to a slot a design shows inside its list is not one of those), images inside a
 * code component, whose markup is its own, whatever a component's starting state does not render, and images hidden
 * at every size by themselves or what is around them. `def` is the design the image belongs to (none for the page's).
 * A code placement on the way, outside lists and not hidden at every size, is handed to `code` with the values it is
 * given, in its turn, and also ends the walk when that returns true; the content of its slots is never looked at.
 */
export function firstSectionImages(
  state: ProjectState,
  tree: NodeTree,
  entry: { collectionId: string; entryId: string } | undefined,
  each: (n: GraphNode & { kind: 'image' }, scope: Scope, def: ComponentDefinition | undefined) => boolean,
  code?: (def: ComponentDefinition, props: Record<string, unknown>, scope: Scope) => boolean,
  root: string | undefined = tree.rootIds[0]
): void {
  const first = root;
  if (!first) return;
  let done = false;
  // The sizes each node on the way down hides what renders inside it at, as the page renders it (a design that shows
  // slotted content is on the way), read with and without the options its placement chose: where those decide it,
  // the image counts as shown, as hiddenInDesignEverywhere has it.
  const hiding: Array<[Set<Size>, Set<Size>]> = [];
  const own = (n: GraphNode, scope: Scope, def: ComponentDefinition | undefined): [Set<Size>, Set<Size>] => {
    if (!def) {
      const page = hiddenSizes([n.styles, n.kind === 'instance' ? n.overrides?.root : undefined]);
      return [page, page];
    }
    return [hiddenInDesign(def, n.id, scope, false)[0] ?? new Set(), hiddenInDesign(def, n.id, scope)[0] ?? new Set()];
  };
  const hidden = (k: 0 | 1) => hiddenEverySize(hiding.map((h) => h[k]));
  // A placement of code (or of a definition no longer there), and how many of them the walk is inside.
  const isCode = (n: GraphNode) => n.kind === 'instance' && state.components[n.definitionId]?.kind !== 'managed';
  let inCode = 0;
  // Only content slotted into a list can load eagerly there: a list holding no slot is never walked, however long.
  const slotsUnder = new Map<string, boolean>();
  const holdsSlot = (t: NodeTree, id: string, seen = new Set<string>()): boolean => {
    const n = t.nodes[id];
    if (!n || seen.has(id)) return false;
    seen.add(id);
    if (n.kind === 'slot') return true;
    const kids =
      n.kind === 'element' || n.kind === 'repeat'
        ? n.children
        : n.kind === 'instance'
          ? Object.keys(n.slots ?? {}).flatMap((k) => slotChildren(n, k))
          : [];
    return kids.some((k) => holdsSlot(t, k, seen));
  };
  const listHoldsSlot = (def: ComponentDefinition, id: string) => {
    const key = `${def.id}\n${id}`;
    if (!slotsUnder.has(key)) slotsUnder.set(key, !!def.tree && holdsSlot(def.tree, id));
    return slotsUnder.get(key)!;
  };
  walkRendered(state, tree, {
    roots: [first],
    ...(entry ? { entry } : {}),
    // Code is looked at only by `code`, as one placement: nothing inside it (the content of its slots, which shows where
    // and whether its own markup says) is walked.
    prune: (n, _scope, _reportId, def) =>
      done || inCode > 0 || (!code && isCode(n)) || (n.kind === 'repeat' && (!def || !listHoldsSlot(def, n.id))),
    node: (n, scope, _reportId, _inDef, def) => {
      hiding.push(own(n, scope, def));
      if (isCode(n)) inCode++;
      if (done || n.kind !== 'image' || (scope.repeats ?? 0) > 0 || (hidden(0) && hidden(1))) return;
      done = each(n, scope, def);
    },
    code: (def, props, _reportId, _placement, _n, scope) => {
      if (done || !code || (scope.repeats ?? 0) > 0 || (hidden(0) && hidden(1))) return;
      done = code(def, props, scope);
    },
    done: (n) => {
      hiding.pop();
      if (isCode(n)) inCode--;
    }
  });
}

/**
 * What the shared header and footer show as structured data, each worked out by a function of its own: one made inside
 * structuredContent would share its scope (the state and the page it was asked about), which the cache keeps.
 */
const SHELL_STRUCTURED: Record<ShellPart, (state: ProjectState) => StructuredContent> = {
  header: (s) => structuredIn(s, [s.site.shell.header]),
  footer: (s) => structuredIn(s, [s.site.shell.footer])
};

/**
 * What a page shows that search engines read as structured data: each question and answer of its FAQ sections, in
 * order, but those of one whose placement turns `structuredData` off, and the email addresses, telephone numbers and addresses of each contact section, in its own content and in
 * the shared header and footer it shows. Read as the page renders them (conditions, list items, slot content and the
 * placement's values), from the theme's FAQ and Contact details and project copies of them whose design still has
 * those nodes; what is hidden at every size is left out, as visitors never see it.
 *
 * `tree` is a page, an entry's page as its collection's layout shows it (`entryArticle`), or a collection's archive
 * layout (`archiveLayout`); `shows` says which shared parts it shows, every one for a collection's pages.
 */
export function structuredContent(
  state: ProjectState,
  tree: NodeTree,
  shows: (part: ShellPart) => boolean = () => true,
  shellOf: (part: ShellPart) => StructuredContent = (part) => shellStructuredContent(state, part)
): StructuredContent {
  const shell = (part: ShellPart): StructuredContent => (shows(part) ? shellOf(part) : { faq: [], businesses: [] });
  const parts = [shell('header'), structuredIn(state, [tree]), shell('footer')];
  return { faq: parts.flatMap((p) => p.faq), businesses: parts.flatMap((p) => p.businesses) };
}

/**
 * What the shared header or footer shows as structured data. In a cached run it is read once per state, and a page
 * depends on what they show, not on every edit to them; `structuredContent`'s caller may keep it for a run too.
 */
export function shellStructuredContent(state: ProjectState, part: ShellPart, language?: string): StructuredContent {
  // A part with versions of its own for some languages shows what the version for the page's language has, by default
  // the one pages in the site's language show (src/shared/shell-languages.ts).
  const tree = state.site.shell[part];
  if (shellLanguages(tree).length)
    return structuredIn(state, [shellFor(tree, language ?? siteLanguage(state.site), siteLanguage(state.site))]);
  return derived(state, `structured:${part}`, SHELL_STRUCTURED[part]);
}

/** What `structuredContent` reads from page or shell trees, in their order. */
export interface StructuredContent {
  faq: FaqEntry[];
  businesses: BusinessFacts[];
}

function structuredIn(state: ProjectState, trees: NodeTree[]): StructuredContent {
  const faq: Array<Partial<FaqEntry>> = [];
  const businesses: BusinessFacts[] = [];
  // Each rendering of a placement evaluates its values afresh: that object tells two renderings apart, even where
  // lists inside lists give them the same trail.
  const faqIn = new Map<object, Map<string, Partial<FaqEntry>>>();
  const factsIn = new Map<object, BusinessFacts>();
  const contactFact = (scope: Scope, link: LinkValue | undefined, label: string) => {
    let facts = factsIn.get(scope.props);
    if (!facts) {
      facts = { email: [], telephone: [], address: [] };
      factsIn.set(scope.props, facts);
      businesses.push(facts);
    }
    const target = typeof link?.target === 'string' ? link.target.trim() : '';
    const add = (list: string[], v: string) => v && !list.includes(v) && list.push(v);
    if (link?.type === 'email') add(facts.email, target.split('?')[0]);
    // The number as shown, unless the label is words: then the number it dials.
    else if (link?.type === 'tel') add(facts.telephone, phoneLike(label) ? label : target);
    // An address shown beside an address icon, not words such as "Get directions".
    else if (ADDRESS_ICONS.has(String(scope.item?.icon ?? '')) && /\d|,/.test(label)) add(facts.address, label);
  };
  for (const tree of trees) {
    // The sizes each node on the way down hides what is inside it at, from the outermost one in: page nodes, and the
    // nodes of every design around (a design that wraps an FAQ hides it with its own part), with the options its
    // placement chose. What a placement puts in a slot is walked once however many rows of a design's list show the
    // slot, so a node above the innermost such slot on the way down hides it only as it hides every row (`every`, read
    // only when needed), never by one row's own styles; below it, each row of the content's own lists is walked, and
    // hides by its own. A slot's fallback is the design's own, walked in each row.
    type Hiding = { sizes: Set<Size>; every: () => Set<Size>; slot?: { def: ComponentDefinition; fallback: string[] } };
    const hiding: Hiding[] = [];
    const shown = () => {
      const below = hiding.findLastIndex((h) => h.slot);
      return !hiddenEverySize(hiding.map((h, i) => (i < below ? h.every() : h.sizes)));
    };
    walkRendered(state, tree, {
      // The theme's FAQ and Contact details are code: read through the designs that stand for what they show.
      outline: (def) => (isComponent(def, 'faq.list') || isComponent(def, 'contact.details') ? shippedOutline(state, def) : undefined),
      text: (n, scope, _reportId, inDef, def) => {
        if (!inDef || !def || !isComponent(def, 'faq.list') || (n.id !== 'question' && n.id !== 'answer') || !shown()) return;
        // An FAQ whose drawers are not questions and answers (a syllabus, an itinerary, specifications) says nothing.
        if (scope.props.structuredData === false) return;
        // One entry per item of each rendering: its question and answer render together.
        const byItem = faqIn.get(scope.props) ?? new Map<string, Partial<FaqEntry>>();
        faqIn.set(scope.props, byItem);
        const key = JSON.stringify(scope.path ?? []);
        let entry = byItem.get(key);
        if (!entry) {
          entry = {};
          byItem.set(key, entry);
          faq.push(entry);
        }
        entry[n.id] = plainText(evaluate(n.text, scope), !!n.rich);
      },
      node: (n, scope, _reportId, inDef, def) => {
        // The first node inside a slot that comes from the slot's own fallback: the slot shows it in each row.
        const top = hiding.at(-1);
        if (top?.slot && top.slot.def === def && top.slot.fallback.includes(n.id)) delete top.slot;
        if (!def) {
          const sizes = hiddenSizes([n.styles, n.kind === 'instance' ? n.overrides?.root : undefined]);
          hiding.push({ sizes, every: () => sizes });
        } else {
          const inst = scope.instance;
          const sizes = ownHiddenInDesign(def, n.id, scope, true);
          // A row's node as every row has it: the sizes hidden both without a row's own styles and with each one's.
          let every: Set<Size> | undefined = scope.item ? undefined : sizes;
          const everyRow = () => {
            if (every) return every;
            every = ownHiddenInDesign(def, n.id, scope, true, inst, null);
            const part = Object.entries(def.parts).find(([, p]) => p.nodeId === n.id)?.[0];
            const rows = part && inst ? liveItemStyles(def, inst, part)?.items : undefined;
            for (const id of Object.keys(rows ?? {})) {
              const row = ownHiddenInDesign(def, n.id, scope, true, inst, id);
              every = new Set([...every].filter((z) => row.has(z)));
            }
            return every;
          };
          hiding.push({ sizes, every: everyRow, ...(n.kind === 'slot' ? { slot: { def, fallback: slotFallback(n) } } : {}) });
        }
        if (!inDef || !def || !isComponent(def, 'contact.details') || !shown()) return;
        // A method's value: a design's link, or the theme's own as its outline shows it (a link, or its words alone
        // while it goes nowhere).
        if (n.kind === 'link' && (n.id === 'method-value' || n.id === 'md-value'))
          contactFact(scope, evaluate(n.link, scope) as LinkValue | undefined, plainText(evaluate(n.label, scope)));
        else if (n.kind === 'text' && n.id === 'md-value-text') contactFact(scope, undefined, plainText(evaluate(n.text, scope), !!n.rich));
      },
      done: () => void hiding.pop()
    });
  }
  return {
    faq: faq.filter((e): e is FaqEntry => !!e.question && !!e.answer),
    businesses: businesses.filter((b) => b.email.length || b.telephone.length || b.address.length)
  };
}

/** Contact forms that submit to Netlify under one form name, each where the site shows it. */
export interface FormNameClash {
  name: string;
  forms: Array<{ owner: OwnerRef; nodeId: string }>;
}

/**
 * Contact forms the site shows that send to Netlify Forms under the same form name. Netlify files a site's messages
 * by form name, so theirs would be mixed together in one list. Each published page, the shared header and footer
 * where the website shows them (a published page that does, or any page of a collection), the layout of each
 * collection with a published entry and each archive layout an archive page shows (shownArchiveLayouts) is walked
 * once as it renders: a form repeated in a list counts once per item, and a layout's form, the same on every page it
 * is on, counts once. With `parts`, the forms each of them shows are kept between states (CheckParts).
 */
export function netlifyFormClashes(state: ProjectState, parts?: CheckParts): FormNameClash[] {
  const pages = state.site.pageOrder.flatMap((id) =>
    Object.hasOwn(state.pages, id) && !isDraftPage(state, state.pages[id]) ? [state.pages[id]] : []
  );
  // The collections' pages the website has, read from it as published (drafts left out before addresses are shared out).
  const collections = () => {
    const live = publishedState(state);
    const entries = siteEntries(live);
    return {
      layouts: [...new Set(entries.map((e) => e.collection.settings.id))],
      archives: shownArchiveLayouts(live),
      shown: entries.length > 0 || archivePages(live).length > 0
    };
  };
  const { layouts, archives, shown } = parts ? parts.shared('collectionPagesShown', collections) : collections();
  const trees: Array<{ owner: OwnerRef; tree: NodeTree }> = [
    ...pages.map((p) => ({ owner: { kind: 'page' as const, id: p.id }, tree: p })),
    ...SHELL_PARTS.filter((part) => shown || pages.some((p) => showsPart(p, part))).map((part) => ({
      owner: { kind: 'shell' as const, id: part },
      tree: state.site.shell[part]
    })),
    // A layout's form settings are never an entry's (#1127), so the layout is read once, as stored.
    ...layouts.flatMap((id) => {
      const tree = storedLayout(state, id);
      return tree ? [{ owner: { kind: 'template' as const, id }, tree }] : [];
    }),
    ...archives.map(({ collectionId, tree }) => ({ owner: { kind: 'archive' as const, id: collectionId }, tree }))
  ];
  const byName = new Map<string, FormNameClash['forms']>();
  for (const { owner, tree } of trees)
    for (const [name, form] of parts
      ? parts.tree({ owner, tree, label: '' }, 'netlifyForms', () => netlifyForms(state, owner, tree))
      : netlifyForms(state, owner, tree))
      byName.set(name, [...(byName.get(name) ?? []), form]);
  return [...byName].filter(([, forms]) => forms.length > 1).map(([name, forms]) => ({ name, forms }));
}

/** The Netlify forms one page, header or footer shows, by form name, each time it renders one (netlifyFormClashes). */
function netlifyForms(state: ProjectState, owner: OwnerRef, tree: NodeTree): Array<[string, FormNameClash['forms'][number]]> {
  const out: Array<[string, FormNameClash['forms'][number]]> = [];
  // Content shown through a slot the receiving design renders more than once (inside its list) is walked once;
  // each further rendering shows its forms again.
  const bySlot = new Map<string, Array<[string, FormNameClash['forms'][number]]>>();
  // Forms in a panel a component keeps in the page are in its HTML, where Netlify finds them.
  walkRendered(state, tree, {
    kept: true,
    code: (def, props, reportId, _placement, _n, scope) => {
      const name = netlifyFormName(def, props);
      if (!name) return;
      const form = { owner, nodeId: reportId };
      out.push([name, form]);
      for (const slot of scope.slots ?? []) bySlot.set(slot, [...(bySlot.get(slot) ?? []), [name, form]]);
    },
    again: (slot) => {
      for (const found of bySlot.get(slot) ?? []) out.push(found);
    }
  });
  return out;
}

/**
 * Whether the website shows a code component `test` picks: on a published page, in the shared header or footer where
 * the website shows it (a published page that does, or any page of a collection: its entries and archives always do),
 * at any depth (inside designs, content areas and kept panels), in the layout of a collection with a published
 * entry, or in an archive layout an archive page shows (shownArchiveLayouts), entries or none. A component only
 * installed, or placed only on drafts, is not shown. With
 * `throughCode`, code that places the component itself (a design converted to code) shows it too. With `everyState`, so
 * does a placement a visitor can open: a state that starts another way hides it only until then.
 *
 * `test` is also given the values each placement has: those the website renders, or a placement's own (bindings and
 * all) where a layout is read without its entries; none of them where code places it, which decides its values
 * itself. Asked without any, it says whether some placement of the component could be one.
 */
export function siteShowsCode(state: ProjectState, test: CodeTest, opts: { throughCode?: boolean; everyState?: boolean } = {}): boolean {
  const reached = new Map<string, boolean>();
  const picks: CodeTest = (def, props) =>
    test(def, props) || (!!opts.throughCode && def.kind === 'code' && codeReaches(state, def, test, reached));
  // Nothing installed is one, or leads to one: nothing to look for.
  if (!Object.values(state.components).some((d) => !!d && picks(d))) return false;
  const pages = state.site.pageOrder.flatMap((id) =>
    Object.hasOwn(state.pages, id) && !isDraftPage(state, state.pages[id]) ? [state.pages[id]] : []
  );
  // Entries as the website has them: drafts left out before addresses are shared out.
  const live = publishedState(state);
  const entries = siteEntries(live);
  const collectionPages = entries.length > 0 || archivePages(state).length > 0;
  // Each version of its own a language has only where a published page shows it (src/shared/shell-languages.ts).
  const shell = SHELL_PARTS.flatMap((part) => {
    // The versions the website shows: on its pages, entries and the not-found page (websiteShellMarks).
    const shown = websiteShellMarks(state, part, pages, collectionPages);
    return shellVersions(state, part, pages)
      .filter((v) => shown.has(v.mark))
      .map((v) => v.tree);
  });
  const shows = (s: ProjectState, tree: NodeTree) => {
    let found = false;
    walkRendered(s, tree, {
      kept: true,
      ...(opts.everyState ? { everyState: true } : {}),
      prune: () => found,
      code: (def, props) => {
        if (!found && picks(def, props)) found = true;
      }
    });
    return found;
  };
  if ([...pages, ...shell].some((tree) => shows(state, tree))) return true;
  // A collection's layout counts once an entry is published and the layout places such a component anywhere, whatever
  // its conditions say of each entry: reading every entry's page would cost each one its feeds again, and the tools
  // this decides are offered for the site as a whole (site search reads the index, whichever page shows its box).
  if (
    [...new Set(entries.map((e) => e.collection.settings.id))].some((id) =>
      treePlaces(live, live.collections[id]?.settings?.template, picks)
    )
  )
    return true;
  // So does an archive layout, read the same way: its loop over the page's entries repeats what it places.
  return shownArchiveLayouts(live).some(({ tree }) => treePlaces(live, tree, picks));
}

/**
 * The archive layouts the website shows: each collection's own layout (`archiveTemplate`) while it has an archive page
 * (shared/archives.ts) and that page shows the layout in place of the ready-made cards (hasArchiveLayout). A
 * collection's index is an archive page from the start, so its layout is shown before any entry is published.
 */
export function shownArchiveLayouts(state: ProjectState, archives = archivePages(state)): Array<{ collectionId: string; tree: NodeTree }> {
  return [...new Set(archives.map((p) => p.collectionId))].flatMap((collectionId) => {
    const tree = archiveLayout(state, collectionId);
    return tree ? [{ collectionId, tree }] : [];
  });
}

/** A collection's archive layout, when its archive pages show one in place of the ready-made cards, read as its own. */
export function archiveLayout(state: ProjectState, collectionId: string): NodeTree | undefined {
  const settings = state.collections[collectionId]?.settings;
  if (!settings || !hasArchiveLayout(settings)) return undefined;
  const tree = settings.archiveTemplate!;
  if (!archiveTrees.has(tree)) archiveTrees.set(tree, { collectionId });
  return tree;
}

/** The collection whose archive pages each archive layout read by these checks is, so its lists read it as theirs. */
const archiveTrees = new WeakMap<NodeTree, { collectionId: string }>();

/** What siteShowsCode looks for: a code component, by its definition and the values a placement of it has. */
export type CodeTest = (def: ComponentDefinition, props?: Record<string, unknown>) => boolean;

/** Whether a tree places, anywhere and whatever its conditions, a component `picks` says yes to, or a design that does. */
function treePlaces(state: ProjectState, tree: NodeTree | undefined, picks: CodeTest): boolean {
  const seen = new Set<string>();
  const inside = (nodes: unknown): boolean =>
    !!nodes &&
    typeof nodes === 'object' &&
    Object.values(nodes as Record<string, GraphNode>).some((n) => {
      if (n?.kind !== 'instance' || typeof n.definitionId !== 'string') return false;
      const d = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
      if (!d) return false;
      // Each placement by its own values; what a design holds, once.
      if (picks(d, n.props ?? {})) return true;
      if (seen.has(d.id)) return false;
      seen.add(d.id);
      return d.kind === 'managed' && inside(d.tree?.nodes);
    });
  return inside(tree?.nodes);
}

/**
 * Whether code places, through the files it imports (other code, or designs, as a design converted to code does), a
 * component `test` picks. Each definition is judged once (`memo`), and a definition that leads back to itself leads
 * nowhere new.
 */
export function codeReaches(state: ProjectState, def: ComponentDefinition, test: CodeTest, memo: Map<string, boolean>): boolean {
  const known = memo.get(def.id);
  if (known !== undefined) return known;
  memo.set(def.id, false);
  const seen = new Set<string>([def.id]);
  const inside = (d: ComponentDefinition | undefined, props: Record<string, unknown> = {}): boolean => {
    if (!d) return false;
    if (test(d, props)) return true;
    if (seen.has(d.id)) return false;
    seen.add(d.id);
    if (d.kind === 'code') return codeReaches(state, d, test, memo);
    return Object.values(d.tree?.nodes ?? {}).some(
      (n) =>
        n?.kind === 'instance' &&
        inside(Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined, n.props ?? {})
    );
  };
  const source = typeof def.source === 'string' ? def.source : '';
  const found = Object.values(state.components).some(
    (d) => !!d && d.id !== def.id && source.includes(`/${defFile(d).split('/').pop()}`) && inside(d)
  );
  memo.set(def.id, found);
  return found;
}

/** A content field of a placement: one of its properties, or one field of one item in a list property. */
export interface PlacementField {
  prop: string;
  itemId?: string;
  field?: string;
}

export interface UnlinkedButton {
  /** Node in the page or shell tree (the instance, for buttons inside a component). */
  nodeId: string;
  label: string;
  /** The button's own node in the component definition, for a button inside a component. */
  defNodeId?: string;
  /** For a button inside lists of the placed component's own design: their items, outermost first. */
  itemPath?: string[];
  /** Where the placement's content sets the button's destination. */
  link?: PlacementField;
  /** The label field that decides whether this one button shows at all: clearing it hides only this button. */
  hide?: PlacementField;
}

/**
 * The placement's own field a definition binding reads: directly, for the definition the placement places, or
 * through the bindings that hand it to a component inside that design.
 */
export function placementField(b: unknown, scope: Scope): PlacementField | undefined {
  if (!isBinding(b)) return undefined;
  // A computed list is the pages' rows, whatever it is handed to.
  if ('$prop' in b && scope.feedProps?.has(b.$prop)) return undefined;
  if ('$prop' in b) {
    // One field of an object property is that field of the placement's object.
    const whole = scope.placement ? { prop: b.$prop } : scope.forwarded?.[b.$prop];
    if (b.field === undefined || !whole) return whole;
    return whole.itemId === undefined && whole.field === undefined ? { prop: whole.prop, field: b.field } : undefined;
  }
  const id = scope.item?.id;
  if (!('$item' in b) || !scope.list || typeof id !== 'string' || !id) return undefined;
  const list = scope.placement ? { prop: scope.list } : scope.forwarded?.[scope.list];
  return list && !list.itemId ? { prop: list.prop, itemId: id, field: b.$item } : undefined;
}

/** The schema of a placement's field: a property of the placed component, or a field of its list's items. */
export function fieldSchema(state: ProjectState, tree: NodeTree, placementId: string, f: PlacementField): PropSchema | undefined {
  const inst = tree.nodes[placementId];
  const schema = inst?.kind === 'instance' ? state.components[inst.definitionId]?.properties[f.prop] : undefined;
  if (!f.itemId)
    return f.field !== undefined && schema ? propBindingSchema({ [f.prop]: schema }, { $prop: f.prop, field: f.field }) : schema;
  return schema?.type === 'list' && f.field ? schema.fields[f.field] : undefined;
}

/** What a placement's field holds now: its own value, or its design's default while it has none. */
function placedValue(state: ProjectState, tree: NodeTree, placementId: string, f: PlacementField): unknown {
  const inst = tree.nodes[placementId];
  const schema = inst?.kind === 'instance' ? state.components[inst.definitionId]?.properties[f.prop] : undefined;
  if (inst?.kind !== 'instance' || !schema) return undefined;
  const own: unknown = Object.hasOwn(inst.props, f.prop) ? inst.props[f.prop] : schema.default;
  if (f.itemId) {
    if (schema.type !== 'list' || !f.field) return undefined;
    const items = (Array.isArray(own) ? own : schema.default) as Array<Record<string, unknown>>;
    const item = items.find((it) => it?.id === f.itemId);
    return item && (item[f.field] ?? schema.fields[f.field]?.default);
  }
  if (f.field === undefined) return own;
  if (schema.type !== 'object') return undefined;
  // A field the object has no value for shows the property's own default for it, or the field's (see effectiveProps).
  const v = own as Record<string, unknown> | null | undefined;
  return v?.[f.field] ?? (schema.default as Record<string, unknown> | undefined)?.[f.field] ?? schema.fields[f.field]?.default;
}

/**
 * Where the rich text a node shows (`blocks`) is stored, when writing it back there changes what shows here: the
 * page's own node, or a field of the placement. Nothing for a design's own words, or a collection's rows.
 */
export function richTextStore(
  state: ProjectState,
  tree: NodeTree,
  n: GraphNode & { kind: 'text' },
  scope: Scope,
  placementId: string,
  inDef: boolean,
  blocks: RichText
): ({ kind: 'node' } | ({ kind: 'prop' } & PlacementField)) | undefined {
  // Only the very blocks shown: text stored as a string reads differently once written back as blocks.
  const holds = (v: unknown) => Array.isArray(v) && v.every(isRichBlock) && sameRichText(toRichText(v), blocks);
  if (!inDef) return holds(n.text) ? { kind: 'node' } : undefined;
  const b = n.text;
  // A computed or connected list's rows come from pages or entries, whatever the placement stores.
  if (isBinding(b) && ((!!scope.computed && '$item' in b) || ('$prop' in b && !!scope.fedLists?.has(b.$prop)))) return undefined;
  const f = placementField(b, scope);
  return f && holds(placedValue(state, tree, placementId, f)) ? { kind: 'prop', ...f } : undefined;
}

/** Whether a placement's list field is one a page list fills from the linked page while it is empty. */
function followsPageField(state: ProjectState, tree: NodeTree, placementId: string, f: PlacementField): boolean {
  if (!f.itemId || !f.field) return false;
  const list = fieldSchema(state, tree, placementId, { prop: f.prop });
  return list?.type === 'list' && !!list.pageTeaser && teaserFields(list.pageTeaser).some(([field]) => field === f.field);
}

const sameBinding = (a: unknown, b: unknown) =>
  isBinding(a) &&
  isBinding(b) &&
  ('$prop' in a
    ? '$prop' in b && a.$prop === b.$prop && a.field === b.field
    : '$item' in a
      ? '$item' in b && a.$item === b.$item
      : '$entry' in b && a.$entry === b.$entry);

/** Whether an image node's only condition is its own image: it shows once it has one, and nothing else hides it. */
const hidesWhileEmpty = (n: GraphNode & { kind: 'image' }) =>
  !!n.when && !n.unless && !isComparison(n.when) && sameBinding(n.when, n.image);

/**
 * The option a code placement shows on a variant axis: chosen, or bound to a field the placement has (its default
 * unless that names an option, as the generator writes it). Undefined when it may be any: bound to UI state, which
 * changes while the page is open, or to a field the item lacks, which the generated site reads as nothing, not as a
 * default.
 */
function codeVariant(def: ComponentDefinition, n: InstanceNode, scope: Scope): (axis: string) => string | undefined {
  return (axis) => {
    const v = selectedVariants(def, n.variants)[axis];
    if (typeof v === 'string') return v;
    if (isStateRef(v) || ('$item' in v && !Object.hasOwn(scope.item ?? {}, v.$item))) return undefined;
    const chosen = evaluate(v, scope);
    const a = def.variantAxes?.[axis];
    return typeof chosen === 'string' && a && Object.hasOwn(a.options, chosen) ? chosen : a?.default;
  };
}

/**
 * The buttons another bundled theme's section shows with words and nowhere to go (Foundation's are read through the
 * designs that stand for them, shippedButtonsOutline): each label its markup marks beside a link of its own
 * (labelKeyFor), which the release's source shows only as that button's words (tests/unit/marked-text-source.test.ts),
 * while it has words, its link goes nowhere, and the release's `shownWhen` says the markup renders it. Each found by
 * the placement's link field when the placement holds it.
 */
function bundledButtons(
  state: ProjectState,
  tree: NodeTree,
  def: ComponentDefinition,
  props: Record<string, unknown>,
  reportId: string,
  n: InstanceNode,
  scope: Scope,
  inDef: boolean,
  /** Told each button the markup leaves out only for want of a label, in place of finding the unlinked ones. */
  unlabelled?: (label: PlacementField, link: PlacementField, goes: unknown) => void
): UnlinkedButton[] {
  if (FOUNDATION_PACKS.includes(def.provenance?.pack ?? '') || shippedCode(state, def)) return [];
  const marked = markedText(def);
  if (!marked) return [];
  const out: UnlinkedButton[] = [];
  const variant = codeVariant(def, n, scope);
  const hidden = (parts: readonly string[], itemId?: string) => codePartsHidden(def, n, parts, itemId);
  const handed = (prop: string) => inDef && isBinding(n.props[prop]);
  const linkFor = (schemas: Record<string, PropSchema>, label: string) =>
    Object.keys(schemas).find((k) => schemas[k].type === 'link' && labelKeyFor(k) === label);
  const valueOf = (schemas: Record<string, PropSchema>, values: Record<string, unknown>, k: string) =>
    Object.hasOwn(values, k) ? values[k] : (schemas[k] as { default?: unknown } | undefined)?.default;
  const check = (
    path: string,
    schemas: Record<string, PropSchema>,
    values: Record<string, unknown>,
    label: string,
    link: string,
    field: PlacementField | undefined,
    named: PlacementField | undefined
  ) => {
    const words = valueOf(schemas, values, label);
    const goes = !!resolveLink(valueOf(schemas, values, link) as LinkValue | undefined, { state });
    // Unlinked: words with nowhere to go. Unlabelled: somewhere to go, the words standing in for the empty label.
    if (typeof words !== 'string' || (unlabelled ? words !== SOME_WORDS || !goes : !words.trim() || goes)) return;
    if (!marked.gate(path, { state, props, item: values, variant, hidden, handed })) return;
    if (unlabelled) {
      // Only where the source shows it asks for the label first: other markup may draw a button with no words.
      const asks = new RegExp(`\\{#if(?:\\s|[^}|]*&&)\\s*has\\(\\s*(?:[\\w$]+\\??\\.)?${label}\\s*\\)\\s*(?:&&[^}|]*)?\\}`);
      if (named && field && asks.test(marked.shipped.source ?? '')) unlabelled(named, field, valueOf(schemas, values, link));
      return;
    }
    out.push({ nodeId: reportId, label: words.trim(), ...(field ? { link: field } : {}) });
  };
  const fedList = (key: string) => Object.hasOwn(n.listSources ?? {}, key) || (inDef && fromRow(n.props[key], scope));
  for (const path of marked.paths) {
    const [head, field] = path.split('.');
    const schema = Object.hasOwn(def.properties, head) ? def.properties[head] : undefined;
    if (field === undefined) {
      const link = schema?.type === 'string' ? linkFor(def.properties, head) : undefined;
      const to = link ? (inDef ? placementField(n.props[link], scope) : { prop: link }) : undefined;
      // The field a design hands the link from, an object's or an item's included, as long as it is a link to choose.
      if (link)
        check(
          path,
          def.properties,
          props,
          head,
          link,
          to && !fromRow(n.props[link], scope) && fieldSchema(state, tree, reportId, to)?.type === 'link' ? to : undefined,
          inDef ? placementField(n.props[head], scope) : { prop: head }
        );
      continue;
    }
    if (schema?.type !== 'list' || schema.fields[field]?.type !== 'string' || fedList(head)) continue;
    const link = linkFor(schema.fields, field);
    if (!link) continue;
    const whole = inDef ? placementField(n.props[head], scope) : { prop: head };
    for (const item of Array.isArray(props[head]) ? (props[head] as Array<Record<string, unknown>>) : []) {
      if (!item || typeof item !== 'object') continue;
      const itemId = typeof item.id === 'string' && item.id ? item.id : undefined;
      check(
        path,
        schema.fields,
        item,
        field,
        link,
        whole && !whole.itemId && whole.field === undefined && itemId ? { prop: whole.prop, itemId, field: link } : undefined,
        whole && !whole.itemId && whole.field === undefined && itemId ? { prop: whole.prop, itemId, field } : undefined
      );
    }
  }
  return out;
}

/**
 * Buttons that will render with a label but no destination. The site leaves them out, which is easy to miss in
 * the editor, so they are reported as diagnostics, flagged in the Inspector and listed when the site is exported.
 */
export function unlinkedButtons(state: ProjectState, tree: NodeTree): UnlinkedButton[] {
  const out: UnlinkedButton[] = [];
  // How often each placement field is read by what renders: as a condition (of the button, or of anything around
  // it), as text, as a button label, or by code. Clearing a label something else also reads would change that too.
  const key = (f: PlacementField, placement: string) => JSON.stringify([placement, f.prop, f.itemId ?? null, f.field ?? null]);
  const uses = new Map<string, number>();
  // Slots shown more than once, and the slots each finding is shown through.
  const shownAgain = new Set<string>();
  const through = new Map<UnlinkedButton, string[]>();
  walkRendered(state, tree, {
    // Foundation's sections are code: read through the designs that stand for the buttons their markup shows.
    outline: (def) => shippedButtonsOutline(state, def),
    // Another bundled theme's section is code the walk does not read: its markers say where its buttons are.
    code: (def, props, reportId, _placement, n, scope, inDef) => {
      for (const found of bundledButtons(state, tree, def, props, reportId, n, scope, inDef)) {
        if (scope.slots?.length) through.set(found, scope.slots);
        out.push(found);
      }
    },
    again: (slot) => void shownAgain.add(slot),
    node: (n, scope, reportId, inDef) => {
      if (!inDef) return;
      const reads: unknown[] = [conditionRef(n.when), conditionRef(n.unless)];
      // An accessible name read from the same field would be cleared with it.
      if (n.kind === 'element' || n.kind === 'icon' || n.kind === 'link') reads.push(n.ariaLabel);
      if (n.kind === 'text') reads.push(n.text);
      if (n.kind === 'link') reads.push(n.label);
      if (n.kind === 'instance' && state.components[n.definitionId]?.kind !== 'managed') reads.push(...Object.values(n.props));
      const read = reads.map((b) => placementField(b, scope)).filter((f): f is PlacementField => !!f);
      // A whole object handed on (to code, say) reads every one of its fields.
      const whole = read.flatMap((f) => {
        const schema = !f.itemId && f.field === undefined ? fieldSchema(state, tree, reportId, f) : undefined;
        return schema?.type === 'object' ? Object.keys(schema.fields).map((field) => ({ prop: f.prop, field })) : [];
      });
      const fields = new Set([...read, ...whole].map((f) => key(f, reportId)));
      for (const f of fields) uses.set(f, (uses.get(f) ?? 0) + (scope.multiple ? 2 : 1));
    },
    link: (n, scope, reportId, inDef, ownId, def) => {
      // A collection layout's button goes where each entry's link field says: the layout alone has no destination of
      // its own to miss.
      if (isEntryBinding(n.link)) return;
      const appearance = String(evaluate(n.appearance, scope) ?? '');
      const label = String(evaluate(n.label, scope) ?? '').trim();
      const link = evaluate(n.link, scope) as LinkValue | undefined;
      // A button that changes its component's state is a real button with nowhere to go.
      // So is one that copies text or calls the site's endpoint when clicked (#5392).
      if (
        !BUTTONS.has(appearance) ||
        !label ||
        resolveLink(link, { state }) ||
        stateActionWorks(def, n.stateAction, n.id) ||
        workingClickAction(n)
      )
        return;
      if (!inDef) return void out.push({ nodeId: reportId, label });
      const found: UnlinkedButton = { nodeId: reportId, label };
      // A shipped section's button is a node of the design read for it, which no definition holds: it is found by the
      // placement's field alone, never mistaken for a node of the same ID in a design around it.
      if (def && state.components[def.id] === def) found.defNodeId = n.id;
      if (scope.placement && scope.path?.length) found.itemPath = scope.path;
      const to = placementField(n.link, scope);
      if (to && fieldSchema(state, tree, reportId, to)?.type === 'link') found.link = to;
      // Clearing the label hides the button only when the label is also its condition, is text that may be
      // empty, and belongs to this one rendering (not a label every list item shares).
      const hide = sameBinding(n.when, n.label) ? placementField(n.label, scope) : undefined;
      const repeats = scope.repeats ?? 0;
      // A button carrying an id may be what another link goes to: hiding it would take that target away.
      const own = hide && !scope.multiple && !ownId && (hide.itemId ? repeats === 1 && hide.itemId === scope.occurrence : repeats === 0);
      // A page list's field left empty shows its page's value again, so clearing it hides nothing.
      if (hide && own && fieldSchema(state, tree, reportId, hide)?.type === 'string' && !followsPageField(state, tree, reportId, hide))
        found.hide = hide;
      if (scope.slots?.length) through.set(found, scope.slots);
      out.push(found);
    }
  });
  // ...and only when no other rendered button reads that label.
  for (const b of out)
    if (b.hide && ((uses.get(key(b.hide, b.nodeId)) ?? 0) > 1 || through.get(b)?.some((x) => shownAgain.has(x)))) delete b.hide;
  return out;
}

/** A button with somewhere to go that the site leaves out because its label is empty. */
export interface UnlabelledButton {
  /** Node in the page or shell tree (the instance, for buttons inside a component). */
  nodeId: string;
  /** The placement's field that would hold its words. */
  label: PlacementField;
}

/**
 * Whether a link is still where the component itself starts it. A list's row counts only while the whole row is as one
 * of the component's own rows starts, so a row the author added keeps its own say over a destination a sample uses.
 */
function startsWith(def: ComponentDefinition, props: Record<string, unknown>, at: PlacementField, link: unknown): boolean {
  const schema = Object.hasOwn(def.properties, at.prop) ? def.properties[at.prop] : undefined;
  if (!schema) return false;
  const field = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[at.field!] : undefined);
  if (at.field === undefined) return sameValue(schema.default, link);
  if (schema.type === 'object') return sameValue(field(schema.default) ?? schema.fields[at.field]?.default, link);
  if (schema.type !== 'list') return false;
  if (sameValue(schema.fields[at.field]?.default, link)) return true;
  const rest = (v: unknown) => ({ ...(v as Record<string, unknown>), id: undefined });
  const rows: unknown = props[at.prop] ?? schema.default;
  const row = Array.isArray(rows) ? rows.find((r) => r?.id === at.itemId) : undefined;
  return !!row && Array.isArray(schema.default) && schema.default.some((d) => sameValue(rest(d), rest(row)));
}

/** Stands in for a label while working out what a button would do with one. */
const SOME_WORDS = 'so-label-6845';

const emptyWords = (v: unknown) => typeof v === 'string' && !v.trim();

/** The placement's text fields left empty, each one that could be a button's label. */
function emptyFields(def: ComponentDefinition, props: Record<string, unknown>): PlacementField[] {
  return Object.entries(def.properties).flatMap(([prop, schema]): PlacementField[] => {
    const value: unknown = Object.hasOwn(props, prop) ? props[prop] : schema.default;
    if (schema.type === 'string') return emptyWords(value) ? [{ prop }] : [];
    if (schema.type === 'object') {
      if (!value || typeof value !== 'object') return [];
      return Object.entries(schema.fields)
        .filter(([k, f]) => f.type === 'string' && emptyWords((value as Record<string, unknown>)[k] ?? f.default))
        .map(([field]) => ({ prop, field }));
    }
    if (schema.type !== 'list' || !Array.isArray(value)) return [];
    return value.flatMap((item) =>
      typeof item?.id === 'string' && item.id
        ? Object.entries(schema.fields)
            .filter(([k, f]) => f.type === 'string' && emptyWords(item[k] ?? f.default))
            .map(([field]) => ({ prop, itemId: item.id as string, field }))
        : []
    );
  });
}

/** The placement's values with words in these fields, which share a name: one field, or it in each of a list's rows. */
function withWords(def: ComponentDefinition, props: Record<string, unknown>, fields: PlacementField[]): Record<string, unknown> {
  const [{ prop, field }] = fields;
  const value: unknown = Object.hasOwn(props, prop) ? props[prop] : def.properties[prop].default;
  if (field === undefined) return { ...props, [prop]: SOME_WORDS };
  if (fields[0].itemId === undefined) return { ...props, [prop]: { ...(value as object), [field]: SOME_WORDS } };
  const rows = new Set(fields.map((f) => f.itemId));
  return { ...props, [prop]: (value as Array<{ id?: string }>).map((i) => (rows.has(i?.id) ? { ...i, [field]: SOME_WORDS } : i)) };
}

/**
 * The buttons one node of a page or shell tree would show had they words: each has a destination its author chose and
 * an empty label, which leaves it out of the site with nothing on the page to say why. One still going where the
 * component started it is an optional button nobody has touched, and is left quiet. A button that shows without words
 * (an icon with a name of its own, a standalone button) is not one of them.
 */
export function unlabelledButtonsAt(state: ProjectState, tree: NodeTree, nodeId: string): UnlabelledButton[] {
  const node = Object.hasOwn(tree.nodes, nodeId) ? tree.nodes[nodeId] : undefined;
  if (node?.kind !== 'instance') return [];
  const def = state.components[node.definitionId];
  if (!def) return [];
  const empty = emptyFields(def, node.props);
  if (!empty.length) return [];
  const out: UnlabelledButton[] = [];
  const add = (label: PlacementField, to: PlacementField, link: unknown) => {
    if (startsWith(def, node.props, to, link)) return;
    if (fieldSchema(state, tree, nodeId, label)?.type !== 'string' || fieldSchema(state, tree, nodeId, to)?.type !== 'link') return;
    if (!out.some((b) => sameValue(b.label, label))) out.push({ nodeId, label });
  };
  /**
   * The buttons the node shows with these values: each by the node that draws it, the label field, and where its
   * destination is set. Another bundled theme's section is code the walk does not read: its source says which buttons
   * ask for words, and those are found only where the words stand in for an empty label.
   */
  const shownWith = (props: Record<string, unknown>) => {
    const found: Array<{ by: GraphNode; words: boolean; label: PlacementField; to?: PlacementField; link?: LinkValue }> = [];
    const path: Array<{ n: GraphNode; scope: Scope; def: ComponentDefinition | undefined }> = [];
    const filled = { ...tree, rootIds: [nodeId], nodes: { ...tree.nodes, [nodeId]: { ...node, props: props as InstanceNode['props'] } } };
    walkRendered(state, filled, {
      everyState: true,
      outline: (d) => shippedButtonsOutline(state, d),
      node: (n, scope, _reportId, _inDef, d) => void path.push({ n, scope, def: d }),
      done: () => void path.pop(),
      link: (n, scope, reportId) => {
        const label = placementField(n.label, scope);
        if (reportId !== nodeId || !label || !BUTTONS.has(String(evaluate(n.appearance, scope) ?? ''))) return;
        if (hiddenOnPath(path)) return;
        const link = evaluate(n.link, scope) as LinkValue | undefined;
        found.push({ by: n, words: evaluate(n.label, scope) === SOME_WORDS, label, to: placementField(n.link, scope), link });
      },
      code: (d, values, reportId, _placement, n, scope, inDef) => {
        if (reportId !== nodeId || hiddenOnPath(path)) return;
        bundledButtons(state, filled, d, values, reportId, n, scope, inDef, (label, to, link) =>
          found.push({ by: n, words: true, label, to, link: link as LinkValue })
        );
      }
    });
    return found;
  };
  // The buttons the placement shows as it is: whatever their words, a label is not what they wait for.
  const now = shownWith(node.props);
  // One field name at a time, so words in one never decide what another's button does. A list's rows take theirs
  // together: the walks follow what the component declares, not how many rows the author has.
  const names = new Map<string, PlacementField[]>();
  for (const f of empty) {
    const name = JSON.stringify([f.prop, f.field ?? null]);
    names.set(name, [...(names.get(name) ?? []), f]);
  }
  for (const fields of names.values())
    for (const b of shownWith(withWords(def, node.props, fields))) {
      if (!b.words || !b.to || !fields.some((f) => sameValue(f, b.label)) || !resolveLink(b.link, { state })) continue;
      if (!now.some((n) => n.by === b.by && sameValue(n.label, b.label) && sameValue(n.to, b.to))) add(b.label, b.to, b.link);
    }
  return out;
}

/**
 * The published pages with nothing on them, in site order: no content at all, or only empty containers and content
 * hidden at every size. Visitors see such a page as its header and footer, or as nothing. A container with a
 * background image shows its picture, and anything else shown on a page counts as content, whatever it renders: what
 * a placed section has to show is emptySections' to say.
 */
export function blankPages(state: ProjectState): PageDoc[] {
  // Background layers at some size: an empty stack (a reset) shows nothing.
  const paintsBackground = (styles: Record<string, Record<string, unknown> | undefined> | undefined) =>
    Object.values(styles ?? {}).some(
      (p) => !!p && (backgroundAssetIds(p.backgroundImage).length > 0 || backgroundPaints(p.backgroundImage).length > 0)
    );
  // `seen` ends the walk of a damaged document whose container holds itself, which validation reports.
  const blank = (page: PageDoc, id: string, seen: Set<string>): boolean => {
    const n = Object.hasOwn(page.nodes, id) ? page.nodes[id] : undefined;
    if (!n || seen.has(id) || hiddenEverywhere(n.styles, n.kind === 'instance' ? n.overrides?.root : undefined)) return true;
    seen.add(id);
    return n.kind === 'element' && !paintsBackground(n.styles) && (n.children ?? []).every((c) => blank(page, c, seen));
  };
  return state.site.pageOrder.flatMap((id) => {
    const page = Object.hasOwn(state.pages, id) ? state.pages[id] : undefined;
    return page && !isDraftPage(state, page) && page.rootIds.every((r) => blank(page, r, new Set())) ? [page] : [];
  });
}

/**
 * Whether what a walk reached through `path` (the nodes on the way down, outermost first, each with its scope and the
 * definition it belongs to) is hidden at every size: by its own styles, a part around it, or its placement's.
 */
function hiddenOnPath(path: ReadonlyArray<{ n: GraphNode; scope: Scope; def: ComponentDefinition | undefined }>): boolean {
  const sizes = (variants: boolean) =>
    path.map(({ n, scope, def }) =>
      def
        ? (hiddenInDesign(def, n.id, scope, variants)[0] ?? new Set<Size>())
        : hiddenSizes([n.styles, n.kind === 'instance' ? n.overrides?.root : undefined])
    );
  return hiddenEverySize(sizes(false)) && hiddenEverySize(sizes(true));
}

export interface EmptySection {
  /** Node in the page or shell tree (the outermost placement, for a section inside a component's design). */
  nodeId: string;
  /** The placement that has nothing to show: `nodeId`, or the one inside that placement's design. */
  placementId: string;
  /** What the placement is called, such as “Gallery”. */
  name: string;
  /** The heading it shows, as visitors read it; empty when it shows none. */
  heading: string;
  /** What it has none of, such as “images” or “a video”. */
  what: string;
  /** What fills it, as the start of a sentence: “Choose its images from Assets”. */
  fix: string;
  /**
   * A Map whose settings name a place it can't show: Project health's MAP_PLACE_UNSUPPORTED already says which setting
   * and why, so it leaves this one out (#4048). The export notes still name the section.
   */
  placeUnsupported?: true;
}

/**
 * The list a design shows its content in: a `collapseEmpty` element holding a repeat of one of its list properties,
 * reached from its roots through plain elements (not inside another list or component). Null for a design with none,
 * such as a text section or one whose only optional part is a button.
 */
function contentListOf(def: ComponentDefinition, outlined = false): { prop: string; schema: Extract<PropSchema, { type: 'list' }> } | null {
  const tree = def.tree;
  if (def.kind !== 'managed' || !tree) return null;
  const seen = new Set<string>();
  const find = (id: string): { prop: string; schema: Extract<PropSchema, { type: 'list' }> } | null => {
    const n = tree.nodes[id];
    if (!n || n.kind !== 'element' || seen.has(id)) return null;
    seen.add(id);
    if (n.collapseEmpty || outlined)
      for (const c of n.children) {
        const r = tree.nodes[c];
        const prop = r?.kind === 'repeat' ? repeatProp(r) : undefined;
        const schema = prop !== undefined && Object.hasOwn(def.properties, prop) ? def.properties[prop] : undefined;
        if (prop !== undefined && schema?.type === 'list') return { prop, schema };
      }
    for (const c of n.children) {
      const found = find(c);
      if (found) return found;
    }
    return null;
  };
  for (const r of tree.rootIds) {
    const found = find(r);
    if (found) return found;
  }
  return null;
}

/**
 * Foundation's sections whose markup shows nothing outside their list but the words and links their shipped outline
 * keeps (generator/shipped-outlines.ts), so the outline says whether they show visitors anything. A section with a
 * picture, body text, form or control of its own outside the list is left out: its outline cannot see those.
 */
const LIST_SECTIONS: ReadonlySet<string> = new Set([
  'media.gallery',
  'media.carousel',
  'logos.strip',
  'content.pages',
  'blog.featured',
  'blog.posts',
  'features.grid',
  'features.alternating',
  'tabs.showcase',
  'content.steps',
  'content.steps-media',
  'testimonials.grid',
  'team.grid',
  'pricing.plans',
  'faq.list',
  'contact.details'
]);

/** Of those, the ones whose list is of pictures chosen from Assets; another's pictures are part of an item (a person's portrait). */
const PICTURE_SECTIONS: ReadonlySet<string> = new Set(['media.gallery', 'media.carousel']);

/**
 * A row an outline shows nothing of in words that still shows visitors something, by component ID: the row's node and
 * the picture it shows. A logo strip's logo is a picture, which its outline leaves out.
 */
const PICTURE_ROWS: Readonly<Record<string, { node: string; field: string }>> = { 'logos.strip': { node: 'md-logo', field: 'logo' } };

/**
 * What fills a feed whose collection has entries ready but no pages for them, which every entry feed needs (#6499), for
 * a finding about its section being empty; undefined when that is not why, or the collection is read from elsewhere.
 */
function pagesOffFix(
  state: ProjectState,
  def: ComponentDefinition,
  props: Record<string, unknown>,
  entry?: { collectionId: string; entryId: string }
): string | undefined {
  if (isBinding(props.collection)) return undefined;
  const collection = feedCollection(state, entryQuery(def.properties, props), entry ? { entry } : {});
  if (!collection || !entriesLackPages(collection)) return undefined;
  return `The entries in ${collection.settings.name} have no pages of their own, and it shows only entries that have one: turn on “A page for each entry” in Collection settings, show them in a section whose list shows a collection instead`;
}

/**
 * What brings back a feed's pinned entry that cannot show (see pinState), for a finding about its section being empty;
 * undefined when it pins none, or one that shows.
 */
function pinFix(
  state: ProjectState,
  def: ComponentDefinition,
  props: Record<string, unknown>,
  entry?: { collectionId: string; entryId: string }
): string | undefined {
  const query = entryQuery(def.properties, props);
  const why = pinState(state, query, entry ? { entry } : {});
  if (why === 'none' || why === 'shown') return undefined;
  const found = query.entry ? findEntry(state, query.entry)?.entry : undefined;
  const pinned = found?.title ? `Its pinned entry, “${found.title}”,` : 'Its pinned entry';
  // Without entry pages no other pin can show either, nor the automatic choice; a pin that could not show with them is
  // named as well.
  const pagesOff = why === 'elsewhere' ? undefined : pagesOffFix(state, def, props, entry);
  if (why === 'scheduled') {
    const due = scheduledMoment(found?.publishAt, state.site.language);
    if (pagesOff) return `${pinned} is scheduled for ${due}. ${pagesOff}`;
    return entry && found && pinnedAlone(state, entry.collectionId, found.id)
      ? `${pinned} is scheduled for ${due}, but no other entry will have a page to show it on by then, and its own page leaves it out: publish another entry`
      : `${pinned} is scheduled for ${due}, and the first publish after that includes it: to fill the section sooner, pin another or set it back to Automatic`;
  }
  const reason = {
    missing: 'no longer exists',
    elsewhere: 'is in another collection',
    draft: 'is a draft',
    unlisted: 'has no page on the site',
    here: 'is the entry this page shows'
  }[why];
  if (pagesOff) return why === 'unlisted' ? pagesOff : `${pinned} ${reason}. ${pagesOff}`;
  return `${pinned} ${reason}: ${why === 'draft' ? 'publish it, pin another' : 'pin another'} or set it back to Automatic`;
}

/** What a feed calls its choice to leave out what the sections above it list (#5748). */
function skipLabel(def: ComponentDefinition): string {
  const prop = Object.hasOwn(def.properties, SKIP_SHOWN_PROP) ? def.properties[SKIP_SHOWN_PROP] : undefined;
  const label: unknown = prop?.label;
  return typeof label === 'string' && label.trim() ? label.trim() : 'Leave out entries shown above';
}

/** What a feed calls the one entry it leaves out by its link (#6717). */
function leaveOutLabel(def: ComponentDefinition): string {
  const prop = Object.hasOwn(def.properties, LEAVE_OUT_PROP) ? def.properties[LEAVE_OUT_PROP] : undefined;
  const label: unknown = prop?.label;
  return typeof label === 'string' && label.trim() ? label.trim() : 'Leave out this entry';
}

/** What fills a design's content list, for a finding about it being empty. */
function listFix(
  state: ProjectState,
  n: GraphNode & { kind: 'instance' },
  prop: string,
  schema: Extract<PropSchema, { type: 'list' }>,
  pictures = true,
  entry?: { collectionId: string; entryId: string },
  tree?: NodeTree
): { what: string; fix: string } {
  const what = ((typeof schema.label === 'string' && schema.label.trim()) || 'items').toLowerCase();
  if (n.listSources && Object.hasOwn(n.listSources, prop))
    return { what: 'entries', fix: 'Add entries to the collection it shows, or show another one' };
  const def = schema.feed === 'entries' ? state.components[n.definitionId] : undefined;
  const unshown = def ? (pinFix(state, def, n.props, entry) ?? pagesOffFix(state, def, n.props, entry)) : undefined;
  if (unshown) return { what, fix: unshown };
  // The only entries it could show are the one it leaves out by its link (#6717), as it is placed and as many as the
  // list holds: clearing it brings one back only when no section above it lists that entry too.
  if (def) {
    const at = entry ? { entry } : {};
    const limit = feedLimit(schema);
    const max = Number.isFinite(limit) ? limit : undefined;
    const base = entryQuery(def.properties, n.props);
    const placed = tree && Object.hasOwn(tree.nodes, n.id) && tree.nodes[n.id] === n ? placedQuery(state, tree, n.id, base, at) : base;
    if (
      placed.leaveOut &&
      !listedEntries(state, placed, at, max).entries.length &&
      listedEntries(state, { ...placed, leaveOut: undefined }, at, max).entries.length
    ) {
      const title = findEntry(state, placed.leaveOut)?.entry.title;
      const named = typeof title === 'string' && title.trim() ? `, “${title.trim()}”,` : '';
      // One it must leave out (a required link) can only be changed to another.
      const required =
        def.properties[LEAVE_OUT_PROP]?.required === true ||
        propRuleState(def, { props: n.props, variants: n.variants }).requiredByRule(LEAVE_OUT_PROP) === true;
      const change = required ? 'choose another entry for' : 'clear';
      return {
        what,
        fix: `The only entry it could show${named} is the one it leaves out: ${change} ${leaveOutLabel(def)}, or publish another entry`
      };
    }
  }
  // Every entry it could show is one a section above it lists, which it leaves out (#5748).
  if (def && tree && Object.hasOwn(tree.nodes, n.id) && tree.nodes[n.id] === n) {
    const query = entryQuery(def.properties, n.props);
    if (
      placedQuery(state, tree, n.id, query, entry ? { entry } : {}).except?.length &&
      listedEntries(state, query, entry ? { entry } : {}).entries.length
    )
      return {
        what,
        fix: `Every entry it could show is listed by a section above it: turn off ${skipLabel(def)}, or publish another entry`
      };
  }
  if (schema.feed) return { what, fix: `It fills itself from the site’s ${what}: add some` };
  if (schema.pageTeaser) return { what, fix: 'Choose the pages it links to' };
  if (pictures && Object.values(schema.fields).some((f) => f.type === 'image')) return { what, fix: `Choose its ${what} from Assets` };
  return { what, fix: `Add its ${what}` };
}

/**
 * Sections a visitor sees with nothing under their heading: a design whose content list (see contentListOf) shows no
 * item in this placement, with nothing but text rendered around it, and a Video section with no video it can play.
 * The site still publishes their heading, so Project health and the export notes name each one. What a visitor never
 * sees (a placement hidden at every size, or left out by a condition) is not reported, and each placement is named
 * once however often a design shows it.
 */
export function emptySections(state: ProjectState, tree: NodeTree, entry?: { collectionId: string; entryId: string }): EmptySection[] {
  // A video section's video, when it is one its player can play.
  const plays = (v: unknown) => checkVideoValue(v, state.assets.assets).status === 'ok';
  const out: EmptySection[] = [];
  const reported = new Set<string>();
  const lists = new Map<string, ReturnType<typeof contentListOf>>();
  // A shipped Foundation section that is its heading over one list is walked as the design its markup stands for.
  const outlines = new Set<ComponentDefinition>();
  const outline = (def: ComponentDefinition) => {
    const o = LIST_SECTIONS.has(def.componentId) ? shippedOutline(state, def) : undefined;
    if (o) outlines.add(o);
    return o;
  };
  const listOf = (def: ComponentDefinition) => {
    if (lists.has(def.id)) return lists.get(def.id)!;
    const outlined = def.kind === 'code' ? outline(def) : undefined;
    return lists.set(def.id, outlined ? contentListOf(outlined, true) : contentListOf(def)).get(def.id)!;
  };
  // The nodes on the way down, whose styles decide whether what is inside them shows at any size (see
  // firstSectionImages): read only where a section may be reported, so a page with none pays nothing for them.
  const path: Array<{ n: GraphNode; scope: Scope; def: ComponentDefinition | undefined }> = [];
  const hidden = () => hiddenOnPath(path);
  // The placements being walked that may have nothing to show, innermost last, until something they render says otherwise.
  const open: Array<{
    found: EmptySection;
    filled: boolean;
    instance: GraphNode;
    read: boolean;
    connected: string | undefined;
    connectedNeeds: string | undefined;
    slots: number;
  }> = [];
  const filled = () => open.forEach((o) => (o.filled = true));
  const report = (found: EmptySection) => {
    const key = `${found.nodeId}|${found.placementId}`;
    if (reported.has(key)) return;
    reported.add(key);
    out.push(found);
  };
  walkRendered(state, tree, {
    ...(entry ? { entry } : {}),
    // A panel a visitor can open (a tab not chosen at first) shows its sections too.
    everyState: true,
    outline,
    node: (n, scope, reportId, _inDef, def) => {
      path.push({ n, scope, def });
      const last = open[open.length - 1];
      if (last && !last.read && scope.instance === last.instance) {
        // The placement's heading, from its values as the walk reads them inside its design.
        last.read = true;
        last.found.heading = plainText(scope.props.heading);
        // A list connected to a collection shows a card per entry: the check reads its rows before the site fills in
        // what a card takes from the page it links to, so a row is content once it has what its card needs to show at
        // all (a page list's card, its page).
        const rows = last.connected === undefined ? undefined : scope.props[last.connected];
        const needs = last.connectedNeeds;
        if (
          Array.isArray(rows) &&
          rows.some((r) => !needs || (r && typeof r === 'object' && shown((r as Record<string, unknown>)[needs], state)))
        )
          last.filled = true;
      }
      // Code is judged by what its own markup shows (see `code`).
      const code = n.kind === 'instance' && state.components[n.definitionId]?.kind !== 'managed';
      // What is shown through a slot of the placement (from the page, or the design around it), a list's row whatever it
      // holds, and pictures and links wherever they are, are content. Text outside a list is the heading and introduction.
      // A section's markup read through its outline shows a link only with words and somewhere to go, and pictures the
      // outline leaves out.
      const outlined = !!def && outlines.has(def);
      const link = n.kind === 'link' && (!outlined || (!!plainText(evaluate(n.label, scope)) && shown(evaluate(n.link, scope), state)));
      const row = outlined && scope.item && Object.hasOwn(PICTURE_ROWS, def.componentId) ? PICTURE_ROWS[def.componentId] : undefined;
      const picture = !!row && row.node === n.id && shown(scope.item?.[row.field], state);
      const content = n.kind !== 'element' && n.kind !== 'repeat' && n.kind !== 'slot';
      if (!code && ((scope.item && content) || n.kind === 'image' || link || picture)) filled();
      // Shown through a slot of a placement, it is content of that placement and of every one around it, though not of a
      // section placed in that slot (whose own heading this may be).
      else if (!code && content) for (const o of open) if ((scope.slots?.length ?? 0) > o.slots) o.filled = true;
      if (n.kind !== 'instance') return;
      const placed = state.components[n.definitionId];
      const list = placed ? listOf(placed) : null;
      if (!placed || !list || hidden()) return;
      const { what, fix } = listFix(
        state,
        n,
        list.prop,
        list.schema,
        placed.kind !== 'code' || PICTURE_SECTIONS.has(placed.componentId),
        entry,
        tree
      );
      const connected = n.listSources && Object.hasOwn(n.listSources, list.prop) ? list.prop : undefined;
      const connectedNeeds = connected === undefined ? undefined : list.schema.pageTeaser?.link;
      open.push({
        found: { nodeId: reportId, placementId: n.id, name: displayName(state, n), heading: '', what, fix },
        filled: false,
        instance: n,
        read: false,
        connected,
        connectedNeeds,
        slots: scope.slots?.length ?? 0
      });
    },
    code: (def, props, reportId, _placement, n) => {
      // The theme's Video section shows its heading and no player while it has no video its player can play.
      if (isComponent(def, 'media.video') && !plays(props.url)) {
        if (!hidden())
          report({
            nodeId: reportId,
            placementId: n.id,
            name: displayName(state, n),
            heading: plainText(props.heading),
            what: 'video',
            fix: 'Choose a video from Assets, or paste the address of one'
          });
        return;
      }
      // The Map and Embed sections likewise, while they name no place or no content they can show.
      const mapCheck = isComponent(def, 'media.map') ? checkMap(props) : undefined;
      if (mapCheck && mapCheck.status !== 'ok') {
        if (!hidden())
          report({
            nodeId: reportId,
            placementId: n.id,
            name: displayName(state, n),
            heading: plainText(props.heading),
            what: 'map',
            fix:
              props.provider === 'google'
                ? 'Enter the address of the place, or paste a link to it from Google Maps'
                : 'Paste a link to the place from a map, or its latitude and longitude',
            ...(mapCheck.status === 'unsupported' ? { placeUnsupported: true as const } : {})
          });
        return;
      }
      // The Audio player shows its heading and no player while it has no recording it can play (#1945).
      if (isComponent(def, 'media.audio') && !resolveAudio(props.audio, { state })) {
        if (!hidden())
          report({
            nodeId: reportId,
            placementId: n.id,
            name: displayName(state, n),
            heading: plainText(props.heading),
            what: 'recording',
            fix: 'Choose a recording from Assets, or paste the https:// address of one'
          });
        return;
      }
      if (isComponent(def, 'media.embed') && !parseEmbedUrl(props.url)) {
        if (!hidden())
          report({
            nodeId: reportId,
            placementId: n.id,
            name: displayName(state, n),
            heading: plainText(props.heading),
            what: 'embedded content',
            fix: 'Paste the address or embed code of the content'
          });
        return;
      }
      // The Menu / price list is its heading over the items its code groups, so it is read as that code reads them (#2283).
      if (isMenuSection(def) && !menuSection(def, props, n).groups.some((g) => g.items.length)) {
        const list = def.properties.items;
        if (!hidden() && list?.type === 'list')
          report({
            nodeId: reportId,
            placementId: n.id,
            name: displayName(state, n),
            heading: plainText(props.heading),
            ...listFix(state, n, 'items', list, false, entry)
          });
        return;
      }
      // The Schedule is its heading over the items its code lists by day, so it is read as that code reads them (#4206).
      if (isScheduleSection(def) && !scheduleSection(def, props, n).days.some((d) => d.items.length)) {
        const list = def.properties.items;
        if (!hidden() && list?.type === 'list')
          report({
            nodeId: reportId,
            placementId: n.id,
            name: displayName(state, n),
            heading: plainText(props.heading),
            ...listFix(state, n, 'items', list, false, entry)
          });
        return;
      }
      // A Compact video, map or embed with nothing to load shows nothing, caption and tone box included (#4676); any other
      // code shows what its own markup says.
      if (isComponent(def, 'block.video') && !plays(props.url)) return;
      if (isComponent(def, 'block.map') && !readMap(props)) return;
      if (isComponent(def, 'block.embed') && !parseEmbedUrl(props.url)) return;
      if (
        isComponent(def, 'block.audio') &&
        !resolveAudio(props.audio, { state }) &&
        !plainText(props.title) &&
        !plainText(props.artist) &&
        !shown(props.transcript, state)
      )
        return;
      filled();
    },
    done: (n) => {
      path.pop();
      const last = open[open.length - 1];
      if (n.kind !== 'instance' || last?.instance !== n) return;
      open.pop();
      if (!last.filled) report(last.found);
    }
  });
  return out;
}

/**
 * The feeds placed in a collection's entry or archive layout whose pinned entry cannot show on any of its pages (a
 * draft, one removed, one of another collection), each as an empty section: a layout is checked without the values of
 * the entries it shows (see emptySections), but a pin it holds is the same on every page. A feed that reads what it
 * shows from each entry, or that visitors never see at any size, is not reported.
 */
export function layoutPinProblems(state: ProjectState, tree: NodeTree, entry?: { collectionId: string; entryId: string }): EmptySection[] {
  const out: EmptySection[] = [];
  const hidden = (id: string) => {
    const path: Array<{ n: GraphNode; scope: Scope; def: undefined }> = [];
    for (let at: string | null = id; at && Object.hasOwn(tree.nodes, at); at = findParent(tree, at)?.parentId ?? null)
      path.unshift({ n: tree.nodes[at], scope: {} as Scope, def: undefined });
    return hiddenOnPath(path);
  };
  for (const n of Object.values(tree.nodes)) {
    const def = n.kind === 'instance' ? state.components[n.definitionId] : undefined;
    if (n.kind !== 'instance' || !def || !listsEntries(def) || hidden(n.id)) continue;
    // An entry left out by a link read from each entry changes nothing about a pin, which shows whatever it says (#6717).
    if (ENTRY_QUERY_PROPS.some((k) => k !== LEAVE_OUT_PROP && isBinding(n.props[k]))) continue;
    const fix = pinFix(state, def, n.props, entry);
    const list = Object.values(def.properties).find((p) => p.type === 'list' && p.feed);
    if (fix)
      out.push({
        nodeId: n.id,
        placementId: n.id,
        name: displayName(state, n),
        heading: plainText(n.props.heading),
        what: ((typeof list?.label === 'string' && list.label.trim()) || 'entries').toLowerCase(),
        fix
      });
  }
  return out;
}

/** What Project health says of an empty section, after where it is: what it lacks, and what to do. */
export function emptySectionMessage(e: EmptySection): string {
  return `the ${e.name}${e.heading ? ` “${e.heading}”` : ''} has no ${e.what} to show visitors. ${e.fix}, or remove the section.`;
}

/** A link, button or card a tree renders with no accessible name: nothing a screen reader can say for it. */
export interface UnnamedControl {
  /** Node in the page or shell tree (the outermost placement, for one inside a component's design). */
  nodeId: string;
  what: 'link' | 'button' | 'card';
  /** Tells apart the controls of one placement: the design's node and the list items it is rendered for. */
  key: string;
}

/**
 * A video, map or embed a tree renders that visitors cannot use: a video or embed with no title for screen readers or
 * no address it can show, or a map whose settings name no place.
 */
export interface VideoProblem {
  nodeId: string;
  /** Tells apart the videos of one placement: the placements from the tree down to the video's, with their list items. */
  key: string;
  name: string;
  kind: 'video' | 'map' | 'embed';
  problem: 'title' | 'url' | 'place';
  message: string;
}

/** Text as an accessible name reads it: a string's or rich text's words, any run of whitespace as one space. */
const nameText = (v: unknown) => (typeof v === 'number' ? String(v) : plainText(v)).trim();

/**
 * What a page or shell tree renders that screen readers cannot use: links, buttons and whole-card links with nothing to
 * name them (no words, no described picture inside, no accessible name of their own), and videos with no title or no
 * address their player can play, caption or not. What visitors never meet is left out: content hidden at every size,
 * or that a condition leaves out. Panels a visitor can open count. Code shows what its own markup says, so the links
 * and cards inside it are not judged, and neither is a card around it.
 */
export function accessibilityProblems(
  state: ProjectState,
  owner: OwnerRef,
  tree: NodeTree,
  broken: ReadonlySet<string> = new Set()
): { controls: UnnamedControl[]; videos: VideoProblem[] } {
  const controls: UnnamedControl[] = [];
  const videos: VideoProblem[] = [];
  const at = (n: GraphNode, scope: Scope) => `${scope.trail ?? ''}:${n.id}:${(scope.path ?? []).join('/')}`;
  // The nodes on the way down, whose styles decide whether what is inside them shows at any size (see hiddenOnPath).
  const path: Array<{ n: GraphNode; scope: Scope; def: ComponentDefinition | undefined }> = [];
  const hidden = () => hiddenOnPath(path);
  // The cards being walked, innermost last, until something inside them names them.
  const cards: Array<{ n: GraphNode; scope: Scope; reportId: string; named: boolean }> = [];
  // The slots whose content has words of its own: shown again by a second slot, it names the cards around that one,
  // where that one is not hidden.
  const naming = new Set<string>();
  const named = () => cards.forEach((c) => (c.named = true));
  walkRendered(state, tree, {
    everyState: true,
    again: (slot) => {
      if (naming.has(slot) && cards.length && !hidden()) named();
    },
    node: (n, scope, reportId, inDef, def) => {
      path.push({ n, scope, def });
      if (cards.length || scope.slots?.length) {
        let names = false;
        if (n.kind === 'text') names = !!nameText(evaluate(n.text, scope));
        if (n.kind === 'icon') names = !!nameText(evaluate(n.ariaLabel, scope));
        if (n.kind === 'image') {
          const img = evaluate(n.image, scope) as Partial<ImageValue> | null | undefined;
          // A described picture names the card it is in, and so does what it stands for (said as hidden text when it is
          // decorative); a decorative picture's own description is never said, nor is the description of an empty slot.
          names = !!((img && img.assetId && !img.decorative && nameText(img.alt)) || nameText(evaluate(n.fallbackAlt, scope)));
        }
        // A link or button inside a card is a problem of its own (CARD_LINK_INTERACTIVE), and has words of its own.
        if (n.kind === 'link') names = !!(nameText(evaluate(n.label, scope)) || nameText(evaluate(n.ariaLabel, scope)));
        // Code says what its own markup says: whatever it shows may name the card.
        if (n.kind === 'instance' && state.components[n.definitionId]?.kind !== 'managed') names = true;
        // What is hidden at every size names nothing: an accessible name leaves out what is not displayed. Content of a
        // slot names wherever it is shown again unless its own styles hide it.
        if (names && !hiddenEverywhere(n.styles, n.kind === 'instance' ? n.overrides?.root : undefined))
          for (const slot of scope.slots ?? []) naming.add(slot);
        if (names && cards.length && !hidden()) named();
      }
      if (n.kind !== 'element' || n.link === undefined) return;
      // A card links the whole container. One with an action follows its destination only while that action is `link`.
      if (n.action !== undefined && n.action !== null && (!actionWraps(n) || evaluate(n.action, scope) !== 'link')) return;
      // A card with a link or control inside renders as its plain container (CARD_LINK_INTERACTIVE says so).
      if (broken.has(cardKey({ owner: inDef && def ? { kind: 'component', id: def.id } : owner, cardId: n.id }))) return;
      const link = evaluate(n.link, scope) as LinkValue | undefined;
      if (!resolveLink(link, { state }) || hidden()) return;
      cards.push({ n, scope, reportId, named: !!nameText(evaluate(n.ariaLabel, scope)) });
    },
    done: (n) => {
      path.pop();
      const card = cards[cards.length - 1];
      if (card?.n !== n) return;
      cards.pop();
      if (!card.named) controls.push({ nodeId: card.reportId, what: 'card', key: at(n, card.scope) });
    },
    link: (n, scope, reportId, _inDef, _ownId, def) => {
      if (nameText(evaluate(n.label, scope)) || nameText(evaluate(n.ariaLabel, scope))) return;
      const link = evaluate(n.link, scope) as LinkValue | undefined;
      const goes = !!resolveLink(link, { state });
      // A button that changes its component's state renders as a real button with nowhere to go. One choosing an option
      // of a choice says that option's name when it has no words of its own (see choiceLabel).
      const action = n.stateAction;
      const control = !goes && (stateActionWorks(def, action, n.id) || !!workingClickAction(n));
      if ((!goes && !control) || (control && action?.op === 'set' && typeof action.value === 'string') || hidden()) return;
      controls.push({ nodeId: reportId, what: control ? 'button' : 'link', key: at(n, scope) });
    },
    code: (def, props, reportId, placement, n) => {
      if (hidden()) return;
      const name = displayName(state, n);
      if (isComponent(def, 'media.video') || isComponent(def, 'block.video')) {
        const notes = videoFieldNotes(props, state.assets.assets);
        if (notes.url?.error)
          videos.push({ nodeId: reportId, key: placement, name, kind: 'video', problem: 'url', message: notes.url.error });
        if (notes.title?.error)
          videos.push({ nodeId: reportId, key: placement, name, kind: 'video', problem: 'title', message: notes.title.error });
      } else if (isComponent(def, 'media.embed') || isComponent(def, 'block.embed')) {
        const notes = embedFieldNotes(props);
        if (notes.url?.error)
          videos.push({ nodeId: reportId, key: placement, name, kind: 'embed', problem: 'url', message: notes.url.error });
        if (notes.title?.error)
          videos.push({ nodeId: reportId, key: placement, name, kind: 'embed', problem: 'title', message: notes.title.error });
      } else if (isComponent(def, 'media.map') || isComponent(def, 'block.map')) {
        const error = Object.values(mapFieldNotes(props)).find((note) => note?.error)?.error;
        if (error) videos.push({ nodeId: reportId, key: placement, name, kind: 'map', problem: 'place', message: error });
      }
    }
  });
  return { controls, videos };
}

/**
 * The code components a tree shows, each at the element of the tree that shows it (#4555). One placed in a collection
 * loop counts wherever the loop is, whatever its rows hold today: a health check does not work out every page's rows.
 */
export function codePlacements(
  state: ProjectState,
  tree: NodeTree
): Array<{ def: ComponentDefinition; nodeId: string; name: string; hidden: boolean }> {
  const out: Array<{ def: ComponentDefinition; nodeId: string; name: string; hidden: boolean }> = [];
  const path: Array<{ n: GraphNode; scope: Scope; def: ComponentDefinition | undefined }> = [];
  walkRendered(state, tree, {
    loopsOnce: true,
    everyState: true,
    node: (n, scope, _reportId, _inDef, def) => {
      path.push({ n, scope, def });
    },
    done: () => {
      path.pop();
    },
    code: (def, _props, reportId, _placement, n) => {
      out.push({ def, nodeId: reportId, name: displayName(state, n), hidden: hiddenOnPath(path) });
    }
  });
  return out;
}

/** The unlinked buttons one node of a page or shell tree renders: the node itself, or those inside a placement. */
export function unlinkedButtonsAt(state: ProjectState, tree: NodeTree, nodeId: string): UnlinkedButton[] {
  return tree.nodes[nodeId] ? unlinkedButtons(state, { ...tree, rootIds: [nodeId] }) : [];
}

/** A link in a header's menu with words and nowhere to go. */
export interface UnlinkedMenuLink {
  /** The header's node in the page or shell tree (the outermost placement, for a header inside a component). */
  nodeId: string;
  /** The menu item, in the header's `links`. */
  itemId: string;
  label: string;
}

/**
 * Links in a header menu (the theme's header, or a copy of it) that have words but nowhere to go: the site shows the
 * words, which lead nowhere. A top-level link with others shown under it is left out: its submenu still opens from
 * the button beside it, so it can be a heading of its own.
 */
export function unlinkedMenuLinks(state: ProjectState, tree: NodeTree): UnlinkedMenuLink[] {
  const out: UnlinkedMenuLink[] = [];
  const seen = new Set<string>();
  // A header a visitor reaches by opening a disclosure or choosing a tab shows its menu all the same.
  walkRendered(state, tree, {
    everyState: true,
    code: (def, props, reportId) => {
      if (shippedCode(state, def) !== 'shell.header' || !Array.isArray(props.links)) return;
      const schema = def.properties.links;
      const fields = schema?.type === 'list' ? schema.fields : {};
      // Each item's fields as the site gets them: what it holds, else the field's default.
      const field = (item: unknown, k: string) =>
        item && typeof item === 'object' && Object.hasOwn(item, k) ? (item as Record<string, unknown>)[k] : fields[k]?.default;
      const items: unknown[] = props.links;
      const under = shownUnder(items);
      items.forEach((item, i) => {
        const label = String(field(item, 'label') ?? '').trim();
        if (!label || resolveLink(field(item, 'link') as LinkValue | undefined, { state })) return;
        if (!under[i] && under[i + 1]) return;
        const itemId = String((item as { id?: unknown } | null)?.id ?? i);
        // A header repeated for each item of a list shows the same menu link each time: one change fixes them all.
        const key = JSON.stringify([reportId, itemId]);
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ nodeId: reportId, itemId, label });
      });
    }
  });
  return out;
}

/** A social link in a footer with no profile to go to, which the footer leaves out: its icon never shows. */
export interface UnlinkedSocialLink {
  /** The footer's node in the page or shell tree (the outermost placement, for a footer inside a component). */
  nodeId: string;
  /** The social link, in the footer's `social`. */
  itemId: string;
  /** What screen readers call it (its Name), or "Social link" while it has none. */
  label: string;
  /** Set when the footer is placed at `nodeId` itself with its own social links, so the item's Profile can be opened. */
  direct?: boolean;
}

/**
 * The items of the shipped footer's social links that have no destination, by item ID, with what each is
 * called. The footer renders an item only when its link goes somewhere (Foundation's ShellFooter), so these never show.
 */
export function footerSocialUnlinked(
  state: ProjectState,
  def: ComponentDefinition,
  props: Record<string, unknown>
): Array<{ itemId: string; label: string }> {
  if (shippedCode(state, def) !== 'shell.footer' || !Array.isArray(props.social)) return [];
  const schema = def.properties.social;
  const fields = schema?.type === 'list' ? schema.fields : {};
  const field = (item: unknown, k: string) =>
    item && typeof item === 'object' && Object.hasOwn(item, k) ? (item as Record<string, unknown>)[k] : fields[k]?.default;
  const out: Array<{ itemId: string; label: string }> = [];
  (props.social as unknown[]).forEach((item, i) => {
    if (resolveLink(field(item, 'link') as LinkValue | undefined, { state })) return;
    const label = String(field(item, 'label') ?? '').trim() || 'Social link';
    out.push({ itemId: String((item as { id?: unknown } | null)?.id ?? i), label });
  });
  return out;
}

/**
 * Social links in the theme's footer with no profile to go to: the footer leaves each one
 * out, so its icon never shows and nothing on the page says why.
 */
export function unlinkedSocialLinks(state: ProjectState, tree: NodeTree): UnlinkedSocialLink[] {
  const out: UnlinkedSocialLink[] = [];
  const seen = new Set<string>();
  walkRendered(state, tree, {
    everyState: true,
    code: (def, props, reportId, _placement, n, _scope, inDef) => {
      const direct = !inDef && n.id === reportId && !isBinding(n.props.social);
      for (const { itemId, label } of footerSocialUnlinked(state, def, props)) {
        // A footer repeated for each item of a list shows the same social link each time: one change fixes them all.
        const key = JSON.stringify([reportId, itemId]);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ nodeId: reportId, itemId, label, ...(direct ? { direct: true } : {}) });
      }
    }
  });
  return out;
}

/** Where a piece of shown content is stored: a field of the page or shell node itself, or a field of its placement. */
export type ContentSource =
  | { kind: 'node'; field: 'text' | 'label' | 'link' | 'image' }
  | ({ kind: 'prop' } & PlacementField)
  /** A column's name in the placement's table property `prop`, by the column's ID. */
  | { kind: 'tableColumn'; prop: string; columnId: string }
  /** One cell of the placement's table property `prop`, by its row's and column's IDs. */
  | { kind: 'tableCell'; prop: string; rowId: string; columnId: string };

/** Visible words or a link destination a page or shell tree renders, and the field that holds it. */
export interface RenderedContent {
  /** The page or shell node: the content's own node, or the outermost placement it is shown through. */
  nodeId: string;
  /** Words a visitor reads (text, a button's label, a field's text), or where a link goes. */
  kind: 'text' | 'link';
  /** The value as stored: text, rich text or a link. */
  value: unknown;
  /** Where to change it. Absent for content fixed in a component's design, which no placement can change. */
  source?: ContentSource;
  /** For content without a source: where it renders, which tells two such pieces apart. */
  at?: string;
  /** A custom code component's property: what its code shows is unknown, so it is listed but not changed from here. */
  custom?: boolean;
  /** For content inside a component: the definition node showing it. */
  defNodeId?: string;
  /** Set when the placement places that definition directly, so its parts can be selected: the items, outermost first. */
  itemPath?: string[];
  /** Shown by a component placed directly at `nodeId` (not one inside its design or a code component). */
  direct?: boolean;
  /** A column name or cell of the theme's table, shown as part of the table rather than as a field of its own. */
  inTable?: boolean;
  /** Stored as rich text (blocks of spans), and whether the links inside it render as links. */
  rich?: boolean;
  richLinks?: boolean;
  /** Words a computed list shows (a post card): changed in the entry they come from. */
  computed?: boolean;
  /** Words shown only while the component cannot work (a form's other contact route): not words for the site's search. */
  standby?: true;
  /**
   * The alternative text of an image (renderedContent's `alts`): `value` is its words, and this the image as stored,
   * which a change writes back whole with its new words.
   */
  alt?: ImageValue;
  /** With `alts: 'all'`: an image a screen reader passes over, marked decorative or made so where it shows (#4143). */
  decorative?: true;
}

/** The theme packs whose code sections the checks read: Foundation, and the development fixture built from it. */
const FOUNDATION_PACKS = ['foundation', 'foundation-alt'];

/** A text marker as code writes it, its path a string literal (src/main/codecheck.ts refuses any other). */
const CODE_TEXT_MARKER = new RegExp(`${CODE_TEXT_ATTR}\\s*=\\s*\\{\\s*[A-Za-z_$][\\w$]*\\?\\.\\(\\s*(['"\`])([^'"\`]+)\\1`, 'g');
const markedPaths = new WeakMap<ComponentDefinition, string[]>();

/**
 * Text Foundation's sections show from an object property, which their release does not mark for typing over (#1776):
 * the bento's featured card, and each plan the comparison names. SiteOrigin Studio vouches for its own release here, as it does
 * for its sections' copy (src/engine/shipped-copy.ts), only while a section renders exactly as the app ships it, so
 * Find and Replace and Project health read these words as they read the marked ones. FOUNDATION_GATES says when each
 * shows. tests/unit/find-content.test.ts reads each committed release's Svelte source to hold the list to that.
 */
export const FOUNDATION_OBJECT_TEXT: Readonly<Record<string, readonly string[]>> = {
  'features.bento': ['featured.title', 'featured.description', 'featured.linkLabel'],
  'pricing.compare': COMPARE_PLANS.flatMap(({ prop }) => ['name', 'price', 'period', 'actionLabel'].map((f) => `${prop}.${f}`))
};

/** A text marker's paths in a bundled definition's own code, read once per definition the app loaded. */
function markerPaths(shipped: ComponentDefinition): string[] {
  let paths = markedPaths.get(shipped);
  if (!paths) markedPaths.set(shipped, (paths = [...new Set([...(shipped.source ?? '').matchAll(CODE_TEXT_MARKER)].map((m) => m[2]))]));
  return paths;
}

/**
 * The text a bundled theme's code section shows, as its markup marks it for typing over on the canvas
 * (src/shared/code-text.ts): property names, `object.field` for its objects' fields, and `list.field` for its lists'
 * items, and when each shows where having words is not enough (`gate`). Read from the section as the app bundles it,
 * never the project's copy, which a publication takes the markers out of; each path must still name text among the
 * project's properties. Undefined for any other code, a copy made unique included: what that shows is up to its own
 * markup.
 *
 * Foundation's sections are read as they always have been: from the release's section of the same component ID, with
 * the object text SiteOrigin Studio vouches for (FOUNDATION_OBJECT_TEXT) and its gates (FOUNDATION_GATES). Any other bundled
 * theme's only while the section renders exactly as the app ships it (bundledRendering, as its copy is, #3805), and
 * with the gates its release declares (`shownWhen`, docs/themes.md).
 */
type MarkedText = { paths: Set<string>; gate: (path: string, c: GateContext) => boolean; shipped: ComponentDefinition };

function markedText(def: ComponentDefinition): MarkedText | undefined {
  if (def.owner !== 'theme' || def.kind !== 'code') return undefined;
  const foundation = FOUNDATION_PACKS.includes(def.provenance?.pack ?? '');
  // Of Foundation's, the release it renders exactly as when it does, a kept one included (#5352).
  const shipped = foundation
    ? (bundledRendering(def) ??
      findTheme(def.provenance!.pack!)?.components.find((c) => c.componentId === def.componentId && c.kind === 'code'))
    : bundledRendering(def);
  if (!shipped?.source) return undefined;
  let paths = markerPaths(shipped);
  const vouched =
    foundation && Object.hasOwn(FOUNDATION_OBJECT_TEXT, def.componentId) && rendersAsShipped(def)
      ? FOUNDATION_OBJECT_TEXT[def.componentId]
      : [];
  if (vouched.length) paths = [...new Set([...paths, ...vouched])];
  const gates = foundation
    ? Object.hasOwn(FOUNDATION_GATES, def.componentId)
      ? FOUNDATION_GATES[def.componentId]
      : {}
    : declaredGates(shipped);
  return {
    paths: new Set(
      paths.filter((p) => {
        const path = parseCodeTextPath(p);
        return !!path && !('problem' in codeTextField(def.properties, path));
      })
    ),
    gate: (path, c) => !Object.hasOwn(gates, path) || gates[path](c),
    shipped
  };
}

/**
 * The words a theme's form shows beyond the ones every form has (shippedCodeShows): what its markup marks of
 * properties of its own, such as Rondo's other ways to write beside the form (a heading, a row for each address, a
 * note, #6814). Never the form's own properties, which the form's rules decide, nor its delivery settings or the
 * keys its answers are sent under.
 */
function formOwnText(def: ComponentDefinition): MarkedText | undefined {
  const marked = markedText(def);
  if (!marked) return undefined;
  const ruled = [...FORM_OWN_PROPS, ...FORM_ROUTING_PROPS, 'fallbackLabel', 'fallbackLink'];
  // Nor a label that would name one of those as its link (`redirectLabel` for `redirect`, as known() pairs them).
  const out = new Set([...ruled, ...ruled.map(labelKeyFor)]);
  const paths = new Set([...marked.paths].filter((p) => !out.has(p.split('.')[0])));
  return paths.size ? { ...marked, paths } : undefined;
}

/**
 * What decides whether a Foundation section shows a piece of marked text: the placement, the item, and the option it
 * shows on an axis (undefined for an axis bound to UI state, which can change while the page is open).
 */
type GateContext = {
  state: ProjectState;
  props: Record<string, unknown>;
  item: Record<string, unknown>;
  variant: (axis: string) => string | undefined;
  /** Whether the placement hides these parts (outermost first) at every size, or for one list item (`itemId`) its own styles do. */
  hidden: (parts: readonly string[], itemId?: string) => boolean;
  /** Whether a design hands the code this property whole, as it holds it: then the code is given no defaults for its fields. */
  handed?: (prop: string) => boolean;
};

/** Whether the comparison shows one of its plans: the first two always, the third and fourth only while named. */
const comparePlanShown = (plan: (typeof COMPARE_PLANS)[number], { state, props }: GateContext) =>
  !plan.optional || shown(comparePlanValue(props, plan.prop).name, state);

/**
 * The comparison's plan text (FOUNDATION_OBJECT_TEXT): a name shows in the plans row and over each feature's value,
 * and an action in the last row, while the plans row holds the price and period, the price in a part of its own. The
 * third and fourth plans show none of it without a name.
 */
const COMPARE_PLAN_GATES: Record<string, (c: GateContext) => boolean> = Object.fromEntries(
  COMPARE_PLANS.flatMap((plan) =>
    (
      [
        ['name', () => true],
        ['price', (c: GateContext) => !c.hidden(['plans', 'price'])],
        ['period', (c: GateContext) => !c.hidden(['plans'])],
        ['actionLabel', () => true]
      ] as const
    ).map(([field, gate]) => [`${plan.prop}.${field}`, (c: GateContext) => comparePlanShown(plan, c) && gate(c)])
  )
);

/**
 * Marked text a Foundation section's markup shows only in some states, where having words is not enough: the
 * screenshot hero's frame title only in its window frame, the comparison's highlight label only over a highlighted
 * plan it shows (its third and fourth only while named) and its plans' words as COMPARE_PLAN_GATES says, the bento's
 * featured card only while its placement shows it, a testimonial's initials only without a portrait, and the
 * price list's and the schedule's words only while its placement shows the parts they are in.
 */
const FOUNDATION_GATES: Record<string, Record<string, (c: GateContext) => boolean>> = {
  'hero.screenshot': { frameTitle: ({ variant }) => [undefined, 'window'].includes(variant('frame')) },
  'features.bento': Object.fromEntries(
    ['featured.title', 'featured.description', 'featured.linkLabel'].map((path) => [
      path,
      (c: GateContext) => !c.hidden(['grid', 'featured'])
    ])
  ),
  'pricing.compare': {
    highlightLabel: (c) => {
      const key = c.variant('highlight');
      const plan = COMPARE_PLANS.find((p) => p.key === key);
      return key === undefined || (!!plan && comparePlanShown(plan, c));
    },
    ...COMPARE_PLAN_GATES
  },
  // Each item's words are in the part its row is, its name and price in parts of their own there (#2283).
  'pricing.menu': {
    heading: (c) => !c.hidden(['heading']),
    'items.name': (c) => !c.hidden(['item', 'name']),
    'items.price': (c) => !c.hidden(['item', 'price']),
    'items.description': (c) => !c.hidden(['item'])
  },
  // The same for the Schedule's items, each time and title in a part of its own (#4206).
  'content.schedule': {
    heading: (c) => !c.hidden(['heading']),
    'items.time': (c) => !c.hidden(['item', 'time']),
    'items.title': (c) => !c.hidden(['item', 'title']),
    'items.details': (c) => !c.hidden(['item']),
    'items.place': (c) => !c.hidden(['item']),
    actionLabel: (c) => !c.hidden(['action'])
  },
  'block.testimonial': { initials: ({ state, props }) => !shown(props.portrait, state) }
};

const declaredGateCache = new WeakMap<ComponentDefinition, Record<string, (c: GateContext) => boolean>>();

/**
 * The gates a bundled theme's section declares on its marked text (`shownWhen`, docs/themes.md), by marked path: each
 * shows while one of its sets of conditions holds, all of whose conditions do. A path inside a list (`list.field`) is
 * read on the item that shows the marked text; any other on the placement.
 */
function declaredGates(shipped: ComponentDefinition): Record<string, (c: GateContext) => boolean> {
  let gates = declaredGateCache.get(shipped);
  if (gates) return gates;
  gates = {};
  for (const [marked, declared] of Object.entries(shipped.shownWhen ?? {})) {
    const list = marked.includes('.') && shipped.properties[marked.split('.')[0]]?.type === 'list' ? marked.split('.')[0] : undefined;
    const alternatives = Array.isArray(declared) ? declared : [declared];
    // As the code is given it: an item's or an object's field it has no value for is its schema's default.
    const value = (path: string, c: GateContext): unknown => {
      const { props, item } = c;
      const [head, field] = path.split('.');
      if (field === undefined) return props[head];
      const schema = shipped.properties[head];
      const fields = schema?.type === 'list' || schema?.type === 'object' ? schema.fields : {};
      const values = head === list ? item : props[head];
      const own =
        values && typeof values === 'object' && !Array.isArray(values) && Object.hasOwn(values, field)
          ? (values as Record<string, unknown>)[field]
          : undefined;
      return own !== undefined || c.handed?.(head) ? own : (fields[field] as { default?: unknown } | undefined)?.default;
    };
    const holds = (w: TextShownWhen, c: GateContext) =>
      Object.entries(w.variant ?? {}).every(([axis, options]) => {
        const v = c.variant(axis);
        return v === undefined || options.includes(v);
      }) &&
      (w.has ?? []).every((p) => shown(value(p, c), c.state)) &&
      (w.lacks ?? []).every((p) => !shown(value(p, c), c.state)) &&
      (w.parts ?? []).every((parts) => !c.hidden(parts, list && typeof c.item.id === 'string' ? c.item.id : undefined));
    gates[marked] = (c) => alternatives.some((w) => holds(w, c));
  }
  declaredGateCache.set(shipped, gates);
  return gates;
}

/**
 * The shipped code component a definition is, or a header copied from it (Make unique keeps its code and
 * properties). A copied form is not: the project keeps its answers' submission keys only for the theme's own forms
 * (`namesFormFields`), so a copy's fields are left to the inspector.
 */
export function shippedCode(state: ProjectState, def: ComponentDefinition): string | undefined {
  if (def.owner === 'theme') {
    const foundationCode =
      FOUNDATION_PACKS.includes(def.provenance?.pack ?? '') &&
      ['content.text', 'content.media', 'intro.page', 'contact.details', 'shell.footer', 'shop.product-grid'].includes(def.componentId);
    return def.componentId === 'shell.header' ||
      def.componentId === 'data.table' ||
      foundationCode ||
      isVideoContract(def.componentId) ||
      isMapContract(def.componentId) ||
      isEmbedContract(def.componentId) ||
      (isAudioContract(def.componentId) && FOUNDATION_PACKS.includes(def.provenance?.pack ?? '')) ||
      (isFormContract(def.componentId) && namesFormFields(def))
      ? def.componentId
      : undefined;
  }
  // Back through every copy (a copy of a copy) to where it started.
  let from = def.provenance?.forkedFrom;
  for (let guard = 0; from && guard < 20; guard++) {
    const prev = state.components[from];
    if (!prev) return from.replace(/^[^.]+\./, '') === 'shell.header' ? 'shell.header' : undefined;
    if (prev.owner === 'theme') return prev.componentId === 'shell.header' ? 'shell.header' : undefined;
    from = prev.provenance?.forkedFrom;
  }
  return undefined;
}

const words = (v: unknown) => typeof v === 'string' && !!v.trim();
/** Whether the shipped header shows its notice: its words, more than spaces. Clearing them removes it, link and all. */
const headerNoticeShown = (props: Record<string, unknown>) => words(props.notice);
/** Whether the header's notice link has words to show, beside the notice's own (its destination aside). */
const headerNoticeLinkNamed = (props: Record<string, unknown>) => headerNoticeShown(props) && words(props.noticeLabel);

/** The header's notice end date, its last day (YYYY-MM-DD), and the finding for a notice shown past it. */
export const HEADER_NOTICE_END = 'noticeEndDate';
export const HEADER_NOTICE_EXPIRED = 'HEADER_NOTICE_EXPIRED';

/**
 * Each header notice the website shows whose end date has passed (#2136): a closure, holiday hours or an event, left up
 * on every page once it is over, since the website has nothing that takes it down on that day. One warning per version
 * of the header the website shows (each language with one of its own), on the Header placement, at its end date, so
 * Project health and the Export dialog lead to that field. The end date is the notice's last day: it is due the day
 * after. A notice with no end date, an end date that is not a date, or no words to show is left alone, as is one the
 * site hides at every size. `today` is this computer's date (todayDate).
 */
export function expiredHeaderNotices(state: ProjectState, today: string): Diagnostic[] {
  if (!isCalendarDate(today)) return [];
  const pages = state.site.pageOrder.filter((id) => Object.hasOwn(state.pages, id)).map((id) => state.pages[id]);
  const published = pages.filter((p) => !isDraftPage(state, p));
  // An entry's or an archive's page shows the header too, as the not-found page does (websiteShellMarks).
  // Read from the website as it is published, so a draft that claims a published entry's address never hides it.
  const live = publishedState(state);
  const elsewhere = siteEntries(live).some((e) => !isDraftEntry(e.entry)) || archivePages(live).length > 0;
  const shown = websiteShellMarks(state, 'header', published, elsewhere);
  const marked = shellLanguages(state.site.shell.header).length > 0;
  const out: Diagnostic[] = [];
  for (const version of shellVersions(state, 'header', published)) {
    if (!shown.has(version.mark)) continue;
    const parents = treeParents(version.tree);
    for (const n of Object.values(version.tree.nodes)) {
      if (n?.kind !== 'instance' || !Object.hasOwn(state.components, n.definitionId)) continue;
      const def = state.components[n.definitionId];
      const schema = Object.hasOwn(def.properties, HEADER_NOTICE_END) ? def.properties[HEADER_NOTICE_END] : undefined;
      if (schema?.type !== 'string' || schema.format !== 'date' || shippedCode(state, def) !== 'shell.header') continue;
      const value = (k: string) =>
        Object.hasOwn(n.props, k) ? n.props[k] : Object.hasOwn(def.properties, k) ? def.properties[k].default : undefined;
      const props = { notice: value('notice') };
      const ends = value(HEADER_NOTICE_END);
      if (!headerNoticeShown(props) || !isCalendarDate(ends) || ends >= today || hiddenInTree(version.tree, n.id, parents)) continue;
      const where = marked && version.mark ? `Header (${englishLanguageName(version.mark)})` : 'Header';
      const words = String(props.notice).trim();
      const quoted = words.length > 60 ? `${words.slice(0, 57).trimEnd()}…` : words;
      out.push({
        severity: 'warning',
        code: HEADER_NOTICE_EXPIRED,
        message: `${where}: the notice “${quoted}” ended on ${ends}, but the website still shows it. Update or clear the notice, or change its end date.`,
        owner: { kind: 'shell', id: 'header' },
        nodeId: n.id,
        at: { prop: HEADER_NOTICE_END }
      });
    }
  }
  return out;
}

/** The Foundation footer's column headings, by the column (`links` item field `column`, '1' to '4') each heads. */
const FOOTER_COLUMN_HEADINGS = ['linksHeading', 'links2Heading', 'links3Heading', 'links4Heading'] as const;

/**
 * The headings of the Foundation footer's link columns that have links, in column order, as its markup shows them: a
 * link without a column of its own (or with another value) is in the first. Links that are not a stored list (a
 * binding) are taken as the first column's.
 */
export function footerColumnHeadings(links: unknown): Array<(typeof FOOTER_COLUMN_HEADINGS)[number]> {
  if (!Array.isArray(links)) return ['linksHeading'];
  const used = new Set(
    links.map((item) => {
      const column = (item as { column?: unknown } | null)?.column;
      const at = typeof column === 'string' ? FOOTER_COLUMN_HEADINGS.findIndex((_, i) => String(i + 1) === column) : -1;
      return at < 0 ? 0 : at;
    })
  );
  return FOOTER_COLUMN_HEADINGS.filter((_, i) => used.has(i));
}

/**
 * What a shipped code component shows visitors, as property names (and `list.field` for list items), read from its
 * markup: the header's name only while it shows (not beside a logo set to show alone) and its action only with both
 * a label and somewhere to go; the form's words, never its service settings or the names answers are sent under.
 */
function shippedCodeShows(state: ProjectState, which: string, props: Record<string, unknown>): Set<string> {
  // These packed Foundation sections render their words directly; heading level and image choice are settings.
  if (which === 'content.text') return new Set(['eyebrow', 'heading', 'body']);
  // Its points, and its two actions, both buttons: each shows only with words and somewhere to go.
  if (which === 'content.media') {
    const button = (label: string, link: string) =>
      words(props[label]) && resolveLink(props[link] as LinkValue | undefined, { state }) ? [label, link] : [];
    return new Set(['eyebrow', 'heading', 'body', 'points.text', ...button('actionLabel', 'actionLink'), ...button('linkLabel', 'link')]);
  }
  if (which === 'intro.page') return new Set(['eyebrow', 'heading', 'lead']);
  if (which === 'contact.details')
    return new Set([
      'eyebrow',
      'heading',
      'lead',
      'items.label',
      'items.value',
      'items.link',
      ...(words(props.actionLabel) ? ['actionLabel', 'actionLink'] : [])
    ]);
  // The first column's heading always names the footer's navigation (its one-row layout's too); the others show over
  // their columns' links.
  if (which === 'shell.footer')
    return new Set([
      'siteName',
      'tagline',
      'linksHeading',
      ...footerColumnHeadings(props.links),
      'links.label',
      'links.link',
      'contactHeading',
      'contact.label',
      'contact.link',
      'copyright',
      'legal.label',
      'legal.link',
      'social.label',
      'social.link'
    ]);
  // The grid's words of its own; its products are the store's, and its filters are in its slot.
  if (which === 'shop.product-grid')
    return new Set(['heading', 'lead', 'moreLabel', 'quickAddLabel', 'emptyMessage', 'loadingMessage', 'errorMessage', 'retryLabel']);
  if (isFormContract(which))
    return new Set([
      'eyebrow',
      'heading',
      'lead',
      'fields.label',
      'fields.placeholder',
      'fields.hint',
      'privacyNotice',
      'submitLabel',
      'successMessage',
      'errorMessage',
      // Another way to reach the business, shown while the form cannot send: only with words and somewhere to go.
      ...(words(props.fallbackLabel) && resolveLink(props.fallbackLink as LinkValue | undefined, { state })
        ? ['fallbackLabel', 'fallbackLink']
        : [])
    ]);
  // The table's words around it. Its cells are a table value, edited in the inspector's table editor.
  if (which === 'data.table') return new Set(['eyebrow', 'heading', 'lead', 'caption']);
  // The video's words around it, and its title on the Play button, which shows only for a YouTube or Vimeo video it can
  // play (a video file's title names its player for screen readers, unseen). The video itself is a setting: visitors
  // never read its address.
  const titled = (): string[] => {
    const check = checkVideoValue(props.url, state.assets.assets);
    return check.status === 'ok' && check.source.provider !== 'file' ? ['title'] : [];
  };
  if (which === 'media.video') return new Set(['eyebrow', 'heading', 'lead', ...titled()]);
  // The compact video's caption under it, and the same title on its Play button.
  if (which === 'block.video') return new Set(['caption', ...titled()]);
  // A map's words around it, and its title and address, which show only for a place it can show. The provider and
  // coordinates are settings.
  if (which === 'media.map') return new Set(['eyebrow', 'heading', 'lead', ...(readMap(props) ? ['title', 'address'] : [])]);
  if (which === 'block.map') return new Set(['caption', ...(readMap(props) ? ['title', 'address'] : [])]);
  // An embed's words around it, and its title on its Show button, which shows only for content it can show.
  if (which === 'media.embed') return new Set(['eyebrow', 'heading', 'lead', ...(parseEmbedUrl(props.url) ? ['title'] : [])]);
  if (which === 'block.embed') return new Set(['caption', ...(parseEmbedUrl(props.url) ? ['title'] : [])]);
  // A recording's title and who made it (#1945), its transcript with the button that opens it, and the download link's
  // words while a library recording is offered. The recording itself is a setting.
  if (isAudioContract(which)) {
    const playable = resolveAudio(props.audio, { state });
    const transcript = shown(props.transcript, state) ? ['transcript', 'transcriptLabel'] : [];
    const download = props.showDownload === true && playable?.download ? ['downloadLabel'] : [];
    return new Set([...(which === 'media.audio' ? ['eyebrow', 'heading', 'lead'] : []), 'title', 'artist', ...transcript, ...download]);
  }
  // As the header's markup reads them: `!!name && (showSiteName || !logo?.src)`, `ctaLabel && ctaLink?.href`, the
  // notice's words once they are more than spaces, and its link beside them with a label and somewhere to go.
  const out = new Set(['links.label', 'links.link']);
  if (props.siteName && (props.showSiteName !== false || !shown(props.logo, state))) out.add('siteName');
  if (props.ctaLabel && resolveLink(props.ctaLink as LinkValue | undefined, { state })) (out.add('ctaLabel'), out.add('ctaLink'));
  if (headerNoticeShown(props)) out.add('notice');
  if (headerNoticeLinkNamed(props) && resolveLink(props.noticeLink as LinkValue | undefined, { state }))
    (out.add('noticeLabel'), out.add('noticeLink'));
  return out;
}

/**
 * Every piece of visible content a page or shell tree renders, once per field that holds it: text and rich text,
 * button labels and destinations, and the content fields of the components placed there (a list item's fields
 * included, with the item's own value or its field's default). Content a component's design fixes is listed
 * without a source. Buttons the site leaves out (a styled button with no destination) are not listed, and a link
 * that goes nowhere lists only its words.
 */
export function renderedContent(state: ProjectState, tree: NodeTree, opts: RenderedOptions = {}): RenderedContent[] {
  return renderedContentKnown(state, tree, opts).content;
}

/**
 * `alts`: the alternative text of the images the tree shows too (Find and Replace, #4140), each listed after the
 * content of its node: an image element's own, or one a placement's field gives, as text with `alt` set. A decorative
 * image's and one without words are left out, as are an entry's pictures a list of posts or a layout shows (found with
 * the entry), and a code component's image its markup never hands to a picture (a video's poster): a theme's is left
 * out, a custom one's listed as `custom`.
 */
export interface RenderedOptions {
  /** `'all'`: every image with a picture chosen, decorative or without words too (the alt text list, #4143). */
  alts?: boolean | 'all';
  /** A page's list of entries with no rows given is read once, its row values blank (Visit.loopsOnce). */
  loopsOnce?: boolean;
}

/**
 * The text and button elements of `tree` itself (not those in a component's design) that the website shows, by their IDs:
 * renderedContent's rule, with the lists of entries read row by row. `visit` is what prepareLoops worked out for the
 * tree, the entry or archive page it is for, and what need not be read. A button with nowhere to go is left out, as the site leaves it out.
 */
export function shownWords(state: ProjectState, tree: NodeTree, visit: Pick<Visit, 'loops' | 'entry' | 'archive' | 'prune'>): Set<string> {
  const shown = new Set<string>();
  walkRendered(state, tree, {
    ...visit,
    text: (n, _scope, _reportId, inDef) => {
      if (!inDef) shown.add(n.id);
    },
    link: (n, scope, _reportId, inDef) => {
      if (inDef || shown.has(n.id)) return;
      const link = evaluate(n.link, scope) as LinkValue | { href?: unknown } | undefined;
      // A row's link is already resolved: where it goes, or nothing.
      const goes = !!link && ('href' in link ? !!link.href : !!resolveLink(link as LinkValue, { state }));
      if (goes || !BUTTONS.has(String(evaluate(n.appearance, scope) ?? '')) || workingClickAction(n)) shown.add(n.id);
    }
  });
  return shown;
}

/** An image value whose alternative text a visitor's screen reader reads: words of its own, and not decorative. */
export function describedImage(v: unknown): ImageValue | null {
  if (!v || typeof v !== 'object' || isBinding(v)) return null;
  const image = v as Partial<ImageValue>;
  if (!('assetId' in image) || image.decorative === true || typeof image.alt !== 'string' || !image.alt.trim()) return null;
  return v as ImageValue;
}

/**
 * An image value a visitor sees a picture for, whatever its words (#4143): one with a picture chosen, decorative or
 * without alt text included.
 */
export function pictureImage(v: unknown): ImageValue | null {
  if (!v || typeof v !== 'object' || isBinding(v)) return null;
  // With no picture chosen a placeholder shows, and its words (a sample's) are never read out.
  const id = (v as Partial<ImageValue>).assetId;
  return typeof id === 'string' && id ? (v as ImageValue) : null;
}

/** An image's words as text: none when they are not a string. */
const altWords = (image: ImageValue): string => (typeof image.alt === 'string' ? image.alt : '');

/**
 * Whether a value is read from a computed list's row: an item field inside a post card, or what a design is handed
 * from a connected list or one of its rows, or from its own entry feed (#5299).
 */
export function fromRow(b: unknown, scope: Scope): boolean {
  return (
    isBinding(b) &&
    ((!!scope.computed && '$item' in b) || ('$prop' in b && (!!scope.fedLists?.has(b.$prop) || !!scope.feedProps?.has(b.$prop))))
  );
}

/**
 * renderedContent, and which of its entries markup the checks know shows: a design's node, or the text a shipped or
 * Foundation section's own markup shows. Any other is only read by code (`custom`), which may show it or not.
 */
export function renderedContentKnown(
  state: ProjectState,
  tree: NodeTree,
  { alts = false, loopsOnce = false }: RenderedOptions = {}
): { content: RenderedContent[]; known: Set<RenderedContent> } {
  const out: RenderedContent[] = [];
  // The images listed: those that say something, or with `all`, every one with a picture (#4143).
  const imageOf = alts === 'all' ? pictureImage : describedImage;
  const known = new Set<RenderedContent>();
  const guarded = new Set<string>();
  const keyOf = (c: RenderedContent) =>
    JSON.stringify([
      c.kind,
      c.nodeId,
      c.source
        ? [
            c.source.kind,
            'field' in c.source ? c.source.field : null,
            'prop' in c.source ? c.source.prop : null,
            'itemId' in c.source ? (c.source.itemId ?? null) : null,
            'rowId' in c.source ? c.source.rowId : null,
            'columnId' in c.source ? c.source.columnId : null
          ]
        : [c.at ?? null],
      c.alt ? 'alt' : null
    ]);
  const seen = new Map<string, RenderedContent>();
  const push = (c: RenderedContent) => {
    const k = keyOf(c);
    const had = seen.get(k);
    // One entry per field. A field that a custom code component also reads may be its setting: it stays custom.
    if (had) return void (c.custom ? (had.custom = true) : known.add(had));
    seen.set(k, c);
    out.push(c);
    if (!c.custom) known.add(c);
  };
  /** Where content a definition node reads is stored, and how to select it. */
  const from = (
    b: unknown,
    field: 'text' | 'label' | 'link' | 'image',
    scope: Scope,
    defNodeId: string,
    inDef: boolean
  ): Pick<RenderedContent, 'source' | 'at' | 'defNodeId' | 'itemPath' | 'direct'> => {
    if (!inDef) return { source: { kind: 'node', field } };
    const f = placementField(b, scope);
    const direct = !!scope.placement;
    const at = `${scope.trail ?? ''}|${defNodeId}|${(scope.path ?? []).join(',')}|${field}`;
    return {
      ...(f ? { source: { kind: 'prop' as const, ...f } } : { at }),
      defNodeId,
      direct,
      ...(direct && scope.path?.length ? { itemPath: scope.path } : {})
    };
  };
  /**
   * Whether a page list's card shows its linked page's picture (`image`), having none of its own: its words are the
   * library's for that picture, which an edit of the card would only pin to the card, the picture with them. A card
   * whose page gives no picture shows its own, chosen or not.
   */
  const inherited = (placementId: string, f: PlacementField | undefined, image: ImageValue): boolean =>
    !!image.assetId && !!f && followsPageField(state, tree, placementId, f) && followsPage(placedValue(state, tree, placementId, f));
  walkRendered(state, tree, {
    loopsOnce,
    text: (n, scope, reportId, inDef) => {
      const value = evaluate(n.text, scope);
      push({
        nodeId: reportId,
        kind: 'text',
        value,
        ...from(n.text, 'text', scope, n.id, inDef),
        ...(n.rich ? { rich: true, richLinks: true } : {}),
        ...(fromRow(n.text, scope) ? { computed: true } : {})
      });
      // Plain words that lead somewhere as a whole (a linked heading): their destination, as a button's is.
      if (n.rich || n.link === undefined || !linkWords(n.text, value)) return;
      const link = evaluate(n.link, scope) as LinkValue | undefined;
      if (isLinkValue(link) && resolveLink(link, { state }))
        push({
          nodeId: reportId,
          kind: 'link',
          value: link,
          ...from(n.link, 'link', scope, n.id, inDef),
          ...(fromRow(n.link, scope) ? { computed: true } : {})
        });
    },
    link: (n, scope, reportId, inDef, _ownId, def) => {
      const link = evaluate(n.link, scope) as LinkValue | undefined;
      const label = evaluate(n.label, scope);
      const goes = !!resolveLink(link, { state });
      // A styled button with nowhere to go is left out of the site, unless it changes its component's state; a plain
      // link still shows its words.
      if (
        !goes &&
        BUTTONS.has(String(evaluate(n.appearance, scope) ?? '')) &&
        !stateActionWorks(def, n.stateAction, n.id) &&
        !workingClickAction(n)
      )
        return;
      push({
        nodeId: reportId,
        kind: 'text',
        value: label,
        ...from(n.label, 'label', scope, n.id, inDef),
        ...(fromRow(n.label, scope) ? { computed: true } : {})
      });
      if (goes && isLinkValue(link))
        push({
          nodeId: reportId,
          kind: 'link',
          value: link,
          ...from(n.link, 'link', scope, n.id, inDef),
          ...(fromRow(n.link, scope) ? { computed: true } : {})
        });
    },
    ...(alts
      ? {
          image: (n: GraphNode & { kind: 'image' }, scope: Scope, reportId: string, inDef: boolean) => {
            const image = imageOf(shownImage(state, n, scope));
            // A list of posts shows its entries' pictures, and a layout its entry's: each is found with its entry.
            if (!image || fromRow(n.image, scope) || (!inDef && isBinding(n.image))) return;
            const { source, ...where } = from(n.image, 'image', scope, n.id, inDef);
            if (source?.kind === 'prop' && inherited(reportId, source, image)) return;
            // Only a field that holds an image is the placement's picture: anything else a binding reads stays the design's.
            const placed = source?.kind !== 'prop' || fieldSchema(state, tree, reportId, source)?.type === 'image';
            push({
              nodeId: reportId,
              kind: 'text',
              value: altWords(image),
              alt: image,
              ...(image.decorative === true ? { decorative: true as const } : {}),
              ...where,
              ...(source && placed ? { source } : { at: `${scope.trail ?? ''}|${n.id}|${(scope.path ?? []).join(',')}|image` })
            });
          }
        }
      : {}),
    code: (def, props, reportId, placement, n, scope, inDef) => {
      const which = shippedCode(state, def);
      const shows = which ? shippedCodeShows(state, which, props) : undefined;
      // Any other bundled theme's section: the text its markup marks, which the canvas types over, is its words too.
      // A form's words of its own beside those (formOwnText) are read from its markup as any bundled theme's are.
      const marked = shows ? (isFormContract(which) ? formOwnText(def) : undefined) : markedText(def);
      // The placement's own field each property is: directly, or through the binding a design hands it.
      const fieldOf = (key: string): PlacementField | undefined => (inDef ? placementField(n.props[key], scope) : { prop: key });
      // A form's fields handed in by a design are edited on that design's list, where their submission keys are not kept.
      const keyless = (key: string) => isFormContract(which) && inDef && key === 'fields';
      // A list connected to a collection, here or on a design that hands it on, or an entry feed (a list of posts, #5299)
      // shows its entries' rows, and so does a value a design hands on from one of them: nothing in them is a field of
      // the placement.
      const fromRows = (key: string) =>
        isFeed(def.properties[key]) || Object.hasOwn(n.listSources ?? {}, key) || (inDef && fromRow(n.props[key], scope));
      /**
       * What a bundled section's markup says of one of its fields (`list` is the list it is a field of): text it
       * marks, or the link a marked label names, is `shown`. A marked label beside its own link is a button's, which
       * the site leaves out while it goes nowhere, and some marked text shows only in some states (FOUNDATION_GATES,
       * or the release's `shownWhen`): `hidden`, then. Anything else is up to its code.
       */
      // The option shown on an axis: chosen, or bound to a field the placement has (its default unless that names an
      // option, as the generator writes it). Undefined when it may be any: bound to UI state, which changes while the
      // page is open, or to a field the item lacks, which the generated site reads as nothing, not as a default.
      const variant = codeVariant(def, n, scope);
      const handed = (prop: string) => inDef && isBinding(n.props[prop]);
      const known = (
        schemas: Record<string, PropSchema>,
        values: Record<string, unknown>,
        key: string,
        list?: string
      ): 'shown' | 'hidden' | undefined => {
        const path = (k: string) => (list ? `${list}.${k}` : k);
        const value = (k: string) => (Object.hasOwn(values, k) ? values[k] : (schemas[k] as { default?: unknown } | undefined)?.default);
        if (!marked) return undefined;
        const gated = (k: string) =>
          marked.gate(path(k), {
            state,
            props,
            item: values,
            variant,
            hidden: (parts, itemId) => codePartsHidden(def, n, parts, itemId),
            handed
          });
        // A link shows with the marked label that names it, in the states that label shows in.
        if (schemas[key].type === 'link')
          return marked.paths.has(path(labelKeyFor(key))) ? (gated(labelKeyFor(key)) ? 'shown' : 'hidden') : undefined;
        if (!marked.paths.has(path(key))) return undefined;
        const link = Object.keys(schemas).find((k) => schemas[k].type === 'link' && labelKeyFor(k) === key);
        if (link && !resolveLink(value(link) as LinkValue | undefined, { state })) return 'hidden';
        return gated(key) ? 'shown' : 'hidden';
      };
      /** A field this code may read as a setting (or in ways its markup alone decides): never changed from here. */
      const guard = (f: PlacementField | undefined) => {
        if (!f) return;
        guarded.add(JSON.stringify([reportId, f.prop, f.itemId ?? null, f.field ?? null]));
        // A whole object the code reads is each of its fields too.
        const schema = !f.itemId && f.field === undefined ? fieldSchema(state, tree, reportId, f) : undefined;
        if (schema?.type === 'object') for (const k of Object.keys(schema.fields)) guarded.add(JSON.stringify([reportId, f.prop, null, k]));
      };
      const add = (
        kind: 'text' | 'link',
        value: unknown,
        source: PlacementField | undefined,
        schema: PropSchema,
        at: string,
        custom: boolean,
        computed: boolean,
        standby?: boolean
      ) =>
        push({
          nodeId: reportId,
          kind,
          value,
          ...(source ? { source: { kind: 'prop', ...source } } : { at }),
          ...(custom ? { custom: true } : {}),
          ...(computed ? { computed: true } : {}),
          ...(standby ? { standby: true as const } : {}),
          ...(inDef ? { direct: false } : {}),
          ...(schema.type === 'richtext' ? { rich: true, richLinks: codeTakesBlocks(schema) } : {})
        });
      const take = (
        schemas: Record<string, PropSchema>,
        values: Record<string, unknown>,
        key: string,
        source: PlacementField | undefined,
        at: string,
        custom: boolean,
        computed: boolean
      ) => {
        const schema = schemas[key];
        const v = Object.hasOwn(values, key) ? values[key] : (schema as { default?: unknown }).default;
        if (custom) guard(source);
        if (schema.type === 'string' || schema.type === 'richtext')
          add('text', v, source, schema, at, custom, computed, isFormContract(which) && key === 'fallbackLabel');
        if (schema.type !== 'link' || !isLinkValue(v) || !resolveLink(v, { state })) return;
        // A shipped component's own markup decides (above). Other code: a link named by a label property shows only
        // while that label has words, as the shipped header does.
        const labelKey = labelKeyFor(key);
        const named = Object.hasOwn(values, labelKey)
          ? values[labelKey]
          : (schemas[labelKey] as { default?: unknown } | undefined)?.default;
        if (!shows && schemas[labelKey]?.type === 'string' && !String(named ?? '').trim()) return;
        add('link', v, source, schema, at, custom, computed);
      };
      /**
       * A table the component shows in full (publishesTable): each column's name, then each row's cells, each a line of
       * rich text whose links are links. Each is the placement's own when its table is (directly, or handed on whole by
       * a design).
       */
      const table = (key: string, field: PlacementField | undefined) => {
        const v = props[key];
        const t = v && typeof v === 'object' && !Array.isArray(v) ? (v as { columns?: unknown; rows?: unknown }) : {};
        const entry = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
        const columns = (Array.isArray(t.columns) ? t.columns : []).filter(
          (c): c is Record<string, unknown> & { id: string } => entry(c) && typeof c.id === 'string'
        );
        const whole = !fromRows(key) && field && field.itemId === undefined && field.field === undefined ? field.prop : undefined;
        const at = (...parts: string[]) => [placement, key, ...parts].join('|');
        const common = { nodeId: reportId, kind: 'text' as const, inTable: true, ...(inDef ? { direct: false } : {}) };
        for (const c of columns)
          push({
            ...common,
            value: typeof c.label === 'string' ? c.label : '',
            ...(whole ? { source: { kind: 'tableColumn', prop: whole, columnId: c.id } } : { at: at('column', c.id) })
          });
        for (const r of Array.isArray(t.rows) ? t.rows : []) {
          if (!entry(r) || typeof r.id !== 'string') continue;
          for (const c of columns) {
            const spans = cellSpans(entry(r.cells) && Object.hasOwn(r.cells, c.id) ? r.cells[c.id] : []);
            if (!spans.length) continue;
            push({
              ...common,
              value: [{ type: 'p', spans }],
              rich: true,
              richLinks: true,
              ...(whole ? { source: { kind: 'tableCell', prop: whole, rowId: r.id, columnId: c.id } } : { at: at('cell', r.id, c.id) })
            });
          }
        }
      };
      for (const [key, schema] of Object.entries(def.properties)) {
        const field = fieldOf(key);
        if (publishesTable(def, key)) {
          table(key, field);
          continue;
        }
        if (schema.type === 'object') {
          // Each field of an object, as a field of the placement's object: directly, or through a design handing on the
          // whole object (not one of its fields, nor a list item's).
          const rows = fromRows(key);
          const value = props[key];
          // No object to read fields from shows none of them: code that reads it anyway decides what it does.
          if (!value || typeof value !== 'object' || Array.isArray(value)) {
            if (!shows || !shows.has(key)) guard(field);
            continue;
          }
          const whole = !rows && field && field.itemId === undefined && field.field === undefined ? field : undefined;
          for (const f of Object.keys(schema.fields)) {
            const source = whole ? { prop: whole.prop, field: f } : undefined;
            const markup = known(schema.fields, value as Record<string, unknown>, f, key);
            if (shows && !shows.has(key) && !shows.has(`${key}.${f}`) && markup !== 'shown') guard(source);
            else if (markup !== 'hidden')
              take(
                schema.fields,
                value as Record<string, unknown>,
                f,
                source,
                `${placement}|${key}|${f}`,
                !shows && markup !== 'shown',
                rows
              );
          }
          continue;
        }
        if (schema.type !== 'list') {
          // A shipped component's setting is not listed, and whatever else shows its field may not change it. Words the
          // site leaves out here (a button with nowhere to go) are not listed either, but are no setting.
          const markup = known(def.properties, props, key);
          const rows = fromRows(key);
          if (shows && !shows.has(key) && markup !== 'shown') guard(field);
          else if (markup !== 'hidden')
            take(def.properties, props, key, rows ? undefined : field, `${placement}|${key}`, !shows && markup !== 'shown', rows);
          continue;
        }
        const rows = fromRows(key);
        // A row's destination shows where its markup links the row's shown words to it (`<SoLink link={item.link}>`
        // around `item.value`): a form's rows of its own (formOwnText), whose links no label names.
        const pairs = shows && marked ? itemLinkPairs(marked.shipped, key) : [];
        for (const item of Array.isArray(props[key]) ? (props[key] as Array<Record<string, unknown>>) : []) {
          if (!item || typeof item !== 'object') continue;
          // A computed list's rows are pages, not items of the placement: their words are not its fields.
          const itemId = typeof item.id === 'string' && item.id && !schema.feed ? item.id : undefined;
          // A form field's setting its type never shows (a checkbox's placeholder) is not on the page, and nor is anything
          // of a hidden field, whose label only names it in the editor.
          const unused =
            isFormContract(which) && key === 'fields' && offersFormChoices(def)
              ? [...formFieldSettingsHidden(item, def), ...(item.type === 'hidden' ? ['label'] : [])]
              : [];
          for (const f of Object.keys(schema.fields)) {
            const source = !rows && field && !field.itemId && itemId ? { prop: field.prop, itemId, field: f } : undefined;
            const markup =
              known(schema.fields, item, f, key) ??
              (pairs.some((p) => p.link === f && known(schema.fields, item, p.text, key) === 'shown') ? 'shown' : undefined);
            if ((shows && !shows.has(`${key}.${f}`) && markup !== 'shown') || unused.includes(f)) guard(source);
            else if (markup !== 'hidden')
              take(
                schema.fields,
                item,
                f,
                source,
                `${placement}|${key}|${String(item.id ?? '')}|${f}`,
                (!shows && markup !== 'shown') || keyless(key),
                rows
              );
          }
          // A whole list handed in from a design is that design's field too.
          if (!shows || keyless(key)) guard(field);
        }
      }
      if (alts)
        codeAlts(def, props, fieldOf, fromRows, imageOf, (alt, path, source, at) => {
          // What its markup hands to a picture shows its words; anything else a theme's code does with an image (a
          // video's poster) shows none, and custom code may do anything with it.
          const tags = soImageReads(def).get(path);
          const handed = !!tags;
          if (!handed && def.owner === 'theme') return;
          // With no picture chosen, its words show only in a placeholder, which a condition on it may leave out
          // (`{#if has(person.portrait)}`), as unfilledImages reads it.
          const name = path.slice(path.lastIndexOf('.') + 1);
          if (alt.assetId === null && tags?.every((at) => guardedImage(def.source ?? '', at, [name]))) return;
          // Beside the site's name the header's logo is decorative, so the brand is announced once: its markup's
          // `nameShown`, `!!name && (showSiteName || !logo?.src)`, on the trimmed name.
          const siteName = typeof props.siteName === 'string' ? props.siteName.trim() : '';
          const besideName =
            which === 'shell.header' && path === 'logo' && !!siteName && (props.showSiteName !== false || !shown(props.logo, state));
          // Listing every picture, that logo is one a screen reader passes over (#4143).
          if (besideName && alts !== 'all') return;
          if (inherited(reportId, source, alt)) return;
          push({
            nodeId: reportId,
            kind: 'text',
            value: altWords(alt),
            alt,
            ...(besideName || alt.decorative === true ? { decorative: true as const } : {}),
            ...(source ? { source: { kind: 'prop', ...source } } : { at: `${placement}|${at}|alt` }),
            ...(handed ? {} : { custom: true }),
            ...(inDef ? { direct: false } : {})
          });
        });
    }
  });
  // A field any custom code or setting reads stays out of reach, however else it is shown: a table's cells and column
  // names with the table.
  for (const c of out) {
    const s = c.source;
    // An image's words are its picture's, whatever else the code reads the image for (codeAlts).
    if (c.alt) continue;
    if (s?.kind === 'prop' && guarded.has(JSON.stringify([c.nodeId, s.prop, s.itemId ?? null, s.field ?? null]))) c.custom = true;
    if ((s?.kind === 'tableColumn' || s?.kind === 'tableCell') && guarded.has(JSON.stringify([c.nodeId, s.prop, null, null])))
      c.custom = true;
  }
  return { content: out, known };
}

/**
 * Each image a code placement is given that says something (describedImage), with the path its markup would name it by
 * (`image`, `featured.image`, a list's `items.image`), and the placement's field it is stored in: none for a list a
 * collection fills (an entry's pictures are found with the entry), or a value a design fixes.
 */
function codeAlts(
  def: ComponentDefinition,
  props: Record<string, unknown>,
  fieldOf: (key: string) => PlacementField | undefined,
  fromRows: (key: string) => boolean,
  imageOf: (v: unknown) => ImageValue | null,
  found: (alt: ImageValue, path: string, source: PlacementField | undefined, at: string) => void
): void {
  const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  for (const [key, schema] of Object.entries(def.properties)) {
    if (fromRows(key)) continue;
    const field = fieldOf(key);
    const whole = field && field.itemId === undefined && field.field === undefined ? field : undefined;
    if (schema.type === 'image') {
      const alt = imageOf(props[key]);
      if (alt) found(alt, key, field, key);
    } else if (schema.type === 'object') {
      const value = props[key];
      if (!record(value)) continue;
      for (const [f, fs] of Object.entries(schema.fields)) {
        const alt = fs?.type === 'image' ? imageOf(Object.hasOwn(value, f) ? value[f] : fs.default) : null;
        if (alt) found(alt, `${key}.${f}`, whole ? { prop: whole.prop, field: f } : undefined, `${key}|${f}`);
      }
    } else if (schema.type === 'list' && !schema.feed) {
      const images = Object.entries(schema.fields).filter(([, fs]) => fs?.type === 'image');
      if (!images.length) continue;
      for (const item of Array.isArray(props[key]) ? props[key] : []) {
        if (!record(item)) continue;
        const itemId = typeof item.id === 'string' && item.id ? item.id : undefined;
        for (const [f, fs] of images) {
          const alt = imageOf(Object.hasOwn(item, f) ? item[f] : (fs as { default?: unknown }).default);
          if (alt)
            found(alt, `${key}.${f}`, whole && itemId ? { prop: whole.prop, itemId, field: f } : undefined, `${key}|${itemId ?? ''}|${f}`);
        }
      }
    }
  }
}

const soImageReadsOf = new WeakMap<ComponentDefinition, { source: string; reads: Map<string, number[]> }>();

/**
 * The images a code component's markup shows (`<SoImage image={...}>`, or `<SoImage {image}>`), as paths of its
 * properties: `image`, an object's field (`featured.image`), or a list's item field (`items.image`), each with where
 * the tags that may show it start. One shown under another name is followed to its property (shownImages). One shown in
 * any form counts, a copy made decorative in some states included (the header's logo beside the site's name): its
 * words show in the others. Tags in a comment, a script or a stylesheet show nothing.
 */
export function soImageReads(def: ComponentDefinition): Map<string, number[]> {
  const source = def.source ?? '';
  const had = soImageReadsOf.get(def);
  if (had?.source === source) return had.reads;
  // The markup alone, at its own offsets.
  const markup = source.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->/g, (m) => ' '.repeat(m.length));
  const tags = [...markup.matchAll(/<SoImage\b/g)].map((m) => ({ at: m.index, exprs: soImageExprs(markup, m.index + '<SoImage'.length) }));
  const reads = (tags.length ? shownImages(source, markup, tags) : new Map<string, number[]>()) ?? namedImages(markup);
  soImageReadsOf.set(def, { source, reads });
  return reads;
}

/**
 * soImageReads for a component whose script can't be read (TypeScript): the names its tags write themselves, an item's
 * through the `{#each items as item}` around the tag.
 */
function namedImages(markup: string): Map<string, number[]> {
  const reads = new Map<string, number[]>();
  const add = (path: string, at: number) => {
    const all = reads.get(path) ?? reads.set(path, []).get(path)!;
    if (!all.includes(at)) all.push(at);
  };
  // The loops open around each tag, innermost last: the list each one goes through, and the name it gives each item.
  const loops: Array<{ list: string; item: string }> = [];
  for (const m of markup.matchAll(/\{#each\s+([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)|\{#each\b|\{\/each\s*\}|<SoImage\b/g)) {
    if (m[0].startsWith('{#each')) loops.push({ list: m[1] ?? '', item: m[2] ?? '' });
    else if (m[0].startsWith('{/each')) loops.pop();
    else
      for (const expr of soImageExprs(markup, m.index + '<SoImage'.length))
        for (const p of expr.matchAll(/(?<![\w$.]|\?\.)([A-Za-z_$][\w$]*)(?:\s*\??\.\s*([A-Za-z_$][\w$]*))?/g)) {
          add(p[1], m.index);
          if (!p[2]) continue;
          add(`${p[1]}.${p[2]}`, m.index);
          const loop = loops.findLast((l) => l.item === p[1]);
          if (loop?.list) add(`${loop.list}.${p[2]}`, m.index);
        }
  }
  return reads;
}

/** The expressions a `<SoImage` tag starting at `start` gives its image: `image={...}`, or the shorthand `{image}`. */
function soImageExprs(source: string, start: number): string[] {
  const out: string[] = [];
  let names = '';
  for (let i = start; i < source.length; i++) {
    const c = source[i];
    if (c === '>' || (c === '/' && source[i + 1] === '>')) break;
    if (c === '"' || c === "'") {
      const end = source.indexOf(c, i + 1);
      if (end < 0) break;
      names += 'v';
      i = end;
    } else if (c === '{') {
      const end = closingBrace(source, i);
      if (end < 0) break;
      const inner = source.slice(i + 1, end).trim();
      if (/(?:^|\s)image\s*=\s*$/.test(names)) out.push(inner);
      else if (!/=\s*$/.test(names) && inner === 'image') out.push('image');
      names += 'v';
      i = end;
    } else names += c;
  }
  return out;
}

/**
 * Whether the site hides a node of a page or shell tree at every size: by its own styles, or a container's around it.
 * `parents` gives each node's container in the tree (treeParents), worked out once for many questions.
 */
export function hiddenInTree(tree: NodeTree, nodeId: string, parents: ReadonlyMap<string, string> = treeParents(tree)): boolean {
  const seen = new Set<string>();
  for (let id: string | undefined = nodeId; id && !seen.has(id); id = parents.get(id)) {
    seen.add(id);
    const n = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
    if (n && typeof n === 'object' && hiddenEverywhere(n.styles, n.kind === 'instance' ? n.overrides?.root : undefined)) return true;
  }
  return false;
}

/** Each node's container in a tree (its parent, or the placement whose slot holds it), by node ID. */
export function treeParents(tree: NodeTree): Map<string, string> {
  const out = new Map<string, string>();
  for (const [id, n] of Object.entries(tree.nodes))
    if (n && typeof n === 'object')
      for (const cl of childLists(n))
        for (const c of Array.isArray(cl.ids) ? cl.ids : []) if (typeof c === 'string' && !out.has(c)) out.set(c, id);
  return out;
}

/** How many images on the site's pages and shell render as placeholders because no image is chosen yet. */
export function placeholderImageCount(state: ProjectState): number {
  let count = 0;
  const pages = state.site.pageOrder.map((id) => state.pages[id]).filter(Boolean);
  // The header and footer each render only when at least one page shows it.
  const shell = SHELL_PARTS.filter((part) => pages.some((p) => showsPart(p, part))).map((part) => state.site.shell[part]);
  const trees = [...shell, ...pages];
  for (const tree of trees)
    walkRendered(state, tree, {
      image: (n, scope) => {
        const img = evaluate(n.image, scope) as ImageValue | undefined;
        if (!img?.assetId || !state.assets.assets[img.assetId]) count++;
      }
    });
  return count;
}

/** Where one use of an image is stored, as an edit names it: the tree's own image node, or a field of a placement in it. */
export type ImageField = { nodeId: string } & Partial<PlacementField>;

/** One image a page or shell tree shows, or would show once it has one (see renderedImages). */
export interface RenderedImage {
  /** Its node: the tree's own, a design's, or a code placement that draws its one image itself. */
  nodeId: string;
  /** The placements entered from the tree down to the design the node belongs to (an ElementRef's instancePath). */
  instancePath: string[];
  /** The items of that design's lists it is shown for, outermost first (an ElementRef's itemPath). */
  itemPath: string[];
  /** Those lists' repeats in the design, outermost first, beside `itemPath`. */
  repeats: string[];
  /**
   * The field a new image for this use alone is written to; null when no field of the tree holds it: an image fixed in
   * a design, an entry's or a computed row's picture, or an item whose ID its list does not give it alone.
   */
  field: ImageField | null;
  /** No image is chosen, or the one chosen is no longer in Assets. */
  unfilled: boolean;
  /** The library image it shows, one inherited from a linked page or a design's default included. */
  shows?: string;
  /** Left out of the page until it has an image (see Visit.hiddenImage): its parent element in the design shows it. */
  box?: string;
  /**
   * A code placement's one image property: `drawn` when its markup shows exactly that property with its one SoImage
   * (see showsWithSoImage), and the files its picture can show now (the original and its smaller copies; none with no
   * image chosen). `item` for one item's picture of a list the code shows one picture per item of (see
   * showsItemsWithSoImage), taken only from that picture.
   */
  code?: { drawn: boolean; files: string[]; item?: true };
  /** For content placed in a design's slot (an Image in a Section): the design it shows in, as `instancePath`,
   *  `itemPath` and `repeats` name an image's own. */
  shownIn?: { instancePath: string[]; itemPath: string[]; repeats: string[] };
  /** The field it shows, whether or not one use of it can be written (see `field`): uses of one field are counted. */
  reads: ImageField | null;
  /** Shown more than once from one walk (slot content a design repeats in each item, or code places as it likes). */
  multiple?: true;
  /** Its layer name, and the title of the item it is shown for. */
  name: string;
  item?: string;
}

/**
 * The image value an image node shows where it renders. An object's field it has no value for shows the property's
 * own default for it, as the page does: an image its condition seemed to leave out is then shown.
 */
function shownImage(state: ProjectState, n: GraphNode & { kind: 'image' }, scope: Scope): unknown {
  const def =
    scope.instance && Object.hasOwn(state.components, scope.instance.definitionId)
      ? state.components[scope.instance.definitionId]
      : undefined;
  const value = evaluate(n.image, scope);
  const b = n.image;
  if (value === undefined && def && isBinding(b) && '$prop' in b && b.field !== undefined) {
    const schema = def.properties[b.$prop];
    if (schema?.type === 'object')
      return Object.hasOwn(schema.default ?? {}, b.field) ? schema.default[b.field] : schema.fields[b.field]?.default;
  }
  return value;
}

/** Whether an image value shows a picture from the library. */
const imageChosen = (state: ProjectState, v: unknown): boolean => {
  const id = (v as ImageValue | undefined)?.assetId;
  return typeof id === 'string' && !!id && Object.hasOwn(state.assets.assets, id);
};

/** `shows` of a RenderedImage, for the image value it renders. */
const showing = (state: ProjectState, v: unknown) => (imageChosen(state, v) ? { shows: (v as ImageValue).assetId! } : {});

/** The repeats above a node in a design, outermost first. */
export function repeatsAbove(tree: NodeTree, nodeId: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (let p = findParent(tree, nodeId); p?.parentId && !seen.has(p.parentId); p = findParent(tree, p.parentId)) {
    seen.add(p.parentId);
    if (tree.nodes[p.parentId]?.kind === 'repeat') out.unshift(p.parentId);
  }
  return out;
}

/** A code component's one image property, when it has exactly one and no list or group holds an image field. */
export function codeImageProp(def: ComponentDefinition): string | null {
  const props = Object.entries(def.properties ?? {});
  const images = props.filter(([, s]) => s?.type === 'image');
  const nested = props.some(
    ([, s]) => (s?.type === 'list' || s?.type === 'object') && Object.values(s.fields ?? {}).some((f) => f?.type === 'image')
  );
  return images.length === 1 && !nested ? images[0][0] : null;
}

/**
 * A code component's one list of pictures (a Gallery's images): the list and its one image field, when no other
 * property, list or group holds an image and the list is the component's own rows, not a feed's.
 */
export function codeImageList(def: ComponentDefinition): { prop: string; field: string } | null {
  const props = Object.entries(def.properties ?? {});
  if (props.some(([, s]) => s?.type === 'image')) return null;
  const holders = props.filter(
    ([, s]) => (s?.type === 'list' || s?.type === 'object') && Object.values(s.fields ?? {}).some((f) => f?.type === 'image')
  );
  if (holders.length !== 1) return null;
  const [prop, schema] = holders[0];
  if (schema.type !== 'list' || schema.feed) return null;
  const fields = Object.entries(schema.fields ?? {}).filter(([, f]) => f?.type === 'image');
  return fields.length === 1 ? { prop, field: fields[0][0] } : null;
}

/** The value branches of an expression: each outcome of a `cond ? a : b` (nested too), or the expression itself. */
export function outcomes(whole: string): string[] {
  const expr = bare(whole);
  const top = (from: number, to: number, at: (i: number, c: string) => boolean | void) => {
    let depth = 0;
    for (let i = from; i < to; i++) {
      const c = expr[i];
      if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) depth--;
      else if (depth === 0 && at(i, c)) return i;
    }
    return -1;
  };
  // A `?` that asks, not one of `?.` or `??`.
  const asks = (i: number, c: string) => c === '?' && expr[i + 1] !== '.' && expr[i + 1] !== '?' && expr[i - 1] !== '?';
  const q = top(0, expr.length, asks);
  if (q < 0) return [expr];
  let nested = 0;
  const colon = top(q + 1, expr.length, (i, c) => {
    if (asks(i, c)) nested++;
    else if (c === ':') return nested-- === 0;
  });
  return colon < 0 ? [expr] : [...outcomes(expr.slice(q + 1, colon)), ...outcomes(expr.slice(colon + 1))];
}

/** Where the string or template literal opening at `open` ends (past a template's `${...}`); -1 when it never does. */
function stringEnd(source: string, open: number): number {
  const q = source[open];
  for (let i = open + 1; i < source.length; i++) {
    const c = source[i];
    if (c === '\\') i++;
    else if (c === q) return i;
    else if (q === '`' && c === '$' && source[i + 1] === '{') {
      i = closingBrace(source, i + 1);
      if (i < 0) return -1;
    }
  }
  return -1;
}

/** Where the `{` at `open` closes, past strings and template literals inside it; -1 when it never does. */
function closingBrace(source: string, open: number): number {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    const c = source[i];
    if (c === '"' || c === "'" || c === '`') {
      i = stringEnd(source, i);
      if (i < 0) return -1;
    } else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i;
  }
  return -1;
}

/**
 * Whether markup could hide what SoImage shows from a reading of its source: an HTML comment (or text that looks like
 * one) holding a `<SoImage>` or a loop's braces, or the image component imported under another name.
 */
function unreadable(source: string): boolean {
  if (/<!--(?:(?!-->)[\s\S])*(?:<SoImage\b|\{[#:/]each\b)/.test(source)) return true;
  return [...source.matchAll(/import\s+([A-Za-z_$][\w$]*)\s+from\s+['"][^'"]*\/Image\.svelte['"]/g)].some((m) => m[1] !== 'SoImage');
}

/** Attributes of SoImage's that would show a picture of their own in place of its image's. */
const OWN_PICTURE = /^(?:src|srcset|sources)$/;

/**
 * Code markup's one `<SoImage>`, and the expression its `image` attribute gives (`image={...}`, or the shorthand
 * `{image}`): null when there is not exactly one, it has no image attribute or more than one, a spread (`{...rest}`)
 * or a picture of its own (`src`, `srcset`, `sources`) could show something else, or the markup can't be read
 * (see unreadable).
 */
function soImageAttr(source: string): { at: number; expr: string } | null {
  if (unreadable(source)) return null;
  const tags = [...source.matchAll(/<SoImage\b/g)];
  if (tags.length !== 1) return null;
  const at = tags[0].index;
  const start = at + '<SoImage'.length;
  let expr: string | null = null;
  // The tag's attributes with every value (and attribute of braces) as one letter: what is left names them.
  let names = '';
  for (let i = start; i < source.length; i++) {
    const c = source[i];
    if (c === '>' || (c === '/' && source[i + 1] === '>')) {
      const named = names.match(/[A-Za-z_$:][\w$:.-]*(?=\s*=)/g) ?? [];
      if (named.some((n) => OWN_PICTURE.test(n))) return null;
      return expr === null ? null : { at, expr };
    }
    if (c === '"' || c === "'") {
      const end = source.indexOf(c, i + 1);
      if (end < 0) return null;
      names += 'v';
      i = end;
    } else if (c === '{') {
      const end = closingBrace(source, i);
      if (end < 0) return null;
      const inner = source.slice(i + 1, end).trim();
      // A value (`image={...}`), or an attribute of its own (`{image}`, `{...rest}`).
      const value = /=\s*$/.test(names);
      const named = value && /(?:^|\s)image\s*=\s*$/.test(names);
      if (!value && inner.startsWith('...')) return null;
      if (!value && OWN_PICTURE.test(inner)) return null;
      if (named || (!value && inner === 'image')) {
        if (expr !== null) return null;
        expr = named ? source.slice(i + 1, end) : 'image';
      }
      names += 'v';
      i = end;
    } else names += c;
  }
  return null;
}

/**
 * What one way an image expression can go shows of `value` (a property, `logo`, or a list item's field, `item.image`):
 * its picture (the value itself, or a copy with settings added, `{ ...logo, decorative: true }`), its thumbnail
 * (`thumbnail(value)`), or something else (null).
 */
function shownOf(o: string, value: string): 'picture' | 'thumbnail' | null {
  const v = value.replace(/[.$?]/g, (c) => `\\${c}`);
  const e = bare(o);
  if (e === value) return 'picture';
  if (new RegExp(`^thumbnail\\(\\s*${v}\\s*\\)$`).test(e)) return 'thumbnail';
  // Settings added to a copy of it, never its picture: no other source, and nothing spread in that could be one.
  const m = e.match(new RegExp(`^\\{\\s*\\.\\.\\.${v}\\s*(?:,([^{}]*))?\\}$`));
  const keys = (m?.[1] ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  return m &&
    keys.every((part) => {
      // A plain name (`alt: ...`, `'alt': ...`, or `alt`), never a computed or spread one, nor one of a picture's own.
      const key = part.match(/^(['"]?)([A-Za-z_$][\w$]*)\1\s*(?::|$)/);
      return !!key && !OWN_PICTURE.test(key[2]);
    })
    ? 'picture'
    : null;
}

/**
 * Whether an image expression gives `value` (a property, `logo`, or a list item's field, `item.image`), whichever way
 * it goes: the value itself, a copy with settings added (`{ ...logo, decorative: true }`) or its thumbnail.
 */
function givesImage(expr: string, value: string): boolean {
  return outcomes(expr).every((o) => shownOf(o, value) !== null);
}

/**
 * Whether code markup shows `prop` with its one SoImage, and nothing else with it: exactly one `<SoImage>`, whose
 * `image` attribute gives, whichever way it goes, the property itself, a copy with settings added
 * (`{ ...logo, decorative: true }`) or its thumbnail. Only then is the one SoImage picture on the page the property's.
 */
export function showsWithSoImage(source: string, prop: string): boolean {
  if (!/^[A-Za-z_$][\w$]*$/.test(prop)) return false;
  const attr = soImageAttr(source);
  return !!attr && givesImage(attr.expr, prop);
}

/**
 * Whether code markup shows each item of list `prop` once, with its one SoImage showing the item's image `field` and
 * nothing else: exactly one `<SoImage>`, inside one `{#each prop as item}` and no other loop or snippet (either could
 * show an item twice), with no `{@const}` that could name another item as it, whose `image` attribute gives `item.field` (a copy or thumbnail of it, as showsWithSoImage
 * allows). Only then is a picture there that shows one item's file that item's.
 */
export function showsItemsWithSoImage(source: string, prop: string, field: string): boolean {
  const name = /^[A-Za-z_$][\w$]*$/;
  if (!name.test(prop) || !name.test(field) || /\{#snippet\b/.test(source)) return false;
  const attr = soImageAttr(source);
  if (!attr) return false;
  const markup = source;
  // The loops open around the SoImage.
  const open: string[] = [];
  for (const m of markup.slice(0, attr.at).matchAll(/\{#each\b|\{\/each\s*\}/g)) {
    if (m[0].startsWith('{/')) {
      if (!open.pop()) return false;
      continue;
    }
    const end = closingBrace(markup, m.index);
    if (end < 0 || end > attr.at) return false;
    open.push(markup.slice(m.index, end + 1));
  }
  if (open.length !== 1) return false;
  const each = open[0].match(/^\{#each\s+([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)\s*(?:,\s*[A-Za-z_$][\w$]*\s*)?(?:\([^()]*\)\s*)?\}$/);
  // A name the markup gives a value of its own (`{@const item = ...}`) may name another item.
  if (!each || each[1] !== prop || /\{@const\b/.test(markup)) return false;
  return givesImage(attr.expr, `${each[2]}.${field}`);
}

/**
 * The picture a part of a code component shows, as a binding the inspector reads it through: the `<SoImage>` that
 * places the part's override class (`so_o?.part`) shows, whichever way its `image` expression goes, a property of the
 * component (`{ $prop }`), an image field of one of its groups (`{ $prop, field }`, read as `group?.image` too) or, for
 * a part rendered once per item of its list (`PartDef.list`), that item's image field (`{ $item }`), each as is, a
 * copy with settings added, or its thumbnail (see givesImage). Null when no one SoImage places the part, its markup
 * can't be read, the name an item goes by is another loop's too, or the picture is anything else (a feed's row, a
 * computed value).
 */
export function codePartImage(def: ComponentDefinition, partId: string): Binding | null {
  const source = def.source;
  const name = /^[A-Za-z_$][\w$]*$/;
  if (def.kind !== 'code' || !source || partId === 'root' || !Object.hasOwn(def.parts, partId) || !name.test(partId) || unreadable(source))
    return null;
  const hook = new RegExp(`\\bso_o\\?\\.${partId.replace(/\$/g, '\\$')}(?![\\w$])`);
  const exprs: string[] = [];
  for (const m of source.matchAll(/<SoImage\b/g)) {
    const tag = tagAttrs(source, m.index + '<SoImage'.length);
    // A tag that can't be read may be the part's own: then which picture it shows can't be told.
    if (!tag) return null;
    const cls = tag.attrs.get('class');
    // Only an expression places the class: plain text naming it is just text.
    if (!cls || !('expr' in cls) || !hook.test(cls.expr)) continue;
    const image = tag.attrs.get('image');
    if (!image || !('expr' in image) || [...tag.attrs.keys()].some((n) => OWN_PICTURE.test(n))) return null;
    exprs.push(image.expr);
  }
  if (exprs.length !== 1) return null;
  const expr = exprs[0];
  const list = repeatedPartList(def, partId);
  if (list) {
    const schema = def.properties[list];
    if (schema?.type !== 'list' || !name.test(list)) return null;
    // The names the list's loops give an item, and no other loop: the picture is one image field of whichever item it is.
    const loops = [...source.matchAll(/\{#each\s+([^}]*?)\s+as\s+([A-Za-z_$][\w$]*)/g)].map((m) => ({ over: m[1].trim(), as: m[2] }));
    const items = loops.filter((l) => l.over === list && loops.every((o) => o.as !== l.as || o.over === list)).map((l) => l.as);
    const fields = Object.entries(schema.fields ?? {}).filter(
      ([f, s]) => s?.type === 'image' && name.test(f) && items.some((it) => givesImage(expr, `${it}.${f}`))
    );
    return fields.length === 1 ? { $item: fields[0][0] } : null;
  }
  const found: Binding[] = [];
  for (const [p, s] of Object.entries(def.properties ?? {})) {
    if (!name.test(p)) continue;
    if (s?.type === 'image' && givesImage(expr, p)) found.push({ $prop: p });
    if (s?.type !== 'object') continue;
    for (const [f, fs] of Object.entries(s.fields ?? {})) {
      if (fs?.type === 'image' && name.test(f) && (givesImage(expr, `${p}.${f}`) || givesImage(expr, `${p}?.${f}`)))
        found.push({ $prop: p, field: f });
    }
  }
  return found.length === 1 ? found[0] : null;
}

/**
 * Whether code markup may give `name` a value of its own anywhere, so the name there may be anything: an `{#each}`
 * item (or its index, or a name its pattern takes apart), a `{@const}`, a snippet's parameter. Read wide: the name
 * anywhere in such a block's opening counts (a loop's list or key, a default, the value a `{@const}` takes), and so
 * does markup that can't be read, so a property is never taken for a local.
 */
function boundInMarkup(source: string, name: string): boolean {
  const s = source.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length));
  const word = new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`);
  for (const m of s.matchAll(/\{\s*(#each|@const|#snippet)(?![\w$])/g)) {
    const end = braceEnd(s, m.index);
    if (end < 0) return true;
    if (word.test(s.slice(m.index + m[0].length, end - 1))) return true;
  }
  return false;
}

/**
 * The properties a code component's part passes whole to a component as `attr`: a component tag that is the part
 * (`<SoLink>`, `<SoImage>`), written `attr={prop}` or `{prop}` for a property named `attr`, with nothing spread into it
 * that could pass another. Never a name the markup gives a value of its own (see boundInMarkup).
 */
function codePartPassed(def: ComponentDefinition, partId: string, attr: string): string[] {
  const source = def.source;
  if (def.kind !== 'code' || !source || partId === 'root' || !Object.hasOwn(def.parts, partId)) return [];
  const out: string[] = [];
  for (const tag of codePartTags(source, partId)) {
    const name = /^<[A-Z][\w$]*/.exec(tag);
    const read = name ? tagAttrs(tag, name[0].length) : null;
    const value = read?.attrs.get(attr);
    const prop = value && 'expr' in value ? value.expr.trim() : '';
    if (/^[A-Za-z_$][\w$]*$/.test(prop) && !boundInMarkup(source, prop) && !out.includes(prop)) out.push(prop);
  }
  return out;
}

/** The properties a code component's part links to (`<SoLink link={primaryLink}>`), so a button's part offers its link beside its label (#3761). */
export function codePartLinkProps(def: ComponentDefinition, partId: string): string[] {
  return codePartPassed(def, partId, 'link');
}

/** The properties a code component's part shows as pictures exactly as held (`<SoImage image={photo}>`, `<SoImage {image}>`), never a copy the code changes (#3761). */
export function codePartImageProps(def: ComponentDefinition, partId: string): string[] {
  return codePartPassed(def, partId, 'image');
}

/**
 * The fields of its list's item that a code component's repeated part shows on its own tags (#4045): the image field
 * its one SoImage shows (see codePartImage), a field whose text the tag marks (`so_text?.('people.name', person.id)`),
 * and with either, a field it links to (`<SoLink link={person.link}>`). Empty for a part that shows no picture or text
 * of the item on its own tags (a card around them, even one that is a link), and for a part not repeated over a list.
 */
export function codePartItemFields(def: ComponentDefinition, partId: string): string[] {
  const list = def.kind === 'code' && def.source && partId !== 'root' ? repeatedPartList(def, partId) : undefined;
  const schema = list ? def.properties[list] : undefined;
  if (!list || schema?.type !== 'list' || !def.source) return [];
  const fields = schema.fields ?? {};
  const out: string[] = [];
  let shows = false;
  const add = (f: string, own = true) => {
    if (!Object.hasOwn(fields, f)) return;
    if (own) shows = true;
    if (!out.includes(f)) out.push(f);
  };
  const image = codePartImage(def, partId);
  if (image && '$item' in image) add(image.$item);
  const esc = list.replace(/\$/g, '\\$');
  // The names its loops give an item, and that no other loop gives one.
  const loops = [...def.source.matchAll(/\{#each\s+([^}]*?)\s+as\s+([A-Za-z_$][\w$]*)/g)].map((m) => ({ over: m[1].trim(), as: m[2] }));
  const items = loops.filter((l) => l.over === list && loops.every((o) => o.as !== l.as || o.over === list)).map((l) => l.as);
  for (const tag of codePartTags(def.source, partId)) {
    for (const m of tag.matchAll(new RegExp(`so_text\\?\\.\\(\\s*(['"])${esc}\\.([A-Za-z][A-Za-z0-9_]*)\\1`, 'g'))) add(m[2]);
    const name = /^<[A-Z][\w$]*/.exec(tag);
    const link = name ? tagAttrs(tag, name[0].length)?.attrs.get('link') : undefined;
    const at = link && 'expr' in link ? /^([A-Za-z_$][\w$]*)\??\.([A-Za-z_$][\w$]*)$/.exec(link.expr.trim()) : null;
    if (at && items.includes(at[1])) add(at[2], false);
  }
  // A link alone may be a whole card's (`<SoLink link={item.link}>` around its title and picture): it names no one field.
  return shows ? out : [];
}

/** A `sizes` the head's preload writes as it is: widths and media conditions, nothing a page escapes or reads otherwise. */
const SIZES_TEXT = /^(?=.*\S)[\w\s().,:%+-]+$/;

/**
 * The attributes the runtime image reads or passes on without changing which picture loads, or how: any other is
 * declined. `frame` (a picture that drifts, see generator/parallax.ts) and `zoom` (a picture that zooms in a box of
 * its own, #4096) only wrap the same <img> in a box.
 */
const PLAIN_IMAGE_ATTR = /^(?:image|eager|sizes|class|fallbackAlt|frame|zoom|style|id|title|(?:data|aria)-[\w-]+|class:[\w-]+)$/;

/**
 * Whether the component's instance script takes `name` as a property under its own name (`let { name } = $props()`,
 * with or without a default) and never declares or assigns it otherwise.
 */
function plainProp(script: string, name: string): boolean {
  // One statement: never a destructuring of something else before it.
  const props = script.match(/\blet\s*\{([^;]*?)\}\s*(?::\s*[\w$.]+(?:<[\w$.,\s]*>)?\s*)?=\s*\$props\(\s*\)/);
  if (!props || /\}\s*(?::\s*[\w$.]+\s*)?=(?![=>])/.test(props[1])) return false;
  const n = name.replace(/\$/g, '\\$');
  if (!new RegExp(`(?:^|,)\\s*${n}\\s*(?:=|,|$)`).test(props[1]) || new RegExp(`:\\s*${n}\\b`).test(props[1])) return false;
  const rest = script.slice(0, props.index) + script.slice(props.index! + props[0].length);
  return !new RegExp(
    `\\b(?:const|let|var|function|class)\\s+${n}\\b|(?<![\\w$.])${n}\\s*(?:[-+*/%&|^]|&&|\\|\\||\\?\\?|\\*\\*|<<|>>>?)?=(?![=>])|(?<![\\w$.])${n}\\s*(?:\\+\\+|--)|(?:\\+\\+|--)\\s*${n}\\b`
  ).test(rest);
}

/**
 * How code markup loads `prop`'s picture first, as the head's preload must ask for it: its one runtime image (the
 * name the instance script imports `runtime/Image.svelte` as) is the first picture the markup shows, outside every
 * block (a `{#key}` aside) and every other component's content, and shows `prop`'s picture, or its runtime thumbnail,
 * whichever way its `image` goes; it loads eagerly (`eager`, `eager={true}`, or `eager={so_eager}` where the placement
 * is handed the flag, `flagged`); it takes no attribute that changes which picture loads or how; and its `sizes` is
 * written out (none is the runtime's 100vw). `prop`, `so_eager` and `thumbnail` must be what they say: the
 * properties under their own names and the runtime's helper. Null for anything else the head cannot read as the page
 * renders it.
 */
export function eagerCodeImage(source: string, prop: string, flagged: boolean): { thumbnail: boolean; sizes: string } | null {
  if (!/^[A-Za-z_$][\w$]*$/.test(prop)) return null;
  const scripts = [...source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
  const instance = scripts.filter((m) => !/\b(?:context\s*=\s*["']module["']|module)\b/.test(m[1]));
  if (instance.length !== 1) return null;
  // Comments left out, so an import written in one is not read.
  const script = instance[0][2].replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
  const imports = [...script.matchAll(/^\s*import\s+([A-Za-z_$][\w$]*)\s+from\s+(['"])[^'"\n]*\/runtime\/Image\.svelte\2\s*;?\s*$/gm)];
  if (imports.length !== 1) return null;
  const name = imports[0][1];
  if (!plainProp(script, prop)) return null;
  // The markup alone, its scripts, styles and comments left out, read in order: expressions and tags whole.
  const markup = source.replace(/<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>|<!--[\s\S]*?-->/g, '');
  // A `{@const}` can name anything after the property.
  if (/\{\s*@const\b/.test(markup)) return null;
  const blocks: string[] = [];
  const components: string[] = [];
  let found: { attrs: Map<string, TagAttr>; blocks: string[]; inside: boolean } | null = null;
  for (let i = 0; i < markup.length;) {
    if (markup[i] === '{') {
      const end = braceEnd(markup, i);
      if (end < 0) return null;
      const block = markup.slice(i + 1, end - 1).match(/^\s*([#/])\s*([a-z]+)/);
      if (block?.[1] === '#') blocks.push(block[2]);
      else if (block?.[1] === '/') blocks.pop();
      i = end;
      continue;
    }
    if (markup[i] !== '<') {
      i++;
      continue;
    }
    const close = markup.slice(i).match(/^<\/\s*([A-Za-z][\w$.:-]*)\s*>/);
    if (close) {
      if (components[components.length - 1] === close[1]) components.pop();
      i += close[0].length;
      continue;
    }
    const tag = markup.slice(i).match(/^<([A-Za-z][\w$.:-]*)/)?.[1];
    if (!tag) {
      i++;
      continue;
    }
    const t = tagAttrs(markup, i + 1 + tag.length);
    if (!t) return null;
    if (tag === name) {
      if (found) return null;
      found = { attrs: t.attrs, blocks: [...blocks], inside: components.length > 0 };
    } else if (!found && /^(?:img|picture|video|iframe|object|embed)$/i.test(tag)) return null;
    // Content given to another component (or to a special element but `svelte:element`) shows where, and whether, it says.
    else if (!t.selfClosing && (/^[A-Z]/.test(tag) || tag.includes('.') || (tag.startsWith('svelte:') && tag !== 'svelte:element')))
      components.push(tag);
    i = t.end;
  }
  if (!found || found.inside || found.blocks.some((b) => b !== 'key')) return null;
  const { attrs } = found;
  if ([...attrs.keys()].some((k) => !PLAIN_IMAGE_ATTR.test(k))) return null;
  const image = attrs.get('image');
  // A long expression is not worth reading branch by branch, nor one with comments between its words.
  if (!image || !('expr' in image) || image.expr.length > 1000 || /\/[*/]/.test(image.expr)) return null;
  const shown = outcomes(image.expr).map((o) => shownOf(o, prop));
  if (shown.some((x) => x === null) || new Set(shown).size !== 1) return null;
  const thumbnail = shown[0] === 'thumbnail';
  const fromRuntime = /^\s*import\s*\{[^}]*\bthumbnail\b[^}]*\}\s*from\s*(['"])[^'"\n]*\/runtime\/util\.js\1/m.test(script);
  if (thumbnail && (!fromRuntime || /\bthumbnail\s+as\b|\bas\s+thumbnail\b|\b(?:const|let|var|function|class)\s+thumbnail\b/.test(script)))
    return null;
  const eager = attrs.get('eager');
  const loads =
    !!eager &&
    ('bare' in eager ||
      ('expr' in eager && (bare(eager.expr) === 'true' || (flagged && bare(eager.expr) === 'so_eager' && plainProp(script, 'so_eager')))));
  if (!loads) return null;
  const sizes = attrs.get('sizes');
  if (!sizes) return { thumbnail, sizes: '100vw' };
  // Written out as a plain list of widths and media conditions, which the head can write the same way.
  return 'text' in sizes && SIZES_TEXT.test(sizes.text) ? { thumbnail, sizes: sizes.text } : null;
}

/** An expression without the parentheses around the whole of it (`(photo)` is `photo`). */
function bare(expr: string): string {
  let e = expr.trim();
  while (e.startsWith('(') && e.endsWith(')')) {
    let depth = 0;
    let whole = true;
    for (let i = 0; i < e.length - 1; i++) {
      if (e[i] === '(') depth++;
      else if (e[i] === ')' && --depth === 0) {
        whole = false;
        break;
      }
    }
    if (!whole) break;
    e = e.slice(1, -1).trim();
  }
  return e;
}

/**
 * Every image a page or shell tree shows, the way the generated pages show them, with the field one use of it is stored
 * in: a page's own image, a placement's image property or the image field of one of its list items (also through a
 * component placed in its design), or a code placement's one image property. Images a design leaves out until they have
 * one are listed too, shown by their parent element, and so are those in a panel the design's UI state can show (a tab
 * not chosen at first), which the page may show now. Code placed inside a design is not.
 */
export function renderedImages(state: ProjectState, tree: NodeTree): RenderedImage[] {
  const out: RenderedImage[] = [];
  /** Whether exactly one item of a placement's list has the ID: an edit names the item by it. */
  const unique = (placementId: string, prop: string, itemId: string) => {
    const inst = tree.nodes[placementId];
    if (inst?.kind !== 'instance') return false;
    const schema = state.components[inst.definitionId]?.properties[prop];
    const list = Object.hasOwn(inst.props, prop) ? inst.props[prop] : schema?.default;
    return Array.isArray(list) && list.filter((x) => !!x && typeof x === 'object' && (x as { id?: unknown }).id === itemId).length === 1;
  };
  const push = (n: GraphNode & { kind: 'image' }, scope: Scope, reportId: string, hidden: boolean) => {
    const def =
      scope.instance && Object.hasOwn(state.components, scope.instance.definitionId)
        ? state.components[scope.instance.definitionId]
        : undefined;
    const value = shownImage(state, n, scope);
    if (hidden && imageChosen(state, value)) hidden = false;
    let box: string | undefined;
    if (hidden) {
      const p = def?.tree ? findParent(def.tree, n.id) : null;
      const parent = p?.parentId ? def?.tree?.nodes[p.parentId] : undefined;
      if (parent?.kind !== 'element') return;
      box = parent.id;
    }
    let field: ImageField | null = null;
    let reads: ImageField | null = null;
    // A page's (or the shell's) own image is its node's; an entry's picture in a collection layout is not one.
    if (!scope.instance) field = reads = isBinding(n.image) ? null : { nodeId: n.id };
    else {
      const f = placementField(n.image, scope);
      reads = f && fieldSchema(state, tree, reportId, f)?.type === 'image' ? { nodeId: reportId, ...f } : null;
      // A computed row's picture is a page's; and inside a list of a design around this one (a card placed in each
      // item), the page tells the items' copies of the image apart by nothing of its own.
      const apart = !(scope.computed && isBinding(n.image) && '$item' in n.image) && (scope.repeats ?? 0) <= (scope.path?.length ?? 0);
      if (reads && apart && (!f!.itemId || unique(reportId, f!.prop, f!.itemId))) field = reads;
    }
    const list = scope.list && def ? def.properties[scope.list] : undefined;
    const titleField = list?.type === 'list' ? list.titleField : undefined;
    const title = titleField ? scope.item?.[titleField] : undefined;
    shownThrough.set(out.length, scope);
    out.push({
      nodeId: n.id,
      instancePath: scope.instances ?? [],
      itemPath: scope.path ?? [],
      repeats: def?.tree ? repeatsAbove(def.tree, n.id) : [],
      field,
      reads,
      ...showing(state, value),
      unfilled: hidden || !imageChosen(state, value),
      ...(box ? { box } : {}),
      ...(scope.shownIn
        ? { shownIn: { instancePath: scope.shownIn.instances, itemPath: scope.shownIn.path, repeats: scope.shownIn.repeats } }
        : {}),
      name: n.name?.trim() || 'Image',
      ...(typeof title === 'string' && title.trim() ? { item: title.trim() } : {})
    });
  };
  // Slot content shown again (by a design that shows its slot once per list item): each image's slots, by its place in
  // `out`, are checked once the walk has found every slot shown more than once.
  const again = new Set<string>();
  const shownThrough = new Map<number, Scope>();
  walkRendered(state, tree, {
    everyState: true,
    again: (slot) => again.add(slot),
    image: (n, scope, reportId) => push(n, scope, reportId, false),
    hiddenImage: (n, scope, reportId) => push(n, scope, reportId, true),
    code: (def, props, _reportId, _placement, n, scope, inDef) => {
      if (inDef) return;
      const file = (f: string) => f.replace(/^static\//, '');
      const filesOf = (v: unknown) => {
        const asset = imageChosen(state, v) ? state.assets.assets[(v as ImageValue).assetId!] : undefined;
        return asset ? [file(asset.file), ...(asset.variants ?? []).map((x) => file(x.file))] : [];
      };
      const prop = codeImageProp(def);
      const list = prop ? null : codeImageList(def);
      if (list) {
        // A list of pictures the code shows one of per item (a Gallery): each item's picture, as the page shows it, is
        // a picture of its own, named on the page by its file. An item with none shows nothing to point at. A list
        // connected to a collection holds its entries' rows.
        const schema = def.properties[list.prop];
        if (
          schema?.type !== 'list' ||
          Object.hasOwn(n.listSources ?? {}, list.prop) ||
          !showsItemsWithSoImage(def.source ?? '', list.prop, list.field)
        )
          return;
        const rows = props[list.prop];
        if (!Array.isArray(rows)) return;
        const stored = Object.hasOwn(n.props, list.prop) ? n.props[list.prop] : schema.default;
        const idOf = (r: unknown) =>
          r && typeof r === 'object' && typeof (r as { id?: unknown }).id === 'string' ? (r as { id: string }).id : '';
        const storedIds = Array.isArray(stored) ? stored.map(idOf) : [];
        // Every other library picture the placement can show (one in an item's text, say): one of those showing the
        // same file as an item's picture can't be told apart from it.
        const elsewhere = new Set<string>();
        const collect = (v: unknown): void => {
          if (!v || typeof v !== 'object') return;
          if (Array.isArray(v)) return v.forEach(collect);
          const assetId = (v as { assetId?: unknown }).assetId;
          if (typeof assetId === 'string') for (const f of filesOf({ assetId })) elsewhere.add(f);
          Object.values(v).forEach(collect);
        };
        for (const [k, v] of Object.entries(props)) if (k !== list.prop) collect(v);
        for (const r of rows) if (r && typeof r === 'object') for (const [k, v] of Object.entries(r)) if (k !== list.field) collect(v);
        rows.forEach((r) => {
          const files = filesOf((r as Record<string, unknown> | null)?.[list.field]);
          if (!files.length) return;
          const id = idOf(r);
          // Written by the item's ID, which only the one stored item may have.
          const named = !!id && storedIds.filter((x) => x === id).length === 1;
          const at = named ? { nodeId: n.id, prop: list.prop, itemId: id, field: list.field } : null;
          const title = schema.titleField ? (r as Record<string, unknown>)[schema.titleField] : undefined;
          shownThrough.set(out.length, scope);
          out.push({
            nodeId: n.id,
            instancePath: scope.instances ?? [],
            itemPath: [],
            repeats: [],
            field: at && !files.some((f) => elsewhere.has(f)) ? at : null,
            reads: at,
            unfilled: false,
            ...showing(state, (r as Record<string, unknown>)[list.field]),
            code: { drawn: true, files, item: true },
            name: schema.fields[list.field]?.label?.trim() || 'Image',
            ...(typeof title === 'string' && title.trim() ? { item: title.trim() } : {})
          });
        });
        return;
      }
      if (!prop) return;
      const value = props[prop] as ImageValue | undefined;
      const chosen = imageChosen(state, value);
      shownThrough.set(out.length, scope);
      out.push({
        nodeId: n.id,
        instancePath: scope.instances ?? [],
        itemPath: [],
        repeats: [],
        field: { nodeId: n.id, prop },
        reads: { nodeId: n.id, prop },
        unfilled: !chosen,
        ...showing(state, value),
        // The page names a picture by its file (see resolveImage): the picture under the pointer is this one only if
        // it shows one of this image's files.
        code: { drawn: showsWithSoImage(def.source ?? '', prop), files: filesOf(value) },
        name: def.properties[prop].label?.trim() || 'Image'
      });
    }
  });
  for (const [i, scope] of shownThrough) if (scope.codeSlot || (scope.slots ?? []).some((k) => again.has(k))) out[i].multiple = true;
  return out;
}

/** One image a page or shell tree shows as an empty placeholder box: no picture is chosen for it (see unfilledImages). */
export interface UnfilledImage {
  /** The tree's node that holds it: the image itself, or the placement it is shown through. */
  nodeId: string;
  /** Where it is in that node, told apart from the node's other images: the placements, design node, field and item. */
  site: string;
  /** Its layer name, or the label of the component field it shows. */
  name: string;
  /** The title of the list item it is shown for. */
  item?: string;
  /** The component field it shows, for an image a placement's own value fills: what to choose a picture in. */
  field?: PlacementField;
}

/** An image value left empty on purpose to be filled: `assetId: null`, and not marked decorative. */
const emptyImage = (v: unknown): boolean =>
  !!v && typeof v === 'object' && !isBinding(v) && (v as ImageValue).assetId === null && (v as ImageValue).decorative !== true;

/**
 * The names a code component's markup can test an image value by: the value's own name (a property, or a list item's
 * field) and every name its script declares from one of them (`const hasMedia = $derived(has(image))`), followed on.
 */
function namesFor(source: string, names: string[]): string[] {
  const out = new Set(names);
  const script = [...source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n');
  // The script's declarations, and the markup's own (`{@const hasMedia = !!image?.src}`), outside its comments.
  const markup = source.replace(/<!--[\s\S]*?-->/g, '');
  const decls = [
    ...script.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^;\n]*)/g),
    ...markup.matchAll(/\{@const\s+([A-Za-z_$][\w$]*)\s*=([^}]*)\}/g)
  ].map((m) => [m[1], m[2]] as const);
  // A name declared more than once (a `{@const}` in each of two blocks) tests the value only where every one of its
  // declarations reads it: one of them may hold something else entirely.
  const byName = new Map<string, string[]>();
  for (const [name, rhs] of decls) byName.set(name, [...(byName.get(name) ?? []), rhs]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [name, all] of byName)
      if (!out.has(name) && all.every((rhs) => [...out].some((n) => mentions(rhs, n)))) (out.add(name), (grew = true));
  }
  return [...out];
}

/** Whether code mentions a name as a name (`image`, `item.image`), not as part of a longer one (`images`, `imageSize`). */
const mentions = (code: string, name: string) => new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(code);

/**
 * Whether code markup may leave its one `<SoImage>` (at `at`) out while the image value is empty: it sits inside a
 * `{#if}` (or a later branch of one) whose conditions test any of `names`, or inside a snippet, which the markup may
 * render anywhere, or only under a condition. Read from the source: a condition testing the value under another name
 * this does not follow shows a placeholder this misses, never one that is not there.
 */
function guardedImage(source: string, at: number, names: string[]): boolean {
  const known = namesFor(source, names);
  return blocksAround(source, at).some((b) => b.block === 'snippet' || b.conditions.some((c) => known.some((n) => mentions(c, n))));
}

/**
 * Whether a code component's one `<SoImage>` sits under a condition only its code can settle (`{#if showPhoto}`), so
 * nobody can say from here that its box shows. A list asked only whether it has items is settled by the item itself.
 */
export function imageShownByCode(def: ComponentDefinition): boolean {
  const source = def.source ?? '';
  const shown = soImageAttr(source);
  // A block's tag quoted in an expression (`{"{/if}"}`) would be read as one: nothing around it is certain.
  const markup = markupOf(source);
  if (
    shown &&
    [...markup.slice(0, shown.at).matchAll(/\{/g)].some((m) => /\{[#:/]/.test(markup.slice(m.index + 1, closingBrace(markup, m.index))))
  )
    return true;
  // The list itself, under its own name: one the script makes of it may hold anything.
  const prop = codeImageList(def)?.prop;
  const list = prop && !new RegExp(`(?:const|let|var)\\s+${prop.replace(/\$/g, '\\$')}\\s*[=:]`).test(source) ? prop : undefined;
  // Asked in so many words whether it has any, by the site's own `has`: any other question (`images.length > 1`) is the code's own.
  const has = /import\s*\{(?:[^}]*,)?\s*has\s*(?:,[^}]*)?\}\s*from\s*['"][^'"]*runtime\//.test(source);
  const any = list ? [...(has ? [`has(${list})`] : []), `${list}.length`, `${list}?.length`, `${list}.length > 0`] : [];
  const settled = (b: MarkupBlock) =>
    b.block === 'key' ||
    (b.block === 'each' && !b.conditions.length && !!list && b.head.replace(/^#\s*each\s+/, '').split(/\s/)[0] === list) ||
    (b.block === 'if' && b.conditions.length === 1 && any.includes(b.conditions[0].trim()));
  return !!shown && !blocksAround(source, shown.at).every(settled);
}

/** The markup alone, at its own offsets: braces in a script, a stylesheet or a comment open no block. */
const markupOf = (source: string) => source.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->/g, (m) => ' '.repeat(m.length));

/** One open markup block: its opening tag's words, and an `{#if}`'s conditions. */
interface MarkupBlock {
  block: string;
  head: string;
  conditions: string[];
}

/** The markup blocks open at `at`, outermost first, with the conditions of each `{#if}` up to the branch `at` is in. */
function blocksAround(source: string, at: number): MarkupBlock[] {
  const markup = markupOf(source);
  const open: MarkupBlock[] = [];
  for (const m of markup.slice(0, at).matchAll(/\{([#:/])\s*([a-z]+)/g)) {
    const end = closingBrace(markup, m.index);
    const inner = end < 0 ? markup.slice(m.index + 1, at) : markup.slice(m.index + 1, end);
    if (m[1] === '#') open.push({ block: m[2], head: inner, conditions: m[2] === 'if' ? [inner.replace(/^#\s*if\b/, '')] : [] });
    else if (m[1] === '/') open.pop();
    // An `{#each}`'s fallback too, which shows for a list with nothing in it.
    else if (m[2] === 'else' && open.length) open[open.length - 1].conditions.push(inner.replace(/^:\s*else\b\s*(?:if\b)?/, ''));
  }
  return open;
}

/**
 * Every image a page or shell tree shows as an empty placeholder box, the way the generated pages show them: an image
 * element (on the page, or in a design it places, a tab not chosen at first included) whose value has no picture
 * chosen (`assetId: null`); and a code placement's one image property, or each item's picture of its one list of
 * pictures, left empty where its markup shows it with no condition on it. An image a design leaves out until it has
 * one (`when` on its own value), one marked decorative, and one whose picture is gone from the library (reported as a
 * missing asset) are not listed, and neither is code placed inside a design. `place` is the collection whose layout a
 * copy of a layout stands for, which the layout itself is known by.
 */
export function unfilledImages(state: ProjectState, tree: NodeTree, place?: Pick<Visit, 'entry' | 'archive'>): UnfilledImage[] {
  const out: UnfilledImage[] = [];
  const seen = new Set<string>();
  const add = (nodeId: string, site: string, name: string, item: unknown, field: PlacementField | null) => {
    const key = `${nodeId}|${site}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      nodeId,
      site: key,
      name,
      ...(typeof item === 'string' && item.trim() ? { item: item.trim() } : {}),
      ...(field ? { field } : {})
    });
  };
  walkRendered(state, tree, {
    ...place,
    everyState: true,
    image: (n, scope, reportId) => {
      if (!emptyImage(shownImage(state, n, scope))) return;
      const def =
        scope.instance && Object.hasOwn(state.components, scope.instance.definitionId)
          ? state.components[scope.instance.definitionId]
          : undefined;
      const list = scope.list && def ? def.properties[scope.list] : undefined;
      const title = list?.type === 'list' && list.titleField ? scope.item?.[list.titleField] : undefined;
      // The field a placement fills it from, when it is the tree's own placement's: not a row a collection or the
      // pages fill, which the Inspector shows as the list's connection rather than an item to open.
      const f = scope.instance && !fromRow(n.image, scope) ? placementField(n.image, scope) : null;
      const field = f && fieldSchema(state, tree, reportId, f)?.type === 'image' ? f : null;
      // Told apart by the placements, the design's node and the items it is shown for, those of a list around the
      // design it is in (a card placed in each item) included.
      add(
        reportId,
        `${(scope.instances ?? []).join('/')}|${n.id}|${(scope.path ?? []).join('/')}|${scope.occurrence ?? ''}`,
        n.name?.trim() || 'Image',
        title,
        field
      );
    },
    code: (def, props, reportId, _placement, n, _scope, inDef) => {
      if (inDef) return;
      const source = def.source ?? '';
      const at = Object.hasOwn(tree.nodes, n.id) ? n.id : reportId;
      const prop = codeImageProp(def);
      if (prop) {
        const shown = soImageAttr(source);
        if (shown && emptyImage(props[prop]) && showsWithSoImage(source, prop) && !guardedImage(source, shown.at, [prop]))
          add(at, `code|${prop}`, def.properties[prop].label?.trim() || 'Image', undefined, { prop });
        return;
      }
      const pictures = codeImageList(def);
      const schema = pictures ? def.properties[pictures.prop] : undefined;
      if (
        !pictures ||
        schema?.type !== 'list' ||
        Object.hasOwn(n.listSources ?? {}, pictures.prop) ||
        !showsItemsWithSoImage(source, pictures.prop, pictures.field)
      )
        return;
      const shown = soImageAttr(source);
      const rows = props[pictures.prop];
      if (!shown || !Array.isArray(rows) || guardedImage(source, shown.at, [pictures.field])) return;
      rows.forEach((r, i) => {
        const row = r && typeof r === 'object' ? (r as Record<string, unknown>) : null;
        if (!row || !emptyImage(row[pictures.field])) return;
        const id = typeof row.id === 'string' ? row.id : '';
        add(
          at,
          `code|${pictures.prop}|${id || i}|${pictures.field}`,
          schema.fields[pictures.field]?.label?.trim() || 'Image',
          schema.titleField ? row[schema.titleField] : undefined,
          id ? { prop: pictures.prop, itemId: id, field: pictures.field } : null
        );
      });
    }
  });
  return out;
}

// ---------------------------------------------------------------------------
// Section links
// ---------------------------------------------------------------------------

/**
 * IDs every page has: the main landmark its layout renders (`<main id="main">`), and `top`, which browsers and the
 * static build both treat as the top of the page.
 */
const LAYOUT_IDS = ['main', 'top'];
const LITERAL_ID = /\sid\s*=\s*(?:"([^"{}\s]+)"|'([^'{}\s]+)')/g;
/** Kept with the source they were read from: an edit can change a definition's source in place. */
const codeIdCache = new WeakMap<ComponentDefinition, { source: string; ids: string[] }>();

/** IDs a code component's markup writes out literally (`id="so-site-nav"`). IDs it computes cannot be known here. */
function literalIds(def: ComponentDefinition): string[] {
  const source = def.source ?? '';
  const known = codeIdCache.get(def);
  if (known?.source === source) return known.ids;
  const ids = [...source.matchAll(LITERAL_ID)].map((m) => m[1] ?? m[2]);
  codeIdCache.set(def, { source, ids });
  return ids;
}

/** The trees a page renders, in order: the shared header when it shows it, its own content, the shared footer when it shows it. */
const renderedTrees = (state: ProjectState, page: PageDoc): NodeTree[] => [
  ...(showsPart(page, 'header') ? [state.site.shell.header] : []),
  page,
  ...(showsPart(page, 'footer') ? [state.site.shell.footer] : [])
];

/**
 * The element IDs a tree renders. Code components add the IDs their markup writes out literally. With \`kept\`, the IDs
 * of panels a component keeps in the page hidden too: IDs taken, though not sections a visitor can see.
 */
function treeIds(state: ProjectState, trees: NodeTree[], out = new Set<string>(), kept = false): Set<string> {
  const visit: Visit = { kept, id: (id) => out.add(id), code: (def) => literalIds(def).forEach((id) => out.add(id)) };
  for (const tree of trees) walkRendered(state, tree, visit);
  return out;
}

/** How many elements render each ID on a page: an ID rendered twice cannot tell its sections apart. */
function idCounts(state: ProjectState, pageId: string): Map<string, number> {
  const out = new Map<string, number>();
  const page = state.pages[pageId];
  // An ID in a panel kept in the page hidden is in its HTML all the same.
  const visit: Visit = { kept: true, id: (id) => out.set(id, (out.get(id) ?? 0) + 1) };
  if (page) for (const tree of renderedTrees(state, page)) walkRendered(state, tree, visit);
  return out;
}

/** The IDs the shared header and the shared footer render, each on every page that shows it. */
export type ShellIds = Record<ShellPart, Set<string>>;

/** No IDs from the shared header or footer: for a page's own IDs alone. */
export const NO_SHELL_IDS: ShellIds = { header: new Set(), footer: new Set() };

/** The IDs the shared header or the shared footer renders. */
const partIds = (state: ProjectState, part: ShellPart) =>
  treeIds(state, [shellFor(state.site.shell[part], siteLanguage(state.site), siteLanguage(state.site))]);

/** The IDs both shared parts render, worked out once for a check over many pages. */
const shellIds = (state: ProjectState): ShellIds => ({ header: partIds(state, 'header'), footer: partIds(state, 'footer') });

/**
 * The element IDs a page's generated HTML will hold: its layout's, its own sections' and elements', and those of the
 * shared header and footer it shows. `shell` passes the header and footer's IDs when already known.
 */
export function pageIds(state: ProjectState, pageId: string, shell?: ShellIds, kept = false): Set<string> {
  const out = new Set(LAYOUT_IDS);
  const page = state.pages[pageId];
  if (!page) return out;
  for (const part of partsShown(page)) {
    // A part with a version of its own for some language renders the one in the page's language (src/shared/shell-languages.ts).
    // NO_SHELL_IDS asks for the page's own IDs alone, whatever the parts hold.
    const ids =
      shell !== NO_SHELL_IDS && shellLanguages(state.site.shell[part]).length
        ? treeIds(state, [pageShell(state, page, part)], new Set(), kept)
        : (shell?.[part] ?? treeIds(state, [state.site.shell[part]], new Set(), kept));
    for (const id of ids) out.add(id);
  }
  return treeIds(state, [page], out, kept);
}

/**
 * The IDs a new page has before it is given sections of its own: its layout's and those of the shared header and
 * footer it shows, as the site's language has them. An import gives a section of a page it makes none of these (#5967).
 */
export function newPageIds(state: ProjectState): Set<string> {
  const shell = shellIds(state);
  return new Set([...LAYOUT_IDS, ...shell.header, ...shell.footer]);
}

/** The IDs a page's elements render, those of the shared header and footer it shows included: not the layout's. */
export function elementIds(state: ProjectState, pageId: string): Set<string> {
  const page = state.pages[pageId];
  if (!page) return new Set();
  return treeIds(state, renderedTrees(state, page));
}

/**
 * The IDs every page that shows a shared part has: where that part's "on this page" links can go. The header and
 * footer can show on different pages, so each has its own.
 */
export function sharedPageIds(state: ProjectState, part: ShellPart): Set<string> {
  const pages = pagesShowing(state, part);
  // A collection's index and archive pages show the header and footer around a list of posts, and no page's sections.
  const archived = archivePages(state).length > 0;
  if (!pages.length && !archived) return new Set(LAYOUT_IDS);
  const shell = shellIds(state);
  const sets = pages.map((p) => pageIds(state, p.id, shell));
  if (archived) sets.push(new Set([...LAYOUT_IDS, ...shell.header, ...shell.footer]));
  return new Set([...sets[0]].filter((id) => sets.every((x) => x.has(id))));
}

/** An HTML id a page renders, with the tree (the page, or the shared header or footer) and the element rendering it. */
export interface IdUse {
  id: string;
  owner: OwnerRef;
  /** The element in that tree: its own node, or the outermost placement it is rendered through. */
  nodeId: string;
}

/** Kept with the source they were read from, as codeIdCache is. */
const markupIdCache = new WeakMap<ComponentDefinition, { source: string; ids: string[] }>();

/**
 * Each `id` a code component's markup writes out literally, as often as it writes it: its script, styles and comments
 * left out, since an id there is no element's. IDs it computes cannot be known here.
 */
function markupIds(def: ComponentDefinition): string[] {
  const source = def.source ?? '';
  const known = markupIdCache.get(def);
  if (known?.source === source) return known.ids;
  const markup = source.replace(/<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>|<!--[\s\S]*?-->/gi, ' ');
  const ids = [...markup.matchAll(LITERAL_ID)].map((m) => m[1] ?? m[2]);
  markupIdCache.set(def, { source, ids });
  return ids;
}

/**
 * Every HTML id one tree of a page renders, once per element rendering it, panels kept in the page hidden included:
 * the ids elements and placements carry, those code writes out literally, and again for content a second slot shows.
 * What a page's own collection loop repeats is the engine's to count (see pipeline/accessibility.ts).
 */
export function treeIdUses(state: ProjectState, owner: OwnerRef, tree: NodeTree): IdUse[] {
  const out: IdUse[] = [];
  // The scope of the node being visited, innermost last: an id is reported before its node is done.
  const scopes: Scope[] = [];
  const bySlot = new Map<string, IdUse[]>();
  const add = (id: string, nodeId: string) => {
    const use = { id, owner, nodeId };
    out.push(use);
    for (const slot of scopes[scopes.length - 1]?.slots ?? []) bySlot.set(slot, [...(bySlot.get(slot) ?? []), use]);
  };
  walkRendered(state, tree, {
    kept: true,
    node: (_n, scope) => void scopes.push(scope),
    done: () => void scopes.pop(),
    id: (id, reportId) => add(id, reportId),
    code: (def, _props, reportId) => markupIds(def).forEach((id) => add(id, reportId)),
    // Content shown through a second slot of the same name renders its ids a second time.
    again: (slot) => {
      for (const use of bySlot.get(slot) ?? []) out.push(use);
    }
  });
  return out;
}

/** The trees a page renders, each with its owner, in order: the shared header when it shows it, its own content, the shared footer when it shows it. */
export function pageTrees(state: ProjectState, page: PageDoc): Array<{ owner: OwnerRef; tree: NodeTree }> {
  // Each in the page's language (src/shared/shell-languages.ts).
  const shell = (part: ShellPart) =>
    showsPart(page, part) ? [{ owner: { kind: 'shell' as const, id: part }, tree: pageShell(state, page, part) }] : [];
  return [...shell('header'), { owner: { kind: 'page', id: page.id }, tree: page }, ...shell('footer')];
}

/** A node a walk went down through: the node, its scope, and the definition it belongs to (none for the tree's own). */
interface WalkStep {
  n: GraphNode;
  scope: Scope;
  def: ComponentDefinition | undefined;
  /** What it hides, once read (see stepHides). */
  hides?: Hides;
}

/** The sizes an element is surely hidden at, and those it is or may be: what can't be told is in the second alone. */
interface Hides {
  sure: ReadonlySet<Size>;
  maybe: ReadonlySet<Size>;
}

const NO_SIZES: ReadonlySet<Size> = new Set();
const ALL_SIZES: ReadonlySet<Size> = new Set(SIZES);
const HIDES_NOTHING: Hides = { sure: NO_SIZES, maybe: NO_SIZES };
const UNTOLD: Hides = { sure: NO_SIZES, maybe: ALL_SIZES };

const union = (a: ReadonlySet<Size>, b: ReadonlySet<Size>): ReadonlySet<Size> => (b.size ? new Set([...a, ...b]) : a);
const both = (a: Hides, b: Hides): Hides => ({ sure: union(a.sure, b.sure), maybe: union(a.maybe, b.maybe) });

/** A display whose effect is plain, which the visibility at each size already counts. */
const PLAIN_DISPLAY = /(^|[;{\s])display\s*:\s*(?:none|(?:inline-)?(?:block|flex|grid))\s*(?=;|$)/gi;
const SETS_DISPLAY = /(?:^|[;{\s])(?:display|(?:content-)?visibility)\s*:/i;

/**
 * What an element's styles hide: `hiddenAt` as its screen sizes say, less certain where a rule for a container's width
 * or a state (hover, say), or custom CSS that can't be read, may hide or show it too.
 */
function settled(hiddenAt: readonly Size[], styles: readonly ResponsiveStyles[]): Hides {
  const sure = new Set(hiddenAt);
  const maybe = new Set(hiddenAt);
  for (const rs of styles)
    for (const [key, st] of Object.entries(rs) as Array<[string, Record<string, unknown> | undefined]>) {
      if (!st || typeof st !== 'object') continue;
      const css = typeof st.customCss === 'string' ? st.customCss : '';
      const unread = SETS_DISPLAY.test(css.replace(PLAIN_DISPLAY, '$1'));
      const [scope, state] = key.split(':');
      const ranged = isContainerScope(scope);
      const sized = !state && !ranged;
      const at = ranged ? SIZES : SIZES.filter((z) => (responsiveScopesAt(z) as string[]).includes(scope));
      if (unread || (!sized && (st.hidden === true || /display\s*:\s*none/i.test(css)))) for (const z of at) maybe.add(z);
      if (unread || (!sized && (st.hidden === false || st.layout !== undefined || SETS_DISPLAY.test(css))))
        // A size's own hide is written again after a container width's display in the same rules.
        for (const z of at) if (state || unread || !ranged || displayWinner([rs], z) !== 'none') sure.delete(z);
    }
  return { sure, maybe };
}

/** A placement with the options bound to a value of the design around it (`outer`) at that value; one bound to UI state stays so. */
function withOptions(inst: InstanceNode, outer: Scope | undefined): InstanceNode {
  if (!outer || outer.unrowed || !Object.values(inst.variants ?? {}).some((v) => isBinding(v))) return inst;
  const variants = Object.fromEntries(
    Object.entries(inst.variants ?? {}).flatMap(([axis, v]) => {
      if (!isBinding(v) || isStateRef(v)) return [[axis, v]];
      const at = evaluate(v, outer);
      return typeof at === 'string' ? [[axis, at]] : [];
    })
  );
  return { ...inst, variants: variants as InstanceNode['variants'] };
}

/** Whether a placement's option that isn't known (one its UI state chooses) may hide a node of its design, or show it. */
const optionDecides = (def: ComponentDefinition, inst: InstanceNode, nodeId: string | undefined) =>
  nodeId !== undefined &&
  Object.entries(inst.variants ?? {}).some(
    ([axis, v]) =>
      typeof v !== 'string' &&
      Object.values(def.variantAxes?.[axis]?.options ?? {}).some((o) => {
        const rs = o?.styles?.[nodeId];
        return (
          mayHide(rs) || Object.values(rs ?? {}).some((st) => st?.layout !== undefined || SETS_DISPLAY.test(String(st?.customCss ?? '')))
        );
      })
  );

/**
 * What the node at `at` of a walk's path hides by itself, with all it holds. A list and a slot have no element of their
 * own, and a placement's is its design's root, read once, at the placement, with every rule that reaches it.
 */
function stepHides(state: ProjectState, path: readonly WalkStep[], at: number): Hides {
  const step = path[at];
  return (step.hides ??= (() => {
    const { n, scope, def } = step;
    if (n.kind === 'repeat' || n.kind === 'slot') return HIDES_NOTHING;
    const placedBy = scope.instance;
    if (def && placedBy && n.kind !== 'instance' && path[at - 1]?.n === placedBy && def.tree?.rootIds[0] === n.id) return HIDES_NOTHING;
    const outer = placedBy && path.slice(0, at).findLast((s) => s.n === placedBy)?.scope;
    const inst = placedBy && withOptions(placedBy, outer);
    if (def && !inst) return UNTOLD;
    if (def && inst && optionDecides(def, inst, n.id)) return UNTOLD;
    let node = n;
    if (n.kind === 'instance') {
      node = withOptions(n, scope);
      const placed = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
      if (placed && optionDecides(placed, node as InstanceNode, placed.tree?.rootIds[0])) return UNTOLD;
    }
    const itemId = typeof scope.item?.id === 'string' ? scope.item.id : undefined;
    const part = def && itemId !== undefined && Object.entries(def.parts).find(([, p]) => p.nodeId === n.id)?.[0];
    const own = def && inst && part && itemId !== undefined ? itemStylesOf(def, inst, part, itemId) : undefined;
    const item = def && inst && part && own ? keepWeakerHides(def, inst, part, own) : undefined;
    const { hiddenAt, styles } = renderedVisibility(state, node, def && inst ? { def, inst, ...(item ? { item } : {}) } : undefined);
    return settled(hiddenAt, styles);
  })());
}

/** What a placement hides of a code component's parts (all but its root), for `itemId` too. */
function codePartsHide(
  def: ComponentDefinition,
  inst: InstanceNode,
  parts: readonly string[] = Object.keys(def.parts ?? {}),
  itemId?: string
): ReadonlySet<Size> {
  let out = NO_SIZES;
  for (const part of parts) {
    if (part === 'root') continue;
    const shared = inst.overrides?.[part];
    const own = itemId ? itemStylesOf(def, inst, part, itemId) : undefined;
    const layers = [shared, own && keepWeakerHides(def, inst, part, own)].filter((l): l is ResponsiveStyles => !!l);
    out = union(out, settled(partHiddenAt(layers), layers).maybe);
  }
  return out;
}

/**
 * What hides what a walk reached through `path`. What a code component's slots hold sits inside some of its parts,
 * which only its markup says, so any of them may hide it.
 */
const pathHides = (state: ProjectState, path: readonly WalkStep[]): Hides =>
  path.reduce((out, { n }, at) => {
    const hides = both(out, stepHides(state, path, at));
    const def = n.kind === 'instance' && Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
    return n.kind === 'instance' && def?.kind === 'code' ? { ...hides, maybe: union(hides.maybe, codePartsHide(def, n)) } : hides;
  }, HIDES_NOTHING);

const showingParts = new WeakMap<ComponentDefinition, { source?: string; byProp: Map<string, string[]> }>();
/** The parts of a code component that link to a property, or show it as text: none when its markup doesn't say. */
function partsShowing(def: ComponentDefinition, prop: string): string[] {
  let known = showingParts.get(def);
  if (!known || known.source !== def.source) showingParts.set(def, (known = { source: def.source, byProp: new Map() }));
  let parts = known.byProp.get(prop);
  if (!parts)
    known.byProp.set(
      prop,
      (parts = Object.keys(def.parts ?? {}).filter(
        (p) => codePartLinkProps(def, p).includes(prop) || codePartTextProps(def.source ?? '', p).includes(prop)
      ))
    );
  return parts;
}

/**
 * The sizes at which a link a code component renders is hidden, or may be: by what is around the placement (`path`,
 * the placement last), and by the part that shows the link, or the text it is in, with the parts around it. Where its
 * markup doesn't say which part that is (a list's links), any part that hides may be the one.
 */
function codeLinkHides(
  state: ProjectState,
  path: readonly WalkStep[],
  def: ComponentDefinition,
  inst: InstanceNode,
  prop: string | undefined,
  itemId: string | undefined
): ReadonlySet<Size> {
  const around = union(pathHides(state, path.slice(0, -1)).maybe, stepHides(state, path, path.length - 1).maybe);
  const showing = prop === undefined ? [] : partsShowing(def, prop);
  return union(
    around,
    showing.length ? codePartsHide(def, inst, withEnclosingParts(def, showing)) : codePartsHide(def, inst, undefined, itemId)
  );
}

/** Where an ID of a tree is hidden: each size every element with it is surely hidden at, with the element to show for it. */
type TargetHiding = ReadonlyMap<Size, string>;

/** The sizes hidden in both, as the first says it. */
const hiddenInBoth = (a: TargetHiding, b: TargetHiding): TargetHiding => new Map([...a].filter(([z]) => b.has(z)));

/**
 * Every ID a tree renders, with the sizes it is surely hidden at: each with the tree's own element that hides it there,
 * the nearest, else the one that holds it. One in a panel its component's state hides, and one shown again through
 * another slot, count as shown: their own styles alone don't say when a visitor can reach them.
 */
function targetHidings(state: ProjectState, tree: NodeTree): Map<string, TargetHiding> {
  interface Use {
    id: string;
    at: TargetHiding;
  }
  const uses: Use[] = [];
  const path: WalkStep[] = [];
  const bySlot = new Map<string, Use[]>();
  const add = (id: string, reportId: string) => {
    const scope = path[path.length - 1]?.scope;
    const sizes = scope?.keptHidden ? NO_SIZES : pathHides(state, path).sure;
    const hider = (z: Size) => path.findLast((s, i) => !s.def && stepHides(state, path, i).sure.has(z))?.n.id ?? reportId;
    const use: Use = { id, at: new Map([...sizes].map((z) => [z, hider(z)])) };
    uses.push(use);
    for (const slot of scope?.slots ?? []) bySlot.set(slot, [...(bySlot.get(slot) ?? []), use]);
  };
  walkRendered(state, tree, {
    kept: true,
    node: (n, scope, _reportId, _inDef, def) => void path.push({ n, scope, def }),
    done: () => void path.pop(),
    id: add,
    code: (def, _props, reportId) => literalIds(def).forEach((id) => add(id, reportId)),
    again: (slot) => {
      for (const use of bySlot.get(slot) ?? []) use.at = new Map();
    }
  });
  const out = new Map<string, TargetHiding>();
  for (const { id, at } of uses) {
    const had = out.get(id);
    out.set(id, had ? hiddenInBoth(had, at) : at);
  }
  return out;
}

/** The section ID a link jumps to, on its own page or another; empty for a link to anywhere else. */
const linkFragment = (link: LinkValue): string =>
  link.type === 'anchor' && typeof link.target === 'string'
    ? link.target.replace(/^#/, '')
    : link.type === 'page' && typeof link.anchor === 'string'
      ? link.anchor
      : '';

/** A link that renders, with what a person would call it. */
interface RenderedLink {
  link: LinkValue;
  label: string;
  reportId: string;
  /** Tells apart links of the same placement: its list item and field, or its position in rich text. */
  key: string;
  /** Inside rich text, where it is changed in the text itself rather than in a link field. */
  inText: boolean;
  /** In a panel kept in the page hidden (a \`kept\` walk): seen only once the panel shows. */
  hidden?: boolean;
  /** The label is not the words visitors see on the link: an element's name, or a field's name, stands in for them. */
  unnamed?: boolean;
  /** In a cell of a table its component shows in full, named by the cell's own words. */
  inTable?: boolean;
  /** For a link to a section: the sizes it is hidden at, or may be. Absent when it surely shows at every size. */
  hiddenAt?: ReadonlySet<Size>;
  /**
   * Set in a component's design, the same in every placement: no field of the placement fills it in (#6046). `in` is
   * the component whose design writes the value out, when the walk can tell; else the one placed holds it somewhere.
   */
  fixed?: { in?: string };
}

/**
 * Whether a value in a design is the design's own, the same in every placement (see RenderedLink.fixed): one that no
 * field of the placement fills in, through however many designs hand it down, and that no collection's rows or entry
 * gives either. Null when one of those fills it in. `holder` is the stored design the value is written out in.
 */
function designSets(v: unknown, scope: Scope, holder: ComponentDefinition | undefined): RenderedLink['fixed'] | null {
  if (!isBinding(v)) return holder ? { in: holder.id } : {};
  return placementField(v, scope) || fromRow(v, scope) || isEntryBinding(v) ? null : {};
}

/** The definition, when it is the project's stored one rather than a design read for a placement (a shipped section's). */
const storedDesign = (state: ProjectState, def: ComponentDefinition | undefined) =>
  def && Object.hasOwn(state.components, def.id) && state.components[def.id] === def ? def : undefined;

/**
 * Whether a code component (`code`) placed in a design gets the link its key names (`prop`, `prop:field` or
 * `prop:item:field`, see codeLinks) from that design alone (see designSets): the property's value there, or the
 * object's field or list item's field the design writes out. A list a collection fills is each row's own, but for an
 * item field no column fills, which shows the section's own default in every row; a list or object the placement
 * hands on whole is the placement's, but for a field its own lacks, which shows that default too.
 */
function designSetsCode(
  state: ProjectState,
  tree: NodeTree,
  reportId: string,
  code: ComponentDefinition,
  n: GraphNode,
  at: string[],
  scope: Scope
): RenderedLink['fixed'] | null {
  if (n.kind !== 'instance') return null;
  // The section's own default for the field, the same everywhere: set in its own design.
  const own = () => {
    const def = storedDesign(state, code);
    return def ? { in: def.id } : {};
  };
  const rows = Object.hasOwn(n.listSources ?? {}, at[0]) ? n.listSources![at[0]] : undefined;
  if (rows) return at.length === 3 && typeof (rows.fields ?? {})[at[2]] !== 'string' ? own() : null;
  const whole = n.props[at[0]];
  // The design around the section: the one the instance walked renders.
  const holder = scope.instance ? storedDesign(state, state.components[scope.instance.definitionId]) : undefined;
  if (isBinding(whole)) {
    const f = at.length > 1 ? placementField(whole, scope) : undefined;
    const schema = f && fieldSchema(state, tree, reportId, f);
    if ((schema?.type === 'list' || schema?.type === 'object') && !Object.hasOwn(schema.fields, at[at.length - 1])) return own();
    return designSets(whole, scope, undefined);
  }
  if (at.length < 2 || !whole || typeof whole !== 'object') return designSets(whole, scope, holder);
  const part = Array.isArray(whole)
    ? (whole as Array<Record<string, unknown>>).find((x) => !!x && typeof x === 'object' && String(x.id) === at[1])?.[at[2]]
    : (whole as Record<string, unknown>)[at[1]];
  return designSets(part, scope, holder);
}

const isLinkValue = (v: unknown): v is LinkValue =>
  !!v && typeof v === 'object' && typeof (v as LinkValue).type === 'string' && 'target' in (v as object);

/** The links in a rich text value, in order. */
function richLinks(value: unknown): RichSpan[] {
  const out: RichSpan[] = [];
  for (const b of toRichText(value)) for (const list of spanRuns(b)) out.push(...wholeLinks(list));
  return out;
}

/** Each link among `spans`, once, with all its words: bold or italic on some of them leaves it one link. */
function wholeLinks(spans: RichSpan[]): RichSpan[] {
  return linkRuns(spans).flatMap(({ link, spans: run }) => (link ? [{ text: run.map((s) => s.text).join(''), link }] : []));
}

/**
 * Links a code component receives: its link properties, the link fields of its lists, and the links in its rich
 * text it takes as blocks (see `codeForm`). Whether its markup shows each one is up to its code; a
 * link paired with a label property is taken to show only when the label does, as the shipped header does. The
 * shipped header (`which`) shows its notice's link only beside the notice's words, which a label alone does not show.
 */
/** The linked spans of a table's cells, row by row in its columns' order, each with its row and column. */
function tableLinks(v: unknown): Array<{ span: RichSpan; rowId: string; columnId: string }> {
  const t = v && typeof v === 'object' && !Array.isArray(v) ? (v as { columns?: unknown; rows?: unknown }) : {};
  const entry = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
  const columns = (Array.isArray(t.columns) ? t.columns : []).filter((c): c is { id: string } => entry(c) && typeof c.id === 'string');
  const out: Array<{ span: RichSpan; rowId: string; columnId: string }> = [];
  for (const r of Array.isArray(t.rows) ? t.rows : [])
    if (entry(r) && typeof r.id === 'string')
      for (const c of columns)
        for (const span of wholeLinks(cellSpans(entry(r.cells) && Object.hasOwn(r.cells, c.id) ? r.cells[c.id] : [])))
          if (isLinkValue(span.link)) out.push({ span, rowId: r.id as string, columnId: c.id });
  return out;
}

function codeLinks(
  def: ComponentDefinition,
  props: Record<string, unknown>,
  reportId: string,
  placement: string,
  out: RenderedLink[],
  which?: string,
  tableAt: (key: string) => string = (key) => `${placement}:${key}`
) {
  const take = (
    schemas: Record<string, PropSchema>,
    values: Record<string, unknown>,
    key: string,
    fallback: { text: string; shown: boolean },
    at: string,
    inObject = false
  ) => {
    const schema = schemas[key];
    // A list item without the field shows the field's default, as the site does.
    const v = Object.hasOwn(values, key) ? values[key] : (schema as { default?: unknown } | undefined)?.default;
    if (codeTakesBlocks(schema))
      richLinks(v).forEach((sp, i) => out.push({ link: sp.link!, label: sp.text.trim(), reportId, key: `${at}:${i}`, inText: true }));
    // A table shown in full shows its cells' links, each named by its words and changed in the cell's text.
    if (schemas === def.properties && publishesTable(def, key))
      tableLinks(v).forEach(({ span, rowId, columnId }, i) =>
        out.push({
          link: span.link!,
          label: span.text.trim(),
          reportId,
          key: `${tableAt(key)}:${rowId}:${columnId}:${i}`,
          inText: true,
          inTable: true
        })
      );
    if (schema?.type !== 'link' || !isLinkValue(v)) return;
    const labelKey = labelKeyFor(key);
    const paired = schemas[labelKey]?.type === 'string';
    // An object's button shows only with words beside it, more than spaces, as the release's `has()` reads them.
    if (paired && (inObject ? !words(values[labelKey]) : !values[labelKey])) return;
    const label = String((paired ? values[labelKey] : undefined) ?? fallback.text).trim();
    out.push({
      link: v,
      label,
      reportId,
      key: at,
      inText: false,
      ...(paired || fallback.shown ? {} : { unnamed: true }),
      // Words of spaces alone: shipped code shows no button for them, and other code may not.
      ...(paired && !label ? { hiddenAt: ALL_SIZES } : {})
    });
  };
  for (const [key, schema] of Object.entries(def.properties)) {
    if (which === 'shell.header' && key === 'noticeLink' && !headerNoticeLinkNamed(props)) continue;
    // The entry a feed leaves out by its link (#6717) is a setting it is read for, never a link it shows.
    if (key === LEAVE_OUT_PROP && choosesEntries(def.properties, key)) continue;
    take(def.properties, props, key, { text: schema.label, shown: false }, `${placement}:${key}`);
    // An object's fields, each named by the label field beside it, else by the object's name. The comparison's third
    // and fourth plans show nothing without a name.
    if (schema.type === 'object') {
      const obj = props[key];
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
      if (
        def.componentId === 'pricing.compare' &&
        COMPARE_PLANS.some((p) => p.optional && p.prop === key) &&
        rendersAsShipped(def) &&
        !words((obj as { name?: unknown }).name)
      )
        continue;
      for (const f of Object.keys(schema.fields))
        take(schema.fields, obj as Record<string, unknown>, f, { text: schema.label, shown: false }, `${placement}:${key}:${f}`, true);
      continue;
    }
    if (schema.type !== 'list' || !Array.isArray(props[key])) continue;
    (props[key] as Array<Record<string, unknown>>).forEach((item, i) => {
      if (!item || typeof item !== 'object') return;
      const title = item[schema.titleField ?? 'label'];
      // A list item's link is named by the item's title (a menu item's words), else by the field's name.
      const named = typeof title === 'string' && !!title.trim();
      // A link the item's click action doesn't follow is never rendered (#4093).
      const unused = itemActionHidden(def, key, item as ListItem);
      for (const [f, fs] of Object.entries(schema.fields))
        if (!unused.includes(f))
          take(
            schema.fields,
            item,
            f,
            { text: named ? title : fs.label, shown: named },
            `${placement}:${key}:${String(item.id ?? i)}:${f}`
          );
    });
  }
}

/** Every link a page or shell tree renders: buttons, links inside rich text, and the links code components receive. */
function renderedLinks(state: ProjectState, tree: NodeTree, everyState = false, kept = false): RenderedLink[] {
  const out: RenderedLink[] = [];
  const hidden = (scope: Scope) => (scope.keptHidden ? { hidden: true } : {});
  // The nodes on the way down, whose styles decide the sizes a link shows at.
  const path: WalkStep[] = [];
  const bySlot = new Map<string, RenderedLink[]>();
  /** Adds the sizes the links from `from` on are hidden at, now the walk is where they are. */
  const sized = (from: number, scope: Scope, hides: (l: RenderedLink) => ReadonlySet<Size> = () => pathHides(state, path).maybe) => {
    for (const l of out.slice(from)) {
      if (!linkFragment(l.link)) continue;
      const at = l.hiddenAt ?? hides(l);
      if (at.size) l.hiddenAt = at;
      for (const slot of scope.slots ?? []) bySlot.set(slot, [...(bySlot.get(slot) ?? []), l]);
    }
  };
  const at = (n: GraphNode, scope: Scope) => `${scope.trail ?? ''}:${n.id}:${String(scope.item?.id ?? '')}`;
  walkRendered(state, tree, {
    everyState,
    kept,
    done: () => void path.pop(),
    // Shown again through another slot, which may show it at other sizes: where it shows is not known.
    again: (slot) => {
      for (const l of bySlot.get(slot) ?? []) l.hiddenAt = ALL_SIZES;
    },
    link: (n, scope, reportId, inDef, _ownId, def) => {
      const from = out.length;
      const link = evaluate(n.link, scope);
      const fixed = inDef ? designSets(n.link, scope, storedDesign(state, def)) : null;
      if (isLinkValue(link))
        out.push({
          link,
          label: String(evaluate(n.label, scope) ?? '').trim(),
          reportId,
          key: at(n, scope),
          inText: false,
          ...hidden(scope),
          ...(fixed ? { fixed } : {})
        });
      sized(from, scope);
    },
    text: (n, scope, reportId, inDef, def) => {
      const from = out.length;
      if (n.rich)
        richLinks(evaluate(n.text, scope)).forEach((sp, i) =>
          out.push({ link: sp.link!, label: sp.text.trim(), reportId, key: `${at(n, scope)}:${i}`, inText: true, ...hidden(scope) })
        );
      else if (n.link !== undefined) {
        // Plain words that lead somewhere as a whole (a linked heading), named by those words. Empty words render
        // unlinked (see the generator's linkedContent), so they lead nowhere.
        const link = evaluate(n.link, scope);
        const label = linkWords(n.text, evaluate(n.text, scope));
        const fixed = inDef ? designSets(n.link, scope, storedDesign(state, def)) : null;
        if (isLinkValue(link) && label)
          out.push({ link, label, reportId, key: at(n, scope), inText: false, ...hidden(scope), ...(fixed ? { fixed } : {}) });
      }
      sized(from, scope);
    },
    // A card links the whole container. One with an action follows its destination only while that action is `link`.
    node: (n, scope, reportId, inDef, inside) => {
      path.push({ n, scope, def: inside });
      if (n.kind !== 'element' || n.link === undefined) return;
      if (n.action !== undefined && n.action !== null && (!actionWraps(n) || evaluate(n.action, scope) !== 'link')) return;
      const from = out.length;
      const link = evaluate(n.link, scope);
      const fixed = inDef ? designSets(n.link, scope, storedDesign(state, inside)) : null;
      if (isLinkValue(link))
        out.push({
          link,
          label: n.name ?? '',
          reportId,
          key: at(n, scope),
          inText: false,
          unnamed: true,
          ...hidden(scope),
          ...(fixed ? { fixed } : {})
        });
      sized(from, scope);
    },
    code: (def, props, reportId, placement, n, scope, inDef) => {
      const from = out.length;
      // A table a design hands on whole is the placement's own: one link however many of the design's parts draw it.
      const tableAt = (key: string) => {
        const f = inDef ? placementField(n.props[key], scope) : undefined;
        return f && f.itemId === undefined && f.field === undefined ? `table:${f.prop}` : `${placement}:${key}`;
      };
      codeLinks(def, props, reportId, placement, out, shippedCode(state, def), tableAt);
      if (scope.keptHidden) for (const l of out.slice(from)) l.hidden = true;
      // A link field of a section placed in a design, which that design sets for every placement.
      if (inDef)
        for (const l of out.slice(from)) {
          if (l.inText || !l.key.startsWith(`${placement}:`)) continue;
          const fixed = designSetsCode(state, tree, reportId, def, n, l.key.slice(placement.length + 1).split(':'), scope);
          if (fixed) l.fixed = fixed;
        }
      sized(from, scope, (l) => {
        // Keyed by its property, then its list item (see codeLinks); a table's cell is keyed otherwise.
        const [prop, item] = l.key.startsWith(`${placement}:`) ? l.key.slice(placement.length + 1).split(':') : [];
        return codeLinkHides(state, path, def, n, prop, item);
      });
      // What the project's own code shows on a link is up to its markup: its settings are no proof of the words.
      // A table it shows in full is the exception: its cells' words are what visitors read.
      if (def.owner !== 'theme') for (const l of out.slice(from)) if (!l.inTable) l.unnamed = true;
    }
  });
  return out;
}

/** A link the shared header or footer shows that goes to a page, with the words visitors see on it. */
export type ShellPageLink = { part: ShellPart; nodeId: string; label: string; pageId: string; anchor?: string };

/**
 * The header and footer links visitors see that go to any of `pageIds`, in order: menu items, buttons, links in
 * text and the links components inside them render. `nodeId` is the header or footer element that holds each one.
 */
export function shellPageLinks(state: ProjectState, pageIds: string[]): ShellPageLink[] {
  const out: ShellPageLink[] = [];
  for (const part of SHELL_PARTS) {
    // A header or footer no page shows has no links visitors see.
    if (!pagesShowing(state, part).length) continue;
    for (const r of renderedLinks(state, state.site.shell[part])) {
      if (r.link.type !== 'page' || !pageIds.includes(r.link.target)) continue;
      out.push({ part, nodeId: r.reportId, label: r.label, pageId: r.link.target, ...(r.link.anchor ? { anchor: r.link.anchor } : {}) });
    }
  }
  return out;
}

export interface SectionLinkIssue {
  /** Where the link is: a page, the shared header or footer, a collection's layout, or a collection entry's text. */
  owner: { kind: 'page' | 'shell' | 'entry' | 'template'; id: string };
  /** The page or shell node that holds it (the instance, for links inside a component). */
  nodeId: string;
  /** The link's text, when it has one. */
  label: string;
  /** A link inside rich text, changed in the text rather than in a link field. */
  inText: boolean;
  /** The section ID it jumps to. */
  fragment: string;
  /** The page it goes to, for a link to a section of another page. */
  pageId?: string;
  /** The entry it goes to, for a link to a place on an entry's page (#6187). */
  entryId?: string;
  /**
   * For a link a component's design sets, the same in every placement (#6046): that component, the one placed at
   * `nodeId` or one inside its design. The placement has no field for it, so it is changed in the design or met by
   * giving a section the ID.
   */
  design?: string;
  /** Which rendered link it is: stable while the link stays in the same node and item. */
  key: string;
  /** The pages it shows on that lack the section, for a link to a section of the page it is on. */
  pages?: string[];
  /**
   * The collection entries it shows on, for a link in the shared header or footer to a section of the page it is on:
   * an entry's page has none of a page's sections, only the layout's and the header and footer's.
   */
  entries?: string[];
  /**
   * The archive pages it shows on (see shared/archives.ts), by address, for a link in the shared header or footer to
   * a section of the page it is on: they have none of a page's sections either.
   */
  archives?: string[];
}

/** Where a link to a section shows while the section is hidden, and the sizes that is so at. */
export interface HiddenSectionPlace {
  sizes: Size[];
  /** The pages, entries and archive pages (by address) with the section, as SectionLinkIssue names those without it. */
  pages: string[];
  entries: string[];
  archives: string[];
}

/**
 * A link visitors see at a size where the section it goes to is hidden: its ID is in the page, so the build and the
 * browser both find it, but there is nothing there to scroll to.
 */
export interface HiddenSectionLink extends Pick<SectionLinkIssue, 'owner' | 'nodeId' | 'label' | 'inText' | 'fragment' | 'pageId' | 'key'> {
  /** Grouped by their sizes. */
  places: HiddenSectionPlace[];
  /** The section: the element that hides it (itself, or one around it), its name, and the entry it was read on in a layout. */
  section: { owner: OwnerRef; nodeId: string; name: string; entryId?: string };
  /** On a page or the shared header or footer: the content field of its node that holds the link, when one does. */
  at?: ContentField;
  /** For a link in a collection's layout: the first published entry whose page shows it so. */
  shownOn?: string;
}

/**
 * Where the not-found page sends the shared header and footer's "on this page" links. It shows the header and
 * footer but none of a page's sections, and a static build refuses a link to a section its page does not have, so a
 * link to a section it lacks goes to that section on the first published page that has it (usually Home). A section
 * no page has stays as it is: every page's build refuses it already.
 */
export function notFoundSectionRoutes(state: ProjectState): Record<string, string> {
  const shell = shellIds(state);
  const pages = state.site.pageOrder.filter((id) => Object.hasOwn(state.pages, id)).map((id) => state.pages[id]);
  // The not-found page shows each shared part a page shows (see generateLayout), and the IDs those parts render.
  const parts = SHELL_PARTS.filter((part) => pages.some((p) => showsPart(p, part)));
  // Every version it can show: the site language's, and a language's own in that language's section.
  const here = new Set([...LAYOUT_IDS, ...parts.flatMap((part) => [...treeIds(state, [state.site.shell[part]])])]);
  const published = pages.filter((p) => !isDraftPage(state, p));
  const ids = new Map<string, Set<string>>();
  const idsOf = (pageId: string) => {
    if (!ids.has(pageId)) ids.set(pageId, pageIds(state, pageId, shell));
    return ids.get(pageId)!;
  };
  const out: Record<string, string> = {};
  // A jump in a panel the header or footer keeps in the page hidden is in the not-found page's HTML too.
  for (const part of parts)
    for (const { link } of renderedLinks(state, state.site.shell[part], false, true)) {
      const fragment = link.type === 'anchor' ? link.target.replace(/^#/, '') : '';
      if (!fragment || here.has(fragment) || Object.hasOwn(out, fragment)) continue;
      // Where the link works: a page that shows its part and has the section, else any page that has it.
      const page =
        published.find((p) => showsPart(p, part) && idsOf(p.id).has(fragment)) ?? published.find((p) => idsOf(p.id).has(fragment));
      if (page) out[fragment] = page.route;
    }
  return out;
}

/**
 * Links that jump to a section the destination page will not have: a page link's section, checked on that page,
 * and an "on this page" link, checked on every page that shows it, collection entries' pages included for the shared
 * header and footer, which every entry shows. A static build refuses these links, and a visitor who follows one lands
 * at the top of the page instead of the section. With `parts`, the links each page and the shared header and footer
 * render, the published entries and the archive pages' addresses are kept between states (CheckParts).
 */
export function missingSectionLinks(state: ProjectState, parts?: CheckParts): SectionLinkIssue[] {
  return sectionLinkIssues(state, parts, false).missing;
}

/**
 * The links to sections that don't work: those to a section the page will not have (see missingSectionLinks), drafts'
 * included, and those the published website shows at a size where the section they go to is hidden. The second are only
 * those surely so: a link hidden wherever its section is (a pair made for one size, say) is not one, nor is one to an
 * ID that another element shown at that size has too. They are looked for unless `withHidden` is false. With `asBuilt`,
 * a section counts wherever its ID is in the page's HTML, a panel kept hidden included, as the build reads it (#6260).
 */
export function sectionLinkIssues(
  state: ProjectState,
  parts?: CheckParts,
  withHidden = true,
  asBuilt = false
): { missing: SectionLinkIssue[]; hidden: HiddenSectionLink[] } {
  const pages = state.site.pageOrder.map((id) => state.pages[id]).filter(Boolean);
  const shell = shellIds(state);
  // Only published entries are pages of the website a build has to follow links on.
  const published = parts ? parts.shared('publishedEntries', () => publishedEntries(state)) : publishedEntries(state);
  // Collections' index and archive pages show the header and footer around a list of entries, with no sections.
  const archivePlaces = () => archivePages(state).map((p) => ({ route: p.route, collectionId: p.collectionId }));
  const archived = parts ? parts.shared('archivePlaces', archivePlaces) : archivePlaces();
  // Each version of the header or footer is on the entries' and archives' pages of the collections whose language
  // picks it (#2126), as on the pages in that language.
  const marks = { header: shellLanguages(state.site.shell.header), footer: shellLanguages(state.site.shell.footer) };
  const markOf = (part: 'header' | 'footer', collectionId: string) =>
    shellMarkFor(marks[part], collectionLanguage(state, state.collections[collectionId]?.settings), siteLanguage(state.site));
  const ids = new Map<string, Set<string>>();
  // A link visitors see at first must find its section on screen. One in a panel kept in the page hidden shows with
  // that panel, so a section in a hidden panel (its own, say) will do: the build finds it in the HTML.
  const idsOf = (pageId: string, shut?: boolean) => {
    const hidden = shut || asBuilt;
    const key = `${hidden ? 'kept' : 'shown'}:${pageId}`;
    if (!ids.has(key)) ids.set(key, pageIds(state, pageId, hidden ? undefined : shell, !!hidden));
    return ids.get(key)!;
  };
  // An entry's page shows the site's layout, the header and footer its collection's language picks, and its
  // collection's layout, around its own text; an archive's, the same header and footer.
  const site = siteLanguage(state.site);
  const languageOf = (collectionId: string) => collectionLanguage(state, state.collections[collectionId]?.settings);
  const shellIdsIn = new Map<string, Set<string>>();
  const entryIdsOf = (shut: boolean | undefined, collectionId: string) => {
    const hidden = shut || asBuilt;
    const language = languageOf(collectionId);
    const key = `${hidden ? 'kept' : 'shown'}:${language.toLowerCase()}`;
    let found = shellIdsIn.get(key);
    if (!found)
      shellIdsIn.set(
        key,
        (found = treeIds(
          state,
          [shellFor(state.site.shell.header, language, site), shellFor(state.site.shell.footer, language, site)],
          new Set(LAYOUT_IDS),
          !!hidden
        ))
      );
    return found;
  };
  // Each published entry's page as the website has it: its collection's layout read for it (what the entry lacks left
  // out), so a section is counted only on the entries that show it. Read only where it can matter: a section ID the
  // stored layout has nowhere is on no entry's page, whatever the entry.
  const articles = published.map((e) => {
    let tree: NodeTree | undefined;
    return { ...e, article: () => (tree ??= entryArticle(state, e.collection, e.entry)) };
  });
  const layoutIds = new Map<string, Set<string>>();
  const storedIdsOf = (collectionId: string, shut?: boolean) => {
    const hidden = shut || asBuilt;
    const key = `${hidden ? 'kept' : 'shown'}:${collectionId}`;
    const template = storedLayout(state, collectionId);
    if (!layoutIds.has(key))
      layoutIds.set(
        key,
        template?.nodes ? treeIds(state, [template], new Set(entryIdsOf(hidden, collectionId)), !!hidden) : entryIdsOf(hidden, collectionId)
      );
    return layoutIds.get(key)!;
  };
  // An entry's page reads what any part of the project but the pages' trees may hold: kept with those (CheckParts).
  const articleIds = parts ? parts.shared('entryPageIds', () => new Map<string, Set<string>>()) : new Map<string, Set<string>>();
  const idsOnEntry = (a: (typeof articles)[number], shut?: boolean) => {
    const hidden = shut || asBuilt;
    // Kept between states by the language too: the header and footer the page shows follow it.
    const key = JSON.stringify([hidden ? 'kept' : 'shown', a.collection.settings.id, a.entry.id, languageOf(a.collection.settings.id)]);
    if (!articleIds.has(key))
      articleIds.set(key, treeIds(state, [a.article()], new Set(entryIdsOf(hidden, a.collection.settings.id)), !!hidden));
    return articleIds.get(key)!;
  };
  // An entry's own text, on the pages that show it: its headings' IDs and its places' within a line (#6187).
  const showsTextOf = parts ? parts.shared('entryShowsText', () => new Map<string, boolean>()) : new Map<string, boolean>();
  const showsText = (a: (typeof articles)[number]) => {
    const key = JSON.stringify([a.collection.settings.id, a.entry.id]);
    if (!showsTextOf.has(key)) showsTextOf.set(key, indexShowsText(a.collection.settings) || showsBody(a.collection, a.article()));
    return showsTextOf.get(key)!;
  };
  const textIds = parts ? parts.shared('entryTextIds', () => new Map<string, Set<string>>()) : new Map<string, Set<string>>();
  const inTextOf = (a: (typeof articles)[number], fragment: string) => {
    if (!textIds.has(a.entry.id)) textIds.set(a.entry.id, new Set(textPlaces(a.entry.body).map((p) => p.id)));
    return textIds.get(a.entry.id)!.has(fragment) && showsBody(a.collection, a.article());
  };
  // The site's own sections and the header's and footer's are on every entry's page; one only the layout has is on
  // the pages of the entries that show it.
  const lacks = (a: (typeof articles)[number], fragment: string, hidden?: boolean) =>
    !inTextOf(a, fragment) &&
    (!storedIdsOf(a.collection.settings.id, hidden).has(fragment) ||
      (!entryIdsOf(hidden, a.collection.settings.id).has(fragment) && !idsOnEntry(a, hidden).has(fragment)));
  /** Whether a link goes to a place its entry's page lacks: one to an entry with no page shows its words alone, or is a draft's to say. */
  let byEntry: Map<string, (typeof articles)[number]> | undefined;
  const lackedThere = (link: LinkValue, hidden?: boolean): boolean => {
    if (link.type !== 'entry' || !link.anchor) return false;
    const to = (byEntry ??= new Map(articles.map((a) => [a.entry.id, a]))).get(link.target);
    return !!to && isEntryPath(to.collection, to.entry) && lacks(to, link.anchor, hidden);
  };
  /** The published entries whose page lacks a section with this ID. */
  const lackingIn = (fragment: string, hidden: boolean | undefined, shown: (collectionId: string) => boolean) =>
    articles.filter((a) => shown(a.collection.settings.id) && lacks(a, fragment, hidden)).map((a) => a.entry.id);
  /** Whether a collection's stored layout has a link these checks follow; its entries' pages are read only then. */
  const layoutLinks = new Map<string, boolean>();
  const hasSectionLinks = (collectionId: string) => {
    if (!layoutLinks.has(collectionId)) {
      const template = storedLayout(state, collectionId);
      // A placed section's links can depend on the words each entry gives it, and a link or rich text field's are each
      // entry's own: a layout with either is always read.
      const placed = !!template?.nodes && Object.values(template.nodes).some((n) => n?.kind === 'instance');
      layoutLinks.set(
        collectionId,
        placed ||
          showsLinkingField(state, collectionId) ||
          (!!template?.nodes &&
            renderedLinks(state, template, false, true).some(
              ({ link }) => ((link.type === 'page' || link.type === 'entry') && !!link.anchor) || link.type === 'anchor'
            ))
      );
    }
    return layoutLinks.get(collectionId)!;
  };
  // The header and footer are checked on the pages that show each: they can differ.
  const sources: Array<{
    owner: SectionLinkIssue['owner'];
    tree: NodeTree;
    on: PageDoc[];
    entry?: (typeof articles)[number];
    shownBy?: (collectionId: string) => boolean;
  }> = [
    // Each language's own version on the pages in that language (src/shared/shell-languages.ts), and on the entries'
    // and archives' pages of the collections in that language.
    ...SHELL_PARTS.flatMap((part) =>
      shellVersions(state, part, pagesShowing(state, part)).map((v) => ({
        owner: { kind: 'shell' as const, id: part },
        tree: v.tree,
        on: v.pages,
        shownBy: (collectionId: string) => markOf(part, collectionId) === v.mark
      }))
    ).filter(
      (src) =>
        src.on.length > 0 ||
        published.some((e) => src.shownBy(e.collection.settings.id)) ||
        archived.some((a) => src.shownBy(a.collectionId))
    ),
    ...pages.map((p) => ({ owner: { kind: 'page' as const, id: p.id }, tree: p as NodeTree, on: [p] })),
    // A collection's layout, as each of its published entries shows it (the entry's page is made when it is read).
    ...articles
      .filter((a) => hasSectionLinks(a.collection.settings.id))
      .map((a) => ({
        owner: { kind: 'template' as const, id: a.collection.settings.id },
        get tree() {
          return a.article();
        },
        on: [] as PageDoc[],
        entry: a
      }))
  ];
  // Where each ID is hidden, read only for the pages a link to a section shows on or goes to.
  type Hiding = { at: TargetHiding; owner: OwnerRef; entryId?: string };
  const treeHidings = new Map<string, Map<string, TargetHiding>>();
  // Each entry's page, like its IDs, is kept between states with what any part of the project but the pages' trees holds.
  const entryHidings = parts ? parts.shared('entryHidings', () => new Map<string, Map<string, TargetHiding>>()) : treeHidings;
  const hidingsOf = (key: string, owner: OwnerRef, tree: () => NodeTree) => {
    let found = treeHidings.get(key);
    if (!found) {
      const t = tree();
      const read = () => targetHidings(state, t);
      treeHidings.set(key, (found = parts ? parts.tree({ owner, tree: t, label: '' }, 'sectionHidings', read) : read()));
    }
    return { owner, found };
  };
  /** Where an ID is hidden on a page made of these trees: where every one that has it hides it. */
  const hidingAmong = (trees: Array<ReturnType<typeof hidingsOf>>, fragment: string): Hiding | undefined => {
    let out = undefined as Hiding | undefined;
    for (const { owner, found } of trees) {
      const at = found.get(fragment);
      if (!at) continue;
      out = out ? { ...out, at: hiddenInBoth(out.at, at) } : { at, owner };
    }
    return out;
  };
  const shellHidings = (part: ShellPart, language: string) => {
    const mark = shellMarkFor(marks[part], language, site);
    return hidingsOf(`${part}:${mark}`, { kind: 'shell', id: part }, () => shellFor(state.site.shell[part], language, site));
  };
  const pageHiding = (page: PageDoc, fragment: string) =>
    LAYOUT_IDS.includes(fragment)
      ? undefined
      : hidingAmong(
          [
            hidingsOf(`page:${page.id}`, { kind: 'page', id: page.id }, () => page),
            ...partsShown(page).map((part) => shellHidings(part, pageLanguage(state.site, page)))
          ],
          fragment
        );
  const collectionShell = (collectionId: string) => SHELL_PARTS.map((part) => shellHidings(part, languageOf(collectionId)));
  const entryHiding = (a: (typeof articles)[number], fragment: string) => {
    const id = a.collection.settings.id;
    if (LAYOUT_IDS.includes(fragment)) return undefined;
    const owner = { kind: 'template' as const, id };
    const template = storedLayout(state, id);
    // The entry's own page is read only for an ID its layout has.
    const inLayout = !!template?.nodes && hidingsOf(`template:${id}`, owner, () => template).found.has(fragment);
    const entryKey = JSON.stringify(['entry', id, a.entry.id]);
    if (inLayout && !entryHidings.has(entryKey)) entryHidings.set(entryKey, targetHidings(state, a.article()));
    const found = hidingAmong([...collectionShell(id), ...(inLayout ? [{ owner, found: entryHidings.get(entryKey)! }] : [])], fragment);
    return found?.owner.kind === 'template' ? { ...found, entryId: a.entry.id } : found;
  };
  const hiddenLinks = new Map<string, HiddenSectionLink>();
  /** Notes that a link shown at some size goes to a section hidden there, on the page, entry or archive page named. */
  const clash = (
    id: string,
    link: () => Omit<HiddenSectionLink, 'places' | 'section'>,
    shownTo: ReadonlySet<Size> | undefined,
    target: Hiding | undefined,
    place: Partial<Omit<HiddenSectionPlace, 'sizes'>>
  ) => {
    const sizes = target ? SIZES.filter((z) => target.at.has(z) && !shownTo?.has(z)) : [];
    if (!target || !sizes.length) return;
    let found = hiddenLinks.get(id);
    if (!found) {
      const { owner, entryId } = target;
      const nodeId = target.at.get(sizes[0])!;
      const l = link();
      const section = { owner, nodeId, name: sectionNamed(state, { owner, nodeId }, l.fragment), ...(entryId ? { entryId } : {}) };
      hiddenLinks.set(id, (found = { ...l, places: [], section }));
    }
    let group = found.places.find((p) => p.sizes.join() === sizes.join());
    if (!group) found.places.push((group = { sizes, pages: [], entries: [], archives: [] }));
    for (const k of ['pages', 'entries', 'archives'] as const) for (const v of place[k] ?? []) if (!group[k].includes(v)) group[k].push(v);
  };
  const onWebsite = (p: PageDoc) => !isDraftPage(state, p);
  const out: SectionLinkIssue[] = [];
  const seen = new Map<string, SectionLinkIssue>();
  // A layout link's entries lacking its section, gathered across the entries' pages before they are written once.
  const lackingOf = new Map<SectionLinkIssue, Set<string>>();
  // Links in a panel kept in the page hidden are in its HTML, where the build follows them; the sections they go to
  // count only where a visitor can see them.
  // A page's links and the shared header's and footer's are their own tree's alone; a layout's, as each entry's page
  // shows them, read what any part of the project but the pages' trees may hold, so each entry's are kept with those.
  const entryLinks = parts?.shared('entryLayoutLinks', () => new Map<string, RenderedLink[]>());
  const linksOf = (src: (typeof sources)[number]): RenderedLink[] => {
    if (!parts || !entryLinks) return renderedLinks(state, src.tree, false, true);
    if (src.owner.kind === 'page' || src.owner.kind === 'shell')
      return parts.tree({ owner: { kind: src.owner.kind, id: src.owner.id }, tree: src.tree, label: '' }, 'sectionLinks', () =>
        renderedLinks(state, src.tree, false, true)
      );
    const key = JSON.stringify([src.owner.id, src.entry?.entry.id ?? null]);
    if (!entryLinks.has(key)) entryLinks.set(key, renderedLinks(state, src.tree, false, true));
    return entryLinks.get(key)!;
  };
  for (const src of sources)
    for (const { link, label, reportId, key, inText, hidden, hiddenAt, fixed } of linksOf(src)) {
      const id = JSON.stringify([src.owner, reportId, key, link.type, link.target, link.anchor ?? '']);
      const jump = linkFragment(link);
      // A link in a panel shut until a visitor opens it says nothing of the sizes it is seen at.
      if (withHidden && jump && !hidden) {
        const found = () => {
          const node = src.owner.kind === 'page' || src.owner.kind === 'shell' ? src.tree.nodes[reportId] : undefined;
          const keyed = node?.kind === 'instance' && state.components[node.definitionId]?.kind === 'code';
          const fields = contentFieldsHolding(state, node, (x) => sameLink(x, link) && linkFragment(x as LinkValue) === jump);
          const at = keyed ? linkField(fields, key) : fields[0];
          return {
            owner: src.owner,
            nodeId: reportId,
            label,
            key,
            inText,
            fragment: jump,
            ...(link.type === 'page' ? { pageId: link.target } : {}),
            ...(at ? { at } : {}),
            ...(src.entry ? { shownOn: src.entry.entry.id } : {})
          };
        };
        const note = (target: Hiding | undefined, place: Partial<HiddenSectionPlace>) => clash(id, found, hiddenAt, target, place);
        const shownBy = src.shownBy;
        // A link only drafts show is on no page of the website.
        const shows =
          src.on.some(onWebsite) ||
          !!src.entry ||
          (!!shownBy && (published.some((e) => shownBy(e.collection.settings.id)) || archived.some((a) => shownBy(a.collectionId))));
        if (link.type === 'page') {
          const page = Object.hasOwn(state.pages, link.target) ? state.pages[link.target] : undefined;
          if (page && onWebsite(page) && shows) note(pageHiding(page, jump), { pages: [page.id] });
        } else {
          for (const p of src.on) if (onWebsite(p)) note(pageHiding(p, jump), { pages: [p.id] });
          if (src.entry) note(entryHiding(src.entry, jump), { entries: [src.entry.entry.id] });
          if (shownBy) {
            for (const a of articles) if (shownBy(a.collection.settings.id)) note(entryHiding(a, jump), { entries: [a.entry.id] });
            for (const a of archived)
              if (shownBy(a.collectionId) && !LAYOUT_IDS.includes(jump))
                note(hidingAmong(collectionShell(a.collectionId), jump), { archives: [a.route] });
          }
        }
      }
      let issue: SectionLinkIssue | null = null;
      // The component whose design sets the link: the one that writes it out, else the one placed where it is reported.
      const placedAt = fixed ? src.tree.nodes[reportId] : undefined;
      const holder = fixed?.in ?? (placedAt?.kind === 'instance' ? placedAt.definitionId : undefined);
      const design = holder ? { design: holder } : {};
      if (link.type === 'page' && link.anchor && Object.hasOwn(state.pages, link.target)) {
        if (!idsOf(link.target, hidden).has(link.anchor))
          issue = { owner: src.owner, nodeId: reportId, key, label, inText, fragment: link.anchor, pageId: link.target, ...design };
      } else if (lackedThere(link, hidden)) {
        issue = { owner: src.owner, nodeId: reportId, key, label, inText, fragment: link.anchor!, entryId: link.target, ...design };
      } else if (link.type === 'anchor' && link.target) {
        const fragment = link.target.replace(/^#/, '');
        const missing = src.on.filter((p) => !idsOf(p.id, hidden).has(fragment)).map((p) => p.id);
        // A language's own header or footer shows on its pages, and on its collections' entries and archives alone.
        const shownBy = src.shownBy;
        const lacking = shownBy
          ? lackingIn(fragment, hidden, shownBy)
          : src.entry && lacks(src.entry, fragment, hidden)
            ? [src.entry.entry.id]
            : [];
        const listing = shownBy
          ? archived.filter((a) => shownBy(a.collectionId) && !entryIdsOf(hidden, a.collectionId).has(fragment)).map((a) => a.route)
          : [];
        if (missing.length || lacking.length || listing.length)
          issue = {
            owner: src.owner,
            nodeId: reportId,
            key,
            label,
            inText,
            fragment,
            pages: missing,
            ...design,
            ...(lacking.length ? { entries: lacking } : {}),
            ...(listing.length ? { archives: listing } : {})
          };
      }
      // A link the walk reaches twice (a repeated slot, say) is reported once; one in a layout, once for all the
      // entries that lack its section. A layout's link that goes somewhere else on another entry's page (a link field
      // it shows) is another.
      if (!issue) continue;
      const had = seen.get(id);
      if (had) {
        if (src.entry && issue.entries?.length) issue.entries.forEach((e) => lackingOf.get(had)?.add(e));
        continue;
      }
      seen.set(id, issue);
      if (src.entry && issue.entries) lackingOf.set(issue, new Set(issue.entries));
      out.push(issue);
    }
  for (const [issue, ids] of lackingOf) issue.entries = [...ids];
  // An entry's text: its page has its own places, the layout's and the header and footer's sections, and none of a page's.
  // The sizes a collection's layout hides its entries' text at, or may; every size where no element of it shows the text.
  const textHides = new Map<string, ReadonlySet<Size>>();
  const textHiddenAt = (collectionId: string) => {
    if (!textHides.has(collectionId)) {
      const tree = storedLayout(state, collectionId);
      const holders = Object.values(tree?.nodes ?? {}).filter((n) => JSON.stringify(n).includes('"$entry":"body"'));
      // Shown twice, either may be the one an entry's page leaves out: it surely shows only where neither is hidden.
      const each = holders.map((holder) => {
        const path: WalkStep[] = [];
        const seen = new Set<string>();
        for (let n: GraphNode | undefined = holder; tree && n && !seen.has(n.id);) {
          seen.add(n.id);
          path.unshift({ n, scope: { props: {} }, def: undefined });
          const parent: string | null | undefined = findParent(tree, n.id)?.parentId;
          n = parent ? tree.nodes[parent] : undefined;
        }
        return pathHides(state, path).maybe;
      });
      textHides.set(collectionId, new Set(SIZES.filter((z) => !each.length || each.some((hides) => hides.has(z)))));
    }
    return textHides.get(collectionId)!;
  };
  const textLinks = parts
    ? parts.shared('entryTextLinks', () => published.map((e) => entryTextLinks(e.entry.body)))
    : published.map((e) => entryTextLinks(e.entry.body));
  for (const [at, a] of articles.entries()) {
    const { entry } = a;
    const owner = { kind: 'entry' as const, id: entry.id };
    const links = textLinks[at];
    // Text the entry's layout does not show has no links a visitor or the build could follow.
    if (!links.length || !showsText(a)) continue;
    links.forEach(({ link, label }, i) => {
      const key = `body:${i}`;
      if (link.type === 'page' && link.anchor && Object.hasOwn(state.pages, link.target)) {
        if (!idsOf(link.target).has(link.anchor))
          out.push({ owner, nodeId: '', key, label, inText: true, fragment: link.anchor, pageId: link.target });
      } else if (lackedThere(link)) {
        out.push({ owner, nodeId: '', key, label, inText: true, fragment: link.anchor!, entryId: link.target });
      } else if (link.type === 'anchor' && link.target) {
        const fragment = link.target.replace(/^#/, '');
        if (lacks(a, fragment)) out.push({ owner, nodeId: '', key, label, inText: true, fragment, entries: [entry.id] });
      }
      const jump = withHidden ? linkFragment(link) : '';
      if (!jump) return;
      const page = link.type === 'page' && Object.hasOwn(state.pages, link.target) ? state.pages[link.target] : undefined;
      if (link.type === 'page' && !(page && onWebsite(page))) return;
      clash(
        JSON.stringify([owner, key]),
        () => ({ owner, nodeId: '', key, label, inText: true, fragment: jump, ...(page ? { pageId: page.id } : {}) }),
        textHiddenAt(a.collection.settings.id),
        page ? pageHiding(page, jump) : entryHiding(a, jump),
        page ? { pages: [page.id] } : { entries: [entry.id] }
      );
    });
  }
  return { missing: out, hidden: [...hiddenLinks.values()] };
}

/** What to call the section a link goes to: its heading as the page's sections are listed, else the element's name. */
function sectionNamed(state: ProjectState, { owner, nodeId }: { owner: OwnerRef; nodeId: string }, fragment: string): string {
  const listed = owner.kind === 'page' ? pageSections(state, owner.id).find((x) => x.anchor === fragment) : undefined;
  if (listed?.label) return listed.label;
  const tree = owner.kind === 'shell' ? state.site.shell[owner.id as ShellPart] : owner.kind === 'page' ? state.pages[owner.id] : undefined;
  const node = (tree ?? storedLayout(state, owner.id))?.nodes?.[nodeId];
  return node ? displayName(state, node) : '';
}

/** The collection entries the website publishes, in the order the site lists them. */
const publishedEntries = (state: ProjectState) => siteEntries(state).filter((e) => !isDraftEntry(e.entry));

/**
 * The links in an entry's text that visitors see, in order, each with its words. Text damaged by a hand edit (a block
 * that is not one, which Project health reports) holds none, and a link with no words shows nothing to follow.
 */
function entryTextLinks(body: unknown): Array<{ link: LinkValue; label: string }> {
  const out: Array<{ link: LinkValue; label: string }> = [];
  const spans = (list: unknown) => {
    for (const s of Array.isArray(list) ? wholeLinks(list as RichSpan[]) : []) {
      const label = typeof s?.text === 'string' ? s.text.trim() : '';
      if (label && s.link && typeof s.link.type === 'string' && typeof s.link.target === 'string') out.push({ link: s.link, label });
    }
  };
  for (const b of Array.isArray(body) ? body : []) {
    if (!isRichBlock(b)) continue;
    spanRuns(b).forEach(spans);
  }
  return out;
}

/** A link visitors would see on the published site that goes to a draft page. */
export interface DraftLink {
  /**
   * Where the link is: a published page, the shared header or footer shown on one, the layout of a collection with a
   * published entry, an archive layout an archive page shows (shownArchiveLayouts), or a published entry's text.
   */
  owner: { kind: 'page' | 'shell' | 'entry' | 'template' | 'archive'; id: string };
  /** The page or shell node that holds it (the instance, for links inside a component). */
  nodeId: string;
  /** The link's text, when it has one. */
  label: string;
  /** Which of the node's links it is (a field, or a link in its text), or `body:N` for the Nth link in an entry's text. */
  key: string;
  /** A link inside rich text. */
  inText: boolean;
  /** The draft page it goes to, or else the draft collection entry (a typed address of the entry's). */
  pageId?: string;
  entryId?: string;
  anchor?: string;
  /** For a link in a collection's layout: the published entry whose page shows it (one of its link fields, say). */
  shownOn?: string;
  /** On a page or the shared header or footer: the content field of its node that holds the link, when one does. */
  at?: ContentField;
}

/** A payment link (#5508) a tree renders, as Project health reports it before the site goes out. */
export interface RenderedPaymentLink {
  link: LinkValue;
  /** The words visitors see on it, or a field's or element's name standing in for them. */
  label: string;
  /** The node that holds it (a placement in a layout is its own). */
  nodeId: string;
  /** Tells apart links of the same node: its list item and field. */
  key: string;
  /** The content field of its node that holds it, when one does. */
  at?: ContentField;
}

/**
 * Every payment link (#5508) `tree` renders, in every state of its panels and toggles (a pricing toggle's yearly plans
 * as well as its monthly ones), each with the field holding it where one can be found, so Project health leads to it.
 */
export function paymentLinksIn(state: ProjectState, owner: OwnerRef, tree: NodeTree): RenderedPaymentLink[] {
  const out: RenderedPaymentLink[] = [];
  const seen = new Set<string>();
  for (const r of renderedLinks(state, tree, true)) {
    if (r.link.type !== 'payment') continue;
    const id = JSON.stringify([r.reportId, r.key]);
    if (seen.has(id)) continue;
    seen.add(id);
    // The field holding it, found by the link itself (a code placement's by its own key), on the node the tree has.
    const node = Object.hasOwn(tree.nodes, r.reportId) ? tree.nodes[r.reportId] : undefined;
    const keyed = node?.kind === 'instance' && state.components[node.definitionId]?.kind === 'code';
    const fields = contentFieldsHolding(state, node, (x) => sameLink(x, r.link));
    const at = keyed ? linkField(fields, r.key) : fields[0];
    out.push({ link: r.link, label: r.label, nodeId: r.reportId, key: r.key, ...(at ? { at } : {}) });
  }
  return out;
}

/** Whether `x` is a stored link going where `link` goes. */
const sameLink = (x: unknown, link: LinkValue) =>
  !!x && typeof x === 'object' && (x as LinkValue).type === link.type && (x as LinkValue).target === link.target;

/**
 * Of the fields holding a link to the same place, the one the rendered link's key names (a code component's link is
 * keyed by its property, and its list item and field): two buttons going to one draft each lead to their own.
 */
function linkField(fields: ContentField[], key: string): ContentField | undefined {
  const parts = new Set(key.split(':'));
  const score = (f: ContentField) =>
    Number(parts.has(f.prop)) + Number(f.itemId !== undefined && parts.has(f.itemId)) + Number(f.field !== undefined && parts.has(f.field));
  return fields.reduce<ContentField | undefined>((best, f) => (!best || score(f) > score(best) ? f : best), undefined);
}

/** A draft a link can lead to: a page, or a collection entry. */
type DraftTarget = { pageId: string; entryId?: undefined } | { entryId: string; pageId?: undefined };

/**
 * What the next website export publishes: the pages, in site order, the collection entries it has a page for, the
 * drafts (pages and entries) it leaves out, and links to them.
 */
export interface PublicationPlan {
  published: PageDoc[];
  drafts: PageDoc[];
  /** The collection entries the website gets a page for, each with its collection and address. */
  publishedEntries: SiteEntry[];
  /**
   * The collection entries the website leaves out: drafts, and entries out of drafts scheduled for later (#5504), told
   * apart by `draft` (#5839). They stay in the author's project.
   */
  draftEntries: SiteEntry[];
  draftLinks: DraftLink[];
}

/** What a website export publishes, by ID: its pages, and its collection entries as `entry:ID`, so no entry shares an ID with a page. */
export function publicationIds(plan: Pick<PublicationPlan, 'published' | 'publishedEntries'>): string[] {
  return [...plan.published.map((p) => p.id), ...plan.publishedEntries.map((e) => `entry:${e.entry.id}`)];
}

/**
 * What a typed web address opens, when it is on the site's own public URL and names one of the addresses `withheld`
 * maps (lowercased) to what is there: a draft's address or an old address that leads to a draft, say.
 */
function targetAtAddress<T extends object>(
  state: ProjectState,
  target: string,
  withheld: Map<string, T>
): (T & { anchor?: string }) | null {
  if (!withheld.size) return null;
  const at = ownSiteAddress(state, target);
  const draft = at && withheld.get(at.route.toLowerCase());
  if (!draft) return null;
  const anchor = at.url.hash.replace(/^#/, '');
  return anchor ? { ...draft, anchor } : draft;
}

/** An old address as ownSiteAddress reads a typed one: lowercased, with a slash at its end, a file's too. */
export const redirectKey = (from: string): string => `${from.replace(/\/$/, '')}/`.toLowerCase();

/**
 * The address of the site a typed web address opens, when it is on the site's own public URL (under its path, when
 * the site is published below one): as a route, decoded, with a slash at its end, the way a static host serves it
 * ("/winter/index.html" is "/winter/"), with the address read. Null for any other address, or while the site has no
 * public URL: only a public URL the site is built from makes an address the site's own.
 */
export function ownSiteAddress(state: ProjectState, target: string): { route: string; url: URL } | null {
  const base = publicUrl(state.site);
  if (!base) return null;
  const site = new URL(base);
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return null;
  }
  if (url.origin !== site.origin) return null;
  const prefix = site.pathname.replace(/\/+$/, '');
  if (prefix && url.pathname !== prefix && !url.pathname.startsWith(prefix + '/')) return null;
  let path = url.pathname.slice(prefix.length) || '/';
  try {
    path = decodeURI(path);
  } catch {
    // Kept as typed: a malformed escape names no page.
  }
  path = path.replace(/\/index\.html$/i, '/');
  return { route: path.endsWith('/') ? path : `${path}/`, url };
}

/**
 * Which pages the website export publishes and which drafts it leaves out, with every link the published pages
 * show (the shared header or footer included, when a published page or entry shows it, and each collection's layout
 * as its published entries and archive pages show it) that goes to a draft: a link
 * to the page, or a typed address on the site's own public URL that opens a draft page or a draft collection entry.
 * Those links would lead visitors to a page the website does not have, so the website export stops until they
 * change. Links on a draft are not checked: the draft is not published.
 */
export function publicationPlan(state: ProjectState, parts?: CheckParts): PublicationPlan {
  const pages = state.site.pageOrder.map((id) => state.pages[id]).filter(Boolean);
  const published = pages.filter((p) => !isDraftPage(state, p));
  const drafts = pages.filter((p) => isDraftPage(state, p));
  const draftLinks: DraftLink[] = [];
  const entries = siteEntries(state);
  const draftEntries = entries.filter((e) => isDraftEntry(e.entry));
  // The entries that get a page are the website's, judged as its export judges them: with the drafts already left out,
  // so a draft that holds an address (a hand-edited clash) never hides the published entry that gets it.
  const live = publishedState(state);
  const publishedEntries = live === state ? entries : siteEntries(live);
  if (!drafts.length && !draftEntries.length) return { published, drafts, publishedEntries, draftEntries, draftLinks };
  const draftIds = new Set(drafts.map((p) => p.id));
  // The addresses visitors would find nothing at: each draft's own, and the old addresses that lead to one.
  const withheld = new Map<string, DraftTarget>([
    ...drafts.map((p): [string, DraftTarget] => [p.route.toLowerCase(), { pageId: p.id }]),
    ...draftEntries.map((e): [string, DraftTarget] => [e.route.toLowerCase(), { entryId: e.entry.id }]),
    // Followed to where each ends, so an old address leading to a draft through others is the draft's too.
    ...liveRedirects(state).flatMap((r): Array<[string, DraftTarget]> =>
      r.page
        ? draftIds.has(r.page.id)
          ? [[redirectKey(r.from), { pageId: r.page.id }]]
          : []
        : r.entry && isDraftEntry(r.entry.entry)
          ? [[redirectKey(r.from), { entryId: r.entry.entry.id }]]
          : []
    )
  ]);
  // A typed address an archive page answers at (a draft's, made before archive pages) leads to the archive, and one
  // an old address is kept working at (a draft's, until it is published) leads where that sends visitors (#1363).
  const archives = archivePages(state);
  for (const p of archives) withheld.delete(p.route.toLowerCase());
  for (const r of liveRedirects(live)) withheld.delete(redirectKey(r.from));
  // An entry shows both shared parts, and its collection's layout; so does a collection's index (an archive page).
  const entryShown = entries.length > draftEntries.length || archives.length > 0;
  const draftEntryIds = new Set(draftEntries.map((e) => e.entry.id));
  // A layout's links go where the layout says, whatever the entry, apart from Previous and Next, which never lead to a
  // draft: one with no link to a page, an entry or an address has none to a draft on any entry's page.
  const mayLink = new Map<string, boolean>();
  const layoutMayLinkToDraft = (collectionId: string) => {
    if (!mayLink.has(collectionId)) {
      const t = state.collections[collectionId]?.settings?.template;
      const placed = !!t?.nodes && Object.values(t.nodes).some((n) => n?.kind === 'instance');
      mayLink.set(
        collectionId,
        !!t?.nodes &&
          (draftIds.size > 0 || draftEntryIds.size > 0 || withheld.size > 0) &&
          (placed || showsLinkingField(state, collectionId) || /"type":"(page|entry|url)"/.test(JSON.stringify(t.nodes)))
      );
    }
    return mayLink.get(collectionId)!;
  };
  const sources: Array<{ owner: DraftLink['owner']; tree: () => NodeTree; shownOn?: string }> = [
    ...published.map((p) => ({ owner: { kind: 'page' as const, id: p.id }, tree: () => p as NodeTree })),
    // Each shared part, when a published page shows it: the header and footer can be on different pages.
    // Each version of its own a language has, where a published page in it shows it (src/shared/shell-languages.ts).
    ...SHELL_PARTS.flatMap((part) => {
      // The versions the website shows: on its pages, entries and the not-found page (websiteShellMarks).
      const shown = websiteShellMarks(state, part, published, entryShown);
      return shellVersions(state, part, published)
        .filter((v) => shown.has(v.mark))
        .map((v) => ({ owner: { kind: 'shell' as const, id: part }, tree: () => v.tree }));
    }),
    // Each collection's layout, as each published entry shows it: its own words on the layout's buttons, and only the
    // elements that entry shows. Read only for a layout that links where a draft could be at all.
    ...entries
      .filter((e) => !draftEntryIds.has(e.entry.id) && layoutMayLinkToDraft(e.collection.settings.id))
      .map((e) => ({
        owner: { kind: 'template' as const, id: e.collection.settings.id },
        tree: () => entryArticle(state, e.collection, e.entry),
        shownOn: e.entry.id
      })),
    // Each archive layout an archive page shows, once: a collection's index shows it with no entry published yet.
    ...shownArchiveLayouts(state, archives).map(({ collectionId, tree }) => ({
      owner: { kind: 'archive' as const, id: collectionId },
      tree: () => tree
    }))
  ];
  // With `parts`, the links each page and shared part renders are kept with its tree, and each entry's page's (which
  // read what any part of the project but the pages' trees may hold) with those; where they go is read afresh.
  const entryLinks = parts?.shared('draftLayoutLinks', () => new Map<string, RenderedLink[]>());
  const linksOf = (src: (typeof sources)[number]): RenderedLink[] => {
    if (!parts || !entryLinks || src.owner.kind === 'archive') return renderedLinks(state, src.tree(), true);
    if (src.owner.kind === 'page' || src.owner.kind === 'shell')
      return parts.tree({ owner: { kind: src.owner.kind, id: src.owner.id }, tree: src.tree(), label: '' }, 'draftLinks', () =>
        renderedLinks(state, src.tree(), true)
      );
    const key = JSON.stringify([src.owner.id, src.shownOn ?? null]);
    if (!entryLinks.has(key)) entryLinks.set(key, renderedLinks(state, src.tree(), true));
    return entryLinks.get(key)!;
  };
  const seen = new Set<string>();
  // A link a visitor reaches by choosing a tab or opening a disclosure goes to the draft as surely as one shown at first.
  for (const src of sources)
    for (const { link, label, reportId, key, inText } of linksOf(src)) {
      const to =
        link.type === 'page' && draftIds.has(link.target)
          ? { pageId: link.target, ...(link.anchor ? { anchor: link.anchor } : {}) }
          : link.type === 'entry' && draftEntryIds.has(link.target)
            ? { entryId: link.target }
            : link.type === 'url'
              ? targetAtAddress(state, link.target, withheld)
              : null;
      if (!to) continue;
      // A link the walk reaches twice (a repeated slot, say) is reported once; one going to another draft on another
      // entry's page (a link field the layout shows) is another.
      const id = JSON.stringify([src.owner, reportId, key, to]);
      if (seen.has(id)) continue;
      seen.add(id);
      // On a page or a shared part, the field holding it, found by the link itself: its node's own, or the placement's.
      const node = src.owner.kind === 'page' || src.owner.kind === 'shell' ? src.tree().nodes[reportId] : undefined;
      // A code placement's link is keyed by its own fields; any other's by its design, which names none of them.
      const keyed = node?.kind === 'instance' && state.components[node.definitionId]?.kind === 'code';
      const fields = contentFieldsHolding(state, node, (x) => sameLink(x, link));
      const at = keyed ? linkField(fields, key) : fields[0];
      draftLinks.push({
        owner: src.owner,
        nodeId: reportId,
        label,
        key,
        inText,
        ...to,
        ...(src.shownOn ? { shownOn: src.shownOn } : {}),
        ...(at ? { at } : {})
      });
    }
  // A published entry's text: a link to a draft entry, a page link to a draft page, or a typed address of one.
  const draftTargetOf = (link: LinkValue | undefined): (DraftTarget & { anchor?: string }) | null =>
    !link || typeof link !== 'object' || typeof link.target !== 'string'
      ? null
      : link.type === 'entry' && draftEntryIds.has(link.target)
        ? { entryId: link.target }
        : link.type === 'page' && draftIds.has(link.target)
          ? { pageId: link.target, ...(link.anchor ? { anchor: link.anchor } : {}) }
          : link.type === 'url'
            ? targetAtAddress(state, link.target, withheld)
            : null;
  for (const { entry, collection } of entries) {
    if (draftEntryIds.has(entry.id)) continue;
    const found: DraftLink[] = [];
    for (const [i, { link, label }] of entryTextLinks(entry.body).entries()) {
      const to = draftTargetOf(link);
      if (to) found.push({ owner: { kind: 'entry', id: entry.id }, nodeId: '', label, key: `body:${i}`, inText: true, ...to });
    }
    // Text the website shows nowhere links nowhere.
    if (found.length && websiteShowsText(state, collection, entry)) draftLinks.push(...found);
  }
  // Each published entry's list fields' rows (#2935), whether or not its collection gives it a page of its own: a link
  // cell, and each link in a rich text cell, as each row reads it (a cell it leaves out reads its default). Keyed by
  // the field, the row's own ID and the cell, so a reorder keeps it; a link in text is named by its words and its cell.
  // A section heading or a picture in a cell's text shows nowhere, so its links go nowhere.
  for (const collection of Object.values(state.collections ?? {})) {
    const lists = Object.entries(collection?.settings?.fields ?? {}).flatMap(([name, f]) =>
      f?.type === 'list' ? [[name, f] as const] : []
    );
    if (!lists.length) continue;
    for (const entry of Object.values(collection.entries ?? {})) {
      if (!entry || typeof entry !== 'object' || isDraftEntry(entry) || !entry.values || typeof entry.values !== 'object') continue;
      for (const [name, f] of lists) {
        if (!Object.hasOwn(entry.values, name)) continue;
        listFieldRows(f, entry.values[name]).forEach((row, index) => {
          for (const [cell, cs] of Object.entries(f.fields ?? {})) {
            if (cs?.type !== 'link' && cs?.type !== 'richtext') continue;
            const where = listCellLabel(f, { index, cell: cs, key: cell });
            const links =
              cs.type === 'link'
                ? [{ link: row[cell] as LinkValue, label: where, inText: false }]
                : entryTextLinks(listCellText(row[cell])).map((l) => ({ link: l.link, label: `${l.label} (${where})`, inText: true }));
            links.forEach(({ link, label, inText }, i) => {
              const to = draftTargetOf(link);
              if (to)
                draftLinks.push({
                  owner: { kind: 'entry', id: entry.id },
                  nodeId: '',
                  label,
                  key: `list:${name}:${row.id}:${cell}${inText ? `:${i}` : ''}`,
                  inText,
                  ...to
                });
            });
          }
        });
      }
    }
  }
  return { published, drafts, publishedEntries, draftEntries, draftLinks };
}

/** A link visitors see on the published website, with where it is, the words on it, and the page it leads to. */
export interface SiteLink {
  /**
   * Where it is: a published page, the shared header or footer (when anything published shows it), a collection's
   * layout as a published entry's page shows it, a collection's archive layout as its archive pages show it, or a
   * published entry's text.
   */
  owner: { kind: 'page' | 'shell' | 'template' | 'archive' | 'entry'; id: string };
  /** The node that holds it (the instance, for a link inside a component); empty in an entry's text. */
  nodeId: string;
  /** Tells apart the links one node holds. */
  key: string;
  /** For a layout's link, the first published entry whose page shows it; for an entry's text, that entry. */
  entryId?: string;
  link: LinkValue;
  /** The words on it, or what stands in for them when `unnamed`. */
  label: string;
  /** Visitors do not see `label` on the link: an element's or a field's name stands in for words it may not have. */
  unnamed?: boolean;
  /** Inside rich text. */
  inText: boolean;
  /** The page it leads to: by a link to the page, or by a typed address of the page (or an old one of it) on the public URL. */
  pageId?: string;
}

/**
 * Every link the published website shows, as `publicationPlan` reads them: the published pages, the shared header
 * and footer while a published page (or entry, or collection index) shows them, each collection's layout as each
 * published entry's page shows it, each archive layout an archive page shows (its fixed links: the entries an archive
 * page lists are linked by the website's own cards), and published entries' text where their layout shows it. A link reached by
 * choosing a tab or opening a disclosure counts as one shown at first. A link the walk reaches twice is listed once.
 */
export function siteLinks(state: ProjectState): SiteLink[] {
  // As one generator run: every post's terms resolve against the same archive pages, worked out once.
  return inGenerationRun(() => linksOfSite(state));
}

function linksOfSite(state: ProjectState): SiteLink[] {
  // Read as the website has it: conditions on a draft, and links to one, are judged as the export judges them.
  const live = publishedState(state);
  const published = live.site.pageOrder
    .filter((id) => Object.hasOwn(live.pages, id) && typeof live.pages[id]?.route === 'string')
    .map((id) => live.pages[id]);
  const entries = siteEntries(live);
  const archived = archivePages(live).length > 0;
  // Addresses the website answers at with a page: each page's own, and the old addresses kept for it.
  const addresses = new Map<string, { pageId: string }>(published.map((p) => [p.route.toLowerCase(), { pageId: p.id }]));
  for (const r of liveRedirects(live)) if (r.page) addresses.set(redirectKey(r.from), { pageId: r.page.id });
  const pageOf = (link: LinkValue): string | undefined => {
    // A link to a draft leads to no page of the website.
    if (link.type === 'page') return published.some((p) => p.id === link.target) ? link.target : undefined;
    return link.type === 'url' ? targetAtAddress(live, link.target, addresses)?.pageId : undefined;
  };
  // A link that goes nowhere renders as no link at all, as does an entry's term or author without an archive to go to,
  // or the site's feed while it has none.
  const leads = (link: LinkValue) =>
    link.type !== 'none' &&
    typeof link.target === 'string' &&
    !!link.target.trim() &&
    ((!link.term && link.authorId === undefined && link.type !== 'feed' && link.type !== 'storefront') ||
      !!resolveLink(link, { state: live }));
  const sources: Array<{ owner: SiteLink['owner']; tree: NodeTree; entryId?: string }> = [
    ...published.map((p) => ({ owner: { kind: 'page' as const, id: p.id }, tree: p as NodeTree })),
    ...SHELL_PARTS.filter((part) => entries.length > 0 || archived || published.some((p) => showsPart(p, part))).map((part) => ({
      owner: { kind: 'shell' as const, id: part },
      tree: live.site.shell[part]
    })),
    ...entries.map((e) => ({
      owner: { kind: 'template' as const, id: e.collection.settings.id },
      tree: entryArticle(live, e.collection, e.entry),
      entryId: e.entry.id
    })),
    // Each archive layout an archive page shows, once: a collection's index shows it with no entry published yet.
    ...shownArchiveLayouts(live).map(({ collectionId, tree }) => ({ owner: { kind: 'archive' as const, id: collectionId }, tree }))
  ];
  const out: SiteLink[] = [];
  const seen = new Set<string>();
  for (const src of sources)
    for (const { link, label, reportId, key, inText, unnamed } of renderedLinks(live, src.tree, true)) {
      if (!leads(link)) continue;
      // A layout's link is listed once, unless another entry's page shows it with other words or another destination.
      const id = JSON.stringify([src.owner, reportId, key, link, label, !!unnamed]);
      if (seen.has(id)) continue;
      seen.add(id);
      const pageId = pageOf(link);
      out.push({
        owner: src.owner,
        nodeId: reportId,
        key,
        ...(src.entryId ? { entryId: src.entryId } : {}),
        link,
        label,
        ...(unnamed ? { unnamed } : {}),
        inText,
        ...(pageId ? { pageId } : {})
      });
    }
  for (const { entry, collection } of entries) {
    // Numbered among all the text's links, so a link's key stays when one before it is changed to go nowhere.
    const links = entryTextLinks(entry.body)
      .map((l, i) => ({ ...l, key: `body:${i}` }))
      .filter(({ link }) => leads(link));
    // Text the website shows nowhere links nowhere.
    if (!links.length || !websiteShowsText(live, collection, entry)) continue;
    for (const { link, label, key } of links) {
      const pageId = pageOf(link);
      out.push({
        owner: { kind: 'entry', id: entry.id },
        nodeId: '',
        key,
        entryId: entry.id,
        link,
        label,
        inText: true,
        ...(pageId ? { pageId } : {})
      });
    }
  }
  return out;
}

/** Where a draft link is: the page or Header/Footer, and the component holding it there. */
export function draftLinkPlace(state: ProjectState, l: DraftLink): string {
  const layout = l.owner.kind === 'template' || l.owner.kind === 'archive' ? state.collections[l.owner.id] : undefined;
  const archive = l.owner.kind === 'archive';
  const tree =
    l.owner.kind === 'shell'
      ? state.site.shell[l.owner.id as 'header' | 'footer']
      : l.owner.kind === 'page'
        ? state.pages[l.owner.id]
        : archive
          ? layout?.settings.archiveTemplate
          : layout?.settings.template;
  const entry = l.owner.kind === 'entry' ? findEntry(state, l.owner.id) : undefined;
  // A layout is named as Project health names it (templateTrees).
  const place =
    l.owner.kind === 'shell'
      ? l.owner.id === 'header'
        ? 'Header'
        : 'Footer'
      : layout
        ? `${layout.settings.name} ${archive ? 'archive layout' : 'layout'}`
        : entry
          ? `${entry.entry.title} (${entry.collection.settings.name})`
          : (state.pages[l.owner.id]?.title ?? 'A page');
  const node = tree?.nodes[l.nodeId];
  return node && node.kind === 'instance' ? `${displayName(state, node)} on ${place}` : place;
}

/**
 * A draft link in words an author can find it by: where it is (the page or Header/Footer, and the component holding
 * it), the words on it, and the draft it goes to. "Feature cards on Home: “See the winter stock” goes to Winter stock
 * preview (/winter-stock-preview/)".
 */
export function describeDraftLink(state: ProjectState, l: DraftLink): string {
  const where = draftLinkPlace(state, l);
  const draft = draftTarget(state, l);
  const to = draft ? `${draft.title} (${draft.route}${l.anchor ? `#${l.anchor}` : ''})` : 'a draft page';
  const waiting = scheduledTarget(state, l);
  const due = waiting ? `, scheduled for ${scheduledMoment(waiting.publishAt, state.site.language)}` : '';
  return `${where}: ${l.label ? `“${l.label}”` : l.inText ? 'a link in the text' : 'a link'} goes to ${to}${due}`;
}

/**
 * The entry a link the website leaves out goes to when it is scheduled (#5504) and not a draft (#6021): it waits only
 * for its time. Read from the entry alone, as the link was found at the moment its time had not come. A stored time
 * that names no moment never arrives, so there is nothing to wait for and it is not one.
 */
export function scheduledTarget(state: ProjectState, l: Pick<DraftLink, 'entryId'>): EntryDoc | undefined {
  const entry = l.entryId !== undefined ? findEntry(state, l.entryId)?.entry : undefined;
  return entry?.draft === false && instantMs(entry.publishAt) !== undefined ? entry : undefined;
}

/**
 * What the links the website leaves out wait for: how many of the pages and entries they go to are drafts, how many are
 * scheduled entries, and when the last of those is due ('' with none).
 */
export function withheldTargets(
  state: ProjectState,
  links: Array<Pick<DraftLink, 'pageId' | 'entryId'>>
): { drafts: number; scheduled: number; until: string } {
  const drafts = new Set<string>();
  const scheduled = new Map<string, string>();
  for (const l of links) {
    const waiting = scheduledTarget(state, l);
    if (waiting) scheduled.set(waiting.id, waiting.publishAt!);
    else drafts.add(l.pageId ?? `entry:${l.entryId}`);
  }
  const last = [...scheduled.values()].sort((a, b) => instantMs(a)! - instantMs(b)!).at(-1);
  return { drafts: drafts.size, scheduled: scheduled.size, until: last ? scheduledMoment(last, state.site.language) : '' };
}

/** Whether a collection's stored layout shows one of its link or rich text fields, whose links are each entry's own. */
function showsLinkingField(state: ProjectState, collectionId: string): boolean {
  const c = Object.hasOwn(state.collections ?? {}, collectionId) ? state.collections[collectionId] : undefined;
  const nodes = c?.settings?.template?.nodes;
  const linking = Object.entries(c?.settings?.fields ?? {}).filter(([, f]) => f?.type === 'link' || f?.type === 'richtext');
  if (!nodes || !linking.length) return false;
  const json = JSON.stringify(nodes);
  return linking.some(([name]) => json.includes(JSON.stringify({ $entry: `field.${name}` })));
}

/** The draft page or collection entry a draft link goes to, by its title and address, while it is there. */
export function draftTarget(state: ProjectState, l: Pick<DraftLink, 'pageId' | 'entryId'>): { title: string; route: string } | undefined {
  if (l.pageId !== undefined) return Object.hasOwn(state.pages, l.pageId) ? state.pages[l.pageId] : undefined;
  const found = l.entryId !== undefined ? findEntry(state, l.entryId) : undefined;
  const route = found ? entryRoute(found.collection, found.entry) : undefined;
  return found && route !== undefined ? { title: found.entry.title, route } : undefined;
}

export interface PageSection {
  /** The page node that is the section (a placed section, a section element or a heading). */
  nodeId: string;
  /** Its visible heading, or a name for it when it has none. */
  label: string;
  /** The ID it already has. Sections without one get one when a link first chooses them. */
  anchor?: string;
  /** Inside another listed section. */
  nested: boolean;
}

export const HEADING = /^h[1-6]$/;

/**
 * The ID a page node renders with: its own anchor, or for a placed section without one, the anchor its component's
 * root carries (`so_id ?? anchor`, through components whose root is another component).
 */
function renderedAnchor(state: ProjectState, n: GraphNode, depth = 0): string | undefined {
  if (n.anchor) return n.anchor;
  if (n.kind !== 'instance' || depth > 10) return undefined;
  const def = state.components[n.definitionId];
  const root = def?.kind === 'managed' ? def.tree?.nodes[def.tree.rootIds[0]] : undefined;
  return root ? renderedAnchor(state, root, depth + 1) : undefined;
}

/** A name for a section without a visible heading: its `heading` property, its layer name or its component's. */
function sectionName(state: ProjectState, n: GraphNode): string {
  const def = n.kind === 'instance' ? state.components[n.definitionId] : undefined;
  const heading = def && n.kind === 'instance' ? effectiveProps(state, def, n, { props: {} }).heading : undefined;
  if (typeof heading === 'string' && heading.trim()) return heading.replace(/\s+/g, ' ').trim();
  return n.name ?? def?.name ?? 'Section';
}

export function headingText(n: GraphNode & { kind: 'text' }, scope: Scope): string {
  const v = evaluate(n.text, scope);
  const text = typeof v === 'string' ? v : typeof v === 'number' ? String(v) : Array.isArray(v) ? richTextToPlain(toRichText(v)) : '';
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * The sections a link can jump to on a page, in page order, each named by the first heading it shows: placed
 * sections (nested ones too), section elements, headings that stand on their own, and anything with an ID.
 * A wrapper whose only heading belongs to a section inside it is left out; the inner section stands for it.
 */
export function pageSections(state: ProjectState, pageId: string): PageSection[] {
  const page = state.pages[pageId];
  if (!page) return [];
  const isSection = (n: GraphNode) =>
    !!renderedAnchor(state, n) ||
    (n.kind === 'instance' && anchorCapable(state, state.components[n.definitionId])) ||
    (n.kind === 'element' && n.tag === 'section');
  interface Open {
    node: GraphNode;
    label: string;
    children: number;
    index: number;
  }
  const list: Array<PageSection & { keep: boolean; parent?: number }> = [];
  const open: Open[] = [];
  const used = new Set<string>();
  const counts = idCounts(state, pageId);
  /**
   * A section's ID. One it only inherits from its component is not its own when other elements render it too: a
   * link to it would go to whichever comes first, and moving the sections would change which one that is.
   */
  const idOf = (n: GraphNode) => {
    const id = renderedAnchor(state, n);
    if (!id || (!n.anchor && (used.has(id) || (counts.get(id) ?? 0) > 1))) return undefined;
    used.add(id);
    return id;
  };
  walkRendered(state, page, {
    enter: (n) => {
      if (isSection(n)) {
        const parent = open[open.length - 1];
        if (parent) parent.children++;
        open.push({ node: n, label: '', children: 0, index: list.length });
        list.push({ nodeId: n.id, label: '', anchor: idOf(n), nested: false, keep: true, parent: parent?.index });
      } else if (n.kind === 'text' && typeof n.tag === 'string' && HEADING.test(n.tag) && !open.length) {
        const label = headingText(n, { props: {} });
        if (label) list.push({ nodeId: n.id, label, anchor: idOf(n), nested: false, keep: true });
      }
    },
    text: (n, scope, _reportId, inDef) => {
      const top = open[open.length - 1];
      if (!top || top.label || !HEADING.test(String(evaluate(n.tag, scope) ?? ''))) return;
      // A heading inside a nested section names that section, not the one around it. One placed on the page after it,
      // back in the outer section's own content, names the outer one; one in a design's tree may be a section of its
      // own that the page does not list, so it does not.
      if (top.children && inDef) return;
      top.label = headingText(n, scope);
    },
    leave: (n) => {
      const top = open[open.length - 1];
      if (top?.node !== n) return;
      open.pop();
      const entry = list[top.index];
      entry.label = top.label;
      if (!top.label) {
        if (top.children && !entry.anchor) entry.keep = false;
        else entry.label = sectionName(state, n);
      }
    }
  });
  // Nested means inside a section that is still listed.
  const listedAbove = (e: (typeof list)[number]): boolean => e.parent !== undefined && (list[e.parent].keep || listedAbove(list[e.parent]));
  return list.filter((e) => e.keep).map((e) => ({ nodeId: e.nodeId, label: e.label, anchor: e.anchor, nested: listedAbove(e) }));
}

/** A new section ID made from a heading ("Get in touch" → "get-in-touch"), numbered when the page already has it. */
export function sectionAnchorFor(label: string, taken: Set<string>): string {
  const base =
    slugify(label)
      .replace(/^[^a-z]+/, '')
      .slice(0, 54)
      .replace(/-+$/, '') || 'section';
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

/**
 * What choosing a section in a link picker does: reuse the ID the section already has, or give it one made from
 * its heading. The edit that gives it one goes in the same batch as the link change, so they save and undo together.
 * `reserved` holds IDs a new one must not take: ones other edits in that batch give out or still mean something else.
 */
export function planSectionPick(
  state: ProjectState,
  pageId: string,
  nodeId: string,
  reserved: Iterable<string> = []
): { anchor: string; operations: EditOperation[] } | null {
  const node = state.pages[pageId]?.nodes[nodeId];
  if (!node) return null;
  const section = pageSections(state, pageId).find((x) => x.nodeId === nodeId);
  if (!section) return node.anchor ? { anchor: node.anchor, operations: [] } : null;
  // An ID the section already renders with is reused, never replaced: other links may jump to it.
  if (section.anchor) return { anchor: section.anchor, operations: [] };
  const owner = { kind: 'page' as const, id: pageId };
  // Not one a panel kept in the page hidden already has: the page's HTML would hold it twice.
  const anchor = sectionAnchorFor(
    section.label,
    new Set([...anchorsInUse(state, owner), ...pageIds(state, pageId, undefined, true), ...reserved])
  );
  return { anchor, operations: [{ type: 'node.setContent', owner, nodeId, field: 'anchor', value: anchor }] };
}

/**
 * An entry's page as the website has it, around its own text: its collection's layout read for the entry. The text
 * itself is left out, since its links are checked as the entry's own, unless `body` asks for the page in full.
 */
export function entryArticle(state: ProjectState, collection: Collection, entry: EntryDoc, opts: { body?: boolean } = {}): NodeTree {
  const tree = materializeTemplate(state, collection, entry, entryNeighbours(state, collection.settings.id, entry.id), {
    readOnly: true,
    body: opts.body === true
  });
  entryTrees.set(tree, { collectionId: collection.settings.id, entryId: entry.id });
  return tree;
}

/** Whether a collection's index shows each entry whole (Full post), its text with it. */
function indexShowsText(settings: CollectionDoc): boolean {
  return hasArchivePages(settings) && !hasArchiveLayout(settings) && resolveArchivePreset(settings).layout === 'full';
}

/** Whether visitors can read a published entry's text on the website: on its own page, or whole on its collection's index. */
export function websiteShowsText(state: ProjectState, collection: Collection, entry: EntryDoc): boolean {
  return indexShowsText(collection.settings) || showsEntryText(state, collection, entry);
}

/** Whether an entry's page shows its text: its collection's layout places the entry's text. */
export function showsEntryText(state: ProjectState, collection: Collection, entry: EntryDoc): boolean {
  return showsBody(collection, entryArticle(state, collection, entry));
}

/** The entry each entry's page read by these checks is for, so its feeds are worked out as that page has them. */
const entryTrees = new WeakMap<NodeTree, { collectionId: string; entryId: string }>();

/** A collection's layout as stored, when it is a tree at all (a damaged one is reported with its settings). */
export function storedLayout(state: ProjectState, collectionId: string): NodeTree | undefined {
  const t = state.collections[collectionId]?.settings?.template;
  if (!(t && typeof t === 'object' && Array.isArray(t.rootIds) && t.nodes && typeof t.nodes === 'object')) return undefined;
  // Read for no entry in particular: its feeds list its own collection's entries, leaving none out.
  if (!entryTrees.has(t)) entryTrees.set(t, { collectionId, entryId: '' });
  return t;
}

/**
 * Why the exported site has no canonical links, social image URLs or sitemap (nor the links that tell search engines
 * about each page's translations, when pages are linked as translations, nor an RSS feed, when it publishes posts): no
 * public URL is set, or the one saved can't be used (saved by hand or by an earlier version). Null when the site has a
 * public URL it was built from. `before`: said before the export, in the future tense.
 */
export function publicUrlWarning(state: ProjectState, before = false): string | null {
  // A value of another kind (a number written by hand) is a URL that can't be used, not a missing one.
  const raw: unknown = state.site.baseUrl;
  const saved = typeof raw === 'string' ? raw.trim() : raw == null ? '' : JSON.stringify(raw);
  const check = checkSiteUrl(saved);
  if (check.ok && check.url && !check.url.startsWith('/')) return null;
  // Search engines read a page's translations only at full addresses, and a feed reader needs each post's, so a site
  // with translated pages loses those links and a site that publishes posts loses its feed.
  const live = publishedState(state);
  const translated = live.site.pageOrder.some((id) => live.pages[id] && pageAlternates(live, live.pages[id]).length > 0);
  const parts = [
    'canonical links',
    'social image URLs',
    ...(translated ? ['search-engine links between translations'] : []),
    'the sitemap',
    ...(hasFeedEntries(state) ? ['the RSS feed'] : [])
  ];
  const omitted = `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  if (!check.ok)
    return `The public site URL “${saved}” can’t be used, so ${before ? `the export will leave out ${omitted}` : `${omitted} were omitted`}. ${check.message} Correct the Public URL in Site settings › Site details.`;
  // Optional: a site handed over without a domain of its own is still a whole website.
  if (check.url)
    return `The public site URL names only the folder ${check.url}, so ${before ? `the export will leave out ${omitted}` : `${omitted} were omitted`}. If the site will have its own address, add it before the folder in Site settings › Site details.`;
  return `No public site URL is set, so ${before ? `the export will leave out ${omitted}` : `${omitted} were omitted`}. If the site will have its own address, add it as the Public URL in Site settings › Site details.`;
}

/** The public URL warning as an export note (`before`: ahead of the export), leading to the Public URL field. */
export function publicUrlNote(state: ProjectState, before = false): ExportNote | null {
  const message = publicUrlWarning(state, before);
  return message ? { message, destination: { kind: 'site', field: 'baseUrl' } } : null;
}
