import { useEffect, useRef, useState } from 'react';
import { requestCataloguePicture } from '../lib/catalogue-image';
import { flickScroll } from '../lib/flick-scroll';

/** Download on entry, but skip the decode for a card the pointer just crosses. */
const HOVER_MS = 120;

function loadPreview(sha256: string, canvas: HTMLCanvasElement, draw: (bitmap: ImageBitmap) => void) {
  const start = performance.now();
  let timer: number | undefined;
  let worker: Worker | undefined;
  function resize(blob: Blob) {
    // Two samples per CSS pixel keep the site's small type sharp between pixels during a swipe.
    const width = Math.ceil(canvas.getBoundingClientRect().width * Math.max(2, window.devicePixelRatio));
    if (!width) return;
    worker = new Worker(new URL('../lib/flick-preview.worker.ts', import.meta.url), { type: 'module', name: 'flick-preview' });
    worker.onmessage = ({ data }: MessageEvent<ImageBitmap | null>) => {
      worker?.terminate();
      worker = undefined;
      if (data) draw(data);
    };
    worker.postMessage({ blob, width });
  }
  const cancel = requestCataloguePicture(sha256, (blob) => {
    const remaining = HOVER_MS - (performance.now() - start);
    timer = window.setTimeout(() => resize(blob), Math.max(0, remaining));
  });
  return () => {
    cancel();
    clearTimeout(timer);
    if (worker) {
      worker.onmessage = null;
      worker.terminate();
    }
  };
}

/**
 * Keep the cover underneath throughout, including when the rest of the page can't be loaded. On leaving, keep
 * only a picture already on show, just long enough to dissolve back to the cover. A quick return resumes the swipe.
 */
export function FlickPreview({ sha256, screens, hovered }: { sha256: string; screens: number; hovered: boolean }) {
  const [drawn, setDrawn] = useState(false);
  const active = hovered || drawn;
  const page = useRef<HTMLCanvasElement>(null);
  const thumb = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (hovered || !drawn) return;
    const timer = setTimeout(() => setDrawn(false), 200);
    return () => clearTimeout(timer);
  }, [hovered, drawn]);
  useEffect(() => {
    const canvas = page.current;
    const bar = thumb.current;
    if (!active || !canvas || !bar) return;
    const context = canvas.getContext('2d');
    if (!context) return;
    const animations: Animation[] = [];
    const cancel = loadPreview(sha256, canvas, (bitmap) => {
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      // Draw once and release the pixels. Only the canvas transform changes as the page scrolls.
      context.drawImage(bitmap, 0, 0);
      bitmap.close();
      const scroll = flickScroll(screens);
      const timing = { duration: scroll.duration, delay: 220, iterations: Infinity };
      animations.push(canvas.animate(scroll.page, timing), bar.animate(scroll.thumb, timing));
      setDrawn(true);
    });
    return () => {
      cancel();
      for (const animation of animations) animation.cancel();
      canvas.width = 0;
    };
  }, [active, screens, sha256]);
  if (!active) return null;
  return (
    <span className="kit-flick" data-visible={(hovered && drawn) || undefined}>
      <canvas ref={page} style={{ height: `${screens * 100}%` }} />
      <span className="kit-flick-track">
        <span ref={thumb} style={{ height: `${100 / screens}%` }} />
      </span>
    </span>
  );
}
