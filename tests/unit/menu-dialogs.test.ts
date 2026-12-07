/**
 * Menu commands while a dialog is open over the screen (#4119): the main process hears of every dialog opening and
 * closing, so it can show the commands unavailable; a command that still arrives is said to need the dialog closed
 * first, never dropped without a word; and Cmd/Ctrl+E forwarded from the page leaves an open dialog alone.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The renderer's modules sit outside the node tsconfig's file list, so they are loaded by a path built at run time.
const EDITOR = '../../src/renderer/src/Editor';
const STORE = '../../src/renderer/src/store';
const UI = '../../src/renderer/src/components/ui';
const MENU_DIALOGS = '../../src/renderer/src/lib/menu-dialogs';

let handleShortcut: (key: string, mod: boolean, shift: boolean) => boolean;
let getState: () => { modal: unknown; toasts: { text: string; kind: string }[] };
let setState: (patch: Record<string, unknown>) => void;
let openDialogs: unknown[];
type DialogState = 'none' | 'command-menu' | 'other';
let followDialogsForMenu: (
  send: (state: DialogState) => void,
  watch: (fn: () => void) => () => void,
  current: () => DialogState
) => () => void;
let currentMenuDialogState: (dialogs?: readonly unknown[]) => DialogState;
let refusedUnderDialog: (commandMenu?: boolean) => boolean;
let CLOSE_DIALOG_FIRST: string;

beforeAll(async () => {
  // The renderer modules read the preload bridge at import time.
  vi.stubGlobal('window', { builder: { platform: 'darwin' }, addEventListener: () => {}, removeEventListener: () => {} });
  ({ handleShortcut } = await import(/* @vite-ignore */ EDITOR));
  ({ getState, setState } = await import(/* @vite-ignore */ STORE));
  ({ openDialogs } = await import(/* @vite-ignore */ UI));
  ({ followDialogsForMenu, currentMenuDialogState, refusedUnderDialog, CLOSE_DIALOG_FIRST } = await import(
    /* @vite-ignore */ MENU_DIALOGS
  ));
});

beforeEach(() => setState({ modal: null, leaving: false, toasts: [] }));
afterEach(() => void openDialogs.splice(0));

describe('the dialog state the menu follows', () => {
  it('is said at once and then once per change, and no dialog is left once it stops', () => {
    const watchers = new Set<() => void>();
    let open: DialogState = 'none';
    const said: DialogState[] = [];
    const stop = followDialogsForMenu(
      (o) => said.push(o),
      (fn) => (watchers.add(fn), () => void watchers.delete(fn)),
      () => open
    );
    const change = (to: DialogState) => {
      open = to;
      watchers.forEach((fn) => fn());
    };
    expect(said).toEqual(['none']);
    change('other');
    // A second dialog over the first changes nothing the menu shows.
    change('other');
    change('none');
    // The Command menu alone, then a dialog over it, and back (#4195).
    change('command-menu');
    change('other');
    change('command-menu');
    expect(said).toEqual(['none', 'other', 'none', 'command-menu', 'other', 'command-menu']);
    stop();
    expect(said).toEqual(['none', 'other', 'none', 'command-menu', 'other', 'command-menu', 'none']);
    expect(watchers.size).toBe(0);
  });

  it('says a dialog already open at once', () => {
    for (const state of ['other', 'command-menu'] as const) {
      const said: DialogState[] = [];
      const stop = followDialogsForMenu(
        (o) => said.push(o),
        () => () => undefined,
        () => state
      );
      expect(said).toEqual([state]);
      stop();
      expect(said).toEqual([state, 'none']);
    }
  });

  it('says nothing more when it stops with no dialog open', () => {
    const said: DialogState[] = [];
    const stop = followDialogsForMenu(
      (o) => said.push(o),
      () => () => undefined,
      () => 'none'
    );
    stop();
    expect(said).toEqual(['none']);
  });

  it('tells the Command menu open alone from any other dialog (#4195)', () => {
    const dialog = (...classes: string[]) => ({ classList: { contains: (c: string) => classes.includes(c) } });
    const cmdk = dialog('cmdk');
    expect(currentMenuDialogState([])).toBe('none');
    expect(currentMenuDialogState([cmdk])).toBe('command-menu');
    expect(currentMenuDialogState([dialog('modal')])).toBe('other');
    // Another dialog over it, or one it sits over, keeps the menu's commands until it closes.
    expect(currentMenuDialogState([cmdk, dialog('modal')])).toBe('other');
    expect(currentMenuDialogState([dialog('modal'), cmdk])).toBe('other');
    expect(currentMenuDialogState([{}])).toBe('other');
    expect(currentMenuDialogState([cmdk, dialog('modal'), dialog('modal')])).toBe('other');
    expect(currentMenuDialogState([cmdk, cmdk])).toBe('other');
    // It reads the dialogs open now by default.
    expect(currentMenuDialogState()).toBe('none');
    openDialogs.push(cmdk);
    expect(currentMenuDialogState()).toBe('command-menu');
  });
});

