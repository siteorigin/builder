/**
 * Changing a placed component to another design in place (`instance.swapComponent`, #374): what of the placement's
 * content the new design has a place for, and what it would lose. The engine applies the plan; the Inspector shows
 * the same plan before the author confirms, so what it previews is what the change does.
 */
import { carriedVariables } from '@shared/part-variables';
import type {
  BindingRef,
  ComponentDefinition,
  InstanceNode,
  ItemStyles,
  ListConnection,
  ListItem,
  ListProp,
  NodeTree,
  OwnerRef,
  ProjectState,
  PropSchema,
  ResponsiveStyles,
  ScalarPropSchema
} from '@shared/types';
import { isBinding, isBindingRef, sameValueType } from '@shared/types';
import { spanRuns, toRichText, type RichText } from '@shared/richtext';
import { hasRequired, isEmptyPropValue } from '@shared/required';
import { repeatedPartList } from '@shared/item-styles';
import { newId } from '@shared/ids';
import { isWebMcpForm, toolOverrides } from '@shared/webmcp';
import { takesChoiceSources } from '@shared/form-choice-sources';
import { postsHiddenProps } from '@shared/posts-section';
import { catalogueComponent, siteTheme } from '@catalogue/index';
import { EngineError, anchorCapable, entranceCapable, entranceModifiers, findParent } from './tree';
import { clone } from './install';
import { normalizeProp, normalizeScalar } from './values';
import { slotAccepts, slotDecl, slotDeclProblem, slotFill, takesComponent } from './slots';
import { shownSlots } from './theme-updates';
import { connectionProblem, listDestinationProblem, queryCollectionOf } from './collection-sources';
import { formDestinationLookup } from './form-destinations';
import { fieldFitProblem, normalizeConnection, rowFieldSchema } from '@shared/collection-rows';

/** A property (or list field) whose content carries over, by its label in the old design and in the new. */
export interface SwapCarry {
  from: string;
  to: string;
  /** For a list: how many items carry over. */
  items?: number;
}

/** Content the new design has no place for, by its label in the old design, and why when a place exists but refuses it. */
export interface SwapLoss {
  label: string;
  reason?: string;
}

export interface SwapPlan {
  target: ComponentDefinition;
  /** The placement's properties in the new design: carried values, and the new design's defaults for the rest. */
  props: Record<string, unknown>;
  variants?: Record<string, string | BindingRef>;
  overrides?: Record<string, ResponsiveStyles>;
  itemOverrides?: Record<string, ItemStyles>;
  slots?: Record<string, string[]>;
  /** The collections its lists show, by the new design's list (#2199). */
  listSources?: Record<string, ListConnection>;
  /** Whether the placement's own entrance stays (a design built in the editor shows one, and code placing data-appear={so_appear}). */
  keepAppear: boolean;
  /** The anchor its old design gave it, which the placement now keeps itself so in-page links still find it. */
  anchor?: string;
  /** Where each value carried came from: the new design's property, or a list's item field (`items.value`), to the old one's. */
  sources: Map<string, string>;
  /** Content that carries over. */
  kept: SwapCarry[];
  /** Content that would be lost. The change is refused unless it is allowed to drop it. */
  dropped: SwapLoss[];
  /**
   * Style choices, styles and settings the new design has no place for, and the Posts section's Read more wording while
   * its cue is off, which the page does not show. They go without a refusal: the content the page shows stays.
   */
  restyled: string[];
  /** Why the change cannot be made at all. */
  problems: string[];
}

/**
 * Names that mean the same thing in different designs: a hero's heading is a card's title, its lead a section's
 * body, a grid's items a pricing table's plans. A property matches its own name first, then one of its group.
 */
const ALIAS_GROUPS: readonly (readonly string[])[] = [
  ['heading', 'title', 'name', 'question', 'headline'],
  ['lead', 'subheading', 'subtitle', 'description', 'body', 'text', 'copy', 'summary', 'answer', 'bio', 'quote', 'excerpt'],
  ['eyebrow', 'kicker', 'overline'],
  ['primaryLabel', 'actionLabel', 'ctaLabel', 'buttonLabel', 'linkLabel'],
  ['primaryLink', 'actionLink', 'ctaLink', 'buttonLink', 'link'],
  ['secondaryLabel'],
  ['secondaryLink'],
  ['image', 'portrait', 'photo', 'picture', 'logo', 'media'],
  [
    'items',
    'cards',
    'plans',
    'people',
    'members',
    'slides',
    'images',
    'logos',
    'features',
    'services',
    'steps',
    'entries',
    'tabs',
    'points'
  ]
];
const GROUP_OF = new Map(ALIAS_GROUPS.flatMap((g, i) => g.map((name) => [name.toLowerCase(), i] as const)));
/**
 * An item's caption is what the item says about itself, as a card's description: an item field only, since a
 * section's caption (under a video or a map) is not its lead.
 */
