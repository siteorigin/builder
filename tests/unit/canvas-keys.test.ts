/**
 * The canvas's keys (#4198): ⇧⌘9 and ⇧⌘8 zoom it a step in and out, ⇧⌘1 fits it to the window, ⇧⌘0 shows it at 100%,
 * ⇧⌘P switches it between Edit and Preview, and ⇧⌘7 shows or hides its column grid in Edit (#4514), from the editor and
 * from the preview frame alike, never from text being typed, while app zoom keeps ⌘+, ⌘− and ⌘0. Each is listed in the
 * keyboard shortcuts reference, and Edit with AI can't be recorded on one.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CANVAS_SHORTCUTS,
  canvasCommandKey,
  isCursorChatKey,
  shortcutConflict,
  type CanvasCommand,
  type ShortcutChord
} from '@shared/shortcuts';
import { canvasKeyRoute, forwardsCursorChatKey, forwardsKey } from '../../src/main/history-keys';
import {
  forwardedCanvasCommandRuns,
  forwardedCursorChatRuns,
  forwardedKeyRuns,
  type HistoryContext
} from '../../src/renderer/src/lib/history';
import { cursorChatKeyFree } from '../../src/renderer/src/lib/cursor-chat-keys';
import { steppedZoom } from '../../src/renderer/src/lib/layout';

type Group = { title: string; rows: { action: string; keys: string[]; join: 'or' | 'then' }[] };
let runCanvasCommand: (command: CanvasCommand, repeat?: boolean) => boolean;
let canvasKeyFree: (e: { target: unknown; defaultPrevented: boolean; isComposing: boolean }) => boolean;
let shortcutReference: (platform: string, askAi: string) => Group[];
let controlShortcut: (id: string, platform: string, askAi: string) => { keys: string[]; aria?: string } | undefined;
let getState: () => Record<string, any>;
let holdBoardZoom: (owner: 'studio' | 'variations', h: (command: string) => void) => () => void;
let boardZoom: (command: string, owner?: 'studio' | 'variations') => boolean;
let setState: (patch: Record<string, unknown>) => void;
const saveLocalState = vi.fn(async () => undefined);

beforeAll(async () => {
  // The renderer modules read the preload bridge at import time, so they are loaded once it is stubbed.
  vi.stubGlobal('window', {
    builder: { platform: 'darwin', project: { saveLocalState } },
    addEventListener: () => {},
    removeEventListener: () => {}
  });
  const load = (path: string) => import(/* @vite-ignore */ path);
  ({ runCanvasCommand, canvasKeyFree } = await load('../../src/renderer/src/lib/canvas-commands'));
  ({ shortcutReference, controlShortcut } = await load('../../src/renderer/src/lib/shortcut-reference'));
  ({ getState, setState } = await load('../../src/renderer/src/store'));
  ({ holdBoardZoom, boardZoom } = await load('../../src/renderer/src/lib/board-zoom'));
});

const chord = (over: Partial<ShortcutChord> = {}): ShortcutChord => ({
  key: '(',
  code: 'Digit9',
  meta: true,
  ctrl: false,
  shift: true,
  alt: false,
  ...over
});
const canvas: HistoryContext = { editor: true, mode: 'edit', inlineEdit: false, frameText: false, overlay: false, focus: 'canvas' };

