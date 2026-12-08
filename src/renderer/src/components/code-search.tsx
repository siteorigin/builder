/**
 * Find and replace in the code editor (#4630). CodeMirror's search holds the query, marks the matches and makes the
 * replacements, so they undo and save as typing does; the bar is the app's own, drawn into CodeMirror's panel.
 */
import { useLayoutEffect, useMemo, useRef, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react';
import {
  SearchQuery,
  closeSearchPanel,
  getSearchQuery,
  openSearchPanel,
  replaceAll,
  replaceNext,
  search,
  setSearchQuery
} from '@codemirror/search';
import type { EditorState, Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { CaseSensitive, ChevronDown, ChevronRight, ChevronUp, Regex, WholeWord, X } from 'lucide-react';
import { isImeComposing } from '../lib/ime';
import { shortcutLabel } from '../lib/shortcut-keys';
import { api } from '../store';
import { Tooltip } from './Tooltip';

/** Past this many matches the count stops and says there are more. */
export const MATCH_CAP = 10_000;

/** The panel CodeMirror made for the bar: where to draw it, and word of each change to the editor while it is open. */
export interface FindPanel {
  dom: HTMLElement;
  view: EditorView;
  subscribe: (changed: () => void) => () => void;
}

export function findExtension(onPanel: (panel: FindPanel | null) => void): Extension {
  return search({
    top: true,
    // Text is found as typed: backslashes are only escapes in a regular expression.
    literal: true,
    scrollToMatch: (range) => EditorView.scrollIntoView(range, { y: 'center' }),
    createPanel: (view) => {
      const dom = document.createElement('div');
      const listeners = new Set<() => void>();
      const panel: FindPanel = {
        dom,
        view,
        subscribe: (changed) => {
          listeners.add(changed);
          return () => void listeners.delete(changed);
        }
      };
      return {
        dom,
        top: true,
        mount: () => onPanel(panel),
        update: () => listeners.forEach((changed) => changed()),
        destroy: () => onPanel(null)
      };
    }
  });
}

type Query = Pick<SearchQuery, 'search' | 'replace' | 'caseSensitive' | 'wholeWord' | 'regexp'>;

const makeQuery = ({ search, replace, caseSensitive, wholeWord, regexp }: Query) =>
  new SearchQuery({ search, replace, caseSensitive, wholeWord, regexp, literal: !regexp });

/** Every match in document order, up to the cap. */
function matchesOf(state: EditorState, query: SearchQuery): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  if (!query.valid) return out;
  const cursor = query.getCursor(state);
  for (let m = cursor.next(); !m.done && out.length <= MATCH_CAP; m = cursor.next()) out.push({ from: m.value.from, to: m.value.to });
  return out;
}

/** The first match at or after `from`, other than `skip`, wrapping round to the top. */
function matchFrom(state: EditorState, query: SearchQuery, from: number, skip?: { from: number; to: number }) {
  for (const start of from ? [from, 0] : [0]) {
    const cursor = query.getCursor(state, start);
    for (let m = cursor.next(); !m.done; m = cursor.next())
      if (!skip || m.value.from !== skip.from || m.value.to !== skip.to) return m.value;
  }
  return null;
}

/** The last match ending at or before `to`, other than `skip`, else the last of all. */
function matchBefore(state: EditorState, query: SearchQuery, to: number, skip: { from: number; to: number }) {
  let before: { from: number; to: number } | null = null;
  let last: { from: number; to: number } | null = null;
  const cursor = query.getCursor(state);
  for (let m = cursor.next(); !m.done; m = cursor.next()) {
    last = { from: m.value.from, to: m.value.to };
    if (last.to <= to && (last.from !== skip.from || last.to !== skip.to)) before = last;
    else if (before) break;
  }
  return before ?? last;
}

function select(view: EditorView, match: { from: number; to: number }) {
  view.dispatch({
    selection: { anchor: match.from, head: match.to },
    effects: EditorView.scrollIntoView(match.from, { y: 'center' }),
    userEvent: 'select.search'
  });
}

/**
 * Select the next or previous match. Unlike CodeMirror's own step, a match of no width (`^`, say) is moved on from
 * rather than found again. False when there is nothing to look for.
 */
export function stepMatch(view: EditorView, forward: boolean): boolean {
  const query = getSearchQuery(view.state);
  if (!query.valid) return false;
  const at = view.state.selection.main;
  const match = forward ? matchFrom(view.state, query, at.to, at) : matchBefore(view.state, query, at.from, at);
  if (match) select(view, match);
  return true;
}

/** Open the bar, looking for the selected text when it is a word or phrase on one line. */
export function openFind(view: EditorView) {
  const before = getSearchQuery(view.state);
  const at = view.state.selection.main;
  const text = view.state.sliceDoc(at.from, at.to);
  // A selection that is the match just stepped to says nothing new: the pattern that found it stays.
  const found = before.valid && matchFrom(view.state, before, at.from);
  const isMatch = !!found && found.from === at.from && found.to === at.to;
  const seed = !at.empty && !isMatch && text.length <= 100 && !text.includes('\n') ? text : null;
  openSearchPanel(view);
  view.dispatch({
    effects: setSearchQuery.of(
      makeQuery({
        search: seed === null ? before.search : before.regexp ? seed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : seed,
        replace: before.replace,
        caseSensitive: before.caseSensitive,
        wholeWord: before.wholeWord,
        regexp: before.regexp
      })
    )
  });
}

/** Close the bar and give the code its focus back. */
export function closeFind(view: EditorView) {
  closeSearchPanel(view);
  view.focus();
}

const MAC = () => api.platform === 'darwin';

export function FindBar({
  panel,
  readOnly,
  replacing,
  onReplacing,
  focus
}: {
  panel: FindPanel;
  /** The editor holds read-only code: Find only. A save under way only holds replacing still. */
  readOnly: boolean;
  replacing: boolean;
  onReplacing: (on: boolean) => void;
  /** The field to put focus in, asked for again with each new `ask`. */
  focus: { field: 'find' | 'replace'; ask: number };
}) {
  const { view } = panel;
  const state = useSyncExternalStore(panel.subscribe, () => view.state);
  const query = getSearchQuery(state);
  const findField = useRef<HTMLInputElement>(null);
  const replaceField = useRef<HTMLInputElement>(null);
  const showReplace = replacing && !readOnly;
  useLayoutEffect(() => {
    const field = (focus.field === 'replace' && replaceField.current) || findField.current;
    field?.focus();
    field?.select();
  }, [focus]);

  const matches = useMemo(() => matchesOf(state, query), [state.doc, query]); // eslint-disable-line react-hooks/exhaustive-deps
  const { from, to } = state.selection.main;
  const current = matches.findIndex((m) => m.from === from && m.to === to);
  const total = matches.length > MATCH_CAP ? `${MATCH_CAP.toLocaleString('en')}+` : matches.length.toLocaleString('en');
  const invalid = !!query.search && !query.valid;
  const said = invalid
    ? 'Invalid pattern'
    : !query.search
      ? ''
      : !matches.length
        ? 'No results'
        : current >= 0
          ? `${current + 1} of ${total}`
          : `${total} ${matches.length === 1 ? 'match' : 'matches'}`;

  /** A change of what is looked for moves to the first match from the caret, as it is typed. */
  const change = (patch: Partial<Query>) => {
    const next = makeQuery({
      search: query.search,
      replace: query.replace,
      caseSensitive: query.caseSensitive,
      wholeWord: query.wholeWord,
      regexp: query.regexp,
      ...patch
    });
    view.dispatch({ effects: setSearchQuery.of(next) });
    if ('replace' in patch || !next.valid) return;
    const match = matchFrom(view.state, next, view.state.selection.main.from);
    if (match) select(view, match);
  };
  const onFindKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || isImeComposing(e)) return;
    e.preventDefault();
    stepMatch(view, !e.shiftKey);
  };
  const onReplaceKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || isImeComposing(e)) return;
    e.preventDefault();
    if (query.valid) replaceNext(view);
  };
  const keys = (hint: string) => shortcutLabel(hint, api.platform);
  const toggle = (on: boolean, label: string, icon: ReactNode, patch: Partial<Query>) => (
    <Tooltip label={label}>
      <button type="button" className="icon-btn sm code-find-toggle" aria-label={label} aria-pressed={on} onClick={() => change(patch)}>
        {icon}
      </button>
    </Tooltip>
  );
  const cannot = !matches.length || state.readOnly;

  return (
    <div className="code-find" role="search" aria-label={showReplace ? 'Find and replace in this code' : 'Find in this code'}>
      <div className="code-find-row">
        {!readOnly && (
          <Tooltip label={showReplace ? 'Hide replace' : 'Show replace'} keys={keys(MAC() ? '⌥⌘F' : '⌘H')}>
            <button
              type="button"
              className="icon-btn sm"
              aria-label="Replace"
              aria-expanded={showReplace}
              onClick={() => onReplacing(!showReplace)}
            >
              {showReplace ? <ChevronDown /> : <ChevronRight />}
            </button>
          </Tooltip>
        )}
        <input
          ref={findField}
          // CodeMirror focuses the field so marked when its own commands ask for the bar.
          {...{ 'main-field': 'true' }}
          className={`input code-find-input${invalid ? ' invalid' : ''}`}
          type="text"
          placeholder="Find"
          aria-label="Find"
          aria-invalid={invalid || undefined}
          spellCheck={false}
          autoComplete="off"
          value={query.search}
          onChange={(e) => change({ search: e.target.value })}
          onKeyDown={onFindKey}
        />
        <span className="code-find-count" role="status">
          {said}
        </span>
        <Tooltip label="Previous match" keys={keys('⇧⌘G')}>
          <button
            type="button"
            className="icon-btn sm"
            aria-label="Previous match"
            disabled={!matches.length}
            onClick={() => stepMatch(view, false)}
          >
            <ChevronUp />
          </button>
        </Tooltip>
        <Tooltip label="Next match" keys={keys('⌘G')}>
          <button
            type="button"
            className="icon-btn sm"
            aria-label="Next match"
            disabled={!matches.length}
            onClick={() => stepMatch(view, true)}
          >
            <ChevronDown />
          </button>
        </Tooltip>
        <span className="code-find-toggles">
          {toggle(query.caseSensitive, 'Match case', <CaseSensitive />, { caseSensitive: !query.caseSensitive })}
          {toggle(query.wholeWord, 'Match whole word', <WholeWord />, { wholeWord: !query.wholeWord })}
          {toggle(query.regexp, 'Use regular expression', <Regex />, { regexp: !query.regexp })}
        </span>
        <Tooltip label="Close find" keys="Esc">
          <button type="button" className="icon-btn sm code-find-close" aria-label="Close find" onClick={() => closeFind(view)}>
            <X />
          </button>
        </Tooltip>
      </div>
      {showReplace && (
        <div className="code-find-row code-find-replace">
          <input
            ref={replaceField}
            className="input code-find-input"
            type="text"
            placeholder="Replace"
            aria-label="Replace with"
            spellCheck={false}
            autoComplete="off"
            value={query.replace}
            onChange={(e) => change({ replace: e.target.value })}
            onKeyDown={onReplaceKey}
          />
          <button type="button" className="btn btn-sm" disabled={cannot} onClick={() => replaceNext(view)}>
            Replace
          </button>
          <button type="button" className="btn btn-sm" disabled={cannot} onClick={() => replaceAll(view)}>
            Replace all
          </button>
        </div>
      )}
    </div>
  );
}
