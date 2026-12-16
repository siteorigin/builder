/**
 * Connect external source (#678): where a collection's entries are synced from (a REST or GraphQL API, Contentful,
 * Sanity, Strapi, WordPress or Notion), the secrets it signs in with (kept on this computer for the project's folder, never in
 * the project), and how each record becomes an entry: by path, detail by detail, or by the author's own converter.mjs.
 * Test & Fetch Sample reads the source as a sync would and shows the first records as it sent them and as entries,
 * writing nothing. Save is offered once the settings as they are now have passed that Test, and the main process tests
 * them again as it saves.
 *
 * The form is cut into headed sections in the order the task runs (the source, where its records are, signing in,
 * how records become entries, records that go away), and the footer always says where the Test stands, so its result
 * is seen wherever the form is scrolled to.
 */
import { Fragment, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type MutableRefObject, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Compartment, EditorState } from '@codemirror/state';
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  placeholder as placeholderText
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { HighlightStyle, bracketMatching, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { lintGutter, nextDiagnostic, setDiagnostics, type Diagnostic } from '@codemirror/lint';
import { javascript } from '@codemirror/lang-javascript';
import { json as jsonCode } from '@codemirror/lang-json';
import { tags as t } from '@lezer/highlight';
import { Check, Image as ImageIcon, KeyRound, Link2, PenLine, Plug, Plus, Trash2, TriangleAlert } from 'lucide-react';
import type { SourceSampleResult, SourceSettingsDraft, SourceStoppedOn } from '@shared/api';
import type { CollectionDoc, CollectionFieldSchema, ListFieldSchema, SourceDoc } from '@shared/types';
import { airtableSettings } from '@shared/airtable-source';
import {
  CONVERTER_FILE,
  SOURCE_ADAPTERS,
  STORYBLOK_REGIONS,
  SOURCE_REMOVALS,
  cutTextText,
  struckTextText,
  droppedLinksText,
  effectiveMapping,
  isBuiltInAdapter,
  isSecretName,
  secretEnvName,
  sourceFingerprint
} from '@shared/sources';
import { api, confirmDialog, getState, shownAt, toast, useStore } from '../store';
import { credentialsChanged, onCredentialsChanged } from '../lib/credentials';
import { syncSavedAction } from '../lib/source-sync';
import { ChoiceField, Disclosure, Facts, Field, Modal, Spinner, SwitchRow } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { graphqlLanguage, variablesProblem } from '../lib/code-languages';
import { readPath } from '@shared/source-paths';
import type { SourceTable } from '@shared/csv-source';
import { ColumnSelect, SheetPreview } from './SourceSheet';
import { FeedChooser } from './SourceFeeds';
import { FEED_ITEMS, type FeedChoice, type FeedSlugFrom } from '@shared/feed-source';
import { listOf } from '../lib/list-of';
import {
  ADAPTER_IDS,
  ADDRESS_EXAMPLES,
  FIELD_KIND_WORDS,
  MAPPED_DETAILS,
  SOURCE_KIND_LOCKED_HINT,
  UNSYNCED_FIELDS,
  addressProblem,
  bodyFormatChoices,
  bodyFormatShown,
  converterFields,
  converterGroupings,
  draftSecretNames,
  namesFetchAll,
  kindChange,
  textChange,
  sheetColumnSuggestions,
  possessive,
  sourceDraft,
  sourceForm,
  sourceOfCollection,
  type PairRow,
  type SourceForm
} from '../lib/sources';
// The app's code frame and syntax colours, as the Svelte editor draws them.
import './SourceModal.css';
import './SourceDialog.css';
import { RecoveredCodeOffer, useCodeCopy } from '../components/RecoveredCode';

/** What happens to a record the source no longer has: each choice as the list names it, and what the chosen one means. */
const REMOVALS = {
  unpublish: {
    label: 'Make it a draft (comes off the website)',
    hint: 'Its entry stays in the project as a draft and comes off the website the next time it is published. Links and references to it stay in the editor. Reference fields leave it off the website, but a link to it on a published page or post stops the website export.'
  },
  remove: {
    label: 'Delete it (comes off the website)',
    hint: 'Its entry is deleted from the project and comes off the website the next time it is published. The whole sync stops while it is still picked elsewhere in the project: in a link, a reference field or a redirect you added.'
  },
  keep: {
    label: 'Keep it as it is (stays on the website if published)',
    hint: 'Its entry stays as it is. A published one stays on the website, and a draft stays a draft.'
  }
} as const;

/** A list of name and value pairs (headers, query parameters): its heading and Add on one line, then labelled rows. */
function Pairs({
  label,
  addLabel,
  hint,
  rows,
  onChange,
  namePlaceholder,
  valuePlaceholder
}: {
  label: string;
  addLabel: string;
  hint?: ReactNode;
  rows: PairRow[];
  onChange: (rows: PairRow[]) => void;
  namePlaceholder: string;
  valuePlaceholder: string;
}) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  /** Focus after a row is added or removed: the row's name (by its position), else Add when there are no rows. */
  const focusRow = (n: number | null) =>
    requestAnimationFrame(() =>
      (n === null
        ? box.current?.querySelector<HTMLElement>('.sd-pairs-head .btn')
        : box.current?.querySelector<HTMLElement>(`[aria-label="${label} ${n + 1} name"]`)
      )?.focus()
    );
  return (
    <div className="sd-pairs" ref={box} role="group" aria-labelledby={`${id}-l`} aria-describedby={hint ? `${id}-h` : undefined}>
      <div className="sd-pairs-head">
        <span className="field-label grow" id={`${id}-l`}>
          {label}
        </span>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          onClick={() => {
            onChange([...rows, { name: '', value: '' }]);
            focusRow(rows.length);
          }}
        >
          <Plus aria-hidden="true" /> {addLabel}
        </button>
      </div>
      {rows.length > 0 && (
        <div className="sd-pair sd-pair-cols" aria-hidden="true">
          <span>Name</span>
          <span>Value</span>
        </div>
      )}
      {rows.map((r, i) => (
        <div className="sd-pair" key={i}>
          <input
            className="input"
            aria-label={`${label} ${i + 1} name`}
            placeholder={namePlaceholder}
            value={r.name}
            onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
          />
          {/* The value and its Remove share the right-hand column, so the name lines up with the form's other pairs. */}
          <div className="sd-pair-value">
            <input
              className="input"
              aria-label={`${label} ${i + 1} value`}
              placeholder={valuePlaceholder}
              value={r.value}
              onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
            />
            <Tooltip label="Remove">
              <button
                type="button"
                className="icon-btn"
                aria-label={`Remove ${label.toLowerCase()} ${i + 1}`}
                onClick={() => {
                  onChange(rows.filter((_, j) => j !== i));
                  // The row that takes its place, else the one before it, else Add.
                  focusRow(rows.length > 1 ? Math.min(i, rows.length - 2) : null);
                }}
              >
                <Trash2 />
              </button>
            </Tooltip>
          </div>
        </div>
      ))}
      {hint && (
        <div className="field-hint" id={`${id}-h`}>
          {hint}
        </div>
      )}
    </div>
  );
}

/** A source secret linked to an endpoint variable (#3045): the variable, and why the source cannot sign in with it now, if it cannot. */
type SecretLink = { env: string; problem: string | null };

/**
 * A secret the source names: whether this computer keeps it, and a place to keep (or replace) its value; or the
 * endpoint variable it shares its value with (#3045), whose value a new one replaces, and a way to keep it apart again.
 * `variables` are those it can be linked to, null when none can (Developer mode is off). Nothing is changed before
 * what it shares is known (`known`), since a new value for a linked secret is the variable's. `onSaved` reads the
 * secrets again, and the row waits for it, so nothing is done to a secret as it was before.
 */
function SecretRow({
  id,
  name,
  saved,
  link,
  variables,
  known,
  opening,
  onSaved,
  onTyped
}: {
  id: string;
  name: string;
  saved: boolean;
  /** Whether a value is typed and not yet kept: a Test would sign in with the value kept before it. */
  onTyped: (name: string, typed: boolean) => void;
  link: SecretLink | null;
  variables: string[] | null;
  known: boolean;
  opening: string;
  onSaved: () => Promise<void>;
}) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [env, setEnv] = useState('');
  const typed = value !== '';
  useEffect(() => onTyped(name, typed), [name, typed]);
  useEffect(() => () => onTyped(name, false), [name]);
  const run = async (task: () => Promise<{ ok: boolean; message?: string }>, failed: string) => {
    if (busy || !known) return false;
    setBusy(true);
    const r = await task().catch((e: unknown) => ({ ok: false, message: e instanceof Error ? e.message : String(e) }));
    if (r.ok) await onSaved();
    setBusy(false);
    if (!r.ok) toast(r.message ?? failed, 'error');
    return r.ok;
  };
  const save = async () => {
    if (!value) return;
    if (await run(() => api.project.setSourceSecret(name, value, opening), 'The secret could not be saved.')) setValue('');
    // The input and its button were disabled while it was kept, which dropped focus: it goes back to the value.
    requestAnimationFrame(() => {
      if (!document.activeElement || document.activeElement === document.body) document.getElementById(id)?.focus();
    });
  };
  // The variable offered first: the one named as the secret is when the sources sync outside the app, if there is one.
  const offered = variables ?? [];
  const chosen = offered.includes(env) ? env : offered.includes(secretEnvName(name)) ? secretEnvName(name) : (offered[0] ?? '');
  const linkTo = async () => {
    if (!chosen) return;
    if (saved) {
      const ok = await confirmDialog({
        title: `Use ${chosen} for ${name}?`,
        body: `${name} then signs in with the value ${chosen} has in the project’s .env, and the value saved for it here is forgotten. Changing ${chosen} in the Endpoints panel changes what this source signs in with too.`,
        subject: name,
        confirmLabel: `Use ${chosen}`,
        tone: 'caution'
      });
      if (ok !== true) return;
    }
    await run(() => api.project.linkSourceSecret(name, chosen, opening), 'The secret could not be linked.');
  };
  // A linked value is the variable's, changed in .env: with Developer mode, as the Endpoints panel changes it.
  const changeable = !link || variables !== null;
  return (
    <div className="sd-secret">
      {/* The badge says where the secret stands: heard on the input too, as its description. */}
      <label htmlFor={id} className="sd-secret-name">
        <KeyRound aria-hidden="true" />
        <span className="sd-secret-key">{name}</span>
        {/* Whether it can sign in: a plain status in the neutral badge, and amber, with its glyph, only while it can't. */}
        {typed && (saved || link) ? (
          // A new value typed over the one it has: not used until it is kept.
          <span className="badge amber" id={`${id}:status`}>
            <TriangleAlert aria-hidden="true" />
            New value not saved yet
          </span>
        ) : link ? (
          link.problem ? (
            <span className="badge amber" id={`${id}:status`}>
              <TriangleAlert aria-hidden="true" />
              {`${link.env} can’t be used`}
            </span>
          ) : (
            <span className="badge" id={`${id}:status`}>
              <Link2 aria-hidden="true" />
              {`Shares ${link.env}’s value`}
            </span>
          )
        ) : saved ? (
          <span className="badge" id={`${id}:status`}>
            <Check aria-hidden="true" />
            Saved for this folder
          </span>
        ) : (
          <span className="badge amber" id={`${id}:status`}>
            <TriangleAlert aria-hidden="true" />
            Not saved yet
          </span>
        )}
      </label>
      {link?.problem && (
        <p className="sd-secret-note" role="note" id={`${id}:note`}>
          {link.problem}
        </p>
      )}
      <div className="sd-secret-entry">
        <input
          id={id}
          className="input"
          type="password"
          autoComplete="off"
          aria-label={`Value of the secret ${name}`}
          aria-describedby={link?.problem ? `${id}:status ${id}:note` : `${id}:status`}
          placeholder={
            link ? `A new value changes ${link.env} for the endpoints too` : saved ? 'A new value replaces the saved one' : 'Its value'
          }
          disabled={!changeable || !known || busy}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void save();
            }
          }}
        />
        <button
          type="button"
          id={`${id}:keep`}
          className="btn"
          disabled={!value || busy || !changeable || !known}
          onClick={() => void save()}
        >
          {link ? 'Change shared value' : 'Keep on this computer'}
        </button>
      </div>
      {link ? (
        <div className="sd-secret-link">
          <span className="faint">
            {changeable
              ? `Kept once, in the project’s .env, where the endpoints read ${link.env} too.`
              : `${link.env}’s value is changed in the Endpoints panel, with Developer mode on.`}
          </span>
          <button
            type="button"
            id={`${id}:copy`}
            className="btn btn-sm"
            disabled={busy || !known}
            onClick={() => void run(() => api.project.linkSourceSecret(name, null, opening), 'The secret could not be kept apart.')}
          >
            Keep a separate copy
          </button>
        </div>
      ) : (
        offered.length > 0 && (
          <div className="sd-secret-link">
            <label className="faint" htmlFor={`${id}:env`}>
              Or share the value of the endpoint variable
            </label>
            <select id={`${id}:env`} className="select" value={chosen} disabled={busy || !known} onChange={(e) => setEnv(e.target.value)}>
              {offered.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
            <button type="button" className="btn" disabled={busy || !chosen || !known} onClick={() => void linkTo()}>
              Use its value
            </button>
          </div>
        )
      )}
    </div>
  );
}

/** A headed part of the form. */
function Part({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section className="sd-part" aria-labelledby={id}>
      <h3 id={id}>{title}</h3>
      {hint && <p className="sd-part-hint">{hint}</p>}
      {children}
    </section>
  );
}

/** A problem found in code: a failed Test's in the conversion script, or one in what is typed. Its line when one is known. */
interface ScriptProblem {
  line?: number;
  /** Where in the text it is, when known closer than its line. */
  at?: number;
  text: string;
  /** convert stopped on the records it was given: the records are what to read to fix it. */
  ran?: boolean;
}

/**
 * The script's problems, read from a failed Test's message: the check before it runs gives one "Line N: …" per line
 * under its first, and a run that stopped is said as "Its convert failed (line N): …" inside the failure's reason.
 * Null when the failure was not the script's.
 */
export function scriptProblems(message: string): ScriptProblem[] | null {
  const [first, ...rest] = message.split('\n');
  if (/converter cannot be run/i.test(first) && rest.length) {
    return rest.map((l) => {
      const m = /^Line (\d+):\s*(.*)$/.exec(l.trim());
      if (!m) return { text: l.trim() };
      // The parser stops at the first thing it cannot read, which is often just after the slip (a missing comma).
      const unread = /^It cannot be read as JavaScript:\s*(.*?)\.?$/.exec(m[2]);
      const text = unread
        ? `This can’t be read as JavaScript (${unread[1].charAt(0).toLowerCase()}${unread[1].slice(1)}).${Number(m[1]) > 1 ? ' The slip may be at the end of the line before.' : ''}`
        : m[2];
      return { line: Number(m[1]), text };
    });
  }
  const reason = /its converter could not put its records in shape \(([\s\S]*)\)\.?$/i.exec(message)?.[1];
  if (reason === undefined) return null;
  const ran = /^Its (\w+) (failed|took longer than [^:]*?)(?: \(line (\d+)\))?(?::\s*([\s\S]*))?$/.exec(reason);
  if (!ran) return [{ text: reason }];
  const [, fn, how, line, why] = ran;
  // Only convert is given records: a module or fetchAll that stops has none to read.
  return [
    {
      ...(fn === 'convert' ? { ran: true } : {}),
      ...(line ? { line: Number(line) } : {}),
      text: how === 'failed' ? `${fn} stopped with “${(why ?? 'an error').trim()}”.` : `${fn} ${how}.`
    }
  ];
}

const scriptHighlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.definitionKeyword, t.modifier, t.moduleKeyword], color: 'var(--cm-kw)' },
  { tag: [t.string, t.special(t.string), t.regexp], color: 'var(--cm-str)' },
  { tag: [t.number, t.bool, t.null], color: 'var(--cm-num)' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: 'var(--cm-fn)' },
  { tag: [t.propertyName, t.definition(t.propertyName)], color: 'var(--cm-attr)' },
  { tag: [t.typeName, t.special(t.variableName)], color: 'var(--cm-fn)' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--text-3)', fontStyle: 'italic' }
]);

/** The script editor drawn as the app's code editor draws code: its frame, type, gutter and marks. */
const scriptTheme = EditorView.theme({
  '&': { fontSize: '12.5px', backgroundColor: 'var(--code-bg)', color: 'var(--text)', maxHeight: 'min(440px, 52vh)' },
  '.cm-scroller': {
    fontFamily: 'var(--mono)',
    lineHeight: '1.65',
    overflow: 'auto',
    scrollbarWidth: 'thin',
    scrollbarColor: 'var(--border-control) transparent'
  },
  '.cm-content': { padding: '8px 0', fontVariantLigatures: 'none' },
  '.cm-gutters': { backgroundColor: 'var(--code-bg)', color: 'var(--text-3)', border: 'none' },
  '.cm-lineNumbers .cm-gutterElement': { minWidth: '30px', padding: '0 4px 0 10px', fontVariantNumeric: 'tabular-nums' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--hover)' },
  '.cm-activeLineGutter': { color: 'var(--text)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-cursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': {
    backgroundColor: 'var(--code-selection) !important',
    boxShadow: 'inset 0 0 0 1px var(--border-control)'
  },
  '&.cm-focused .cm-matchingBracket': {
    backgroundColor: 'var(--active)',
    boxShadow: 'inset 0 0 0 1px var(--border-control)',
    borderRadius: '2px'
  },
  '.cm-lintRange-error': {
    backgroundImage: 'none',
    backgroundColor: 'var(--red-soft)',
    textDecoration: 'underline wavy var(--red) 1.5px',
    textUnderlineOffset: '3px',
    textDecorationSkipInk: 'none'
  },
  // In the editor the band gives way to the caret line and the selection, so no two tints stack under the code; the
  // underline, the gutter mark and the written error stay.
  '&.cm-focused .cm-lintRange-error': { backgroundColor: 'transparent' },
  '.cm-gutter-lint': { width: '18px' },
  '.cm-gutter-lint .cm-gutterElement': { padding: '0', display: 'flex', alignItems: 'center', justifyContent: 'center' },
  '.cm-lint-marker': { content: 'none', width: '12px', height: '12px' },
  '.cm-tooltip': {
    backgroundColor: 'var(--raised)',
    color: 'var(--text)',
    border: '1px solid var(--border-strong)',
    borderRadius: 'var(--r-md)',
    boxShadow: 'var(--shadow-md)'
  },
  '.cm-diagnostic, .cm-diagnostic-error': {
    borderLeft: 'none',
    marginLeft: 0,
    padding: '8px 12px',
    fontFamily: 'var(--font)',
    fontSize: '12px',
    lineHeight: '1.45'
  }
});

/** The code languages the dialog's editors take, made once: each editor reads its own when it is made. */
const CODE_LANGUAGES = { javascript: javascript(), graphql: graphqlLanguage(), json: jsonCode() } as const;
/** The least an editor of each shows, in lines: the script is written at length, a query and its variables are short. */
const CODE_LINES = { javascript: 14, graphql: 5, json: 2 } as const;
/** How many of a sample's empty fields are listed before the rest are a click away. */
const GAPS_SHOWN = 3;
type CodeLanguage = keyof typeof CODE_LANGUAGES;

/** Where the dialog puts the editor's caret: a line, with the lines around it in view. */
interface ScriptHandle {
  goTo: (line: number) => void;
  focus: () => void;
}

/**
 * Code in an editor of its own (the conversion script, a GraphQL query and its variables): line numbers to match a
 * problem's line, bracket matching, the app's syntax colours, and the problem lines marked. Tab is left to the form, so
 * the editor is never a place focus cannot leave; Escape reaches the dialog. `id` is the editable text's, so a link to
 * the field focuses it.
 */
function CodeEditor({
  value,
  onChange,
  locked,
  labelledBy,
  describedBy,
  problems,
  handle,
  language,
  id,
  testId,
  placeholder
}: {
  value: string;
  onChange: (v: string) => void;
  locked: boolean;
  labelledBy: string;
  describedBy: string;
  problems: ScriptProblem[];
  handle: MutableRefObject<ScriptHandle | null>;
  language: CodeLanguage;
  id?: string;
  testId: string;
  placeholder?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const lockSlot = useRef(new Compartment());
  const attrSlot = useRef(new Compartment());
  const changed = useRef(onChange);
  changed.current = onChange;
  const [focused, setFocused] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const invalid = problems.length > 0;
  const attrs = () =>
    EditorView.contentAttributes.of({
      ...(id ? { id } : {}),
      'aria-labelledby': labelledBy,
      'aria-describedby': describedBy,
      ...(invalid ? { 'aria-invalid': 'true' } : {})
    });
  handle.current = {
    goTo: (n) => {
      const v = view.current;
      if (!v) return;
      const line = v.state.doc.line(Math.min(Math.max(1, n), v.state.doc.lines));
      v.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: 'center' }) });
      v.focus();
    },
    focus: () => {
      host.current?.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
      view.current?.focus();
    }
  };
  useEffect(() => {
    view.current = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(),
          lintGutter(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          drawSelection(),
          history(),
          indentOnInput(),
          bracketMatching(),
          CODE_LANGUAGES[language],
          syntaxHighlighting(scriptHighlight),
          scriptTheme,
          EditorView.theme({
            '.cm-scroller': { minHeight: `calc(${CODE_LINES[language]} * 1.65em + 16px)` },
            '.cm-placeholder': { color: 'var(--text-3)' }
          }),
          placeholder ? placeholderText(placeholder) : [],
          indentUnit.of('  '),
          // Every finding is reached from the keyboard; Tab is not taken, so it still moves through the form.
          // Escape leaves the editor (to its frame) rather than closing the dialog round a script being written; a
          // second Escape is the dialog's.
          keymap.of([
            { key: 'F8', run: nextDiagnostic },
            { key: 'Escape', run: () => (host.current?.focus(), true) },
            ...defaultKeymap,
            ...historyKeymap
          ]),
          EditorView.scrollMargins.of(() => ({ top: 24, bottom: 24 })),
          lockSlot.current.of([EditorState.readOnly.of(locked), EditorView.editable.of(!locked)]),
          attrSlot.current.of(attrs()),
          EditorView.updateListener.of((u) => {
            if (u.focusChanged) setFocused(u.view.hasFocus);
            if (u.selectionSet) setSelecting(!u.state.selection.main.empty);
            if (u.docChanged) changed.current(u.state.doc.toString());
          })
        ]
      })
    });
    return () => view.current?.destroy();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const v = view.current;
    if (v && v.state.doc.toString() !== value) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } });
  }, [value]);
  useEffect(() => {
    view.current?.dispatch({
      effects: [
        lockSlot.current.reconfigure([EditorState.readOnly.of(locked), EditorView.editable.of(!locked)]),
        attrSlot.current.reconfigure(attrs())
      ]
    });
  }, [locked, labelledBy, describedBy, invalid, id]); // eslint-disable-line react-hooks/exhaustive-deps
  // A failing line is marked across its text and in the gutter, with the problem as its tooltip.
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const doc = v.state.doc;
    const marks = problems.flatMap((p): Diagnostic[] => {
      if (!p.line || p.line > doc.lines) return [];
      const line = doc.line(p.line);
      // A place within the line marks the character there (the last one, at the line's end); else the line's text.
      const at =
        p.at !== undefined && p.at >= line.from && p.at <= line.to && line.to > line.from ? Math.min(p.at, line.to - 1) : undefined;
      const start = at ?? line.from + (/^\s*/.exec(line.text)?.[0].length ?? 0);
      return [
        { from: start, to: at !== undefined ? at + 1 : Math.max(start, line.to), severity: 'error', message: `Line ${p.line}: ${p.text}` }
      ];
    });
    v.dispatch(setDiagnostics(v.state, marks));
    // A problem placed in the text (`at`) is the text's as it is now, so it is marked again whenever the text changes:
    // an edit over its mark drops the mark, though the problem it leaves may read the same. One from a Test is of the
    // text then, and its marks move with the edits instead.
  }, [JSON.stringify(problems), problems.some((p) => p.at !== undefined) ? value : '']); // eslint-disable-line react-hooks/exhaustive-deps
  // The frame takes focus on Escape, and is named by the field's label there too.
  return (
    <div
      ref={host}
      tabIndex={-1}
      role="group"
      aria-labelledby={labelledBy}
      // Code reads left to right whichever way the editor does (#4564).
      dir="ltr"
      className={`code-frame sd-script${invalid ? ' invalid' : ''}${focused ? ' focused' : ''}${selecting ? ' selecting' : ''}${locked ? ' locked' : ''}`}
      data-testid={testId}
    />
  );
}