const ITEM_GROUP_OF = new Map([...GROUP_OF, ['caption', GROUP_OF.get('description')!]]);
/**
 * A text link beside a design's main action (Content with image's `linkLabel` beside its `actionLabel`) is its second
 * action, as a hero's secondary one. Alone (a card's only link), it is the main one.
 */
const SECONDARY: Readonly<Record<string, string>> = { linklabel: 'secondarylabel', link: 'secondarylink' };
/** Item field names that alone don't make two lists the same kind of thing: a tab's label is not a statistic's. */
const WEAK_FIELDS: ReadonlySet<string> = new Set(['label', 'caption']);

/** The alias group a property's name falls in, read with its design's other properties (`rec`) of the same kind. */
function groupIn(rec: Record<string, PropSchema>, name: string, items: boolean): number | undefined {
  const groups = items ? ITEM_GROUP_OF : GROUP_OF;
  const key = name.toLowerCase();
  const g = groups.get(key);
  const second = Object.hasOwn(SECONDARY, key) ? SECONDARY[key] : undefined;
  return second !== undefined &&
    Object.entries(rec).some(([o, s]) => o !== name && s.type === rec[name]?.type && groups.get(o.toLowerCase()) === g)
    ? groups.get(second)
    : g;
}

/** Kinds that hold what a visitor reads or follows. Yes/no, number, choice and token settings are design choices, not content. */
const CONTENT_TYPES: ReadonlySet<string> = new Set([
  'string',
  'richtext',
  'link',
  'image',
  'video',
  'audio',
  'icon',
  'choices',
  'shopify',
  'table',
  'list',
  'object'
]);

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined => (rec && Object.hasOwn(rec, key) ? rec[key] : undefined);

/** Whether a value holds something a visitor would miss if it went. */
export function hasContent(schema: PropSchema, v: unknown): boolean {
  if (v === undefined || v === null) return false;
  if (isBinding(v)) return true;
  switch (schema.type) {
    case 'string':
    case 'icon':
      return typeof v === 'string' ? v.trim() !== '' : typeof v === 'number';
    case 'richtext':
      return toRichText(v).some(
        (b) =>
          b.type === 'image' ||
          b.type === 'hr' ||
          spanRuns(b)
            .flat()
            .some((s) => s.text.trim() !== '')
      );
    case 'link': {
      const l = v as { type?: unknown; target?: unknown };
      return typeof l === 'object' && l.type !== 'none' && typeof l.target === 'string' && l.target.trim() !== '';
    }
    case 'image':
      return typeof v === 'object' && typeof (v as { assetId?: unknown }).assetId === 'string' && (v as { assetId: string }).assetId !== '';
    case 'video': {
      const o = (typeof v === 'object' ? v : {}) as { assetId?: unknown; url?: unknown };
      return (typeof o.assetId === 'string' && o.assetId !== '') || (typeof o.url === 'string' && o.url.trim() !== '');
    }
    case 'audio':
    case 'shopify':
      return !isEmptyPropValue(schema, v);
    case 'choices':
      return Array.isArray(v) && v.length > 0;
    case 'table': {
      const t = v as { rows?: unknown; columns?: unknown };
      return (Array.isArray(t.rows) && t.rows.length > 0) || (Array.isArray(t.columns) && t.columns.length > 0);
    }
    case 'list':
      return !schema.feed && Array.isArray(v) && v.length > 0;
    case 'object':
      return typeof v === 'object' && Object.entries(schema.fields).some(([k, f]) => hasContent(f, own(v as Record<string, unknown>, k)));
    default:
      return false;
  }
}

/** What a type alone does not say about the values it takes: a token's group, a Shopify property's kind. */
const within = (s: PropSchema): string => (s.type === 'token' ? s.tokenGroup : s.type === 'shopify' ? s.bindingKind : '');

/** Plain text and rich text stand in for each other; anything else only for its own kind (a token for its own group). */
function scalarFits(from: ScalarPropSchema | PropSchema, to: ScalarPropSchema | PropSchema): boolean {
  if (from.type === to.type) return sameValueType(from, to);
  return (from.type === 'string' && to.type === 'richtext') || (from.type === 'richtext' && to.type === 'string');
}

/**
 * Which field of `from` each field of `to` takes its value from: the same name first (where it plays the same part:
 * a card's only link is not a second action), then a name of the same alias group, each used once.
 */
