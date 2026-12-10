import { describe, expect, it } from 'vitest';
import {
  focusedSurface,
  forwardedCanvasCommandRuns,
  forwardedKeyRuns,
  historyOwner,
  menuHistoryOwner,
  type HistoryContext
} from '../../src/renderer/src/lib/history';
import { COMMAND_MENU_ECHO_MS, commandMenuKeyCopy, historyExpectation, isCommandMenuKey, menuKeyCopy } from '../../src/main/history-keys';
import { keyboardLeavesPage } from '../../src/renderer/src/lib/clip-keys';

const ctx = (over: Partial<HistoryContext> = {}): HistoryContext => ({
  editor: true,
  mode: 'edit',
  inlineEdit: false,
  frameText: false,
  overlay: false,
  focus: 'other',
  ...over
});
const visitor = ctx({ mode: 'preview', focus: 'canvas' });
/** What Edit → Undo does, chosen from the menu (`click`) and reached by its key (`key`). */
const menu = (c: HistoryContext) => ({ click: menuHistoryOwner(c, false), key: menuHistoryOwner(c, true) });

describe('undo and redo routing', () => {
  it('lets only Escape and F6 through from a theme component shown from the Components tab, whose own fields keep their text history (#3470)', () => {
    const frame = (inside: string) => ({ tagName: 'IFRAME', closest: (sel: string) => (sel === inside ? {} : null) });
    expect(focusedSurface(frame('.cmp-preview-frame'))).toBe('component');
    expect(focusedSurface(frame('.frame-box'))).toBe('canvas');
    expect(focusedSurface(frame('.studio-board-frame'))).toBe('frame');
    for (const mode of ['edit', 'preview'] as const) {
      const shown = ctx({ mode, focus: 'component' });
      for (const key of ['Escape', 'F6']) expect(forwardedKeyRuns(shown, key, false)).toBe(true);
      for (const key of ['z', 'y', 'c', 'v', 'd', 'k', 's']) expect(forwardedKeyRuns(shown, key, true)).toBe(false);
      for (const key of ['Delete', 'Backspace', 'ArrowUp']) expect(forwardedKeyRuns(shown, key, false)).toBe(false);
      expect(forwardedKeyRuns(shown, 'L', true, true)).toBe(false);
      // A dialog or menu over it keeps the keyboard.
      expect(forwardedKeyRuns({ ...shown, overlay: true }, 'Escape', false)).toBe(false);
      expect(menu(shown)).toEqual({ click: 'text', key: 'text' });
      expect(historyOwner(shown)).toBe('text');
      // F6 is held by a dialog or menu over it too.
      expect(forwardedKeyRuns({ ...shown, overlay: true }, 'F6', false)).toBe(false);
    }
    expect(forwardedKeyRuns(ctx({ editor: false, focus: 'component' }), 'Escape', false)).toBe(false);
  });

  it('lets Escape, F6 and the zoom keys through from a page on Design Variations, and nothing that edits (#5175)', () => {
    const frame = (inside: string) => ({ tagName: 'IFRAME', closest: (sel: string) => (sel === inside ? {} : null) });
    expect(focusedSurface(frame('.variations-frame'))).toBe('variations');
    const shown = ctx({ focus: 'variations' });
    for (const key of ['Escape', 'F6']) expect(forwardedKeyRuns(shown, key, false)).toBe(true);
    for (const key of ['z', 'y', 'c', 'v', 'd']) expect(forwardedKeyRuns(shown, key, true)).toBe(false);
    for (const key of ['Delete', 'Backspace']) expect(forwardedKeyRuns(shown, key, false)).toBe(false);
    expect(historyOwner(shown)).toBe('text');
    // The stage's zoom, from the page; a dialog or menu over it keeps the keyboard.
    expect(forwardedCanvasCommandRuns(shown)).toBe(true);
    expect(forwardedCanvasCommandRuns({ ...shown, overlay: true })).toBe(false);
    expect(forwardedKeyRuns({ ...shown, overlay: true }, 'Escape', false)).toBe(false);
  });

  it('leaves a visitor’s typing in Preview to the page, from the forwarded key and from the Edit menu', () => {
    // The reported bug: Cmd+Z in a Preview form field undid the project (and removed the form).
    for (const key of ['z', 'Z', 'y']) expect(forwardedKeyRuns(visitor, key, true)).toBe(false);
    expect(menu(visitor)).toEqual({ click: 'text', key: 'text' });
    // Whatever on the page has focus: a field, a button, the page itself.
    expect(menu({ ...visitor, frameText: true })).toEqual({ click: 'text', key: 'text' });
  });

  it('never lets a visitor’s keys edit the project in Preview, but keeps the editor-wide shortcuts', () => {
    for (const page of [visitor, { ...visitor, frameText: true }]) {
      for (const key of ['Delete', 'Backspace']) expect(forwardedKeyRuns(page, key, false)).toBe(false);
      for (const key of ['z', 'd', 'c', 'v', 'ArrowUp', 'ArrowDown']) expect(forwardedKeyRuns(page, key, true)).toBe(false);
    }
    for (const key of ['k', 'K', 's', 'S', 'e', ',', '\\', '|']) expect(forwardedKeyRuns(visitor, key, true)).toBe(true);
    expect(forwardedKeyRuns(visitor, 'Escape', false)).toBe(true);
  });

  it('runs Ask AI from a visitor’s page or a field on it on whatever key it has, and no longer on J once moved (#750)', () => {
    for (const page of [visitor, { ...visitor, frameText: true }, ctx({ focus: 'canvas', overlay: true })]) {
      for (const key of ['L', '7', 'q']) expect(forwardedKeyRuns(page, key, true, true)).toBe(true);
      expect(forwardedKeyRuns(page, 'j', true, false)).toBe(false);
    }
    // Typing on the page keeps its keys: only Save runs while site copy is edited. Off the canvas, nothing forwarded runs.
    expect(forwardedKeyRuns(ctx({ focus: 'canvas', inlineEdit: true }), 'L', true, true)).toBe(false);
    expect(forwardedKeyRuns(ctx({ focus: 'other' }), 'L', true, true)).toBe(false);
    expect(forwardedKeyRuns(ctx({ editor: false, focus: 'canvas' }), 'L', true, true)).toBe(false);
  });

  it('undoes the project from the canvas in Edit mode exactly once', () => {
    const canvas = ctx({ focus: 'canvas' });
    for (const key of ['z', 'y']) expect(forwardedKeyRuns(canvas, key, true)).toBe(true);
    // The forwarded key undoes the project; the menu's copy of that key press must not undo a second step.
    expect(menu(canvas)).toEqual({ click: 'project', key: 'none' });
  });

  it('never deletes the selection with a key pressed on the page, whatever on it has focus (#1361)', () => {
    // The reported bug: Split hero selected in Layers, the header's About link reached with Tab, and Backspace or Delete
    // removed the hero. The page reports no field there, so only the forwarded key's own routing can keep it.
    const canvas = ctx({ focus: 'canvas' });
    for (const key of ['Delete', 'Backspace']) expect(forwardedKeyRuns(canvas, key, false)).toBe(false);
    // Shift or Alt held is still Delete to the editor (only Cmd/Ctrl makes another key), and is still not the page's to run.
    for (const askAi of [false, true])
      for (const key of ['Delete', 'Backspace']) expect(forwardedKeyRuns(canvas, key, false, askAi)).toBe(false);
    // The editor's other keys still run from there, and so do Cmd/Ctrl with these two (none is a shortcut of the editor's).
    for (const key of ['z', 'd', 'c', 'v', 'g']) expect(forwardedKeyRuns(canvas, key, true)).toBe(true);
    expect(forwardedKeyRuns(canvas, 'Escape', false)).toBe(true);
    for (const key of ['Delete', 'Backspace']) expect(forwardedKeyRuns(canvas, key, true)).toBe(true);
  });

  it('takes the keyboard back from the page for a pointer pick taken at once, or an edit Enter or Escape ended (#1361)', () => {
    const at = { frameFocused: true, mode: 'edit', inlineEdit: false };
    const pick = { pointer: true, picked: true, held: false };
    expect(keyboardLeavesPage(at, pick)).toBe(true);
    // No pick: Enter or Escape ended an edit of the page's text, which kept the focus.
    expect(keyboardLeavesPage(at)).toBe(true);
    // A pick from the keyboard, one that selected nothing, and one held for a save and taken later.
    for (const p of [
      { ...pick, pointer: false },
      { ...pick, pointer: undefined },
      { ...pick, pointer: 'true' },
      { ...pick, picked: false },
      { ...pick, held: true }
    ])
      expect(keyboardLeavesPage(at, p)).toBe(false);
    // Nothing once the page no longer has the keyboard (Layers or another panel does), in Preview, or while its text is edited.
    for (const a of [
      { ...at, frameFocused: false },
      { ...at, mode: 'preview' },
      { ...at, inlineEdit: true }
    ]) {
      expect(keyboardLeavesPage(a, pick)).toBe(false);
      expect(keyboardLeavesPage(a)).toBe(false);
    }
  });

  it('keeps inline site copy’s own history while it is being edited', () => {
    const inline = ctx({ focus: 'canvas', inlineEdit: true });
    for (const key of ['z', 'y', 'c', 'v', 'd']) expect(forwardedKeyRuns(inline, key, true)).toBe(false);
    for (const key of ['Delete', 'Backspace']) expect(forwardedKeyRuns(inline, key, false)).toBe(false);
    expect(menu(inline)).toEqual({ click: 'text', key: 'text' });
    // Save still runs: it hands the text being edited back and saves it. Nothing else of the editor's does.
    for (const key of ['s', 'S']) expect(forwardedKeyRuns(inline, key, true)).toBe(true);
    for (const key of ['k', 'e', 'j', '\\']) expect(forwardedKeyRuns(inline, key, true)).toBe(false);
    expect(forwardedKeyRuns(inline, 's', false)).toBe(false);
    expect(forwardedKeyRuns(inline, 'Escape', false)).toBe(false);
  });

  it('leaves a field on the canvas its own history in Edit mode too, whichever way Undo arrives', () => {
    // A field reached with Tab while editing: Edit → Undo clicked with the mouse used to undo its typing, and must not undo the project.
    const field = ctx({ focus: 'canvas', frameText: true });
    expect(menu(field)).toEqual({ click: 'text', key: 'text' });
    for (const key of ['z', 'y', 'v', 'd']) expect(forwardedKeyRuns(field, key, true)).toBe(false);
    for (const key of ['Delete', 'Backspace']) expect(forwardedKeyRuns(field, key, false)).toBe(false);
    expect(forwardedKeyRuns(field, 'k', true)).toBe(true);
    // The page's report only ever withholds project history; it never grants it.
    expect(historyOwner(ctx({ focus: 'other', frameText: true }))).toBe('project');
    expect(historyOwner(ctx({ focus: 'frame', frameText: true }))).toBe('none');
  });

  it('undoes the project from Layers and the rest of the editor from the Edit menu; their keys are the editor’s own', () => {
    for (const mode of ['edit', 'preview'] as const) {
      // Cmd+Z there is handled by the editor's keydown handler, so the menu's copy of a key press does nothing more.
      expect(menu(ctx({ mode }))).toEqual({ click: 'project', key: 'none' });
      // A field on the page reported earlier has no say once the canvas has lost focus.
      expect(menu(ctx({ mode, frameText: true }))).toEqual({ click: 'project', key: 'none' });
    }
  });

  it('keeps text history in the editor’s own fields, a dialog’s and Welcome’s', () => {
    for (const c of [ctx({ focus: 'text' }), ctx({ focus: 'text', overlay: true }), ctx({ focus: 'text', editor: false })])
      expect(menu(c)).toEqual({ click: 'text', key: 'text' });
  });

  it('does nothing where neither history applies', () => {
    for (const c of [ctx({ overlay: true }), ctx({ focus: 'frame' }), ctx({ editor: false }), ctx({ editor: false, focus: 'canvas' })])
      expect(menu(c)).toEqual({ click: 'none', key: 'none' });
    expect(forwardedKeyRuns(ctx({ focus: 'other' }), 'z', true)).toBe(false);
    expect(forwardedKeyRuns(ctx({ editor: false, focus: 'canvas' }), 'z', true)).toBe(false);
  });

  it('keeps an open editor menu or dialog in charge of keys forwarded from the canvas', () => {
    const covered = ctx({ focus: 'canvas', overlay: true });
    for (const key of ['z', 'y', 'd', 'v', 'ArrowUp']) expect(forwardedKeyRuns(covered, key, true)).toBe(false);
    expect(forwardedKeyRuns(covered, 'Backspace', false)).toBe(false);
    expect(forwardedKeyRuns(covered, 'k', true)).toBe(true);
    expect(forwardedKeyRuns(covered, 'Escape', false)).toBe(true);
  });

  it('gives text history only to controls that take typing', () => {
    const el = (tagName: string, extra: Record<string, unknown> = {}) => ({ tagName, ...extra });
    expect(focusedSurface(null)).toBe('other');
    expect(focusedSurface(undefined)).toBe('other');
    for (const type of ['text', 'search', 'email', 'url', 'tel', 'password', 'number', undefined])
      expect(focusedSurface(el('INPUT', { type }))).toBe('text');
    expect(focusedSurface(el('TEXTAREA'))).toBe('text');
    expect(focusedSurface(el('DIV', { isContentEditable: true }))).toBe('text');
    // A select, a checkbox or a colour well is an authoring control: Undo there is the project's.
    expect(focusedSurface(el('SELECT'))).toBe('other');
    for (const type of ['checkbox', 'radio', 'color', 'range', 'button']) expect(focusedSurface(el('INPUT', { type }))).toBe('other');
    expect(focusedSurface(el('DIV', { isContentEditable: false }))).toBe('other');
    expect(focusedSurface(el('IFRAME', { closest: (s: string) => (s === '.frame-box' ? {} : null) }))).toBe('canvas');
    expect(focusedSurface(el('IFRAME', { closest: () => null }))).toBe('frame');
    expect(focusedSurface(el('IFRAME'))).toBe('frame');
  });

  it('undoes the project from the empty AI chat composer, and the draft while it holds one (#2758)', () => {
    const composer = (value: string) => ({ tagName: 'TEXTAREA', value, dataset: { emptyHistory: 'project' } });
    // Sent with Enter, the composer clears and keeps focus: Undo and Redo, by key or from the Edit menu, are the project's.
    expect(focusedSurface(composer(''))).toBe('other');
    const empty = ctx({ focus: focusedSurface(composer('')) });
    expect(historyOwner(empty)).toBe('project');
    // The menu's copy of the key is dropped: the editor's keydown handler has already undone the project once.
    expect(menu(empty)).toEqual({ click: 'project', key: 'none' });
    // A draft keeps its own history, by key and from the menu.
    for (const value of ['a', ' ', 'Make the hero blue']) {
      expect(focusedSurface(composer(value))).toBe('text');
      expect(menu(ctx({ focus: focusedSurface(composer(value)) }))).toEqual({ click: 'text', key: 'text' });
    }
    // Any other empty field keeps its own history: only the composer opts in.
    expect(focusedSurface({ tagName: 'TEXTAREA', value: '', dataset: {} })).toBe('text');
    expect(focusedSurface({ tagName: 'INPUT', type: 'text', value: '' })).toBe('text');
    // The mark means nothing on a control that takes no typing.
    expect(focusedSurface({ tagName: 'DIV', isContentEditable: true, value: '', dataset: { emptyHistory: 'project' } })).toBe('text');
  });
});

