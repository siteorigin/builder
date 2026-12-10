/**
 * Small authoring helpers for catalogue component definitions.
 * The helpers only build plain static data; nothing here runs when a pack is loaded into a project. A pack starts
 * with `createPack`, whose helpers stamp every definition with the pack's ID, version and licence.
 */
import type {
  Bindable,
  Binding,
  BindingRef,
  ButtonAppearance,
  Comparison,
  Condition,
  ConditionValue,
  ComponentCategory,
  ElementAction,
  ComponentDefinition,
  ElementTag,
  GraphNode,
  IconPosition,
  ImageValue,
  LinkValue,
  ListItem,
  ListProp,
  ObjectProp,
  OverlayMode,
  PartDef,
  PropSchema,
  RichTextProp,
  ResponsiveStyles,
  ScalarPropSchema,
  SlotDef,
  StringProp,
  TableProp,
  RepeatFilter,
  StateAction,
  StateRef,
  StyleProps,
  TextTag,
  TokenGroup,
  StateEnter,
  UiStateSchema,
  VariantAxis
} from '@shared/types';
import { SCHEMA_VERSION, isBinding, parseStyleScopeKey } from '@shared/types';
import { toRichText, type RichListType } from '@shared/richtext';
import type { AuthoredPack, PackMeta } from './pack';

export const prop = (name: string): Binding => ({ $prop: name });
export const item = (name: string): Binding => ({ $item: name });
/** A read of the component's own UI state, for conditions and nested variant axes (`when: eq(uiState('tab'), 'pricing')`). */
export const uiState = (name: string): StateRef => ({ $state: name });
export const tok = (token: string) => ({ token });
/** A condition that holds when the bound value equals `value` (`when: eq(item('featured'), true)`). */
export const eq = (ref: BindingRef, value: ConditionValue): Comparison => ({ ref, eq: value });
/** A condition that holds when the bound value differs from `value`. */
export const ne = (ref: BindingRef, value: ConditionValue): Comparison => ({ ref, ne: value });

type NodeOpts = {
  styles?: ResponsiveStyles | StyleProps;
  when?: Condition;
  unless?: Condition;
  name?: string;
  anchor?: string;
  /** Containers and text a UI state shows: how they come into view as a visitor's click shows them. */
  stateEnter?: StateEnter;
};
/** Options of nodes that take an accessible name. */
type NamedOpts = NodeOpts & { ariaLabel?: Bindable<string> };

function normStyles(s?: ResponsiveStyles | StyleProps): ResponsiveStyles | undefined {
  if (!s) return undefined;
  const keys = Object.keys(s);
  if (keys.length && keys.every((k) => parseStyleScopeKey(k) !== null)) return s as ResponsiveStyles;
  return { base: s as StyleProps };
}

export class TreeBuilder {
  nodes: Record<string, GraphNode> = {};

  private add<T extends GraphNode>(node: T, opts?: NodeOpts): string {
    if (this.nodes[node.id]) throw new Error(`Duplicate node id ${node.id}`);
    const styles = normStyles(opts?.styles);
    const n = { ...node } as GraphNode;
    if (styles) n.styles = styles;
    if (opts?.when) n.when = opts.when;
    if (opts?.unless) n.unless = opts.unless;
    if (opts?.name) n.name = opts.name;
    if (opts?.anchor) n.anchor = opts.anchor;
    if (opts?.stateEnter && (n.kind === 'element' || n.kind === 'text')) n.stateEnter = opts.stateEnter;
    this.nodes[node.id] = n;
    return node.id;
  }