const NO_PROBLEMS: ScriptProblem[] = [];
const INDENT_KEYS = api.platform === 'darwin' ? ['⌘]', '⌘['] : ['Ctrl+]', 'Ctrl+['];
const json = (v: unknown) => JSON.stringify(v, null, 2);
/** The words in formatted text, each block's on a line of its own. */
function richWords(v: unknown[]): string {
  const words = (x: unknown): string =>
    Array.isArray(x)
      ? x.map(words).join('')
      : x && typeof x === 'object'
        ? typeof (x as { text?: unknown }).text === 'string'
          ? (x as { text: string }).text
          : words((x as { spans?: unknown }).spans ?? (x as { items?: unknown }).items ?? '')
        : '';
  return v.map(words).filter(Boolean).join(' ¶ ');
}
/** A list field's rows, each by its cells' words and pictures, a comma between cells. */
function rowCells(v: unknown[]): string[] {
  return v.map((r) =>
    r && typeof r === 'object'
      ? Object.entries(r)
          .flatMap(([k, c]) => (k === 'id' || isEmpty(c) ? [] : [shown(c)]))
          .join(', ') || 'Empty'
      : shown(r)
  );
}
/** A list field's value: how many rows lead, then each row on a line of its own, so a wrap never blurs where one ends. */
function EntryRows({ value }: { value: unknown[] }) {
  return (
    <>
      <span className="sd-entry-count">{value.length === 1 ? '1 row' : `${value.length} rows`}</span>
      <ol className="sd-entry-rows">
        {rowCells(value).map((r, i) => (
          <li key={i}>{r}</li>
        ))}
      </ol>
    </>
  );
}
/** A value in an entry as text: a picture by its address, formatted text by its words and size, a list's rows (`rows`) by their cells, anything else as written. */
function shown(v: unknown, rows = false): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v);
  if (v && typeof v === 'object' && '$image' in v) return String((v as { $image?: { url?: unknown } }).$image?.url ?? '');
  // A list field's rows are laid out one a line (EntryRows); as text, each is its cells, numbered.
  if (rows && Array.isArray(v) && v.length)
    return rowCells(v)
      .map((r, i) => `Row ${i + 1}: ${r}`)
      .join('. ');
  if (Array.isArray(v))
    return v.length && typeof v[0] === 'object'
      ? `${richWords(v)} (formatted, ${v.length} ${v.length === 1 ? 'block' : 'blocks'})`
      : v.join(', ');
  return JSON.stringify(v);
}
const imageOf = (v: unknown) =>
  v && typeof v === 'object' && '$image' in v ? ((v as { $image?: { url?: unknown; alt?: unknown } }).$image ?? {}) : {};
/** The details that are a yes or no, whose no is an answer and never an empty detail. */
const SWITCHES: ReadonlySet<string> = new Set(['noindex', 'nofollow']);
/** Each detail an entry has, in the form's order and words: how to read it from an entry, and the mapping key it is read by. */
const ENTRY_DETAILS: ReadonlyArray<{ key: string; label: string; from: string; get: (e: Record<string, unknown>) => unknown }> = [
  ...(['externalId', 'title', 'slug', 'publishedAt', 'updatedAt', 'draft', 'author', 'excerpt'] as const).map((k) => ({
    key: k,
    label: MAPPED_DETAILS.find((d) => d.key === k)!.label,
    from: k,
    // The byline is every name the entry credits, in order (#6184).
    get: (e: Record<string, unknown>) => (k === 'author' ? e.authors : e[k])
  })),
  { key: 'featuredImage', label: 'Featured image', from: 'featuredImageUrl', get: (e) => imageOf(e.featuredImage).url },
  { key: 'featuredImageAlt', label: 'Featured image alt text', from: 'featuredImageAlt', get: (e) => imageOf(e.featuredImage).alt },
  { key: 'body', label: 'Text', from: 'body', get: (e) => e.body },
  ...(
    [
      ['seoTitle', 'title'],
      ['description', 'description'],
      ['canonical', 'canonical'],
      ['noindex', 'noindex'],
      ['nofollow', 'nofollow']
    ] as const
  ).map(([k, own]) => ({
    key: k,
    label: MAPPED_DETAILS.find((d) => d.key === k)!.label,
    from: k,
    // Hidden from search engines, or its links not followed, only when it says so: a shown row says "No" otherwise (see EntryTable).
    get: (e: Record<string, unknown>) => {
      const v = e.seo && typeof e.seo === 'object' ? (e.seo as Record<string, unknown>)[own] : undefined;
      return SWITCHES.has(own) ? (v === true ? true : undefined) : v;
    }
  }))
];
/** The details an entry has here: a collection without a page for each entry gives its entries no address, so no slug. */
const detailsOf = (routed: boolean) => (routed ? ENTRY_DETAILS : ENTRY_DETAILS.filter((d) => d.key !== 'slug'));
/** Whether a custom field is one a sync never fills (a reference, a gallery): shown as such, never counted as empty. */
const unsynced = (f: unknown) => Object.hasOwn(UNSYNCED_FIELDS, String((f as { type?: unknown } | null)?.type));
/** A collection's groupings, by ID, as the sample names an entry's terms. */
type Groupings = [string, { label: string; terms: Record<string, { label: string }> }][];
const entryTitle = (e: unknown) => {
  const v = e && typeof e === 'object' ? (e as { title?: unknown }).title : undefined;
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
};
const own = (x: unknown) => (x && typeof x === 'object' ? (x as Record<string, unknown>) : {});

/**
 * The details as a record's table groups them: the story a reader meets first, then the collection's own fields, what
 * search engines are told, and last the entry's address, dates and ID, which a person checks least often.
 */
const DETAIL_GROUPS: ReadonlyArray<{ label: string; keys: readonly string[] }> = [
  { label: 'The story', keys: ['title', 'author', 'excerpt', 'featuredImage', 'featuredImageAlt', 'body'] },
  { label: 'Search engines', keys: ['seoTitle', 'description', 'canonical', 'noindex', 'nofollow'] },
  { label: 'Address, dates and ID', keys: ['slug', 'publishedAt', 'updatedAt', 'draft', 'externalId'] }
];

/**
 * What an empty detail means for the entry a reader meets: a gap they would notice (`warn`, counted and marked amber),
 * or one the site fills or does without, said quietly with what happens instead. A custom field's use isn't known here,
 * so an empty one is still a gap.
 */
function emptyMeaning(key: string, e: Record<string, unknown>): { warn: boolean; text: string } {
  switch (key) {
    case 'featuredImageAlt':
      return imageOf(e.featuredImage).url
        ? { warn: true, text: 'Missing, so the image has no description' }
        : { warn: false, text: 'None, as there’s no image' };
    case 'body':
      return { warn: true, text: 'Missing, so the page has no text' };
    case 'seoTitle':
      return { warn: false, text: 'None, so the title is used' };
    case 'description':
      return { warn: false, text: isEmpty(e.excerpt) ? 'None, so the site’s description is used' : 'None, so the excerpt is used' };
    case 'canonical':
      return { warn: false, text: 'None, so the page’s own address is used' };
    case 'slug':
      return { warn: false, text: 'None, so one is made from the title' };
    case 'publishedAt':
      return { warn: false, text: 'None, so the day it’s added is used' };
    case 'author':
      return { warn: false, text: 'None, so no byline shows' };
    case 'excerpt':
      return { warn: false, text: 'None, so lists show no summary' };
    case 'updatedAt':
    case 'featuredImage':
    case 'draft':
      return { warn: false, text: 'None' };
    default:
      return { warn: true, text: 'Empty' };
  }
}

/** The words in a run of rich text. */
const runText = (run: unknown): string =>
  Array.isArray(run) ? run.map((s) => (typeof own(s).text === 'string' ? (own(s).text as string) : '')).join('') : '';
/** How many words an entry's formatted text holds, across its blocks. */
const wordCount = (blocks: unknown[]): number =>
  blocks
    .flatMap((b) => {
      const o = own(b);
      return Array.isArray(o.items)
        ? o.items.map(runText)
        : Array.isArray(o.rows)
          ? (o.rows as unknown[]).flat().map(runText)
          : [runText(o.spans)];
    })
    .join(' ')
    .split(/\s+/)
    .filter(Boolean).length;
/** An entry's formatted text in a few words: its length, said once, where the text itself is shown above. */
const textSize = (blocks: unknown[]) => {
  const n = wordCount(blocks);
  return `${n.toLocaleString()} ${n === 1 ? 'word' : 'words'} in ${blocks.length} ${blocks.length === 1 ? 'block' : 'blocks'}`;
};

