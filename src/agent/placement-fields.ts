/**
 * What a placement or element keeps outside its component's properties: the anchor links jump to, how it enters as it
 * scrolls into view (which way a lift travels, and how long it waits), and a contact or signup form's WebMCP tool name
 * and description. The selection and page tools
 * take them beside `props` (a component may name a property "anchor" of its own) and compile each to the same
 * node.setContent operation the Inspector sends, so the engine checks them as it checks any edit.
 *
 * A list's staggered entrances (appearStagger) are not among them: only a repeat in a component's design takes one,
 * which neither tool reaches; upsert_managed_component sets it.
 */
import { z } from 'zod';
import {
  APPEAR_DELAYS,
  APPEAR_FROMS,
  APPEAR_PRESETS,
  STATE_ENTERS,
  TEXT_APPEAR_PRESETS,
  type ComponentDefinition,
  type GraphNode,
  type OwnerRef,
  type ProjectState,
  type PropSchema
} from '@shared/types';
import { isWebMcpForm, WEBMCP_DESCRIPTION_MAX, WEBMCP_TYPED_NAME_MAX } from '@shared/webmcp';
import type { EditOperation } from '@shared/ops';
import { anchorCapable, entranceCapable, entranceModifiers } from '@engine/tree';
import { wordsCapable } from '@engine/schema';
import { stateEnterOffered } from '@shared/ui-state';
import type { JsonSchema } from './propschema';
import type { FieldIssue } from './macros';

export const PLACEMENT_FIELDS = ['anchor', 'appear', 'appearFrom', 'appearDelay', 'webmcpToolName', 'webmcpToolDescription'] as const;
export type PlacementField = (typeof PLACEMENT_FIELDS)[number];

const APPEAR_CHOICES = ['', ...APPEAR_PRESETS, 'none'] as const;
/** A heading's: its words or its lines rise in one after another, or it simply shows. */
const TEXT_APPEAR_CHOICES = ['', ...TEXT_APPEAR_PRESETS] as const;
/** Which way a lift travels, and how many steps an entrance waits: "" follows the design's (else below, no wait). */
const FROM_CHOICES = ['', ...APPEAR_FROMS] as const;
const DELAY_CHOICES = ['', ...APPEAR_DELAYS.map(String)] as const;

const DESCRIPTIONS: Record<PlacementField, string> = {
  anchor: 'The #id links jump to, such as "pricing".',
  appear: 'Entrance on scroll; "none" turns the design\'s or the site\'s off.',
  appearFrom: 'A lift only: "below" rises into place, "above" comes down into it.',
  appearDelay: 'Steps its entrance waits ("1" to "3"), so a design\'s parts come in one after another.',
  webmcpToolName: 'What AI agents in visitors\' browsers call this form (WebMCP). "": the default.',
  webmcpToolDescription: 'What the form is for, as those agents are told. "": the default.'
};

/**
 * What a small model's brief says of the fields a tool offers: only those, since every byte of it is read before the
 * model answers. Empty when it offers none.
 */