  /**
   * A container. With `link` the whole container is one link (a card), so nothing inside it may be interactive.
   * With `action` as well, clicking it does what the action says: nothing, open its image full size, or follow `link`.
   */
  el(
    id: string,
    tag: Bindable<ElementTag>,
    opts: NamedOpts & {
      collapseEmpty?: boolean;
      link?: Bindable<LinkValue>;
      action?: Bindable<ElementAction>;
      carousel?: true;
      overlay?: OverlayMode;
      interactionGroup?: true;
    },
    children: string[]
  ): string {
    return this.add(
      {
        id,
        kind: 'element',
        tag,
        children,
        ...(opts.collapseEmpty ? { collapseEmpty: true } : {}),
        ...(opts.carousel ? { carousel: true as const } : {}),
        ...(opts.interactionGroup ? { interactionGroup: true as const } : {}),
        ...(opts.overlay ? { overlay: opts.overlay } : {}),
        ...(opts.link !== undefined ? { link: opts.link } : {}),
        ...(opts.action !== undefined ? { action: opts.action } : {}),
        ...(opts.ariaLabel !== undefined ? { ariaLabel: opts.ariaLabel } : {})
      },
      opts
    );
  }
  /** Plain text. A bound tag takes an enum property whose options are all text tags, such as h1 and h2. */
  text(id: string, tag: Bindable<TextTag>, text: string | Binding, opts: NodeOpts & { datetime?: Bindable<string> } = {}): string {
    return this.add({ id, kind: 'text', tag, text, ...(opts.datetime !== undefined ? { datetime: opts.datetime } : {}) }, opts);
  }
  rich(id: string, text: string[] | Binding, opts: NodeOpts = {}): string {
    return this.add({ id, kind: 'text', tag: 'div', text: isBinding(text) ? text : toRichText(text), rich: true }, opts);
  }
  image(id: string, image: ImageValue | Binding, opts: NodeOpts & { fallbackAlt?: string | Binding } = {}): string {
    return this.add({ id, kind: 'image', image, ...(opts.fallbackAlt !== undefined ? { fallbackAlt: opts.fallbackAlt } : {}) }, opts);
  }
  /** A button or link, optionally with an icon beside its label (`iconPosition` start, the default, or end). */
  link(
    id: string,
    link: LinkValue | Binding,
    label: string | Binding,
    appearance: ButtonAppearance | Binding,
    opts: NamedOpts & { icon?: Bindable<string>; iconPosition?: Bindable<IconPosition>; stateAction?: StateAction } = {}
  ): string {
    return this.add(
      {
        id,
        kind: 'link',
        link,
        label,
        appearance,
        ...(opts.icon !== undefined ? { icon: opts.icon } : {}),
        ...(opts.iconPosition !== undefined ? { iconPosition: opts.iconPosition } : {}),
        ...(opts.ariaLabel !== undefined ? { ariaLabel: opts.ariaLabel } : {}),
        ...(opts.stateAction !== undefined ? { stateAction: opts.stateAction } : {})
      },
      opts
    );
  }
  /** An icon; decorative unless it has an accessible name. */
  icon(id: string, icon: string | Binding, opts: NamedOpts = {}): string {
    return this.add({ id, kind: 'icon', icon, ...(opts.ariaLabel !== undefined ? { ariaLabel: opts.ariaLabel } : {}) }, opts);
  }
  divider(id: string, opts: NodeOpts = {}): string {
    return this.add({ id, kind: 'divider' }, opts);
  }
  /** Items of a list property; `filter` adds category pills for them (RepeatNode.filter). */
  repeat(id: string, list: string, children: string[], opts: NodeOpts & { filter?: RepeatFilter } = {}): string {
    return this.add({ id, kind: 'repeat', list: { $prop: list }, children, ...(opts.filter ? { filter: opts.filter } : {}) }, opts);
  }
  /** Where a placement's content for `slot` shows; `fallback` shows there instead while a placement leaves it empty. */
  slot(id: string, slot: string, opts: NodeOpts & { fallback?: string[] } = {}): string {
    return this.add({ id, kind: 'slot', slot, ...(opts.fallback?.length ? { children: opts.fallback } : {}) }, opts);
  }
}

export interface ComponentSpec {
  componentId: string;
  name: string;
  description: string;
  category: ComponentCategory;
  tags: string[];
  icon: string;
  properties: Record<string, PropSchema>;
  parts: Record<string, PartDef>;
  variantAxes?: Record<string, VariantAxis>;
  slots?: Record<string, SlotDef>;
  /** UI state the design reads and its buttons change. */
  state?: Record<string, UiStateSchema>;
  build: (b: TreeBuilder) => string;
  examples?: ComponentDefinition['examples'];
  /** Offered to a small model's page tool only once the project has it (ComponentDefinition.fullListingOnly). */
  fullListingOnly?: true;
  /**
   * A block made to sit inside a layout (a column, a Bento cell, a component's slot) rather than stand as one of a
   * page's sections: Insert puts it into the selected layout like an element (ComponentDefinition.insertAs).
   */
  insertAs?: 'element';
}

