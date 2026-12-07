import { canvasCommandKey, matchesShortcut, type ShortcutChord } from '@shared/shortcuts';
import { visitorStepKey } from '@shared/preview-keys';
import type { HistoryExpectation } from '@shared/api';

/**
 * What History showed for an Undo or Redo pressed while another was on its way (#4058), as the editor sent it: none
 * (undefined) when it sent none, or null when it cannot be read, which the step is refused for rather than taken
 * unguarded, since what it would take was never checked against the project.
 */
export function historyExpectation(v: unknown): HistoryExpectation | null | undefined {
  if (v === undefined || v === null) return undefined;
  const o = v as Record<string, unknown>;
  return typeof o === 'object' && typeof o.workspaceKey === 'string' && typeof o.entryId === 'string' && Number.isInteger(o.revision)
    ? { workspaceKey: o.workspaceKey, entryId: o.entryId, revision: o.revision as number }
    : null;
}

/**
 * Whether an Edit → Undo or Redo activation came from its key (Cmd/Ctrl+Z and so on) rather than from choosing
 * the item. Electron reports any activation without a mouse button as `triggeredByAccelerator`, including Return
 * in a menu worked with the keyboard; only a key press holds the accelerator's Command (macOS) or Ctrl key.
 */
export function menuKeyCopy(
  event: { triggeredByAccelerator?: boolean; metaKey?: boolean; ctrlKey?: boolean } | undefined,
  mac: boolean
): boolean {
  return !!event?.triggeredByAccelerator && !!(mac ? event.metaKey : event.ctrlKey);
}

/**
 * Whether the main process hands a real key press to the editor as a shortcut (it may have been pressed with the
 * preview frame focused, where the editor cannot see it). `askAi` is the Edit with AI binding in use (#750), so a moved
 * shortcut works from the preview too and the old one is no longer passed on for it.
 */
export function forwardsKey(k: ShortcutChord, askAi: string, mac: boolean): boolean {
  const mod = k.meta || k.ctrl;
  const key = k.key.toLowerCase();
  return (
    // With Shift held, macOS reports the backslash key as "|".
    (mod && ['z', 'y', 'k', 'd', 'c', 'v', 's', 'e', 'f', '\\', '|', 'arrowup', 'arrowdown'].includes(key)) ||
    matchesShortcut(k, askAi, mac) ||
    // Wrap in Stack and Ungroup; with Alt it is another key (AltGr on some layouts).
    (mod && !k.alt && key === 'g') ||
    // Settings (the menu's accelerator): the page swallows it while the preview frame has focus (#2240).
    (mod && !k.alt && !k.shift && key === ',') ||
    // The keyboard shortcuts reference (#2267), which the page would otherwise keep.
    (mod && !k.alt && key === '/') ||
    // Add a project task (#2890), from anywhere in the editor (#4154). Cmd/Ctrl+T alone stays the page's.
    (mod && k.shift && !k.alt && key === 't') ||
    (!mod && ['delete', 'backspace', 'escape'].includes(key)) ||
    // F6 and Shift+F6 move between the editor's panes, out of the page too (#2267).
    (!mod && !k.alt && key === 'f6') ||
    // Back and Forward through a visitor's journey in Preview.
    !!visitorStepKey(k, mac) ||
    // The canvas's zoom and the switch between Edit and Preview (#4198), which the page would otherwise keep.
    canvasCommandKey(k, mac) !== null
  );
}