function matchNames<S extends PropSchema>(
  from: Record<string, S>,
  to: Record<string, S>,
  fits: (a: S, b: S, sameName: boolean) => boolean,
  items: boolean
): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set<string>();
  for (const k of Object.keys(to)) {
    const f = own(from, k);
    if (f && groupIn(from, k, items) === groupIn(to, k, items) && fits(f, to[k], true)) {
      out.set(k, k);
      used.add(k);
    }
  }
  for (const k of Object.keys(to)) {
    const g = groupIn(to, k, items);
    if (out.has(k) || g === undefined) continue;
    const src = Object.keys(from).find((f) => !used.has(f) && groupIn(from, f, items) === g && fits(from[f], to[k], false));
    if (src === undefined) continue;
    out.set(k, src);
    used.add(src);
  }
  return out;
}

/**
 * Where the names leave exactly one table on each side, the old one goes to the new one: there is nowhere else for it
 * (#3445). With more on either side, which goes where would be a guess.
 */
function pairLoneTables(from: Record<string, PropSchema>, to: Record<string, PropSchema>, map: Map<string, string>): void {
  const taken = new Set(map.values());
  const left = Object.keys(from).filter((k) => from[k].type === 'table' && !taken.has(k));
  const open = Object.keys(to).filter((k) => to[k].type === 'table' && !map.has(k));
  if (left.length === 1 && open.length === 1) map.set(open[0], left[0]);
}

/**
 * Item fields of one list matched with another's: at least one field that holds content must match, and between lists
 * of different names one that says what the items are (a label or a caption alone does not).
 */
function listFields(from: ListProp, to: ListProp, sameName: boolean): Map<string, string> | null {
  if (from.feed || to.feed || !!from.pageTeaser !== !!to.pageTeaser) return null;
  const map = matchNames<ScalarPropSchema>(from.fields, to.fields, scalarFits, true);
  // Cards of pages show the linked page's own title while theirs is empty: only where both lists read the same fields so.
  if (
    from.pageTeaser &&
    to.pageTeaser &&
    (map.get(to.pageTeaser.link) !== from.pageTeaser.link || map.get(to.pageTeaser.title) !== from.pageTeaser.title)
  )
    return null;
  return [...map].some(
    ([k, f]) =>
      CONTENT_TYPES.has(to.fields[k].type) && (sameName || (!WEAK_FIELDS.has(k.toLowerCase()) && !WEAK_FIELDS.has(f.toLowerCase())))
  )
    ? map
    : null;
}

function propFits(from: PropSchema, to: PropSchema, sameName: boolean): boolean {
  if (from.type === 'list' || to.type === 'list')
    return from.type === 'list' && to.type === 'list' && listFields(from, to, sameName) !== null;
  if (from.type === 'object' || to.type === 'object') return sameShape(from, to);
  return scalarFits(from, to);
}

/**
 * A value connected to the enclosing design (`{ $prop }`, `{ $item }`, `{ $entry }`) stays connected only where the new
 * property is of exactly the same kind, items and all, so it reads what it read before.
 */
function sameShape(from: PropSchema, to: PropSchema): boolean {
  if (from.type !== to.type) return false;
  const fields = (f: Record<string, ScalarPropSchema>) =>
    JSON.stringify(
      Object.entries(f)
        .map(([k, x]) => [k, x.type, within(x)])
        .sort()
    );
  if ((from.type === 'list' && to.type === 'list') || (from.type === 'object' && to.type === 'object'))
    return fields(from.fields) === fields(to.fields);
  return sameValueType(from, to);
}

/**
 * A setting (a yes/no, a number, a choice) changed from its design's default, in words for the list of what a change
 * of design leaves behind: on or off, a choice by its label. Undefined for content, a connected value, or a default.
 */
function changedSetting(schema: PropSchema, v: unknown): string | undefined {
  if (CONTENT_TYPES.has(schema.type) || v === undefined || isBinding(v) || JSON.stringify(v) === JSON.stringify(schema.default ?? null))
    return undefined;
  const words =
    schema.type === 'boolean'
      ? v
        ? 'on'
        : 'off'
      : schema.type === 'enum'
        ? (schema.options.find((o) => o.value === v)?.label ?? String(v))
        : typeof v === 'object'
          ? JSON.stringify(v)
          : String(v);
  return `${schema.label}: ${words}`;
}

const reasonOf = (e: unknown) => (e instanceof EngineError || e instanceof Error ? e.message : String(e));

/** Rich text as plain text, when nothing but the words is in it (and only one paragraph, unless the text takes several). */
function plainFromRich(from: ScalarPropSchema, v: unknown, multiline: boolean): string | null {
  const blocks: RichText = toRichText(v, from.type === 'richtext' ? from.plainAs : undefined);
  if (!blocks.every((b) => b.type === 'p' && b.spans.every((s) => !s.strong && !s.em && !s.code && !s.link))) return null;
  const text = blocks.map((b) => ('spans' in b ? b.spans.map((s) => s.text).join('') : '')).join('\n\n');
  // One line of text keeps no line break, so a paragraph broken over lines (an address) has no plain form there.
  return !multiline && text.includes('\n') ? null : text;
}