/** A source's date as a reader would see it, or the text it holds when it isn't one. */
function readableDate(v: unknown): string | undefined {
  if (typeof v !== 'string' || !v.trim()) return undefined;
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00Z` : v);
  return Number.isNaN(d.getTime())
    ? v
    : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}
/** An entry's byline in words: every name it credits, joined as a sentence would. */
function bylineOf(e: Record<string, unknown>): string | undefined {
  const names = (Array.isArray(e.authors) ? e.authors : [e.author]).filter((n): n is string => typeof n === 'string' && !!n.trim());
  if (!names.length) return undefined;
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/**
 * A row a path was followed from: its record, by its ID when it has one so a reordered sample still finds it, the
 * detail's mapping key, and the list item or the picture it was on.
 */
interface BackTo {
  index: number;
  id?: string;
  mapKey: string;
  label: string;
  item?: number;
  picture?: boolean;
  /** Followed from the summary of what the last change did, not a record: the way back goes there. */
  changes?: boolean;
}

/** A value that may be an address: it wraps after its slashes, never inside a word. */
function Breakable({ text }: { text: string }) {
  if (!/^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(text)) return <>{text}</>;
  const parts = text.split('/');
  return (
    <span className="sd-address">
      {parts.map((part, i) => (
        <Fragment key={i}>
          {part}
          {i < parts.length - 1 && (
            <>
              /<wbr />
            </>
          )}
        </Fragment>
      ))}
    </span>
  );
}

/** A run of rich text with its marks: bold, italic, code, and links, which are shown but go nowhere from here. */
function Run({ spans }: { spans: unknown }) {
  if (!Array.isArray(spans)) return null;
  return (
    <>
      {spans.map((sp, i) => {
        const o = own(sp);
        let out: ReactNode = typeof o.text === 'string' ? o.text : '';
        if (o.code) out = <code>{out}</code>;
        if (o.em) out = <em>{out}</em>;
        if (o.strong) out = <strong>{out}</strong>;
        const target = typeof own(o.link).target === 'string' ? (own(o.link).target as string) : '';
        // A link is a Tab stop whose tooltip (on hover and on keyboard focus) and description name where it goes.
        if (o.link)
          out = (
            <Tooltip state={target ? `Links to ${target}` : 'A link'} side="top">
              <span className="sd-story-link" tabIndex={0}>
                {out}
              </span>
            </Tooltip>
          );
        return <Fragment key={i}>{out}</Fragment>;
      })}
    </>
  );
}

const OPENING_WORDS = 60;
const isHeading = (b: unknown) => /^h[2-4]$/.test(String(own(b).type));
/** A run of spans cut to its first `n` words, marks kept, ending with an ellipsis. */
function clipRun(spans: unknown, n: number): unknown[] {
  const out: unknown[] = [];
  let left = n;
  for (const sp of Array.isArray(spans) ? spans : []) {
    const o = own(sp);
    const text = typeof o.text === 'string' ? o.text : '';
    const words = text.split(/(\s+)/);
    const count = words.filter((w) => w.trim()).length;
    if (count <= left) {
      out.push(sp);
      left -= count;
      continue;
    }
    let kept = '';
    for (const w of words) {
      if (w.trim()) {
        if (!left) break;
        left--;
      }
      kept += w;
    }
    // At a sentence's end when one leaves at least half of what was kept, else at the word.
    const end = Math.max(kept.lastIndexOf('. '), kept.lastIndexOf('? '), kept.lastIndexOf('! '));
    out.push({ ...o, text: end > kept.length / 2 ? kept.slice(0, end + 1) : `${kept.trimEnd()}…` });
    break;
  }
  return out;
}
/** A block cut to about `n` words: a run of text at a word, a list after the items that fit. */
function clipBlock(b: unknown, n: number): unknown {
  const o = own(b);
  if (Array.isArray(o.items)) {
    const items: unknown[] = [];
    let left = n;
    for (const it of o.items) {
      const w = runText(it).split(/\s+/).filter(Boolean).length;
      if (w > left) {
        if (!items.length) items.push(clipRun(it, left));
        break;
      }
      items.push(it);
      left -= w;
    }
    return { ...o, items };
  }
  return Array.isArray(o.spans) ? { ...o, spans: clipRun(o.spans, n) } : b;
}
/**
 * A text's opening: whole blocks up to about sixty words, never ending on a heading. A first block (or one after a
 * heading) longer than that is cut at a word, so one long paragraph or list can't fill the sample.
 */
function openingOf(blocks: unknown[]): { shown: unknown[]; whole: number; cut: boolean } {
  const shown: unknown[] = [];
  let words = 0;
  for (const b of blocks) {
    const w = wordCount([b]);
    if (words + w <= OPENING_WORDS) {
      shown.push(b);
      words += w;
      continue;
    }
    if (!shown.some((x) => !isHeading(x))) {
      // A first paragraph a little long is still shown whole; only one far past the opening is cut.
      if (words + w <= OPENING_WORDS * 1.6) {
        shown.push(b);
        break;
      }
      shown.push(clipBlock(b, Math.max(OPENING_WORDS - words, 20)));
      return { shown, whole: shown.length - 1, cut: true };
    }
    break;
  }
  while (shown.length > 1 && isHeading(shown.at(-1))) shown.pop();
  return { shown, whole: shown.length, cut: false };
}
/** A text's first words, for telling two texts of the same size apart. */
const firstWords = (blocks: unknown[], n = 10) => {
  const words = blocks
    .flatMap((b) => {
      const o = own(b);
      return Array.isArray(o.items) ? o.items.map(runText) : [runText(o.spans)];
    })
    .join(' ')
    .split(/\s+/)
    .filter(Boolean);
  return words.length > n ? `${words.slice(0, n).join(' ')}…` : words.join(' ');
};

/**
 * A value in a line, for a value that was and a value that is: formatted text by its size and first words, so two texts
 * of the same size tell apart, and anything else as the table shows it.
 */
function Compact({ value, rows }: { value: unknown; rows?: boolean }) {
  if (!rows && Array.isArray(value) && value.length && value.every((b) => typeof own(b).type === 'string'))
    return (
      <>
        {textSize(value)}, beginning “{firstWords(value)}”
      </>
    );
  return <>{shown(value, rows)}</>;
}

/**
 * An entry's text as a reader meets it, block by block: headings, paragraphs, lists, quotes, and where a picture or a
 * table sits. A long text shows its opening, whole paragraphs that end on readable text, and the rest is a click away;
 * what is hidden isn't there for a screen reader either.
 */
function StoryText({ blocks, id }: { blocks: unknown[]; id: string }) {
  const [all, setAll] = useState(false);
  const text = useRef<HTMLDivElement>(null);
  const opening = openingOf(blocks);
  const long = opening.cut || opening.whole < blocks.length;
  // Shown in full, reading goes on where the opening stopped: focus moves to the first block it hadn't shown, so Tab
  // carries on through the rest of the text (its links) before the button after it.
  const toggle = () => {
    const opened = !all;
    flushSync(() => setAll(opened));
    if (opened) text.current?.querySelector<HTMLElement>('[data-continues]')?.focus({ preventScroll: false });
  };
  return (
    <>
      <div id={id} className="sd-story-text" ref={text}>
        {(long && !all ? opening.shown : blocks)
          .map((b, at) => {
            const i = at;
            const o = own(b);
            const type = String(o.type ?? 'p');
            if (Array.isArray(o.items)) {
              const List = type === 'ol' ? 'ol' : 'ul';
              return (
                <List key={i}>
                  {o.items.map((it, j) => (
                    <li key={j}>
                      <Run spans={it} />
                    </li>
                  ))}
                </List>
              );
            }
            if (type === 'image') {
              const alt = typeof o.alt === 'string' && o.alt.trim() ? o.alt.trim() : '';
              return (
                <p key={i} className="sd-story-aside">
                  <ImageIcon aria-hidden="true" />
                  {alt ? `Picture: ${alt}` : 'Picture with no description'}
                </p>
              );
            }
            if (type === 'table')
              return (
                <p key={i} className="sd-story-aside">
                  {`Table with ${Array.isArray(o.rows) ? o.rows.length : 0} rows`}
                </p>
              );
            if (type === 'hr') return <hr key={i} />;
            const run = <Run spans={o.spans} />;
            if (type === 'h2' || type === 'h3' || type === 'h4')
              return (
                <p key={i} className="sd-story-heading">
                  {run}
                </p>
              );
            if (type === 'blockquote') return <blockquote key={i}>{run}</blockquote>;
            if (type === 'pre') return <pre key={i}>{run}</pre>;
            return <p key={i}>{run}</p>;
          })
          .map((el, i) =>
            // The continuation: the first block the opening left out (or cut), a place to read on from.
            all && long && i === opening.whole ? (
              <div key={`continues-${i}`} data-continues="" tabIndex={-1} className="sd-story-continues">
                {el}
              </div>
            ) : (
              el
            )
          )}
      </div>
      {long && (
        <button type="button" className="link-btn sd-story-more" aria-expanded={all} aria-controls={id} onClick={toggle}>
          {all ? 'Show less of the text' : `Show all the text, ${wordCount(blocks).toLocaleString()} words`}
        </button>
      )}
    </>
  );
}

/**
 * The featured picture as the entry will show it, beside its description, or what is wrong with it: a picture that
 * can't be loaded here keeps its file's name, and a missing description is said where it is seen, with its path. A
 * description every record lacks is said quietly: the list of gaps above says it once for all of them.
 */
function StoryPicture({
  url,
  alt,
  altPath,
  onAlt,
  shared
}: {
  url: string;
  alt: string;
  altPath?: string;
  onAlt?: () => void;
  shared?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const file = url.split(/[?#]/)[0].split('/').filter(Boolean).at(-1) ?? url;
  return (
    <figure className="sd-story-figure" data-map-key="featuredImageAlt">
      {failed ? (
        <span className="sd-story-noimg">
          <ImageIcon aria-hidden="true" />
          <span>{file}</span>
        </span>
      ) : (
        // The description is said below it, as text: the picture itself is shown, not read out twice.
        <img src={url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      )}
      <figcaption>
        {alt ? (
          <p>
            <span className="sd-story-label">Alt text:</span> {alt}
          </p>
        ) : (
          <p className="sd-story-noalt">
            {shared ? (
              <span className="sd-entry-none">No alt text</span>
            ) : (
              <span className="badge amber">
                <TriangleAlert aria-hidden="true" />
                No alt text
              </span>
            )}
            {altPath !== undefined &&
              (onAlt ? (
                <button
                  type="button"
                  className="sd-entry-jump"
                  aria-label={`${altPath || 'Not read'}: change where Featured image alt text is read from`}
                  onClick={onAlt}
                >
                  {altPath ? <code>{altPath}</code> : <span className="sd-entry-none">Not read</span>}
                </button>
              ) : altPath ? (
                <code>{altPath}</code>
              ) : null)}
          </p>
        )}
      </figcaption>
    </figure>
  );
}

/** An entry as a reader meets it: its picture and description, its excerpt, and the opening of its text. */
function StoryPreview({
  entry,
  id,
  altPath,
  onAlt,
  hasBody,
  shared,
  attempt,
  bodyPath,
  onBody
}: {
  entry: Record<string, unknown>;
  id: string;
  altPath?: string;
  onAlt?: () => void;
  hasBody: boolean;
  /** The details every record leaves empty, said once above, so quiet here. */
  shared: { alt: boolean; body: boolean };
  /** Which test this preview is of: a picture that failed to load is tried again at the next. */
  attempt: number;
  bodyPath?: string;
  onBody?: () => void;
}) {
  const image = imageOf(entry.featuredImage);
  const url = typeof image.url === 'string' && image.url.trim() ? image.url : '';
  const alt = typeof image.alt === 'string' ? image.alt.trim() : '';
  const excerpt = typeof entry.excerpt === 'string' ? entry.excerpt.trim() : '';
  const body = Array.isArray(entry.body) ? entry.body : [];
  return (
    <div className={`sd-story${url ? ' with-picture' : ''}`}>
      {/* A new address, or a new test of the same one, tries the picture again. */}
      {url && <StoryPicture key={`${url} ${attempt}`} url={url} alt={alt} altPath={altPath} onAlt={onAlt} shared={shared.alt} />}
      <div className="sd-story-words">
        {excerpt && (
          <p className="sd-story-excerpt">
            <span className="sd-story-label">Excerpt:</span> {excerpt}
          </p>
        )}
        {hasBody &&
          (body.length ? (
            <StoryText blocks={body} id={`${id}-text`} />
          ) : (
            <p className="sd-story-missing">
              {shared.body ? (
                <span className="sd-entry-none">No text</span>
              ) : (
                <span className="badge amber">
                  <TriangleAlert aria-hidden="true" />
                  No text
                </span>
              )}
              {bodyPath !== undefined &&
                (onBody ? (
                  <button
                    type="button"
                    className="sd-entry-jump"
                    aria-label={`${bodyPath || 'Not read'}: change where Text is read from`}
                    onClick={onBody}
                  >
                    {bodyPath ? <code>{bodyPath}</code> : <span className="sd-entry-none">Not read</span>}
                  </button>
                ) : bodyPath ? (
                  <code>{bodyPath}</code>
                ) : null)}
            </p>
          ))}
      </div>
    </div>
  );
}

/**
 * A mapped record's head: the story it becomes, then its byline and date and its place among the records, and on the
 * right what a reader would miss in it, said by name when it is one thing. Closed, the heads line up as a list of the
 * sample's stories.
 */
function RecordHead({ index, entry, gaps, more }: { index: number; entry: Record<string, unknown>; gaps: string[]; more: boolean }) {
  const title = entryTitle(entry);
  const byline = bylineOf(entry);
  const date = readableDate(entry.publishedAt);
  return (
    <span className="sd-rec-head">
      <span className="sd-rec-id">
        <span className="sd-rec-title">{title ?? `Record ${index + 1}`}</span>
        <Facts className="sd-rec-facts">
          {title ? `Record ${index + 1}` : ''}
          {byline ? `By ${byline}` : ''}
          {date ?? ''}
        </Facts>
      </span>
      {gaps.length > 0 && (
        <>
          <span className="sr-only">, </span>
          <span className="badge amber sd-rec-gaps">
            <TriangleAlert aria-hidden="true" />
            {gaps.length === 1 ? `${gaps[0]} missing` : `${gaps.length} ${more ? 'more ' : ''}details missing`}
          </span>
        </>
      )}
    </span>
  );
}

/**
 * The details this one entry leaves empty that a reader would miss (emptyMeaning) and the sample's empty-field group
 * does not already name, by their names. One the site fills in or does without (no canonical address) isn't counted.
 */
function emptiesIn(
  entry: unknown,
  paths: Record<string, string> | undefined,
  fields: [string, { label: string }][],
  named: ReadonlySet<string>,
  given: ReadonlySet<string>,
  routed: boolean
): string[] {
  const e = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
  const values = (e.values && typeof e.values === 'object' ? e.values : {}) as Record<string, unknown>;
  // Not being hidden from search engines is an answer, never an empty detail.
  const details = detailsOf(routed).filter(
    (d) =>
      !SWITCHES.has(d.key) &&
      !named.has(`detail:${d.key}`) &&
      applies(d, e, paths, given) &&
      isEmpty(d.get(e)) &&
      emptyMeaning(d.key, e).warn
  );
  return [
    ...details.map((d) => (d.key === 'featuredImageAlt' ? 'Alt text' : d.label)),
    ...fields.filter(([name, f]) => !named.has(name) && !unsynced(f) && isEmpty(values[name])).map(([, f]) => f.label)
  ];
}

/** Whether a detail is one this entry is checked for: read by a path, given by some entry, or alt text for its picture. */
const applies = (
  d: { key: string; from: string },
  e: Record<string, unknown>,
  paths: Record<string, string> | undefined,
  given: ReadonlySet<string>
) => !!paths?.[d.from] || given.has(d.key) || (d.key === 'featuredImageAlt' && !!imageOf(e.featuredImage).url);

/** The details any of these entries has: each is then a row of every entry's table, empty where that one lacks it. */
const givenDetails = (entries: unknown[], routed: boolean): ReadonlySet<string> => {
  const own = (e: unknown) => (e && typeof e === 'object' ? (e as Record<string, unknown>) : {});
  const terms = (e: unknown) => (own(e).terms && typeof own(e).terms === 'object' ? (own(e).terms as Record<string, unknown>) : {});
  return new Set([
    ...detailsOf(routed)
      .filter((d) => entries.some((e) => e && typeof e === 'object' && !isEmpty(d.get(own(e)))))
      .map((d) => d.key),
    // Each grouping any of them is filed under, as `terms.<grouping>`.
    ...entries.flatMap((e) => Object.entries(terms(e)).flatMap(([tax, ids]) => (Array.isArray(ids) && ids.length ? [`terms.${tax}`] : [])))
  ]);
};

/** A list field's cells, as the sample breaks its rows down: the field's key, what a row is called, and each cell. */
type ListCells = { name: string; item: string; of: [string, { label?: string } | undefined][] };

/** A fold's summary: what it holds, then how many of its details are empty, said with a glyph and words. */
const FoldHead = ({
  title,
  name,
  empty,
  more,
  flag
}: {
  title: string;
  name?: string;
  empty: number;
  more?: boolean;
  /** A word on the record itself, as a badge: the one a Test stopped on (#6232). */
  flag?: string;
}) => (
  <>
    {title}
    {name && (
      <>
        {' '}
        <span className="sd-fold-name">{name}</span>
      </>
    )}
    {flag && (
      <>
        <span className="sr-only">, </span>
        <span className="badge">{flag}</span>
      </>
    )}
    {empty > 0 && <span className="sr-only">, </span>}
    {empty > 0 && (
      <span className="sd-fold-note">
        <TriangleAlert aria-hidden="true" />
        {empty} {more ? 'more ' : ''}empty
      </span>
    )}
  </>
);

/**
 * One entry as a table of its details, in the form's order and words: what each holds, and (for details read by
 * path) the key in the record it came from. Every field of the collection is listed, so an empty one is seen.
 */
function EntryTable({
  entry,
  paths,
  given,
  named,
  fields,
  groupings,
  caption,
  routed,
  sampled,
  jump,
  before,
  textShown
}: {
  routed: boolean;
  entry: unknown;
  /** What each detail changed since the last test held, by mapping key: said under its value now. */
  before?: Record<string, { known: boolean; value: unknown }>;
  /** The text is shown in full beside the table (StoryPreview): its row gives its size and where it is read. */
  textShown?: boolean;
  /** The way to the input a row is read by (by its mapping key), when the form has one and reads records as the sample did. */
  jump?: (mapKey: string, label: string, item?: number) => (() => void) | undefined;
  paths?: Record<string, string>;
  given: ReadonlySet<string>;
  named: ReadonlySet<string>;
  /** How many entries the sample made: a field empty in them all is said to be, by that count. */
  sampled: number;
  fields: [string, { label: string; type?: string; itemLabel?: string; fields?: Record<string, { label?: string } | undefined> }][];
  groupings: Groupings;
  caption: string;
}) {
  const e = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
  const values = (e.values && typeof e.values === 'object' ? e.values : {}) as Record<string, unknown>;
  const terms = (e.terms && typeof e.terms === 'object' ? e.terms : {}) as Record<string, unknown>;
  const rows = [
    // Whether search engines may list it is said either way once it is read: not hidden is an answer too.
    // A detail the last change stopped reading stays, with what it was, so the change is seen where it was made.
    ...detailsOf(routed)
      .filter((d) => applies(d, e, paths, given) || (before && Object.hasOwn(before, d.from)))
      .map((d) => ({
        key: d.key,
        mapKey: d.from,
        label: d.label,
        from: paths?.[d.from],
        value: SWITCHES.has(d.key) ? (d.get(e) ?? false) : d.get(e),
        all: named.has(`detail:${d.key}`)
      })),
    ...fields.map(([name, f]) => ({
      key: `values.${name}`,
      mapKey: `values.${name}`,
      label: f.label,
      from: paths?.[`values.${name}`],
      value: values[name],
      shared: named.has(name),
      all: named.has(name),
      never: unsynced(f),
      rows: f.type === 'list',
      // A list's cells, each read by a path within its row: what the one-line summary can't show.
      cells: f.type === 'list' ? ({ name, item: f.itemLabel || 'Row', of: Object.entries(f.fields ?? {}) } as ListCells) : undefined
    })),
    // A grouping's terms by their names, for each grouping read or given: an entry filed under none is not missing one.
    ...groupings
      .filter(([tax]) => paths?.[`terms.${tax}`] || given.has(`terms.${tax}`) || (before && Object.hasOwn(before, `terms.${tax}`)))
      .map(([tax, g]) => ({
        key: `terms.${tax}`,
        mapKey: `terms.${tax}`,
        label: g.label,
        from: paths?.[`terms.${tax}`],
        value: Array.isArray(terms[tax])
          ? (terms[tax] as unknown[]).map((id) => (typeof id === 'string' && Object.hasOwn(g.terms, id) ? g.terms[id].label : String(id)))
          : undefined,
        shared: true
      }))
  ];
  // Grouped as a reader meets them: the story, the collection's own fields, search engines, then address, dates and ID.
  const groupOf = (key: string) =>
    key.startsWith('values.') || key.startsWith('terms.') ? 1 : [0, 2, 3][DETAIL_GROUPS.findIndex((g) => g.keys.includes(key))];
  const groups = ['The story', 'This collection’s fields', 'Search engines', 'Address, dates and ID']
    .map((label, g) => ({
      label,
      rows: rows
        .filter((r) => groupOf(r.key) === g)
        .sort((a, b) => {
          const keys = DETAIL_GROUPS.flatMap((d) => d.keys);
          const at = (k: string) => (keys.includes(k) ? keys.indexOf(k) : keys.length);
          return at(a.key) - at(b.key);
        })
    }))
    .filter((g) => g.rows.length);
  const span = paths ? 3 : 2;
  return (
    <table className={`sd-entry${paths ? ' read' : ''}`}>
      <caption className="sr-only">{caption}</caption>
      {/* The columns are sized here, by the table's own layout: the value, which is what is checked, gets the most room,
          and the path it was read from follows it. */}
      <colgroup>
        <col className="sd-col-detail" />
        <col />
        {paths && <col className="sd-col-from" />}
      </colgroup>
      <thead>
        <tr>
          <th scope="col">Detail</th>
          <th scope="col">Value</th>
          {paths && (
            <th scope="col">
              Read from
              {/* Each path below is a way to where it is typed: said once, at the column's head. */}
              {jump && <PenLine className="sd-col-cue" aria-hidden="true" />}
            </th>
          )}
        </tr>
      </thead>
      {groups.map((g) => (
        <tbody key={g.label}>
          <tr className="sd-entry-group">
            <th scope="rowgroup" colSpan={span}>
              {g.label}
            </th>
          </tr>
          {g.rows.map((r) => {
            const text = isEmpty(r.value)
              ? ''
              : textShown && r.key === 'body' && Array.isArray(r.value)
                ? textSize(r.value)
                : shown(r.value, 'rows' in r && r.rows === true);
            const from = r.from ? <code>{r.from}</code> : <span className="sd-entry-none">Not read</span>;
            // A wrong or missing value is put right where its path is typed: the path is the way there.
            const go = jump && !('never' in r && r.never) ? jump(r.mapKey, r.label) : undefined;
            const cells = 'cells' in r && Array.isArray(r.value) && r.value.length ? (r.cells as ListCells | undefined) : undefined;
            const meaning = r.key.startsWith('values.') ? { warn: true, text: 'Empty' } : emptyMeaning(r.key, e);
            // What the last test read here, when a change of the settings since gave it another value.
            const was = before && Object.hasOwn(before, r.mapKey) ? before[r.mapKey] : undefined;
            const wasRows = 'rows' in r && r.rows === true;
            return (
              <Fragment key={r.key}>
                <tr className={cells ? 'sd-entry-parent' : undefined} data-map-key={r.mapKey}>
                  <th scope="row">{r.label}</th>
                  <td className="sd-entry-value">
                    {text && 'rows' in r && r.rows === true && Array.isArray(r.value) ? (
                      <EntryRows value={r.value} />
                    ) : text ? (
                      <Breakable text={text} />
                    ) : 'never' in r && r.never ? (
                      <span className="sd-entry-none">Not synced</span>
                    ) : 'all' in r && r.all ? (
                      // Empty in all of them, and said once above them: no glyph here, so the fold heads count what is not.
                      <span className="sd-entry-none">{sampled > 1 ? `Empty in all ${sampled}` : 'Empty'}</span>
                    ) : 'shared' in r && r.shared ? (
                      <span className="sd-entry-none">None</span>
                    ) : meaning.warn ? (
                      // Empty in this entry alone, where a reader would miss it: what its fold head counts.
                      <span className="sd-entry-none only">
                        <TriangleAlert aria-hidden="true" />
                        {meaning.text}
                      </span>
                    ) : (
                      // Empty, and the site does without it or fills it in: said quietly, with what happens instead.
                      <span className="sd-entry-none">{meaning.text}</span>
                    )}
                    {was && (
                      <span className="sd-entry-was">
                        {!was.known ? (
                          'Not in the last sample'
                        ) : (
                          <>
                            Before the change:{' '}
                            {isEmpty(was.value) ? (
                              <span className="sd-entry-none">empty</span>
                            ) : (
                              <Compact value={was.value} rows={wasRows} />
                            )}
                          </>
                        )}
                      </span>
                    )}
                  </td>
                  {paths && (
                    <td className="sd-entry-from">
                      {go ? (
                        <button
                          type="button"
                          className="sd-entry-jump"
                          aria-label={`${r.from ?? 'Not read'}: change where ${r.label} is read from`}
                          onClick={go}
                        >
                          {from}
                        </button>
                      ) : (
                        from
                      )}
                    </td>
                  )}
                </tr>
                {cells && (
                  // Each row of a list, cell by cell, with the path it was read by: a cell swapped or left empty is seen.
                  <tr className="sd-entry-cells">
                    <td colSpan={paths ? 3 : 2}>
                      <Disclosure className="sd-cells" summary={`Each ${cells.item.toLowerCase()}’s cells`}>
                        <table className="sd-cells-table">
                          <caption className="sr-only">{`${r.label}, ${cells.item.toLowerCase()} by ${cells.item.toLowerCase()}`}</caption>
                          <colgroup>
                            <col className="sd-col-detail" />
                            <col />
                            {paths && <col className="sd-col-from" />}
                          </colgroup>
                          <thead>
                            <tr>
                              <th scope="col">Cell</th>
                              <th scope="col">Value</th>
                              {paths && <th scope="col">Read from</th>}
                            </tr>
                          </thead>
                          {(r.value as unknown[]).map((row, i) => {
                            const own = (row && typeof row === 'object' ? row : {}) as Record<string, unknown>;
                            return (
                              <tbody key={i}>
                                <tr className="sd-cells-item">
                                  <th scope="rowgroup" colSpan={paths ? 3 : 2}>
                                    {cells.item} {i + 1}
                                  </th>
                                </tr>
                                {cells.of.map(([cell, c]) => {
                                  const at = paths?.[`cells.${cells.name}.${cell}`];
                                  const where = at ? <code>{at}</code> : <span className="sd-entry-none">Not read</span>;
                                  const goCell = jump?.(`cells.${cells.name}.${cell}`, `${r.label} › ${c?.label || cell}`, i);
                                  return (
                                    <tr key={cell} data-map-key={`cells.${cells.name}.${cell}`} data-item={i}>
                                      <th scope="row">{c?.label || cell}</th>
                                      <td className="sd-entry-value">
                                        {isEmpty(own[cell]) ? <span className="sd-entry-none">Empty</span> : shown(own[cell])}
                                        {before?.[`cells.${cells.name}.${cell}#${i}`] && (
                                          <span className="sd-entry-was">
                                            Before the change:{' '}
                                            {(() => {
                                              const v = before[`cells.${cells.name}.${cell}#${i}`].value;
                                              return isEmpty(v) || v === 'Empty' ? <span className="sd-entry-none">empty</span> : shown(v);
                                            })()}
                                          </span>
                                        )}
                                      </td>
                                      {paths && (
                                        <td className="sd-entry-from">
                                          {goCell ? (
                                            <button
                                              type="button"
                                              className="sd-entry-jump"
                                              aria-label={`${at ?? 'Not read'}: change where ${r.label} › ${c?.label || cell} is read from`}
                                              onClick={goCell}
                                            >
                                              {where}
                                            </button>
                                          ) : (
                                            where
                                          )}
                                        </td>
                                      )}
                                    </tr>
                                  );
                                })}
                              </tbody>
                            );
                          })}
                        </table>
                      </Disclosure>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      ))}
    </table>
  );
}

/**
 * What a saved list's row key (`rowId.<field>`) or cell (`cells.<field>.<cell>`) is called when its list no longer
 * reads it (the field is gone or no list, or the list has no such cell), or undefined while it does.
 */
function staleListKey(k: string, fields: Record<string, CollectionFieldSchema>): string | undefined {
  const [kind, rest] = [k.slice(0, k.indexOf('.')), k.slice(k.indexOf('.') + 1)];
  const field = kind === 'cells' ? rest.slice(0, rest.indexOf('.')) : rest;
  const f = Object.hasOwn(fields, field) ? fields[field] : undefined;
  if (kind === 'rowId') return f?.type === 'list' ? undefined : `${field}’s row key (a list the collection no longer has)`;
  const cell = rest.slice(rest.indexOf('.') + 1);
  if (f?.type === 'list' && Object.hasOwn(f.fields ?? {}, cell)) return undefined;
  return f?.type === 'list'
    ? `${f.label} › ${cell} (a cell the list no longer has)`
    : `${field} › ${cell} (a list the collection no longer has)`;
}

/**
 * Where a list field's rows are read (#2942): the list in each record its rows are made from, the key each item is
 * known by, and where each cell is read within an item. Typed by key into the form's flat paths (SourceForm.mapping).
 */
function ListMapping({
  uid,
  name,
  field,
  mapping,
  onChange,
  action
}: {
  uid: string;
  name: string;
  field: ListFieldSchema;
  mapping: Record<string, string>;
  onChange: (m: Record<string, string>) => void;
  /** The way back to the sample's row a path was followed from, beside that path's input. */
  action?: (key: string) => ReactNode;
}) {
  const path = mapping[`values.${name}`] ?? '';
  const cells = Object.entries(field.fields && typeof field.fields === 'object' ? field.fields : {});
  const read = cells.some(([cell]) => mapping[`cells.${name}.${cell}`]?.trim());
  const error =
    path.trim() && !read
      ? 'Say where at least one cell is read in a row.'
      : !path.trim() && read
        ? 'Say where the list of rows is.'
        : undefined;
  const input = (key: string, label: string, placeholder: string, hint?: string) => (
    <Field key={key} label={label} controlId={`${uid}-map-${key}`} action={action?.(key)} {...(hint ? { hint } : {})}>
      <input
        id={`${uid}-map-${key}`}
        className="input"
        placeholder={placeholder}
        value={mapping[key] ?? ''}
        onChange={(e) => onChange({ ...mapping, [key]: e.target.value })}
      />
    </Field>
  );
  return (
    <div className="sd-map-list" role="group" aria-label={`Where ${field.label}’s rows are read from`}>
      <Field
        label={field.label}
        controlId={`${uid}-map-values-${name}`}
        action={action?.(`values.${name}`)}
        {...(error
          ? { error }
          : { hint: 'The list in each record its rows are made from, such as acf.team_members. The source writes every row.' })}
      >
        <input
          id={`${uid}-map-values-${name}`}
          className="input"
          placeholder="Not read"
          value={path}
          onChange={(e) => onChange({ ...mapping, [`values.${name}`]: e.target.value })}
        />
      </Field>
      {input(`rowId.${name}`, `Each ${field.itemLabel || 'row'}’s key`, 'Not read', 'Keeps a row’s ID when the source edits or moves it.')}
      {cells.map(([cell, c], i) =>
        input(
          `cells.${name}.${cell}`,
          `${field.itemLabel || 'Row'} › ${c?.label || cell}`,
          'Not read',
          i === 0 ? 'Where it is in each item, such as name, or . for the item itself in a list of words or numbers.' : undefined
        )
      )}
    </div>
  );
}

/** A fold in the sample: the house row fold, in the sample's bordered card. */
function Fold({ open, summary, label, children }: { open?: boolean; summary: ReactNode; label?: string; children: ReactNode }) {
  return (
    <Disclosure row className="sd-fold" open={open} summary={summary} summaryLabel={label}>
      {children}
    </Disclosure>
  );
}

/** One line of formatted JSON in the editors' colours: keys, strings, numbers, and true, false and null. */
const JSON_TOKEN = /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b/g;
function jsonTokens(line: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of line.matchAll(JSON_TOKEN)) {
    const i = m.index ?? 0;
    if (i > at) out.push(line.slice(at, i));
    const [whole, str, colon, num, word] = m;
    out.push(
      str !== undefined ? (
        <span key={i} className={colon ? 'sd-json-key' : 'sd-json-str'}>
          {str}
        </span>
      ) : (
        <span key={i} className={num !== undefined ? 'sd-json-num' : 'sd-json-word'}>
          {num ?? word}
        </span>
      )
    );
    if (colon) out.push(colon);
    at = i + whole.length;
  }
  if (at < line.length) out.push(line.slice(at));
  return out;
}
/**
 * A record as the source sent it: formatted JSON whose long values wrap under their own key rather than running off the
 * side, so a record reads whole. Scrolled by itself, and reached by Tab so it can be scrolled from the keyboard.
 */
const Raw = ({ value, label }: { value: unknown; label: string }) => (
  <pre className="sd-raw" tabIndex={0} role="region" aria-label={label}>
    {json(value)
      .split('\n')
      .map((line, i) => (
        <span key={i} className="sd-json-line" style={{ '--sd-indent': /^ */.exec(line)![0].length } as CSSProperties}>
          {jsonTokens(line)}
        </span>
      ))}
  </pre>
);
/** What a record calls itself, to name it in its fold: its title or name, else its slug or ID, when it has one. */
function recordName(r: unknown): string | undefined {
  if (!r || typeof r !== 'object') return undefined;
  for (const k of ['title', 'name', 'label', 'slug', 'id', '_id', 'uuid']) {
    const v = (r as Record<string, unknown>)[k];
    if ((typeof v === 'string' && v.trim()) || (typeof v === 'number' && Number.isFinite(v))) return String(v).trim();
  }
  return undefined;
}
/** How a scroll the dialog makes moves: at once when the person asks for less motion. */
const scrollBehavior = (): ScrollBehavior => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
/** Each required setting as the footer asks for it, by the words the form labels it with. */
const REQUIRED_WORDS: Record<string, (adapter: SourceForm['adapter']) => string> = {
  url: (a) =>
    a === 'strapi' || a === 'wordpress'
      ? 'the site address'
      : a === 'directus'
        ? 'the Directus address'
        : a === 'ghost'
          ? 'the API URL'
          : a === 'csv'
            ? 'the link'
            : a === 'feed'
              ? 'the feed or website address'
              : 'the address',
  graphql: () => 'the query',
  groq: () => 'the query',
  spaceId: () => 'the space ID',
  contentType: () => 'the content type ID',
  projectId: () => 'the project ID',
  dataset: () => 'the dataset',
  resource: (a) => (a === 'strapi' ? 'the collection’s API name' : a === 'directus' ? 'the collection’s name' : 'the type of post'),
  dataSourceId: () => 'the data source ID',
  baseId: () => 'the base ID',
  table: () => 'the table'
};
/** Everything that decides which records a Test reads (not how they become entries), with the secrets kept, as one key. */
const whereOf = ({ mapping: _m, bodyFormat: _b, converter: _c, shape: _s, removal: _r, name: _n, ...where }: SourceForm, secrets: number) =>
  JSON.stringify([where, secrets]);