/** The pack-bound helpers a pack's component modules are written with. */
export interface PackAuthor {
  readonly meta: PackMeta;
  /** The installed definition ID of one of this pack's components: `{pack}.{componentId}`. */
  definitionId(componentId: string): string;
  provenance(componentId: string): { pack: string; packVersion: string; componentId: string };
  /** A managed component of this pack, built from its spec. */
  managed(spec: ComponentSpec): ComponentDefinition;
  /** Another pack's definition, as this pack's own (an alternate implementation of the same contract). */
  adopt(def: ComponentDefinition): ComponentDefinition;
  /** The finished pack, with its components in catalogue order. */
  define(components: ComponentDefinition[]): AuthoredPack;
}

/**
 * Start a pack from its ID, version, licence, tokens, base CSS and fonts. Its components are written with the
 * helpers this returns, so every definition carries the pack's own identity.
 */
export function createPack(meta: PackMeta): PackAuthor {
  const definitionId = (componentId: string) => `${meta.id}.${componentId}`;
  const provenance = (componentId: string) => ({ pack: meta.id, packVersion: meta.version, componentId });
  return {
    meta,
    definitionId,
    provenance,
    managed(spec) {
      const b = new TreeBuilder();
      const rootId = spec.build(b);
      // Shared variant helpers may style nodes a particular component does not have; keep only real nodes.
      const variantAxes =
        spec.variantAxes &&
        Object.fromEntries(
          Object.entries(spec.variantAxes).map(([axis, a]) => [
            axis,
            {
              ...a,
              options: Object.fromEntries(
                Object.entries(a.options).map(([id, v]) => [
                  id,
                  v.styles ? { ...v, styles: Object.fromEntries(Object.entries(v.styles).filter(([nid]) => nid in b.nodes)) } : v
                ])
              )
            }
          ])
        );
      return {
        schemaVersion: SCHEMA_VERSION,
        id: definitionId(spec.componentId),
        componentId: spec.componentId,
        contractVersion: 1,
        kind: 'managed',
        owner: 'theme',
        name: spec.name,
        description: spec.description,
        category: spec.category,
        tags: spec.tags,
        icon: spec.icon,
        properties: spec.properties,
        parts: spec.parts,
        slots: spec.slots,
        variantAxes,
        ...(spec.state ? { state: spec.state } : {}),
        tree: { rootIds: [rootId], nodes: b.nodes },
        provenance: provenance(spec.componentId),
        license: meta.license,
        examples: spec.examples,
        ...(spec.fullListingOnly ? { fullListingOnly: true as const } : {}),
        ...(spec.insertAs ? { insertAs: spec.insertAs } : {})
      };
    },
    adopt(def) {
      // Spread keeps every key where it was, so the definition serializes in the same order as the original.
      const c = structuredClone(def);
      return {
        ...c,
        id: definitionId(def.componentId!),
        provenance: { ...c.provenance, ...provenance(def.componentId!) },
        license: meta.license
      };
    },
    define(components) {
      const seen = new Set<string>();
      for (const c of components) {
        if (c.id !== definitionId(c.componentId ?? '') || c.provenance?.pack !== meta.id || c.provenance?.packVersion !== meta.version)
          throw new Error(`${c.id} does not belong to pack ${meta.id}@${meta.version}.`);
        if (seen.has(c.id)) throw new Error(`Pack ${meta.id} lists ${c.id} twice.`);
        seen.add(c.id);
      }
      return { ...meta, components };
    }
  };
}

// ---------------------------------------------------------------------------
// Property helpers
// ---------------------------------------------------------------------------

/** A value authored with plain strings, with its rich text in the stored form. */
export function canonicalRich(schema: PropSchema, value: unknown): unknown {
  if (schema.type === 'richtext') return isBinding(value) ? value : toRichText(value, schema.plainAs);
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value) || isBinding(value)) return value;
    const out: Record<string, unknown> = { ...(value as Record<string, unknown>) };
    for (const [k, f] of Object.entries(schema.fields)) if (k in out) out[k] = canonicalRich(f, out[k]);
    return out;
  }
  if (schema.type !== 'list' || !Array.isArray(value)) return value;
  return value.map((it: Record<string, unknown>) => {
    const out = { ...it };
    for (const [k, f] of Object.entries(schema.fields)) if (k in out) out[k] = canonicalRich(f, out[k]);
    return out;
  });
}

