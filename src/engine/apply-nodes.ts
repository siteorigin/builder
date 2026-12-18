/** Node operations (`node.*`), pattern insertion and component swaps. */
import { dropMissingPresetLinks, presetLinksRefused } from '@shared/element-presets';
import { propBindingSchema } from '@shared/bindings';
import { isLinkedFileKind } from '@shared/document-files';
import {
  type ProjectState,
  type GraphNode,
  type NodeTree,
  type InstanceNode,
  type OwnerRef,
  type ComponentDefinition,
  type ListItem,
  isBinding,
  type ElementNode,
  isAppearPreset,
  slotChildren,
  conditionRef,
  isComparison,
  repeatProp,
  type LinkValue,
  type StyleValue,
  type BackgroundImageValue,
  isContainerScope,
  styleScopeKey,
  type ResponsiveStyles,
  type StyleScope,
  type StyleState,
  type StyleScopeKey,
  parseStyleScopeKey,
  type PropSchema,
  DIVIDER_SHAPES,
  type DividerNode,
  ICON_POSITIONS,
  type IconPosition,
  ELEMENT_ACTIONS,
  type ElementAction,
  type TextTag,
  isHeadingTag,
  type ElementTag,
  isImageAppearPreset,
  IMAGE_APPEAR_PRESETS,
  isTextAppearPreset,
  TEXT_APPEAR_PRESETS,
  APPEAR_PRESETS,
  type AppearPreset,
  isAppearFrom,
  APPEAR_FROMS,
  type TextNode,
  type ImageNode,
  isAppearDelay,
  APPEAR_DELAYS,
  OVERLAY_MODES,
  STATE_ENTERS,
  isStateEnter,
  type OverlayMode,
  type FilterValue,
  type ButtonClickAction,
  type PartVariable
} from '@shared/types';
import { clickActionConflict, clickActionProblem } from '@shared/button-actions';
import type { Op } from '@shared/ops';
import {
  activeScrollMotion,
  NESTED_SCROLL_MOTIONS,
  presetPlaysAt,
  scrollMotionOwner,
  scrollMotionPlace,
  scrollMotionProblem
} from '@shared/scroll-motion';
import { normalizeColorText } from '@shared/color-names';
import {
  STYLE_PROP_MAP,
  tokenVar,
  linkedValueError,
  stateStyleError,
  isStylePropRef,
  styleBindingProblem,
  containerStyleError,
  validateStyleValue,
  canonicalStyleValue,
  STRICT_COLOR_PROPS
} from '@shared/styles';
import { metricRefError } from '@shared/token-refs';
import { shellLanguage } from '@shared/shell-languages';
import { newId } from '@shared/ids';
import { DATA_ATTRIBUTE_KINDS, dataAttributesProblem } from '@shared/data-attributes';
import { ruleToken, withStartStyles } from '@shared/start-styles';
import { ELEMENT_STUBS, SLIDE_WIDTHS } from '@shared/element-stubs';
import { isWebMcpForm, WEBMCP_TYPED_NAME_MAX, webMcpToolName, WEBMCP_DESCRIPTION_MAX, toolOverrides } from '@shared/webmcp';
import { findEntry } from '@shared/collections';
import { projectAuthors } from '@shared/authors';
import { collectionIndexRoutes } from '@shared/archives';
import { variantOptions } from '@shared/variants';
import { isVariableStyleKey, partVariable, partVariables, variableValueProblem } from '@shared/part-variables';
import { videoAssetId } from '@shared/video';
import { audioAssetId } from '@shared/audio';
import { resolveFontStack } from '@catalogue/fonts';
import { findSiteTheme, findTheme } from '@catalogue/index';
import { styleTokenProblem } from '@catalogue/token-reads';
import { effectiveTokens } from './effective-tokens';
import { elementTextStyle } from '@shared/element-defaults';
import { isCarouselTrack } from '@engine/card-links';
import { iconTokenPlaces } from './image-uses';
import { backgroundAssetIds, backgroundPaints, isPictureAsset } from '@shared/background-image';
import { filterColors, isFilterValue } from '@shared/filters';
import { isTextShadowValue, textShadowColors } from '@shared/text-shadows';
import { canonicalGridAreas } from '@shared/grid-areas';
import { canonicalClipPath } from '@shared/clip-path';
import { canonicalEasing } from '@shared/easing';
import { insertsInline, tagKindProblem } from './semantic-tags';
import { loopNode, pruneChoiceSources, loopMembers, holdsRowLoop } from './collection-sources';
import { takesChoiceSources } from '@shared/form-choice-sources';
import { hoverPresetRules, HOVER_PRESET_LABELS, hoverPresetProblem, hoverPresetHeld } from '@shared/hover-presets';
import { framed, hoverPresetTarget, settleZoomFrame } from './hover-presets';
import {
  fail,
  getNode,
  settledRoot,
  entranceModifiers,
  subtreeIds,
  findParent,
  enclosingRepeatProp,
  shellRootOf,
  displayName,
  getTree,
  EngineError,
  type ParentInfo,
  childLists,
  anchorsInUse,
  anchorCapable,
  RESERVED_ANCHORS,
  entranceCapable
} from './tree';
import { definitionRole } from './insert-role';
import { itemStyleRecords, repeatedPartList, placementItems } from '@shared/item-styles';
import { fillBusinessDetails, watchSwapKeeps } from './business-details';
import { installComponent, makeInstance, clone, placedItemIndex } from './install';
import { isSvgIconAsset } from '@shared/asset-icons';
import { iconProblem, normalizeRichText, normalizePlacedProp, normalizeProp, normalizeImage, storedAlt, normalizeLink } from './values';
import { bindingSlots, boundSchema, acceptedTypes, bindingProblem, wordsCapable } from './schema';
import { declaredTokens, missingScrimColor } from './tokens';
import { slotDecl, slotFill, slotLandingProblem } from './slots';
import { settleFormKeys, formDefaults } from './form-keys';
import { namesFormFields } from '@shared/form-contract';
import { contentPack, findPattern, placeTree } from './theme-content';
import { codeImports } from './code-imports';
import { dropPartOverrides } from './definitions';
import { peek } from './draft';
import { swapTarget, planSwap } from './swap';
import type { Clipboard, OpResult } from './apply-types';
import { settleAnchorLinks } from './anchor-links';
import { editableTree, instanceTarget, isDocumentLink, own, pruneEmptyItemStyles, variantOption } from './apply-helpers';
import { copySubtree, markShellRoots, refuseItemStylesInto } from './apply-pages';
import { carrySamplePrices, writeSamplePrices } from './sample-prices';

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
 * Takes the text style off a newly inserted heading, paragraph or rich text when the site gives its tag a default text
 * style (shared/element-defaults.ts; rich text is paragraphs), so the default shows and a later change of it reaches
 * the text too, and marks it as following it (TextNode.followsDefault). False when it keeps its own: the site has no
 * default for its tag.
 */
function followsSiteTextStyle(state: ProjectState, node: GraphNode): boolean {
  if (node.kind !== 'text') return false;
  if (!elementTextStyle(state.tokens, effectiveTokens(state), node.rich ? 'p' : node.tag)) return false;
  const base = node.styles?.base;
  if (!base || !Object.hasOwn(base, 'textStyle')) return false;
  delete base.textStyle;
  if (!Object.keys(base).length) delete node.styles!.base;
  if (node.styles && !Object.keys(node.styles).length) delete node.styles;
  node.followsDefault = true;
  return true;
}

/**
 * A basic element as it is inserted: the node itself first, then any nodes inside it (a badge's icon and label, a
 * figure's image and caption), each with an ID of its own.
 */
export function primitiveNode(
  state: ProjectState,
  kind: NonNullable<Op<'node.insert'>['primitive']>,
  start: PrimitiveStart = {}
): GraphNode[] {
  // What it starts with is no change of the author's (#4172): kept beside its styles, which a reset goes back to.
  return primitiveRecipe(state, kind, start).map(withStartStyles);
}

