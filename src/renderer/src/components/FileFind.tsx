import { useId, useRef } from 'react';
import { Search, X } from 'lucide-react';
import type { AssetSort } from '@shared/asset-order';
import { Tooltip } from './Tooltip';

/** The orders the file tabs (Videos, Fonts, Documents, Audio) offer. */
export const FILE_SORTS = [
  { value: 'newest', label: 'Newest first' },
  { value: 'name', label: 'Name (A–Z)' },
  { value: 'largest', label: 'Largest first' },
  { value: 'smallest', label: 'Smallest first' }
] as const satisfies ReadonlyArray<{ value: AssetSort; label: string }>;

export type FileSort = (typeof FILE_SORTS)[number]['value'];

/** What one file tab is searching for and how it is ordered: each tab's own, kept while the project is open. */
export interface FileView {
  q: string;
  sort: FileSort;
}

export const FILE_VIEW: FileView = { q: '', sort: 'name' };

/**
 * Search and Sort above a file tab's list, pinned as the images' are. `found` says how many of `total` the search
 * leaves, in words (nothing without a search).
 */
export function FileFind({
  noun,
  view,
  onView,
  found,
  total,
  one
}: {
  /** What the tab lists, one and many: "document", "documents". */
  one: string;
  noun: string;
  view: FileView;
  onView: (view: FileView) => void;
  found: number;
  total: number;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const searching = !!view.q.trim();
  return (
    <div className="asset-tools file-find">
      <div className={`search${view.q ? ' has-query' : ''}`}>
        <Search />
        <input
          ref={input}
          className="input"
          type="search"
          placeholder={`Search ${noun}`}
          value={view.q}
          onChange={(e) => onView({ ...view, q: e.target.value })}
          aria-label={`Search ${noun} by name or file name`}
        />
        {view.q && (
          <Tooltip label="Clear">
            <button
              type="button"
              className="icon-btn sm search-clear"
              aria-label="Clear search"
              onClick={() => {
                onView({ ...view, q: '' });
                input.current?.focus();
              }}
            >
              <X />
            </button>
          </Tooltip>
        )}
      </div>
      <div className="asset-order">
        <label className="asset-order-label" htmlFor={`${id}-sort`}>
          Sort
        </label>
        <select
          id={`${id}-sort`}
          className="select sm asset-order-sort"
          value={view.sort}
          onChange={(e) => onView({ ...view, sort: FILE_SORTS.find((s) => s.value === e.target.value)?.value ?? view.sort })}
        >
          {FILE_SORTS.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
      </div>
      <p className={searching && found ? 'asset-result' : 'sr-only'} role="status">
        {searching ? `${found} of ${total} ${total === 1 ? one : noun}` : ''}
      </p>
    </div>
  );
}

/** What a search that finds no file says, with the way back to every file. */
export function NoFiles({ noun, view, onView }: { noun: string; view: FileView; onView: (view: FileView) => void }) {
  return (
    <div className="asset-nomatch">
      <p>
        No {noun} match “{view.q.trim()}”.
      </p>
      <button
        className="btn btn-sm"
        onClick={() => {
          onView({ ...view, q: '' });
          // The button goes with the message: the search it cleared takes the focus.
          document.querySelector<HTMLElement>('.file-find input')?.focus();
        }}
      >
        Clear search
      </button>
    </div>
  );
}
