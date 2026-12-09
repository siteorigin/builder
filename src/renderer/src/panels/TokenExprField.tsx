import { useEffect, useId, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import { EditorState, StateEffect, StateField, type Extension, type Range } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  WidgetType,
  hoverTooltip,
  keymap,
  placeholder as cmPlaceholder,
  type DecorationSet
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { findTokenRefs, type TokenRefRange, type TokenVarTarget } from '@shared/token-refs';
import { swatchPaint } from '../components/ColorPick';

/**
 * A Style value's CSS text with the site styles it reads drawn as chips (#4530): `calc(var(--so-space-md) + 1rem)`
 * shows as `calc( [Medium] + 1rem)`, so a variable's name is never shown raw. A chip is one character to the caret:
 * Backspace takes it whole, a click on it chooses another style in its place, and the text around it is edited as
 * usual. The text is checked as it is typed with the project's own check, and saved on Enter or on leaving the field
 * when it passes; text it refuses stays, with the reason, marked not saved, until it is corrected or Escape puts the
 * saved value back.
 */

/** How a chip names its style: its label, what it writes, and a colour style's colour for its swatch. */
export interface ChipInfo {
  label: string;
  detail: string;
  color?: string;
}

/** What the field's owner can do with it: put a style's chip at the caret, and ask about its text and focus. */
export interface TokenExprHandle {
  /** Put this CSS (a `var(...)`) where the caret was, or over what was selected, and go back to the field after it. */
  insert: (text: string) => void;
  /** Whether focus is in the field, or `el` (where focus came from) is part of it. */
  owns: (el: EventTarget | null) => boolean;
  /** The text the field holds now, saved or not. */
  text: () => string;
  /** Put focus back in the field, where its caret was. */
  focus: () => void;
  /** The selection in the text (the caret when empty). */
  caret: () => { from: number; to: number };
  /** Remember the selection now (or, false, forget it), for a style put in once the picker it opens is done. */
  capture: (keep: boolean) => void;
  /** Save a draft left while its picker was open, now the picker has gone without coming back. A press back into the field keeps the draft going. */
  settle: (press?: EventTarget | null) => void;
}

class ChipWidget extends WidgetType {
  constructor(
    readonly ref: TokenRefRange,
    readonly info: ChipInfo
  ) {
    super();
  }
  override eq(other: ChipWidget) {
    return (
      other.ref.name === this.ref.name &&
      other.info.label === this.info.label &&
      other.info.detail === this.info.detail &&
      other.info.color === this.info.color
    );
  }
  toDOM() {
    const chip = document.createElement('span');
    chip.className = 'token-chip';
    chip.dataset.token = this.ref.id;
    chip.setAttribute('aria-label', this.info.detail ? `${this.info.label}, ${this.info.detail}` : this.info.label);
    if (this.info.color !== undefined) {
      const sw = document.createElement('span');
      sw.className = 'token-chip-swatch';
      Object.assign(sw.style, swatchPaint(this.info.color) ?? {});
      sw.setAttribute('aria-hidden', 'true');
      chip.append(sw);
    }
    const name = document.createElement('span');
    name.textContent = this.info.label;
    chip.append(name);
    return chip;
  }
  override ignoreEvent() {
    // Presses on a chip reach the field's own handler, which opens the picker in its place.
    return false;
  }
}

/** A new set of styles to name chips by (a style added, renamed or removed meanwhile). */
const reindex = StateEffect.define<null>();

function chipsField(index: () => ReadonlyMap<string, TokenVarTarget>, info: (ref: TokenRefRange) => ChipInfo) {
  const build = (state: EditorState): DecorationSet => {
    const ranges: Range<Decoration>[] = findTokenRefs(state.doc.toString(), index()).map((ref) =>
      Decoration.replace({ widget: new ChipWidget(ref, info(ref)) }).range(ref.from, ref.to)
    );
    return Decoration.set(ranges);
  };
  return StateField.define<DecorationSet>({
    create: build,
    update: (deco, tr) => (tr.docChanged || tr.effects.some((e) => e.is(reindex)) ? build(tr.state) : deco),
    provide: (f) => [EditorView.decorations.from(f), EditorView.atomicRanges.of((view) => view.state.field(f))]
  });
}

export function TokenExprField({
  value,
  initial,
  caret,
  index,
  info,
  className,
  placeholder,
  ariaLabel,
  describedBy,
  autoFocus,
  clearable,
  check,
  onSet,
  onChip,
  handle,
  words
}: {
  /** The saved text. */
  value: string;
  /** Text to start from instead of the saved text (a chip just put into a draft), with the caret at `at`. */
  initial?: { text: string; at: number };
  /** The selection to start with in the saved text: where it was in the typed field this one takes over from. */
  caret?: { from: number; to: number };
  index: ReadonlyMap<string, TokenVarTarget>;
  info: (ref: TokenRefRange) => ChipInfo;
  className: string;
  placeholder?: string;
  ariaLabel: string;
  describedBy?: string;
  autoFocus?: boolean;
  /** Emptying the field removes the value; otherwise it puts the saved text back. */
  clearable?: boolean;
  /** Why the project would refuse this text, or null. */
  check: (text: string) => string | null;
  onSet: (text: string | null) => unknown;
  /** A chip pressed: choose another style for it. `replace` puts the CSS given in its place. */
  onChip: (chip: HTMLElement, ref: TokenRefRange, replace: (text: string) => void, settle: (press?: EventTarget | null) => void) => void;
  handle?: MutableRefObject<TokenExprHandle | null>;
  /** CSS text as words, chips by name, for the saved value the error names. */
  words: (text: string) => string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const [problem, setProblemState] = useState<string | null>(null);
  const problemRef = useRef<string | null>(null);
  const setProblem = (p: string | null) => {
    problemRef.current = p;
    setProblemState(p);
  };
  const problemId = useId();
  // The latest of everything the editor's handlers read, so the one editor made on mount always sees it.
  const live = useRef({ value, index, info, check, onSet, onChip, clearable });
  live.current = { value, index, info, check, onSet, onChip, clearable };
  const checkText = (text: string) => {
    const t = text.trim();
    const err = t ? live.current.check(t) : null;
    setProblem(err);
    return err;
  };
  // An edit the author has made and not yet saved, with the save as it was when they made it: the size, state and element
  // they were editing, whatever is chosen meanwhile. Nothing is sent for text the author never changed, so a value
  // changed under an untouched field (an undo, the AI, a collaborator) is never written back over.
  const pending = useRef<{ onSet: (text: string | null) => unknown } | null>(null);
  const destroyed = useRef(false);
  const extensionsRef = useRef<Extension[]>([]);
  // The saved value shown afresh: a new state, so nothing before it can be undone back into the field (an undo would
  // bring back text the author never typed, or a draft they put back) and the caret stays where it was.
  const show = (v: EditorView, value: string, at = value.length) => {
    setProblem(null);
    // On one line, as anything typed or pasted is (a new state skips the filter that joins lines).
    const text = value.replace(/\s*[\r\n]+\s*/g, ' ');
    // Never inside a chip: one the caret falls in has it moved to its end.
    let anchor = Math.min(at, text.length);
    const inside = findTokenRefs(text, live.current.index).find((r) => anchor > r.from && anchor < r.to);
    if (inside) anchor = inside.to;
    v.setState(EditorState.create({ doc: text, selection: { anchor }, extensions: extensionsRef.current }));
  };
  const commit = (v: EditorView) => {
    const edit = pending.current;
    if (!edit) return;
    const t = v.state.doc.toString().trim();
    const { value: saved, clearable: canClear } = live.current;
    if (!t) {
      setProblem(null);
      pending.current = null;
      if (canClear) {
        if (saved) edit.onSet(null);
      } else if (saved) show(v, saved);
      return;
    }
    if (checkText(t)) return;
    pending.current = null;
    if (t !== saved) edit.onSet(t);
  };
  const revert = (v: EditorView) => {
    const saved = live.current.value;
    setProblem(null);
    pending.current = null;
    // Afresh even when the text already matches, so Undo has no discarded draft to bring back.
    show(v, saved, Math.min(v.state.selection.main.head, saved.length));
  };
  // A press on a chip, or Alt+Down beside one: choose another style in its place. The choice lands on that very
  // occurrence only while it is still where it was, so an edit meanwhile never moves it onto another.
  const swap = (v: EditorView, ref: TokenRefRange, chip: HTMLElement) => {
    // The text as it was when the choice opened: changed meanwhile (the AI, a collaborator), the chip it was for may be
    // gone or another in its place, so nothing is swapped.
    const doc = v.state.doc;
    live.current.onChip(
      chip,
      ref,
      (text) => {
        if (destroyed.current || v.state.doc !== doc) return;
        const at = findTokenRefs(doc.toString(), live.current.index).find((r) => r.name === ref.name && r.from === ref.from);
        if (!at) return;
        v.dispatch({ changes: { from: at.from, to: at.to, insert: text }, selection: { anchor: at.from + text.length } });
        v.focus();
        commit(v);
      },
      (press) => settle(v, press)
    );
  };
  const settle = (v: EditorView, press?: EventTarget | null) => {
    if (destroyed.current || v.hasFocus) return;
    if (press instanceof Node && v.dom.contains(press)) return;
    commit(v);
  };
  useLayoutEffect(() => {
    const start = initial
      ? { text: initial.text, from: initial.at, to: initial.at }
      : { text: value, from: caret?.from ?? value.length, to: caret?.to ?? value.length };
    // A draft handed over (a chip put into typed text) is the author's edit, to be saved as theirs.
    if (initial) pending.current = { onSet: live.current.onSet };
    const extensions: Extension[] = [
      history(),
      // One line: a line break typed or pasted becomes a space.
      EditorState.transactionFilter.of((tr) => {
        if (!tr.docChanged || tr.newDoc.lines === 1) return tr;
        const text = tr.newDoc.toString().replace(/\s*[\r\n]+\s*/g, ' ');
        return [tr, { changes: { from: 0, to: tr.newDoc.length, insert: text }, sequential: true }];
      }),
      keymap.of([
        {
          key: 'Enter',
          run: (v) => (commit(v), true)
        },
        {
          // The chip beside the caret, from the keyboard: choose another style in its place.
          key: 'Alt-ArrowDown',
          run: (v) => {
            const head = v.state.selection.main.head;
            const refs = findTokenRefs(v.state.doc.toString(), live.current.index);
            const i = refs.findIndex((r) => r.to === head || r.from === head);
            const chip = i < 0 ? null : v.contentDOM.querySelectorAll<HTMLElement>('.token-chip')[i];
            if (!chip) return false;
            swap(v, refs[i], chip);
            return true;
          }
        },
        ...historyKeymap,
        ...defaultKeymap
      ]),
      chipsField(
        () => live.current.index,
        (ref) => live.current.info(ref)
      ),
      hoverTooltip((v, pos) => {
        const ref = findTokenRefs(v.state.doc.toString(), live.current.index).find((r) => pos >= r.from && pos <= r.to);
        if (!ref) return null;
        const i = live.current.info(ref);
        return {
          pos: ref.from,
          end: ref.to,
          above: true,
          create: () => {
            const dom = document.createElement('div');
            dom.className = 'token-chip-tip';
            dom.textContent = i.detail ? `${i.label}, ${i.detail}` : i.label;
            return { dom };
          }
        };
      }),
      EditorView.domEventHandlers({
        keydown: (e, v) => {
          // Escape puts a draft back, and is taken here so the editor never also reads it (as leaving the selection).
          // A field already showing its saved value lets it go on.
          if (e.key !== 'Escape' || e.isComposing) return false;
          if (!pending.current && !problemRef.current) return false;
          e.preventDefault();
          e.stopPropagation();
          revert(v);
          return true;
        },
        mousedown: (e, v) => {
          const chip = e.target instanceof Element ? e.target.closest<HTMLElement>('.token-chip') : null;
          if (!chip) return false;
          e.preventDefault();
          const pos = v.posAtDOM(chip);
          const ref = findTokenRefs(v.state.doc.toString(), live.current.index).find((r) => r.from === pos);
          if (!ref) return false;
          swap(v, ref, chip);
          return true;
        },
        blur: (_e, v) => {
          // Into the picker opened from this field, the draft waits for the choice (or for the picker to go: settle).
          setTimeout(() => {
            if (!destroyed.current && !v.hasFocus && !document.activeElement?.closest('.token-picker')) commit(v);
          });
          return false;
        }
      }),
      EditorView.updateListener.of((u) => {
        if (!u.docChanged) return;
        pending.current ??= { onSet: live.current.onSet };
        checkText(u.state.doc.toString());
      }),
      EditorView.contentAttributes.of({
        'aria-label': ariaLabel,
        'aria-multiline': 'false',
        spellcheck: 'false'
      }),
      ...(placeholder ? [cmPlaceholder(placeholder)] : [])
    ];
    extensionsRef.current = extensions;
    const clamp = (n: number) => Math.min(n, start.text.length);
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({ doc: start.text, selection: { anchor: clamp(start.from), head: clamp(start.to) }, extensions })
    });
    view.current = v;
    if (initial) checkText(initial.text);
    // A draft handed over takes focus, unless the author has gone on to something else meanwhile.
    const elsewhere = document.activeElement && document.activeElement !== document.body;
    if (autoFocus || (initial && !elsewhere)) v.focus();
    // A field that goes while focused saves nothing, as a typed field: Cancel takes its draft away.
    return () => {
      destroyed.current = true;
      v.destroy();
      view.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Describe and mark the field as its problem and its description change.
  useEffect(() => {
    const el = view.current?.contentDOM;
    if (!el) return;
    const by = [problem ? problemId : undefined, describedBy].filter(Boolean).join(' ');
    if (by) el.setAttribute('aria-describedby', by);
    else el.removeAttribute('aria-describedby');
    if (problem) el.setAttribute('aria-invalid', 'true');
    else el.removeAttribute('aria-invalid');
  }, [problem, describedBy, problemId]);
  // The styles chips are named by changed: draw them again.
  useEffect(() => {
    view.current?.dispatch({ effects: reindex.of(null) });
  }, [index, info]);
  // The saved value changed under a field the author has not changed (an undo, the AI): it shows the new one, focused or
  // not. A draft of theirs stays until they save or put it back.
  useEffect(() => {
    const v = view.current;
    if (!v || pending.current) return;
    if (v.state.doc.toString() !== value) show(v, value, Math.min(v.state.selection.main.head, value.length));
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  if (handle)
    handle.current = {
      insert: (text) => {
        const v = view.current;
        if (!v) return;
        const { from, to } = v.state.selection.main;
        v.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length } });
        v.focus();
      },
      owns: (el) => !!view.current && (view.current.hasFocus || (el instanceof Node && view.current.dom.contains(el))),
      text: () => view.current?.state.doc.toString() ?? value,
      focus: () => view.current?.focus(),
      caret: () => {
        const sel = view.current?.state.selection.main;
        return sel ? { from: sel.from, to: sel.to } : { from: value.length, to: value.length };
      },
      // The editor keeps its selection while the picker has focus.
      capture: () => {},
      settle: (press) => {
        if (view.current) settle(view.current, press);
      }
    };
  return (
    <>
      <div ref={host} className={`${className} token-expr`} />
      {problem && (
        <div className="field-error style-custom-error" id={problemId} role="alert">
          {problem}{' '}
          <span className="field-saved">
            Not saved.
            {value && (
              <>
                {' '}
                The saved value is still <bdi>{words(value)}</bdi>.
              </>
            )}
          </span>
        </div>
      )}
    </>
  );
}