export const P = {
  /**
   * Properties shown together under one heading in the Inspector (`...P.group('Actions', { primaryLabel, … })`).
   * Keeps their names and order; each schema records the group's title.
   */
  group: <T extends Record<string, PropSchema>>(title: string, props: T): T =>
    Object.fromEntries(Object.entries(props).map(([k, p]) => [k, { ...p, group: title }])) as T,
  /** The same property, required: the component cannot render without a value (see shared/required.ts). */
  required: <T extends PropSchema>(schema: T): T => ({ ...schema, required: true }),
  /** The same text or image property, which a live session's Copy Editor may change on a page (engine/copy-editor.ts). */
  copy: <T extends PropSchema>(schema: T): T => ({ ...schema, copyEditable: true }),
  /**
   * The same text, rich text, list or table property, its default marked as sample content: copy to replace or
   * knowingly keep before publishing, not a label ready to publish (shared/sample-defaults.ts). On a list it marks the
   * items the list starts with; on a field of a list or object, what the field holds in a new item or the object.
   */
  sample: <T extends StringProp | RichTextProp | ListProp | TableProp>(schema: T): T => ({ ...schema, sampleDefault: true }),
  str: (label: string, def: string, extra: Partial<StringProp> = {}): StringProp =>
    ({ type: 'string', label, default: def, ...extra }) as StringProp,
  text: (label: string, def: string): StringProp => ({ type: 'string', label, default: def, multiline: true }),
  rich: (label: string, def: string[], extra: { plainAs?: RichListType } = {}): RichTextProp => ({
    type: 'richtext',
    label,
    default: toRichText(def, extra.plainAs),
    ...extra
  }),
  bool: (label: string, def: boolean): ScalarPropSchema => ({ type: 'boolean', label, default: def }),
  num: (label: string, def: number, min?: number, max?: number): ScalarPropSchema => ({ type: 'number', label, default: def, min, max }),
  choice: (label: string, def: string, options: Array<[string, string]>): ScalarPropSchema => ({
    type: 'enum',
    label,
    default: def,
    options: options.map(([value, l]) => ({ value, label: l }))
  }),
  link: (label: string, def: Partial<LinkValue> = {}): ScalarPropSchema => ({
    type: 'link',
    label,
    default: { type: 'none', target: '', ...def }
  }),
  image: (label: string, alt = ''): ScalarPropSchema => ({ type: 'image', label, default: { assetId: null, alt } }),
  icon: (label: string, def: string): ScalarPropSchema => ({ type: 'icon', label, default: def }),
  choices: (label: string, extra: Partial<ScalarPropSchema> = {}): ScalarPropSchema =>
    ({ type: 'choices', label, default: [], ...extra }) as ScalarPropSchema,
  /** One of the site's tokens of `tokenGroup` (an accent color, a spacing step), starting as `def`. */
  token: (label: string, tokenGroup: TokenGroup, def: string, extra: { description?: string } = {}): ScalarPropSchema => ({
    type: 'token',
    label,
    tokenGroup,
    default: { token: def },
    ...extra
  }),
  /** A product or collection of the site's Shopify store, which each placement chooses. */
  shopify: (label: string, bindingKind: 'product' | 'collection', extra: { description?: string } = {}): ScalarPropSchema => ({
    type: 'shopify',
    label,
    bindingKind,
    default: null,
    ...extra
  }),
  /** Related single values kept together as one property, such as a button's label and link. */
  object: (label: string, fields: Record<string, ScalarPropSchema>, extra: { description?: string } = {}): ObjectProp => ({
    type: 'object',
    label,
    fields,
    default: Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, structuredClone(f.default)])),
    ...extra
  }),
  list: (
    label: string,
    itemLabel: string,
    fields: Record<string, ScalarPropSchema>,
    items: Array<Record<string, unknown>>,
    extra: Partial<ListProp> = {}
  ): ListProp => ({
    type: 'list',
    label,
    itemLabel,
    fields,
    default: items
      .map((it, i) => canonicalRich({ type: 'list', fields } as ListProp, [{ id: `item-${i + 1}`, ...it }]) as ListItem[])
      .flat(),
    max: 24,
    ...extra
  })
};

export const NO_LINK: LinkValue = { type: 'none', target: '' };
