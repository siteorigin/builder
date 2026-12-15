/**
 * The keyboard shortcuts reference and the keys that reach it (#2267): Cmd/Ctrl+/ opens Settings on the reference,
 * from the editor and from the preview frame, and F6 is passed on out of the page; the reference lists the keys as each
 * platform writes them, and can be searched by action, place or key (#5911); a focus point's arrow keys step by one
 * point, or ten with Shift.
 */
import { forwardedKeyRuns, type HistoryContext } from '../../src/renderer/src/lib/history';
import { forwardsKey } from '../../src/main/history-keys';
import type { ShortcutChord } from '@shared/shortcuts';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The renderer's modules sit outside the node tsconfig's file list, so they are loaded by a path built at run time.
const EDITOR = '../../src/renderer/src/Editor';
const STORE = '../../src/renderer/src/store';
const FOCUS = '../../src/renderer/src/panels/FocusEditor';
const REFERENCE_LIST = '../../src/renderer/src/lib/shortcut-reference';
type Group = { title: string; rows: { action: string; keys: string[]; join: 'or' | 'then' }[] };
let shortcutReference: (platform: string, askAi: string, ai?: boolean) => Group[];
let searchShortcuts: (groups: Group[], search: string) => Group[];
let matchesSearch: (entry: { action: string; group: string; keys: string[]; also?: string }, search: string) => boolean;
let handleShortcut: (key: string, mod: boolean, shift: boolean) => boolean;
let editorWideKey: (k: ShortcutChord, mac: boolean) => boolean;
let getState: () => { modal: unknown };
let setState: (patch: Record<string, unknown>) => void;
let stepPercent: (text: string, shown: number, delta: number) => number;

beforeAll(async () => {
  // The renderer modules read the preload bridge at import time.
  vi.stubGlobal('window', { builder: { platform: 'darwin' }, addEventListener: () => {}, removeEventListener: () => {} });
  ({ handleShortcut, editorWideKey } = await import(/* @vite-ignore */ EDITOR));
  ({ getState, setState } = await import(/* @vite-ignore */ STORE));
  ({ stepPercent } = await import(/* @vite-ignore */ FOCUS));
  ({ shortcutReference, searchShortcuts, matchesSearch } = await import(/* @vite-ignore */ REFERENCE_LIST));
});

const REFERENCE = { kind: 'settings', tab: 'shortcuts', focus: 'keyboard-shortcuts' };
const press = (over: Partial<{ key: string; code: string; meta: boolean; ctrl: boolean; shift: boolean; alt: boolean }> = {}) => ({
  key: '/',
  code: 'Slash',
  meta: false,
  ctrl: false,
  shift: false,
  alt: false,
  ...over
});
const canvas: HistoryContext = { editor: true, mode: 'edit', inlineEdit: false, frameText: false, overlay: false, focus: 'canvas' };

describe('Cmd/Ctrl+/ opens the keyboard shortcuts reference, in its own section (#5911)', () => {
  beforeEach(() => setState({ modal: null, leaving: false }));

  it('opens Settings on the reference and is consumed', () => {
    expect(handleShortcut('/', true, false)).toBe(true);
    expect(getState().modal).toEqual(REFERENCE);
  });

  it('works where / takes Shift on the keyboard', () => {
    expect(handleShortcut('/', true, true)).toBe(true);
    expect(getState().modal).toEqual(REFERENCE);
  });

  it('never replaces another open dialog', () => {
    setState({ modal: { kind: 'export' } });
    expect(handleShortcut('/', true, false)).toBe(true);
    expect(getState().modal).toEqual({ kind: 'export' });
  });

  it('is nothing without the modifier', () => {
    expect(handleShortcut('/', false, false)).toBe(false);
    expect(getState().modal).toBeNull();
  });

  it('is passed on by the main process and run from the page, in Edit and in Preview, but not while site copy is edited', () => {
    expect(forwardsKey(press({ meta: true }), 'Mod+J', true)).toBe(true);
    expect(forwardsKey(press({ ctrl: true }), 'Mod+J', false)).toBe(true);
    expect(forwardsKey(press(), 'Mod+J', true)).toBe(false);
    expect(forwardsKey(press({ meta: true, alt: true }), 'Mod+J', true)).toBe(false);
    expect(forwardedKeyRuns(canvas, '/', true)).toBe(true);
    expect(forwardedKeyRuns({ ...canvas, mode: 'preview' }, '/', true)).toBe(true);
    expect(forwardedKeyRuns({ ...canvas, inlineEdit: true }, '/', true)).toBe(false);
  });
});

