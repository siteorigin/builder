/**
 * TypeScript code intelligence in the code editor (#4628): completions, with the details of the one picked shown beside
 * the list; the type and documentation of the name the pointer rests on; and signature help inside a call. Each asks
 * the language service (#4627) through the editor's `intel`, bound to the project and the file the editor holds, about
 * the text as it stands, saved or not.
 *
 * Nothing waits on an answer: CodeMirror asks for completions and hovers without holding up typing, and an answer that
 * comes back for text or a caret that has since moved, or none at all (the worker still starting, timed out, stopped),
 * is dropped. The live check of the same files goes through the editor's own linter (CodeEditor.tsx).
 */
import {
  autocompletion,
  insertCompletionText,
  pickedCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult
} from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import { StateEffect, StateField, type Extension, type Text, type Transaction } from '@codemirror/state';
import { EditorView, ViewPlugin, hoverTooltip, showTooltip, type Tooltip, type ViewUpdate } from '@codemirror/view';
import {
  MAX_CODE_INTEL_TEXT,
  type CodeIntelAnswer,
  type CodeIntelCompletion,
  type CodeIntelDiagnostic,
  type CodeIntelQuestion,
  type CodeIntelReply,
  type CodeIntelSignature
} from '@shared/code-intel';

/** Asks the language service about the file the editor holds. */
export type CodeIntelAsker = (question: CodeIntelQuestion) => Promise<CodeIntelReply>;

/** The answer of the kind asked, or null: no asker, text too long to send, a refusal, a timeout or a bridge that throws. */
async function answer<K extends CodeIntelAnswer['kind']>(
  ask: CodeIntelAsker | undefined,
  question: CodeIntelQuestion & { kind: K }
): Promise<Extract<CodeIntelAnswer, { kind: K }> | null> {
  if (!ask || (question.text?.length ?? 0) > MAX_CODE_INTEL_TEXT) return null;
  try {
    const reply = await ask(question);
    if (!reply || reply.ok !== true || !reply.answer || reply.answer.kind !== question.kind) return null;
    return reply.answer as Extract<CodeIntelAnswer, { kind: K }>;
  } catch {
    return null;
  }
}

// --- Completions -----------------------------------------------------------------------------------------------------

/** CodeMirror's icon for each of TypeScript's kinds of entry. */
const COMPLETION_TYPES: Record<string, string> = {
  class: 'class',
  'local class': 'class',
  interface: 'interface',
  type: 'type',
  'type parameter': 'type',
  'primitive type': 'type',
  enum: 'enum',
  'enum member': 'constant',
  var: 'variable',
  'local var': 'variable',
  let: 'variable',
  parameter: 'variable',
  using: 'variable',
  'await using': 'variable',
  const: 'constant',
  function: 'function',
  'local function': 'function',
  constructor: 'function',
  method: 'method',
  call: 'method',
  construct: 'method',
  index: 'method',
  property: 'property',
  getter: 'property',
  setter: 'property',
  accessor: 'property',
  'JSX attribute': 'property',
  keyword: 'keyword',
  module: 'namespace',
  'external module name': 'namespace',
  alias: 'namespace',
  script: 'namespace'
};

/** TypeScript's kinds as a person reads them beside the name. */
const KIND_WORDS: Record<string, string> = {
  var: 'variable',
  'local var': 'variable',
  using: 'variable',
  'await using': 'variable',
  'local function': 'function',
  'local class': 'class',
  'primitive type': 'type',
  'external module name': 'module',
  script: 'module',
  'JSX attribute': 'attribute'
};

/** What a completion is, in words: its kind, and that it is deprecated when it is. */
export function completionDetail(entry: Pick<CodeIntelCompletion, 'kind' | 'kindModifiers'>): string {
  const kind = KIND_WORDS[entry.kind] ?? entry.kind;
  const deprecated = (entry.kindModifiers ?? '').split(',').includes('deprecated');
  return deprecated ? `${kind}, deprecated` : kind;
}

/** Places where nothing is asked as a person types: comments always, strings and numbers unless asked for. */
const COMMENTS = new Set(['LineComment', 'BlockComment']);
const LITERALS = new Set(['String', 'TemplateString', 'Number', 'RegExp']);

/** A rendered signature or type, and its documentation below it. */
function intelDom(display: string, documentation?: string, className = ''): HTMLElement {
  const root = document.createElement('div');
  root.className = `cm-intel${className ? ` ${className}` : ''}`;
  const sig = document.createElement('div');
  sig.className = 'cm-intel-sig';
  sig.textContent = display;
  root.append(sig);
  if (documentation) {
    const doc = document.createElement('div');
    doc.className = 'cm-intel-doc';
    doc.textContent = documentation;
    root.append(doc);
  }
  return root;
}

