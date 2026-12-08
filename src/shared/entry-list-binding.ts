/**
 * A placed section's list shown from a collection's list field (#2936): in a collection's entry layout, any list
 * property (a Key facts section's facts, an FAQ's questions, a custom component's items) can read the rows of the
 * entry's list field, `{ $entry: 'field.<name>', fields: { <item field>: <cell> } }`. Each row becomes one item, keeping
 * its ID, and each item field the map names is filled from that cell of the row; every other item field shows its own
 * default. A binding written without a map fills each item field from the cell of its own name, where that cell fits.
 *
 * What fits is what fits a list connected to a collection (shared/collection-rows.ts), and a recording a recording:
 * text from text, a choice or a number, rich text from text or a choice, a choice from a choice offering none of its
 * options, and a number, yes/no, picture or link from its own kind. An item field an item must have is filled from a
 * cell of its own kind (or, for rich text, of text) that every row fills.
 */
import type { Collection, ListFieldCellSchema, ListFieldSchema, ListItem, ListProp, PropSchema, ScalarPropSchema } from './types';
import { asType, fieldFitProblem } from './collection-rows';
import { listFieldProp } from './list-field';
import { AUTHORS_FIELD, AUTHORS_LIST_FIELD } from './authors';
import { galleryFitProblem } from './gallery-field';
import { guaranteesValue, requiredKindFits } from './required';

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined =>
  rec && typeof rec === 'object' && Object.hasOwn(rec, key) ? rec[key] : undefined;

/**
 * The list field a binding reads (`field.<name>`), or undefined when it reads anything else. An entry's credits
 * (`authors`, #4338) read as one in every collection: one row for each credit (AUTHORS_LIST_FIELD).
 */
export function entryListField(collection: Pick<Collection, 'settings'>, field: unknown): ListFieldSchema | undefined {
  if (field === AUTHORS_FIELD) return AUTHORS_LIST_FIELD;
  if (typeof field !== 'string' || !field.startsWith('field.')) return undefined;
  const f = own(collection.settings.fields, field.slice(6));
  return f && typeof f === 'object' && f.type === 'list' ? f : undefined;
}

/** A list field's cells; none for one damaged by hand. */
const cellsOf = (f: Pick<ListFieldSchema, 'fields'>): Record<string, ListFieldCellSchema> =>
  f.fields && typeof f.fields === 'object' ? f.fields : {};

/** An item field's fields; none for a list damaged by hand. */
const itemFieldsOf = (to: PropSchema): Record<string, ScalarPropSchema> =>
  to.type === 'list' && to.fields && typeof to.fields === 'object' ? to.fields : {};

/** Why a cell cannot fill an item field, or null when it can. */
export function cellFitProblem(cell: ListFieldCellSchema, target: ScalarPropSchema): string | null {
  if (target.type === 'audio')
    return cell.type === 'audio'
      ? null
      : `"${cell.label}" (${cell.type === 'string' ? 'text' : cell.type}) cannot fill "${target.label}", which plays a recording.`;
  return fieldFitProblem(cell, target);
}

/** Why a cell cannot fill a required item field: it is of another kind, or a row may leave it empty. Null when it can. */
function requiredCellProblem(cell: ListFieldCellSchema, target: ScalarPropSchema): string | null {
  if (!requiredKindFits(cell.type, target.type))
    return `“${target.label}” is required, but “${cell.label}” is ${cell.type === 'string' ? 'text' : `a ${cell.type}`}, which can show as nothing`;
  return guaranteesValue(cell)
    ? null
    : `“${target.label}” is required, but “${cell.label}” can be empty: make it required in the collection's settings`;
}

/** Whether a cell can fill an item field, its being required included. */
export const cellFills = (cell: ListFieldCellSchema, target: ScalarPropSchema): boolean =>
  !cellFitProblem(cell, target) && (!target.required || !requiredCellProblem(cell, target));

/** The first cell that can fill an item field an item must have: one of its own kind before text shown as rich text. */
function firstFilling(cells: Record<string, ListFieldCellSchema>, target: ScalarPropSchema): string | undefined {
  const fits = Object.entries(cells).filter(([, c]) => cellFills(c, target));
  return (fits.find(([, c]) => c.type === target.type) ?? fits[0])?.[0];
}

/**
 * The map a binding written without one is read with: each item field filled from the cell of its own name where that
 * cell fills it, and each one an item must have that is still unfilled from the first cell that can.
 */
