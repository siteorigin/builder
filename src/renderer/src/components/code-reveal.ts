/**
 * Where a jump lands in the code editor (#4630): a brief band on the line gone to, and the places a file was opened at,
 * followed as the text is edited so stepping through them still finds each one.
 */
import { Annotation, StateEffect, StateField, type EditorState, type Extension, type Text } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';

/** A place in a file: a line, and a column on it, each from 1. */
export type CodeSpot = { line: number; column?: number };

/** Marks a change that came from outside the editor (revert, reload), so it is not reported back as an edit. */
export const external = Annotation.define<boolean>();

/** How long the band stays: its fade in SourceModal.css ends inside it. */
export const FLASH_MS = 1400;

const flashAt = StateEffect.define<number | null>();

// `turn` alternates the class, so a second jump to a line still flashing starts the fade again.
const flashField = StateField.define<{ pos: number; turn: number } | null>({
  create: () => null,
  update(value, tr) {
    let next = value && tr.docChanged ? { ...value, pos: tr.changes.mapPos(value.pos) } : value;
    for (const e of tr.effects) if (e.is(flashAt)) next = e.value === null ? null : { pos: e.value, turn: next ? 1 - next.turn : 0 };
    return next;
  },
  provide: (field) =>
    EditorView.decorations.compute([field], (state) => {
      const value = state.field(field);
      if (!value) return Decoration.none;
      return Decoration.set(Decoration.line({ class: `cm-flash cm-flash-${value.turn}` }).range(state.doc.lineAt(value.pos).from));
    })
});

const flashTimer = ViewPlugin.fromClass(
  class {
    timer: ReturnType<typeof setTimeout> | undefined;
    constructor(readonly view: EditorView) {}
    update(u: ViewUpdate) {
      if (!u.transactions.some((tr) => tr.effects.some((e) => e.is(flashAt) && e.value !== null))) return;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.view.dispatch({ effects: flashAt.of(null) }), FLASH_MS);
    }
    destroy() {
      clearTimeout(this.timer);
    }
  }
);

/**
 * The places being stepped through: `at` is where each is now, `first` and `doc` where each was and in what text when
 * they were read. `at` is null once other text has taken that one's place, where their lines say nothing.
 */
type Held = { source: readonly CodeSpot[]; at: number[] | null; first: number[]; doc: Text };

const trackSpots = StateEffect.define<Held>();

const spotsField = StateField.define<Held | null>({
  create: () => null,
  update(value, tr) {
    let next = value;
    if (next?.at && tr.docChanged) {
      // Where the whole text is rewritten (a revert, a reload, Undo of either) there is nothing to follow: the places
      // are known again only when it is the text they were read in. Otherwise a line broken at a place takes it along.
      let rewritten = !!tr.annotation(external);
      tr.changes.iterChangedRanges((from, to) => (rewritten ||= from === 0 && to === tr.startState.doc.length));
      const at = rewritten ? (tr.newDoc.eq(next.doc) ? next.first : null) : next.at.map((p) => tr.changes.mapPos(p, 1));
      next = { ...next, at };
    }
    for (const e of tr.effects) if (e.is(trackSpots)) next = e.value;
    return next;
  }
});

/** Whether this update replaced the text with a version the places are not known in. */
export const spotsLost = (u: ViewUpdate): boolean => !!u.startState.field(spotsField)?.at && u.state.field(spotsField)?.at === null;

export const codeReveal: Extension = [flashField, flashTimer, spotsField];

/** The places a view holds, for the view built to replace it. */
export const heldSpots = (state: EditorState) => ({ held: state.field(spotsField), text: state.doc });

/** Put them in the new view; false when it holds other text, where they are not known. */
export function restoreSpots(view: EditorView, kept: ReturnType<typeof heldSpots> | null): boolean {
  if (!kept?.held?.at) return true;
  if (!view.state.doc.eq(kept.text)) return false;
  view.dispatch({ effects: trackSpots.of(kept.held) });
  return true;
}

/** The position of a 1-based line and a 0-based column, kept inside the text. */
export function positionAt(state: EditorState, line: number, column: number): number {
  const at = state.doc.line(Math.min(Math.max(1, line), state.doc.lines));
  return Math.min(at.from + Math.max(0, column), at.to);
}

/** Put the caret at `pos`, bring its line to the middle and flash it. */
export function revealAt(view: EditorView, pos: number) {
  view.dispatch({ selection: { anchor: pos }, effects: [EditorView.scrollIntoView(pos, { y: 'center' }), flashAt.of(pos)] });
}

/**
 * Where spot `index` of `spots` is now. The first ask for a list reads every place from its line and column
 * (`columnOf`, from 0); later asks for the same list find them where the edits since have moved them.
 */
export function spotPosition(view: EditorView, spots: readonly CodeSpot[], index: number, columnOf: (s: CodeSpot) => number): number {
  const held = view.state.field(spotsField);
  if (held?.source === spots && held.at) return held.at[index] ?? 0;
  const at = spots.map((s) => positionAt(view.state, s.line, columnOf(s)));
  view.dispatch({ effects: trackSpots.of({ source: spots, at, first: at, doc: view.state.doc }) });
  return at[index] ?? 0;
}
