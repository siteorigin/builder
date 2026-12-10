import { CANVAS_SHORTCUTS, shortcutHint } from '@shared/shortcuts';
import { windowChrome } from '@shared/window-chrome';
import { shortcutLabel } from './shortcut-keys';

/** One line of the reference: what happens, and the keys that do it, written as the platform writes them. */
export interface ShortcutRow {
  action: string;
  keys: string[];
  /** 'or': any one of the keys does it. 'then': they are pressed one after the other. */
  join: 'or' | 'then';
}

export interface ShortcutGroup {
  title: string;
  rows: ShortcutRow[];
}

/** The rows a control's tooltip names its shortcut by (components/Tooltip), so the two can never disagree. */
export type ShortcutId =
  | 'commandMenu'
  | 'keyboardShortcuts'
  | 'appSettings'
  | 'askAi'
  | 'captureScreenshot'
  | 'findReplace'
  | 'addTask'
  | 'backToAuthor'
  | 'toggleSidebar'
  | 'toggleRightPanel'
  | 'appMenu'
  | 'save'
  | 'undo'
  | 'redo'
  | 'publish'
  | 'publishChanges'
  | 'zoomIn'
  | 'zoomOut'
  | 'zoomFit'
  | 'zoom100'
  | 'switchMode'
  | 'columnGrid'
  | 'newProject'
  | 'openProject'
  | 'closeProject'
  | 'cut'
  | 'copy'
  | 'paste'
  | 'duplicate'
  | 'wrap'
  | 'ungroup'
  | 'delete'
  | 'moveUp'
  | 'moveDown'
  | 'stepOut'
  | 'rowOptions'
  | 'back'
  | 'forward'
  | 'pickUp'
  | 'pickDown'
  | 'collapseRow'
  | 'expandRow'
  | 'clearSearch'
  | 'findInChat'
  | 'findNext'
  | 'findPrevious';

/** A row as it is written, once, the Mac way: `hints` are read in each platform's words by `shortcutLabel`. */
interface RowSource {
  action: string;
  hints: string[];
  join: 'or' | 'then';
  id?: ShortcutId;
  /** A row of keys that each do their own thing (Move up or down) names each key, so a control can show its own. */
  each?: ShortcutId[];
  /** The AI column's, which AI features off leave out (#3385). */
  ai?: true;
}

/**
 * Every editor shortcut, for Settings → General → Keyboard shortcuts (#2267), grouped by where it works. `platform` as
 * Node names it (darwin, win32, linux); `askAi` is Edit with AI's binding in use. Keys are written once the Mac way and
 * read on Windows and Linux in their words (see shortcutLabel), and the few that differ by platform are chosen here.
 * With AI features off (`ai` false, #3385) the AI column's keys are not listed: they do nothing then.
 */
export function shortcutReference(platform: string, askAi: string, ai = true): ShortcutGroup[] {
  return referenceSource(platform, askAi)
    .map((g) => ({ title: g.title, rows: g.rows.filter((r) => ai || !r.ai) }))
    .map((g) => ({
      title: g.title,
      rows: g.rows.map((r) => ({ action: r.action, keys: r.hints.map((k) => shortcutLabel(k, platform)), join: r.join }))
    }));
}

