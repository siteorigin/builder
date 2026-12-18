/**
 * Selection tools: the small tool set for "change this element". Everything the model needs is in the schema,
 * generated from the selected component's own contract, and each call compiles to ordinary edit operations
 * that the run's authority still checks.
 */
import { FILTER_KINDS, MAX_FILTER_LAYERS } from '@shared/filters';
import { MAX_TRANSFORM_LAYERS, TRANSFORM_KINDS } from '@shared/transforms';
import { MAX_TEXT_SHADOWS } from '@shared/text-shadows';
import { variantOptions } from '@shared/variants';
import { z } from 'zod';
import {
  DIVIDER_ICON,
  DIVIDER_SHAPES,
  IMAGE_APPEAR_PRESETS,
  STYLE_SCOPES,
  RESPONSIVE_SCOPES,
  STYLE_STATES,
  TEXT_TAGS,
  isBinding,
  isGroupStyleState,
  type ButtonAppearance,
  type ComponentDefinition,
  type ElementRef,
  type GraphNode,
  type NodeTree,
  type OwnerRef,
  type ProjectState,
  type PropSchema
} from '@shared/types';
import {
  BACKGROUND_IMAGE,
  FILTER_VALUE,
  TRANSFORM_VALUE,
  TEXT_SHADOW_VALUE,
  STYLE_TOKEN_REF,
  TRANSITION_VALUE,
  type EditOperation
} from '@shared/ops';
import { MAX_TRANSITION_LAYERS, TRANSITION_EASINGS } from '@shared/transitions';
import {
  BACKGROUND_ATTACHMENTS,
  BACKGROUND_BOXES,
  BACKGROUND_REPEATS,
  BACKGROUND_SIZES,
  LAYER_TYPES,
  MAX_BACKGROUND_LAYERS,
  TILE_SIZE
} from '@shared/background-image';
import {
  CONTAINER_SCOPE_HELP,
  STATE_STYLE_WORDS,
  STYLE_PROPS,
  isStateStyleProp,
  placementStyleControls,
  stateStyleError
} from '@shared/styles';
import {
  HOVER_PRESETS,
  HOVER_PRESET_LABELS,
  hoverPresetHelp,
  hoverPresetMatch,
  hoverPresetParam,
  hoverPresetProblem
} from '@shared/hover-presets';
import { hoverPresetTarget } from '@engine/hover-presets';
import { isVariableStyleKey, offeredVariables, partVariable, variableStep } from '@shared/part-variables';
import { photoVariants } from '@generator/photo-tone';
import type { PartVariable } from '@shared/types';
import { codeTakesOverrides, getTree } from '@engine/tree';
import { lockedAt } from '@engine/locks';
import { scrollMotionPlace, type ScrollMotionPlace } from '@shared/scroll-motion';
import { TABLE_ACTIONS, TABLE_LIMITS, type TableAction } from '@engine/table';

/** The table steps a selection run takes: rows by the dozen are written as the whole table (update_selected_props). */
type SelectionTableAction = Exclude<TableAction, 'importRows' | 'pasteCells'>;
const SELECTION_TABLE_ACTIONS = TABLE_ACTIONS.filter((a): a is SelectionTableAction => a !== 'importRows' && a !== 'pasteCells');
import { checkProps, chooseVariants, connectedListIssue, fieldError, variantsJsonSchema, type FieldIssue } from './macros';
import { propJsonSchema, propsJsonSchema, type JsonSchema } from './propschema';
import { DATA_ATTRIBUTE_KINDS, DATA_ATTRIBUTE_MAX, dataAttributesFromList, type DataAttributePair } from '@shared/data-attributes';
import type { ToolDefinition } from './types';
import type { ToolHost, ToolOutcome } from './tools';
import { answered, applyFailure, toolError } from './result';
import { placementItems, repeatedPartList } from '@shared/item-styles';
import { codePartReach, partReach, type CodePartTexts, type PartReach } from './scope';
import { enclosingGroup, partInInteractionGroup } from '@shared/interaction-groups';
import { isCarouselTrack } from '@engine/card-links';
import { PLACEMENT_ARGS, placementBrief, placementFields, placementFieldsSchema, placementOps } from './placement-fields';

type ContentField = Extract<EditOperation, { type: 'node.setContent' }>['field'];

/**
 * An element's own data-* attributes as the AI's tools take them (#5390): the whole list, as name and value pairs, since a
 * strict tool schema holds no open map. Reads show them as an object of name to value.
 */
export const DATA_ATTRIBUTES_SCHEMA: JsonSchema = {
  type: 'array',
  maxItems: DATA_ATTRIBUTE_MAX,
  items: {
    type: 'object',
    properties: { name: { type: 'string' }, value: { type: 'string' } },
    required: ['name', 'value'],
    additionalProperties: false
  },
  description:
    'Its data-* attributes, the whole list; "" renders one bare, [] removes them all. Lower-case names; data-so-*, data-appear* and other names the site uses are refused.'
};
/** The same, as the tools parse it. */
export const DATA_ATTRIBUTE_LIST = z.array(z.object({ name: z.string(), value: z.string() })).max(DATA_ATTRIBUTE_MAX);

/** The node.setContent value a list sent to a tool stands for, or an issue at `field`. */
export function dataAttributesArg(
  list: DataAttributePair[] | null,
  field: string,
  issues: FieldIssue[]
): Record<string, string> | null | undefined {
  if (list === null) return null;
  const r = dataAttributesFromList(list);
  if ('problem' in r) {
    issues.push({ field, message: r.problem });
    return undefined;
  }
  return r.map;
}

// Single, base-size assignments for small models. The full responsive and state controls stay in advanced_styles.
const SIMPLE_STYLES = [
  'color',
  'fontSize',
  'fontWeight',
  'textAlign',
  'lineHeight',
  'letterSpacing',
  'fontStyle',
  'background',
  'paddingBlock',
  'paddingInline',
  'gap',
  'radius',
  'maxWidth',
  'opacity'
] as const;
const SIMPLE_STYLE_HELP =
  'Change appearance, such as color or font size. Use a CSS color name or a length including its unit. For other styles or a specific screen size, request advanced_styles.';

export const SELECTION_ARGS = {
  set_selected_style: z.object({ property: z.enum(SIMPLE_STYLES), value: z.string().min(1), partId: z.string().optional() }).strict(),
  set_selected_text: z.object({ field: z.string(), text: z.string() }).strict(),
  update_selected_props: z.object({
    props: z.record(z.string(), z.unknown()).optional(),
    variant: z.string().optional(),
    variants: z.record(z.string(), z.string()).optional(),
    ...PLACEMENT_ARGS,
    dataAttributes: DATA_ATTRIBUTE_LIST.nullable().optional()
  }),
  edit_selected_list: z.object({
    prop: z.string(),
    action: z.enum(['update', 'insert', 'remove', 'move']),
    itemId: z.string().optional(),
    index: z.number().int().min(0).optional(),
    fields: z.record(z.string(), z.unknown()).optional()
  }),
  edit_selected_table: z.object({
    prop: z.string(),
    action: z.enum(SELECTION_TABLE_ACTIONS as [SelectionTableAction, ...SelectionTableAction[]]),
    rowId: z.string().optional(),
    columnId: z.string().optional(),
    index: z.number().int().min(0).optional(),
    value: z.string().optional(),
    cells: z.array(z.string()).optional()
  }),
  // Closed, so a misspelled key (itemID) is refused instead of dropped: dropping it would style every item.
  style_selected_element: z
    .object({
      partId: z.string().optional(),
      itemId: z.string().optional(),
      resetItem: z.boolean().optional(),
      scope: z.enum(STYLE_SCOPES),
      state: z.enum(STYLE_STATES).optional(),
      styles: z
        .array(
          z
            .object({
              property: z.string(),
              value: z.union([
                z.string(),
                z.number(),
                z.boolean(),
                STYLE_TOKEN_REF,
                BACKGROUND_IMAGE,
                FILTER_VALUE,
                TRANSFORM_VALUE,
                TEXT_SHADOW_VALUE,
                TRANSITION_VALUE,
                z.null()
              ])
            })
            .strict()
        )
        .max(12),
      hoverPreset: z
        .object({ preset: z.enum(HOVER_PRESETS), on: z.boolean() })
        .strict()
        .optional()
    })
    .strict(),
  request_wider_scope: z.object({ question: z.string().min(1).max(300) })
} as const;

/** What style_selected_element says before and after the group states, which only a selection a group can reach is offered. */
const STYLE_DESCRIPTION_HEAD =
  'Style the selected element. Use scope "phone", "tablet", "desktop" or "wide" for one screen size (desktop\'s reach wide, 1440px up, unless wide sets its own), and prefer token values such as {"token":"space.lg"}. Add state "hover", "focus" (keyboard) or "active" (pressed) to style that state only (' +
  STATE_STYLE_WORDS +
  '); ';
