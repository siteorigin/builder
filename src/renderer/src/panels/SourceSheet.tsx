/**
 * A Google Sheet or CSV link's table, as Connect external source shows it once a Test has read it (#4556): what
 * separates its cells, the row that names its columns, and what each column holds, so the author can choose where an
 * entry's ID, title and address are read from before connecting it.
 */
import { COLUMN_TYPE_WORDS, DELIMITER_WORDS, type SourceTable } from '@shared/csv-source';
import { Facts } from '../components/ui';
import { listOf } from '../lib/list-of';

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

/** What each detail a column may be suggested for is called in the offer. */
const SUGGESTED_WORDS: Readonly<Record<string, string>> = { externalId: 'the ID', title: 'the title', slug: 'the address' };

/**
 * Each column's name as a choice shows it: its name, and its place too where another's reads the same once its spaces
 * are run together (`Sales Region` and `Sales  Region`), so the two are never told apart only by what can't be seen.
 */
function columnNames(table: SourceTable): Map<string, string> {
  const shown = (label: string) => label.replace(/\s+/g, ' ');
  const count = new Map<string, number>();
  for (const c of table.columns) count.set(shown(c.label), (count.get(shown(c.label)) ?? 0) + 1);
  return new Map(
    table.columns.map((c, i) => [c.path, (count.get(shown(c.label)) ?? 0) > 1 ? `${shown(c.label)} (column ${i + 1})` : shown(c.label)])
  );
}

export function SheetPreview({
  table,
  stale,
  suggested,
  onUse,
  listId
}: {
  table: SourceTable;
  stale: boolean;
  /** Columns that plainly hold the ID, title or address, by mapping key, offered while none is chosen for them. */
  suggested: Readonly<Record<string, string>>;
  onUse: () => void;
  /** The id of the list of columns the dialog's other boxes offer as they are typed in. */
  listId: string;
}) {
  const names = columnNames(table);
  const offers = Object.entries(suggested).flatMap(([k, path]) =>
    Object.hasOwn(SUGGESTED_WORDS, k) ? [`${SUGGESTED_WORDS[k]} from “${names.get(path) ?? path}”`] : []
  );
  return (
    <section className={`sd-sheet${stale ? ' stale' : ''}`} aria-label="The sheet’s columns" data-testid="source-sheet">
      <Facts className="sd-sheet-facts">
        <span>Cells separated by {DELIMITER_WORDS[table.delimiter].toLowerCase()}</span>
        <span>Column names in row {table.headerRow}</span>
        <span>{plural(table.rows, 'row of entries', 'rows of entries')}</span>
      </Facts>
      <table className="sd-sheet-columns">
        <caption className="sr-only">Each column the sheet has, and what its cells hold</caption>
        <thead>
          <tr>
            <th scope="col">Column</th>
            <th scope="col">Holds</th>
          </tr>
        </thead>
        <tbody>
          {table.columns.map((c) => (
            <tr key={c.path}>
              <td>
                {c.label}
                {/* A name a path can't read as written is read by another, which a mapping names. */}
                {c.path !== c.label && (
                  <>
                    {' '}
                    <span className="sd-sheet-path">
                      read as <code>{c.path}</code>
                    </span>
                  </>
                )}
              </td>
              <td className="sd-sheet-type">{COLUMN_TYPE_WORDS[c.type]}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {stale && <p className="sd-part-hint">From an earlier Test. Test the settings again to read the sheet as it is now.</p>}
      {offers.length > 0 && (
        <p className="sd-part-hint" data-testid="source-sheet-suggested">
          By their names, {listOf(offers)} would be read.{' '}
          <button type="button" className="link-btn" onClick={onUse}>
            Use {offers.length === 1 ? 'this column' : 'these columns'}
          </button>
        </p>
      )}
      <datalist id={listId}>
        {table.columns.map((c) => (
          <option key={c.path} value={c.path} label={names.get(c.path)} />
        ))}
      </datalist>
    </section>
  );
}

/**
 * A choice of the sheet's columns for where a detail is read from, in place of typing its path: none (its default, or
 * nothing), each column, and the path the form already has when it is no column of the sheet, so nothing is lost.
 */
export function ColumnSelect({
  id,
  table,
  value,
  fallback,
  onChange
}: {
  id: string;
  table: SourceTable;
  value: string;
  /** What is read when no column is chosen: the kind's default path, or nothing. */
  fallback: string | undefined;
  onChange: (path: string) => void;
}) {
  // As the form saves it: a path typed with spaces around it is the same column.
  const chosen = value.trim();
  const known = table.columns.some((c) => c.path === chosen);
  const names = columnNames(table);
  const fallbackColumn = fallback ? table.columns.find((c) => c.path === fallback) : undefined;
  const fallbackName = fallbackColumn ? names.get(fallbackColumn.path) : undefined;
  return (
    <select id={id} className="select" value={chosen} onChange={(e) => onChange(e.target.value)}>
      <option value="">
        {fallbackName ? `${fallbackName} (the default)` : fallback ? `Not read: the sheet has no ${fallback} column` : 'Not read'}
      </option>
      {table.columns.map((c) => (
        <option key={c.path} value={c.path}>
          {names.get(c.path)}
        </option>
      ))}
      {chosen && !known && <option value={chosen}>{chosen} (not a column of the sheet)</option>}
    </select>
  );
}
