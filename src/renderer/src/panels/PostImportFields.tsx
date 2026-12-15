import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { Search, X } from 'lucide-react';
import type { PostImportCustomField, PostImportFieldSample } from '@shared/api';
import { Facts, Segmented } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { enterToggles, ReviewJump } from './ImportReview';

/**
 * Choosing a WordPress export's custom fields (#3879, #6151): one row a field, its name, a few of its values in the export,
 * what kind of field it becomes and how many posts have it, in columns that line up down the list, so the author can
 * recognise their own data and compare fields whose names are nearly the same. A long list (a listings plugin's thirty
 * keys) also says how many are chosen, finds a field by its name or a value, shows the chosen ones alone to check them,
 * and sets the fields that share the first words of their names under those words.
 */

/** From this many fields the list is long: it counts the chosen ones, finds a field and groups them by name. */
export const LONG_FIELDS = 10;

/** What each kind of custom field holds, as the review names it. */
export const FIELD_KINDS: Record<PostImportCustomField['type'], string> = {
  string: 'Text',
  number: 'Number',
  boolean: 'Yes or no',
  date: 'Date',
  link: 'Link',
  enum: 'Choice'
};
/** What a list of each kind of custom field holds (#6204), as the review names it. */
export const LIST_KINDS: Record<PostImportCustomField['type'], string> = {
  string: 'List of text',
  number: 'List of numbers',
  boolean: 'List of yes or no',
  date: 'List of dates',
  link: 'List of links',
  enum: 'List of choices'
};

const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** A run of fields under the first words of their names, or none (`name` null) for a short list or the rest. */
export interface FieldGroup {
  name: string | null;
  fields: PostImportCustomField[];
}

/**
 * The fields of a long list set under the first words their names share (#6151): the longest run of two or more words
 * three or more fields are named by or start with (Property address, Property price), else the first word two or more start with
 * (Property, Agent, Site), else with the rest. Groups that share a first word stay together, in the order their fields
 * first come, and each keeps its fields in the export's order. A short list, or one whose fields would all fall in one
 * group, is not grouped.
 */
