/**
 * What placements show from their definition without setting it (a property, a list item's field, a variant), kept
 * when a definition is replaced: by a theme switch (`theme.apply`) or a theme component update (`theme.refresh`).
 */
import {
  type PropSchema,
  type ProjectState,
  type InstanceNode,
  type ComponentDefinition,
  isBinding,
  isBindingRef,
  type VariantAxis,
  type ListConnection
} from '@shared/types';
import { axesOf } from '@shared/variants';
import { teaserFields } from '@shared/page-teasers';
import { EngineError } from './tree';
import { clone } from './install';
import { normalizeProp } from './values';
import { own } from './apply-helpers';
import { hasConditionalDefaults, propRuleState, UNKNOWN } from '@shared/prop-rules';
import { asType, normalizeConnection, rowFieldSchema, titleFills } from '@shared/collection-rows';
import { queryCollection } from '@shared/collection-query';

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isItem = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Whether the generator shows a schema's default for what a placement (or a list item) stores: nothing, null, or a
 * value of the wrong kind where `resolveValue` falls back (a boolean that is not one, a list that is not an array).
 */
function showsDefault(schema: PropSchema, has: boolean, v: unknown): boolean {
  if (!has || v == null) return true;
  if (schema.type === 'boolean') return typeof v !== 'boolean';
  if (schema.type === 'list') return !Array.isArray(v);
  return false;
}

/**
 * What each item field of a connected list shows on every row, as the generator builds them (connectedItems), by field
 * name: an entry field the map fills from, the entry's title for an unmapped title field whose default is sample copy,
 * nothing for any other field with sample copy, and otherwise the field's default. Worked out from the schemas alone,
 * whatever the collection holds. A collection only the page can tell (`$current`) is taken to have the mapped fields
 * and a title.
 */
function connectedFallbacks(state: ProjectState, schema: Extract<PropSchema, { type: 'list' }>, connection: ListConnection) {
  const collection = queryCollection(state, connection.query);
  const out: Record<string, unknown> = {};
  for (const [f, field] of Object.entries(schema.fields)) {
    const source = own(connection.fields ?? {}, f);
    out[f] =
      typeof source === 'string' && (!collection || rowFieldSchema(collection, source))
        ? { entry: source }
        : field.sampleDefault
          ? f === schema.titleField && (!collection || titleFills(collection, field))
            ? { entry: 'title' }
            : asType(field.type, undefined)
          : field.default;
  }
  return Object.fromEntries(Object.entries(out).sort(([x], [y]) => x.localeCompare(y)));
}

/**
 * The order to settle a definition's properties in: each after the ones `next`'s conditional defaults read, so a value
 * kept for a condition is in place before the default that follows it is compared.
 */
function settleOrder(was: ComponentDefinition, next: ComponentDefinition): string[] {
  const order: string[] = [];
  const seen = new Set<string>();
  const visit = (name: string) => {
    if (seen.has(name)) return;
    seen.add(name);
    const s = own(next.properties, name);
    for (const d of s && Array.isArray(s.conditionalDefaults) ? s.conditionalDefaults : [])
      if (isItem(d) && isItem(d.when) && 'prop' in d.when && typeof d.when.prop === 'string') visit(d.when.prop);
    if (own(was.properties, name)) order.push(name);
  };
  Object.keys(was.properties).forEach(visit);
  return order;
}

/**
 * The values a placement shows from `was` without setting them, wherever `next` would show something else: properties
 * it leaves unset (a conditional default as its condition reads for this placement), list item fields left empty, and
 * variant axes it has not chosen on. Each is written as `was` stores it (never resolved). An item field that follows
 * its linked page is left alone unless it is missing, where the old default decides whether it follows. A value `next`
 * cannot hold, a default only the site can decide that `next` decides differently, and an item field a list connected
 * to a collection shows from a changed default (nothing stored there reaches its rows) are conflicts, named for the
 * placement.
 */