const STYLE_DESCRIPTION_TAIL =
  'set transition on the resting style to animate the change; null values clear the state\'s value. For a see-through surface, give color or background a color token with alpha, {"token":"color.surface","alpha":0.7} for 70%; add backdropBlur such as "12px" for frosted glass, "0" for none. filter takes {"layers":[...]}; a state\'s list replaces the resting one. clipPath masks an image or box to a shape in percentages, such as "circle(closest-side at 50% 50%)". An outline (a focus ring) needs outlineStyle. For a cropped image, objectPosition takes the focal point as "X% Y%" across and down, each 0 to 100 with at most one decimal, such as "50% 20%". For pictures, gradients and colors behind the content of a container or section, backgroundImage takes {"layers":[...]}, top first, each an image ("assetId"), gradient or color; put a color or gradient over a picture whenever text sits on top. backgroundClip "text" over a gradient makes a gradient headline. Motion: translateX and translateY take a length such as "-4px", scale a factor such as 1.03, rotate degrees such as -2, transform {"transforms":[...]} (move, scale, rotate, skew), transformOrigin "X% Y%" such as "0% 0%" for the top left, transition {"transitions":[{"property":"opacity","duration":"200ms","delay":"0.1s","easing":"smooth"}]} (property a CSS property, "all", colors, movement or common; easing ' +
  TRANSITION_EASINGS.map((e) => e.value).join(', ') +
  ' or a cubic-bezier() or spring(damping, frequency); timed by itself, never by transitionDuration or transitionEasing). Grids: gridTemplate takes a preset or column sizes such as "16rem 1fr 14rem", "2fr repeat(2, 1fr)" or "repeat(auto-fit, minmax(18rem, 1fr))" (as many columns as fit, each at least 18rem or the whole grid when narrower); a grid child starts on a column line with columnStart (1 to 12 or auto), spans columns with columnSpan (1 to 12 or full) and rows with rowSpan (1 to 6). Text columns are apart from grids: columnCount (auto, 1 to 12) or columnWidth flows a layout "block" box\'s content down columns (set phone "1"), and multicolSpan "all" runs a heading inside across them. Set for all sizes, a template, a start line and spans above 1 apply from tablet up, so phones keep their own columns unless scope "phone" sets them. gridTemplateAreas names a grid\'s regions (\'"hero hero" "side main"\', "." empty) and a child takes one with gridArea "main", from tablet up for all sizes. On the grid itself, gridAutoFlow "dense" packs gaps tightly (a later item can show above an earlier one) and gridAutoRows takes row heights ("1fr" for equal rows, "minmax(12rem, auto)"). A repeated part (a card) is styled for every item unless itemId names the one item to style; that item then differs from its siblings, and null values return it to the shared style.';
/** How the style tool takes the variables the parts declare: each a number on the part that declares it, at rest. */
function variablesHelp(variables: Array<{ part: string; name: string; v: PartVariable }>): string {
  const each = variables.map(
    ({ part, name, v }) =>
      `${name} on part "${part}" (${v.label}${v.description ? `, ${v.description.replace(/\.$/, '')}` : ''}: ${v.min} to ${v.max}${variableStep(v) !== 1 ? ` in steps of ${variableStep(v)}` : ''}, default ${v.default}${v.presets?.length ? `; ${v.presets.map((p) => `${p.value} ${p.label}`).join(', ')}` : ''})`
  );
  return `The component's own layout variables are set like a style of the part that declares them, by their "var:" property, at rest, a number at any scope: ${each.join('; ')}.`;
}

/**
 * What a style brief (a small or constrained model's, which reads it in place of the description) says of the variables
 * the parts declare, and of a leftover one the placement still sets that no part declares now, which only null takes away.
 */
function variablesBrief(variables: Array<{ part: string; name: string; v: PartVariable }>, leftover: boolean): string {
  const each = variables.map(({ part, name, v }) => `${name} on partId "${part}", ${v.min} to ${v.max}`);
  const set = each.length
    ? ` A "var:" property is the component's own layout variable: a number on the part that declares it (${each.join('; ')}), with no state, at any scope; null clears it.`
    : '';
  const left = leftover
    ? ` A "var:" property${each.length ? ' not listed' : ''} is a leftover no part declares now: it only takes null, on the part and at the scope it is set, with no state.`
    : '';
  return set + left;
}

/** What the style brief adds where a part repeats per item, so itemId is offered. */
const STYLE_ITEM_BRIEF =
  ' A repeated part (a card) is styled for every item unless itemId names one; null values return it to the shared style.';
/** Code whose buttons can be chosen, which the selected state styles. */
const SELECTABLE_CODE = /aria-(?:selected|pressed|expanded)/;
const STYLE_DESCRIPTION_GROUP_STATES =
  'state "groupHover" or "groupFocus" styles it while the nearest interaction group around it (a card) is hovered or holds focus, and may also shift, scale or rotate it; ';

/**
 * The core style properties a small model's selection is offered until it opens advanced_styles (#5306): the ones a
 * copy, color, spacing, size or type edit needs, each taking a plain value or a token. Filters, blend modes, clip
 * shapes, per-corner radii, outlines, transforms, transitions, text decoration and shadows, text columns, grid areas,
 * float and clear, font features and background layers (pictures included) come with the group, with the value shapes
 * they take.
 */
export const CORE_STYLE_PROPS: readonly string[] = [
  'layout',
  'columns',
  'align',
  'justify',
  'order',
  'wrap',
  'gridTemplate',
  'columnStart',
  'columnSpan',
  'rowSpan',
  'gap',
  'rowGap',
  'columnGap',
  'alignSelf',
  'containerType',
  'paddingBlock',
  'paddingInline',
  'marginBlockStart',
  'marginBlockEnd',
  'marginInline',
  'width',
  'maxWidth',
  'minWidth',
  'height',
  'minHeight',
  'maxHeight',
  'aspectRatio',
  'objectFit',
  'objectPosition',
  'overflow',
  'textStyle',
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'lineHeight',
  'letterSpacing',
  'textAlign',
  'textTransform',
  'color',
  'background',
  'border',
  'radius',
  'shadow',
  'opacity',
  'position',
  'top',
  'right',
  'bottom',
  'left',
  'zIndex',
  'hidden'
];
/** What the compact style tool says the advanced_styles group brings: a small model reads only the group's name in the menu. */
const ADVANCED_STYLES_NUDGE =
  ' To set or clear any other style property (a background photo or layered background, frosted glass, filters, blend modes, clip shapes, one corner\'s radius, outlines, moving, scaling or rotating, transitions, text decoration or shadows, text columns, grid areas, float or font features), first call request_tools with "advanced_styles": they come in your next step.';
const COMPACT_STYLE_DESCRIPTION_HEAD =
  'Style the selected element. Use scope "phone", "tablet", "desktop" or "wide" for one screen size (desktop\'s reach wide, 1440px up, unless wide sets its own), and prefer token values such as {"token":"space.lg"}. Add state "hover", "focus" (keyboard) or "active" (pressed) to style that state only; ';
const COMPACT_STYLE_DESCRIPTION_TAIL =
  'null values clear a value. For a see-through surface, give color or background a color token with alpha, {"token":"color.surface","alpha":0.7} for 70%. For a cropped image, objectPosition takes the focal point as "X% Y%" across and down, each 0 to 100, such as "50% 20%". A grid child takes columnStart (1 to 12 or auto), columnSpan (1 to 12 or full) and rowSpan (1 to 6). A repeated part (a card) is styled for every item unless itemId names the one item to style.' +
  ADVANCED_STYLES_NUDGE;
const COMPACT_STYLE_DESCRIPTION_GROUP_STATES =
  'state "groupHover" or "groupFocus" styles it while the nearest interaction group around it (a card) is hovered or holds focus; ';
const COMPACT_STYLE_BRIEF =
  'scope styles one screen size, base all; state, that state only. Prefer tokens such as {"token":"space.lg"}; a color token with "alpha":0.7 paints at 70%. objectPosition is a focal point "X% Y%" (such as "50% 20%"). A grid child takes columnStart, columnSpan, rowSpan.' +
  ADVANCED_STYLES_NUDGE;

export const SELECTION_DESCRIPTIONS: Record<keyof typeof SELECTION_ARGS, string> = {
  set_selected_style: SIMPLE_STYLE_HELP,
  set_selected_text: 'Replace the words in one field. Send the new words only. Keep exact wording when supplied.',
  update_selected_props: 'Change the content of the selected element. Send only the properties that change.',
  edit_selected_list: 'Change one item of a list in the selected element: update, insert, remove or move it.',
  edit_selected_table:
    'Change one cell, row or column of a table in the selected element, by the row and column IDs in its content: set a cell, rename or align a column, insert, remove or move a row or column, or make a row a group heading (setRowKind). Other cells stay where they are.',
  style_selected_element: STYLE_DESCRIPTION_HEAD + STYLE_DESCRIPTION_TAIL,
  request_wider_scope: 'Ask the user for permission to change more than the selected element, when the request cannot be done inside it.'
};

