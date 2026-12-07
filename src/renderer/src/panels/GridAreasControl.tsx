import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Plus, X } from 'lucide-react';
import type { StyleValue } from '@shared/types';
import {
  MAX_AREA_TRACKS,
  areaNameError,
  gridAreaRectError,
  gridAreaRects,
  serializeGridAreas,
  type GridAreaRect
} from '@shared/grid-areas';
import { Tooltip } from '../components/Tooltip';

const EDGES = [
  ['columnStart', 'Column start'],
  ['columnEnd', 'Column end'],
  ['rowStart', 'Row start'],
  ['rowEnd', 'Row end']
] as const;
type Edge = (typeof EDGES)[number][0];

/** Where an area sits, in words: "Column 1 to 2, row 1". */
export function areaCells(r: GridAreaRect): string {
  const span = (a: number, b: number) => (a === b ? `${a}` : `${a} to ${b}`);
  return `${r.columnStart === r.columnEnd ? 'Column' : 'Columns'} ${span(r.columnStart, r.columnEnd)}, ${r.rowStart === r.rowEnd ? 'row' : 'rows'} ${span(r.rowStart, r.rowEnd)}`;
}

/** A name no area has yet: area-1, area-2… */
function freshName(rects: GridAreaRect[]): string {
  for (let n = rects.length + 1; ; n++) if (!rects.some((r) => r.name === `area-${n}`)) return `area-${n}`;
}

/** The first cell no area covers, reading across then down, as a one-cell area; null when every cell is taken. */
function freeCell(rects: GridAreaRect[], name: string): GridAreaRect | null {
  for (let row = 1; row <= MAX_AREA_TRACKS; row++)
    for (let column = 1; column <= MAX_AREA_TRACKS; column++) {
      const cell = { name, columnStart: column, columnEnd: column, rowStart: row, rowEnd: row };
      if (!gridAreaRectError(cell, rects)) return cell;
    }
  return null;
}

/**
 * A grid's named areas (#4599): the list, with Add and Remove, and an editor for one area at a time with its name and
 * the cells it covers. Nothing is written until the whole set is valid: a name or placement that cannot be written stays
 * in its field with the reason. A size with no areas of its own shows the ones showing through, and its first change
 * saves a set of its own.
 */
