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
}

class ChipWidget extends WidgetType {
  constructor(
    readonly ref: TokenRefRange,
    readonly info: ChipInfo
  ) {
    super();
  }
  eq(other: ChipWidget) {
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
  ignoreEvent() {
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
  onChip: (chip: HTMLElement, ref: TokenRefRange, replace: (text: string) => void) => void;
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
  const commit = (v: EditorView) => {
    const t = v.state.doc.toString().trim();
    const { value: saved, clearable: canClear } = live.current;
    if (!t) {
      setProblem(null);
      if (canClear) {
        if (saved) live.current.onSet(null);
      } else if (saved) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: saved } });
      return;
    }
    if (checkText(t)) return;
    if (t !== saved) live.current.onSet(t);
  };
  const revert = (v: EditorView) => {
    const saved = live.current.value;
    setProblem(null);
    if (v.state.doc.toString() !== saved)
      v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: saved }, selection: { anchor: saved.length } });
  };
  useLayoutEffect(() => {
    const start = initial ?? { text: value, at: value.length };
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
          if (v.state.doc.toString() === live.current.value && !problemRef.current) return false;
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
          live.current.onChip(chip, ref, (text) => {
            // The chip as it is when the choice lands, the nearest of its name: the text may have moved around it meanwhile.
            const same = findTokenRefs(v.state.doc.toString(), live.current.index).filter((r) => r.name === ref.name);
            const at = same.sort((a, b) => Math.abs(a.from - ref.from) - Math.abs(b.from - ref.from))[0];
            if (!at) return;
            v.dispatch({ changes: { from: at.from, to: at.to, insert: text }, selection: { anchor: at.from + text.length } });
            v.focus();
            commit(v);
          });
          return true;
        },
        blur: (_e, v) => {
          // Into the picker opened from this field, the draft waits for the choice.
          setTimeout(() => {
            if (!v.hasFocus && !document.activeElement?.closest('.token-picker')) commit(v);
          });
          return false;
        }
      }),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) checkText(u.state.doc.toString());
      }),
      EditorView.contentAttributes.of({
        'aria-label': ariaLabel,
        'aria-multiline': 'false',
        spellcheck: 'false'
      }),
      ...(placeholder ? [cmPlaceholder(placeholder)] : [])
    ];
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({ doc: start.text, selection: { anchor: Math.min(start.at, start.text.length) }, extensions })
    });
    view.current = v;
    if (initial) checkText(initial.text);
    if (autoFocus || initial) v.focus();
    return () => {
      // A draft that passes is saved as the field goes while focused, as a typed field's is (left, it was saved on blur).
      if (v.hasFocus) commit(v);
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
  // The saved value changed under a field that holds no draft of its own (an undo, the AI): it shows the new one.
  useEffect(() => {
    const v = view.current;
    if (!v || v.hasFocus || problemRef.current) return;
    if (v.state.doc.toString() !== value) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } });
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
      focus: () => view.current?.focus()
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