/**
 * One value moved from a field of the old design to a field of the new: the same kind as it was, plain text as
 * literal paragraphs (nothing in it read as formatting), rich text as plain text when it has no formatting to lose.
 * Checked against the new field's rules; the error says why it does not fit.
 */
function carryScalar(
  state: ProjectState,
  from: ScalarPropSchema,
  to: ScalarPropSchema,
  v: unknown,
  label: string
): { value: unknown } | { reason: string } {
  if (isBinding(v)) return sameShape(from, to) ? { value: clone(v) } : { reason: 'it is connected to a property of a different kind' };
  let value: unknown = clone(v);
  if (from.type === 'string' && to.type === 'richtext') {
    const text = typeof v === 'string' ? v : String(v ?? '');
    value = text
      .split(/\n{2,}/)
      .filter((p) => p.trim())
      .map((p) => ({ type: 'p', spans: [{ text: p }] }));
  } else if (from.type === 'richtext' && to.type === 'string') {
    const plain = plainFromRich(from, v, !!to.multiline);
    if (plain === null) return { reason: 'its formatting, links or paragraphs would be lost in plain text' };
    value = plain;
  }
  try {
    // An empty value is never carried into one the new design requires: it starts from that design's default instead.
    const stored = from.type === to.type && !(to.required && isEmptyPropValue(to, v)) ? v : undefined;
    return { value: normalizeScalar(to, value, state, label, stored) };
  } catch (e) {
    return { reason: reasonOf(e) };
  }
}

/** The new design's starting value for a property no content went to. */
function freshDefault(schema: PropSchema): unknown {
  const v = clone(schema.default);
  return schema.type === 'list' && Array.isArray(v) ? (v as ListItem[]).map((it) => ({ ...it, id: newId('i') })) : v;
}

/**
 * What the placement holds for a property: its own value, or its design's default. Default list items keep their IDs,
 * as a placement's first list edit (and its item styles) keeps them.
 */
function effectiveValue(node: InstanceNode, key: string, schema: PropSchema): unknown {
  if (Object.hasOwn(node.props, key)) return node.props[key];
  return schema.type === 'list' && schema.feed ? [] : clone(schema.default);
}

/** The anchor a managed design gives its own root, which every placement of it renders: its root's, or the design that root places. */
function rootAnchor(state: ProjectState, def: ComponentDefinition | undefined, depth = 0): string | undefined {
  const root = def?.kind === 'managed' && def.tree && depth < 10 ? own(def.tree.nodes, def.tree.rootIds[0] ?? '') : undefined;
  if (root && typeof root.anchor === 'string' && root.anchor) return root.anchor;
  return root?.kind === 'instance' ? rootAnchor(state, own(state.components, root.definitionId), depth + 1) : undefined;
}

/**
 * The definition a swap to `target` would show: a project definition by its ID, or the active theme's catalogue
 * component, as installed or as it would be installed. Undefined when there is no such component.
 */
export function swapTarget(state: ProjectState, target: { componentId?: string; definitionId?: string }): ComponentDefinition | undefined {
  if (target.definitionId !== undefined) return own(state.components, target.definitionId);
  if (target.componentId === undefined) return undefined;
  const src = catalogueComponent(state, target.componentId);
  return src ? (own(state.components, src.id) ?? src) : undefined;
}

/**
 * The plan for showing `node` (a placement in `tree`, owned by `owner`) as `target` instead. Reads the project and
 * changes nothing.
 */