/** The same rules for a grammar-constrained local model, which reads every byte before it answers. */
export const SELECTION_BRIEFS: Record<keyof typeof SELECTION_ARGS, string> = {
  set_selected_style: SIMPLE_STYLE_HELP,
  set_selected_text: 'Write new copy for a rewrite. Keep exact wording when supplied.',
  update_selected_props: 'Send only the properties that change.',
  edit_selected_list: 'Edit one list item. For move or insert, index 0 means first.',
  edit_selected_table:
    'Set a cell, rename or align a column, duplicate a row, insert, remove or move a row or column, or setRowKind a row to heading or row, by the IDs in its content.',
  style_selected_element:
    'scope styles one screen size, base all; state, that state only. Prefer tokens such as {"token":"space.lg"}; a color token with "alpha":0.7 paints at 70%, see-through; backdropBlur "12px" frosts what shows through. objectPosition is a focal point "X% Y%" across and down (each 0 to 100, at most one decimal, such as "50% 20%"). backgroundImage stacks layers (pictures, gradients, colors) behind a container, top first; put a color layer over a picture when text sits on it. translateX/Y take a length ("-4px"), scale a factor (1.03), rotate degrees, transform {"transforms":[...]}, transformOrigin "X% Y%", transition {"transitions":[{"property":"opacity","duration":"200ms","delay":"0.1s","easing":"smooth"}]} (property a CSS property, "all", colors, movement or common). gridTemplate takes a preset or column sizes ("16rem 1fr", "repeat(auto-fit, minmax(18rem, 1fr))"); a grid child takes columnStart auto or 1 to 12, columnSpan 1 to 12 or full, rowSpan 1 to 6. Set for all sizes, a template, a start and spans above 1 apply from tablet up; phones keep their own unless scope phone sets them. gridAutoFlow dense fills grid gaps; gridAutoRows takes row sizes. gridTemplateAreas names regions (\'"a a" "b c"\'); a child takes one with gridArea.',
  // The run's instructions say when to ask with it, and allowedScope names it: a line here would say it a third time.
  request_wider_scope: ''
};

export interface SelectionTarget {
  owner: OwnerRef;
  nodeId: string;
  partId?: string;
  itemId?: string;
  /** Inside a component nested in the placement: its parts cannot be addressed from the outer instance. */
  nested?: boolean;
  /** A code component's part: the text its code shows there, as the run's authority read it (scope.ts codePartReach). */
  texts?: CodePartTexts;
}

export function selectionTarget(ref: ElementRef | null | undefined): SelectionTarget | null {
  if (!ref) return null;
  const inInstance = ref.instancePath.length > 0;
  return {
    owner: ref.owner,
    nodeId: ref.instancePath[0] ?? ref.nodeId,
    ...(inInstance && ref.partId ? { partId: ref.partId } : {}),
    ...(ref.itemPath?.length ? { itemId: ref.itemPath[ref.itemPath.length - 1] } : {}),
    ...(ref.instancePath.length > 1 ? { nested: true } : {})
  };
}

const choice = (label: string, values: readonly string[]): PropSchema => ({
  type: 'enum',
  label,
  default: values[0],
  options: values.map((value) => ({ value, label: value }))
});
/** The tags the engine lets a plain text element change to. */
const TEXT_TAG_CHOICES = TEXT_TAGS;
const APPEARANCES: readonly ButtonAppearance[] = ['primary', 'secondary', 'text', 'light', 'link', 'plain'];

/** Content fields of a basic element, expressed as properties so one tool edits every kind of selection. */
const NODE_FIELDS: Partial<Record<GraphNode['kind'], Record<string, PropSchema>>> = {
  text: {
    text: { type: 'string', label: 'Text', default: '', multiline: true, maxLength: 20000 },
    tag: choice('HTML tag: heading level, paragraph, or inline, quote, term or caption text', TEXT_TAG_CHOICES),
    link: {
      type: 'link',
      label: 'Where its words lead as one link inside its tag (a linked heading); none for plain words',
      default: { type: 'none', target: '' }
    }
  },
  image: {
    image: { type: 'image', label: 'Image', default: { assetId: null, alt: '' } },
    appear: choice(
      'Entrance on first scroll into view: "settle" fades in, easing to size in its frame; "reveal" uncovers from the bottom edge ("reveal-top", "reveal-left", "reveal-right": that edge; append "-settle" to any reveal to also ease); "" for none',
      ['', ...IMAGE_APPEAR_PRESETS]
    )
  },
  link: {
    label: { type: 'string', label: 'Button label', default: '' },
    link: { type: 'link', label: 'Destination', default: { type: 'none', target: '' } },
    appearance: choice('Button style', APPEARANCES)
  },
  icon: { icon: { type: 'icon', label: 'Icon', default: 'sparkles' } },
  divider: {
    shape: choice(
      "Shape: a plain line, or a decorative fine zigzag (angle), wavy (wave) or icon rule in the divider's text color",
      DIVIDER_SHAPES
    )
  },
  element: {
    interactionGroup: {
      type: 'boolean',
      label: 'Interaction group: hovering it, or focus inside it, shows the groupHover and groupFocus styles of what is inside',
      default: false
    }
  }
};

/**
 * The fields this element can change. Rich text keeps its paragraph structure, and a tag or style bound to a
 * repeated item is set by the item, so neither is offered.
 */
export function nodeFields(node: GraphNode): Record<string, PropSchema> {
  const fields = { ...NODE_FIELDS[node.kind] };
  if (node.kind === 'text' && (node.rich || isBinding(node.tag))) delete fields.tag;
  // Rich text links its words span by span; a destination a repeated item or a property sets is set there.
  if (node.kind === 'text' && (node.rich || isBinding(node.link))) delete fields.link;
  if (node.kind === 'link' && isBinding(node.appearance)) delete fields.appearance;
  // Only a plain bulleted list can be a carousel; one left with the mark can still have it taken off.
  if (node.kind === 'element' && (node.carousel !== undefined || isCarouselTrack({ ...node, carousel: true })))
    fields.carousel = {
      type: 'boolean',
      label: 'Carousel: the list scrolls sideways a slide at a time, with Previous and Next buttons',
      default: false
    };
  // Only an icon divider shows an icon: its shape is set first, then its icon.
  if (node.kind === 'divider' && node.shape === 'icon') fields.icon = { type: 'icon', label: 'Icon', default: DIVIDER_ICON };
  return fields;
}

interface Resolved {
  tree: NodeTree;
  node: GraphNode;
  def?: ComponentDefinition;
  properties: Record<string, PropSchema>;
}

function resolve(state: ProjectState, target: SelectionTarget): Resolved | null {
  let tree: NodeTree;
  try {
    tree = getTree(state, target.owner);
  } catch {
    return null;
  }
  const node = Object.hasOwn(tree.nodes, target.nodeId) ? tree.nodes[target.nodeId] : undefined;
  if (!node) return null;
  if (node.kind === 'instance') {
    const def = state.components[node.definitionId];
    return def ? { tree, node, def, properties: def.properties } : null;
  }
  return { tree, node, properties: nodeFields(node) };
}

/**
 * Whether the selected element is a placement showing a list of its own items (team members, services, projects) or
 * one already shown from a collection (#2536): a request widened from one may move those items into a collection.
 */
export function selectionHasList(state: ProjectState, target: SelectionTarget | null | undefined): boolean {
  const r = target ? resolve(state, target) : null;
  if (!r?.def || r.node.kind !== 'instance') return false;
  const node = r.node;
  const def = r.def;
  return Object.entries(def.properties).some(
    ([prop, schema]) =>
      schema.type === 'list' && !schema.feed && (Object.hasOwn(node.listSources ?? {}, prop) || placementItems(def, node, prop).length > 0)
  );
}

/**
 * What a part selected inside a placement shows, or null when the selection is the whole placement. The run may
 * change only that; see checkAuthority.
 */
function selectedPartReach(r: Resolved, target: SelectionTarget): PartReach | null {
  if (!target.partId || !r.def || !Object.hasOwn(r.def.parts, target.partId)) return null;
  // A code component has no tree to say what its parts show: only the text its code marks inside the part.
  if (!r.def.tree) return target.partId === 'root' ? null : codePartReach(r.def, target, target.texts, r.node);
  const nodeId = r.def.parts[target.partId].nodeId;
  return r.def.tree.rootIds[0] === nodeId ? null : partReach(r.def, nodeId);
}

/**
 * Raw edits worth offering for a part inside a placement. A part with a reachable slot can also have
 * ordinary nodes inside it. The authority checks the exact field, item, style target and slot at dispatch.
 */
export function partOperations(state: ProjectState, target: SelectionTarget): ReadonlySet<EditOperation['type']> | undefined {
  if (target.nested) return new Set();
  const r = resolve(state, target);
  if (!r) return new Set();
  const reach = selectedPartReach(r, target);
  if (!reach) return undefined;
  const oneItem = target.itemId !== undefined && reach.repeated;
  if (reach.slots.size && !oneItem) return undefined;
  const types = new Set<EditOperation['type']>(['node.setStyle', 'node.resetStyles', 'node.setHoverPreset']);
  if (reach.itemFields.size) types.add('instance.setProp');
  if (!oneItem) {
    for (const key of reach.props) {
      const field = r.properties[key];
      if (!field) continue;
      types.add('instance.setProp');
      types.add('instance.resetProp');
      if (field.type === 'list' && !field.feed) {
        types.add('instance.listInsert');
        types.add('instance.listMove');
        types.add('instance.listRemove');
      }
      if (field.type === 'table') types.add('instance.editTable');
    }
  }
  return types;
}

