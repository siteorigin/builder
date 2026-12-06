/**
 * A collection's list field (#2934), as the engine takes it: its schema as a collection's settings give it, and an
 * entry's rows as an edit writes them. See shared/list-field.ts for the contract its reads share.
 */
import type { ListFieldCellSchema, ListFieldSchema, ListItem, ProjectState } from '@shared/types';
import { LIST_FIELD_CELL_TYPES, MAX_LIST_FIELD_CELLS, MAX_LIST_FIELD_ROWS } from '@shared/types';
import { LIST_ROW_ID } from '@shared/list-field';
import { newId } from '@shared/ids';
import { fail } from './tree';
import { checkPropName, normalizePropSchema } from './schema';
import { normalizeScalar } from './values';

const words = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);

/** A row count a list field's `min` or `max` gives: a whole number from 0 to MAX_LIST_FIELD_ROWS, or none. */
function rowCount(v: unknown, what: string): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > MAX_LIST_FIELD_ROWS)
    fail(`${what} must be a whole number from 0 to ${MAX_LIST_FIELD_ROWS}.`);
  return v;
}

/** One cell's schema as given: a single value of the kinds a row holds, checked as a list item's field is. */
function cellSchema(field: string, key: string, raw: unknown, state: ProjectState): ListFieldCellSchema {
  checkPropName(key, 'Field');
  const type = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as { type?: unknown }).type : undefined;
  if (type === 'list' || type === 'gallery' || type === 'reference')
    fail(
      `Field "${field}" → "${key}": a row holds single values, so it cannot hold a ${type} (no lists inside a list). Use ${LIST_FIELD_CELL_TYPES.join(', ')}.`
    );
  if (!(LIST_FIELD_CELL_TYPES as readonly unknown[]).includes(type))
    fail(`Field "${field}" → "${key}" needs a type of ${LIST_FIELD_CELL_TYPES.join(', ')}.`);
  // Its default is judged before it is required: a required picture starts empty and must be chosen in each row.
  const { required, ...rest } = raw as Record<string, unknown>;
  if (required !== undefined && typeof required !== 'boolean') fail(`Field "${field}" → "${key}": required must be true or false.`);
  // An entry's rows have no sample content to mark: every row is written by its author (shared/sample-defaults.ts).
  const { sampleDefault: _sample, ...cell } = normalizePropSchema(rest, state, `${field}.${key}`, true) as ListFieldCellSchema & {
    sampleDefault?: true;
  };
  void _sample;
  return (required ? { ...cell, required: true } : cell) as ListFieldCellSchema;
}

/**
 * A list field's schema as given: what a row is called, 1 to MAX_LIST_FIELD_CELLS cells each a single value, the
 * cell that titles a row, and how few and how many rows an entry's list holds. It holds no row until an entry adds one.
 */
export function normalizeListField(name: string, raw: Record<string, unknown>, state: ProjectState): ListFieldSchema {
  const what = `Field "${name}"`;
  const description = words(raw.description, 300);
  const group = words(raw.group, 40);
  const given = raw.fields;
  if (!given || typeof given !== 'object' || Array.isArray(given))
    fail(`${what}: a list needs "fields", the cells each row holds, such as { "question": { "type": "string" } }.`);
  const entries = Object.entries(given as Record<string, unknown>);
  if (!entries.length || entries.length > MAX_LIST_FIELD_CELLS) fail(`${what}: a list's rows need 1 to ${MAX_LIST_FIELD_CELLS} fields.`);
  const fields: Record<string, ListFieldCellSchema> = {};
  for (const [k, f] of entries) fields[k] = cellSchema(name, k, f, state);
  const titleField = words(raw.titleField, 40);
  if (titleField !== undefined && !Object.hasOwn(fields, titleField))
    fail(`${what}: titleField "${titleField}" is not one of its fields (${Object.keys(fields).join(', ')}).`);
  const min = rowCount(raw.min, `${what}: min`);
  const max = rowCount(raw.max, `${what}: max`);
  if (min !== undefined && max !== undefined && min > max) fail(`${what}: min is greater than max.`);
  // Which rows it holds is each entry's own, as a gallery's photos are: a default would follow every new entry.
  if (raw.default !== undefined && !(Array.isArray(raw.default) && !raw.default.length))
    fail(`${what}: a list holds no row until an entry adds one, so its default is [].`);
  return {
    type: 'list',
    label: words(raw.label, 80) ?? name,
    ...(description ? { description } : {}),
    ...(group ? { group } : {}),
    itemLabel: words(raw.itemLabel, 40) ?? 'Item',
    ...(titleField !== undefined ? { titleField } : {}),
    fields,
    default: [],
    ...(min !== undefined ? { min } : {}),
    ...(max !== undefined ? { max } : {})
  };
}

/** Whether `v` is a plain object with its own `key`. */
const has = <K extends string>(v: unknown, key: K): v is Record<K, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.hasOwn(v, key);

