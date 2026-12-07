// Finding a content field the Inspector shows, and bringing it to the author's attention ("Open in inspector").
import { fieldControl } from './inspector-focus';

/**
 * What names a content field: the component's property, and for a list item or a table cell, the item (row) and field
 * (column); and which of its controls to land on, when not its first (`alt`: an image's description, not its picker).
 */
export type FieldRequest = { prop: string; itemId?: string; field?: string; control?: 'alt' | 'text' };

/** The controls a request can name within a field. */
const CONTROLS: Record<NonNullable<FieldRequest['control']>, string> = {
  alt: 'textarea.insp-alt',
  text: 'textarea, [contenteditable="true"]'
};

/** Select what a text control holds, so typing replaces it rather than landing at its start. */
function selectContents(el: HTMLElement | null | undefined) {
  if (!el) return;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    try {
      el.select();
    } catch {
      // An input type with no text to select.
    }
  } else if (el.isContentEditable) {
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
  }
}

/** Bring a content field into view, put focus on its control and ring it briefly. Nothing is clicked or changed. */
export function revealField(slot: HTMLElement, control?: FieldRequest['control']) {
  // A `display: contents` wrapper has no box of its own: ring the field inside it. A field that is its own slot rings itself.
  const box = getComputedStyle(slot).display === 'contents' ? ((slot.firstElementChild as HTMLElement | null) ?? slot) : slot;
  const named = control ? slot.querySelector<HTMLElement>(CONTROLS[control]) : null;
  const target = named ?? fieldControl(slot);
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  box.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
  target?.focus({ preventScroll: true });
  selectContents(target);
  box.classList.remove('field-located');
  // Restarts the ring when the same field is opened again.
  void box.offsetWidth;
  box.classList.add('field-located');
  setTimeout(() => box.classList.remove('field-located'), 2600);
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
