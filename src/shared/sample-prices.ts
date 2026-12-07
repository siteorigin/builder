/**
 * Placeholder prices (#3961). Asked for a Pricing page without being given any prices, the AI writes plans with sample
 * prices that fit the business, and names each price it made up as it writes it (upsert_page_with_sections
 * samplePrices). The placement keeps each one's place and text (InstanceNode.samplePrices), and Project health names it
 * as sample content while that place still shows that text: an edit that changes it ends it, and keeping it as it is
 * in Project health stops it being named, as for any other sample content.
 */
import type { ComponentDefinition, InstanceNode, SamplePrice } from './types';

/** A place as a call names it, within one section's props: "plans[0].price", "planOne.price" or "price". */
export interface PricePath {
  prop: string;
  index?: number;
  field?: string;
}

const NAME = '[^\\s.\\[\\]]+';
const PATH = new RegExp(`^(${NAME})(?:\\[(\\d+)\\])?(?:\\.(${NAME}))?$`);

/** A call's place for a price, or null when it is not one: a list item is named with its field. */
export function parsePricePath(path: string): PricePath | null {
  const m = PATH.exec(path.trim());
  if (!m) return null;
  const [, prop, index, field] = m;
  if (index !== undefined && field === undefined) return null;
  return { prop, ...(index !== undefined ? { index: Number(index) } : {}), ...(field !== undefined ? { field } : {}) };
}

const own = <T>(map: Record<string, T> | undefined | null, k: string | undefined): T | undefined =>
  map && typeof map === 'object' && k !== undefined && Object.hasOwn(map, k) ? map[k] : undefined;

/** Two places are the same place. */
export const samePlace = (a: Omit<SamplePrice, 'value'>, b: Omit<SamplePrice, 'value'>) =>
  a.prop === b.prop && a.itemId === b.itemId && a.field === b.field;

/** The text field a place names, if it names one: a list item's field, an object's field, or a text property. */
function textField(def: ComponentDefinition, at: Omit<SamplePrice, 'value'> | PricePath): { label: string } | string {
  const schema = own(def.properties, at.prop);
  if (!schema) return `"${def.name}" has no property "${at.prop}"`;
  const itemed = 'itemId' in at ? at.itemId !== undefined : (at as PricePath).index !== undefined;
  if (schema.type === 'list') {
    if (!itemed || at.field === undefined)
      return `${schema.label} is a list: name one item's price, such as "${at.prop}[0].${Object.keys(schema.fields)[0] ?? 'price'}"`;
    const f = own(schema.fields, at.field);
    if (!f) return `${schema.itemLabel ?? 'An item'} of ${schema.label} has no field "${at.field}"`;
    return f.type === 'string' ? { label: `${schema.label} → ${f.label}` } : `${schema.label} → ${f.label} is not a text field`;
  }
  if (itemed) return `${schema.label} is not a list`;
  if (schema.type === 'object') {
    if (at.field === undefined)
      return `${schema.label} has several fields: name the price's, such as "${at.prop}.${Object.keys(schema.fields)[0] ?? 'price'}"`;
    const f = own(schema.fields, at.field);
    if (!f) return `${schema.label} has no field "${at.field}"`;
    return f.type === 'string' ? { label: `${schema.label} → ${f.label}` } : `${schema.label} → ${f.label} is not a text field`;
  }
  if (at.field !== undefined) return `${schema.label} has no fields`;
  return schema.type === 'string' ? { label: schema.label } : `${schema.label} is not a text field`;
}

/** What a placement holds for a property: its own value, or the design's while it has none. */
function stored(node: InstanceNode, def: ComponentDefinition, prop: string): unknown {
  if (Object.hasOwn(node.props, prop)) return node.props[prop];
  return (own(def.properties, prop) as { default?: unknown } | undefined)?.default;
}

/** The text a placement holds at a place now, or undefined where there is no such place. */
export function priceText(node: InstanceNode, def: ComponentDefinition, at: Omit<SamplePrice, 'value'>): unknown {
  if (typeof textField(def, at) === 'string') return undefined;
  const v = stored(node, def, at.prop);
  if (at.itemId !== undefined) {
    const item = Array.isArray(v) ? v.find((it) => !!it && typeof it === 'object' && (it as { id?: unknown }).id === at.itemId) : undefined;
    return item ? own(item as Record<string, unknown>, at.field) : undefined;
  }
  if (at.field !== undefined)
    return v && typeof v === 'object' && !Array.isArray(v) ? own(v as Record<string, unknown>, at.field) : undefined;
  return v;
}

