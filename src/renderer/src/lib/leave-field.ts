/** Leaves the text field with focus inside `root`, if there is one (of those `fields` names): its control saves or keeps
 *  what it holds. */
export function leaveField(root: HTMLElement | null, fields = 'input, textarea') {
  if (typeof document === 'undefined') return;
  const el = document.activeElement;
  if (root && el instanceof HTMLElement && root.contains(el) && el.matches(fields)) el.blur();
}

/** Leaves the field being typed in (a text input, a text area or editable text), unless it is inside `keep` (a selector):
 *  its control saves or keeps what it holds, as leaving it does. */
export function leaveTypingField(keep?: string) {
  if (typeof document === 'undefined' || typeof HTMLElement === 'undefined') return;
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || !(el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
  if (!keep || !el.closest(keep)) el.blur();
}
