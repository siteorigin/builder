import '../panels/SourceModal.css';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type MutableRefObject } from 'react';
import { createPortal } from 'react-dom';
import { Annotation, Compartment, EditorState, RangeSetBuilder } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  closeHoverTooltips,
  hasHoverTooltips,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  type DecorationSet,
  type ViewUpdate
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory, selectAll, simplifySelection } from '@codemirror/commands';
import { bracketMatching, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { forceLinting, linter, lintGutter, type Diagnostic } from '@codemirror/lint';
import { closeSearchPanel, getSearchQuery, searchPanelOpen } from '@codemirror/search';
import { closeCompletion, completionStatus, startCompletion } from '@codemirror/autocomplete';
import { svelte } from '@replit/codemirror-lang-svelte';
import { javascript } from '@codemirror/lang-javascript';
import { css } from '@codemirror/lang-css';
import type { Extension, Text as DocText } from '@codemirror/state';
import { missingPackageOf, type CodeLanguage } from '@shared/code-workspace';
import { MAX_CODE_INTEL_TEXT } from '@shared/code-intel';
import { CircleAlert, CircleCheck, Lock, MessageSquarePlus, TriangleAlert, WrapText } from 'lucide-react';
import type { CodePropsTaken, SourceManifest } from '@shared/api';
import { api, toast, useStore } from '../store';
import { addCodeToChat } from '../lib/chatCodeHandoff';
import type { CodeSelection } from '../lib/chatCode';
import { aiChatOffered } from '../lib/remote-session';
import { codeHighlight } from '../lib/code-highlight';
import { Spinner, useMenu } from './ui';
import { Tooltip } from './Tooltip';
import { codeIntel, dismissCodeIntel, dismissCompletion, editorCompletions, quietHover, type CodeIntelAsker } from './code-intel';
import { projectCompletions, type ProjectHints } from './project-completions';
import { useProjectIndex } from '../lib/project-index';
import { intelFindings } from '../lib/code-intel';
import { isImeComposing } from '../lib/ime';
import { codeReveal, external, heldSpots, positionAt, restoreSpots, revealAt, spotPosition, spotsLost, type CodeSpot } from './code-reveal';
import { FindBar, closeFind, findExtension, openFind, stepMatch, type FindPanel } from './code-search';

/** Severity glyphs for the gutter, drawn as masks so they take the theme's colour: a round mark for an error, a
 *  triangle for a warning, each with the exclamation knocked out. Shape, not hue, tells them apart. */
const glyph = (path: string) =>
  `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path fill-rule='evenodd' d='${path}'/></svg>`)}")`;
const ERROR_GLYPH = glyph(
  'M8 1a7 7 0 1 1 0 14A7 7 0 0 1 8 1Zm-.95 3.4h1.9l-.32 5.1H7.37l-.32-5.1ZM8 10.55a1.05 1.05 0 1 1 0 2.1 1.05 1.05 0 0 1 0-2.1Z'
);
const WARNING_GLYPH = glyph(
  'M8 1.3c.42 0 .8.22 1.01.58l6.3 11.1c.44.78-.12 1.72-1.01 1.72H1.7c-.9 0-1.45-.94-1.01-1.72l6.3-11.1C7.2 1.52 7.58 1.3 8 1.3Zm-.88 4.1h1.76l-.28 4.6H7.4l-.28-4.6ZM8 10.95a1 1 0 1 1 0 2 1 1 0 0 1 0-2Z'
);
const mark = (image: string) => ({ maskImage: image, maskSize: 'contain', maskRepeat: 'no-repeat', maskPosition: 'center' });