/** A placement's sample prices as it holds them, well formed. */
export function samplePricesOf(node: InstanceNode): SamplePrice[] {
  return Array.isArray(node.samplePrices)
    ? node.samplePrices.filter(
        (m): m is SamplePrice =>
          !!m &&
          typeof m === 'object' &&
          typeof m.prop === 'string' &&
          typeof m.value === 'string' &&
          (m.itemId === undefined || typeof m.itemId === 'string') &&
          (m.field === undefined || typeof m.field === 'string')
      )
    : [];
}

/** The sample prices a placement still shows: those whose place still holds the text they were written with, in a list of its own. */
export function liveSamplePrices(node: InstanceNode, def: ComponentDefinition | undefined): SamplePrice[] {
  if (!def) return [];
  // A list connected to a collection shows its entries, not the items it keeps.
  return samplePricesOf(node).filter(
    (m) => priceText(node, def, m) === m.value && !(node.listSources && Object.hasOwn(node.listSources, m.prop))
  );
}

/**
 * The sample price a call's place names in a placement as it now holds it, or why it can't be one. A list item is named
 * by its position in the list.
 */
export function samplePriceAt(node: InstanceNode, def: ComponentDefinition, path: PricePath): SamplePrice | string {
  const field = textField(def, path);
  if (typeof field === 'string') return field;
  let itemId: string | undefined;
  if (path.index !== undefined) {
    const list = stored(node, def, path.prop);
    const item = Array.isArray(list) ? list[path.index] : undefined;
    const id = item && typeof item === 'object' ? (item as { id?: unknown }).id : undefined;
    if (typeof id !== 'string')
      return `${field.label}: the list has ${Array.isArray(list) && list.length ? `items 0 to ${list.length - 1}` : 'no items'}`;
    itemId = id;
  }
  const at = { prop: path.prop, ...(itemId !== undefined ? { itemId } : {}), ...(path.field !== undefined ? { field: path.field } : {}) };
  const value = priceText(node, def, at);
  if (typeof value !== 'string' || !value.trim()) return `${field.label} holds no price`;
  return { ...at, value };
}

/** Set a placement's sample prices, or take them away when there are none. */
export function setSamplePrices(node: InstanceNode, marks: SamplePrice[]): void {
  if (marks.length) node.samplePrices = marks;
  else delete node.samplePrices;
}

/** A sample price's place as a call names it, by its item's position in the list the placement holds now. */
export function pricePathOf(node: InstanceNode, def: ComponentDefinition, m: SamplePrice): string | null {
  if (m.itemId === undefined) return m.field === undefined ? m.prop : `${m.prop}.${m.field}`;
  const list = stored(node, def, m.prop);
  const index = Array.isArray(list)
    ? list.findIndex((it) => !!it && typeof it === 'object' && (it as { id?: unknown }).id === m.itemId)
    : -1;
  return index < 0 ? null : `${m.prop}[${index}].${m.field}`;
}

/** The value a call's props hold at a place ("plans[0].price"), or undefined where they hold none. */
export function priceTextIn(props: Record<string, unknown>, path: string): unknown {
  const at = parsePricePath(path);
  if (!at || !Object.hasOwn(props, at.prop)) return undefined;
  let v = props[at.prop];
  if (at.index !== undefined) v = Array.isArray(v) ? v[at.index] : undefined;
  if (at.field !== undefined) v = v && typeof v === 'object' && !Array.isArray(v) ? own(v as Record<string, unknown>, at.field) : undefined;
  return v;
}

/**
 * Why a call's place can't hold a price it made up, or null when it can: `props` are the props the call sends for the
 * section, and the price must be among them, as text.
 */
export function pricePathProblem(def: ComponentDefinition, props: Record<string, unknown>, path: string): string | null {
  const at = parsePricePath(path);
  if (!at) return 'name a place in the section\'s props, such as "plans[0].price"';
  const field = textField(def, at);
  if (typeof field === 'string') return field;
  if (!Object.hasOwn(props, at.prop)) return `${field.label}: the call sends no ${at.prop}`;
  const list = props[at.prop];
  if (at.index !== undefined && (!Array.isArray(list) || at.index >= list.length))
    return `${field.label}: the call sends ${Array.isArray(list) && list.length ? `items 0 to ${list.length - 1}` : 'no items'}`;
  const v = priceTextIn(props, path);
  return typeof v === 'string' && v.trim() ? null : `${field.label}: the call sends no price there`;
}
