// Selecting what a text control holds, so that typing replaces it rather than landing at its start.

/** What selecting needs of a control, so this stays free of the DOM's types: an input or a textarea, or an editable element. */
export interface SelectableControl {
  select?: () => void;
  isContentEditable?: boolean;
  ownerDocument: {
    createRange(): { selectNodeContents(node: never): void };
    defaultView: { getSelection(): { removeAllRanges(): void; addRange(range: never): void } | null } | null;
  };
}

/** Select everything in `el`: an input's or a textarea's text, or an editable element's contents. Nothing else changes. */
export function selectContents(el: SelectableControl | null | undefined): void {
  if (!el) return;
  if (typeof el.select === 'function') {
    try {
      el.select();
    } catch {
      // An input type with no text to select.
    }
  } else if (el.isContentEditable) {
    const sel = el.ownerDocument.defaultView?.getSelection();
    if (!sel) return;
    const range = el.ownerDocument.createRange();
    range.selectNodeContents(el as never);
    sel.removeAllRanges();
    sel.addRange(range as never);
  }
}