describe('platform text entry and command modifiers', () => {
  it.each(['\\', '|', 'k', 's', 'e'])('leaves Ctrl+Alt+%s to AltGr in the editor and the page', (key) => {
    const chord = press({ key, ctrl: true, alt: true });
    expect(editorWideKey(chord, false)).toBe(false);
    expect(forwardsKey(chord, 'Mod+J', false)).toBe(false);
    expect(editorWideKey({ ...chord, alt: false }, false)).toBe(true);
    expect(forwardsKey({ ...chord, alt: false }, 'Mod+J', false)).toBe(true);
  });

  it.each([
    ['Control on a Mac', true, false, true, false],
    ['Command on a Mac', true, true, false, true],
    ['Control elsewhere', false, false, true, true],
    ['the Windows key elsewhere', false, true, false, false]
  ])('routes Publish from %s', (_name, mac, meta, ctrl, runs) => {
    const chord = press({ key: 'e', code: 'KeyE', meta, ctrl });
    expect(editorWideKey(chord, mac)).toBe(runs);
    expect(forwardsKey(chord, 'Mod+J', mac)).toBe(runs);
  });

  it('never takes a Mac’s Control chord for the bare key', () => {
    for (const key of ['Backspace', 'Delete', 'Escape', 'F6'])
      expect(forwardsKey(press({ key, code: key, ctrl: true }), 'Mod+J', true), key).toBe(false);
  });
});

describe('Shift+Cmd/Ctrl+T, Add a project task, from anywhere in the editor (#4154)', () => {
  const chord = (over: Partial<{ key: string; meta: boolean; ctrl: boolean; shift: boolean }> = {}) => ({
    key: 'T',
    meta: false,
    ctrl: false,
    shift: true,
    alt: false,
    ...over
  });

  it('works from a field and from Component Studio’s board, as the other editor-wide keys do', () => {
    expect(editorWideKey(chord({ meta: true }), true)).toBe(true);
    expect(editorWideKey(chord({ ctrl: true, key: 't' }), false)).toBe(true);
    // Cmd/Ctrl+T alone, and Shift+T, are typing.
    expect(editorWideKey(chord({ meta: true, shift: false, key: 't' }), true)).toBe(false);
    expect(editorWideKey(chord(), true)).toBe(false);
    // The keys it sits beside in the reference, which already worked from a field.
    for (const key of ['k', 'e', 's', '\\', '/']) expect(editorWideKey(chord({ key, meta: true, shift: false }), true), key).toBe(true);
    expect(editorWideKey(chord({ key: 'F', ctrl: true }), false)).toBe(true);
    // Not keys that act on what is selected, or that a field keeps.
    for (const key of ['c', 'v', 'z', 'd', 'g', 'a'])
      expect(editorWideKey(chord({ key, meta: true, shift: false }), true), key).toBe(false);
  });

  it('is passed on by the main process with Shift only, and run from the page in Edit and Preview but not while site copy is edited', () => {
    const t = (over = {}) => press({ key: 'T', code: 'KeyT', shift: true, ...over });
    expect(forwardsKey(t({ meta: true }), 'Mod+J', true)).toBe(true);
    expect(forwardsKey(t({ ctrl: true }), 'Mod+J', false)).toBe(true);
    // Cmd/Ctrl+T alone, and with Alt, stay the page's.
    expect(forwardsKey(t({ meta: true, shift: false, key: 't' }), 'Mod+J', true)).toBe(false);
    expect(forwardsKey(t({ meta: true, alt: true }), 'Mod+J', true)).toBe(false);
    expect(forwardsKey(t({ ctrl: true, alt: true }), 'Mod+J', false)).toBe(false);
    expect(forwardsKey(t(), 'Mod+J', true)).toBe(false);
    expect(forwardedKeyRuns(canvas, 'T', true)).toBe(true);
    expect(forwardedKeyRuns({ ...canvas, mode: 'preview' }, 'T', true)).toBe(true);
    expect(forwardedKeyRuns({ ...canvas, frameText: true }, 'T', true)).toBe(true);
    expect(forwardedKeyRuns({ ...canvas, inlineEdit: true }, 'T', true)).toBe(false);
  });
});

