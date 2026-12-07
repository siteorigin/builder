/**
 * A control's shortcut for its tooltip (#2961) comes from the row Settings' Keyboard shortcuts lists, so the two can
 * never disagree: the same keys, written the platform's way, and the same keys again for `aria-keyshortcuts`.
 */
import { describe, expect, it } from 'vitest';
import { ariaKeys, controlShortcut, shortcutReference, type ShortcutId } from '../../src/renderer/src/lib/shortcut-reference';

const IDS: ShortcutId[] = [
  'copy',
  'paste',
  'duplicate',
  'wrap',
  'ungroup',
  'delete',
  'stepOut',
  'rowOptions',
  'back',
  'forward',
  'commandMenu',
  'keyboardShortcuts',
  'appSettings',
  'askAi',
  'captureScreenshot',
  'findReplace',
  'addTask',
  'toggleSidebar',
  'toggleRightPanel',
  'save',
  'undo',
  'redo',
  'publish',
  'publishChanges',
  'newProject',
  'openProject',
  'closeProject'
];
const ACTIONS: Record<string, string> = {
  copy: 'Copy',
  paste: 'Paste',
  duplicate: 'Duplicate',
  wrap: 'Wrap in a Stack',
  ungroup: 'Ungroup',
  delete: 'Delete',
  stepOut: 'Step out of the selection',
  rowOptions: 'Row options',
  back: 'Back',
  forward: 'Forward',
  commandMenu: 'Command menu',
  keyboardShortcuts: 'Keyboard shortcuts',
  appSettings: 'App settings',
  askAi: 'Edit with AI',
  captureScreenshot: 'Capture a screenshot for the AI',
  findReplace: 'Find and replace',
  addTask: 'Add a project task',
  toggleSidebar: 'Show or hide the sidebar',
  toggleRightPanel: 'Show or hide the right panel',
  save: 'Save',
  undo: 'Undo',
  redo: 'Redo',
  publish: 'Publish',
  publishChanges: 'Publish changes',
  newProject: 'New project',
  openProject: 'Open project',
  closeProject: 'Close project'
};

describe('a control’s shortcut', () => {
  it.each(['darwin', 'win32', 'linux'])('is the Settings row’s keys on %s, with the Edit with AI key as it is set', (platform) => {
    for (const askAi of ['Mod+J', 'Mod+Shift+L']) {
      const rows = shortcutReference(platform, askAi).flatMap((g) => g.rows);
      for (const id of IDS) {
        const row = rows.find((r) => r.action === ACTIONS[id]);
        expect(row, id).toBeDefined();
        expect(controlShortcut(id, platform, askAi), id).toMatchObject({ keys: row!.keys, join: row!.join });
      }
    }
  });

  it('gives each key of a row that lists several its own, as Move up and Move down have', () => {
    expect(controlShortcut('moveUp', 'darwin', 'Mod+J')).toEqual({ keys: ['⇧⌘↑'], join: 'or', aria: 'Meta+Shift+ArrowUp' });
    expect(controlShortcut('moveDown', 'win32', 'Mod+J')).toEqual({ keys: ['Ctrl+Shift+↓'], join: 'or', aria: 'Control+Shift+ArrowDown' });
    expect(controlShortcut('collapseRow', 'darwin', 'Mod+J')).toEqual({ keys: ['←'], join: 'or', aria: 'ArrowLeft' });
    expect(controlShortcut('expandRow', 'win32', 'Mod+J')).toEqual({ keys: ['→'], join: 'or', aria: 'ArrowRight' });
    expect(controlShortcut('clearSearch', 'linux', 'Mod+J')).toMatchObject({ keys: ['Esc'] });
    expect(controlShortcut('pickUp', 'darwin', 'Mod+J')).toEqual({ keys: ['⌥↑'], join: 'or', aria: 'Alt+ArrowUp' });
    expect(controlShortcut('pickDown', 'linux', 'Mod+J')).toEqual({ keys: ['Alt+↓'], join: 'or', aria: 'Alt+ArrowDown' });
    // The row itself still lists both.
    const row = shortcutReference('darwin', 'Mod+J')
      .flatMap((g) => g.rows)
      .find((r) => r.action === 'Move up or down');
    expect(row?.keys).toEqual(['⇧⌘↑', '⇧⌘↓']);
  });

  it('names the app menu’s key only where there is an app menu button', () => {
    expect(controlShortcut('appMenu', 'darwin', 'Mod+J')).toBeUndefined();
    expect(controlShortcut('appMenu', 'win32', 'Mod+J')).toMatchObject({ keys: ['F10'], aria: 'F10' });
  });

  it('writes the keys as each platform does, and for aria-keyshortcuts in its terms', () => {
    expect(controlShortcut('toggleRightPanel', 'darwin', 'Mod+J')).toEqual({ keys: ['⇧⌘\\'], join: 'or', aria: 'Meta+Shift+\\' });
    expect(controlShortcut('toggleRightPanel', 'win32', 'Mod+J')).toEqual({
      keys: ['Ctrl+Shift+\\'],
      join: 'or',
      aria: 'Control+Shift+\\'
    });
    expect(controlShortcut('toggleRightPanel', 'linux', 'Mod+J')).toEqual({
      keys: ['Ctrl+Shift+\\'],
      join: 'or',
      aria: 'Control+Shift+\\'
    });
    expect(controlShortcut('askAi', 'darwin', 'Mod+Shift+L')).toEqual({ keys: ['⇧⌘L'], join: 'or', aria: 'Meta+Shift+L' });
    expect(controlShortcut('askAi', 'win32', 'Mod+J')).toEqual({ keys: ['Ctrl+J'], join: 'or', aria: 'Control+J' });
    // Notes & tasks' button names its key from the reference (#4154).
    expect(controlShortcut('addTask', 'darwin', 'Mod+J')).toEqual({ keys: ['⇧⌘T'], join: 'or', aria: 'Meta+Shift+T' });
    expect(controlShortcut('addTask', 'linux', 'Mod+J')).toEqual({ keys: ['Ctrl+Shift+T'], join: 'or', aria: 'Control+Shift+T' });
    // Redo is the Edit menu's on each platform.
    expect(controlShortcut('redo', 'win32', 'Mod+J')?.keys).toEqual(['Ctrl+Y']);
    expect(controlShortcut('redo', 'linux', 'Mod+J')?.keys).toEqual(['Ctrl+Shift+Z']);
  });

  it('reads the Mac’s glyphs as key names', () => {
    expect(ariaKeys('⌫', true)).toBe('Backspace');
    expect(ariaKeys('⇧⌘↑', true)).toBe('Meta+Shift+ArrowUp');
    expect(ariaKeys('⇧⌘↑', false)).toBe('Control+Shift+ArrowUp');
    expect(ariaKeys('⌥←', false)).toBe('Alt+ArrowLeft');
    expect(ariaKeys('Esc', true)).toBe('Escape');
    expect(ariaKeys('⇧F10', false)).toBe('Shift+F10');
    // ARIA's own separators, named.
    expect(ariaKeys('⌘+', true)).toBe('Meta+Plus');
    expect(ariaKeys('⇧ ', false)).toBe('Shift+Space');
    for (const [glyph, name] of [
      ['⌃⇥', 'Control+Tab'],
      ['⌦', 'Delete'],
      ['↩', 'Enter'],
      ['⎋', 'Escape'],
      ['⇥', 'Tab'],
      ['↓', 'ArrowDown'],
      ['→', 'ArrowRight']
    ])
      expect(ariaKeys(glyph, true)).toBe(name);
  });
});