describe('the canvas’s keys', () => {
  it('are Cmd+Shift on a Mac and Ctrl+Shift elsewhere, with a number on any layout or P', () => {
    // US: Shift types the symbol on the number row, so the number is read from the key's place.
    expect(canvasCommandKey(chord(), true)).toBe('zoom-in');
    expect(canvasCommandKey(chord({ key: '*', code: 'Digit8' }), true)).toBe('zoom-out');
    expect(canvasCommandKey(chord({ key: '!', code: 'Digit1' }), true)).toBe('zoom-fit');
    expect(canvasCommandKey(chord({ key: ')', code: 'Digit0' }), true)).toBe('zoom-100');
    expect(canvasCommandKey(chord({ key: 'P', code: 'KeyP' }), true)).toBe('switch-mode');
    expect(canvasCommandKey(chord({ key: '&', code: 'Digit7' }), true)).toBe('column-grid');
    // AZERTY types the number itself with Shift held; German puts "=" on Shift+0.
    expect(canvasCommandKey(chord({ key: 'H', code: 'KeyH' }), true)).toBe('size-narrower');
    expect(canvasCommandKey(chord({ key: 'O', code: 'KeyO', meta: false, ctrl: true }), false)).toBe('size-wider');
    // Without Shift, O is Open Project's and H is nothing of the canvas's.
    expect(canvasCommandKey(chord({ key: 'o', code: 'KeyO', shift: false }), true)).toBeNull();
    expect(canvasCommandKey(chord({ key: 'h', code: 'KeyH', shift: false }), true)).toBeNull();
    expect(canvasCommandKey(chord({ key: '9', code: 'Digit9' }), true)).toBe('zoom-in');
    expect(canvasCommandKey(chord({ key: '=', code: 'Digit0' }), true)).toBe('zoom-100');
    expect(canvasCommandKey(chord({ key: '7', code: 'Digit7' }), true)).toBe('column-grid');
    expect(canvasCommandKey(chord({ key: '&', code: 'Digit7', meta: false, ctrl: true }), false)).toBe('column-grid');
    // Without Shift, ⌘7 is no canvas key.
    expect(canvasCommandKey(chord({ key: '7', code: 'Digit7', shift: false }), true)).toBeNull();
    // Ctrl is the modifier off macOS, and only there.
    expect(canvasCommandKey(chord({ meta: false, ctrl: true }), false)).toBe('zoom-in');
    expect(canvasCommandKey(chord({ meta: false, ctrl: true }), true)).toBeNull();
    expect(canvasCommandKey(chord(), false)).toBeNull();
  });

  it('are never app zoom’s keys, nor the same keys without Shift, with Alt (AltGr) or with both modifiers', () => {
    // ⌘=, ⌘+ (⇧⌘= on a US keyboard), ⌘− and ⌘0 stay app zoom’s.
    expect(canvasCommandKey(chord({ key: '=', code: 'Equal', shift: false }), true)).toBeNull();
    expect(canvasCommandKey(chord({ key: '+', code: 'Equal' }), true)).toBeNull();
    expect(canvasCommandKey(chord({ key: '-', code: 'Minus', shift: false }), true)).toBeNull();
    expect(canvasCommandKey(chord({ key: '0', code: 'Digit0', shift: false }), true)).toBeNull();
    expect(canvasCommandKey(chord({ key: '9', shift: false }), true)).toBeNull();
    expect(canvasCommandKey(chord({ key: 'p', code: 'KeyP', shift: false }), true)).toBeNull();
    expect(canvasCommandKey(chord({ alt: true }), true)).toBeNull();
    expect(canvasCommandKey(chord({ ctrl: true }), true)).toBeNull();
    expect(canvasCommandKey(chord({ meta: false }), true)).toBeNull();
  });

  it('can’t be recorded for Edit with AI, which names what has each', () => {
    for (const p of ['darwin', 'win32', 'linux']) {
      for (const { binding, name } of Object.values(CANVAS_SHORTCUTS))
        expect(shortcutConflict(binding, p), `${p} ${binding}`).toBe(`It’s already the shortcut for ${name}.`);
    }
    expect(shortcutConflict('Mod+Shift+P', 'darwin')).toBe('It’s already the shortcut for switching between Edit and Preview.');
    expect(shortcutConflict('Mod+Shift+7', 'linux')).toBe('It’s already the shortcut for showing or hiding the column grid.');
    // The keys beside them are still free.
    expect(shortcutConflict('Mod+Shift+2', 'darwin')).toBe('It’s already the shortcut for Hide sidebar and fit page.');
    expect(shortcutConflict('Mod+P', 'darwin')).toBeNull();
  });
});

