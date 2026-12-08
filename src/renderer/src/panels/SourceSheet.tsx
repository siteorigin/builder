/**
 * A Google Sheet or CSV link's table, as Connect external source shows it once a Test has read it (#4556): what
 * separates its cells, the row that names its columns, and what each column holds, so the author can choose where an
 * entry's ID, title and address are read from before connecting it.
 */
import { COLUMN_TYPE_WORDS, DELIMITER_WORDS, type SourceTable } from '@shared/csv-source';
import { Facts } from '../components/ui';

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

export function SheetPreview({ table, stale }: { table: SourceTable; stale: boolean }) {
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
  const known = table.columns.some((c) => c.path === value);
  const fallbackColumn = fallback ? table.columns.find((c) => c.path === fallback) : undefined;
  return (
    <select id={id} className="select" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">
        {fallbackColumn ? `${fallbackColumn.label} (the default)` : fallback ? `Not read: the sheet has no ${fallback} column` : 'Not read'}
      </option>
      {table.columns.map((c) => (
        <option key={c.path} value={c.path}>
          {c.label}
        </option>
      ))}
      {value && !known && <option value={value}>{value} (not a column of the sheet)</option>}
    </select>
  );
}