export function fieldGroups(fields: readonly PostImportCustomField[]): FieldGroup[] {
  if (fields.length < LONG_FIELDS) return [{ name: null, fields: [...fields] }];
  const words = (f: PostImportCustomField) => f.label.split(/\s+/).filter(Boolean);
  // How many fields are named by each run of first words, or start with it.
  const counts = new Map<string, number>();
  for (const f of fields) {
    const w = words(f);
    for (let n = 1; n <= w.length; n++) {
      const k = w.slice(0, n).join(' ').toLowerCase();
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  }
  const prefixOf = (f: PostImportCustomField): string | null => {
    const w = words(f);
    // The longest run of two words or more three fields share, the field named by it among them (Property price, beside
    // its global, view and display), else the first word two share.
    for (let n = w.length; n >= 2; n--) if ((counts.get(w.slice(0, n).join(' ').toLowerCase()) ?? 0) >= 3) return w.slice(0, n).join(' ');
    return w.length && (counts.get(w[0].toLowerCase()) ?? 0) >= 2 ? w[0] : null;
  };
  const groups = new Map<string, FieldGroup>();
  const rest: PostImportCustomField[] = [];
  for (const f of fields) {
    const name = prefixOf(f);
    if (!name) {
      rest.push(f);
      continue;
    }
    const key = name.toLowerCase();
    if (!groups.has(key)) groups.set(key, { name, fields: [] });
    groups.get(key)!.fields.push(f);
  }
  if (groups.size + (rest.length ? 1 : 0) < 2) return [{ name: null, fields: [...fields] }];
  // Groups sharing a first word together, in the order that word first comes.
  const first = (g: FieldGroup) => g.name!.split(' ')[0].toLowerCase();
  const wordAt = new Map<string, number>();
  for (const g of groups.values()) if (!wordAt.has(first(g))) wordAt.set(first(g), wordAt.size);
  const sorted = [...groups.values()].sort((a, b) => wordAt.get(first(a))! - wordAt.get(first(b))!);
  return rest.length ? [...sorted, { name: null, fields: rest }] : sorted;
}

/**
 * A field's name under its group's words: the rest of it, with a capital. The field named as its group is, its group's
 * last word (Price, under Property price).
 */
export function shortName(label: string, group: string | null): string {
  if (!group) return label;
  const named = label.toLowerCase();
  const g = group.toLowerCase();
  const rest = named === g ? group.split(' ').at(-1)! : named.startsWith(`${g} `) ? label.slice(group.length).trim() : '';
  return rest ? rest[0].toUpperCase() + rest.slice(1) : label;
}

/** Whether field `f` matches what was typed to find one: its name, its meta key or one of its examples. */
const matches = (f: PostImportCustomField, q: string) => !q || [f.label, f.key, ...f.values].some((t) => t.toLowerCase().includes(q));

/** About how many characters of examples a row has room for: the first always shows, the next only while they fit. */
const VALUE_ROOM = 56;

/**
 * An example as a row shows it: a web address by its site and the last part of its path, which tell one from another
 * (`https://riverside.example/…/open-day`), anything else as the export has it.
 */
export function shownValue(v: string, q = ''): string {
  const at = q ? v.toLowerCase().indexOf(q) : -1;
  if (at >= 0) {
    // Found by what it holds: the part found, with what is round it as far as the row has room, so the row says why.
    const short = /^https?:\/\//i.test(v) ? shortUrl(v) : v;
    if (short.length <= VALUE_ROOM && short.toLowerCase().includes(q)) return short;
    return around(v, at, q.length);
  }
  return /^https?:\/\//i.test(v) ? shortUrl(v) : v;
}

/** About VALUE_ROOM characters of `v` round the `len` from `at`, an ellipsis where it is cut. */
function around(v: string, at: number, len: number): string {
  if (v.length <= VALUE_ROOM) return v;
  const start = Math.max(0, Math.min(at - Math.floor((VALUE_ROOM - len) / 3), v.length - VALUE_ROOM));
  const end = Math.min(v.length, start + VALUE_ROOM);
  return `${start > 0 ? '…' : ''}${v.slice(start, end).trim()}${end < v.length ? '…' : ''}`;
}

function shortUrl(v: string): string {
  try {
    const u = new URL(v);
    const parts = u.pathname.split('/').filter(Boolean);
    return parts.length > 1 ? `${u.origin}/…/${parts.at(-1)}${u.search ? '?…' : ''}` : v;
  } catch {
    return v;
  }
}

/**
 * The examples a row shows (#6151): the first, then the next while they fit its room, each as shownValue says. While a
 * field is being found by what it holds, the example that matched shows alone, the row's room its own, so the row shows
 * why it is there.
 */
export function fittedValues(values: readonly string[], q = ''): string[] {
  const hit = q ? values.findIndex((v) => v.toLowerCase().includes(q)) : -1;
  if (hit >= 0) return [shownValue(values[hit], q)];
  const out: string[] = [];
  let used = 0;
  for (const v of values) {
    const s = shownValue(v, q);
    if (out.length && used + s.length > VALUE_ROOM) break;
    out.push(s);
    used += s.length;
  }
  return out;
}

export function CustomFieldList({
  id,
  fields: offered,
  chosen,
  onChange,
  disabled,
  collection,
  listRef,
  sample
}: {
  /** Names the list's parts: the review's ID. */
  id: string;
  fields: readonly PostImportCustomField[];
  chosen: readonly string[];
  /** The keys chosen, in any order. */
  onChange: (keys: string[]) => void;
  disabled: boolean;
  /** The collection the chosen fields become fields of. */
  collection: string;
  listRef: Ref<HTMLDivElement>;
  /** The sample of what the chosen fields bring, while it is up to date: its heading's ID and how many posts it shows. */
  sample?: { to: string; posts: number };
}) {
  const uid = useId();
  const long = offered.length >= LONG_FIELDS;
  const groups = useMemo(() => fieldGroups(offered), [offered]);
  const [query, setQuery] = useState('');
  // Showing the chosen ones alone: those chosen when it was asked for, so a field unticked to check it stays in place
  // until the review is read again.
  const [only, setOnly] = useState<ReadonlySet<string> | null>(null);
  const [readFor, setReadFor] = useState(id);
  const findRef = useRef<HTMLInputElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  if (readFor !== id) {
    setReadFor(id);
    if (only) setOnly(new Set(chosen));
  }
  const q = long ? query.trim().toLowerCase() : '';
  // A short list has no bar, so it shows every field, whatever was asked of a longer one before.
  const shown = (f: PostImportCustomField) => !long || ((!only || only.has(f.key)) && matches(f, q));
  const visible = offered.filter(shown).length;
  const toggle = (key: string, on: boolean) => onChange(on ? [...chosen, key] : chosen.filter((k) => k !== key));
  // Narrowed while the bar is held part way down the list: back to the list's start, so the fields found are in view.
  useEffect(() => {
    const picker = pickerRef.current;
    const bar = barRef.current;
    if (!picker || !bar || picker.getBoundingClientRect().top >= bar.getBoundingClientRect().top - 1) return;
    picker.scrollIntoView({ block: 'start' });
  }, [q, only]);

  const row = (f: PostImportCustomField, group: string | null) => {
    // By its place in the list: a meta key may hold a space, which an ID list can't.
    const rowId = `${uid}-${offered.indexOf(f)}`;
    const name = shortName(f.label, group);
    const values = fittedValues(f.values, q);
    const kind = `${(f.list ? LIST_KINDS : FIELD_KINDS)[f.type]}${f.existing ? ', fills its field' : ''}${f.chosen && f.relabel ? ', takes the export’s choices' : ''}`;
    return (
      // The meta key it is kept by in WordPress, in the app's tooltip (#2973).
      <Tooltip key={f.key} state={`Meta key: ${f.key}`} side="bottom" align="start">
        <label className="post-import-field" data-field-key={f.key}>
          <span className="post-import-field-pick">
            <input
              type="checkbox"
              data-field-key={f.key}
              checked={chosen.includes(f.key)}
              disabled={disabled}
              onChange={(e) => toggle(f.key, e.target.checked)}
              onKeyDown={(e) => enterToggles(e, () => toggle(f.key, !chosen.includes(f.key)))}
              aria-labelledby={`${rowId}-name`}
              aria-describedby={`${rowId}-values ${rowId}-type ${rowId}-count`}
            />
            {/* Under its group's words, the rest of its name; read whole. */}
            <span className="post-import-field-name" id={`${rowId}-name`}>
              {name === f.label ? (
                name
              ) : (
                <>
                  <span className="sr-only">{f.label}</span>
                  <span aria-hidden="true">{name}</span>
                </>
              )}
            </span>
          </span>
          <span className={`post-import-field-values${values.length === 1 ? ' one' : ''}`} id={`${rowId}-values`}>
            {values.length ? (
              <Facts>
                {values.map((v, i) => (
                  <span key={i} className="post-import-field-value">
                    {v}
                  </span>
                ))}
              </Facts>
            ) : (
              <span className="post-import-field-none">No values</span>
            )}
          </span>
          <span className="post-import-field-type" id={`${rowId}-type`}>
            {kind}
            <span className="sr-only">, </span>
          </span>
          <span className="post-import-field-count" id={`${rowId}-count`}>{`in ${plural(f.count, 'post', 'posts')}`}</span>
        </label>
      </Tooltip>
    );
  };

  const list = (
    <div
      className="post-import-fields"
      role="group"
      aria-labelledby={`post-import-fields-title-${id}`}
      data-testid="post-import-fields"
      id={`${id}-fields-list`}
      ref={listRef}
    >
      {groups.map((g, gi) => {
        const rows = g.fields.filter(shown);
        if (!rows.length) return null;
        if (!g.name && groups.length === 1) return <Fragment key={gi}>{rows.map((f) => row(f, null))}</Fragment>;
        const headId = `${uid}-group-${gi}`;
        const picked = g.fields.filter((f) => chosen.includes(f.key)).length;
        return (
          <div key={gi} className="post-import-field-group" role="group" aria-labelledby={headId}>
            <div className="post-import-field-group-head">
              <span className="post-import-field-group-name" id={headId}>
                {g.name ?? 'Other fields'}
              </span>
              <span className="post-import-field-group-count">{`${picked} of ${g.fields.length} chosen`}</span>
            </div>
            {rows.map((f) => row(f, g.name))}
          </div>
        );
      })}
      {!visible && (
        <p className="post-import-choice-note post-import-fields-empty" role="status">
          {q ? `No ${only ? 'chosen ' : ''}field has “${query.trim()}” in its name or examples.` : 'None of the fields is chosen.'}
          {only && (
            <>
              {' '}
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setOnly(null);
                  setQuery('');
                  findRef.current?.focus();
                }}
              >
                Show all fields
              </button>
            </>
          )}
        </p>
      )}
    </div>
  );

  return (
    <>
      <p className="post-import-choice-note post-import-fields-intro">
        {`Choose which fields to add to ${collection}. Each post keeps its own values. Examples come from your export.`}
      </p>
      {!long ? (
        list
      ) : (
        // The bar is held at the top while the list scrolls under it, and leaves with the list.
        <div className="post-import-fields-picker" ref={pickerRef}>
          <div className="post-import-fields-bar" ref={barRef}>
            <span className="post-import-fields-count" aria-live="polite">
              {`${chosen.length} of ${offered.length} chosen`}
              {/* While finding, how many fields it found. */}
              {q && <span className="post-import-fields-found">{`, ${plural(visible, 'field', 'fields')} found`}</span>}
            </span>
            <Segmented
              value={only ? 'chosen' : 'all'}
              label="Fields shown"
              options={[
                { value: 'all', label: 'All' },
                { value: 'chosen', label: 'Chosen', disabled: !chosen.length && !only }
              ]}
              onChange={(v) => setOnly(v === 'chosen' ? new Set(chosen) : null)}
            />
            {sample && (
              <ReviewJump to={sample.to} label={`Preview the chosen fields in ${plural(sample.posts, 'post', 'posts')}`}>
                {`Preview ${plural(sample.posts, 'post', 'posts')}`}
              </ReviewJump>
            )}
            <div className={`search post-import-fields-find${query ? ' has-query' : ''}`}>
              <Search aria-hidden="true" />
              <input
                ref={findRef}
                id={`${id}-fields-find`}
                className="input"
                type="text"
                placeholder="Find a field"
                aria-label="Find a field by its name or an example"
                aria-controls={`${id}-fields-list`}
                value={query}
                spellCheck={false}
                onChange={(e) => {
                  setQuery(e.target.value);
                  // A new search within Chosen is of the fields chosen now, not of those chosen when Chosen was picked.
                  if (only) setOnly(new Set(chosen));
                }}
                onKeyDown={(e) => {
                  // Escape empties it first, rather than closing the review.
                  if (e.key === 'Escape' && query) {
                    e.preventDefault();
                    e.stopPropagation();
                    setQuery('');
                  }
                }}
              />
              {query && (
                <Tooltip label="Clear">
                  <button
                    type="button"
                    className="icon-btn sm search-clear"
                    aria-label="Clear the field search"
                    onClick={() => {
                      // The button goes with the search, so focus goes back to the search rather than the dialog's start.
                      setQuery('');
                      findRef.current?.focus();
                    }}
                  >
                    <X />
                  </button>
                </Tooltip>
              )}
            </div>
          </div>
          {list}
        </div>
      )}
    </>
  );
}

