/**
 * The width a thin scrollbar's gutter takes beside a panel's content (#6827): none where scrollbars overlay the content
 * (macOS), several pixels where they take room of their own (Linux, Windows). Panels keep a stable gutter, so content
 * that ends 14px from the panel's edge gives the gutter that much of its inset. Measured once: it is the platform's.
 */
let measured: number | null = null;

export function thinScrollbarGutter(): number {
  if (measured !== null) return measured;
  const probe = document.createElement('div');
  probe.style.cssText = 'position: absolute; top: -200px; width: 100px; height: 50px; overflow: scroll; scrollbar-width: thin; visibility: hidden';
  document.body.append(probe);
  measured = Math.max(0, probe.offsetWidth - probe.clientWidth);
  probe.remove();
  return measured;
}
