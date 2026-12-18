/** Instance property operations (`instance.*`). */
import { type OwnerRef, type ProjectState, type ComponentDefinition, type ListItem, type PropSchema, isBinding } from '@shared/types';
import { propRuleState } from '@shared/prop-rules';
import type { EditOperation, Op } from '@shared/ops';
import { newId } from '@shared/ids';
import { pruneChoiceSources } from './collection-sources';
import { itemLinkPairs, EngineError, fail } from './tree';
import { joinedLines, followText } from '@shared/contact-links';
import { releaseKept } from '@shared/site-name';
import { watchDetailKeeps, dropDetailKeeps } from './business-details';
import { placedItemId, clone, placedItemIndex } from './install';
import { linkCount, countsLinks } from '@shared/link-count';
import {
  normalizeLink,
  normalizeItem,
  itemPath,
  refuseTopLevelGrowth,
  normalizeProp,
  normalizePlacedProp,
  tableCell,
  requireValue
} from './values';
import { editTable } from './table';
import { settleFormKeys, formDefaults } from './form-keys';
import { namesFormFields, type FormField } from '@shared/form-contract';
import type { ApplyContext, OpResult } from './apply-types';
import { instanceTarget, listTarget, refuseBound, refuseFeed } from './apply-helpers';
import { writeSamplePrices } from './sample-prices';

// ---------------------------------------------------------------------------
// Instance properties
// ---------------------------------------------------------------------------

/** The key of one field of one list item, for the fields a batch sets itself. */
const itemFieldKey = (owner: OwnerRef, nodeId: string, prop: string, itemId: string, field: string) =>
  JSON.stringify([owner.kind, owner.id, nodeId, prop, itemId, field]);

/**
 * The list item fields a batch sets by name: a field edit, the fields of an item patch, and the fields of the
 * items a whole list carries. A link set this way is the caller's choice, whatever order the batch puts it in,
 * so an edit to its visible text in the same batch never moves it.
 */
export function explicitItemFields(ops: EditOperation[]): Set<string> {
  const out = new Set<string>();
  const row = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  for (const op of ops) {
    if (op.type !== 'instance.setProp') continue;
    const add = (itemId: string, fields: string[]) => fields.forEach((f) => out.add(itemFieldKey(op.owner, op.nodeId, op.prop, itemId, f)));
    if (op.itemId && op.field) add(op.itemId, [op.field]);
    else if (op.itemId && row(op.value)) add(op.itemId, Object.keys(op.value));
    else if (!op.itemId && Array.isArray(op.value))
      for (const it of op.value) if (row(it) && typeof it.id === 'string') add(it.id, Object.keys(it));
  }
  return out;
}

/**
 * Keep an item's email or phone link with the visible text an edit changed (`sent` holds the fields the edit
 * names): when the old text showed what the link opens and the new text is an address or number too, the link
 * opens the new one. A deliberate label ("Call reception"), a link the edit sets itself, and a pair that already
 * disagreed stay as they are. Returns the link fields that moved.
 */
function followItemLinks(
  state: ProjectState,
  def: ComponentDefinition,
  op: Op<'instance.setProp'>,
  before: ListItem,
  next: ListItem,
  sent: Record<string, unknown>,
  ctx: ApplyContext
): string[] {
  const moved: string[] = [];
  const pairs = itemLinkPairs(def, op.prop);
  if (!pairs.length) return moved;
  // The batch may name the item by its own ID or by the ID of the default it was copied from (see placedItemIndex).
  const schema = def.properties[op.prop];
  const defaults = schema?.type === 'list' && Array.isArray(schema.default) ? (schema.default as unknown[]) : [];
  const copiedFrom = defaults.flatMap((d) =>
    d &&
    typeof d === 'object' &&
    typeof (d as ListItem).id === 'string' &&
    placedItemId(op.owner, op.nodeId, (d as ListItem).id) === before.id
      ? [(d as ListItem).id]
      : []
  );
  const names = [before.id, ...(op.itemId ? [op.itemId] : []), ...copiedFrom];
  for (const { text, link } of pairs) {
    const explicit = names.some((id) => ctx.explicitItemFields?.has(itemFieldKey(op.owner, op.nodeId, op.prop, id, link)));
    if (!Object.hasOwn(sent, text) || Object.hasOwn(sent, link) || explicit) continue;
    // Lines that are each a number are a list, even once a one-line field joins them.
    const to = joinedLines(sent[text]) === null ? null : followText(before[text], next[text], before[link]);
    if (!to) continue;
    try {
      next[link] = normalizeLink(to, state, `${def.name} → ${link}`);
    } catch (e) {
      // A link that cannot carry the new text (an old subject this version refuses) stays as it was.
      if (e instanceof EngineError) continue;
      throw e;
    }
    moved.push(link);
  }
  return moved;
}