function primitiveRecipe(state: ProjectState, kind: NonNullable<Op<'node.insert'>['primitive']>, start: PrimitiveStart): GraphNode[] {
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
  if (start.icon !== undefined && kind !== 'badge' && !(kind === 'divider' && start.shape === 'icon'))
    fail('Only a badge, or a divider of shape "icon", starts with an icon.');
  switch (kind) {
    case 'container':
      return [
        {
          id,
          kind: 'element',
          tag: 'div',
          children: [],
          styles: { base: { layout: 'stack', gap: space('space.md'), paddingBlock: space('space.lg') } }
        }
      ];
    case 'stack':
      return [{ id, kind: 'element', tag: 'div', children: [], styles: { base: { layout: 'stack', gap: space('space.md') } } }];
    case 'row':
      return [
        {
          id,
          kind: 'element',
          tag: 'div',
          children: [],
          styles: { base: { layout: 'row', gap: space('space.md'), wrap: true, align: 'center' } }
        }
      ];
    case 'grid':
      return [
        {
          id,
          kind: 'element',
          tag: 'div',
          children: [],
          styles: { base: { layout: 'grid', columns: 1, gap: space('space.lg') }, desktop: { columns: 3 } }
        }
      ];
    case 'heading':
      return [{ id, kind: 'text', tag: 'h2', text: text ?? ELEMENT_STUBS.heading, styles: { base: { textStyle: space('text.h2') } } }];
    case 'paragraph':
      return [{ id, kind: 'text', tag: 'p', text: text ?? ELEMENT_STUBS.paragraph, styles: { base: { textStyle: space('text.body') } } }];
    case 'richtext':
      return [
        {
          id,
          kind: 'text',
          tag: 'div',
          rich: true,
          text: normalizeRichText(text ?? ELEMENT_STUBS.paragraph, state, 'Rich text'),
          styles: { base: { textStyle: space('text.body') } }
        }
      ];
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
      const label: GraphNode = {
        id: newId('n'),
        kind: 'text',
        tag: 'span',
        text: text ?? ELEMENT_STUBS.badge,
        name: 'Label',
        styles: { base: declared({ textStyle: space('text.eyebrow') }) }
      };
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
      const image: GraphNode = {
        id: newId('n'),
        kind: 'image',
        image: { assetId: null, alt: '' },
        styles: { base: declared({ radius: space('radius.md') }) }
      };
      // An empty caption leaves it out; one can be added (or removed) later like any text.
      const caption: GraphNode[] =
        text === ''
          ? []
          : [
              {
                id: newId('n'),
                kind: 'text',
                tag: 'figcaption',
                name: 'Caption',
                text: text ?? ELEMENT_STUBS.caption,
                styles: { base: declared({ textStyle: space('text.small'), color: space('color.muted') }) }
              }
            ];
      const children = [image.id, ...caption.map((n) => n.id)];
      return [
        {
          id,
          kind: 'element',
          tag: 'figure',
          name: 'Figure',
          children,
          styles: { base: declared({ layout: 'stack', gap: space('space.xs') }) }
        },
        image,
        ...caption
      ];
    }
    case 'carousel': {
      // A bulleted list marked as a carousel, its slides each a Stack that takes any elements (#4233). Its Previous and
      // Next buttons show once its slides don't all fit, which their widths make so from the start.
      const slides: GraphNode[] = [1, 2, 3].map((i) => ({
        id: newId('n'),
        kind: 'element',
        tag: 'li',
        name: `Slide ${i}`,
        children: [],
        styles: { base: { layout: 'stack', gap: space('space.md'), ...SLIDE_WIDTHS.base }, tablet: { ...SLIDE_WIDTHS.tablet } }
      }));
      return [
        {
          id,
          kind: 'element',
          tag: 'ul',
          name: 'Carousel',
          carousel: true,
          children: slides.map((n) => n.id),
          styles: { base: { layout: 'row', wrap: false, gap: space('space.lg') } }
        },
        ...slides
      ];
    }
    case 'expandable': {
      // A disclosure: its summary is the title a visitor clicks, with a plus a theme may turn while it is open, and its
      // body a Stack that takes any elements, shown once it opens.
      const title: GraphNode = {
        id: newId('n'),
        kind: 'text',
        tag: 'span',
        name: 'Title',
        text: text?.trim() ? text : ELEMENT_STUBS.summary,
        styles: { base: declared({ fontWeight: '600' }) }
      };
      const icon: GraphNode = { id: newId('n'), kind: 'icon', icon: 'plus', styles: { base: { fontSize: '1.25em', flexShrink: 0 } } };
      const summary: GraphNode = {
        id: newId('n'),
        kind: 'element',
        tag: 'summary',
        name: 'Summary',
        children: [title.id, icon.id],
        styles: { base: { layout: 'row', align: 'center', justify: 'space-between', gap: space('space.md'), cursor: 'pointer' } }
      };
      const body: GraphNode = {
        id: newId('n'),
        kind: 'element',
        tag: 'div',
        name: 'Content',
        children: [],
        styles: { base: { layout: 'stack', gap: space('space.md'), paddingBlock: space('space.sm') } }
      };
      return [
        {
          id,
          kind: 'element',
          tag: 'details',
          name: 'Expandable section',
          children: [summary.id, body.id],
          styles: { base: { paddingBlock: space('space.sm') } }
        },
        summary,
        title,
        icon,
        body
      ];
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
export function slotLanding(
  state: ProjectState,
  owner: OwnerRef,
  tree: NodeTree,
  parentId: string | null | undefined,
  list: string[]
): (added: string[]) => void {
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

export function nodeInsert(state: ProjectState, op: Op<'node.insert'>): OpResult {
  if (op.packId !== undefined && (op.componentId === undefined || op.definitionId !== undefined || op.primitive !== undefined))
    fail('packId names the theme of a componentId: give it with componentId, and no definitionId or primitive.');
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
  if ((op.shape !== undefined || op.icon !== undefined) && (!op.primitive || op.primitive === 'slot' || op.primitive === 'repeat'))
    fail('Only a divider has a shape, and only a badge or a divider of shape "icon" starts with an icon.');
  if ((op.query !== undefined || op.archive || op.entryList !== undefined) && (op.primitive !== 'repeat' || op.bind !== undefined))
    fail(
      'A query (the archive page\'s entries, or an entry\'s list field) is what a collection loop repeats: insert a "repeat" with it, and no "bind".'
    );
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
    // A heading or paragraph whose tag the site gives a text style of its own (#5386) follows it, rather than starting
    // with the theme's text style, which would hide the site's.
    else if (
      (op.primitive === 'heading' || op.primitive === 'paragraph' || op.primitive === 'richtext') &&
      followsSiteTextStyle(state, text)
    )
      withStartStyles(text);
  } else {
    let def: ComponentDefinition;
    if (op.definitionId) def = state.components[op.definitionId] ?? fail(`Component definition "${op.definitionId}" is not installed.`);
    else if (op.packId !== undefined)
      def = state.components[installComponent(state, themeComponent(state, op.packId, op.componentId!), op.packId)];
    else if (op.componentId) {
      // Always the active theme's implementation (older theme definitions may be retained for existing uses).
      def = state.components[installComponent(state, op.componentId)];
    } else fail('node.insert needs componentId, definitionId or primitive.');
    if (def.category === 'shell') fail('Header and footer are shared across pages and cannot be inserted.');
    // Another theme's component goes in as that theme ships it: an element (a block) inside a section or a slot, never
    // among a page's or a layout's sections. The site theme named outright reads as its bare ID does.
    if (
      op.packId !== undefined &&
      op.packId !== state.site.themeId &&
      op.owner.kind !== 'component' &&
      list === tree.rootIds &&
      definitionRole(state, def.id) === 'element'
    )
      fail(`"${def.name}" is an element: place it inside a section or a slot, not among the sections.`);
    if (op.owner.kind === 'component' && (def.id === op.owner.id || dependsOn(state, def.id, op.owner.id)))
      fail('A component cannot contain itself.');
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
      if (Array.isArray(inst.props.fields) && 'fields' in op.props && namesFormFields(def))
        inst.props.fields = settleFormKeys([], inst.props.fields as ListItem[], new Set(), formDefaults(def));
    }
    // The prices the write made up as placeholders, by their places in the values as placed (#3961).
    if (op.samplePrices?.length) writeSamplePrices(inst, def, null, op.samplePrices);
    // A section placed once Site details has the business's details shows them where its design shows the samples;
    // the values the insert gives are the placement's own.
    if (op.owner.kind !== 'component') fillBusinessDetails(state, op.owner, inst, op.props);
    nodes = [inst];
  }
  if (op.startStyles !== undefined && (!op.primitive || op.primitive === 'slot' || op.primitive === 'repeat'))
    fail('Only a basic element starts with styles of its own.');
  // The editor names the node it inserts when the same batch goes on to fill it (an image and its picture).
  if (op.newNodeId) nodes[0].id = op.newNodeId;
  for (const n of nodes) tree.nodes[n.id] = n;
  const index = op.index === undefined ? list.length : Math.min(op.index, list.length);
  list.splice(index, 0, nodes[0].id);
  if (op.startStyles) {
    // A column layout's own styles, checked as the Inspector's are, are part of how it starts (#4172).
    for (const [key, props] of Object.entries(op.startStyles)) {
      const at = parseStyleScopeKey(key) ?? fail(`"${key}" is not a size or a size and state.`);
      for (const [property, value] of Object.entries(props))
        nodeSetStyle(state, {
          type: 'node.setStyle',
          owner: op.owner,
          nodeId: nodes[0].id,
          scope: at.scope,
          state: at.state,
          property,
          value
        });
    }
    // A text that starts with a text style of its own after all (a pasted heading, a card's) doesn't follow its tag's.
    const first = nodes[0];
    if (first.kind === 'text' && first.styles?.base && Object.hasOwn(first.styles.base, 'textStyle')) delete first.followsDefault;
    withStartStyles(nodes[0]);
  }
  landed([nodes[0].id]);
  if (op.owner.kind === 'component' && !settled) followRoot(state.components[op.owner.id]);
  return { nodeId: nodes[0].id };
}

/**
 * The component an installed theme names `componentId`, by that ID, for a placement that names the theme (#3796): two
 * themes may each ship their own design under one component ID. Refused when the theme isn't installed or lacks it.
 */
function themeComponent(state: ProjectState, packId: string, componentId: string): string {
  // The site's own theme names the release the project adopted (#5351), as installComponent places it from.
  const pack =
    (packId === state.site.themeId ? findSiteTheme(state) : findTheme(packId)) ?? fail(`The theme "${packId}" is not installed.`);
  if (!pack.components.some((c) => c.componentId === componentId)) fail(`${pack.name} has no component "${componentId}".`);
  return componentId;
}

/**
 * Insert one of a theme's patterns where Insert puts a section or element: its nodes placed as new content, the
 * components it uses installed from the theme that ships it, its sample pictures shown once they are in the library.
 */
export function patternInsert(state: ProjectState, op: Op<'pattern.insert'>): OpResult {
  if (op.owner.kind === 'shell') fail('Patterns go on a page. The shared header and footer are edited where they are.');
  const tree = editableTree(state, op.owner);
  const list = insertionList(tree, op.parentId, op.slot, state);
  if (op.owner.kind === 'component' && list === tree.rootIds) fail('Insert inside the component, not beside its root.');
  const pack = contentPack(state, op.packId);
  const pattern = findPattern(pack, op.patternId);
  const pageTitle = op.owner.kind === 'page' ? own(state.pages, op.owner.id)?.title : undefined;
  const placed = placeTree(state, pack, pattern.tree, { owner: op.owner, siteName: state.site.name, pageTitle }, `Pattern ${pattern.name}`);
  if (op.owner.kind === 'component')
    for (const n of Object.values(placed.nodes))
      if (n.kind === 'instance' && (n.definitionId === op.owner.id || dependsOn(state, n.definitionId, op.owner.id)))
        fail('A component cannot contain itself.');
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
export function instanceSwap(state: ProjectState, op: Op<'instance.swapComponent'>): OpResult {
  const { node, def, tree } = instanceTarget(state, op.owner, op.nodeId);
  if ((op.componentId === undefined) === (op.definitionId === undefined))
    fail('instance.swapComponent needs either componentId or definitionId.');
  const found =
    swapTarget(state, op) ??
    fail(
      op.definitionId !== undefined
        ? `Component definition "${op.definitionId}" is not installed.`
        : `The theme has no component "${op.componentId}".`
    );
  if (op.owner.kind === 'component' && (found.id === op.owner.id || dependsOn(state, found.id, op.owner.id)))
    fail('A component cannot contain itself.');
  // Planned against the definition as installed, with the components it places: a refusal leaves the batch's copy, never the project.
  const target = op.componentId !== undefined ? state.components[installComponent(state, op.componentId)] : found;
  const plan = planSwap(state, op.owner, tree, node, target);
  if (plan.problems.length) fail(plan.problems[0]);
  if (plan.dropped.length && !op.allowDrops) {
    const lost = plan.dropped.map((d) => (d.reason ? `${d.label} (${d.reason})` : d.label));
    fail(
      `Changing “${node.name ?? def.name}” to “${target.name}” would drop ${lost.join('; ')}: the new design has no place for ${lost.length === 1 ? 'it' : 'them'}. Pick another design, or remove that content first if it should go.`
    );
  }
  // A form's fields keep the keys their answers were sent under, and fields new to the form get keys of their own.
  if (namesFormFields(target) && Array.isArray(plan.props.fields))
    plan.props.fields = settleFormKeys(
      namesFormFields(def) ? oldFormFields(def, node) : [],
      plan.props.fields as ListItem[],
      new Set(),
      formDefaults(target)
    );
  const carryKeeps = watchSwapKeeps(state, op.owner, node);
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
  // What was left behind when a detail was cleared, and the author's own beside it, stay so wherever the new design
  // shows them (#6841).
  delete node.keepsText;
  carryKeeps(plan.sources);
  // Prices made up as placeholders follow their text to where the new design shows it (#3961).
  carrySamplePrices(node, state.components[node.definitionId]);
  return {
    nodeId: node.id,
    from: node.name ?? def.name,
    definitionId: target.id,
    kept: plan.kept.map((k) => k.to),
    dropped: plan.dropped.map((d) => d.label),
    restyled: plan.restyled
  };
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
    if (Object.values(def.tree!.nodes).some((n) => n.kind === 'slot' && n.slot === bind))
      fail(`The "${bind}" slot is already placed in this design.`);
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
  if (def?.kind === 'code')
    for (const other of Object.values(state.components))
      if (codeImports(state, def, other.id) && (other.id === targetId || dependsOn(state, other.id, targetId, seen))) return true;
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
export const ROOT_IS_COMPONENT = (what: string) =>
  `This is the component itself, so it cannot be ${what}. Change what is inside it instead.`;

/*
 * A definition without its one root (see `settledRoot`) can have its top level put right, and only that: an element
 * that holds others inserted there, the top level reordered, and the old roots (the first included) moved into it or
 * removed.
 */

/** The elements that can hold a design's old top-level elements while it is put right. */
const HOLDERS: ReadonlySet<string> = new Set(['container', 'stack', 'row', 'grid']);
const UNSETTLED =
  'This design has no single top-level element yet. Insert a container at the top level to hold the others, then move them into it.';

/** The definition's `root` part is its first top-level element, whichever that is while its top level is put right. */
export function followRoot(def: ComponentDefinition) {
  const first = def.tree?.rootIds[0];
  if (first && def.parts.root && def.parts.root.nodeId !== first) def.parts.root = { ...def.parts.root, nodeId: first };
}

/** In definition editing, parts and variant rules for removed elements go with them (the root part stays: it follows the root). */
export function dropRemovedFromDesign(state: ProjectState, def: ComponentDefinition, removed: ReadonlySet<string>) {
  for (const [pid, part] of Object.entries(def.parts))
    if (pid !== 'root' && removed.has(part.nodeId)) {
      delete def.parts[pid];
      dropPartOverrides(state, def.id, pid);
    }
  for (const { option: v } of variantOptions(def))
    for (const nid of Object.keys(v.styles ?? {})) if (removed.has(nid)) delete v.styles![nid];
}

export function nodeMove(state: ProjectState, op: Op<'node.move'>): OpResult {
  const tree = editableTree(state, op.owner);
  getNode(tree, op.nodeId);
  if (op.parentId && subtreeIds(tree, op.nodeId).includes(op.parentId)) fail('Cannot move a node inside itself.');
  const info = findParent(tree, op.nodeId) ?? fail('Node is not attached.');
  const def = op.owner.kind === 'component' ? state.components[op.owner.id] : undefined;
  const settled = settledRoot(tree);
  if (def && settled && tree.rootIds[0] === op.nodeId) fail(ROOT_IS_COMPONENT('moved'));
  const target = insertionList(tree, op.parentId, op.slot, state);
  // Until the design has its one root, its top level can be reordered, but nothing more can join it.
  if (def && target === tree.rootIds && (settled || info.list !== tree.rootIds))
    fail(settled ? 'Move it inside the component, not beside its root.' : UNSETTLED);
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
  if (at.some((p) => p.list !== list))
    fail(`Only elements side by side in one place can be ${verb} together. Pick elements that share a parent.`);
  const indexes = at.map((p) => p.index).sort((a, b) => a - b);
  if (indexes[indexes.length - 1] - indexes[0] + 1 !== indexes.length)
    fail(`Only elements next to each other can be ${verb} together. Pick a run of them with nothing between.`);
  if (owner.kind !== 'component' && list === tree.rootIds)
    fail(
      `Sections at the top of a ${owner.kind === 'template' ? 'layout' : owner.kind === 'shell' ? 'header or footer' : 'page'} can’t be ${verb}. Pick elements inside a section.`
    );
  return { parentId, list, start: indexes[0], ids: indexes.map((i) => list[i]) };
}

/**
 * Wrap siblings in a new Stack, Row or Grid where they are, in one step: the container takes their place, so a slot
 * that holds them holds it (what the slot showed is measured first, so replacing two with one never counts three), and
 * what they show of a repeat's items stays in that repeat. A component's own root stays its root.
 */
export function nodeWrap(state: ProjectState, op: Op<'node.wrap'>): OpResult {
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
    if (choosesState(n))
      fail(
        `${name} is one of the buttons that choose what the component shows (its tabs), which are known by the list holding them, so it can’t be wrapped.`
      );
    // Items enter in turn as the list's own children: one inside a container would enter on its own.
    if (parent?.kind === 'repeat' && parent.appearStagger)
      fail(`${name} is an item of a list whose items enter in turn, which a container around it would stop, so it can’t be wrapped.`);
    // A list, or what hides with it, is where the editor shows where its images go while it is empty: a container
    // between it and a group that hides too would hide that.
    const list =
      n.kind === 'repeat' || (n.kind === 'element' && n.collapseEmpty && n.children.some((c) => tree.nodes[c]?.kind === 'repeat'));
    if (hides && list)
      fail(`${name} is a list, or hides while its list is empty, inside a group that hides when empty too, so it can’t be wrapped there.`);
  }
  const landed = slotLanding(state, op.owner, tree, run.parentId, run.list);
  const wrapper = primitiveNode(state, op.primitive)[0] as ElementNode;
  wrapper.children = run.ids;
  // Inside a group that hides when everything in it is hidden, the new container hides with what it holds, so the group
  // still hides (and a list's placeholder for its images moves to it).
  // A collection's layout hides its containers the same way (by the entry's own values).
  if ((op.owner.kind !== 'template' || !loopMembers(tree).has(parent?.id ?? '')) && parent?.kind === 'element' && parent.collapseEmpty)
    wrapper.collapseEmpty = true;
  tree.nodes[wrapper.id] = wrapper;
  run.list.splice(run.start, run.ids.length, wrapper.id);
  landed([wrapper.id]);
  // An older design's top level, wrapped whole, has its one root.
  if (def && !settled) followRoot(def);
  return { nodeId: wrapper.id };
}

/** A button that picks one option of a choice the component shows (a tab), known by the list that holds exactly those buttons. */
const choosesState = (n: GraphNode | undefined) =>
  n?.kind === 'link' && n.stateAction?.op === 'set' && typeof n.stateAction.value === 'string';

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
  if (n.tag !== 'div')
    return `${name} is a ${n.tag} element, which gives what it holds its meaning, so it can’t be ungrouped. Change its tag to div first.`;
  if (n.link !== undefined || n.action !== undefined)
    return `${name} is a link or opens something when clicked, so it can’t be ungrouped. Remove its link first.`;
  if (n.when !== undefined || n.unless !== undefined)
    return `${name} shows only under a condition, which what it holds would lose, so it can’t be ungrouped. Remove the condition first.`;
  if (n.anchor) return `Links can jump to ${name} by its anchor “${n.anchor}”, so it can’t be ungrouped. Remove the anchor first.`;
  if (n.ariaLabel !== undefined) return `${name} has an accessible name, so it can’t be ungrouped. Remove it first.`;
  if (n.dataAttributes && Object.keys(n.dataAttributes).length)
    return `Scripts can find ${name} by its data attributes, so it can’t be ungrouped. Remove them first.`;
  // What it holds would follow an outer group, or none, instead of this one.
  if (n.interactionGroup)
    return `${name} is an interaction group, whose hover and focus the elements inside it respond to, so it can’t be ungrouped. Turn the group off first.`;
  if (isAppearPreset(n.appear))
    return `${name} has an entrance effect, which what it holds would lose, so it can’t be ungrouped. Remove the effect first.`;
  const held = n.children.map((c) => (Object.hasOwn(tree.nodes, c) ? tree.nodes[c] : undefined));
  // Hiding while the list inside it is empty is what shows the author where a list's images go meanwhile.
  if (n.collapseEmpty && held.some((c) => c?.kind === 'repeat'))
    return `${name} hides while the list inside it is empty, so it can’t be ungrouped. Turn off its hiding when empty first.`;
  // A list's category pills go just above the element holding it alone.
  if (held.some((c) => c?.kind === 'repeat' && !!c.filter))
    return `${name} holds a list with category filter pills, which go just above it, so it can’t be ungrouped.`;
  if (held.some(choosesState))
    return `${name} holds the buttons that choose what the component shows (its tabs), which are known by this list, so it can’t be ungrouped.`;
  // A detached design's option classes (its tone) are what the theme's colours inside it read, as variant styles are.
  const axes = Object.keys(n.detachedFrom?.options ?? {});
  if (axes.length)
    return `${name} keeps the “${axes[0]}” look of the component it was detached from, which what it holds takes its colors from, so it can’t be ungrouped.`;
  if (def) {
    const part = Object.values(def.parts).find((p) => p.nodeId === n.id);
    if (part)
      return `${name} is the “${part.label}” part of this component, which placements can style, so it can’t be ungrouped. Remove the part first.`;
    const variant = variantOptions(def).find(({ option }) => option.styles && Object.hasOwn(option.styles, n.id));
    if (variant)
      return `The “${variant.option.label}” variant styles ${name}, so it can’t be ungrouped. Remove those variant styles first.`;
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
export function nodeUnwrap(state: ProjectState, op: Op<'node.unwrap'>): OpResult {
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
function keptContent(
  state: ProjectState,
  owner: OwnerRef,
  def: ComponentDefinition | undefined,
  tree: NodeTree,
  n: GraphNode,
  at: ParentInfo
): string[] {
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
        fail(
          `${name} holds content in “${slot}”, a slot its component no longer has, so it can’t be kept. Move that content out, or delete ${name} with what it holds.`
        );
      if (declared.includes(slot) && ids !== undefined && !Array.isArray(ids))
        fail(`The “${slot}” slot of ${name} is damaged, so what it holds can’t be kept. Delete ${name} with what it holds instead.`);
    }
    held = declared.flatMap((slot) => slotChildren(n, slot));
  } else if (n.kind === 'repeat')
    fail(
      `${name} shows what it holds once per list item, so what it holds can’t be kept without it. Delete it with what it holds instead.`
    );
  else fail(`${name} holds nothing to keep. Delete it instead.`);
  // Listed twice, under itself, or missing: kept, it would be shown twice or point at nothing.
  if (new Set(held).size !== held.length || held.includes(n.id) || held.some((c) => !Object.hasOwn(tree.nodes, c)))
    fail(`What ${name} holds is damaged (listed twice, or missing), so it can’t be kept. Delete ${name} with what it holds instead.`);
  const nodes = held.map((c) => tree.nodes[c]);
  // Both are known by the element that holds them: put among others, the tabs would lose their list (or a stray one
  // join another's) and the category pills their place above the list.
  if (nodes.some(choosesState))
    fail(
      `${name} holds buttons that choose what the component shows (its tabs), which are known by the element holding them, so they can’t be kept without it.`
    );
  if (nodes.some((c) => c?.kind === 'repeat' && !!c.filter))
    fail(
      `${name} holds a list with category filter pills, which go just above the element holding the list, so the list can’t be kept without it.`
    );
  return held;
}

/**
 * Delete a container, or a placement of a component with slots, and keep what it holds (#656): its children take its
 * place, in order, with their IDs, anchors, styles and everything inside them, while the node goes with its own
 * styles, properties, anchor and link, as a deletion does. A slot that held it must take what it held (measured as for
 * an ungroup). A page's top level holds sections: a section lands there as it is, and each run of anything else goes
 * into a new Section. One edit, so one Undo puts the node back with its slots as they were.
 */
export function nodeRemoveKeepContent(state: ProjectState, op: Op<'node.removeKeepContent'>): OpResult {
  const tree = editableTree(state, op.owner);
  const def = op.owner.kind === 'component' ? state.components[op.owner.id] : undefined;
  const n = getNode(tree, op.nodeId);
  const at = findParent(tree, op.nodeId) ?? fail(`Node "${op.nodeId}" is not attached.`);
  const held = keptContent(state, op.owner, def, tree, n, at);
  const name = `“${displayName(state, n, def)}”`;
  const refused = (e: unknown): never => {
    if (e instanceof EngineError)
      e.message = `${e.message} Delete ${name} with what it holds instead, or move that content out of it first.`;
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
        const sectionId = nodeInsert(state, { type: 'node.insert', owner: op.owner, parentId: null, index, componentId: 'layout.section' })
          .nodeId as string;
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
      if (
        !schema ||
        (ok && !ok.includes(schema.type)) ||
        bindingProblem(state, { node: n, field: slot.field, prop: slot.prop, comparison }, schema)
      )
        fail(`${what}, which "${list}" items do not have${schema ? ' in a fitting type' : ''}.`);
    }
  }
}

export function nodeDuplicate(state: ProjectState, op: Op<'node.duplicate'>): OpResult {
  const tree = editableTree(state, op.owner);
  const info = findParent(tree, op.nodeId) ?? fail('Node is not attached.');
  if (op.owner.kind === 'component' && info.list === tree.rootIds) fail(ROOT_IS_COMPONENT('duplicated'));
  // The copy goes right after the original, or (the editor duplicating several siblings) where `index` says in the
  // same list, so the copies stay together after the last of them.
  const at = op.index ?? info.index + 1;
  if (at > info.list.length) fail(`index ${at} is past the end of the list, which has ${info.list.length} items.`);
  if (op.newNodeId && Object.hasOwn(tree.nodes, op.newNodeId)) fail(`Node "${op.newNodeId}" already exists.`);
  const landed = slotLanding(state, op.owner, tree, info.parentId, info.list);
  const nid = copySubtree(tree, tree, op.nodeId, state, undefined, false, undefined, op.newNodeId);
  info.list.splice(at, 0, nid);
  landed([nid]);
  return { nodeId: nid };
}

/**
 * Copy page content to a position in any editable document (another page, usually). The copy gets new node
 * and list item IDs; an anchor stays only while nothing in the destination already uses it.
 */
export function nodeCopy(state: ProjectState, op: Op<'node.copy'>): OpResult {
  // Only page content is self-contained: a definition's nodes carry bindings to its own properties.
  if (op.owner.kind !== 'page') fail('Only content on a page can be copied. Copy the section that holds it instead.');
  const from = getTree(state, op.owner);
  getNode(from, op.nodeId);
  if (!findParent(from, op.nodeId)) fail('Node is not attached.');
  return placeCopy(state, from, op.nodeId, op);
}

/** What copied content relies on a component for: its property schema and slots. Its look can change freely. */
function contentContract(def: ComponentDefinition): string {
  return JSON.stringify({
    properties: Object.keys(def.properties)
      .sort()
      .map((k) => [k, def.properties[k]]),
    slots: Object.keys(def.slots ?? {}).sort()
  });
}

function styleTokens(n: GraphNode): string[] {
  const out: string[] = [];
  const all = [n.styles, ...(n.kind === 'instance' ? Object.values(n.overrides ?? {}) : []), ...itemStyleRecords(n)];
  for (const rs of all)
    for (const scope of Object.values(rs ?? {}))
      for (const v of Object.values(scope ?? {}))
        if (v && typeof v === 'object' && typeof (v as { token?: unknown }).token === 'string') out.push((v as { token: string }).token);
  return out;
}

/**
 * The site colour a shadow, an outline, a decoration or a background layer names by its variable that this site
 * doesn't have, if any.
 */
function missingRuleColor(state: ProjectState, prop: string, v: unknown): string | undefined {
  const written = isFilterValue(v)
    ? filterColors(v)
    : isTextShadowValue(v)
      ? textShadowColors(v)
      : prop === 'backgroundImage'
        ? backgroundPaints(v)
        : STRICT_COLOR_PROPS.has(prop) && typeof v === 'string'
          ? [v]
          : [];
  return written.map((c) => missingScrimColor(state, c)).find(Boolean);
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
    for (const cl of childLists(n))
      if (cl.ids.some((c) => !own(page.nodes, c))) fail('Part of this content is missing from the page, so it cannot be copied.');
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
    if (videoAssetId(o) !== undefined && own(state.assets.assets, o.assetId as string)?.kind === 'video')
      (clip.videos ??= {})[o.assetId as string] = state.assets.assets[o.assetId as string].name;
    else if (audioAssetId(o) !== undefined && own(state.assets.assets, o.assetId as string)?.kind === 'audio')
      (clip.recordings ??= {})[o.assetId as string] = state.assets.assets[o.assetId as string].name;
    else if (typeof o.assetId === 'string') clip.assets[o.assetId] = own(state.assets.assets, o.assetId)?.name ?? o.assetId;
    if (isDocumentLink(o)) (clip.documents ??= {})[o.target] = own(state.assets.assets, o.target)?.name ?? o.target;
    if (o.type === 'collection' && typeof o.target === 'string')
      (clip.collections ??= {})[o.target] = own(state.collections ?? {}, o.target)?.settings.name ?? o.target;
    if (o.type === 'entry' && typeof o.target === 'string')
      (clip.entries ??= {})[o.target] = findEntry(state, o.target)?.entry.title ?? o.target;
    Object.values(o).forEach(walk);
  };
  walk(clip.tree.nodes);
  for (const n of Object.values(clip.tree.nodes))
    iconTokenPlaces(n, (id) => ((clip.icons ??= {})[id] = own(state.assets.assets, id)?.name ?? id), state);
  return clip;
}