/**
 * One plain-text field at a time, with no node, item or page IDs for a small model to copy. Build this from
 * the same part reach for both the schema and dispatch. A date, a binding and an entry in a feed are never copy.
 */
function textFields(r: Resolved, target: SelectionTarget, reach: PartReach | null) {
  const fields = new Map<string, { prop: string; itemField?: string; value: string }>();
  const node = r.node;
  for (const [prop, schema] of Object.entries(r.properties)) {
    if (schema.type === 'string' && !schema.format) {
      if (reach && (!reach.props.has(prop) || (target.itemId !== undefined && reach.repeated))) continue;
      const value =
        node.kind === 'instance'
          ? (node.props[prop] ?? schema.default)
          : node.kind === 'text' && !node.rich && prop === 'text'
            ? node.text
            : node.kind === 'link' && prop === 'label'
              ? node.label
              : undefined;
      if (typeof value === 'string') fields.set(prop, { prop, value });
    }
    if (
      schema.type !== 'list' ||
      schema.feed ||
      !target.itemId ||
      !r.def ||
      node.kind !== 'instance' ||
      Object.hasOwn(node.listSources ?? {}, prop)
    )
      continue;
    const item = placementItems(r.def, node, prop).find((i) => i.id === target.itemId);
    if (!item) continue;
    for (const itemField of reach?.itemFields.get(prop) ?? []) {
      const field = schema.fields[itemField];
      if (field?.type !== 'string' || field.format) continue;
      const value = item[itemField] ?? field.default;
      if (typeof value === 'string') fields.set(`${prop}.${itemField}`, { prop, itemField, value });
    }
  }
  return fields;
}

/** The values for the flat edit, without the words of other parts, other list items or hidden settings. */
export function selectedText(state: ProjectState, target: SelectionTarget): Record<string, string> | undefined {
  const r = resolve(state, target);
  if (!r) return;
  const fields = textFields(r, target, selectedPartReach(r, target));
  return Object.fromEntries([...fields].map(([key, { value }]) => [key, value]));
}

const TOKEN_VALUE: JsonSchema = {
  type: 'object',
  properties: {
    token: { type: 'string', description: 'A site token such as space.lg or color.brand.' },
    alpha: {
      type: 'number',
      minimum: 0,
      maximum: 1,
      description:
        'color and background only: the color token at part strength, 0 to 1 (0.7 is 70%), for a see-through surface. Leave it out for full strength.'
    }
  },
  required: ['token'],
  additionalProperties: false
};

/** A core style property's value (#5306): what a small model is offered until it opens advanced_styles. */
export const CORE_STYLE_VALUE: JsonSchema = {
  anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }, TOKEN_VALUE, { type: 'null' }],
  description: 'A value, a token reference, or null to remove the override.'
};

export const STYLE_VALUE: JsonSchema = {
  anyOf: [
    { type: 'string' },
    { type: 'number' },
    { type: 'boolean' },
    TOKEN_VALUE,
    {
      type: 'object',
      properties: {
        layers: {
          type: 'array',
          maxItems: Math.max(MAX_FILTER_LAYERS, MAX_BACKGROUND_LAYERS),
          description:
            'filter: {kind, amount}; amount: blur a length, hue-rotate degrees, else 1=100%; drop-shadow: x, y, blur, color. backgroundImage: {type, ...}, top first.',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: [...FILTER_KINDS] },
              amount: { anyOf: [{ type: 'string' }, { type: 'number' }] },
              x: { type: 'string' },
              y: { type: 'string' },
              blur: { type: 'string' },
              hidden: { type: 'boolean' },
              type: { type: 'string', enum: [...LAYER_TYPES] },
              assetId: { type: 'string', description: 'A library image (search_assets).' },
              gradient: { type: 'string', description: 'One linear- or radial-gradient().' },
              color: { type: 'string' },
              size: { type: 'string', enum: [...BACKGROUND_SIZES], description: 'cover (default) crops to fill; tile repeats.' },
              tileSize: { type: 'integer', minimum: TILE_SIZE.min, maximum: TILE_SIZE.max, description: 'Tile width, px.' },
              position: { type: 'string', description: 'Focus "X% Y%".' },
              repeat: { type: 'string', enum: [...BACKGROUND_REPEATS] },
              attachment: { type: 'string', enum: [...BACKGROUND_ATTACHMENTS] },
              origin: { type: 'string', enum: [...BACKGROUND_BOXES] },
              clip: { type: 'string', enum: [...BACKGROUND_BOXES] }
            },
            additionalProperties: false
          }
        }
      },
      required: ['layers'],
      additionalProperties: false
    },
    {
      type: 'object',
      properties: {
        transforms: {
          type: 'array',
          maxItems: MAX_TRANSFORM_LAYERS,
          description: 'transform only, in order; z on all but skew.',
          items: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: [...TRANSFORM_KINDS] },
              x: { type: 'string' },
              y: { type: 'string' },
              z: { type: 'string' },
              hidden: { type: 'boolean' }
            },
            required: ['kind', 'x', 'y'],
            additionalProperties: false
          }
        },
        perspective: { type: 'string' }
      },
      required: ['transforms'],
      additionalProperties: false
    },
    {
      type: 'object',
      properties: {
        shadows: {
          type: 'array',
          maxItems: MAX_TEXT_SHADOWS,
          description: 'textShadow only, the first on top.',
          items: {
            type: 'object',
            properties: {
              x: { type: 'string' },
              y: { type: 'string' },
              blur: { type: 'string' },
              color: { type: 'string' },
              hidden: { type: 'boolean' }
            },
            required: ['x', 'y', 'blur', 'color'],
            additionalProperties: false
          }
        }
      },
      required: ['shadows'],
      additionalProperties: false
    },
    {
      type: 'object',
      properties: {
        transitions: {
          type: 'array',
          maxItems: MAX_TRANSITION_LAYERS,
          description: 'transition only.',
          items: {
            type: 'object',
            properties: {
              property: { type: 'string' },
              duration: { type: 'string' },
              delay: { type: 'string' },
              easing: { type: 'string' },
              hidden: { type: 'boolean' }
            },
            required: ['property', 'duration'],
            additionalProperties: false
          }
        }
      },
      required: ['transitions'],
      additionalProperties: false
    },
    { type: 'null' }
  ],
  description:
    'A value, a token reference, background layers (backgroundImage only), a filter list (filter only), a transform stack (transform only), text shadows (textShadow only), a transition list (transition only), or null to remove the override.'
};

type ListSchema = Extract<PropSchema, { type: 'list' }>;
type Shape = { lists: Array<{ key: string; description?: string }>; schema: JsonSchema };

/** Each list field's shapes by name, with the lists using each. Fields that differ only in their label are one shape. */
function listShapes(lists: Array<[string, ListSchema]>): Map<string, Shape[]> {
  const shapes = new Map<string, Shape[]>();
  for (const [key, s] of lists)
    for (const [name, schema] of Object.entries((propJsonSchema(s).items as JsonSchema).properties as Record<string, JsonSchema>)) {
      if (name === 'id') continue;
      const seen = shapes.get(name) ?? [];
      const shape = JSON.stringify({ ...schema, description: undefined });
      const entry = { key, ...(schema.description !== undefined ? { description: String(schema.description) } : {}) };
      const same = seen.find((x) => JSON.stringify({ ...x.schema, description: undefined }) === shape);
      if (same) same.lists.push(entry);
      else seen.push({ lists: [entry], schema });
      shapes.set(name, seen);
    }
  return shapes;
}

/** A shape's description, naming its lists when it is one of several or when they describe it differently. */
function describeShape(shape: Shape, name: string, alone: boolean): string | undefined {
  const descriptions = [...new Set(shape.lists.map((l) => l.description ?? name))];
  if (descriptions.length > 1) return shape.lists.map((l) => `When prop is "${l.key}": ${l.description ?? name}`).join('. ');
  return alone
    ? (shape.schema.description as string | undefined)
    : `When prop is ${shape.lists.map((l) => `"${l.key}"`).join(' or ')}: ${descriptions[0]}`;
}

/**
 * One closed object with the fields of every list; the app checks them against the list named by `prop`. A
 * name two lists use differently takes either list's shape, each labelled with its lists, rather than one
 * list's shape silently replacing the other's.
 */
function listFields(lists: Array<[string, ListSchema]>): Record<string, JsonSchema> {
  const fields: Record<string, JsonSchema> = {};
  for (const [name, seen] of listShapes(lists)) {
    const branches = seen.map((x) => {
      const description = describeShape(x, name, seen.length === 1);
      return { ...x.schema, ...(description !== undefined ? { description } : {}) };
    });
    fields[name] = branches.length === 1 ? branches[0] : { anyOf: branches };
  }
  return fields;
}

/**
 * Another list's shape for a field this list's check would quietly empty rather than refuse: a number for an
 * image, or an image or a list of choices for a link.
 */
function emptiedBy(field: PropSchema, v: unknown): string | null {
  if (field.type === 'image' && (typeof v === 'number' || typeof v === 'boolean' || Array.isArray(v)))
    return 'must be an image: an asset ID or { assetId, alt }';
  if (field.type === 'link' && !!v && typeof v === 'object' && (Array.isArray(v) || !('type' in v)))
    return 'must be a link: a route, a URL or { type, target }';
  return null;
}

