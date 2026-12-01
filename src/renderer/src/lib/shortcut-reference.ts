import { shortcutHint } from '@shared/shortcuts';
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

/**
 * Every editor shortcut, for Settings → General → Keyboard shortcuts (#2267), grouped by where it works. `platform` as
 * Node names it (darwin, win32, linux); `askAi` is Edit with AI's binding in use. Keys are written once the Mac way and
 * read on Windows and Linux in their words (see shortcutLabel), and the few that differ by platform are chosen here.
 */
export function shortcutReference(platform: string, askAi: string): ShortcutGroup[] {
  const mac = platform === 'darwin';
  const row = (action: string, keys: string[], join: 'or' | 'then' = 'or'): ShortcutRow => ({ action, keys: keys.map((k) => shortcutLabel(k, platform)), join });
  return [
    {
      title: 'Anywhere in the editor',
      rows: [
        row('Command menu', ['⌘K']),
        row('Keyboard shortcuts', ['⌘/']),
        row('App settings', ['⌘,']),
        row('Edit with AI', [shortcutHint(askAi)]),
        // The same key, pressed inside the AI column, hides it (#2895).
        row('Hide AI, from inside it', [shortcutHint(askAi)]),
        row('Find and replace', ['⇧⌘F']),
        row('Move to the next pane', ['F6']),
        row('Move to the previous pane', ['⇧F6']),
        row('Show or hide the sidebar', ['⌘\\']),
        row('Show or hide the right panel', ['⇧⌘\\']),
        // The menu button stands in for a menu bar off macOS.
        ...(windowChrome(platform).menuButton ? [row('Open the app menu', ['F10'])] : [])
      ]
    },
    {
      title: 'Project',
      rows: [
        row('Save', ['⌘S']),
        row('Undo', ['⌘Z']),
        // As the Edit menu names it on each platform.
        row('Redo', [platform === 'win32' ? '⌘Y' : '⇧⌘Z']),
        row('Publish', ['⌘E']),
        row('Publish changes', ['⇧⌘E']),
        row('New project', ['⇧⌘N']),
        row('Open project', ['⌘O']),
        row('Close project', ['⇧⌘W'])
      ]
    },
    {
      title: 'Selected sections and elements',
      rows: [
        row('Copy', ['⌘C']),
        row('Paste', ['⌘V']),
        row('Duplicate', ['⌘D']),
        row('Wrap in a Stack', ['⌘G']),
        row('Ungroup', ['⇧⌘G']),
        row('Move up or down', ['⇧⌘↑', '⇧⌘↓']),
        row('Delete', ['⌫']),
        row('Step out of the selection', ['Esc'])
      ]
    },
    {
      title: 'Pages and Layers',
      rows: [row('Rename', ['F2']), row('Row options', ['⇧F10']), row('Move a page up or down', ['⇧⌘↑', '⇧⌘↓']), row('Collapse or expand subpages', ['←', '→'])]
    },
    {
      title: 'Preview',
      rows: [row('Back', [mac ? '⌘[' : '⌥←']), row('Forward', [mac ? '⌘]' : '⌥→'])]
    },
    {
      title: 'Code editor',
      rows: [row('Leave the code editor', ['Esc', 'Tab'], 'then'), row('Comment or uncomment lines', ['⌘/']), row('Next or previous problem', ['F8', '⇧F8'])]
    },
    {
      title: 'Image focus point',
      rows: [row('Step Across or Down by 1%', ['↑', '↓']), row('Step by 10%', ['⇧↑', '⇧↓'])]
    }
  ];
}