const theme = EditorView.theme({
  '&': { height: '100%', fontSize: '12.5px', backgroundColor: 'var(--code-bg)', color: 'var(--text)' },
  '.cm-scroller': {
    fontFamily: 'var(--mono)',
    lineHeight: '1.65',
    scrollbarWidth: 'thin',
    scrollbarColor: 'var(--border-control) transparent'
  },
  '.cm-content': { padding: '8px 0' },
  // A wrapped line's continuation hangs past its own indent, so it never reads as a new, unnumbered line.
  '.cm-lineWrapping .cm-line': { paddingLeft: 'calc(6px + var(--wrap-indent, 4ch))', textIndent: 'calc(-1 * var(--wrap-indent, 4ch))' },
  '.cm-gutters': { backgroundColor: 'var(--code-bg)', color: 'var(--text-3)', border: 'none' },
  '.cm-lineNumbers .cm-gutterElement': { minWidth: '36px', padding: '0 4px 0 12px', fontVariantNumeric: 'tabular-nums' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--hover)' },
  '.cm-activeLineGutter': { color: 'var(--text)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-cursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': {
    backgroundColor: 'var(--code-selection) !important',
    boxShadow: 'inset 0 0 0 1px var(--border-control)'
  },
  '.cm-lintRange-error': {
    backgroundImage: 'none',
    textDecoration: 'underline wavy var(--red) 1.5px',
    textUnderlineOffset: '3px',
    textDecorationSkipInk: 'none'
  },
  '.cm-lintRange-warning': {
    backgroundImage: 'none',
    textDecoration: 'underline wavy var(--amber) 1.5px',
    textUnderlineOffset: '3px',
    textDecorationSkipInk: 'none'
  },
  // The finding being inspected gets the neutral band, not the library's yellow, so its tokens keep their contrast.
  '.cm-lintRange-active': { backgroundColor: 'var(--active)' },
  '.cm-lintPoint::after': { borderBottomColor: 'var(--red)' },
  '.cm-lintPoint-warning::after': { borderBottomColor: 'var(--amber)' },
  // Matching brackets take a neutral ring; an unmatched one the danger hue.
  '&.cm-focused .cm-matchingBracket': {
    backgroundColor: 'var(--active)',
    boxShadow: 'inset 0 0 0 1px var(--border-control)',
    borderRadius: '2px'
  },
  '&.cm-focused .cm-nonmatchingBracket': {
    backgroundColor: 'var(--red-soft)',
    boxShadow: 'inset 0 0 0 1px var(--red)',
    borderRadius: '2px'
  },
  '.cm-gutter-lint': { width: '18px' },
  '.cm-gutter-lint .cm-gutterElement': { padding: '0', display: 'flex', alignItems: 'center', justifyContent: 'center' },
  '.cm-lint-marker': { content: 'none', width: '12px', height: '12px' },
  '.cm-lint-marker-error': { content: 'none', backgroundColor: 'var(--red)', ...mark(ERROR_GLYPH) },
  '.cm-lint-marker-warning': { content: 'none', backgroundColor: 'var(--amber)', ...mark(WARNING_GLYPH) },
  '.cm-tooltip': {
    backgroundColor: 'var(--raised)',
    color: 'var(--text)',
    border: '1px solid var(--border-strong)',
    borderRadius: 'var(--r-md)',
    boxShadow: 'var(--shadow-md)',
    overflow: 'hidden'
  },
  '.cm-tooltip.cm-tooltip-lint': { maxWidth: '440px' },
  '.cm-diagnostic, .cm-diagnostic-error, .cm-diagnostic-warning': {
    borderLeft: 'none',
    marginLeft: 0,
    padding: '8px 12px',
    fontFamily: 'var(--font)',
    fontSize: '12px',
    lineHeight: '1.45'
  },
  '.cm-diagnostic + .cm-diagnostic': { borderTop: '1px solid var(--border)' },
  '.code-diag-kind::before': {
    content: '""',
    display: 'inline-block',
    width: '12px',
    height: '12px',
    marginRight: '6px',
    verticalAlign: '-2px',
    backgroundColor: 'currentColor'
  },
  '.code-diag-kind.error::before': mark(ERROR_GLYPH),
  '.code-diag-kind.warning::before': mark(WARNING_GLYPH),
  // Completions (#4628): the list in the code's own type, the details of the entry picked in a pane beside it, which
  // the tooltip's clipping would cut off.
  '.cm-tooltip.cm-tooltip-autocomplete': { overflow: 'visible' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--mono)', maxHeight: '16em', borderRadius: 'inherit' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '2px 10px 2px 6px', lineHeight: '1.5' },
  '&.cm-editor .cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--accent-soft)', color: 'var(--text)' },
  // Shown dimmed while it is asked for again: Enter and Tab do nothing until the new list comes.
  '&.cm-editor .cm-tooltip-autocomplete-disabled > ul > li[aria-selected]': { backgroundColor: 'var(--hover)' },
  '.cm-completionIcon': { width: '1.2em', paddingRight: '4px', opacity: '0.75' },
  // A variable that comes to a colour shows it (#4629), ringed so a pale one still reads on the list.
  '.cm-swatch': {
    display: 'inline-block',
    width: '10px',
    height: '10px',
    marginRight: '6px',
    verticalAlign: '-1px',
    borderRadius: '2px',
    background: 'var(--swatch)',
    boxShadow: 'inset 0 0 0 1px var(--border-strong)'
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > completion-section': {
    padding: '4px 10px 2px',
    fontFamily: 'var(--font)',
    fontSize: '11px',
    color: 'var(--text-3)',
    borderBottom: 'none'
  },
  '.cm-completionMatchedText': { textDecoration: 'none', fontWeight: '600' },
  '.cm-completionDetail': { marginLeft: '12px', fontStyle: 'normal', fontFamily: 'var(--font)', fontSize: '11px', color: 'var(--text-3)' },
  '.cm-tooltip.cm-completionInfo': { padding: '0', maxWidth: '420px' },
  // A type or signature, with its documentation below it: in a hover, beside a completion, and in signature help.
  '.cm-intel': { padding: '8px 12px', maxWidth: '520px', maxHeight: '40vh', overflowY: 'auto', fontSize: '12px', lineHeight: '1.45' },
  '.cm-intel-sig': { fontFamily: 'var(--mono)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
  '.cm-intel-doc': { marginTop: '6px', fontFamily: 'var(--font)', color: 'var(--text-2)', whiteSpace: 'pre-wrap' },
  '.cm-intel-param': { fontWeight: '700', color: 'var(--accent)' },
  '.cm-intel-count': { marginLeft: '10px', fontFamily: 'var(--font)', color: 'var(--text-3)' },
  // The Find bar's panel and the matches it marks (#4630): the one selected is ringed, so it is told apart by more
  // than its hue.
  '.cm-panels': { backgroundColor: 'var(--raised)', color: 'var(--text)' },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--border)' },
  '.cm-searchMatch': { backgroundColor: 'var(--amber-soft)', boxShadow: 'inset 0 -2px 0 var(--amber)' },
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'var(--accent-soft)', boxShadow: 'inset 0 0 0 1px var(--accent)' },
  // The line a jump landed on (#4630), over the current-line band; its fade is in SourceModal.css.
  '.cm-line.cm-flash': { backgroundColor: 'var(--amber-soft)', boxShadow: 'inset 3px 0 0 var(--amber)' }
});

/** Each visible line carries its own hanging indent (its leading whitespace plus 4ch), read by the wrapping rule. */
const hangingIndent = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || u.geometryChanged) this.decorations = this.build(u.view);
    }
    build(view: EditorView) {
      const out = new RangeSetBuilder<Decoration>();
      const tab = view.state.tabSize;
      let last = -1;
      for (const { from, to } of view.visibleRanges) {
        for (let at = from; at <= to;) {
          const line = view.state.doc.lineAt(at);
          if (line.number !== last) {
            let cols = 0;
            for (const ch of line.text) {
              if (ch === ' ') cols++;
              else if (ch === '\t') cols += tab - (cols % tab);
              else break;
            }
            out.add(line.from, line.from, Decoration.line({ attributes: { style: `--wrap-indent: ${Math.min(cols, 40) + 4}ch` } }));
            last = line.number;
          }
          at = line.to + 1;
        }
      }
      return out.finish();
    }
  },
  { decorations: (v) => v.decorations }
);

/** The finding the strip offers next: after the one just jumped to (so two at one spot are both reached), else the
 *  first one after the caret, wrapping round. */
function nextIndex(items: Problem[], pos: { line: number; column: number }, last: number): number {
  if (!items.length) return -1;
  const atCaret = (p: Problem) => p.line === pos.line && p.column + 1 === pos.column;
  if (last >= 0 && last < items.length && atCaret(items[last])) return (last + 1) % items.length;
  const i = items.findIndex((p) => p.line > pos.line || (p.line === pos.line && p.column + 1 > pos.column));
  return i < 0 ? 0 : i;
}