describe('F6 from the page', () => {
  beforeEach(() => setState({ modal: null, leaving: false }));

  it('is passed on by the main process, with or without Shift, and never with another modifier', () => {
    const f6 = (over = {}) => press({ key: 'F6', code: 'F6', ...over });
    expect(forwardsKey(f6(), 'Mod+J', true)).toBe(true);
    expect(forwardsKey(f6({ shift: true }), 'Mod+J', false)).toBe(true);
    expect(forwardsKey(f6({ alt: true }), 'Mod+J', false)).toBe(false);
    expect(forwardsKey(f6({ meta: true }), 'Mod+J', true)).toBe(false);
    expect(forwardsKey(f6({ ctrl: true }), 'Mod+J', false)).toBe(false);
  });

  it('runs from the page in Edit and in Preview, from a field on it and from site copy being edited, but not under a menu or dialog', () => {
    expect(forwardedKeyRuns(canvas, 'F6', false)).toBe(true);
    expect(forwardedKeyRuns({ ...canvas, mode: 'preview' }, 'F6', false)).toBe(true);
    expect(forwardedKeyRuns({ ...canvas, frameText: true }, 'F6', false)).toBe(true);
    expect(forwardedKeyRuns({ ...canvas, inlineEdit: true }, 'F6', false)).toBe(true);
    expect(forwardedKeyRuns({ ...canvas, overlay: true }, 'F6', false)).toBe(false);
    expect(forwardedKeyRuns({ ...canvas, focus: 'other' }, 'F6', false)).toBe(false);
    expect(forwardedKeyRuns(canvas, 'F6', true)).toBe(false);
  });

  it('moves nothing while a dialog is open, and is still consumed', () => {
    setState({ modal: { kind: 'export' } });
    expect(handleShortcut('F6', false, false)).toBe(true);
    expect(getState().modal).toEqual({ kind: 'export' });
  });
});

