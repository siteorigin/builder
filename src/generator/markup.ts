/**
 * Svelte markup emission: the elements, text, images, links, icons, dividers, lists, slots and placements of a design's
 * tree, its interactive controls (tabs, disclosures, pressed buttons, items and dialogs), and the editor's
 * instrumentation, which only the instrumented variant carries.
 */
import { workingClickAction } from '@shared/button-actions';
import { BUTTON_ACTION_FILE } from './button-action';
import { parseRatioPair } from '@shared/ratio';
import { DATA_ATTRIBUTE_KINDS, renderedDataAttributes } from '@shared/data-attributes';
import type {
  AppearDelay,
  AppearFrom,
  AppearPreset,
  Binding,
  ComponentDefinition,
  ElementNode,
  GraphNode,
  ImageValue,
  InstanceNode,
  LinkValue,
  ListFeed,
  LinkNode,
  ListProp,
  NodeTree,
  OverlayMode,
  ProjectState,
  PropCondition,
  PropSchema,
  RepeatSource,
  ResponsiveStyles,
  SlotDef,
  StateAction
} from '@shared/types';
import { CODE_TEXT_HOOK, CODE_TEXT_HOOK_JS } from '@shared/code-text';
import {
  isCollectionLoop,
  isRowLoop,
  repeatProp,
  CONTAINER_SCOPES,
  DIVIDER_ICON,
  ELEMENT_TAGS,
  LIST_FEEDS,
  TEXT_TAGS,
  conditionRef,
  isAppearDelay,
  isAppearFrom,
  isAppearPreset,
  isImageAppearPreset,
  isBinding,
  isBindingRef,
  isHeadingTag,
  revealsWords,
  isComparison,
  isStateRef,
  slotChildren,
  slotFallback,
  stateInitial,
  type Condition
} from '@shared/types';
import { INTERACTION_GROUP_CLASS, isInteractionGroup } from '@shared/interaction-groups';
import { hasConditionalDefaults, propRuleState, UNKNOWN, type PropRuleState } from '@shared/prop-rules';
import { gridTemplateShares, wideOnlyStyle, withColumnSizes, stylePropVar, STYLE_BINDING_KINDS, INSET_SIDES } from '@shared/styles';
import { SCREEN_SIZES, responsiveScopesAt, screenBucketAppliesAt, type ScreenSize } from '@shared/responsive-scopes';
import { ICONS } from '@shared/icons';
import { resolveAssetIcon } from '@shared/asset-icons';
import { pickImagesField } from '@shared/image-lists';
import { richTextToPlain, toRichText } from '@shared/richtext';
import { axesOf, codeAxisProps, selectedVariants, selectedVariantStyles } from '@shared/variants';
import { photoVariants } from './photo-tone';
import { itemOverrideClass, liveItemStyles, placementItems, repeatedPartList } from '@shared/item-styles';
import { propBindingSchema } from '@shared/bindings';
import { isDateFieldValue } from '@shared/dates';
import { codeEntryQueries, entryQuery, entryQueryKey, feedLimit, feedRowFields, placedQuery, type EntryQuery } from '@shared/entry-feed';
import { withChoiceSources } from '@shared/form-choice-sources';
// collection-loops, search and collection-browse import ./index, which imports this module: what they export is read only at generation time, never while loading.
import { connectedList, loopBrowses, type LoopRows, type OnDay } from './collection-loops';
import { TODAY_FILE, TODAY_IMPORT } from './today';
import { actionWraps, cardKey, emptyFrameLabel, isCardLink, isCarouselTrack } from '@engine/card-links';
import { booleanStateGuard, overlayProblem, stateActionProblem, stateEnterOf } from '@engine/schema';
import { hiddenEverywhere } from './search';
import { BROWSE_ADDRESS_FILE, BROWSE_COMPONENT_FILE, listingBrowse, treeBrowses, type BrowseControls } from './collection-browse';
import { derived } from './cache';
import { PARALLAX_HOST_CLASS, parallaxLayerMarkup } from './parallax';
import { SO_STAGGER_ATTR, childLists, entranceCapable, entranceModifiers, footerTakesHeaderLogo, ownFooterLogo } from '@engine/tree';
import { rendersAsShipped } from '@engine/shipped-copy';
import { formDestinationProps, formPlacing } from '@engine/form-destinations';
import { isExampleEndpoint } from '@shared/form-contract';
import { webMcpOn } from '@shared/webmcp';
import { declaresFormTool, formTool } from './webmcp';
import {
  parentMap,
  js,
  indentBlock,
  RUNTIME_DIR,
  propLocals,
  attrJs,
  itemField,
  VISITOR_TEXT_FILE,
  relImport,
  importName,
  designCalled,
  webMcpFormFile,
  propAttr,
  propKey,
  calledFor
} from './primitives';
import { safeIdent } from '@shared/component-names';
import { defFile, defKey } from '@shared/component-paths';
import {
  type ResolveContext,
  resolveLink,
  resolveValue,
  resolveImage,
  resolveRichText,
  ownItems,
  valueExpr,
  paragraphFields,
  placedRows
} from './resolve';
import { codeTakesBlocks } from '@shared/component-props';
import { effectiveTokens } from '@engine/effective-tokens';
import {
  boundProps,
  LIST_EMPTY_CLASS,
  type UiStateLocal,
  type FilterGen,
  stateLocals,
  FILTER_OFF_CLASS,
  CHOICE_OFF_CLASS,
  STATE_ENTER_CLASS,
  STATE_ENTER_ON_CLASS,
  STATE_OFF_CLASS,
  appearPlumbing,
  loopEmptyMessage,
  sortedBrokenCards,
  parallaxFrame,
  showsAtOwnSize,
  CHOICE_GROUP_CLASS,
  BAND_PATHS,
  shownClasses,
  codeParallaxFrame,
  nestedOverrideClass,
  nestedStateMarker,
  truncatesText
} from './style-rules';
import { nodeClass, nodeAxes, variantProp, pageNodeClass, overrideClass, CODE_ROOT_CLASS } from '@shared/component-names';
import { slotIdent, detachedClasses } from '@shared/component-names';
import { PLACED_LINK_CLASS } from '@shared/element-defaults';
import { FOOTER_NEWSLETTER_SLOT, declaresFooterNewsletter } from '@shared/footer-newsletter';
import { orderlessJson } from '@shared/orderless-json';
import { mediaCueMarkup } from './media-cue';

/** The appearances the runtime's link draws as something other than a text link (runtime Link.svelte). */
const NOT_TEXT_LINKS: ReadonlySet<string> = new Set(['primary', 'secondary', 'text', 'light', 'plain']);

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

/** Tags whose content is text and phrasing only, where an empty-state message is a span rather than a paragraph. */
const PHRASING_HOSTS = new Set([
  'p',
  'span',
  'a',
  'button',
  'label',
  'strong',
  'em',
  'small',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'dt',
  'figcaption',
  'legend',
  'summary',
  'caption'
]);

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
  const message = section
    ? `${p}<div class="so-container">\n${p}\t<p class="${LIST_EMPTY_CLASS}">{${js(text)}}</p>\n${p}</div>`
    : emptyMessage(ctx, nodeId, text);
  return when ? `${p}{#if ${when}}\n${indentBlock(message)}\n${p}{/if}` : message;
}

export interface EmitCtx {
  /** On an entry's page: the layout's rich texts that show the entry's own text, which ARTICLE_STYLE (index.ts) styles. */
  articleBody?: ReadonlySet<string>;
  /** On an entry's page: the layout's links to the entries beside it and the nav naming them, by node ID (ENTRY_NAV_CLASS). */
  entryNav?: ReadonlySet<string>;
  /**
   * In the shared header: the placements whose menu ends with the language switcher's links (see ./language-switcher),
   * and the expression that gives those links for the page shown.
   */
  menuSwitch?: { nodeIds: ReadonlySet<string>; expr: string };
  /**
   * In the shared footer: the logo the shared header shows, which a footer showing its logo with none of its own takes
   * in its place (#4082). One value, or on a site in more than one language each language's (by lower-case code) with
   * the site's language's for any other, picked by the page's language.
   */
  footerLogo?: { value: unknown } | { byLanguage: Record<string, unknown>; site: string };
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
  /** Set when content comes into view as its UI state shows it, armed by the placement's `so_enter` (see stateEnterCss). */
  usesEnter?: boolean;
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
  /** Set when a design's markup reads where it is placed (`so_browse_at`, see listingName). */
  usesBrowseAt?: boolean;
  /**
   * An index's own design that visitors browse (see generateArchive): the snippet parameter holding the entries that
   * match, and the place of each loop over the page's entries in their rows of the browse index.
   */
  archiveBrowse?: { matches: string; slots: Map<string, number> };
}

/** One browsed listing while its host is emitted: its number in the file, and once the listing is written, what it browses. */
interface BrowseSlot {
  n: number;
  /** Its name in the page's address, as an expression where its host is placed (see listingName). */
  at: string;
  /** `only`: the places of the rows listed, when not every row the file holds is (see browsedRows). */
  browse?: { controls: BrowseControls; size: number; name: string; only?: string };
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
        ? `[${s.values
            .map((v) => {
              const g = gates.find((x) => x.value === v);
              return g ? `...(${conditionExpr(ctx, g.gate, false)} ? [${js(v)}] : [])` : js(v);
            })
            .join(', ')}]`
        : js(s.values);
      change = `${s.local} = stepState(${options}, ${stateRead(ctx, action.state)}, ${action.op === 'next' ? 1 : -1}, ${action.wrap === true})`;
    }
  }
  return opens
    ? `(event) => {\n${pad(ctx)}\t${opens.opener} = event.currentTarget;\n${pad(ctx)}\t${change};\n${pad(ctx)}}`
    : `() => (${change})`;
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
function actionState(
  def: ComponentDefinition,
  states: Map<string, UiStateLocal> | undefined,
  action: unknown,
  nodeId: string | undefined
): UiStateLocal | null {
  if (!action || typeof action !== 'object' || Array.isArray(action)) return null;
  const name = (action as { state?: unknown }).state;
  const s = typeof name === 'string' ? states?.get(name) : undefined;
  return s && !stateActionProblem(def, action, nodeId) ? s : null;
}