/** The finding before the caret (or before the one just jumped to), wrapping round. */
function previousIndex(items: Problem[], pos: { line: number; column: number }, last: number): number {
  if (!items.length) return -1;
  const atCaret = (p: Problem) => p.line === pos.line && p.column + 1 === pos.column;
  if (last >= 0 && last < items.length && atCaret(items[last])) return (last - 1 + items.length) % items.length;
  for (let i = items.length - 1; i >= 0; i--)
    if (items[i].line < pos.line || (items[i].line === pos.line && items[i].column + 1 < pos.column)) return i;
  return items.length - 1;
}

/** Keep a couple of lines of context around the caret, so a jump never lands it against the frame's edge. */
const margins = EditorView.scrollMargins.of(() => ({ top: 24, bottom: 24 }));

/** The tooltip on a gutter mark names the severity and the line in words, before the compiler's message. */
function diagnosticMessage(severity: 'error' | 'warning', line: number, message: string) {
  return () => {
    const root = document.createElement('span');
    root.className = 'code-diag';
    const head = document.createElement('span');
    head.className = 'code-diag-head';
    const kind = document.createElement('strong');
    kind.className = `code-diag-kind ${severity}`;
    kind.textContent = severity === 'error' ? 'Error' : 'Warning';
    const at = document.createElement('span');
    at.className = 'code-diag-line';
    at.textContent = `Line ${line}`;
    head.append(kind, at);
    const text = document.createElement('span');
    text.className = 'code-diag-message';
    text.textContent = message;
    root.append(head, text);
    return root;
  };
}

/** A check's finding placed in the text: its mark covers the whole word or token at its line and column, so it can be
 *  seen and hovered. */
function place(doc: DocText, d: CheckFinding): Placed {
  const line = doc.line(Math.min(Math.max(1, d.line ?? 1), doc.lines));
  const from = Math.min(line.from + (d.column ?? 0), line.to);
  const token = /^[\w$-]+|^\S/.exec(doc.sliceString(from, line.to))?.[0].length ?? 1;
  const severity = d.severity === 'warning' ? 'warning' : 'error';
  return { from, to: Math.min(line.to, from + token), line: d.line ?? 1, column: d.column ?? 0, message: d.message, severity };
}

export interface CodeEditorHandle {
  /** Put the cursor at a 1-based line (and 0-based column), centre and flash the line, and focus the editor. */
  goTo: (line: number, column?: number) => void;
  /**
   * Go to one of the places a file was opened at (columns from 1), followed through the edits made since the first of
   * them was asked for. `focus: false` leaves focus where it is, for a control that steps through them.
   */
  goToSpot: (spots: readonly CodeSpot[], index: number, options?: { focus?: boolean }) => void;
  focus: () => void;
  /** True while the live check has not yet reported on the text as it stands, so its last count is stale. */
  checking: () => boolean;
  /** Check the text again now, though it hasn't changed: what it is checked against has (a package added). */
  recheck: () => void;
}

/** A finding a check reports: line from 1, column from 0. */
export interface CheckFinding {
  message: string;
  line?: number;
  column?: number;
  severity: 'error' | 'warning';
}

interface Problem {
  line: number;
  column: number;
  message: string;
  severity: 'error' | 'warning';
}

interface Lint {
  errors: number;
  warnings: number;
  /** Every finding in document order: errors and warnings both, so each one can be reached. */
  items: Problem[];
  /** The check itself could not run, so nothing is known about this code: what the strip says, and what is announced. */
  failed?: { label: string; said: string };
}

/** The ways a check can fail to say anything about the code. */
const COULD_NOT_CHECK = { label: 'Could not check this code', said: 'This code could not be checked.' };
const CHECKS_UNAVAILABLE = { label: 'Type checks unavailable', said: 'Type checks are unavailable right now.' };
const TOO_LARGE = { label: 'Too large to check', said: 'This file is too large to check as you type.' };