describe('the reference', () => {
  const rows = (platform: string, askAi = 'Mod+J') =>
    new Map(
      shortcutReference(platform, askAi).flatMap((g) => g.rows.map((r) => [r.action, r.keys.join(r.join === 'then' ? ' then ' : ' or ')]))
    );

  it('writes the keys the Mac way on a Mac, and by name on Windows and Linux', () => {
    const mac = rows('darwin');
    const win = rows('win32');
    expect(mac.get('Command menu')).toBe('⌘K');
    expect(win.get('Command menu')).toBe('Ctrl+K');
    expect(mac.get('Keyboard shortcuts')).toBe('⌘/');
    expect(win.get('Keyboard shortcuts')).toBe('Ctrl+/');
    expect(win.get('Find and replace')).toBe('Ctrl+Shift+F');
    expect(win.get('Move up or down')).toBe('Ctrl+Shift+↑ or Ctrl+Shift+↓');
    expect(win.get('Move to the previous pane or waiting notice')).toBe('Shift+F6');
    expect(win.get('Leave the code editor')).toBe('Esc then Tab');
    expect(win.get('Step by 10%')).toBe('Shift+↑ or Shift+↓');
  });

  it('lists Add a project task, which works anywhere in the editor (#4154)', () => {
    const anywhere = (platform: string) => shortcutReference(platform, 'Mod+J').find((g) => g.title === 'Anywhere in the editor')!;
    expect(anywhere('darwin').rows.find((r) => r.action === 'Add a project task')?.keys).toEqual(['⇧⌘T']);
    expect(anywhere('win32').rows.find((r) => r.action === 'Add a project task')?.keys).toEqual(['Ctrl+Shift+T']);
    expect(anywhere('linux').rows.find((r) => r.action === 'Add a project task')?.keys).toEqual(['Ctrl+Shift+T']);
  });

  it('names the keys each platform has its own of', () => {
    expect(rows('darwin').get('Redo')).toBe('⇧⌘Z');
    expect(rows('linux').get('Redo')).toBe('Ctrl+Shift+Z');
    expect(rows('win32').get('Redo')).toBe('Ctrl+Y');
    expect(rows('darwin').get('Back')).toBe('⌘[');
    expect(rows('win32').get('Forward')).toBe('Alt+→');
    expect(rows('linux').get('Back')).toBe('Alt+←');
    expect(rows('linux').get('Command menu')).toBe('Ctrl+K');
    // The menu button stands in for a menu bar off macOS only.
    expect(rows('darwin').has('Open the app menu')).toBe(false);
    expect(rows('linux').get('Open the app menu')).toBe('F10');
  });

  it('shows Edit with AI on the key it has now', () => {
    expect(rows('darwin').get('Edit with AI')).toBe('⌘J');
    expect(rows('darwin', 'Mod+Shift+L').get('Edit with AI')).toBe('⇧⌘L');
    expect(rows('win32', 'Mod+Shift+L').get('Edit with AI')).toBe('Ctrl+Shift+L');
    // Pressed inside the AI column, the same key hides it (#2895).
    expect(rows('darwin').get('Hide AI, from inside it')).toBe('⌘J');
    expect(rows('win32', 'Mod+Shift+L').get('Hide AI, from inside it')).toBe('Ctrl+Shift+L');
  });

  it('lists the canvas’s own keys, which reach and move the selection (#4151), and open cursor chat (#4646)', () => {
    for (const platform of ['darwin', 'win32', 'linux']) {
      // In a group of their own, as the canvas takes them only while editing.
      const group = shortcutReference(platform, 'Mod+J').find((g) => g.title === 'The canvas, while editing');
      expect(group?.rows.map((r) => [r.action, r.keys.join(' or ')])).toEqual([
        ['Go to the selection’s toolbar', 'Tab'],
        ['Select the next or previous section or element', '↓ or ↑'],
        ['Select the first thing inside the selection', '→'],
        ['Select what holds the selection', '←'],
        // While a live session shares the pointer (#4646).
        ['Say something beside your pointer in a live session', '/']
      ]);
    }
  });

  it('lists each action once in a group, with keys', () => {
    for (const g of shortcutReference('darwin', 'Mod+J')) {
      expect(new Set(g.rows.map((r) => r.action)).size, g.title).toBe(g.rows.length);
      for (const r of g.rows) expect(r.keys.length, r.action).toBeGreaterThan(0);
    }
  });
});

