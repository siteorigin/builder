import { visitorStepKey, type KeyChord } from '@shared/preview-keys';

/**
 * Who Undo and Redo belong to, from what has focus and the editor's mode.
 *
 * A text field keeps its own text history: a field in the editor or a dialog, a visitor's form field in
 * Preview, and site copy being edited on the canvas. Authoring surfaces (Layers, the toolbar, the canvas in
 * Edit mode) undo the project. Where neither applies (a dialog's button, an open menu, another frame), nothing
 * happens, so the browser never undoes a field that no longer has focus.
 */
export type HistoryOwner = 'project' | 'text' | 'none';

/**
 * What has focus in the editor window. `text`: a control in the editor document that takes typing.
 * `canvas`: the site preview frame. `component`: a theme component shown from the Components tab (#3470), or an
 * artboard of Design Variations (#5175), each a visitor's page of its own. `frame`: any other frame. `other`: anything else (a Layers row, a button, the page itself).
 */
export type FocusedSurface = 'text' | 'canvas' | 'frame' | 'component' | 'variations' | 'other';

export interface HistoryContext {
  /** A project is open in the editor (not the Welcome screen). */
  editor: boolean;
  mode: 'edit' | 'preview';
  /** Site copy is being edited on the canvas. */
  inlineEdit: boolean;
  /** A text field inside the preview frame has focus, as the page reports it. It can only keep history in that field, never start a project change. */
  frameText: boolean;
  /** A dialog or menu is open. */
  overlay: boolean;
  focus: FocusedSurface;
}

/** Input types that take typing, and so have a text history of their own. */
const TEXT_INPUT_TYPES = new Set([
  'text',
  'search',
  'email',
  'url',
  'tel',
  'password',
  'number',
  'date',
  'datetime-local',
  'month',
  'time',
  'week'
]);

/**
 * Classify the focused element (`document.activeElement`, or a key's target). Only controls that take typing
 * are `text`: a select, a checkbox or a colour well has no text history, so Undo there is the project's.
 *
 * A field marked `data-empty-history="project"` (the AI chat composer, #2758) holds no draft of its own once empty:
 * it clears itself when a message is sent and keeps focus, so Undo there is the project's, as it is everywhere else
 * that takes no typing. With text in it, Undo stays with the text.
 */