/**
 * Paste what was copied, as it was when copied: the original may since have been edited or removed. What it
 * refers to must still be in the project, and the components it places must still take the same content.
 */
export function nodePaste(state: ProjectState, op: Op<'node.paste'>, clip: Clipboard | undefined): OpResult {
  if (!clip) fail('Nothing copied is available to paste. Copy it again.');
  // The editor pastes onto a page, or inside a component it is editing everywhere (placeCopy checks that: inside its root,
  // never the component itself). The shared header and footer are not pasted into.
  if (op.toOwner.kind === 'shell') fail('Paste onto a page, or inside a component. The shared header and footer take no pasted content.');
  const gone = (what: string) => fail(`Nothing was pasted: the copy ${what}, which has been removed since it was copied.`);
  for (const [id, c] of Object.entries(clip.components)) {
    const def = own(state.components, id);
    if (!def) gone(`uses the "${c.name}" component`);
    if (contentContract(def!) !== c.contract)
      fail(`Nothing was pasted: the content "${c.name}" takes has changed since it was copied. Copy it again.`);
  }
  for (const [id, title] of Object.entries(clip.pages)) if (!own(state.pages, id)) gone(`links to the "${title}" page`);
  for (const [id, name] of Object.entries(clip.assets)) if (!own(state.assets.assets, id)) gone(`shows the image "${name}"`);
  for (const [id, name] of Object.entries(clip.recordings ?? {}))
    if (own(state.assets.assets, id)?.kind !== 'audio') gone(`plays the recording "${name}"`);
  for (const [id, name] of Object.entries(clip.documents ?? {}))
    if (!isLinkedFileKind(own(state.assets.assets, id)?.kind)) gone(`links to the document "${name}"`);
  for (const [id, name] of Object.entries(clip.videos ?? {}))
    if (own(state.assets.assets, id)?.kind !== 'video') gone(`plays the video "${name}"`);
  // An SVG shown as an icon must still be one: a new file that is no SVG would leave the icon blank.
  for (const [id, name] of Object.entries(clip.icons ?? {}))
    if (!isSvgIconAsset(own(state.assets.assets, id))) gone(`shows the SVG "${name}" as an icon`);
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
    if (
      l.type === 'collection' &&
      typeof l.target === 'string' &&
      l.term &&
      typeof l.term === 'object' &&
      typeof l.term.taxonomy === 'string' &&
      typeof l.term.id === 'string'
    ) {
      const t = own(state.collections ?? {}, l.target)?.settings.taxonomies;
      if (!t || !own(t, l.term.taxonomy) || !Object.hasOwn(t[l.term.taxonomy].terms ?? {}, l.term.id)) delete l.term;
    }
    // And to an author's archive (#4339), while the site's directory has the author.
    if (l.type === 'collection' && typeof l.authorId === 'string' && !Object.hasOwn(projectAuthors(state), l.authorId)) delete l.authorId;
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
    for (const rs of [n.styles, ...(n.kind === 'instance' ? Object.values(n.overrides ?? {}) : []), ...itemStyleRecords(n)])
      for (const [prop, v] of Object.values(rs ?? {}).flatMap((sc) => Object.entries(sc ?? {}))) {
        const color = missingRuleColor(state, prop, v);
        if (color) gone(`uses the site color "${color}"`);
      }
    // A rule it started with that names a site style this project lacks could not come back: it goes, so that rule
    // counts as a change here (#4172).
    if (n.kind !== 'instance' && n.startStyles) {
      for (const [key, sc] of Object.entries(n.startStyles)) {
        for (const [prop, v] of Object.entries(sc ?? {})) {
          const token = ruleToken(prop, v);
          if ((token !== undefined && !tokens.has(token)) || missingRuleColor(state, prop, v)) delete sc![prop];
        }
        if (!Object.keys(sc ?? {}).length) delete n.startStyles[key as StyleScopeKey];
      }
      if (!Object.keys(n.startStyles).length) delete n.startStyles;
    }
  }
  // Several copied together go in their order, from the place asked for (or each at the end).
  const nodeIds = tree.rootIds.map(
    (root, i) =>
      placeCopy(state, tree, root, {
        ...op,
        index: op.index === undefined ? undefined : op.index + i,
        dropAnchors: op.toOwner.kind === 'component'
      }).nodeId as string
  );
  return { nodeId: nodeIds[0], nodeIds };
}

