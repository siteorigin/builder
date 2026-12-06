/**
 * A collection's list field (#2934): an ordered list of rows each entry writes its own of, each row with its own stable
 * ID and one single value for each of the field's cells. A layout reads the field as a list property of the same shape
 * (`ListProp`), so the contract here is shared by the engine's checks, the entry reads, and what later binds to it.
 */
import type { LinkValue, ListFieldCellSchema, ListFieldSchema, ListItem, ListProp } from './types';
import { GALLERY_ITEM_ID } from './gallery-field';
import { audioAssetId, isAudioValue } from './audio';
import { isRichBlock, spanRuns } from './richtext';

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
      return (
        !!v &&
        typeof v === 'object' &&
        !Array.isArray(v) &&
        ((v as { assetId?: unknown }).assetId === null || typeof (v as { assetId?: unknown }).assetId === 'string')
      );
    case 'link':
      return (
        !!v &&
        typeof v === 'object' &&
        !Array.isArray(v) &&
        typeof (v as { type?: unknown }).type === 'string' &&
        typeof (v as { target?: unknown }).target === 'string'
      );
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
  const fields = f.fields && typeof f.fields === 'object' ? f.fields : {};
  const out: ListItem[] = [];
  for (const r of storedRows(value)) {
    const item: ListItem = { id: r.id as string };
    for (const [k, cell] of Object.entries(fields)) {
      if (!cell || typeof cell !== 'object') continue;
      const v = Object.hasOwn(r, k) ? r[k] : undefined;
      item[k] = structuredClone(isCellValue(cell, v) ? v : isCellValue(cell, cell.default) ? cell.default : EMPTY_CELLS[cell.type]);
    }
    out.push(item);
  }
  return out;
}

/** The rows of a stored list value that are rows, as listFieldRows reads them, each the stored object itself. */
function storedRows(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: Array<Record<string, unknown>> = [];
  for (const row of value) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const r = row as Record<string, unknown>;
    if (typeof r.id !== 'string' || !LIST_ROW_ID.test(r.id) || seen.has(r.id)) continue;
    seen.add(r.id);
    out.push(r);
  }
  return out;
}

/** The kinds of cell that can show a library file or go somewhere: a picture, a link, rich text and a recording. */
export const REFERENCE_CELL_TYPES = ['image', 'link', 'richtext', 'audio'] as const;
export type ReferenceCellType = (typeof REFERENCE_CELL_TYPES)[number];

/** One cell a row of a list field holds itself (listFieldCells). */
export interface ListCell {
  /** The row's own ID, and its place in the rows that are rows (from 0). */
  rowId: string;
  index: number;
  /** The cell's name and schema. */
  key: string;
  cell: ListFieldCellSchema;
  /** The value as stored: the row's own object, never a copy, so a change to it changes the entry. */
  value: unknown;
}

/**
 * The cells of the rows a list field's stored value holds (the rows listFieldRows reads, the first of an ID) that the
 * row holds itself, as a value of the cell's own kind, of the kinds `types` names: by default each that can show a
 * library file or go somewhere (REFERENCE_CELL_TYPES). Each is the stored value itself, so a replacement or a link
 * moved to another page changes the entry. A cell a row leaves out, or holds damaged, reads its default, which the
 * field holds once (listCellDefaults).
 */
export function listFieldCells(
  f: Pick<ListFieldSchema, 'fields'>,
  value: unknown,
  types: readonly ListFieldCellSchema['type'][] = REFERENCE_CELL_TYPES
): ListCell[] {
  const fields = Object.entries(f?.fields && typeof f.fields === 'object' ? f.fields : {}).filter(
    ([, cell]) => !!cell && typeof cell === 'object' && types.includes(cell.type)
  );
  if (!fields.length) return [];
  const out: ListCell[] = [];
  storedRows(value).forEach((row, index) => {
    for (const [key, cell] of fields)
      if (Object.hasOwn(row, key) && isCellValue(cell, row[key])) out.push({ rowId: row.id as string, index, key, cell, value: row[key] });
  });
  return out;
}

/** The cells of a list field of the kinds `types` names (by default REFERENCE_CELL_TYPES), each with its name: whose default the field holds once for every row that leaves the cell out. */
export function listCellDefaults(
  f: Pick<ListFieldSchema, 'fields'>,
  types: readonly ListFieldCellSchema['type'][] = REFERENCE_CELL_TYPES
): Array<[key: string, cell: ListFieldCellSchema]> {
  return Object.entries(f?.fields && typeof f.fields === 'object' ? f.fields : {}).filter(
    ([, cell]) => !!cell && typeof cell === 'object' && types.includes(cell.type)
  );
}

/** A cell of a row as authors find it: `Questions › Question 2 › Guide`. */
export function listCellLabel(f: Pick<ListFieldSchema, 'label' | 'itemLabel'>, c: Pick<ListCell, 'index' | 'cell' | 'key'>): string {
  const cell = typeof c.cell.label === 'string' && c.cell.label ? c.cell.label : c.key;
  return `${f.label} › ${typeof f.itemLabel === 'string' && f.itemLabel ? f.itemLabel : 'Item'} ${c.index + 1} › ${cell}`;
}

/**
 * What a list field's rows show and go to, as each row reads (listFieldRows: a cell it leaves out reads its default):
 * the library pictures its picture cells show, the library recordings its recording cells play, and the links of its
 * link cells and of the text of its rich text cells. Read only: each is a copy.
 */
export function listFieldReferences(
  f: Pick<ListFieldSchema, 'fields'>,
  value: unknown
): { pictures: string[]; recordings: string[]; links: LinkValue[] } {
  const out = { pictures: [] as string[], recordings: [] as string[], links: [] as LinkValue[] };
  const cells = listCellDefaults(f);
  const link = (l: unknown) => {
    if (l && typeof l === 'object' && typeof (l as LinkValue).type === 'string' && typeof (l as LinkValue).target === 'string')
      out.links.push(l as LinkValue);
  };
  for (const row of listFieldRows(f, value))
    for (const [k, cell] of cells) {
      const v = row[k];
      if (cell.type === 'image') {
        const id = (v as { assetId?: unknown }).assetId;
        if (typeof id === 'string' && id) out.pictures.push(id);
      } else if (cell.type === 'audio') {
        const id = audioAssetId(v);
        if (id) out.recordings.push(id);
      } else if (cell.type === 'link') link(v);
      else if (cell.type === 'richtext')
        for (const b of listCellText(v))
          for (const run of spanRuns(b))
            if (Array.isArray(run)) for (const span of run) if (span && typeof span === 'object') link(span.link);
    }
  return out;
}

/**
 * The text a rich text cell shows: its blocks, without a section heading or a picture, which a row's text cannot hold
 * and its readers leave out (shared/entry-fields.ts).
 */
export function listCellText(v: unknown): ReturnType<typeof richBlocks> {
  return richBlocks(v).filter((b) => b.type !== 'h2' && b.type !== 'image');
}

const richBlocks = (v: unknown) => (Array.isArray(v) ? v.filter(isRichBlock) : []);