describe('a step of the canvas’s zoom', () => {
  it('goes to the next of the menu’s levels past the scale it draws at, and nowhere past the last', () => {
    expect(steppedZoom(0.5, null, 1)).toBe(0.75);
    expect(steppedZoom(0.75, null, 1)).toBe(1);
    expect(steppedZoom(1, null, 1)).toBe(1.25);
    expect(steppedZoom(1.25, null, 1)).toBeNull();
    expect(steppedZoom(1.25, null, -1)).toBe(1);
    expect(steppedZoom(1, null, -1)).toBe(0.75);
    expect(steppedZoom(0.75, null, -1)).toBe(0.5);
    expect(steppedZoom(0.5, null, -1)).toBeNull();
  });

  it('goes from Fit by the scale Fit draws at, as Zoom shows it', () => {
    // Between levels: the nearest past it either way.
    expect(steppedZoom('fit', 63, 1)).toBe(0.75);
    expect(steppedZoom('fit', 63, -1)).toBe(0.5);
    // On a level: the next one, never the same scale again.
    expect(steppedZoom('fit', 75, 1)).toBe(1);
    expect(steppedZoom('fit', 75, -1)).toBe(0.5);
    // Fit never draws past 100%.
    expect(steppedZoom('fit', 100, 1)).toBe(1.25);
    expect(steppedZoom('fit', 100, -1)).toBe(0.75);
    // Below the smallest level there is nothing smaller.
    expect(steppedZoom('fit', 42, -1)).toBeNull();
    expect(steppedZoom('fit', 42, 1)).toBe(0.5);
    // Before the canvas has measured itself, Fit's scale is not known: no step.
    expect(steppedZoom('fit', null, 1)).toBeNull();
    expect(steppedZoom('fit', null, -1)).toBeNull();
  });
});