/** What the source is asked, whatever the settings say of where its records are in the reply. */
const askedOf = (form: SourceForm, secrets: number) => whereOf({ ...form, itemsPath: '' }, secrets);
const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);

/**
 * The settings the dialog starts from: a draft of the collection's own (the assistant's, #1964) as a source would keep
 * it, or the saved ones. A draft for another collection, or of a source the collection does not have, is not used.
 */
function startingFrom(
  draft: SourceSettingsDraft | undefined,
  collectionId: string,
  existing: SourceDoc | undefined
): SourceDoc | undefined {
  if (!draft || draft.collectionId !== collectionId || (existing && existing.id !== draft.sourceId)) return existing;
  const { sourceId, converter, ...rest } = draft;
  return {
    ...rest,
    schemaVersion: existing?.schemaVersion ?? 0,
    id: sourceId,
    ...(typeof converter === 'string' ? { converter: { file: CONVERTER_FILE, code: converter } } : {})
  } as SourceDoc;
}

/**
 * Settings a dialog was closed on unsaved (#3038), by the project opening and collection they are for, with the saved
 * settings they were made from: the dialog opens on them again while those are still the saved ones, so leaving it to
 * add a grouping's terms in Content loses nothing typed. Only in this window's memory, never written anywhere.
 */
const keptForms = new Map<string, { form: SourceForm; from: string }>();
const keptKey = (opening: string, collectionId: string) => JSON.stringify([opening, collectionId]);

/**
 * `opening`: the project it is for (its workspace key; the one open when it mounts, when not given). `draft`: settings
 * to start from in place of the saved ones, as the assistant drafted them (#1964) for the author to enter a secret they
 * name: nothing of them is saved until the author tests and saves them here.
 */
/** The words of a kind of custom field, as the script reference names it. */
const kindWords = (type: string) => FIELD_KIND_WORDS[type] ?? type;

/**
 * A field or detail every entry of a sample left empty: why (the path read, and whether the records held a value
 * there), a key to read it from instead, where it is read now once that changed, and the input that says where.
 */
type Gap = {
  name: string;
  label: string;
  path: string;
  suggestion: string | undefined;
  changed: string | undefined;
  held: boolean;
  target: string;
  /** A cell of a list's rows, read within each row rather than from the record. */
  cell?: boolean;
};

/** A Test's sample: what it read, and the paths each detail was read from as it ran (by mapping key). */
type SampleShown = {
  key: string;
  shape: SourceForm['shape'];
  where: string;
  asked: string;
  paths?: Record<string, string>;
  /** The details the author said where to read at the Test, rather than leaving them to the defaults. */
  typed?: string[];
  result: SourceSampleResult;
};

/**
 * What a conversion script gives back, for `collection`: its entry details, its custom fields by the exact keys
 * `values` names them by (with their labels and kinds, a list's cells, a choice's options), its groupings by the keys
 * `terms` names them by (with their terms' IDs), and the helpers convert and fetchAll are given.
 */