/** The items of an item state's list, as an expression in the component's script or markup. */
export function itemListExpr(ctx: EmitCtx, s: UiStateLocal): string {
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
export function stateWidgets(ctx: EmitCtx): StateWidgets {
  const out: StateWidgets = {
    panels: new Map(),
    lists: new Map(),
    buttons: new Map(),
    overlays: new Map(),
    groups: new Map(),
    gates: new Map()
  };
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
    .filter(
      (n): n is GraphNode & { kind: 'element'; overlay: OverlayMode } =>
        !!n && typeof n === 'object' && n.kind === 'element' && n.overlay !== undefined && once.has(n.id) && !overlayProblem(def, n)
    )
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  hosts.forEach((n, i) => {
    const g = booleanStateGuard(def, n)!;
    out.overlays.set(n.id, {
      state: g.state,
      shows: g.shows,
      mode: n.overlay,
      dialog: `so_dialog_${i + 1}`,
      opener: `so_opener_${i + 1}`,
      snippet: `so_overlay_${i + 1}`
    });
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
    return (
      n.kind === 'element' && !n.collapseEmpty && !rendersAsCard(ctx, n) && !isCarouselTrack(n) && (tag ? isBareTag(ctx, n, tag) : true)
    );
  };
  // Reached from a root through elements and lists alone, whatever their conditions: content this file's own markup
  // renders, as many times as its lists do (never a card's or a carousel's runtime helper, or a collection loop).
  const plain = new Set<string>();
  const walk = (id: string) => {
    const n = tree.nodes[id];
    if (!n || plain.has(id)) return;
    plain.add(id);
    if ((n.kind === 'element' && !rendersAsCard(ctx, n) && !isCarouselTrack(n)) || (n.kind === 'repeat' && !isRowLoop(n)))
      n.children.forEach(walk);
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
    n.kind === 'link' &&
    !!actionState(def, ctx.states, n.stateAction, n.id) &&
    !isBinding(n.link) &&
    !resolveLink(n.link as LinkValue, ctx.rctx);
  const nodes = Object.values(tree.nodes).filter((n): n is GraphNode => !!n && typeof n === 'object');
  const guarded = nodes
    .map((n) => ({ n, g: guard(n) }))
    .filter((x): x is { n: GraphNode; g: { state: string; shows: boolean | string } } => !!x.g);
  const insidePanel = (id: string, panels: Set<string>) => {
    for (let at = parent.get(id), seen = 0; at && seen < 1000; at = parent.get(at), seen++) if (panels.has(at)) return true;
    return false;
  };
  // Every node's container, slot content included, to tell a button inside a dialog from one outside it.
  const within = new Map<string, string>();
  for (const n of nodes) {
    const lists =
      n.kind === 'element' || n.kind === 'repeat'
        ? [n.children]
        : n.kind === 'instance'
          ? Object.values(n.slots ?? {})
          : n.kind === 'slot'
            ? [slotFallback(n)]
            : [];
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
    return (
      n.kind === 'element' && !n.anchor && !n.collapseEmpty && !rendersAsCard(ctx, n) && !isCarouselTrack(n) && isBareTag(ctx, n, 'div')
    );
  };
  const setValue = (id: string) => {
    const a = (tree.nodes[id] as LinkNode | undefined)?.stateAction;
    return a?.op === 'set' && typeof a.value === 'string' ? a.value : undefined;
  };
  for (const [name, s] of [...ctx.states].sort(([a], [b]) => a.localeCompare(b))) {
    const buttons = nodes.filter((n) => stateButton(n) && n.stateAction.state === name) as Array<
      GraphNode & { kind: 'link'; stateAction: StateAction }
    >;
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
      for (const r of nodes)
        if (r.kind === 'repeat' && repeatProp(r) === list && once.has(r.id) && !r.when && !r.unless && r.filter === undefined)
          r.children.forEach(reachItem);
      // The content shown only while its item is the active one (its one condition), which stays in the page, hidden on
      // screen while another item is active, so printing shows every item's.
      const panels = nodes
        .filter((n) => {
          if (
            !perItem.has(n.id) ||
            n.unless !== undefined ||
            !isStateRef(n.when) ||
            n.when.$state !== name ||
            n.anchor ||
            (n as { overlay?: unknown }).overlay !== undefined
          )
            return false;
          if (n.kind === 'text') return !n.rich;
          return n.kind === 'element' && !n.collapseEmpty && !rendersAsCard(ctx, n) && !isCarouselTrack(n);
        })
        .map((n) => n.id);
      for (const p of panels) out.panels.set(p, { state: name, shows: true, perItem: true });
      // A button that selects its own item says whether that item's content is expanded, and names it in every repeat;
      // one that could be missing from its item, or with nothing to show, says whether its item is the active one.
      for (const b of buttons) {
        if (b.stateAction.op !== 'select') continue;
        out.buttons.set(
          b.id,
          panels.length && perItem.has(b.id) && !b.when && !b.unless
            ? { role: 'item', state: name, panels }
            : { role: 'pressed', state: name, value: true }
        );
      }
      continue;
    }
    const overlay = [...out.overlays].find(([, o]) => o.state === name);
    if (overlay) {
      const [host, o] = overlay;
      for (const b of buttons) {
        const a = b.stateAction;
        if (!inside(b.id, host) && (a.op === 'toggle' || (a.op === 'set' && a.value === o.shows)))
          out.buttons.set(b.id, { role: 'dialog', state: name, overlay: host });
      }
      continue;
    }
    if (s.schema.type === 'enum') {
      // One list whose children are exactly one "set" button per option, all rendered once: always, or (an optional
      // tab, any but the starting option's) only on a condition that reads a property.
      const initial = s.schema.initial;
      const setters = buttons.filter(
        (b) =>
          b.stateAction.op === 'set' &&
          once.has(b.id) &&
          !b.unless &&
          !b.anchor &&
          (!b.when || (gateKey(b.when) !== null && b.stateAction.value !== initial))
      );
      const lists = [...new Set(setters.map((b) => parent.get(b.id)).filter((p): p is string => !!p))].filter((id) => {
        const list = tree.nodes[id];
        if (!panelHost(list, 'div') || list.kind !== 'element' || list.when || list.unless || list.children.length !== s.values.length)
          return false;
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
            return guarded
              .filter(({ n, g }) => g.state === name && g.shows === v && (gate ? optionalPanel(n, gate) : panelHost(n, 'div')))
              .map(({ n }) => n.id);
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
      for (const b of buttons)
        if (b.stateAction.op === 'set' && !out.buttons.has(b.id))
          out.buttons.set(b.id, { role: 'pressed', state: name, value: (b.stateAction as { value: string }).value });
      // A plain div holding only this choice's "set" buttons, each always shown, that make no tab list: a group.
      for (const id of new Set(setters.map((b) => parent.get(b.id)).filter((p): p is string => !!p))) {
        const group = tree.nodes[id];
        if (
          out.lists.has(id) ||
          !panelHost(group, 'div') ||
          group.kind !== 'element' ||
          group.when ||
          group.unless ||
          group.children.length < 2
        )
          continue;
        if (group.children.every((c) => setters.some((b) => b.id === c && !b.when))) out.groups.set(id, name);
      }
      // With a group, what each option its buttons choose shows stays in the page, so a visitor whose browser runs no
      // scripts (whose buttons do nothing) reads every one of those options' (see CHOICE_OFF_CLASS). An option no
      // button of a group chooses is never offered there, so its content keeps its condition.
      // A choice that is also a tab list's (tabs, perhaps optional, with a row of shortcuts besides) keeps its panels'
      // rules alone.
      const offered = [...out.lists.values()].includes(name)
        ? new Set<string | undefined>()
        : new Set(
            [...out.groups]
              .filter(([, st]) => st === name)
              .flatMap(([id]) => (tree.nodes[id] as GraphNode & { kind: 'element' }).children.map(setValue))
          );
      for (const { n, g } of guarded)
        if (g.state === name && typeof g.shows === 'string' && offered.has(g.shows) && !out.panels.has(n.id) && choiceHost(n))
          out.panels.set(n.id, { state: name, shows: g.shows, choice: true });
      continue;
    }
    const toggles = buttons.filter((b) => b.stateAction.op === 'toggle');
    if (!toggles.length) continue;
    const hosts = (open: boolean) =>
      guarded.filter(({ n, g }) => g.state === name && g.shows === open && panelHost(n)).map(({ n }) => n.id);
    const open = hosts(true).length ? true : hosts(false).length ? false : null;
    const panels = open === null ? [] : hosts(open);
    for (const p of panels) out.panels.set(p, { state: name, shows: open! });
    // All of the content stays in the page together, so a jump from one part to another works once it shows.
    const named = panels.filter((p) => !tree.nodes[p]?.anchor);
    for (const b of toggles)
      out.buttons.set(
        b.id,
        open === null ? { role: 'pressed', state: name, value: true } : { role: 'disclosure', state: name, open, panels: named }
      );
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
  const ctx: EmitCtx = {
    state,
    file: defFile(def),
    imports: new Map(),
    instrument: false,
    def,
    tree: def.tree!,
    ctxExpr: '',
    items: [],
    rctx: { state },
    indent: 0,
    locals: propLocals(def),
    states,
    brokenCards: memo.brokenCards
  };
  const widgets = stateWidgets(ctx);
  memo.brokenCards = ctx.brokenCards;
  return new Set([...widgets.panels.keys(), ...widgets.overlays.keys()]);
}

/**
 * The options of a design's choices that only an optional tab sets, by state, with the property condition the tab
 * shows on (see stateWidgets): a placement where that condition fails can never show the option.
 */
export function optionalTabGates(
  state: ProjectState,
  def: ComponentDefinition,
  memo: { brokenCards?: Set<string> } = {}
): ReadonlyMap<string, ReadonlyArray<{ value: string; gate: Condition }>> {
  const states = def.kind === 'managed' && def.tree ? stateLocals(def) : new Map<string, UiStateLocal>();
  if (!states.size) return new Map();
  const ctx: EmitCtx = {
    state,
    file: defFile(def),
    imports: new Map(),
    instrument: false,
    def,
    tree: def.tree!,
    ctxExpr: '',
    items: [],
    rctx: { state },
    indent: 0,
    locals: propLocals(def),
    states,
    brokenCards: memo.brokenCards
  };
  const gates = stateWidgets(ctx).gates;
  memo.brokenCards = ctx.brokenCards;
  return gates;
}

/** Tags the browser acts on by their place in the page, whatever their styles: never kept in it hidden. */
const PRESENCE_TAGS = new Set([
  'summary',
  'legend',
  'caption',
  'figcaption',
  'option',
  'optgroup',
  'source',
  'track',
  'title',
  'base',
  'meta',
  'link',
  'style',
  'script'
]);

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

/** The helpers' arguments after an item's category: a choice field's options, or none for text. */
const filterOptionsArg = (f: FilterGen) => (f.options ? `, ${js(f.options)}` : '');

/**
 * The script of a design's category filters: per filter, the category chosen (null, All, at first) and what follows
 * from it. Only items that render count: a page list's card whose page has gone names no category and is not counted.
 * The pills show while the filter is on, the repeat renders and its items name two categories or more; otherwise
 * every item shows. A category chosen that no item names any more shows every item, until it is named again.
 */
export function filterScript(ctx: EmitCtx): string {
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
    const on = [r.filter!.when ? conditionExpr(ctx, r.filter!.when, false) : null, `${f.local}_options.length > 1`]
      .filter(Boolean)
      .join(' && ');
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
  lines.push(
    `\tconst so_text = so_visitorText();`,
    `\tlet so_filter_ready = $state(false);`,
    `\t$effect(() => {`,
    `\t\tso_filter_ready = true;`,
    `\t});`
  );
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
  const f =
    ctx.items.length === 1
      ? ctx.filters?.find((x) => x.repeat.children.includes(node.id) && ctx.repeats?.at(-1) === x.repeat.id)
      : undefined;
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
  if (panel)
    out.push(
      `!(${conditionExpr(ctx, (node.when ?? node.unless) as Condition, !node.when)}) && ${js(panel.choice ? CHOICE_OFF_CLASS : STATE_OFF_CLASS)}`
    );
  if (node.kind !== 'element' || !node.collapseEmpty) return out;
  const present = childrenCondition(ctx, node, new Set(), true);
  const printed = childrenCondition(ctx, node, new Set(), 'print');
  const shown = childrenCondition(ctx, node, new Set());
  if (printed !== present && printed) out.push(`!(${printed}) && ${js(CHOICE_OFF_CLASS)}`);
  if (shown !== printed && shown) out.push(`!(${shown}) && ${js(STATE_OFF_CLASS)}`);
  return out;
}

export function useImport(ctx: EmitCtx, name: string, path: string) {
  ctx.imports.set(name, relImport(ctx.file, path));
}

/**
 * The default an unset property with conditional defaults is given (#4531) where a condition reads a binding the site
 * knows only as it runs (the design's own property or UI state): its branches folded into one expression, first match
 * first, each condition read as the placement's own values and choices are passed. A condition known here is folded
 * away. Its values are yes/no, choice and number values, written as they are.
 */
function ruledDefaultExpr(ctx: EmitCtx, def: ComponentDefinition, node: InstanceNode, name: string, st: PropRuleState): string {
  const axes = new Map(axesOf(def));
  const folding = new Set<string>();
  // Another unset property's default the site decides too, worked out once in a local of its own and read by name: a
  // chain of conditions on conditions grows by a line for each, never doubling as each reads the one before twice.
  const locals: string[] = [];
  const named = new Map<string, string>();
  const valueOf = (prop: string): string => {
    if (!Object.hasOwn(node.props, prop)) {
      const known = st.defaultOf(prop);
      if (known !== UNKNOWN) return js(known);
      if (folding.has(prop)) return defaultOf(prop);
      const had = named.get(prop);
      if (had) return had;
      const expr = defaultOf(prop);
      // A marker for now: its name is chosen once the whole expression is known, so it shadows nothing it reads.
      const local = `\u0000${named.size}\u0000`;
      named.set(prop, local);
      locals.push(`const ${local} = ${expr};`);
      return local;
    }
    const v = node.props[prop];
    return isBindingRef(v) ? `(${bindExpr(ctx, v)})` : js(v);
  };
  const condition = (c: PropCondition): string => {
    const known = st.holds(c);
    if (known !== UNKNOWN) return String(known);
    if (!('axis' in c)) return `${valueOf(c.prop)} === ${js(c.equals)}`;
    // A bound axis shows its default for any value that is not one of its options, as its own choice is passed.
    const a = axes.get(c.axis);
    const v = node.variants?.[c.axis];
    if (!a || !isBindingRef(v)) return 'false';
    const value = bindExpr(ctx, v);
    return `(${js(Object.keys(a.options))}.includes(${value}) ? ${value} : ${js(a.default)}) === ${js(c.equals)}`;
  };
  function defaultOf(prop: string): string {
    const s = Object.hasOwn(def.properties, prop) ? def.properties[prop] : undefined;
    if (!s) return 'undefined';
    const known = st.defaultOf(prop);
    if (known !== UNKNOWN) return js(known);
    // A property read again on its own way (a cycle validation refuses) shows its own default.
    if (folding.has(prop)) return js(s.default);
    folding.add(prop);
    let expr = js(s.default);
    for (const d of [...(s.conditionalDefaults ?? [])].reverse()) {
      const holds = st.holds(d.when);
      if (holds === false) continue;
      expr = holds === true ? js(d.value) : `(${condition(d.when)} ? ${js(d.value)} : ${expr})`;
    }
    folding.delete(prop);
    return expr;
  }
  const expr = defaultOf(name);
  if (!locals.length) return expr;
  const body = `(() => { ${locals.join(' ')} return ${expr}; })()`;
  // Named by a prefix nothing in the expression contains (a design's own property could be called so_default_0).
  let prefix = 'so_default';
  while (body.includes(prefix)) prefix += '_';
  // The markers hold a character no value is written with (js() escapes it).
  return [...named.values()].reduce((out, marker, n) => out.split(marker).join(`${prefix}_${n}`), body);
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

/**
 * The local a managed component reads a slot's content from: the prop's own name, unless a component placed in its
 * design has a slot generated under that same name. The design gives such a component a snippet of that name for its
 * slot (empty ones too, in the editor's preview), and inside those snippets the name means the snippet: a slot of this
 * design shown there would render that snippet instead, or itself, forever.
 */
export function slotLocal(state: ProjectState, def: ComponentDefinition | null | undefined, slot: string): string {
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
  if (ctx.items.length)
    return `[${ctx.items.map((i) => `(${i}.id + '').replaceAll('%', '%25').replaceAll(',', '%2C')`).join(', ')}].join(',')`;
  return ctx.def && nodeId === ctx.def.tree?.rootIds[0] ? '__so_at' : null;
}
function itemsAttr(ctx: EmitCtx, nodeId: string): string {
  const items = itemsExpr(ctx, nodeId);
  return items === null ? '' : items === '__so_at' ? ' data-so-items={__so_at || undefined}' : ` data-so-items={${items}}`;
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
    for (const [axis] of root ? axesOf(ctx.def) : nodeAxes(ctx.def, node.id).map((a) => [a]))
      parts.push(`\`so-${defKey(ctx.def.id)}--${axis}-\${${variantProp(axis)}}\``);
    if (root) parts.push('className');
    // Kept in the page while its state hides it: hidden on screen, shown in print (see stateWidgets).
    parts.push(...offClasses(ctx, node));
    // Comes into view as its state shows it, once a visitor has changed its placement's state (see stateEnterCss).
    const enter = stateEnterOf(ctx.def, node);
    if (enter) {
      ctx.usesEnter = true;
      parts.push(js(STATE_ENTER_CLASS));
      if (enter === 'lift') parts.push(js(`${STATE_ENTER_CLASS}--lift`));
      parts.push(`so_enter && ${js(STATE_ENTER_ON_CLASS)}`);
    }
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

/**
 * The author's own data attributes (#5390), as literals in name order, the same in the preview and the export. Only a
 * node that renders an element of its own carries them.
 */
function dataAttrs(node: GraphNode): string {
  if (!DATA_ATTRIBUTE_KINDS.has(node.kind)) return '';
  return renderedDataAttributes(node.dataAttributes)
    .map(([name, value]) => ` ${name}=${attrJs(value)}`)
    .join('');
}

/** The anchor as an id. A definition's root takes the anchor its placement gives it (`so_id`) first. */
function anchorAttr(ctx: EmitCtx, node: GraphNode): string {
  if (isDefRoot(ctx, node)) return node.anchor ? ` id={so_id ?? ${js(node.anchor)}}` : ' id={so_id}';
  return node.anchor ? ` id=${attrJs(node.anchor)}` : '';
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
  const delay =
    (node.kind === 'element' || node.kind === 'instance' || node.kind === 'text' || node.kind === 'image') &&
    isAppearDelay(node.appearDelay)
      ? node.appearDelay
      : undefined;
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
  const own =
    node.kind === 'element' && isAppearPreset(node.appear)
      ? node.appear
      : words && node.kind === 'text'
        ? node.rich
          ? 'fade'
          : node.appear
        : undefined;
  const mods = ownModifiers(node);
  let out = '';
  if (isDefRoot(ctx, node) && ctx.standalone) {
    const chosen = ctx.standalone.appear === 'none' ? undefined : isAppearPreset(ctx.standalone.appear) ? ctx.standalone.appear : own;
    if (chosen)
      out = ` data-appear=${js(chosen)}${modifierAttrs(chosen, ctx.standalone.from ?? mods.from, ctx.standalone.delay ?? mods.delay)}`;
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

export function pad(ctx: EmitCtx): string {
  return '\t'.repeat(ctx.indent);
}

export function emitNodes(ctx: EmitCtx, ids: string[]): string {
  return ids
    .map((id) => emitNode(ctx, id))
    .filter(Boolean)
    .join('\n');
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
  for (const n of Object.values(nodes))
    if (n && typeof n === 'object') for (const cl of childLists(n)) for (const c of cl.ids) parents.set(c, n);
  // What shows and hides what it holds on its own: a slot's own content, a placement's slot content (which its
  // design places where it likes), a list's items, a disclosure, an element hidden at some screen size, a dialog or
  // drawer, a tab panel.
  const boundary = (n: GraphNode) =>
    n.kind === 'slot' ||
    n.kind === 'repeat' ||
    n.kind === 'instance' ||
    (n.kind === 'element' && n.tag === 'details') ||
    Object.values((n as { styles?: Record<string, unknown> }).styles ?? {}).some(
      (sc) => (sc as { hidden?: unknown } | null)?.hidden === true
    ) ||
    !!ctx.widgets?.panels.has(n.id) ||
    !!ctx.widgets?.overlays.has(n.id);
  // A node shown only while a condition holds keeps the controls with it: the condition encloses them both.
  const gated = (n: GraphNode) => n.when !== undefined || n.unless !== undefined || (n.kind === 'element' && !!n.collapseEmpty);
  // Elements a browse landmark cannot be a child of (a tag a property chooses may be one), and those whose items it
  // would only become one of.
  const invalidParent = (n: GraphNode | undefined) => n?.kind === 'element' && (isBinding(n.tag) || NO_FORM_INSIDE.has(n.tag));
  const holdsNoForm = (n: GraphNode) =>
    invalidParent(n) || (n.kind === 'element' && (n.styles?.base?.layout === 'row' || n.styles?.base?.layout === 'grid'));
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
    for (
      let host = start, up = parents.get(host.id), hops = 0;
      up && !gated(host) && !boundary(up) && parents.get(up.id)?.kind !== 'repeat' && (holdsNoForm(up) || inLink(up)) && hops < 200;
      host = up, up = parents.get(host.id), hops++
    )
      chain.push(up);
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
 * A browsed listing's name in the page's address, or (with an inner design's placement as `own`) the start of the names
 * of those inside it, as an expression: its node's ID, never its place among the page's lists, so moving, adding or
 * removing one leaves every shared link naming the list it named (#6490). The header and footer, which show beside every
 * page, name theirs apart; one in a design starts with the placements it is in (`so_browse_at`), and one in a repeated
 * item with the item's ID, so no two on a page share a name.
 */
function listingName(ctx: EmitCtx, own: string): string {
  if (ctx.def) ctx.usesBrowseAt = true;
  const part = ctx.def ? '' : (/^shell:(.*)$/.exec(ctx.ctxExpr)?.[1] ?? '');
  return [...(ctx.def ? ['so_browse_at'] : []), ...(part ? [js(`${part}-`)] : []), ...ctx.items.map((v) => `${v}.id + '-'`), own].join(
    ' + '
  );
}

/**
 * The definitions holding a listing visitors may browse, in their own tree or in a definition they place, by ID, sorted:
 * designs, and code whose source reads where it is placed, such as a design's file converted to code.
 */
function listingHolders(state: ProjectState): string[] {
  const defs = Object.values(state.components);
  const found = new Set(
    defs
      .filter((d) =>
        d.kind === 'code'
          ? !Object.hasOwn(d.properties, 'so_browse_at') && /\bso_browse_at\b/.test(d.source ?? '')
          : !!d.tree && treeBrowses(state, { kind: 'component', id: d.id }, d.tree)
      )
      .map((d) => d.id)
  );
  const places = (tree: NodeTree) => Object.values(tree.nodes).some((n) => n.kind === 'instance' && found.has(n.definitionId));
  for (let before = -1; before !== found.size;) {
    before = found.size;
    for (const d of defs) if (d.kind !== 'code' && d.tree && !found.has(d.id) && places(d.tree)) found.add(d.id);
  }
  return [...found].sort();
}

/** Whether a definition is told where it is placed (`so_browse_at`), to name the listings visitors browse inside it. */
const holdsListing = (state: ProjectState, def: ComponentDefinition): boolean =>
  derived(state, 'listingHolders', listingHolders).includes(def.id);

/**
 * A browsed listing's rows as the place showing them reads them: every row, until a visitor uses a control and the
 * rows that match are known, in the order chosen. The rows and what the controls read of each are declared once in
 * the script; the slot is told what the listing browses, so its host is placed in the controls (see browseWrap).
 */
function browsedRows(
  ctx: EmitCtx,
  slot: BrowseSlot,
  rows: string,
  listing: NonNullable<ReturnType<typeof listingBrowse>>,
  name: string,
  today?: OnDay
): string {
  const n = slot.n;
  // On one line, which export reads past (see main/export.ts): a line or paragraph separator in an entry's text is
  // written as its escape.
  const data = js(listing.rows)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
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
  // The page's address names the view a visitor chose here, so copying it shares that view (#6490).
  useImport(ctx, '{ browseAddress }', `${RUNTIME_DIR}/${BROWSE_ADDRESS_FILE}`);
  const address = `\tconst so_list_address = browseAddress();`;
  if (!ctx.browseData!.includes(address)) ctx.browseData!.push(address);
  // Snippets of names no property's local takes, passed by name: inside a snippet called `content`, a design's own
  // property `content` would read the snippet.
  return [
    ...(section
      ? [`${p}{#snippet so_listing_frame_${n}(so_bar)}`, `${p}\t<div class="so-container">{@render so_bar()}</div>`, `${p}{/snippet}`]
      : []),
    `${p}{#snippet so_listing_${n}(so_matches_${n})}`,
    indentBlock(inner),
    `${p}{/snippet}`,
    `${p}<SoBrowse controls={${js(controls)}} address={so_list_address} at={${slot.at}} load={() => ({ default: so_browse_${n} })}${only ? ` only={${only}}` : ''} size={${size}} name={${js(name)}} content={so_listing_${n}}${section ? ` frame={so_listing_frame_${n}}` : ''} />`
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

export function emitNode(ctx: EmitCtx, id: string): string {
  const node = ctx.tree.nodes[id];
  if (!node) return '';
  const p = pad(ctx);
  // The listings visitors may browse around this node, each with a number of its own in the file.
  const keys = browseListings(ctx).get(node.id) ?? [];
  const slots = keys.map((key) => {
    // `repeat:<node>`, or `prop:<node>|<prop>`.
    const own = key.slice(key.indexOf(':') + 1).replace('|', '-');
    const slot: BrowseSlot = { n: (ctx.browseCount = (ctx.browseCount ?? 0) + 1) - 1, at: listingName(ctx, js(own)) };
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
  // Detail templates have already been materialized. Archive cards still need
  // the current row in scope, so evaluate the child expressions here.
  const children =
    node.kind === 'element' && node.collapseEmpty && (ctx.def || !ctx.rctx.entry) ? childrenCondition(ctx, node, new Set(), true) : null;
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
export function conditionExpr(ctx: EmitCtx, c: Condition, negate: boolean): string {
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

/**
 * What a render condition asks (see renderCondition): whether a node shows on screen (false), whether it is in the
 * page at all (true), or whether it shows when printed while scripts run ('print': a kept panel does, an option's
 * content not chosen does not).
 */
type Presence = boolean | 'print';

/**
 * The condition under which a node renders, from its own `when`/`unless`, a repeat's list and a collapsing
 * element's children; null when it always renders. Evaluated in the scope the node is emitted in. With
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
  } else if (node.kind === 'repeat') {
    useImport(ctx, '{ has }', `${RUNTIME_DIR}/util.js`);
    parts.push(`has(${bindExpr(ctx, node.list)})`);
  }
  const inner = node.kind === 'element' && node.collapseEmpty ? childrenCondition(ctx, node, seen, present) : null;
  if (inner) parts.push(`(${inner})`);
  return parts.length ? parts.join(' && ') : null;
}

/** A collapsing element renders while any child does; a child that always renders (or no children) keeps it. */
function childrenCondition(
  ctx: EmitCtx,
  node: GraphNode & { kind: 'element' },
  seen: Set<string>,
  present: Presence = false
): string | null {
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
  if (
    first?.kind !== 'text' ||
    first.rich ||
    !tagChoices(ctx, first).tags.every((t) => /^h[1-6]$/.test(t) && (overlay || t !== 'h1')) ||
    first.unless
  )
    return null;
  // A dialog is named by a heading that is always there, or by its own name (see overlayLabelAttrs).
  return !first.when || (!overlay && headingGuardedByOwnText(first)) ? first : null;
}

/** A heading whose condition is its own bound text: it renders exactly when that text is set. */
function headingGuardedByOwnText(heading: GraphNode & { kind: 'text' }): boolean {
  return !!heading.when && isBinding(heading.text) && orderlessJson(heading.when) === orderlessJson(heading.text);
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
  return {
    by: `${shown} ? ${ref} : undefined`,
    label: typeof def === 'string' && def.trim() ? `${shown} ? undefined : ${js(def.trim())}` : undefined
  };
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
  // A hand-edited choice can lack its options: it then offers none, and the plain tag shows.
  const options =
    schema?.type === 'enum' && Array.isArray(schema.options) ? schema.options.map((o) => o?.value).filter((o) => allowed.has(o)) : [];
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
  return (
    choices.tags
      .map(
        (tag, i) =>
          (i === 0
            ? `${p}{#if ${choices.value} === ${js(tag)}}`
            : i === last
              ? `${p}{:else}`
              : `${p}{:else if ${choices.value} === ${js(tag)}}`) + `\n${branches[i]}`
      )
      .join('\n') + `\n${p}{/if}`
  );
}

/** Whether an element renders as a card link: it has a destination and nothing interactive renders inside it. */
export function rendersAsCard(ctx: EmitCtx, node: GraphNode): boolean {
  if (!isCardLink(node)) return false;
  ctx.brokenCards ??= new Set(derived(ctx.state, 'brokenCards', sortedBrokenCards));
  const owner = ctx.def
    ? { kind: 'component' as const, id: ctx.def.id }
    : { kind: ctx.ctxExpr.split(':')[0] as 'page' | 'shell', id: ctx.ctxExpr.split(':').slice(1).join(':') };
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
export function actionImages(ctx: EmitCtx, node: ElementNode): Array<{ image: GraphNode & { kind: 'image' }; between: GraphNode[] }> {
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
export function actionOwner(ctx: EmitCtx, nodeId: string): ElementNode | null {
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

type SizeRange = ScreenSize;
/**
 * The widest viewport each range covers, rounded up past the fractional edges of MEDIA_QUERIES, and the narrowest
 * (for phones, the narrowest in common use). Desktop's ends where Wide's starts only when the image is sized for Wide
 * on its own (see imageSizes); otherwise Desktop covers every wider screen.
 */
const RANGE_MAX: Record<SizeRange, number> = { phone: 768, tablet: 1024, desktop: 1440, wide: Infinity };
const RANGE_MIN: Record<SizeRange, number> = { phone: 280, tablet: 768, desktop: 1024, wide: 1440 };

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
    // The sizes whose rules reach this range, the wider last: Desktop's reach Wide, whose own win there.
    const sized = responsiveScopesAt(range).filter((s) => s !== 'base' && styles[s]?.[prop] !== undefined);
    if (sized.length) {
      // Each size's block comes after the narrower ones', in every layer: a Wide rule beats a later layer's Desktop one.
      const at = sized[sized.length - 1] as ScreenSize;
      block = 2 + SCREEN_SIZES.indexOf(at);
      value = styles[at]![prop];
    } else if (styles.base?.[prop] !== undefined) {
      value = styles.base[prop];
      block = wideOnlyStyle(prop, value, tier > 0) ? (screenBucketAppliesAt('tabletAndUp', range) ? 1 : -1) : 0;
    }
    const r = block < 0 ? -1 : (tier * 10 + block) * 1000 + order;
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
    else if (n.kind === 'instance')
      for (const slot of Object.keys(n.slots ?? {})) for (const c of slotChildren(n, slot)) out.set(c, { id: n.id, slot });
  }
  return out;
}

interface SizingWalk {
  state: ProjectState;
  parents: Map<NodeTree, Map<string, { id: string; slot?: string }>>;
  seen: Set<string>;
  /** Set when something on the way decides the width in a way this estimate cannot read. */
  unknown: boolean;
  /**
   * Where the walk stopped at a slot of a code component, whose markup it cannot read: the placement, its definition
   * and the slot.
   */
  unread?: { placement: InstanceNode; def: ComponentDefinition; slot: string };
}

/**
 * The rendered elements around a node, innermost first, up to its tree's root. Content placed in a slot continues
 * through the elements the placement's definition wraps that slot in, with the placement's own variant styles and
 * overrides, and then outside the placement. Repeats and slots render no element of their own. A code component's
 * slot ends the walk where it stands, marked as unread; a slot rendered in two places and an option chosen by a bound
 * property are unknown.
 */
function sizingBoxes(
  walk: SizingWalk,
  tree: NodeTree,
  nodeId: string,
  placement: InstanceNode | null,
  path: string,
  out: SizingBox[]
): void {
  const def = placement ? walk.state.components[placement.definitionId] : undefined;
  const layers = (id: string, n: GraphNode): SizingBox => {
    const box: SizingBox = [{ styles: n.styles ?? {}, tier: 0 }];
    if (!placement || !def) return box;
    for (const [axis, a] of axesOf(def))
      if (isBindingRef(placement.variants?.[axis]) && Object.values(a.options).some((o) => o.styles?.[id])) walk.unknown = true;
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
    if (inner && inner.kind !== 'managed') return void (walk.unread = { placement: n, def: inner, slot: at.slot });
    const slots =
      inner?.kind === 'managed' && inner.tree ? Object.values(inner.tree.nodes).filter((x) => x.kind === 'slot' && x.slot === at.slot) : [];
    if (slots.length !== 1 || path.split('/').length > 16) return void (walk.unknown = true);
    sizingBoxes(walk, inner!.tree!, slots[0].id, n, `${path}/${n.id}`, out);
    if (walk.unread) return;
    // What this tree gives the placement (its class, variant styles and overrides) lands on the definition's root,
    // competing with that definition's own rules from another stylesheet: sizing styles there are not read.
    if (layers(at.id, n).some((l) => Object.values(l.styles).some((st) => st && SIZING_PROPS.some((k) => st[k] !== undefined))))
      return void (walk.unknown = true);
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
  // An item in a named area takes whatever columns the area covers: the whole grid is the safe reading.
  const area = item ? boxStyle(item, 'gridArea', range) : undefined;
  if (typeof area === 'string' && area.trim() && area.trim() !== 'auto') return 1;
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
    for (let i = 0; i + k <= tracks.length; i++)
      widest = Math.max(
        widest,
        tracks.slice(i, i + k).reduce((a, b) => a + b, 0)
      );
    return widest / total;
  };
  // Sized extra columns can be wider than the ones the grid sets, and an item can be placed in one: the whole grid
  // is the safe reading.
  if (boxStyle(grid, 'gridAutoColumns', range) !== undefined) return 1;
  const shares: number[] = [];
  const columns = boxStyle(grid, 'columns', range);
  // A column count that is not a whole number makes no columns in CSS: one implicit column holds everything.
  if (typeof columns === 'number' && columns >= 1)
    shares.push(Number.isInteger(columns) ? span(Array.from({ length: columns }, () => 1)) : 1);
  const template = boxStyle(grid, 'gridTemplate', range);
  if (typeof template === 'string') {
    // Only fr shares divide the grid in known parts; with a column of fixed or content width, any may be the widest.
    const fr = gridTemplateShares(template);
    shares.push(fr ? span(fr) : 1);
  }
  return shares.length ? Math.max(...shares) : 1;
}

/** Custom CSS properties that only paint: they never change how wide anything is laid out. */
const PAINT_ONLY_CSS =
  /^(filter|backdrop-filter|opacity|color|background(-[a-z]+)*|border(-[a-z]+)*|box-shadow|outline(-[a-z]+)*|mix-blend-mode|isolation|transition(-[a-z]+)*|cursor|text-[a-z-]+|font(-[a-z]+)*|letter-spacing|word-spacing|line-height|object-position|image-rendering|pointer-events|user-select|visibility|z-index|caret-color|accent-color|clip-path)$/;
/** The styles of an image that decide how much of its picture a crop needs. */
const CROP_PROPS = ['height', 'minHeight', 'maxHeight', 'aspectRatio', 'objectFit'];
/** The styles that decide how wide an element, or the elements inside it, can be. */
const SIZING_PROPS = [
  'layout',
  'columns',
  'gridTemplate',
  'gridTemplateAreas',
  'gridAutoColumns',
  'columnStart',
  'columnSpan',
  'gridArea',
  'width',
  'minWidth',
  'maxWidth',
  'flexGrow',
  'position',
  ...INSET_SIDES,
  'float',
  'marginInlineStart',
  'marginInlineEnd',
  'customCss'
];

/**
 * A realistic `sizes` hint for an image: in each range, its share of the grids around it (through the
 * placements whose slots hold it), capped by the narrowest fixed width or container among them, and widened for a
 * cropped picture. Each value is an upper estimate, so the browser never picks a copy smaller than the image shows;
 * gaps and padding are left out. It reads only plain layouts: anything else on the way (a minimum width, a
 * percentage, positioning, custom CSS that lays out) leaves the runtime default (100vw), as does null.
 * An image in a definition stops at the definition's root: a placement can widen any container there, so only a
 * grid's share or the image's own width counts.
 */
export function imageSizes(ctx: EmitCtx, node: GraphNode): string | null {
  const asset =
    node.kind === 'image' && !isBinding(node.image) && node.image?.assetId ? ctx.state.assets.assets[node.image.assetId] : undefined;
  // Shown at its own size, a picture is as wide as `sizes` says it is, whatever copy the browser picks: only its real
  // width draws it right (see also `ownWidthSizes`).
  if (showsAtOwnSize(ctx.state, ctx.def, node)) return asset?.width ? `${asset.width}px` : null;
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
  // In the content of Foundation's own Section, which is code, how wide anything around the image is cannot be
  // read, but the image's own pixel width or max width still caps it: only its own box is read, and the hint is that
  // cap at every size. Any other code component's styles may resize what its slot holds, and a design's image may be
  // given another bound by its placement: the default holds for both.
  const unread = walk.unread;
  if (unread) {
    const { def, slot } = unread;
    if (ctx.def || def.componentId !== 'layout.section' || slot !== 'content' || !rendersAsShipped(def)) return null;
  }
  const parentBox = boxes[1];
  if (unread) boxes.length = 1;
  /** Whether a box's own styles may lay it out in a way its layout value does not say. */
  const relaidOut = (styles: ResponsiveStyles) =>
    Object.entries(styles).some(
      ([scope, st]) =>
        (CONTAINER_SCOPES as readonly string[]).includes(scope) ||
        (typeof st?.customCss === 'string' &&
          st.customCss.split(';').some((d) => d.trim() && !PAINT_ONLY_CSS.test(d.split(':')[0].trim().toLowerCase())))
    );
  /** A keyword style value as the stylesheet writes it, trimmed. */
  const word = (v: unknown) => (typeof v === 'string' ? v.trim() : v);
  // Past the Section's slot, the image's parent is the element around it there, or else the Section's Container. Its
  // own custom layout or container width styles, and a scale of the image's own, can make it wider than its cap.
  const unreadParent: SizingBox | undefined = unread
    ? (parentBox ?? [{ styles: unread.placement.overrides?.container ?? {}, tier: 2 }])
    : undefined;
  if (unreadParent?.some((l) => relaidOut(l.styles))) return null;
  /**
   * The layout of the image's parent in a range. Past the Section's slot, '?' unless it is plainly a block or a
   * column (a row or a grid can stretch the image's height); the Section's Container is a column unless its
   * placement lays it out otherwise.
   */
  const parentLayout = (range: SizeRange): unknown => {
    if (!unreadParent) return parentBox ? word(boxStyle(parentBox, 'layout', range)) : undefined;
    const layout = word(boxStyle(unreadParent, 'layout', range)) ?? (parentBox ? undefined : 'stack');
    return layout === 'row' || layout === 'grid' ? '?' : layout;
  };
  // A container width range can change how wide a box on the way is, or how much of the picture a crop needs, at a
  // width no screen size tells: the default holds.
  const inContainer = (box: SizingBox, props: string[]) =>
    box.some(({ styles }) => CONTAINER_SCOPES.some((scope) => props.some((prop) => styles[scope]?.[prop] !== undefined)));
  if (boxes.some((box) => inContainer(box, SIZING_PROPS)) || inContainer(boxes[0], CROP_PROPS)) return null;
  // A cropped picture (cover) fills its box both ways, so it can need more width than the box has.
  const aspect = asset?.width && asset.height ? asset.width / asset.height : null;
  let gridded = false;
  let ownBound = false;
  // Wide screens get a hint of their own only where a box on the way is styled for Wide: otherwise they size as
  // Desktop's, which then covers every wider screen.
  const forWide = [...boxes, ...(unreadParent ? [unreadParent] : [])].some((box) =>
    box.some(({ styles }) => Object.keys(styles.wide ?? {}).length > 0)
  );
  const rangeMax = (range: SizeRange) => (range === 'desktop' && !forWide ? Infinity : RANGE_MAX[range]);
  const ranges: SizeRange[] = forWide ? ['wide', 'desktop', 'tablet', 'phone'] : ['desktop', 'tablet', 'phone'];
  const at = ranges.map((range): string | null => {
    // `share` of the viewport the image can take and `cap` the most it can take in pixels; `frozen` once a box's
    // own width decides it, after which outer boxes are only checked.
    let share = 1;
    let cap = Infinity;
    let frozen = false;
    // A viewport width of the image's own is measured from the screen wherever the image sits.
    let viewportWide = false;
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      const get = (prop: string) => boxStyle(box, prop, range);
      if (!['static', 'relative', 'sticky', undefined].includes(get('position') as string | undefined)) return null;
      for (const l of box)
        for (const css of responsiveScopesAt(range).map((s) => l.styles[s]?.customCss))
          if (typeof css === 'string' && css.split(';').some((d) => d.trim() && !PAINT_ONLY_CSS.test(d.split(':')[0].trim().toLowerCase())))
            return null;
      for (const side of ['marginInlineStart', 'marginInlineEnd'])
        if (get(side) !== undefined && get(side) !== 'auto' && px(get(side)) === null) return null;
      const minWidth = get('minWidth');
      if (minWidth !== undefined && minWidth !== 'auto' && px(minWidth) !== 0) return null;
      const rawWidth = get('width');
      const width = length(rawWidth);
      const maxPx = px(get('maxWidth'));
      const parent = boxes[i + 1] ? boxStyle(boxes[i + 1], 'layout', range) : i === 0 ? parentLayout(range) : undefined;
      const sized = rawWidth === undefined || rawWidth === 'fill' || (width?.unit === '%' && width.n === 100);
      // A floated box is as wide as its content needs, which can be wider than anything around it.
      if (i > 0 && width?.unit !== 'px' && !['none', undefined].includes(get('float') as string | undefined)) return null;
      // Growing in a row or stack, a declared width is only where the box starts.
      if ((!sized || unread) && (parent === 'row' || parent === 'stack' || parent === '?') && Number(get('flexGrow')) > 0) return null;
      // An image sized by its own picture stays inside its parent only through the theme's max-width: 100%, which a
      // max width of its own replaces.
      const intrinsic = i === 0 && (rawWidth === 'auto' || rawWidth === 'fit');
      if (!sized && !intrinsic && width?.unit !== 'px' && width?.unit !== 'vw' && !(i > 0 && (rawWidth === 'auto' || rawWidth === 'fit')))
        return null;
      if (
        intrinsic &&
        get('maxWidth') !== undefined &&
        maxPx === null &&
        !(length(get('maxWidth'))?.unit === '%' && length(get('maxWidth'))!.n <= 100)
      )
        return null;
      if (frozen) continue;
      if (i > 0 && get('layout') === 'grid') {
        const t = trackShare(box, boxes[i - 1], range);
        if (t < 1) gridded = true;
        share *= t;
      }
      if (i === 0 && (width?.unit === 'px' || width?.unit === 'vw' || maxPx !== null)) ownBound = true;
      if (i === 0 && width?.unit === 'vw') viewportWide = true;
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
      if (!frozen && i > 0 && parent === 'row') {
        share = Infinity;
        frozen = true;
      }
    }
    // A cropped picture: a fixed height needs the width that height gives the picture; otherwise the aspect ratio
    // its box is cut to does.
    let floor = 0;
    const fit = word(boxStyle(boxes[0], 'objectFit', range)) ?? 'cover';
    if (unread && Number(boxStyle(boxes[0], 'scale', range)) > 1) return null;
    const height = boxStyle(boxes[0], 'height', range) === 'auto' ? undefined : boxStyle(boxes[0], 'height', range);
    const minHeight = boxStyle(boxes[0], 'minHeight', range);
    const ratioValue = boxStyle(boxes[0], 'aspectRatio', range);
    // Past the Section's slot, a picture whose shape is not known (one a collection binds, say) may be cropped by
    // any box not shaped by the picture itself, by however much.
    if (unread && fit === 'cover' && !aspect) {
      const shaped = [height, minHeight, ratioValue].some((v) => v !== undefined && v !== 'auto' && px(v) !== 0);
      if (shaped || parentLayout(range) === '?') return null;
    }
    if (fit === 'cover' && aspect) {
      // In a row (or past the Section's slot, anything but a block or a column) the image can stretch to a height
      // not known here.
      if (height === undefined && (parentLayout(range) === 'row' || parentLayout(range) === '?')) return null;
      for (const h of [height, minHeight]) {
        if (h === undefined || h === 'auto' || px(h) === 0) continue;
        if (px(h) === null) return null;
        floor = Math.max(floor, aspect * px(h)!);
      }
      const ratio = parseRatioPair(ratioValue);
      if (ratio && height === undefined) {
        const crop = Math.max(1, aspect / (ratio.w / ratio.h));
        [share, cap] = [share * crop, cap * crop];
      }
    }
    // Past the Section's slot, nothing outside the image is known to be narrower than the screen: only its own cap,
    // or its own viewport width.
    if (unread && !viewportWide) return cap < Infinity ? `${Math.ceil(Math.max(cap, floor) - 1e-6)}px` : null;
    // Both are upper estimates; a fixed cap is the closer one when it is narrower than the range's widest screen.
    // A floor wider than the share on the range's narrowest screen is covered by the share on its widest, or on
    // desktops (which have no widest) by a larger share. Rounded up, never down, past float noise.
    const toPx = (v: number) => `${Math.ceil(v - 1e-6)}px`;
    if (cap < Infinity && cap <= share * rangeMax(range)) {
      // A fluid reading column capped at 720px can be half that on a phone. Keep the viewport constraint
      // for a container's cap. The image's own width, a row or a height-based crop can overflow that column.
      if (range === 'phone' && !ownBound && share === 1 && !floor && cap > RANGE_MIN.phone) return `min(100vw, ${toPx(cap)})`;
      return toPx(Math.max(cap, floor));
    }
    if (!Number.isFinite(share)) return null;
    if (floor > share * RANGE_MIN[range] && rangeMax(range) < Infinity)
      return toPx(Math.max(floor, Math.min(cap, share * rangeMax(range))));
    return `${Math.ceil(Math.max(share, floor / RANGE_MIN[range]) * 10000 - 1e-6) / 100}vw`;
  });
  if (at.includes(null) || (ctx.def && !gridded && !ownBound)) return null;
  const [desktop, tablet, phone] = forWide ? at.slice(1) : at;
  const wide = forWide && at[0] !== desktop ? `(min-width: 1440px) ${at[0]}, ` : '';
  if (!wide && desktop === tablet && (tablet === phone || phone === `min(100vw, ${tablet})`)) return phone === '100vw' ? null : phone;
  return `${wide}(min-width: 1024px) ${desktop}, (min-width: 768px) ${tablet}, ${phone}`;
}

/** Part IDs the editor's preview can name in a class (see the part marks given to a code placement). */
const PART_CLASS_ID = /^[A-Za-z][A-Za-z0-9_-]{0,80}$/;

function emitNodeInner(ctx: EmitCtx, node: GraphNode): string {
  const p = pad(ctx);
  // A page's or the shared header's or footer's layer hidden at every size shows visitors nothing, so search services
  // that index the built site leave it out, as the site's own index does (see generator/search.ts). A design's own
  // layer is never marked: a placement or a variant can show it again, and its markup is every placement's.
  const unseen = !ctx.def && 'styles' in node && hiddenEverywhere(node.styles) ? ' data-search-ignore' : '';
  const ids = appearAttrs(ctx, node) + idAttrs(ctx, node.id) + unseen + propVarAttr(ctx, node) + dataAttrs(node);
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
        const tag =
          choices.tags.length === 1
            ? js(fallback)
            : `${js(choices.tags.slice(0, -1))}.includes(${choices.value}) ? ${choices.value} : ${js(fallback)}`;
        return `${p}<SoLink link={${link}} card={${tag}} ${attrs}>${children ? `\n${children}\n${p}` : ''}</SoLink>`;
      }
      // A carousel's list is rendered by the runtime helper, which puts its buttons beside it.
      if (!card && isCarouselTrack(node)) {
        useImport(ctx, 'SoCarousel', `${RUNTIME_DIR}/Carousel.svelte`);
        return `${p}<SoCarousel ${attrs}>${children ? `\n${children}\n${p}` : ''}</SoCarousel>`;
      }
      if (choices.tags.length === 1)
        markup = `${q}<${choices.tags[0]} ${attrs}>${children ? `\n${children}\n${q}` : ''}</${choices.tags[0]}>`;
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
      const link =
        node.link === undefined || node.link === null
          ? 'null'
          : isBinding(node.link)
            ? bindExpr(ctx, node.link)
            : js(resolveLink(node.link as LinkValue, ctx.rctx));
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
      const val = isBinding(node.text)
        ? bindExpr(ctx, node.text)
        : js(Array.isArray(node.text) ? richTextToPlain(toRichText(node.text)) : node.text);
      const parentId = parentMap(ctx.tree).get(node.id);
      const parent = parentId ? ctx.tree.nodes[parentId] : undefined;
      const labels = !node.anchor && parent && labellingHeading(ctx, parent)?.id === node.id;
      const idAttr = labels ? ` id={${headingIdExpr(ctx, node)}}` : anchorAttr(ctx, node);
      const attrs = `class=${classExpr(ctx, node)}${idAttr}${stateElementAttrs(ctx, node)}${ids}`;
      const content = linkedContent(ctx, node, val, timeContent(ctx, node, val));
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
      // A bound picture's own width is known only as the page renders.
      const own =
        !sizes && showsAtOwnSize(ctx.state, ctx.def, node) ? ` sizes={(${val})?.width ? \`\${(${val}).width}px\` : undefined}` : '';
      const fallback = node.fallbackAlt !== undefined ? ` fallbackAlt={${bindExpr(ctx, node.fallbackAlt)}}` : '';
      // A picture that drifts in its frame sits in one, which takes the image's classes and attributes.
      const frame = parallaxFrame(ctx.state, ctx.def, node) === 'image' ? ' frame' : '';
      // So does one that zooms with nothing around it to clip it, so the picture scales inside its own edges (#4096).
      const zoom = node.zoomFrame === true ? ' zoom' : '';
      return `${p}<SoImage image={${val}}${eager}${sizes ? ` sizes=${js(sizes)}` : own}${fallback}${frame}${zoom} class=${classExpr(ctx, node)}${anchorAttr(ctx, node)}${ids} />`;
    }
    case 'link': {
      // A button that copies text or calls one of the site's endpoints when clicked (#5392): its helper holds what it
      // says of each click, so every placement and repeated item has its own.
      const clickAction = workingClickAction(node);
      if (clickAction) {
        useImport(ctx, 'SoButtonAction', `${RUNTIME_DIR}/${BUTTON_ACTION_FILE}`);
        const name = nameAttr(ctx, 'aria-label', node.ariaLabel);
        return `${p}<SoButtonAction action={${js(clickAction)}} appearance={${bindExpr(ctx, node.appearance)}} class=${classExpr(ctx, node)}${anchorAttr(ctx, node)}${name}${ids}>${linkContent(ctx, node, bindExpr(ctx, node.label))}</SoButtonAction>`;
      }
      useImport(ctx, 'SoLink', `${RUNTIME_DIR}/Link.svelte`);
      const link = isBinding(node.link) ? bindExpr(ctx, node.link) : js(resolveLink(node.link as LinkValue, ctx.rctx));
      // A button choosing an option may fall back to the option's label: a conditional, so it is wrapped.
      const choice = ctx.widgets?.buttons.has(node.id) ? choiceLabel(ctx, node.id) : bindExpr(ctx, node.label);
      const label = choice.startsWith('has(') ? `(${choice})` : choice;
      const appearance = bindExpr(ctx, node.appearance);
      const name = nameAttr(ctx, 'aria-label', node.ariaLabel);
      // A button that changes UI state is a real button wherever it has nowhere to go (see the Link helper).
      const role = ctx.widgets?.buttons.get(node.id);
      const handler = ctx.def
        ? stateActionHandler(ctx, node.id, node.stateAction, role?.role === 'dialog' ? ctx.widgets!.overlays.get(role.overlay) : undefined)
        : null;
      const click = handler ? ` so_control onclick={${handler}}${stateButtonAttrs(ctx, node)}` : '';
      // A text link, or one that may be, is marked as the site's own (see PLACED_LINK_CLASS): the runtime draws any
      // appearance but a button's or a plain link's as one (runtime Link.svelte), an empty one too.
      const placed = isBinding(node.appearance) || !NOT_TEXT_LINKS.has(String(node.appearance)) ? [js(PLACED_LINK_CLASS)] : [];
      return `${p}<SoLink link={${link}} appearance={${appearance}} class=${classExpr(ctx, node, placed)}${anchorAttr(ctx, node)}${name}${click}${ids}>${linkContent(ctx, node, label)}</SoLink>`;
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
        const icon =
          typeof node.icon === 'string' && (Object.hasOwn(ICONS, node.icon) || resolveAssetIcon(ctx.state.assets.assets, node.icon))
            ? node.icon
            : DIVIDER_ICON;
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
      if (archive !== undefined)
        list = `(${ctx.archiveBrowse!.matches} ? ${ctx.archiveBrowse!.matches}.map((so_e) => so_e.loops[${archive}]) : ${list})`;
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
      const otherwise = none
        ? `${p}{:else}\n${slot && browsed ? `${p}\t{#if so_rows_${slot.n}.length === 0}\n${indentBlock(indentBlock(none))}\n${p}\t{/if}` : indentBlock(none)}\n`
        : '';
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
  const ids = idAttrs(ctx, node.id) + propVarAttr(ctx, node) + dataAttrs(node);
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
  const peekButton = (q: string) =>
    `${q}<button type="button" class="so-overlay-peek" data-so-editor-only="" data-so-overlay-peek="" aria-controls={${id}} aria-expanded="false">{${js(`${o.mode === 'dialog' ? 'Dialog' : 'Drawer'}: ${name}`)}}</button>`;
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
  if (
    heading &&
    !isBinding(heading.text) &&
    !(Array.isArray(heading.text) ? richTextToPlain(toRichText(heading.text)) : String(heading.text ?? '')).trim()
  )
    heading = null;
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
  const label = named
    ? `${named} ? ${value} : ${worded ? `${worded} ? undefined : ${fallback}` : 'undefined'}`
    : `${worded} ? undefined : ${fallback}`;
  return ` aria-label={${label}} aria-labelledby={${[named && `!${named}`, worded].filter(Boolean).join(' && ')} ? ${by} : undefined}`;
}

/**
 * The script of a design's dialogs and drawers (see emitOverlay): each one's <dialog> and the button that last opened
 * it, and an effect opening it as a modal while its state says so. Leaving the page closes them, without taking the
 * focus back: a header or footer stays while the page changes. In the editor's variant one opens only while the page
 * is previewed as visitors see it (the bridge marks <html> with `data-so-bridge="preview"`), never while it is edited
 * or before the editor has said which.
 */
export function overlayScript(ctx: EmitCtx): string {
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
    lines.push(
      `\tlet ${o.dialog} = $state();`,
      `\tlet ${o.opener} = null;`,
      `\t$effect(() => overlayOpen(${o.dialog}, ${ctx.instrument ? `so_previewing && ${open}` : open}));`
    );
  }
  lines.push(`\tbeforeNavigate(() => {`);
  for (const o of overlays) lines.push(`\t\t${o.opener} = null;`, `\t\t${ctx.states!.get(o.state)!.local} = ${js(!o.shows)};`);
  lines.push(`\t});`);
  return lines.join('\n') + '\n';
}

/**
 * A plain text's words, inside a `<time>` element while it states a date: its `datetime` (a YYYY-MM-DD date, or a
 * YYYY-MM-DDTHH:MM date and time, bound or literal) is the machine-readable form of the words. A date that is empty or not a calendar day leaves the words
 * as they are.
 */
function timeContent(ctx: EmitCtx, node: GraphNode & { kind: 'text' }, val: string): string {
  const dt = node.datetime;
  if (dt === undefined || node.rich) return `{${val}}`;
  if (!isBinding(dt))
    return typeof dt === 'string' && isDateFieldValue(dt.trim(), true) ? `<time datetime={${js(dt.trim())}}>{${val}}</time>` : `{${val}}`;
  // A bound value is only a date when it is one: a placement's text that is not leaves the words plain.
  useImport(ctx, '{ isDate }', `${RUNTIME_DIR}/util.js`);
  const expr = bindExpr(ctx, dt);
  return `{#if isDate(${expr})}<time datetime={${expr}}>{${val}}</time>{:else}{${val}}{/if}`;
}

/**
 * A plain text's words as one link inside its own tag, while it has a destination (`<h2><a>…</a></h2>`, an entry's
 * linked title): the Link helper's inline form, a bare anchor the theme's heading link styles reach, which renders the
 * words alone wherever the destination resolves to nowhere (a row whose entry has no page).
 */
function linkedContent(ctx: EmitCtx, node: GraphNode & { kind: 'text' }, val: string, content: string): string {
  const l = node.link;
  if (l === undefined || l === null || node.rich) return content;
  if (!isBinding(l) && (l as LinkValue).type === 'none') return content;
  // A link with no words would have no name: empty words stay unlinked.
  if (!isBinding(node.text) && !String(Array.isArray(node.text) ? richTextToPlain(toRichText(node.text)) : node.text).trim())
    return content;
  useImport(ctx, 'SoLink', `${RUNTIME_DIR}/Link.svelte`);
  const link = isBinding(l) ? bindExpr(ctx, l) : js(resolveLink(l as LinkValue, ctx.rctx));
  const linked = `<SoLink link={${link}} inline>${content}</SoLink>`;
  return isBinding(node.text) ? `{#if (${val} ?? '').toString().trim()}${linked}{:else}${content}{/if}` : linked;
}

/**
 * What a link shows: its label, and its icon (decorative, since the label names the link) on the chosen side.
 * A bound icon shows only while it is set, and a bound side is read at runtime.
 */
function linkContent(ctx: EmitCtx, node: GraphNode & { kind: 'link' }, label: string): string {
  // Where the site cuts text off, the label is a box of its own, taking the link's clipping: nothing where none
  // applies. It gives up the room, so an icon beside it keeps its size.
  const text = truncatesText(ctx.state)
    ? `<span class="so-link__label" style="flex-shrink:999;min-width:0;overflow:inherit;text-overflow:inherit">{${label}}</span>`
    : `{${label}}`;
  const icon = node.icon;
  if (icon === undefined || (!isBinding(icon) && !String(icon).trim())) return text;
  useImport(ctx, 'SoIcon', `${RUNTIME_DIR}/Icon.svelte`);
  const name = isBinding(icon) ? bindExpr(ctx, icon) : js(String(icon));
  const mark = (side: string) => {
    const svg = `<SoIcon name={${name}} class=${js(`so-link__icon so-link__icon--${side}`)} />`;
    if (!isBinding(icon)) return svg;
    useImport(ctx, '{ has }', `${RUNTIME_DIR}/util.js`);
    return `{#if has(${name})}${svg}{/if}`;
  };
  const at = (side: string) => (side === 'end' ? `${text}${mark('end')}` : `${mark('start')}${text}`);
  const position = node.iconPosition;
  if (!isBinding(position)) return at(position === 'end' ? 'end' : 'start');
  return `{#if ${bindExpr(ctx, position)} === 'end'}${at('end')}{:else}${at('start')}{/if}`;
}

/** The shared header's logo as the footer is given it (EmitCtx.footerLogo): resolved as the footer's own would be. */
function headerLogoExpr(logo: NonNullable<EmitCtx['footerLogo']>, schema: PropSchema, rctx: ResolveContext): string {
  const one = (value: unknown) => (value ? valueExpr('logo', schema, value, rctx) : 'null');
  if ('value' in logo) return one(logo.value);
  const entries = Object.entries(logo.byLanguage).map(([code, value]) => `${js(code)}: ${one(value)}`);
  return `((logos, code) => (Object.hasOwn(logos, code) ? logos[code] : logos[${js(logo.site)}]))({ ${entries.join(', ')} }, language.toLowerCase())`;
}

/** Whether a property's value is, or holds, the example form address (isExampleEndpoint). */
function holdsExample(value: unknown): boolean {
  if (value && typeof value === 'object') return Object.values(value).some(holdsExample);
  return typeof value === 'string' && isExampleEndpoint(value);
}

/** A property's value with each example form address in it left empty. */
function withoutExample(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutExample);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withoutExample(v)]));
  return holdsExample(value) ? '' : value;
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
  const tool =
    !ctx.instrument && !ctx.standalone && webMcpOn(ctx.state.site) && declaresFormTool(def)
      ? formTool(ctx.state, node, ctx.def ? undefined : ctx.toolNames?.get(node.id))
      : null;
  useImport(ctx, name, tool ? webMcpFormFile(def) : defFile(def));
  const attrs: string[] = [];
  if (tool) attrs.push(`so_webmcp={${js(tool)}}`);
  // Class: definitions pass their node class; pages pass nothing (overrides use so_o). A code placement inside a
  // definition shows its root again through the same markers a page's code placement takes (see shownClasses).
  const rootShown = shownClasses(def, node.overrides?.root).trim();
  // In the editor's preview its root is also marked (`so-code-root`) for the canvas to find, a class beside the
  // design's own node class, so the class the code is given is never empty either way (see the page's, below).
  const rootFound = ctx.instrument && code ? [js(CODE_ROOT_CLASS)] : [];
  if (ctx.def) attrs.push(`class=${classExpr(ctx, node, [...(rootShown ? [js(rootShown)] : []), ...rootFound])}`);
  // A page placement kept from a detached design still hands its root the inert classes it had there, for the theme
  // (with a code component's root override class, below). A code component with a property of that name takes none.
  const pageClasses = ctx.def || (code && Object.hasOwn(def.properties, 'class')) ? [] : detachedClasses(node);
  /** The key each property is passed under: a design's file takes its names as the design renamed them (propKey). */
  const keyed: ComponentDefinition = design ? { ...def, kind: 'managed' } : def;
  /** The empty-state messages of its connected lists that show no entry, each with when it shows, if not always. */
  const empties: Array<{ text: string; when?: string }> = [];
  // What the placement's property rules decide (#4531), worked out once it has a conditional default to give.
  let rules: PropRuleState | undefined;
  const ruled = () => (rules ??= propRuleState(def, { props: node.props, variants: node.variants }));
  let placing: boolean | undefined;
  const placesForm = () => (placing ??= formPlacing(ctx.state).has(def.id));
  for (const [propName, schema] of Object.entries(def.properties).sort(([a], [b]) => a.localeCompare(b))) {
    // Without a value of its own a placement shows its default: the first conditional one that holds (#4531), worked
    // out as the site runs where a condition reads a binding (ruledDefaultExpr).
    // A contact form, or a design that places one, is given its own default: where the form sends never follows a
    // choice (validation refuses it, and the routing checks read that one default).
    const unsetRuled = !Object.hasOwn(node.props, propName) && hasConditionalDefaults(schema) && !placesForm();
    const fallback = unsetRuled ? ruled().defaultOf(propName) : schema.default;
    const ruledExpr = unsetRuled && fallback === UNKNOWN ? ruledDefaultExpr(ctx, def, node, propName, ruled()) : null;
    // A form's questions connected to a collection offer the entries it has as the site is written, as plain choices.
    const raw = withChoiceSources(
      ctx.state,
      def,
      node,
      propName,
      Object.hasOwn(node.props, propName) ? node.props[propName] : fallback === UNKNOWN ? schema.default : fallback
    );
    const rctx = code ? { ...ctx.rctx, forCode: true } : ctx.rctx;
    // The example address is written as no address wherever it would decide where a form sends (a form, a copy of one,
    // or a design that passes it on), so the website sends visitors' messages nowhere instead (#6861).
    // It may sit in a field or a row of the value, and an empty stored value is written as the default.
    const sent = raw ?? schema.default;
    const value = holdsExample(sent) && formDestinationProps(ctx.state).get(def.id)?.has(propName) ? withoutExample(sent) : raw;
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
      const appended =
        propName === 'links' && !ctx.def && ctx.menuSwitch?.nodeIds.has(node.id) ? `${ctx.menuSwitch.expr}.length === 0` : undefined;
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
          : js(
              resolveValue(
                schema,
                [],
                rctx,
                // On the page itself, it may leave out what the feeds placed above it list (#5748).
                placedQuery(ctx.state, ctx.tree, node.id, entryQuery(def.properties, node.props), { entry: rctx.entry })
              )
            )
        : (ruledExpr ?? (isBinding(raw) ? bindExpr(ctx, raw) : valueExpr(propName, schema, value, rctx)));
    // One visitors browse shows the items of its own that match.
    const slot = listing?.browse ? ctx.browse?.get(`prop:${node.id}|${propName}`) : undefined;
    const browsed = slot ? listingBrowse(ctx.state, listing!.collection, listing!.entries) : undefined;
    if (slot && browsed)
      expr = browsedRows(ctx, slot, listing!.today ? items : expr, browsed, listing!.collection!.settings.name, listing!.today);
    // A value bound from the design arrives as blocks; each field the code takes as paragraph strings is converted.
    const fields = code && isBinding(raw) ? paragraphFields(schema) : [];
    if (code && isBinding(raw) && ((schema.type === 'richtext' && !codeTakesBlocks(schema)) || fields.length)) {
      useImport(ctx, '{ richParagraphs }', `${RUNTIME_DIR}/util.js`);
      // An object is converted as the one item of a list.
      expr =
        schema.type === 'richtext'
          ? `richParagraphs(${expr})`
          : schema.type === 'object'
            ? `richParagraphs([${expr}], ${js(fields)})[0]`
            : `richParagraphs(${expr}, ${js(fields)})`;
    }
    // The shared header's menu ends with the links to the site's other languages, for the page shown.
    if (propName === 'links' && !ctx.def && ctx.menuSwitch?.nodeIds.has(node.id)) expr = `[...(${expr} ?? []), ...${ctx.menuSwitch.expr}]`;
    // The shared footer with no logo of its own shows the header's (#4082).
    if (propName === 'logo' && !ctx.def && ctx.footerLogo && footerTakesHeaderLogo(def) && !ownFooterLogo(raw))
      expr = headerLogoExpr(ctx.footerLogo, schema, rctx);
    attrs.push(propAttr(propKey(keyed, propName), expr));
  }
  // A theme section's light tone shows as its Dark one over a picture its overlay darkens (#4089).
  const variants = photoVariants(ctx.state, def, node);
  const chosen = Object.entries(selectedVariants(def, variants));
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
    const own = code && variants && Object.hasOwn(variants, axis) ? variants[axis] : undefined;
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
  if (holdsListing(ctx.state, def)) attrs.push(`so_browse_at={${listingName(ctx, js(`${node.id}-`))}}`);
  // The first section's images load eagerly through every definition between the page and the image.
  if (takesEager(ctx.state, def)) {
    if (!ctx.items.length && (ctx.def || ctx.firstSection)) attrs.push(ctx.def ? 'so_eager={so_eager}' : 'so_eager={true}');
  }
  // A code placement that turns Parallax on for a part its code frames tells the code which, on a page or in a design.
  if (def.kind === 'code') {
    const drifting = Object.keys(node.overrides ?? {})
      .filter((pid) => codeParallaxFrame(calledFor(def, design, pid), pid, node.overrides![pid]))
      .sort();
    if (drifting.length) attrs.push(`so_px={${js(Object.fromEntries(drifting.map((pid) => [pid, true])))}}`);
  }
  // Instance overrides at page level are applied through generated override classes. Code components get the
  // same map, and their root override also through `class`, which every code component places on its root.
  // The editor's preview finds each declared part of a code placement by a class of its own (`so-part--total`), given
  // through the same hook its styles take, so a part is picked on the canvas without the code carrying any marker.
  const partMarks =
    ctx.instrument && !ctx.def && def.kind === 'code'
      ? Object.keys(def.parts)
          .filter((pid) => pid !== 'root' && PART_CLASS_ID.test(pid))
          .sort()
      : [];
  if (!ctx.def && ((node.overrides && Object.keys(node.overrides).length) || partMarks.length)) {
    const map: Record<string, string> = {};
    // A code placement shows a part its code hides through classes, since its stylesheet cannot see those hides.
    for (const partId of Object.keys(node.overrides ?? {}).sort())
      map[partId] = overrideClass(node.id, partId) + shownClasses(def, node.overrides![partId]);
    for (const pid of partMarks) map[pid] = Object.hasOwn(map, pid) ? `${map[pid]} so-part--${pid}` : `so-part--${pid}`;
    // Its root too (`so-code-root`), by the hook its root styles take, so a style chosen for the whole placement shows on
    // the element its saved style reaches before that style is saved (the editor's early preview, lib/style-preview).
    // Only beside the root's own class: a placement with no root style is given none, as on the site, so code that
    // falls back to a class of its own when given none draws the same in the editor.
    if (ctx.instrument && code && Object.hasOwn(map, 'root')) map.root = `${map.root} ${CODE_ROOT_CLASS}`;
    attrs.push(
      `so_o={${js(
        Object.fromEntries(
          Object.keys(map)
            .sort()
            .map((k) => [k, map[k]])
        )
      )}}`
    );
    if (code && map.root && !Object.hasOwn(def.properties, 'class')) pageClasses.unshift(map.root);
  }
  if (pageClasses.length) attrs.push(`class=${attrJs(pageClasses.join(' '))}`);
  // The editor's preview gives a code placement the hook its code marks typed-over text with (see shared/code-text),
  // where the placement's own properties are what the page edits. The website is given none, so it carries no marker.
  if (
    ctx.instrument &&
    !ctx.def &&
    def.kind === 'code' &&
    !Object.hasOwn(def.properties, CODE_TEXT_HOOK) &&
    new RegExp(`\\b${CODE_TEXT_HOOK}\\b`).test(def.source ?? '')
  )
    attrs.push(`${CODE_TEXT_HOOK}={${CODE_TEXT_HOOK_JS}}`);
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
      if (partId !== 'root' && Object.hasOwn(def.parts, partId) && calledFor(def, design, partId) === def)
        map[partId] = nestedOverrideClass(ctx.def, node.id, partId) + shownClasses(def, node.overrides![partId]);
    // A managed component's inner parts take a class of the design's only for its state rules (see nestedStateMarker).
    if (design)
      for (const partId of Object.keys(node.overrides ?? {}).sort()) {
        const marker = calledFor(def, design, partId) === design ? nestedStateMarker(ctx.def, design, node, partId) : undefined;
        if (marker) map[partId] = marker;
      }
    if (Object.keys(map).length)
      attrs.push(
        `so_o={${js(
          Object.fromEntries(
            Object.keys(map)
              .sort()
              .map((k) => [k, map[k]])
          )
        )}}`
      );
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
        // The shared footer's newsletter sign-up is turned on in the footer's Inspector, not filled on the canvas, so it
        // leaves no box in the footer of every page while it is off (#4131).
        const switched = !ctx.def && ctx.ctxExpr === 'shell:footer' && slotName === FOOTER_NEWSLETTER_SLOT && declaresFooterNewsletter(def);
        const marker =
          ctx.instrument && !studio && !switched
            ? emptySlotMarker(def.slots[slotName], slotName, ctx.def ? '' : slotAddress(ctx, node.id))
            : '';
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
  let markup = [
    ...beside,
    slotContent ? `${open}>\n${slotContent}\n${p}</${name}>` : `${open}/>`,
    ...empties.map((e) => placementEmptyMessage(ctx, node.id, e.text, e.when))
  ].join('\n');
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
function codeItemMarks(
  def: ComponentDefinition,
  node: InstanceNode,
  design: ComponentDefinition | undefined,
  ctx: EmitCtx
): Record<string, [string, string]> {
  const out: Record<string, [string, string]> = {};
  // Code converted from a design's file shows the design's own parts as the design did; only its code's own are marked.
  for (const partId of Object.keys(def.parts).sort()) {
    if (calledFor(def, design, partId) !== def) continue;
    const list = repeatedPartList(def, partId);
    if (!list) continue;
    const items = Object.hasOwn(node.listSources ?? {}, list)
      ? (connectedList(ctx.state, def, node, list, ctx.rctx, { onDay: true })?.items ?? [])
      : placementItems(def, node, list);
    for (const item of items) if (typeof item.id === 'string') out[itemOverrideClass(node.id, partId, item.id)] = [partId, item.id];
  }
  return out;
}

/** Whether a managed design shows content of its own in a slot a placement leaves empty. */
function designFallback(def: ComponentDefinition, slot: string): boolean {
  return (
    def.kind === 'managed' &&
    Object.values(def.tree?.nodes ?? {}).some((n) => n.kind === 'slot' && n.slot === slot && slotFallback(n).length > 0)
  );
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
  if (!ctx.instrument || !ctx.def || typeof node.tag !== 'string' || !LIST_PLACEHOLDER_TAGS.has(node.tag) || node.children.length !== 1)
    return '';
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
  const label = (typeof schema.label === 'string' && schema.label.trim()) || 'Images';
  return mediaCueMarkup(
    {
      kind: /slide/i.test(label) ? 'slides' : 'images',
      label,
      text: 'Choose the pictures to show from Assets.',
      action: 'Choose images',
      prop: listProp
    },
    null,
    `class="so-list-empty" data-so-editor-only="" data-so-list-empty={${js(listProp)}}`
  );
}

/**
 * The editor's variant of a code Gallery or Carousel as Foundation ships it (rendersAsShipped), whose markup shows
 * nothing at all while its list of images is empty (`{#if has(slides)}`), so the canvas showed its heading over blank
 * space (#2334). Its code has no tree to write the placeholder into, so the editor's copy of the file gains the same
 * `{:else if so_editing}` branch a managed design's list has, in the section where the list goes. Only the release's
 * own markup is read this way: code changed from it decides for itself what it shows, and the website's copy is the
 * code as written.
 */
export function withEmptyListCue(def: ComponentDefinition, source: string): string {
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
    "\t// The editor's preview only: whether the editor shows the page in Edit, for the empty list's placeholder.",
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
  return (
    def.kind === 'code' &&
    !Object.hasOwn(def.properties, CODE_EDITING_PROP) &&
    new RegExp(`\\b${CODE_EDITING_PROP}\\b`).test(def.source ?? '')
  );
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
  const label = ctx.instrument ? emptyFrameLabel(node) : null;
  return label === null ? '' : ` data-so-empty-layout={${js(label)}}`;
}

/**
 * The script's own declarations, after its imports and properties: what each browsed listing shows (see browsedRows)
 * and, in editor variants, `so_editing`, whether the editor shows the page in Edit (the bridge marks <html> with
 * `data-so-editing`), for what the markup shows only then. False until mounted, so the server's render and the
 * first paint have none of it, as Preview has none. The page's globals are reached through `globalThis`, which no
 * property's local takes (see INTERNAL_LOCALS): a component's own property may be called `document`.
 */
export function editingState(ctx: EmitCtx): string {
  // What the file's browsed listings show, and what their controls read (see browsedRows).
  const data = ctx.browseData?.length ? `${ctx.browseData.join('\n')}\n` : '';
  if (!ctx.usesEditing) return data;
  return (
    data +
    [
      `\tlet so_editing = $state(false);`,
      `\t$effect(() => {`,
      `\t\tconst html = globalThis.document.documentElement;`,
      `\t\tconst sync = () => (so_editing = html.hasAttribute('data-so-editing'));`,
      `\t\tsync();`,
      `\t\tconst watch = new globalThis.MutationObserver(sync);`,
      `\t\twatch.observe(html, { attributes: true, attributeFilter: ['data-so-editing'] });`,
      `\t\treturn () => watch.disconnect();`,
      `\t});`
    ].join('\n') +
    '\n'
  );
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
export const GUEST_HEADER = 'x-siteorigin-live-guest';

/** The snippet a code placement's boundary shows when it throws (see renderErrorBoundary). */
const RENDER_ERROR_SNIPPET = 'so_render_failed';

export function hotBoundary(markup: string, roots: number): string {
  if (roots === 1 && /^<[a-z][a-z0-9-]*[\s/>]/.test(markup.trimStart())) return markup;
  return `{#key 'siteorigin'}\n${markup}\n{/key}`;
}

export function renderImports(imports: Map<string, string>): string {
  return [...imports.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, path]) => `\timport ${name} from ${js(path)};`)
    .join('\n');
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
export function takesEager(state: ProjectState, def: ComponentDefinition, memo: Map<string, boolean> = new Map()): boolean {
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
export function treeTakesEager(state: ProjectState, def: ComponentDefinition, memo: Map<string, boolean>, path: Set<string>): boolean {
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
function pageRowNeeds(
  state: ProjectState,
  def: ComponentDefinition,
  memo: Map<string, RowNeeds | null> = new Map(),
  path: Set<string> = new Set()
): RowNeeds | null {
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
export function treeRowNeeds(
  state: ProjectState,
  def: ComponentDefinition,
  memo: Map<string, RowNeeds | null> = new Map(),
  path: Set<string> = new Set()
): RowNeeds | null {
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
              placedRows(rctx, { feed: 'entries', ...(max !== undefined ? { max } : {}) }, query).map((r) => ({
                ...r,
                pageLink: resolveLink(r.pageLink as LinkValue, rctx),
                image: resolveImage(r.image as ImageValue, rctx)
              }))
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
  const fields = Object.entries(schema.fields)
    .filter(([k]) => k !== 'id')
    .map(([k, f]) => `${js(k)}: ${Object.hasOwn(filled, k) ? `row[${js(k)}]` : js(resolveValue(f, f.default, rctx))}`);
  let expr = `(so_pages?.entries?.[${js(entryQueryKey(query, Number.isFinite(limit) ? limit : undefined))}] ?? [])`;
  if (Number.isFinite(limit)) expr += `.slice(0, ${limit})`;
  return `${expr}.map((row) => ({ id: row.id${fields.map((f) => `, ${f}`).join('')} }))`;
}

/** The class of an entry's own text on its page, which ARTICLE_STYLE (index.ts) styles. */
export const ARTICLE_BODY_CLASS = 'so-article-body';

/**
 * The class of an entry page's links to the entries listed beside it, and of a nav holding nothing else: ways around
 * the site that a theme can leave out of print.
 */
const ENTRY_NAV_CLASS = 'so-entry-nav';