/**
 * The tools for a selection, or null when they cannot cover it: inside a component's own definition (which has tools of
 * its own, see definition.ts), or on a layout element whose content lives in its children. `widened`: the user has let
 * the run change more than the selection, so a selected item no longer limits its styles.
 */
/** Whether the selected placement (or its selected part) can take a background image, which names a library image by ID. */
export function selectionTakesBackground(state: ProjectState, target: SelectionTarget | null): boolean {
  const r = target && !target.nested && target.owner.kind !== 'component' ? resolve(state, target) : null;
  if (!r?.def) return false;
  const list = placementStyleControls(r.def, target!.partId ?? 'root', codeTakesOverrides(r.def));
  return list === undefined || !!list?.includes('backgroundImage');
}

/**
 * Whether the selection is a container of a page that can move with the scroll (#5055, #5379): one drawn on the page
 * (scrollMotionPlaces: an ordinary container, or one inside a list or a placement's slot), that neither it nor anything
 * around it has locked. Only then does a run take node.setScrollMotion; the engine still checks a send (an entrance it
 * already has, or a slide where only rise, fade and scale play).
 */
export function selectionTakesScrollMotion(state: ProjectState, target: SelectionTarget | null | undefined): boolean {
  return selectionScrollMotionPlace(state, target) !== undefined;
}

/** Where the selected container of a page sits for scroll motion, when it can take any (see selectionTakesScrollMotion). */
export function selectionScrollMotionPlace(state: ProjectState, target: SelectionTarget | null | undefined): ScrollMotionPlace | undefined {
  // One item of a list picked in the canvas names the container every item is drawn from: its motion moves each of them.
  if (!target || target.nested || target.partId !== undefined || target.owner.kind !== 'page') return undefined;
  const r = resolve(state, { owner: target.owner, nodeId: target.nodeId });
  if (!r || r.node.kind !== 'element' || lockedAt(r.tree, r.node.id)) return undefined;
  return scrollMotionPlace('page', r.tree, r.node.id);
}

/**
 * Why a batch's scroll motion is refused, or null (#5055). It is the run's one selected container's alone: a run with
 * nothing selected, layers selected together, or a scope widened past the selection never takes it, nor does a batch
 * that sends anything else beside it (a copy into the container would carry the motion to a node nobody selected). A
 * motion is set only on a container that can take it; clearing is allowed on the selected one whatever its state. What
 * else is wrong with it (an entrance it already has) is the engine's to say.
 */
export function scrollMotionRefusal(
  ops: ReadonlyArray<{ type: string }>,
  state: ProjectState,
  target: SelectionTarget | null | undefined,
  /** The run is limited to its one selection: not widened, not several layers. */
  alone: boolean
): string | null {
  const sent = ops.filter((o) => o.type === 'node.setScrollMotion') as unknown as Array<{
    owner: OwnerRef;
    nodeId: string;
    motion: unknown;
  }>;
  if (!sent.length) return null;
  if (!alone || !target || target.nested || target.owner.kind !== 'page')
    return 'Scroll motion is set on a single selected container of a page: select the container first.';
  if (sent.length !== ops.length) return 'Send scroll motion on its own, without other operations in the batch.';
  if (!sent.every((o) => o.owner.kind === target.owner.kind && o.owner.id === target.owner.id && o.nodeId === target.nodeId))
    return 'Scroll motion is set on the selected container only.';
  return sent.some((o) => o.motion !== null) && !selectionTakesScrollMotion(state, target)
    ? 'The selection cannot move with the scroll: only an unlocked container drawn on the page can.'
    : null;
}