function referenceSource(platform: string, askAi: string): { title: string; rows: RowSource[] }[] {
  const mac = platform === 'darwin';
  const row = (action: string, hints: string[], join: 'or' | 'then' = 'or', id?: ShortcutId): RowSource => ({
    action,
    hints,
    join,
    ...(id && { id })
  });
  const named = (id: ShortcutId, action: string, hints: string[]) => row(action, hints, 'or', id);
  const each = (action: string, hints: string[], ids: ShortcutId[]): RowSource => ({ action, hints, join: 'or', each: ids });
  const canvas = (command: keyof typeof CANVAS_SHORTCUTS) => shortcutHint(CANVAS_SHORTCUTS[command].binding);
  return [
    {
      title: 'Anywhere in the editor',
      rows: [
        named('commandMenu', 'Command menu', ['⌘K']),
        named('keyboardShortcuts', 'Keyboard shortcuts', ['⌘/']),
        named('appSettings', 'App settings', ['⌘,']),
        { ...named('askAi', 'Edit with AI', [shortcutHint(askAi)]), ai: true },
        // The same key, pressed inside the AI column, hides it (#2895).
        { ...row('Hide AI, from inside it', [shortcutHint(askAi)]), ai: true },
        // A region of the page on the canvas, attached to the AI message (#4538).
        { ...named('captureScreenshot', 'Capture a screenshot for the AI', ['⇧⌘S']), ai: true },
        named('findReplace', 'Find and replace', ['⇧⌘F']),
        // Notes & tasks, open at a new task (#2890, #4154).
        named('addTask', 'Add a project task', ['⇧⌘T']),
        // Out of a View as preview (#5206), from wherever the preview has the author.
        named('backToAuthor', 'Back to Author view, while viewing as another role', ['⇧⌘A']),
        row('Move to the next pane or waiting notice', ['F6']),
        row('Move to the previous pane or waiting notice', ['⇧F6']),
        named('toggleSidebar', 'Show or hide the sidebar', ['⌘\\']),
        named('toggleRightPanel', 'Show or hide the right panel', ['⇧⌘\\']),
        // The menu button stands in for a menu bar off macOS.
        ...(windowChrome(platform).menuButton ? [named('appMenu', 'Open the app menu', ['F10'])] : [])
      ]
    },
    {
      title: 'Project',
      rows: [
        named('save', 'Save', ['⌘S']),
        named('undo', 'Undo', ['⌘Z']),
        // As the Edit menu names it on each platform.
        named('redo', 'Redo', [platform === 'win32' ? '⌘Y' : '⇧⌘Z']),
        named('publish', 'Publish', ['⌘E']),
        named('publishChanges', 'Publish changes', ['⇧⌘E']),
        named('newProject', 'New project', ['⇧⌘N']),
        named('openProject', 'Open project', ['⌘O']),
        named('closeProject', 'Close project', ['⇧⌘W'])
      ]
    },
    {
      // The canvas's zoom and mode (#4198) and its column grid (#4514), from anywhere in the editor but text being typed.
      title: 'Canvas',
      rows: [
        each('Zoom in or out', [canvas('zoom-in'), canvas('zoom-out')], ['zoomIn', 'zoomOut']),
        named('zoomFit', 'Fit to window', [canvas('zoom-fit')]),
        named('zoom100', 'Zoom to 100%', [canvas('zoom-100')]),
        named('switchMode', 'Switch between Edit and Preview', [canvas('switch-mode')]),
        named('columnGrid', 'Show or hide the column grid', [canvas('column-grid')])
      ]
    },
    {
      title: 'Selected sections and elements',
      rows: [
        named('cut', 'Cut', ['⌘X']),
        named('copy', 'Copy', ['⌘C']),
        named('paste', 'Paste', ['⌘V']),
        named('duplicate', 'Duplicate', ['⌘D']),
        named('wrap', 'Wrap in a Stack', ['⌘G']),
        named('ungroup', 'Ungroup', ['⇧⌘G']),
        each('Move up or down', ['⇧⌘↑', '⇧⌘↓'], ['moveUp', 'moveDown']),
        named('delete', 'Delete', ['⌫']),
        named('stepOut', 'Step out of the selection', ['Esc'])
      ]
    },
    {
      // Pressed with focus on the canvas itself, where F6 takes it, while editing (#4151).
      title: 'The canvas, while editing',
      rows: [
        row('Go to the selection’s toolbar', ['Tab']),
        row('Select the next or previous section or element', ['↓', '↑']),
        row('Select the first thing inside the selection', ['→']),
        row('Select what holds the selection', ['←']),
        // Cursor chat (#4646), with the pointer on the page.
        row('Say something beside your pointer in a live session', ['/'])
      ]
    },
    {
      title: 'Pages and Layers',
      rows: [
        row('Rename', ['F2']),
        named('rowOptions', 'Row options', ['⇧F10']),
        row('Move a page up or down', ['⇧⌘↑', '⇧⌘↓']),
        each('Collapse or expand subpages', ['←', '→'], ['collapseRow', 'expandRow']),
        named('clearSearch', 'Clear a find or search', ['Esc'])
      ]
    },
    {
      title: 'AI conversation',
      rows: [
        { ...named('findInChat', 'Find in the conversation', ['⌘F']), ai: true },
        { ...named('findNext', 'Next match', ['↵']), ai: true },
        { ...named('findPrevious', 'Previous match', ['⇧↵']), ai: true },
        { ...row('Close find', ['Esc']), ai: true },
        // The chat column and the conversation manager (#4546).
        { ...row('Open the next or previous conversation', ['⌃⇥', '⌃⇧⇥']), ai: true },
        { ...row('Move a conversation or section in the manager', ['⌥↑', '⌥↓']), ai: true }
      ]
    },
    {
      title: 'Preview',
      rows: [named('back', 'Back', [mac ? '⌘[' : '⌥←']), named('forward', 'Forward', [mac ? '⌘]' : '⌥→'])]
    },
    {
      title: 'Code editor',
      rows: [
        row('Leave the code editor', ['Esc', 'Tab'], 'then'),
        row('Comment or uncomment lines', ['⌘/']),
        row('Next or previous problem', ['F8', '⇧F8']),
        row('Find in the code', ['⌘F']),
        row('Find and replace in the code', ['⌘H']),
        row('Next or previous match', ['⌘G', '⇧⌘G'])
      ]
    },
    {
      title: 'Picked images',
      rows: [each('Move a picked image up or down', ['⌥↑', '⌥↓'], ['pickUp', 'pickDown'])]
    },
    {
      title: 'Image focus point',
      rows: [row('Step Across or Down by 1%', ['↑', '↓']), row('Step by 10%', ['⇧↑', '⇧↓'])]
    }
  ];
}