/** Place a copy of `from`'s subtree at `op`'s destination, with new IDs; shared by copy and paste. */
function placeCopy(
  state: ProjectState,
  from: NodeTree,
  nodeId: string,
  op: { toOwner: OwnerRef; parentId?: string | null; slot?: string; index?: number; dropAnchors?: boolean }
): OpResult {
  const to = editableTree(state, op.toOwner);
  for (const id of subtreeIds(from, nodeId)) {
    const n = from.nodes[id];
    if (n.kind !== 'instance') continue;
    const def = state.components[n.definitionId] ?? fail(`Component definition "${n.definitionId}" is missing.`);
    if (def.category === 'shell') fail('The shared header and footer cannot be copied.');
    if (op.toOwner.kind === 'component' && (def.id === op.toOwner.id || dependsOn(state, def.id, op.toOwner.id)))
      fail('A component cannot contain itself.');
  }
  // A definition keeps its one designated root; a slot belongs to an instance parent.
  if (op.toOwner.kind === 'component' && !op.parentId) fail('Paste inside the component, not beside its root.');
  if (op.toOwner.kind === 'component')
    refuseItemStylesInto(state, from, subtreeIds(from, nodeId), 'inside a component every placement shares its items.');
  const linked = presetLinksRefused(state.tokens, op.toOwner.kind, from, subtreeIds(from, nodeId));
  if (linked) fail(linked);
  if (op.slot && !op.parentId) fail('A slot needs the instance that has it as parentId.');
  const list = insertionList(to, op.parentId, op.slot, state);
  const landed = slotLanding(state, op.toOwner, to, op.parentId, list);
  const taken = anchorsInUse(state, op.toOwner);
  const nid = copySubtree(from, to, nodeId, state);
  // A style preset removed since the content was copied links nothing.
  dropMissingPresetLinks(state.tokens, to, subtreeIds(to, nid));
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

/** Each background layer's picture is a library image, never a font, a document or an asset the library no longer has. */
function checkBackgroundAsset(state: ProjectState, value: BackgroundImageValue) {
  for (const assetId of backgroundAssetIds(value)) {
    const a = own(state.assets.assets, assetId);
    if (!a) fail(`Background layers: asset "${assetId}" does not exist.`);
    if (!isPictureAsset(a)) fail(`Background layers: "${a!.name}" is not an image.`);
  }
  // A color or gradient may follow a site colour by its variable, but only one the site has: one naming anything else
  // would paint nothing (see the generator's paintPropertiesCss).
  for (const paint of backgroundPaints(value)) {
    const missing = missingScrimColor(state, paint);
    if (missing)
      fail(
        `Background layers: a layer names ${missing}, which is not one of the site's colors. Use a site color's variable, such as var(${tokenVar('color.background')}), or a color written out.`
      );
  }
}

/** A drop shadow may follow a site colour by its variable, but only one the site has. */
function checkFilterColors(state: ProjectState, value: FilterValue) {
  const missing = filterColors(value)
    .map((color) => missingScrimColor(state, color))
    .find(Boolean);
  if (missing)
    fail(
      `Drop shadow names ${missing}, which is not one of the site's colors. Use a site color's variable, such as var(${tokenVar('color.text')}), or a color written out.`
    );
}

const STRUCTURAL_STYLE =
  'Lists and slots render no element of their own, so a style on one would show nowhere. Style the container around it to lay out its items, or an element inside it to style each one.';

/** Style rules a definition's variant sets on one of its nodes. */
function variantStyles(
  state: ProjectState,
  owner: OwnerRef,
  nodeId: string,
  variant: string,
  partId?: string,
  axis?: string,
  clearing = false
) {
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
function itemStyleTarget(
  state: ProjectState,
  owner: OwnerRef,
  node: GraphNode,
  partId: string | undefined,
  itemId: string
): { node: InstanceNode; partId: string; list: string; itemId: string } {
  if (node.kind !== 'instance') fail('"itemId" styles one item of a repeated part of a component; this node is not a component.');
  if (owner.kind === 'component') fail('Only a placement on a page or in the shared header or footer can style one item on its own.');
  const def = own(state.components, node.definitionId) ?? fail(`Component definition "${node.definitionId}" is missing.`);
  if (partId === undefined) fail('"itemId" needs a "partId": name the repeated part to style, such as the card.');
  if (!own(def.parts, partId)) fail(`"${def.name}" has no part "${partId}". Parts: ${Object.keys(def.parts).join(', ')}.`);
  const list = repeatedPartList(def, partId);
  if (!list)
    fail(
      `"${def.parts[partId].label}" in "${def.name}" is not shown once per list item, so it has no single item to style. Leave out itemId to style it everywhere.`
    );
  // A code placement's list connected to a collection shows its entries, which take no item classes of their own.
  if (def.kind === 'code' && Object.hasOwn(node.listSources ?? {}, list))
    fail(
      `${def.properties[list].label} shows a collection's entries here, so its items are styled together. Leave out itemId, or disconnect the list first.`
    );
  const items = placementItems(def, node, list);
  // An item copied from the definition's defaults is found by the default's ID too (see placedItemIndex).
  const at = placedItemIndex(items, owner, node.id, itemId);
  if (at < 0) fail(`${def.properties[list].label} has no item "${itemId}". Items: ${items.map((i) => i.id).join(', ') || 'none'}.`);
  return { node, partId, list, itemId: items[at].id };
}

/**
 * Item styles belong to their item: once it leaves the placement's own list (removed, or the whole list replaced
 * without it), its styles go too, so later operations in the same batch (a token removal) no longer see them. This
 * holds whether or not the part still repeats over that list. A placement still showing the definition's default
 * items has no list of its own to leave: a theme change can give those defaults other IDs, so their styles are kept.
 */
export function dropDepartedItemStyles(state: ProjectState) {
  // Looked at without copying them (see ./draft): only a tree with item styles to drop is changed, so copied.
  const site = peek(state as unknown as Record<string, ProjectState['site']>, 'site');
  if (itemStylesToDrop(site.shell.header) || itemStylesToDrop(site.shell.footer))
    for (const tree of [state.site.shell.header, state.site.shell.footer]) dropItemStyles(tree);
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
      for (const rs of Object.values(entry.items))
        if (!isObject(rs) || !Object.keys(rs).length || Object.values(rs).some((v) => !isObject(v) || !Object.keys(v).length)) return true;
    }
  }
  return false;
}

