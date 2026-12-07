/**
 * Stress content for table properties, shared by Component Studio's samples and the AI's inspect_component, so a
 * design is tried with no rows, long and linked cells, right-to-left words and the largest table one can hold.
 *
 * A component's code may read cells by column ID, so every fixture keeps the starting table's columns (their IDs,
 * names, order and alignment) and only the largest adds more after them. IDs are the same on every call.
 */
import type { ComponentDefinition, RichSpan, TableColumn, TableProp, TableRow, TableValue } from '@shared/types';
import { readTable, TABLE_LIMITS } from './table';

export type TableFixture = 'empty' | 'long' | 'rtl' | 'largest';

const LINK = { type: 'url' as const, target: 'https://example.com/' };

/** Cells of the long fixture, taken in turn: a word no line can break, a link, and a sentence that wraps. */
const LONG_CELLS: RichSpan[][] = [
  [{ text: 'PneumonoultramicroscopicsilicovolcanoconiosisSupercalifragilistic' }],
  [{ text: 'Read the ' }, { text: 'full booking terms, cancellation policy and accessibility notes', link: LINK }],
  [
    {
      text: 'A much longer answer than this column was designed for, written to see how the table copes when an author has a great deal to say'
    }
  ]
];

/** Cells of the right-to-left fixture, taken in turn: Arabic words, Arabic with Latin and figures, and a link. */
const RTL_CELLS: RichSpan[][] = [
  [{ text: 'ورشة أساسيات الطين للمبتدئين' }],
  [{ text: 'من 10:00 إلى 12:30 في قاعة ACME رقم 4' }],
  [{ text: 'احجز مكانك الآن', link: LINK }]
];

const LONG_ROWS = 4;
const RTL_ROWS = 3;

/** `count` IDs: those the table has by position, then ones of `prefix` that none of them uses. */
function ids(has: string[], count: number, prefix: string): string[] {
  const taken = new Set(has);
  let n = 0;
  return Array.from({ length: count }, (_, i) => {
    if (i < has.length) return has[i];
    let id: string;
    do id = `${prefix}_sample${++n}`;
    while (taken.has(id));
    taken.add(id);
    return id;
  });
}

function rowsOf(base: TableValue, columns: TableColumn[], count: number, cell: (row: number, column: number) => RichSpan[]): TableRow[] {
  return ids(base.rows.map((r) => r.id).slice(0, count), count, 'row').map((id, r) => ({
    id,
    cells: Object.fromEntries(columns.map((c, i) => [c.id, structuredClone(cell(r, i))]))
  }));
}

/** The fixture made from `base`, the table the component starts with. */
export function tableFixture(base: TableValue, fixture: TableFixture): TableValue {
  const columns = base.columns.map((c) => ({ ...c }));
  if (fixture === 'empty') return { columns, rows: [] };
  if (fixture === 'long') return { columns, rows: rowsOf(base, columns, LONG_ROWS, (r, c) => LONG_CELLS[(r + c) % LONG_CELLS.length]) };
  if (fixture === 'rtl') return { columns, rows: rowsOf(base, columns, RTL_ROWS, (r, c) => RTL_CELLS[(r + c) % RTL_CELLS.length]) };
  const all = ids(
    columns.map((c) => c.id),
    Math.max(columns.length, TABLE_LIMITS.columns),
    'col'
  ).map((id, i) => columns[i] ?? { id, label: `Column ${i + 1}` });
  return { columns: all, rows: rowsOf(base, all, TABLE_LIMITS.rows, (r, c) => [{ text: `Row ${r + 1}, ${c + 1}` }]) };
}

/**
 * The fixture for each table property of `def`, by name, each made from its table in `values` (its default where they
 * have none). A required table is never empty on a placement, so it has no empty form. Only the first table is made
 * the largest: one table of that size tries the component's rendering of it.
 */
export function tableSamples(def: ComponentDefinition, values: Record<string, unknown>, fixture: TableFixture): Record<string, TableValue> {
  const tables = (Object.entries(def.properties).filter(([, s]) => s.type === 'table') as Array<[string, TableProp]>).filter(
    ([, s]) => fixture !== 'empty' || !s.required
  );
  return Object.fromEntries(
    (fixture === 'largest' ? tables.slice(0, 1) : tables).flatMap(([name, schema]) => {
      const base = readTable(Object.hasOwn(values, name) ? values[name] : undefined, readTable(schema.default, { columns: [], rows: [] }));
      return base.columns.length ? [[name, tableFixture(base, fixture)]] : [];
    })
  );
}