describe('telling the Edit menu’s key from a choice in the menu', () => {
  it('counts an activation as the key only while the accelerator’s modifier is held', () => {
    expect(menuKeyCopy({ triggeredByAccelerator: true, metaKey: true }, true)).toBe(true);
    expect(menuKeyCopy({ triggeredByAccelerator: true, ctrlKey: true }, false)).toBe(true);
    // Return in a menu worked with the keyboard is reported as an accelerator, with no modifier held.
    expect(menuKeyCopy({ triggeredByAccelerator: true }, true)).toBe(false);
    expect(menuKeyCopy({ triggeredByAccelerator: true }, false)).toBe(false);
    // Control on macOS and Meta elsewhere are not the accelerator's modifier.
    expect(menuKeyCopy({ triggeredByAccelerator: true, ctrlKey: true }, true)).toBe(false);
    expect(menuKeyCopy({ triggeredByAccelerator: true, metaKey: true }, false)).toBe(false);
  });

  it('counts a mouse choice as a choice, whatever is held', () => {
    expect(menuKeyCopy({ triggeredByAccelerator: false, metaKey: true, ctrlKey: true }, true)).toBe(false);
    expect(menuKeyCopy({}, false)).toBe(false);
    expect(menuKeyCopy(undefined, true)).toBe(false);
  });
});

