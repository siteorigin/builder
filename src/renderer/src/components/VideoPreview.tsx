/**
 * A library video as Assets shows it (#4642): a still of its first frame in the row, and a player once the row is
 * open. Both load from the local preview server, and the browser decodes them off the main thread; what the file
 * says its pixel size is comes back through `onSize`.
 */
import { useEffect, useRef, useState } from 'react';
import { FileVideo } from 'lucide-react';
import { focusWritingShown } from '../lib/focus-writing';
import { usePanelHidden } from '../lib/hideable';
import type { VideoSize } from '../lib/videos';
import { useStore } from '../store';
import { useDialogOpen } from './ui';

/** The size a loaded video says it is, or null when it has no picture the browser can read. */
const sizeOf = (v: HTMLVideoElement): VideoSize | null =>
  v.videoWidth > 0 && v.videoHeight > 0 ? { width: v.videoWidth, height: v.videoHeight } : null;

/**
 * The video's first frame, never played. The video element is there only while its row is in view, so a long list
 * holds no more players, or connections to the preview server, than it shows. Without an address (no preview, or a
 * missing file), and for a file that will not read, it is the video glyph.
 */
export function VideoThumb({ src, onSize }: { src: string | null; onSize: (size: VideoSize) => void }) {
  const box = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  const [load, setLoad] = useState<'wait' | 'ok' | 'error'>('wait');
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const seen = new IntersectionObserver(
      (entries) => {
        const now = entries[entries.length - 1].isIntersecting;
        setNear(now);
        // Let go with the element, so the glyph is there until the frame is back.
        if (!now) setLoad((l) => (l === 'ok' ? 'wait' : l));
      },
      { root: el.closest('.panel-body'), rootMargin: '100px' }
    );
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  const shown = !!src && near && load !== 'error';
  return (
    <span className="doc-thumb" ref={box} aria-hidden="true">
      {(!shown || load !== 'ok') && <FileVideo />}
      {shown && (
        <video
          className={load === 'ok' ? 'ready' : undefined}
          // A moment in, since many clips open on a black frame.
          src={`${src}#t=0.1`}
          muted
          playsInline
          preload="metadata"
          disablePictureInPicture
          tabIndex={-1}
          onLoadedMetadata={(e) => {
            const size = sizeOf(e.currentTarget);
            if (size) onSize(size);
            else setLoad('error');
          }}
          onLoadedData={(e) => {
            if (sizeOf(e.currentTarget)) setLoad('ok');
          }}
          onError={() => setLoad('error')}
        />
      )}
    </span>
  );
}

/**
 * The open row's player. Closing the row, or leaving the Videos tab, takes it away, which stops it. It is paused
 * whenever it stays but can't be seen: behind another sidebar view, a dialog or focus writing, with the window
 * hidden, and while `away` (a file chooser is over it). Playing again is the author's to ask for.
 */
export function VideoPlayer({ src, name, away, onSize }: { src: string; name: string; away: boolean; onSize: (size: VideoSize) => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const hidden = usePanelHidden();
  const dialog = useDialogOpen();
  const focusing = useStore(focusWritingShown);
  const unseen = hidden || dialog || focusing || away;
  useEffect(() => {
    if (unseen) ref.current?.pause();
  }, [unseen]);
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') ref.current?.pause();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);
  return (
    <video
      ref={ref}
      className="doc-video"
      controls
      playsInline
      preload="metadata"
      src={src}
      aria-label={`Play ${name}`}
      onLoadedMetadata={(e) => {
        const size = sizeOf(e.currentTarget);
        if (size) onSize(size);
      }}
    />
  );
}