describe('a canvas command', () => {
  beforeEach(() => {
    saveLocalState.mockClear();
    setState({
      screen: 'editor',
      leaving: false,
      snapshot: { workspaceKey: '/site#1', revision: 1 },
      leftTab: 'pages',
      post: null,
      workspace: null,
      mode: 'edit',
      selection: null,
      definitionMode: null,
      zoom: 'fit',
      fitScale: 63,
      modal: null
    });
  });

  it('steps the zoom in and out through the levels and remembers it for the project', () => {
    const zooms: unknown[] = [];
    for (const c of ['zoom-in', 'zoom-in', 'zoom-in', 'zoom-in', 'zoom-out'] as const) {
      expect(runCanvasCommand(c)).toBe(true);
      zooms.push(getState().zoom);
    }
    // At 125% a step in does nothing; out comes back to 100%.
    expect(zooms).toEqual([0.75, 1, 1.25, 1.25, 1]);
    expect(saveLocalState.mock.calls.map((c) => (c as unknown[])[0])).toEqual([{ zoom: 0.75 }, { zoom: 1 }, { zoom: 1.25 }, { zoom: 1 }]);
  });

  it('zooms Component Studio’s board, not the canvas under it, while the board holds the zoom keys (#4534)', () => {
    const board: string[] = [];
    const release = holdBoardZoom('studio', (command) => board.push(command));
    for (const c of ['zoom-in', 'zoom-out', 'zoom-fit', 'zoom-100'] as const) expect(runCanvasCommand(c)).toBe(true);
    expect(board).toEqual(['zoom-in', 'zoom-out', 'zoom-fit', 'zoom-100']);
    expect(getState().zoom).toBe('fit');
    expect(saveLocalState).not.toHaveBeenCalled();
    // Closed, the keys are the canvas's again; a board let go of since never takes them back.
    release();
    release();
    expect(runCanvasCommand('zoom-100')).toBe(true);
    expect(getState().zoom).toBe(1);
    expect(board).toHaveLength(4);
  });

  it('gives the zoom keys to the board that shows, not one mounted under it since (#5175)', () => {
    const stage: string[] = [];
    const studio: string[] = [];
    const releaseStage = holdBoardZoom('variations', (command) => stage.push(command));
    // Component Studio's board mounted under Design Variations, after it.
    const releaseStudio = holdBoardZoom('studio', (command) => studio.push(command));
    expect(boardZoom('zoom-in', 'variations')).toBe(true);
    expect(boardZoom('zoom-fit')).toBe(true);
    expect(stage).toEqual(['zoom-in']);
    expect(studio).toEqual(['zoom-fit']);
    releaseStage();
    expect(boardZoom('zoom-out', 'variations')).toBe(false);
    releaseStudio();
    expect(boardZoom('zoom-out')).toBe(false);
  });

  it('fits the canvas to the window and shows it at 100%', () => {
    setState({ zoom: 0.5 });
    expect(runCanvasCommand('zoom-fit')).toBe(true);
    expect(getState().zoom).toBe('fit');
    expect(runCanvasCommand('zoom-100')).toBe(true);
    expect(getState().zoom).toBe(1);
    // Already there, nothing is saved again.
    saveLocalState.mockClear();
    expect(runCanvasCommand('zoom-100')).toBe(true);
    setState({ zoom: 'fit' });
    expect(runCanvasCommand('zoom-fit')).toBe(true);
    expect(saveLocalState).not.toHaveBeenCalled();
  });

  it('switches between Edit and Preview once per press, however long the key is held', () => {
    expect(runCanvasCommand('switch-mode')).toBe(true);
    expect(getState().mode).toBe('preview');
    expect(runCanvasCommand('switch-mode', true)).toBe(true);
    expect(getState().mode).toBe('preview');
    expect(runCanvasCommand('switch-mode')).toBe(true);
    expect(getState().mode).toBe('edit');
  });

  it('shows and hides the column grid in Edit, once per press, and leaves Preview’s and Component Studio’s key alone', () => {
    setState({ columnGridShown: false });
    // A held key turns nothing on either.
    expect(runCanvasCommand('column-grid', true)).toBe(true);
    expect(getState().columnGridShown).toBe(false);
    expect(runCanvasCommand('column-grid')).toBe(true);
    expect(getState().columnGridShown).toBe(true);
    // Held down, it doesn't flicker on and off.
    expect(runCanvasCommand('column-grid', true)).toBe(true);
    expect(getState().columnGridShown).toBe(true);
    expect(runCanvasCommand('column-grid')).toBe(true);
    expect(getState().columnGridShown).toBe(false);
    // Preview shows the page as a visitor sees it: the grid is not the key's there.
    setState({ mode: 'preview' });
    expect(runCanvasCommand('column-grid')).toBe(false);
    expect(getState().columnGridShown).toBe(false);
    // Component Studio shows a component on its own, with no page's columns to draw.
    setState({ mode: 'edit', definitionMode: { definitionId: 'c1', studio: {} } });
    expect(runCanvasCommand('column-grid')).toBe(false);
    expect(getState().columnGridShown).toBe(false);
    setState({ definitionMode: null });
    // Nothing about it is kept for the project.
    expect(saveLocalState).not.toHaveBeenCalled();
  });

  it('steps the preview one size per press, styling what the toolbar’s preset would, and stops at either end (#6985)', () => {
    setState({ viewport: 1000, styleScope: 'base', selection: { nodeId: 'n1' }, showSelection: 0 });
    // A width between two presets goes to the nearest in that direction.
    expect(runCanvasCommand('size-narrower')).toBe(true);
    expect(getState()).toMatchObject({ viewport: 834, styleScope: 'tablet', showSelection: 1 });
    setState({ viewport: 1000, styleScope: 'base' });
    expect(runCanvasCommand('size-wider')).toBe(true);
    expect(getState()).toMatchObject({ viewport: 1280, styleScope: 'base' });
    // A held key steps no further, and is still the command's.
    expect(runCanvasCommand('size-wider', true)).toBe(true);
    expect(getState().viewport).toBe(1280);
    const walk = (command: CanvasCommand) => (runCanvasCommand(command), getState().viewport);
    expect([walk('size-narrower'), walk('size-narrower'), walk('size-narrower')]).toEqual([834, 390, 390]);
    expect([walk('size-wider'), walk('size-wider'), walk('size-wider')]).toEqual([834, 1280, 1920]);
    // Past the widest and the narrowest, nothing is saved and what is styled stays.
    for (const [viewport, command, styleScope] of [
      [1920, 'size-wider', 'base'],
      [390, 'size-narrower', 'base'],
      [2400, 'size-wider', 'base'],
      [320, 'size-narrower', 'base']
    ] as const) {
      setState({ viewport, styleScope });
      saveLocalState.mockClear();
      expect(runCanvasCommand(command), `${viewport} ${command}`).toBe(true);
      expect(getState(), `${viewport} ${command}`).toMatchObject({ viewport, styleScope });
      expect(saveLocalState).not.toHaveBeenCalled();
    }
  });

  it('does nothing while another workspace covers the canvas, or the project is being left, and lets the key go on', () => {
    setState({ leftTab: 'seo' });
    for (const c of Object.keys(CANVAS_SHORTCUTS) as CanvasCommand[]) expect(runCanvasCommand(c), c).toBe(false);
    expect(getState()).toMatchObject({ zoom: 'fit', mode: 'edit' });
    setState({ leftTab: 'pages', leaving: true });
    expect(runCanvasCommand('zoom-in')).toBe(false);
    expect(runCanvasCommand('switch-mode')).toBe(false);
    // Nor from Welcome, with no canvas at all.
    setState({ leaving: false, screen: 'welcome' });
    for (const c of Object.keys(CANVAS_SHORTCUTS) as CanvasCommand[]) expect(runCanvasCommand(c), c).toBe(false);
    expect(getState()).toMatchObject({ zoom: 'fit', mode: 'edit' });
    expect(saveLocalState).not.toHaveBeenCalled();
  });

  it('is never run from the editor’s text being typed, mid-composition, or from a key a control used', () => {
    const el = (tagName: string, isContentEditable = false, more = {}) => ({ tagName, isContentEditable, ...more });
    const press = (target: unknown, over = {}) => ({ target, defaultPrevented: false, isComposing: false, ...over });
    expect(canvasKeyFree(press(el('BUTTON')))).toBe(true);
    expect(canvasKeyFree(press(el('BODY')))).toBe(true);
    expect(canvasKeyFree(press(null))).toBe(true);
    // Fields that take typing.
    for (const type of ['text', 'search', 'number', 'email']) expect(canvasKeyFree(press(el('INPUT', false, { type }))), type).toBe(false);
    expect(canvasKeyFree(press(el('TEXTAREA')))).toBe(false);
    // The AI chat's composer is somewhere being typed even while empty, where Undo is the project's.
    const composer = el('TEXTAREA', false, { value: '', dataset: { emptyHistory: 'project' } });
    expect(canvasKeyFree(press(composer))).toBe(false);
    // The code editor's text is an editable region.
    expect(canvasKeyFree(press(el('DIV', true)))).toBe(false);
    // A checkbox, a slider, a color well or a select takes no typing: the keys work from there.
    for (const type of ['checkbox', 'radio', 'range', 'color']) expect(canvasKeyFree(press(el('INPUT', false, { type }))), type).toBe(true);
    expect(canvasKeyFree(press(el('SELECT')))).toBe(true);
    expect(canvasKeyFree(press(el('BUTTON'), { defaultPrevented: true }))).toBe(false);
    expect(canvasKeyFree(press(el('BUTTON'), { isComposing: true }))).toBe(false);
  });
});