export function selectionTools(
  state: ProjectState,
  target: SelectionTarget | null,
  /**
   * `compact`: a small model's style tool, with the core properties and plain values alone until the run opens
   * advanced_styles (#5306), which keeps its window for the request.
   */
  opts: { widened?: boolean; compact?: boolean; simpleText?: boolean; selectionFields?: boolean } = {}
): ToolDefinition[] | null {
  if (!target || target.nested || target.owner.kind === 'component') return null;
  const r = resolve(state, target);
  // A layout element takes the general tools, as before it could be an interaction group: its content is its children.
  if (!r || r.node.kind === 'element' || !Object.keys(r.properties).length) return null;
  const tools: ToolDefinition[] = [];
  // A selected part offers only what it shows; its placement's variants change the whole section.
  // Widened, the run may change the whole placement: every part and property is offered again.
  const reach = opts.widened ? null : selectedPartReach(r, target);
  // A placement property shown in a repeated part shows in every item, not only the selected one.
  const placementWide = (k: string) => !!reach && reach.props.has(k) && !(target.itemId !== undefined && reach.repeated);
  const connected = r.node.kind === 'instance' ? r.node.listSources : undefined;
  const manual = (prop: string) => !Object.hasOwn(connected ?? {}, prop);
  const shown = Object.fromEntries(Object.entries(r.properties).filter(([k]) => manual(k) && (!reach || placementWide(k))));
  const text = opts.simpleText ? textFields(r, target, reach) : null;
  if (text?.size) {
    tools.push({
      name: 'set_selected_text',
      description: SELECTION_DESCRIPTIONS.set_selected_text,
      brief: SELECTION_BRIEFS.set_selected_text,
      parameters: {
        type: 'object',
        properties: { field: { type: 'string', enum: [...text.keys()] }, text: { type: 'string' } },
        required: ['field', 'text'],
        additionalProperties: false
      }
    });
  }
  const more = !text?.size || opts.selectionFields;
  const variants = r.def && !reach ? [...new Set(variantOptions(r.def).map((o) => o.id))] : [];
  const byAxis = r.def && !reach ? variantsJsonSchema(r.def, true) : null;
  // The anchor, entrance and form tool are the whole placement's (or element's), so a selected part never offers them.
  const own: Record<string, JsonSchema> = reach ? {} : placementFieldsSchema(placementFields(state, r.def, r.node), r.node);
  // An element's own data-* attributes (#5390), the whole list at once.
  if (!reach && DATA_ATTRIBUTE_KINDS.has(r.node.kind)) own.dataAttributes = DATA_ATTRIBUTES_SCHEMA;
  if (more && (Object.keys(shown).some((k) => !text?.has(k)) || variants.length || Object.keys(own).length))
    tools.push({
      name: 'update_selected_props',
      description: SELECTION_DESCRIPTIONS.update_selected_props,
      brief: Object.keys(own).length
        ? `${SELECTION_BRIEFS.update_selected_props} ${placementBrief(Object.keys(own))}`
        : SELECTION_BRIEFS.update_selected_props,
      parameters: {
        type: 'object',
        properties: {
          props: propsJsonSchema({ properties: shown }),
          ...(variants.length
            ? {
                variant: {
                  type: 'string',
                  enum: variants,
                  description: 'Visual variant: one option, on whichever axis has it. To set several axes, use variants.'
                }
              }
            : {}),
          ...(byAxis ? { variants: byAxis } : {}),
          ...own
        },
        additionalProperties: false
      }
    });
  // A computed list (a feed of posts) is filled from a collection's entries: it has no items to edit.
  const lists = Object.entries(r.properties).filter(
    ([k, s]) => s.type === 'list' && !s.feed && manual(k) && (!reach || placementWide(k) || reach.itemFields.has(k))
  ) as Array<[string, ListSchema]>;
  if (more && lists.length) {
    // A selected part within an item can change only its own fields. Inserting or removing the item changes
    // the other parts as well. The engine still checks the exact list and item on every call.
    const updateOnly = !!reach && lists.every(([k]) => !placementWide(k));
    const fields = listFields(
      lists.map(([k, list]) => {
        if (!reach || placementWide(k)) return [k, list];
        return [k, { ...list, fields: Object.fromEntries(Object.entries(list.fields).filter(([f]) => reach.itemFields.get(k)?.has(f))) }];
      })
    );
    tools.push({
      name: 'edit_selected_list',
      description: updateOnly ? 'Update fields shown in this part of a list item.' : SELECTION_DESCRIPTIONS.edit_selected_list,
      brief: updateOnly ? 'Update this part of a list item.' : SELECTION_BRIEFS.edit_selected_list,
      parameters: {
        type: 'object',
        properties: {
          prop: { type: 'string', enum: lists.map(([k]) => k) },
          action: { type: 'string', enum: updateOnly ? ['update'] : ['update', 'insert', 'remove', 'move'] },
          itemId:
            updateOnly && target.itemId
              ? { type: 'string', enum: [target.itemId] }
              : { type: 'string', description: 'The item to change.' },
          ...(!updateOnly
            ? { index: { type: 'integer', minimum: 0, description: 'Final position for insert or move, starting at 0.' } }
            : {}),
          fields: { type: 'object', properties: fields, additionalProperties: false }
        },
        required: updateOnly ? ['prop', 'action', 'fields', ...(target.itemId ? [] : ['itemId'])] : ['prop', 'action'],
        additionalProperties: false
      }
    });
  }
  const tables = Object.entries(shown).filter(([, s]) => s.type === 'table');
  if (more && tables.length && r.node.kind === 'instance')
    tools.push({
      name: 'edit_selected_table',
      description: SELECTION_DESCRIPTIONS.edit_selected_table,
      brief: SELECTION_BRIEFS.edit_selected_table,
      parameters: {
        type: 'object',
        properties: {
          prop: { type: 'string', enum: tables.map(([k]) => k) },
          action: { type: 'string', enum: [...SELECTION_TABLE_ACTIONS] },
          rowId: {
            type: 'string',
            description: 'The row to change: setCell, duplicateRow (the copy goes right after it), removeRow, moveRow, setRowKind.'
          },
          columnId: { type: 'string', description: 'The column to change: setCell, renameColumn, alignColumn, removeColumn, moveColumn.' },
          index: { type: 'integer', minimum: 0, description: 'Position for insert or move. Inserts default to the end.' },
          value: {
            type: 'string',
            maxLength: TABLE_LIMITS.cellSource,
            description:
              "setCell: the cell's text, one line with **bold**, *italic* and [label](/route/) links. renameColumn and insertColumn: the column's name. alignColumn: start, center or end (end for prices, times and other figures). setRowKind: heading (a group heading over the rows below it; words in one cell at most) or row."
          },
          cells: {
            type: 'array',
            maxItems: TABLE_LIMITS.columns,
            items: { type: 'string', maxLength: TABLE_LIMITS.cellSource },
            description: "insertRow: the new row's cells in column order, each in the same text form as setCell."
          }
        },
        required: ['prop', 'action'],
        additionalProperties: false
      }
    });
  const parts = r.def
    ? Object.keys(r.def.parts).filter(
        (p) => !reach || p === target.partId || reach.nodes.has(r.def!.parts[p].nodeId) || reach.parts?.has(p)
      )
    : [];
  const wider: ToolDefinition = {
    name: 'request_wider_scope',
    description: SELECTION_DESCRIPTIONS.request_wider_scope,
    brief: SELECTION_BRIEFS.request_wider_scope,
    parameters: {
      type: 'object',
      properties: { question: { type: 'string', maxLength: 300 } },
      required: ['question'],
      additionalProperties: false
    }
  };
  if (opts.compact && text?.size) {
    // One selected part needs no ID. On a whole placement a user can still ask for one part by name.
    tools.push({
      name: 'set_selected_style',
      description: SIMPLE_STYLE_HELP,
      brief: SIMPLE_STYLE_HELP,
      parameters: {
        type: 'object',
        properties: {
          ...(!reach && parts.length ? { partId: { type: 'string', enum: parts } } : {}),
          property: { type: 'string', enum: [...SIMPLE_STYLES] },
          value: { type: 'string', minLength: 1 }
        },
        required: ['property', 'value'],
        additionalProperties: false
      }
    });
    return [...tools, wider];
  }
  // Parts shown once per list item, which can be styled for one item alone.
  const perItem = r.def ? parts.filter((p) => repeatedPartList(r.def!, p)) : [];
  // With one item selected, its part is styled for that item alone unless the user widens the request.
  // A selected item limits a run to its own style until the user widens it: omitted, itemId is that item.
  const itemOnly = !!target.itemId && !!reach && !opts.widened;
  const selectedItem = target.itemId ? ` The selected item is "${target.itemId}".` : '';
  // The group states are offered only where a group can show them: the selection sits in one in its document, or one
  // in its design encloses a part it styles. Anywhere else they would only write rules nothing shows, and a small
  // model reads every name it is offered. A persisted group state is still accepted wherever it is stored.
  const placed = enclosingGroup(r.tree, target.nodeId) !== null;
  const lookups = new Map<string, (nodeId: string) => string | null>();
  const grouped = placed || (!!r.def && parts.some((p) => partInInteractionGroup(r.def, p, false, lookups)));
  // "selected" likewise, only on a component whose buttons can be chosen: a managed design that declares UI state, or
  // code that sets aria-selected, aria-pressed or aria-expanded.
  const selectable =
    r.def?.kind === 'managed'
      ? Object.keys(r.def.state ?? {}).length > 0
      : typeof r.def?.source === 'string' && SELECTABLE_CODE.test(r.def.source);
  const states = STYLE_STATES.filter((st) => (grouped || !isGroupStyleState(st)) && (selectable || st !== 'selected'));
  // The hover presets are offered only where one fits a part it can style: a small model reads every word it is given.
  const presetParts = r.node.kind === 'instance' ? (parts.length ? parts : ['root']) : [undefined];
  // And where one is set, however it stands now, so it can still be removed.
  const bucketsOf = (part: string | undefined) => {
    if (r.node.kind !== 'instance') return [r.node.kind === 'repeat' || r.node.kind === 'slot' ? undefined : r.node.styles];
    const id = part ?? 'root';
    const items = r.node.itemOverrides && Object.hasOwn(r.node.itemOverrides, id) ? (r.node.itemOverrides[id]?.items ?? {}) : {};
    const own = target.itemId === undefined ? Object.values(items) : Object.hasOwn(items, target.itemId) ? [items[target.itemId]] : [];
    return [r.node.overrides && Object.hasOwn(r.node.overrides, id) ? r.node.overrides[id] : undefined, ...own];
  };
  const presetBuckets = presetParts.flatMap(bucketsOf);
  const presets = HOVER_PRESETS.filter(
    (p) =>
      presetParts.some((part) => {
        const at = hoverPresetTarget(state.components, r.tree, r.node, part);
        return !!at && !hoverPresetProblem(p, at);
      }) || presetBuckets.some((b) => RESPONSIVE_SCOPES.some((sc) => hoverPresetMatch(b, p, sc) !== 'none'))
  );
  const compact = !!opts.compact;
  // A code component's parts' own variables (shared/part-variables.ts), set like a style of the part that declares them:
  // those that belong to the variant options the placement renders with.
  const chosen = r.def && r.node.kind === 'instance' ? photoVariants(state, r.def, r.node) : undefined;
  const variables = r.def ? parts.flatMap((p) => offeredVariables(r.def, p, chosen).map(([name, v]) => ({ part: p, name, v }))) : [];
  // And any variable the placement still sets that its part no longer declares, so a theme update's leftover can be
  // cleared (with null), as Project health asks. One its part declares for other options is kept, not offered.
  const stale = presetParts.flatMap((part) =>
    bucketsOf(part).flatMap((b) =>
      b && typeof b === 'object'
        ? Object.values(b).flatMap((sc) =>
            sc && typeof sc === 'object'
              ? Object.keys(sc).filter(
                  // An element declares none: every variable it holds is a leftover.
                  (k) => isVariableStyleKey(k) && !(r.node.kind === 'instance' && partVariable(r.def, part ?? 'root', k))
                )
              : []
          )
        : []
    )
  );
  const variableKeys = [...new Set([...variables.map((x) => x.name), ...stale])];
  tools.push({
    name: 'style_selected_element',
    description:
      (compact
        ? COMPACT_STYLE_DESCRIPTION_HEAD +
          (grouped ? COMPACT_STYLE_DESCRIPTION_GROUP_STATES : '') +
          COMPACT_STYLE_DESCRIPTION_TAIL +
          (presets.length ? ` ${hoverPresetHelp(presets)}` : '')
        : STYLE_DESCRIPTION_HEAD +
          (grouped ? STYLE_DESCRIPTION_GROUP_STATES : '') +
          STYLE_DESCRIPTION_TAIL +
          (presets.length ? ` ${hoverPresetHelp(presets)}` : '')) + (variables.length ? ` ${variablesHelp(variables)}` : ''),
    // itemId is offered only where a part repeats per item, and only there does the brief say how it is used.
    brief:
      (compact ? COMPACT_STYLE_BRIEF : SELECTION_BRIEFS.style_selected_element) +
      (perItem.length ? STYLE_ITEM_BRIEF : ' A repeated part is styled for every item; null clears a value.') +
      (presets.length
        ? ` hoverPreset {preset, on} applies or removes ${presets.join(' or ')} in one step, with styles [] and no state.`
        : '') +
      (variableKeys.length
        ? variablesBrief(
            variables,
            stale.some((k) => !variables.some((x) => x.name === k))
          )
        : ''),
    parameters: {
      type: 'object',
      properties: {
        ...(parts.length
          ? { partId: { type: 'string', enum: parts, description: `Part to style. Defaults to ${target.partId ?? 'root'}.` } }
          : {}),
        ...(perItem.length
          ? {
              itemId: {
                type: 'string',
                description: `Style only this list item (its stable ID), on a repeated part (${perItem.join(', ')}); the other items keep the shared style.${itemOnly ? ` Omitted, it is the selected item "${target.itemId}": styling every item needs request_wider_scope first.` : ` Omit to style every item.${selectedItem}`}`
              },
              resetItem: {
                type: 'boolean',
                description:
                  'With itemId: first return that item to the shared style at every size, clearing its own styles (with state, only its rule for that state at scope); then apply styles, which may be empty.'
              }
            }
          : {}),
        scope: { type: 'string', enum: [...STYLE_SCOPES], description: CONTAINER_SCOPE_HELP },
        state: {
          type: 'string',
          enum: states,
          // The tool's description says what each state is (the group states with them); only selected is said here.
          description: `${selectable ? 'Also selected (a chosen tab or an on toggle). ' : ''}Omit for the resting style.`
        },
        styles: {
          type: 'array',
          minItems: perItem.length || presets.length ? 0 : 1,
          maxItems: 12,
          items: {
            type: 'object',
            properties: compact
              ? { property: { type: 'string', enum: [...CORE_STYLE_PROPS, ...variableKeys] }, value: CORE_STYLE_VALUE }
              : { property: { type: 'string', enum: [...STYLE_PROPS.map((p) => p.id), ...variableKeys] }, value: STYLE_VALUE },
            required: ['property', 'value'],
            additionalProperties: false
          }
        },
        ...(presets.length ? { hoverPreset: hoverPresetParam(presets) } : {})
      },
      required: ['scope', 'styles'],
      additionalProperties: false
    }
  });
  tools.push(wider);
  return tools;
}