export function GridAreasControl({
  label,
  value,
  under,
  clears,
  describedBy,
  onSet
}: {
  label: string;
  value: StyleValue | undefined;
  /** What shows through where nothing is set here. */
  under: StyleValue | undefined;
  /** Removing the last area removes the rule; otherwise it writes `none`, so no areas from elsewhere come back. */
  clears: boolean;
  describedBy?: string;
  onSet: (v: StyleValue | null) => unknown;
}) {
  // The value sent and not yet back as the saved one, so the list shows it meanwhile ('' for the rule removed).
  const saved = value === undefined ? '' : String(value);
  const [pending, setPending] = useState<string | null>(null);
  useEffect(() => setPending(null), [saved]);
  const shownValue = pending === null ? (value ?? under) : pending === '' ? under : pending;
  const rects = gridAreaRects(shownValue);
  const latest = useRef(rects);
  latest.current = rects;

  // A key per area, kept through a rename, so its editor stays open while its name changes.
  const keys = useRef<number[]>([]);
  const nextKey = useRef(0);
  const known = useRef<string[]>([]);
  const names = rects.map((r) => r.name);
  if (names.join('\n') !== known.current.join('\n')) {
    // Areas the list already had keep their keys; a set from elsewhere (an undo, another size) starts afresh.
    const prior = known.current;
    keys.current = names.map((n, i) => {
      const at = prior.indexOf(n);
      return at >= 0 ? keys.current[at] : prior.length === names.length ? keys.current[i] : nextKey.current++;
    });
    known.current = names;
  }
  while (keys.current.length < rects.length) keys.current.push(nextKey.current++);
  keys.current.length = rects.length;

  const [open, setOpen] = useState<number | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const focus = (selector: string) => requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(selector)?.focus());
  const id = useId();

  const save = (next: GridAreaRect[]) => {
    const text = next.length ? serializeGridAreas(next) : null;
    if (next.length && !text) return false;
    const written = text ?? (clears ? null : 'none');
    setPending(written ?? '');
    const result = onSet(written);
    void Promise.resolve(result).then(
      (r) => (r === null || r === false ? setPending(null) : undefined),
      () => setPending(null)
    );
    return true;
  };

  const add = () => {
    const name = freshName(latest.current);
    const cell = freeCell(latest.current, name);
    if (!cell) return;
    const key = nextKey.current++;
    keys.current = [...keys.current, key];
    known.current = [...known.current, name];
    if (save([...latest.current, cell])) {
      setOpen(key);
      focus(`[data-area-editor="${key}"] input`);
    }
  };
  const remove = (key: number) => {
    const at = keys.current.indexOf(key);
    if (at < 0) return;
    const next = latest.current.filter((_, i) => i !== at);
    keys.current = keys.current.filter((k) => k !== key);
    known.current = next.map((r) => r.name);
    if (open === key) setOpen(null);
    const after = keys.current[Math.min(at, keys.current.length - 1)];
    save(next);
    focus(after === undefined ? '[data-area-add]' : `[data-area="${after}"] [data-area-open]`);
  };
  /** A change to one area, checked against the others first. Returns why it cannot be made, or null once it is. */
  const change = (key: number, rect: GridAreaRect): string | null => {
    const at = keys.current.indexOf(key);
    if (at < 0) return null;
    const others = latest.current.filter((_, i) => i !== at);
    const error = gridAreaRectError(rect, others);
    if (error) return error;
    const was = latest.current[at];
    if (JSON.stringify(was) === JSON.stringify(rect)) return null;
    known.current = latest.current.map((r, i) => (i === at ? rect.name : r.name));
    save(latest.current.map((r, i) => (i === at ? rect : r)));
    return null;
  };

  const count = rects.length === 1 ? '1 area' : `${rects.length || 'No'} areas`;
  return (
    <div className="style-areas" ref={root} role="group" aria-label={label} aria-describedby={describedBy}>
      <div className="style-areas-head">
        <span className="style-areas-count" id={`${id}-count`}>
          {count}
        </span>
        <Tooltip label="Add area">
          <button
            type="button"
            className="icon-btn sm"
            aria-label="Add area"
            data-area-add
            aria-disabled={rects.length >= MAX_AREA_TRACKS * MAX_AREA_TRACKS || undefined}
            onClick={add}
          >
            <Plus aria-hidden="true" />
          </button>
        </Tooltip>
      </div>
      {value === undefined && pending === null && rects.length > 0 && (
        <p className="style-custom-hint">Showing the areas from elsewhere. A change here saves areas of its own.</p>
      )}
      {rects.length > 0 && (
        <ul>
          {rects.map((r, i) => {
            const key = keys.current[i];
            return (
              <li key={key} data-area={key} className="style-area">
                <div className="style-filter-head">
                  <button
                    type="button"
                    className="style-area-open"
                    data-area-open
                    aria-expanded={open === key}
                    aria-controls={`${id}-${key}`}
                    onClick={() => setOpen(open === key ? null : key)}
                  >
                    <span className="style-area-name">{r.name}</span>
                    <span className="style-area-cells">{areaCells(r)}</span>
                  </button>
                  <Tooltip label="Remove">
                    <button type="button" className="icon-btn sm" aria-label={`Remove area ${r.name}`} onClick={() => remove(key)}>
                      <X aria-hidden="true" />
                    </button>
                  </Tooltip>
                </div>
                {open === key && (
                  <AreaEditor
                    id={`${id}-${key}`}
                    areaKey={key}
                    rect={r}
                    onChange={(next) => change(key, next)}
                    onClose={() => {
                      setOpen(null);
                      focus(`[data-area="${key}"] [data-area-open]`);
                    }}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** One area's name and cells, each field committed on Enter or leaving it, and checked before anything is written. */
function AreaEditor({
  id,
  areaKey,
  rect,
  onChange,
  onClose
}: {
  id: string;
  areaKey: number;
  rect: GridAreaRect;
  onChange: (next: GridAreaRect) => string | null;
  onClose: () => void;
}) {
  const [name, setName] = useState(rect.name);
  const [edges, setEdges] = useState<Record<Edge, string>>(() => edgeText(rect));
  const [problem, setProblem] = useState<string | null>(null);
  const problemId = useId();
  // The saved area changing (a commit landing, an undo) brings the fields to it.
  const savedKey = JSON.stringify(rect);
  useEffect(() => {
    setName(rect.name);
    setEdges(edgeText(rect));
    setProblem(null);
  }, [savedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const commit = (nextName: string, nextEdges: Record<Edge, string>) => {
    // An emptied name puts the area's name back.
    if (!nextName) {
      setName(rect.name);
      nextName = rect.name;
    }
    const nameError = areaNameError(nextName);
    if (nameError) return setProblem(nameError);
    const n = (e: Edge) => (/^\d+$/.test(nextEdges[e].trim()) ? Number(nextEdges[e].trim()) : NaN);
    const next: GridAreaRect = {
      name: nextName,
      columnStart: n('columnStart'),
      columnEnd: n('columnEnd'),
      rowStart: n('rowStart'),
      rowEnd: n('rowEnd')
    };
    setProblem(onChange(next));
  };
  const keys = (e: KeyboardEvent<HTMLInputElement>, edge?: Edge) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      commit(name, edges);
      return;
    }
    if (!edge || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    const now = Number(edges[edge]) || rect[edge];
    const stepped = Math.min(MAX_AREA_TRACKS, Math.max(1, now + (e.key === 'ArrowUp' ? 1 : -1)));
    const next = { ...edges, [edge]: String(stepped) };
    setEdges(next);
    commit(name, next);
  };

  return (
    <div className="style-area-editor" id={id} role="group" aria-label={`Edit area ${rect.name}`} data-area-editor={areaKey}>
      <label className="style-area-field">
        <span>Name</span>
        <input
          className={`input sm mono${problem ? ' is-invalid' : ''}`}
          value={name}
          spellCheck={false}
          aria-invalid={!!problem || undefined}
          aria-describedby={problem ? problemId : undefined}
          // Spaces would split the name into two cells, so they never go in.
          onChange={(e) => setName(e.target.value.replace(/\s+/g, ''))}
          onBlur={() => commit(name, edges)}
          onKeyDown={(e) => keys(e)}
        />
      </label>
      <div className="style-area-edges">
        {EDGES.map(([edge, words]) => (
          <label className="style-area-field" key={edge}>
            <span>{words}</span>
            <input
              className={`input sm${problem ? ' is-invalid' : ''}`}
              inputMode="numeric"
              value={edges[edge]}
              aria-invalid={!!problem || undefined}
              aria-describedby={problem ? problemId : undefined}
              onChange={(e) => setEdges({ ...edges, [edge]: e.target.value.replace(/\s+/g, '') })}
              onBlur={() => commit(name, edges)}
              onKeyDown={(e) => keys(e, edge)}
            />
          </label>
        ))}
      </div>
      {problem && (
        <div className="field-error style-custom-error" id={problemId} role="alert">
          {problem}
        </div>
      )}
      <button type="button" className="btn sm" onClick={onClose}>
        Done
      </button>
    </div>
  );
}

const edgeText = (r: GridAreaRect): Record<Edge, string> => ({
  columnStart: String(r.columnStart),
  columnEnd: String(r.columnEnd),
  rowStart: String(r.rowStart),
  rowEnd: String(r.rowEnd)
});

const CUSTOM = '\u0000custom';

/**
 * A grid item's Grid area: one of the names its grid gives its areas, Auto to place it as its order says, or a name
 * typed in (for areas a size or placement not shown here gives the grid). A name its grid does not have is kept, and
 * said so.
 */
export function GridAreaControl({
  label,
  value,
  underText,
  names,
  describedBy,
  onSet
}: {
  label: string;
  value: StyleValue | undefined;
  /** What shows through where nothing is set here. */
  underText: string;
  /** The named areas of the grid around the item, at the sizes the edit reaches. */
  names: string[];
  describedBy?: string;
  onSet: (v: StyleValue | null) => unknown;
}) {
  const set = typeof value === 'string' ? value : undefined;
  const [custom, setCustom] = useState(false);
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const problemId = useId();
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setCustom(false);
    setProblem(null);
  }, [set]);
  useEffect(() => {
    if (custom) field.current?.focus();
  }, [custom]);
  const missing = set !== undefined && set !== 'auto' && !names.includes(set);
  const commit = () => {
    const name = text.trim();
    if (!name) return setCustom(false);
    const error = name === 'auto' ? null : areaNameError(name);
    if (error) return setProblem(error);
    setProblem(null);
    if (name === set) setCustom(false);
    else onSet(name);
  };
  return (
    <div className="style-area-pick">
      <select
        className={`select sm grow style-select${set === undefined ? ' is-inherited' : ' is-set'}`}
        value={custom ? CUSTOM : (set ?? '')}
        aria-label={label}
        aria-describedby={describedBy}
        onChange={(e) => {
          const v = e.target.value;
          if (v === CUSTOM) {
            setText(set && set !== 'auto' ? set : '');
            setProblem(null);
            setCustom(true);
          } else onSet(v === '' ? null : v);
        }}
      >
        <option value="">{underText || 'Not placed by name'}</option>
        <option value="auto">Auto</option>
        {missing && <option value={set}>{set} (not in this grid)</option>}
        {names.length > 0 && (
          <optgroup label="This grid's areas">
            {names.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </optgroup>
        )}
        <option value={CUSTOM}>Custom name…</option>
      </select>
      {custom && (
        <input
          ref={field}
          className={`input sm mono${problem ? ' is-invalid' : ''}`}
          value={text}
          spellCheck={false}
          placeholder="For example main"
          aria-label={`${label} name`}
          aria-invalid={!!problem || undefined}
          aria-describedby={problem ? problemId : undefined}
          onChange={(e) => setText(e.target.value.replace(/\s+/g, ''))}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setCustom(false);
              setProblem(null);
            }
          }}
        />
      )}
      {problem && (
        <div className="field-error style-custom-error" id={problemId} role="alert">
          {problem}
        </div>
      )}
    </div>
  );
}

/** A set of named areas in words: "No areas", or how many and their names. */
export function describeGridAreas(value: StyleValue): string {
  const rects = gridAreaRects(value);
  if (!rects.length) return 'No areas';
  return `${rects.length === 1 ? '1 area' : `${rects.length} areas`} (${rects.map((r) => r.name).join(', ')})`;
}