describe('what History showed for a press that waited behind another (#4058), as the editor sent it', () => {
  it('reads a whole expectation, none when none was sent, and refuses one it cannot read', () => {
    const shown = { workspaceKey: 'opening#a', revision: 12, entryId: 'h3' };
    expect(historyExpectation(shown)).toEqual(shown);
    expect(historyExpectation({ ...shown, extra: true })).toEqual(shown);
    expect(historyExpectation(undefined)).toBeUndefined();
    expect(historyExpectation(null)).toBeUndefined();
    // Refused, never taken as no expectation: the step it would take was not checked against the project.
    expect(historyExpectation({ ...shown, revision: 12.5 })).toBeNull();
    expect(historyExpectation({ ...shown, revision: '12' })).toBeNull();
    expect(historyExpectation({ workspaceKey: 'opening#a', revision: 12 })).toBeNull();
    expect(historyExpectation({ ...shown, workspaceKey: 3 })).toBeNull();
    expect(historyExpectation('h3')).toBeNull();
    expect(historyExpectation(12)).toBeNull();
  });

  it('reads how many presses were sent together (#5305), one or more, and refuses a count it cannot read', () => {
    const shown = { workspaceKey: 'opening#a', revision: 12, entryId: 'h3' };
    expect(historyExpectation({ ...shown, count: 4 })).toEqual({ ...shown, count: 4 });
    expect(historyExpectation({ ...shown, count: 1 })).toEqual({ ...shown, count: 1 });
    // As many as were pressed: the session takes no more than History has left.
    expect(historyExpectation({ ...shown, count: 45 })).toEqual({ ...shown, count: 45 });
    for (const count of [0, -2, 2.5, '4', Number.MAX_SAFE_INTEGER + 1, Infinity, NaN, null])
      expect(historyExpectation({ ...shown, count })).toBeNull();
  });
});