export function planSwap(state: ProjectState, owner: OwnerRef, tree: NodeTree, node: InstanceNode, target: ComponentDefinition): SwapPlan {
  const source = own(state.components, node.definitionId);
  const problems: string[] = [];
  const kept: SwapCarry[] = [];
  const dropped: SwapLoss[] = [];
  const restyled: string[] = [];
  const props: Record<string, unknown> = {};
  const sources = new Map<string, string>();
  const plan: SwapPlan = { target, props, sources, keepAppear: false, kept, dropped, restyled, problems };
  if (!source) {
    problems.push(`Its component "${node.definitionId}" is missing.`);
    return plan;
  }
  if (owner.kind === 'shell' || source.category === 'shell' || target.category === 'shell')
    problems.push('The shared header and footer keep their own design. Change sections on pages instead.');
  if (target.id === source.id) problems.push(`It already shows “${source.name}”.`);

  // Properties: each of the new design's takes the content of the old one it matches, or starts at its default.
  const sourceProps = Object.fromEntries(Object.entries(source.properties).filter(([, s]) => !(s.type === 'list' && s.feed)));
  const targetProps = Object.fromEntries(Object.entries(target.properties).filter(([, s]) => !(s.type === 'list' && s.feed)));
  const map = matchNames<PropSchema>(sourceProps, targetProps, propFits, false);
  pairLoneTables(sourceProps, targetProps, map);
  const carried = new Set<string>();
  /** Which list of the new design each list of the old one went to, for the styles of single items. */
  const listTo = new Map<string, string>();
  // What a project design's property starts at when nothing carries into it: its default, followed as it changes
  // (#2831), as on a new placement; a list gets its own copy of the default items.
  const startAt = (key: string, schema: PropSchema) => {
    if (target.owner === 'project' && schema.type !== 'list') delete props[key];
    else props[key] = freshDefault(schema);
  };
  for (const [key, schema] of Object.entries(target.properties)) {
    if (schema.type === 'list' && schema.feed) continue;
    const from = map.get(key);
    const fromSchema = from === undefined ? undefined : source.properties[from];
    if (from === undefined || !fromSchema) {
      startAt(key, schema);
      continue;
    }
    const v = effectiveValue(node, from, fromSchema);
    const label = `${target.name} → ${schema.label}`;
    const content = hasContent(fromSchema, v);
    if (isBinding(v)) {
      if (sameShape(fromSchema, schema)) {
        props[key] = clone(v);
        carried.add(from);
        kept.push({ from: fromSchema.label, to: schema.label });
      } else startAt(key, schema);
      continue;
    }
    if (fromSchema.type === 'list' && schema.type === 'list') {
      const fields = listFields(fromSchema, schema, from === key)!;
      const r = carryList(state, fromSchema, schema, fields, Array.isArray(v) ? (v as ListItem[]) : [], label);
      props[key] = r.items;
      carried.add(from);
      listTo.set(from, key);
      for (const [to, field] of fields) sources.set(`${key}.${to}`, `${from}.${field}`);
      if (r.carried) kept.push({ from: fromSchema.label, to: schema.label, items: r.carried });
      dropped.push(...r.dropped.map((d) => ({ ...d, label: `${fromSchema.label}${d.label ? ` → ${d.label}` : ''}` })));
      continue;
    }
    if (fromSchema.type === 'list' || schema.type === 'list') continue;
    let r: { value: unknown } | { reason: string };
    if (fromSchema.type === 'table' || fromSchema.type === 'object') {
      try {
        // Nothing empty is carried into a value the new design requires (it is refused, and the default taken).
        r = { value: normalizeProp(schema, clone(v), state, label, hasRequired(schema) ? undefined : v) };
      } catch (e) {
        r = { reason: reasonOf(e) };
      }
    } else r = carryScalar(state, fromSchema, schema as ScalarPropSchema, v, label);
    carried.add(from);
    if ('value' in r) {
      props[key] = r.value;
      sources.set(key, from);
      if (content) kept.push({ from: fromSchema.label, to: schema.label });
    } else {
      startAt(key, schema);
      const setting = changedSetting(fromSchema, v);
      if (content) dropped.push({ label: fromSchema.label, reason: r.reason });
      else if (setting) restyled.push(setting);
    }
  }
  // Words the Posts section keeps for a setting that is off (shared/posts-section.ts). Not every field a Content leaves
  // out: a form's saved destinations for other services are still the author's to lose (#2626).
  const unused = new Set(postsHiddenProps(source, node.props, node.variants));
  for (const [key, schema] of Object.entries(source.properties)) {
    if (carried.has(key)) continue;
    if (schema.type === 'list' && schema.feed) {
      // A list the site fills (a collection's posts) goes unless the new design fills one the same way.
      // Connected to a collection, it goes where the connection does (planListSources says when it cannot).
      const connected = !!node.listSources && typeof node.listSources === 'object' && Object.hasOwn(node.listSources, key);
      if (!connected && !Object.values(target.properties).some((t) => t.type === 'list' && t.feed === schema.feed))
        dropped.push({ label: schema.label, reason: "the new design does not fill it from the site's published posts" });
      continue;
    }
    const v = effectiveValue(node, key, schema);
    if (CONTENT_TYPES.has(schema.type) && unused.has(key) && !isBinding(v)) {
      // Words the page does not show go like a setting: said only when the author changed them from the design's.
      if (hasContent(schema, v) && JSON.stringify(v) !== JSON.stringify(schema.default ?? null))
        restyled.push(typeof v === 'string' ? `${schema.label}: ${v.trim()}` : schema.label);
      continue;
    }
    // A setting (a yes/no, a number, a choice) is the design's; one connected to the enclosing design is content.
    if (CONTENT_TYPES.has(schema.type) ? hasContent(schema, v) : isBinding(v)) dropped.push({ label: schema.label });
    else {
      // A setting changed from its default goes without a refusal, but said, so the author knows to set it again
      // (FAQ structured data turned off for drawers that hold no questions, #2202).
      const setting = changedSetting(schema, v);
      if (setting) restyled.push(setting);
    }
  }

  // Style choices the new design also offers stay chosen (a tone it has by the same name); the rest go.
  const variants: Record<string, string | BindingRef> = {};
  for (const [axis, v] of Object.entries(node.variants ?? {})) {
    const from = own(source.variantAxes, axis);
    const to = own(target.variantAxes, axis);
    const fits =
      typeof v === 'string'
        ? !!to && !!own(to.options, v)
        : isBindingRef(v) && !!to && !!from && Object.keys(from.options).every((o) => !!own(to.options, o));
    if (fits) variants[axis] = clone(v);
    else if (typeof v !== 'string' || v !== from?.default)
      restyled.push(`${from?.label ?? axis}: ${typeof v === 'string' ? (own(from?.options, v)?.label ?? v) : 'connected'}`);
  }
  // A choice left at the old design's default keeps that look where the new design defaults to another option.
  for (const [axis, from] of Object.entries(source.variantAxes ?? {})) {
    const to = own(target.variantAxes, axis);
    if (node.variants && Object.hasOwn(node.variants, axis)) continue;
    if (to && to.default !== from.default && own(to.options, from.default)) variants[axis] = from.default;
  }
  if (Object.keys(variants).length) plan.variants = variants;

  // Styles set on the whole section stay; styles on a part stay where the new design has a part of that name.
  const partLabel = (p: string) => own(source.parts, p)?.label ?? p;
  // A part's own variables go only to the same component's part declaring the same one: said where they do not.
  const carry = (part: string, styles: ResponsiveStyles) => {
    const { styles: kept, dropped } = carriedVariables(source, target, part, clone(styles));
    for (const label of dropped) restyled.push(`${label} of ${partLabel(part)}`);
    return kept;
  };
  for (const [part, styles] of Object.entries(node.overrides ?? {})) {
    if (part === 'root' || own(target.parts, part)) (plan.overrides ??= {})[part] = carry(part, styles);
    else restyled.push(`Styles of ${partLabel(part)}`);
  }
  for (const [part, entry] of Object.entries(node.itemOverrides ?? {})) {
    const list = entry && typeof entry === 'object' && typeof entry.list === 'string' ? listTo.get(entry.list) : undefined;
    const present = new Set(Array.isArray(props[list ?? '']) ? (props[list!] as ListItem[]).map((it) => it.id) : []);
    const items =
      list && entry.items && typeof entry.items === 'object'
        ? Object.fromEntries(Object.entries(entry.items).filter(([id]) => present.has(id)))
        : {};
    if (list && own(target.parts, part) && repeatedPartList(target, part) === list) {
      if (Object.keys(items).length)
        (plan.itemOverrides ??= {})[part] = {
          list,
          items: Object.fromEntries(Object.entries(items).map(([id, styles]) => [id, carry(part, styles)]))
        };
    } else restyled.push(`Styles of single ${partLabel(part)} items`);
  }

  // Content placed in its slots moves to the new design's slot of the same name, which must take all of it.
  const design = owner.kind === 'component' ? own(state.components, owner.id) : undefined;
  for (const [slot, ids] of Object.entries(node.slots ?? {})) {
    if (!Array.isArray(ids) || !ids.length) continue;
    const was = own(source.slots, slot)?.label ?? slot;
    const decl = own(target.slots, slot);
    if (!decl || slotDeclProblem(decl)) {
      problems.push(
        `“${target.name}” has no “${was}” slot for the ${ids.length === 1 ? 'element' : `${ids.length} elements`} in it. Move ${ids.length === 1 ? 'it' : 'them'} out first.`
      );
      continue;
    }
    const fill = slotFill(state, tree, ids, decl, design);
    if (fill.refused)
      problems.push(`The “${decl.label}” slot of “${target.name}” takes ${slotAccepts(decl, state)}, not ${fill.refused.what}.`);
    else if (decl.max !== undefined && fill.count > decl.max)
      problems.push(`The “${decl.label}” slot of “${target.name}” holds at most ${decl.max === 1 ? 'one item' : `${decl.max} items`}.`);
    (plan.slots ??= {})[slot] = [...ids];
  }
  // A design built in the editor may place the slot inside a list this placement leaves empty, which shows nothing:
  // refused where the old design showed that content.
  const shown =
    target.kind === 'managed' && target.tree && plan.slots
      ? shownSlots(target, { ...node, definitionId: target.id, props }, tree)
      : undefined;
  const wasShown = source.kind === 'managed' && source.tree ? shownSlots(source, node, tree) : undefined;
  for (const slot of Object.keys(plan.slots ?? {}))
    if (shown && !shown.has(slot) && (!wasShown || wasShown.has(slot)))
      problems.push(`“${target.name}” would not show the content in its “${own(target.slots, slot)?.label ?? slot}” slot here.`);
  // The slot it sits in must take the new design too.
  const at = findParent(tree, node.id);
  const parent = at?.parentId ? own(tree.nodes, at.parentId) : undefined;
  if (parent?.kind === 'instance' && at?.slot) {
    const decl = slotDecl(state, parent, at.slot);
    if (decl && !takesComponent(decl, target))
      problems.push(
        `The “${decl.label}” slot of “${own(state.components, parent.definitionId)?.name ?? 'its component'}” takes ${slotAccepts(decl, state)}, not “${target.name}” (a ${target.category} component).`
      );
  }

  // In-page links reach the section by its anchor, which a design built in the editor renders on its root and code
  // renders where it places `id={so_id}`; its entrance the same way, code placing it as `data-appear={so_appear}`.
  // A theme design not yet installed brings the theme's designs it places with it when it is.
  const designs = own(state.components, target.id)
    ? state
    : {
        ...state,
        components: { ...Object.fromEntries(siteTheme(state).components.map((c) => [c.id, c])), ...state.components }
      };
  const anchors = anchorCapable(designs, target);
  const anchor = node.anchor ?? rootAnchor(state, source);
  const targetAnchor = rootAnchor(designs, target);
  if (anchor && !anchors)
    problems.push(
      `“${target.name}” can’t take the anchor #${anchor} that in-page links use. Clear the anchor first, or pick another design.`
    );
  // The old design's anchor moves onto the placement, unless the new design gives its root one its own links go to.
  else if (!node.anchor && anchor && targetAnchor !== anchor) {
    if (targetAnchor)
      dropped.push({ label: `Anchor #${anchor}`, reason: `the new design gives the section its own anchor, #${targetAnchor}` });
    else plan.anchor = anchor;
  }
  const entrance = entranceCapable(designs, target);
  plan.keepAppear = entrance;
  const takes = entranceModifiers(designs, target);
  if ((node.appear && !entrance) || (node.appearFrom && !takes.from) || (node.appearDelay !== undefined && !takes.delay))
    restyled.push('Entrance');
  // A form's own tool name and description (WebMCP) go with it unless it becomes another form.
  const tool = toolOverrides(node);
  if ((tool.toolName || tool.toolDescription) && !isWebMcpForm(target))
    dropped.push({ label: 'Agent tool name and description', reason: 'only a contact or signup form is a tool for AI agents' });
  if (node.listSources && typeof node.listSources === 'object' && Object.keys(node.listSources).length)
    planListSources(state, owner, node, source, plan, listTo, designs);
  // Questions taking their choices from a collection lose it in a design whose code cannot take them.
  if (
    node.choiceSources &&
    typeof node.choiceSources === 'object' &&
    Object.keys(node.choiceSources).length &&
    (!takesChoiceSources(target) || isBinding(props.fields))
  )
    dropped.push({
      label: 'the collections its questions take their choices from',
      reason: 'the new design does not read choices from them'
    });
  return plan;
}

