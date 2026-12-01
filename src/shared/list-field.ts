/**
 * A collection's list field (#2934): an ordered list of rows each entry writes its own of, each row with its own stable
 * ID and one single value for each of the field's cells. A layout reads the field as a list property of the same shape
 * (`ListProp`), so the contract here is shared by the engine's checks, the entry reads, and what later binds to it.
 */
import type { ListFieldCellSchema, ListFieldSchema, ListItem, ListProp } from './types';
import { GALLERY_ITEM_ID } from './gallery-field';
import { isAudioValue } from './audio';

/** What a row's ID may be: the IDs list items are given (`i_k3j9x2ab`), or any short word of that alphabet. */
export const LIST_ROW_ID = GALLERY_ITEM_ID;

/** Each kind of cell's value when it holds nothing: what a cell whose own default is damaged reads as. */
const EMPTY_CELLS: Record<ListFieldCellSchema['type'], unknown> = {
  string: '',
  number: 0,
  boolean: false,
  enum: '',
  image: { assetId: null, alt: '' },
  link: { type: 'none', target: '' },
  richtext: [],
  audio: { url: '' }
};

/** The list property a layout reads a list field as: its rows, each with its ID and one value for each cell. */
export function listFieldProp(f: ListFieldSchema): ListProp {
  return {
    type: 'list',
    label: typeof f.label === 'string' ? f.label : '',
    ...(f.description ? { description: f.description } : {}),
    itemLabel: typeof f.itemLabel === 'string' && f.itemLabel ? f.itemLabel : 'Item',
    ...(f.titleField ? { titleField: f.titleField } : {}),
    fields: { ...(f.fields && typeof f.fields === 'object' ? f.fields : {}) },
    default: [],
    ...(f.min !== undefined ? { min: f.min } : {}),
    ...(f.max !== undefined ? { max: f.max } : {})
  };
}

/**
 * Whether `v` is a value of a cell's own kind as stored: text, a finite number, true or false, one of a choice's
 * options, a picture, a link, rich text or a recording. Its finer rules (a link's target, a picture's asset) are the
 * engine's to judge.
 */
export function isCellValue(f: ListFieldCellSchema, v: unknown): boolean {
  switch (f.type) {
    case 'string':
      return typeof v === 'string';
    case 'number':
      return typeof v === 'number' && Number.isFinite(v);
    case 'boolean':
      return typeof v === 'boolean';
    case 'enum':
      return typeof v === 'string' && Array.isArray(f.options) && f.options.some((o) => o?.value === v);
    case 'image':
      return !!v && typeof v === 'object' && !Array.isArray(v) && ((v as { assetId?: unknown }).assetId === null || typeof (v as { assetId?: unknown }).assetId === 'string');
    case 'link':
      return !!v && typeof v === 'object' && !Array.isArray(v) && typeof (v as { type?: unknown }).type === 'string' && typeof (v as { target?: unknown }).target === 'string';
    case 'richtext':
      return Array.isArray(v);
    case 'audio':
      return isAudioValue(v);
  }
  return false;
}

/**
 * The rows of a list field's value that are rows, in their order: an object with an ID of its own (one with none, a
 * damaged ID, or an ID already used is left out), holding each cell of the field, the cell's default where the row has
 * no value of its kind. Cells the field does not have are left out. Whether a picture or a link still goes anywhere is
 * the reader's to judge.
 */
export function listFieldRows(f: Pick<ListFieldSchema, 'fields'>, value: unknown): ListItem[] {
  if (!Array.isArray(value)) return [];
  const fields = f.fields && typeof f.fields === 'object' ? f.fields : {};
  const seen = new Set<string>();
  const out: ListItem[] = [];
  for (const row of value) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const r = row as Record<string, unknown>;
    if (typeof r.id !== 'string' || !LIST_ROW_ID.test(r.id) || seen.has(r.id)) continue;
    seen.add(r.id);
    const item: ListItem = { id: r.id };
    for (const [k, cell] of Object.entries(fields)) {
      if (!cell || typeof cell !== 'object') continue;
      const v = Object.hasOwn(r, k) ? r[k] : undefined;
      item[k] = structuredClone(isCellValue(cell, v) ? v : isCellValue(cell, cell.default) ? cell.default : EMPTY_CELLS[cell.type]);
    }
    out.push(item);
  }
  return out;
}