function dropItemStyles(tree: NodeTree) {
  for (const n of Object.values(tree.nodes)) {
    if (n.kind !== 'instance' || !n.itemOverrides) continue;
    for (const entry of Object.values(n.itemOverrides)) {
      if (!entry || typeof entry !== 'object' || !entry.items || typeof entry.items !== 'object' || typeof entry.list !== 'string')
        continue;
      const stored = Object.hasOwn(n.props, entry.list) ? n.props[entry.list] : undefined;
      if (!Array.isArray(stored)) continue;
      const present = new Set(stored.map((i) => (i && typeof i === 'object' ? (i as ListItem).id : undefined)));
      for (const itemId of Object.keys(entry.items)) if (!present.has(itemId)) delete entry.items[itemId];
    }
    pruneEmptyItemStyles(n);
  }
}

/**
 * A style value checked and stored as node.setStyle stores it, for any size or state: the property is known, the value
 * well formed, the site styles, colors, fonts and pictures it names are the site's, and it is written the one way the
 * Inspector reads it. Shared with style presets (#5388), so a preset never holds what an element could not. Fails with
 * what is wrong.
 */
export function checkedStyleValue(state: ProjectState, property: string, value: StyleValue): StyleValue {
  if (!own(STYLE_PROP_MAP, property)) fail(`Unknown style property "${property}". Valid: ${Object.keys(STYLE_PROP_MAP).join(', ')}.`);
  // A hex colour typed without its # is saved with one.
  if (STYLE_PROP_MAP[property].kind === 'color' && typeof value === 'string') value = normalizeColorText(value);
  // An easing curve is stored rounded, its times brought inside 0 to 1 as CSS requires, before it is checked.
  if (property === 'transitionEasing' && typeof value === 'string') value = canonicalEasing(value) ?? value;
  const err = validateStyleValue(property, value);
  if (err) fail(err);
  checkTokenRef(state, value);
  const linked = linkedValueError(effectiveTokens(state), property, value);
  if (linked) fail(linked);
  // A text style's metric named on its own (Size as `var(--so-text-h1-size)`) names one the site has (#4530).
  const metric = STYLE_PROP_MAP[property].tokenMetric ? metricRefError(property, value, effectiveTokens(state)) : null;
  if (metric) fail(metric);
  if (STYLE_PROP_MAP[property].kind === 'media') checkBackgroundAsset(state, value as BackgroundImageValue);
  if (isFilterValue(value)) checkFilterColors(state, value);
  if (isTextShadowValue(value)) {
    const missing = missingRuleColor(state, property, value);
    if (missing) fail(`A text shadow names ${missing}, which is not one of the site's colors.`);
  }
  if (STRICT_COLOR_PROPS.has(property) && typeof value === 'string') {
    const missing = missingScrimColor(state, value);
    if (missing) fail(`${STYLE_PROP_MAP[property].label} names ${missing}, which is not one of the site's colors.`);
  }
  // Transforms, gradients and shadows can read variables too. Checking the containing
  // JSON as CSS would mask its strings and hide those reads.
  const strings = (v: unknown): string[] =>
    typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : [];
  for (const literal of strings(value)) {
    if (!/--so-/i.test(literal)) continue;
    const css = (findSiteTheme(state)?.baseCss ?? '') + '\n' + (state.site.globalCss ?? '');
    const issue = styleTokenProblem(literal, effectiveTokens(state), css);
    if (issue) fail(`${STYLE_PROP_MAP[property].label}: ${issue.message}`);
  }
  // A link is stored token first, its strength only when below full, so equal links compare equal.
  if (typeof value === 'object') value = canonicalStyleValue(value);
  // Column sizes are kept on one line with single spaces, as the inspector's field shows them.
  if (STYLE_PROP_MAP[property].kind === 'tracks' && typeof value === 'string') value = value.trim().replace(/\s+/g, ' ');
  // Named areas are stored as the stylesheet writes them: one space between cells, one between rows.
  if (property === 'gridTemplateAreas' && typeof value === 'string') value = canonicalGridAreas(value) ?? value;
  if (property === 'gridArea' && typeof value === 'string') value = value.trim();
  // A clip shape is stored as its canonical CSS, every distance and center written out, as the shape editor reads it.
  if (property === 'clipPath' && typeof value === 'string') value = canonicalClipPath(value) ?? value;
  // A literal family on an element follows the same rule as a font token; keywords and var() name no family.
  if (
    property === 'fontFamily' &&
    typeof value === 'string' &&
    !/^(inherit|initial|unset|revert|revert-layer|var\(.*)$/i.test(value.trim())
  ) {
    const font = resolveFontStack(state, value);
    if ('error' in font) fail(font.error);
    value = font.stack;
  }
  return value;
}

/**
 * The variable a `node.setStyle` names (`var:<id>`, `var:copyShare`): one the placed code component's part
 * declares, or `undefined` for one it does not that is being cleared, which is always allowed so a value a theme update
 * left behind can be taken away. Fails for anything else.
 */
function declaredVariable(state: ProjectState, node: GraphNode, op: Op<'node.setStyle'>): PartVariable | undefined {
  const name = op.property;
  if (node.kind !== 'instance')
    fail(`${name} is a variable a code component's part declares: set it on a placed component's part, not on an element.`);
  if (op.variant !== undefined) fail(`${name} is set on a placement's part, never in one of a design's options.`);
  const def = own(state.components, (node as InstanceNode).definitionId);
  const partId = op.partId ?? 'root';
  const v = partVariable(def, partId, name);
  if (v || op.value === null) return v;
  if (!name.startsWith('var:'))
    fail(`${name} is a variable's CSS name; set the variable by its ID, as "var:<id>" (the part's variables list them).`);
  const offered = Object.keys(def?.parts ?? {}).flatMap((id) => partVariables(def, id).map(([n]) => `${n} on ${id}`));
  return fail(
    `"${def?.name ?? 'This component'}" declares no variable ${name} on ${partId === 'root' ? 'its root' : `its part "${partId}"`}. ${offered.length ? `It declares ${offered.join(', ')}.` : 'It declares none.'}`
  );
}

export function nodeSetStyle(state: ProjectState, op: Op<'node.setStyle'>): OpResult {
  if (op.axis !== undefined && op.variant === undefined) fail('"axis" needs a "variant": name the option to style.');
  if (op.itemId !== undefined && op.variant !== undefined)
    fail('"itemId" styles one item of a placement; variant rules belong to the component definition and apply to every item.');
  const tree = editableTree(state, op.owner);
  const node = getNode(tree, op.nodeId);
  // A list or a slot renders what it holds and no element of its own, so a style on it would show nowhere (#3091).
  // Clearing one is always allowed, so a hand-edited document can be cleaned up.
  if (op.value !== null && (node.kind === 'repeat' || node.kind === 'slot')) fail(STRUCTURAL_STYLE);
  const itemTarget = op.itemId !== undefined ? itemStyleTarget(state, op.owner, node, op.partId, op.itemId) : undefined;
  // A variable a code component's part declares (shared/part-variables.ts) is set like a style of the part, at rest,
  // within its bounds and on its steps.
  const variable = isVariableStyleKey(op.property) ? declaredVariable(state, node, op) : null;
  if (variable) {
    if (op.value !== null) {
      if (op.state !== undefined) fail(`${variable.label} (${op.property}) is set at rest only: leave out "state".`);
      const err = variableValueProblem(variable, op.value);
      if (err) fail(err);
    }
  } else if (variable === null) {
    if (!own(STYLE_PROP_MAP, op.property))
      fail(`Unknown style property "${op.property}". Valid: ${Object.keys(STYLE_PROP_MAP).join(', ')}.`);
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
    // An easing curve is stored rounded, its times brought inside 0 to 1 as CSS requires, before it is checked.
    if (op.property === 'transitionEasing' && typeof op.value === 'string') op = { ...op, value: canonicalEasing(op.value) ?? op.value };
    if (isStylePropRef(op.value)) {
      // Only a design's own element follows its component's property: a page has none, and a placement's part or item is
      // another component's element, painted by its own rules.
      const def = op.owner.kind === 'component' ? own(state.components, op.owner.id) : undefined;
      if (!def)
        fail(
          "Only an element of a managed component's design can follow a component property in its styles; a page or the shared header and footer has no properties."
        );
      if (op.itemId !== undefined || op.partId !== undefined)
        fail("A placement's part or item cannot follow a component property; style the element in that component's own design instead.");
      const problem = styleBindingProblem(def!, node, op.property, op.value);
      if (problem) fail(problem);
      op = { ...op, value: { $prop: op.value.$prop } };
    } else if (op.value !== null) {
      // Clearing one is always allowed, as for a state, so a hand-edited document can be cleaned up.
      const inContainer = isContainerScope(op.scope) ? containerStyleError(op.property) : null;
      if (inContainer) fail(inContainer);
      op = { ...op, value: checkedStyleValue(state, op.property, op.value) };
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
    if (partId !== 'root' && !own(def.parts, partId))
      fail(`"${def.name}" has no part "${partId}". Parts: ${Object.keys(def.parts).join(', ')}.`);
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
    settleZoomFrame(node);
  }
  return {};
}

/**
 * A hover preset (#3492) on or off: its recipe written as ordinary styles through node.setStyle, all or nothing in the
 * batch, or those of its rules that still hold its values cleared. Every other style stays as it was.
 */
export function nodeSetHoverPreset(state: ProjectState, op: Op<'node.setHoverPreset'>): OpResult {
  const scope = op.scope ?? 'base';
  if (isContainerScope(scope)) fail('A hover preset is written for all sizes or one screen size, not a container width.');
  const tree = editableTree(state, op.owner);
  const node = getNode(tree, op.nodeId);
  if (node.kind !== 'instance' && op.partId !== undefined) fail('partId only applies to component instances.');
  const at = {
    owner: op.owner,
    nodeId: op.nodeId,
    ...(op.partId !== undefined ? { partId: op.partId } : {}),
    ...(op.itemId !== undefined ? { itemId: op.itemId } : {}),
    scope
  };
  const rules = hoverPresetRules(op.preset);
  if (op.on) {
    const target = hoverPresetTarget(state.components, tree, node, op.partId);
    if (!target) fail(`This placement has no part "${op.partId ?? 'root'}" to apply ${HOVER_PRESET_LABELS[op.preset]} to.`);
    const problem = hoverPresetProblem(op.preset, target!);
    if (problem) fail(problem);
    for (const r of rules)
      nodeSetStyle(state, { type: 'node.setStyle', ...at, ...(r.state ? { state: r.state } : {}), property: r.property, value: r.value });
    // A picture nothing around clips gets a clipping box of its own, at every size, so it zooms inside its edges (#4096).
    if (op.preset === 'zoom-image' && node.kind === 'image' && !framed(tree, node.id)) node.zoomFrame = true;
    return {};
  }
  // Only what still holds the preset's values: a rule changed since keeps its new value.
  const held = hoverPresetHeld(presetStylesOf(state, op, node), op.preset, scope);
  for (const r of held)
    nodeSetStyle(state, { type: 'node.setStyle', ...at, ...(r.state ? { state: r.state } : {}), property: r.property, value: null });
  // Its box goes with the last of it: while some state still scales the picture (another size's zoom, or one the author
  // changed), the box stays, so nothing left zooming spills.
  settleZoomFrame(node);
  return {};
}

/**
 * Scroll motion on or off for a container of a page or a component's design (#5051, #5379, shared/scroll-motion.ts):
 * every preset on an ordinary container of a page, and rise, fade or scale on one drawn as part of something else (a
 * list's item, a placement's slot content, a container of a design other than its root). Never on one with an entrance
 * of its own: the two would both move it. Clearing always works, so a project edited by hand into a state the editor
 * never makes can be put right.
 */
export function nodeSetScrollMotion(state: ProjectState, op: Op<'node.setScrollMotion'>): OpResult {
  if (!scrollMotionOwner(op.owner.kind)) fail('Only containers on a page or in a component’s design move with the scroll.');
  const tree = editableTree(state, op.owner);
  const node = getNode(tree, op.nodeId);
  if (op.motion === null) {
    if ('scrollMotion' in node) delete (node as ElementNode).scrollMotion;
    return {};
  }
  const problem = scrollMotionProblem(op.motion);
  if (problem) fail(problem);
  if (node.kind !== 'element') fail('Only containers move with the page’s scroll.');
  const place = scrollMotionPlace(op.owner.kind, tree, node.id);
  if (!place)
    fail(
      op.owner.kind === 'component' && tree.rootIds.includes(node.id)
        ? 'A design’s outer container is where its placement’s entrance plays: give scroll motion to a container inside it.'
        : 'This container isn’t drawn anywhere, so it can’t move with the scroll.'
    );
  if (!presetPlaysAt(place, op.motion.preset))
    fail(
      `Only a container reached from the page’s top level through other containers can slide: inside a list, a slot or a component’s design, use ${NESTED_SCROLL_MOTIONS.join(', ')}.`
    );
  if (isAppearPreset(node.appear))
    fail(
      'This container already has an entrance. Clear its entrance (appear) first: a container moves with the scroll or enters once, not both.'
    );
  const m = op.motion;
  // Only what a motion holds, in its own order: a stored value never keeps a key the schema let through.
  node.scrollMotion =
    'distance' in m
      ? { preset: m.preset, distance: m.distance, start: m.start, end: m.end }
      : { preset: m.preset, start: m.start, end: m.end };
  return {};
}

/** The styles a hover preset's rules are stored in: one item's own, a placement part's, or the element's. */
function presetStylesOf(state: ProjectState, op: Op<'node.setHoverPreset'>, node: GraphNode): ResponsiveStyles | undefined {
  if (op.itemId !== undefined) {
    const { node: inst, partId, list, itemId } = itemStyleTarget(state, op.owner, node, op.partId, op.itemId);
    const entry = inst.itemOverrides && Object.hasOwn(inst.itemOverrides, partId) ? inst.itemOverrides[partId] : undefined;
    return entry?.list === list && entry.items && Object.hasOwn(entry.items, itemId) ? entry.items[itemId] : undefined;
  }
  if (node.kind === 'instance')
    return node.overrides && Object.hasOwn(node.overrides, op.partId ?? 'root') ? node.overrides[op.partId ?? 'root'] : undefined;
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

export function nodeResetStyles(state: ProjectState, op: Op<'node.resetStyles'>): OpResult {
  if (op.axis !== undefined && op.variant === undefined) fail('"axis" needs a "variant": name the option to reset.');
  if (op.itemId !== undefined && op.variant !== undefined)
    fail('"itemId" resets one item of a placement; variant rules belong to the component definition.');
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
  } else if (node.styles || node.startStyles) {
    if (node.styles) clearStyles(node.styles, op);
    // Back to how it started (#4172): the rules it was inserted with, or arrived with, come back where the reset reaches.
    // One naming a site style the site no longer has can't come back: it goes from how the element started too, so
    // nothing is left counting as a change.
    const start = node.startStyles;
    let known: Set<string> | undefined;
    const restorable = ([prop, v]: [string, unknown]) => {
      if (missingRuleColor(state, prop, v)) return false;
      const token = ruleToken(prop, v);
      if (token === undefined) return true;
      known ??= new Set(effectiveTokens(state).map((t) => t.id));
      // Nor one whose style has grown past what the property allows since (a shift beyond its limits, #4530).
      return known.has(token) && !(Object.hasOwn(STYLE_PROP_MAP, prop) && linkedValueError(effectiveTokens(state), prop, { token }));
    };
    if (start && typeof start === 'object') {
      for (const [key, rules] of Object.entries(start) as Array<[StyleScopeKey, ResponsiveStyles[StyleScopeKey]]>) {
        if (!rules || typeof rules !== 'object' || !resetNames(op, key)) continue;
        const kept = Object.entries(rules).filter(restorable);
        if (kept.length < Object.keys(rules).length) {
          if (kept.length) start[key] = Object.fromEntries(kept);
          else delete start[key];
        }
        if (kept.length) (node.styles ??= {})[key] = structuredClone(Object.fromEntries(kept));
      }
      if (!Object.keys(start).length) delete node.startStyles;
    }
    if (node.styles && !Object.keys(node.styles).length) delete node.styles;
    settleZoomFrame(node);
  }
  return {};
}

/**
 * Whether a reset names the rules under `key`: those of its size (resting and every state) and of its state (at every
 * size), or the one rule of both. A key naming neither a size nor a state goes only with every rule.
 */
function resetNames(filter: { scope?: StyleScope; state?: StyleState }, key: string): boolean {
  const at = parseStyleScopeKey(key);
  return at
    ? (filter.scope === undefined || at.scope === filter.scope) && (filter.state === undefined || at.state === filter.state)
    : filter.scope === undefined && filter.state === undefined;
}

/** Remove the rules a reset names from one set of styles (see resetNames). */
function clearStyles(styles: ResponsiveStyles, filter: { scope?: StyleScope; state?: StyleState }) {
  for (const key of Object.keys(styles) as StyleScopeKey[]) if (resetNames(filter, key)) delete styles[key];
}

export function nodeSetContent(state: ProjectState, op: Op<'node.setContent'>): OpResult {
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
      (schema as { default: unknown }).default = normalizeProp(
        schema,
        { [field.field]: schemaFix(f) },
        state,
        `${def.name} → ${schema.label}`,
        schema.default
      );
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
      if (node.kind !== 'link' && node.kind !== 'element' && node.kind !== 'text')
        fail('Only buttons, links, containers and text have a destination.');
      if (node.kind === 'text' && node.rich) fail('Rich text links its words span by span: only plain text has a destination of its own.');
      // A count sent back as it was, from the node or the property default it is bound to, is read rather than checked.
      const was =
        isBinding(node.link) && def && '$prop' in node.link
          ? (propBindingSchema(def.properties, node.link) as { default?: unknown } | undefined)?.default
          : node.link;
      const val = normalizeLink(v, state, label, { was });
      // A button that copies or calls an endpoint goes nowhere: one click does one thing (shared/button-actions.ts).
      if (node.kind === 'link' && node.clickAction !== undefined && val.type !== 'none')
        fail(
          `The button ${node.clickAction.kind === 'copy' ? 'copies text' : 'calls an API endpoint'} when clicked. Clear that (clickAction null) before giving it a link.`
        );
      if (setBound(node.link, () => val)) return {};
      // A container with no destination is no longer a card, and text with none is plain words.
      if ((node.kind === 'element' || node.kind === 'text') && val.type === 'none') delete node.link;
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
      if (!['primary', 'secondary', 'text', 'light', 'link', 'plain'].includes(String(v)))
        fail('Appearance must be primary, secondary, text, light, link or plain.');
      node.appearance = String(v);
      return {};
    }
    case 'shape': {
      if (node.kind !== 'divider') fail('Only dividers have a shape.');
      const shape = v === null || v === undefined ? 'line' : v;
      if (typeof shape !== 'string' || !(DIVIDER_SHAPES as readonly string[]).includes(shape))
        fail(`A divider's shape must be ${DIVIDER_SHAPES.join(', ')}.`);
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
        if (v !== null && v !== undefined && typeof v !== 'string') fail("A divider's icon is the name of an icon.");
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
      if (typeof v !== 'string' || !(ELEMENT_ACTIONS as string[]).includes(v))
        fail(`What a click does must be ${ELEMENT_ACTIONS.join(', ')}.`);
      if (!setBound(node.action, () => String(v))) node.action = String(v) as ElementAction;
      return {};
    }
    case 'ariaLabel': {
      if (node.kind !== 'element' && node.kind !== 'icon' && node.kind !== 'link')
        fail('Only containers, icons, buttons and links have an accessible name.');
      const text = String(v ?? '')
        .trim()
        .slice(0, 200);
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
      if (node.kind === 'repeat' || node.kind === 'slot')
        fail('Anchors can be set on sections, elements, text, images, buttons, icons and dividers.');
      const a = String(v ?? '').replace(/^#/, '');
      // A section's anchor becomes the id of its component's root element, or where its code places id={so_id}. One
      // its code no longer places can still be cleared.
      if (a && node.kind === 'instance' && !anchorCapable(state, state.components[node.definitionId]))
        fail('Anchors can only be set on sections built in the editor, or on code components whose markup places id={so_id}.');
      if (a && !/^[A-Za-z][\w-]{0,60}$/.test(a)) fail('Anchors start with a letter and use letters, numbers, - and _.');
      if (a && anchorsInUse(state, owner, node.id).has(a))
        fail(
          RESERVED_ANCHORS.has(a)
            ? `"${a}" is used by the site itself. Choose another anchor.`
            : `Another element on this page already uses the anchor "${a}".`
        );
      // Links and redirects that reach a page's element by its anchor follow it to its new one, or the change is
      // refused (#6023).
      settleAnchorLinks(state, owner, node.anchor ?? '', a);
      if (a) node.anchor = a;
      else delete node.anchor;
      return {};
    }
    case 'dataAttributes': {
      // Cleared wherever it is, so a map a hand-edited node was left with can go.
      if (v === null || v === undefined || (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0)) {
        delete node.dataAttributes;
        return {};
      }
      if (!DATA_ATTRIBUTE_KINDS.has(node.kind))
        fail('Data attributes can be set on containers, text, images, buttons, icons and dividers: pick the element itself.');
      const problem = dataAttributesProblem(v);
      if (problem) fail(problem);
      node.dataAttributes = { ...(v as Record<string, string>) };
      return {};
    }
    case 'interactionGroup': {
      if (node.kind !== 'element')
        fail('Only containers can be interaction groups. Pick the card, row or container around what should respond.');
      if (typeof v !== 'boolean') fail('interactionGroup is true or false.');
      if (v) node.interactionGroup = true;
      else delete node.interactionGroup;
      return {};
    }
    case 'clickAction': {
      if (node.kind !== 'link') fail('Only buttons do something when clicked.');
      if (v === null || v === undefined) {
        delete node.clickAction;
        return {};
      }
      const problem = clickActionProblem(v);
      if (problem) fail(`The button ${problem}`);
      const conflict = clickActionConflict(node);
      if (conflict)
        fail(
          `The button ${conflict} Set its link to none${node.stateAction !== undefined ? ' and clear its UI state action' : ''} in the same change.`
        );
      const action = v as ButtonClickAction;
      node.clickAction = action.kind === 'copy' ? { kind: 'copy', text: action.text } : { kind: 'api', route: action.route };
      return {};
    }
    case 'carousel': {
      if (typeof v !== 'boolean') fail('carousel is true or false.');
      // Turned off wherever the mark is, so one a retagged or hand-edited node was left with can be cleared.
      if (!v) {
        delete (node as { carousel?: unknown }).carousel;
        return {};
      }
      if (node.kind !== 'element' || !isCarouselTrack({ ...node, carousel: true }))
        fail('Only a bulleted list (ul) that is not itself a link can be a carousel.');
      node.carousel = true;
      return {};
    }
    case 'collapseEmpty': {
      // A detail template is materialized once, before its inner loops. Pages and
      // archive cards can instead test child conditions inside each rendered row.
      if (
        node.kind !== 'element' ||
        !(
          def ||
          owner.kind === 'template' ||
          owner.kind === 'archive' ||
          loopMembers(tree).has(node.id) ||
          holdsRowLoop(tree, node) ||
          (node.collapseEmpty && v === false)
        )
      )
        fail('Only containers in a component’s design or a collection’s layout can hide when every item inside is hidden.');
      // One already set there (moved in) can always be turned off.
      if (v === true && owner.kind === 'template' && loopMembers(tree).has(node.id))
        fail(
          'A container repeated for each entry of a collection list can’t hide when everything inside is hidden. Set it on a container of the layout outside the list.'
        );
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
      if (node.kind !== 'element' && node.kind !== 'instance' && node.kind !== 'text')
        fail('Only sections, containers, images and headings have an entrance.');
      const a = v === null || v === undefined || v === '' ? null : v;
      // A heading reveals its words or lines, or simply shows. One left behind when it stopped being a heading can be cleared.
      if (node.kind === 'text') {
        if (a === null || a === 'none') delete node.appear;
        else if (!isTextAppearPreset(a))
          fail(`A heading’s entrance is ${TEXT_APPEAR_PRESETS.join(', ')} or none: sections and containers fade, lift or scale.`);
        else if (!wordsCapable(def, node))
          fail('Only a heading (h1 to h6, or rich text that is one heading) can reveal its words or lines, never body text.');
        else node.appear = a;
        return {};
      }
      // A section's entrance lands on its component's root element, which managed components place, and code where
      // its markup puts data-appear={so_appear}. One left behind when the component changed can still be cleared.
      if (a !== null && node.kind === 'instance' && !entranceCapable(state, state.components[node.definitionId]))
        fail(
          'Entrances can only be set on sections built in the editor, or on code components whose markup places data-appear={so_appear}.'
        );
      if (a !== null && a !== 'none' && !isAppearPreset(a)) fail(`An entrance is ${APPEAR_PRESETS.join(', ')} or none.`);
      if (isAppearPreset(a) && activeScrollMotion(op.owner.kind, tree, node, false))
        fail(
          'This container moves with the scroll. Clear its scroll motion first: a container moves with the scroll or enters once, not both.'
        );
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
      if (
        from
          ? node.kind !== 'element' && node.kind !== 'instance'
          : node.kind !== 'element' && node.kind !== 'instance' && node.kind !== 'text' && node.kind !== 'image'
      )
        fail(
          from
            ? 'Only sections and containers choose which way their lift travels.'
            : 'Only sections, containers, images and headings have an entrance to delay.'
        );
      // A section's options land with its entrance on its component's root element: managed components place both,
      // code each one its markup places. One left behind when the component changed can still be cleared.
      if (!clear && node.kind === 'instance' && !entranceModifiers(state, state.components[node.definitionId])[from ? 'from' : 'delay'])
        fail(
          from
            ? 'A lift’s direction can only be set on sections built in the editor, or on code components whose markup places data-appear-from={so_appear_from}.'
            : 'A delay can only be set on sections built in the editor, or on code components whose markup places data-appear-delay={so_appear_delay}.'
        );
      if (!clear && node.kind === 'text' && !wordsCapable(def, node))
        fail('Only a heading (h1 to h6, or rich text that is one heading) has an entrance to delay, never body text.');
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
      if (!def || def.kind !== 'managed' || node.kind !== 'element')
        fail('Only a container in a component’s design can show over the page as a dialog or drawer.');
      if (v === null || v === undefined || v === '') delete node.overlay;
      else if (typeof v === 'string' && (OVERLAY_MODES as readonly string[]).includes(v)) node.overlay = v as OverlayMode;
      else fail(`A dialog or drawer is ${OVERLAY_MODES.join(', ')}, or null to show the container in its place again.`);
      return {};
    }
    case 'stateEnter': {
      // Whether its condition reads UI state is judged once the whole batch is applied (stateEnterProblem), so the
      // condition and the entrance can be set in the same batch, in either order.
      if (!def || def.kind !== 'managed' || (node.kind !== 'element' && node.kind !== 'text'))
        fail('Only a container or text in a component’s design comes into view as its UI state shows it.');
      if (v === null || v === undefined || v === '') delete node.stateEnter;
      else if (isStateEnter(v)) node.stateEnter = v;
      else fail(`Content comes into view as ${STATE_ENTERS.join(' or ')}, or null to show at once again.`);
      return {};
    }
    case 'webmcpToolName':
    case 'webmcpToolDescription': {
      if (node.kind !== 'instance' || !isWebMcpForm(own(state.components, node.definitionId)))
        fail('Only a contact or signup form has a WebMCP tool name and description.');
      const key = op.field === 'webmcpToolName' ? 'toolName' : 'toolDescription';
      if (v !== null && v !== undefined && typeof v !== 'string') fail(`${op.field} is text, or null for the default.`);
      const text = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
      if (key === 'toolName' && text) {
        // Counted as the Inspector's field counts it, so what it lets the author type is never refused.
        if (text.length > WEBMCP_TYPED_NAME_MAX) fail(`A tool name can be at most ${WEBMCP_TYPED_NAME_MAX} characters.`);
        if (!webMcpToolName(text)) fail('A tool name needs at least one letter or digit.');
      }
      if (key === 'toolDescription' && text.length > WEBMCP_DESCRIPTION_MAX)
        fail(`A tool description can be at most ${WEBMCP_DESCRIPTION_MAX} characters.`);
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
