// Selecting what a text control holds, so that typing replaces it rather than landing at its start.

/** What selecting needs of a control, so this stays free of the DOM's types: an input or a textarea has `select`. */
export interface SelectableControl {
  select?: () => void;
}

/**
 * Select an input's or a textarea's whole text. An editable rich-text element is left as it is: a caret or selection
 * inside it can already be where a link or format command applies.
 */
export function selectContents(el: SelectableControl | null | undefined): void {
  if (typeof el?.select !== 'function') return;
  try {
    el.select();
  } catch {
    // An input type with no text to select.
  }
}
