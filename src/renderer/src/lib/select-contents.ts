// Selecting what a text control holds, so that typing replaces it rather than landing at its start.

/**
 * Select an input's or a textarea's whole text. An editable rich-text element is left as it is: a caret or selection
 * inside it can already be where a link or format command applies.
 */
export function selectContents(el: object | null | undefined): void {
  // Free of the DOM's types: an input or a textarea has `select`.
  const select = (el as { select?: unknown } | null | undefined)?.select;
  if (typeof select !== 'function') return;
  try {
    select.call(el);
  } catch {
    // An input type with no text to select.
  }
}