function ScriptReference({
  collection,
  reads = true
}: {
  collection: CollectionDoc;
  /** Whether a script may read the source itself. */ reads?: boolean;
}) {
  const fields = converterFields(collection);
  const groupings = converterGroupings(collection);
  const details = [
    'externalId',
    'title',
    'slug',
    'publishedAt',
    'updatedAt',
    'draft',
    'authors',
    'excerpt',
    'featuredImage',
    'seo',
    ...(collection.hasBody !== false ? ['body'] : [])
  ];
  return (
    <Disclosure className="sd-script-ref" summary="Keys and helpers the script can use" testId="source-script-reference">
      {/* Held to a scrolled well, so opening it never pushes the script out of view: reached by Tab to be scrolled. */}
      <div className="sd-script-ref-body" tabIndex={0} role="region" aria-label="Keys and helpers the script can use">
        <p className="sd-part-hint">
          Each entry convert gives back may have{' '}
          {details.map((d, i) => (
            <span key={d}>
              {i ? ', ' : ''}
              <code>{d}</code>
            </span>
          ))}
          .{collection.hasBody === false ? ` ${possessive(collection.name)} entries have no text of their own, so they take no body.` : ''}
        </p>
        {fields.length > 0 && (
          <>
            <h4 className="sd-subhead">Fields, under values</h4>
            <ul className="sd-script-ref-list" aria-label="Fields, under values">
              {fields.map((f) => (
                <li key={f.key}>
                  <code>{f.key}</code> {f.label} ({kindWords(f.type)}
                  {f.options?.length ? `: ${f.options.join(', ')}` : ''}){f.unsynced ? ` ${f.unsynced}` : ''}
                  {f.cells && (
                    <ul>
                      {f.cells.map((c) => (
                        <li key={c.key}>
                          <code>{c.key}</code> {c.label} ({kindWords(c.type)})
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
        {groupings.length > 0 && (
          <>
            <h4 className="sd-subhead">Groupings, under terms (lists of term IDs)</h4>
            <ul className="sd-script-ref-list" aria-label="Groupings, under terms">
              {groupings.map((g) => (
                <li key={g.key}>
                  <code>{g.key}</code> {g.label}
                  {g.termIds.length ? (
                    <>
                      {': '}
                      {g.termIds.map((id, i) => (
                        <span key={id}>
                          {i ? ', ' : ''}
                          <code>{id}</code>
                        </span>
                      ))}
                    </>
                  ) : (
                    ': no terms yet'
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
        <h4 className="sd-subhead">Helpers</h4>
        <ul className="sd-script-ref-list" aria-label="Helpers">
          <li>
            <code>helpers.get(value, &quot;a.b[0]&quot;)</code> reads a path in a record.
          </li>
          <li>
            <code>helpers.image(url, {'{ alt }'})</code> makes a picture from its web address.
          </li>
          <li>
            <code>helpers.date(value)</code> makes a date YYYY-MM-DD, and <code>helpers.dateTime(value)</code> a date and time
            YYYY-MM-DDTHH:MM at the clock time written, or, given a time zone (
            <code>helpers.dateTime(value, &quot;Europe/Paris&quot;)</code>), the time there of a moment sent in UTC.
          </li>
          <li>
            <code>helpers.richText.fromText</code>, <code>fromHtml</code>, <code>fromMarkdown</code>, <code>fromContentful</code>,{' '}
            <code>fromPortableText</code> and <code>fromStrapiBlocks</code> make rich text.
          </li>
          {reads && (
            <li>
              <code>export async function fetchAll(helpers)</code> reads the records itself, for several addresses joined or pages the
              settings above can’t follow: it returns the records convert gets, and its helpers add{' '}
              <code>helpers.fetchJson(url, {'{ method, headers, query, body }'})</code>, which asks the source’s own server.
            </li>
          )}
        </ul>
      </div>
    </Disclosure>
  );
}

export function SourceDialog({
  collectionId,
  onClose,
  opening: openedFor,
  draft: drafted
}: {
  collectionId: string;
  onClose: () => void;
  opening?: string;
  draft?: SourceSettingsDraft;
}) {
  const snap = useStore((s) => s.snapshot);
  const [opening] = useState(() => openedFor ?? snap?.workspaceKey ?? '');
  const collection = snap && Object.hasOwn(snap.state.collections, collectionId) ? snap.state.collections[collectionId] : undefined;
  const existing = snap ? sourceOfCollection(snap.state, collectionId) : undefined;
  /** The settings as the dialog was opened on them: Save never writes over a later change. */
  const [base] = useState(() => (existing ? sourceFingerprint(existing) : null));
  /**
   * The saved settings a form kept here was made from, and whether the collection was bound to them (a first sync binds
   * it, locking the kind of source): a form kept from other settings, or before the binding changed, is not opened on.
   */
  const [from] = useState(() => JSON.stringify([base, collection?.settings.sourceId ?? null]));
  /** The form the saved settings make: what “Start over” goes back to, and what closing on keeps nothing. */
  const [savedForm] = useState<SourceForm | null>(() =>
    snap && collection ? sourceForm(snap.state, collection.settings, existing) : null
  );
  /** Settings left unsaved here before, while the saved ones are still those they were made from; an assistant's draft comes first. */
  const [kept, setKept] = useState(() => {
    const k = keptForms.get(keptKey(opening, collectionId));
    return !drafted && k && k.from === from ? k.form : null;
  });
  const [form, setForm] = useState<SourceForm | null>(
    () => kept ?? (snap && collection ? sourceForm(snap.state, collection.settings, startingFrom(drafted, collectionId, existing)) : null)
  );
  const [saved, setSaved] = useState<string[]>([]);
  /** The secrets linked to an endpoint variable, by name, and the variables one can be linked to (#3045). */
  const [links, setLinks] = useState<{ links: Record<string, SecretLink>; variables: string[] | null; known: boolean }>({
    links: {},
    variables: null,
    known: false
  });
  const [secretsRead, setSecretsRead] = useState(0);
  /** Why the secrets could not be read the last time: their rows wait, unchangeable, until a read succeeds. */
  const [secretsError, setSecretsError] = useState<string | null>(null);
  /** Rows waiting for the secrets to be read again after a change: each for a read begun after the change (`after`). */
  const reread = useRef<Array<{ after: number; done: () => void }>>([]);
  const changes = useRef(0);
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);
  /** The last Test: what it read, and the paths each detail was read from as it ran (by mapping key). */
  const [sample, setSample] = useState<SampleShown | null>(null);
  /** The last Test that passed: still shown, as that test's, when a later one fails before the source answers. */
  const [passed, setPassed] = useState<SampleShown | null>(null);
  /** The passing Test before the last one, when both read records by a mapping: what a change of paths since did to them. */
  const [prior, setPrior] = useState<SampleShown | null>(null);
  /**
   * Where a path's way to its input was taken from (a record, by its place, and the detail's mapping key), so the person
   * gets back to that row: from beside the input, from the footer, and after the next Test.
   */
  const [back, setBack] = useState<BackTo | null>(null);
  /** Where the next passing Test goes back to: the row a path was last followed from, kept after the way back is used. */
  const anchorRef = useRef<BackTo | null>(null);
  /** Each test's sample, numbered as it is first shown, so what is drawn from one (a picture) can start over at the next. */
  const attempts = useRef({ seen: new WeakMap<object, number>(), count: 0 });
  const attemptOf = (o: object) => {
    const a = attempts.current;
    let n = a.seen.get(o);
    if (n === undefined) a.seen.set(o, (n = ++a.count));
    return n;
  };
  /** What the source sent at the last Test that passed: kept to read beside a script that then stops on a record. */
  /** The records as the source sent them at the last Test that read any: that Test's result (`of`) and how it read them. */
  const [lastRaw, setLastRaw] = useState<{
    raw: unknown[];
    /** The record that Test's mapping refused, which may be past the first few (#6232). */
    stoppedOn?: SourceStoppedOn;
    /** Which Test (or Save's) read them, counted: a record refused anew is shown open, as it is first. */
    run: number;
    where: string;
    of: SourceSampleResult;
    passed: boolean;
    shape: SourceForm['shape'];
    converter: string;
  } | null>(null);
  /** The last Test stopped inside the script: those records stay on show while it is fixed, until a Test passes. */
  const [checkAgainst, setCheckAgainst] = useState(false);
  /** The table a Google Sheet or CSV link's last Test read (#4556), by the address it was read at: its columns to choose from. */
  /** `stale`: the latest Test (or Save's) of the settings read no table, so the one kept is an earlier Test's. */
  const [sheet, setSheet] = useState<{ url: string; table: SourceTable; stale: boolean } | null>(null);
  /** The feeds a website's page named at the last Test (or Save's) of its address (#4557), by the address tested. */
  const [feedChoice, setFeedChoice] = useState<{ url: string; choice: FeedChoice } | null>(null);
  /** The address was left (or the footer sent the person to it): what is wrong with it shows at it from then on, not while it is first typed. */
  const [addressLeft, setAddressLeft] = useState(false);
  const recordsHead = useRef<HTMLHeadingElement>(null);
  const rawRuns = useRef(0);
  const replyHead = useRef<HTMLHeadingElement>(null);
  const scriptHandle = useRef<ScriptHandle | null>(null);
  const variablesIssue = useMemo(() => variablesProblem(form?.variables ?? ''), [form?.variables]);
  const queryHandle = useRef<ScriptHandle | null>(null);
  const variablesHandle = useRef<ScriptHandle | null>(null);
  const sampleRef = useRef<HTMLElement>(null);
  const sampleHead = useRef<HTMLHeadingElement>(null);
  /** The sample's empty fields, and its Test them again: where focus goes as one repair after another is made. */
  const gapsRef = useRef<HTMLDivElement>(null);
  const gapsMore = useRef<HTMLButtonElement>(null);
  const testAgain = useRef<HTMLButtonElement>(null);
  /** Every empty field shown, once the person asked for the ones past the first few. */
  const [allGaps, setAllGaps] = useState(false);
  /**
   * How the details a kind reads by default were last left open or closed, for that kind and the author's own values in
   * them at the time; until then, or once those values change, they follow `defaultsOpen`.
   */
  const [defaultsFold, setDefaultsFold] = useState<{ adapter: string; own: string; open: boolean }>();
  /** The Test last seen, so a new one that finds a folded detail empty opens them again though they were closed. */
  const [defaultsSample, setDefaultsSample] = useState<SampleShown | null>(null);
  const testButton = useRef<HTMLButtonElement>(null);
  /** The secrets the settings named when they last made sense: a slip elsewhere in the form never takes away a secret's row (and what is typed in it). */
  const lastSecrets = useRef<string[]>([]);
  const uid = useId();
  useEffect(() => {
    let live = true;
    // A read begun before a change says nothing of it: only those waiting on a change made before this read go on.
    const read = changes.current;
    // Not known until both are read: a new value for a linked secret is the variable's, so a row waits for its link.
    void Promise.all([api.project.sourceSecretNames(opening), api.project.sourceSecretLinks(opening)])
      .then(([names, linked]) => {
        if (!live) return;
        setSaved(names);
        setLinks({
          links: Object.fromEntries((linked?.links ?? []).map((l) => [l.name, { env: l.env, problem: l.problem }])),
          variables: linked?.variables ?? null,
          known: true
        });
        setSecretsError(null);
      })
      .catch((e: unknown) => {
        if (!live) return;
        // What the rows show may be out of date now (a secret linked, its link gone): none is changed until read again.
        setLinks((l) => ({ ...l, known: false }));
        setSecretsError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!live) return;
        const ready = reread.current.filter((w) => w.after <= read);
        reread.current = reread.current.filter((w) => w.after > read);
        ready.forEach((w) => w.done());
      });
    return () => {
      live = false;
    };
  }, [opening, secretsRead]);
  // A credential changed in the Endpoints panel: what each secret shares, and whether it can sign in, may have too.
  useEffect(() => onCredentialsChanged((origin) => origin !== reread && setSecretsRead((n) => n + 1)), []);
  /** Read the secrets again after one changed here, and say so to the Endpoints panel: done once they are shown. */
  const secretChanged = () =>
    new Promise<void>((done) => {
      reread.current.push({ after: ++changes.current, done });
      setSecretsRead((n) => n + 1);
      credentialsChanged(reread);
    });
  const draft = useMemo(() => (form && collection ? sourceDraft(form, collectionId) : null), [form, collection, collectionId]);
  // A passing Test brings its sample into view, so what it read is seen without hunting for it.
  useEffect(() => {
    if (sample?.result.ok) sampleRef.current?.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
  }, [sample]);
  // The conversion script and the GraphQL query, kept for a crash (#3838) while they differ from the saved settings, and
  // taken back as the dialog opens on those settings again after one. Kept, too, while the form is kept unsaved for the
  // next opening. Never the other settings: those hold credentials.
  // Kept while the form holds it, shown or not; taken back and offered only while its editor shows (the script for a
  // source that converts its records, the query for a GraphQL one).
  const codeCopy = (k: 'converter' | 'graphql', label: string, shown: boolean) => ({
    key: snap && collection && form && savedForm && snap.workspaceKey === opening ? `code:source:${collectionId}:${k}` : null,
    shown,
    label,
    saved: savedForm?.[k] ?? null,
    edit: form?.[k] ?? null,
    restore: (text: string) => setForm((f) => (f ? { ...f, [k]: text } : f)),
    revert: () => setForm((f) => (f && savedForm ? { ...f, [k]: savedForm[k] } : f)),
    keepOnClose: () => keptForms.has(keptKey(opening, collectionId))
  });
  const keptScript = useCodeCopy(
    codeCopy('converter', `Edit the conversion script of ${collection?.settings.name ?? 'a collection'}`, form?.shape === 'converter')
  );
  const keptQuery = useCodeCopy(
    codeCopy('graphql', `Edit the GraphQL query of ${collection?.settings.name ?? 'a collection'}`, form?.adapter === 'graphql')
  );
  if (!snap || !collection || !form || snap.workspaceKey !== opening) return null;
  const set = (patch: Partial<SourceForm>) => setForm({ ...form, ...patch });
  const spec = SOURCE_ADAPTERS[form.adapter];
  /** Its drafts edited here (#4651): an unpublished document's entry becomes a draft, whatever removal was set. */
  const drafting = form.adapter === 'sanity' && form.editing;
  // A kind this version cannot read is never shown as another, nor saved as one.
  const unknownKind = !!existing && !isBuiltInAdapter(existing.adapter);
  // What a Test read also depends on: the secrets' values (each save of one counts), and the collection's fields and
  // groupings (a record's terms are matched to its terms).
  const key =
    typeof draft === 'string' || !draft || unknownKind
      ? null
      : JSON.stringify([draft, secretsRead, collection.settings.fields, collection.settings.taxonomies]);
  const [typedSecrets, setTypedSecrets] = useState<string[]>([]);
  const secretTyped = (name: string, typed: boolean) =>
    setTypedSecrets((was) => (typed === was.includes(name) ? was : typed ? [...was, name] : was.filter((n) => n !== name)));
  const tested = sample && sample.key === key && sample.result.ok && !typedSecrets.some((n) => saved.includes(n));
  /** The last Test was of the settings as they are now. */
  const current = !!sample && sample.key === key;
  const secretNames =
    typeof draft === 'object' && draft ? (lastSecrets.current = draftSecretNames(draft).filter(isSecretName)) : lastSecrets.current;
  const missingSecrets = secretNames.filter((n) => !saved.includes(n));
  /** Secrets with a new value typed over the one they have, not kept yet: a Test would sign in with the old one. */
  const unkept = secretNames.filter((n) => typedSecrets.includes(n) && !missingSecrets.includes(n));
  /** The first required setting left empty, by its form key: a Test would only fail without it. */
  // An Airtable base and table as the draft takes them (#5365): a link in either names both.
  const resolved = form.adapter === 'airtable' ? airtableSettings(form.baseId, form.table) : null;
  const missingSetting = spec.required.find((k) =>
    resolved && !('problem' in resolved)
      ? (k === 'baseId' || k === 'table') && resolved[k] === undefined
      : Object.hasOwn(form, k) && !String(form[k as keyof SourceForm] ?? '').trim()
  );
  /** What is wrong with the address given, said at its field: a Test would be refused before it asked anything. */
  const unusableAddress = addressProblem(form);
  /** Takes the person to the control a prerequisite names. */
  const goTo = (id: string) => {
    const el = document.getElementById(id);
    // A box folded away (the details a kind reads by default) is opened first, so the way to it ends at it.
    const fold = el?.closest('details');
    if (fold && !fold.open) fold.open = true;
    el?.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
    el?.focus({ preventScroll: true });
  };
  const missingToken = spec.credentials.token === 'required' && !form.token.trim();
  const ask = (target: string, words: ReactNode) => (
    <>
      <button type="button" className="link-btn" onClick={() => goTo(target)}>
        {words}
      </button>{' '}
      to test the settings.
    </>
  );
  const prerequisite: ReactNode = !form.name.trim() ? (
    ask(`${uid}-name`, 'Give the source a name')
  ) : missingSetting ? (
    <>
      <button type="button" className="link-btn" onClick={() => goTo(`${uid}-${missingSetting}`)}>
        Give {REQUIRED_WORDS[missingSetting]?.(form.adapter) ?? missingSetting}
      </button>{' '}
      to test the settings.
    </>
  ) : unusableAddress ? (
    <>
      <button
        type="button"
        className="link-btn"
        onClick={() => {
          // Marked and described before it is focused, so what is wrong is said as the field is reached.
          flushSync(() => setAddressLeft(true));
          goTo(`${uid}-url`);
        }}
      >
        Correct {REQUIRED_WORDS.url(form.adapter)}
      </button>{' '}
      to test the settings.
    </>
  ) : missingToken ? (
    ask(`${uid}-token`, form.adapter === 'ghost' ? 'Give the Content API key a name' : 'Give the access token a name')
  ) : missingSecrets.length ? (
    <>
      {/* A secret sharing a variable it cannot sign in with: its value is the variable's, or it keeps a copy of its own. */}
      <button
        type="button"
        className="link-btn"
        onClick={() => {
          const id = `${uid}-secret-${missingSecrets[0]}`;
          // A value already typed is a click from being kept: the button that keeps it is the next step.
          const typed = (document.getElementById(id) as HTMLInputElement | null)?.value;
          goTo(typed ? `${id}:keep` : `${id}${links.links[missingSecrets[0]] && links.variables === null ? ':copy' : ''}`);
        }}
      >
        {links.links[missingSecrets[0]]
          ? `Give the secret ${missingSecrets[0]} a value it can sign in with`
          : `Keep the secret ${missingSecrets[0]} on this computer`}
      </button>{' '}
      to test the settings.
    </>
  ) : unkept.length ? (
    <>
      <button type="button" className="link-btn" onClick={() => goTo(`${uid}-secret-${unkept[0]}:keep`)}>
        Keep the new value of {unkept[0]}
      </button>
      , or clear it, to test the settings.
    </>
  ) : null;
  const defaults = effectiveMapping(form.adapter, undefined);
  /** A sheet's table, while its link is the one a Test read it at (#4556): where each detail is read is chosen from its columns. */
  const sheetUrl = form.adapter === 'csv' && typeof draft === 'object' && draft ? draft.config?.url : undefined;
  const sheetTable = sheet && typeof sheetUrl === 'string' && sheet.url === sheetUrl ? sheet.table : null;
  /** A website's feeds, while its address is the one a Test read them at (#4557): choosing one replaces it. */
  const feedUrl = form.adapter === 'feed' && typeof draft === 'object' && draft ? draft.config?.url : undefined;
  const feedShown = feedChoice && typeof feedUrl === 'string' && feedChoice.url === feedUrl ? feedChoice.choice : null;
  /** The columns a sheet's ID, title and address may plainly be read from, offered while none is chosen for them. */
  const suggested = sheetTable ? sheetColumnSuggestions(sheetTable, form.mapping) : {};
  /**
   * Where a detail is read from. A sheet's ID, title and address are chosen from its columns once a Test has read them;
   * every other detail is typed, with its columns offered as it is.
   */
  const pathControl = (id: string, mapKey: string, placeholder: string, fallback?: string) =>
    sheetTable && (mapKey === 'externalId' || mapKey === 'title' || mapKey === 'slug') ? (
      <ColumnSelect
        id={id}
        table={sheetTable}
        value={form.mapping[mapKey] ?? ''}
        fallback={fallback}
        onChange={(v) => set({ mapping: { ...form.mapping, [mapKey]: v } })}
      />
    ) : (
      <input
        id={id}
        className="input"
        placeholder={placeholder}
        list={sheetTable ? `${uid}-sheet-columns` : undefined}
        value={form.mapping[mapKey] ?? ''}
        onChange={(e) => set({ mapping: { ...form.mapping, [mapKey]: e.target.value } })}
      />
    );
  const fields = Object.entries(collection.settings.fields ?? {});
  const groupings: Groupings = Object.entries(collection.settings.taxonomies ?? {});
  const text = (k: keyof SourceForm, label: string, placeholder?: string, hint?: ReactNode) => (
    <Field
      label={label}
      controlId={`${uid}-${k}`}
      hint={hint}
      error={k === 'url' && addressLeft && unusableAddress ? unusableAddress : undefined}
    >
      <input
        id={`${uid}-${k}`}
        className="input"
        placeholder={placeholder}
        value={form[k] as string}
        onChange={(e) => set(textChange(form, k, e.target.value))}
        onBlur={k === 'url' ? () => setAddressLeft(true) : undefined}
      />
    </Field>
  );
  const area = (k: keyof SourceForm, label: string, placeholder?: string, rows = 4, hint?: ReactNode) => (
    <Field label={label} controlId={`${uid}-${k}`} hint={hint}>
      <textarea
        id={`${uid}-${k}`}
        className="textarea sd-code"
        dir="ltr"
        spellCheck={false}
        rows={rows}
        placeholder={placeholder}
        value={form[k] as string}
        onChange={(e) => set({ [k]: e.target.value } as Partial<SourceForm>)}
      />
    </Field>
  );
  /**
   * A field of code (a GraphQL query, its variables) in an editor of its own: named by its label, described by its hint
   * and, while what is typed has one, by its problem, which is marked in the editor and links to its line.
   */
  const code = (
    k: 'graphql' | 'variables',
    label: string,
    language: 'graphql' | 'json',
    handle: MutableRefObject<ScriptHandle | null>,
    placeholder: string,
    hint?: ReactNode,
    problem?: ScriptProblem | null
  ) => {
    const describedBy = [problem ? `${uid}-${k}-error` : '', hint ? `${uid}-${k}-hint` : ''].filter(Boolean).join(' ');
    return (
      <div className="field sd-script-field">
        <div className="field-label" id={`${uid}-${k}-label`} onClick={() => handle.current?.focus()}>
          {label}
        </div>
        {k === 'graphql' && keptQuery.offer && (
          <RecoveredCodeOffer offer={keptQuery.offer} onUse={keptQuery.use} onDiscard={keptQuery.discard} busy={busy !== null} />
        )}
        <CodeEditor
          language={language}
          testId={`source-${k}`}
          id={`${uid}-${k}`}
          value={form[k]}
          onChange={(v) => set({ [k]: v } as Partial<SourceForm>)}
          locked={busy !== null}
          labelledBy={`${uid}-${k}-label`}
          describedBy={describedBy}
          problems={problem ? [problem] : NO_PROBLEMS}
          handle={handle}
          placeholder={placeholder}
        />
        {problem && (
          <div className="field-error sd-script-error" id={`${uid}-${k}-error`}>
            <span className="sd-script-problem">
              {problem.line ? (
                <>
                  <button type="button" className="sd-line-jump code-problem-line" onClick={() => handle.current?.goTo(problem.line!)}>
                    Line {problem.line}
                  </button>
                  <span className="sr-only">{': '}</span>
                </>
              ) : null}
              {problem.text}
            </span>
          </div>
        )}
        {hint && (
          <div className="field-hint" id={`${uid}-${k}-hint`}>
            {hint}
          </div>
        )}
      </div>
    );
  };
  /** The paths each detail is read from as the form stands: the box's own, else the kind of source's default. */
  const pathsNow = (): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const d of MAPPED_DETAILS) {
      if (d.key === 'body' && collection.settings.hasBody === false) continue;
      const p = (form.mapping[d.key] ?? '').trim() || defaults[d.key];
      if (typeof p === 'string' && p) out[d.key] = p;
    }
    for (const [name, f] of fields) {
      const given = defaults.values?.[name];
      const p = (form.mapping[`values.${name}`] ?? '').trim() || (typeof given === 'string' ? given : '');
      if (p) out[`values.${name}`] = p;
      if (f.type === 'list')
        for (const cell of Object.keys(f.fields ?? {})) {
          const c = (form.mapping[`cells.${name}.${cell}`] ?? '').trim();
          if (c) out[`cells.${name}.${cell}`] = c;
        }
    }
    for (const [tax] of groupings) {
      const p = (form.mapping[`terms.${tax}`] ?? '').trim();
      if (p) out[`terms.${tax}`] = p;
    }
    return out;
  };

  /**
   * Keeps the table a sheet's Test (or Save's) read, by the address it read it at; one that read none leaves the table
   * kept from an earlier one, marked as such.
   */
  const keepSheet = (table: SourceTable | undefined) => {
    const url = typeof draft === 'object' && draft ? draft.config?.url : undefined;
    if (table && typeof url === 'string') setSheet({ url, table, stale: false });
    else setSheet((was) => (was ? { ...was, stale: true } : was));
  };
  /** Keeps the feeds a website's page named, by the address its Test (or Save's) read; one that named none clears them. */
  const keepFeeds = (choice: FeedChoice | undefined) => {
    const url = typeof draft === 'object' && draft ? draft.config?.url : undefined;
    setFeedChoice(choice && typeof url === 'string' ? { url, choice } : null);
  };
  const test = async () => {
    if (typeof draft !== 'object' || !draft || busy) return;
    // Where it was started from (the footer's Test, or the Sample's Test them again), for focus after a failure.
    const origin = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
    setBusy('test');
    const tested = key;
    const result = await api.project.testSource(draft, opening).catch((e: Error) => ({ ok: false as const, message: e.message }));
    setBusy(null);
    const next: SampleShown = {
      key: tested ?? '',
      shape: form.shape,
      where: whereOf(form, secretsRead),
      asked: askedOf(form, secretsRead),
      ...(form.shape === 'mapping'
        ? { paths: pathsNow(), typed: MAPPED_DETAILS.filter((d) => (form.mapping[d.key] ?? '').trim()).map((d) => d.key as string) }
        : {}),
      result
    };
    setSample(next);
    if (result.ok) {
      // What the last pass read stays beside this one, while both read the same records by a mapping: the next sample
      // says what the change between them did, record by record.
      setPrior(passed?.result.ok && passed.shape === 'mapping' && next.shape === 'mapping' && passed.where === next.where ? passed : null);
      setPassed(next);
    }
    keepSheet('table' in result ? result.table : undefined);
    keepFeeds('feeds' in result ? result.feeds : undefined);
    // A Test that failed once the source answered still has its records to show: what the mapping or the script must
    // read. One that failed before then keeps the records an earlier Test read.
    // The record a mapping refused is shown on its own when the first few are not (one of them holds a secret, #6232).
    const stoppedOn = 'stoppedOn' in result ? result.stoppedOn : undefined;
    const raw = 'raw' in result ? result.raw : stoppedOn ? [] : undefined;
    if (raw)
      setLastRaw({
        raw,
        ...(stoppedOn ? { stoppedOn } : {}),
        run: ++rawRuns.current,
        where: whereOf(form, secretsRead),
        of: result,
        passed: result.ok,
        shape: form.shape,
        converter: form.converter
      });
    // Kept through repair attempts (a slip while fixing it included), replaced by the next pass.
    const stopped = !result.ok && form.shape === 'converter' && !!scriptProblems(result.message)?.some((p) => p.ran);
    setCheckAgainst((was) => (result.ok ? false : stopped || was));
    // The Test button was disabled while it ran, which dropped keyboard focus: it goes to the sample a pass shows, or
    // back to Test after a failure, so Tab carries on from where the person was.
    const lost =
      !document.activeElement ||
      document.activeElement === document.body ||
      document.activeElement === testButton.current ||
      document.activeElement === origin;
    // A pass whose change cost entries a value they had lands on what it did to them, however the edit was made; else a
    // pass after a path was followed from a record's row goes back to that row, with what it reads now.
    const returning = result.ok && form.shape === 'mapping' ? anchorRef.current : null;
    if (result.ok && form.shape === 'mapping') anchorRef.current = null;
    if (result.ok && form.shape === 'mapping')
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (sampleRef.current?.querySelector('.sd-changes [data-lost]')) {
            setBack(null);
            return showChanges();
          }
          if (returning) {
            setBack(null);
            return returning.changes ? showChanges() : returnTo({ ...returning, picture: false });
          }
          if (lost) sampleHead.current?.focus({ preventScroll: true });
        })
      );
    else if (lost)
      requestAnimationFrame(() =>
        result.ok
          ? sampleHead.current?.focus({ preventScroll: true })
          : (origin?.isConnected && !origin.disabled ? origin : testButton.current)?.focus()
      );
  };
  const save = async () => {
    if (typeof draft !== 'object' || !draft || !tested || busy) return;
    setBusy('save');
    const r = await api.project.saveSource(draft, opening, base).catch((e: Error) => ({ ok: false as const, message: e.message }));
    setBusy(null);
    if (!r.ok) {
      // The Test a save runs first may have failed on what the source sends now: those records are shown, as a Test's are.
      const stoppedOn = 'stoppedOn' in r ? r.stoppedOn : undefined;
      const raw = 'raw' in r ? r.raw : stoppedOn ? [] : undefined;
      const result: SourceSampleResult = {
        ok: false,
        message: r.message,
        ...(raw ? { raw } : {}),
        ...(stoppedOn ? { stoppedOn } : {}),
        ...('reply' in r && r.reply ? { reply: r.reply } : {}),
        ...('table' in r && r.table ? { table: r.table } : {}),
        ...('feeds' in r && r.feeds ? { feeds: r.feeds } : {})
      };
      if (raw)
        setLastRaw({
          raw,
          ...(stoppedOn ? { stoppedOn } : {}),
          run: ++rawRuns.current,
          where: whereOf(form, secretsRead),
          of: result,
          passed: false,
          shape: form.shape,
          converter: form.converter
        });
      keepSheet('table' in r ? r.table : undefined);
      keepFeeds('feeds' in r ? r.feeds : undefined);
      // A script that stopped on them keeps them shown through its repair, as a Test's own failure does.
      if (form.shape === 'converter' && scriptProblems(r.message)?.some((p) => p.ran)) setCheckAgainst(true);
      // Save was disabled while it ran and stays so: focus goes to Test, which is what comes next.
      requestAnimationFrame(() => {
        if (!document.activeElement || document.activeElement === document.body) testButton.current?.focus();
      });
      return setSample({ key: key ?? '', shape: form.shape, where: whereOf(form, secretsRead), asked: askedOf(form, secretsRead), result });
    }
    keptForms.delete(keptKey(opening, collectionId));
    onClose();
    // Synced from the toast in one step (#3064), once the editor shows the settings saved: the action syncs only those.
    const { name, sourceId } = draft;
    const shown = await shownAt(r.revision, opening);
    const snapNow = getState().snapshot;
    // Said only in the project it was saved in; the action only while the editor shows exactly that save, so it never
    // takes settings changed since for the ones saved.
    if (snapNow?.workspaceKey !== opening) return;
    const sources = shown && snapNow.revision === r.revision ? snapNow.state.sources : undefined;
    const saved = sources && Object.hasOwn(sources, sourceId) ? sources[sourceId] : undefined;
    toast(`Saved “${name}”. Sync now to bring its entries in.`, 'info', saved ? syncSavedAction(saved, opening) : undefined);
    // Saved, but not allowed to edit its drafts (#4651): said, so a refusal later is no surprise.
    if (r.warning) toast(`“${name}” is saved, but ${r.warning}`, 'error');
  };
  /** Closing keeps what was typed and not saved, to open on again; settings as they were opened leave nothing to keep. */
  const close = () => {
    // A Test only reads, so the dialog can be left while one runs (what it reads is dropped); a save holds it.
    if (busy === 'save') return;
    // Only this opening's are kept: another's can never be opened on again.
    for (const k of keptForms.keys()) if ((JSON.parse(k) as string[])[0] !== opening) keptForms.delete(k);
    // An assistant's draft closed untouched is kept too: it is settings not yet saved, as much as the author's own.
    if (JSON.stringify(form) === JSON.stringify(savedForm)) keptForms.delete(keptKey(opening, collectionId));
    else keptForms.set(keptKey(opening, collectionId), { form, from });
    onClose();
  };
  const startOver = () => {
    if (savedForm) setForm(savedForm);
    setKept(null);
    keptForms.delete(keptKey(opening, collectionId));
  };

  /**
   * The collection's fields no entry the Test made has a value for, each with why: not read from the records at all
   * (and the key in them that looks like it, to read it from), or read from a path no record had.
   */
  const routed = collection.settings.pages?.detail !== false;
  /** The records shown are those the failed Test itself read, rather than an earlier one's. */
  const freshRecords = !!sample && !!lastRaw && lastRaw.of === sample.result;
  const showRecords =
    !!sample &&
    !sample.result.ok &&
    (!!lastRaw?.raw.length || (freshRecords && !!lastRaw?.stoppedOn)) &&
    (freshRecords || (checkAgainst && form.shape === 'converter'));
  /** The latest Test failed on the script itself (a slip, or a stop): what it is checked against is the records. */
  const scriptFailed = !!sample && !sample.result.ok && sample.shape === 'converter' && !!scriptProblems(sample.result.message);
  /**
   * The sample shown: this Test's when it passed, else the last passing one's while this one failed with nothing of its
   * own to show (no records, no reply) and not on the script, so a passing comparison is not lost to an outage.
   */
  const view = sample?.result.ok
    ? sample
    : sample &&
        !sample.result.ok &&
        !sample.result.raw?.length &&
        !sample.result.stoppedOn &&
        !sample.result.reply &&
        !scriptFailed &&
        passed?.result.ok
      ? passed
      : null;
  /** The sample shown is of the settings as they are now. */
  const viewCurrent = view === sample && current;
  /** How many entries the sample shown made. */
  const sampled = view?.result.ok ? view.result.records.length : 0;
  /** The details read by a path that came back empty from every record the sample shows. */
  const emptyDetails =
    view?.result.ok && view.result.records.length && view.shape === 'mapping'
      ? detailsOf(routed).filter(
          (d) =>
            !SWITCHES.has(d.key) &&
            !!view.paths?.[d.from] &&
            view.result.ok &&
            view.result.records.every((r) => isEmpty(d.get((r && typeof r === 'object' ? r : {}) as Record<string, unknown>)))
        )
      : [];
  const gaps: Gap[] =
    view?.result.ok && view.result.records.length
      ? fields
          .filter(
            ([name, f]) =>
              !Object.hasOwn(UNSYNCED_FIELDS, f.type) &&
              view.result.ok &&
              view.result.records.every((r) => isEmpty((r as { values?: Record<string, unknown> })?.values?.[name]))
          )
          .map(([name, f]) => {
            const path = view.paths?.[`values.${name}`] ?? '';
            const raw = view.result.ok ? view.result.raw : [];
            // A key the records fill, named like the field: offered instead, whether a path was tried or not.
            const filled = [
              ...new Set(
                raw.flatMap((r) =>
                  r && typeof r === 'object' ? Object.keys(r).filter((k) => !isEmpty((r as Record<string, unknown>)[k])) : []
                )
              )
            ];
            const like = [name, f.label].map((w) => w.toLowerCase().replace(/[^a-z0-9]/g, ''));
            // Offered only while the form reads this field, and the records, as the Test did: a suggestion from older
            // records, or one that would undo a later edit of the field, is not a click away.
            const now = (form.mapping[`values.${name}`] ?? '').trim() || defaults.values?.[name] || '';
            const same = view.shape === 'mapping' && form.shape === 'mapping' && view.where === whereOf(form, secretsRead) && now === path;
            // A list's rows need a cell read too, so a list is never a one-click repair: its inputs are.
            const suggestion =
              same && f.type !== 'list'
                ? filled.find((k) => k !== path && like.includes(k.toLowerCase().replace(/[^a-z0-9]/g, '')))
                : undefined;
            // Where it is read now, once that has changed since the Test: the change waits on the next Test.
            const changed =
              view.shape === 'mapping' && form.shape === 'mapping' && now !== path ? (typeof now === 'string' ? now : '') : undefined;
            // A path the records fill that still gave the field nothing: the value is there, not one the field can hold.
            const held = !!path && raw.some((r) => !isEmpty(readPath(r, path)));
            return { name, label: f.label, path, suggestion, changed, held, target: `${uid}-map-values-${name}` };
          })
          .concat(
            // A detail the author said where to read at the Test, that came back empty from every record: listed with the
            // fields. One left to its default is said quietly in the tables instead (see `quiet`).
            view.shape === 'mapping'
              ? emptyDetails
                  .filter((d) => view.typed?.includes(d.from))
                  .map((d) => {
                    const path = view.paths?.[d.from] ?? '';
                    const given = defaults[d.from as keyof typeof defaults];
                    const now = (form.mapping[d.from] ?? '').trim() || (typeof given === 'string' ? given : '');
                    return {
                      name: `detail:${d.key}`,
                      label: d.label,
                      path,
                      suggestion: undefined,
                      changed: form.shape === 'mapping' && now !== path ? now : undefined,
                      held: view.result.ok && view.result.raw.some((r) => !isEmpty(readPath(r, path))),
                      target: `${uid}-map-${d.from}`
                    };
                  })
              : []
          )
          .concat(
            // A list's cell no row of any record has, in a list the records do fill: listed with the fields, by the cell.
            view.shape === 'mapping'
              ? fields.flatMap(([name, f]) => {
                  if (f.type !== 'list' || !view.result.ok) return [];
                  const own = (x: unknown) => (x && typeof x === 'object' ? (x as Record<string, unknown>) : {});
                  const rows = view.result.records.flatMap((r) => {
                    const v = own(own(r).values)[name];
                    return Array.isArray(v) ? v : [];
                  });
                  if (!rows.length) return [];
                  const listPath = view.paths?.[`values.${name}`] ?? '';
                  return Object.entries(f.fields ?? {})
                    .filter(([cell]) => rows.every((row) => isEmpty(own(row)[cell])))
                    .map(([cell, c]) => {
                      const key = `cells.${name}.${cell}`;
                      const path = view.paths?.[key] ?? '';
                      const now = (form.mapping[key] ?? '').trim();
                      const at = (item: unknown) => (path === '.' ? item : readPath(item, path));
                      return {
                        name: `cell:${name}.${cell}`,
                        label: `${f.label} › ${c?.label || cell}`,
                        path,
                        suggestion: undefined,
                        changed: form.shape === 'mapping' && now !== path ? now : undefined,
                        held:
                          !!path &&
                          view.result.ok &&
                          view.result.raw.some((r) => {
                            const items = readPath(r, listPath);
                            return Array.isArray(items) && items.some((item) => !isEmpty(at(item)));
                          }),
                        target: `${uid}-map-${key}`,
                        cell: true
                      };
                    });
                })
              : []
          )
      : [];
  /**
   * What every entry leaves empty, said once in the tables ("Empty in all 3") rather than as each entry's own gap: the
   * listed gaps, and the details left to defaults the records don't have.
   */
  const named = new Set([
    ...gaps.map((g) => g.name),
    ...emptyDetails.filter((d) => !view?.typed?.includes(d.from)).map((d) => `detail:${d.key}`)
  ]);
  const given = givenDetails(view?.result.ok ? view.result.records : [], routed);
  /**
   * What a change of paths between the last two passing Tests did to the entries, for each detail now read from
   * elsewhere: each record's value then and now, matched by ID. Shown while the sample is the latest, of the settings as
   * they are, so the change is checked across every record and not only the one it was made for.
   */
  const changed = (() => {
    // Kept while the settings change again: it is what the last test showed, and the way back from a path followed out
    // of it still has somewhere to go.
    if (!view || view !== passed || !view.result.ok || view.shape !== 'mapping' || !prior?.result.ok) return [];
    const now = view.paths ?? {};
    const then = prior.paths ?? {};
    const records = view.result.records;
    const earlier = prior.result.records;
    // Matched by ID; by place only when no record has one, so an entry is never shown another's value as its own.
    const byId = [...records, ...earlier].some((r) => own(r).externalId !== undefined);
    const termsOf = (tax: string, g: (typeof groupings)[number][1]) => (x: Record<string, unknown>) => {
      const ids = own(x.terms)[tax];
      return Array.isArray(ids)
        ? ids.map((id) => (typeof id === 'string' && Object.hasOwn(g.terms, id) ? g.terms[id].label : String(id)))
        : undefined;
    };
    return [
      // A switch not read is off, as the table says it: the same answer on both sides isn't a change.
      ...detailsOf(routed).map((d) => ({
        key: d.from,
        label: d.label,
        get: SWITCHES.has(d.key) ? (x: Record<string, unknown>) => d.get(x) ?? false : d.get
      })),
      ...fields.map(([name, f]) => ({
        key: `values.${name}`,
        label: f.label,
        list: f.type === 'list',
        get: (x: Record<string, unknown>) => own(x.values)[name]
      })),
      ...groupings.map(([tax, g]) => ({ key: `terms.${tax}`, label: g.label, get: termsOf(tax, g) })),
      // A list's cells, each across the entry's rows: a cell read from elsewhere can replace values in every entry too.
      ...fields.flatMap(([name, f]) =>
        f.type === 'list'
          ? Object.entries(f.fields ?? {}).map(([cell, c]) => ({
              key: `cells.${name}.${cell}`,
              label: `${f.label} › ${c?.label || cell}`,
              get: (x: Record<string, unknown>) => {
                const rows = own(x.values)[name];
                const cells = Array.isArray(rows) ? rows.map((r) => own(r)[cell]) : [];
                return cells.some((v) => !isEmpty(v)) ? cells.map((v) => (isEmpty(v) ? 'Empty' : shown(v))) : undefined;
              }
            }))
          : []
      )
    ]
      .filter((d) => (then[d.key] ?? '') !== (now[d.key] ?? ''))
      .map((d) => ({
        key: d.key,
        label: d.label,
        list: 'list' in d && d.list === true,
        was: then[d.key] ?? '',
        now: now[d.key] ?? '',
        rows: records.map((r, i) => {
          const id = own(r).externalId;
          const match = byId ? earlier.find((x) => id !== undefined && own(x).externalId === id) : earlier[i];
          const before = match === undefined ? undefined : d.get(own(match));
          const after = d.get(own(r));
          const same = JSON.stringify(before ?? null) === JSON.stringify(after ?? null);
          // A list cell's change is said by the row it is in: the first that differs, for the way to it.
          const items =
            d.key.startsWith('cells.') && match !== undefined
              ? Array.from(
                  { length: Math.max(Array.isArray(before) ? before.length : 0, Array.isArray(after) ? after.length : 0) },
                  (_, k) => k
                ).filter((k) => (Array.isArray(before) ? before[k] : undefined) !== (Array.isArray(after) ? after[k] : undefined))
              : [];
          return {
            item: items[0],
            items,
            index: i,
            id: typeof id === 'string' || typeof id === 'number' ? String(id) : undefined,
            title: entryTitle(r) ?? `Record ${i + 1}`,
            known: match !== undefined,
            before,
            after,
            // What the entry had and no longer has: the change cost it a value.
            same,
            lost: match !== undefined && !isEmpty(before) && !same,
            cleared: match !== undefined && !isEmpty(before) && isEmpty(after),
            filled: match !== undefined && isEmpty(before) && !isEmpty(after)
          };
        })
      }));
  })();
  /** How many sampled entries the last change cost a value they had, and how: said beside the pass, before Save. */
  const losing = new Set(changed.flatMap((c) => c.rows.filter((r) => r.lost).map((r) => r.index))).size;
  const clearing = changed.some((c) => c.rows.some((r) => r.cleared));
  const replacing = changed.some((c) => c.rows.some((r) => r.lost && !r.cleared));
  const losingSaid = `${losing} sampled ${losing === 1 ? 'entry has a value' : 'entries have values'} ${
    clearing && replacing ? 'replaced or cleared' : clearing ? 'cleared' : 'replaced'
  }`;
  /** What each changed detail of record `i` held before the change, by mapping key, for its table to say. */
  const beforeOf = (i: number) => {
    // Only what changed for this entry, and whether it was in the last sample at all.
    const was = changed.flatMap((c) => {
      const r = c.rows[i];
      if (!r || (r.known && r.same)) return [];
      // A list cell's is said in each row it changed in.
      if (r.known && c.key.startsWith('cells.'))
        return r.items.map((k) => [`${c.key}#${k}`, { known: true, value: Array.isArray(r.before) ? r.before[k] : undefined }] as const);
      return [[c.key, { known: r.known, value: r.before }] as const];
    });
    return was.length ? Object.fromEntries(was) : undefined;
  };
  /** The entry details the mapping has a box for, in the form's order. */
  const entryBoxes = MAPPED_DETAILS.filter((d) => !d.seo && (d.key !== 'body' || collection.settings.hasBody !== false));
  /**
   * The boxes a kind of source fills by its own defaults, folded away until the author opens them (#4203): only for a
   * kind whose defaults reach past the ID, title and address, as a REST or GraphQL source's don't.
   */
  const foldsDefaults = Object.keys(defaults).some((k) => k !== 'values' && !['externalId', 'title', 'slug'].includes(k));
  const defaulted = foldsDefaults ? entryBoxes.filter((d) => !!defaults[d.key]) : [];
  const formatDefaulted = foldsDefaults && !!defaults.bodyFormat && collection.settings.hasBody !== false;
  /**
   * Shown open while one of the folded boxes holds the author's own value, or the Test of the settings as they are found
   * nothing where one of them reads, or failed on the records it read (a detail it needs may be read where they have
   * none). How the author last left them holds for that kind until its values change, or a new such Test; an open one
   * holds when the values are cleared too, so clearing a box never folds it away mid-edit.
   */
  const ownValues = [
    ...defaulted.filter((d) => (form.mapping[d.key] ?? '').trim()).map((d) => `${d.key}=${form.mapping[d.key]}`),
    ...(formatDefaulted && form.bodyFormat ? [`bodyFormat=${form.bodyFormat}`] : [])
  ];
  const ownDefaulted = ownValues.join('\n');
  const testedDefaulted =
    defaulted.length > 0 &&
    !!sample &&
    current &&
    sample.shape === 'mapping' &&
    form.shape === 'mapping' &&
    (sample.result.ok ? viewCurrent && emptyDetails.some((e) => defaulted.some((d) => d.key === e.from)) : !!sample.result.raw?.length);
  if ((sample ?? null) !== defaultsSample) {
    setDefaultsSample(sample ?? null);
    if (testedDefaulted) setDefaultsFold({ adapter: form.adapter, own: ownDefaulted, open: true });
  }
  const left =
    defaultsFold?.adapter === form.adapter && (defaultsFold.own === ownDefaulted || (defaultsFold.open && !ownValues.length))
      ? defaultsFold
      : undefined;
  const defaultsOpen = left ? left.open : ownValues.length > 0 || testedDefaulted;
  // Shown open by itself, it is kept open as though the author opened it: clearing the box that opened it never folds it
  // away mid-edit.
  if (defaultsOpen && !left) setDefaultsFold({ adapter: form.adapter, own: ownDefaulted, open: true });
  const detailBox = (d: (typeof MAPPED_DETAILS)[number]) => (
    <Field key={d.key} label={d.label} controlId={`${uid}-map-${d.key}`} action={backAction(d.key)}>
      {pathControl(`${uid}-map-${d.key}`, d.key, defaults[d.key] ?? 'Not read', defaults[d.key])}
    </Field>
  );
  const formatBox = (
    <Field label="Text is written in" controlId={`${uid}-format`}>
      <select
        id={`${uid}-format`}
        className="select"
        value={bodyFormatShown(form.bodyFormat, defaults.bodyFormat)}
        onChange={(e) => set({ bodyFormat: e.target.value as SourceForm['bodyFormat'] })}
      >
        {bodyFormatChoices(defaults.bodyFormat).map((c) => (
          <option key={c.value} value={c.value}>
            {c.label}
          </option>
        ))}
      </select>
    </Field>
  );
  /** The sample's repairs act on the form only while it reads records the way the sample did. */
  const repairable = !!view && view.shape === form.shape;
  /** The script's problems, while the failed Test is of the settings as they are now. */
  const problems = sample && current && !sample.result.ok && sample.shape === 'converter' ? scriptProblems(sample.result.message) : null;
  const problemLine = problems?.find((p) => p.line)?.line;
  /**
   * Records read may no longer be what the source sends: its settings changed, the records are read another way (a
   * mapping asks what the kind of source asks for, a script may ask its own way), or a script that asks its own way
   * (fetchAll) changed. A mapping's paths and a convert ask nothing.
   */
  const recordsMoved =
    !!lastRaw &&
    (lastRaw.where !== whereOf(form, secretsRead) ||
      lastRaw.shape !== form.shape ||
      (form.shape === 'converter' &&
        lastRaw.converter !== form.converter &&
        (namesFetchAll(lastRaw.converter) || namesFetchAll(form.converter))));
  /**
   * The records shown, each by its place among those the source sent: the first few, and the one the mapping refused
   * after them when it is past them (#6232), so a record a failure names is seen as well as named.
   */
  const stoppedOn = freshRecords ? lastRaw?.stoppedOn : undefined;
  const shownRecords = lastRaw
    ? [
        ...lastRaw.raw.map((raw, index) => ({ index, raw })),
        ...(stoppedOn && stoppedOn.index >= lastRaw.raw.length ? [{ index: stoppedOn.index, raw: stoppedOn.record }] : [])
      ]
    : [];
  const recordsLink = freshRecords
    ? 'See the records the source sent'
    : lastRaw?.passed
      ? 'See records from the last passing test'
      : 'See records from an earlier test';
  const seeRecords = () => {
    recordsHead.current?.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
    recordsHead.current?.focus({ preventScroll: true });
  };
  /**
   * The reply of the last Test, when it had no list of records where the settings say (#3048): where they are is read
   * from it, kept on show while the path is put right, until the next Test.
   */
  const reply = sample && !sample.result.ok ? sample.result.reply : undefined;
  /**
   * Its lists can be read from while the source is asked as it was: a reply from another address, or another kind of
   * source, only shows where its own were. The reply itself as the list means only that to a REST source.
   */
  const pathsApply = !!sample && sample.asked === askedOf(form, secretsRead) && (form.adapter === 'rest' || form.adapter === 'graphql');
  const replyPaths = reply?.paths.filter((p) => p !== '' || form.adapter === 'rest') ?? [];
  const seeReply = () => {
    replyHead.current?.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
    replyHead.current?.focus({ preventScroll: true });
  };
  /** Gives the settings the path of a list the reply holds, and takes the person to it. */
  const usePath = (path: string) => {
    set({ itemsPath: path });
    goTo(`${uid}-itemsPath`);
  };
  /**
   * The way to the input a mapping key is typed in, when the form has one. From a record's row (`from`), the way back
   * to that row is kept, for the input, the footer and the next Test to offer.
   */
  const jumpTo = (mapKey: string, from?: Omit<BackTo, 'mapKey'>) => {
    if (mapKey === 'body' && collection.settings.hasBody === false) return undefined;
    const id = mapKey.startsWith('values.')
      ? `${uid}-map-values-${mapKey.slice(7)}`
      : mapKey.startsWith('terms.')
        ? `${uid}-map-terms-${mapKey.slice(6)}`
        : `${uid}-map-${mapKey}`;
    return () => {
      if (from) {
        anchorRef.current = { ...from, mapKey };
        // Kept before focus moves, so the input's way back is there as it is reached.
        flushSync(() => setBack({ ...from, mapKey }));
      }
      goTo(id);
    };
  };
  /**
   * Back to the row a path was followed from: its record found by ID (by its place only when records have none), its
   * fold and details opened, the row centred and marked as where the person came back to until focus leaves it, and
   * focus on its path, shown, so Tab and Enter go on from there.
   */
  const returnTo = (to: BackTo) => {
    if (to.changes) return showChanges();
    const root = sampleRef.current;
    const record = to.id
      ? root?.querySelector<HTMLElement>(`[data-record-id="${CSS.escape(to.id)}"]`)
      : root?.querySelector<HTMLElement>(`[data-record="${to.index}"]`);
    if (!record) return showSample();
    let up: Element | null = record;
    while ((up = up?.parentElement?.closest('details') ?? null)) (up as HTMLDetailsElement).open = true;
    const figure = to.picture ? record.querySelector<HTMLElement>('figure[data-map-key]') : null;
    const fromFigure = figure?.querySelector<HTMLElement>('.sd-entry-jump');
    let target: HTMLElement | null = fromFigure ? figure : null;
    if (!target) {
      const details = record.querySelector<HTMLDetailsElement>('details.sd-fields');
      if (details) details.open = true;
      const key = `tr[data-map-key="${CSS.escape(to.mapKey)}"]`;
      target =
        record.querySelector<HTMLElement>(to.item !== undefined ? `${key}[data-item="${to.item}"]` : key) ??
        record.querySelector<HTMLElement>(key);
      // A list's cell sits in its list's own fold.
      for (let d = target?.closest('details'); d && d !== record.closest('details'); d = d.parentElement?.closest('details')) d.open = true;
    }
    root?.querySelectorAll('.sd-here').forEach((el) => el.classList.remove('sd-here'));
    const focus =
      fromFigure ??
      target?.querySelector<HTMLElement>('.sd-entry-jump') ??
      record.closest('details')?.querySelector<HTMLElement>(':scope > summary');
    (target ?? record).scrollIntoView({ block: 'center', behavior: scrollBehavior() });
    if (target && focus) {
      target.classList.add('sd-here');
      focus.addEventListener('blur', () => target?.classList.remove('sd-here'), { once: true });
    }
    focus?.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
  };
  const backText = (b: BackTo) => (b.changes ? 'Back to the changes' : `Back to record ${b.index + 1}`);
  const backName = (b: BackTo) => (b.changes ? `Back to the changes to ${b.label}` : `Back to record ${b.index + 1}, ${b.label}`);
  /** Takes the offered way back: it is used, so no longer offered. */
  const goBack = (to: BackTo) => {
    setBack(null);
    returnTo(to);
  };
  /** The way back, said beside the input it led to: named by the record, so it reads the same wherever it is offered. */
  const backAction = (mapKey: string) =>
    back && back.mapKey === mapKey ? (
      <button type="button" className="link-btn sd-back" aria-label={backName(back)} onClick={() => goBack(back)}>
        {backText(back)}
      </button>
    ) : undefined;
  /** What the last change did to the entries, above the records: scrolled to and its heading focused. */
  const showChanges = () => {
    const head = sampleRef.current?.querySelector<HTMLElement>('.sd-changes .sd-list-head');
    if (!head) return showSample();
    head.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
    head.focus({ preventScroll: true });
  };
  const showScript = (line?: number) => {
    if (line) scriptHandle.current?.goTo(line);
    else scriptHandle.current?.focus();
  };

  // Where the Test stands, said in the footer beside its button: seen at any scroll position.
  const failed = !!sample && current && !sample.result.ok;
  const showSample = () => {
    sampleRef.current?.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
    sampleHead.current?.focus({ preventScroll: true });
  };
  /** What a sync would do with what the Test read, in words: the figures the Sample leads with. */
  const outcome = (r: Extract<SourceSampleResult, { ok: true }>) => {
    const done = (
      [
        [r.created, 'to add'],
        [r.updated, 'to change'],
        [r.unchanged, 'unchanged'],
        [r.unpublished, 'to make drafts'],
        [r.removed, 'to delete']
      ] as const
    ).filter(([n]) => n);
    return `${r.total} ${r.total === 1 ? 'record' : 'records'} read${done.length ? `: ${done.map(([n, what]) => `${n} ${what}`).join(', ')}` : ', nothing to change'}.`;
  };
  /** The status is a failure of the settings as they are, said as an alert. */
  const alarm = busy === null && !prerequisite && typeof draft !== 'string' && failed;
  const status: ReactNode =
    busy === 'test' ? (
      <span className="sd-status-busy">
        <Spinner decorative />
        Reading the source…
      </span>
    ) : busy === 'save' ? (
      <span className="sd-status-busy">
        <Spinner decorative />
        Testing again and saving…
      </span>
    ) : prerequisite ? (
      <span className="muted">{prerequisite}</span>
    ) : typeof draft === 'string' ? (
      <span className="field-error">{draft}</span>
    ) : problems ? (
      // The script's own problem is written under the script; the footer says where, in a line, and takes the person
      // there. The whole of it is still announced.
      <span className="field-error">
        {problemLine ? `The script failed on line ${problemLine}.` : 'The script failed.'}
        <span className="sr-only"> {(problems.find((p) => p.line === problemLine) ?? problems[0])?.text}</span>{' '}
        <button type="button" className="link-btn" onClick={() => showScript(problemLine)}>
          {problemLine ? `Go to line ${problemLine}` : 'Show the script'}
        </button>
      </span>
    ) : sample && failed && !sample.result.ok ? (
      // A failure the records it was refused on explain is a click away from them, as a script's is.
      <span className="field-error">
        {sample.result.message}
        {/* Terms a grouping lacks are added in Content: what is typed here waits for the person to come back. */}
        {/cannot be entries \(the .+ grouping is missing /.test(sample.result.message) && (
          <> Close this to add them: these settings stay as they are until you come back.</>
        )}
        {reply ? (
          // The reply is what this failure is about: records an earlier Test read stay a link away beside the script.
          <>
            {' '}
            <button type="button" className="link-btn" onClick={seeReply}>
              See the reply from the source
            </button>
          </>
        ) : showRecords && freshRecords ? (
          <>
            {' '}
            <button type="button" className="link-btn" onClick={seeRecords}>
              {recordsLink}
            </button>
          </>
        ) : view?.result.ok ? (
          // The last passing sample is kept on show below: a click away, at any scroll position.
          <>
            {' '}
            <button type="button" className="link-btn" onClick={showSample}>
              Show the last sample
            </button>
          </>
        ) : null}
      </span>
    ) : sample && current && sample.result.ok ? (
      // A pass is a plain status, said in the neutral badge: what it read and what a sync would do follow it.
      <span className="sd-status-ok">
        <span className="badge">
          <Check aria-hidden="true" />
          Test passed
        </span>
        <span>
          {outcome(sample.result)} {/* A change that cost entries a value they had is said where the pass is, before Save. */}
          {losing > 0 || back ? (
            <span className="sd-status-warn">
              {losing > 0 && (
                <span className="badge amber">
                  <TriangleAlert aria-hidden="true" />
                  {losingSaid}
                </span>
              )}
              {/* A way back to the row a path was followed from comes first; else the changes the warning is about. */}
              {back ? (
                <button type="button" className="link-btn" aria-label={backName(back)} onClick={() => goBack(back)}>
                  {backText(back)}
                </button>
              ) : (
                <button type="button" className="link-btn" onClick={showChanges}>
                  Review the changes
                </button>
              )}
            </span>
          ) : (
            <button type="button" className="link-btn" onClick={showSample}>
              Show the sample
            </button>
          )}
        </span>
      </span>
    ) : sample ? (
      <span className="muted">
        The settings changed since the last test: test them again to save them.
        {view?.result.ok && (
          <>
            {' '}
            {/* Followed from a record's row, the way back goes to that row rather than the top of the sample. */}
            {back ? (
              <button type="button" className="link-btn" aria-label={backName(back)} onClick={() => goBack(back)}>
                {backText(back)}
              </button>
            ) : (
              <button type="button" className="link-btn" onClick={showSample}>
                Show the last sample
              </button>
            )}
          </>
        )}
      </span>
    ) : (
      <span className="muted">Test these settings to save them.</span>
    );

  /** A source asked with a request the person writes: its first section is that request. */
  const requestKind = form.adapter === 'rest' || form.adapter === 'graphql';
  // Beside the address, as a request is written: what POST sends is said at the body it sends.
  const method = (
    <ChoiceField<'GET' | 'POST'>
      label="Asked with"
      value={form.method}
      onChange={(method) => set({ method })}
      options={[
        { value: 'GET', label: 'GET' },
        { value: 'POST', label: 'POST' }
      ]}
    />
  );
  const headers = (
    <Pairs
      label="Headers"
      addLabel="Add a header"
      rows={form.headers}
      onChange={(headers) => set({ headers })}
      namePlaceholder="Authorization"
      valuePlaceholder="Bearer ${secret:api-token}"
      hint={
        <>
          Where a token goes, write <code>{'${secret:api-token}'}</code> and keep its value on this computer below.
        </>
      }
    />
  );

  /** Signing in: right after the request whose headers name the secrets, so a named secret is kept beside it. */
  const signingIn = (Object.hasOwn(spec.credentials, 'token') || secretNames.length > 0) && (
    <Part
      title="Signing in"
      hint="Tokens and passwords are kept on this computer for this project’s folder, never in the project. A copy of the project in another folder keeps its own."
    >
      {Object.hasOwn(spec.credentials, 'token') && (
        <Field
          label={`${form.adapter === 'ghost' ? 'Content API key’s name' : 'Access token’s name'}${spec.credentials.token === 'optional' ? ' (optional)' : ''}`}
          controlId={`${uid}-token`}
          hint={
            spec.credentials.token === 'optional'
              ? 'Leave it empty for a public source. Otherwise give the token any name, such as cms-token; its value is asked for below.'
              : form.adapter === 'storyblok'
                ? 'Any name, such as storyblok-token: its value, a Public or Preview access token from the space’s Settings, is asked for below.'
                : form.adapter === 'airtable'
                  ? 'Any name, such as airtable-token: its value, a personal access token with the data.records:read scope and access to the base, is asked for below.'
                  : form.adapter === 'ghost'
                    ? 'Any name, such as ghost-key: its value, the Content API key of a custom integration in Ghost’s Admin settings, is asked for below.'
                    : 'Any name, such as cms-token: its value is asked for below.'
          }
        >
          <input
            id={`${uid}-token`}
            className="input"
            placeholder={form.adapter === 'ghost' ? 'ghost-key' : 'cms-token'}
            value={form.token}
            onChange={(e) => set({ token: e.target.value })}
          />
        </Field>
      )}
      {form.adapter === 'sanity' && (
        <>
          <SwitchRow
            id={`${uid}-editing`}
            checked={form.editing}
            onChange={(editing) => set({ editing, ...(editing && !form.writeToken.trim() ? { writeToken: 'sanity-editor-token' } : {}) })}
            label="Edit its drafts in SiteOrigin Studio"
            hint="Its documents’ drafts are edited, published and unpublished from the collection here, with a token of their own. What is published reaches the website at the next sync."
          />
          {form.editing && (
            <Field
              label="Editing token’s name"
              controlId={`${uid}-writeToken`}
              hint="A Sanity token that may edit documents (Editor), kept apart from the one it reads with: only editing a draft sends it."
            >
              <input
                id={`${uid}-writeToken`}
                className="input"
                placeholder="sanity-editor-token"
                value={form.writeToken}
                onChange={(e) => set({ writeToken: e.target.value })}
              />
            </Field>
          )}
        </>
      )}
      {secretNames.length > 0 && (
        <div className="sd-secrets" role="group" aria-label="Secrets">
          {secretNames.map((name) => (
            <SecretRow
              key={name}
              id={`${uid}-secret-${name}`}
              name={name}
              saved={saved.includes(name)}
              link={links.links[name] ?? null}
              variables={links.variables}
              known={links.known}
              opening={opening}
              onSaved={secretChanged}
              onTyped={secretTyped}
            />
          ))}
          {secretsError !== null && (
            <p className="sd-secret-note" role="alert">
              The saved secrets could not be read, so none can be changed here yet: {secretsError}{' '}
              <button type="button" className="btn btn-sm" onClick={() => setSecretsRead((n) => n + 1)}>
                Read them again
              </button>
            </p>
          )}
        </div>
      )}
    </Part>
  );

  return (
    <Modal
      wide
      title={existing ? `${existing.name}: source settings` : `Connect ${collection.settings.name} to an external source`}
      icon={<Plug aria-hidden="true" />}
      onClose={close}
      busy={busy === 'save'}
      dismissOnBackdrop={false}
      footer={
        <>
          {/* Two regions, each always there so what is put in it is announced: a failure is said at once, in the alert;
              progress, a pass and its figures, and what a Test waits for, in turn. */}
          <div className="sd-status grow" data-testid="source-status">
            <div role="status">{alarm ? null : status}</div>
            <div role="alert">{alarm ? status : null}</div>
          </div>
          <button className="btn" onClick={close} disabled={busy === 'save'}>
            Close
          </button>
          <button
            ref={testButton}
            className={`btn${tested ? '' : ' btn-primary'}`}
            disabled={typeof draft !== 'object' || !draft || busy !== null || unknownKind || !!prerequisite}
            onClick={() => void test()}
            data-testid="source-test"
          >
            {busy === 'test' ? 'Testing…' : 'Test and fetch a sample'}
          </button>
          <button
            className={`btn${tested ? ' btn-primary' : ''}`}
            disabled={!tested || busy !== null}
            onClick={() => void save()}
            data-testid="source-save"
          >
            {busy === 'save' ? 'Saving…' : 'Save'}
          </button>
        </>
      }
    >
      {/* Nothing changes while it is tested or saved: what is saved is what was tested. */}
      <fieldset className="sd" disabled={busy !== null}>
        <p className="sd-intro">
          {form.adapter === 'sanity' && form.editing
            ? 'Its entries are read from the source and are read-only here. Its drafts are edited from the collection’s menu, in Sanity, and reach the entries once published.'
            : 'Its entries are read from the source and are read-only here.'}
        </p>
        {kept && (
          <p className="sd-sample-note" data-testid="source-kept">
            <span>
              These are the settings this was closed on, not yet saved.{' '}
              <button type="button" className="link-btn" onClick={startOver}>
                Start over from {existing ? 'the saved settings' : 'the beginning'}
              </button>
            </span>
          </p>
        )}
        {unknownKind && (
          <p className="field-error">
            This source is of a kind ({existing!.adapter}) this version of the app cannot read, so its settings cannot be changed here.
          </p>
        )}

        <Part title="The source">
          <div className="sd-row">
            {text('name', 'Name')}
            <Field
              label="Kind of source"
              controlId={`${uid}-adapter`}
              hint={existing && collection.settings.sourceId !== undefined ? SOURCE_KIND_LOCKED_HINT : undefined}
            >
              <select
                id={`${uid}-adapter`}
                className="select"
                value={form.adapter}
                disabled={!!existing && collection.settings.sourceId !== undefined}
                onChange={(e) => set(kindChange(form, e.target.value as SourceForm['adapter']))}
              >
                {ADAPTER_IDS.map((id) => (
                  <option key={id} value={id}>
                    {SOURCE_ADAPTERS[id].label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        </Part>

        {/* The request as it is sent: where, how, and what goes with it. How the reply is read comes after signing in. */}
        <Part title={requestKind ? 'The request' : 'Where the records are'}>
          {form.adapter === 'rest' && (
            <>
              <div className="sd-request-line">
                {method}
                {text('url', 'Address', ADDRESS_EXAMPLES.rest)}
              </div>
              <Pairs
                label="Query parameters"
                addLabel="Add a parameter"
                rows={form.query}
                onChange={(query) => set({ query })}
                namePlaceholder="status"
                valuePlaceholder="published"
                hint={
                  form.query.length ? (
                    <>
                      Added to the address as <code>?name=value</code>.
                    </>
                  ) : undefined
                }
              />
              {form.method === 'POST' &&
                area(
                  'body',
                  'JSON sent',
                  '{ "query": "…" }',
                  3,
                  'Sent as the body of each request, as some search APIs expect. Use an address that only reads records.'
                )}
              {/* Last, so a header that names a secret sits directly above Signing in, where the secret is kept. */}
              {headers}
            </>
          )}
          {form.adapter === 'graphql' && (
            <>
              {text('url', 'Address', ADDRESS_EXAMPLES.graphql)}
              {code(
                'graphql',
                'Query',
                'graphql',
                queryHandle,
                'query { people { id name } }',
                <>
                  <kbd className="kbd">Tab</kbd> moves on to the next setting, <kbd className="kbd">{INDENT_KEYS[0]}</kbd> and{' '}
                  <kbd className="kbd">{INDENT_KEYS[1]}</kbd> indent, and <kbd className="kbd">Esc</kbd> leaves the editor.
                </>
              )}
              <div className="sd-row">
                {code('variables', 'Variables (JSON, optional)', 'json', variablesHandle, '{ "first": 100 }', undefined, variablesIssue)}
                {text(
                  'operationName',
                  'Operation to run (optional)',
                  undefined,
                  'Needed only when the query has several operations: the name of the one that reads the records.'
                )}
              </div>
              {headers}
            </>
          )}
          {form.adapter === 'contentful' && (
            <div className="sd-row sd-row-3">
              {text('spaceId', 'Space ID', undefined, 'In Contentful under Settings → General settings.')}
              {text('environment', 'Environment', 'master')}
              {text('contentType', 'Content type ID', 'teamMember', 'Shown beside the content type’s name.')}
            </div>
          )}
          {form.adapter === 'storyblok' && (
            <>
              <div className="sd-row sd-row-3">
                <Field label="Region" controlId={`${uid}-region`} hint="Where the space was made: its API address depends on it.">
                  <select
                    id={`${uid}-region`}
                    className="select"
                    value={form.region}
                    onChange={(e) => set({ region: e.target.value as SourceForm['region'] })}
                  >
                    {(Object.keys(STORYBLOK_REGIONS) as SourceForm['region'][]).map((r) => (
                      <option key={r} value={r}>
                        {STORYBLOK_REGIONS[r].label}
                      </option>
                    ))}
                  </select>
                </Field>
                {text(
                  'contentType',
                  'Content type (optional)',
                  'article',
                  'The technical name of the block its stories are, such as article.'
                )}
                {text('startsWith', 'Folder (optional)', 'blog/', 'Only the stories in this folder, by its full slug, such as blog/.')}
              </div>
              <div className="sd-row">
                {text(
                  'resolveRelations',
                  'Stories to read in place (optional)',
                  'post.authors,post.categories',
                  'Fields that reference other stories, as block.field separated by commas. Each reference is read as the story it names, so with post.authors a byline maps from content.authors.0.content.name.'
                )}
              </div>
            </>
          )}
          {form.adapter === 'sanity' && (
            <>
              <div className="sd-row">
                {text('projectId', 'Project ID', undefined, 'In sanity.io/manage, under the project’s name.')}
                {text('dataset', 'Dataset', undefined, 'Usually production.')}
              </div>
              {area(
                'groq',
                'Query (GROQ)',
                '*[_type == "person"]{ _id, name, "photo": photo.asset->url }',
                4,
                'Which documents to read, in Sanity’s query language. *[_type == "person"] reads every person.'
              )}
            </>
          )}
          {form.adapter === 'csv' && (
            <>
              {text(
                'url',
                'Google Sheet or CSV link',
                ADDRESS_EXAMPLES.csv,
                <>
                  The link Share gives in Google Sheets, with General access set to “Anyone with the link”, or the <code>https://</code>{' '}
                  address of a CSV or TSV file. A link copied from the address bar with a tab open names that tab (its <code>gid</code>); a
                  link that names none reads the first tab.
                </>
              )}
              {sheetTable && (
                <SheetPreview
                  table={sheetTable}
                  stale={sheet!.stale}
                  suggested={suggested}
                  onUse={() => set({ mapping: { ...form.mapping, ...suggested } })}
                  listId={`${uid}-sheet-columns`}
                />
              )}
            </>
          )}
          {form.adapter === 'feed' && (
            <>
              {text(
                'url',
                'Feed or website address',
                ADDRESS_EXAMPLES.feed,
                <>An RSS or Atom feed’s address, or a website’s: a Test of a website lists the feeds it names, to choose the one to read.</>
              )}
              {feedShown && (
                <FeedChooser
                  choice={feedShown}
                  onChoose={(url) => {
                    set({ url });
                    // The list goes with the website's address: focus stays where the address now is.
                    requestAnimationFrame(() => document.getElementById(`${uid}-url`)?.focus());
                  }}
                />
              )}
              <div className="sd-row">
                <Field
                  label="Maximum items per sync"
                  controlId={`${uid}-maxItems`}
                  hint={`From ${FEED_ITEMS.min} to ${FEED_ITEMS.max} of the newest it lists. An entry whose item leaves the feed is treated as the source no longer having it.`}
                >
                  <input
                    id={`${uid}-maxItems`}
                    className="input"
                    // Text, not a number box: what is typed is what is checked, never a half-typed number read as none.
                    type="text"
                    inputMode="numeric"
                    placeholder={String(FEED_ITEMS.default)}
                    value={form.maxItems}
                    onChange={(e) => set({ maxItems: e.target.value })}
                  />
                </Field>
                <Field
                  label="Address of new entries"
                  controlId={`${uid}-slugFrom`}
                  hint="Made from this when an entry is added, and numbered when another has it. An entry keeps its address after."
                >
                  <select
                    id={`${uid}-slugFrom`}
                    className="select"
                    value={form.slugFrom}
                    onChange={(e) => set({ slugFrom: e.target.value as FeedSlugFrom })}
                  >
                    <option value="link">From the post’s link</option>
                    <option value="guid">From its GUID</option>
                    <option value="title">From its title</option>
                  </select>
                </Field>
              </div>
            </>
          )}
          {form.adapter === 'notion' &&
            text(
              'dataSourceId',
              'Data source ID',
              '1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9',
              <>
                In Notion, open the database’s <strong>•••</strong> menu, then <strong>Manage data sources</strong>, and copy its ID.
                Connect the integration whose token signs in to the database under <strong>••• → Connections</strong>, or Notion will not
                show it. Each property is read at <code>properties.</code> and its name, such as <code>properties.Tags</code>, with a dot in
                a name written <code>%2E</code> (<code>properties.Price%2EUSD</code>); a date’s day at <code>properties.Date.start</code>. A
                page’s own text is at <code>body</code>, read only when it is mapped, as the entry’s text or a rich text field.
              </>
            )}
          {form.adapter === 'airtable' && (
            <>
              {text(
                'baseId',
                'Base ID',
                'appXXXXXXXXXXXXXX',
                'In the table’s address after airtable.com/, starting with app. Paste the table’s whole address here to fill in both.'
              )}
              {text(
                'table',
                'Table',
                'tblXXXXXXXXXXXXXX',
                <>
                  Its ID, starting with tbl, or its name. Each field is read at <code>fields.</code> and its name, such as{' '}
                  <code>fields.Tags</code>, with a dot in a name written <code>%2E</code> (<code>fields.Price%2EUSD</code>). Airtable leaves
                  out a field a record has empty, which is read as nothing, and a checkbox not ticked, read as false. An attachment field is
                  read as a picture by its first JPEG, PNG, WebP, GIF or AVIF image, such as <code>fields.Photo</code>, and synced pictures
                  are saved in Assets.
                </>
              )}
            </>
          )}
          {(form.adapter === 'strapi' || form.adapter === 'wordpress') && (
            <div className="sd-row">
              {text('url', 'Site address', ADDRESS_EXAMPLES[form.adapter])}
              {form.adapter === 'strapi'
                ? text('resource', 'Collection’s API name', 'articles', 'The plural name in its address: /api/articles is articles.')
                : text('resource', 'Type of post', 'posts', 'posts, pages, or a custom post type’s REST name.')}
            </div>
          )}
          {form.adapter === 'directus' && (
            <>
              <div className="sd-row">
                {text(
                  'url',
                  'Directus address',
                  ADDRESS_EXAMPLES.directus,
                  'Where Directus is served, with any path before /items, such as https://example.com/cms.'
                )}
                {text('resource', 'Collection’s name', 'articles', 'As its address has it: /items/articles is articles.')}
              </div>
              <div className="sd-row">
                {text(
                  'sortField',
                  'Primary key field (optional)',
                  'id',
                  'Records are read in order of it, page after page. Leave it empty when the primary key is id; for another, map the ID detail to it as well.'
                )}
              </div>
            </>
          )}
          {form.adapter === 'ghost' && (
            <div className="sd-row">
              {text(
                'url',
                'API URL',
                ADDRESS_EXAMPLES.ghost,
                'The API URL Ghost shows beside the Content API key of a custom integration (Settings, then Integrations).'
              )}
              <Field label="What it reads" controlId={`${uid}-resource`}>
                <select
                  id={`${uid}-resource`}
                  className="select"
                  value={form.resource === 'pages' ? 'pages' : 'posts'}
                  // Posts is no setting at all: each way of choosing them is the same settings, read and tested once.
                  onChange={(e) => set({ resource: e.target.value === 'pages' ? 'pages' : '' })}
                >
                  <option value="posts">Posts</option>
                  <option value="pages">Pages</option>
                </select>
              </Field>
            </div>
          )}
        </Part>

        {signingIn}

        {form.adapter === 'rest' && (
          <Part title="Reading the reply">
            <div className="sd-row">
              {text(
                'itemsPath',
                'Where the records are in a reply',
                'data.items',
                <>
                  The path to the list, such as <code>data.items</code>. Leave it empty when the reply is the list.
                </>
              )}
              <Field label="How it sends long lists" controlId={`${uid}-paging`}>
                <select
                  id={`${uid}-paging`}
                  className="select"
                  value={form.paging}
                  onChange={(e) => set({ paging: e.target.value as SourceForm['paging'] })}
                >
                  <option value="none">All at once</option>
                  <option value="page">In pages, by page number</option>
                  <option value="offset">In pages, by offset</option>
                  <option value="cursor">In pages, by cursor</option>
                  <option value="nextLink">In pages, each giving the next page’s address</option>
                </select>
              </Field>
            </div>
            {(form.paging === 'page' || form.paging === 'offset' || form.paging === 'cursor') && (
              <div className="sd-row">
                {text(
                  'pageParam',
                  form.paging === 'cursor' ? 'Cursor parameter' : form.paging === 'page' ? 'Page parameter' : 'Offset parameter',
                  form.paging === 'cursor' ? 'cursor' : form.paging === 'page' ? 'page' : 'offset'
                )}
                {(form.paging === 'page' || form.paging === 'offset') &&
                  text('pageSizeParam', 'Page size parameter (optional)', form.paging === 'page' ? 'per_page' : 'limit')}
              </div>
            )}
            {(form.paging === 'page' || form.paging === 'offset') && (
              <div className="sd-row">
                {text('pageSize', 'Records per page', '100')}
                {form.paging === 'page' && text('pageStart', 'First page’s number', '1')}
              </div>
            )}
            {form.paging === 'cursor' && text('cursorPath', 'Where a reply gives the next cursor', 'meta.next_cursor')}
            {form.paging === 'nextLink' &&
              text('nextPath', 'Where a reply gives the next page’s address', 'links.next', 'Leave empty to follow its Link header.')}
          </Part>
        )}
        {form.adapter === 'graphql' && (
          <Part title="Reading the reply">
            <div className="sd-row">
              {text('itemsPath', 'Where the records are in a reply', 'data.people', 'Leave it empty to read the first list under data.')}
              <Field label="How it sends long lists" controlId={`${uid}-paging`}>
                <select
                  id={`${uid}-paging`}
                  className="select"
                  value={form.paging === 'cursor' ? 'cursor' : 'none'}
                  onChange={(e) => set({ paging: e.target.value as SourceForm['paging'] })}
                >
                  <option value="none">All at once</option>
                  <option value="cursor">In pages, by cursor</option>
                </select>
              </Field>
            </div>
            {form.paging === 'cursor' && (
              <div className="sd-row">
                {text('pageParam', 'Cursor variable', 'after', 'The query’s variable each next cursor is sent in, such as $after.')}
                {text(
                  'cursorPath',
                  'Where a reply gives the next cursor',
                  'data.posts.pageInfo.endCursor',
                  'Read forwards (first and after). Reading stops when the hasNextPage beside it is false or, with no hasNextPage, when the cursor ends.'
                )}
              </div>
            )}
          </Part>
        )}

        <Part title="How records become entries">
          <ChoiceField<SourceForm['shape']>
            label="Each record is read"
            value={form.shape}
            onChange={(shape) => set({ shape })}
            options={[
              { value: 'mapping', label: 'Detail by detail' },
              { value: 'converter', label: 'By a script you write' }
            ]}
          />
          {form.shape === 'mapping' ? (
            <>
              {sheetTable ? (
                <p className="sd-part-hint">
                  For each detail, the column of the sheet it is read from. The ID column holds a value no other row has, which keeps each
                  entry tied to its row when rows are added, moved or removed.
                </p>
              ) : (
                <p className="sd-part-hint">
                  For each detail, the name it has in a record, such as <code>name</code> or <code>author.name</code>. Leave a box empty to
                  use the default shown in it.
                  {form.adapter === 'csv' && ' Test the settings to choose each from the sheet’s columns.'}
                </p>
              )}
              {(defaulted.length > 0 || formatDefaulted) && (
                <p className="sd-part-hint" data-testid="source-defaults-used">
                  {spec.label}’s defaults are used for{' '}
                  {listOf([...defaulted.map((d) => d.label), ...(formatDefaulted ? ['the format of the text'] : [])])}, unless changed
                  below.
                </p>
              )}
              {(defaulted.length > 0 || formatDefaulted) && (
                <Disclosure
                  className="sd-defaults"
                  testId="source-defaults"
                  open={defaultsOpen}
                  // Every opening is kept (so clearing the box that opened it doesn't fold it away); a close only when it is
                  // the author's own, not the closed state it was rendered with on a change of kind.
                  onToggle={(e) =>
                    (e.currentTarget.open || defaultsOpen) &&
                    setDefaultsFold({ adapter: form.adapter, own: ownDefaulted, open: e.currentTarget.open })
                  }
                  summary={`Details ${spec.label} reads by default`}
                >
                  <div className="sd-map" role="group" aria-label={`Where each detail ${spec.label} has a default for is read from`}>
                    {defaulted.map(detailBox)}
                    {formatDefaulted && formatBox}
                  </div>
                </Disclosure>
              )}
              {(entryBoxes.length > defaulted.length || (collection.settings.hasBody !== false && !formatDefaulted)) && (
                <div className="sd-map" role="group" aria-label="Where each detail is read from">
                  {entryBoxes.filter((d) => !defaulted.includes(d)).map(detailBox)}
                  {collection.settings.hasBody !== false && !formatDefaulted && formatBox}
                </div>
              )}
              <h4 className="sd-subhead">Search settings</h4>
              <div className="sd-map" role="group" aria-label="Where each search setting is read from">
                {MAPPED_DETAILS.filter((d) => d.seo).map((d) => (
                  <Field key={d.key} label={d.label} controlId={`${uid}-map-${d.key}`} action={backAction(d.key)}>
                    {pathControl(`${uid}-map-${d.key}`, d.key, 'Not read')}
                  </Field>
                ))}
              </div>
              {(groupings.length > 0 || Object.keys(form.mapping).some((k) => k.startsWith('terms.'))) && (
                <>
                  <h4 className="sd-subhead">{possessive(collection.settings.name)} groupings</h4>
                  <p className="sd-part-hint">
                    Each record’s terms, by their names or IDs. A term the grouping doesn’t have yet stops the sync until it is added in
                    Content.
                  </p>
                  <div
                    className="sd-map"
                    role="group"
                    aria-label={`Where each of ${possessive(collection.settings.name)} groupings is read from`}
                  >
                    {groupings.map(([tax, g]) => (
                      <Field key={tax} label={g.label} controlId={`${uid}-map-terms-${tax}`} action={backAction(`terms.${tax}`)}>
                        {pathControl(`${uid}-map-terms-${tax}`, `terms.${tax}`, 'Not read')}
                      </Field>
                    ))}
                    {/* A grouping the collection no longer has, which its sync would refuse: shown so it can be cleared. */}
                    {Object.keys(form.mapping)
                      .filter(
                        (k) =>
                          k.startsWith('terms.') &&
                          form.mapping[k].trim() &&
                          !Object.hasOwn(collection.settings.taxonomies ?? {}, k.slice(6))
                      )
                      .map((k) => (
                        <Field
                          key={k}
                          label={`${k.slice(6)} (a grouping the collection no longer has)`}
                          controlId={`${uid}-map-${k}`}
                          error="Clear it, or add the grouping again."
                        >
                          <input
                            id={`${uid}-map-${k}`}
                            className="input"
                            value={form.mapping[k]}
                            onChange={(e) => set({ mapping: { ...form.mapping, [k]: e.target.value } })}
                          />
                        </Field>
                      ))}
                  </div>
                </>
              )}
              {(fields.length > 0 || Object.keys(form.mapping).some((k) => k.startsWith('values.'))) && (
                <>
                  <h4 className="sd-subhead">{possessive(collection.settings.name)} fields</h4>
                  <div
                    className="sd-map"
                    role="group"
                    aria-label={`Where each of ${possessive(collection.settings.name)} fields is read from`}
                  >
                    {fields.map(([name, f]) => {
                      const path = form.mapping[`values.${name}`] ?? '';
                      const why = Object.hasOwn(UNSYNCED_FIELDS, f.type) ? UNSYNCED_FIELDS[f.type] : undefined;
                      if (f.type === 'list')
                        return (
                          <ListMapping
                            key={name}
                            uid={uid}
                            name={name}
                            field={f}
                            mapping={form.mapping}
                            onChange={(mapping) => set({ mapping })}
                            action={backAction}
                          />
                        );
                      // A kind a sync never fills is said before anything is typed; a path saved for it (the field's kind
                      // changed since) stays editable, so it can be cleared.
                      return (
                        <Field
                          key={name}
                          label={f.label}
                          controlId={`${uid}-map-values-${name}`}
                          action={backAction(`values.${name}`)}
                          {...(why ? (path.trim() ? { error: `${why} Clear it.` } : { hint: why }) : {})}
                        >
                          {why ? (
                            <input
                              id={`${uid}-map-values-${name}`}
                              className="input"
                              placeholder="Not synced"
                              // Read-only rather than disabled: still reached by Tab, so what it says beside it is heard.
                              readOnly={!path.trim()}
                              value={path}
                              onChange={(e) => set({ mapping: { ...form.mapping, [`values.${name}`]: e.target.value } })}
                            />
                          ) : (
                            pathControl(`${uid}-map-values-${name}`, `values.${name}`, 'Not read')
                          )}
                        </Field>
                      );
                    })}
                    {/* A field the collection no longer has, which its sync would refuse: shown so it can be cleared. */}
                    {Object.keys(form.mapping)
                      .filter(
                        (k) =>
                          k.startsWith('values.') && form.mapping[k].trim() && !Object.hasOwn(collection.settings.fields ?? {}, k.slice(7))
                      )
                      .map((k) => (
                        <Field
                          key={k}
                          label={`${k.slice(7)} (a field the collection no longer has)`}
                          controlId={`${uid}-map-${k}`}
                          error="Clear it, or add the field again."
                        >
                          <input
                            id={`${uid}-map-${k}`}
                            className="input"
                            value={form.mapping[k]}
                            onChange={(e) => set({ mapping: { ...form.mapping, [k]: e.target.value } })}
                          />
                        </Field>
                      ))}
                    {/* A row key or cell read for a list the collection no longer has, or a cell it no longer has, which
                        its sync would refuse: shown so it can be cleared. */}
                    {Object.keys(form.mapping)
                      .filter(
                        (k) =>
                          (k.startsWith('rowId.') || k.startsWith('cells.')) &&
                          form.mapping[k].trim() &&
                          staleListKey(k, collection.settings.fields ?? {})
                      )
                      .map((k) => (
                        <Field
                          key={k}
                          label={staleListKey(k, collection.settings.fields ?? {})}
                          controlId={`${uid}-map-${k}`}
                          error="Clear it, or add it to the list again."
                        >
                          <input
                            id={`${uid}-map-${k}`}
                            className="input"
                            value={form.mapping[k]}
                            onChange={(e) => set({ mapping: { ...form.mapping, [k]: e.target.value } })}
                          />
                        </Field>
                      ))}
                  </div>
                </>
              )}
              {showRecords && (
                <div className="field-hint">
                  <button type="button" className="link-btn" onClick={seeRecords}>
                    {recordsLink}
                  </button>
                </div>
              )}
            </>
          ) : (
            <div className="field sd-script-field">
              {/* What the script can use is folded beside its label, where it is looked for before writing. */}
              <div className="sd-script-label">
                <div className="field-label" id={`${uid}-script-label`} onClick={() => scriptHandle.current?.focus()}>
                  Conversion script (JavaScript)
                </div>
                <ScriptReference collection={collection.settings} reads={form.adapter !== 'csv' && form.adapter !== 'feed'} />
              </div>
              {keptScript.offer && (
                <RecoveredCodeOffer offer={keptScript.offer} onUse={keptScript.use} onDiscard={keptScript.discard} busy={busy !== null} />
              )}
              <CodeEditor
                language="javascript"
                testId="source-script"
                value={form.converter}
                onChange={(converter) => set({ converter })}
                locked={busy !== null}
                labelledBy={`${uid}-script-label`}
                describedBy={problems ? `${uid}-script-error ${uid}-script-hint` : `${uid}-script-hint`}
                problems={problems ?? NO_PROBLEMS}
                handle={scriptHandle}
              />
              {problems && (
                // The script's problems as a panel under it, as the code workspace's are: each a row, its line a button.
                <div className="field-error sd-script-error" id={`${uid}-script-error`}>
                  {problems.map((p, i) => (
                    <span className="sd-script-problem" key={i}>
                      {p.line ? (
                        <button
                          type="button"
                          className="sd-line-jump code-problem-line"
                          onClick={() => scriptHandle.current?.goTo(p.line!)}
                        >
                          Line {p.line}
                        </button>
                      ) : null}
                      <span className="sr-only">{p.line ? ': ' : ''}</span>
                      <span className="sd-script-problem-text">{p.text}</span>
                    </span>
                  ))}
                  {showRecords && (
                    <span className="sd-script-problem-act">
                      <button type="button" className="btn btn-sm sd-records-link" onClick={seeRecords}>
                        {recordsLink}
                      </button>
                    </span>
                  )}
                </div>
              )}
              <div className="field-hint" id={`${uid}-script-hint`}>
                Saved beside the project as <code>converter.mjs</code>. <kbd className="kbd">Tab</kbd> moves on to the next setting,{' '}
                <kbd className="kbd">{INDENT_KEYS[0]}</kbd> and <kbd className="kbd">{INDENT_KEYS[1]}</kbd> indent, and{' '}
                <kbd className="kbd">Esc</kbd> leaves the editor.
              </div>
              {showRecords && !problems && (
                <div className="field-hint">
                  <button type="button" className="link-btn" onClick={seeRecords}>
                    {recordsLink}
                  </button>
                </div>
              )}
            </div>
          )}
        </Part>

        <Part title="When a record goes away">
          <Field
            label="When the source no longer has a record"
            controlId={`${uid}-removal`}
            hint={
              drafting
                ? 'Its drafts are edited here, so a document unpublished in Sanity makes its entry a draft, which comes off the website the next time it is published.'
                : REMOVALS[form.removal].hint
            }
          >
            <select
              id={`${uid}-removal`}
              className="select"
              value={drafting ? 'unpublish' : form.removal}
              disabled={drafting}
              onChange={(e) => set({ removal: e.target.value as SourceForm['removal'] })}
            >
              {SOURCE_REMOVALS.map((r) => (
                <option key={r} value={r}>
                  {REMOVALS[r].label}
                </option>
              ))}
            </select>
          </Field>
        </Part>

        {showRecords && lastRaw && (
          // A script that stopped on a record is fixed by reading the records: those this Test read, else an earlier one's.
          <section
            className={`sd-part sd-sample${freshRecords && !recordsMoved ? '' : ' stale'}`}
            aria-labelledby={`${uid}-sample`}
            data-testid="source-sample-last"
          >
            <div className="sd-sample-head">
              <h3 id={`${uid}-sample`} ref={recordsHead} tabIndex={-1}>
                {form.shape === 'converter' ? 'Records to check the script against' : 'Records the source sent'}
              </h3>
              {!freshRecords ? (
                <span className="badge">Earlier test</span>
              ) : recordsMoved ? (
                <span className="badge">Earlier settings</span>
              ) : null}
              {form.shape === 'converter' && (
                <button type="button" className="btn btn-sm sd-sample-act" onClick={() => showScript(problemLine)}>
                  Back to the script
                </button>
              )}
            </div>
            <p className="sd-sample-stale">
              {freshRecords
                ? !lastRaw.raw.length && stoppedOn
                  ? `Record ${stoppedOn.index + 1}, which the test stopped on, as the source sent it at this test. The records before it aren’t shown here. Read each detail from the names it has.`
                  : `The first ${lastRaw.raw.length === 1 ? 'record' : `${lastRaw.raw.length} records`} the source sent at this test${
                      stoppedOn && stoppedOn.index >= lastRaw.raw.length
                        ? `, and record ${stoppedOn.index + 1}, which the test stopped on`
                        : ''
                    }, ${
                      form.shape === 'converter' && !stoppedOn
                        ? 'as the script was given them. Which one it stopped on isn’t known.'
                        : `before they were refused.${
                            stoppedOn && stoppedOn.index < lastRaw.raw.length ? ` The test stopped on record ${stoppedOn.index + 1}.` : ''
                          } Read each detail from the names they have.`
                    }`
                : `What the source sent at ${lastRaw.passed ? 'the last test that passed' : 'an earlier test'}. The record the script stopped on may not be among them.`}
              {recordsMoved && ' They were read with earlier settings for the source.'}
            </p>
            <div className="sd-records">
              {shownRecords.map(({ index, raw }) => (
                <Fold
                  key={index === stoppedOn?.index ? `stopped-${lastRaw.run}` : index}
                  open={stoppedOn ? index === stoppedOn.index : index === 0}
                  summary={
                    <FoldHead
                      title={`Record ${index + 1}`}
                      name={recordName(raw)}
                      empty={0}
                      flag={index === stoppedOn?.index ? 'Test stopped here' : undefined}
                    />
                  }
                >
                  <Raw value={raw} label={`Record ${index + 1} as the source sent it`} />
                </Fold>
              ))}
            </div>
          </section>
        )}
        {reply && (
          // A reply with no list of records where the settings say: where they are is read from the reply itself.
          <section className={`sd-part sd-sample${current ? '' : ' stale'}`} aria-labelledby={`${uid}-reply`} data-testid="source-reply">
            <div className="sd-sample-head">
              <h3 id={`${uid}-reply`} ref={replyHead} tabIndex={-1}>
                Reply from the source
              </h3>
              {!current && <span className="badge">Previous test</span>}
            </div>
            <p className="sd-sample-stale">
              The source answered, but its records are not where the settings say.{' '}
              {reply.clipped ? 'Its reply is shortened here.' : 'Here is its reply.'}
              {!current && ' It is from the previous test: the settings have changed since.'}
            </p>
            {replyPaths.length ? (
              <div className="sd-list sd-reply-paths" role="group" aria-labelledby={`${uid}-reply-paths`}>
                <p className="sd-list-head" id={`${uid}-reply-paths`}>
                  Lists of records in this reply
                </p>
                <ul>
                  {replyPaths.map((path) => (
                    <li key={path}>
                      {path ? <code className="sd-reply-path">{path}</code> : <span>The reply itself (an empty path)</span>}
                      {pathsApply &&
                        (form.itemsPath.trim() === path ? (
                          <span className="badge">
                            <Check aria-hidden="true" />
                            In use
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-sm"
                            aria-label={path ? `Read the records at ${path}` : 'Read the reply itself as the list'}
                            onClick={() => usePath(path)}
                          >
                            Use this path
                          </button>
                        ))}
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="sd-part-hint">No list of records was found in it.</p>
            )}
            <Raw value={reply.value} label="The reply from the source, shortened" />
          </section>
        )}
        {view?.result.ok && (
          <section
            className={`sd-part sd-sample${viewCurrent ? '' : ' stale'}`}
            ref={sampleRef}
            aria-labelledby={`${uid}-passed`}
            data-testid="source-sample"
          >
            {/* One line: the heading, whether it is of the settings as they are, what it read and what a sync would do,
                and the way to test again. A line under it says what the figures and records are of. */}
            <div className="sd-sample-head">
              <h3 id={`${uid}-passed`} ref={sampleHead} tabIndex={-1}>
                Sample
              </h3>
              {!viewCurrent && <span className="badge">{view === sample ? 'Previous test' : 'Last passing test'}</span>}
              <div className="sd-sample-counts">
                <span className="sd-count-read">
                  {view.result.total} {view.result.total === 1 ? 'record' : 'records'} read
                </span>
                <span className="sd-count-sep" aria-hidden="true" />
                <ul aria-label="What a sync would do">
                  {(
                    [
                      [view.result.created, 'to add'],
                      [view.result.updated, 'to change'],
                      [view.result.unchanged, 'unchanged'],
                      ...(view.result.unpublished ? ([[view.result.unpublished, 'to make drafts']] as const) : []),
                      ...(view.result.removed ? ([[view.result.removed, 'to delete']] as const) : [])
                    ] as const
                  ).map(([n, what]) => (
                    <li key={what} className={n ? undefined : 'zero'}>
                      <strong>{n}</strong> {what}
                    </li>
                  ))}
                </ul>
              </div>
              {!viewCurrent && (
                <button
                  ref={testAgain}
                  type="button"
                  className="btn btn-sm sd-sample-act"
                  disabled={typeof draft !== 'object' || !draft || !!prerequisite || unknownKind}
                  onClick={() => void test()}
                >
                  Test them again
                </button>
              )}
            </div>
            {(!viewCurrent || view.result.raw.length < view.result.total) && (
              <p className="sd-sample-sub">
                {view !== sample
                  ? `The latest test failed, so this is the last one that passed${view.key !== key ? ', from before the settings changed' : ''}. `
                  : !viewCurrent
                    ? 'The settings have changed since this test, so it may not be what they read now. '
                    : ''}
                {view.result.raw.length < view.result.total &&
                  `The first ${view.result.raw.length} records are shown; the figures are for all ${view.result.total}.`}
              </p>
            )}
            {view.result.total === 0 && (
              <p className="sd-part-hint">The source has no records, so nothing shows these settings make entries it can hold.</p>
            )}
            {view.result.droppedLinks && (
              <p className="sd-sample-note">
                <TriangleAlert aria-hidden="true" />
                <span>{droppedLinksText(view.result.droppedLinks)}</span>
              </p>
            )}
            {view.result.cutText && (
              <p className="sd-sample-note">
                <TriangleAlert aria-hidden="true" />
                <span>{cutTextText(view.result.cutText)}</span>
              </p>
            )}
            {view.result.struckText && (
              <p className="sd-sample-note">
                <TriangleAlert aria-hidden="true" />
                <span>{struckTextText(view.result.struckText)}</span>
              </p>
            )}
            {gaps.length > 0 && (
              // Each field no entry has a value for, as a row: the field, why, and the change that would fill it.
              <div className="sd-list sd-gaps" role="group" aria-labelledby={`${uid}-gaps`} ref={gapsRef}>
                <p className="sd-list-head" id={`${uid}-gaps`}>
                  <TriangleAlert aria-hidden="true" />
                  {gaps.length === 1 ? 'A detail' : `${gaps.length} details`}{' '}
                  {viewCurrent ? (gaps.length === 1 ? 'is' : 'are') : gaps.length === 1 ? 'was' : 'were'} empty in{' '}
                  {view.shape === 'converter'
                    ? `all ${view.result.records.length} sampled ${view.result.records.length === 1 ? 'entry' : 'entries'}`
                    : view.result.records.length < view.result.total
                      ? `these ${view.result.records.length} records`
                      : 'every record'}
                </p>
                <ul>
                  {/* A long list keeps the first few, so the first record stays near; the rest are a click away. */}
                  {(gaps.length > GAPS_SHOWN + 1 && !allGaps ? gaps.slice(0, GAPS_SHOWN) : gaps).map((g, i) => (
                    <li key={g.name} data-row={i} tabIndex={i === GAPS_SHOWN ? -1 : undefined}>
                      <span className="sd-gap-name">{g.label}</span>
                      <span className="sd-gap-why">
                        {view.shape === 'converter' ? (
                          <>The script gave it no value in any of them.</>
                        ) : g.held ? (
                          <>
                            The {g.cell ? 'rows' : 'records'} have a value at <code>{g.path}</code>, but not one this{' '}
                            {g.cell ? 'cell' : 'field'} can hold.
                          </>
                        ) : g.path ? (
                          <>
                            {g.cell ? 'No row' : 'None of them'} has a value at <code>{g.path}</code>.
                          </>
                        ) : (
                          <>It isn’t read from the {g.cell ? 'rows' : 'records'}.</>
                        )}
                      </span>
                      {!repairable ? (
                        <span />
                      ) : g.changed !== undefined ? (
                        // Changed since the Test: said so, unconfirmed until the next one, rather than offered again.
                        <span className="sd-gap-pending">
                          {g.changed ? (
                            <>
                              Set to <code>{g.changed}</code>. Test to check it.
                            </>
                          ) : (
                            'No longer read. Test to check it.'
                          )}
                        </span>
                      ) : g.suggestion ? (
                        <button
                          type="button"
                          className="btn btn-sm sd-gap-fix"
                          data-gap={i}
                          onClick={() => {
                            set({ mapping: { ...form.mapping, [`values.${g.name}`]: g.suggestion! } });
                            // Its button goes with the change: the next repair takes focus, else testing them again does.
                            requestAnimationFrame(() => {
                              const left = [...(gapsRef.current?.querySelectorAll<HTMLButtonElement>('.sd-gap-fix') ?? [])];
                              (
                                left.find((b) => Number(b.dataset.gap) > i) ??
                                gapsMore.current ??
                                left[0] ??
                                testAgain.current ??
                                testButton.current
                              )?.focus();
                            });
                          }}
                        >
                          Read it from <code>{g.suggestion}</code>
                          <span className="sr-only">, for {g.label}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-sm sd-gap-fix"
                          data-gap={i}
                          onClick={() => (view.shape === 'converter' ? showScript() : goTo(g.target))}
                        >
                          {view.shape === 'converter' ? 'Edit the script' : 'Say where it is'}
                          <span className="sr-only">, for {g.label}</span>
                        </button>
                      )}
                    </li>
                  ))}
                  {gaps.length > GAPS_SHOWN + 1 && !allGaps && (
                    <li className="sd-gaps-more">
                      <button
                        ref={gapsMore}
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() => {
                          flushSync(() => setAllGaps(true));
                          // The first repair it shows, else (each already changed since) its first row.
                          const shown = [...(gapsRef.current?.querySelectorAll<HTMLElement>('.sd-gap-fix') ?? [])];
                          (
                            shown.find((b) => Number(b.dataset.gap) >= GAPS_SHOWN) ??
                            gapsRef.current?.querySelector<HTMLElement>(`li[data-row="${GAPS_SHOWN}"]`)
                          )?.focus();
                        }}
                      >
                        Show {gaps.length - GAPS_SHOWN} more
                      </button>
                    </li>
                  )}
                </ul>
              </div>
            )}
            {changed.length > 0 && (
              // A path changed since the last test: what that did to every record, so a fix for one story that replaces a
              // good value in another is seen before it is saved.
              <div className="sd-list sd-changes" role="group" aria-labelledby={`${uid}-changes`}>
                <p className="sd-list-head" id={`${uid}-changes`} tabIndex={-1}>
                  {losing > 0 && <TriangleAlert aria-hidden="true" />}
                  {viewCurrent ? 'Changes since the last test' : 'Changes since the test before it'}
                </p>
                {changed.map((c) => {
                  const goPath = jumpTo(c.key, { index: 0, label: c.label, changes: true });
                  return (
                    <table key={c.key} className="sd-change">
                      <caption>
                        {c.label} {viewCurrent ? 'is now read from' : 'was read from'}{' '}
                        {goPath ? (
                          <button
                            type="button"
                            className="sd-entry-jump"
                            aria-label={`${c.now || 'Nothing'}: change where ${c.label} is read from`}
                            onClick={goPath}
                          >
                            {c.now ? <code>{c.now}</code> : <span className="sd-entry-none">nothing</span>}
                          </button>
                        ) : c.now ? (
                          <code>{c.now}</code>
                        ) : (
                          'nothing'
                        )}
                        {c.was ? (
                          <>
                            , not <code>{c.was}</code>
                          </>
                        ) : (
                          ', and wasn’t read before'
                        )}
                      </caption>
                      <colgroup>
                        <col className="sd-col-detail" />
                        <col />
                        <col />
                      </colgroup>
                      <thead>
                        <tr>
                          <th scope="col">Entry</th>
                          <th scope="col">Before</th>
                          <th scope="col">Now</th>
                        </tr>
                      </thead>
                      <tbody>
                        {c.rows.map((r) => {
                          const said = (v: unknown) =>
                            isEmpty(v) ? <span className="sd-entry-none">Empty</span> : <Compact value={v} rows={c.list} />;
                          const shownHere = r.index < (view.result.raw?.length ?? 0);
                          return (
                            <tr key={r.index} data-lost={r.lost || undefined}>
                              <th scope="row">
                                {shownHere ? (
                                  // To the entry's own row for this detail, in its record below.
                                  <button
                                    type="button"
                                    className="sd-change-go"
                                    aria-label={`${r.title}: show its ${c.label} in record ${r.index + 1}`}
                                    onClick={() => returnTo({ index: r.index, id: r.id, mapKey: c.key, label: c.label, item: r.item })}
                                  >
                                    {r.title}
                                  </button>
                                ) : (
                                  r.title
                                )}
                              </th>
                              <td>{r.known ? said(r.before) : <span className="sd-entry-none">Not in the last sample</span>}</td>
                              <td>
                                <span className="sd-change-now">
                                  <span>{said(r.after)}</span>
                                  {(r.lost || r.filled) && <span className="sr-only">, </span>}
                                  {r.lost ? (
                                    <span className="badge amber">
                                      <TriangleAlert aria-hidden="true" />
                                      {isEmpty(r.after) ? 'Cleared' : 'Replaced'}
                                    </span>
                                  ) : r.filled ? (
                                    <span className="badge">Filled in</span>
                                  ) : null}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  );
                })}
              </div>
            )}
            {/* A source that sent nothing has nothing to compare: the line above says so. */}
            {!view.result.raw.length && !view.result.records.length ? null : view.shape === 'mapping' ? (
              // Each record as the story it becomes, then its every detail with the path it was read from, then the record as
              // the mapping read it: the story first, the technical evidence a click away.
              <div className="sd-records">
                {view.result.raw.map((raw, i) => {
                  const entry = view.result.ok ? view.result.records[i] : undefined;
                  const e = own(entry);
                  const rid = e.externalId;
                  const id = typeof rid === 'string' || typeof rid === 'number' ? String(rid) : undefined;
                  const go = repairable
                    ? (mapKey: string, label: string, item?: number) => jumpTo(mapKey, { index: i, id, label, item })
                    : undefined;
                  const hasBody = collection.settings.hasBody !== false && (!!view.paths?.body || given.has('body'));
                  const previewed = !!imageOf(e.featuredImage).url || (typeof e.excerpt === 'string' && !!e.excerpt.trim()) || hasBody;
                  return (
                    <Fold
                      key={i}
                      open={i === 0}
                      summary={
                        <RecordHead
                          index={i}
                          entry={e}
                          gaps={emptiesIn(entry, view.paths, fields, named, given, routed)}
                          more={gaps.length > 0}
                        />
                      }
                    >
                      <div className="sd-record" data-record={i} data-record-id={id}>
                        {entry !== undefined && previewed && (
                          <StoryPreview
                            entry={e}
                            id={`${uid}-record-${i}`}
                            altPath={view.paths?.featuredImageAlt ?? ''}
                            onAlt={
                              repairable
                                ? jumpTo('featuredImageAlt', { index: i, id, label: 'Featured image alt text', picture: true })
                                : undefined
                            }
                            shared={{ alt: named.has('detail:featuredImageAlt'), body: named.has('detail:body') }}
                            attempt={attemptOf(view)}
                            hasBody={hasBody}
                            bodyPath={view.paths?.body ?? ''}
                            onBody={repairable ? jumpTo('body', { index: i, id, label: 'Text' }) : undefined}
                          />
                        )}
                        {/* With no story to preview (a collection without text, or nothing read yet), its details are it. */}
                        <Disclosure
                          className="sd-fields"
                          summary="Every detail and where it’s read from"
                          open={previewed ? undefined : true}
                        >
                          <EntryTable
                            routed={routed}
                            entry={entry}
                            paths={view.paths ?? {}}
                            given={given}
                            named={named}
                            sampled={sampled}
                            fields={fields}
                            groupings={groupings}
                            caption={`${entryTitle(entry) ?? `Record ${i + 1}`}, every detail and where it is read from`}
                            before={beforeOf(i)}
                            textShown={collection.settings.hasBody !== false}
                            {...(go ? { jump: go } : {})}
                          />
                        </Disclosure>
                        <Disclosure className="sd-source" summary="The record as the mapping reads it">
                          <Raw value={raw} label={`Record ${i + 1} as the mapping reads it`} />
                        </Disclosure>
                      </div>
                    </Fold>
                  );
                })}
              </div>
            ) : (
              // A script may leave records out or reorder them: what it gave and what it was given, each in its own order.
              <>
                <p className="sd-sample-sub sd-converted-note">
                  A script can leave records out or change their order, so an entry is not always the record beside it.
                </p>
                <div className="sd-converted">
                  <div className="sd-record-side">
                    <p className="sd-record-head">
                      What the source sent <span className="badge sd-record-count">{view.result.raw.length}</span>{' '}
                      <span className="sd-record-order">in the order it sent them</span>
                    </p>
                    <div className="sd-records">
                      {view.result.raw.map((raw, i) => (
                        <Fold key={i} open={i === 0} summary={<FoldHead title={`Record ${i + 1}`} name={recordName(raw)} empty={0} />}>
                          <Raw value={raw} label={`Record ${i + 1} as the source sent it`} />
                        </Fold>
                      ))}
                    </div>
                  </div>
                  <div className="sd-record-side">
                    <p className="sd-record-head">
                      What the script gave <span className="badge sd-record-count">{view.result.records.length}</span>{' '}
                      <span className="sd-record-order">in the order it gave them</span>
                    </p>
                    {view.result.records.length === 0 ? (
                      // Records came in and none went out: said where the entries would be, apart from a source with none.
                      <p className="sd-converted-empty">
                        The script gave no entries for{' '}
                        {view.result.raw.length === 1 ? 'this record' : `these ${view.result.raw.length} records`}, so a sync would add none
                        from them.
                      </p>
                    ) : (
                      <div className="sd-records">
                        {view.result.records.map((entry, i) => (
                          <Fold
                            key={i}
                            open={i === 0}
                            summary={
                              <FoldHead
                                title={`Entry ${i + 1}`}
                                name={entryTitle(entry)}
                                empty={emptiesIn(entry, undefined, fields, named, given, routed).length}
                                more={gaps.length > 0}
                              />
                            }
                          >
                            <div className="sd-fold-body">
                              <EntryTable
                                routed={routed}
                                entry={entry}
                                given={given}
                                named={named}
                                sampled={sampled}
                                fields={fields}
                                groupings={groupings}
                                caption={`Entry ${i + 1}`}
                              />
                            </div>
                          </Fold>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}
          </section>
        )}
      </fieldset>
    </Modal>
  );
}
