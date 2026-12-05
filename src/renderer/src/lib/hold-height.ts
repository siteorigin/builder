const STARTS = ['pointerdown', 'click', 'keydown'] as const;
/** Keys that only move the focus or wait for another: pressed while what loads as it opens settles, they hold nothing. */
const FOCUS_KEYS = new Set(['Tab', 'Shift', 'Control', 'Alt', 'Meta']);

/**
 * Keeps a dialog that fits its content from shrinking once the person has started using it (#3430): the tallest height
 * it has reached since they first pressed, clicked or keyed something in it (a key that only moves the focus, Tab or a
 * modifier, doesn't count; an assistive technology's click does), as `--dialog-held` on it, which its stylesheet reads
 * as a least height no taller than the window allows (Publish's, in panels/ExportModal.css). Going back to a shorter tab
 * or state leaves it where it was, so a dialog that hangs from its top edge moves its footer only down, and only when
 * something taller than anything shown since appears. Until then it fits what it shows, so what loads as it opens (a
 * host's connection being checked) settles without leaving its height behind. A window made shorter, or a notice's
 * band, still shortens it (the stylesheet caps the least height); it comes back to the height it held once there is
 * room again. Heights are layout sizes, which the dialog's entrance (a scale) doesn't change. Returns the cleanup,
 * which lets it fit its content again.
 */
export function holdHeight(el: HTMLElement): () => void {
  // Not held until the person acts in the dialog.
  let held: number | null = null;
  // The border box's layout height, to the fraction (offsetHeight rounds, and would grow the dialog by the remainder).
  const size = () => parseFloat(getComputedStyle(el).height);
  const hold = (height: number) => {
    if (held !== null && height <= held) return;
    held = height;
    el.style.setProperty('--dialog-held', `${height}px`);
  };
  // In the capture phase, before the press, click or key changes what the dialog shows: the height it is acted on at.
  const start = (e: Event) => {
    if (held !== null || (e instanceof KeyboardEvent && FOCUS_KEYS.has(e.key))) return;
    hold(size());
  };
  const watch = new ResizeObserver(([entry]) => held !== null && hold(entry?.borderBoxSize?.[0]?.blockSize ?? size()));
  watch.observe(el, { box: 'border-box' });
  for (const type of STARTS) el.addEventListener(type, start, true);
  return () => {
    watch.disconnect();
    for (const type of STARTS) el.removeEventListener(type, start, true);
    el.style.removeProperty('--dialog-held');
  };
}
