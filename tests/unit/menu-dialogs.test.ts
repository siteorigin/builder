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
let followDialogsForMenu: (send: (open: boolean) => void, watch: (fn: () => void) => () => void, isOpen: () => boolean) => () => void;
let refusedUnderDialog: () => boolean;
let CLOSE_DIALOG_FIRST: string;

beforeAll(async () => {
  // The renderer modules read the preload bridge at import time.
  vi.stubGlobal('window', { builder: { platform: 'darwin' }, addEventListener: () => {}, removeEventListener: () => {} });
  ({ handleShortcut } = await import(/* @vite-ignore */ EDITOR));
  ({ getState, setState } = await import(/* @vite-ignore */ STORE));
  ({ openDialogs } = await import(/* @vite-ignore */ UI));
  ({ followDialogsForMenu, refusedUnderDialog, CLOSE_DIALOG_FIRST } = await import(/* @vite-ignore */ MENU_DIALOGS));
});

beforeEach(() => setState({ modal: null, leaving: false, toasts: [] }));
afterEach(() => void openDialogs.splice(0));

describe('the dialog state the menu follows', () => {
  it('is said at once and then once per change, and no dialog is left once it stops', () => {
    const watchers = new Set<() => void>();
    let open = false;
    const said: boolean[] = [];
    const stop = followDialogsForMenu(
      (o) => said.push(o),
      (fn) => (watchers.add(fn), () => void watchers.delete(fn)),
      () => open
    );
    const change = (to: boolean) => {
      open = to;
      watchers.forEach((fn) => fn());
    };
    expect(said).toEqual([false]);
    change(true);
    // A second dialog over the first changes nothing the menu shows.
    change(true);
    change(false);
    change(true);
    expect(said).toEqual([false, true, false, true]);
    stop();
    expect(said).toEqual([false, true, false, true, false]);
    expect(watchers.size).toBe(0);
  });

  it('says a dialog already open at once', () => {
    const said: boolean[] = [];
    const stop = followDialogsForMenu(
      (o) => said.push(o),
      () => () => undefined,
      () => true
    );
    expect(said).toEqual([true]);
    stop();
    expect(said).toEqual([true, false]);
  });

  it('says nothing more when it stops with no dialog open', () => {
    const said: boolean[] = [];
    const stop = followDialogsForMenu(
      (o) => said.push(o),
      () => () => undefined,
      () => false
    );
    stop();
    expect(said).toEqual([false]);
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
    expect(getState().toasts).toEqual([]);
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
