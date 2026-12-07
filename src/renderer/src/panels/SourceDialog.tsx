/**
 * Connect external source (#678): where a collection's entries are synced from (a REST or GraphQL API, Contentful,
 * Sanity, Strapi or WordPress), the secrets it signs in with (kept on this computer for the project's folder, never in
 * the project), and how each record becomes an entry: by path, detail by detail, or by the author's own converter.mjs.
 * Test & Fetch Sample reads the source as a sync would and shows the first records as it sent them and as entries,
 * writing nothing. Save is offered once the settings as they are now have passed that Test, and the main process tests
 * them again as it saves.
 *
 * The form is cut into headed sections in the order the task runs (the source, where its records are, signing in,
 * how records become entries, records that go away), and the footer always says where the Test stands, so its result
 * is seen wherever the form is scrolled to.
 */
import { useEffect, useId, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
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
import { Check, KeyRound, Plug, Plus, Trash2, TriangleAlert } from 'lucide-react';
import type { SourceSampleResult, SourceSettingsDraft } from '@shared/api';
import type { CollectionDoc, CollectionFieldSchema, ListFieldSchema, SourceDoc } from '@shared/types';
import {
  CONVERTER_FILE,
  SOURCE_ADAPTERS,
  SOURCE_REMOVALS,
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
import { ChoiceField, Disclosure, Field, Modal } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { graphqlLanguage, variablesProblem } from '../lib/code-languages';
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
  return (
    <div className="sd-pairs" role="group" aria-labelledby={`${id}-l`} aria-describedby={hint ? `${id}-h` : undefined}>
      <div className="sd-pairs-head">
        <span className="field-label grow" id={`${id}-l`}>
          {label}
        </span>
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => onChange([...rows, { name: '', value: '' }])}>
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
              onClick={() => onChange(rows.filter((_, j) => j !== i))}
            >
              <Trash2 />
            </button>
          </Tooltip>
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
  onSaved
}: {
  id: string;
  name: string;
  saved: boolean;
  link: SecretLink | null;
  variables: string[] | null;
  known: boolean;
  opening: string;
  onSaved: () => Promise<void>;
}) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [env, setEnv] = useState('');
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
      <label htmlFor={id} className="sd-secret-name">
        <KeyRound aria-hidden="true" />
        <span className="sd-secret-key">{name}</span>
        {link ? (
          <span className={`badge ${link.problem ? 'amber' : 'green'}`}>
            {link.problem ? `${link.env} can’t be used` : `Shares ${link.env}’s value`}
          </span>
        ) : (
          <span className={`badge ${saved ? 'green' : 'amber'}`}>{saved ? 'Saved for this folder' : 'Not saved yet'}</span>
        )}
      </label>
      {link?.problem && (
        <p className="sd-secret-note" role="note">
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
        <button type="button" className="btn" disabled={!value || busy || !changeable || !known} onClick={() => void save()}>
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
const CODE_LINES = { javascript: 14, graphql: 6, json: 3 } as const;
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
const INDENT_KEYS = api.platform === 'darwin' ? '⌘] and ⌘[' : 'Ctrl+] and Ctrl+[';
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
/** A value in an entry as text: a picture by its address, formatted text by its words and size, a list's rows (`rows`) by their cells, anything else as written. */
function shown(v: unknown, rows = false): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v);
  if (v && typeof v === 'object' && '$image' in v) return String((v as { $image?: { url?: unknown } }).$image?.url ?? '');
  // A list field's rows: each by its cells' words and pictures.
  if (rows && Array.isArray(v) && v.length)
    return `${v
      .map((r) =>
        r && typeof r === 'object'
          ? Object.entries(r)
              .flatMap(([k, c]) => (k === 'id' || isEmpty(c) ? [] : [shown(c)]))
              .join(', ') || 'Empty'
          : shown(r)
      )
      .join(' · ')} (${v.length} ${v.length === 1 ? 'row' : 'rows'})`;
  if (Array.isArray(v))
    return v.length && typeof v[0] === 'object'
      ? `${richWords(v)} (formatted, ${v.length} ${v.length === 1 ? 'block' : 'blocks'})`
      : v.join(', ');
  return JSON.stringify(v);
}
const imageOf = (v: unknown) =>
  v && typeof v === 'object' && '$image' in v ? ((v as { $image?: { url?: unknown; alt?: unknown } }).$image ?? {}) : {};
