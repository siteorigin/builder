/**
 * Reading a table's cells and columns wherever they are shown or searched: tolerant of a damaged saved value, so a
 * reader never fails on one (the engine reports it, see pipeline/validate.ts TABLE_DAMAGED).
 */
import type { ComponentDefinition, LinkValue, RichSpan, TableAlign } from './types';
import { cleanSpans, spansText } from './richtext';

const isLink = (v: unknown): v is LinkValue =>
  !!v && typeof v === 'object' && typeof (v as LinkValue).type === 'string' && typeof (v as LinkValue).target === 'string';

/** A cell's spans as saved: text or a number reads as its words, and anything that is not a span is left out. */
export function cellSpans(v: unknown): RichSpan[] {
  if (typeof v === 'string' || typeof v === 'number') return cleanSpans([{ text: String(v).replace(/\s*\n\s*/g, ' ') }]);
  if (!Array.isArray(v)) return [];
  return cleanSpans(
    v.flatMap((x): RichSpan[] => {
      if (!x || typeof x !== 'object' || typeof (x as RichSpan).text !== 'string') return [];
      const s = x as RichSpan;
      return [
        {
          text: s.text.replace(/\n/g, ' '),
          ...(s.strong === true ? { strong: true } : {}),
          ...(s.em === true ? { em: true } : {}),
          ...(isLink(s.link) ? { link: s.link } : {})
        }
      ];
    })
  );
}

/**
 * Whether a component's markup shows this property's table in full (TableProp.published): the one test of a table
 * that is page content, for checks, find and replace, sample review and the table projection (generator/table-content.ts).
 */
export const publishesTable = (def: Pick<ComponentDefinition, 'properties'>, prop: string): boolean => {
  const schema = Object.hasOwn(def.properties, prop) ? def.properties[prop] : undefined;
  return schema?.type === 'table' && schema.published === true;
};

/**
 * The column whose cell holds a group heading's words (TableRow.groupColumnId), or undefined for an ordinary row. A
 * damaged heading (one naming a column the table does not have, or with words in another cell) shows as an ordinary
 * row, everywhere a table is read, so no words it holds are hidden: the engine reads it so too (engine/table.ts).
 */
export function groupColumnOf(row: unknown, columns: ReadonlyArray<{ id: unknown }>): string | undefined {
  if (!row || typeof row !== 'object') return undefined;
  const { groupColumnId: g, cells } = row as { groupColumnId?: unknown; cells?: unknown };
  if (typeof g !== 'string' || !columns.some((c) => c.id === g)) return undefined;
  const byId = cells && typeof cells === 'object' && !Array.isArray(cells) ? (cells as Record<string, unknown>) : {};
  const other = columns.some((c) => c.id !== g && typeof c.id === 'string' && Object.hasOwn(byId, c.id) && cellWords(byId[c.id]).trim());
  return other ? undefined : g;
}

/** A cell's words, as a visitor reads them: no marks, no destinations. */
export const cellWords = (v: unknown): string => spansText(cellSpans(v));

/** Where a column's header and cells sit: `start` unless it says `center` or `end`. */
export const columnAlign = (c: unknown): 'start' | TableAlign => {
  const a = c && typeof c === 'object' ? (c as { align?: unknown }).align : undefined;
  return a === 'center' || a === 'end' ? a : 'start';
};

/**
 * Why a property schema's `published` mark (TableProp.published) cannot stand, or null when it can or there is none.
 * Only a table property is shown in full or not, never a `field` of a list or object. Asked for, `false` is the same
 * as leaving it out; a `stored` schema (a theme's, or one in a component package), kept as it is written, has only
 * `true` or nothing.
 */
export function publishedProblem(schema: { type?: unknown; published?: unknown }, stored = false, field = false): string | null {
  if (schema.published === undefined || (schema.published === false && !stored)) return null;
  if (schema.published !== true) return stored ? 'published must be true, or left out' : 'published must be true or false';
  // A list's or an object's field holds no table (1.0 has none there), so none of them is published.
  return schema.type === 'table' && !field ? null : 'only a table property can be published';
}