/** What countedLinks reads of a property's schema: its type, and a list item's or an object's fields. */
type LinkShape = { type: string; fields?: Record<string, { type: string }> };

/** Where a value is: a list's item by its ID, so a moved item is where it was. */
const placeOf = (x: unknown, i: number): string =>
  typeof (x as { id?: unknown } | null)?.id === 'string' ? (x as { id: string }).id : String(i);

/**
 * The counted links in a property's value, as they are stored, each by where it is, as its schema says: `L` for a link
 * field, `T` for a link on words (rich text, a table's cells).
 */
function countedLinks(schema: LinkShape, v: unknown, at = '', out = new Map<string, string>()): Map<string, string> {
  const fields = (x: unknown, here: string) => {
    if (x && typeof x === 'object' && !Array.isArray(x))
      for (const [k, f] of Object.entries(schema.fields ?? {})) countedLinks(f, (x as Record<string, unknown>)[k], `${here}.${k}`, out);
  };
  if (schema.type === 'link') {
    if (linkCount(v)) out.set(`L${at}`, JSON.stringify(v));
  } else if (schema.type === 'object') fields(v, at);
  else if (schema.type === 'list') {
    if (Array.isArray(v)) v.forEach((x, i) => fields(x, `${at}/${placeOf(x, i)}`));
  } else if (schema.type === 'richtext' || schema.type === 'table') wordLinks(v, at, out);
  return out;
}

function wordLinks(v: unknown, at: string, out: Map<string, string>): void {
  if (Array.isArray(v)) v.forEach((x, i) => wordLinks(x, `${at}/${placeOf(x, i)}`, out));
  else if (v && typeof v === 'object') {
    if (linkCount(v)) out.set(`T${at}`, JSON.stringify(v));
    else for (const [k, x] of Object.entries(v)) wordLinks(x, `${at}.${k}`, out);
  }
}

/**
 * A component whose own code draws its links without the attribute that counts them (countsLinks) has no click to
 * count: a count an edit brings to one of its links is refused, saying so, rather than stored to do nothing (#3614).
 */
function refuseUncounted(def: ComponentDefinition, schema: LinkShape, before: unknown, after: unknown, label: string): void {
  const fields = countsLinks(def);
  const text = countsLinks(def, true);
  if (fields && text) return;
  const had = countedLinks(schema, before);
  if ([...countedLinks(schema, after)].some(([at, l]) => had.get(at) !== l && !(at.startsWith('T') ? text : fields)))
    fail(`${label}: ${def.name} draws its own links, so a click on one cannot be counted yet. Send the link without count.`);
}

export function instanceSetProp(state: ProjectState, op: Op<'instance.setProp'>, ctx: ApplyContext = {}): OpResult {
  if (op.samplePrices !== undefined && (op.itemId !== undefined || op.field !== undefined))
    fail('samplePrices goes with a write of the whole property, without itemId or field.');
  const result = setProp(state, op, ctx);
  // Its placeholder prices (#3961): those the write names, or else those whose text it left as it was.
  const { node, def } = instanceTarget(state, op.owner, op.nodeId);
  writeSamplePrices(node, def, new Set([op.prop]), op.samplePrices);
  return result;
}

