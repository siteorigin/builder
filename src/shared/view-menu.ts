/**
 * Shared types and helpers for syncing the mounted editor's panel and mode state to the native View menu
 * (issue #2889). Pure data only, so main, preload, renderer and unit tests share one contract.
 */

export type ViewMenuAction =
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
  // Edit → Find and Replace… (#4141): the editor's too, so it takes the same road.
  | 'find-replace';

/** The View menu's canvas zoom actions (#4198). */
export const CANVAS_ZOOM_ACTIONS = ['zoom-in', 'zoom-out', 'zoom-fit', 'zoom-100'] as const satisfies readonly ViewMenuAction[];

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
    (v.findBlocked === undefined || typeof v.findBlocked === 'boolean')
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
    !a.findBlocked === !b.findBlocked
  );
}