/**
 * A list shown from a collection (#2199) stays connected where its items go to a list of the new design, each item
 * field filled from the entry field that filled the field it came from; a list the site fills, connected, to the new
 * design's list filled the same way. A connection the new list cannot show (a field every item needs left unfilled)
 * goes, said, and the list shows its own items again.
 */
function planListSources(
  state: ProjectState,
  owner: OwnerRef,
  node: InstanceNode,
  source: ComponentDefinition,
  plan: SwapPlan,
  listTo: Map<string, string>,
  designs: ProjectState
): void {
  const { target, props } = plan;
  const withTarget: ProjectState = { ...designs, components: { ...designs.components, [target.id]: target } };
  const lookup = formDestinationLookup(withTarget);
  const planned: Record<string, ListConnection> = {};
  for (const [prop, raw] of Object.entries(node.listSources!)) {
    const fromSchema = own(source.properties, prop);
    const connection = normalizeConnection(raw);
    const name =
      (connection && (queryCollectionOf(state, owner, connection.query)?.settings.name ?? connection.query.collectionId)) || 'a collection';
    const label = `${fromSchema?.label ?? prop} from ${name}`;
    const lose = (reason: string) => plan.dropped.push({ label, reason });
    if (!connection || fromSchema?.type !== 'list') {
      lose('the connection cannot be read');
      continue;
    }
    // Its items' list; for a list the site fills, the new design's list of its name, then one filled the same way,
    // then one filled by hand that shows the same fields.
    const taken = new Set([...listTo.values(), ...Object.keys(planned)]);
    const free = Object.entries(target.properties).filter(([k, t]) => t.type === 'list' && !taken.has(k)) as Array<[string, ListProp]>;
    const showsFields = (t: ListProp) => matchNames<ScalarPropSchema>(fromSchema.fields, t.fields, scalarFits, true).size > 0;
    const to =
      listTo.get(prop) ??
      (fromSchema.feed
        ? (free.find(([k, t]) => k === prop && showsFields(t)) ??
            free.find(([, t]) => t.feed === fromSchema.feed) ??
            free.find(([, t]) => !t.feed && showsFields(t)))?.[0]
        : undefined);
    const toSchema = to === undefined ? undefined : own(target.properties, to);
    if (to === undefined || toSchema?.type !== 'list' || Object.hasOwn(planned, to)) {
      lose('the new design has no list to show the collection');
      continue;
    }
    const fieldMap =
      (listTo.has(prop) ? listFields(fromSchema, toSchema, prop === to) : null) ??
      matchNames<ScalarPropSchema>(fromSchema.fields, toSchema.fields, scalarFits, true);
    // An entry field the new item field cannot show (a choice it no longer offers) goes alone, the rest staying connected.
    const collection = queryCollectionOf(state, owner, connection.query);
    const fields: Record<string, string> = {};
    const usedFrom = new Set<string>();
    for (const [k, src] of fieldMap) {
      if (!Object.hasOwn(connection.fields, src)) continue;
      const entryField = collection ? rowFieldSchema(collection, connection.fields[src]) : undefined;
      if (entryField && fieldFitProblem(entryField, toSchema.fields[k])) continue;
      fields[k] = connection.fields[src];
      usedFrom.add(src);
    }
    const moved = normalizeConnection({ ...connection, fields })!;
    const candidate: InstanceNode = { ...node, definitionId: target.id, props, listSources: { ...planned, [to]: moved } };
    const problem = connectionProblem(withTarget, owner, candidate, to, moved) ?? listDestinationProblem(withTarget, candidate, to, lookup);
    if (problem) {
      lose(`“${target.name}” ${problem}`);
      continue;
    }
    planned[to] = moved;
    plan.kept.push({ from: label, to: `${toSchema.label} from ${name}` });
    for (const src of Object.keys(connection.fields))
      if (!usedFrom.has(src))
        plan.dropped.push({
          label: `${label} → ${own(fromSchema.fields, src)?.label ?? src}`,
          reason: `the new design’s ${toSchema.label} have no place for it`
        });
  }
  if (Object.keys(planned).length) plan.listSources = planned;
}