export function placementBrief(offered: readonly string[]): string {
  const names = [
    ...(offered.includes('anchor') ? ['anchor'] : []),
    ...(offered.includes('appear') ? ['appear'] : []),
    ...(offered.includes('appearFrom') ? ['appearFrom'] : []),
    ...(offered.includes('appearDelay') ? ['appearDelay'] : []),
    ...(offered.some((f) => f.startsWith('webmcp')) ? ['the webmcp fields'] : [])
  ];
  return names.length ? `"" clears ${names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.at(-1)}` : names[0]}.` : '';
}

/**
 * The arguments as each tool parses them: any text, so a value out of range is reported at its field (and a page's
 * other sections are kept for a repair) rather than refused before the call is read.
 */
export const PLACEMENT_ARGS = {
  anchor: z.string().optional().describe(DESCRIPTIONS.anchor),
  appear: z.string().optional().describe(DESCRIPTIONS.appear),
  appearFrom: z.string().optional().describe(DESCRIPTIONS.appearFrom),
  // A number is taken as its digits, as a model may send one.
  appearDelay: z.union([z.string(), z.number()]).transform(String).optional().describe(DESCRIPTIONS.appearDelay),
  webmcpToolName: z.string().optional().describe(DESCRIPTIONS.webmcpToolName),
  webmcpToolDescription: z.string().optional().describe(DESCRIPTIONS.webmcpToolDescription)
};
export type PlacementArgs = Partial<Record<PlacementField, string>>;

const TEXT_APPEAR_SCHEMA: JsonSchema = {
  type: 'string',
  enum: [...TEXT_APPEAR_CHOICES],
  description:
    'A heading\'s entrance as it first scrolls into view: "words" brings its words in one after another; "lines" brings its lines up one after another, each rising out of its own line.'
};

const SCHEMAS: Record<PlacementField, JsonSchema> = {
  anchor: { type: 'string', description: DESCRIPTIONS.anchor },
  appear: { type: 'string', enum: [...APPEAR_CHOICES], description: DESCRIPTIONS.appear },
  appearFrom: { type: 'string', enum: [...FROM_CHOICES], description: DESCRIPTIONS.appearFrom },
  appearDelay: { type: 'string', enum: [...DELAY_CHOICES], description: DESCRIPTIONS.appearDelay },
  webmcpToolName: { type: 'string', maxLength: WEBMCP_TYPED_NAME_MAX, description: DESCRIPTIONS.webmcpToolName },
  webmcpToolDescription: { type: 'string', maxLength: WEBMCP_DESCRIPTION_MAX, description: DESCRIPTIONS.webmcpToolDescription }
};

/**
 * The fields a node can take, each with why another cannot: a placement's anchor and entrance reach the page only
 * when its design (or code) places them, and only a contact or signup form has a WebMCP tool. Any other element but
 * a repeat or a slot takes an anchor. `node` absent: a section about to be placed with `def`.
 */
export function placementFields(
  state: ProjectState,
  def: ComponentDefinition | undefined,
  node?: GraphNode
): Map<PlacementField, string | null> {
  const out = new Map<PlacementField, string | null>();
  if (node && node.kind !== 'instance') {
    const anchored = node.kind !== 'repeat' && node.kind !== 'slot';
    out.set('anchor', anchored ? null : 'a list or slot has no anchor');
    // A heading reveals its words or lines; one left behind when it stopped being a heading can still be cleared.
    const heading = node.kind === 'text' && (wordsCapable(def, node) || node.appear !== undefined);
    out.set(
      'appear',
      node.kind === 'element' || heading
        ? null
        : node.kind === 'image'
          ? "an image's entrance is one of its props (props.appear)"
          : 'only sections, containers and images have an entrance, and plain-text headings (h1 to h6)'
    );
    out.set('appearFrom', node.kind === 'element' ? null : 'only a section or container lifts, and chooses which way');
    // A delay left behind when a heading stopped being one can still be cleared.
    out.set(
      'appearDelay',
      node.kind === 'element' || node.kind === 'image' || heading || (node.kind === 'text' && node.appearDelay !== undefined)
        ? null
        : 'only sections, containers, images and plain-text headings (h1 to h6) have an entrance to delay'
    );
    for (const f of ['webmcpToolName', 'webmcpToolDescription'] as const) out.set(f, 'only a contact or signup form has a WebMCP tool');
    return out;
  }
  // One stored before its component changed can still be cleared, as the Inspector clears it.
  const placed = node?.kind === 'instance' ? node : undefined;
  out.set(
    'anchor',
    anchorCapable(state, def) || !!placed?.anchor
      ? null
      : "this section's component places no anchor (only sections built in the editor, or code that places id={so_id})"
  );
  out.set(
    'appear',
    entranceCapable(state, def) || placed?.appear !== undefined
      ? null
      : "this section's component places no entrance (only sections built in the editor, or code that places data-appear={so_appear})"
  );
  const takes = entranceModifiers(state, def);
  out.set(
    'appearFrom',
    takes.from || placed?.appearFrom !== undefined
      ? null
      : "this section's component places no lift direction (only sections built in the editor, or code that places data-appear-from={so_appear_from})"
  );
  out.set(
    'appearDelay',
    takes.delay || placed?.appearDelay !== undefined
      ? null
      : "this section's component places no delay (only sections built in the editor, or code that places data-appear-delay={so_appear_delay})"
  );
  const form = isWebMcpForm(def) ? null : 'only a contact or signup form has a WebMCP tool';
  out.set('webmcpToolName', form);
  out.set('webmcpToolDescription', form);
  return out;
}

const ENTRANCE_FIELDS = ['appear', 'appearFrom', 'appearDelay', 'stateEnter'] as const;
type EntranceField = (typeof ENTRANCE_FIELDS)[number];
const choice = (label: string, values: readonly string[]): PropSchema => ({
  type: 'enum',
  label,
  default: '',
  options: values.map((value) => ({ value, label: value }))
});

/**
 * A design node's entrance, its lift direction and its wait as content fields (`edit_definition_node`), where the node
 * takes each (see placementFields): the definition tools edit an existing design without the selection tool.
 */
export function entranceFields(
  state: ProjectState,
  def: ComponentDefinition | undefined,
  node: GraphNode
): Partial<Record<EntranceField, PropSchema>> {
  if (node.kind === 'instance') return {};
  const fields = placementFields(state, def, node);
  const out: Partial<Record<EntranceField, PropSchema>> = {};
  if (fields.get('appear') === null)
    out.appear =
      node.kind === 'text'
        ? choice('Entrance: "words" brings a heading\'s words in one after another, "lines" its lines; "" for none', TEXT_APPEAR_CHOICES)
        : choice(`Entrance on scroll: ${DESCRIPTIONS.appear} "" for none`, APPEAR_CHOICES);
  if (fields.get('appearFrom') === null) out.appearFrom = choice(`${DESCRIPTIONS.appearFrom} "" for below`, FROM_CHOICES);
  if (fields.get('appearDelay') === null) out.appearDelay = choice(`${DESCRIPTIONS.appearDelay} "" for none`, DELAY_CHOICES);
  // Content a UI state shows, as a visitor's click shows it (or one set already, which can always be cleared).
  if (def?.kind === 'managed' && stateEnterOffered(def, node))
    out.stateEnter = choice(
      'Entrance when its UI state shows it: "fade", or "lift" (fades in while it lifts into place); "" to show it at once',
      ['', ...STATE_ENTERS]
    );
  return out;
}

/** The value node.setContent takes for an entrance field sent as text: "" clears, and a wait is a number of steps. */
export function entranceValue(field: string, value: unknown): unknown {
  if (!(ENTRANCE_FIELDS as readonly string[]).includes(field) || typeof value !== 'string') return value;
  if (!value.trim()) return null;
  return field === 'appearDelay' ? Number(value) : value;
}

/** The JSON schema of the fields a node can take, for the selection tool, built for the one element selected. */
export function placementFieldsSchema(fields: Map<PlacementField, string | null>, node?: GraphNode): Record<string, JsonSchema> {
  return Object.fromEntries(
    PLACEMENT_FIELDS.filter((f) => fields.get(f) === null).map((f) => [
      f,
      f === 'appear' && node?.kind === 'text' ? TEXT_APPEAR_SCHEMA : SCHEMAS[f]
    ])
  );
}

/**
 * The page tool's `placements`: each section's fields by its index, one list for the whole call. A tool listing dozens
 * of sections, each typed by its component, would otherwise repeat them in every one, and a small model's window has
 * no room for that. What a section's component cannot take is refused by field when it is sent.
 */
export const PLACEMENT_LIST_SCHEMA: JsonSchema = {
  type: 'array',
  // Bare: the page tool's description and brief say what each is, once (a small model's window has little room).
  items: {
    type: 'object',
    properties: {
      index: { type: 'integer' },
      ...Object.fromEntries(
        PLACEMENT_FIELDS.map((f) => [
          f,
          f === 'appear'
            ? { type: 'string', enum: [...APPEAR_CHOICES] }
            : f === 'appearFrom'
              ? { type: 'string', enum: [...FROM_CHOICES] }
              : f === 'appearDelay'
                ? { type: 'string', enum: [...DELAY_CHOICES] }
                : { type: 'string' }
        ])
      )
    },
    required: ['index'],
    additionalProperties: false
  }
};

/** The same, as the page tool parses it. */
export const PLACEMENT_LIST = z.array(z.object({ index: z.number().int().min(0), ...PLACEMENT_ARGS }));

/**
 * The node.setContent operations the fields sent compile to, in a fixed order. A field the node cannot take is an
 * issue at `at` + its name; what the value must be (an anchor's form, a name's letters, one anchor per page) is the
 * engine's to check, as for an edit in the Inspector.
 */
export function placementOps(
  owner: OwnerRef,
  nodeId: string,
  sent: PlacementArgs,
  fields: Map<PlacementField, string | null>,
  at: string,
  issues: FieldIssue[],
  node?: GraphNode
): EditOperation[] {
  const heading = node?.kind === 'text';
  const ops: EditOperation[] = [];
  for (const field of PLACEMENT_FIELDS) {
    const v = sent[field];
    if (v === undefined) continue;
    const why = fields.get(field);
    // "" asks for nothing a node without the field could hold: a repair sends it to take back a field refused before.
    if (why && !v.trim()) continue;
    if (why) {
      issues.push({ field: `${at}${field}`, message: why });
      continue;
    }
    if (field === 'appear' && heading && !(TEXT_APPEAR_CHOICES as readonly string[]).includes(v)) {
      issues.push({ field: `${at}${field}`, message: `a heading's entrance is ${TEXT_APPEAR_PRESETS.join(', ')}, or "" for none` });
      continue;
    }
    if (field === 'appear' && !heading && !(APPEAR_CHOICES as readonly string[]).includes(v)) {
      issues.push({ field: `${at}${field}`, message: `must be one of ${APPEAR_PRESETS.join(', ')}, none, or "" for the design's own` });
      continue;
    }
    if (field === 'appearFrom' && !(FROM_CHOICES as readonly string[]).includes(v)) {
      issues.push({ field: `${at}${field}`, message: `a lift comes from ${APPEAR_FROMS.join(' or ')}, or "" for the design's own` });
      continue;
    }
    if (field === 'appearDelay' && !(DELAY_CHOICES as readonly string[]).includes(v.trim())) {
      issues.push({ field: `${at}${field}`, message: `a delay is ${APPEAR_DELAYS.join(', ')} steps, or "" for the design's own` });
      continue;
    }
    const value =
      field === 'appear' || field === 'appearFrom' ? v || null : field === 'appearDelay' ? (v.trim() ? Number(v) : null) : v.trim();
    ops.push({ type: 'node.setContent', owner, nodeId, field, value });
  }
  return ops;
}