/** A control's shortcut, from the same row Settings lists: the keys as the platform writes them, and for
 *  `aria-keyshortcuts` the same keys in its terms (none for keys pressed one after the other). */
export interface ControlShortcut {
  keys: string[];
  join: 'or' | 'then';
  aria?: string;
}

export function controlShortcut(id: ShortcutId, platform: string, askAi: string): ControlShortcut | undefined {
  const rows = referenceSource(platform, askAi).flatMap((g) => g.rows);
  const whole = rows.find((row) => row.id === id);
  const part = whole ? undefined : rows.find((row) => row.each?.includes(id));
  const r = whole ?? part;
  if (!r) return undefined;
  const hints = part ? [r.hints[r.each!.indexOf(id)]] : r.hints;
  const keys = hints.map((k) => shortcutLabel(k, platform));
  return r.join === 'then'
    ? { keys, join: r.join }
    : { keys, join: r.join, aria: hints.map((k) => ariaKeys(k, platform === 'darwin')).join(' ') };
}

/** The Mac's glyphs as `aria-keyshortcuts` names them (UI Events key values): ⌘ is Meta on a Mac, Control elsewhere. */
const ARIA_MODIFIERS: ReadonlyArray<[glyph: string, mac: string, other: string]> = [
  ['⌘', 'Meta', 'Control'],
  ['⌃', 'Control', 'Control'],
  ['⌥', 'Alt', 'Alt'],
  ['⇧', 'Shift', 'Shift']
];
const ARIA_KEYS: Record<string, string> = {
  '⌫': 'Backspace',
  '⌦': 'Delete',
  '↩': 'Enter',
  '↵': 'Enter',
  '⎋': 'Escape',
  Esc: 'Escape',
  '⇥': 'Tab',
  '↑': 'ArrowUp',
  '↓': 'ArrowDown',
  '←': 'ArrowLeft',
  '→': 'ArrowRight',
  '+': 'Plus',
  ' ': 'Space'
};
const ARIA_ORDER = ['Meta', 'Control', 'Alt', 'Shift'];

/** One Mac-written hint (`⇧⌘J`) for `aria-keyshortcuts` (`Meta+Shift+J` on a Mac, `Control+Shift+J` elsewhere). */
export function ariaKeys(hint: string, mac: boolean): string {
  const held = new Set<string>();
  let i = 0;
  for (let mod = ARIA_MODIFIERS.find(([g]) => hint.startsWith(g, i)); mod; mod = ARIA_MODIFIERS.find(([g]) => hint.startsWith(g, i))) {
    held.add(mac ? mod[1] : mod[2]);
    i += mod[0].length;
  }
  const rest = hint.slice(i);
  return [...ARIA_ORDER.filter((m) => held.has(m)), ARIA_KEYS[rest] ?? rest].join('+');
}
