import { recordShortcut, shortcutConflict, shortcutHint, type ShortcutChord } from '@shared/shortcuts';

/** The Mac's modifier glyphs, in the order Windows and Linux write their names. */
const MODIFIERS: ReadonlyArray<[glyph: string, name: string]> = [
  ['⌘', 'Ctrl'],
  ['⌃', 'Ctrl'],
  ['⌥', 'Alt'],
  ['⇧', 'Shift']
];

/** Keys the Mac writes as a glyph and other platforms by name. Arrows read the same everywhere. */
const KEYS: Record<string, string> = { '⌫': 'Del', '⌦': 'Del', '↩': 'Enter', '↵': 'Enter', '⎋': 'Esc', '⇥': 'Tab' };

/**
 * A shortcut hint as a platform writes it (`platform` as Node names it: darwin, win32, linux). Hints are written once,
 * the Mac way (⌘J, ⇧⌘↑, ⌫), and read on Windows and Linux as Ctrl+J, Ctrl+Shift+↑ and Del. A hint already in another
 * platform's words ("Ctrl+C", "F2", "Shift+F10") comes back as it is, so formatting a hint twice changes nothing.
 */
export function shortcutLabel(keys: string, platform: string): string {
  if (platform === 'darwin') return keys;
  let i = 0;
  const held = new Set<string>();
  while (i < keys.length) {
    const mod = MODIFIERS.find(([glyph]) => keys.startsWith(glyph, i));
    if (!mod) break;
    held.add(mod[1]);
    i += mod[0].length;
  }
  const rest = keys.slice(i);
  const key = KEYS[rest] ?? rest;
  if (!held.size) return key;
  const names = ['Ctrl', 'Alt', 'Shift'].filter((n) => held.has(n));
  return `${names.join('+')}+${key}`;
}

/** Under "Start a new line" (Settings → General → Keyboard shortcuts): the key that sends instead. */
export const sendKeyDetail = (platform: string) => `${shortcutLabel('⌘↩', platform)} sends`;

/**
 * The faint line by the chat's send button: the key the "press Enter to" choice leaves to be learned. With Enter
 * sending, how to start a new line; otherwise what the other key does now: send, queue behind the request running
 * here, or nothing to say while the message can only be kept.
 */
export function composerKeyHint(platform: string, sendOnEnter: boolean, submits: 'send' | 'queue' | 'steer' | null): string {
  // While a request runs in this conversation (#4540), Enter sends into it, when Enter sends, and ⌘↩ queues.
  if (submits === 'steer')
    return sendOnEnter
      ? `${shortcutLabel('↩', platform)} to steer, ${shortcutLabel('⌘↩', platform)} to queue`
      : `${shortcutLabel('⌘↩', platform)} to queue`;
  // A message the running request can't take: Enter queues it as well, which is said where it would otherwise steer.
  if (submits === 'queue' && sendOnEnter) return `${shortcutLabel('↩', platform)} to queue`;
  if (sendOnEnter) return `${shortcutLabel('⇧↩', platform)} for a new line`;
  return submits ? `${shortcutLabel('⌘↩', platform)} to ${submits}` : '';
}

/**
 * The key that queues a message behind the request running in its conversation, as the "press Enter to" choice sets
 * it: Enter itself when Enter sends, otherwise the send chord with ⌘ or Ctrl.
 */
export const queueKeyLabel = (platform: string, sendOnEnter: boolean): string => shortcutLabel(sendOnEnter ? '↩' : '⌘↩', platform);

/**
 * What a key press while recording does: nothing yet (a modifier on its own), cancel (Escape, or Tab, which moves
 * on), refuse with the reason, or the binding to save.
 */
export function recordedPress(
  k: ShortcutChord,
  platform: string
): { kind: 'wait' } | { kind: 'cancel' } | { kind: 'refuse'; problem: string } | { kind: 'record'; binding: string } {
  const plain = !k.meta && !k.ctrl && !k.alt;
  if (plain && (k.key === 'Escape' || k.key === 'Tab')) return { kind: 'cancel' };
  const r = recordShortcut(k, platform === 'darwin');
  if (!r) return { kind: 'wait' };
  if ('problem' in r) return { kind: 'refuse', problem: r.problem };
  const taken = shortcutConflict(r.binding, platform);
  if (taken) return { kind: 'refuse', problem: `${shortcutLabel(shortcutHint(r.binding), platform)} can’t be used. ${taken}` };
  return { kind: 'record', binding: r.binding };
}