function completionSource(ask: () => CodeIntelAsker | undefined) {
  return async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    const word = ctx.matchBefore(/[\w$]+$/);
    const from = word ? word.from : ctx.pos;
    const before = ctx.state.sliceDoc(Math.max(0, from - 3), from);
    // A member after `.` or `?.`, but not a spread.
    const member = before.endsWith('.') && !before.endsWith('...');
    if (!ctx.explicit && !word && !member) return null;
    const node = syntaxTree(ctx.state).resolveInner(ctx.pos, -1).name;
    if (COMMENTS.has(node) || (!ctx.explicit && LITERALS.has(node))) return null;
    const caret = ctx.pos;
    const got = await answer(ask(), { kind: 'completions', text: ctx.state.doc.toString(), offset: caret });
    if (ctx.aborted || !got?.completions) return null;
    const { entries, truncated } = got.completions;
    // TypeScript's groups (locals, members, globals, keywords) break ties between equally good matches.
    const groups = [...new Set(entries.map((e) => e.sortText))].sort();
    const view = ctx.view;
    /** The entry's signature and documentation, asked for when it is picked in the list, about the text as it is then. */
    const details = async (e: CodeIntelCompletion): Promise<Node | null> => {
      if (!view) return null;
      const state = view.state;
      const got = await answer(ask(), {
        kind: 'completionDetails',
        text: state.doc.toString(),
        offset: state.selection.main.head,
        entry: { name: e.name, ...(e.source ? { source: e.source } : {}) }
      });
      return got?.details ? intelDom(got.details.display, got.details.documentation) : null;
    };
    return {
      from,
      options: entries.map((e) => completionOption(e, from, caret, -Math.min(99, groups.indexOf(e.sortText)), details)),
      // The list does not depend on how much of the name is typed, so it stands while more is: unless it was cut short,
      // when the next letter may bring in what the cut left out.
      ...(truncated ? {} : { validFor: /^[\w$]*$/ })
    };
  };
}

/**
 * One entry of the list. What TypeScript replaces with it, when that is more than the name being typed (a `.` that
 * becomes `?.[...]`, a member that needs `this.`), is kept as distances from where the name starts and from the caret,
 * so it still fits once more of the name has been typed.
 */
export function completionOption(
  e: CodeIntelCompletion,
  from: number,
  caret: number,
  boost: number,
  details: (e: CodeIntelCompletion) => Promise<Node | null>
): Completion {
  const text = e.insertText ?? e.name;
  const lead = e.replacement ? Math.max(0, from - e.replacement.start) : 0;
  const trail = e.replacement ? Math.max(0, e.replacement.start + e.replacement.length - caret) : 0;
  const optional = (e.kindModifiers ?? '').split(',').includes('optional');
  return {
    label: e.name,
    ...(optional ? { displayLabel: `${e.name}?` } : {}),
    type: COMPLETION_TYPES[e.kind] ?? 'text',
    detail: completionDetail(e),
    boost,
    info: () => details(e),
    ...(text !== e.name || lead || trail
      ? {
          apply: (view: EditorView, completion: Completion, start: number, end: number) => {
            const a = Math.max(0, start - lead);
            const b = Math.min(view.state.doc.length, Math.max(end, a) + trail);
            view.dispatch({ ...insertCompletionText(view.state, text, a, b), annotations: pickedCompletion.of(completion) });
          }
        }
      : {})
  };
}

// --- Hover -----------------------------------------------------------------------------------------------------------

/** Puts away signature help, and keeps a hover from opening until the pointer moves. */
const dismiss = StateEffect.define<null>();
/** Keeps a hover from opening until the pointer moves, and leaves signature help be. */
const hush = StateEffect.define<null>();

