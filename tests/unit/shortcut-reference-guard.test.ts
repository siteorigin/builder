/**
 * Settings' Keyboard shortcuts lists every shortcut the editor handles (#2267, #4154): every key press the editor's
 * shortcut handler takes, and every key that steps through a visitor's journey in Preview, is on the reference, on each
 * platform, in that platform's words. A new editor shortcut fails here until the reference lists it.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { visitorStepKey } from '../../src/shared/preview-keys';

// What the keys do is left out: only whether the handler takes a press matters here.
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
  pasteCopy: vi.fn(() => true)
}));
vi.mock('../../src/renderer/src/lib/publish-changes', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  publishChanges: vi.fn()
}));
vi.mock('../../src/renderer/src/lib/project-tasks', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  showProjectTasks: vi.fn()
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
type Group = { title: string; rows: { action: string; keys: string[]; join: 'or' | 'then' }[] };
let handleShortcut: (key: string, mod: boolean, shift: boolean) => boolean;
let setState: (patch: Record<string, unknown>) => void;
let shortcutReference: (platform: string, askAi: string) => Group[];
let shortcutLabel: (keys: string, platform: string) => string;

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

/** The reference's keys on a platform, with the actions listed under each, and the actions it lists. */
function listed(platform: string) {
  const groups = shortcutReference(platform, 'Mod+J');
  const keys = new Map<string, string[]>();
  for (const g of groups) for (const r of g.rows) for (const k of r.keys) keys.set(k, [...(keys.get(k) ?? []), `${g.title}: ${r.action}`]);
  return { groups, keys, actions: new Set(groups.flatMap((g) => g.rows.map((r) => r.action))) };
}

/** Every press the editor's shortcut handler takes, written the Mac way, with an element selected while editing. */
function takenPresses(): string[] {
  const taken: string[] = [];
  for (const key of KEYS)
    for (const mod of [false, true])
      for (const shift of [false, true]) {
        setState({
          modal: null,
          leaving: false,
          mode: 'edit',
          selection: { owner: { kind: 'page', id: 'home' }, instancePath: [], nodeId: 'n1' },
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