describe('the canvas’s keys from the preview frame', () => {
  it('are the editor’s alone when a frame on the page has focus, and its keydown handler’s otherwise', () => {
    // From the page: kept from the page and the menu, and sent to the editor.
    expect(canvasKeyRoute(chord(), true, true)).toBe('forward');
    expect(canvasKeyRoute(chord({ key: 'P', code: 'KeyP' }), true, true)).toBe('forward');
    expect(canvasKeyRoute(chord({ key: '&', code: 'Digit7' }), true, true)).toBe('forward');
    expect(canvasKeyRoute(chord({ meta: false, ctrl: true, key: ')', code: 'Digit0' }), false, true)).toBe('forward');
    // From the editor's own document: no copy, which focus moving into the page could run a second time.
    expect(canvasKeyRoute(chord(), true, false)).toBe('editor');
    expect(canvasKeyRoute(chord({ meta: false, ctrl: true, key: '!', code: 'Digit1' }), false, false)).toBe('editor');
    // App zoom's keys, and any other key, go on as before.
    for (const framed of [true, false]) {
      expect(canvasKeyRoute(chord({ key: '=', code: 'Equal', shift: false }), true, framed)).toBe(null);
      expect(canvasKeyRoute(chord({ key: '0', code: 'Digit0', shift: false }), true, framed)).toBe(null);
      expect(canvasKeyRoute(chord({ key: 'k', code: 'KeyK', shift: false }), true, framed)).toBe(null);
    }
    expect(forwardsKey(chord({ key: 'k', code: 'KeyK', shift: false }), 'Mod+J', true)).toBe(true);
  });

  it('run from the page in Edit and in Preview, never from text being typed there or under a menu or dialog', () => {
    expect(forwardedCanvasCommandRuns(canvas)).toBe(true);
    expect(forwardedCanvasCommandRuns({ ...canvas, mode: 'preview' })).toBe(true);
    // A visitor's field, or site copy being edited on the page.
    expect(forwardedCanvasCommandRuns({ ...canvas, mode: 'preview', frameText: true })).toBe(false);
    expect(forwardedCanvasCommandRuns({ ...canvas, frameText: true })).toBe(false);
    expect(forwardedCanvasCommandRuns({ ...canvas, inlineEdit: true })).toBe(false);
    expect(forwardedCanvasCommandRuns({ ...canvas, overlay: true })).toBe(false);
    // Focus elsewhere: the editor's own handler has the key, or a theme component shown on its own keeps it.
    for (const focus of ['other', 'text', 'frame', 'component'] as const)
      expect(forwardedCanvasCommandRuns({ ...canvas, focus }), focus).toBe(false);
    expect(forwardedCanvasCommandRuns({ ...canvas, editor: false })).toBe(false);
    // The existing forwarded keys are as they were.
    expect(forwardedKeyRuns({ ...canvas, mode: 'preview' }, 'k', true)).toBe(true);
    expect(forwardedKeyRuns({ ...canvas, mode: 'preview' }, 'p', true)).toBe(false);
  });
});