/** A finding placed in the text: where its mark goes, and the line and column the strip and F8 take it to. */
interface Placed extends Problem {
  from: number;
  to: number;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const MOD = api.platform === 'darwin' ? '⌘' : 'Ctrl+';

/** Line wrapping is remembered per kind of view: generated source reads best wrapped, code being written does not. */
const wrapKey = (readOnly: boolean, scope?: string) => `code-wrap:${scope ?? (readOnly ? 'view' : 'edit')}`;
function savedWrap(readOnly: boolean, scope?: string): boolean {
  const fallback = readOnly || !!scope;
  try {
    const v = localStorage.getItem(wrapKey(readOnly, scope));
    return v === null ? fallback : v === '1';
  } catch {
    return fallback;
  }
}

const LANGUAGE_NAMES: Record<CodeLanguage, string> = {
  svelte: 'Svelte',
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  css: 'CSS',
  json: 'JSON'
};

/** The highlighting for each language the editor shows. JSON reads as a JavaScript expression does. */
function languageOf(language: CodeLanguage): Extension {
  if (language === 'svelte') return svelte();
  if (language === 'css') return css();
  return javascript({ typescript: language === 'typescript' });
}

/** Marks the transaction that tells the live check the manifest it holds the code to has changed. */
const manifestChanged = Annotation.define<boolean>();

/**
 * Svelte source editor with syntax highlighting, live compiler diagnostics and a status strip. Tab indents, so
 * Escape then Tab leaves the editor (WCAG 2.1.2); a second Escape reaches the dialog. `locked` holds the text
 * still while a save is running without losing the cursor or the undo history. Editable code sits on the input
 * surface with a control edge; read-only code is recessed, has no current-line band and says so in the strip.
 */
export function CodeEditor({
  value,
  onChange,
  readOnly,
  locked,
  label = 'Svelte source',
  height = '60vh',
  onSave,
  saveHint,
  onErrorCount,
  onChecking,
  onProps,
  problemsShown,
  onAddPackage,
  manifest,
  handle,
  language = 'svelte',
  check,
  checkKey = '',
  checked = language === 'svelte' || !!check,
  inDialog = true,
  wrapScope,
  intel,
  completeFor,
  onSpotsLost,
  chat
}: {
  value: string;
  onChange?: (v: string) => void;
  readOnly?: boolean;
  locked?: boolean;
  label?: string;
  height?: string;
  onSave?: () => void;
  /** What Cmd/Ctrl+S does right now ("saves", "reviews errors"), for the keyboard hint; null when it does nothing. */
  saveHint?: string | null;
  /** The live error count and the line of the first error, each time the check reports. */
  onErrorCount?: (n: number, line?: number) => void;
  /** Whether the live check is still to report on the text as it stands. */
  onChecking?: (pending: boolean) => void;
  /** The props the code takes from $props(), with the code it read, each time the check reports; null when it could not say. */
  onProps?: (taken: CodePropsTaken | null, source: string) => void;
  /** A list of the problems is on screen below the editor, so the strip keeps to the count. */
  problemsShown?: boolean;
  /**
   * Adds a package the code imports and the project lacks (#4633): given, each such problem's mark offers to add it,
   * in Developer mode.
   */
  onAddPackage?: (name: string) => void;
  /** The manifest the code is checked against, as edited: a change checks the code again. */
  manifest?: SourceManifest;
  handle?: MutableRefObject<CodeEditorHandle | null>;
  /** The language the text is in; Svelte by default. */
  language?: CodeLanguage;
  /**
   * How the text is checked as it is typed, when it is not a code component's source (an endpoint's, #3050): its
   * findings, line from 1 and column from 0. A check that throws leaves the strip saying the code could not be checked.
   */
  check?: (source: string) => Promise<{ diagnostics: CheckFinding[] }>;
  /** What `check` holds the text to besides the text itself (the variables declared): a change checks it again. */
  checkKey?: string;
  /**
   * Whether the text is a code component's source, checked as it is typed as a save would check it. Other files (the
   * project's own code in the code workspace) are only highlighted: the component checks would refuse what they may do.
   */
  checked?: boolean;
  /** Whether a dialog holds the editor, for the hint to say that a second Escape closes it. */
  inDialog?: boolean;
  /**
   * Gives the editor its own saved wrap preference, wrapped by default, in place of the one every editor of its kind
   * shares: for an editor in a narrow column, where unwrapped lines run off the edge (#4123).
   */
  wrapScope?: string;
  /**
   * Asks TypeScript about the text (#4628), for the project's own JavaScript and TypeScript in the code workspace: the
   * editor completes names, shows types and signatures, and checks the text as it is typed with it, in place of `check`.
   */
  intel?: CodeIntelAsker;
  /**
   * The project path the text is saved at, or will be (#4629): given, the editor completes the site's CSS variables,
   * the classes of the code and of the site's stylesheets, and the files and packages an import may name, read from
   * that path's folder.
   */
  completeFor?: string;
  /** Other text took the place of the one `goToSpot`'s places were read in, so they are no longer known. */
  onSpotsLost?: () => void;
  /**
   * The project file the text is (#4545): given, code selected in it can be added to the AI chat's message, from the
   * strip, the editor's context menu or Cmd/Ctrl+J. `leave` closes the dialog the editor is in, asking about unsaved
   * changes first, and says whether it closed, so the message box can take focus once nothing covers it.
   */
  chat?: { path: string; leave?: (after: (left: boolean) => void) => void };
}) {
  // Text nobody checks as it is typed has nothing to wait for.
  const smart = !readOnly && !!intel;
  const completing = !readOnly && !!completeFor;
  const index = useProjectIndex(completing);
  const hints = useRef<ProjectHints | null>(null);
  /** A path asked for before the project's files were read: where the caret was, to ask again once they are. */
  const missed = useRef<EditorState | null>(null);
  hints.current = completing && completeFor ? { index, importer: completeFor, missed: (s) => (missed.current = s) } : null;
  const live = !readOnly && (checked || smart);
  const asker = useRef(intel);
  asker.current = intel;
  const held = useRef(manifest);
  held.current = manifest;
  const checker = useRef(check);
  checker.current = check;
  const manifestKey = `${manifest ? JSON.stringify(manifest) : ''}\u0000${checkKey}`;
  const heldKey = useRef(manifestKey);
  heldKey.current = manifestKey;
  // Counts each check asked for again with the text unchanged (recheck): an answer to one before it is old news.
  const rechecks = useRef(0);
  /** What a check holds the text to, as it stands now: the manifest, and which recheck it is. */
  const checkFor = () => `${heldKey.current}#${rechecks.current}`;
  // The marks last put on the text, with the text and key they were found for. A check that reports late, for a key
  // since changed, keeps them: CodeMirror shows whatever a run returns on the same text, so an empty answer would
  // wipe the marks a later run already put there.
  const marked = useRef<{ doc: DocText | null; key: string; diagnostics: Diagnostic[] }>({ doc: null, key: '', diagnostics: [] });
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  // The places a view being rebuilt (the code made read-only) was stepping through, for the one that replaces it.
  const keptSpots = useRef<ReturnType<typeof heldSpots> | null>(null);
  const lockSlot = useRef(new Compartment());
  const wrapSlot = useRef(new Compartment());
  const armed = useRef(false);
  const said = useRef('');
  const pending = useRef(live);
  const lastJump = useRef(-1);
  const found = useRef<Problem[]>([]);
  const callbacks = useRef({ onChange, onSave, onErrorCount, onChecking, onProps, onAddPackage, onSpotsLost });
  callbacks.current = { onChange, onSave, onErrorCount, onChecking, onProps, onAddPackage, onSpotsLost };
  // Add to chat (#4545) is offered where the text is a project file and the editor has an AI chat to add to.
  const chatOffered = useStore((s) => aiChatOffered(s)) && !!chat;
  const chatRef = useRef({ chat, offered: chatOffered });
  chatRef.current = { chat, offered: chatOffered };
  const menu = useMenu();
  const hintId = useId();
  const [pos, setPos] = useState({ line: 1, column: 1, lines: value.split('\n').length });
  const [selecting, setSelecting] = useState(false);
  const [focused, setFocused] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [checking, setCheckingState] = useState(live);
  const [lint, setLint] = useState<Lint>({ errors: 0, warnings: 0, items: [] });
  const [wrap, setWrap] = useState(() => savedWrap(!!readOnly, wrapScope));
  // Where the last jump landed, said politely, since the strip then moves on to name the next finding.
  const [reached, setReached] = useState('');
  // The Find bar (#4630): CodeMirror's panel while it is open, whether Replace shows, and the field asked for.
  const [findPanel, setFindPanel] = useState<FindPanel | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [findFocus, setFindFocus] = useState<{ field: 'find' | 'replace'; ask: number }>({ field: 'find', ask: 0 });
  const setChecking = (on: boolean) => {
    if (pending.current !== on) callbacks.current.onChecking?.(on);
    pending.current = on;
    setCheckingState(on);
  };

  const stopLeaving = () => {
    if (armed.current) view.current?.setTabFocusMode(false);
    armed.current = false;
    setLeaving(false);
  };
  const columnAt = (line: number) => found.current.find((p) => p.line === line)?.column ?? 0;
  const goTo = (line: number, column = columnAt(line)) => {
    const v = view.current;
    if (!v) return;
    revealAt(v, positionAt(v.state, line, column));
    v.focus();
  };
  const goToSpot = (spots: readonly CodeSpot[], index: number, { focus = true } = {}) => {
    const v = view.current;
    if (!v) return;
    revealAt(
      v,
      spotPosition(v, spots, index, (s) => (s.column ? s.column - 1 : columnAt(s.line)))
    );
    if (focus) v.focus();
  };
  /** Open Find, or Find with Replace, with focus in the field to type in next. */
  const find = (replace: boolean) => {
    const v = view.current;
    if (!v) return true;
    openFind(v);
    if (replace) setReplacing(true);
    const field = replace && getSearchQuery(v.state).search ? 'replace' : 'find';
    setFindFocus((f) => ({ field, ask: f.ask + 1 }));
    return true;
  };
  /**
   * Add to chat (#4545): the lines selected, exactly as the editor holds them (unsaved changes too), go into the AI
   * chat's message at its caret. A selection that ends at the start of a line does not take that line in. Nothing
   * selected is refused, and so is more than a message can carry, each with a toast. True when the key was this.
   */
  const addSelection = (nextFrame = false): boolean => {
    const v = view.current;
    const { chat: c, offered } = chatRef.current;
    if (!v || !c || !offered) return false;
    const sel = v.state.selection.main;
    if (sel.empty) return (toast('Select some code first, then add it to the chat.', 'error'), true);
    const doc = v.state.doc;
    const picked: CodeSelection = {
      path: c.path,
      startLine: doc.lineAt(sel.from).number,
      endLine: doc.lineAt(sel.to > sel.from && doc.lineAt(sel.to).from === sel.to ? sel.to - 1 : sel.to).number,
      code: v.state.sliceDoc(sel.from, sel.to)
    };
    // The lines as they are now, added once a menu that holds focus has gone.
    if (nextFrame) requestAnimationFrame(() => void addCodeToChat(picked, c.leave));
    else addCodeToChat(picked, c.leave);
    return true;
  };
  /** The editor's own context menu where code can go to the chat (#4545): Add to chat, and the editing it replaces. */
  const contextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    const v = view.current;
    if (!v || !chatRef.current.offered || e.defaultPrevented) return;
    e.preventDefault();
    const sel = v.state.selection.main;
    const text = () => v.state.sliceDoc(sel.from, sel.to);
    const editable = !readOnly && !locked;
    // From the keyboard (Shift+F10, the Menu key) it opens at the caret, not wherever the pointer was left.
    const caret = e.button !== 2 || (!e.clientX && !e.clientY) ? v.coordsAtPos(sel.head) : null;
    menu.open(
      caret?.left ?? e.clientX,
      caret?.bottom ?? e.clientY,
      [
        // The message box takes focus once the menu has gone: while it is open it keeps focus.
        {
          label: 'Add to chat',
          icon: <MessageSquarePlus />,
          shortcut: '⌘J',
          onSelect: () => void addSelection(true)
        },
        { separator: true },
        {
          label: 'Cut',
          disabled: !editable || sel.empty,
          onSelect: () =>
            void navigator.clipboard.writeText(text()).then(() => {
              if (view.current === v && v.state.selection.main.eq(sel))
                v.dispatch({ ...v.state.replaceSelection(''), userEvent: 'delete.cut', scrollIntoView: true });
            })
        },
        { label: 'Copy', disabled: sel.empty, onSelect: () => void navigator.clipboard.writeText(text()) },
        {
          label: 'Paste',
          disabled: !editable,
          onSelect: () =>
            void api.edit.plainText().then((t) => {
              if (t && view.current === v && !v.state.readOnly)
                v.dispatch({ ...v.state.replaceSelection(t.replace(/\r\n?/g, '\n')), userEvent: 'input.paste', scrollIntoView: true });
            })
        },
        { separator: true },
        { label: 'Select all', onSelect: () => void selectAll(v) }
      ],
      'Code',
      v.contentDOM
    );
  };
  /** F3 and Cmd/Ctrl+G: the next match, or the bar when there is nothing to look for yet. */
  const findStep = (forward: boolean) => {
    const v = view.current;
    return !v || stepMatch(v, forward) || find(false);
  };
  const recheck = () => {
    if (!view.current) return;
    rechecks.current++;
    view.current.dispatch({ annotations: manifestChanged.of(true) });
    forceLinting(view.current);
  };
  if (handle) handle.current = { goTo, goToSpot, focus: () => view.current?.focus(), checking: () => pending.current, recheck };
  found.current = lint.items;
  /** F8 and Shift+F8 walk the findings exactly as the strip's jump does. */
  const step = (forward: boolean) => {
    const v = view.current;
    const items = found.current;
    if (!v || !items.length) return false;
    const head = v.state.selection.main.head;
    const line = v.state.doc.lineAt(head);
    const at = { line: line.number, column: head - line.from + 1 };
    const i = forward ? nextIndex(items, at, lastJump.current) : previousIndex(items, at, lastJump.current);
    land(items, i);
    return true;
  };
  /** Go to finding `i` and say what is there: its line, severity and message, and where it sits among the rest. */
  const land = (items: Problem[], i: number) => {
    const p = items[i];
    lastJump.current = i;
    goTo(p.line, p.column);
    setReached(`Line ${p.line}, ${p.severity}: ${p.message}${items.length > 1 ? ` (${i + 1} of ${items.length})` : ''}`);
  };

