import { canvasCommandKey, hasCommandModifier, isCursorChatKey, matchesShortcut, type ShortcutChord } from '@shared/shortcuts';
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
  // Presses sent together (#5305): one or more. A count that can't be read refuses the step, as the rest does.
  const count = o.count === undefined || (Number.isSafeInteger(o.count) && (o.count as number) >= 1);
  return typeof o === 'object' &&
    typeof o.workspaceKey === 'string' &&
    typeof o.entryId === 'string' &&
    Number.isInteger(o.revision) &&
    count
    ? {
        workspaceKey: o.workspaceKey,
        entryId: o.entryId,
        revision: o.revision as number,
        ...(o.count !== undefined ? { count: o.count as number } : {})
      }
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

/** How long after a Cmd+K press a keyboard activation of View > Command Menu is still taken for that press (#4195). */
export const COMMAND_MENU_ECHO_MS = 1000;

/**
 * Whether an activation of View > Command Menu is Cmd/Ctrl+K itself rather than a choice of the item (#4195), pressed
 * `sinceKey` milliseconds ago (Infinity: never). The editor hears the key itself, so the press must not toggle the
 * Command menu a second time. On macOS a slow page (the preview frame) can hand the key to the menu after Command is let
 * go, when it no longer looks like the key (menuKeyCopy): an activation without a mouse button that soon after the
 * press is taken for it too. Return in a menu worked with the keyboard comes long after.
 */
export function commandMenuKeyCopy(
  event: { triggeredByAccelerator?: boolean; metaKey?: boolean; ctrlKey?: boolean } | undefined,
  mac: boolean,
  sinceKey: number
): boolean {
  return menuKeyCopy(event, mac) || (mac && !!event?.triggeredByAccelerator && sinceKey >= 0 && sinceKey < COMMAND_MENU_ECHO_MS);
}

/** Whether a key press is Cmd/Ctrl+K, the Command menu's key (#4195): Command on macOS, Ctrl elsewhere, without Alt. */
export function isCommandMenuKey(k: { key: string; meta: boolean; ctrl: boolean; alt?: boolean }, mac: boolean): boolean {
  return k.key.toLowerCase() === 'k' && (mac ? k.meta : k.ctrl) && !k.alt;
}

/**
 * Whether the main process hands a real key press to the editor as a shortcut (it may have been pressed with the
 * preview frame focused, where the editor cannot see it). `askAi` is the Edit with AI binding in use (#750), so a moved
 * shortcut works from the preview too and the old one is no longer passed on for it.
 */
export function forwardsKey(k: ShortcutChord, askAi: string, mac: boolean): boolean {
  const mod = hasCommandModifier(k, mac);
  const bare = !k.meta && !k.ctrl;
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
    // Back to Author view from a View as preview (#5206), from the page too. Cmd/Ctrl+B alone stays the page's.
    (mod && k.shift && !k.alt && key === 'b') ||
    (bare && ['delete', 'backspace', 'escape'].includes(key)) ||
    // F6 and Shift+F6 move between the editor's panes, out of the page too (#2267).
    (bare && !k.alt && key === 'f6') ||
    // Back and Forward through a visitor's journey in Preview.
    !!visitorStepKey(k, mac)
  );
}

/**
 * What the main process does with a key press that is a canvas command (#4198), or null for any other key. Pressed
 * with a frame on the page focused (`framed`: the preview, say), it is the editor's alone: the page never sees it, nor
 * does the menu when the page leaves it (on macOS a slow page can hand it on after Command is let go, when the menu
 * would take it for a choice and run it again), and the editor is sent it ('forward'). Pressed in the editor's own
 * document, its keydown handler has it ('editor'), and no copy is sent that focus moving into the page could run again.
 */
export function canvasKeyRoute(k: ShortcutChord, mac: boolean, framed: boolean): 'forward' | 'editor' | null {
  if (!canvasCommandKey(k, mac)) return null;
  return framed ? 'forward' : 'editor';
}

/**
 * Whether the main process passes a `/` on to the editor for cursor chat (#4646): pressed with a frame on the page
 * focused (`framed`), once (never a held key's repeats), and never while an input method composes. The page still has
 * the key: the editor opens a remark only when the page says too that it took the press away from its own fields
 * (lib/live-cursor.ts slashOnPage), so this alone opens nothing, and a field there keeps its slash.
 */
export function forwardsCursorChatKey(k: ShortcutChord, input: { isAutoRepeat: boolean; isComposing: boolean }, framed: boolean): boolean {
  return framed && !input.isAutoRepeat && !input.isComposing && isCursorChatKey(k);
}