/** Each item of the old list as an item of the new: its ID kept, matched fields carried, the rest at their defaults. */
function carryList(
  state: ProjectState,
  from: ListProp,
  to: ListProp,
  fields: Map<string, string>,
  items: ListItem[],
  label: string
): { items: ListItem[]; carried: number; dropped: SwapLoss[] } {
  const dropped = new Map<string, SwapLoss>();
  const lose = (key: string, reason?: string) => {
    if (!dropped.has(key)) dropped.set(key, { label: key === '' ? '' : (from.fields[key]?.label ?? key), ...(reason ? { reason } : {}) });
  };
  const limit = to.max ?? Infinity;
  const kept = items.slice(0, limit);
  if (items.length > kept.length) {
    const over = items.length - kept.length;
    lose('', `${over === 1 ? 'one item' : `${over} items`} past the new limit of ${to.max}`);
  }
  const usedFrom = new Set(fields.values());
  const out: ListItem[] = kept.map((it) => {
    const item: ListItem = { id: typeof it?.id === 'string' && it.id ? it.id : newId('i') };
    for (const [k, f] of Object.entries(to.fields)) {
      const src = fields.get(k);
      const fromField = src === undefined ? undefined : from.fields[src];
      // A field an item never stored shows the old field's default, which is what carries.
      const raw = src !== undefined && fromField && it ? (Object.hasOwn(it, src) ? it[src] : clone(fromField.default)) : undefined;
      if (src === undefined || !fromField || raw === undefined) {
        item[k] = clone(f.default);
        continue;
      }
      const r = carryScalar(state, fromField, f, raw, `${label} → ${f.label}`);
      if ('value' in r) item[k] = r.value;
      else {
        item[k] = clone(f.default);
        if (hasContent(fromField, raw)) lose(src, r.reason);
      }
    }
    for (const [k, f] of Object.entries(from.fields))
      if (!usedFrom.has(k) && CONTENT_TYPES.has(f.type) && it && hasContent(f, Object.hasOwn(it, k) ? it[k] : f.default)) lose(k);
    return item;
  });
  // A list that needs more items than it was given (a required list needs one) starts the rest from its own defaults.
  const defaults = Array.isArray(to.default) ? to.default : [];
  const least = Math.max(to.min ?? 0, to.required ? 1 : 0);
  while (out.length < least) {
    const d = defaults[out.length % Math.max(defaults.length, 1)];
    out.push({
      ...(d ? clone(d) : Object.fromEntries(Object.entries(to.fields).map(([k, f]) => [k, clone(f.default)]))),
      id: newId('i')
    } as ListItem);
  }
  return { items: out, carried: kept.length, dropped: [...dropped.values()] };
}
