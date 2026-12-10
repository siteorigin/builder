/**
 * Settings' Keyboard shortcuts lists every shortcut the editor handles (#2267, #4154): every key press the editor's
 * shortcut handler takes, and every key that steps through a visitor's journey in Preview, is on the reference, on each
 * platform, in that platform's words. A new editor shortcut fails here until the reference lists it.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { visitorStepKey } from '../../src/shared/preview-keys';

// What the keys do is left out: only whether the handler takes a press matters here, and what Add a project task asks for.
const showProjectTasks = vi.hoisted(() => vi.fn());
vi.mock('../../src/renderer/src/store', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  projectHistory: vi.fn(),
  toggleSidebar: vi.fn(),
  toggleRightPanel: vi.fn(),
  leaveSeoView: vi.fn(),
  leaveSiteSettings: vi.fn()
}));
vi.mock('../../src/renderer/src/lib/actions', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  askAiAbout: vi.fn(),
  deleteLayers: vi.fn(),
  duplicateLayers: vi.fn(),
  moveLayers: vi.fn(),
  ungroupLayers: vi.fn(),
  wrapLayers: vi.fn()
}));
vi.mock('../../src/renderer/src/lib/leave', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  saveNow: vi.fn()
}));
// Copy and Paste answer with whether they took the key.
vi.mock('../../src/renderer/src/lib/clipboard', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  copySelection: vi.fn(() => true),
  pasteShortcut: vi.fn(() => true)
}));
vi.mock('../../src/renderer/src/lib/publish-changes', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  publishChanges: vi.fn()
}));
vi.mock('../../src/renderer/src/lib/project-tasks', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  showProjectTasks
}));
vi.mock('../../src/renderer/src/lib/pane-cycle', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  cyclePane: vi.fn()
}));

// The renderer's modules sit outside the node tsconfig's file list, so they are loaded by a path built at run time.
const EDITOR = '../../src/renderer/src/Editor';
const STORE = '../../src/renderer/src/store';
const REFERENCE = '../../src/renderer/src/lib/shortcut-reference';
const KEY_LABELS = '../../src/renderer/src/lib/shortcut-keys';
const UI = '../../src/renderer/src/components/ui';
type Group = { title: string; rows: { action: string; keys: string[]; join: 'or' | 'then' }[] };
let handleShortcut: (key: string, mod: boolean, shift: boolean) => boolean;
let setState: (patch: Record<string, unknown>) => void;
let shortcutReference: (platform: string, askAi: string) => Group[];
let shortcutLabel: (keys: string, platform: string) => string;
let openDialogs: unknown[];
let openMenus: { count: number };

beforeAll(async () => {
  // The renderer modules read the preload bridge at import time; no text is selected on the page.
  vi.stubGlobal('window', {
    builder: { platform: 'darwin' },
    addEventListener: () => {},
    removeEventListener: () => {},
    getSelection: () => null
  });
  ({ handleShortcut } = await import(/* @vite-ignore */ EDITOR));
  ({ setState } = await import(/* @vite-ignore */ STORE));
  ({ shortcutReference } = await import(/* @vite-ignore */ REFERENCE));
  ({ shortcutLabel } = await import(/* @vite-ignore */ KEY_LABELS));
  ({ openDialogs, openMenus } = await import(/* @vite-ignore */ UI));
});

const PLATFORMS = ['darwin', 'win32', 'linux'];
const NAMED = [
  'Escape',
  'Delete',
  'Backspace',
  'Enter',
  'Tab',
  ' ',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`)
];
/** Every key a press can report: letters, digits and the US layout's punctuation, unshifted and shifted, then named keys. */
const KEYS = [...'abcdefghijklmnopqrstuvwxyz0123456789`-=[]\\;\',./~!@#$%^&*()_+{}|:"<>?', ...NAMED];
/** Named keys as the reference writes them, the Mac way. "|" is the backslash key with Shift held. */
const GLYPHS: Record<string, string> = {
  Escape: 'Esc',
  Backspace: '⌫',
  Delete: '⌦',
  Enter: '↩',
  Tab: '⇥',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  '|': '\\'
};
/** A press as the reference writes it, the Mac way: ⌘ is Cmd on a Mac and Ctrl elsewhere. */
const hint = (key: string, { mod = false, ctrl = false, alt = false, shift = false } = {}) =>
  `${ctrl ? '⌃' : ''}${alt ? '⌥' : ''}${shift ? '⇧' : ''}${mod ? '⌘' : ''}${GLYPHS[key] ?? key.toUpperCase()}`;

/**
 * Presses the editor takes as another way to a listed shortcut, with the action the reference lists it under: Shift
 * changes nothing for these keys (and "/" takes Shift on some layouts), Redo answers to both of its keys on every
 * platform while the reference names the one the Edit menu shows, and Delete and Backspace both delete.
 */
const SAME_AS: Record<string, string> = {
  '⇧⌘K': 'Command menu',
  '⇧⌘S': 'Save',
  '⇧⌘D': 'Duplicate',
  '⇧⌘/': 'Keyboard shortcuts',
  '⌘Y': 'Redo',
  '⇧⌘Y': 'Redo',
  '⇧⌘Z': 'Redo',
  '⌦': 'Delete',
  '⇧⌫': 'Delete',
  '⇧⌦': 'Delete',
  '⇧Esc': 'Step out of the selection'
};

