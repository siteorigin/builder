/**
 * The picture kept of the project's first page from its last opening (#1766), drawn where the page will be: the frame
 * box's own size and scale, over the frame while its page is on its way, so the page takes its place without anything
 * moving. Only a picture: nothing on it can be picked, hovered, edited or dropped on (the frame around it is inert
 * while it shows), and it is hidden from screen readers, who hear the opening as before.
 */
import { useLayoutEffect, useRef } from 'react';
import { perfMarkAtCommit } from '../lib/perf';

export function KeptPage({
  bitmap,
  width,
  height,
  zoom,
  route
}: {
  bitmap: ImageBitmap;
  width: number;
  height: number;
  zoom: number;
  route: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  // Drawn in the commit that mounts it, before the browser paints: never a frame with the box and no picture in it.
  useLayoutEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(bitmap, 0, 0);
    perfMarkAtCommit('canvas.keptPageShown', { path: route, width: bitmap.width, height: bitmap.height });
  }, [bitmap]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="kept-page" style={{ width, height, transform: `scale(${zoom})` }} aria-hidden="true" data-testid="kept-page">
      {/* At the frame's layout size, the picture's pixels land one for one on the screen's. */}
      <canvas ref={ref} width={bitmap.width} height={bitmap.height} style={{ width, height: bitmap.height * (width / bitmap.width) }} />
    </div>
  );
}
