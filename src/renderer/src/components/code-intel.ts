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
  closeCompletion,
  completionKeymap,
  completionStatus,
  insertCompletionText,
  pickedCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult
} from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import { Prec, StateEffect, StateField, type Extension, type Transaction } from '@codemirror/state';
import { EditorView, ViewPlugin, hoverTooltip, keymap, showTooltip, type Tooltip, type ViewUpdate } from '@codemirror/view';
import {
  MAX_CODE_INTEL_TEXT,
  type CodeIntelAnswer,
  type CodeIntelCompletion,
  type CodeIntelQuestion,
  type CodeIntelReply,
  type CodeIntelSignature
} from '@shared/code-intel';
import { activeParameter, completionDetail } from '../lib/code-intel';
import { swatchOption } from './project-completions';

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
          view.dom.addEventListener('mouseleave', this.left);
        }
        moved = () => void (quiet.on = false);
        // Gone from the editor before TypeScript answered: nothing opens behind the pointer. (A hover already open is
        // inside the editor, so moving onto it is not leaving.)
        left = () => void (quiet.on = true);
        update(u: ViewUpdate) {
          if (u.docChanged || u.transactions.some((tr) => tr.effects.some((e) => e.is(dismiss) || e.is(hush)))) quiet.on = true;
        }
        destroy() {
          this.view.dom.removeEventListener('mousemove', this.moved);
          this.view.dom.removeEventListener('mouseleave', this.left);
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
/** Asks for signature help at the caret, as a typed `(` would (Ctrl+Shift+Space). */
const askSignature = StateEffect.define<null>();

/** What a screen reader is told when signature help opens, or when it moves on to another parameter. */
function signatureSaid(signature: CodeIntelSignature, opening: boolean): string {
  const { item, parameter } = activeParameter(signature);
  const at = parameter ? `Parameter ${item.parameters.indexOf(parameter) + 1} of ${item.parameters.length}: ${parameter.label}.` : '';
  return opening ? `${item.label}. ${at}`.trim() : at;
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
      /** The parameter, and the call and overload, last told to a screen reader: moving within them says nothing more. */
      said = '';
      saidCall = '';
      /** Asked for from the keyboard: the answer is said in full, even when it is what is on screen already. */
      explicit = false;
      timer: ReturnType<typeof setTimeout> | undefined;
      gone = false;
      constructor(readonly view: EditorView) {}
      update(u: ViewUpdate) {
        const was = u.startState.field(signatureField);
        const now = u.state.field(signatureField);
        const put = u.transactions.some((tr) => tr.effects.some((e) => e.is(dismiss) || (e.is(showSignature) && !e.value)));
        // Put away (Escape, blur), or the caret left the call: nothing more is asked until the next `(` or `,`.
        if (put || (was && !now && !u.transactions.some((tr) => tr.effects.some((e) => e.is(showSignature))))) this.close();
        if (u.transactions.some((tr) => tr.effects.some((e) => e.is(askSignature)))) {
          this.open = true;
          this.explicit = true;
          this.schedule(0);
        } else if (u.transactions.some((tr) => typed(tr, '(,'))) {
          this.open = true;
          this.schedule(30);
        } else if (this.open && u.transactions.some((tr) => typed(tr, ')'))) this.schedule(0);
        // The caret moved elsewhere before the first answer came: no call of its own is known, so none is followed.
        else if (this.open && !now && !u.docChanged && u.selectionSet) this.close();
        else if (this.open && (u.docChanged || u.selectionSet)) this.schedule(150);
      }
      close() {
        this.open = false;
        this.explicit = false;
        this.said = '';
        this.saidCall = '';
        this.asked++;
        clearTimeout(this.timer);
      }
      schedule(ms: number) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.ask(), ms);
      }
      async ask() {
        const id = ++this.asked;
        const explicit = this.explicit;
        this.explicit = false;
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
        // Opening, asked for, or another call or overload: the signature and its parameter. Otherwise only a new parameter.
        // A call is known by where its arguments start (its line can change as a generic one's types are filled in).
        const call = `${signature.span.start}:${signature.items.indexOf(activeParameter(signature).item)}`;
        const whole = explicit || !this.view.state.field(signatureField) || call !== this.saidCall;
        const parameter = signatureSaid(signature, false);
        const said = signatureSaid(signature, whole);
        const tell = whole || parameter !== this.said;
        this.said = parameter;
        this.saidCall = call;
        this.view.dispatch({
          effects: [showSignature.of({ pos: head, from, to, signature }), ...(tell && said ? [EditorView.announce.of(said)] : [])]
        });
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

// --- The type at the caret ------------------------------------------------------------------------------------------

/** The type at the caret, asked for from the keyboard (F1): what a hover shows, without the pointer. */
const showInfo = StateEffect.define<{ pos: number; display: string; documentation?: string } | null>();

const infoField = StateField.define<Tooltip | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(dismiss)) return null;
      if (e.is(showInfo)) {
        if (!e.value) return null;
        const { pos, display, documentation } = e.value;
        return { pos, above: true, create: () => ({ dom: intelDom(display, documentation, 'cm-intel-hover') }) };
      }
    }
    // It is about the caret as it was: any edit or move puts it away.
    return value && (tr.docChanged || tr.selection) ? null : value;
  },
  provide: (f) => showTooltip.from(f)
});

