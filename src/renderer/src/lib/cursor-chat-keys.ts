export { isCursorChatKey } from '@shared/shortcuts';

/** What keeps a `/` its own: a menu, a dialog or a list the keyboard moves through, and anything that takes typing. */
const KEEPS_SLASH =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), dialog, [role="dialog"], [role="alertdialog"], [role="menu"], [role="menubar"], [role="listbox"], [role="combobox"]';

/**
 * Whether a `/` pressed in the editor's own document is free to open cursor chat (#4646): never in a field or any
 * editable region, a menu, a dialog or a list of the editor's (whatever kind of input: a checkbox's `/` is no command
 * either), mid-composition, or a key a control already used.
 */
export function cursorChatKeyFree(e: { target: unknown; defaultPrevented: boolean; isComposing: boolean }): boolean {
  if (e.defaultPrevented || e.isComposing) return false;
  // The window or the document itself (no `closest`) is in nothing that keeps a slash.
  const t = e.target as { closest?: (selector: string) => unknown; isContentEditable?: boolean } | null;
  if (!t || typeof t.closest !== 'function') return true;
  return !t.isContentEditable && !t.closest(KEEPS_SLASH);
}
