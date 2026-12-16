// Finding a content field the Inspector shows, and bringing it to the author's attention ("Open in inspector").
import { fieldControl } from './inspector-focus';
import { selectContents } from './select-contents';

/**
 * What names a content field: the component's property, and for a list item or a table cell, the item (row) and field
 * (column); and which of its controls to land on, when not its first (`alt`: an image's description, not its picker; `replace`: the text control, selected so typing replaces it; `open`: the
 * first control, opened as a press would open it: a choice's list shown, a picker's button pressed).
 */
export type FieldRequest = { prop: string; itemId?: string; field?: string; control?: 'alt' | 'text' | 'replace' | 'open' };

/** The controls a request can name within a field. */
const CONTROLS: Record<Exclude<NonNullable<FieldRequest['control']>, 'open'>, string> = {
  alt: 'textarea.insp-alt',
  text: 'textarea, [contenteditable="true"]',
  replace: 'textarea, [contenteditable="true"], input:not([type="hidden"])'
};

/**
 * The element that draws a field: the slot itself, or, where the slot (and any wrapper inside it) is `display: contents`
 * and so has no box to scroll to or ring, the first one under it that has, on the way to `target`.
 */
function drawnBox(slot: HTMLElement, target: HTMLElement | null): HTMLElement {
  let box = slot;
  while (getComputedStyle(box).display === 'contents') {
    const inner = [...box.children].filter((el) => el instanceof HTMLElement);
    const next = inner.find((el) => el.contains(target)) ?? inner[0];
    if (!next) return slot;
    box = next;
  }
  return box;
}

/** The controls the Inspector's styles give a scroll margin that clears what is stuck to its top. */
const CLEARED = 'input, select, textarea, button';

/**
 * Scroll a field to the middle of the Inspector, clear of what is stuck to its top (the selection's header, an open
 * list row's head); one too tall for the room left, from its label down, or as far down as its control. At once: the
 * field takes typing from the moment it has focus, and a key pressed during a smooth scroll stops it short.
 */
function scrollToField(box: HTMLElement, target: HTMLElement | null) {
  const panel = box.closest<HTMLElement>('.panel-body');
  // The Inspector's controls already carry the clearance as their scroll margin (Inspector.css, PropEditors.css).
  const control = box.matches(CLEARED) ? box : box.querySelector<HTMLElement>(CLEARED);
  const clear = control ? parseFloat(getComputedStyle(control).scrollMarginTop) || 0 : 0;
  const fits = !panel || box.offsetHeight <= panel.clientHeight - clear;
  // Read as the scroll is asked for, so it is needed no longer than that.
  const was = box.style.scrollMarginTop;
  box.style.scrollMarginTop = `${clear}px`;
  box.scrollIntoView({ block: fits ? 'center' : 'start', behavior: 'instant' });
  box.style.scrollMarginTop = was;
  if (!fits) target?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
}

/** Bring a content field into view, put focus on its control and ring it briefly. Nothing is clicked or changed, unless `open` asks. */
export function revealField(slot: HTMLElement, control?: FieldRequest['control']) {
  const named = control && control !== 'open' ? slot.querySelector<HTMLElement>(CONTROLS[control]) : null;
  // A field that is only a note (a property each entry gives) takes focus itself.
  const target = named ?? fieldControl(slot) ?? slot.querySelector<HTMLElement>('[tabindex="-1"]');
  const box = drawnBox(slot, target);
  scrollToField(box, target);
  target?.focus({ preventScroll: true });
  // Only when the author is to write over what is there (Get started's heading): a rich-text field keeps its caret for link commands.
  if (control === 'replace') selectContents(target);
  markLocated(box);
  // Asked for by a press that promised the choice itself (an empty media section's button on the canvas, #6771): a
  // choice's list opens, and a button that opens a picker is pressed. A list the browser won't open leaves the focus.
  if (control === 'open') {
    if (target instanceof HTMLSelectElement) {
      try {
        target.showPicker();
      } catch {
        // Focus is enough.
      }
    } else if (target instanceof HTMLButtonElement && !target.disabled) target.click();
  }
}

/** The ring each marked box is waiting to lose, so a box marked again keeps it for the whole of its new turn. */
const located = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

/**
 * Ring a control the author was just sent to from somewhere else (`.field-located`, primitives.css): brief, then gone,
 * and a static ring under reduced motion until it goes. It marks where the author landed whether or not anything had to
 * scroll to show it. Used for a field opened from chat and for a style Site styles is asked to show (Get started,
 * Review, Project health).
 */
export function markLocated(box: HTMLElement) {
  clearTimeout(located.get(box));
  box.classList.remove('field-located');
  // Restarts the ring when the same place is opened again.
  void box.offsetWidth;
  box.classList.add('field-located');
  located.set(
    box,
    setTimeout(() => {
      box.classList.remove('field-located');
      located.delete(box);
    }, 2600)
  );
}

/**
 * The field a request names in the Inspector's panel: one of the component's own, one field of an object, one of a
 * list item's (once open), or a table's cell (once its row is open), a whole row (at its first cell), or a column's name.
 */
export function findField(panel: HTMLElement | null, req: FieldRequest): HTMLElement | null {
  const own = [...(panel?.querySelectorAll<HTMLElement>(`[data-field="${CSS.escape(req.prop)}"]`) ?? [])].find(
    (el) => !el.parentElement?.closest('.list-editor-body')
  );
  const table = own?.matches('[data-table]') ? own : own?.querySelector<HTMLElement>('[data-table]');
  if (table && (req.itemId || req.field !== undefined)) {
    // A column alone is its name, in the Columns list.
    if (!req.itemId) return table.querySelector<HTMLElement>(`[data-column="${CSS.escape(req.field ?? '')}"]`);
    // A row opens through `openRow`; until it has, its cells are not there to find.
    const row = table.querySelector<HTMLElement>(`[data-row="${CSS.escape(req.itemId)}"]`);
    if (!row || row.hidden) return null;
    // A whole row is revealed at its first cell, which is in view however tall the open row is.
    return req.field === undefined
      ? (row.querySelector<HTMLElement>('[data-cell-field]') ?? row)
      : row.querySelector<HTMLElement>(`[data-cell-field="${CSS.escape(req.field)}"]`);
  }
  // One field of an object, inside the object's own fields.
  if (own && !req.itemId && req.field !== undefined)
    return own.querySelector<HTMLElement>(`[data-object-field="${CSS.escape(req.field)}"]`) ?? own;
  if (!own || !req.itemId) return own ?? null;
  const body = own.querySelector<HTMLElement>(`#list-item-${CSS.escape(req.itemId)}`);
  if (!body || body.hidden) return null;
  return body.querySelector<HTMLElement>(`[data-field="${CSS.escape(req.field ?? '')}"]`);
}