describe('the canvas’s keys in the reference and on controls', () => {
  it('are listed together, as each platform writes them', () => {
    const rows = (p: string) => shortcutReference(p, 'Mod+J').find((g) => g.title === 'Canvas')?.rows;
    expect(rows('darwin')).toEqual([
      { action: 'Zoom in or out', keys: ['⇧⌘9', '⇧⌘8'], join: 'or' },
      { action: 'Fit to window', keys: ['⇧⌘1'], join: 'or' },
      { action: 'Zoom to 100%', keys: ['⇧⌘0'], join: 'or' },
      { action: 'Hide sidebar and fit page', keys: ['⇧⌘2'], join: 'or' },
      { action: 'Switch between Edit and Preview', keys: ['⇧⌘P'], join: 'or' },
      { action: 'Show or hide the column grid', keys: ['⇧⌘7'], join: 'or' },
      { action: 'Preview at the next narrower size', keys: ['⇧⌘H'], join: 'or' },
      { action: 'Preview at the next wider size', keys: ['⇧⌘O'], join: 'or' }
    ]);
    expect(rows('win32')?.map((r) => r.keys)).toEqual([
      ['Ctrl+Shift+9', 'Ctrl+Shift+8'],
      ['Ctrl+Shift+1'],
      ['Ctrl+Shift+0'],
      ['Ctrl+Shift+2'],
      ['Ctrl+Shift+P'],
      ['Ctrl+Shift+7'],
      ['Ctrl+Shift+H'],
      ['Ctrl+Shift+O']
    ]);
    expect(rows('linux')?.map((r) => r.keys)).toEqual([
      ['Ctrl+Shift+9', 'Ctrl+Shift+8'],
      ['Ctrl+Shift+1'],
      ['Ctrl+Shift+0'],
      ['Ctrl+Shift+2'],
      ['Ctrl+Shift+P'],
      ['Ctrl+Shift+7'],
      ['Ctrl+Shift+H'],
      ['Ctrl+Shift+O']
    ]);
  });

  it('name each control’s own key and its aria-keyshortcuts', () => {
    expect(controlShortcut('switchMode', 'darwin', 'Mod+J')).toMatchObject({ keys: ['⇧⌘P'], aria: 'Meta+Shift+P' });
    expect(controlShortcut('switchMode', 'win32', 'Mod+J')).toMatchObject({ keys: ['Ctrl+Shift+P'], aria: 'Control+Shift+P' });
    expect(controlShortcut('zoomIn', 'darwin', 'Mod+J')).toMatchObject({ keys: ['⇧⌘9'], aria: 'Meta+Shift+9' });
    expect(controlShortcut('zoomOut', 'darwin', 'Mod+J')).toMatchObject({ keys: ['⇧⌘8'], aria: 'Meta+Shift+8' });
    expect(controlShortcut('zoomFit', 'linux', 'Mod+J')).toMatchObject({ keys: ['Ctrl+Shift+1'], aria: 'Control+Shift+1' });
    expect(controlShortcut('zoom100', 'darwin', 'Mod+J')).toMatchObject({ keys: ['⇧⌘0'], aria: 'Meta+Shift+0' });
    expect(controlShortcut('columnGrid', 'win32', 'Mod+J')).toMatchObject({ keys: ['Ctrl+Shift+7'], aria: 'Control+Shift+7' });
    expect(controlShortcut('sizeNarrower', 'darwin', 'Mod+J')).toMatchObject({ keys: ['⇧⌘H'], aria: 'Meta+Shift+H' });
    expect(controlShortcut('sizeWider', 'linux', 'Mod+J')).toMatchObject({ keys: ['Ctrl+Shift+O'], aria: 'Control+Shift+O' });
  });
});