const noSelection = (): ToolOutcome => toolError('INVALID_ARGUMENT', 'Nothing is selected, or the selected element no longer exists.');

export async function applySelected(ops: EditOperation[], host: ToolHost, label: string, callId: string): Promise<ToolOutcome> {
  if (!ops.length) return { ok: true, content: { ok: true, revision: host.revision(), note: 'Nothing to change.' } };
  const res = await host.apply(ops, host.revision(), label, callId);
  if (!res.ok) return applyFailure(res);
  return {
    ok: true,
    mutated: true,
    ops,
    results: res.results,
    content: {
      ok: true,
      revision: res.revision,
      ...(res.results?.some((x) => (x as { itemId?: string }).itemId) ? { results: res.results } : {})
    }
  };
}

export async function runSelectionTool(
  name: keyof typeof SELECTION_ARGS,
  args: unknown,
  host: ToolHost,
  callId: string
): Promise<ToolOutcome> {
  if (name === 'request_wider_scope') {
    const a = args as z.infer<(typeof SELECTION_ARGS)['request_wider_scope']>;
    return { ok: true, content: answered(await host.ask(a.question, [], true), host) };
  }
  const target = host.selection?.() ?? null;
  const state = host.state();
  const r = target ? resolve(state, target) : null;
  if (!target || !r) return noSelection();
  const { owner, nodeId } = target;
  const note = 'Nothing was applied.';

  if (name === 'set_selected_style') {
    const { property, value, partId } = args as z.infer<typeof SELECTION_ARGS.set_selected_style>;
    if (partId && selectedPartReach(r, target) && partId !== target.partId)
      return fieldError([{ field: 'partId', message: 'omit partId to style the selected part' }], note);
    return runSelectionTool(
      'style_selected_element',
      {
        partId,
        scope: 'base',
        styles: [{ property, value: property === 'opacity' && Number.isFinite(Number(value)) ? Number(value) : value }]
      },
      host,
      callId
    );
  }

  if (name === 'set_selected_text') {
    const { field, text } = args as z.infer<typeof SELECTION_ARGS.set_selected_text>;
    const fields = textFields(r, target, selectedPartReach(r, target));
    const match = fields.get(field);
    if (!match)
      return fieldError(
        [{ field: 'field', message: `choose a text field on this selection: ${[...fields.keys()].join(', ') || 'none'}` }],
        note
      );
    if (match.value === text)
      return {
        ok: true,
        content: {
          changed: false,
          note: 'This field already has those words. If asked for a rewrite, send different text. Otherwise say no change was needed.'
        }
      };
    return match.itemField
      ? runSelectionTool(
          'edit_selected_list',
          { prop: match.prop, action: 'update', itemId: target.itemId, fields: { [match.itemField]: text } },
          host,
          callId
        )
      : runSelectionTool('update_selected_props', { props: { [match.prop]: text } }, host, callId);
  }

  if (name === 'update_selected_props') {
    const a = args as z.infer<(typeof SELECTION_ARGS)['update_selected_props']>;
    const issues: FieldIssue[] = [];
    const def: ComponentDefinition = r.def ?? ({ name: 'Element', properties: r.properties } as ComponentDefinition);
    // Checked against the element's own values, as the engine checks them: one sent back unchanged is kept.
    const { props, deferred } = checkProps(
      def,
      a.props ?? {},
      state,
      'props',
      issues,
      r.node.kind === 'instance' ? r.node.props : undefined
    );
    for (const prop of Object.keys(a.props ?? {})) {
      const hidden = connectedListIssue(r.node, prop, `props.${prop}`);
      if (hidden) issues.push(hidden);
    }
    // A selection edit cannot create pages, so a link must point at one that exists.
    for (const d of deferred)
      issues.push({
        field: `props.${d.prop}${d.itemIndex !== undefined ? `[${d.itemIndex}].${d.field}` : d.field !== undefined ? `.${d.field}` : ''}`,
        message: `no page uses the route ${d.route}`
      });
    let chosen: Record<string, string> | undefined;
    if (a.variant === undefined && a.variants === undefined) chosen = undefined;
    else if (!r.def) issues.push({ field: a.variant !== undefined ? 'variant' : 'variants', message: 'this element has no variants' });
    else {
      const found: FieldIssue[] = [];
      chosen = chooseVariants(r.def, a.variant, a.variants, '', found);
      // The selected element's own options are the only ones there are, so the message lists them.
      for (const i of found)
        issues.push(
          i.field === 'variant'
            ? { field: 'variant', message: `must be one of: ${[...new Set(variantOptions(r.def).map((o) => o.id))].join(', ') || 'none'}` }
            : i
        );
    }
    // A selected part shows none of them: they change the whole placement.
    const fields = placementFields(state, r.def, r.node);
    if (selectedPartReach(r, target))
      for (const f of fields.keys()) fields.set(f, `belongs to the whole ${r.def?.name ?? 'section'}, not the selected part`);
    const own = placementOps(owner, nodeId, a, fields, '', issues, r.node);
    if (a.dataAttributes !== undefined) {
      if (selectedPartReach(r, target) || !DATA_ATTRIBUTE_KINDS.has(r.node.kind))
        issues.push({
          field: 'dataAttributes',
          message: 'only a selected container, text, image, button, icon or divider has data attributes'
        });
      else {
        const value = dataAttributesArg(a.dataAttributes, 'dataAttributes', issues);
        if (value !== undefined) own.push({ type: 'node.setContent', owner, nodeId, field: 'dataAttributes', value });
      }
    }
    if (issues.length) return fieldError(issues, note);
    const ops: EditOperation[] = Object.entries(props).map(([prop, value]) =>
      r.node.kind === 'instance'
        ? { type: 'instance.setProp', owner, nodeId, prop, value }
        : { type: 'node.setContent', owner, nodeId, field: prop as ContentField, value }
    );
    // One choice per axis, so tone and layout sent together each keep the other.
    for (const [axis, variant] of Object.entries(chosen ?? {})) ops.push({ type: 'instance.setVariant', owner, nodeId, variant, axis });
    ops.push(...own);
    if (!ops.length) return toolError('INVALID_ARGUMENT', 'Send the property to change inside props, or a variant or placement setting.');
    return applySelected(ops, host, 'Edit selection', callId);
  }

  if (name === 'edit_selected_list') {
    const a = args as z.infer<(typeof SELECTION_ARGS)['edit_selected_list']>;
    const schema = Object.hasOwn(r.properties, a.prop) ? r.properties[a.prop] : undefined;
    if (r.node.kind !== 'instance' || schema?.type !== 'list')
      return fieldError([{ field: 'prop', message: `"${a.prop}" is not a list here` }], note);
    const hidden = connectedListIssue(r.node, a.prop, 'prop');
    if (hidden) return fieldError([hidden], note);
    if (schema.feed)
      return fieldError(
        [
          {
            field: 'prop',
            message: `"${a.prop}" fills itself from a collection's published entries; choose which with the collection, category, tag and count properties (or the entry property that pins one entry) instead`
          }
        ],
        note
      );
    // A placement without its own list shows (and edits) the definition's items.
    const own = r.node.props[a.prop];
    const items = (Array.isArray(own) ? own : own === undefined && Array.isArray(schema.default) ? schema.default : []) as Array<{
      id: string;
    }>;
    const selectedItem = target.itemId && items.some((i) => i.id === target.itemId) ? target.itemId : undefined;
    const itemId = a.itemId ?? selectedItem;
    const issues: FieldIssue[] = [];
    if (a.action !== 'insert' && !itemId)
      issues.push({ field: 'itemId', message: `required for ${a.action}. Items: ${items.map((i) => i.id).join(', ')}` });
    else if (a.action !== 'insert' && !items.some((i) => i.id === itemId))
      issues.push({ field: 'itemId', message: `no item "${itemId}". Items: ${items.map((i) => i.id).join(', ')}` });
    if (a.action === 'move' && a.index === undefined) issues.push({ field: 'index', message: 'required for move' });
    const last = a.action === 'move' ? items.length - 1 : items.length;
    if (a.index !== undefined && (a.action === 'move' || a.action === 'insert') && a.index > last)
      issues.push({ field: 'index', message: `use a position from 0 to ${last}. Index 0 is first` });
    let fields: Record<string, unknown> = {};
    if (a.action === 'update' || a.action === 'insert') {
      // A field another list shapes differently may come in that list's shape, which this list's own check
      // could quietly turn into an empty value.
      const lists = Object.entries(r.properties).filter(([, s]) => s.type === 'list' && !s.feed) as Array<[string, ListSchema]>;
      const misshapen = new Set<string>();
      for (const [name, seen] of listShapes(lists)) {
        if (seen.length < 2 || !Object.hasOwn(a.fields ?? {}, name) || !Object.hasOwn(schema.fields, name)) continue;
        const problem = emptiedBy(schema.fields[name], a.fields![name]);
        if (!problem) continue;
        misshapen.add(`fields.${name}`);
        issues.push({ field: `fields.${name}`, message: `${problem} for "${a.prop}"` });
      }
      // One item is checked here; the list's length rules are the engine's, against the real list.
      const list = {
        name: schema.label,
        properties: { [a.prop]: { ...schema, min: undefined, max: undefined } }
      } as unknown as ComponentDefinition;
      const fieldIssues: FieldIssue[] = [];
      // An update is checked against the item it changes, as the engine checks it: a field sent back unchanged is kept.
      const was = a.action === 'update' ? items.find((i) => i.id === itemId) : undefined;
      const sent = { ...(a.fields ?? {}), ...(was ? { id: was.id } : {}) };
      const checked = checkProps(list, { [a.prop]: [sent] }, state, 'fields', fieldIssues, was ? { [a.prop]: [was] } : undefined);
      for (const i of fieldIssues) {
        const field = i.field.replace(`fields.${a.prop}[0]`, 'fields');
        if (!misshapen.has(field)) issues.push({ field, message: i.message });
      }
      if (checked.deferred.length)
        issues.push({ field: `fields.${checked.deferred[0].field}`, message: `no page uses the route ${checked.deferred[0].route}` });
      const { id: _id, ...checkedFields } = (checked.props[a.prop] as Array<Record<string, unknown>>)?.[0] ?? {};
      fields = checkedFields;
      if (a.action === 'update' && !Object.keys(fields).length) issues.push({ field: 'fields', message: 'send the fields to change' });
    }
    if (issues.length) return fieldError(issues, note);
    if (a.action === 'move' && a.index !== undefined && items[a.index]?.id === itemId)
      return { ok: true, content: { changed: false, itemId, index: a.index, position: a.index + 1 } };
    const base = { owner, nodeId, prop: a.prop };
    const op: EditOperation =
      a.action === 'insert'
        ? { type: 'instance.listInsert', ...base, ...(a.index !== undefined ? { index: a.index } : {}), item: fields }
        : a.action === 'update'
          ? { type: 'instance.setProp', ...base, itemId: itemId!, value: fields }
          : a.action === 'remove'
            ? { type: 'instance.listRemove', ...base, itemId: itemId! }
            : { type: 'instance.listMove', ...base, itemId: itemId!, index: a.index! };
    const result = await applySelected([op], host, `Edit ${schema.label}`, callId);
    if (!result.ok || (a.action !== 'move' && a.action !== 'insert')) return result;
    const id = a.action === 'insert' ? (result.results?.[0] as { itemId?: string } | undefined)?.itemId : itemId;
    const saved = resolve(host.state(), target);
    if (!id || !saved?.def || saved.node.kind !== 'instance') return result;
    const index = placementItems(saved.def, saved.node, a.prop).findIndex((item) => item.id === id);
    return index < 0 ? result : { ...result, content: { ...result.content, itemId: id, index, position: index + 1 } };
  }

  if (name === 'edit_selected_table') {
    const a = args as z.infer<(typeof SELECTION_ARGS)['edit_selected_table']>;
    const schema = Object.hasOwn(r.properties, a.prop) ? r.properties[a.prop] : undefined;
    if (r.node.kind !== 'instance' || schema?.type !== 'table')
      return fieldError([{ field: 'prop', message: `"${a.prop}" is not a table here` }], note);
    // The engine checks the row and column against the table as it is when the step lands.
    const op: EditOperation = { type: 'instance.editTable', owner, nodeId, prop: a.prop, action: a.action };
    for (const k of ['rowId', 'columnId', 'index', 'value', 'cells'] as const) if (a[k] !== undefined) Object.assign(op, { [k]: a[k] });
    const res = await applySelected([op], host, `Edit ${schema.label}`, callId);
    // A new row or column's ID, for the next step that fills it in.
    const made = res.ok ? (res.results?.[0] as { rowId?: string; columnId?: string } | undefined) : undefined;
    return res.ok && (made?.rowId || made?.columnId) ? { ...res, content: { ...res.content, ...made } } : res;
  }

  const a = args as z.infer<(typeof SELECTION_ARGS)['style_selected_element']>;
  const perItem = r.node.kind === 'instance' && r.def ? Object.keys(r.def.parts).filter((p) => repeatedPartList(r.def!, p)) : [];
  // One item's style needs a repeated part: the one named, the selected one, or the only one there is.
  const partId =
    r.node.kind === 'instance' ? (a.partId ?? target.partId ?? (a.itemId && perItem.length === 1 ? perItem[0] : undefined)) : undefined;
  // While the run is limited to a selected item, a part shown for every item is styled for that item alone.
  if (
    a.itemId === undefined &&
    target.itemId !== undefined &&
    partId &&
    perItem.includes(partId) &&
    host.selectionLimited?.() !== false &&
    selectedPartReach(r, target)
  )
    a.itemId = target.itemId;
  if (r.node.kind !== 'instance' && a.partId) return fieldError([{ field: 'partId', message: 'this element has no parts' }], note);
  if (a.itemId !== undefined && (!partId || !perItem.includes(partId)))
    return fieldError(
      [
        {
          field: a.partId ? 'partId' : 'itemId',
          message: perItem.length
            ? `to style one item, name a repeated part: ${perItem.join(', ')}`
            : 'this element has no part repeated per item'
        }
      ],
      note
    );
  if (a.resetItem && a.itemId === undefined)
    return fieldError([{ field: 'itemId', message: 'resetItem needs the itemId of the item to return to the shared style' }], note);
  if (a.hoverPreset) {
    const mixed = a.styles.length ? 'styles' : a.state !== undefined ? 'state' : a.resetItem ? 'resetItem' : null;
    if (mixed)
      return fieldError([{ field: mixed, message: 'a hoverPreset is sent on its own: styles [], no state and no resetItem' }], note);
    if (partId && partId !== 'root' && !Object.hasOwn(r.def?.parts ?? {}, partId))
      return fieldError([{ field: 'partId', message: `must be one of: ${Object.keys(r.def?.parts ?? {}).join(', ')}` }], note);
    const { preset, on } = a.hoverPreset;
    const op: EditOperation = {
      type: 'node.setHoverPreset',
      owner,
      nodeId,
      ...(partId ? { partId } : {}),
      ...(a.itemId !== undefined ? { itemId: a.itemId } : {}),
      scope: a.scope,
      preset,
      on
    };
    return applySelected([op], host, `${on ? 'Apply' : 'Remove'} ${HOVER_PRESET_LABELS[preset].toLowerCase()}`, callId);
  }
  if (!a.styles.length && !a.resetItem)
    return fieldError([{ field: 'styles', message: 'send at least one style, or a hoverPreset' }], note);
  if (partId && partId !== 'root' && !Object.hasOwn(r.def?.parts ?? {}, partId))
    return fieldError([{ field: 'partId', message: `must be one of: ${Object.keys(r.def?.parts ?? {}).join(', ')}` }], note);
  const known = new Set(STYLE_PROPS.map((p) => p.id));
  const issues: FieldIssue[] = [];
  a.styles.forEach((s, i) => {
    // A variable the part declares is checked against its declaration where it is written (node.setStyle).
    if (isVariableStyleKey(s.property)) {
      // Cleared, one the part no longer declares is taken: node.setStyle lets a leftover go.
      if (s.value !== null && !partVariable(r.def, partId ?? 'root', s.property))
        issues.push({
          field: `styles[${i}].property`,
          message: `${partId && partId !== 'root' ? `part "${partId}"` : 'the root'} declares no variable ${s.property}`
        });
    } else if (!known.has(s.property)) issues.push({ field: `styles[${i}].property`, message: `unknown style property "${s.property}"` });
    else if (a.state !== undefined && s.value !== null && !isStateStyleProp(s.property, a.state))
      issues.push({ field: `styles[${i}].property`, message: stateStyleError(s.property, a.state)! });
  });
  if (issues.length) return fieldError(issues, note);
  const ops: EditOperation[] = a.styles.map((s) => ({
    type: 'node.setStyle',
    owner,
    nodeId,
    ...(partId ? { partId } : {}),
    ...(a.itemId !== undefined ? { itemId: a.itemId } : {}),
    scope: a.scope,
    ...(a.state ? { state: a.state } : {}),
    property: s.property,
    value: s.value
  }));
  // The reset and any new values are one batch: one change in history.
  if (a.resetItem)
    ops.unshift({
      type: 'node.resetStyles',
      owner,
      nodeId,
      partId,
      itemId: a.itemId,
      ...(a.state ? { scope: a.scope, state: a.state } : {})
    });
  return applySelected(
    ops,
    host,
    a.resetItem && !a.styles.length ? 'Reset one item to the shared style' : a.itemId !== undefined ? 'Style one item' : 'Style selection',
    callId
  );
}