/** Each detail an entry has, in the form's order and words: how to read it from an entry, and the mapping key it is read by. */
const ENTRY_DETAILS: ReadonlyArray<{ key: string; label: string; from: string; get: (e: Record<string, unknown>) => unknown }> = [
  ...(['externalId', 'title', 'slug', 'publishedAt', 'updatedAt', 'draft', 'author', 'excerpt'] as const).map((k) => ({
    key: k,
    label: MAPPED_DETAILS.find((d) => d.key === k)!.label,
    from: k,
    get: (e: Record<string, unknown>) => e[k]
  })),
  { key: 'featuredImage', label: 'Featured image', from: 'featuredImageUrl', get: (e) => imageOf(e.featuredImage).url },
  { key: 'featuredImageAlt', label: 'Featured image alt text', from: 'featuredImageAlt', get: (e) => imageOf(e.featuredImage).alt },
  { key: 'body', label: 'Text', from: 'body', get: (e) => e.body },
  ...(
    [
      ['seoTitle', 'title'],
      ['description', 'description'],
      ['canonical', 'canonical'],
      ['noindex', 'noindex']
    ] as const
  ).map(([k, own]) => ({
    key: k,
    label: MAPPED_DETAILS.find((d) => d.key === k)!.label,
    from: k,
    // Hidden from search engines only when it says so: a shown row says "No" otherwise (see EntryTable).
    get: (e: Record<string, unknown>) => {
      const v = e.seo && typeof e.seo === 'object' ? (e.seo as Record<string, unknown>)[own] : undefined;
      return own === 'noindex' ? (v === true ? true : undefined) : v;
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

/** How many details this one entry leaves empty that the sample's empty-field group does not already name. */
function emptiesIn(
  entry: unknown,
  paths: Record<string, string> | undefined,
  fields: [string, unknown][],
  named: ReadonlySet<string>,
  given: ReadonlySet<string>,
  routed: boolean
): number {
  const e = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
  const values = (e.values && typeof e.values === 'object' ? e.values : {}) as Record<string, unknown>;
  // Not being hidden from search engines is an answer, never an empty detail.
  const details = detailsOf(routed).filter((d) => d.key !== 'noindex' && (paths?.[d.from] || given.has(d.key)) && isEmpty(d.get(e))).length;
  return details + fields.filter(([name, f]) => !named.has(name) && !unsynced(f) && isEmpty(values[name])).length;
}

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

/** A fold's summary: what it holds, then how many of its details are empty, said with a glyph and words. */
const FoldHead = ({ title, name, empty, more }: { title: string; name?: string; empty: number; more?: boolean }) => (
  <>
    {title}
    {name && <span className="sd-fold-name">{name}</span>}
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
  routed
}: {
  routed: boolean;
  entry: unknown;
  paths?: Record<string, string>;
  given: ReadonlySet<string>;
  named: ReadonlySet<string>;
  fields: [string, { label: string; type?: string }][];
  groupings: Groupings;
  caption: string;
}) {
  const e = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
  const values = (e.values && typeof e.values === 'object' ? e.values : {}) as Record<string, unknown>;
  const terms = (e.terms && typeof e.terms === 'object' ? e.terms : {}) as Record<string, unknown>;
  const rows = [
    // Whether search engines may list it is said either way once it is read: not hidden is an answer too.
    ...detailsOf(routed)
      .filter((d) => given.has(d.key) || paths?.[d.from])
      .map((d) => ({ key: d.key, label: d.label, from: paths?.[d.from], value: d.key === 'noindex' ? (d.get(e) ?? false) : d.get(e) })),
    ...fields.map(([name, f]) => ({
      key: `values.${name}`,
      label: f.label,
      from: paths?.[`values.${name}`],
      value: values[name],
      shared: named.has(name),
      never: unsynced(f),
      rows: f.type === 'list'
    })),
    // A grouping's terms by their names, for each grouping read or given: an entry filed under none is not missing one.
    ...groupings
      .filter(([tax]) => paths?.[`terms.${tax}`] || given.has(`terms.${tax}`))
      .map(([tax, g]) => ({
        key: `terms.${tax}`,
        label: g.label,
        from: paths?.[`terms.${tax}`],
        value: Array.isArray(terms[tax])
          ? (terms[tax] as unknown[]).map((id) => (typeof id === 'string' && Object.hasOwn(g.terms, id) ? g.terms[id].label : String(id)))
          : undefined,
        shared: true
      }))
  ];
  return (
    <table className="sd-entry">
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Detail</th>
          {paths && <th scope="col">Read from</th>}
          <th scope="col">Value</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const text = isEmpty(r.value) ? '' : shown(r.value, 'rows' in r && r.rows === true);
          return (
            <tr key={r.key}>
              <th scope="row">{r.label}</th>
              {paths && (
                <td className="sd-entry-from">{r.from ? <code>{r.from}</code> : <span className="sd-entry-none">Not read</span>}</td>
              )}
              <td className="sd-entry-value">
                {text ? (
                  text
                ) : 'never' in r && r.never ? (
                  <span className="sd-entry-none">Not synced</span>
                ) : 'shared' in r && r.shared ? (
                  <span className="sd-entry-none">Empty</span>
                ) : (
                  // Empty in this entry alone: what its fold head counts.
                  <span className="sd-entry-none only">
                    <TriangleAlert aria-hidden="true" />
                    Empty
                  </span>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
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
  onChange
}: {
  uid: string;
  name: string;
  field: ListFieldSchema;
  mapping: Record<string, string>;
  onChange: (m: Record<string, string>) => void;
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
    <Field key={key} label={label} controlId={`${uid}-map-${key}`} {...(hint ? { hint } : {})}>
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

/** A record as the source sent it: scrolled by itself, and reached by Tab so it can be scrolled from the keyboard. */
const Raw = ({ value, label }: { value: unknown; label: string }) => (
  <pre className="sd-raw" tabIndex={0} role="region" aria-label={label}>
    {json(value)}
  </pre>
);
/** How a scroll the dialog makes moves: at once when the person asks for less motion. */
const scrollBehavior = (): ScrollBehavior => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
/** Each required setting as the footer asks for it, by the words the form labels it with. */
const REQUIRED_WORDS: Record<string, (adapter: SourceForm['adapter']) => string> = {
  url: (a) => (a === 'strapi' || a === 'wordpress' ? 'the site address' : 'the address'),
  graphql: () => 'the query',
  groq: () => 'the query',
  spaceId: () => 'the space ID',
  contentType: () => 'the content type ID',
  projectId: () => 'the project ID',
  dataset: () => 'the dataset',
  resource: (a) => (a === 'strapi' ? 'the collection’s API name' : 'the type of post')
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
 * What a conversion script gives back, for `collection`: its entry details, its custom fields by the exact keys
 * `values` names them by (with their labels and kinds, a list's cells, a choice's options), its groupings by the keys
 * `terms` names them by (with their terms' IDs), and the helpers convert and fetchAll are given.
 */
function ScriptReference({ collection }: { collection: CollectionDoc }) {
  const fields = converterFields(collection);
  const groupings = converterGroupings(collection);
  const details = [
    'externalId',
    'title',
    'slug',
    'publishedAt',
    'updatedAt',
    'draft',
    'author',
    'excerpt',
    'featuredImage',
    'seo',
    ...(collection.hasBody !== false ? ['body'] : [])
  ];
  return (
    <Disclosure className="sd-script-ref" summary="Keys and helpers the script can use" testId="source-script-reference">
      <div className="sd-script-ref-body">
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
            <code>helpers.date(value)</code> makes a date YYYY-MM-DD.
          </li>
          <li>
            <code>helpers.richText.fromText</code>, <code>fromHtml</code>, <code>fromMarkdown</code>, <code>fromContentful</code>,{' '}
            <code>fromPortableText</code> and <code>fromStrapiBlocks</code> make rich text.
          </li>
          <li>
            <code>export async function fetchAll(helpers)</code> reads the records itself, for several addresses joined or pages the
            settings above can’t follow: it returns the records convert gets, and its helpers add{' '}
            <code>helpers.fetchJson(url, {'{ method, headers, query, body }'})</code>, which asks the source’s own server.
          </li>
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
  const [sample, setSample] = useState<{
    key: string;
    shape: SourceForm['shape'];
    where: string;
    asked: string;
    paths?: Record<string, string>;
    result: SourceSampleResult;
  } | null>(null);
  /** What the source sent at the last Test that passed: kept to read beside a script that then stops on a record. */
  /** The records as the source sent them at the last Test that read any: that Test's result (`of`) and how it read them. */
  const [lastRaw, setLastRaw] = useState<{
    raw: unknown[];
    where: string;
    of: SourceSampleResult;
    passed: boolean;
    shape: SourceForm['shape'];
    converter: string;
  } | null>(null);
  /** The last Test stopped inside the script: those records stay on show while it is fixed, until a Test passes. */
  const [checkAgainst, setCheckAgainst] = useState(false);
  /** The address was left (or the footer sent the person to it): what is wrong with it shows at it from then on, not while it is first typed. */
  const [addressLeft, setAddressLeft] = useState(false);
  const recordsHead = useRef<HTMLHeadingElement>(null);
  const replyHead = useRef<HTMLHeadingElement>(null);
  const scriptHandle = useRef<ScriptHandle | null>(null);
  const variablesIssue = useMemo(() => variablesProblem(form?.variables ?? ''), [form?.variables]);
  const queryHandle = useRef<ScriptHandle | null>(null);
  const variablesHandle = useRef<ScriptHandle | null>(null);
  const sampleRef = useRef<HTMLElement>(null);
  const sampleHead = useRef<HTMLHeadingElement>(null);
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
  // A kind this version cannot read is never shown as another, nor saved as one.
  const unknownKind = !!existing && !isBuiltInAdapter(existing.adapter);
  // What a Test read also depends on: the secrets' values (each save of one counts), and the collection's fields and
  // groupings (a record's terms are matched to its terms).
  const key =
    typeof draft === 'string' || !draft || unknownKind
      ? null
      : JSON.stringify([draft, secretsRead, collection.settings.fields, collection.settings.taxonomies]);
  const tested = sample && sample.key === key && sample.result.ok;
  /** The last Test was of the settings as they are now. */
  const current = !!sample && sample.key === key;
  const secretNames =
    typeof draft === 'object' && draft ? (lastSecrets.current = draftSecretNames(draft).filter(isSecretName)) : lastSecrets.current;
  const missingSecrets = secretNames.filter((n) => !saved.includes(n));
  /** The first required setting left empty, by its form key: a Test would only fail without it. */
  const missingSetting = spec.required.find((k) => Object.hasOwn(form, k) && !String(form[k as keyof SourceForm] ?? '').trim());
  /** What is wrong with the address given, said at its field: a Test would be refused before it asked anything. */
  const unusableAddress = addressProblem(form);
  /** Takes the person to the control a prerequisite names. */
  const goTo = (id: string) => {
    const el = document.getElementById(id);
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
    ask(`${uid}-token`, 'Give the access token a name')
  ) : missingSecrets.length ? (
    <>
      {/* A secret sharing a variable it cannot sign in with: its value is the variable's, or it keeps a copy of its own. */}
      <button
        type="button"
        className="link-btn"
        onClick={() =>
          goTo(`${uid}-secret-${missingSecrets[0]}${links.links[missingSecrets[0]] && links.variables === null ? ':copy' : ''}`)
        }
      >
        {links.links[missingSecrets[0]]
          ? `Give the secret ${missingSecrets[0]} a value it can sign in with`
          : `Keep the secret ${missingSecrets[0]} on this computer`}
      </button>{' '}
      to test the settings.
    </>
  ) : null;
  const defaults = effectiveMapping(form.adapter, undefined);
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
        onChange={(e) => set({ [k]: e.target.value } as Partial<SourceForm>)}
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
                  <button type="button" className="link-btn" onClick={() => handle.current?.goTo(problem.line!)}>
                    Line {problem.line}
                  </button>
                  {': '}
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
      const p = (form.mapping[d.key] ?? '').trim() || defaults[d.key];
      if (typeof p === 'string' && p) out[d.key] = p;
    }
    for (const [name] of fields) {
      const given = defaults.values?.[name];
      const p = (form.mapping[`values.${name}`] ?? '').trim() || (typeof given === 'string' ? given : '');
      if (p) out[`values.${name}`] = p;
    }
    for (const [tax] of groupings) {
      const p = (form.mapping[`terms.${tax}`] ?? '').trim();
      if (p) out[`terms.${tax}`] = p;
    }
    return out;
  };

  const test = async () => {
    if (typeof draft !== 'object' || !draft || busy) return;
    setBusy('test');
    const tested = key;
    const result = await api.project.testSource(draft, opening).catch((e: Error) => ({ ok: false as const, message: e.message }));
    setBusy(null);
    setSample({
      key: tested ?? '',
      shape: form.shape,
      where: whereOf(form, secretsRead),
      asked: askedOf(form, secretsRead),
      ...(form.shape === 'mapping' ? { paths: pathsNow() } : {}),
      result
    });
    // A Test that failed once the source answered still has its records to show: what the mapping or the script must
    // read. One that failed before then keeps the records an earlier Test read.
    const raw = 'raw' in result ? result.raw : undefined;
    if (raw)
      setLastRaw({ raw, where: whereOf(form, secretsRead), of: result, passed: result.ok, shape: form.shape, converter: form.converter });
    // Kept through repair attempts (a slip while fixing it included), replaced by the next pass.
    const stopped = !result.ok && form.shape === 'converter' && !!scriptProblems(result.message)?.some((p) => p.ran);
    setCheckAgainst((was) => (result.ok ? false : stopped || was));
    // The Test button was disabled while it ran, which dropped keyboard focus: it goes to the sample a pass shows, or
    // back to Test after a failure, so Tab carries on from where the person was.
    const lost = !document.activeElement || document.activeElement === document.body || document.activeElement === testButton.current;
    if (lost) requestAnimationFrame(() => (result.ok ? sampleHead.current?.focus({ preventScroll: true }) : testButton.current?.focus()));
  };
  const save = async () => {
    if (typeof draft !== 'object' || !draft || !tested || busy) return;
    setBusy('save');
    const r = await api.project.saveSource(draft, opening, base).catch((e: Error) => ({ ok: false as const, message: e.message }));
    setBusy(null);
    if (!r.ok) {
      // The Test a save runs first may have failed on what the source sends now: those records are shown, as a Test's are.
      const raw = 'raw' in r ? r.raw : undefined;
      const result: SourceSampleResult = {
        ok: false,
        message: r.message,
        ...(raw ? { raw } : {}),
        ...('reply' in r && r.reply ? { reply: r.reply } : {})
      };
      if (raw)
        setLastRaw({ raw, where: whereOf(form, secretsRead), of: result, passed: false, shape: form.shape, converter: form.converter });
      // A script that stopped on them keeps them shown through its repair, as a Test's own failure does.
      if (form.shape === 'converter' && scriptProblems(r.message)?.some((p) => p.ran)) setCheckAgainst(true);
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
  };
  /** Closing keeps what was typed and not saved, to open on again; settings as they were opened leave nothing to keep. */
  const close = () => {
    if (busy) return;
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
  const gaps =
    sample?.result.ok && sample.result.records.length
      ? fields
          .filter(
            ([name, f]) =>
              !Object.hasOwn(UNSYNCED_FIELDS, f.type) &&
              sample.result.ok &&
              sample.result.records.every((r) => isEmpty((r as { values?: Record<string, unknown> })?.values?.[name]))
          )
          .map(([name, f]) => {
            const path = sample.paths?.[`values.${name}`] ?? '';
            const raw = sample.result.ok ? sample.result.raw : [];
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
            const same =
              sample.shape === 'mapping' && form.shape === 'mapping' && sample.where === whereOf(form, secretsRead) && now === path;
            const suggestion = same
              ? filled.find((k) => k !== path && like.includes(k.toLowerCase().replace(/[^a-z0-9]/g, '')))
              : undefined;
            return { name, label: f.label, path, suggestion };
          })
      : [];
  const named = new Set(gaps.map((g) => g.name));
  const routed = collection.settings.pages?.detail !== false;
  const given = givenDetails(sample?.result.ok ? sample.result.records : [], routed);
  /** The sample's repairs act on the form only while it reads records the way the sample did. */
  const repairable = !!sample && sample.shape === form.shape;
  /** The script's problems, while the failed Test is of the settings as they are now. */
  const problems = sample && current && !sample.result.ok && sample.shape === 'converter' ? scriptProblems(sample.result.message) : null;
  const problemLine = problems?.find((p) => p.line)?.line;
  /** The records shown are those the failed Test itself read, rather than an earlier one's. */
  const freshRecords = !!sample && !!lastRaw && lastRaw.of === sample.result;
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
  const showRecords =
    !!sample && !sample.result.ok && !!lastRaw?.raw.length && (freshRecords || (checkAgainst && form.shape === 'converter'));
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
  const showScript = (line?: number) => {
    if (line) scriptHandle.current?.goTo(line);
    else scriptHandle.current?.focus();
  };

  // Where the Test stands, said in the footer beside its button: seen at any scroll position.
  const failed = !!sample && current && !sample.result.ok;
  const status: ReactNode =
    busy === 'test' ? (
      <span className="muted">Reading the source…</span>
    ) : busy === 'save' ? (
      <span className="muted">Testing again and saving…</span>
    ) : prerequisite ? (
      <span className="muted">{prerequisite}</span>
    ) : typeof draft === 'string' ? (
      <span className="field-error">{draft}</span>
    ) : problems ? (
      // The script's own problem is said under the script; the footer says where, and takes the person there.
      <span className="field-error">
        {problemLine ? `The script failed on line ${problemLine}: ` : 'The script failed: '}
        {(problems.find((p) => p.line === problemLine) ?? problems[0])?.text}{' '}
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
        ) : null}
      </span>
    ) : sample && current && sample.result.ok ? (
      <span className="sd-status-ok">
        <span className="badge green">
          <Check aria-hidden="true" />
          Test passed
        </span>
        <span>
          {sample.result.total} {sample.result.total === 1 ? 'record' : 'records'} read.{' '}
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              sampleRef.current?.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
              sampleHead.current?.focus({ preventScroll: true });
            }}
          >
            Show the sample
          </button>
        </span>
      </span>
    ) : sample ? (
      <span className="muted">The settings changed since the last test. Test them again to save them.</span>
    ) : (
      <span className="muted">Test these settings to save them.</span>
    );

  const method = (
    <ChoiceField<'GET' | 'POST'>
      label="Asked with"
      hint={
        form.method === 'GET'
          ? 'GET reads an address, as most APIs expect.'
          : 'POST sends a JSON body with each request, as some search APIs expect.'
      }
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

  return (
    <Modal
      wide
      title={existing ? `${existing.name}: source settings` : `Connect ${collection.settings.name} to an external source`}
      icon={<Plug aria-hidden="true" />}
      onClose={close}
      busy={busy !== null}
      dismissOnBackdrop={false}
      footer={
        <>
          {/* A failure is said at once; everything else waits its turn. */}
          <div className="sd-status grow" aria-live={failed ? 'assertive' : 'polite'} data-testid="source-status">
            {status}
          </div>
          <button className="btn" onClick={close} disabled={busy !== null}>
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
        <p className="sd-intro">Its entries are read from the source and are read-only here. Nothing is ever sent back to it.</p>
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

        <Part title="Where the records are">
          {form.adapter === 'rest' && (
            <>
              {text('url', 'Address', ADDRESS_EXAMPLES.rest)}
              {method}
              {form.method === 'POST' && area('body', 'JSON sent', '{ "query": "…" }', 3)}
              {headers}
              <Pairs
                label="Query parameters"
                addLabel="Add a parameter"
                rows={form.query}
                onChange={(query) => set({ query })}
                namePlaceholder="status"
                valuePlaceholder="published"
                hint={form.query.length ? 'Added to the address as ?name=value.' : undefined}
              />
              {text(
                'itemsPath',
                'Where the records are in a reply',
                'data.items',
                'The path to the list, such as data.items. Leave empty when the reply is the list.'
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
            </>
          )}
          {form.adapter === 'graphql' && (
            <>
              {text('url', 'Address', ADDRESS_EXAMPLES.graphql)}
              {headers}
              {code(
                'graphql',
                'Query',
                'graphql',
                queryHandle,
                'query { people { id name } }',
                'The GraphQL query that asks for the records.'
              )}
              {code('variables', 'Variables (JSON)', 'json', variablesHandle, '{ "first": 100 }', undefined, variablesIssue)}
              {text(
                'operationName',
                'Operation to run',
                'AllPeople',
                'Leave empty when the query has one operation. With several, the name of the one that reads the records.'
              )}
              {text('itemsPath', 'Where the records are in a reply', 'data.people', 'Leave empty to read the first list under data.')}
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
            </>
          )}
          {form.adapter === 'contentful' && (
            <div className="sd-row sd-row-3">
              {text('spaceId', 'Space ID', undefined, 'In Contentful under Settings → General settings.')}
              {text('environment', 'Environment', 'master')}
              {text('contentType', 'Content type ID', 'teamMember', 'Shown beside the content type’s name.')}
            </div>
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
          {(form.adapter === 'strapi' || form.adapter === 'wordpress') && (
            <div className="sd-row">
              {text('url', 'Site address', ADDRESS_EXAMPLES[form.adapter])}
              {form.adapter === 'strapi'
                ? text('resource', 'Collection’s API name', 'articles', 'The plural name in its address: /api/articles is articles.')
                : text('resource', 'Type of post', 'posts', 'posts, pages, or a custom post type’s REST name.')}
            </div>
          )}
        </Part>

        {(Object.hasOwn(spec.credentials, 'token') || secretNames.length > 0) && (
          <Part
            title="Signing in"
            hint="Tokens and passwords are kept on this computer for this project’s folder, never in the project. A copy of the project in another folder keeps its own."
          >
            {Object.hasOwn(spec.credentials, 'token') && (
              <Field
                label={`Access token’s name${spec.credentials.token === 'optional' ? ' (optional)' : ''}`}
                controlId={`${uid}-token`}
                hint={
                  spec.credentials.token === 'optional'
                    ? 'Leave it empty for a public source. Otherwise give the token any name, such as cms-token; its value is asked for below.'
                    : 'Any name, such as cms-token: its value is asked for below.'
                }
              >
                <input
                  id={`${uid}-token`}
                  className="input"
                  placeholder="cms-token"
                  value={form.token}
                  onChange={(e) => set({ token: e.target.value })}
                />
              </Field>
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
              <p className="sd-part-hint">
                For each detail, the name it has in a record, such as <code>name</code> or <code>author.name</code>. Leave a box empty to
                use the default shown in it.
              </p>
              <div className="sd-map" role="group" aria-label="Where each detail is read from">
                {MAPPED_DETAILS.filter((d) => !d.seo && (d.key !== 'body' || collection.settings.hasBody !== false)).map((d) => (
                  <Field key={d.key} label={d.label} controlId={`${uid}-map-${d.key}`}>
                    <input
                      id={`${uid}-map-${d.key}`}
                      className="input"
                      placeholder={defaults[d.key] ?? 'Not read'}
                      value={form.mapping[d.key] ?? ''}
                      onChange={(e) => set({ mapping: { ...form.mapping, [d.key]: e.target.value } })}
                    />
                  </Field>
                ))}
                {collection.settings.hasBody !== false && (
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
                )}
              </div>
              <h4 className="sd-subhead">Search settings</h4>
              <div className="sd-map" role="group" aria-label="Where each search setting is read from">
                {MAPPED_DETAILS.filter((d) => d.seo).map((d) => (
                  <Field key={d.key} label={d.label} controlId={`${uid}-map-${d.key}`}>
                    <input
                      id={`${uid}-map-${d.key}`}
                      className="input"
                      placeholder="Not read"
                      value={form.mapping[d.key] ?? ''}
                      onChange={(e) => set({ mapping: { ...form.mapping, [d.key]: e.target.value } })}
                    />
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
                      <Field key={tax} label={g.label} controlId={`${uid}-map-terms-${tax}`}>
                        <input
                          id={`${uid}-map-terms-${tax}`}
                          className="input"
                          placeholder="Not read"
                          value={form.mapping[`terms.${tax}`] ?? ''}
                          onChange={(e) => set({ mapping: { ...form.mapping, [`terms.${tax}`]: e.target.value } })}
                        />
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
                          />
                        );
                      // A kind a sync never fills is said before anything is typed; a path saved for it (the field's kind
                      // changed since) stays editable, so it can be cleared.
                      return (
                        <Field
                          key={name}
                          label={f.label}
                          controlId={`${uid}-map-values-${name}`}
                          {...(why ? (path.trim() ? { error: `${why} Clear it.` } : { hint: why }) : {})}
                        >
                          <input
                            id={`${uid}-map-values-${name}`}
                            className="input"
                            placeholder={why ? 'Not synced' : 'Not read'}
                            // Read-only rather than disabled: still reached by Tab, so what it says beside it is heard.
                            readOnly={!!why && !path.trim()}
                            value={path}
                            onChange={(e) => set({ mapping: { ...form.mapping, [`values.${name}`]: e.target.value } })}
                          />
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
              <div className="field-label" id={`${uid}-script-label`} onClick={() => scriptHandle.current?.focus()}>
                Conversion script (JavaScript)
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
                <div className="field-error sd-script-error" id={`${uid}-script-error`}>
                  {problems.map((p, i) => (
                    <span className="sd-script-problem" key={i}>
                      {p.line ? (
                        <button type="button" className="link-btn" onClick={() => scriptHandle.current?.goTo(p.line!)}>
                          Line {p.line}
                        </button>
                      ) : null}
                      {p.line ? ': ' : ''}
                      {p.text}
                    </span>
                  ))}
                  {showRecords && (
                    <span>
                      <button type="button" className="link-btn sd-records-link" onClick={seeRecords}>
                        {recordsLink}
                      </button>
                    </span>
                  )}
                </div>
              )}
              <div className="field-hint" id={`${uid}-script-hint`}>
                Saved beside the project as converter.mjs. It receives the records the source sent and returns the entries to sync. Tab
                moves on to the next setting; {INDENT_KEYS} indent the lines the cursor is on.
              </div>
              <ScriptReference collection={collection.settings} />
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
          <Field label="When the source no longer has a record" controlId={`${uid}-removal`} hint={REMOVALS[form.removal].hint}>
            <select
              id={`${uid}-removal`}
              className="select"
              value={form.removal}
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
          // A script that stopped on a record is fixed by reading the records: those the last passing Test read.
          <section className="sd-part sd-sample stale" aria-labelledby={`${uid}-sample`} data-testid="source-sample-last">
            <div className="sd-sample-head">
              <h3 id={`${uid}-sample`} ref={recordsHead} tabIndex={-1}>
                {form.shape === 'converter' ? 'Records to check the script against' : 'Records the source sent'}
              </h3>
              {form.shape === 'converter' && (
                <button type="button" className="link-btn" onClick={() => scriptHandle.current?.focus()}>
                  Back to the script
                </button>
              )}
            </div>
            <p className="sd-sample-stale">
              <TriangleAlert aria-hidden="true" />
              <span>
                {freshRecords
                  ? `The first ${lastRaw.raw.length === 1 ? 'record' : `${lastRaw.raw.length} records`} the source sent at this test, each open, before they were refused. Read each detail from the names they have.`
                  : `What the source sent at ${lastRaw.passed ? 'the last test that passed' : 'an earlier test'}, each open. The record the script stopped on may not be among them.`}
                {recordsMoved && ' They were read with earlier settings for the source.'}
              </span>
            </p>
            <div className="sd-records">
              {lastRaw.raw.map((raw, i) => (
                <Fold key={i} open summary={<FoldHead title={`Record ${i + 1}`} empty={0} />}>
                  <Raw value={raw} label={`Record ${i + 1} as the source sent it`} />
                </Fold>
              ))}
            </div>
          </section>
        )}
        {reply && (
          // A reply with no list of records where the settings say: where they are is read from the reply itself.
          <section className="sd-part sd-sample stale" aria-labelledby={`${uid}-reply`} data-testid="source-reply">
            <h3 id={`${uid}-reply`} ref={replyHead} tabIndex={-1}>
              Reply from the source
            </h3>
            <p className="sd-sample-stale">
              <TriangleAlert aria-hidden="true" />
              <span>
                The source answered, but its records are not where the settings say.{' '}
                {reply.clipped ? 'Its reply is shortened here.' : 'Here is its reply.'}
                {!current && ' It is from the previous test: the settings have changed since.'}
              </span>
            </p>
            {replyPaths.length ? (
              <div className="sd-reply-paths">
                <span className="field-hint">Lists of records in this reply:</span>
                <ul>
                  {replyPaths.map((path) => (
                    <li key={path}>
                      {path ? <code className="sd-reply-path">{path}</code> : <span>The reply itself (an empty path)</span>}
                      {pathsApply &&
                        (form.itemsPath.trim() === path ? (
                          <span className="muted">In use</span>
                        ) : (
                          <button
                            type="button"
                            className="link-btn"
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
              <p className="field-hint">No list of records was found in it.</p>
            )}
            <Raw value={reply.value} label="The reply from the source, shortened" />
          </section>
        )}
        {sample?.result.ok && (
          <section
            className={`sd-part sd-sample${current ? '' : ' stale'}`}
            ref={sampleRef}
            aria-labelledby={`${uid}-sample`}
            data-testid="source-sample"
          >
            <h3 id={`${uid}-sample`} ref={sampleHead} tabIndex={-1}>
              Sample
            </h3>
            {!current && (
              <p className="sd-sample-stale">
                <TriangleAlert aria-hidden="true" />
                <span>
                  From the previous test: the settings have changed since.{' '}
                  <button
                    type="button"
                    className="link-btn"
                    disabled={typeof draft !== 'object' || !draft || !!prerequisite || unknownKind}
                    onClick={() => void test()}
                  >
                    Test them again
                  </button>
                </span>
              </p>
            )}
            {/* What was read, then what a sync would do with it: figures first, so they are taken in at a glance. */}
            <div className="sd-sample-counts">
              <span className="sd-count-read">
                {sample.result.total} {sample.result.total === 1 ? 'record' : 'records'} read
              </span>
              <span className="sd-count-sep" aria-hidden="true" />
              <ul aria-label="What a sync would do">
                {(
                  [
                    [sample.result.created, 'to add'],
                    [sample.result.updated, 'to change'],
                    [sample.result.unchanged, 'unchanged'],
                    ...(sample.result.unpublished ? ([[sample.result.unpublished, 'to make drafts']] as const) : []),
                    ...(sample.result.removed ? ([[sample.result.removed, 'to delete']] as const) : [])
                  ] as const
                ).map(([n, what]) => (
                  <li key={what} className={n ? undefined : 'zero'}>
                    <strong>{n}</strong> {what}
                  </li>
                ))}
              </ul>
            </div>
            {sample.result.raw.length < sample.result.total && (
              <p className="sd-part-hint sd-sample-first">
                The first {sample.result.raw.length} are shown below; the counts are for all {sample.result.total}.
              </p>
            )}
            {sample.result.total === 0 && (
              <p className="sd-part-hint">The source has no records, so nothing shows these settings make entries it can hold.</p>
            )}
            {sample.result.droppedLinks && (
              <p className="sd-sample-note">
                <TriangleAlert aria-hidden="true" />
                <span>{droppedLinksText(sample.result.droppedLinks)}</span>
              </p>
            )}
            {gaps.length > 0 && (
              <div className="sd-gaps" role="group" aria-labelledby={`${uid}-gaps`}>
                <p className="sd-gaps-head" id={`${uid}-gaps`}>
                  <TriangleAlert aria-hidden="true" />
                  {gaps.length === 1 ? 'A field is' : `${gaps.length} fields are`} empty in{' '}
                  {sample.shape === 'converter'
                    ? `all ${sample.result.records.length} sampled ${sample.result.records.length === 1 ? 'entry' : 'entries'}`
                    : sample.result.records.length < sample.result.total
                      ? `these ${sample.result.records.length} records`
                      : 'every record'}
                </p>
                <ul>
                  {gaps.map((g) => (
                    <li key={g.name}>
                      <span className="sd-gap-name">{g.label}</span>
                      <span className="sd-gap-why">
                        {sample.shape === 'converter' ? (
                          <>The script gave it no value in any of them.</>
                        ) : g.path ? (
                          <>
                            No sampled record had a value at <code>{g.path}</code>.
                          </>
                        ) : (
                          <>It isn’t read from the records.</>
                        )}
                      </span>
                      {!repairable ? (
                        <span />
                      ) : g.suggestion ? (
                        <button
                          type="button"
                          className="link-btn sd-gap-fix"
                          onClick={() => {
                            set({ mapping: { ...form.mapping, [`values.${g.name}`]: g.suggestion! } });
                            // The warning goes with the change: Test takes focus, to check it.
                            requestAnimationFrame(() => testButton.current?.focus());
                          }}
                        >
                          Read it from <code>{g.suggestion}</code>
                          <span className="sr-only">, for {g.label}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="link-btn sd-gap-fix"
                          onClick={() => (sample.shape === 'converter' ? showScript() : goTo(`${uid}-map-values-${g.name}`))}
                        >
                          {sample.shape === 'converter' ? 'Edit the script' : 'Say where it is'}
                          <span className="sr-only">, for {g.label}</span>
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {sample.shape === 'mapping' ? (
              // Each record beside the entry it became, detail by detail, with the key each detail was read from.
              <div className="sd-records">
                {sample.result.raw.map((raw, i) => {
                  const entry = sample.result.ok ? sample.result.records[i] : undefined;
                  const name = entryTitle(entry);
                  return (
                    <Fold
                      key={i}
                      open={i === 0}
                      summary={
                        <FoldHead
                          title={`Record ${i + 1}`}
                          name={name}
                          empty={emptiesIn(entry, sample.paths, fields, named, given, routed)}
                          more={named.size > 0}
                        />
                      }
                    >
                      <div className="sd-record">
                        <div className="sd-record-side">
                          <p className="sd-record-head">As the source sent it</p>
                          <Raw value={raw} label={`Record ${i + 1} as the source sent it`} />
                        </div>
                        <div className="sd-record-side">
                          <p className="sd-record-head">As an entry</p>
                          <EntryTable
                            routed={routed}
                            entry={entry}
                            paths={sample.paths ?? {}}
                            given={given}
                            named={named}
                            fields={fields}
                            groupings={groupings}
                            caption={`Record ${i + 1} as an entry`}
                          />
                        </div>
                      </div>
                    </Fold>
                  );
                })}
              </div>
            ) : (
              // A script may leave records out or reorder them: what it gave and what it was given, each in its own order.
              <div className="sd-record sd-converted">
                <div className="sd-record-side">
                  <p className="sd-record-head">
                    What the source sent <span className="sd-record-count">{sample.result.raw.length}</span>
                  </p>
                  {sample.result.raw.map((raw, i) => (
                    <Fold key={i} open={i === 0} summary={<>Record {i + 1}</>}>
                      <Raw value={raw} label={`Record ${i + 1} as the source sent it`} />
                    </Fold>
                  ))}
                </div>
                <div className="sd-record-side">
                  <p className="sd-record-head">
                    What the script gave <span className="sd-record-count">{sample.result.records.length}</span>
                  </p>
                  {sample.result.records.map((entry, i) => (
                    <Fold
                      key={i}
                      open={i === 0}
                      summary={
                        <FoldHead
                          title={`Entry ${i + 1}`}
                          name={entryTitle(entry)}
                          empty={emptiesIn(entry, undefined, fields, named, given, routed)}
                          more={named.size > 0}
                        />
                      }
                    >
                      <EntryTable
                        routed={routed}
                        entry={entry}
                        given={given}
                        named={named}
                        fields={fields}
                        groupings={groupings}
                        caption={`Entry ${i + 1}`}
                      />
                    </Fold>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}
      </fieldset>
    </Modal>
  );
}