/** Whether `v` is the kind of value a cell takes as it is sent, before its own rules are checked. */
function cellShapeProblem(f: ListFieldCellSchema, v: unknown): string | null {
  if (v === undefined || v === null) return 'needs a value; leave the cell out of the row to give it its default.';
  switch (f.type) {
    case 'string':
      return typeof v === 'string' ? null : 'expected text.';
    case 'number':
      return typeof v === 'number' && Number.isFinite(v) ? null : 'expected a number.';
    case 'boolean':
      return typeof v === 'boolean' ? null : 'expected true or false.';
    case 'enum':
      return typeof v === 'string' ? null : `expected one of ${f.options.map((o) => o.value).join(', ')}.`;
    case 'richtext':
      return typeof v === 'string' || Array.isArray(v) ? null : 'expected rich text.';
    case 'image':
      // A picture by its asset ID, or { assetId, alt?, decorative? }.
      if (typeof v === 'string') return null;
      if (!has(v, 'assetId') || (v.assetId !== null && typeof v.assetId !== 'string'))
        return 'expected a picture: its asset ID, or { assetId, alt }.';
      return (v as { decorative?: unknown }).decorative === undefined || typeof (v as { decorative?: unknown }).decorative === 'boolean'
        ? null
        : 'whether a picture is decorative is true or false.';
    case 'link':
      // A link by its address, or { type, target }.
      return typeof v === 'string' ||
        (has(v, 'type') && typeof v.type === 'string' && typeof (v as { target?: unknown }).target === 'string')
        ? null
        : 'expected a link: its address, or { type, target }.';
    case 'audio':
      // A recording by its address, or { url } or { assetId }.
      return typeof v === 'string' || has(v, 'url') || has(v, 'assetId')
        ? null
        : 'expected a recording: its address, or { url } or { assetId }.';
  }
}

/**
 * The rows an entry's list field holds, as given: at most `max` (and MAX_LIST_FIELD_ROWS), at least `min`, in their
 * order, each an object with its own row ID (one sent without is a new row and gets its own) and a value for each
 * cell, its default where it is left out. A row ID used twice, a cell the list does not have, or a cell's value of
 * another kind is refused. `stored` is the value it has now: each row's cells, found by its ID, keep a value saved
 * under older rules while it is unchanged (a picture since removed from the library, a required cell already empty).
 */
export function listFieldValue(state: ProjectState, schema: ListFieldSchema, v: unknown, label: string, stored?: unknown): ListItem[] {
  const names = Object.keys(schema.fields);
  if (!Array.isArray(v)) fail(`${label}: expected a list of rows, each { id, ${names.join(', ')} }.`);
  const rows = v as unknown[];
  const most = Math.min(schema.max ?? MAX_LIST_FIELD_ROWS, MAX_LIST_FIELD_ROWS);
  if (rows.length > most) fail(`${label}: at most ${most} ${most === 1 ? 'row' : 'rows'}.`);
  if (schema.min !== undefined && rows.length < schema.min) fail(`${label}: at least ${schema.min} ${schema.min === 1 ? 'row' : 'rows'}.`);
  const before = new Map(
    (Array.isArray(stored) ? stored : []).flatMap((r) =>
      r && typeof r === 'object' && !Array.isArray(r) && typeof (r as ListItem).id === 'string' ? [[(r as ListItem).id, r as ListItem]] : []
    )
  );
  const seen = new Set<string>();
  return rows.map((row, i) => {
    const at = `${label} → ${schema.itemLabel} ${i + 1}`;
    if (!row || typeof row !== 'object' || Array.isArray(row)) fail(`${at}: expected a row, { id, ${names.join(', ')} }.`);
    const r = row as Record<string, unknown>;
    const extra = Object.keys(r).filter((k) => k !== 'id' && !Object.hasOwn(schema.fields, k));
    if (extra.length) fail(`${at}: a row has the fields ${names.join(', ')}, not ${extra.map((k) => `"${k.slice(0, 40)}"`).join(', ')}.`);
    if (r.id !== undefined && (typeof r.id !== 'string' || !LIST_ROW_ID.test(r.id)))
      fail(`${at}: ${JSON.stringify(r.id)?.slice(0, 60)} is not a row ID (letters, digits, "_" and "-", at most 64).`);
    const id = typeof r.id === 'string' ? r.id : newId('i');
    if (seen.has(id)) fail(`${at}: the row "${id}" is in the list twice. Send a new row with no id to add another.`);
    seen.add(id);
    const was = before.get(id);
    const item: ListItem = { id };
    for (const [k, f] of Object.entries(schema.fields)) {
      const cellAt = `${at} → ${f.label}`;
      const given = Object.hasOwn(r, k) ? r[k] : structuredClone(f.default);
      const problem = cellShapeProblem(f, given);
      if (problem) fail(`${cellAt}: ${problem}`);
      item[k] = normalizeScalar(f, given, state, cellAt, was && Object.hasOwn(was, k) ? was[k] : undefined);
    }
    return item;
  });
}
