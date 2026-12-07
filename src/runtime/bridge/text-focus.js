// ---------------------------------------------------------------------------
// Text focus
// ---------------------------------------------------------------------------

import { send } from './dom.js';

// Whether something on the page that takes typing has focus: a visitor's form field in Preview, or a field or
// editable region reached with Tab while editing. The editor uses this only to leave Undo, Delete and paste to
// it; it never runs a command because of it. Sent once the bridge is ready (a field can have focus already),
// then on every change.
const TEXT_INPUT_TYPES = new Set([
  'text',
  'search',
  'email',
  'url',
  'tel',
  'password',
  'number',
  'date',
  'datetime-local',
  'month',
  'time',
  'week'
]);
const takesTyping = (el) =>
  el instanceof HTMLTextAreaElement ||
  (el instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(el.type)) ||
  (el instanceof HTMLElement && el.isContentEditable);
let textFocused = null;
export function reportTextFocus() {
  const on = takesTyping(document.activeElement);
  if (on === textFocused) return;
  textFocused = on;
  send('textFocus', { on });
}
/** Adds this module's listeners, observers and patches. Run once, at startup (bridge.client.js). */
export function installTextFocus() {
  document.addEventListener('focusin', reportTextFocus, true);
  // Focus has not moved on yet while focusout runs. A field removed while focused may not report leaving, so a
  // press anywhere checks again.
  for (const t of ['focusout', 'pointerdown']) document.addEventListener(t, () => setTimeout(reportTextFocus), true);
}
