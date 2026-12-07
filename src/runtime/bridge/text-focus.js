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
/** The open shadow roots focus has gone into, each heard from once. */
const shadowsHeard = new WeakSet();
/**
 * What has focus, inside a web component's open shadow root too: the document names only the component, so a field
 * inside one would pass for something that takes no typing, and the editor's keys would act from it. Focus moving
 * within one component (to another of its controls, or back to the component itself) never reaches the document, so
 * each root focus goes into is listened to as well. A closed shadow root is the component's alone: nothing outside it
 * can see in.
 */
const focusedElement = () => {
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) {
    const root = el.shadowRoot;
    if (!shadowsHeard.has(root)) {
      shadowsHeard.add(root);
      root.addEventListener('focusin', reportTextFocus, true);
      root.addEventListener('focusout', checkSoon, true);
    }
    el = root.activeElement;
  }
  return el;
};
const checkSoon = () => setTimeout(reportTextFocus);
let textFocused = null;
export function reportTextFocus() {
  const on = takesTyping(focusedElement());
  if (on === textFocused) return;
  textFocused = on;
  send('textFocus', { on });
}
/** Adds this module's listeners, observers and patches. Run once, at startup (bridge.client.js). */
export function installTextFocus() {
  document.addEventListener('focusin', reportTextFocus, true);
  // Focus has not moved on yet while focusout runs. A field removed while focused may not report leaving, so a
  // press anywhere checks again.
  for (const t of ['focusout', 'pointerdown']) document.addEventListener(t, checkSoon, true);
}