/** The reference's groups for the editor's own shortcut handler: what works anywhere, on the project, and on what is
 *  selected. The others are a panel's or a field's own keys, which the handler never sees. */
const EDITOR_GROUPS = ['Anywhere in the editor', 'Project', 'Selected sections and elements'];

/** The reference on a platform, and the keys and actions its editor-wide groups list. */
function listed(platform: string) {
  const groups = shortcutReference(platform, 'Mod+J');
  const editor = groups.filter((g) => EDITOR_GROUPS.includes(g.title));
  expect(editor.map((g) => g.title)).toEqual(EDITOR_GROUPS);
  return {
    groups,
    keys: new Set(editor.flatMap((g) => g.rows.flatMap((r) => r.keys))),
    actions: new Set(editor.flatMap((g) => g.rows.map((r) => r.action)))
  };
}

const SELECTED = { owner: { kind: 'page', id: 'home' }, instancePath: [], nodeId: 'n1' };
/** The editor as the sweep finds it: editing or previewing, with an element selected or none. */
const STATES = [
  { mode: 'edit', selection: SELECTED },
  { mode: 'edit', selection: null },
  { mode: 'preview', selection: SELECTED },
  { mode: 'preview', selection: null }
];

/** Every press the editor's shortcut handler takes in any of STATES, written the Mac way. */
function takenPresses(): string[] {
  const taken: string[] = [];
  for (const state of STATES)
    for (const key of KEYS)
      for (const mod of [false, true])
        for (const shift of [false, true]) {
          setState({
            ...state,
            modal: null,
            leaving: false,
            layerSet: null,
            slotTarget: null,
            definitionMode: null,
            templateMode: null
          });
          // A key held with Shift reports its shifted letter, as a browser does.
          const pressed = shift && key.length === 1 ? key.toUpperCase() : key;
          if (handleShortcut(pressed, mod, shift)) taken.push(hint(key, { mod, shift }));
        }
  return [...new Set(taken)];
}

describe('the keyboard shortcuts reference', () => {
  beforeEach(() => setState({ modal: null, leaving: false }));

  it('opens Notes & tasks at a new task on Shift+Cmd/Ctrl+T, but not over a dialog or an open menu (#4154)', () => {
    showProjectTasks.mockClear();
    expect(handleShortcut('T', true, true)).toBe(true);
    expect(showProjectTasks.mock.calls).toEqual([[true]]);
    setState({ modal: { kind: 'export' } });
    expect(handleShortcut('T', true, true)).toBe(true);
    setState({ modal: null });
    openDialogs.push({});
    expect(handleShortcut('T', true, true)).toBe(true);
    openDialogs.splice(0);
    openMenus.count++;
    try {
      expect(handleShortcut('T', true, true)).toBe(true);
    } finally {
      openMenus.count--;
    }
    expect(showProjectTasks).toHaveBeenCalledTimes(1);
    // Cmd/Ctrl+T alone is not the editor's.
    expect(handleShortcut('t', true, false)).toBe(false);
  });

  it('finds the editor’s shortcuts by pressing every key (the sweep itself works)', () => {
    const taken = takenPresses();
    for (const known of ['⌘K', '⌘/', '⇧⌘F', '⇧⌘T', '⌘S', '⌘C', '⌘V', '⇧⌘↑', '⌫', 'Esc', 'F6', '⇧F6']) expect(taken).toContain(known);
    expect(taken).not.toContain('K');
    expect(taken).not.toContain('⌘T');
  });

  it.each(PLATFORMS)('lists every key press the editor takes on %s', (platform) => {
    const { keys, actions } = listed(platform);
    const missing = takenPresses().filter((h) => !keys.has(shortcutLabel(h, platform)) && !(SAME_AS[h] && actions.has(SAME_AS[h])));
    expect(missing, `taken by Editor's handleShortcut but not in the reference on ${platform}`).toEqual([]);
  });

  it.each(PLATFORMS)('lists every key that steps through a visitor’s journey on %s under Preview', (platform) => {
    const mac = platform === 'darwin';
    const preview = listed(platform).groups.find((g) => g.title === 'Preview')!;
    const steps: string[] = [];
    for (const key of KEYS)
      for (let held = 0; held < 16; held++) {
        const [meta, ctrl, alt, shift] = [1, 2, 4, 8].map((bit) => !!(held & bit));
        const dir = visitorStepKey({ key, meta, ctrl, alt, shift }, mac);
        if (!dir) continue;
        // ⌘ is Cmd on a Mac and Ctrl elsewhere, where the Windows or Super key has no glyph of its own.
        const h = mac ? hint(key, { mod: meta, ctrl, alt, shift }) : meta ? `Super+${key}` : hint(key, { mod: ctrl, alt, shift });
        const row = preview.rows.find((r) => r.action === (dir === 'back' ? 'Back' : 'Forward'));
        expect(row?.keys, `${platform} ${h}`).toContain(shortcutLabel(h, platform));
        steps.push(h);
      }
    expect(steps.length, platform).toBe(2);
  });
});