/**
 * F1: shows and says the type and documentation of the name at the caret, or says there is none. An answer comes only
 * for the question last asked, and not once the text or the caret has moved, Escape was pressed or the editor lost focus.
 */
function caretInfo(ask: () => CodeIntelAsker | undefined): Extension {
  const asker = ViewPlugin.fromClass(
    class {
      asked = 0;
      gone = false;
      constructor(readonly view: EditorView) {}
      update(u: ViewUpdate) {
        if (u.docChanged || u.selectionSet || u.transactions.some((tr) => tr.effects.some((e) => e.is(dismiss)))) this.asked++;
      }
      async ask() {
        const id = ++this.asked;
        const { state } = this.view;
        const head = state.selection.main.head;
        const got = await answer(ask(), { kind: 'hover', text: state.doc.toString(), offset: head });
        if (this.gone || id !== this.asked) return;
        if (!got?.hover) {
          this.view.dispatch({ effects: [showInfo.of(null), EditorView.announce.of('No type to show at the caret.')] });
          return;
        }
        const { display, documentation } = got.hover;
        const said = [display, documentation].filter(Boolean).join('. ');
        this.view.dispatch({ effects: [showInfo.of({ pos: head, display, documentation }), EditorView.announce.of(said)] });
      }
      destroy() {
        this.gone = true;
      }
    }
  );
  return [
    infoField,
    asker,
    keymap.of([{ key: 'F1', preventDefault: true, run: (view) => (void view.plugin(asker)?.ask(), true) }]),
    EditorView.domEventHandlers({
      blur: (_e, view) => {
        const plugin = view.plugin(asker);
        if (plugin) plugin.asked++;
        if (view.state.field(infoField, false)) view.dispatch({ effects: showInfo.of(null) });
        return false;
      }
    })
  ];
}

// --- The editor's part -----------------------------------------------------------------------------------------------

/**
 * Hover and signature help for a JavaScript or TypeScript file, asked through `ask` (read each time, so the editor can
 * bind it afresh without building the view again). Its completions come with the editor's list (editorCompletions).
 */
export function codeIntel(ask: () => CodeIntelAsker | undefined): Extension {
  const quiet = { on: false };
  return [
    // What the pointer shows, from the keyboard: signature help where the caret is (and F1, the type at the caret).
    keymap.of([{ key: 'Ctrl-Shift-Space', run: (view) => (view.dispatch({ effects: askSignature.of(null) }), true) }]),
    hover(ask, quiet),
    signatureHelp(ask),
    caretInfo(ask)
  ];
}

/**
 * The editor's completion list (the one CodeMirror allows): what the project offers where the caret is somewhere it
 * completes (#4629), and TypeScript's answer anywhere else, when the editor asks TypeScript (`ask`).
 */
export function editorCompletions({
  project,
  ask
}: {
  project?: (ctx: CompletionContext) => CompletionResult | null | undefined;
  ask?: () => CodeIntelAsker | undefined;
}): Extension {
  const typescript = ask ? completionSource(ask) : null;
  return [
    autocompletion({
      override: [
        async (ctx) => {
          // Locked while a save runs: nothing is offered that a pick would change.
          if (ctx.state.readOnly) return null;
          const own = project?.(ctx);
          if (own !== undefined) return own;
          return typescript ? typescript(ctx) : null;
        }
      ],
      defaultKeymap: false,
      addToOptions: [swatchOption]
    }),
    // The list's own keys but Escape, which the editor's Escape handles in its order (dismissCompletion).
    Prec.highest(keymap.of(completionKeymap.filter((binding) => binding.key !== 'Escape')))
  ];
}

/**
 * Escape: closes the completion list. True when the list was on screen, so the key is spent on that. One still being
 * asked for, with nothing on screen yet, is called off without spending the key on it.
 */
export function dismissCompletion(view: EditorView): boolean {
  if (!completionStatus(view.state)) return false;
  // On screen, even while it is being asked for again (shown dimmed until the new list comes).
  const shown = !!view.dom.querySelector('.cm-tooltip-autocomplete');
  closeCompletion(view);
  return shown;
}

/**
 * Escape: puts away signature help and the type at the caret, and a hover still on its way. True when either was
 * showing, so the key is spent on that and not on leaving the editor. Nothing happens in an editor without code
 * intelligence.
 */
export function dismissCodeIntel(view: EditorView): boolean {
  const field = view.state.field(signatureField, false);
  if (field === undefined) return false;
  const shown = !!field || !!view.state.field(infoField, false);
  view.dispatch({ effects: dismiss.of(null) });
  return shown;
}

/** The effect that keeps a hover from opening again until the pointer moves, for an Escape that closes one. */
export const quietHover = hush.of(null);