describe('cursor chat’s key (#4646)', () => {
  const slash = (over: Partial<ShortcutChord> = {}) => chord({ key: '/', code: 'Slash', meta: false, shift: false, ...over });

  it('is `/` alone, however the layout reaches it, never with Command, Ctrl or Alt', () => {
    expect(isCursorChatKey(slash())).toBe(true);
    // Shift+7 on a German layout.
    expect(isCursorChatKey(slash({ shift: true, code: 'Digit7' }))).toBe(true);
    for (const over of [{ meta: true }, { ctrl: true }, { alt: true }, { key: '?' }, { key: 'Process' }])
      expect(isCursorChatKey(slash(over)), JSON.stringify(over)).toBe(false);
  });

  it('is passed on from the page once a press, never while an input method composes, and never from the editor’s document', () => {
    const press = { isAutoRepeat: false, isComposing: false };
    expect(forwardsCursorChatKey(slash(), press, true)).toBe(true);
    expect(forwardsCursorChatKey(slash(), { ...press, isAutoRepeat: true }, true)).toBe(false);
    expect(forwardsCursorChatKey(slash(), { ...press, isComposing: true }, true)).toBe(false);
    // The editor's own keydown handler hears it there.
    expect(forwardsCursorChatKey(slash(), press, false)).toBe(false);
    expect(forwardsCursorChatKey(slash({ meta: true }), press, true)).toBe(false);
    // Cmd/Ctrl+/ is still the keyboard shortcuts reference's, and a plain `/` no other shortcut.
    expect(forwardsKey(slash({ meta: true }), '', true)).toBe(true);
    expect(forwardsKey(slash(), '', true)).toBe(false);
  });

  it('opens a remark from the page in Edit only, never from text being typed there or under a menu or dialog', () => {
    expect(forwardedCursorChatRuns(canvas)).toBe(true);
    // In Preview the page is the visitor's, and its own `/` stays its own.
    expect(forwardedCursorChatRuns({ ...canvas, mode: 'preview' })).toBe(false);
    expect(forwardedCursorChatRuns({ ...canvas, frameText: true })).toBe(false);
    expect(forwardedCursorChatRuns({ ...canvas, inlineEdit: true })).toBe(false);
    expect(forwardedCursorChatRuns({ ...canvas, overlay: true })).toBe(false);
    for (const focus of ['other', 'text', 'frame', 'component'] as const)
      expect(forwardedCursorChatRuns({ ...canvas, focus }), focus).toBe(false);
    expect(forwardedCursorChatRuns({ ...canvas, editor: false })).toBe(false);
  });

  it('is free in the editor’s document only away from its fields, editable regions, menus, dialogs and lists', () => {
    const at = (selector: string | null, own: Partial<{ isContentEditable: boolean }> = {}) => ({
      target: { isContentEditable: false, ...own, closest: (s: string) => (selector && s.split(', ').includes(selector) ? {} : null) },
      defaultPrevented: false,
      isComposing: false
    });
    expect(cursorChatKeyFree(at(null))).toBe(true);
    expect(cursorChatKeyFree({ target: null, defaultPrevented: false, isComposing: false })).toBe(true);
    // A checkbox takes no typing, but its `/` is no command either.
    for (const selector of [
      'input',
      'textarea',
      'select',
      '[contenteditable]:not([contenteditable="false"])',
      'dialog',
      '[role="dialog"]',
      '[role="alertdialog"]',
      '[role="menu"]',
      '[role="menubar"]',
      '[role="listbox"]',
      '[role="combobox"]'
    ])
      expect(cursorChatKeyFree(at(selector)), selector).toBe(false);
    expect(cursorChatKeyFree(at(null, { isContentEditable: true }))).toBe(false);
    expect(cursorChatKeyFree({ ...at(null), isComposing: true })).toBe(false);
    expect(cursorChatKeyFree({ ...at(null), defaultPrevented: true })).toBe(false);
  });
});