describe('searching the reference (#5911)', () => {
  const found = (search: string, platform = 'darwin') =>
    searchShortcuts(shortcutReference(platform, 'Mod+J'), search).flatMap((g) => g.rows.map((r) => r.action));

  it('finds every use of the arrow keys by the word, plural or not, under the groups that say where each works', () => {
    const groups = searchShortcuts(shortcutReference('darwin', 'Mod+J'), 'arrow');
    const actions = groups.flatMap((g) => g.rows.map((r) => r.action));
    expect(actions).toEqual(
      expect.arrayContaining(['Select the next or previous section or element', 'Move a page up or down', 'Step by 10%'])
    );
    expect(groups.map((g) => g.title)).toEqual(
      expect.arrayContaining(['The canvas, while editing', 'Pages and Layers', 'Image focus point'])
    );
    for (const g of groups) for (const r of g.rows) expect(r.keys.join(' '), r.action).toMatch(/[↑↓←→]/);
    expect(found('arrows')).toEqual(actions);
  });

  it('reads a chord however it is written, and its letter as the key alone', () => {
    for (const search of ['cmd k', 'cmd+k', '⌘k', 'Command K']) expect(found(search), search).toEqual(['Command menu']);
    expect(found('cmd c')).toEqual(['Copy']);
    expect(found('ctrl+k', 'win32')).toEqual(['Command menu']);
  });

  it('finds an action by its own words, short ones included, and narrows as they are typed', () => {
    expect(found('add a project task')).toEqual(['Add a project task']);
    expect(found('move a page up or down')).toEqual(['Move a page up or down']);
    expect(found('image a').length).toBeGreaterThan(0);
    expect(found('image arrow').every((a) => /image|step/i.test(a))).toBe(true);
  });

  it('keeps a plus that is the key, rather than dropping it and matching everything', () => {
    const all = shortcutReference('darwin', 'Mod+J').flatMap((g) => g.rows).length;
    for (const search of ['+', '⌘+', 'ctrl++']) expect(found(search).length, search).toBeLessThan(all);
  });

  it('finds keys by the names Windows and Linux give them', () => {
    expect(found('esc', 'win32')).toContain('Clear a find or search');
    expect(found('opt up')).toEqual(expect.arrayContaining(['Move a picked image up or down']));
  });

  it('keeps everything for an empty search, and nothing for one no shortcut answers to', () => {
    const all = shortcutReference('darwin', 'Mod+J');
    expect(searchShortcuts(all, '  ')).toBe(all);
    expect(found('zzqx')).toEqual([]);
  });

  it('finds the shortcuts that can be changed by what they do, as well as by their keys', () => {
    const send = { action: 'Enter in an AI message', group: 'Shortcuts you can change', keys: ['↵'], also: 'send new line' };
    for (const search of ['send', 'enter', 'new line', 'return']) expect(matchesSearch(send, search), search).toBe(true);
    expect(matchesSearch({ action: 'Edit with AI', group: 'Shortcuts you can change', keys: ['⌘J'] }, 'cmd j')).toBe(true);
  });

  it('leaves out a group whose every key needs AI features, rather than a heading over nothing', () => {
    const titles = shortcutReference('darwin', 'Mod+J', false).map((g) => g.title);
    expect(titles).not.toContain('AI conversation');
    expect(shortcutReference('darwin', 'Mod+J', false).every((g) => g.rows.length > 0)).toBe(true);
  });
});

describe('a focus point coordinate stepped with the arrow keys', () => {
  it('steps what the field shows, typed or saved', () => {
    expect(stepPercent('20', 50, 1)).toBe(21);
    expect(stepPercent('40%', 20, 10)).toBe(50);
    expect(stepPercent('12.5', 50, -1)).toBe(11.5);
  });

  it('steps the point the picture shows when the field is empty or cannot be read', () => {
    expect(stepPercent('', 50, 1)).toBe(51);
    expect(stepPercent('abc', 30, -10)).toBe(20);
  });

  it('stays between 0 and 100, rounded as the point is stored', () => {
    expect(stepPercent('95', 50, 10)).toBe(100);
    expect(stepPercent('3', 50, -10)).toBe(0);
    expect(stepPercent('100', 50, 1)).toBe(100);
    // Rounded to one place as formatFocus stores it: 1.15 is 1.2, never 1.1.
    expect(stepPercent('0.15', 50, 1)).toBe(1.2);
  });
});
