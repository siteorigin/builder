/**
 * Find and replace in the code editor (#4630). CodeMirror's search holds the query, marks the matches and makes the
 * replacements, so they undo and save as typing does; the bar is the app's own, drawn into CodeMirror's panel.
 */
import { useLayoutEffect, useMemo, useRef, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react';
import { SearchQuery, closeSearchPanel, getSearchQuery, openSearchPanel, search, setSearchQuery } from '@codemirror/search';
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

/** `precise` is false for a match inside a character that stands for several, which cannot be replaced on its own. */
type Match = { from: number; to: number; precise: boolean; match?: RegExpExecArray };

/**
 * The matches in document order. The count, stepping and replacing all read from the top of the text: a search started
 * part-way would find overlapping matches the count leaves out, and lose a lookbehind. Read afresh each time, since
 * what counts as a whole word depends on the language where the caret is.
 */
function* eachMatch(state: EditorState, query: SearchQuery): Generator<Match> {
  if (!query.valid) return;
  const cursor = query.getCursor(state);
  for (let m = cursor.next(); !m.done; m = cursor.next()) yield { ...(m.value as Match) };
}

type Range = { from: number; to: number };
const same = (a: Range, b: Range) => a.from === b.from && a.to === b.to;

/** The first match at or after `from` that `skip` does not pass over, wrapping round to the top. */
function matchFrom(state: EditorState, query: SearchQuery, from: number, skip?: (m: Match) => boolean): Match | undefined {
  let first: Match | undefined;
  for (const m of eachMatch(state, query)) {
    if (skip?.(m)) continue;
    if (m.from >= from) return m;
    first ??= m;
  }
  return first;
}

/** The last match ending at or before the selection, other than it, else the last of all. */
function matchBefore(state: EditorState, query: SearchQuery, at: Range): Match | undefined {
  let before: Match | undefined;
  let last: Match | undefined;
  for (const m of eachMatch(state, query)) {
    last = m;
    if (m.to <= at.from && !same(m, at)) before = m;
    else if (before && m.from >= at.from) break;
  }
  return before ?? last;
}

/** The match that is exactly `at`, if it is one. */
function matchAt(state: EditorState, query: SearchQuery, at: Range): Match | undefined {
  for (const m of eachMatch(state, query)) {
    if (same(m, at)) return m;
    if (m.from > at.from) return;
  }
}

function select(view: EditorView, match: Range) {
  view.dispatch({
    selection: { anchor: match.from, head: match.to },
    effects: EditorView.scrollIntoView(match.from, { y: 'center' }),
    userEvent: 'select.search'
  });
}

/**
 * Select the next or previous match. A match of no width (`^`, say) is moved on from rather than found again. False
 * when there is nothing to look for.
 */
export function stepMatch(view: EditorView, forward: boolean): boolean {
  const query = getSearchQuery(view.state);
  if (!query.valid) return false;
  const at = view.state.selection.main;
  const match = forward ? matchFrom(view.state, query, at.to, (m) => same(m, at)) : matchBefore(view.state, query, at);
  if (match) select(view, match);
  return true;
}

/**
 * What a match is replaced with. In a regular expression `$1`, `$&`, `$$`, `\n` and `\t` mean what they usually do,
 * and a group that matched nothing puts in nothing; otherwise the text goes in as typed.
 */
function replacementFor(query: SearchQuery, { match }: Match): string {
  if (!query.regexp || !match) return query.replace;
  const text = query.replace.replace(/\\([nrt\\])/g, (_, c) => (c === 'n' ? '\n' : c === 'r' ? '\r' : c === 't' ? '\t' : '\\'));
  return text.replace(/\$([$&]|\d+)/g, (whole, key: string) => {
    if (key === '$') return '$';
    if (key === '&') return match[0];
    // `$12` with one group is the group and then "2".
    for (let end = key.length; end > 0; end--) {
      const group = Number(key.slice(0, end));
      if (group > 0 && group < match.length) return (match[group] ?? '') + key.slice(end);
    }
    return whole;
  });
}

/** Replace the match selected and move to the next; with none selected, only move to one. */
function replaceOne(view: EditorView) {
  const { state } = view;
  const query = getSearchQuery(state);
  if (state.readOnly || !query.valid) return;
  const current = matchAt(state, query, state.selection.main);
  if (!current?.precise) return void stepMatch(view, true);
  const insert = state.toText(replacementFor(query, current));
  const end = current.from + insert.length;
  view.dispatch({
    changes: { from: current.from, to: current.to, insert },
    effects: EditorView.announce.of(`Replaced the match on line ${state.doc.lineAt(current.from).number}.`),
    userEvent: 'input.replace'
  });
  // The next match is read from the text as it now stands, so what is selected is always one Find counts. Not what was
  // just put in, nor a match of no width found again at either side of it (`^`, `$`).
  const empty = current.from === current.to;
  const next = matchFrom(
    view.state,
    query,
    end,
    (m) =>
      (end > current.from && m.from < end && m.to > current.from) ||
      (empty && m.from === m.to && (m.from === current.from || m.from === end))
  );
  if (next) return select(view, next);
  // No other: another press only finds one. What was put in for a match of no width is left selected, which is no match.
  view.dispatch({ selection: empty ? { anchor: current.from, head: end } : { anchor: end } });
}

function replaceEvery(view: EditorView) {
  const { state } = view;
  const query = getSearchQuery(state);
  if (state.readOnly) return;
  const changes = [...eachMatch(state, query)]
    .filter((m) => m.precise)
    .map((m) => ({ from: m.from, to: m.to, insert: state.toText(replacementFor(query, m)) }));
  if (!changes.length) return;
  view.dispatch({
    changes,
    effects: EditorView.announce.of(`Replaced ${changes.length} ${changes.length === 1 ? 'match' : 'matches'}.`),
    userEvent: 'input.replace.all'
  });
}

/** Open the bar, looking for the selected text when it is a word or phrase on one line. */
export function openFind(view: EditorView) {
  const before = getSearchQuery(view.state);
  const at = view.state.selection.main;
  const text = view.state.sliceDoc(at.from, at.to);
  // A selection that is the match just stepped to says nothing new: the pattern that found it stays.
  const isMatch = !!matchAt(view.state, before, at);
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

  // A whole word is judged by the word characters of the language at the caret (`$` in script, not in markup).
  const wordChars = query.wholeWord ? state.languageDataAt<string>('wordChars', state.selection.main.head).join('') : '';
  const matches = useMemo(() => {
    const out: Match[] = [];
    for (const m of eachMatch(state, query)) if (out.push(m) > MATCH_CAP) break;
    return out;
  }, [state.doc, query, wordChars]); // eslint-disable-line react-hooks/exhaustive-deps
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
    replaceOne(view);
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
            aria-disabled={!matches.length || undefined}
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
            aria-disabled={!matches.length || undefined}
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
          {/* Kept focusable when unavailable, so focus never falls out of the editor with the last match. */}
          <button type="button" className="btn btn-sm" aria-disabled={cannot || undefined} onClick={() => replaceOne(view)}>
            Replace
          </button>
          <button type="button" className="btn btn-sm" aria-disabled={cannot || undefined} onClick={() => replaceEvery(view)}>
            Replace all
          </button>
        </div>
      )}
    </div>
  );
}