export function defaultListMap(field: Pick<ListFieldSchema, 'fields'>, to: PropSchema | undefined): Record<string, string> {
  if (!to) return {};
  const cells = cellsOf(field);
  const out: Record<string, string> = {};
  for (const [name, target] of Object.entries(itemFieldsOf(to))) {
    const same = own(cells, name);
    if (same && cellFills(same, target)) out[name] = name;
  }
  for (const [name, target] of Object.entries(itemFieldsOf(to))) {
    if (!target.required || Object.hasOwn(out, name)) continue;
    const first = firstFilling(cells, target);
    if (first) out[name] = first;
  }
  // An author's rows have one picture and one link (their portrait and website): a section's own picture or link
  // ("portrait", "photo", "link") takes them whatever it calls them, as a team's cards would show them (#4338).
  if (field === AUTHORS_LIST_FIELD)
    for (const [name, target] of Object.entries(itemFieldsOf(to))) {
      if (Object.hasOwn(out, name) || Object.values(out).includes(target.type === 'image' ? 'avatar' : 'url')) continue;
      const cell = target.type === 'image' ? 'avatar' : target.type === 'link' ? 'url' : undefined;
      if (cell && cellFills(cells[cell], target)) out[name] = cell;
    }
  return out;
}

/** Whether a binding's map is one: item field names to cell names. */
export const isListMap = (v: unknown): v is Record<string, string> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((s) => typeof s === 'string');

/** The map a list binding is read with: its own, or the one worked out for it when it has none. */
export function listBindingMap(
  field: Pick<ListFieldSchema, 'fields'>,
  to: PropSchema | undefined,
  binding: { fields?: unknown }
): Record<string, string> {
  if (binding.fields === undefined) return defaultListMap(field, to);
  if (isListMap(binding.fields)) return binding.fields;
  // A map damaged by hand keeps the pairs that are still text to text, so mending it keeps them too.
  const raw = binding.fields && typeof binding.fields === 'object' && !Array.isArray(binding.fields) ? binding.fields : {};
  return Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
}

/** The map a list binding is judged by: its own as it is stored (a damaged one included), or the one worked out for it. */
export const storedListMap = (
  field: Pick<ListFieldSchema, 'fields'>,
  to: PropSchema | undefined,
  binding: { fields?: unknown }
): unknown => (binding.fields === undefined ? defaultListMap(field, to) : binding.fields);

/**
 * `map` with `item` filled from `cell` (or, with none, left at its default), and every other pair that no longer works
 * dropped: one naming an item field the list lacks, or a cell the rows lack or that cannot fill it. An item field an
 * item must have that is then unfilled takes the first cell that can fill it. What an author's one choice saves, so
 * a map with two broken pairs is mended by either choice rather than refused for the other.
 */
export function nextListMap(
  field: Pick<ListFieldSchema, 'fields'>,
  to: PropSchema,
  map: Record<string, string>,
  item: string,
  cell: string
): Record<string, string> {
  const cells = cellsOf(field);
  const items = itemFieldsOf(to);
  const out: Record<string, string> = {};
  for (const [name, source] of Object.entries({ ...map, [item]: cell })) {
    const target = own(items, name);
    const from = source ? own(cells, source) : undefined;
    if (target && from && (target.required ? cellFills(from, target) : !cellFitProblem(from, target))) out[name] = source;
  }
  for (const [name, target] of Object.entries(items)) {
    if (!target.required || Object.hasOwn(out, name)) continue;
    const first = firstFilling(cells, target);
    if (first) out[name] = first;
  }
  return out;
}

/**
 * Why a list property `to` cannot show the rows of a list field `field` through `map`, or null when it can: a property
 * that is no list, a list that fills itself, an item field it does not have, a cell the field does not have (one since
 * removed), a cell that cannot fill its item field (one since given another kind), or an item field an item must have
 * left unfilled or filled from a cell that can be empty.
 */
export function listBindingProblem(field: ListFieldSchema, to: PropSchema | undefined, map: unknown): string | null {
  const label = typeof field.label === 'string' ? field.label : '';
  if (!to || to.type !== 'list') return `“${label}” is a list of rows, which only a list shows.`;
  // A list of page cards (a Page list) takes rows: each card's own words, and its page's where it leaves them empty.
  if (to.feed) return `“${to.label}” fills itself from a collection's entries, so it takes no rows.`;
  // An entry's list may have no rows, so a list that must have items never shows one.
  if (to.required) return `“${to.label}” is required, but an entry's “${label}” can have no rows, so it cannot fill it.`;
  if (!isListMap(map))
    return `the rows of “${label}” are matched to the items of “${to.label}” in a form that cannot be read: name the cell that fills each item field.`;
  const cells = cellsOf(field);
  const items = itemFieldsOf(to);
  for (const [name, source] of Object.entries(map)) {
    const target = own(items, name);
    if (!target) return `“${to.label}” has no item field "${name.slice(0, 60)}" to fill from “${label}”.`;
    const cell = own(cells, source);
    if (!cell)
      return `“${target.label}” of “${to.label}” is filled from "${source.slice(0, 60)}", which the rows of “${label}” no longer have: choose another, or unbind it.`;
    const fit = cellFitProblem(cell, target);
    if (fit) return `“${target.label}” of “${to.label}” is filled from a cell of “${label}” that cannot fill it: ${fit}`;
  }
  for (const [name, target] of Object.entries(items)) {
    if (!target.required) continue;
    const source = own(map, name);
    if (source === undefined)
      return `“${to.label}” needs “${target.label}” on every item, which no cell of “${label}” fills: choose the cell that fills it.`;
    const gap = requiredCellProblem(cells[source], target);
    if (gap) return `“${to.label}” cannot show “${label}”: ${gap}.`;
  }
  return null;
}