/**
 * What the chosen fields bring to a few of the new posts (#6146), set out to compare (#6151): a row a field and a column
 * a post, each value as the import brings it and what became of the rest under it. A post without the field says so,
 * and so does a field none of these posts has.
 */
export function CustomFieldSampleTable({
  id,
  sample,
  fields,
  back
}: {
  /** The heading's ID, which the list's Preview leads to. */
  id: string;
  sample: readonly PostImportFieldSample[];
  fields: readonly PostImportCustomField[];
  /** The ID of the fields' heading, to lead back to from a long list's sample. */
  back?: string;
}): ReactNode {
  const keys = fields.filter((f) => f.chosen);
  const long = fields.length >= LONG_FIELDS;
  return (
    <div className="post-import-field-sample" data-testid="post-import-field-sample">
      <div className="post-import-field-sample-head">
        <p className="post-import-choice-note post-import-field-sample-title" id={id}>
          {sample.length === 1 ? 'Your chosen fields in one of the new posts' : `Your chosen fields in ${sample.length} of the new posts`}
        </p>
        {long && back && (
          <ReviewJump to={back} label="Back to the custom fields">
            Back to the fields
          </ReviewJump>
        )}
      </div>
      <table className="post-import-field-sample-table" aria-labelledby={id}>
        <thead>
          <tr>
            {/* How many fields it shows, held with the posts' names, so a long sample says how much is still below. */}
            <td className="post-import-field-sample-corner">{long ? plural(keys.length, 'field', 'fields') : null}</td>
            {sample.map((p, i) => (
              <th key={i} scope="col">
                {p.title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {keys.map((f) => {
            const has = sample.map((p) => p.fields.find((y) => y.key === f.key));
            return (
              <tr key={f.key}>
                <th scope="row">{f.label}</th>
                {has.every((x) => !x) ? (
                  <td colSpan={sample.length} data-field-key={f.key}>
                    <span className="post-import-field-none">
                      {sample.length === 1 ? 'No value in this post' : 'No value in these posts'}
                    </span>
                  </td>
                ) : (
                  has.map((x, i) => (
                    <td key={i} data-field-key={f.key}>
                      {!x ? (
                        <span className="post-import-field-none">No value</span>
                      ) : (
                        <>
                          {!!x.values.length && (
                            <Facts>
                              {x.values.map((v, j) => (
                                <span key={j}>{v.to !== undefined ? `links to “${v.to}”` : v.text}</span>
                              ))}
                            </Facts>
                          )}
                          {x.notes?.map((n, j) => (
                            <span key={j} className="post-import-field-sample-note">
                              {n}
                            </span>
                          ))}
                        </>
                      )}
                    </td>
                  ))
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