function hover(ask: () => CodeIntelAsker | undefined, quiet: { on: boolean }): Extension {
  return [
    hoverTooltip(
      async (view, pos, side) => {
        if (quiet.on) return null;
        const doc = view.state.doc;
        const at = side < 0 ? pos - 1 : pos;
        // Only a name has a type worth showing.
        if (at < 0 || at >= doc.length || !/[\w$]/.test(doc.sliceString(at, at + 1))) return null;
        const got = await answer(ask(), { kind: 'hover', text: doc.toString(), offset: at });
        // Typed over, or put away with Escape, while TypeScript answered.
        if (quiet.on || view.state.doc !== doc || !got?.hover) return null;
        const start = Math.min(Math.max(0, got.hover.span.start), doc.length);
        const end = Math.min(Math.max(start, got.hover.span.start + got.hover.span.length), doc.length);
        const { display, documentation } = got.hover;
        return { pos: start, end, above: true, create: () => ({ dom: intelDom(display, documentation, 'cm-intel-hover') }) };
      },
      { hideOnChange: true }
    ),
    // CodeMirror asks again for a hover that was on its way when anything changed: once a person types or presses
    // Escape, nothing opens under a pointer that has not moved since.
    ViewPlugin.fromClass(
      class {
        constructor(readonly view: EditorView) {
          view.dom.addEventListener('mousemove', this.moved);
        }
        moved = () => void (quiet.on = false);
        update(u: ViewUpdate) {
          if (u.docChanged || u.transactions.some((tr) => tr.effects.some((e) => e.is(dismiss) || e.is(hush)))) quiet.on = true;
        }
        destroy() {
          this.view.dom.removeEventListener('mousemove', this.moved);
        }
      }
    )
  ];
}

// --- Signature help --------------------------------------------------------------------------------------------------

interface SignatureShown {
  /** The arguments' span, kept in step with edits: the help closes when the caret leaves it. */
  from: number;
  to: number;
  tooltip: Tooltip;
}

const showSignature = StateEffect.define<{ pos: number; from: number; to: number; signature: CodeIntelSignature } | null>();

/** Which overload, and which of its parameters the caret is on: a variadic one's last parameter takes the rest. */
export function activeParameter(signature: CodeIntelSignature) {
  const item = signature.items[Math.min(Math.max(0, signature.selectedItem), signature.items.length - 1)];
  const last = item.parameters.length - 1;
  const index = item.isVariadic ? Math.min(signature.argumentIndex, last) : signature.argumentIndex;
  return { item, parameter: index >= 0 ? item.parameters[index] : undefined };
}

/** The signature's line with the parameter being written picked out, and that parameter's and the call's documentation. */
export function signatureDom(signature: CodeIntelSignature): HTMLElement {
  const { item, parameter } = activeParameter(signature);
  const root = document.createElement('div');
  root.className = 'cm-intel cm-intel-signature';
  const sig = document.createElement('div');
  sig.className = 'cm-intel-sig';
  if (parameter) {
    const { start, length } = parameter.labelSpan;
    const strong = document.createElement('span');
    strong.className = 'cm-intel-param';
    strong.textContent = item.label.slice(start, start + length);
    sig.append(item.label.slice(0, start), strong, item.label.slice(start + length));
  } else sig.textContent = item.label;
  if (signature.items.length > 1) {
    const count = document.createElement('span');
    count.className = 'cm-intel-count';
    count.textContent = `${signature.items.indexOf(item) + 1} of ${signature.items.length}`;
    sig.append(count);
  }
  root.append(sig);
  for (const text of [parameter?.documentation, item.documentation]) {
    if (!text) continue;
    const doc = document.createElement('div');
    doc.className = 'cm-intel-doc';
    doc.textContent = text;
    root.append(doc);
  }
  return root;
}

const signatureField = StateField.define<SignatureShown | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(dismiss)) return null;
      if (e.is(showSignature)) {
        if (!e.value) return null;
        const { pos, from, to, signature } = e.value;
        const create = () => ({ dom: signatureDom(signature) });
        return { from, to, tooltip: { pos, above: true, create } };
      }
    }
    if (!value) return value;
    if (tr.docChanged) {
      // Typing at either end of the arguments stays inside them. The tooltip keeps its view (the same `create`).
      value = {
        from: tr.changes.mapPos(value.from, -1),
        to: tr.changes.mapPos(value.to, 1),
        tooltip: { ...value.tooltip, pos: tr.changes.mapPos(value.tooltip.pos) }
      };
    }
    const head = tr.state.selection.main.head;
    return head < value.from || head > value.to ? null : value;
  },
  provide: (f) => showTooltip.from(f, (v) => v?.tooltip ?? null)
});

/** Whether a person typed one of `chars` (the last character of what they typed). */
function typed(tr: Transaction, chars: string): boolean {
  if (!tr.isUserEvent('input.type')) return false;
  let hit = false;
  tr.changes.iterChanges((_fa, _ta, _fb, _tb, inserted) => {
    const last = inserted.length ? inserted.sliceString(inserted.length - 1) : '';
    if (last && chars.includes(last)) hit = true;
  });
  return hit;
}