  useEffect(() => {
    /** Set when this view is put away (read-only switched, code intelligence turned on or off): its late runs say nothing. */
    let retired = false;
    /** What a run that reported late returns: the marks already found for this text as things stand, if any. */
    const keep = (doc: DocText) => (marked.current.doc?.eq(doc) && marked.current.key === checkFor() ? marked.current.diagnostics : []);
    const svelteLint = linter(
      async (v) => {
        const doc = v.state.doc;
        let found: Placed[] = [];
        let taken: CodePropsTaken | null = null;
        let failed: Lint['failed'] | null = null;
        const asked = checkFor();
        const own = checker.current;
        const ask = own ? undefined : asker.current;
        try {
          if (own) found = (await own(doc.toString())).diagnostics.map((d) => place(doc, d));
          else if (ask) {
            // TypeScript's own check of the project's code (#4628), each finding marked over exactly what it is about.
            if (doc.length > MAX_CODE_INTEL_TEXT) failed = TOO_LARGE;
            else {
              const reply = await ask({ kind: 'diagnostics', text: doc.toString() });
              // A newer check of this file took this one's place: it reports, and the marks stay until it does.
              if (reply?.ok === false && reply.reason === 'superseded') return keep(doc);
              if (reply?.ok === true && reply.answer?.kind === 'diagnostics')
                found = intelFindings(doc, reply.answer.diagnostics).map((f) => {
                  const line = doc.lineAt(f.from);
                  return { ...f, line: line.number, column: f.from - line.from };
                });
              // Starting, timed out, stopped after failing, or waiting on a package change: the next edit asks again.
              else failed = CHECKS_UNAVAILABLE;
            }
          } else {
            const checked = await api.project.validateSource(doc.toString(), held.current);
            found = checked.diagnostics.map((d) => place(doc, d));
            taken = checked.props ?? null;
          }
        } catch {
          failed = COULD_NOT_CHECK;
        }
        // The view that asked is gone; the one that replaced it checks for itself.
        if (retired) return [];
        if (failed) {
          if (asked !== checkFor()) return keep(doc);
          // The check itself failed: say nothing about the code rather than leave "Checking" on screen.
          if (doc === v.state.doc) {
            marked.current = { doc, key: asked, diagnostics: [] };
            setLint({ errors: 0, warnings: 0, items: [], failed });
            callbacks.current.onErrorCount?.(0);
            callbacks.current.onProps?.(null, doc.toString());
            setChecking(false);
          }
          return [];
        }
        // The text or the manifest moved on while this ran; the next run reports on it. (The same text typed back is
        // another document: CodeMirror would not mark this run's findings in it, so the strip does not count them.)
        if (doc !== v.state.doc || asked !== checkFor()) return keep(doc);
        const diagnostics = found.map((d): Diagnostic => ({
          from: d.from,
          to: d.to,
          severity: d.severity,
          message: d.message,
          renderMessage: diagnosticMessage(d.severity, doc.lineAt(d.from).number, d.message),
          ...(callbacks.current.onAddPackage && missingPackageOf(d.message)
            ? {
                actions: [
                  {
                    name: `Add “${missingPackageOf(d.message)}”`,
                    apply: () => callbacks.current.onAddPackage?.(missingPackageOf(d.message) as string)
                  }
                ]
              }
            : {})
        }));
        const items = found
          .map((d): Problem => ({ line: d.line, column: d.column, message: d.message, severity: d.severity }))
          .sort((a, b) => a.line - b.line || a.column - b.column);
        const errors = items.filter((p) => p.severity === 'error');
        setLint({ errors: errors.length, warnings: items.length - errors.length, items });
        callbacks.current.onErrorCount?.(errors.length, errors[0]?.line);
        callbacks.current.onProps?.(taken, doc.toString());
        setChecking(false);
        marked.current = { doc, key: asked, diagnostics };
        return diagnostics;
      },
      // A change of the manifest checks the code again (see below), though the text stayed the same.
      { delay: 600, needsRefresh: (u) => u.transactions.some((tr) => tr.annotation(manifestChanged)) }
    );
    const findKeys = [
      // Add to chat (#4545), where the editor offers it; otherwise the key goes on to the editor's Edit with AI, so it is
      // stopped only when taken.
      { key: 'Mod-j', stopPropagation: true, run: () => addSelection() },
      { key: 'Mod-f', preventDefault: true, stopPropagation: true, run: () => find(false) },
      { key: 'Mod-g', preventDefault: true, stopPropagation: true, run: () => findStep(true), shift: () => findStep(false) },
      { key: 'F3', preventDefault: true, run: () => findStep(true), shift: () => findStep(false) }
    ];
    const editKeys = readOnly
      ? // Escape closes the Find bar before it is the dialog's.
        [{ key: 'Escape', run: closeSearchPanel }]
      : [
          // Replace is only offered where the text can change; read-only code leaves Cmd+H to the system.
          { key: 'Mod-h', preventDefault: true, stopPropagation: true, run: () => find(true) },
          { key: 'Mod-Alt-f', preventDefault: true, stopPropagation: true, run: () => find(true) },
          { key: 'Mod-s', preventDefault: true, stopPropagation: true, run: () => (callbacks.current.onSave?.(), true) },
          // Every finding is reachable from the keyboard, in order, as in other editors.
          { key: 'F8', run: () => step(true) },
          { key: 'Shift-F8', run: () => step(false) },
          {
            key: 'Escape',
            run: (v: EditorView) => {
              // What code intelligence has open is put away first (#4628), the completion list before anything, so
              // Escape never acts on code it is covering; then an open diagnostic or type. A path waiting on the
              // project's files is forgotten too, so the list put away is not brought back when they arrive.
              missed.current = null;
              if (dismissCompletion(v)) return true;
              if (hasHoverTooltips(v.state)) {
                v.dispatch({ effects: [closeHoverTooltips, quietHover] });
                return true;
              }
              // Then signature help (#4628).
              if (dismissCodeIntel(v)) return true;
              // Then the Find bar (#4630): closing it arms no way out, and keeps the match selected.
              if (closeSearchPanel(v)) return true;
              if (simplifySelection(v)) return true;
              // The second Escape is the dialog's: it runs the same guarded close as every other way out. The way
              // out is put away once CodeMirror is done with this key: while it is still on, CodeMirror's own
              // Escape starts no two-second spell in which Tab leaves the editor, so Tab indents again at once
              // when Keep editing (or a close that cannot happen yet) leaves focus here.
              if (armed.current) {
                queueMicrotask(stopLeaving);
                return false;
              }
              // Stays armed until Tab, another key, a click or blur, so the instruction can be read first.
              armed.current = true;
              v.setTabFocusMode(true);
              setLeaving(true);
              return true;
            }
          }
        ];
    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        // Read-only code has no caret line to mark: a band there reads as a place to type.
        ...(readOnly ? [] : [highlightActiveLineGutter(), highlightActiveLine()]),
        drawSelection(),
        history(),
        indentOnInput(),
        bracketMatching(),
        languageOf(language),
        syntaxHighlighting(codeHighlight),
        theme,
        margins,
        hangingIndent,
        // Svelte's own convention, and the starter's: Tab indents with a tab.
        indentUnit.of('\t'),
        wrapSlot.current.of(wrap ? EditorView.lineWrapping : []),
        EditorView.domEventHandlers({
          keydown: (e) => {
            // A held Escape is one press: it must not run straight through to closing the dialog.
            if (e.key === 'Escape' && e.repeat) {
              e.preventDefault();
              return true;
            }
            if (!['Escape', 'Tab', 'Shift', 'Meta', 'Control', 'Alt'].includes(e.key) && armed.current) stopLeaving();
            return false;
          },
          mousedown: () => {
            if (armed.current) stopLeaving();
            return false;
          },
          // Leaving ends the way out at once: CodeMirror reports focus changes a moment late, and misses one
          // that comes straight back, which would leave Tab moving focus instead of indenting.
          blur: () => {
            if (armed.current) stopLeaving();
            return false;
          }
        }),
        findExtension(setFindPanel),
        codeReveal,
        keymap.of([...findKeys, ...editKeys, indentWithTab, ...defaultKeymap, ...historyKeymap]),
        // Read-only code stays focusable, so it can be scrolled, selected and copied from the keyboard.
        lockSlot.current.of(EditorState.readOnly.of(!!readOnly || !!locked)),
        EditorView.contentAttributes.of({
          'aria-label': label,
          ...(readOnly ? { 'aria-readonly': 'true' } : { 'aria-describedby': hintId })
        }),
        // The gutter is there in read-only code too, so code starts at the same column in every view.
        lintGutter(),
        ...(live ? [svelteLint] : []),
        ...(smart || completing
          ? [
              editorCompletions({
                project: completing ? projectCompletions(() => hints.current, { typescript: smart }) : undefined,
                ask: smart ? () => asker.current : undefined
              })
            ]
          : []),
        ...(smart ? [codeIntel(() => asker.current)] : []),
        EditorView.updateListener.of((u) => {
          if (u.focusChanged) {
            setFocused(u.view.hasFocus);
            if (!u.view.hasFocus) stopLeaving();
          }
          if (u.docChanged || u.selectionSet) {
            const head = u.state.selection.main.head;
            const line = u.state.doc.lineAt(head);
            setPos({ line: line.number, column: head - line.from + 1, lines: u.state.doc.lines });
            setSelecting(!u.state.selection.main.empty);
          }
          if (!u.docChanged) return;
          if (spotsLost(u)) callbacks.current.onSpotsLost?.();
          if (live) setChecking(true);
          if (!u.transactions.some((tr) => tr.annotation(external))) callbacks.current.onChange?.(u.state.doc.toString());
        })
      ]
    });
    view.current = new EditorView({ state, parent: host.current! });
    if (!restoreSpots(view.current, keptSpots.current)) callbacks.current.onSpotsLost?.();
    // When the frame shrinks (the problems panel opens, the window gets smaller) a caret that was in view stays in
    // view with its margin of context, wherever focus is: the line being fixed never slides under the strip.
    let lastHeight = host.current!.clientHeight;
    const resize = new ResizeObserver(() => {
      const height = host.current?.clientHeight ?? 0;
      const v = view.current;
      if (v && height > 0 && height < lastHeight) {
        const top = v.lineBlockAt(v.state.selection.main.head).top - v.scrollDOM.scrollTop;
        if (v.hasFocus || (top >= 0 && top < lastHeight))
          v.dispatch({ effects: EditorView.scrollIntoView(v.state.selection.main.head, { y: 'nearest' }) });
      }
      lastHeight = height;
    });
    resize.observe(host.current!);
    return () => {
      retired = true;
      resize.disconnect();
      if (view.current) keptSpots.current = heldSpots(view.current.state);
      view.current?.destroy();
    };
  }, [readOnly, smart, completing]); // eslint-disable-line react-hooks/exhaustive-deps

  // Replace the document when the value changes from outside (revert, reload, a repaired save).
  useEffect(() => {
    const v = view.current;
    if (!v || v.state.doc.toString() === value) return;
    // Its own step of the history, however soon it follows typing, so Undo brings back exactly the text it replaced.
    v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: value },
      selection: { anchor: Math.min(v.state.selection.main.head, value.length) },
      annotations: [external.of(true), isolateHistory.of('full')]
    });
  }, [value]);

  useEffect(() => {
    const v = view.current;
    if (!v) return;
    v.dispatch({ effects: lockSlot.current.reconfigure(EditorState.readOnly.of(!!readOnly || !!locked)) });
    // A list open as the save starts would still take a click: it is put away with the lock.
    if (locked) closeCompletion(v);
  }, [readOnly, locked]);

  // The project's index changed (a file added, a stylesheet read): a list on screen is asked for again, so it never
  // keeps filtering what was there before.
  // A path asked for while they were still being read is asked again once they are, if nothing has moved since.
  useEffect(() => {
    const v = view.current;
    const waiting = missed.current;
    if (index.ready) missed.current = null;
    if (!v || !completing) return;
    if (completionStatus(v.state) === 'active') startCompletion(v);
    else if (index.ready && waiting && waiting.doc === v.state.doc && waiting.selection.eq(v.state.selection) && v.hasFocus)
      startCompletion(v);
  }, [index]); // eslint-disable-line react-hooks/exhaustive-deps

  // A property added, renamed or removed changes what the code is held to: check it again.
  const linted = useRef(manifestKey);
  useEffect(() => {
    if (linted.current === manifestKey) return;
    linted.current = manifestKey;
    if (!view.current || !live) return;
    setChecking(true);
    view.current.dispatch({ annotations: manifestChanged.of(true) });
    forceLinting(view.current);
  }, [manifestKey, readOnly]);

  // Replace is asked for anew each time the bar opens.
  useEffect(() => {
    if (!findPanel) setReplacing(false);
  }, [findPanel]);

  /** The editor's keys from the Find bar and the strip, which CodeMirror's own keymap does not hear. */
  const onFrameKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const v = view.current;
    if (!v || e.defaultPrevented || isImeComposing(e)) return;
    const mod = api.platform === 'darwin' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && !e.shiftKey && !e.altKey && key === 'f') find(false);
    else if (!readOnly && mod && !e.shiftKey && (e.altKey ? e.code === 'KeyF' : key === 'h')) find(true);
    else if ((mod && !e.altKey && key === 'g') || key === 'f3') findStep(!e.shiftKey);
    else if (e.key === 'Escape' && searchPanelOpen(v.state)) {
      // A held Escape is one press.
      if (!e.repeat) closeFind(v);
    } else if (mod && !e.shiftKey && !e.altKey && key === 's' && !readOnly && (e.target as HTMLElement).closest('.code-find'))
      callbacks.current.onSave?.();
    else return;
    e.preventDefault();
    e.stopPropagation();
    e.nativeEvent.stopPropagation();
  };

  const toggleWrap = () => {
    const next = !wrap;
    setWrap(next);
    view.current?.dispatch({ effects: wrapSlot.current.reconfigure(next ? EditorView.lineWrapping : []) });
    try {
      localStorage.setItem(wrapKey(!!readOnly, wrapScope), next ? '1' : '0');
    } catch {
      // Not remembered this time; the toggle still applies.
    }
  };

  const summary = lint.errors
    ? plural(lint.errors, 'error') + (lint.warnings ? `, ${plural(lint.warnings, 'warning')}` : '')
    : lint.warnings
      ? plural(lint.warnings, 'warning')
      : 'No problems';
  // Holds its last result while a check runs, so a pause in typing does not repeat it to a screen reader.
  const first = lint.items[0];
  if (!checking) said.current = lint.failed ? lint.failed.said : first ? `${summary}. Line ${first.line}: ${first.message}` : summary;
  // The strip names the next finding from the caret, wrapping round, so pressing it again walks through them all.
  // Its icon is that finding's own severity; the count beside it covers the whole file.
  const nextAt = nextIndex(lint.items, pos, lastJump.current);
  const next = nextAt >= 0 ? lint.items[nextAt] : undefined;
  const severity = problemsShown ? (lint.errors ? 'error' : 'warning') : (next?.severity ?? 'error');
  const Severity = severity === 'error' ? CircleAlert : TriangleAlert;
  return (
    <div
      className={`code-frame${readOnly ? ' readonly' : ''}${focused ? ' focused' : ''}${selecting ? ' selecting' : ''}`}
      // Code reads left to right whichever way the editor does (#4564).
      dir="ltr"
      style={{ height }}
      aria-busy={locked || undefined}
      onKeyDown={onFrameKey}
    >
      <div ref={host} className="code-editor" onContextMenu={chatOffered ? contextMenu : undefined} />
      {menu.node}
      {findPanel &&
        createPortal(
          <FindBar panel={findPanel} readOnly={!!readOnly} replacing={replacing} onReplacing={setReplacing} focus={findFocus} />,
          findPanel.dom
        )}
      <div className="code-status">
        {readOnly ? (
          <span className="code-status-item">
            <Lock aria-hidden="true" /> Read only
            <span className="code-status-sep" aria-hidden="true" />
            {plural(pos.lines, 'line')}
          </span>
        ) : !live ? (
          // Nothing checks this text as it is typed: the strip says what it is rather than that it has no problems.
          <span className="code-status-item">
            {LANGUAGE_NAMES[language]}
            <span className="code-status-sep" aria-hidden="true" />
            {plural(pos.lines, 'line')}
          </span>
        ) : checking ? (
          <span className="code-status-item">
            <Spinner decorative /> Checking…
          </span>
        ) : lint.failed ? (
          <span className="code-status-item unavailable">
            <TriangleAlert aria-hidden="true" /> {lint.failed.label}
          </span>
        ) : next && problemsShown ? (
          // The list below has every problem and its line; the strip keeps to the count, and still walks them.
          <Tooltip label="Next problem" state={`Line ${next.line}. F8 goes there too.`}>
            <button type="button" className={`code-status-item code-status-problems ${severity}`} onClick={() => land(lint.items, nextAt)}>
              <Severity aria-hidden="true" />
              <span className="code-status-count">{summary}</span>
            </button>
          </Tooltip>
        ) : next ? (
          <Tooltip label={lint.items.length > 1 ? 'Next problem' : 'Go to problem'} state={`Line ${next.line}. F8 goes there too.`}>
            <button type="button" className={`code-status-item code-status-problems ${severity}`} onClick={() => land(lint.items, nextAt)}>
              <Severity aria-hidden="true" />
              <span className="code-status-count">{summary}</span>
              <span className="code-status-go">Line {next.line}</span>
              <span className="code-status-message">{next.message}</span>
            </button>
          </Tooltip>
        ) : (
          <span className="code-status-item">
            <CircleCheck aria-hidden="true" /> No problems
          </span>
        )}
        {!readOnly && (
          <>
            <span className="sr-only" role="status">
              {live ? said.current : ''}
            </span>
            <span className="sr-only" role="status">
              {leaving ? `Press Tab to leave the editor${inDialog ? ', or Escape to close' : ''}.` : ''}
            </span>
            <span className="sr-only" role="status">
              {reached}
            </span>
            <span id={hintId} className="sr-only">
              Tab indents. Press Escape, then Tab, to leave the editor.{live ? ' F8 goes to the next problem.' : ''}
            </span>
          </>
        )}
        <span className="grow" />
        {!readOnly && focused && (
          <span className={`code-status-hint${leaving ? ' active' : ''}`} aria-hidden="true">
            {leaving ? (
              <>
                Press <kbd className="kbd">Tab</kbd> to leave the editor
                {inDialog && (
                  <>
                    , or <kbd className="kbd">Esc</kbd> to close
                  </>
                )}
              </>
            ) : (
              <>
                {onSave && saveHint && (
                  <span className="code-status-keys save">
                    <kbd className="kbd">{MOD}S</kbd> {saveHint}
                  </span>
                )}
                <span className="code-status-keys">
                  <kbd className="kbd">Esc</kbd> then <kbd className="kbd">Tab</kbd> leaves the editor
                </span>
              </>
            )}
          </span>
        )}
        {chatOffered && selecting && (
          <Tooltip state="Adds the selected lines to your AI message, without sending it" keys="⌘J">
            <button
              type="button"
              className="code-status-item code-status-toggle code-add-chat"
              aria-keyshortcuts={api.platform === 'darwin' ? 'Meta+J' : 'Control+J'}
              // The editor keeps its selection and focus while the button is pressed.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void addSelection()}
            >
              <MessageSquarePlus aria-hidden="true" /> Add to chat
            </button>
          </Tooltip>
        )}
        <Tooltip state="Wrap long lines">
          <button type="button" className="code-status-item code-status-toggle" aria-pressed={wrap} onClick={toggleWrap}>
            <WrapText aria-hidden="true" /> Wrap
          </button>
        </Tooltip>
        <span className="code-status-pos">
          Ln {pos.line}, Col {pos.column}
        </span>
      </div>
    </div>
  );
}