/**
 * Why a collection loop's section cannot show the list a row's `field` reads (`schema`) in its list `to`, or null when it
 * can. Each entry's credits (`authors`, #4338) fill it as a list field's rows would, each item field from the cell of its
 * own name (defaultListMap), since a loop's binding names no map; a gallery's photos fill a list of pictures.
 */
/**
 * The list a collection loop's row hands a section's list `to` from `field` (`schema`), as a check of its required item
 * fields reads it: each entry's credits (`authors`, #4338) mapped as rowListFitProblem maps them, anything else as it is.
 */
export function rowListSchema(field: string, schema: PropSchema, to: PropSchema | undefined): PropSchema {
  return field === AUTHORS_FIELD && to?.type === 'list'
    ? mappedListProp(AUTHORS_LIST_FIELD, to, defaultListMap(AUTHORS_LIST_FIELD, to))
    : schema;
}

export function rowListFitProblem(field: string, schema: Pick<ListProp, 'label' | 'fields'>, to: PropSchema | undefined): string | null {
  if (field === AUTHORS_FIELD) return listBindingProblem(AUTHORS_LIST_FIELD, to, defaultListMap(AUTHORS_LIST_FIELD, to));
  return galleryFitProblem(schema, to);
}

/**
 * One entry's rows as items of `to`, in their order and with their IDs: each item field the map names read from its
 * cell (a choice shown as text by its option's words, a number as `shownNumber` writes it), the rest each item
 * field's own default, or an empty value where that default is sample words. Rows are as the entry's layout reads them
 * (shared/entry-fields.ts).
 */
export function listBindingItems(
  field: ListFieldSchema,
  to: PropSchema,
  map: Record<string, string>,
  rows: readonly ListItem[],
  shownNumber: (n: number) => string
): ListItem[] {
  const cells = cellsOf(field);
  const items = Object.entries(itemFieldsOf(to));
  return rows.map((row) => {
    const item: ListItem = { id: row.id };
    for (const [name, target] of items) {
      const source = own(map, name);
      const cell = source !== undefined ? own(cells, source) : undefined;
      if (!cell || cellFitProblem(cell, target)) {
        // A default that is only sample words for a new item ("Question?") would show on every row: nothing does.
        const fallback = (target as { sampleDefault?: boolean }).sampleDefault ? asType(target.type, undefined) : target.default;
        if (fallback !== undefined) item[name] = structuredClone(fallback);
        continue;
      }
      let v = row[source!];
      // A choice shown as words takes its option's label; an icon takes the value, which names the icon.
      if (cell.type === 'enum' && (target.type === 'string' || target.type === 'richtext'))
        v = (Array.isArray(cell.options) ? cell.options.find((o) => o?.value === v)?.label : undefined) ?? v;
      else if (cell.type === 'number' && target.type !== 'number' && typeof v === 'number' && Number.isFinite(v)) v = shownNumber(v);
      item[name] = structuredClone(asType(target.type, v));
    }
    return item;
  });
}

/**
 * The list a binding hands `to` through `map`, as a list property: the field's own, with each item field it fills
 * named as `to` names it and of the cell's kind, but for text that fills rich text, which the items hold as rich text
 * (listBindingItems). What a check of a binding's required fields reads it as.
 */
export function mappedListProp(field: ListFieldSchema, to: PropSchema | undefined, map: Record<string, string>): ListProp {
  const cells = cellsOf(field);
  const items = itemFieldsOf(to ?? field);
  const fields: Record<string, ScalarPropSchema> = {};
  for (const [name, source] of Object.entries(map)) {
    const cell = own(cells, source);
    const target = own(items, name);
    if (!cell || !target) continue;
    const { label, required } = cell;
    fields[name] =
      cell.type === 'string' && target.type === 'richtext'
        ? { type: 'richtext', label, default: [], ...(required ? { required } : {}) }
        : cell;
  }
  return { ...listFieldProp(field), fields };
}