function setProp(state: ProjectState, op: Op<'instance.setProp'>, ctx: ApplyContext): OpResult {
  const { node, def } = instanceTarget(state, op.owner, op.nodeId);
  const schema = def.properties[op.prop];
  if (!schema) fail(`"${def.name}" has no property "${op.prop}". Properties: ${Object.keys(def.properties).join(', ')}.`);
  refuseBound(state, op.owner, node.props[op.prop], schema.label);
  // What the edit changes of a value kept through changes of the site's details is the author's again (#1368).
  const settleKeeps = watchDetailKeeps(node, op.prop, Object.hasOwn(node.props, op.prop) ? node.props[op.prop] : schema.default, schema);
  if (op.itemId) {
    if (schema.type !== 'list') fail(`"${op.prop}" is not a list.`);
    refuseFeed(schema);
    // A placement without its own list shows the definition's items, so an edit to one of them starts from those.
    const own = node.props[op.prop];
    const list = (Array.isArray(own) ? own : clone(schema.default)) as Array<ListItem>;
    const idx = placedItemIndex(list, op.owner, node.id, op.itemId);
    if (idx < 0) fail(`Item "${op.itemId}" not found in ${schema.label}.`);
    const before = list[idx];
    let next: ListItem;
    let sent: Record<string, unknown>;
    if (op.field) {
      const f = schema.fields[op.field];
      if (!f) fail(`${schema.itemLabel} has no field "${op.field}". Fields: ${Object.keys(schema.fields).join(', ')}.`);
      next = normalizeItem(
        schema,
        { ...before, [op.field]: op.value },
        state,
        itemPath(schema, `${def.name} → ${schema.label}`, idx),
        { id: before.id } as never,
        before
      );
      sent = { [op.field]: op.value };
    } else {
      if (!op.value || typeof op.value !== 'object' || Array.isArray(op.value))
        fail(`${schema.itemLabel}: send the item's fields as an object, or name one field.`);
      next = normalizeItem(
        schema,
        op.value as Record<string, unknown>,
        state,
        itemPath(schema, `${def.name} → ${schema.label}`, idx),
        before,
        before
      );
      sent = op.value && typeof op.value === 'object' && !Array.isArray(op.value) ? (op.value as Record<string, unknown>) : {};
    }
    refuseUncounted(def, { type: 'object', fields: schema.fields }, before, next, `${def.name} → ${schema.label}`);
    const followed = followItemLinks(state, def, op, before, next, sent, ctx);
    const was = [...list];
    list[idx] = next;
    // Turning off "show under the link above" puts a link at the menu's top level.
    refuseTopLevelGrowth(schema, was, list, `${def.name} → ${schema.label}`);
    node.props[op.prop] = [...list];
    settleKeeps(node.props[op.prop]);
    return followed.length ? { followed } : {};
  }
  if (op.field !== undefined) {
    // One field of an object: the rest keep what the placement shows now (its own value, or the definition's).
    if (schema.type !== 'object') fail(`"${op.prop}" is not an object or a list; leave out field.`);
    if (!Object.hasOwn(schema.fields, op.field))
      fail(`${schema.label} has no field "${op.field}". Fields: ${Object.keys(schema.fields).join(', ')}.`);
    const own = node.props[op.prop];
    if (isBinding(own)) fail(`${schema.label} comes from the enclosing component's own property; edit it there.`);
    const current = own && typeof own === 'object' && !Array.isArray(own) ? own : schema.default;
    const value = normalizeProp(schema, { [op.field]: op.value }, state, `${def.name} → ${schema.label}`, current);
    refuseUncounted(def, schema, current, value, `${def.name} → ${schema.label}`);
    node.props[op.prop] = value;
    settleKeeps(node.props[op.prop]);
    return {};
  }
  // A property the placement's own rules require now (#4531) is refused empty as it is written, as a required one is.
  const asked = !schema.required && propRuleState(def, { props: node.props, variants: node.variants }).requiredByRule(op.prop) === true;
  const value = normalizePlacedProp(
    def,
    op.prop,
    asked ? ({ ...schema, required: true } as PropSchema) : schema,
    op.value,
    state,
    `${def.name} → ${schema.label}`,
    node.props[op.prop]
  );
  refuseUncounted(
    def,
    schema,
    Object.hasOwn(node.props, op.prop) ? node.props[op.prop] : schema.default,
    value,
    `${def.name} → ${schema.label}`
  );
  node.props[op.prop] = value;
  releaseKept(node, op.prop);
  settleKeeps(node.props[op.prop]);
  return {};
}

/**
 * Drops a placement's own value for a property, so it shows the component's current default and follows it from then
 * on (#2831). A list stays the placement's own: its items carry IDs that its styles and edits find them by.
 */
export function instanceResetProp(state: ProjectState, op: Op<'instance.resetProp'>): OpResult {
  const { node, def } = instanceTarget(state, op.owner, op.nodeId);
  const schema = def.properties[op.prop];
  if (!schema) fail(`"${def.name}" has no property "${op.prop}". Properties: ${Object.keys(def.properties).join(', ')}.`);
  if (schema.type === 'list') fail(`${schema.label} is a list: a placement keeps its own items. Edit, add or remove them instead.`);
  refuseBound(state, op.owner, node.props[op.prop], schema.label);
  if (!Object.hasOwn(node.props, op.prop)) return {};
  const settleKeeps = watchDetailKeeps(node, op.prop, node.props[op.prop], schema);
  delete node.props[op.prop];
  releaseKept(node, op.prop);
  settleKeeps(schema.default);
  dropDetailKeeps(node, op.prop, { left: true });
  writeSamplePrices(node, def, new Set([op.prop]), undefined);
  return {};
}

