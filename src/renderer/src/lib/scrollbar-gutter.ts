/**
 * The width a scroller's scrollbar gutter takes beside its content (#6827): none where scrollbars overlay the content
 * (macOS), several pixels where they take room of their own (Linux, Windows). Panels keep a stable gutter, so content
 * that ends 14px from the panel's edge gives the gutter that much of its inset. Its borders aside (clientLeft would
 * count a right-to-left scroller's gutter too: it is on the left there).
 */
export function scrollbarGutter(scroller: HTMLElement): number {
  const edge = getComputedStyle(scroller);
  return Math.max(0, scroller.offsetWidth - scroller.clientWidth - parseFloat(edge.borderLeftWidth) - parseFloat(edge.borderRightWidth));
}