describe('a menu command that arrives while a dialog is open', () => {
  it('is refused with a word, never silently', () => {
    openDialogs.push({});
    expect(refusedUnderDialog()).toBe(true);
    expect(getState().toasts.map((t) => [t.text, t.kind])).toEqual([[CLOSE_DIALOG_FIRST, 'info']]);
  });

  it('goes ahead with no dialog open, saying nothing', () => {
    expect(refusedUnderDialog()).toBe(false);
    expect(refusedUnderDialog(true)).toBe(false);
    expect(getState().toasts).toEqual([]);
  });

  it('lets View > Command Menu through to the Command menu open alone, and only to it (#4195)', () => {
    const dialog = (...classes: string[]) => ({ classList: { contains: (c: string) => classes.includes(c) } });
    openDialogs.push(dialog('cmdk'));
    expect(refusedUnderDialog(true)).toBe(false);
    expect(getState().toasts).toEqual([]);
    // Any other command is still refused over it.
    expect(refusedUnderDialog()).toBe(true);
    // Another dialog on its own refuses the item, with a word.
    openDialogs.splice(0, openDialogs.length, dialog('modal'));
    setState({ toasts: [] });
    expect(refusedUnderDialog(true)).toBe(true);
    expect(getState().toasts.map((t) => [t.text, t.kind])).toEqual([[CLOSE_DIALOG_FIRST, 'info']]);
    openDialogs.splice(0, openDialogs.length, dialog('cmdk'));
    // A dialog over it refuses the item too, with a word.
    openDialogs.push(dialog('modal'));
    setState({ toasts: [] });
    expect(refusedUnderDialog(true)).toBe(true);
    expect(getState().toasts.map((t) => [t.text, t.kind])).toEqual([[CLOSE_DIALOG_FIRST, 'info']]);
  });
});

describe('Cmd/Ctrl+E forwarded from the page', () => {
  it('opens the Publish dialog with no dialog open', () => {
    expect(handleShortcut('e', true, false)).toBe(true);
    expect(getState().modal).toEqual({ kind: 'export' });
  });

  it('leaves a dialog on screen alone, with or without Shift, so the Publish dialog never takes its place', () => {
    setState({ modal: { kind: 'settings' } });
    openDialogs.push({});
    expect(handleShortcut('e', true, false)).toBe(true);
    expect(getState().modal).toEqual({ kind: 'settings' });
    expect(handleShortcut('e', true, true)).toBe(true);
    expect(getState().modal).toEqual({ kind: 'settings' });
  });

  it('leaves any other open dialog alone too, one with nothing in the store', () => {
    openDialogs.push({});
    expect(handleShortcut('e', true, false)).toBe(true);
    expect(getState().modal).toBeNull();
  });

  it('is not held back by a dialog left in the store with nothing on screen, as File > Publish… is not', () => {
    // A dialog whose subject went (a collection's Source settings, the collection removed meanwhile) draws nothing.
    setState({ modal: { kind: 'settings' } });
    expect(handleShortcut('e', true, false)).toBe(true);
    expect(getState().modal).toEqual({ kind: 'export' });
  });
});