function signatureHelp(ask: () => CodeIntelAsker | undefined): Extension {
  const asker = ViewPlugin.fromClass(
    class {
      /** Whether signature help is wanted: from a typed `(` or `,` until it closes. */
      open = false;
      asked = 0;
      timer: ReturnType<typeof setTimeout> | undefined;
      gone = false;
      constructor(readonly view: EditorView) {}
      update(u: ViewUpdate) {
        const was = u.startState.field(signatureField);
        const now = u.state.field(signatureField);
        const put = u.transactions.some((tr) => tr.effects.some((e) => e.is(dismiss) || (e.is(showSignature) && !e.value)));
        // Put away (Escape, blur), or the caret left the call: nothing more is asked until the next `(` or `,`.
        if (put || (was && !now && !u.transactions.some((tr) => tr.effects.some((e) => e.is(showSignature))))) this.close();
        if (u.transactions.some((tr) => typed(tr, '(,'))) {
          this.open = true;
          this.schedule(30);
        } else if (this.open && u.transactions.some((tr) => typed(tr, ')'))) this.schedule(0);
        else if (this.open && (u.docChanged || u.selectionSet)) this.schedule(150);
      }
      close() {
        this.open = false;
        this.asked++;
        clearTimeout(this.timer);
      }
      schedule(ms: number) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.ask(), ms);
      }
      async ask() {
        const id = ++this.asked;
        const { state } = this.view;
        const head = state.selection.main.head;
        const got = await answer(ask(), { kind: 'signature', text: state.doc.toString(), offset: head });
        // Typed on, moved, or put away meanwhile: the next question is the one that counts.
        if (this.gone || id !== this.asked || this.view.state.doc !== state.doc || this.view.state.selection.main.head !== head) return;
        const signature = got?.signature;
        if (!signature?.items.length) {
          this.open = false;
          if (this.view.state.field(signatureField)) this.view.dispatch({ effects: showSignature.of(null) });
          return;
        }
        const from = Math.min(signature.span.start, head);
        const to = Math.max(signature.span.start + signature.span.length, head);
        this.view.dispatch({ effects: showSignature.of({ pos: head, from, to, signature }) });
      }
      destroy() {
        this.gone = true;
        clearTimeout(this.timer);
      }
    }
  );
  return [
    signatureField,
    asker,
    EditorView.domEventHandlers({
      blur: (_e, view) => {
        if (view.state.field(signatureField)) view.dispatch({ effects: showSignature.of(null) });
        else view.plugin(asker)?.close();
        return false;
      }
    })
  ];
}

// --- The editor's part -----------------------------------------------------------------------------------------------

/**
 * Completions, hover and signature help for a JavaScript or TypeScript file, asked through `ask` (read each time, so
 * the editor can bind it afresh without building the view again).
 */
export function codeIntel(ask: () => CodeIntelAsker | undefined): Extension {
  const quiet = { on: false };
  return [autocompletion({ override: [completionSource(ask)], icons: true }), hover(ask, quiet), signatureHelp(ask)];
}

/**
 * Escape: puts away signature help, and a hover still on its way. True when signature help was showing, so the key is
 * spent on that and not on leaving the editor. Nothing happens in an editor without code intelligence.
 */
export function dismissCodeIntel(view: EditorView): boolean {
  const field = view.state.field(signatureField, false);
  if (field === undefined) return false;
  view.dispatch({ effects: dismiss.of(null) });
  return !!field;
}

/** The effect that keeps a hover from opening again until the pointer moves, for an Escape that closes one. */
export const quietHover = hush.of(null);

/** A diagnostic as the editor marks it: where in the text, and how bad. Suggestions and messages are not shown. */
export interface IntelFinding {
  from: number;
  to: number;
  message: string;
  severity: 'error' | 'warning';
}

/**
 * TypeScript's diagnostics as marks on `doc`, the text they were found in: an exact span, across lines if need be,
 * clamped to the text; a problem with the file as a whole at its start.
 */
export function intelFindings(doc: Text, diagnostics: CodeIntelDiagnostic[]): IntelFinding[] {
  const out: IntelFinding[] = [];
  for (const d of diagnostics) {
    if (d.severity !== 'error' && d.severity !== 'warning') continue;
    const from = d.span ? Math.min(Math.max(0, d.span.start), doc.length) : 0;
    const to = d.span ? Math.min(Math.max(from, d.span.start + d.span.length), doc.length) : 0;
    out.push({ from, to, message: d.message, severity: d.severity });
  }
  return out;
}
