/**
 * Shared types and helpers for syncing the mounted editor's panel and mode state to the native View menu
 * (issue #2889). Pure data only, so main, preload, renderer and unit tests share one contract.
 */

export type ViewMenuAction =
  // The Command menu (#4195), opened and closed as Cmd/Ctrl+K does.
  | 'command-menu'
  | 'sidebar'
  | 'right-panel'
  | 'ai'
  | 'edit'
  | 'preview'
  | 'open-in-browser'
  // The canvas's zoom (#4198), as the toolbar's Zoom menu sets it.
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-fit'
  | 'zoom-100'
  // The next preview size down or up (#6985).
  | 'size-narrower'
  | 'size-wider'
  // Edit → Find and Replace… (#4141): the editor's too, so it takes the same road.
  | 'find-replace';

/** The View menu's canvas zoom (#4198) and preview size (#6985) actions. */
export const CANVAS_VIEW_ACTIONS = [
  'zoom-in',
  'zoom-out',
  'zoom-fit',
  'zoom-100',
  'size-narrower',
  'size-wider'
] as const satisfies readonly ViewMenuAction[];

/**
 * What the editor's page says is open over its screen, for the menu (#4119): no dialog, the Command menu alone (#4195),
 * which View > Command Menu still closes, or another dialog, which keeps every menu command until it closes.
 */
export type MenuDialogState = 'none' | 'command-menu' | 'other';

export function isMenuDialogState(value: unknown): value is MenuDialogState {
  return value === 'none' || value === 'command-menu' || value === 'other';
}

export interface EditorViewMenuState {
  /** Whether the left sidebar is open. */
  sidebar: boolean;
  /** Whether the right panel is open. */
  rightPanel: boolean;
  /** Whether the AI assistant's column is visible (`aiOpen`, #2895). */
  ai: boolean;
  /** Active editor mode: `'other'` while another centre workspace such as SEO is open, so neither Edit nor Preview is checked. */
  mode: 'edit' | 'preview' | 'other';
  /** Cmd/Ctrl+Shift+F would not open Find and replace now, so Edit → Find and Replace… is unavailable too (#4141): a
   *  menu or the screenshot selector holds the keyboard, or text is being typed on the page. Dialogs are told apart. */
  findBlocked?: boolean;
  /** Cmd/Ctrl+K would not open the Command menu now, so View → Command Menu is unavailable too (#4195): a menu or the
   *  screenshot selector holds the keyboard, or the project is being left. Dialogs are told apart. */
  commandMenuBlocked?: boolean;
}

export interface EditorViewMenuSnapshot extends EditorViewMenuState {
  /** The project opening (`workspaceKey`, or `remote:<joinId>` for a live-session guest) this state belongs to. */
  target: string;
}

export function isEditorViewMenuSnapshot(value: unknown): value is EditorViewMenuSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    Object.hasOwn(v, 'target') &&
    typeof v.target === 'string' &&
    v.target.length > 0 &&
    Object.hasOwn(v, 'sidebar') &&
    typeof v.sidebar === 'boolean' &&
    Object.hasOwn(v, 'rightPanel') &&
    typeof v.rightPanel === 'boolean' &&
    Object.hasOwn(v, 'ai') &&
    typeof v.ai === 'boolean' &&
    Object.hasOwn(v, 'mode') &&
    (v.mode === 'edit' || v.mode === 'preview' || v.mode === 'other') &&
    (v.findBlocked === undefined || typeof v.findBlocked === 'boolean') &&
    (v.commandMenuBlocked === undefined || typeof v.commandMenuBlocked === 'boolean')
  );
}

export function sameEditorViewMenuSnapshot(a: EditorViewMenuSnapshot | null, b: EditorViewMenuSnapshot | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.target === b.target &&
    a.sidebar === b.sidebar &&
    a.rightPanel === b.rightPanel &&
    a.ai === b.ai &&
    a.mode === b.mode &&
    !a.findBlocked === !b.findBlocked &&
    !a.commandMenuBlocked === !b.commandMenuBlocked
  );
}