export function inheritedValues(
  state: ProjectState,
  node: InstanceNode,
  was: ComponentDefinition,
  next: ComponentDefinition,
  label: string
) {
  const props: Record<string, unknown> = {};
  const variants: Record<string, string> = {};
  const conflicts: string[] = [];
  const check = (schema: PropSchema, value: unknown, what: string) => {
    try {
      // Stored as the old version has it, so a value only the editor would refuse to take in afresh still counts.
      normalizeProp(schema, value, state, `${label}: ${was.name} → ${what}`, value);
      return true;
    } catch (e) {
      conflicts.push(e instanceof EngineError ? e.message : `${label}: ${was.name} shows a “${what}” the new version cannot keep.`);
      return false;
    }
  };
  // Styles a placement keeps for items its inherited list does not show now wait for them; once the list is its own,
  // they would be dropped as styles of removed items.
  const waiting = (list: string, value: unknown) => {
    const rows = new Set((Array.isArray(value) ? value : []).map((it) => (isItem(it) ? it.id : undefined)));
    return Object.values(node.itemOverrides ?? {}).some((e) => e?.list === list && Object.keys(e.items ?? {}).some((id) => !rows.has(id)));
  };
  const waitingConflict = (list: string) =>
    `${label}: ${was.name} keeps styles for “${list}” items its list does not show now, which this change would drop.`;
  // Variants first: a conditional default may follow the option an axis shows.
  const nextAxes = new Map(axesOf(next));
  for (const [axis, a] of axesOf(was)) {
    const chosen = node.variants && Object.hasOwn(node.variants, axis) ? node.variants[axis] : undefined;
    // A bound axis is the placement's own; a code placement's choice naming no option passes nothing at all.
    if (isBindingRef(chosen) || (was.kind === 'code' && typeof chosen === 'string' && !Object.hasOwn(a.options, chosen))) continue;
    const now = nextAxes.get(axis);
    if (!now) continue;
    const pick = (x: VariantAxis) => (typeof chosen === 'string' && Object.hasOwn(x.options, chosen) ? chosen : x.default);
    const shown = pick(a);
    if (pick(now) !== shown && Object.hasOwn(now.options, shown)) variants[axis] = shown;
  }
  // What each version's conditional defaults show: the old as the placement stands, the new with what is kept so far.
  const before = propRuleState(was, { props: node.props, variants: node.variants });
  const after = () => propRuleState(next, { props: { ...node.props, ...props }, variants: { ...(node.variants ?? {}), ...variants } });
  for (const name of settleOrder(was, next)) {
    const schema = was.properties[name];
    const now = own(next.properties, name);
    if (!now || isBinding(node.props[name])) continue;
    // A list connected to a collection shows one row per entry, each field the map fills from the entry and every
    // other field from its definition, which nothing stored on the placement reaches: the rows must come out the same.
    const connection = schema.type === 'list' && now.type === 'list' ? normalizeConnection(own(node.listSources ?? {}, name)) : null;
    if (
      connection &&
      // A query that takes no entry shows no row at all.
      connection.query.limit !== 0 &&
      schema.type === 'list' &&
      now.type === 'list' &&
      !sameValue(connectedFallbacks(state, schema, connection), connectedFallbacks(state, now, connection))
    )
      conflicts.push(
        `${label}: ${was.name} shows the entries of its “${now.label}” list with values from defaults the new version changes.`
      );
    // A list that fills itself (a collection's entries) ignores what is stored, so nothing is kept for it.
    if (schema.type === 'list' && schema.feed) continue;
    const inherited = showsDefault(schema, Object.hasOwn(node.props, name), node.props[name]);
    let value = inherited ? schema.default : node.props[name];
    let nowDefault: unknown = now.default;
    // As the generator reads them, conditional defaults apply only where the placement stores nothing at all.
    if (!Object.hasOwn(node.props, name) && (hasConditionalDefaults(schema) || hasConditionalDefaults(now))) {
      value = before.defaultOf(name);
      nowDefault = after().defaultOf(name);
      if (value === UNKNOWN) {
        // Decided on the site from something only it knows: the same rules there still decide the same way.
        const rules = (s: PropSchema) => [s.default, s.conditionalDefaults ?? []];
        if (nowDefault !== UNKNOWN || !sameValue(rules(schema), rules(now)))
          conflicts.push(`${label}: ${was.name} shows a “${now.label}” the site decides, which the new version decides differently.`);
        continue;
      }
    }
    if (inherited && value !== undefined && !sameValue(value, nowDefault)) {
      if (!check(now, value, now.label)) continue;
      // Styles a placement keeps for items its inherited list does not show now wait for them; once the list is its
      // own, they would be dropped as styles of removed items.
      if (schema.type === 'list' && waiting(name, value)) {
        conflicts.push(waitingConflict(now.label));
        continue;
      }
      value = props[name] = clone(value);
    }
    // Item fields left empty show their field's default, which the new version may have changed too.
    if (schema.type !== 'list' || now.type !== 'list' || !Array.isArray(value)) continue;
    const follows = new Set(schema.pageTeaser ? teaserFields(schema.pageTeaser).map(([f]) => f) : []);
    const empty = (it: Record<string, unknown>, f: string, field: PropSchema) =>
      follows.has(f) ? !Object.hasOwn(it, f) : showsDefault(field, Object.hasOwn(it, f), it[f]);
    const fill = Object.entries(schema.fields).filter(([f, field]) => {
      const nf = own(now.fields, f);
      return (
        nf &&
        field.default !== undefined &&
        !sameValue(field.default, nf.default) &&
        value.some((it: unknown) => isItem(it) && empty(it, f, field))
      );
    });
    if (!fill.length || !fill.every(([f, field]) => check(now.fields[f], field.default, `${now.label} → ${now.fields[f].label}`))) continue;
    // An inherited list filled in becomes the placement's own, so styles waiting for its other items would go.
    if (!props[name] && inherited && waiting(name, value)) {
      conflicts.push(waitingConflict(now.label));
      continue;
    }
    const items = (props[name] ?? clone(value)) as unknown[];
    for (const it of items) if (isItem(it)) for (const [f, field] of fill) if (empty(it, f, field)) it[f] = clone(field.default);
    props[name] = items;
  }
  return { props, variants, conflicts };
}