/**
 * Runs an edit of an instance's property and, when it edits a contact form's fields, settles their submission
 * keys so no answer moves to another key as a side effect (see form-keys.ts).
 */
export function keepingFormKeys(
  state: ProjectState,
  op: Op<'instance.setProp' | 'instance.listInsert' | 'instance.listRemove' | 'instance.listMove'>,
  run: () => OpResult
): OpResult {
  const { node, def } = instanceTarget(state, op.owner, op.nodeId);
  if (op.prop !== 'fields') return run();
  if (!namesFormFields(def)) {
    const result = run();
    // A copy of the form (made unique) names its own keys, but its questions still let go of their collections.
    if (node.choiceSources) pruneChoiceSources(node, Array.isArray(node.props.fields) ? (node.props.fields as ListItem[]) : []);
    return result;
  }
  const stored = node.props.fields;
  // An instance without its own list shows the definition's; a list bound from outside has no keys to keep.
  const before = clone(stored === undefined ? def.properties.fields.default : Array.isArray(stored) ? stored : []) as FormField[];
  const result = run();
  const after = node.props.fields;
  if (Array.isArray(after)) {
    // A field's name set by this edit naming it, alone or as all an item patch sends. A name sent among an item's other
    // fields (a row patch, a whole list) counts only where it differs: an agent sends back the rest of a row it edits.
    const patched =
      op.type === 'instance.setProp' && !op.field && !!op.value && typeof op.value === 'object' && !Array.isArray(op.value)
        ? Object.keys(op.value).filter((k) => k !== 'id')
        : [];
    const at =
      op.type === 'instance.setProp' && op.itemId && (op.field === 'name' || (patched.length === 1 && patched[0] === 'name'))
        ? placedItemIndex(after as ListItem[], op.owner, node.id, op.itemId)
        : -1;
    const named = at >= 0 ? [(after as ListItem[])[at].id] : [];
    node.props.fields = settleFormKeys(before, after as ListItem[], new Set(named), formDefaults(def));
    // A question removed, or no longer a dropdown or single choice, takes its collection connection with it.
    pruneChoiceSources(node, node.props.fields as ListItem[]);
  }
  return result;
}

/**
 * One step of a table edit, by row and column ID, on the table the placement shows now (its own, or the
 * definition's while it has none). A step whose row or column has gone is refused.
 */
export function tableEdit(state: ProjectState, op: Op<'instance.editTable'>): OpResult {
  const { node, def } = instanceTarget(state, op.owner, op.nodeId);
  const schema = def.properties[op.prop];
  if (!schema) fail(`"${def.name}" has no property "${op.prop}". Properties: ${Object.keys(def.properties).join(', ')}.`);
  if (schema.type !== 'table') fail(`"${op.prop}" is not a table property.`);
  refuseBound(state, op.owner, node.props[op.prop], schema.label);
  const current = Object.hasOwn(node.props, op.prop) ? node.props[op.prop] : clone(schema.default);
  const r = editTable(current, op, `${def.name} → ${schema.label}`, tableCell(state));
  node.props[op.prop] = requireValue(schema, r.value, `${def.name} → ${schema.label}`, current);
  return r.rowId ? { rowId: r.rowId } : r.columnId ? { columnId: r.columnId } : {};
}

export function listInsert(state: ProjectState, op: Op<'instance.listInsert'>): OpResult {
  const { node, schema } = listTarget(state, op.owner, op.nodeId, op.prop);
  const list = [...(node.props[op.prop] as Array<{ id: string }>)];
  if (schema.max !== undefined && list.length >= schema.max) fail(`${schema.label} allows at most ${schema.max} items.`);
  const at = op.index === undefined ? list.length : Math.min(op.index, list.length);
  // New items start from the schema's field defaults, never from another item's content.
  const item = normalizeItem(
    schema,
    op.item,
    state,
    itemPath(schema, `${state.components[node.definitionId]?.name ?? 'The component'} → ${schema.label}`, at)
  );
  item.id = newId('i');
  const def = state.components[node.definitionId];
  if (def) refuseUncounted(def, { type: 'object', fields: schema.fields }, undefined, item, `${def.name} → ${schema.label}`);
  const before = [...list];
  list.splice(at, 0, item);
  refuseTopLevelGrowth(schema, before, list, `${state.components[node.definitionId]?.name ?? 'The component'} → ${schema.label}`);
  node.props[op.prop] = list;
  return { itemId: item.id };
}