export function focusedSurface(
  el:
    | {
        tagName: string;
        type?: string;
        value?: string;
        dataset?: Record<string, string | undefined>;
        isContentEditable?: boolean;
        closest?: (selector: string) => unknown;
      }
    | null
    | undefined
): FocusedSurface {
  if (!el) return 'other';
  if ((el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') && el.dataset?.emptyHistory === 'project' && el.value === '') return 'other';
  if (el.tagName === 'TEXTAREA' || el.isContentEditable || (el.tagName === 'INPUT' && TEXT_INPUT_TYPES.has(el.type ?? 'text')))
    return 'text';
  // A theme component shown from the Components tab (#3470) in a frame of its own, or a branch's page on Design
  // Variations (#5175): the author's to scroll and try, and Escape leaves it.
  if (el.tagName === 'IFRAME')
    return el.closest?.('.frame-box')
      ? 'canvas'
      : el.closest?.('.cmp-preview-frame')
        ? 'component'
        : el.closest?.('.variations-frame')
          ? 'variations'
          : 'frame';
  return 'other';
}

export function historyOwner(c: HistoryContext): HistoryOwner {
  if (c.focus === 'text') return 'text';
  if (!c.editor || c.overlay || c.focus === 'frame') return 'none';
  // A theme component shown on its own is a visitor's page, as the canvas is in Preview: its fields keep their text.
  if (c.focus === 'component' || c.focus === 'variations') return 'text';
  // The preview frame is the visitor's in Preview, the edit's while site copy is being edited, and a field's
  // while one on the page has focus.
  if (c.focus === 'canvas') return c.mode === 'preview' || c.inlineEdit || c.frameText ? 'text' : 'project';
  return 'project';
}

/**
 * Edit → Undo or Redo. `fromKey`: the menu was reached by its key (Cmd/Ctrl+Z and so on), which happens only
 * when nothing on the page took the key. Every key press that undoes the project is already run by a keyboard
 * handler (the editor's own, or the main process's forwarded copy while the canvas has focus), so the menu's copy
 * of a key press only ever undoes text, never a second project step.
 */
export function menuHistoryOwner(c: HistoryContext, fromKey: boolean): HistoryOwner {
  const owner = historyOwner(c);
  return owner === 'project' && fromKey ? 'none' : owner;
}

/**
 * Shortcuts that still work from a visitor's page or a field on the page: they open editor panels or save, and never
 * change the site or its text. Edit with AI is one too, on whatever key the author gave it (`askAi`).
 */
// `b` is Back to Author view from a View as preview (#5206): the main process hands it on only with Shift held.
const PREVIEW_KEYS = new Set(['k', 's', 'e', 'f', 't', 'b', ',', '/', '\\', '|']);

/**
 * Back or Forward through the visitor's journey, for a key press forwarded while the preview frame has focus: only
 * in Preview, with no editor menu or dialog open. It never reaches project Undo, which has keys of its own.
 */
export function forwardedVisitorStep(c: HistoryContext, k: KeyChord, mac: boolean): 'back' | 'forward' | null {
  const dir = visitorStepKey(k, mac);
  return dir && c.editor && c.focus === 'canvas' && c.mode === 'preview' && !c.overlay ? dir : null;
}

/**
 * Whether a canvas command's key (its zoom, or the switch between Edit and Preview, #4198) forwarded while the preview
 * frame had focus runs: from the page in Edit and in Preview alike, but never from text being typed there (a visitor's
 * field, or site copy edited on the page), and not under an editor menu or dialog, which keeps the keyboard.
 */
export function forwardedCanvasCommandRuns(c: HistoryContext): boolean {
  // From a page on Design Variations (#5175) too: the stage takes the zoom keys, and refuses the rest.
  if (c.editor && c.focus === 'variations') return !c.overlay;
  return c.editor && c.focus === 'canvas' && !c.overlay && !c.inlineEdit && !c.frameText;
}

/**
 * Whether cursor chat's `/` (#4646) forwarded while the preview frame had focus may open a remark: in Edit only (in
 * Preview the page is the visitor's, and its own `/` stays its own), never from text being typed there (a field on the
 * page, or site copy edited on it), and not under an editor menu or dialog, which keeps the keyboard. The page has to
 * say as well that it took the press away from its own fields (lib/live-cursor.ts slashOnPage).
 */
export function forwardedCursorChatRuns(c: HistoryContext): boolean {
  return c.editor && c.focus === 'canvas' && c.mode === 'edit' && !c.overlay && !c.inlineEdit && !c.frameText;
}

/**
 * Whether an editor shortcut forwarded by the main process (the preview frame had focus, so the editor's own
 * keydown handler could not see it) should run. In Preview the page is the visitor's, and a text field on the
 * page keeps its keys in Edit mode too: Undo, Delete and paste belong to the field, never to the project. While
 * an editor menu or dialog is open, only the editor-wide shortcuts run, as from the editor itself. While site
 * copy is edited on the page, only Save runs: it hands that text back and saves it.
 *
 * Delete and Backspace never run from the page (#1361): what has focus there can be any of the website's own controls
 * (a link or button reached with Tab), and nothing here can tell it from the selection. They remove the selection from
 * Layers, its chip and the canvas around the page (lib/clip-keys), which a click on the page hands the keyboard to
 * (see Canvas's `select`).
 */
export function forwardedKeyRuns(c: HistoryContext, key: string, mod: boolean, askAi = false): boolean {
  // From a theme component shown on its own (#3470), only the keys that leave it: Escape closes it, F6 moves to the next
  // pane. Not under an editor menu or dialog, which keeps the keyboard.
  if (c.editor && (c.focus === 'component' || c.focus === 'variations')) return !mod && (key === 'Escape' || key === 'F6') && !c.overlay;
  if (!c.editor || c.focus !== 'canvas') return false;
  // F6 moves out of the page to the next pane, in Preview and from text being edited on the page as well: it types
  // nothing. Not under an editor menu or dialog, which keeps the keyboard.
  if (key === 'F6') return !mod && !c.overlay;
  if (c.inlineEdit) return mod && key.toLowerCase() === 's';
  // Shift or Alt held is still the editor's Delete (Editor's handleShortcut), so only Cmd/Ctrl makes it another key.
  if (!mod && (key === 'Delete' || key === 'Backspace')) return false;
  // Cut (#4170) removes the selection as Delete does, and never from the page either: its focus can be on one of the
  // website's own fields, whose text ⌘X cuts. Once the author has picked something there, focus is the editor's.
  if (mod && !askAi && key.toLowerCase() === 'x') return false;
  if (c.mode === 'edit' && !c.frameText && !c.overlay) return true;
  return mod ? askAi || PREVIEW_KEYS.has(key.toLowerCase()) : key === 'Escape';
}

/**
 * Enter held down on a button that undoes or redoes the project: each repeat would be a click of its own, and a click
 * is a separate press, which waits its turn while a step is on its way (#4058). The repeat is run as a held key's
 * instead (`run(true)`), dropped while a step is on its way, so letting go stops within a step of what the editor
 * shows (#1452). Any other key is the button's as usual.
 */
export function historyKeyRepeat(e: { key: string; repeat: boolean; preventDefault: () => void }, run: (repeat: boolean) => void): void {
  if (e.key !== 'Enter' || !e.repeat) return;
  e.preventDefault();
  run(true);
}