describe('View > Command Menu and Cmd/Ctrl+K (#4195)', () => {
  it('knows the key: Command on macOS, Ctrl elsewhere, without Alt, with or without Shift held', () => {
    expect(isCommandMenuKey({ key: 'k', meta: true, ctrl: false }, true)).toBe(true);
    expect(isCommandMenuKey({ key: 'K', meta: true, ctrl: false }, true)).toBe(true);
    expect(isCommandMenuKey({ key: 'k', meta: false, ctrl: true }, false)).toBe(true);
    expect(isCommandMenuKey({ key: 'k', meta: false, ctrl: true }, true)).toBe(false);
    expect(isCommandMenuKey({ key: 'k', meta: true, ctrl: false }, false)).toBe(false);
    expect(isCommandMenuKey({ key: 'k', meta: true, ctrl: false, alt: true }, true)).toBe(false);
    expect(isCommandMenuKey({ key: 'j', meta: true, ctrl: false }, true)).toBe(false);
  });

  it('takes the key itself for the press, never a second toggle', () => {
    for (const mac of [true, false])
      expect(commandMenuKeyCopy({ triggeredByAccelerator: true, [mac ? 'metaKey' : 'ctrlKey']: true }, mac, Infinity)).toBe(true);
  });

  it('takes a macOS key equivalent handed on by a slow page after Command is let go for the press too', () => {
    expect(commandMenuKeyCopy({ triggeredByAccelerator: true }, true, 0)).toBe(true);
    expect(commandMenuKeyCopy({ triggeredByAccelerator: true }, true, COMMAND_MENU_ECHO_MS - 1)).toBe(true);
    // Return in the menu worked with the keyboard, long after any press, is a choice.
    expect(commandMenuKeyCopy({ triggeredByAccelerator: true }, true, COMMAND_MENU_ECHO_MS)).toBe(false);
    expect(commandMenuKeyCopy({ triggeredByAccelerator: true }, true, Infinity)).toBe(false);
    // Windows and Linux never register the key, so the menu runs only for a choice.
    expect(commandMenuKeyCopy({ triggeredByAccelerator: true }, false, 0)).toBe(false);
  });

  it('counts a click as a choice, however soon after the key', () => {
    for (const mac of [true, false]) {
      expect(commandMenuKeyCopy({ triggeredByAccelerator: false }, mac, 0)).toBe(false);
      expect(commandMenuKeyCopy(undefined, mac, 0)).toBe(false);
    }
  });
});
